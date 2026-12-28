import { revisionOf, validClaudeTaskCompletions } from './transcript';
import { meterRead } from './readmeter';
import { combineCacheExpirySummaries, combineCacheExpiryAmounts } from './cacheexpirysummary';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ClaudeRepeatedDetector,
  claudeRepeatedLookups,
  emptyClaudeRepeatedState,
  forgetClaudeRepeatedLookups,
  claudeFileRevision,
  publishClaudeRepeatedLedger,
  publishClaudeRepeatedMap,
  type ClaudeRepeatedState,
} from './clauderepeated';
import {
  matchingCostSupplement,
  matchingCostSupplementSteps,
  materializeCostAllocation,
  costStateDependency,
  costStateIdentity,
  costStateNeedsReplacement,
  type ClaudeCostProgress,
  type ClaudeCostSupplement,
} from './claudecoststate';
import {
  readTextWithSize,
  ReplacementRefused,
  streamedWriteMeter,
  WriteAborted,
  writeFileStreamAtomically,
  writeFileStreamAtomicallyAsync,
  type StreamedWriteMeter,
  type StreamedWriteOptions,
} from './atomicfile';
import {
  BACKGROUND_SCAN_BYTES,
  BACKGROUND_SCAN_MILLISECONDS,
  RETAINED_CACHE_EXPIRY_RETURNS,
  RETAINED_COMPACTIONS,
  withRetainedRequestEvents,
} from './parserstate';
import {
  canonicalPriceTier,
  usesStandardPublicRate,
  cacheLapsedBy,
  type CacheTier,
  cacheLifetimeFor,
  contextBandForRequest,
  hasRequestContextPricing,
  quoteUsage,
  publicPricingValidUntil,
  recordedListMultiplier,
} from './pricing';
import {
  parseSpendLedger,
  projectUsageKey,
  restoreSavedSpend,
  rollingSpend,
  storedSpendText,
} from './projectspendstate';
import type { CodexUsageReducerState } from './codex';
import type {
  CacheLifetime,
  AgentKind,
  ClaudeUsageReducerState,
  CompactionSignal,
  CompactionRetraction,
  ReducerCompaction,
  TurnOutcome,
  TurnUsage,
  UsageInferenceClass,
  UsageOrigin,
  UsageTools,
  UsageWaits,
} from './transcript';
import { finishWalk, normalizeFsPath, type WalkSteps } from './transcript';
import { ExportLimitError } from './exportlimits';
import { addUsage as addPricedUsage, addUsageTools, addUsageWaits, usageTokens } from './agentspend';
import { isCompressedRollout } from './compressedrollouts';

export interface UsageCounts {
  requests?: number;
  input: number;
  cacheWrite1h: number;
  cacheWrite5m: number;
  cacheWrite30m?: number;
  cacheRead: number;
  output: number;
  thinking: number;
}

// Usage events carry request facts from transcript reducers into the spend index.
export interface UsageEvent {
  timestamp: number;
  agent: string;
  provider: string | null;
  model: string | null;
  contextWindow: number | null;
  // Retained context from the final executor pass, separate from summed billing usage.
  contextTokens?: number;
  firstPassUsage?: UsageCounts;
  firstPassContextBand?: 'short' | 'long' | null;
  // A rate band applies to one request. It must not be inferred from the sum of a daily
  // bucket after several requests have been combined.
  contextBand?: 'short' | 'long' | null;
  billingClass: 'metered' | 'subscription' | 'unknown';
  inferenceClass: UsageInferenceClass;
  serviceTier: string | null;
  effort?: string | null;
  toolListVersion?: number | null;
  reportedCost: number | null;
  reportedCostBasis?: string | null;
  linkedSessionId?: string | null;
  linkedInvocationId?: string | null;
  unclassifiedCacheWrite?: number;
  incomplete?: boolean;
  requestCountExact?: false;
  // Request-order facts do not select daily or lifetime buckets.
  // The visible user turn identifies the prompt under which this request ran.
  // Null prevents main-source adjacency comparisons. Native children use their request clocks.
  visibleTurnId?: string | null;
  // The cache lifetime this request's own write bought, where the record names one. Null
  // where the record is silent, and the model's documented lifetime answers instead.
  cacheLifetime?: CacheLifetime | null;
  // How many compactions this source had recorded before this request ran. A change across
  // two adjacent requests means a compaction sat between them.
  compactionsBefore?: number;
  // An estimated compaction request rather than a recorded one. It reaches the lifetime buckets
  // only, and never the ordered request pass.
  compactionEstimate?: true;
  compactionUsage?: true;
  compactionStart?: true;
  // The compaction that an estimated request stands for, in request order. The ordered pass
  // measures the next return from it.
  compactionSignal?: CompactionSignal;
  // A Claude advisor consultation. It counts in cost and requests and stays out of cache adjacency.
  usageOrigin?: 'claude-advisor';
  // Set when this request read a `wait_agent`, `wait` or `write_stdin` return. Its usage equals the request's usage.
  waits?: UsageWaits;
  tools?: UsageTools;
  usage: TurnUsage;
  requestKey: string | null;
  responseId?: string;
}

export interface ProjectUsageBucket {
  usageOrigin?: UsageOrigin;
  localDate: string;
  agent: string;
  provider: string | null;
  model: string | null;
  contextWindow: number | null;
  contextBand: 'short' | 'long' | null;
  billingClass: 'metered' | 'subscription' | 'unknown';
  inferenceClass: UsageInferenceClass;
  serviceTier: string | null;
  // Sum of provider-reported costs for this bucket. Null means no reported amount.
  reportedCost: number | null;
  reportedCostBasis?: string | null;
  linkedSessionId?: string | null;
  linkedInvocationId?: string | null;
  unclassifiedCacheWrite?: number;
  incomplete?: boolean;
  requestCountExact?: false;
  // These buckets estimate compaction requests without recorded request usage.
  compactionEstimate?: true;
  compactionUsage?: true;
  // The bucket's requests that read a `wait_agent`, `wait` or `write_stdin` return.
  waits?: UsageWaits;
  tools?: UsageTools;
  usage: TurnUsage;
  requests: number;
}

export interface SpendScope {
  agent: string;
  linkedSessionId: string | null;
}

export interface SpendInterval extends SpendScope {
  start: number;
  end: number;
}

export interface SpendHour {
  last: number;
  bucket: ProjectUsageBucket;
  timestamps?: [at: number, count: number][];
}

export interface RollingSpend {
  rows?: SpendHour[];
  uncertain: SpendInterval[];
}

export interface SpendFileIndex {
  sourceIdentity?: string;
  costStateSupplement?: ClaudeCostSupplement;
  costStateProgress?: ClaudeCostProgress;
  file: string;
  workspace: string;
  size: number;
  mtimeMs: number;
  // Byte position at the start of the unprocessed line, if there is one.
  offset: number;
  // Readable trailing text supplies the fallback when trailingBytes is absent.
  // trailingBytes stores the exact bytes behind this decoded text.
  // An incomplete record has empty trailing text and keeps its unfinished line in pendingBytes alone.
  trailing: string;
  trailingBytes?: string;
  buckets: ProjectUsageBucket[];
  rolling?: RollingSpend;
  // Lifetime buckets retain scanned usage for session figures.
  // Session figures read these buckets without reparsing the selected timeline.
  // Missing or invalid lifetime facts require a source rebuild.
  lifetimeBuckets?: ProjectUsageBucket[];
  // Visible turn count for the bytes scanned, including an unfinished scan.
  // Null means the reducer supplies no turn count.
  // An absent field requires a source rebuild.
  turnCount?: number | null;
  // Compaction count, first turn start, and latest turn timestamp for the bytes scanned.
  // The latest timestamp uses the turn start until Claude answers or Codex completes it.
  // Null means the reducer supplies no value. An absent field requires a source rebuild.
  compactionCount?: number | null;
  firstTurnAt?: number | null;
  lastTurnAt?: number | null;
  newestTurnStartedAt?: number | null;
  outcome?: TurnOutcome | null;
  // Cache-expiry and compaction facts derived in request order.
  // Null means the reducer supplies no compaction-history method.
  // An absent field requires a source rebuild.
  cacheExpiry?: CacheExpiryLedger | null;
  cacheExpiryChildPolicy?: boolean;
  // Parser generation that produced this source's buckets and state.
  // A mismatch requires a rebuild even when size and modification time match.
  parserGeneration?: number;
  parserKind?: 'claude' | 'codex';
  indexedAt: number;
  parserState?: unknown;
  // A ledger record holds its reducer state, never a display state.
  display?: never;
  // The Claude repeated-record detector and the byte ranges of repeated records it found. Readers skip those ranges.
  claudeRepeated?: ClaudeRepeatedState;
  // False means the scan stopped before the target size.
  // size and mtimeMs identify the target revision. scanOffset resumes within it.
  complete?: boolean;
  scanOffset?: number;
  pendingBytes?: string;
  missingAt?: number;
}

// The values of a Codex reducer state that a display reader reads. `pendingOwnership` says whether a turn's usage waits
// for its owner, and `pendingRequests` says whether a request's usage waits for its response. Each one alone holds the
// usage open. `agentPath` names a delegated child, and `openingSessionId` names a native child in cache details.
export interface SpendDisplayState {
  pendingOwnership: boolean;
  pendingRequests: boolean;
  agentPath?: string;
  openingSessionId?: string;
}

// A spend record without its reducer state, for display only. It cannot resume a scan, so the ledger never takes it.
export type SpendDisplayRecord = Omit<SpendFileIndex, 'parserState' | 'display'> & {
  parserState?: never;
  display: SpendDisplayState;
};

// A record that a display reader takes: a ledger record or a display record.
export type SpendRecordView = SpendFileIndex | SpendDisplayRecord;

function reducerState(record: SpendRecordView): Record<string, unknown> | null {
  const state: unknown = record.parserState;
  return state !== null && typeof state === 'object' ? (state as Record<string, unknown>) : null;
}

function pendingOwnershipOf(record: SpendRecordView): boolean {
  if (record.display) return record.display.pendingOwnership;
  const owners = reducerState(record)?.pendingOwnership;
  return owners !== null && typeof owners === 'object' && Object.keys(owners).length > 0;
}

function pendingRequestsOf(record: SpendRecordView): boolean {
  if (record.display) return record.display.pendingRequests;
  const requests = reducerState(record)?.pendingRequests;
  return (
    requests !== null &&
    typeof requests === 'object' &&
    Object.values(requests).some((events) => Array.isArray(events) && events.length > 0)
  );
}

function agentPathOf(record: SpendRecordView): string | undefined {
  const agentPath = record.display ? record.display.agentPath : reducerState(record)?.agentPath;
  return typeof agentPath === 'string' ? agentPath : undefined;
}

function openingSessionIdOf(record: SpendRecordView): string | undefined {
  const sessionId = record.display ? record.display.openingSessionId : reducerState(record)?.openingSessionId;
  return typeof sessionId === 'string' ? sessionId : undefined;
}

// The display form of a record omits resumable state and retains the reducer values that display readers use.
export function spendDisplayRecord(record: SpendFileIndex): SpendDisplayRecord {
  const { parserState: _state, display: _display, rolling: savedRolling, ...rest } = record;
  let rolling = savedRolling;
  if (!rolling) {
    const intervals = unplacedSpendIntervals(record);
    if (intervals.length) rolling = rollingSpend([], intervals);
  }
  const agentPath = agentPathOf(record);
  const openingSessionId = openingSessionIdOf(record);
  return {
    ...rest,
    ...(rolling && {
      rolling: rolling.rows
        ? rollingSpend(
            rolling.rows.map(({ bucket, last }) => ({ bucket, last })),
            rolling.uncertain,
          )
        : rolling,
    }),
    display: {
      pendingOwnership: pendingOwnershipOf(record),
      pendingRequests: pendingRequestsOf(record),
      ...(agentPath === undefined ? {} : { agentPath }),
      ...(openingSessionId === undefined ? {} : { openingSessionId }),
    },
  };
}

export interface SpendLedger {
  workspace: string;
  parserGeneration: number;
  // Resumable scan progress. A file part-way through a rescan appears here as its partial
  // record, so the next slice knows where to carry on.
  files: SpendFileIndex[];
  // Last complete records supply display figures while partial rescans advance in files.
  // Filtering files by complete loses the previous complete record during a rescan.
  completeFiles: SpendFileIndex[];
  // The recorded folder of each session that Project cost leaves out, by the canonical path of its transcript.
  outsideFolders: ReadonlyMap<string, string>;
}

// A pass over many changed sessions computes them in slices of this length, in milliseconds. At most
// `FIGURES_IN_ONE_TURN` changed sessions need no pass. After `FIGURES_ROUNDS` rounds that each end with more changed
// sessions, a pass publishes the figures of its last round.
export const FIGURES_SLICE_MS = 4;
export const FIGURES_IN_ONE_TURN = 8;
export const FIGURES_ROUNDS = 3;

// Cache session figures by their source lists, record identities, and pending ownership.
// Source changes recalculate only sessions that reference them, including dispatched sources.
// Records retain their identity until the ledger replaces them.
// calculate prices at its supplied time and otherwise depends only on its arguments and pending.
// An optional projection is the last step over each session's figures, and reads one more input.
// A new input runs only that step again, over the held figures, and never runs calculate.
// assemble runs only when a session's figures or projections change.
// Pending answers are watched only for dispatched sources that await the ledger.
// Matching records, sources, normalization generation, and projection input reuse the cached value without resolving paths.
// Invalidating a cached path advances the generation and forces source resolution.
// A caller can compute the changed sessions before the read: `compare` lists them, `fill` computes one, and `settle`
// reads from the comparison. A filled result enters the value only while its inputs equal those of that read.
// `shared` is another cache whose held figures this one takes for equal inputs.
export class SessionFiguresCache<T, R, P = T> {
  private files: readonly SpendRecordView[] | null = null;
  private sources: readonly SessionSpendSource[] | null = null;
  private generation = -1;
  // Each dispatched source a held session consulted `pending` for, its record, and the answer.
  private watched: SpendPendingAnswers = new Map();
  private groups = new Map<string, SessionSourceGroup>();
  private held = new Map<string, HeldSessionFigures<T, P>>();
  private readonly filled = new Map<string, FilledSessionFigures<T, P>>();
  private value!: R;
  private input: unknown;
  private pricedAt = Date.now();
  private pricingUntil = publicPricingValidUntil(this.pricedAt);

  constructor(private readonly shared?: SessionFiguresCache<T, unknown, P>) {}

  read(
    files: readonly SpendRecordView[],
    sources: readonly SessionSpendSource[],
    calculate: SessionFiguresCalculation<T>,
    assemble: (figures: ReadonlyMap<string, P>) => R,
    pending: SpendSourcePending = () => true,
    projection?: { input: unknown; project: (figures: T) => P },
    quotedAt = Date.now(),
  ): R {
    const compared = this.compare(files, sources, pending, projection?.input, quotedAt);
    if (compared) return this.settle(compared, calculate, assemble, projection?.project);
    this.filled.clear();
    return this.value;
  }

  // The value of the last complete read, without a check of its inputs. Undefined before the first read.
  last(): R | undefined {
    return this.value;
  }

  // Compares the held and filled figures with these inputs. Null means that the value of the last read is current.
  compare(
    files: readonly SpendRecordView[],
    sources: readonly SessionSpendSource[],
    pending: SpendSourcePending = () => true,
    input?: unknown,
    quotedAt = Date.now(),
  ): SessionFiguresComparison<T, P> | null {
    const pricingMoved = quotedAt < this.pricedAt || quotedAt >= this.pricingUntil;
    const heldFiles = this.files;
    if (
      heldFiles &&
      input === this.input &&
      !pricingMoved &&
      !this.pendingMoved(pending) &&
      sources === this.sources &&
      spendFileNormalizationGeneration === this.generation &&
      files.length === heldFiles.length &&
      files.every((record, at) => record === heldFiles[at])
    ) {
      return null;
    }
    const generation = spendFileNormalizationGeneration;
    const groups = sources === this.sources ? this.groups : sessionSourceGroups(sources);
    const records = new Map(files.map((record) => [spendRecordKey(record), record]));
    const watched = new Map<string, { record: SpendRecordView | undefined; answer: boolean }>();
    const sessions: ComparedSession<T, P>[] = [];
    const changed: ComparedSession<T, P>[] = [];
    for (const [sessionId, group] of groups) {
      const keys = group.sources.map((source, at) =>
        records.has(group.lexical[at]) ? group.lexical[at] : normalizeSpendFile(source.file),
      );
      const found = keys.map((key) => records.get(key));
      let waiting: Map<string, boolean> | null = null;
      for (let at = 0; at < keys.length; at++) {
        if (group.sources[at].dispatchedFrom !== undefined && spendRecordAwaitsLedger(found[at])) {
          const answer = pending(keys[at], found[at]);
          (waiting ??= new Map()).set(keys[at], answer);
          watched.set(keys[at], { record: found[at], answer });
        }
      }
      const session: ComparedSession<T, P> = {
        sessionId,
        sources: group.sources,
        records: found,
        waiting,
        entry: undefined,
        current: false,
      };
      this.match(session, input, quotedAt);
      sessions.push(session);
      if (!session.current) changed.push(session);
    }
    return {
      // The list is copied, because the ledger edits its own array in place.
      files: files.slice(),
      sources,
      groups,
      generation,
      watched,
      pending,
      input,
      quotedAt,
      pricingUntil: pricingMoved ? publicPricingValidUntil(quotedAt) : this.pricingUntil,
      sessions,
      changed,
    };
  }

  // Computes one session of a comparison and keeps the result aside for a later read with equal inputs.
  fill(
    compared: SessionFiguresComparison<T, P>,
    session: ComparedSession<T, P>,
    calculate: SessionFiguresCalculation<T>,
    project?: (figures: T) => P,
  ): void {
    session.entry = this.made(compared, session, calculate, project);
    session.current = true;
    const { input, quotedAt: pricedAt, pricingUntil } = compared;
    this.filled.set(session.sessionId, { entry: session.entry, input, pricedAt, pricingUntil });
  }

  // Reads from a comparison: computes each changed session that no fill computed, and replaces the value.
  settle(
    compared: SessionFiguresComparison<T, P>,
    calculate: SessionFiguresCalculation<T>,
    assemble: (figures: ReadonlyMap<string, P>) => R,
    project?: (figures: T) => P,
  ): R {
    const next = new Map<string, HeldSessionFigures<T, P>>();
    let moved = this.files === null;
    for (const session of compared.sessions) {
      const entry = session.current ? session.entry! : this.made(compared, session, calculate, project);
      moved ||= entry !== this.held.get(session.sessionId);
      next.set(session.sessionId, entry);
    }
    moved ||= next.size !== this.held.size;
    this.held = next;
    this.watched = compared.watched;
    this.files = compared.files;
    this.sources = compared.sources;
    this.groups = compared.groups;
    this.generation = compared.generation;
    this.input = compared.input;
    this.pricedAt = compared.quotedAt;
    this.pricingUntil = compared.pricingUntil;
    this.filled.clear();
    if (moved) {
      this.value = assemble(
        new Map(
          [...next].flatMap(([sessionId, entry]) =>
            entry.projected === undefined ? [] : [[sessionId, entry.projected] as const],
          ),
        ),
      );
    }
    return this.value;
  }

  // Finds figures that were made from exactly the sources, records, answers and price window of a compared session,
  // in the held, the filled and then the shared figures. They are current when their projection read the same input,
  // or when they hold no value to project.
  private match(session: ComparedSession<T, P>, input: unknown, quotedAt: number): void {
    const take = (
      entry: HeldSessionFigures<T, P> | undefined,
      madeWith: unknown,
      pricedAt: number,
      pricingUntil: number,
    ): boolean => {
      if (!entry || quotedAt < pricedAt || quotedAt >= pricingUntil || !sameSessionInputs(entry, session)) return false;
      session.entry = entry;
      session.current = madeWith === input || entry.value === undefined;
      return session.current;
    };
    const { filled, held, shared } = this;
    if (take(held.get(session.sessionId), this.input, this.pricedAt, this.pricingUntil)) return;
    const kept = filled.get(session.sessionId);
    if (kept && take(kept.entry, kept.input, kept.pricedAt, kept.pricingUntil)) return;
    if (shared) take(shared.held.get(session.sessionId), shared.input, shared.pricedAt, shared.pricingUntil);
  }

  // The figures of one compared session. Figures that lack only the present projection input run the projection alone.
  private made(
    compared: SessionFiguresComparison<T, P>,
    session: ComparedSession<T, P>,
    calculate: SessionFiguresCalculation<T>,
    project: (figures: T) => P = (figures) => figures as unknown as P,
  ): HeldSessionFigures<T, P> {
    const { sessionId, sources, records, waiting, entry } = session;
    if (entry?.value !== undefined) return { ...entry, projected: project(entry.value) };
    const own = [...new Set(records.filter((record): record is SpendRecordView => record !== undefined))];
    const value = calculate(
      sessionId,
      own,
      sources,
      (file, record) => waiting?.get(file) ?? compared.pending(file, record),
      compared.quotedAt,
    );
    return { sources, records, waiting, value, projected: value === undefined ? undefined : project(value) };
  }

  // The pending answers used by the last read.
  // Each read replaces the map, so callers can retain the answers for one drawing.
  answers(): SpendPendingAnswers {
    return this.watched;
  }

  // Whether a dispatched source's pending answer changed since the supplied read.
  // This change invalidates figures even when no file changed.
  pendingMoved(pending: SpendSourcePending, since: SpendPendingAnswers = this.watched): boolean {
    for (const [file, { record, answer }] of since) {
      if (pending(file, record) !== answer) {
        return true;
      }
    }
    return false;
  }
}

function sameSessionInputs(
  entry: HeldSessionFigures<unknown, unknown>,
  session: Pick<HeldSessionFigures<unknown, unknown>, 'sources' | 'records' | 'waiting'>,
): boolean {
  return (
    sameSessionSources(entry.sources, session.sources) &&
    session.records.every((record, at) => record === entry.records[at]) &&
    sameWaiting(entry.waiting, session.waiting)
  );
}

function sameWaiting(held: ReadonlyMap<string, boolean> | null, next: ReadonlyMap<string, boolean> | null): boolean {
  return (
    (held?.size ?? 0) === (next?.size ?? 0) && [...(next ?? [])].every(([file, answer]) => held?.get(file) === answer)
  );
}

function spendRecordUsagePending(record: SpendRecordView | undefined): boolean {
  return record?.parserKind === 'codex' && (pendingOwnershipOf(record) || pendingRequestsOf(record));
}

// A whole source has no unfinished line or unresolved usage.
function spendRecordWhole(record: SpendRecordView | undefined): record is SpendRecordView {
  return (
    !!record &&
    record.complete !== false &&
    !record.trailingBytes &&
    !record.trailing &&
    !spendRecordUsagePending(record) &&
    Array.isArray(record.lifetimeBuckets)
  );
}

// A present file scanned to its end with an unfinished final line.
function spendRecordWriting(record: SpendRecordView | undefined): record is SpendRecordView {
  return (
    !!record &&
    record.missingAt === undefined &&
    record.complete !== false &&
    Array.isArray(record.lifetimeBuckets) &&
    !!(record.trailing || record.trailingBytes)
  );
}

// A present, fully scanned file whose newest turn remains open.
// A final reply, interruption, error, or recorded process end closes the turn.
function spendRecordRunning(record: SpendRecordView | undefined): record is SpendRecordView {
  const outcome = record?.outcome;
  return (
    spendRecordWhole(record) &&
    record.missingAt === undefined &&
    !!outcome &&
    !outcome.finished &&
    !outcome.interrupted &&
    !outcome.error &&
    outcome.processEndedAt === undefined
  );
}

// A dispatched source whose hold on its parent depends on the ledger: the ledger has not read
// it whole, its last line is unfinished, or the session that writes it is still inside a turn.
function spendRecordAwaitsLedger(record: SpendRecordView | undefined): boolean {
  return !spendRecordWhole(record) || spendRecordRunning(record);
}

export type SpendSourcePending = (file: string, record: SpendRecordView | undefined) => boolean;

// The `pending` answer a figures read took for each dispatched source it watched, with the record
// it asked about.
export type SpendPendingAnswers = ReadonlyMap<string, { record: SpendRecordView | undefined; answer: boolean }>;

// A queued dispatched source remains held.
// An unfinished line or open turn holds a present source while its last write meets the history cutoff.
// Other sources release their hold, including absent files and sources outside the history limit.
export function spendSourceHeld(record: SpendRecordView | undefined, queued: boolean, cutoff: number | null): boolean {
  return (
    queued ||
    ((spendRecordWriting(record) || spendRecordRunning(record)) && (cutoff === null || record.mtimeMs >= cutoff))
  );
}

interface SessionSourceGroup {
  sources: SessionSpendSource[];
  // Each source's path in the form a record is keyed by, when the record uses the same spelling.
  lexical: string[];
}

interface HeldSessionFigures<T, P> {
  sources: readonly SessionSpendSource[];
  records: readonly (SpendRecordView | undefined)[];
  // The `pending` answer for each unread dispatched source the figures read, or null for none.
  waiting: ReadonlyMap<string, boolean> | null;
  value: T | undefined;
  // The projection of `value` with the input of the read that made it.
  projected: P | undefined;
}

// A result that `fill` keeps aside, with the projection input and the price window that made it.
interface FilledSessionFigures<T, P> {
  entry: HeldSessionFigures<T, P>;
  input: unknown;
  pricedAt: number;
  pricingUntil: number;
}

type SessionFiguresCalculation<T> = (
  sessionId: string,
  files: readonly SpendRecordView[],
  sources: readonly SessionSpendSource[],
  pending: SpendSourcePending,
  quotedAt: number,
) => T | undefined;

// One session of a comparison. `entry` holds the figures that its inputs made, and `current` says whether they need
// neither a calculation nor a projection.
interface ComparedSession<T, P> extends Pick<HeldSessionFigures<T, P>, 'sources' | 'records' | 'waiting'> {
  sessionId: string;
  entry: HeldSessionFigures<T, P> | undefined;
  current: boolean;
}

