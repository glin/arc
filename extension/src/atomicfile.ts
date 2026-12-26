import fs from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delayFor } from 'node:timers/promises';
import { types } from 'node:util';

// A save replaces its target through a uniquely named temporary file.
// Cleanup removes this process's leftover temporaries immediately, except the temporaries that a running asynchronous
// write of this process holds. Other writers' temporaries require a stopped process and this grace period.
export const TEMPORARY_GRACE_MILLISECONDS = 60_000;
const TEMPORARY_NAME = /^(.+)\.(\d+)\.(\d+)\.tmp$/;

export function temporaryIsStale(
  name: string,
  targetName: string,
  ownPid: number,
  now: number,
  running: (pid: number) => boolean,
): boolean {
  const parts = TEMPORARY_NAME.exec(name);
  if (!parts || parts[1] !== targetName) {
    return false;
  }
  if (Number(parts[2]) === ownPid) {
    return true;
  }
  return temporaryWriterGone(Number(parts[2]), Number(parts[3]), now, running);
}

// A temporary of another writer is stale once the grace period passed and its process stopped.
export function temporaryWriterGone(
  pid: number,
  writtenAt: number,
  now: number,
  running: (pid: number) => boolean,
): boolean {
  if (now - writtenAt < TEMPORARY_GRACE_MILLISECONDS) {
    return false;
  }
  return !running(pid);
}

export function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM indicates an existing process that this process cannot signal.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Times the leftover scan of each save on the thread that registered it. The panel host registers its step recorder, so a
// scan on the host thread is the step `atomicTemporaryList`. A worker thread registers none.
let temporaryListStep: (<T>(name: string, run: () => T) => T) | null = null;

// Registers the step recorder of leftover scans and returns the call that removes it. A later registration replaces it.
export function timeTemporaryLists(step: <T>(name: string, run: () => T) => T): () => void {
  temporaryListStep = step;
  return () => {
    if (temporaryListStep === step) temporaryListStep = null;
  };
}

// The temporaries that an asynchronous write of this process holds, by resolved path. A leftover scan skips each of them,
// so a synchronous write of the same target never removes the temporary of a running save.
const liveTemporaries = new Set<string>();

let lastTemporaryStamp = 0;

// The time stamp of a new temporary name. It never repeats in this process, so two writes of one target in the same
// millisecond get two temporaries.
function temporaryStamp(): number {
  lastTemporaryStamp = Math.max(Date.now(), lastTemporaryStamp + 1);
  return lastTemporaryStamp;
}

// Whether a leftover scan of `directory` removes the entry `name` of the target `targetName`.
function leftoverTemporary(directory: string, name: string, targetName: string, now: number): boolean {
  return (
    !liveTemporaries.has(path.resolve(directory, name)) &&
    temporaryIsStale(name, targetName, process.pid, now, processIsRunning)
  );
}

function removeStaleTemporaries(target: string): void {
  const directory = path.dirname(target);
  const targetName = path.basename(target);
  const now = Date.now();
  let names: string[];
  try {
    const step = temporaryListStep;
    names = step ? step('atomicTemporaryList', () => fs.readdirSync(directory)) : fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!leftoverTemporary(directory, name, targetName, now)) {
      continue;
    }
    try {
      fs.unlinkSync(path.join(directory, name));
    } catch {
      // Leave a temporary that cannot be removed.
    }
  }
}

const REPLACEMENT_WINDOW_MS = 2_000;
const FIRST_REPLACEMENT_DELAY_MS = 10;
const MAX_REPLACEMENT_DELAY_MS = 100;

function replacementDenied(error: unknown): boolean {
  return ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException)?.code ?? '');
}

export interface ReplacementPolicy {
  windowMs?: number;
  now?: () => number;
  pause?: (milliseconds: number) => void;
}

// The error of a replacement whose check returned false. The target stays as it was.
export class ReplacementRefused extends Error {
  constructor() {
    super('The replacement check refused the write.');
  }
}

// The rename of a temporary over its target. A write with a `check` calls it immediately before each rename attempt, and a
// check that returns false refuses the write with `ReplacementRefused`.
export type Replacement = (temporary: string, target: string, check?: () => boolean) => void;

