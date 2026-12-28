import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault, hmacSha256Hex, isValidHttpsUrl, randomHex } from '../common/security';
import { QueuesService } from '../queues/queues.service';
import { AuditService } from '../audit/audit.service';
import { assertPublicWebhookUrl, requestPublicWebhook } from '../common/webhook-security';

export const WEBHOOK_EVENTS = [
  'message.accepted',
  'message.assigned',
  'message.sending',
  'message.sent',
  'message.delivered',
  'message.unknown',
  'message.failed',
  'message.received',
  'device.online',
  'device.offline',
  'campaign.completed',
  'otp.verified',
] as const;

export interface WebhookRetryPolicy {
  maxAttempts: number;
  baseBackoffMs: number;
  backoffMultiplier: number;
  maxBackoffMs: number;
  timeoutMs: number;
}

export interface WebhookRetryPolicyResponse extends WebhookRetryPolicy {
  schedulePreviewMs: number[];
  updatedAt: string | null;
  isDefault: boolean;
}

export interface UpdateWebhookRetryPolicyInput {
  maxAttempts?: number;
  baseBackoffMs?: number;
  backoffMultiplier?: number;
  maxBackoffMs?: number;
  timeoutMs?: number;
}

export const WEBHOOK_RETRY_LIMITS = {
  maxAttempts: { min: 1, max: 10 },
  baseBackoffMs: { min: 500, max: 60_000 },
  backoffMultiplier: { min: 1.0, max: 5.0 },
  maxBackoffMs: { min: 500, max: 300_000 },
  timeoutMs: { min: 1_000, max: 30_000 },
} as const;

export const DEFAULT_WEBHOOK_RETRY_POLICY: WebhookRetryPolicy = {
  maxAttempts: 3,
  baseBackoffMs: 2_000,
  backoffMultiplier: 2.0,
  maxBackoffMs: 60_000,
  timeoutMs: 10_000,
};

export function computeWebhookBackoffDelayMs(
  attempt: number,
  policy: WebhookRetryPolicy,
): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  const raw = Math.round(policy.baseBackoffMs * Math.pow(policy.backoffMultiplier, safeAttempt - 1));
  if (!Number.isFinite(raw)) return policy.maxBackoffMs;
  return Math.min(policy.maxBackoffMs, Math.max(policy.baseBackoffMs, raw));
}

export function buildBackoffSchedulePreview(policy: WebhookRetryPolicy): number[] {
  const retries = Math.max(0, policy.maxAttempts - 1);
  const delays: number[] = [];
  for (let attempt = 1; attempt <= retries; attempt++) {
    delays.push(computeWebhookBackoffDelayMs(attempt, policy));
  }
  return delays;
}

function assertIntegerInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new BadRequestException(`${name} must be an integer between ${min} and ${max}`);
  }
  if (value < min || value > max) {
    throw new BadRequestException(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function assertFloatInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new BadRequestException(`${name} must be a number between ${min} and ${max}`);
  }
  if (value < min || value > max) {
    throw new BadRequestException(`${name} must be between ${min} and ${max}`);
  }
  return Math.round(value * 100) / 100;
}

export function validateWebhookRetryPolicyInput(
  input: UpdateWebhookRetryPolicyInput | null | undefined,
  current: WebhookRetryPolicy,
): WebhookRetryPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Webhook settings payload must be an object');
  }
  const next: WebhookRetryPolicy = {
    maxAttempts:
      input.maxAttempts !== undefined
        ? assertIntegerInRange(
            'maxAttempts',
            input.maxAttempts,
            WEBHOOK_RETRY_LIMITS.maxAttempts.min,
            WEBHOOK_RETRY_LIMITS.maxAttempts.max,
          )
        : current.maxAttempts,
    baseBackoffMs:
      input.baseBackoffMs !== undefined
        ? assertIntegerInRange(
            'baseBackoffMs',
            input.baseBackoffMs,
            WEBHOOK_RETRY_LIMITS.baseBackoffMs.min,
            WEBHOOK_RETRY_LIMITS.baseBackoffMs.max,
          )
        : current.baseBackoffMs,
    backoffMultiplier:
      input.backoffMultiplier !== undefined
        ? assertFloatInRange(
            'backoffMultiplier',
            input.backoffMultiplier,
            WEBHOOK_RETRY_LIMITS.backoffMultiplier.min,
            WEBHOOK_RETRY_LIMITS.backoffMultiplier.max,
          )
        : current.backoffMultiplier,
    maxBackoffMs:
      input.maxBackoffMs !== undefined
        ? assertIntegerInRange(
            'maxBackoffMs',
            input.maxBackoffMs,
            WEBHOOK_RETRY_LIMITS.maxBackoffMs.min,
            WEBHOOK_RETRY_LIMITS.maxBackoffMs.max,
          )
        : current.maxBackoffMs,
    timeoutMs:
      input.timeoutMs !== undefined
        ? assertIntegerInRange(
            'timeoutMs',
            input.timeoutMs,
            WEBHOOK_RETRY_LIMITS.timeoutMs.min,
            WEBHOOK_RETRY_LIMITS.timeoutMs.max,
          )
        : current.timeoutMs,
  };
  if (next.maxBackoffMs < next.baseBackoffMs) {
    throw new BadRequestException('maxBackoffMs must be greater than or equal to baseBackoffMs');
  }
  return next;
}

