// The backfill of compressed Codex rollouts. In the worker it decodes each `.jsonl.zst` that holds no current entry,
// derives the facts that a plain rollout's row reads, and publishes them to the stores and the host.
import * as path from 'node:path';
import {
  CODEX_TITLE_BYTES,
  codexOutcomeIn,
  codexRowAdmitted,
  codexSessionLineMayAffectRead,
  codexTitlePairOfLines,
  codexTurnStartsIn,
  createCodexSessionReducer,
  createCodexUsageLineReducer,
  isAgentRun,
  openingRecordOf,
  readRolloutStat,
  ROLLOUT_NAME,
  type CodexSessionMeta,
} from './codex';
import { readCompressedFirstRecord, streamCompressedRollout, type CompressedStreamRead } from './compressedrollouts';
import {
  COMPRESSED_ENTRY_TITLE_BYTES,
  boundedCompressedEntry,
  compressedBatchLength,
  compressedEntryCurrent,
  compressedEntrySame,
  compressedEntrySeed,
  compressedEntryVersions,
  compressedFactsPost,
  compareRankedEntries,
  compressedOpeningEntry,
  compressedPairKey,
  compressedPollItem,
  compressedStoreLine,
  compressedTitleCurrent,
  readCompressedStoreInSteps,
  sessionKeyOf,
  withKeptUndercount,
  type CompressedEntrySeed,
  type CompressedFactEntry,
  type CompressedFactsPost,
  type CompressedPollItem,
  type CompressedStoredLine,
  type CompressedStoreHolder,
  type CompressedStorePosition,
} from './compressedstore';
import type { DerivedTitleEntry } from './derivedcache';
import { ForwardRecoveryLimit, frameRecovery, type ForwardRecoveryControl } from './history';
import { createSpendLineScan } from './projectspend';
import {
  activityIn,
  sessionOutcomeOf,
  sessionStatFactsOf,
  TURN_START_BYTES,
  type FileRevision,
  type SessionRead,
} from './transcript';

// A slice decodes one file and ends after this much output or this much time.
export const BACKFILL_SLICE_BYTES = 4 * 1024 * 1024;
export const BACKFILL_SLICE_MS = 50;
const PLAN_SLICE_MS = 25;
// How often a held slice checks that no request waits. The longest wait of a discovery request is one slice.
const BUSY_CHECK_MS = 50;
// The longest time a discovery request waits for a slice, because a slow read can outlast the slice's own limits.
export const BACKFILL_TURN_LIMIT_MS = 100;
// A decode that fails or ends inside a frame runs again after each of these delays, and then saves `unreadable`.
export const BACKFILL_RETRY_DELAYS_MS = [10_000, 60_000, 600_000] as const;
const BATCH_INTERVAL_MS = 1_000;
const ACTIVITY_TAIL_BYTES = 256 * 1024;
const RECORD_HEAD_BYTES = 512;
// Bounds of a forward recovery read, as the worker applies them to a metadata recovery.
const RECORD_LIMIT_BYTES = 16 * 1024 * 1024;
const REDUCE_ABOVE_BYTES = 1024 * 1024;
const RETAINED_LIMIT_BYTES = 64 * 1024 * 1024;

function drain(generator: Generator<void, unknown>): void {
  let step = generator.next();
  while (!step.done) step = generator.next();
}

// The facts of one decoded rollout. Every chunk goes to the session reducer and the spend scan once, so memory stays at
// the reducer's retained payload and two read windows, whatever the body's size.
export class RolloutDerivation {
  offset = 0;
  skippedRecords = 0;
  undercount = false;
  private opening: CodexSessionMeta | null | undefined;
  private reducer: ReturnType<typeof createCodexSessionReducer> | null = null;
  private spend: ReturnType<typeof createSpendLineScan> | null = null;
  private readonly head: string[] = [];
  private headBytes = 0;
  private tail: { text: string; bytes: number }[] = [];
  private tailBytes = 0;
  private tailCut = false;
  private lineEnd = 0;
  private skipping = false;
  private recordHead = Buffer.alloc(0);
  private readonly control: ForwardRecoveryControl;
  private readonly tee = {
    retainedBytes: () => this.reducer?.retainedBytes?.() ?? 0,
    retainedPayloadScan: () => this.retainedScan(),
    pushLine: (line: string | { text: string; start: number; end: number }) => this.reducer?.pushLine(line),
    snapshot: () => undefined,
    read: () => {
      throw new Error('The backfill reads a session through finish.');
    },
    finish: () => {
      throw new Error('The backfill reads a session through finish.');
    },
  };

  constructor(
    private readonly file: string,
    private readonly workspace: string,
    limits: { recordBytes?: number; reduceAbove?: number; retainedBytes?: number } = {},
  ) {
    this.control = {
      through: 0,
      readBytes: 0,
      retainedCharge: 0,
      retainedLimit: limits.retainedBytes ?? RETAINED_LIMIT_BYTES,
      recordLimit: limits.recordBytes ?? RECORD_LIMIT_BYTES,
      reduceAbove: limits.reduceAbove ?? REDUCE_ABOVE_BYTES,
      accepts: (text) => {
        this.observe(text);
        return codexSessionLineMayAffectRead(text);
      },
      fragments: [],
      fragmentBytes: 0,
    };
  }

