-- Track last low-battery alert timestamp per device for cooldown deduplication
ALTER TABLE "Device"
    ADD COLUMN IF NOT EXISTS "lastLowBatteryAlertAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "OrganizationAlertPreference" (
    "organizationId" TEXT NOT NULL,
    "lowBatteryAlertsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "alertViaEmail" BOOLEAN NOT NULL DEFAULT true,
    "alertViaWhatsapp" BOOLEAN NOT NULL DEFAULT false,
    "alertEmails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "alertWhatsappNumbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cooldownMinutes" INTEGER NOT NULL DEFAULT 60,
    "whatsappTemplateName" TEXT,
    "whatsappTemplateLanguage" TEXT NOT NULL DEFAULT 'en_US',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrganizationAlertPreference_pkey" PRIMARY KEY ("organizationId")
);

-- AddForeignKey
ALTER TABLE "OrganizationAlertPreference"
    ADD CONSTRAINT "OrganizationAlertPreference_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
