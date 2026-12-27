import { BadRequestException, Injectable } from '@nestjs/common';
import { ConsentStatus, DeliveryChannel, MessageCategory } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizePhone, maskPhone } from '../common/security';
import { AuditService } from '../audit/audit.service';
import { isMarketingCategory } from './types';

export interface RecipientChannelPreferences {
  phone: string;
  contactId: string | null;
  whatsappEligible: boolean;
  whatsappVerifiedAt: Date | null;
  whatsappOptIn: boolean;
  whatsappOptInAt: Date | null;
  whatsappOptOutAt: Date | null;
  marketingOptIn: boolean;
  marketingOptInAt: Date | null;
  consentStatus: ConsentStatus;
  preferredChannel: DeliveryChannel | null;
  smsFallbackAllowed: boolean;
  lastSuccessfulChannel: DeliveryChannel | null;
  suppressed: boolean;
}

/**
 * Separates WhatsApp availability/eligibility from transactional consent and marketing consent.
 * Availability NEVER implies opt-in or marketing consent.
 */
@Injectable()
export class WhatsAppConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getPreferences(organizationId: string, rawPhone: string): Promise<RecipientChannelPreferences> {
    const phone = normalizePhone(rawPhone);
    if (!phone) throw new BadRequestException('Invalid phone number (E.164 expected)');
    const [contact, suppression] = await Promise.all([
      this.prisma.contact.findUnique({
        where: { organizationId_phone: { organizationId, phone } },
      }),
      this.prisma.suppression.findUnique({
        where: { organizationId_recipient: { organizationId, recipient: phone } },
      }),
    ]);

