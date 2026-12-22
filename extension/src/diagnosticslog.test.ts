// extension/src/diagnosticslog.test.ts
import { test, vi, type MockInstance } from 'vitest';

vi.mock('node:fs', { spy: true });
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { tempDir } from './temproot.ts';
import { PAGE_HEAP_SAMPLES } from './pagehealth.ts';
import {
  createDiagnosticsLog,
  readStartupArtifact,
  diagnosticsInstanceIdentity,
  diagnosticsLogFileName,
  pruneDiagnosticsLogs,
  silentDiagnosticsLog,
  StartupThresholdWatch,
  StartupHistory,
  STARTUP_THRESHOLDS_MS,
  HostHealth,
  HOST_HEALTH_EVENT_BYTES,
  HOST_HEALTH_KEPT_RUNS,
  HOST_HEALTH_IN_FLIGHT,
  HOST_HEALTH_SLOW_MS,
  HOST_HEALTH_CLOSE_MS,
} from './diagnosticslog.ts';

// Fails with `message` when `wait` has not settled within four seconds of real time.
function within<T>(wait: Promise<T>, message: string): Promise<T> {
  const signal = AbortSignal.timeout(4_000);
  return Promise.race([
    wait,
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new assert.AssertionError({ message })), { once: true }),
    ),
  ]);
}

// Runs the cleanup of a case and then restores real timers, also when the cleanup fails. A cleanup error fails a case
// whose body passed, and it never replaces the error of a body that failed.
async function endCase(bodyFailed: boolean, cleanup: () => unknown): Promise<void> {
  try {
    await cleanup();
  } catch (error) {
    if (!bodyFailed) throw error;
  } finally {
    vi.useRealTimers();
  }
}

// Disposes each recorder and waits for its clean publication, so a later case counts only its own file operations.
async function closeHealth(...recorders: (HostHealth | undefined)[]): Promise<void> {
  for (const recorder of recorders) recorder?.dispose();
  for (const recorder of recorders)
    await within(recorder?.written() ?? Promise.resolve(), 'the clean publication never ended');
}

test('health evidence precedes an abrupt stop and a replacement preserves unknown termination', async () => {
  const directory = tempDir('host-health-restart');
  vi.useFakeTimers();
  let caseFailed = false;
  let first: HostHealth | undefined;
  let second: HostHealth | undefined;
  try {
    const options = { directory, workspace: 'private-path', build: { sourceCommit: null, dirty: true, builtAt: 1 } };
    first = new HostHealth(options);
    const work = first.begin('retention');
    first.sample();
    await within(first.written(), 'the publication of the sample never ended');
    const prior = fs.readFileSync(first.file, 'utf8');
    assert.equal(JSON.parse(prior).termination, 'unknown');
    assert.equal(JSON.parse(prior).active[0].request, work);
    second = new HostHealth(options);
    assert.notEqual(first.provider, second.provider);
    second.dispose();
    await within(second.written(), 'the clean publication never ended');
    assert.equal(JSON.parse(fs.readFileSync(second.file, 'utf8')).termination, 'clean');
    assert.equal(fs.readFileSync(first.file, 'utf8'), prior);
    assert.ok(readLines(first.file.replace('.json', '.jsonl')).some((line) => line.phase === 'retention'));
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => closeHealth(first, second));
  }
});

test('health caps samples, work, event rate, segment bytes and retained activations', async () => {
  const directory = tempDir('host-health-bounds');
  vi.useFakeTimers();
  let clock = 0;
  const options = {
    directory,
    workspace: 'test',
    build: { sourceCommit: null, dirty: null, builtAt: 1 },
    now: () => clock,
  };
  let caseFailed = false;
  let health: HostHealth | undefined;
  let run: HostHealth | undefined;
  try {
    health = new HostHealth(options);
    for (let i = 0; i < HOST_HEALTH_IN_FLIGHT; i++) assert.ok(health.begin('send'));
    assert.equal(health.begin('send'), 0);
    for (let i = 0; i < 100; i++) health.event('parseRejected');
    assert.ok(readLines(health.file.replace('.json', '.jsonl')).length <= 8);
    for (let i = 0; i < 1200; i++) {
      clock += 1000;
      health.event('attached', 1);
    }
    for (let i = 0; i < 20; i++) {
      clock += 10_000;
      health.sample();
    }
    await within(health.written(), 'the publication of the samples never ended');
    const record = JSON.parse(fs.readFileSync(health.file, 'utf8'));
    assert.equal(record.samples.length, 12);
    assert.equal(record.samples.at(-1).lagMs, 5000);
    assert.equal(record.active.length, HOST_HEALTH_IN_FLIGHT);
    assert.ok(record.suppressed > 0);
    assert.equal(record.dropped, 1);
    const segments = fs.readdirSync(directory).filter((name) => name.endsWith('.jsonl'));
    assert.equal(segments.length, 2);
    for (const segment of segments)
      assert.ok(fs.statSync(path.join(directory, segment)).size <= HOST_HEALTH_EVENT_BYTES);
    health.dispose();
    await within(health.written(), 'the clean publication never ended');
    // Each clean write ends before the next activation prunes, so no write recreates a pruned snapshot.
    for (let i = 0; i < HOST_HEALTH_KEPT_RUNS + 2; i++) {
      run = new HostHealth(options);
      run.dispose();
      await within(run.written(), 'the clean publication of a later activation never ended');
    }
    assert.equal(fs.readdirSync(directory).filter((name) => name.endsWith('.json')).length, HOST_HEALTH_KEPT_RUNS);
    assert.ok(fs.readdirSync(directory).length <= HOST_HEALTH_KEPT_RUNS * 3);
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => closeHealth(health, run));
  }
});

test('the snapshot holds the page heap within its size and leaves it out in order when it would pass 16 KB', async () => {
  vi.useFakeTimers();
  const samplesMiB = new Array<number>(PAGE_HEAP_SAMPLES).fill(999_999);
  const heap = { lastMiB: 999_999, highestMiB: 999_999, sampledAt: 1_790_000_000_000, samplesMiB };
  const lost = { at: 1_790_000_000_000, silentMs: 300_000, heap };
  const { samplesMiB: _samples, ...figures } = heap;
  let held: { heap?: typeof heap; lostPages?: (typeof lost)[] } = {};
  // Supplies the rest of a snapshot, so each case sets how much room the page heap has.
  let filler = 0;
  const health = new HostHealth({
    directory: tempDir('host-health-page-heap'),
    workspace: 'test',
    build: { sourceCommit: null, dirty: null, builtAt: 1 },
    now: () => 0,
    counts: () => ({
      attached: 1,
      ready: 1,
      retainedTabs: 1,
      panels: [{ id: 1, ready: true, sent: 2, ack: 2, heap: held.heap }],
      lostPages: held.lostPages,
    }),
    work: () => ({ filler: 'x'.repeat(filler) }) as never,
  });
  const written = async () => {
    health.sample();
    await within(health.written(), 'the publication never ended');
    const text = fs.readFileSync(health.file, 'utf8');
    return { bytes: Buffer.byteLength(text), record: JSON.parse(text) };
  };
  let caseFailed = false;
  try {
    for (let i = 0; i < 12; i++) health.sample();
    const bare = await written();
    assert.deepEqual(bare.record.lostPages, []);
    held = { heap, lostPages: [lost, lost] };
    const full = await written();
    assert.deepEqual(full.record.panels.observations[0].heap, heap);
    assert.deepEqual(full.record.lostPages, [lost, lost]);
    assert.ok(full.bytes - bare.bytes <= 1024, `the page heap adds ${full.bytes - bare.bytes} bytes`);
    // Leave room for part of the page heap, and then for less of it.
    const limit = 16 * 1024;
    const fill = async (room: number) => {
      filler = limit - 256 - bare.bytes + 200 - room;
      const { bytes, record } = await written();
      assert.ok(bytes <= limit);
      assert.equal(record.work.filler.length, filler, 'the snapshot was not written');
      return [record.panels.observations[0].heap, record.lostPages];
    };
    const small = { ...lost, heap: figures };
    assert.deepEqual(await fill(700), [figures, [small, small]]);
    assert.deepEqual(await fill(250), [figures, undefined]);
    assert.deepEqual(await fill(80), [undefined, undefined]);
    assert.equal(health.status().failed, false);
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => closeHealth(health));
  }
});

