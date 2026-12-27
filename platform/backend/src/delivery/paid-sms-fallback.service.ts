import { Inject, Injectable } from '@nestjs/common';
import { DeliveryChannel, OtpStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ChannelSendResult,
  DELIVERY_STORE,
  DeliveryPolicySnapshot,
  DeliveryRecord,
  DeliveryStore,
} from './delivery.types';

export const PAID_SMS_PROVIDER = Symbol('PAID_SMS_PROVIDER');

export interface PaidSmsProviderInput {
  organizationId: string;
  deliveryId: string;
  idempotencyKey: string;
  to: string;
  body: string;
  segments: number;
}

export interface PaidSmsProvider {
  send(input: PaidSmsProviderInput): Promise<ChannelSendResult>;
}

@Injectable()
export class UnconfiguredPaidSmsProvider implements PaidSmsProvider {
  async send(): Promise<ChannelSendResult> {
    return { status: 'UNAVAILABLE', reason: 'PAID_SMS_PROVIDER_NOT_CONFIGURED' };
  }
}

@Injectable()
export class PaidSmsFallbackService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_STORE) private readonly store: DeliveryStore,
    @Inject(PAID_SMS_PROVIDER) private readonly provider: PaidSmsProvider,
  ) {}

  private async otpIsActive(delivery: DeliveryRecord): Promise<boolean> {
    if (!delivery.otpChallengeId) return true;
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { id: delivery.otpChallengeId, organizationId: delivery.organizationId },
      select: { status: true, expiresAt: true },
    });
    return Boolean(challenge && challenge.status === OtpStatus.DISPATCHED && challenge.expiresAt.getTime() > Date.now());
  }

  async send(
    delivery: DeliveryRecord,
    policy: DeliveryPolicySnapshot,
    otpCode?: string | null,
  ): Promise<ChannelSendResult> {
    if (!policy.paidSmsEnabled) return { status: 'UNAVAILABLE', reason: 'PAID_SMS_DISABLED' };
    if (!policy.smsFallbackAllowed) return { status: 'UNAVAILABLE', reason: 'SMS_FALLBACK_DISABLED_BY_ORGANIZATION' };
    const recipient = await this.prisma.recipientChannel.findUnique({
      where: { organizationId_phone: { organizationId: delivery.organizationId, phone: delivery.recipient } },
      select: { smsFallbackAllowed: true },
    });
    if (recipient && !recipient.smsFallbackAllowed) {
      return { status: 'UNAVAILABLE', reason: 'SMS_FALLBACK_DISABLED_BY_RECIPIENT' };
    }
    if (!(await this.otpIsActive(delivery))) return { status: 'UNAVAILABLE', reason: 'OTP_EXPIRED_OR_CONSUMED' };
    const current = await this.store.findById(delivery.id);
    if (!current || current.status === 'DELIVERED' || current.activeChannel !== DeliveryChannel.PAID_SMS ||
        current.message?.deliveryBlocked) {
      return { status: 'UNAVAILABLE', reason: 'PAID_SMS_CLAIM_LOST' };
    }
    if (delivery.messageType === 'OTP' && !otpCode) {
      return { status: 'FAILED', reason: 'OTP_DELIVERY_PAYLOAD_UNAVAILABLE' };
    }
    const body = delivery.messageType === 'OTP'
      ? `Your verification code is ${otpCode}. It expires in 10 minutes.`
      : delivery.message?.body ?? '';
    if (!body) return { status: 'FAILED', reason: 'MESSAGE_BODY_UNAVAILABLE' };
    const attempt = current.attempts.filter((item) => item.channel === DeliveryChannel.PAID_SMS).at(-1);
    const idempotencyKey = attempt?.idempotencyKey ?? `${delivery.id}:PAID_SMS:${attempt?.attempt ?? 1}`;
    const result = await this.provider.send({
      organizationId: delivery.organizationId,
      deliveryId: delivery.id,
      idempotencyKey,
      to: delivery.recipient,
      body,
      segments: delivery.message?.segmentCount ?? 1,
    });
    // A policy unit price is a planning estimate, never a provider receipt.
    // Persist only a finite, non-negative cost actually reported by the provider.
    const costCents = typeof result.costCents === 'number' &&
      Number.isFinite(result.costCents) && result.costCents >= 0
      ? result.costCents
      : undefined;
    const storeStatus = result.status === 'DELIVERED' ? 'DELIVERED' :
      result.status === 'FAILED' || result.status === 'UNAVAILABLE' ? 'FAILED' :
        result.status === 'UNKNOWN' ? 'UNKNOWN' : 'ACCEPTED';
    await this.store.recordChannelStatus(delivery.id, DeliveryChannel.PAID_SMS, storeStatus, {
      providerMessageId: result.providerMessageId,
      errorCode: result.status === 'FAILED' || result.status === 'UNAVAILABLE' ? result.reason : undefined,
      errorMessage: result.reason,
      costCents,
      fallbackReason: result.reason,
    });
    return { ...result, costCents };
  }
}
