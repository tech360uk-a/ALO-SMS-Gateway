'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPatch } from '@/lib/api';
import { AnimatedNumber, ErrorBox, SuccessBox } from '@/lib/ui';

type FallbackPolicy = 'WHATSAPP_ONLY' | 'WHATSAPP_THEN_SIM' | 'WHATSAPP_THEN_SIM_THEN_PAID_SMS' | 'WHATSAPP_THEN_PAID_SMS';

interface AdminOverview {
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
  fallbackReasons: Array<{ reason: string; count: number }>;
}

interface ProviderState {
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

interface OrgPolicy {
  organizationId: string;
  fallbackPolicy: FallbackPolicy;
  whatsappEnabled: boolean;
  ownSimFallbackEnabled: boolean;
  paidSmsFallbackEnabled: boolean;
  whatsappFallbackTimeoutSec: number;
  maxDeliveryAttempts: number;
  reconcileBeforeFallback: boolean;
  requireMarketingOptIn: boolean;
}

export default function AdminSmartDeliveryPage() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [providers, setProviders] = useState<ProviderState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Filters
  const [orgFilter, setOrgFilter] = useState('');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [recipientFilter, setRecipientFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [channelFilter, setChannelFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Per-org policy editor
  const [policyOrgId, setPolicyOrgId] = useState('');
  const [orgPolicy, setOrgPolicy] = useState<OrgPolicy | null>(null);
  const [savingOrgPolicy, setSavingOrgPolicy] = useState(false);

  // Write-only provider settings (secrets are NEVER returned by backend)
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [graphVersion, setGraphVersion] = useState('v21.0');
  const [authTemplateName, setAuthTemplateName] = useState('');
  const [authTemplateLang, setAuthTemplateLang] = useState('en_US');
  const [accessToken, setAccessToken] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [paidSmsEnabled, setPaidSmsEnabled] = useState(false);
  const [paidSmsUrl, setPaidSmsUrl] = useState('');
  const [paidSmsSenderId, setPaidSmsSenderId] = useState('');
  const [paidSmsApiKey, setPaidSmsApiKey] = useState('');
  const [savingProviders, setSavingProviders] = useState(false);

  const loadAll = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (orgFilter.trim()) params.set('organizationId', orgFilter.trim());
      if (campaignFilter.trim()) params.set('campaignId', campaignFilter.trim());
      if (recipientFilter.trim()) params.set('recipient', recipientFilter.trim());
      if (categoryFilter) params.set('category', categoryFilter);
      if (channelFilter) params.set('channel', channelFilter);
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      const qs = params.toString() ? `?${params.toString()}` : '';

      const [ov, prov] = await Promise.all([
        apiGet<AdminOverview>(`/v1/admin/smart-delivery/overview${qs}`),
        apiGet<ProviderState>('/v1/admin/smart-delivery/providers'),
      ]);
      setOverview(ov);
      setProviders(prov);
      setGraphVersion(prov.whatsapp.graphApiVersion || 'v21.0');
      setAuthTemplateName(prov.whatsapp.authTemplateName ?? '');
      setAuthTemplateLang(prov.whatsapp.authTemplateLang || 'en_US');
      setPaidSmsEnabled(prov.paidSms.enabled);
      setPaidSmsSenderId(prov.paidSms.senderId ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Super Admin smart delivery overview');
    } finally {
      setLoading(false);
    }
  }, [orgFilter, campaignFilter, recipientFilter, categoryFilter, channelFilter, fromDate, toDate]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function loadOrgPolicy(e: React.FormEvent) {
    e.preventDefault();
    if (!policyOrgId.trim()) return;
    setError(null);
    setSuccess(null);
    try {
      const pol = await apiGet<OrgPolicy>(
        `/v1/admin/smart-delivery/organizations/${encodeURIComponent(policyOrgId.trim())}/policy`,
      );
      setOrgPolicy(pol);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load organization policy');
      setOrgPolicy(null);
    }
  }

  async function saveOrgPolicy(e: React.FormEvent) {
    e.preventDefault();
    if (!orgPolicy) return;
    setError(null);
    setSuccess(null);
    setSavingOrgPolicy(true);
    try {
      const updated = await apiPatch<OrgPolicy>(
        `/v1/admin/smart-delivery/organizations/${encodeURIComponent(orgPolicy.organizationId)}/policy`,
        {
          fallbackPolicy: orgPolicy.fallbackPolicy,
          whatsappEnabled: orgPolicy.whatsappEnabled,
          ownSimFallbackEnabled: orgPolicy.ownSimFallbackEnabled,
          paidSmsFallbackEnabled: orgPolicy.paidSmsFallbackEnabled,
          whatsappFallbackTimeoutSec: Number(orgPolicy.whatsappFallbackTimeoutSec),
          maxDeliveryAttempts: Number(orgPolicy.maxDeliveryAttempts),
          reconcileBeforeFallback: orgPolicy.reconcileBeforeFallback,
          requireMarketingOptIn: orgPolicy.requireMarketingOptIn,
        },
      );
      setOrgPolicy(updated);
      setSuccess(`Updated policy for ${updated.organizationId}. An audit log entry was recorded.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update organization policy');
    } finally {
      setSavingOrgPolicy(false);
    }
  }

  async function saveProviders(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSavingProviders(true);
    try {
      const payload: Record<string, unknown> = {
        whatsappGraphApiVersion: graphVersion.trim() || 'v21.0',
        whatsappAuthTemplateName: authTemplateName.trim() || null,
        whatsappAuthTemplateLang: authTemplateLang.trim() || 'en_US',
        paidSmsEnabled,
        paidSmsSenderId: paidSmsSenderId.trim() || null,
      };
      if (phoneNumberId.trim()) payload.whatsappPhoneNumberId = phoneNumberId.trim();
      if (wabaId.trim()) payload.whatsappBusinessAccountId = wabaId.trim();
      if (accessToken.trim()) payload.whatsappAccessToken = accessToken.trim();
      if (appSecret.trim()) payload.whatsappAppSecret = appSecret.trim();
      if (verifyToken.trim()) payload.whatsappWebhookVerifyToken = verifyToken.trim();
      if (paidSmsUrl.trim()) payload.paidSmsProviderUrl = paidSmsUrl.trim();
      if (paidSmsApiKey.trim()) payload.paidSmsApiKey = paidSmsApiKey.trim();

      const updated = await apiPatch<ProviderState>('/v1/admin/smart-delivery/providers', payload);
      setProviders(updated);
      // Clear write-only secret inputs from memory immediately after save.
      setAccessToken('');
      setAppSecret('');
      setVerifyToken('');
      setPaidSmsApiKey('');
      setSuccess('Encrypted server-side provider settings updated. Secrets are never returned or displayed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update provider settings');
    } finally {
      setSavingProviders(false);
    }
  }

  return (
    <div>
      <div className="pipeline-header">
        <div>
          <h2>Smart Delivery Administration</h2>
          <p className="muted">
            Cross-organization WhatsApp-first analytics, audited per-tenant fallback policies, and encrypted server-side Meta Cloud API & Paid SMS configuration.
          </p>
        </div>
        <button type="button" className="secondary" onClick={() => void loadAll()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <ErrorBox error={error} />
      <SuccessBox message={success} />

      {providers && !providers.whatsapp.configured && (
        <div className="error" role="status">
          <strong>BLOCKED — Live WhatsApp delivery unavailable:</strong> Official Meta Phone Number ID and Access Token are not configured yet.
        </div>
      )}

      {/* Global Analytics */}
      <div className="card">
        <h3>Cross-Organization Delivery Metrics</h3>
        <div className="pipeline-grid">
          <div className="pipeline-card tone-info">
            <div className="pipeline-card-top"><span className="pipeline-stage">WA Attempts</span></div>
            <div className="pipeline-count"><AnimatedNumber value={overview?.totalWhatsAppMessages ?? 0} /></div>
            <div className="pipeline-meta"><span>Delivery rate</span><strong>{overview?.whatsappDeliveryRate ?? 0}%</strong></div>
          </div>
          <div className="pipeline-card tone-ok">
            <div className="pipeline-card-top"><span className="pipeline-stage">WA OTP Success</span></div>
            <div className="pipeline-count"><AnimatedNumber value={overview?.whatsappOtpSuccess ?? 0} /></div>
            <div className="pipeline-meta"><span>OTP fails</span><strong>{overview?.whatsappOtpFailure ?? 0}</strong></div>
          </div>
          <div className="pipeline-card tone-ok">
            <div className="pipeline-card-top"><span className="pipeline-stage">Own SIM SMS</span></div>
            <div className="pipeline-count"><AnimatedNumber value={overview?.ownSimSmsCount ?? 0} /></div>
            <div className="pipeline-meta"><span>Cancelled fallbacks</span><strong>{overview?.cancelledFallbackJobs ?? 0}</strong></div>
          </div>
          <div className="pipeline-card tone-warn">
            <div className="pipeline-card-top"><span className="pipeline-stage">Paid SMS</span></div>
            <div className="pipeline-count"><AnimatedNumber value={overview?.paidSmsCount ?? 0} /></div>
            <div className="pipeline-meta"><span>Est. spend</span><strong>${(overview?.estimatedSpendUsd ?? 0).toFixed(4)}</strong></div>
          </div>
          <div className="pipeline-card tone-ok">
            <div className="pipeline-card-top"><span className="pipeline-stage">SMS Cost Avoided</span></div>
            <div className="pipeline-count tabular-nums">${(overview?.estimatedSmsCostAvoidedUsd ?? 0).toFixed(2)}</div>
            <div className="pipeline-meta"><span>Total deliveries</span><strong>{overview?.totalDeliveries ?? 0}</strong></div>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="card">
        <h3>Filter Cross-Organization Analytics</h3>
        <div className="grid">
          <div>
            <label htmlFor="adm-org">Organization ID</label>
            <input id="adm-org" value={orgFilter} onChange={(e) => setOrgFilter(e.target.value)} placeholder="All organizations" />
          </div>
          <div>
            <label htmlFor="adm-camp">Campaign ID</label>
            <input id="adm-camp" value={campaignFilter} onChange={(e) => setCampaignFilter(e.target.value)} />
          </div>
          <div>
            <label htmlFor="adm-rec">Recipient</label>
            <input id="adm-rec" value={recipientFilter} onChange={(e) => setRecipientFilter(e.target.value)} placeholder="+88017..." />
          </div>
          <div>
            <label htmlFor="adm-cat">Category</label>
            <select id="adm-cat" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="">All</option>
              <option value="OTP">OTP</option>
              <option value="AUTHENTICATION">AUTHENTICATION</option>
              <option value="TRANSACTIONAL">TRANSACTIONAL</option>
              <option value="NOTIFICATION">NOTIFICATION</option>
              <option value="MARKETING">MARKETING</option>
            </select>
          </div>
          <div>
            <label htmlFor="adm-ch">Channel</label>
            <select id="adm-ch" value={channelFilter} onChange={(e) => setChannelFilter(e.target.value)}>
              <option value="">All</option>
              <option value="WHATSAPP">WHATSAPP</option>
              <option value="SIM_GATEWAY">SIM_GATEWAY</option>
              <option value="PAID_SMS">PAID_SMS</option>
            </select>
          </div>
          <div>
            <label htmlFor="adm-from">From</label>
            <input id="adm-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </div>
          <div>
            <label htmlFor="adm-to">To</label>
            <input id="adm-to" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <button type="button" onClick={() => void loadAll()}>Apply filters</button>
        </div>
      </div>

      {/* Audited Per-Org Policy Override */}
      <div className="card">
        <h3>Per-Organization Channel Policy (Audit Logged)</h3>
        <p className="muted">
          Every change made here writes a permanent Super Admin audit log entry under <code>admin.channel_policy.update</code>.
        </p>
        <form className="row" onSubmit={(e) => void loadOrgPolicy(e)}>
          <div style={{ flex: '1 1 260px' }}>
            <label htmlFor="pol-org-id">Organization ID</label>
            <input id="pol-org-id" value={policyOrgId} onChange={(e) => setPolicyOrgId(e.target.value)} placeholder="org_..." />
          </div>
          <div style={{ alignSelf: 'flex-end' }}>
            <button type="submit" className="secondary">Load policy</button>
          </div>
        </form>

        {orgPolicy && (
          <form onSubmit={(e) => void saveOrgPolicy(e)} style={{ marginTop: 14 }}>
            <div className="grid">
              <div>
                <label htmlFor="adm-pol-mode">Fallback policy</label>
                <select
                  id="adm-pol-mode"
                  value={orgPolicy.fallbackPolicy}
                  onChange={(e) => setOrgPolicy({ ...orgPolicy, fallbackPolicy: e.target.value as FallbackPolicy })}
                >
                  <option value="WHATSAPP_ONLY">WhatsApp only</option>
                  <option value="WHATSAPP_THEN_SIM">WhatsApp → Own SIM</option>
                  <option value="WHATSAPP_THEN_SIM_THEN_PAID_SMS">WhatsApp → Own SIM → Paid SMS</option>
                  <option value="WHATSAPP_THEN_PAID_SMS">WhatsApp → Paid SMS</option>
                </select>
              </div>
              <div>
                <label htmlFor="adm-pol-timeout">Timeout (sec)</label>
                <input
                  id="adm-pol-timeout"
                  type="number"
                  min={10}
                  max={600}
                  value={orgPolicy.whatsappFallbackTimeoutSec}
                  onChange={(e) => setOrgPolicy({ ...orgPolicy, whatsappFallbackTimeoutSec: Number(e.target.value) })}
                />
              </div>
              <div>
                <label htmlFor="adm-pol-att">Max attempts</label>
                <input
                  id="adm-pol-att"
                  type="number"
                  min={1}
                  max={5}
                  value={orgPolicy.maxDeliveryAttempts}
                  onChange={(e) => setOrgPolicy({ ...orgPolicy, maxDeliveryAttempts: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={orgPolicy.whatsappEnabled} onChange={(e) => setOrgPolicy({ ...orgPolicy, whatsappEnabled: e.target.checked })} />
                WhatsApp enabled
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={orgPolicy.ownSimFallbackEnabled} onChange={(e) => setOrgPolicy({ ...orgPolicy, ownSimFallbackEnabled: e.target.checked })} />
                Own SIM fallback
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={orgPolicy.paidSmsFallbackEnabled} onChange={(e) => setOrgPolicy({ ...orgPolicy, paidSmsFallbackEnabled: e.target.checked })} />
                Paid SMS fallback
              </label>
            </div>
            <div style={{ marginTop: 12 }}>
              <button type="submit" disabled={savingOrgPolicy}>{savingOrgPolicy ? 'Saving…' : 'Save audited org policy'}</button>
            </div>
          </form>
        )}
      </div>

      {/* Write-Only Server-Side Secrets */}
      <form className="card" onSubmit={(e) => void saveProviders(e)}>
        <h3>Server-Side Provider Credentials (Encrypted, Write-Only)</h3>
        <p className="muted">
          Secrets are encrypted at rest on the backend and are never returned to browsers, mobile apps, or logs. Leave any secret blank to preserve its current stored value.
        </p>

        {providers && (
          <div className="row" style={{ marginBottom: 12 }}>
            <span className={`badge ${providers.whatsapp.phoneNumberIdSet ? 'ok' : 'warn'}`}>
              Phone Number ID: {providers.whatsapp.phoneNumberIdSet ? 'Configured' : 'Not set'}
            </span>
            <span className={`badge ${providers.whatsapp.hasAccessToken ? 'ok' : 'warn'}`}>
              WA Access Token: {providers.whatsapp.hasAccessToken ? 'Configured' : 'Not set'}
            </span>
            <span className={`badge ${providers.whatsapp.hasAppSecret ? 'ok' : 'warn'}`}>
              WA App Secret: {providers.whatsapp.hasAppSecret ? 'Configured' : 'Not set'}
            </span>
            <span className={`badge ${providers.whatsapp.hasWebhookVerifyToken ? 'ok' : 'warn'}`}>
              Verify Token: {providers.whatsapp.hasWebhookVerifyToken ? 'Configured' : 'Not set'}
            </span>
            <span className={`badge ${providers.paidSms.hasApiKey ? 'ok' : 'warn'}`}>
              Paid SMS Key: {providers.paidSms.hasApiKey ? 'Configured' : 'Not set'}
            </span>
          </div>
        )}

        <div className="grid">
          <div>
            <label htmlFor="wa-phone-id">Meta Phone Number ID</label>
            <input id="wa-phone-id" value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} placeholder="Leave blank to keep existing" />
          </div>
          <div>
            <label htmlFor="wa-waba-id">WhatsApp Business Account ID</label>
            <input id="wa-waba-id" value={wabaId} onChange={(e) => setWabaId(e.target.value)} placeholder="Leave blank to keep existing" />
          </div>
          <div>
            <label htmlFor="wa-ver">Graph API Version</label>
            <input id="wa-ver" value={graphVersion} onChange={(e) => setGraphVersion(e.target.value)} />
          </div>
          <div>
            <label htmlFor="wa-tpl">Approved Auth Template Name</label>
            <input id="wa-tpl" value={authTemplateName} onChange={(e) => setAuthTemplateName(e.target.value)} placeholder="e.g. alo_otp_auth" />
          </div>
          <div>
            <label htmlFor="wa-lang">Auth Template Language</label>
            <input id="wa-lang" value={authTemplateLang} onChange={(e) => setAuthTemplateLang(e.target.value)} />
          </div>
          <div>
            <label htmlFor="wa-token">Meta Access Token (write-only)</label>
            <input id="wa-token" type="password" autoComplete="new-password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} placeholder="••••••••" />
          </div>
          <div>
            <label htmlFor="wa-secret">Meta App Secret (write-only)</label>
            <input id="wa-secret" type="password" autoComplete="new-password" value={appSecret} onChange={(e) => setAppSecret(e.target.value)} placeholder="••••••••" />
          </div>
          <div>
            <label htmlFor="wa-verify">Webhook Verify Token (write-only)</label>
            <input id="wa-verify" type="password" autoComplete="new-password" value={verifyToken} onChange={(e) => setVerifyToken(e.target.value)} placeholder="••••••••" />
          </div>
        </div>

        <hr style={{ border: 0, borderTop: '1px solid var(--alo-border)', margin: '18px 0' }} />

        <div className="row" style={{ marginBottom: 10 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={paidSmsEnabled} onChange={(e) => setPaidSmsEnabled(e.target.checked)} />
            Enable global Paid SMS fallback provider (external HTTPS only)
          </label>
        </div>
        <div className="grid">
          <div>
            <label htmlFor="ps-url">Paid SMS Provider HTTPS URL</label>
            <input id="ps-url" type="url" value={paidSmsUrl} onChange={(e) => setPaidSmsUrl(e.target.value)} placeholder="https://api.provider.example/sms" />
          </div>
          <div>
            <label htmlFor="ps-sender">Paid SMS Sender ID</label>
            <input id="ps-sender" value={paidSmsSenderId} onChange={(e) => setPaidSmsSenderId(e.target.value)} placeholder="ALOLABS" />
          </div>
          <div>
            <label htmlFor="ps-key">Paid SMS API Key (write-only)</label>
            <input id="ps-key" type="password" autoComplete="new-password" value={paidSmsApiKey} onChange={(e) => setPaidSmsApiKey(e.target.value)} placeholder="••••••••" />
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <button type="submit" disabled={savingProviders}>{savingProviders ? 'Encrypting & saving…' : 'Save provider settings'}</button>
        </div>
      </form>
    </div>
  );
}
