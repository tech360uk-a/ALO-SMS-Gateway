import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DeliveryChannel,
  DeliveryMessageType,
  MessageStatus,
  OtpStatus,
  SmartDeliveryStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { estimateSegments, maskPhone, normalizePhone } from '../common/security';
import { OtpPrivacyService } from '../common/otp-privacy.service';
import { OTP_DELIVERY_PLACEHOLDER } from '../common/otp-privacy';
import {
  DELIVERY_STORE,
  DeliveryPolicySnapshot,
  DeliveryRecord,
  DeliveryStore,
  DuplicateDeliveryError,
} from './delivery.types';
import { DeliveryPolicyService } from './delivery-policy.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';
import { OwnSimFallbackService } from './own-sim-fallback.service';
import { PaidSmsFallbackService } from './paid-sms-fallback.service';
import { DeliveryStatusReconciliationService } from './delivery-status-reconciliation.service';

export interface SmartDeliveryRouteInput {
  organizationId: string;
  to: string;
  body: string;
  kind?: 'SMS' | 'OTP';
  messageType?: DeliveryMessageType;
  idempotencyKey?: string | null;
  otpChallengeId?: string | null;
  otpCode?: string | null;
  campaignId?: string | null;
  contactId?: string | null;
  createdByApiKeyId?: string | null;
  actorUserId?: string | null;
  skipSuppressionCheck?: boolean;
  skipQuotaCheck?: boolean;
  preferredDeviceId?: string | null;
  whatsappTemplateComponents?: Array<Record<string, unknown>>;
}

