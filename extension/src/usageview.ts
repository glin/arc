// Normalizes account usage and prepares collapsed figures and expanded limit rows.
// Each agent wire supplies `UsageReading` without a model request.
// This module determines labels, caution bands, resets, and reading age.

import { RateLimit, SpendCap, UsageReading } from './agentwire';
import { USAGE_KEY_PATTERN, type AccountUsageRead, type UsageAccount } from './usageaccount';
import { CONTEXT_BANDS, bandForPercent, formatClock, wholePercent } from './turnview';
import type { UsageBar, UsageBrief, UsageFigure, UsageGroup, UsageLine } from './view/usage.ts';
import type { UsageRefresh } from './view/usage.ts';
export type { UsageBar, UsageBrief, UsageFigure, UsageGroup, UsageLine } from './view/usage.ts';

// A table lookup that cannot find a function on the prototype. A window or a group named
// `constructor` would otherwise be treated as an entry that was never written down.
function owns(table: Record<string, string>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(table, key);
}

// Account names for the usage bar. These are independent of turn source labels.
export const USAGE_AGENT_NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
};

// The order the agents are drawn in, which is the order they are offered in everywhere else.
export const USAGE_AGENT_ORDER: readonly string[] = ['claude', 'codex'];

// Maximum reading age before the usage bar displays its age.
export const USAGE_FRESH_MS = 120_000;
const USAGE_CLOCK_TOLERANCE_MS = 5_000;

export function validUsageTime(at: number, now: number): boolean {
  return Number.isFinite(at) && at <= now + USAGE_CLOCK_TOLERANCE_MS;
}
export const MAX_USAGE_RESET_DELAY_MS = 2_147_000_000;

export function usageResetDelay(atSeconds: number, now: number): number {
  return Math.min(MAX_USAGE_RESET_DELAY_MS, Math.max(0, atSeconds * 1000 - now + 1));
}

export interface UsageTimerHost {
  set(callback: () => void | Promise<void>, delay: number): unknown;
  clear(timer: unknown): void;
}

