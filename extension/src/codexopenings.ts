import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { readTextWithSize, writeFileAtomically } from './atomicfile';
import type { CodexSessionMeta } from './codex';
import { fileIdentityValue } from './filerevision';

// CODEX_META_VERSION identifies stored opening fields and their derivation rules.
// Loading drops rows with another version and rereads their rollout openings.
//
// Bump this version when the opening fields of CodexSessionMeta or their derivation rules change.
// The file stat fields stay outside this rule, as the note below states.
// readCodexOpeningRecord in codex.ts owns those rules and calls codexStartedAt,
// codexReplayBoundaryAt, guardianPayloadAt, stamp, codexAgentPath, and their helpers.
// Changed rules can leave the stored shape valid, so shape validation cannot detect them.
//
// This version is independent of VERSION in derivedcache.ts.
// A bump rereads every stored rollout opening on the machine.
// File identity keeps this version. An entry without it lists as it stands, and the cold opening pass qualifies it.
export const CODEX_META_VERSION = 4;

// Unversioned opening rows use the derived session cache version below.
// Versions before 27 lack startedAt and have no supported opening metadata version.
const LEGACY_CODEX_META_VERSIONS: ReadonlyMap<number, number> = new Map([
  [27, 1],
  [28, 1],
  [29, 1],
]);

// Saves attempt takeover when a lock reaches this age.
// A dead holder or a paused live holder can leave a lock past the threshold.
export const CODEX_OPENINGS_LOCK_STALE_MS = 30_000;

