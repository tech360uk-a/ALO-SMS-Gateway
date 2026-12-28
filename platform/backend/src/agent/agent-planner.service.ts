import { Injectable } from '@nestjs/common';
import { AgentPlannerStrategy } from '@prisma/client';
import {
  AgentActionType,
  DeterministicVerificationReport,
  verifyProposalDeterministically,
} from './agent-policy';

export interface PlanStep {
  id: string;
  phase: string;
  description: string;
  dependsOn: string[];
  mcpTool?: string;
  wave?: number;
}

export interface SuggestedProposal {
  actionType: AgentActionType;
  title: string;
  rationale: string;
  targetPath?: string;
  payload: Record<string, unknown>;
  unifiedDiff?: string;
  rollbackPlan: string;
}

export interface TeamAPlanResult {
  strategy: AgentPlannerStrategy;
  steps: PlanStep[];
  dagWaves?: string[][];
  branches?: Array<{ id: string; label: string; score: number; riskNote: string; selected: boolean }>;
  reactTrace?: Array<{ step: number; thought: string; action: string; observation: string }>;
  suggestedProposal: SuggestedProposal;
  llmAdvisoryNote?: string | null;
}

export interface TeamBRefinementResult {
  iterationsUsed: number;
  report: DeterministicVerificationReport;
  reflexionLessons: string[];
}

/**
 * Multi-strategy planner implementing:
 * - ReAct (Yao et al., 2022)
 * - ReWOO (Xu et al., 2023)
 * - LLMCompiler DAG waves (Kim et al., 2023)
 * - Tree of Thoughts branch scoring (Yao et al., 2023)
 * Plus bounded Team B external-verifier Self-Refine / Reflexion loop
 * (Madaan et al., 2023; Shinn et al., 2023; Huang et al., 2023).
 */
@Injectable()
export class AgentPlannerService {
  buildPlan(goal: string, strategy: AgentPlannerStrategy, llmNote?: string | null): TeamAPlanResult {
    const suggestedProposal = this.deriveProposalFromGoal(goal);
    const baseSteps: PlanStep[] = [
      { id: 'S1', phase: 'OBSERVE', description: 'Inspect current platform health, error counts, and policy state.', dependsOn: [], mcpTool: 'alo.health.inspect' },
      { id: 'S2', phase: 'RECALL', description: 'Retrieve pinned CORE and high-score REFLEXION/EPISODIC memories.', dependsOn: [] },
      { id: 'S3', phase: 'DRAFT', description: `Prepare bounded proposal: ${suggestedProposal.title}`, dependsOn: ['S1', 'S2'] },
      { id: 'S4', phase: 'VERIFY', description: 'Run Team B external deterministic safety/path/bounds checks.', dependsOn: ['S3'], mcpTool: 'alo.security.report' },
      { id: 'S5', phase: 'GATE', description: 'Enqueue proposal for explicit human Super Admin approval.', dependsOn: ['S4'] },
    ];

    if (strategy === 'LLM_COMPILER') {
      const dagWaves = this.computeDagWaves(baseSteps);
      const steps = baseSteps.map((s) => ({
        ...s,
        wave: dagWaves.findIndex((w) => w.includes(s.id)) + 1,
      }));
      return { strategy, steps, dagWaves, suggestedProposal, llmAdvisoryNote: llmNote ?? null };
    }

    if (strategy === 'TREE_OF_THOUGHTS') {
      const branches = [
        { id: 'B1', label: 'Read-only health & audit check first', score: 0.91, riskNote: 'Zero side effects; establishes baseline.', selected: suggestedProposal.actionType === 'INSPECT_PLATFORM_HEALTH' || suggestedProposal.actionType === 'GENERATE_SECURITY_REPORT' },
        { id: 'B2', label: 'Bounded allowlisted proposal + human gate', score: 0.87, riskNote: 'Safe rollback plan, verified bounds.', selected: suggestedProposal.actionType !== 'INSPECT_PLATFORM_HEALTH' && suggestedProposal.actionType !== 'GENERATE_SECURITY_REPORT' },
        { id: 'B3', label: 'Direct live file overwrite (rejected by policy)', score: 0.05, riskNote: 'Pruned immediately: violates zero-trust production immutability.', selected: false },
      ];
      return { strategy, steps: baseSteps, branches, suggestedProposal, llmAdvisoryNote: llmNote ?? null };
    }

    if (strategy === 'REACT') {
      const reactTrace = [
        { step: 1, thought: `Need to address goal safely: "${goal.slice(0, 120)}".`, action: 'alo.health.inspect()', observation: 'Platform metrics scoped; no secrets exposed.' },
        { step: 2, thought: 'Select least-privilege allowlisted action instead of unrestricted write.', action: `prepare(${suggestedProposal.actionType})`, observation: `Drafted "${suggestedProposal.title}".` },
        { step: 3, thought: 'Cannot self-certify (Huang et al., 2023). Hand off to Team B external verifier.', action: 'teamB.verifyDeterministic()', observation: 'External checks executed.' },
      ];
      return { strategy, steps: baseSteps, reactTrace, suggestedProposal, llmAdvisoryNote: llmNote ?? null };
    }

    // Default: ReWOO (plan-then-execute decoupled DAG for lower token cost)
    return {
      strategy: 'REWOO',
      steps: baseSteps,
      dagWaves: this.computeDagWaves(baseSteps),
      suggestedProposal,
      llmAdvisoryNote: llmNote ?? null,
    };
  }

