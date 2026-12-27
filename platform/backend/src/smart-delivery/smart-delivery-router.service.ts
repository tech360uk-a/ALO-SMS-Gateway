import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  FallbackPolicy,
  MessageCategory,
  Prisma,
} from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { PrismaService } from '../prisma/prisma.service';
import { QueuesService } from '../queues/queues.service';
import { AuditService } from '../audit/audit.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { estimateSegments, maskPhone, normalizePhone, randomHex } from '../common/security';
import { WhatsAppEligibilityService } from './whatsapp-eligibility.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';
import { OwnSimFallbackService } from './own-sim-fallback.service';
import { PaidSmsFallbackService } from './paid-sms-fallback.service';
import { DeliveryStatusReconciliationService } from './delivery-status-reconciliation.service';
import { ChannelCostTrackingService } from './channel-cost-tracking.service';
import {
  ChannelAttemptResult,
  ChannelPolicyView,
  DEFAULT_CHANNEL_POLICY,
  SmartDeliveryDispatchInput,
  isAuthCategory,
  isMarketingCategory,
  isTerminalSuccess,
  maskBodyForCategory,
  resolveChannelOrder,
} from './types';

/**
 * Centralized WhatsApp-First Smart Delivery Router & Cost Protection Engine.
 *
 * Non-negotiable invariants enforced here:
 * 1. If WhatsApp delivers (DELIVERED/READ), NEVER send the same message/OTP via paid SMS.
 * 2. Distinguishes ACCEPTED from DELIVERED; never fires premature SMS on API acceptance.
 * 3. Cancels queued SIM fallback jobs and BullMQ fallback timers atomically when WhatsApp delivers.
 * 4. Uses optimistic CAS claimVersion locks so simultaneous workers cannot duplicate delivery.
 * 5. Reconciles UNKNOWN / timed-out provider states before triggering fallback.
 * 6. Rejects expired or consumed OTPs across every channel.
 * 7. Never sends marketing messages without explicit marketingOptIn.
 * 8. Paid SMS fallback is OFF by default and strictly gated by org policy + recipient opt-in.
 */
