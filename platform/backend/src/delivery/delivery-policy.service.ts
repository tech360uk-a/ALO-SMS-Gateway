import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DeliveryChannel } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { DELIVERY_STORE, DeliveryStore } from './delivery.types';

export interface DeliveryPolicyInput {
  whatsappEnabled?: boolean;
  ownSimEnabled?: boolean;
  paidSmsEnabled?: boolean;
  smsFallbackAllowed?: boolean;
  allowUnknownFallback?: boolean;
  fallbackTimeoutSeconds?: number;
  maxDeliveryAttempts?: number;
  channelPriority?: string;
  whatsappTemplateName?: string | null;
  whatsappTemplateLanguage?: string;
  paidSmsUnitCostCents?: number;
}

@Injectable()
export class DeliveryPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() @Inject(DELIVERY_STORE) private readonly store?: DeliveryStore,
  ) {}

  async get(organizationId: string) {
    const org = await this.prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } });
    if (!org) throw new NotFoundException('Organization not found');
    const defaults = {
      id: 'default',
      organizationId,
      whatsappEnabled: true,
      ownSimEnabled: true,
      paidSmsEnabled: false,
      smsFallbackAllowed: true,
      allowUnknownFallback: false,
      fallbackTimeoutSeconds: 300,
      maxDeliveryAttempts: 2,
      channelPriority: 'WHATSAPP,OWN_SIM,PAID_SMS',
      whatsappTemplateName: null as string | null,
      whatsappTemplateLanguage: 'en',
      paidSmsUnitCostCents: 0,
    };
    const row = await this.prisma.organizationDeliveryPolicy.findUnique({ where: { organizationId } }) as any;
    // The fallback also keeps older generated clients/source-only checks
    // usable before the additive migration has been applied.
    return row ? { ...defaults, ...row, channelPriority: row.channelPriority ?? defaults.channelPriority } : defaults;
  }

  async update(organizationId: string, input: DeliveryPolicyInput, actor: { userId?: string | null; actorType?: 'USER' | 'API_KEY' | 'SUPER_ADMIN' }) {
    const current = await this.get(organizationId);
    const data: any = {};
    for (const key of ['whatsappEnabled', 'ownSimEnabled', 'paidSmsEnabled', 'smsFallbackAllowed', 'allowUnknownFallback'] as const) {
      if (input[key] !== undefined) {
        if (typeof input[key] !== 'boolean') throw new BadRequestException(`${key} must be boolean`);
        data[key] = input[key];
      }
    }
    if (input.fallbackTimeoutSeconds !== undefined) {
      if (!Number.isInteger(input.fallbackTimeoutSeconds) || input.fallbackTimeoutSeconds < 30 || input.fallbackTimeoutSeconds > 3600) {
        throw new BadRequestException('fallbackTimeoutSeconds must be between 30 and 3600');
      }
      data.fallbackTimeoutSeconds = input.fallbackTimeoutSeconds;
    }
    if (input.maxDeliveryAttempts !== undefined) {
      if (!Number.isInteger(input.maxDeliveryAttempts) || input.maxDeliveryAttempts < 1 || input.maxDeliveryAttempts > 5) {
        throw new BadRequestException('maxDeliveryAttempts must be between 1 and 5');
      }
      data.maxDeliveryAttempts = input.maxDeliveryAttempts;
    }
    if (input.channelPriority !== undefined) {
      const priority = String(input.channelPriority).toUpperCase().replace(/\s+/g, '');
      const allowed = new Set([
        'WHATSAPP,OWN_SIM,PAID_SMS',
        'WHATSAPP,OWN_SIM',
        'WHATSAPP,PAID_SMS',
        'WHATSAPP',
      ]);
      if (!allowed.has(priority)) {
        throw new BadRequestException('channelPriority must keep WhatsApp first and own SIM before paid SMS');
      }
      data.channelPriority = priority;
    }
    if (input.paidSmsUnitCostCents !== undefined) {
      if (!Number.isInteger(input.paidSmsUnitCostCents) || input.paidSmsUnitCostCents < 0 || input.paidSmsUnitCostCents > 100000) {
        throw new BadRequestException('paidSmsUnitCostCents must be a non-negative integer');
      }
      data.paidSmsUnitCostCents = input.paidSmsUnitCostCents;
    }
    if (input.whatsappTemplateName !== undefined) {
      const name = input.whatsappTemplateName?.trim() ?? '';
      if (name && !/^[a-z0-9_]+$/.test(name)) throw new BadRequestException('Invalid WhatsApp template name');
      data.whatsappTemplateName = name || null;
    }
    if (input.whatsappTemplateLanguage !== undefined) {
      if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(input.whatsappTemplateLanguage)) {
        throw new BadRequestException('Invalid WhatsApp template language');
      }
      data.whatsappTemplateLanguage = input.whatsappTemplateLanguage;
    }
    const row = await this.prisma.organizationDeliveryPolicy.upsert({
      where: { organizationId },
      create: { organizationId, ...data },
      update: data,
    });

    // Disabling a channel (or removing it from the safe priority list) cancels
    // its not-yet-submitted jobs through the same atomic state machine used by
    // WhatsApp delivery. Already submitted/unknown work is never blindly
    // cancelled or retried.
    const cancelChannels = new Set<DeliveryChannel>();
    if (data.smsFallbackAllowed === false) {
      cancelChannels.add(DeliveryChannel.OWN_SIM);
      cancelChannels.add(DeliveryChannel.PAID_SMS);
    }
    if (data.ownSimEnabled === false) cancelChannels.add(DeliveryChannel.OWN_SIM);
    if (data.paidSmsEnabled === false) cancelChannels.add(DeliveryChannel.PAID_SMS);
    const priority = String(data.channelPriority ?? current.channelPriority ?? 'WHATSAPP,OWN_SIM,PAID_SMS').toUpperCase();
    if (!priority.includes('OWN_SIM')) cancelChannels.add(DeliveryChannel.OWN_SIM);
    if (!priority.includes('PAID_SMS')) cancelChannels.add(DeliveryChannel.PAID_SMS);
    if (this.store) {
      for (const channel of cancelChannels) {
        const deliveries = await this.store.list(organizationId, { channel });
        for (const delivery of deliveries) {
          if (delivery.status === 'DELIVERED' || delivery.status === 'CANCELLED') continue;
          if (delivery.activeChannel === channel || delivery.message?.deliveryChannel === channel) {
            await this.store.cancelPending(delivery.id, 'DELIVERY_CHANNEL_DISABLED_BY_POLICY', channel);
          }
        }
      }
    } else {
      // Source-only/unit callers may not provide the store. Keep their old
      // persistence behavior while production uses the atomic adapter above.
      for (const channel of cancelChannels) {
        await this.prisma.message.updateMany({
          where: {
            organizationId,
            deliveryChannel: channel,
            deliveryBlocked: false,
            status: { in: ['QUEUED', 'ACCEPTED', 'ASSIGNED'] },
          },
          data: { status: 'FAILED', failedAt: new Date(), errorCode: 'DELIVERY_CHANNEL_DISABLED_BY_POLICY' },
        });
        await this.prisma.deliveryAttempt.updateMany({
          where: {
            delivery: { organizationId },
            channel,
            status: { in: ['PENDING', 'ACCEPTED'] },
          },
          data: { status: 'CANCELLED', errorCode: 'DELIVERY_CHANNEL_DISABLED_BY_POLICY' },
        });
      }
    }
    await this.audit.record({
      organizationId,
      userId: actor.userId ?? null,
      actorType: actor.actorType ?? 'USER',
      action: 'delivery.policy.update',
      entityType: 'OrganizationDeliveryPolicy',
      entityId: row.id,
      detail: `paidSmsEnabled=${row.paidSmsEnabled} ownSimEnabled=${row.ownSimEnabled} allowUnknownFallback=${row.allowUnknownFallback} channelPriority=${row.channelPriority ?? current.channelPriority}`,
    });
    return this.get(organizationId);
  }
}
