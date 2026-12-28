'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from '@/lib/api';
import { ErrorBox, formatTime } from '@/lib/ui';

type OtpScenario =
  | 'WHATSAPP_DELIVERED'
  | 'WHATSAPP_ACCEPTED_PENDING'
  | 'WHATSAPP_FAILED_FALLBACK'
  | 'WHATSAPP_TIMEOUT_UNKNOWN'
  | 'WHATSAPP_UNAVAILABLE'
  | 'OTP_EXPIRED';

type OwnSimOutcome = 'DELIVERED' | 'QUEUED' | 'FAILED' | 'NO_DEVICE';
type PaidSmsOutcome = 'SENT' | 'UNAVAILABLE' | 'FAILED';

interface SimulationLogStep {
  step: number;
  timestamp: string;
  channel: 'POLICY' | 'WHATSAPP' | 'OWN_SIM' | 'PAID_SMS' | 'RECONCILIATION';
  event: string;
  status: string;
  reason: string;
  detail: string;
  costCents: number;
}

interface SimulationResult {
  simulationId: string;
  mode: 'DRY_RUN_SIMULATION';
  liveProviderCalled: boolean;
  liveWhatsAppConfigured: boolean;
  maskedRecipient: string;
  scenario: OtpScenario;
  finalChannel: string | null;
  finalStatus: string;
  fallbackTriggered: boolean;
  paidSmsTriggered: boolean;
  paidSmsBlockedReason: string | null;
  estimatedPaidSmsAvoidedCents: number;
  estimatedActualCostCents: number;
  templateChecked: {
    name: string | null;
    language: string;
    foundInOrg: boolean;
    status: string | null;
  };
  recipientContext: {
    source: string;
    whatsappEligible: boolean;
    whatsappOptIn: boolean;
    smsFallbackAllowed: boolean;
    suppressed: boolean;
  };
  policySnapshot: {
    whatsappEnabled: boolean;
    ownSimEnabled: boolean;
    paidSmsEnabled: boolean;
    smsFallbackAllowed: boolean;
    allowUnknownFallback: boolean;
    channelPriority: string;
    fallbackTimeoutSeconds: number;
    paidSmsUnitCostCents: number;
  };
  fallbackLog: SimulationLogStep[];
  createdAt: string;
}

interface SimulationAuditLogItem {
  id: string;
  simulationId?: string;
  actorType: string;
  createdAt: string;
  maskedRecipient?: string;
  scenario?: string;
  finalChannel?: string | null;
  finalStatus?: string;
  fallbackTriggered?: boolean;
  paidSmsTriggered?: boolean;
  paidSmsBlockedReason?: string | null;
  steps?: number;
}

interface Props {
  policy?: {
    whatsappEnabled?: boolean;
    ownSimEnabled?: boolean;
    paidSmsEnabled?: boolean;
    allowUnknownFallback?: boolean;
    channelPriority?: string;
    whatsappTemplateName?: string | null;
    whatsappTemplateLanguage?: string;
  } | null;
}

const SCENARIO_OPTIONS: Array<{ value: OtpScenario; label: string; hint: string }> = [
  { value: 'WHATSAPP_DELIVERED', label: 'WhatsApp delivered (happy path)', hint: 'Confirms WhatsApp locks final channel and cancels paid SMS.' },
  { value: 'WHATSAPP_ACCEPTED_PENDING', label: 'WhatsApp accepted (pending receipt)', hint: 'Verifies no premature SMS fallback before timeout.' },
  { value: 'WHATSAPP_FAILED_FALLBACK', label: 'WhatsApp failed → automatic fallback', hint: 'Tests fallback progression through Own SIM and Paid SMS rules.' },
  { value: 'WHATSAPP_TIMEOUT_UNKNOWN', label: 'WhatsApp timeout / UNKNOWN status', hint: 'Verifies reconciliation guard before fallback.' },
  { value: 'WHATSAPP_UNAVAILABLE', label: 'WhatsApp Cloud API unavailable', hint: 'Tests immediate policy-safe fallback when API is down.' },
  { value: 'OTP_EXPIRED', label: 'Expired OTP challenge', hint: 'Confirms expired OTP is rejected before every channel.' },
];

function stepTone(status: string): string {
  if (status === 'DELIVERED' || status === 'PASSED') return 'ok';
  if (status === 'ACCEPTED' || status === 'QUEUED') return 'info';
  if (status === 'UNKNOWN' || status === 'PENDING_RECONCILIATION' || status === 'SKIPPED' || status === 'CANCELLED') return 'warn';
  return 'bad';
}

