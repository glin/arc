import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempDir } from './temproot.ts';
import * as path from 'node:path';
import { test, vi } from 'vitest';
import {
  ReplacementRefused,
  readTextWithSize,
  STREAMED_WRITE_UNITS,
  streamedWriteMeter,
  WriteAborted,
  temporaryIsStale,
  writeFileAtomically,
  writeFileStreamAtomically,
  writeFileStreamAtomicallyAsync,
  type StreamedFileHandle,
} from './atomicfile.ts';

const dir = () => tempDir('atomic-file-');

// Fails with `message` when `wait` has not settled within five seconds.
function within<T>(wait: Promise<T>, message: string): Promise<T> {
  const signal = AbortSignal.timeout(5_000);
  return Promise.race([
    wait,
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new assert.AssertionError({ message })), { once: true }),
    ),
  ]);
}

// Opens the real temporary and passes each write through `write`, which gets the real write.
function openThrough(
  write: (
    real: (buffer: Buffer, offset: number, length: number) => Promise<{ bytesWritten: number }>,
    buffer: Buffer,
    offset: number,
    length: number,
  ) => Promise<{ bytesWritten: number }>,
  opened: (file: string) => void = () => {},
) {
  return async (file: string, mode?: number): Promise<StreamedFileHandle> => {
    opened(file);
    const handle = await fs.promises.open(file, 'w', mode);
    return {
      write: (buffer, offset, length) => write((...args) => handle.write(...args), buffer, offset, length),
      close: () => handle.close(),
    };
  };
}

test('a temporary is stale only when its writer is gone', () => {
  const running = (pid: number) => pid === 4242;
  const name = 'abc.json';
  const old = 1_000_000;
  assert.equal(temporaryIsStale(`${name}.${process.pid}.1.tmp`, name, process.pid, old, running), true);
  assert.equal(
    temporaryIsStale(`${name}.4242.1.tmp`, name, process.pid, old, running),
    false,
    'another editor window is still writing that one',
  );
  assert.equal(temporaryIsStale(`${name}.4243.1.tmp`, name, process.pid, old, running), true);
  assert.equal(
    temporaryIsStale(`${name}.4243.999999.tmp`, name, process.pid, old, running),
    false,
    'a name younger than the grace period can belong to a writer that just started',
  );
  assert.equal(
    temporaryIsStale('other.json.4243.1.tmp', name, process.pid, old, running),
    false,
    'a temporary for another target belongs to another store',
  );
  assert.equal(temporaryIsStale(name, name, process.pid, old, running), false);
});

test('a write replaces the target and leaves nothing beside it', () => {
  const target = path.join(dir(), 'nested', 'store.json');
  writeFileAtomically(target, 'first');
  writeFileAtomically(target, 'second');
  assert.equal(fs.readFileSync(target, 'utf8'), 'second');
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['store.json']);
});

test('a whole read gives the text of the file and its size in bytes', () => {
  const file = path.join(dir(), 'store.json');
  const text = '{"name":"café ☕ 𝄞"}';
  fs.writeFileSync(file, text, 'utf8');
  const sizes: number[] = [];
  assert.equal(
    readTextWithSize(file, (bytes) => sizes.push(bytes)),
    text,
  );
  assert.deepEqual(sizes, [Buffer.byteLength(text)]);
  assert.notEqual(Buffer.byteLength(text), text.length, 'the text holds no character of more than one byte');
  assert.throws(() => readTextWithSize(path.join(dir(), 'absent.json'), (bytes) => sizes.push(bytes)), {
    code: 'ENOENT',
  });
  assert.deepEqual(sizes, [Buffer.byteLength(text)], 'a missing file passed a size');
});

