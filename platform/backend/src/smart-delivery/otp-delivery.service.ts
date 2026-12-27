import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SmartDeliveryRouter } from './smart-delivery-router.service';

/**
 * Coordinates OTP challenge delivery through SmartDeliveryRouter:
 * - Never sends an expired or already-consumed OTP across any channel.
 * - Uses idempotency keys tied to challenge ID so retries never double-send or double-charge.
 * - Passes OTP code in-memory only for official Meta authentication templates (never stored in plaintext).
 */
@Injectable()
export class OtpDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly router: SmartDeliveryRouter,
  ) {}

  async dispatchOtp(input: {
    organizationId: string;
    otpChallengeId: string;
    recipient: string;
    otpCode: string;
    expiresAt: Date;
    idempotencyKey?: string | null;
    templateName?: string | null;
    templateLanguage?: string | null;
    actorType?: 'API_KEY' | 'USER';
    actorUserId?: string | null;
  }) {
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { id: input.otpChallengeId, organizationId: input.organizationId },
    });
    if (!challenge || challenge.status !== 'DISPATCHED') {
      throw new BadRequestException('OTP challenge is no longer active or already consumed');
    }
    if (challenge.expiresAt.getTime() <= Date.now()) {
      await this.prisma.otpChallenge.updateMany({
        where: { id: challenge.id, status: 'DISPATCHED' },
        data: { status: 'EXPIRED' },
      });
      throw new BadRequestException('OTP challenge has expired and cannot be dispatched');
    }

    const body = `Your verification code is ${input.otpCode}. It expires in 10 minutes.`;
    const { smartDelivery, deduplicated } = await this.router.dispatch({
      organizationId: input.organizationId,
      recipient: input.recipient,
      body,
      category: 'OTP',
      idempotencyKey: input.idempotencyKey ?? `otp:${challenge.id}`,
      otpChallengeId: challenge.id,
      otpCode: input.otpCode,
      templateName: input.templateName ?? null,
      templateLanguage: input.templateLanguage ?? null,
      expiresAt: input.expiresAt,
      actorType: input.actorType ?? 'API_KEY',
      actorUserId: input.actorUserId ?? null,
      skipSuppressionCheck: true,
      skipQuotaCheck: true,
    });

    await this.prisma.otpChallenge.update({
      where: { id: challenge.id },
      data: {
        smartDeliveryId: smartDelivery.id,
        deliveryChannel: smartDelivery.currentChannel ?? null,
        messageId: smartDelivery.messageId ?? undefined,
      },
    });

    return { smartDelivery, deduplicated };
  }
}
