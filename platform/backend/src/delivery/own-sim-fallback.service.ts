import { Inject, Injectable } from '@nestjs/common';
import { DeliveryChannel, MessageStatus, OtpStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { QueuesService } from '../queues/queues.service';
import { ChannelSendResult, DELIVERY_STORE, DeliveryPolicySnapshot, DeliveryRecord, DeliveryStore } from './delivery.types';

@Injectable()
export class OwnSimFallbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueuesService,
    @Inject(DELIVERY_STORE) private readonly store: DeliveryStore,
  ) {}

  private async otpIsActive(delivery: DeliveryRecord): Promise<boolean> {
    if (!delivery.otpChallengeId) return true;
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { id: delivery.otpChallengeId, organizationId: delivery.organizationId },
      select: { status: true, expiresAt: true },
    });
    return Boolean(challenge && challenge.status === OtpStatus.DISPATCHED && challenge.expiresAt.getTime() > Date.now());
  }

  async send(delivery: DeliveryRecord, policy: DeliveryPolicySnapshot): Promise<ChannelSendResult> {
    if (!policy.ownSimEnabled) return { status: 'UNAVAILABLE', reason: 'OWN_SIM_DISABLED' };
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
    if (!current || current.status === 'DELIVERED' || current.message?.deliveryBlocked) {
      return { status: 'UNAVAILABLE', reason: 'DELIVERY_ALREADY_COMPLETED' };
    }
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000);
    const onlineDevices = await this.prisma.device.count({
      where: {
        organizationId: delivery.organizationId,
        status: 'ACTIVE',
        lastHeartbeatAt: { gte: fiveMinutesAgo },
      },
    });
    if (!onlineDevices) return { status: 'UNAVAILABLE', reason: 'NO_ONLINE_OWN_SIM_DEVICE' };
    if (!delivery.messageId) return { status: 'UNAVAILABLE', reason: 'DELIVERY_MESSAGE_MISSING' };

    const updated = await this.prisma.message.updateMany({
      where: {
        id: delivery.messageId,
        organizationId: delivery.organizationId,
        deliveryBlocked: false,
        status: { in: ['QUEUED', 'FAILED'] },
      },
      data: {
        status: MessageStatus.QUEUED,
        deliveryChannel: DeliveryChannel.OWN_SIM,
        assignedDeviceId: null,
        assignedAt: null,
        errorCode: null,
        errorMessage: null,
      },
    });
    if (updated.count !== 1) return { status: 'UNAVAILABLE', reason: 'OWN_SIM_JOB_NO_LONGER_CLAIMABLE' };
    await this.store.recordChannelStatus(delivery.id, DeliveryChannel.OWN_SIM, 'ACCEPTED');
    try {
      await this.queues.enqueueAssign(delivery.messageId);
    } catch (error) {
      await this.store.recordChannelStatus(delivery.id, DeliveryChannel.OWN_SIM, 'FAILED', {
        errorCode: 'OWN_SIM_QUEUE_FAILED',
        errorMessage: error instanceof Error ? error.message.slice(0, 500) : 'Own SIM queue failed',
      });
      return { status: 'FAILED', reason: 'OWN_SIM_QUEUE_FAILED' };
    }
    return { status: 'QUEUED', reason: 'OWN_SIM_QUEUED' };
  }
}
