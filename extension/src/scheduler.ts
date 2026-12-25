import * as path from 'node:path';
import { isCompressedRolloutName } from './compressedrollouts';

export interface SchedulerClock {
  now(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(timer: unknown): void;
}

export interface ScheduledRun {
  cause: 'quiet' | 'maximum' | 'flush';
  firstAt: number;
  lastAt: number;
  firedAt: number;
}

const systemClock: SchedulerClock = {
  now: () => Date.now(),
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export class BoundedTrailingScheduler {
  private quietTimer: unknown | null = null;
  private maximumTimer: unknown | null = null;
  private firstAt: number | null = null;
  private lastAt: number | null = null;

  constructor(
    private readonly quietMs: number,
    private readonly maximumMs: number,
    private readonly run: (event: ScheduledRun) => void,
    private readonly clock: SchedulerClock = systemClock,
  ) {
    if (!(quietMs > 0) || !(maximumMs >= quietMs)) {
      throw new Error('A bounded scheduler needs a positive quiet period no longer than its maximum wait.');
    }
  }

  offer(): void {
    const now = this.clock.now();
    if (this.firstAt === null) {
      this.firstAt = now;
      this.maximumTimer = this.clock.setTimer(() => this.fire('maximum'), this.maximumMs);
    }
    this.lastAt = now;
    if (this.quietTimer !== null) {
      this.clock.clearTimer(this.quietTimer);
    }
    this.quietTimer = this.clock.setTimer(() => this.fire('quiet'), this.quietMs);
  }

  flush(): boolean {
    if (this.firstAt === null) {
      return false;
    }
    this.fire('flush');
    return true;
  }

  cancel(): void {
    this.clearTimers();
    this.firstAt = null;
    this.lastAt = null;
  }

  get pending(): boolean {
    return this.firstAt !== null;
  }

  pendingAge(now = this.clock.now()): number | null {
    return this.firstAt === null ? null : Math.max(0, now - this.firstAt);
  }

  private fire(cause: ScheduledRun['cause']): void {
    if (this.firstAt === null || this.lastAt === null) {
      return;
    }
    const event: ScheduledRun = {
      cause,
      firstAt: this.firstAt,
      lastAt: this.lastAt,
      firedAt: this.clock.now(),
    };
    this.clearTimers();
    this.firstAt = null;
    this.lastAt = null;
    this.run(event);
  }

  private clearTimers(): void {
    if (this.quietTimer !== null) {
      this.clock.clearTimer(this.quietTimer);
    }
    if (this.maximumTimer !== null) {
      this.clock.clearTimer(this.maximumTimer);
    }
    this.quietTimer = null;
    this.maximumTimer = null;
  }
}

export interface IntegritySource {
  file: string;
  warm: boolean;
}

// Periodic passes retain their position while targeted work arrives. All lanes share one batch.
export class IntegrityScheduler {
  private sources: readonly IntegritySource[] = [];
  private promoted = new Map<string, number>();
  private pending = new Set<string>();
  private passes: ({ files: string[]; offset: number; owed: boolean } | undefined)[] = [];
  private deadlines = [0, 0];
  private timer: unknown | null = null;
  private active = false;
  private generation = 0;
  private running = false;
  private lane = 0;

  constructor(
    private readonly check: (files: readonly string[], current: () => boolean) => Promise<void>,
    private readonly discover: () => void,
    private readonly clock: SchedulerClock = systemClock,
    private readonly batchSize = 16,
  ) {}

  update(sources: readonly IntegritySource[]): void {
    this.sources = sources;
  }

  warmFiles(): ReadonlySet<string> {
    return new Set(this.sources.filter((source) => this.warm(source)).map((source) => source.file));
  }

  promote(files: Iterable<string>): void {
    for (const file of files) {
      this.promoted.set(file, this.clock.now());
      this.pending.add(file);
    }
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    this.timer = null;
    this.wake();
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.deadlines = [this.clock.now(), this.clock.now() + 15 * 60_000];
    this.wake();
  }

  pause(): void {
    this.active = false;
    this.generation++;
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    this.timer = null;
    this.passes = [];
  }

  private warm(source: IntegritySource): boolean {
    return source.warm || this.clock.now() - (this.promoted.get(source.file) ?? -Infinity) < 7 * 86_400_000;
  }

  private wake(): void {
    if (!this.active || this.timer !== null || this.running) return;
    this.timer = this.clock.setTimer(() => {
      this.timer = null;
      void this.run();
    }, 0);
  }

  private async run(): Promise<void> {
    if (!this.active || this.running) return;
    this.running = true;
    const generation = this.generation;
    const current = () => this.active && generation === this.generation;
    try {
      for (let lane = 0; lane < 2; lane++) {
        if (this.clock.now() < this.deadlines[lane]) continue;
        this.deadlines[lane] = this.clock.now() + (lane === 0 ? 30_000 : 15 * 60_000);
        const pass = this.passes[lane];
        if (pass) pass.owed = true;
        else this.passes[lane] = this.pass(lane);
        if (lane === 1) this.discover();
      }
      let files: string[] = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        const lane = this.lane++ % 3;
        if (lane === 2) {
          for (const file of this.pending) {
            files.push(file);
            this.pending.delete(file);
            if (files.length === this.batchSize) break;
          }
        } else {
          const pass = this.passes[lane];
          if (!pass) continue;
          files = pass.files.slice(pass.offset, pass.offset + this.batchSize);
          pass.offset += files.length;
          if (pass.offset >= pass.files.length) {
            this.passes[lane] = undefined;
            if (pass.owed) this.passes[lane] = this.pass(lane);
          }
        }
        if (files.length) break;
      }
      if (files.length) await this.check(files, current);
    } finally {
      this.running = false;
      if (this.active) {
        const work = this.pending.size > 0 || this.passes.some(Boolean);
        this.timer = this.clock.setTimer(
          () => {
            this.timer = null;
            void this.run();
          },
          work ? 0 : Math.max(0, Math.min(...this.deadlines) - this.clock.now()),
        );
      }
    }
  }

  private pass(lane: number): { files: string[]; offset: number; owed: boolean } {
    return {
      files: this.sources.filter((source) => this.warm(source) === (lane === 0)).map((source) => source.file),
      offset: 0,
      owed: false,
    };
  }
}

export type WatcherWakeReason = 'transcript' | 'activity-fallback';

// Why a wake cannot name its files and walks the whole catalog instead.
// `missingFilename`: the watcher delivered an event without a filename.
// `createOrRename`: a file appeared, moved or disappeared.
// `requested`: the host asked for a walk.
// `activityFallbackNoFile`: a live session has no listed transcript.
// `noPaths`: the batch named no file.
// `unknownPath`: a named file is outside the held catalog.
// `unspecified`: the batch required a walk without naming a cause.
export type WatcherBroadReason =
  | 'missingFilename'
  | 'createOrRename'
  | 'requested'
  | 'activityFallbackNoFile'
  | 'noPaths'
  | 'unknownPath'
  | 'unspecified';

export interface WatcherWakeBatch {
  eventCount: number;
  changedPaths: string[];
  // Paths whose event reported a file that appeared, moved or disappeared.
  createdPaths: string[];
  // Compressed rollouts that an event named, as the watcher joined them. They take no part in the refresh decision.
  compressedPaths: string[];
  broadRequired: boolean;
  broadReasons: WatcherBroadReason[];
  // A shown session gained live activity that no drawn card carries, so the wake draws even
  // when no file moved.
  drawRequired: boolean;
  reasons: WatcherWakeReason[];
  // The spellings of each changed path as the watcher joined them, keyed by the changed path. Activity paths have none.
  rawPaths?: Record<string, string[]>;
}

// The listed transcripts of the named sessions, or null when a session has no listed transcript.
export function listedFilesFor(
  sessions: readonly string[],
  catalog: readonly { sessionId: string; file: string }[],
): string[] | null {
  const files: string[] = [];
  for (const session of new Set(sessions)) {
    const listed = catalog.filter((row) => row.sessionId === session);
    if (!listed.length) {
      return null;
    }
    files.push(...listed.map((row) => row.file));
  }
  return files;
}

export class PendingWatcherWake {
  private eventCount = 0;
  private readonly changedPaths = new Set<string>();
  private readonly createdPaths = new Set<string>();
  private readonly compressedPaths = new Set<string>();
  private readonly rawPaths = new Map<string, Set<string>>();
  private broadRequired = false;
  private readonly broadReasons = new Set<WatcherBroadReason>();
  private drawRequired = false;
  private readonly reasons = new Set<WatcherWakeReason>();