interface StoredOpenings {
  codexMetaVersion: number;
  codexMetas: { file: string; meta: CodexSessionMeta }[];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
function nullableFinite(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

// Validates required stored fields and optional file stats and nativeSpawnedAt.
// Invalid rows are dropped individually.
export function isStoredCodexMeta(value: unknown): value is CodexSessionMeta {
  return (
    record(value) &&
    ((value.size === undefined && value.mtimeMs === undefined) ||
      (typeof value.size === 'number' &&
        Number.isSafeInteger(value.size) &&
        value.size >= 0 &&
        typeof value.mtimeMs === 'number' &&
        Number.isFinite(value.mtimeMs))) &&
    (value.fileIdentity === undefined ||
      (record(value.fileIdentity) &&
        (value.fileIdentity.dev === undefined || fileIdentityValue(value.fileIdentity.dev)) &&
        (value.fileIdentity.ino === undefined || fileIdentityValue(value.fileIdentity.ino)))) &&
    (value.sessionId === null || nonEmptyText(value.sessionId)) &&
    (value.cwd === null || nonEmptyText(value.cwd)) &&
    (value.modelProvider === null || nonEmptyText(value.modelProvider)) &&
    nullableFinite(value.openedAt) &&
    nullableFinite(value.startedAt) &&
    nullableFinite(value.replayBoundaryAt) &&
    (value.nativeSpawnedAt === undefined || nullableFinite(value.nativeSpawnedAt)) &&
    (value.launchSource === null || nonEmptyText(value.launchSource)) &&
    (value.threadSource === null || nonEmptyText(value.threadSource)) &&
    (value.parentThreadId === null || nonEmptyText(value.parentThreadId)) &&
    (value.agentPath === null || nonEmptyText(value.agentPath)) &&
    (value.subagentKind === null || nonEmptyText(value.subagentKind)) &&
    typeof value.hasSubagentSource === 'boolean'
  );
}

// Reads valid Codex opening rows from shared or workspace cache data.
// Rows with another CODEX_META_VERSION are dropped.
export function storedCodexMetas(parsed: unknown): Map<string, CodexSessionMeta> {
  const rows = new Map<string, CodexSessionMeta>();
  if (!record(parsed) || !Array.isArray(parsed.codexMetas)) {
    return rows;
  }
  const version =
    parsed.codexMetaVersion === undefined
      ? typeof parsed.version === 'number'
        ? LEGACY_CODEX_META_VERSIONS.get(parsed.version)
        : undefined
      : parsed.codexMetaVersion;
  if (version !== CODEX_META_VERSION) {
    return rows;
  }
  for (const row of parsed.codexMetas) {
    if (record(row) && nonEmptyText(row.file) && isStoredCodexMeta(row.meta)) {
      rows.set(row.file, row.meta);
    }
  }
  return rows;
}

// Reads the shared opening rows, or null for a missing, unreadable, or malformed file.
// A null result lets startup use workspace rows. `read` takes the size of the file after a read that succeeded.
export function loadCodexOpenings(file: string, read?: (bytes: number) => void): Map<string, CodexSessionMeta> | null {
  let text: string;
  try {
    const loaded = readTextWithSize(file);
    text = loaded.text;
    read?.(loaded.bytes);
  } catch {
    return null;
  }
  try {
    return storedCodexMetas(JSON.parse(text));
  } catch {
    return null;
  }
}

// Starts with shared opening rows when the file loads, including an empty map.
// Otherwise, workspace rows seed the first save into the shared file. `readBytes` is the size of the shared file after
// a read that succeeded, and null when no read succeeded.
export function codexOpeningsAtStartup(
  sharedFile: string,
  workspaceRows: ReadonlyMap<string, CodexSessionMeta> | undefined,
): { rows: ReadonlyMap<string, CodexSessionMeta>; seeded: boolean; readBytes: number | null } {
  let readBytes = null as number | null;
  const shared = loadCodexOpenings(sharedFile, (bytes) => (readBytes = bytes));
  return shared
    ? { rows: shared, seeded: false, readBytes }
    : { rows: workspaceRows ?? new Map(), seeded: true, readBytes };
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// Creates file containing token, or returns false if creation or writing fails.
export function createExclusive(file: string, token: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(file, 'wx');
  } catch {
    return false;
  }
  let written = false;
  try {
    fs.writeSync(fd, token);
    written = true;
  } catch {
    /* removed below */
  } finally {
    fs.closeSync(fd);
  }
  if (!written) {
    fs.rmSync(file, { force: true });
  }
  return written;
}

// Takes over a stale lock under a guard named for its contents and modification time.
// Only the window that creates the guard removes the lock after rechecking its identity.
// Contending windows return false.
// judged runs after the initial stale-lock read.
function takeStaleLock(lock: string, token: string, now: number, judged?: () => void): boolean {
  let mtimeMs: number;
  let text: string;
  try {
    mtimeMs = fs.statSync(lock).mtimeMs;
    if (now - mtimeMs < CODEX_OPENINGS_LOCK_STALE_MS) {
      return false;
    }
    text = fs.readFileSync(lock, 'utf8');
  } catch {
    // The lock failed inspection or reading.
    return false;
  }
  judged?.();
  const identity = createHash('sha1').update(`${mtimeMs}\n${text}`).digest('hex').slice(0, 16);
  const guard = `${lock}.${identity}.takeover`;
  if (!createExclusive(guard, token)) {
    // A window that died between taking the guard and removing it leaves the guard behind.
    try {
      if (now - fs.statSync(guard).mtimeMs >= CODEX_OPENINGS_LOCK_STALE_MS) {
        fs.rmSync(guard, { force: true });
      }
    } catch {
      /* already removed */
    }
    return false;
  }
  try {
    if (fs.statSync(lock).mtimeMs !== mtimeMs || fs.readFileSync(lock, 'utf8') !== text) {
      return false;
    }
    fs.unlinkSync(lock);
  } catch {
    return false;
  } finally {
    fs.rmSync(guard, { force: true });
  }
  return createExclusive(lock, token);
}

// A takeover interrupted after lock removal can leave a guard that later takeovers will not encounter.
// The lock holder removes guards past CODEX_OPENINGS_LOCK_STALE_MS.
function removeAbandonedGuards(lock: string, now: number): void {
  const directory = path.dirname(lock);
  const prefix = `${path.basename(lock)}.`;
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.takeover')) {
      continue;
    }
    const guard = path.join(directory, name);
    try {
      if (now - fs.statSync(guard).mtimeMs >= CODEX_OPENINGS_LOCK_STALE_MS) {
        fs.rmSync(guard, { force: true });
      }
    } catch {
      /* already removed */
    }
  }
}

