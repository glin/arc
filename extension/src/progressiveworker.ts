import type { RelationshipCauseCounters } from './transcript';
import { Worker } from 'node:worker_threads';
import { CODEX_META_VERSION, CODEX_OPENINGS_LOCK_STALE_MS } from './codexopenings';
import { brotliDecompressSync } from 'node:zlib';
import { CODEX_TITLE_BYTES, type CodexSessionMeta, type CodexSubagentFile } from './codex';
import type { CompressedProofCounts } from './compressedproofs';
import type { ClaudeChildReferenceCacheEntry, DerivedTitleEntry } from './derivedcache';
import { HEAD_KEY_BYTES, SESSION_HEAD_BYTES, type MetadataCoverage } from './transcript';
import { heldClaudeRepeatedMap } from './clauderepeated';
import type { ClaudeForwardCheckpoint, ClaudeHistoryCursor } from './claudehistory';
import type { CodexForwardCheckpoint, CodexHistoryCursor } from './codexhistory';
import {
  COMMIT_REPOSITORY_REQUEST_BYTES,
  COMMIT_REPOSITORY_SOURCE_BYTES,
  type CommitRepositoryRequest,
  type CommitRepositoryReply,
  type CommitRepositorySource,
} from './codexhistory';
import type {
  AgentRunScan,
  ClaudeChildSessionFile,
  ClaudeChildSessionReference,
  FileRevision,
  SessionFile,
  SessionRead,
  Turn,
  TurnStarts,
} from './transcript';
import type { HistoryTarget, HistoryTargetMiss, HistoryTargetPlace } from './history';
import type { HistoryPage, HistoryPageOutcome } from './historypages';
import { applyHiddenTurnFields, hiddenTurnFields, type HiddenTurnFields } from './parserstate';
import type { GitRunner } from './gitcommits';

declare const PROGRESSIVE_WORKER_BROTLI: string;

// How long the host waits for the reply to a worktree list in the worker, from the post. It covers the Git time limit of
// 5 seconds and a wait while the worker ends other work.
export const WORKTREE_LIST_DEADLINE_MS = 10 * 1000;

// How a worktree list in the worker ended. `answered` carries the Git output, which is null when Git failed. `transport`
// means that the request failed or ended without a reply. `expired` means that no reply came before the deadline.
export type WorktreeListOutcome =
  | { kind: 'answered'; stdout: string | null; startMs: number }
  | { kind: 'transport' }
  | { kind: 'expired' };

// What the Git runner of the repository scope records. `work` counts each read by route and outcome. `step` times the
// synchronous start of a Git process on the host. `workerStart` takes the start time that the worker reports.
export interface RepositoryScopeReads {
  work(name: string): void;
  step<T>(name: string, run: () => T): T;
  workerStart(ms: number): void;
}

// The Git runner of the repository scope. While the session reader worker runs, the worker starts Git, so the process start
// never holds the host thread. With no running worker, `host` starts Git on the host thread inside the step
// `repositoryScope:gitStart`. A worker read that fails in transport or expires returns null, as a failed Git read does, and
// the host does not ask Git again for it. The next read chooses its route again.
export function repositoryScopeRunner(
  worker: () => Pick<ProgressiveWorker, 'listWorktrees'>,
  host: GitRunner,
  reads: RepositoryScopeReads,
): GitRunner {
  return {
    async run(dir: string, args: string[]): Promise<string | null> {
      const asked = worker().listWorktrees(dir, args);
      if (!asked) {
        reads.work('repositoryScope:host');
        return reads.step('repositoryScope:gitStart', () => host.run(dir, args));
      }
      reads.work('repositoryScope:worker');
      const outcome = await asked;
      if (outcome.kind === 'answered') {
        reads.workerStart(outcome.startMs);
        if (outcome.stdout === null) reads.work('repositoryScope:workerGitFailure');
        return outcome.stdout;
      }
      reads.work(outcome.kind === 'expired' ? 'repositoryScope:expired' : 'repositoryScope:transportFailure');
      return null;
    },
  };
}

export const INITIAL_RAIL_READ_BYTES = 64 * 1024 * 1024;
export const RAIL_ENRICHMENT_READ_BYTES = 16 * 1024 * 1024;

export function commitRepositorySourceKey(source: CommitRepositorySource): string {
  const { dev, ino, size, mtimeMs } = source.revision;
  return JSON.stringify([source.file, source.sessionId, dev, ino, size, mtimeMs]);
}

// The lifetime allowance of a physical source revision counts the bytes of accepted replies and the full
// admission of every other request. A worker that dies mid-read therefore still spends its admission.
export class CommitRepositoryReservations {
  private readonly reserved = new Map<string, number>();
  private readonly active = new Map<string, Promise<void>>();

  private static key(source: CommitRepositorySource): string {
    const { dev, ino, size, mtimeMs } = source.revision;
    return JSON.stringify([dev, ino, size, mtimeMs]);
  }

  reserve(parent: CommitRepositorySource, child: CommitRepositorySource): { parentBytes: number; childBytes: number } {
    const reserve = (source: CommitRepositorySource, bytes: number) => {
      const key = CommitRepositoryReservations.key(source);
      const held = this.reserved.get(key) ?? 0;
      const admitted = Math.min(bytes, COMMIT_REPOSITORY_SOURCE_BYTES - held);
      this.reserved.set(key, held + admitted);
      return admitted;
    };
    return {
      parentBytes: reserve(parent, COMMIT_REPOSITORY_REQUEST_BYTES / 2),
      childBytes: reserve(child, COMMIT_REPOSITORY_REQUEST_BYTES / 2),
    };
  }

  // Replace the admission of an accepted reply with the bytes its worker read.
  settle(
    parent: CommitRepositorySource,
    child: CommitRepositorySource,
    allowance: { parentBytes: number; childBytes: number },
    readBytes: { parent: number; child: number },
  ): void {
    const settle = (source: CommitRepositorySource, admitted: number, read: number) => {
      const key = CommitRepositoryReservations.key(source);
      this.reserved.set(key, (this.reserved.get(key) ?? 0) - admitted + Math.min(read, admitted));
    };
    settle(parent, allowance.parentBytes, readBytes.parent);
    settle(child, allowance.childBytes, readBytes.child);
  }

  // Wait until no request holds the parent or child revision, then hold both until `release`.
  // Reservations count outstanding admissions as spent, so a concurrent request would receive a short admission.
  // Returns null when the signal aborts before both revisions are free.
  async hold(
    parent: CommitRepositorySource,
    child: CommitRepositorySource,
    signal: AbortSignal,
  ): Promise<(() => void) | null> {
    const keys = [...new Set([parent, child].map(CommitRepositoryReservations.key))];
    for (;;) {
      if (signal.aborted) return null;
      const busy = keys.flatMap((key) => this.active.get(key) ?? []);
      if (!busy.length) break;
      let stop = () => {};
      const aborted = new Promise<void>((resolve) => {
        stop = resolve;
        signal.addEventListener('abort', stop, { once: true });
      });
      await Promise.race([Promise.all(busy), aborted]);
      signal.removeEventListener('abort', stop);
    }
    let release = () => {};
    const done = new Promise<void>((resolve) => (release = resolve));
    for (const key of keys) this.active.set(key, done);
    return () => {
      for (const key of keys) if (this.active.get(key) === done) this.active.delete(key);
      release();
    };
  }

  bytes(source: CommitRepositorySource): number {
    return this.reserved.get(CommitRepositoryReservations.key(source)) ?? 0;
  }
}

// Charge the metadata budget from the catalog's listed file size.
// The worker checks the revision again before reading.
// Growth after listing can increase the read beyond the charge.
// This budget limits catalog admission, not total disk bytes.
// Reads use the current revision so the tail includes its latest records.
export function metadataReadBudget(session: Pick<SessionFile, 'agent' | 'size'>, tailBytes = 256 * 1024): number {
  return (
    Math.min(session.size, tailBytes) +
    (session.agent === 'codex' ? Math.min(session.size, CODEX_TITLE_BYTES) : 0) +
    (session.agent === 'claude' && session.size > tailBytes ? SESSION_HEAD_BYTES : 0)
  );
}

// Return unused Claude head bytes to the metadata budget.
// Recorded titles need only a head fingerprint, rather than the first-prompt window.
// The budget reserves the larger window until the read identifies the title source.
export function unreadHeadBytes(
  session: Pick<SessionFile, 'agent' | 'size'>,
  entry: Pick<DerivedTitleEntry, 'nameSource'>,
  tailBytes = 256 * 1024,
): number {
  const recorded = entry.nameSource === 'custom' || entry.nameSource === 'generated';
  if (!recorded || session.agent !== 'claude' || session.size <= tailBytes) {
    return 0;
  }
  return SESSION_HEAD_BYTES - HEAD_KEY_BYTES;
}

