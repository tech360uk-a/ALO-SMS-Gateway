import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { EmailService } from '../email/email.service';
import { WhatsAppDeliveryService } from '../delivery/whatsapp-delivery.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { maskEmail, maskPhone, normalizePhone } from '../common/security';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,128}$/;
const TEMPLATE_LANG_RE = /^[a-z]{2}(_[A-Z]{2})?$/;

export const ALERT_PREFERENCE_LIMITS = {
  lowBatteryThreshold: { min: 5, max: 50 },
  cooldownMinutes: { min: 15, max: 1440 },
  maxRecipients: 10,
  recoveryHysteresisPercent: 5,
} as const;

export interface BatteryAlertPreferences {
  lowBatteryThreshold: number;
  lowBatteryAlertsEnabled: boolean;
  alertViaEmail: boolean;
  alertViaWhatsapp: boolean;
  alertEmails: string[];
  alertWhatsappNumbers: string[];
  cooldownMinutes: number;
  whatsappTemplateName: string | null;
  whatsappTemplateLanguage: string;
}

export interface BatteryAlertPreferencesResponse extends BatteryAlertPreferences {
  adminMemberEmails: string[];
  whatsappConfigured: boolean;
  updatedAt: string | null;
  isDefault: boolean;
}

export interface UpdateBatteryAlertPreferencesInput {
  lowBatteryThreshold?: number;
  lowBatteryAlertsEnabled?: boolean;
  alertViaEmail?: boolean;
  alertViaWhatsapp?: boolean;
  alertEmails?: string[];
  alertWhatsappNumbers?: string[];
  cooldownMinutes?: number;
  whatsappTemplateName?: string | null;
  whatsappTemplateLanguage?: string;
}

export const DEFAULT_ALERT_PREFERENCES: BatteryAlertPreferences = {
  lowBatteryThreshold: 20,
  lowBatteryAlertsEnabled: false,
  alertViaEmail: true,
  alertViaWhatsapp: false,
  alertEmails: [],
  alertWhatsappNumbers: [],
  cooldownMinutes: 60,
  whatsappTemplateName: null,
  whatsappTemplateLanguage: 'en_US',
};