  noteFileEvent(
    directory: string,
    filename: unknown,
    kind: string,
    normalize: (file: string) => string = (file) => file,
  ): boolean {
    if (typeof filename === 'string' && !filename.endsWith('.jsonl')) {
      // A compressed rollout rides with the next batch and wakes nothing of its own.
      if (isCompressedRolloutName(filename)) this.compressedPaths.add(path.join(directory, filename));
      return false;
    }
    this.eventCount++;
    this.reasons.add('transcript');
    if (typeof filename !== 'string') {
      this.broadRequired = true;
      this.broadReasons.add('missingFilename');
      return true;
    }
    const raw = path.join(directory, filename);
    const file = normalize(raw);
    this.changedPaths.add(file);
    const spellings = this.rawPaths.get(file);
    if (spellings) spellings.add(raw);
    else this.rawPaths.set(file, new Set([raw]));
    if (kind !== 'change') {
      this.createdPaths.add(file);
    }
    return true;
  }

  requireBroad(reason: WatcherWakeReason): void {
    this.broadRequired = true;
    this.broadReasons.add('requested');
    this.reasons.add(reason);
  }

  // Live activity for sessions with no drawn card names their listed transcripts. Null files
  // mean a session has no listed transcript, which only the broad walk can find. Named files
  // have no count limit: each costs one stat, and the walk stats every listed file.
  noteActivityFallback(
    files: readonly string[] | null,
    draw: boolean,
    normalize: (file: string) => string = (file) => file,
  ): void {
    this.reasons.add('activity-fallback');
    if (draw) {
      this.drawRequired = true;
    }
    if (files === null) {
      this.broadRequired = true;
      this.broadReasons.add('activityFallbackNoFile');
      return;
    }
    for (const file of files) {
      this.changedPaths.add(normalize(file));
    }
  }

