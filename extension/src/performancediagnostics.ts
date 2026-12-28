import * as path from 'node:path';
import { promises as nodeFiles } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  monitorEventLoopDelay,
  performance,
  PerformanceObserver,
  constants as perfConstants,
  type IntervalHistogram,
} from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';

import { ARC_IDENTITY } from './identity';

export const PERFORMANCE_DIAGNOSTICS_SCHEMA_VERSION = 6;

const MESSAGE_BYTE_BUDGETS: Readonly<Record<string, number>> = {
  render: 250_000,
  rail: 1_100_000,
  // A full query context lists every scoped session.
  queryContext: 1_100_000,
};

export interface OperationCounts {
  count: number;
  totalDurationMs: number;
  maximumDurationMs: number;
  lastDurationMs: number;
}

export interface MessageCounts {
  count: number;
  serializedBytes: number;
  maximumSerializedBytes: number;
  unavailableByteCount: number;
}

export interface WatcherOperation {
  id: number;
  reason: string;
  eventCount: number;
  distinctPathCount: number;
  waitMs: number;
  maximumWaitFired: boolean;
  decision: 'broad' | 'targeted' | 'backstopOnly';
  // Why a broad decision walked. Empty for a targeted decision.
  broadReasons: string[];
  durationMs: number;
}

// Decisions since activation. A broad decision with two causes counts under both causes and once as broad.
// `unknownPathShapes` and `unknownPathExtensions` count each path that decided `unknownPath`, so a decision with two
// such paths counts twice in each. Neither keeps the path. `walkListedPaths` counts each path that a targeted decision
// admitted because the last walk listed it and the held catalog did not. `backstopOnly` counts the batches that started no
// refresh and left their walk to the poll, and `backstopOnlyPaths` counts their paths.
export interface WatcherDecisionCounts {
  targeted: number;
  broad: number;
  backstopOnly: number;
  walkListedPaths: number;
  backstopOnlyPaths: number;
  broadReasons: Record<string, number>;
  unknownPathShapes: Record<string, number>;
  unknownPathExtensions: Record<string, number>;
}

// Row-carrying posts of one message kind, split by whether the panel received a snapshot or a delta.
export interface RowPostCounts {
  whole: MessageCounts;
  delta: MessageCounts;
  wholeReasons: Record<string, number>;
  // Rows described by the last post to any panel, and rows carried across every post.
  rowsHeld: number;
  rowsSent: number;
}

// What one row-carrying post encoded. The sender supplies it, so the counter measures nothing itself.
export interface RowPostEncoding {
  whole: boolean;
  reason: string | null;
  rowsHeld: number;
  rowsSent: number;
}

// One ledger save. `durationMs` is its wall time. `hostMs` adds the time of its slices on the host thread, and
// `sliceMaxMs` holds the longest slice. The synchronous write of the shutdown has no slices: its `hostMs` is its wall time
// and its `sliceMaxMs` is 0. `bytes` counts the bytes that its completed file writes wrote, also when the save failed.
// `aborted` is true when the save stopped before its rename without a failure, by a stop of the save queue or a refusal
// of the partition check.
export interface LedgerSaveOperation {
  id: number;
  reason: 'quiet' | 'maximum' | 'flush' | 'retry';
  durationMs: number;
  succeeded: boolean;
  bytes: number;
  hostMs: number;
  sliceMaxMs: number;
  aborted: boolean;
}

export interface SelectionTiming {
  id: number;
  sessionId: string;
  window: 'held' | 'read';
  stamps: Partial<
    Record<
      | 'selection:hostArrived'
      | 'selection:renderPosted'
      | 'selection:renderReceived'
      | 'selection:painted'
      | 'selection:replyArrived',
      number
    >
  >;
  reason: string | null;
}

function selectionSnapshot(timing: SelectionTiming) {
  const stamps = { ...timing.stamps };
  const span = (from: keyof typeof stamps, to: keyof typeof stamps) => {
    const start = stamps[from];
    const end = stamps[to];
    return start === undefined || end === undefined ? null : end - start;
  };
  const replyWait = span('selection:renderPosted', 'selection:replyArrived');
  const webviewWork = span('selection:renderReceived', 'selection:painted');
  return {
    ...timing,
    stamps,
    spans: {
      'selection:hostMs': span('selection:hostArrived', 'selection:renderPosted'),
      'selection:transportMs': span('selection:renderPosted', 'selection:renderReceived'),
      'selection:renderMs': span('selection:renderReceived', 'selection:painted'),
      'selection:totalMs': span('selection:hostArrived', 'selection:replyArrived'),
      'selection:roundTripMs': replyWait === null || webviewWork === null ? null : replyWait - webviewWork,
      'selection:hostToPaintMs': span('selection:hostArrived', 'selection:painted'),
    },
  };
}

export interface PerformanceCounterSnapshot {
  discovery: import('./progressiveworker').DiscoveryCharges & {
    continuations: number;
    publications: number;
    partialPublications: number;
    discoveryAborts: number;
    discoveryRequests: number;
    discoveryRequestPostMs: number;
    discoveryRequestJsonBytes: number;
    discoveryRequestReferenceSeeds: number;
    discoveryReplies: number;
    discoveryReplyJsonBytes: number;
    discoveryRoundTripMs: number;
    discoveryReplyGaps: number;
    discoveryReplyGapMs: number;
  };
  sourceId: string;
  startedAt: string;
  captureCount: number;
  refreshes: Record<string, OperationCounts>;
  refreshStages: Record<RefreshStage, number>;
  messages: Record<string, MessageCounts>;
  panelPosts: Record<string, Record<string, MessageCounts>>;
  panelMessages: Record<string, OperationCounts>;
  panelReplies: Record<string, Record<string, OperationCounts>>;
  selections: ReturnType<typeof selectionSnapshot>[];
  watcherOperationCount: number;
  watcherDecisions: WatcherDecisionCounts;
  rowPosts: Record<string, RowPostCounts>;
  rowsGapCount: number;
  // Named host operations since activation, by count. Each name is one derivation or file check the host repeats.
  work: Record<string, number>;
  // Named host values that their producer replaces. A gauge is absent until its producer sets it.
  gauges: Record<string, number>;
  // The event loop delay of the extension host since the counters started. It is null before the first sample.
  loopDelay: { maxMs: number; p99Ms: number } | null;
  // The largest late ticks of the loop delay timer, in time order.
  largestLoopDelays: LoopDelayRecord[];
  // The longest named host steps, in the order they ended.
  largestHostSteps: HostStepRecord[];
  // The longest garbage collection pauses, in the order the observer reported them.
  largestGcPauses: GcPauseRecord[];
  // True when the garbage collection observer registered. Without it, an empty `largestGcPauses` proves nothing.
  gcObserved: boolean;
  ledgerSaveCount: number;
  lastWatcherOperation: WatcherOperation | null;
  lastLedgerSave: LedgerSaveOperation | null;
  startup?: StartupCounts;
  // Dispatched spend by root session ID, summed over complete discovery replies. The roots with the most bytes keep
  // their own record, and `other` sums the rest with their count, so the snapshot stays within a fixed size.
  dispatchRoots: Record<string, DispatchRootRecord>;
}

type DispatchRootCharges = import('./progressiveworker').DispatchRootCharges;
export type DispatchRootRecord =
  | DispatchRootCharges
  | (Omit<DispatchRootCharges, 'agent' | 'size'> & { roots: number });
export const DISPATCH_ROOT_RECORDS = 20;

export type StartupMilestone = 'shellReady' | 'catalogReady' | 'railReady' | 'firstCard' | 'completeRender';

export function acknowledgementDelayMs(
  paintedAt: number | undefined,
  arrivedAt: number,
  panelAge: number | null,
  remote: boolean,
): number | null {
  if (remote || paintedAt === undefined || panelAge === null || !Number.isFinite(panelAge)) return null;
  const delay = arrivedAt - paintedAt;
  return Number.isFinite(delay) && delay >= 0 && delay <= panelAge ? delay : null;
}

// The stages that split a milestone. They reach the same route as a milestone and carry no threshold.
export type StartupStage =
  | StartupMilestone
  | 'coldPassEnumerated'
  | 'coldPassPrimed'
  | 'metadataPrepared'
  | 'firstRenderPosted'
  | 'railPaintArrived';

// The stages that the startup history records and the counters copy from it.
export const STARTUP_HISTORY_STAGES = [
  'activation',
  'panelRevived',
  'panelOpened',
  'providerConstructed',
  'sweepEnded',
] as const;
export type StartupHistoryStage = (typeof STARTUP_HISTORY_STAGES)[number];

// The points after the stages at which the host thread reads its heap: the end of the first compressed facts load that
// completed, and the first load that failed. `settled` is the reading `STARTUP_SETTLED_MS` after the first
// `completeRender`, and `peak` is the highest reading of the loop delay timer.
export type StartupHeapPoint = 'compressedLoaded' | 'compressedLoadFailed' | 'settled' | 'peak';

// The readings `STARTUP_SETTLED_MS` after the first `completeRender`, on the clock of the startup stages. Sizes are MiB,
// and an absent reading is null.
export interface StartupSettled {
  atMs: number;
  sessionsAtCompleteRender: number | null;
  sessions: number | null;
  hostHeapLimitMiB: number | null;
  workerHeapMiB: number | null;
  workerHeapLimitMiB: number | null;
  workerHeapAgeMs: number | null;
}

// What the owner of the counters reads for the settled readings: the sessions of the session list, and the newest heap
// reading of the worker with its age.
export interface StartupSettledSource {
  sessions: number;
  worker: {
    observed: { heapUsed: number; heapLimit: number } | null;
    ageSinceReceiptMs: number | null;
  } | null;
}

// The settled readings follow the first `completeRender` by this time.
export const STARTUP_SETTLED_MS = 60_000;

// Stage times in milliseconds after the start of the extension host process. `sweepMs` is the duration of the snapshot
// sweep that ends at `sweepEnded`. `heapMiB` holds the used heap of the host thread in MiB, read once at the first
// occurrence of each stage and of each heap point. `heapPeakAtMs` is the time of the `peak` reading.
export interface StartupCounts {
  id: number;
  milestones: Partial<Record<StartupStage | StartupHistoryStage, number>>;
  sweepMs?: number;
  heapMiB?: Partial<Record<StartupStage | StartupHistoryStage | StartupHeapPoint, number>>;
  heapPeakAtMs?: number;
  settled?: StartupSettled;
}

// One late tick of the loop delay timer. `atMs` uses the clock of the startup stages. `afterStage` names the stage with the
// latest time at or before `atMs` when the snapshot is built. `endedDuring` names the reasons of panel host refreshes that
// ended after the tick was due and before it fired. `inProgress` names the reasons of refreshes still in progress when it
// fired.
// `steps` gives the longest host steps that ended while the tick was overdue, in the order they ended.
// CPU and loop measurements span the samples of consecutive ticks. The first samples come from counter construction.
// `cpuMs` gives the processor time of the process.
// `rssMb` gives the resident memory of the process when the tick fires.
// `heapUsedMb` gives the used JavaScript heap of the host thread when the tick fires.
// `loopActiveMs` and `loopIdleMs` give the active and idle time of the host event loop, or null if either sample is missing.
// `hostCpuMs` gives the processor time of the host thread alone, or null if either thread CPU sample is missing.
// `stepCount` and `stepTotalMs` give the count and summed duration of every host step that ended while the tick was
// overdue. A nested step counts on its own and inside its outer step.
// `stepNames` gives the names with the largest summed duration of those steps, with their counts.
// `gcMs` and `gcCount` sum the garbage collection pauses that started from the previous tick to this tick.
// `workerWaitMaxMs` and `workerWaitKind` give the longest wait of a worker message that arrived while the tick was overdue,
// or null.
export interface LoopDelayRecord {
  atMs: number;
  delayMs: number;
  afterStage: string | null;
  endedDuring: string[];
  inProgress: string[];
  steps: LoopDelayStep[];
  cpuMs: number;
  rssMb: number;
  heapUsedMb: number;
  loopActiveMs: number | null;
  loopIdleMs: number | null;
  hostCpuMs: number | null;
  stepCount: number;
  stepTotalMs: number;
  stepNames: LoopDelayStepName[];
  gcMs: number;
  gcCount: number;
  workerWaitMaxMs: number | null;
  workerWaitKind: string | null;
}

