'use client';

import { useEffect, useMemo, useState } from 'react';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api';
import { ErrorBox, SuccessBox, formatTime } from '@/lib/ui';

const EVENTS = [
  'message.accepted', 'message.assigned', 'message.sending', 'message.sent',
  'message.delivered', 'message.unknown', 'message.failed', 'message.received',
  'device.online', 'device.offline', 'device.battery_low', 'campaign.completed', 'otp.verified',
];

interface WebhookRetrySettings {
  maxAttempts: number;
  baseBackoffMs: number;
  backoffMultiplier: number;
  maxBackoffMs: number;
  timeoutMs: number;
  schedulePreviewMs?: number[];
  updatedAt?: string | null;
  isDefault?: boolean;
}

const DEFAULT_SETTINGS: WebhookRetrySettings = {
  maxAttempts: 3,
  baseBackoffMs: 2000,
  backoffMultiplier: 2,
  maxBackoffMs: 60000,
  timeoutMs: 10000,
  isDefault: true,
  updatedAt: null,
};

function computeBackoffDelayMs(attempt: number, policy: WebhookRetrySettings): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = Math.round(policy.baseBackoffMs * Math.pow(policy.backoffMultiplier, safeAttempt - 1));
  if (!Number.isFinite(raw)) return policy.maxBackoffMs;
  return Math.min(policy.maxBackoffMs, Math.max(policy.baseBackoffMs, raw));
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) {
    const secs = ms / 1000;
    return Number.isInteger(secs) ? `${secs}s` : `${secs.toFixed(1)}s`;
  }
  const mins = Math.floor(ms / 60_000);
  const remSec = Math.round((ms % 60_000) / 1000);
  return remSec === 0 ? `${mins}m` : `${mins}m ${remSec}s`;
}