  private *retainedScan(): Generator<void, number> {
    const reducer = this.reducer as {
      retainedPayloadScan?(): Generator<void, number>;
      retainedBytes?(): number;
    } | null;
    if (reducer?.retainedPayloadScan) return yield* reducer.retainedPayloadScan();
    return reducer?.retainedBytes?.() ?? 0;
  }

  // Every record the read keeps reaches this method once, so the opening, the title window, the tail and the spend scan
  // see the same records as a read of the plain rollout.
  private observe(text: string): void {
    if (this.opening === undefined) {
      this.opening = openingRecordOf(text);
      const sessionId = this.opening?.sessionId ?? ROLLOUT_NAME.exec(path.basename(this.plainFile()))?.[1] ?? '';
      this.reducer = createCodexSessionReducer(sessionId, { maxTurns: 40 }, this.opening);
      this.spend = createSpendLineScan(this.plainFile(), this.workspace, createCodexUsageLineReducer());
    }
    const bytes = Buffer.byteLength(text) + 1;
    if (this.headBytes < CODEX_TITLE_BYTES) {
      this.head.push(text);
      this.headBytes += bytes;
    }
    this.tail.push({ text, bytes });
    this.tailBytes += bytes;
    while (this.tailBytes > TURN_START_BYTES && this.tail.length > 1) {
      this.tailBytes -= this.tail.shift()!.bytes;
      this.tailCut = true;
    }
    this.spend!.pushLine(text, this.lineEnd);
  }

  private plainFile(): string {
    return this.file.replace(/\.zst$/, '');
  }

  push(chunk: Buffer): void {
    for (let at = 0; at < chunk.length;) {
      const newline = chunk.indexOf(0x0a, at);
      if (newline < 0) {
        this.segment(chunk.subarray(at), false);
        return;
      }
      this.segment(chunk.subarray(at, newline + 1), true);
      at = newline + 1;
    }
  }

  private segment(segment: Buffer, ended: boolean): void {
    const bytes = ended ? segment.subarray(0, segment.length - 1) : segment;
    if (this.recordHead.length < RECORD_HEAD_BYTES && bytes.length)
      this.recordHead = Buffer.concat([this.recordHead, bytes.subarray(0, RECORD_HEAD_BYTES - this.recordHead.length)]);
    if (!this.skipping) {
      this.lineEnd = this.offset + segment.length;
      this.frame(segment);
    }
    this.offset += segment.length;
    if (ended) {
      this.recordEnded();
    }
  }

  private recordEnded(): void {
    if (this.skipping) {
      this.skippedRecords++;
      if (this.recordHead.includes('"token_count"')) this.undercount = true;
      this.skipping = false;
    }
    this.recordHead = Buffer.alloc(0);
  }

  // A record that passes the recovery bounds is skipped, and the read goes on with the next record.
  private frame(bytes: Buffer): void {
    try {
      drain(frameRecovery(this.tee, bytes, this.offset, this.control));
    } catch (error) {
      if (!(error instanceof ForwardRecoveryLimit)) throw error;
      this.control.fragments = [];
      this.control.fragmentBytes = 0;
      this.control.oversized = null;
      this.skipping = true;
    }
  }

  // The session read and the windows, after the last chunk. A body without a line ending keeps its last record.
  finish(): {
    opening: CodexSessionMeta | null;
    read: SessionRead | null;
    titleLines: string[];
    tailLines: string[];
    tailBytes: number;
    tailWhole: boolean;
    spend: ReturnType<typeof createSpendLineScan> | null;
  } {
    if (this.control.fragmentBytes) {
      this.lineEnd = this.offset;
      this.frame(Buffer.from('\n'));
      this.recordEnded();
    } else if (this.skipping) this.recordEnded();
    return {
      opening: this.opening ?? null,
      read: this.reducer ? this.reducer.finish(this.offset) : null,
      titleLines: this.head,
      tailLines: this.tail.map((line) => line.text),
      tailBytes: this.tailBytes,
      tailWhole: !this.tailCut,
      spend: this.spend,
    };
  }
}

// The lines of the last `bytes` bytes of a tail, and how many bytes they take.
function linesWithin(lines: readonly string[], bytes: number): string[] {
  let held = 0;
  let at = lines.length;
  while (at > 0) {
    const next = Buffer.byteLength(lines[at - 1]) + 1;
    if (held + next > bytes) break;
    held += next;
    at--;
  }
  return lines.slice(at);
}

// The title entry that a plain rollout's metadata, recovery and turn start reads give.
function titleEntryOf(
  stat: FileRevision,
  opening: CodexSessionMeta | null,
  read: SessionRead | null,
  titleLines: readonly string[],
  tailLines: readonly string[],
  tailWhole: boolean,
): DerivedTitleEntry {
  const pair = codexTitlePairOfLines(titleLines);
  const label = pair.short ?? '';
  const agentPath = opening?.agentPath ?? null;
  const activityLines = linesWithin(tailLines, ACTIVITY_TAIL_BYTES);
  return {
    sourceIdentity: { dev: stat.dev, ino: stat.ino },
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    label,
    fullLabel: pair.full ?? '',
    activityMs: activityIn(activityLines),
    agentRun: opening ? isAgentRun(opening) : false,
    outcome: (read ? sessionOutcomeOf(read) : null) ?? codexOutcomeIn(activityLines, agentPath),
    stats: read ? sessionStatFactsOf(read) : null,
    expandedStatsRead: true,
    metadataWindow: { whole: true, windowBytes: ACTIVITY_TAIL_BYTES },
    starts: { starts: codexTurnStartsIn([...tailLines], agentPath), whole: tailWhole },
    foldedLabel: label.toLocaleLowerCase(),
  };
}