function stepSymbol(status: string): string {
  if (status === 'DELIVERED' || status === 'PASSED') return '✓';
  if (status === 'ACCEPTED' || status === 'QUEUED') return '→';
  if (status === 'FAILED' || status === 'BLOCKED') return '×';
  return '!';
}

export function OtpDeliverySimulatorCard({ policy }: Props) {
  const [phone, setPhone] = useState('');
  const [scenario, setScenario] = useState<OtpScenario>('WHATSAPP_FAILED_FALLBACK');
  const [ownSimOutcome, setOwnSimOutcome] = useState<OwnSimOutcome>('DELIVERED');
  const [paidSmsOutcome, setPaidSmsOutcome] = useState<PaidSmsOutcome>('SENT');
  const [useOverride, setUseOverride] = useState(true);
  const [whatsappEligible, setWhatsappEligible] = useState(true);
  const [whatsappOptIn, setWhatsappOptIn] = useState(true);
  const [smsFallbackAllowed, setSmsFallbackAllowed] = useState(true);

  const [result, setResult] = useState<SimulationResult | null>(null);
  const [logs, setLogs] = useState<SimulationAuditLogItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const items = await apiGet<SimulationAuditLogItem[]>('/v1/delivery/simulate-otp/logs?take=15');
      setLogs(Array.isArray(items) ? items : []);
    } catch {
      // Non-fatal if user lacks read access or logs are unavailable
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  async function runSimulation() {
    setError(null);
    if (!phone.trim()) {
      setError('Enter a test E.164 recipient phone number (for example: +8801711000101).');
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<SimulationResult>('/v1/delivery/simulate-otp', {
        phone: phone.trim(),
        scenario,
        simulateOwnSimOutcome: ownSimOutcome,
        simulatePaidSmsOutcome: paidSmsOutcome,
        ...(useOverride
          ? {
              overrideConsent: {
                whatsappEligible,
                whatsappOptIn,
                smsFallbackAllowed,
              },
            }
          : {}),
      });
      setResult(res);
      await loadLogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed');
    } finally {
      setBusy(false);
    }
  }

  const activeScenarioHint = SCENARIO_OPTIONS.find((item) => item.value === scenario)?.hint ?? '';

  return (
    <section className="card" aria-labelledby="otp-simulator-heading">
      <div className="sim-header">
        <div>
          <div className="row" style={{ gap: 8 }}>
            <h3 id="otp-simulator-heading" style={{ margin: 0 }}>Meta Cloud API OTP dispatch simulator</h3>
            <span className="badge warn">! DRY-RUN SIMULATION</span>
          </div>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Tests your live organization policy, template approval status, and automatic fallback rules without calling Meta, sending any SMS, or storing OTP codes.
          </p>
        </div>
        <button type="button" className="secondary" disabled={loadingLogs} onClick={() => void loadLogs()}>
          {loadingLogs ? 'Refreshing…' : 'Refresh logs'}
        </button>
      </div>

      {policy && (
        <div className="sim-policy-strip">
          <span>Priority: <strong className="mono">{policy.channelPriority || 'WHATSAPP,OWN_SIM,PAID_SMS'}</strong></span>
          <span>Paid SMS fallback: <strong>{policy.paidSmsEnabled ? 'Enabled' : 'Disabled (safe default)'}</strong></span>
          <span>Unknown fallback: <strong>{policy.allowUnknownFallback ? 'Allowed' : 'Blocked'}</strong></span>
          <span>Default auth template: <strong className="mono">{policy.whatsappTemplateName || 'not set'}</strong></span>
        </div>
      )}

      <ErrorBox error={error} />

      <div className="sim-form-grid">
        <div>
          <label htmlFor="sim-phone">Test recipient (E.164)</label>
          <input
            id="sim-phone"
            placeholder="+8801711000101"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="sim-scenario">Dispatch scenario</label>
          <select id="sim-scenario" value={scenario} onChange={(e) => setScenario(e.target.value as OtpScenario)}>
            {SCENARIO_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="sim-own-sim">Simulated Own SIM outcome</label>
          <select id="sim-own-sim" value={ownSimOutcome} onChange={(e) => setOwnSimOutcome(e.target.value as OwnSimOutcome)}>
            <option value="DELIVERED">Delivered (zero paid cost)</option>
            <option value="QUEUED">Queued on Android device</option>
            <option value="NO_DEVICE">No online device</option>
            <option value="FAILED">Send failed</option>
          </select>
        </div>
        <div>
          <label htmlFor="sim-paid-sms">Simulated Paid SMS outcome</label>
          <select id="sim-paid-sms" value={paidSmsOutcome} onChange={(e) => setPaidSmsOutcome(e.target.value as PaidSmsOutcome)}>
            <option value="SENT">Provider accepts (if enabled)</option>
            <option value="UNAVAILABLE">Provider not configured</option>
            <option value="FAILED">Provider failed</option>
          </select>
        </div>
      </div>
      <p className="muted" style={{ marginTop: 6 }}>{activeScenarioHint}</p>

      <div className="sim-override-bar">
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
          <input type="checkbox" checked={useOverride} onChange={(e) => setUseOverride(e.target.checked)} />
          Override recipient flags for this dry-run
        </label>
        {useOverride && (
          <div className="row" style={{ gap: 14 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
              <input type="checkbox" checked={whatsappEligible} onChange={(e) => setWhatsappEligible(e.target.checked)} />
              WhatsApp eligible
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
              <input type="checkbox" checked={whatsappOptIn} onChange={(e) => setWhatsappOptIn(e.target.checked)} />
              WhatsApp opt-in
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
              <input type="checkbox" checked={smsFallbackAllowed} onChange={(e) => setSmsFallbackAllowed(e.target.checked)} />
              SMS fallback allowed
            </label>
          </div>
        )}
        <div className="spacer" />
        <button type="button" disabled={busy} onClick={() => void runSimulation()}>
          {busy ? 'Running dry-run…' : 'Run OTP simulation'}
        </button>
      </div>

      {result && (
        <div className="sim-result-panel" role="region" aria-label="Simulation fallback trace">
          <div className="sim-result-grid">
            <div className="savings-summary-tile">
              <div className="muted">Final channel</div>
              <div className="sim-result-value">{result.finalChannel ?? 'NONE'}</div>
            </div>
            <div className="savings-summary-tile">
              <div className="muted">Final status</div>
              <div className="sim-result-value">{result.finalStatus}</div>
            </div>
            <div className="savings-summary-tile">
              <div className="muted">Fallback triggered</div>
              <div className="sim-result-value">{result.fallbackTriggered ? 'Yes' : 'No'}</div>
            </div>
            <div className="savings-summary-tile">
              <div className="muted">Paid SMS triggered</div>
              <div className="sim-result-value">{result.paidSmsTriggered ? 'Yes (simulated)' : 'No (protected)'}</div>
            </div>
            <div className="savings-summary-tile">
              <div className="muted">Est. SMS avoided</div>
              <div className="sim-result-value tabular-nums">{(result.estimatedPaidSmsAvoidedCents / 100).toFixed(2)}</div>
            </div>
            <div className="savings-summary-tile">
              <div className="muted">Live provider status</div>
              <div className="sim-result-value">
                {result.liveWhatsAppConfigured ? 'Configured (not called)' : 'BLOCKED (dry-run)'}
              </div>
            </div>
          </div>

          <h4 className="sim-subheading">Automatic fallback log ({result.fallbackLog.length} steps)</h4>
          <ol className="sim-timeline">
            {result.fallbackLog.map((step) => {
              const tone = stepTone(step.status);
              return (
                <li key={`${result.simulationId}-${step.step}`} className={`sim-step tone-${tone}`}>
                  <div className="sim-step-head">
                    <span className={`badge ${tone}`}>
                      <span aria-hidden="true">{stepSymbol(step.status)}</span>
                      {step.status}
                    </span>
                    <span className="badge info">{step.channel}</span>
                    <strong>{step.event}</strong>
                    <span className="spacer" />
                    <span className="muted mono">{formatTime(step.timestamp)}</span>
                  </div>
                  <div className="sim-step-detail">{step.detail}</div>
                  <div className="sim-step-meta">
                    <span className="mono">reason={step.reason}</span>
                    {step.costCents > 0 && <span className="tabular-nums">est. cost: {(step.costCents / 100).toFixed(2)}</span>}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      <div className="sim-history-wrap">
        <h4 className="sim-subheading">Recent simulation audit logs</h4>
        {logs.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No OTP simulations have been recorded yet for this organization.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Masked phone</th>
                <th>Scenario</th>
                <th>Final channel / status</th>
                <th>Fallback</th>
                <th>Paid SMS</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((item) => (
                <tr key={item.id}>
                  <td>{formatTime(item.createdAt)}</td>
                  <td className="mono">{item.maskedRecipient ?? '—'}</td>
                  <td className="mono">{item.scenario ?? '—'}</td>
                  <td>{item.finalChannel ?? 'NONE'} / {item.finalStatus ?? '—'}</td>
                  <td>{item.fallbackTriggered ? 'Yes' : 'No'}</td>
                  <td>{item.paidSmsTriggered ? 'Simulated' : 'Protected'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
