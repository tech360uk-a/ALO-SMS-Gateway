import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { maskPhone, normalizePhone } from '../common/security';
import { DeliveryPolicyService } from './delivery-policy.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';

export type OtpSimulationScenario =
  | 'WHATSAPP_DELIVERED'
  | 'WHATSAPP_ACCEPTED_PENDING'
  | 'WHATSAPP_FAILED_FALLBACK'
  | 'WHATSAPP_TIMEOUT_UNKNOWN'
  | 'WHATSAPP_UNAVAILABLE'
  | 'OTP_EXPIRED';

export type SimulatedOwnSimOutcome = 'DELIVERED' | 'QUEUED' | 'FAILED' | 'NO_DEVICE';
export type SimulatedPaidSmsOutcome = 'SENT' | 'UNAVAILABLE' | 'FAILED';

export interface OtpSimulationInput {
  phone?: string;
  to?: string;
  scenario: OtpSimulationScenario;
  simulateOwnSimOutcome?: SimulatedOwnSimOutcome;
  simulatePaidSmsOutcome?: SimulatedPaidSmsOutcome;
  overrideConsent?: {
    whatsappEligible?: boolean;
    whatsappOptIn?: boolean;
    smsFallbackAllowed?: boolean;
  };
}

export interface SimulationLogStep {
  step: number;
  timestamp: string;
  channel: 'POLICY' | 'WHATSAPP' | 'OWN_SIM' | 'PAID_SMS' | 'RECONCILIATION';
  event: string;
  status: 'PASSED' | 'ACCEPTED' | 'DELIVERED' | 'QUEUED' | 'FAILED' | 'UNKNOWN' | 'BLOCKED' | 'SKIPPED' | 'CANCELLED' | 'PENDING_RECONCILIATION';
  reason: string;
  detail: string;
  costCents: number;
}

export interface OtpSimulationResult {
  simulationId: string;
  mode: 'DRY_RUN_SIMULATION';
  liveProviderCalled: false;
  liveWhatsAppConfigured: boolean;
  organizationId: string;
  maskedRecipient: string;
  scenario: OtpSimulationScenario;
  finalChannel: 'WHATSAPP' | 'OWN_SIM' | 'PAID_SMS' | null;
  finalStatus: 'DELIVERED' | 'WHATSAPP_ACCEPTED' | 'OWN_SIM_QUEUED' | 'PAID_SMS_SENT' | 'WHATSAPP_UNKNOWN' | 'FAILED' | 'REJECTED';
  fallbackTriggered: boolean;
  paidSmsTriggered: boolean;
  paidSmsBlockedReason: string | null;
  estimatedPaidSmsAvoidedCents: number;
  estimatedActualCostCents: number;
  templateChecked: {
    name: string | null;
    language: string;
    foundInOrg: boolean;
    status: string | null;
  };
  recipientContext: {
    source: 'EXISTING_RECORD' | 'SIMULATED_OVERRIDE' | 'DEFAULT_UNVERIFIED';
    whatsappEligible: boolean;
    whatsappOptIn: boolean;
    smsFallbackAllowed: boolean;
    suppressed: boolean;
  };
  policySnapshot: {
    whatsappEnabled: boolean;
    ownSimEnabled: boolean;
    paidSmsEnabled: boolean;
    smsFallbackAllowed: boolean;
    allowUnknownFallback: boolean;
    channelPriority: string;
    fallbackTimeoutSeconds: number;
    paidSmsUnitCostCents: number;
  };
  fallbackLog: SimulationLogStep[];
  createdAt: string;
}

const VALID_SCENARIOS = new Set<OtpSimulationScenario>([
  'WHATSAPP_DELIVERED',
  'WHATSAPP_ACCEPTED_PENDING',
  'WHATSAPP_FAILED_FALLBACK',
  'WHATSAPP_TIMEOUT_UNKNOWN',
  'WHATSAPP_UNAVAILABLE',
  'OTP_EXPIRED',
]);