const checkedRename: Replacement = (temporary, target, check) => {
  if (check && !check()) throw new ReplacementRefused();
  fs.renameSync(temporary, target);
};

// Retry only replacement and reuse the same temporary file between attempts.
// Callers that hold a write lock retain it during retries.
export function retryingReplace({
  windowMs = REPLACEMENT_WINDOW_MS,
  now = () => performance.now(),
  pause = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds),
}: ReplacementPolicy = {}): Replacement {
  return (temporary, target, check) => {
    const deadline = now() + windowMs;
    let delay = FIRST_REPLACEMENT_DELAY_MS;
    while (true) {
      try {
        checkedRename(temporary, target, check);
        return;
      } catch (error) {
        if (!replacementDenied(error)) throw error;
        const remaining = deadline - now();
        if (remaining <= 0) throw error;
        pause(Math.min(delay, remaining));
        delay = Math.min(MAX_REPLACEMENT_DELAY_MS, delay * 2);
      }
    }
  };
}

export interface AsyncReplacementPolicy {
  platform?: NodeJS.Platform;
  now?: () => number;
  pause?: (milliseconds: number, waitForRetry: () => Promise<void>) => Promise<void>;
}

// Give each serialized operation one wait window for Windows rename denials.
export function retryingReplaceAsync({
  platform = process.platform,
  now = () => performance.now(),
  pause = (_milliseconds, waitForRetry) => waitForRetry(),
}: AsyncReplacementPolicy = {}) {
  return () => {
    let deadline: number | undefined;
    return async (temporary: string, target: string, check: () => void): Promise<void> => {
      let delay = FIRST_REPLACEMENT_DELAY_MS;
      let denied: Error | undefined;
      for (;;) {
        check();
        if (denied !== undefined && now() >= deadline!) throw denied;
        try {
          fs.renameSync(temporary, target);
          return;
        } catch (error) {
          if (platform !== 'win32' || !types.isNativeError(error) || !replacementDenied(error)) throw error;
          const time = now();
          deadline ??= time + REPLACEMENT_WINDOW_MS;
          const remaining = deadline - time;
          if (remaining <= 0) throw error;
          const wait = Math.min(delay, remaining);
          await pause(wait, () => delayFor(wait));
          if (now() >= deadline) throw error;
          denied = error;
          delay = Math.min(MAX_REPLACEMENT_DELAY_MS, delay * 2);
        }
      }
    };
  };
}

// Reads a whole text file through one descriptor. After a read that succeeded, `observe` takes the size that the open
// file had before the read, once, after the close. A size reading that fails calls no `observe`, and an `observe` that
// throws leaves the text as it is. A close that fails leaves the text or the error of the read as it is. It throws as
// `fs.readFileSync` throws, so a missing file gives `ENOENT`.
export function readTextWithSize(file: string, observe?: (bytes: number) => void): string {
  const descriptor = fs.openSync(file, 'r');
  let bytes: number | null = null;
  let text: string;
  try {
    try {
      bytes = fs.fstatSync(descriptor).size;
    } catch {
      // The read goes on without a size.
    }
    text = fs.readFileSync(descriptor, 'utf8');
  } finally {
    try {
      fs.closeSync(descriptor);
    } catch {
      // A close error changes nothing that the read gives.
    }
  }
  if (bytes !== null && observe) {
    try {
      observe(bytes);
    } catch {
      // The size is a measurement and changes nothing that the read gives.
    }
  }
  return text;
}

