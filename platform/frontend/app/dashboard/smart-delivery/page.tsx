'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPatch } from '@/lib/api';
import { AnimatedNumber, ErrorBox, SuccessBox, formatTime } from '@/lib/ui';

type DeliveryChannel = 'WHATSAPP' | 'SIM_GATEWAY' | 'PAID_SMS' | 'EMAIL';
type FallbackPolicy = 'WHATSAPP_ONLY' | 'WHATSAPP_THEN_SIM' | 'WHATSAPP_THEN_SIM_THEN_PAID_SMS' | 'WHATSAPP_THEN_PAID_SMS';
type MessageCategory = 'OTP' | 'AUTHENTICATION' | 'TRANSACTIONAL' | 'NOTIFICATION' | 'MARKETING';

interface ProviderStatus {
  whatsapp: {
    configured: boolean;
    liveStatus: string;
    graphApiVersion: string;
    phoneNumberIdSet: boolean;
    businessAccountIdSet: boolean;
    hasAccessToken: boolean;
    hasAppSecret: boolean;
    hasWebhookVerifyToken: boolean;
    authTemplateName: string | null;
    authTemplateLang: string;
  };
  paidSms: {
    enabled: boolean;
    configured: boolean;
    hasProviderUrl: boolean;
    hasApiKey: boolean;
    senderId: string | null;
  };
}

interface Analytics {
  totalDeliveries: number;
  totalWhatsAppMessages: number;
  whatsappDelivered: number;
  whatsappOtpSuccess: number;
  whatsappOtpFailure: number;
  whatsappDeliveryRate: number;
  ownSimSmsCount: number;
  paidSmsCount: number;
  cancelledFallbackJobs: number;
  estimatedSpendUsd: number;
  estimatedSmsCostAvoidedUsd: number;
  byChannel: Array<{ channel: string; status: string; count: number }>;
  fallbackReasons: Array<{ reason: string; count: number }>;
}

interface ChannelPolicy {
  organizationId: string;
  priorityOrder: DeliveryChannel[];
  fallbackPolicy: FallbackPolicy;
  whatsappEnabled: boolean;
  ownSimFallbackEnabled: boolean;
  paidSmsFallbackEnabled: boolean;
  whatsappFallbackTimeoutSec: number;
  maxDeliveryAttempts: number;
  reconcileBeforeFallback: boolean;
  requireMarketingOptIn: boolean;
  paidSmsCostMicroUsd: number;
  whatsappAuthCostMicroUsd: number;
  whatsappUtilityCostMicroUsd: number;
  whatsappMarketingCostMicroUsd: number;
  simGatewayCostMicroUsd: number;
  currency: string;
}

interface SmartDeliveryRow {
  id: string;
  recipient: string;
  category: MessageCategory;
  status: string;
  currentChannel: DeliveryChannel | null;
  finalChannel: DeliveryChannel | null;
  fallbackReason: string | null;
  paidSmsBlockedReason: string | null;
  cancelledFallbackJobs: number;
  estimatedCostMicroUsd: number;
  avoidedSmsCostMicroUsd: number;
  createdAt: string;
  deliveredAt: string | null;
  attempts: Array<{
    id: string;
    attemptNumber: number;
    channel: DeliveryChannel;
    status: string;
    errorCode: string | null;
  }>;
}

interface RecipientPrefs {
  phone: string;
  contactId: string | null;
  whatsappEligible: boolean;
  whatsappVerifiedAt: string | null;
  whatsappOptIn: boolean;
  whatsappOptInAt: string | null;
  whatsappOptOutAt: string | null;
  marketingOptIn: boolean;
  marketingOptInAt: string | null;
  consentStatus: string;
  preferredChannel: DeliveryChannel | null;
  smsFallbackAllowed: boolean;
  lastSuccessfulChannel: DeliveryChannel | null;
  suppressed: boolean;
}