    return {
      phone,
      contactId: contact?.id ?? null,
      whatsappEligible: contact?.whatsappEligible ?? false,
      whatsappVerifiedAt: contact?.whatsappVerifiedAt ?? null,
      whatsappOptIn: contact?.whatsappOptIn ?? false,
      whatsappOptInAt: contact?.whatsappOptInAt ?? null,
      whatsappOptOutAt: contact?.whatsappOptOutAt ?? null,
      marketingOptIn: contact?.marketingOptIn ?? false,
      marketingOptInAt: contact?.marketingOptInAt ?? null,
      consentStatus: contact?.consentStatus ?? 'UNKNOWN',
      preferredChannel: contact?.preferredChannel ?? null,
      smsFallbackAllowed: contact?.smsFallbackAllowed ?? true,
      lastSuccessfulChannel: contact?.lastSuccessfulChannel ?? null,
      suppressed: !!suppression?.isActive,
    };
  }

  canSendWhatsApp(
    prefs: RecipientChannelPreferences,
    category: MessageCategory,
    requireMarketingOptIn: boolean,
  ): { allowed: boolean; reason?: string } {
    if (!prefs.whatsappEligible) {
      return { allowed: false, reason: 'WHATSAPP_NOT_ELIGIBLE' };
    }
    if (prefs.whatsappOptOutAt && (!prefs.whatsappOptInAt || prefs.whatsappOptOutAt >= prefs.whatsappOptInAt)) {
      return { allowed: false, reason: 'WHATSAPP_OPTED_OUT' };
    }
    if (!prefs.whatsappOptIn) {
      return { allowed: false, reason: 'WHATSAPP_CONSENT_ABSENT' };
    }
    if (isMarketingCategory(category) && requireMarketingOptIn && !prefs.marketingOptIn) {
      return { allowed: false, reason: 'MARKETING_CONSENT_ABSENT' };
    }
    return { allowed: true };
  }

  canSendSms(
    prefs: RecipientChannelPreferences,
    category: MessageCategory,
    requireMarketingOptIn: boolean,
    skipSuppressionCheck = false,
  ): { allowed: boolean; reason?: string } {
    if (!skipSuppressionCheck && (prefs.suppressed || prefs.consentStatus === 'OPTED_OUT')) {
      return { allowed: false, reason: 'SMS_SUPPRESSED_OR_OPTED_OUT' };
    }
    if (isMarketingCategory(category) && requireMarketingOptIn && !prefs.marketingOptIn) {
      return { allowed: false, reason: 'MARKETING_CONSENT_ABSENT' };
    }
    return { allowed: true };
  }

  async updatePreferences(
    organizationId: string,
    rawPhone: string,
    input: {
      whatsappOptIn?: boolean;
      marketingOptIn?: boolean;
      whatsappEligible?: boolean;
      whatsappEligibilitySource?: string;
      preferredChannel?: DeliveryChannel | null;
      smsFallbackAllowed?: boolean;
      note?: string;
    },
    actorUserId: string | null,
    actorType: 'USER' | 'API_KEY' | 'SYSTEM' = 'USER',
  ) {
    const phone = normalizePhone(rawPhone);
    if (!phone) throw new BadRequestException('Invalid phone number (E.164 expected)');
    const now = new Date();
    const data: Record<string, unknown> = {};
    const createData: Record<string, unknown> = { organizationId, phone };

    if (input.whatsappOptIn !== undefined) {
      if (input.whatsappOptIn) {
        data.whatsappOptIn = true;
        data.whatsappOptInAt = now;
        data.whatsappOptOutAt = null;
        createData.whatsappOptIn = true;
        createData.whatsappOptInAt = now;
      } else {
        data.whatsappOptIn = false;
        data.whatsappOptOutAt = now;
        // Revoking WhatsApp consent also prevents marketing messages over WhatsApp.
        createData.whatsappOptIn = false;
        createData.whatsappOptOutAt = now;
      }
    }
    if (input.marketingOptIn !== undefined) {
      data.marketingOptIn = input.marketingOptIn;
      data.marketingOptInAt = input.marketingOptIn ? now : null;
      createData.marketingOptIn = input.marketingOptIn;
      createData.marketingOptInAt = input.marketingOptIn ? now : null;
      if (input.marketingOptIn) {
        data.consentStatus = 'OPTED_IN';
        createData.consentStatus = 'OPTED_IN';
      }
    }
    if (input.whatsappEligible !== undefined) {
      data.whatsappEligible = input.whatsappEligible;
      data.whatsappVerifiedAt = input.whatsappEligible ? now : null;
      data.whatsappEligibilitySource = input.whatsappEligibilitySource ?? (input.whatsappEligible ? 'OPERATOR_RECORD' : 'MANUAL_RESET');
      createData.whatsappEligible = input.whatsappEligible;
      createData.whatsappVerifiedAt = input.whatsappEligible ? now : null;
      createData.whatsappEligibilitySource = data.whatsappEligibilitySource;
    }
    if (input.preferredChannel !== undefined) {
      data.preferredChannel = input.preferredChannel;
      createData.preferredChannel = input.preferredChannel;
    }
    if (input.smsFallbackAllowed !== undefined) {
      data.smsFallbackAllowed = input.smsFallbackAllowed;
      createData.smsFallbackAllowed = input.smsFallbackAllowed;
    }
    if (input.note !== undefined) {
      data.consentNote = input.note.slice(0, 300);
      createData.consentNote = data.consentNote;
    }

    const updated = await this.prisma.contact.upsert({
      where: { organizationId_phone: { organizationId, phone } },
      create: createData as any,
      update: data as any,
    });

    await this.audit.record({
      organizationId,
      userId: actorUserId,
      actorType,
      action: 'whatsapp.consent.update',
      entityType: 'Contact',
      entityId: updated.id,
      detail: `phone=${maskPhone(phone)} waOptIn=${updated.whatsappOptIn} mktOptIn=${updated.marketingOptIn} smsFallback=${updated.smsFallbackAllowed}`,
    });

    return this.getPreferences(organizationId, phone);
  }

  async recordLastSuccessfulChannel(
    organizationId: string,
    rawPhone: string,
    channel: DeliveryChannel,
  ): Promise<void> {
    const phone = normalizePhone(rawPhone);
    if (!phone) return;
    await this.prisma.contact.updateMany({
      where: { organizationId, phone },
      data: { lastSuccessfulChannel: channel },
    });
  }

  async revokeWhatsAppConsent(
    organizationId: string,
    rawPhone: string,
    source: string,
    actorUserId: string | null = null,
  ): Promise<void> {
    await this.updatePreferences(
      organizationId,
      rawPhone,
      { whatsappOptIn: false, marketingOptIn: false, note: `Revoked via ${source}` },
      actorUserId,
      actorUserId ? 'USER' : 'SYSTEM',
    );
  }
}
