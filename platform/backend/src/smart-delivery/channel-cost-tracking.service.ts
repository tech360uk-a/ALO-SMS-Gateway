import { Injectable } from '@nestjs/common';
import { DeliveryChannel, MessageCategory, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ChannelPolicyView, isAuthCategory, isMarketingCategory } from './types';

export interface AnalyticsFilter {
  organizationId?: string;
  campaignId?: string;
  recipient?: string;
  category?: MessageCategory;
  channel?: DeliveryChannel;
  from?: Date;
  to?: Date;
}

@Injectable()
export class ChannelCostTrackingService {
  constructor(private readonly prisma: PrismaService) {}

  estimateChannelCostMicroUsd(
    policy: ChannelPolicyView,
    channel: DeliveryChannel,
    category: MessageCategory,
    segmentCount = 1,
  ): number {
    const segs = Math.max(segmentCount, 1);
    switch (channel) {
      case 'PAID_SMS':
        return policy.paidSmsCostMicroUsd * segs;
      case 'SIM_GATEWAY':
        return policy.simGatewayCostMicroUsd * segs;
      case 'WHATSAPP':
        if (isAuthCategory(category)) return policy.whatsappAuthCostMicroUsd;
        if (isMarketingCategory(category)) return policy.whatsappMarketingCostMicroUsd;
        return policy.whatsappUtilityCostMicroUsd;
      case 'EMAIL':
      default:
        return 0;
    }
  }

  /**
   * Computes exact avoided paid SMS cost when a message is delivered by WhatsApp or Own SIM.
   */
  computeAvoidedPaidSmsCostMicroUsd(
    policy: ChannelPolicyView,
    finalChannel: DeliveryChannel,
    category: MessageCategory,
    segmentCount = 1,
  ): number {
    const paidSmsCost = this.estimateChannelCostMicroUsd(policy, 'PAID_SMS', category, segmentCount);
    if (finalChannel === 'PAID_SMS') return 0;
    const actualCost = this.estimateChannelCostMicroUsd(policy, finalChannel, category, segmentCount);
    return Math.max(0, paidSmsCost - actualCost);
  }

  async getAnalytics(filter: AnalyticsFilter) {
    const where: Prisma.SmartDeliveryWhereInput = {};
    if (filter.organizationId) where.organizationId = filter.organizationId;
    if (filter.campaignId) where.campaignId = filter.campaignId;
    if (filter.recipient) where.recipient = { contains: filter.recipient.trim() };
    if (filter.category) where.category = filter.category;
    if (filter.channel) {
      where.OR = [
        { finalChannel: filter.channel },
        { currentChannel: filter.channel },
      ];
    }
    if (filter.from || filter.to) {
      where.createdAt = {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      };
    }

    const [
      totalDeliveries,
      waAttempts,
      waOtpDelivered,
      waOtpFailed,
      simDelivered,
      paidSmsDelivered,
      waDelivered,
      byChannelRaw,
      costAgg,
      fallbackReasonsRaw,
    ] = await Promise.all([
      this.prisma.smartDelivery.count({ where }),
      this.prisma.deliveryAttempt.count({
        where: {
          ...(filter.organizationId ? { organizationId: filter.organizationId } : {}),
          channel: 'WHATSAPP',
          ...(filter.from || filter.to
            ? {
                requestedAt: {
                  ...(filter.from ? { gte: filter.from } : {}),
                  ...(filter.to ? { lte: filter.to } : {}),
                },
              }
            : {}),
        },
      }),
      this.prisma.smartDelivery.count({
        where: { ...where, category: { in: ['OTP', 'AUTHENTICATION'] }, finalChannel: 'WHATSAPP', status: { in: ['DELIVERED', 'READ'] } },
      }),
      this.prisma.smartDelivery.count({
        where: {
          ...where,
          category: { in: ['OTP', 'AUTHENTICATION'] },
          attempts: { some: { channel: 'WHATSAPP', status: 'FAILED' } },
        },
      }),
      this.prisma.smartDelivery.count({
        where: { ...where, finalChannel: 'SIM_GATEWAY', status: { in: ['SENT', 'DELIVERED'] } },
      }),
      this.prisma.smartDelivery.count({
        where: { ...where, finalChannel: 'PAID_SMS', status: { in: ['SENT', 'DELIVERED'] } },
      }),
      this.prisma.smartDelivery.count({
        where: { ...where, finalChannel: 'WHATSAPP', status: { in: ['DELIVERED', 'READ'] } },
      }),
      this.prisma.smartDelivery.groupBy({
        by: ['finalChannel', 'status'],
        where,
        _count: { _all: true },
      }),
      this.prisma.smartDelivery.aggregate({
        where,
        _sum: {
          estimatedCostMicroUsd: true,
          avoidedSmsCostMicroUsd: true,
          cancelledFallbackJobs: true,
        },
      }),
      this.prisma.smartDelivery.groupBy({
        by: ['fallbackReason'],
        where: { ...where, fallbackReason: { not: null } },
        _count: { _all: true },
      }),
    ]);

    const waTotalAttempted = Math.max(waAttempts, waDelivered + waOtpFailed);
    const whatsappDeliveryRate = waTotalAttempted > 0
      ? Number(((waDelivered / waTotalAttempted) * 100).toFixed(1))
      : 0;

    return {
      totalDeliveries,
      totalWhatsAppMessages: waAttempts,
      whatsappDelivered: waDelivered,
      whatsappOtpSuccess: waOtpDelivered,
      whatsappOtpFailure: waOtpFailed,
      whatsappDeliveryRate,
      ownSimSmsCount: simDelivered,
      paidSmsCount: paidSmsDelivered,
      cancelledFallbackJobs: costAgg._sum.cancelledFallbackJobs ?? 0,
      estimatedSpendUsd: Number(((costAgg._sum.estimatedCostMicroUsd ?? 0) / 1_000_000).toFixed(4)),
      estimatedSmsCostAvoidedUsd: Number(((costAgg._sum.avoidedSmsCostMicroUsd ?? 0) / 1_000_000).toFixed(4)),
      byChannel: byChannelRaw.map((r) => ({
        channel: r.finalChannel ?? 'NONE',
        status: r.status,
        count: r._count._all,
      })),
      fallbackReasons: fallbackReasonsRaw.map((r) => ({
        reason: r.fallbackReason ?? 'NONE',
        count: r._count._all,
      })),
    };
  }
}
