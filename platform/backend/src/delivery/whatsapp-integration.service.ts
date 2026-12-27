import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault, constantTimeEqual } from '../common/security';
import { AuditService } from '../audit/audit.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';

@Injectable()
export class WhatsAppIntegrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
    private readonly audit: AuditService,
    private readonly delivery: WhatsAppDeliveryService,
  ) {}

  get() {
    return this.delivery.publicConfiguration();
  }

  async update(
    actorId: string,
    input: {
      accessToken?: string | null;
      phoneNumberId?: string | null;
      businessAccountId?: string | null;
      apiVersion?: string;
      webhookSecret?: string | null;
      webhookVerifyToken?: string | null;
      isActive?: boolean;
      clearAccessToken?: boolean;
      clearWebhookSecret?: boolean;
      clearWebhookVerifyToken?: boolean;
    },
  ) {
    if (input.isActive !== undefined && typeof input.isActive !== 'boolean') {
      throw new BadRequestException('isActive must be boolean');
    }
    for (const key of ['accessToken', 'webhookSecret', 'webhookVerifyToken'] as const) {
      if (input[key] !== undefined && input[key] !== null && typeof input[key] !== 'string') {
        throw new BadRequestException(`${key} must be a string`);
      }
    }
    const current = await this.prisma.whatsAppIntegration.findUnique({ where: { id: 'singleton' } });
    const data: any = {};
    if (input.accessToken) data.accessTokenEnc = this.vault.encrypt(input.accessToken);
    if (input.clearAccessToken) data.accessTokenEnc = null;
    if (input.phoneNumberId !== undefined) {
      if (input.phoneNumberId !== null && typeof input.phoneNumberId !== 'string') {
        throw new BadRequestException('phoneNumberId must be a string');
      }
      const value = input.phoneNumberId?.trim() ?? '';
      if (value && !/^\d+$/.test(value)) throw new BadRequestException('WhatsApp phone number ID must contain digits only');
      data.phoneNumberId = value || null;
    }
    if (input.businessAccountId !== undefined) {
      if (input.businessAccountId !== null && typeof input.businessAccountId !== 'string') {
        throw new BadRequestException('businessAccountId must be a string');
      }
      data.businessAccountId = input.businessAccountId?.trim() || null;
    }
    if (input.apiVersion !== undefined) {
      if (typeof input.apiVersion !== 'string' || !/^v\d+\.\d+$/.test(input.apiVersion)) {
        throw new BadRequestException('Invalid WhatsApp Graph API version');
      }
      data.apiVersion = input.apiVersion;
    }
    if (input.webhookSecret) data.webhookSecretEnc = this.vault.encrypt(input.webhookSecret);
    if (input.clearWebhookSecret) data.webhookSecretEnc = null;
    if (input.webhookVerifyToken) data.webhookVerifyTokenEnc = this.vault.encrypt(input.webhookVerifyToken);
    if (input.clearWebhookVerifyToken) data.webhookVerifyTokenEnc = null;
    const accessToken = data.accessTokenEnc !== undefined ? data.accessTokenEnc : current?.accessTokenEnc;
    const phoneNumberId = data.phoneNumberId !== undefined ? data.phoneNumberId : current?.phoneNumberId;
    const webhookSecret = data.webhookSecretEnc !== undefined ? data.webhookSecretEnc : current?.webhookSecretEnc;
    const webhookVerifyToken = data.webhookVerifyTokenEnc !== undefined
      ? data.webhookVerifyTokenEnc : current?.webhookVerifyTokenEnc;
    const active = input.isActive ?? current?.isActive ?? false;
    if (active && (!accessToken || !phoneNumberId || !webhookSecret || !webhookVerifyToken)) {
      throw new BadRequestException(
        'WhatsApp access token, phone number ID, webhook HMAC secret, and webhook verify token are required before activation',
      );
    }
    data.isActive = active;
    const row = await this.prisma.whatsAppIntegration.upsert({
      where: { id: 'singleton' },
      create: { id: 'singleton', ...data },
      update: data,
    });
    await this.audit.record({
      userId: actorId,
      actorType: 'SUPER_ADMIN',
      action: 'admin.whatsapp_integration.update',
      entityType: 'WhatsAppIntegration',
      entityId: 'singleton',
      detail: `active=${row.isActive} hasAccessToken=${Boolean(row.accessTokenEnc)} hasWebhookSecret=${Boolean(row.webhookSecretEnc)} hasWebhookVerifyToken=${Boolean(row.webhookVerifyTokenEnc)}`,
    });
    return this.get();
  }

  async verifyWebhookToken(candidate: string): Promise<boolean> {
    if (!candidate) return false;
    const row = await this.prisma.whatsAppIntegration.findUnique({ where: { id: 'singleton' } });
    if (!row?.isActive || !row.webhookVerifyTokenEnc) return false;
    try {
      const expected = this.vault.decrypt(row.webhookVerifyTokenEnc);
      return constantTimeEqual(expected, candidate);
    } catch {
      return false;
    }
  }
}