// An entry that an unreadable revision carries. A title of another generation stays as a carried name, because the
// new version stamps would show it as current.
function withoutOutdatedTitle(entry: CompressedFactEntry): CompressedFactEntry {
  if (!entry.title || compressedTitleCurrent(entry)) return entry;
  const { title, ...rest } = entry;
  return { ...rest, carriedName: rest.carriedName ?? { label: title.label, fullLabel: title.fullLabel } };
}

// The facts of one derivation, or null when the body held no record.
export function compressedFactsFromDerivation(
  file: string,
  read: Extract<CompressedStreamRead, { kind: 'decoded' }>,
  derivation: RolloutDerivation,
): CompressedFactEntry {
  const finished = derivation.finish();
  const stat = read.stat;
  const pairKey = compressedPairKey(file);
  return {
    file,
    pairKey,
    ...compressedEntryVersions(),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    hash: read.hash,
    threadId: sessionKeyOf(file, finished.opening),
    decodedLength: derivation.offset,
    skippedRecords: derivation.skippedRecords,
    undercount: derivation.undercount,
    complete: read.complete,
    title: titleEntryOf(
      stat,
      finished.opening,
      finished.read,
      finished.titleLines,
      finished.tailLines,
      finished.tailWhole,
    ),
    opening: finished.opening,
    ...(finished.spend
      ? {
          spend: finished.spend.finish({
            size: derivation.offset,
            mtimeMs: stat.mtimeMs,
            sourceIdentity: `${stat.dev}:${stat.ino}`,
          }),
        }
      : {}),
  };
}

// A batch of the backfill in display form, with the active slice time since the last batch.
export type CompressedBackfillBatch = CompressedFactsPost & { backfillMs: number };

export interface CompressedScope {
  scope: string;
  revision: number;
  empty: boolean;
}

export interface CompressedScopeConfirmation {
  revision: number;
  // The result that the host accepted for the roots in this poll, if any.
  empty?: boolean;
}

export interface CompressedBackfillOptions {
  facts: CompressedStoreHolder;
  openings: CompressedStoreHolder;
  workspace: string;
  roots: readonly string[];
  launch: string;
  // True while a discovery, continuation or open request waits.
  busy: () => boolean;
  // True while a window or page read runs. A reader waits on that read, so no slice takes a turn ahead of it.
  reading?: () => boolean;
  post: (batch: CompressedBackfillBatch) => void;
  postScope?: (result: CompressedScope) => void;
  // The entries of the facts store that the follower holds.
  known: () => ReadonlyMap<string, CompressedEntrySeed>;
  inFolders: (roots: readonly string[]) => (cwd: string) => boolean;
  now?: () => number;
  schedule?: (milliseconds: number, run: () => void) => () => void;
  yieldStep?: () => Promise<void>;
  wait?: (milliseconds: number) => Promise<void>;
  statOf?: typeof readRolloutStat;
  exists?: (file: string) => boolean;
  readFirst?: typeof readCompressedFirstRecord;
  stream?: typeof streamCompressedRollout;
  readStore?: typeof readCompressedStoreInSteps;
  limits?: { recordBytes?: number; reduceAbove?: number; retainedBytes?: number };
}

// `added` marks the opening read of a name that a later list added. The name keeps its place at the front of the queue
// across every plan until its body starts, its opening rejects it, a list drops it, or its stored entry is current.
type Job = {
  kind: 'opening' | 'body';
  file: string;
  stat: NonNullable<ReturnType<typeof readRolloutStat>>;
  added?: boolean;
  possibleSession: boolean;
};

// One worker holds one backfill per workspace store. Each list of names replaces the set. A name that the list no longer
// holds leaves the queue, its running decode stops, and it publishes nothing.
export class CompressedBackfill {
  private names: ReadonlySet<string> = new Set();
  private readonly events = new Set<string>();
  private readonly added = new Set<string>();
  private readonly staleOpens = new Set<string>();
  private readonly results = new Map<string, CompressedEntrySeed>();
  private readonly retries = new Map<string, { size: number; mtimeMs: number; attempts: number; at: number }>();
  private readonly openingEntries = new Map<string, CompressedFactEntry>();
  private openingsLoaded = false;
  private running = false;
  private dirty = false;
  private disposed = false;
  private inFolders: (cwd: string) => boolean;
  private rootsKey: string;
  private namesRevision?: number;
  private possibleSessions = 0;
  private scopeResult?: CompressedScope;
  private postedScope?: CompressedScope;
  private decoding: { file: string; controller: AbortController } | null = null;
  private readonly outbox = new Map<string, CompressedPollItem>();
  // The number of batches that the backfill posted, and for each path the number of the last batch that carried it, the
  // entry that batch carried and the place of its store line, when the writer reported one.
  private flushCount = 0;
  private readonly flushed = new Map<
    string,
    { flush: number; entry: CompressedEntrySeed; position?: CompressedStorePosition }
  >();
  private cancelFlush: (() => void) | null = null;
  private cancelReplan: (() => void) | null = null;
  private turnEnded: (() => void) | null = null;
  private cancelTurnLimit: (() => void) | null = null;
  private wake: (() => void) | null = null;
  private lastFlush = -Infinity;
  private unpostedMs = 0;
  private readonly now: () => number;
  private readonly schedule: (milliseconds: number, run: () => void) => () => void;
  private readonly yieldStep: () => Promise<void>;
  private readonly wait: (milliseconds: number) => Promise<void>;
  private readonly statOf: typeof readRolloutStat;
  private readonly exists: (file: string) => boolean;
  private readonly readFirst: typeof readCompressedFirstRecord;
  private readonly stream: typeof streamCompressedRollout;
  private readonly readStore: typeof readCompressedStoreInSteps;