// Returns the acquired lock token, or null when acquisition fails.
// Before replacing the shared file or releasing the lock, the holder checks its token.
export function takeCodexOpeningsLock(lock: string, now = Date.now(), judged?: () => void): string | null {
  const token = `${process.pid}.${randomUUID()}`;
  if (!createExclusive(lock, token) && !takeStaleLock(lock, token, now, judged)) {
    return null;
  }
  removeAbandonedGuards(lock, now);
  return token;
}

export function releaseCodexOpeningsLock(lock: string, token: string): void {
  if (readText(lock) === token) {
    fs.rmSync(lock, { force: true });
  }
}

// The file reads of a save. The default reads run on the thread pool, so the calling thread keeps running while they wait.
export interface CodexOpeningsFileIo {
  // The text of the shared file, or null when it cannot be read.
  read(file: string): Promise<string | null>;
  // True when the rollout exists, as `fs.existsSync` answers. A link whose target is missing does not exist.
  exists(rollout: string): Promise<boolean>;
}

export const CODEX_OPENINGS_FILE_IO: CodexOpeningsFileIo = {
  read: (file) => fs.promises.readFile(file, 'utf8').catch(() => null),
  // `stat` follows a link on every platform. On Windows, `access` answers for the link itself.
  exists: (rollout) =>
    fs.promises.stat(rollout).then(
      () => true,
      () => false,
    ),
};

// The most existence checks that one save keeps waiting at once.
const EXISTENCE_LANES = 16;

async function existingRollouts(
  rollouts: readonly string[],
  exists: (rollout: string) => Promise<boolean>,
): Promise<Set<string>> {
  const found = new Set<string>();
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < rollouts.length) {
      const rollout = rollouts[next++];
      if (await exists(rollout)) found.add(rollout);
    }
  };
  await Promise.all(Array.from({ length: Math.min(EXISTENCE_LANES, rollouts.length) }, lane));
  return found;
}

// Saves opening rows into the shared file while holding its adjacent lock.
// A failed lock acquisition resolves false without waiting.
//
// For walked rollouts, rows takes precedence over the shared file.
// A walked row absent from the shared file stays only if its rollout exists.
// Shared rows outside the walk also stay only if their rollouts exist.
export async function saveCodexOpenings(
  file: string,
  rows: ReadonlyMap<string, CodexSessionMeta>,
  walked: Iterable<string>,
  replace: (temporary: string, target: string) => void = fs.renameSync,
  io: CodexOpeningsFileIo = CODEX_OPENINGS_FILE_IO,
): Promise<boolean> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const token = takeCodexOpeningsLock(lock);
  if (token === null) {
    return false;
  }
  try {
    const text = await io.read(file);
    let disk = new Map<string, CodexSessionMeta>();
    if (text !== null) {
      try {
        disk = storedCodexMetas(JSON.parse(text));
      } catch {
        // A malformed file holds no rows.
      }
    }
    const seen = new Set(walked);
    // Only a walked row that the file lacks and a file row outside the walk need an existence check.
    const unknown: string[] = [];
    for (const rollout of seen) if (!disk.has(rollout) && rows.has(rollout)) unknown.push(rollout);
    for (const rollout of disk.keys()) if (!seen.has(rollout)) unknown.push(rollout);
    const present = await existingRollouts(unknown, io.exists);
    const merged = new Map<string, CodexSessionMeta>();
    for (const rollout of seen) {
      const stored = disk.get(rollout);
      const meta = rows.get(rollout) ?? stored;
      if (meta && (stored || present.has(rollout))) {
        merged.set(rollout, meta);
      }
    }
    for (const [rollout, meta] of disk) {
      if (!seen.has(rollout) && present.has(rollout)) {
        merged.set(rollout, meta);
      }
    }
    const data: StoredOpenings = {
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: [...merged]
        .map(([rollout, meta]) => ({ file: rollout, meta }))
        .sort((a, b) => a.file.localeCompare(b.file)),
    };
    const next = JSON.stringify(data);
    // A merge that gives the text the save read leaves the file as it is. It saved only while the lock still holds its token,
    // because a window that took the lock over can have replaced the file since the read.
    if (next === text) return readText(lock) === token;
    let held = true;
    writeFileAtomically(file, next, (temporary, target) => {
      held = readText(lock) === token;
      if (held) {
        replace(temporary, target);
      }
    });
    return held;
  } finally {
    releaseCodexOpeningsLock(lock, token);
  }
}

