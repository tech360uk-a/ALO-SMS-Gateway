import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AgentAutonomyMode,
  AgentMemoryTier,
  AgentPlannerStrategy,
  AgentProposalStatus,
  AgentSkillStatus,
  CampaignStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { WhatsAppTemplateService } from '../delivery/whatsapp-template.service';
import { AgentLlmService } from './agent-llm.service';
import { AgentPlannerService } from './agent-planner.service';
import {
  AGENT_ALLOWED_ACTION_TYPES,
  AGENT_ALLOWED_PATH_PREFIXES,
  AGENT_HARD_DENIED_ACTIONS,
  clampInt,
  packContextAntiLostInMiddle,
  scoreMemories,
  verifyProposalDeterministically,
} from './agent-policy';
import { A2A_AGENT_CARDS, ISOLATED_MCP_TOOLS } from './agent-protocols';

const CONFIG_ID = 'default';

@Injectable()
export class AgentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: AgentLlmService,
    private readonly planner: AgentPlannerService,
    private readonly webhooks: WebhooksService,
    private readonly waTemplates: WhatsAppTemplateService,
  ) {}

  private async logAudit(
    userId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    detail: string,
    organizationId: string | null = null,
  ) {
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        userId,
        actorType: 'SUPER_ADMIN',
        action,
        entityType,
        entityId,
        detail: detail.slice(0, 500),
      },
    });
  }

  async getConfig() {
    const existing = await this.prisma.agentConfig.findUnique({ where: { id: CONFIG_ID } });
    const row =
      existing ??
      (await this.prisma.agentConfig.create({
        data: { id: CONFIG_ID, enabled: false, autonomyMode: AgentAutonomyMode.PROPOSE_ONLY },
      }));
    return {
      ...row,
      providerInfo: this.llm.describeProvider(),
      allowedActionTypes: AGENT_ALLOWED_ACTION_TYPES,
      hardDeniedActions: AGENT_HARD_DENIED_ACTIONS,
      allowedPatchPrefixes: AGENT_ALLOWED_PATH_PREFIXES,
    };
  }

  async updateConfig(actorUserId: string, body: Record<string, unknown>) {
    const current = await this.getConfig();
    const strategyInput = String(body.defaultStrategy ?? current.defaultStrategy).toUpperCase();
    const defaultStrategy = Object.values(AgentPlannerStrategy).includes(strategyInput as AgentPlannerStrategy)
      ? (strategyInput as AgentPlannerStrategy)
      : current.defaultStrategy;
    const modeInput = String(body.autonomyMode ?? current.autonomyMode).toUpperCase();
    const autonomyMode = Object.values(AgentAutonomyMode).includes(modeInput as AgentAutonomyMode)
      ? (modeInput as AgentAutonomyMode)
      : current.autonomyMode;

    const updated = await this.prisma.agentConfig.upsert({
      where: { id: CONFIG_ID },
      create: {
        id: CONFIG_ID,
        enabled: Boolean(body.enabled ?? false),
        autonomyMode,
        defaultStrategy,
        maxIterations: clampInt(body.maxIterations, 3, 1, 5),
        maxDailyRuns: clampInt(body.maxDailyRuns, 25, 1, 200),
        maxToolCallsPerRun: clampInt(body.maxToolCallsPerRun, 6, 1, 20),
        coreContextTokenBudget: clampInt(body.coreContextTokenBudget, 2000, 500, 12000),
        allowExternalLlm: Boolean(body.allowExternalLlm ?? false),
        providerName: this.llm.describeProvider().configuredProvider,
        updatedByUserId: actorUserId,
      },
      update: {
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : current.enabled,
        autonomyMode,
        defaultStrategy,
        maxIterations: clampInt(body.maxIterations, current.maxIterations, 1, 5),
        maxDailyRuns: clampInt(body.maxDailyRuns, current.maxDailyRuns, 1, 200),
        maxToolCallsPerRun: clampInt(body.maxToolCallsPerRun, current.maxToolCallsPerRun, 1, 20),
        coreContextTokenBudget: clampInt(body.coreContextTokenBudget, current.coreContextTokenBudget, 500, 12000),
        allowExternalLlm: body.allowExternalLlm !== undefined ? Boolean(body.allowExternalLlm) : current.allowExternalLlm,
        providerName: this.llm.describeProvider().configuredProvider,
        updatedByUserId: actorUserId,
      },
    });
    await this.logAudit(
      actorUserId,
      'agent.config.update',
      'AgentConfig',
      CONFIG_ID,
      `enabled=${updated.enabled}, mode=${updated.autonomyMode}, strategy=${updated.defaultStrategy}`,
    );
    return {
      ...updated,
      providerInfo: this.llm.describeProvider(),
      allowedActionTypes: AGENT_ALLOWED_ACTION_TYPES,
      hardDeniedActions: AGENT_HARD_DENIED_ACTIONS,
      allowedPatchPrefixes: AGENT_ALLOWED_PATH_PREFIXES,
    };
  }

  getProtocols() {
    return {
      a2aAgentCards: A2A_AGENT_CARDS,
      mcpTools: ISOLATED_MCP_TOOLS,
      hardDeniedActions: AGENT_HARD_DENIED_ACTIONS,
      allowedPatchPrefixes: AGENT_ALLOWED_PATH_PREFIXES,
    };
  }

  async getOverview() {
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const [config, runsToday, totalRuns, pendingProposals, approvedProposals, memoriesCount, skillsCount] =
      await Promise.all([
        this.getConfig(),
        this.prisma.agentRun.count({ where: { createdAt: { gte: startOfDay } } }),
        this.prisma.agentRun.count(),
        this.prisma.agentProposal.count({ where: { status: AgentProposalStatus.AWAITING_APPROVAL } }),
        this.prisma.agentProposal.count({ where: { status: AgentProposalStatus.APPROVED } }),
        this.prisma.agentMemory.count(),
        this.prisma.agentSkill.count(),
      ]);

    return {
      config,
      stats: {
        runsToday,
        maxDailyRuns: config.maxDailyRuns,
        totalRuns,
        pendingProposals,
        approvedProposals,
        memoriesCount,
        skillsCount,
      },
      protocols: {
        a2aCount: A2A_AGENT_CARDS.length,
        mcpCount: ISOLATED_MCP_TOOLS.length,
        hardDeniedCount: AGENT_HARD_DENIED_ACTIONS.length,
      },
    };
  }

  async runGoal(actorUserId: string, body: { goal?: string; strategy?: string; organizationId?: string }) {
    const config = await this.getConfig();
    if (!config.enabled) {
      throw new ForbiddenException('Autonomous Agent kill switch is OFF. Enable it in Agent Settings first.');
    }

    const goal = String(body.goal ?? '').trim();
    if (goal.length < 4 || goal.length > 1000) {
      throw new BadRequestException('Goal must be between 4 and 1000 characters.');
    }

    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const runsToday = await this.prisma.agentRun.count({ where: { createdAt: { gte: startOfDay } } });
    if (runsToday >= config.maxDailyRuns) {
      throw new ForbiddenException(`Daily agent run budget reached (${config.maxDailyRuns}/day).`);
    }

    const requestedStrategy = String(body.strategy ?? config.defaultStrategy).toUpperCase();
    const strategy = Object.values(AgentPlannerStrategy).includes(requestedStrategy as AgentPlannerStrategy)
      ? (requestedStrategy as AgentPlannerStrategy)
      : config.defaultStrategy;

    // 1. MemGPT + Generative Agents retrieval + Lost-in-the-Middle context packing
    const allMemories = await this.prisma.agentMemory.findMany({
      orderBy: [{ pinned: 'desc' }, { lastAccessedAt: 'desc' }],
      take: 50,
    });
    const scored = scoreMemories(allMemories, goal);
    const packed = packContextAntiLostInMiddle({
      coreGuardrails: [
        'Mode: Human-gated Super Admin co-pilot (never unrestricted takeover).',
        'Code evolution: Strictly proposal-only (.patch) for GitHub PR review.',
        'Self-correction: Always run Team B deterministic external verifier.',
      ],
      scoredMemories: scored,
      goal,
      tokenBudget: config.coreContextTokenBudget,
    });

    // 2. Optional free LLM advisory note (defaults to zero-cost DETERMINISTIC_FREE)
    const llmRes = await this.llm.complete(packed.packedText, {
      allowExternalLlm: config.allowExternalLlm,
    });

    // 3. Team A plan
    const teamAPlan = this.planner.buildPlan(goal, strategy, llmRes.content ?? llmRes.note ?? null);

    // 4. Team B external verifier + bounded Reflexion loop (Huang et al., 2023)
    const teamBResult = this.planner.verifyWithBoundedRefinement(
      teamAPlan.suggestedProposal,
      config.maxIterations,
    );

    const runStatus = teamBResult.report.passed ? 'COMPLETED' : 'BLOCKED';
    const summary = teamBResult.report.passed
      ? `Drafted "${teamAPlan.suggestedProposal.title}" (${teamBResult.report.riskLevel} risk) via ${strategy}; awaiting Super Admin approval.`
      : `Blocked "${teamAPlan.suggestedProposal.title}" by Team B deterministic checks (${teamBResult.report.findings.filter((f) => !f.passed).map((f) => f.checkId).join(', ')}).`;

    const run = await this.prisma.agentRun.create({
      data: {
        goal,
        strategy,
        status: runStatus,
        providerUsed: llmRes.providerUsed,
        teamAPlan: teamAPlan as unknown as Prisma.InputJsonValue,
        teamBVerification: {
          ...teamBResult.report,
          reflexionLessons: teamBResult.reflexionLessons,
          includedMemoryIds: packed.includedMemoryIds,
        } as unknown as Prisma.InputJsonValue,
        iterationsUsed: teamBResult.iterationsUsed,
        toolCallsUsed: Math.min(config.maxToolCallsPerRun, 2),
        estimatedTokens: llmRes.estimatedTokens,
        summary,
        createdByUserId: actorUserId,
      },
    });

    // Record failure lesson in REFLEXION memory if verifier blocked or refined
    if (teamBResult.reflexionLessons.length > 0) {
      await this.prisma.agentMemory.create({
        data: {
          tier: AgentMemoryTier.REFLEXION,
          title: `Lesson from run ${run.id.slice(-6)}`,
          content: teamBResult.reflexionLessons.join(' | ').slice(0, 800),
          tags: ['reflexion', strategy.toLowerCase()],
          importance: teamBResult.report.passed ? 6 : 8,
          createdByUserId: actorUserId,
        },
      });
    }

    // Create proposal only if autonomy mode is PROPOSE_ONLY (or read-only inspection)
    const isReadOnlyAction = ['INSPECT_PLATFORM_HEALTH', 'GENERATE_SECURITY_REPORT'].includes(
      teamAPlan.suggestedProposal.actionType,
    );
    let proposal = null;
    if (config.autonomyMode === AgentAutonomyMode.PROPOSE_ONLY || isReadOnlyAction) {
      proposal = await this.prisma.agentProposal.create({
        data: {
          runId: run.id,
          actionType: teamAPlan.suggestedProposal.actionType,
          title: teamAPlan.suggestedProposal.title,
          rationale: teamAPlan.suggestedProposal.rationale,
          targetPath: teamAPlan.suggestedProposal.targetPath ?? null,
          organizationId: body.organizationId ? String(body.organizationId).trim() : null,
          payload: teamAPlan.suggestedProposal.payload as Prisma.InputJsonValue,
          unifiedDiff: teamAPlan.suggestedProposal.unifiedDiff ?? null,
          rollbackPlan: teamAPlan.suggestedProposal.rollbackPlan,
          riskLevel: teamBResult.report.riskLevel,
          riskScore: teamBResult.report.riskScore,
          verifierPassed: teamBResult.report.passed,
          verifierFindings: teamBResult.report.findings as unknown as Prisma.InputJsonValue,
          status: teamBResult.report.passed
            ? AgentProposalStatus.AWAITING_APPROVAL
            : AgentProposalStatus.REJECTED,
        },
      });
    }

    await this.logAudit(actorUserId, 'agent.run', 'AgentRun', run.id, `strategy=${strategy}, status=${runStatus}, provider=${llmRes.providerUsed}`);
    return { run, proposal, providerUsed: llmRes.providerUsed, contextTokens: packed.estimatedTokens };
  }

  listRuns(take = 20) {
    return this.prisma.agentRun.findMany({
      orderBy: { createdAt: 'desc' },
      take: clampInt(take, 20, 1, 100),
    });
  }

  listProposals(status?: string, take = 40) {
    const validStatus = status && Object.values(AgentProposalStatus).includes(status.toUpperCase() as AgentProposalStatus)
      ? (status.toUpperCase() as AgentProposalStatus)
      : undefined;
    return this.prisma.agentProposal.findMany({
      where: validStatus ? { status: validStatus } : undefined,
      orderBy: { createdAt: 'desc' },
      take: clampInt(take, 40, 1, 100),
    });
  }

  async createManualProposal(actorUserId: string, body: Record<string, unknown>) {
    const actionType = String(body.actionType ?? '').trim().toUpperCase();
    const title = String(body.title ?? '').trim();
    const rationale = String(body.rationale ?? '').trim() || 'Super Admin proposal submission.';
    const targetPath = body.targetPath ? String(body.targetPath).trim() : null;
    const unifiedDiff = body.unifiedDiff ? String(body.unifiedDiff) : null;
    const rollbackPlan = String(body.rollbackPlan ?? '').trim();
    const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};

    if (!title) throw new BadRequestException('Proposal title is required.');

    const report = verifyProposalDeterministically({
      actionType,
      title,
      targetPath,
      unifiedDiff,
      rollbackPlan,
      payload,
    });

    const proposal = await this.prisma.agentProposal.create({
      data: {
        actionType,
        title: title.slice(0, 180),
        rationale: rationale.slice(0, 1000),
        targetPath,
        organizationId: body.organizationId ? String(body.organizationId).trim() : null,
        payload: payload as Prisma.InputJsonValue,
        unifiedDiff: unifiedDiff ? unifiedDiff.slice(0, 20_000) : null,
        rollbackPlan: rollbackPlan.slice(0, 500),
        riskLevel: report.riskLevel,
        riskScore: report.riskScore,
        verifierPassed: report.passed,
        verifierFindings: report.findings as unknown as Prisma.InputJsonValue,
        status: report.passed ? AgentProposalStatus.AWAITING_APPROVAL : AgentProposalStatus.REJECTED,
      },
    });
    await this.logAudit(actorUserId, 'agent.proposal.create', 'AgentProposal', proposal.id, `${actionType} risk=${report.riskLevel} passed=${report.passed}`);
    return { proposal, verification: report };
  }

  async approveProposal(actorUserId: string, id: string) {
    const p = await this.prisma.agentProposal.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Proposal not found');
    if (!p.verifierPassed) {
      throw new ForbiddenException('Cannot approve a proposal that failed Team B deterministic verification.');
    }
    if (p.status !== AgentProposalStatus.AWAITING_APPROVAL) {
      throw new ConflictException(`Proposal is in status ${p.status} and cannot be approved.`);
    }
    const updated = await this.prisma.agentProposal.update({
      where: { id },
      data: {
        status: AgentProposalStatus.APPROVED,
        approvedByUserId: actorUserId,
        approvedAt: new Date(),
      },
    });
    await this.logAudit(actorUserId, 'agent.proposal.approve', 'AgentProposal', id, `${p.actionType}: ${p.title}`);
    return updated;
  }

  async rejectProposal(actorUserId: string, id: string, reason?: string) {
    const p = await this.prisma.agentProposal.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Proposal not found');
    if (p.status === AgentProposalStatus.EXECUTED) {
      throw new ConflictException('Already executed proposals cannot be rejected.');
    }
    const updated = await this.prisma.agentProposal.update({
      where: { id },
      data: {
        status: AgentProposalStatus.REJECTED,
        executionResult: { rejectedReason: String(reason ?? 'Rejected by Super Admin').slice(0, 300) },
      },
    });
    await this.logAudit(actorUserId, 'agent.proposal.reject', 'AgentProposal', id, `${p.actionType}`);
    return updated;
  }

  /**
   * Executes ONLY explicitly approved, allowlisted actions.
   * Code patches NEVER write to live disk — they return a safe exportable patch bundle.
   */
  async executeProposal(actorUserId: string, id: string) {
    const config = await this.getConfig();
    if (!config.enabled) {
      throw new ForbiddenException('Autonomous Agent kill switch is OFF.');
    }
    const p = await this.prisma.agentProposal.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Proposal not found');
    if (p.status !== AgentProposalStatus.APPROVED) {
      throw new ConflictException('Only APPROVED proposals can be executed.');
    }
    if (!p.verifierPassed) {
      throw new ForbiddenException('Proposal failed deterministic verification.');
    }

    const payload = (p.payload && typeof p.payload === 'object' ? p.payload : {}) as Record<string, unknown>;
    let result: Record<string, unknown>;

    switch (p.actionType) {
      case 'INSPECT_PLATFORM_HEALTH': {
        const [orgs, devices, messages24h, failedWebhooks] = await Promise.all([
          this.prisma.organization.count(),
          this.prisma.device.count(),
          this.prisma.message.count({ where: { createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
          this.prisma.webhookDelivery.count({ where: { success: false, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
        ]);
        result = { summary: 'Read-only health inspection completed.', orgs, devices, messages24h, failedWebhooks };
        break;
      }
      case 'GENERATE_SECURITY_REPORT': {
        const [recentAuditEvents, failedWebhooks, pendingApprovals, revokedKeys] = await Promise.all([
          this.prisma.auditLog.count({ where: { createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
          this.prisma.webhookDelivery.count({ where: { success: false, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
          this.prisma.agentProposal.count({ where: { status: AgentProposalStatus.AWAITING_APPROVAL } }),
          this.prisma.apiKey.count({ where: { isActive: false } }),
        ]);
        result = {
          summary: 'Security posture snapshot generated (zero secrets exposed).',
          recentAuditEvents,
          failedWebhooks24h: failedWebhooks,
          pendingAgentApprovals: pendingApprovals,
          inactiveApiKeys: revokedKeys,
          killSwitchEnabled: config.enabled,
          autonomyMode: config.autonomyMode,
        };
        break;
      }
      case 'SYNC_WHATSAPP_TEMPLATES': {
        const sync = await this.waTemplates.syncFromMeta(p.organizationId ?? undefined, actorUserId, 'SUPER_ADMIN', false);
        result = { summary: 'WhatsApp template status sync executed.', sync };
        break;
      }
      case 'UPDATE_WEBHOOK_RETRY_POLICY': {
        if (!p.organizationId) {
          throw new BadRequestException('organizationId is required on the proposal to update webhook retry policy.');
        }
        const saved = await this.webhooks.updateSettings(p.organizationId, actorUserId, {
          maxAttempts: payload.maxAttempts as number | undefined,
          baseDelayMs: payload.baseDelayMs as number | undefined,
          maxDelayMs: payload.maxDelayMs as number | undefined,
          backoffMultiplier: payload.backoffMultiplier as number | undefined,
          timeoutMs: payload.timeoutMs as number | undefined,
        });
        result = { summary: 'Webhook retry policy updated within safe bounds.', policy: saved };
        break;
      }
      case 'ADJUST_ORG_BATTERY_THRESHOLD': {
        if (!p.organizationId) {
          throw new BadRequestException('organizationId is required to update low-battery threshold.');
        }
        const threshold = clampInt(payload.lowBatteryThreshold, 20, 5, 50);
        const org = await this.prisma.organization.update({
          where: { id: p.organizationId },
          data: { lowBatteryThreshold: threshold },
          select: { id: true, name: true, lowBatteryThreshold: true },
        });
        result = { summary: `Updated low-battery threshold to ${threshold}%.`, organization: org };
        break;
      }
      case 'PAUSE_CAMPAIGN': {
        const campaignId = String(payload.campaignId ?? '').trim();
        if (!campaignId) throw new BadRequestException('campaignId is required to pause a campaign.');
        const campaign = await this.prisma.campaign.update({
          where: { id: campaignId },
          data: { status: CampaignStatus.PAUSED },
          select: { id: true, name: true, status: true },
        });
        result = { summary: `Paused campaign "${campaign.name}".`, campaign };
        break;
      }
      case 'REGISTER_SKILL_TEMPLATE': {
        const name = String(payload.name ?? `skill_${Date.now().toString(36)}`).trim().slice(0, 80);
        const skill = await this.prisma.agentSkill.upsert({
          where: { name },
          create: {
            name,
            description: String(payload.description ?? p.rationale).slice(0, 400),
            category: String(payload.category ?? 'OPERATIONS').slice(0, 40),
            promptTemplate: String(payload.promptTemplate ?? '').slice(0, 4000),
            inputSchema: (payload.inputSchema ?? {}) as Prisma.InputJsonValue,
            allowedTools: ['alo.health.inspect'],
            status: AgentSkillStatus.DRAFT,
            verifiedByCheck: false,
          },
          update: {
            description: String(payload.description ?? p.rationale).slice(0, 400),
            promptTemplate: String(payload.promptTemplate ?? '').slice(0, 4000),
            status: AgentSkillStatus.DRAFT,
            verifiedByCheck: false,
          },
        });
        result = { summary: `Registered Voyager skill template "${skill.name}" as DRAFT.`, skillId: skill.id };
        break;
      }
      case 'PROPOSE_CODE_PATCH': {
        // NEVER overwrite live production files on disk!
        result = {
          summary: 'Code patch exported safely for manual GitHub PR review (live server files untouched).',
          targetPath: p.targetPath,
          gitWorkflow: [
            `git checkout -b agent/${p.id.slice(-8)}`,
            `# Apply reviewed patch to ${p.targetPath}`,
            'npx tsc --noEmit && npm test -- --runInBand',
            'git commit -am "chore: apply verified agent proposal"',
            '# Open PR for Team B review -> merge to main -> git pull origin main on Ubuntu',
          ],
          diffPreview: p.unifiedDiff ?? '',
        };
        break;
      }
      default:
        throw new ForbiddenException(`Action "${p.actionType}" is not permitted for execution.`);
    }

    const updated = await this.prisma.agentProposal.update({
      where: { id },
      data: {
        status: AgentProposalStatus.EXECUTED,
        executedAt: new Date(),
        executionResult: result as Prisma.InputJsonValue,
      },
    });
    await this.logAudit(actorUserId, 'agent.proposal.execute', 'AgentProposal', id, `${p.actionType}`, p.organizationId);
    return updated;
  }

  async listMemories(query?: string, tier?: string) {
    const validTier = tier && Object.values(AgentMemoryTier).includes(tier.toUpperCase() as AgentMemoryTier)
      ? (tier.toUpperCase() as AgentMemoryTier)
      : undefined;
    const rows = await this.prisma.agentMemory.findMany({
      where: validTier ? { tier: validTier } : undefined,
      orderBy: [{ pinned: 'desc' }, { lastAccessedAt: 'desc' }],
      take: 100,
    });
    if (query && query.trim()) {
      return scoreMemories(rows, query.trim());
    }
    return rows.map((r) => ({ ...r, score: null }));
  }

  async createMemory(actorUserId: string, body: Record<string, unknown>) {
    const title = String(body.title ?? '').trim();
    const content = String(body.content ?? '').trim();
    if (!title || !content) throw new BadRequestException('Memory title and content are required.');
    const tierInput = String(body.tier ?? 'EPISODIC').toUpperCase();
    const tier = Object.values(AgentMemoryTier).includes(tierInput as AgentMemoryTier)
      ? (tierInput as AgentMemoryTier)
      : AgentMemoryTier.EPISODIC;
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10)
      : [];

    const row = await this.prisma.agentMemory.create({
      data: {
        tier,
        title: title.slice(0, 160),
        content: content.slice(0, 4000),
        tags,
        importance: clampInt(body.importance, 5, 1, 10),
        pinned: Boolean(body.pinned ?? false),
        createdByUserId: actorUserId,
      },
    });
    await this.logAudit(actorUserId, 'agent.memory.create', 'AgentMemory', row.id, `tier=${tier}`);
    return row;
  }

  async deleteMemory(actorUserId: string, id: string) {
    await this.prisma.agentMemory.delete({ where: { id } });
    await this.logAudit(actorUserId, 'agent.memory.delete', 'AgentMemory', id, 'deleted memory entry');
    return { deleted: true, id };
  }

  listSkills() {
    return this.prisma.agentSkill.findMany({ orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }], take: 100 });
  }

  async createSkill(actorUserId: string, body: Record<string, unknown>) {
    const name = String(body.name ?? '').trim().slice(0, 80);
    const description = String(body.description ?? '').trim().slice(0, 400);
    const promptTemplate = String(body.promptTemplate ?? '').trim().slice(0, 4000);
    if (!name || !promptTemplate) throw new BadRequestException('Skill name and promptTemplate are required.');

    const check = verifyProposalDeterministically({
      actionType: 'REGISTER_SKILL_TEMPLATE',
      title: name,
      promptTemplate,
      rollbackPlan: 'Mark the skill DEPRECATED from the Skill Library.',
    });
    if (!check.passed) {
      throw new ForbiddenException(
        `Skill template blocked by Team B static scanner: ${check.findings.filter((f) => !f.passed).map((f) => f.message).join('; ')}`,
      );
    }

    const row = await this.prisma.agentSkill.create({
      data: {
        name,
        description: description || 'Declarative workflow template.',
        category: String(body.category ?? 'OPERATIONS').slice(0, 40),
        promptTemplate,
        inputSchema: (body.inputSchema ?? {}) as Prisma.InputJsonValue,
        allowedTools: Array.isArray(body.allowedTools)
          ? body.allowedTools.map((t) => String(t)).filter((id) => ISOLATED_MCP_TOOLS.some((m) => m.id === id))
          : ['alo.health.inspect'],
        status: AgentSkillStatus.VERIFIED,
        verifiedByCheck: true,
      },
    });
    await this.logAudit(actorUserId, 'agent.skill.create', 'AgentSkill', row.id, `name=${name}`);
    return row;
  }

  async approveSkill(actorUserId: string, id: string) {
    const skill = await this.prisma.agentSkill.findUnique({ where: { id } });
    if (!skill) throw new NotFoundException('Skill not found');
    const check = verifyProposalDeterministically({
      actionType: 'REGISTER_SKILL_TEMPLATE',
      title: skill.name,
      promptTemplate: skill.promptTemplate,
      rollbackPlan: 'Mark the skill DEPRECATED.',
    });
    if (!check.passed) {
      throw new ForbiddenException('Skill failed static verification and cannot be approved.');
    }
    const updated = await this.prisma.agentSkill.update({
      where: { id },
      data: { status: AgentSkillStatus.APPROVED, verifiedByCheck: true, approvedByUserId: actorUserId },
    });
    await this.logAudit(actorUserId, 'agent.skill.approve', 'AgentSkill', id, `name=${skill.name}`);
    return updated;
  }
}
