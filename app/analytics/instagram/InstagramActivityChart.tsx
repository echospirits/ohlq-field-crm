'use client';

import { Fragment, useState } from 'react';
import type { InstagramActivityPoint } from '../../../lib/instagramAccountSummary';
import { formatDateOnly } from '../../../lib/dateTime';

const metrics = [
  { id: 'views', label: 'Views' },
  { id: 'interactions', label: 'Interactions' },
] as const;
const number = new Intl.NumberFormat('en-US');
const average = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const axisNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const shortDate = { month: 'numeric', day: 'numeric' } as const;
const detailDate = { month: 'short', day: 'numeric' } as const;
const plotWidth = 1000;
const plotHeight = 240;

function pointDate(point: InstagramActivityPoint) {
  const start = formatDateOnly(point.start, detailDate);
  return point.start === point.end ? start : `${start} – ${formatDateOnly(point.end, detailDate)}`;
}

export function InstagramActivityChart({ points }: { points: InstagramActivityPoint[] }) {
  const [metricId, setMetricId] = useState<typeof metrics[number]['id']>('views');
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const label = metrics.find(metric => metric.id === metricId)?.label ?? 'Views';
  const averages = points.map(point => {
    const value = point[metricId];
    return value === null ? null : value / point.days;
  });
  const lastDataIndex = averages.reduce<number>((last, value, index) => value === null ? last : index, -1);
  const selectedIndex = activeIndex ?? lastDataIndex;
  const selected = points[selectedIndex];
  const selectedTotal = selected?.[metricId] ?? null;
  const highest = Math.max(1, ...averages.map(value => value ?? 0));
  const order = 10 ** Math.floor(Math.log10(highest / 4));
  const tickStep = ([1, 2, 2.5, 5, 10].find(multiple => multiple * order >= highest / 4) ?? 10) * order;
  const maximum = tickStep * 4;
  const xFor = (index: number) => (index + 0.5) / points.length * plotWidth;
  const yFor = (value: number) => plotHeight * (1 - value / maximum);
  const segments: Array<Array<{ x: number; y: number }>> = [];
  let segment: Array<{ x: number; y: number }> = [];
  averages.forEach((value, index) => {
    if (value === null) {
      if (segment.length) segments.push(segment);
      segment = [];
    } else {
      segment.push({ x: xFor(index), y: yFor(value) });
    }
  });
  if (segment.length) segments.push(segment);

  return <section className="card instagram-activity-panel" aria-labelledby="instagram-activity-title">
    <header className="instagram-panel-header">
      <div>
        <h3 id="instagram-activity-title">Account activity</h3>
        <p className="muted">{label} per day</p>
      </div>
      <div className="instagram-segments" role="group" aria-label="Activity metric">
        {metrics.map(metric => <button
          key={metric.id}
          type="button"
          aria-pressed={metric.id === metricId}
          onClick={() => { setMetricId(metric.id); setActiveIndex(null); }}
        >
          {metric.label}
        </button>)}
      </div>
    </header>

    {lastDataIndex < 0 ? <p className="muted instagram-chart-empty">Meta hasn’t returned {label.toLowerCase()} for this period.</p> : <>
      <div className="instagram-chart">
        <div className="instagram-chart-y" aria-hidden="true">
          {[4, 3, 2, 1, 0].map(tick => <span key={tick}>{axisNumber.format(tick * tickStep)}</span>)}
        </div>
        <div className="instagram-chart-plot">
          <div className="instagram-chart-grid" aria-hidden="true"><i /><i /><i /><i /><i /></div>
          <svg viewBox={`0 0 ${plotWidth} ${plotHeight}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
            {segments.map(pointsInSegment => {
              const first = pointsInSegment[0];
              const last = pointsInSegment[pointsInSegment.length - 1];
              const line = pointsInSegment.map(({ x, y }) => `${x},${y}`).join(' ');
              return <Fragment key={first.x}>
                <polygon className="instagram-chart-area" points={`${first.x},${plotHeight} ${line} ${last.x},${plotHeight}`} />
                <polyline className="instagram-chart-line" vectorEffect="non-scaling-stroke" points={line} />
              </Fragment>;
            })}
          </svg>
          <div className="instagram-chart-targets">
            {points.map((point, index) => {
              const value = averages[index];
              const title = `${pointDate(point)}: ${value === null ? 'unavailable' : `${average.format(value)} ${label.toLowerCase()} per day`}`;
              return <button
                key={point.start}
                type="button"
                aria-label={title}
                aria-pressed={index === selectedIndex}
                onFocus={() => setActiveIndex(index)}
                onPointerEnter={() => setActiveIndex(index)}
                onClick={() => setActiveIndex(index)}
              >
                {value === null ? null : <span
                  className="instagram-chart-point"
                  style={{ top: `${yFor(value) / plotHeight * 100}%` }}
                  aria-hidden="true"
                />}
              </button>;
            })}
          </div>
        </div>
        <div className="instagram-chart-x" aria-hidden="true">
          {points.map(point => <span key={point.start}>{formatDateOnly(point.end, shortDate)}</span>)}
        </div>
      </div>
      {selected ? <p className="instagram-chart-readout">
        <span>{pointDate(selected)}</span>
        <strong>{selectedTotal === null ? 'Unavailable' : `${number.format(selectedTotal)} ${label.toLowerCase()}`}</strong>
        {selectedTotal !== null && selected.days > 1 ? <span className="muted">· {average.format(selectedTotal / selected.days)} per day</span> : null}
      </p> : null}
    </>}
  </section>;
}