export function shouldTriggerLowBatteryAlert(input: {
  batteryPercent: number | null | undefined;
  isCharging: boolean | null | undefined;
  threshold: number;
  lastAlertAt: Date | null | undefined;
  cooldownMinutes: number;
  now?: Date;
}): boolean {
  const { batteryPercent, isCharging, threshold, lastAlertAt, cooldownMinutes } = input;
  if (typeof batteryPercent !== 'number' || !Number.isFinite(batteryPercent)) return false;
  if (batteryPercent < 0 || batteryPercent > 100) return false;
  if (isCharging === true) return false;
  if (batteryPercent >= threshold) return false;
  if (!lastAlertAt) return true;
  const nowMs = (input.now ?? new Date()).getTime();
  return nowMs - lastAlertAt.getTime() >= cooldownMinutes * 60_000;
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

function normalizeEmailList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new BadRequestException('alertEmails must be an array of email addresses');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const clean = String(entry ?? '').trim().toLowerCase();
    if (!clean) continue;
    if (!EMAIL_RE.test(clean)) {
      throw new BadRequestException(`Invalid alert email address: ${clean}`);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  if (out.length > ALERT_PREFERENCE_LIMITS.maxRecipients) {
    throw new BadRequestException(`At most ${ALERT_PREFERENCE_LIMITS.maxRecipients} alert email addresses are allowed`);
  }
  return out;
}

function normalizeWhatsappList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new BadRequestException('alertWhatsappNumbers must be an array of phone numbers');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const rawStr = String(entry ?? '').trim();
    if (!rawStr) continue;
    const normalized = normalizePhone(rawStr);
    if (!normalized) {
      throw new BadRequestException(`Invalid WhatsApp phone number (use E.164 format, e.g. +8801711000101): ${rawStr}`);
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  if (out.length > ALERT_PREFERENCE_LIMITS.maxRecipients) {
    throw new BadRequestException(`At most ${ALERT_PREFERENCE_LIMITS.maxRecipients} WhatsApp alert numbers are allowed`);
  }
  return out;
}

export function validateAlertPreferencesInput(
  input: UpdateBatteryAlertPreferencesInput | null | undefined,
  current: BatteryAlertPreferences,
): BatteryAlertPreferences {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Notification preferences payload must be an object');
  }

  let templateName = current.whatsappTemplateName;
  if (input.whatsappTemplateName !== undefined) {
    const clean = String(input.whatsappTemplateName ?? '').trim();
    if (!clean) {
      templateName = null;
    } else if (!TEMPLATE_NAME_RE.test(clean)) {
      throw new BadRequestException(
        'whatsappTemplateName must use lowercase letters, digits, or underscores only (1–128 chars)',
      );
    } else {
      templateName = clean;
    }
  }

  let templateLang = current.whatsappTemplateLanguage;
  if (input.whatsappTemplateLanguage !== undefined) {
    const clean = String(input.whatsappTemplateLanguage ?? '').trim();
    if (!TEMPLATE_LANG_RE.test(clean)) {
      throw new BadRequestException('whatsappTemplateLanguage must match e.g. en or en_US');
    }
    templateLang = clean;
  }

  const next: BatteryAlertPreferences = {
    lowBatteryThreshold:
      input.lowBatteryThreshold !== undefined
        ? assertIntegerInRange(
            'lowBatteryThreshold',
            input.lowBatteryThreshold,
            ALERT_PREFERENCE_LIMITS.lowBatteryThreshold.min,
            ALERT_PREFERENCE_LIMITS.lowBatteryThreshold.max,
          )
        : current.lowBatteryThreshold,
    lowBatteryAlertsEnabled:
      input.lowBatteryAlertsEnabled !== undefined
        ? Boolean(input.lowBatteryAlertsEnabled)
        : current.lowBatteryAlertsEnabled,
    alertViaEmail:
      input.alertViaEmail !== undefined ? Boolean(input.alertViaEmail) : current.alertViaEmail,
    alertViaWhatsapp:
      input.alertViaWhatsapp !== undefined
        ? Boolean(input.alertViaWhatsapp)
        : current.alertViaWhatsapp,
    alertEmails:
      input.alertEmails !== undefined ? normalizeEmailList(input.alertEmails) : current.alertEmails,
    alertWhatsappNumbers:
      input.alertWhatsappNumbers !== undefined
        ? normalizeWhatsappList(input.alertWhatsappNumbers)
        : current.alertWhatsappNumbers,
    cooldownMinutes:
      input.cooldownMinutes !== undefined
        ? assertIntegerInRange(
            'cooldownMinutes',
            input.cooldownMinutes,
            ALERT_PREFERENCE_LIMITS.cooldownMinutes.min,
            ALERT_PREFERENCE_LIMITS.cooldownMinutes.max,
          )
        : current.cooldownMinutes,
    whatsappTemplateName: templateName,
    whatsappTemplateLanguage: templateLang,
  };

  if (next.lowBatteryAlertsEnabled && !next.alertViaEmail && !next.alertViaWhatsapp) {
    throw new BadRequestException('Select at least one alert channel (Email or WhatsApp) when alerts are enabled');
  }
  if (next.lowBatteryAlertsEnabled && next.alertViaWhatsapp && next.alertWhatsappNumbers.length === 0) {
    throw new BadRequestException('Add at least one WhatsApp recipient number when WhatsApp alerts are enabled');
  }

  return next;
}

@Injectable()
export class BatteryAlertService {
  private readonly logger = new Logger(BatteryAlertService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly webhooks: WebhooksService,
    private readonly audit: AuditService,
  ) {}

