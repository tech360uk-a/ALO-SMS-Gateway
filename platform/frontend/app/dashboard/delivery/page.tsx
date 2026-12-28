'use client';

import { useEffect, useState } from 'react';
import { apiGet, apiPatch } from '@/lib/api';
import { ErrorBox, SuccessBox, formatTime, statusBadge } from '@/lib/ui';
import { MonthlySavingsChart } from '@/components/MonthlySavingsChart';
import { OtpDeliverySimulatorCard } from '@/components/OtpDeliverySimulatorCard';
import { WhatsAppTemplatesSection } from '@/components/WhatsAppTemplatesSection';

export default function DeliveryCenterPage() {
  const [analytics, setAnalytics] = useState<any>(null);
  const [policy, setPolicy] = useState<any>(null);
  const [draft, setDraft] = useState<any>({});
  const [recipients, setRecipients] = useState<any[]>([]);
  const [filters, setFilters] = useState({ campaignId: '', recipient: '', messageType: '', channel: '', from: '', to: '' });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      Object.entries(filters).forEach(([key, value]) => { if (value) qs.set(key, value); });
      const [report, settings, channelRows] = await Promise.all([
        apiGet<any>(`/v1/delivery/analytics${qs.size ? `?${qs}` : ''}`),
        apiGet<any>('/v1/delivery/policy'),
        apiGet<any[]>('/v1/delivery/recipients'),
      ]);
      setAnalytics(report);
      setPolicy(settings);
      setDraft(settings);
      setRecipients(channelRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load delivery center');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function savePolicy() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiPatch<any>('/v1/delivery/policy', draft);
      setPolicy(updated);
      setDraft(updated);
      setNotice('Delivery policy saved. The change was written to the audit log.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save policy');
    } finally {
      setBusy(false);
    }
  }

  async function updateRecipient(row: any, patch: Record<string, unknown>) {
    setError(null);
    setNotice(null);
    try {
      const updated = await apiPatch<any>(`/v1/delivery/recipients/${row.id}`, patch);
      setRecipients((current) => current.map((item) => item.id === row.id ? { ...item, ...updated } : item));
      setNotice('Recipient channel preferences updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update recipient');
    }
  }

  const totals = analytics?.totals;
  const rate = analytics ? `${Math.round(analytics.whatsappDeliveryRate * 100)}%` : '—';

  return (
    <>
      <h2>Smart delivery & cost control</h2>
      <p className="muted">WhatsApp is attempted first only with verified eligibility and consent. Provider acceptance is not delivery. Paid SMS is disabled by default.</p>
      <ErrorBox error={error} />
      <SuccessBox message={notice} />

      <div className="grid">
        <div className="card"><div className="muted">WhatsApp messages</div><div className="stat">{totals?.whatsappMessages ?? '—'}</div></div>
        <div className="card"><div className="muted">WhatsApp OTP success / failure</div><div className="stat">{totals?.whatsappOtpSuccess ?? '—'} / {totals?.whatsappOtpFailure ?? '—'}</div></div>
        <div className="card"><div className="muted">WhatsApp delivery rate</div><div className="stat">{rate}</div></div>
        <div className="card"><div className="muted">Own SIM attempts</div><div className="stat">{totals?.ownSimSms ?? '—'}</div></div>
        <div className="card"><div className="muted">Paid SMS attempts</div><div className="stat">{totals?.paidSms ?? '—'}</div></div>
        <div className="card"><div className="muted">Estimated SMS cost avoided</div><div className="stat">{analytics ? `${(analytics.estimatedSmsCostAvoidedCents / 100).toFixed(2)}` : '—'}</div><div className="muted">Currency units; based on configured unit cost</div></div>
      </div>

      <MonthlySavingsChart
        data={analytics?.monthlySavingsByChannel ?? []}
        paidSmsUnitCostCents={analytics?.paidSmsUnitCostCents ?? policy?.paidSmsUnitCostCents ?? 0}
        totalWhatsAppAvoidedCents={analytics?.whatsappAvoidedCostCents ?? 0}
        totalOwnSimAvoidedCents={analytics?.ownSimAvoidedCostCents ?? 0}
        totalPaidSmsSpendCents={analytics?.actualPaidSmsCostCents ?? 0}
      />

      <OtpDeliverySimulatorCard policy={policy} />

      <WhatsAppTemplatesSection mode="tenant" />

      <div className="card">
        <h3>Filters</h3>
        <div className="row">
          <input aria-label="Campaign ID" placeholder="Campaign ID" value={filters.campaignId} onChange={(e) => setFilters({ ...filters, campaignId: e.target.value })} />
          <input aria-label="Recipient" placeholder="Recipient phone" value={filters.recipient} onChange={(e) => setFilters({ ...filters, recipient: e.target.value })} />
          <select aria-label="Message type" value={filters.messageType} onChange={(e) => setFilters({ ...filters, messageType: e.target.value })}>
            <option value="">All message types</option>{['SMS', 'OTP', 'NOTIFICATION', 'CAMPAIGN', 'MARKETING'].map((value) => <option key={value}>{value}</option>)}
          </select>
          <select aria-label="Channel" value={filters.channel} onChange={(e) => setFilters({ ...filters, channel: e.target.value })}>
            <option value="">All channels</option>{['WHATSAPP', 'OWN_SIM', 'PAID_SMS'].map((value) => <option key={value}>{value}</option>)}
          </select>
          <input aria-label="From date" type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
          <input aria-label="To date" type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
          <button className="secondary" disabled={busy} onClick={() => void load()}>Apply / refresh</button>
        </div>
      </div>

      <div className="card">
        <h3>Organization channel policy</h3>
        <div className="row">
          {[
            ['whatsappEnabled', 'WhatsApp first'], ['ownSimEnabled', 'Own SIM gateway'],
            ['paidSmsEnabled', 'Paid SMS fallback'], ['smsFallbackAllowed', 'Allow SMS fallback'],
            ['allowUnknownFallback', 'Allow fallback after unknown status (risky)'],
          ].map(([key, label]) => (
            <label key={key} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={Boolean(draft[key])} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} />{label}
            </label>
          ))}
        </div>
        <div className="row">
          <label>Fallback timeout (seconds)<input type="number" min={30} max={3600} value={draft.fallbackTimeoutSeconds ?? 300} onChange={(e) => setDraft({ ...draft, fallbackTimeoutSeconds: Number(e.target.value) })} /></label>
          <label>Maximum fallback attempts<input type="number" min={1} max={5} value={draft.maxDeliveryAttempts ?? 2} onChange={(e) => setDraft({ ...draft, maxDeliveryAttempts: Number(e.target.value) })} /></label>
          <label>WhatsApp template<input value={draft.whatsappTemplateName ?? ''} placeholder="approved_template_name" onChange={(e) => setDraft({ ...draft, whatsappTemplateName: e.target.value })} /></label>
          <label>Template language<input value={draft.whatsappTemplateLanguage ?? 'en'} onChange={(e) => setDraft({ ...draft, whatsappTemplateLanguage: e.target.value })} /></label>
          <label>Paid SMS unit cost (cents)<input type="number" min={0} value={draft.paidSmsUnitCostCents ?? 0} onChange={(e) => setDraft({ ...draft, paidSmsUnitCostCents: Number(e.target.value) })} /></label>
          <label>Channel priority<select value={draft.channelPriority ?? 'WHATSAPP,OWN_SIM,PAID_SMS'} onChange={(e) => setDraft({ ...draft, channelPriority: e.target.value })}>
            <option value="WHATSAPP,OWN_SIM,PAID_SMS">WhatsApp → own SIM → paid SMS</option>
            <option value="WHATSAPP,OWN_SIM">WhatsApp → own SIM</option>
            <option value="WHATSAPP,PAID_SMS">WhatsApp → paid SMS</option>
            <option value="WHATSAPP">WhatsApp only</option>
          </select></label>
          <button disabled={busy} onClick={() => void savePolicy()}>Save policy</button>
        </div>
        <p className="muted">Unknown-status fallback is off by default to reduce duplicate charges. Reconciliation must happen before any such fallback.</p>
      </div>

      <div className="card">
        <h3>Recipient channel preferences</h3>
        {recipients.length === 0 ? <p className="muted">No recipient channel records yet.</p> : (
          <table><thead><tr><th>Recipient</th><th>WhatsApp eligible / opt-in</th><th>Marketing opt-in</th><th>SMS fallback</th><th>Last channel</th><th>Actions</th></tr></thead>
            <tbody>{recipients.map((row) => <tr key={row.id}>
              <td className="mono">{row.phone}</td>
              <td>{row.whatsappEligible ? 'eligible' : 'not verified'} / {row.whatsappOptIn ? 'opted in' : 'opted out'}</td>
              <td>{row.marketingOptIn ? 'opted in' : 'not opted in'}</td>
              <td>{row.smsFallbackAllowed ? 'allowed' : 'disabled'}</td>
              <td>{row.lastSuccessfulChannel ?? '—'}</td>
              <td><div className="row">
                <button className="secondary" onClick={() => void updateRecipient(row, { whatsappOptIn: !row.whatsappOptIn })}>{row.whatsappOptIn ? 'Revoke WhatsApp' : 'Allow WhatsApp'}</button>
                <button className="secondary" onClick={() => void updateRecipient(row, { smsFallbackAllowed: !row.smsFallbackAllowed })}>{row.smsFallbackAllowed ? 'Disable SMS fallback' : 'Allow SMS fallback'}</button>
                <button className="secondary" onClick={() => void updateRecipient(row, { marketingOptIn: !row.marketingOptIn })}>{row.marketingOptIn ? 'Revoke marketing' : 'Allow marketing'}</button>
                <select aria-label={`Preferred channel for ${row.phone}`} value={row.preferredChannel ?? ''} onChange={(e) => void updateRecipient(row, { preferredChannel: e.target.value || null })}>
                  <option value="">No channel preference</option>
                  <option value="WHATSAPP">WhatsApp</option><option value="OWN_SIM">Own SIM</option><option value="PAID_SMS">Paid SMS</option>
                </select>
              </div></td>
            </tr>)}</tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3>Delivery history</h3>
        {analytics?.history?.length ? <table><thead><tr><th>Created</th><th>Recipient</th><th>Type</th><th>Status</th><th>Channel attempts</th><th>Fallback reason</th></tr></thead>
          <tbody>{analytics.history.map((row: any) => <tr key={row.id}>
            <td>{formatTime(row.createdAt)}</td><td className="mono">{row.recipient}</td><td>{row.messageType}</td><td>{statusBadge(row.status)}</td>
            <td>{row.attempts.map((attempt: any) => <div key={`${attempt.channel}-${attempt.status}`}>{attempt.channel}: {attempt.status} {attempt.costCents ? `· ${attempt.costCents} cents` : ''}</div>)}</td>
            <td className="muted">{row.fallbackReason ?? '—'}</td>
          </tr>)}</tbody>
        </table> : <p className="muted">No delivery history matches these filters.</p>}
      </div>
    </>
  );
}
