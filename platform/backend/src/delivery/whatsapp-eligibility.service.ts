import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';

/**
 * Eligibility is a persisted, explicitly verified attribute. WhatsApp Cloud
 * API does not provide a generic "does this arbitrary number have WhatsApp?"
 * lookup; a valid E.164 number and SMS consent are never treated as proof.
 * Provider delivery webhooks may confirm eligibility after an approved send.
 */
@Injectable()
export class WhatsAppEligibilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consent: WhatsAppConsentService,
  ) {}

  async get(organizationId: string, phone: string) {
    const row = await this.consent.get(organizationId, phone);
    return {
      eligible: Boolean(row?.whatsappEligible && row.whatsappVerifiedAt && row.whatsappOptIn),
      whatsappEligible: Boolean(row?.whatsappEligible),
      whatsappVerifiedAt: row?.whatsappVerifiedAt ?? null,
      whatsappOptIn: Boolean(row?.whatsappOptIn),
      source: row?.whatsappVerifiedAt ? 'EXPLICITLY_VERIFIED_OR_PROVIDER_CONFIRMED' : 'UNKNOWN',
    };
  }

  async verify(
    organizationId: string,
    phone: string,
    actor: { userId?: string | null; actorType?: 'USER' | 'API_KEY' | 'SUPER_ADMIN' } = {},
  ) {
    return this.consent.setEligibility(organizationId, phone, true, actor);
  }

  async clear(
    organizationId: string,
    phone: string,
    actor: { userId?: string | null; actorType?: 'USER' | 'API_KEY' | 'SUPER_ADMIN' } = {},
  ) {
    return this.consent.setEligibility(organizationId, phone, false, actor);
  }

  /** Called only after a verified provider delivery webhook. */
  async confirmFromDelivery(organizationId: string, phone: string) {
    const row = await this.consent.get(organizationId, phone);
    if (!row) return null;
    return this.prisma.recipientChannel.update({
      where: { id: row.id },
      data: { whatsappEligible: true, whatsappVerifiedAt: new Date() },
    });
  }
}