// A host step that ended while a tick was overdue.
export interface LoopDelayStep {
  name: string;
  durationMs: number;
}

// The count and summed duration of the steps of one name that ended while a tick was overdue.
export interface LoopDelayStepName {
  name: string;
  count: number;
  totalMs: number;
}

// One named synchronous step of the host thread. `startMs` uses the clock of the startup stages.
export interface HostStepRecord {
  name: string;
  startMs: number;
  durationMs: number;
}

export type GcPauseKind = 'minor' | 'major' | 'incremental' | 'weakcb' | 'unknown';

// One garbage collection pause of the host thread. `startMs` uses the clock of the startup stages.
export interface GcPauseRecord {
  startMs: number;
  durationMs: number;
  kind: GcPauseKind;
}

// The process readings of the counters. Tests inject their own.
export interface HostSamplers {
  // Processor time of the whole process in microseconds, as `process.cpuUsage()` gives it.
  cpuUsage(): { user: number; system: number };
  // Bytes, as `process.memoryUsage()` gives them.
  memory(): { rss: number; heapUsed: number };
  // Starts to report garbage collection pauses and returns the call that stops it, or null when it cannot start.
  observeGc(record: (pause: GcPauseRecord) => void): (() => void) | null;
  // Processor time of the host thread alone in microseconds, as `process.threadCpuUsage()` gives it, or null when the
  // runtime has no such reading.
  threadCpuUsage(): { user: number; system: number } | null;
  // Idle and active time of the host event loop in milliseconds since the loop started, or null without a reading.
  eventLoopUtilization(): { idle: number; active: number } | null;
  // Used heap bytes of the host thread, as `used_heap_size` of the V8 heap statistics gives them.
  heapUsed?(): number;
  // The heap limit of the host thread in bytes, as `heap_size_limit` of the V8 heap statistics gives it.
  heapLimit?(): number;
}

// The parts of an event loop delay histogram that the counters use.
export type LoopDelayHistogram = Pick<IntervalHistogram, 'enable' | 'disable' | 'count' | 'max' | 'percentile'>;

// The sample period of the event loop delay monitor of a cost load.
const COST_LOAD_SAMPLE_MS = 10;

// A cost load from the start of its ledger read. `turnMs` is the length of the turn that read the ledger, or null in
// it.
interface CostLoad {
  startedAt: number;
  turnMs: number | null;
  posted: boolean;
  delay: LoopDelayHistogram;
  timer: ReturnType<typeof setTimeout> | null;
}

// The timer ticks once a second. A tick more than one second past its due time keeps its delay. The five largest stay.
// Each reason list of a kept delay holds at most `LOOP_DELAY_REASONS` distinct names, in order of first occurrence.
export const LOOP_DELAY_PERIOD_MS = 1000;
export const LOOP_DELAY_FLOOR_MS = 1000;
export const LOOP_DELAY_KEPT = 5;
export const LOOP_DELAY_REASONS = 8;
// A late tick keeps at most this many of the longest host steps that ended while it was overdue.
export const LOOP_DELAY_STEPS = 4;
// A late tick sums at most this many step names, and the steps of further names under `other`.
export const LOOP_DELAY_STEP_NAMES = 32;
export const HOST_STEP_FLOOR_MS = 500;
// A process start enters `largestHostSteps` at a lower floor, because a start of 100 ms already holds the host thread.
export const PROCESS_START_STEP_FLOOR_MS = 100;
export const HOST_STEPS_KEPT = 10;
export const GC_PAUSE_FLOOR_MS = 100;
const MAJOR_GC_HEAP_MAX_AGE_MS = 50;
export const GC_PAUSES_KEPT = 5;

export function gcPauseKind(kind: number | undefined): GcPauseKind {
  switch (kind) {
    case perfConstants.NODE_PERFORMANCE_GC_MINOR:
      return 'minor';
    case perfConstants.NODE_PERFORMANCE_GC_MAJOR:
      return 'major';
    case perfConstants.NODE_PERFORMANCE_GC_INCREMENTAL:
      return 'incremental';
    case perfConstants.NODE_PERFORMANCE_GC_WEAKCB:
      return 'weakcb';
    case undefined:
    default:
      return 'unknown';
  }
}

// Used heap bytes of the host thread.
export function hostHeapUsed(): number {
  return getHeapStatistics().used_heap_size;
}

const systemSamplers: HostSamplers = {
  cpuUsage: () => process.cpuUsage(),
  threadCpuUsage: () => {
    const reading = (process as { threadCpuUsage?: () => { user: number; system: number } }).threadCpuUsage;
    return typeof reading === 'function' ? reading.call(process) : null;
  },
  eventLoopUtilization: () => {
    const { idle, active } = performance.eventLoopUtilization();
    return idle === 0 && active === 0 ? null : { idle, active };
  },
  memory: () => {
    const { rss, heapUsed } = process.memoryUsage();
    return { rss, heapUsed };
  },
  heapUsed: hostHeapUsed,
  heapLimit: () => getHeapStatistics().heap_size_limit,
  observeGc: (record) => {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          record({
            startMs: entry.startTime,
            durationMs: entry.duration,
            kind: gcPauseKind((entry as { detail?: { kind?: number } | null }).detail?.kind),
          });
        }
      });
      observer.observe({ entryTypes: ['gc'] });
      return () => observer.disconnect();
    } catch {
      return null;
    }
  },
};

// Times the synchronous start of a process on the host thread. A start site reads `processStartBegan` before the start
// call and calls `processStartEnded` after it, also when the call throws. A recorder that keeps no counters returns 0.
export interface ProcessStartRecorder {
  processStartBegan(): number;
  processStartEnded(caller: string, began: number): void;
}

// The recorder of one start site and the caller name that its starts count under.
export interface ProcessStartSite {
  recorder: ProcessStartRecorder;
  caller: string;
}

const HOST_STEP_TOTALS = {
  projectSpendView: ['projectSpendViewMs', 'projectSpendViewMaxMs'],
  projectSpendIndex: ['projectSpendIndexMs', 'projectSpendIndexMaxMs'],
} as const;

type HostStepTotal = keyof typeof HOST_STEP_TOTALS;

// Runs `run` as the named host step of `counters`. Without a `hostStep` method, it only runs `run`.
export function timedHostStep<T>(
  counters: { hostStep?: <R>(name: string, run: () => R, total?: HostStepTotal) => R } | null | undefined,
  name: string,
  run: () => T,
  total?: HostStepTotal,
): T {
  return typeof counters?.hostStep === 'function' ? counters.hostStep(name, run, total) : run();
}

// Catalog refresh stages include started work, coalesced requests, unchanged content, posted renders, deadline abandonment,
// and catalog walks stopped at their own deadline.
export type RefreshStage = 'started' | 'coalesced' | 'unchanged' | 'rendered' | 'abandoned' | 'walkDeadline';

function operationCounts(): OperationCounts {
  return { count: 0, totalDurationMs: 0, maximumDurationMs: 0, lastDurationMs: 0 };
}

function messageCounts(): MessageCounts {
  return { count: 0, serializedBytes: 0, maximumSerializedBytes: 0, unavailableByteCount: 0 };
}

function recordMessageCount(counts: MessageCounts, serializedBytes: number | null): void {
  counts.count++;
  if (serializedBytes === null) {
    counts.unavailableByteCount++;
  } else {
    counts.serializedBytes += serializedBytes;
    counts.maximumSerializedBytes = Math.max(counts.maximumSerializedBytes, serializedBytes);
  }
}

function rowPostCounts(): RowPostCounts {
  return { whole: messageCounts(), delta: messageCounts(), wholeReasons: {}, rowsHeld: 0, rowsSent: 0 };
}

function sortedRecord<T>(entries: Iterable<[string, T]>, copy: (value: T) => T): Record<string, T> {
  return Object.fromEntries(
    [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, copy(value)]),
  );
}

function rowPostSnapshot(counts: RowPostCounts): RowPostCounts {
  return {
    whole: { ...counts.whole },
    delta: { ...counts.delta },
    wholeReasons: { ...counts.wholeReasons },
    rowsHeld: counts.rowsHeld,
    rowsSent: counts.rowsSent,
  };
}

function messageCountSnapshot(counts: Map<string, MessageCounts>): Record<string, MessageCounts> {
  return Object.fromEntries(
    [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([type, value]) => [type, { ...value }]),
  );
}

function finiteDuration(durationMs: number): number {
  return Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
}

// Measure serialized message bytes. The host calls this after posting a budgeted message.
export function serializedMessageBytes(message: unknown): number | null {
  try {
    const text = JSON.stringify(message);
    return text === undefined ? null : Buffer.byteLength(text, 'utf8');
  } catch {
    return null;
  }
}

export function messageByteBudget(type: string): number | null {
  return MESSAGE_BYTE_BUDGETS[type] ?? null;
}

// Receive operation facts from the counters without additional measurement.
export interface PerformanceEventSink {
  // Counters check this before building detailed event records to avoid work when logging is disabled.
  enabled(): boolean;
  emit(event: string, record: Record<string, unknown>): void;
}

// Default sink disables detailed events and ignores emitted startup milestones.
const UNWATCHED: PerformanceEventSink = { enabled: () => false, emit: () => {} };

type DiscoveryCharges = import('./progressiveworker').DiscoveryCharges;

