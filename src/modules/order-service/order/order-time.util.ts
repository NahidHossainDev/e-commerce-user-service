/** Bangladesh has no DST: Asia/Dhaka is a fixed UTC+6. */
export const DHAKA_TZ = 'Asia/Dhaka';
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC instant of 00:00 Dhaka time on the day containing `date`. */
export function dhakaStartOfDay(date: Date): Date {
  const shifted = date.getTime() + DHAKA_OFFSET_MS;
  return new Date(Math.floor(shifted / DAY_MS) * DAY_MS - DHAKA_OFFSET_MS);
}

/** `YYYY-MM-DD` of the Dhaka calendar day containing `date`. */
export function dhakaDateKey(date: Date): string {
  return new Date(date.getTime() + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** UTC instant of 00:00 Dhaka on a `YYYY-MM-DD` day, or null if not a real date. */
export function parseDhakaDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const utc = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return new Date(utc.getTime() - DHAKA_OFFSET_MS);
}

export const MAX_REPORT_DAYS = 92;

/**
 * Inclusive Dhaka-day range → [start, endExclusive) plus the day keys.
 * Returns an error message instead of throwing so callers pick the exception.
 */
export function dhakaRange(
  from: string,
  to: string,
): { error: string } | { start: Date; endExclusive: Date; days: string[] } {
  const start = parseDhakaDay(from);
  const endDay = parseDhakaDay(to);
  if (!start || !endDay)
    return { error: 'from/to must be valid YYYY-MM-DD dates' };
  if (endDay < start) return { error: 'from must not be after to' };
  const count = Math.round((endDay.getTime() - start.getTime()) / DAY_MS) + 1;
  if (count > MAX_REPORT_DAYS) {
    return { error: `Date range cannot exceed ${MAX_REPORT_DAYS} days` };
  }
  const days = Array.from({ length: count }, (_, i) =>
    dhakaDateKey(new Date(start.getTime() + i * DAY_MS)),
  );
  return { start, endExclusive: new Date(endDay.getTime() + DAY_MS), days };
}
