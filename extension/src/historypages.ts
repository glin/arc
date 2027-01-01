// Retain older session pages, admit new turn identities, and manage the older-history control.
// Requests chain from source-adapter cursors. Retained pages share the selected-session history budget.

import { Compaction, FileRevision, Turn } from './transcript';
import { sameIdentity, sameRevision, type HistoryPageStaleReason } from './history';
import { onlyGrew } from './derivedcache';
import { turnKey } from './turnread';
import { settingDefault } from './settings';

// Target number of complete turns per older-history page.
export const HISTORY_PAGE_TURNS = 20;

// A page that extends the far page holds at most this many turns, and fewer when that many turns of the mean size of the
// far page pass the byte limit.
const FAR_PAGE_TURNS = 10;
const FAR_PAGE_BYTES = 16 * 1024 * 1024;

// A failed stat keeps the pages. A missing drawn window counts as a replacement.
export function loadedHistoryRevision(
  history: { file?: string; size: number; mtimeMs: number },
  file: string,
  drawn: FileRevision | undefined,
  live: FileRevision,
  compressed: boolean,
): 'unknown' | 'same' | 'grown' | 'replaced' {
  if (live.size < 0) return 'unknown';
  if (
    (history.file !== undefined && history.file !== file) ||
    !drawn ||
    drawn.size !== history.size ||
    drawn.mtimeMs !== history.mtimeMs
  ) {
    return 'replaced';
  }
  if (sameRevision(drawn, live)) return 'same';
  if (!compressed && live.size > drawn.size && onlyGrew(drawn, live)) return 'grown';
  return 'replaced';
}

// Supported `sessionCacheMiB` range. `historyBudgetBytes` clamps values to these bounds.
export const HISTORY_BUDGET_MIN_MIB = 1;
export const HISTORY_BUDGET_MAX_MIB = 256;

// Convert `sessionCacheMiB` to bytes. Floor finite values, clamp them, and use the setting default for nonfinite values.
// Retained pages charge serialized turns and compactions. Raw read buffers are excluded.
export function historyBudgetBytes(mib: number): number {
  const value = Number.isFinite(mib) ? Math.floor(mib) : settingDefault('sessionCacheMiB');
  return Math.min(HISTORY_BUDGET_MAX_MIB, Math.max(HISTORY_BUDGET_MIN_MIB, value)) * 1024 * 1024;
}

// Maximum page reads per request. `historyPageReads` scales the allowance with loaded turns, up to this ceiling.
export const HISTORY_PAGE_READ_CEILING = 8;

// Automatic requests stop after this many requests without progress since the last progress.
// The button remains available, and each request can read several pages.
export const HISTORY_EMPTY_RUN_LIMIT = 3;

// Charge this many bytes per turn or compaction when JSON serialization fails.
export const HISTORY_UNMEASURED_RECORD_BYTES = 2048;

// Accepted turns and compactions with their serialized byte charge.
export interface HistoryPage {
  turns: Turn[];
  compactions: Compaction[];
  bytes: number;
  fromWindow?: true;
  // The page of a target read. `end` is the byte where the turn after the target starts. Turns between it and the turns
  // that load in order are not loaded until `reached`. A page read in order replaces its copies of the turns that both
  // hold, also after that. A session holds at most one far page. `cursorBytes` is the size of the text and the file
  // bytes that the cursor of its older turns holds.
  far?: { end: number; reached?: true; cursorBytes?: number };
  // By turn key, the start of the turn that directly followed a retained turn in the read that held both. A turn
  // without an entry has no known successor. `retainDisplacedWindow` and `afterHistoryPage` record successors.
  following?: ReadonlyMap<string, number>;
}

// Source coverage and tail turn identities needed to confirm the completed prefix.
export interface HistoryCoverage {
  ownedRange: { start: number; end: number };
  openRange: { start: number; end: number } | null;
  tailTurnKeys: string[];
}

// Where the turns before the far page load from. It exists while turns between the far page and the turns that load in
// order are not loaded. A page read in order that reaches the far page ends it, and goes on through the far page itself.
export interface FarHistory<Cursor> {
  // Null once the far page starts at the first turn, or after its cursor was refused.
  cursor: Cursor | null;
  // Names the far page. A new jump gives another number.
  generation: number;
  // Page reads that ended, as `SessionHistory` counts them for the reading in order.
  requests: number;
  emptyRuns: number;
  failed: boolean;
}

// Whether a page request reads one part of its session, or holds a press on that part. `far` names a far page, and its
// absence means the turns that load in order.
export function historyPartReads(request: { far?: number; next?: { far?: number } }, far: number | undefined): boolean {
  return request.far === far || (request.next !== undefined && request.next.far === far);
}

// The part of a cursor that this module reads.
export interface HistoryCursorPosition {
  revision: { size: number; mtimeMs: number };
  pageEnd: number;
  fragment: { length: number };
  firstBytes?: { bytes: { length: number } } | null;
  heldRecords: readonly { text: string }[];
  bodyHash?: string;
}

