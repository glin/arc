// Proof records of compressed Codex children. A dispatch launch keeps the length and the SHA-256 of the first bytes of
// its child's plain rollout. When Codex compressed that rollout later, the worker decodes the same number of bytes from
// the `.jsonl.zst` file and saves whether they match. A record says nothing about the rest of the file or about a link.
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Transform } from 'node:stream';
import { openingRecordOf } from './codex';
import { createZstdDecoder, DECODER_WINDOW_LOG, sameStat, zstdFrames } from './compressedrollouts';
import { revisionOf, supportedFileIdentity } from './filerevision';
import type { FileRevision } from './transcript';

// The folder name holds the version of the proof rules.
const COMPRESSED_PROOFS_FOLDER = 'dispatch-compressed-proofs-v1';
const JSON_BYTES = 64 * 1024;
const READ_BYTES = 64 * 1024;
// The longest prefix that a proof decodes, and the most compressed bytes that it reads for one launch.
const PREFIX_BYTES = 128 * 1024;
const INPUT_BYTES = 1024 * 1024;
const HELD_LAUNCHES = 20_000;
// A run handles launches for this long, and the next run starts after the pause.
const RUN_MS = 50;
const PAUSE_MS = 10;
// How long the phase waits before it looks again for an idle worker, and before it tries a failed launch again.
const IDLE_CHECK_MS = 500;
const RETRY_MS = 60_000;
const TRIES = 3;
const DAY_MS = 24 * 60 * 60_000;
const DUE_MS = 7 * DAY_MS;
const SECOND_PROOFS = 500;
const FAILED_WRITES = 5;
const REPORT_MS = 5_000;
const LINE_BREAK = 0x0a;

export type CompressedProofFiles = Pick<
  typeof fs.promises,
  'lstat' | 'open' | 'mkdir' | 'writeFile' | 'rename' | 'unlink'
>;

// One message of counters. `work` holds the change of each work counter since the last message, and `gauges` holds the
// present values of this worker.
export interface CompressedProofCounts {
  work: Record<string, number>;
  gauges: Record<string, number>;
}

export interface CompressedProofOptions {
  home: () => string;
  // True while the compressed backfill has nothing to do and no discovery request, window read or page read waits or runs.
  idle: () => boolean;
  post: (counts: CompressedProofCounts) => void;
  files?: CompressedProofFiles;
  // A monotonic clock for the schedule, and the wall clock for the age of a record.
  now?: () => number;
  wallNow?: () => number;
  schedule?: (milliseconds: number, run: () => void) => () => void;
  decoder?: () => Transform | null;
}

// The values that a launch saved about its child. A record is current only for equal values.
interface ProofLaunch {
  file: string;
  bytes: number;
  sha256: string;
  acceptedSessionId: string;
}
const REFUTED_REASONS = ['digest', 'session', 'short'] as const;
type ProofVerdict = {
  decodedSessionId: string | null;
} & ({ result: 'proved' } | { result: 'refuted'; reason: (typeof REFUTED_REASONS)[number] });
type ProofRecord = ProofLaunch & ProofVerdict & FileRevision & { launchId: string; provedAt: number };
type SkipReason = 'fields' | 'compressed' | 'bytes' | 'plain' | 'file' | 'identity' | 'input' | 'opening';

// A failure that writes no record. The launch takes another try, except without a decoder.
class ProofFault extends Error {
  constructor(readonly kind: 'read' | 'revision' | 'decode' | 'truncated' | 'decoder' | 'write') {
    super(kind);
  }
}
const STOPPED = Symbol('stopped');

interface ProofRun {
  stopped: boolean;
}

const missing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException)?.code ?? '');

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function proofLaunchOf(startup: unknown, accepted: unknown): ProofLaunch | null {
  const { file, bytes, sha256 } = objectOf(startup) ?? {};
  const acceptedSessionId = objectOf(accepted)?.sessionId;
  return typeof file === 'string' &&
    path.isAbsolute(file) &&
    typeof bytes === 'number' &&
    Number.isSafeInteger(bytes) &&
    typeof sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(sha256) &&
    typeof acceptedSessionId === 'string' &&
    acceptedSessionId
    ? { file, bytes, sha256, acceptedSessionId }
    : null;
}

