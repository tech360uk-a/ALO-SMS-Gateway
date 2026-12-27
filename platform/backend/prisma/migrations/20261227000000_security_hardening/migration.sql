-- Additive security and privacy migration. The original init migration is unchanged.
ALTER TYPE "MembershipRole" ADD VALUE 'VIEWER';

ALTER TABLE "OtpChallenge" ADD COLUMN "encryptedCode" TEXT;

ALTER TABLE "EmailMessage" ADD COLUMN "otpChallengeId" TEXT;
ALTER TABLE "EmailMessage" ADD COLUMN "createdByApiKeyId" TEXT;
CREATE INDEX "EmailMessage_otpChallengeId_idx" ON "EmailMessage"("otpChallengeId");
ALTER TABLE "EmailMessage"
  ADD CONSTRAINT "EmailMessage_otpChallengeId_fkey"
  FOREIGN KEY ("otpChallengeId") REFERENCES "OtpChallenge"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EnrollmentToken" ADD COLUMN "deviceId" TEXT;
ALTER TABLE "EnrollmentToken" ADD COLUMN "recovery" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "EnrollmentToken_deviceId_idx" ON "EnrollmentToken"("deviceId");
