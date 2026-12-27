import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConsentStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { maskPhone, normalizePhone } from '../common/security';
import { DELIVERY_STORE, DeliveryStore } from './delivery.types';

export interface RecipientConsentInput {
  organizationId: string;
  phone: string;
  contactId?: string | null;
  whatsappOptIn?: boolean;
  marketingOptIn?: boolean;
  smsFallbackAllowed?: boolean;
  preferredChannel?: 'WHATSAPP' | 'OWN_SIM' | 'PAID_SMS' | null;
  whatsappServiceWindowUntil?: Date | null;
  actorUserId?: string | null;
  actorType?: 'USER' | 'API_KEY' | 'SUPER_ADMIN';
}

@Injectable()
export class WhatsAppConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() @Inject(DELIVERY_STORE) private readonly store?: DeliveryStore,
  ) {}

  async ensure(organizationId: string, phone: string, contactId?: string | null) {
    const normalized = normalizePhone(phone);
    if (!normalized) throw new BadRequestException('Invalid recipient phone number');
    if (contactId) {
      const contact = await this.prisma.contact.findFirst({
        where: { id: contactId, organizationId, phone: normalized },
        select: { id: true },
      });
      if (!contact) throw new NotFoundException('Contact not found in this organization');
    }
    return this.prisma.recipientChannel.upsert({
      where: { organizationId_phone: { organizationId, phone: normalized } },
      create: {
        organizationId,
        contactId: contactId ?? null,
        phone: normalized,
        whatsappOptIn: false,
        whatsappEligible: false,
        marketingOptIn: false,
        smsFallbackAllowed: true,
      },
      update: contactId ? { contactId } : {},
    });
  }

  async get(organizationId: string, phone: string) {
    const normalized = normalizePhone(phone);
    if (!normalized) return null;
    return this.prisma.recipientChannel.findUnique({
      where: { organizationId_phone: { organizationId, phone: normalized } },
    });
  }

  async update(input: RecipientConsentInput) {
    const phone = normalizePhone(input.phone);
    if (!phone) throw new BadRequestException('Invalid recipient phone number');
    const row = await this.ensure(input.organizationId, phone, input.contactId);
    const now = new Date();
    const data: any = {};
    if (input.whatsappOptIn !== undefined) {
      data.whatsappOptIn = input.whatsappOptIn;
      data.whatsappOptInAt = input.whatsappOptIn ? now : null;
      // Revocation does not erase the independent eligibility verification
      // attribute, but it immediately prevents further WhatsApp sends.
    }
    if (input.marketingOptIn !== undefined) {
      data.marketingOptIn = input.marketingOptIn;
      data.marketingOptInAt = input.marketingOptIn ? now : null;
    }
    if (input.smsFallbackAllowed !== undefined) data.smsFallbackAllowed = input.smsFallbackAllowed;
    if (input.preferredChannel !== undefined) data.preferredChannel = input.preferredChannel;
    if (input.whatsappServiceWindowUntil !== undefined) {
      data.whatsappServiceWindowUntil = input.whatsappServiceWindowUntil;
    }
    const updated = await this.prisma.recipientChannel.update({ where: { id: row.id }, data });

    if (input.marketingOptIn !== undefined && row.contactId) {
      await this.prisma.contact.update({
        where: { id: row.contactId },
        data: {
          marketingConsentStatus: input.marketingOptIn ? ConsentStatus.OPTED_IN : ConsentStatus.OPTED_OUT,
          marketingConsentAt: input.marketingOptIn ? now : null,
        },
      });
    }
    if (input.smsFallbackAllowed === false) {
      if (this.store) {
        const deliveries = await this.store.list(input.organizationId, { recipient: phone });
        for (const delivery of deliveries) {
          if (delivery.status === 'DELIVERED' || delivery.status === 'CANCELLED') continue;
          const channel = delivery.activeChannel === 'OWN_SIM' || delivery.activeChannel === 'PAID_SMS'
            ? delivery.activeChannel
            : delivery.message?.deliveryChannel === 'OWN_SIM' || delivery.message?.deliveryChannel === 'PAID_SMS'
              ? delivery.message.deliveryChannel
              : null;
          if (channel) await this.store.cancelPending(delivery.id, 'SMS_FALLBACK_DISABLED_BY_RECIPIENT', channel);
        }
      } else {
        await this.prisma.message.updateMany({
          where: {
            organizationId: input.organizationId,
            to: phone,
            deliveryChannel: { in: ['OWN_SIM', 'PAID_SMS'] },
            deliveryBlocked: false,
            status: { in: ['QUEUED', 'ACCEPTED', 'ASSIGNED'] },
          },
          data: { status: 'FAILED', failedAt: now, errorCode: 'SMS_FALLBACK_DISABLED_BY_RECIPIENT' },
        });
        await this.prisma.deliveryAttempt.updateMany({
          where: {
            delivery: { organizationId: input.organizationId, recipient: phone },
            channel: { in: ['OWN_SIM', 'PAID_SMS'] },
            status: { in: ['PENDING', 'ACCEPTED'] },
          },
          data: { status: 'CANCELLED', errorCode: 'SMS_FALLBACK_DISABLED_BY_RECIPIENT' },
        });
      }
    }
    await this.audit.record({
      organizationId: input.organizationId,
      userId: input.actorUserId ?? null,
      actorType: input.actorType ?? 'USER',
      action: 'delivery.consent.update',
      entityType: 'RecipientChannel',
      entityId: updated.id,
      detail: `phone=${maskPhone(phone)} whatsappOptIn=${updated.whatsappOptIn} marketingOptIn=${updated.marketingOptIn} smsFallbackAllowed=${updated.smsFallbackAllowed}`,
    });
    return updated;
  }

  async setEligibility(
    organizationId: string,
    phone: string,
    eligible: boolean,
    actor: { userId?: string | null; actorType?: 'USER' | 'API_KEY' | 'SUPER_ADMIN' } = {},
  ) {
    const normalized = normalizePhone(phone);
    if (!normalized) throw new BadRequestException('Invalid recipient phone number');
    const row = await this.ensure(organizationId, normalized);
    const updated = await this.prisma.recipientChannel.update({
      where: { id: row.id },
      data: {
        whatsappEligible: eligible,
        whatsappVerifiedAt: eligible ? new Date() : null,
      },
    });
    await this.audit.record({
      organizationId,
      userId: actor.userId ?? null,
      actorType: actor.actorType ?? 'USER',
      action: eligible ? 'delivery.whatsapp.eligibility_verified' : 'delivery.whatsapp.eligibility_cleared',
      entityType: 'RecipientChannel',
      entityId: updated.id,
      detail: `phone=${maskPhone(normalized)}`,
    });
    return updated;
  }
}