test('a whole read gives the text when its size reading throws or its observer throws', () => {
  const file = path.join(dir(), 'store.json');
  const text = '{"name":"café"}';
  fs.writeFileSync(file, text, 'utf8');
  // The text of the read, or the error that it threw.
  const read = (observe: (bytes: number) => void) => {
    try {
      return readTextWithSize(file, observe);
    } catch (error) {
      return error;
    }
  };
  const sizes: number[] = [];
  const stat = vi.spyOn(fs, 'fstatSync').mockImplementation(() => {
    throw Object.assign(new Error('size reading failed'), { code: 'EIO' });
  });
  try {
    assert.equal(
      read((bytes) => sizes.push(bytes)),
      text,
      'a failed size reading lost the text',
    );
    assert.equal(stat.mock.calls.length, 1, 'the read made no size reading');
  } finally {
    stat.mockRestore();
  }
  assert.deepEqual(sizes, [], 'a failed size reading called the observer');
  let observed = 0;
  assert.equal(
    read(() => {
      observed++;
      throw new Error('observer failed');
    }),
    text,
    'an observer that throws lost the text',
  );
  assert.equal(observed, 1);
});

// The text of a whole read of `file`, or the error that it threw, while each close closes the descriptor and then throws.
function readWithFailingClose(file: string, observe: (bytes: number) => void): { result: unknown; closes: number } {
  const realClose = fs.closeSync;
  const close = vi.spyOn(fs, 'closeSync').mockImplementation((descriptor) => {
    realClose(descriptor);
    throw Object.assign(new Error('close failed'), { code: 'EIO' });
  });
  try {
    try {
      return { result: readTextWithSize(file, observe), closes: close.mock.calls.length };
    } catch (error) {
      return { result: error, closes: close.mock.calls.length };
    }
  } finally {
    close.mockRestore();
  }
}

test('a whole read keeps its text and passes its size once when the close throws', () => {
  const file = path.join(dir(), 'store.json');
  const text = '{"name":"café"}';
  fs.writeFileSync(file, text, 'utf8');
  const sizes: number[] = [];
  const { result, closes } = readWithFailingClose(file, (bytes) => sizes.push(bytes));
  assert.equal(result, text, 'a close that threw lost the text');
  assert.deepEqual(sizes, [Buffer.byteLength(text)], 'the observer did not run once with the size');
  assert.equal(closes, 1, 'the read did not close its descriptor once');
});

test('a whole read throws the error of its read and passes no size when the read and the close throw', () => {
  const file = path.join(dir(), 'store.json');
  fs.writeFileSync(file, '{"name":"café"}', 'utf8');
  const readError = Object.assign(new Error('read failed'), { code: 'EISDIR' });
  const readText = vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
    throw readError;
  });
  const sizes: number[] = [];
  let outcome: { result: unknown; closes: number };
  try {
    outcome = readWithFailingClose(file, (bytes) => sizes.push(bytes));
  } finally {
    readText.mockRestore();
  }
  assert.equal(outcome.result, readError, 'a close that threw replaced the error of the read');
  assert.deepEqual(sizes, [], 'a read that threw called the observer');
  assert.equal(outcome.closes, 1, 'a read that threw did not close its descriptor once');
});

test('a write clears the temporaries an earlier write in this process left behind', () => {
  const folder = dir();
  const target = path.join(folder, 'store.json');
  for (const at of [1, 2, 3]) {
    fs.writeFileSync(`${target}.${process.pid}.${at}.tmp`, '');
  }
  const young = `store.json.4242.${Date.now()}.tmp`;
  fs.writeFileSync(path.join(folder, young), '');
  writeFileAtomically(target, 'text');
  assert.deepEqual(
    fs.readdirSync(folder).filter((entry) => entry.endsWith('.tmp')),
    [young],
    'a temporary younger than the grace period is left for the writer that may still hold it',
  );
});

test('a flushed write syncs the temporary before the rename', () => {
  const target = path.join(dir(), 'flushed.json');
  const order: string[] = [];
  const synced = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
    order.push('sync');
  });
  try {
    writeFileAtomically(
      target,
      'text',
      (from, to) => {
        order.push('rename');
        fs.renameSync(from, to);
      },
      undefined,
      true,
      undefined,
      true,
    );
  } finally {
    synced.mockRestore();
  }
  assert.equal(fs.readFileSync(target, 'utf8'), 'text');
  assert.deepEqual(order.slice(0, 2), ['sync', 'rename'], 'the rename preceded the sync');
});

