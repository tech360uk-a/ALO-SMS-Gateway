'use client';

import { useEffect, useState } from 'react';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, getOrgId } from '@/lib/api';
import { ErrorBox, SuccessBox, formatTime, useMe } from '@/lib/ui';

interface AlertPreferencesResponse {
  lowBatteryThreshold: number;
  lowBatteryAlertsEnabled: boolean;
  alertViaEmail: boolean;
  alertViaWhatsapp: boolean;
  alertEmails: string[];
  alertWhatsappNumbers: string[];
  cooldownMinutes: number;
  whatsappTemplateName: string | null;
  whatsappTemplateLanguage: string;
  adminMemberEmails: string[];
  whatsappConfigured: boolean;
  updatedAt: string | null;
  isDefault: boolean;
}

function splitListInput(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export default function SettingsPage() {
  const { me } = useMe();
  const orgId = getOrgId() ?? me?.organizations?.[0]?.id ?? '';
  const [orgName, setOrgName] = useState('');
  const [members, setMembers] = useState<any[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('MEMBER');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Low-battery notification preferences state
  const [lowBatteryThreshold, setLowBatteryThreshold] = useState(20);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [alertViaEmail, setAlertViaEmail] = useState(true);
  const [alertViaWhatsapp, setAlertViaWhatsapp] = useState(false);
  const [alertEmailsText, setAlertEmailsText] = useState('');
  const [alertWhatsappText, setAlertWhatsappText] = useState('');
  const [cooldownMinutes, setCooldownMinutes] = useState(60);
  const [waTemplateName, setWaTemplateName] = useState('');
  const [waTemplateLang, setWaTemplateLang] = useState('en_US');
  const [adminMemberEmails, setAdminMemberEmails] = useState<string[]>([]);
  const [whatsappConfigured, setWhatsappConfigured] = useState(false);
  const [prefsMeta, setPrefsMeta] = useState<{ isDefault: boolean; updatedAt: string | null }>({
    isDefault: true,
    updatedAt: null,
  });
  const [prefsLoading, setPrefsLoading] = useState(false);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [prefsReadOnly, setPrefsReadOnly] = useState(false);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [prefsSuccess, setPrefsSuccess] = useState<string | null>(null);

  function applyPreferences(prefs: AlertPreferencesResponse) {
    setLowBatteryThreshold(
      typeof prefs.lowBatteryThreshold === 'number'
        ? Math.min(50, Math.max(5, Math.round(prefs.lowBatteryThreshold)))
        : 20,
    );
    setAlertsEnabled(Boolean(prefs.lowBatteryAlertsEnabled));
    setAlertViaEmail(Boolean(prefs.alertViaEmail));
    setAlertViaWhatsapp(Boolean(prefs.alertViaWhatsapp));
    setAlertEmailsText((prefs.alertEmails ?? []).join('\n'));
    setAlertWhatsappText((prefs.alertWhatsappNumbers ?? []).join('\n'));
    setCooldownMinutes(
      typeof prefs.cooldownMinutes === 'number'
        ? Math.min(1440, Math.max(15, Math.round(prefs.cooldownMinutes)))
        : 60,
    );
    setWaTemplateName(prefs.whatsappTemplateName ?? '');
    setWaTemplateLang(prefs.whatsappTemplateLanguage || 'en_US');
    setAdminMemberEmails(prefs.adminMemberEmails ?? []);
    setWhatsappConfigured(Boolean(prefs.whatsappConfigured));
    setPrefsMeta({
      isDefault: Boolean(prefs.isDefault),
      updatedAt: prefs.updatedAt ?? null,
    });
  }

  async function load() {
    if (!orgId) return;
    setPrefsLoading(true);
    try {
      const [org, mem, prefs] = await Promise.all([
        apiGet<any>(`/v1/organizations/${orgId}`),
        apiGet<any[]>(`/v1/organizations/${orgId}/members`),
        apiGet<AlertPreferencesResponse>('/v1/notifications/preferences').catch(() => null),
      ]);
      setOrgName(org.name ?? '');
      setMembers(mem);
      if (prefs) {
        applyPreferences(prefs);
        setPrefsError(null);
        setPrefsReadOnly(false);
      } else if (typeof org.lowBatteryThreshold === 'number') {
        setLowBatteryThreshold(Math.min(50, Math.max(5, Math.round(org.lowBatteryThreshold))));
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    } finally {
      setPrefsLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [orgId]);

  async function saveOrg(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setSuccess(null);
    try {
      await apiPatch(`/v1/organizations/${orgId}`, { name: orgName });
      setSuccess('Organization renamed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    }
  }

  async function saveNotificationPreferences(e: React.FormEvent) {
    e.preventDefault();
    setPrefsError(null);
    setPrefsSuccess(null);

    const parsedThreshold = Math.round(Number(lowBatteryThreshold));
    if (!Number.isInteger(parsedThreshold) || parsedThreshold < 5 || parsedThreshold > 50) {
      setPrefsError('Low battery threshold must be between 5% and 50%.');
      return;
    }

    const parsedCooldown = Math.round(Number(cooldownMinutes));
    if (!Number.isInteger(parsedCooldown) || parsedCooldown < 15 || parsedCooldown > 1440) {
      setPrefsError('Alert cooldown must be between 15 and 1440 minutes.');
      return;
    }

    const alertEmails = splitListInput(alertEmailsText);
    const alertWhatsappNumbers = splitListInput(alertWhatsappText);

    if (alertsEnabled && !alertViaEmail && !alertViaWhatsapp) {
      setPrefsError('Select at least one alert channel (Email or WhatsApp) when alerts are enabled.');
      return;
    }
    if (alertsEnabled && alertViaWhatsapp && alertWhatsappNumbers.length === 0) {
      setPrefsError('Add at least one WhatsApp recipient number (E.164 format) when WhatsApp alerts are enabled.');
      return;
    }

    setPrefsSaving(true);
    try {
      const updated = await apiPatch<AlertPreferencesResponse>('/v1/notifications/preferences', {
        lowBatteryThreshold: parsedThreshold,
        lowBatteryAlertsEnabled: alertsEnabled,
        alertViaEmail,
        alertViaWhatsapp,
        alertEmails,
        alertWhatsappNumbers,
        cooldownMinutes: parsedCooldown,
        whatsappTemplateName: waTemplateName.trim() || null,
        whatsappTemplateLanguage: waTemplateLang.trim() || 'en_US',
      });
      applyPreferences(updated);
      setPrefsSuccess(
        alertsEnabled
          ? `Notification preferences saved. Admins will be alerted when a device drops below ${parsedThreshold}% battery.`
          : `Threshold saved (${parsedThreshold}%). Automated low-battery alerts are currently disabled.`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setPrefsReadOnly(true);
        setPrefsError('Only organization Owners and Admins can modify notification preferences.');
      } else {
        setPrefsError(err instanceof Error ? err.message : 'Failed to save notification preferences');
      }
    } finally {
      setPrefsSaving(false);
    }
  }

  async function addMember(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setSuccess(null);
    try {
      await apiPost(`/v1/organizations/${orgId}/members`, { email, role });
      setEmail('');
      setSuccess('Member added/updated. They can now sign in and select this organization.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed (user must register first)');
    }
  }

  async function removeMember(userId: string) {
    setError(null);
    try {
      await apiDelete(`/v1/organizations/${orgId}/members/${userId}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remove failed');
    }
  }

  return (
    <>
      <h2>Settings & members</h2>
      <ErrorBox error={error} />
      <SuccessBox message={success} />

      <form className="card" onSubmit={saveOrg}>
        <h3>Organization</h3>
        <label htmlFor="orgname">Name</label>
        <input id="orgname" required value={orgName} onChange={(e) => setOrgName(e.target.value)} />
        <div style={{ marginTop: 12 }}><button type="submit">Save</button></div>
      </form>

      <form className="card" onSubmit={saveNotificationPreferences}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <div>
            <h3 style={{ margin: 0 }}>Low-battery notification preferences</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Alert administrators via Email or WhatsApp whenever a non-charging gateway device reports battery below the configured threshold.
              {prefsMeta.isDefault ? ' Using default preferences.' : ` Last updated: ${formatTime(prefsMeta.updatedAt)}.`}
            </p>
          </div>
          <span className={`badge ${alertsEnabled ? 'ok' : ''}`}>
            {alertsEnabled ? 'Alerts active' : 'Alerts off'}
          </span>
        </div>

        <ErrorBox error={prefsError} />
        <SuccessBox message={prefsSuccess} />

        {prefsReadOnly && (
          <p className="muted" style={{ marginTop: 8 }}>
            Read-only access: ask an organization Owner or Admin to update battery alert preferences.
          </p>
        )}

        <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 14, color: 'var(--alo-text)', fontWeight: 600 }}>
          <input
            id="alerts-enabled"
            type="checkbox"
            style={{ width: 'auto' }}
            disabled={prefsLoading || prefsSaving || prefsReadOnly}
            checked={alertsEnabled}
            onChange={(e) => {
              setAlertsEnabled(e.target.checked);
              setPrefsSuccess(null);
            }}
          />
          <span>Enable automated low-battery alerts</span>
        </label>

        <div className="grid" style={{ marginTop: 10 }}>
          <div>
            <label htmlFor="lowbattery">Low battery threshold (%)</label>
            <div className="row" style={{ gap: 10, marginTop: 4, alignItems: 'center' }}>
              <input
                id="lowbattery-range"
                type="range"
                min={5}
                max={50}
                step={1}
                disabled={prefsLoading || prefsSaving || prefsReadOnly}
                value={lowBatteryThreshold}
                aria-label="Low battery warning threshold slider"
                onChange={(e) => {
                  setLowBatteryThreshold(Number(e.target.value));
                  setPrefsSuccess(null);
                }}
                style={{ flex: 1, padding: 0 }}
              />
              <input
                id="lowbattery"
                type="number"
                min={5}
                max={50}
                step={1}
                required
                disabled={prefsLoading || prefsSaving || prefsReadOnly}
                value={lowBatteryThreshold}
                onChange={(e) => {
                  setLowBatteryThreshold(Number(e.target.value));
                  setPrefsSuccess(null);
                }}
                style={{ width: 84 }}
              />
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              5% – 50% (also drives overview dashboard Low Battery warnings).
            </div>
          </div>

          <div>
            <label htmlFor="alert-cooldown">Cooldown between repeat alerts (minutes)</label>
            <input
              id="alert-cooldown"
              type="number"
              min={15}
              max={1440}
              step={5}
              required
              disabled={prefsLoading || prefsSaving || prefsReadOnly}
              value={cooldownMinutes}
              onChange={(e) => {
                setCooldownMinutes(Number(e.target.value));
                setPrefsSuccess(null);
              }}
            />
            <div className="muted" style={{ marginTop: 4 }}>
              15 – 1440 min. Resets automatically when charging or +5% above threshold.
            </div>
          </div>
        </div>

        <div className="grid" style={{ marginTop: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--alo-radius-md)',
              background: 'var(--alo-surface-elevated)',
              border: '1px solid var(--alo-border)',
            }}
          >
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0, color: 'var(--alo-text)', fontWeight: 600 }}>
              <input
                id="alert-via-email"
                type="checkbox"
                style={{ width: 'auto' }}
                disabled={prefsLoading || prefsSaving || prefsReadOnly}
                checked={alertViaEmail}
                onChange={(e) => {
                  setAlertViaEmail(e.target.checked);
                  setPrefsSuccess(null);
                }}
              />
              <span>Email alerts</span>
            </label>
            <label htmlFor="alert-emails">Custom recipient emails (optional)</label>
            <textarea
              id="alert-emails"
              placeholder={'ops@example.com\nadmin@example.com'}
              disabled={prefsLoading || prefsSaving || prefsReadOnly || !alertViaEmail}
              value={alertEmailsText}
              onChange={(e) => {
                setAlertEmailsText(e.target.value);
                setPrefsSuccess(null);
              }}
              style={{ minHeight: 72 }}
            />
            <div className="muted" style={{ marginTop: 4 }}>
              One per line or comma-separated (max 10). When empty, alerts go to organization Owners &amp; Admins
              {adminMemberEmails.length > 0 ? `: ${adminMemberEmails.join(', ')}` : '.'}
            </div>
          </div>

          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--alo-radius-md)',
              background: 'var(--alo-surface-elevated)',
              border: '1px solid var(--alo-border)',
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: 0, color: 'var(--alo-text)', fontWeight: 600 }}>
                <input
                  id="alert-via-whatsapp"
                  type="checkbox"
                  style={{ width: 'auto' }}
                  disabled={prefsLoading || prefsSaving || prefsReadOnly}
                  checked={alertViaWhatsapp}
                  onChange={(e) => {
                    setAlertViaWhatsapp(e.target.checked);
                    setPrefsSuccess(null);
                  }}
                />
                <span>WhatsApp alerts</span>
              </label>
              <span className={`badge ${whatsappConfigured ? 'ok' : 'warn'}`}>
                {whatsappConfigured ? 'Cloud API ready' : 'Not configured'}
              </span>
            </div>
            <label htmlFor="alert-whatsapp-numbers">Recipient WhatsApp numbers (E.164)</label>
            <textarea
              id="alert-whatsapp-numbers"
              placeholder={'+8801711000101\n+8801811000202'}
              disabled={prefsLoading || prefsSaving || prefsReadOnly || !alertViaWhatsapp}
              value={alertWhatsappText}
              onChange={(e) => {
                setAlertWhatsappText(e.target.value);
                setPrefsSuccess(null);
              }}
              style={{ minHeight: 72 }}
            />
            <div className="grid" style={{ marginTop: 8, gridTemplateColumns: '2fr 1fr', gap: 8 }}>
              <div>
                <label htmlFor="alert-wa-template" style={{ marginTop: 4 }}>Meta template name (optional)</label>
                <input
                  id="alert-wa-template"
                  placeholder="alo_low_battery_alert"
                  disabled={prefsLoading || prefsSaving || prefsReadOnly || !alertViaWhatsapp}
                  value={waTemplateName}
                  onChange={(e) => {
                    setWaTemplateName(e.target.value);
                    setPrefsSuccess(null);
                  }}
                />
              </div>
              <div>
                <label htmlFor="alert-wa-lang" style={{ marginTop: 4 }}>Language</label>
                <input
                  id="alert-wa-lang"
                  placeholder="en_US"
                  disabled={prefsLoading || prefsSaving || prefsReadOnly || !alertViaWhatsapp}
                  value={waTemplateLang}
                  onChange={(e) => {
                    setWaTemplateLang(e.target.value);
                    setPrefsSuccess(null);
                  }}
                />
              </div>
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              Required outside a 24h service window. Body params: <span className="mono">{'{{1}}'}</span> device,{' '}
              <span className="mono">{'{{2}}'}</span> battery, <span className="mono">{'{{3}}'}</span> threshold.
              {!whatsappConfigured && ' Configure WhatsApp credentials in Admin → Delivery administration.'}
            </div>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <button type="submit" disabled={prefsLoading || prefsSaving || prefsReadOnly}>
            {prefsSaving ? 'Saving…' : 'Save notification preferences'}
          </button>
        </div>
      </form>

      <form className="card" onSubmit={addMember}>
        <h3>Add or update member</h3>
        <p className="muted">The member must already have a registered account with that email.</p>
        <label htmlFor="memail">Member email</label>
        <input id="memail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <label htmlFor="mrole">Role</label>
        <select id="mrole" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="MEMBER">Member</option>
          <option value="ADMIN">Admin</option>
          <option value="OWNER">Owner</option>
        </select>
        <div style={{ marginTop: 12 }}><button type="submit">Add member</button></div>
      </form>

      <div className="card">
        <h3>Members</h3>
        {members.length === 0 ? <p className="muted">No members loaded.</p> : (
          <table>
            <thead><tr><th>Email</th><th>Name</th><th>Role</th><th></th></tr></thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id}>
                  <td>{m.user?.email}</td>
                  <td>{m.user?.name ?? '—'}</td>
                  <td>{m.role}</td>
                  <td><button className="danger" onClick={() => void removeMember(m.userId)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
