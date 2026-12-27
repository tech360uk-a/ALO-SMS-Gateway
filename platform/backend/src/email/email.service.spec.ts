import * as nodemailer from 'nodemailer';
import { EmailService } from './email.service';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

const ORG = 'org-email';
const EMAIL = 'user@example.com';
const createTransport = nodemailer.createTransport as jest.Mock;
const sendMail = jest.fn();

function emailRow(status = 'SENDING', overrides: Record<string, unknown> = {}) {
  return {
    id: 'email-1',
    organizationId: ORG,
    to: EMAIL,
    subject: 'Verification',
    text: 'queued placeholder',
    html: null,
    status,
    otpChallengeId: null,
    ...overrides,
  } as any;
}

function harness() {
  const prisma: any = {
    emailMessage: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
    },
    otpChallenge: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    smtpSettings: { findUnique: jest.fn() },
  };
  const vault: any = { decrypt: jest.fn(() => 'smtp-password') };
  const queues: any = { enqueueEmail: jest.fn(async () => undefined) };
  const audit: any = { record: jest.fn(async () => undefined) };
  const otpPrivacy: any = { codeForEmail: jest.fn(async () => '123456') };
  const service = new EmailService(prisma, vault, queues, audit, otpPrivacy);
  return { service, prisma, vault, queues, audit, otpPrivacy };
}

describe('EmailService atomic SMTP and OTP safety', () => {
  beforeEach(() => {
    sendMail.mockReset();
    createTransport.mockReset();
    createTransport.mockReturnValue({ sendMail });
  });

  it('atomically claims a queued row and sends only after the claim wins', async () => {
    const { service, prisma } = harness();
    prisma.emailMessage.findUnique
      .mockResolvedValueOnce(emailRow('QUEUED'))
      .mockResolvedValueOnce(emailRow('SENDING'));
    prisma.emailMessage.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.smtpSettings.findUnique.mockResolvedValue({
      host: 'smtp.example.com', port: 587, username: null, passwordEnc: null,
      fromEmail: 'sender@example.com', fromName: null, useTls: true,
    });
    sendMail.mockResolvedValue({ messageId: 'smtp-1' });

    await expect(service.sendNow('email-1')).resolves.toBe(true);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(prisma.emailMessage.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { id: 'email-1', status: 'QUEUED' },
      data: { status: 'SENDING' },
    }));
  });

  it('does not send when another worker already claimed the queue row', async () => {
    const { service, prisma } = harness();
    prisma.emailMessage.findUnique.mockResolvedValue(emailRow('QUEUED'));
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.sendNow('email-1')).resolves.toBe(false);
    expect(sendMail).not.toHaveBeenCalled();
    expect(prisma.smtpSettings.findUnique).not.toHaveBeenCalled();
  });

  it('fails closed when an OTP was consumed before the worker claims it', async () => {
    const { service, prisma } = harness();
    prisma.emailMessage.findUnique
      .mockResolvedValueOnce(emailRow('QUEUED', { otpChallengeId: 'otp-1' }))
      .mockResolvedValueOnce(emailRow('SENDING', { otpChallengeId: 'otp-1' }));
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 1 });
    prisma.otpChallenge.findFirst.mockResolvedValue({
      id: 'otp-1', status: 'VERIFIED', expiresAt: new Date(Date.now() + 60_000),
      channel: 'email', recipient: EMAIL,
    });

    await expect(service.sendNow('email-1')).resolves.toBe(false);
    expect(sendMail).not.toHaveBeenCalled();
    expect(prisma.smtpSettings.findUnique).not.toHaveBeenCalled();
    expect(prisma.emailMessage.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'FAILED' }),
    }));
  });

  it('rechecks OTP activity immediately before sendMail', async () => {
    const { service, prisma } = harness();
    prisma.emailMessage.findUnique
      .mockResolvedValueOnce(emailRow('QUEUED', { otpChallengeId: 'otp-1' }))
      .mockResolvedValueOnce(emailRow('SENDING', { otpChallengeId: 'otp-1' }));
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 1 });
    prisma.otpChallenge.findFirst
      .mockResolvedValueOnce({
        id: 'otp-1', status: 'DISPATCHED', expiresAt: new Date(Date.now() + 60_000),
        channel: 'email', recipient: EMAIL,
      })
      .mockResolvedValueOnce(null);
    prisma.smtpSettings.findUnique.mockResolvedValue({
      host: 'smtp.example.com', port: 587, username: null, passwordEnc: null,
      fromEmail: 'sender@example.com', fromName: null, useTls: true,
    });

    await expect(service.sendNow('email-1')).resolves.toBe(false);
    expect(sendMail).not.toHaveBeenCalled();
    expect(prisma.otpChallenge.findFirst).toHaveBeenCalledTimes(2);
  });

  it('does not blindly retry an ambiguous SMTP timeout', async () => {
    const { service, prisma } = harness();
    prisma.emailMessage.findUnique
      .mockResolvedValueOnce(emailRow('QUEUED'))
      .mockResolvedValueOnce(emailRow('SENDING'));
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 1 });
    prisma.smtpSettings.findUnique.mockResolvedValue({
      host: 'smtp.example.com', port: 587, username: null, passwordEnc: null,
      fromEmail: 'sender@example.com', fromName: null, useTls: true,
    });
    sendMail.mockRejectedValue(new Error('timeout; SMTP acceptance is uncertain'));

    await expect(service.sendNow('email-1')).resolves.toBe(false);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const callsAfterFailure = prisma.emailMessage.updateMany.mock.calls.length;

    prisma.emailMessage.findUnique.mockResolvedValue(emailRow('FAILED'));
    await expect(service.sendNow('email-1')).resolves.toBe(false);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(prisma.emailMessage.updateMany).toHaveBeenCalledTimes(callsAfterFailure);
  });

  it('rejects an OTP challenge linked to a different channel or recipient', async () => {
    const { service, prisma } = harness();
    prisma.otpChallenge.findFirst.mockResolvedValue({
      id: 'otp-1', status: 'DISPATCHED', expiresAt: new Date(Date.now() + 60_000),
      channel: 'sms', recipient: '+8801711000101',
    });

    await expect(service.queue({
      organizationId: ORG,
      to: EMAIL,
      subject: 'Verification',
      text: 'placeholder',
      otpChallengeId: 'otp-1',
    })).rejects.toThrow('does not match');
    expect(prisma.emailMessage.create).not.toHaveBeenCalled();
  });
});