function currentRecord(
  value: unknown,
  launchId: string,
  launch: ProofLaunch,
  file: string,
  revision: FileRevision,
): ProofRecord | null {
  const record = objectOf(value) as Partial<ProofRecord> | null;
  if (
    !record ||
    (record.result !== 'proved' &&
      !(record.result === 'refuted' && REFUTED_REASONS.some((reason) => reason === record.reason))) ||
    typeof record.provedAt !== 'number' ||
    record.launchId !== launchId ||
    record.file !== file ||
    record.dev !== revision.dev ||
    record.ino !== revision.ino ||
    record.size !== revision.size ||
    record.mtimeMs !== revision.mtimeMs ||
    record.bytes !== launch.bytes ||
    record.sha256 !== launch.sha256 ||
    record.acceptedSessionId !== launch.acceptedSessionId
  )
    return null;
  return record as ProofRecord;
}

// Each launch adds its own share of a day, so the records of one start do not all become due together.
function recordDue(record: ProofRecord, wallNow: number): boolean {
  const share = createHash('sha256').update(record.launchId).digest().readUInt32BE(0) / 2 ** 32;
  const age = wallNow - record.provedAt;
  return age < 0 || age > DUE_MS + share * DAY_MS;
}

// The session ID of an opening, read by the rule of the launch writer: the bytes before the first line break, or every
// byte without one, as strict UTF-8.
function openingSessionOf(prefix: Buffer): string | null {
  const end = prefix.indexOf(LINE_BREAK);
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(end < 0 ? prefix : prefix.subarray(0, end));
    return openingRecordOf(text)?.sessionId ?? null;
  } catch {
    return null;
  }
}

// The first decoded bytes of a rollout. It keeps at most `bytes` bytes and the byte after them. It is full with the
// first `bytes` bytes when they hold a line break, and with the byte after them otherwise. The decoder is destroyed when
// it is full, or at the first output after `live` turned false.
class PrefixOutput {
  readonly held: Buffer;
  length = 0;
  ended = false;
  failed = false;
  closed = false;
  private wake: (() => void) | null = null;

  constructor(
    private readonly decoder: Transform,
    private readonly bytes: number,
    live: () => boolean,
  ) {
    this.held = Buffer.alloc(bytes + 1);
    decoder.on('data', (chunk: Buffer) => {
      if (this.full) return;
      if (live()) this.length += chunk.copy(this.held, this.length);
      if (this.full || !live()) decoder.destroy();
    });
    decoder.on('end', () => (this.ended = true));
    decoder.on('error', () => (this.failed = true));
    decoder.on('close', () => {
      this.closed = true;
      this.wake?.();
    });
  }

  get prefix(): Buffer {
    return this.held.subarray(0, Math.min(this.length, this.bytes));
  }

  get full(): boolean {
    return this.length > this.bytes || (this.length === this.bytes && this.prefix.includes(LINE_BREAK));
  }

  // Resolves when the decoder used the piece, or closed.
  write(piece: Buffer): Promise<void> {
    return this.untilClosed((done) => this.decoder.write(piece, done));
  }

  // Resolves after the last output.
  end(): Promise<void> {
    return this.untilClosed(() => this.decoder.end());
  }

  private untilClosed(start: (done: () => void) => void): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      this.wake = resolve;
      start(() => resolve());
    });
  }
}

// One worker holds one phase. It runs only after a complete discovery reply and only while the worker is idle, and no
// reply waits for it. It copies the launch IDs of the stops and reads the startup and accepted files of each launch. It
// keeps no reference to a scan and changes no receipt state, and a failure inside it stays inside it.
export class CompressedProofs {
  // Each launch that a reply named, with the time of its last answer. Null marks a launch that waits for one.
  private readonly held = new Map<string, number | null>();
  private readonly waiting = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly tries = new Map<string, { revision: string; count: number }>();
  private readonly current = new Map<string, ProofRecord['result']>();
  private readonly due = new Set<string>();
  private readonly work = new Map<string, number>();
  private secondProofs = 0;
  private failedWrites = 0;
  private unpostedMs = 0;
  private ended = false;
  private disposed = false;
  private running: ProofRun | null = null;
  private timer: { at: number; cancel: () => void } | null = null;
  private cancelReport: (() => void) | null = null;
  private lastReport = -Infinity;
  private reported = '';
  private jsonBytes: Buffer | null = null;
  private readonly files: CompressedProofFiles;
  private readonly now: () => number;
  private readonly wallNow: () => number;
  private readonly schedule: (milliseconds: number, run: () => void) => () => void;
  private readonly decoder: () => Transform | null;