// Retained history beyond the ordinary tail for one session.
export interface SessionHistory<Cursor> {
  sessionId: string;
  // The transcript path that the pages read. A window for another path drops the pages.
  file?: string;
  // Source size and modification time used by `historyAfterRevision`.
  size: number;
  mtimeMs: number;
  pages: HistoryPage[];
  // Where the next page starts. Null once the adapter reached the beginning of the file.
  cursor: Cursor | null;
  atBeginning: boolean;
  coverage: HistoryCoverage | null;
  // Tail-owned turns encountered while a backward scan is in progress. A completed
  // coverage claim depends on these identities until a later page retains them.
  scanTailTurnKeys: string[];
  // Completed page-read attempts, including stale and failed reads. The control token includes this count.
  requests: number;
  emptyRuns: number;
  // Lowest byte owned by any accepted page of this source.
  oldestPageStart?: number;
  // A cursor reset discards the pages before the scan reaches a lower byte.
  pagesDropped?: true;
  failed: boolean;
  far?: FarHistory<Cursor>;
  // Last viewing time used to order unprotected sessions for eviction.
  usedAt: number;
}

export function startSessionHistory<Cursor>(
  session: { sessionId: string; size: number; mtimeMs: number; file?: string },
  at: number,
): SessionHistory<Cursor> {
  return {
    sessionId: session.sessionId,
    ...(session.file !== undefined ? { file: session.file } : {}),
    size: session.size,
    mtimeMs: session.mtimeMs,
    pages: [],
    cursor: null,
    atBeginning: false,
    coverage: null,
    scanTailTurnKeys: [],
    requests: 0,
    emptyRuns: 0,
    failed: false,
    usedAt: at,
  };
}

// The history at the size and modification time of `revision`, or `held` when no revision exists.
export function historyAtWindow<Cursor>(
  held: SessionHistory<Cursor>,
  revision: { size: number; mtimeMs: number } | undefined,
): SessionHistory<Cursor> {
  return revision ? { ...held, size: revision.size, mtimeMs: revision.mtimeMs } : held;
}

// A window for another path than the one the pages read drops the pages.
export function historyOfOtherPath(held: { file?: string } | undefined, file: string): boolean {
  return held?.file !== undefined && held.file !== file;
}

// Older history exists when the read excludes bytes or the parser reached its turn limit.
export function olderHistoryPossible(state: { size: number; readBytes: number; turnLimitReached: boolean }): boolean {
  return state.size > state.readBytes || state.turnLimitReached;
}

export type HistoryRevisionAnswer = 'keep' | 'rebase' | 'restart' | 'reset';

function coverageIsCurrent(coverage: HistoryCoverage, tail: { turns: readonly Turn[] }): boolean {
  if (coverage.ownedRange.start !== 0 || coverage.ownedRange.end < 0) {
    return false;
  }
  if (
    coverage.openRange &&
    (coverage.openRange.start !== coverage.ownedRange.end ||
      coverage.openRange.end <= coverage.openRange.start ||
      coverage.tailTurnKeys.length === 0)
  ) {
    return false;
  }
  return tailHasTurnKeys(coverage.tailTurnKeys, tail);
}

function tailHasTurnKeys(keys: readonly string[], tail: { turns: readonly Turn[] }): boolean {
  const current = new Set(tail.turns.map(turnKey));
  return keys.every((key) => current.has(key));
}

// Keep unchanged history unless selected-tail coverage has expired.
// Rebase a selected session on growth. Reset changed sessions otherwise.
export function historyAfterRevision(
  held: Pick<
    SessionHistory<unknown>,
    'sessionId' | 'size' | 'mtimeMs' | 'atBeginning' | 'coverage' | 'scanTailTurnKeys'
  >,
  current: { sessionId: string; size: number; mtimeMs: number },
  selected: boolean,
  tail?: { turns: readonly Turn[] },
): HistoryRevisionAnswer {
  if (held.sessionId !== current.sessionId) {
    return 'reset';
  }
  const unchanged = held.size === current.size && held.mtimeMs === current.mtimeMs;
  if (
    selected &&
    tail &&
    (!tailHasTurnKeys(held.scanTailTurnKeys, tail) ||
      (held.atBeginning && (!held.coverage || !coverageIsCurrent(held.coverage, tail))))
  ) {
    return 'restart';
  }
  if (unchanged) {
    return 'keep';
  }
  if (selected && current.size > held.size) {
    return 'rebase';
  }
  return 'reset';
}

// The far cursor at a revision that the host accepted. The size of a compressed cursor is the size of its decoded text,
// which no size of the file replaces.
function farCursorAt<Cursor extends { revision: { size: number; mtimeMs: number }; bodyHash?: string }>(
  cursor: Cursor | null,
  { size, mtimeMs }: { size: number; mtimeMs: number },
): Cursor | null {
  return cursor && !cursor.bodyHash ? { ...cursor, revision: { ...cursor.revision, size, mtimeMs } } : cursor;
}

