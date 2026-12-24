import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { assertEchoOrganization, ECHO_ORGANIZATION_ID as echo } from '../echoAccess';
import { hasFeature } from '../organizations';
import { decryptCalendarToken } from '../calendar/crypto';
import { buildSnapshot, easternDay, plan, periods, inside, schema, type Snapshot } from './model';
import { echoEventbriteOrg, ticketData } from './eventbrite';
import { assign } from './guides';
import { eventReader, fetchGuides, readAttributedSales, toastOptions } from './providers';

export async function latestExperienceReport(organizationId: string) {
  assertEchoOrganization(organizationId);
  const row = await prisma.experienceSnapshot.findUnique({
    where: { organizationId },
    select: { payload: true, reportDay: true },
  });
  if (!row) return null;
  const report = schema.parse(row.payload);
  if (report.today !== row.reportDay.toISOString().slice(0, 10)) throw new Error('Invalid snapshot day');
  return report;
}
export async function publishExperienceReport(organizationId: string, data: Snapshot, startedAt: Date) {
  assertEchoOrganization(organizationId);
  const report = schema.parse(data);
  if (report.today !== easternDay(startedAt)) throw new Error('Unexpected reporting date');
  // The Groupon ledger has its own verified import. Preserve the most recent
  // one atomically, even if it changed while the ticket refresh was running.
  const payload = JSON.stringify({ ...report, groupon: undefined });
  // A slower retry cannot undo a more recent run. The existing row is the
  // checkpoint for the last successful complete Eventbrite refresh.
  return prisma.$executeRaw(Prisma.sql`
 INSERT INTO public."ExperienceSnapshot" ("organizationId","reportDay","generatedAt","payload")
 VALUES (${organizationId},${report.today}::date,${startedAt},${payload}::jsonb)
 ON CONFLICT ("organizationId") DO UPDATE SET
  "reportDay"=EXCLUDED."reportDay","generatedAt"=EXCLUDED."generatedAt",
  "payload"=EXCLUDED."payload" || CASE WHEN "ExperienceSnapshot"."payload" ? 'groupon'
    THEN jsonb_build_object('groupon',"ExperienceSnapshot"."payload"->'groupon') ELSE '{}'::jsonb END
 WHERE "ExperienceSnapshot"."generatedAt"<EXCLUDED."generatedAt"
 `);
}
export async function refreshExperiences(startedAt = new Date()) {
  const today = easternDay(startedAt),
    bounds = plan(today);
  const org = await prisma.organization.findFirst({
    where: { id: echo, active: true, accountStatus: { notIn: ['CANCELLED', 'SUSPENDED'] } },
    select: { id: true },
  });
  if (!org || !(await hasFeature(echo, 'ANALYTICS'))) throw new Error('Inactive analytics');
  const connection = await prisma.eventbriteConnection.findUnique({
    where: { organizationId: echo },
    select: {
      enabled: true,
      mock: true,
      externalOrganizationId: true,
      tokenEncrypted: true,
      updatedAt: true,
    },
  });
  if (
    !connection?.enabled ||
    connection.mock ||
    connection.externalOrganizationId !== echoEventbriteOrg ||
    !connection.tokenEncrypted
  )
    throw new Error('Live Echo Eventbrite connection required');
  const reader = eventReader(decryptCalendarToken(connection.tokenEncrypted));
  const data = await ticketData(today, reader);
  const sessions = data.past.filter((s) => periods.some((k) => inside(s, bounds[k].current)));
  const first = [bounds.ytd.current.start, bounds.last.current.start].sort()[0];
  const guides = await fetchGuides(first, bounds.ytd.current.end).catch(() => null);
  // A missing map or an unverified backup must never prevent ticket reporting
  // or let a partial roster count as a verified attribution.
  let options: ReturnType<typeof toastOptions> | null = null;
  let matches = assign(sessions, guides ?? []);
  if (guides && process.env.EXPERIENCES_TOAST_ENABLED === 'true') {
    try {
      const toast = toastOptions();
      matches = assign(sessions, guides, toast.mapping);
      options = toast;
    } catch {
      /* Keep only schedule coverage. */
    }
  }
  const { evidence, assignments } = matches;
  let success = 0;
  if (options && guides && assignments.length) {
    success = await readAttributedSales(
      options.client,
      options.venue,
      options.mapping,
      assignments,
      evidence,
      startedAt.getTime() + 220000,
    ).catch(() => 0);
  }
  const snapshot = buildSnapshot(today, data.past, data.future, data.hidden, data.revenue, evidence, {
    source: 'connected',
    schedule: guides !== null,
    toast: success > 0,
  });
  const valid = await prisma.eventbriteConnection.count({
    where: { organizationId: echo, enabled: true, updatedAt: connection.updatedAt },
  });
  if (valid !== 1) throw new Error('Source changed during refresh');
  const written = await publishExperienceReport(echo, snapshot, startedAt);
  return { written, guideSchedule: guides !== null, toastSessions: success };
}
