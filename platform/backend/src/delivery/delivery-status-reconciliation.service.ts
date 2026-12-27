import { Inject, Injectable } from '@nestjs/common';
import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  MessageStatus,
  SmartDeliveryStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DELIVERY_STORE, DeliveryRecord, DeliveryStore } from './delivery.types';
import { DeliveryPolicyService } from './delivery-policy.service';

export interface ReconciliationResult {
  delivery: DeliveryRecord | null;
  reconciled: boolean;
  reason?: string;
}

@Injectable()
export class DeliveryStatusReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_STORE) private readonly store: DeliveryStore,
    private readonly policies: DeliveryPolicyService,
  ) {}

  async reconcile(deliveryId: string): Promise<ReconciliationResult> {
    let delivery = await this.store.findById(deliveryId);
    if (!delivery || delivery.status === SmartDeliveryStatus.DELIVERED) {
      return { delivery, reconciled: false };
    }
    const policy = await this.policies.get(delivery.organizationId);
    const whatsapp = delivery.attempts
      .filter((attempt) => attempt.channel === DeliveryChannel.WHATSAPP)
      .at(-1);
    if (!whatsapp || !([
      DeliveryAttemptStatus.PENDING,
      DeliveryAttemptStatus.ACCEPTED,
      DeliveryAttemptStatus.UNKNOWN,
    ] as DeliveryAttemptStatus[]).includes(whatsapp.status)) {
      return { delivery, reconciled: false };
    }
    const alreadyReconciled = whatsapp.status === DeliveryAttemptStatus.UNKNOWN &&
      whatsapp.errorMessage === 'WHATSAPP_STATUS_RECONCILED_UNKNOWN_AFTER_TIMEOUT';
    if (alreadyReconciled) return { delivery, reconciled: false };
    const reference = whatsapp.acceptedAt ?? whatsapp.createdAt;
    const timeoutMs = policy.fallbackTimeoutSeconds * 1000;
    if (Date.now() - reference.getTime() < timeoutMs) return { delivery, reconciled: false };
    // Reconciliation means inspecting the latest persisted provider/webhook
    // state first. A timeout alone becomes UNKNOWN; it is never an immediate
    // paid-SMS fallback signal.
    delivery = await this.store.markWhatsAppFailed(
      deliveryId,
      'WHATSAPP_STATUS_RECONCILED_UNKNOWN_AFTER_TIMEOUT',
      true,
    );
    return { delivery, reconciled: true, reason: 'WHATSAPP_UNKNOWN_AFTER_TIMEOUT' };
  }

  async reconcileDue(limit = 50): Promise<string[]> {
    const cutoff = new Date(Date.now() - 30_000);
    const rows = await this.prisma.smartDelivery.findMany({
      where: {
        status: { in: [SmartDeliveryStatus.WHATSAPP_ACCEPTED, SmartDeliveryStatus.WHATSAPP_UNKNOWN] },
        attempts: {
          some: {
            channel: DeliveryChannel.WHATSAPP,
            status: { in: [DeliveryAttemptStatus.ACCEPTED, DeliveryAttemptStatus.UNKNOWN] },
            OR: [{ acceptedAt: { lte: cutoff } }, { createdAt: { lte: cutoff } }],
          },
        },
      },
      select: { id: true },
      take: limit,
    });
    const reconciled: string[] = [];
    for (const row of rows) {
      const result = await this.reconcile(row.id);
      if (result.reconciled) reconciled.push(row.id);
    }
    return reconciled;
  }

  async handleProviderStatus(
    providerMessageId: string,
    status: 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN',
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    const attempt = await this.prisma.deliveryAttempt.findFirst({
      where: { providerMessageId, channel: DeliveryChannel.WHATSAPP },
      select: { deliveryId: true },
      orderBy: { createdAt: 'desc' },
    });
    if (!attempt) return null;
    if (status === 'DELIVERED') {
      return this.store.markWhatsAppDelivered(attempt.deliveryId, providerMessageId, costCents);
    }
    if (status === 'ACCEPTED') {
      return this.store.markWhatsAppAccepted(attempt.deliveryId, providerMessageId, costCents);
    }
    return this.store.markWhatsAppFailed(
      attempt.deliveryId,
      status === 'UNKNOWN' ? 'WHATSAPP_PROVIDER_STATUS_UNKNOWN' : 'WHATSAPP_PROVIDER_REPORTED_FAILURE',
      status === 'UNKNOWN',
      providerMessageId,
      costCents,
    );
  }

  async recordOwnSimStatus(
    messageId: string,
    status: MessageStatus,
    channel: DeliveryChannel = DeliveryChannel.OWN_SIM,
    attemptId?: string,
  ): Promise<DeliveryRecord | null> {
    const delivery = await this.prisma.smartDelivery.findFirst({
      where: { messageId },
      select: { id: true },
    });
    if (!delivery) return null;
    if (status === MessageStatus.DELIVERED) {
      return this.store.recordChannelStatus(delivery.id, channel, 'DELIVERED', { attemptId });
    }
    if (status === MessageStatus.FAILED) {
      return this.store.recordChannelStatus(delivery.id, channel, 'FAILED', {
        attemptId,
        errorCode: `${channel}_DELIVERY_FAILED`,
      });
    }
    if (status === MessageStatus.UNKNOWN) {
      return this.store.recordChannelStatus(delivery.id, channel, 'UNKNOWN', {
        attemptId,
        errorCode: `${channel}_DELIVERY_UNKNOWN`,
      });
    }
    return null;
  }
}