// The cursor that a far read returned. It names the revision at which the read started, and the host can have accepted
// growth since then. The next read proves that growth by the bytes that the cursor holds, and it compares them only while
// the cursor names the older revision. A cursor of a plain file without such bytes moves to the accepted size, because it
// is otherwise refused. A compressed cursor keeps its decoded revision.
function farCursorAfterRead<Cursor extends HistoryCursorPosition>(
  held: { size: number; mtimeMs: number },
  cursor: Cursor | null,
): Cursor | null {
  if (!cursor || cursor.fragment.length || cursor.firstBytes || held.size <= cursor.revision.size) return cursor;
  return farCursorAt(cursor, held);
}

// Apply the revision decision to retained pages and their cursor.
export function historyStateAfterRevision<
  Cursor extends {
    revision: { size: number; mtimeMs: number };
    bodyHash?: string;
  },
>(
  held: SessionHistory<Cursor>,
  current: { sessionId: string; size: number; mtimeMs: number },
  selected: boolean,
  tail: { turns: readonly Turn[] } | undefined,
  at: number,
): SessionHistory<Cursor> | null {
  const answer = historyAfterRevision(held, current, selected, tail);
  if (answer === 'reset') {
    return null;
  }
  if (held.far && (held.size !== current.size || held.mtimeMs !== current.mtimeMs)) {
    held = { ...held, far: { ...held.far, cursor: farCursorAt(held.far.cursor, current) } };
  }
  if (answer === 'restart') {
    return restartHistoryCoverage(held, current, at);
  }
  const cursor =
    answer === 'rebase' && held.cursor
      ? {
          ...held.cursor,
          revision: {
            ...held.cursor.revision,
            size: current.size,
            mtimeMs: current.mtimeMs,
          },
        }
      : held.cursor;
  return {
    ...held,
    size: current.size,
    mtimeMs: current.mtimeMs,
    pages: held.pages,
    cursor,
    usedAt: selected ? at : held.usedAt,
  };
}

// Keep page-owned records when their completed-prefix claim expires. A null cursor restarts
// the backward reader from the current file end, where identity deduplication can admit only
// the records that left the ordinary tail.
export function restartHistoryCoverage<Cursor>(
  held: SessionHistory<Cursor>,
  current: { size: number; mtimeMs: number },
  at: number,
): SessionHistory<Cursor> {
  return {
    ...held,
    size: current.size,
    mtimeMs: current.mtimeMs,
    pages: held.pages,
    cursor: null,
    atBeginning: false,
    coverage: null,
    scanTailTurnKeys: [],
    usedAt: at,
  };
}

// Match the compaction card key to deduplicate records across page boundaries.
function compactionKey(compaction: Compaction): string {
  return `${compaction.sessionId}:compact:${compaction.at}`;
}

// Admit each turn or compaction identity once across the supplied page and retained identities.
// Initial older pages overlap the ordinary tail. Later appends can move retained records into that tail.
export function admitHistoryRecords(
  held: Iterable<string>,
  page: { turns: readonly Turn[]; compactions: readonly Compaction[] },
): { turns: Turn[]; compactions: Compaction[] } {
  const have = new Set(held);
  const turns: Turn[] = [];
  for (const turn of page.turns) {
    const key = turnKey(turn);
    if (have.has(key)) {
      continue;
    }
    have.add(key);
    turns.push(turn);
  }
  const compactions: Compaction[] = [];
  for (const compaction of page.compactions) {
    const key = compactionKey(compaction);
    if (have.has(key)) {
      continue;
    }
    have.add(key);
    compactions.push(compaction);
  }
  return { turns, compactions };
}

// Collect the identities used by `admitHistoryRecords`.
export function historyRecordKeys(pages: readonly HistoryPage[]): string[] {
  const keys: string[] = [];
  for (const page of pages) {
    for (const turn of page.turns) {
      keys.push(turnKey(turn));
    }
    for (const compaction of page.compactions) {
      keys.push(compactionKey(compaction));
    }
  }
  return keys;
}

// Return retained turns and compactions absent from the ordinary tail. Callers sort the combined turns.
export function historyRecordsOutside(
  pages: readonly HistoryPage[],
  tail: { turns: readonly Turn[]; compactions: readonly Compaction[] },
): { turns: Turn[]; compactions: Compaction[] } {
  const held = new Set<string>([...tail.turns.map(turnKey), ...tail.compactions.map(compactionKey)]);
  const turns: Turn[] = [];
  const compactions: Compaction[] = [];
  for (const page of pages) {
    const admitted = admitHistoryRecords(held, page);
    for (const turn of admitted.turns) {
      held.add(turnKey(turn));
      turns.push(turn);
    }
    for (const compaction of admitted.compactions) {
      held.add(compactionKey(compaction));
      compactions.push(compaction);
    }
  }
  return { turns, compactions };
}

