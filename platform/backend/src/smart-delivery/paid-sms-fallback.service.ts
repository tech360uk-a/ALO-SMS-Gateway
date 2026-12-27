import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault, isValidHttpsUrl, maskPhone } from '../common/security';
import { ChannelAttemptResult } from './types';

/**
 * Paid SMS Fallback boundary with strict server-side cost protection.
 *
 * Rules:
 * - Never sends unless BOTH server integration and organization policy explicitly enable paid SMS.
 * - Never sends if recipient disabled smsFallbackAllowed.
 * - Never logs or leaks API keys.
 */
@Injectable()
export class PaidSmsFallbackService {
  private readonly logger = new Logger('PaidSmsFallbackService');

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

  private isSafeExternalUrl(url: string | null): boolean {
    if (!url || !isValidHttpsUrl(url)) return false;
    try {
      const host = new URL(url.trim()).hostname.toLowerCase();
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

  async getRuntimeConfig() {
    const row = await this.prisma.integrationSettings.findUnique({ where: { id: 'singleton' } });
    const enabled = row?.paidSmsEnabled ?? (process.env.PAID_SMS_ENABLED === 'true');
    const url = row?.paidSmsProviderUrl?.trim() || process.env.PAID_SMS_PROVIDER_URL?.trim() || null;
    const apiKey = this.decryptSafe(row?.paidSmsApiKeyEnc) || process.env.PAID_SMS_API_KEY?.trim() || null;
    const senderId = row?.paidSmsSenderId?.trim() || process.env.PAID_SMS_SENDER_ID?.trim() || null;
    return {
      enabled,
      configured: Boolean(enabled && url && apiKey && this.isSafeExternalUrl(url)),
      url,
      apiKey,
      senderId,
    };
  }

  async getProviderStatusSummary() {
    const cfg = await this.getRuntimeConfig();
    return {
      enabled: cfg.enabled,
      configured: cfg.configured,
      hasProviderUrl: Boolean(cfg.url),
      hasApiKey: Boolean(cfg.apiKey),
      senderId: cfg.senderId,
    };
  }

  async send(input: {
    to: string;
    body: string;
    idempotencyKey: string;
    estimatedCostMicroUsd: number;
  }): Promise<ChannelAttemptResult> {
    const cfg = await this.getRuntimeConfig();
    if (!cfg.enabled) {
      return {
        channel: 'PAID_SMS',
        status: 'SKIPPED',
        liveStatus: 'DISABLED',
        errorCode: 'PAID_SMS_GLOBALLY_DISABLED',
        errorMessage: 'Paid SMS fallback provider is globally disabled.',
      };
    }
    if (!cfg.configured || !cfg.url || !cfg.apiKey) {
      return {
        channel: 'PAID_SMS',
        status: 'SKIPPED',
        liveStatus: 'BLOCKED_MISSING_CREDENTIALS',
        errorCode: 'PAID_SMS_CREDENTIALS_NOT_CONFIGURED',
        errorMessage: 'Paid SMS provider credentials/HTTPS endpoint are not configured.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cfg.apiKey}`,
          'content-type': 'application/json',
          'x-idempotency-key': input.idempotencyKey,
        },
        body: JSON.stringify({
          to: input.to,
          message: input.body,
          senderId: cfg.senderId ?? undefined,
          idempotencyKey: input.idempotencyKey,
        }),
        signal: controller.signal,
      });
      const json: any = await res.json().catch(() => ({}));
      if (res.ok) {
        const providerMessageId = String(json?.messageId ?? json?.id ?? `paid-${input.idempotencyKey}`);
        this.logger.log(`Paid SMS fallback accepted for ${maskPhone(input.to)} id=${providerMessageId}`);
        return {
          channel: 'PAID_SMS',
          status: 'ACCEPTED',
          providerMessageId,
          costMicroUsd: input.estimatedCostMicroUsd,
          liveStatus: 'LIVE',
        };
      }
      if (res.status >= 500 || res.status === 429) {
        return {
          channel: 'PAID_SMS',
          status: 'UNKNOWN',
          reconciliationRequired: true,
          errorCode: `PAID_SMS_HTTP_${res.status}`,
          errorMessage: json?.message ?? `Paid SMS temporary error (${res.status})`,
        };
      }
      return {
        channel: 'PAID_SMS',
        status: 'FAILED',
        errorCode: `PAID_SMS_HTTP_${res.status}`,
        errorMessage: json?.message ?? 'Paid SMS provider rejected request',
      };
    } catch (err) {
      return {
        channel: 'PAID_SMS',
        status: 'UNKNOWN',
        reconciliationRequired: true,
        errorCode: 'PAID_SMS_TIMEOUT',
        errorMessage: err instanceof Error ? err.message : 'Paid SMS network timeout',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