const VALID_SIM_OUTCOMES = new Set<SimulatedOwnSimOutcome>(['DELIVERED', 'QUEUED', 'FAILED', 'NO_DEVICE']);
const VALID_PAID_OUTCOMES = new Set<SimulatedPaidSmsOutcome>(['SENT', 'UNAVAILABLE', 'FAILED']);

/**
 * Dry-run Meta Cloud API OTP dispatch simulator.
 * Evaluates real organization policy, template status, Meta configuration flags,
 * and recipient consent/eligibility WITHOUT sending any live WhatsApp, SIM, or
 * paid SMS message and WITHOUT storing plaintext OTP codes.
 */
@Injectable()
export class OtpDeliverySimulatorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: DeliveryPolicyService,
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly audit: AuditService,
  ) {}

  async simulate(
    organizationId: string,
    input: OtpSimulationInput,
    actor: { userId: string | null; actorType: 'USER' | 'API_KEY' | 'SUPER_ADMIN' },
  ): Promise<OtpSimulationResult> {
    if (!organizationId) {
      throw new BadRequestException('Organization context required');
    }
    const phone = normalizePhone(String(input.phone ?? input.to ?? ''));
    if (!phone) {
      throw new BadRequestException('Enter a valid E.164 recipient phone number (for example: +8801711000101).');
    }
    const scenario = String(input.scenario ?? '').toUpperCase() as OtpSimulationScenario;
    if (!VALID_SCENARIOS.has(scenario)) {
      throw new BadRequestException('Invalid simulation scenario');
    }

    const ownSimOutcome: SimulatedOwnSimOutcome = input.simulateOwnSimOutcome ?? 'DELIVERED';
    if (!VALID_SIM_OUTCOMES.has(ownSimOutcome)) {
      throw new BadRequestException('Invalid simulated Own SIM outcome');
    }
    const paidSmsOutcome: SimulatedPaidSmsOutcome = input.simulatePaidSmsOutcome ?? 'SENT';
    if (!VALID_PAID_OUTCOMES.has(paidSmsOutcome)) {
      throw new BadRequestException('Invalid simulated Paid SMS outcome');
    }

    const [policy, waCfg, existingRecipient, suppression] = await Promise.all([
      this.policies.get(organizationId),
      this.whatsapp.getTemplateRuntimeConfig(),
      this.prisma.recipientChannel.findUnique({
        where: { organizationId_phone: { organizationId, phone } },
      }),
      this.prisma.suppression.findUnique({
        where: { organizationId_recipient: { organizationId, recipient: phone } },
        select: { isActive: true },
      }),
    ]);

    const templateName = policy.whatsappTemplateName?.trim() || null;
    const templateLanguage = policy.whatsappTemplateLanguage || 'en';
    const orgTemplate = templateName
      ? await this.prisma.whatsAppTemplate.findFirst({
          where: { organizationId, name: templateName, language: templateLanguage },
          select: { status: true, category: true },
        })
      : null;

    const hasOverride = Boolean(
      input.overrideConsent &&
      (input.overrideConsent.whatsappEligible !== undefined ||
        input.overrideConsent.whatsappOptIn !== undefined ||
        input.overrideConsent.smsFallbackAllowed !== undefined),
    );

    const whatsappEligible = input.overrideConsent?.whatsappEligible ??
      Boolean(existingRecipient?.whatsappEligible && existingRecipient?.whatsappVerifiedAt);
    const whatsappOptIn = input.overrideConsent?.whatsappOptIn ??
      Boolean(existingRecipient?.whatsappOptIn);
    const smsFallbackAllowed = input.overrideConsent?.smsFallbackAllowed ??
      (existingRecipient?.smsFallbackAllowed ?? true);
    const suppressed = Boolean(suppression?.isActive);

    const recipientSource = hasOverride
      ? 'SIMULATED_OVERRIDE'
      : existingRecipient
        ? 'EXISTING_RECORD'
        : 'DEFAULT_UNVERIFIED';

    const baseMs = Date.now();
    let tick = 0;
    const fallbackLog: SimulationLogStep[] = [];
    const pushStep = (
      channel: SimulationLogStep['channel'],
      event: string,
      status: SimulationLogStep['status'],
      reason: string,
      detail: string,
      costCents = 0,
    ) => {
      fallbackLog.push({
        step: fallbackLog.length + 1,
        timestamp: new Date(baseMs + tick * 250).toISOString(),
        channel,
        event,
        status,
        reason,
        detail,
        costCents,
      });
      tick += 1;
    };

    const simulationId = `sim_${baseMs.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const maskedRecipient = maskPhone(phone);
    const paidUnitCost = policy.paidSmsUnitCostCents ?? 0;

    pushStep(
      'POLICY',
      'Challenge & payload sealed (dry-run)',
      'PASSED',
      'DRY_RUN_INITIALIZED',
      `Evaluated OTP dispatch for ${maskedRecipient} using payload [REDACTED-TEST-OTP] (no live message sent). Priority: ${policy.channelPriority}.`,
    );

    let finalChannel: OtpSimulationResult['finalChannel'] = null;
    let finalStatus: OtpSimulationResult['finalStatus'] = 'FAILED';
    let fallbackTriggered = false;
    let paidSmsTriggered = false;
    let paidSmsBlockedReason: string | null = null;
    let estimatedPaidSmsAvoidedCents = 0;
    let estimatedActualCostCents = 0;

    if (scenario === 'OTP_EXPIRED') {
      pushStep(
        'POLICY',
        'OTP expiration guard triggered',
        'BLOCKED',
        'OTP_EXPIRED',
        'Challenge expiry check failed before any channel was attempted. WhatsApp, Own SIM, and Paid SMS were all skipped.',
      );
      finalStatus = 'REJECTED';
      paidSmsBlockedReason = 'OTP_EXPIRED';
    } else {
      const priority = String(policy.channelPriority || 'WHATSAPP,OWN_SIM,PAID_SMS')
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);

      let allowFallback = false;
      let fallbackReason = '';

      // Step 1: WhatsApp first
      if (!policy.whatsappEnabled) {
        pushStep('WHATSAPP', 'WhatsApp channel disabled', 'SKIPPED', 'WHATSAPP_DISABLED_BY_POLICY', 'Organization policy disables WhatsApp first.');
        allowFallback = true;
        fallbackReason = 'WHATSAPP_DISABLED_BY_POLICY';
      } else if (!whatsappEligible || !whatsappOptIn) {
        pushStep(
          'WHATSAPP',
          'WhatsApp eligibility / consent check',
          'SKIPPED',
          !whatsappEligible ? 'WHATSAPP_NOT_ELIGIBLE' : 'WHATSAPP_OPT_IN_MISSING',
          `Skipped Meta Cloud API because whatsappEligible=${whatsappEligible} and whatsappOptIn=${whatsappOptIn}.`,
        );
        allowFallback = true;
        fallbackReason = 'WHATSAPP_NOT_ELIGIBLE_OR_NOT_CONSENTED';
      } else if (!templateName) {
        pushStep(
          'WHATSAPP',
          'Authentication template check',
          'BLOCKED',
          'OTP_REQUIRES_APPROVED_WHATSAPP_AUTHENTICATION_TEMPLATE',
          'No default WhatsApp authentication template is configured in OrganizationDeliveryPolicy.',
        );
        allowFallback = true;
        fallbackReason = 'MISSING_AUTH_TEMPLATE';
      } else if (orgTemplate && orgTemplate.status !== 'APPROVED') {
        pushStep(
          'WHATSAPP',
          'Authentication template review status check',
          'BLOCKED',
          `TEMPLATE_NOT_APPROVED_${orgTemplate.status}`,
          `Template "${templateName}" (${templateLanguage}) is currently ${orgTemplate.status}; Meta requires APPROVED status for live OTP delivery.`,
        );
        allowFallback = true;
        fallbackReason = 'TEMPLATE_NOT_APPROVED';
      } else {
        if (!waCfg.configured) {
          pushStep(
            'WHATSAPP',
            'Server credential readiness note',
            'UNKNOWN',
            'LIVE_META_CREDENTIALS_MISSING',
            'Live Meta Cloud API credentials are not configured on the server (live delivery is BLOCKED). Continuing dry-run with simulated provider response.',
          );
        }

        if (scenario === 'WHATSAPP_DELIVERED') {
          pushStep(
            'WHATSAPP',
            'Meta Cloud API OTP accepted (simulated)',
            'ACCEPTED',
            'SIMULATED_WAMID_ACCEPTED',
            `Simulated Graph API response returned wamid.sim.${simulationId} for template "${templateName}" (${templateLanguage}). Waiting for webhook confirmation.`,
          );
          pushStep(
            'WHATSAPP',
            'Meta webhook confirmed delivered (simulated)',
            'DELIVERED',
            'SIMULATED_WEBHOOK_DELIVERED',
            'Simulated delivery receipt locked WhatsApp as final channel and cancelled any queued fallback jobs.',
          );
          pushStep(
            'PAID_SMS',
            'Paid SMS cost protection active',
            'CANCELLED',
            'WHATSAPP_ALREADY_DELIVERED',
            'Paid SMS and Own SIM fallback were prevented because WhatsApp confirmed delivery.',
          );
          finalChannel = 'WHATSAPP';
          finalStatus = 'DELIVERED';
          estimatedPaidSmsAvoidedCents = paidUnitCost;
          paidSmsBlockedReason = 'WHATSAPP_ALREADY_DELIVERED';
        } else if (scenario === 'WHATSAPP_ACCEPTED_PENDING') {
          pushStep(
            'WHATSAPP',
            'Meta Cloud API OTP accepted (simulated)',
            'ACCEPTED',
            'SIMULATED_WAMID_ACCEPTED',
            `Provider returned wamid.sim.${simulationId}. API acceptance is not final delivery.`,
          );
          pushStep(
            'RECONCILIATION',
            'Fallback hold timer scheduled',
            'PENDING_RECONCILIATION',
            'AWAITING_DELIVERY_RECEIPT',
            `Fallback is held for ${policy.fallbackTimeoutSeconds}s to avoid premature duplicate SMS charges.`,
          );
          finalChannel = 'WHATSAPP';
          finalStatus = 'WHATSAPP_ACCEPTED';
          paidSmsBlockedReason = 'AWAITING_WHATSAPP_RECEIPT';
        } else if (scenario === 'WHATSAPP_TIMEOUT_UNKNOWN') {
          pushStep(
            'WHATSAPP',
            'Meta Cloud API request timed out (simulated)',
            'UNKNOWN',
            'WHATSAPP_REQUEST_TIMEOUT',
            'No definitive accept/fail response was received; recorded as UNKNOWN rather than retrying blindly.',
          );
          if (policy.allowUnknownFallback) {
            pushStep(
              'RECONCILIATION',
              'Reconciliation completed; policy permits fallback',
              'PASSED',
              'UNKNOWN_FALLBACK_ALLOWED_BY_POLICY',
              'allowUnknownFallback=true in organization policy, so simulation proceeds to next permitted fallback channel.',
            );
            allowFallback = true;
            fallbackReason = 'WHATSAPP_UNKNOWN_RECONCILED';
          } else {
            pushStep(
              'RECONCILIATION',
              'Fallback blocked pending reconciliation',
              'BLOCKED',
              'UNKNOWN_STATUS_FALLBACK_DISABLED',
              'allowUnknownFallback is OFF (default) to protect against duplicate SMS charges.',
            );
            finalChannel = 'WHATSAPP';
            finalStatus = 'WHATSAPP_UNKNOWN';
            paidSmsBlockedReason = 'UNKNOWN_STATUS_FALLBACK_DISABLED';
          }
        } else if (scenario === 'WHATSAPP_UNAVAILABLE') {
          pushStep(
            'WHATSAPP',
            'Meta Cloud API unavailable (simulated)',
            'FAILED',
            'WHATSAPP_CLOUD_API_UNAVAILABLE',
            'Official WhatsApp Cloud API could not accept this request; evaluating fallback priority.',
          );
          allowFallback = true;
          fallbackReason = 'WHATSAPP_UNAVAILABLE';
        } else {
          // WHATSAPP_FAILED_FALLBACK
          pushStep(
            'WHATSAPP',
            'Meta webhook reported failure (simulated)',
            'FAILED',
            'WHATSAPP_PROVIDER_REJECTED',
            'Confirmed Meta failure received; triggering automatic fallback evaluation.',
          );
          allowFallback = true;
          fallbackReason = 'WHATSAPP_FAILED';
        }
      }

      // Step 2: Fallback channels in safe priority order
      if (allowFallback) {
        if (!policy.smsFallbackAllowed || !smsFallbackAllowed) {
          const reason = !policy.smsFallbackAllowed
            ? 'ORG_SMS_FALLBACK_DISABLED'
            : 'RECIPIENT_SMS_FALLBACK_DISABLED';
          pushStep(
            'POLICY',
            'SMS fallback blocked by preference',
            'BLOCKED',
            reason,
            'Both Own SIM and Paid SMS fallbacks were skipped because SMS fallback is disabled.',
          );
          paidSmsBlockedReason = reason;
          finalStatus = 'FAILED';
        } else {
          let resolved = false;
          for (const channel of priority) {
            if (channel === 'WHATSAPP' || resolved) continue;
            if (channel === 'OWN_SIM') {
              if (!policy.ownSimEnabled) {
                pushStep('OWN_SIM', 'Own SIM gateway disabled', 'SKIPPED', 'OWN_SIM_DISABLED_BY_POLICY', 'Organization policy has Own SIM fallback turned off.');
                continue;
              }
              fallbackTriggered = true;
              if (ownSimOutcome === 'DELIVERED') {
                pushStep(
                  'OWN_SIM',
                  'Dispatched via ALO Own SIM Gateway (simulated)',
                  'DELIVERED',
                  fallbackReason,
                  'Connected Android SIM device delivered OTP at zero paid SMS cost. Paid SMS fallback cancelled.',
                );
                finalChannel = 'OWN_SIM';
                finalStatus = 'DELIVERED';
                estimatedPaidSmsAvoidedCents = paidUnitCost;
                paidSmsBlockedReason = 'OWN_SIM_DELIVERED';
                resolved = true;
              } else if (ownSimOutcome === 'QUEUED') {
                pushStep(
                  'OWN_SIM',
                  'Queued for ALO Own SIM Gateway (simulated)',
                  'QUEUED',
                  fallbackReason,
                  'Job assigned to organization Android SIM queue; Paid SMS is held.',
                );
                finalChannel = 'OWN_SIM';
                finalStatus = 'OWN_SIM_QUEUED';
                paidSmsBlockedReason = 'OWN_SIM_QUEUED';
                resolved = true;
              } else if (ownSimOutcome === 'NO_DEVICE') {
                pushStep(
                  'OWN_SIM',
                  'No active Android SIM device available (simulated)',
                  'SKIPPED',
                  'OWN_SIM_NO_DEVICE',
                  'No online gateway device could accept the fallback job.',
                );
              } else {
                pushStep(
                  'OWN_SIM',
                  'Own SIM dispatch failed (simulated)',
                  'FAILED',
                  'OWN_SIM_SEND_FAILED',
                  'Android SIM gateway returned a simulated send error; checking next fallback channel.',
                );
              }
            } else if (channel === 'PAID_SMS') {
              if (!policy.paidSmsEnabled) {
                pushStep(
                  'PAID_SMS',
                  'Paid SMS blocked by cost protection',
                  'BLOCKED',
                  'PAID_SMS_DISABLED_BY_POLICY',
                  'Paid SMS fallback is OFF by default in organization policy. No paid charge incurred.',
                );
                paidSmsBlockedReason = 'PAID_SMS_DISABLED_BY_POLICY';
                continue;
              }
              fallbackTriggered = true;
              if (paidSmsOutcome === 'SENT') {
                paidSmsTriggered = true;
                pushStep(
                  'PAID_SMS',
                  'Paid SMS fallback sent (simulated)',
                  'ACCEPTED',
                  fallbackReason,
                  `Simulated paid SMS provider accepted OTP (estimated unit cost: ${paidUnitCost} cents). No real SMS sent.`,
                  paidUnitCost,
                );
                finalChannel = 'PAID_SMS';
                finalStatus = 'PAID_SMS_SENT';
                estimatedActualCostCents = paidUnitCost;
                resolved = true;
              } else if (paidSmsOutcome === 'UNAVAILABLE') {
                pushStep(
                  'PAID_SMS',
                  'Paid SMS provider not configured (simulated)',
                  'SKIPPED',
                  'PAID_SMS_NOT_CONFIGURED',
                  'No paid SMS provider adapter is configured on the server.',
                );
                paidSmsBlockedReason = 'PAID_SMS_NOT_CONFIGURED';
              } else {
                pushStep(
                  'PAID_SMS',
                  'Paid SMS fallback failed (simulated)',
                  'FAILED',
                  'PAID_SMS_PROVIDER_FAILED',
                  'Simulated paid SMS provider rejected the fallback request.',
                );
              }
            }
          }
          if (!resolved) {
            finalStatus = 'FAILED';
          }
        }
      }
    }

    const result: OtpSimulationResult = {
      simulationId,
      mode: 'DRY_RUN_SIMULATION',
      liveProviderCalled: false,
      liveWhatsAppConfigured: waCfg.configured,
      organizationId,
      maskedRecipient,
      scenario,
      finalChannel,
      finalStatus,
      fallbackTriggered,
      paidSmsTriggered,
      paidSmsBlockedReason,
      estimatedPaidSmsAvoidedCents,
      estimatedActualCostCents,
      templateChecked: {
        name: templateName,
        language: templateLanguage,
        foundInOrg: Boolean(orgTemplate),
        status: orgTemplate?.status ?? null,
      },
      recipientContext: {
        source: recipientSource,
        whatsappEligible,
        whatsappOptIn,
        smsFallbackAllowed,
        suppressed,
      },
      policySnapshot: {
        whatsappEnabled: policy.whatsappEnabled,
        ownSimEnabled: policy.ownSimEnabled,
        paidSmsEnabled: policy.paidSmsEnabled,
        smsFallbackAllowed: policy.smsFallbackAllowed,
        allowUnknownFallback: policy.allowUnknownFallback,
        channelPriority: policy.channelPriority,
        fallbackTimeoutSeconds: policy.fallbackTimeoutSeconds,
        paidSmsUnitCostCents: paidUnitCost,
      },
      fallbackLog,
      createdAt: new Date(baseMs).toISOString(),
    };

    await this.audit.record({
      organizationId,
      userId: actor.userId,
      actorType: actor.actorType,
      action: 'delivery.otp_simulation',
      entityType: 'OtpSimulation',
      entityId: simulationId,
      detail: JSON.stringify({
        mode: 'DRY_RUN_SIMULATION',
        maskedRecipient,
        scenario,
        finalChannel,
        finalStatus,
        fallbackTriggered,
        paidSmsTriggered,
        paidSmsBlockedReason,
        steps: fallbackLog.length,
        estimatedPaidSmsAvoidedCents,
        estimatedActualCostCents,
      }),
    });

    return result;
  }

  async recentLogs(organizationId: string, take = 20) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required');
    }
    const rows = await this.prisma.auditLog.findMany({
      where: { organizationId, action: 'delivery.otp_simulation' },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(take) || 20, 1), 50),
      select: {
        id: true,
        entityId: true,
        actorType: true,
        detail: true,
        createdAt: true,
      },
    });
    return rows.map((row) => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = row.detail ? JSON.parse(row.detail) : {};
      } catch {
        parsed = {};
      }
      return {
        id: row.id,
        simulationId: row.entityId,
        actorType: row.actorType,
        createdAt: row.createdAt,
        ...parsed,
      };
    });
  }
}