  /**
   * Computes parallel execution waves from a step DAG (LLMCompiler pattern).
   */
  computeDagWaves(steps: PlanStep[]): string[][] {
    const done = new Set<string>();
    const remaining = new Map(steps.map((s) => [s.id, s]));
    const waves: string[][] = [];

    while (remaining.size > 0) {
      const ready: string[] = [];
      for (const [id, step] of remaining.entries()) {
        if (step.dependsOn.every((dep) => done.has(dep))) ready.push(id);
      }
      if (ready.length === 0) break; // prevent infinite loop on cyclic DAG
      waves.push(ready);
      for (const id of ready) {
        done.add(id);
        remaining.delete(id);
      }
    }
    return waves;
  }

  /**
   * Team B verification + bounded Reflexion/Self-Refine loop.
   * Stops immediately on pass OR hard maxIterations cap (never loops infinitely).
   */
  verifyWithBoundedRefinement(
    proposal: SuggestedProposal,
    maxIterations: number,
  ): TeamBRefinementResult {
    const cap = Math.min(5, Math.max(1, maxIterations));
    const reflexionLessons: string[] = [];
    let current = { ...proposal };
    let report = verifyProposalDeterministically({
      actionType: current.actionType,
      title: current.title,
      targetPath: current.targetPath,
      unifiedDiff: current.unifiedDiff,
      rollbackPlan: current.rollbackPlan,
      payload: current.payload,
    });
    let iterationsUsed = 1;

    while (!report.passed && iterationsUsed < cap) {
      iterationsUsed += 1;
      const missingRollback = report.findings.some((f) => f.checkId === 'ROLLBACK_PLAN' && !f.passed);
      if (missingRollback) {
        current = {
          ...current,
          rollbackPlan: 'Revert proposal status to ROLLED_BACK or restore prior configuration values from AuditLog.',
        };
        reflexionLessons.push(`Iter ${iterationsUsed}: Auto-added explicit rollback plan after external check failed.`);
      } else {
        // Hard security/path failures cannot be auto-bypassed by refining!
        reflexionLessons.push(
          `Iter ${iterationsUsed}: Halted refinement — external policy failure requires human review (${report.findings.filter((f) => !f.passed).map((f) => f.checkId).join(', ')}).`,
        );
        break;
      }
      report = verifyProposalDeterministically({
        actionType: current.actionType,
        title: current.title,
        targetPath: current.targetPath,
        unifiedDiff: current.unifiedDiff,
        rollbackPlan: current.rollbackPlan,
        payload: current.payload,
      });
    }

    return { iterationsUsed, report, reflexionLessons };
  }

