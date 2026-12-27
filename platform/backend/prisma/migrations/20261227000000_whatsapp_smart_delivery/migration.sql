-- WhatsApp-First Smart Delivery & Paid SMS Cost Avoidance Migration

-- Enums
CREATE TYPE "DeliveryChannel" AS ENUM ('WHATSAPP', 'SIM_GATEWAY', 'PAID_SMS', 'EMAIL');
CREATE TYPE "MessageCategory" AS ENUM ('OTP', 'AUTHENTICATION', 'TRANSACTIONAL', 'ORDER_UPDATE', 'SUPPORT', 'CRM', 'REMINDER', 'MARKETING');
CREATE TYPE "DeliveryAttemptStatus" AS ENUM ('PENDING', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'UNKNOWN', 'CANCELLED', 'EXPIRED', 'SKIPPED');
CREATE TYPE "FallbackPolicy" AS ENUM ('WHATSAPP_ONLY', 'WHATSAPP_THEN_SIM', 'WHATSAPP_THEN_PAID_SMS', 'WHATSAPP_THEN_SIM_THEN_PAID_SMS', 'SIM_ONLY', 'SIM_THEN_PAID_SMS');

-- Message extensions
ALTER TABLE "Message"
  ADD COLUMN IF NOT EXISTS "smartDeliveryId" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveryChannel" "DeliveryChannel" NOT NULL DEFAULT 'SIM_GATEWAY',
  ADD COLUMN IF NOT EXISTS "cancelledByChannel" "DeliveryChannel";
CREATE INDEX IF NOT EXISTS "Message_smartDeliveryId_idx" ON "Message"("smartDeliveryId");

-- Contact recipient channel & consent extensions (stored separately)
ALTER TABLE "Contact"
  ADD COLUMN IF NOT EXISTS "whatsappEligible" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "whatsappVerifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "whatsappEligibilitySource" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsappOptIn" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "whatsappOptInAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "whatsappOptOutAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "marketingOptIn" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "marketingOptInAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "preferredChannel" "DeliveryChannel",
  ADD COLUMN IF NOT EXISTS "smsFallbackAllowed" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "lastSuccessfulChannel" "DeliveryChannel";

-- OtpChallenge extensions
ALTER TABLE "OtpChallenge"
  ADD COLUMN IF NOT EXISTS "smartDeliveryId" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveryChannel" "DeliveryChannel",
  ADD COLUMN IF NOT EXISTS "fallbackTriggered" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "OtpChallenge_smartDeliveryId_idx" ON "OtpChallenge"("smartDeliveryId");

-- IntegrationSettings extensions (official Meta WhatsApp Cloud API + optional Paid SMS)
ALTER TABLE "IntegrationSettings"
  ADD COLUMN IF NOT EXISTS "whatsappPhoneNumberId" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsappBusinessAccountId" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsappGraphApiVersion" TEXT NOT NULL DEFAULT 'v21.0',
  ADD COLUMN IF NOT EXISTS "whatsappAccessTokenEnc" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsappAppSecretEnc" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsappWebhookVerifyTokenEnc" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsappAuthTemplateName" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsappAuthTemplateLang" TEXT NOT NULL DEFAULT 'en_US',
  ADD COLUMN IF NOT EXISTS "paidSmsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "paidSmsProviderUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "paidSmsApiKeyEnc" TEXT,
  ADD COLUMN IF NOT EXISTS "paidSmsSenderId" TEXT;

-- Per-organization ChannelPolicy (strict tenant isolation; paid SMS disabled by default)
CREATE TABLE IF NOT EXISTS "ChannelPolicy" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "priorityOrder" TEXT[] NOT NULL DEFAULT ARRAY['WHATSAPP', 'SIM_GATEWAY', 'PAID_SMS']::TEXT[],
  "fallbackPolicy" "FallbackPolicy" NOT NULL DEFAULT 'WHATSAPP_THEN_SIM',
  "whatsappEnabled" BOOLEAN NOT NULL DEFAULT true,
  "ownSimFallbackEnabled" BOOLEAN NOT NULL DEFAULT true,
  "paidSmsFallbackEnabled" BOOLEAN NOT NULL DEFAULT false,
  "whatsappFallbackTimeoutSec" INTEGER NOT NULL DEFAULT 45,
  "maxDeliveryAttempts" INTEGER NOT NULL DEFAULT 3,
  "reconcileBeforeFallback" BOOLEAN NOT NULL DEFAULT true,
  "requireMarketingOptIn" BOOLEAN NOT NULL DEFAULT true,
  "paidSmsCostMicroUsd" INTEGER NOT NULL DEFAULT 35000,
  "whatsappAuthCostMicroUsd" INTEGER NOT NULL DEFAULT 15000,
  "whatsappUtilityCostMicroUsd" INTEGER NOT NULL DEFAULT 8000,
  "whatsappMarketingCostMicroUsd" INTEGER NOT NULL DEFAULT 30000,
  "simGatewayCostMicroUsd" INTEGER NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "updatedByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ChannelPolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ChannelPolicy_organizationId_key" ON "ChannelPolicy"("organizationId");