test('health recovers after transient writes and observation exceptions on later pulses', async () => {
  // The module mock spies on `fs.promises` in place, so each actual call comes from the callback form.
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  for (const stage of ['mkdir', 'writeFile', 'rename'] as const) {
    let clock = 0;
    let observationFails = false;
    let pulseFails = false;
    let caseFailed = false;
    let health: HostHealth | undefined;
    let failing: { mockRestore(): void } | undefined;
    try {
      vi.useFakeTimers();
      const directory = tempDir(`host-health-retry-${stage}`);
      health = new HostHealth({
        directory,
        workspace: 'test',
        build: { sourceCommit: null, dirty: null, builtAt: 1 },
        now: () => clock,
        counts: () => {
          if (observationFails) throw new Error('secret observation');
          return { attached: 1, ready: 1, retainedTabs: 1, panels: [] };
        },
        pulse: () => {
          if (pulseFails) throw new Error('secret pulse');
        },
      });
      // The first call of the stage on this activation's own path fails once.
      const target = { mkdir: directory, writeFile: `${health.file}.next`, rename: health.file }[stage];
      const original = promisify(actual[stage]) as (...args: unknown[]) => Promise<unknown>;
      let busy = true;
      failing = vi.spyOn(fs.promises, stage).mockImplementation(((...args: unknown[]) => {
        const file = stage === 'rename' ? args[1] : args[0];
        if (!busy || file !== target) return original(...args);
        busy = false;
        return Promise.reject(new Error('busy'));
      }) as never);
      clock = 5000;
      vi.advanceTimersByTime(5000);
      await within(health.written(), `the failing publication never ended at ${stage}`);
      assert.equal(busy, false, stage);
      assert.equal(health.status().failed, true, stage);
      observationFails = true;
      pulseFails = true;
      clock = 10000;
      assert.doesNotThrow(() => vi.advanceTimersByTime(5000));
      await within(health.written(), `the publication after the failure never ended at ${stage}`);
      assert.equal(health.status().failed, false, stage);
      let record = JSON.parse(fs.readFileSync(health.file, 'utf8'));
      assert.equal(record.elapsedMs, 10000, stage);
      assert.equal(record.panels.attached, null, stage);
      assert.equal(record.ioFailures, 1, stage);
      observationFails = false;
      pulseFails = false;
      clock = 15000;
      vi.advanceTimersByTime(5000);
      await within(health.written(), `the publication of the recovered counts never ended at ${stage}`);
      record = JSON.parse(fs.readFileSync(health.file, 'utf8'));
      assert.equal(record.panels.attached, 1, stage);
      assert.equal(record.observationFailures, 2, stage);
      assert.equal(fs.readFileSync(health.file, 'utf8').includes('secret'), false, stage);
      health.dispose();
      await within(health.written(), `the clean publication never ended at ${stage}`);
      assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).termination, 'clean', stage);
    } catch (error) {
      caseFailed = true;
      throw error;
    } finally {
      await endCase(caseFailed, () => {
        failing?.mockRestore();
        return closeHealth(health);
      });
    }
  }
});

// Holds the next `fs.promises.rename` to `file` until `release` runs it or `fail` rejects it. `called` resolves when the
// writer calls it.
async function holdRename(file: string) {
  const actual = promisify((await vi.importActual<typeof import('node:fs')>('node:fs')).rename);
  let release!: () => void;
  let fail!: () => void;
  let reached!: () => void;
  const called = new Promise<void>((resolve) => (reached = resolve));
  let held = false;
  const spy = vi.spyOn(fs.promises, 'rename').mockImplementation((from, to) => {
    if (held || to !== file) return actual(from, to);
    held = true;
    reached();
    return new Promise<void>((resolve, reject) => {
      release = () => void actual(from, to).then(resolve, reject);
      fail = () => reject(new Error('busy'));
    });
  });
  // Each call after the first, and a call before the writer reached the rename, does nothing.
  const once = (run: () => (() => void) | undefined) => () => {
    const settle = run();
    if (!settle) return;
    release = fail = () => {};
    settle();
  };
  return { spy, called, release: once(() => release), fail: once(() => fail) };
}

// Completes each `fs.promises` call of `stages` on `directory` or a path in it with the synchronous form before the call
// returns, so a bounded wait that follows spans no real file request. Calls on other paths run as usual.
async function immediateFileCalls(directory: string, stages: ('mkdir' | 'writeFile' | 'rename')[]) {
  const real = await vi.importActual<typeof import('node:fs')>('node:fs');
  const own = (file: unknown) =>
    typeof file === 'string' && (file === directory || file.startsWith(directory + path.sep));
  const spies: { mockRestore(): void }[] = [];
  // Each call after the first does nothing.
  const restore = () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  };
  try {
    for (const stage of stages) {
      const original = promisify(real[stage]) as (...args: unknown[]) => Promise<unknown>;
      const synchronous = { mkdir: real.mkdirSync, writeFile: real.writeFileSync, rename: real.renameSync }[stage] as (
        ...args: unknown[]
      ) => unknown;
      spies.push(
        vi.spyOn(fs.promises, stage).mockImplementation(((...args: unknown[]) => {
          if (!own(stage === 'rename' ? args[1] : args[0])) return original(...args);
          try {
            synchronous(...args);
            return Promise.resolve();
          } catch (error) {
            return Promise.reject(error);
          }
        }) as never),
      );
    }
  } catch (error) {
    restore();
    throw error;
  }
  return { restore };
}

test('a health tick calls no synchronous file function', async () => {
  let clock = 0;
  let caseFailed = false;
  let health: HostHealth | undefined;
  const spies: (readonly [string, MockInstance])[] = [];
  try {
    vi.useFakeTimers();
    const directory = tempDir('host-health-tick');
    const bundle = path.join(directory, 'extension.js');
    fs.writeFileSync(bundle, 'loaded');
    health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      bundle,
      now: () => clock,
    });
    for (const name of [
      'statSync',
      'mkdirSync',
      'writeFileSync',
      'renameSync',
      'existsSync',
      'unlinkSync',
      'appendFileSync',
      'rmSync',
    ] as const) {
      const spy = vi.spyOn(fs, name);
      spies.push([name, spy]);
      spy.mockClear();
    }
    clock = 5000;
    vi.advanceTimersByTime(5000);
    for (const [name, spy] of spies) assert.equal(spy.mock.calls.length, 0, name);
    await within(health.written(), 'the publication of the tick never ended');
    assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).elapsedMs, 5000);
    // The writer's steps after its first wait run outside the tick and must not call them either.
    for (const [name, spy] of spies) assert.equal(spy.mock.calls.length, 0, `${name} after the publication`);
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      for (const [, spy] of spies) spy.mockRestore();
      return closeHealth(health);
    });
  }
});

test('one health publication runs at a time and the writer stamps the text it takes', async () => {
  let clock = 0;
  let caseFailed = false;
  let health: HostHealth | undefined;
  let rename: Awaited<ReturnType<typeof holdRename>> | undefined;
  let mkdirs: MockInstance | undefined;
  let writes: MockInstance | undefined;
  try {
    vi.useFakeTimers();
    const directory = tempDir('host-health-one-writer');
    const recorder = (health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      now: () => clock,
    }));
    rename = await holdRename(recorder.file);
    // Only the operations on this activation's own folder and file count.
    const folders = (mkdirs = vi.spyOn(fs.promises, 'mkdir'));
    const files = (writes = vi.spyOn(fs.promises, 'writeFile'));
    const ownMkdirs = () => folders.mock.calls.filter(([folder]) => folder === directory).length;
    const ownWrites = () => files.mock.calls.filter(([file]) => file === `${recorder.file}.next`).length;
    folders.mockClear();
    files.mockClear();
    clock = 5000;
    vi.advanceTimersByTime(5000);
    await within(rename.called, 'the publication never renamed to the snapshot');
    clock = 10000;
    vi.advanceTimersByTime(5000);
    clock = 15000;
    vi.advanceTimersByTime(5000);
    assert.equal(ownMkdirs(), 1, 'a second publication started while the first ran');
    assert.equal(ownWrites(), 1);
    rename.release();
    await within(recorder.written(), 'the publication never ended after the rename');
    const record = JSON.parse(fs.readFileSync(recorder.file, 'utf8'));
    assert.equal(record.elapsedMs, 15000);
    assert.equal(record.publication.replaced, 1);
    assert.equal(ownWrites(), 2);
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      rename?.release();
      rename?.spy.mockRestore();
      mkdirs?.mockRestore();
      writes?.mockRestore();
      return closeHealth(health);
    });
  }
});