// Keep the finished turns and the compactions that an append displaced from the tail in one recent page, without changing
// explicit older pages. The page has no turn or byte limit. An unfinished turn is left out, because a later record can
// still add its answer. The caller runs this only while a panel shows the session.
export function retainDisplacedWindow<Cursor>(
  held: SessionHistory<Cursor>,
  previous: { turns: readonly Turn[]; compactions: readonly Compaction[] },
  tail: { turns: readonly Turn[]; compactions: readonly Compaction[] },
  at: number,
): SessionHistory<Cursor> {
  const tailKeys = new Set(tail.turns.map(turnKey));
  const tailCompactions = new Set(tail.compactions.map(compactionKey));
  const displacedTurns = previous.turns.filter((turn) => turn.finished && !tailKeys.has(turnKey(turn)));
  const displacedCompactions = previous.compactions.filter(
    (compaction) => !tailCompactions.has(compactionKey(compaction)),
  );
  const recent = held.pages.filter((page) => page.fromWindow);
  if (!displacedTurns.length && !displacedCompactions.length) {
    return held;
  }
  const explicit = held.pages.filter((page) => !page.fromWindow);
  const { turns, compactions } = admitHistoryRecords(
    [...tailKeys, ...tailCompactions, ...historyRecordKeys(explicit)],
    {
      turns: [...recent.flatMap((page) => page.turns), ...displacedTurns],
      compactions: [...recent.flatMap((page) => page.compactions), ...displacedCompactions],
    },
  );
  const retained = new Set(turns.map(turnKey));
  // A page keeps the successors of the turns it retains, from earlier pages and from the window read the turns left.
  const following = new Map<string, number>();
  for (const page of recent) {
    for (const [key, next] of page.following ?? []) {
      if (retained.has(key)) following.set(key, next);
    }
  }
  recordSuccessors(previous.turns, retained, following);
  const fromWindow: HistoryPage | null =
    turns.length || compactions.length
      ? {
          turns,
          compactions,
          bytes: historyPageBytes({ turns, compactions }),
          fromWindow: true,
          ...(following.size ? { following } : {}),
        }
      : null;
  return {
    ...held,
    pages: [...explicit, ...(fromWindow ? [fromWindow] : [])],
    usedAt: at,
  };
}

// Record into `following`, for each turn of one contiguous read whose key `keep` holds, the start of the next later turn
// of the read. A contiguous read holds every turn between its first and its last, so that turn directly followed it.
// Turns that share a start also share a key, and each records that start, so the retained copy holds no time as the
// pair did. A turn at the newest start of the read records nothing unless it shares that start.
function recordSuccessors(turns: readonly Turn[], keep: ReadonlySet<string>, following: Map<string, number>): void {
  const ordered = [...turns].sort((a, b) => a.startedAt - b.startedAt);
  for (let at = 0; at < ordered.length; at++) {
    const key = turnKey(ordered[at]);
    if (!keep.has(key)) continue;
    const start = ordered[at].startedAt;
    if (ordered[at - 1]?.startedAt === start) following.set(key, start);
    else if (at + 1 < ordered.length) following.set(key, ordered[at + 1].startedAt);
  }
}

// The start of the turn that directly followed `turn`, from the pages that retain it. Undefined when no page records one.
export function followingStart(pages: readonly HistoryPage[]): (turn: Turn) => number | undefined {
  const following = new Map<string, number>();
  for (const page of pages) {
    for (const [key, next] of page.following ?? []) following.set(key, next);
  }
  return (turn) => (following.size ? following.get(turnKey(turn)) : undefined);
}

// Measure serialized turns and compactions for the retained budget.
// Use the fallback per-record charge when serialization fails.
// The far page also carries the records of its cursor.
export function historyPageBytes(page: Pick<HistoryPage, 'turns' | 'compactions' | 'far'>): number {
  const held = page.far?.cursorBytes ?? 0;
  try {
    return held + Buffer.byteLength(JSON.stringify({ turns: page.turns, compactions: page.compactions }));
  } catch {
    return held + (page.turns.length + page.compactions.length) * HISTORY_UNMEASURED_RECORD_BYTES;
  }
}

export function historyBytes(pages: readonly HistoryPage[]): number {
  return pages.reduce((total, page) => total + page.bytes, 0);
}

// Scale the page-read allowance with loaded turns, up to `HISTORY_PAGE_READ_CEILING`.
export function historyPageReads(loadedTurns: number, targetTurns: number = HISTORY_PAGE_TURNS): number {
  const covered = Math.ceil(Math.max(0, loadedTurns) / Math.max(1, targetTurns));
  return Math.max(1, Math.min(HISTORY_PAGE_READ_CEILING, covered + 1));
}

export type HistoryPageOutcome<Cursor> =
  | {
      kind: 'page';
      turns: readonly Turn[];
      compactions: readonly Compaction[];
      cursor: Cursor | null;
      ownedRange: { start: number; end: number };
      openRange: { start: number; end: number } | null;
    }
  | { kind: 'stale'; reason?: HistoryPageStaleReason }
  | { kind: 'failed' };

