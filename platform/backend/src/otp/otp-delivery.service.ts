import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { DeliveryMessageType, OtpStatus, Prisma, SmartDeliveryStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  constantTimeEqual,
  maskEmail,
  maskPhone,
  normalizePhone,
  sha256Hex,
} from '../common/security';
import { RateLimitService } from '../common/rate-limit';
import { AuditService } from '../audit/audit.service';
import { OtpPrivacyService } from '../common/otp-privacy.service';
import { OTP_DELIVERY_PLACEHOLDER } from '../common/otp-privacy';
import { EmailService } from '../email/email.service';
import { SmartDeliveryRouter } from '../delivery/smart-delivery-router.service';

const OTP_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
const RECIPIENT_COOLDOWN_MS = 30_000;

export interface OtpDeliveryInput {
  organizationId: string;
  recipient: string;
  channel?: string;
  length?: number;
  idempotencyKey?: string | null;
  actorType?: 'API_KEY' | 'USER';
  actorUserId?: string | null;
}

/**
 * Owns OTP challenge creation and phone-channel delivery. The router remains
 * the only component that selects WhatsApp, own-SIM, or paid SMS. Email OTPs
 * retain the existing SMTP queue and are checked again by its worker.
 */
@Injectable()
export class OtpDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
    private readonly router: SmartDeliveryRouter,
    private readonly email: EmailService,
    private readonly otpPrivacy: OtpPrivacyService,
  ) {}

  private normalizeChannel(channel?: string): 'sms' | 'email' {
    const value = (channel ?? 'sms').toLowerCase();
    if (value === 'whatsapp') return 'sms';
    if (value !== 'sms' && value !== 'email') {
      throw new BadRequestException('channel must be sms, whatsapp, or email');
    }
    return value;
  }

  private recipientKey(channel: string, recipient: string): string {
    // All phone channels share one recipient bucket, regardless of whether
    // the request asked for SMS or WhatsApp.
    return sha256Hex(channel === 'sms' ? `phone:${recipient}` : `email:${recipient}`).slice(0, 32);
  }

  private async replay(existing: any) {
    if (existing.status !== OtpStatus.DISPATCHED || existing.expiresAt.getTime() <= Date.now()) {
      throw new HttpException('Idempotency key was already used for an inactive OTP', HttpStatus.CONFLICT);
    }
    const delivery = existing.messageId
      ? await this.prisma.smartDelivery.findFirst({
          where: { organizationId: existing.organizationId, messageId: existing.messageId },
          select: { status: true, activeChannel: true },
        })
      : null;
    return {
      ok: true,
      requestId: existing.id,
      messageId: existing.messageId ?? existing.id,
      status: existing.status,
      expiresAt: existing.expiresAt,
      deliveryStatus: delivery?.status ?? 'IDEMPOTENT_REPLAY',
      channel: delivery?.activeChannel ?? null,
      message: 'Duplicate OTP request returned the existing challenge; no new message was sent.',
    };
  }

  private async failChallenge(challengeId: string, organizationId: string, reason: string) {
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { id: challengeId, organizationId },
      select: { status: true, expiresAt: true },
    });
    if (!challenge || challenge.status !== OtpStatus.DISPATCHED) return;
    await this.prisma.otpChallenge.updateMany({
      where: { id: challengeId, organizationId, status: OtpStatus.DISPATCHED },
      data: {
        status: challenge.expiresAt.getTime() <= Date.now() ? OtpStatus.EXPIRED : OtpStatus.FAILED,
      },
    });
    await this.audit.record({
      organizationId,
      actorType: 'SYSTEM',
      action: 'otp.delivery_failed',
      entityType: 'OtpChallenge',
      entityId: challengeId,
      detail: reason.slice(0, 200),
    });
  }

  async send(input: OtpDeliveryInput) {
    if (!input.organizationId) {
      throw new BadRequestException('Organization context required: link an organization or pass x-organization-id header');
    }
    const channel = this.normalizeChannel(input.channel);
    const length = Math.min(Math.max(input.length ?? 6, 4), 8);
    let recipient: string;
    if (channel === 'sms') {
      const phone = normalizePhone(input.recipient ?? '');
      if (!phone) throw new BadRequestException('Invalid SMS recipient (E.164 expected)');
      recipient = phone;
    } else {
      recipient = (input.recipient ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        throw new BadRequestException('Invalid email recipient');
      }
    }

    if (input.idempotencyKey) {
      const existing = await this.prisma.otpChallenge.findUnique({
        where: { organizationId_idempotencyKey: { organizationId: input.organizationId, idempotencyKey: input.idempotencyKey } },
      });
      if (existing) return this.replay(existing);
    }

    const rKey = this.recipientKey(channel, recipient);
    const now = Date.now();
    const last = await this.prisma.otpChallenge.findFirst({
      where: { organizationId: input.organizationId, recipient, channel },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (last && now - last.createdAt.getTime() < RECIPIENT_COOLDOWN_MS) {
      throw new HttpException('Please wait before requesting another code', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!(await this.rateLimit.tryAcquire(`otp:recipient:${rKey}`, 5, 3600_000))) {
      throw new HttpException('Too many codes requested for this recipient', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!(await this.rateLimit.tryAcquire(`otp:org:${input.organizationId}`, 100, 3600_000))) {
      throw new HttpException('Organization OTP rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    const organization = await this.prisma.organization.findUnique({
      where: { id: input.organizationId }, select: { isActive: true },
    });
    if (!organization?.isActive) throw new BadRequestException('Organization is not active');

    const code = String(crypto.randomInt(10 ** (length - 1), 10 ** length)).padStart(length, '0');
    let challenge: any;
    try {
      challenge = await this.prisma.otpChallenge.create({
        data: {
          organizationId: input.organizationId,
          recipient,
          channel,
          idempotencyKey: input.idempotencyKey ?? null,
          codeHash: 'pending',
          maxAttempts: MAX_ATTEMPTS,
          status: OtpStatus.DISPATCHED,
          expiresAt: new Date(now + OTP_TTL_MS),
        },
      });
      await this.prisma.otpChallenge.update({
        where: { id: challenge.id },
        data: { codeHash: sha256Hex(`${challenge.id}:${code}`) },
      });
      await this.otpPrivacy.seal(challenge.id, code);
    } catch (error) {
      // A concurrent request with the same idempotency key wins the unique
      // constraint. Replay it instead of creating or sending another OTP.
      if (input.idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.otpChallenge.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: input.organizationId, idempotencyKey: input.idempotencyKey } },
        });
        if (existing) return this.replay(existing);
      }
      if (challenge?.id) await this.failChallenge(challenge.id, input.organizationId, 'OTP_CHALLENGE_SETUP_FAILED');
      throw error;
    }

    let messageId: string | null = null;
    let onlineDevicesCount: number | undefined;
    let selectedChannel: string | null = null;
    let deliveryStatus: string;
    let responseMessage: string;
    let failed = false;
    try {
      if (channel === 'sms') {
        const sms: any = await this.router.route({
          organizationId: input.organizationId,
          to: recipient,
          body: OTP_DELIVERY_PLACEHOLDER,
          kind: 'OTP',
          messageType: DeliveryMessageType.OTP,
          otpChallengeId: challenge.id,
          // The router decrypts the server-sealed code after linking the
          // challenge; callers cannot substitute an arbitrary code.
          // The challenge ID is the delivery-level idempotency boundary. The
          // caller key remains on OtpChallenge for request replay.
          idempotencyKey: challenge.id,
          skipSuppressionCheck: true,
          skipQuotaCheck: true,
          actorUserId: input.actorUserId ?? null,
        });
        messageId = sms.messageId ?? sms.id;
        selectedChannel = sms.channel ?? null;
        await this.prisma.otpChallenge.update({
          where: { id: challenge.id },
          data: { messageId },
        });
        const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000);
        onlineDevicesCount = await this.prisma.device.count({
          where: {
            organizationId: input.organizationId,
            status: 'ACTIVE',
            lastHeartbeatAt: { gte: fiveMinutesAgo },
          },
        });
        const routedStatus = String(sms.deliveryStatus ?? sms.status);
        deliveryStatus = routedStatus;
        failed = routedStatus === SmartDeliveryStatus.FAILED || routedStatus === SmartDeliveryStatus.CANCELLED;
        if (routedStatus === SmartDeliveryStatus.WHATSAPP_ACCEPTED) {
          responseMessage = 'WhatsApp accepted the authentication message. Delivery is pending; no fallback will be sent while it is pending.';
        } else if (routedStatus === SmartDeliveryStatus.WHATSAPP_UNKNOWN) {
          responseMessage = 'WhatsApp status is unknown. Reconciliation is required before any permitted fallback.';
        } else if (routedStatus === SmartDeliveryStatus.DELIVERED) {
          responseMessage = `Verification code delivered through ${selectedChannel ?? 'the selected channel'}.`;
        } else if (routedStatus === SmartDeliveryStatus.PAID_SMS_SENT) {
          responseMessage = 'The explicitly enabled paid SMS fallback was accepted.';
        } else if (routedStatus === SmartDeliveryStatus.OWN_SIM_QUEUED) {
          responseMessage = 'Verification code queued for delivery by an own-SIM device.';
        } else if (failed) {
          responseMessage = 'No channel could accept the verification code.';
        } else if (onlineDevicesCount > 0 && selectedChannel !== 'PAID_SMS') {
          responseMessage = 'Verification code queued for delivery by an online Android gateway device.';
        } else {
          responseMessage = 'Verification code queued; no online Android gateway device is available.';
        }
      } else {
        const queued = await this.email.queue({
          organizationId: input.organizationId,
          to: recipient,
          subject: 'Your verification code',
          text: OTP_DELIVERY_PLACEHOLDER,
          otpChallengeId: challenge.id,
          actorType: input.actorType ?? 'API_KEY',
          actorUserId: input.actorUserId ?? null,
        });
        messageId = queued.id;
        selectedChannel = 'EMAIL';
        deliveryStatus = 'QUEUED_FOR_SMTP';
        responseMessage = 'Verification code queued for email delivery.';
      }
    } catch (error) {
      failed = true;
      await this.failChallenge(challenge.id, input.organizationId, 'OTP_ROUTING_FAILED');
      throw error;
    }

    if (failed) await this.failChallenge(challenge.id, input.organizationId, 'OTP_DELIVERY_FAILED');
    await this.audit.record({
      organizationId: input.organizationId,
      userId: input.actorUserId ?? null,
      actorType: input.actorType ?? 'API_KEY',
      action: 'otp.send',
      entityType: 'OtpChallenge',
      entityId: challenge.id,
      detail: `channel=${channel} deliveryStatus=${deliveryStatus} recipient=${channel === 'sms' ? maskPhone(recipient) : maskEmail(recipient)}`,
    });
    return {
      ok: !failed,
      requestId: challenge.id,
      messageId: messageId ?? challenge.id,
      status: failed ? OtpStatus.FAILED : OtpStatus.DISPATCHED,
      expiresAt: challenge.expiresAt,
      deliveryStatus,
      channel: selectedChannel,
      ...(onlineDevicesCount !== undefined ? { onlineDevicesCount } : {}),
      message: responseMessage,
    };
  }
}