test('a stalled health publication leaves the last complete snapshot and the next one reports its length', async () => {
  let clock = 0;
  let caseFailed = false;
  let health: HostHealth | undefined;
  let rename: Awaited<ReturnType<typeof holdRename>> | undefined;
  let files: Awaited<ReturnType<typeof immediateFileCalls>> | undefined;
  try {
    vi.useFakeTimers();
    const directory = tempDir('host-health-stall');
    const recorder = (health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      now: () => clock,
    }));
    const read = () => JSON.parse(fs.readFileSync(recorder.file, 'utf8'));
    clock = 5000;
    vi.advanceTimersByTime(5000);
    await within(recorder.written(), 'the first periodic publication never ended');
    assert.equal(read().elapsedMs, 5000);
    const held = (rename = await holdRename(recorder.file));
    held.spy.mockClear();
    // The folder creation and the write end before the poll for the rename starts.
    files = await immediateFileCalls(directory, ['mkdir', 'writeFile']);
    clock = 10000;
    vi.advanceTimersByTime(5000);
    // A publication that skips the rename fails here, not at the test timeout.
    await vi.waitFor(() =>
      assert.ok(
        held.spy.mock.calls.some(([from]) => from === `${recorder.file}.next`),
        'the publication never renamed its temporary file',
      ),
    );
    assert.deepEqual(
      held.spy.mock.calls.filter(([from]) => from === `${recorder.file}.next`).map(([, to]) => to),
      [recorder.file],
    );
    clock = 17000;
    assert.equal(read().elapsedMs, 5000);
    held.release();
    await within(recorder.written(), 'the stalled publication never ended after its rename');
    assert.equal(read().elapsedMs, 10000);
    vi.advanceTimersByTime(5000);
    await within(recorder.written(), 'the publication after the stall never ended');
    assert.equal(read().elapsedMs, 17000);
    assert.equal(read().publication.maxMs, 7000);
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      rename?.release();
      rename?.spy.mockRestore();
      files?.restore();
      return closeHealth(health);
    });
  }
});

test('a health sample whose counts dispose the recorder leaves the clean snapshot', async () => {
  let disposeNow = false;
  let caseFailed = false;
  let health: HostHealth | undefined;
  try {
    vi.useFakeTimers();
    const directory = tempDir('host-health-dispose-in-sample');
    const recorder: HostHealth = (health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      counts: () => {
        if (disposeNow) {
          disposeNow = false;
          recorder.dispose();
        }
        return { attached: 1, ready: 1, retainedTabs: 1, panels: [] };
      },
    }));
    disposeNow = true;
    vi.advanceTimersByTime(5000);
    assert.equal(disposeNow, false);
    await within(recorder.written(), 'the clean publication never ended');
    assert.equal(JSON.parse(fs.readFileSync(recorder.file, 'utf8')).termination, 'clean');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => closeHealth(health));
  }
});

test('a disposal from the counts of the clean snapshot offers one clean snapshot and keeps the bound from the offer', async () => {
  let clock = 0;
  let disposals = 0;
  let caseFailed = false;
  let health: HostHealth | undefined;
  let rename: Awaited<ReturnType<typeof holdRename>> | undefined;
  let files: Awaited<ReturnType<typeof immediateFileCalls>> | undefined;
  try {
    vi.useFakeTimers();
    const directory = tempDir('host-health-dispose-in-clean');
    const recorder: HostHealth = (health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      now: () => clock,
      // The counts of the clean snapshot dispose the recorder a second time, and the rest of the clean snapshot then takes
      // half the bound.
      counts: () => {
        if (disposals === 1) {
          disposals++;
          recorder.dispose();
          clock += HOST_HEALTH_CLOSE_MS / 2;
          vi.advanceTimersByTime(HOST_HEALTH_CLOSE_MS / 2);
        }
        return { attached: 1, ready: 1, retainedTabs: 1, panels: [] };
      },
    }));
    const held = (rename = await holdRename(recorder.file));
    files = await immediateFileCalls(directory, ['mkdir', 'writeFile']);
    const writes = vi.mocked(fs.promises.writeFile);
    writes.mockClear();
    const timers = vi.getTimerCount();
    disposals = 1;
    recorder.dispose();
    assert.equal(disposals, 2, 'the counts of the clean snapshot never disposed the recorder');
    // The interval of the samples stops, and the bound from the offer is the only new timer.
    assert.equal(vi.getTimerCount(), timers, 'the second disposal armed a second bound');
    let settled = false;
    const closing = recorder.closed().then(() => (settled = true));
    await within(held.called, 'the clean publication never renamed to the snapshot');
    await vi.advanceTimersByTimeAsync(HOST_HEALTH_CLOSE_MS - 1);
    assert.equal(settled, false, 'the clean wait ended before its bound from the offer');
    held.release();
    await within(closing, 'the clean wait never ended after the rename');
    assert.equal(JSON.parse(fs.readFileSync(recorder.file, 'utf8')).termination, 'clean');
    assert.equal(
      writes.mock.calls.filter(([file]) => file === `${recorder.file}.next`).length,
      1,
      'the second disposal offered a second clean snapshot',
    );
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      rename?.release();
      rename?.spy.mockRestore();
      files?.restore();
      return closeHealth(health);
    });
  }
});

test('a disposal after a disposal whose clock threw in the clean event publishes the clean snapshot', async () => {
  const failure = new Error('clock failed');
  let clockFails = false;
  let caseFailed = false;
  let health: HostHealth | undefined;
  try {
    const recorder = (health = new HostHealth({
      directory: tempDir('host-health-dispose-clock-failure'),
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      // The first clock reading after `clockFails` turns true throws.
      now: () => {
        if (clockFails) {
          clockFails = false;
          throw failure;
        }
        return 0;
      },
    }));
    clockFails = true;
    // The first disposal throws the error of the clock.
    assert.throws(
      () => recorder.dispose(),
      (error) => error === failure,
    );
    assert.equal(clockFails, false, 'the clean event never read the clock');
    recorder.dispose();
    await within(recorder.written(), 'the clean publication never ended');
    assert.equal(
      JSON.parse(fs.readFileSync(recorder.file, 'utf8')).termination,
      'clean',
      'the disposal after the failed disposal published no clean snapshot',
    );
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => closeHealth(health));
  }
});

test('the clean health snapshot counts a publication that failed after disposal', async () => {
  let clock = 0;
  let caseFailed = false;
  let health: HostHealth | undefined;
  let rename: Awaited<ReturnType<typeof holdRename>> | undefined;
  let files: Awaited<ReturnType<typeof immediateFileCalls>> | undefined;
  try {
    vi.useFakeTimers();
    const directory = tempDir('host-health-clean-failure');
    const recorder = (health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      now: () => clock,
    }));
    const held = (rename = await holdRename(recorder.file));
    // The folder creation and the write end before the poll for the rename starts.
    files = await immediateFileCalls(directory, ['mkdir', 'writeFile']);
    clock = 5000;
    vi.advanceTimersByTime(5000);
    // A publication that skips the rename fails here, not at the test timeout.
    await vi.waitFor(() =>
      assert.ok(
        held.spy.mock.calls.some(([from]) => from === `${recorder.file}.next`),
        'the publication never renamed its temporary file',
      ),
    );
    assert.deepEqual(
      held.spy.mock.calls.filter(([from]) => from === `${recorder.file}.next`).map(([, to]) => to),
      [recorder.file],
    );
    // The clean text is built while the rename is held, before that rename fails.
    recorder.dispose();
    held.fail();
    await within(recorder.written(), 'the clean publication never ended after the failed rename');
    const record = JSON.parse(fs.readFileSync(recorder.file, 'utf8'));
    assert.equal(record.termination, 'clean');
    assert.equal(record.ioFailures, 1);
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      rename?.fail();
      rename?.spy.mockRestore();
      files?.restore();
      return closeHealth(health);
    });
  }
});

// The handles of a slow close. `slowClose` fills each one as soon as it exists, so the cleanup of the case reaches it.
interface SlowClose {
  health?: HostHealth;
  rename?: Awaited<ReturnType<typeof holdRename>>;
  files?: Awaited<ReturnType<typeof immediateFileCalls>>;
  settled: boolean;
}

// The editor asks for the clean wait, and synchronous work then outlasts the bound of the wait before the recorder is
// disposed. The disposal runs with twice the bound elapsed on the injected clock and on the fake timers. The bound of the
// wait, already due, runs right after the disposal, with no turn of the loop in between.
async function slowClose(name: string, close: SlowClose) {
  vi.useFakeTimers();
  const directory = tempDir(name);
  let clock = 0;
  const health = (close.health = new HostHealth({
    directory,
    workspace: 'test',
    build: { sourceCommit: null, dirty: null, builtAt: 1 },
    now: () => clock,
  }));
  const rename = (close.rename = await holdRename(health.file));
  close.files = await immediateFileCalls(directory, ['mkdir', 'writeFile']);
  // The case takes the bound of the wait from the timers and runs it once it is overdue.
  let due: (() => void) | undefined;
  const timeout = globalThis.setTimeout;
  const bound = vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce((run) => {
    due = run;
    return timeout(() => {}, 2 ** 31 - 1);
  });
  let closing: Promise<unknown>;
  try {
    closing = health.closed().then(() => (close.settled = true));
  } finally {
    bound.mockRestore();
  }
  assert.ok(due, 'the clean wait armed no bound');
  clock += 2 * HOST_HEALTH_CLOSE_MS;
  vi.advanceTimersByTime(2 * HOST_HEALTH_CLOSE_MS);
  health.dispose();
  due();
  return { health, rename, closing };
}

