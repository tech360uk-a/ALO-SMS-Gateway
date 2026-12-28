import {
  WhatsAppTemplateService,
  buildMetaTemplatePayload,
  extractPlaceholders,
  isSafeExternalTemplateUrl,
  mapMetaTemplateStatus,
  validateWhatsAppTemplateInput,
} from './whatsapp-template.service';

function createTemplateHarness(runtimeConfig: Record<string, any> = {}) {
  const templates = new Map<string, any>();
  const policies = new Map<string, any>();
  const audits: any[] = [];
  let seq = 1;

  const prisma: any = {
    whatsAppTemplate: {
      findMany: jest.fn(async ({ where }: any) =>
        [...templates.values()].filter((row) => {
          if (where?.organizationId && row.organizationId !== where.organizationId) return false;
          if (where?.category && row.category !== where.category) return false;
          if (where?.status && row.status !== where.status) return false;
          return true;
        }),
      ),
      findUnique: jest.fn(async ({ where }: any) => templates.get(where.id) ?? null),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = templates.get(where.id);
        if (!row) return null;
        if (where.organizationId && row.organizationId !== where.organizationId) return null;
        return row;
      }),
      create: jest.fn(async ({ data }: any) => {
        const id = `wt_${seq++}`;
        const row = { id, ...data, createdAt: new Date(), updatedAt: new Date() };
        templates.set(id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = templates.get(where.id);
        const next = { ...row, ...data, updatedAt: new Date() };
        templates.set(where.id, next);
        return next;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const [id, row] of templates.entries()) {
          if (where.organizationId && row.organizationId !== where.organizationId) continue;
          if (row.name === where.name && row.language === where.language) {
            templates.set(id, { ...row, ...data, updatedAt: new Date() });
            count++;
          }
        }
        return { count };
      }),
      delete: jest.fn(async ({ where }: any) => {
        templates.delete(where.id);
      }),
    },
    organizationDeliveryPolicy: {
      findUnique: jest.fn(async ({ where }: any) => policies.get(where.organizationId) ?? null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const current = policies.get(where.organizationId);
        const next = current ? { ...current, ...update } : { ...create };
        policies.set(where.organizationId, next);
        return next;
      }),
    },
  };

  const audit: any = {
    record: jest.fn(async (entry: any) => {
      audits.push(entry);
    }),
  };

  const whatsapp: any = {
    getTemplateRuntimeConfig: jest.fn(async () => ({
      configured: false,
      graphApiVersion: 'v21.0',
      businessAccountId: null,
      accessToken: null,
      ...runtimeConfig,
    })),
  };

  const service = new WhatsAppTemplateService(prisma, audit, whatsapp);
  return { service, templates, policies, audits, prisma };
}