  constructor(private readonly options: CompressedBackfillOptions) {
    this.inFolders = options.inFolders(options.roots);
    this.rootsKey = JSON.stringify(options.roots);
    this.now = options.now ?? performance.now.bind(performance);
    this.schedule =
      options.schedule ??
      ((milliseconds, run) => {
        const timer = setTimeout(run, milliseconds);
        timer.unref();
        return () => clearTimeout(timer);
      });
    this.yieldStep = options.yieldStep ?? (() => new Promise((resolve) => setImmediate(resolve)));
    this.wait = options.wait ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.statOf = options.statOf ?? readRolloutStat;
    this.exists = options.exists ?? ((file) => this.statOf(file)?.isFile === true);
    this.readFirst = options.readFirst ?? readCompressedFirstRecord;
    this.stream = options.stream ?? streamCompressedRollout;
    this.readStore = options.readStore ?? readCompressedStoreInSteps;
  }

  // Each list from the host is the complete set. A name that a later list adds goes first.
  setNames(list: readonly string[], revision?: number): void {
    this.namesRevision = revision;
    const next = new Set(list);
    if (this.names.size) for (const name of next) if (!this.names.has(name)) this.added.add(name);
    for (const name of this.added) if (!next.has(name)) this.added.delete(name);
    this.names = next;
    if (this.decoding && !next.has(this.decoding.file)) this.decoding.controller.abort();
    this.dirty = true;
    void this.run();
  }

  // A failed adoption needs the twin's body, and no list of names follows it.
  noteAdoptionFailed(file: string): void {
    this.events.add(file);
    this.dirty = true;
    void this.run();
  }

  // A repeated poll checks files that failed and gives the host any result it missed.
  setRoots(roots: readonly string[], confirmation?: CompressedScopeConfirmation): void {
    const key = JSON.stringify(roots);
    const posted = this.postedScope;
    if (posted?.scope === key && confirmation?.revision === posted.revision && confirmation.empty !== posted.empty) {
      // The current plan can still be in progress. Its result must also reach the host when it finishes.
      this.postedScope = undefined;
    }
    if (key === this.rootsKey) {
      if (this.failedRevisionMoved()) {
        this.dirty = true;
        void this.run();
      } else if (!this.dirty && !this.postedScope && this.scopeResult) {
        this.publishScope(this.scopeResult);
      }
      return;
    }
    this.rootsKey = key;
    this.inFolders = this.options.inFolders(roots);
    this.dirty = true;
    void this.run();
  }

  // An open read this rollout. A rollout whose stored entry is not current goes first.
  noteOpened(file: string): void {
    const stat = this.statOf(file);
    const entry = this.factsOf(file);
    if (!stat || (entry && compressedEntryCurrent(entry, stat) && entry.decodedLength !== undefined)) return;
    this.staleOpens.add(file);
    this.dirty = true;
    void this.run();
  }

  private failedRevisionMoved(): boolean {
    let moved = false;
    for (const [file, retry] of this.retries) {
      const stat = this.statOf(file);
      if (stat && stat.size === retry.size && stat.mtimeMs === retry.mtimeMs) continue;
      this.retries.delete(file);
      if (stat) this.events.add(file);
      moved = true;
    }
    return moved;
  }

  dispose(): void {
    this.disposed = true;
    this.decoding?.controller.abort();
    this.endTurn();
    this.cancelFlush?.();
    this.cancelFlush = null;
    this.cancelReplan?.();
    this.cancelReplan = null;
  }

  // True for the line of an entry that a batch already carried to the host. An entry that waits for its batch stays in a
  // load reply. The offsets of that reply cover entries that reach the host, and entries that a newer batch replaced.
  published(entry: CompressedEntrySeed): boolean {
    const held = this.results.get(entry.file);
    return !!held && !this.outbox.has(entry.file) && compressedEntrySame(held, entry);
  }

  // The number of batches posted so far. A load reads it before its poll.
  get flushes(): number {
    return this.flushCount;
  }

  // True when a batch after batch number `since` carried another revision of the item's path that the store ranks first,
  // by the rank of the merge with the place of each line. The host takes any revision with another mark, so a load
  // leaves the item out and the backfill row stays. A revision without a known place in the store leaves no item out.
  replaced(item: CompressedPollItem, since: number): boolean {
    const carried = this.flushed.get(item.entry.file);
    if (!carried || carried.flush <= since || !carried.position || !item.position) return false;
    if (compressedEntrySame(carried.entry, item.entry)) return false;
    return (
      compareRankedEntries(
        { entry: carried.entry, ...carried.position },
        { entry: item.entry, ...item.position },
        this.statOf(item.entry.file),
      ) > 0
    );
  }