  snapshot(): WatcherWakeBatch {
    return {
      eventCount: this.eventCount,
      changedPaths: [...this.changedPaths].sort(),
      createdPaths: [...this.createdPaths].sort(),
      compressedPaths: [...this.compressedPaths].sort(),
      broadRequired: this.broadRequired,
      broadReasons: [...this.broadReasons].sort(),
      drawRequired: this.drawRequired,
      reasons: [...this.reasons].sort(),
      rawPaths: Object.fromEntries([...this.rawPaths].map(([file, spellings]) => [file, [...spellings].sort()])),
    };
  }

  take(): WatcherWakeBatch {
    const batch = this.snapshot();
    this.eventCount = 0;
    this.changedPaths.clear();
    this.createdPaths.clear();
    this.compressedPaths.clear();
    this.rawPaths.clear();
    this.broadRequired = false;
    this.broadReasons.clear();
    this.drawRequired = false;
    this.reasons.clear();
    return batch;
  }

  clear(): void {
    this.take();
  }
}

// The catalog files of the Claude sessions whose session directory holds `file`. A session directory sits beside its
// transcript and is named for the session. Child transcripts sit in its `subagents` directory. Null means no listed
// session owns the path. `normalize` applies the platform's path rules, and the result keeps the listed file names.
export function sessionDirectoryOwners(
  catalog: readonly { agent: string; file: string; sessionId: string; childTranscript?: boolean }[],
  normalize: (file: string) => string,
): (file: string) => string[] | null {
  let owners: Map<string, string[]> | null = null;
  const parent = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));
  return (file) => {
    if (!owners) {
      owners = new Map();
      for (const row of catalog) {
        if (row.agent !== 'claude' || row.childTranscript === true) continue;
        const directory = `${parent(normalize(row.file))}/${normalize(row.sessionId)}`;
        owners.set(directory, [...(owners.get(directory) ?? []), row.file]);
      }
    }
    const directory = parent(normalize(file));
    const name = directory.slice(directory.lastIndexOf('/') + 1);
    return (
      owners.get(directory) ?? (name === normalize('subagents') ? owners.get(parent(directory)) : undefined) ?? null
    );
  };
}

