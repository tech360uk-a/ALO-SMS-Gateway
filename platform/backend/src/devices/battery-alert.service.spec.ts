import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  BatteryAlertService,
  DEFAULT_ALERT_PREFERENCES,
  shouldTriggerLowBatteryAlert,
  validateAlertPreferencesInput,
} from './battery-alert.service';

function createHarness(options: {
  threshold?: number;
  pref?: Record<string, any> | null;
  lastLowBatteryAlertAt?: Date | null;
  adminEmails?: string[];
  whatsappConfigured?: boolean;
  whatsappResult?: { status: 'ACCEPTED' | 'FAILED' | 'UNKNOWN' | 'UNAVAILABLE'; reason: string };
  claimCount?: number;
  webhooks?: Array<{ id: string; events: string[] }>;
  device?: Record<string, any> | null;
} = {}) {
  const notifications: any[] = [];
  const queuedEmails: any[] = [];
  const waCalls: any[] = [];
  const webhookEmits: any[] = [];
  const audits: any[] = [];
  let storedLastAlert = options.lastLowBatteryAlertAt ?? null;
  let storedThreshold = options.threshold ?? 20;
  let storedPref = options.pref ?? null;

  const prisma: any = {
    organization: {
      findUnique: jest.fn(async () => ({ lowBatteryThreshold: storedThreshold, name: 'Acme Org' })),
      update: jest.fn(async ({ data }: any) => {
        if (typeof data.lowBatteryThreshold === 'number') {
          storedThreshold = data.lowBatteryThreshold;
        }
        return { lowBatteryThreshold: storedThreshold };
      }),
    },
    organizationAlertPreference: {
      findUnique: jest.fn(async () => storedPref),
      upsert: jest.fn(async ({ create, update }: any) => {
        storedPref = {
          ...(storedPref ? { ...storedPref, ...update } : create),
          updatedAt: new Date('2026-12-28T02:00:00.000Z'),
        };
        return storedPref;
      }),
    },
    membership: {
      findMany: jest.fn(async () =>
        (options.adminEmails ?? ['owner@acme.test', 'admin@acme.test']).map((email) => ({
          user: { email },
        })),
      ),
    },
    device: {
      findFirst: jest.fn(async () =>
        options.device === null
          ? null
          : {
              id: 'dev_1',
              name: 'Gateway Pixel',
              batteryPercent: 14,
              isCharging: false,
              lastHeartbeatAt: new Date('2026-12-28T02:55:00.000Z'),
              lastLowBatteryAlertAt: storedLastAlert,
              ...(options.device ?? {}),
              organization: {
                name: 'Acme Org',
                lowBatteryThreshold: storedThreshold,
                alertPreference: storedPref,
              },
            },
      ),
      updateMany: jest.fn(async ({ data }: any) => {
        if (options.claimCount === 0) return { count: 0 };
        storedLastAlert = data.lastLowBatteryAlertAt;
        return { count: 1 };
      }),
    },
    webhook: {
      findMany: jest.fn(async () => options.webhooks ?? []),
    },
    notification: {
      create: jest.fn(async ({ data }: any) => {
        notifications.push(data);
        return data;
      }),
    },
    recipientChannel: {
      findUnique: jest.fn(async () => null),
    },
  };

  const email: any = {
    queue: jest.fn(async (input: any) => {
      queuedEmails.push(input);
      return input;
    }),
  };

  const whatsapp: any = {
    isConfigured: jest.fn(async () => options.whatsappConfigured ?? true),
    send: jest.fn(async (input: any) => {
      waCalls.push(input);
      return options.whatsappResult ?? { status: 'ACCEPTED', reason: 'WHATSAPP_ACCEPTED', providerMessageId: 'wamid_1' };
    }),
  };

  const webhooks: any = {
    emit: jest.fn(async (organizationId: string, eventType: string, payload: Record<string, unknown>) => {
      webhookEmits.push({ organizationId, eventType, payload });
    }),
  };

  const audit: any = {
    record: jest.fn(async (entry: any) => {
      audits.push(entry);
    }),
  };

  return {
    service: new BatteryAlertService(prisma, email, whatsapp, webhooks, audit),
    prisma,
    notifications,
    queuedEmails,
    waCalls,
    webhookEmits,
    audits,
    getLastAlert: () => storedLastAlert,
  };
}

