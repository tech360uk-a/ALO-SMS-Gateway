import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import {
  DeliveryChannel,
  FallbackPolicy,
  MembershipRole,
  MessageCategory,
  Prisma,
  UserRole,
} from '@prisma/client';
import {
  ApiKeyScopes,
  CurrentApiKey,
  CurrentOrganizationId,
  CurrentUser,
  Public,
  Roles,
  roleAtLeast,
} from '../common/auth';
import { EncryptionVault, isValidHttpsUrl } from '../common/security';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SmartDeliveryRouter } from './smart-delivery-router.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';
import { PaidSmsFallbackService } from './paid-sms-fallback.service';
import { ChannelCostTrackingService } from './channel-cost-tracking.service';

interface UserCtx { id: string; role: UserRole }

function isSafeExternalHttpsUrl(raw: string): boolean {
  if (!isValidHttpsUrl(raw)) return false;
  try {
    const host = new URL(raw.trim()).hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '169.254.169.254' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^127\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function parseCategory(raw?: string): MessageCategory | undefined {
  if (!raw) return undefined;
  const up = raw.toUpperCase();
  if ((Object.values(MessageCategory) as string[]).includes(up)) return up as MessageCategory;
  throw new BadRequestException('Invalid category');
}

function parseChannel(raw?: string): DeliveryChannel | undefined {
  if (!raw) return undefined;
  const up = raw.toUpperCase();
  if ((Object.values(DeliveryChannel) as string[]).includes(up)) return up as DeliveryChannel;
  throw new BadRequestException('Invalid channel');
}

function parseDate(raw?: string): Date | undefined {
  if (!raw) return undefined;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`Invalid date: ${raw}`);
  return d;
}

@Controller('v1/smart-delivery')
export class SmartDeliveryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly router: SmartDeliveryRouter,
    private readonly consent: WhatsAppConsentService,
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly paidSms: PaidSmsFallbackService,
    private readonly costs: ChannelCostTrackingService,
  ) {}

  private async assertOrgAdmin(user: UserCtx | undefined, orgId: string) {
    if (!user) throw new ForbiddenException('User session required for policy updates');
    if (user.role === UserRole.SUPER_ADMIN) return;
    const m = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId: user.id, organizationId: orgId } },
    });
    if (!m || !roleAtLeast(m.role, MembershipRole.ADMIN)) {
      throw new ForbiddenException('Organization ADMIN or OWNER role required');
    }
  }

  @Get('provider-status')
  async providerStatus() {
    const [whatsapp, paidSms] = await Promise.all([
      this.whatsapp.getProviderStatusSummary(),
      this.paidSms.getProviderStatusSummary(),
    ]);
    return { whatsapp, paidSms };
  }

  @Get('policy')
  getPolicy(@CurrentOrganizationId() orgId: string) {
    return this.router.getPolicy(orgId);
  }

  @Patch('policy')
  async updatePolicy(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: UserCtx,
    @Body() body: {
      fallbackPolicy?: FallbackPolicy;
      priorityOrder?: DeliveryChannel[];
      whatsappEnabled?: boolean;
      ownSimFallbackEnabled?: boolean;
      paidSmsFallbackEnabled?: boolean;
      whatsappFallbackTimeoutSec?: number;
      maxDeliveryAttempts?: number;
      reconcileBeforeFallback?: boolean;
      requireMarketingOptIn?: boolean;
      paidSmsCostMicroUsd?: number;
      whatsappAuthCostMicroUsd?: number;
      whatsappUtilityCostMicroUsd?: number;
      whatsappMarketingCostMicroUsd?: number;
      simGatewayCostMicroUsd?: number;
    },
  ) {
    await this.assertOrgAdmin(user, orgId);
    return this.router.updatePolicy(
      orgId,
      body,
      user.id,
      user.role === UserRole.SUPER_ADMIN ? 'SUPER_ADMIN' : 'USER',
    );
  }

  @Get('analytics')
  analytics(
    @CurrentOrganizationId() orgId: string,
    @Query('campaignId') campaignId?: string,
    @Query('recipient') recipient?: string,
    @Query('category') category?: string,
    @Query('channel') channel?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.costs.getAnalytics({
      organizationId: orgId,
      campaignId,
      recipient,
      category: parseCategory(category),
      channel: parseChannel(channel),
      from: parseDate(from),
      to: parseDate(to),
    });
  }

  @Get('deliveries')
  deliveries(
    @CurrentOrganizationId() orgId: string,
    @Query('campaignId') campaignId?: string,
    @Query('recipient') recipient?: string,
    @Query('category') category?: string,
    @Query('channel') channel?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('take') takeRaw?: string,
    @Query('skip') skipRaw?: string,
  ) {
    return this.router.listDeliveries(orgId, {
      campaignId,
      recipient,
      category: parseCategory(category),
      channel: parseChannel(channel),
      from: parseDate(from),
      to: parseDate(to),
      take: Math.min(Math.max(Number(takeRaw ?? 50) || 50, 1), 200),
      skip: Math.max(Number(skipRaw ?? 0) || 0, 0),
    });
  }

  @Get('deliveries/:id')
  getDelivery(@CurrentOrganizationId() orgId: string, @Param('id') id: string) {
    return this.router.getDelivery(orgId, id);
  }

  @Get('contacts/:phone/preferences')
  getPreferences(@CurrentOrganizationId() orgId: string, @Param('phone') phone: string) {
    return this.consent.getPreferences(orgId, decodeURIComponent(phone));
  }

  @Patch('contacts/:phone/preferences')
  updatePreferences(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: UserCtx | undefined,
    @Param('phone') phone: string,
    @Body() body: {
      whatsappOptIn?: boolean;
      marketingOptIn?: boolean;
      whatsappEligible?: boolean;
      preferredChannel?: DeliveryChannel | null;
      smsFallbackAllowed?: boolean;
      note?: string;
    },
  ) {
    return this.consent.updatePreferences(
      orgId,
      decodeURIComponent(phone),
      body,
      user?.id ?? null,
      user ? 'USER' : 'API_KEY',
    );
  }

  @ApiKeyScopes('sms:send')
  @Post('send')
  send(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: UserCtx | undefined,
    @CurrentApiKey() apiKey: { id: string } | undefined,
    @Body() body: {
      to: string;
      message?: string;
      body?: string;
      category?: string;
      idempotencyKey?: string;
      templateName?: string;
      templateLanguage?: string;
      templateParameters?: string[];
      preferredChannel?: DeliveryChannel;
      preferredDeviceId?: string;
      campaignId?: string;
    },
  ) {
    const category = parseCategory(body.category) ?? 'TRANSACTIONAL';
    return this.router.dispatch({
      organizationId: orgId,
      recipient: body.to,
      body: body.body ?? body.message ?? '',
      category,
      idempotencyKey: body.idempotencyKey ?? null,
      templateName: body.templateName ?? null,
      templateLanguage: body.templateLanguage ?? null,
      templateParameters: body.templateParameters,
      preferredChannel: body.preferredChannel ?? null,
      preferredDeviceId: body.preferredDeviceId ?? null,
      campaignId: body.campaignId ?? null,
      createdByApiKeyId: apiKey?.id ?? null,
      actorUserId: user?.id ?? null,
      actorType: apiKey ? 'API_KEY' : 'USER',
    });
  }
}

