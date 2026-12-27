import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiKeyScopes,
  CurrentApiKey,
  CurrentDevice,
  CurrentOrganizationId,
  CurrentUser,
  DeviceAuth,
  MembershipRoles,
  Public,
} from '../common/auth';
import { constantTimeEqual, hmacSha256Hex } from '../common/security';
import { MessagesService } from './messages.service';

interface ReqLike {
  headers: Record<string, string | string[] | undefined>;
  deviceSecret?: string | null;
}

function header(req: ReqLike, name: string): string {
  const v = req.headers[name.toLowerCase()];
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

function verifyStatusSignature(req: ReqLike, deviceId: string, jobId: string, status: string) {
  const secret = req.deviceSecret;
  const ts = header(req, 'x-alo-timestamp');
  const sig = header(req, 'x-alo-signature');
  if (!secret || !sig || !ts) throw new UnauthorizedException('Device signature required');
  const now = Number(ts);
  if (!Number.isFinite(now) || Math.abs(Date.now() - now) > 300_000) {
    throw new UnauthorizedException('Device signature timestamp outside tolerance');
  }
  const expected = hmacSha256Hex(secret, `${deviceId}:${jobId}:${status}:${ts}`);
  if (!constantTimeEqual(expected, sig.toLowerCase())) {
    throw new UnauthorizedException('Invalid device signature');
  }
}

function authenticatedDeviceId(requested: unknown, device: { id: string }): string {
  const value = String(requested ?? '').trim();
  if (value && value !== device.id) {
    throw new ForbiddenException('Device ID does not match the authenticated device');
  }
  return device.id;
}

@Controller('api/internal/communication')
export class InternalJobsController {
  constructor(private readonly messages: MessagesService) {}

  @DeviceAuth()
  @Get('jobs/poll')
  poll(
    @CurrentDevice() device: { id: string; organizationId: string },
    @Query('deviceId') deviceIdQuery: string,
    @Query('limit') limitRaw: string,
  ) {
    const deviceId = authenticatedDeviceId(deviceIdQuery, device);
    const limit = Number.isFinite(Number(limitRaw)) ? Number(limitRaw) : 10;
    return this.messages
      .pollForDevice(device.organizationId, deviceId, limit)
      .then((jobs) => ({ ok: true, jobs, serverTime: Date.now() }));
  }

  @DeviceAuth()
  @Get('jobs/:jobId')
  async jobStatus(
    @Param('jobId') jobId: string,
    @CurrentDevice() device: { id: string; organizationId: string },
  ) {
    return this.messages.getDeviceJobStatus(device.organizationId, device.id, jobId);
  }

  @DeviceAuth()
  @Post('jobs/:jobId/status')
  async reportStatus(
    @Param('jobId') jobId: string,
    @Body() body: any,
    @CurrentDevice() device: { id: string; organizationId: string },
    @Req() req: ReqLike,
  ) {
    const deviceId = authenticatedDeviceId(body?.deviceId, device);
    const status = String(body?.status ?? '');
    verifyStatusSignature(req, deviceId, jobId, status);
    const bodyAttemptId = body?.attemptId == null ? undefined : String(body.attemptId);
    if (bodyAttemptId && bodyAttemptId !== jobId) {
      throw new ForbiddenException('Attempt ID must match the signed job ID');
    }
    const updated = await this.messages.applyDeviceStatus({
      organizationId: device.organizationId,
      deviceId,
      jobId,
      statusApiValue: status,
      segmentCount: body?.segmentCount,
      errorCode: body?.errorCode ?? null,
      errorMessage: body?.errorMessage ?? null,
    });
    return { ok: true, status: updated.status, message: 'Status recorded' };
  }

  @DeviceAuth()
  @Post('devices/inbound')
  async inbound(
    @Body() body: any,
    @CurrentDevice() device: { id: string; organizationId: string },
  ) {
    const result = await this.messages.recordInbound({
      organizationId: device.organizationId,
      deviceId: authenticatedDeviceId(body?.deviceId, device),
      messageId: String(body?.messageId ?? ''),
      from: String(body?.from ?? ''),
      body: String(body?.body ?? ''),
      subscriptionId: body?.subscriptionId ?? null,
      slotIndex: body?.slotIndex ?? null,
      receivedAt: Number(body?.receivedAt ?? Date.now()),
    });
    return {
      ok: true,
      status: result.duplicate ? 'DUPLICATE' : 'RECORDED',
      message: result.duplicate ? 'Duplicate ignored' : 'Inbound SMS recorded',
    };
  }
}

interface ApiKeyCtx { id: string }
interface UserCtx { id: string }

@Controller('api/communication/v1')
export class PublicApiController {
  constructor(private readonly messages: MessagesService) {}

  @Public()
  @Get('health')
  health() {
    return {
      ok: true,
      status: 'UP',
      version: '1.0.0',
      services: { database: 'UP' },
      timestamp: new Date().toISOString(),
    };
  }

  @ApiKeyScopes('usage:read')
  @Get('usage')
  usage(@CurrentOrganizationId() orgId: string) {
    return this.messages.usage(orgId);
  }

  @ApiKeyScopes('sms:send')
  @Post('sms/send')
  async sendSms(
    @CurrentOrganizationId() orgId: string,
    @CurrentApiKey() apiKey: ApiKeyCtx,
    @Body() body: { to: string; message: string; simSlot?: number; idempotencyKey?: string; preferredDeviceId?: string },
  ) {
    const created = await this.messages.create({
      organizationId: orgId,
      to: body.to,
      body: body.message,
      idempotencyKey: body.idempotencyKey ?? null,
      preferredDeviceId: body.preferredDeviceId ?? null,
      createdByApiKeyId: apiKey.id,
    });
    return {
      ok: true,
      requestId: created.id,
      messageId: created.id,
      status: created.status.toLowerCase(),
      message: 'SMS accepted',
    };
  }
}

@Controller('v1')
@MembershipRoles('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @ApiKeyScopes('sms:send')
  @Post('messages')
  async create(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: UserCtx | undefined,
    @CurrentApiKey() apiKey: ApiKeyCtx | undefined,
    @Body() body: { to: string; body?: string; message?: string; idempotencyKey?: string; preferredDeviceId?: string },
  ) {
    return this.messages.create({
      organizationId: orgId,
      to: body.to,
      body: body.body ?? body.message ?? '',
      idempotencyKey: body.idempotencyKey ?? null,
      preferredDeviceId: body.preferredDeviceId ?? null,
      createdByApiKeyId: apiKey?.id ?? null,
      actorUserId: user?.id ?? null,
    });
  }

  @ApiKeyScopes('sms:read')
  @Get('messages')
  list(
    @CurrentOrganizationId() orgId: string,
    @Query('status') status?: string,
    @Query('campaignId') campaignId?: string,
    @Query('search') search?: string,
    @Query('take') takeRaw?: string,
    @Query('skip') skipRaw?: string,
  ) {
    return this.messages.list(orgId, {
      status,
      campaignId,
      search,
      take: Math.min(Math.max(Number(takeRaw ?? 50) || 50, 1), 200),
      skip: Math.max(Number(skipRaw ?? 0) || 0, 0),
    });
  }

  @ApiKeyScopes('sms:read')
  @Get('messages/stats')
  stats(@CurrentOrganizationId() orgId: string) {
    return this.messages.statsByStatus(orgId);
  }

  @ApiKeyScopes('sms:read')
  @Get('messages/:id')
  getOne(@CurrentOrganizationId() orgId: string, @Param('id') id: string) {
    return this.messages.getOne(orgId, id);
  }

  @ApiKeyScopes('sms:write')
  @Post('messages/cancel')
  cancel(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: UserCtx | undefined,
    @Body() body: { ids: string[] },
  ) {
    return this.messages
      .cancelQueued(orgId, body.ids ?? [], user?.id ?? null)
      .then((count) => ({ ok: true, cancelled: count }));
  }

  @ApiKeyScopes('inbox:read')
  @Get('inbound')
  inbound(
    @CurrentOrganizationId() orgId: string,
    @Query('take') takeRaw?: string,
    @Query('skip') skipRaw?: string,
  ) {
    return this.messages.listInbound(
      orgId,
      Math.min(Math.max(Number(takeRaw ?? 50) || 50, 1), 200),
      Math.max(Number(skipRaw ?? 0) || 0, 0),
    );
  }

  @ApiKeyScopes('usage:read')
  @Get('usage')
  usage(@CurrentOrganizationId() orgId: string) {
    return this.messages.usage(orgId);
  }
}
