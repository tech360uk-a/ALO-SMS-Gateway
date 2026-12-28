/**
 * Deterministic policy engine, static safety scanner, memory scorer,
 * and Lost-in-the-Middle context packer for the ALO Autonomous Agent Control Plane.
 *
 * Design grounding:
 * - Huang et al. (2023) "LLMs Cannot Self-Correct Reasoning Yet":
 *   NEVER trust LLM self-critique alone. Every proposal/skill MUST pass
 *   external deterministic checks here before awaiting human Super Admin approval.
 * - Liu et al. (2023) "Lost in the Middle":
 *   Pack highest-priority instructions and critical constraints at the START
 *   and END of the context window, placing lower-priority archival notes in the middle.
 * - Park et al. (2023) "Generative Agents":
 *   Score memory recall by weighted (recency + importance + relevance).
 */

export const AGENT_ALLOWED_ACTION_TYPES = [
  'INSPECT_PLATFORM_HEALTH',
  'GENERATE_SECURITY_REPORT',
  'SYNC_WHATSAPP_TEMPLATES',
  'UPDATE_WEBHOOK_RETRY_POLICY',
  'ADJUST_ORG_BATTERY_THRESHOLD',
  'PAUSE_CAMPAIGN',
  'PROPOSE_CODE_PATCH',
  'REGISTER_SKILL_TEMPLATE',
] as const;

export type AgentActionType = (typeof AGENT_ALLOWED_ACTION_TYPES)[number];

/**
 * Actions permanently denied to the AI regardless of prompt or autonomy mode.
 * Exposed in the UI so Super Admins have transparent, auditable boundaries.
 */
export const AGENT_HARD_DENIED_ACTIONS = [
  { code: 'MODIFY_SUPER_ADMIN_ROLE', reason: 'AI cannot grant, revoke, or elevate SUPER_ADMIN accounts.' },
  { code: 'DELETE_TENANT_OR_DB', reason: 'AI cannot delete users, organizations, tables, or backups.' },
  { code: 'DISABLE_SECURITY_CONTROLS', reason: 'AI cannot disable auth, HMAC signatures, TLS, CSP, or rate limits.' },
  { code: 'READ_OR_EXPORT_SECRETS', reason: 'AI cannot decrypt or output API keys, JWT secrets, SMTP or WABA tokens.' },
  { code: 'EXECUTE_ARBITRARY_SHELL', reason: 'AI cannot spawn shell commands or eval dynamic code on the server.' },
  { code: 'MUTATE_LIVE_PRODUCTION_FILES', reason: 'Code evolution is strictly proposal-only (.patch) for GitHub main review.' },
  { code: 'OVERRIDE_KILL_SWITCH', reason: 'Only a human Super Admin can enable or disable AgentConfig.enabled.' },
] as const;

export const AGENT_ALLOWED_PATH_PREFIXES = [
  'platform/backend/src/',
  'platform/frontend/app/',
  'platform/frontend/components/',
  'platform/frontend/lib/',
  'docs/',
] as const;

export const AGENT_DENIED_PATH_PATTERNS: RegExp[] = [
  /(^|\/)\.env/i,
  /\.(keystore|jks|pem|key|p12|crt)$/i,
  /(^|\/)platform\/backend\/src\/auth\//i,
  /(^|\/)platform\/backend\/src\/common\/auth\.ts$/i,
  /(^|\/)platform\/backend\/src\/common\/security\.ts$/i,
  /(^|\/)platform\/backend\/src\/common\/webhook-security\.ts$/i,
  /(^|\/)platform\/backend\/src\/agent\/agent-policy\.ts$/i,
  /(^|\/)platform\/backend\/prisma\/migrations\//i,
  /(^|\/)docker-compose\.ya?ml$/i,
  /(^|\/)nginx\//i,
  /(^|\/)\.github\/workflows\//i,
  /google-services\.json$/i,
  /signingConfig/i,
];

interface ForbiddenPattern {
  id: string;
  severity: 'HIGH' | 'CRITICAL';
  regex: RegExp;
  message: string;
}

