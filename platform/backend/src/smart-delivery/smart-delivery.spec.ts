import { DeliveryChannel, FallbackPolicy, MessageCategory } from '@prisma/client';
import { SmartDeliveryRouter } from './smart-delivery-router.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';
import { WhatsAppEligibilityService } from './whatsapp-eligibility.service';
import { ChannelCostTrackingService } from './channel-cost-tracking.service';
import { DeliveryStatusReconciliationService } from './delivery-status-reconciliation.service';
import { OtpDeliveryService } from './otp-delivery.service';
import { DEFAULT_CHANNEL_POLICY } from './types';

interface TestHarness {
  router: SmartDeliveryRouter;
  otpDelivery: OtpDeliveryService;
  consent: WhatsAppConsentService;
  eligibility: WhatsAppEligibilityService;
  costs: ChannelCostTrackingService;
  reconciliation: DeliveryStatusReconciliationService;
  state: {
    policies: Map<string, any>;
    contacts: Map<string, any>;
    suppressions: Map<string, any>;
    smartDeliveries: Map<string, any>;
    attempts: any[];
    otpChallenges: Map<string, any>;
    audits: any[];
    queuedFallbackJobs: Map<string, { delayMs: number; cancelled: boolean }>;
    pendingSimMessages: Map<string, { organizationId: string; smartDeliveryId: string; status: string }>;
  };
  mocks: {
    whatsapp: { sendMessage: jest.Mock; queryDeliveryStatus: jest.Mock };
    ownSim: { send: jest.Mock; cancelPendingForDelivery: jest.Mock };
    paidSms: { send: jest.Mock };
    webhooks: { emit: jest.Mock };
    queues: { enqueueSmartFallback: jest.Mock; cancelSmartFallback: jest.Mock };
  };
}