  private factsOf(file: string): CompressedEntrySeed | undefined {
    return this.results.get(file) ?? this.options.known().get(file);
  }

  private async sliceEnd(slice: { bytes: number; started: number }): Promise<void> {
    this.unpostedMs += this.now() - slice.started;
    await this.yieldStep();
    await this.waitIdle();
    slice.bytes = 0;
    slice.started = this.now();
  }

  // Lets one slice end while discovery requests wait, and resolves when it ended. A parked backfill starts the slice, and
  // a decode in work ends the slice it holds. The result is null when a reader waits, or at any other step of the backfill.
  takeTurn(): Promise<void> | null {
    if ((!this.wake && !this.decoding) || this.disposed || this.options.reading?.()) return null;
    return new Promise((resolve) => {
      this.turnEnded = resolve;
      this.cancelTurnLimit = this.schedule(BACKFILL_TURN_LIMIT_MS, () => {
        this.cancelTurnLimit = null;
        this.endTurn();
      });
      this.wake?.();
    });
  }

  // A store write can wait on another window's lease. The backfill ends a held turn before each store write and each read
  // of the facts store, and it grants no turn during them. A read of the openings store in a plan is synchronous between
  // its yields, and its first yield ends a held turn.
  private endTurn(): void {
    this.cancelTurnLimit?.();
    this.cancelTurnLimit = null;
    this.turnEnded?.();
    this.turnEnded = null;
  }

  // Every call follows a finished step of work, so it ends a turn that waited on that step.
  private async waitIdle(): Promise<void> {
    this.endTurn();
    while (this.options.busy() && !this.disposed && !this.turnEnded) await this.pause();
  }

