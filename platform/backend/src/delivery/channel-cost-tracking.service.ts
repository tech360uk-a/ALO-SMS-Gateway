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
}