export type ProgressiveCheckpoint = ClaudeForwardCheckpoint | CodexForwardCheckpoint;
export type ProgressiveCursor = ClaudeHistoryCursor | CodexHistoryCursor;
export interface ProgressiveInput {
  session: SessionFile;
  folders: string[];
  children: CodexSubagentFile[];
  claudeChildren?: ClaudeChildSessionFile[];
  claudeChildReferences?: ClaudeChildSessionReference[];
  maxTurns: number;
  tailBytes: number;
  // Host-supplied clock for child activity and its cache key.
  // The worker otherwise reads the clock once per request.
  spendNow?: number;
  // Limits of a compressed rollout decode. An absent field takes its COMPRESSED_ default from compressedrollouts.ts.
  compressedLimits?: { bodyBytes?: number; reduceAbove?: number; recordBytes?: number };
}
export interface DispatchSessionFacts {
  sessionId: string;
  refreshAt: number | null;
  revision: FileRevision;
  spend: import('./agentspend').AgentSpend;
  startedAt: number | null;
  endedAt: number | null;
  toolUses: number;
  // Whether the session's own records establish reader input.
  person: boolean;
  // True while a Codex person scan has not reached the end of the file, so `person` false is not final.
  personPending?: true;
}
export interface DiscoveryCheckpoint {
  compatibility?: string;
  spendSources?: {
    claude: import('./projectspend').SessionSpendSource[];
    codex: { file: string }[];
    children: CodexSubagentFile[];
  };
  epoch?: string;
  parserVersion?: number;
  parents: SessionFile[];
  catalog: SessionFile[];
  repositoryRoots: string[];
  completed: string[];
  position: number;
  sequence: number;
  protectedFile?: string;
}

const DISCOVERY_ENVELOPE_VERSION = 1;
// Bump when persisted membership or spend-source admission changes.
const DISCOVERY_ADMISSION_VERSION = 3;

export function discoveryCompatibility(relationshipVersion: number): string {
  return JSON.stringify([
    DISCOVERY_ENVELOPE_VERSION,
    relationshipVersion,
    DISCOVERY_ADMISSION_VERSION,
    CODEX_META_VERSION,
  ]);
}

export function compatibleDiscovery(
  value: DiscoveryCheckpoint | undefined,
  relationshipVersion: number,
  roots?: readonly string[],
): boolean {
  return (
    !!value &&
    value.compatibility === discoveryCompatibility(relationshipVersion) &&
    value.parserVersion === relationshipVersion &&
    (roots === undefined || JSON.stringify(value.repositoryRoots) === JSON.stringify(roots))
  );
}
// Validates persisted scheduling before a reader exposes catalog or spend-source fields.
export function validDiscoveryCheckpoint(value: unknown): value is DiscoveryCheckpoint {
  const record = (row: unknown): row is Record<string, any> => !!row && typeof row === 'object' && !Array.isArray(row);
  const nonEmptyText = (row: unknown): row is string => typeof row === 'string' && row.length > 0;
  const fileName = nonEmptyText;
  const nonNegative = (row: unknown): row is number => typeof row === 'number' && Number.isFinite(row) && row >= 0;
  return (
    record(value) &&
    (value.epoch === undefined || nonEmptyText(value.epoch)) &&
    (value.parserVersion === undefined || nonNegative(value.parserVersion)) &&
    (value.spendSources === undefined ||
      (record(value.spendSources) &&
        Array.isArray(value.spendSources.claude) &&
        value.spendSources.claude.every(
          (source: unknown) =>
            record(source) &&
            fileName(source.file) &&
            nonEmptyText(source.sessionId) &&
            (source.primary === undefined || typeof source.primary === 'boolean') &&
            (source.nativeParentFile === undefined || fileName(source.nativeParentFile)) &&
            (source.dispatchedFrom === undefined || nonEmptyText(source.dispatchedFrom)),
        ) &&
        Array.isArray(value.spendSources.codex) &&
        value.spendSources.codex.every((source: unknown) => record(source) && fileName(source.file)) &&
        Array.isArray(value.spendSources.children) &&
        value.spendSources.children.every(
          (child: unknown) =>
            record(child) &&
            fileName(child.file) &&
            nonEmptyText(child.threadId) &&
            (child.parentThreadId === null || nonEmptyText(child.parentThreadId)) &&
            (child.agentPath === null || typeof child.agentPath === 'string') &&
            (child.openedAt === null || nonNegative(child.openedAt)) &&
            (child.startedAt === null || nonNegative(child.startedAt)) &&
            (child.threadSource === null || typeof child.threadSource === 'string') &&
            typeof child.backgroundReview === 'boolean',
        ))) &&
    Array.isArray(value.parents) &&
    Array.isArray(value.catalog) &&
    Array.isArray(value.repositoryRoots) &&
    value.repositoryRoots.every(fileName) &&
    Array.isArray(value.completed) &&
    value.completed.every(fileName) &&
    nonNegative(value.position) &&
    nonNegative(value.sequence) &&
    (value.protectedFile === undefined || fileName(value.protectedFile)) &&
    [...value.parents, ...value.catalog].every(
      (row: unknown) =>
        record(row) &&
        fileName(row.file) &&
        nonEmptyText(row.sessionId) &&
        (row.agent === 'claude' || row.agent === 'codex') &&
        nonNegative(row.size) &&
        nonNegative(row.mtimeMs),
    )
  );
}

// `readBytes` counts transcript and receipt relationship bytes. Receipt bytes also have a separate subtotal.
// `revalidationBytes` is the subtotal that re-hashes a transcript prefix an earlier scan read.
// A parent check counts every stat of a candidate source. A file count names each file once per measured pass.
// The dispatch visit count includes sessions whose held facts read nothing. The reread count excludes them.
// Times are wall milliseconds.
export interface DiscoveryCharges
  extends RelationshipCauseCounters, Record<import('./codex').CodexDispatchSpendProgress, number> {
  readBytes: number;
  receiptEntries?: number;
  receiptChecks?: number;
  receiptBytes?: number;
  // Launches whose read reached the lookup of both catalog rows, and launches that stopped at a requester outside the catalog.
  receiptLaunchesRead?: number;
  receiptLaunchesRejectedAtRequester?: number;
  // Launches that a proof of an earlier read settled. The scan read no file of them.
  receiptLaunchesProved?: number;
  // Launches whose proof a new worker took from the saved file, before any check of them.
  receiptProofsRestored?: number;
  // The event-loop turns that the receipt scan took.
  receiptScanTurns?: number;
  // Each receipt scan that opened at the first store entry in the request, split by why the worker's previous scan closed.
  // A scan with no earlier scan in its worker counts as a new worker. A scan after a completed scan also counts the first
  // reason that it could not reuse the completed scan.
  receiptScanOpens?: number;
  receiptScanOpensNewWorker?: number;
  receiptScanOpensAfterEpoch?: number;
  receiptScanOpensAfterStore?: number;
  receiptScanOpensAfterRefusal?: number;
  receiptScanOpensAfterCompletion?: number;
  receiptScanOpensAfterCompletionStore?: number;
  receiptScanOpensAfterCompletionAge?: number;
  receiptScanOpensAfterCompletionUnproved?: number;
  receiptScanOpensAfterCompletionRevision?: number;
  // Each receipt scan that reused a completed scan, and each launch that such a scan read again, counted when that read ends.
  // The unlinked launches are the part that ended without a link in the completed scan.
  receiptScanReuses?: number;
  receiptScanReuseLaunches?: number;
  receiptScanReuseLaunchesUnlinked?: number;
  // Each launch without a link that names both identities and that a reused scan holds, by the stop of its last read. It
  // counts whether the scan reads it again or not.
  receiptScanReuseUnlinkedSession?: number;
  receiptScanReuseUnlinkedFile?: number;
  receiptScanReuseUnlinkedPath?: number;
  receiptScanReuseUnlinkedOpening?: number;
  // Launches that the receipt scan skipped because the key index places them outside the repository scope, launches that
  // the worker added to the key index, and indexings that reached their end.
  receiptLaunchesSkippedByScope?: number;
  receiptKeysIndexed?: number;
  receiptKeyIndexings?: number;
  // Each reused scan that followed a moved store or owed launches. A young follow reads the store at once, while a store
  // directory is too young to prove a revision. An unproved reused scan saw the revision move or read none. Root and cache
  // name the part that the follow read.
  // The names are the root entries that follows listed, and the changed names are the launches whose names differed.
  // The launches are the reads that follows sent. The owed launches are the size of the owed set at each complete reply.
  receiptScanFollows?: number;
  receiptScanFollowsYoung?: number;
  receiptScanFollowsUnproved?: number;
  receiptScanFollowsRoot?: number;
  receiptScanFollowsCache?: number;
  receiptScanFollowNames?: number;
  receiptScanFollowNamesChanged?: number;
  receiptScanFollowLaunches?: number;
  receiptScanOwedLaunches?: number;
  // A complete reply that leaves membership unsettled counts each branch that asked for another pass. The worker skips the
  // unread check once another branch asked.
  unsettledUnfinishedSources?: number;
  unsettledDeferredSources?: number;
  unsettledUnreadSources?: number;
  unsettledChangedSources?: number;
  unsettledParentChanges?: number;
  // Each dispatched window of a reply, each spend-only request among them, and each settled root whose file kept its
  // revision, which a spend-only pass passes over without a visit.
  dispatchSpendPasses?: number;
  dispatchSpendOnlyPasses?: number;
  dispatchSpendSettledSkips?: number;
  // Each root that a spend-only pass returns with its held facts and no visit, because the pass spent its spend slice first.
  dispatchSpendHeldRoots?: number;
  // Each finished source that a discovery epoch reads again. A changed source moved its size, time or identity. A metadata
  // rescan kept them and moved only its change time or its saved evidence.
  transcriptRescans?: number;
  transcriptRescansChanged?: number;
  transcriptRescansMetadata?: number;
  revalidationBytes?: number;
  hits: number;
  resets: number;
  quanta: number;
  dispatchRetries: number;
  parentChecks: number;
  parentCheckMs: number;
  childHeadFiles: number;
  childHeadBytes: number;
  childHeadMs: number;
  dispatchSpendVisits: number;
  dispatchSpendRereads: number;
  dispatchSpendFiles: number;
  dispatchSpendBytes: number;
  dispatchSpendMs: number;
  // The dispatched window's bytes by reader. Its other reads, such as subagent metadata, make up the rest of dispatchSpendBytes.
  dispatchPersonBytes: number;
  dispatchAggregateBytes: number;
  dispatchClaudeSpendBytes: number;
  // The pass budget left after each Codex aggregate that read and stopped unfinished, summed over the stops in the exhaustion fields.
  dispatchAggregateRemainingBytes: number;
  dispatchAggregateRemainingMs: number;
  // Dispatched visits whose spend read opened at byte 0 after the root's previous read ended past byte 0.
  dispatchSpendRootRestarts: number;
  // The worker's time for the request, and the read whose limit ended a pass before the dispatched window.
  passMs: number;
  transcriptPassEnds: number;
  receiptPassEnds: number;
  otherPassEnds: number;
}
// One dispatched root's share of the dispatch charges in one complete discovery reply, keyed by its session ID.
// `bytes` covers the reads of the root's visits. `rereads`, `rootWaits`, `restarts` and `remainingBytes` are the root's
// shares of `dispatchSpendRereads`, `dispatchSpendRootWaits`, `dispatchSpendRootRestarts` and `dispatchAggregateRemainingBytes`.
// A Claude spend read always opens at byte 0, so every Claude visit that reads spend after an earlier read restarts.
// `size` is the root file's size at the root's visit, or null when the visit could not read it. It is never a descendant's size.
export interface DispatchRootCharges {
  agent: 'claude' | 'codex';
  passes: number;
  bytes: number;
  rereads: number;
  rootWaits: number;
  restarts: number;
  remainingBytes: number;
  size: number | null;
}
// One verified child transcript whose recorded edits a file action needs.
// The revision is the child's spend file version, the same revision its summary figures carry.
// A Codex source also names the thread and parent thread its catalog entry proved, which the opening record read must repeat.
export type ChildEditSource =
  | { agent: 'claude'; file: string; revision: string }
  | { agent: 'codex'; file: string; revision: string; threadId: string; parentThreadId: string | null };