// Advance the cursor and retain identities absent from the tail and older pages.
// Stale reads preserve pages and cursor. Failed reads set the retry state. Both increment the attempt count.
// `added` counts the turns that no window and no page held, so a page that only replaces far copies adds none.
export function afterHistoryPage<Cursor>(
  held: SessionHistory<Cursor>,
  outcome: HistoryPageOutcome<Cursor>,
  tail: { turns: readonly Turn[]; compactions: readonly Compaction[] },
  at: number,
): { history: SessionHistory<Cursor>; added: number } {
  if (outcome.kind === 'stale') {
    return { history: { ...held, requests: held.requests + 1, usedAt: at }, added: 0 };
  }
  if (outcome.kind === 'failed') {
    return {
      history: { ...held, failed: true, requests: held.requests + 1, usedAt: at },
      added: 0,
    };
  }
  const inOrder = held.pages.filter((page) => !page.far);
  const admitted = admitHistoryRecords(
    [...tail.turns.map(turnKey), ...tail.compactions.map(compactionKey), ...historyRecordKeys(inOrder)],
    outcome,
  );
  // One page read is contiguous, so it gives the start of the next turn for each turn it adds except its newest. Of two
  // turns that share a start, the later one records that start.
  const following = new Map<string, number>();
  recordSuccessors(outcome.turns, new Set(admitted.turns.map(turnKey)), following);
  const loaded: HistoryPage[] =
    admitted.turns.length || admitted.compactions.length
      ? [
          ...inOrder,
          {
            turns: admitted.turns,
            compactions: admitted.compactions,
            bytes: historyPageBytes(admitted),
            ...(following.size ? { following } : {}),
          },
        ]
      : inOrder;
  const far = held.pages.find((page) => page.far);
  const pages = far ? [...loaded, ...farPageAfter(far, outcome)] : loaded;
  const farKeys = far && new Set(far.turns.map(turnKey));
  const added = farKeys ? admitted.turns.filter((turn) => !farKeys.has(turnKey(turn))).length : admitted.turns.length;
  const closed = held.far && !pages.some((page) => page.far && !page.far.reached);
  const retainedTurnKeys = new Set(pages.flatMap((page) => page.turns.map(turnKey)));
  const tailTurnKeys = tail.turns.map(turnKey);
  const tailTurnKeySet = new Set(tailTurnKeys);
  const scanTailTurnKeys = [
    ...new Set([...held.scanTailTurnKeys, ...outcome.turns.map(turnKey).filter((key) => tailTurnKeySet.has(key))]),
  ].filter((key) => !retainedTurnKeys.has(key));
  const coverage =
    outcome.cursor === null
      ? {
          ownedRange: { ...outcome.ownedRange },
          openRange: outcome.openRange ? { ...outcome.openRange } : null,
          tailTurnKeys: [
            ...new Set([...scanTailTurnKeys, ...tailTurnKeys.filter((key) => !retainedTurnKeys.has(key))]),
          ],
        }
      : null;
  const coverageComplete = coverage ? coverageIsCurrent(coverage, tail) : false;
  return {
    history: {
      ...held,
      pages,
      cursor: outcome.cursor,
      oldestPageStart: Math.min(outcome.ownedRange.start, held.oldestPageStart ?? Infinity),
      atBeginning: outcome.cursor === null && coverageComplete,
      coverage: coverageComplete ? coverage : null,
      scanTailTurnKeys: outcome.cursor === null ? [] : scanTailTurnKeys,
      requests: held.requests + 1,
      failed: false,
      ...(closed && { far: undefined, emptyRuns: 0 }),
      usedAt: at,
    },
    added,
  };
}

// What stays of the far page after a page that was read in order. The page read in order keeps the records that both
// hold. The rest of the far page has no gap before it once that page reaches it.
function farPageAfter(
  page: HistoryPage,
  read: { turns: readonly Turn[]; compactions: readonly Compaction[]; ownedRange: { start: number } },
): HistoryPage[] {
  const rest = admitHistoryRecords([...read.turns.map(turnKey), ...read.compactions.map(compactionKey)], page);
  const shared = rest.turns.length < page.turns.length;
  if (!rest.turns.length && !rest.compactions.length) return [];
  const { end, reached } = page.far!;
  const reaches = shared || read.ownedRange.start <= end;
  if (rest.compactions.length === page.compactions.length && !shared && (reached || !reaches)) return [page];
  const kept: HistoryPage = { ...page, ...rest, ...(reached || reaches ? { far: { end, reached: true } } : {}) };
  return [{ ...kept, bytes: historyPageBytes(kept) }];
}

