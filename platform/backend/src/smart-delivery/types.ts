import { DeliveryAttemptStatus, DeliveryChannel, FallbackPolicy, MessageCategory } from '@prisma/client';

export interface ChannelPolicyView {
  organizationId: string;
  priorityOrder: DeliveryChannel[];
  fallbackPolicy: FallbackPolicy;
  whatsappEnabled: boolean;
  ownSimFallbackEnabled: boolean;
  paidSmsFallbackEnabled: boolean;
  whatsappFallbackTimeoutSec: number;
  maxDeliveryAttempts: number;
  reconcileBeforeFallback: boolean;
  requireMarketingOptIn: boolean;
  paidSmsCostMicroUsd: number;
  whatsappAuthCostMicroUsd: number;
  whatsappUtilityCostMicroUsd: number;
  whatsappMarketingCostMicroUsd: number;
  simGatewayCostMicroUsd: number;
  currency: string;
}

export const DEFAULT_CHANNEL_POLICY: Omit<ChannelPolicyView, 'organizationId'> = {
  priorityOrder: ['WHATSAPP', 'SIM_GATEWAY', 'PAID_SMS'],
  fallbackPolicy: 'WHATSAPP_THEN_SIM',
  whatsappEnabled: true,
  ownSimFallbackEnabled: true,
  paidSmsFallbackEnabled: false, // Cost protection default: NEVER auto-send paid SMS unless explicitly enabled
  whatsappFallbackTimeoutSec: 45,
  maxDeliveryAttempts: 3,
  reconcileBeforeFallback: true,
  requireMarketingOptIn: true,
  paidSmsCostMicroUsd: 35000, // $0.035 per segment
  whatsappAuthCostMicroUsd: 15000, // $0.015 per auth OTP
  whatsappUtilityCostMicroUsd: 8000, // $0.008 per utility message
  whatsappMarketingCostMicroUsd: 30000, // $0.030 per marketing message
  simGatewayCostMicroUsd: 0,
  currency: 'USD',
};

export interface SmartDeliveryDispatchInput {
  organizationId: string;
  recipient: string;
  body: string;
  category: MessageCategory;
  idempotencyKey?: string | null;
  campaignId?: string | null;
  contactId?: string | null;
  otpChallengeId?: string | null;
  otpCode?: string | null; // In-memory only for official Meta auth template; NEVER persisted in SmartDelivery/logs
  templateName?: string | null;
  templateLanguage?: string | null;
  templateParameters?: string[];
  preferredChannel?: DeliveryChannel | null;
  preferredDeviceId?: string | null;
  expiresAt?: Date | null;
  createdByApiKeyId?: string | null;
  actorUserId?: string | null;
  actorType?: 'USER' | 'API_KEY' | 'SYSTEM';
  skipSuppressionCheck?: boolean;
  skipQuotaCheck?: boolean;
}

export interface ChannelAttemptResult {
  channel: DeliveryChannel;
  status: DeliveryAttemptStatus;
  providerMessageId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  costMicroUsd?: number;
  liveStatus?: 'LIVE' | 'BLOCKED_MISSING_CREDENTIALS' | 'DISABLED';
  reconciliationRequired?: boolean;
  linkedMessageId?: string | null;
  metadata?: Record<string, unknown>;
}

export const TERMINAL_SUCCESS_STATUSES: DeliveryAttemptStatus[] = ['DELIVERED', 'READ'];

export function isTerminalSuccess(status: DeliveryAttemptStatus): boolean {
  return TERMINAL_SUCCESS_STATUSES.includes(status);
}

export function isMarketingCategory(category: MessageCategory): boolean {
  return category === 'MARKETING';
}

export function isAuthCategory(category: MessageCategory): boolean {
  return category === 'OTP' || category === 'AUTHENTICATION';
}

export function resolveChannelOrder(
  policy: ChannelPolicyView,
  preferredChannel?: DeliveryChannel | null,
): DeliveryChannel[] {
  const fromPolicy: DeliveryChannel[] = (() => {
    switch (policy.fallbackPolicy) {
      case 'WHATSAPP_ONLY':
        return ['WHATSAPP'];
      case 'WHATSAPP_THEN_SIM':
        return ['WHATSAPP', 'SIM_GATEWAY'];
      case 'WHATSAPP_THEN_PAID_SMS':
        return ['WHATSAPP', 'PAID_SMS'];
      case 'WHATSAPP_THEN_SIM_THEN_PAID_SMS':
        return ['WHATSAPP', 'SIM_GATEWAY', 'PAID_SMS'];
      case 'SIM_ONLY':
        return ['SIM_GATEWAY'];
      case 'SIM_THEN_PAID_SMS':
        return ['SIM_GATEWAY', 'PAID_SMS'];
      default:
        return ['WHATSAPP', 'SIM_GATEWAY'];
    }
  })();

  // Intersect with org-level enable toggles so disabling a channel always wins.
  let allowed = fromPolicy.filter((ch) => {
    if (ch === 'WHATSAPP') return policy.whatsappEnabled;
    if (ch === 'SIM_GATEWAY') return policy.ownSimFallbackEnabled;
    if (ch === 'PAID_SMS') return policy.paidSmsFallbackEnabled;
    return false;
  });

  // Always preserve WhatsApp-first cost protection unless user explicitly opted for SIM_ONLY/SIM_THEN_PAID_SMS.
  if (
    preferredChannel &&
    allowed.includes(preferredChannel) &&
    !(preferredChannel === 'PAID_SMS' && allowed.includes('WHATSAPP'))
  ) {
    allowed = [preferredChannel, ...allowed.filter((c) => c !== preferredChannel)];
  }
  return allowed;
}

export function maskBodyForCategory(category: MessageCategory, body: string): string {
  if (isAuthCategory(category)) {
    return '[OTP verification message redacted]';
  }
  const clean = (body ?? '').trim();
  return clean.length > 160 ? `${clean.slice(0, 157)}…` : clean;
}
