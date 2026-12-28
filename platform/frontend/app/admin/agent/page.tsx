'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api';
import { ErrorBox, SuccessBox, formatTime, statusBadge } from '@/lib/ui';

type Tab = 'studio' | 'proposals' | 'skills' | 'memory' | 'protocols';

interface AgentOverview {
  config: {
    enabled: boolean;
    autonomyMode: 'READ_ONLY' | 'PROPOSE_ONLY';
    defaultStrategy: 'REACT' | 'REWOO' | 'LLM_COMPILER' | 'TREE_OF_THOUGHTS';
    maxIterations: number;
    maxDailyRuns: number;
    maxToolCallsPerRun: number;
    coreContextTokenBudget: number;
    allowExternalLlm: boolean;
    providerName: string;
    providerInfo: { configuredProvider: string; model: string; hasApiKey: boolean; localOllamaAllowed: boolean };
    hardDeniedActions: Array<{ code: string; reason: string }>;
    allowedPatchPrefixes: string[];
  };
  stats: {
    runsToday: number;
    maxDailyRuns: number;
    totalRuns: number;
    pendingProposals: number;
    approvedProposals: number;
    memoriesCount: number;
    skillsCount: number;
  };
  protocols: { a2aCount: number; mcpCount: number; hardDeniedCount: number };
}

