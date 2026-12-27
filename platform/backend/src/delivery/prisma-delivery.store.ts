import { ConflictException, Injectable } from '@nestjs/common';
import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  DeliveryMessageType,
  MessageStatus,
  Prisma,
  SmartDeliveryStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ChannelStatusUpdate,
  CreateDeliveryRecordInput,
  DeliveryAttemptRecord,
  DeliveryRecord,
  DeliveryStore,
  DuplicateDeliveryError,
} from './delivery.types';

class FallbackClaimConflict extends Error {}

function canUpdateAttempt(
  current: DeliveryAttemptStatus,
  next: DeliveryAttemptStatus,
): boolean {
  if (current === next) return true;
  if (current === DeliveryAttemptStatus.DELIVERED ||
      current === DeliveryAttemptStatus.FAILED ||
      current === DeliveryAttemptStatus.CANCELLED) return false;
  if (current === DeliveryAttemptStatus.UNKNOWN) return next === DeliveryAttemptStatus.DELIVERED;
  if (current === DeliveryAttemptStatus.ACCEPTED) return next !== DeliveryAttemptStatus.PENDING;
  return true;
}

const FALLBACK_CLAIM_STATUSES: SmartDeliveryStatus[] = [
  SmartDeliveryStatus.PENDING,
  SmartDeliveryStatus.WHATSAPP_FAILED,
  SmartDeliveryStatus.WHATSAPP_UNKNOWN,
  SmartDeliveryStatus.UNKNOWN,
];

function initialMessageStatus(channel: DeliveryChannel | null, status: SmartDeliveryStatus): MessageStatus {
  if (status === SmartDeliveryStatus.DELIVERED) return MessageStatus.DELIVERED;
  if (status === SmartDeliveryStatus.FAILED || status === SmartDeliveryStatus.CANCELLED) return MessageStatus.FAILED;
  if (status === SmartDeliveryStatus.UNKNOWN) return MessageStatus.UNKNOWN;
  if (channel === DeliveryChannel.WHATSAPP || status === SmartDeliveryStatus.WHATSAPP_ACCEPTED ||
      status === SmartDeliveryStatus.PAID_SMS_SENT) return MessageStatus.SENDING;
  if (status === SmartDeliveryStatus.WHATSAPP_FAILED || status === SmartDeliveryStatus.WHATSAPP_UNKNOWN) {
    return MessageStatus.SENDING;
  }
  return MessageStatus.QUEUED;
}

@Injectable()
export class PrismaDeliveryStore implements DeliveryStore {
  constructor(private readonly prisma: PrismaService) {}

