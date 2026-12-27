import { MessagesService } from './messages.service';

const ORG = 'org-device';
const DEVICE = 'device-1';
const PHONE = '+8801711000101';

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'message-1',
    organizationId: ORG,
    kind: 'SMS',
    status: 'SENDING',
    to: PHONE,
    body: 'hello',
    segmentCount: 1,
    assignedDeviceId: DEVICE,
    assignedAt: new Date(),
    deliveryChannel: 'OWN_SIM',
    deliveryBlocked: false,
    campaignId: null,
    idempotencyKey: 'key-1',
    createdAt: new Date(),
    ...overrides,
  } as any;
}

function harness() {
  const prisma: any = {
    device: { findFirst: jest.fn(async () => ({ id: DEVICE })) },
    message: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    deliveryAttempt: { findFirst: jest.fn() },
    smartDelivery: { findFirst: jest.fn() },
    otpChallenge: { findFirst: jest.fn() },
  };
  const audit: any = { record: jest.fn(async () => undefined) };
  const webhooks: any = { emit: jest.fn(async () => undefined) };
  const otpPrivacy: any = { codeForMessage: jest.fn(async () => '123456') };
  const delivery: any = {
    cancelMessage: jest.fn(async () => true),
    cancelRecipient: jest.fn(async () => undefined),
    handleOwnSimStatus: jest.fn(async () => null),
  };
  const service = new MessagesService(prisma, audit, webhooks, otpPrivacy, delivery);
  return { service, prisma, audit, webhooks, otpPrivacy, delivery };
}

describe('MessagesService device polling and cancellation', () => {
  it('claims unassigned queued rows without requiring an optional device relation', async () => {
    const { service, prisma } = harness();
    prisma.message.findMany.mockResolvedValue([{ id: 'message-1' }]);
    prisma.message.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.assignToDevice(ORG, DEVICE, 10)).resolves.toBe(1);
    const query = prisma.message.findMany.mock.calls[0][0];
    expect(query.where.device).toBeUndefined();
    expect(query.where.deliveryBlocked).toBe(false);
    expect(prisma.message.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ assignedDeviceId: null }),
      data: expect.objectContaining({ status: 'ASSIGNED', assignedDeviceId: DEVICE }),
    }));
  });

  it('returns the exact smart-delivery attempt as the internal polling job ID', async () => {
    const { service, prisma } = harness();
    const current = messageRow();
    prisma.message.findMany.mockImplementation(async ({ where }: any) => {
      if (where.assignedDeviceId === DEVICE) return [current];
      return [];
    });
    prisma.message.updateMany.mockResolvedValue({ count: 1 });
    prisma.message.findFirst.mockResolvedValue(current);
    prisma.deliveryAttempt.findFirst.mockResolvedValue({ id: 'attempt-1' });

    const jobs = await service.pollForDevice(ORG, DEVICE, 10);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toEqual(expect.objectContaining({
      jobId: 'attempt-1',
      messageId: 'message-1',
      attemptId: 'attempt-1',
      idempotencyKey: 'attempt-1',
    }));
  });

  it('resolves an attempt ID during the pre-dispatch server recheck', async () => {
    const { service, prisma } = harness();
    prisma.deliveryAttempt.findFirst.mockResolvedValue({
      id: 'attempt-1', delivery: { messageId: 'message-1' },
    });
    prisma.message.findFirst.mockResolvedValue(messageRow());

    const status = await service.getDeviceJobStatus(ORG, DEVICE, 'attempt-1');
    expect(status).toEqual(expect.objectContaining({
      ok: true, jobId: 'attempt-1', messageId: 'message-1', attemptId: 'attempt-1',
    }));
  });

  it('routes operator cancellation through the linked smart-delivery state machine', async () => {
    const { service, prisma, delivery, audit } = harness();
    prisma.message.findMany.mockResolvedValue([{ id: 'message-1' }]);

    await expect(service.cancelQueued(ORG, ['message-1'], 'admin-1')).resolves.toBe(1);
    expect(delivery.cancelMessage).toHaveBeenCalledWith(
      ORG, 'message-1', 'CANCELLED_BY_OPERATOR',
    );
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'message.cancel', organizationId: ORG,
    }));
  });

  it('resolves an OTP challenge through smart delivery before messageId is linked', async () => {
    const { service, prisma, otpPrivacy } = harness();
    const current = messageRow({ kind: 'OTP', deliveryChannel: null });
    prisma.message.findMany
      .mockResolvedValueOnce([]) // no unassigned assignment candidates
      .mockResolvedValueOnce([current]);
    prisma.message.updateMany.mockResolvedValue({ count: 1 });
    prisma.message.findFirst.mockResolvedValue(current);
    prisma.otpChallenge.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'otp-1', status: 'DISPATCHED', expiresAt: new Date(Date.now() + 60_000) });
    prisma.smartDelivery.findFirst.mockResolvedValue({ otpChallengeId: 'otp-1' });
    otpPrivacy.codeForMessage.mockResolvedValue('123456');

    const jobs = await service.pollForDevice(ORG, DEVICE, 10);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].message).toContain('123456');
    expect(prisma.smartDelivery.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { messageId: 'message-1', organizationId: ORG },
    }));
  });

  it('ignores a status report for a stale delivery attempt', async () => {
    const { service, prisma, delivery } = harness();
    const row = messageRow({ status: 'SENDING' });
    prisma.message.findFirst.mockResolvedValue(row);
    prisma.deliveryAttempt.findFirst
      .mockResolvedValueOnce({ id: 'attempt-1', delivery: { messageId: 'message-1' } })
      .mockResolvedValueOnce({ id: 'attempt-2', status: 'PENDING' });

    await expect(service.applyDeviceStatus({
      organizationId: ORG, deviceId: DEVICE, jobId: 'attempt-1', statusApiValue: 'delivered',
    })).resolves.toBe(row);
    expect(prisma.message.updateMany).not.toHaveBeenCalled();
    expect(delivery.handleOwnSimStatus).not.toHaveBeenCalled();
  });

  it('propagates a status for the exact current attempt', async () => {
    const { service, prisma, delivery } = harness();
    const row = messageRow({ status: 'SENDING' });
    const updated = messageRow({ status: 'DELIVERED', deliveryBlocked: true });
    prisma.message.findFirst.mockResolvedValueOnce(row).mockResolvedValueOnce(updated);
    prisma.message.updateMany.mockResolvedValue({ count: 1 });
    prisma.deliveryAttempt.findFirst.mockImplementation(async ({ where }: any) => {
      if (where.id === 'attempt-1') {
        return { id: 'attempt-1', status: 'ACCEPTED', delivery: { messageId: 'message-1' } };
      }
      return { id: 'attempt-1', status: 'ACCEPTED' };
    });

    await expect(service.applyDeviceStatus({
      organizationId: ORG, deviceId: DEVICE, jobId: 'attempt-1', statusApiValue: 'delivered',
    })).resolves.toEqual(updated);
    expect(delivery.handleOwnSimStatus).toHaveBeenCalledWith(
      'message-1', 'DELIVERED', 'OWN_SIM', 'attempt-1',
    );
  });
});