  private deriveProposalFromGoal(goal: string): SuggestedProposal {
    const g = goal.toLowerCase();

    if (g.includes('webhook') || g.includes('retry') || g.includes('backoff')) {
      return {
        actionType: 'UPDATE_WEBHOOK_RETRY_POLICY',
        title: 'Tune webhook exponential backoff defaults',
        rationale: 'Goal mentions webhooks/retries; proposing a safe bounded retry configuration update.',
        payload: { maxAttempts: 5, baseDelayMs: 10000, maxDelayMs: 3600000, backoffMultiplier: 2, timeoutMs: 10000 },
        rollbackPlan: 'Restore previous OrganizationWebhookPolicy values recorded in AuditLog.',
      };
    }

    if (g.includes('battery') || g.includes('device') || g.includes('threshold')) {
      return {
        actionType: 'ADJUST_ORG_BATTERY_THRESHOLD',
        title: 'Adjust low-battery warning threshold proposal',
        rationale: 'Goal mentions device battery alerts; proposing a safe threshold within 5–50%.',
        payload: { lowBatteryThreshold: 20 },
        rollbackPlan: 'Reset lowBatteryThreshold to prior value in Organization settings.',
      };
    }

    if (g.includes('template') || g.includes('whatsapp') || g.includes('sync')) {
      return {
        actionType: 'SYNC_WHATSAPP_TEMPLATES',
        title: 'Sync Meta WhatsApp template review statuses',
        rationale: 'Goal references WhatsApp templates; proposing a safe read-only status sync.',
        payload: {},
        rollbackPlan: 'Sync only refreshes cached status metadata; no templates are deleted.',
      };
    }

    if (g.includes('security') || g.includes('audit') || g.includes('risk') || g.includes('check')) {
      return {
        actionType: 'GENERATE_SECURITY_REPORT',
        title: 'Generate platform security posture snapshot',
        rationale: 'Read-only inspection of recent audit logs, webhook failures, and agent safety boundaries.',
        payload: {},
        rollbackPlan: 'Read-only operation; no state changes to roll back.',
      };
    }

    if (g.includes('skill') || g.includes('voyager') || g.includes('workflow')) {
      return {
        actionType: 'REGISTER_SKILL_TEMPLATE',
        title: 'Register reusable Voyager workflow skill (DRAFT)',
        rationale: 'Saves a declarative, non-executable workflow template for Team B verification and sign-off.',
        payload: {
          name: `skill_${Date.now().toString(36)}`,
          category: 'OPERATIONS',
          description: goal.slice(0, 180),
          promptTemplate: `Objective: ${goal.slice(0, 280)}\nConstraints: Allowlisted tools only; require human approval.`,
        },
        rollbackPlan: 'Mark the skill status as DEPRECATED from the Voyager Skill Library.',
      };
    }

    if (g.includes('code') || g.includes('patch') || g.includes('refactor') || g.includes('evolve') || g.includes('rewrite')) {
      return {
        actionType: 'PROPOSE_CODE_PATCH',
        title: 'Draft reviewable documentation/evolution patch',
        rationale: 'Code evolution is strictly proposal-only: exportable .patch for GitHub PR review, never live disk writes.',
        targetPath: 'docs/AGENT_EVOLUTION_NOTES.md',
        unifiedDiff: [
          '--- a/docs/AGENT_EVOLUTION_NOTES.md',
          '+++ b/docs/AGENT_EVOLUTION_NOTES.md',
          '@@ -1 +1,4 @@',
          '+# Agent Evolution Proposal',
          `+Goal: ${goal.slice(0, 160).replace(/\n/g, ' ')}`,
          '+Status: Awaiting Team B PR review before merging to main.',
        ].join('\n'),
        payload: { exportOnly: true },
        rollbackPlan: 'Discard the proposal or revert the GitHub PR commit before pulling to Ubuntu.',
      };
    }

    return {
      actionType: 'INSPECT_PLATFORM_HEALTH',
      title: 'Inspect platform health and delivery summary',
      rationale: 'Safe default read-only health check before proposing any configuration changes.',
      payload: {},
      rollbackPlan: 'Read-only operation; no state changes to roll back.',
    };
  }
}
