import { timingSafeEqual } from 'node:crypto';

export function isToastReportingJobAuthorized(authorization: string | null, env: Record<string, string | undefined> = process.env): boolean {
  if (!authorization) return false;
  const actual = new TextEncoder().encode(authorization);
  let authorized = false;
  for (const secret of [env.CRON_SECRET, env.TOAST_REPORTING_JOB_SECRET]) {
    if (!secret || secret.length < 24) continue;
    const expected = new TextEncoder().encode(`Bearer ${secret}`);
    authorized = (actual.length === expected.length && timingSafeEqual(actual, expected)) || authorized;
  }
  return authorized;
}
