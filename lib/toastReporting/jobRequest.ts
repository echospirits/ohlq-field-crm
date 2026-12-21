import { isIsoBusinessDate } from './config';

export type ToastReportingJobRequest =
  | { mode: 'hourly' | 'nightly' }
  | { mode: 'backfill'; venueKey: 'GRANDVIEW' | 'ON_THE_VINE'; from: string; through: string };

export class ToastReportingJobRequestError extends Error {
  constructor() { super('Invalid Toast reporting job request.'); }
}

const allowedParameters = new Set(['mode', 'venueKey', 'from', 'through']);
const dayMilliseconds = 86_400_000;

/** The HTTP operator surface is narrower than the internal synchronization API. */
export function parseToastReportingJobRequest(requestUrl: string): ToastReportingJobRequest {
  let url: URL;
  try { url = new URL(requestUrl); } catch { throw new ToastReportingJobRequestError(); }
  const parameters = url.searchParams;
  const seen = new Set<string>();
  for (const [key] of parameters) {
    if (!allowedParameters.has(key) || seen.has(key)) throw new ToastReportingJobRequestError();
    seen.add(key);
  }

  const mode = parameters.get('mode') ?? 'hourly';
  if (mode === 'hourly' || mode === 'nightly') {
    if (seen.size !== (seen.has('mode') ? 1 : 0)) throw new ToastReportingJobRequestError();
    return { mode };
  }
  if (mode !== 'backfill') throw new ToastReportingJobRequestError();

  const venueKey = parameters.get('venueKey');
  const from = parameters.get('from');
  const through = parameters.get('through');
  if ((venueKey !== 'GRANDVIEW' && venueKey !== 'ON_THE_VINE') || from === null || through === null
    || !isIsoBusinessDate(from) || !isIsoBusinessDate(through)) throw new ToastReportingJobRequestError();
  const inclusiveDays = (Date.parse(`${through}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / dayMilliseconds + 1;
  if (inclusiveDays < 1 || inclusiveDays > 7) throw new ToastReportingJobRequestError();
  return { mode, venueKey, from, through };
}
