import { Injectable, Logger } from '@nestjs/common';
import { MessageCategory } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault, constantTimeEqual, maskPhone, normalizePhone } from '../common/security';
import { ChannelAttemptResult, isAuthCategory } from './types';

export interface WhatsAppRuntimeConfig {
  configured: boolean;
  graphApiVersion: string;
  phoneNumberId: string | null;
  businessAccountId: string | null;
  accessToken: string | null;
  appSecret: string | null;
  webhookVerifyToken: string | null;
  authTemplateName: string | null;
  authTemplateLang: string;
}

/**
 * Official Meta WhatsApp Business Platform / Cloud API adapter.
 *
 * Security & Compliance:
 * - Access tokens, app secrets, and webhook verify tokens live strictly server-side
 *   (encrypted in IntegrationSettings or process.env). NEVER exposed to frontend/APK/logs.
 * - Uses only documented Meta Cloud API HTTPS endpoints.
 * - Distinguishes ACCEPTED (wamid returned) from DELIVERED (verified webhook status).
 * - Network timeouts / 5xx return UNKNOWN so reconciliation runs BEFORE any paid SMS fallback.
 */
@Injectable()
export class WhatsAppDeliveryService {
  private readonly logger = new Logger('WhatsAppDeliveryService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
  ) {}

  private decryptSafe(enc: string | null | undefined): string | null {
    if (!enc) return null;
    try {
      return this.vault.decrypt(enc);
    } catch {
      return null;
    }
  }

  async getRuntimeConfig(): Promise<WhatsAppRuntimeConfig> {
    const row = await this.prisma.integrationSettings.findUnique({ where: { id: 'singleton' } });
    const phoneNumberId = row?.whatsappPhoneNumberId?.trim() || process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || null;
    const businessAccountId = row?.whatsappBusinessAccountId?.trim() || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() || null;
    const accessToken = this.decryptSafe(row?.whatsappAccessTokenEnc) || process.env.WHATSAPP_ACCESS_TOKEN?.trim() || null;
    const appSecret = this.decryptSafe(row?.whatsappAppSecretEnc) || process.env.WHATSAPP_APP_SECRET?.trim() || null;
    const webhookVerifyToken =
      this.decryptSafe(row?.whatsappWebhookVerifyTokenEnc) || process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() || null;
    const authTemplateName = row?.whatsappAuthTemplateName?.trim() || process.env.WHATSAPP_AUTH_TEMPLATE_NAME?.trim() || null;
    const authTemplateLang = row?.whatsappAuthTemplateLang?.trim() || process.env.WHATSAPP_AUTH_TEMPLATE_LANG?.trim() || 'en_US';
    const graphApiVersion = row?.whatsappGraphApiVersion?.trim() || process.env.WHATSAPP_GRAPH_API_VERSION?.trim() || 'v21.0';
    return {
      configured: Boolean(phoneNumberId && accessToken),
      graphApiVersion,
      phoneNumberId,
      businessAccountId,
      accessToken,
      appSecret,
      webhookVerifyToken,
      authTemplateName,
      authTemplateLang,
    };
  }

  async getProviderStatusSummary() {
    const cfg = await this.getRuntimeConfig();
    return {
      configured: cfg.configured,
      liveStatus: cfg.configured ? 'CONFIGURED_PENDING_LIVE_TEST' : 'BLOCKED_MISSING_CREDENTIALS',
      graphApiVersion: cfg.graphApiVersion,
      phoneNumberIdSet: Boolean(cfg.phoneNumberId),
      businessAccountIdSet: Boolean(cfg.businessAccountId),
      hasAccessToken: Boolean(cfg.accessToken),
      hasAppSecret: Boolean(cfg.appSecret),
      hasWebhookVerifyToken: Boolean(cfg.webhookVerifyToken),
      authTemplateName: cfg.authTemplateName,
      authTemplateLang: cfg.authTemplateLang,
    };
  }

  /** Verifies Meta webhook GET handshake token in constant time. */
  async verifyWebhookToken(candidate: string): Promise<boolean> {
    const cfg = await this.getRuntimeConfig();
    if (!cfg.webhookVerifyToken || !candidate) return false;
    return constantTimeEqual(candidate, cfg.webhookVerifyToken);
  }