  constructor(private readonly options: CompressedProofOptions) {
    this.files = options.files ?? fs.promises;
    this.now = options.now ?? performance.now.bind(performance);
    this.wallNow = options.wallNow ?? (() => Date.now());
    this.schedule =
      options.schedule ??
      ((milliseconds, run) => {
        const timer = setTimeout(run, milliseconds);
        timer.unref();
        return () => clearTimeout(timer);
      });
    this.decoder = options.decoder ?? (() => createZstdDecoder(DECODER_WINDOW_LOG));
  }

  // Takes the launches of a posted complete reply that stopped at the file comparison. The phase copies the IDs, because
  // the next scan changes the same map. A launch answered a day ago waits again, so its record is read again.
  noteReply(stops: ReadonlyMap<string, string>): void {
    if (this.ended) return;
    try {
      const now = this.now();
      for (const [launchId, stop] of stops) {
        if (this.held.size >= HELD_LAUNCHES) break;
        if (stop !== 'file' || this.held.has(launchId)) continue;
        this.held.set(launchId, null);
        this.waiting.add(launchId);
      }
      for (const [launchId, answeredAt] of this.held) {
        if (answeredAt === null || now - answeredAt < DAY_MS) continue;
        this.held.set(launchId, null);
        this.waiting.add(launchId);
      }
      this.arm(PAUSE_MS);
      this.report();
    } catch {
      this.fail();
    }
  }

  // Stops the run in work. The worker calls it before it queues a discovery request, a window read or a page read.
  abort(): void {
    if (this.running) this.running.stopped = true;
  }

  // Ends the phase for this worker and waits for nothing.
  dispose(): void {
    this.disposed = true;
    this.end();
    this.cancelReport?.();
    this.cancelReport = null;
  }

  private end(): void {
    this.ended = true;
    this.abort();
    this.waiting.clear();
    this.failed.clear();
    this.timer?.cancel();
    this.timer = null;
  }

  // An unexpected error ends the phase, so it cannot repeat.
  private fail(): void {
    this.count('Errors:internal');
    this.end();
    try {
      this.report();
    } catch {
      // The post itself can be what failed.
    }
  }

  private count(name: string, by = 1): void {
    this.work.set(name, (this.work.get(name) ?? 0) + by);
  }

  // Sets the next wake, unless an earlier one is set. No timer runs while no launch waits.
  private arm(delay: number): void {
    if (this.ended || this.running || (!this.waiting.size && !this.failed.size)) return;
    const wait = this.waiting.size ? delay : RETRY_MS;
    const at = this.now() + wait;
    if (this.timer && this.timer.at <= at) return;
    this.timer?.cancel();
    const cancel = this.schedule(wait, () => {
      this.timer = null;
      this.start();
    });
    this.timer = { at, cancel };
  }

  private start(): void {
    if (!this.waiting.size) {
      for (const launchId of this.failed) this.waiting.add(launchId);
      this.failed.clear();
    }
    void this.run().catch(() => this.fail());
  }

  // A run that stopped once stays stopped, also when the worker is idle again.
  private live(run: ProofRun): boolean {
    run.stopped ||= this.ended || !this.options.idle();
    return !run.stopped;
  }

  // Waits for one step, and ends the run when a request or other work arrived during it.
  private async step<T>(run: ProofRun, work: Promise<T>): Promise<T> {
    const settled = await work.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    // oxlint-disable-next-line typescript/only-throw-error -- STOPPED is a sentinel that callers match by identity.
    if (!this.live(run)) throw STOPPED;
    if ('error' in settled) throw settled.error;
    return settled.value;
  }

  private async run(): Promise<void> {
    const run: ProofRun = { stopped: false };
    this.running = run;
    const started = this.now();
    let pause = IDLE_CHECK_MS;
    try {
      for (const launchId of this.waiting) {
        if (!this.live(run)) break;
        if (this.now() - started >= RUN_MS) {
          pause = PAUSE_MS;
          break;
        }
        const answered = await this.attempt(run, launchId);
        // A stopped launch keeps its place at the front.
        if (answered === 'stopped') break;
        this.waiting.delete(launchId);
        if (answered === 'failed') this.failed.add(launchId);
        else this.held.set(launchId, this.now());
      }
    } catch {
      this.fail();
    } finally {
      this.unpostedMs += this.now() - started;
      this.running = null;
      this.arm(pause);
      this.report();
    }
  }