// A record over every charge field fails typecheck when a field is missing, so no charge goes unsummed.
const DISCOVERY_CHARGE_FIELDS: { readonly [K in keyof DiscoveryCharges]-?: true } = {
  claudeRelationshipNoEntryBytes: true,
  claudeRelationshipNoEntrySources: true,
  claudeRelationshipRejectedBytes: true,
  claudeRelationshipRejectedSources: true,
  claudeRelationshipResumedBytes: true,
  claudeRelationshipResumedSources: true,
  claudeRelationshipGrowthBytes: true,
  claudeRelationshipGrowthSources: true,
  claudeRelationshipValidationBytes: true,
  claudeRelationshipValidationSources: true,
  claudeRelationshipBoundaryBytes: true,
  claudeRelationshipBoundarySources: true,
  codexRelationshipNoEntryBytes: true,
  codexRelationshipNoEntrySources: true,
  codexRelationshipRejectedBytes: true,
  codexRelationshipRejectedSources: true,
  codexRelationshipResumedBytes: true,
  codexRelationshipResumedSources: true,
  codexRelationshipGrowthBytes: true,
  codexRelationshipGrowthSources: true,
  codexRelationshipValidationBytes: true,
  codexRelationshipValidationSources: true,
  codexRelationshipBoundaryBytes: true,
  codexRelationshipBoundarySources: true,
  readBytes: true,
  receiptEntries: true,
  receiptChecks: true,
  receiptBytes: true,
  receiptLaunchesRead: true,
  receiptLaunchesRejectedAtRequester: true,
  receiptLaunchesProved: true,
  receiptProofsRestored: true,
  receiptScanTurns: true,
  receiptScanOpens: true,
  receiptScanOpensNewWorker: true,
  receiptScanOpensAfterEpoch: true,
  receiptScanOpensAfterStore: true,
  receiptScanOpensAfterRefusal: true,
  receiptScanOpensAfterCompletion: true,
  receiptScanOpensAfterCompletionStore: true,
  receiptScanOpensAfterCompletionAge: true,
  receiptScanOpensAfterCompletionUnproved: true,
  receiptScanOpensAfterCompletionRevision: true,
  receiptScanReuses: true,
  receiptScanReuseLaunches: true,
  receiptScanReuseLaunchesUnlinked: true,
  receiptScanReuseUnlinkedSession: true,
  receiptScanReuseUnlinkedFile: true,
  receiptScanReuseUnlinkedPath: true,
  receiptScanReuseUnlinkedOpening: true,
  receiptLaunchesSkippedByScope: true,
  receiptKeysIndexed: true,
  receiptKeyIndexings: true,
  receiptScanFollows: true,
  receiptScanFollowsYoung: true,
  receiptScanFollowsUnproved: true,
  receiptScanFollowsRoot: true,
  receiptScanFollowsCache: true,
  receiptScanFollowNames: true,
  receiptScanFollowNamesChanged: true,
  receiptScanFollowLaunches: true,
  receiptScanOwedLaunches: true,
  unsettledUnfinishedSources: true,
  unsettledDeferredSources: true,
  unsettledUnreadSources: true,
  unsettledChangedSources: true,
  unsettledParentChanges: true,
  dispatchSpendPasses: true,
  dispatchSpendOnlyPasses: true,
  dispatchSpendSettledSkips: true,
  dispatchSpendHeldRoots: true,
  transcriptRescans: true,
  transcriptRescansChanged: true,
  transcriptRescansMetadata: true,
  revalidationBytes: true,
  hits: true,
  resets: true,
  quanta: true,
  dispatchRetries: true,
  parentChecks: true,
  parentCheckMs: true,
  childHeadFiles: true,
  childHeadBytes: true,
  childHeadMs: true,
  dispatchSpendVisits: true,
  dispatchSpendRereads: true,
  dispatchSpendFiles: true,
  dispatchSpendBytes: true,
  dispatchSpendMs: true,
  dispatchSpendAggregateStarts: true,
  dispatchSpendAggregateCompletions: true,
  dispatchSpendRelationshipInvalidations: true,
  dispatchSpendConsumedSourceInvalidations: true,
  dispatchSpendSourceRestarts: true,
  dispatchSpendParserAdvancements: true,
  dispatchSpendRootWaits: true,
  dispatchSpendAggregateExhaustedBytes: true,
  dispatchSpendAggregateExhaustedTime: true,
  dispatchSpendAggregateExhaustedSource: true,
  dispatchPersonBytes: true,
  dispatchAggregateBytes: true,
  dispatchClaudeSpendBytes: true,
  dispatchAggregateRemainingBytes: true,
  dispatchAggregateRemainingMs: true,
  dispatchSpendRootRestarts: true,
  passMs: true,
  transcriptPassEnds: true,
  receiptPassEnds: true,
  otherPassEnds: true,
};
const DISCOVERY_CHARGE_KEYS = Object.keys(DISCOVERY_CHARGE_FIELDS) as (keyof DiscoveryCharges)[];
const DISPATCH_ROOT_SUMS = ['passes', 'bytes', 'rereads', 'rootWaits', 'restarts', 'remainingBytes'] as const;

// The roots with the most bytes keep their records. The rest fold into `other`.
function dispatchRootSnapshot(roots: ReadonlyMap<string, DispatchRootCharges>): Record<string, DispatchRootRecord> {
  const ranked = [...roots].sort(([a, left], [b, right]) => right.bytes - left.bytes || a.localeCompare(b));
  const records: Record<string, DispatchRootRecord> = Object.fromEntries(
    ranked.slice(0, DISPATCH_ROOT_RECORDS).map(([sessionId, root]) => [sessionId, { ...root }]),
  );
  const rest = ranked.slice(DISPATCH_ROOT_RECORDS);
  if (rest.length) {
    const other = { roots: rest.length, passes: 0, bytes: 0, rereads: 0, rootWaits: 0, restarts: 0, remainingBytes: 0 };
    for (const [, root] of rest) for (const key of DISPATCH_ROOT_SUMS) other[key] += root[key];
    records.other = other;
  }
  return records;
}

function startupSnapshot(startup: StartupCounts): StartupCounts {
  return {
    id: startup.id,
    milestones: { ...startup.milestones },
    ...(startup.sweepMs === undefined ? {} : { sweepMs: startup.sweepMs }),
    ...(startup.heapMiB === undefined ? {} : { heapMiB: { ...startup.heapMiB } }),
    ...(startup.heapPeakAtMs === undefined ? {} : { heapPeakAtMs: startup.heapPeakAtMs }),
    ...(startup.settled === undefined ? {} : { settled: { ...startup.settled } }),
  };
}

// Bytes in MiB with one decimal, or null for an absent reading.
function mebibytes(bytes: number | null | undefined): number | null {
  return typeof bytes === 'number' && Number.isFinite(bytes) ? Math.round(bytes / 104_857.6) / 10 : null;
}

export class PanelPerformanceCounters {
  readonly sourceId: string;
  private readonly sink: PerformanceEventSink;
  private readonly startedAt: string;
  private captureCount = 0;
  private discovery = {
    claudeRelationshipNoEntryBytes: 0,
    claudeRelationshipNoEntrySources: 0,
    claudeRelationshipRejectedBytes: 0,
    claudeRelationshipRejectedSources: 0,
    claudeRelationshipResumedBytes: 0,
    claudeRelationshipResumedSources: 0,
    claudeRelationshipGrowthBytes: 0,
    claudeRelationshipGrowthSources: 0,
    claudeRelationshipValidationBytes: 0,
    claudeRelationshipValidationSources: 0,
    claudeRelationshipBoundaryBytes: 0,
    claudeRelationshipBoundarySources: 0,
    codexRelationshipNoEntryBytes: 0,
    codexRelationshipNoEntrySources: 0,
    codexRelationshipRejectedBytes: 0,
    codexRelationshipRejectedSources: 0,
    codexRelationshipResumedBytes: 0,
    codexRelationshipResumedSources: 0,
    codexRelationshipGrowthBytes: 0,
    codexRelationshipGrowthSources: 0,
    codexRelationshipValidationBytes: 0,
    codexRelationshipValidationSources: 0,
    codexRelationshipBoundaryBytes: 0,
    codexRelationshipBoundarySources: 0,
    readBytes: 0,
    receiptEntries: 0,
    receiptChecks: 0,
    receiptBytes: 0,
    receiptLaunchesRead: 0,
    receiptLaunchesRejectedAtRequester: 0,
    receiptLaunchesProved: 0,
    receiptProofsRestored: 0,
    receiptScanTurns: 0,
    receiptScanOpens: 0,
    receiptScanOpensNewWorker: 0,
    receiptScanOpensAfterEpoch: 0,
    receiptScanOpensAfterStore: 0,
    receiptScanOpensAfterRefusal: 0,
    receiptScanOpensAfterCompletion: 0,
    receiptScanOpensAfterCompletionStore: 0,
    receiptScanOpensAfterCompletionAge: 0,
    receiptScanOpensAfterCompletionUnproved: 0,
    receiptScanOpensAfterCompletionRevision: 0,
    receiptScanReuses: 0,
    receiptScanReuseLaunches: 0,
    receiptScanReuseLaunchesUnlinked: 0,
    receiptScanReuseUnlinkedSession: 0,
    receiptScanReuseUnlinkedFile: 0,
    receiptScanReuseUnlinkedPath: 0,
    receiptScanReuseUnlinkedOpening: 0,
    receiptLaunchesSkippedByScope: 0,
    receiptKeysIndexed: 0,
    receiptKeyIndexings: 0,
    receiptScanFollows: 0,
    receiptScanFollowsYoung: 0,
    receiptScanFollowsUnproved: 0,
    receiptScanFollowsRoot: 0,
    receiptScanFollowsCache: 0,
    receiptScanFollowNames: 0,
    receiptScanFollowNamesChanged: 0,
    receiptScanFollowLaunches: 0,
    receiptScanOwedLaunches: 0,
    unsettledUnfinishedSources: 0,
    unsettledDeferredSources: 0,
    unsettledUnreadSources: 0,
    unsettledChangedSources: 0,
    unsettledParentChanges: 0,
    dispatchSpendPasses: 0,
    dispatchSpendOnlyPasses: 0,
    dispatchSpendSettledSkips: 0,
    dispatchSpendHeldRoots: 0,
    transcriptRescans: 0,
    transcriptRescansChanged: 0,
    transcriptRescansMetadata: 0,
    revalidationBytes: 0,
    hits: 0,
    resets: 0,
    quanta: 0,
    dispatchRetries: 0,
    parentChecks: 0,
    parentCheckMs: 0,
    childHeadFiles: 0,
    childHeadBytes: 0,
    childHeadMs: 0,
    dispatchSpendVisits: 0,
    dispatchSpendRereads: 0,
    dispatchSpendFiles: 0,
    dispatchSpendBytes: 0,
    dispatchSpendMs: 0,
    dispatchSpendAggregateStarts: 0,
    dispatchSpendAggregateCompletions: 0,
    dispatchSpendRelationshipInvalidations: 0,
    dispatchSpendConsumedSourceInvalidations: 0,
    dispatchSpendSourceRestarts: 0,
    dispatchSpendParserAdvancements: 0,
    dispatchSpendRootWaits: 0,
    dispatchSpendAggregateExhaustedBytes: 0,
    dispatchSpendAggregateExhaustedTime: 0,
    dispatchSpendAggregateExhaustedSource: 0,
    dispatchPersonBytes: 0,
    dispatchAggregateBytes: 0,
    dispatchClaudeSpendBytes: 0,
    dispatchAggregateRemainingBytes: 0,
    dispatchAggregateRemainingMs: 0,
    dispatchSpendRootRestarts: 0,
    passMs: 0,
    transcriptPassEnds: 0,
    receiptPassEnds: 0,
    otherPassEnds: 0,
    continuations: 0,
    publications: 0,
    partialPublications: 0,
    discoveryAborts: 0,
    discoveryRequests: 0,
    discoveryRequestPostMs: 0,
    discoveryRequestJsonBytes: 0,
    discoveryRequestReferenceSeeds: 0,
    discoveryReplies: 0,
    discoveryReplyJsonBytes: 0,
    discoveryRoundTripMs: 0,
    discoveryReplyGaps: 0,
    discoveryReplyGapMs: 0,
  };
  // A complete reply that asks for no further pass counts as a publication. One that asks for a pass only for dispatched
  // spend publishes its settled members and counts as a partial publication. Every other reply counts as a continuation.
  recordDiscovery(
    charges: import('./progressiveworker').DiscoveryCharges | undefined,
    reply: { complete: boolean; continuation: boolean; membershipSettled?: boolean },
    dispatchRoots?: Record<string, DispatchRootCharges>,
  ): void {
    if (charges) for (const key of DISCOVERY_CHARGE_KEYS) this.discovery[key] += charges[key] ?? 0;
    this.discovery[
      !reply.complete
        ? 'continuations'
        : !reply.continuation
          ? 'publications'
          : reply.membershipSettled
            ? 'partialPublications'
            : 'continuations'
    ]++;
    for (const [sessionId, root] of Object.entries(dispatchRoots ?? {})) {
      const held = this.dispatchRoots.get(sessionId);
      if (!held) {
        this.dispatchRoots.set(sessionId, { ...root });
        continue;
      }
      for (const key of DISPATCH_ROOT_SUMS) held[key] += root[key];
      held.agent = root.agent;
      if (root.size !== null) held.size = root.size;
    }
  }
  // A discovery request that the host aborted before the worker replied.
  recordDiscoveryAbort(): void {
    this.discovery.discoveryAborts++;
  }
  // One discovery request or reply at the worker boundary.
  recordDiscoveryTransport(sample: import('./progressiveworker').DiscoveryTransportSample): void {
    if (sample.kind === 'request') {
      this.discovery.discoveryRequests++;
      this.discovery.discoveryRequestPostMs += finiteDuration(sample.postMs);
      this.discovery.discoveryRequestJsonBytes += sample.jsonBytes ?? 0;
      if (sample.referenceSeed) this.discovery.discoveryRequestReferenceSeeds++;
      if (sample.gapMs !== undefined) {
        this.discovery.discoveryReplyGaps++;
        this.discovery.discoveryReplyGapMs += finiteDuration(sample.gapMs);
      }
      return;
    }
    this.discovery.discoveryReplies++;
    this.discovery.discoveryReplyJsonBytes += sample.jsonBytes ?? 0;
    if (sample.roundTripMs !== undefined) this.discovery.discoveryRoundTripMs += finiteDuration(sample.roundTripMs);
  }
  private readonly dispatchRoots = new Map<string, DispatchRootCharges>();
  private watcherOperationCount = 0;
  private readonly watcherDecisions: WatcherDecisionCounts = {
    targeted: 0,
    broad: 0,
    backstopOnly: 0,
    walkListedPaths: 0,
    backstopOnlyPaths: 0,
    broadReasons: {},
    unknownPathShapes: {},
    unknownPathExtensions: {},
  };
  private readonly rowPosts = new Map<string, RowPostCounts>();
  private rowsGapCount = 0;
  private readonly work = new Map<string, number>();
  private readonly gauges = new Map<string, number>();
  private readonly acknowledgedPaints = new Set<'railReady' | 'firstCard'>();
  private projectSpendViewStarted: number | null = null;
  private readonly loopDelay: LoopDelayHistogram;
  private ledgerSaveCount = 0;
  private readonly refreshes = new Map<string, OperationCounts>();
  private readonly refreshStages: Record<RefreshStage, number> = {
    started: 0,
    coalesced: 0,
    unchanged: 0,
    rendered: 0,
    abandoned: 0,
    walkDeadline: 0,
  };
  private readonly messages = new Map<string, MessageCounts>();
  private nextPanelId = 0;
  private readonly panelIds = new WeakMap<object, string>();
  private readonly panelPosts = new Map<string, Map<string, MessageCounts>>();
  private readonly panelMessages = new Map<string, OperationCounts>();
  private readonly panelReplies = new Map<string, Map<string, OperationCounts>>();
  private lastWatcherOperation: WatcherOperation | null = null;
  private lastLedgerSave: LedgerSaveOperation | null = null;
  private startup: StartupCounts | null = null;
  private readonly now: () => number;
  private loopTimer: ReturnType<typeof setTimeout> | null = null;
  private loopTickAt: number;
  private readonly largestDelays: Omit<LoopDelayRecord, 'afterStage'>[] = [];
  // The longest host steps, in the order they ended.
  private readonly largestSteps: HostStepRecord[] = [];
  // The longest steps that ended after the next tick was due, since the last tick, in the order they ended.
  private readonly overdueSteps: LoopDelayStep[] = [];
  // The count and summed duration of each name of the steps that ended after the next tick was due, since the last tick.
  private readonly overdueStepNames = new Map<string, { count: number; totalMs: number }>();
  // The longest garbage collection pauses, in the order the observer reported them.
  private readonly largestGc: GcPauseRecord[] = [];
  // The summed duration and the count of the garbage collection pauses that started since the last tick.
  private gcSinceTickMs = 0;
  private gcSinceTickCount = 0;
  // The longest wait of a worker message that arrived after the next tick was due, since the last tick.
  private overdueWorkerWait: { waitMs: number; kind: string } | null = null;
  // The highest used heap of the host thread that a tick read, in bytes.
  private heapPeakBytes = -1;
  // The timer of the settled readings, the reader of the owner, and the sessions at the first `completeRender`.
  private settledTimer: ReturnType<typeof setTimeout> | null = null;
  private settledSource: (() => StartupSettledSource) | null = null;
  private hostMapsSource: (() => Record<string, number>) | null = null;
  private sessionsAtCompleteRender: number | null = null;
  private costLoad: CostLoad | null = null;
  private disposed = false;
  // The counter, total and longest wait names of each worker message kind.
  private readonly workerWaitNames = new Map<string, { count: string; totalMs: string; maxMs: string }>();
  // The process CPU reading at the last tick, or when the counters start.
  private cpuAtTick: { user: number; system: number };
  // The host thread CPU reading and the event loop reading at the last tick, or when the counters start.
  private threadCpuAtTick: { user: number; system: number } | null;
  private loopAtTick: ReturnType<HostSamplers['eventLoopUtilization']>;
  // The count and summed duration of the host steps that ended after the next tick was due, since the last tick.
  private overdueStepCount = 0;
  private overdueStepTotalMs = 0;
  // The call that stops the garbage collection observer.
  private stopGc: (() => void) | null = null;
  // True once the garbage collection observer registered.
  private gcObserved = false;
  // The first time of every startup stage that the counters or the startup history hold, in the order of recording.
  private readonly stageTimes = new Map<string, number>();
  private nextRefreshId = 0;
  // Refreshes in progress, in the order they started.
  private readonly activeRefreshes = new Map<number, string>();
  // The distinct reasons of refreshes that ended after the next tick was due, since the last tick.
  private readonly endedRefreshes = new Set<string>();
  private nextSelectionId = 0;
  private readonly selectionTimings: SelectionTiming[] = [];
  private readonly pendingSelections = new Map<object, SelectionTiming>();
  private readonly selectionPanels = new WeakMap<SelectionTiming, object>();
  // The counter, total and longest time names of each process start caller.
  private readonly processStartNames = new Map<string, { count: string; totalMs: string; maxMs: string }>();