// One requested file's recorded edits in a child transcript, in record order, keyed as the child summary keys its files.
// The span covers the child turns that edited the file.
export interface ChildFileEdits {
  key: string;
  edits: import('./transcript').EditRecord[];
  startedAt?: number;
  endedAt?: number;
}

// The largest child transcript a file action reads, the same bound as one whole-file rail read.
export const CHILD_EDIT_READ_BYTES = INITIAL_RAIL_READ_BYTES;

export type ProgressiveRequest =
  | { kind: 'codex-context'; session: SessionFile }
  // Saves a window's Codex opening records into the shared file, which the worker reads, merges and writes.
  | { kind: 'codex-openings-save'; save: import('./codexopenings').CodexOpeningsSaveRequest }
  | { kind: 'child-file-edits'; source: ChildEditSource; keys: string[]; folders: string[] }
  | ({ kind: 'commit-repositories' } & CommitRepositoryRequest)
  | {
      kind: 'claude-children';
      parents: SessionFile[];
      catalog?: SessionFile[];
      codexChildren?: import('./codex').CodexSubagentFile[];
      repositoryRoots: string[];
      referenceEntries?: Array<[string, ClaudeChildReferenceCacheEntry]>;
      relationshipRejections?: string[];
      discovery?: DiscoveryCheckpoint;
      discoveryBytes?: number;
      quantumBytes?: number;
      // The worker replies at the first receipt slice boundary. The host waits on this request for its catalog.
      sliceReply?: true;
      // Reads only the spend and person facts of the dispatch references of the last complete reply.
      spendOnly?: true;
      // The complete host set of compressed rollouts, sent once per host revision and worker.
      compressed?: string[];
      compressedStores?: import('./compressedstore').CompressedStorePaths;
    }
  | {
      kind: 'compressed-adopt';
      adoption: import('./compressedstore').CompressedAdoptionInput;
      stores: import('./compressedstore').CompressedStorePaths;
    }
  | {
      kind: 'compressed-load';
      stores: import('./compressedstore').CompressedStorePaths;
      // Present once the first render and the first pass ended. The worker starts the backfill on it.
      backfill?: { workspace: string; roots: string[]; launch: string };
      // Offsets and entries that a new worker takes in place of reading the whole store.
      resume?: import('./compressedstore').CompressedLoadResume;
    }
  | { kind: 'metadata'; session: SessionFile; opening?: CodexSessionMeta | null; tailBytes?: number }
  | {
      kind: 'metadata-recovery';
      session: SessionFile;
      opening?: CodexSessionMeta | null;
      sliceBytes: number;
      eligible: string[];
      retainedBytes?: number;
      recordBytes?: number;
      reduceAboveBytes?: number;
    }
  | { kind: 'starts'; session: SessionFile; agentRunScan?: AgentRunScan }
  // Runs the Git command of the repository scope in `folder` with the environment that the host held at the request.
  // `deadlineAt` is the time of `Date.now` after which the host accepts no reply.
  | { kind: 'worktree-list'; folder: string; args: string[]; env: NodeJS.ProcessEnv; deadlineAt: number }
  | { kind: 'window'; input: ProgressiveInput; checkpoint?: ProgressiveCheckpoint }
  | {
      kind: 'retained';
      input: ProgressiveInput;
      pages: HistoryPage[];
      structuralAgentIds?: readonly string[];
      hidden?: HiddenTurnFields[];
      // True when the last page is the newest window, so no later turn follows its last turn.
      endsAtNewest?: boolean;
    }
  // `targetTurns` is the most turns that the page returns. Absent asks for 20. An `early` read of a Claude session waits at
  // its pauses for the window requests of Claude sessions, and holds back a long parse until `pressSpare`.
  | {
      kind: 'page';
      input: ProgressiveInput;
      cursor: ProgressiveCursor | null;
      target?: undefined;
      targetTurns?: number;
      early?: boolean;
    }
  // The page ends with the target turn.
  | {
      kind: 'page';
      input: ProgressiveInput;
      cursor: null;
      target?: HistoryTarget;
      targetTurns?: undefined;
      early?: boolean;
    };
// A backfill batch as the host receives it.
export type CompressedFactsBatch = import('./compressedstore').CompressedFactsPost & { backfillMs: number };

// The diagnostics of the worker. `workerWait` hears the kind, the post time and the arrival of each worker message that
// carries a post time, on the clock of `performance.timeOrigin + performance.now()`, before its callback runs. `bytes` is
// the `postedBytes` of a `compressedFacts` batch and null for every other kind. `workerStarted` hears each start that did
// not throw.
export interface WorkerTiming {
  workerWait(kind: string, postedAt: number, arrivedAt: number, bytes: number | null): void;
  workerStarted(): void;
  workerEnded?(cause: WorkerEndCause, kind?: ProgressiveRequest['kind']): void;
  workerKept?(cause: 'abort' | 'deadline', kind: ProgressiveRequest['kind']): void;
  firstScanOpen?(): boolean;
}

const CANCEL_REPLY_MS = 10_000;

type WorkerEndCause =
  | 'abort'
  | 'deadline'
  | 'idle'
  | 'error'
  | 'exit'
  | 'shutdown'
  | 'openings-save'
  | 'dispose'
  | 'panel-close';

