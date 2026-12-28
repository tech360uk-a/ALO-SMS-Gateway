import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  WhatsAppTemplateCategory,
  WhatsAppTemplateStatus,
} from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { isValidHttpsUrl } from '../common/security';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';

export type TemplateButtonType = 'COPY_CODE' | 'URL' | 'QUICK_REPLY';

export interface WhatsAppTemplateButtonInput {
  type: TemplateButtonType;
  text: string;
  url?: string;
  example?: string;
}

export interface WhatsAppTemplateInput {
  name: string;
  language?: string;
  category: WhatsAppTemplateCategory;
  headerText?: string | null;
  bodyText: string;
  bodyExamples?: string[];
  footerText?: string | null;
  codeExpirationMinutes?: number | null;
  addSecurityNote?: boolean;
  buttons?: WhatsAppTemplateButtonInput[];
}

export interface NormalizedWhatsAppTemplateInput {
  name: string;
  language: string;
  category: WhatsAppTemplateCategory;
  headerText: string | null;
  bodyText: string;
  bodyExamples: string[];
  footerText: string | null;
  codeExpirationMinutes: number | null;
  addSecurityNote: boolean;
  buttons: WhatsAppTemplateButtonInput[];
}

export type TemplateActorType = 'USER' | 'API_KEY' | 'SUPER_ADMIN';

const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_CODE_RE = /^[a-z]{2}(_[A-Z]{2})?$/;
const PLACEHOLDER_RE = /\{\{(\d+)\}\}/g;

export function isSafeExternalTemplateUrl(raw: string): boolean {
  if (!isValidHttpsUrl(raw)) return false;
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase();
    return !(
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '169.254.169.254' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^127\./.test(host)
    );
  } catch {
    return false;
  }
}

export function extractPlaceholders(bodyText: string): number[] {
  const seen = new Set<number>();
  let match: RegExpExecArray | null;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((match = PLACEHOLDER_RE.exec(bodyText)) !== null) {
    seen.add(Number(match[1]));
  }
  return [...seen].sort((a, b) => a - b);
}

export function mapMetaTemplateStatus(raw?: string | null): WhatsAppTemplateStatus {
  const up = String(raw ?? '').toUpperCase();
  if (up === 'APPROVED') return 'APPROVED';
  if (up === 'PENDING' || up === 'IN_APPEAL' || up === 'PENDING_DELETION') return 'PENDING';
  if (up === 'REJECTED') return 'REJECTED';
  if (up === 'PAUSED') return 'PAUSED';
  if (up === 'DISABLED' || up === 'DELETED' || up === 'LIMIT_EXCEEDED') return 'DISABLED';
  return 'PENDING';
}