  // One launch. A stop counts no try. A failure counts one, and the launch waits for the next one until the revision of
  // its file had them all.
  private async attempt(run: ProofRun, launchId: string): Promise<'answered' | 'failed' | 'stopped'> {
    const seen = { revision: '', second: false };
    try {
      await this.prove(run, launchId, seen);
      return 'answered';
    } catch (error) {
      if (error === STOPPED) {
        if (seen.second) this.secondProofs--;
        this.count('Aborts');
        return 'stopped';
      }
      const kind = error instanceof ProofFault ? error.kind : 'internal';
      this.count(`Errors:${kind}`);
      if (kind === 'write' && ++this.failedWrites >= FAILED_WRITES) this.end();
      const held = this.tries.get(launchId);
      const revision = seen.revision || held?.revision || '';
      const count = held?.revision === revision ? held.count + 1 : 1;
      this.tries.set(launchId, { revision, count });
      return this.ended || kind === 'decoder' || count >= TRIES ? 'answered' : 'failed';
    }
  }

  private async prove(run: ProofRun, launchId: string, seen: { revision: string; second: boolean }): Promise<void> {
    const directory = path.join(this.options.home(), 'dispatch', launchId);
    const launch = proofLaunchOf(
      await this.json(run, path.join(directory, 'startup.json')),
      await this.json(run, path.join(directory, 'accepted.json')),
    );
    if (!launch) return this.skip(launchId, 'fields');
    if (launch.file.endsWith('.zst')) return this.skip(launchId, 'compressed');
    if (launch.bytes < 1 || launch.bytes > PREFIX_BYTES) return this.skip(launchId, 'bytes');
    if (await this.stat(run, launch.file)) return this.skip(launchId, 'plain');
    const file = `${launch.file}.zst`;
    const stat = await this.stat(run, file);
    if (!stat?.isFile()) return this.skip(launchId, 'file');
    const revision = revisionOf(stat);
    if (!supportedFileIdentity(revision)) return this.skip(launchId, 'identity');
    seen.revision = [revision.dev, revision.ino, revision.size, revision.mtimeMs].join(':');

    const present = await this.record(run, launchId, launch, file, revision);
    if (present) {
      this.current.set(launchId, present.result);
      if (!recordDue(present, this.wallNow())) {
        this.due.delete(launchId);
        return;
      }
      if (!this.due.has(launchId)) this.count('Due');
      this.due.add(launchId);
    } else this.current.delete(launchId);
    const tries = this.tries.get(launchId);
    if (tries?.revision === seen.revision && tries.count >= TRIES) return;
    if (present) {
      if (this.secondProofs >= SECOND_PROOFS) return;
      this.secondProofs++;
      seen.second = true;
    }

    const verdict = await this.decode(run, launch, file, revision);
    // A due record of this revision stays current.
    if ('skipped' in verdict) return this.count(`Skipped:${verdict.skipped}`);
    await this.write(run, launchId, launch, file, revision, verdict);
  }

  // A launch without a child file that a proof can read has no current record.
  private skip(launchId: string, reason: SkipReason): void {
    this.current.delete(launchId);
    this.count(`Skipped:${reason}`);
  }

  private async stat(run: ProofRun, file: string): Promise<fs.BigIntStats | null> {
    try {
      return await this.step(run, this.files.lstat(file, { bigint: true }));
    } catch (error) {
      if (error === STOPPED) throw error;
      if (missing(error)) return null;
      throw new ProofFault('read');
    }
  }

  // Runs `read` over an opened file and closes it on every path. The close of a stopped run holds nothing back.
  private async opened<T>(
    run: ProofRun,
    file: string,
    read: (handle: fs.promises.FileHandle) => Promise<T>,
  ): Promise<T> {
    const handle = await this.files.open(file, 'r');
    try {
      // oxlint-disable-next-line typescript/only-throw-error -- STOPPED is a sentinel that callers match by identity.
      if (!this.live(run)) throw STOPPED;
      return await read(handle);
    } finally {
      const closed = handle.close().catch(() => undefined);
      if (this.live(run)) await closed;
    }
  }