export default function WebhooksPage() {
  const [hooks, setHooks] = useState<any[]>([]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['message.sent', 'message.delivered', 'message.failed']);
  const [error, setError] = useState<string | null>(null);
  const [secretOnce, setSecretOnce] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Record<string, any[]>>({});

  const [policyForm, setPolicyForm] = useState<WebhookRetrySettings>(DEFAULT_SETTINGS);
  const [policyMeta, setPolicyMeta] = useState<{ isDefault: boolean; updatedAt: string | null }>({
    isDefault: true,
    updatedAt: null,
  });
  const [policyLoading, setPolicyLoading] = useState(true);
  const [policySaving, setPolicySaving] = useState(false);
  const [policyReadOnly, setPolicyReadOnly] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);

  async function load() {
    try {
      setHooks(await apiGet<any[]>('/v1/webhooks'));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load webhooks');
    }
  }

  async function loadSettings() {
    setPolicyLoading(true);
    try {
      const res = await apiGet<WebhookRetrySettings>('/v1/webhooks/settings');
      setPolicyForm({
        maxAttempts: res.maxAttempts,
        baseBackoffMs: res.baseBackoffMs,
        backoffMultiplier: res.backoffMultiplier,
        maxBackoffMs: res.maxBackoffMs,
        timeoutMs: res.timeoutMs,
      });
      setPolicyMeta({
        isDefault: Boolean(res.isDefault),
        updatedAt: res.updatedAt ?? null,
      });
      setPolicyError(null);
      setPolicyReadOnly(false);
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : 'Failed to load retry settings');
    } finally {
      setPolicyLoading(false);
    }
  }

  useEffect(() => {
    void load();
    void loadSettings();
  }, []);

  const preview = useMemo(() => {
    const valid =
      Number.isInteger(policyForm.maxAttempts) &&
      policyForm.maxAttempts >= 1 &&
      policyForm.maxAttempts <= 10 &&
      Number.isInteger(policyForm.baseBackoffMs) &&
      policyForm.baseBackoffMs >= 500 &&
      policyForm.baseBackoffMs <= 60_000 &&
      Number.isFinite(policyForm.backoffMultiplier) &&
      policyForm.backoffMultiplier >= 1 &&
      policyForm.backoffMultiplier <= 5 &&
      Number.isInteger(policyForm.maxBackoffMs) &&
      policyForm.maxBackoffMs >= policyForm.baseBackoffMs &&
      policyForm.maxBackoffMs <= 300_000 &&
      Number.isInteger(policyForm.timeoutMs) &&
      policyForm.timeoutMs >= 1_000 &&
      policyForm.timeoutMs <= 30_000;

    if (!valid) return null;

    const retryDelays: number[] = [];
    for (let attempt = 1; attempt < policyForm.maxAttempts; attempt++) {
      retryDelays.push(computeBackoffDelayMs(attempt, policyForm));
    }
    const totalBackoffMs = retryDelays.reduce((sum, d) => sum + d, 0);
    const worstCaseTotalMs = totalBackoffMs + policyForm.maxAttempts * policyForm.timeoutMs;
    return { retryDelays, totalBackoffMs, worstCaseTotalMs };
  }, [policyForm]);

  function updatePolicyField<K extends keyof WebhookRetrySettings>(key: K, raw: string) {
    setPolicyNotice(null);
    const parsed = key === 'backoffMultiplier' ? Number.parseFloat(raw) : Number.parseInt(raw, 10);
    setPolicyForm((prev) => ({ ...prev, [key]: Number.isFinite(parsed) ? parsed : 0 }));
  }

  async function saveSettings(ev: React.FormEvent) {
    ev.preventDefault();
    setPolicyError(null);
    setPolicyNotice(null);

    if (!preview) {
      setPolicyError(
        'Check bounds: attempts 1–10, initial backoff 500–60000 ms, multiplier 1.0–5.0, max backoff >= initial (max 300000 ms), timeout 1000–30000 ms.',
      );
      return;
    }

    setPolicySaving(true);
    try {
      const saved = await apiPatch<WebhookRetrySettings>('/v1/webhooks/settings', {
        maxAttempts: policyForm.maxAttempts,
        baseBackoffMs: policyForm.baseBackoffMs,
        backoffMultiplier: policyForm.backoffMultiplier,
        maxBackoffMs: policyForm.maxBackoffMs,
        timeoutMs: policyForm.timeoutMs,
      });
      setPolicyForm({
        maxAttempts: saved.maxAttempts,
        baseBackoffMs: saved.baseBackoffMs,
        backoffMultiplier: saved.backoffMultiplier,
        maxBackoffMs: saved.maxBackoffMs,
        timeoutMs: saved.timeoutMs,
      });
      setPolicyMeta({
        isDefault: Boolean(saved.isDefault),
        updatedAt: saved.updatedAt ?? null,
      });
      setPolicyNotice('Retry and timeout policy saved. New webhook attempts use these settings immediately.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setPolicyReadOnly(true);
        setPolicyError('Only organization Owners and Admins can update webhook retry settings.');
      } else {
        setPolicyError(err instanceof Error ? err.message : 'Failed to save retry settings');
      }
    } finally {
      setPolicySaving(false);
    }
  }

  function loadDefaults() {
    setPolicyError(null);
    setPolicyNotice('Default values loaded into the form. Click Save retry policy to apply them.');
    setPolicyForm({
      maxAttempts: DEFAULT_SETTINGS.maxAttempts,
      baseBackoffMs: DEFAULT_SETTINGS.baseBackoffMs,
      backoffMultiplier: DEFAULT_SETTINGS.backoffMultiplier,
      maxBackoffMs: DEFAULT_SETTINGS.maxBackoffMs,
      timeoutMs: DEFAULT_SETTINGS.timeoutMs,
    });
  }

  function toggleEvent(e: string) {
    setEvents((prev) => (prev.includes(e) ? prev.filter((x) => x !== e) : [...prev, e]));
  }

  async function create(ev: React.FormEvent) {
    ev.preventDefault();
    setError(null); setSecretOnce(null); setNotice(null);
    try {
      const res = await apiPost<any>('/v1/webhooks', { name, url, events });
      setSecretOnce(res.secret);
      setName(''); setUrl('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Create failed');
    }
  }

  async function toggleActive(h: any) {
    setError(null);
    try {
      await apiPatch(`/v1/webhooks/${h.id}`, { isActive: !h.isActive });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await apiDelete(`/v1/webhooks/${id}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function viewDeliveries(id: string) {
    try {
      const rows = await apiGet<any[]>(`/v1/webhooks/${id}/deliveries`);
      setDeliveries((prev) => ({ ...prev, [id]: rows }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load deliveries');
    }
  }

  return (
    <>
      <h2>Webhooks</h2>
      <p className="muted">
        HTTPS endpoints notified on message events. Each delivery is HMAC-SHA256 signed
        (<span className="mono">x-alo-signature: sha256=…</span>) with the secret shown once at creation.
        Transport failures and 5xx responses retry with your organization&apos;s configurable exponential backoff
        and timeout policy below; every attempt is recorded.
      </p>
      <ErrorBox error={error} />
      {secretOnce && (
        <div className="success">
          <strong>Signing secret (shown once):</strong>
          <div className="mono" style={{ marginTop: 6 }}>{secretOnce}</div>
        </div>
      )}
      <SuccessBox message={notice} />

      <form className="card" onSubmit={saveSettings}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <div>
            <h3 style={{ margin: 0 }}>Delivery retry &amp; timeout settings (Admin)</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Controls how the worker retries transport errors and 5xx responses across all webhooks in this organization.
              {policyMeta.isDefault ? ' Currently using platform defaults.' : ` Last updated: ${formatTime(policyMeta.updatedAt)}.`}
            </p>
          </div>
          <span className={`badge ${policyMeta.isDefault ? '' : 'ok'}`}>
            {policyMeta.isDefault ? 'Default policy' : 'Custom policy'}
          </span>
        </div>

        <ErrorBox error={policyError} />
        <SuccessBox message={policyNotice} />

        {policyReadOnly && (
          <p className="muted" style={{ marginTop: 8 }}>
            Read-only access: ask an organization Owner or Admin to modify retry intervals or timeout thresholds.
          </p>
        )}

        <div className="grid" style={{ marginTop: 8 }}>
          <div>
            <label htmlFor="wh-max-attempts">Max delivery attempts (1–10)</label>
            <input
              id="wh-max-attempts"
              type="number"
              min={1}
              max={10}
              step={1}
              disabled={policyLoading || policySaving || policyReadOnly}
              value={policyForm.maxAttempts}
              onChange={(e) => updatePolicyField('maxAttempts', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="wh-base-backoff">Initial backoff delay (ms, 500–60000)</label>
            <input
              id="wh-base-backoff"
              type="number"
              min={500}
              max={60000}
              step={100}
              disabled={policyLoading || policySaving || policyReadOnly}
              value={policyForm.baseBackoffMs}
              onChange={(e) => updatePolicyField('baseBackoffMs', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="wh-multiplier">Backoff multiplier (1.0–5.0)</label>
            <input
              id="wh-multiplier"
              type="number"
              min={1}
              max={5}
              step={0.1}
              disabled={policyLoading || policySaving || policyReadOnly}
              value={policyForm.backoffMultiplier}
              onChange={(e) => updatePolicyField('backoffMultiplier', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="wh-max-backoff">Max backoff cap (ms, ≤ 300000)</label>
            <input
              id="wh-max-backoff"
              type="number"
              min={500}
              max={300000}
              step={500}
              disabled={policyLoading || policySaving || policyReadOnly}
              value={policyForm.maxBackoffMs}
              onChange={(e) => updatePolicyField('maxBackoffMs', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="wh-timeout">Request timeout (ms, 1000–30000)</label>
            <input
              id="wh-timeout"
              type="number"
              min={1000}
              max={30000}
              step={500}
              disabled={policyLoading || policySaving || policyReadOnly}
              value={policyForm.timeoutMs}
              onChange={(e) => updatePolicyField('timeoutMs', e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            marginTop: 14,
            padding: '10px 12px',
            borderRadius: 'var(--alo-radius-md)',
            background: 'var(--alo-surface-elevated)',
            border: '1px solid var(--alo-border)',
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
            Computed exponential backoff schedule
          </div>
          {preview ? (
            <>
              <div className="mono" style={{ fontSize: 13 }}>
                Attempt 1 (immediate)
                {preview.retryDelays.map((delay, idx) => ` → Retry ${idx + 2} (+${formatDurationMs(delay)})`).join('')}
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                {preview.retryDelays.length === 0
                  ? 'Retries disabled (single attempt only).'
                  : `Total backoff wait: ${formatDurationMs(preview.totalBackoffMs)}`}
                {' · '}Timeout per request: {formatDurationMs(policyForm.timeoutMs)}
                {' · '}Worst-case wall time: {formatDurationMs(preview.worstCaseTotalMs)}
              </div>
            </>
          ) : (
            <div className="muted">Enter valid values within the documented bounds to preview the schedule.</div>
          )}
        </div>

        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button type="submit" disabled={policyLoading || policySaving || policyReadOnly}>
            {policySaving ? 'Saving…' : 'Save retry policy'}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={policyLoading || policySaving || policyReadOnly}
            onClick={loadDefaults}
          >
            Load defaults
          </button>
        </div>
      </form>

      <form className="card" onSubmit={create}>
        <h3 style={{ marginTop: 0 }}>Create webhook endpoint</h3>
        <label htmlFor="wname">Name</label>
        <input id="wname" required value={name} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="wurl">Endpoint URL (HTTPS only)</label>
        <input id="wurl" required type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-server.example/hooks/alo" />
        <label>Events</label>
        <div className="row">
          {EVENTS.map((ev) => (
            <label key={ev} style={{ display: 'flex', gap: 6, alignItems: 'center', margin: 0, color: 'var(--text)' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={events.includes(ev)} onChange={() => toggleEvent(ev)} />
              <span className="mono">{ev}</span>
            </label>
          ))}
        </div>
        <div style={{ marginTop: 12 }}><button type="submit">Create webhook</button></div>
      </form>

      <div className="card">
        {hooks.length === 0 ? <p className="muted">No webhooks yet.</p> : (
          <table>
            <thead><tr><th>Name</th><th>URL</th><th>Events</th><th>Active</th><th>Deliveries</th><th>Actions</th></tr></thead>
            <tbody>
              {hooks.map((h) => (
                <tr key={h.id}>
                  <td>{h.name}</td>
                  <td className="mono">{h.url}</td>
                  <td className="mono">{(h.events ?? []).join(', ')}</td>
                  <td>{h.isActive ? 'Yes' : 'No'}</td>
                  <td>
                    {h._count?.deliveries ?? 0}
                    <div style={{ marginTop: 6 }}>
                      <button className="secondary" onClick={() => void viewDeliveries(h.id)}>View attempts</button>
                    </div>
                    {(deliveries[h.id] ?? []).slice(0, 5).map((d: any) => (
                      <div key={d.id} className="muted">
                        #{d.attempt} {d.eventType} → {d.httpStatus ?? 'transport error'} · {formatTime(d.attemptedAt)}
                      </div>
                    ))}
                  </td>
                  <td>
                    <span className="row">
                      <button className="secondary" onClick={() => void toggleActive(h)}>{h.isActive ? 'Disable' : 'Enable'}</button>
                      <button className="danger" onClick={() => void remove(h.id)}>Delete</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