export function validateWhatsAppTemplateInput(
  input: WhatsAppTemplateInput,
): NormalizedWhatsAppTemplateInput {
  const name = String(input.name ?? '').trim().toLowerCase();
  if (!TEMPLATE_NAME_RE.test(name)) {
    throw new BadRequestException(
      'Template name must use only lowercase letters, numbers, and underscores (1-512 chars).',
    );
  }

  const language = String(input.language ?? 'en_US').trim() || 'en_US';
  if (!LANGUAGE_CODE_RE.test(language)) {
    throw new BadRequestException(
      'Template language must match Meta format (for example: en_US, bn, bn_BD).',
    );
  }

  const category = String(input.category ?? '').toUpperCase() as WhatsAppTemplateCategory;
  if (!['AUTHENTICATION', 'UTILITY', 'MARKETING'].includes(category)) {
    throw new BadRequestException('Category must be AUTHENTICATION, UTILITY, or MARKETING.');
  }

  const headerText = input.headerText?.trim() || null;
  const footerText = input.footerText?.trim() || null;
  const rawBody = String(input.bodyText ?? '').trim();

  if (headerText && headerText.length > 60) {
    throw new BadRequestException('Header text cannot exceed 60 characters.');
  }
  if (footerText && footerText.length > 60) {
    throw new BadRequestException('Footer text cannot exceed 60 characters.');
  }

  if (category === 'AUTHENTICATION') {
    const bodyText = rawBody || '{{1}} is your verification code.';
    const expiry =
      input.codeExpirationMinutes === undefined || input.codeExpirationMinutes === null
        ? 10
        : Number(input.codeExpirationMinutes);
    if (!Number.isInteger(expiry) || expiry < 1 || expiry > 90) {
      throw new BadRequestException('Code expiration must be an integer between 1 and 90 minutes.');
    }
    const rawButtons = Array.isArray(input.buttons) ? input.buttons : [];
    const copyButtons = rawButtons.filter((b) => b?.type === 'COPY_CODE');
    if (rawButtons.length > 1 || rawButtons.some((b) => b?.type !== 'COPY_CODE')) {
      throw new BadRequestException('Authentication templates only support one COPY_CODE OTP button.');
    }
    const buttons: WhatsAppTemplateButtonInput[] =
      copyButtons.length > 0
        ? [{ type: 'COPY_CODE', text: copyButtons[0].text?.trim().slice(0, 25) || 'Copy code' }]
        : [{ type: 'COPY_CODE', text: 'Copy code' }];

    return {
      name,
      language,
      category,
      headerText: null,
      bodyText: bodyText.slice(0, 1024),
      bodyExamples: ['123456'],
      footerText: null,
      codeExpirationMinutes: expiry,
      addSecurityNote: input.addSecurityNote !== false,
      buttons,
    };
  }

  if (!rawBody) {
    throw new BadRequestException('Template body text is required.');
  }
  if (rawBody.length > 1024) {
    throw new BadRequestException('Template body text cannot exceed 1024 characters.');
  }

  const placeholders = extractPlaceholders(rawBody);
  for (let i = 0; i < placeholders.length; i++) {
    if (placeholders[i] !== i + 1) {
      throw new BadRequestException(
        'Body placeholders must be sequential starting at {{1}} (for example: {{1}}, {{2}}).',
      );
    }
  }

  const bodyExamples = Array.isArray(input.bodyExamples)
    ? input.bodyExamples.map((s) => String(s ?? '').trim())
    : [];
  if (placeholders.length > 0) {
    if (bodyExamples.length < placeholders.length) {
      throw new BadRequestException(
        `Provide ${placeholders.length} sample value(s) for body placeholders before submitting to Meta.`,
      );
    }
    for (let i = 0; i < placeholders.length; i++) {
      if (!bodyExamples[i]) {
        throw new BadRequestException(`Sample value for {{${i + 1}}} cannot be empty.`);
      }
    }
  }

  const rawButtons = Array.isArray(input.buttons) ? input.buttons : [];
  if (rawButtons.length > 3) {
    throw new BadRequestException('Templates support up to 3 buttons.');
  }

  const buttons: WhatsAppTemplateButtonInput[] = rawButtons.map((btn, idx) => {
    const type = String(btn?.type ?? '').toUpperCase() as TemplateButtonType;
    const text = String(btn?.text ?? '').trim();
    if (!text || text.length > 25) {
      throw new BadRequestException(`Button #${idx + 1} label must be 1-25 characters.`);
    }
    if (type === 'URL') {
      const url = String(btn?.url ?? '').trim();
      if (!url || !isSafeExternalTemplateUrl(url.replace(/\{\{1\}\}/g, 'example'))) {
        throw new BadRequestException(
          `Button #${idx + 1} URL must be a valid external HTTPS URL.`,
        );
      }
      return {
        type: 'URL',
        text,
        url,
        ...(btn.example?.trim() ? { example: btn.example.trim() } : {}),
      };
    }
    if (type === 'QUICK_REPLY') {
      return { type: 'QUICK_REPLY', text };
    }
    throw new BadRequestException(
      `Button #${idx + 1} type must be URL or QUICK_REPLY for notification templates.`,
    );
  });

  return {
    name,
    language,
    category,
    headerText,
    bodyText: rawBody,
    bodyExamples: bodyExamples.slice(0, placeholders.length),
    footerText,
    codeExpirationMinutes: null,
    addSecurityNote: false,
    buttons,
  };
}

/**
 * Builds the official Meta Graph API `/message_templates` creation payload.
 * Follows Meta's authentication and utility/marketing component specification.
 */