// Releases and restores each handle of a slow close, then waits for the clean publication.
function endSlowClose(close: SlowClose): Promise<void> {
  close.rename?.release();
  close.rename?.spy.mockRestore();
  close.files?.restore();
  return closeHealth(close.health);
}

test('the clean health wait counts its bound from the offer of the clean snapshot', async () => {
  const close: SlowClose = { settled: false };
  let caseFailed = false;
  try {
    const { health, rename, closing } = await slowClose('host-health-slow-close', close);
    await within(rename.called, 'the clean publication never renamed to the snapshot');
    await vi.advanceTimersByTimeAsync(HOST_HEALTH_CLOSE_MS - 1);
    assert.equal(close.settled, false, 'the clean wait ended before its bound from the offer while the rename ran');
    rename.release();
    await within(closing, 'the clean wait never ended after the rename');
    assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).termination, 'clean');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => endSlowClose(close));
  }
});

test('the bound from the offer of the clean snapshot ends the clean wait when the rename never ends', async () => {
  const close: SlowClose = { settled: false };
  let caseFailed = false;
  try {
    const { health, rename } = await slowClose('host-health-slow-close-stall', close);
    await within(rename.called, 'the clean publication never renamed to the snapshot');
    await vi.advanceTimersByTimeAsync(HOST_HEALTH_CLOSE_MS - 1);
    assert.equal(close.settled, false, 'the clean wait ended before its bound from the offer');
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(close.settled, true, 'the clean wait outlived its bound from the offer');
    assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).termination, 'unknown');
    // The rename that ends after the wait still publishes the clean snapshot.
    rename.release();
    await within(health.written(), 'the clean publication never ended after the late rename');
    assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).termination, 'clean');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => endSlowClose(close));
  }
});

test('a renewal of the clean bound gives the clean wait a full bound from the renewal', async () => {
  const close: SlowClose = { settled: false };
  let caseFailed = false;
  try {
    const { health, rename, closing } = await slowClose('host-health-renewed-close', close);
    await within(rename.called, 'the clean publication never renamed to the snapshot');
    await vi.advanceTimersByTimeAsync(HOST_HEALTH_CLOSE_MS - 1);
    health.renewCleanBound();
    // The rename stays held through the renewed bound, so only that bound can end the wait.
    await vi.advanceTimersByTimeAsync(HOST_HEALTH_CLOSE_MS - 1);
    assert.equal(close.settled, false, 'the clean wait ended before its bound from the renewal');
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(close.settled, true, 'the clean wait outlived its bound from the renewal');
    await within(closing, 'the clean wait never settled at its bound from the renewal');
    assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).termination, 'unknown');
    rename.release();
    await within(health.written(), 'the clean publication never ended after the late rename');
    assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).termination, 'clean');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => endSlowClose(close));
  }
});

test('a renewal of the clean bound arms no timer before the offer, after the clean publication or without a clean text', async () => {
  let caseFailed = false;
  let health: HostHealth | undefined;
  let unbuilt: HostHealth | undefined;
  let unreadable = false;
  try {
    vi.useFakeTimers();
    const recorder = (health = new HostHealth({
      directory: tempDir('host-health-renewal-states'),
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
    }));
    // The interval of the samples runs.
    assert.equal(vi.getTimerCount(), 1);
    recorder.renewCleanBound();
    assert.equal(vi.getTimerCount(), 1, 'a renewal before the offer armed a timer');
    recorder.dispose();
    await within(recorder.written(), 'the clean publication never ended');
    assert.equal(vi.getTimerCount(), 0, 'the end of the clean publication left a timer');
    recorder.renewCleanBound();
    assert.equal(vi.getTimerCount(), 0, 'a renewal after the clean publication armed a timer');
    // A count that JSON cannot hold leaves the recorder without a clean text.
    const empty = (unbuilt = new HostHealth({
      directory: tempDir('host-health-renewal-unbuilt'),
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      counts: () => ({
        attached: 1,
        ready: 1,
        retainedTabs: 1,
        panels: unreadable ? [{ id: 1, ready: 1n as never, sent: 0, ack: 0 }] : [],
      }),
    }));
    unreadable = true;
    empty.dispose();
    assert.equal(vi.getTimerCount(), 0, 'a disposal without a clean text armed a timer');
    empty.renewCleanBound();
    assert.equal(vi.getTimerCount(), 0, 'a renewal without a clean text armed a timer');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => closeHealth(health, unbuilt));
  }
});

test('the clean health wait ends at its own bound when the recorder is never disposed', async () => {
  let caseFailed = false;
  let health: HostHealth | undefined;
  try {
    vi.useFakeTimers();
    const recorder = (health = new HostHealth({
      directory: tempDir('host-health-close-without-dispose'),
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
    }));
    let settled = false;
    void recorder.closed().then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(HOST_HEALTH_CLOSE_MS - 1);
    assert.equal(settled, false, 'the clean wait ended before its bound');
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(settled, true, 'the clean wait outlived its bound without a disposal');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => closeHealth(health));
  }
});

test('the first health snapshot and each event line reach the disk before the call returns', async () => {
  const directory = tempDir('host-health-synchronous');
  const steps: string[] = [];
  let caseFailed = false;
  let append: MockInstance | undefined;
  let health: HostHealth | undefined;
  try {
    const appends = (append = vi.spyOn(fs, 'appendFileSync'));
    // Each step records how many appends ran inside it.
    const recorder = (health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      hostStep: (name, run) => {
        const before = appends.mock.calls.length;
        try {
          return run();
        } finally {
          steps.push(`${name}:${appends.mock.calls.length - before}`);
        }
      },
    }));
    assert.equal(JSON.parse(fs.readFileSync(recorder.file, 'utf8')).termination, 'unknown');
    steps.length = 0;
    const request = recorder.begin('send');
    assert.ok(
      readLines(recorder.file.replace('.json', '.jsonl')).some(
        (line) => line.event === 'begin' && line.request === request,
      ),
    );
    assert.deepEqual(steps, ['healthEvent:1']);
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    // The clean publication ends before the suite removes the case's folder, so it cannot create that folder again.
    await endCase(caseFailed, () => {
      append?.mockRestore();
      return closeHealth(health);
    });
  }
});

test('health survives shared retention entries disappearing before stat or deletion', async () => {
  for (const step of ['stat', 'remove']) {
    const directory = tempDir('host-health-prune-race');
    for (let i = 0; i < HOST_HEALTH_KEPT_RUNS + 1; i++) {
      const id = i.toString(16).padStart(8, '0') + '-0000-0000-0000-000000000000';
      fs.writeFileSync(path.join(directory, `health-${id}.json`), '{}');
    }
    const operation = step === 'stat' ? 'statSync' : 'rmSync';
    const original = (await vi.importActual<typeof import('node:fs')>('node:fs'))[operation];
    let disappeared = false;
    let caseFailed = false;
    let race: MockInstance | undefined;
    let health: HostHealth | undefined;
    try {
      race = vi.spyOn(fs, operation).mockImplementation((...args: any[]) => {
        if (!disappeared && String(args[0]).includes('health-')) {
          disappeared = true;
          fs.unlinkSync(String(args[0]));
          if (step === 'stat') throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        }
        return (original as any)(...args);
      });
      health = new HostHealth({ directory, workspace: 'test', build: { sourceCommit: null, dirty: null, builtAt: 1 } });
      assert.equal(disappeared, true);
      assert.equal(health.status().failed, false);
      assert.equal(JSON.parse(fs.readFileSync(health.file, 'utf8')).logging, 'active');
      assert.equal(readLines(health.file.replace('.json', '.jsonl'))[0].event, 'activated');
    } catch (error) {
      caseFailed = true;
      throw error;
    } finally {
      await endCase(caseFailed, () => {
        race?.mockRestore();
        return closeHealth(health);
      });
    }
  }

  const directory = tempDir('host-health-pruned-writer');
  let clock = 0;
  let caseFailed = false;
  let health: HostHealth | undefined;
  let append: MockInstance | undefined;
  try {
    const recorder = (health = new HostHealth({
      directory,
      workspace: 'test',
      build: { sourceCommit: null, dirty: null, builtAt: 1 },
      now: () => clock,
      wall: () => 1000,
    }));
    const events = recorder.file.replace('.json', '.jsonl');
    let remaining = HOST_HEALTH_EVENT_BYTES;
    for (let i = 0; i < 2000 && remaining >= 80; i++) {
      clock += 1000;
      recorder.event('attached');
      remaining = HOST_HEALTH_EVENT_BYTES - fs.statSync(events).size;
    }
    assert.ok(remaining > 0 && remaining < 80);
    fs.unlinkSync(events);
    clock += 1000;
    recorder.event('attached');
    assert.equal(readLines(events).at(-1)?.event, 'attached');
    assert.equal(recorder.status().failed, false);
    recorder.sample();
    assert.equal(recorder.status().failed, false);
    clock += 1000;
    recorder.event('ready');
    assert.deepEqual(
      readLines(events).map((line) => line.event),
      ['attached', 'ready'],
    );
    assert.ok(fs.statSync(events).size <= HOST_HEALTH_EVENT_BYTES);
    const original = (await vi.importActual<typeof import('node:fs')>('node:fs')).appendFileSync;
    const failing = (append = vi.spyOn(fs, 'appendFileSync').mockImplementationOnce(() => {
      throw new Error('busy');
    }));
    clock += 1000;
    recorder.event('attached');
    assert.equal(recorder.status().failed, true);
    recorder.sample();
    assert.equal(recorder.status().failed, true);
    await within(recorder.written(), 'the publication after the failed append never ended');
    assert.equal(JSON.parse(fs.readFileSync(recorder.file, 'utf8')).logging, 'failed');
    failing.mockImplementation(original);
    clock += 1000;
    recorder.event('ready');
    assert.equal(recorder.status().failed, false);
    assert.equal(readLines(events).at(-1)?.event, 'ready');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      append?.mockRestore();
      return closeHealth(health);
    });
  }
});

