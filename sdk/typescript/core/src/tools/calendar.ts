/** Business date, time zone and start of week used to resolve relative calendar requests. */
export interface CalendarOptions {
  /** Trusted business date. Otherwise use the civil date at invocation time. */
  today?: string;
  /** IANA time zone. Defaults to UTC. */
  timeZone?: string;
  /** 0 for Sunday, 1 for Monday (default). */
  weekStartsOn?: 0 | 1;
}

function atMidnight(day: string) {
  return new Date(day + 'T00:00:00Z');
}
function label(value: Date) {
  return value.toISOString().slice(0, 10);
}

function parseDay(day: string) {
  if (typeof day !== 'string' || day.length !== 10 || label(atMidnight(day)) !== day)
    throw new RangeError('Expected an ISO date');
  return day;
}

export function calendarAnchor(options: CalendarOptions = {}): Required<CalendarOptions> {
  const { timeZone = 'UTC', weekStartsOn = 1 } = options;
  if (weekStartsOn !== 0 && weekStartsOn !== 1) throw new TypeError('Expected Sunday or Monday');
  if (typeof timeZone !== 'string') throw new TypeError('Expected an IANA time zone');
  if (timeZone === 'UTC' && options.today === undefined) return { today: label(new Date()), timeZone, weekStartsOn };
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = Object.fromEntries(format.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  const today = options.today === undefined ? [parts.year, parts.month, parts.day].join('-') : parseDay(options.today);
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

const periods = ['last_week', 'this_week', 'next_week', 'last_month', 'this_month', 'next_month'] as const;

export function calendarShape(pattern?: string) {
  return {
    anyOf: [
      { type: 'string', format: 'date', pattern },
      {
        type: 'object',
        properties: {
          period: { type: 'string', enum: periods },
          edge: { type: 'string', enum: ['from', 'to'] },
        },
        required: ['period', 'edge'],
        additionalProperties: false,
      },
      { type: 'string', enum: ['yesterday', 'today', 'tomorrow', 'month_start', 'month_end'] },
      {
        type: 'object',
        properties: {
          dayOfMonth: { type: 'integer', minimum: 1, maximum: 31 },
          direction: { type: 'string', enum: ['next', 'previous'] },
        },
        required: ['dayOfMonth', 'direction'],
        additionalProperties: false,
        description: 'Day without month. Next and previous both include today.',
      },
    ],
  };
}

/** Return the calendar date after the supplied YYYY-MM-DD date. */
export function nextCalendarDay(day: string): string {
  return label(shift(atMidnight(parseDay(day)), 1));
}

function bounds(anchor: Date, periodName: (typeof periods)[number], weekStartsOn: number) {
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
  return (input: unknown): string => {
    if (typeof input !== 'string') {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
      const keys = Object.keys(input);
      if (keys.length !== 2) return '';
      const fields = input as Record<string, unknown>;
      if (keys.includes('period') && keys.includes('edge')) {
        const period = periods.find(name => name === fields.period);
        const { edge } = fields;
        if (period && (edge === 'from' || edge === 'to')) return bounds(anchor, period, weekStartsOn)[edge];
      }
      if (keys.includes('dayOfMonth') && keys.includes('direction')) {
        const { dayOfMonth, direction } = fields;
        if (typeof dayOfMonth !== 'number' || !Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31)
          return '';
        if (direction === 'next' || direction === 'previous')
          return occurrence(anchor, dayOfMonth, direction === 'next' ? 1 : -1);
      }
      return '';
    }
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
  };
}

/** Format a civil date without converting it to the host's local time zone. */
export function formatDate(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(atMidnight(parseDay(day)));
}

/** Inclusive HH:mm window. A decreasing pair crosses midnight. */
export function includesLocalTime(time: string, from: string | null, to: string | null): boolean {
  if (from && to && to < from) return time >= from || time <= to;
  return (!from || time >= from) && (!to || time <= to);
}
