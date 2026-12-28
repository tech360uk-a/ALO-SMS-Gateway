import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { DeliveryChannel, DeliveryMessageType, UserRole } from '@prisma/client';
import {
  ApiKeyScopes,
  CurrentOrganizationId,
  CurrentUser,
  MembershipRoles,
  Public,
  Roles,
} from '../common/auth';
import { normalizePhone } from '../common/security';
import { SmartDeliveryRouter } from './smart-delivery-router.service';
import { DeliveryAnalyticsService } from './delivery-analytics.service';
import { DeliveryPolicyService } from './delivery-policy.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';
import { WhatsAppEligibilityService } from './whatsapp-eligibility.service';
import { WhatsAppIntegrationService } from './whatsapp-integration.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';
import { WhatsAppTemplateService } from './whatsapp-template.service';
import { OtpDeliverySimulatorService } from './otp-delivery-simulator.service';

interface Actor { id: string; role?: UserRole }

function dateValue(value: unknown, name: string): Date | undefined {
  if (value === undefined) return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`Invalid ${name}`);
  return date;
}

@Controller('v1/delivery')
@MembershipRoles('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')
export class DeliveryController {
  constructor(
    private readonly router: SmartDeliveryRouter,
    private readonly analyticsService: DeliveryAnalyticsService,
    private readonly policies: DeliveryPolicyService,
    private readonly consent: WhatsAppConsentService,
    private readonly eligibility: WhatsAppEligibilityService,
    private readonly templates: WhatsAppTemplateService,
    private readonly simulator: OtpDeliverySimulatorService,
  ) {}

  @Get('analytics')
  @ApiKeyScopes('delivery:read')
  analytics(
    @CurrentOrganizationId() organizationId: string,
    @Query('campaignId') campaignId?: string,
    @Query('recipient') recipient?: string,
    @Query('messageType') messageType?: string,
    @Query('channel') channel?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.analyticsService.get(organizationId, {
      campaignId,
      recipient: recipient ? normalizePhone(recipient) ?? recipient : undefined,
      messageType: messageType ? messageType.toUpperCase() as DeliveryMessageType : undefined,
      channel: channel ? channel.toUpperCase() as DeliveryChannel : undefined,
      from: dateValue(from, 'from'),
      to: dateValue(to, 'to'),
    });
  }

  @Get('recipients')
  @ApiKeyScopes('delivery:read')
  recipients(
    @CurrentOrganizationId() organizationId: string,
    @Query('search') search?: string,
    @Query('take') take?: string,
  ) {
    return this.analyticsService.recipients(organizationId, search, Number(take ?? 100) || 100);
  }

  @Patch('recipients/:id')
  @MembershipRoles('OWNER', 'ADMIN', 'MEMBER')
  @ApiKeyScopes('delivery:write')
  async updateRecipient(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const row = await this.analyticsService.recipients(organizationId).then((rows) => rows.find((item) => item.id === id));
    if (!row) throw new BadRequestException('Recipient not found in this organization');
    if (body.whatsappServiceWindowUntil !== undefined && actor?.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only a Super Admin can change the WhatsApp service window');
    }
    const serviceWindowUntil = body.whatsappServiceWindowUntil === undefined
      ? undefined : body.whatsappServiceWindowUntil === null ? null : dateValue(body.whatsappServiceWindowUntil, 'service window');
    return this.consent.update({
      organizationId,
      phone: row.phone,
      contactId: (row as any).contactId,
      whatsappOptIn: body.whatsappOptIn,
      marketingOptIn: body.marketingOptIn,
      smsFallbackAllowed: body.smsFallbackAllowed,
      preferredChannel: body.preferredChannel,
      whatsappServiceWindowUntil: actor?.role === UserRole.SUPER_ADMIN ? serviceWindowUntil : undefined,
      actorUserId: actor?.id ?? null,
      actorType: actor ? 'USER' : 'API_KEY',
    });
  }

  @Patch('recipients/:id/eligibility')
  @Roles(UserRole.SUPER_ADMIN)
  async setEligibility(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Param('id') id: string,
    @Body() body: { eligible: boolean },
  ) {
    const row = await this.analyticsService.recipients(organizationId).then((rows) => rows.find((item) => item.id === id));
    if (!row) throw new BadRequestException('Recipient not found in this organization');
    const auditActor = {
      userId: actor?.id ?? null,
      actorType: actor ? 'SUPER_ADMIN' as const : 'API_KEY' as const,
    };
    return body.eligible
      ? this.eligibility.verify(organizationId, row.phone, auditActor)
      : this.eligibility.clear(organizationId, row.phone, auditActor);
  }

  @Get('policy')
  @ApiKeyScopes('delivery:read')
  policy(@CurrentOrganizationId() organizationId: string) {
    return this.policies.get(organizationId);
  }

  @Patch('policy')
  @MembershipRoles('OWNER', 'ADMIN')
  @ApiKeyScopes('delivery:write')
  updatePolicy(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Body() body: any,
  ) {
    return this.policies.update(organizationId, body, {
      userId: actor?.id ?? null,
      actorType: actor ? 'USER' : 'API_KEY',
    });
  }