export type ProgressiveValue =
  | {
      kind: 'compressed-adopt';
      adopted: boolean;
      // The entry as the writer stored it, in display form. `fullBytes` and `postedBytes` measure it as JSON.
      entry: import('./compressedstore').CompressedFactDisplay;
      // True when the entry's line is on disk.
      durable: boolean;
      writeBytes: number;
      fullBytes: number;
      postedBytes: number;
    }
  | ({
      kind: 'compressed-load';
      done: boolean;
      // On the final reply: the bytes this reply covers in each store file.
      consumed?: [string, number][];
      // On the final reply: the names the poll read that hold no facts.
      nameOnly?: string[];
      // On the final reply: the size of the list that waited for this first load, which the worker now records.
      heldNamesRecorded?: number;
      // On the final reply: the bytes of the complete lines that the poll of this request consumed from the facts store,
      // and the entries among them that the follower accepts. The version probe of a new file is in neither.
      readBytes?: number;
      readRecords?: number;
      // The largest used heap of the worker in MiB that this request read, at the end of its poll and at each post.
      workerHeapMB?: number;
    } & import('./compressedstore').CompressedFactsPost)
  | { kind: 'codex-context'; estimate: import('./codexcontext').CodexContextResult | null }
  | { kind: 'codex-openings-save'; status: import('./codexopenings').CodexOpeningsSaveStatus }
  | {
      kind: 'child-file-edits';
      // `stale` means the child transcript changed from the requested revision before or during the read,
      // or a Codex record names a thread or parent other than the requested ones. `unreadable` means the read failed partway.
      status: 'complete' | 'stale' | 'too-large' | 'unreadable' | 'cancelled';
      source: ChildEditSource;
      files: ChildFileEdits[];
    }
  | ({ kind: 'commit-repositories' } & CommitRepositoryReply)
  | {
      kind: 'claude-children';
      // How the worker took the `compressed` list of the request.
      compressedNames?: 'held' | 'recorded';
      compatibility?: string;
      references: ClaudeChildSessionReference[];
      children: ClaudeChildSessionFile[];
      referenceEntries: Array<[string, ClaudeChildReferenceCacheEntry]>;
      dispatchFacts: DispatchSessionFacts[];
      complete: boolean;
      continuation: boolean;
      // True when no catalog member or relationship asks for another pass. A reply with `continuation` and
      // `membershipSettled` publishes the catalog while dispatched spend stays unfinished.
      membershipSettled?: boolean;
      charges?: DiscoveryCharges;
      dispatchRoots?: Record<string, DispatchRootCharges>;
      roots?: SessionFile[];
      scope?: string[];
      // The device and inode of the receipt store directory that the receipt scan read. Empty when the store was missing.
      receiptStore?: string;
      // What the receipt scan of this pass observed, or absent when the pass proves nothing about a later store state.
      receiptRevision?: import('./dispatchreceipts').DispatchStoreRevision;
      checkpoint?: DiscoveryCheckpoint;
    }
  | {
      kind: 'claude-children-delta';
      compressedNames?: 'held' | 'recorded';
      referenceEntries: Array<[string, ClaudeChildReferenceCacheEntry]>;
      checkpoint?: DiscoveryCheckpoint;
      epoch: string;
      parserVersion: number;
      sequence: number;
      position: number;
      protectedFile?: string;
      completed: Array<[string, boolean]>;
      continuation: true;
      charges: DiscoveryCharges;
    }
  | {
      kind: 'dispatch-spend';
      // False when the worker holds no complete reply for the requested roots, so full discovery has to run.
      held: false;
    }
  | {
      kind: 'dispatch-spend';
      held: true;
      dispatchFacts: DispatchSessionFacts[];
      continuation: boolean;
      // Saved facts that the pass settled or dropped, by reference row key. Null drops the row's saved facts.
      savedDispatch: Array<[string, import('./derivedcache').SavedDispatchFacts | null]>;
      charges: DiscoveryCharges;
      dispatchRoots: Record<string, DispatchRootCharges>;
    }
  | {
      kind: 'claude-children-progress';
      compressedNames?: 'held' | 'recorded';
      referenceEntries: Array<[string, ClaudeChildReferenceCacheEntry]>;
      checkpoint: DiscoveryCheckpoint;
      continuation: true;
      charges: DiscoveryCharges;
    }
  // `completed` and `known` count sources as the host counts a checkpoint. `receiptEntries` counts the receipt entries that
  // the request checked, and no visible text reads it.
  | { kind: 'discovery-status'; completed: number; known: number; receiptEntries: number }
  | {
      kind: 'metadata';
      entry: DerivedTitleEntry;
      coverage?: MetadataCoverage;
      repeatedMap?: 'map' | 'noMap';
      fullHead?: true;
      headReadOnBytes?: number;
    }
  | {
      kind: 'metadata-recovery';
      status: 'pending' | 'complete' | 'exhausted';
      readBytes: number;
      through: number;
      read?: SessionRead;
      reset?: boolean;
      // Set for a Claude transcript when the repeated-record map reached each record that a complete recovery judged.
      complete?: true;
    }
  // `complete` marks a Claude read that ended, when the repeated-record map reached each record that it judged.
  | { kind: 'starts'; starts: TurnStarts; agentRunScan?: AgentRunScan; complete?: true }
  // `stdout` is null when Git failed. `startMs` is the time that the worker spent in the synchronous start of the process.
  // `expired` means that the request reached the worker after its deadline, so the worker started no process.
  | { kind: 'worktree-list'; stdout: string | null; startMs: number; expired?: true }
  | {
      kind: 'window';
      read: SessionRead;
      checkpoint: ProgressiveCheckpoint;
      reset: boolean;
      appendFrom: FileRevision | null;
      readBytes: number;
      recoveryBytes?: number;
      recoveryPending?: boolean;
      retainedBytes: number;
      checkpointBytes: number;
      agentKey: string;
      structuralKey: string;
      structuralAgentIds?: readonly string[];
      // A compressed rollout whose decode ended inside a frame: the count of complete frames decoded.
      partial?: number;
      // Records of a compressed rollout that stayed too large after reduction, and whether one of them held usage.
      skippedRecords?: number;
      undercount?: true;
    }
  | {
      kind: 'page';
      page: HistoryPageOutcome<ProgressiveCursor>;
      recoveryBytes?: number;
      partial?: number;
      skippedRecords?: number;
      // Present on the page of a target only. True when the read held 11 complete later turns, or the end of a file that
      // did not grow, and the decode of a compressed rollout dropped no record. When false, the cost, the model,
      // and the states of tools and subagents of the target are not final.
      settled?: boolean;
    }
  // A page request with a target that gives no page, and why.
  | { kind: 'target-miss'; reason: HistoryTargetMiss; place?: HistoryTargetPlace; recoveryBytes: number }
  // A compressed rollout that does not decode or decodes past its cap. `unsupported` marks a Node.js without a decoder.
  | { kind: 'failed'; unsupported?: true }
  | { kind: 'retained'; pages: HistoryPage[] }
  // `unread` marks a request the worker refused before it opened the source.
  // `interrupted`: a release or a request for another compressed path stopped the decode, so the read can run again.
  | {
      kind: 'stale';
      agentRunScan?: AgentRunScan;
      recoveryBytes?: number;
      // As on a `metadata` value, for a read that the file changed under.
      headReadOnBytes?: number;
      unread?: true;
      interrupted?: true;
    };
export interface ProgressiveResult {
  generation: number;
  revision: FileRevision | null;
  value: ProgressiveValue;
  workerMemory?: WorkerMemory;
}

export interface WorkerMemory {
  heapUsed: number;
  heapTotal: number;
  heapLimit: number;
  external: number;
}

// Result order also indexes the hidden activity fields carried beside structured-cloned turns.
export function progressiveTurns(value: ProgressiveValue): readonly Turn[] {
  if (value.kind === 'window') return value.read.turns;
  if (value.kind === 'metadata-recovery') return value.read?.turns ?? [];
  if (value.kind === 'page' && value.page.kind === 'page') return value.page.turns;
  if (value.kind === 'retained') return value.pages.flatMap((page) => page.turns);
  return [];
}

export function sameProgressiveRevision(
  left: FileRevision,
  right: Pick<SessionFile, 'mtimeMs' | 'size'> & Partial<Pick<FileRevision, 'dev' | 'ino'>>,
): boolean {
  return (
    left.mtimeMs === right.mtimeMs &&
    left.size === right.size &&
    (right.dev === undefined || left.dev === right.dev) &&
    (right.ino === undefined || left.ino === right.ino)
  );
}

export function acceptsProgressiveResult(
  result: ProgressiveResult,
  generation: number,
  revision: Pick<SessionFile, 'mtimeMs' | 'size'> & Partial<Pick<FileRevision, 'dev' | 'ino'>>,
): boolean {
  return (
    result.generation === generation && result.revision !== null && sameProgressiveRevision(result.revision, revision)
  );
}

// The host keeps an older page or a target miss when the file is larger than the worker's last stat at the same device
// and inode.
// This check compares stats and reads no bytes.
export function acceptsGrownPage(
  result: ProgressiveResult,
  generation: number,
  revision: Pick<SessionFile, 'mtimeMs' | 'size'> & Partial<Pick<FileRevision, 'dev' | 'ino'>>,
): boolean {
  return (
    result.generation === generation &&
    result.revision !== null &&
    ((result.value.kind === 'page' && result.value.page.kind === 'page') || result.value.kind === 'target-miss') &&
    result.revision.dev === revision.dev &&
    result.revision.ino === revision.ino &&
    revision.size > result.revision.size
  );
}

// `previousBodyHash` is the body hash of the previous checkpoint, and a compressed rollout keeps its pages only while
// the hash stays the same.
export function preservesLoadedHistory(
  previousRevision: FileRevision,
  result: ProgressiveResult,
  previousBodyHash?: string,
): boolean {
  return (
    result.revision !== null &&
    result.value.kind === 'window' &&
    result.value.checkpoint.bodyHash === previousBodyHash &&
    (sameProgressiveRevision(result.revision, previousRevision) ||
      (result.value.appendFrom !== null && sameProgressiveRevision(result.value.appendFrom, previousRevision)))
  );
}

export interface WorkerFailure {
  role: 'session-reader';
  threadId: number | null;
  reason: 'request' | 'error' | 'exit';
  name: string;
  code: string | null;
  exitCode: number | null;
  pendingCount: number;
  active: WorkerRequestObservation[];
  memory: {
    scope: 'session-reader worker thread';
    threadId: number | null;
    requestId: number | null;
    observed: WorkerMemory | null;
    ageSinceReceiptMs: number | null;
  };
}

interface WorkerRequestObservation {
  id: number;
  generation: number;
  kind: ProgressiveRequest['kind'];
  ageMs: number;
  status: 'pending';
  // Window requests only. Host milliseconds from the request until the worker's start acknowledgment arrived.
  enteredAfterMs?: number | null;
}