ALTER TABLE "ChannelPolicy"
  ADD CONSTRAINT "ChannelPolicy_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Central SmartDelivery orchestration table
CREATE TABLE IF NOT EXISTS "SmartDelivery" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "category" "MessageCategory" NOT NULL DEFAULT 'TRANSACTIONAL',
  "recipient" TEXT NOT NULL,
  "contactId" TEXT,
  "campaignId" TEXT,
  "messageId" TEXT,
  "otpChallengeId" TEXT,
  "templateName" TEXT,
  "templateLanguage" TEXT,
  "bodyPreview" TEXT,
  "currentChannel" "DeliveryChannel",
  "finalChannel" "DeliveryChannel",
  "status" "DeliveryAttemptStatus" NOT NULL DEFAULT 'PENDING',
  "claimVersion" INTEGER NOT NULL DEFAULT 0,
  "claimedByWorker" TEXT,
  "claimedAt" TIMESTAMP(3),
  "fallbackReason" TEXT,
  "fallbackDeadlineAt" TIMESTAMP(3),
  "reconciliationRequired" BOOLEAN NOT NULL DEFAULT false,
  "reconciledAt" TIMESTAMP(3),
  "paidSmsBlockedReason" TEXT,
  "cancelledFallbackJobs" INTEGER NOT NULL DEFAULT 0,
  "estimatedCostMicroUsd" INTEGER NOT NULL DEFAULT 0,
  "avoidedSmsCostMicroUsd" INTEGER NOT NULL DEFAULT 0,
  "segmentCount" INTEGER NOT NULL DEFAULT 1,
  "providerMessageId" TEXT,
  "providerErrorCode" TEXT,
  "providerErrorMessage" TEXT,
  "expiresAt" TIMESTAMP(3),
  "acceptedAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "failedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SmartDelivery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SmartDelivery_providerMessageId_key" ON "SmartDelivery"("providerMessageId");
CREATE UNIQUE INDEX IF NOT EXISTS "SmartDelivery_organizationId_idempotencyKey_key" ON "SmartDelivery"("organizationId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "SmartDelivery_organizationId_createdAt_idx" ON "SmartDelivery"("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "SmartDelivery_organizationId_status_idx" ON "SmartDelivery"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "SmartDelivery_organizationId_finalChannel_idx" ON "SmartDelivery"("organizationId", "finalChannel");
CREATE INDEX IF NOT EXISTS "SmartDelivery_organizationId_recipient_idx" ON "SmartDelivery"("organizationId", "recipient");
CREATE INDEX IF NOT EXISTS "SmartDelivery_organizationId_category_idx" ON "SmartDelivery"("organizationId", "category");
CREATE INDEX IF NOT EXISTS "SmartDelivery_campaignId_idx" ON "SmartDelivery"("campaignId");
ALTER TABLE "SmartDelivery"
  ADD CONSTRAINT "SmartDelivery_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SmartDelivery"
  ADD CONSTRAINT "SmartDelivery_contactId_fkey"
  FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Immutable DeliveryAttempt audit ledger
CREATE TABLE IF NOT EXISTS "DeliveryAttempt" (
  "id" TEXT NOT NULL,
  "smartDeliveryId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "channel" "DeliveryChannel" NOT NULL,
  "attemptNumber" INTEGER NOT NULL,
  "status" "DeliveryAttemptStatus" NOT NULL,
  "providerMessageId" TEXT,
  "idempotencyKey" TEXT,
  "fallbackReason" TEXT,
  "costMicroUsd" INTEGER NOT NULL DEFAULT 0,
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "metadata" JSONB,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acceptedAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "failedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  CONSTRAINT "DeliveryAttempt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DeliveryAttempt_smartDeliveryId_attemptNumber_idx" ON "DeliveryAttempt"("smartDeliveryId", "attemptNumber");
CREATE INDEX IF NOT EXISTS "DeliveryAttempt_organizationId_channel_requestedAt_idx" ON "DeliveryAttempt"("organizationId", "channel", "requestedAt");
ALTER TABLE "DeliveryAttempt"
  ADD CONSTRAINT "DeliveryAttempt_smartDeliveryId_fkey"
  FOREIGN KEY ("smartDeliveryId") REFERENCES "SmartDelivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;