// The inputs of one moment, resolved for each session. `changed` lists the sessions that were not current then.
export interface SessionFiguresComparison<T, P> {
  files: readonly SpendRecordView[];
  sources: readonly SessionSpendSource[];
  groups: Map<string, SessionSourceGroup>;
  generation: number;
  watched: SpendPendingAnswers;
  pending: SpendSourcePending;
  input: unknown;
  quotedAt: number;
  pricingUntil: number;
  sessions: readonly ComparedSession<T, P>[];
  changed: readonly ComparedSession<T, P>[];
}

// A record's file in the form sources are matched against. The file of a record never changes,
// so the form is held for as long as the record is.
const spendRecordKeys = new WeakMap<SpendRecordView, string>();
function spendRecordKey(record: SpendRecordView): string {
  let key = spendRecordKeys.get(record);
  if (key === undefined) {
    key = normalizeWorkspace(record.file);
    spendRecordKeys.set(record, key);
  }
  return key;
}

function sessionSourceGroups(sources: readonly SessionSpendSource[]): Map<string, SessionSourceGroup> {
  const groups = new Map<string, SessionSourceGroup>();
  for (const source of sources) {
    const group = groups.get(source.sessionId) ?? { sources: [], lexical: [] };
    group.sources.push(source);
    group.lexical.push(normalizeWorkspace(source.file));
    groups.set(source.sessionId, group);
  }
  return groups;
}

function sameSessionSources(held: readonly SessionSpendSource[], next: readonly SessionSpendSource[]): boolean {
  return (
    held === next ||
    (held.length === next.length &&
      held.every(
        (source, at) =>
          source.sessionId === next[at].sessionId &&
          source.file === next[at].file &&
          source.primary === next[at].primary &&
          source.unsettled === next[at].unsettled &&
          source.dispatchedFrom === next[at].dispatchedFrom &&
          source.dispatchedVia === next[at].dispatchedVia &&
          source.dispatchedPrimary === next[at].dispatchedPrimary,
      ))
  );
}

export const PROJECT_SPEND_INTEGRITY_MILLISECONDS = 30_000;
// The ledger save waits for this much quiet after a change, and never longer than the maximum
// after the first unsaved change. The quiet wait equals the maximum, so an ordinary save comes
// `PROJECT_SPEND_SAVE_MAX_MS` after the first unsaved change and at most one save starts in that time.
export const PROJECT_SPEND_SAVE_MAX_MS = 300_000;
export const PROJECT_SPEND_SAVE_MS = PROJECT_SPEND_SAVE_MAX_MS;
// An unfinished scan that holds more than this many bytes of one line continues before other
// sources, and stops when that line ends.
export const PROJECT_SPEND_HELD_LINE_BYTES = 64 * 1024;

export function spendRecordHoldsLongLine(record: SpendFileIndex): boolean {
  return (
    record.complete === false &&
    // The decoded length comes from the base64 length and its padding, without decoding.
    Buffer.byteLength(record.pendingBytes ?? '', 'base64') > PROJECT_SPEND_HELD_LINE_BYTES
  );
}

// An incomplete record without its held bytes reads its unfinished line again from its offset.
export function releaseSpendHeldLine(record: SpendFileIndex): SpendFileIndex {
  if (record.complete !== false) {
    return record;
  }
  const { pendingBytes: _pendingBytes, trailingBytes: _trailingBytes, ...rest } = record;
  return { ...rest, scanOffset: record.offset, trailing: '' };
}
// A failed ledger save tries again after this wait, and each later wait doubles. After
// `PROJECT_SPEND_SAVE_RETRIES` tries the save stays owed until the next ledger change or flush.
export const PROJECT_SPEND_SAVE_RETRY_MS = 2_000;
export const PROJECT_SPEND_SAVE_RETRIES = 5;

// The wait before the next try of a failed ledger save, or null once every try is spent.
export function projectSpendSaveRetryDelay(retries: number): number | null {
  return retries < PROJECT_SPEND_SAVE_RETRIES ? PROJECT_SPEND_SAVE_RETRY_MS * 2 ** retries : null;
}
// Saved source records require a rebuild when the parser generation of their agent differs.
// Increase an agent's generation when a stored field of its records changes the conclusions consumers draw from it.
// Increase both generations for a change that alters both agents' records.
export const PROJECT_SPEND_PARSER_GENERATIONS: Readonly<Record<'claude' | 'codex', number>> = { claude: 73, codex: 71 };

// Earlier shared generations whose records of one agent match that agent's generation.
// Each mapping names the agent generation of the stored facts.
// A later bump of one agent's generation stops accepting that agent's earlier records.
export const PROJECT_SPEND_PARSER_IMPORTS: Readonly<Record<'claude' | 'codex', Readonly<Record<number, number>>>> = {
  claude: { 65: 66 },
  codex: {},
};

// The generation a reducer of this kind writes. A record of an unknown kind matches no generation.
export function spendParserGeneration(kind: 'claude' | 'codex' | undefined): number {
  return kind === undefined ? 0 : PROJECT_SPEND_PARSER_GENERATIONS[kind];
}

// Whether a saved record of this kind and generation holds current facts.
// A record keeps the generation it was written with, so cost-state dependencies of unchanged sources keep their identity.
export function spendParserCurrent(kind: unknown, generation: unknown): boolean {
  if (kind !== 'claude' && kind !== 'codex') return false;
  const current = PROJECT_SPEND_PARSER_GENERATIONS[kind];
  return generation === current || PROJECT_SPEND_PARSER_IMPORTS[kind][generation as number] === current;
}

// The ledger header generation. Readers ignore its value, and older readers require a nonnegative integer.
const PROJECT_SPEND_LEDGER_GENERATION = Math.max(
  PROJECT_SPEND_PARSER_GENERATIONS.claude,
  PROJECT_SPEND_PARSER_GENERATIONS.codex,
);

export function projectSpendSourceOfferDue(listingMoved: boolean, now: number, lastOfferAt: number): boolean {
  return listingMoved || now - lastOfferAt >= PROJECT_SPEND_INTEGRITY_MILLISECONDS;
}

export const SPEND_HOUR_MS = 3_600_000;
const DAY_MILLISECONDS = 24 * SPEND_HOUR_MS;
const HOURLY_DOLLAR_TOLERANCE = 1e-9;

export function spendHourStart(at: number): number {
  return Math.floor(at / SPEND_HOUR_MS) * SPEND_HOUR_MS;
}

// The start of the Project cost history limit. Null reads all history.
export function projectSpendHistoryCutoff(historyDays: number, now: number): number | null {
  if (!Number.isFinite(historyDays) || historyDays < 1) {
    return null;
  }
  return now - Math.floor(historyDays) * DAY_MILLISECONDS;
}

export interface SpendSourceRevision {
  sourceIdentity?: string;
  size: number;
  mtimeMs: number;
}

// Skip files last modified before both the cutoff and the 24-hour window, and retain their saved records.
// A limit of one day ends inside the window's first hour, which the 24-hour figure counts in full.
// An undefined revision means no file facts were read. Null means the file is absent.
export function projectSpendOfferDecision(
  previous: SpendFileIndex | undefined,
  revision: SpendSourceRevision | null | undefined,
  cutoff: number | null,
  now: number,
): 'skip' | 'current' | 'queue' {
  if (
    revision &&
    cutoff !== null &&
    revision.mtimeMs < cutoff &&
    revision.mtimeMs < spendHourStart(now - DAY_MILLISECONDS)
  ) {
    return 'skip';
  }
  if (!previous) {
    return 'queue';
  }
  if (!revision) {
    return revision === null && previous.missingAt !== undefined ? 'current' : 'queue';
  }
  const changed =
    revision.size !== previous.size ||
    revision.mtimeMs !== previous.mtimeMs ||
    previous.missingAt !== undefined ||
    previous.complete === false ||
    !spendRecordHasLifetimeFacts(previous);
  return changed ? 'queue' : 'current';
}

export interface UsageLineReducer<State = unknown> {
  nativeChildRequests?(): boolean;
  acceptsLine?(line: string): boolean;
  parserKind?: 'claude' | 'codex';
  pushLine(line: string, end?: number): readonly UsageEvent[];
  snapshot(): State;
  turnCount?(): number | null;
  compactionCount?(): number | null;
  recentCompactions?(): readonly ReducerCompaction[];
  // Compactions recorded by the lines pushed since the last call, oldest first. A reducer whose
  // compactions arrive on its usage events instead leaves this out.
  takeCompactionSignals?(): readonly CompactionSignal[];
  takeCompactionRetractions?(): readonly CompactionRetraction[];
  firstTurnAt?(): number | null;
  lastTurnAt?(): number | null;
  newestTurnStartedAt?(): number | null;
  newestTurnOutcome?(): TurnOutcome | null;
}

export type UsageReducerFactory<State = unknown> = (state: State | undefined) => UsageLineReducer<State>;

export interface IndexSpendFileResult {
  record: SpendFileIndex;
  // Whether usage buckets or derived lifetime facts changed.
  // Callers that persist parser progress also need stateChanged.
  totalsChanged: boolean;
  stateChanged: boolean;
  changed: boolean;
  rebuilt: boolean;
  found: boolean;
  // Whether every byte in the observed file revision has been scanned. A false result must
  // be queued again with the returned record, even when its totals did not change.
  complete: boolean;
  // True when the bytes behind the saved offset changed or went away during the slice. The
  // returned record drops its repeated-record detector, so the next slice rebuilds the file.
  invalidated?: boolean;
}

export function spendRecordChangesRail(previous: SpendFileIndex | undefined, current: SpendFileIndex): boolean {
  return current.complete === true || previous?.complete === true;
}

function readyCount(value: number | null | undefined): boolean {
  return value === null || (Number.isSafeInteger(value) && (value ?? -1) >= 0);
}

function readyTimestamp(value: number | null | undefined): boolean {
  return value === null || Number.isFinite(value);
}

function readyClosedChild(value: unknown): boolean {
  return (
    (typeof value === 'string' && value.length > 0) ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as { id?: unknown }).id === 'string' &&
      (value as { id: string }).id.length > 0 &&
      Number.isFinite((value as { closedAt?: unknown }).closedAt))
  );
}

function readyOutcome(value: TurnOutcome | null | undefined): boolean {
  return (
    value === null ||
    (typeof value === 'object' &&
      value !== undefined &&
      typeof value.finished === 'boolean' &&
      typeof value.error === 'boolean' &&
      typeof value.interrupted === 'boolean' &&
      Number.isFinite(value.endedAt) &&
      (!Object.prototype.hasOwnProperty.call(value, 'processEndedAt') || Number.isFinite(value.processEndedAt)) &&
      (!Object.prototype.hasOwnProperty.call(value, 'openChildren') ||
        (Array.isArray(value.openChildren) &&
          value.openChildren.every((id) => typeof id === 'string' && id.length > 0))) &&
      (!Object.prototype.hasOwnProperty.call(value, 'taskCompletions') ||
        validClaudeTaskCompletions(value.taskCompletions)) &&
      (!Object.prototype.hasOwnProperty.call(value, 'closedChildren') ||
        (Array.isArray(value.closedChildren) && value.closedChildren.every(readyClosedChild))))
  );
}

export function spendRecordHasLifetimeFacts(record: SpendFileIndex): boolean {
  return (
    Array.isArray(record.lifetimeBuckets) &&
    Object.prototype.hasOwnProperty.call(record, 'turnCount') &&
    Object.prototype.hasOwnProperty.call(record, 'compactionCount') &&
    Object.prototype.hasOwnProperty.call(record, 'firstTurnAt') &&
    Object.prototype.hasOwnProperty.call(record, 'lastTurnAt') &&
    Object.prototype.hasOwnProperty.call(record, 'newestTurnStartedAt') &&
    Object.prototype.hasOwnProperty.call(record, 'outcome') &&
    Object.prototype.hasOwnProperty.call(record, 'cacheExpiry') &&
    readyCount(record.turnCount) &&
    readyCount(record.compactionCount) &&
    readyTimestamp(record.firstTurnAt) &&
    readyTimestamp(record.lastTurnAt) &&
    readyTimestamp(record.newestTurnStartedAt) &&
    readyOutcome(record.outcome) &&
    spendParserCurrent(record.parserKind, record.parserGeneration)
  );
}

export interface ProjectSpendWindow {
  id: 'last24Hours' | 'sevenDays' | 'thirtyDays';
  label: string;
  dollars: number | null;
  display: string;
  status: 'exact' | 'atLeast' | 'unknown';
  partial: boolean;
  pricedRequests: number;
  unpricedRequests: number;
}

export interface ProjectSpendCategory {
  id: 'claude' | 'codex';
  label: string;
  windows: ProjectSpendWindow[];
}

export interface ProjectSpendView {
  name: string;
  windows: ProjectSpendWindow[];
  categories: ProjectSpendCategory[];
  earliestRecord: string | null;
  lastIndexedAt: number | null;
  rateSources: { source: string; effectiveDate: string | null; provenance: ProjectSpendProvenance }[];
  indexing: boolean;
}

export type ProjectSpendProvenance = 'reported' | 'configured' | 'public';

export interface ProjectSpendPrice {
  dollars: number;
  source: string;
  effectiveDate: string | null;
  estimated: boolean;
  provenance: ProjectSpendProvenance;
}

export type ProjectSpendPricer = (
  bucket: ProjectUsageBucket,
  overrides?: readonly ModelPricingSetting[],
  quotedAt?: number,
) => ProjectSpendPrice | null;

export interface ModelPricingSetting {
  model: string;
  provider?: string;
  inferenceClass?: Exclude<UsageInferenceClass, null>;
  serviceTier?: string;
  input: number;
  output: number;
  cacheWrite30m?: number;
  cacheRead?: number;
  source: string;
  effectiveDate: string;
}

function validEffectiveDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === value;
}

function matchingOverride(bucket: ProjectUsageBucket, entry: ModelPricingSetting): boolean {
  return (
    entry.model === bucket.model &&
    (entry.provider === undefined || entry.provider === bucket.provider) &&
    (entry.inferenceClass === undefined || entry.inferenceClass === bucket.inferenceClass) &&
    (entry.serviceTier === undefined
      ? usesStandardPublicRate(bucket.provider, bucket.serviceTier)
      : canonicalPriceTier(bucket.provider, entry.serviceTier) ===
        canonicalPriceTier(bucket.provider, bucket.serviceTier))
  );
}

// Select by the bucket's local record date rather than today's date. The final comparison
// resolves same-day configuration conflicts consistently even if settings reorder entries.
export function modelPricingOverrideFor(
  bucket: ProjectUsageBucket,
  overrides: readonly ModelPricingSetting[],
): ModelPricingSetting | null {
  return (
    overrides
      .filter(
        (entry) =>
          matchingOverride(bucket, entry) &&
          validEffectiveDate(entry.effectiveDate) &&
          entry.effectiveDate <= bucket.localDate,
      )
      .sort(
        (left, right) =>
          right.effectiveDate.localeCompare(left.effectiveDate) ||
          left.source.localeCompare(right.source) ||
          JSON.stringify(left).localeCompare(JSON.stringify(right)),
      )[0] ?? null
  );
}

// Names where a recorded cost came from, or null for a basis that is not a recorded price.
function recordedCostSource(basis: string | null | undefined): string | null {
  const multiplier = recordedListMultiplier(basis);
  if (multiplier === undefined) {
    return null;
  }
  return multiplier === 1
    ? 'Claude CLI recorded list price'
    : `Claude CLI recorded list price, times ${multiplier} for Amazon Bedrock`;
}

export function publicProjectSpendPrice(
  bucket: ProjectUsageBucket,
  overrides: readonly ModelPricingSetting[] = [],
  quotedAt?: number,
): ProjectSpendPrice | null {
  const recordedSource = recordedCostSource(bucket.reportedCostBasis);
  if (bucket.reportedCost !== null && recordedSource) {
    return {
      dollars: bucket.reportedCost,
      source: recordedSource,
      effectiveDate: null,
      estimated: true,
      provenance: 'public',
    };
  }
  const summedTokens =
    bucket.usage.input +
    bucket.usage.cacheWrite1h +
    bucket.usage.cacheWrite5m +
    (bucket.usage.cacheWrite30m ?? 0) +
    bucket.usage.cacheRead;
  const configured = modelPricingOverrideFor(bucket, overrides);
  if (
    hasRequestContextPricing(bucket.model, bucket.provider) &&
    bucket.contextBand == null &&
    !bucket.usage.byContextBand &&
    bucket.requests > 1 &&
    contextBandForRequest(bucket.model, bucket.provider, summedTokens) !== 'short' &&
    bucket.reportedCost === null &&
    configured === null
  ) {
    return null;
  }
  const quote = quoteUsage({
    quotedAt,
    usage: bucket.usage,
    model: bucket.model,
    provider: bucket.provider,
    contextWindow: bucket.contextWindow,
    requestTokens: bucket.contextBand == null && !bucket.usage.byContextBand ? summedTokens : null,
    contextBand: bucket.contextBand,
    inferenceClass: bucket.inferenceClass,
    serviceTier: bucket.serviceTier,
    reportedCost: bucket.reportedCost,
    override: configured
      ? {
          rate: {
            input: configured.input,
            output: configured.output,
            ...(configured.cacheWrite30m === undefined ? {} : { cacheWrite30m: configured.cacheWrite30m }),
            ...(configured.cacheRead === undefined ? {} : { cacheRead: configured.cacheRead }),
          },
          source: configured.source,
          effectiveDate: configured.effectiveDate,
          ...(configured.serviceTier === undefined ? {} : { serviceTier: configured.serviceTier }),
        }
      : null,
  });
  return quote
    ? {
        dollars: quote.cost,
        source: quote.reported ? 'Provider-reported cost' : quote.source,
        effectiveDate: quote.effectiveDate,
        estimated: !quote.reported,
        provenance: quote.reported ? 'reported' : configured ? 'configured' : 'public',
      }
    : null;
}

export function emptyUsage(): UsageCounts {
  return { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheWrite30m: 0, cacheRead: 0, output: 0, thinking: 0 };
}

export function normalizeWorkspace(workspace: string): string {
  const unified = path.resolve(workspace).replace(/\\/g, '/');
  return process.platform === 'win32' ? unified.toLowerCase() : unified;
}

const canonicalPaths = new Map<string, string>();
// Invalidate figure caches when dropping a resolved path allows it to name another file.
let spendFileNormalizationGeneration = 0;

function canonicalPath(file: string): string {
  const cached = canonicalPaths.get(file);
  if (cached !== undefined) {
    return cached;
  }
  let resolved = path.resolve(file);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    /* a disappeared source still has an identity */
  }
  const normalized = normalizeWorkspace(resolved);
  canonicalPaths.set(file, normalized);
  return normalized;
}

export function normalizeSpendFile(file: string): string {
  return canonicalPath(file);
}

// The last part of a spend path in lower case, without one `.zst` ending. Both `/` and `\` end a part on every host.
// The answer is null for an empty part, `.`, `..` or a part with `:`, because path rules can give those another name.
// Two files with one pair key have one such name when neither answer is null.
export function spendFileName(file: string): string | null {
  const name = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1).replace(/\.zst$/, '');
  if (!name || name === '.' || name === '..' || name.includes(':')) return null;
  return name.toLowerCase();
}

export function invalidateSpendFileNormalization(file: string): void {
  if (canonicalPaths.delete(file)) {
    spendFileNormalizationGeneration++;
  }
}