test('health retains bounded settled outcomes when unrelated events exhaust admission', async () => {
  const directory = tempDir('host-health-outcomes');
  let clock = 0;
  const health = new HostHealth({
    directory,
    workspace: 'test',
    build: { sourceCommit: null, dirty: null, builtAt: 1 },
    now: () => clock,
  });
  try {
    for (let i = 0; i < 100; i++) health.event('parseRejected');
    clock = 500;
    const send = health.begin('send', 1);
    health.settle(send, 'failed');
    await health.written();
    const first = JSON.parse(fs.readFileSync(health.file, 'utf8'));
    assert.equal(first.outcomes.at(-1).request, send);
    assert.equal(first.outcomes.at(-1).outcome, 'failed');
    assert.equal(first.samples.at(-1).lagMs, null);
    for (let i = 0; i < 100; i++) {
      const request = health.begin('new', 1);
      health.settle(request, 'rejected');
    }
    clock = 15000;
    health.sample();
    await health.written();
    const record = JSON.parse(fs.readFileSync(health.file, 'utf8'));
    assert.equal(record.outcomes.length, 16);
    assert.equal(record.samples.at(-1).lagMs, 10000);
    assert.equal(record.outcomes.at(-1).outcome, 'rejected');
    assert.equal(record.outcomeCounts.send.failed, 1);
    assert.equal(record.outcomeCounts.new.rejected, 100);
    assert.equal(record.active.length, 0);
    assert.ok(fs.statSync(health.file).size <= 16 * 1024);
    assert.ok(readLines(health.file.replace('.json', '.jsonl')).length <= 8);
    clock = 5000;
  } finally {
    health.dispose();
  }
});

test('health records work without a begin only when it is slow or does not return', async () => {
  const directory = tempDir('host-health-observed');
  let clock = 0;
  const health = new HostHealth({
    directory,
    workspace: 'test',
    build: { sourceCommit: null, dirty: null, builtAt: 1 },
    now: () => clock,
  });
  try {
    health.observe('refresh', HOST_HEALTH_SLOW_MS - 1);
    health.observe('sessionIndex', HOST_HEALTH_SLOW_MS);
    health.observe('hostSave', 0, 'rejected');
    clock = 5000;
    health.sample();
    await health.written();
    const record = JSON.parse(fs.readFileSync(health.file, 'utf8'));
    assert.deepEqual(
      record.outcomes.map(({ phase, outcome, durationMs }: any) => [phase, outcome, durationMs]),
      [
        ['sessionIndex', 'returned', HOST_HEALTH_SLOW_MS],
        ['hostSave', 'rejected', 0],
      ],
    );
    assert.equal(record.outcomeCounts.refresh, undefined);
    const lines = readLines(health.file.replace('.json', '.jsonl'));
    assert.deepEqual(
      lines.filter((line) => line.event === 'settled').map((line) => line.phase),
      ['sessionIndex', 'hostSave'],
    );
  } finally {
    health.dispose();
  }
});

test('health settlement events keep the panel that began the request', () => {
  const directory = tempDir('host-health-panel-settlement');
  const health = new HostHealth({
    directory,
    workspace: 'test',
    build: { sourceCommit: null, dirty: null, builtAt: 1 },
  });
  try {
    const request = health.begin('new', 7);
    health.settle(request, 'returned');
    const lines = readLines(health.file.replace('.json', '.jsonl'));
    assert.equal(lines.find((line) => line.event === 'begin' && line.request === request)?.panel, 7);
    assert.equal(lines.find((line) => line.event === 'settled' && line.request === request)?.panel, 7);
  } finally {
    health.dispose();
  }
});

test('health preserves the loaded build identity when the disk bundle changes', async () => {
  const directory = tempDir('host-health-build');
  const bundle = path.join(directory, 'extension.js');
  fs.writeFileSync(bundle, 'loaded');
  const build = { sourceCommit: 'a'.repeat(40), dirty: true, builtAt: 1234 };
  let caseFailed = false;
  let health: HostHealth | undefined;
  let stat: MockInstance | undefined;
  try {
    const recorder = (health = new HostHealth({ directory, workspace: 'test', build, bundle }));
    const stats = (stat = vi.spyOn(fs.promises, 'stat'));
    assert.deepEqual(JSON.parse(fs.readFileSync(recorder.file, 'utf8')).build, { ...build, diskChanged: false });
    fs.writeFileSync(bundle, 'replacement bundle');
    // The sample starts the stat that sees the change, and the next sample reports it.
    recorder.sample();
    await within(stats.mock.results.at(-1)!.value as Promise<unknown>, 'the bundle stat never ended');
    recorder.sample();
    await within(recorder.written(), 'the publication of the changed bundle never ended');
    assert.deepEqual(JSON.parse(fs.readFileSync(recorder.file, 'utf8')).build, { ...build, diskChanged: true });
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      stat?.mockRestore();
      return closeHealth(health);
    });
  }
});