// Durations on the worker thread's monotonic clock. `enterMs` runs from receipt to the read start, including the revision check.
// `readMs` is the wall interval of the read. Work counted in `during` interleaves with it, so it is not the read's own CPU time.
// `replyMs` runs from the last earlier stage to the reply post and excludes structured cloning.
export interface WorkerWindowRead {
  enterMs: number | null;
  readMs: number | null;
  replyMs: number;
  // Other requests in progress on the worker when the read arrived, by kind.
  atReceipt: Partial<Record<ProgressiveRequest['kind'], number>>;
  discoveryWaiting: boolean;
  // Counts of other worker events between receipt and reply.
  during: {
    received: Partial<Record<ProgressiveRequest['kind'], number>>;
    finished: Partial<Record<ProgressiveRequest['kind'], number>>;
    discoveryProgress: number;
    repeatedCoverage: number;
  };
}

export interface WindowReadObservation {
  id: number;
  generation: number;
  agent: SessionFile['agent'];
  outcome: 'window' | 'stale' | 'error' | 'superseded' | 'cancelled' | 'stopped' | 'failed';
  // Host milliseconds from the request until its settlement. Host and worker clocks share no origin, so only durations leave either side.
  hostMs: number;
  enteredAfterMs: number | null;
  worker: WorkerWindowRead | null;
}

const RECENT_WINDOW_READS = 4;
// A request that a stopping worker still answers.
interface EndingSave {
  resolve(value: ProgressiveResult | null): void;
  dispose(): void;
}
// How long a stopping worker that opened a store has to release its leases before the host ends it.
const STORE_RELEASE_MS = 250;

export function workerErrorIdentity(error: unknown): { name: string; code: string | null } {
  const value = error && typeof error === 'object' ? (error as { name?: unknown; code?: unknown }) : {};
  const identifier = (part: unknown) =>
    typeof part === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(part) ? part : null;
  return { name: identifier(value.name) ?? 'Error', code: identifier(value.code) };
}

// One discovery message that crossed the worker boundary, as the host saw it. `jsonBytes` is a content proxy that is
// present only while JSON measurement is on.
export type DiscoveryTransportSample =
  | { kind: 'request'; postMs: number; jsonBytes?: number; gapMs?: number; referenceSeed?: true }
  | { kind: 'reply'; final: boolean; jsonBytes?: number; roundTripMs?: number };

/** One execution boundary. The provider owns checkpoints and admitted pages. */
export class ProgressiveWorker {
  readonly transport = { requests: 0, replies: 0, postMs: 0, jsonMs: 0, requestJsonBytes: 0, replyJsonBytes: 0 };
  private worker: Worker | null = null;
  private dispatchSpends = new Map<string, { entry: import('./codex').CodexDispatchSpendEntry; bytes: number }>();
  private dispatchSpendBytes = 0;
  private dispatchSeedThread: number | null = null;
  // The worker thread that answered a discovery request that carried the host's reference entries.
  private referenceSeedThread: number | null = null;
  private nextId = 0;
  private discoveryActive = false;
  private discoveryWaiter?: { start(): void; cancel(): void };
  // When the last final discovery reply that asked for another pass arrived, on the clock of `unmeasuredNow`. The next
  // discovery request reads and clears it, and so do `stop` and `endDiscoveryReplyGap`.
  private discoveryReplyAt?: number;
  private state: 'idle' | 'running' | 'cancelled' | 'failed' = 'idle';
  private lastFailure: WorkerFailure | null = null;
  private workerMemory: WorkerMemory | null = null;
  private workerMemoryAt = 0;
  private workerThreadId: number | null = null;
  // True when the running worker took a request that opens a store, so a stop gives it time to release the lease.
  private workerOpenedStores = false;
  // The thread of the running worker, or null when no worker runs.
  get currentThreadId(): number | null {
    return this.worker ? this.workerThreadId : null;
  }
  private workerMemoryThreadId: number | null = null;
  private workerMemoryRequestId: number | null = null;
  private recentWindows: WindowReadObservation[] = [];
  private readonly worktreeLists = new Set<Promise<WorktreeListOutcome>>();
  private disposal?: 'saving-openings' | 'closed';
  private discoveryYieldHeld = false;
  private readonly heldRequests = new Set<{
    kind: ProgressiveRequest['kind'];
    start(): void;
    settle(error?: Error): void;
  }>();
  private readonly cancelReplies = new Map<
    number,
    {
      timer: ReturnType<typeof setTimeout>;
      immediate?: ReturnType<typeof setImmediate>;
      cause: 'abort' | 'deadline';
      kind: ProgressiveRequest['kind'];
    }
  >();
  private keepaliveIdleStop?: () => void;
  // The controller of the running spare read.
  private spare?: AbortController;
  // The last ended spare read, until the worker answers its cancel or ends.
  private endingSpare?: number;
  private freeWaiter?: () => void;

  get awaitingCancelReply(): boolean {
    return this.cancelReplies.size > 0;
  }

  private pending = new Map<
    number,
    {
      generation: number;
      kind: ProgressiveRequest['kind'];
      signal: AbortSignal;
      started: number;
      // When the host began to post the request, on the clock of `unmeasuredNow`.
      posted?: number;
      // True when the request carries the host's reference entries.
      referenceSeed?: true;
      window?: { agent: SessionFile['agent']; entered: number | null };
      resolve(value: ProgressiveResult | null): void;
      reject(error: Error): void;
      dispose(): void;
      progress?(value: ProgressiveResult): void;
    }
  >();

  constructor(
    private readonly source?: string,
    private readonly measureJson: () => boolean = () => false,
    // Hears each file whose repeated-record map in the worker reaches the end of the file.
    private readonly onRepeatedCoverage?: (file: string) => void,
    private readonly onFailure?: (failure: WorkerFailure) => void,
    private readonly onDiscoveryTransport?: (sample: DiscoveryTransportSample) => void,
    // Counts each zstd decoder before the worker creates it.
    private readonly onCompressedDecode?: () => void,
    // Adds the bytes of store writes that no reply reports.
    private readonly onCompressedStoreWrite?: (bytes: number) => void,
    // Hears each batch of entries that the backfill published.
    private readonly onCompressedFacts?: (batch: CompressedFactsBatch) => void,
    // Times one synchronous host step under a name.
    private readonly hostStep: <T>(name: string, run: () => T) => T = (_name, run) => run(),
    // Hears the wait of each worker message and each worker start.
    private readonly timing?: WorkerTiming,
    // Hears each message of the proof counters. A message of a stopped worker holds no gauge.
    private readonly onCompressedProofs?: (counts: CompressedProofCounts) => void,
  ) {}

  snapshot(): {
    role: 'session-reader';
    threadId: number | null;
    state: 'idle' | 'running' | 'cancelled' | 'failed';
    pendingCount: number;
    waitingDiscovery: boolean;
    active: WorkerRequestObservation[];
    recentWindows: WindowReadObservation[];
    lastFailure: WorkerFailure | null;
    memory: WorkerFailure['memory'];
  } {
    const active: WorkerRequestObservation[] = [];
    const now = performance.now();
    for (const [id, held] of this.pending) {
      active.push({
        id,
        generation: held.generation,
        kind: held.kind,
        ageMs: Math.max(0, now - held.started),
        status: 'pending',
        ...(held.window
          ? { enteredAfterMs: held.window.entered === null ? null : held.window.entered - held.started }
          : {}),
      });
      if (active.length === 8) break;
    }
    return {
      role: 'session-reader',
      threadId: this.worker ? this.workerThreadId : null,
      state: this.state,
      pendingCount: this.pending.size,
      waitingDiscovery: !!this.discoveryWaiter,
      active,
      recentWindows: [...this.recentWindows],
      lastFailure: this.lastFailure,
      memory: {
        scope: 'session-reader worker thread',
        threadId: this.workerMemoryThreadId,
        requestId: this.workerMemoryRequestId,
        observed: this.workerMemory,
        ageSinceReceiptMs: this.workerMemory ? Math.max(0, now - this.workerMemoryAt) : null,
      },
    };
  }

  private settleWindow(
    id: number,
    held: { generation: number; started: number; window?: { agent: SessionFile['agent']; entered: number | null } },
    outcome: WindowReadObservation['outcome'],
    worker: WorkerWindowRead | null = null,
  ): void {
    if (!held.window) return;
    this.recentWindows.push({
      id,
      generation: held.generation,
      agent: held.window.agent,
      outcome,
      hostMs: performance.now() - held.started,
      enteredAfterMs: held.window.entered === null ? null : held.window.entered - held.started,
      worker,
    });
    if (this.recentWindows.length > RECENT_WINDOW_READS) this.recentWindows.shift();
  }

  private failure(reason: WorkerFailure['reason'], error: unknown, exitCode: number | null = null): WorkerFailure {
    const { role, threadId, active, pendingCount, memory } = this.snapshot();
    const failure = { role, threadId, reason, ...workerErrorIdentity(error), exitCode, active, pendingCount, memory };
    this.lastFailure = failure;
    this.onFailure?.(failure);
    return failure;
  }

  private countTransport(value: unknown, reply: boolean): number | undefined {
    this.transport[reply ? 'replies' : 'requests']++;
    if (!this.measureJson()) return undefined;
    const started = performance.now();
    const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    this.transport.jsonMs += performance.now() - started;
    this.transport[reply ? 'replyJsonBytes' : 'requestJsonBytes'] += bytes;
    return bytes;
  }

  // The host clock less the time of every JSON measurement so far. A span on this clock excludes each measurement inside it.
  private unmeasuredNow(): number {
    return performance.now() - this.transport.jsonMs;
  }

