'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiGet, apiPost, getOrgId } from '@/lib/api';
import { AnimatedNumber, ErrorBox, SuccessBox, formatTime, useMe } from '@/lib/ui';
import { downloadCsv } from '@/lib/csv';

interface Usage {
  smsCount: number; emailCount: number; otpCount: number; apiRequests: number;
  monthlyQuotaRemaining: number; monthlyQuota: number; plan: string;
  lowBatteryThreshold?: number;
}

const PIPELINE_STAGES: Array<{
  key: string;
  label: string;
  description: string;
  tone: 'ok' | 'info' | 'warn' | 'bad';
}> = [
  { key: 'ACCEPTED', label: 'Accepted', description: 'Ingested by API', tone: 'info' },
  { key: 'QUEUED', label: 'Queued', description: 'Waiting for device', tone: 'warn' },
  { key: 'ASSIGNED', label: 'Assigned', description: 'Claimed by phone', tone: 'info' },
  { key: 'SENDING', label: 'Sending', description: 'Submitting to SIM', tone: 'info' },
  { key: 'SENT', label: 'Sent', description: 'Carrier accepted', tone: 'info' },
  { key: 'DELIVERED', label: 'Delivered', description: 'Confirmed receipt', tone: 'ok' },
  { key: 'UNKNOWN', label: 'Unknown', description: 'Unconfirmed status', tone: 'warn' },
  { key: 'FAILED', label: 'Failed', description: 'Carrier / send error', tone: 'bad' },
];