// Where a path outside the held catalog sits, so a counter can say which files keep the catalog walking. The first
// shape that matches decides.
// `walkListedNotHeld`: a walk under other repository roots listed the file, and the held catalog does not list it. A
// walk under the current roots admits its listed files to a targeted decision.
// `walkedUnlistedChild`, `walkedUnlistedClaude` and `walkedUnlistedCodex`: the last walk's file list holds the file, a
// child transcript in a `subagents` directory, another Claude file or a rollout, and the walk did not list it.
// `newBesideClaudeTranscript`, `newBesideChildTranscript` and `newBesideCodexRollout`: the last walk's file list does not
// hold the file, and its directory holds a listed transcript, child transcript or rollout.
// `unlistedDirectory`: the file is inside a source root, and its directory holds no listed file.
// `outsideRoots`: the file is outside every source root.
// `unclassified`: no walk recorded its files.
export type UnknownPathShape =
  | 'walkListedNotHeld'
  | 'walkedUnlistedChild'
  | 'walkedUnlistedClaude'
  | 'walkedUnlistedCodex'
  | 'newBesideClaudeTranscript'
  | 'newBesideChildTranscript'
  | 'newBesideCodexRollout'
  | 'unlistedDirectory'
  | 'outsideRoots'
  | 'unclassified';

// The shape of each path outside the held catalog, from the catalog, the last walk's listed files and the files that walk
// enumerated. `normalize` applies the platform's path rules to every input alike. The returned function builds its
// indexes on its first call and keeps them, so a caller reuses it while the inputs stay the same.
export function unknownPathShapes(
  catalog: readonly { agent: string; file: string; childTranscript?: boolean }[],
  walked: {
    listed: readonly { file: string }[];
    claude: { root?: string; files: readonly string[] };
    codex: { root?: string; files: readonly string[] };
  } | null,
  normalize: (file: string) => string,
): (file: string) => UnknownPathShape {
  let index: {
    walkListed: Set<string>;
    claude: Set<string>;
    codex: Set<string>;
    listed: Map<string, Set<'claude' | 'child' | 'codex'>>;
    roots: string[];
  } | null = null;
  const parent = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')));
  return (file) => {
    if (!walked) return 'unclassified';
    if (!index) {
      const listed = new Map<string, Set<'claude' | 'child' | 'codex'>>();
      for (const row of catalog) {
        const directory = parent(normalize(row.file));
        const kinds = listed.get(directory) ?? new Set();
        kinds.add(row.agent === 'codex' ? 'codex' : row.childTranscript === true ? 'child' : 'claude');
        listed.set(directory, kinds);
      }
      index = {
        walkListed: new Set(walked.listed.map((row) => normalize(row.file))),
        claude: new Set(walked.claude.files.map(normalize)),
        codex: new Set(walked.codex.files.map(normalize)),
        listed,
        roots: [walked.claude.root, walked.codex.root].flatMap((root) =>
          root ? [normalize(root).replace(/\/+$/, '')] : [],
        ),
      };
    }
    const target = normalize(file);
    if (index.walkListed.has(target)) return 'walkListedNotHeld';
    if (index.claude.has(target)) {
      return parent(target).endsWith(`/${normalize('subagents')}`) ? 'walkedUnlistedChild' : 'walkedUnlistedClaude';
    }
    if (index.codex.has(target)) return 'walkedUnlistedCodex';
    const kinds = index.listed.get(parent(target));
    if (kinds?.has('claude')) return 'newBesideClaudeTranscript';
    if (kinds?.has('child')) return 'newBesideChildTranscript';
    if (kinds?.has('codex')) return 'newBesideCodexRollout';
    return index.roots.some((root) => target.startsWith(`${root}/`)) ? 'unlistedDirectory' : 'outsideRoots';
  };
}

// The capture's name for a file extension. Only `.jsonl` names reach a watcher decision, and any other extension counts
// as `other`, so a file name never becomes a capture key.
export function unknownPathExtension(file: string): '.jsonl' | 'other' {
  return path.extname(file).toLowerCase() === '.jsonl' ? '.jsonl' : 'other';
}

// The listing state that lets a watcher batch leave its walk to the poll. Every field must hold. The last walk listed the
// current roots, and scope is ready with roots. Both source enumerations are complete. The Codex enumeration came from a
// traversal of the rollout tree, not from saved names. No catalog walk that folds requests, Codex priming, cold pass or
// waiting refresh runs. `refreshPending` leaves out a waiting request whose walk the running walk took over, once that walk
// folds no more requests.
export interface BackstopListingState {
  walkedCatalogCurrent: boolean;
  scopeReady: boolean;
  roots: readonly string[];
  claudeComplete: boolean;
  codexComplete: boolean;
  codexSeeded: boolean;
  codexPhysical: boolean;
  walkRunning: boolean;
  priming: boolean;
  coldPass: boolean;
  refreshPending: boolean;
}

