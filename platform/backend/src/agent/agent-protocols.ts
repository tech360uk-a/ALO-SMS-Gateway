/**
 * Isolated A2A (Agent-to-Agent) Agent Cards & MCP Tool Registry.
 * Enforces strict permission separation between Team A (Builder / Proposer),
 * Team B (Verifier / Gatekeeper), and the human-gated Super Admin Co-Pilot.
 *
 * No MCP tool receives raw database credentials, ENCRYPTION_KEY, JWT_SECRET,
 * or unrestricted shell access.
 */

export interface McpToolDescriptor {
  id: string;
  namespace: 'observability' | 'delivery' | 'governance' | 'evolution';
  access: 'READ_ONLY' | 'PROPOSAL_ONLY' | 'APPROVAL_GATED_WRITE';
  description: string;
  allowedTeams: string[];
}

export interface A2AAgentCard {
  id: string;
  name: string;
  protocolVersion: string;
  teamRole: 'TEAM_A_BUILDER' | 'TEAM_B_VERIFIER' | 'HUMAN_GATED_EXECUTOR';
  capabilities: string[];
  permittedMcpTools: string[];
  hardBoundaries: string[];
}

export const ISOLATED_MCP_TOOLS: readonly McpToolDescriptor[] = [
  {
    id: 'alo.health.inspect',
    namespace: 'observability',
    access: 'READ_ONLY',
    description: 'Reads platform org/device/message/webhook summary metrics without PII or secrets.',
    allowedTeams: ['team-a-builder', 'team-b-verifier', 'super-admin-copilot'],
  },
  {
    id: 'alo.security.report',
    namespace: 'observability',
    access: 'READ_ONLY',
    description: 'Produces a posture summary from active policies, audit log counts, and failed attempts.',
    allowedTeams: ['team-b-verifier', 'super-admin-copilot'],
  },
  {
    id: 'alo.whatsapp.templates.sync',
    namespace: 'delivery',
    access: 'APPROVAL_GATED_WRITE',
    description: 'Triggers a read-only status sync against Meta Cloud API after Super Admin approval.',
    allowedTeams: ['super-admin-copilot'],
  },
  {
    id: 'alo.webhooks.policy.propose',
    namespace: 'governance',
    access: 'APPROVAL_GATED_WRITE',
    description: 'Adjusts bounded webhook retry/backoff policy (1..10 retries, 1s..30s timeout) after approval.',
    allowedTeams: ['team-a-builder', 'super-admin-copilot'],
  },
  {
    id: 'alo.devices.battery.threshold',
    namespace: 'governance',
    access: 'APPROVAL_GATED_WRITE',
    description: 'Updates organization low-battery alert threshold (5..50%) after approval.',
    allowedTeams: ['team-a-builder', 'super-admin-copilot'],
  },
  {
    id: 'alo.campaigns.pause',
    namespace: 'delivery',
    access: 'APPROVAL_GATED_WRITE',
    description: 'Pauses a running campaign when error rates spike, strictly after approval.',
    allowedTeams: ['super-admin-copilot'],
  },
  {
    id: 'alo.code.patch.propose',
    namespace: 'evolution',
    access: 'PROPOSAL_ONLY',
    description: 'Stores a reviewed unified diff (.patch) for GitHub main PR; never writes live disk files.',
    allowedTeams: ['team-a-builder'],
  },
  {
    id: 'alo.skill.template.register',
    namespace: 'evolution',
    access: 'PROPOSAL_ONLY',
    description: 'Adds a declarative Voyager skill template in DRAFT status for verification and sign-off.',
    allowedTeams: ['team-a-builder'],
  },
];

export const A2A_AGENT_CARDS: readonly A2AAgentCard[] = [
  {
    id: 'team-a-builder',
    name: 'ALO Team A — Builder & Proposer',
    protocolVersion: 'a2a-0.2-isolated',
    teamRole: 'TEAM_A_BUILDER',
    capabilities: ['ReAct', 'ReWOO', 'LLMCompiler-DAG', 'TreeOfThoughts', 'CodePatchProposal', 'VoyagerSkillDraft'],
    permittedMcpTools: ['alo.health.inspect', 'alo.webhooks.policy.propose', 'alo.devices.battery.threshold', 'alo.code.patch.propose', 'alo.skill.template.register'],
    hardBoundaries: ['Cannot approve own proposals', 'Cannot execute writes', 'Cannot read secrets', 'Cannot touch auth/migrations/env'],
  },
  {
    id: 'team-b-verifier',
    name: 'ALO Team B — Independent Verifier',
    protocolVersion: 'a2a-0.2-isolated',
    teamRole: 'TEAM_B_VERIFIER',
    capabilities: ['StaticSafetyScan', 'PathAllowlistGuard', 'BoundsValidation', 'ReflexionLessonCapture'],
    permittedMcpTools: ['alo.health.inspect', 'alo.security.report'],
    hardBoundaries: ['Zero LLM self-trust (Huang et al., 2023)', 'Deterministic pass/fail gate', 'Blocks forbidden patterns & Decepticon'],
  },
  {
    id: 'super-admin-copilot',
    name: 'ALO Super Admin Co-Pilot (Human-Gated)',
    protocolVersion: 'a2a-0.2-isolated',
    teamRole: 'HUMAN_GATED_EXECUTOR',
    capabilities: ['AllowlistedAdminExecution', 'AuditLogging', 'RollbackTracking', 'PatchExport'],
    permittedMcpTools: [
      'alo.health.inspect',
      'alo.security.report',
      'alo.whatsapp.templates.sync',
      'alo.webhooks.policy.propose',
      'alo.devices.battery.threshold',
      'alo.campaigns.pause',
    ],
    hardBoundaries: ['Human SUPER_ADMIN click required', 'Respects global kill switch', 'No role elevation or destructive deletes'],
  },
];
