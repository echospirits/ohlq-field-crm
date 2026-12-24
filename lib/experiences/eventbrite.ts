import { z } from 'zod';
import { inside, periods, plan, type Kind, type Revenue, type Session, type Span } from './model';

const series = new Map<string, Kind>([
  ['764916374467', 'byob'],
  ['513424726177', 'tour'],
  ['1982288185324', 'private'],
  ['1232891825639', 'private'],
]);
export const echoEventbriteOrg = '551913042549';
const id = z.string().regex(/^\d+$/);
const integer = z.number().int().nonnegative().safe();
const time = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
const listing = z.object({
  id,
  series_id: id.nullish(),
  name: z.object({ text: z.string().nullish() }),
  is_series_parent: z.boolean().nullish(),
  status: z.string(),
  start: z.object({ local: time, timezone: z.string() }),
  end: z.object({ local: time }),
});
const detail = z.object({
  capacity: integer.positive(),
  ticket_classes: z
    .array(
      z.object({
        name: z.string(),
        quantity_sold: integer,
        quantity_total: integer.nullish(),
        hidden: z.boolean(),
        hidden_currently: z.boolean().nullish(),
      }),
    )
    .nonempty(),
});
export type Read = (path: 'events/' | 'reports/sales/', params: Record<string, string>) => Promise<unknown>;

export function parseSessions(events: unknown[], future = false) {
  const rows: Session[] = [];
  let hidden = 0;
  const seen = new Set<string>();
  for (const raw of events) {
    const e = listing.parse(raw);
    if (seen.has(e.id)) throw new Error('Duplicate event');
    seen.add(e.id);
    if (e.is_series_parent || ['draft', 'canceled', 'cancelled'].includes(e.status)) continue;
    const kind = series.get(e.series_id ?? '');
    if (!kind) {
      if (/bottle your own|\bbyob\b|distillery tour/i.test(e.name.text ?? ''))
        throw new Error('Unclassified experience');
      continue;
    }
    if (future && kind === 'private') continue;
    if (
      e.start.timezone !== 'America/New_York' ||
      e.status !== (future ? 'live' : 'completed') ||
      e.start.local >= e.end.local ||
      e.start.local.slice(0, 10) !== e.end.local.slice(0, 10)
    )
      throw new Error('Check session time or status');
    const { capacity, ticket_classes: classes } = detail.parse(raw);
    const visible = classes.filter((t) => !t.hidden && (!future || !t.hidden_currently));
    if (future && !visible.length) {
      hidden++;
      continue;
    }
    const ga = visible.filter((t) => t.name === 'General Admission');
    if (ga.length !== 1 || !ga[0].quantity_total) throw new Error('Verify admission classes');
    let tickets = 0,
      passes = 0,
      companions = 0,
      companionCapacity = 0,
      archived = 0;
    for (const t of classes) {
      const n = t.quantity_sold;
      tickets += n;
      if (t === ga[0]) continue;
      if (kind === 'tour' && t.name === 'I Already Have a Tour Pass') passes += n;
      else if (kind === 'byob' && t.name === 'Companion Pass') {
        companions += n;
        if (visible.includes(t)) companionCapacity += t.quantity_total ?? 0;
      } else if (kind === 'byob' && t.name === '*archived ticket type*') archived += n;
      else if (n) throw new Error('Verify new ticket type');
    }
    const offered = kind === 'tour' ? capacity : ga[0].quantity_total;
    const seats = ga[0].quantity_sold + passes;
    if (seats > offered || (future && companions > companionCapacity)) throw new Error('Review capacity');
    rows.push({
      kind,
      id: e.id,
      start: e.start.local,
      end: e.end.local,
      capacity: offered,
      seats,
      passes,
      companions,
      companionCapacity,
      archived,
      tickets,
    });
  }
  return { rows, hidden };
}

const usd = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^-?\d+(\.\d{1,2})?$/))
  .transform((v) => Math.round(Number(v) * 100))
  .pipe(z.number().int().safe());
const receipt = z.object({
  event_ids: z.array(id).min(1),
  totals: z.object({ currency: z.literal('USD'), quantity: integer, net: usd, gross: usd, fees: usd }),
});
export function validateReport(batch: Session[], result: unknown): Revenue {
  const { event_ids: ids, totals: t } = receipt.parse(result);
  if (
    [...ids].sort().join() !==
      batch
        .map((s) => s.id)
        .sort()
        .join() ||
    t.quantity !== batch.reduce((n, s) => n + s.tickets, 0) ||
    t.net !== t.gross - t.fees
  )
    throw new Error('Reconcile Eventbrite sales');
  return { ids, net: t.net };
}
export async function readEvents(read: Read, range: Span, future = false) {
  const schema = z.object({
    events: z.array(z.unknown()),
    pagination: z.object({
      object_count: integer,
      has_more_items: z.boolean(),
      continuation: z.string().nullish(),
    }),
  });
  const tokens = new Set<string>();
  const events: unknown[] = [];
  let token: string | undefined, expected: number | undefined;
  do {
    const page = schema.parse(
      await read('events/', {
        time_filter: future ? 'current_future' : 'past',
        order_by: future ? 'start_asc' : 'start_desc',
        page_size: '50',
        expand: 'ticket_classes',
        'start_date.range_start': range.start,
        'start_date.range_end': range.end,
        ...(token ? { continuation: token } : {}),
      }),
    );
    const p = page.pagination;
    expected ??= p.object_count;
    if (p.object_count !== expected || tokens.size >= 60) throw new Error('Changed or excessive listing');
    events.push(...page.events);
    if (!p.has_more_items) break;
    if (!p.continuation || tokens.has(p.continuation)) throw new Error('Incomplete listing');
    token = p.continuation;
    tokens.add(token);
  } while (token);
  if (events.length !== expected) throw new Error('Missing events');
  const out = parseSessions(events, future);
  return { ...out, rows: out.rows.filter((e) => inside(e, range)) };
}
// Events can belong to several comparison spans. Partition by exact membership so
// each ID is priced once, including January's previous-December comparison.
export function batches(today: string, past: Session[]) {
  const bounds = plan(today),
    spans = periods.flatMap((k) => [bounds[k].current, bounds[k].prior]);
  const groups = new Map<string, Session[]>();
  for (const row of past) {
    const mask = spans.map((s) => (inside(row, s) ? '1' : '0')).join('');
    if (!mask.includes('1')) continue;
    const key = row.kind + mask;
    const a = groups.get(key) ?? [];
    a.push(row);
    groups.set(key, a);
  }
  const parts: Session[][] = [];
  for (const group of groups.values())
    for (let i = 0; i < group.length; i += 45) parts.push(group.slice(i, i + 45));
  return parts;
}
export async function ticketData(today: string, read: Read) {
  const bounds = plan(today),
    spans = periods.flatMap((k) => [bounds[k].current, bounds[k].prior]);
  const history = { start: spans.map((s) => s.start).sort()[0], end: bounds.ytd.current.end };
  const { rows: past } = await readEvents(read, history);
  const { rows: future, hidden } = await readEvents(read, bounds.future, true);
  const revenue: Revenue[] = [];
  for (const batch of batches(today, past)) {
    const report = await read('reports/sales/', { event_ids: batch.map((e) => e.id).join(',') });
    revenue.push(validateReport(batch, report));
  }
  return { past, future, hidden, revenue };
}