export function backstopListingReady(state: BackstopListingState): boolean {
  return (
    state.walkedCatalogCurrent &&
    state.scopeReady &&
    state.roots.length > 0 &&
    state.claudeComplete &&
    state.codexComplete &&
    !state.codexSeeded &&
    state.codexPhysical &&
    !state.walkRunning &&
    !state.priming &&
    !state.coldPass &&
    !state.refreshPending
  );
}

// Answers whether a changed path is a rollout of another folder that the last walk enumerated. The path's one spelling
// must match exactly one raw entry of `files`. On Windows, `normalize` decides the match. On POSIX, the spelling must
// equal the entry, so `a\b.jsonl` never matches an entry `a/b.jsonl`. The entry's held working folder must be outside the
// roots, and `kept` must not name the entry. The returned function builds its index on its first call and keeps it.
export function foreignRolloutPaths(
  files: readonly string[],
  normalize: (file: string) => string,
  posix: boolean,
  workingFolder: (file: string) => string | null | undefined,
  inRoots: (cwd: string) => boolean,
  kept: (file: string) => boolean,
): (file: string, spellings: readonly string[]) => boolean {
  let entries: Map<string, string[]> | null = null;
  return (file, spellings) => {
    if (!entries) {
      entries = new Map();
      for (const raw of files) {
        const key = normalize(raw);
        const held = entries.get(key);
        if (held) held.push(raw);
        else entries.set(key, [raw]);
      }
    }
    if (spellings.length !== 1 || normalize(spellings[0]) !== file) return false;
    const raws = entries.get(file);
    if (raws?.length !== 1) return false;
    const raw = raws[0];
    if (posix && raw !== spellings[0]) return false;
    const cwd = workingFolder(raw);
    return !!cwd && !inRoots(cwd) && !kept(raw);
  };
}

// The evidence for a batch whose walk the poll serves. `compressedAdded` is true when the batch's compressed names moved
// the held set. `listingReady` is the result of `backstopListingReady`. `foreign` is the result of `foreignRolloutPaths`.
export interface BackstopOnlyEvidence {
  compressedAdded: boolean;
  listingReady: boolean;
  foreign: (file: string, spellings: readonly string[]) => boolean;
}

// True when a batch that decided `unknownPath` alone leaves its walk to the poll. The batch has the `transcript` reason
// alone, no draw and no new compressed name. Each distinct changed path decided `unknownPath`, the listing is ready and
// each path is a rollout of another folder. A required walk, such as for a missing filename, returns before this check,
// and a created or moved path decides `createOrRename`.
function backstopOnlyBatch(batch: WatcherWakeBatch, unknownPaths: string[], evidence: BackstopOnlyEvidence): boolean {
  return (
    batch.reasons.length === 1 &&
    batch.reasons[0] === 'transcript' &&
    !batch.drawRequired &&
    !evidence.compressedAdded &&
    unknownPaths.length === new Set(batch.changedPaths).size &&
    evidence.listingReady &&
    unknownPaths.every((file) => evidence.foreign(file, batch.rawPaths?.[file] ?? []))
  );
}

