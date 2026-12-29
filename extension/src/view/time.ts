export interface RelativeStep {
  unitSeconds: number;
  max: number | null;
  singular: string;
  plural: string;
}

// The upper tiers use a 30-day month and a 12-of-those year. The boundaries therefore hand
// over at a count of 1: 35 days becomes 1 month, and 360 days becomes 1 year.
export const RELATIVE_STEPS: RelativeStep[] = [
  { unitSeconds: 60, max: 59, singular: 'min', plural: 'mins' },
  { unitSeconds: 3600, max: 23, singular: 'hour', plural: 'hours' },
  { unitSeconds: 86400, max: 6, singular: 'day', plural: 'days' },
  { unitSeconds: 604800, max: 4, singular: 'week', plural: 'weeks' },
  { unitSeconds: 2592000, max: 11, singular: 'month', plural: 'months' },
  { unitSeconds: 31104000, max: null, singular: 'year', plural: 'years' },
];

const COMPACT_RELATIVE_UNITS = ['m', 'h', 'd', 'w', 'mo', 'y'] as const;

export const RELATIVE_UNDER_A_MINUTE = 'just now';

export function formatRelative(at: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < RELATIVE_STEPS[0].unitSeconds) {
    return RELATIVE_UNDER_A_MINUTE;
  }
  for (const step of RELATIVE_STEPS) {
    const count = Math.floor(seconds / step.unitSeconds);
    if (step.max === null || count <= step.max) {
      return `${count} ${count === 1 ? step.singular : step.plural} ago`;
    }
  }
  return RELATIVE_UNDER_A_MINUTE;
}

// The first instant after `now` at which `formatRelative(at)` reads differently. Each tier hands over at a whole count of its
// unit, so the wording changes when the count of the current unit grows.
export function relativeChangeAt(at: number, now: number = Date.now()): number {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  const step =
    seconds < RELATIVE_STEPS[0].unitSeconds
      ? RELATIVE_STEPS[0]
      : RELATIVE_STEPS.find((tier) => tier.max === null || Math.floor(seconds / tier.unitSeconds) <= tier.max)!;
  return at + (Math.floor(seconds / step.unitSeconds) + 1) * step.unitSeconds * 1000;
}

// Cache estimates switch to cold 90 seconds before inferred expiry. Spans under two minutes use near-boundary wording.
export const CACHE_SPAN_MINIMUM_SECONDS = 120;

// Format cache lifetime or time since expiry using compact relative units, without ago or seconds.
export function formatCacheSpan(ms: number): string {
  const seconds = Math.max(CACHE_SPAN_MINIMUM_SECONDS, Math.floor(ms / 1000));
  for (let i = 0; i < RELATIVE_STEPS.length; i += 1) {
    const step = RELATIVE_STEPS[i];
    const count = Math.floor(seconds / step.unitSeconds);
    if (step.max === null || count <= step.max) {
      return `${count}${COMPACT_RELATIVE_UNITS[i]}`;
    }
  }
  return `${CACHE_SPAN_MINIMUM_SECONDS / 60}m`;
}

// Format elapsed time with a space between hours and unpadded minutes. Two hours and eight minutes reads 2h 8m.
// Round minutes before splitting hours, so 1h59m30s reads 2h 0m.
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

// Share compactRelativeStep between compact spans and short ages, keeping counts and unit letters consistent.
// Test each bounded step before handling the final unbounded step.
function compactRelativeStep(seconds: number): { count: number; unit: string } {
  for (let i = 0; i < RELATIVE_STEPS.length - 1; i += 1) {
    const step = RELATIVE_STEPS[i];
    const count = Math.floor(seconds / step.unitSeconds);
    if (count <= step.max!) {
      return { count, unit: COMPACT_RELATIVE_UNITS[i] };
    }
  }
  const last = RELATIVE_STEPS.length - 1;
  return { count: Math.floor(seconds / RELATIVE_STEPS[last].unitSeconds), unit: COMPACT_RELATIVE_UNITS[last] };
}

export function formatCompactRelative(at: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < RELATIVE_STEPS[0].unitSeconds) {
    return 'now';
  }
  const { count, unit } = compactRelativeStep(seconds);
  return `${count}${unit} ago`;
}

// A compact row's age: no `ago`, so it reads beside the state slot rather than as a
// sentence. Under a minute it prints `now`.
export function formatRelativeShort(at: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < RELATIVE_STEPS[0].unitSeconds) {
    return 'now';
  }
  const { count, unit } = compactRelativeStep(seconds);
  return `${count}${unit}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatClock(at: number, seconds = false): string {
  const d = new Date(at);
  const h = d.getHours();
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const second = seconds ? `:${String(d.getSeconds()).padStart(2, '0')}` : '';
  return `${hour12}:${String(d.getMinutes()).padStart(2, '0')}${second} ${h < 12 ? 'AM' : 'PM'}`;
}

// The day, or null when the turn is from today and the clock alone is enough.
export function formatDay(at: number, now: number = Date.now()): string | null {
  const d = new Date(at);
  if (d.toDateString() === new Date(now).toDateString()) {
    return null;
  }
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

// When a session was last active, for the picker. A clock alone reads as today, so
// anything older names its day, and anything from another year names that too.
export function formatWhen(at: number, now: number = Date.now(), seconds = false): string {
  const day = formatDay(at, now);
  if (!day) {
    return formatClock(at, seconds);
  }
  const year = new Date(at).getFullYear();
  const suffix = year === new Date(now).getFullYear() ? '' : ` ${year}`;
  return `${day}${suffix} ${formatClock(at, seconds)}`;
}

// The times in the exported page's session menu. Options that would read the same show the seconds too.
export function sessionMenuTimes(rows: readonly { label: string; agent: string; at: number }[], now: number): string[] {
  const options = rows.map((row) => JSON.stringify([row.label, row.agent, formatWhen(row.at, now)]));
  const counts = new Map<string, number>();
  for (const option of options) counts.set(option, (counts.get(option) ?? 0) + 1);
  return rows.map((row, index) => formatWhen(row.at, now, counts.get(options[index])! > 1));
}
