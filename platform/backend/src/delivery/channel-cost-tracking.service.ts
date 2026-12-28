import { Injectable } from '@nestjs/common';
import { DeliveryAttemptStatus, DeliveryChannel } from '@prisma/client';
import { DeliveryPolicySnapshot, DeliveryRecord } from './delivery.types';

@Injectable()
export class ChannelCostTrackingService {
  estimatedSmsCostAvoided(deliveries: DeliveryRecord[], policy: DeliveryPolicySnapshot): number {
    return deliveries.reduce((total, delivery) => {
      const whatsappDelivered = delivery.attempts.some((attempt) =>
        attempt.channel === DeliveryChannel.WHATSAPP && attempt.status === DeliveryAttemptStatus.DELIVERED);
      const paidAttempted = delivery.attempts.some((attempt) =>
        attempt.channel === DeliveryChannel.PAID_SMS && attempt.status !== DeliveryAttemptStatus.CANCELLED);
      if (!whatsappDelivered || paidAttempted) return total;
      return total + (delivery.message?.segmentCount ?? 1) * policy.paidSmsUnitCostCents;
    }, 0);
  }

  actualPaidSmsCost(deliveries: DeliveryRecord[]): number {
    return deliveries.reduce((total, delivery) => total + delivery.attempts
      .filter((attempt) => attempt.channel === DeliveryChannel.PAID_SMS)
      .reduce((sum, attempt) => sum + attempt.costCents, 0), 0);
  }

  deliveryRate(deliveries: DeliveryRecord[]): { delivered: number; resolved: number; rate: number } {
    const whatsapp = deliveries.flatMap((delivery) => delivery.attempts)
      .filter((attempt) => attempt.channel === DeliveryChannel.WHATSAPP);
    const delivered = whatsapp.filter((attempt) => attempt.status === DeliveryAttemptStatus.DELIVERED).length;
    const resolved = whatsapp.filter((attempt) =>
      attempt.status === DeliveryAttemptStatus.DELIVERED || attempt.status === DeliveryAttemptStatus.FAILED).length;
    return { delivered, resolved, rate: resolved ? delivered / resolved : 0 };
  }

  monthlySavingsByChannel(deliveries: DeliveryRecord[], policy: DeliveryPolicySnapshot): Array<{
    month: string;
    whatsappAvoidedCents: number;
    ownSimAvoidedCents: number;
    paidSmsSpendCents: number;
    whatsappCostCents: number;
    totalAvoidedCents: number;
    whatsappDeliveries: number;
    ownSimDeliveries: number;
    paidSmsDeliveries: number;
  }> {
    const buckets = new Map<string, {
      month: string;
      whatsappAvoidedCents: number;
      ownSimAvoidedCents: number;
      paidSmsSpendCents: number;
      whatsappCostCents: number;
      totalAvoidedCents: number;
      whatsappDeliveries: number;
      ownSimDeliveries: number;
      paidSmsDeliveries: number;
    }>();

    for (const delivery of deliveries) {
      const dt = delivery.createdAt instanceof Date ? delivery.createdAt : new Date(delivery.createdAt);
      if (Number.isNaN(dt.getTime())) continue;
      const month = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
      const bucket = buckets.get(month) ?? {
        month,
        whatsappAvoidedCents: 0,
        ownSimAvoidedCents: 0,
        paidSmsSpendCents: 0,
        whatsappCostCents: 0,
        totalAvoidedCents: 0,
        whatsappDeliveries: 0,
        ownSimDeliveries: 0,
        paidSmsDeliveries: 0,
      };

      const segments = Math.max(1, delivery.message?.segmentCount ?? 1);
      const avoidedCents = segments * policy.paidSmsUnitCostCents;
      const whatsappDelivered = delivery.attempts.some(
        (a) => a.channel === DeliveryChannel.WHATSAPP && a.status === DeliveryAttemptStatus.DELIVERED,
      );
      const ownSimDelivered = delivery.attempts.some(
        (a) => a.channel === DeliveryChannel.OWN_SIM && a.status === DeliveryAttemptStatus.DELIVERED,
      );
      const paidAttempted = delivery.attempts.some(
        (a) => a.channel === DeliveryChannel.PAID_SMS && a.status !== DeliveryAttemptStatus.CANCELLED,
      );

      for (const attempt of delivery.attempts) {
        if (attempt.channel === DeliveryChannel.WHATSAPP) {
          bucket.whatsappCostCents += attempt.costCents;
        } else if (attempt.channel === DeliveryChannel.PAID_SMS) {
          bucket.paidSmsSpendCents += attempt.costCents;
        }
      }

      if (whatsappDelivered && !paidAttempted) {
        bucket.whatsappAvoidedCents += avoidedCents;
        bucket.totalAvoidedCents += avoidedCents;
        bucket.whatsappDeliveries += 1;
      } else if (ownSimDelivered && !paidAttempted) {
        bucket.ownSimAvoidedCents += avoidedCents;
        bucket.totalAvoidedCents += avoidedCents;
        bucket.ownSimDeliveries += 1;
      } else if (paidAttempted) {
        bucket.paidSmsDeliveries += 1;
      }

      buckets.set(month, bucket);
    }

    return [...buckets.values()].sort((a, b) => a.month.localeCompare(b.month));
  }
}