// Writes synchronously through the rename so writes in this process cannot interleave.
// Other editor windows use separate temporaries. Cleanup retains their temporaries while their processes run.
// `replace` lets a caller supply the rename operation.
// A caller with a shared, populated directory can disable leftover scans. The current temporary still closes with each write.
// `writerToken` replaces the process ID in the temporary name, so a caller with several writers in one process can tell
// its own temporaries from another writer's. Leftover scans do not recognize such a name.
// `flush` syncs the temporary before the rename and the directory after it, for a file whose readers delete its sources.
// `check` passes to `replace`, which calls it before each rename attempt.
export function writeFileAtomically(
  target: string,
  text: string,
  replace: Replacement = checkedRename,
  mode?: number,
  cleanup = true,
  writerToken?: string,
  flush = false,
  check?: () => boolean,
): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Remove leftovers before writing. A previous temporary from this process can have the same name as the new one.
  if (cleanup) removeStaleTemporaries(target);
  const temporary =
    writerToken === undefined
      ? `${target}.${process.pid}.${temporaryStamp()}.tmp`
      : `${target}.${writerToken}.${Date.now()}.tmp`;
  try {
    if (flush) {
      const descriptor = fs.openSync(temporary, 'w', mode);
      try {
        writeAll(descriptor, text);
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
    } else {
      fs.writeFileSync(temporary, text, { encoding: 'utf8', mode });
    }
    replace(temporary, target, check);
    if (flush) syncDirectory(path.dirname(target));
  } finally {
    // The rename takes the temporary when it succeeds. This removes what a failure left.
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The temporary is absent or cannot be removed.
    }
  }
}

// A streamed write holds at most this many UTF-16 code units before it writes them, so one write
// holds at most 192 KiB of UTF-8.
export const STREAMED_WRITE_UNITS = 64 * 1024;

// Collects text pieces in order into batches of at most `STREAMED_WRITE_UNITS` code units and passes each batch to `emit`.
// A longer piece passes in slices of at most that size.
class StreamedBatches {
  private batch: string[] = [];
  private units = 0;
  private readonly emit: (text: string) => void;

  constructor(emit: (text: string) => void) {
    this.emit = emit;
  }

  add(text: string): void {
    if (this.units + text.length > STREAMED_WRITE_UNITS) this.flush();
    if (text.length <= STREAMED_WRITE_UNITS) {
      this.batch.push(text);
      this.units += text.length;
      return;
    }
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + STREAMED_WRITE_UNITS);
      // A slice never ends between the two halves of a surrogate pair.
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
      this.emit(text.slice(start, end));
      start = end;
    }
  }

  flush(): void {
    if (this.units === 0) return;
    this.emit(this.batch.length === 1 ? this.batch[0] : this.batch.join(''));
    this.batch = [];
    this.units = 0;
  }
}

// Writes the text that `produce` passes to `write`, in order, with the replacement rules of
// `writeFileAtomically`. The whole text never exists as one string: pieces collect into batches of
// at most `STREAMED_WRITE_UNITS` code units, and a longer piece is written in slices of at most
// that size. Returns the number of bytes written. A `meter` adds the bytes of each completed file write, so it keeps them
// when the write fails later.
export function writeFileStreamAtomically(
  target: string,
  produce: (write: (text: string) => void) => void,
  replace: (temporary: string, target: string) => void = fs.renameSync,
  mode?: number,
  cleanup = true,
  meter?: StreamedWriteMeter,
): number {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (cleanup) removeStaleTemporaries(target);
  const temporary = `${target}.${process.pid}.${temporaryStamp()}.tmp`;
  let bytes = 0;
  try {
    const descriptor = fs.openSync(temporary, 'w', mode);
    try {
      const batches = new StreamedBatches((text) =>
        writeAll(descriptor, text, (written) => {
          bytes += written;
          if (meter) meter.bytes += written;
        }),
      );
      produce((text) => batches.add(text));
      batches.flush();
    } finally {
      fs.closeSync(descriptor);
    }
    replace(temporary, target);
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The temporary is absent or cannot be removed.
    }
  }
  return bytes;
}

// The longest run of pieces that one slice of an asynchronous streamed write pulls before it writes or yields.
export const STREAMED_WRITE_SLICE_MS = 4;

// The error of an asynchronous streamed write that its signal stopped before the rename. The target stays as it was.
export class WriteAborted extends Error {
  constructor() {
    super('The write was cancelled before its replacement.');
  }
}

// The open temporary of an asynchronous streamed write. One call of `write` can write fewer bytes than it was given.
export interface StreamedFileHandle {
  write(buffer: Buffer, offset: number, length: number): Promise<{ bytesWritten: number }>;
  close(): Promise<void>;
}

