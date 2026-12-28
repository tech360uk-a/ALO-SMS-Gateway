'use client';

import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface MonthlyChannelSavingsRow {
  month: string;
  whatsappAvoidedCents: number;
  ownSimAvoidedCents: number;
  paidSmsSpendCents: number;
  whatsappCostCents?: number;
  totalAvoidedCents: number;
  whatsappDeliveries: number;
  ownSimDeliveries: number;
  paidSmsDeliveries: number;
}

interface Props {
  data: MonthlyChannelSavingsRow[];
  paidSmsUnitCostCents: number;
  totalWhatsAppAvoidedCents: number;
  totalOwnSimAvoidedCents: number;
  totalPaidSmsSpendCents: number;
}

type ChartMode = 'stacked_savings' | 'savings_vs_spend';

function formatMonthLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  if (Number.isNaN(dt.getTime())) return month;
  return dt.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function formatMoney(cents: number): string {
  return (cents / 100).toFixed(2);
}

interface TooltipPayloadEntry {
  dataKey?: string;
  name?: string;
  value?: number;
  color?: string;
  payload?: {
    label: string;
    whatsappDeliveries: number;
    ownSimDeliveries: number;
    paidSmsDeliveries: number;
    totalAvoidedUsd: number;
  };
}

function SavingsTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: TooltipPayloadEntry[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const meta = payload[0]?.payload;
  return (
    <div className="savings-tooltip" role="status">
      <div className="savings-tooltip-title">{meta?.label ?? ''}</div>
      {payload.map((entry) => (
        <div key={String(entry.dataKey)} className="savings-tooltip-row">
          <span className="savings-tooltip-dot" style={{ background: entry.color }} aria-hidden="true" />
          <span>{entry.name}</span>
          <strong className="mono tabular-nums">{Number(entry.value ?? 0).toFixed(2)}</strong>
        </div>
      ))}
      {meta && (
        <div className="savings-tooltip-meta">
          Deliveries — WhatsApp: {meta.whatsappDeliveries}, Own SIM: {meta.ownSimDeliveries}, Paid SMS: {meta.paidSmsDeliveries}
        </div>
      )}
    </div>
  );
}