@Injectable()
export class SmartDeliveryRouter {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_STORE) private readonly store: DeliveryStore,
    private readonly policies: DeliveryPolicyService,
    private readonly consent: WhatsAppConsentService,
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly ownSim: OwnSimFallbackService,
    private readonly paidSms: PaidSmsFallbackService,
    private readonly reconciliation: DeliveryStatusReconciliationService,
    private readonly otpPrivacy: OtpPrivacyService,
    private readonly audit: AuditService,
    private readonly webhooks: WebhooksService,
  ) {}

  private response(delivery: DeliveryRecord) {
    const messageId = delivery.messageId ?? delivery.id;
    return {
      ...delivery,
      id: messageId,
      requestId: delivery.id,
      messageId,
      status: delivery.message?.status ?? MessageStatus.QUEUED,
      deliveryStatus: delivery.status,
      channel: delivery.activeChannel ?? delivery.attempts.at(-1)?.channel ?? null,
    };
  }

  private async organization(organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required: link an organization or pass x-organization-id header');
    }
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      include: { plan: true },
    });
    if (!org?.isActive) throw new ForbiddenException('Organization is not active');
    return org;
  }

  private async assertOtpActive(
    organizationId: string,
    challengeId: string | null | undefined,
    recipient: string,
  ) {
    if (!challengeId) return null;
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { id: challengeId, organizationId },
      select: { id: true, status: true, expiresAt: true, recipient: true, channel: true },
    });
    if (!challenge) throw new NotFoundException('OTP challenge not found in this organization');
    if (challenge.channel !== 'sms' || normalizePhone(challenge.recipient) !== normalizePhone(recipient)) {
      throw new BadRequestException('OTP challenge recipient or channel does not match the delivery');
    }
    if (challenge.status !== OtpStatus.DISPATCHED || challenge.expiresAt.getTime() <= Date.now()) {
      throw new ConflictException('OTP is expired, consumed, or no longer active');
    }
    return challenge;
  }

  private async assertQuota(delivery: DeliveryRecord, skipQuotaCheck = false): Promise<void> {
    if (skipQuotaCheck || delivery.messageType === 'OTP') return;
    const org = await this.prisma.organization.findUnique({
      where: { id: delivery.organizationId },
      include: { plan: true },
    });
    const quota = org?.plan?.monthlySmsQuota ?? 1000;
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const used = await this.prisma.message.count({
      where: {
        organizationId: delivery.organizationId,
        kind: 'SMS',
        createdAt: { gte: monthStart },
        ...(delivery.messageId ? { id: { not: delivery.messageId } } : {}),
      },
    });
    if (used >= quota) throw new ForbiddenException('Monthly SMS quota exceeded for this plan');
  }

  private async recipientSnapshot(delivery: DeliveryRecord) {
    return this.prisma.recipientChannel.findUnique({
      where: { organizationId_phone: { organizationId: delivery.organizationId, phone: delivery.recipient } },
      select: {
        whatsappEligible: true,
        whatsappVerifiedAt: true,
        whatsappOptIn: true,
        marketingOptIn: true,
        smsFallbackAllowed: true,
        whatsappServiceWindowUntil: true,
      },
    });
  }

  private async marketingConsentValid(delivery: DeliveryRecord, recipient?: any): Promise<boolean> {
    if (delivery.messageType !== DeliveryMessageType.MARKETING) return true;
    const current = recipient ?? await this.recipientSnapshot(delivery);
    if (!current?.marketingOptIn) return false;
    if (delivery.contactId) {
      const contact = await this.prisma.contact.findFirst({
        where: { id: delivery.contactId, organizationId: delivery.organizationId },
        select: { marketingConsentStatus: true },
      });
      if (contact?.marketingConsentStatus !== 'OPTED_IN') return false;
    }
    return true;
  }

  private async recipientCanUseSms(delivery: DeliveryRecord): Promise<boolean> {
    const recipient = await this.recipientSnapshot(delivery);
    if (recipient?.smsFallbackAllowed === false) return false;
    if (delivery.messageType !== DeliveryMessageType.OTP) {
      const suppression = await this.prisma.suppression.findUnique({
        where: { organizationId_recipient: { organizationId: delivery.organizationId, recipient: delivery.recipient } },
        select: { isActive: true },
      });
      if (suppression?.isActive) return false;
    }
    return true;
  }

  private async otpCodeForFallback(delivery: DeliveryRecord, supplied?: string | null): Promise<string | null> {
    if (delivery.messageType !== DeliveryMessageType.OTP) return supplied ?? null;
    // Never trust an OTP code supplied by an API caller. The challenge was
    // sealed by OtpDeliveryService and linked to this message by the store.
    if (!delivery.messageId) return null;
    return this.otpPrivacy.codeForMessage(delivery.messageId);
  }

  private scheduleReconciliation(deliveryId: string, timeoutSeconds: number): void {
    const timer = setTimeout(() => {
      void this.reconcileAndMaybeFallback(deliveryId).catch(() => undefined);
    }, Math.max(30, timeoutSeconds) * 1000);
    timer.unref();
  }

  async route(input: SmartDeliveryRouteInput) {
    const org = await this.organization(input.organizationId);
    const to = normalizePhone(input.to);
    if (!to) throw new BadRequestException('Invalid recipient phone number (E.164 expected)');
    const body = (input.body ?? '').trim();
    if (!body) throw new BadRequestException('Message body is required');
    if (body.length > 5000) throw new BadRequestException('Message body too long');
    const messageType = input.messageType ?? (input.kind === 'OTP' ? DeliveryMessageType.OTP : DeliveryMessageType.SMS);
    const kind = messageType === DeliveryMessageType.OTP ? 'OTP' : 'SMS';
    if (messageType === DeliveryMessageType.OTP && !input.otpChallengeId) {
      throw new BadRequestException('OTP delivery requires a server-created OTP challenge');
    }
    if (messageType !== DeliveryMessageType.OTP && input.otpChallengeId) {
      throw new BadRequestException('A non-OTP delivery cannot link an OTP challenge');
    }
    await this.assertOtpActive(input.organizationId, input.otpChallengeId, to);

    let contact: any = null;
    if (input.contactId) {
      contact = await this.prisma.contact.findFirst({
        where: { id: input.contactId, organizationId: input.organizationId },
      });
      if (!contact) throw new NotFoundException('Contact not found');
      if (normalizePhone(contact.phone) !== to) throw new BadRequestException('Recipient does not match the contact');
      if (contact.consentStatus === 'OPTED_OUT') throw new BadRequestException('Contact has opted out');
      // Transactional contact messages retain the existing explicit SMS consent
      // requirement. Promotional messages use the independent marketing
      // consent fields below; WhatsApp eligibility is never a substitute.
      if (messageType !== DeliveryMessageType.MARKETING && contact.consentStatus !== 'OPTED_IN') {
        throw new BadRequestException('Contact has not explicitly opted in');
      }
    }
    if (input.campaignId) {
      const campaign = await this.prisma.campaign.findFirst({
        where: { id: input.campaignId, organizationId: input.organizationId },
        select: { status: true, isMarketing: true },
      });
      if (!campaign || !['DRAFT', 'SCHEDULED', 'RUNNING', 'PAUSED'].includes(campaign.status)) {
        throw new ConflictException('Campaign is not eligible for messages');
      }
      if (campaign.isMarketing && messageType !== DeliveryMessageType.MARKETING) {
        throw new BadRequestException('Marketing campaign messages must use MARKETING delivery type');
      }
    }

    const recipient = await this.consent.ensure(input.organizationId, to, input.contactId);
    if (messageType === DeliveryMessageType.MARKETING &&
        (!recipient.marketingOptIn || (contact && contact.marketingConsentStatus !== 'OPTED_IN'))) {
      throw new BadRequestException('Marketing WhatsApp/SMS requires explicit marketing consent');
    }
    if (!input.skipSuppressionCheck && messageType !== DeliveryMessageType.OTP) {
      const suppression = await this.prisma.suppression.findUnique({
        where: { organizationId_recipient: { organizationId: input.organizationId, recipient: to } },
        select: { isActive: true },
      });
      if (suppression?.isActive) throw new BadRequestException('Recipient has opted out (suppressed)');
    }

    if (input.idempotencyKey) {
      const existing = await this.store.findByIdempotency(input.organizationId, input.idempotencyKey);
      if (existing) return this.response(existing);
      // Preserve idempotency for messages created before the smart router was
      // introduced; never create a second logical delivery for the same key.
      const legacy = await this.prisma.message.findUnique({
        where: { organizationId_idempotencyKey: { organizationId: input.organizationId, idempotencyKey: input.idempotencyKey } },
      });
      if (legacy && !legacy.deliveryBlocked) {
        return { ...legacy, requestId: legacy.id, messageId: legacy.id, deliveryStatus: legacy.status };
      }
    }

    const policy = await this.policies.get(input.organizationId) as DeliveryPolicySnapshot;
    const whatsappAllowed = policy.whatsappEnabled && Boolean(
      recipient.whatsappEligible && recipient.whatsappVerifiedAt && recipient.whatsappOptIn,
    );
    let delivery: DeliveryRecord;
    try {
      delivery = await this.store.create({
        organizationId: input.organizationId,
        recipient: to,
        messageType,
        idempotencyKey: input.idempotencyKey ?? null,
        otpChallengeId: input.otpChallengeId ?? null,
        campaignId: input.campaignId ?? null,
        contactId: input.contactId ?? null,
        expiresAt: input.otpChallengeId ? (await this.prisma.otpChallenge.findFirst({
          where: { id: input.otpChallengeId, organizationId: input.organizationId },
          select: { expiresAt: true },
        }))?.expiresAt ?? null : null,
        initialChannel: whatsappAllowed ? DeliveryChannel.WHATSAPP : null,
        initialStatus: SmartDeliveryStatus.PENDING,
        message: {
          to,
          body: kind === 'OTP' ? OTP_DELIVERY_PLACEHOLDER : body,
          kind,
          segmentCount: estimateSegments(body),
          createdByApiKeyId: input.createdByApiKeyId ?? null,
        },
      });
    } catch (error) {
      if (error instanceof DuplicateDeliveryError) {
        const byKey = input.idempotencyKey
          ? await this.store.findByIdempotency(input.organizationId, input.idempotencyKey)
          : null;
        if (byKey) return this.response(byKey);
        if (input.otpChallengeId) {
          const linked = await this.prisma.smartDelivery.findFirst({
            where: { organizationId: input.organizationId, otpChallengeId: input.otpChallengeId },
            select: { id: true },
          });
          const existing = linked ? await this.store.findById(linked.id) : null;
          if (existing) return this.response(existing);
        }
      }
      throw error;
    }

    await this.webhooks.emit(input.organizationId, 'message.accepted', {
      messageId: delivery.messageId,
      deliveryId: delivery.id,
      to,
      status: delivery.status,
      channel: delivery.activeChannel,
    }).catch(() => undefined);

    if (whatsappAllowed) return this.sendWhatsApp(delivery, input, recipient.whatsappServiceWindowUntil, policy);
    return this.fallback(delivery, 'WHATSAPP_NOT_ELIGIBLE_OR_NOT_CONSENTED', input, policy);
  }

  private async sendWhatsApp(
    delivery: DeliveryRecord,
    input: SmartDeliveryRouteInput,
    serviceWindowUntil: Date | null,
    policy: DeliveryPolicySnapshot,
  ) {
    const currentRecipient = await this.recipientSnapshot(delivery);
    const marketingValid = await this.marketingConsentValid(delivery, currentRecipient);
    const whatsappStillAllowed = policy.whatsappEnabled && Boolean(
      currentRecipient?.whatsappEligible && currentRecipient.whatsappVerifiedAt &&
      currentRecipient.whatsappOptIn,
    );
    if (!whatsappStillAllowed || !marketingValid) {
      const updated = await this.store.markWhatsAppFailed(
        delivery.id,
        marketingValid ? 'WHATSAPP_CONSENT_REVOKED' : 'MARKETING_CONSENT_REVOKED',
        false,
      );
      return this.fallback(updated ?? delivery, 'WHATSAPP_CONSENT_REVOKED', input, policy);
    }
    serviceWindowUntil = currentRecipient?.whatsappServiceWindowUntil ?? null;
    const otp = delivery.messageType === DeliveryMessageType.OTP;
    const otpCode = otp ? await this.otpCodeForFallback(delivery) : null;
    if (otp && !otpCode) {
      const failed = await this.store.failDelivery(delivery.id, 'OTP_DELIVERY_PAYLOAD_UNAVAILABLE');
      return this.response(failed ?? delivery);
    }
    const body = otp && otpCode ? `Your verification code is ${otpCode}. It expires in 10 minutes.` : input.body;
    const components = otpCode ? [{
      type: 'body',
      parameters: [{ type: 'text', text: otpCode }],
    }] : input.whatsappTemplateComponents;
    const result = await this.whatsapp.send({
      to: delivery.recipient,
      body,
      templateName: policy.whatsappTemplateName,
      templateLanguage: policy.whatsappTemplateLanguage,
      templateComponents: components,
      serviceWindowUntil,
      otp,
      requireTemplate: otp || delivery.messageType === DeliveryMessageType.MARKETING,
    });
    if (result.status === 'ACCEPTED' && result.providerMessageId) {
      const updated = await this.store.markWhatsAppAccepted(delivery.id, result.providerMessageId, result.costCents);
      this.scheduleReconciliation(delivery.id, policy.fallbackTimeoutSeconds);
      await this.webhooks.emit(delivery.organizationId, 'message.sending', {
        messageId: delivery.messageId,
        deliveryId: delivery.id,
        channel: DeliveryChannel.WHATSAPP,
        providerMessageId: result.providerMessageId,
      }).catch(() => undefined);
      return this.response(updated ?? delivery);
    }
    if (result.status === 'UNKNOWN') {
      const updated = await this.store.markWhatsAppFailed(delivery.id, result.reason, true, result.providerMessageId, result.costCents);
      this.scheduleReconciliation(delivery.id, policy.fallbackTimeoutSeconds);
      return this.response(updated ?? delivery);
    }
    const updated = await this.store.markWhatsAppFailed(delivery.id, result.reason, false, result.providerMessageId, result.costCents);
    return this.fallback(updated ?? delivery, result.reason, input, policy);
  }

  private async fallback(
    initial: DeliveryRecord,
    reason: string,
    input: Pick<SmartDeliveryRouteInput, 'otpCode'>,
    policy: DeliveryPolicySnapshot,
  ): Promise<ReturnType<SmartDeliveryRouter['response']>> {
    let delivery = await this.store.findById(initial.id) ?? initial;
    if (delivery.status === SmartDeliveryStatus.DELIVERED || delivery.message?.deliveryBlocked) {
      return this.response(delivery);
    }
    const currentRecipient = await this.recipientSnapshot(delivery);
    if (!(await this.marketingConsentValid(delivery, currentRecipient))) {
      const failed = await this.store.failDelivery(delivery.id, 'MARKETING_CONSENT_REVOKED');
      return this.response(failed ?? delivery);
    }
    if (!policy.smsFallbackAllowed || !(await this.recipientCanUseSms(delivery))) {
      const failed = await this.store.failDelivery(delivery.id, 'SMS_FALLBACK_DISABLED');
      return this.response(failed ?? delivery);
    }
    if (delivery.messageType === DeliveryMessageType.OTP &&
        !(await this.otpCodeForFallback(delivery))) {
      const failed = await this.store.failDelivery(delivery.id, 'OTP_DELIVERY_PAYLOAD_UNAVAILABLE');
      return this.response(failed ?? delivery);
    }
    const priority = String(policy.channelPriority ?? 'WHATSAPP,OWN_SIM,PAID_SMS')
      .toUpperCase().split(',').map((value) => value.trim());
    // Policy validation permits only WhatsApp-first orders with own SIM before
    // paid SMS. Filtering by both priority and enablement keeps a stale or
    // hand-edited row from enabling an unauthorized channel.
    const channels = [
      ...(policy.ownSimEnabled && priority.includes(DeliveryChannel.OWN_SIM) ? [DeliveryChannel.OWN_SIM] : []),
      ...(policy.paidSmsEnabled && priority.includes(DeliveryChannel.PAID_SMS) ? [DeliveryChannel.PAID_SMS] : []),
    ];
    for (const channel of channels) {
      delivery = await this.store.findById(delivery.id) ?? delivery;
      if (delivery.status === SmartDeliveryStatus.DELIVERED || delivery.message?.deliveryBlocked) {
        return this.response(delivery);
      }
      const fallbackAttempts = delivery.attempts.filter((attempt) => attempt.channel !== DeliveryChannel.WHATSAPP).length;
      if (fallbackAttempts >= policy.maxDeliveryAttempts) break;
      await this.assertQuota(delivery);
      const claimed = await this.store.claimFallback(
        delivery.id,
        channel,
        reason,
        policy.allowUnknownFallback,
      );
      if (!claimed) {
        delivery = await this.store.findById(delivery.id) ?? delivery;
        if (delivery.status === SmartDeliveryStatus.DELIVERED) return this.response(delivery);
        continue;
      }
      const otpCode = await this.otpCodeForFallback(claimed, input.otpCode);
      const result = channel === DeliveryChannel.OWN_SIM
        ? await this.ownSim.send(claimed, policy)
        : await this.paidSms.send(claimed, policy, otpCode);
      if (result.status === 'UNAVAILABLE') {
        await this.store.releaseFallback(claimed.id, channel, result.reason);
        continue;
      }
      if (result.status === 'QUEUED' || result.status === 'ACCEPTED' || result.status === 'DELIVERED') {
        const updated = await this.store.findById(claimed.id);
        await this.webhooks.emit(delivery.organizationId, result.status === 'DELIVERED' ? 'message.delivered' : 'message.sent', {
          messageId: claimed.messageId,
          deliveryId: claimed.id,
          channel,
          status: result.status,
        }).catch(() => undefined);
        return this.response(updated ?? claimed);
      }
      if (result.status === 'UNKNOWN') {
        const updated = await this.store.findById(claimed.id);
        return this.response(updated ?? claimed);
      }
      // A confirmed own-SIM failure may release its claim and try the next
      // configured channel. Unknown outcomes never trigger another channel.
      await this.store.releaseFallback(claimed.id, channel, result.reason);
    }
    const failed = await this.store.failDelivery(delivery.id, reason);
    return this.response(failed ?? delivery);
  }

  async reconcileAndMaybeFallback(deliveryId: string): Promise<DeliveryRecord | null> {
    const result = await this.reconciliation.reconcile(deliveryId);
    const delivery = result.delivery;
    if (!delivery || delivery.status !== SmartDeliveryStatus.WHATSAPP_UNKNOWN) return delivery;
    const policy = await this.policies.get(delivery.organizationId) as DeliveryPolicySnapshot;
    if (!policy.allowUnknownFallback) return delivery;
    const otpCode = await this.otpCodeForFallback(delivery);
    const routed = await this.fallback(delivery, 'WHATSAPP_UNKNOWN_RECONCILED', { otpCode }, policy);
    return this.store.findById(deliveryId);
  }

  async handleWhatsAppStatus(
    providerMessageId: string,
    status: 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN',
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    const delivery = await this.reconciliation.handleProviderStatus(providerMessageId, status, costCents);
    if (!delivery) return null;
    if (status === 'DELIVERED') {
      await this.webhooks.emit(delivery.organizationId, 'message.delivered', {
        messageId: delivery.messageId,
        deliveryId: delivery.id,
        channel: DeliveryChannel.WHATSAPP,
        providerMessageId,
      }).catch(() => undefined);
      await this.audit.record({
        organizationId: delivery.organizationId,
        actorType: 'SYSTEM',
        action: 'delivery.whatsapp.delivered',
        entityType: 'SmartDelivery',
        entityId: delivery.id,
        detail: `channel=WHATSAPP messageId=${delivery.messageId ?? ''}`,
      });
      return delivery;
    }
    if (status === 'FAILED') {
      const policy = await this.policies.get(delivery.organizationId) as DeliveryPolicySnapshot;
      const otpCode = await this.otpCodeForFallback(delivery);
      await this.fallback(delivery, 'WHATSAPP_PROVIDER_REPORTED_FAILURE', { otpCode }, policy);
    }
    if (status === 'UNKNOWN') {
      const policy = await this.policies.get(delivery.organizationId) as DeliveryPolicySnapshot;
      this.scheduleReconciliation(delivery.id, policy.fallbackTimeoutSeconds);
    }
    return delivery;
  }

  /** Cancel one message and its linked delivery attempt(s), including legacy rows. */
  async cancelMessage(organizationId: string, messageId: string, reason: string): Promise<boolean> {
    const linked = await this.prisma.smartDelivery.findFirst({
      where: { organizationId, messageId },
      select: { id: true },
    });
    if (linked) {
      const cancelled = await this.store.cancelPending(linked.id, reason);
      return cancelled?.status === SmartDeliveryStatus.CANCELLED;
    }
    const updated = await this.prisma.message.updateMany({
      where: {
        id: messageId,
        organizationId,
        deliveryBlocked: false,
        status: { in: ['QUEUED', 'ACCEPTED', 'ASSIGNED', 'SENDING'] },
      },
      data: {
        status: MessageStatus.FAILED,
        failedAt: new Date(),
        deliveryBlocked: true,
        assignedDeviceId: null,
        assignedAt: null,
        errorCode: reason.slice(0, 200),
        errorMessage: reason.slice(0, 500),
      },
    });
    return updated.count === 1;
  }

  async cancelRecipient(organizationId: string, phone: string, reason: string): Promise<void> {
    const deliveries = await this.store.list(organizationId, { recipient: phone });
    for (const delivery of deliveries) {
      if (delivery.status === SmartDeliveryStatus.DELIVERED ||
          delivery.status === SmartDeliveryStatus.CANCELLED) continue;
      await this.store.cancelPending(delivery.id, reason);
    }
    await this.prisma.message.updateMany({
      where: {
        organizationId,
        to: phone,
        deliveryBlocked: false,
        status: { in: ['QUEUED', 'ACCEPTED', 'ASSIGNED', 'SENDING'] },
      },
      data: {
        status: MessageStatus.FAILED,
        failedAt: new Date(),
        deliveryBlocked: true,
        assignedDeviceId: null,
        assignedAt: null,
        errorCode: reason.slice(0, 200),
        errorMessage: reason.slice(0, 500),
      },
    });
    // UNKNOWN means the radio/provider outcome is uncertain. Block any later
    // device action but do not rewrite that outcome as a confirmed failure.
    await this.prisma.message.updateMany({
      where: { organizationId, to: phone, deliveryBlocked: false, status: 'UNKNOWN' },
      data: {
        deliveryBlocked: true,
        assignedDeviceId: null,
        assignedAt: null,
        errorCode: reason.slice(0, 200),
        errorMessage: reason.slice(0, 500),
      },
    });
  }

  async cancelCampaign(organizationId: string, campaignId: string): Promise<void> {
    const deliveries = await this.store.list(organizationId, { campaignId });
    for (const delivery of deliveries) {
      if (delivery.status === SmartDeliveryStatus.DELIVERED || delivery.status === SmartDeliveryStatus.CANCELLED) continue;
      await this.store.cancelPending(delivery.id, 'CAMPAIGN_CANCELLED');
    }
  }

  async handleOwnSimStatus(
    messageId: string,
    status: MessageStatus,
    channel: DeliveryChannel = DeliveryChannel.OWN_SIM,
    attemptId?: string,
  ): Promise<DeliveryRecord | null> {
    const updated = await this.reconciliation.recordOwnSimStatus(messageId, status, channel, attemptId);
    if (!updated || status !== MessageStatus.FAILED) return updated;
    const policy = await this.policies.get(updated.organizationId) as DeliveryPolicySnapshot;
    const otpCode = await this.otpCodeForFallback(updated);
    await this.fallback(updated, 'OWN_SIM_DELIVERY_FAILED', { otpCode }, policy);
    return this.store.findById(updated.id);
  }
}
