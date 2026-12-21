import { isIsoBusinessDate, TOAST_REPORTING_TIMEZONE } from './config';

export function addToastDays(day: string, offset: number): string {
  if (!isIsoBusinessDate(day) || !Number.isSafeInteger(offset)) throw new Error('Invalid Toast business date.');
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/** Date arithmetic happens on the restaurant's calendar, preserving DST closeout behavior. */
export function toastBusinessDate(now: Date, closeoutHour: number, timeZone = TOAST_REPORTING_TIMEZONE): string {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(closeoutHour) || closeoutHour < 0 || closeoutHour > 23) {
    throw new Error('Invalid Toast business clock.');
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => parts.find(value => value.type === type)?.value;
  const date = `${part('year')}-${part('month')}-${part('day')}`;
  return Number(part('hour')) < closeoutHour ? addToastDays(date, -1) : date;
}

export function toastMonday(day: string): string {
  if (!isIsoBusinessDate(day)) throw new Error('Invalid Toast business date.');
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addToastDays(day, -((weekday + 6) % 7));
}

export function toastDateRange(from: string, through: string, limit = 31): string[] {
  if (!isIsoBusinessDate(from) || !isIsoBusinessDate(through) || from > through) throw new Error('Invalid Toast date range.');
  const days: string[] = [];
  for (let day = from; day <= through; day = addToastDays(day, 1)) {
    if (days.length >= limit) throw new Error('Toast date range exceeds the batch limit.');
    days.push(day);
  }
  return days;
}