  // Lasts until the next busy check, or until a turn starts.
  private pause(): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        if (this.wake === wake) this.wake = null;
        resolve();
      };
      this.wake = wake;
      void this.wait(BUSY_CHECK_MS).then(wake);
    });
  }

  private async run(): Promise<void> {
    if (this.running || this.disposed) return;
    this.running = true;
    try {
      while (!this.disposed) {
        if (this.dirty) {
          await this.waitIdle();
          if (this.disposed) return;
          try {
            await this.plan();
          } catch {
            this.replanLater();
            break;
          }
        }
        const job = this.queue.shift();
        if (!job) break;
        await this.waitIdle();
        if (this.disposed) return;
        // A name that a later list dropped, or that a plain rollout replaced, is no longer backfilled.
        if (!this.names.has(job.file) || this.exists(job.file.replace(/\.zst$/, ''))) {
          this.excludeFromScope(job);
          continue;
        }
        // Another window's backfill can decode a queued body while this one waits for the store lease.
        const stored = this.factsOf(job.file);
        if (
          stored &&
          compressedEntryCurrent(stored, job.stat) &&
          stored.decodedLength !== undefined &&
          !stored.unreadable
        ) {
          this.added.delete(job.file);
          if (!codexRowAdmitted(stored.opening ?? null, job.stat, this.inFolders)) this.excludeFromScope(job);
          continue;
        }
        try {
          if (job.kind === 'opening') await this.deriveOpening(job);
          else {
            this.added.delete(job.file);
            await this.deriveBody(job);
          }
        } catch {
          // A throw on one file must not end the worker, or each new worker reaches the same file.
          await this.retryLater(job).catch(() => undefined);
        }
      }
    } finally {
      this.running = false;
      this.endTurn();
    }
    if (this.dirty && !this.disposed) void this.run();
  }

  private queue: Job[] = [];

  // A plan step gives way to a waiting request, as a decode slice does.
  private async planYield(): Promise<void> {
    await this.yieldStep();
    await this.waitIdle();
  }

  private async plan(): Promise<void> {
    this.dirty = false;
    this.scopeResult = undefined;
    if (!this.openingsLoaded) {
      const openings = await readCompressedStoreInSteps(this.options.openings.directory, this.statOf, () =>
        this.planYield(),
      );
      for (const [file, entry] of openings.entries) this.openingEntries.set(file, entry);
      this.openingsLoaded = true;
    }
    const [events, adopted, unplaced, placed]: Job[][] = [[], [], [], []];
    const repairs: CompressedFactEntry[] = [];
    this.possibleSessions = 0;
    let started = this.now();
    for (const file of this.names) {
      if (this.disposed) return;
      if (this.now() - started >= PLAN_SLICE_MS) {
        await this.planYield();
        started = this.now();
      }
      try {
        this.planName(file, { events, adopted, unplaced, placed }, repairs);
      } catch {
        this.possibleSessions++;
        this.replanLater();
      }
    }
    this.reportScope();
    placed.sort((left, right) => right.stat.mtimeMs - left.stat.mtimeMs);
    this.queue = [...events, ...adopted, ...unplaced, ...placed];
    if (repairs.length) await this.appendOpenings(repairs);
  }

  private planName(
    file: string,
    { events, adopted, unplaced, placed }: { events: Job[]; adopted: Job[]; unplaced: Job[]; placed: Job[] },
    repairs: CompressedFactEntry[],
  ): void {
    if (this.exists(file.replace(/\.zst$/, ''))) return;
    const stat = this.statOf(file, true);
    if (!stat?.isFile) return;
    const entry = this.factsOf(file);
    const current = entry && compressedEntryCurrent(entry, stat);
    const decoded = current && entry.decodedLength !== undefined && !entry.unreadable;
    const opening = decoded
      ? (entry.opening ?? null)
      : this.placingOpening(file, current && !entry.unreadable ? entry : undefined, stat);
    const inScope = opening === undefined ? undefined : codexRowAdmitted(opening, stat, this.inFolders);
    const possibleSession = inScope !== false;
    if (possibleSession) this.possibleSessions++;
    const retry = this.retries.get(file);
    if (retry && retry.size === stat.size && retry.mtimeMs === stat.mtimeMs && retry.at > this.now()) return;
    if (decoded) {
      this.added.delete(file);
      this.repairOpening(file, entry, stat, repairs);
      return;
    }
    if (current && entry.unreadable && entry.unreadableLaunch === this.options.launch) {
      this.retries.set(file, {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        attempts: BACKFILL_RETRY_DELAYS_MS.length,
        at: Infinity,
      });
      return;
    }
    const job: Job = { kind: 'body', file, stat, possibleSession };
    if (this.events.delete(file) || entry?.adoptionFailed || this.staleOpens.delete(file)) {
      events.push(job);
      return;
    }
    const added = this.added.has(file);
    if (entry?.adopted && !added) {
      adopted.push(job);
      return;
    }
    // A name that a later list added goes first, and its opening still decides whether its folder admits it.
    if (inScope === undefined) (added ? events : unplaced).push({ ...job, kind: 'opening', added });
    else if (inScope) (added ? events : placed).push(job);
    else this.added.delete(file);
  }

  // A scope is empty once every name has a plain twin, is absent, or has an opening that excludes it.
  private reportScope(): void {
    if (this.dirty || !this.options.postScope || this.namesRevision === undefined || !this.names.size || this.disposed)
      return;
    const result = { scope: this.rootsKey, revision: this.namesRevision, empty: this.possibleSessions === 0 };
    this.scopeResult = result;
    this.publishScope(result);
  }

  private publishScope(result: CompressedScope): void {
    const posted = this.postedScope;
    if (posted?.scope === result.scope && posted.revision === result.revision && posted.empty === result.empty) return;
    this.postedScope = result;
    this.options.postScope?.(result);
  }

  private excludeFromScope(job: Job): void {
    if (job.possibleSession && --this.possibleSessions === 0) this.reportScope();
  }

  // A plan that could not read a name or the store runs again after the longest retry delay.
  private replanLater(): void {
    if (this.cancelReplan || this.disposed) return;
    const delay = BACKFILL_RETRY_DELAYS_MS[BACKFILL_RETRY_DELAYS_MS.length - 1];
    this.cancelReplan = this.schedule(delay, () => {
      this.cancelReplan = null;
      this.dirty = true;
      void this.run();
    });
  }

  // A stop can lose an opening write, so a current facts entry writes its opening again with no decode.
  private repairOpening(
    file: string,
    entry: CompressedEntrySeed,
    stat: { size: number; mtimeMs: number },
    repairs: CompressedFactEntry[],
  ): void {
    const held = this.openingEntries.get(file);
    if (!entry.opening || (held && compressedEntryCurrent(held, stat))) return;
    const opening = compressedOpeningEntry(entry);
    this.openingEntries.set(file, opening);
    repairs.push(opening);
  }

  private placingOpening(
    file: string,
    entry: CompressedEntrySeed | undefined,
    stat: { size: number; mtimeMs: number },
  ): CodexSessionMeta | null | undefined {
    if (entry?.opening !== undefined && entry.opening !== null) return entry.opening;
    const held = this.openingEntries.get(file);
    return held && compressedEntryCurrent(held, stat) ? (held.opening ?? null) : undefined;
  }

  private async appendOpenings(entries: CompressedFactEntry[]): Promise<void> {
    this.endTurn();
    const written = await this.options.openings.append(entries);
    if (written.some((flushed) => !flushed)) await this.options.openings.durable(entries);
  }

  private async deriveOpening(job: Job): Promise<void> {
    const started = this.now();
    const report: { failed?: boolean } = {};
    let first: string | null = null;
    try {
      first = await this.readFirst(job.file, COMPRESSED_ENTRY_TITLE_BYTES, report);
    } catch {
      report.failed = true;
    }
    // A failed read is not a rollout without an opening, so it takes the retries and saves no current opening.
    if (report.failed) {
      await this.retryLater(job);
      return;
    }
    const opening = openingRecordOf(first);
    const entry: CompressedFactEntry = {
      file: job.file,
      pairKey: compressedPairKey(job.file),
      ...compressedEntryVersions(),
      size: job.stat.size,
      mtimeMs: job.stat.mtimeMs,
      threadId: sessionKeyOf(job.file, opening),
      opening,
    };
    this.openingEntries.set(job.file, entry);
    await this.appendOpenings([entry]);
    this.unpostedMs += this.now() - started;
    if (!codexRowAdmitted(opening, job.stat, this.inFolders)) {
      this.added.delete(job.file);
      this.excludeFromScope(job);
      return;
    }
    const body: Job = { ...job, kind: 'body' };
    if (job.added) this.queue.unshift(body);
    else this.insertBody(body);
  }

  // A body of a name that its opening placed joins the queue newest first, after the remaining openings.
  private insertBody(job: Job): void {
    let at = this.queue.length;
    while (at > 0) {
      const previous = this.queue[at - 1];
      if (previous.kind !== 'body' || previous.stat.mtimeMs >= job.stat.mtimeMs) break;
      at--;
    }
    this.queue.splice(at, 0, job);
  }

  private async deriveBody(job: Job): Promise<void> {
    const derivation = new RolloutDerivation(job.file, this.options.workspace, this.options.limits);
    const slice = { bytes: 0, started: this.now() };
    const decoding = { file: job.file, controller: new AbortController() };
    this.decoding = decoding;
    const read = await this.stream(
      job.file,
      async (chunk) => {
        derivation.push(chunk);
        slice.bytes += chunk.length;
        if (slice.bytes >= BACKFILL_SLICE_BYTES || this.now() - slice.started >= BACKFILL_SLICE_MS)
          await this.sliceEnd(slice);
      },
      { signal: decoding.controller.signal },
    ).finally(() => {
      this.decoding = null;
    });
    this.unpostedMs += this.now() - slice.started;
    if (this.disposed || !this.names.has(job.file)) return;
    if (read.kind === 'decoded' && read.complete) {
      const entry = compressedFactsFromDerivation(job.file, read, derivation);
      if ((await this.publish(entry)) && !codexRowAdmitted(entry.opening ?? null, job.stat, this.inFolders))
        this.excludeFromScope(job);
      return;
    }
    // The stream changed during the read, so the next plan reads it again from the new revision.
    if (read.kind === 'stale') {
      this.dirty = true;
      return;
    }
    if (read.kind !== 'cancelled') await this.retryLater(job);
  }

  // A zstd error, a cut twin, a file that does not open or a missing decoder runs again after each delay. A rollout that
  // left the disk ends at the next plan, which finds no file. After the last delay the entry saves `unreadable`, and
  // another launch tries it once, because the stored mark holds the end of the count across launches. A new size or
  // modification time restarts it.
  private async retryLater(job: Job): Promise<void> {
    const held = this.retries.get(job.file);
    const same = held && held.size === job.stat.size && held.mtimeMs === job.stat.mtimeMs;
    const stored = this.factsOf(job.file);
    const saved = stored?.unreadable && stored.size === job.stat.size && stored.mtimeMs === job.stat.mtimeMs;
    const attempts = same ? held.attempts : 0;
    if (saved || attempts >= BACKFILL_RETRY_DELAYS_MS.length) {
      const ended = {
        size: job.stat.size,
        mtimeMs: job.stat.mtimeMs,
        attempts: BACKFILL_RETRY_DELAYS_MS.length,
        at: Infinity,
      };
      this.retries.set(job.file, ended);
      // A mark that did not reach the disk waits for the last retry delay before a later plan reads the name again.
      if (!(await this.publishUnreadable(job)))
        this.retryAfter(ended, BACKFILL_RETRY_DELAYS_MS[BACKFILL_RETRY_DELAYS_MS.length - 1]);
      return;
    }
    const delay = BACKFILL_RETRY_DELAYS_MS[attempts];
    const retry = { size: job.stat.size, mtimeMs: job.stat.mtimeMs, attempts: attempts + 1, at: 0 };
    this.retries.set(job.file, retry);
    this.retryAfter(retry, delay);
  }

  private retryAfter(retry: { at: number }, delay: number): void {
    retry.at = this.now() + delay;
    // The timer can fire before `at` by the loop's cached time, so the firing itself marks the retry due.
    this.schedule(delay, () => {
      retry.at = -Infinity;
      this.dirty = true;
      void this.run();
    });
  }

  // An unreadable revision keeps the title, the spend record and the completeness that the store holds, so a failed decode
  // neither lowers a shown total nor blanks a row. A store that does not answer publishes nothing, the entry stays and a
  // later plan runs. The result is true when the mark reached the disk.
  private async publishUnreadable(job: Job): Promise<boolean> {
    const previous = this.factsOf(job.file);
    const hasFacts = !!previous && !previous.nameOnly && !previous.adoptionFailed;
    const stored = hasFacts ? await this.storedEntry(job.file) : undefined;
    if (hasFacts && !stored) return false;
    return this.publish({
      ...(stored ? withoutOutdatedTitle(stored) : { complete: false, nameOnly: true }),
      decodedLength: undefined,
      file: job.file,
      pairKey: previous?.pairKey || compressedPairKey(job.file),
      ...compressedEntryVersions(),
      size: job.stat.size,
      mtimeMs: job.stat.mtimeMs,
      unreadable: true,
      unreadableLaunch: this.options.launch,
    });
  }

  // The worker holds no title or spend, so the whole entry comes from the store.
  private async storedEntry(file: string): Promise<CompressedFactEntry | undefined> {
    return (await this.readFacts())?.get(file);
  }

  // The entries of the facts store, or null when a store file gave no answer, because a compaction can retire a file during the read.
  private async readFacts(): Promise<ReadonlyMap<string, CompressedFactEntry> | null> {
    this.endTurn();
    let failed = false;
    const read = await this.readStore(this.options.facts.directory, this.statOf, this.yieldStep, () => {
      failed = true;
    });
    return failed ? null : read.entries;
  }

  // Each derivation is on disk before the next one starts. The result is true when the entry reached the disk.
  private async publish(next: CompressedFactEntry): Promise<boolean> {
    this.endTurn();
    let previous: CompressedFactEntry | undefined = this.results.get(next.file) ?? this.options.known().get(next.file);
    // Only a marked derivation needs the stored spend record, so the worker holds no spend for the other entries.
    if (next.undercount && !next.unreadable && !previous?.spend) {
      const stored = await this.readFacts();
      // A store that gave no answer can hold the higher total, so this derivation publishes nothing and a later plan runs it.
      if (!stored) {
        this.replanLater();
        return false;
      }
      previous = stored.get(next.file) ?? previous;
    }
    const entry = boundedCompressedEntry(withKeptUndercount(previous, next));
    let stored: CompressedStoredLine | undefined;
    const [written] = await this.options.facts.append([entry], undefined, (line) => (stored = line));
    // An entry that did not reach the disk plans its name again.
    if (!written && !(await this.options.facts.durable([entry]))) {
      this.dirty = true;
      return false;
    }
    this.results.set(entry.file, compressedEntrySeed(entry));
    // The batch carries the display form. The writer measured the stored line and reported its place, and a writer that
    // gave no line has it measured here, with no place. `bytes` counts the line break.
    const line: CompressedStoredLine = stored ?? compressedStoreLine(entry);
    this.outbox.set(entry.file, compressedPollItem(line.entry, line.bytes - 1, line.position));
    // A held opening of this revision needs no second write.
    const held = this.openingEntries.get(entry.file);
    const openingWritten =
      held?.opening && compressedEntryCurrent(held, { size: entry.size!, mtimeMs: entry.mtimeMs! });
    if (entry.opening && !entry.unreadable && !openingWritten) {
      const opening = compressedOpeningEntry(entry);
      this.openingEntries.set(entry.file, opening);
      await this.appendOpenings([opening]);
    }
    this.armFlush();
    return true;
  }

  private armFlush(): void {
    if (this.cancelFlush || !this.outbox.size || this.disposed) return;
    this.cancelFlush = this.schedule(Math.max(0, this.lastFlush + BATCH_INTERVAL_MS - this.now()), () => {
      this.cancelFlush = null;
      this.flush();
    });
  }

  // At most one batch per second, of 4 MiB of stored lines or one larger record. The walk stops at the first boundary.
  private flush(): void {
    if (!this.outbox.size || this.disposed) return;
    if (this.cancelFlush || this.now() < this.lastFlush + BATCH_INTERVAL_MS) return this.armFlush();
    const length = compressedBatchLength(this.outbox.values(), (item) => item.fullBytes);
    const batch: CompressedPollItem[] = [];
    for (const [file, item] of this.outbox) {
      if (batch.length === length) break;
      batch.push(item);
      this.outbox.delete(file);
    }
    this.lastFlush = this.now();
    const flush = ++this.flushCount;
    for (const item of batch)
      this.flushed.set(item.entry.file, { flush, entry: compressedEntrySeed(item.entry), position: item.position });
    const backfillMs = Math.round(this.unpostedMs);
    this.unpostedMs -= backfillMs;
    this.options.post({ ...compressedFactsPost(batch), backfillMs });
    this.armFlush();
  }
}

