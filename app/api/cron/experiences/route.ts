import { timingSafeEqual } from 'node:crypto';
import { isSideEffectEnabled, getAppEnvironment } from '../../../../lib/appEnvironment';
import { refreshExperiences } from '../../../../lib/experiences/service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(request: Request) {
  const secret = process.env.EXPERIENCES_JOB_SECRET;
  const actual = new TextEncoder().encode(request.headers.get('authorization') ?? '');
  const expected = new TextEncoder().encode('Bearer ' + secret);
  if (
    !secret ||
    secret.length < 24 ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return new Response(null, { status: 401 });
  const now = new Date();
  if (
    getAppEnvironment() !== 'production' ||
    !isSideEffectEnabled('cron') ||
    process.env.EXPERIENCES_SYNC_ENABLED !== 'true'
  )
    return Response.json({ skipped: true }, { status: 409 });
  try {
    return Response.json(await refreshExperiences(now));
  } catch {
    return Response.json(
      { error: 'Experience refresh failed. Check the source connections.' },
      { status: 503 },
    );
  }
}