export const USAGE_TIMER_HOST: UsageTimerHost = {
  set: (callback, delay) => setTimeout(() => void callback(), delay),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export class UsageResetTimer {
  private timer: unknown = null;

  constructor(private readonly host: UsageTimerHost = USAGE_TIMER_HOST) {}

  schedule(atSeconds: number | null, now: number, callback: () => void): void {
    this.dispose();
    if (atSeconds === null) {
      return;
    }
    this.timer = this.host.set(
      () => {
        this.timer = null;
        callback();
      },
      usageResetDelay(atSeconds, now),
    );
  }

  dispose(): void {
    if (this.timer === null) {
      return;
    }
    this.host.clear(this.timer);
    this.timer = null;
  }
}

export class UsageWriteQueue {
  private pending: Promise<void> = Promise.resolve();

  write(task: () => PromiseLike<void>): Promise<void> {
    const write = this.pending.then(() => task()).then(() => undefined);
    this.pending = write.catch(() => undefined);
    return write;
  }

  drain(): Promise<void> {
    return this.pending;
  }
}

// A limit and its reading time. Mid-turn events update limits independently,
// so an agent's limits can have different reading times.
export interface WindowReading extends RateLimit {
  readAt: number;
  // Requested account answers replace one another. Live events survive a cap-only answer
  // because that answer does not carry the response-header window the child just observed.
  source?: 'account' | 'event';
}

export interface SpendReading extends SpendCap {
  readAt: number;
}

// Everything the bar knows about one agent.
export interface AgentUsage {
  agent: string;
  plan: string;
  windows: WindowReading[];
  spend: SpendReading | null;
  creditResetsAtSeconds?: number | null;
  creditReadAt?: number;
  // The last requested answer, including one that confirmed there was no cap or window.
  // Partial mid-turn events do not move it.
  checkedAt: number | null;
  // A complete answer with rate windows can remove unscoped event limits.
  limitsCheckedAt?: number;
  profileTier?: string;
}

export type SavedAgentUsage = AgentUsage & { accountKey?: string };

export function withClaudeProfile(usages: AgentUsage[], tier: string, showHeading = false): AgentUsage[] {
  if (!tier) return usages;
  const plan = showHeading ? /(?:^|_)(ultra|max|pro|team|enterprise)(?:_|$)/i.exec(tier)?.[1].toLowerCase() : undefined;
  if (usages.some((usage) => usage.agent === 'claude')) {
    return usages.map((usage) =>
      usage.agent === 'claude' ? { ...usage, plan: usage.plan || plan || '', profileTier: tier } : usage,
    );
  }
  return plan
    ? [...usages, { agent: 'claude', plan, profileTier: tier, windows: [], spend: null, checkedAt: null }]
    : usages;
}

// Recognizes duration-based limit window names.
const MINUTE_WINDOW = /^(\d+)_minute$/;

const WINDOW_WORDS: Record<string, string> = {
  five_hour: '5h',
  seven_day: '7d',
};
const SPEND_LABEL = 'Credits';
const SPEND_SPOKEN = 'the credit cap';
const CURRENCY_SYMBOLS: Record<string, string> = { USD: '$' };

// An amount of money, from the minor units and exponent the agent reported. Grouping is
// fixed here so the same reading is worded the same way on machines with different locales.
export function moneyWord(minor: number, exponent: number, currency: string): string {
  const negative = minor < 0;
  const places = Number.isInteger(exponent) && exponent >= 0 && exponent <= 20 ? exponent : 2;
  const digits = Math.abs(Math.round(minor))
    .toString()
    .padStart(places + 1, '0');
  const split = digits.length - places;
  const whole = (places ? digits.slice(0, split) : digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = places ? `.${digits.slice(split)}` : '';
  const amount = `${negative ? '-' : ''}${whole}${fraction}`;
  const symbol = owns(CURRENCY_SYMBOLS, currency) ? CURRENCY_SYMBOLS[currency] : '';
  return symbol ? `${symbol}${amount}` : [currency, amount].filter(Boolean).join(' ');
}

// Formats a duration-based window name as compact minutes, hours, or days.
export function windowWord(window: string): string {
  if (owns(WINDOW_WORDS, window)) {
    return WINDOW_WORDS[window];
  }
  const found = MINUTE_WINDOW.exec(window);
  if (found) {
    const minutes = Number(found[1]);
    if (minutes < 60) {
      return `${minutes}m`;
    }
    // Round each unit before choosing its range. A duration of 1439 minutes rounds to a day, preventing a `24h` label.
    const hours = Math.round(minutes / 60);
    if (hours < 24) {
      return `${hours}h`;
    }
    return `${Math.round(minutes / 1440)}d`;
  }
  // A window neither agent has reported before. Said as it arrived rather than dropped: a
  // figure with a name the panel does not know is still the reader's own limit.
  return window.replace(/_/g, ' ');
}

// Recognizes windows whose names encode a duration.
// Codex duration names take precedence over group-based Claude fallback labels.
function statesDuration(window: string): boolean {
  return owns(WINDOW_WORDS, window) || MINUTE_WINDOW.test(window);
}

// Fallback groups for recognized window names when the agent supplies no group.
const WINDOW_GROUPS: Record<string, string> = { five_hour: 'session', seven_day: 'weekly' };

function groupOf(limit: RateLimit): string {
  if (limit.group) {
    return limit.group;
  }
  return owns(WINDOW_GROUPS, limit.window) ? WINDOW_GROUPS[limit.window] : '';
}

// Identify each limit by its group and scope.
// `weekly_all` in a request and `seven_day` in a mid-turn event name the same clock.
// Using their window names would display that limit twice. A limit with no group uses its window as its identity.
function limitKey(limit: RateLimit): string {
  return `${groupOf(limit) || limit.window}:${limit.scope}`;
}

// Fallback durations for Claude session and weekly groups without duration-based window names.
const GROUP_LABELS: Record<string, string> = {
  session: '5h',
  weekly: '7d',
};

// Uses a model scope verbatim as the label. Otherwise use a stated duration before a group fallback.
// Collapsed figures and expanded rows use the same label.
function lineLabel(limit: RateLimit): string {
  if (limit.scope) {
    return limit.scope;
  }
  if (statesDuration(limit.window)) {
    return windowWord(limit.window);
  }
  const group = groupOf(limit);
  return owns(GROUP_LABELS, group) ? GROUP_LABELS[group] : windowWord(limit.window);
}

const SPOKEN_DURATIONS: Record<string, string> = {
  '5h': '5-hour',
  '7d': 'weekly',
};

// Accessible wording for the limit's duration. A session or weekly limit uses the duration its label shows.
function spokenWindow(limit: RateLimit): string {
  if (!owns(GROUP_LABELS, groupOf(limit))) {
    return `the ${windowWord(limit.window)} window`;
  }
  const word = statesDuration(limit.window) ? windowWord(limit.window) : GROUP_LABELS[groupOf(limit)];
  return `the ${owns(SPOKEN_DURATIONS, word) ? SPOKEN_DURATIONS[word] : word} limit`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const A_MINUTE_MS = 60_000;
const AN_HOUR_MS = 60 * A_MINUTE_MS;
const A_DAY_MS = 24 * AN_HOUR_MS;

// Both wordings of one reset, which are always written together.
export interface ResetWords {
  resets: string;
  resetsExact: string;
}

// Returns the next UTC month start as Unix seconds for an expected credit reset.
export function nextMonthStartUtc(now: number): number {
  const current = new Date(now);
  return Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1) / 1000;
}

export function resetWord(atSeconds: number | null, now: number, expected = false): ResetWords {
  if (atSeconds === null) {
    return { resets: '', resetsExact: '' };
  }
  const at = atSeconds * 1000;
  const d = new Date(at);
  return {
    resets: `resets ${countdown(at - now)}`,
    resetsExact: `${expected ? 'expected ' : ''}${DAYS[d.getDay()]} ${formatClock(at)}, ${d.getDate()} ${MONTHS[d.getMonth()]}`,
  };
}

// Format a duration using the largest unit with at least one whole unit, rounded down. Durations under a minute produce no text.
// The usage bar uses this scale for resets and ages.
function lengthWord(span: number): string {
  if (span < A_MINUTE_MS) {
    return '';
  }
  if (span < AN_HOUR_MS) {
    return `${Math.floor(span / A_MINUTE_MS)}m`;
  }
  if (span < A_DAY_MS) {
    return `${Math.floor(span / AN_HOUR_MS)}h`;
  }
  return `${Math.floor(span / A_DAY_MS)}d`;
}

// Use the compact minute form for a reset less than a minute away.
function countdown(away: number): string {
  return `in ${lengthWord(away) || '<1m'}`;
}

export function foldUsage(current: AgentUsage | null, agent: string, reading: UsageReading): AgentUsage {
  const source = reading.complete ? 'account' : 'event';
  const windows = new Map<string, WindowReading>();
  for (const limit of reading.limits) windows.set(limitKey(limit), { ...limit, readAt: reading.readAt, source });
  return foldSharedUsage(
    current ?? undefined,
    {
      agent,
      plan: reading.plan,
      windows: [...windows.values()],
      spend: reading.spend ? { ...reading.spend, readAt: reading.readAt } : null,
      creditResetsAtSeconds: reading.creditResetsAtSeconds ?? null,
      ...(reading.creditResetsAtSeconds != null && { creditReadAt: reading.readAt }),
      checkedAt: reading.complete ? reading.readAt : null,
      ...(reading.complete && reading.limits.length > 0 && { limitsCheckedAt: reading.readAt }),
    },
    true,
  );
}

export function latestUsageRead(usage: AgentUsage): number {
  return Math.max(
    usage.checkedAt ?? -Infinity,
    usage.limitsCheckedAt ?? -Infinity,
    usage.creditReadAt ?? -Infinity,
    usage.spend?.readAt ?? -Infinity,
    ...usage.windows.map((w) => w.readAt),
  );
}

function omissionTime(usage: AgentUsage, window: WindowReading): number | null | undefined {
  return window.source !== 'event' ? usage.checkedAt : window.scope ? undefined : usage.limitsCheckedAt;
}

function withoutReading(usage: AgentUsage, key: string, window: WindowReading, equal = false): boolean {
  const cutoff = omissionTime(usage, window);
  return (
    cutoff != null &&
    (cutoff > window.readAt || (equal && cutoff === window.readAt)) &&
    !usage.windows.some((other) => other.readAt >= cutoff && limitKey(other) === key)
  );
}

export function foldSharedUsage(current: AgentUsage | undefined, incoming: AgentUsage, local = false): AgentUsage {
  if (!current) return incoming;
  const windows = new Map(current.windows.map((window) => [limitKey(window), window]));
  let changed = false;
  for (const [key, window] of windows) {
    if (withoutReading(incoming, key, window, local)) {
      windows.delete(key);
      changed = true;
    }
  }
  const wins = (next: number | null | undefined, previous: number | null | undefined) =>
    next != null && (previous == null || next > previous || (local && next === previous));
  for (const window of incoming.windows) {
    const key = limitKey(window);
    const previous = windows.get(key);
    if (!withoutReading(current, key, window) && wins(window.readAt, previous?.readAt)) {
      if (local && previous && wins(omissionTime(incoming, previous), previous.readAt)) windows.delete(key);
      windows.set(key, window);
      changed = true;
    }
  }
  const complete = wins(incoming.checkedAt, current.checkedAt);
  const limits = wins(incoming.limitsCheckedAt, current.limitsCheckedAt);
  const cap = wins(incoming.spend?.readAt ?? incoming.checkedAt, current.spend?.readAt ?? current.checkedAt);
  const credit =
    incoming.creditResetsAtSeconds != null &&
    (incoming.creditReadAt ?? latestUsageRead(incoming)) >
      (current.creditReadAt ?? (current.creditResetsAtSeconds == null ? -Infinity : latestUsageRead(current)));
  const plan = incoming.plan && (complete || !current.plan) ? incoming.plan : current.plan;
  if (!changed && !complete && !limits && !cap && !credit && plan === current.plan) return current;
  return {
    ...current,
    windows: [...windows.values()],
    checkedAt: complete ? incoming.checkedAt : current.checkedAt,
    ...(limits && { limitsCheckedAt: incoming.limitsCheckedAt }),
    spend: cap ? incoming.spend : current.spend,
    ...(credit && {
      creditResetsAtSeconds: incoming.creditResetsAtSeconds,
      creditReadAt: incoming.creditReadAt ?? latestUsageRead(incoming),
    }),
    plan,
  };
}

export function usageWithin(usage: AgentUsage, now: number, since = -Infinity): AgentUsage {
  const valid = (at: number | null | undefined) => at != null && at >= since && validUsageTime(at, now);
  const windows = usage.windows.filter(({ readAt }) => valid(readAt));
  const spend = valid(usage.spend?.readAt) ? usage.spend : null;
  const checkedAt = valid(usage.checkedAt) ? usage.checkedAt : null;
  const limitsCheckedAt = valid(usage.limitsCheckedAt) ? usage.limitsCheckedAt : undefined;
  const creditAt = usage.creditReadAt ?? latestUsageRead(usage);
  const credit = usage.creditResetsAtSeconds != null && valid(creditAt);
  if (
    windows.length === usage.windows.length &&
    spend === usage.spend &&
    checkedAt === usage.checkedAt &&
    limitsCheckedAt === usage.limitsCheckedAt &&
    (usage.creditResetsAtSeconds == null || credit)
  )
    return usage;
  return {
    ...usage,
    windows,
    spend,
    checkedAt,
    limitsCheckedAt,
    creditResetsAtSeconds: credit ? usage.creditResetsAtSeconds : null,
    creditReadAt: credit ? creditAt : undefined,
  };
}

const CLAUDE_PLAN_NAMES = new Map([
  ['pro', 'Pro plan'],
  ['max', 'Max plan'],
  ['ultra', 'Ultra plan'],
  ['team', 'Team plan'],
  ['enterprise', 'Enterprise plan'],
]);

const CODEX_PLAN_NAMES = new Map([
  ['plus', 'Plus plan'],
  ['pro', 'Pro plan'],
]);

// Claude's usage response reports `max` for both Max and Ultra. The local profile's rate limit tier tells them
// apart. A tier that contains `max_20x` or `ultra` names Ultra. The tier refines `max` only, so a Team or
// Enterprise seat with a max-like tier keeps its own plan name.
export function usagePlanLabel(usage: AgentUsage | undefined): string {
  if (!usage?.plan) {
    return '';
  }
  if (usage.agent === 'claude') {
    const tier = (usage.profileTier ?? '').toLowerCase();
    if (usage.plan === 'max' && (tier.includes('max_20x') || tier.includes('ultra'))) {
      return 'Ultra plan';
    }
    const name = CLAUDE_PLAN_NAMES.get(usage.plan);
    if (name) {
      return name;
    }
  }
  if (usage.agent === 'codex') {
    const name = CODEX_PLAN_NAMES.get(usage.plan);
    if (name) {
      return name;
    }
  }
  return `${usage.plan} plan`;
}

// A reading built from one free mid-turn event, which is one limit and no plan name.
export function limitReading(
  limit: RateLimit | null,
  readAt: number,
  creditResetsAtSeconds: number | null = null,
): UsageReading {
  return {
    plan: '',
    limits: limit ? [limit] : [],
    complete: false,
    spend: null,
    creditResetsAtSeconds,
    readAt,
  };
}

// Orders unscoped session limits, weekly limits, other limits, then model-scoped limits.
// Equal ranks retain reported order.
function rankOf(limit: RateLimit): number {
  if (limit.scope) {
    return 3;
  }
  const group = groupOf(limit);
  if (group === 'session') {
    return 0;
  }
  if (group === 'weekly') {
    return 1;
  }
  return 2;
}

// The model buckets the usage bar omits.
//
// Claude's `seven_day_overage_included` event names no model. Claude Code presents no row
// for it, while showing the account answer's named model limits. Codex live events can name
// a model bucket. Their scope keeps them distinct from the account limit in storage, but the
// account usage bar omits every scoped Codex window.
function isModelBucketWindow(agent: string, limit: RateLimit): boolean {
  return (!limit.scope && limit.window === 'seven_day_overage_included') || (agent === 'codex' && Boolean(limit.scope));
}

export const USAGE_TIMED_OUT = 'Usage reading timed out.';
// Why a reading is empty. An empty reading with neither reason ended before the agent answered, except where
// UsageBook drops the answer of a replaced source, which gives neither reason too.
export const USAGE_NOT_RETURNED = 'No usable usage reading was returned.';
export const USAGE_OTHER_LOGIN = 'No usage figures were found for this login.';

function noUsageReported(agent: string): string {
  return `${agentLabel(agent)} did not report any usage`;
}

// The reasons that make up the whole status, so the state's own words do not repeat them.
function wholeStatus(agent: string, phase: string, detail: string): string | undefined {
  if (phase === 'failed' && detail === USAGE_TIMED_OUT) return 'Usage reading timed out';
  if (phase !== 'empty') return undefined;
  if (detail === USAGE_NOT_RETURNED) return noUsageReported(agent);
  if (detail === USAGE_OTHER_LOGIN) return 'No usage figures for this login';
  return 'Usage reading ended before an answer came';
}

// Returns displayed windows whose reset has not passed, in reading order.
function liveLimits(usage: AgentUsage, now: number): WindowReading[] {
  return usage.windows
    .filter((w) => !isModelBucketWindow(usage.agent, w))
    .filter((w) => w.resetsAtSeconds === null || w.resetsAtSeconds * 1000 > now)
    .sort((a, b) => rankOf(a) - rankOf(b));
}

function liveCreditReset(at: number | null | undefined, now: number): number | null {
  if (at == null || at * 1000 <= now || at * 1000 > now + 365 * 24 * 60 * 60 * 1000) {
    return null;
  }
  return at;
}

// Claude calls its monetary credit window `overage`. It is the reset clock for the spend
// cap, not another limit to draw beside that cap.
function isCreditWindow(limit: RateLimit): boolean {
  return !limit.scope && limit.window === 'overage';
}

function percentOf(utilization: number): number {
  return Math.min(100, wholePercent(utilization));
}

function agentLabel(agent: string): string {
  return owns(USAGE_AGENT_NAMES, agent) ? USAGE_AGENT_NAMES[agent] : agent;
}

// The agents in the order they are offered in, with any the table does not name after them,
// in the order they arrived.
function agentOrder(agents: Iterable<string>): string[] {
  const seen = [...new Set(agents)];
  return [...USAGE_AGENT_ORDER.filter((a) => seen.includes(a)), ...seen.filter((a) => !USAGE_AGENT_ORDER.includes(a))];
}

// Prepares the usage bar for all supplied agents with a displayed window or spend cap.
// Returns null when no groups remain. Session selection does not narrow account usage.
export function usageBar(usages: AgentUsage[], now: number, refresh?: UsageRefresh | null): UsageBar | null {
  const byAgent = new Map(usages.map((u) => [u.agent, u]));
  const briefs: UsageBrief[] = [];
  const groups: UsageGroup[] = [];
  // The shared age names the oldest displayed reading, including retained account caps.
  let readAt = Number.POSITIVE_INFINITY;
  const groupStatuses: Record<string, string> = {};
  const statuses = Object.fromEntries(
    Object.entries(refresh?.agents ?? {})
      .filter(([, state]) => !state.superseded && !['discovering', 'excluded'].includes(state.phase))
      .map(([agent, state]) => {
        const text = {
          discovering: '',
          excluded: '',
          unavailable: '',
          queued: 'Queued',
          waiting: 'Waiting for current work',
          reading: 'Reading usage',
          success: 'Usage read',
          // Every empty reading takes a whole status below.
          empty: '',
          failed: 'Usage reading failed',
        }[state.phase];
        groupStatuses[agent] =
          wholeStatus(agent, state.phase, state.detail) ??
          (text ? `${text}${state.detail ? `. ${state.detail}` : ''}` : '');
        const status = groupStatuses[agent];
        const named = status.startsWith(agentLabel(agent));
        return [agent, status && !named ? `${agentLabel(agent)}: ${status}` : status];
      }),
  );
  for (const agent of agentOrder([...byAgent.keys(), ...Object.keys(statuses)])) {
    const usage = byAgent.get(agent);
    const live = usage ? liveLimits(usage, now) : [];
    const spend = usage?.spend ?? null;
    if (
      (!usage ||
        (!live.length && !spend && !(usage.profileTier && !usage.windows.length && usage.checkedAt === null))) &&
      !statuses[agent] &&
      refresh?.agents[agent]?.phase !== 'unavailable'
    ) {
      continue;
    }
    let agentReadAt = Number.POSITIVE_INFINITY;
    const creditWindow = live.find(isCreditWindow) ?? null;
    const rateWindows = live.filter((limit) => !isCreditWindow(limit));
    const label = agentLabel(agent);
    const figures: UsageFigure[] = [];
    const spoken: string[] = [];
    const lines: UsageLine[] = [];
    for (const limit of rateWindows) {
      readAt = Math.min(readAt, limit.readAt);
      agentReadAt = Math.min(agentReadAt, limit.readAt);
      const percent = percentOf(limit.utilization);
      const band = bandForPercent(percent);
      const level = band ? band.level : null;
      const { resets, resetsExact } = resetWord(limit.resetsAtSeconds, now);
      const name = lineLabel(limit);
      lines.push({
        key: `${agent}:${limitKey(limit)}`,
        label: name,
        percent,
        fill: percent,
        level,
        resets,
        resetsExact,
        detail: '',
        // Include utilization, relative reset, and exact reset time in the accessible name.
        // Tooltip-only reset text would be unavailable to screen-reader users.
        name: [`${name}, ${percent}% used`, resets, resetsExact].filter(Boolean).join(', '),
      });
      if (limit.scope) {
        continue;
      }
      figures.push({ percent, unit: name, level });
      spoken.push(`${percent}% of ${spokenWindow(limit)}`);
    }
    if (spend || creditWindow) {
      if (spend) {
        readAt = Math.min(readAt, spend.readAt);
        agentReadAt = Math.min(agentReadAt, spend.readAt);
      }
      if (creditWindow) {
        readAt = Math.min(readAt, creditWindow.readAt);
        agentReadAt = Math.min(agentReadAt, creditWindow.readAt);
      }
      const percent = percentOf(spend?.utilization ?? creditWindow!.utilization);
      const band = bandForPercent(percent);
      const level = band ? band.level : null;
      const reportedReset =
        liveCreditReset(creditWindow?.resetsAtSeconds, now) ?? liveCreditReset(usage?.creditResetsAtSeconds, now);
      const { resets, resetsExact } = resetWord(reportedReset ?? nextMonthStartUtc(now), now, reportedReset === null);
      const detail = spend
        ? `${moneyWord(spend.usedMinor, spend.exponent, spend.currency)} of ` +
          moneyWord(spend.limitMinor, spend.exponent, spend.currency)
        : '';
      lines.push({
        key: `${agent}:spend`,
        label: SPEND_LABEL,
        percent,
        fill: percent,
        level,
        resets,
        resetsExact,
        detail,
        name: [`${SPEND_LABEL}, ${percent}% used`, resets, resetsExact, detail].filter(Boolean).join(', '),
      });
      figures.push({ percent, unit: SPEND_LABEL.toLowerCase(), level });
      spoken.push(`${percent}% of ${SPEND_SPOKEN}`);
    }
    // Keep agents with only model-scoped limits in their own group. Omit them from the collapsed line, which has no account-wide figure for them.
    if (figures.length) {
      briefs.push({ agent, label, figures, name: [label, ...spoken].join(', ') });
    }
    // The latest complete answer held no limits. An account without limits keeps the plain line.
    const answeredWithout =
      usage?.checkedAt != null && !usage.windows.length && !spend && refresh?.agents[agent]?.phase !== 'unavailable';
    groups.push({
      agent,
      label,
      ...(answeredWithout ? { none: noUsageReported(agent) } : {}),
      plan: usage ? usagePlanLabel(usage) : '',
      age:
        Number.isFinite(agentReadAt) && now - agentReadAt > USAGE_FRESH_MS
          ? `${lengthWord(now - agentReadAt)} ago`
          : '',
      lines,
      exact: Number.isFinite(agentReadAt) ? new Date(agentReadAt).toLocaleString() : '',
      status: ['failed', 'empty'].includes(refresh?.agents[agent]?.phase ?? '') ? (groupStatuses[agent] ?? '') : '',
    });
  }
  if (!groups.length) {
    return null;
  }
  const stale = now - readAt > USAGE_FRESH_MS;
  // How old the figures are, on the ladder the reset times are drawn on. Empty inside the
  // fresh window, where the age is not a signal the reader can act on.
  const age = stale ? `updated ${lengthWord(now - readAt)} ago` : '';
  // The control that reads again uses the oldest displayed reading.
  const readWord = Number.isFinite(readAt) ? age || 'updated just now' : '';
  // Adds the reading's clock time to stale accessible age wording.
  const spokenAge = stale ? `${age}, ${formatClock(readAt)}` : '';
  const said = [
    briefs.length ? briefs.map((b) => b.name).join('. ') : 'Account usage',
    spokenAge,
    ...Object.values(statuses),
  ]
    .filter(Boolean)
    .join(', ');
  const busy = Object.values(refresh?.agents ?? {}).some((state) =>
    ['discovering', 'queued', 'waiting', 'reading'].includes(state.phase),
  );
  const summary = Object.values(statuses).filter(Boolean).join('. ');
  return {
    briefs,
    groups,
    age,
    read: busy ? 'Reading usage' : readWord ? `${readWord} · refresh` : 'refresh',
    name: said ? `${said}. Press to show every limit.` : 'Press to show every limit.',
    ...(refresh
      ? {
          refresh: {
            id: refresh.id,
            busy,
            // The button's text says `refresh`, so its name adds only outcomes and progress.
            name: [summary, busy ? 'Reading usage' : ''].filter(Boolean).join('. '),
            announcement: busy ? '' : summary,
          },
        }
      : {}),
  };
}

// One turn as the transcript poll sees it, which is all `agentsWithNewTurns` needs of it.
export interface TurnMark {
  id: string;
  agent: string;
  finished: boolean;
}

// Returns agents with newly observed finished turns and the updated seen-id set.
// An empty seen set primes history without requesting usage reads.
// Unfinished turns enter neither the result nor the seen set until completion.
export function agentsWithNewTurns(
  seen: ReadonlySet<string>,
  turns: readonly TurnMark[],
): { agents: string[]; seen: Set<string> } {
  const priming = seen.size === 0;
  const next = new Set(seen);
  const gained: string[] = [];
  for (const turn of turns) {
    if (!turn.finished) {
      continue;
    }
    if (!priming && !next.has(turn.id)) {
      gained.push(turn.agent);
    }
    next.add(turn.id);
  }
  return { agents: agentOrder(gained), seen: next };
}

// Retains account readings per agent. Each bar projection uses the caller's current clock.
export class UsageBook {
  private readonly byAgent = new Map<string, AgentUsage>();
  private readonly keys = new Map<string, string | null>();
  private readonly saved = new Map<string, SavedAgentUsage>();
  private discoveryRevision = 0;
  private readonly record: ((agent: string, reading: UsageReading) => void) | undefined;
  // Agents with failed usage reads. Suppress repeated automatic requests until a forced read.
  private readonly silent = new Set<string>();
  private readonly sources = new Map<
    string,
    { source: number; revision: number; supported: boolean; pending: boolean }
  >();

  canDiscover(agent: string, source: number, liveSources?: readonly number[]): boolean {
    if (agent !== 'codex') return true;
    const previous = this.sources.get(agent);
    return (
      !previous || source >= previous.source || (liveSources !== undefined && !liveSources.includes(previous.source))
    );
  }

  beginDiscovery(agent: string, source: number, liveSources?: readonly number[]): number {
    if (agent !== 'codex') return 1;
    const previous = this.sources.get(agent);
    if (!this.canDiscover(agent, source, liveSources)) return 0;
    const revision = ++this.discoveryRevision;
    this.sources.set(agent, { source, revision, supported: previous?.supported ?? true, pending: true });
    return revision;
  }

  resolveDiscovery(agent: string, source: number, revision: number, supported: boolean): boolean {
    if (agent !== 'codex') return true;
    const current = this.sources.get(agent);
    if (!current || current.source !== source || current.revision !== revision) return false;
    current.supported = supported;
    current.pending = false;
    if (!supported) {
      this.byAgent.delete(agent);
      this.saved.delete(agent);
      this.silent.delete(agent);
    }
    return true;
  }

  accepts(agent: string, source?: number): boolean {
    if (agent !== 'codex') return true;
    const current = this.sources.get(agent);
    return !current || (current.supported && !current.pending && (source === undefined || source === current.source));
  }

  excluded(agent: string): boolean {
    return this.sources.get(agent)?.supported === false;
  }

  constructor(
    seed: readonly SavedAgentUsage[] = [],
    record?: (agent: string, reading: UsageReading) => void,
    private readonly folders?: Readonly<Record<string, string>>,
    private readonly share?: (usage: AgentUsage, account: UsageAccount) => void,
    private resetAt = -Infinity,
    private readonly now: () => number = Date.now,
  ) {
    this.record = record;
    const openedAt = this.now();
    const cutoff = this.resetCutoff(openedAt);
    for (const snapshot of seed) {
      const usage = usageWithin(snapshot, openedAt, cutoff);
      if (!Number.isFinite(latestUsageRead(usage))) continue;
      if (!folders) this.byAgent.set(usage.agent, usage);
      else if (snapshot.accountKey && USAGE_KEY_PATTERN.test(snapshot.accountKey)) {
        this.saved.set(usage.agent, { ...usage, accountKey: snapshot.accountKey });
      }
    }
  }

  accountKey(agent: string): string | null {
    return this.keys.get(agent) ?? null;
  }

  setAccount(agent: string, key: string | null): boolean {
    if (this.keys.has(agent) && this.keys.get(agent) === key) return false;
    this.keys.set(agent, key);
    const saved = this.saved.get(agent);
    this.dropAccountUsage(agent);
    if (key && saved?.accountKey === key) this.byAgent.set(agent, saved);
    return true;
  }

  resetDiscovery(agent: string): void {
    this.sources.delete(agent);
    this.silent.delete(agent);
  }

  private dropAccountUsage(agent: string): void {
    this.byAgent.delete(agent);
    this.saved.delete(agent);
    this.resetDiscovery(agent);
  }

  matchesFolder(agent: string, account: UsageAccount): boolean {
    return this.folders?.[agent] === account.folder;
  }

  matchesAccount(agent: string, account: UsageAccount): boolean {
    return (
      account.key === this.accountKey(agent) &&
      (account.key !== null || (agent === 'claude' && this.matchesFolder(agent, account)))
    );
  }

  admit(agent: string, account: UsageAccount, reading: UsageReading, source?: number): boolean {
    if (!this.matchesAccount(agent, account) || !this.accepts(agent, source)) return false;
    return this.note(agent, reading, source, account);
  }

  finishRead(
    agent: string,
    answer: AccountUsageRead,
    source: number,
    failure = '',
    emptyIsSilent = true,
  ): {
    phase: 'success' | 'empty' | 'failed' | 'unavailable' | 'excluded';
    detail: string;
  } {
    const { account, reading } = answer;
    if (!this.accepts(agent, source)) return { phase: this.excluded(agent) ? 'excluded' : 'empty', detail: '' };
    if (!this.matchesAccount(agent, account)) {
      return { phase: 'empty', detail: account.refusal === 'missing' ? USAGE_NOT_RETURNED : USAGE_OTHER_LOGIN };
    }
    if (reading && reading !== 'unavailable' && this.note(agent, reading, source, account)) {
      return { phase: 'success', detail: '' };
    }
    if (failure || reading === 'unavailable' || emptyIsSilent) this.noteSilent(agent);
    if (failure) return { phase: 'failed', detail: failure };
    if (reading === 'unavailable') return { phase: 'unavailable', detail: '' };
    return { phase: 'empty', detail: USAGE_NOT_RETURNED };
  }

  snapshot(): SavedAgentUsage[] {
    const now = this.now();
    const cutoff = this.resetCutoff(now);
    const result: SavedAgentUsage[] = [...this.saved.values()]
      .map((usage) => usageWithin(usage, now, cutoff))
      .filter((usage) => Number.isFinite(latestUsageRead(usage)));
    for (const usage of this.usages()) {
      const key = this.accountKey(usage.agent);
      if (key) result.push({ ...usage, accountKey: key });
    }
    return result;
  }

  note(agent: string, reading: UsageReading, source?: number, account?: UsageAccount): boolean {
    if (!this.accepts(agent, source) || !validUsageTime(reading.readAt, this.now())) return false;
    try {
      this.record?.(agent, reading);
    } catch {
      // Historical recording failures leave current account figures available.
    }
    const folded = foldUsage(this.currentUsage(agent) ?? null, agent, reading);
    this.byAgent.set(agent, folded);
    this.silent.delete(agent);
    if (account?.key) this.share?.(folded, account);
    return true;
  }

  importUsage(shared: AgentUsage, accountKey: string): boolean {
    const { agent } = shared;
    if (accountKey !== this.accountKey(agent) || !this.accepts(agent)) return false;
    const now = this.now();
    const incoming = usageWithin(shared, now, this.resetCutoff(now));
    if (!Number.isFinite(latestUsageRead(incoming))) return false;
    const current = this.currentUsage(agent);
    const merged = foldSharedUsage(current, incoming);
    if (merged === current) return false;
    this.byAgent.set(agent, merged);
    this.silent.delete(agent);
    return true;
  }

  codexRefreshDue(now: number, age: number): string | null {
    const key = this.accountKey('codex');
    const usage = this.currentUsage('codex');
    if (!key || !usage || !this.accepts('codex')) return null;
    const readings = liveLimits(usage, now).filter((window) => !isCreditWindow(window));
    if (!readings.length && !usage.spend) return null;
    const newest = Math.max(
      usage.checkedAt ?? -Infinity,
      usage.spend?.readAt ?? -Infinity,
      ...readings.map(({ readAt }) => readAt),
    );
    return now - newest >= age ? key : null;
  }

  // Marks an agent as unavailable without discarding its last reading.
  noteSilent(agent: string): void {
    this.silent.add(agent);
  }

  // Selects agents with no fresh complete reading, excluding failed automatic reads.
  // A forced read clears their failed state and includes every requested agent.
  toAsk(agents: readonly string[], now: number, force: boolean): string[] {
    if (force) {
      for (const agent of agents) this.silent.delete(agent);
      return [...agents];
    }
    return agents.filter((agent) => {
      if (this.sources.get(agent)?.supported === false) return false;
      if (this.silent.has(agent)) {
        return false;
      }
      const checkedAt = this.currentUsage(agent)?.checkedAt ?? null;
      if (checkedAt === null) {
        return true;
      }
      return now - checkedAt > USAGE_FRESH_MS;
    });
  }

  usages(): AgentUsage[] {
    return [...this.byAgent.keys()].flatMap((agent) => this.currentUsage(agent) ?? []);
  }

  discardInvalidReadings(): boolean {
    let changed = false;
    for (const [agent, previous] of this.byAgent) {
      if (this.currentUsage(agent) !== previous) changed = true;
    }
    return changed;
  }

  currentUsage(agent: string): AgentUsage | undefined {
    const current = this.byAgent.get(agent);
    if (!current) return undefined;
    const now = this.now();
    const usage = usageWithin(current, now, this.resetCutoff(now));
    if (!Number.isFinite(latestUsageRead(usage))) {
      this.byAgent.delete(agent);
      return undefined;
    }
    if (usage !== current) this.byAgent.set(agent, usage);
    return usage;
  }

  private resetCutoff(now: number): number {
    if (!validUsageTime(this.resetAt, now)) this.resetAt = -Infinity;
    return this.resetAt;
  }

  clear(now = this.now()): void {
    this.resetAt = now;
    this.byAgent.clear();
    this.saved.clear();
    this.silent.clear();
    this.sources.clear();
  }

  // A window the bar does not draw sets no timer. The computed credit reset does, because
  // the row needs a repaint at the month boundary even when no new reading arrives.
  nextReset(now: number): number | null {
    const usages = this.usages();
    const future = usages
      .flatMap((usage) => usage.windows.filter((w) => !isModelBucketWindow(usage.agent, w) && !isCreditWindow(w)))
      .map((window) => window.resetsAtSeconds)
      .filter((at): at is number => at !== null && at * 1000 > now);
    for (const usage of usages) {
      const creditWindow = liveLimits(usage, now).find(isCreditWindow) ?? null;
      const reportedReset =
        liveCreditReset(creditWindow?.resetsAtSeconds, now) ?? liveCreditReset(usage.creditResetsAtSeconds, now);
      if (usage.spend || creditWindow) {
        future.push(reportedReset ?? nextMonthStartUtc(now));
      }
    }
    return future.length ? Math.min(...future) : null;
  }

  bar(now: number): UsageBar | null {
    return usageBar(this.usages(), now);
  }
}

// Shares the context caution thresholds with the usage bar.
export { CONTEXT_BANDS };
