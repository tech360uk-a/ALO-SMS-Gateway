import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { MembershipRole, UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault, constantTimeEqual, sha256Hex } from './security';
import { RateLimitService } from './rate-limit';

export const IS_PUBLIC_KEY = 'isPublic';
export const ROLES_KEY = 'requiredRoles';
export const MEMBERSHIP_ROLES_KEY = 'requiredMembershipRoles';
export const API_KEY_SCOPES_KEY = 'requiredApiKeyScopes';
export const DEVICE_AUTH_KEY = 'deviceAuth';
export const SELF_AUTH_KEY = 'selfAuth';
export const ORGANIZATION_OPTIONAL_KEY = 'organizationOptional';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);
export const MembershipRoles = (...roles: MembershipRole[]) =>
  SetMetadata(MEMBERSHIP_ROLES_KEY, roles);
export const ApiKeyScopes = (...scopes: string[]) =>
  SetMetadata(API_KEY_SCOPES_KEY, scopes);
/** Route requires a paired-device token and X-ALO-Device-Id. */
export const DeviceAuth = () => SetMetadata(DEVICE_AUTH_KEY, true);
/** Self-service routes do not require an organization to be selected. */
export const SelfAuth = () => SetMetadata(SELF_AUTH_KEY, true);
/** Routes such as organization list/create may run without a selected org. */
export const OrganizationOptional = () => SetMetadata(ORGANIZATION_OPTIONAL_KEY, true);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user,
);
export const CurrentOrganizationId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest().organizationId,
);
export const CurrentApiKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().apiKey,
);
export const CurrentDevice = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().device,
);

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
}

const ROLE_RANK: Record<MembershipRole, number> = {
  VIEWER: 0,
  MEMBER: 1,
  ADMIN: 2,
  OWNER: 3,
};