// The decision names why it walks, so a counter can say which cause keeps the catalog walking. A path outside the held
// catalog that a listed session's directory holds, such as a new child transcript, revalidates that session's files
// instead. The refresh that follows still sends child discovery, which lists a child that its parent records.
// `ownedPaths` counts those paths. A path that the last walk listed and the held catalog lacks, such as a session that
// discovery has not accepted yet, is named as it is, and the refresh revalidates the walked row. `walkListedPaths`
// counts those paths. `unknownPaths` names the paths that decided `unknownPath`.
// A created or moved path that no listed session owns walks, and so does a listed path that moved, because a walk is
// the read that finds additions, removals and replacements. A delete or rename of a listed rollout whose compressed twin
// exists is a form change, which `formChange` decides, and it takes no walk. A broad batch runs its walk and decides no
// form change.
// A batch that `backstopOnly` admits decides `backstopOnly` in place of `unknownPath`. It starts no refresh and leaves one
// broad walk owed, which the poll serves. `backstopOnlyPaths` names its paths. Any other batch decides as above, whole.
export function watcherRefreshDecision(
  batch: WatcherWakeBatch,
  knownPath: (file: string) => boolean,
  ownersOf: (file: string) => string[] | null = () => null,
  walkListed: (file: string) => boolean = () => false,
  formChange: (file: string) => boolean = () => false,
  backstopOnly?: BackstopOnlyEvidence,
): {
  kind: 'broad' | 'targeted' | 'backstopOnly';
  changedPaths: string[];
  broadReasons: WatcherBroadReason[];
  ownedPaths: number;
  walkListedPaths: number;
  unknownPaths: string[];
  formChanges?: string[];
  backstopOnlyPaths?: string[];
} {
  const created = new Set(batch.createdPaths);
  const owned = new Map<string, string[] | null>();
  const ownerFiles = (file: string) => {
    if (!owned.has(file)) owned.set(file, knownPath(file) ? null : ownersOf(file));
    return owned.get(file)!;
  };
  if (batch.broadRequired) {
    const broadReasons = [
      ...new Set([
        ...batch.broadReasons,
        ...(batch.createdPaths.some((file) => !ownerFiles(file)) ? ['createOrRename' as const] : []),
      ]),
    ].sort();
    return {
      kind: 'broad',
      changedPaths: [],
      broadReasons: broadReasons.length ? broadReasons : ['unspecified'],
      ownedPaths: 0,
      walkListedPaths: 0,
      unknownPaths: [],
    };
  }
  if (batch.changedPaths.length === 0) {
    return {
      kind: 'broad',
      changedPaths: [],
      broadReasons: ['noPaths'],
      ownedPaths: 0,
      walkListedPaths: 0,
      unknownPaths: [],
    };
  }
  const broadReasons = new Set<WatcherBroadReason>();
  const changedPaths = new Set<string>();
  const unknownPaths: string[] = [];
  const formChanges: string[] = [];
  let ownedPaths = 0;
  let walkListedPaths = 0;
  for (const file of batch.changedPaths) {
    const owners = ownerFiles(file);
    if (owners) {
      ownedPaths++;
      for (const owner of owners) changedPaths.add(owner);
    } else if (created.has(file)) {
      if (knownPath(file) && formChange(file)) formChanges.push(file);
      else broadReasons.add('createOrRename');
    } else if (knownPath(file)) {
      changedPaths.add(file);
    } else if (walkListed(file)) {
      walkListedPaths++;
      changedPaths.add(file);
    } else {
      broadReasons.add('unknownPath');
      unknownPaths.push(file);
    }
  }
  if (
    backstopOnly &&
    broadReasons.size === 1 &&
    broadReasons.has('unknownPath') &&
    backstopOnlyBatch(batch, unknownPaths, backstopOnly)
  ) {
    return {
      kind: 'backstopOnly',
      changedPaths: [],
      broadReasons: [],
      ownedPaths: 0,
      walkListedPaths: 0,
      unknownPaths: [],
      backstopOnlyPaths: unknownPaths,
    };
  }
  if (broadReasons.size) {
    return {
      kind: 'broad',
      changedPaths: [],
      broadReasons: [...broadReasons].sort(),
      ownedPaths: 0,
      walkListedPaths: 0,
      unknownPaths,
    };
  }
  return {
    kind: 'targeted',
    changedPaths: [...changedPaths].sort(),
    broadReasons: [],
    ownedPaths,
    walkListedPaths,
    unknownPaths: [],
    ...(formChanges.length ? { formChanges } : {}),
  };
}

// How long a catalog refresh holds the triggers that wait behind it. After this, the next waiting
// trigger abandons the refresh in flight and runs, so a worker request that never answers cannot
// hold every later refresh. A catalog walk that runs when the deadline passes is not abandoned. The
// refresh gets a full deadline again when that walk ends.
export const CATALOG_REFRESH_DEADLINE_MS = 30_000;
// While spend-only replies keep asking for another pass, a moved dispatched figure refreshes the catalog at most once in
// this time.
export const DISPATCH_FIGURES_REFRESH_MS = 2_000;

// How long one catalog walk runs. A walk that runs longer stops, and its refresh ends without a new
// catalog, so a walk that never ends cannot hold every later refresh.
export const CATALOG_WALK_DEADLINE_MS = 120_000;

export interface RefreshRequest {
  reason: string;
  force: boolean;
  reuseCatalog: boolean;
  metadataAfterRender: boolean;
  // Null or empty asks for the broad catalog walk unless the request reuses the held catalog.
  changedPaths: string[] | null;
  // The running walk that folded a broad walk into this request. `settleWalkFold` ends the fold when that walk ends.
  walkFolded?: object;
  // The reasons of the merged requesters that asked to list the catalog again, set when the merge runs as `coalesced`.
  walkReasons?: string[];
}