test('a write that cannot finish keeps the old target and leaves no temporary', () => {
  const folder = dir();
  const target = path.join(folder, 'store.json');
  writeFileAtomically(target, 'first');
  let temporary = '';
  assert.throws(
    () =>
      writeFileAtomically(target, 'second', (from) => {
        temporary = from;
        throw new Error('replacement failed');
      }),
    /replacement failed/,
  );
  assert.equal(fs.readFileSync(target, 'utf8'), 'first');
  assert.equal(fs.existsSync(temporary), false);
  assert.deepEqual(fs.readdirSync(folder), ['store.json']);
});

// Runs a streamed write that must fail, checks the target, the folder, and the temporary's descriptor,
// and returns the failure.
function failedStreamedWrite(write: (target: string) => void): string {
  const folder = dir();
  const target = path.join(folder, 'store.json');
  writeFileAtomically(target, 'first');
  const opened = vi.spyOn(fs, 'openSync');
  const closed = vi.spyOn(fs, 'closeSync');
  let failure = '';
  try {
    try {
      write(target);
    } catch (error) {
      failure = String(error);
    }
    assert.notEqual(failure, '', 'the streamed write did not fail');
    const descriptor = opened.mock.results[0]?.value;
    assert.equal(typeof descriptor, 'number', 'the write opened no temporary');
    assert.ok(
      closed.mock.calls.some(([closing]) => closing === descriptor),
      'the failed write left the temporary open',
    );
  } finally {
    opened.mockRestore();
    closed.mockRestore();
  }
  assert.equal(fs.readFileSync(target, 'utf8'), 'first');
  assert.deepEqual(fs.readdirSync(folder), ['store.json']);
  return failure;
}

test('a streamed write that fails after writing part of the text keeps the old target', () => {
  const real = fs.writeSync;
  let writes = 0;
  const spy = vi.spyOn(fs, 'writeSync').mockImplementation((...args: Parameters<typeof fs.writeSync>) => {
    if (++writes > 1) throw new Error('disk full');
    return (real as (...values: unknown[]) => number)(...args);
  });
  try {
    const failure = failedStreamedWrite((target) =>
      writeFileStreamAtomically(target, (write) => {
        write('a'.repeat(STREAMED_WRITE_UNITS));
        write('b'.repeat(STREAMED_WRITE_UNITS));
      }),
    );
    assert.match(failure, /disk full/);
    assert.equal(writes, 2, 'the first batch never reached the temporary');
  } finally {
    spy.mockRestore();
  }
});

test('a streamed write whose producer throws keeps the old target', () => {
  const failure = failedStreamedWrite((target) =>
    writeFileStreamAtomically(target, (write) => {
      write('a'.repeat(STREAMED_WRITE_UNITS + 1));
      throw new Error('producer failed');
    }),
  );
  assert.match(failure, /producer failed/);
});

test('a streamed write whose replacement fails keeps the old target', () => {
  const failure = failedStreamedWrite((target) =>
    writeFileStreamAtomically(
      target,
      (write) => write('second'),
      () => {
        throw new Error('replacement failed');
      },
    ),
  );
  assert.match(failure, /replacement failed/);
});

test('an asynchronous streamed write writes every byte when each file write takes at most five bytes', async () => {
  const folder = dir();
  const target = path.join(folder, 'store.json');
  const text = `é😀"\\${'a'.repeat(200)}`;
  let writes = 0;
  await within(
    writeFileStreamAtomicallyAsync(target, [text.slice(0, 7), text.slice(7)][Symbol.iterator](), {
      files: {
        open: openThrough((real, buffer, offset, length) => {
          if (++writes > 100_000) throw new Error('the write loop ran past its cap');
          return real(buffer, offset, Math.min(length, 5));
        }),
      },
    }),
    'the write of five bytes at a time never ended',
  );
  assert.equal(fs.readFileSync(target, 'utf8'), text, 'a short file write lost the rest of its batch');
  assert.ok(writes >= Buffer.byteLength(text) / 5, `${writes} file writes wrote ${Buffer.byteLength(text)} bytes`);
  assert.deepEqual(fs.readdirSync(folder), ['store.json']);
});