  // The value of a small JSON file, or null when the file is absent, too large or malformed. Every read shares one buffer.
  // A run ends only after its open read settled, also when it stopped, so no read writes into the buffer of a later run.
  private async json(run: ProofRun, file: string): Promise<unknown> {
    let text: string | null;
    try {
      text = await this.step(
        run,
        this.opened(run, file, async (handle) => {
          const bytes = (this.jsonBytes ??= Buffer.allocUnsafe(JSON_BYTES + 1));
          let length = 0;
          for (;;) {
            const { bytesRead } = await this.step(run, handle.read(bytes, length, bytes.length - length, length));
            length += bytesRead;
            if (length > JSON_BYTES) return null;
            if (!bytesRead) return bytes.toString('utf8', 0, length);
          }
        }),
      );
    } catch (error) {
      if (error === STOPPED) throw error;
      if (missing(error)) return null;
      throw new ProofFault('read');
    }
    try {
      return text === null ? null : JSON.parse(text);
    } catch {
      return null;
    }
  }

  private recordFile(launchId: string): string {
    return path.join(this.options.home(), 'cache', COMPRESSED_PROOFS_FOLDER, `${launchId}.json`);
  }

  // The current record of a launch. A record that cannot be read counts as absent.
  private async record(
    run: ProofRun,
    launchId: string,
    launch: ProofLaunch,
    file: string,
    revision: FileRevision,
  ): Promise<ProofRecord | null> {
    const value = await this.json(run, this.recordFile(launchId)).catch((error: unknown) => {
      if (error === STOPPED) throw error;
      return null;
    });
    return currentRecord(value, launchId, launch, file, revision);
  }

  // Decodes the prefix through a decoder of its own, which the worker does not announce to the host.
  private async decode(
    run: ProofRun,
    launch: ProofLaunch,
    file: string,
    revision: FileRevision,
  ): Promise<ProofVerdict | { skipped: SkipReason }> {
    const decoder = this.decoder();
    if (!decoder) throw new ProofFault('decoder');
    try {
      return await this.step(
        run,
        this.opened(run, file, async (handle) => {
          const stable = async () => {
            const stat = await this.step(run, handle.stat({ bigint: true }));
            return stat.isFile() && sameStat(revisionOf(stat), revision);
          };
          if (!(await stable())) throw new ProofFault('revision');
          const verdict = await this.verdict(run, launch, handle, revision, decoder);
          const stat = (await stable()) ? await this.stat(run, file) : null;
          if (!stat?.isFile() || !sameStat(revisionOf(stat), revision)) throw new ProofFault('revision');
          return verdict;
        }),
      );
    } catch (error) {
      // oxlint-disable-next-line typescript/only-throw-error -- Throws the STOPPED sentinel unchanged, or a ProofFault.
      throw error === STOPPED || error instanceof ProofFault ? error : new ProofFault('read');
    } finally {
      decoder.destroy();
    }
  }

  private async verdict(
    run: ProofRun,
    { bytes, sha256, acceptedSessionId }: ProofLaunch,
    handle: fs.promises.FileHandle,
    { size }: FileRevision,
    decoder: Transform,
  ): Promise<ProofVerdict | { skipped: SkipReason }> {
    const output = new PrefixOutput(decoder, bytes, () => this.live(run));
    const frames = zstdFrames();
    const chunk = Buffer.allocUnsafe(READ_BYTES);
    let at = 0;
    try {
      while (!output.full && at < size && at < INPUT_BYTES) {
        const length = Math.min(READ_BYTES, size - at, INPUT_BYTES - at);
        const { bytesRead } = await this.step(run, handle.read(chunk, 0, length, at));
        if (!bytesRead) throw new ProofFault('revision');
        at += bytesRead;
        this.count('InputBytes', bytesRead);
        // The decoder ends its output when a frame ends before the last byte of a write, so each write stops at a frame
        // boundary.
        const cuts: number[] = [];
        frames.push(chunk.subarray(0, bytesRead), (offset) => cuts.push(offset));
        if (cuts.at(-1) !== bytesRead) cuts.push(bytesRead);
        let from = 0;
        for (const cut of cuts) {
          await this.step(run, output.write(chunk.subarray(from, cut)));
          from = cut;
          if (output.full) break;
          if (output.closed) throw new ProofFault('decode');
        }
      }
      // The end of the decoder hands out every byte that it still holds.
      if (!output.full) {
        await this.step(run, output.end());
        if (!output.full && (output.failed || !output.ended)) throw new ProofFault('decode');
      }
    } finally {
      this.count('DecodedBytes', output.length);
    }
    if (!output.full) {
      if (at < size) return { skipped: 'input' };
      if (!frames.complete()) throw new ProofFault('truncated');
    }
    const { prefix } = output;
    const decodedSessionId = openingSessionOf(prefix);
    if (output.length < bytes) return { result: 'refuted', reason: 'short', decodedSessionId };
    if (createHash('sha256').update(prefix).digest('hex') !== sha256)
      return { result: 'refuted', reason: 'digest', decodedSessionId };
    // Without a line break in the prefix, the opening ends there only before a line break or at the end of the file.
    if (!prefix.includes(LINE_BREAK) && output.length > bytes && output.held[bytes] !== LINE_BREAK)
      return { skipped: 'opening' };
    return decodedSessionId === acceptedSessionId
      ? { result: 'proved', decodedSessionId }
      : { result: 'refuted', reason: 'session', decodedSessionId };
  }

