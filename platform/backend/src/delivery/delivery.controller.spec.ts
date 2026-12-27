import { UserRole } from '@prisma/client';
import { DeliveryController, WhatsAppWebhookController } from './delivery.controller';

function harness() {
  const whatsapp: any = { verifyWebhookSignature: jest.fn(async () => true) };
  const router: any = { handleWhatsAppStatus: jest.fn(async () => null) };
  const integrations: any = { verifyWebhookToken: jest.fn(async () => true) };
  const controller = new WhatsAppWebhookController(whatsapp, router, integrations);
  return { controller, whatsapp, router, integrations };
}

function request(body: any, signature = 'sha256=valid') {
  return {
    rawBody: Buffer.from('raw-meta-body'),
    headers: { 'x-hub-signature-256': signature },
    body,
  };
}

function payload(status: any = { id: 'wa-1', status: 'delivered', costCents: 9 }) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'business-1',
      changes: [{ field: 'messages', value: { statuses: [status] } }],
    }],
  };
}

describe('DeliveryController recipient privileges', () => {
  it('rejects a non-Super-Admin service-window write before updating consent', async () => {
    const consent = { update: jest.fn() };
    const analytics = { recipients: jest.fn(async () => [{ id: 'recipient-1', phone: '+8801711000101' }]) };
    const controller = new DeliveryController(
      {} as any, analytics as any, {} as any, consent as any, {} as any,
    );
    await expect(controller.updateRecipient(
      'org-1', { id: 'admin-1', role: UserRole.CUSTOMER }, 'recipient-1',
      { whatsappServiceWindowUntil: new Date().toISOString() },
    )).rejects.toThrow('Only a Super Admin');
    expect(consent.update).not.toHaveBeenCalled();
  });
});

describe('WhatsApp webhook controller', () => {
  it('verifies the Meta subscription token and returns the challenge', async () => {
    const { controller, integrations } = harness();
    const response: any = {
      status: jest.fn().mockReturnThis(),
      type: jest.fn().mockReturnThis(),
      send: jest.fn(),
    };
    await controller.verifySubscription(response, 'subscribe', 'verify-token', 'challenge-1');
    expect(integrations.verifyWebhookToken).toHaveBeenCalledWith('verify-token');
    expect(response.send).toHaveBeenCalledWith('challenge-1');
  });

  it('rejects an invalid subscription token', async () => {
    const { controller, integrations } = harness();
    integrations.verifyWebhookToken.mockResolvedValue(false);
    await expect(controller.verifySubscription(
      { status: jest.fn().mockReturnThis(), type: jest.fn().mockReturnThis(), send: jest.fn() },
      'subscribe', 'wrong', 'challenge-1',
    )).rejects.toThrow('Invalid WhatsApp webhook verification');
  });

  it('accepts a signed valid status and forwards its numeric cost', async () => {
    const { controller, router } = harness();
    await expect(controller.receive(request(payload()))).resolves.toEqual({ ok: true, processed: 1 });
    expect(router.handleWhatsAppStatus).toHaveBeenCalledWith('wa-1', 'DELIVERED', 9);
  });

  it('rejects an invalid signature before processing the payload', async () => {
    const { controller, whatsapp, router } = harness();
    whatsapp.verifyWebhookSignature.mockResolvedValue(false);
    await expect(controller.receive(request(payload()))).rejects.toThrow('Invalid WhatsApp webhook signature');
    expect(router.handleWhatsAppStatus).not.toHaveBeenCalled();
  });

  it('handles played receipts and ignores non-fatal Meta statuses without deriving a price', async () => {
    const { controller, router } = harness();
    const played = payload({ id: 'wa-played', status: 'played', pricing: { billable: true, category: 'utility' } });
    await expect(controller.receive(request(played))).resolves.toEqual({ ok: true, processed: 1 });
    expect(router.handleWhatsAppStatus).toHaveBeenCalledWith('wa-played', 'DELIVERED', null);
    router.handleWhatsAppStatus.mockClear();
    await expect(controller.receive(request(payload({ id: 'wa-warning', status: 'warning' }))))
      .resolves.toEqual({ ok: true, processed: 0 });
    expect(router.handleWhatsAppStatus).not.toHaveBeenCalled();
  });

  it('rejects malformed envelopes and unknown statuses instead of creating fallback signals', async () => {
    const { controller, router } = harness();
    await expect(controller.receive(request({ object: 'wrong', entry: [] })))
      .rejects.toThrow('Invalid WhatsApp webhook payload');
    await expect(controller.receive(request(payload({ id: 'wa-1', status: 'mystery' }))))
      .rejects.toThrow('Invalid WhatsApp message status');
    expect(router.handleWhatsAppStatus).not.toHaveBeenCalled();
  });
});