test('a synchronous write of a target keeps the temporary of a running asynchronous write of it', async () => {
  const folder = dir();
  const target = path.join(folder, 'store.json');
  let temporary = '';
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const writing = new Promise<void>((resolve) => (reached = resolve));
  const running = writeFileStreamAtomicallyAsync(target, ['first'][Symbol.iterator](), {
    files: {
      open: openThrough(
        async (real, buffer, offset, length) => {
          reached();
          await held;
          return real(buffer, offset, length);
        },
        (file) => (temporary = file),
      ),
    },
  });
  try {
    await within(writing, 'the asynchronous write never reached its file write');
    writeFileAtomically(target, 'second');
    assert.equal(fs.existsSync(temporary), true, 'the leftover scan removed the temporary of a running write');
  } finally {
    release();
  }
  await within(running, 'the asynchronous write never ended');
  assert.equal(fs.readFileSync(target, 'utf8'), 'first');
  assert.deepEqual(fs.readdirSync(folder), ['store.json'], 'a temporary remained after both writes');
});

test('an asynchronous streamed write ends each slice once four milliseconds of pieces passed', async () => {
  const target = path.join(dir(), 'store.json');
  let clock = 0;
  let pulled = 0;
  // The clock moves one millisecond for each piece.
  function* pieces(): Generator<string | null> {
    for (let at = 0; at < 40; at++) {
      clock += 1;
      pulled++;
      yield at % 2 ? null : `${at},`;
    }
  }
  const slices: { ms: number; pieces: number; wrote: boolean; ticks: number }[] = [];
  const meter = streamedWriteMeter();
  // Each slice queues one independent macrotask, which counts a tick when it runs.
  let ticks = 0;
  let queued = false;
  await within(
    writeFileStreamAtomicallyAsync(target, pieces(), {
      now: () => clock,
      meter,
      step: (run) => {
        if (!queued) {
          queued = true;
          setImmediate(() => {
            queued = false;
            ticks++;
          });
        }
        const [started, before, tick] = [clock, pulled, ticks];
        let wrote = false;
        try {
          const result = run();
          wrote = Buffer.isBuffer(result);
          return result;
        } finally {
          slices.push({ ms: clock - started, pieces: pulled - before, wrote, ticks: tick });
        }
      },
    }),
    'the sliced write never ended',
  );
  const quiet = slices.filter((slice) => slice.pieces > 0);
  let pairs = 0;
  for (let at = 1; at < quiet.length; at++)
    if (!quiet[at - 1].wrote && !quiet[at].wrote) {
      pairs++;
      assert.ok(quiet[at].ticks > quiet[at - 1].ticks, 'no macrotask ran between two slices that wrote nothing');
    }
  assert.ok(pairs > 0, 'no two slices in a row wrote nothing');
  const long = slices.filter((slice) => slice.ms > 4 && slice.pieces > 1);
  assert.deepEqual(long, [], 'a slice ran past four milliseconds over more than one piece');
  assert.ok(slices.filter((slice) => slice.pieces).length >= 10, `${slices.length} slices pulled 40 pieces`);
  assert.equal(meter.sliceMaxMs, 4);
  assert.equal(meter.hostMs, 40);
  assert.equal(fs.readFileSync(target, 'utf8'), Array.from({ length: 20 }, (_, at) => `${at * 2},`).join(''));
});