  @Post('send')
  @MembershipRoles('OWNER', 'ADMIN', 'MEMBER')
  @ApiKeyScopes('delivery:write')
  send(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Body() body: any,
  ) {
    return this.router.route({
      organizationId,
      to: body.to ?? body.recipient,
      body: body.body ?? body.message ?? '',
      messageType: body.messageType ? String(body.messageType).toUpperCase() as DeliveryMessageType : DeliveryMessageType.NOTIFICATION,
      idempotencyKey: body.idempotencyKey,
      campaignId: body.campaignId,
      contactId: body.contactId,
      createdByApiKeyId: undefined,
      actorUserId: actor?.id ?? null,
      whatsappTemplateComponents: body.whatsappTemplateComponents,
    });
  }

  @Post('simulate-otp')
  @MembershipRoles('OWNER', 'ADMIN', 'MEMBER')
  @ApiKeyScopes('delivery:write')
  simulateOtp(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Body() body: any,
  ) {
    return this.simulator.simulate(organizationId, body ?? {}, {
      userId: actor?.id ?? null,
      actorType: actor ? (actor.role === UserRole.SUPER_ADMIN ? 'SUPER_ADMIN' : 'USER') : 'API_KEY',
    });
  }

  @Get('simulate-otp/logs')
  @ApiKeyScopes('delivery:read')
  simulateOtpLogs(
    @CurrentOrganizationId() organizationId: string,
    @Query('take') take?: string,
  ) {
    return this.simulator.recentLogs(organizationId, Number(take ?? 20) || 20);
  }

  @Get('templates')
  @ApiKeyScopes('delivery:read')
  listTemplates(
    @CurrentOrganizationId() organizationId: string,
    @Query('category') category?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.templates.list({ organizationId, category, status, search });
  }

  @Post('templates/sync')
  @MembershipRoles('OWNER', 'ADMIN')
  @ApiKeyScopes('delivery:write')
  syncTemplates(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Query('quiet') quiet?: string,
  ) {
    return this.templates.syncFromMeta(
      organizationId,
      actor?.id ?? null,
      actor ? (actor.role === UserRole.SUPER_ADMIN ? 'SUPER_ADMIN' : 'USER') : 'API_KEY',
      quiet === '1' || quiet === 'true',
    );
  }

  @Post('templates')
  @MembershipRoles('OWNER', 'ADMIN')
  @ApiKeyScopes('delivery:write')
  createTemplate(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Body() body: any,
  ) {
    return this.templates.create(
      organizationId,
      body ?? {},
      actor?.id ?? null,
      actor ? (actor.role === UserRole.SUPER_ADMIN ? 'SUPER_ADMIN' : 'USER') : 'API_KEY',
    );
  }

  @Patch('templates/:id')
  @MembershipRoles('OWNER', 'ADMIN')
  @ApiKeyScopes('delivery:write')
  updateTemplate(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.templates.updateDraft(
      id,
      organizationId,
      body ?? {},
      actor?.id ?? null,
      actor ? (actor.role === UserRole.SUPER_ADMIN ? 'SUPER_ADMIN' : 'USER') : 'API_KEY',
    );
  }

  @Post('templates/:id/submit')
  @MembershipRoles('OWNER', 'ADMIN')
  @ApiKeyScopes('delivery:write')
  submitTemplate(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Param('id') id: string,
  ) {
    return this.templates.submitToMeta(
      id,
      organizationId,
      actor?.id ?? null,
      actor ? (actor.role === UserRole.SUPER_ADMIN ? 'SUPER_ADMIN' : 'USER') : 'API_KEY',
    );
  }

  @Delete('templates/:id')
  @MembershipRoles('OWNER', 'ADMIN')
  @ApiKeyScopes('delivery:write')
  deleteTemplate(
    @CurrentOrganizationId() organizationId: string,
    @CurrentUser() actor: Actor | undefined,
    @Param('id') id: string,
  ) {
    return this.templates.remove(
      id,
      organizationId,
      actor?.id ?? null,
      actor ? (actor.role === UserRole.SUPER_ADMIN ? 'SUPER_ADMIN' : 'USER') : 'API_KEY',
    );
  }
}

@Controller('v1/admin/delivery')
@Roles(UserRole.SUPER_ADMIN)
export class AdminDeliveryController {
  constructor(
    private readonly policies: DeliveryPolicyService,
    private readonly analyticsService: DeliveryAnalyticsService,
    private readonly integrations: WhatsAppIntegrationService,
    private readonly templates: WhatsAppTemplateService,
  ) {}

  @Get('policy/:organizationId')
  policy(@Param('organizationId') organizationId: string) {
    return this.policies.get(organizationId);
  }

  @Patch('policy/:organizationId')
  updatePolicy(
    @CurrentUser() actor: Actor,
    @Param('organizationId') organizationId: string,
    @Body() body: any,
  ) {
    return this.policies.update(organizationId, body, { userId: actor.id, actorType: 'SUPER_ADMIN' });
  }