@Injectable()
export class SmartDeliveryRouter {
  private readonly logger = new Logger('SmartDeliveryRouter');

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueuesService,
    private readonly audit: AuditService,
    private readonly webhooks: WebhooksService,
    private readonly eligibility: WhatsAppEligibilityService,
    private readonly consent: WhatsAppConsentService,
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly ownSim: OwnSimFallbackService,
    private readonly paidSms: PaidSmsFallbackService,
    private readonly reconciliation: DeliveryStatusReconciliationService,
    private readonly costs: ChannelCostTrackingService,
  ) {}

  async getPolicy(organizationId: string): Promise<ChannelPolicyView> {
    if (!organizationId) throw new BadRequestException('Organization context required');
    const row = await this.prisma.channelPolicy.findUnique({ where: { organizationId } });
    if (!row) {
      return { organizationId, ...DEFAULT_CHANNEL_POLICY };
    }
    return {
      organizationId: row.organizationId,
      priorityOrder: row.priorityOrder as DeliveryChannel[],
      fallbackPolicy: row.fallbackPolicy,
      whatsappEnabled: row.whatsappEnabled,
      ownSimFallbackEnabled: row.ownSimFallbackEnabled,
      paidSmsFallbackEnabled: row.paidSmsFallbackEnabled,
      whatsappFallbackTimeoutSec: row.whatsappFallbackTimeoutSec,
      maxDeliveryAttempts: row.maxDeliveryAttempts,
      reconcileBeforeFallback: row.reconcileBeforeFallback,
      requireMarketingOptIn: row.requireMarketingOptIn,
      paidSmsCostMicroUsd: row.paidSmsCostMicroUsd,
      whatsappAuthCostMicroUsd: row.whatsappAuthCostMicroUsd,
      whatsappUtilityCostMicroUsd: row.whatsappUtilityCostMicroUsd,
      whatsappMarketingCostMicroUsd: row.whatsappMarketingCostMicroUsd,
      simGatewayCostMicroUsd: row.simGatewayCostMicroUsd,
      currency: row.currency,
    };
  }

  async updatePolicy(
    organizationId: string,
    input: Partial<{
      fallbackPolicy: FallbackPolicy;
      priorityOrder: DeliveryChannel[];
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
    }>,
    actorUserId: string,
    actorType: 'USER' | 'SUPER_ADMIN' = 'USER',
  ): Promise<ChannelPolicyView> {
    if (!organizationId) throw new BadRequestException('Organization context required');
    const data: Prisma.ChannelPolicyUpdateInput = { updatedByUserId: actorUserId };

    if (input.fallbackPolicy !== undefined) {
      if (!(Object.values(FallbackPolicy) as string[]).includes(input.fallbackPolicy)) {
        throw new BadRequestException('Invalid fallbackPolicy');
      }
      data.fallbackPolicy = input.fallbackPolicy;
    }
    if (input.priorityOrder !== undefined) {
      const valid = input.priorityOrder.every((c) => ['WHATSAPP', 'SIM_GATEWAY', 'PAID_SMS'].includes(c));
      if (!valid || !input.priorityOrder.length) {
        throw new BadRequestException('Invalid priorityOrder');
      }
      data.priorityOrder = input.priorityOrder;
    }
    if (input.whatsappEnabled !== undefined) data.whatsappEnabled = Boolean(input.whatsappEnabled);
    if (input.ownSimFallbackEnabled !== undefined) data.ownSimFallbackEnabled = Boolean(input.ownSimFallbackEnabled);
    if (input.paidSmsFallbackEnabled !== undefined) data.paidSmsFallbackEnabled = Boolean(input.paidSmsFallbackEnabled);
    if (input.reconcileBeforeFallback !== undefined) data.reconcileBeforeFallback = Boolean(input.reconcileBeforeFallback);
    if (input.requireMarketingOptIn !== undefined) data.requireMarketingOptIn = Boolean(input.requireMarketingOptIn);
    if (input.whatsappFallbackTimeoutSec !== undefined) {
      const t = Number(input.whatsappFallbackTimeoutSec);
      if (!Number.isInteger(t) || t < 10 || t > 600) {
        throw new BadRequestException('whatsappFallbackTimeoutSec must be an integer between 10 and 600');
      }
      data.whatsappFallbackTimeoutSec = t;
    }
    if (input.maxDeliveryAttempts !== undefined) {
      const m = Number(input.maxDeliveryAttempts);
      if (!Number.isInteger(m) || m < 1 || m > 5) {
        throw new BadRequestException('maxDeliveryAttempts must be an integer between 1 and 5');
      }
      data.maxDeliveryAttempts = m;
    }
    for (const key of [
      'paidSmsCostMicroUsd',
      'whatsappAuthCostMicroUsd',
      'whatsappUtilityCostMicroUsd',
      'whatsappMarketingCostMicroUsd',
      'simGatewayCostMicroUsd',
    ] as const) {
      if (input[key] !== undefined) {
        const v = Number(input[key]);
        if (!Number.isInteger(v) || v < 0 || v > 10_000_000) {
          throw new BadRequestException(`${key} must be a non-negative integer in micro-USD`);
        }
        (data as any)[key] = v;
      }
    }

    await this.prisma.channelPolicy.upsert({
      where: { organizationId },
      create: {
        organizationId,
        ...DEFAULT_CHANNEL_POLICY,
        ...(data as any),
      },
      update: data,
    });

    await this.audit.record({
      organizationId,
      userId: actorUserId,
      actorType,
      action: actorType === 'SUPER_ADMIN' ? 'admin.channel_policy.update' : 'channel_policy.update',
      entityType: 'ChannelPolicy',
      entityId: organizationId,
      detail: JSON.stringify({
        fallbackPolicy: input.fallbackPolicy,
        whatsappEnabled: input.whatsappEnabled,
        ownSimFallbackEnabled: input.ownSimFallbackEnabled,
        paidSmsFallbackEnabled: input.paidSmsFallbackEnabled,
        timeoutSec: input.whatsappFallbackTimeoutSec,
      }),
    });

    return this.getPolicy(organizationId);
  }

  /**
   * Main entry point for ALL smart-routed OTP, transactional, notification, and marketing requests.
   */
  async dispatch(input: SmartDeliveryDispatchInput) {
    if (!input.organizationId) {
      throw new BadRequestException('Organization context required');
    }
    const recipient = normalizePhone(input.recipient);
    if (!recipient) {
      throw new BadRequestException('Invalid recipient phone number (E.164 expected)');
    }
    if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Message/OTP has already expired and cannot be sent across any channel');
    }

    const idempotencyKey = input.idempotencyKey?.trim() || `auto-${randomHex(12)}`;

    // Idempotency check BEFORE any provider call.
    const existing = await this.prisma.smartDelivery.findUnique({
      where: {
        organizationId_idempotencyKey: {
          organizationId: input.organizationId,
          idempotencyKey,
        },
      },
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
    if (existing) {
      return { smartDelivery: existing, deduplicated: true };
    }

    const policy = await this.getPolicy(input.organizationId);
    const prefs = await this.consent.getPreferences(input.organizationId, recipient);

    // Marketing consent hard gate across ALL channels (availability != marketing consent!).
    if (isMarketingCategory(input.category) && policy.requireMarketingOptIn && !prefs.marketingOptIn) {
      const blocked = await this.createSmartDeliveryRow({
        organizationId: input.organizationId,
        idempotencyKey,
        category: input.category,
        recipient,
        contactId: input.contactId ?? prefs.contactId,
        campaignId: input.campaignId ?? null,
        otpChallengeId: input.otpChallengeId ?? null,
        bodyPreview: maskBodyForCategory(input.category, input.body),
        status: 'SKIPPED',
        providerErrorCode: 'MARKETING_CONSENT_ABSENT',
        providerErrorMessage: 'Marketing consent is required before sending promotional WhatsApp or SMS messages.',
        paidSmsBlockedReason: 'MARKETING_CONSENT_ABSENT',
        segmentCount: estimateSegments(input.body),
        expiresAt: input.expiresAt ?? null,
      });
      await this.audit.record({
        organizationId: input.organizationId,
        userId: input.actorUserId ?? null,
        actorType: input.actorType ?? 'API_KEY',
        action: 'smart_delivery.blocked_marketing_consent',
        entityType: 'SmartDelivery',
        entityId: blocked.id,
        detail: `category=${input.category} recipient=${maskPhone(recipient)}`,
      });
      return { smartDelivery: blocked, deduplicated: false };
    }

    const segCount = estimateSegments(input.body);
    let sd = await this.createSmartDeliveryRow({
      organizationId: input.organizationId,
      idempotencyKey,
      category: input.category,
      recipient,
      contactId: input.contactId ?? prefs.contactId,
      campaignId: input.campaignId ?? null,
      otpChallengeId: input.otpChallengeId ?? null,
      templateName: input.templateName ?? null,
      templateLanguage: input.templateLanguage ?? null,
      bodyPreview: maskBodyForCategory(input.category, input.body),
      status: 'PENDING',
      segmentCount: segCount,
      expiresAt: input.expiresAt ?? null,
    });

    // If concurrent request won unique constraint, return existing without double-sending.
    if (sd.idempotencyKey === idempotencyKey && sd.status !== 'PENDING') {
      return { smartDelivery: sd, deduplicated: true };
    }

    // Atomic CAS claim for initial dispatch.
    const claimed = await this.prisma.smartDelivery.updateMany({
      where: { id: sd.id, status: 'PENDING', claimVersion: sd.claimVersion },
      data: {
        claimVersion: { increment: 1 },
        claimedByWorker: 'router-initial',
        claimedAt: new Date(),
      },
    });
    if (claimed.count !== 1) {
      const latest = await this.prisma.smartDelivery.findUnique({
        where: { id: sd.id },
        include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
      });
      return { smartDelivery: latest ?? sd, deduplicated: true };
    }

    const orderedChannels = resolveChannelOrder(
      policy,
      input.preferredChannel ?? prefs.preferredChannel,
    );
    let attemptNumber = 0;
    let lastFallbackReason: string | null = null;
    let paidSmsBlockedReason: string | null = !policy.paidSmsFallbackEnabled
      ? 'PAID_SMS_FALLBACK_DISABLED_BY_POLICY'
      : !prefs.smsFallbackAllowed
        ? 'SMS_FALLBACK_DISABLED_BY_RECIPIENT'
        : null;

    for (const channel of orderedChannels) {
      if (attemptNumber >= policy.maxDeliveryAttempts) break;

      // Re-check OTP validity & terminal success before each channel attempt.
      if (await this.isOtpConsumedOrExpired(input.otpChallengeId)) {
        sd = await this.markExpired(sd.id, 'OTP_EXPIRED_OR_CONSUMED');
        return { smartDelivery: sd, deduplicated: false };
      }

      if (channel === 'WHATSAPP') {
        const waCheck = this.consent.canSendWhatsApp(
          prefs,
          input.category,
          policy.requireMarketingOptIn,
        );
        if (!waCheck.allowed) {
          attemptNumber++;
          lastFallbackReason = waCheck.reason ?? 'WHATSAPP_NOT_ALLOWED';
          await this.recordAttempt(sd.id, input.organizationId, 'WHATSAPP', attemptNumber, {
            channel: 'WHATSAPP',
            status: 'SKIPPED',
            errorCode: waCheck.reason,
            errorMessage: `WhatsApp skipped: ${waCheck.reason}`,
          }, lastFallbackReason);
          continue;
        }

        attemptNumber++;
        const res = await this.whatsapp.sendMessage({
          to: recipient,
          category: input.category,
          body: input.body,
          otpCode: input.otpCode,
          templateName: input.templateName,
          templateLanguage: input.templateLanguage,
          templateParameters: input.templateParameters,
          idempotencyKey: `${idempotencyKey}:wa:${attemptNumber}`,
        });

        await this.recordAttempt(sd.id, input.organizationId, 'WHATSAPP', attemptNumber, res, lastFallbackReason);

        if (res.status === 'ACCEPTED') {
          // CRITICAL: API accepted != delivered! Schedule reconciliation+fallback after timeout.
          const deadline = new Date(Date.now() + policy.whatsappFallbackTimeoutSec * 1000);
          sd = await this.prisma.smartDelivery.update({
            where: { id: sd.id },
            data: {
              currentChannel: 'WHATSAPP',
              status: 'ACCEPTED',
              providerMessageId: res.providerMessageId ?? null,
              acceptedAt: new Date(),
              fallbackDeadlineAt: deadline,
              paidSmsBlockedReason,
            },
            include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
          });
          // Only enqueue delayed reconciliation/fallback if another channel is permitted.
          if (orderedChannels.some((c) => c !== 'WHATSAPP')) {
            await this.queues.enqueueSmartFallback(sd.id, policy.whatsappFallbackTimeoutSec * 1000);
          }
          await this.webhooks.emit(input.organizationId, 'smart_delivery.whatsapp_accepted', {
            smartDeliveryId: sd.id,
            providerMessageId: res.providerMessageId,
            recipient: maskPhone(recipient),
            fallbackDeadlineAt: deadline.toISOString(),
          });
          return { smartDelivery: sd, deduplicated: false };
        }

        if (res.status === 'UNKNOWN') {
          // Ambiguous timeout/5xx: MUST reconcile BEFORE triggering fallback!
          const deadline = new Date(Date.now() + policy.whatsappFallbackTimeoutSec * 1000);
          sd = await this.prisma.smartDelivery.update({
            where: { id: sd.id },
            data: {
              currentChannel: 'WHATSAPP',
              status: 'UNKNOWN',
              reconciliationRequired: true,
              fallbackDeadlineAt: deadline,
              providerErrorCode: res.errorCode ?? 'WHATSAPP_PROVIDER_TIMEOUT',
              providerErrorMessage: res.errorMessage ?? null,
              paidSmsBlockedReason,
            },
            include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
          });
          await this.queues.enqueueSmartFallback(sd.id, policy.whatsappFallbackTimeoutSec * 1000);
          return { smartDelivery: sd, deduplicated: false };
        }

        // Definite SKIPPED or FAILED: move to next permitted fallback channel.
        lastFallbackReason = res.errorCode ?? 'WHATSAPP_FAILED';
        continue;
      }

      if (channel === 'SIM_GATEWAY') {
        const smsCheck = this.consent.canSendSms(
          prefs,
          input.category,
          policy.requireMarketingOptIn,
          input.skipSuppressionCheck ?? isAuthCategory(input.category),
        );
        if (!smsCheck.allowed) {
          attemptNumber++;
          lastFallbackReason = smsCheck.reason ?? 'SMS_NOT_ALLOWED';
          await this.recordAttempt(sd.id, input.organizationId, 'SIM_GATEWAY', attemptNumber, {
            channel: 'SIM_GATEWAY',
            status: 'SKIPPED',
            errorCode: smsCheck.reason,
          }, lastFallbackReason);
          continue;
        }

        attemptNumber++;
        const simRes = await this.ownSim.send({
          organizationId: input.organizationId,
          smartDeliveryId: sd.id,
          to: recipient,
          body: input.body,
          category: input.category,
          idempotencyKey,
          campaignId: input.campaignId,
          contactId: input.contactId ?? prefs.contactId,
          preferredDeviceId: input.preferredDeviceId,
          createdByApiKeyId: input.createdByApiKeyId,
          actorUserId: input.actorUserId,
          skipSuppressionCheck: input.skipSuppressionCheck ?? isAuthCategory(input.category),
          skipQuotaCheck: input.skipQuotaCheck ?? isAuthCategory(input.category),
        });
        await this.recordAttempt(sd.id, input.organizationId, 'SIM_GATEWAY', attemptNumber, simRes, lastFallbackReason);

        if (simRes.status === 'ACCEPTED' || simRes.status === 'DELIVERED') {
          const actualCost = this.costs.estimateChannelCostMicroUsd(policy, 'SIM_GATEWAY', input.category, segCount);
          const avoided = this.costs.computeAvoidedPaidSmsCostMicroUsd(policy, 'SIM_GATEWAY', input.category, segCount);
          sd = await this.prisma.smartDelivery.update({
            where: { id: sd.id },
            data: {
              currentChannel: 'SIM_GATEWAY',
              finalChannel: simRes.status === 'DELIVERED' ? 'SIM_GATEWAY' : null,
              messageId: simRes.linkedMessageId ?? null,
              status: simRes.status,
              fallbackReason: lastFallbackReason,
              paidSmsBlockedReason,
              acceptedAt: new Date(),
              ...(simRes.status === 'DELIVERED' ? { deliveredAt: new Date(), completedAt: new Date() } : {}),
              estimatedCostMicroUsd: actualCost,
              avoidedSmsCostMicroUsd: avoided,
            },
            include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
          });
          if (simRes.status === 'DELIVERED') {
            await this.consent.recordLastSuccessfulChannel(input.organizationId, recipient, 'SIM_GATEWAY');
          }
          if (input.otpChallengeId) {
            await this.prisma.otpChallenge.update({
              where: { id: input.otpChallengeId },
              data: {
                messageId: simRes.linkedMessageId ?? undefined,
                deliveryChannel: 'SIM_GATEWAY',
                fallbackTriggered: Boolean(lastFallbackReason),
              },
            });
          }
          return { smartDelivery: sd, deduplicated: false };
        }

        lastFallbackReason = simRes.errorCode ?? 'SIM_GATEWAY_FAILED';
        continue;
      }

      if (channel === 'PAID_SMS') {
        if (!policy.paidSmsFallbackEnabled) {
          paidSmsBlockedReason = 'PAID_SMS_FALLBACK_DISABLED_BY_POLICY';
          continue;
        }
        if (!prefs.smsFallbackAllowed) {
          paidSmsBlockedReason = 'SMS_FALLBACK_DISABLED_BY_RECIPIENT';
          attemptNumber++;
          await this.recordAttempt(sd.id, input.organizationId, 'PAID_SMS', attemptNumber, {
            channel: 'PAID_SMS',
            status: 'SKIPPED',
            errorCode: paidSmsBlockedReason,
          }, lastFallbackReason);
          continue;
        }
        const smsCheck = this.consent.canSendSms(
          prefs,
          input.category,
          policy.requireMarketingOptIn,
          input.skipSuppressionCheck ?? isAuthCategory(input.category),
        );
        if (!smsCheck.allowed) {
          paidSmsBlockedReason = smsCheck.reason ?? 'SMS_NOT_ALLOWED';
          continue;
        }

        attemptNumber++;
        const estCost = this.costs.estimateChannelCostMicroUsd(policy, 'PAID_SMS', input.category, segCount);
        const paidRes = await this.paidSms.send({
          to: recipient,
          body: input.body,
          idempotencyKey: `${idempotencyKey}:paid:${attemptNumber}`,
          estimatedCostMicroUsd: estCost,
        });
        await this.recordAttempt(sd.id, input.organizationId, 'PAID_SMS', attemptNumber, paidRes, lastFallbackReason);

        if (paidRes.status === 'ACCEPTED' || paidRes.status === 'UNKNOWN') {
          sd = await this.prisma.smartDelivery.update({
            where: { id: sd.id },
            data: {
              currentChannel: 'PAID_SMS',
              finalChannel: paidRes.status === 'ACCEPTED' ? 'PAID_SMS' : null,
              status: paidRes.status,
              fallbackReason: lastFallbackReason,
              providerMessageId: paidRes.providerMessageId ?? null,
              estimatedCostMicroUsd: paidRes.status === 'ACCEPTED' ? estCost : 0,
              avoidedSmsCostMicroUsd: 0,
              reconciliationRequired: paidRes.status === 'UNKNOWN',
              acceptedAt: paidRes.status === 'ACCEPTED' ? new Date() : null,
            },
            include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
          });
          if (input.otpChallengeId) {
            await this.prisma.otpChallenge.update({
              where: { id: input.otpChallengeId },
              data: { deliveryChannel: 'PAID_SMS', fallbackTriggered: true },
            });
          }
          return { smartDelivery: sd, deduplicated: false };
        }
        lastFallbackReason = paidRes.errorCode ?? 'PAID_SMS_FAILED';
      }
    }

    // No channel could deliver right now.
    sd = await this.prisma.smartDelivery.update({
      where: { id: sd.id },
      data: {
        status: 'FAILED',
        failedAt: new Date(),
        fallbackReason: lastFallbackReason,
        paidSmsBlockedReason,
        providerErrorCode: lastFallbackReason ?? 'NO_DELIVERY_CHANNEL_AVAILABLE',
        providerErrorMessage: 'All permitted delivery channels failed or were skipped.',
      },
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
    return { smartDelivery: sd, deduplicated: false };
  }

  /**
   * Handles official Meta WhatsApp webhook delivery status callbacks atomically.
   * When DELIVERED or READ arrives:
   * - Finalizes SmartDelivery on WHATSAPP
   * - Calculates exact avoided paid SMS cost
   * - Atomically cancels queued SIM fallback messages AND BullMQ fallback job!
   */
  async handleWhatsAppStatusUpdate(input: {
    providerMessageId: string;
    recipientPhone?: string;
    status: 'sent' | 'delivered' | 'read' | 'failed';
    errorCode?: string | null;
    errorMessage?: string | null;
  }) {
    const sd = await this.prisma.smartDelivery.findUnique({
      where: { providerMessageId: input.providerMessageId },
    });
    if (!sd) return { handled: false, reason: 'UNKNOWN_WAMID' };

    const policy = await this.getPolicy(sd.organizationId);
    const now = new Date();

    if (input.status === 'sent') {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ'] } },
        data: { status: 'SENT', sentAt: now },
      });
      return { handled: true, status: 'SENT' };
    }

    if (input.status === 'delivered' || input.status === 'read') {
      const targetStatus: DeliveryAttemptStatus = input.status === 'read' ? 'READ' : 'DELIVERED';
      const actualCost = this.costs.estimateChannelCostMicroUsd(policy, 'WHATSAPP', sd.category, sd.segmentCount);
      const avoidedCost = this.costs.computeAvoidedPaidSmsCostMicroUsd(policy, 'WHATSAPP', sd.category, sd.segmentCount);

      // Atomic transition: winner locks finalChannel=WHATSAPP, preventing any fallback worker claim.
      const updated = await this.prisma.smartDelivery.updateMany({
        where: {
          id: sd.id,
          finalChannel: { notIn: ['PAID_SMS'] },
        },
        data: {
          status: targetStatus,
          currentChannel: 'WHATSAPP',
          finalChannel: 'WHATSAPP',
          deliveredAt: sd.deliveredAt ?? now,
          completedAt: now,
          reconciliationRequired: false,
          reconciledAt: now,
          estimatedCostMicroUsd: actualCost,
          avoidedSmsCostMicroUsd: avoidedCost,
          claimVersion: { increment: 1 },
        },
      });

      // Cancel ALL pending SMS fallback jobs atomically (BullMQ + queued SIM Message rows).
      const [cancelledSimCount] = await Promise.all([
        this.ownSim.cancelPendingForDelivery(sd.organizationId, sd.id),
        this.queues.cancelSmartFallback(sd.id),
      ]);
      if (cancelledSimCount > 0) {
        await this.prisma.smartDelivery.update({
          where: { id: sd.id },
          data: { cancelledFallbackJobs: { increment: cancelledSimCount } },
        });
      }

      // Mark recipient verified WhatsApp-eligible via official webhook confirmation.
      await this.eligibility.markVerifiedEligible(sd.organizationId, sd.recipient, 'META_API_WEBHOOK');
      await this.consent.recordLastSuccessfulChannel(sd.organizationId, sd.recipient, 'WHATSAPP');

      await this.prisma.deliveryAttempt.updateMany({
        where: { smartDeliveryId: sd.id, providerMessageId: input.providerMessageId },
        data: { status: targetStatus, deliveredAt: now, costMicroUsd: actualCost },
      });

      if (sd.otpChallengeId) {
        await this.prisma.otpChallenge.updateMany({
          where: { id: sd.otpChallengeId },
          data: { deliveryChannel: 'WHATSAPP' },
        });
      }

      await this.webhooks.emit(sd.organizationId, 'smart_delivery.whatsapp_delivered', {
        smartDeliveryId: sd.id,
        finalChannel: 'WHATSAPP',
        cancelledFallbackJobs: cancelledSimCount,
        avoidedSmsCostUsd: Number((avoidedCost / 1_000_000).toFixed(4)),
      });

      return {
        handled: updated.count > 0,
        status: targetStatus,
        cancelledFallbackJobs: cancelledSimCount,
        avoidedSmsCostMicroUsd: avoidedCost,
      };
    }

    // FAILED webhook from Meta -> record failure & schedule immediate policy fallback (if not already delivered).
    if (isTerminalSuccess(sd.status)) {
      return { handled: true, ignored: true, status: sd.status };
    }

    await this.prisma.deliveryAttempt.updateMany({
      where: { smartDeliveryId: sd.id, providerMessageId: input.providerMessageId },
      data: {
        status: 'FAILED',
        failedAt: now,
        errorCode: input.errorCode ?? 'META_DELIVERY_FAILED',
        errorMessage: input.errorMessage ?? null,
      },
    });
    await this.prisma.smartDelivery.updateMany({
      where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ', 'EXPIRED'] } },
      data: {
        status: 'FAILED',
        failedAt: now,
        fallbackReason: input.errorCode ?? 'META_DELIVERY_FAILED',
        providerErrorCode: input.errorCode ?? 'META_DELIVERY_FAILED',
        providerErrorMessage: input.errorMessage ?? null,
        reconciliationRequired: false,
      },
    });

    // Error code 131026 = Message undeliverable (recipient not on WhatsApp / unsupported version).
    if (input.errorCode === '131026') {
      await this.eligibility.markIneligible(sd.organizationId, sd.recipient, 'META_131026_UNDELIVERABLE');
    }

    // Trigger immediate fallback worker (still protected by CAS claimVersion!).
    await this.queues.enqueueSmartFallback(sd.id, 0);
    return { handled: true, status: 'FAILED', fallbackScheduled: true };
  }

  /**
   * Worker entry point for delayed timeout or immediate failure fallback.
   * Protected by CAS claimVersion so simultaneous workers can never duplicate delivery.
   */
  async processFallbackJob(smartDeliveryId: string, workerId = 'fallback-worker') {
    const sd = await this.prisma.smartDelivery.findUnique({ where: { id: smartDeliveryId } });
    if (!sd) return { claimed: false, reason: 'NOT_FOUND' };

    if (isTerminalSuccess(sd.status) || sd.finalChannel === 'WHATSAPP') {
      await this.ownSim.cancelPendingForDelivery(sd.organizationId, sd.id);
      return { claimed: false, reason: 'ALREADY_DELIVERED_VIA_WHATSAPP' };
    }
    if (sd.status === 'EXPIRED' || (sd.expiresAt && sd.expiresAt.getTime() <= Date.now())) {
      await this.markExpired(sd.id, 'EXPIRED_BEFORE_FALLBACK');
      return { claimed: false, reason: 'EXPIRED' };
    }
    if (await this.isOtpConsumedOrExpired(sd.otpChallengeId)) {
      await this.markExpired(sd.id, 'OTP_EXPIRED_OR_CONSUMED');
      return { claimed: false, reason: 'OTP_EXPIRED_OR_CONSUMED' };
    }

    const policy = await this.getPolicy(sd.organizationId);

    // Mandatory reconciliation before fallback when status is UNKNOWN or overdue ACCEPTED.
    if (
      policy.reconcileBeforeFallback &&
      (sd.reconciliationRequired || sd.status === 'UNKNOWN' || sd.status === 'ACCEPTED' || sd.status === 'SENT')
    ) {
      const recon = await this.reconciliation.reconcile(sd.id);
      if (recon.outcome === 'DELIVERED' || recon.outcome === 'READ') {
        await this.ownSim.cancelPendingForDelivery(sd.organizationId, sd.id);
        return { claimed: false, reason: 'RECONCILED_AS_DELIVERED' };
      }
      if (!recon.resolved) {
        await this.queues.enqueueSmartFallback(sd.id, 15_000);
        return { claimed: false, reason: 'RECONCILIATION_STILL_PENDING' };
      }
      if (recon.outcome === 'EXPIRED') {
        return { claimed: false, reason: 'EXPIRED' };
      }
    }

    // Re-read & atomically claim via CAS claimVersion.
    const fresh = await this.prisma.smartDelivery.findUnique({ where: { id: sd.id } });
    if (!fresh || isTerminalSuccess(fresh.status) || fresh.finalChannel === 'WHATSAPP') {
      return { claimed: false, reason: 'ALREADY_DELIVERED' };
    }
    const lock = await this.prisma.smartDelivery.updateMany({
      where: {
        id: fresh.id,
        claimVersion: fresh.claimVersion,
        status: { notIn: ['DELIVERED', 'READ', 'EXPIRED', 'CANCELLED'] },
      },
      data: {
        claimVersion: { increment: 1 },
        claimedByWorker: workerId,
        claimedAt: new Date(),
      },
    });
    if (lock.count !== 1) {
      return { claimed: false, reason: 'LOCK_CONTENTION_DEDUPLICATED' };
    }

    const prefs = await this.consent.getPreferences(fresh.organizationId, fresh.recipient);
    const ordered = resolveChannelOrder(policy, prefs.preferredChannel).filter((c) => c !== 'WHATSAPP');
    const existingAttempts = await this.prisma.deliveryAttempt.count({ where: { smartDeliveryId: fresh.id } });
    let attemptNumber = existingAttempts;
    const body = fresh.bodyPreview ?? '';
    const isAuth = isAuthCategory(fresh.category);
    const isRedacted = body.startsWith('[OTP verification message redacted]');

    // Refuse to fabricate or re-emit OTP text (or its redacted placeholder) from DB
    // in delayed workers since plaintext OTPs are never stored at rest.
    if (isAuth || isRedacted || !body.trim()) {
      await this.prisma.smartDelivery.update({
        where: { id: fresh.id },
        data: {
          providerErrorCode: isAuth || isRedacted ? 'OTP_REPLAY_BLOCKED_NO_PLAINTEXT' : 'FALLBACK_BODY_UNAVAILABLE',
          reconciliationRequired: false,
        },
      });
      return {
        claimed: false,
        reason: isAuth || isRedacted ? 'OTP_REPLAY_BLOCKED_NO_PLAINTEXT' : 'FALLBACK_BODY_UNAVAILABLE',
      };
    }

    for (const channel of ordered) {
      if (attemptNumber >= policy.maxDeliveryAttempts) break;
      if (channel === 'SIM_GATEWAY') {
        if (!policy.ownSimFallbackEnabled) continue;
        const smsCheck = this.consent.canSendSms(
          prefs,
          fresh.category,
          policy.requireMarketingOptIn,
          false,
        );
        if (!smsCheck.allowed) {
          attemptNumber++;
          await this.recordAttempt(fresh.id, fresh.organizationId, 'SIM_GATEWAY', attemptNumber, {
            channel: 'SIM_GATEWAY',
            status: 'SKIPPED',
            errorCode: smsCheck.reason ?? 'SMS_NOT_ALLOWED',
          }, fresh.fallbackReason ?? 'WHATSAPP_TIMEOUT');
          continue;
        }
        attemptNumber++;
        const simRes = await this.ownSim.send({
          organizationId: fresh.organizationId,
          smartDeliveryId: fresh.id,
          to: fresh.recipient,
          body,
          category: fresh.category,
          idempotencyKey: `${fresh.idempotencyKey}:fb`,
          campaignId: fresh.campaignId,
          contactId: fresh.contactId,
        });
        await this.recordAttempt(fresh.id, fresh.organizationId, 'SIM_GATEWAY', attemptNumber, simRes, fresh.fallbackReason ?? 'WHATSAPP_TIMEOUT');
        if (simRes.status === 'ACCEPTED' || simRes.status === 'DELIVERED') {
          await this.prisma.smartDelivery.update({
            where: { id: fresh.id },
            data: {
              currentChannel: 'SIM_GATEWAY',
              messageId: simRes.linkedMessageId ?? null,
              status: simRes.status,
              fallbackReason: fresh.fallbackReason ?? 'WHATSAPP_TIMEOUT',
              avoidedSmsCostMicroUsd: this.costs.computeAvoidedPaidSmsCostMicroUsd(policy, 'SIM_GATEWAY', fresh.category, fresh.segmentCount),
            },
          });
          return { claimed: true, channel: 'SIM_GATEWAY', status: simRes.status };
        }
      }
      if (channel === 'PAID_SMS') {
        if (!policy.paidSmsFallbackEnabled || !prefs.smsFallbackAllowed) {
          return { claimed: false, reason: !policy.paidSmsFallbackEnabled ? 'PAID_SMS_FALLBACK_DISABLED_BY_POLICY' : 'SMS_FALLBACK_DISABLED_BY_RECIPIENT' };
        }
        const smsCheck = this.consent.canSendSms(
          prefs,
          fresh.category,
          policy.requireMarketingOptIn,
          false,
        );
        if (!smsCheck.allowed) {
          attemptNumber++;
          await this.recordAttempt(fresh.id, fresh.organizationId, 'PAID_SMS', attemptNumber, {
            channel: 'PAID_SMS',
            status: 'SKIPPED',
            errorCode: smsCheck.reason ?? 'SMS_NOT_ALLOWED',
          }, fresh.fallbackReason ?? 'WHATSAPP_TIMEOUT');
          continue;
        }
        attemptNumber++;
        const estCost = this.costs.estimateChannelCostMicroUsd(policy, 'PAID_SMS', fresh.category, fresh.segmentCount);
        const paidRes = await this.paidSms.send({
          to: fresh.recipient,
          body,
          idempotencyKey: `${fresh.idempotencyKey}:paid-fb:${attemptNumber}`,
          estimatedCostMicroUsd: estCost,
        });
        await this.recordAttempt(fresh.id, fresh.organizationId, 'PAID_SMS', attemptNumber, paidRes, fresh.fallbackReason ?? 'WHATSAPP_TIMEOUT');
        if (paidRes.status === 'ACCEPTED') {
          await this.prisma.smartDelivery.update({
            where: { id: fresh.id },
            data: {
              currentChannel: 'PAID_SMS',
              finalChannel: 'PAID_SMS',
              status: 'ACCEPTED',
              providerMessageId: paidRes.providerMessageId ?? null,
              estimatedCostMicroUsd: estCost,
              avoidedSmsCostMicroUsd: 0,
            },
          });
          return { claimed: true, channel: 'PAID_SMS', status: 'ACCEPTED' };
        }
      }
    }

    return { claimed: true, status: 'NO_FALLBACK_DISPATCHED' };
  }

  /** Syncs SIM gateway Message status updates back into SmartDelivery atomically. */
  async syncSimMessageOutcome(input: {
    organizationId: string;
    smartDeliveryId: string | null;
    status: string;
  }) {
    if (!input.smartDeliveryId) return;
    const sd = await this.prisma.smartDelivery.findFirst({
      where: { id: input.smartDeliveryId, organizationId: input.organizationId },
    });
    if (!sd) return;
    if (sd.finalChannel === 'WHATSAPP' && isTerminalSuccess(sd.status)) return;

    const policy = await this.getPolicy(input.organizationId);
    const now = new Date();
    if (input.status === 'DELIVERED') {
      const actualCost = this.costs.estimateChannelCostMicroUsd(policy, 'SIM_GATEWAY', sd.category, sd.segmentCount);
      const avoidedCost = this.costs.computeAvoidedPaidSmsCostMicroUsd(policy, 'SIM_GATEWAY', sd.category, sd.segmentCount);
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, finalChannel: { not: 'WHATSAPP' } },
        data: {
          currentChannel: 'SIM_GATEWAY',
          finalChannel: 'SIM_GATEWAY',
          status: 'DELIVERED',
          deliveredAt: now,
          completedAt: now,
          estimatedCostMicroUsd: actualCost,
          avoidedSmsCostMicroUsd: avoidedCost,
        },
      });
      await this.consent.recordLastSuccessfulChannel(input.organizationId, sd.recipient, 'SIM_GATEWAY');
      await this.prisma.deliveryAttempt.updateMany({
        where: { smartDeliveryId: sd.id, channel: 'SIM_GATEWAY' },
        data: { status: 'DELIVERED', deliveredAt: now, costMicroUsd: actualCost },
      });
    } else if (input.status === 'SENT') {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ'] } },
        data: { currentChannel: 'SIM_GATEWAY', status: 'SENT', sentAt: now },
      });
    } else if (input.status === 'FAILED') {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ'] } },
        data: { status: 'FAILED', failedAt: now, fallbackReason: 'SIM_GATEWAY_FAILED' },
      });
    }
  }

  async listDeliveries(
    organizationId: string,
    filter: {
      campaignId?: string;
      recipient?: string;
      category?: MessageCategory;
      channel?: DeliveryChannel;
      from?: Date;
      to?: Date;
      take: number;
      skip: number;
    },
  ) {
    const where: Prisma.SmartDeliveryWhereInput = { organizationId };
    if (filter.campaignId) where.campaignId = filter.campaignId;
    if (filter.recipient) where.recipient = { contains: filter.recipient.trim() };
    if (filter.category) where.category = filter.category;
    if (filter.channel) {
      where.OR = [{ finalChannel: filter.channel }, { currentChannel: filter.channel }];
    }
    if (filter.from || filter.to) {
      where.createdAt = {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      };
    }
    return this.prisma.smartDelivery.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: filter.take,
      skip: filter.skip,
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
  }

  async getDelivery(organizationId: string, id: string) {
    const row = await this.prisma.smartDelivery.findFirst({
      where: { id, organizationId },
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
    if (!row) throw new NotFoundException('SmartDelivery record not found');
    return row;
  }

  private async isOtpConsumedOrExpired(otpChallengeId?: string | null): Promise<boolean> {
    if (!otpChallengeId) return false;
    const challenge = await this.prisma.otpChallenge.findUnique({ where: { id: otpChallengeId } });
    if (!challenge) return false;
    if (challenge.status !== 'DISPATCHED') return true;
    return challenge.expiresAt.getTime() <= Date.now();
  }

  private async markExpired(smartDeliveryId: string, reason: string) {
    return this.prisma.smartDelivery.update({
      where: { id: smartDeliveryId },
      data: {
        status: 'EXPIRED',
        providerErrorCode: reason,
        reconciliationRequired: false,
        completedAt: new Date(),
      },
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
  }

  private async createSmartDeliveryRow(data: Prisma.SmartDeliveryUncheckedCreateInput) {
    try {
      return await this.prisma.smartDelivery.create({
        data,
        include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
      });
    } catch (err) {
      if (err instanceof PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await this.prisma.smartDelivery.findUnique({
          where: {
            organizationId_idempotencyKey: {
              organizationId: data.organizationId,
              idempotencyKey: data.idempotencyKey,
            },
          },
          include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
        });
        if (existing) return existing;
      }
      throw err;
    }
  }

  private async recordAttempt(
    smartDeliveryId: string,
    organizationId: string,
    channel: DeliveryChannel,
    attemptNumber: number,
    res: ChannelAttemptResult,
    fallbackReason: string | null,
  ) {
    const now = new Date();
    await this.prisma.deliveryAttempt.create({
      data: {
        smartDeliveryId,
        organizationId,
        channel,
        attemptNumber,
        status: res.status,
        providerMessageId: res.providerMessageId ?? null,
        fallbackReason,
        costMicroUsd: res.costMicroUsd ?? 0,
        errorCode: res.errorCode ?? null,
        errorMessage: res.errorMessage ?? null,
        metadata: (res.metadata ?? undefined) as any,
        acceptedAt: res.status === 'ACCEPTED' || res.status === 'DELIVERED' ? now : null,
        deliveredAt: res.status === 'DELIVERED' ? now : null,
        failedAt: res.status === 'FAILED' ? now : null,
      },
    });
  }
}
