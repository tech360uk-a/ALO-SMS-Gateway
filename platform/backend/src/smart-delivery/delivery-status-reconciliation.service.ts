import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';

export interface ReconciliationResult {
  smartDeliveryId: string;
  resolved: boolean;
  outcome: 'DELIVERED' | 'READ' | 'FAILED' | 'STILL_PENDING' | 'EXPIRED';
  errorCode?: string;
}

/**
 * Reconciles ambiguous (UNKNOWN / provider timeout) or overdue ACCEPTED WhatsApp
 * deliveries BEFORE any fallback channel (especially paid SMS) is allowed to claim delivery.
 */
@Injectable()
export class DeliveryStatusReconciliationService {
  private readonly logger = new Logger('DeliveryStatusReconciliationService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsAppDeliveryService,
  ) {}

  async reconcile(smartDeliveryId: string): Promise<ReconciliationResult> {
    const sd = await this.prisma.smartDelivery.findUnique({
      where: { id: smartDeliveryId },
    });
    if (!sd) {
      return { smartDeliveryId, resolved: true, outcome: 'FAILED', errorCode: 'NOT_FOUND' };
    }

    // Terminal WhatsApp success already recorded via webhook.
    if (sd.status === 'DELIVERED' || sd.status === 'READ') {
      return { smartDeliveryId, resolved: true, outcome: sd.status };
    }

    // Expired OTP or message must never fall back to any channel.
    if (sd.expiresAt && sd.expiresAt.getTime() <= Date.now()) {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ', 'EXPIRED'] } },
        data: { status: 'EXPIRED', reconciliationRequired: false, reconciledAt: new Date() },
      });
      return { smartDeliveryId, resolved: true, outcome: 'EXPIRED', errorCode: 'MESSAGE_EXPIRED' };
    }

    // Query official provider status boundary where available.
    const providerCheck = await this.whatsapp.queryDeliveryStatus(sd.providerMessageId);
    const now = new Date();

    if (providerCheck.status === 'DELIVERED' || providerCheck.status === 'READ') {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ'] } },
        data: {
          status: providerCheck.status,
          finalChannel: 'WHATSAPP',
          deliveredAt: now,
          completedAt: now,
          reconciliationRequired: false,
          reconciledAt: now,
        },
      });
      return { smartDeliveryId, resolved: true, outcome: providerCheck.status };
    }

    if (providerCheck.status === 'FAILED') {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ'] } },
        data: {
          status: 'FAILED',
          failedAt: now,
          providerErrorCode: providerCheck.errorCode ?? 'RECONCILED_FAILED',
          reconciliationRequired: false,
          reconciledAt: now,
        },
      });
      return {
        smartDeliveryId,
        resolved: true,
        outcome: 'FAILED',
        errorCode: providerCheck.errorCode ?? 'RECONCILED_FAILED',
      };
    }

    // Still unknown / pending: check whether the fallback deadline has passed.
    await this.prisma.smartDelivery.update({
      where: { id: sd.id },
      data: { reconciledAt: now },
    });

    if (sd.fallbackDeadlineAt && sd.fallbackDeadlineAt.getTime() <= now.getTime()) {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ', 'EXPIRED'] } },
        data: { reconciliationRequired: false, reconciledAt: now },
      });
      this.logger.warn(`Delivery ${sd.id} unresolved past deadline after reconciliation; eligible for policy fallback.`);
      return {
        smartDeliveryId,
        resolved: true,
        outcome: 'FAILED',
        errorCode: 'WHATSAPP_DELIVERY_TIMEOUT',
      };
    }

    return { smartDeliveryId, resolved: false, outcome: 'STILL_PENDING' };
  }
}