function renderStatusBadge(status: string) {
  const s = status.toUpperCase();
  const isOk = ['DELIVERED', 'READ', 'SENT'].includes(s);
  const isBad = ['FAILED', 'EXPIRED'].includes(s);
  const isWarn = ['ACCEPTED', 'PENDING', 'UNKNOWN', 'SKIPPED', 'CANCELLED'].includes(s);
  const cls = isOk ? 'ok' : isBad ? 'bad' : isWarn ? 'warn' : '';
  const icon = isOk ? '✓' : isBad ? '×' : isWarn ? '!' : '○';
  return (
    <span className={`badge ${cls}`}>
      <span aria-hidden="true">{icon}</span>
      {status}
    </span>
  );
}

function usd(microUsd: number): string {
  return `$${(microUsd / 1_000_000).toFixed(4)}`;
}

export default function SmartDeliveryDashboardPage() {
  const [provider, setProvider] = useState<ProviderStatus | null>(null);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [deliveries, setDeliveries] = useState<SmartDeliveryRow[]>([]);
  const [policy, setPolicy] = useState<ChannelPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Filters
  const [campaignId, setCampaignId] = useState('');
  const [recipientFilter, setRecipientFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [channelFilter, setChannelFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Recipient consent & preferences lookup
  const [lookupPhone, setLookupPhone] = useState('');
  const [prefs, setPrefs] = useState<RecipientPrefs | null>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams();
    if (campaignId.trim()) params.set('campaignId', campaignId.trim());
    if (recipientFilter.trim()) params.set('recipient', recipientFilter.trim());
    if (categoryFilter) params.set('category', categoryFilter);
    if (channelFilter) params.set('channel', channelFilter);
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }, [campaignId, recipientFilter, categoryFilter, channelFilter, fromDate, toDate]);

  const loadAll = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const qs = buildQuery();
      const [prov, stats, list, pol] = await Promise.all([
        apiGet<ProviderStatus>('/v1/smart-delivery/provider-status'),
        apiGet<Analytics>(`/v1/smart-delivery/analytics${qs}`),
        apiGet<SmartDeliveryRow[]>(`/v1/smart-delivery/deliveries${qs}`),
        apiGet<ChannelPolicy>('/v1/smart-delivery/policy'),
      ]);
      setProvider(prov);
      setAnalytics(stats);
      setDeliveries(list);
      setPolicy(pol);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load smart delivery analytics');
    } finally {
      setLoading(false);
    }
  }, [buildQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function savePolicy(e: React.FormEvent) {
    e.preventDefault();
    if (!policy) return;
    setError(null);
    setSuccess(null);
    setSavingPolicy(true);
    try {
      const updated = await apiPatch<ChannelPolicy>('/v1/smart-delivery/policy', {
        fallbackPolicy: policy.fallbackPolicy,
        whatsappEnabled: policy.whatsappEnabled,
        ownSimFallbackEnabled: policy.ownSimFallbackEnabled,
        paidSmsFallbackEnabled: policy.paidSmsFallbackEnabled,
        whatsappFallbackTimeoutSec: Number(policy.whatsappFallbackTimeoutSec),
        maxDeliveryAttempts: Number(policy.maxDeliveryAttempts),
        reconcileBeforeFallback: policy.reconcileBeforeFallback,
        requireMarketingOptIn: policy.requireMarketingOptIn,
        paidSmsCostMicroUsd: Number(policy.paidSmsCostMicroUsd),
        whatsappAuthCostMicroUsd: Number(policy.whatsappAuthCostMicroUsd),
        whatsappUtilityCostMicroUsd: Number(policy.whatsappUtilityCostMicroUsd),
        whatsappMarketingCostMicroUsd: Number(policy.whatsappMarketingCostMicroUsd),
        simGatewayCostMicroUsd: Number(policy.simGatewayCostMicroUsd),
      });
      setPolicy(updated);
      setSuccess('Channel routing and paid SMS cost-protection policy saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update channel policy');
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleLookupPrefs(e: React.FormEvent) {
    e.preventDefault();
    if (!lookupPhone.trim()) return;
    setError(null);
    setSuccess(null);
    try {
      const data = await apiGet<RecipientPrefs>(
        `/v1/smart-delivery/contacts/${encodeURIComponent(lookupPhone.trim())}/preferences`,
      );
      setPrefs(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load recipient preferences');
      setPrefs(null);
    }
  }

  async function savePrefs(overrides?: Partial<RecipientPrefs>) {
    if (!prefs) return;
    const next = { ...prefs, ...overrides };
    setError(null);
    setSuccess(null);
    setSavingPrefs(true);
    try {
      const updated = await apiPatch<RecipientPrefs>(
        `/v1/smart-delivery/contacts/${encodeURIComponent(next.phone)}/preferences`,
        {
          whatsappEligible: next.whatsappEligible,
          whatsappOptIn: next.whatsappOptIn,
          marketingOptIn: next.marketingOptIn,
          preferredChannel: next.preferredChannel || null,
          smsFallbackAllowed: next.smsFallbackAllowed,
        },
      );
      setPrefs(updated);
      setSuccess(`Updated consent & delivery preferences for ${updated.phone}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save recipient preferences');
    } finally {
      setSavingPrefs(false);
    }
  }

  return (
    <div>
      <div className="pipeline-header">
        <div>
          <h2>WhatsApp-First Smart Delivery</h2>
          <p className="muted">
            Prioritizes official Meta WhatsApp Business delivery before Own SIM Gateway or opt-in Paid SMS to eliminate unnecessary SMS costs.
          </p>
        </div>
        <button type="button" className="secondary" onClick={() => void loadAll()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <ErrorBox error={error} />
      <SuccessBox message={success} />

      {provider && !provider.whatsapp.configured && (
        <div className="error" role="status">
          <strong>BLOCKED — Live WhatsApp delivery unavailable:</strong> Official Meta WhatsApp Cloud API credentials are not configured on the server yet. Ask a Super Admin to configure them under Admin → Smart delivery before testing live WhatsApp delivery.
        </div>
      )}

      {provider && provider.whatsapp.configured && (
        <div className="success" role="status">
          <strong>WhatsApp Cloud API configured</strong> (status: {provider.whatsapp.liveStatus}, Graph {provider.whatsapp.graphApiVersion}). Paid SMS provider is{' '}
          <strong>{provider.paidSms.configured ? 'configured' : 'disabled / not configured'}</strong>.
        </div>
      )}

      {/* KPI Analytics Overview */}
      <div className="card">
        <div className="pipeline-header">
          <h3>Channel Delivery & Cost Avoidance</h3>
          <span className="pipeline-total">
            Total deliveries: <strong><AnimatedNumber value={analytics?.totalDeliveries ?? 0} /></strong>
          </span>
        </div>

        <div className="pipeline-grid">
          <div className="pipeline-card tone-info">
            <div className="pipeline-card-top">
              <span className="pipeline-stage">WA Messages</span>
              <span className="pipeline-dot" aria-hidden="true" />
            </div>
            <div className="pipeline-count"><AnimatedNumber value={analytics?.totalWhatsAppMessages ?? 0} /></div>
            <div className="pipeline-meta"><span>Delivery rate</span><strong>{analytics?.whatsappDeliveryRate ?? 0}%</strong></div>
          </div>

          <div className="pipeline-card tone-ok">
            <div className="pipeline-card-top">
              <span className="pipeline-stage">WA OTP Success</span>
              <span className="pipeline-dot" aria-hidden="true" />
            </div>
            <div className="pipeline-count"><AnimatedNumber value={analytics?.whatsappOtpSuccess ?? 0} /></div>
            <div className="pipeline-meta"><span>Failures</span><strong>{analytics?.whatsappOtpFailure ?? 0}</strong></div>
          </div>

          <div className="pipeline-card tone-ok">
            <div className="pipeline-card-top">
              <span className="pipeline-stage">Own SIM SMS</span>
              <span className="pipeline-dot" aria-hidden="true" />
            </div>
            <div className="pipeline-count"><AnimatedNumber value={analytics?.ownSimSmsCount ?? 0} /></div>
            <div className="pipeline-meta"><span>Zero carrier fee</span><span>SIM</span></div>
          </div>

          <div className="pipeline-card tone-warn">
            <div className="pipeline-card-top">
              <span className="pipeline-stage">Paid SMS Count</span>
              <span className="pipeline-dot" aria-hidden="true" />
            </div>
            <div className="pipeline-count"><AnimatedNumber value={analytics?.paidSmsCount ?? 0} /></div>
            <div className="pipeline-meta"><span>Est. spend</span><strong>${(analytics?.estimatedSpendUsd ?? 0).toFixed(4)}</strong></div>
          </div>

          <div className="pipeline-card tone-ok">
            <div className="pipeline-card-top">
              <span className="pipeline-stage">Cost Avoided</span>
              <span className="pipeline-dot" aria-hidden="true" />
            </div>
            <div className="pipeline-count tabular-nums">${(analytics?.estimatedSmsCostAvoidedUsd ?? 0).toFixed(2)}</div>
            <div className="pipeline-meta"><span>Cancelled fallbacks</span><strong>{analytics?.cancelledFallbackJobs ?? 0}</strong></div>
          </div>
        </div>

        {analytics && analytics.fallbackReasons.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <span className="muted">Fallback reasons: </span>
            <span className="row" style={{ marginTop: 6 }}>
              {analytics.fallbackReasons.map((r) => (
                <span key={r.reason} className="badge info">
                  {r.reason}: {r.count}
                </span>
              ))}
            </span>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="card">
        <h3>Filter Deliveries & Analytics</h3>
        <div className="grid">
          <div>
            <label htmlFor="sd-campaign">Campaign ID</label>
            <input id="sd-campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} placeholder="Optional campaign ID" />
          </div>
          <div>
            <label htmlFor="sd-recipient">Recipient</label>
            <input id="sd-recipient" value={recipientFilter} onChange={(e) => setRecipientFilter(e.target.value)} placeholder="+88017..." />
          </div>
          <div>
            <label htmlFor="sd-category">Category</label>
            <select id="sd-category" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="">All categories</option>
              <option value="OTP">OTP</option>
              <option value="AUTHENTICATION">AUTHENTICATION</option>
              <option value="TRANSACTIONAL">TRANSACTIONAL</option>
              <option value="NOTIFICATION">NOTIFICATION</option>
              <option value="MARKETING">MARKETING</option>
            </select>
          </div>
          <div>
            <label htmlFor="sd-channel">Channel</label>
            <select id="sd-channel" value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)}>
              <option value="">All channels</option>
              <option value="WHATSAPP">WHATSAPP</option>
              <option value="SIM_GATEWAY">SIM_GATEWAY</option>
              <option value="PAID_SMS">PAID_SMS</option>
            </select>
          </div>
          <div>
            <label htmlFor="sd-from">From date</label>
            <input id="sd-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </div>
          <div>
            <label htmlFor="sd-to">To date</label>
            <input id="sd-to" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" onClick={() => void loadAll()}>Apply filters</button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setCampaignId('');
              setRecipientFilter('');
              setCategoryFilter('');
              setChannelFilter('');
              setFromDate('');
              setToDate('');
            }}
          >
            Clear
          </button>
        </div>
      </div>

      {/* Delivery History */}
      <div className="card">
        <h3>Recent Smart Deliveries & Fallback History</h3>
        {deliveries.length === 0 ? (
          <p className="muted">No smart delivery records match the current filters.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Recipient</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Final / Current Channel</th>
                  <th>Fallback / Block Reason</th>
                  <th>Cancelled Jobs</th>
                  <th>Cost Avoided</th>
                  <th>Attempts</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((row) => (
                  <tr key={row.id}>
                    <td className="muted">{formatTime(row.createdAt)}</td>
                    <td className="mono">{row.recipient}</td>
                    <td><span className="badge">{row.category}</span></td>
                    <td>{renderStatusBadge(row.status)}</td>
                    <td>{row.finalChannel ?? row.currentChannel ?? '—'}</td>
                    <td className="muted">{row.fallbackReason ?? row.paidSmsBlockedReason ?? '—'}</td>
                    <td className="tabular-nums">{row.cancelledFallbackJobs}</td>
                    <td className="tabular-nums">{usd(row.avoidedSmsCostMicroUsd)}</td>
                    <td className="muted">
                      {row.attempts.map((a) => `${a.attemptNumber}:${a.channel}(${a.status})`).join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Org Channel Policy */}
      {policy && (
        <form className="card" onSubmit={(e) => void savePolicy(e)}>
          <h3>Organization Channel Priority & Paid SMS Cost Protection</h3>
          <p className="muted">
            Paid SMS fallback stays OFF by default. Enabling it still requires explicit recipient permission and only runs after higher-priority channels fail and reconciliation completes.
          </p>
          <div className="grid">
            <div>
              <label htmlFor="pol-mode">Fallback policy</label>
              <select
                id="pol-mode"
                value={policy.fallbackPolicy}
                onChange={(e) => setPolicy({ ...policy, fallbackPolicy: e.target.value as FallbackPolicy })}
              >
                <option value="WHATSAPP_ONLY">WhatsApp only</option>
                <option value="WHATSAPP_THEN_SIM">WhatsApp → Own SIM Gateway</option>
                <option value="WHATSAPP_THEN_SIM_THEN_PAID_SMS">WhatsApp → Own SIM → Paid SMS</option>
                <option value="WHATSAPP_THEN_PAID_SMS">WhatsApp → Paid SMS</option>
              </select>
            </div>
            <div>
              <label htmlFor="pol-timeout">WA fallback timeout (sec)</label>
              <input
                id="pol-timeout"
                type="number"
                min={10}
                max={600}
                value={policy.whatsappFallbackTimeoutSec}
                onChange={(e) => setPolicy({ ...policy, whatsappFallbackTimeoutSec: Number(e.target.value) })}
              />
            </div>
            <div>
              <label htmlFor="pol-attempts">Max attempts</label>
              <input
                id="pol-attempts"
                type="number"
                min={1}
                max={5}
                value={policy.maxDeliveryAttempts}
                onChange={(e) => setPolicy({ ...policy, maxDeliveryAttempts: Number(e.target.value) })}
              />
            </div>
            <div>
              <label htmlFor="pol-paid-cost">Paid SMS rate (micro-USD / seg)</label>
              <input
                id="pol-paid-cost"
                type="number"
                min={0}
                value={policy.paidSmsCostMicroUsd}
                onChange={(e) => setPolicy({ ...policy, paidSmsCostMicroUsd: Number(e.target.value) })}
              />
            </div>
          </div>

          <div className="row" style={{ marginTop: 14 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={policy.whatsappEnabled}
                onChange={(e) => setPolicy({ ...policy, whatsappEnabled: e.target.checked })}
              />
              Enable WhatsApp first
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={policy.ownSimFallbackEnabled}
                onChange={(e) => setPolicy({ ...policy, ownSimFallbackEnabled: e.target.checked })}
              />
              Enable Own SIM fallback
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={policy.paidSmsFallbackEnabled}
                onChange={(e) => setPolicy({ ...policy, paidSmsFallbackEnabled: e.target.checked })}
              />
              Allow Paid SMS fallback (off by default)
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={policy.reconcileBeforeFallback}
                onChange={(e) => setPolicy({ ...policy, reconcileBeforeFallback: e.target.checked })}
              />
              Reconcile before fallback
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={policy.requireMarketingOptIn}
                onChange={(e) => setPolicy({ ...policy, requireMarketingOptIn: e.target.checked })}
              />
              Require explicit marketing opt-in
            </label>
          </div>

          <div style={{ marginTop: 14 }}>
            <button type="submit" disabled={savingPolicy}>{savingPolicy ? 'Saving…' : 'Save channel policy'}</button>
          </div>
        </form>
      )}

      {/* Recipient Consent & Preferences */}
      <div className="card">
        <h3>Recipient Consent, Eligibility & Channel Preferences</h3>
        <p className="muted">
          WhatsApp availability, transactional opt-in, and marketing opt-in are stored separately. Availability never implies consent.
        </p>
        <form className="row" onSubmit={(e) => void handleLookupPrefs(e)}>
          <div style={{ flex: '1 1 260px' }}>
            <label htmlFor="pref-phone">Lookup phone (E.164)</label>
            <input
              id="pref-phone"
              value={lookupPhone}
              onChange={(e) => setLookupPhone(e.target.value)}
              placeholder="+8801711000001"
            />
          </div>
          <div style={{ alignSelf: 'flex-end' }}>
            <button type="submit" className="secondary">Load preferences</button>
          </div>
        </form>

        {prefs && (
          <div style={{ marginTop: 16 }}>
            <div className="row">
              <span className="mono"><strong>{prefs.phone}</strong></span>
              <span className="badge info">Last success: {prefs.lastSuccessfulChannel ?? 'NONE'}</span>
              {prefs.suppressed && <span className="badge bad">× SMS Suppressed</span>}
            </div>
            <div className="grid" style={{ marginTop: 10 }}>
              <div>
                <label htmlFor="pref-channel">Preferred channel</label>
                <select
                  id="pref-channel"
                  value={prefs.preferredChannel ?? ''}
                  onChange={(e) => setPrefs({ ...prefs, preferredChannel: (e.target.value || null) as DeliveryChannel | null })}
                >
                  <option value="">Organization default</option>
                  <option value="WHATSAPP">WhatsApp</option>
                  <option value="SIM_GATEWAY">Own SIM Gateway</option>
                  <option value="PAID_SMS">Paid SMS</option>
                </select>
              </div>
              <div style={{ alignSelf: 'flex-end' }}>
                <div className="muted">WA Verified: {formatTime(prefs.whatsappVerifiedAt)}</div>
                <div className="muted">WA Opt-In: {formatTime(prefs.whatsappOptInAt)}</div>
                <div className="muted">Marketing Opt-In: {formatTime(prefs.marketingOptInAt)}</div>
              </div>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={prefs.whatsappEligible}
                  onChange={(e) => setPrefs({ ...prefs, whatsappEligible: e.target.checked })}
                />
                WhatsApp eligible
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={prefs.whatsappOptIn}
                  onChange={(e) => setPrefs({ ...prefs, whatsappOptIn: e.target.checked })}
                />
                WhatsApp transactional opt-in
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={prefs.marketingOptIn}
                  onChange={(e) => setPrefs({ ...prefs, marketingOptIn: e.target.checked })}
                />
                Marketing opt-in
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={prefs.smsFallbackAllowed}
                  onChange={(e) => setPrefs({ ...prefs, smsFallbackAllowed: e.target.checked })}
                />
                Allow SMS fallback
              </label>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <button type="button" onClick={() => void savePrefs()} disabled={savingPrefs}>
                {savingPrefs ? 'Saving…' : 'Save recipient preferences'}
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void savePrefs({ whatsappOptIn: false, marketingOptIn: false })}
                disabled={savingPrefs}
              >
                Revoke WhatsApp & marketing consent
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