// Delay before retrying a save that failed to acquire the lock.
export const CODEX_OPENINGS_RETRY_MS = 2_000;

// The longest wait of a shutdown for the save of the shared file.
export const CODEX_OPENINGS_SHUTDOWN_MS = 3_000;

// One save that a window's writer asks of the thread that saves the shared file. That thread keeps a copy of the window's
// rows and walk under `mirror`. `base` names the sequence of the copy that the request changes, and 0 asks for a new copy.
// `rows` and `walked` add to the copy or replace in it, and `removed` and `unwalked` leave it.
export interface CodexOpeningsSaveRequest {
  file: string;
  mirror: string;
  base: number;
  sequence: number;
  rows: [string, CodexSessionMeta][];
  removed: string[];
  walked: string[];
  unwalked: string[];
}

// `busy` means that another window held the lock or took it over during the save. `resync` means that the saving thread
// holds no copy at the request's base, so the writer sends its whole copy. `failed` means that a file operation threw.
export type CodexOpeningsSaveStatus = 'saved' | 'busy' | 'failed' | 'resync';

// Sends one request to the saving thread. Null means that the request ended without an answer, such as when the thread stopped.
export type CodexOpeningsSave = (request: CodexOpeningsSaveRequest) => Promise<CodexOpeningsSaveStatus | null>;

// The copies of the windows' rows and walks that a saving thread holds, one for each shared file.
export class CodexOpeningsMirrors {
  private readonly copies = new Map<
    string,
    { mirror: string; sequence: number; rows: Map<string, CodexSessionMeta>; walk: Set<string> }
  >();

  // The copy after the request's changes, or null when the thread holds no copy at the request's base.
  apply(request: CodexOpeningsSaveRequest): { rows: ReadonlyMap<string, CodexSessionMeta>; walk: Set<string> } | null {
    let copy = this.copies.get(request.file);
    if (request.base === 0) {
      copy = { mirror: request.mirror, sequence: 0, rows: new Map(), walk: new Set() };
      this.copies.set(request.file, copy);
    } else if (!copy || copy.mirror !== request.mirror || copy.sequence !== request.base) {
      return null;
    }
    for (const rollout of request.removed) copy.rows.delete(rollout);
    for (const [rollout, meta] of request.rows) copy.rows.set(rollout, meta);
    for (const rollout of request.unwalked) copy.walk.delete(rollout);
    for (const rollout of request.walked) copy.walk.add(rollout);
    copy.sequence = request.sequence;
    return copy;
  }
}

// Applies a request to its copy and saves the copy into the shared file.
export async function runCodexOpeningsSave(
  mirrors: CodexOpeningsMirrors,
  request: CodexOpeningsSaveRequest,
  io: CodexOpeningsFileIo = CODEX_OPENINGS_FILE_IO,
  replace: (temporary: string, target: string) => void = fs.renameSync,
): Promise<CodexOpeningsSaveStatus> {
  const copy = mirrors.apply(request);
  if (!copy) return 'resync';
  try {
    return (await saveCodexOpenings(request.file, copy.rows, copy.walk, replace, io)) ? 'saved' : 'busy';
  } catch {
    return 'failed';
  }
}

// A save on the calling thread, for a writer that has no saving thread.
export function localCodexOpeningsSave(io: CodexOpeningsFileIo = CODEX_OPENINGS_FILE_IO): CodexOpeningsSave {
  const mirrors = new CodexOpeningsMirrors();
  return (request) => runCodexOpeningsSave(mirrors, request, io);
}