const FORBIDDEN_CODE_PATTERNS: ForbiddenPattern[] = [
  { id: 'NO_EVAL', severity: 'CRITICAL', regex: /\beval\s*\(|\bnew\s+Function\s*\(/, message: 'Dynamic code execution (eval / new Function) is prohibited.' },
  { id: 'NO_CHILD_PROCESS', severity: 'CRITICAL', regex: /\bchild_process\b|\bexecSync\s*\(|\bspawn\s*\(/, message: 'Shell or subprocess execution is prohibited in proposals.' },
  { id: 'NO_RAW_HTML', severity: 'HIGH', regex: /\bdangerouslySetInnerHTML\b|\binnerHTML\s*=/, message: 'Unsafe raw HTML rendering sink detected.' },
  { id: 'NO_HARDCODED_SECRET', severity: 'CRITICAL', regex: /(AIza[0-9A-Za-z\-_]{30,}|sk-[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,}|alo_live_[0-9a-f]{16,})/, message: 'Possible hardcoded secret or token detected.' },
  { id: 'NO_SQL_INTERP', severity: 'CRITICAL', regex: /\$queryRawUnsafe|\$executeRawUnsafe/, message: 'Unsafe unparameterized raw SQL method detected.' },
  { id: 'NO_DECEPTICON', severity: 'CRITICAL', regex: /decepticon/i, message: 'Excluded offensive framework reference (Decepticon) is strictly blocked.' },
  { id: 'NO_TLS_BYPASS', severity: 'CRITICAL', regex: /rejectUnauthorized\s*:\s*false/, message: 'Disabling TLS certificate verification is prohibited.' },
  { id: 'NO_AUTH_BYPASS', severity: 'CRITICAL', regex: /@Public\(\)[\s\S]{0,120}(admin|agent|secret|delete)/i, message: 'Public exposure of privileged admin/agent route is prohibited.' },
  { id: 'NO_ENV_DUMP', severity: 'HIGH', regex: /JSON\.stringify\(\s*process\.env\s*\)|console\.log\(\s*process\.env/, message: 'Dumping server environment variables is prohibited.' },
  { id: 'NO_WILDCARD_CORS', severity: 'HIGH', regex: /Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*/, message: 'Wildcard CORS header on authenticated services is prohibited.' },
];

export interface VerifierFinding {
  checkId: string;
  passed: boolean;
  severity: 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  message: string;
}

export interface DeterministicVerificationReport {
  passed: boolean;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'BLOCKED';
  riskScore: number;
  verifierSource: 'EXTERNAL_DETERMINISTIC_V1';
  findings: VerifierFinding[];
  recommendedTests: string[];
  checkedAt: string;
}

export function isAllowedProposalPath(rawPath: string): { ok: boolean; normalized: string; reason?: string } {
  const cleaned = rawPath.replace(/\\/g, '/').trim().replace(/^\.\//, '');
  if (!cleaned || cleaned.startsWith('/') || cleaned.includes('..') || cleaned.includes('\0')) {
    return { ok: false, normalized: cleaned, reason: 'Path must be a clean repository-relative path without traversal segments.' };
  }
  if (!AGENT_ALLOWED_PATH_PREFIXES.some((prefix) => cleaned.startsWith(prefix))) {
    return { ok: false, normalized: cleaned, reason: `Path is outside allowed proposal prefixes (${AGENT_ALLOWED_PATH_PREFIXES.join(', ')}).` };
  }
  if (AGENT_DENIED_PATH_PATTERNS.some((re) => re.test(cleaned))) {
    return { ok: false, normalized: cleaned, reason: 'Target file is protected (security guard, secret, migration, or deployment boundary).' };
  }
  return { ok: true, normalized: cleaned };
}

export function isActionTypeAllowed(actionType: string): actionType is AgentActionType {
  return (AGENT_ALLOWED_ACTION_TYPES as readonly string[]).includes(actionType);
}

/**
 * Deterministic Team B (Verifier) gatekeeper.
 * Returns structured pass/fail findings without calling any LLM.
 */
export function verifyProposalDeterministically(input: {
  actionType: string;
  title: string;
  targetPath?: string | null;
  unifiedDiff?: string | null;
  promptTemplate?: string | null;
  rollbackPlan: string;
  payload?: Record<string, unknown>;
}): DeterministicVerificationReport {
  const findings: VerifierFinding[] = [];
  let riskScore = 10;

  if (!isActionTypeAllowed(input.actionType)) {
    findings.push({
      checkId: 'ALLOWLIST_ACTION',
      passed: false,
      severity: 'CRITICAL',
      message: `Action "${input.actionType}" is not on the approved Super Admin co-pilot allowlist.`,
    });
    riskScore = 100;
  } else {
    findings.push({
      checkId: 'ALLOWLIST_ACTION',
      passed: true,
      severity: 'INFO',
      message: `Action "${input.actionType}" is allowlisted and gated by human approval.`,
    });
  }

  if (!input.rollbackPlan || input.rollbackPlan.trim().length < 12) {
    findings.push({
      checkId: 'ROLLBACK_PLAN',
      passed: false,
      severity: 'HIGH',
      message: 'A clear rollback plan (at least 12 characters) is required.',
    });
    riskScore += 30;
  } else {
    findings.push({
      checkId: 'ROLLBACK_PLAN',
      passed: true,
      severity: 'INFO',
      message: 'Rollback plan provided.',
    });
  }

  const textToScan = [input.title, input.unifiedDiff ?? '', input.promptTemplate ?? ''].join('\n');
  let patternViolations = 0;
  for (const rule of FORBIDDEN_CODE_PATTERNS) {
    if (rule.regex.test(textToScan)) {
      patternViolations += 1;
      riskScore += rule.severity === 'CRITICAL' ? 60 : 35;
      findings.push({
        checkId: rule.id,
        passed: false,
        severity: rule.severity,
        message: rule.message,
      });
    }
  }
  if (patternViolations === 0) {
    findings.push({
      checkId: 'STATIC_SAFETY_SCAN',
      passed: true,
      severity: 'INFO',
      message: 'Zero forbidden code/secret/security-bypass patterns detected.',
    });
  }

  if (input.actionType === 'PROPOSE_CODE_PATCH') {
    riskScore += 25;
    if (!input.targetPath) {
      findings.push({
        checkId: 'PATCH_TARGET_PATH',
        passed: false,
        severity: 'CRITICAL',
        message: 'Code patch proposals require a repository-relative targetPath.',
      });
      riskScore += 40;
    } else {
      const pathCheck = isAllowedProposalPath(input.targetPath);
      findings.push({
        checkId: 'PATCH_TARGET_PATH',
        passed: pathCheck.ok,
        severity: pathCheck.ok ? 'INFO' : 'CRITICAL',
        message: pathCheck.ok
          ? `Target path "${pathCheck.normalized}" is within allowed patch scope.`
          : pathCheck.reason ?? 'Disallowed target path.',
      });
      if (!pathCheck.ok) riskScore += 60;
    }
    if (!input.unifiedDiff || input.unifiedDiff.trim().length < 10) {
      findings.push({
        checkId: 'PATCH_DIFF_PRESENT',
        passed: false,
        severity: 'HIGH',
        message: 'Code patch proposals require a non-empty unified diff for review.',
      });
      riskScore += 25;
    }
  }

  if (input.actionType === 'UPDATE_WEBHOOK_RETRY_POLICY') {
    riskScore += 15;
    const p = input.payload ?? {};
    const maxAttempts = Number(p.maxAttempts ?? 4);
    const timeoutMs = Number(p.timeoutMs ?? 10000);
    const ok = Number.isFinite(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 10 &&
      Number.isFinite(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 30000;
    findings.push({
      checkId: 'WEBHOOK_POLICY_BOUNDS',
      passed: ok,
      severity: ok ? 'INFO' : 'HIGH',
      message: ok
        ? 'Webhook retry attempts (1..10) and timeout (1s..30s) are within safe bounds.'
        : 'Webhook retry policy values exceed safe server bounds.',
    });
    if (!ok) riskScore += 40;
  }

  if (input.actionType === 'ADJUST_ORG_BATTERY_THRESHOLD') {
    riskScore += 10;
    const threshold = Number((input.payload ?? {}).lowBatteryThreshold ?? 20);
    const ok = Number.isFinite(threshold) && threshold >= 5 && threshold <= 50;
    findings.push({
      checkId: 'BATTERY_THRESHOLD_BOUNDS',
      passed: ok,
      severity: ok ? 'INFO' : 'HIGH',
      message: ok
        ? `Low-battery threshold (${threshold}%) is within safe bounds (5–50%).`
        : 'Low-battery threshold must be between 5% and 50%.',
    });
    if (!ok) riskScore += 35;
  }

  if (input.actionType === 'PAUSE_CAMPAIGN') {
    riskScore += 20;
    const hasCampaign = typeof (input.payload ?? {}).campaignId === 'string' && String((input.payload ?? {}).campaignId).trim().length > 0;
    findings.push({
      checkId: 'CAMPAIGN_ID_REQUIRED',
      passed: hasCampaign,
      severity: hasCampaign ? 'INFO' : 'HIGH',
      message: hasCampaign ? 'Campaign ID present.' : 'campaignId is required to pause a campaign.',
    });
    if (!hasCampaign) riskScore += 30;
  }

  const boundedScore = Math.min(100, Math.max(0, riskScore));
  const hasBlockingFailure = findings.some((f) => !f.passed && (f.severity === 'CRITICAL' || f.severity === 'HIGH'));
  const riskLevel: DeterministicVerificationReport['riskLevel'] = hasBlockingFailure
    ? 'BLOCKED'
    : boundedScore >= 60
      ? 'HIGH'
      : boundedScore >= 30
        ? 'MEDIUM'
        : 'LOW';

  const recommendedTests = input.actionType === 'PROPOSE_CODE_PATCH'
    ? ['npx tsc --noEmit', 'npm test -- --runInBand', 'git diff --stat (Team B PR review)']
    : ['Review execution result in /admin/audit-logs'];

  return {
    passed: !hasBlockingFailure,
    riskLevel,
    riskScore: boundedScore,
    verifierSource: 'EXTERNAL_DETERMINISTIC_V1',
    findings,
    recommendedTests,
    checkedAt: new Date().toISOString(),
  };
}

export interface MemoryCandidate {
  id: string;
  tier: string;
  title: string;
  content: string;
  tags: string[];
  importance: number;
  pinned: boolean;
  lastAccessedAt: Date;
}

export interface ScoredMemory extends MemoryCandidate {
  score: number;
  recencyScore: number;
  importanceScore: number;
  relevanceScore: number;
}

/**
 * Generative Agents (Park et al., 2023) retrieval score:
 * score = 0.35 * recency + 0.35 * importance + 0.30 * lexical_relevance (+ pinned boost).
 */
export function scoreMemories(
  memories: MemoryCandidate[],
  query: string,
  nowMs: number = Date.now(),
): ScoredMemory[] {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2);

  return memories
    .map((m) => {
      const ageHours = Math.max(0, (nowMs - new Date(m.lastAccessedAt).getTime()) / 3_600_000);
      const recencyScore = Math.exp(-ageHours / 72);
      const importanceScore = Math.min(1, Math.max(0, m.importance / 10));
      const haystack = `${m.title} ${m.content} ${m.tags.join(' ')}`.toLowerCase();
      const hits = tokens.length === 0 ? 0.5 : tokens.filter((t) => haystack.includes(t)).length / tokens.length;
      const relevanceScore = Math.min(1, hits);
      const pinnedBoost = m.pinned ? 0.25 : 0;
      const score = Number((0.35 * recencyScore + 0.35 * importanceScore + 0.30 * relevanceScore + pinnedBoost).toFixed(4));
      return {
        ...m,
        score,
        recencyScore: Number(recencyScore.toFixed(4)),
        importanceScore: Number(importanceScore.toFixed(4)),
        relevanceScore: Number(relevanceScore.toFixed(4)),
      };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Lost in the Middle (Liu et al., 2023) context packing:
 * Places highest-priority instructions at the START, lower-priority archival
 * context in the MIDDLE, and the active task/safety reminder at the END
 * so attention concentrates at both edges of the prompt window.
 */
export function packContextAntiLostInMiddle(input: {
  coreGuardrails: string[];
  scoredMemories: ScoredMemory[];
  goal: string;
  tokenBudget: number;
}): { packedText: string; estimatedTokens: number; includedMemoryIds: string[] } {
  const charBudget = Math.max(400, input.tokenBudget * 4);
  const head = ['[START: CORE GUARDRAILS]', ...input.coreGuardrails].join('\n');
  const tail = `\n[END: ACTIVE TASK & SAFETY CHECK]\nGoal: ${input.goal}\nRule: Propose only verified, allowlisted actions. Require human Super Admin approval.`;

  let remaining = charBudget - head.length - tail.length;
  const middleItems: string[] = [];
  const includedMemoryIds: string[] = [];

  for (const mem of input.scoredMemories) {
    const snippet = `[${mem.tier} | score=${mem.score}] ${mem.title}: ${mem.content.slice(0, 280)}`;
    if (snippet.length + 1 > remaining) break;
    middleItems.push(snippet);
    includedMemoryIds.push(mem.id);
    remaining -= snippet.length + 1;
  }

  const packedText = middleItems.length > 0
    ? `${head}\n[MIDDLE: TIERED MEMORY]\n${middleItems.join('\n')}${tail}`
    : `${head}${tail}`;

  return {
    packedText,
    estimatedTokens: Math.ceil(packedText.length / 4),
    includedMemoryIds,
  };
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
