import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizePhone } from '../common/security';

export interface EligibilitySnapshot {
  phone: string;
  contactId: string | null;
  whatsappEligible: boolean;
  whatsappVerifiedAt: Date | null;
  whatsappEligibilitySource: string | null;
}

/**
 * Server-side WhatsApp eligibility registry.
 *
 * Rules:
 * - Never assume a phone number has WhatsApp simply because it is a valid mobile number.
 * - Never use WhatsApp Web automation, scraping, private APIs, or unauthorized probing.
 * - Only update eligibility from official WhatsApp Business Platform API responses,
 *   delivery webhooks, or explicit verified opt-in records.
 */
@Injectable()
export class WhatsAppEligibilityService {
  constructor(private readonly prisma: PrismaService) {}

  async getEligibility(organizationId: string, rawPhone: string): Promise<EligibilitySnapshot> {
    const phone = normalizePhone(rawPhone) ?? rawPhone.trim();
    const contact = await this.prisma.contact.findUnique({
      where: { organizationId_phone: { organizationId, phone } },
      select: {
        id: true,
        phone: true,
        whatsappEligible: true,
        whatsappVerifiedAt: true,
        whatsappEligibilitySource: true,
      },
    });
    if (!contact) {
      return {
        phone,
        contactId: null,
        whatsappEligible: false,
        whatsappVerifiedAt: null,
        whatsappEligibilitySource: null,
      };
    }
    return {
      phone: contact.phone,
      contactId: contact.id,
      whatsappEligible: contact.whatsappEligible,
      whatsappVerifiedAt: contact.whatsappVerifiedAt,
      whatsappEligibilitySource: contact.whatsappEligibilitySource,
    };
  }

  async markVerifiedEligible(
    organizationId: string,
    rawPhone: string,
    source: 'META_API_WEBHOOK' | 'META_API_RESPONSE' | 'VERIFIED_OPT_IN' | 'OPERATOR_RECORD',
  ): Promise<void> {
    const phone = normalizePhone(rawPhone);
    if (!phone) return;
    await this.prisma.contact.upsert({
      where: { organizationId_phone: { organizationId, phone } },
      create: {
        organizationId,
        phone,
        whatsappEligible: true,
        whatsappVerifiedAt: new Date(),
        whatsappEligibilitySource: source,
      },
      update: {
        whatsappEligible: true,
        whatsappVerifiedAt: new Date(),
        whatsappEligibilitySource: source,
      },
    });
  }

  async markIneligible(
    organizationId: string,
    rawPhone: string,
    reason: string,
  ): Promise<void> {
    const phone = normalizePhone(rawPhone);
    if (!phone) return;
    await this.prisma.contact.updateMany({
      where: { organizationId, phone },
      data: {
        whatsappEligible: false,
        whatsappEligibilitySource: reason,
      },
    });
  }
}
