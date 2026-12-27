import * as crypto from 'crypto';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';

const PHONE = '+8801711000101';
const originalFetch = global.fetch;

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'singleton',
    isActive: true,
    accessTokenEnc: 'access-enc',
    phoneNumberId: '123456789',
    businessAccountId: 'business-1',
    apiVersion: 'v21.0',
    webhookSecretEnc: 'webhook-enc',
    webhookVerifyTokenEnc: 'verify-enc',
    ...overrides,
  } as any;
}

function harness(current = row()) {
  const prisma: any = {
    whatsAppIntegration: { findUnique: jest.fn(async () => current) },
  };
  const vault: any = {
    decrypt: jest.fn((value: string) => value === 'access-enc' ? 'access-token' : 'webhook-secret'),
  };
  const service = new WhatsAppDeliveryService(prisma, vault);
  return { service, prisma, vault };
}

describe('WhatsApp Cloud API delivery safeguards', () => {
  beforeEach(() => {
    global.fetch = jest.fn() as any;
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('requires an approved authentication template for OTP', async () => {
    const { service } = harness();
    const result = await service.send({
      to: PHONE,
      body: 'Verification code queued',
      otp: true,
      requireTemplate: true,
    });
    expect(result.status).toBe('UNAVAILABLE');
    expect(result.reason).toContain('TEMPLATE');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('uses a text message only inside a valid service window and captures numeric cost', async () => {
    const { service } = harness();
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ messages: [{ id: 'wa-1' }], cost: 7 }),
    });
    const result = await service.send({
      to: PHONE,
      body: 'Account notification',
      serviceWindowUntil: new Date(Date.now() + 60_000),
    });
    expect(result).toEqual(expect.objectContaining({
      status: 'ACCEPTED', providerMessageId: 'wa-1', costCents: 7,
    }));
    const request = (global.fetch as jest.Mock).mock.calls[0][1];
    expect(JSON.parse(request.body).type).toBe('text');
  });

  it('does not use a service window to bypass the marketing template requirement', async () => {
    const { service } = harness();
    const result = await service.send({
      to: PHONE,
      body: 'Promotion',
      requireTemplate: true,
      serviceWindowUntil: new Date(Date.now() + 60_000),
    });
    expect(result.status).toBe('UNAVAILABLE');
    expect(result.reason).toContain('MARKETING');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not treat a string or invalid numeric cost as a provider charge', async () => {
    const { service } = harness();
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ messages: [{ id: 'wa-2' }], cost: '7' }),
    }).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ messages: [{ id: 'wa-3' }], cost: -1 }),
    }).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ messages: [{ id: 'wa-4' }], cost: Number.POSITIVE_INFINITY }),
    });
    for (const id of ['wa-2', 'wa-3', 'wa-4']) {
      const result = await service.send({
        to: PHONE,
        body: 'Account notification',
        serviceWindowUntil: new Date(Date.now() + 60_000),
      });
      expect(result.status).toBe('ACCEPTED');
      expect(result.costCents).toBeNull();
      expect(result.providerMessageId).toBe(id);
    }
  });

  it('verifies the raw-body HMAC and rejects incomplete active configuration', async () => {
    const { service } = harness();
    const raw = Buffer.from('{"object":"whatsapp_business_account"}');
    const signature = `sha256=${crypto.createHmac('sha256', 'webhook-secret').update(raw).digest('hex')}`;
    expect(await service.verifyWebhookSignature(raw, signature)).toBe(true);
    expect(await service.verifyWebhookSignature(raw, 'sha256=bad')).toBe(false);

    const incomplete = harness(row({ webhookVerifyTokenEnc: null }));
    expect(await incomplete.service.isConfigured()).toBe(false);
    expect((await incomplete.service.send({
      to: PHONE, body: 'hello', serviceWindowUntil: new Date(Date.now() + 60_000),
    })).status).toBe('UNAVAILABLE');
  });
});