// The window's opening records, whose revision moves when a row is added, removed or adopts a file identity.
interface OpeningRows {
  readonly revision: number;
  snapshot(): Iterable<[string, CodexSessionMeta]>;
}

export interface CodexOpeningsWriterOptions {
  // Runs each save. The panel host saves in the session reader worker. Without it, the writer saves on its own thread.
  save?: CodexOpeningsSave;
  // Times one synchronous part of a save on the writer's thread under a name.
  hostStep?: <T>(name: string, run: () => T) => T;
  // Hears a save that failed or ended without an answer. The rows wait for the next checkpoint.
  onUnsaved?: () => void;
  // The identity of the thread that runs the saves, read as each save starts. A thread that stops loses its copy, so a
  // save after a change of identity sends the whole copy. Without it, the identity never changes.
  thread?: () => unknown;
}

// The copy of the rows and the walk that the saving thread holds, as this writer last sent it.
interface SentCopy {
  mirror: string;
  sequence: number;
  rows: Map<string, CodexSessionMeta>;
  walk: readonly string[];
  walkSet: ReadonlySet<string>;
  // The thread that answered with this copy.
  thread: unknown;
}

// Saves opening records after the first walk when their revision differs from the last saved revision.
// One save runs at a time. A request during a save starts one more save with the newest rows when the save ends.
// Each save sends only the rows and walked paths that changed since the saving thread's copy, and the whole copy when that
// thread holds none. The saving thread reads, merges and writes the shared file.
// Failed lock acquisition retries after CODEX_OPENINGS_RETRY_MS, even when no checkpoint follows.
// Node type stripping rejects constructor parameter properties, so fields are declared separately.
export class CodexOpeningsWriter {
  private readonly file: string;
  private readonly rows: OpeningRows;
  private savedRevision: number;
  private walk: readonly string[] | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private seedDurable: boolean;
  private readonly onSeedPersisted?: () => void;
  private readonly save: CodexOpeningsSave;
  private readonly step: <T>(name: string, run: () => T) => T;
  private readonly onUnsaved?: () => void;
  private readonly thread: () => unknown;
  private sent: SentCopy | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private disposed = false;
  private closing: Promise<void> | null = null;

  // Seeded workspace rows require a first shared save even if the walk adds nothing.
  constructor(
    file: string,
    rows: OpeningRows,
    seeded: boolean,
    onSeedPersisted?: () => void,
    options: CodexOpeningsWriterOptions = {},
  ) {
    this.file = file;
    this.rows = rows;
    this.savedRevision = seeded ? -1 : rows.revision;
    this.seedDurable = !seeded;
    this.onSeedPersisted = onSeedPersisted;
    this.save = options.save ?? localCodexOpeningsSave();
    this.step = options.hostStep ?? ((_name, run) => run());
    this.onUnsaved = options.onUnsaved;
    this.thread = options.thread ?? (() => undefined);
  }

  get seedPersisted(): boolean {
    return this.seedDurable;
  }

  setWalk(walked: readonly string[]): void {
    this.walk = walked;
  }

