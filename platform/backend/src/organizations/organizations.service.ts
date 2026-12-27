import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MembershipRole, UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { roleAtLeast } from '../common/auth';
import { randomHex } from '../common/security';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private slugify(name: string): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `${base || 'org'}-${randomHex(4)}`;
  }

  async assertMembership(
    userId: string,
    organizationId: string,
    minimum: MembershipRole = 'MEMBER',
    isSuperAdmin = false,
  ): Promise<MembershipRole> {
    if (isSuperAdmin) {
      const organization = await this.prisma.organization.findUnique({
        where: { id: organizationId }, select: { isActive: true },
      });
      if (!organization?.isActive) throw new ForbiddenException('Organization is not active');
      return 'OWNER';
    }
    const m = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: { organization: { select: { isActive: true } } },
    });
    if (!m?.organization.isActive || !roleAtLeast(m.role, minimum)) {
      throw new ForbiddenException('Insufficient organization membership/role');
    }
    return m.role;
  }

  async listForUser(userId: string, isSuperAdmin: boolean) {
    if (isSuperAdmin) {
      return this.prisma.organization.findMany({
        include: { plan: true, _count: { select: { devices: true, messages: true } } },
        orderBy: { createdAt: 'desc' },
      });
    }
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      include: {
        organization: {
          include: { plan: true, _count: { select: { devices: true, messages: true } } },
        },
      },
    });
    return memberships
      .filter((m) => m.organization.isActive)
      .map((m) => ({ ...m.organization, membershipRole: m.role }));
  }

  async create(userId: string, name: string) {
    const clean = name.trim();
    if (!clean) throw new BadRequestException('Organization name is required');
    const free = await this.prisma.plan.findUnique({ where: { name: 'FREE' } });
    const org = await this.prisma.organization.create({
      data: { name: clean, slug: this.slugify(clean), planId: free?.id },
    });
    await this.prisma.membership.create({
      data: { userId, organizationId: org.id, role: 'OWNER' },
    });
    await this.audit.record({
      organizationId: org.id,
      userId,
      actorType: 'USER',
      action: 'organization.create',
      entityType: 'Organization',
      entityId: org.id,
    });
    return org;
  }

  async getOne(userId: string, orgId: string, isSuperAdmin: boolean) {
    await this.assertMembership(userId, orgId, 'VIEWER', isSuperAdmin);
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      include: { plan: true },
    });
    if (!org) throw new NotFoundException('Organization not found');
    return org;
  }

  async rename(userId: string, orgId: string, name: string, isSuperAdmin: boolean) {
    return this.updateOrganization(userId, orgId, { name }, isSuperAdmin);
  }

  async updateOrganization(
    userId: string,
    orgId: string,
    input: { name?: string; lowBatteryThreshold?: number },
    isSuperAdmin: boolean,
  ) {
    await this.assertMembership(userId, orgId, 'ADMIN', isSuperAdmin);
    const data: { name?: string; lowBatteryThreshold?: number } = {};
    if (input.name !== undefined) {
      const clean = input.name.trim();
      if (!clean) throw new BadRequestException('Organization name is required');
      data.name = clean;
    }
    if (input.lowBatteryThreshold !== undefined) {
      const threshold = Number(input.lowBatteryThreshold);
      if (!Number.isInteger(threshold) || threshold < 5 || threshold > 50) {
        throw new BadRequestException('lowBatteryThreshold must be an integer between 5 and 50');
      }
      data.lowBatteryThreshold = threshold;
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException('No updatable fields provided');
    }
    const updated = await this.prisma.organization.update({ where: { id: orgId }, data });
    if (data.lowBatteryThreshold !== undefined) {
      await this.audit.record({
        organizationId: orgId,
        userId,
        actorType: 'USER',
        action: 'organization.preferences.update',
        entityType: 'Organization',
        entityId: orgId,
        detail: `lowBatteryThreshold=${data.lowBatteryThreshold}`,
      });
    }
    return updated;
  }

  async listMembers(userId: string, orgId: string, isSuperAdmin: boolean) {
    await this.assertMembership(userId, orgId, 'MEMBER', isSuperAdmin);
    return this.prisma.membership.findMany({
      where: { organizationId: orgId },
      include: { user: { select: { id: true, email: true, name: true, role: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  async addMember(
    actorId: string,
    orgId: string,
    email: string,
    role: MembershipRole,
    isSuperAdmin: boolean,
  ) {
    const actorRole = await this.assertMembership(actorId, orgId, 'ADMIN', isSuperAdmin);
    if (!['VIEWER', 'MEMBER', 'ADMIN', 'OWNER'].includes(role)) {
      throw new BadRequestException('Invalid membership role');
    }
    if (!isSuperAdmin && actorRole === 'ADMIN' && ['ADMIN', 'OWNER'].includes(role)) {
      throw new ForbiddenException('ADMIN cannot assign ADMIN or OWNER roles');
    }
    if (!isSuperAdmin && actorRole !== 'OWNER' && role === 'OWNER') {
      throw new ForbiddenException('Only OWNER can assign the OWNER role');
    }
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
    });
    if (!user) {
      throw new NotFoundException('No registered user with that email; invite after they register');
    }
    const existing = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId: user.id, organizationId: orgId } },
      select: { role: true },
    });
    if (!isSuperAdmin && existing?.role === 'OWNER' && actorRole !== 'OWNER') {
      throw new ForbiddenException('Only OWNER can change an OWNER membership');
    }
    if (!isSuperAdmin && user.id === actorId && existing && existing.role !== role && actorRole !== 'OWNER') {
      throw new ForbiddenException('A non-OWNER cannot change their own membership role');
    }
    const membership = await this.prisma.membership.upsert({
      where: { userId_organizationId: { userId: user.id, organizationId: orgId } },
      create: { userId: user.id, organizationId: orgId, role },
      update: { role },
    });
    await this.audit.record({
      organizationId: orgId,
      userId: actorId,
      actorType: 'USER',
      action: 'organization.member.upsert',
      entityType: 'Membership',
      entityId: membership.id,
      detail: `member=${user.email} role=${role}`,
    });
    return membership;
  }

  async removeMember(
    actorId: string,
    orgId: string,
    memberUserId: string,
    isSuperAdmin: boolean,
  ) {
    const actorRole = await this.assertMembership(actorId, orgId, 'ADMIN', isSuperAdmin);
    if (actorId === memberUserId && !isSuperAdmin) {
      throw new BadRequestException('Transfer ownership before leaving');
    }
    const target = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId: memberUserId, organizationId: orgId } },
    });
    if (!target) throw new NotFoundException('Membership not found');
    if (!isSuperAdmin && actorRole !== 'OWNER' && ['ADMIN', 'OWNER'].includes(target.role)) {
      throw new ForbiddenException('Only OWNER can remove ADMIN or OWNER memberships');
    }
    if (target.role === 'OWNER') {
      const owners = await this.prisma.membership.count({
        where: { organizationId: orgId, role: 'OWNER' },
      });
      if (owners <= 1) throw new BadRequestException('Cannot remove the last OWNER');
    }
    await this.prisma.membership.delete({ where: { id: target.id } });
    await this.audit.record({
      organizationId: orgId,
      userId: actorId,
      actorType: 'USER',
      action: 'organization.member.remove',
      entityId: target.id,
    });
    return { ok: true };
  }
}

export { UserRole };
