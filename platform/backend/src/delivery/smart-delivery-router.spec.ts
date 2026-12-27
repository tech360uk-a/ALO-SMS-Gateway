import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  DeliveryMessageType,
  SmartDeliveryStatus,
} from '@prisma/client';
import { InMemoryDeliveryStore } from './in-memory-delivery.store';
import { SmartDeliveryRouter } from './smart-delivery-router.service';
import { DeliveryStatusReconciliationService } from './delivery-status-reconciliation.service';
import { DeliveryPolicyService } from './delivery-policy.service';

const PHONE = '+8801711000101';
const ORG = 'org-1';

function policy(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ORG,
    whatsappEnabled: true,
    ownSimEnabled: true,
    paidSmsEnabled: true,
    smsFallbackAllowed: true,
    allowUnknownFallback: false,
    fallbackTimeoutSeconds: 3600,
    maxDeliveryAttempts: 2,
    whatsappTemplateName: 'otp_authentication',
    whatsappTemplateLanguage: 'en',
    paidSmsUnitCostCents: 25,
    ...overrides,
  } as any;
}

function recipient(overrides: Record<string, unknown> = {}) {
  return {
    id: 'recipient-1',
    organizationId: ORG,
    phone: PHONE,
    whatsappEligible: true,
    whatsappVerifiedAt: new Date(),
    whatsappOptIn: true,
    marketingOptIn: true,
    smsFallbackAllowed: true,
    whatsappServiceWindowUntil: null,
    ...overrides,
  } as any;
}