  constructor(
    startedAt = Date.now(),
    sourceIdOrSink: string | PerformanceEventSink = randomUUID(),
    sink: PerformanceEventSink = UNWATCHED,
    // The clock of the startup stages, in milliseconds after the start of the extension host process.
    now: () => number = () => performance.now(),
    // The event loop delay histogram, which reads nanoseconds.
    loopDelay: LoopDelayHistogram = monitorEventLoopDelay({ resolution: 10 }),
    private readonly samplers: HostSamplers = systemSamplers,
    // The event loop delay histogram of one cost load.
    private readonly costLoadDelay: () => LoopDelayHistogram = () =>
      monitorEventLoopDelay({ resolution: COST_LOAD_SAMPLE_MS }),
  ) {
    this.sourceId = typeof sourceIdOrSink === 'string' ? sourceIdOrSink : randomUUID();
    this.sink = typeof sourceIdOrSink === 'string' ? sink : sourceIdOrSink;
    this.startedAt = new Date(startedAt).toISOString();
    this.now = now;
    this.loopDelay = loopDelay;
    this.loopDelay.enable();
    // A reading that throws leaves the caller without counters to dispose, so the constructor stops the observer and the
    // histogram before it throws that error again.
    try {
      // The observer starts before the span of the first tick, so a pause during the readings below or before the loop
      // delay timer starts counts in it. A pause that starts before that span counts in no tick.
      this.stopGc = samplers.observeGc((pause) => this.noteGcPause(pause));
      this.gcObserved = this.stopGc !== null;
      // This clock reading sets the first tick's deadline one period after the counters start.
      this.loopTickAt = now();
      this.cpuAtTick = samplers.cpuUsage();
      this.threadCpuAtTick = samplers.threadCpuUsage();
      this.loopAtTick = samplers.eventLoopUtilization();
    } catch (error) {
      // Each cleanup runs even when the other throws, and the reading error is the one that reaches the caller.
      try {
        this.stopGc?.();
      } catch {
        // The reading error is the first error.
      }
      this.stopGc = null;
      try {
        this.loopDelay.disable();
      } catch {
        // The reading error is the first error.
      }
      throw error;
    }
  }

  // Arm the first tick for the time left until its deadline. Later ticks run at full intervals.
  // The owner calls this once it holds the counters. A call while the timer runs does nothing.
  startLoopDelayTimer(): void {
    if (this.loopTimer) return;
    const remaining = Math.max(0, this.loopTickAt + LOOP_DELAY_PERIOD_MS - this.now());
    this.loopTimer = setTimeout(() => {
      this.loopTick();
      this.loopTimer = setInterval(() => this.loopTick(), LOOP_DELAY_PERIOD_MS);
      this.loopTimer.unref?.();
    }, remaining);
    this.loopTimer.unref?.();
  }

  // Stop the loop delay samplers and garbage collection observer, and drop the reader of the host maps. Snapshots keep
  // the measurements already recorded.
  dispose(): void {
    for (const panel of this.pendingSelections.keys()) this.abandonSelection(panel, 'host-disposed');
    this.disposed = true;
    this.hostMapsSource = null;
    this.costLoadStopped();
    this.loopDelay.disable();
    if (this.loopTimer) clearTimeout(this.loopTimer);
    this.loopTimer = null;
    if (this.settledTimer) clearTimeout(this.settledTimer);
    this.settledTimer = null;
    this.stopGc?.();
    this.stopGc = null;
  }

  // The owner passes the reader of the session count and the worker heap. The counters call it at the first
  // `completeRender` and when the settled readings fire.
  readSettledFrom(source: () => StartupSettledSource): void {
    this.settledSource = source;
  }

  // The owner passes the reader of the entry counts of its host maps. Each snapshot before `dispose` calls it and sets
  // the gauge `hostMapEntries:<name>` of each name. A reader that throws leaves the gauges as they were. After `dispose`,
  // the counters drop a new reader.
  readHostMapsFrom(source: () => Record<string, number>): void {
    if (this.disposed) return;
    this.hostMapsSource = source;
  }

  // The first `completeRender` arms one timer. When it fires, it reads the host heap as `heapMiB.settled` and writes
  // `startup.settled`.
  private armSettled(): void {
    if (this.disposed || this.settledTimer) return;
    this.sessionsAtCompleteRender = this.settledSource?.().sessions ?? null;
    this.settledTimer = setTimeout(() => this.recordSettled(), STARTUP_SETTLED_MS);
    this.settledTimer.unref?.();
  }

  private recordSettled(): void {
    this.settledTimer = null;
    const atMs = this.now();
    this.noteHeap('settled');
    const source = this.settledSource?.() ?? null;
    const worker = source?.worker ?? null;
    this.startup!.settled = {
      atMs,
      sessionsAtCompleteRender: this.sessionsAtCompleteRender,
      sessions: source ? source.sessions : null,
      hostHeapLimitMiB: mebibytes(this.samplers.heapLimit?.()),
      workerHeapMiB: mebibytes(worker?.observed?.heapUsed),
      workerHeapLimitMiB: mebibytes(worker?.observed?.heapLimit),
      workerHeapAgeMs: worker?.observed ? worker.ageSinceReceiptMs : null,
    };
  }

  // A panel host refresh started. The returned call ends it, and a later call does nothing.
  refreshBegan(reason: string): () => void {
    const id = ++this.nextRefreshId;
    this.activeRefreshes.set(id, reason);
    return () => {
      if (!this.activeRefreshes.delete(id) || !this.loopTimer) return;
      if (this.endedRefreshes.size < LOOP_DELAY_REASONS && this.now() > this.loopTickAt + LOOP_DELAY_PERIOD_MS)
        this.endedRefreshes.add(reason);
    };
  }

