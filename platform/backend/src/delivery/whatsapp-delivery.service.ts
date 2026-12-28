import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault, constantTimeEqual } from '../common/security';

export type WhatsAppSendStatus = 'ACCEPTED' | 'FAILED' | 'UNKNOWN' | 'UNAVAILABLE';

export interface WhatsAppSendInput {
  to: string;
  body: string;
  templateName?: string | null;
  templateLanguage?: string;
  templateComponents?: Array<Record<string, unknown>>;
  serviceWindowUntil?: Date | null;
  otp?: boolean;
  requireTemplate?: boolean;
}

export interface WhatsAppSendResult {
  status: WhatsAppSendStatus;
  providerMessageId?: string | null;
  reason: string;
  errorCode?: string | null;
  costCents?: number | null;
}

@Injectable()
export class WhatsAppDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
  ) {}

  private async configuration() {
    const row = await this.prisma.whatsAppIntegration.findUnique({ where: { id: 'singleton' } });
    if (
      !row?.isActive || !row.accessTokenEnc || !row.phoneNumberId ||
      !/^\d+$/.test(row.phoneNumberId) || !row.webhookSecretEnc || !row.webhookVerifyTokenEnc
    ) {
      return null;
    }
    if (!/^v\d+\.\d+$/.test(row.apiVersion)) return null;
    return {
      ...row,
      accessToken: this.vault.decrypt(row.accessTokenEnc),
    };
  }

  async isConfigured(): Promise<boolean> {
    return Boolean(await this.configuration());
  }

  /** Internal server-only config for Meta template management endpoints. Never return accessToken to callers. */
  async getTemplateRuntimeConfig(): Promise<{
    configured: boolean;
    graphApiVersion: string;
    businessAccountId: string | null;
    accessToken: string | null;
  }> {
    const row = await this.prisma.whatsAppIntegration.findUnique({ where: { id: 'singleton' } });
    const graphApiVersion = row?.apiVersion && /^v\d+\.\d+$/.test(row.apiVersion) ? row.apiVersion : 'v21.0';
    const businessAccountId = row?.businessAccountId?.trim() || null;
    let accessToken: string | null = null;
    if (row?.accessTokenEnc) {
      try {
        accessToken = this.vault.decrypt(row.accessTokenEnc);
      } catch {
        accessToken = null;
      }
    }
    return {
      configured: Boolean(row?.isActive && businessAccountId && accessToken),
      graphApiVersion,
      businessAccountId,
      accessToken,
    };
  }

  async send(input: WhatsAppSendInput): Promise<WhatsAppSendResult> {
    let config;
    try {
      config = await this.configuration();
    } catch {
      return { status: 'UNAVAILABLE', reason: 'WHATSAPP_CREDENTIALS_UNREADABLE' };
    }
    if (!config) return { status: 'UNAVAILABLE', reason: 'WHATSAPP_CLOUD_API_NOT_CONFIGURED' };

    const templateName = input.templateName?.trim();
    const hasTemplate = Boolean(templateName);
    const hasServiceWindow = Boolean(input.serviceWindowUntil && input.serviceWindowUntil.getTime() > Date.now());
    const useTemplate = hasTemplate && (input.requireTemplate === true || !hasServiceWindow);
    if ((input.requireTemplate && !hasTemplate) || (!useTemplate && !hasServiceWindow)) {
      return {
        status: 'UNAVAILABLE',
        reason: input.otp
          ? 'OTP_REQUIRES_APPROVED_WHATSAPP_AUTHENTICATION_TEMPLATE'
          : input.requireTemplate
            ? 'MARKETING_REQUIRES_APPROVED_WHATSAPP_TEMPLATE'
            : 'WHATSAPP_TEMPLATE_OR_SERVICE_WINDOW_REQUIRED',
      };
    }

    const payload: Record<string, unknown> = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: input.to,
    };
    if (useTemplate) {
      payload.type = 'template';
      payload.template = {
        name: templateName!,
        language: { code: input.templateLanguage || 'en' },
        ...(input.templateComponents?.length ? { components: input.templateComponents } : {}),
      };
    } else {
      payload.type = 'text';
      payload.text = { preview_url: false, body: input.body };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(
        `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.accessToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
      );
      const body = await response.json().catch(() => null) as any;
      if (response.ok && typeof body?.messages?.[0]?.id === 'string') {
        const rawCost = body?.costCents ?? body?.cost_cents ?? body?.cost ?? body?.messages?.[0]?.costCents ??
          body?.messages?.[0]?.cost_cents ?? body?.messages?.[0]?.cost;
        const reportedCost = typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0
          ? rawCost : null;
        return {
          status: 'ACCEPTED', providerMessageId: body.messages[0].id,
          reason: 'WHATSAPP_ACCEPTED', costCents: reportedCost,
        };
      }
      if (response.ok) return { status: 'UNKNOWN', reason: 'WHATSAPP_RESPONSE_WITHOUT_MESSAGE_ID' };
      const errorCode = typeof body?.error?.code === 'number' ? String(body.error.code) : String(response.status);
      // Provider response bodies are deliberately not persisted or logged.
      if (response.status === 429 || response.status >= 500) {
        return { status: 'UNKNOWN', reason: 'WHATSAPP_PROVIDER_UNAVAILABLE', errorCode };
      }
      return { status: 'FAILED', reason: 'WHATSAPP_PROVIDER_REJECTED', errorCode };
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      return {
        status: 'UNKNOWN',
        reason: aborted ? 'WHATSAPP_REQUEST_TIMEOUT' : 'WHATSAPP_NETWORK_UNKNOWN',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async verifyWebhookSignature(rawBody: Buffer, signature: string): Promise<boolean> {
    const row = await this.prisma.whatsAppIntegration.findUnique({ where: { id: 'singleton' } });
    if (!row?.isActive || !row.webhookSecretEnc || !signature) return false;
    let secret: string;
    try {
      secret = this.vault.decrypt(row.webhookSecretEnc);
    } catch {
      return false;
    }
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return constantTimeEqual(expected, signature.toLowerCase());
  }

  async publicConfiguration() {
    const row = await this.prisma.whatsAppIntegration.findUnique({ where: { id: 'singleton' } });
    return {
      configured: Boolean(
        row?.isActive && row.accessTokenEnc && row.phoneNumberId &&
        row.webhookSecretEnc && row.webhookVerifyTokenEnc,
      ),
      isActive: Boolean(row?.isActive),
      phoneNumberId: row?.phoneNumberId ?? null,
      businessAccountId: row?.businessAccountId ?? null,
      apiVersion: row?.apiVersion ?? 'v21.0',
      hasAccessToken: Boolean(row?.accessTokenEnc),
      hasWebhookSecret: Boolean(row?.webhookSecretEnc),
      hasWebhookVerifyToken: Boolean(row?.webhookVerifyTokenEnc),
      webhookReady: Boolean(row?.isActive && row.webhookSecretEnc && row.webhookVerifyTokenEnc),
    };
  }
}
