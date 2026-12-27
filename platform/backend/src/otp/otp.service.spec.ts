import { OtpStatus } from '@prisma/client';
import { OtpService } from './otp.service';
import { OtpDeliveryService } from './otp-delivery.service';
import { sha256Hex } from '../common/security';

function challenge(overrides: Record<string, unknown> = {}) {
  return {
    id: 'otp-1',
    organizationId: 'org-1',
    recipient: '+8801711000101',
    channel: 'sms',
    status: OtpStatus.DISPATCHED,
    codeHash: sha256Hex('otp-1:123456'),
    attempts: 0,
    maxAttempts: 5,
    expiresAt: new Date(Date.now() + 60_000),
    messageId: null,
    ...overrides,
  } as any;
}

function verificationHarness(row: any) {
  const prisma: any = {
    otpChallenge: {
      findFirst: jest.fn(async ({ where }: any) => (
        where.organizationId === row.organizationId &&
        where.recipient === row.recipient && where.channel === row.channel ? row : null
      )),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const audit = { record: jest.fn(async () => undefined) };
  const delivery = { send: jest.fn() };
  return { service: new OtpService(prisma, audit as any, delivery as any), prisma, delivery };
}

describe('OTP verification safety', () => {
  it('rejects an expired challenge and records EXPIRED atomically', async () => {
    const h = verificationHarness(challenge({ expiresAt: new Date(Date.now() - 1) }));
    await expect(h.service.verify({
      organizationId: 'org-1', recipient: '+8801711000101', code: '123456',
    })).rejects.toThrow('expired');
    expect(h.prisma.otpChallenge.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: OtpStatus.DISPATCHED, expiresAt: { lte: expect.any(Date) } }),
      data: { status: OtpStatus.EXPIRED },
    }));
  });

  it('requires expiry to remain valid in the successful compare-and-swap update', async () => {
    const h = verificationHarness(challenge());
    h.prisma.otpChallenge.updateMany.mockResolvedValue({ count: 0 });
    await expect(h.service.verify({
      organizationId: 'org-1', recipient: '+8801711000101', code: '123456',
    })).rejects.toThrow('expired or already used');
    expect(h.prisma.otpChallenge.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'otp-1', status: OtpStatus.DISPATCHED, attempts: 0, expiresAt: { gt: expect.any(Date) },
      }),
    }));
  });

  it('never verifies a consumed OTP', async () => {
    const h = verificationHarness(challenge({ status: OtpStatus.VERIFIED }));
    await expect(h.service.verify({
      organizationId: 'org-1', recipient: '+8801711000101', code: '123456',
    })).rejects.toThrow('already used');
    expect(h.prisma.otpChallenge.updateMany).not.toHaveBeenCalled();
  });

  it('does not look up a challenge for a different recipient or channel', async () => {
    const h = verificationHarness(challenge());
    await expect(h.service.verify({
      organizationId: 'org-1', recipient: '+8801711000999', code: '123456',
    })).rejects.toThrow('No verification code');
    await expect(h.service.verify({
      organizationId: 'org-1', recipient: 'person@example.com', channel: 'email', code: '123456',
    })).rejects.toThrow('No verification code');
    expect(h.prisma.otpChallenge.updateMany).not.toHaveBeenCalled();
  });

  it('increments attempts on a wrong code and locks at the configured limit', async () => {
    const h = verificationHarness(challenge({ attempts: 4, maxAttempts: 5 }));
    await expect(h.service.verify({
      organizationId: 'org-1', recipient: '+8801711000101', code: '000000',
    })).rejects.toThrow('locked after too many attempts');
    expect(h.prisma.otpChallenge.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'otp-1', attempts: 4, status: OtpStatus.DISPATCHED }),
      data: expect.objectContaining({ attempts: 5, status: OtpStatus.FAILED }),
    }));
  });

  it('does not overwrite a concurrently changed challenge in the lock branch', async () => {
    const h = verificationHarness(challenge({ attempts: 5, maxAttempts: 5 }));
    h.prisma.otpChallenge.updateMany.mockResolvedValue({ count: 0 });
    await expect(h.service.verify({
      organizationId: 'org-1', recipient: '+8801711000101', code: '123456',
    })).rejects.toThrow('already used or attempt state changed');
    expect(h.prisma.otpChallenge.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ attempts: 5, status: OtpStatus.DISPATCHED }),
    }));
  });
});

describe('OTP delivery idempotency', () => {
  it('replays an active request without routing another message', async () => {
    const row = challenge();
    const prisma: any = {
      otpChallenge: { findUnique: jest.fn(async () => row) },
      smartDelivery: { findFirst: jest.fn() },
    };
    const router = { route: jest.fn() };
    const service = new OtpDeliveryService(
      prisma,
      { tryAcquire: jest.fn() } as any,
      { record: jest.fn() } as any,
      router as any,
      { queue: jest.fn() } as any,
      { seal: jest.fn() } as any,
    );
    const result = await service.send({
      organizationId: 'org-1', recipient: '+8801711000101', idempotencyKey: 'same-request',
    });
    expect(result.deliveryStatus).toBe('IDEMPOTENT_REPLAY');
    expect(router.route).not.toHaveBeenCalled();
  });

  it('does not replay an expired idempotency key', async () => {
    const row = challenge({ expiresAt: new Date(Date.now() - 1) });
    const prisma: any = { otpChallenge: { findUnique: jest.fn(async () => row) } };
    const service = new OtpDeliveryService(
      prisma,
      { tryAcquire: jest.fn() } as any,
      { record: jest.fn() } as any,
      { route: jest.fn() } as any,
      { queue: jest.fn() } as any,
      { seal: jest.fn() } as any,
    );
    await expect(service.send({
      organizationId: 'org-1', recipient: '+8801711000101', idempotencyKey: 'same-request',
    })).rejects.toThrow('inactive OTP');
  });
});