test('the bundle stat runs apart from the writer and a failed stat leaves the journal running', async () => {
  const build = { sourceCommit: null, dirty: null, builtAt: 1 };
  let clock = 0;
  const mkdirs: Array<() => Promise<unknown>> = [];
  // The held stat runs once, when the case or its cleanup releases it.
  let release = () => {};
  let caseFailed = false;
  let health: HostHealth | undefined;
  let failing: HostHealth | undefined;
  let mkdir: MockInstance | undefined;
  let files: Awaited<ReturnType<typeof immediateFileCalls>> | undefined;
  let stat: MockInstance | undefined;
  try {
    vi.useFakeTimers();
    const directory = tempDir('host-health-bundle-stat');
    const bundle = path.join(directory, 'extension.js');
    fs.writeFileSync(bundle, 'loaded');
    const real = await vi.importActual<typeof import('node:fs')>('node:fs');
    const statFile = promisify(real.stat);
    // Each call of the real stat function that the held stat makes.
    let realStats = 0;
    const actual = (file: fs.PathLike) => {
      realStats++;
      return statFile(file);
    };
    // Holds each `mkdir` of this case's own folder until the case runs it. The writer starts each publication with this
    // call, so the bounded wait for it spans no real file call.
    const actualMkdir = promisify(real.mkdir) as (...args: unknown[]) => Promise<unknown>;
    const recorder = (health = new HostHealth({ directory, workspace: 'test', build, bundle, now: () => clock }));
    mkdir = vi.spyOn(fs.promises, 'mkdir').mockImplementation(((...args: unknown[]) => {
      if (args[0] !== directory) return actualMkdir(...args);
      return new Promise((resolve, reject) =>
        mkdirs.push(() => {
          const done = actualMkdir(...args);
          done.then(resolve, reject);
          return done;
        }),
      );
    }) as never);
    // The write and the rename end before their calls return, so the bounded wait for the publication spans no real file
    // request. A writer that waits for the held stat after the folder creation fails that wait.
    files = await immediateFileCalls(directory, ['writeFile', 'rename']);
    const read = (file = recorder.file) => JSON.parse(fs.readFileSync(file, 'utf8'));
    const publish = async (elapsedMs: number) => {
      await vi.waitFor(() => assert.equal(mkdirs.length, 1, 'the held bundle stat held the publication'));
      await within(mkdirs.shift()!(), 'the folder creation never ended');
      await within(recorder.written(), 'the held bundle stat held the publication after the folder creation');
      assert.equal(read().elapsedMs, elapsedMs);
    };
    let held!: Promise<unknown>;
    const stats = (stat = vi.spyOn(fs.promises, 'stat'));
    stats.mockClear();
    stats.mockImplementationOnce(
      ((file: fs.PathLike) =>
        (held = new Promise((resolve, reject) => {
          release = () => {
            release = () => {};
            void actual(file).then(resolve, reject);
          };
        }))) as typeof fs.promises.stat,
    );
    clock = 5000;
    vi.advanceTimersByTime(5000);
    assert.equal(stats.mock.calls.length, 1);
    // The stat is held from here on. A writer that waits for it fails these bounded waits, not the test timeout.
    await publish(5000);
    clock = 10000;
    vi.advanceTimersByTime(5000);
    await publish(10000);
    assert.equal(read().build.diskChanged, false);
    assert.equal(stats.mock.calls.length, 1, 'a second bundle stat started while the first ran');
    fs.writeFileSync(bundle, 'replacement bundle');
    clock = 12000;
    release();
    await within(held, 'the released bundle stat never ended');
    // A second release starts no second stat.
    release();
    assert.equal(stats.mock.calls.length, 1, 'a second release started a second bundle stat');
    assert.equal(realStats, 1, 'a second release of the held stat called the real stat function again');
    clock = 15000;
    vi.advanceTimersByTime(5000);
    await publish(15000);
    const changed = read();
    assert.equal(changed.elapsedMs, 15000);
    assert.equal(changed.build.diskChanged, true);
    assert.equal(changed.publication.bundleStatMaxMs, 7000);
    assert.equal(changed.publication.bundleStatAgeMs, 3000);

    const broken = (failing = new HostHealth({
      directory: tempDir('host-health-stat-failure'),
      workspace: 'test',
      build,
      bundle,
    }));
    stats.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' })));
    broken.sample();
    await within(
      (stats.mock.results.at(-1)!.value as Promise<unknown>).catch(() => {}),
      'the failed bundle stat never ended',
    );
    broken.event('attached');
    broken.sample();
    await within(broken.written(), 'the publication never ended after the failed stat');
    const record = read(broken.file);
    assert.equal(record.build.diskChanged, true);
    assert.equal(record.ioFailures, 0);
    assert.equal(record.logging, 'active');
    assert.equal(broken.status().failed, false);
    assert.equal(readLines(broken.file.replace('.json', '.jsonl')).at(-1)?.event, 'attached');
  } catch (error) {
    caseFailed = true;
    throw error;
  } finally {
    await endCase(caseFailed, () => {
      release();
      for (const run of mkdirs.splice(0)) void run();
      stat?.mockRestore();
      mkdir?.mockRestore();
      files?.restore();
      return closeHealth(failing, health);
    });
  }
});

test('health excludes arbitrary strings and retains failed work without changing the caller', async () => {
  const directory = tempDir('host-health-redaction');
  const health = new HostHealth({
    directory,
    workspace: 'secret workspace',
    build: { sourceCommit: 'secret token', dirty: null, builtAt: 1 },
  });
  try {
    const work = health.begin('send');
    health.event(
      'attached',
      'secret prompt' as unknown as number,
      'secret session' as never,
      'secret request' as unknown as number,
      'secret error' as never,
    );
    health.event('secret event' as never);
    health.settle(work, 'failed');
    health.sample();
    await health.written();
    const text = fs
      .readdirSync(directory)
      .map((name) => fs.readFileSync(path.join(directory, name), 'utf8'))
      .join('');
    assert.equal(text.includes('secret'), false);
    const failed = readLines(health.file.replace('.json', '.jsonl')).find((line) => line.outcome === 'failed');
    assert.equal(failed?.request, work);
    assert.equal(typeof failed?.durationMs, 'number');
  } finally {
    health.dispose();
  }
  const blocked = path.join(directory, 'blocked');
  fs.writeFileSync(blocked, 'file');
  const failed = new HostHealth({
    directory: blocked,
    workspace: 'test',
    build: { sourceCommit: null, dirty: null, builtAt: 1 },
  });
  const action = () => {
    const request = failed.begin('send');
    failed.settle(request);
    return 'delivered';
  };
  assert.equal(action(), 'delivered');
  assert.equal(failed.status().failed, true);
  failed.dispose();
});

const STARTED_AT = Date.UTC(2026, 8, 19, 7, 4, 5);

test('startup rejects artifact identity from a different bundle', async () => {
  const root = tempDir('startup-artifact');
  const bundle = path.join(root, 'extension.js');
  fs.writeFileSync(bundle, 'original');
  const identity = { sourceCommit: 'original', extensionSha256: createHash('sha256').update('original').digest('hex') };
  fs.writeFileSync(path.join(root, 'build-identity.json'), JSON.stringify(identity));
  assert.deepEqual(await readStartupArtifact(root), identity);
  fs.writeFileSync(bundle, 'rebuilt');
  assert.deepEqual(await readStartupArtifact(root), { unavailable: true });
});

test('measurement diagnostics carry the launched run identity', () => {
  const directory = tempDir('startup-measurement-log');
  const log = createDiagnosticsLog({
    enabled: true,
    directory,
    workspace: 'frozen',
    pid: 42,
    startedAt: STARTED_AT,
    measurementRun: 'owned',
  });
  log.log('startup', { milestone: 'shellReady' });
  assert.equal(readLines(log.file()!)[0].measurementRun, 'owned');
});

test('startup history records a pending deadline without waiting for selected text', async () => {
  const directory = tempDir('startup-history');
  let history: StartupHistory | undefined;
  try {
    vi.useFakeTimers();
    history = new StartupHistory(directory, () => ({ artifact: 'fixture', cache: { reason: 'missing' } }));
    history.stage('panelOpened');
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      const lines = fs.readdirSync(directory).flatMap((file) => readLines(path.join(directory, file)));
      assert.ok(lines.some((line) => line.outcome === 'pending-deadline'));
      assert.equal(
        lines.some((line) => line.outcome === 'selected-text'),
        false,
      );
    });
    history.stage('firstCard');
    history.stage('completeRender');
    await vi.waitFor(() =>
      assert.ok(
        fs
          .readdirSync(directory)
          .flatMap((file) => readLines(path.join(directory, file)))
          .some((line) => line.outcome === 'background-complete'),
      ),
    );
  } finally {
    try {
      history?.dispose();
    } finally {
      vi.useRealTimers();
    }
  }
});

test('unfinished startup keeps fresh durable work after the pending deadline with detailed logging disabled', async () => {
  const directory = tempDir('startup-health-progress');
  let clock = 0;
  let readBytes = 0;
  const discovery = {
    readBytes: 0,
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
  };
  let health: HostHealth | undefined;
  let history: StartupHistory | undefined;
  try {
    vi.useFakeTimers();
    const log = createDiagnosticsLog({ enabled: false, directory, workspace: 'private', pid: 1, startedAt: 0 });
    health = new HostHealth({
      directory,
      workspace: 'private',
      build: { sourceCommit: null, dirty: false, builtAt: 1 },
      now: () => clock,
      work: () => ({
        worker: {
          role: 'session-reader',
          threadId: 2,
          state: 'running',
          pendingCount: 1,
          waitingDiscovery: false,
          active: [{ id: 7, kind: 'claude-children', generation: 2, ageMs: clock, status: 'pending' }],
          recentWindows: [],
          lastFailure: null,
          memory: {
            scope: 'session-reader worker thread',
            threadId: null,
            requestId: null,
            observed: null,
            ageSinceReceiptMs: null,
          },
        },
        discovery: { ...discovery, readBytes },
        discoveryObservation: {
          hostRequest: 7,
          generation: 2,
          sequence: 3,
          ageSinceReceiptMs: 0,
          charges: {
            ...discovery,
            dispatchSpendAggregateStarts: 1,
            dispatchSpendAggregateCompletions: 2,
            dispatchSpendRelationshipInvalidations: 3,
            dispatchSpendConsumedSourceInvalidations: 4,
            dispatchSpendSourceRestarts: 5,
            dispatchSpendParserAdvancements: 6,
            dispatchSpendRootWaits: 7,
          },
        },
        generation: 2,
        discoveryPending: true,
        loadingFailed: false,
        checkpoint: { position: 1, sequence: 3, sources: 5, completed: 1 },
      }),
    });
    history = new StartupHistory(
      path.join(directory, 'startup'),
      () => ({}),
      () => clock,
      0,
    );
    assert.equal(log.enabled(), false);
    history.stage('panelOpened');
    clock = 30_000;
    await vi.advanceTimersByTimeAsync(30_000);
    readBytes = 65_536;
    clock = 180_000;
    await vi.advanceTimersByTimeAsync(150_000);
    await within(health.written(), 'the publication of the samples never ended');
    const record = JSON.parse(fs.readFileSync(health.file, 'utf8'));
    assert.equal(record.elapsedMs, 180_000);
    assert.equal(record.work.discovery.readBytes, 65_536);
    assert.deepEqual(
      Object.entries(record.work.discoveryObservation.charges).filter(
        ([key]) =>
          key.startsWith('dispatchSpend') &&
          ![
            'dispatchSpendVisits',
            'dispatchSpendRereads',
            'dispatchSpendFiles',
            'dispatchSpendBytes',
            'dispatchSpendMs',
          ].includes(key),
      ),
      [
        ['dispatchSpendAggregateStarts', 1],
        ['dispatchSpendAggregateCompletions', 2],
        ['dispatchSpendRelationshipInvalidations', 3],
        ['dispatchSpendConsumedSourceInvalidations', 4],
        ['dispatchSpendSourceRestarts', 5],
        ['dispatchSpendParserAdvancements', 6],
        ['dispatchSpendRootWaits', 7],
        ['dispatchSpendAggregateExhaustedBytes', 0],
        ['dispatchSpendAggregateExhaustedTime', 0],
        ['dispatchSpendAggregateExhaustedSource', 0],
        ['dispatchSpendRootRestarts', 0],
      ],
    );
    assert.equal(record.work.worker.active[0].ageMs, 180_000);
    assert.equal(record.work.worker.active[0].kind, 'claude-children');
    assert.equal(record.work.discoveryPending, true);
    assert.ok(fs.statSync(health.file).size < 16 * 1024);
  } finally {
    try {
      history?.dispose();
    } finally {
      try {
        health?.dispose();
      } finally {
        vi.useRealTimers();
      }
    }
  }
});

