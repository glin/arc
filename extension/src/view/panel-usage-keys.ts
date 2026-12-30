// The closed lists behind the panel usage keys that name a category. The page and the host both check a key against
// these lists, so no label, identifier, path, or control name can enter the usage files through a category key.

import {
  RAIL_ACTIVE_WINDOWS,
  railQueryActiveWindow,
  railQueryLens,
  type RailActiveWindow,
} from '../domain/rail-filters.ts';
import { RAIL_SORTS, type RailSort } from '../domain/rail-sort.ts';
import { RAIL_DENSITIES, RAIL_GROUP_BY, type RailDensity, type RailGroupBy } from './rail.ts';

// The panel stops counting focused time this long after the last key, pointer press, or wheel turn.
export const USAGE_IDLE_MS = 120_000;

// What the session list shows, as far as a usage key tells.
export const USAGE_FILTERS = [
  'all',
  'running',
  'unread',
  'input',
  'active-1h',
  'active-3h',
  'active-6h',
  'active-12h',
  'active-today',
  'active-2d',
  'active-other',
  'custom',
] as const;
export type UsageFilter = (typeof USAGE_FILTERS)[number];

export const USAGE_CARD_TOGGLES = ['expand', 'collapse'] as const;
export const USAGE_POPOVERS = [
  'files',
  'commits',
  'agents',
  'dispatched',
  'cost',
  'context',
  'duration',
  'rate',
  'tokens',
  'cache-expiry',
  'tools',
  'skills',
  'other',
] as const;
// How long ago an opened turn started: under 1 hour, under 24 hours, under 7 days, or longer.
export const USAGE_CARD_AGES = ['hour', 'day', 'week', 'older'] as const;
// What asked for older turns: a press on the control, or the control coming near the view.
export const USAGE_OLDER_REQUESTS = ['press', 'auto'] as const;
export type UsageOlderRequest = (typeof USAGE_OLDER_REQUESTS)[number];
export const USAGE_LINKS = ['web', 'citation', 'path'] as const;
export const USAGE_SHOW_SOURCES = [
  ...USAGE_FILTERS.map((filter) => `list-${filter}`),
  'search',
  'subagent',
  'dispatched',
  'response',
  'other',
] as const;

// The settings the host samples once for each window and local day.
export interface UsageSettings {
  filter: UsageFilter;
  window: RailActiveWindow;
  sort: RailSort;
  group: RailGroupBy;
  rows: RailDensity;
}

// What the page tells the host about focused use of the session list.
export interface UsageFocusReport {
  // The page's own document identifier, which the host checks against the document it admitted.
  document: string;
  // Whether the session list is shown, the page is visible and in focus, and the host shows the panel.
  active: boolean;
  filter: UsageFilter;
  // Milliseconds since the last key, pointer press, or wheel turn, at most USAGE_IDLE_MS.
  idle: number;
  // Present while the page is active and its last activity is recent.
  settings?: UsageSettings;
}

const SETTING_VALUES: Record<keyof UsageSettings, readonly string[]> = {
  filter: USAGE_FILTERS,
  window: RAIL_ACTIVE_WINDOWS,
  sort: RAIL_SORTS,
  group: RAIL_GROUP_BY,
  rows: RAIL_DENSITIES,
};

export const USAGE_SETTING_NAMES = Object.keys(SETTING_VALUES) as (keyof UsageSettings)[];

export function usageSettingAccepted(setting: string, value: unknown): boolean {
  const values = (SETTING_VALUES as Record<string, readonly string[] | undefined>)[setting];
  return !!values && typeof value === 'string' && values.includes(value);
}

const FAMILIES: Record<string, readonly string[]> = {
  'view:card': USAGE_CARD_TOGGLES,
  'view:card-age': USAGE_CARD_AGES,
  'view:popover': USAGE_POPOVERS,
  'view:popover-held': USAGE_POPOVERS,
  'view:older': USAGE_OLDER_REQUESTS,
  'view:link': USAGE_LINKS,
  'view:show': USAGE_SHOW_SOURCES,
};

// The names that the host alone writes: focused time, starting settings, setting changes, prompt box choices, and the
// Compact when idle choice of a session.
const HOST_NAMES = ['view:filter-ms', 'view:start-', 'view:set-', 'view:pick', 'view:session-idle-compact'];

// Whether a page may post this count name.
// A name of a category family must hold one of the family's values. Other names keep their older rules.
export function usageCategoryAccepted(name: string): boolean {
  if (HOST_NAMES.some((prefix) => name.startsWith(prefix))) return false;
  const at = name.indexOf('=');
  const family = at > 0 ? FAMILIES[name.slice(0, at)] : FAMILIES[name];
  return !family || (at > 0 && family.includes(name.slice(at + 1)));
}

// The popover kind of a turn card figure, from its metric name.
export function usagePopoverKind(metric: string | undefined): string {
  return (USAGE_POPOVERS as readonly string[]).includes(metric ?? '') ? metric! : 'other';
}

const HOUR_MS = 3_600_000;

// The age band of a turn that started this many milliseconds ago.
export function usageCardAge(ms: number): (typeof USAGE_CARD_AGES)[number] {
  if (ms < HOUR_MS) return 'hour';
  if (ms < 24 * HOUR_MS) return 'day';
  return ms < 7 * 24 * HOUR_MS ? 'week' : 'older';
}

// The usage category of a session list query. Runs when the query changes.
export function usageFilterOf(query: string): UsageFilter {
  if (!query.trim()) return 'all';
  const lens = railQueryLens(query);
  if (!lens) return 'custom';
  if (lens !== 'active') return lens;
  const window = railQueryActiveWindow(query);
  if (!window) return 'active-other';
  const name = window.unit === 'today' ? 'active-today' : `active-${window.count}${window.unit === 'hour' ? 'h' : 'd'}`;
  return (USAGE_FILTERS as readonly string[]).includes(name) ? (name as UsageFilter) : 'active-other';
}
