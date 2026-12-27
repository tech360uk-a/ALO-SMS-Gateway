-- Add configurable low battery warning threshold (5..50%, default 20%) to Organization
ALTER TABLE "Organization"
  ADD COLUMN IF NOT EXISTS "lowBatteryThreshold" INTEGER NOT NULL DEFAULT 20;