describe('BatteryAlertService', () => {
  test('returns default preferences with admin member email fallback list', async () => {
    const h = createHarness({ threshold: 25, pref: null, whatsappConfigured: false });
    const res = await h.service.getPreferences('org_1');
    expect(res).toEqual({
      ...DEFAULT_ALERT_PREFERENCES,
      lowBatteryThreshold: 25,
      adminMemberEmails: ['owner@acme.test', 'admin@acme.test'],
      whatsappConfigured: false,
      updatedAt: null,
      isDefault: true,
    });
  });

  test('shouldTriggerLowBatteryAlert honors threshold, charging state, and cooldown', () => {
    const now = new Date('2026-12-28T03:00:00.000Z');
    const recent = new Date(now.getTime() - 10 * 60_000);
    const old = new Date(now.getTime() - 65 * 60_000);

    expect(shouldTriggerLowBatteryAlert({ batteryPercent: 18, isCharging: false, threshold: 20, lastAlertAt: null, cooldownMinutes: 60, now })).toBe(true);
    expect(shouldTriggerLowBatteryAlert({ batteryPercent: 20, isCharging: false, threshold: 20, lastAlertAt: null, cooldownMinutes: 60, now })).toBe(false);
    expect(shouldTriggerLowBatteryAlert({ batteryPercent: 10, isCharging: true, threshold: 20, lastAlertAt: null, cooldownMinutes: 60, now })).toBe(false);
    expect(shouldTriggerLowBatteryAlert({ batteryPercent: 15, isCharging: false, threshold: 20, lastAlertAt: recent, cooldownMinutes: 60, now })).toBe(false);
    expect(shouldTriggerLowBatteryAlert({ batteryPercent: 15, isCharging: false, threshold: 20, lastAlertAt: old, cooldownMinutes: 60, now })).toBe(true);
    expect(shouldTriggerLowBatteryAlert({ batteryPercent: null, isCharging: false, threshold: 20, lastAlertAt: null, cooldownMinutes: 60, now })).toBe(false);
  });

  test('validateAlertPreferencesInput rejects invalid bounds and missing channels/numbers', () => {
    expect(() =>
      validateAlertPreferencesInput({ lowBatteryThreshold: 3 }, DEFAULT_ALERT_PREFERENCES),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAlertPreferencesInput({ cooldownMinutes: 5 }, DEFAULT_ALERT_PREFERENCES),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAlertPreferencesInput(
        { lowBatteryAlertsEnabled: true, alertViaEmail: false, alertViaWhatsapp: false },
        DEFAULT_ALERT_PREFERENCES,
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAlertPreferencesInput(
        { lowBatteryAlertsEnabled: true, alertViaEmail: false, alertViaWhatsapp: true, alertWhatsappNumbers: [] },
        DEFAULT_ALERT_PREFERENCES,
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAlertPreferencesInput({ alertEmails: ['not-an-email'] }, DEFAULT_ALERT_PREFERENCES),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAlertPreferencesInput({ whatsappTemplateName: 'Bad Name!' }, DEFAULT_ALERT_PREFERENCES),
    ).toThrow(BadRequestException);

    const valid = validateAlertPreferencesInput(
      {
        lowBatteryAlertsEnabled: true,
        lowBatteryThreshold: 15,
        alertViaEmail: true,
        alertEmails: ['Ops@Acme.test', 'ops@acme.test'],
        alertViaWhatsapp: true,
        alertWhatsappNumbers: ['+8801711000101', '+8801711000101'],
        cooldownMinutes: 45,
        whatsappTemplateName: 'alo_low_battery_alert',
        whatsappTemplateLanguage: 'en_US',
      },
      DEFAULT_ALERT_PREFERENCES,
    );
    expect(valid.alertEmails).toEqual(['ops@acme.test']);
    expect(valid.alertWhatsappNumbers).toEqual(['+8801711000101']);
  });

  test('evaluateHeartbeatAlert sends in-app notification, email, and WhatsApp once within cooldown', async () => {
    const h = createHarness({
      threshold: 20,
      pref: {
        lowBatteryAlertsEnabled: true,
        alertViaEmail: true,
        alertViaWhatsapp: true,
        alertEmails: [],
        alertWhatsappNumbers: ['+8801711000101'],
        cooldownMinutes: 60,
        whatsappTemplateName: 'alo_low_battery_alert',
        whatsappTemplateLanguage: 'en_US',
      },
    });
    const now = new Date('2026-12-28T03:00:00.000Z');
    const first = await h.service.evaluateHeartbeatAlert('dev_1', 'org_1', 14, false, now);
    expect(first).toEqual({ triggered: true, emailQueued: 2, whatsappAccepted: 1 });
    expect(h.notifications).toHaveLength(1);
    expect(h.queuedEmails).toHaveLength(2);
    expect(h.waCalls).toHaveLength(1);
    expect(h.audits).toHaveLength(1);

    // Repeat heartbeat 5 minutes later should not re-alert
    const second = await h.service.evaluateHeartbeatAlert(
      'dev_1',
      'org_1',
      12,
      false,
      new Date(now.getTime() + 5 * 60_000),
    );
    expect(second).toEqual({ triggered: false, emailQueued: 0, whatsappAccepted: 0 });
    expect(h.notifications).toHaveLength(1);
  });

  test('evaluateHeartbeatAlert clears cooldown when device starts charging or recovers', async () => {
    const h = createHarness({
      threshold: 20,
      lastLowBatteryAlertAt: new Date('2026-12-28T02:30:00.000Z'),
      pref: {
        lowBatteryAlertsEnabled: true,
        alertViaEmail: true,
        alertViaWhatsapp: false,
        alertEmails: ['ops@acme.test'],
        alertWhatsappNumbers: [],
        cooldownMinutes: 60,
        whatsappTemplateName: null,
        whatsappTemplateLanguage: 'en_US',
      },
    });
    const res = await h.service.evaluateHeartbeatAlert('dev_1', 'org_1', 26, false);
    expect(res).toEqual({ triggered: false, emailQueued: 0, whatsappAccepted: 0 });
    expect(h.getLastAlert()).toBeNull();
  });

  test('testBatteryWebhookDispatch queues device.battery_low for matching webhooks and records audit', async () => {
    const h = createHarness({
      threshold: 20,
      webhooks: [
        { id: 'wh_1', events: ['device.battery_low'] },
        { id: 'wh_2', events: ['*'] },
        { id: 'wh_3', events: ['message.delivered'] },
      ],
    });
    const res = await h.service.testBatteryWebhookDispatch('org_1', 'dev_1', 'user_1');
    expect(res.ok).toBe(true);
    expect(res.queuedCount).toBe(2);
    expect(h.webhookEmits).toHaveLength(1);
    expect(h.webhookEmits[0]).toMatchObject({
      organizationId: 'org_1',
      eventType: 'device.battery_low',
      payload: {
        test: true,
        deviceId: 'dev_1',
        batteryPercent: 14,
        threshold: 20,
        belowThreshold: true,
      },
    });
    expect(h.audits[0].action).toBe('device.battery.webhook_test');
  });

  test('testBatteryWebhookDispatch reports zero queued when no matching webhook exists and throws on missing device', async () => {
    const none = createHarness({ webhooks: [{ id: 'wh_1', events: ['message.sent'] }] });
    const res = await none.service.testBatteryWebhookDispatch('org_1', 'dev_1', 'user_1');
    expect(res.ok).toBe(false);
    expect(res.queuedCount).toBe(0);
    expect(none.webhookEmits).toHaveLength(0);

    const missing = createHarness({ device: null });
    await expect(missing.service.testBatteryWebhookDispatch('org_1', 'missing', 'user_1')).rejects.toThrow(NotFoundException);
  });
});