export function localDate(at: number | Date): string {
  const date = typeof at === 'number' ? new Date(at) : at;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function localMidnight(at: number | Date = Date.now()): Date {
  const date = new Date(typeof at === 'number' ? at : at.getTime());
  date.setHours(0, 0, 0, 0);
  return date;
}

export function projectSpendWindows(at: number | Date = Date.now()) {
  const midnight = localMidnight(at);
  const start = (daysBefore: number) => {
    const date = new Date(midnight);
    date.setDate(date.getDate() - daysBefore);
    return localDate(date);
  };
  return [
    { id: 'last24Hours', label: '24 hours', startMs: spendHourStart(Number(at) - DAY_MILLISECONDS) },
    { id: 'sevenDays', label: '7 days', startDate: start(6) },
    { id: 'thirtyDays', label: '30 days', startDate: start(29) },
  ] as const;
}

// Band slices carry token volume. The final pass's band owns the response's one request.
function usageBandEvents(event: UsageEvent): UsageEvent[] {
  const bands = event.usage.byContextBand;
  if (!bands || event.reportedCost !== null) return [event];
  // Wait requests stay on the first band's slice, so a split event counts them once. Every slice
  // keeps its tool results, and only the slice holding the request's count counts the request.
  return (['short', 'long'] as const)
    .flatMap((contextBand) => {
      const usage = bands[contextBand];
      return usage ? [{ ...event, contextBand, usage: { ...usage } }] : [];
    })
    .map((slice, index) => {
      if (index === 0 || !slice.waits) return slice;
      const { waits: _waits, ...rest } = slice;
      return rest;
    });
}

function requestInputTokens(usage: UsageCounts): number {
  return usage.input + usage.cacheWrite1h + usage.cacheWrite5m + (usage.cacheWrite30m ?? 0) + usage.cacheRead;
}

function bucketIsEmpty(bucket: ProjectUsageBucket): boolean {
  return (
    bucket.requests === 0 &&
    bucket.usage.input === 0 &&
    bucket.usage.cacheWrite1h === 0 &&
    bucket.usage.cacheWrite5m === 0 &&
    (bucket.usage.cacheWrite30m ?? 0) === 0 &&
    bucket.usage.cacheRead === 0 &&
    bucket.usage.output === 0 &&
    bucket.usage.thinking === 0 &&
    (bucket.unclassifiedCacheWrite ?? 0) === 0 &&
    (bucket.reportedCost === null || bucket.reportedCost === 0)
  );
}

export function aggregateUsageEvents(
  events: readonly UsageEvent[],
  existing: ProjectUsageBucket[] = [],
): ProjectUsageBucket[] {
  const byKey = new Map(
    existing.map((bucket) => [
      projectUsageKey(bucket, bucket.localDate),
      { ...bucket, usage: bucket.usage.byContextBand ? structuredClone(bucket.usage) : { ...bucket.usage } },
    ]),
  );
  for (const event of events.flatMap(usageBandEvents)) {
    const date = localDate(event.timestamp);
    const contextBand = event.usage.byContextBand
      ? (event.contextBand ?? null)
      : (event.contextBand ?? contextBandForRequest(event.model, event.provider, requestInputTokens(event.usage)));
    const keyed = { ...event, contextBand };
    const key = projectUsageKey(keyed, date);
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = {
        localDate: date,
        agent: event.agent,
        provider: event.provider,
        model: event.model,
        contextWindow: event.contextWindow,
        contextBand,
        billingClass: event.billingClass,
        inferenceClass: event.inferenceClass,
        serviceTier: event.serviceTier,
        reportedCostBasis: event.reportedCostBasis ?? null,
        linkedSessionId: event.linkedSessionId ?? null,
        linkedInvocationId: event.linkedInvocationId ?? null,
        incomplete: event.incomplete === true,
        ...(event.requestCountExact === false ? { requestCountExact: false as const } : {}),
        ...(event.usageOrigin ? { usageOrigin: event.usageOrigin } : {}),
        reportedCost: event.reportedCost === null ? null : 0,
        usage: emptyUsage(),
        requests: 0,
      };
      byKey.set(key, bucket);
    }
    addPricedUsage(bucket.usage, event.usage);
    bucket.unclassifiedCacheWrite = (bucket.unclassifiedCacheWrite ?? 0) + (event.unclassifiedCacheWrite ?? 0);
    if (!bucket.unclassifiedCacheWrite) {
      delete bucket.unclassifiedCacheWrite;
    }
    addUsageWaits(bucket, event.waits);
    addUsageTools(bucket, event);
    bucket.requests += event.usage.requests ?? 1;
    if (event.reportedCost !== null) {
      bucket.reportedCost = (bucket.reportedCost ?? 0) + event.reportedCost;
    }
    if (bucketIsEmpty(bucket)) {
      byKey.delete(key);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    projectUsageKey(a, a.localDate).localeCompare(projectUsageKey(b, b.localDate)),
  );
}

// # Cache expiry and compaction, derived in exact request order
//
// Daily and lifetime buckets combine requests and discard their adjacency.
// Derive these facts while the reducer still emits requests in source order.
// The figures report input cost after a preceding request's cache expired, and the part of it
// that a warm cache would have read instead. Fresh prompt text and unrecorded cache-key changes
// also affect the input cost. Cost added leaves out the new text.

// One qualifying return, kept in the shape the cost resolver already quotes.
export interface CacheExpiryReturn {
  timestamp?: number | null;
  // The lifetime that had run out on the previous request.
  lifetime: CacheTier;
  // The request-to-request gap that crossed it, in milliseconds.
  gapMs: number;
  // The return request itself, as one priceable row. Its cache read is `request.usage.cacheRead`.
  request: ProjectUsageBucket;
  // The visible turn the return request opened, or null where a saved return does not name it.
  visibleTurnId: string | null;
  // The return request's key, which a Claude card matches against its turn's response ids, or
  // null where a saved return does not name it.
  requestKey: string | null;
  // The reusable context from the previous request's final executor pass.
  // A return measured from a compaction holds its cached prefix instead.
  // Null where no record establishes that size, or
  // where a saved return does not name it, which leaves its cost added unavailable.
  previousInputSide: number | null;
  firstPassUsage?: UsageCounts;
  firstPassContextBand?: 'short' | 'long' | null;
}

export interface CacheExpiryFacts {
  childSources?: NativeChildCacheFacts[];
  incompleteSources?: number;
  // Exact qualifying returns, split by the lifetime that ran out. These counts stay exact
  // however many returns the source held.
  counts: Record<CacheTier, number>;
  // The newest of those returns in full, bounded by `RETAINED_CACHE_EXPIRY_RETURNS`.
  returns: CacheExpiryReturn[];
  // True once a return has been dropped from `returns`. A dollar figure built from the list
  // is then a lower bound, while the counts above remain the whole answer.
  truncated: boolean;
  // The longest qualifying gap, in milliseconds.
  longestGapMs: number | null;
  // Expired-cache pairs excluded for changed compaction count, model, provider, service tier, inference region, effort, or tool-list version.
  // Unknown effort or tool-list version does not establish a change.
  excluded: number;
  // Pairs with unknown lifetime, invalid clocks, incomplete requests, or main requests with no visible turn.
  // Delayed requests older than the current carry also count here.
  unavailable: number;
}

export interface CompactionFact {
  // Which compaction this is in the source, counting from one.
  ordinal: number;
  // The recorded compaction time, while the reducer's newest-compaction window still holds
  // it. An older compaction in a long source keeps its other facts and reports no time.
  at: number | null;
  trigger: string | null;
  // Arc started this compaction for an idle session. `trigger` is still `manual`.
  idle?: true;
  // The input-side tokens the last request before this compaction sent, and the tokens the
  // first request after it sent. A usage record establishes no other context size.
  contextBefore: number | null;
  contextAfter: number | null;
  // Primary requests after this compaction, until the next compaction or the source's end.
  requestsAfter: number;
  // That first request after the compaction, as one priceable row. A compaction that ends a
  // session keeps none, and reports zero later requests rather than no fact at all.
  firstRequestAfter: ProjectUsageBucket | null;
  // The compaction request's own usage, where the source records it, with the identity that
  // billed it. A compacted record carries the usage without that identity, and the settings
  // record after it names the identity, so an unanswered field stays null rather than taking
  // the value of a request that is not this one.
  requestUsage: TurnUsage | null;
  requestModel: string | null;
  requestProvider: string | null;
  requestServiceTier: string | null;
  requestContextWindow: number | null;
}

// The newest ordinary request, reduced to what the next comparison needs.
// A preparatory compaction updates its visible identity to exclude another return in that native turn.
// The saved ledger preserves this comparison across incremental slices.
export interface CacheExpiryCarry {
  requestKey: string | null;
  timestamp: number;
  visibleTurnId: string | null;
  lifetime: CacheTier | null;
  model: string | null;
  provider: string | null;
  serviceTier: string | null;
  effort?: string | null;
  toolListVersion?: number | null;
  inferenceClass: UsageInferenceClass;
  compactionsBefore: number;
  // Final-pass context, or aggregate input when the event supplies no separate measurement.
  inputTokens: number;
  incomplete: boolean;
  // The newest compaction after this request, when one came before the next request. The next
  // comparison measures from it instead of from the request.
  compaction?: CacheExpiryCarryCompaction;
}

export interface CacheExpiryCarryCompaction {
  // The compaction's ordinal, which stands in for the request's compaction count.
  ordinal: number;
  // The compaction's own time, or null where its record names no usable time.
  at: number | null;
  // The cached prefix the compaction left, in tokens, which stands in for the request's input
  // side as the reusable size. Null where no record establishes it.
  prefixTokens: number | null;
}

export interface CacheExpiryLedger {
  facts: CacheExpiryFacts;
  compactions: CompactionFact[];
  carry: CacheExpiryCarry | null;
  // The request key of the newest recorded return and of the newest recorded compaction, so
  // a revision arriving in a later slice reaches the row it replaces.
  newestReturnKey: string | null;
  newestCompactionKey: string | null;
  // Facts for compactions a request reached, which trailing facts pushed out of `compactions`.
  // A restored scan holds them again, because a later slice can revoke the trailing compaction.
  displacedCompactions?: CompactionFact[];
  // Recent identified compactions keep their predecessor while billing identity is delayed.
  compactionReturns?: CacheExpiryCompactionReturn[];
  compactionBaseLongestGapMs?: number | null;
}

export interface CacheExpiryCompactionReturn {
  requestKey: string;
  ordinal: number;
  previous: CacheExpiryCarry;
  verdict: CacheExpiryVerdict;
  next: CacheExpiryCarry | null;
  request: ProjectUsageBucket | null;
}

export function emptyCacheExpiryFacts(): CacheExpiryFacts {
  return {
    counts: { '5m': 0, '30m': 0, '1h': 0 },
    returns: [],
    truncated: false,
    longestGapMs: null,
    excluded: 0,
    unavailable: 0,
  };
}

export function emptyCacheExpiryLedger(): CacheExpiryLedger {
  return {
    facts: emptyCacheExpiryFacts(),
    compactions: [],
    carry: null,
    newestReturnKey: null,
    newestCompactionKey: null,
  };
}

export type CacheExpiryVerdict =
  | { kind: 'return'; lifetime: CacheTier; gapMs: number }
  | { kind: 'excluded' }
  | { kind: 'unavailable' }
  | { kind: 'none' };

function positiveClock(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function recordsColdInput(usage: UsageCounts): boolean {
  return usage.input > 0 || usage.cacheWrite1h > 0 || usage.cacheWrite5m > 0 || (usage.cacheWrite30m ?? 0) > 0;
}

// The lifetime a request bought: the one its own record names, or the one its model's price
// row documents where the record is silent. This is the order the rail cache mark uses.
export function requestCacheLifetime(
  recorded: CacheLifetime | null | undefined,
  model: string | null,
  provider: string | null,
): CacheTier | null {
  return recorded ?? cacheLifetimeFor(model, provider);
}

// Classify adjacent primary requests using the preceding request's cache lifetime.
export function classifyCacheExpiry(
  previous: CacheExpiryCarry,
  next: CacheExpiryCarry,
  nextUsage: UsageCounts,
  nativeChild = false,
): CacheExpiryVerdict {
  if (!nativeChild && (previous.visibleTurnId === null || next.visibleTurnId === null)) {
    return { kind: 'unavailable' };
  }
  const from = previous.compaction;
  const fromTime = from ? (from.at ?? 0) : previous.timestamp;
  const fromCompactions = from ? from.ordinal : previous.compactionsBefore;
  // Requests under the same visible prompt do not qualify as a return after cache expiry.
  if (!nativeChild && previous.visibleTurnId === next.visibleTurnId) {
    return { kind: 'none' };
  }
  if (!positiveClock(fromTime) || !positiveClock(next.timestamp) || next.timestamp < fromTime) {
    return { kind: 'unavailable' };
  }
  // A compaction recorded after the request but dated before it is a backwards clock.
  if (from && positiveClock(previous.timestamp) && fromTime < previous.timestamp) {
    return { kind: 'unavailable' };
  }
  // The compaction replaced the request's context, so only its own record decides completeness.
  if ((!from && previous.incomplete) || next.incomplete) {
    return { kind: 'unavailable' };
  }
  const lifetime = previous.lifetime;
  if (lifetime === null) {
    return { kind: 'unavailable' };
  }
  if (!cacheLapsedBy(fromTime, lifetime, next.timestamp)) {
    return { kind: 'none' };
  }
  if (
    fromCompactions !== next.compactionsBefore ||
    previous.model !== next.model ||
    previous.provider !== next.provider ||
    previous.serviceTier !== next.serviceTier ||
    previous.inferenceClass !== next.inferenceClass
  ) {
    return { kind: 'excluded' };
  }
  if (previous.effort != null && next.effort != null && previous.effort !== next.effort) {
    return { kind: 'excluded' };
  }
  if (
    previous.toolListVersion != null &&
    next.toolListVersion != null &&
    previous.toolListVersion !== next.toolListVersion
  ) {
    return { kind: 'excluded' };
  }
  if (!recordsColdInput(nextUsage)) {
    return { kind: 'none' };
  }
  return { kind: 'return', lifetime, gapMs: next.timestamp - fromTime };
}

function requestBucket(event: UsageEvent): ProjectUsageBucket {
  const date = localDate(event.timestamp);
  const contextBand = event.usage.byContextBand
    ? (event.contextBand ?? null)
    : (event.contextBand ?? contextBandForRequest(event.model, event.provider, requestInputTokens(event.usage)));
  return {
    localDate: date,
    agent: event.agent,
    provider: event.provider,
    model: event.model,
    contextWindow: event.contextWindow,
    contextBand,
    billingClass: event.billingClass,
    inferenceClass: event.inferenceClass,
    serviceTier: event.serviceTier,
    reportedCostBasis: event.reportedCostBasis ?? null,
    linkedSessionId: event.linkedSessionId ?? null,
    linkedInvocationId: event.linkedInvocationId ?? null,
    incomplete: event.incomplete === true,
    ...(event.requestCountExact === false ? { requestCountExact: false as const } : {}),
    reportedCost: event.reportedCost,
    usage: { ...structuredClone(event.usage), requests: 1 },
    requests: 1,
    ...(event.compactionUsage ? { compactionUsage: true as const } : {}),
  };
}

function carryFor(event: UsageEvent): CacheExpiryCarry {
  return {
    requestKey: event.requestKey,
    timestamp: event.timestamp,
    visibleTurnId: event.visibleTurnId ?? null,
    lifetime:
      event.agent.toLowerCase() === 'claude' && event.cacheLifetime !== undefined
        ? event.cacheLifetime
        : requestCacheLifetime(event.cacheLifetime, event.model, event.provider),
    model: event.model,
    provider: event.provider,
    serviceTier: event.serviceTier,
    inferenceClass: event.inferenceClass,
    effort: event.effort ?? null,
    toolListVersion: event.toolListVersion ?? null,
    compactionsBefore: event.compactionsBefore ?? 0,
    inputTokens: event.contextTokens ?? requestInputTokens(event.usage),
    incomplete: event.incomplete === true,
  };
}

// Whether this event is one primary-session request the order pass can compare. Delegated
// work is excluded by its link, and a removal or a replacement by its negative request count.
// Advisor consultations do not establish executor cache-expiry neighbors.
function primaryOrderedRequest(event: UsageEvent): boolean {
  return (
    !event.compactionEstimate &&
    !event.compactionUsage &&
    !event.usageOrigin &&
    !event.linkedSessionId &&
    !event.linkedInvocationId &&
    (event.usage.requests ?? 1) > 0
  );
}

function emptyCompactionFact(ordinal: number, contextBefore: number | null): CompactionFact {
  return {
    ordinal,
    at: null,
    trigger: null,
    contextBefore,
    contextAfter: null,
    requestsAfter: 0,
    firstRequestAfter: null,
    requestUsage: null,
    requestModel: null,
    requestProvider: null,
    requestServiceTier: null,
    requestContextWindow: null,
  };
}

// The newest facts for compactions that the carried request reached, oldest first.
function reachedCompactions(facts: readonly CompactionFact[], carry: CacheExpiryCarry | null): CompactionFact[] {
  const reached = carry?.compactionsBefore ?? 0;
  return facts
    .filter((item) => item.ordinal <= reached)
    .sort((left, right) => left.ordinal - right.ordinal)
    .slice(-RETAINED_COMPACTIONS);
}

// Folds the ordered request stream into the derived ledger. One instance covers one source
// file, and it resumes from a saved ledger, so an incremental slice gives the same answer as
// one whole scan of the same bytes.
export class CacheExpiryScan {
  private readonly facts: CacheExpiryFacts;
  private readonly compactions: CompactionFact[];
  private carry: CacheExpiryCarry | null;
  private newestReturnKey: string | null;
  private newestCompactionKey: string | null;
  private readonly compactionReturns: CacheExpiryCompactionReturn[];
  private compactionBaseLongestGapMs: number | null;

  constructor(
    previous?: CacheExpiryLedger,
    private readonly nativeChild: () => boolean = () => false,
  ) {
    const restored = previous ?? emptyCacheExpiryLedger();
    this.facts = {
      counts: { ...restored.facts.counts },
      returns: restored.facts.returns.map((item) => ({
        ...item,
        request: { ...item.request, usage: { ...item.request.usage } },
      })),
      truncated: restored.facts.truncated,
      longestGapMs: restored.facts.longestGapMs,
      excluded: restored.facts.excluded,
      unavailable: restored.facts.unavailable,
    };
    this.carry = restored.carry
      ? {
          ...restored.carry,
          ...(restored.carry.compaction ? { compaction: { ...restored.carry.compaction } } : {}),
        }
      : null;
    // The scan holds only facts for compactions a request reached. A saved ledger also lists
    // trailing compactions, which `ledger()` rebuilds from the carry, because a later slice can
    // revoke the compaction behind one.
    this.compactions = reachedCompactions(
      [...(restored.displacedCompactions ?? []), ...restored.compactions],
      this.carry,
    ).map((item) => ({ ...item }));
    this.newestReturnKey = restored.newestReturnKey;
    this.newestCompactionKey = restored.newestCompactionKey;
    this.compactionReturns = structuredClone(restored.compactionReturns ?? []);
    this.compactionBaseLongestGapMs =
      restored.compactionBaseLongestGapMs === undefined
        ? restored.facts.longestGapMs
        : restored.compactionBaseLongestGapMs;
  }

  push(event: UsageEvent): void {
    if (event.compactionSignal) {
      this.signal(event.compactionSignal);
    }
    if (event.compactionUsage) {
      this.compactionReturn(event);
      return;
    }
    if (!primaryOrderedRequest(event)) {
      return;
    }
    // A child transcript rewrites one response as it grows, and its reducer pairs a removal
    // with a replacement under the same key. The replacement is that same request with larger
    // counts, so it revises what is already recorded instead of opening a new comparison.
    if (this.carry && event.requestKey !== null && event.requestKey === this.carry.requestKey) {
      this.revise(event);
      return;
    }
    const next = carryFor(event);
    // A delayed request can arrive after newer requests when its model becomes known.
    // Keep the newest request as the carry so later gaps use the correct predecessor.
    if (
      this.carry &&
      positiveClock(this.carry.timestamp) &&
      positiveClock(next.timestamp) &&
      next.timestamp < this.carry.timestamp
    ) {
      this.facts.unavailable++;
      return;
    }
    this.revokeCompactions(next.compactionsBefore);
    this.recordCompactions(next, event);
    if (this.carry) {
      this.judge(this.carry, next, event);
    }
    this.carry = next;
  }

  private compactionReturn(event: UsageEvent): void {
    let held = this.compactionReturns.find((item) => item.requestKey === event.requestKey);
    if (
      !held &&
      !this.nativeChild() &&
      event.compactionStart &&
      event.responseId &&
      event.requestKey !== null &&
      this.carry &&
      (event.usage.requests ?? 1) > 0
    ) {
      held = {
        requestKey: event.requestKey,
        ordinal: event.compactionsBefore ?? 0,
        previous: structuredClone(this.carry),
        verdict: { kind: 'none' },
        next: null,
        request: null,
      };
      this.compactionReturns.push(held);
      this.trimCompactionReturns();
    }
    if (!held) return;
    this.removeCompactionReturn(held);
    held.next = null;
    held.request = null;
    if ((event.usage.requests ?? 1) <= 0) return;
    const next = carryFor(event);
    next.compactionsBefore = held.ordinal - 1;
    // Later requests in this native turn cannot create a second primary return.
    if (this.carry && this.carry.timestamp <= event.timestamp && next.visibleTurnId !== null)
      this.carry.visibleTurnId = next.visibleTurnId;
    // An unresolved bill does not establish another eligible comparison.
    if (event.incomplete) return;
    held.next = next;
    held.request = requestBucket(event);
    this.judgeCompaction(held);
  }

  private judgeCompaction(held: CacheExpiryCompactionReturn): void {
    if (!held.next || !held.request) return;
    held.verdict = classifyCacheExpiry(held.previous, held.next, held.request.usage, this.nativeChild());
    this.judge(held.previous, held.next, {
      ...held.request,
      agent: 'codex',
      usageOrigin: undefined,
      timestamp: held.next.timestamp,
      requestKey: held.requestKey,
      visibleTurnId: held.next.visibleTurnId,
      compactionUsage: true,
    });
  }

  private trimCompactionReturns(): void {
    while (this.compactionReturns.length > RETAINED_COMPACTIONS) {
      const removed = this.compactionReturns.shift()!;
      if (removed.verdict.kind === 'return')
        this.compactionBaseLongestGapMs = Math.max(this.compactionBaseLongestGapMs ?? 0, removed.verdict.gapMs);
    }
  }

  private removeCompactionReturn(held: CacheExpiryCompactionReturn): void {
    if (held.verdict.kind === 'return') {
      this.facts.counts[held.verdict.lifetime]--;
      const index = this.facts.returns.findIndex((item) => item.requestKey === held.requestKey);
      if (index >= 0) this.facts.returns.splice(index, 1);
    }
    if (held.verdict.kind === 'unavailable') this.facts.unavailable--;
    if (held.verdict.kind === 'excluded') this.facts.excluded--;
    held.verdict = { kind: 'none' };
    const gaps = this.compactionReturns.flatMap((item) => (item.verdict.kind === 'return' ? [item.verdict.gapMs] : []));
    this.facts.longestGapMs =
      this.compactionBaseLongestGapMs === null && !gaps.length
        ? null
        : Math.max(this.compactionBaseLongestGapMs ?? 0, ...gaps);
  }

  // A compaction after the newest request moves the point the next comparison measures from.
  // The carry keeps the request, and the compaction supplies the time, the compaction count, and
  // the reusable size the comparison uses. A compaction with no usable time leaves the next pair
  // unavailable. The compaction re-reads the old context itself, so a cold pass is the
  // compaction's cost, and the request after it is measured from the compaction alone.
  // A reducer signals each compaction once, so a signal is a new compaction even where its ordinal
  // does not pass the carry's compaction. A revoked compaction gives its ordinal back, and the
  // compaction after it reuses that ordinal and replaces it. Only a compaction the carried request
  // already counts is behind the carry.
  signal(signal: CompactionSignal): void {
    const carry = this.carry;
    if (!carry || signal.ordinal <= carry.compactionsBefore) {
      return;
    }
    if (
      !this.nativeChild() &&
      signal.preparatoryRequestKey &&
      !this.compactionReturns.some((item) => item.requestKey === signal.preparatoryRequestKey)
    ) {
      this.compactionReturns.push({
        requestKey: signal.preparatoryRequestKey,
        ordinal: signal.ordinal,
        previous: structuredClone(carry),
        verdict: { kind: 'none' },
        next: null,
        request: null,
      });
      this.trimCompactionReturns();
    }
    carry.compaction = { ordinal: signal.ordinal, at: signal.at, prefixTokens: signal.prefixTokens };
  }

  // Correct bounded associations before a smaller total can look like suffix removal.
  retractCompactions(change: CompactionRetraction): void {
    const removed = new Set(change.removed.map((item) => item.ordinal));
    const shift = (ordinal: number) => ordinal - change.removed.filter((item) => item.ordinal <= ordinal).length;
    const revoked = this.compactionReturns.filter((item) => removed.has(item.ordinal));
    const reconcile = (carry: CacheExpiryCarry) => {
      const base = carry.compactionsBefore;
      for (const held of revoked) {
        if (carry.visibleTurnId === held.next?.visibleTurnId) {
          if (carry.requestKey === held.previous.requestKey) carry.visibleTurnId = held.previous.visibleTurnId;
          else carry.incomplete = true;
        }
      }
      if (carry.visibleTurnId === `codex-turn:${change.turnId}`) carry.incomplete = true;
      if (carry.compaction) {
        let ordinal = carry.compaction.ordinal;
        if (removed.has(ordinal)) {
          while (removed.has(ordinal)) ordinal--;
          if (ordinal <= base) delete carry.compaction;
          else {
            const boundary = change.compactions.find((item) => item.ordinal === ordinal);
            carry.compaction = { ordinal, at: boundary?.at ?? null, prefixTokens: null };
          }
        }
        if (carry.compaction) carry.compaction.ordinal = shift(carry.compaction.ordinal);
      }
      carry.compactionsBefore = shift(base);
    };
    for (const held of this.compactionReturns) this.removeCompactionReturn(held);
    for (let index = this.compactionReturns.length - 1; index >= 0; index--) {
      const held = this.compactionReturns[index];
      if (removed.has(held.ordinal)) this.compactionReturns.splice(index, 1);
      else {
        held.ordinal = shift(held.ordinal);
        reconcile(held.previous);
        if (held.next) held.next.compactionsBefore = held.ordinal - 1;
      }
    }
    if (this.carry) reconcile(this.carry);
    for (let index = this.compactions.length - 1; index >= 0; index--) {
      const fact = this.compactions[index];
      if (removed.has(fact.ordinal)) this.compactions.splice(index, 1);
      else fact.ordinal = shift(fact.ordinal);
    }
    for (const held of this.compactionReturns) this.judgeCompaction(held);
  }

  // The reducer's compaction count after a line. A record that revokes a compaction lowers the
  // count before any request shows it, so the carry drops the compaction at once. A compaction
  // the reducer cannot estimate, counted after the revocation, then leaves the next pair
  // excluded instead of measured from the revoked compaction.
  compactionCount(count: number): void {
    this.revokeCompactions(count);
    for (let index = this.compactionReturns.length - 1; index >= 0; index--) {
      const held = this.compactionReturns[index];
      if (held.ordinal > count) {
        this.removeCompactionReturn(held);
        this.compactionReturns.splice(index, 1);
      }
    }
  }

  // A compaction count below the carry's compaction means a later record revoked it. Revoking
  // every compaction since the newest request measures from that request again. A partial
  // revocation leaves the compaction to measure from unknown, so the pair is unavailable.
  private revokeCompactions(count: number): void {
    const carry = this.carry;
    if (!carry?.compaction || count >= carry.compaction.ordinal) {
      return;
    }
    if (count <= carry.compactionsBefore) {
      delete carry.compaction;
      return;
    }
    carry.compaction = { ordinal: count, at: null, prefixTokens: null };
  }

  private revise(event: UsageEvent): void {
    const revised = carryFor(event);
    // A child rewrites a response under its first key after a later compaction, and the rewrite
    // carries the newer compaction count. The request still ran before that compaction, so the
    // revision keeps the count it had, and the next request opens the compaction fact.
    if (this.carry && revised.compactionsBefore > this.carry.compactionsBefore) {
      revised.compactionsBefore = this.carry.compactionsBefore;
    }
    // A revision of the request keeps measuring from a compaction that followed it.
    if (this.carry?.compaction && this.carry.compaction.ordinal > revised.compactionsBefore) {
      revised.compaction = { ...this.carry.compaction };
    }
    this.carry = revised;
    const newestReturn = this.facts.returns[this.facts.returns.length - 1];
    if (newestReturn && this.newestReturnKey === event.requestKey) {
      newestReturn.timestamp = positiveClock(event.timestamp) ? event.timestamp : null;
      newestReturn.request = requestBucket(event);
      newestReturn.firstPassUsage = event.firstPassUsage;
      newestReturn.firstPassContextBand = event.firstPassContextBand;
    }
    const newestCompaction = this.compactions[this.compactions.length - 1];
    if (newestCompaction && this.newestCompactionKey === event.requestKey) {
      newestCompaction.firstRequestAfter = requestBucket(event);
      newestCompaction.contextAfter = revised.incomplete ? null : revised.inputTokens;
    }
  }

  private recordCompactions(next: CacheExpiryCarry, event: UsageEvent): void {
    const before = this.carry?.compactionsBefore ?? 0;
    const added = next.compactionsBefore - before;
    if (added < 0) {
      // A revoked compaction leaves no fact, as a restored scan holds none for it.
      this.compactions.splice(0, this.compactions.length, ...reachedCompactions(this.compactions, next));
    }
    if (added <= 0) {
      const open = this.compactions[this.compactions.length - 1];
      if (open && open.ordinal === next.compactionsBefore) {
        open.requestsAfter++;
      }
      return;
    }
    // Several compactions can sit in one gap. The first of them is the one the earlier
    // request's context preceded, and the last is the one this request's context follows.
    // An ordinal a trailing compaction already opened is completed rather than repeated.
    for (let step = 1; step <= added; step++) {
      const fact = this.openCompaction(
        before + step,
        step === 1 && !this.carry?.incomplete ? (this.carry?.inputTokens ?? null) : null,
      );
      if (step !== added) {
        continue;
      }
      fact.contextAfter = next.incomplete ? null : next.inputTokens;
      fact.requestsAfter++;
      fact.firstRequestAfter = requestBucket(event);
    }
    this.newestCompactionKey = event.requestKey;
    this.trimCompactions();
  }

  private openCompaction(ordinal: number, contextBefore: number | null): CompactionFact {
    const held = this.compactions.find((item) => item.ordinal === ordinal);
    if (held) {
      return held;
    }
    const fact = emptyCompactionFact(ordinal, contextBefore);
    this.compactions.push(fact);
    this.compactions.sort((left, right) => left.ordinal - right.ordinal);
    return fact;
  }

  private trimCompactions(): void {
    while (this.compactions.length > RETAINED_COMPACTIONS) {
      this.compactions.shift();
    }
  }

  private judge(previous: CacheExpiryCarry, next: CacheExpiryCarry, event: UsageEvent): void {
    const verdict = classifyCacheExpiry(previous, next, event.firstPassUsage ?? event.usage, this.nativeChild());
    if (verdict.kind === 'unavailable') {
      this.facts.unavailable++;
      return;
    }
    if (verdict.kind === 'excluded') {
      this.facts.excluded++;
      return;
    }
    if (verdict.kind === 'none') {
      return;
    }
    this.facts.counts[verdict.lifetime]++;
    this.facts.longestGapMs =
      this.facts.longestGapMs === null ? verdict.gapMs : Math.max(this.facts.longestGapMs, verdict.gapMs);
    if (!event.compactionUsage)
      this.compactionBaseLongestGapMs = Math.max(this.compactionBaseLongestGapMs ?? 0, verdict.gapMs);
    this.facts.returns.push({
      timestamp: positiveClock(event.timestamp) ? event.timestamp : null,
      lifetime: verdict.lifetime,
      gapMs: verdict.gapMs,
      request: requestBucket(event),
      visibleTurnId: next.visibleTurnId!,
      requestKey: event.requestKey,
      previousInputSide: previous.compaction ? previous.compaction.prefixTokens : previous.inputTokens,
      ...(event.firstPassUsage
        ? { firstPassUsage: { ...event.firstPassUsage }, firstPassContextBand: event.firstPassContextBand }
        : {}),
    });
    this.newestReturnKey = event.requestKey;
    while (this.facts.returns.length > RETAINED_CACHE_EXPIRY_RETURNS) {
      this.facts.returns.shift();
      this.facts.truncated = true;
    }
  }

  // Match recent compaction records to their derived facts by ordinal.
  // Missing clocks remain null and cannot shift another compaction's timestamp.
  // List facts for trailing compactions that no later request reached, without holding them.
  // These facts retain their time and preceding context, with zero later requests.
  // Reached facts that the trailing facts push out of the list are saved apart.
  ledger(recorded: readonly ReducerCompaction[]): CacheExpiryLedger {
    const reached = this.carry?.compactionsBefore ?? 0;
    const held = reachedCompactions(this.compactions, this.carry);
    const trailing = recorded
      .filter((item) => item.ordinal > reached)
      .map((item) =>
        emptyCompactionFact(
          item.ordinal,
          item.ordinal === reached + 1 && !this.carry?.incomplete ? (this.carry?.inputTokens ?? null) : null,
        ),
      );
    const listed = [...held, ...trailing]
      .sort((left, right) => left.ordinal - right.ordinal)
      .slice(-RETAINED_COMPACTIONS);
    const displaced = held.slice(0, Math.max(0, held.length + trailing.length - RETAINED_COMPACTIONS));
    const byOrdinal = new Map(recorded.map((item) => [item.ordinal, item]));
    return {
      ...(this.compactionReturns.length ? { compactionReturns: structuredClone(this.compactionReturns) } : {}),
      compactionBaseLongestGapMs: this.compactionBaseLongestGapMs,
      ...(displaced.length > 0 ? { displacedCompactions: displaced.map((item) => ({ ...item })) } : {}),
      facts: this.facts,
      compactions: listed.map((item) => {
        const held = byOrdinal.get(item.ordinal);
        const { idle: _idle, ...fact } = item;
        return {
          ...fact,
          ...(held?.idle ? { idle: true as const } : {}),
          at: held?.at ?? null,
          trigger: held?.trigger ?? null,
          requestUsage: held?.requestUsage ?? null,
          requestModel: held?.requestModel ?? null,
          requestProvider: held?.requestProvider ?? null,
          requestServiceTier: held?.requestServiceTier ?? null,
          requestContextWindow: held?.requestContextWindow ?? null,
        };
      }),
      carry: this.carry,
      newestReturnKey: this.newestReturnKey,
      newestCompactionKey: this.newestCompactionKey,
    };
  }
}

export interface CacheExpiryCost {
  dollars: number | null;
  status: 'exact' | 'atLeast' | 'unknown';
}

export interface PricedCacheExpiryReturn {
  item: CacheExpiryReturn;
  cost: CacheExpiryCost;
}
const childExpiryPrices = new WeakMap<
  SpendRecordView,
  Map<ProjectSpendPricer, { facts: CacheExpiryFacts; validUntil: number; returns: PricedCacheExpiryReturn[] }>
>();

// Pricing depends on accepted record identity, its facts, and the pricing function's context.
export function pricedNativeCacheReturns(
  source: NativeChildCacheFacts,
  pricer: ProjectSpendPricer,
  quotedAt = Date.now(),
): readonly PricedCacheExpiryReturn[] {
  let prices = childExpiryPrices.get(source.revision);
  if (!prices) childExpiryPrices.set(source.revision, (prices = new Map()));
  let held = prices.get(pricer);
  const validUntil = publicPricingValidUntil(quotedAt);
  if (!held || held.facts !== source.facts || held.validUntil !== validUntil) {
    held = {
      facts: source.facts,
      validUntil,
      returns: source.facts.returns.map((item) => ({
        item,
        cost: cacheExpiryExtraCost({ ...emptyCacheExpiryFacts(), returns: [item] }, pricer, quotedAt),
      })),
    };
    prices.set(pricer, held);
  }
  return held.returns;
}

// The tokens a return paid to resend context a warm cache could have held, at the rates they
// paid, and the same tokens as a cache read. The reusable size is the previous input side less
// what the return still read. The resent part comes from the 1-hour, 30-minute, and 5-minute
// writes in that order, then uncached input. Tokens above the reusable size are new text.
export function cacheExpiryRebuiltUsage(
  previousInputSide: number,
  usage: UsageCounts,
): { paid: UsageCounts; asRead: UsageCounts } {
  let remaining = Math.max(0, previousInputSide - usage.cacheRead);
  const take = (tokens: number) => {
    const taken = Math.min(tokens, remaining);
    remaining -= taken;
    return taken;
  };
  const cacheWrite1h = take(usage.cacheWrite1h);
  const cacheWrite30m = take(usage.cacheWrite30m ?? 0);
  const cacheWrite5m = take(usage.cacheWrite5m);
  const input = take(usage.input);
  const none = { requests: 1, input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheWrite30m: 0, cacheRead: 0, output: 0 };
  return {
    paid: { ...none, input, cacheWrite1h, cacheWrite5m, cacheWrite30m, thinking: 0 },
    asRead: { ...none, cacheRead: cacheWrite1h + cacheWrite30m + cacheWrite5m + input, thinking: 0 },
  };
}

// Price what recorded cache-expiry returns paid beyond a cache read of the same tokens.
// Truncated facts, incomplete requests, reported whole-request costs, missing prices, and a return
// with no known reusable size make the result a lower bound. A return measured from a compaction
// with no recorded prefix has no reusable size. The result is unknown when no return is priced,
// unless the complete return list is empty.
export function cacheExpiryExtraCost(
  facts: CacheExpiryFacts,
  pricer: ProjectSpendPricer,
  quotedAt = Date.now(),
): CacheExpiryCost {
  if (facts.childSources?.length || facts.incompleteSources) {
    const parts = [
      cacheExpiryExtraCost({ ...facts, childSources: undefined, incompleteSources: undefined }, pricer, quotedAt),
      ...(facts.childSources ?? []).map((source): CacheExpiryCost => {
        const returns = pricedNativeCacheReturns(source, pricer, quotedAt);
        const known = returns.filter((item) => item.cost.dollars !== null);
        const partial = source.facts.truncated || returns.some((item) => item.cost.status !== 'exact');
        return {
          dollars: known.length
            ? known.reduce((sum, item) => sum + item.cost.dollars!, 0)
            : returns.length || partial
              ? null
              : 0,
          status: partial ? (known.length ? 'atLeast' : 'unknown') : 'exact',
        };
      }),
    ];
    const scopes = [facts, ...(facts.childSources ?? []).map((source) => source.facts)];
    const eligible = parts.filter((part, at) => scopes[at].returns.length > 0 || part.status !== 'exact');
    if (facts.incompleteSources) eligible.push({ dollars: null, status: 'unknown' });
    const combined = combineCacheExpiryAmounts(
      eligible.map((part) => ({ dollars: part.dollars, partial: part.status !== 'exact' })),
    );
    return {
      dollars: combined.dollars,
      status: combined.partial ? (combined.dollars === null ? 'unknown' : 'atLeast') : 'exact',
    };
  }
  let dollars = 0;
  let priced = 0;
  let partial = facts.truncated;
  for (const item of facts.returns) {
    if (item.request.incomplete || item.request.reportedCost !== null || item.previousInputSide === null) {
      partial = true;
      continue;
    }
    const { paid, asRead } = cacheExpiryRebuiltUsage(item.previousInputSide, item.firstPassUsage ?? item.request.usage);
    const request = {
      ...item.request,
      contextBand: item.firstPassUsage ? (item.firstPassContextBand ?? null) : item.request.contextBand,
    };
    const paidPrice = pricer({ ...request, usage: paid }, undefined, quotedAt);
    const readPrice = pricer({ ...request, usage: asRead }, undefined, quotedAt);
    if (!paidPrice || !readPrice) {
      partial = true;
      continue;
    }
    dollars += Math.max(0, paidPrice.dollars - readPrice.dollars);
    priced++;
  }
  if (priced === 0) {
    return partial || facts.returns.length > 0 ? { dollars: null, status: 'unknown' } : { dollars: 0, status: 'exact' };
  }
  return { dollars, status: partial ? 'atLeast' : 'exact' };
}

function sameBuckets(left: readonly ProjectUsageBucket[], right: readonly ProjectUsageBucket[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export interface SpendIndexBudget {
  maxBytes?: number;
  maxMilliseconds?: number;
  now?: () => number;
  exportRecordBytes?: number;
}

const DEFAULT_SCAN_BYTES = BACKGROUND_SCAN_BYTES;
const DEFAULT_SCAN_MILLISECONDS = BACKGROUND_SCAN_MILLISECONDS;

function spendScope(bucket: { agent: string; linkedSessionId?: string | null }): SpendScope {
  return { agent: bucket.agent, linkedSessionId: bucket.linkedSessionId ?? null };
}

function scopeKey(scope: SpendScope, start?: number): string {
  return JSON.stringify([scope.agent, scope.linkedSessionId, start]);
}

// An old writer saved civil dates without the zone it used. The widest modern zone
// offsets place a date between 14 hours before UTC midnight and noon the next day.
function* unplacedSpendSteps(file: SpendRecordView): Generator<SpendInterval | null> {
  const utcPlus14 = 14 * SPEND_HOUR_MS;
  const latestEnd = DAY_MILLISECONDS + 12 * SPEND_HOUR_MS;
  const scopes = new Map<string, SpendScope>();
  for (const buckets of [file.buckets, file.lifetimeBuckets ?? []]) {
    if (!Array.isArray(buckets)) continue;
    for (const bucket of buckets) {
      if (typeof bucket?.localDate !== 'string' || typeof bucket.agent !== 'string' || bucket.compactionEstimate) {
        yield null;
        continue;
      }
      const midnight = Date.parse(`${bucket.localDate}T00:00:00Z`);
      if (!Number.isFinite(midnight)) {
        yield null;
        continue;
      }
      const scope = spendScope(bucket);
      scopes.set(scopeKey(scope), scope);
      yield { ...scope, start: midnight - utcPlus14, end: midnight + latestEnd };
    }
  }
  // A correction can remove a date from both saved lists. Allow for eligible spend
  // around the original scan time for each ordinary scope that survives.
  if (Number.isFinite(file.indexedAt)) {
    const start = spendHourStart(file.indexedAt - DAY_MILLISECONDS);
    const civilMidnight = Math.floor((file.indexedAt + utcPlus14) / DAY_MILLISECONDS) * DAY_MILLISECONDS;
    for (const scope of scopes.values()) yield { ...scope, start, end: civilMidnight + latestEnd };
  }
  // Reducers can debit these requests even after a timezone change erased their saved dates.
  const state = reducerState(file) as
    | (Pick<ClaudeUsageReducerState, 'requestEvents'> &
        Partial<Pick<CodexUsageReducerState, 'recentRequestEvents' | 'pendingClaudeResults'>>)
    | null;
  for (const events of [
    Object.values(state?.requestEvents ?? {}),
    Array.isArray(state?.recentRequestEvents) ? state.recentRequestEvents : [],
    Object.values(state?.pendingClaudeResults ?? {}),
  ]) {
    for (const event of events) {
      const at = event?.timestamp;
      if (
        typeof event?.agent !== 'string' ||
        event.compactionEstimate ||
        !Number.isSafeInteger(at) ||
        !Number.isFinite(new Date(at + 1).getTime())
      )
        continue;
      yield { ...spendScope(event), start: at, end: at + 1 };
    }
  }
}

function mergeSpendIntervals(intervals: SpendInterval[]): SpendInterval[] {
  const merged: SpendInterval[] = [];
  const byScope = new Map<string, SpendInterval>();
  intervals.sort((left, right) => left.start - right.start);
  for (const interval of intervals) {
    const key = scopeKey(interval);
    const previous = byScope.get(key);
    if (previous && interval.start <= previous.end) previous.end = Math.max(previous.end, interval.end);
    else {
      const next = { ...interval };
      merged.push(next);
      byScope.set(key, next);
    }
  }
  return merged;
}

function unplacedSpendIntervals(file: SpendRecordView): SpendInterval[] {
  return mergeSpendIntervals([...unplacedSpendSteps(file)].filter((interval) => interval !== null));
}

function spendIntervalOverlapsWindow(interval: SpendInterval, now: number, startMs: number): boolean {
  // The panel reuses its figure within the UTC hour. Debit checks still use the exact interval.
  return spendHourStart(interval.start) <= now && interval.end > startMs;
}

function addHistoricalSpend(
  historical: Map<string, SpendInterval>,
  scope: SpendScope,
  hour: number,
  last: number,
): void {
  const key = scopeKey(scope, Math.floor(hour / DAY_MILLISECONDS));
  const interval = historical.get(key);
  if (interval) {
    interval.start = Math.min(interval.start, hour);
    interval.end = Math.max(interval.end, last + 1);
  } else historical.set(key, { ...scope, start: hour, end: last + 1 });
}

function hasNegativeUsage(usage: TurnUsage): boolean {
  const negative = (counts: UsageCounts) =>
    Object.values(counts).some((value) => typeof value === 'number' && value < 0);
  return negative(usage) || Object.values(usage.byContextBand ?? {}).some(negative);
}

function spendSliceContextBand(event: UsageEvent) {
  return event.usage.byContextBand
    ? (event.contextBand ?? null)
    : (event.contextBand ?? contextBandForRequest(event.model, event.provider, requestInputTokens(event.usage)));
}

function applySpendSlice(bucket: ProjectUsageBucket, event: UsageEvent): void {
  addPricedUsage(bucket.usage, event.usage);
  bucket.unclassifiedCacheWrite = (bucket.unclassifiedCacheWrite ?? 0) + (event.unclassifiedCacheWrite ?? 0);
  if (!bucket.unclassifiedCacheWrite) delete bucket.unclassifiedCacheWrite;
  bucket.requests += event.usage.requests ?? 1;
  if (event.reportedCost !== null) bucket.reportedCost = (bucket.reportedCost ?? 0) + event.reportedCost;
}

function rollingSpendAccumulator(
  previous: SpendFileIndex | undefined,
  now: number,
  addSlice: (
    target: Map<string, ProjectUsageBucket>,
    event: UsageEvent,
    hour: number,
  ) => ProjectUsageBucket | undefined,
) {
  const cutoffHour = spendHourStart(now - DAY_MILLISECONDS);
  const scopes = new Map<string, Map<string, ProjectUsageBucket>>();
  const timingByBucket = new Map<ProjectUsageBucket, { last: number; counts?: Map<number, number> }>();
  const uncertain = [...(previous?.rolling?.uncertain ?? [])];
  if (previous && !previous.rolling) {
    for (const interval of unplacedSpendSteps(previous)) if (interval) uncertain.push(interval);
  }
  const historical = new Map<string, SpendInterval>();
  const corrections = new Map<string, SpendInterval>();
  const scopeBuckets = (key: string) => {
    let buckets = scopes.get(key);
    if (!buckets) {
      buckets = new Map();
      scopes.set(key, buckets);
    }
    return buckets;
  };
  for (const row of previous?.rolling?.rows ?? []) {
    const hour = spendHourStart(row.last);
    const scope = spendScope(row.bucket);
    if (hour < cutoffHour) addHistoricalSpend(historical, scope, hour, row.last);
    else {
      const bucket = { ...row.bucket, usage: structuredClone(row.bucket.usage) };
      scopeBuckets(scopeKey(scope, hour)).set(projectUsageKey(bucket, String(hour)), bucket);
      timingByBucket.set(bucket, {
        last: row.last,
        // Older rows retain only an upper bound.
        counts: row.timestamps ? new Map(row.timestamps) : undefined,
      });
    }
  }
  const remove = (buckets: Map<string, ProjectUsageBucket>, event: UsageEvent, hour: number) => {
    const at = event.timestamp;
    const debits = [];
    // Every price band must have retained evidence of the charge before any row changes.
    for (const slice of usageBandEvents(event)) {
      const contextBand = spendSliceContextBand(slice);
      const key = projectUsageKey({ ...slice, contextBand }, String(hour));
      const bucket = buckets.get(key);
      if (!bucket) return false;
      const timing = timingByBucket.get(bucket);
      const count = timing?.counts?.get(at);
      if (!timing?.counts || !count) return false;
      const balance = { ...bucket, usage: structuredClone(bucket.usage) };
      applySpendSlice(balance, slice);
      if (balance.reportedCost !== null && Math.abs(balance.reportedCost) <= HOURLY_DOLLAR_TOLERANCE) {
        balance.reportedCost = 0;
      }
      if (
        balance.requests < 0 ||
        (balance.reportedCost ?? 0) < 0 ||
        (balance.unclassifiedCacheWrite ?? 0) < 0 ||
        hasNegativeUsage(balance.usage) ||
        (count === 1 && timing.counts.size === 1 && !bucketIsEmpty(balance))
      )
        return false;
      debits.push({ key, bucket, balance, timing, counts: timing.counts, count });
    }
    for (const { key, bucket, balance, timing, counts, count } of debits) {
      if (count > 1) counts.set(at, count - 1);
      else counts.delete(at);
      timingByBucket.delete(bucket);
      if (!counts.size) {
        buckets.delete(key);
        continue;
      }
      if (count === 1 && at === timing.last) {
        timing.last = hour;
        for (const stamp of counts.keys()) timing.last = Math.max(timing.last, stamp);
      }
      buckets.set(key, balance);
      timingByBucket.set(balance, timing);
    }
    return true;
  };
  return {
    add(event: UsageEvent) {
      const at = event.timestamp;
      if (
        !Number.isSafeInteger(at) ||
        !Number.isFinite(new Date(at).getTime()) ||
        (at === 0 && event.agent.toLowerCase() === 'claude')
      )
        return;
      const hour = spendHourStart(at);
      const scope = spendScope(event);
      const key = scopeKey(scope, hour);
      const removing =
        (event.reportedCost ?? 0) < 0 || (event.unclassifiedCacheWrite ?? 0) < 0 || hasNegativeUsage(event.usage);
      if (removing) {
        const buckets = scopes.get(key);
        // A retained timestamp can belong to another charge when the saved coverage has a gap.
        if (
          buckets &&
          !corrections.has(key) &&
          !uncertain.some(
            (interval) =>
              interval.start <= at &&
              at < interval.end &&
              interval.agent === scope.agent &&
              interval.linkedSessionId === scope.linkedSessionId,
          ) &&
          remove(buckets, event, hour)
        ) {
          if (!buckets.size) scopes.delete(key);
          return;
        }
        if (buckets) {
          for (const bucket of buckets.values()) timingByBucket.delete(bucket);
          scopes.delete(key);
        }
        if (!corrections.has(key)) corrections.set(key, { ...scope, start: hour, end: hour + SPEND_HOUR_MS });
        return;
      }
      if (hour < cutoffHour) {
        addHistoricalSpend(historical, scope, hour, at);
        return;
      }
      const buckets = scopeBuckets(key);
      for (const slice of usageBandEvents(event)) {
        const bucket = addSlice(buckets, slice, hour);
        if (!bucket) continue;
        let timing = timingByBucket.get(bucket);
        if (!timing) {
          timing = { last: at, counts: new Map() };
          timingByBucket.set(bucket, timing);
        }
        timing.last = Math.max(timing.last, at);
        timing.counts?.set(at, (timing.counts.get(at) ?? 0) + 1);
      }
    },
    snapshot: (): RollingSpend =>
      rollingSpend(
        [...timingByBucket].map(([bucket, { last, counts }]) => ({
          last,
          bucket,
          ...(counts ? { timestamps: [...counts] } : {}),
        })),
        mergeSpendIntervals([...uncertain, ...historical.values(), ...corrections.values()]),
      ),
  };
}

interface IncrementalRead {
  offset: number;
  trailing: Buffer;
  scanOffset: number;
  complete: boolean;
  buckets: ProjectUsageBucket[];
  lifetimeBuckets: ProjectUsageBucket[];
  rolling: RollingSpend;
  turnCount: number | null;
  compactionCount: number | null;
  firstTurnAt: number | null;
  lastTurnAt: number | null;
  cacheExpiry: CacheExpiryLedger | null;
  // The repeated-record detector after this slice, for a Claude source.
  claudeRepeated: ClaudeRepeatedState | null;
  // True when a repeated-record lookup could not read the bytes before the restored offset.
  repeatedRevisionLost: boolean;
}

// Adds the usage events of one rollout to its dated and lifetime buckets, and orders its requests for the cache expiry
// ledger. The incremental file scan and the backfill of a compressed rollout both feed it.
function spendAccumulator(
  reducer: UsageLineReducer,
  buckets: readonly ProjectUsageBucket[],
  lifetimeBuckets: readonly ProjectUsageBucket[],
  cacheExpiry: CacheExpiryLedger | null | undefined,
  now: number,
  previous?: SpendFileIndex,
) {
  const byKey = new Map(
    buckets.map((bucket) => [
      projectUsageKey(bucket, bucket.localDate),
      { ...bucket, usage: bucket.usage.byContextBand ? structuredClone(bucket.usage) : { ...bucket.usage } },
    ]),
  );
  const lifetimeByKey = new Map(
    lifetimeBuckets.map((bucket) => [
      projectUsageKey(bucket, bucket.localDate),
      { ...bucket, usage: bucket.usage.byContextBand ? structuredClone(bucket.usage) : { ...bucket.usage } },
    ]),
  );
  const addSliceTo = (target: Map<string, ProjectUsageBucket>, event: UsageEvent, hour?: number) => {
    const date = hour === undefined ? localDate(event.timestamp) : new Date(hour).toISOString().slice(0, 10);
    const contextBand = spendSliceContextBand(event);
    const keyed = { ...event, contextBand };
    const key = projectUsageKey(keyed, hour === undefined ? date : String(hour));
    let bucket = target.get(key);
    if (!bucket && Object.values(event.usage).some((value) => typeof value === 'number' && value < 0)) {
      return undefined;
    }
    if (!bucket) {
      bucket = {
        localDate: date,
        agent: event.agent,
        provider: event.provider,
        model: event.model,
        contextWindow: event.contextWindow,
        contextBand,
        billingClass: event.billingClass,
        inferenceClass: event.inferenceClass,
        serviceTier: event.serviceTier,
        reportedCostBasis: event.reportedCostBasis ?? null,
        linkedSessionId: event.linkedSessionId ?? null,
        linkedInvocationId: event.linkedInvocationId ?? null,
        incomplete: event.incomplete === true,
        ...(event.requestCountExact === false ? { requestCountExact: false as const } : {}),
        ...(event.compactionEstimate ? { compactionEstimate: true as const } : {}),
        ...(event.compactionUsage ? { compactionUsage: true as const } : {}),
        ...(event.usageOrigin ? { usageOrigin: event.usageOrigin } : {}),
        reportedCost: event.reportedCost === null ? null : 0,
        usage: emptyUsage(),
        requests: 0,
      };
      target.set(key, bucket);
    }
    applySpendSlice(bucket, event);
    if (hour === undefined) {
      addUsageWaits(bucket, event.waits);
      addUsageTools(bucket, event);
    }
    if (bucketIsEmpty(bucket) && (hour === undefined || bucket.reportedCost === null)) {
      target.delete(key);
      return undefined;
    }
    return bucket;
  };
  const addTo = (target: Map<string, ProjectUsageBucket>, event: UsageEvent) => {
    for (const slice of usageBandEvents(event)) addSliceTo(target, slice);
  };
  const rolling = rollingSpendAccumulator(previous, now, addSliceTo);
  // Track request order before bucket aggregation removes adjacency.
  const ordered = reducer.recentCompactions
    ? new CacheExpiryScan(cacheExpiry ?? undefined, () => reducer.nativeChildRequests?.() === true)
    : null;
  // Lifetime buckets include estimated compactions. Dated buckets contain recorded requests.
  const add = (event: UsageEvent) => {
    ordered?.push(event);
    if (!event.compactionEstimate) {
      rolling.add(event);
      addTo(byKey, event);
    }
    addTo(lifetimeByKey, event);
  };
  // A compaction that emits no usage event reaches the ordered pass after its line's events,
  // and so does a revocation, which lowers the reducer's compaction count.
  const signal = () => {
    for (const item of reducer.takeCompactionSignals?.() ?? []) {
      ordered?.signal(item);
    }
    const count = reducer.compactionCount?.();
    if (typeof count === 'number') {
      ordered?.compactionCount(count);
    }
  };

  const sorted = (target: Map<string, ProjectUsageBucket>) =>
    [...target.values()].sort((left, right) =>
      projectUsageKey(left, left.localDate).localeCompare(projectUsageKey(right, right.localDate)),
    );
  return {
    add,
    signal,
    retract(correction: CompactionRetraction) {
      ordered?.retractCompactions(correction);
    },
    buckets: () => sorted(byKey),
    lifetimeBuckets: () => sorted(lifetimeByKey),
    rolling: rolling.snapshot,
    ledger: () => (ordered ? ordered.ledger(reducer.recentCompactions!()) : null),
  };
}

function readIncremental(
  file: string,
  offset: number,
  scanOffset: number,
  pending: Buffer,
  size: number,
  reducer: UsageLineReducer,
  buckets: ProjectUsageBucket[],
  lifetimeBuckets: ProjectUsageBucket[],
  cacheExpiry: CacheExpiryLedger | null | undefined,
  budget: SpendIndexBudget,
  now: number,
  previous: SpendFileIndex | undefined,
  // The saved repeated-record detector for a Claude source, or null for a source without one.
  restoredRepeated: ClaudeRepeatedState | null = null,
): IncrementalRead {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, budget.maxBytes ?? 64 * 1024));
    const maxBytes = budget.maxBytes ?? DEFAULT_SCAN_BYTES;
    const clock = budget.now ?? Date.now;
    const deadline = clock() + (budget.maxMilliseconds ?? DEFAULT_SCAN_MILLISECONDS);
    // A lookup reads through this descriptor, so it reads the revision this slice reads. Lookups of
    // earlier slices carry over while the file keeps its identity.
    const opened = restoredRepeated === null ? null : fs.fstatSync(fd);
    const repeated =
      restoredRepeated === null || opened === null
        ? null
        : new ClaudeRepeatedDetector(
            restoredRepeated,
            (buffer, at, length) => meterRead(file, fs.readSync(fd, buffer, 0, length, at), at),
            claudeRepeatedLookups(file, claudeFileRevision(opened), restoredRepeated.through),
            () => clock() >= deadline,
          );
    let repeatedRevisionLost = false;
    // A lookup that runs out of budget stops the slice before its line. The end of a long held line
    // stops the slice after that line.
    let stoppedBetweenLines = false;
    let classified = false;
    const spend = spendAccumulator(reducer, buckets, lifetimeBuckets, cacheExpiry, now, previous);
    const { add, signal } = spend;
    let position = scanOffset;
    // The bytes of an unfinished line, kept as separate pieces so that each byte is copied once
    // when the line ends or the slice stops. None of these bytes is a newline.
    let heldParts: Buffer[] = pending.length ? [pending] : [];
    let heldLength = pending.length;
    // A slice that resumes a long held line stops where that line ends, so the record holds no long
    // tail and its file leaves the front of the index queue.
    const stopAfterHeldLine = pending.length > PROJECT_SPEND_HELD_LINE_BYTES;
    let completedOffset = offset;
    let readBytes = 0;
    // A slice reads its first chunk even past the deadline, so every slice makes progress.
    while (position < size && readBytes < maxBytes && (readBytes === 0 || clock() < deadline)) {
      const allowed = Math.min(chunk.length, size - position, maxBytes - readBytes);
      const read = meterRead(file, fs.readSync(fd, chunk, 0, allowed, position), position);
      if (read <= 0) {
        break;
      }
      position += read;
      readBytes += read;
      if (budget.exportRecordBytes !== undefined) {
        let recordBytes = heldLength;
        for (let at = 0; at < read; at++) {
          if (chunk[at] === 10) recordBytes = 0;
          else if (++recordBytes > budget.exportRecordBytes) {
            throw new ExportLimitError('record', budget.exportRecordBytes);
          }
        }
      }
      // A lost revision leaves the held bytes as they were before this chunk.
      const partsBefore = heldParts;
      const lengthBefore = heldLength;
      let lineStart = 0;
      for (let cursor = 0; cursor < read; cursor++) {
        if (chunk[cursor] !== 0x0a) {
          continue;
        }
        // The line's text is decoded before the next read reuses the chunk.
        let line = heldLength
          ? Buffer.concat([...heldParts, chunk.subarray(0, cursor)], heldLength + cursor)
          : chunk.subarray(lineStart, cursor);
        if (line.length && line[line.length - 1] === 0x0d) {
          line = line.subarray(0, line.length - 1);
        }
        if (completedOffset > 0) {
          let firstContent = 0;
          while (line[firstContent] === 0) {
            firstContent++;
          }
          line = line.subarray(firstContent);
        }
        const text = line.toString('utf8');
        const end = position - (read - cursor - 1);
        // The first line of a slice always gets a lookup budget, even past the deadline, so every
        // slice makes progress. A later line stops the slice when its lookup finds either budget spent.
        const allowance = classified ? maxBytes - readBytes : Math.max(1, maxBytes - readBytes);
        const repeat = repeated ? repeated.repeatedAt(text, completedOffset, end, allowance, !classified) : false;
        if (repeat === null) {
          repeatedRevisionLost = true;
          break;
        }
        // Lookups share the slice's byte and time budgets.
        readBytes += repeated?.takeConfirmingBytes() ?? 0;
        if (repeat === 'pending') {
          stoppedBetweenLines = true;
          break;
        }
        classified = true;
        if (!repeat) {
          const events = reducer.pushLine(text, end);
          for (const correction of reducer.takeCompactionRetractions?.() ?? []) spend.retract(correction);
          for (const event of events) {
            add(event);
          }
          signal();
        }
        heldParts = [];
        heldLength = 0;
        lineStart = cursor + 1;
        completedOffset = position - (read - lineStart);
        if (stopAfterHeldLine) {
          stoppedBetweenLines = true;
          break;
        }
      }
      if (repeatedRevisionLost) {
        heldParts = partsBefore;
        heldLength = lengthBefore;
        break;
      }
      if (stoppedBetweenLines) {
        // The next slice reads again from the first unclassified line.
        position = completedOffset;
        heldParts = [];
        heldLength = 0;
        break;
      }
      if (lineStart < read) {
        heldParts.push(Buffer.from(chunk.subarray(lineStart, read)));
        heldLength += read - lineStart;
      }
    }
    let held = heldParts.length === 1 ? heldParts[0] : Buffer.concat(heldParts, heldLength);
    const complete = !repeatedRevisionLost && position >= size;
    if (complete && budget.exportRecordBytes !== undefined && held.length) {
      const text = held.toString('utf8');
      const repeat = repeated ? repeated.repeatedAt(text, completedOffset, position, maxBytes, true) : false;
      if (repeat === null || repeat === 'pending') throw new Error('The session changed during export.');
      if (!repeat) {
        for (const event of reducer.pushLine(text, position)) add(event);
        signal();
      }
      completedOffset = position;
      held = Buffer.alloc(0);
    }
    if (complete && completedOffset > 0 && held.length > 0 && held.every((byte) => byte === 0)) {
      completedOffset = position;
      held = Buffer.alloc(0);
    }
    const repeatedState = repeated ? repeated.snapshot() : null;
    // Windowed readers in this process extend the published map instead of reading the file again.
    if (repeatedState && opened && !repeatedRevisionLost) {
      publishClaudeRepeatedMap(file, fd, repeatedState);
    }
    return {
      offset: completedOffset,
      trailing: held,
      scanOffset: position,
      complete,
      buckets: spend.buckets(),
      lifetimeBuckets: spend.lifetimeBuckets(),
      rolling: spend.rolling(),
      turnCount: reducer.turnCount?.() ?? null,
      compactionCount: reducer.compactionCount?.() ?? null,
      firstTurnAt: reducer.firstTurnAt?.() ?? null,
      lastTurnAt: reducer.lastTurnAt?.() ?? null,
      cacheExpiry: spend.ledger(),
      claudeRepeated: repeatedState,
      repeatedRevisionLost,
    };
  } finally {
    fs.closeSync(fd);
  }
}

// Index one file revision within the byte and time budgets.
// The saved reducer state covers complete lines before offset. Resume unfinished lines after their remaining bytes arrive.
export function indexSpendFile<State>(
  previous: SpendFileIndex | undefined,
  file: string,
  workspace: string,
  makeReducer: UsageReducerFactory<State>,
  nowOrBudget: number | SpendIndexBudget = Date.now(),
  budget: SpendIndexBudget = {},
): IndexSpendFileResult {
  const now = typeof nowOrBudget === 'number' ? nowOrBudget : Date.now();
  const scanBudget = typeof nowOrBudget === 'number' ? budget : nowOrBudget;
  const normalizedFile = canonicalPath(file);
  const normalizedWorkspace = normalizeWorkspace(workspace);
  const emptyReducer = makeReducer(undefined);
  const parserKind = emptyReducer.parserKind;
  let stat: ReturnType<typeof revisionOf>;
  try {
    const physical = fs.statSync(file, { bigint: true });
    stat = revisionOf(physical);
    if (!physical.isFile()) {
      throw new Error('not a file');
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      if (previous)
        return {
          record: previous,
          totalsChanged: false,
          stateChanged: false,
          changed: false,
          rebuilt: false,
          found: false,
          complete: true,
        };
      throw error;
    }
    invalidateSpendFileNormalization(file);
    const record =
      previous && previous.file === normalizedFile
        ? // A source that returns is read again from its start, so the record lets its held bytes go.
          { ...releaseSpendHeldLine(previous), missingAt: previous.missingAt ?? now }
        : {
            file: normalizedFile,
            workspace: normalizedWorkspace,
            size: 0,
            mtimeMs: 0,
            offset: 0,
            trailing: '',
            buckets: [],
            indexedAt: now,
            missingAt: now,
            ...(parserKind === undefined ? {} : { parserKind }),
          };
    const stateChanged = !previous || previous.missingAt === undefined;
    return {
      record,
      totalsChanged: false,
      stateChanged,
      changed: stateChanged,
      rebuilt: false,
      found: false,
      complete: true,
    };
  }
  const reusable =
    previous &&
    previous.file === normalizedFile &&
    previous.workspace === normalizedWorkspace &&
    (parserKind === undefined || previous.parserKind === parserKind) &&
    (previous.sourceIdentity === undefined || previous.sourceIdentity === `${stat.dev}:${stat.ino}`);
  const lifetimeReady = reusable && spendRecordHasLifetimeFacts(previous);
  const policyChanged =
    parserKind === 'claude' && previous?.cacheExpiryChildPolicy !== (emptyReducer.nativeChildRequests?.() === true);
  const unchanged =
    lifetimeReady &&
    previous.sourceIdentity === `${stat.dev}:${stat.ino}` &&
    previous.complete !== false &&
    previous.missingAt === undefined &&
    (parserKind !== 'claude' || previous.cacheExpiryChildPolicy === (emptyReducer.nativeChildRequests?.() === true)) &&
    previous.size === stat.size &&
    previous.mtimeMs === stat.mtimeMs;
  if (unchanged) {
    return {
      record: previous,
      totalsChanged: false,
      stateChanged: false,
      changed: false,
      rebuilt: false,
      found: true,
      complete: true,
    };
  }
  const resuming =
    reusable &&
    previous.complete === false &&
    previous.missingAt === undefined &&
    stat.size >= previous.size &&
    (stat.size > previous.size || stat.mtimeMs === previous.mtimeMs);
  const rebuilt =
    !reusable ||
    !lifetimeReady ||
    policyChanged ||
    previous.missingAt !== undefined ||
    stat.size < previous.size ||
    (!resuming && stat.size === previous.size);
  // A Claude source resumes only with the repeated-record detector that classified the bytes before its offset.
  const repeatedStateLost =
    parserKind === 'claude' &&
    !!previous &&
    (!previous.claudeRepeated || previous.claudeRepeated.through > previous.offset);
  const base = rebuilt || repeatedStateLost ? undefined : previous;
  const reducer = base ? makeReducer(base.parserState as State | undefined) : emptyReducer;
  const resume = base?.complete === false;
  const scanned = readIncremental(
    file,
    base?.offset ?? 0,
    resume ? (base?.scanOffset ?? base?.offset ?? 0) : (base?.offset ?? 0),
    resume && base?.pendingBytes ? Buffer.from(base.pendingBytes, 'base64') : Buffer.alloc(0),
    stat.size,
    reducer,
    base?.buckets ?? [],
    base?.lifetimeBuckets ?? [],
    base?.cacheExpiry,
    scanBudget,
    now,
    base,
    parserKind === 'claude' ? (base?.claudeRepeated ?? emptyClaudeRepeatedState()) : null,
  );
  if (scanned.repeatedRevisionLost) {
    forgetClaudeRepeatedLookups(file);
  }
  if (scanned.repeatedRevisionLost && previous) {
    // The bytes behind the saved offset changed or went away. The next slice rebuilds the file.
    const kept = releaseSpendHeldLine({ ...previous, complete: false });
    delete kept.claudeRepeated;
    return {
      record: kept,
      totalsChanged: false,
      stateChanged: true,
      changed: true,
      rebuilt: false,
      found: true,
      complete: false,
      invalidated: true,
    };
  }
  const buckets = scanned.buckets;
  const record: SpendFileIndex = {
    sourceIdentity: `${stat.dev}:${stat.ino}`,
    file: normalizedFile,
    workspace: normalizedWorkspace,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    offset: scanned.offset,
    // An unfinished scan keeps its held bytes once, in pendingBytes. Every reader of trailing
    // treats an incomplete record as unfinished first.
    trailing: scanned.complete ? scanned.trailing.toString('utf8') : '',
    ...(scanned.complete ? { trailingBytes: scanned.trailing.toString('base64') } : {}),
    buckets,
    lifetimeBuckets: scanned.lifetimeBuckets,
    rolling: scanned.rolling,
    turnCount: scanned.turnCount,
    compactionCount: scanned.compactionCount,
    firstTurnAt: scanned.firstTurnAt,
    lastTurnAt: scanned.lastTurnAt,
    newestTurnStartedAt: reducer.newestTurnStartedAt?.() ?? null,
    outcome: reducer.newestTurnOutcome?.() ?? null,
    cacheExpiry: scanned.cacheExpiry,
    cacheExpiryChildPolicy: reducer.nativeChildRequests?.() === true,
    parserGeneration: spendParserGeneration(parserKind),
    ...(parserKind === undefined ? {} : { parserKind }),
    indexedAt: now,
    parserState: reducer.snapshot(),
    ...(scanned.claudeRepeated ? { claudeRepeated: scanned.claudeRepeated } : {}),
    complete: scanned.complete,
    ...(scanned.complete ? {} : { scanOffset: scanned.scanOffset, pendingBytes: scanned.trailing.toString('base64') }),
  };
  const totalsChanged =
    !reusable ||
    !sameBuckets(previous.buckets, buckets) ||
    !sameBuckets(previous.lifetimeBuckets ?? [], scanned.lifetimeBuckets) ||
    JSON.stringify(previous.rolling) !== JSON.stringify(scanned.rolling) ||
    previous.turnCount !== scanned.turnCount ||
    previous.compactionCount !== scanned.compactionCount ||
    previous.firstTurnAt !== scanned.firstTurnAt ||
    previous.lastTurnAt !== scanned.lastTurnAt ||
    previous.newestTurnStartedAt !== record.newestTurnStartedAt ||
    JSON.stringify(previous.outcome ?? null) !== JSON.stringify(record.outcome) ||
    JSON.stringify(previous.cacheExpiry ?? null) !== JSON.stringify(record.cacheExpiry);
  const stateChanged =
    totalsChanged ||
    previous.size !== record.size ||
    previous.mtimeMs !== record.mtimeMs ||
    previous.offset !== record.offset ||
    previous.trailingBytes !== record.trailingBytes ||
    previous.complete !== record.complete ||
    previous.scanOffset !== record.scanOffset ||
    previous.pendingBytes !== record.pendingBytes ||
    previous.parserGeneration !== record.parserGeneration ||
    previous.parserKind !== record.parserKind;
  return {
    record,
    totalsChanged,
    stateChanged,
    changed: stateChanged,
    rebuilt: rebuilt || repeatedStateLost,
    found: true,
    complete: scanned.complete,
  };
}

// Index a rollout whose complete records arrive in order, with no file to read them from. The record covers `size`
// decoded bytes at the physical revision the caller names. Nothing resumes it, so it holds no unfinished bytes.
export function createSpendLineScan<State>(
  file: string,
  workspace: string,
  reducer: UsageLineReducer<State>,
  now: () => number = Date.now,
) {
  const spend = spendAccumulator(reducer, [], [], null, now());
  return {
    pushLine(text: string, end: number): void {
      const events = reducer.pushLine(text, end);
      for (const correction of reducer.takeCompactionRetractions?.() ?? []) spend.retract(correction);
      for (const event of events) spend.add(event);
      spend.signal();
    },
    finish(revision: { size: number; mtimeMs: number; sourceIdentity: string }): SpendFileIndex {
      const parserKind = reducer.parserKind;
      return {
        sourceIdentity: revision.sourceIdentity,
        file: canonicalPath(file),
        workspace: normalizeWorkspace(workspace),
        size: revision.size,
        mtimeMs: revision.mtimeMs,
        offset: revision.size,
        trailing: '',
        buckets: spend.buckets(),
        lifetimeBuckets: spend.lifetimeBuckets(),
        rolling: spend.rolling(),
        turnCount: reducer.turnCount?.() ?? null,
        compactionCount: reducer.compactionCount?.() ?? null,
        firstTurnAt: reducer.firstTurnAt?.() ?? null,
        lastTurnAt: reducer.lastTurnAt?.() ?? null,
        newestTurnStartedAt: reducer.newestTurnStartedAt?.() ?? null,
        outcome: reducer.newestTurnOutcome?.() ?? null,
        cacheExpiry: spend.ledger(),
        cacheExpiryChildPolicy: reducer.nativeChildRequests?.() === true,
        parserGeneration: spendParserGeneration(parserKind),
        ...(parserKind === undefined ? {} : { parserKind }),
        indexedAt: now(),
        parserState: reducer.snapshot(),
        complete: true,
      };
    },
  };
}

export interface PruneSpendFilesResult {
  files: SpendFileIndex[];
  pruned: boolean;
}

// Discovery reads no compressed rollout, so a saved record of one counts a session that the list does not show.
function unreadSpendFile(file: string): boolean {
  return file.toLowerCase().endsWith('.jsonl.zst');
}

// The transcript that holds a Claude subagent transcript in its session folder.
export function subagentOwner(file: string): string | undefined {
  const folder = /^(.*?)[\\/]subagents[\\/]/.exec(file)?.[1];
  return folder === undefined ? undefined : `${folder}.jsonl`;
}

// `excluded` names the records that Project cost leaves out. Such a record leaves with its last daily figure.
export function pruneSpendFilesWithResult(
  files: readonly SpendFileIndex[],
  now = Date.now(),
  excluded?: (file: string) => boolean,
): PruneSpendFilesResult {
  const cutoff = projectSpendWindows(now)[2].startDate;
  const cutoffHour = spendHourStart(now - DAY_MILLISECONDS);
  let pruned = false;
  const retained = files
    .filter((record) => {
      const unread = unreadSpendFile(record.file);
      if (unread) {
        pruned = true;
      }
      return !unread;
    })
    .map((record) => {
      const buckets = record.buckets.filter((bucket) => bucket.localDate >= cutoff);
      const datesPruned = buckets.length !== record.buckets.length;
      let rolling = record.rolling;
      if (rolling?.rows?.some((row) => row.last < cutoffHour)) {
        const historical = new Map<string, SpendInterval>();
        const rows = rolling.rows.filter(({ last, bucket }) => {
          if (last >= cutoffHour) return true;
          addHistoricalSpend(historical, spendScope(bucket), spendHourStart(last), last);
          return false;
        });
        rolling = rollingSpend(rows, mergeSpendIntervals([...rolling.uncertain, ...historical.values()]));
      } else if (!rolling && datesPruned) {
        rolling = rollingSpend([], unplacedSpendIntervals(record));
      }
      if (!datesPruned && rolling === record.rolling) return record;
      pruned = true;
      return { ...record, buckets, rolling };
    });
  // An unfinished record holds only the buckets it has read again, and the display list can hold its complete copy.
  // It stays until every date that the copy can hold has left the calendar windows.
  const counts = (record: SpendFileIndex) =>
    record.buckets.length > 0 ||
    (!record.missingAt && !excluded?.(record.file)) ||
    (record.complete === false && localDate(record.missingAt ?? record.mtimeMs) >= cutoff);
  // A saved supplement counts only beside the records of all its sources. A later derivation reads the records of the
  // deleted subagents of a transcript with recorded totals.
  const named = new Set<string>();
  const holders = new Set<string | undefined>();
  for (const record of retained) {
    if (!counts(record)) continue;
    for (const { file } of record.costStateSupplement?.dependencies ?? []) named.add(file);
    // The snapshots of a transcript that waits for a scan are not known yet.
    const unread =
      record.parserKind === 'claude' &&
      (record.complete === false || !spendParserCurrent(record.parserKind, record.parserGeneration));
    if (unread || (record.parserState as ClaudeUsageReducerState | undefined)?.costState?.snapshots.length)
      holders.add(record.file);
  }
  const kept = retained.filter(
    (record) => counts(record) || named.has(record.file) || holders.has(subagentOwner(record.file)),
  );
  if (kept.length !== retained.length) pruned = true;
  return { files: kept, pruned };
}

export function pruneSpendFiles(files: readonly SpendFileIndex[], now = Date.now()): SpendFileIndex[] {
  return pruneSpendFilesWithResult(files, now).files;
}

// Use the single folder as the project spend workspace path.
// A multi-root window uses the first folder's filesystem root and a digest of all normalized, sorted folder paths.
export function projectSpendWorkspace(folders: readonly string[], multiRootPrefix: string): string {
  if (folders.length <= 1) {
    return folders[0] ?? '';
  }
  const normalized = folders.map((folder) => normalizeFsPath(path.resolve(folder))).sort();
  return path.join(
    path.parse(folders[0]).root,
    `${multiRootPrefix}${crypto.createHash('sha256').update(normalized.join('\n')).digest('hex')}`,
  );
}

function usableSpendRecord(record: unknown): record is SpendFileIndex {
  const candidate = record as SpendFileIndex | null;
  return !!candidate && typeof candidate.file === 'string' && Array.isArray(candidate.buckets);
}

// Advance completed scans past trailing NUL padding.
// Padding contains no JSONL record and must follow at least one complete line.
function consumeSpendPadding(record: SpendFileIndex): SpendFileIndex {
  if (record.complete === false || record.offset === 0 || record.size <= record.offset) {
    return record;
  }
  const trailing =
    record.trailingBytes === undefined
      ? Buffer.from(record.trailing, 'utf8')
      : Buffer.from(record.trailingBytes, 'base64');
  if (
    trailing.length !== record.size - record.offset ||
    !trailing.every((byte) => byte === 0) ||
    record.trailing.length !== trailing.length ||
    /[^\0]/u.test(record.trailing)
  ) {
    return record;
  }
  return { ...record, offset: record.size, trailing: '', trailingBytes: '' };
}

// `readTextWithSize` passes the size of the ledger file to `read`, before the parse.
export function loadSpendLedger(
  storageDirectory: string,
  workspace: string,
  read?: (bytes: number) => void,
): SpendLedger {
  try {
    const text = readTextWithSize(spendLedgerFile(storageDirectory, workspace), read);
    const parsed: unknown = JSON.parse(text);
    restoreSavedSpend(parsed, text);
    const ledger = parseSpendLedger(parsed, normalizeWorkspace(workspace), spendParserCurrent, normalizeWorkspace);
    if (!ledger) {
      throw new Error('invalid ledger');
    }
    // Readers in this process start from the saved maps, also of files the index does not read again.
    publishClaudeRepeatedLedger(ledger.files);
    publishClaudeRepeatedLedger(ledger.completeFiles);
    return {
      ...ledger,
      files: ledger.files.map(consumeSpendPadding),
      completeFiles: ledger.completeFiles.map(consumeSpendPadding),
    };
  } catch {
    return {
      workspace: normalizeWorkspace(workspace),
      parserGeneration: PROJECT_SPEND_LEDGER_GENERATION,
      files: [],
      completeFiles: [],
      outsideFolders: new Map(),
    };
  }
}

// The file of the saved ledger of `workspace` in `storageDirectory`.
export function spendLedgerFile(storageDirectory: string, workspace: string): string {
  const partition = crypto.createHash('sha256').update(normalizeWorkspace(workspace)).digest('hex');
  return path.join(storageDirectory, `${partition}.json`);
}

// The record lists of one ledger save, taken at its start. A save serializes these arrays, so a record that the index
// replaces after this point stays alive until the save ends. `held` holds the objects of these records that the index
// changes in place: the Claude cost progress of each record. The index copies a held object before it changes it.
export interface SpendLedgerSnapshot {
  readonly present: readonly SpendFileIndex[];
  readonly shown: readonly SpendFileIndex[];
  readonly held: WeakSet<object>;
  // The recorded folder of each session that Project cost leaves out. The figure and not the ledger leaves its records out.
  readonly outside: ReadonlyMap<string, string>;
}

export function snapshotSpendLedger(
  files: readonly SpendFileIndex[],
  completeFiles: readonly SpendFileIndex[] = files.filter((record) => record.complete !== false),
  hold = false,
  outside: ReadonlyMap<string, string> = new Map(),
): SpendLedgerSnapshot {
  // Array.from exposes sparse entries so filtering drops holes and unusable records before serialization.
  const present = Array.from(files).filter(usableSpendRecord);
  const shown = Array.from(completeFiles).filter(usableSpendRecord);
  const held = new WeakSet();
  if (hold)
    for (const records of [present, shown])
      for (const record of records) if (record.costStateProgress) held.add(record.costStateProgress);
  return { present, shown, held, outside };
}

// The refusal of a ledger save whose lists give two records of one list the same normalized path. The loader rejects
// such a ledger, so the save writes no text and leaves the file on disk as it is.
export class SpendLedgerDuplicatePath extends Error {
  constructor(list: 'files' | 'displayFiles') {
    super(`The ledger lists two records of one path in ${list}.`);
  }
}

// The text of a saved ledger, piece by piece in file order. A null piece holds no text and marks the end of one step of
// the walk before the text, so a caller that writes in slices can stop there.
// The walk before the text normalizes each raw path of both lists once, and the text reads only those paths. A save then
// reads one path view, also when a normalization changes during the save. When that view gives two records of one list
// the same path, the walk throws `SpendLedgerDuplicatePath` before the first text piece. `normalize` is the path rule.
export function* spendLedgerPieces(
  workspace: string,
  snapshot: SpendLedgerSnapshot,
  normalize: (file: string) => string = normalizeSpendFile,
): Generator<string | null, void> {
  const { present, shown } = snapshot;
  // The normalized path of each raw path of the save.
  const paths = new Map<string, string>();
  const pathOf = (record: SpendFileIndex): string => {
    let normalized = paths.get(record.file);
    if (normalized === undefined) {
      normalized = normalize(record.file);
      paths.set(record.file, normalized);
    }
    return normalized;
  };
  const sameRecord = new Map<SpendFileIndex, number>();
  const samePath = new Map<string, number>();
  for (let at = 0; at < present.length; at++) {
    const record = present[at];
    if (!sameRecord.has(record)) {
      sameRecord.set(record, at);
    }
    const normalizedFile = pathOf(record);
    if (samePath.has(normalizedFile)) throw new SpendLedgerDuplicatePath('files');
    samePath.set(normalizedFile, at);
    yield null;
  }
  const shownPaths = new Set<string>();
  for (const record of shown) {
    const normalizedFile = pathOf(record);
    if (shownPaths.has(normalizedFile)) throw new SpendLedgerDuplicatePath('displayFiles');
    shownPaths.add(normalizedFile);
    yield null;
  }
  const checkpoint = (record: SpendFileIndex): SpendFileIndex => {
    const normalizedFile = paths.get(record.file)!;
    const state = withRetainedRequestEvents(record.parserState);
    const bounded =
      state === record.parserState && normalizedFile === record.file
        ? record
        : { ...record, file: normalizedFile, parserState: state };
    return releaseSpendHeldLine(bounded);
  };
  // A checkpoint copies these fields unchanged, so records that differ in one of them serialize differently.
  const sameScalars = (left: SpendFileIndex, right: SpendFileIndex) =>
    (['size', 'mtimeMs', 'offset', 'complete', 'indexedAt'] as const).every(
      (key) => left[key] === right[key] || Object.is(left[key], right[key]),
    );
  yield (
    `{"workspace":${JSON.stringify(normalizeWorkspace(workspace))}` +
    `,"parserGeneration":${PROJECT_SPEND_LEDGER_GENERATION}` +
    `,"files":[`
  );
  for (let at = 0; at < present.length; at++) yield (at ? ',' : '') + storedSpendText(checkpoint(present[at]));
  yield '],"displayFiles":[';
  // Store display records as indexes when they match files by identity or by normalized path and serialized content.
  // Write differing records in full.
  for (let at = 0; at < shown.length; at++) {
    const record = shown[at];
    const separator = at ? ',' : '';
    const shared = sameRecord.get(record);
    if (shared !== undefined) {
      yield separator + String(shared);
      continue;
    }
    const found = samePath.get(paths.get(record.file)!);
    const text = storedSpendText(checkpoint(record));
    const same =
      found !== undefined &&
      sameScalars(present[found], record) &&
      storedSpendText(checkpoint(present[found])) === text;
    yield separator + (same ? String(found) : text);
  }
  yield ']';
  // The list has no part in the records, so a build that does not know it still loads them.
  let first = true;
  for (const entry of snapshot.outside) {
    yield (first ? ',"outsideFolders":[' : ',') + JSON.stringify(entry);
    first = false;
  }
  yield first ? '}' : ']}';
}

// Saves the ledger in one synchronous call and returns the number of bytes written. A `meter` keeps the bytes of the
// completed file writes when the save fails later.
export function saveSpendLedger(
  storageDirectory: string,
  workspace: string,
  files: readonly SpendFileIndex[],
  completeFiles: readonly SpendFileIndex[] = files.filter((record) => record.complete !== false),
  meter?: StreamedWriteMeter,
  outside?: ReadonlyMap<string, string>,
): number {
  const snapshot = snapshotSpendLedger(files, completeFiles, false, outside);
  // The save streams one record text at a time, because the whole ledger can exceed 100 MB.
  return writeFileStreamAtomically(
    spendLedgerFile(storageDirectory, workspace),
    (write) => {
      for (const piece of spendLedgerPieces(workspace, snapshot)) if (piece !== null) write(piece);
    },
    undefined,
    undefined,
    undefined,
    meter,
  );
}

// Saves the ledger of a snapshot in slices that leave the thread between them, with the bytes of `saveSpendLedger`.
// The options pass to `writeFileStreamAtomicallyAsync`.
export function saveSpendLedgerAsync(
  storageDirectory: string,
  workspace: string,
  snapshot: SpendLedgerSnapshot,
  options: StreamedWriteOptions = {},
): Promise<void> {
  return writeFileStreamAtomicallyAsync(
    spendLedgerFile(storageDirectory, workspace),
    spendLedgerPieces(workspace, snapshot),
    options,
  );
}

// The longest wait of the shutdown for a ledger save whose rename has started. The final ledger writes wait behind that
// rename until it settles or this wait ends. They skip a ledger whose rename is still outstanding when they run. A rename
// that fails before they run hands its lists to them unless newer lists of that ledger already wait. This also holds after
// this wait while the opening seed holds them.
export const SPEND_LEDGER_SHUTDOWN_MS = 2_000;

export type SpendLedgerSaveReason = 'quiet' | 'maximum' | 'flush' | 'retry';

// One save of the save queue. `check` is the partition check, which runs before the save opens its temporary and right
// before its rename. `health` holds the host health request of a running save. `meter` holds the measures of the save
// from the step that took its snapshot. `owedSince` is the time of the oldest change that its lists hold and no save
// wrote.
export interface SpendLedgerSaveEntry {
  readonly target: string;
  readonly directory: string;
  readonly workspace: string;
  readonly snapshot: SpendLedgerSnapshot;
  readonly epoch: number;
  readonly reason: SpendLedgerSaveReason;
  readonly check: () => boolean;
  readonly meter?: StreamedWriteMeter;
  readonly owedSince?: number | null;
  health?: number;
}

// How one save ended. A stopped save is `aborted`, and a save whose partition check refused it is `refused`. Neither is a
// failure. `durationMs` is the wall time from the start of the save to its end, plus the host time that its meter held at
// its start, which is the snapshot step of a save of the current lists.
export interface SpendLedgerSaveOutcome {
  status: 'saved' | 'failed' | 'aborted' | 'refused';
  error?: unknown;
  durationMs: number;
  meter: StreamedWriteMeter;
}

// The calls of a save around its rename. The save calls `submitted` right before the rename starts, and `renameSettled`
// when the rename resolves or rejects, before the cleanup of a failed rename.
export interface SpendLedgerRenameCalls {
  submitted: () => void;
  renameSettled: (failed: boolean) => void;
}

export interface SpendLedgerSaveQueueOptions {
  // Runs one save. It must reject with `WriteAborted` when its signal stops it before the rename, and with
  // `ReplacementRefused` when its check refuses it.
  save: (
    entry: SpendLedgerSaveEntry,
    signal: AbortSignal,
    rename: SpendLedgerRenameCalls,
    meter: StreamedWriteMeter,
  ) => Promise<void>;
  settled: (entry: SpendLedgerSaveEntry, outcome: SpendLedgerSaveOutcome) => void;
  // Runs when the rename of a save fails, before the save removes its temporary.
  renameFailed?: (entry: SpendLedgerSaveEntry) => void;
  // Starts the save that `mark` asked for, once the queue has nothing else to run.
  marked: (reason: SpendLedgerSaveReason) => void;
  // Receives an error that `settled`, `marked` or `renameFailed` threw. The queue goes on with its next save.
  failed?: (error: unknown) => void;
  now?: () => number;
}

// Runs ledger saves one at a time, in the order they were queued. A save whose rename has started and not settled is
// `submitted`. Nothing stops a save once its rename has started.
export class SpendLedgerSaveQueue {
  private running: {
    entry: SpendLedgerSaveEntry;
    controller: AbortController;
    submitted: boolean;
    ended: Promise<void>;
  } | null = null;
  private readonly waiting: SpendLedgerSaveEntry[] = [];
  private mark: SpendLedgerSaveReason | null = null;
  private idleWaiters: (() => void)[] = [];
  private readonly options: SpendLedgerSaveQueueOptions;

  constructor(options: SpendLedgerSaveQueueOptions) {
    this.options = options;
  }

  // Whether a save runs or waits.
  get busy(): boolean {
    return this.running !== null || this.waiting.length > 0;
  }

  // Whether the rename of the running save is outstanding: it has started and has not resolved or rejected.
  get submitted(): boolean {
    return this.running?.submitted === true;
  }

  // The target of the running save.
  get runningTarget(): string | null {
    return this.running?.entry.target ?? null;
  }

  // Settles when the running save ends, at once when none runs.
  runningEnded(): Promise<void> {
    return this.running?.ended ?? Promise.resolve();
  }

  // Settles when no save runs or waits.
  idle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  // Whether a save of `target` waits.
  queued(target: string): boolean {
    return this.waiting.some((entry) => entry.target === target);
  }

  // Whether a save of the epoch runs or waits.
  holdsEpoch(epoch: number): boolean {
    return this.running?.entry.epoch === epoch || this.waiting.some((entry) => entry.epoch === epoch);
  }

  // Whether the snapshot of a running or waiting save holds the object.
  holds(value: unknown): boolean {
    if (value === null || typeof value !== 'object') return false;
    return (
      this.running?.entry.snapshot.held.has(value) === true ||
      this.waiting.some((entry) => entry.snapshot.held.has(value))
    );
  }

  enqueue(entry: SpendLedgerSaveEntry): void {
    this.waiting.push(entry);
    if (!this.running) this.next();
  }

  // Asks for one more save after the queue runs empty. The provider takes its snapshot then.
  ask(reason: SpendLedgerSaveReason): void {
    this.mark ??= reason;
  }

  // Stops each save of the epoch whose rename is not outstanding, and drops the save that `ask` asked for. Returns
  // whether a save of the epoch stopped or left the queue. A running save whose rename failed counts as stopped.
  abortEpoch(epoch: number): boolean {
    this.mark = null;
    let removed = false;
    for (let at = this.waiting.length - 1; at >= 0; at--)
      if (this.waiting[at].epoch === epoch) {
        this.waiting.splice(at, 1);
        removed = true;
      }
    if (this.running && this.running.entry.epoch === epoch && !this.running.submitted) {
      this.running.controller.abort();
      removed = true;
    }
    return removed;
  }

  // Stops the running save when its rename is not outstanding, empties the queue, and returns each save that it stopped
  // or removed, in queue order. A save whose rename is outstanding keeps running. A save whose rename failed returns too,
  // so its lists stay owed.
  drain(): SpendLedgerSaveEntry[] {
    this.mark = null;
    const stopped: SpendLedgerSaveEntry[] = [];
    if (this.running && !this.running.submitted) {
      this.running.controller.abort();
      stopped.push(this.running.entry);
    }
    stopped.push(...this.waiting.splice(0));
    return stopped;
  }

  private next(): void {
    const entry = this.waiting.shift();
    if (!entry) {
      const reason = this.mark;
      this.mark = null;
      try {
        if (reason) this.options.marked(reason);
      } catch (error) {
        this.report(error);
      } finally {
        if (!this.busy) for (const resolve of this.idleWaiters.splice(0)) resolve();
      }
      return;
    }
    const controller = new AbortController();
    const now = this.options.now ?? (() => performance.now());
    const started = now();
    const meter = entry.meter ?? streamedWriteMeter();
    // The snapshot step of the save ran before its start.
    const before = meter.hostMs;
    const running = { entry, controller, submitted: false, ended: Promise.resolve() };
    this.running = running;
    const rename: SpendLedgerRenameCalls = {
      submitted: () => (running.submitted = true),
      renameSettled: (failed) => {
        running.submitted = false;
        if (!failed) return;
        try {
          this.options.renameFailed?.(entry);
        } catch (thrown) {
          this.report(thrown);
        }
      },
    };
    running.ended = (async () => {
      let status: SpendLedgerSaveOutcome['status'] = 'saved';
      let error: unknown;
      try {
        await this.options.save(entry, controller.signal, rename, meter);
      } catch (caught) {
        error = caught;
        status =
          caught instanceof WriteAborted ? 'aborted' : caught instanceof ReplacementRefused ? 'refused' : 'failed';
      }
      this.running = null;
      try {
        this.options.settled(entry, { status, error, durationMs: before + now() - started, meter });
      } catch (thrown) {
        this.report(thrown);
      }
      // A save that `settled` queued has already started.
      if (!this.running) this.next();
    })();
  }

  private report(error: unknown): void {
    try {
      this.options.failed?.(error);
    } catch {
      // A failed report leaves the queue running.
    }
  }
}

export function formatProjectCost(dollars: number | null): string {
  if (dollars === null) {
    return 'Cost unknown';
  }
  if (dollars < 0.01 && dollars > 0) {
    return '<$0.01';
  }
  if (dollars < 10) {
    return `$${dollars.toFixed(2)}`;
  }
  return `$${Math.round(dollars).toLocaleString('en-US')}`;
}

interface Accumulator {
  activity: boolean;
  pricedActivity: boolean;
  unpricedActivity: boolean;
  dollars: number;
  priced: number;
  unpriced: number;
  seen: number;
  tokens: number;
  // The sizes of the unpriced buckets. A correction has a negative count and adds its size.
  requestGap: number;
  tokenGap: number;
  // Usage of unknown size.
  unsized: boolean;
  sources: Map<string, { effectiveDate: string | null; provenance: ProjectSpendProvenance }>;
}
function accumulator(): Accumulator {
  return {
    activity: false,
    pricedActivity: false,
    unpricedActivity: false,
    dollars: 0,
    priced: 0,
    unpriced: 0,
    seen: 0,
    tokens: 0,
    requestGap: 0,
    tokenGap: 0,
    unsized: false,
    sources: new Map(),
  };
}

function priceBucket(
  bucket: ProjectUsageBucket,
  pricer: ProjectSpendPricer,
  quotedAt: number,
): ProjectSpendPrice | null {
  if (bucket.incomplete) {
    return null;
  }
  if (bucket.reportedCost !== null) {
    const recordedSource = recordedCostSource(bucket.reportedCostBasis);
    if (recordedSource) {
      return {
        dollars: bucket.reportedCost,
        source: recordedSource,
        effectiveDate: null,
        estimated: true,
        provenance: 'public',
      };
    }
    return {
      dollars: bucket.reportedCost,
      source: 'Provider-reported cost',
      effectiveDate: null,
      estimated: false,
      provenance: 'reported',
    };
  }
  return pricer(bucket, undefined, quotedAt);
}

function* directClaudeSourceSteps(
  files: readonly SpendRecordView[],
  rolling?: { now: number; startMs: number; legacyScopes: Map<SpendRecordView, SpendScope[]> },
): Generator<
  void,
  {
    usableSessions: Set<string>;
    ignoredFiles: Set<string>;
  }
> {
  const linked = new Set<string>();
  for (const file of files) {
    yield;
    for (const bucket of file.buckets) {
      yield;
      if (bucket.linkedSessionId) linked.add(bucket.linkedSessionId);
    }
    if (rolling) {
      for (const { bucket } of file.rolling?.rows ?? []) {
        yield;
        if (bucket.linkedSessionId) linked.add(bucket.linkedSessionId);
      }
      if (file.rolling) {
        for (const interval of file.rolling.uncertain) {
          yield;
          if (interval.linkedSessionId) linked.add(interval.linkedSessionId);
        }
      } else {
        const scopes = new Map<string, SpendScope>();
        for (const interval of unplacedSpendSteps(file)) {
          yield;
          if (!interval) continue;
          if (interval.linkedSessionId) linked.add(interval.linkedSessionId);
          if (spendIntervalOverlapsWindow(interval, rolling.now, rolling.startMs))
            scopes.set(scopeKey(interval), spendScope(interval));
        }
        if (scopes.size) rolling.legacyScopes.set(file, [...scopes.values()]);
      }
    }
  }
  const usableSessions = new Set<string>();
  const ignoredFiles = new Set<string>();
  for (const file of files) {
    yield;
    const name = path.basename(file.file).replace(/\.jsonl$/i, '');
    if (!linked.has(name)) continue;
    const complete = file.complete !== false && !file.trailing && !file.trailingBytes;
    let usable = false;
    if (complete) {
      for (const bucket of file.buckets) {
        yield;
        if (!bucket.linkedSessionId && !bucket.incomplete && bucket.requests > 0) {
          usable = true;
          break;
        }
      }
    }
    if (rolling && complete && !usable) {
      for (const { bucket } of file.rolling?.rows ?? []) {
        yield;
        if (!bucket.linkedSessionId && !bucket.incomplete && bucket.requests > 0) {
          usable = true;
          break;
        }
      }
    }
    if (usable) usableSessions.add(name);
    else ignoredFiles.add(file.file);
  }
  return { usableSessions, ignoredFiles };
}

function addBucket(total: Accumulator, bucket: ProjectUsageBucket, price: ProjectSpendPrice | null): void {
  total.activity = true;
  const tokens = usageTokens(bucket.usage) + (bucket.unclassifiedCacheWrite ?? 0);
  // A failed or malformed Claude print result has no tokens and stands for a whole Claude session.
  const unreadSession = bucket.incomplete && (bucket.linkedInvocationId || bucket.linkedSessionId) && tokens === 0;
  if (unreadSession || (bucket.requestCountExact === false && bucket.agent.toLowerCase() === 'codex'))
    total.unsized = true;
  total.seen += bucket.requests;
  total.tokens += tokens;
  if (!price) {
    total.unpriced += bucket.requests;
    total.requestGap += Math.abs(bucket.requests);
    total.tokenGap += Math.abs(tokens);
    total.unpricedActivity = true;
    return;
  }
  total.dollars += price.dollars;
  total.pricedActivity = true;
  total.priced += bucket.requests;
  total.sources.set(`${price.source}\u0000${price.effectiveDate ?? ''}\u0000${price.provenance}`, {
    effectiveDate: price.effectiveDate,
    provenance: price.provenance,
  });
}

// A window without prices for at most this share of its requests and of its tokens shows a plain figure.
// Project cost gives a general idea of spend, and a gap this small does not change that idea.
const UNPRICED_TOLERANCE_PERCENT = 1;

function unpricedShareExceedsTolerance(total: Accumulator): boolean {
  const exceeds = (gap: number, all: number) => gap > 0 && gap * 100 > all * UNPRICED_TOLERANCE_PERCENT;
  // A supplement part has tokens without requests, and a Codex count without usage has a request without tokens.
  return exceeds(total.requestGap, total.seen) || exceeds(total.tokenGap, total.tokens);
}

function displayWindow(
  total: Accumulator,
  incomplete: boolean,
  window: Pick<ProjectSpendWindow, 'id' | 'label'>,
  truncated = false,
): ProjectSpendWindow {
  const unsized = total.unsized || incomplete;
  const unpriced = total.unpricedActivity || unsized;
  const hasKnownActivity = total.activity || incomplete;
  const dollars =
    total.pricedActivity && (!unpriced || total.dollars > 0) ? total.dollars : hasKnownActivity ? null : 0;
  // A truncated window marks a known amount as a lower bound.
  const lowerBound = unsized || truncated || unpricedShareExceedsTolerance(total);
  const status = dollars === null ? ('unknown' as const) : lowerBound ? ('atLeast' as const) : ('exact' as const);
  return {
    id: window.id,
    label: window.label,
    dollars,
    display:
      status === 'unknown'
        ? 'Cost unknown'
        : status === 'atLeast'
          ? `At least ${formatProjectCost(window.id === 'last24Hours' && dollars !== null ? rollingLowerBound(dollars) : dollars)}`
          : formatProjectCost(dollars),
    status,
    partial: status !== 'exact',
    pricedRequests: total.priced,
    unpricedRequests: total.unpriced,
  };
}

function rollingLowerBound(dollars: number): number {
  if (dollars >= 10) return Math.floor(dollars);
  const cents = Math.floor(dollars * 100);
  // Multiplication can round to either side of a whole cent.
  if (cents / 100 > dollars) return (cents - 1) / 100;
  const next = (cents + 1) / 100;
  return next <= dollars ? next : cents / 100;
}

function spendAgent(agent: string): 'claude' | 'codex' | null {
  const normalized = agent.toLowerCase();
  return normalized === 'claude' || normalized === 'codex' ? normalized : null;
}

// Calendar callbacks update fixed-size period metadata before background aggregation finishes.
export function truncateProjectSpendView(view: ProjectSpendView, now: number, cutoff: number | null): ProjectSpendView {
  if (cutoff === null) return view;
  const truncated = new Set(
    projectSpendWindows(now)
      .filter((window) => 'startDate' in window && new Date(`${window.startDate}T00:00:00`).getTime() < cutoff)
      .map((window) => window.id),
  );
  const windows = (values: ProjectSpendWindow[]): ProjectSpendWindow[] =>
    Object.freeze(
      values.map((window) =>
        !truncated.has(window.id) || window.partial
          ? window
          : Object.freeze({
              ...window,
              partial: true,
              status: window.dollars === null ? ('unknown' as const) : ('atLeast' as const),
              display: window.dollars === null ? window.display : `At least ${formatProjectCost(window.dollars)}`,
            }),
      ),
    ) as ProjectSpendWindow[];
  return Object.freeze({
    ...view,
    windows: windows(view.windows),
    categories: Object.freeze(
      view.categories.map((category) => Object.freeze({ ...category, windows: windows(category.windows) })),
    ) as ProjectSpendCategory[],
  });
}

interface ProjectSpendViewOptions {
  now?: number;
  quotedAt?: number;
  name?: string;
  indexing?: boolean;
  historyCutoff?: number | null;
  calendarOnly?: boolean;
}

export function prepareProjectSpendView(
  files: readonly SpendRecordView[],
  pricer: ProjectSpendPricer,
  options: ProjectSpendViewOptions = {},
): ProjectSpendView {
  const steps = prepareProjectSpendViewSteps(files, pricer, options);
  let result = steps.next();
  while (!result.done) result = steps.next();
  return result.value;
}

export function* prepareProjectSpendViewSteps(
  files: readonly SpendRecordView[],
  pricer: ProjectSpendPricer,
  options: ProjectSpendViewOptions = {},
): Generator<void, ProjectSpendView> {
  const now = options.now ?? Date.now();
  const quotedAt = options.quotedAt ?? Date.now();
  const windows = projectSpendWindows(now);
  const [rollingWindow, ...calendarWindows] = windows;
  const today = localDate(now);
  const oldestDate = windows[2].startDate;
  const cutoff = options.historyCutoff ?? null;
  const truncated = new Map<string, boolean>(
    calendarWindows.map((window) => [
      window.id,
      cutoff !== null && new Date(`${window.startDate}T00:00:00`).getTime() < cutoff,
    ]),
  );
  const totals = new Map(windows.map((window) => [window.id, accumulator()]));
  const agentTotals = new Map(
    ['claude', 'codex'].map((agent) => [agent, new Map(windows.map((window) => [window.id, accumulator()]))]),
  );
  const evidencedAgents = new Set<'claude' | 'codex'>();
  const rateSources = new Map<string, { effectiveDate: string | null; provenance: ProjectSpendProvenance }>();
  let earliestRecord: string | null = null;
  const records = new Map<string, SpendRecordView>();
  for (const file of files) {
    yield;
    records.set(file.file, file);
  }
  const directClaude = yield* directClaudeSourceSteps(files);
  const legacyScopes = new Map<SpendRecordView, SpendScope[]>();
  const rollingClaude = options.calendarOnly
    ? null
    : yield* directClaudeSourceSteps(files, { now, startMs: rollingWindow.startMs, legacyScopes });
  const incomplete = new Map(windows.map((window) => [window.id, { total: false, claude: false, codex: false }]));
  const rollingIncomplete = incomplete.get(rollingWindow.id)!;
  const qualifyRolling = (scope: SpendScope) => {
    rollingIncomplete.total = true;
    const agent = spendAgent(scope.agent);
    if (agent) rollingIncomplete[agent] = true;
  };
  const addRolling = (bucket: ProjectUsageBucket, last: number) => {
    const hour = spendHourStart(last);
    if (hour > now || last < rollingWindow.startMs) return;
    if (last > now) {
      qualifyRolling(spendScope(bucket));
      return;
    }
    const price = priceBucket(bucket, pricer, quotedAt);
    addBucket(totals.get(rollingWindow.id)!, bucket, price);
    const agent = spendAgent(bucket.agent);
    if (agent) addBucket(agentTotals.get(agent)!.get(rollingWindow.id)!, bucket, price);
  };
  let lastIndexedAt: number | null = null;
  for (const file of files) {
    yield;
    lastIndexedAt = lastIndexedAt === null ? file.indexedAt : Math.max(lastIndexedAt, file.indexedAt);
    const unresolvedOwnership = spendRecordUsagePending(file);
    if (unresolvedOwnership) evidencedAgents.add('codex');
    if (file.complete !== false && (file.trailingBytes || file.trailing || unresolvedOwnership)) {
      const modified = localDate(file.mtimeMs);
      const affectedWindows = rollingClaude && !rollingClaude.ignoredFiles.has(file.file) ? windows : calendarWindows;
      for (const window of affectedWindows) {
        if ('startDate' in window ? modified < window.startDate : file.mtimeMs < window.startMs) {
          continue;
        }
        const affected = incomplete.get(window.id)!;
        affected.total = true;
        if (!unresolvedOwnership) affected.claude = true;
        if (file.parserKind !== 'claude') {
          affected.codex = true;
        }
      }
    }
    for (const bucket of file.lifetimeBuckets ?? file.buckets) {
      yield;
      const agent = spendAgent(bucket.agent);
      if (agent) {
        evidencedAgents.add(agent);
      }
    }
    const supplement = file.costStateSupplement;
    const calendarAdmitted = !directClaude.ignoredFiles.has(file.file);
    const rollingAdmitted = rollingClaude && !rollingClaude.ignoredFiles.has(file.file);
    const matchingSupplement =
      (calendarAdmitted || rollingAdmitted) && (yield* matchingCostSupplementSteps(supplement, records));
    if (rollingAdmitted) {
      const suppressed = (scope: { linkedSessionId?: string | null }) =>
        scope.linkedSessionId && rollingClaude.usableSessions.has(scope.linkedSessionId);
      for (const { bucket, last } of file.rolling?.rows ?? []) {
        yield;
        if (!suppressed(bucket)) addRolling(bucket, last);
      }
      for (const interval of file.rolling?.uncertain ?? []) {
        yield;
        if (!suppressed(interval) && spendIntervalOverlapsWindow(interval, now, rollingWindow.startMs))
          qualifyRolling(interval);
      }
      for (const scope of legacyScopes.get(file) ?? []) {
        yield;
        if (!suppressed(scope)) qualifyRolling(scope);
      }
      if (matchingSupplement) {
        for (const allocation of supplement!.datedAllocations) {
          yield;
          if (allocation.at !== null) addRolling(materializeCostAllocation(allocation), allocation.at);
        }
      }
    }
    if (!calendarAdmitted) continue;
    const supplemental = matchingSupplement ? supplement!.dated : [];
    for (const buckets of [file.buckets, supplemental]) {
      for (const bucket of buckets) {
        yield;
        if (bucket.linkedSessionId && directClaude.usableSessions.has(bucket.linkedSessionId)) {
          continue;
        }
        const agent = spendAgent(bucket.agent);
        if (agent) evidencedAgents.add(agent);
        if (bucket.localDate > today) {
          continue;
        }
        if (bucket.localDate >= oldestDate) {
          if (earliestRecord === null || bucket.localDate < earliestRecord) earliestRecord = bucket.localDate;
        }
        const price = priceBucket(bucket, pricer, quotedAt);
        for (const window of calendarWindows) {
          if (bucket.localDate < window.startDate) {
            continue;
          }
          addBucket(totals.get(window.id)!, bucket, price);
          if (agent) {
            addBucket(agentTotals.get(agent)!.get(window.id)!, bucket, price);
          }
        }
        if (price && bucket.localDate >= oldestDate) {
          rateSources.set(`${price.source}\u0000${price.effectiveDate ?? ''}\u0000${price.provenance}`, {
            effectiveDate: price.effectiveDate,
            provenance: price.provenance,
          });
        }
      }
    }
  }
  const viewWindows = windows.map((window) =>
    displayWindow(totals.get(window.id)!, incomplete.get(window.id)!.total, window, truncated.get(window.id)),
  );
  const viewSources: ProjectSpendView['rateSources'] = [];
  for (const [key, metadata] of rateSources) {
    yield;
    viewSources.push(Object.freeze({ source: key.split('\u0000')[0], ...metadata }));
  }
  for (const window of viewWindows) Object.freeze(window);
  Object.freeze(viewWindows);
  Object.freeze(viewSources);
  const categories = (['claude', 'codex'] as const)
    .filter((agent) => evidencedAgents.has(agent))
    .map((agent) => ({
      id: agent,
      label: `${agent === 'claude' ? 'Claude' : 'Codex'} spend`,
      windows: windows.map((window) =>
        displayWindow(
          agentTotals.get(agent)!.get(window.id)!,
          incomplete.get(window.id)![agent],
          window,
          truncated.get(window.id),
        ),
      ),
    }));
  for (const category of categories) {
    for (const window of category.windows) Object.freeze(window);
    Object.freeze(category.windows);
    Object.freeze(category);
  }
  Object.freeze(categories);
  return {
    name: options.name ?? 'Project cost',
    windows: viewWindows,
    categories,
    earliestRecord,
    lastIndexedAt,
    rateSources: viewSources,
    indexing: Boolean(options.indexing),
  };
}

export interface SpendSessionFile {
  file: string;
  sessionId: string;
  parentSessionId?: string;
}
export interface SpendSubagentFile {
  file: string;
}
export interface SpendChildFile extends SpendSubagentFile {
  threadId: string;
  parentThreadId: string | null;
}
export interface SessionSpendSource {
  nativeParentFile?: string;
  sessionId: string;
  file: string;
  primary?: boolean;
  unsettled?: true;
  // Dispatched session whose own source was propagated to an ancestor.
  // The receiving session does not need to be its direct dispatcher.
  dispatchedFrom?: string;
  // Dispatched session id used to group this source at a receiving ancestor.
  // A dispatch edge updates this id. A native subagent edge keeps it.
  // Nested dispatched sources share the first dispatched session below that ancestor.
  // The id never names a native subagent on the chain.
  dispatchedVia?: string;
  // Marks the dispatched session's primary transcript among its propagated sources.
  // Only sources marked primary, or with primary omitted, receive this flag.
  dispatchedPrimary?: true;
}

export interface SessionSpendPart {
  bucket: ProjectUsageBucket;
  role: 'main' | 'delegated';
  scopeId?: string;
  // A delegated Codex child's agent path without its `/root/` prefix.
  agentName?: string;
}

// The agent path a Codex child's opening record names, from its saved reader state.
function spendAgentName(record: SpendRecordView | undefined): string | null {
  const path = record?.parserKind === 'codex' ? agentPathOf(record) : null;
  return typeof path === 'string' && path ? path.replace(/^\/root\//, '') || null : null;
}

export interface SessionSpendCoverage {
  main: boolean;
  delegated: boolean;
  delegatedScopeIds: Set<string>;
}

export function claudeCostStateDependencies(
  owner: SessionSpendSource,
  sources: readonly SessionSpendSource[],
  files: readonly SpendFileIndex[],
): SpendFileIndex[] | null {
  return new ClaudeCostStateDependencyIndex(sources, files).dependencies(owner);
}

interface ClaudeCostChild {
  file: string;
  order: number;
}

export class ClaudeCostStateDependencyIndex {
  readonly owners = new Map<string, SessionSpendSource>();
  private records = new Map<string, { first: number; last: number }>();
  private normalized = new Map<SessionSpendSource, string>();
  private children = new Map<string, ClaudeCostChild[]>();
  private sessionChildren = new Map<string, ClaudeCostChild[]>();
  private listed = new Set<string>();
  private deleted?: Map<string, string[]>;

  constructor(
    sources: readonly SessionSpendSource[],
    private files: readonly SpendFileIndex[],
  ) {
    files.forEach((file, at) =>
      this.records.set(file.file, { first: this.records.get(file.file)?.first ?? at, last: at }),
    );
    sources.forEach((source, order) => {
      const file = normalizeSpendFile(source.file);
      this.listed.add(file);
      if (source.dispatchedFrom || source.dispatchedVia) return;
      this.normalized.set(source, file);
      if (!this.owners.has(file)) this.owners.set(file, source);
      const parent = source.nativeParentFile ? normalizeSpendFile(source.nativeParentFile) : null;
      if (parent === file) return;
      const groups = parent ? this.children : this.sessionChildren;
      const key = parent ?? source.sessionId;
      const children = groups.get(key) ?? [];
      children.push({ file, order });
      groups.set(key, children);
    });
  }

  firstRecordIndex(file: string): number {
    return this.records.get(file)?.first ?? -1;
  }

  // A deleted transcript: the index marked it missing, or no source names it any more.
  private gone(record: SpendRecordView): boolean {
    return record.missingAt !== undefined || !this.listed.has(record.file);
  }

  // Adds the deleted descendants whose retained records can still stand for them. Those that the record used keep
  // their places, so a deletion alone leaves its identity. The rest are the deleted subagents of its transcript.
  private addDeleted(keys: string[], seen: Set<string>): void {
    const root = this.records.get(keys[0])?.last;
    if (root === undefined) return;
    if (!this.deleted) {
      this.deleted = new Map();
      for (const [file, { last }] of this.records) {
        if (!this.gone(this.files[last])) continue;
        const parent = subagentOwner(file);
        if (parent === undefined) continue;
        const children = this.deleted.get(parent) ?? [];
        children.push(file);
        this.deleted.set(parent, children);
      }
    }
    const add = (file: string, position: number) => {
      const at = this.records.get(file)?.last;
      const record = at === undefined ? undefined : this.files[at];
      if (!record || seen.has(file) || !this.gone(record)) return;
      if (record.complete === false || record.trailing || record.trailingBytes) return;
      // Nothing settles a deleted transcript before its missing mark, so its dependents would wait in the queue.
      const capture = (record.parserState as ClaudeUsageReducerState | undefined)?.costState;
      if (record.missingAt === undefined && capture?.snapshots.length && !this.keepsDeletedSupplement(record)) return;
      seen.add(file);
      keys.splice(position, 0, file);
    };
    const saved = this.files[root].costStateSupplement ?? this.files[root].costStateProgress;
    saved?.dependencies?.forEach(({ file }, position) => add(file, position));
    for (const file of this.deleted.get(keys[0]) ?? []) add(file, keys.length);
  }

  // Whether the settled supplement of a deleted transcript still counts. The queue cannot derive it again, so one
  // that waits for replacement does not stay.
  keepsDeletedSupplement(record: SpendFileIndex): boolean {
    const supplement = record.costStateSupplement;
    if (supplement?.dependencies?.[0]?.file !== record.file || !this.gone(record) || costStateNeedsReplacement(record))
      return false;
    const saved = new Map<string, SpendFileIndex>();
    for (const { file } of supplement.dependencies) {
      const at = this.records.get(file)?.last;
      if (at !== undefined) saved.set(file, this.files[at]);
    }
    return matchingCostSupplement(supplement, saved);
  }

  dependencies(owner: SessionSpendSource): SpendFileIndex[] | null {
    const root = this.normalized.get(owner) ?? normalizeSpendFile(owner.file);
    const explicit = this.children.get(root) ?? [];
    const implicit = owner.primary !== false ? (this.sessionChildren.get(owner.sessionId) ?? []) : [];
    const keys = [root];
    const seen = new Set(keys);
    const add = (child: ClaudeCostChild) => {
      if (seen.has(child.file)) return;
      seen.add(child.file);
      keys.push(child.file);
    };
    let left = 0;
    let right = 0;
    while (left < explicit.length || right < implicit.length) {
      if (right === implicit.length || (left < explicit.length && explicit[left].order < implicit[right].order))
        add(explicit[left++]);
      else add(implicit[right++]);
    }
    for (let at = 1; at < keys.length; at++) for (const child of this.children.get(keys[at]) ?? []) add(child);
    this.addDeleted(keys, seen);
    const dependencies = keys.map((key) => {
      const at = this.records.get(key)?.last;
      return at === undefined ? undefined : this.files[at];
    });
    if (
      dependencies.some(
        (file, index) =>
          !file ||
          file.complete === false ||
          (index === 0 && file.missingAt) ||
          file.trailing ||
          file.trailingBytes ||
          // No scan can bring a deleted descendant to the current parser.
          (!(index > 0 && this.gone(file)) && !spendParserCurrent(file.parserKind, file.parserGeneration)),
      )
    )
      return null;
    return dependencies as SpendFileIndex[];
  }
}

export function invalidateClaudeCostSupplements(
  files: readonly SpendFileIndex[],
  sources: readonly SessionSpendSource[],
): SpendFileIndex[] {
  const index = files.some((record) => record.costStateSupplement || record.costStateProgress)
    ? new ClaudeCostStateDependencyIndex(sources, files)
    : null;
  return files.map((record) => {
    if (!record.costStateSupplement && !record.costStateProgress) return record;
    const owner = index!.owners.get(record.file);
    const dependencies = owner && index!.dependencies(owner);
    const identity = dependencies ? costStateIdentity(dependencies.map(costStateDependency)) : null;
    if (identity === (record.costStateSupplement?.identity ?? record.costStateProgress?.identity)) return record;
    if (index!.keepsDeletedSupplement(record)) return record;
    const { costStateSupplement: _supplement, costStateProgress: _progress, ...baseline } = record;
    return baseline;
  });
}

function uniqueFiles(files: readonly string[]): string[] {
  const seen = new Set<string>();
  return files.filter((file) => {
    const key = canonicalPath(file);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

// Return descendant item positions in input order.
// The last item for each id supplies its parent link. Visit each id once to stop cycles.
// Cache each ancestor's result after traversing its reachable descendants.
function descendantPositions<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  parentOf: (item: T) => string | null | undefined,
): (ancestor: string) => readonly number[] {
  const hanging = new Map<string, number[]>();
  items.forEach((item, position) => {
    const parent = parentOf(item);
    if (!parent) {
      return;
    }
    const siblings = hanging.get(parent);
    if (siblings) {
      siblings.push(position);
    } else {
      hanging.set(parent, [position]);
    }
  });
  const below = new Map<string, string[]>();
  for (const [id, item] of new Map(items.map((item) => [idOf(item), item]))) {
    const parent = parentOf(item);
    if (!parent) {
      continue;
    }
    const siblings = below.get(parent);
    if (siblings) {
      siblings.push(id);
    } else {
      below.set(parent, [id]);
    }
  }
  const answers = new Map<string, readonly number[]>();
  return (ancestor) => {
    const held = answers.get(ancestor);
    if (held) {
      return held;
    }
    const reached = new Set([ancestor]);
    const queue = [ancestor];
    const positions: number[] = [];
    for (let index = 0; index < queue.length; index++) {
      positions.push(...(hanging.get(queue[index]) ?? []));
      for (const id of below.get(queue[index]) ?? []) {
        if (!reached.has(id)) {
          reached.add(id);
          queue.push(id);
        }
      }
    }
    positions.sort((a, b) => a - b);
    answers.set(ancestor, positions);
    return positions;
  };
}

export interface SubagentDirectoryReader {
  files(directory: string): readonly string[];
}

// Return null when the subagent directory cannot be read.
function readSubagentFiles(directory: string): string[] | null {
  try {
    return fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
      .map((entry) => path.join(directory, entry.name));
  } catch {
    return null;
  }
}

const uncachedSubagentDirectories: SubagentDirectoryReader = {
  files: (directory) => readSubagentFiles(directory) ?? [],
};

function subagentDirectoryOf(parent: SpendSessionFile): string {
  return path.join(path.dirname(parent.file), parent.sessionId, 'subagents');
}

// Wait for directory modification times to settle before caching listings.
// A coarse filesystem clock assigns one timestamp to changes within the same clock tick.
export const SUBAGENT_DIRECTORY_SETTLE_MS = 2_000;

export class SubagentDirectoryCache implements SubagentDirectoryReader {
  private readonly entries = new Map<string, { mtimeMs: number; files: readonly string[] }>();
  private readonly listed = new Set<string>();

  constructor(
    private readonly read: (directory: string) => readonly string[] | null = readSubagentFiles,
    private readonly now: () => number = Date.now,
  ) {}

  // Discard cached directories that files has not visited since the previous sweep.
  sweep(): void {
    for (const directory of [...this.entries.keys()]) {
      if (!this.listed.has(directory)) {
        this.entries.delete(directory);
      }
    }
    this.listed.clear();
  }

  files(directory: string): readonly string[] {
    this.listed.add(directory);
    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(directory, { throwIfNoEntry: false });
    } catch {
      stat = undefined;
    }
    if (!stat?.isDirectory()) {
      this.entries.delete(directory);
      return [];
    }
    const held = this.entries.get(directory);
    if (held && held.mtimeMs === stat.mtimeMs) {
      return held.files;
    }
    const files = this.read(directory);
    // Do not cache failed reads. Restored access does not require a directory timestamp change.
    if (files && this.now() - stat.mtimeMs >= SUBAGENT_DIRECTORY_SETTLE_MS) {
      this.entries.set(directory, { mtimeMs: stat.mtimeMs, files });
    } else {
      this.entries.delete(directory);
    }
    return files ?? [];
  }
}

export function discoverClaudeSessionSpendSources(
  parents: readonly SpendSessionFile[],
  directories: SubagentDirectoryReader = uncachedSubagentDirectories,
  ancestors: readonly SpendSessionFile[] = [],
): SessionSpendSource[] {
  return finishWalk(claudeSessionSpendSourceSteps(parents, directories, ancestors));
}

export function* claudeSessionSpendSourceSteps(
  parents: readonly SpendSessionFile[],
  directories: SubagentDirectoryReader = uncachedSubagentDirectories,
  ancestors: readonly SpendSessionFile[] = [],
): WalkSteps<SessionSpendSource[]> {
  const sources: SessionSpendSource[] = [];
  const seen = new Set<string>();
  const add = (source: SessionSpendSource) => {
    const key = `${source.sessionId}\0${canonicalPath(source.file)}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    sources.push(source);
  };
  const descendants = descendantPositions(
    parents,
    (parent) => parent.sessionId,
    (parent) => parent.parentSessionId,
  );
  const parentFiles = new Map([...ancestors, ...parents].map((parent) => [parent.sessionId, parent.file]));
  for (const parent of parents) {
    yield;
    const nativeParentFile = parent.parentSessionId ? parentFiles.get(parent.parentSessionId) : undefined;
    add({
      sessionId: parent.sessionId,
      file: parent.file,
      primary: true,
      ...(nativeParentFile ? { nativeParentFile } : {}),
    });
    for (const file of directories.files(subagentDirectoryOf(parent))) {
      add({ sessionId: parent.sessionId, file, primary: false, nativeParentFile: parent.file });
    }
    for (const position of descendants(parent.sessionId)) {
      const descendant = parents[position];
      const nativeParentFile = descendant.parentSessionId ? parentFiles.get(descendant.parentSessionId) : undefined;
      add({
        sessionId: parent.sessionId,
        file: descendant.file,
        primary: false,
        ...(nativeParentFile ? { nativeParentFile } : {}),
      });
    }
  }
  return sources;
}

// Use the persisted parser kind when available.
// Otherwise, infer Codex from any Codex lifetime bucket, falling back to windowed buckets for older records.
export function spendRecordAgent(record: SpendRecordView): 'claude' | 'codex' {
  if (record.parserKind) {
    return record.parserKind;
  }
  const buckets = record.lifetimeBuckets ?? record.buckets;
  return buckets.some((bucket) => bucket.agent.toLowerCase() === 'codex') ? 'codex' : 'claude';
}

export function spendFileIsClaudeChild(file: string): boolean {
  return path.basename(path.dirname(file)).toLowerCase() === 'subagents';
}

export function discoverClaudeSpendSources(parents: readonly SpendSessionFile[]): string[] {
  return uniqueFiles(discoverClaudeSessionSpendSources(parents).map((source) => source.file));
}

export function discoverCodexSpendSources(
  visible: readonly SpendSubagentFile[],
  children: readonly SpendSubagentFile[],
): string[] {
  return uniqueFiles([...visible.map((source) => source.file), ...children.map((source) => source.file)]);
}

export function discoverCodexSessionSpendSources(
  sessions: readonly SpendSessionFile[],
  children: readonly SpendChildFile[],
): SessionSpendSource[] {
  const descendants = descendantPositions(
    children,
    (child) => child.threadId,
    (child) => child.parentThreadId,
  );
  const out: SessionSpendSource[] = [];
  for (const session of sessions) {
    out.push({ sessionId: session.sessionId, file: session.file, primary: true });
    for (const position of descendants(session.sessionId)) {
      out.push({ sessionId: session.sessionId, file: children[position].file, primary: false });
    }
  }
  return out;
}

// Add each dispatched session's sources to its ancestors as delegated work.
// Keep the child's sources and deduplicate ancestor sources by file.
// parents supplies dispatch edges. delegators supplies native subagent edges without adding the subagent's own sources.
// Only resolve paths for sessions on a dispatch chain.
export function withDispatchedSpendSources(
  sources: readonly SessionSpendSource[],
  parents: ReadonlyMap<string, string>,
  delegators: ReadonlyMap<string, string> = new Map(),
): SessionSpendSource[] {
  if (!parents.size) {
    return [...sources];
  }
  const above = (session: string) => parents.get(session) ?? delegators.get(session);
  const linked = new Set<string>();
  for (const child of parents.keys()) {
    for (let at: string | undefined = child; at !== undefined && !linked.has(at); at = above(at)) {
      linked.add(at);
    }
  }
  const own = new Map<string, SessionSpendSource[]>();
  const seen = new Set<string>();
  for (const source of sources) {
    if (!linked.has(source.sessionId)) {
      continue;
    }
    const held = own.get(source.sessionId);
    if (held) {
      held.push(source);
    } else {
      own.set(source.sessionId, [source]);
    }
    seen.add(`${source.sessionId}\0${canonicalPath(source.file)}`);
  }
  const out = [...sources];
  for (const child of parents.keys()) {
    const reached = new Set([child]);
    let via = child;
    for (
      let below = child, parent = above(child);
      parent !== undefined && !reached.has(parent);
      below = parent, parent = above(parent)
    ) {
      reached.add(parent);
      // A dispatch edge moves the key up to the session it crossed. A subagent edge keeps it.
      if (parents.has(below)) {
        via = below;
      }
      for (const source of own.get(child) ?? []) {
        const key = `${parent}\0${canonicalPath(source.file)}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        out.push({
          sessionId: parent,
          file: source.file,
          primary: false,
          dispatchedFrom: child,
          dispatchedVia: via,
          ...(source.primary !== false ? { dispatchedPrimary: true as const } : {}),
        });
      }
    }
  }
  return out;
}

export interface SessionSpendDiscovery {
  claude: typeof discoverClaudeSessionSpendSources;
  codex: typeof discoverCodexSessionSpendSources;
}

type NewSessionSpendRow = SpendSessionFile & { agent: AgentKind; childTranscript?: boolean };
type OfferedSessionSpendSource = { source: SessionSpendSource; agent: AgentKind };

export class NewSessionSpendSources {
  offered: readonly OfferedSessionSpendSource[] = [];
  private baseline?: ReadonlySet<string>;
  private readonly offeredIds = new Set<string>();
  private joined?: { base: readonly SessionSpendSource[]; sources: readonly SessionSpendSource[] };
  private complete = false;

  get settled(): boolean {
    return this.complete;
  }

  list(
    rows: readonly NewSessionSpendRow[],
    known: () => ReadonlySet<string> | null,
    excludedFiles: readonly SpendSubagentFile[],
  ): readonly OfferedSessionSpendSource[] {
    if (this.complete) return this.offered;
    const baseline = (this.baseline ??=
      known() ?? new Set(rows.map(({ sessionId }) => sessionId).filter((id) => !this.offeredIds.has(id))));
    const excluded = new Set(excludedFiles.map(({ file }) => normalizeFsPath(file)));
    const unique = new Map<string, NewSessionSpendRow | null>();
    for (const row of rows) {
      if (!baseline.has(row.sessionId)) unique.set(row.sessionId, unique.has(row.sessionId) ? null : row);
    }
    const next: OfferedSessionSpendSource[] = [];
    for (const row of unique.values()) {
      if (!row || row.childTranscript === true || isCompressedRollout(row.file)) continue;
      if (excluded.has(normalizeFsPath(row.file))) continue;
      next.push({
        source: { sessionId: row.sessionId, file: row.file, primary: true, unsettled: true },
        agent: row.agent,
      });
    }
    if (next.length === this.offered.length) {
      const previous = new Map(this.offered.map((entry) => [entry.source.sessionId, entry]));
      if (
        next.every(({ source, agent }) => {
          const entry = previous.get(source.sessionId);
          return entry?.source.file === source.file && entry.agent === agent;
        })
      )
        return this.offered;
    }
    for (const { source } of next) this.offeredIds.add(source.sessionId);
    this.offered = next;
    this.joined = undefined;
    return next;
  }

  merged(base: readonly SessionSpendSource[]): readonly SessionSpendSource[] {
    if (!this.offered.length) return base;
    if (this.joined?.base === base) return this.joined.sources;
    const offered = new Set(this.offered.map(({ source }) => source.sessionId));
    const present = new Set<string>();
    const sources = base.map((source): SessionSpendSource => {
      if (!offered.has(source.sessionId)) return source;
      present.add(source.sessionId);
      return { ...source, unsettled: true };
    });
    for (const { source } of this.offered) {
      if (!present.has(source.sessionId)) sources.push(source);
    }
    this.joined = { base, sources };
    return sources;
  }

  settle(): void {
    this.complete = true;
    this.offeredIds.clear();
    this.reset();
  }

  reset(): void {
    this.baseline = undefined;
    this.offered = [];
    this.joined = undefined;
  }
}

// Caches spend sources by sorted session, parent, and child-listing facts.
// Input order does not affect the key. revision changes only when the resulting sources change.
export class SessionSpendSourceIndex {
  private key: string | null = null;
  private print = '';
  private held: readonly SessionSpendSource[] = [];
  private changes = 0;

  constructor(
    private readonly discover: SessionSpendDiscovery = {
      claude: discoverClaudeSessionSpendSources,
      codex: discoverCodexSessionSpendSources,
    },
  ) {}

  get revision(): number {
    return this.changes;
  }
  get sources(): readonly SessionSpendSource[] {
    return this.held;
  }

  update(
    claude: readonly SessionSpendSource[],
    claudeChildren: readonly SpendSessionFile[],
    codex: readonly SpendSessionFile[],
    codexChildren: readonly SpendChildFile[],
    directories: SubagentDirectoryReader = uncachedSubagentDirectories,
    // Each dispatched session and the session that dispatched it, as child id to parent id.
    dispatchParents: ReadonlyMap<string, string> = new Map(),
  ): readonly SessionSpendSource[] {
    const listings = new Map<string, readonly string[]>();
    const listingOf = (directory: string) => {
      const held = listings.get(directory) ?? directories.files(directory);
      listings.set(directory, held);
      return held;
    };
    const lines = [
      ...claude.map(
        (source) =>
          `c\0${source.sessionId}\0${source.file}\0${source.primary === false ? 'd' : 'm'}\0${source.nativeParentFile ?? ''}`,
      ),
      ...claudeChildren.map(
        (child) =>
          `k\0${child.sessionId}\0${child.parentSessionId ?? ''}\0${child.file}\0${listingOf(subagentDirectoryOf(child)).join('\0')}`,
      ),
      ...codex.map((session) => `s\0${session.sessionId}\0${session.file}`),
      ...codexChildren.map((child) => `x\0${child.threadId}\0${child.parentThreadId ?? ''}\0${child.file}`),
      ...[...dispatchParents].map(([child, parent]) => `d\0${child}\0${parent}`),
    ];
    const key = lines.sort().join('\n');
    if (key === this.key) {
      return this.held;
    }
    this.key = key;
    const native = [
      ...claude,
      ...this.discover.claude(
        claudeChildren,
        { files: listingOf },
        claude.filter((source) => source.primary !== false),
      ),
    ];
    const parents = new Map(
      native
        .filter((source) => source.nativeParentFile)
        .map((source) => [normalizeSpendFile(source.file), normalizeSpendFile(source.nativeParentFile!)]),
    );
    const owners = new Map(
      native
        .filter((source) => source.primary !== false)
        .map((source) => [normalizeSpendFile(source.file), source.sessionId]),
    );
    const joined = new Map(native.map((source) => [`${source.sessionId}\0${normalizeSpendFile(source.file)}`, source]));
    for (const source of native) {
      const visited = new Set([normalizeSpendFile(source.file)]);
      let parent = parents.get(normalizeSpendFile(source.file));
      while (parent && !visited.has(parent)) {
        visited.add(parent);
        const sessionId = owners.get(parent);
        const key = `${sessionId}\0${normalizeSpendFile(source.file)}`;
        if (sessionId && !joined.has(key)) joined.set(key, { ...source, sessionId, primary: false });
        parent = parents.get(parent);
      }
    }
    this.held = withDispatchedSpendSources(
      [...joined.values(), ...this.discover.codex(codex, codexChildren)],
      dispatchParents,
      new Map([
        ...claudeChildren.flatMap((child) =>
          child.parentSessionId ? [[child.sessionId, child.parentSessionId] as const] : [],
        ),
        ...codexChildren.flatMap((child) =>
          child.parentThreadId ? [[child.threadId, child.parentThreadId] as const] : [],
        ),
      ]),
    );
    const print = this.held
      .map(
        (source) =>
          `${source.sessionId}\0${source.file}\0${source.primary === false ? 'delegated' : 'main'}\0${source.dispatchedFrom ?? ''}\0${source.dispatchedVia ?? ''}\0${source.dispatchedPrimary ? 'own' : ''}\0${source.nativeParentFile ?? ''}`,
      )
      .join('\n');
    if (print !== this.print) {
      this.print = print;
      this.changes++;
    }
    return this.held;
  }
}

// Reuse normalized record keys without resolving filesystem links.
// Resolve aliases and sources absent from the record map through normalizeSpendFile.
function spendSourceKey<T>(file: string, records: ReadonlyMap<string, T>): string {
  const lexical = normalizeWorkspace(file);
  return records.has(lexical) ? lexical : normalizeSpendFile(file);
}

// Session figures include complete lifetime buckets from their own sources.
// Dispatched groups join when every waiting source clears the ledger's pending check.
// An unread source, unfinished line, unresolved ownership, or open turn holds its group while pending.
// Missing or history-limited sources join with their available records.
// Incomplete buckets contribute no usage, even after pending clears.
// awaiting receives the session id when its main or delegated usage is incomplete.
// The output flags distinguish main usage from delegated usage.
// Dispatched readiness never blocks the session's own sources.
export function sessionSpendPartsBySession(
  files: readonly SpendRecordView[],
  sources: readonly SessionSpendSource[],
  awaiting?: Set<string>,
  pending: SpendSourcePending = () => true,
  coverageBySession?: Map<string, SessionSpendCoverage>,
): Record<string, SessionSpendPart[]> {
  const records = new Map(files.map((record) => [normalizeWorkspace(record.file), record]));
  const costRecords = new Map(files.map((record) => [record.file, record]));
  const whole = ({ record }: { record: SpendRecordView | undefined }) => spendRecordWhole(record);
  // A deleted subagent stays in the total of the session that holds its transcript.
  const deleted = new Map<string, SpendRecordView[]>();
  for (const record of files) {
    if (record.missingAt === undefined || !spendRecordWhole(record)) continue;
    const parent = subagentOwner(record.file);
    if (parent === undefined) continue;
    const children = deleted.get(parent) ?? [];
    children.push(record);
    deleted.set(parent, children);
  }
  const out: Record<string, SessionSpendPart[]> = {};
  let unsettled: Set<string> | undefined;
  const bySession = groupedSpendSources(sources, records, (source) => {
    if (source.unsettled) (unsettled ??= new Set()).add(source.sessionId);
    return source.sessionId;
  });
  for (const [sessionId, groups] of bySession) {
    const found: GroupedSpendFile[] = [];
    const coverage: SessionSpendCoverage = {
      main: false,
      delegated: unsettled?.has(sessionId) ?? false,
      delegatedScopeIds: new Set(),
    };
    const missing = (file: GroupedSpendFile) => {
      if (file.primary) {
        coverage.main = true;
      } else {
        coverage.delegated = true;
        coverage.delegatedScopeIds.add(`source:${file.file}`);
      }
    };
    for (const [group, files] of groups) {
      if (!group) {
        found.push(...files);
        for (const file of files) {
          if (!whole(file)) missing(file);
        }
        continue;
      }
      const joined = readyDispatchedFiles(files, pending);
      if (joined) {
        found.push(...joined);
      } else {
        coverage.delegated = true;
      }
    }
    const listed = new Set(found.map(({ record }) => record?.file));
    for (const { record } of [...found]) {
      for (const child of deleted.get(record?.file ?? '') ?? []) {
        if (listed.has(child.file)) continue;
        listed.add(child.file);
        found.push({ file: child.file, record: child, primary: false });
      }
    }
    // Exclude incomplete buckets from lifetime parts and mark their coverage incomplete.
    // Their counters do not establish a lower bound.
    for (const file of found) {
      for (const part of spendPartsOf([file])) {
        if (!part.bucket.incomplete) continue;
        if (part.role === 'main') coverage.main = true;
        else {
          coverage.delegated = true;
          if (part.scopeId) coverage.delegatedScopeIds.add(part.scopeId);
        }
      }
    }
    if (coverage.main || coverage.delegated) {
      awaiting?.add(sessionId);
    }
    coverageBySession?.set(sessionId, coverage);
    const supplements = found.flatMap(({ record, primary }) =>
      matchingCostSupplement(record?.costStateSupplement, costRecords)
        ? record.costStateSupplement.lifetime.map((bucket) => ({
            bucket,
            role: primary ? ('main' as const) : ('delegated' as const),
            ...(!primary ? { scopeId: `source:${normalizeWorkspace(record.file)}` } : {}),
          }))
        : [],
    );
    out[sessionId] = [...spendPartsOf(found).filter((part) => !part.bucket.incomplete), ...supplements];
  }
  return out;
}

// Lifetime usage a dispatched session contributes to an ancestor.
// parts groups ready usage by dispatchedFrom. short marks a group still awaiting ledger work.
// own identifies the dispatchedVia session's primary source when its group is ready.
export interface DispatchedSpendContribution {
  parts: Record<string, SessionSpendPart[]>;
  short: boolean;
  own?: { file: string; record: SpendRecordView | undefined; parts: SessionSpendPart[] };
}

// Group contributions by receiving session and dispatchedVia.
// Use readyDispatchedFiles for the same admission decision as sessionSpendPartsBySession.
export function dispatchedSpendPartsBySession(
  files: readonly SpendRecordView[],
  sources: readonly SessionSpendSource[],
  pending: SpendSourcePending = () => true,
): Record<string, Record<string, DispatchedSpendContribution>> {
  const records = new Map(files.map((record) => [normalizeWorkspace(record.file), record]));
  const out: Record<string, Record<string, DispatchedSpendContribution>> = {};
  const via = sources.filter((source) => source.dispatchedVia !== undefined);
  const owners = new Map<string, { sessionId: string; via: string }>();
  const primaries = new Set<string>();
  for (const source of via) {
    owners.set(`${source.sessionId}\0${source.dispatchedVia}`, {
      sessionId: source.sessionId,
      via: source.dispatchedVia!,
    });
    if (source.dispatchedPrimary && source.dispatchedFrom === source.dispatchedVia) {
      primaries.add(`${source.sessionId}\0${source.dispatchedVia}\0${spendSourceKey(source.file, records)}`);
    }
  }
  for (const [key, groups] of groupedSpendSources(
    via,
    records,
    (source) => `${source.sessionId}\0${source.dispatchedVia}`,
  )) {
    const owner = owners.get(key)!;
    const contribution: DispatchedSpendContribution = { parts: {}, short: false };
    for (const [group, files] of groups) {
      const joined = readyDispatchedFiles(files, pending);
      if (!joined) {
        contribution.short = true;
        continue;
      }
      const own = group === owner.via ? files.find((file) => primaries.has(`${key}\0${file.file}`)) : undefined;
      const ownParts = own ? spendPartsOf([own]) : [];
      contribution.parts[group] = [...ownParts, ...spendPartsOf(joined.filter((file) => file !== own))];
      if (own) {
        contribution.own = { file: own.file, record: own.record, parts: ownParts };
      }
    }
    (out[owner.sessionId] ??= {})[owner.via] = contribution;
  }
  return out;
}

interface GroupedSpendFile {
  file: string;
  record: SpendRecordView | undefined;
  primary: boolean;
}

// Group sources by keyOf, then dispatchedFrom, using an empty key for the session's own sources.
// Resolve each file's record key and combine its primary flags.
function groupedSpendSources(
  sources: readonly SessionSpendSource[],
  records: ReadonlyMap<string, SpendRecordView>,
  keyOf: (source: SessionSpendSource) => string,
): Map<string, Map<string, GroupedSpendFile[]>> {
  const byKey = new Map<string, Map<string, Map<string, boolean>>>();
  for (const source of sources) {
    const key = keyOf(source);
    const groups = byKey.get(key) ?? new Map<string, Map<string, boolean>>();
    const group = source.dispatchedFrom ?? '';
    const held = groups.get(group) ?? new Map<string, boolean>();
    const file = spendSourceKey(source.file, records);
    held.set(file, (held.get(file) ?? false) || source.primary !== false);
    groups.set(group, held);
    byKey.set(key, groups);
  }
  return new Map(
    [...byKey].map(([key, groups]) => [
      key,
      new Map(
        [...groups].map(([group, held]) => [
          group,
          [...held].map(([file, primary]) => ({ file, record: records.get(file), primary })),
        ]),
      ),
    ]),
  );
}

// Return recorded files when no source awaits pending ledger work.
// Return null while any source waits, including unfinished lines, unresolved ownership, or an open turn.
// Sources without records wait only while pending includes them.
function readyDispatchedFiles(
  files: readonly GroupedSpendFile[],
  pending: SpendSourcePending,
): GroupedSpendFile[] | null {
  return files.some(({ file, record }) => spendRecordAwaitsLedger(record) && pending(file, record))
    ? null
    : files.filter((file) => file.record);
}

function spendPartsOf(found: readonly GroupedSpendFile[]): SessionSpendPart[] {
  return found.flatMap(({ record, primary }) =>
    (record?.lifetimeBuckets ?? []).map((bucket) => {
      const role = primary && !bucket.linkedSessionId && !bucket.linkedInvocationId ? 'main' : 'delegated';
      const agentName = role === 'delegated' && !primary ? spendAgentName(record) : null;
      return {
        bucket,
        role,
        ...(agentName ? { agentName } : {}),
        ...(role === 'delegated'
          ? {
              scopeId: bucket.linkedInvocationId
                ? `invocation:${bucket.linkedInvocationId}`
                : bucket.linkedSessionId
                  ? `session:${bucket.linkedSessionId}`
                  : `source:${normalizeWorkspace(record!.file)}`,
            }
          : {}),
      };
    }),
  );
}

export function sessionSpendBySession(
  files: readonly SpendRecordView[],
  sources: readonly SessionSpendSource[],
): Record<string, ProjectUsageBucket[]> {
  return Object.fromEntries(
    Object.entries(sessionSpendPartsBySession(files, sources)).map(([sessionId, parts]) => [
      sessionId,
      parts.map((part) => part.bucket),
    ]),
  );
}

// Lifetime turn counts, compaction counts, and first-start to last-end timestamps from one primary source.
// Publish only complete sources with no unfinished line and a nonnegative safe-integer turn count.
export interface SessionTurnStats {
  turnCount: number;
  compactionCount: number | null;
  firstTurnAt: number | null;
  lastTurnAt: number | null;
}

export function sessionTurnStatsBySession(
  files: readonly SpendRecordView[],
  sources: readonly SessionSpendSource[],
): Record<string, SessionTurnStats> {
  const records = new Map(files.map((record) => [normalizeWorkspace(record.file), record]));
  const primaryBySession = new Map<string, Set<string>>();
  for (const source of sources) {
    if (source.primary !== true) {
      continue;
    }
    const held = primaryBySession.get(source.sessionId) ?? new Set<string>();
    held.add(spendSourceKey(source.file, records));
    primaryBySession.set(source.sessionId, held);
  }
  const out: Record<string, SessionTurnStats> = {};
  for (const [sessionId, primaryFiles] of primaryBySession) {
    if (primaryFiles.size !== 1) {
      continue;
    }
    const record = records.get([...primaryFiles][0]);
    if (
      !record ||
      record.complete === false ||
      Boolean(record.trailingBytes || record.trailing) ||
      !Number.isSafeInteger(record.turnCount) ||
      (record.turnCount ?? -1) < 0
    ) {
      continue;
    }
    out[sessionId] = {
      turnCount: record.turnCount as number,
      compactionCount:
        Number.isSafeInteger(record.compactionCount) && (record.compactionCount as number) >= 0
          ? (record.compactionCount as number)
          : null,
      firstTurnAt: typeof record.firstTurnAt === 'number' ? record.firstTurnAt : null,
      lastTurnAt: typeof record.lastTurnAt === 'number' ? record.lastTurnAt : null,
    };
  }
  return out;
}

// Cache-expiry facts include distinct native children. Compactions remain primary-source facts.
// Missing or ambiguous primary evidence withholds both projections.
export interface SessionCacheFacts {
  expiry: CacheExpiryFacts;
  compactions: CompactionFact[];
}

export interface NativeChildCacheFacts {
  source: string;
  childId?: string;
  revision: SpendRecordView;
  facts: CacheExpiryFacts;
  endedAt: number | null;
  outcome: TurnOutcome | null;
}

export function sessionCacheFactsBySession(
  files: readonly SpendRecordView[],
  sources: readonly SessionSpendSource[],
): Record<string, SessionCacheFacts> {
  const records = new Map(files.map((record) => [normalizeWorkspace(record.file), record]));
  const primaryBySession = new Map<string, Set<string>>();
  for (const source of sources) {
    if (source.primary !== true) {
      continue;
    }
    const held = primaryBySession.get(source.sessionId) ?? new Set<string>();
    held.add(spendSourceKey(source.file, records));
    primaryBySession.set(source.sessionId, held);
  }
  const out: Record<string, SessionCacheFacts> = {};
  for (const [sessionId, primaryFiles] of primaryBySession) {
    if (primaryFiles.size !== 1) {
      continue;
    }
    const record = records.get([...primaryFiles][0]);
    if (
      !record ||
      record.missingAt !== undefined ||
      !spendParserCurrent(record.parserKind, record.parserGeneration) ||
      record.complete === false ||
      Boolean(record.trailingBytes || record.trailing) ||
      !record.cacheExpiry
    ) {
      continue;
    }
    out[sessionId] = {
      expiry: record.cacheExpiry.facts,
      compactions: record.cacheExpiry.compactions,
    };
    const childSources: NativeChildCacheFacts[] = [];
    const seen = new Set(primaryFiles);
    let incompleteSources = 0;
    for (const source of sources) {
      if (source.sessionId !== sessionId || source.primary !== false || source.dispatchedFrom !== undefined) continue;
      const key = spendSourceKey(source.file, records);
      if (seen.has(key)) continue;
      seen.add(key);
      const child = records.get(key);
      if (
        !child ||
        child.missingAt !== undefined ||
        child.complete === false ||
        child.trailingBytes ||
        child.trailing ||
        !spendParserCurrent(child.parserKind, child.parserGeneration) ||
        !child.cacheExpiry
      ) {
        incompleteSources++;
        continue;
      }
      childSources.push({
        source: key,
        childId:
          child.parserKind === 'codex'
            ? openingSessionIdOf(child)
            : path
                .basename(key)
                .replace(/^agent-/, '')
                .replace(/\.jsonl$/, ''),
        revision: child,
        facts: child.cacheExpiry.facts,
        endedAt: Math.max(child.lastTurnAt ?? 0, child.cacheExpiry.carry?.timestamp ?? 0) || null,
        outcome: child.outcome ?? null,
      });
    }
    const main = record.cacheExpiry.facts;
    const combined = combineCacheExpirySummaries(
      [main, ...childSources.map((child) => child.facts)].map((facts) => ({
        ...facts,
        longestGap: facts.longestGapMs,
      })),
    );
    out[sessionId].expiry = {
      ...main,
      counts: combined.counts,
      longestGapMs: combined.longestGap,
      excluded: combined.excluded,
      unavailable: combined.unavailable,
      childSources,
      incompleteSources,
    };
  }
  return out;
}

export interface SessionRailFacts {
  newestTurnStartedAt: number | null;
  outcome: TurnOutcome | null;
}

export function sessionRailFactsBySession(
  files: Record<string, SpendRecordView>,
  sources: readonly SessionSpendSource[],
): Record<string, SessionRailFacts> {
  const records = new Map(Object.values(files).map((record) => [normalizeWorkspace(record.file), record]));
  const primaryBySession = new Map<string, Set<string>>();
  for (const source of sources) {
    if (source.primary !== true) {
      continue;
    }
    const held = primaryBySession.get(source.sessionId) ?? new Set<string>();
    held.add(spendSourceKey(source.file, records));
    primaryBySession.set(source.sessionId, held);
  }
  const out: Record<string, SessionRailFacts> = {};
  for (const [sessionId, primaryFiles] of primaryBySession) {
    if (primaryFiles.size !== 1) {
      continue;
    }
    const record = records.get([...primaryFiles][0]);
    if (
      !record ||
      record.complete === false ||
      Boolean(record.trailingBytes || record.trailing) ||
      !readyTimestamp(record.newestTurnStartedAt) ||
      !readyOutcome(record.outcome)
    ) {
      continue;
    }
    out[sessionId] = {
      newestTurnStartedAt: record.newestTurnStartedAt ?? null,
      outcome: record.outcome ? { ...record.outcome } : null,
    };
  }
  return out;
}

// Successful evidence survives accounting-only copies of the same physical revision.
export class SpendCoverage {
  private checks = new Map<string, number>();
  private latest = new Map<string, string>();
  private displayed = { heap: [] as { key: string; at: number }[], positions: new Map<string, number>() };
  private preparing: typeof this.displayed | null = null;
  private members = new Set<string>();
  private pending = new Set<string>();
  private membership = 0;
  private displayedMembership = 0;
  private published = 0;
  private needsPublication = false;
  discoveryAt: number | null = null;

  get publishedMembership(): number {
    return this.published;
  }

  private key(record: SpendFileIndex): string {
    return JSON.stringify([record.file, record.sourceIdentity, record.size, record.mtimeMs, record.missingAt]);
  }

  get(record: SpendFileIndex): number | undefined {
    const key = this.key(record);
    const position = this.displayed.positions.get(key);
    const displayed = position === undefined ? undefined : this.displayed.heap[position].at;
    return this.checks.get(key) ?? (displayed === -Infinity ? undefined : displayed);
  }

  set(record: SpendFileIndex, at: number): void {
    const key = this.key(record);
    this.latest.set(record.file, key);
    this.checks.set(key, at);
    for (const index of [this.displayed, this.preparing]) {
      if (index?.positions.has(key)) this.update(index, key, at);
    }
  }

  discover(files: Iterable<string>, at: number): void {
    const members = new Set(files);
    if (members.size !== this.members.size || [...members].some((file) => !this.members.has(file))) {
      this.membership++;
      for (const file of members) if (!this.members.has(file)) this.pending.add(file);
      for (const file of this.pending) if (!members.has(file)) this.pending.delete(file);
      this.members = members;
    }
    this.discoveryAt = at;
  }

  account(file: string, omitted = false): void {
    if (this.pending.delete(file) && !omitted) this.needsPublication = true;
    if (!this.pending.size && !this.needsPublication) {
      this.published = this.membership;
      this.displayedMembership = this.membership;
    }
  }

  publish(): void {
    if (!this.pending.size) this.published = this.membership;
  }

  *prepare(
    files: readonly SpendFileIndex[],
    isVisible = () => true,
    buildMembership = this.published,
  ): Generator<void> {
    const membership = this.published;
    const index: typeof this.displayed = { heap: [], positions: new Map() };
    this.preparing = index;
    for (const record of files) {
      this.update(index, this.key(record), this.get(record) ?? -Infinity);
      yield;
    }
    let visible = isVisible();
    if (visible) {
      const retained = new Set<string>();
      const removedFiles: string[] = [];
      for (const [file, key] of this.latest) {
        if (this.members.has(file) || index.positions.has(key)) retained.add(key);
        else removedFiles.push(file);
        yield;
      }
      const removedChecks: { file: string; key: string }[] = [];
      for (const key of this.checks.keys()) {
        if (!index.positions.has(key) && !retained.has(key)) {
          const [file] = JSON.parse(key) as [string];
          removedChecks.push({ file, key });
        }
        yield;
      }
      // Apply removals together. The list or evidence can change between steps.
      visible = isVisible();
      if (visible) {
        for (const file of removedFiles) {
          const key = this.latest.get(file);
          if (key && !this.members.has(file) && !index.positions.has(key)) this.latest.delete(file);
        }
        for (const { file, key } of removedChecks) {
          if (this.latest.get(file) !== key) this.checks.delete(key);
        }
        if (!this.pending.size) {
          this.displayedMembership = membership;
          if (membership === this.membership) this.needsPublication = false;
        }
      }
    }
    if (!visible) {
      this.displayedMembership = Math.max(this.displayedMembership, buildMembership);
      if (buildMembership === this.membership) this.needsPublication = false;
    }
    this.displayed = index;
    this.preparing = null;
  }

  oldest(previous: number | null): number | null {
    if (this.displayedMembership !== this.membership) return previous;
    const at = Math.min(this.discoveryAt ?? -Infinity, this.displayed.heap[0]?.at ?? Infinity);
    return Number.isFinite(at) ? at : null;
  }

  private update(index: typeof this.displayed, key: string, at: number): void {
    let position: number = index.positions.get(key) ?? index.heap.length;
    if (position === index.heap.length) {
      index.heap.push({ key, at });
      index.positions.set(key, position);
    } else index.heap[position].at = at;
    const swap = (a: number, b: number): void => {
      [index.heap[a], index.heap[b]] = [index.heap[b], index.heap[a]];
      index.positions.set(index.heap[a].key, a);
      index.positions.set(index.heap[b].key, b);
    };
    while (position > 0) {
      const parent = (position - 1) >>> 1;
      if (index.heap[parent].at <= index.heap[position].at) break;
      swap(parent, position);
      position = parent;
    }
    for (;;) {
      const left = position * 2 + 1;
      if (left >= index.heap.length) break;
      const right = left + 1;
      const child = right < index.heap.length && index.heap[right].at < index.heap[left].at ? right : left;
      if (index.heap[position].at <= index.heap[child].at) break;
      swap(position, child);
      position = child;
    }
  }
}

// One compressed rollout in the display join. `spend` is its spend record, and `complete` says the record covers the
// whole body as Codex wrote it.
export interface CompressedSpendCandidate {
  pairKey: string;
  threadId: string | null;
  spend: SpendRecordView | null;
  complete: boolean;
}

// The total a record covers: priced dollars first, then its request count. Records of one thread cover prefixes of one
// byte stream, so the larger total covers the most bytes.
export function spendRecordTotal(
  record: SpendRecordView,
  quotedAt = Date.now(),
): { dollars: number; requests: number } {
  const buckets = record.lifetimeBuckets ?? record.buckets;
  let dollars = 0;
  let requests = 0;
  for (const bucket of buckets) {
    dollars += publicProjectSpendPrice(bucket, [], quotedAt)?.dollars ?? 0;
    requests += bucket.requests;
  }
  return { dollars, requests };
}

function spendTotalCompare(left: SpendRecordView, right: SpendRecordView, quotedAt = Date.now()): number {
  const a = spendRecordTotal(left, quotedAt);
  const b = spendRecordTotal(right, quotedAt);
  return a.dollars - b.dollars || a.requests - b.requests;
}

// A marked derivation never replaces a higher total. The entry keeps the higher spend record and takes the mark.
export function keepHigherSpend<Record extends SpendRecordView>(
  previous: Record | undefined,
  next: Record | undefined,
): Record | undefined {
  if (!previous || !next) return next ?? previous;
  return spendTotalCompare(previous, next) > 0 ? previous : next;
}

// For a thread with a compressed entry the session shows the largest total among its complete records. A plain record
// joins an entry by a canonical path equal to the entry's pair key, or else by the session id of its opening. Other
// records pass through. The pick reads the ledger and never enters it.
export function compressedSpendDisplayFiles(
  files: readonly SpendRecordView[],
  candidates: readonly CompressedSpendCandidate[],
  sessionIdOf: (file: string) => string | null,
  quotedAt = Date.now(),
): readonly SpendRecordView[] {
  if (!candidates.length) return files;
  // One thread is one group, whichever paths its compressed entries and plain records have.
  const groupKey = (candidate: CompressedSpendCandidate) => candidate.threadId ?? `pair:${candidate.pairKey}`;
  const groups = new Map<string, { entries: CompressedSpendCandidate[]; plain: SpendRecordView[] }>();
  const byPair = new Map<string, string>();
  for (const candidate of candidates) {
    const key = groupKey(candidate);
    const group = groups.get(key);
    if (group) group.entries.push(candidate);
    else groups.set(key, { entries: [candidate], plain: [] });
    byPair.set(candidate.pairKey, key);
  }
  const out: SpendRecordView[] = [];
  for (const record of files) {
    const sessionId = sessionIdOf(record.file);
    const key = byPair.get(canonicalPath(record.file)) ?? (sessionId && groups.has(sessionId) ? sessionId : undefined);
    if (key === undefined) out.push(record);
    else groups.get(key)!.plain.push(record);
  }
  for (const { entries, plain } of groups.values()) {
    const complete = plain.filter((record) => record.complete !== false);
    for (const entry of entries) if (entry.spend && entry.complete) complete.push(entry.spend);
    // No complete record yet, so the thread counts its plain records.
    if (!complete.length) {
      out.push(...plain);
      continue;
    }
    out.push(complete.reduce((best, record) => (spendTotalCompare(record, best, quotedAt) > 0 ? record : best)));
  }
  return out;
}

export function projectSpendDisplayFiles(
  indexing: boolean,
  resumable: readonly SpendFileIndex[],
  complete: readonly SpendFileIndex[],
): readonly SpendFileIndex[] {
  return indexing ? complete : resumable;
}

export function completeProjectSpendDisplayFiles(
  current: readonly SpendFileIndex[],
  previous: readonly SpendFileIndex[],
): SpendFileIndex[] {
  const fallback = new Map(previous.map((record) => [record.file, record]));
  // A moved transcript counts at its new path alone.
  const present = new Set(current.filter((record) => !record.missingAt).map((record) => path.basename(record.file)));
  return current.flatMap((record) => {
    if (record.complete !== false) return [record];
    // Only the copy can give an unfinished missing record without daily buckets a figure.
    if (record.missingAt && !record.buckets.length && present.has(path.basename(record.file))) return [];
    const complete = fallback.get(record.file);
    return complete ? [complete] : [];
  });
}

export function sessionLifetimeDisplayFiles(
  _indexing: boolean,
  resumable: readonly SpendFileIndex[],
  complete: readonly SpendFileIndex[],
): readonly SpendFileIndex[] {
  const fallback = new Map(complete.map((record) => [record.file, record]));
  return resumable.map((record) => (record.complete === false ? (fallback.get(record.file) ?? record) : record));
}
