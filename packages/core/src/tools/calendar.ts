import { z } from 'zod';

export interface CalendarOptions {
  /** Trusted business date. Otherwise use the civil date at invocation time. */
  today?: string;
  /** IANA time zone. Defaults to UTC. */
  timeZone?: string;
  /** 0 for Sunday, 1 for Monday (default). */
  weekStartsOn?: 0 | 1;
}

const iso = z.iso.date();
const atMidnight = (day: string) => new Date(day + 'T00:00:00Z');
const label = (value: Date) => value.toISOString().slice(0, 10);

export function calendarAnchor(options: CalendarOptions = {}, defaultZone = 'UTC'): Required<CalendarOptions> {
  const { timeZone = defaultZone, weekStartsOn = 1 } = options;
  if (weekStartsOn !== 0 && weekStartsOn !== 1) throw new TypeError('Expected Sunday or Monday');
  if (typeof timeZone !== 'string') throw new TypeError('Expected an IANA time zone');
  if (timeZone === 'UTC' && options.today === undefined) return { today: label(new Date()), timeZone, weekStartsOn };
  const format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const parts = Object.fromEntries(format.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  const today = options.today === undefined ? [parts.year, parts.month, parts.day].join('-') : iso.parse(options.today);
  return { today, timeZone, weekStartsOn };
}

function shift(date: Date, days: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

// Advance by whole months, skipping nonexistent dates instead of rolling into the next month.
function occurrence(anchor: Date, day: number, direction: 1 | -1): string {
  const candidate = new Date(anchor);
  for (let offset = 0; offset <= 2; offset++) {
    candidate.setUTCFullYear(anchor.getUTCFullYear(), anchor.getUTCMonth() + direction * offset, day);
    if (candidate.getUTCDate() === day && direction * (candidate.getTime() - anchor.getTime()) >= 0)
      return label(candidate);
  }
  throw new RangeError('Invalid day of month');
}

const period = z.enum(['last_week', 'this_week', 'next_week', 'last_month', 'this_month', 'next_month']);

const dayInput = z.union([
  iso,
  z.strictObject({ period, edge: z.enum(['from', 'to']) }),
  z.enum(['yesterday', 'today', 'tomorrow', 'month_start', 'month_end']),
  z
    .strictObject({ dayOfMonth: z.number().int().min(1).max(31), direction: z.enum(['next', 'previous']) })
    .describe('Day without month. Next and previous both include today.'),
]);
export function nextCalendarDay(day: string): string {
  return label(shift(atMidnight(iso.parse(day)), 1));
}

function bounds(anchor: Date, periodName: z.infer<typeof period>, weekStartsOn: number) {
  const offset = periodName.startsWith('last_') ? -1 : periodName.startsWith('next_') ? 1 : 0;
  if (periodName.endsWith('_week')) {
    const start = shift(anchor, offset * 7 - ((anchor.getUTCDay() - weekStartsOn + 7) % 7));
    return { from: label(start), to: label(shift(start, 6)) };
  }
  const start = new Date(anchor);
  start.setUTCMonth(anchor.getUTCMonth() + offset, 1);
  const end = new Date(start);
  end.setUTCMonth(start.getUTCMonth() + 1, 0);
  return { from: label(start), to: label(end) };
}

export function calendarDate(options?: CalendarOptions) {
  const { today, weekStartsOn } = calendarAnchor(options);
  const anchor = atMidnight(today);
  return dayInput
    .transform((input) => {
      if (typeof input === 'object' && 'period' in input) return bounds(anchor, input.period, weekStartsOn)[input.edge];
      if (typeof input === 'object') return occurrence(anchor, input.dayOfMonth, input.direction === 'next' ? 1 : -1);
      switch (input) {
        case 'today':
          return today;
        case 'yesterday':
          return label(shift(anchor, -1));
        case 'tomorrow':
          return label(shift(anchor, 1));
        case 'month_start':
          return bounds(anchor, 'this_month', weekStartsOn).from;
        case 'month_end':
          return bounds(anchor, 'this_month', weekStartsOn).to;
        default:
          return input;
      }
    })
    .pipe(iso);
}

/** Format a civil date without converting it to the host's local time zone. */
export function formatDate(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(atMidnight(iso.parse(day)));
}

/** Inclusive HH:mm window. A decreasing pair crosses midnight. */
export function includesLocalTime(time: string, from: string | null, to: string | null): boolean {
  if (from && to && to < from) return time >= from || time <= to;
  return (!from || time >= from) && (!to || time <= to);
}