// Folds a refresh request into the one that waits behind the refresh in flight. The result
// does everything that either request asked for. A request that reuses the held catalog asks
// for no walk, and the files it names stay named. Targeted requests revalidate the union of
// their files, and a broad request that names no file makes the result broad. A render before
// metadata stays only when both accept it. `walkRunning` is a catalog walk that still folds requests, or a cold pass. A
// request that walks and names no file reuses the catalog that `walkRunning` lists, so it does not start another walk. It
// also takes over a fold from an earlier walk, because its catalog serves that request too. A merge of different requesters
// keeps the reasons of the requesters that list the catalog again, so the counters can name them.
export function mergeRefreshRequests(
  pending: RefreshRequest | null,
  next: RefreshRequest,
  walkRunning: object | null = null,
): RefreshRequest {
  const requests = (pending ? [pending, next] : [next]).map((request) =>
    walkRunning && (request.walkFolded || (!request.reuseCatalog && !request.changedPaths?.length))
      ? { ...request, reuseCatalog: true, walkFolded: walkRunning }
      : request,
  );
  const walkFolded = requests.find((request) => request.walkFolded)?.walkFolded;
  const reason = pending && pending.reason !== next.reason ? 'coalesced' : next.reason;
  const walkReasons = [
    ...new Set(
      requests.flatMap((request) =>
        !request.reuseCatalog || request.walkFolded ? (request.walkReasons ?? [request.reason]) : [],
      ),
    ),
  ].sort();
  const reuseCatalog = requests.every((request) => request.reuseCatalog);
  const walking = requests.filter((request) => !request.reuseCatalog);
  const named = [...new Set(requests.flatMap((request) => request.changedPaths ?? []))];
  const changedPaths =
    named.length && (reuseCatalog || walking.every((request) => request.changedPaths?.length)) ? named : null;
  return {
    reason,
    force: requests.some((request) => request.force),
    reuseCatalog,
    metadataAfterRender: requests.every((request) => request.metadataAfterRender),
    changedPaths,
    ...(walkFolded ? { walkFolded } : {}),
    ...(reason === 'coalesced' && walkReasons.length ? { walkReasons } : {}),
  };
}

// Ends the fold of the walk that just ended. A walk that listed the catalog keeps the fold. A walk that ended without a
// catalog hands the broad walk back, so the waiting request walks. A fold that another walk owns stays.
export function settleWalkFold(pending: RefreshRequest | null, walk: object, listed: boolean): RefreshRequest | null {
  if (!pending?.walkFolded || pending.walkFolded !== walk) return pending;
  const { walkFolded: _folded, ...request } = pending;
  return listed ? request : { ...request, reuseCatalog: false, changedPaths: null };
}

// Live child events that change no fact a file records. Their refresh names no file, so it revalidates only the held
// catalog's selected session and held identities.
const DRAW_ONLY_CHILD_EVENTS = new Set(['ready', 'skills', 'permissionMode', 'rateLimit', 'remoteControl', 'error']);

// True when a live child event records into its session's transcript, so its refresh revalidates the session's files.
export function childEventNamesFiles(kind: string): boolean {
  return !DRAW_ONLY_CHILD_EVENTS.has(kind);
}

// Live child events that start no refresh while a watcher covers each listed file of the session. A `thinking` event
// carries no data. The directory watcher, the poll and the turn's later events bring its transcript writes to the panel.
const NO_REFRESH_CHILD_EVENTS = new Set(['thinking']);

// True when a live child event starts a refresh whatever the watchers cover.
export function childEventRefreshes(kind: string): boolean {
  return !NO_REFRESH_CHILD_EVENTS.has(kind);
}

// The longest that a warm start's finished cold pass waits for the first list to paint before it lists its walk.
export const COLD_PASS_PAINT_LIMIT_MS = 5_000;

// How long after the last catalog walk started the poll walks with no moved directory. The walk finds growth in a
// directory that no watcher covers, and a new file in a directory that the stat list misses. A walk that watcher batches
// left owed waits as long after its oldest batch. It also waits as long after the start of the last walk that could serve
// it.
export const POLL_BACKSTOP_WALK_MS = 60_000;

// The most directories one poll stats. Past it, the poll stats the child directories, and then every directory, in
// rotation.
export const POLL_DIRECTORY_STAT_LIMIT = 500;

// The most session files without a prompt that a quiet poll stats. A refresh of the held catalog that checked more of
// them records no quiet basis.
export const QUIET_POLL_PROMPT_FILE_LIMIT = 64;