/**
 * Official Meta WhatsApp Business Platform webhook endpoint.
 * GET handles subscribe verification; POST validates X-Hub-Signature-256 over raw bytes.
 */
@Controller('api/communication/v1/webhooks/whatsapp')
export class WhatsAppWebhookController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly router: SmartDeliveryRouter,
    private readonly consent: WhatsAppConsentService,
  ) {}

  @Public()
  @Get()
  @Header('Content-Type', 'text/plain')
  async verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ) {
    if (mode !== 'subscribe' || !(await this.whatsapp.verifyWebhookToken(token ?? ''))) {
      throw new UnauthorizedException('Invalid WhatsApp webhook verification token');
    }
    return challenge ?? '';
  }

  @Public()
  @HttpCode(200)
  @Post()
  async receive(@Req() req: any, @Body() payload: any) {
    const signature = String(req.headers?.['x-hub-signature-256'] ?? '');
    const rawBody: Buffer | string = req.rawBody ?? JSON.stringify(payload ?? {});
    const valid = await this.whatsapp.verifyWebhookSignature(rawBody, signature);
    if (!valid) {
      throw new UnauthorizedException('Invalid X-Hub-Signature-256 webhook signature');
    }

    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    let processedStatuses = 0;
    let processedOptOuts = 0;

    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value ?? {};
        const statuses = Array.isArray(value?.statuses) ? value.statuses : [];
        for (const st of statuses) {
          const wamid = st?.id ? String(st.id) : '';
          const statusRaw = String(st?.status ?? '').toLowerCase();
          if (wamid && ['sent', 'delivered', 'read', 'failed'].includes(statusRaw)) {
            const errObj = Array.isArray(st?.errors) ? st.errors[0] : null;
            await this.router.handleWhatsAppStatusUpdate({
              providerMessageId: wamid,
              recipientPhone: st?.recipient_id ? String(st.recipient_id) : undefined,
              status: statusRaw as 'sent' | 'delivered' | 'read' | 'failed',
              errorCode: errObj?.code !== undefined ? String(errObj.code) : null,
              errorMessage: errObj?.title ?? errObj?.message ?? null,
            });
            processedStatuses++;
          }
        }

        // Process inbound STOP / UNSUBSCRIBE opt-outs immediately across matching contacts.
        const messages = Array.isArray(value?.messages) ? value.messages : [];
        for (const msg of messages) {
          const from = msg?.from ? String(msg.from) : '';
          const text = String(msg?.text?.body ?? '').trim().toUpperCase();
          const digits = from.replace(/\D/g, '');
          if (digits.length >= 7 && /^(STOP|UNSUBSCRIBE|QUIT|OPT OUT|OPTOUT)\b/.test(text)) {
            const matching = await this.prisma.contact.findMany({
              where: { phone: { endsWith: digits.slice(-10) } },
              select: { organizationId: true, phone: true },
            });
            for (const c of matching) {
              await this.consent.revokeWhatsAppConsent(c.organizationId, c.phone, 'WHATSAPP_INBOUND_STOP');
              processedOptOuts++;
            }
          }
        }
      }
    }

    return { ok: true, processedStatuses, processedOptOuts };
  }
}

