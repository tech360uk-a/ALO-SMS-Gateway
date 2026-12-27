'use client';

import { useEffect, useState } from 'react';
import { apiDelete, apiGet, apiPatch, apiPost, getOrgId } from '@/lib/api';
import { ErrorBox, SuccessBox, useMe } from '@/lib/ui';

export default function SettingsPage() {
  const { me } = useMe();
  const orgId = getOrgId() ?? me?.organizations?.[0]?.id ?? '';
  const [orgName, setOrgName] = useState('');
  const [lowBatteryThreshold, setLowBatteryThreshold] = useState(20);
  const [members, setMembers] = useState<any[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('MEMBER');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function load() {
    if (!orgId) return;
    try {
      const [org, mem] = await Promise.all([
        apiGet<any>(`/v1/organizations/${orgId}`),
        apiGet<any[]>(`/v1/organizations/${orgId}/members`),
      ]);
      setOrgName(org.name ?? '');
      setLowBatteryThreshold(
        typeof org.lowBatteryThreshold === 'number'
          ? Math.min(50, Math.max(5, Math.round(org.lowBatteryThreshold)))
          : 20,
      );
      setMembers(mem);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    }
  }

  useEffect(() => { void load(); }, [orgId]);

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

  async function saveBatteryPreferences(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setSuccess(null);
    const parsed = Math.round(Number(lowBatteryThreshold));
    if (!Number.isInteger(parsed) || parsed < 5 || parsed > 50) {
      setError('Low battery warning threshold must be between 5% and 50%.');
      return;
    }
    try {
      const updated = await apiPatch<any>(`/v1/organizations/${orgId}`, {
        lowBatteryThreshold: parsed,
      });
      setLowBatteryThreshold(updated?.lowBatteryThreshold ?? parsed);
      setSuccess(`Low battery warning threshold saved (${parsed}%).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences');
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

      <form className="card" onSubmit={saveBatteryPreferences}>
        <h3>Device alert preferences</h3>
        <p className="muted">
          Connected gateway devices running on battery below this threshold are flagged with a Low Battery warning on the dashboard overview.
        </p>
        <label htmlFor="lowbattery">Low battery warning threshold (%)</label>
        <div className="row" style={{ gap: 12, marginTop: 6 }}>
          <input
            id="lowbattery-range"
            type="range"
            min={5}
            max={50}
            step={1}
            value={lowBatteryThreshold}
            aria-label="Low battery warning threshold slider"
            onChange={(e) => setLowBatteryThreshold(Number(e.target.value))}
            style={{ flex: 1, padding: 0 }}
          />
          <input
            id="lowbattery"
            type="number"
            min={5}
            max={50}
            step={1}
            required
            value={lowBatteryThreshold}
            onChange={(e) => setLowBatteryThreshold(Number(e.target.value))}
            style={{ width: 92 }}
          />
        </div>
        <div className="muted" style={{ marginTop: 6 }}>
          Valid range: 5% – 50% (current: <strong className="tabular-nums">{lowBatteryThreshold}%</strong>)
        </div>
        <div style={{ marginTop: 12 }}><button type="submit">Save threshold</button></div>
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
