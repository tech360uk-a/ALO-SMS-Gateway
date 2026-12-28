-- CreateTable
CREATE TABLE "OrganizationWebhookPolicy" (
    "organizationId" TEXT NOT NULL,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "baseBackoffMs" INTEGER NOT NULL DEFAULT 2000,
    "backoffMultiplier" DOUBLE PRECISION NOT NULL DEFAULT 2.0,
    "maxBackoffMs" INTEGER NOT NULL DEFAULT 60000,
    "timeoutMs" INTEGER NOT NULL DEFAULT 10000,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrganizationWebhookPolicy_pkey" PRIMARY KEY ("organizationId")
);

-- AddForeignKey
ALTER TABLE "OrganizationWebhookPolicy"
    ADD CONSTRAINT "OrganizationWebhookPolicy_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
