// Build host-to-panel messages from values the host already holds.
// The host selects the inputs. This module defines message shapes without reading files or clocks.
// Payload measurements use these same message shapes.

import type { TurnBookmark } from './view/bookmarks';
import type { SavedView } from './domain/views.ts';
import type { SavedRailFilter } from './domain/rail-filters.ts';
import {
  SessionStatChip,
  type CacheExpiryCountFact,
  type SessionContextDetail,
  type SessionCostTotal,
} from './turncard';
import { LabelCount, labelCounts } from './turnlabels';
import { RailCacheMark, RailCard, UnsentInput, railSessions, sessionStatsOf } from './turnrail';
import { NewCount } from './turnread';
import type { RailStatus } from './view/rail.ts';
import { autoCompactSettings } from './view/idle-compaction.ts';
import { timelineLayout } from './view/timeline-layout.ts';

// One session row in session list order, as read by railSessions.
export interface PayloadSessionRow {
  id: string;
  persisted: boolean;
  label: string;
  // The session list card's name, limited to 200 characters. Present only when it differs from label.
  // railSessions uses this name. Popover headings, prompt box targets, and loading messages use label.
  railName?: string;
  agent: string;
  when: string;
  at: number;
  relative: string;
  agentRun?: boolean | null;
}

export interface RailPayloadInput {
  sessions: readonly PayloadSessionRow[];
  counts: ReadonlyMap<string, NewCount>;
  newest: ReadonlyMap<string, number>;
  statuses: ReadonlyMap<string, RailStatus>;
  runningSince: ReadonlyMap<string, number>;
  // Live open-child counts by session for subagents cards.
  openChildren: ReadonlyMap<string, number>;
  // Live background-command counts by session for background cards.
  backgroundCommands: ReadonlyMap<string, number>;
  hidden: ReadonlySet<string>;
  showing: string | null;
  pinnedTop: ReadonlySet<string>;
  unsent: ReadonlyMap<string, UnsentInput>;
  // Separate stat sources shared by session headings and session list cards.
  // sessionStatsOf selects each metric's source. Callers must preserve that selection.
  parsedStats: Readonly<Record<string, readonly SessionStatChip[]>>;
  metadataStats: Readonly<Record<string, readonly SessionStatChip[]>>;
  lifetimeStats: Readonly<Record<string, readonly SessionStatChip[]>>;
  lifetimeContextDetails?: Readonly<Record<string, SessionContextDetail>>;
  // Recorded costs remain independent of visible chips.
  // Exact zero omits the chip but supports cost comparisons. A missing total supports neither comparison.
  lifetimeCosts: Readonly<Record<string, SessionCostTotal>>;
  // Exact cache-expiry return counts for cache-expiry: queries, paired with lower-bound status.
  // Null or absent values support neither comparison. railSessions treats an absent record as empty.
  lifetimeCacheExpiry?: Readonly<Record<string, CacheExpiryCountFact | null>>;
  labels: Readonly<Record<string, readonly string[]>>;
  caches: Readonly<Record<string, RailCacheMark | null>>;
  // Reader-saved views participate in the session list input comparison.
  // A view change must reach other hosts even when session cards remain unchanged.
  views: readonly SavedView[];
  railFilters: readonly SavedRailFilter[];
  // Clock for session list wording. Running-session dates change after local midnight.
  now: number;
}

export interface RailPayload {
  rail: RailCard[];
  stats: Record<string, SessionStatChip[]>;
  labels: LabelCount[];
  views: readonly SavedView[];
  railFilters: readonly SavedRailFilter[];
}

// Inputs contain immutable identities or snapshots of mutable values.
export class PayloadRows<T> {
  private rows = new Map<string, { inputs: readonly unknown[]; value: T }>();

  read(id: string, inputs: readonly unknown[], build: () => T): T {
    const held = this.rows.get(id);
    if (held && held.inputs.length === inputs.length && inputs.every((value, at) => value === held.inputs[at]))
      return held.value;
    const value = build();
    this.rows.set(id, { inputs, value });
    return value;
  }

  retain(ids: ReadonlySet<string>): void {
    for (const id of this.rows.keys()) if (!ids.has(id)) this.rows.delete(id);
  }

  clear(): void {
    this.rows.clear();
  }

  fork(): PayloadRows<T> {
    const next = new PayloadRows<T>();
    next.rows = new Map(this.rows);
    return next;
  }
}

