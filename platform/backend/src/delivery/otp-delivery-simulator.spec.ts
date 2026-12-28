import { OtpDeliverySimulatorService } from './otp-delivery-simulator.service';
import { ChannelCostTrackingService } from './channel-cost-tracking.service';
import { DeliveryAttemptStatus, DeliveryChannel, DeliveryMessageType, MessageStatus, SmartDeliveryStatus } from '@prisma/client';

function createSimHarness(policyOverrides: Record<string, any> = {}, templateRow: any = { status: 'APPROVED', category: 'AUTHENTICATION' }) {
  const audits: any[] = [];
  const policy = {
    organizationId: 'org-1',
    whatsappEnabled: true,
    ownSimEnabled: true,
    paidSmsEnabled: false,
    smsFallbackAllowed: true,
    allowUnknownFallback: false,
    fallbackTimeoutSeconds: 300,
    maxDeliveryAttempts: 2,
    channelPriority: 'WHATSAPP,OWN_SIM,PAID_SMS',
    whatsappTemplateName: 'alo_login_otp',
    whatsappTemplateLanguage: 'en_US',
    paidSmsUnitCostCents: 25,
    ...policyOverrides,
  };

  const prisma: any = {
    recipientChannel: { findUnique: jest.fn(async () => null) },
    suppression: { findUnique: jest.fn(async () => null) },
    whatsAppTemplate: { findFirst: jest.fn(async () => templateRow) },
    auditLog: { findMany: jest.fn(async () => audits) },
  };
  const policies: any = { get: jest.fn(async () => policy) };
  const whatsapp: any = {
    getTemplateRuntimeConfig: jest.fn(async () => ({
      configured: false,
      graphApiVersion: 'v21.0',
      businessAccountId: null,
      accessToken: null,
    })),
  };
  const audit: any = {
    record: jest.fn(async (entry: any) => {
      audits.push({ id: `aud_${audits.length + 1}`, createdAt: new Date(), ...entry });
    }),
  };

  return {
    service: new OtpDeliverySimulatorService(prisma, policies, whatsapp, audit),
    audits,
    policy,
  };
}

