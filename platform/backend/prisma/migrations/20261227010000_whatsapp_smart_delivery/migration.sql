-- WhatsApp-first smart delivery and paid-SMS cost controls.
-- Additive only; apply with Prisma migrations in a reviewed PostgreSQL environment.
-- This migration is the single, coherent definition of the new-world delivery
-- model (WhatsAppIntegration, OrganizationDeliveryPolicy, RecipientChannel,
-- SmartDelivery, DeliveryAttempt). It supersedes the legacy ChannelPolicy /
-- old SmartDelivery / old DeliveryAttempt world, which is removed by this PR.

CREATE TYPE "DeliveryChannel" AS ENUM ('WHATSAPP', 'OWN_SIM', 'PAID_SMS');
CREATE TYPE "DeliveryMessageType" AS ENUM ('SMS', 'OTP', 'NOTIFICATION', 'CAMPAIGN', 'MARKETING');
CREATE TYPE "SmartDeliveryStatus" AS ENUM ('PENDING', 'WHATSAPP_ACCEPTED', 'WHATSAPP_FAILED', 'WHATSAPP_UNKNOWN', 'OWN_SIM_QUEUED', 'PAID_SMS_SENT', 'DELIVERED', 'FAILED', 'CANCELLED', 'UNKNOWN');
CREATE TYPE "DeliveryAttemptStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DELIVERED', 'FAILED', 'CANCELLED', 'UNKNOWN');
ALTER TYPE "EmailStatus" ADD VALUE 'SENDING';

-- Align scalar defaults with the current Prisma schema. These statements only
-- affect future inserts; they do not rewrite existing delivery/consent rows.
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'CUSTOMER';
ALTER TABLE "Membership" ALTER COLUMN "role" SET DEFAULT 'MEMBER';
ALTER TABLE "Device" ALTER COLUMN "status" SET DEFAULT 'ACTIVE';
ALTER TABLE "Message" ALTER COLUMN "kind" SET DEFAULT 'SMS';
ALTER TABLE "Message" ALTER COLUMN "status" SET DEFAULT 'QUEUED';
ALTER TABLE "InboundMessage" ALTER COLUMN "classification" SET DEFAULT 'STANDARD';
ALTER TABLE "Contact" ALTER COLUMN "consentStatus" SET DEFAULT 'UNKNOWN';
ALTER TABLE "Template" ALTER COLUMN "channel" SET DEFAULT 'sms';
ALTER TABLE "Campaign" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
ALTER TABLE "Suppression" ALTER COLUMN "reason" SET DEFAULT 'STOP';
ALTER TABLE "Suppression" ALTER COLUMN "source" SET DEFAULT 'INBOUND_SMS';
ALTER TABLE "OtpChallenge" ALTER COLUMN "channel" SET DEFAULT 'sms';
ALTER TABLE "OtpChallenge" ALTER COLUMN "status" SET DEFAULT 'DISPATCHED';
ALTER TABLE "EmailMessage" ALTER COLUMN "status" SET DEFAULT 'QUEUED';
ALTER TABLE "SmtpSettings" ALTER COLUMN "id" SET DEFAULT 'singleton';
ALTER TABLE "IntegrationSettings" ALTER COLUMN "id" SET DEFAULT 'singleton';
ALTER TABLE "OwnerContact" ALTER COLUMN "status" SET DEFAULT 'PENDING_VERIFICATION';

ALTER TABLE "Message" ADD COLUMN "deliveryChannel" "DeliveryChannel";
ALTER TABLE "Message" ADD COLUMN "deliveryBlocked" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Message_organizationId_deliveryBlocked_status_idx" ON "Message"("organizationId", "deliveryBlocked", "status");

ALTER TABLE "Contact" ADD COLUMN "marketingConsentStatus" "ConsentStatus" NOT NULL DEFAULT 'UNKNOWN';
ALTER TABLE "Contact" ADD COLUMN "marketingConsentAt" TIMESTAMP(3);
ALTER TABLE "Campaign" ADD COLUMN "isMarketing" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OtpChallenge" ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "OtpChallenge_organizationId_idempotencyKey_key" ON "OtpChallenge"("organizationId", "idempotencyKey");

CREATE TABLE "WhatsAppIntegration" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "accessTokenEnc" TEXT,
    "phoneNumberId" TEXT,
    "businessAccountId" TEXT,
    "apiVersion" TEXT NOT NULL DEFAULT 'v21.0',
    "webhookSecretEnc" TEXT,
    "webhookVerifyTokenEnc" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WhatsAppIntegration_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrganizationDeliveryPolicy" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "whatsappEnabled" BOOLEAN NOT NULL DEFAULT true,
    "ownSimEnabled" BOOLEAN NOT NULL DEFAULT true,
    "paidSmsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "smsFallbackAllowed" BOOLEAN NOT NULL DEFAULT true,
    "allowUnknownFallback" BOOLEAN NOT NULL DEFAULT false,
    "fallbackTimeoutSeconds" INTEGER NOT NULL DEFAULT 300,
    "maxDeliveryAttempts" INTEGER NOT NULL DEFAULT 2,
    "channelPriority" TEXT NOT NULL DEFAULT 'WHATSAPP,OWN_SIM,PAID_SMS',
    "whatsappTemplateName" TEXT,
    "whatsappTemplateLanguage" TEXT NOT NULL DEFAULT 'en',
    "paidSmsUnitCostCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrganizationDeliveryPolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrganizationDeliveryPolicy_organizationId_key" ON "OrganizationDeliveryPolicy"("organizationId");