// An adapter can shorten a record, so its text can be smaller than its range in the file.
const cursorBytes = (cursor: HistoryCursorPosition | null) =>
  cursor
    ? cursor.heldRecords.reduce(
        (sum, { text }) => sum + Buffer.byteLength(text),
        cursor.fragment.length + (cursor.firstBytes?.bytes.length ?? 0),
      )
    : 0;

// Hold the page of a target read as the far page, in place of the one before it. The turns that load in order, their
// cursor, their coverage and their request counts stay as they are. A page that shares a turn with the loaded turns
// has no gap before it. `generation` names the far page.
export function admitFarPage<Cursor extends HistoryCursorPosition>(
  held: SessionHistory<Cursor>,
  page: {
    turns: readonly Turn[];
    compactions: readonly Compaction[];
    cursor: Cursor | null;
    ownedRange: { start: number; end: number };
  },
  tail: { turns: readonly Turn[]; compactions: readonly Compaction[] },
  generation: number,
  at: number,
): SessionHistory<Cursor> {
  const inOrder = held.pages.filter((candidate) => !candidate.far);
  const loaded = new Set([
    ...tail.turns.map(turnKey),
    ...tail.compactions.map(compactionKey),
    ...historyRecordKeys(inOrder),
  ]);
  const admitted = admitHistoryRecords(loaded, page);
  const following = new Map<string, number>();
  recordSuccessors(page.turns, new Set(admitted.turns.map(turnKey)), following);
  // Two turns of the page can share a key, so a turn that was not admitted does not prove that the page touches the
  // loaded turns.
  const reached = page.turns.some((turn) => loaded.has(turnKey(turn)));
  const far: HistoryPage = {
    ...admitted,
    bytes: 0,
    far: { end: page.ownedRange.end, ...(reached ? { reached } : { cursorBytes: cursorBytes(page.cursor) }) },
    ...(following.size ? { following } : {}),
  };
  far.bytes = historyPageBytes(far);
  return {
    ...held,
    pages: admitted.turns.length ? [...inOrder, far] : inOrder,
    far:
      reached || !admitted.turns.length
        ? undefined
        : {
            cursor: farCursorAfterRead(held, page.cursor),
            generation,
            requests: 0,
            emptyRuns: 0,
            failed: false,
          },
    usedAt: at,
  };
}

// Keep the turns of the far page after a refusal of its cursor. No more turns load before them until the turns in order
// reach them.
export function withoutFarCursor<Cursor>(held: SessionHistory<Cursor>): SessionHistory<Cursor> {
  if (!held.far) return held;
  const pages = held.pages.map((page) => {
    if (!page.far) return page;
    return { ...page, far: { ...page.far, cursorBytes: 0 }, bytes: page.bytes - (page.far.cursorBytes ?? 0) };
  });
  return { ...held, pages, far: { ...held.far, cursor: null } };
}

// The most turns that the next page before the far page asks for.
export function farPageTurns(held: SessionHistory<HistoryCursorPosition>): number {
  const page = held.pages.find((candidate) => candidate.far);
  const cursor = held.far?.cursor;
  if (!page?.far || !cursor || !page.turns.length) return FAR_PAGE_TURNS;
  const mean = Math.max(1, (page.far.end - cursor.pageEnd) / page.turns.length);
  return Math.min(FAR_PAGE_TURNS, Math.max(1, Math.floor(FAR_PAGE_BYTES / mean)));
}

// Extend the far page with the page read from its cursor. The reading in order stays as it is. A page moves the cursor
// down, so it counts as progress. A stale read keeps the cursor and a failed one sets the retry state.
export function afterFarPage<Cursor extends HistoryCursorPosition>(
  held: SessionHistory<Cursor>,
  outcome: HistoryPageOutcome<Cursor>,
  tail: { turns: readonly Turn[]; compactions: readonly Compaction[] },
  at: number,
): { history: SessionHistory<Cursor>; added: number } {
  const page = held.pages.find((candidate) => candidate.far);
  if (!held.far || !page?.far) return { history: held, added: 0 };
  const requests = held.far.requests + 1;
  if (outcome.kind !== 'page') {
    const failed = held.far.failed || outcome.kind === 'failed';
    const far = { ...held.far, requests, failed, emptyRuns: held.far.emptyRuns + 1 };
    return { history: { ...held, far, usedAt: at }, added: 0 };
  }
  const admitted = admitHistoryRecords(
    [...tail.turns.map(turnKey), ...tail.compactions.map(compactionKey), ...historyRecordKeys(held.pages)],
    outcome,
  );
  // The newest turn of the page records no successor, as between two pages that are read in order.
  const following = new Map(page.following);
  recordSuccessors(outcome.turns, new Set(admitted.turns.map(turnKey)), following);
  const heldBytes = cursorBytes(outcome.cursor);
  const grown: HistoryPage = {
    ...page,
    turns: [...admitted.turns, ...page.turns],
    compactions: [...admitted.compactions, ...page.compactions],
    // Measuring the whole page would serialize every far turn again for each page.
    bytes: page.bytes + historyPageBytes(admitted) + heldBytes - (page.far.cursorBytes ?? 0),
    far: { ...page.far, cursorBytes: heldBytes },
    ...(following.size ? { following } : {}),
  };
  return {
    history: {
      ...held,
      pages: held.pages.map((candidate) => (candidate === page ? grown : candidate)),
      far: { ...held.far, cursor: farCursorAfterRead(held, outcome.cursor), requests, emptyRuns: 0, failed: false },
      usedAt: at,
    },
    added: admitted.turns.length,
  };
}

