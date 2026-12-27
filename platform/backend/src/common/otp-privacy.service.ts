import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionVault } from './security';

/** Restricted OTP decryption. General APIs must use redactOtpMessage/redactOtpEmail. */
@Injectable()
export class OtpPrivacyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EncryptionVault,
  ) {}

  async seal(challengeId: string, code: string): Promise<void> {
    await this.prisma.otpChallenge.update({
      where: { id: challengeId },
      data: { encryptedCode: this.vault.encrypt(code) },
    });
  }

  async codeForMessage(messageId: string): Promise<string | null> {
    let challenge = await this.prisma.otpChallenge.findFirst({
      where: { messageId },
      select: { id: true, encryptedCode: true },
    });
    if (!challenge) {
      // OtpDeliveryService links messageId just after routing. During that
      // small window the smart-delivery row is already the authoritative
      // challenge link and must be usable by the polling worker.
      const delivery = await this.prisma.smartDelivery.findFirst({
        where: { messageId },
        select: { otpChallengeId: true },
      });
      if (delivery?.otpChallengeId) {
        challenge = await this.prisma.otpChallenge.findFirst({
          where: { id: delivery.otpChallengeId },
          select: { id: true, encryptedCode: true },
        });
      }
    }
    if (!challenge?.encryptedCode) return null;
    return this.vault.decrypt(challenge.encryptedCode);
  }

  async codeForEmail(emailMessageId: string): Promise<string | null> {
    const email = await this.prisma.emailMessage.findUnique({
      where: { id: emailMessageId },
      select: {
        otpChallenge: { select: { encryptedCode: true } },
      },
    });
    const encrypted = email?.otpChallenge?.encryptedCode;
    if (!encrypted) return null;
    return this.vault.decrypt(encrypted);
  }
}
