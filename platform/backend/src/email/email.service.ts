import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault } from '../common/security';
import { QueuesService } from '../queues/queues.service';
import { AuditService } from '../audit/audit.service';
import { redactOtpEmail, OTP_DELIVERY_PLACEHOLDER } from '../common/otp-privacy';
import { OtpPrivacyService } from '../common/otp-privacy.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class EmailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
    private readonly queues: QueuesService,
    private readonly audit: AuditService,
    private readonly otpPrivacy: OtpPrivacyService,
  ) {}

  async queue(input: {
    organizationId: string;
    to: string;
    subject: string;
    text: string;
    html?: string | null;
    otpChallengeId?: string | null;
    createdByApiKeyId?: string | null;
    actorUserId?: string | null;
    actorType?: 'USER' | 'API_KEY';
  }) {
    const to = (input.to ?? '').trim();
    if (!EMAIL_RE.test(to)) throw new BadRequestException('Invalid email address');
    if (!(input.subject ?? '').trim()) throw new BadRequestException('Subject is required');
    if (!(input.text ?? '').trim() && !input.html) throw new BadRequestException('Body is required');
    const otpChallengeId = input.otpChallengeId ?? undefined;
    const isOtp = Boolean(otpChallengeId);
    if (otpChallengeId) {
      const challenge = await this.prisma.otpChallenge.findFirst({
        where: { id: otpChallengeId, organizationId: input.organizationId },
        select: { id: true, status: true, expiresAt: true, channel: true, recipient: true },
      });
      if (!challenge) throw new BadRequestException('OTP challenge not found in this organization');
      if (challenge.channel !== 'email' || challenge.recipient !== to.toLowerCase()) {
        throw new BadRequestException('OTP challenge does not match the email recipient');
      }
      if (challenge.status !== 'DISPATCHED' || challenge.expiresAt.getTime() <= Date.now()) {
        throw new BadRequestException('OTP is expired, consumed, or no longer active');
      }
    }
    const row = await this.prisma.emailMessage.create({
      data: {
        organizationId: input.organizationId,
        to,
        subject: input.subject,
        text: isOtp ? OTP_DELIVERY_PLACEHOLDER : (input.text ?? ''),
        html: isOtp ? null : (input.html ?? null),
        otpChallengeId: otpChallengeId ?? null,
        createdByApiKeyId: input.createdByApiKeyId ?? null,
      },
    });
    await this.queues.enqueueEmail(row.id);
    await this.audit.record({
      organizationId: input.organizationId,
      userId: input.actorUserId ?? null,
      actorType: input.actorType ?? 'USER',
      action: 'email.queue',
      entityType: 'EmailMessage',
      entityId: row.id,
      detail: `to=${to}`,
    });
    return row;
  }

  list(organizationId: string, take: number, skip: number) {
    return this.prisma.emailMessage
      .findMany({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },
        take, skip,
      })
      .then((rows) => rows.map((row) => redactOtpEmail(row)));
  }

  /** Worker entry: deliver one queued email via admin-configured SMTP. */
  async sendNow(emailMessageId: string): Promise<boolean> {
    const existing = await this.prisma.emailMessage.findUnique({ where: { id: emailMessageId } });
    if (!existing || existing.status !== 'QUEUED') return false;

    // BullMQ workers may overlap during deployment. Only one worker can claim
    // the row; SENDING/FAILED are deliberately not automatically retried because
    // an SMTP timeout does not prove that no message was accepted.
    const claimed = await this.prisma.emailMessage.updateMany({
      where: { id: emailMessageId, status: 'QUEUED' },
      data: { status: 'SENDING' },
    });
    if (claimed.count !== 1) return false;
    const msg = await this.prisma.emailMessage.findUnique({ where: { id: emailMessageId } });
    if (!msg || msg.status !== 'SENDING') return false;

    const fail = async (message: string) => {
      await this.prisma.emailMessage.updateMany({
        where: { id: msg.id, status: 'SENDING' },
        data: { status: 'FAILED', errorMessage: message.slice(0, 500) },
      });
      return false;
    };

    let deliveryText = msg.text;
    let deliveryHtml = msg.html;
    if (msg.otpChallengeId) {
      const challenge = await this.prisma.otpChallenge.findFirst({
        where: { id: msg.otpChallengeId, organizationId: msg.organizationId },
        select: { id: true, status: true, expiresAt: true, channel: true, recipient: true },
      });
      if (!challenge || challenge.channel !== 'email' || challenge.recipient !== msg.to.toLowerCase() ||
          challenge.status !== 'DISPATCHED' || challenge.expiresAt.getTime() <= Date.now()) {
        if (challenge?.status === 'DISPATCHED' && challenge.channel === 'email' &&
            challenge.recipient === msg.to.toLowerCase() && challenge.expiresAt.getTime() <= Date.now()) {
          await this.prisma.otpChallenge.updateMany({
            where: { id: challenge.id, status: 'DISPATCHED', expiresAt: { lte: new Date() } },
            data: { status: 'EXPIRED' },
          });
        }
        return fail('OTP_EXPIRED_OR_CONSUMED');
      }
      let code: string | null = null;
      try {
        code = await this.otpPrivacy.codeForEmail(msg.id);
      } catch {
        code = null;
      }
      if (!code) return fail('OTP_PAYLOAD_UNAVAILABLE');
      deliveryText = `Your verification code is ${code}. It expires in 10 minutes.`;
      deliveryHtml = null;
    }

    const settings = await this.prisma.smtpSettings.findUnique({ where: { id: 'singleton' } });
    if (!settings?.host) return fail('SMTP is not configured by the administrator');
    try {
      let password: string | undefined;
      if (settings.passwordEnc) {
        try {
          password = this.vault.decrypt(settings.passwordEnc);
        } catch {
          return fail('SMTP_CREDENTIALS_UNREADABLE');
        }
      }
      if (settings.username && !password) return fail('SMTP_CREDENTIALS_INCOMPLETE');
      const transport = nodemailer.createTransport({
        host: settings.host,
        port: settings.port,
        secure: settings.port === 465,
        auth: settings.username ? { user: settings.username, pass: password ?? '' } : undefined,
        tls: settings.useTls ? { rejectUnauthorized: true } : undefined,
      });
      if (msg.otpChallengeId) {
        // This is the final gate after SMTP configuration and restricted
        // decryption. A consumed/expired challenge can never reach sendMail.
        const stillActive = await this.prisma.otpChallenge.findFirst({
          where: {
            id: msg.otpChallengeId,
            organizationId: msg.organizationId,
            channel: 'email',
            recipient: msg.to.toLowerCase(),
            status: 'DISPATCHED',
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
        });
        if (!stillActive) return fail('OTP_EXPIRED_OR_CONSUMED');
      }
      await transport.sendMail({
        from: settings.fromEmail
          ? (settings.fromName ? `${settings.fromName} <${settings.fromEmail}>` : settings.fromEmail)
          : undefined,
        to: msg.to,
        subject: msg.subject,
        text: deliveryText,
        html: deliveryHtml ?? undefined,
      });
      const completed = await this.prisma.emailMessage.updateMany({
        where: { id: msg.id, status: 'SENDING' },
        data: { status: 'SENT', sentAt: new Date(), errorMessage: null },
      });
      return completed.count === 1;
    } catch (err) {
      return fail(err instanceof Error ? err.message : 'SMTP send failed');
    }
  }

}
