import { BadRequestException } from '@nestjs/common';
import * as webhookSecurity from '../common/webhook-security';
import {
  DEFAULT_WEBHOOK_RETRY_POLICY,
  WebhooksService,
  buildBackoffSchedulePreview,
  computeWebhookBackoffDelayMs,
  validateWebhookRetryPolicyInput,
} from './webhooks.service';

function createHarness(initialPolicy: Record<string, any> | null = null) {
  let storedPolicy = initialPolicy;
  const deliveries: any[] = [];
  const audits: any[] = [];

  const prisma: any = {
    organizationWebhookPolicy: {
      findUnique: jest.fn(async () => storedPolicy),
      upsert: jest.fn(async ({ create, update }: any) => {
        const next = storedPolicy ? { ...storedPolicy, ...update } : { ...create };
        storedPolicy = { ...next, updatedAt: new Date('2026-12-28T00:00:00.000Z') };
        return storedPolicy;
      }),
    },
    webhook: {
      findUnique: jest.fn(async () => ({
        id: 'wh_1',
        organizationId: 'org_1',
        url: 'https://example.com/hook',
        secretEnc: null,
        isActive: true,
      })),
    },
    webhookDelivery: {
      create: jest.fn(async ({ data }: any) => {
        deliveries.push(data);
        return data;
      }),
    },
  };

  const vault: any = {
    decrypt: jest.fn(() => 'secret'),
    encrypt: jest.fn((v: string) => v),
  };

  const queues: any = {
    enqueueWebhook: jest.fn(async () => undefined),
  };

  const audit: any = {
    record: jest.fn(async (entry: any) => {
      audits.push(entry);
    }),
  };

  return {
    service: new WebhooksService(prisma, vault, queues, audit),
    prisma,
    queues,
    deliveries,
    audits,
  };
}

describe('Webhook retry policy & timeout settings', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('returns defaults when no organization policy row exists', async () => {
    const h = createHarness(null);
    const settings = await h.service.getSettings('org_1');
    expect(settings).toEqual({
      ...DEFAULT_WEBHOOK_RETRY_POLICY,
      schedulePreviewMs: [2_000, 4_000],
      updatedAt: null,
      isDefault: true,
    });
  });

  test('computes exponential backoff with capping', () => {
    const policy = {
      maxAttempts: 6,
      baseBackoffMs: 2_000,
      backoffMultiplier: 2.5,
      maxBackoffMs: 20_000,
      timeoutMs: 8_000,
    };
    expect(computeWebhookBackoffDelayMs(1, policy)).toBe(2_000);
    expect(computeWebhookBackoffDelayMs(2, policy)).toBe(5_000);
    expect(computeWebhookBackoffDelayMs(3, policy)).toBe(12_500);
    expect(computeWebhookBackoffDelayMs(4, policy)).toBe(20_000);
    expect(computeWebhookBackoffDelayMs(5, policy)).toBe(20_000);
    expect(buildBackoffSchedulePreview(policy)).toEqual([2_000, 5_000, 12_500, 20_000, 20_000]);
  });

  test('rejects invalid retry and timeout values', () => {
    expect(() =>
      validateWebhookRetryPolicyInput({ maxAttempts: 0 }, DEFAULT_WEBHOOK_RETRY_POLICY),
    ).toThrow(BadRequestException);
    expect(() =>
      validateWebhookRetryPolicyInput({ maxAttempts: 11 }, DEFAULT_WEBHOOK_RETRY_POLICY),
    ).toThrow(BadRequestException);
    expect(() =>
      validateWebhookRetryPolicyInput({ baseBackoffMs: 100 }, DEFAULT_WEBHOOK_RETRY_POLICY),
    ).toThrow(BadRequestException);
    expect(() =>
      validateWebhookRetryPolicyInput({ backoffMultiplier: Number.NaN }, DEFAULT_WEBHOOK_RETRY_POLICY),
    ).toThrow(BadRequestException);
    expect(() =>
      validateWebhookRetryPolicyInput({ backoffMultiplier: 6 }, DEFAULT_WEBHOOK_RETRY_POLICY),
    ).toThrow(BadRequestException);
    expect(() =>
      validateWebhookRetryPolicyInput(
        { baseBackoffMs: 10_000, maxBackoffMs: 5_000 },
        DEFAULT_WEBHOOK_RETRY_POLICY,
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      validateWebhookRetryPolicyInput({ timeoutMs: 500 }, DEFAULT_WEBHOOK_RETRY_POLICY),
    ).toThrow(BadRequestException);
    expect(() =>
      validateWebhookRetryPolicyInput({ timeoutMs: 60_000 }, DEFAULT_WEBHOOK_RETRY_POLICY),
    ).toThrow(BadRequestException);
  });

  test('persists valid settings and records an audit entry', async () => {
    const h = createHarness(null);
    const saved = await h.service.updateSettings('org_1', 'user_admin', {
      maxAttempts: 4,
      baseBackoffMs: 3_000,
      backoffMultiplier: 2,
      maxBackoffMs: 30_000,
      timeoutMs: 15_000,
    });
    expect(saved.isDefault).toBe(false);
    expect(saved.schedulePreviewMs).toEqual([3_000, 6_000, 12_000]);
    expect(saved.updatedAt).toBe('2026-12-28T00:00:00.000Z');
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      organizationId: 'org_1',
      userId: 'user_admin',
      action: 'webhook.settings.update',
      entityType: 'OrganizationWebhookPolicy',
      entityId: 'org_1',
    });
  });

  test('deliverAttempt enforces configured timeoutMs, maxAttempts, and exponential delay', async () => {
    const h = createHarness({
      organizationId: 'org_1',
      maxAttempts: 4,
      baseBackoffMs: 1_500,
      backoffMultiplier: 3,
      maxBackoffMs: 10_000,
      timeoutMs: 7_500,
      updatedAt: new Date('2026-12-28T00:00:00.000Z'),
    });
    jest.spyOn(webhookSecurity, 'assertPublicWebhookUrl').mockResolvedValue(undefined as any);
    const reqSpy = jest.spyOn(webhookSecurity, 'requestPublicWebhook').mockResolvedValue({
      status: 503,
    } as any);

    await h.service.deliverAttempt('wh_1', 'message.delivered', '{"ok":true}', 2);

    expect(reqSpy).toHaveBeenCalledWith(
      'https://example.com/hook',
      expect.objectContaining({ timeoutMs: 7_500 }),
    );
    expect(h.queues.enqueueWebhook).toHaveBeenCalledWith(
      'wh_1',
      'message.delivered',
      '{"ok":true}',
      3,
      4_500,
    );
    expect(h.deliveries).toHaveLength(1);
  });

  test('deliverAttempt stops retrying once configured maxAttempts is reached', async () => {
    const h = createHarness({
      organizationId: 'org_1',
      maxAttempts: 2,
      baseBackoffMs: 2_000,
      backoffMultiplier: 2,
      maxBackoffMs: 60_000,
      timeoutMs: 5_000,
      updatedAt: new Date('2026-12-28T00:00:00.000Z'),
    });
    jest.spyOn(webhookSecurity, 'assertPublicWebhookUrl').mockResolvedValue(undefined as any);
    jest.spyOn(webhookSecurity, 'requestPublicWebhook').mockResolvedValue({
      status: 500,
    } as any);

    await h.service.deliverAttempt('wh_1', 'message.failed', '{}', 2);

    expect(h.queues.enqueueWebhook).not.toHaveBeenCalled();
  });
});