export function MonthlySavingsChart({
  data,
  paidSmsUnitCostCents,
  totalWhatsAppAvoidedCents,
  totalOwnSimAvoidedCents,
  totalPaidSmsSpendCents,
}: Props) {
  const [chartMode, setChartMode] = useState<ChartMode>('stacked_savings');

  const chartRows = useMemo(
    () =>
      (Array.isArray(data) ? data : []).map((row) => ({
        month: row.month,
        label: formatMonthLabel(row.month),
        whatsappAvoidedUsd: Number((row.whatsappAvoidedCents / 100).toFixed(4)),
        ownSimAvoidedUsd: Number((row.ownSimAvoidedCents / 100).toFixed(4)),
        paidSmsSpendUsd: Number((row.paidSmsSpendCents / 100).toFixed(4)),
        totalAvoidedUsd: Number((row.totalAvoidedCents / 100).toFixed(4)),
        whatsappDeliveries: row.whatsappDeliveries,
        ownSimDeliveries: row.ownSimDeliveries,
        paidSmsDeliveries: row.paidSmsDeliveries,
      })),
    [data],
  );

  const combinedAvoidedCents = totalWhatsAppAvoidedCents + totalOwnSimAvoidedCents;

  return (
    <section className="card" aria-labelledby="monthly-savings-heading">
      <div className="savings-header">
        <div>
          <h3 id="monthly-savings-heading">Monthly estimated SMS cost savings by channel</h3>
          <p className="muted" style={{ margin: '2px 0 0' }}>
            Calculated from confirmed non-paid deliveries × configured paid SMS unit cost ({formatMoney(paidSmsUnitCostCents)} currency units / segment).
          </p>
        </div>
        <div className="row" role="group" aria-label="Chart display mode">
          <button
            type="button"
            className={chartMode === 'stacked_savings' ? 'btn' : 'secondary'}
            aria-pressed={chartMode === 'stacked_savings'}
            onClick={() => setChartMode('stacked_savings')}
          >
            Stacked savings
          </button>
          <button
            type="button"
            className={chartMode === 'savings_vs_spend' ? 'btn' : 'secondary'}
            aria-pressed={chartMode === 'savings_vs_spend'}
            onClick={() => setChartMode('savings_vs_spend')}
          >
            Savings vs paid spend
          </button>
        </div>
      </div>

      <div className="savings-summary-grid">
        <div className="savings-summary-tile">
          <div className="muted">WhatsApp savings</div>
          <div className="savings-summary-value tabular-nums tone-ok">
            {formatMoney(totalWhatsAppAvoidedCents)}
          </div>
        </div>
        <div className="savings-summary-tile">
          <div className="muted">Own SIM savings</div>
          <div className="savings-summary-value tabular-nums tone-info">
            {formatMoney(totalOwnSimAvoidedCents)}
          </div>
        </div>
        <div className="savings-summary-tile">
          <div className="muted">Total avoided</div>
          <div className="savings-summary-value tabular-nums">
            {formatMoney(combinedAvoidedCents)}
          </div>
        </div>
        <div className="savings-summary-tile">
          <div className="muted">Paid SMS spend</div>
          <div className="savings-summary-value tabular-nums tone-warn">
            {formatMoney(totalPaidSmsSpendCents)}
          </div>
        </div>
      </div>

      {paidSmsUnitCostCents === 0 && (
        <div className="savings-note" role="note">
          Unit cost is currently <strong>0 cents</strong>. Set <em>Paid SMS unit cost (cents)</em> in Organization channel policy below to calculate monetary savings.
        </div>
      )}

      {chartRows.length === 0 ? (
        <div className="savings-empty">
          <strong>No monthly delivery savings data yet.</strong>
          <span className="muted">
            Once WhatsApp, Own SIM, or Paid SMS deliveries are recorded for the selected filters, monthly channel savings appear automatically here.
          </span>
        </div>
      ) : (
        <>
          <figure className="savings-chart-wrap" aria-label="Bar chart of monthly estimated SMS cost savings by channel">
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={chartRows} margin={{ top: 12, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--alo-border)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--alo-text-muted)', fontSize: 12 }}
                  axisLine={{ stroke: 'var(--alo-border)' }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: 'var(--alo-text-muted)', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `${Number(v).toFixed(2)}`}
                />
                <Tooltip content={<SavingsTooltip />} cursor={{ fill: 'var(--alo-surface-elevated)', opacity: 0.65 }} />
                <Legend wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                {chartMode === 'stacked_savings' ? (
                  <>
                    <Bar
                      dataKey="whatsappAvoidedUsd"
                      name="WhatsApp avoided"
                      stackId="savings"
                      fill="var(--alo-success)"
                      radius={[0, 0, 0, 0]}
                    />
                    <Bar
                      dataKey="ownSimAvoidedUsd"
                      name="Own SIM avoided"
                      stackId="savings"
                      fill="var(--alo-primary)"
                      radius={[6, 6, 0, 0]}
                    />
                  </>
                ) : (
                  <>
                    <Bar
                      dataKey="totalAvoidedUsd"
                      name="Total SMS cost avoided"
                      fill="var(--alo-success)"
                      radius={[6, 6, 0, 0]}
                    />
                    <Bar
                      dataKey="paidSmsSpendUsd"
                      name="Paid SMS spend"
                      fill="var(--alo-accent)"
                      radius={[6, 6, 0, 0]}
                    />
                  </>
                )}
              </BarChart>
            </ResponsiveContainer>
          </figure>

          <details className="savings-table-details">
            <summary>View monthly breakdown table</summary>
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th>WhatsApp avoided</th>
                  <th>Own SIM avoided</th>
                  <th>Total avoided</th>
                  <th>Paid SMS spend</th>
                  <th>Deliveries (WA / SIM / Paid)</th>
                </tr>
              </thead>
              <tbody>
                {chartRows.map((row) => (
                  <tr key={row.month}>
                    <td className="mono">{row.month}</td>
                    <td className="tabular-nums">{row.whatsappAvoidedUsd.toFixed(2)}</td>
                    <td className="tabular-nums">{row.ownSimAvoidedUsd.toFixed(2)}</td>
                    <td className="tabular-nums"><strong>{row.totalAvoidedUsd.toFixed(2)}</strong></td>
                    <td className="tabular-nums">{row.paidSmsSpendUsd.toFixed(2)}</td>
                    <td className="muted tabular-nums">
                      {row.whatsappDeliveries} / {row.ownSimDeliveries} / {row.paidSmsDeliveries}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