// One selection's complete payload, with independently compared row inputs.
export class RailPayloadRows {
  private rows: PayloadRows<{ rail?: RailCard; stats?: SessionStatChip[] }>;
  payload: RailPayload | undefined;

  constructor(previous?: RailPayloadRows) {
    this.rows = previous?.rows.fork() ?? new PayloadRows();
  }

  read(input: RailPayloadInput, build = railPayload): RailPayload {
    const sessions = new Map(input.sessions.map((row) => [row.id, row]));
    if (sessions.size !== input.sessions.length) {
      this.rows.clear();
      return (this.payload = build(input));
    }
    const statIds = new Set([
      ...Object.keys(input.metadataStats),
      ...Object.keys(input.parsedStats),
      ...Object.keys(input.lifetimeStats),
    ]);
    const ids = new Set([...sessions.keys(), ...statIds]);
    const changed = new Set<string>();
    const values = new Map<string, { rail?: RailCard; stats?: SessionStatChip[] }>();
    for (const id of ids) {
      const count = input.counts.get(id);
      const unsent = input.unsent.get(id);
      const inputs = [
        sessions.get(id),
        statIds.has(id),
        count?.count,
        count?.atLeast,
        input.newest.get(id),
        input.statuses.get(id),
        input.runningSince.get(id),
        input.openChildren.get(id),
        input.backgroundCommands.get(id),
        input.hidden.has(id),
        input.showing === id,
        input.pinnedTop.has(id),
        unsent?.prompt,
        unsent?.comments,
        JSON.stringify(input.parsedStats[id]),
        input.metadataStats[id],
        input.lifetimeStats[id],
        input.lifetimeContextDetails?.[id],
        input.lifetimeCosts[id],
        input.lifetimeCacheExpiry?.[id],
        JSON.stringify(input.labels[id]),
        JSON.stringify(input.caches[id]),
      ];
      values.set(
        id,
        this.rows.read(id, inputs, () => {
          changed.add(id);
          return {};
        }),
      );
    }
    this.rows.retain(ids);
    const patch = build(input, changed);
    for (const row of patch.rail) values.get(row.id)!.rail = row;
    for (const [id, stats] of Object.entries(patch.stats)) values.get(id)!.stats = stats;
    const rail = input.sessions.map((row) => values.get(row.id)!.rail!);
    return (this.payload = {
      ...patch,
      rail: [
        ...rail.filter((row) => !row.archived && row.pinnedTop),
        ...rail.filter((row) => !row.archived && !row.pinnedTop),
        ...rail.filter((row) => row.archived),
      ],
      stats: Object.fromEntries([...statIds].map((id) => [id, values.get(id)!.stats!])),
    });
  }
}

// Compare session list inputs before building the message.
// RAIL_INPUT_HOLDS selects serialized values, object identities, row identities, or the local day for each field.
// Change identities when identity-compared input contents change.
export interface RailInputKey {
  readonly held: readonly unknown[];
  // Where each field's values end in `held`, and each field's print, in RAIL_INPUT_HOLDS order. A held field has a null print.
  // Each print is the field's only serialization. Equality and the changed-field counts both compare it.
  readonly heldEnds: readonly number[];
  readonly prints: readonly (string | null)[];
}

// Comparison policy for every session list input field.
const RAIL_INPUT_HOLDS: {
  readonly [Field in keyof Required<RailPayloadInput>]: 'print' | 'same' | 'each' | 'entries' | 'day';
} = {
  sessions: 'each',
  counts: 'print',
  newest: 'print',
  statuses: 'print',
  runningSince: 'print',
  openChildren: 'print',
  backgroundCommands: 'print',
  hidden: 'print',
  showing: 'print',
  pinnedTop: 'print',
  unsent: 'print',
  parsedStats: 'print',
  metadataStats: 'entries',
  lifetimeStats: 'same',
  lifetimeContextDetails: 'same',
  lifetimeCosts: 'same',
  lifetimeCacheExpiry: 'same',
  labels: 'print',
  caches: 'print',
  views: 'print',
  railFilters: 'print',
  now: 'day',
};