  // The round trip runs from the start of the post to the arrival of the final reply, error replies included. The gap runs
  // from the arrival of a final reply that asks for another pass to the start of the next discovery request. Both spans use
  // the clock of `unmeasuredNow`, so JSON measurement adds to neither. A final reply asks for another pass when it is
  // partial or when it continues. An error reply asks for none.
  private discoveryReply(
    held: { kind: ProgressiveRequest['kind']; posted?: number },
    result: ProgressiveResult | undefined,
    jsonBytes: number | undefined,
    final: boolean,
    arrived: number,
  ): void {
    if (held.kind !== 'claude-children') return;
    this.onDiscoveryTransport?.({
      kind: 'reply',
      final,
      ...(jsonBytes === undefined ? {} : { jsonBytes }),
      ...(final && held.posted !== undefined ? { roundTripMs: arrived - held.posted } : {}),
    });
    if (!final) return;
    const value = result?.value;
    const more =
      value?.kind === 'claude-children-progress' ||
      value?.kind === 'claude-children-delta' ||
      ((value?.kind === 'claude-children' || value?.kind === 'dispatch-spend') &&
        'continuation' in value &&
        value.continuation);
    this.discoveryReplyAt = more ? arrived : undefined;
  }

  // The host stops handling the last discovery reply and waits, such as for a visible panel. The time until the next
  // discovery request is then no reply gap.
  endDiscoveryReplyGap(): void {
    this.discoveryReplyAt = undefined;
  }

  yieldDiscovery(): void {
    if (this.cancelReplies.size) this.discoveryYieldHeld = true;
    else this.worker?.postMessage({ yieldDiscovery: true });
  }

  retainMetadataRecovery(sessionIds: string[]): void {
    this.worker?.postMessage({ metadataEligible: sessionIds });
  }

  // Drop the decoded body of the compressed rollout `file`. The worker ignores a release of a body that it does not hold.
  releaseCompressedBody(file: string): void {
    this.worker?.postMessage({ releaseBody: file });
  }

  // Runs one save of the shared Codex opening records in the worker. Null means that the save got no answer.
  async saveCodexOpenings(
    save: import('./codexopenings').CodexOpeningsSaveRequest,
  ): Promise<import('./codexopenings').CodexOpeningsSaveStatus | null> {
    const result = await this.run({ kind: 'codex-openings-save', save }, 0, new AbortController().signal);
    return result?.value.kind === 'codex-openings-save' ? result.value.status : null;
  }

  // Runs one worktree list of the repository scope in the running worker, with the environment that the host holds now.
  // Returns null when no worker runs. A held list can start the replacement worker after a cancel reply deadline.
  // A list with no reply after WORKTREE_LIST_DEADLINE_MS settles as `expired`. Its expiry leaves the worker running.
  // Both sides use Date.now for the deadline. The worker starts no Git process after the deadline.
  listWorktrees(folder: string, args: string[]): Promise<WorktreeListOutcome> | null {
    if (!this.worker) return null;
    const controller = new AbortController();
    const env = { ...process.env };
    const deadlineAt = Date.now() + WORKTREE_LIST_DEADLINE_MS;
    const list = new Promise<WorktreeListOutcome>((resolve) => {
      const deadline = setTimeout(() => {
        resolve({ kind: 'expired' });
        controller.abort();
      }, WORKTREE_LIST_DEADLINE_MS);
      deadline.unref?.();
      // A settlement at or past the deadline is an expiry, also when the host takes it before the timer callback runs.
      const settle = (outcome: WorktreeListOutcome) => {
        clearTimeout(deadline);
        resolve(Date.now() >= deadlineAt ? { kind: 'expired' } : outcome);
      };
      this.run({ kind: 'worktree-list', folder, args, env, deadlineAt }, 0, controller.signal).then(
        (result) =>
          settle(
            result?.value.kind !== 'worktree-list'
              ? { kind: 'transport' }
              : result.value.expired
                ? { kind: 'expired' }
                : { kind: 'answered', stdout: result.value.stdout, startMs: result.value.startMs },
          ),
        () => settle({ kind: 'transport' }),
      );
    });
    this.worktreeLists.add(list);
    const forget = () => this.worktreeLists.delete(list);
    void list.then(forget, forget);
    return list;
  }

