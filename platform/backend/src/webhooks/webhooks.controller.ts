import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import {
  ApiKeyScopes,
  CurrentOrganizationId,
  CurrentUser,
  MembershipRoles,
} from '../common/auth';
import { UpdateWebhookRetryPolicyInput, WebhooksService } from './webhooks.service';

@Controller('v1/webhooks')
@MembershipRoles('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @ApiKeyScopes('webhooks:read')
  @Get()
  list(@CurrentOrganizationId() orgId: string) {
    return this.webhooks.list(orgId);
  }

  @ApiKeyScopes('webhooks:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Post()
  create(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Body() body: { name: string; url: string; events: string[] },
  ) {
    return this.webhooks.create(orgId, user?.id ?? null, body);
  }

  @ApiKeyScopes('webhooks:read')
  @Get('settings')
  getSettings(@CurrentOrganizationId() orgId: string) {
    return this.webhooks.getSettings(orgId);
  }

  @ApiKeyScopes('webhooks:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Patch('settings')
  updateSettings(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Body() body: UpdateWebhookRetryPolicyInput,
  ) {
    return this.webhooks.updateSettings(orgId, user?.id ?? null, body);
  }

  @ApiKeyScopes('webhooks:read')
  @Get(':id')
  getOne(@CurrentOrganizationId() orgId: string, @Param('id') id: string) {
    return this.webhooks.getOne(orgId, id);
  }

  @ApiKeyScopes('webhooks:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Patch(':id')
  update(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Param('id') id: string,
    @Body() body: { name?: string; url?: string; events?: string[]; isActive?: boolean },
  ) {
    return this.webhooks.update(orgId, user?.id ?? null, id, body);
  }

  @ApiKeyScopes('webhooks:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Delete(':id')
  remove(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Param('id') id: string,
  ) {
    return this.webhooks.remove(orgId, user?.id ?? null, id);
  }

  @ApiKeyScopes('webhooks:read')
  @Get(':id/deliveries')
  deliveries(@CurrentOrganizationId() orgId: string, @Param('id') id: string) {
    return this.webhooks.listDeliveries(orgId, id);
  }
}
