import {
  DeliveryChannel,
  DeliveryMessageType,
  SmartDeliveryStatus,
} from '@prisma/client';
import { InMemoryDeliveryStore } from './in-memory-delivery.store';
import { PaidSmsFallbackService } from './paid-sms-fallback.service';

const ORG = 'org-paid';
const PHONE = '+8801711000101';

async function claimedPaidDelivery(store: InMemoryDeliveryStore) {
  const delivery = await store.create({
    organizationId: ORG,
    recipient: PHONE,
    messageType: DeliveryMessageType.SMS,
    initialChannel: DeliveryChannel.WHATSAPP,
    initialStatus: SmartDeliveryStatus.PENDING,
    message: { to: PHONE, body: 'paid fallback', kind: 'SMS', segmentCount: 3 },
  });
  await store.markWhatsAppFailed(delivery.id, 'REJECTED');
  return (await store.claimFallback(delivery.id, DeliveryChannel.PAID_SMS, 'fallback'))!;
}

function policy() {
  return {
    paidSmsEnabled: true,
    smsFallbackAllowed: true,
    paidSmsUnitCostCents: 25,
  } as any;
}

describe('PaidSmsFallbackService cost accounting', () => {
  it('does not turn the configured unit price into an actual provider charge', async () => {
    const store = new InMemoryDeliveryStore();
    const delivery = await claimedPaidDelivery(store);
    const provider = { send: jest.fn(async () => ({ status: 'ACCEPTED', reason: 'OK' })) };
    const prisma: any = {
      recipientChannel: { findUnique: jest.fn(async () => ({ smsFallbackAllowed: true })) },
    };
    const service = new PaidSmsFallbackService(prisma, store, provider as any);

    const result = await service.send(delivery, policy());
    expect(result.costCents).toBeUndefined();
    const attempt = (await store.findById(delivery.id))!.attempts
      .find((item) => item.channel === DeliveryChannel.PAID_SMS)!;
    expect(attempt.costCents).toBe(0);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it('persists a finite numeric provider-reported cost', async () => {
    const store = new InMemoryDeliveryStore();
    const delivery = await claimedPaidDelivery(store);
    const provider = {
      send: jest.fn(async () => ({ status: 'ACCEPTED', reason: 'OK', costCents: 12 })),
    };
    const prisma: any = {
      recipientChannel: { findUnique: jest.fn(async () => ({ smsFallbackAllowed: true })) },
    };
    const service = new PaidSmsFallbackService(prisma, store, provider as any);

    await service.send(delivery, policy());
    const attempt = (await store.findById(delivery.id))!.attempts
      .find((item) => item.channel === DeliveryChannel.PAID_SMS)!;
    expect(attempt.costCents).toBe(12);
  });
});
