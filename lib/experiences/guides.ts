import { z } from 'zod';
import { dateKey, type Session, type Kind, type Evidence } from './model';

const normalize = (value: unknown) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
const knownKinds = new Map<string, Kind>([
  ['standard', 'tour'],
  ['distillery tour', 'tour'],
  ['byob', 'byob'],
  ['bottle your own bourbon', 'byob'],
  ['private group bottle your own bourbon', 'private'],
  ['private byob', 'private'],
]);
type Guide = { start: string; kind: Kind | 'other'; name: string; backup: string };
export type Assignment = {
  session: Session;
  servers: Set<string>;
  conflicts: { from: number; until: number }[];
};
const scalar = z.union([z.number(), z.string(), z.null()]);
export function readSchedule(input: unknown, from = '1900-01-01', until = '2099-01-01'): Guide[] {
  const [header, ...rows] = z.array(z.array(scalar)).min(1).max(10000).parse(input);
  const fields = ['date', 'day of week', 'time', 'tour type', 'guide', 'byob backup person'];
  if (!fields.every((v, i) => normalize(header[i]) === v)) throw new Error('Unexpected guide sheet header');
  const guides: Guide[] = [];
  for (const [date, , clock, label, primary, second] of rows) {
    if (!date || !label || /winery|vineyard/i.test(String(label))) continue;
    // Request numeric Google Sheets date serials. Column C is the displayed start.
    if (typeof date !== 'number' || date < 1 || date > 100000) throw new Error('Invalid sheet date');
    const day = new Date((Math.floor(date) - 25569) * 86400000).toISOString().slice(0, 10);
    if (day < from || day > until) continue;
    if (clock === '' || clock == null) {
      if (primary) guides.push({ start: day, kind: 'other', name: normalize(primary), backup: '' });
      continue;
    }
    if (typeof clock !== 'number' || clock < 0) throw new Error('Invalid sheet time');
    const minutes = Math.round((clock % 1) * 1440);
    if (minutes >= 1440) throw new Error('Check midnight time');
    const start =
      dateKey.parse(day) +
      'T' +
      String(Math.floor(minutes / 60)).padStart(2, '0') +
      ':' +
      String(minutes % 60).padStart(2, '0') +
      ':00';
    const name = (s: unknown) =>
      /^(?:-|tbd|open|n\/a|cancelled|canceled|unassigned|\?+)$/.test(normalize(s)) ? '' : normalize(s);
    guides.push({
      start,
      kind: knownKinds.get(normalize(label)) ?? 'other',
      name: name(primary),
      backup: name(second),
    });
  }
  return guides;
}
const employeeId = z.string().uuid().toLowerCase();
export const mappingSchema = z
  .object({
    employees: z.array(z.object({ alias: z.string().trim().min(1), guid: employeeId }).strict()).min(1),
    generic: z.array(employeeId).min(1),
    confirmedBackups: z.record(z.string().regex(/^\d+$/), employeeId).default({}),
  })
  .strict();
export type Mapping = z.infer<typeof mappingSchema>;

// The active employee export can supply v2EmployeeGuid while order.server
// carries the location GUID. Join by exact IDs only, never by a name.
export function resolveGuideServers(
  mapping: Mapping,
  rows: readonly { guid: string; v2EmployeeGuid?: string | null; deleted: boolean }[],
) {
  const indexed = new Map<string, Set<string> | null>();
  for (const row of rows) {
    const ids = new Set([row.guid.toLowerCase()]);
    if (row.v2EmployeeGuid) ids.add(row.v2EmployeeGuid.toLowerCase());
    for (const id of ids) {
      if (indexed.has(id)) throw new Error('Ambiguous Toast employee reference');
      indexed.set(id, row.deleted ? null : ids);
    }
  }
  const excluded = new Set<string>();
  for (const id of mapping.generic) {
    const refs = indexed.get(id);
    if (!refs) throw new Error('Unverified shared account');
    for (const ref of refs) excluded.add(ref);
  }
  const allowed = new Map<string, Set<string>>();
  for (const { guid } of mapping.employees) {
    const refs = indexed.get(guid);
    if (!refs) continue;
    for (const ref of refs) {
      if (excluded.has(ref)) throw new Error('Overlapping or generic guide account');
      excluded.add(ref);
    }
    allowed.set(guid, refs);
  }
  return allowed;
}

// Compare Eastern wall-clock times. No browser/server-local parsing of sheet serials.
export const wall = (local: string) => Date.parse(local + 'Z');
export const windowFor = (start: string, end: string) => ({
  from: wall(start) - 15 * 60000,
  until: wall(end) + 30 * 60000,
});
export function assign(sessions: Session[], rows: Guide[], map?: Mapping) {
  const evidence = new Map<string, Evidence>(),
    assignments: Assignment[] = [];
  const byName = new Map<string, string>();
  const assignedIds = new Set<string>();
  const generic = new Set(map?.generic.map((id) => id.toLowerCase()));
  for (const { alias, guid } of map?.employees ?? []) {
    const key = normalize(alias);
    const id = guid.toLowerCase();
    if (!key || byName.has(key) || assignedIds.has(id) || generic.has(id))
      throw new Error('Overlapping or generic guide mapping');
    byName.set(key, id);
    assignedIds.add(id);
  }
  const matched = new Map<Guide, Session>();
  for (const s of sessions) {
    const found = rows.filter((g) => g.start === s.start && g.kind === s.kind);
    const g = found[0];
    if (
      found.length !== 1 ||
      !g.name ||
      sessions.filter((t) => t.start === s.start && t.kind === s.kind).length !== 1
    ) {
      evidence.set(s.id, { matched: false, status: 'unassigned' });
      continue;
    }
    matched.set(g, s);
    const primary = byName.get(g.name);
    if (!primary) {
      evidence.set(s.id, { matched: true, status: 'unmapped' });
      continue;
    }
    const servers = new Set([primary]);
    const backup = map?.confirmedBackups[s.id];
    if (backup) {
      if (!g.backup || byName.get(g.backup) !== backup || backup === primary)
        throw new Error('Check confirmed backup');
      servers.add(backup);
    }
    evidence.set(s.id, { matched: true, status: 'pending' });
    if (s.tickets > 0) assignments.push({ session: s, servers, conflicts: [] });
  }
  for (const a of assignments) {
    for (const g of rows) {
      const other = matched.get(g);
      if (other?.id === a.session.id || g.start.slice(0, 10) !== a.session.start.slice(0, 10)) continue;
      if (
        !a.servers.has(byName.get(g.name) ?? '') &&
        !a.servers.has(map?.confirmedBackups[other?.id ?? ''] ?? '')
      )
        continue;
      // A private tour can occupy the same guide even if absent from Eventbrite.
      if (g.start.length === 10) {
        a.conflicts.push({ from: 0, until: Infinity });
        continue;
      }
      const end = other?.end ?? new Date(wall(g.start) + 90 * 60000).toISOString().slice(0, 19);
      a.conflicts.push(windowFor(g.start, end));
    }
  }
  return { evidence, assignments };
}