// Runs discovery requests one at a time. A request that arrives during another waits, and a newer request replaces it.
// After the first complete discovery reply of the worker, a request waits for one backfill slice when the backfill is
// parked between slices or decodes a slice and no reader waits, so a chain of continuations leaves the backfill a share
// of the worker. A parked backfill starts the slice, and a decode in work ends the slice it holds. At any other step of
// the backfill, such as a plan or a store call, the request starts at once. Until that reply each request starts at
// once. A slice in work finishes beside a request that starts at once or that reaches the limit of its wait.
export class DiscoveryQueue<Message extends { id: number }> {
  private running = false;
  private waiting: Message | undefined;
  private completeReply = false;

  constructor(
    private readonly options: {
      execute: (message: Message) => Promise<unknown>;
      // Answers a request that will not run.
      drop: (message: Message) => void;
      backfills: () => Iterable<CompressedBackfill>;
    },
  ) {}

  get busy(): boolean {
    return this.running || !!this.waiting;
  }

  get hasWaiting(): boolean {
    return !!this.waiting;
  }

  // True after the first complete discovery reply of the worker. A backfill gets no turn from discovery before it.
  get repliedComplete(): boolean {
    return this.completeReply;
  }

  noteReply(value: { kind: string; complete?: boolean }): void {
    if (value.kind === 'claude-children' && value.complete) this.completeReply = true;
  }

  submit(message: Message): void {
    if (this.running) {
      if (this.waiting) this.options.drop(this.waiting);
      this.waiting = message;
      return;
    }
    const slice = this.slice();
    if (!slice) {
      this.run(message);
      return;
    }
    this.running = true;
    this.waiting = message;
    void slice.then(() => this.release());
  }

  cancel(id: number): void {
    if (this.waiting?.id !== id) return;
    this.options.drop(this.waiting);
    this.waiting = undefined;
  }

  private slice(): Promise<unknown> | null {
    if (!this.completeReply) return null;
    const turns = [...this.options.backfills()].flatMap((backfill) => backfill.takeTurn() ?? []);
    return turns.length ? Promise.all(turns) : null;
  }

  private run(message: Message): void {
    this.running = true;
    void this.options.execute(message).finally(() => {
      if (!this.waiting) {
        this.running = false;
        return;
      }
      void (this.slice() ?? Promise.resolve()).then(() => setImmediate(() => this.release()));
    });
  }

  private release(): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    this.running = false;
    if (waiting) this.run(waiting);
  }
}
