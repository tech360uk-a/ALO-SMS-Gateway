import { OtpPrivacyService } from './otp-privacy.service';

describe('OtpPrivacyService message correlation', () => {
  it('uses the smart-delivery challenge link before messageId is populated', async () => {
    const prisma: any = {
      otpChallenge: {
        findFirst: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'otp-1', encryptedCode: 'sealed' }),
      },
      smartDelivery: {
        findFirst: jest.fn(async () => ({ otpChallengeId: 'otp-1' })),
      },
    };
    const vault: any = { decrypt: jest.fn(async () => '123456') };
    const service = new OtpPrivacyService(prisma, vault);

    await expect(service.codeForMessage('message-1')).resolves.toBe('123456');
    expect(prisma.smartDelivery.findFirst).toHaveBeenCalledWith({
      where: { messageId: 'message-1' }, select: { otpChallengeId: true },
    });
    expect(prisma.otpChallenge.findFirst).toHaveBeenLastCalledWith({
      where: { id: 'otp-1' }, select: { id: true, encryptedCode: true },
    });
    expect(vault.decrypt).toHaveBeenCalledWith('sealed');
  });

  it('fails closed when neither direct nor smart-delivery linkage has a sealed code', async () => {
    const prisma: any = {
      otpChallenge: { findFirst: jest.fn(async () => null) },
      smartDelivery: { findFirst: jest.fn(async () => null) },
    };
    const service = new OtpPrivacyService(prisma, { decrypt: jest.fn() } as any);
    await expect(service.codeForMessage('message-1')).resolves.toBeNull();
  });
});