test.each(['the last check refuses', 'the rename fails', 'the signal stops it at its close'] as const)(
  'an asynchronous streamed write that ends because %s closes its handle once and removes and releases its temporary',
  async (moment) => {
    const folder = dir();
    const target = path.join(folder, 'store.json');
    const controller = new AbortController();
    let temporary = '';
    let closes = 0;
    let checks = 0;
    const writing = writeFileStreamAtomicallyAsync(target, ['text'][Symbol.iterator](), {
      signal: controller.signal,
      // The first check passes, and the check before the rename refuses in the first case.
      check: () => ++checks === 1 || moment !== 'the last check refuses',
      files: {
        open: async (file: string, mode?: number) => {
          temporary = file;
          const handle = await fs.promises.open(file, 'w', mode);
          return {
            write: (buffer: Buffer, offset: number, length: number) => handle.write(buffer, offset, length),
            close: async () => {
              closes++;
              await handle.close();
              if (moment === 'the signal stops it at its close') controller.abort();
            },
          };
        },
        rename: async (from: string, to: string) => {
          if (moment === 'the rename fails') throw Object.assign(new Error('EPERM: rename'), { code: 'EPERM' });
          await fs.promises.rename(from, to);
        },
      },
    });
    const expected = {
      'the last check refuses': ReplacementRefused,
      'the rename fails': /EPERM/,
      'the signal stops it at its close': WriteAborted,
    }[moment];
    await assert.rejects(within(writing, 'the write never ended'), expected);
    assert.equal(closes, 1, 'the write did not close its handle once');
    assert.equal(fs.existsSync(temporary), false, 'the write left its temporary');
    assert.equal(fs.existsSync(target), false, 'the write replaced its target');
    // A leftover scan removes a file at the path of the temporary only when no running write holds that path.
    fs.writeFileSync(temporary, 'left');
    writeFileAtomically(target, 'next');
    assert.equal(fs.existsSync(temporary), false, 'the ended write still holds its temporary');
  },
);

test.each(['the file write completes', 'the file write fails'] as const)(
  'an asynchronous streamed write that its signal stops while %s counts the completed bytes and ends as stopped',
  async (moment) => {
    const folder = dir();
    const meter = streamedWriteMeter();
    const controller = new AbortController();
    const writing = writeFileStreamAtomicallyAsync(path.join(folder, 'store.json'), ['abcde'][Symbol.iterator](), {
      signal: controller.signal,
      meter,
      files: {
        open: openThrough(async (real, buffer, offset, length) => {
          controller.abort();
          if (moment === 'the file write fails') throw Object.assign(new Error('EIO: write'), { code: 'EIO' });
          return real(buffer, offset, length);
        }),
      },
    });
    await assert.rejects(within(writing, 'the write never ended'), WriteAborted);
    assert.equal(meter.bytes, moment === 'the file write completes' ? 5 : 0, 'the meter lost the completed bytes');
    assert.deepEqual(fs.readdirSync(folder), [], 'the stopped write left a file');
  },
);

test('a synchronous streamed write whose replacement fails keeps the bytes it wrote in its meter', () => {
  const meter = streamedWriteMeter();
  assert.throws(() =>
    writeFileStreamAtomically(
      path.join(dir(), 'store.json'),
      (write) => write('abcde'),
      () => {
        throw new Error('replacement failed');
      },
      undefined,
      true,
      meter,
    ),
  );
  assert.equal(meter.bytes, 5, 'the meter lost the bytes of a write whose replacement failed');
});

test('a synchronous streamed write that fails after a short file write keeps the bytes of that write in its meter', () => {
  const meter = streamedWriteMeter();
  const real = fs.writeSync;
  let writes = 0;
  // The first file write takes three bytes of its batch, and the next one finds the disk full.
  const spy = vi.spyOn(fs, 'writeSync').mockImplementation(((
    descriptor: number,
    buffer: Buffer,
    offset: number,
    length: number,
  ) => {
    if (++writes > 1) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    return real(descriptor, buffer, offset, Math.min(length, 3));
  }) as typeof fs.writeSync);
  try {
    assert.throws(
      () =>
        writeFileStreamAtomically(
          path.join(dir(), 'store.json'),
          (write) => write('abcde'),
          undefined,
          undefined,
          true,
          meter,
        ),
      /ENOSPC/,
    );
    assert.equal(writes, 2, 'the write did not try the rest of its batch');
    assert.equal(meter.bytes, 3, 'the meter lost the bytes of a short file write');
  } finally {
    spy.mockRestore();
  }
});