  private async getAdminMemberEmails(organizationId: string): Promise<string[]> {
    const members = await this.prisma.membership.findMany({
      where: {
        organizationId,
        role: { in: ['OWNER', 'ADMIN'] },
      },
      include: { user: { select: { email: true } } },
    });
    return [...new Set(members.map((m) => m.user?.email?.trim().toLowerCase()).filter(Boolean) as string[])];
  }

  private async loadPreferences(
    organizationId: string,
  ): Promise<{ prefs: BatteryAlertPreferences; updatedAt: Date | null; isDefault: boolean }> {
    const [org, row] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { lowBatteryThreshold: true },
      }),
      this.prisma.organizationAlertPreference.findUnique({
        where: { organizationId },
      }),
    ]);
    const threshold =
      typeof org?.lowBatteryThreshold === 'number'
        ? org.lowBatteryThreshold
        : DEFAULT_ALERT_PREFERENCES.lowBatteryThreshold;

    if (!row) {
      return {
        prefs: { ...DEFAULT_ALERT_PREFERENCES, lowBatteryThreshold: threshold },
        updatedAt: null,
        isDefault: true,
      };
    }

    return {
      prefs: {
        lowBatteryThreshold: threshold,
        lowBatteryAlertsEnabled: row.lowBatteryAlertsEnabled,
        alertViaEmail: row.alertViaEmail,
        alertViaWhatsapp: row.alertViaWhatsapp,
        alertEmails: row.alertEmails,
        alertWhatsappNumbers: row.alertWhatsappNumbers,
        cooldownMinutes: row.cooldownMinutes,
        whatsappTemplateName: row.whatsappTemplateName,
        whatsappTemplateLanguage: row.whatsappTemplateLanguage,
      },
      updatedAt: row.updatedAt,
      isDefault: false,
    };
  }

  async getPreferences(organizationId: string): Promise<BatteryAlertPreferencesResponse> {
    const [{ prefs, updatedAt, isDefault }, adminMemberEmails, whatsappConfigured] = await Promise.all([
      this.loadPreferences(organizationId),
      this.getAdminMemberEmails(organizationId),
      this.whatsapp.isConfigured().catch(() => false),
    ]);
    return {
      ...prefs,
      adminMemberEmails,
      whatsappConfigured,
      updatedAt: updatedAt ? updatedAt.toISOString() : null,
      isDefault,
    };
  }

  async updatePreferences(
    organizationId: string,
    actorUserId: string | null,
    input: UpdateBatteryAlertPreferencesInput,
  ): Promise<BatteryAlertPreferencesResponse> {
    const { prefs: current } = await this.loadPreferences(organizationId);
    const next = validateAlertPreferencesInput(input, current);

    const [, saved] = await Promise.all([
      this.prisma.organization.update({
        where: { id: organizationId },
        data: { lowBatteryThreshold: next.lowBatteryThreshold },
      }),
      this.prisma.organizationAlertPreference.upsert({
        where: { organizationId },
        create: {
          organizationId,
          lowBatteryAlertsEnabled: next.lowBatteryAlertsEnabled,
          alertViaEmail: next.alertViaEmail,
          alertViaWhatsapp: next.alertViaWhatsapp,
          alertEmails: next.alertEmails,
          alertWhatsappNumbers: next.alertWhatsappNumbers,
          cooldownMinutes: next.cooldownMinutes,
          whatsappTemplateName: next.whatsappTemplateName,
          whatsappTemplateLanguage: next.whatsappTemplateLanguage,
        },
        update: {
          lowBatteryAlertsEnabled: next.lowBatteryAlertsEnabled,
          alertViaEmail: next.alertViaEmail,
          alertViaWhatsapp: next.alertViaWhatsapp,
          alertEmails: next.alertEmails,
          alertWhatsappNumbers: next.alertWhatsappNumbers,
          cooldownMinutes: next.cooldownMinutes,
          whatsappTemplateName: next.whatsappTemplateName,
          whatsappTemplateLanguage: next.whatsappTemplateLanguage,
        },
      }),
    ]);

    await this.audit.record({
      organizationId,
      userId: actorUserId,
      actorType: 'USER',
      action: 'organization.alert_preferences.update',
      entityType: 'OrganizationAlertPreference',
      entityId: organizationId,
      detail: `enabled=${saved.lowBatteryAlertsEnabled} threshold=${next.lowBatteryThreshold} email=${saved.alertViaEmail} (${saved.alertEmails.length} custom) whatsapp=${saved.alertViaWhatsapp} (${saved.alertWhatsappNumbers.length} nums) cooldown=${saved.cooldownMinutes}m`,
    });

    const [adminMemberEmails, whatsappConfigured] = await Promise.all([
      this.getAdminMemberEmails(organizationId),
      this.whatsapp.isConfigured().catch(() => false),
    ]);

    return {
      lowBatteryThreshold: next.lowBatteryThreshold,
      lowBatteryAlertsEnabled: saved.lowBatteryAlertsEnabled,
      alertViaEmail: saved.alertViaEmail,
      alertViaWhatsapp: saved.alertViaWhatsapp,
      alertEmails: saved.alertEmails,
      alertWhatsappNumbers: saved.alertWhatsappNumbers,
      cooldownMinutes: saved.cooldownMinutes,
      whatsappTemplateName: saved.whatsappTemplateName,
      whatsappTemplateLanguage: saved.whatsappTemplateLanguage,
      adminMemberEmails,
      whatsappConfigured,
      updatedAt: saved.updatedAt.toISOString(),
      isDefault: false,
    };
  }

  /** Called on each authenticated device heartbeat. Fail-soft so telemetry always succeeds. */
  async evaluateHeartbeatAlert(
    deviceId: string,
    organizationId: string,
    batteryPercent: number | null | undefined,
    isCharging: boolean | null | undefined,
    now: Date = new Date(),
  ): Promise<{ triggered: boolean; emailQueued: number; whatsappAccepted: number }> {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, organizationId },
      select: {
        id: true,
        name: true,
        lastLowBatteryAlertAt: true,
        organization: {
          select: {
            name: true,
            lowBatteryThreshold: true,
            alertPreference: true,
          },
        },
      },
    });
    if (!device) return { triggered: false, emailQueued: 0, whatsappAccepted: 0 };

    const threshold =
      typeof device.organization.lowBatteryThreshold === 'number'
        ? device.organization.lowBatteryThreshold
        : DEFAULT_ALERT_PREFERENCES.lowBatteryThreshold;

    // Clear cooldown once device starts charging or recovers well above threshold (hysteresis).
    if (
      device.lastLowBatteryAlertAt &&
      (isCharging === true ||
        (typeof batteryPercent === 'number' &&
          batteryPercent >= threshold + ALERT_PREFERENCE_LIMITS.recoveryHysteresisPercent))
    ) {
      await this.prisma.device.updateMany({
        where: { id: device.id, organizationId },
        data: { lastLowBatteryAlertAt: null },
      });
      return { triggered: false, emailQueued: 0, whatsappAccepted: 0 };
    }

    const pref = device.organization.alertPreference;
    if (!pref?.lowBatteryAlertsEnabled) {
      return { triggered: false, emailQueued: 0, whatsappAccepted: 0 };
    }
    if (!pref.alertViaEmail && !pref.alertViaWhatsapp) {
      return { triggered: false, emailQueued: 0, whatsappAccepted: 0 };
    }

    const shouldAlert = shouldTriggerLowBatteryAlert({
      batteryPercent,
      isCharging,
      threshold,
      lastAlertAt: device.lastLowBatteryAlertAt,
      cooldownMinutes: pref.cooldownMinutes,
      now,
    });
    if (!shouldAlert) return { triggered: false, emailQueued: 0, whatsappAccepted: 0 };

    // Atomic cooldown claim prevents duplicate alerts from concurrent heartbeats.
    const cutoff = new Date(now.getTime() - pref.cooldownMinutes * 60_000);
    const claim = await this.prisma.device.updateMany({
      where: {
        id: device.id,
        organizationId,
        OR: [
          { lastLowBatteryAlertAt: null },
          { lastLowBatteryAlertAt: { lte: cutoff } },
        ],
      },
      data: { lastLowBatteryAlertAt: now },
    });
    if (claim.count !== 1) return { triggered: false, emailQueued: 0, whatsappAccepted: 0 };

    const level = Math.round(batteryPercent!);
    const orgName = device.organization.name;
    const title = `Low battery alert: ${device.name} (${level}%)`;
    const body =
      `Gateway device "${device.name}" in ${orgName} reported ${level}% battery ` +
      `(threshold: ${threshold}%, not charging). Please connect a charger to avoid SMS downtime.`;

    await this.prisma.notification.create({
      data: { organizationId, title, body },
    });

    let emailQueued = 0;
    if (pref.alertViaEmail) {
      const recipients =
        pref.alertEmails.length > 0
          ? pref.alertEmails
          : await this.getAdminMemberEmails(organizationId);
      const results = await Promise.allSettled(
        recipients.map((to) =>
          this.email.queue({
            organizationId,
            to,
            subject: `[ALO Gateway] ${title}`,
            text: body,
            actorUserId: null,
          }),
        ),
      );
      emailQueued = results.filter((r) => r.status === 'fulfilled').length;
      const failedCount = results.length - emailQueued;
      if (failedCount > 0) {
        this.logger.warn(`Low-battery email alert failed to queue for ${failedCount}/${results.length} recipients`);
      }
    }

    let whatsappAccepted = 0;
    const whatsappSkipped: string[] = [];
    if (pref.alertViaWhatsapp && pref.alertWhatsappNumbers.length > 0) {
      for (const number of pref.alertWhatsappNumbers) {
        try {
          const channel = await this.prisma.recipientChannel.findUnique({
            where: { organizationId_phone: { organizationId, phone: number } },
            select: { whatsappServiceWindowUntil: true },
          });
          const res = await this.whatsapp.send({
            to: number,
            body,
            templateName: pref.whatsappTemplateName,
            templateLanguage: pref.whatsappTemplateLanguage,
            templateComponents: pref.whatsappTemplateName
              ? [
                  {
                    type: 'body',
                    parameters: [
                      { type: 'text', text: device.name },
                      { type: 'text', text: `${level}%` },
                      { type: 'text', text: `${threshold}%` },
                    ],
                  },
                ]
              : undefined,
            serviceWindowUntil: channel?.whatsappServiceWindowUntil ?? null,
            requireTemplate: Boolean(pref.whatsappTemplateName),
          });
          if (res.status === 'ACCEPTED') {
            whatsappAccepted++;
          } else {
            whatsappSkipped.push(`${maskPhone(number)}:${res.reason}`);
          }
        } catch (err) {
          whatsappSkipped.push(`${maskPhone(number)}:${err instanceof Error ? err.message : 'ERROR'}`);
        }
      }
    }

    let webhookQueued = 0;
    try {
      const hooks = await this.prisma.webhook.findMany({
        where: { organizationId, isActive: true },
        select: { events: true },
      });
      webhookQueued = hooks.filter(
        (hook) => Array.isArray(hook.events) && (hook.events.includes('*') || hook.events.includes('device.battery_low')),
      ).length;
      if (webhookQueued > 0) {
        await this.webhooks.emit(organizationId, 'device.battery_low', {
          test: false,
          deviceId: device.id,
          deviceName: device.name,
          organizationName: orgName,
          batteryPercent: level,
          isCharging: isCharging === true,
          threshold,
          belowThreshold: true,
          dispatchedAt: now.toISOString(),
        });
      }
    } catch (err) {
      this.logger.warn(`Low-battery webhook emit failed for ${device.id}: ${err instanceof Error ? err.message : 'ERROR'}`);
      webhookQueued = 0;
    }

    const emailNote = pref.alertViaEmail
      ? `emailQueued=${emailQueued}`
      : 'email=off';
    const waNote = pref.alertViaWhatsapp
      ? `whatsappAccepted=${whatsappAccepted}/${pref.alertWhatsappNumbers.length}${whatsappSkipped.length ? ` skipped=${whatsappSkipped.join(',')}` : ''}`
      : 'whatsapp=off';
    const whNote = `webhookQueued=${webhookQueued}`;

    await this.audit.record({
      organizationId,
      actorType: 'DEVICE',
      action: 'device.battery.alert_sent',
      entityType: 'Device',
      entityId: device.id,
      detail: `battery=${level}% threshold=${threshold}% ${emailNote} ${waNote} ${whNote} customEmails=${pref.alertEmails.map(maskEmail).join(',') || 'admins'}`,
    });

    return { triggered: true, emailQueued, whatsappAccepted };
  }

  /**
   * Administrative manual test dispatch for low-battery webhook notifications.
   * Queues a real HMAC-signed `device.battery_low` event through WebhooksService
   * so admins can verify endpoint delivery, signatures, and retry handling.
   */
  async testBatteryWebhookDispatch(
    organizationId: string,
    deviceId: string,
    actorUserId: string | null,
    now: Date = new Date(),
  ): Promise<{
    ok: boolean;
    eventType: 'device.battery_low';
    deviceId: string;
    deviceName: string;
    queuedCount: number;
    message: string;
  }> {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, organizationId },
      select: {
        id: true,
        name: true,
        batteryPercent: true,
        isCharging: true,
        lastHeartbeatAt: true,
        organization: {
          select: {
            name: true,
            lowBatteryThreshold: true,
          },
        },
      },
    });
    if (!device) {
      throw new NotFoundException('Device not found in this organization');
    }

    const threshold =
      typeof device.organization.lowBatteryThreshold === 'number'
        ? device.organization.lowBatteryThreshold
        : DEFAULT_ALERT_PREFERENCES.lowBatteryThreshold;
    const activeHooks = await this.prisma.webhook.findMany({
      where: { organizationId, isActive: true },
      select: { id: true, events: true },
    });
    const eventType = 'device.battery_low' as const;
    const queuedCount = activeHooks.filter(
      (hook) => Array.isArray(hook.events) && (hook.events.includes('*') || hook.events.includes(eventType)),
    ).length;

    const belowThreshold =
      typeof device.batteryPercent === 'number' &&
      device.isCharging !== true &&
      device.batteryPercent < threshold;

    if (queuedCount > 0) {
      await this.webhooks.emit(organizationId, eventType, {
        test: true,
        deviceId: device.id,
        deviceName: device.name,
        organizationName: device.organization.name,
        batteryPercent: device.batteryPercent,
        isCharging: device.isCharging,
        threshold,
        belowThreshold,
        lastHeartbeatAt: device.lastHeartbeatAt ? device.lastHeartbeatAt.toISOString() : null,
        dispatchedAt: now.toISOString(),
      });
    }

    await this.audit.record({
      organizationId,
      userId: actorUserId,
      actorType: 'USER',
      action: 'device.battery.webhook_test',
      entityType: 'Device',
      entityId: device.id,
      detail: `event=${eventType} queued=${queuedCount} battery=${device.batteryPercent ?? 'unknown'}% threshold=${threshold}% belowThreshold=${belowThreshold}`,
    });

    return {
      ok: queuedCount > 0,
      eventType,
      deviceId: device.id,
      deviceName: device.name,
      queuedCount,
      message:
        queuedCount > 0
          ? `Queued test "${eventType}" webhook dispatch to ${queuedCount} active endpoint(s) for ${device.name}.`
          : `No active webhook endpoint is subscribed to "${eventType}" (or "*"). Enable it in Webhooks settings.`,
    };
  }
}