@Controller('v1/admin/smart-delivery')
@Roles(UserRole.SUPER_ADMIN)
export class AdminSmartDeliveryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
    private readonly audit: AuditService,
    private readonly router: SmartDeliveryRouter,
    private readonly costs: ChannelCostTrackingService,
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly paidSms: PaidSmsFallbackService,
  ) {}

  @Get('overview')
  overview(
    @Query('organizationId') organizationId?: string,
    @Query('campaignId') campaignId?: string,
    @Query('recipient') recipient?: string,
    @Query('category') category?: string,
    @Query('channel') channel?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.costs.getAnalytics({
      organizationId,
      campaignId,
      recipient,
      category: parseCategory(category),
      channel: parseChannel(channel),
      from: parseDate(from),
      to: parseDate(to),
    });
  }

  @Get('organizations/:orgId/policy')
  getOrgPolicy(@Param('orgId') orgId: string) {
    return this.router.getPolicy(orgId);
  }

  @Patch('organizations/:orgId/policy')
  updateOrgPolicy(
    @CurrentUser() actor: { id: string },
    @Param('orgId') orgId: string,
    @Body() body: any,
  ) {
    return this.router.updatePolicy(orgId, body, actor.id, 'SUPER_ADMIN');
  }

  @Get('providers')
  async providers() {
    const [whatsapp, paidSms] = await Promise.all([
      this.whatsapp.getProviderStatusSummary(),
      this.paidSms.getProviderStatusSummary(),
    ]);
    return { whatsapp, paidSms };
  }

  @Patch('providers')
  async updateProviders(
    @CurrentUser() actor: { id: string },
    @Body() body: {
      whatsappPhoneNumberId?: string | null;
      whatsappBusinessAccountId?: string | null;
      whatsappGraphApiVersion?: string | null;
      whatsappAccessToken?: string | null;
      clearWhatsappAccessToken?: boolean;
      whatsappAppSecret?: string | null;
      clearWhatsappAppSecret?: boolean;
      whatsappWebhookVerifyToken?: string | null;
      clearWhatsappWebhookVerifyToken?: boolean;
      whatsappAuthTemplateName?: string | null;
      whatsappAuthTemplateLang?: string | null;
      paidSmsEnabled?: boolean;
      paidSmsProviderUrl?: string | null;
      paidSmsApiKey?: string | null;
      clearPaidSmsApiKey?: boolean;
      paidSmsSenderId?: string | null;
    },
  ) {
    const data: Prisma.IntegrationSettingsUpdateInput = {};
    if (body.whatsappPhoneNumberId !== undefined) data.whatsappPhoneNumberId = body.whatsappPhoneNumberId?.trim() || null;
    if (body.whatsappBusinessAccountId !== undefined) data.whatsappBusinessAccountId = body.whatsappBusinessAccountId?.trim() || null;
    if (body.whatsappGraphApiVersion !== undefined) data.whatsappGraphApiVersion = body.whatsappGraphApiVersion?.trim() || 'v21.0';
    if (body.whatsappAuthTemplateName !== undefined) data.whatsappAuthTemplateName = body.whatsappAuthTemplateName?.trim() || null;
    if (body.whatsappAuthTemplateLang !== undefined) data.whatsappAuthTemplateLang = body.whatsappAuthTemplateLang?.trim() || 'en_US';

    if (body.clearWhatsappAccessToken) data.whatsappAccessTokenEnc = null;
    else if (body.whatsappAccessToken) data.whatsappAccessTokenEnc = this.vault.encrypt(body.whatsappAccessToken.trim());

    if (body.clearWhatsappAppSecret) data.whatsappAppSecretEnc = null;
    else if (body.whatsappAppSecret) data.whatsappAppSecretEnc = this.vault.encrypt(body.whatsappAppSecret.trim());

    if (body.clearWhatsappWebhookVerifyToken) data.whatsappWebhookVerifyTokenEnc = null;
    else if (body.whatsappWebhookVerifyToken) data.whatsappWebhookVerifyTokenEnc = this.vault.encrypt(body.whatsappWebhookVerifyToken.trim());

    if (body.paidSmsEnabled !== undefined) data.paidSmsEnabled = Boolean(body.paidSmsEnabled);
    if (body.paidSmsSenderId !== undefined) data.paidSmsSenderId = body.paidSmsSenderId?.trim() || null;
    if (body.paidSmsProviderUrl !== undefined) {
      const cleaned = body.paidSmsProviderUrl?.trim() || null;
      if (cleaned && !isSafeExternalHttpsUrl(cleaned)) {
        throw new BadRequestException('paidSmsProviderUrl must be a valid external HTTPS URL');
      }
      data.paidSmsProviderUrl = cleaned;
    }
    if (body.clearPaidSmsApiKey) data.paidSmsApiKeyEnc = null;
    else if (body.paidSmsApiKey) data.paidSmsApiKeyEnc = this.vault.encrypt(body.paidSmsApiKey.trim());

    await this.prisma.integrationSettings.upsert({
      where: { id: 'singleton' },
      create: { id: 'singleton', ...(data as Prisma.IntegrationSettingsCreateInput) },
      update: data,
    });

    await this.audit.record({
      userId: actor.id,
      actorType: 'SUPER_ADMIN',
      action: 'admin.smart_delivery.providers.update',
      entityType: 'IntegrationSettings',
      entityId: 'singleton',
      detail: JSON.stringify({
        paidSmsEnabled: body.paidSmsEnabled,
        whatsappPhoneNumberIdUpdated: body.whatsappPhoneNumberId !== undefined,
        whatsappTokenUpdated: Boolean(body.whatsappAccessToken || body.clearWhatsappAccessToken),
        paidSmsKeyUpdated: Boolean(body.paidSmsApiKey || body.clearPaidSmsApiKey),
      }),
    });

    return this.providers();
  }
}