  // Starts a save when the rows changed since the last save. A request during a save waits for it.
  write(): void {
    if (this.disposed) return;
    if (this.running) {
      this.again = true;
      return;
    }
    const revision = this.rows.revision;
    if (!this.walk || revision === this.savedRevision) {
      return;
    }
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
    }
    this.running = this.run(revision, this.walk)
      .then(() => undefined)
      .finally(() => {
        this.running = null;
        if (!this.again) return;
        this.again = false;
        this.write();
      });
  }

  // True when a save runs, or when the rows changed since the last save after the first walk.
  get saving(): boolean {
    return this.running !== null || (this.walk !== null && this.rows.revision !== this.savedRevision);
  }

  // Resolves when no save runs and none waits to start. A retry timer does not count.
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  // Stops retries and the saves that later checkpoints ask for, and saves the newest rows once more when they changed since
  // the last save. The promise ends after the running save and that final save. A final save whose saving thread holds no
  // copy sends the whole copy one time.
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.dispose();
    this.closing = (async () => {
      await this.settled();
      for (let attempt = 0; attempt < 2; attempt++) {
        const revision = this.rows.revision;
        if (!this.walk || revision === this.savedRevision) return;
        const final = this.run(revision, this.walk);
        this.running = final.then(() => undefined);
        let status: CodexOpeningsSaveStatus | null;
        try {
          status = await final;
        } finally {
          this.running = null;
        }
        if (status !== 'resync') return;
      }
    })();
    return this.closing;
  }

  private async run(revision: number, walk: readonly string[]): Promise<CodexOpeningsSaveStatus | null> {
    const { request, copy } = this.step('codexOpenings:changes', () => this.changes(walk));
    let status: CodexOpeningsSaveStatus | null;
    let thread: unknown;
    try {
      const answer = this.save(request);
      // The save posts its request before its first wait, so the identity names the thread that holds the copy.
      thread = this.thread();
      status = await answer;
    } catch {
      status = null;
    }
    this.step('codexOpenings:reply', () => {
      // A save that ended without an answer leaves the saving thread's copy unknown, so the next save sends it whole.
      this.sent = status === null || status === 'resync' ? null : { ...copy, thread };
      if (status === 'saved') {
        this.savedRevision = revision;
        if (!this.seedDurable) {
          this.seedDurable = true;
          if (!this.disposed) this.onSeedPersisted?.();
        }
      }
      // A closed writer starts no save from a reply. Its final save follows a `resync` itself.
      if (this.disposed || status === 'saved') return;
      if (status === 'resync') {
        this.again = true;
      } else if (status === 'busy') {
        this.retry ??= setTimeout(() => {
          this.retry = null;
          this.write();
        }, CODEX_OPENINGS_RETRY_MS);
      } else {
        // An optional cache must not affect the panel. A failed save waits for the next checkpoint.
        this.onUnsaved?.();
      }
    });
    return status;
  }

  // The request that brings the saving thread's copy to the current rows and walk. The comparison reads object identity.
  // A copy that another thread answered with is gone, so the request then carries the whole copy.
  private changes(walk: readonly string[]): { request: CodexOpeningsSaveRequest; copy: Omit<SentCopy, 'thread'> } {
    const rows = new Map(this.rows.snapshot());
    const sent = this.sent && this.sent.thread === this.thread() ? this.sent : null;
    if (!sent) {
      const walkSet = new Set(walk);
      const copy = { mirror: randomUUID(), sequence: 1, rows, walk, walkSet };
      return {
        request: {
          file: this.file,
          mirror: copy.mirror,
          base: 0,
          sequence: 1,
          rows: [...rows],
          removed: [],
          walked: [...walkSet],
          unwalked: [],
        },
        copy,
      };
    }
    const changed: [string, CodexSessionMeta][] = [];
    for (const [rollout, meta] of rows) if (sent.rows.get(rollout) !== meta) changed.push([rollout, meta]);
    const removed: string[] = [];
    for (const rollout of sent.rows.keys()) if (!rows.has(rollout)) removed.push(rollout);
    let walkSet = sent.walkSet;
    const walked: string[] = [];
    const unwalked: string[] = [];
    if (walk !== sent.walk) {
      walkSet = new Set(walk);
      for (const rollout of walkSet) if (!sent.walkSet.has(rollout)) walked.push(rollout);
      for (const rollout of sent.walkSet) if (!walkSet.has(rollout)) unwalked.push(rollout);
    }
    const copy = { mirror: sent.mirror, sequence: sent.sequence + 1, rows, walk, walkSet };
    return {
      request: {
        file: this.file,
        mirror: sent.mirror,
        base: sent.sequence,
        sequence: copy.sequence,
        rows: changed,
        removed,
        walked,
        unwalked,
      },
      copy,
    };
  }

  // Stops retries and later saves. A save that still runs ends in the saving thread, and `settled` waits for it.
  dispose(): void {
    this.disposed = true;
    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
    }
  }
}