export function buildMetaTemplatePayload(template: {
  name: string;
  language: string;
  category: WhatsAppTemplateCategory;
  headerText?: string | null;
  bodyText: string;
  bodyExamples?: string[] | null;
  footerText?: string | null;
  codeExpirationMinutes?: number | null;
  addSecurityNote?: boolean | null;
  buttons?: WhatsAppTemplateButtonInput[] | Prisma.JsonValue | null;
}): Record<string, unknown> {
  const buttons = Array.isArray(template.buttons)
    ? (template.buttons as unknown as WhatsAppTemplateButtonInput[])
    : [];

  if (template.category === 'AUTHENTICATION') {
    const components: Array<Record<string, unknown>> = [
      {
        type: 'BODY',
        add_security_recommendation: template.addSecurityNote !== false,
      },
    ];
    if (template.codeExpirationMinutes) {
      components.push({
        type: 'FOOTER',
        code_expiration_minutes: template.codeExpirationMinutes,
      });
    }
    const copyLabel = buttons.find((b) => b.type === 'COPY_CODE')?.text || 'Copy code';
    components.push({
      type: 'BUTTONS',
      buttons: [
        {
          type: 'OTP',
          otp_type: 'COPY_CODE',
          text: copyLabel,
        },
      ],
    });
    return {
      name: template.name,
      language: template.language,
      category: 'AUTHENTICATION',
      components,
    };
  }

  const components: Array<Record<string, unknown>> = [];
  if (template.headerText) {
    components.push({
      type: 'HEADER',
      format: 'TEXT',
      text: template.headerText,
    });
  }

  const placeholders = extractPlaceholders(template.bodyText);
  const examples = Array.isArray(template.bodyExamples) ? template.bodyExamples : [];
  components.push({
    type: 'BODY',
    text: template.bodyText,
    ...(placeholders.length > 0 && examples.length >= placeholders.length
      ? { example: { body_text: [examples.slice(0, placeholders.length)] } }
      : {}),
  });

  if (template.footerText) {
    components.push({
      type: 'FOOTER',
      text: template.footerText,
    });
  }

  if (buttons.length > 0) {
    components.push({
      type: 'BUTTONS',
      buttons: buttons.map((b) => {
        if (b.type === 'URL') {
          return {
            type: 'URL',
            text: b.text,
            url: b.url,
            ...(b.example ? { example: [b.example] } : {}),
          };
        }
        return {
          type: 'QUICK_REPLY',
          text: b.text,
        };
      }),
    });
  }

  return {
    name: template.name,
    language: template.language,
    category: template.category,
    components,
  };
}

@Injectable()
export class WhatsAppTemplateService {
  private readonly logger = new Logger('WhatsAppTemplateService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly whatsapp: WhatsAppDeliveryService,
  ) {}

  async list(filter: {
    organizationId?: string;
    category?: string;
    status?: string;
    search?: string;
  }) {
    const where: Prisma.WhatsAppTemplateWhereInput = {};
    if (filter.organizationId) where.organizationId = filter.organizationId;
    if (filter.category) {
      const cat = filter.category.toUpperCase();
      if (!['AUTHENTICATION', 'UTILITY', 'MARKETING'].includes(cat)) {
        throw new BadRequestException('Invalid template category filter');
      }
      where.category = cat as WhatsAppTemplateCategory;
    }
    if (filter.status) {
      const st = filter.status.toUpperCase();
      if (
        !['DRAFT', 'SUBMISSION_BLOCKED', 'PENDING', 'APPROVED', 'REJECTED', 'PAUSED', 'DISABLED'].includes(st)
      ) {
        throw new BadRequestException('Invalid template status filter');
      }
      where.status = st as WhatsAppTemplateStatus;
    }
    if (filter.search?.trim()) {
      const q = filter.search.trim();
      where.OR = [
        { name: { contains: q.toLowerCase() } },
        { bodyText: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [items, cfg, policy] = await Promise.all([
      this.prisma.whatsAppTemplate.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }],
        take: 200,
      }),
      this.whatsapp.getTemplateRuntimeConfig(),
      filter.organizationId
        ? this.prisma.organizationDeliveryPolicy.findUnique({
            where: { organizationId: filter.organizationId },
            select: { whatsappTemplateName: true, whatsappTemplateLanguage: true },
          })
        : Promise.resolve(null),
    ]);