  // Writes a temporary file and renames it over the record. Before the rename it reads the record again, so the newer
  // record of another window stays. The revision of the rollout comes last, so a file that changed until then gets no
  // record.
  private async write(
    run: ProofRun,
    launchId: string,
    launch: ProofLaunch,
    file: string,
    revision: FileRevision,
    verdict: ProofVerdict,
  ): Promise<void> {
    const target = this.recordFile(launchId);
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    const { bytes, sha256, acceptedSessionId } = launch;
    const { dev, ino, size, mtimeMs } = revision;
    const { decodedSessionId, ...answer } = verdict;
    const text = JSON.stringify({
      launchId,
      file,
      dev,
      ino,
      size,
      mtimeMs,
      bytes,
      sha256,
      acceptedSessionId,
      decodedSessionId,
      ...answer,
      provedAt: this.wallNow(),
    });
    let left = false;
    try {
      await this.step(run, this.files.mkdir(path.dirname(target), { recursive: true }));
      left = true;
      await this.step(run, this.files.writeFile(temporary, text, { flag: 'wx' }));
      const present = await this.record(run, launchId, launch, file, revision);
      const stat = await this.stat(run, file);
      if (!stat?.isFile() || !sameStat(revisionOf(stat), revision)) throw new ProofFault('revision');
      if (present && !recordDue(present, this.wallNow())) {
        this.current.set(launchId, present.result);
        this.due.delete(launchId);
        return;
      }
      await this.files.rename(temporary, target);
      left = false;
    } catch (error) {
      // oxlint-disable-next-line typescript/only-throw-error -- Throws the STOPPED sentinel unchanged, or a ProofFault.
      throw error === STOPPED || error instanceof ProofFault ? error : new ProofFault('write');
    } finally {
      if (left)
        await this.files.unlink(temporary).catch((error: unknown) => {
          if (!missing(error)) this.count('Errors:cleanup');
        });
    }
    this.failedWrites = 0;
    this.current.set(launchId, verdict.result);
    this.due.delete(launchId);
    this.count(verdict.result === 'proved' ? 'Written:proved' : `Written:refuted:${verdict.reason}`);
  }

  // Posts the counters when they changed, at most once in each interval.
  private report(): void {
    if (this.disposed || this.cancelReport || !this.held.size) return;
    if (!this.work.size && Math.round(this.unpostedMs) === 0 && JSON.stringify(this.gauges()) === this.reported) return;
    const wait = this.lastReport + REPORT_MS - this.now();
    if (wait > 0) {
      this.cancelReport = this.schedule(wait, () => {
        this.cancelReport = null;
        try {
          this.report();
        } catch {
          this.fail();
        }
      });
      return;
    }
    this.lastReport = this.now();
    const ms = Math.round(this.unpostedMs);
    if (ms) this.count('Ms', ms);
    this.unpostedMs -= ms;
    const work = Object.fromEntries([...this.work].map(([name, value]) => [`compressedProof${name}`, value]));
    this.work.clear();
    const gauges = this.gauges();
    this.reported = JSON.stringify(gauges);
    this.options.post({ work, gauges });
  }

  private gauges(): Record<string, number> {
    const results = [...this.current.values()];
    const proved = results.filter((result) => result === 'proved').length;
    return {
      compressedProofCandidates: this.held.size,
      'compressedProofCurrent:proved': proved,
      'compressedProofCurrent:refuted': results.length - proved,
      compressedProofPending: this.waiting.size + this.failed.size,
    };
  }
}