test('empty startup completion excludes a first card and samples from later activity', async () => {
  const directory = tempDir('startup-empty-history');
  vi.useFakeTimers();
  let clock = 0;
  const history = new StartupHistory(
    directory,
    () => ({}),
    () => clock,
    0,
  );
  const sample = vi.spyOn(process, 'memoryUsage');
  try {
    history.stage('panelOpened');
    clock = 20;
    history.stage('completeRender');
    await vi.waitFor(() => {
      const lines = fs.readdirSync(directory).flatMap((file) => readLines(path.join(directory, file)));
      assert.ok(lines.some((line) => line.outcome === 'background-complete'));
    });
    const before = fs.readdirSync(directory).map((file) => fs.readFileSync(path.join(directory, file), 'utf8'));
    const sampled = sample.mock.calls.length;
    clock += 3_600_000;
    await vi.advanceTimersByTimeAsync(3_600_000);
    history.stage('firstCard');
    history.stage('railReady');
    history.dispose();
    await vi.waitFor(() => {
      assert.deepEqual(
        fs.readdirSync(directory).map((file) => fs.readFileSync(path.join(directory, file), 'utf8')),
        before,
      );
      assert.equal(sample.mock.calls.length, sampled);
    });
    const completed = before
      .flatMap((text) =>
        text
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      )
      .at(-1);
    assert.equal(completed.selectedTextElapsedMs, null);
    assert.equal(completed.stages.firstCard, undefined);
    assert.equal(completed.stages.railReady, undefined);
  } finally {
    history.dispose();
    sample.mockRestore();
    vi.useRealTimers();
  }
});

test('startup history counts the time with no visible panel after the first panel opened', async () => {
  const directory = tempDir('startup-hidden-history');
  vi.useFakeTimers();
  let clock = 0;
  const history = new StartupHistory(
    directory,
    () => ({}),
    () => clock,
    0,
  );
  try {
    // A change before the panel opens is not startup time.
    history.visibility(false);
    clock = 5;
    history.stage('panelOpened');
    history.visibility(true);
    clock = 10;
    history.visibility(false);
    clock = 25;
    history.visibility(true);
    clock = 30;
    history.visibility(false);
    history.visibility(false);
    clock = 40;
    history.stage('completeRender');
    await vi.waitFor(() => {
      const lines = fs.readdirSync(directory).flatMap((file) => readLines(path.join(directory, file)));
      // The record counts the closed interval and the open one up to the record. A repeated hide adds nothing.
      assert.deepEqual(lines.find((line) => line.outcome === 'background-complete')?.hidden, {
        count: 2,
        ms: 25,
        catalogToPaintMs: null,
      });
    });
  } finally {
    history.dispose();
    vi.useRealTimers();
  }
});

test('startup history keeps the first restore and the first sweep after the startup completed', async () => {
  const directory = tempDir('startup-late-stages');
  vi.useFakeTimers();
  let clock = 0;
  const startup: { sweepMs?: number } = {};
  const held: [string, number][] = [];
  const history = new StartupHistory(
    directory,
    () => ({ counters: { startup: { ...startup } } }),
    () => clock,
    0,
    (name, at) => held.push([name, at]),
  );
  try {
    history.stage('panelOpened');
    clock = 20;
    history.stage('completeRender');
    const records = () =>
      fs.readdirSync(directory).flatMap((file) => readLines(path.join(directory, file))) as {
        outcome: string;
        stages: Record<string, number>;
        counters?: { startup: { sweepMs?: number } };
      }[];
    await history.written();
    const before = records().length;
    // A restore and a sweep that arrive before the writer appends the first of them each reach the file, in order. A
    // repeated stage writes nothing.
    history.stage('panelRevived', 50);
    startup.sweepMs = 40;
    history.stage('sweepEnded', 60);
    history.stage('panelRevived', 70);
    history.stage('sweepEnded', 80);
    history.stage('firstCard', 90);
    await history.written();
    const late = records().slice(before);
    assert.deepEqual(
      late.map((line) => [line.outcome, line.stages.panelRevived, line.stages.sweepEnded, line.stages.firstCard]),
      [
        ['panel-revived', 50, undefined, undefined],
        ['sweep-ended', 50, 60, undefined],
      ],
    );
    assert.deepEqual(
      late.map((line) => line.counters?.startup.sweepMs),
      [undefined, 40],
    );
    assert.deepEqual(held.slice(-2), [
      ['panelRevived', 50],
      ['sweepEnded', 60],
    ]);
  } finally {
    history.dispose();
    vi.useRealTimers();
  }
});

test('startup history replaces a waiting background completion with the cold pass completion', async () => {
  const directory = tempDir('startup-waiting-cold-pass');
  let clock = 20;
  const history = new StartupHistory(
    directory,
    () => ({}),
    () => clock,
    0,
  );
  try {
    // The writer waits for the directory before it takes the first record.
    history.stage('completeRender');
    clock = 30;
    history.stage('coldPassEnumerated');
    clock = 40;
    history.stage('coldPassPrimed');
    await history.written();
    const records = fs.readdirSync(directory).flatMap((file) => readLines(path.join(directory, file)));
    assert.deepEqual(
      records.map((line) => line.outcome),
      ['cold-pass-complete'],
    );
    assert.deepEqual(records[0].stages, {
      activation: 0,
      completeRender: 20,
      coldPassEnumerated: 30,
      coldPassPrimed: 40,
    });
  } finally {
    history.dispose();
  }
});

test('a disposed startup history finishes its waiting records and writes no later stage', async () => {
  const directory = tempDir('startup-disposed-stages');
  vi.useFakeTimers();
  let clock = 0;
  const history = new StartupHistory(
    directory,
    () => ({}),
    () => clock,
    0,
  );
  try {
    history.stage('panelOpened');
    clock = 20;
    history.stage('completeRender');
    history.stage('panelRevived', 50);
    history.dispose();
    history.stage('sweepEnded', 60);
    await history.written();
    const outcomes = fs
      .readdirSync(directory)
      .flatMap((file) => readLines(path.join(directory, file)))
      .map((line) => line.outcome);
    assert.deepEqual(outcomes, ['background-complete', 'panel-revived']);
  } finally {
    history.dispose();
    vi.useRealTimers();
  }
});

