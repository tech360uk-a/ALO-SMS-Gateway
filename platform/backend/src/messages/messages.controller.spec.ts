import { hmacSha256Hex } from '../common/security';
import { InternalJobsController } from './messages.controller';

const ORG = 'org-device';
const DEVICE = 'device-1';

function request(jobId: string, status: string, secret = 'device-secret') {
  const timestamp = String(Date.now());
  return {
    headers: {
      'x-alo-timestamp': timestamp,
      'x-alo-signature': hmacSha256Hex(secret, `${DEVICE}:${jobId}:${status}:${timestamp}`),
    },
    deviceSecret: secret,
  } as any;
}

describe('InternalJobsController device status authentication', () => {
  it('accepts the existing HMAC protocol for an exact attempt ID', async () => {
    const messages: any = { applyDeviceStatus: jest.fn(async () => ({ status: 'DELIVERED' })) };
    const controller = new InternalJobsController(messages);
    const result = await controller.reportStatus(
      'attempt-1',
      { deviceId: DEVICE, status: 'delivered', attemptId: 'attempt-1' },
      { id: DEVICE, organizationId: ORG },
      request('attempt-1', 'delivered'),
    );
    expect(result).toEqual(expect.objectContaining({ ok: true, status: 'DELIVERED' }));
    expect(messages.applyDeviceStatus).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: ORG, deviceId: DEVICE, jobId: 'attempt-1',
    }));
  });

  it('rejects an invalid signature before changing message state', async () => {
    const messages: any = { applyDeviceStatus: jest.fn() };
    const controller = new InternalJobsController(messages);
    const req = request('attempt-1', 'delivered');
    req.headers['x-alo-signature'] = '0'.repeat(64);
    await expect(controller.reportStatus(
      'attempt-1', { deviceId: DEVICE, status: 'delivered' },
      { id: DEVICE, organizationId: ORG }, req,
    )).rejects.toThrow('Invalid device signature');
    expect(messages.applyDeviceStatus).not.toHaveBeenCalled();
  });

  it('rejects an unsigned attempt ID that differs from the signed path', async () => {
    const messages: any = { applyDeviceStatus: jest.fn() };
    const controller = new InternalJobsController(messages);
    await expect(controller.reportStatus(
      'attempt-1',
      { deviceId: DEVICE, status: 'delivered', attemptId: 'attempt-2' },
      { id: DEVICE, organizationId: ORG },
      request('attempt-1', 'delivered'),
    )).rejects.toThrow('Attempt ID must match');
    expect(messages.applyDeviceStatus).not.toHaveBeenCalled();
  });
});
