'use client';

import { Fragment, useState } from 'react';
import { formatDateOnly } from '../../lib/dateTime';
import { dashboardNumber } from './AnalyticsDashboard';

const shortDate = { month: 'numeric', day: 'numeric' } as const;
const longDate = { month: 'short', day: 'numeric', year: 'numeric' } as const;
const axisNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const width = 1000;
const height = 240;

export type AnalyticsChartPeriod = { start: string; end: string };
type ChartSeries = { label: string; values: Array<number | null>; forecast?: boolean };
const dateLabel = ({ start, end }: AnalyticsChartPeriod) => start === end
  ? formatDateOnly(start, longDate)
  : `${formatDateOnly(start, shortDate)} – ${formatDateOnly(end, longDate)}`;

export function AnalyticsTrendChart({ title, description, periods, series }: {
  title: string;
  description: string;
  periods: AnalyticsChartPeriod[];
  series: ChartSeries[];
}) {
  const [active, setActive] = useState<number | null>(null);
  const values = series.flatMap(line => line.values);
  const lastAvailable = periods.reduce((last, _, index) => series.some(line => line.values[index] != null) ? index : last, -1);
  const selected = active !== null && periods[active] ? active : lastAvailable;
  const low = Math.min(0, ...values.map(value => value ?? 0));
  const high = Math.max(low === 0 ? 1 : 0, ...values.map(value => value ?? 0));
  const interval = (high - low) / 4;
  const order = 10 ** Math.floor(Math.log10(interval));
  const step = ([1, 2, 2.5, 5, 10].find(multiple => multiple * order >= interval) ?? 10) * order;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  const x = (index: number) => (index + 0.5) / periods.length * width;
  const y = (value: number) => height * (max - value) / (max - min);
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => max - index * step);
  const dateStep = Math.max(1, Math.ceil(periods.length / 6));

  return <section className="card dashboard-panel dashboard-trend" aria-label={title}>
    <header className="dashboard-panel-heading">
      <div><h2>{title}</h2><p className="muted">{description}</p></div>
      {series.length > 1 ? <ul className="dashboard-chart-legend" aria-label="Chart series">
        {series.map((line, index) => <li key={line.label} data-series={index} data-forecast={line.forecast}><i aria-hidden="true" />{line.label}</li>)}
      </ul> : null}
    </header>
    {lastAvailable < 0 ? <p className="muted dashboard-chart-empty">No trend values are available for this period.</p> : <>
      <div className="dashboard-chart">
        <div className="dashboard-chart-y" aria-hidden="true">
          {ticks.map((tick, index) => <span key={index} style={{ top: `${y(tick) / height * 100}%` }}>{axisNumber.format(tick)}</span>)}
        </div>
        <div className="dashboard-chart-plot">
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
            {ticks.map((tick, index) => <line key={index} className={tick === 0 ? 'dashboard-chart-zero' : 'dashboard-chart-gridline'} x1="0" x2={width} y1={y(tick)} y2={y(tick)} vectorEffect="non-scaling-stroke" />)}
            {series.map((line, seriesIndex) => {
              const segments: Array<Array<{ x: number; y: number }>> = [];
              let segment: Array<{ x: number; y: number }> = [];
              line.values.forEach((value, index) => {
                if (value === null) {
                  if (segment.length) segments.push(segment);
                  segment = [];
                } else segment.push({ x: x(index), y: y(value) });
              });
              if (segment.length) segments.push(segment);
              return <g key={line.label} data-series={seriesIndex} data-forecast={line.forecast}>
                {segments.map(group => {
                  const first = group[0];
                  const last = group[group.length - 1];
                  const path = group.map(point => `${point.x},${point.y}`).join(' ');
                  return <Fragment key={first.x}>
                    {!line.forecast && seriesIndex === 0 && group.length > 1 ? <polygon className="dashboard-chart-area" points={`${first.x},${y(0)} ${path} ${last.x},${y(0)}`} /> : null}
                    <polyline className="dashboard-chart-line" vectorEffect="non-scaling-stroke" points={path} />
                  </Fragment>;
                })}
              </g>;
            })}
          </svg>
          <div className="dashboard-chart-targets" style={{ gridTemplateColumns: `repeat(${periods.length}, minmax(0, 1fr))` }}>
            {periods.map((period, index) => {
              const label = series.map(line => `${line.label}: ${dashboardNumber(line.values[index] ?? null)}`).join(', ');
              return <button key={period.start} type="button" aria-label={`${dateLabel(period)}. ${label}`}
                aria-pressed={index === selected} onFocus={() => setActive(index)} onPointerEnter={() => setActive(index)} onClick={() => setActive(index)}>
                {series.map((line, seriesIndex) => {
                  const value = line.values[index];
                  return value == null ? null : <span key={line.label} className="dashboard-chart-point" data-series={seriesIndex} data-forecast={line.forecast} style={{ top: `${y(value) / height * 100}%` }} aria-hidden="true" />;
                })}
              </button>;
            })}
          </div>
        </div>
        <div className="dashboard-chart-x" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${periods.length}, minmax(0, 1fr))` }}>
          {periods.map((period, index) => <span key={period.start}>{index % dateStep === 0 ? formatDateOnly(period.end, shortDate) : ''}</span>)}
        </div>
      </div>
      {periods[selected] ? <div className="dashboard-chart-readout">
        <span>{dateLabel(periods[selected])}</span>
        {series.map((line, index) => <strong key={line.label} data-series={index}>{line.label} {dashboardNumber(line.values[selected] ?? null)}</strong>)}
      </div> : null}
    </>}
  </section>;
}