// The key of the first card of the far page in `drawn`, the card keys in timeline order. The gap is before that card.
// While no card of the page is drawn, the key of its newest record. Undefined without a gap.
export function historyGap(pages: readonly HistoryPage[], drawn: readonly string[] = []): string | undefined {
  const page = pages.find((candidate) => candidate.far && !candidate.far.reached);
  if (!page) return undefined;
  const keys = new Set(historyRecordKeys([page]));
  const first = drawn.find((key) => keys.has(key));
  if (first !== undefined) return first;
  const records = [
    ...page.turns.map((turn) => ({ key: turnKey(turn), at: turn.startedAt })),
    ...page.compactions.map((compaction) => ({ key: compactionKey(compaction), at: compaction.at })),
  ];
  return records.sort((a, b) => b.at - a.at)[0]?.key;
}

// Whether the loaded turns hold the turn that a bookmark names. Another prompt at the same start is another turn.
export function loadedTurn(
  turns: readonly Turn[],
  target: { key: string; promptId?: string; exact?: boolean },
): 'loaded' | 'ambiguous' | 'absent' | null {
  const same = turns.filter((turn) => turnKey(turn) === target.key);
  if (!same.length) return null;
  const other = (turn: Turn) => target.promptId && turn.promptId && turn.promptId !== target.promptId;
  if (target.exact) {
    if (same.every((turn) => turn.promptId === target.promptId)) return 'loaded';
    return same.length > 1 && same.some(other) ? 'ambiguous' : 'absent';
  }
  if (!same.every(other)) return 'loaded';
  return same.length === 1 ? 'absent' : 'ambiguous';
}

// The byte where the turns that load in order start, or undefined when no read names one. The offsets of a compressed
// rollout are places in its decoded text, so its window names none.
export function loadedHistoryStart(
  held: Pick<SessionHistory<unknown>, 'oldestPageStart' | 'pagesDropped'> | undefined,
  window: { size: number; readBytes: number } | null,
): number | undefined {
  const starts = [
    ...(window ? [Math.max(0, window.size - window.readBytes)] : []),
    ...(held?.oldestPageStart !== undefined && !held.pagesDropped ? [held.oldestPageStart] : []),
  ];
  return starts.length ? Math.min(...starts) : undefined;
}

// Continue after a page adds no turn and leaves older history available.
// Stale and failed outcomes stop the current request.
export function historyRequestContinues<Cursor>(
  outcome: HistoryPageOutcome<Cursor>,
  applied: { history: SessionHistory<Cursor>; added: number },
): boolean {
  return outcome.kind === 'page' && applied.added === 0 && !applied.history.atBeginning;
}

// An earlier byte resets the count and clears the drop marker. Page admission resets the count.
// After a cursor reset discards pages, readmission preserves the count. Other requests increment it. A request that
// reaches the far page keeps the count that the page left.
export function afterHistoryRequest<Cursor>(
  held: SessionHistory<Cursor>,
  before: SessionHistory<Cursor>,
): SessionHistory<Cursor> {
  if ((held.oldestPageStart ?? Infinity) < (before.oldestPageStart ?? Infinity)) {
    return { ...held, emptyRuns: 0, pagesDropped: undefined };
  }
  if (before.far && !held.far && held.pages.length) return held;
  const requested = (pages: readonly HistoryPage[]) => pages.filter((page) => !page.fromWindow && !page.far).length;
  const added = requested(held.pages) > requested(before.pages);
  const emptyRuns = added ? (held.pagesDropped ? before.emptyRuns : 0) : before.emptyRuns + 1;
  return { ...held, emptyRuns };
}

export function restartHistoryAfterStuckCursor<Cursor extends { revision: FileRevision }>(
  applied: SessionHistory<Cursor>,
  file: string,
  drawnRevision: FileRevision | undefined,
  current: FileRevision,
): SessionHistory<Cursor> | null {
  const revision = applied.cursor?.revision ?? drawnRevision;
  if (!revision || !sameIdentity(revision, current)) return null;
  return {
    ...startSessionHistory<Cursor>({ ...applied, file: applied.file ?? file }, applied.usedAt),
    requests: applied.requests,
    emptyRuns: applied.emptyRuns,
    ...(applied.oldestPageStart !== undefined ? { oldestPageStart: applied.oldestPageStart } : {}),
    pagesDropped: true,
  };
}