export function roleAtLeast(actual: MembershipRole, minimum: MembershipRole): boolean {
  return (ROLE_RANK[actual] ?? -1) >= (ROLE_RANK[minimum] ?? Number.MAX_SAFE_INTEGER);
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly vault: EncryptionVault,
    private readonly rateLimit: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ])) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const isDeviceRoute = this.reflector.getAllAndOverride<boolean>(DEVICE_AUTH_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isDeviceRoute) {
      await this.authenticateDevice(req);
      return true;
    }

    const apiKeyCandidate = this.extractApiKey(req);
    if (apiKeyCandidate) {
      await this.authenticateApiKey(req, context, apiKeyCandidate);
    } else {
      await this.authenticateUser(req, context);
    }
    this.enforceMembershipPolicy(context, req);
    return true;
  }

  private bearer(req: any): string | null {
    const h = String(req.headers.authorization ?? '');
    return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : null;
  }

  private extractApiKey(req: any): string | null {
    const header = req.headers['x-api-key'];
    if (typeof header === 'string' && header.trim()) return header.trim();
    const bearer = this.bearer(req);
    if (bearer && bearer.startsWith('alo_')) return bearer;
    return null;
  }

  private async authenticateDevice(req: any): Promise<void> {
    const deviceId = String(req.headers['x-alo-device-id'] ?? '');
    const token = this.bearer(req);
    if (!deviceId || !token) {
      throw new UnauthorizedException('Device credentials required');
    }
    const device = await this.prisma.device.findUnique({
      where: { id: deviceId },
      include: { organization: true },
    });
    if (
      !device ||
      !device.deviceTokenHash ||
      !constantTimeEqual(sha256Hex(token), device.deviceTokenHash)
    ) {
      throw new UnauthorizedException('Invalid device token');
    }
    if (device.tokenExpiresAt && device.tokenExpiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Device token expired');
    }
    if (device.status !== 'ACTIVE') {
      throw new UnauthorizedException('Device is not active');
    }
    if (!device.organization.isActive) {
      throw new UnauthorizedException('Organization is not active');
    }
    req.device = { id: device.id, organizationId: device.organizationId, status: device.status };
    req.organizationId = device.organizationId;
    req.deviceSecret = device.deviceSecretEnc
      ? this.vault.decrypt(device.deviceSecretEnc)
      : null;
    req.authType = 'DEVICE';
  }

  private async authenticateApiKey(
    req: any,
    context: ExecutionContext,
    candidate: string,
  ): Promise<void> {
    const key = await this.prisma.apiKey.findUnique({
      where: { keyHash: sha256Hex(candidate) },
      include: { organization: true },
    });
    if (!key || !key.isActive || !key.organization.isActive) {
      throw new UnauthorizedException('Invalid API key');
    }
    if (key.expiresAt && key.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('API key expired');
    }

    const required = this.reflector.getAllAndOverride<string[] | undefined>(API_KEY_SCOPES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    // Default deny: an API key is never sufficient by itself for a route that
    // has not explicitly declared the scopes it accepts.
    if (!required?.length) {
      throw new ForbiddenException('API key is not authorized for this route');
    }
    const missing = required.filter((s) => !key.scopes.includes(s));
    if (missing.length) {
      throw new ForbiddenException(`API key missing scope(s): ${missing.join(', ')}`);
    }
    if (!(await this.rateLimit.tryAcquire(`apikey:${key.id}`, 600, 60_000))) {
      throw new HttpException('API key rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    req.apiKey = key;
    req.organizationId = key.organizationId;
    req.authType = 'API_KEY';
    void this.prisma.apiKey
      .update({
        where: { id: key.id },
        data: { lastUsedAt: new Date(), requestCount: { increment: 1 } },
      })
      .catch(() => undefined);
  }

  private async authenticateUser(req: any, context: ExecutionContext): Promise<void> {
    const token = this.bearer(req);
    if (!token) throw new UnauthorizedException('Authentication required');
    let payload: { sub: string; email: string; role: UserRole };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.isActive) throw new UnauthorizedException('User not found or inactive');
    req.user = { id: user.id, email: user.email, role: user.role } as AuthenticatedUser;
    req.authType = 'USER';

    const headerOrg = req.headers['x-organization-id'];
    const selfAuth = this.reflector.getAllAndOverride<boolean>(SELF_AUTH_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const organizationOptional = this.reflector.getAllAndOverride<boolean>(
      ORGANIZATION_OPTIONAL_KEY,
      [context.getHandler(), context.getClass()],
    );
    if ((selfAuth || organizationOptional) && !headerOrg) {
      return;
    }

    const requiredGlobalRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const isSuperAdminRoute =
      user.role === UserRole.SUPER_ADMIN && requiredGlobalRoles?.includes(UserRole.SUPER_ADMIN);
    const memberships = await this.prisma.membership.findMany({
      where: { userId: user.id },
      include: { organization: true },
    });

    if (headerOrg) {
      const membership = memberships.find((x) => x.organizationId === headerOrg);
      if (!membership) {
        if (!isSuperAdminRoute && user.role !== UserRole.SUPER_ADMIN) {
          throw new ForbiddenException('Not a member of the requested organization');
        }
        const organization = await this.prisma.organization.findUnique({
          where: { id: headerOrg },
          select: { isActive: true },
        });
        if (!organization?.isActive) {
          throw new ForbiddenException('Organization is not active');
        }
        req.organizationId = headerOrg;
        return;
      }
      if (!membership.organization.isActive) {
        throw new ForbiddenException('Organization is not active');
      }
      req.organizationId = membership.organizationId;
      req.membershipRole = membership.role;
      return;
    }

    // Super Admin routes do not require a customer membership. Customer routes
    // still require an explicit, active organization membership.
    if (isSuperAdminRoute) {
      if (memberships.length === 1 && memberships[0].organization.isActive) {
        req.organizationId = memberships[0].organizationId;
        req.membershipRole = memberships[0].role;
      }
      return;
    }
    if (memberships.length === 1) {
      if (!memberships[0].organization.isActive) {
        throw new ForbiddenException('Organization is not active');
      }
      req.organizationId = memberships[0].organizationId;
      req.membershipRole = memberships[0].role;
    } else if (memberships.length === 0) {
      throw new ForbiddenException('User has no organization membership');
    } else {
      throw new ForbiddenException(
        'Organization context required: send x-organization-id header',
      );
    }
  }

  private enforceMembershipPolicy(context: ExecutionContext, req: any): void {
    if (req.authType !== 'USER') return;
    const required = this.reflector.getAllAndOverride<MembershipRole[] | undefined>(
      MEMBERSHIP_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    const isSuperAdmin = req.user?.role === UserRole.SUPER_ADMIN;
    if (required && !isSuperAdmin) {
      if (!req.membershipRole || !required.includes(req.membershipRole)) {
        throw new ForbiddenException('Insufficient organization membership/role');
      }
    }

    const method = String(req.method ?? 'GET').toUpperCase();
    const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(method);
    const path = String(req.path ?? req.originalUrl ?? '').split('?')[0];
    const readOnlySafeMutation =
      path.startsWith('/v1/notifications/') && method === 'PATCH';
    if (
      !isSuperAdmin &&
      req.membershipRole === 'VIEWER' &&
      !readOnly &&
      !readOnlySafeMutation &&
      (required || req.organizationId)
    ) {
      throw new ForbiddenException('VIEWER membership is read-only');
    }
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required?.length) return true;
    const req = context.switchToHttp().getRequest();
    if (!req.user || !required.includes(req.user.role)) {
      throw new ForbiddenException('Insufficient privileges');
    }
    return true;
  }
}