  private mapAttempt(row: any): DeliveryAttemptRecord {
    return {
      id: row.id,
      deliveryId: row.deliveryId,
      channel: row.channel,
      status: row.status,
      provider: row.provider,
      providerMessageId: row.providerMessageId,
      attempt: row.attempt,
      idempotencyKey: row.idempotencyKey,
      acceptedAt: row.acceptedAt,
      deliveredAt: row.deliveredAt,
      failedAt: row.failedAt,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      costCents: row.costCents,
      fallbackReason: row.fallbackReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapDelivery(row: any): DeliveryRecord {
    return {
      id: row.id,
      organizationId: row.organizationId,
      messageId: row.messageId,
      otpChallengeId: row.otpChallengeId,
      campaignId: row.campaignId,
      contactId: row.contactId,
      recipient: row.recipient,
      messageType: row.messageType,
      idempotencyKey: row.idempotencyKey,
      status: row.status,
      activeChannel: row.activeChannel,
      fallbackReason: row.fallbackReason,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      message: row.message ? {
        id: row.message.id,
        organizationId: row.message.organizationId,
        kind: row.message.kind,
        status: row.message.status,
        to: row.message.to,
        body: row.message.body,
        segmentCount: row.message.segmentCount,
        deliveryChannel: row.message.deliveryChannel,
        deliveryBlocked: row.message.deliveryBlocked,
        assignedDeviceId: row.message.assignedDeviceId,
        assignedAt: row.message.assignedAt,
        deliveredAt: row.message.deliveredAt,
        failedAt: row.message.failedAt,
        errorCode: row.message.errorCode,
        errorMessage: row.message.errorMessage,
      } : null,
      attempts: (row.attempts ?? []).map((attempt: any) => this.mapAttempt(attempt)),
    };
  }

  private async load(id: string, db: any = this.prisma): Promise<DeliveryRecord | null> {
    const row = await db.smartDelivery.findUnique({
      where: { id },
      include: { message: true, attempts: { orderBy: { createdAt: 'asc' } } },
    });
    return row ? this.mapDelivery(row) : null;
  }

  async findById(id: string): Promise<DeliveryRecord | null> {
    return this.load(id);
  }

  async findByIdempotency(organizationId: string, key: string): Promise<DeliveryRecord | null> {
    const row = await this.prisma.smartDelivery.findUnique({
      where: { organizationId_idempotencyKey: { organizationId, idempotencyKey: key } },
      include: { message: true, attempts: { orderBy: { createdAt: 'asc' } } },
    });
    return row ? this.mapDelivery(row) : null;
  }

  async create(input: CreateDeliveryRecordInput): Promise<DeliveryRecord> {
    try {
      return await this.prisma.$transaction(async (tx: any) => {
        const message = await tx.message.create({
          data: {
            organizationId: input.organizationId,
            kind: input.message.kind,
            status: initialMessageStatus(input.initialChannel, input.initialStatus),
            to: input.message.to,
            body: input.message.body,
            segmentCount: input.message.segmentCount,
            deliveryChannel: input.initialChannel,
            deliveryBlocked: input.initialStatus === SmartDeliveryStatus.DELIVERED,
            idempotencyKey: input.idempotencyKey ?? null,
            campaignId: input.campaignId ?? null,
            contactId: input.contactId ?? null,
            createdByApiKeyId: input.message.createdByApiKeyId ?? null,
          },
        });
        if (input.otpChallengeId) {
          const linked = await tx.otpChallenge.updateMany({
            where: {
              id: input.otpChallengeId,
              organizationId: input.organizationId,
              status: 'DISPATCHED',
              messageId: null,
              expiresAt: { gt: new Date() },
            },
            data: { messageId: message.id },
          });
          if (linked.count !== 1) {
            throw new ConflictException('OTP is expired, consumed, or no longer active');
          }
        }
        const delivery = await tx.smartDelivery.create({
          data: {
            organizationId: input.organizationId,
            messageId: message.id,
            otpChallengeId: input.otpChallengeId ?? null,
            campaignId: input.campaignId ?? null,
            contactId: input.contactId ?? null,
            recipient: input.recipient,
            messageType: input.messageType,
            idempotencyKey: input.idempotencyKey ?? null,
            status: input.initialStatus,
            activeChannel: input.initialChannel,
            expiresAt: input.expiresAt ?? null,
          },
        });
        if (input.initialChannel) {
          await tx.deliveryAttempt.create({
            data: {
              deliveryId: delivery.id,
              channel: input.initialChannel,
              status: DeliveryAttemptStatus.PENDING,
              attempt: 1,
              idempotencyKey: input.idempotencyKey ?? null,
            },
          });
        }
        const created = await this.load(delivery.id, tx);
        if (!created) throw new Error('Created delivery could not be loaded');
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new DuplicateDeliveryError();
      }
      throw error;
    }
  }

  async claimFallback(
    deliveryId: string,
    channel: DeliveryChannel,
    reason: string,
    allowUnknown = false,
  ): Promise<DeliveryRecord | null> {
    if (channel === DeliveryChannel.WHATSAPP) return null;
    try {
      return await this.prisma.$transaction(async (tx: any) => {
        const existing = await tx.smartDelivery.findUnique({
          where: { id: deliveryId },
          include: { message: true, attempts: true },
        });
        if (!existing || existing.status === SmartDeliveryStatus.DELIVERED ||
            existing.status === SmartDeliveryStatus.CANCELLED || existing.message?.deliveryBlocked) {
          throw new FallbackClaimConflict();
        }
        const whatsappAttempts = existing.attempts.filter((attempt: any) =>
          attempt.channel === DeliveryChannel.WHATSAPP);
        const whatsappDelivered = whatsappAttempts.some((attempt: any) =>
          attempt.status === DeliveryAttemptStatus.DELIVERED);
        const whatsappPending = whatsappAttempts.some((attempt: any) =>
          attempt.status === DeliveryAttemptStatus.PENDING);
        const whatsappAccepted = whatsappAttempts.some((attempt: any) =>
          attempt.status === DeliveryAttemptStatus.ACCEPTED) ||
          existing.status === SmartDeliveryStatus.WHATSAPP_ACCEPTED;
        const whatsappUnknown = whatsappAttempts.some((attempt: any) =>
          attempt.status === DeliveryAttemptStatus.UNKNOWN) ||
          existing.status === SmartDeliveryStatus.WHATSAPP_UNKNOWN;
        // A fallback race must not turn an in-flight WhatsApp request into a
        // second paid message. Unknown fallback requires an explicit policy
        // decision and is checked again by the router.
        if (whatsappDelivered || whatsappPending || whatsappAccepted ||
            (whatsappUnknown && !allowUnknown)) {
          throw new FallbackClaimConflict();
        }
        const claimed = await tx.smartDelivery.updateMany({
          where: {
            id: deliveryId,
            activeChannel: null,
            status: { in: FALLBACK_CLAIM_STATUSES },
          },
          data: { activeChannel: channel, status: SmartDeliveryStatus.PENDING, fallbackReason: reason },
        });
        if (claimed.count !== 1) throw new FallbackClaimConflict();
        const delivery = await tx.smartDelivery.findUnique({ where: { id: deliveryId } });
        if (!delivery) throw new FallbackClaimConflict();
        const attemptCount = await tx.deliveryAttempt.count({ where: { deliveryId } });
        await tx.deliveryAttempt.create({
          data: {
            deliveryId,
            channel,
            status: DeliveryAttemptStatus.PENDING,
            attempt: attemptCount + 1,
            idempotencyKey: `${deliveryId}:${channel}:${attemptCount + 1}`,
            fallbackReason: reason,
          },
        });
        if (delivery.messageId) {
          const messageUpdate = await tx.message.updateMany({
            where: { id: delivery.messageId, deliveryBlocked: false },
            data: { status: MessageStatus.QUEUED, deliveryChannel: channel, errorCode: null, errorMessage: null },
          });
          if (messageUpdate.count !== 1) throw new FallbackClaimConflict();
        }
        return this.load(deliveryId, tx);
      });
    } catch (error) {
      if (error instanceof FallbackClaimConflict) return null;
      throw error;
    }
  }

  async releaseFallback(deliveryId: string, channel: DeliveryChannel, reason: string): Promise<DeliveryRecord | null> {
    await this.prisma.$transaction(async (tx: any) => {
      await tx.smartDelivery.updateMany({
        where: {
          id: deliveryId,
          OR: [
            { activeChannel: channel, status: SmartDeliveryStatus.PENDING },
            { activeChannel: null, status: { in: [SmartDeliveryStatus.FAILED, SmartDeliveryStatus.UNKNOWN] } },
          ],
        },
        data: { activeChannel: null, status: SmartDeliveryStatus.WHATSAPP_FAILED, fallbackReason: reason },
      });
      await tx.deliveryAttempt.updateMany({
        where: { deliveryId, channel, status: DeliveryAttemptStatus.PENDING },
        data: { status: DeliveryAttemptStatus.FAILED, failedAt: new Date(), errorCode: 'CHANNEL_UNAVAILABLE', errorMessage: reason.slice(0, 500) },
      });
      const delivery = await tx.smartDelivery.findUnique({ where: { id: deliveryId }, select: { messageId: true } });
      if (delivery?.messageId) {
        await tx.message.updateMany({
          where: { id: delivery.messageId, deliveryChannel: channel, deliveryBlocked: false },
          data: { status: MessageStatus.QUEUED, deliveryChannel: null, errorCode: null, errorMessage: null },
        });
      }
    });
    return this.load(deliveryId);
  }

  async markWhatsAppAccepted(
    deliveryId: string,
    providerMessageId: string,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    await this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.smartDelivery.findUnique({ where: { id: deliveryId }, select: { status: true } });
      if (!existing || existing.status === SmartDeliveryStatus.CANCELLED || existing.status === SmartDeliveryStatus.DELIVERED) return;
      await tx.deliveryAttempt.updateMany({
        where: { deliveryId, channel: DeliveryChannel.WHATSAPP, status: DeliveryAttemptStatus.PENDING },
        data: {
          status: DeliveryAttemptStatus.ACCEPTED,
          provider: 'whatsapp_cloud_api',
          providerMessageId,
          acceptedAt: new Date(),
          costCents: costCents ?? undefined,
        },
      });
      await tx.smartDelivery.updateMany({
        where: {
          id: deliveryId,
          activeChannel: DeliveryChannel.WHATSAPP,
          status: { in: [SmartDeliveryStatus.PENDING, SmartDeliveryStatus.WHATSAPP_UNKNOWN] },
        },
        data: { status: SmartDeliveryStatus.WHATSAPP_ACCEPTED },
      });
      const delivery = await tx.smartDelivery.findUnique({ where: { id: deliveryId }, select: { messageId: true } });
      if (delivery?.messageId) {
        await tx.message.updateMany({
          where: { id: delivery.messageId, deliveryChannel: DeliveryChannel.WHATSAPP, deliveryBlocked: false },
          data: { status: MessageStatus.SENDING, errorCode: null, errorMessage: null },
        });
      }
    });
    return this.load(deliveryId);
  }

  async markWhatsAppFailed(
    deliveryId: string,
    reason: string,
    unknown = false,
    providerMessageId?: string | null,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    await this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.smartDelivery.findUnique({ where: { id: deliveryId }, select: { status: true } });
      if (!existing || existing.status === SmartDeliveryStatus.CANCELLED || existing.status === SmartDeliveryStatus.DELIVERED) return;
      const status = unknown ? DeliveryAttemptStatus.UNKNOWN : DeliveryAttemptStatus.FAILED;
      await tx.deliveryAttempt.updateMany({
        where: {
          deliveryId,
          channel: DeliveryChannel.WHATSAPP,
          status: { in: [DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED, DeliveryAttemptStatus.UNKNOWN] },
        },
        data: {
          status,
          failedAt: unknown ? null : new Date(),
          errorCode: unknown ? 'DELIVERY_UNKNOWN' : 'WHATSAPP_DELIVERY_FAILED',
          errorMessage: reason.slice(0, 500),
          providerMessageId: providerMessageId ?? undefined,
          costCents: costCents ?? undefined,
        },
      });
      await tx.smartDelivery.updateMany({
        where: {
          id: deliveryId,
          activeChannel: DeliveryChannel.WHATSAPP,
          status: { in: [SmartDeliveryStatus.PENDING, SmartDeliveryStatus.WHATSAPP_ACCEPTED, SmartDeliveryStatus.WHATSAPP_UNKNOWN] },
        },
        data: {
          status: unknown ? SmartDeliveryStatus.WHATSAPP_UNKNOWN : SmartDeliveryStatus.WHATSAPP_FAILED,
          activeChannel: null,
          fallbackReason: reason,
        },
      });
    });
    return this.load(deliveryId);
  }

  async markWhatsAppDelivered(
    deliveryId: string,
    providerMessageId?: string | null,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    return this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.smartDelivery.findUnique({ where: { id: deliveryId } });
      if (!existing) return null;
      if (existing.status === SmartDeliveryStatus.DELIVERED || existing.status === SmartDeliveryStatus.CANCELLED) return this.load(deliveryId, tx);
      await tx.deliveryAttempt.updateMany({
        where: {
          deliveryId,
          channel: DeliveryChannel.WHATSAPP,
          status: { in: [
            DeliveryAttemptStatus.PENDING,
            DeliveryAttemptStatus.ACCEPTED,
            DeliveryAttemptStatus.UNKNOWN,
            DeliveryAttemptStatus.FAILED,
          ] },
        },
        data: {
          status: DeliveryAttemptStatus.DELIVERED,
          providerMessageId: providerMessageId ?? undefined,
          deliveredAt: new Date(),
          costCents: costCents ?? undefined,
          errorCode: null,
          errorMessage: null,
        },
      });
      await tx.smartDelivery.updateMany({
        where: { id: deliveryId, status: { notIn: [SmartDeliveryStatus.DELIVERED, SmartDeliveryStatus.CANCELLED] } },
        data: { status: SmartDeliveryStatus.DELIVERED, activeChannel: DeliveryChannel.WHATSAPP, fallbackReason: null },
      });
      if (existing.messageId) {
        await tx.message.updateMany({
          where: { id: existing.messageId, deliveryBlocked: false },
          data: {
            status: MessageStatus.DELIVERED,
            deliveredAt: new Date(),
            deliveryChannel: DeliveryChannel.WHATSAPP,
            deliveryBlocked: true,
            assignedDeviceId: null,
            assignedAt: null,
            errorCode: null,
            errorMessage: null,
          },
        });
      }
      // Cancel every not-yet-submitted fallback attempt in the same transaction.
      await tx.deliveryAttempt.updateMany({
        where: {
          deliveryId,
          channel: { not: DeliveryChannel.WHATSAPP },
          status: { in: [DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] },
        },
        data: { status: DeliveryAttemptStatus.CANCELLED, errorCode: 'CANCELLED_WHATSAPP_DELIVERED' },
      });
      await tx.recipientChannel.updateMany({
        where: { organizationId: existing.organizationId, phone: existing.recipient },
        data: { lastSuccessfulChannel: DeliveryChannel.WHATSAPP },
      });
      return this.load(deliveryId, tx);
    });
  }

  async recordChannelStatus(
    deliveryId: string,
    channel: DeliveryChannel,
    status: 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN',
    update: ChannelStatusUpdate = {},
  ): Promise<DeliveryRecord | null> {
    if (channel === DeliveryChannel.WHATSAPP) {
      if (status === 'DELIVERED') return this.markWhatsAppDelivered(deliveryId, update.providerMessageId, update.costCents);
      if (status === 'ACCEPTED' && update.providerMessageId) {
        return this.markWhatsAppAccepted(deliveryId, update.providerMessageId, update.costCents);
      }
      return this.markWhatsAppFailed(deliveryId, update.errorMessage ?? 'WhatsApp delivery failed', status === 'UNKNOWN', update.providerMessageId, update.costCents);
    }
    return this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.smartDelivery.findUnique({ where: { id: deliveryId } });
      if (!existing || existing.status === SmartDeliveryStatus.DELIVERED || existing.status === SmartDeliveryStatus.CANCELLED) return this.load(deliveryId, tx);
      const selectedAttempt = await tx.deliveryAttempt.findFirst({
        where: {
          deliveryId,
          channel,
          ...(update.attemptId ? { id: update.attemptId } : {}),
          status: { not: DeliveryAttemptStatus.CANCELLED },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true },
      });
      if (!selectedAttempt) return this.load(deliveryId, tx);
      const attemptStatus = status === 'ACCEPTED' ? DeliveryAttemptStatus.ACCEPTED :
        status === 'DELIVERED' ? DeliveryAttemptStatus.DELIVERED :
          status === 'UNKNOWN' ? DeliveryAttemptStatus.UNKNOWN : DeliveryAttemptStatus.FAILED;
      if (!canUpdateAttempt(selectedAttempt.status, attemptStatus)) {
        return this.load(deliveryId, tx);
      }
      await tx.deliveryAttempt.updateMany({
        where: { id: selectedAttempt.id },
        data: {
          status: attemptStatus,
          providerMessageId: update.providerMessageId ?? undefined,
          acceptedAt: status === 'ACCEPTED' ? new Date() : undefined,
          deliveredAt: status === 'DELIVERED' ? new Date() : undefined,
          failedAt: status === 'FAILED' ? new Date() : undefined,
          errorCode: update.errorCode ?? (status === 'FAILED' ? 'CHANNEL_FAILED' : undefined),
          errorMessage: update.errorMessage ?? undefined,
          ...(update.costCents !== undefined ? { costCents: update.costCents } : {}),
          fallbackReason: update.fallbackReason ?? undefined,
        },
      });
      if (status === 'DELIVERED') {
        await tx.smartDelivery.updateMany({
          where: { id: deliveryId, status: { notIn: [SmartDeliveryStatus.DELIVERED, SmartDeliveryStatus.CANCELLED] } },
          data: { status: SmartDeliveryStatus.DELIVERED, activeChannel: channel, fallbackReason: null },
        });
        if (existing.messageId) {
          await tx.message.updateMany({
            where: { id: existing.messageId, deliveryBlocked: false },
            data: {
              status: MessageStatus.DELIVERED,
              deliveredAt: new Date(),
              deliveryChannel: channel,
              deliveryBlocked: true,
              assignedDeviceId: null,
              assignedAt: null,
              errorCode: null,
              errorMessage: null,
            },
          });
        }
        await tx.recipientChannel.updateMany({
          where: { organizationId: existing.organizationId, phone: existing.recipient },
          data: { lastSuccessfulChannel: channel },
        });
      } else if (status === 'ACCEPTED') {
        await tx.smartDelivery.updateMany({
          where: { id: deliveryId, activeChannel: channel },
          data: { status: channel === DeliveryChannel.OWN_SIM ? SmartDeliveryStatus.OWN_SIM_QUEUED : SmartDeliveryStatus.PAID_SMS_SENT },
        });
        if (existing.messageId) {
          await tx.message.updateMany({
            where: { id: existing.messageId, deliveryBlocked: false },
            data: {
              status: channel === DeliveryChannel.OWN_SIM ? MessageStatus.QUEUED : MessageStatus.SENDING,
              deliveryChannel: channel,
            },
          });
        }
      } else {
        await tx.smartDelivery.updateMany({
          where: { id: deliveryId, activeChannel: channel },
          data: { status: status === 'UNKNOWN' ? SmartDeliveryStatus.UNKNOWN : SmartDeliveryStatus.FAILED, activeChannel: null },
        });
        if (existing.messageId) {
          await tx.message.updateMany({
            where: { id: existing.messageId, deliveryBlocked: false },
            data: {
              status: status === 'UNKNOWN' ? MessageStatus.UNKNOWN : MessageStatus.FAILED,
              failedAt: status === 'FAILED' ? new Date() : undefined,
              errorCode: update.errorCode ?? 'CHANNEL_FAILED',
              errorMessage: update.errorMessage ?? null,
            },
          });
        }
      }
      return this.load(deliveryId, tx);
    });
  }

  async failDelivery(deliveryId: string, reason: string): Promise<DeliveryRecord | null> {
    return this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.smartDelivery.findUnique({
        where: { id: deliveryId },
        select: { status: true, message: { select: { status: true } } },
      });
      if (existing?.status === SmartDeliveryStatus.WHATSAPP_UNKNOWN ||
          existing?.message?.status === MessageStatus.UNKNOWN) {
        await tx.smartDelivery.updateMany({
          where: { id: deliveryId },
          data: { fallbackReason: reason },
        });
        return this.load(deliveryId, tx);
      }
      await tx.smartDelivery.updateMany({
        where: { id: deliveryId, status: { notIn: [SmartDeliveryStatus.DELIVERED, SmartDeliveryStatus.CANCELLED] } },
        data: { status: SmartDeliveryStatus.FAILED, activeChannel: null, fallbackReason: reason },
      });
      const delivery = await tx.smartDelivery.findUnique({ where: { id: deliveryId }, select: { messageId: true } });
      if (delivery?.messageId) {
        await tx.message.updateMany({
          where: { id: delivery.messageId, deliveryBlocked: false },
          data: {
            status: MessageStatus.FAILED,
            failedAt: new Date(),
            deliveryBlocked: true,
            assignedDeviceId: null,
            assignedAt: null,
            errorCode: 'DELIVERY_FAILED',
            errorMessage: reason.slice(0, 500),
          },
        });
      }
      await tx.deliveryAttempt.updateMany({
        where: { deliveryId, status: { in: [DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] } },
        data: { status: DeliveryAttemptStatus.CANCELLED, errorCode: 'DELIVERY_FAILED' },
      });
      return this.load(deliveryId, tx);
    });
  }

  async cancelPendingFallback(deliveryId: string): Promise<void> {
    await this.prisma.deliveryAttempt.updateMany({
      where: {
        deliveryId,
        channel: { not: DeliveryChannel.WHATSAPP },
        status: { in: [DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] },
      },
      data: { status: DeliveryAttemptStatus.CANCELLED, errorCode: 'CANCELLED_WHATSAPP_DELIVERED' },
    });
  }

  async cancelPending(deliveryId: string, reason: string, channel?: DeliveryChannel): Promise<DeliveryRecord | null> {
    return this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.smartDelivery.findUnique({
        where: { id: deliveryId },
        select: {
          id: true, messageId: true, status: true, activeChannel: true,
          message: { select: { deliveryChannel: true, status: true } },
        },
      });
      if (!existing || existing.status === SmartDeliveryStatus.DELIVERED ||
          existing.status === SmartDeliveryStatus.CANCELLED ||
          existing.message?.status === MessageStatus.DELIVERED) {
        return this.load(deliveryId, tx);
      }
      if (channel && existing.activeChannel !== channel && existing.message?.deliveryChannel !== channel) {
        return this.load(deliveryId, tx);
      }
      const cancelled = await tx.smartDelivery.updateMany({
        where: { id: deliveryId, status: { notIn: [SmartDeliveryStatus.DELIVERED, SmartDeliveryStatus.CANCELLED] } },
        data: { status: SmartDeliveryStatus.CANCELLED, activeChannel: null, fallbackReason: reason },
      });
      if (cancelled.count !== 1) return this.load(deliveryId, tx);
      if (existing.messageId) {
        await tx.message.updateMany({
          where: { id: existing.messageId, deliveryBlocked: false, status: { not: MessageStatus.DELIVERED } },
          data: {
            status: existing.message?.status === MessageStatus.UNKNOWN
              ? MessageStatus.UNKNOWN : MessageStatus.FAILED,
            failedAt: existing.message?.status === MessageStatus.UNKNOWN ? undefined : new Date(),
            deliveryBlocked: true,
            assignedDeviceId: null,
            assignedAt: null,
            errorCode: reason.slice(0, 200),
            errorMessage: reason.slice(0, 500),
          },
        });
      }
      await tx.deliveryAttempt.updateMany({
        where: {
          deliveryId,
          ...(channel ? { channel } : {}),
          status: { in: [DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] },
        },
        data: { status: DeliveryAttemptStatus.CANCELLED, errorCode: reason.slice(0, 200) },
      });
      return this.load(deliveryId, tx);
    });
  }

  async list(organizationId: string, filter: {
    campaignId?: string;
    recipient?: string;
    messageType?: DeliveryMessageType;
    channel?: DeliveryChannel;
    from?: Date;
    to?: Date;
  } = {}): Promise<DeliveryRecord[]> {
    const where: Prisma.SmartDeliveryWhereInput = { organizationId };
    if (filter.campaignId) where.campaignId = filter.campaignId;
    if (filter.recipient) where.recipient = filter.recipient;
    if (filter.messageType) where.messageType = filter.messageType;
    if (filter.channel) where.attempts = { some: { channel: filter.channel } };
    if (filter.from || filter.to) {
      where.createdAt = { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) };
    }
    const rows = await this.prisma.smartDelivery.findMany({
      where,
      include: { message: true, attempts: { orderBy: { createdAt: 'asc' } } },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    return rows.map((row) => this.mapDelivery(row));
  }
}
