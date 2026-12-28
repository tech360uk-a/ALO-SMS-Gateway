import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { DeviceStatus, Prisma } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault, randomHex, sha256Hex } from '../common/security';
import { RateLimitService } from '../common/rate-limit';
import { AuditService } from '../audit/audit.service';
import { BatteryAlertService } from './battery-alert.service';

export interface SimTelemetryInput {
  subscriptionId: number;
  slotIndex: number;
  carrierName?: string;
  countryIso?: string;
  mccMnc?: string;
  isRoaming?: boolean;
  isEnabled?: boolean;
  signalLevel?: number;
  signalDbm?: number | null;
}

export const DEVICE_TOKEN_TTL_MS = 90 * 24 * 3600_000;
export const PAIRING_TTL_MS = 10 * 60_000;
const DEVICE_ID = /^[A-Za-z0-9_-]{8,128}$/;

interface ConsumedEnrollmentToken {
  organizationId: string;
  deviceId: string | null;
  recovery: boolean;
}

@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    private readonly batteryAlerts: BatteryAlertService,
  ) {}

  devicePolicy() {
    return {
      pollingIntervalSeconds: 15,
      heartbeatIntervalSeconds: 60,
      maxMessagesPerMinute: 60,
      maxMessagesPerHour: 1000,
    };
  }

  private async consume(
    key: string,
    max: number,
    windowMs: number,
  ): Promise<void> {
    if (!(await this.rateLimit.tryAcquire(key, max, windowMs))) {
      throw new HttpException('Rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Atomically consume a pairing/enrollment token and bind it to one device. */
  private async consumeEnrollmentToken(
    token: string,
    deviceId: string,
  ): Promise<ConsumedEnrollmentToken> {
    if (!token || token.length < 8 || token.length > 256) {
      throw new UnauthorizedException('Invalid enrollment token');
    }
    const hash = sha256Hex(token);
    const now = new Date();
    await this.consume(`enroll:${hash.slice(0, 32)}`, 20, 3600_000);

    const pairing = await this.prisma.pairingSession.findUnique({ where: { tokenHash: hash } });
    if (pairing) {
      if (pairing.deviceId && pairing.deviceId !== deviceId) {
        throw new UnauthorizedException('Pairing token is bound to another device');
      }
      const consumed = await this.prisma.pairingSession.updateMany({
        where: {
          id: pairing.id,
          consumedAt: null,
          expiresAt: { gt: now },
        },
        data: { consumedAt: now, deviceId },
      });
      if (consumed.count !== 1) {
        throw new UnauthorizedException('Pairing token expired or already used');
      }
      return { organizationId: pairing.organizationId, deviceId, recovery: false };
    }

    const enrollment = await this.prisma.enrollmentToken.findUnique({ where: { tokenHash: hash } });
    if (enrollment) {
      if (enrollment.deviceId && enrollment.deviceId !== deviceId) {
        throw new UnauthorizedException('Enrollment token is bound to another device');
      }
      const consumed = await this.prisma.enrollmentToken.updateMany({
        where: {
          id: enrollment.id,
          isActive: true,
          consumedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        data: {
          consumedAt: now,
          isActive: false,
          deviceId: enrollment.deviceId ?? deviceId,
        },
      });
      if (consumed.count !== 1) {
        throw new UnauthorizedException('Enrollment token expired or already used');
      }
      return {
        organizationId: enrollment.organizationId,
        deviceId: enrollment.deviceId ?? deviceId,
        recovery: enrollment.recovery,
      };
    }
    throw new UnauthorizedException('Invalid enrollment token');
  }

  private async upsertSims(deviceId: string, sims: SimTelemetryInput[] | undefined) {
    for (const s of sims ?? []) {
      if (!Number.isInteger(s.subscriptionId) || s.subscriptionId < 0 || s.subscriptionId > 1_000_000) {
        throw new BadRequestException('Invalid SIM subscription ID');
      }
      if (!Number.isInteger(s.slotIndex) || s.slotIndex < 0 || s.slotIndex > 1_000) {
        throw new BadRequestException('Invalid SIM slot index');
      }
      await this.prisma.simInfo.upsert({
        where: { deviceId_subscriptionId: { deviceId, subscriptionId: s.subscriptionId } },
        create: {
          deviceId,
          subscriptionId: s.subscriptionId,
          slotIndex: s.slotIndex,
          carrierName: s.carrierName ?? null,
          countryIso: s.countryIso ?? null,
          mccMnc: s.mccMnc ?? null,
          isRoaming: s.isRoaming ?? false,
          isEnabled: s.isEnabled ?? true,
          signalLevel: s.signalLevel ?? null,
          signalDbm: s.signalDbm ?? null,
        },
        update: {
          slotIndex: s.slotIndex,
          carrierName: s.carrierName ?? null,
          countryIso: s.countryIso ?? null,
          mccMnc: s.mccMnc ?? null,
          isRoaming: s.isRoaming ?? false,
          isEnabled: s.isEnabled ?? true,
          signalLevel: s.signalLevel ?? null,
          signalDbm: s.signalDbm ?? null,
        },
      });
    }
  }

  async enroll(input: {
    enrollmentToken: string;
    deviceId: string;
    deviceName: string;
    model?: string;
    manufacturer?: string;
    androidVersion?: string;
    appVersion?: string;
    recovery?: boolean;
    sims?: SimTelemetryInput[];
  }) {
    const deviceId = (input.deviceId ?? '').trim();
    if (!DEVICE_ID.test(deviceId)) {
      throw new BadRequestException('deviceId must be 8–128 safe characters');
    }
    const consumed = await this.consumeEnrollmentToken(input.enrollmentToken, deviceId);
    const organizationId = consumed.organizationId;
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      include: { plan: true },
    });
    if (!org || !org.isActive) throw new ForbiddenException('Organization unavailable');

    const existing = await this.prisma.device.findUnique({ where: { id: deviceId } });
    if (existing && existing.organizationId !== organizationId) {
      throw new ForbiddenException('Device is already bound to another organization');
    }
    const explicitRecovery = Boolean(
      existing &&
      input.recovery &&
      consumed.recovery &&
      consumed.deviceId === deviceId,
    );
    if (existing && !explicitRecovery) {
      await this.audit.record({
        organizationId,
        actorType: 'DEVICE',
        action: 'device.enroll_conflict',
        entityType: 'Device',
        entityId: deviceId,
      });
      throw new ConflictException(
        'Device is already enrolled; use a device-bound recovery token',
      );
    }

    const deviceToken = randomHex(32);
    const deviceSecret = randomHex(32);
    const tokenExpiresAt = new Date(Date.now() + DEVICE_TOKEN_TTL_MS);
    const data = {
      name: input.deviceName?.trim() || deviceId,
      model: input.model ?? null,
      manufacturer: input.manufacturer ?? null,
      androidVersion: input.androidVersion ?? null,
      appVersion: input.appVersion ?? null,
      status: DeviceStatus.ACTIVE,
      deviceTokenHash: sha256Hex(deviceToken),
      deviceSecretEnc: this.vault.encrypt(deviceSecret),
      tokenExpiresAt,
      lastHeartbeatAt: new Date(),
    };

    let device;
    if (existing) {
      device = await this.prisma.device.update({ where: { id: deviceId }, data });
    } else {
      const maxDevices = org.plan?.maxDevices ?? 5;
      const count = await this.prisma.device.count({
        where: { organizationId, status: { not: DeviceStatus.REVOKED } },
      });
      if (count >= maxDevices) {
        throw new ForbiddenException(`Plan allows at most ${maxDevices} devices`);
      }
      try {
        device = await this.prisma.device.create({
          data: { id: deviceId, organizationId, ...data },
        });
      } catch (err) {
        if (err instanceof PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new ConflictException('Device is already enrolled');
        }
        throw err;
      }
    }
    await this.upsertSims(device.id, input.sims);
    await this.audit.record({
      organizationId,
      actorType: 'DEVICE',
      action: explicitRecovery ? 'device.recovery.completed' : 'device.enroll',
      entityType: 'Device',
      entityId: device.id,
      detail: `model=${input.model ?? ''}`,
    });
    return {
      ok: true,
      deviceId: device.id,
      organizationId,
      deviceToken,
      deviceSecret,
      tokenExpiresAt: tokenExpiresAt.getTime(),
      status: device.status,
      policy: this.devicePolicy(),
      message: explicitRecovery ? 'Device recovery completed' : 'Device enrolled',
    };
  }

  async heartbeat(
    deviceId: string,
    organizationId: string,
    input: {
      batteryPercent?: number;
      isCharging?: boolean;
      networkType?: string;
      signalDbm?: number | null;
      queueDepth?: number;
      sims?: SimTelemetryInput[];
    },
  ) {
    await this.consume(`heartbeat:${deviceId}`, 120, 60_000);
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, organizationId },
      include: { organization: true },
    });
    if (!device) throw new NotFoundException('Device not found');
    if (device.status !== DeviceStatus.ACTIVE || !device.organization.isActive) {
      throw new UnauthorizedException('Device or organization is not active');
    }
    await this.prisma.device.update({
      where: { id: device.id },
      data: {
        batteryPercent: input.batteryPercent ?? null,
        isCharging: input.isCharging ?? null,
        networkType: input.networkType ?? null,
        signalDbm: input.signalDbm ?? null,
        queueDepth: input.queueDepth ?? null,
        lastHeartbeatAt: new Date(),
      },
    });
    if (input.sims?.length) await this.upsertSims(device.id, input.sims);
    await this.batteryAlerts
      .evaluateHeartbeatAlert(device.id, organizationId, input.batteryPercent, input.isCharging)
      .catch(() => undefined);
    const pendingJobsCount = await this.prisma.message.count({
      where: { organizationId, status: 'QUEUED' },
    });
    return {
      ok: true,
      status: device.status,
      pendingJobsCount,
      policy: this.devicePolicy(),
      serverTime: Date.now(),
      message: 'Heartbeat received',
    };
  }

  async rotateToken(deviceId: string, organizationId: string, reason?: string) {
    await this.consume(`rotate:${deviceId}`, 10, 60_000);
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, organizationId },
      include: { organization: true },
    });
    if (!device || device.status !== DeviceStatus.ACTIVE || !device.organization.isActive) {
      throw new NotFoundException('Active device not found');
    }
    const deviceToken = randomHex(32);
    const deviceSecret = randomHex(32);
    const tokenExpiresAt = new Date(Date.now() + DEVICE_TOKEN_TTL_MS);
    await this.prisma.device.update({
      where: { id: device.id },
      data: {
        deviceTokenHash: sha256Hex(deviceToken),
        deviceSecretEnc: this.vault.encrypt(deviceSecret),
        tokenExpiresAt,
      },
    });
    await this.audit.record({
      organizationId,
      actorType: 'DEVICE',
      action: 'device.token.rotate',
      entityType: 'Device',
      entityId: device.id,
      detail: reason ? `reason=${String(reason).slice(0, 100)}` : undefined,
    });
    return {
      ok: true,
      deviceToken,
      deviceSecret,
      tokenExpiresAt: tokenExpiresAt.getTime(),
      message: 'Token rotated',
    };
  }

  async revoke(deviceId: string, organizationId: string, actor: string, reason?: string) {
    const device = await this.prisma.device.findFirst({ where: { id: deviceId, organizationId } });
    if (!device) throw new NotFoundException('Device not found');
    await this.prisma.device.update({
      where: { id: device.id },
      data: { status: DeviceStatus.REVOKED, deviceTokenHash: null, deviceSecretEnc: null, tokenExpiresAt: null },
    });
    await this.audit.record({
      organizationId,
      actorType: 'DEVICE',
      action: 'device.revoke',
      entityType: 'Device',
      entityId: device.id,
      detail: reason ? `reason=${String(reason).slice(0, 100)} by=${actor}` : `by=${actor}`,
    });
    return { ok: true, status: 'REVOKED', message: 'Device revoked' };
  }

  listDevices(organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required');
    }
    return this.prisma.device.findMany({
      where: { organizationId },
      include: { sims: true, _count: { select: { messages: true, inboundMessages: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getDevice(organizationId: string, id: string) {
    const device = await this.prisma.device.findFirst({
      where: { id, organizationId },
      include: { sims: true },
    });
    if (!device) throw new NotFoundException('Device not found');
    const { deviceSecretEnc: _s, deviceTokenHash: _t, ...safe } = device;
    return safe;
  }

  async setStatus(
    organizationId: string,
    id: string,
    status: DeviceStatus,
    actorId: string | null,
  ) {
    const device = await this.prisma.device.findFirst({ where: { id, organizationId } });
    if (!device) throw new NotFoundException('Device not found');
    const data: Prisma.DeviceUpdateInput =
      status === DeviceStatus.REVOKED
        ? { status, deviceTokenHash: null, deviceSecretEnc: null, tokenExpiresAt: null }
        : { status };
    const updated = await this.prisma.device.update({ where: { id }, data });
    await this.audit.record({
      organizationId,
      userId: actorId,
      actorType: actorId ? 'USER' : 'API_KEY',
      action: `device.${status.toLowerCase()}`,
      entityType: 'Device',
      entityId: id,
    });
    const { deviceSecretEnc: _s, deviceTokenHash: _t, ...safe } = updated;
    return safe;
  }

  async createPairingSession(
    organizationId: string,
    actorUserId: string | null,
    label?: string,
    deviceId?: string,
  ) {
    await this.consume(`pairing:${organizationId}`, 10, 3600_000);
    if (deviceId) {
      const device = await this.prisma.device.findFirst({
        where: { id: deviceId, organizationId },
        select: { id: true },
      });
      if (!device) throw new BadRequestException('Device not found in this organization');
    }
    const token = randomHex(24);
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    const row = await this.prisma.pairingSession.create({
      data: { organizationId, tokenHash: sha256Hex(token), expiresAt, createdById: actorUserId, deviceId: deviceId ?? null },
    });
    await this.audit.record({
      organizationId, userId: actorUserId, actorType: actorUserId ? 'USER' : 'API_KEY',
      action: 'device.pairing_session.create', entityType: 'PairingSession', entityId: row.id,
      detail: label ? `label=${String(label).slice(0, 100)}` : undefined,
    });
    return {
      id: row.id,
      pairingToken: token,
      expiresAt: row.expiresAt.toISOString(),
      expiresInSeconds: Math.round(PAIRING_TTL_MS / 1000),
    };
  }

  async createEnrollmentToken(
    organizationId: string,
    label: string | undefined,
    expiresAtIso: string | undefined,
    deviceId?: string,
    recovery = false,
  ) {
    await this.consume(`enrollment-token:${organizationId}`, 10, 3600_000);
    let expiresAt: Date | null = null;
    if (expiresAtIso) {
      expiresAt = new Date(expiresAtIso);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        throw new BadRequestException('expiresAt must be a future valid date');
      }
      if (expiresAt.getTime() > Date.now() + 24 * 3600_000) {
        throw new BadRequestException('Enrollment tokens expire within 24 hours');
      }
    } else {
      expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    }
    if (recovery && !deviceId) {
      throw new BadRequestException('Recovery tokens must be bound to a device ID');
    }
    if (deviceId) {
      const device = await this.prisma.device.findFirst({
        where: { id: deviceId, organizationId },
        select: { id: true },
      });
      if (!device) throw new BadRequestException('Device not found in this organization');
    }
    const token = randomHex(32);
    const row = await this.prisma.enrollmentToken.create({
      data: {
        organizationId,
        tokenHash: sha256Hex(token),
        label: label ?? null,
        deviceId: deviceId ?? null,
        recovery,
        expiresAt,
      },
    });
    await this.audit.record({
      organizationId, actorType: 'API_KEY', action: 'device.enrollment_token.create',
      entityType: 'EnrollmentToken', entityId: row.id,
      detail: recovery ? 'recovery=true' : undefined,
    });
    return { id: row.id, enrollmentToken: token, expiresAt: row.expiresAt };
  }

  async listPairingSessions(organizationId: string) {
    if (!organizationId) throw new BadRequestException('Organization context required');
    return this.prisma.pairingSession.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, expiresAt: true, consumedAt: true, deviceId: true, createdAt: true,
      },
    });
  }
}