  hostStep<T>(name: string, run: () => T, total?: HostStepTotal): T {
    const started = this.now();
    try {
      return run();
    } finally {
      const ended = this.now();
      if (total) {
        const [work, gauge] = HOST_STEP_TOTALS[total];
        const elapsed = ended - started;
        this.recordWork(work, elapsed);
        this.raiseGauge(gauge, elapsed);
      }
      this.noteHostStep(name, started, ended, HOST_STEP_FLOOR_MS);
    }
  }

  beginProjectSpendView(): void {
    this.projectSpendViewStarted = this.now();
  }

  endProjectSpendView(): void {
    if (this.projectSpendViewStarted === null) return;
    const elapsed = this.now() - this.projectSpendViewStarted;
    this.projectSpendViewStarted = null;
    this.recordWork('projectSpendViewWallMs', elapsed);
    this.raiseGauge('projectSpendViewWallMaxMs', elapsed);
  }

  // A host step that started at `startedAt` on the clock of `clockMs` ends now. A step that spans a wait times its whole
  // span, including the wait.
  hostStepSince(name: string, startedAt: number): void {
    this.noteHostStep(name, startedAt, this.now(), HOST_STEP_FLOOR_MS);
  }

  processStartBegan(): number {
    return this.now();
  }

  // The clock of the counters, for a time that a caller measures and records as a gauge.
  clockMs(): number {
    return this.now();
  }

  // One process start of `caller` ended. It counts under `processStart:<caller>`, adds its time to
  // `processStartMs:<caller>` and raises the gauge `processStartMaxMs:<caller>`. It is also the host step
  // `processStart:<caller>`.
  processStartEnded(caller: string, began: number): void {
    const ended = this.now();
    const durationMs = ended - began;
    let names = this.processStartNames.get(caller);
    if (!names) {
      names = {
        count: `processStart:${caller}`,
        totalMs: `processStartMs:${caller}`,
        maxMs: `processStartMaxMs:${caller}`,
      };
      this.processStartNames.set(caller, names);
    }
    this.work.set(names.count, (this.work.get(names.count) ?? 0) + 1);
    this.work.set(names.totalMs, (this.work.get(names.totalMs) ?? 0) + durationMs);
    if (!((this.gauges.get(names.maxMs) ?? -1) >= durationMs)) this.gauges.set(names.maxMs, durationMs);
    this.noteHostStep(names.count, began, ended, PROCESS_START_STEP_FLOOR_MS);
  }

  // One worker message of `kind` waited from its post at `postedAt` to its arrival at `arrivedAt`, both on the clock of
  // `performance.timeOrigin + performance.now()`, before its callback ran. It counts under `workerMessageWait:<kind>`, adds
  // its wait to `workerMessageWaitMs:<kind>` and raises the gauge `workerMessageWaitMaxMs:<kind>`. `bytes` raises the
  // gauge `workerMessageBytesMax:<kind>`. A negative wait records as 0 and counts under `workerMessageWaitSkew`.
  recordWorkerWait(kind: string, postedAt: number, arrivedAt: number, bytes: number | null): void {
    // One clock read before the counter updates decides whether the message arrived while a tick was overdue.
    const now = this.now();
    let waitMs = arrivedAt - postedAt;
    if (!(waitMs >= 0)) {
      waitMs = 0;
      this.recordWork('workerMessageWaitSkew');
    }
    let names = this.workerWaitNames.get(kind);
    if (!names) {
      names = {
        count: `workerMessageWait:${kind}`,
        totalMs: `workerMessageWaitMs:${kind}`,
        maxMs: `workerMessageWaitMaxMs:${kind}`,
      };
      this.workerWaitNames.set(kind, names);
    }
    this.work.set(names.count, (this.work.get(names.count) ?? 0) + 1);
    this.work.set(names.totalMs, (this.work.get(names.totalMs) ?? 0) + waitMs);
    if (!((this.gauges.get(names.maxMs) ?? -1) >= waitMs)) this.gauges.set(names.maxMs, waitMs);
    if (bytes !== null && Number.isFinite(bytes)) {
      const name = `workerMessageBytesMax:${kind}`;
      if (!((this.gauges.get(name) ?? -1) >= bytes)) this.gauges.set(name, bytes);
    }
    if (
      this.loopTimer &&
      now > this.loopTickAt + LOOP_DELAY_PERIOD_MS &&
      !(this.overdueWorkerWait && this.overdueWorkerWait.waitMs >= waitMs)
    )
      this.overdueWorkerWait = { waitMs, kind };
  }

  private noteHostStep(name: string, started: number, ended: number, floorMs: number): void {
    const durationMs = ended - started;
    if (this.loopTimer && ended > this.loopTickAt + LOOP_DELAY_PERIOD_MS) {
      this.overdueStepCount++;
      this.overdueStepTotalMs += durationMs;
      this.noteOverdueStep(name, durationMs);
      // A new name past the bound counts under `other`, because a webview message type is part of its step name.
      const key =
        this.overdueStepNames.size >= LOOP_DELAY_STEP_NAMES && !this.overdueStepNames.has(name) ? 'other' : name;
      const named = this.overdueStepNames.get(key);
      if (named) {
        named.count++;
        named.totalMs += durationMs;
      } else this.overdueStepNames.set(key, { count: 1, totalMs: durationMs });
    }
    if (durationMs >= floorMs) {
      this.largestSteps.push({ name, startMs: started, durationMs });
      if (this.largestSteps.length > HOST_STEPS_KEPT) {
        let smallest = 0;
        for (let index = 1; index < this.largestSteps.length; index++)
          if (this.largestSteps[index].durationMs < this.largestSteps[smallest].durationMs) smallest = index;
        this.largestSteps.splice(smallest, 1);
      }
    }
  }

  // Keep the longest overdue steps. A step replaces the shortest one only when it is longer.
  private noteOverdueStep(name: string, durationMs: number): void {
    if (this.overdueSteps.length < LOOP_DELAY_STEPS) {
      this.overdueSteps.push({ name, durationMs });
      return;
    }
    let shortest = 0;
    for (let index = 1; index < this.overdueSteps.length; index++)
      if (this.overdueSteps[index].durationMs < this.overdueSteps[shortest].durationMs) shortest = index;
    if (this.overdueSteps[shortest].durationMs >= durationMs) return;
    this.overdueSteps.splice(shortest, 1);
    this.overdueSteps.push({ name, durationMs });
  }

  // Every pause adds to the late tick whose span holds its start. The observer reports a pause after it ends, so a pause
  // that started before the last tick adds to the kept entry of that tick, if one holds its start. A pause reported after
  // disposal changes nothing.
  private noteGcPause(pause: GcPauseRecord): void {
    if (this.disposed) return;
    if (pause.kind === 'major') {
      this.recordWork('majorGcObserved');
      if (this.now() - (pause.startMs + pause.durationMs) > MAJOR_GC_HEAP_MAX_AGE_MS) {
        this.recordWork('majorGcHeapSkipped');
      } else {
        const heap = mebibytes(this.samplers.heapUsed?.());
        if (heap !== null) {
          this.recordGauge('heapAfterMajorGcMiB:last', heap);
          if (heap < (this.gauges.get('heapAfterMajorGcMiB:min') ?? Infinity))
            this.recordGauge('heapAfterMajorGcMiB:min', heap);
          if (heap > (this.gauges.get('heapAfterMajorGcMiB:max') ?? -Infinity))
            this.recordGauge('heapAfterMajorGcMiB:max', heap);
        }
      }
    }
    if (pause.startMs >= this.loopTickAt) {
      this.gcSinceTickMs += pause.durationMs;
      this.gcSinceTickCount++;
    } else {
      for (const delay of this.largestDelays) {
        if (pause.startMs >= delay.atMs - delay.delayMs - LOOP_DELAY_PERIOD_MS && pause.startMs < delay.atMs) {
          delay.gcMs += pause.durationMs;
          delay.gcCount++;
          break;
        }
      }
    }
    if (pause.durationMs < GC_PAUSE_FLOOR_MS) return;
    this.largestGc.push({ ...pause });
    if (this.largestGc.length <= GC_PAUSES_KEPT) return;
    let smallest = 0;
    for (let index = 1; index < this.largestGc.length; index++)
      if (this.largestGc[index].durationMs < this.largestGc[smallest].durationMs) smallest = index;
    this.largestGc.splice(smallest, 1);
  }

  private loopTick(): void {
    const at = this.now();
    this.notePeakHeap(at);
    const cpu = this.samplers.cpuUsage();
    const cpuMs = (cpu.user - this.cpuAtTick.user + cpu.system - this.cpuAtTick.system) / 1000;
    this.cpuAtTick = cpu;
    const threadCpu = this.samplers.threadCpuUsage();
    const hostCpuMs =
      threadCpu && this.threadCpuAtTick
        ? (threadCpu.user - this.threadCpuAtTick.user + threadCpu.system - this.threadCpuAtTick.system) / 1000
        : null;
    this.threadCpuAtTick = threadCpu;
    const loop = this.samplers.eventLoopUtilization();
    let loopActiveMs: number | null = null;
    let loopIdleMs: number | null = null;
    if (loop && this.loopAtTick) {
      loopActiveMs = loop.active - this.loopAtTick.active;
      loopIdleMs = loop.idle - this.loopAtTick.idle;
    }
    this.loopAtTick = loop;
    const due = this.loopTickAt + LOOP_DELAY_PERIOD_MS;
    const endedDuring = [...this.endedRefreshes];
    const steps = this.overdueSteps.splice(0);
    const stepCount = this.overdueStepCount;
    const stepTotalMs = this.overdueStepTotalMs;
    const named = [...this.overdueStepNames];
    const gcMs = this.gcSinceTickMs;
    const gcCount = this.gcSinceTickCount;
    const workerWait = this.overdueWorkerWait;
    this.overdueStepCount = 0;
    this.overdueStepTotalMs = 0;
    this.overdueStepNames.clear();
    this.gcSinceTickMs = 0;
    this.gcSinceTickCount = 0;
    this.overdueWorkerWait = null;
    this.loopTickAt = at;
    this.endedRefreshes.clear();
    const delayMs = at - due;
    if (!(delayMs > LOOP_DELAY_FLOOR_MS)) return;
    // The sort is stable, so names with equal totals keep the order of their first step.
    const stepNames = named
      .sort(([, left], [, right]) => right.totalMs - left.totalMs)
      .slice(0, LOOP_DELAY_STEPS)
      .map(([name, { count, totalMs }]) => ({ name, count, totalMs }));
    const inProgress = new Set<string>();
    for (const reason of this.activeRefreshes.values()) {
      if (inProgress.size >= LOOP_DELAY_REASONS) break;
      inProgress.add(reason);
    }
    const memory = this.samplers.memory();
    this.largestDelays.push({
      atMs: at,
      delayMs,
      endedDuring,
      inProgress: [...inProgress],
      steps,
      cpuMs,
      rssMb: memory.rss / (1024 * 1024),
      heapUsedMb: memory.heapUsed / (1024 * 1024),
      loopActiveMs,
      loopIdleMs,
      hostCpuMs,
      stepCount,
      stepTotalMs,
      stepNames,
      gcMs,
      gcCount,
      workerWaitMaxMs: workerWait?.waitMs ?? null,
      workerWaitKind: workerWait?.kind ?? null,
    });
    if (this.largestDelays.length <= LOOP_DELAY_KEPT) return;
    // The list stays in time order, so removing its smallest delay keeps the order.
    let smallest = 0;
    for (let index = 1; index < this.largestDelays.length; index++)
      if (this.largestDelays[index].delayMs < this.largestDelays[smallest].delayMs) smallest = index;
    this.largestDelays.splice(smallest, 1);
  }

  // The stage with the latest time at or before `at`. Of stages with equal times, the one recorded later wins.
  private stageAt(at: number): string | null {
    let latest: string | null = null;
    let latestAt = -Infinity;
    for (const [stage, stageAt] of this.stageTimes) {
      if (stageAt <= at && stageAt >= latestAt) {
        latest = stage;
        latestAt = stageAt;
      }
    }
    return latest;
  }

