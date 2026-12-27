import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { OtpStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  constantTimeEqual, maskEmail, maskPhone, normalizePhone, sha256Hex,
} from '../common/security';
import { RateLimitService } from '../common/rate-limit';
import { AuditService } from '../audit/audit.service';
import { MessagesService } from '../messages/messages.service';
import { EmailService } from '../email/email.service';
import { OtpDeliveryService } from '../smart-delivery/otp-delivery.service';

const OTP_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
const RECIPIENT_COOLDOWN_MS = 30_000;

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
    private readonly email: EmailService,
    private readonly otpDelivery: OtpDeliveryService,
  ) {}

  private recipientKey(channel: string, recipient: string): string {
    return sha256Hex(`${channel}:${recipient}`).slice(0, 32);
  }

  async send(input: {
    organizationId: string;
    recipient: string;
    channel?: string;
    length?: number;
    idempotencyKey?: string | null;
    templateName?: string | null;
    templateLanguage?: string | null;
    actorType?: 'API_KEY' | 'USER';
    actorUserId?: string | null;
  }) {
    if (!input.organizationId) {
      throw new BadRequestException('Organization context required: link an organization or pass x-organization-id header');
    }
    const rawChannel = (input.channel ?? 'auto').toLowerCase();
    if (!['sms', 'whatsapp', 'auto', 'email'].includes(rawChannel)) {
      throw new BadRequestException('channel must be auto, whatsapp, sms, or email');
    }
    const channel = rawChannel === 'email' ? 'email' : 'sms'; // Phone OTPs share unified rate-limit/verify bucket across WA & SMS
    const length = Math.min(Math.max(input.length ?? 6, 4), 8);
    let recipient: string;
    if (channel === 'sms') {
      const phone = normalizePhone(input.recipient ?? '');
      if (!phone) throw new BadRequestException('Invalid phone recipient (E.164 expected)');
      recipient = phone;
    } else {
      recipient = (input.recipient ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        throw new BadRequestException('Invalid email recipient');
      }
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
    if (!this.rateLimit.tryAcquire(`otp:recipient:${rKey}`, 5, 3600_000)) {
      throw new HttpException('Too many codes requested for this recipient', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!this.rateLimit.tryAcquire(`otp:org:${input.organizationId}`, 100, 3600_000)) {
      throw new HttpException('Organization OTP rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }

    const code = String(crypto.randomInt(10 ** (length - 1), 10 ** length)).padStart(length, '0');
    const challenge = await this.prisma.otpChallenge.create({
      data: {
        organizationId: input.organizationId,
        recipient,
        channel,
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

    let messageId: string | null = null;
    let smartDeliveryId: string | null = null;
    let deliveryChannel: string | null = null;
    let fallbackReason: string | null = null;
    let onlineDevicesCount: number | undefined;
    let deliveryStatus: string;
    let responseMessage: string;
    if (channel === 'sms') {
      const { smartDelivery, deduplicated } = await this.otpDelivery.dispatchOtp({
        organizationId: input.organizationId,
        otpChallengeId: challenge.id,
        recipient,
        otpCode: code,
        expiresAt: challenge.expiresAt,
        idempotencyKey: input.idempotencyKey ?? null,
        templateName: input.templateName ?? null,
        templateLanguage: input.templateLanguage ?? null,
        actorType: input.actorType ?? 'API_KEY',
        actorUserId: input.actorUserId ?? null,
      });
      smartDeliveryId = smartDelivery.id;
      deliveryChannel = smartDelivery.currentChannel ?? null;
      fallbackReason = smartDelivery.fallbackReason ?? null;
      messageId = smartDelivery.messageId ?? smartDelivery.id;

      const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000);
      onlineDevicesCount = await this.prisma.device.count({
        where: {
          organizationId: input.organizationId,
          status: 'ACTIVE',
          lastHeartbeatAt: { gte: fiveMinutesAgo },
        },
      });

      if (deduplicated) {
        deliveryStatus = 'DEDUPLICATED';
        responseMessage = 'Duplicate OTP request suppressed by idempotency key.';
      } else if (smartDelivery.currentChannel === 'WHATSAPP' && (smartDelivery.status === 'ACCEPTED' || smartDelivery.status === 'DELIVERED' || smartDelivery.status === 'READ')) {
        deliveryStatus = smartDelivery.status === 'ACCEPTED' ? 'WHATSAPP_ACCEPTED_PENDING_DELIVERY' : 'WHATSAPP_DELIVERED';
        responseMessage = smartDelivery.status === 'ACCEPTED'
          ? 'Verification code accepted by WhatsApp Cloud API; awaiting delivery confirmation before any fallback.'
          : 'Verification code delivered via WhatsApp. Paid SMS fallback skipped.';
      } else if (smartDelivery.currentChannel === 'SIM_GATEWAY') {
        deliveryStatus = onlineDevicesCount > 0 ? 'QUEUED_FOR_DEVICE' : 'QUEUED_NO_ONLINE_DEVICE';
        responseMessage = onlineDevicesCount > 0
          ? 'Verification code queued for delivery by online Android SIM gateway.'
          : 'Verification code queued, but NO online Android gateway device is paired to send SMS.';
      } else if (smartDelivery.currentChannel === 'PAID_SMS') {
        deliveryStatus = 'PAID_SMS_FALLBACK_ACCEPTED';
        responseMessage = 'Verification code dispatched via paid SMS fallback per policy.';
      } else {
        deliveryStatus = 'FAILED_NO_CHANNEL';
        responseMessage = 'Verification code could not be dispatched across permitted channels.';
      }
    } else {
      await this.email.queue({
        organizationId: input.organizationId,
        to: recipient,
        subject: 'Your verification code',
        text: `Your verification code is ${code}. It expires in 10 minutes.`,
        actorType: input.actorType ?? 'API_KEY',
        actorUserId: input.actorUserId ?? null,
      });
      deliveryChannel = 'EMAIL';
      deliveryStatus = 'QUEUED_FOR_SMTP';
      responseMessage = 'Verification code queued for email delivery.';
    }

    await this.audit.record({
      organizationId: input.organizationId,
      userId: input.actorUserId ?? null,
      actorType: input.actorType ?? 'API_KEY',
      action: 'otp.send',
      entityType: 'OtpChallenge',
      entityId: challenge.id,
      detail: `channel=${deliveryChannel ?? channel} deliveryStatus=${deliveryStatus} fallbackReason=${fallbackReason ?? 'none'} recipient=${channel === 'sms' ? maskPhone(recipient) : maskEmail(recipient)}`,
    });
    return {
      ok: true,
      requestId: challenge.id,
      messageId: messageId ?? challenge.id,
      smartDeliveryId,
      deliveryChannel,
      fallbackReason,
      status: 'DISPATCHED',
      deliveryStatus,
      ...(onlineDevicesCount !== undefined ? { onlineDevicesCount } : {}),
      message: responseMessage,
    };
  }

  async verify(input: {
    organizationId: string;
    recipient: string;
    code: string;
    channel?: string;
    actorType?: 'API_KEY' | 'USER';
  }) {
    if (!input.organizationId) {
      throw new BadRequestException('Organization context required: link an organization or pass x-organization-id header');
    }
    const rawChannel = (input.channel ?? 'sms').toLowerCase();
    const channel = rawChannel === 'email' ? 'email' : 'sms';
    const normalized = channel === 'sms'
      ? (normalizePhone(input.recipient ?? '') ?? input.recipient)
      : (input.recipient ?? '').trim().toLowerCase();
    const code = (input.code ?? '').trim();
    if (!/^\d{4,8}$/.test(code)) throw new BadRequestException('Invalid code format');

    const challenge = await this.prisma.otpChallenge.findFirst({
      where: {
        organizationId: input.organizationId,
        recipient: normalized,
        channel,
        status: OtpStatus.DISPATCHED,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!challenge) throw new UnauthorizedException('No active verification code for this recipient');
    if (challenge.expiresAt.getTime() < Date.now()) {
      await this.prisma.otpChallenge.updateMany({
        where: { id: challenge.id, status: OtpStatus.DISPATCHED },
        data: { status: OtpStatus.EXPIRED },
      });
      throw new UnauthorizedException('Verification code expired');
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      await this.prisma.otpChallenge.updateMany({
        where: { id: challenge.id, status: OtpStatus.DISPATCHED },
        data: { status: OtpStatus.FAILED },
      });
      throw new UnauthorizedException('Verification code locked after too many attempts');
    }

    const candidate = sha256Hex(`${challenge.id}:${code}`);
    const ok = constantTimeEqual(candidate, challenge.codeHash);
    if (!ok) {
      await this.prisma.otpChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      await this.audit.record({
        organizationId: input.organizationId,
        actorType: input.actorType ?? 'API_KEY',
        action: 'otp.verify_failed',
        entityType: 'OtpChallenge',
        entityId: challenge.id,
      });
      throw new UnauthorizedException('Invalid verification code');
    }

    const updated = await this.prisma.otpChallenge.updateMany({
      where: { id: challenge.id, status: OtpStatus.DISPATCHED },
      data: { status: OtpStatus.VERIFIED, verifiedAt: new Date(), attempts: { increment: 1 } },
    });
    if (updated.count !== 1) throw new UnauthorizedException('Verification code already used');
    await this.audit.record({
      organizationId: input.organizationId,
      actorType: input.actorType ?? 'API_KEY',
      action: 'otp.verified',
      entityType: 'OtpChallenge',
      entityId: challenge.id,
    });
    return {
      ok: true,
      requestId: challenge.id,
      verified: true,
      status: 'VERIFIED',
      message: 'Code verified',
    };
  }
}