  /** Verifies Meta X-Hub-Signature-256 HMAC-SHA256 over the exact raw request body bytes. */
  async verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string): Promise<boolean> {
    const cfg = await this.getRuntimeConfig();
    if (!cfg.appSecret || !signatureHeader) return false;
    if (!signatureHeader.startsWith('sha256=')) return false;
    const supplied = signatureHeader.slice('sha256='.length).trim().toLowerCase();
    const expected = crypto
      .createHmac('sha256', cfg.appSecret)
      .update(rawBody)
      .digest('hex');
    return constantTimeEqual(expected, supplied);
  }

  async sendMessage(input: {
    to: string;
    category: MessageCategory;
    body: string;
    otpCode?: string | null;
    templateName?: string | null;
    templateLanguage?: string | null;
    templateParameters?: string[];
    idempotencyKey: string;
  }): Promise<ChannelAttemptResult> {
    const cfg = await this.getRuntimeConfig();
    if (!cfg.configured || !cfg.phoneNumberId || !cfg.accessToken) {
      return {
        channel: 'WHATSAPP',
        status: 'SKIPPED',
        liveStatus: 'BLOCKED_MISSING_CREDENTIALS',
        errorCode: 'WHATSAPP_CREDENTIALS_NOT_CONFIGURED',
        errorMessage: 'Official WhatsApp Cloud API credentials are not configured on this server.',
      };
    }

    const toDigits = (normalizePhone(input.to) ?? input.to).replace(/\D/g, '');
    const isAuth = isAuthCategory(input.category);

    let payload: Record<string, unknown>;
    if (isAuth) {
      const tplName = input.templateName || cfg.authTemplateName;
      if (!tplName) {
        return {
          channel: 'WHATSAPP',
          status: 'SKIPPED',
          liveStatus: 'BLOCKED_MISSING_CREDENTIALS',
          errorCode: 'WHATSAPP_AUTH_TEMPLATE_NOT_CONFIGURED',
          errorMessage: 'Approved WhatsApp authentication template name is required for OTP delivery.',
        };
      }
      if (!input.otpCode) {
        return {
          channel: 'WHATSAPP',
          status: 'FAILED',
          errorCode: 'OTP_CODE_MISSING',
          errorMessage: 'OTP code missing for WhatsApp authentication template dispatch.',
        };
      }
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toDigits,
        type: 'template',
        template: {
          name: tplName,
          language: { code: input.templateLanguage || cfg.authTemplateLang || 'en_US' },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: input.otpCode }] },
            {
              type: 'button',
              sub_type: 'url',
              index: '0',
              parameters: [{ type: 'text', text: input.otpCode }],
            },
          ],
        },
      };
    } else if (input.templateName) {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toDigits,
        type: 'template',
        template: {
          name: input.templateName,
          language: { code: input.templateLanguage || 'en_US' },
          ...(input.templateParameters?.length
            ? {
                components: [
                  {
                    type: 'body',
                    parameters: input.templateParameters.map((text) => ({ type: 'text', text })),
                  },
                ],
              }
            : {}),
        },
      };
    } else {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toDigits,
        type: 'text',
        text: { preview_url: false, body: input.body },
      };
    }

    const url = `https://graph.facebook.com/${encodeURIComponent(cfg.graphApiVersion)}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cfg.accessToken}`,
          'content-type': 'application/json',
          'x-idempotency-key': input.idempotencyKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const json: any = await res.json().catch(() => ({}));

      if (res.ok && json?.messages?.[0]?.id) {
        const wamid = String(json.messages[0].id);
        this.logger.log(`WhatsApp accepted message for ${maskPhone(input.to)} wamid=${wamid}`);
        return {
          channel: 'WHATSAPP',
          status: 'ACCEPTED', // ACCEPTED != DELIVERED; wait for webhook confirmation!
          providerMessageId: wamid,
          liveStatus: 'LIVE',
          metadata: { messageStatus: json.messages[0].message_status ?? 'accepted' },
        };
      }

      if (res.status >= 500 || res.status === 429) {
        // Provider error where actual delivery outcome may be ambiguous -> reconcile before fallback.
        return {
          channel: 'WHATSAPP',
          status: 'UNKNOWN',
          reconciliationRequired: true,
          errorCode: `META_HTTP_${res.status}`,
          errorMessage: json?.error?.message ?? `WhatsApp provider temporary error (${res.status})`,
        };
      }

      const metaCode = json?.error?.code ? String(json.error.code) : `META_HTTP_${res.status}`;
      return {
        channel: 'WHATSAPP',
        status: 'FAILED',
        errorCode: metaCode,
        errorMessage: json?.error?.message ?? 'WhatsApp rejected delivery request',
        metadata: { errorSubcode: json?.error?.error_subcode ?? null },
      };
    } catch (err) {
      // Timeout or network reset: MUST return UNKNOWN so reconciliation runs before fallback.
      const msg = err instanceof Error ? err.message : 'Network error';
      this.logger.warn(`WhatsApp timeout/unknown for ${maskPhone(input.to)}: ${msg}`);
      return {
        channel: 'WHATSAPP',
        status: 'UNKNOWN',
        reconciliationRequired: true,
        errorCode: 'WHATSAPP_PROVIDER_TIMEOUT',
        errorMessage: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Placeholder boundary for provider-side status polling where supported.
   * Official Meta Cloud API primarily pushes statuses via webhook; when no local
   * webhook update has arrived yet, reconciliation reports UNKNOWN until timeout.
   */
  async queryDeliveryStatus(providerMessageId: string | null): Promise<{
    status: 'DELIVERED' | 'READ' | 'FAILED' | 'SENT' | 'PENDING' | 'UNKNOWN';
    errorCode?: string;
  }> {
    if (!providerMessageId) return { status: 'UNKNOWN', errorCode: 'NO_PROVIDER_MESSAGE_ID' };
    return { status: 'PENDING' };
  }
}
