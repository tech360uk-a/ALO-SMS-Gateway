import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { DeviceStatus } from '@prisma/client';
import {
  ApiKeyScopes,
  CurrentDevice,
  CurrentOrganizationId,
  CurrentUser,
  DeviceAuth,
  MembershipRoles,
  Public,
} from '../common/auth';
import { constantTimeEqual, hmacSha256Hex } from '../common/security';
import { DevicesService, SimTelemetryInput } from './devices.service';
import { BatteryAlertService } from './battery-alert.service';

interface SimpleReq {
  headers: Record<string, string | string[] | undefined>;
  deviceSecret?: string | null;
}

function header(req: SimpleReq, name: string): string {
  const v = req.headers[name.toLowerCase()];
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

function verifySignature(req: SimpleReq, expectedPayload: string, deviceId: string) {
  const secret = req.deviceSecret;
  const ts = header(req, 'x-alo-timestamp');
  const sig = header(req, 'x-alo-signature');
  if (!secret || !sig || !ts) throw new UnauthorizedException('Device signature required');
  const now = Number(ts);
  if (!Number.isFinite(now) || Math.abs(Date.now() - now) > 300_000) {
    throw new UnauthorizedException('Device signature timestamp outside tolerance');
  }
  const expected = hmacSha256Hex(secret, expectedPayload);
  if (!constantTimeEqual(expected, sig.toLowerCase())) {
    throw new UnauthorizedException('Invalid device signature');
  }
  // The signature payload is built from the authenticated ID by callers.
  void deviceId;
}

function authenticatedDeviceId(requested: unknown, device: { id: string }): string {
  const value = String(requested ?? '').trim();
  if (value && value !== device.id) {
    throw new ForbiddenException('Device ID does not match the authenticated device');
  }
  return device.id;
}

@Controller('api/internal/communication')
export class InternalDevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Public()
  @Post('devices/enroll')
  enroll(@Body() body: any) {
    return this.devices.enroll({
      enrollmentToken: String(body?.enrollmentToken ?? ''),
      deviceId: String(body?.deviceId ?? ''),
      deviceName: String(body?.deviceName ?? ''),
      model: body?.model ?? undefined,
      manufacturer: body?.manufacturer ?? undefined,
      androidVersion: body?.androidVersion ?? undefined,
      appVersion: body?.appVersion ?? undefined,
      recovery: body?.recovery === true,
      sims: (body?.sims ?? []) as SimTelemetryInput[],
    });
  }

  @DeviceAuth()
  @Post('devices/heartbeat')
  heartbeat(
    @Body() body: any,
    @CurrentDevice() device: { id: string; organizationId: string },
    @Req() req: SimpleReq,
  ) {
    const deviceId = authenticatedDeviceId(body?.deviceId, device);
    const ts = header(req, 'x-alo-timestamp');
    verifySignature(req, `${deviceId}:${ts}:heartbeat`, deviceId);
    return this.devices.heartbeat(deviceId, device.organizationId, {
      batteryPercent: body?.batteryPercent,
      isCharging: body?.isCharging,
      networkType: body?.networkType,
      signalDbm: body?.signalDbm ?? null,
      queueDepth: body?.queueDepth,
      sims: (body?.sims ?? []) as SimTelemetryInput[],
    });
  }

  @DeviceAuth()
  @Post('devices/token/rotate')
  rotate(
    @Body() body: any,
    @CurrentDevice() device: { id: string; organizationId: string },
  ) {
    const deviceId = authenticatedDeviceId(body?.deviceId, device);
    return this.devices.rotateToken(deviceId, device.organizationId, body?.reason);
  }

  @DeviceAuth()
  @Post('devices/revoke')
  revoke(
    @Body() body: any,
    @CurrentDevice() device: { id: string; organizationId: string },
  ) {
    const deviceId = authenticatedDeviceId(body?.deviceId, device);
    return this.devices.revoke(deviceId, device.organizationId, 'device-self', body?.reason);
  }
}

@Controller('v1/devices')
@MembershipRoles('OWNER', 'ADMIN', 'MEMBER', 'VIEWER')
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly batteryAlerts: BatteryAlertService,
  ) {}

  @ApiKeyScopes('devices:read')
  @Get()
  list(@CurrentOrganizationId() orgId: string) {
    return this.devices.listDevices(orgId);
  }

  @ApiKeyScopes('devices:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Post('pairing-sessions')
  createPairing(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Body() body: { label?: string; publicBaseUrl?: string; deviceId?: string },
  ) {
    return this.devices.createPairingSession(orgId, user?.id ?? null, body?.label, body?.deviceId);
  }

  @ApiKeyScopes('devices:read')
  @Get('pairing-sessions')
  listPairing(@CurrentOrganizationId() orgId: string) {
    return this.devices.listPairingSessions(orgId);
  }

  @ApiKeyScopes('devices:read')
  @Get(':id')
  getOne(@CurrentOrganizationId() orgId: string, @Param('id') id: string) {
    return this.devices.getDevice(orgId, id);
  }

  @ApiKeyScopes('devices:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Post('enrollment-tokens')
  createEnrollment(
    @CurrentOrganizationId() orgId: string,
    @Body() body: { label?: string; expiresAt?: string; deviceId?: string; recovery?: boolean },
  ) {
    return this.devices.createEnrollmentToken(
      orgId,
      body?.label,
      body?.expiresAt,
      body?.deviceId,
      body?.recovery === true,
    );
  }

  @ApiKeyScopes('devices:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Post(':id/suspend')
  suspend(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Param('id') id: string,
  ) {
    return this.devices.setStatus(orgId, id, DeviceStatus.SUSPENDED, user?.id ?? null);
  }

  @ApiKeyScopes('devices:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Post(':id/activate')
  activate(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Param('id') id: string,
  ) {
    return this.devices.setStatus(orgId, id, DeviceStatus.ACTIVE, user?.id ?? null);
  }

  @ApiKeyScopes('devices:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Post(':id/test-battery-webhook')
  testBatteryWebhook(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Param('id') id: string,
  ) {
    return this.batteryAlerts.testBatteryWebhookDispatch(orgId, id, user?.id ?? null);
  }

  @ApiKeyScopes('devices:write')
  @MembershipRoles('OWNER', 'ADMIN')
  @Delete(':id')
  revoke(
    @CurrentOrganizationId() orgId: string,
    @CurrentUser() user: { id: string } | undefined,
    @Param('id') id: string,
  ) {
    return this.devices.setStatus(orgId, id, DeviceStatus.REVOKED, user?.id ?? null);
  }
}

export { verifySignature };