// The file calls of an asynchronous streamed write.
export interface StreamedWriteFiles {
  mkdir(directory: string): Promise<unknown>;
  readdir(directory: string): Promise<string[]>;
  unlink(file: string): Promise<void>;
  open(file: string, mode?: number): Promise<StreamedFileHandle>;
  rename(from: string, to: string): Promise<void>;
}

const streamedWriteFiles: StreamedWriteFiles = {
  mkdir: (directory) => fs.promises.mkdir(directory, { recursive: true }),
  readdir: (directory) => fs.promises.readdir(directory),
  unlink: (file) => fs.promises.unlink(file),
  open: (file, mode) => fs.promises.open(file, 'w', mode),
  rename: (from, to) => fs.promises.rename(from, to),
};

// What an asynchronous streamed write measured. The write adds to it while it runs, so a write that fails or stops still
// reports the bytes that its completed writes wrote. `hostMs` adds the duration of each slice, and `sliceMaxMs` holds the
// longest one.
export interface StreamedWriteMeter {
  bytes: number;
  hostMs: number;
  sliceMaxMs: number;
  slices: number;
}

export function streamedWriteMeter(): StreamedWriteMeter {
  return { bytes: 0, hostMs: 0, sliceMaxMs: 0, slices: 0 };
}

// Runs one slice of host work through `step` and adds its duration on `now` to `meter`.
export function meteredSlice<T>(
  meter: StreamedWriteMeter,
  run: () => T,
  step: <R>(run: () => R) => R = (work) => work(),
  now: () => number = () => performance.now(),
): T {
  const started = now();
  try {
    return step(run);
  } finally {
    const elapsed = now() - started;
    meter.hostMs += elapsed;
    meter.slices++;
    if (elapsed > meter.sliceMaxMs) meter.sliceMaxMs = elapsed;
  }
}

export interface StreamedWriteOptions {
  // Stops the write at its next check, up to the replacement check. A stopped write rejects with `WriteAborted`.
  signal?: AbortSignal;
  // Runs before the write creates its folder and again right before the rename. A false answer rejects with
  // `ReplacementRefused`.
  check?: () => boolean;
  // Runs right after the last check passes, in the same synchronous run as the rename call.
  submitted?: () => void;
  // Runs when the rename resolves or rejects, before the write removes the temporary of a failed rename.
  renameSettled?: (failed: boolean) => void;
  mode?: number;
  cleanup?: boolean;
  meter?: StreamedWriteMeter;
  sliceMs?: number;
  now?: () => number;
  // Runs each slice. The panel host times it as a host step.
  step?: <T>(run: () => T) => T;
  // Yields to the event loop between slices that wrote nothing.
  pause?: () => Promise<void>;
  files?: Partial<StreamedWriteFiles>;
}

