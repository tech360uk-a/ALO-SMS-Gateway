'use client';

import { useState } from 'react';
import { apiGet, apiPatch } from '@/lib/api';
import { ErrorBox, SuccessBox } from '@/lib/ui';
import { WhatsAppTemplatesSection } from '@/components/WhatsAppTemplatesSection';

export default function AdminDeliveryPage() {
  const [organizationId, setOrganizationId] = useState('');
  const [policy, setPolicy] = useState<any>(null);
  const [draft, setDraft] = useState<any>({});
  const [report, setReport] = useState<any>(null);
  const [integration, setIntegration] = useState<any>(null);
  const [secretInput, setSecretInput] = useState({ accessToken: '', webhookSecret: '', webhookVerifyToken: '' });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    if (!organizationId.trim()) { setError('Enter an organization ID.'); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      const id = encodeURIComponent(organizationId.trim());
      const [settings, analytics, whatsapp] = await Promise.all([
        apiGet<any>(`/v1/admin/delivery/policy/${id}`),
        apiGet<any>(`/v1/admin/delivery/analytics/${id}`),
        apiGet<any>('/v1/admin/delivery/whatsapp'),
      ]);
      setPolicy(settings); setDraft(settings); setReport(analytics); setIntegration(whatsapp);
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed to load administration data'); }
    finally { setBusy(false); }
  }

  async function savePolicy() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const id = encodeURIComponent(organizationId.trim());
      const updated = await apiPatch<any>(`/v1/admin/delivery/policy/${id}`, draft);
      setPolicy(updated); setDraft(updated);
      setNotice('Super Admin policy change saved and audited.');
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed to save policy'); }
    finally { setBusy(false); }
  }

  async function saveIntegration() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const updated = await apiPatch<any>('/v1/admin/delivery/whatsapp', {
        ...integration,
        accessToken: secretInput.accessToken || undefined,
        webhookSecret: secretInput.webhookSecret || undefined,
        webhookVerifyToken: secretInput.webhookVerifyToken || undefined,
        phoneNumberId: integration.phoneNumberId,
        businessAccountId: integration.businessAccountId,
        apiVersion: integration.apiVersion,
        isActive: integration.isActive,
      });
      setIntegration(updated);
      setSecretInput({ accessToken: '', webhookSecret: '', webhookVerifyToken: '' });
      setNotice('WhatsApp integration settings saved. Secret values were not returned.');
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed to save integration'); }
    finally { setBusy(false); }
  }

  return <>
    <h2>Delivery administration</h2>
    <p className="muted">Super Admin changes are tenant-scoped and audited. WhatsApp credentials are server-side only.</p>
    <ErrorBox error={error} /><SuccessBox message={notice} />
    <div className="card"><div className="row">
      <input aria-label="Organization ID" placeholder="Organization ID" value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} />
      <button disabled={busy} onClick={() => void load()}>Load organization</button>
    </div></div>

    {policy && <div className="card"><h3>Organization policy</h3><div className="row">
      {['whatsappEnabled', 'ownSimEnabled', 'paidSmsEnabled', 'smsFallbackAllowed', 'allowUnknownFallback'].map((key) => <label key={key}><input type="checkbox" checked={Boolean(draft[key])} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} />{key}</label>)}
      <label>Timeout seconds<input type="number" value={draft.fallbackTimeoutSeconds ?? 300} onChange={(e) => setDraft({ ...draft, fallbackTimeoutSeconds: Number(e.target.value) })} /></label>
      <label>Max attempts<input type="number" value={draft.maxDeliveryAttempts ?? 2} onChange={(e) => setDraft({ ...draft, maxDeliveryAttempts: Number(e.target.value) })} /></label>
      <label>Template<input value={draft.whatsappTemplateName ?? ''} onChange={(e) => setDraft({ ...draft, whatsappTemplateName: e.target.value })} /></label>
      <label>Unit cost cents<input type="number" value={draft.paidSmsUnitCostCents ?? 0} onChange={(e) => setDraft({ ...draft, paidSmsUnitCostCents: Number(e.target.value) })} /></label>
      <label>Channel priority<select value={draft.channelPriority ?? 'WHATSAPP,OWN_SIM,PAID_SMS'} onChange={(e) => setDraft({ ...draft, channelPriority: e.target.value })}>
        <option value="WHATSAPP,OWN_SIM,PAID_SMS">WhatsApp → own SIM → paid SMS</option>
        <option value="WHATSAPP,OWN_SIM">WhatsApp → own SIM</option>
        <option value="WHATSAPP,PAID_SMS">WhatsApp → paid SMS</option>
        <option value="WHATSAPP">WhatsApp only</option>
      </select></label>
      <button disabled={busy} onClick={() => void savePolicy()}>Save audited policy</button>
    </div></div>}

    {report && <div className="card"><h3>Channel report</h3><div className="grid">
      <div><div className="muted">WhatsApp</div><div className="stat">{report.totals.whatsappMessages}</div></div>
      <div><div className="muted">Own SIM</div><div className="stat">{report.totals.ownSimSms}</div></div>
      <div><div className="muted">Paid SMS</div><div className="stat">{report.totals.paidSms}</div></div>
      <div><div className="muted">Estimated avoided cost (cents)</div><div className="stat">{report.estimatedSmsCostAvoidedCents}</div></div>
    </div><p className="muted">OTP success/failure: {report.totals.whatsappOtpSuccess}/{report.totals.whatsappOtpFailure}. Delivery rate: {Math.round(report.whatsappDeliveryRate * 100)}%.</p></div>}

    {integration && <div className="card"><h3>Official WhatsApp Cloud API</h3>
      <p className="muted">Live delivery is BLOCKED until official credentials, business-account approval, templates, webhook configuration, and real provider tests are complete.</p>
      <div className="row">
        <label>Phone number ID<input value={integration.phoneNumberId ?? ''} onChange={(e) => setIntegration({ ...integration, phoneNumberId: e.target.value })} /></label>
        <label>Business account ID<input value={integration.businessAccountId ?? ''} onChange={(e) => setIntegration({ ...integration, businessAccountId: e.target.value })} /></label>
        <label>Graph API version<input value={integration.apiVersion ?? 'v21.0'} onChange={(e) => setIntegration({ ...integration, apiVersion: e.target.value })} /></label>
        <label>Access token (write only)<input type="password" autoComplete="new-password" value={secretInput.accessToken} onChange={(e) => setSecretInput({ ...secretInput, accessToken: e.target.value })} placeholder={integration.hasAccessToken ? 'Configured; enter to rotate' : ''} /></label>
        <label>Meta app secret / webhook HMAC secret (write only)<input type="password" autoComplete="new-password" value={secretInput.webhookSecret} onChange={(e) => setSecretInput({ ...secretInput, webhookSecret: e.target.value })} placeholder={integration.hasWebhookSecret ? 'Configured; enter to rotate' : ''} /></label>
        <label>Webhook verify token (write only)<input type="password" autoComplete="new-password" value={secretInput.webhookVerifyToken} onChange={(e) => setSecretInput({ ...secretInput, webhookVerifyToken: e.target.value })} placeholder={integration.hasWebhookVerifyToken ? 'Configured; enter to rotate' : ''} /></label>
        <label><input type="checkbox" checked={Boolean(integration.isActive)} onChange={(e) => setIntegration({ ...integration, isActive: e.target.checked })} />Active</label>
        <button disabled={busy} onClick={() => void saveIntegration()}>Save encrypted settings</button>
      </div>
    </div>}

    <WhatsAppTemplatesSection mode="admin" organizationId={organizationId.trim() || undefined} />
  </>;
}