ALTER TABLE "OrganizationDeliveryPolicy" ADD CONSTRAINT "OrganizationDeliveryPolicy_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "RecipientChannel" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "contactId" TEXT,
    "phone" TEXT NOT NULL,
    "whatsappEligible" BOOLEAN NOT NULL DEFAULT false,
    "whatsappVerifiedAt" TIMESTAMP(3),
    "whatsappOptIn" BOOLEAN NOT NULL DEFAULT false,
    "whatsappOptInAt" TIMESTAMP(3),
    "whatsappServiceWindowUntil" TIMESTAMP(3),
    "marketingOptIn" BOOLEAN NOT NULL DEFAULT false,
    "marketingOptInAt" TIMESTAMP(3),
    "preferredChannel" "DeliveryChannel",
    "smsFallbackAllowed" BOOLEAN NOT NULL DEFAULT true,
    "lastSuccessfulChannel" "DeliveryChannel",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RecipientChannel_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RecipientChannel_contactId_key" ON "RecipientChannel"("contactId");
CREATE UNIQUE INDEX "RecipientChannel_organizationId_phone_key" ON "RecipientChannel"("organizationId", "phone");
CREATE INDEX "RecipientChannel_organizationId_whatsappEligible_whatsappOptIn_idx" ON "RecipientChannel"("organizationId", "whatsappEligible", "whatsappOptIn");
CREATE INDEX "RecipientChannel_organizationId_phone_idx" ON "RecipientChannel"("organizationId", "phone");
ALTER TABLE "RecipientChannel" ADD CONSTRAINT "RecipientChannel_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecipientChannel" ADD CONSTRAINT "RecipientChannel_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "SmartDelivery" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "messageId" TEXT,
    "otpChallengeId" TEXT,
    "campaignId" TEXT,
    "contactId" TEXT,
    "recipient" TEXT NOT NULL,
    "messageType" "DeliveryMessageType" NOT NULL DEFAULT 'SMS',
    "idempotencyKey" TEXT,
    "status" "SmartDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "activeChannel" "DeliveryChannel",
    "fallbackReason" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SmartDelivery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SmartDelivery_messageId_key" ON "SmartDelivery"("messageId");
CREATE UNIQUE INDEX "SmartDelivery_organizationId_idempotencyKey_key" ON "SmartDelivery"("organizationId", "idempotencyKey");
CREATE INDEX "SmartDelivery_organizationId_status_createdAt_idx" ON "SmartDelivery"("organizationId", "status", "createdAt");
CREATE INDEX "SmartDelivery_organizationId_campaignId_createdAt_idx" ON "SmartDelivery"("organizationId", "campaignId", "createdAt");
CREATE INDEX "SmartDelivery_organizationId_recipient_createdAt_idx" ON "SmartDelivery"("organizationId", "recipient", "createdAt");
CREATE UNIQUE INDEX "SmartDelivery_otpChallengeId_key" ON "SmartDelivery"("otpChallengeId");
ALTER TABLE "SmartDelivery" ADD CONSTRAINT "SmartDelivery_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SmartDelivery" ADD CONSTRAINT "SmartDelivery_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "DeliveryAttempt" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "channel" "DeliveryChannel" NOT NULL,
    "status" "DeliveryAttemptStatus" NOT NULL DEFAULT 'PENDING',
    "provider" TEXT,
    "providerMessageId" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "costCents" INTEGER NOT NULL DEFAULT 0,
    "fallbackReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DeliveryAttempt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DeliveryAttempt_deliveryId_channel_attempt_key" ON "DeliveryAttempt"("deliveryId", "channel", "attempt");
CREATE UNIQUE INDEX "DeliveryAttempt_deliveryId_channel_idempotencyKey_key" ON "DeliveryAttempt"("deliveryId", "channel", "idempotencyKey");
CREATE INDEX "DeliveryAttempt_deliveryId_channel_status_idx" ON "DeliveryAttempt"("deliveryId", "channel", "status");
CREATE INDEX "DeliveryAttempt_providerMessageId_idx" ON "DeliveryAttempt"("providerMessageId");
ALTER TABLE "DeliveryAttempt" ADD CONSTRAINT "DeliveryAttempt_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "SmartDelivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;