  startSelection(panel: object, sessionId: string, window: SelectionTiming['window'], at: number): void {
    this.abandonSelection(panel, 'superseded');
    const timing: SelectionTiming = {
      id: ++this.nextSelectionId,
      sessionId,
      window,
      stamps: {},
      reason: null,
    };
    this.selectionPanels.set(timing, panel);
    this.pendingSelections.set(panel, timing);
    this.selectionTimings.push(timing);
    if (this.selectionTimings.length > 64) {
      const oldest = this.selectionTimings.shift()!;
      for (const [owner, pending] of this.pendingSelections) {
        if (pending === oldest) this.abandonSelection(owner, 'history-limit');
      }
    }
    this.selectionStamp(timing, 'selection:hostArrived', at);
  }

  selectionRender(panel: object, sessionId: string | null, at?: number): { id: number; sessionId: string } | undefined {
    const timing = this.pendingSelections.get(panel);
    if (!timing) return undefined;
    if (timing.sessionId !== sessionId) {
      this.abandonSelection(panel, 'selection-changed');
      return undefined;
    }
    if (timing.stamps['selection:renderPosted'] !== undefined) return undefined;
    this.selectionStamp(timing, 'selection:renderPosted', at ?? performance.timeOrigin + performance.now());
    return { id: timing.id, sessionId: timing.sessionId };
  }

  selectionPaint(
    panel: object,
    message: {
      id: number;
      sessionId: string;
      receivedAt: number;
      paintedAt?: number;
      reason?: string;
    },
    replyArrivedAt = performance.timeOrigin + performance.now(),
  ): void {
    const timing = this.selectionTimings.find(
      (entry) => entry.id === message.id && this.selectionPanels.get(entry) === panel,
    );
    if (
      !timing ||
      timing.sessionId !== message.sessionId ||
      timing.stamps['selection:renderPosted'] === undefined ||
      timing.stamps['selection:renderReceived'] !== undefined
    )
      return;
    if (
      !Number.isFinite(message.receivedAt) ||
      (message.paintedAt !== undefined &&
        (!Number.isFinite(message.paintedAt) || message.paintedAt < message.receivedAt))
    )
      return;
    this.selectionStamp(timing, 'selection:renderReceived', message.receivedAt);
    if (message.paintedAt !== undefined) this.selectionStamp(timing, 'selection:painted', message.paintedAt);
    this.selectionStamp(timing, 'selection:replyArrived', replyArrivedAt);
    if (timing.reason) return;
    if (message.paintedAt !== undefined) this.pendingSelections.delete(panel);
    else if (message.reason) this.abandonSelection(panel, message.reason, timing.id);
  }

  abandonSelection(panel: object, reason: string, id?: number): void {
    const timing = this.pendingSelections.get(panel);
    if (!timing || (id !== undefined && timing.id !== id)) return;
    timing.reason = reason;
    this.pendingSelections.delete(panel);
    this.recordWork('selection:abandoned');
    this.sink.emit('selection:abandoned', selectionSnapshot(timing));
  }

  private selectionStamp(timing: SelectionTiming, name: keyof SelectionTiming['stamps'], at: number): void {
    timing.stamps[name] = at;
    this.recordWork(name);
    this.sink.emit(name, {
      id: timing.id,
      sessionId: timing.sessionId,
      window: timing.window,
      at,
    });
  }

  recordCapture(): void {
    this.captureCount++;
  }

  recordAcknowledgementDelay(stage: 'railReady' | 'firstCard', delay: number | null): void {
    if (this.startup?.milestones.completeRender !== undefined || this.acknowledgedPaints.has(stage)) return;
    this.acknowledgedPaints.add(stage);
    if (delay === null) this.recordWork('paintAckDelay:unavailable');
    else this.recordGauge(stage === 'railReady' ? 'paintAckDelayMs:usableRow' : 'paintAckDelayMs:card', delay);
  }

  recordStartup(milestone: StartupStage, at: number): void {
    this.startup ??= { id: 1, milestones: {} };
    // Retain the first occurrence of each startup milestone.
    if (this.startup.milestones[milestone] !== undefined) {
      return;
    }
    this.startup.milestones[milestone] = finiteDuration(at);
    this.noteHeap(milestone);
    this.holdStage(milestone, at);
    if (milestone === 'completeRender') this.armSettled();
    // Emit startup milestones even when detailed events are disabled, so the sink can retain startup history.
    this.sink.emit('startup', { milestone, elapsedMs: Math.round(finiteDuration(at)) });
  }

  // Read the heap at the first occurrence of a point after the stages.
  // The timer writes `settled`, and the loop delay timer writes `peak`.
  recordHeap(point: Exclude<StartupHeapPoint, 'settled' | 'peak'>): void {
    this.startup ??= { id: 1, milestones: {} };
    if (this.startup.heapMiB?.[point] === undefined) this.noteHeap(point);
  }

  private noteHeap(
    point: StartupStage | StartupHistoryStage | StartupHeapPoint,
    bytes = this.samplers.heapUsed?.(),
  ): void {
    const mib = mebibytes(bytes);
    if (mib === null) return;
    (this.startup!.heapMiB ??= {})[point] = mib;
  }

  // Each tick reads the used heap and keeps the highest reading with its time.
  private notePeakHeap(at: number): void {
    const bytes = this.samplers.heapUsed?.();
    if (bytes === undefined || !Number.isFinite(bytes) || bytes <= this.heapPeakBytes) return;
    this.heapPeakBytes = bytes;
    this.startup ??= { id: 1, milestones: {} };
    this.noteHeap('peak', bytes);
    this.startup.heapPeakAtMs = at;
  }

  // Copy a stage that the startup history holds. The history routes its own stages, so this emits nothing. Every stage can
  // name a late tick, and the milestones hold the stages of `STARTUP_HISTORY_STAGES`. The history calls this at the first
  // occurrence of a stage, so the heap reading of a new milestone happens here. A caller that read the heap at an earlier
  // time passes `heapBytes`, and null records no reading.
  adoptStartupStage(stage: string, at: number, heapBytes?: number | null): void {
    this.holdStage(stage, at);
    if (!(STARTUP_HISTORY_STAGES as readonly string[]).includes(stage)) return;
    this.startup ??= { id: 1, milestones: {} };
    const milestone = stage as StartupHistoryStage;
    if (this.startup.milestones[milestone] !== undefined) return;
    this.startup.milestones[milestone] = finiteDuration(at);
    if (heapBytes !== null) this.noteHeap(milestone, heapBytes);
  }

  private holdStage(stage: string, at: number): void {
    if (!this.stageTimes.has(stage)) this.stageTimes.set(stage, finiteDuration(at));
  }

  // The duration of the snapshot sweep. The first sweep keeps its value.
  recordSweep(durationMs: number): void {
    this.startup ??= { id: 1, milestones: {} };
    this.startup.sweepMs ??= finiteDuration(durationMs);
  }

  recordRefresh(reason: string, durationMs: number): void {
    const duration = finiteDuration(durationMs);
    const current = this.refreshes.get(reason) ?? operationCounts();
    current.count++;
    current.totalDurationMs += duration;
    current.maximumDurationMs = Math.max(current.maximumDurationMs, duration);
    current.lastDurationMs = duration;
    this.refreshes.set(reason, current);
    if (this.sink.enabled()) {
      this.sink.emit('refresh', { reason, durationMs: Math.round(duration) });
    }
  }

  recordRefreshStage(stage: RefreshStage): void {
    this.refreshStages[stage]++;
  }

  registerPanel(panel: object): string {
    return this.panelId(panel);
  }

  releasePanel(panel: object): void {
    this.abandonSelection(panel, 'panel-disposed');
    const panelId = this.panelIds.get(panel);
    if (!panelId) {
      return;
    }
    this.panelIds.delete(panel);
    this.panelPosts.delete(panelId);
    this.panelReplies.delete(panelId);
  }

  recordMessage(type: string, serializedBytes: number | null, panel?: object): void {
    const current = this.messages.get(type) ?? messageCounts();
    recordMessageCount(current, serializedBytes);
    this.messages.set(type, current);
    // The host passes null for unbudgeted messages to avoid measuring their serialized size.
    if (this.sink.enabled()) {
      this.sink.emit('message', { kind: type, bytes: serializedBytes });
    }
    if (!panel) {
      return;
    }
    const panelId = this.panelId(panel);
    const posts = this.panelPosts.get(panelId) ?? new Map<string, MessageCounts>();
    const panelCount = posts.get(type) ?? messageCounts();
    recordMessageCount(panelCount, serializedBytes);
    posts.set(type, panelCount);
    this.panelPosts.set(panelId, posts);
  }

  recordPanelMessage(type: string, durationMs: number, panel?: object): void {
    const duration = finiteDuration(durationMs);
    const current = this.panelMessages.get(type) ?? operationCounts();
    current.count++;
    current.totalDurationMs += duration;
    current.maximumDurationMs = Math.max(current.maximumDurationMs, duration);
    current.lastDurationMs = duration;
    this.panelMessages.set(type, current);
    if (!panel) {
      return;
    }
    const replies = this.panelReplies.get(this.panelId(panel))!;
    const reply = replies.get(type) ?? operationCounts();
    reply.count++;
    reply.totalDurationMs += duration;
    reply.maximumDurationMs = Math.max(reply.maximumDurationMs, duration);
    reply.lastDurationMs = duration;
    replies.set(type, reply);
  }

  // A row-carrying post, after the sender encoded it. Bytes are the posted message's serialized size.
  recordRowPost(type: string, encoding: RowPostEncoding, serializedBytes: number | null): void {
    const current = this.rowPosts.get(type) ?? rowPostCounts();
    recordMessageCount(encoding.whole ? current.whole : current.delta, serializedBytes);
    if (encoding.reason !== null) {
      current.wholeReasons[encoding.reason] = (current.wholeReasons[encoding.reason] ?? 0) + 1;
    }
    current.rowsHeld = encoding.rowsHeld;
    current.rowsSent += encoding.rowsSent;
    this.rowPosts.set(type, current);
    if (this.sink.enabled()) {
      this.sink.emit('rowPost', { kind: type, ...encoding, bytes: serializedBytes });
    }
  }

  // The panel lost a delta and asked for a snapshot.
  recordRowsGap(): void {
    this.rowsGapCount++;
  }

  // One named host operation ran. The count is the measurement, so no clock is read.
  recordWork(name: string, count = 1): void {
    this.work.set(name, (this.work.get(name) ?? 0) + count);
  }

  // Replace a named value. An absent or non-finite value deletes the gauge.
  recordGauge(name: string, value: number | null | undefined): void {
    if (typeof value === 'number' && Number.isFinite(value)) this.gauges.set(name, value);
    else this.gauges.delete(name);
  }

  // Keep the larger of the held value and `value`.
  raiseGauge(name: string, value: number): void {
    if (value > (this.gauges.get(name) ?? -Infinity)) this.recordGauge(name, value);
  }

  // The host starts the load of the cost ledger. `costLoadPosted` and `costLoadTurnEnded` end its measures. The gauge
  // `costLoadTurnMaxMs` holds the longest host turn between the two times of `costLoadMs`.
  costLoadBegan(): void {
    this.costLoadStopped();
    if (this.disposed) return;
    const delay = this.costLoadDelay();
    delay.enable();
    this.costLoad = { startedAt: this.now(), turnMs: null, posted: false, delay, timer: null };
  }

