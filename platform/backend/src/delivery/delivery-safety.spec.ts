import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  DeliveryMessageType,
  SmartDeliveryStatus,
} from '@prisma/client';
import { InMemoryDeliveryStore } from './in-memory-delivery.store';

const ORG = 'org-safety';
const PHONE = '+8801711000101';

async function deliveryWithWhatsApp(store: InMemoryDeliveryStore) {
  const delivery = await store.create({
    organizationId: ORG,
    recipient: PHONE,
    messageType: DeliveryMessageType.SMS,
    initialChannel: DeliveryChannel.WHATSAPP,
    initialStatus: SmartDeliveryStatus.PENDING,
    message: { to: PHONE, body: 'safety', kind: 'SMS', segmentCount: 1 },
  });
  return delivery;
}

describe('delivery state-machine safety', () => {
  it('cancels a pending paid-SMS attempt when WhatsApp is delivered and preserves its reported cost', async () => {
    const store = new InMemoryDeliveryStore();
    const delivery = await deliveryWithWhatsApp(store);
    await store.markWhatsAppFailed(delivery.id, 'REJECTED');
    const claimed = await store.claimFallback(delivery.id, DeliveryChannel.PAID_SMS, 'fallback');
    expect(claimed).not.toBeNull();
    const paid = claimed!.attempts.find((attempt) => attempt.channel === DeliveryChannel.PAID_SMS)!;
    await store.recordChannelStatus(delivery.id, DeliveryChannel.PAID_SMS, 'ACCEPTED', {
      attemptId: paid.id,
      costCents: 17,
      providerMessageId: 'paid-1',
    });

    await store.markWhatsAppDelivered(delivery.id, 'wa-1', 4);
    const final = await store.findById(delivery.id);
    expect(final?.status).toBe(SmartDeliveryStatus.DELIVERED);
    expect(final?.activeChannel).toBe(DeliveryChannel.WHATSAPP);
    expect(final?.attempts.find((attempt) => attempt.id === paid.id)).toEqual(expect.objectContaining({
      status: DeliveryAttemptStatus.CANCELLED,
      costCents: 17,
    }));
    expect(final?.message?.deliveryBlocked).toBe(true);

    // A late paid-SMS callback cannot resurrect the cancelled attempt or
    // overwrite the WhatsApp delivery and its actual cost.
    await store.recordChannelStatus(delivery.id, DeliveryChannel.PAID_SMS, 'DELIVERED', {
      attemptId: paid.id,
      costCents: 99,
    });
    expect((await store.findById(delivery.id))?.attempts.find((attempt) => attempt.id === paid.id)?.costCents)
      .toBe(17);
  });

  it('correlates a status update to the requested attempt and never regresses delivery', async () => {
    const store = new InMemoryDeliveryStore();
    const delivery = await deliveryWithWhatsApp(store);
    await store.markWhatsAppFailed(delivery.id, 'REJECTED');
    const first = await store.claimFallback(delivery.id, DeliveryChannel.OWN_SIM, 'first');
    const firstAttempt = first!.attempts.find((attempt) => attempt.channel === DeliveryChannel.OWN_SIM)!;
    await store.releaseFallback(delivery.id, DeliveryChannel.OWN_SIM, 'unavailable');
    const second = await store.claimFallback(delivery.id, DeliveryChannel.OWN_SIM, 'second');
    const secondAttempt = second!.attempts.find((attempt) =>
      attempt.channel === DeliveryChannel.OWN_SIM && attempt.id !== firstAttempt.id)!;

    await store.recordChannelStatus(delivery.id, DeliveryChannel.OWN_SIM, 'ACCEPTED', {
      attemptId: firstAttempt.id,
    });
    let current = await store.findById(delivery.id);
    expect(current?.attempts.find((attempt) => attempt.id === secondAttempt.id)?.status)
      .toBe(DeliveryAttemptStatus.PENDING);

    await store.recordChannelStatus(delivery.id, DeliveryChannel.OWN_SIM, 'DELIVERED', {
      attemptId: secondAttempt.id,
    });
    await store.recordChannelStatus(delivery.id, DeliveryChannel.OWN_SIM, 'FAILED', {
      attemptId: secondAttempt.id,
      errorCode: 'STALE_FAILURE',
    });
    current = await store.findById(delivery.id);
    expect(current?.status).toBe(SmartDeliveryStatus.DELIVERED);
    expect(current?.attempts.find((attempt) => attempt.id === secondAttempt.id)?.status)
      .toBe(DeliveryAttemptStatus.DELIVERED);
  });

  it('does not estimate an attempt cost when the provider omits a numeric cost', async () => {
    const store = new InMemoryDeliveryStore();
    const delivery = await deliveryWithWhatsApp(store);
    await store.markWhatsAppFailed(delivery.id, 'REJECTED');
    const claimed = await store.claimFallback(delivery.id, DeliveryChannel.PAID_SMS, 'fallback');
    const paid = claimed!.attempts.find((attempt) => attempt.channel === DeliveryChannel.PAID_SMS)!;
    await store.recordChannelStatus(delivery.id, DeliveryChannel.PAID_SMS, 'ACCEPTED', {
      attemptId: paid.id,
      // No costCents: the store must retain zero/unknown rather than inventing a charge.
    });
    expect((await store.findById(delivery.id))?.attempts.find((attempt) => attempt.id === paid.id)?.costCents)
      .toBe(0);
  });
});
