import { z } from 'zod';
import { ledgerSchema } from './groupon';

export const kinds = ['tour', 'byob', 'private'] as const;
export type Kind = (typeof kinds)[number];
export const periods = ['last', 'mtd', 'ytd'] as const;
export type Period = (typeof periods)[number];
export type Session = {
  id: string;
  kind: Kind;
  start: string;
  end: string;
  capacity: number;
  seats: number;
  passes: number;
  companions: number;
  companionCapacity: number;
  archived: number;
  tickets: number;
};
export type Span = { start: string; end: string };
export const dateKey = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine((s) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s);
export function easternDay(now: Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(now);
}
export function shift(day: string, n: number) {
  return new Date(Date.parse(day) + 86400000 * n).toISOString().slice(0, 10);
}
export function plan(today: string) {
  dateKey.parse(today);
  const month = today.slice(0, 7) + '-01',
    year = today.slice(0, 4) + '-01-01',
    yesterday = shift(today, -1);
  const last = shift(month, -1);
  const prior = (s: string) => Number(s.slice(0, 4)) - 1 + (s.endsWith('-02-29') ? '-02-28' : s.slice(4));
  const pair = (start: string, end: string) => ({
    current: { start, end },
    prior: { start: prior(start), end: prior(end) },
  });
  const complete = pair(last.slice(0, 7) + '-01', last);
  complete.prior.end = shift(prior(month), -1);
  return {
    last: complete,
    mtd: pair(month, yesterday),
    ytd: pair(year, yesterday),
    future: { start: shift(today, 1), end: shift(today, 30) },
  };
}
export const inside = (s: Session, r: Span) =>
  s.start.slice(0, 10) >= r.start && s.start.slice(0, 10) <= r.end;
const count = z.number().int().nonnegative().safe();
const cents = z.number().int().safe();
const fill = z
  .object({ seats: count, capacity: count })
  .strict()
  .refine((v) => v.seats <= v.capacity);
const sales = z.object({ bar: cents, bottles: cents, merch: cents, shopOther: cents }).strict();
export type Sales = z.infer<typeof sales>;
export const emptySales = (): Sales => ({ bar: 0, bottles: 0, merch: 0, shopOther: 0 });
export const totalSales = (v: Sales) => v.bar + v.bottles + v.merch + v.shopOther;
export type Evidence = {
  matched: boolean;
  status: 'unassigned' | 'unmapped' | 'pending' | 'review' | 'verified';
  sales?: Sales;
};
const stats = z
  .object({
    sessions: count,
    booked: count,
    tickets: count,
    seats: count,
    capacity: count,
    passes: count,
    companions: count,
    archived: count,
    net: cents.nullable(),
    byDay: z.array(fill).length(7),
    matched: count,
    review: count,
    covered: count,
    sales: sales.nullable(),
  })
  .strict()
  .superRefine((s, ctx) => {
    if (
      s.booked > s.sessions ||
      s.seats > s.capacity ||
      s.passes > s.seats ||
      s.matched > s.booked ||
      s.covered + s.review > s.matched ||
      (s.sessions === 0) !== (s.net === null) ||
      (s.covered === 0) !== (s.sales === null) ||
      s.seats + s.companions + s.archived !== s.tickets
    )
      ctx.addIssue({ code: 'custom', message: 'Inconsistent experience totals' });
  });
export type Stats = z.infer<typeof stats>;
const totals = z.object({ tour: stats, byob: stats, private: stats }).strict();
const pair = z.object({ current: totals, prior: totals }).strict();
export const schema = z
  .object({
    version: z.literal(1),
    today: dateKey,
    source: z.enum(['connected', 'snapshot']),
    schedule: z.boolean(),
    toast: z.boolean(),
    groupon: ledgerSchema.optional(),
    last: pair,
    mtd: pair,
    ytd: pair,
    upcoming: z.object({ tour: fill, byob: fill, companions: fill, hidden: count }).strict(),
  })
  .strict();
export type Snapshot = z.infer<typeof schema>;
export type Revenue = { ids: string[]; net: number };
export function summarize(rows: Session[], revenue: Revenue[], answers: Map<string, Evidence>) {
  const out: Stats = {
    sessions: 0,
    booked: 0,
    tickets: 0,
    seats: 0,
    capacity: 0,
    passes: 0,
    companions: 0,
    archived: 0,
    net: null,
    byDay: Array.from({ length: 7 }, () => ({ seats: 0, capacity: 0 })),
    matched: 0,
    review: 0,
    covered: 0,
    sales: null,
  };
  const ids = new Set(rows.map((r) => r.id));
  if (ids.size !== rows.length) throw new Error('Repeated session');
  for (const r of rows) {
    out.sessions++;
    out.seats += r.seats;
    out.capacity += r.capacity;
    out.tickets += r.tickets;
    out.passes += r.passes;
    out.companions += r.companions;
    out.archived += r.archived;
    const day = out.byDay[new Date(r.start.slice(0, 10)).getUTCDay()];
    day.seats += r.seats;
    day.capacity += r.capacity;
    if (!r.tickets) continue;
    out.booked++;
    const ev = answers.get(r.id);
    if (!ev?.matched) continue;
    out.matched++;
    if (ev.status === 'review') out.review++;
    if (ev.status !== 'verified' || !ev.sales) continue;
    out.covered++;
    const sum = (out.sales ??= emptySales());
    for (const key of Object.keys(sum) as (keyof Sales)[]) sum[key] += ev.sales[key];
  }
  const pending = new Set(ids);
  for (const part of revenue) {
    if (!part.ids.some((id) => ids.has(id))) continue;
    if (!part.ids.every((id) => pending.delete(id))) throw new Error('Mismatched ticket batch');
    out.net = (out.net ?? 0) + part.net;
  }
  if (pending.size) throw new Error('Missing ticket report');
  return stats.parse(out);
}
export function buildSnapshot(
  today: string,
  past: Session[],
  future: Session[],
  hidden: number,
  revenue: Revenue[],
  responses: Map<string, Evidence>,
  sources: Pick<Snapshot, 'source' | 'schedule' | 'toast'>,
): Snapshot {
  const bounds = plan(today);
  const group = (range: Span, includeGuides: boolean) => {
    const total = (kind: Kind) =>
      summarize(
        past.filter((s) => s.kind === kind && inside(s, range)),
        revenue,
        includeGuides ? responses : new Map(),
      );
    return { tour: total('tour'), byob: total('byob'), private: total('private') };
  };
  const result = (p: Period) => ({
    current: group(bounds[p].current, true),
    prior: group(bounds[p].prior, false),
  });
  const ahead = (k: Kind, companion = false) =>
    future
      .filter((r) => r.kind === k && inside(r, bounds.future))
      .reduce(
        (a, r) => ({
          seats: a.seats + (companion ? r.companions : r.seats),
          capacity: a.capacity + (companion ? r.companionCapacity : r.capacity),
        }),
        { seats: 0, capacity: 0 },
      );
  return schema.parse({
    version: 1,
    today,
    ...sources,
    last: result('last'),
    mtd: result('mtd'),
    ytd: result('ytd'),
    upcoming: { tour: ahead('tour'), byob: ahead('byob'), companions: ahead('byob', true), hidden },
  });
}