  // The list post with the costs of the load ended.
  costLoadPosted(): void {
    const load = this.costLoad;
    if (!load || load.posted) return;
    load.posted = true;
    this.recordGauge('costLoadMs', this.now() - load.startedAt);
    if (load.turnMs === null) return;
    // The monitor records the turn of this post at its next sample.
    const { count } = load.delay;
    const sampled = () => {
      if (load.delay.count === count) load.timer = setTimeout(sampled, COST_LOAD_SAMPLE_MS);
      else this.endCostLoad(load);
    };
    load.timer = setTimeout(sampled, COST_LOAD_SAMPLE_MS);
  }

  // The turn that loaded the ledger ended. The caller's turn is timed directly, because the monitor takes no sample
  // in it.
  costLoadTurnEnded(): void {
    const load = this.costLoad;
    if (!load) return;
    load.turnMs = this.now() - load.startedAt;
    if (load.posted) this.endCostLoad(load);
  }

  // A load whose costs reach no list records no measure.
  costLoadStopped(): void {
    const load = this.costLoad;
    this.costLoad = null;
    load?.delay.disable();
    if (load?.timer) clearTimeout(load.timer);
  }

  private endCostLoad({ turnMs, delay }: CostLoad): void {
    this.recordGauge('costLoadTurnMaxMs', Math.max(turnMs ?? 0, delay.count ? delay.max / 1e6 : 0));
    this.costLoadStopped();
  }

  // `unknownPaths` holds the shape and extension of each path that decided `unknownPath`. `walkListedPaths` counts the
  // paths that the decision admitted from the last walk. `backstopOnlyPaths` counts the paths of a `backstopOnly` decision.
  recordWatcherOperation(
    operation: Omit<WatcherOperation, 'id'>,
    unknownPaths: readonly { shape: string; extension: string }[] = [],
    walkListedPaths = 0,
    backstopOnlyPaths = 0,
  ): void {
    this.watcherOperationCount++;
    this.watcherDecisions[operation.decision]++;
    this.watcherDecisions.walkListedPaths += walkListedPaths;
    this.watcherDecisions.backstopOnlyPaths += backstopOnlyPaths;
    for (const reason of operation.broadReasons) {
      this.watcherDecisions.broadReasons[reason] = (this.watcherDecisions.broadReasons[reason] ?? 0) + 1;
    }
    const { unknownPathShapes: shapes, unknownPathExtensions: extensions } = this.watcherDecisions;
    for (const { shape, extension } of unknownPaths) {
      shapes[shape] = (shapes[shape] ?? 0) + 1;
      extensions[extension] = (extensions[extension] ?? 0) + 1;
    }
    this.lastWatcherOperation = { id: this.watcherOperationCount, ...operation };
    if (this.sink.enabled()) {
      this.sink.emit('watcher', { ...this.lastWatcherOperation, durationMs: Math.round(operation.durationMs) });
    }
  }

  private readHostMaps(): void {
    if (!this.hostMapsSource) return;
    let sizes: Record<string, number>;
    try {
      sizes = this.hostMapsSource();
    } catch {
      return;
    }
    for (const [name, entries] of Object.entries(sizes)) this.recordGauge(`hostMapEntries:${name}`, entries);
  }

  // Counts each ledger save attempt. The work counters `spendLedgerSaveHostMs`, `spendLedgerSaveBytes` and
  // `spendLedgerSaveFailures` add its rounded host time, its bytes and its failure, and each one appears at its first
  // nonzero value. The gauge `spendLedgerSaveSliceMaxMs` holds the longest slice of any save.
  recordLedgerSave(operation: Omit<LedgerSaveOperation, 'id'>): void {
    this.ledgerSaveCount++;
    this.lastLedgerSave = { id: this.ledgerSaveCount, ...operation };
    const hostMs = Math.round(operation.hostMs);
    if (hostMs) this.recordWork('spendLedgerSaveHostMs', hostMs);
    if (operation.bytes) this.recordWork('spendLedgerSaveBytes', operation.bytes);
    if (!operation.succeeded && !operation.aborted) this.recordWork('spendLedgerSaveFailures');
    if (operation.sliceMaxMs > (this.gauges.get('spendLedgerSaveSliceMaxMs') ?? 0))
      this.gauges.set('spendLedgerSaveSliceMaxMs', operation.sliceMaxMs);
  }

  snapshot(): PerformanceCounterSnapshot {
    this.readHostMaps();
    return {
      discovery: { ...this.discovery },
      sourceId: this.sourceId,
      startedAt: this.startedAt,
      captureCount: this.captureCount,
      refreshes: Object.fromEntries(
        [...this.refreshes].sort(([a], [b]) => a.localeCompare(b)).map(([reason, counts]) => [reason, { ...counts }]),
      ),
      refreshStages: { ...this.refreshStages },
      messages: messageCountSnapshot(this.messages),
      panelPosts: Object.fromEntries(
        [...this.panelPosts]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([panel, posts]) => [panel, messageCountSnapshot(posts)]),
      ),
      panelMessages: Object.fromEntries(
        [...this.panelMessages].sort(([a], [b]) => a.localeCompare(b)).map(([type, counts]) => [type, { ...counts }]),
      ),
      panelReplies: Object.fromEntries(
        [...this.panelReplies]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([panel, replies]) => [
            panel,
            Object.fromEntries(
              [...replies].sort(([a], [b]) => a.localeCompare(b)).map(([type, counts]) => [type, { ...counts }]),
            ),
          ]),
      ),
      selections: this.selectionTimings.map(selectionSnapshot),
      watcherOperationCount: this.watcherOperationCount,
      watcherDecisions: {
        targeted: this.watcherDecisions.targeted,
        broad: this.watcherDecisions.broad,
        backstopOnly: this.watcherDecisions.backstopOnly,
        walkListedPaths: this.watcherDecisions.walkListedPaths,
        backstopOnlyPaths: this.watcherDecisions.backstopOnlyPaths,
        broadReasons: { ...this.watcherDecisions.broadReasons },
        unknownPathShapes: { ...this.watcherDecisions.unknownPathShapes },
        unknownPathExtensions: { ...this.watcherDecisions.unknownPathExtensions },
      },
      rowPosts: sortedRecord(this.rowPosts, rowPostSnapshot),
      rowsGapCount: this.rowsGapCount,
      work: sortedRecord(this.work, (count) => count),
      gauges: sortedRecord(this.gauges, (value) => value),
      // The histogram records nanoseconds.
      loopDelay: this.loopDelay.count
        ? { maxMs: this.loopDelay.max / 1e6, p99Ms: this.loopDelay.percentile(99) / 1e6 }
        : null,
      largestLoopDelays: this.largestDelays.map((delay) => ({
        atMs: delay.atMs,
        delayMs: delay.delayMs,
        afterStage: this.stageAt(delay.atMs),
        endedDuring: [...delay.endedDuring],
        inProgress: [...delay.inProgress],
        steps: delay.steps.map((step) => ({ ...step })),
        cpuMs: delay.cpuMs,
        rssMb: delay.rssMb,
        heapUsedMb: delay.heapUsedMb,
        loopActiveMs: delay.loopActiveMs,
        loopIdleMs: delay.loopIdleMs,
        hostCpuMs: delay.hostCpuMs,
        stepCount: delay.stepCount,
        stepTotalMs: delay.stepTotalMs,
        stepNames: delay.stepNames.map((step) => ({ ...step })),
        gcMs: delay.gcMs,
        gcCount: delay.gcCount,
        workerWaitMaxMs: delay.workerWaitMaxMs,
        workerWaitKind: delay.workerWaitKind,
      })),
      largestHostSteps: this.largestSteps.map((step) => ({ ...step })),
      largestGcPauses: this.largestGc.map((pause) => ({ ...pause })),
      gcObserved: this.gcObserved,
      ledgerSaveCount: this.ledgerSaveCount,
      lastWatcherOperation: this.lastWatcherOperation
        ? { ...this.lastWatcherOperation, broadReasons: [...this.lastWatcherOperation.broadReasons] }
        : null,
      lastLedgerSave: this.lastLedgerSave ? { ...this.lastLedgerSave } : null,
      ...(this.startup ? { startup: startupSnapshot(this.startup) } : {}),
      dispatchRoots: dispatchRootSnapshot(this.dispatchRoots),
    };
  }

  discoverySnapshot(): PerformanceCounterSnapshot['discovery'] {
    return { ...this.discovery };
  }

  private panelId(panel: object): string {
    const existing = this.panelIds.get(panel);
    if (existing) {
      return existing;
    }
    const panelId = `panel-${++this.nextPanelId}`;
    this.panelIds.set(panel, panelId);
    this.panelPosts.set(panelId, new Map());
    this.panelReplies.set(panelId, new Map());
    return panelId;
  }
}

export interface PerformanceDiagnosticState {
  panel: {
    hostCount: number;
    visibleHostCount: number | { unavailable: string };
    editorPanelOpen: boolean;
    polling: boolean;
    watching: boolean;
    hasSelection: boolean;
    activeChildCount: number;
  };
  rail: {
    listedSessionCount: number | { unavailable: string };
    parsedSessionCount: number;
    rowCount: number;
    pinCount: number;
    archiveCount: number;
    messageType: 'render' | 'rail' | null;
    messageSerializedBytes: number | null;
  };
  cacheBytes: {
    parsedTails: number;
    retainedTails: number;
    olderHistory: number;
    patches: number;
  };
  watcher: {
    pending: boolean;
    queuedEventCount: number;
    distinctPathCount: number;
    broadRequired: boolean;
    oldestPendingWakeAgeMs: number | null;
  };
  ledger: {
    revision: number;
    rebuilding: boolean;
    sourceCount: number;
    completeDisplaySourceCount: number;
    queuedSourceCount: number;
    savePending: boolean;
    oldestPendingCheckpointAgeMs: number | null;
  };
  counters: PerformanceCounterSnapshot;
}