export default function OverviewPage() {
  const { me } = useMe();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [stats, setStats] = useState<Array<{ status: string; _count: { _all: number } }>>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [testingDeviceId, setTestingDeviceId] = useState<string | null>(null);
  const [webhookNotice, setWebhookNotice] = useState<{ kind: 'ok' | 'warn'; text: string } | null>(null);

  const activeOrgId = getOrgId() ?? me?.organizations?.[0]?.id ?? null;
  const activeMembershipRole = me?.organizations?.find((org) => org.id === activeOrgId)?.role;
  const canTestBatteryWebhook =
    me?.role === 'SUPER_ADMIN' || activeMembershipRole === 'OWNER' || activeMembershipRole === 'ADMIN';

  useEffect(() => {
    (async () => {
      try {
        const [u, s, d] = await Promise.all([
          apiGet<Usage>('/v1/usage'),
          apiGet<any[]>('/v1/messages/stats'),
          apiGet<any[]>('/v1/devices'),
        ]);
        setUsage(u); setStats(s); setDevices(d);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load overview');
      }
    })();
  }, []);

  const byStatus = new Map<string, number>();
  for (const row of stats) byStatus.set(row.status, row._count?._all ?? 0);
  const totalPipeline = PIPELINE_STAGES.reduce((sum, stage) => sum + (byStatus.get(stage.key) ?? 0), 0);
  const online = devices.filter((d) => d.status === 'ACTIVE').length;
  const lowBatteryThreshold =
    typeof usage?.lowBatteryThreshold === 'number'
      ? Math.min(50, Math.max(5, Math.round(usage.lowBatteryThreshold)))
      : 20;
  const reportingDevices = devices.filter((d) => typeof d.batteryPercent === 'number');
  const fleetAvgBattery = reportingDevices.length
    ? Math.round(
        reportingDevices.reduce((sum, d) => sum + d.batteryPercent, 0) / reportingDevices.length,
      )
    : null;
  const chargingCount = reportingDevices.filter((d) => d.isCharging === true).length;
  const lowBatteryCount = reportingDevices.filter(
    (d) => d.isCharging !== true && d.batteryPercent < lowBatteryThreshold,
  ).length;
  const awaitingTelemetryCount = devices.length - reportingDevices.length;

  function exportBatteryTelemetryCsv() {
    const exportedAt = new Date().toISOString();
    const headers = [
      'Device ID',
      'Device Name',
      'Status',
      'Battery %',
      'Charging',
      'Low Battery Warning',
      'Warning Threshold %',
      'Network Type',
      'Signal dBm',
      'Queue Depth',
      'Last Heartbeat',
      'Exported At',
    ];
    const rows = devices.map((device) => {
      const hasBattery = typeof device.batteryPercent === 'number';
      const isCharging = device.isCharging === true;
      const isLow = hasBattery && !isCharging && device.batteryPercent < lowBatteryThreshold;
      return [
        device.id ?? '',
        device.name ?? '',
        device.status ?? '',
        hasBattery ? device.batteryPercent : '',
        hasBattery ? (isCharging ? 'Yes' : 'No') : '',
        hasBattery ? (isLow ? 'Yes' : 'No') : 'No Telemetry',
        lowBatteryThreshold,
        device.networkType ?? '',
        device.signalDbm ?? '',
        device.queueDepth ?? '',
        device.lastHeartbeatAt ?? '',
        exportedAt,
      ];
    });
    const stamp = exportedAt.slice(0, 10);
    downloadCsv(`alo-battery-telemetry-${stamp}.csv`, headers, rows);
  }

  async function handleTestBatteryWebhook(device: any) {
    if (!device?.id || testingDeviceId) return;
    setTestingDeviceId(device.id);
    setWebhookNotice(null);
    setError(null);
    try {
      const res = await apiPost<{
        ok: boolean;
        queuedCount: number;
        message: string;
      }>(`/v1/devices/${encodeURIComponent(device.id)}/test-battery-webhook`, {});
      setWebhookNotice({
        kind: res.queuedCount > 0 ? 'ok' : 'warn',
        text: res.message,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch test battery webhook');
    } finally {
      setTestingDeviceId(null);
    }
  }

  return (
    <>
      <h2>Overview</h2>
      <ErrorBox error={error} />
      <div className="grid">
        <div className="card"><div className="muted">Plan</div><div className="stat">{usage?.plan ?? '—'}</div></div>
        <div className="card">
          <div className="muted">SMS this month</div>
          <div className="stat">
            {usage ? <><AnimatedNumber value={usage.smsCount} /> / <AnimatedNumber value={usage.monthlyQuota} /></> : '—'}
          </div>
        </div>
        <div className="card">
          <div className="muted">Quota remaining</div>
          <div className="stat">{usage ? <AnimatedNumber value={usage.monthlyQuotaRemaining} /> : '—'}</div>
        </div>
        <div className="card">
          <div className="muted">Active devices</div>
          <div className="stat">
            {devices.length ? <><AnimatedNumber value={online} /> / <AnimatedNumber value={devices.length} /></> : <AnimatedNumber value={0} />}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="pipeline-header">
          <h3 style={{ margin: 0 }}>Message pipeline</h3>
          <div className="pipeline-total">
            Total tracked: <strong><AnimatedNumber value={totalPipeline} /></strong>
          </div>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          Accepted → Queued → Assigned → Sending → Sent → Delivered (confirmed) ·
          Unknown = delivery unconfirmed (never auto-resent blindly) · Failed
        </p>
        <div className="pipeline-grid" role="list" aria-label="Message pipeline status counts">
          {PIPELINE_STAGES.map((stage) => {
            const count = byStatus.get(stage.key) ?? 0;
            const share = totalPipeline > 0 ? Math.round((count / totalPipeline) * 100) : 0;
            return (
              <div
                key={stage.key}
                className={`pipeline-card tone-${stage.tone}`}
                role="listitem"
              >
                <div className="pipeline-card-top">
                  <span className="pipeline-stage">{stage.label}</span>
                  <span className="pipeline-dot" aria-hidden="true" />
                </div>
                <div className="pipeline-count">
                  <AnimatedNumber value={count} />
                </div>
                <div className="pipeline-bar" aria-hidden="true">
                  <div className="pipeline-bar-fill" style={{ width: `${share}%` }} />
                </div>
                <div className="pipeline-meta">
                  <span>{stage.description}</span>
                  <span className="tabular-nums">{share}%</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="card">
        <div className="pipeline-header">
          <h3 style={{ margin: 0 }}>Battery &amp; charging monitor</h3>
          <div className="row" style={{ gap: 10 }}>
            <div className="pipeline-total">
              Reporting: <strong><AnimatedNumber value={reportingDevices.length} /> / <AnimatedNumber value={devices.length} /></strong>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={exportBatteryTelemetryCsv}
              disabled={devices.length === 0}
            >
              Export CSV
            </button>
          </div>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          Live battery level, charging state, and last heartbeat telemetry reported by each Android gateway device.{' '}
          Low warning threshold: <strong>{lowBatteryThreshold}%</strong>{' '}
          (<Link href="/dashboard/settings">configure</Link>).
        </p>
        {webhookNotice?.kind === 'ok' && <SuccessBox message={webhookNotice.text} />}
        {webhookNotice?.kind === 'warn' && (
          <div className="muted" style={{ marginTop: 8, padding: '8px 12px', border: '1px solid var(--alo-warning-border)', borderRadius: 8 }}>
            {webhookNotice.text} <Link href="/dashboard/webhooks">Open Webhooks</Link>
          </div>
        )}

        <div className="battery-summary-grid">
          <div className="battery-summary-tile">
            <div className="muted">Fleet average</div>
            <div className="battery-summary-value">
              {fleetAvgBattery !== null ? <><AnimatedNumber value={fleetAvgBattery} />%</> : '—'}
            </div>
          </div>
          <div className="battery-summary-tile">
            <div className="muted">Charging</div>
            <div className="battery-summary-value" style={{ color: 'var(--ok)' }}>
              <AnimatedNumber value={chargingCount} />
            </div>
          </div>
          <div className="battery-summary-tile">
            <div className="muted">Low (&lt;{lowBatteryThreshold}%)</div>
            <div
              className="battery-summary-value"
              style={{ color: lowBatteryCount > 0 ? 'var(--danger)' : 'var(--text)' }}
            >
              <AnimatedNumber value={lowBatteryCount} />
            </div>
          </div>
          <div className="battery-summary-tile">
            <div className="muted">No telemetry</div>
            <div
              className="battery-summary-value"
              style={{ color: awaitingTelemetryCount > 0 ? 'var(--warn)' : 'var(--text)' }}
            >
              <AnimatedNumber value={awaitingTelemetryCount} />
            </div>
          </div>
        </div>

        {devices.length === 0 ? (
          <p className="muted" style={{ marginTop: 14, marginBottom: 0 }}>
            No gateway devices paired yet. Pair an Android device via QR code to monitor battery and charging telemetry.
          </p>
        ) : (
          <div className="battery-list" role="list" aria-label="Device battery telemetry">
            {devices.map((device) => {
              const hasBattery = typeof device.batteryPercent === 'number';
              const percent = hasBattery ? Math.min(100, Math.max(0, device.batteryPercent)) : 0;
              const isCharging = device.isCharging === true;
              const isLow = hasBattery && !isCharging && percent < lowBatteryThreshold;
              const warnBand = Math.min(90, Math.max(lowBatteryThreshold + 20, 50));
              const tone = !hasBattery
                ? 'muted'
                : isCharging
                  ? 'ok'
                  : isLow
                    ? 'bad'
                    : percent < warnBand
                      ? 'warn'
                      : 'ok';
              const badgeCls = !hasBattery
                ? 'warn'
                : isCharging
                  ? 'ok'
                  : isLow
                    ? 'bad'
                    : percent < warnBand
                      ? 'warn'
                      : 'ok';
              const statusText = !hasBattery
                ? 'No Telemetry'
                : isCharging
                  ? 'Charging'
                  : isLow
                    ? 'Low Battery'
                    : 'On Battery';

              return (
                <div
                  key={device.id}
                  className={`battery-device-card tone-${tone}`}
                  role="listitem"
                >
                  <div className="battery-device-head">
                    <div>
                      <div className="battery-device-name">{device.name || 'Android Gateway'}</div>
                      <div className="battery-device-id mono">{device.id}</div>
                    </div>
                    <span className={`badge ${badgeCls}`}>{statusText}</span>
                  </div>

                  <div className="battery-reading-row">
                    <div className={`battery-percent tone-${tone}`}>
                      {hasBattery ? <><AnimatedNumber value={percent} />%</> : '—'}
                    </div>
                    <span className="muted">
                      {device.networkType || (hasBattery ? 'Network unknown' : 'Awaiting heartbeat')}
                    </span>
                  </div>

                  <div className="battery-meter" aria-hidden="true">
                    <div
                      className={`battery-meter-fill tone-${tone}`}
                      style={{ width: hasBattery ? `${percent}%` : '0%' }}
                    />
                  </div>

                  <div className="battery-device-meta">
                    <span>
                      {hasBattery
                        ? (isCharging ? 'External power connected' : 'Running on battery')
                        : 'No battery heartbeat received yet'}
                    </span>
                    <span className="tabular-nums">
                      {formatTime(device.lastHeartbeatAt)}
                    </span>
                  </div>
                  {isLow && canTestBatteryWebhook && (
                    <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="secondary"
                        style={{ minHeight: 36, fontSize: 12 }}
                        aria-label={`Test low-battery webhook dispatch for ${device.name || 'Android Gateway'}`}
                        disabled={testingDeviceId !== null}
                        onClick={() => void handleTestBatteryWebhook(device)}
                      >
                        {testingDeviceId === device.id ? 'Dispatching…' : 'Test webhook alert'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card">
        <h3>Quick actions</h3>
        <div className="row">
          <Link className="btn" href="/dashboard/messages/new">Send SMS</Link>
          <Link className="btn" href="/dashboard/pair">Pair a device</Link>
          <Link className="btn" href="/dashboard/campaigns">New campaign</Link>
          <Link className="btn" href="/dashboard/api-keys">Create API key</Link>
        </div>
        {devices.length === 0 && (
          <p className="muted" style={{ marginTop: 12 }}>
            No devices yet. Install the ALO Gateway Android app and pair it with a QR code to start sending real SMS from a physical SIM.
          </p>
        )}
      </div>
    </>
  );
}
