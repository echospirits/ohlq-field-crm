import Link from 'next/link';
import type { ReactNode } from 'react';

const tones = ['copper', 'patina', 'blue', 'violet'] as const;
const formatNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const formatPercent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
export const dashboardNumber = (value: number | null) => value === null ? 'Unavailable' : formatNumber.format(value);

export type DashboardMetric = {
  label: string;
  value: string | number;
  note?: ReactNode;
  href?: string;
};

export function DashboardMetrics({ label, metrics }: { label: string; metrics: DashboardMetric[] }) {
  return <dl className="dashboard-metrics" aria-label={label}>
    {metrics.map((metric, index) => <div className="dashboard-metric" data-tone={tones[index % tones.length]} key={metric.label}>
      <dt>{metric.label}</dt>
      <dd className="dashboard-metric-value">
        {metric.href ? <Link href={metric.href} aria-label={`${metric.label}: ${metric.value}`}>{metric.value} <span aria-hidden="true">›</span></Link> : <strong>{metric.value}</strong>}
      </dd>
      {metric.note ? <dd className="dashboard-metric-note">{metric.note}</dd> : null}
    </div>)}
  </dl>;
}

type BreakdownItem = { label: string; value: number | null; note?: string; key?: string };
export function DashboardBreakdown({ title, items, totalLabel, share = true }: {
  title: string;
  items: BreakdownItem[];
  totalLabel: string;
  share?: boolean;
}) {
  const total = items.reduce((sum, item) => sum + (item.value ?? 0), 0);
  const showShares = share && items.length <= tones.length && total > 0 && items.every(item => item.value !== null && item.value >= 0);
  let end = 0;
  const stops = showShares ? items.map((item, index) => {
    const start = end;
    end += (item.value ?? 0) / total * 100;
    return `var(--dashboard-${tones[index % tones.length]}) ${start}% ${end}%`;
  }) : [];
  const maximum = Math.max(1, ...items.map(item => Math.abs(item.value ?? 0)));

  return <section className="card dashboard-panel dashboard-breakdown" aria-label={title}>
    <header className="dashboard-panel-heading"><h2>{title}</h2></header>
    {showShares ? <div className="dashboard-ring">
      <div className="dashboard-ring-track" style={{ background: `conic-gradient(${stops.join(', ')})` }} aria-hidden="true" />
      <div className="dashboard-ring-label"><strong>{dashboardNumber(total)}</strong><span>{totalLabel}</span></div>
    </div> : null}
    {items.length ? <dl className="dashboard-breakdown-list">
      {items.map((item, index) => <div className="dashboard-breakdown-item" data-tone={tones[index % tones.length]} key={item.key ?? item.label}>
        <dt>{item.label}{item.note ? <small className="dashboard-breakdown-note">{item.note}</small> : null}</dt>
        <dd>{dashboardNumber(item.value)}{showShares ? <small>{formatPercent.format((item.value ?? 0) / total)}</small> : null}</dd>
        {item.value !== null ? <dd className="dashboard-breakdown-track" aria-hidden="true">
          <i style={{ width: `${Math.abs(item.value) / (showShares ? total : maximum) * 100}%` }} />
        </dd> : null}
      </div>)}
    </dl> : <p className="muted dashboard-chart-empty">No values are available for this selection.</p>}
  </section>;
}
