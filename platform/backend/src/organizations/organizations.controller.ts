import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { MembershipRole, UserRole } from '@prisma/client';
import {
  CurrentUser,
  MembershipRoles,
  OrganizationOptional,
} from '../common/auth';
import { OrganizationsService } from './organizations.service';

interface UserCtx { id: string; role: UserRole }

@Controller('v1/organizations')
export class OrganizationsController {
  constructor(private readonly orgs: OrganizationsService) {}

  @OrganizationOptional()
  @Get()
  list(@CurrentUser() user: UserCtx) {
    return this.orgs.listForUser(user.id, user.role === UserRole.SUPER_ADMIN);
  }

  @OrganizationOptional()
  @Post()
  create(@CurrentUser() user: UserCtx, @Body() body: { name?: string }) {
    return this.orgs.create(user.id, body.name ?? '');
  }

  @MembershipRoles('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')
  @Get(':id')
  getOne(
    @CurrentUser() user: UserCtx,
    @Param('id') id: string,
  ) {
    return this.orgs.getOne(user.id, id, user.role === UserRole.SUPER_ADMIN);
  }

  @MembershipRoles('OWNER', 'ADMIN')
  @Patch(':id')
  update(
    @CurrentUser() user: UserCtx,
    @Param('id') id: string,
    @Body() body: { name?: string; lowBatteryThreshold?: number },
  ) {
    return this.orgs.updateOrganization(user.id, id, body ?? {}, user.role === UserRole.SUPER_ADMIN);
  }

  @MembershipRoles('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')
  @Get(':id/members')
  members(@CurrentUser() user: UserCtx, @Param('id') id: string) {
    return this.orgs.listMembers(user.id, id, user.role === UserRole.SUPER_ADMIN);
  }

  @MembershipRoles('OWNER', 'ADMIN')
  @Post(':id/members')
  addMember(
    @CurrentUser() user: UserCtx,
    @Param('id') id: string,
    @Body() body: { email?: string; role?: MembershipRole },
  ) {
    return this.orgs.addMember(
      user.id, id, body.email ?? '', body.role ?? 'MEMBER',
      user.role === UserRole.SUPER_ADMIN,
    );
  }

  @MembershipRoles('OWNER', 'ADMIN')
  @Delete(':id/members/:userId')
  removeMember(
    @CurrentUser() user: UserCtx,
    @Param('id') id: string,
    @Param('userId') userId: string,
  ) {
    return this.orgs.removeMember(user.id, id, userId, user.role === UserRole.SUPER_ADMIN);
  }
}
