import { NextResponse } from 'next/server';
import { toastReportingEnabled } from '../../../../lib/toastReporting/config';
import { isToastReportingJobAuthorized } from '../../../../lib/toastReporting/jobAuth';
import { parseToastReportingJobRequest, ToastReportingJobRequestError } from '../../../../lib/toastReporting/jobRequest';
import { runToastReportingSync } from '../../../../lib/toastReporting/sync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!isToastReportingJobAuthorized(request.headers.get('authorization'))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  try {
    if (!toastReportingEnabled()) return NextResponse.json({ environmentDisabled: true }, { headers });
    const options = parseToastReportingJobRequest(request.url);
    const receipt = await runToastReportingSync(options);
    return NextResponse.json(receipt, { status: receipt.errors ? 503 : 200, headers });
  } catch (error) {
    if (error instanceof ToastReportingJobRequestError) {
      return NextResponse.json({ error: 'Invalid Toast reporting job request.' }, { status: 400, headers });
    }
    return NextResponse.json({ error: 'Toast reporting could not run.' }, { status: 503, headers });
  }
}