// A stale cursor needs a restart when size and modification time remain unchanged.
// Rebasing those figures cannot resolve a changed file identity.
export function staleCursorIsStuck(
  held: { size: number; mtimeMs: number },
  current: { size: number; mtimeMs: number },
): boolean {
  return held.size === current.size && held.mtimeMs === current.mtimeMs;
}

// Evict the least recently used unprotected sessions until retained bytes fit the budget.
// Protected sessions remain even when their combined size exceeds the budget.
export function historyEvictions(
  entries: readonly { sessionId: string; bytes: number; usedAt: number }[],
  protectedSessions: ReadonlySet<string>,
  budget: number,
): string[] {
  const optional = entries
    .filter((entry) => !protectedSessions.has(entry.sessionId))
    .sort((a, b) => a.usedAt - b.usedAt || a.sessionId.localeCompare(b.sessionId));
  const drop = new Set<string>();
  let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  for (const entry of optional) {
    if (total <= budget) {
      break;
    }
    drop.add(entry.sessionId);
    total -= entry.bytes;
  }
  return [...drop].sort();
}

// Older-history presentation returned to the browser.
// `auto` permits viewport-triggered requests. `token` distinguishes completed attempts and loaded-turn counts.
// Failed reads require a button press to retry.
export interface OlderHistoryControl {
  kind: 'load' | 'busy' | 'retry' | 'beginning';
  label: string;
  name?: string;
  auto?: boolean;
  token?: string;
  // The key of the card that follows turns that are not loaded. The control then stands before that card.
  gap?: string;
  // The far page whose older turns the control loads. Absent for the turns that load in order.
  part?: number;
}

function turnWord(count: number): string {
  return `${count} turn${count === 1 ? '' : 's'}`;
}

// The token of the control of one part, or undefined when that far page is gone. A panel sends an automatic request once
// for each token, and the host runs it only while the token is the present one.
export function olderHistoryToken(
  sessionId: string,
  held: { requests: number; far?: { generation: number; requests: number } } | undefined,
  loadedTurns: number,
  part?: number,
): string | undefined {
  if (part === undefined) return `${sessionId}:${held?.requests ?? 0}:${loadedTurns}`;
  return held?.far?.generation === part ? `${sessionId}:far:${part}:${held.far.requests}` : undefined;
}

export function olderHistoryControl(state: {
  sessionId: string;
  possible: boolean; // older history exists, judged from the ordinary read alone
  paged: boolean; // at least one page read has completed for this session
  atBeginning: boolean;
  busy: boolean;
  waits?: boolean; // the page read of another session runs, and only one can run
  failed: boolean;
  emptyRuns: number;
  requests: number;
  loadedTurns: number;
  gap?: string;
}): OlderHistoryControl | null {
  const inGap = state.gap !== undefined;
  const gap = inGap ? { gap: state.gap } : {};
  if (state.busy) {
    const label = 'Loading older turns.';
    return { kind: 'busy', label, ...gap, ...(inGap && { name: 'Loading older turns between the loaded turns.' }) };
  }
  if (state.paged && state.atBeginning) {
    return {
      kind: 'beginning',
      label: `The whole session is loaded. ${turnWord(state.loadedTurns)}.`,
    };
  }
  if (!state.paged && !state.possible && state.gap === undefined) {
    return null;
  }
  const token = olderHistoryToken(state.sessionId, state, state.loadedTurns);
  if (state.failed) {
    const label = 'Older turns did not load. Try again.';
    return {
      kind: 'retry',
      label,
      auto: false,
      token,
      ...gap,
      ...(inGap && { name: `${label} These turns are between the loaded turns.` }),
    };
  }
  return {
    kind: 'load',
    label: 'Load older turns',
    name: `Load older turns. ${turnWord(state.loadedTurns)} loaded now.`,
    // A far page is short, so the control beside it is often in view and would load every turn of the gap.
    // While another read runs, the host refuses an automatic request, so the panel sends none.
    auto: !state.waits && !inGap && state.emptyRuns < HISTORY_EMPTY_RUN_LIMIT,
    token,
    ...gap,
    ...(inGap && {
      name: `Load older turns between the loaded turns. ${turnWord(state.loadedTurns)} loaded now.`,
    }),
  };
}

// The control at the end of the list while the far page has older turns. Its token names the far page, because a second
// jump can load as many turns as the first.
export function farHistoryControl(
  sessionId: string,
  far: FarHistory<unknown>,
  state: { busy: boolean; waits: boolean; loadedTurns: number },
): OlderHistoryControl | null {
  if (!far.cursor) return null;
  const { failed, emptyRuns, requests } = far;
  const control = olderHistoryControl({
    sessionId,
    possible: true,
    paged: true,
    atBeginning: false,
    failed,
    emptyRuns,
    requests,
    ...state,
  });
  if (!control) return null;
  const token = olderHistoryToken(sessionId, { requests, far }, state.loadedTurns, far.generation);
  return { ...control, part: far.generation, ...(control.token === undefined ? {} : { token }) };
}
