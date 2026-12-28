import { Inject, Injectable } from '@nestjs/common';
import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  DeliveryMessageType,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  DELIVERY_STORE,
  DeliveryRecord,
  DeliveryStore,
} from './delivery.types';
import { DeliveryPolicyService } from './delivery-policy.service';
import { ChannelCostTrackingService } from './channel-cost-tracking.service';

export interface DeliveryAnalyticsFilter {
  campaignId?: string;
  recipient?: string;
  messageType?: DeliveryMessageType;
  channel?: DeliveryChannel;
  from?: Date;
  to?: Date;
}

@Injectable()
export class DeliveryAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_STORE) private readonly store: DeliveryStore,
    private readonly policies: DeliveryPolicyService,
    private readonly costs: ChannelCostTrackingService,
  ) {}

  private history(delivery: DeliveryRecord) {
    return {
      id: delivery.id,
      messageId: delivery.messageId,
      campaignId: delivery.campaignId,
      recipient: delivery.recipient,
      messageType: delivery.messageType,
      status: delivery.status,
      activeChannel: delivery.activeChannel,
      fallbackReason: delivery.fallbackReason,
      createdAt: delivery.createdAt,
      attempts: delivery.attempts.map((attempt) => ({
        channel: attempt.channel,
        status: attempt.status,
        providerMessageId: attempt.providerMessageId,
        errorCode: attempt.errorCode,
        costCents: attempt.costCents,
        fallbackReason: attempt.fallbackReason,
        acceptedAt: attempt.acceptedAt,
        deliveredAt: attempt.deliveredAt,
        failedAt: attempt.failedAt,
      })),
    };
  }

  async get(organizationId: string, filter: DeliveryAnalyticsFilter = {}) {
    const [deliveries, policy] = await Promise.all([
      this.store.list(organizationId, filter),
      this.policies.get(organizationId),
    ]);
    const attempts = deliveries.flatMap((delivery) => delivery.attempts);
    const countChannel = (channel: DeliveryChannel) => attempts.filter((attempt) => attempt.channel === channel).length;
    const deliveredChannel = (channel: DeliveryChannel) => deliveries.filter((delivery) =>
      delivery.status === 'DELIVERED' && delivery.activeChannel === channel).length;
    const whatsappOtp = deliveries.filter((delivery) => delivery.messageType === DeliveryMessageType.OTP)
      .flatMap((delivery) => delivery.attempts)
      .filter((attempt) => attempt.channel === DeliveryChannel.WHATSAPP);
    const rate = this.costs.deliveryRate(deliveries);
    const monthlySavingsByChannel = this.costs.monthlySavingsByChannel(deliveries, policy);
    const whatsappAvoidedCostCents = monthlySavingsByChannel.reduce((s, r) => s + r.whatsappAvoidedCents, 0);
    const ownSimAvoidedCostCents = monthlySavingsByChannel.reduce((s, r) => s + r.ownSimAvoidedCents, 0);
    return {
      organizationId,
      totals: {
        whatsappMessages: new Set(deliveries.filter((delivery) =>
          delivery.attempts.some((attempt) => attempt.channel === DeliveryChannel.WHATSAPP)).map((delivery) => delivery.id)).size,
        whatsappOtpSuccess: whatsappOtp.filter((attempt) => attempt.status === DeliveryAttemptStatus.DELIVERED).length,
        whatsappOtpFailure: whatsappOtp.filter((attempt) => attempt.status === DeliveryAttemptStatus.FAILED).length,
        ownSimSms: countChannel(DeliveryChannel.OWN_SIM),
        paidSms: countChannel(DeliveryChannel.PAID_SMS),
      },
      deliveredByChannel: {
        whatsapp: deliveredChannel(DeliveryChannel.WHATSAPP),
        ownSim: deliveredChannel(DeliveryChannel.OWN_SIM),
        paidSms: deliveredChannel(DeliveryChannel.PAID_SMS),
      },
      whatsappDeliveryRate: rate.rate,
      whatsappResolvedDeliveries: rate.resolved,
      estimatedSmsCostAvoidedCents: this.costs.estimatedSmsCostAvoided(deliveries, policy),
      whatsappAvoidedCostCents,
      ownSimAvoidedCostCents,
      monthlySavingsByChannel,
      actualPaidSmsCostCents: this.costs.actualPaidSmsCost(deliveries),
      actualWhatsAppCostCents: attempts
        .filter((attempt) => attempt.channel === DeliveryChannel.WHATSAPP)
        .reduce((sum, attempt) => sum + attempt.costCents, 0),
      actualOwnSimCostCents: attempts
        .filter((attempt) => attempt.channel === DeliveryChannel.OWN_SIM)
        .reduce((sum, attempt) => sum + attempt.costCents, 0),
      paidSmsUnitCostCents: policy.paidSmsUnitCostCents,
      history: deliveries.slice(0, 200).map((delivery) => this.history(delivery)),
    };
  }

  async recipients(organizationId: string, search?: string, take = 100) {
    return this.prisma.recipientChannel.findMany({
      where: {
        organizationId,
        ...(search ? { phone: { contains: search } } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: Math.min(Math.max(take, 1), 200),
      select: {
        id: true,
        contactId: true,
        phone: true,
        whatsappEligible: true,
        whatsappVerifiedAt: true,
        whatsappOptIn: true,
        whatsappOptInAt: true,
        marketingOptIn: true,
        marketingOptInAt: true,
        preferredChannel: true,
        smsFallbackAllowed: true,
        lastSuccessfulChannel: true,
        updatedAt: true,
      },
    });
  }
}