@Injectable()
export class WebhooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
    private readonly queues: QueuesService,
    private readonly audit: AuditService,
  ) {}

  private validateEvents(events: string[]): string[] {
    const clean = [...new Set((events ?? []).map((e) => String(e).trim()).filter(Boolean))];
    if (!clean.length) throw new BadRequestException('At least one event is required');
    const invalid = clean.filter(
      (e) => e !== '*' && !(WEBHOOK_EVENTS as readonly string[]).includes(e),
    );
    if (invalid.length) throw new BadRequestException(`Unknown event(s): ${invalid.join(', ')}`);
    return clean;
  }

  async create(
    organizationId: string,
    actorUserId: string | null,
    input: { name: string; url: string; events: string[] },
  ) {
    const name = (input.name ?? '').trim();
    const url = (input.url ?? '').trim();
    if (!name) throw new BadRequestException('Webhook name is required');
    if (!isValidHttpsUrl(url)) {
      throw new BadRequestException('Webhook URL must be a valid HTTPS URL without embedded credentials');
    }
    try {
      await assertPublicWebhookUrl(url);
    } catch {
      throw new BadRequestException('Webhook hostname must resolve only to public IP addresses');
    }
    const events = this.validateEvents(input.events);
    const secret = randomHex(32);
    const row = await this.prisma.webhook.create({
      data: { organizationId, name, url, secretEnc: this.vault.encrypt(secret), events },
    });
    await this.audit.record({
      organizationId, userId: actorUserId, actorType: 'USER',
      action: 'webhook.create', entityType: 'Webhook', entityId: row.id,
      detail: `url=${url} events=${events.join(',')}`,
    });
    // Signing secret returned exactly once.
    return { ...row, secret };
  }

  list(organizationId: string) {
    return this.prisma.webhook.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, name: true, url: true, events: true, isActive: true,
        createdAt: true, updatedAt: true,
        _count: { select: { deliveries: true } },
      },
    });
  }

  async getOne(organizationId: string, id: string) {
    const row = await this.prisma.webhook.findFirst({ where: { id, organizationId } });
    if (!row) throw new NotFoundException('Webhook not found');
    const { secretEnc: _s, ...safe } = row;
    return safe;
  }

  async update(
    organizationId: string,
    actorUserId: string | null,
    id: string,
    input: { name?: string; url?: string; events?: string[]; isActive?: boolean },
  ) {
    const existing = await this.prisma.webhook.findFirst({ where: { id, organizationId } });
    if (!existing) throw new NotFoundException('Webhook not found');
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.url !== undefined) {
      if (!isValidHttpsUrl(input.url)) {
        throw new BadRequestException('Webhook URL must be a valid HTTPS URL without embedded credentials');
      }
      try {
        await assertPublicWebhookUrl(input.url);
      } catch {
        throw new BadRequestException('Webhook hostname must resolve only to public IP addresses');
      }
      data.url = input.url.trim();
    }
    if (input.events !== undefined) data.events = this.validateEvents(input.events);
    if (input.isActive !== undefined) data.isActive = input.isActive;
    const updated = await this.prisma.webhook.update({ where: { id }, data });
    await this.audit.record({
      organizationId, userId: actorUserId, actorType: 'USER',
      action: 'webhook.update', entityType: 'Webhook', entityId: id,
    });
    const { secretEnc: _s, ...safe } = updated;
    return safe;
  }

  async remove(organizationId: string, actorUserId: string | null, id: string) {
    const existing = await this.prisma.webhook.findFirst({ where: { id, organizationId } });
    if (!existing) throw new NotFoundException('Webhook not found');
    await this.prisma.webhook.delete({ where: { id } });
    await this.audit.record({
      organizationId, userId: actorUserId, actorType: 'USER',
      action: 'webhook.delete', entityType: 'Webhook', entityId: id,
    });
    return { ok: true };
  }

  listDeliveries(organizationId: string, webhookId: string) {
    return this.prisma.webhookDelivery.findMany({
      where: { webhookId, webhook: { organizationId } },
      orderBy: { attemptedAt: 'desc' },
      take: 100,
    });
  }

  private async loadPolicy(
    organizationId: string,
  ): Promise<{ policy: WebhookRetryPolicy; updatedAt: Date | null; isDefault: boolean }> {
    const row = await this.prisma.organizationWebhookPolicy.findUnique({
      where: { organizationId },
    });
    if (!row) {
      return {
        policy: { ...DEFAULT_WEBHOOK_RETRY_POLICY },
        updatedAt: null,
        isDefault: true,
      };
    }
    return {
      policy: {
        maxAttempts: row.maxAttempts,
        baseBackoffMs: row.baseBackoffMs,
        backoffMultiplier: row.backoffMultiplier,
        maxBackoffMs: row.maxBackoffMs,
        timeoutMs: row.timeoutMs,
      },
      updatedAt: row.updatedAt,
      isDefault: false,
    };
  }

  async getSettings(organizationId: string): Promise<WebhookRetryPolicyResponse> {
    const { policy, updatedAt, isDefault } = await this.loadPolicy(organizationId);
    return {
      ...policy,
      schedulePreviewMs: buildBackoffSchedulePreview(policy),
      updatedAt: updatedAt ? updatedAt.toISOString() : null,
      isDefault,
    };
  }

  async updateSettings(
    organizationId: string,
    actorUserId: string | null,
    input: UpdateWebhookRetryPolicyInput,
  ): Promise<WebhookRetryPolicyResponse> {
    const { policy: current } = await this.loadPolicy(organizationId);
    const next = validateWebhookRetryPolicyInput(input, current);
    const saved = await this.prisma.organizationWebhookPolicy.upsert({
      where: { organizationId },
      create: { organizationId, ...next },
      update: { ...next },
    });
    await this.audit.record({
      organizationId,
      userId: actorUserId,
      actorType: 'USER',
      action: 'webhook.settings.update',
      entityType: 'OrganizationWebhookPolicy',
      entityId: organizationId,
      detail: `maxAttempts=${saved.maxAttempts} baseBackoffMs=${saved.baseBackoffMs} backoffMultiplier=${saved.backoffMultiplier} maxBackoffMs=${saved.maxBackoffMs} timeoutMs=${saved.timeoutMs}`,
    });
    const savedPolicy: WebhookRetryPolicy = {
      maxAttempts: saved.maxAttempts,
      baseBackoffMs: saved.baseBackoffMs,
      backoffMultiplier: saved.backoffMultiplier,
      maxBackoffMs: saved.maxBackoffMs,
      timeoutMs: saved.timeoutMs,
    };
    return {
      ...savedPolicy,
      schedulePreviewMs: buildBackoffSchedulePreview(savedPolicy),
      updatedAt: saved.updatedAt.toISOString(),
      isDefault: false,
    };
  }

  /** Fan out an event to subscribed webhooks (delivery runs in the worker). */
  async emit(organizationId: string, eventType: string, payload: Record<string, unknown>) {
    const hooks = await this.prisma.webhook.findMany({
      where: { organizationId, isActive: true },
    });
    const payloadJson = JSON.stringify({ event: eventType, timestamp: new Date().toISOString(), data: payload });
    for (const hook of hooks) {
      if (!hook.events.includes('*') && !hook.events.includes(eventType)) continue;
      await this.queues.enqueueWebhook(hook.id, eventType, payloadJson, 1);
    }
  }

  /** Deliver one attempt (called by the worker). Retries transport/5xx via
   *  delayed re-enqueue using the organization's exponential backoff policy;
   *  every attempt records a row. */
  async deliverAttempt(
    webhookId: string,
    eventType: string,
    payload: string,
    attempt: number,
  ): Promise<{ success: boolean; httpStatus: number | null }> {
    const hook = await this.prisma.webhook.findUnique({ where: { id: webhookId } });
    if (!hook || !hook.isActive) return { success: false, httpStatus: null };
    const { policy } = await this.loadPolicy(hook.organizationId);
    const secret = hook.secretEnc ? safeDecrypt(this.vault, hook.secretEnc) : '';
    const timestamp = Math.floor(Date.now() / 1000).toString();
    // Version 2 binds the replay-protection timestamp to the exact body.
    const signature = secret ? hmacSha256Hex(secret, `${timestamp}.${payload}`) : '';
    let httpStatus: number | null = null;
    let success = false;
    let note: string | undefined;
    try {
      await assertPublicWebhookUrl(hook.url);
      const res = await requestPublicWebhook(hook.url, {
        body: payload,
        timeoutMs: policy.timeoutMs,
        headers: {
          'content-type': 'application/json',
          'x-alo-event': eventType,
          'x-alo-signature': `sha256=${signature}`,
          'x-alo-signature-version': '2',
          'x-alo-timestamp': timestamp,
          'x-alo-attempt': String(attempt),
        },
      });
      httpStatus = res.status;
      success = res.status >= 200 && res.status < 300;
      note = `HTTP ${res.status}`;
    } catch (err) {
      note = `Transport failure: ${err instanceof Error ? err.message : 'unknown'}`;
    }
    await this.prisma.webhookDelivery.create({
      data: { webhookId, eventType, payload, httpStatus, success, attempt, responseNote: note },
    });
    const retryable = httpStatus === null || (httpStatus !== null && httpStatus >= 500);
    if (!success && retryable && attempt < policy.maxAttempts) {
      const delayMs = computeWebhookBackoffDelayMs(attempt, policy);
      await this.queues.enqueueWebhook(webhookId, eventType, payload, attempt + 1, delayMs);
    }
    return { success, httpStatus };
  }
}

function safeDecrypt(vault: EncryptionVault, enc: string): string {
  try {
    return vault.decrypt(enc);
  } catch {
    return '';
  }
}
