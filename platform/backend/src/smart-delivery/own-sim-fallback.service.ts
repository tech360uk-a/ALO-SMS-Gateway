import { Injectable } from '@nestjs/common';
import { MessageCategory } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MessagesService } from '../messages/messages.service';
import { ChannelAttemptResult, isAuthCategory } from './types';

/**
 * Dispatches fallback SMS to the organization's own paired Android SIM gateway.
 * Supports atomic cancellation when WhatsApp confirms delivery before the SIM sends.
 */
@Injectable()
export class OwnSimFallbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
  ) {}

  async countOnlineDevices(organizationId: string): Promise<number> {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000);
    return this.prisma.device.count({
      where: {
        organizationId,
        status: 'ACTIVE',
        lastHeartbeatAt: { gte: fiveMinutesAgo },
      },
    });
  }

  async send(input: {
    organizationId: string;
    smartDeliveryId: string;
    to: string;
    body: string;
    category: MessageCategory;
    idempotencyKey: string;
    campaignId?: string | null;
    contactId?: string | null;
    preferredDeviceId?: string | null;
    createdByApiKeyId?: string | null;
    actorUserId?: string | null;
    skipSuppressionCheck?: boolean;
    skipQuotaCheck?: boolean;
  }): Promise<ChannelAttemptResult> {
    const onlineDevices = await this.countOnlineDevices(input.organizationId);
    if (onlineDevices <= 0 && !input.preferredDeviceId) {
      return {
        channel: 'SIM_GATEWAY',
        status: 'FAILED',
        errorCode: 'NO_ONLINE_SIM_DEVICE',
        errorMessage: 'No online Android SIM gateway device is currently connected for this organization.',
        metadata: { onlineDevices: 0 },
      };
    }

    try {
      const msg = await this.messages.create({
        organizationId: input.organizationId,
        to: input.to,
        body: input.body,
        kind: isAuthCategory(input.category) ? 'OTP' : 'SMS',
        idempotencyKey: `sd:${input.idempotencyKey}`,
        preferredDeviceId: input.preferredDeviceId ?? null,
        campaignId: input.campaignId ?? null,
        contactId: input.contactId ?? null,
        createdByApiKeyId: input.createdByApiKeyId ?? null,
        actorUserId: input.actorUserId ?? null,
        skipSuppressionCheck: input.skipSuppressionCheck ?? isAuthCategory(input.category),
        skipQuotaCheck: input.skipQuotaCheck ?? isAuthCategory(input.category),
        smartDeliveryId: input.smartDeliveryId,
        deliveryChannel: 'SIM_GATEWAY',
      });

      return {
        channel: 'SIM_GATEWAY',
        status: msg.status === 'DELIVERED' ? 'DELIVERED' : 'ACCEPTED',
        providerMessageId: msg.id,
        linkedMessageId: msg.id,
        costMicroUsd: 0,
        liveStatus: 'LIVE',
        metadata: { onlineDevices, simMessageStatus: msg.status },
      };
    } catch (err) {
      return {
        channel: 'SIM_GATEWAY',
        status: 'FAILED',
        errorCode: 'SIM_GATEWAY_REJECTED',
        errorMessage: err instanceof Error ? err.message : 'SIM gateway enqueue failed',
      };
    }
  }

  /**
   * Atomically cancels queued/accepted SIM fallback messages when WhatsApp confirms delivery.
   * Never cancels a message that has already been DELIVERED.
   */
  async cancelPendingForDelivery(
    organizationId: string,
    smartDeliveryId: string,
  ): Promise<number> {
    const res = await this.prisma.message.updateMany({
      where: {
        organizationId,
        smartDeliveryId,
        status: { in: ['QUEUED', 'ACCEPTED', 'ASSIGNED'] },
      },
      data: {
        status: 'FAILED',
        failedAt: new Date(),
        errorCode: 'CANCELLED_WHATSAPP_DELIVERED',
        errorMessage: 'Cancelled automatically because WhatsApp confirmed delivery.',
        cancelledByChannel: 'WHATSAPP',
      },
    });
    return res.count;
  }
}