describe('OtpDeliverySimulatorService & MonthlyChannelSavings', () => {
  test('WHATSAPP_DELIVERED logs zero fallback, avoids paid SMS cost, and records audit without calling live provider', async () => {
    const h = createSimHarness();
    const res = await h.service.simulate(
      'org-1',
      {
        phone: '+8801711000101',
        scenario: 'WHATSAPP_DELIVERED',
        overrideConsent: { whatsappEligible: true, whatsappOptIn: true, smsFallbackAllowed: true },
      },
      { userId: 'u-1', actorType: 'USER' },
    );

    expect(res.mode).toBe('DRY_RUN_SIMULATION');
    expect(res.liveProviderCalled).toBe(false);
    expect(res.finalChannel).toBe('WHATSAPP');
    expect(res.finalStatus).toBe('DELIVERED');
    expect(res.fallbackTriggered).toBe(false);
    expect(res.paidSmsTriggered).toBe(false);
    expect(res.estimatedPaidSmsAvoidedCents).toBe(25);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0].action).toBe('delivery.otp_simulation');
    expect(h.audits[0].detail).not.toContain('+8801711000101');
  });

  test('WHATSAPP_FAILED_FALLBACK falls back to Own SIM and cancels paid SMS', async () => {
    const h = createSimHarness({ paidSmsEnabled: true });
    const res = await h.service.simulate(
      'org-1',
      {
        phone: '+8801711000101',
        scenario: 'WHATSAPP_FAILED_FALLBACK',
        simulateOwnSimOutcome: 'DELIVERED',
        overrideConsent: { whatsappEligible: true, whatsappOptIn: true },
      },
      { userId: 'u-1', actorType: 'USER' },
    );

    expect(res.finalChannel).toBe('OWN_SIM');
    expect(res.finalStatus).toBe('DELIVERED');
    expect(res.fallbackTriggered).toBe(true);
    expect(res.paidSmsTriggered).toBe(false);
    expect(res.estimatedPaidSmsAvoidedCents).toBe(25);
  });

  test('WHATSAPP_TIMEOUT_UNKNOWN blocks fallback while allowUnknownFallback is false', async () => {
    const h = createSimHarness({ allowUnknownFallback: false });
    const res = await h.service.simulate(
      'org-1',
      {
        phone: '+8801711000101',
        scenario: 'WHATSAPP_TIMEOUT_UNKNOWN',
        overrideConsent: { whatsappEligible: true, whatsappOptIn: true },
      },
      { userId: 'u-1', actorType: 'USER' },
    );

    expect(res.finalStatus).toBe('WHATSAPP_UNKNOWN');
    expect(res.fallbackTriggered).toBe(false);
    expect(res.paidSmsBlockedReason).toBe('UNKNOWN_STATUS_FALLBACK_DISABLED');
  });

  test('OTP_EXPIRED rejects before attempting any channel', async () => {
    const h = createSimHarness({ paidSmsEnabled: true });
    const res = await h.service.simulate(
      'org-1',
      { phone: '+8801711000101', scenario: 'OTP_EXPIRED' },
      { userId: 'u-1', actorType: 'USER' },
    );

    expect(res.finalStatus).toBe('REJECTED');
    expect(res.finalChannel).toBeNull();
    expect(res.fallbackTriggered).toBe(false);
    expect(res.paidSmsTriggered).toBe(false);
  });

  test('paid SMS disabled prevents fallback charge even when Own SIM has no device', async () => {
    const h = createSimHarness({ paidSmsEnabled: false });
    const res = await h.service.simulate(
      'org-1',
      {
        phone: '+8801711000101',
        scenario: 'WHATSAPP_FAILED_FALLBACK',
        simulateOwnSimOutcome: 'NO_DEVICE',
        overrideConsent: { whatsappEligible: true, whatsappOptIn: true },
      },
      { userId: 'u-1', actorType: 'USER' },
    );

    expect(res.finalStatus).toBe('FAILED');
    expect(res.paidSmsTriggered).toBe(false);
    expect(res.paidSmsBlockedReason).toBe('PAID_SMS_DISABLED_BY_POLICY');
  });

  test('monthlySavingsByChannel aggregates avoided SMS costs per month by WhatsApp and Own SIM', () => {
    const costService = new ChannelCostTrackingService();
    const policy = {
      organizationId: 'org-1',
      whatsappEnabled: true,
      ownSimEnabled: true,
      paidSmsEnabled: true,
      smsFallbackAllowed: true,
      allowUnknownFallback: false,
      fallbackTimeoutSeconds: 300,
      maxDeliveryAttempts: 2,
      channelPriority: 'WHATSAPP,OWN_SIM,PAID_SMS',
      whatsappTemplateLanguage: 'en_US',
      paidSmsUnitCostCents: 30,
    };

    const mk = (id: string, createdAt: string, channel: DeliveryChannel, status: DeliveryAttemptStatus, segments = 1, costCents = 0) => ({
      id,
      organizationId: 'org-1',
      recipient: '+8801711000101',
      messageType: DeliveryMessageType.OTP,
      status: SmartDeliveryStatus.DELIVERED,
      activeChannel: channel,
      createdAt: new Date(createdAt),
      updatedAt: new Date(createdAt),
      message: { id: `m_${id}`, organizationId: 'org-1', kind: 'OTP' as const, status: MessageStatus.DELIVERED, to: '+8801711000101', body: '[OTP]', segmentCount: segments, deliveryBlocked: false },
      attempts: [{ id: `a_${id}`, deliveryId: id, channel, status, attempt: 1, costCents, createdAt: new Date(createdAt), updatedAt: new Date(createdAt) }],
    });

    const monthly = costService.monthlySavingsByChannel([
      mk('1', '2026-11-10T12:00:00Z', DeliveryChannel.WHATSAPP, DeliveryAttemptStatus.DELIVERED, 2),
      mk('2', '2026-11-15T12:00:00Z', DeliveryChannel.OWN_SIM, DeliveryAttemptStatus.DELIVERED, 1),
      mk('3', '2026-12-02T12:00:00Z', DeliveryChannel.WHATSAPP, DeliveryAttemptStatus.DELIVERED, 1),
      mk('4', '2026-12-03T12:00:00Z', DeliveryChannel.PAID_SMS, DeliveryAttemptStatus.DELIVERED, 1, 30),
    ], policy);

    expect(monthly).toHaveLength(2);
    expect(monthly[0]).toMatchObject({ month: '2026-11', whatsappAvoidedCents: 60, ownSimAvoidedCents: 30, paidSmsSpendCents: 0, totalAvoidedCents: 90 });
    expect(monthly[1]).toMatchObject({ month: '2026-12', whatsappAvoidedCents: 30, ownSimAvoidedCents: 0, paidSmsSpendCents: 30, totalAvoidedCents: 30 });
  });
});