export default function AdminAgentPage() {
  const [tab, setTab] = useState<Tab>('studio');
  const [overview, setOverview] = useState<AgentOverview | null>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [proposals, setProposals] = useState<any[]>([]);
  const [skills, setSkills] = useState<any[]>([]);
  const [memories, setMemories] = useState<any[]>([]);
  const [protocols, setProtocols] = useState<any | null>(null);

  const [goal, setGoal] = useState('');
  const [strategy, setStrategy] = useState<'REWOO' | 'REACT' | 'LLM_COMPILER' | 'TREE_OF_THOUGHTS'>('REWOO');
  const [organizationId, setOrganizationId] = useState('');
  const [memoryQuery, setMemoryQuery] = useState('');
  const [newMemory, setNewMemory] = useState({ title: '', content: '', tier: 'EPISODIC', importance: 6, pinned: false, tags: '' });
  const [newSkill, setNewSkill] = useState({ name: '', category: 'OPERATIONS', description: '', promptTemplate: '' });
  const [lastRunResult, setLastRunResult] = useState<any | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [ov, r, p, s, m, proto] = await Promise.all([
        apiGet<AgentOverview>('/v1/admin/agent/overview'),
        apiGet<any[]>('/v1/admin/agent/runs?take=15'),
        apiGet<any[]>('/v1/admin/agent/proposals?take=30'),
        apiGet<any[]>('/v1/admin/agent/skills'),
        apiGet<any[]>('/v1/admin/agent/memories'),
        apiGet<any>('/v1/admin/agent/protocols'),
      ]);
      setOverview(ov);
      setStrategy(ov.config.defaultStrategy);
      setRuns(r);
      setProposals(p);
      setSkills(s);
      setMemories(m);
      setProtocols(proto);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Agent Control Plane');
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function patchConfig(patch: Record<string, unknown>, msg: string) {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiPatch('/v1/admin/agent/config', patch);
      setSuccess(msg);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update agent configuration');
    } finally {
      setBusy(false);
    }
  }

  async function submitGoal(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiPost('/v1/admin/agent/runs', {
        goal,
        strategy,
        organizationId: organizationId.trim() || undefined,
      });
      setLastRunResult(res);
      setGoal('');
      setSuccess(res.run?.summary ?? 'Agent run completed.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Agent run failed');
    } finally {
      setBusy(false);
    }
  }

  async function actProposal(id: string, action: 'approve' | 'reject' | 'execute') {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiPost(`/v1/admin/agent/proposals/${encodeURIComponent(id)}/${action}`, {});
      setSuccess(`Proposal ${action}d.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} proposal`);
    } finally {
      setBusy(false);
    }
  }

  async function submitMemory(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiPost('/v1/admin/agent/memories', {
        ...newMemory,
        importance: Number(newMemory.importance),
        tags: newMemory.tags.split(',').map((t) => t.trim()).filter(Boolean),
      });
      setNewMemory({ title: '', content: '', tier: 'EPISODIC', importance: 6, pinned: false, tags: '' });
      setSuccess('Memory entry saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save memory');
    } finally {
      setBusy(false);
    }
  }

  async function searchMemories() {
    try {
      const qs = memoryQuery.trim() ? `?q=${encodeURIComponent(memoryQuery.trim())}` : '';
      setMemories(await apiGet<any[]>(`/v1/admin/agent/memories${qs}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Memory search failed');
    }
  }

  async function submitSkill(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiPost('/v1/admin/agent/skills', newSkill);
      setNewSkill({ name: '', category: 'OPERATIONS', description: '', promptTemplate: '' });
      setSuccess('Skill template verified by static scanner and saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create skill');
    } finally {
      setBusy(false);
    }
  }

  async function approveSkill(id: string) {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiPost(`/v1/admin/agent/skills/${encodeURIComponent(id)}/approve`, {});
      setSuccess('Skill approved for reuse.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve skill');
    } finally {
      setBusy(false);
    }
  }

  const cfg = overview?.config;

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>Autonomous Agent Control Plane</h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Free-first, human-gated Super Admin co-pilot · proposal-only code evolution (no live disk overwrites).
          </p>
        </div>
        {cfg && (
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <span className={`badge ${cfg.enabled ? 'ok' : 'bad'}`}>
              {cfg.enabled ? 'AGENT ENABLED' : 'KILL SWITCH OFF'}
            </span>
            <span className="badge">{cfg.providerInfo.configuredProvider}</span>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void patchConfig(
                  { enabled: !cfg.enabled },
                  !cfg.enabled ? 'Agent enabled (human-gated PROPOSE_ONLY).' : 'Agent kill switch turned OFF.',
                )
              }
            >
              {cfg.enabled ? 'Turn OFF kill switch' : 'Enable agent'}
            </button>
          </div>
        )}
      </div>

      <ErrorBox error={error} />
      <SuccessBox message={success} />

      {overview && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <div><strong>Runs today:</strong> {overview.stats.runsToday} / {overview.stats.maxDailyRuns}</div>
            <div><strong>Pending approvals:</strong> {overview.stats.pendingProposals}</div>
            <div><strong>Approved:</strong> {overview.stats.approvedProposals}</div>
            <div><strong>Memories:</strong> {overview.stats.memoriesCount}</div>
            <div><strong>Skills:</strong> {overview.stats.skillsCount}</div>
            <div><strong>Hard-denied rules:</strong> {overview.protocols.hardDeniedCount}</div>
            <div><strong>Model:</strong> {overview.config.providerInfo.model}</div>
          </div>
          <div className="row" style={{ gap: 12, marginTop: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ minWidth: 160 }}>
              <label htmlFor="ag-mode">Autonomy mode</label>
              <select
                id="ag-mode"
                value={overview.config.autonomyMode}
                onChange={(e) => void patchConfig({ autonomyMode: e.target.value }, 'Updated autonomy mode.')}
              >
                <option value="PROPOSE_ONLY">PROPOSE_ONLY (approval required)</option>
                <option value="READ_ONLY">READ_ONLY (inspect only)</option>
              </select>
            </div>
            <div style={{ minWidth: 140 }}>
              <label htmlFor="ag-iter">Max Reflexion iters</label>
              <input
                id="ag-iter"
                type="number"
                min={1}
                max={5}
                value={overview.config.maxIterations}
                onChange={(e) => void patchConfig({ maxIterations: Number(e.target.value) }, 'Updated max iterations.')}
              />
            </div>
            <div style={{ minWidth: 140 }}>
              <label htmlFor="ag-budget">Daily run cap</label>
              <input
                id="ag-budget"
                type="number"
                min={1}
                max={200}
                value={overview.config.maxDailyRuns}
                onChange={(e) => void patchConfig({ maxDailyRuns: Number(e.target.value) }, 'Updated daily run cap.')}
              />
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
              <input
                type="checkbox"
                checked={overview.config.allowExternalLlm}
                onChange={(e) => void patchConfig({ allowExternalLlm: e.target.checked }, 'Updated external LLM permission.')}
              />
              Allow free external HTTPS LLM
            </label>
          </div>
        </div>
      )}

      <div className="row" style={{ gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {([
          ['studio', 'Planner studio'],
          ['proposals', `Approvals & patches (${proposals.length})`],
          ['skills', `Voyager skills (${skills.length})`],
          ['memory', `MemGPT & Reflexion (${memories.length})`],
          ['protocols', 'A2A, MCP & guardrails'],
        ] as Array<[Tab, string]>).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="btn"
            style={tab === key ? undefined : { opacity: 0.72 }}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'studio' && (
        <>
          <form className="card" onSubmit={submitGoal}>
            <h3>Team A (Builder) → Team B (Deterministic Verifier)</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              Select a reasoning strategy. Pure LLM self-correction is never trusted alone — every proposal passes external deterministic checks.
            </p>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 220 }}>
                <label htmlFor="ag-strategy">Planner strategy</label>
                <select id="ag-strategy" value={strategy} onChange={(e) => setStrategy(e.target.value as any)}>
                  <option value="REWOO">ReWOO (decoupled low-token DAG)</option>
                  <option value="LLM_COMPILER">LLMCompiler (parallel DAG waves)</option>
                  <option value="TREE_OF_THOUGHTS">Tree of Thoughts (multi-branch scoring)</option>
                  <option value="REACT">ReAct (thought → action → observation)</option>
                </select>
              </div>
              <div style={{ minWidth: 220, flex: 1 }}>
                <label htmlFor="ag-org">Target Organization ID (optional)</label>
                <input
                  id="ag-org"
                  value={organizationId}
                  onChange={(e) => setOrganizationId(e.target.value)}
                  placeholder="Required only for org-scoped actions"
                />
              </div>
            </div>
            <label htmlFor="ag-goal">Goal</label>
            <textarea
              id="ag-goal"
              required
              rows={3}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="e.g. Tune webhook retry backoff, generate security report, or draft a documentation evolution patch"
            />
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" type="submit" disabled={busy || !cfg?.enabled}>
                {cfg?.enabled ? 'Run Team A + Team B' : 'Enable kill switch first'}
              </button>
            </div>
          </form>

          {lastRunResult?.run && (
            <div className="card">
              <h3>Latest run trace ({lastRunResult.run.strategy})</h3>
              <p><strong>Summary:</strong> {lastRunResult.run.summary}</p>
              <p className="muted">
                Provider: {lastRunResult.providerUsed} · Iterations: {lastRunResult.run.iterationsUsed} · Est. context tokens: {lastRunResult.contextTokens}
              </p>
              <pre style={{ overflowX: 'auto', fontSize: 12 }}>
                {JSON.stringify(
                  { teamAPlan: lastRunResult.run.teamAPlan, teamBVerification: lastRunResult.run.teamBVerification },
                  null,
                  2,
                )}
              </pre>
            </div>
          )}

          <div className="card">
            <h3>Recent runs</h3>
            <table className="table">
              <thead>
                <tr><th>When</th><th>Strategy</th><th>Provider</th><th>Status</th><th>Summary</th></tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>{formatTime(r.createdAt)}</td>
                    <td>{r.strategy}</td>
                    <td>{r.providerUsed}</td>
                    <td>{statusBadge(r.status)}</td>
                    <td>{r.summary}</td>
                  </tr>
                ))}
                {runs.length === 0 && <tr><td colSpan={5} className="muted">No runs yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'proposals' && (
        <div className="card">
          <h3>Approval queue & proposal-only code patches</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Code patches never overwrite live server files. Approving and executing a patch outputs a reviewable git workflow for GitHub <code>main</code>.
          </p>
          {proposals.map((p) => (
            <div key={p.id} className="card" style={{ marginBottom: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong>{p.title}</strong>{' '}
                  <span className="badge">{p.actionType}</span>{' '}
                  <span className={`badge ${p.riskLevel === 'BLOCKED' ? 'bad' : p.riskLevel === 'LOW' ? 'ok' : 'warn'}`}>
                    {p.riskLevel} ({p.riskScore})
                  </span>
                </div>
                <div>{statusBadge(p.status)}</div>
              </div>
              <p className="muted" style={{ margin: '6px 0' }}>{p.rationale}</p>
              {p.targetPath && <p style={{ margin: '4px 0' }}><strong>Target path:</strong> <code>{p.targetPath}</code></p>}
              <p style={{ margin: '4px 0' }}><strong>Rollback plan:</strong> {p.rollbackPlan}</p>
              {p.unifiedDiff && (
                <pre style={{ overflowX: 'auto', fontSize: 12, padding: 10 }}>{p.unifiedDiff}</pre>
              )}
              {p.executionResult && (
                <pre style={{ overflowX: 'auto', fontSize: 12, padding: 10 }}>
                  {JSON.stringify(p.executionResult, null, 2)}
                </pre>
              )}
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                {p.status === 'AWAITING_APPROVAL' && p.verifierPassed && (
                  <button className="btn" disabled={busy} onClick={() => void actProposal(p.id, 'approve')}>Approve</button>
                )}
                {p.status === 'APPROVED' && (
                  <button className="btn" disabled={busy || !cfg?.enabled} onClick={() => void actProposal(p.id, 'execute')}>
                    {p.actionType === 'PROPOSE_CODE_PATCH' ? 'Export patch bundle' : 'Execute allowlisted action'}
                  </button>
                )}
                {['AWAITING_APPROVAL', 'APPROVED'].includes(p.status) && (
                  <button className="btn" disabled={busy} onClick={() => void actProposal(p.id, 'reject')}>Reject</button>
                )}
              </div>
            </div>
          ))}
          {proposals.length === 0 && <p className="muted">No proposals queued.</p>}
        </div>
      )}

      {tab === 'skills' && (
        <>
          <form className="card" onSubmit={submitSkill}>
            <h3>Register Voyager declarative skill</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              Skills are verified prompt/workflow templates only — no arbitrary code is ever executed dynamically.
            </p>
            <div className="row" style={{ gap: 12 }}>
              <div style={{ flex: 1 }}>
                <label htmlFor="sk-name">Name</label>
                <input id="sk-name" required value={newSkill.name} onChange={(e) => setNewSkill({ ...newSkill, name: e.target.value })} placeholder="webhook_triage_v1" />
              </div>
              <div style={{ width: 180 }}>
                <label htmlFor="sk-cat">Category</label>
                <input id="sk-cat" value={newSkill.category} onChange={(e) => setNewSkill({ ...newSkill, category: e.target.value })} />
              </div>
            </div>
            <label htmlFor="sk-desc">Description</label>
            <input id="sk-desc" value={newSkill.description} onChange={(e) => setNewSkill({ ...newSkill, description: e.target.value })} />
            <label htmlFor="sk-tpl">Template instructions</label>
            <textarea id="sk-tpl" required rows={3} value={newSkill.promptTemplate} onChange={(e) => setNewSkill({ ...newSkill, promptTemplate: e.target.value })} />
            <button className="btn" type="submit" disabled={busy} style={{ marginTop: 10 }}>Verify & save skill</button>
          </form>

          <div className="card">
            <h3>Skill library</h3>
            <table className="table">
              <thead>
                <tr><th>Name</th><th>Category</th><th>Status</th><th>Description</th><th>Action</th></tr>
              </thead>
              <tbody>
                {skills.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.name}</strong> v{s.version}</td>
                    <td>{s.category}</td>
                    <td>{statusBadge(s.status)}</td>
                    <td>{s.description}</td>
                    <td>
                      {s.status !== 'APPROVED' && (
                        <button className="btn" disabled={busy} onClick={() => void approveSkill(s.id)}>Approve</button>
                      )}
                    </td>
                  </tr>
                ))}
                {skills.length === 0 && <tr><td colSpan={5} className="muted">No skills registered yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'memory' && (
        <>
          <form className="card" onSubmit={submitMemory}>
            <h3>Add MemGPT / Reflexion memory</h3>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <label htmlFor="mem-title">Title</label>
                <input id="mem-title" required value={newMemory.title} onChange={(e) => setNewMemory({ ...newMemory, title: e.target.value })} />
              </div>
              <div style={{ width: 150 }}>
                <label htmlFor="mem-tier">Tier</label>
                <select id="mem-tier" value={newMemory.tier} onChange={(e) => setNewMemory({ ...newMemory, tier: e.target.value })}>
                  <option value="CORE">CORE</option>
                  <option value="EPISODIC">EPISODIC</option>
                  <option value="ARCHIVAL">ARCHIVAL</option>
                  <option value="REFLEXION">REFLEXION</option>
                </select>
              </div>
              <div style={{ width: 120 }}>
                <label htmlFor="mem-imp">Importance (1–10)</label>
                <input id="mem-imp" type="number" min={1} max={10} value={newMemory.importance} onChange={(e) => setNewMemory({ ...newMemory, importance: Number(e.target.value) })} />
              </div>
            </div>
            <label htmlFor="mem-content">Content</label>
            <textarea id="mem-content" required rows={2} value={newMemory.content} onChange={(e) => setNewMemory({ ...newMemory, content: e.target.value })} />
            <div className="row" style={{ gap: 12, alignItems: 'center', marginTop: 8 }}>
              <input style={{ flex: 1 }} placeholder="comma-separated tags" value={newMemory.tags} onChange={(e) => setNewMemory({ ...newMemory, tags: e.target.value })} />
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={newMemory.pinned} onChange={(e) => setNewMemory({ ...newMemory, pinned: e.target.checked })} />
                Pin (Lost-in-the-Middle priority)
              </label>
              <button className="btn" type="submit" disabled={busy}>Save memory</button>
            </div>
          </form>

          <div className="card">
            <div className="row" style={{ gap: 8, marginBottom: 12 }}>
              <input
                style={{ flex: 1 }}
                placeholder="Test Generative Agents weighted recall (recency + importance + relevance)…"
                value={memoryQuery}
                onChange={(e) => setMemoryQuery(e.target.value)}
              />
              <button className="btn" type="button" onClick={() => void searchMemories()}>Score & retrieve</button>
            </div>
            <table className="table">
              <thead>
                <tr><th>Tier</th><th>Title</th><th>Imp</th><th>Score</th><th>Action</th></tr>
              </thead>
              <tbody>
                {memories.map((m) => (
                  <tr key={m.id}>
                    <td><span className="badge">{m.tier}{m.pinned ? ' ★' : ''}</span></td>
                    <td><strong>{m.title}</strong><div className="muted">{m.content}</div></td>
                    <td>{m.importance}</td>
                    <td>{m.score !== null && m.score !== undefined ? m.score : '—'}</td>
                    <td>
                      <button
                        className="btn"
                        type="button"
                        onClick={async () => {
                          await apiDelete(`/v1/admin/agent/memories/${encodeURIComponent(m.id)}`);
                          await loadAll();
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
                {memories.length === 0 && <tr><td colSpan={5} className="muted">No memories stored yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'protocols' && protocols && (
        <>
          <div className="card">
            <h3>Isolated A2A Agent Cards</h3>
            {(protocols.a2aAgentCards ?? []).map((card: any) => (
              <div key={card.id} className="card" style={{ marginBottom: 10 }}>
                <strong>{card.name}</strong> <span className="badge">{card.teamRole}</span> <span className="badge">{card.protocolVersion}</span>
                <p className="muted" style={{ margin: '6px 0' }}>Tools: {card.permittedMcpTools.join(', ')}</p>
                <p className="muted" style={{ margin: 0 }}>Boundaries: {card.hardBoundaries.join(' · ')}</p>
              </div>
            ))}
          </div>

          <div className="card">
            <h3>Scoped MCP Tool Registry</h3>
            <table className="table">
              <thead><tr><th>Tool ID</th><th>Namespace</th><th>Access</th><th>Teams</th></tr></thead>
              <tbody>
                {(protocols.mcpTools ?? []).map((t: any) => (
                  <tr key={t.id}>
                    <td><code>{t.id}</code></td>
                    <td>{t.namespace}</td>
                    <td><span className="badge">{t.access}</span></td>
                    <td>{t.allowedTeams.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card">
            <h3>Hard-denied Super Admin guardrails (permanent)</h3>
            <ul>
              {(protocols.hardDeniedActions ?? []).map((d: any) => (
                <li key={d.code}><strong>{d.code}</strong>: {d.reason}</li>
              ))}
            </ul>
            <p className="muted">Allowed patch prefixes: {(protocols.allowedPatchPrefixes ?? []).join(', ')}</p>
          </div>
        </>
      )}
    </>
  );
}