function harness() {
  const store = new InMemoryDeliveryStore();
  const currentPolicy = policy();
  const currentRecipient = recipient();
  const challenge = {
    id: 'otp-1', organizationId: ORG, status: 'DISPATCHED',
    recipient: PHONE, channel: 'sms',
    expiresAt: new Date(Date.now() + 600_000), messageId: null,
  };
  const prisma: any = {
    organization: { findUnique: jest.fn(async () => ({ id: ORG, isActive: true, plan: { monthlySmsQuota: 1000 } })) },
    contact: { findFirst: jest.fn(async () => null) },
    campaign: { findFirst: jest.fn(async () => null) },
    suppression: { findUnique: jest.fn(async () => ({ isActive: false })) },
    recipientChannel: { findUnique: jest.fn(async () => currentRecipient) },
    otpChallenge: {
      findFirst: jest.fn(async () => challenge),
      findUnique: jest.fn(async () => challenge),
    },
    message: { count: jest.fn(async () => 0), findUnique: jest.fn(async () => null) },
    deliveryAttempt: {
      findFirst: jest.fn(async ({ where }: any) => {
        const deliveries = await store.list(where.delivery ? where.delivery.organizationId : ORG);
        const found = deliveries.find((delivery) => delivery.attempts.some((attempt) =>
          attempt.providerMessageId === where.providerMessageId));
        return found ? { deliveryId: found.id } : null;
      }),
    },
  };
  const policies = { get: jest.fn(async () => currentPolicy) } as any;
  const consent = { ensure: jest.fn(async () => currentRecipient) } as any;
  const whatsapp = { send: jest.fn() } as any;
  const ownSim = { send: jest.fn(async () => ({ status: 'UNAVAILABLE', reason: 'NO_DEVICE' })) } as any;
  const paidSms = { send: jest.fn(async () => ({ status: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' })) } as any;
  const reconciliation = new DeliveryStatusReconciliationService(prisma, store, policies);
  const otpPrivacy = { codeForMessage: jest.fn(async () => '123456') };
  const router = new SmartDeliveryRouter(
    prisma,
    store,
    policies,
    consent,
    whatsapp,
    ownSim,
    paidSms,
    reconciliation,
    otpPrivacy as any,
    { record: jest.fn(async () => undefined) } as any,
    { emit: jest.fn(async () => undefined) } as any,
  );
  return { router, store, prisma, policies, consent, whatsapp, ownSim, paidSms, otpPrivacy, currentPolicy, currentRecipient, challenge };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ORG,
    to: PHONE,
    body: 'Account notification',
    idempotencyKey: `key-${Math.random()}`,
    ...overrides,
  } as any;
}

function ownSimQueued(store: InMemoryDeliveryStore, ownSim: any) {
  ownSim.send.mockImplementation(async (delivery: any) => {
    await store.recordChannelStatus(delivery.id, DeliveryChannel.OWN_SIM, 'ACCEPTED');
    return { status: 'QUEUED', reason: 'OWN_SIM_QUEUED' };
  });
}

describe('SmartDeliveryRouter mandatory acceptance tests', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

  it('1. eligible WhatsApp delivery success sends WhatsApp only and zero paid SMS', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'ACCEPTED', providerMessageId: 'wa-1', reason: 'OK' });
    await h.router.route(input());
    const delivery = (await h.store.list(ORG))[0];
    await h.router.handleWhatsAppStatus('wa-1', 'DELIVERED');
    const final = await h.store.findById(delivery.id);
    expect(final?.status).toBe(SmartDeliveryStatus.DELIVERED);
    expect(final?.activeChannel).toBe(DeliveryChannel.WHATSAPP);
    expect(h.paidSms.send).not.toHaveBeenCalled();
    expect(h.ownSim.send).not.toHaveBeenCalled();
  });

  it('2. accepted but pending WhatsApp does not trigger premature SMS fallback', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'ACCEPTED', providerMessageId: 'wa-pending', reason: 'OK' });
    await h.router.route(input());
    expect(h.ownSim.send).not.toHaveBeenCalled();
    expect(h.paidSms.send).not.toHaveBeenCalled();
    expect((await h.store.list(ORG))[0].status).toBe(SmartDeliveryStatus.WHATSAPP_ACCEPTED);
  });

  it('3. confirmed WhatsApp failure attempts configured fallback', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'FAILED', reason: 'REJECTED' });
    ownSimQueued(h.store, h.ownSim);
    await h.router.route(input());
    expect(h.ownSim.send).toHaveBeenCalledTimes(1);
  });

  it('4. unavailable WhatsApp follows configured fallback policy', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'UNAVAILABLE', reason: 'NOT_CONFIGURED' });
    ownSimQueued(h.store, h.ownSim);
    await h.router.route(input());
    expect(h.ownSim.send).toHaveBeenCalledTimes(1);
  });

  it('5. absent WhatsApp consent never sends unauthorized WhatsApp', async () => {
    const h = harness();
    h.currentRecipient.whatsappOptIn = false;
    ownSimQueued(h.store, h.ownSim);
    await h.router.route(input());
    expect(h.whatsapp.send).not.toHaveBeenCalled();
    expect(h.ownSim.send).toHaveBeenCalledTimes(1);
  });

  it('6. absent marketing consent blocks promotional WhatsApp and SMS', async () => {
    const h = harness();
    h.currentRecipient.marketingOptIn = false;
    await expect(h.router.route(input({ messageType: DeliveryMessageType.MARKETING }))).rejects.toThrow('marketing consent');
    expect(h.whatsapp.send).not.toHaveBeenCalled();
    expect(h.ownSim.send).not.toHaveBeenCalled();
    expect(h.paidSms.send).not.toHaveBeenCalled();
  });

  it('7. paid SMS disabled blocks every automatic paid fallback', async () => {
    const h = harness();
    h.currentPolicy.paidSmsEnabled = false;
    h.currentPolicy.ownSimEnabled = false;
    h.whatsapp.send.mockResolvedValue({ status: 'FAILED', reason: 'FAILED' });
    await h.router.route(input());
    expect(h.paidSms.send).not.toHaveBeenCalled();
    expect((await h.store.list(ORG))[0].status).toBe(SmartDeliveryStatus.FAILED);
  });

  it('8. WhatsApp delivered while SMS is queued cancels the SMS attempt atomically', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'ACCEPTED', providerMessageId: 'wa-race', reason: 'OK' });
    ownSimQueued(h.store, h.ownSim);
    await h.router.route(input());
    await h.router.handleWhatsAppStatus('wa-race', 'FAILED');
    let delivery = (await h.store.list(ORG))[0];
    expect(delivery.attempts.find((a) => a.channel === DeliveryChannel.OWN_SIM)?.status).toBe(DeliveryAttemptStatus.ACCEPTED);
    await h.router.handleWhatsAppStatus('wa-race', 'DELIVERED');
    delivery = (await h.store.findById(delivery.id))!;
    expect(delivery.status).toBe(SmartDeliveryStatus.DELIVERED);
    expect(delivery.attempts.find((a) => a.channel === DeliveryChannel.OWN_SIM)?.status).toBe(DeliveryAttemptStatus.CANCELLED);
    expect(delivery.message?.deliveryBlocked).toBe(true);
    expect(h.paidSms.send).not.toHaveBeenCalled();
  });

  it('9. simultaneous fallback claims allow only one channel claim', async () => {
    const h = harness();
    const delivery = await h.store.create({
      organizationId: ORG,
      recipient: PHONE,
      messageType: DeliveryMessageType.SMS,
      initialChannel: DeliveryChannel.WHATSAPP,
      initialStatus: SmartDeliveryStatus.PENDING,
      message: { to: PHONE, body: 'race', kind: 'SMS', segmentCount: 1 },
    });
    await h.store.markWhatsAppFailed(delivery.id, 'FAILED');
    const claims = await Promise.all([
      h.store.claimFallback(delivery.id, DeliveryChannel.OWN_SIM, 'race'),
      h.store.claimFallback(delivery.id, DeliveryChannel.PAID_SMS, 'race'),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const final = await h.store.findById(delivery.id);
    expect(final?.attempts.filter((a) => a.channel !== DeliveryChannel.WHATSAPP)).toHaveLength(1);
  });

  it('10. duplicate OTP request is idempotent and sends only once', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'ACCEPTED', providerMessageId: 'wa-otp', reason: 'OK' });
    const otpInput = input({
      messageType: DeliveryMessageType.OTP,
      kind: 'OTP', otpChallengeId: 'otp-1', otpCode: '123456', idempotencyKey: 'otp-key',
    });
    await h.router.route(otpInput);
    await h.router.route(otpInput);
    expect(h.whatsapp.send).toHaveBeenCalledTimes(1);
    expect(await h.store.list(ORG)).toHaveLength(1);
  });

  it('11. expired OTP is rejected before every channel', async () => {
    const h = harness();
    h.challenge.expiresAt = new Date(Date.now() - 1);
    const otpInput = input({ messageType: DeliveryMessageType.OTP, kind: 'OTP', otpChallengeId: 'otp-1', otpCode: '123456' });
    await expect(h.router.route(otpInput)).rejects.toThrow('expired');
    expect(h.whatsapp.send).not.toHaveBeenCalled();
    expect(h.ownSim.send).not.toHaveBeenCalled();
    expect(h.paidSms.send).not.toHaveBeenCalled();
  });

  it('12. timeout/unknown status reconciles before any permitted fallback', async () => {
    const h = harness();
    h.currentPolicy.allowUnknownFallback = true;
    h.whatsapp.send.mockResolvedValue({ status: 'UNKNOWN', reason: 'TIMEOUT' });
    ownSimQueued(h.store, h.ownSim);
    await h.router.route(input());
    expect(h.ownSim.send).not.toHaveBeenCalled();
    await h.router.reconcileAndMaybeFallback((await h.store.list(ORG))[0].id);
    expect(h.ownSim.send).toHaveBeenCalledTimes(1);
  });

  it('13. organization-specific data cannot be used across tenants', async () => {
    const h = harness();
    h.prisma.contact.findFirst.mockResolvedValue(null);
    await expect(h.router.route(input({ organizationId: 'org-2', contactId: 'contact-org-1' }))).rejects.toThrow('Contact not found');
    expect(h.whatsapp.send).not.toHaveBeenCalled();
    expect(h.ownSim.send).not.toHaveBeenCalled();
    expect(h.paidSms.send).not.toHaveBeenCalled();
  });

  it('14. Super Admin policy changes are audited', async () => {
    const audit = { record: jest.fn(async () => undefined) };
    const prisma: any = {
      organization: { findUnique: jest.fn(async () => ({ id: ORG })) },
      organizationDeliveryPolicy: {
        findUnique: jest.fn(async () => null),
        upsert: jest.fn(async ({ create }: any) => ({ id: 'policy-1', ...create })),
      },
      message: { updateMany: jest.fn(async () => ({ count: 0 })) },
      deliveryAttempt: { updateMany: jest.fn(async () => ({ count: 0 })) },
    };
    const service = new DeliveryPolicyService(prisma, audit as any);
    await service.update(ORG, { paidSmsEnabled: true }, { userId: 'admin-1', actorType: 'SUPER_ADMIN' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      actorType: 'SUPER_ADMIN', action: 'delivery.policy.update', organizationId: ORG,
    }));
  });

  it('15. failed WhatsApp then successful own SIM records own SIM as final channel', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'FAILED', reason: 'FAILED' });
    h.ownSim.send.mockImplementation(async (delivery: any) => {
      await h.store.recordChannelStatus(delivery.id, DeliveryChannel.OWN_SIM, 'DELIVERED');
      return { status: 'DELIVERED', reason: 'DELIVERED' };
    });
    await h.router.route(input());
    const delivery = (await h.store.list(ORG))[0];
    expect(delivery.status).toBe(SmartDeliveryStatus.DELIVERED);
    expect(delivery.activeChannel).toBe(DeliveryChannel.OWN_SIM);
    expect(h.paidSms.send).not.toHaveBeenCalled();
  });

  it('16. unknown WhatsApp status does not fall back while unknown fallback is disabled', async () => {
    const h = harness();
    h.currentPolicy.allowUnknownFallback = false;
    h.whatsapp.send.mockResolvedValue({ status: 'UNKNOWN', reason: 'TIMEOUT' });
    await h.router.route(input());
    await h.router.reconcileAndMaybeFallback((await h.store.list(ORG))[0].id);
    expect(h.ownSim.send).not.toHaveBeenCalled();
    expect(h.paidSms.send).not.toHaveBeenCalled();
    expect((await h.store.list(ORG))[0].status).toBe(SmartDeliveryStatus.WHATSAPP_UNKNOWN);
  });

  it('cancellation wins over a late WhatsApp callback and blocks the queued SIM job', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'FAILED', providerMessageId: 'wa-cancel', reason: 'FAILED' });
    ownSimQueued(h.store, h.ownSim);
    await h.router.route(input());
    const delivery = (await h.store.list(ORG))[0];
    await h.store.cancelPending(delivery.id, 'TEST_CANCEL', DeliveryChannel.OWN_SIM);
    await h.router.handleWhatsAppStatus('wa-cancel', 'DELIVERED');
    const final = await h.store.findById(delivery.id);
    expect(final?.status).toBe(SmartDeliveryStatus.CANCELLED);
    expect(final?.message?.deliveryBlocked).toBe(true);
    expect(final?.attempts.find((a) => a.channel === DeliveryChannel.OWN_SIM)?.status).toBe(DeliveryAttemptStatus.CANCELLED);
  });

  it('ignores a channel status callback when that channel has no attempt', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'ACCEPTED', providerMessageId: 'wa-only', reason: 'OK' });
    await h.router.route(input());
    const delivery = (await h.store.list(ORG))[0];
    await h.store.recordChannelStatus(delivery.id, DeliveryChannel.PAID_SMS, 'DELIVERED');
    const final = await h.store.findById(delivery.id);
    expect(final?.status).toBe(SmartDeliveryStatus.WHATSAPP_ACCEPTED);
    expect(final?.activeChannel).toBe(DeliveryChannel.WHATSAPP);
  });

  it('uses the server-sealed OTP code instead of a caller-supplied code', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'ACCEPTED', providerMessageId: 'wa-sealed', reason: 'OK' });
    await h.router.route(input({
      messageType: DeliveryMessageType.OTP,
      kind: 'OTP', otpChallengeId: 'otp-1', otpCode: 'attacker-code',
    }));
    expect(h.whatsapp.send).toHaveBeenCalledTimes(1);
    const sent = h.whatsapp.send.mock.calls[0][0];
    expect(sent.templateComponents[0].parameters[0].text).toBe('123456');
    expect(sent.templateComponents[0].parameters[0].text).not.toBe('attacker-code');
  });

  it('rejects an OTP delivery without a server-created challenge', async () => {
    const h = harness();
    await expect(h.router.route(input({ messageType: DeliveryMessageType.OTP, kind: 'OTP' })))
      .rejects.toThrow('server-created OTP challenge');
    expect(h.whatsapp.send).not.toHaveBeenCalled();
  });

  it('rejects a challenge linked to a different recipient', async () => {
    const h = harness();
    h.challenge.recipient = '+8801711000999';
    await expect(h.router.route(input({
      messageType: DeliveryMessageType.OTP, kind: 'OTP', otpChallengeId: 'otp-1',
    }))).rejects.toThrow('recipient or channel');
    expect(h.whatsapp.send).not.toHaveBeenCalled();
    expect(h.ownSim.send).not.toHaveBeenCalled();
    expect(h.paidSms.send).not.toHaveBeenCalled();
  });

  it('rejects a challenge linked to a non-OTP delivery', async () => {
    const h = harness();
    await expect(h.router.route(input({ otpChallengeId: 'otp-1' })))
      .rejects.toThrow('non-OTP delivery');
    expect(h.whatsapp.send).not.toHaveBeenCalled();
  });

  it('does not claim paid SMS while WhatsApp is accepted', async () => {
    const h = harness();
    h.whatsapp.send.mockResolvedValue({ status: 'ACCEPTED', providerMessageId: 'wa-paid-guard', reason: 'OK' });
    await h.router.route(input());
    const delivery = (await h.store.list(ORG))[0];
    const claim = await h.store.claimFallback(delivery.id, DeliveryChannel.PAID_SMS, 'race');
    expect(claim).toBeNull();
    expect((await h.store.findById(delivery.id))?.attempts
      .some((attempt) => attempt.channel === DeliveryChannel.PAID_SMS)).toBe(false);
  });

  it('requires an explicit policy decision before unknown-status fallback', async () => {
    const h = harness();
    const delivery = await h.store.create({
      organizationId: ORG,
      recipient: PHONE,
      messageType: DeliveryMessageType.SMS,
      initialChannel: DeliveryChannel.WHATSAPP,
      initialStatus: SmartDeliveryStatus.PENDING,
      message: { to: PHONE, body: 'race', kind: 'SMS', segmentCount: 1 },
    });
    await h.store.markWhatsAppFailed(delivery.id, 'TIMEOUT', true);
    expect(await h.store.claimFallback(delivery.id, DeliveryChannel.PAID_SMS, 'unknown')).toBeNull();
    expect(await h.store.claimFallback(delivery.id, DeliveryChannel.PAID_SMS, 'unknown', true)).not.toBeNull();
  });

  it('rechecks marketing consent immediately before WhatsApp submission', async () => {
    const h = harness();
    h.consent.ensure.mockImplementation(async () => ({ ...h.currentRecipient, marketingOptIn: true }));
    h.prisma.recipientChannel.findUnique.mockResolvedValue({ ...h.currentRecipient, marketingOptIn: false });
    await h.router.route(input({ messageType: DeliveryMessageType.MARKETING }));
    expect(h.whatsapp.send).not.toHaveBeenCalled();
    expect(h.ownSim.send).not.toHaveBeenCalled();
    expect(h.paidSms.send).not.toHaveBeenCalled();
    expect((await h.store.list(ORG))[0].message?.deliveryBlocked).toBe(true);
  });

});