  @Get('analytics/:organizationId')
  analytics(@Param('organizationId') organizationId: string) {
    return this.analyticsService.get(organizationId);
  }

  @Get('whatsapp')
  whatsapp() {
    return this.integrations.get();
  }

  @Patch('whatsapp')
  updateWhatsapp(@CurrentUser() actor: Actor, @Body() body: any) {
    return this.integrations.update(actor.id, body);
  }

  @Get('templates')
  listTemplates(
    @Query('organizationId') organizationId?: string,
    @Query('category') category?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.templates.list({ organizationId, category, status, search });
  }

  @Post('templates/sync')
  syncTemplates(
    @CurrentUser() actor: Actor,
    @Query('organizationId') organizationId?: string,
    @Query('quiet') quiet?: string,
  ) {
    return this.templates.syncFromMeta(
      organizationId,
      actor.id,
      'SUPER_ADMIN',
      quiet === '1' || quiet === 'true',
    );
  }

  @Post('templates')
  createTemplate(@CurrentUser() actor: Actor, @Body() body: any) {
    return this.templates.create(body?.organizationId, body ?? {}, actor.id, 'SUPER_ADMIN');
  }

  @Patch('templates/:id')
  updateTemplate(@CurrentUser() actor: Actor, @Param('id') id: string, @Body() body: any) {
    return this.templates.updateDraft(id, undefined, body ?? {}, actor.id, 'SUPER_ADMIN');
  }

  @Post('templates/:id/submit')
  submitTemplate(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.templates.submitToMeta(id, undefined, actor.id, 'SUPER_ADMIN');
  }

  @Post('templates/:id/set-default-auth')
  setDefaultAuthTemplate(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.templates.setDefaultAuthTemplate(id, actor.id);
  }

  @Delete('templates/:id')
  deleteTemplate(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.templates.remove(id, undefined, actor.id, 'SUPER_ADMIN');
  }
}

@Controller('api/communication/v1/webhooks')
export class WhatsAppWebhookController {
  constructor(
    private readonly whatsapp: WhatsAppDeliveryService,
    private readonly router: SmartDeliveryRouter,
    private readonly integrations: WhatsAppIntegrationService,
  ) {}

  @Public()
  @Get('whatsapp')
  async verifySubscription(
    @Res() response: any,
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') verifyToken?: string,
    @Query('hub.challenge') challenge?: string,
  ) {
    if (mode !== 'subscribe' || !challenge || !await this.integrations.verifyWebhookToken(String(verifyToken ?? ''))) {
      throw new UnauthorizedException('Invalid WhatsApp webhook verification');
    }
    response.status(200).type('text/plain').send(challenge);
  }

  @Public()
  @Post('whatsapp')
  async receive(@Req() request: any) {
    const rawBody: Buffer | undefined = request.rawBody;
    if (!rawBody || !await this.whatsapp.verifyWebhookSignature(rawBody, String(request.headers['x-hub-signature-256'] ?? ''))) {
      throw new UnauthorizedException('Invalid WhatsApp webhook signature');
    }
    const payload = request.body ?? {};
    if (!payload || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) {
      throw new BadRequestException('Invalid WhatsApp webhook payload');
    }
    const statuses: any[] = [];
    for (const entry of payload.entry) {
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.changes)) {
        throw new BadRequestException('Invalid WhatsApp webhook entry');
      }
      for (const change of entry.changes) {
        if (!change || typeof change !== 'object') {
          throw new BadRequestException('Invalid WhatsApp webhook change');
        }
        if (change.value?.statuses === undefined) continue;
        if (change.field !== 'messages' || !Array.isArray(change.value.statuses)) {
          throw new BadRequestException('Invalid WhatsApp message status payload');
        }
        for (const status of change.value.statuses) {
          if (!status || typeof status.id !== 'string' || !status.id ||
              typeof status.status !== 'string') {
            throw new BadRequestException('Invalid WhatsApp message status');
          }
          // Meta also emits played, deleted, and warning events. A played
          // voice message is a delivery receipt; deleted/warning are not
          // delivery failures and must not trigger a paid-SMS fallback.
          if (['deleted', 'warning'].includes(status.status)) continue;
          if (!['sent', 'delivered', 'read', 'failed', 'played'].includes(status.status)) {
            throw new BadRequestException('Invalid WhatsApp message status');
          }
          statuses.push(status);
        }
      }
    }
    let processed = 0;
    for (const status of statuses) {
      const state: 'DELIVERED' | 'FAILED' | 'ACCEPTED' = ['delivered', 'read', 'played'].includes(status.status)
        ? 'DELIVERED' : status.status === 'failed' ? 'FAILED' : 'ACCEPTED';
      const rawCost = status.costCents ?? status.cost_cents;
      const costCents = typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0
        ? rawCost : null;
      await this.router.handleWhatsAppStatus(status.id, state, costCents);
      processed += 1;
    }
    return { ok: true, processed };
  }
}