  // The caller can stop waiting at once. Forward cancellation once the worktree lists on this thread settle.
  runKeepaliveWindow(
    input: ProgressiveInput,
    generation: number,
    signal: AbortSignal,
  ): Promise<ProgressiveResult | null> {
    if (signal.aborted) return Promise.resolve(null);
    const read = new AbortController();
    const result = this.run({ kind: 'window', input }, generation, read.signal);
    let abort!: () => void;
    const cancelled = new Promise<null>((resolve) => {
      abort = () => {
        resolve(null);
        if (this.cancelReplies.size) read.abort();
        else void this.afterWorktreeLists(this.worker, () => read.abort());
      };
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    return Promise.race([result, cancelled]).finally(() => signal.removeEventListener('abort', abort));
  }

  stopAfterKeepaliveRead(canStop: () => boolean): void {
    const worker = this.worker;
    if (!worker || !canStop()) return;
    void this.afterWorktreeLists(worker, () => {
      if (this.worker !== worker) return;
      if (this.awaitingCancelReply) {
        this.keepaliveIdleStop = () => {
          if (this.worker === worker) this.stopAfterKeepaliveRead(canStop);
        };
      } else if (this.idle && canStop()) {
        this.stop('idle');
      }
    });
  }

  private async afterWorktreeLists(worker: Worker | null, run: () => void): Promise<void> {
    while (this.worker === worker && this.worktreeLists.size) await Promise.allSettled(this.worktreeLists);
    run();
  }

  run(
    request: ProgressiveRequest,
    generation: number,
    signal: AbortSignal,
    progress?: (value: ProgressiveResult) => void,
  ): Promise<ProgressiveResult | null> {
    const result = this.admit(request, generation, signal, progress);
    if (this.spare && this.spare.signal !== signal) this.spare.abort();
    const wake = () => this.wakeFreeWaiter();
    result.then(wake, wake);
    return result;
  }

  // Run a read that the next request of any kind ends. Its end leaves the worker running with its caches. The caller
  // checks `free` first.
  runSpare(
    request: ProgressiveRequest,
    generation: number,
    controller: AbortController,
  ): Promise<ProgressiveResult | null> {
    this.spare = controller;
    return this.run(request, generation, controller.signal).finally(() => {
      if (this.spare === controller) this.spare = undefined;
    });
  }

  // Make the running spare read an ordinary request.
  keepSpare(): void {
    this.spare = undefined;
  }

  // Tell the worker that a press needs the early read of `signal`, so a long parse of it can run.
  pressSpare(signal: AbortSignal): void {
    for (const [id, held] of this.pending) if (held.signal === signal) this.worker?.postMessage({ pressed: id });
  }

  // True when the worker has no request at all and answered the cancel of the last spare read, so a spare read can start.
  // A step of an ended read holds the thread to its end, and reads that start in that time would line up before the next
  // request.
  get free(): boolean {
    return this.idle && !this.pending.size && this.endingSpare === undefined;
  }

  // Call `start` once, after a request or the wait for a cancel reply ends and leaves the worker free. A later call
  // replaces the earlier one.
  whenFree(start: () => void): void {
    this.freeWaiter = start;
  }

  // Call the waiter of `whenFree` when the worker is free.
  wakeFreeWaiter(): void {
    if (!this.freeWaiter) return;
    // The caller of the ended request can send its next one first.
    setImmediate(() => {
      if (!this.free) return;
      const start = this.freeWaiter;
      this.freeWaiter = undefined;
      start?.();
    });
  }

  private admit(
    request: ProgressiveRequest,
    generation: number,
    signal: AbortSignal,
    progress?: (value: ProgressiveResult) => void,
  ): Promise<ProgressiveResult | null> {
    if (signal.aborted || (this.disposal && (this.disposal === 'closed' || request.kind !== 'codex-openings-save')))
      return Promise.resolve(null);
    if (this.cancelReplies.size) {
      return new Promise((resolve, reject) => {
        const remove = () => {
          this.heldRequests.delete(held);
          signal.removeEventListener('abort', cancel);
        };
        const cancel = () => held.settle();
        const held = {
          kind: request.kind,
          start: () => {
            remove();
            try {
              resolve(this.run(request, generation, signal, progress));
            } catch (error) {
              reject(error);
            }
          },
          settle: (error?: Error) => {
            remove();
            if (error) reject(error);
            else resolve(null);
          },
        };
        this.heldRequests.add(held);
        signal.addEventListener('abort', cancel, { once: true });
      });
    }
    if (request.kind !== 'claude-children') return this.runAdmitted(request, generation, signal, progress);
    return new Promise((resolve, reject) => {
      const start = () => {
        signal.removeEventListener('abort', cancel);
        this.discoveryActive = true;
        void this.runAdmitted(request, generation, signal, progress)
          .then(resolve, reject)
          .finally(() => {
            this.discoveryActive = false;
            const waiting = this.discoveryWaiter;
            this.discoveryWaiter = undefined;
            waiting?.start();
          });
      };
      const cancel = () => {
        signal.removeEventListener('abort', cancel);
        if (this.discoveryWaiter === waiting) this.discoveryWaiter = undefined;
        resolve(null);
      };
      const waiting = { start, cancel };
      if (this.discoveryActive) {
        this.discoveryWaiter?.cancel();
        this.discoveryWaiter = waiting;
        signal.addEventListener('abort', cancel, { once: true });
        // The worker holds a yield until a discovery request ends, so only a request that has not replied receives one.
        if ([...this.pending.values()].some((held) => held.kind === 'claude-children')) this.yieldDiscovery();
      } else start();
    });
  }

  private runAdmitted(
    request: ProgressiveRequest,
    generation: number,
    signal: AbortSignal,
    progress?: (value: ProgressiveResult) => void,
  ): Promise<ProgressiveResult | null> {
    if (signal.aborted) {
      return Promise.resolve(null);
    }
    if (!this.worker) {
      let worker: Worker;
      try {
        const source =
          this.source ??
          this.hostStep('workerSourceDecode', () =>
            brotliDecompressSync(Buffer.from(PROGRESSIVE_WORKER_BROTLI, 'base64')).toString('utf8'),
          );
        worker = this.hostStep('workerStart', () => new Worker(source, { eval: true, name: 'arc-session-reader' }));
      } catch (error) {
        this.state = 'failed';
        this.failure('error', error);
        return Promise.reject(error);
      }
      this.timing?.workerStarted();
      this.worker = worker;
      this.workerThreadId = worker.threadId;
      this.workerOpenedStores = false;
      this.workerMemory = null;
      this.workerMemoryThreadId = null;
      this.workerMemoryRequestId = null;
      this.state = 'running';
      let terminalFailure: WorkerFailure | null = null;
      worker.on(
        'message',
        (message: {
          id: number;
          result?: ProgressiveResult;
          hidden?: { turns: HiddenTurnFields[]; redefinesDetail: boolean };
          error?: { name: string; code: string | null };
          progress?: boolean;
          windowEntered?: boolean;
          windowRead?: WorkerWindowRead;
          cancelled?: number;
          repeatedCoverage?: string;
          dispatchSpend?: [string, import('./codex').CodexDispatchSpendEntry];
          compressedDecode?: number;
          compressedStoreWrite?: number;
          compressedFacts?: CompressedFactsBatch;
          compressedProofs?: CompressedProofCounts;
          postedAt?: number;
        }) => {
          if (message.cancelled !== undefined) {
            if (this.worker !== worker) return;
            if (typeof message.postedAt === 'number')
              this.timing?.workerWait('cancelled', message.postedAt, performance.timeOrigin + performance.now(), null);
            if (message.cancelled === this.endingSpare) {
              this.endingSpare = undefined;
              this.wakeFreeWaiter();
            }
            const reply = this.cancelReplies.get(message.cancelled);
            if (!reply) return;
            clearTimeout(reply.timer);
            clearImmediate(reply.immediate);
            this.cancelReplies.delete(message.cancelled);
            this.hostStep('workerMessage:cancelled', () => this.timing?.workerKept?.(reply.cause, reply.kind));
            this.startHeldRequests();
            const stop = this.keepaliveIdleStop;
            this.keepaliveIdleStop = undefined;
            stop?.();
            return;
          }
          const arrivedAt = performance.timeOrigin + performance.now();
          const kind = message.compressedFacts
            ? 'compressedFacts'
            : message.compressedStoreWrite !== undefined
              ? 'compressedStoreWrite'
              : message.compressedDecode !== undefined
                ? 'compressedDecode'
                : message.dispatchSpend
                  ? 'dispatchSpend'
                  : message.repeatedCoverage !== undefined
                    ? 'repeatedCoverage'
                    : message.compressedProofs
                      ? 'compressedProofs'
                      : (this.pending.get(message.id)?.kind ?? 'unknown');
          // A message of a stopped worker records no wait.
          if (typeof message.postedAt === 'number' && this.worker === worker)
            this.timing?.workerWait(
              kind,
              message.postedAt,
              arrivedAt,
              message.compressedFacts ? message.compressedFacts.postedBytes : null,
            );
          this.hostStep(`workerMessage:${kind}`, () => {
            if (message.compressedFacts) {
              if (this.worker === worker) this.onCompressedFacts?.(message.compressedFacts);
              return;
            }
            if (message.compressedProofs) {
              const { work, gauges } = message.compressedProofs;
              this.onCompressedProofs?.({ work, gauges: this.worker === worker ? gauges : {} });
              return;
            }
            if (message.compressedStoreWrite !== undefined) {
              this.onCompressedStoreWrite?.(message.compressedStoreWrite);
              return;
            }
            if (message.compressedDecode !== undefined) {
              this.onCompressedDecode?.();
              if (!this.disposal) worker.postMessage({ compressedDecodeAck: message.compressedDecode });
              return;
            }
            if (message.dispatchSpend) {
              if (this.worker !== worker) return;
              const [file, entry] = message.dispatchSpend;
              const bytes = Buffer.byteLength(JSON.stringify(entry));
              this.dispatchSpendBytes -= this.dispatchSpends.get(file)?.bytes ?? 0;
              this.dispatchSpends.delete(file);
              if (bytes <= 32 * 1024 * 1024) {
                this.dispatchSpends.set(file, { entry, bytes });
                this.dispatchSpendBytes += bytes;
              }
              while (this.dispatchSpendBytes > 32 * 1024 * 1024 || this.dispatchSpends.size > 200) {
                const oldest = this.dispatchSpends.keys().next().value!;
                this.dispatchSpendBytes -= this.dispatchSpends.get(oldest)!.bytes;
                this.dispatchSpends.delete(oldest);
              }
              return;
            }
            if (message.repeatedCoverage !== undefined) {
              if (this.worker === worker) this.onRepeatedCoverage?.(message.repeatedCoverage);
              return;
            }
            const held = this.pending.get(message.id);
            if (!held || this.worker !== worker) {
              return;
            }
            // The worker takes the entries before it can send any result, so a result proves that the thread holds them. A
            // request that the worker drops unread sends no result.
            if (held.referenceSeed && message.result) this.referenceSeedThread = worker.threadId;
            if (message.windowEntered) {
              if (held.window) held.window.entered = performance.now();
              return;
            }
            if (message.result && message.result.generation !== held.generation) {
              if (!message.progress) {
                this.settleWindow(message.id, held, 'superseded', message.windowRead);
                this.pending.delete(message.id);
                held.dispose();
                held.resolve(null);
              }
              return;
            }
            const arrived = this.unmeasuredNow();
            const replyBytes = this.countTransport(message, true);
            const memory = message.result?.workerMemory;
            if (memory) {
              this.workerMemory = {
                heapUsed: memory.heapUsed,
                heapTotal: memory.heapTotal,
                heapLimit: memory.heapLimit,
                external: memory.external,
              };
              this.workerMemoryAt = performance.now();
              this.workerMemoryThreadId = this.workerThreadId;
              this.workerMemoryRequestId = message.id;
            }
            if (message.progress) {
              this.discoveryReply(held, message.result, replyBytes, false, arrived);
              if (message.result) held.progress?.(message.result);
              return;
            }
            this.discoveryReply(held, message.error ? undefined : message.result, replyBytes, true, arrived);
            if (message.error) this.failure('request', message.error);
            this.settleWindow(
              message.id,
              held,
              message.error ? 'error' : message.result?.value.kind === 'window' ? 'window' : 'stale',
              message.windowRead,
            );
            this.pending.delete(message.id);
            held.dispose();
            if (message.error) {
              held.reject(Object.assign(new Error('Session reading failed.'), workerErrorIdentity(message.error)));
            } else {
              if (message.result && message.hidden) {
                const hidden = message.hidden;
                progressiveTurns(message.result.value).forEach((turn, index) =>
                  applyHiddenTurnFields(turn, hidden.turns[index], hidden.redefinesDetail),
                );
              }
              held.resolve(message.result ?? null);
            }
          });
        },
      );
      worker.on('error', (error) => {
        if (this.worker !== worker) {
          return;
        }
        this.clearCancelReplies();
        this.settleHeldRequests(error);
        this.state = 'failed';
        this.timing?.workerEnded?.('error');
        terminalFailure = this.failure('error', error);
        for (const [id, held] of this.pending) {
          this.settleWindow(id, held, 'failed');
          held.dispose();
          held.reject(error);
        }
        this.pending.clear();
        if (this.worker === worker) {
          this.worker = null;
        }
      });
      worker.on('exit', (exitCode) => {
        if (terminalFailure) {
          terminalFailure.exitCode = exitCode;
          this.onFailure?.(terminalFailure);
          return;
        }
        if (this.worker !== worker) {
          return;
        }
        this.clearCancelReplies();
        const hadHeldRequests = this.heldRequests.size > 0;
        this.settleHeldRequests();
        this.timing?.workerEnded?.('exit');
        if (exitCode !== 0 || this.pending.size || hadHeldRequests) {
          this.state = 'failed';
          this.failure('exit', { name: 'WorkerExit' }, exitCode);
        } else this.state = 'idle';
        this.worker = null;
        for (const [id, held] of this.pending) {
          this.settleWindow(id, held, 'failed');
          held.dispose();
          held.resolve(null);
        }
        this.pending.clear();
      });
    }
    if (this.dispatchSpends.size && this.worker && this.worker.threadId !== this.dispatchSeedThread) {
      this.worker.postMessage({
        dispatchSpendEntries: [...this.dispatchSpends].map(([file, held]) => [file, held.entry]),
      });
    }
    this.dispatchSeedThread = this.worker?.threadId ?? null;
    // The host loads saved entries before its first request. A worker thread keeps each entry that it receives or writes, and
    // the host takes later entries only from that thread's replies. So a thread that answered a request that carried the
    // entries receives none again. The thread drops the entry of a missing source and of a source that leaves the epoch's
    // candidates. Before a complete reply, it checks again each file that its epoch recorded as missing, even one that the
    // walk no longer reaches. A spend-only request reads no entries, so it carries none.
    let sent = request;
    let referenceSeed = false;
    if (request.kind === 'claude-children' && request.referenceEntries) {
      if (request.spendOnly || this.worker?.threadId === this.referenceSeedThread) {
        const { referenceEntries: _referenceEntries, ...rest } = request;
        sent = rest;
      } else referenceSeed = true;
    }
    if (
      request.kind === 'compressed-adopt' ||
      request.kind === 'compressed-load' ||
      (request.kind === 'claude-children' && request.compressed)
    )
      this.workerOpenedStores = true;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const abort = () => {
        const held = this.pending.get(id);
        if (!held) {
          return;
        }
        this.settleWindow(id, held, 'cancelled');
        this.pending.delete(id);
        held.dispose();
        held.resolve(null);
        const spare = signal === this.spare?.signal || signal.reason === 'spare';
        if (spare && this.worker) this.endingSpare = id;
        this.worker?.postMessage({ cancel: id });
        // A cancelled discovery request leaves the worker running, so its discovery state carries into the next request. An
        // expired worktree list leaves it running too, so the session reader keeps what it holds. A pending worktree list
        // keeps no worker running, and the stop settles it as a failed read. A spare read leaves it running as well, and so
        // does a kept one that ends with the reason `spare`.
        if (
          !spare &&
          !this.holdsWorker() &&
          !this.discoveryWaiter &&
          request.kind !== 'claude-children' &&
          request.kind !== 'worktree-list'
        ) {
          const worker = this.worker;
          const cause = signal.reason === 'deadline' ? 'deadline' : 'abort';
          if (worker && this.timing?.firstScanOpen?.()) {
            this.waitForCancelReply(id, worker, cause, request.kind);
          } else {
            this.stop(cause, request.kind);
          }
        }
      };
      signal.addEventListener('abort', abort, { once: true });
      this.pending.set(id, {
        generation,
        kind: request.kind,
        signal,
        started: performance.now(),
        ...(referenceSeed ? { referenceSeed: true as const } : {}),
        ...(request.kind === 'window' ? { window: { agent: request.input.session.agent, entered: null } } : {}),
        resolve,
        reject,
        progress,
        dispose: () => signal.removeEventListener('abort', abort),
      });
      // The worker starts from the repeated-record map this process holds for a Claude transcript, so its
      // bounded reads skip repeated records without reading the file again.
      const session = 'session' in request ? request.session : 'input' in request ? request.input.session : null;
      const map = session?.agent === 'claude' ? heldClaudeRepeatedMap(session.file) : null;
      const repeated = map && session ? { file: session.file, map } : undefined;
      const transported =
        request.kind === 'retained'
          ? { ...request, hidden: request.pages.flatMap((page) => page.turns).map(hiddenTurnFields) }
          : sent;
      const message = { id, generation, request: transported, repeated };
      const unmeasured = this.unmeasuredNow();
      const gapMs =
        request.kind === 'claude-children' && this.discoveryReplyAt !== undefined
          ? unmeasured - this.discoveryReplyAt
          : undefined;
      if (request.kind === 'claude-children') this.discoveryReplyAt = undefined;
      const requestBytes = this.countTransport(message, false);
      const started = performance.now();
      const posting = this.pending.get(id);
      if (posting) posting.posted = this.unmeasuredNow();
      try {
        this.hostStep(`workerPost:${request.kind}`, () => {
          if (request.kind === 'claude-children' && this.discoveryYieldHeld) {
            this.discoveryYieldHeld = false;
            this.yieldDiscovery();
          }
          this.worker!.postMessage(message);
        });
      } catch (error) {
        this.failure('request', error);
        const held = this.pending.get(id);
        if (held) this.settleWindow(id, held, 'failed');
        this.pending.delete(id);
        signal.removeEventListener('abort', abort);
        reject(error);
      }
      const postMs = performance.now() - started;
      this.transport.postMs += postMs;
      if (request.kind === 'claude-children')
        this.onDiscoveryTransport?.({
          kind: 'request',
          postMs,
          ...(requestBytes === undefined ? {} : { jsonBytes: requestBytes }),
          ...(gapMs === undefined ? {} : { gapMs }),
          ...(referenceSeed ? { referenceSeed: true as const } : {}),
        });
    });
  }