// Writes the pieces of `pieces` in order with the replacement rules of `writeFileStreamAtomically`, without holding the
// thread for the whole text. A null piece writes nothing and only lets a slice end. Each slice pulls pieces until
// `sliceMs` passed or a batch is full, and encodes at most one batch. The batch is then written, or the write yields when
// no batch is full. A piece is never split to meet the time.
// The leftover scan, the folder, the file writes, the close and the rename are asynchronous file calls. Leftover scans of
// this process skip the temporary while the write holds it. Every failure before the rename closes the temporary,
// removes it and rejects. Once `submitted` runs, the rename cannot be cancelled. A failed rename removes the temporary
// and rejects, and the write does not try the rename again.
export async function writeFileStreamAtomicallyAsync(
  target: string,
  pieces: Iterator<string | null>,
  options: StreamedWriteOptions = {},
): Promise<void> {
  const files = { ...streamedWriteFiles, ...options.files };
  const now = options.now ?? (() => performance.now());
  const step = options.step ?? (<T>(run: () => T): T => run());
  const pause = options.pause ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  const meter = options.meter ?? streamedWriteMeter();
  const sliceMs = options.sliceMs ?? STREAMED_WRITE_SLICE_MS;
  const { signal, check } = options;
  const slice = <T>(run: () => T): T => meteredSlice(meter, run, step, now);
  const live = () => {
    if (signal?.aborted) throw new WriteAborted();
  };
  // A file call that fails after the signal stopped the write ends a stopped write, not a failed one.
  const stopped = (error: unknown): never => {
    live();
    throw error;
  };
  live();
  if (check && !slice(check)) throw new ReplacementRefused();
  const directory = path.dirname(target);
  await files.mkdir(directory).catch(stopped);
  live();
  if (options.cleanup !== false) await removeStaleTemporariesAsync(target, files, live);
  live();
  const temporary = `${target}.${process.pid}.${temporaryStamp()}.tmp`;
  const key = path.resolve(temporary);
  liveTemporaries.add(key);
  let handle: StreamedFileHandle | null = null;
  let renamed = false;
  let submitted = false;
  try {
    handle = await files.open(temporary, options.mode);
    live();
    const ready: string[] = [];
    const batches = new StreamedBatches((text) => ready.push(text));
    let done = false;
    for (;;) {
      const bytes = slice(() => {
        const started = now();
        while (!done && !ready.length) {
          const next = pieces.next();
          if (next.done) {
            batches.flush();
            done = true;
          } else if (next.value !== null) batches.add(next.value);
          if (now() - started >= sliceMs) break;
        }
        const text = ready.shift();
        return text === undefined ? null : Buffer.from(text, 'utf8');
      });
      if (bytes) {
        for (let at = 0; at < bytes.length;) {
          const { bytesWritten } = await handle.write(bytes, at, bytes.length - at);
          if (!(bytesWritten > 0)) throw new Error('The write of a temporary made no progress.');
          // The bytes of a completed file write count, also when the signal stopped the write during it.
          at += bytesWritten;
          meter.bytes += bytesWritten;
          live();
        }
      } else if (done) break;
      else {
        await pause();
        live();
      }
    }
    const closing = handle;
    handle = null;
    await closing.close();
    live();
    let renaming!: Promise<void>;
    slice(() => {
      if (check && !check()) throw new ReplacementRefused();
      submitted = true;
      options.submitted?.();
      renaming = files.rename(temporary, target);
    });
    let failed = true;
    try {
      await renaming;
      failed = false;
    } finally {
      options.renameSettled?.(failed);
    }
    renamed = true;
  } catch (error) {
    if (submitted) throw error;
    stopped(error);
  } finally {
    // A write that ends early closes its producer, so the producer ends its own work.
    try {
      pieces.return?.();
    } catch {
      // The producer is already running or closed.
    }
    const open = handle;
    if (open) await quietly(() => open.close());
    // The rename takes the temporary when it succeeds. This removes what a failure left.
    if (!renamed) await quietly(() => files.unlink(temporary));
    liveTemporaries.delete(key);
  }
}

async function removeStaleTemporariesAsync(target: string, files: StreamedWriteFiles, live: () => void): Promise<void> {
  const directory = path.dirname(target);
  const targetName = path.basename(target);
  let names: string[];
  try {
    names = await files.readdir(directory);
  } catch {
    live();
    return;
  }
  live();
  const now = Date.now();
  for (const name of names) {
    if (!leftoverTemporary(directory, name, targetName, now)) continue;
    try {
      await files.unlink(path.join(directory, name));
    } catch {
      // Leave a temporary that cannot be removed.
    }
    live();
  }
}

// Windows has no directory sync, so a directory that cannot be synced stays as the rename left it.
function syncDirectory(directory: string): void {
  try {
    const descriptor = fs.openSync(directory, 'r');
    try {
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    // The rename stays durable as far as this platform allows.
  }
}

// Writes the whole text. `wrote` receives the bytes of each file write as it completes, so a write that fails after a
// short write still counts the bytes before it.
function writeAll(descriptor: number, text: string, wrote?: (bytes: number) => void): void {
  const bytes = Buffer.from(text, 'utf8');
  for (let at = 0; at < bytes.length;) {
    const written = fs.writeSync(descriptor, bytes, at, bytes.length - at);
    at += written;
    wrote?.(written);
  }
}

// Runs a cleanup call and ignores its failure.
async function quietly(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch {
    // The file is absent or cannot be closed or removed.
  }
}