// Local calendar day, current offset, and zone identity used by session list wording.
export function railWordingDay(now: number): string {
  const date = new Date(now);
  return `${date.toDateString()} ${date.getTimezoneOffset()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
}

// The instants at which session list rows change their age wording or cache mark, as a binary min-heap. One session can hold
// several instants. An instant past its row's change only asks for one more computation of that row.
export interface RailClock {
  at: number[];
  ids: string[];
}

export function railClockOf(entries: Iterable<readonly [id: string, at: number]>): RailClock {
  const clock: RailClock = { at: [], ids: [] };
  for (const [id, at] of entries) {
    clock.at.push(at);
    clock.ids.push(id);
  }
  for (let index = (clock.at.length >> 1) - 1; index >= 0; index--) siftDown(clock, index);
  return clock;
}

// The sessions with an instant at or before `now`, without changing the clock. The walk visits only those instants and
// their children.
export function railClockDue(clock: RailClock, now: number): Set<string> {
  const due = new Set<string>();
  const pending = clock.at.length && clock.at[0] <= now ? [0] : [];
  for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
    due.add(clock.ids[index]);
    for (const child of [2 * index + 1, 2 * index + 2])
      if (child < clock.at.length && clock.at[child] <= now) pending.push(child);
  }
  return due;
}

// Removes the instants at or before `now` and adds the next instants of the sessions computed at `now`.
export function advanceRailClock(
  clock: RailClock,
  now: number,
  next: Iterable<readonly [id: string, at: number]>,
): void {
  while (clock.at.length && clock.at[0] <= now) {
    const lastAt = clock.at.pop()!;
    const lastId = clock.ids.pop()!;
    if (!clock.at.length) break;
    clock.at[0] = lastAt;
    clock.ids[0] = lastId;
    siftDown(clock, 0);
  }
  for (const [id, at] of next) {
    let index = clock.at.push(at) - 1;
    clock.ids.push(id);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (clock.at[parent] <= clock.at[index]) break;
      swap(clock, index, parent);
      index = parent;
    }
  }
}

function siftDown(clock: RailClock, start: number): void {
  for (let index = start; ;) {
    let least = index;
    for (const child of [2 * index + 1, 2 * index + 2])
      if (child < clock.at.length && clock.at[child] < clock.at[least]) least = child;
    if (least === index) return;
    swap(clock, index, least);
    index = least;
  }
}

function swap(clock: RailClock, left: number, right: number): void {
  [clock.at[left], clock.at[right]] = [clock.at[right], clock.at[left]];
  [clock.ids[left], clock.ids[right]] = [clock.ids[right], clock.ids[left]];
}

function printable(value: unknown): unknown {
  if (value instanceof Map || value instanceof Set) {
    return [...value];
  }
  return value ?? null;
}

export function railInputKey(input: RailPayloadInput, day = railWordingDay(input.now)): RailInputKey {
  const held: unknown[] = [];
  const heldEnds: number[] = [];
  const prints: (string | null)[] = [];
  for (const field of Object.keys(RAIL_INPUT_HOLDS) as (keyof RailPayloadInput)[]) {
    const value = input[field];
    const hold = RAIL_INPUT_HOLDS[field];
    if (hold === 'same') {
      held.push(value);
      prints.push(null);
    } else if (hold === 'day') {
      prints.push(day);
    } else if (hold === 'each') {
      const items = value as readonly unknown[];
      held.push(items.length);
      for (const item of items) {
        held.push(item);
      }
      prints.push(null);
    } else if (hold === 'entries') {
      const entries = Object.entries(value as Readonly<Record<string, unknown>>);
      held.push(value, entries.length);
      for (const [id, entry] of entries) held.push(id, entry);
      prints.push(null);
    } else {
      prints.push(JSON.stringify(printable(value)));
    }
    heldEnds.push(held.length);
  }
  return { held, heldEnds, prints };
}

// The input fields whose part of the key differs between two keys, in RAIL_INPUT_HOLDS order.
export function railInputChanges(before: RailInputKey, now: RailInputKey): string[] {
  return Object.keys(RAIL_INPUT_HOLDS).filter((_field, at) => {
    if (before.prints[at] !== now.prints[at]) return true;
    const start = at ? before.heldEnds[at - 1] : 0;
    const nowStart = at ? now.heldEnds[at - 1] : 0;
    const length = before.heldEnds[at] - start;
    if (length !== now.heldEnds[at] - nowStart) return true;
    for (let offset = 0; offset < length; offset++)
      if (before.held[start + offset] !== now.held[nowStart + offset]) return true;
    return false;
  });
}

export function sameRailInputs(before: RailInputKey | null, now: RailInputKey): boolean {
  return (
    before !== null &&
    before.prints.every((print, at) => print === now.prints[at]) &&
    before.held.length === now.held.length &&
    before.held.every((value, at) => value === now.held[at])
  );
}

// The input for the named rows alone, with each per-session stat record narrowed to those rows.
function railInputForRows(input: RailPayloadInput, rows: ReadonlySet<string | null>): RailPayloadInput {
  const ids = [...rows].filter((id): id is string => id !== null);
  const only = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(ids.filter((id) => Object.hasOwn(record, id)).map((id) => [id, record[id]]));
  return {
    ...input,
    sessions: input.sessions.filter((row) => rows.has(row.id)),
    parsedStats: only(input.parsedStats),
    metadataStats: only(input.metadataStats),
    lifetimeStats: only(input.lifetimeStats),
    lifetimeContextDetails: input.lifetimeContextDetails && only(input.lifetimeContextDetails),
  };
}

// Build session list fields shared by rail and render messages.
// With `rows`, build only those rows and their figures, as a selection message carries them.
export function railPayload(input: RailPayloadInput, rows?: ReadonlySet<string | null>): RailPayload {
  if (rows) input = railInputForRows(input, rows);
  const stats = sessionStatsOf(
    input.parsedStats,
    input.metadataStats,
    input.lifetimeStats,
    input.lifetimeContextDetails,
  );
  const rail = railSessions(
    [...input.sessions],
    input.counts,
    input.newest,
    input.statuses,
    input.hidden,
    input.showing,
    input.pinnedTop,
    input.unsent,
    stats,
    input.labels,
    input.caches,
    input.lifetimeCosts,
    input.runningSince,
    input.now,
    input.openChildren,
    input.backgroundCommands,
    input.lifetimeCacheExpiry,
  );
  // Only the selected session opens stat popovers. The other sessions keep the flat `detail` text.
  const headingStats = Object.fromEntries(
    Object.entries(stats).map(([id, chips]) => [
      id,
      id === input.showing ? chips : chips.map(({ detailList: _detailList, ...chip }) => chip),
    ]),
  );
  return {
    rail,
    stats: headingStats,
    labels: labelCounts(input.labels),
    views: input.views,
    railFilters: input.railFilters,
  };
}

// Fields of one panel's session list message outside the shared session list payload. The query context travels in its own
// message, so a session list message never carries it.
export interface RailMessageFields {
  sessionAdoptions: readonly { provisional: string; durable: string }[];
  hidden: string[];
  pinnedTop: string[];
}

// One panel's session list message before row delta encoding.
export function railMessage(payload: RailPayload, fields: RailMessageFields) {
  return {
    type: 'rail' as const,
    ...payload,
    sessionAdoptions: fields.sessionAdoptions,
    hidden: fields.hidden,
    pinnedTop: fields.pinnedTop,
  };
}

export interface RenderPayloadInput {
  rail: RailPayload;
  // Hidden sessions shared across hosts.
  // The host applies this set before parsing. Every panel needs it for hidden-session counts and restore controls.
  // A hide action must preserve sessions hidden by another host.
  hidden: ReadonlySet<string>;
  // Pinned sessions shared across hosts for the host-side session selection.
  pinnedTop: ReadonlySet<string>;
  // Reader comments shared by the host. Local copies would overwrite another panel's comments on save.
  comments: readonly object[];
  bookmarks: readonly TurnBookmark[];
  sessions: readonly object[];
  showing: string | null;
  sessionAdoptions: readonly { provisional: string; durable: string }[];
  maxSessions: number;
  // Older-page availability and the text for its request control.
  olderHistory: unknown;
  projectSpend: unknown;
  // Explanation shown when the panel has no session content.
  diagnosis: unknown;
  // Reader Timeline layout settings supplied on each render.
  timelineLayout: unknown;
  // Reader idle compaction settings supplied on each render.
  autoCompact: unknown;
}

// Build render fields shared across panel hosts.
// The caller supplies per-host themed content and font addresses that each webview can load.
export function renderPayload(input: RenderPayloadInput): Record<string, unknown> {
  return {
    type: 'render',
    hidden: [...input.hidden],
    pinnedTop: [...input.pinnedTop],
    comments: input.comments,
    bookmarks: input.bookmarks,
    sessions: input.sessions,
    // Session list cards, including unread counts and accessible button names.
    // Separate session list messages update them when the read set changes.
    rail: input.rail.rail,
    // Workspace labels and their session counts for label: query completion.
    // Send them with the initial render and each session list update.
    labels: input.rail.labels,
    // Reader-saved views owned by the extension.
    // Send them with the initial render and each session list update.
    views: input.rail.views,
    // Saved filters narrow every session list section without creating or claiming one.
    // The extension sends them with the initial render and each session list update.
    railFilters: input.rail.railFilters,
    showing: input.showing,
    sessionAdoptions: input.sessionAdoptions,
    maxSessions: input.maxSessions,
    olderHistory: input.olderHistory,
    // Per-host account usage and prompt box target.
    // The caller replaces this value so ages and the selected session reflect the current draw.
    usage: null,
    projectSpend: input.projectSpend,
    diagnosis: input.diagnosis,
    timelineLayout: timelineLayout(input.timelineLayout),
    autoCompact: autoCompactSettings(input.autoCompact),
  };
}

// Keep workspace state from the last render when selecting a session.
// Replace fields for both the old selection and the new selection.
export interface SelectionPayloadInput {
  rail: RailPayload;
  sessions: readonly object[];
  showing: string | null;
  previousShowing: string | null;
  olderHistory: unknown;
  diagnosis: unknown;
}

export function selectionPayload(input: SelectionPayloadInput): Record<string, unknown> {
  const changed = new Set([input.showing, input.previousShowing].filter((id): id is string => typeof id === 'string'));
  return {
    type: 'selection',
    replaces: [...changed],
    sessions: input.sessions.filter((row) => changed.has((row as { id?: string }).id ?? '')),
    rail: input.rail.rail.filter((row) => changed.has(row.id)),
    stats: Object.fromEntries(Object.entries(input.rail.stats).filter(([id]) => changed.has(id))),
    showing: input.showing,
    olderHistory: input.olderHistory,
    diagnosis: input.diagnosis,
  };
}

// UTF-8 JSON bytes for each top-level message field, ordered by size.
// Per-field totals identify which part of a message exceeds its budget.
export interface FieldBytes {
  field: string;
  bytes: number;
}

export function messageFieldBytes(message: unknown, excludedFields: ReadonlySet<string> = new Set()): FieldBytes[] {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return [];
  }
  const out: FieldBytes[] = [];
  for (const [field, value] of Object.entries(message as Record<string, unknown>)) {
    if (excludedFields.has(field)) {
      continue;
    }
    let text: string | undefined;
    try {
      text = JSON.stringify(value);
    } catch {
      text = undefined;
    }
    out.push({ field, bytes: text === undefined ? 0 : Buffer.byteLength(text, 'utf8') });
  }
  return out.sort((left, right) => right.bytes - left.bytes || left.field.localeCompare(right.field));
}

// Repeated string values at least minimumLength characters long, with counts and encoded byte costs.
// Examples include tooltip text repeated in lists and labels repeated in session rows and cards.
export interface DuplicateString {
  text: string;
  count: number;
  // Encoded string bytes multiplied by the number of extra copies.
  wastedBytes: number;
}

export const DUPLICATE_CENSUS_MINIMUM = 48;

export function duplicateStrings(message: unknown, minimumLength = DUPLICATE_CENSUS_MINIMUM): DuplicateString[] {
  const counts = new Map<string, number>();
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.length >= minimumLength) {
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        walk(item);
      }
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        // Count string values only. Field names define the schema and cannot be removed as duplicate values.
        // oxlint-disable-next-line typescript/no-meaningless-void-operator -- The statement marks an unused binding.
        void key;
        walk(item);
      }
    }
  };
  walk(message);
  const out: DuplicateString[] = [];
  for (const [text, count] of counts) {
    if (count < 2) {
      continue;
    }
    out.push({
      text,
      count,
      wastedBytes: Buffer.byteLength(JSON.stringify(text), 'utf8') * (count - 1),
    });
  }
  return out.sort((left, right) => right.wastedBytes - left.wastedBytes);
}

export function totalWastedBytes(duplicates: readonly DuplicateString[]): number {
  return duplicates.reduce((sum, entry) => sum + entry.wastedBytes, 0);
}

// Measure the largest session list card in UTF-8 JSON bytes.
// One large card can exceed the budget even when other rows remain small.
export function railRowBytes(rail: readonly unknown[]): number {
  let maximum = 0;
  for (const row of rail) {
    maximum = Math.max(maximum, Buffer.byteLength(JSON.stringify(row) ?? '', 'utf8'));
  }
  return maximum;
}