  // A worker that opened a store releases its leases first, so a later window takes them at once. A worker that does not
  // answer in time leaves a lock for the 30 s takeover. A worker that runs saves of the shared Codex opening records ends
  // them first, so each save removes its lock and its writer hears the answer. It has until the lock of a save becomes
  // stale, because later the other windows take the lock over anyway.
  private endWorker(worker: Worker, saves: Map<number, EndingSave> = new Map()): void {
    let releasing = this.workerOpenedStores;
    this.workerOpenedStores = false;
    if (!releasing && !saves.size) {
      void worker.terminate();
      return;
    }
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      for (const held of saves.values()) {
        held.dispose();
        held.resolve(null);
      }
      saves.clear();
      void worker.terminate();
    };
    const timer = setTimeout(end, saves.size ? CODEX_OPENINGS_LOCK_STALE_MS : STORE_RELEASE_MS);
    timer.unref?.();
    worker.on(
      'message',
      (message: { id?: number; result?: ProgressiveResult; progress?: boolean; storesReleased?: boolean }) => {
        if (message?.storesReleased) releasing = false;
        const held = message?.id === undefined || message.progress ? undefined : saves.get(message.id);
        if (held) {
          saves.delete(message.id!);
          held.dispose();
          held.resolve(message.result ?? null);
        }
        if (!releasing && !saves.size) end();
      },
    );
    worker.once('exit', end);
    if (!releasing) return;
    try {
      worker.postMessage({ releaseStores: true });
    } catch {
      end();
    }
  }

  private waitForCancelReply(
    id: number,
    worker: Worker,
    cause: 'abort' | 'deadline',
    kind: ProgressiveRequest['kind'],
  ): void {
    const timer = setTimeout(() => {
      reply.immediate = setImmediate(() => {
        if (this.cancelReplies.get(id) !== reply || this.worker !== worker) return;
        this.stopWorker(cause, kind, true);
        this.startHeldRequests();
      });
      reply.immediate.unref?.();
    }, CANCEL_REPLY_MS);
    const reply = { timer, cause, kind, immediate: undefined as ReturnType<typeof setImmediate> | undefined };
    timer.unref?.();
    this.cancelReplies.set(id, reply);
  }

  private startHeldRequests(): void {
    for (const held of this.heldRequests) {
      if (this.cancelReplies.size) return;
      held.start();
    }
    this.wakeFreeWaiter();
  }

  private settleHeldRequests(error?: Error): void {
    this.discoveryYieldHeld = false;
    for (const held of this.heldRequests) held.settle(error);
  }

  private clearCancelReplies(): void {
    this.keepaliveIdleStop = undefined;
    if (this.endingSpare !== undefined) {
      this.endingSpare = undefined;
      this.wakeFreeWaiter();
    }
    for (const reply of this.cancelReplies.values()) {
      clearTimeout(reply.timer);
      clearImmediate(reply.immediate);
    }
    this.cancelReplies.clear();
  }

  stop(cause?: WorkerEndCause, kind?: ProgressiveRequest['kind']): void {
    // The provider stops session reads before it finishes saving its opening records.
    if (cause === 'dispose') this.disposal ??= 'saving-openings';
    if (cause === 'shutdown') this.disposal = 'closed';
    this.stopWorker(cause ?? 'dispose', kind);
  }

  private stopWorker(cause: WorkerEndCause, kind?: ProgressiveRequest['kind'], keepHeld = false): void {
    this.clearCancelReplies();
    if (!keepHeld) this.settleHeldRequests();
    this.state = 'cancelled';
    this.discoveryReplyAt = undefined;
    this.discoveryWaiter?.cancel();
    this.discoveryWaiter = undefined;
    const worker = this.worker;
    this.worker = null;
    // A save of the shared Codex opening records keeps its request until the stopping worker answers it.
    const saves = new Map<number, EndingSave>();
    if (worker) for (const [id, held] of this.pending) if (held.kind === 'codex-openings-save') saves.set(id, held);
    for (const [id, held] of this.pending) {
      if (saves.has(id)) continue;
      this.settleWindow(id, held, 'stopped');
      held.dispose();
      held.resolve(null);
      // The worker runs on while it ends a save, so it stops the other requests.
      if (saves.size) worker?.postMessage({ cancel: id });
    }
    this.pending.clear();
    if (worker) {
      this.timing?.workerEnded?.(cause, kind);
      this.endWorker(worker, saves);
    }
  }

  // True when a request other than a worktree list of the repository scope or a spare read waits for the worker.
  private holdsWorker(): boolean {
    for (const held of this.pending.values())
      if (held.kind !== 'worktree-list' && held.signal !== this.spare?.signal) return true;
    for (const held of this.heldRequests) if (held.kind !== 'worktree-list') return true;
    return false;
  }

  // True when no cancel reply, discovery work, or request other than a worktree list or a spare read remains.
  get idle(): boolean {
    return !this.awaitingCancelReply && !this.holdsWorker() && !this.discoveryWaiter && !this.discoveryActive;
  }
}