function readLines(file: string): Record<string, unknown>[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

// Disabled logging must not read the clock or create its directory.
// The throwing clock catches timestamp reads while logging is disabled.
// The directory assertion catches filesystem creation.
test('a log nobody turned on formats nothing and touches no disk', () => {
  const directory = path.join(tempDir('diagnostics-off'), 'logs');
  const log = createDiagnosticsLog({
    enabled: false,
    directory,
    workspace: 'agent-diff-review',
    pid: 4242,
    startedAt: STARTED_AT,
    now: () => {
      throw new Error('the clock was read while the log was off');
    },
  });
  log.log('refresh', { reason: 'watcher', durationMs: 12 });
  log.log('message', { kind: 'render', bytes: 100 });
  assert.equal(log.file(), null, 'a log that is off named a file');
  assert.equal(fs.existsSync(directory), false, 'a log that is off made its directory');
  // Callers check enabled() before constructing diagnostic data.
  assert.equal(log.enabled(), false, 'a log that is off told a caller to build records');
  const silent = silentDiagnosticsLog();
  assert.equal(silent.enabled(), false);
  silent.log('refresh', {});
  silent.warn('startupThreshold', {});
  assert.equal(silent.file(), null);
});

test('every line carries the identity a reader merges two files by', () => {
  const directory = tempDir('diagnostics-line');
  let at = Date.UTC(2026, 8, 19, 7, 4, 6);
  const log = createDiagnosticsLog({
    enabled: true,
    directory,
    workspace: 'agent-diff-review',
    pid: 4242,
    startedAt: STARTED_AT,
    now: () => at,
  });
  log.log('startup', { milestone: 'firstCard', elapsedMs: 89_000 });
  at += 1000;
  log.log('refresh', { reason: 'watcher', durationMs: 12 });

  const file = log.file();
  assert.equal(file, path.join(directory, 'arc-20260919-070405-4242.jsonl'));
  assert.equal(diagnosticsLogFileName(STARTED_AT, 4242), 'arc-20260919-070405-4242.jsonl');
  const lines = readLines(file as string);
  assert.deepEqual(lines[0], {
    at: '2026-09-19T07:04:06.000Z',
    pid: 4242,
    instance: diagnosticsInstanceIdentity(STARTED_AT, 4242),
    workspace: 'agent-diff-review',
    event: 'startup',
    milestone: 'firstCard',
    elapsedMs: 89_000,
  });
  assert.equal(lines[1].at, '2026-09-19T07:04:07.000Z');
  assert.equal(lines[1].event, 'refresh');
});

// Each host process writes a separate file with its own identity.
// Separate files prevent uncoordinated appends to a shared log.
test('two hosts write two files under two identities', () => {
  const directory = tempDir('diagnostics-two');
  const one = createDiagnosticsLog({
    enabled: true,
    directory,
    workspace: 'one',
    pid: 11,
    startedAt: STARTED_AT,
    now: () => STARTED_AT,
  });
  const two = createDiagnosticsLog({
    enabled: true,
    directory,
    workspace: 'two',
    pid: 12,
    startedAt: STARTED_AT + 4000,
    now: () => STARTED_AT,
  });
  one.log('startup', { milestone: 'shellReady' });
  two.log('startup', { milestone: 'shellReady' });
  assert.notEqual(one.file(), two.file(), 'two hosts share one file');
  assert.notEqual(
    readLines(one.file() as string)[0].instance,
    readLines(two.file() as string)[0].instance,
    'two hosts stamp their lines with one identity',
  );
  assert.deepEqual(fs.readdirSync(directory).sort(), ['arc-20260919-070405-11.jsonl', 'arc-20260919-070409-12.jsonl']);
});

test('the writer stops at its cap and records that it stopped', () => {
  const directory = tempDir('diagnostics-cap');
  const log = createDiagnosticsLog({
    enabled: true,
    directory,
    workspace: 'agent-diff-review',
    pid: 7,
    startedAt: STARTED_AT,
    now: () => STARTED_AT,
    maximumBytes: 600,
  });
  for (let index = 0; index < 50; index++) {
    log.log('refresh', { index });
  }
  const lines = readLines(log.file() as string);
  assert.ok(lines.length < 50, 'the writer wrote past its cap');
  assert.equal(lines[lines.length - 1].event, 'logFull', 'a capped log does not say it is full');
  assert.equal(lines[lines.length - 1].maximumBytes, 600);
  const size = fs.statSync(log.file() as string).size;
  log.log('refresh', { index: 'after the cap' });
  assert.equal(fs.statSync(log.file() as string).size, size, 'the writer carried on past its cap');
});

// The prune deletes files. It matches the one name shape this module writes, inside the one
// directory it owns, and it never recurses and never removes a directory.
test('the prune keeps the newest files and leaves every other name alone', () => {
  const directory = tempDir('diagnostics-prune');
  const owned: string[] = [];
  for (let index = 0; index < 25; index++) {
    const name = diagnosticsLogFileName(STARTED_AT + index * 1000, 9);
    owned.push(name);
    fs.writeFileSync(path.join(directory, name), '{}\n', 'utf8');
  }
  fs.writeFileSync(path.join(directory, 'notes.txt'), 'keep me', 'utf8');
  fs.writeFileSync(path.join(directory, 'arc-performance-2026.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(directory, 'arc-log.jsonl'), '{}', 'utf8');
  fs.mkdirSync(path.join(directory, 'arc-20260101-000000-1.jsonl'));

  const removed = pruneDiagnosticsLogs(directory, 20);

  assert.deepEqual(removed.sort(), owned.slice(0, 5).sort(), 'the prune removed other files than the oldest five');
  assert.deepEqual(
    fs.readdirSync(directory).sort(),
    [
      'arc-20260101-000000-1.jsonl',
      'arc-log.jsonl',
      'arc-performance-2026.json',
      'notes.txt',
      ...owned.slice(5),
    ].sort(),
    'the prune took a file it does not own',
  );
  assert.equal(fs.readFileSync(path.join(directory, 'notes.txt'), 'utf8'), 'keep me');
  assert.ok(fs.statSync(path.join(directory, 'arc-20260101-000000-1.jsonl')).isDirectory());
  assert.deepEqual(
    pruneDiagnosticsLogs(path.join(directory, 'nothing-here'), 20),
    [],
    'the prune reported work in a directory that does not exist',
  );
});

test('a new log prunes the directory it owns before it writes', () => {
  const directory = tempDir('diagnostics-prune-open');
  for (let index = 0; index < 4; index++) {
    fs.writeFileSync(path.join(directory, diagnosticsLogFileName(STARTED_AT - (index + 1) * 1000, 9)), '{}\n', 'utf8');
  }
  const log = createDiagnosticsLog({
    enabled: true,
    directory,
    workspace: 'w',
    pid: 5,
    startedAt: STARTED_AT,
    now: () => STARTED_AT,
    keptFiles: 2,
  });
  log.log('startup', {});
  assert.deepEqual(fs.readdirSync(directory).sort(), [
    'arc-20260919-070403-9.jsonl',
    'arc-20260919-070404-9.jsonl',
    'arc-20260919-070405-5.jsonl',
  ]);
});

// Startup threshold warnings remain available when detailed logging is disabled.
// Each milestone reports its threshold breach once.
test('a slow milestone is reported once, whatever the setting says', () => {
  const directory = tempDir('diagnostics-threshold');
  const watch = new StartupThresholdWatch();
  assert.equal(watch.check('firstCard', 12_000), null, 'a fast start was reported');
  assert.equal(watch.check('railReady', 120_000), null, 'a milestone with no threshold was reported');
  const breach = watch.check('firstCard', 89_200);
  assert.deepEqual(breach, {
    milestone: 'firstCard',
    elapsedMs: 89_200,
    thresholdMs: STARTUP_THRESHOLDS_MS.firstCard,
    notice: 'Arc took 89.2 seconds to draw its first card. The expected time is under 30 seconds.',
  });
  assert.equal(watch.check('firstCard', 95_000), null, 'the same milestone was reported twice');

  const log = createDiagnosticsLog({
    enabled: false,
    directory,
    workspace: 'w',
    pid: 8,
    startedAt: STARTED_AT,
    now: () => STARTED_AT,
  });
  log.warn('startupThreshold', { milestone: 'firstCard', elapsedMs: 89_200 });
  assert.equal(readLines(log.file() as string).length, 1, 'a threshold line waits for the setting');
  assert.equal(readLines(log.file() as string)[0].event, 'startupThreshold');
});

// Circular references and BigInt values cannot be serialized as JSON.
// Invalid diagnostic data must not throw into the extension host.
test('a record with no JSON form loses its line and nothing else', () => {
  const directory = tempDir('diagnostics-unserializable');
  const log = createDiagnosticsLog({
    enabled: true,
    directory,
    workspace: 'w',
    pid: 3,
    startedAt: STARTED_AT,
    now: () => STARTED_AT,
  });
  assert.equal(log.enabled(), true);
  log.log('refresh', { reason: 'watcher', durationMs: 12 });
  const circular: { self?: unknown } = {};
  circular.self = circular;

  log.log('message', { kind: 'render', shape: circular });
  log.warn('startupThreshold', { milestone: 'firstCard', elapsedMs: BigInt(89_000) });

  log.log('refresh', { reason: 'poll', durationMs: 3 });
  const lines = readLines(log.file() as string);
  assert.deepEqual(
    lines.map((line) => line.event),
    ['refresh', 'refresh'],
    'a record with no JSON form reached the file or stopped the log',
  );
  assert.equal(lines[1].reason, 'poll');
});
