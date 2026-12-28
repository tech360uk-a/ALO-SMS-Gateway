import { Body, Controller, Get, Patch } from '@nestjs/common';
import { CurrentOrganizationId, CurrentUser, MembershipRoles } from '../common/auth';
import {
  BatteryAlertService,
  UpdateBatteryAlertPreferencesInput,
} from './battery-alert.service';

@Controller('v1/notifications/preferences')
@MembershipRoles('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')
export class AlertPreferencesController {
  constructor(private readonly alerts: BatteryAlertService) {}

  @Get()
  getPreferences(@CurrentOrganizationId() orgId: string) {
    return this.alerts.getPreferences(orgId);
  }

  @MembershipRoles('OWNER', 'ADMIN')
  @Patch()
  updatePreferences(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Body() body: UpdateBatteryAlertPreferencesInput,
  ) {
    return this.alerts.updatePreferences(orgId, user?.id ?? null, body);
  }
}