describe('WhatsAppTemplateService (active DeliveryModule)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('validates Meta naming, language, placeholders, and external HTTPS button URLs', () => {
    expect(extractPlaceholders('Hi {{1}}, order {{2}} ships {{1}}')).toEqual([1, 2]);
    expect(isSafeExternalTemplateUrl('https://alolabs.net/orders')).toBe(true);
    expect(isSafeExternalTemplateUrl('http://alolabs.net/orders')).toBe(false);
    expect(isSafeExternalTemplateUrl('https://127.0.0.1/hook')).toBe(false);

    expect(() =>
      validateWhatsAppTemplateInput({
        name: 'Bad Name!',
        category: 'UTILITY',
        bodyText: 'Hello',
      }),
    ).toThrow();

    expect(() =>
      validateWhatsAppTemplateInput({
        name: 'order_update',
        language: 'en_US',
        category: 'UTILITY',
        bodyText: 'Order {{2}} ready',
        bodyExamples: ['ORD-1'],
      }),
    ).toThrow();

    const auth = validateWhatsAppTemplateInput({
      name: 'alo_login_otp',
      language: 'en_US',
      category: 'AUTHENTICATION',
      bodyText: '{{1}} is your verification code.',
      codeExpirationMinutes: 10,
    });
    expect(auth.category).toBe('AUTHENTICATION');
    expect(auth.buttons[0].type).toBe('COPY_CODE');
  });

  test('builds official Meta Cloud API payloads for authentication and utility templates', () => {
    const authPayload = buildMetaTemplatePayload({
      name: 'alo_login_otp',
      language: 'en_US',
      category: 'AUTHENTICATION',
      bodyText: '{{1}} is your verification code.',
      codeExpirationMinutes: 10,
      addSecurityNote: true,
      buttons: [{ type: 'COPY_CODE', text: 'Copy code' }],
    });
    expect(authPayload.category).toBe('AUTHENTICATION');
    expect((authPayload.components as any[])[0]).toEqual({
      type: 'BODY',
      add_security_recommendation: true,
    });

    const utilPayload = buildMetaTemplatePayload({
      name: 'order_shipped',
      language: 'en_US',
      category: 'UTILITY',
      headerText: 'Shipment Update',
      bodyText: 'Hi {{1}}, your order {{2}} is on the way.',
      bodyExamples: ['Alex', 'ORD-402'],
      footerText: 'ALO Labs',
      buttons: [{ type: 'URL', text: 'Track order', url: 'https://alolabs.net/track/{{1}}', example: 'ORD-402' }],
    });
    expect(utilPayload.category).toBe('UTILITY');
    expect((utilPayload.components as any[]).find((c) => c.type === 'BODY').example).toEqual({
      body_text: [['Alex', 'ORD-402']],
    });
  });

  test('honestly marks submission as SUBMISSION_BLOCKED when Meta credentials are missing', async () => {
    const h = createTemplateHarness({ businessAccountId: null, accessToken: null });
    const created = await h.service.create(
      'org_1',
      {
        name: 'alo_otp_auth',
        language: 'en_US',
        category: 'AUTHENTICATION',
        bodyText: '{{1}} is your code.',
        codeExpirationMinutes: 5,
      },
      'admin_1',
      'USER',
    );

    const res = await h.service.submitToMeta(created.id, 'org_1', 'admin_1', 'USER');
    expect(res.submitted).toBe(false);
    expect(res.liveStatus).toBe('BLOCKED_MISSING_CREDENTIALS');
    expect(res.template.status).toBe('SUBMISSION_BLOCKED');
    expect(h.audits.some((a) => a.action === 'whatsapp_template.submit_blocked')).toBe(true);
  });

  test('submits to Meta Graph API, syncs live approval status with quiet-poll audit suppression, and sets default org OTP template', async () => {
    const h = createTemplateHarness({
      businessAccountId: 'waba_123',
      accessToken: 'test_token_server_only',
    });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'meta_tpl_99', status: 'PENDING', category: 'AUTHENTICATION' }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 'meta_tpl_99', name: 'alo_otp_live', language: 'en_US', category: 'AUTHENTICATION', status: 'APPROVED' }],
        }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 'meta_tpl_99', name: 'alo_otp_live', language: 'en_US', category: 'AUTHENTICATION', status: 'APPROVED' }],
        }),
      } as any);

    const created = await h.service.create(
      'org_1',
      {
        name: 'alo_otp_live',
        language: 'en_US',
        category: 'AUTHENTICATION',
        bodyText: '{{1}} is your verification code.',
        codeExpirationMinutes: 10,
      },
      'admin_1',
      'SUPER_ADMIN',
    );

    const submitted = await h.service.submitToMeta(created.id, 'org_1', 'admin_1', 'SUPER_ADMIN');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(submitted.submitted).toBe(true);
    expect(submitted.template.status).toBe('PENDING');
    expect(submitted.template.metaTemplateId).toBe('meta_tpl_99');

    const synced = await h.service.syncFromMeta('org_1', 'admin_1', 'SUPER_ADMIN', true);
    expect(synced.synced).toBe(true);
    expect(synced.updatedCount).toBe(1);
    expect(synced.statusChangedCount).toBe(1);
    expect(synced.lastSyncedAt).toBeDefined();
    expect(h.templates.get(created.id).status).toBe('APPROVED');
    expect(mapMetaTemplateStatus('IN_APPEAL')).toBe('PENDING');

    const syncAuditsAfterChange = h.audits.filter((a) => a.action === 'whatsapp_template.sync').length;
    expect(syncAuditsAfterChange).toBe(1);

    const quietNoop = await h.service.syncFromMeta('org_1', 'admin_1', 'SUPER_ADMIN', true);
    expect(quietNoop.synced).toBe(true);
    expect(quietNoop.statusChangedCount).toBe(0);
    expect(h.audits.filter((a) => a.action === 'whatsapp_template.sync').length).toBe(1);

    const def = await h.service.setDefaultAuthTemplate(created.id, 'admin_1');
    expect(def.defaultAuthTemplateName).toBe('alo_otp_live');
    expect(def.approved).toBe(true);
    expect(h.policies.get('org_1').whatsappTemplateName).toBe('alo_otp_live');
    expect(h.audits.some((a) => a.action === 'admin.whatsapp_template.set_default_auth')).toBe(true);
  });
});