    const metaConfigured = Boolean(cfg.businessAccountId && cfg.accessToken);
    return {
      items,
      metaConfigured,
      defaultAuthTemplateName: policy?.whatsappTemplateName ?? null,
      defaultAuthTemplateLang: policy?.whatsappTemplateLanguage ?? 'en_US',
      liveStatus: metaConfigured
        ? 'CONFIGURED_PENDING_LIVE_TEST'
        : 'BLOCKED_MISSING_CREDENTIALS',
    };
  }

  async create(
    organizationId: string,
    input: WhatsAppTemplateInput,
    actorUserId: string | null,
    actorType: TemplateActorType,
  ) {
    if (!organizationId) throw new BadRequestException('Organization context required');
    const clean = validateWhatsAppTemplateInput(input);
    try {
      const created = await this.prisma.whatsAppTemplate.create({
        data: {
          organizationId,
          name: clean.name,
          language: clean.language,
          category: clean.category,
          status: 'DRAFT',
          headerText: clean.headerText,
          bodyText: clean.bodyText,
          bodyExamples: clean.bodyExamples,
          footerText: clean.footerText,
          codeExpirationMinutes: clean.codeExpirationMinutes,
          addSecurityNote: clean.addSecurityNote,
          buttons: clean.buttons as unknown as Prisma.InputJsonValue,
          createdByUserId: actorUserId,
          updatedByUserId: actorUserId,
        },
      });
      await this.audit.record({
        organizationId,
        userId: actorUserId,
        actorType,
        action: 'whatsapp_template.create',
        entityType: 'WhatsAppTemplate',
        entityId: created.id,
        detail: `name=${created.name} lang=${created.language} category=${created.category}`,
      });
      return created;
    } catch (err) {
      if (err instanceof PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(
          `Template "${clean.name}" (${clean.language}) already exists in this organization.`,
        );
      }
      throw err;
    }
  }

  async updateDraft(
    id: string,
    organizationId: string | undefined,
    input: WhatsAppTemplateInput,
    actorUserId: string | null,
    actorType: TemplateActorType,
  ) {
    const existing = await this.prisma.whatsAppTemplate.findFirst({
      where: organizationId ? { id, organizationId } : { id },
    });
    if (!existing) throw new NotFoundException('WhatsApp template not found');
    if (existing.status === 'PENDING' || existing.status === 'APPROVED') {
      throw new BadRequestException(
        'Submitted or approved Meta templates cannot be edited in place. Create a new template version instead.',
      );
    }
    const clean = validateWhatsAppTemplateInput(input);
    const updated = await this.prisma.whatsAppTemplate.update({
      where: { id: existing.id },
      data: {
        name: clean.name,
        language: clean.language,
        category: clean.category,
        status: 'DRAFT',
        headerText: clean.headerText,
        bodyText: clean.bodyText,
        bodyExamples: clean.bodyExamples,
        footerText: clean.footerText,
        codeExpirationMinutes: clean.codeExpirationMinutes,
        addSecurityNote: clean.addSecurityNote,
        buttons: clean.buttons as unknown as Prisma.InputJsonValue,
        rejectedReason: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedByUserId: actorUserId,
      },
    });
    await this.audit.record({
      organizationId: existing.organizationId,
      userId: actorUserId,
      actorType,
      action: 'whatsapp_template.update',
      entityType: 'WhatsAppTemplate',
      entityId: updated.id,
      detail: `name=${updated.name} lang=${updated.language} category=${updated.category}`,
    });
    return updated;
  }

  async submitToMeta(
    id: string,
    organizationId: string | undefined,
    actorUserId: string | null,
    actorType: TemplateActorType,
  ) {
    const tpl = await this.prisma.whatsAppTemplate.findFirst({
      where: organizationId ? { id, organizationId } : { id },
    });
    if (!tpl) throw new NotFoundException('WhatsApp template not found');
    if (tpl.status === 'APPROVED') {
      return { template: tpl, liveStatus: 'ALREADY_APPROVED', submitted: false };
    }

    const cfg = await this.whatsapp.getTemplateRuntimeConfig();
    if (!cfg.businessAccountId || !cfg.accessToken) {
      const updated = await this.prisma.whatsAppTemplate.update({
        where: { id: tpl.id },
        data: {
          status: 'SUBMISSION_BLOCKED',
          lastErrorCode: 'BLOCKED_MISSING_CREDENTIALS',
          lastErrorMessage:
            'Meta WhatsApp Business Account ID and Access Token are required on the server to submit templates.',
          updatedByUserId: actorUserId,
        },
      });
      await this.audit.record({
        organizationId: tpl.organizationId,
        userId: actorUserId,
        actorType,
        action: 'whatsapp_template.submit_blocked',
        entityType: 'WhatsAppTemplate',
        entityId: tpl.id,
        detail: `name=${tpl.name} reason=BLOCKED_MISSING_CREDENTIALS`,
      });
      return {
        template: updated,
        liveStatus: 'BLOCKED_MISSING_CREDENTIALS',
        submitted: false,
      };
    }

    const payload = buildMetaTemplatePayload(tpl);
    const url = `https://graph.facebook.com/${encodeURIComponent(cfg.graphApiVersion)}/${encodeURIComponent(cfg.businessAccountId)}/message_templates`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cfg.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const json: any = await res.json().catch(() => ({}));
      const now = new Date();

      if (res.ok && json?.id) {
        const mappedStatus = mapMetaTemplateStatus(json.status);
        const updated = await this.prisma.whatsAppTemplate.update({
          where: { id: tpl.id },
          data: {
            metaTemplateId: String(json.id),
            metaCategory: json.category ? String(json.category) : tpl.category,
            status: mappedStatus,
            submittedAt: now,
            lastSyncedAt: now,
            rejectedReason: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedByUserId: actorUserId,
          },
        });
        await this.audit.record({
          organizationId: tpl.organizationId,
          userId: actorUserId,
          actorType,
          action: 'whatsapp_template.submit',
          entityType: 'WhatsAppTemplate',
          entityId: tpl.id,
          detail: `name=${tpl.name} metaId=${updated.metaTemplateId} status=${updated.status}`,
        });
        return {
          template: updated,
          liveStatus: 'SUBMITTED_TO_META',
          submitted: true,
        };
      }

      const errCode = json?.error?.code ? String(json.error.code) : `META_HTTP_${res.status}`;
      const errMsg = String(json?.error?.error_user_msg || json?.error?.message || 'Meta rejected template submission');
      const updated = await this.prisma.whatsAppTemplate.update({
        where: { id: tpl.id },
        data: {
          status: 'REJECTED',
          rejectedReason: errMsg.slice(0, 500),
          lastErrorCode: errCode,
          lastErrorMessage: errMsg.slice(0, 500),
          updatedByUserId: actorUserId,
        },
      });
      await this.audit.record({
        organizationId: tpl.organizationId,
        userId: actorUserId,
        actorType,
        action: 'whatsapp_template.submit_failed',
        entityType: 'WhatsAppTemplate',
        entityId: tpl.id,
        detail: `name=${tpl.name} code=${errCode}`,
      });
      return {
        template: updated,
        liveStatus: 'META_REJECTED',
        submitted: false,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      this.logger.warn(`Meta template submit error for ${tpl.name}: ${msg}`);
      const updated = await this.prisma.whatsAppTemplate.update({
        where: { id: tpl.id },
        data: {
          lastErrorCode: 'META_NETWORK_ERROR',
          lastErrorMessage: msg.slice(0, 500),
          updatedByUserId: actorUserId,
        },
      });
      return {
        template: updated,
        liveStatus: 'META_NETWORK_ERROR',
        submitted: false,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async syncFromMeta(
    organizationId: string | undefined,
    actorUserId: string | null,
    actorType: TemplateActorType,
    skipEmptyAudit = false,
  ) {
    const cfg = await this.whatsapp.getTemplateRuntimeConfig();
    if (!cfg.businessAccountId || !cfg.accessToken) {
      return {
        synced: false,
        updatedCount: 0,
        statusChangedCount: 0,
        liveStatus: 'BLOCKED_MISSING_CREDENTIALS',
        message: 'Meta WhatsApp Business Account ID and Access Token are required to sync approval statuses.',
      };
    }

    const url =
      `https://graph.facebook.com/${encodeURIComponent(cfg.graphApiVersion)}` +
      `/${encodeURIComponent(cfg.businessAccountId)}/message_templates` +
      `?fields=id,name,language,category,status,rejected_reason&limit=100`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { authorization: `Bearer ${cfg.accessToken}` },
        signal: controller.signal,
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(json?.data)) {
        return {
          synced: false,
          updatedCount: 0,
          statusChangedCount: 0,
          liveStatus: 'META_ERROR',
          message: String(json?.error?.message || `Meta returned HTTP ${res.status}`),
        };
      }

      const now = new Date();
      let updatedCount = 0;
      let statusChangedCount = 0;
      const existingRows = await this.prisma.whatsAppTemplate.findMany({
        where: organizationId ? { organizationId } : {},
        select: { name: true, language: true, status: true, rejectedReason: true },
      });
      const existingMap = new Map<string, Array<{ status: string; rejectedReason: string | null }>>();
      for (const row of existingRows) {
        const key = `${row.name}::${row.language}`;
        const list = existingMap.get(key) ?? [];
        list.push({ status: row.status, rejectedReason: row.rejectedReason });
        existingMap.set(key, list);
      }

      for (const remote of json.data) {
        const name = String(remote?.name ?? '').toLowerCase();
        const language = String(remote?.language ?? '');
        if (!name || !language) continue;
        const mapped = mapMetaTemplateStatus(remote.status);
        const rejectedReason = remote.rejected_reason && remote.rejected_reason !== 'NONE'
          ? String(remote.rejected_reason).slice(0, 500)
          : null;
        const matches = existingMap.get(`${name}::${language}`) ?? [];
        if (matches.length === 0) continue;

        statusChangedCount += matches.filter(
          (m) => m.status !== mapped || (m.rejectedReason ?? null) !== rejectedReason,
        ).length;

        const where = organizationId
          ? { organizationId, name, language }
          : { name, language };
        const result = await this.prisma.whatsAppTemplate.updateMany({
          where,
          data: {
            metaTemplateId: remote.id ? String(remote.id) : undefined,
            metaCategory: remote.category ? String(remote.category) : undefined,
            status: mapped,
            rejectedReason,
            lastSyncedAt: now,
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        });
        updatedCount += result.count;
      }

      if (!skipEmptyAudit || statusChangedCount > 0) {
        await this.audit.record({
          organizationId: organizationId ?? null,
          userId: actorUserId,
          actorType,
          action: 'whatsapp_template.sync',
          entityType: 'WhatsAppTemplate',
          detail: `remoteCount=${json.data.length} updatedCount=${updatedCount} statusChangedCount=${statusChangedCount}`,
        });
      }

      return {
        synced: true,
        updatedCount,
        statusChangedCount,
        remoteCount: json.data.length,
        lastSyncedAt: now.toISOString(),
        liveStatus: 'SYNCED',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      return {
        synced: false,
        updatedCount: 0,
        statusChangedCount: 0,
        liveStatus: 'META_NETWORK_ERROR',
        message: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async setDefaultAuthTemplate(id: string, actorUserId: string) {
    const tpl = await this.prisma.whatsAppTemplate.findUnique({ where: { id } });
    if (!tpl) throw new NotFoundException('WhatsApp template not found');
    if (tpl.category !== 'AUTHENTICATION') {
      throw new BadRequestException('Only AUTHENTICATION templates can be set as the default OTP template.');
    }

    await this.prisma.organizationDeliveryPolicy.upsert({
      where: { organizationId: tpl.organizationId },
      create: {
        organizationId: tpl.organizationId,
        whatsappTemplateName: tpl.name,
        whatsappTemplateLanguage: tpl.language,
      },
      update: {
        whatsappTemplateName: tpl.name,
        whatsappTemplateLanguage: tpl.language,
      },
    });

    await this.audit.record({
      organizationId: tpl.organizationId,
      userId: actorUserId,
      actorType: 'SUPER_ADMIN',
      action: 'admin.whatsapp_template.set_default_auth',
      entityType: 'OrganizationDeliveryPolicy',
      entityId: tpl.organizationId,
      detail: `name=${tpl.name} lang=${tpl.language} status=${tpl.status}`,
    });

    return {
      defaultAuthTemplateName: tpl.name,
      defaultAuthTemplateLang: tpl.language,
      approved: tpl.status === 'APPROVED',
      status: tpl.status,
    };
  }

  async remove(
    id: string,
    organizationId: string | undefined,
    actorUserId: string | null,
    actorType: TemplateActorType,
  ) {
    const tpl = await this.prisma.whatsAppTemplate.findFirst({
      where: organizationId ? { id, organizationId } : { id },
    });
    if (!tpl) throw new NotFoundException('WhatsApp template not found');
    await this.prisma.whatsAppTemplate.delete({ where: { id: tpl.id } });
    await this.audit.record({
      organizationId: tpl.organizationId,
      userId: actorUserId,
      actorType,
      action: 'whatsapp_template.delete',
      entityType: 'WhatsAppTemplate',
      entityId: tpl.id,
      detail: `name=${tpl.name} lang=${tpl.language} metaId=${tpl.metaTemplateId ?? 'none'}`,
    });
    return {
      deleted: true,
      note: tpl.metaTemplateId
        ? 'Removed locally. Delete the corresponding template inside Meta Business Manager if no longer needed.'
        : 'Draft removed.',
    };
  }
}
