-- Additive migration for bounded Autonomous Agent Control Plane & Self-Evolution Hub.
-- Keeps live production code immutable: code changes are proposal-only patches,
-- Super Admin control is allowlisted and approval-gated, and kill-switch defaults OFF.

CREATE TYPE "AgentAutonomyMode" AS ENUM ('READ_ONLY', 'PROPOSE_ONLY');
CREATE TYPE "AgentPlannerStrategy" AS ENUM ('REACT', 'REWOO', 'LLM_COMPILER', 'TREE_OF_THOUGHTS');
CREATE TYPE "AgentProposalStatus" AS ENUM ('DRAFT', 'VERIFYING', 'AWAITING_APPROVAL', 'APPROVED', 'EXECUTED', 'REJECTED', 'ROLLED_BACK');
CREATE TYPE "AgentMemoryTier" AS ENUM ('CORE', 'EPISODIC', 'ARCHIVAL', 'REFLEXION');
CREATE TYPE "AgentSkillStatus" AS ENUM ('DRAFT', 'VERIFIED', 'APPROVED', 'DEPRECATED');

CREATE TABLE "AgentConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "autonomyMode" "AgentAutonomyMode" NOT NULL DEFAULT 'PROPOSE_ONLY',
    "defaultStrategy" "AgentPlannerStrategy" NOT NULL DEFAULT 'REWOO',
    "maxIterations" INTEGER NOT NULL DEFAULT 3,
    "maxDailyRuns" INTEGER NOT NULL DEFAULT 25,
    "maxToolCallsPerRun" INTEGER NOT NULL DEFAULT 6,
    "coreContextTokenBudget" INTEGER NOT NULL DEFAULT 2000,
    "allowExternalLlm" BOOLEAN NOT NULL DEFAULT false,
    "providerName" TEXT NOT NULL DEFAULT 'DETERMINISTIC_FREE',
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentConfig_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentRun" (
    "id" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "strategy" "AgentPlannerStrategy" NOT NULL DEFAULT 'REWOO',
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "providerUsed" TEXT NOT NULL DEFAULT 'DETERMINISTIC_FREE',
    "teamAPlan" JSONB NOT NULL,
    "teamBVerification" JSONB NOT NULL,
    "iterationsUsed" INTEGER NOT NULL DEFAULT 1,
    "toolCallsUsed" INTEGER NOT NULL DEFAULT 0,
    "estimatedTokens" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentProposal" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "actionType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "targetPath" TEXT,
    "organizationId" TEXT,
    "payload" JSONB NOT NULL,
    "unifiedDiff" TEXT,
    "rollbackPlan" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL DEFAULT 'LOW',
    "riskScore" INTEGER NOT NULL DEFAULT 0,
    "verifierPassed" BOOLEAN NOT NULL DEFAULT false,
    "verifierFindings" JSONB NOT NULL,
    "status" "AgentProposalStatus" NOT NULL DEFAULT 'AWAITING_APPROVAL',
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "executionResult" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentProposal_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentMemory" (
    "id" TEXT NOT NULL,
    "tier" "AgentMemoryTier" NOT NULL DEFAULT 'EPISODIC',
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "importance" INTEGER NOT NULL DEFAULT 5,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "accessCount" INTEGER NOT NULL DEFAULT 0,
    "lastAccessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentMemory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentSkill" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'OPERATIONS',
    "promptTemplate" TEXT NOT NULL,
    "inputSchema" JSONB NOT NULL,
    "allowedTools" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" "AgentSkillStatus" NOT NULL DEFAULT 'DRAFT',
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "verifiedByCheck" BOOLEAN NOT NULL DEFAULT false,
    "approvedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentSkill_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentRun_createdAt_idx" ON "AgentRun"("createdAt");
CREATE INDEX "AgentRun_status_createdAt_idx" ON "AgentRun"("status", "createdAt");
CREATE INDEX "AgentProposal_status_createdAt_idx" ON "AgentProposal"("status", "createdAt");
CREATE INDEX "AgentProposal_actionType_createdAt_idx" ON "AgentProposal"("actionType", "createdAt");
CREATE INDEX "AgentProposal_runId_idx" ON "AgentProposal"("runId");
CREATE INDEX "AgentMemory_tier_pinned_importance_idx" ON "AgentMemory"("tier", "pinned", "importance");
CREATE INDEX "AgentMemory_lastAccessedAt_idx" ON "AgentMemory"("lastAccessedAt");
CREATE INDEX "AgentSkill_status_category_idx" ON "AgentSkill"("status", "category");

ALTER TABLE "AgentProposal"
    ADD CONSTRAINT "AgentProposal_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