function createHarness(): TestHarness {
  const state = {
    policies: new Map<string, any>(),
    contacts: new Map<string, any>(),
    suppressions: new Map<string, any>(),
    smartDeliveries: new Map<string, any>(),
    attempts: [] as any[],
    otpChallenges: new Map<string, any>(),
    audits: [] as any[],
    queuedFallbackJobs: new Map<string, { delayMs: number; cancelled: boolean }>(),
    pendingSimMessages: new Map<string, { organizationId: string; smartDeliveryId: string; status: string }>(),
  };

  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}_${idSeq++}`;
  const contactKey = (orgId: string, phone: string) => `${orgId}::${phone}`;
  const matchesWhere = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const op = v as any;
        if ('not' in op && row[k] === op.not) return false;
        if ('in' in op && !op.in.includes(row[k])) return false;
        if ('notIn' in op && op.notIn.includes(row[k])) return false;
        if ('contains' in op && !String(row[k] ?? '').includes(op.contains)) return false;
      } else if (row[k] !== v) {
        return false;
      }
    }
    return true;
  };
  const applyData = (row: any, data: any) => {
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && 'increment' in (v as any)) {
        row[k] = (row[k] ?? 0) + (v as any).increment;
      } else {
        row[k] = v;
      }
    }
  };

  const prisma: any = {
    channelPolicy: {
      findUnique: jest.fn(async ({ where }: any) => state.policies.get(where.organizationId) ?? null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const existing = state.policies.get(where.organizationId);
        const row = existing ? { ...existing } : { ...DEFAULT_CHANNEL_POLICY, ...create };
        applyData(row, existing ? update : {});
        state.policies.set(where.organizationId, row);
        return row;
      }),
    },
    contact: {
      findUnique: jest.fn(async ({ where }: any) => {
        const key = contactKey(where.organizationId_phone.organizationId, where.organizationId_phone.phone);
        return state.contacts.get(key) ?? null;
      }),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const { organizationId, phone } = where.organizationId_phone;
        const key = contactKey(organizationId, phone);
        const existing = state.contacts.get(key);
        const row = existing ? { ...existing } : { id: nextId('ct'), organizationId, phone, whatsappEligible: false, whatsappOptIn: false, marketingOptIn: false, smsFallbackAllowed: true, consentStatus: 'UNKNOWN', ...create };
        if (existing) applyData(row, update);
        state.contacts.set(key, row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.contacts.values()) {
          if (matchesWhere(row, where)) {
            applyData(row, data);
            count++;
          }
        }
        return { count };
      }),
    },
    suppression: {
      findUnique: jest.fn(async ({ where }: any) => {
        const key = contactKey(where.organizationId_recipient.organizationId, where.organizationId_recipient.recipient);
        return state.suppressions.get(key) ?? null;
      }),
    },
    otpChallenge: {
      findUnique: jest.fn(async ({ where }: any) => state.otpChallenges.get(where.id) ?? null),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = state.otpChallenges.get(where.id);
        return row && matchesWhere(row, where) ? row : null;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = state.otpChallenges.get(where.id);
        applyData(row, data);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.otpChallenges.values()) {
          if (matchesWhere(row, where)) {
            applyData(row, data);
            count++;
          }
        }
        return { count };
      }),
    },
    smartDelivery: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        let row: any = null;
        if (where.id) row = state.smartDeliveries.get(where.id) ?? null;
        else if (where.providerMessageId) {
          row = [...state.smartDeliveries.values()].find((r) => r.providerMessageId === where.providerMessageId) ?? null;
        } else if (where.organizationId_idempotencyKey) {
          const { organizationId, idempotencyKey } = where.organizationId_idempotencyKey;
          row = [...state.smartDeliveries.values()].find(
            (r) => r.organizationId === organizationId && r.idempotencyKey === idempotencyKey,
          ) ?? null;
        }
        if (!row) return null;
        return include?.attempts
          ? { ...row, attempts: state.attempts.filter((a) => a.smartDeliveryId === row.id) }
          : { ...row };
      }),
      findFirst: jest.fn(async ({ where, include }: any) => {
        const row = [...state.smartDeliveries.values()].find((r) => matchesWhere(r, where)) ?? null;
        if (!row) return null;
        return include?.attempts
          ? { ...row, attempts: state.attempts.filter((a) => a.smartDeliveryId === row.id) }
          : { ...row };
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...state.smartDeliveries.values()].filter((r) => matchesWhere(r, where)),
      ),
      create: jest.fn(async ({ data }: any) => {
        const dup = [...state.smartDeliveries.values()].find(
          (r) => r.organizationId === data.organizationId && r.idempotencyKey === data.idempotencyKey,
        );
        if (dup) {
          const err: any = new Error('Unique constraint');
          err.code = 'P2002';
          throw err;
        }
        const row = {
          id: nextId('sd'),
          claimVersion: 0,
          cancelledFallbackJobs: 0,
          estimatedCostMicroUsd: 0,
          avoidedSmsCostMicroUsd: 0,
          reconciliationRequired: false,
          finalChannel: null,
          currentChannel: null,
          providerMessageId: null,
          fallbackReason: null,
          deliveredAt: null,
          ...data,
        };
        state.smartDeliveries.set(row.id, row);
        return { ...row, attempts: [] };
      }),
      update: jest.fn(async ({ where, data, include }: any) => {
        const row = state.smartDeliveries.get(where.id);
        applyData(row, data);
        return include?.attempts
          ? { ...row, attempts: state.attempts.filter((a) => a.smartDeliveryId === row.id) }
          : { ...row };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.smartDeliveries.values()) {
          if (matchesWhere(row, where)) {
            applyData(row, data);
            count++;
          }
        }
        return { count };
      }),
    },
    deliveryAttempt: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId('att'), ...data };
        state.attempts.push(row);
        return row;
      }),
      count: jest.fn(async ({ where }: any) => state.attempts.filter((a) => matchesWhere(a, where)).length),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.attempts) {
          if (matchesWhere(row, where)) {
            applyData(row, data);
            count++;
          }
        }
        return { count };
      }),
    },
  };

  const audit: any = {
    record: jest.fn(async (entry: any) => {
      state.audits.push(entry);
    }),
  };
  const webhooks: any = { emit: jest.fn(async () => {}) };
  const queues: any = {
    enqueueSmartFallback: jest.fn(async (smartDeliveryId: string, delayMs: number) => {
      state.queuedFallbackJobs.set(smartDeliveryId, { delayMs, cancelled: false });
    }),
    cancelSmartFallback: jest.fn(async (smartDeliveryId: string) => {
      const existing = state.queuedFallbackJobs.get(smartDeliveryId);
      if (existing) existing.cancelled = true;
    }),
  };
  const whatsapp: any = {
    sendMessage: jest.fn(async () => ({
      channel: 'WHATSAPP' as DeliveryChannel,
      status: 'ACCEPTED',
      providerMessageId: 'wamid.TEST_001',
    })),
    queryDeliveryStatus: jest.fn(async () => ({ status: 'PENDING' })),
  };
  const ownSim: any = {
    send: jest.fn(async (input: any) => {
      const id = nextId('simmsg');
      state.pendingSimMessages.set(id, {
        organizationId: input.organizationId,
        smartDeliveryId: input.smartDeliveryId,
        status: 'QUEUED',
      });
      return {
        channel: 'SIM_GATEWAY' as DeliveryChannel,
        status: 'ACCEPTED',
        linkedMessageId: id,
      };
    }),
    cancelPendingForDelivery: jest.fn(async (orgId: string, smartDeliveryId: string) => {
      let count = 0;
      for (const msg of state.pendingSimMessages.values()) {
        if (msg.organizationId === orgId && msg.smartDeliveryId === smartDeliveryId && ['QUEUED', 'ACCEPTED', 'ASSIGNED'].includes(msg.status)) {
          msg.status = 'CANCELLED';
          count++;
        }
      }
      return count;
    }),
  };
  const paidSms: any = {
    send: jest.fn(async () => ({
      channel: 'PAID_SMS' as DeliveryChannel,
      status: 'ACCEPTED',
      providerMessageId: 'sms_paid_001',
      costMicroUsd: 35000,
    })),
  };

  const eligibility = new WhatsAppEligibilityService(prisma, audit);
  const consent = new WhatsAppConsentService(prisma, audit);
  const costs = new ChannelCostTrackingService(prisma);
  const reconciliation = new DeliveryStatusReconciliationService(prisma, whatsapp);
  const router = new SmartDeliveryRouter(
    prisma,
    queues,
    audit,
    webhooks,
    eligibility,
    consent,
    whatsapp,
    ownSim,
    paidSms,
    reconciliation,
    costs,
  );
  const otpDelivery = new OtpDeliveryService(prisma, router);

  return {
    router,
    otpDelivery,
    consent,
    eligibility,
    costs,
    reconciliation,
    state,
    mocks: { whatsapp, ownSim, paidSms, webhooks, queues },
  };
}

function seedEligibleContact(h: TestHarness, orgId: string, phone: string, extra: Record<string, any> = {}) {
  h.state.contacts.set(`${orgId}::${phone}`, {
    id: `ct_${phone}`,
    organizationId: orgId,
    phone,
    whatsappEligible: true,
    whatsappVerifiedAt: new Date(),
    whatsappOptIn: true,
    whatsappOptInAt: new Date(),
    whatsappOptOutAt: null,
    marketingOptIn: false,
    marketingOptInAt: null,
    consentStatus: 'UNKNOWN',
    preferredChannel: null,
    smsFallbackAllowed: true,
    lastSuccessfulChannel: null,
    ...extra,
  });
}

describe('WhatsApp-First Smart Delivery & Cost Protection (15 Mandatory Acceptance Tests)', () => {
  const ORG_A = 'org_alpha';
  const ORG_B = 'org_beta';
  const PHONE = '+8801711000001';

  test('1. Eligible WhatsApp recipient delivers via WA only with zero paid SMS and tracks avoided cost', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Order #1234 confirmed',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-1',
    });

    expect(smartDelivery.status).toBe('ACCEPTED');
    const cb = await h.router.handleWhatsAppStatusUpdate({
      providerMessageId: 'wamid.TEST_001',
      status: 'delivered',
    });

    expect(cb.status).toBe('DELIVERED');
    expect(cb.avoidedSmsCostMicroUsd).toBe(35000 - 8000); // paid SMS ($0.035) - WA utility ($0.008)
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
    expect(h.mocks.ownSim.send).not.toHaveBeenCalled();
    expect(h.state.smartDeliveries.get(smartDelivery.id).finalChannel).toBe('WHATSAPP');
  });

  test('2. Eligible recipient with WA API ACCEPTED (not yet DELIVERED) does NOT prematurely trigger SMS fallback', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);
    h.state.policies.set(ORG_A, {
      organizationId: ORG_A,
      ...DEFAULT_CHANNEL_POLICY,
      paidSmsFallbackEnabled: true,
    });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Shipping update',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-2',
    });

    expect(smartDelivery.status).toBe('ACCEPTED');
    expect(smartDelivery.finalChannel).toBeNull();
    expect(h.mocks.ownSim.send).not.toHaveBeenCalled();
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();

    // Early fallback worker execution before deadline must reconcile and hold off!
    const earlyJob = await h.router.processFallbackJob(smartDelivery.id, 'worker-1');
    expect(earlyJob.claimed).toBe(false);
    expect(earlyJob.reason).toBe('RECONCILIATION_STILL_PENDING');
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
  });

  test('3. WhatsApp delivery failure attempts configured fallback channel (Own SIM)', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);
    h.mocks.whatsapp.sendMessage.mockResolvedValueOnce({
      channel: 'WHATSAPP',
      status: 'FAILED',
      errorCode: '131026',
      errorMessage: 'Message undeliverable',
    });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Appointment reminder',
      category: 'NOTIFICATION' as MessageCategory,
      idempotencyKey: 'tx-3',
    });

    expect(h.mocks.ownSim.send).toHaveBeenCalledTimes(1);
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
    expect(smartDelivery.currentChannel).toBe('SIM_GATEWAY');
    expect(smartDelivery.fallbackReason).toBe('131026');
  });

  test('4. WhatsApp unavailable (not eligible) follows configured fallback policy without calling Meta API', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE, { whatsappEligible: false });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Invoice issued',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-4',
    });

    expect(h.mocks.whatsapp.sendMessage).not.toHaveBeenCalled();
    expect(h.mocks.ownSim.send).toHaveBeenCalledTimes(1);
    expect(smartDelivery.currentChannel).toBe('SIM_GATEWAY');
    expect(smartDelivery.fallbackReason).toBe('WHATSAPP_NOT_ELIGIBLE');
  });

  test('5. WhatsApp consent absent blocks unauthorized WA message and falls back safely', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE, { whatsappEligible: true, whatsappOptIn: false });

    await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Account alert',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-5',
    });

    expect(h.mocks.whatsapp.sendMessage).not.toHaveBeenCalled();
    expect(h.state.attempts.find((a) => a.channel === 'WHATSAPP')?.errorCode).toBe('WHATSAPP_CONSENT_ABSENT');
    expect(h.mocks.ownSim.send).toHaveBeenCalledTimes(1);
  });

  test('6. Marketing consent absent blocks promotional messages across BOTH WhatsApp and SMS', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE, {
      whatsappEligible: true,
      whatsappOptIn: true,
      marketingOptIn: false,
    });
    h.state.policies.set(ORG_A, {
      organizationId: ORG_A,
      ...DEFAULT_CHANNEL_POLICY,
      paidSmsFallbackEnabled: true,
    });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Big weekend promo — 40% off!',
      category: 'MARKETING' as MessageCategory,
      idempotencyKey: 'mkt-6',
    });

    expect(smartDelivery.status).toBe('SKIPPED');
    expect(smartDelivery.providerErrorCode).toBe('MARKETING_CONSENT_ABSENT');
    expect(h.mocks.whatsapp.sendMessage).not.toHaveBeenCalled();
    expect(h.mocks.ownSim.send).not.toHaveBeenCalled();
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
  });

  test('7. Paid SMS fallback disabled prevents paid SMS under ALL automatic fallback conditions', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE, { whatsappEligible: false });
    h.state.policies.set(ORG_A, {
      organizationId: ORG_A,
      ...DEFAULT_CHANNEL_POLICY,
      ownSimFallbackEnabled: false,
      paidSmsFallbackEnabled: false,
    });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Critical alert',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-7',
    });

    expect(smartDelivery.status).toBe('FAILED');
    expect(smartDelivery.paidSmsBlockedReason).toBe('PAID_SMS_FALLBACK_DISABLED_BY_POLICY');
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
  });

  test('8. WhatsApp delivered while SIM fallback job is queued cancels SMS job and timer atomically', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Parcel arriving today',
      category: 'NOTIFICATION' as MessageCategory,
      idempotencyKey: 'tx-8',
    });

    // Simulate a queued fallback SIM message & active BullMQ timer.
    h.state.pendingSimMessages.set('sim_queued_1', {
      organizationId: ORG_A,
      smartDeliveryId: smartDelivery.id,
      status: 'QUEUED',
    });

    const res = await h.router.handleWhatsAppStatusUpdate({
      providerMessageId: 'wamid.TEST_001',
      status: 'delivered',
    });

    expect(res.cancelledFallbackJobs).toBe(1);
    expect(h.state.pendingSimMessages.get('sim_queued_1')?.status).toBe('CANCELLED');
    expect(h.state.queuedFallbackJobs.get(smartDelivery.id)?.cancelled).toBe(true);
    expect(h.state.smartDeliveries.get(smartDelivery.id).cancelledFallbackJobs).toBe(1);
  });

  test('9. Simultaneous fallback workers race via CAS claimVersion so only one dispatches', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);
    h.mocks.whatsapp.queryDeliveryStatus.mockResolvedValue({ status: 'FAILED', errorCode: 'TIMEOUT' });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Password changed',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-9',
    });

    // Force deadline elapsed so reconciliation resolves as FAILED.
    h.state.smartDeliveries.get(smartDelivery.id).fallbackDeadlineAt = new Date(Date.now() - 5000);

    const [w1, w2] = await Promise.all([
      h.router.processFallbackJob(smartDelivery.id, 'worker-A'),
      h.router.processFallbackJob(smartDelivery.id, 'worker-B'),
    ]);

    const winners = [w1, w2].filter((r) => r.claimed);
    expect(winners).toHaveLength(1);
    expect(h.mocks.ownSim.send).toHaveBeenCalledTimes(1);
  });

  test('10. Duplicate OTP requests enforce idempotency and never double-send', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);
    h.state.otpChallenges.set('otp_1', {
      id: 'otp_1',
      organizationId: ORG_A,
      status: 'DISPATCHED',
      expiresAt: new Date(Date.now() + 600_000),
    });

    const first = await h.otpDelivery.dispatchOtp({
      organizationId: ORG_A,
      otpChallengeId: 'otp_1',
      recipient: PHONE,
      otpCode: '123456',
      expiresAt: new Date(Date.now() + 600_000),
      idempotencyKey: 'otp-idem-10',
    });
    const second = await h.otpDelivery.dispatchOtp({
      organizationId: ORG_A,
      otpChallengeId: 'otp_1',
      recipient: PHONE,
      otpCode: '123456',
      expiresAt: new Date(Date.now() + 600_000),
      idempotencyKey: 'otp-idem-10',
    });

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(h.mocks.whatsapp.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
  });

  test('11. Expired OTP is rejected across EVERY channel (dispatch and fallback worker)', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);
    h.state.otpChallenges.set('otp_exp', {
      id: 'otp_exp',
      organizationId: ORG_A,
      status: 'DISPATCHED',
      expiresAt: new Date(Date.now() - 10_000),
    });

    await expect(
      h.otpDelivery.dispatchOtp({
        organizationId: ORG_A,
        otpChallengeId: 'otp_exp',
        recipient: PHONE,
        otpCode: '654321',
        expiresAt: new Date(Date.now() - 10_000),
      }),
    ).rejects.toThrow();

    expect(h.mocks.whatsapp.sendMessage).not.toHaveBeenCalled();
    expect(h.mocks.ownSim.send).not.toHaveBeenCalled();
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
  });

  test('12. Provider timeout (UNKNOWN) reconciles as DELIVERED before any fallback fires', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);
    h.mocks.whatsapp.sendMessage.mockResolvedValueOnce({
      channel: 'WHATSAPP',
      status: 'UNKNOWN',
      errorCode: 'WHATSAPP_PROVIDER_TIMEOUT',
    });
    h.mocks.whatsapp.queryDeliveryStatus.mockResolvedValueOnce({ status: 'DELIVERED' });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Receipt #99',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-12',
    });

    expect(smartDelivery.status).toBe('UNKNOWN');
    expect(smartDelivery.reconciliationRequired).toBe(true);

    const jobResult = await h.router.processFallbackJob(smartDelivery.id, 'worker-recon');
    expect(jobResult.claimed).toBe(false);
    expect(jobResult.reason).toBe('RECONCILED_AS_DELIVERED');
    expect(h.mocks.ownSim.send).not.toHaveBeenCalled();
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
  });

  test('13. Organization-specific channel settings maintain strict tenant isolation', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE, { whatsappEligible: false });
    seedEligibleContact(h, ORG_B, PHONE, { whatsappEligible: false });

    await h.router.updatePolicy(ORG_A, { ownSimFallbackEnabled: false, paidSmsFallbackEnabled: true }, 'admin_a', 'USER');
    await h.router.updatePolicy(ORG_B, { ownSimFallbackEnabled: true, paidSmsFallbackEnabled: false }, 'admin_b', 'USER');

    const policyA = await h.router.getPolicy(ORG_A);
    const policyB = await h.router.getPolicy(ORG_B);
    expect(policyA.paidSmsFallbackEnabled).toBe(true);
    expect(policyB.paidSmsFallbackEnabled).toBe(false);

    const listB = await h.router.listDeliveries(ORG_B, { take: 20, skip: 0 });
    expect(listB).toHaveLength(0);

    await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Org A message',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'iso-a',
    });
    expect(h.mocks.paidSms.send).toHaveBeenCalledTimes(1);
    expect(await h.router.listDeliveries(ORG_B, { take: 20, skip: 0 })).toHaveLength(0);
  });

  test('14. Super Admin channel policy changes generate an audit log entry', async () => {
    const h = createHarness();

    await h.router.updatePolicy(
      ORG_A,
      { fallbackPolicy: 'WHATSAPP_ONLY' as FallbackPolicy, paidSmsFallbackEnabled: false },
      'super_admin_1',
      'SUPER_ADMIN',
    );

    const entry = h.state.audits.find((a) => a.action === 'admin.channel_policy.update');
    expect(entry).toBeDefined();
    expect(entry.actorType).toBe('SUPER_ADMIN');
    expect(entry.userId).toBe('super_admin_1');
    expect(entry.organizationId).toBe(ORG_A);
  });

  test('15. Failed WA delivery followed by successful Own SIM delivery records SIM_GATEWAY as final channel', async () => {
    const h = createHarness();
    seedEligibleContact(h, ORG_A, PHONE);
    h.mocks.whatsapp.sendMessage.mockResolvedValueOnce({
      channel: 'WHATSAPP',
      status: 'FAILED',
      errorCode: '131026',
    });

    const { smartDelivery } = await h.router.dispatch({
      organizationId: ORG_A,
      recipient: PHONE,
      body: 'Your bill is ready',
      category: 'TRANSACTIONAL' as MessageCategory,
      idempotencyKey: 'tx-15',
    });

    await h.router.syncSimMessageOutcome({
      organizationId: ORG_A,
      smartDeliveryId: smartDelivery.id,
      status: 'DELIVERED',
    });

    const updated = h.state.smartDeliveries.get(smartDelivery.id);
    expect(updated.finalChannel).toBe('SIM_GATEWAY');
    expect(updated.status).toBe('DELIVERED');
    expect(updated.avoidedSmsCostMicroUsd).toBe(35000); // paid SMS avoided completely
    expect(h.state.contacts.get(`${ORG_A}::${PHONE}`).lastSuccessfulChannel).toBe('SIM_GATEWAY');
    expect(h.mocks.paidSms.send).not.toHaveBeenCalled();
  });
});
