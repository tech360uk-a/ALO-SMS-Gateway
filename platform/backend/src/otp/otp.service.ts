import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { OtpStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  constantTimeEqual,
  normalizePhone,
  sha256Hex,
} from '../common/security';
import { OtpDeliveryService, OtpDeliveryInput } from './otp-delivery.service';

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly otpDelivery: OtpDeliveryService,
  ) {}

  private normalizeChannel(channel?: string): 'sms' | 'email' {
    const value = (channel ?? 'sms').toLowerCase();
    if (value === 'whatsapp') return 'sms';
    if (value !== 'sms' && value !== 'email') {
      throw new BadRequestException('channel must be sms, whatsapp, or email');
    }
    return value;
  }

  async send(input: OtpDeliveryInput) {
    return this.otpDelivery.send(input);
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
    const channel = this.normalizeChannel(input.channel);
    const normalized = channel === 'sms'
      ? normalizePhone(input.recipient ?? '')
      : (input.recipient ?? '').trim().toLowerCase();
    if (!normalized || (channel === 'sms' && !normalizePhone(input.recipient ?? ''))) {
      throw new BadRequestException('Invalid verification recipient');
    }
    const code = (input.code ?? '').trim();
    if (!/^\d{4,8}$/.test(code)) throw new BadRequestException('Invalid code format');

    // Read the latest challenge even when it is no longer active so expired,
    // consumed, and failed OTPs are rejected explicitly rather than looked up
    // through a different channel or silently replaced.
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { organizationId: input.organizationId, recipient: normalized, channel },
      orderBy: { createdAt: 'desc' },
    });
    if (!challenge) throw new UnauthorizedException('No verification code for this recipient');
    if (challenge.status === OtpStatus.VERIFIED) {
      throw new UnauthorizedException('Verification code already used');
    }
    if (challenge.status === OtpStatus.EXPIRED || challenge.expiresAt.getTime() <= Date.now()) {
      await this.prisma.otpChallenge.updateMany({
        where: { id: challenge.id, status: OtpStatus.DISPATCHED, expiresAt: { lte: new Date() } },
        data: { status: OtpStatus.EXPIRED },
      });
      throw new UnauthorizedException('Verification code expired');
    }
    if (challenge.status !== OtpStatus.DISPATCHED) {
      throw new UnauthorizedException('Verification code is no longer active');
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      const locked = await this.prisma.otpChallenge.updateMany({
        where: {
          id: challenge.id,
          status: OtpStatus.DISPATCHED,
          attempts: challenge.attempts,
          expiresAt: { gt: new Date() },
        },
        data: { status: OtpStatus.FAILED },
      });
      if (locked.count !== 1) {
        throw new UnauthorizedException('Verification code already used or attempt state changed');
      }
      throw new UnauthorizedException('Verification code locked after too many attempts');
    }

    const candidate = sha256Hex(`${challenge.id}:${code}`);
    const ok = constantTimeEqual(candidate, challenge.codeHash);
    if (!ok) {
      const nextAttempts = challenge.attempts + 1;
      const attemptUpdate = await this.prisma.otpChallenge.updateMany({
        where: {
          id: challenge.id,
          status: OtpStatus.DISPATCHED,
          attempts: challenge.attempts,
          expiresAt: { gt: new Date() },
        },
        data: {
          attempts: nextAttempts,
          ...(nextAttempts >= challenge.maxAttempts ? { status: OtpStatus.FAILED } : {}),
        },
      });
      if (attemptUpdate.count !== 1) throw new UnauthorizedException('Verification code already used or attempt state changed');
      await this.audit.record({
        organizationId: input.organizationId,
        actorType: input.actorType ?? 'API_KEY',
        action: 'otp.verify_failed',
        entityType: 'OtpChallenge',
        entityId: challenge.id,
      });
      throw new UnauthorizedException(nextAttempts >= challenge.maxAttempts
        ? 'Verification code locked after too many attempts'
        : 'Invalid verification code');
    }

    // Expiry is part of the compare-and-swap predicate. A request that passed
    // the initial read cannot verify an OTP after it expires.
    const updated = await this.prisma.otpChallenge.updateMany({
      where: {
        id: challenge.id,
        status: OtpStatus.DISPATCHED,
        attempts: challenge.attempts,
        expiresAt: { gt: new Date() },
      },
      data: { status: OtpStatus.VERIFIED, verifiedAt: new Date(), attempts: { increment: 1 } },
    });
    if (updated.count !== 1) throw new UnauthorizedException('Verification code expired or already used');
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
