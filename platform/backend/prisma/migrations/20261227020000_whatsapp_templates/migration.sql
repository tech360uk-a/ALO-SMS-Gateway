-- CreateEnum
CREATE TYPE "WhatsAppTemplateCategory" AS ENUM ('AUTHENTICATION', 'UTILITY', 'MARKETING');

-- CreateEnum
CREATE TYPE "WhatsAppTemplateStatus" AS ENUM ('DRAFT', 'SUBMISSION_BLOCKED', 'PENDING', 'APPROVED', 'REJECTED', 'PAUSED', 'DISABLED');

-- CreateTable
CREATE TABLE "WhatsAppTemplate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en_US',
    "category" "WhatsAppTemplateCategory" NOT NULL DEFAULT 'UTILITY',
    "status" "WhatsAppTemplateStatus" NOT NULL DEFAULT 'DRAFT',
    "headerText" TEXT,
    "bodyText" TEXT NOT NULL,
    "bodyExamples" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "footerText" TEXT,
    "codeExpirationMinutes" INTEGER,
    "addSecurityNote" BOOLEAN NOT NULL DEFAULT true,
    "buttons" JSONB,
    "metaTemplateId" TEXT,
    "metaCategory" TEXT,
    "rejectedReason" TEXT,
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "submittedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppTemplate_organizationId_name_language_key"
    ON "WhatsAppTemplate"("organizationId", "name", "language");

-- CreateIndex
CREATE INDEX "WhatsAppTemplate_organizationId_category_status_idx"
    ON "WhatsAppTemplate"("organizationId", "category", "status");

-- CreateIndex
CREATE INDEX "WhatsAppTemplate_metaTemplateId_idx"
    ON "WhatsAppTemplate"("metaTemplateId");

-- AddForeignKey
ALTER TABLE "WhatsAppTemplate"
    ADD CONSTRAINT "WhatsAppTemplate_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