// The directories the last walk enumerated. A new entry in a `listing` directory, such as a project, rollout date or
// source root, needs a walk. A new entry in a `children` directory, a session's `subagents` directory, needs child
// discovery for the session that owns it.
export interface PollDirectories {
  listing: readonly string[];
  children: readonly string[];
}

// One directory stat. `print` changes whenever the directory's modification time or identity changes.
export interface DirectoryStat {
  mtimeMs: number;
  print: string;
}

// The last completed catalog walk, numbered, with the time it started. `pendingSince` is the start of a walk that has not
// completed, or null.
export interface CatalogWalkTimes {
  generation: number;
  startedAt: number;
  pendingSince: number | null;
}

export type PollDecision =
  | { kind: 'walk'; cause: 'noListing' | 'directory' | 'backstop' }
  | { kind: 'children'; directories: string[] }
  | { kind: 'reuse' };

// Decides whether a poll walks the catalog. A new entry moves its directory's modification time on Windows, macOS and
// Linux, so each poll stats the directories that the last walk enumerated. A directory moved when its stat differs from
// the one this gate held since that walk, or, at its first stat since the walk, when it changed after the walk started.
// Appends to a listed file move no directory: watchers report them, and the backstop walk finds the rest.
export class PollDirectoryGate {
  private readonly seen = new Map<string, string | null>();
  private generation: number | null = null;
  private epoch = 0;
  private cursor = 0;
  stats = 0;

  constructor(
    private readonly statOf: (directory: string) => Promise<DirectoryStat | null>,
    private readonly limit = POLL_DIRECTORY_STAT_LIMIT,
  ) {}

  // `walk` is read again after the stats, so a walk that completed or started meanwhile decides with its own times.
  async decide(
    directories: PollDirectories | null,
    walk: () => CatalogWalkTimes | null,
    now: () => number,
  ): Promise<PollDecision> {
    const before = walk();
    if (!directories || !before) return { kind: 'walk', cause: 'noListing' };
    const checked = this.select(directories);
    this.stats = checked.length;
    const epoch = this.epoch;
    const stats = await Promise.all(checked.map((directory) => this.statOf(directory).catch(() => null)));
    const after = walk();
    // A walk that completed during the stats listed the catalog again, and a cleared gate no longer holds its stats.
    if (epoch !== this.epoch || !after || after.generation !== before.generation) return { kind: 'reuse' };
    if (this.generation !== after.generation) {
      this.seen.clear();
      this.generation = after.generation;
    }
    const moved = checked.filter((directory, index) => {
      const stat = stats[index];
      const held = this.seen.get(directory);
      this.seen.set(directory, stat?.print ?? null);
      return held === undefined ? stat !== null && stat.mtimeMs >= after.startedAt : held !== (stat?.print ?? null);
    });
    const listing = new Set(directories.listing);
    const walking = after.pendingSince !== null && now() - after.pendingSince < POLL_BACKSTOP_WALK_MS;
    if (moved.some((directory) => listing.has(directory))) return { kind: 'walk', cause: 'directory' };
    if (!walking && now() - after.startedAt >= POLL_BACKSTOP_WALK_MS) return { kind: 'walk', cause: 'backstop' };
    const children = moved.filter((directory) => !listing.has(directory));
    if (children.length) return { kind: 'children', directories: children };
    return { kind: 'reuse' };
  }

  // Every directory fits, or every listing directory with child directories in rotation, or every directory in
  // rotation when the listing directories alone fill most of the limit.
  private select(directories: PollDirectories): string[] {
    const { listing, children } = directories;
    if (listing.length + children.length <= this.limit) return [...listing, ...children];
    const reserve = Math.floor(this.limit / 10);
    if (listing.length <= this.limit - reserve)
      return [...listing, ...this.rotate(children, this.limit - listing.length)];
    return this.rotate([...listing, ...children], this.limit);
  }

  private rotate(directories: readonly string[], count: number): string[] {
    const start = this.cursor % directories.length;
    const taken = [...directories.slice(start), ...directories.slice(0, start)].slice(0, count);
    this.cursor = (start + taken.length) % directories.length;
    return taken;
  }

  // Polling stopped, so the held stats no longer follow every change. A poll whose stats are still pending discards them.
  clear(): void {
    this.seen.clear();
    this.generation = null;
    this.epoch++;
    this.cursor = 0;
  }
}