export function projectPerformanceDiagnostics(state: PerformanceDiagnosticState, capturedAt = Date.now()): unknown {
  return {
    schemaVersion: PERFORMANCE_DIAGNOSTICS_SCHEMA_VERSION,
    capturedAt: new Date(capturedAt).toISOString(),
    panel: {
      hostCount: state.panel.hostCount,
      visibleHostCount:
        typeof state.panel.visibleHostCount === 'number'
          ? state.panel.visibleHostCount
          : { unavailable: state.panel.visibleHostCount.unavailable },
      editorPanelOpen: state.panel.editorPanelOpen,
      polling: state.panel.polling,
      watching: state.panel.watching,
      hasSelection: state.panel.hasSelection,
      activeChildCount: state.panel.activeChildCount,
    },
    rail: {
      listedSessionCount:
        typeof state.rail.listedSessionCount === 'number'
          ? state.rail.listedSessionCount
          : { unavailable: state.rail.listedSessionCount.unavailable },
      parsedSessionCount: state.rail.parsedSessionCount,
      rowCount: state.rail.rowCount,
      pinCount: state.rail.pinCount,
      archiveCount: state.rail.archiveCount,
      messageType: state.rail.messageType,
      messageSerializedBytes: state.rail.messageSerializedBytes,
    },
    cacheBytes: {
      parsedTails: state.cacheBytes.parsedTails,
      retainedTails: state.cacheBytes.retainedTails,
      olderHistory: state.cacheBytes.olderHistory,
      patches: state.cacheBytes.patches,
    },
    watcher: {
      pending: state.watcher.pending,
      queuedEventCount: state.watcher.queuedEventCount,
      distinctPathCount: state.watcher.distinctPathCount,
      broadRequired: state.watcher.broadRequired,
      oldestPendingWakeAgeMs: state.watcher.oldestPendingWakeAgeMs,
    },
    ledger: {
      revision: state.ledger.revision,
      rebuilding: state.ledger.rebuilding,
      sourceCount: state.ledger.sourceCount,
      completeDisplaySourceCount: state.ledger.completeDisplaySourceCount,
      queuedSourceCount: state.ledger.queuedSourceCount,
      savePending: state.ledger.savePending,
      oldestPendingCheckpointAgeMs: state.ledger.oldestPendingCheckpointAgeMs,
    },
    counters: {
      sourceId: state.counters.sourceId,
      startedAt: state.counters.startedAt,
      captureCount: state.counters.captureCount,
      refreshes: Object.fromEntries(
        Object.entries(state.counters.refreshes).map(([reason, counts]) => [reason, { ...counts }]),
      ),
      refreshStages: { ...state.counters.refreshStages },
      discovery: { ...state.counters.discovery },
      messages: Object.fromEntries(
        Object.entries(state.counters.messages).map(([type, counts]) => [type, { ...counts }]),
      ),
      panelPosts: Object.fromEntries(
        Object.entries(state.counters.panelPosts).map(([panel, posts]) => [
          panel,
          Object.fromEntries(Object.entries(posts).map(([type, counts]) => [type, { ...counts }])),
        ]),
      ),
      panelMessages: Object.fromEntries(
        Object.entries(state.counters.panelMessages).map(([type, counts]) => [type, { ...counts }]),
      ),
      panelReplies: Object.fromEntries(
        Object.entries(state.counters.panelReplies).map(([panel, replies]) => [
          panel,
          Object.fromEntries(Object.entries(replies).map(([type, counts]) => [type, { ...counts }])),
        ]),
      ),
      selections: state.counters.selections.map((timing) => ({
        ...timing,
        stamps: { ...timing.stamps },
        spans: { ...timing.spans },
      })),
      watcherOperationCount: state.counters.watcherOperationCount,
      watcherDecisions: {
        targeted: state.counters.watcherDecisions.targeted,
        broad: state.counters.watcherDecisions.broad,
        backstopOnly: state.counters.watcherDecisions.backstopOnly,
        walkListedPaths: state.counters.watcherDecisions.walkListedPaths,
        backstopOnlyPaths: state.counters.watcherDecisions.backstopOnlyPaths,
        broadReasons: { ...state.counters.watcherDecisions.broadReasons },
        unknownPathShapes: { ...state.counters.watcherDecisions.unknownPathShapes },
        unknownPathExtensions: { ...state.counters.watcherDecisions.unknownPathExtensions },
      },
      rowPosts: Object.fromEntries(
        Object.entries(state.counters.rowPosts).map(([type, counts]) => [type, rowPostSnapshot(counts)]),
      ),
      rowsGapCount: state.counters.rowsGapCount,
      work: { ...state.counters.work },
      gauges: { ...state.counters.gauges },
      loopDelay: state.counters.loopDelay ? { ...state.counters.loopDelay } : null,
      largestLoopDelays: state.counters.largestLoopDelays.map((delay) => ({
        ...delay,
        endedDuring: [...delay.endedDuring],
        inProgress: [...delay.inProgress],
        steps: delay.steps.map((step) => ({ ...step })),
        stepNames: delay.stepNames.map((step) => ({ ...step })),
      })),
      largestHostSteps: state.counters.largestHostSteps.map((step) => ({ ...step })),
      largestGcPauses: state.counters.largestGcPauses.map((pause) => ({ ...pause })),
      gcObserved: state.counters.gcObserved,
      ledgerSaveCount: state.counters.ledgerSaveCount,
      lastWatcherOperation: state.counters.lastWatcherOperation
        ? {
            ...state.counters.lastWatcherOperation,
            broadReasons: [...state.counters.lastWatcherOperation.broadReasons],
          }
        : null,
      lastLedgerSave: state.counters.lastLedgerSave ? { ...state.counters.lastLedgerSave } : null,
      ...(state.counters.startup ? { startup: startupSnapshot(state.counters.startup) } : {}),
      dispatchRoots: Object.fromEntries(
        Object.entries(state.counters.dispatchRoots).map(([sessionId, root]) => [sessionId, { ...root }]),
      ),
    },
    redaction: {
      paths: 'omitted',
      content:
        'Prompt text, transcript records, tool input, drafts, comments, environment values, command lines, and credentials are omitted.',
    },
  };
}

// Environment variable for the capture directory. Each capture writes a separate timestamped file.
export const PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE = `${ARC_IDENTITY.environmentPrefix}PERF_OUT_DIR`;

export function performanceDiagnosticsFileName(capturedAt: number): string {
  return `arc-performance-${new Date(capturedAt).toISOString().replace(/[:.]/g, '-')}.json`;
}

export type PerformanceDiagnosticsDestination =
  // An argument names the destination file. The variable selects a timestamped file in its directory.
  // Successful variable-selected captures announce their destination.
  | { kind: 'file'; file: string; source: 'argument' | 'variable' }
  | { kind: 'ask'; suggested: string | null }
  | { kind: 'refuse'; given: string };

export interface PerformanceDiagnosticsTarget {
  target?: string | null;
  environment?: Record<string, string | undefined>;
  workspaceFolder?: string | null;
  capturedAt: number;
  // The path rules of the host. Tests pass `path.win32` or `path.posix`.
  paths?: path.PlatformPath;
}

// Resolve relative paths against the open folder. Refuse them when no folder is open.
function against(folder: string | null, given: string, paths: path.PlatformPath): string | null {
  if (paths.isAbsolute(given)) {
    return paths.normalize(given);
  }
  return folder ? paths.resolve(folder, given) : null;
}

// An explicit file takes precedence over the environment directory. With neither, the reader selects a file.
export function performanceDiagnosticsDestination(
  request: PerformanceDiagnosticsTarget,
): PerformanceDiagnosticsDestination {
  const paths = request.paths ?? path;
  const folder = request.workspaceFolder ?? null;
  const named = (request.target ?? '').trim();
  if (named) {
    const file = against(folder, named, paths);
    return file ? { kind: 'file', file, source: 'argument' } : { kind: 'refuse', given: named };
  }
  const directory = (request.environment?.[PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE] ?? '').trim();
  if (directory) {
    const root = against(folder, directory, paths);
    if (!root) {
      return { kind: 'refuse', given: directory };
    }
    return {
      kind: 'file',
      file: paths.join(root, performanceDiagnosticsFileName(request.capturedAt)),
      source: 'variable',
    };
  }
  const suggested = folder ? paths.join(folder, performanceDiagnosticsFileName(request.capturedAt)) : null;
  return { kind: 'ask', suggested };
}

// Failure details include the reader's message and the destination and reason supplied to diagnostic logging.
export interface PerformanceDiagnosticsFailure {
  file: string | null;
  reason: string;
  message: string;
}

export interface PerformanceDiagnosticsSave extends PerformanceDiagnosticsTarget {
  snapshot: unknown;
  ask(suggested: string | null): Promise<string | null>;
  write(file: string, contents: string): Promise<void>;
  report(failure: PerformanceDiagnosticsFailure): void;
  announce(file: string): void;
}

// Return the written path, or null when the dialog closes, the destination is refused, or writing fails.
// Refused destinations and write failures are reported. Closing the dialog leaves no failure report.
// Successful variable-selected captures announce the written path.
export async function savePerformanceDiagnosticsSnapshot(request: PerformanceDiagnosticsSave): Promise<string | null> {
  const destination = performanceDiagnosticsDestination(request);
  if (destination.kind === 'refuse') {
    request.report({
      file: null,
      reason: `a relative destination needs an open folder to be read against: ${destination.given}`,
      message: `Arc cannot save performance diagnostics to ${destination.given}. Open a folder first, or give the full path.`,
    });
    return null;
  }
  const file = destination.kind === 'file' ? destination.file : await request.ask(destination.suggested);
  if (!file) {
    return null;
  }
  try {
    await request.write(file, `${JSON.stringify(request.snapshot, null, 2)}\n`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    request.report({
      file,
      reason,
      message: `Arc could not save performance diagnostics to ${file}. ${reason}`,
    });
    return null;
  }
  if (destination.kind === 'file' && destination.source === 'variable') {
    request.announce(file);
  }
  return file;
}

// A window channel capture tries this many file names before it refuses.
export const PERFORMANCE_CAPTURE_NAME_ATTEMPTS = 16;

// The file operations of a window channel capture. The `wx` flag creates a file and fails when its name exists.
export interface PerformanceCaptureFiles {
  mkdir(directory: string, options: { recursive: true }): Promise<unknown>;
  open(file: string, flags: 'wx'): Promise<{ writeFile(contents: Uint8Array): Promise<void>; close(): Promise<void> }>;
  unlink(file: string): Promise<void>;
}

export interface PerformanceCaptureRequest extends Omit<PerformanceDiagnosticsTarget, 'target'> {
  snapshot: unknown;
  files?: PerformanceCaptureFiles;
  report(failure: PerformanceDiagnosticsFailure): void;
}

// Create a new file for a window channel capture. The capture directory comes first, then the open folder.
// An existing file at a name stays as it is, and the capture takes the next numbered name.
// After a failed write, the capture removes the file that it created and ignores a failure of that removal.
// A refusal reports its failure and rejects with the message for the caller.
export async function createPerformanceCaptureFile(
  request: PerformanceCaptureRequest,
): Promise<{ file: string; bytes: number }> {
  const paths = request.paths ?? path;
  const files = request.files ?? nodeFiles;
  const refusal = (failure: PerformanceDiagnosticsFailure): Error => {
    request.report(failure);
    return new Error(failure.message);
  };
  const failed = (file: string, error: unknown): Error => {
    const reason = error instanceof Error ? error.message : String(error);
    return refusal({ file, reason, message: `Arc could not save performance diagnostics to ${file}. ${reason}` });
  };
  const absent = `Open a folder in the selected Arc window, or start the editor with ${PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE} set to a full path. Nothing was saved.`;
  const destination = performanceDiagnosticsDestination({
    environment: request.environment,
    workspaceFolder: request.workspaceFolder,
    capturedAt: request.capturedAt,
    paths,
  });
  if (destination.kind === 'refuse')
    throw refusal({
      file: null,
      reason: `a relative destination needs an open folder to be read against: ${destination.given}`,
      message: absent,
    });
  const chosen = destination.kind === 'file' ? destination.file : destination.suggested;
  if (!chosen) throw refusal({ file: null, reason: 'no open folder and no capture directory', message: absent });
  // A Windows path such as `\Perf` names no drive. The reply names the drive that the write uses.
  const first = paths.resolve(chosen);
  const directory = paths.dirname(first);
  const contents = Buffer.from(`${JSON.stringify(request.snapshot, null, 2)}\n`, 'utf8');
  try {
    await files.mkdir(directory, { recursive: true });
  } catch (error) {
    throw failed(first, error);
  }
  for (let attempt = 0; attempt < PERFORMANCE_CAPTURE_NAME_ATTEMPTS; attempt++) {
    const file = attempt === 0 ? first : `${first.slice(0, -'.json'.length)}-${attempt}.json`;
    let handle: Awaited<ReturnType<PerformanceCaptureFiles['open']>>;
    try {
      handle = await files.open(file, 'wx');
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'EEXIST') continue;
      throw failed(file, error);
    }
    try {
      await handle.writeFile(contents).catch(async (error: unknown) => {
        await handle.close().catch(() => undefined);
        throw error;
      });
      await handle.close();
    } catch (error) {
      await files.unlink(file).catch(() => undefined);
      throw failed(file, error);
    }
    return { file, bytes: contents.byteLength };
  }
  throw refusal({
    file: first,
    reason: `${PERFORMANCE_CAPTURE_NAME_ATTEMPTS} capture file names already exist`,
    message: `Arc could not save performance diagnostics in ${directory}. ${PERFORMANCE_CAPTURE_NAME_ATTEMPTS} capture file names there already exist. Nothing was saved.`,
  });
}
