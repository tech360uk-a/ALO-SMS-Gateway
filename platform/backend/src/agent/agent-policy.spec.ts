import {
  isAllowedProposalPath,
  packContextAntiLostInMiddle,
  scoreMemories,
  verifyProposalDeterministically,
} from './agent-policy';
import { AgentPlannerService } from './agent-planner.service';

describe('agent-policy deterministic safeguards', () => {
  test('blocks traversal, secrets, auth guards, and migrations in patch paths', () => {
    expect(isAllowedProposalPath('platform/.env').ok).toBe(false);
    expect(isAllowedProposalPath('../secret.txt').ok).toBe(false);
    expect(isAllowedProposalPath('platform/backend/src/common/auth.ts').ok).toBe(false);
    expect(isAllowedProposalPath('platform/backend/src/agent/agent-policy.ts').ok).toBe(false);
    expect(isAllowedProposalPath('platform/backend/prisma/migrations/20261228_init/migration.sql').ok).toBe(false);
    expect(isAllowedProposalPath('docs/AGENT_EVOLUTION_NOTES.md').ok).toBe(true);
    expect(isAllowedProposalPath('platform/frontend/components/Example.tsx').ok).toBe(true);
  });

  test('blocks forbidden dynamic execution, shell, Decepticon, and raw HTML patterns', () => {
    const evalCheck = verifyProposalDeterministically({
      actionType: 'PROPOSE_CODE_PATCH',
      title: 'Unsafe dynamic code',
      targetPath: 'platform/backend/src/demo.ts',
      unifiedDiff: '+ eval("1+1")',
      rollbackPlan: 'Revert PR commit cleanly.',
    });
    expect(evalCheck.passed).toBe(false);
    expect(evalCheck.riskLevel).toBe('BLOCKED');
    expect(evalCheck.findings.some((f) => f.checkId === 'NO_EVAL' && !f.passed)).toBe(true);

    const decCheck = verifyProposalDeterministically({
      actionType: 'REGISTER_SKILL_TEMPLATE',
      title: 'Bad reference',
      promptTemplate: 'Run bittersecurity/decepticon scanner',
      rollbackPlan: 'Mark skill deprecated.',
    });
    expect(decCheck.passed).toBe(false);
    expect(decCheck.findings.some((f) => f.checkId === 'NO_DECEPTICON' && !f.passed)).toBe(true);
  });

  test('blocks non-allowlisted Super Admin actions', () => {
    const check = verifyProposalDeterministically({
      actionType: 'GRANT_SUPER_ADMIN',
      title: 'Self promote',
      rollbackPlan: 'Demote user account later.',
    });
    expect(check.passed).toBe(false);
    expect(check.riskLevel).toBe('BLOCKED');
  });

  test('accepts safe allowlisted webhook retry policy within bounds', () => {
    const ok = verifyProposalDeterministically({
      actionType: 'UPDATE_WEBHOOK_RETRY_POLICY',
      title: 'Safe retry policy',
      payload: { maxAttempts: 5, timeoutMs: 10000 },
      rollbackPlan: 'Restore previous policy from AuditLog.',
    });
    expect(ok.passed).toBe(true);
    expect(ok.riskLevel).toBe('LOW');

    const bad = verifyProposalDeterministically({
      actionType: 'UPDATE_WEBHOOK_RETRY_POLICY',
      title: 'Excessive retries',
      payload: { maxAttempts: 99, timeoutMs: 90000 },
      rollbackPlan: 'Restore previous policy from AuditLog.',
    });
    expect(bad.passed).toBe(false);
  });

  test('Generative Agents scoring boosts relevant, important, pinned recent memories', () => {
    const now = Date.now();
    const ranked = scoreMemories(
      [
        {
          id: 'old',
          tier: 'ARCHIVAL',
          title: 'Unrelated note',
          content: 'Coffee shop hours',
          tags: [],
          importance: 2,
          pinned: false,
          lastAccessedAt: new Date(now - 1000 * 3600 * 240),
        },
        {
          id: 'hot',
          tier: 'REFLEXION',
          title: 'Webhook timeout lesson',
          content: 'Always cap webhook retry timeout at 30 seconds.',
          tags: ['webhook', 'retry'],
          importance: 9,
          pinned: true,
          lastAccessedAt: new Date(now - 1000 * 60),
        },
      ],
      'webhook retry timeout',
      now,
    );
    expect(ranked[0].id).toBe('hot');
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
  });

  test('Lost in the Middle packs core rules at start and active goal at end', () => {
    const packed = packContextAntiLostInMiddle({
      coreGuardrails: ['Never disable auth.'],
      scoredMemories: [],
      goal: 'Check platform health',
      tokenBudget: 1000,
    });
    expect(packed.packedText.startsWith('[START: CORE GUARDRAILS]')).toBe(true);
    expect(packed.packedText.includes('[END: ACTIVE TASK & SAFETY CHECK]')).toBe(true);
  });

  test('AgentPlannerService supports LLMCompiler waves, Tree of Thoughts, ReAct, and ReWOO', () => {
    const planner = new AgentPlannerService();
    const dag = planner.buildPlan('Check webhook retry backoff', 'LLM_COMPILER');
    expect(dag.dagWaves?.[0]).toEqual(['S1', 'S2']);
    expect(dag.suggestedProposal.actionType).toBe('UPDATE_WEBHOOK_RETRY_POLICY');

    const tot = planner.buildPlan('Inspect security posture', 'TREE_OF_THOUGHTS');
    expect(tot.branches?.some((b) => b.id === 'B3' && !b.selected)).toBe(true);

    const react = planner.buildPlan('Sync WhatsApp templates', 'REACT');
    expect(react.reactTrace?.length).toBe(3);

    const rewoo = planner.buildPlan('Evolve code safely', 'REWOO');
    expect(rewoo.suggestedProposal.actionType).toBe('PROPOSE_CODE_PATCH');
  });
});
