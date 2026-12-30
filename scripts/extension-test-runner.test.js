const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

// Tests that start real processes run in the test:subprocess lane.
const SUBPROCESS = { tags: ['subprocess'] };

let runner;
let browserChannels;
let testBrowser;
let browserLock;
let observations;
let subprocessLane;
let machineLoad;
beforeAll(async () => {
  [runner, browserChannels, browserLock, observations, subprocessLane, machineLoad, testBrowser] = await Promise.all([
    import('../extension/test.mjs'),
    import('../extension/test/browserchannels.mjs'),
    import('../extension/test/browserlock.mjs'),
    import('../extension/test/observations.mjs'),
    import('./test-subprocess.mjs'),
    import('../extension/test/machineload.mjs'),
    import('../extension/scripts/install-test-browser.mjs'),
  ]);
});

function timingFixture(options = {}) {
  let clock = 0;
  const events = [];
  const errors = [];
  const notices = [];
  const emitter = new EventEmitter();
  const observation = observations.createTestObservation({
    lane: 'fixture',
    cwd: '/fixture',
    command: ['node', 'fixture'],
    identity: { commit: 'a'.repeat(40), node: 'fixture' },
    env: {},
    outputDirectory: '/unused',
    runId: 'fixture-run',
    monotonicNow: () => clock,
    wallNow: () => 'fixture-wall-time',
    append: (line) => events.push(JSON.parse(line)),
    announce: (line) => notices.push(line),
    reportError: (line) => errors.push(line),
    processEmitter: emitter,
    ...options,
  });
  return { observation, events, errors, notices, emitter, advance: (milliseconds) => (clock += milliseconds) };
}

test('subprocess observations retain child outcomes without queue or release claims', async () => {
  const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const outcome of [
    { code: 0, signal: null, expected: 0, result: 'success' },
    { code: 7, signal: null, expected: 7, result: 'failure' },
    { code: null, signal: 'SIGTERM', expected: 1, result: 'cancelled' },
    { error: new Error('spawn EPERM'), expected: 1, result: 'failure' },
  ]) {
    const timing = timingFixture({ lane: 'subprocess', workerCap: subprocessLane.SUBPROCESS_WORKERS });
    const child = new EventEmitter();
    child.pid = 42;
    const request = subprocessLane.runSubprocessLane([], {
      testRoot: '/fixture',
      observation: timing.observation,
      spawn: (_command, _args, options) => {
        assert.equal(options.env.ARC_TEST_OBSERVATION_RUN_ID, 'fixture-run');
        return child;
      },
    });
    if (outcome.error) child.emit('error', outcome.error);
    child.emit('close', outcome.code ?? null, outcome.signal);
    assert.equal(await request, outcome.expected);
    const result = timing.events.at(-1);
    assert.equal(result.event, 'result');
    assert.equal(result.outcome, outcome.result);
    assert.equal(result.exitCode, outcome.error ? 1 : outcome.code);
    assert.equal(result.signal, outcome.signal ?? null);
    assert.equal(result.reason, outcome.error?.message ?? null);
    assert.equal(result.capacity, null);
    assert.equal(result.complete, true);
    assert.equal(result.intervals.queue.durationMs, null);
    assert.match(result.intervals.queue.reason, /no shared admission queue/);
    assert.equal(timing.events.filter((event) => event.event === 'release').length, 0);
    assert.ok(timing.events.every((event) => !Object.hasOwn(event, 'released')));
    assert.equal(timing.events.filter((event) => event.event === 'child-start')[0].childPid, 42);
    assert.equal(timing.events.filter((event) => event.phase === 'execution' && event.event === 'end').length, 1);
  }
  assert.equal(reportError.mock.calls.length, 1);
});

test('a thrown subprocess start retains the failure and marks unattached cleanup unavailable', async () => {
  const timing = timingFixture({ lane: 'subprocess' });
  await assert.rejects(
    subprocessLane.runSubprocessLane([], {
      observation: timing.observation,
      spawn: () => {
        throw new Error('spawn unavailable');
      },
    }),
    /spawn unavailable/,
  );
  const result = timing.events.at(-1);
  assert.equal(result.outcome, 'failure');
  assert.equal(result.reason, 'spawn unavailable');
  assert.equal(result.complete, true);
  assert.equal(result.intervals.cleanup.durationMs, null);
  assert.equal(
    timing.events.find((event) => event.phase === 'execution' && event.event === 'end').error,
    'spawn unavailable',
  );
});

test('timing records keep monotonic stages, whole wall, identities and nested runs separate', () => {
  const { observation, events, advance, emitter } = timingFixture({
    parentRunId: 'parent-run',
    workerCap: 4,
    capacity: 1,
  });
  for (const [phase, milliseconds] of [
    ['queue', 10],
    ['build', 5],
    ['execution', 20],
    ['cleanup', 2],
  ]) {
    observation.begin(phase);
    advance(milliseconds);
    observation.end(phase);
  }
  observation.finish({ exitCode: 7, outcome: 'failure' });
  const result = events.at(-1);
  assert.equal(events.filter((event) => event.event === 'identity').length, 1);
  assert.equal(result.complete, true);
  assert.equal(result.wholeCommandWallMs, 37);
  assert.deepEqual(result.intervals, {
    queue: { durationMs: 10 },
    build: { durationMs: 5 },
    execution: { durationMs: 20 },
    cleanup: { durationMs: 2 },
  });
  assert.deepEqual(result.unobserved, []);
  for (const event of events) {
    assert.equal(event.schemaVersion, 1);
    for (const key of [
      'schemaVersion',
      'runId',
      'parentRunId',
      'commit',
      'cwd',
      'lane',
      'phase',
      'event',
      'elapsedMs',
      'pid',
      'command',
      'workerCap',
      'capacity',
      'exitCode',
    ])
      assert.ok(key in event, key);
    assert.equal(event.parentRunId, 'parent-run');
    assert.equal(event.commit, 'a'.repeat(40));
  }
  const child = observation.childEnvironment({ TEMP: 'nested', ARC_TEST_MACHINE_TEMP: 'machine' });
  assert.equal(child.ARC_TEST_OBSERVATION_RUN_ID, observation.runId);
  assert.equal(child.TEMP, 'nested');
  assert.equal(child.ARC_TEST_MACHINE_TEMP, 'machine');
  assert.equal(emitter.listenerCount('exit'), 0);
});

test('missing and overlapping timing stages cannot produce a complete result', () => {
  const missing = timingFixture();
  for (const phase of ['queue', 'build', 'cleanup']) missing.observation.unavailable(phase, 'outside fixture');
  missing.observation.finish({ outcome: 'success' });
  assert.equal(missing.events.at(-1).complete, false, 'A missing execution interval must remain incomplete.');
  assert.deepEqual(missing.events.at(-1).unobserved, ['execution']);
  const overlap = timingFixture();
  overlap.observation.begin('queue');
  overlap.observation.begin('execution');
  overlap.observation.end('queue');
  for (const phase of ['build', 'execution', 'cleanup']) overlap.observation.unavailable(phase, 'outside fixture');
  overlap.observation.finish({ outcome: 'success' });
  assert.equal(overlap.events.at(-1).complete, false, 'Overlapping stage starts must remain incomplete.');
  assert.equal(overlap.events.filter((event) => event.event === 'invalid-stage').length, 1);
});

test('timing recording errors and volume limits stay explicit without throwing', () => {
  const broken = timingFixture({
    append: () => {
      throw new Error('disk unavailable');
    },
  });
  broken.observation.finish({ exitCode: 23, outcome: 'failure' });
  assert.equal(broken.errors.length, 1);
  assert.match(broken.errors[0], /disk unavailable/);
  assert.match(broken.notices[0], /unavailable/);
  const bounded = timingFixture();
  for (let index = 0; index < 1200; index++) bounded.observation.event('queue', 'holder', { index });
  bounded.observation.finish({ outcome: 'incomplete' });
  assert.ok(bounded.events.length <= 1024);
  assert.equal(bounded.events.at(-1).event, 'result');
  assert.equal(bounded.events.at(-1).recordingComplete, false);
  assert.match(bounded.errors[0], /limit reached/);
  const byteBounded = timingFixture();
  for (let index = 0; index < 100; index++)
    byteBounded.observation.event('queue', 'holder', { payload: 'x'.repeat(12_000) });
  byteBounded.observation.finish({ outcome: 'incomplete' });
  assert.ok(Buffer.byteLength(byteBounded.events.map((event) => JSON.stringify(event) + '\n').join('')) <= 1024 * 1024);
  assert.equal(byteBounded.events.at(-1).recordingComplete, false);
  const oversized = timingFixture({ command: ['x'.repeat(5000)] });
  oversized.observation.event('queue', 'holder', { payload: 'x'.repeat(20_000) });
  oversized.observation.finish({ reason: 'x'.repeat(20_000) });
  assert.ok(oversized.events.every((event) => Buffer.byteLength(JSON.stringify(event) + '\n') <= 16 * 1024));
  assert.equal(oversized.events.at(-1).recordingComplete, false);
  assert.equal(oversized.events.at(-1).command, null);
});

test('an exiting timing writer records cancellation and identifies the unobserved ending', () => {
  const { observation, events, emitter } = timingFixture();
  observation.begin('execution');
  observation.event('run', 'cancellation', { signal: 'SIGTERM' });
  emitter.emit('exit', 143);
  const result = events.at(-1);
  assert.equal(result.event, 'result');
  assert.equal(result.outcome, 'incomplete');
  assert.equal(result.exitCode, 143);
  assert.equal(result.signal, 'SIGTERM');
  assert.ok(result.unobserved.includes('execution ending'));
  assert.equal(emitter.listenerCount('SIGTERM'), 0);
});

test('coordination observations retain absent and empty variables on every platform', () => {
  const cases = [
    ['Windows', 'C:\\Temp', { TEMP: 'C:\\Run', TMP: '', ARC_TEST_MACHINE_TEMP: 'C:\\Machine' }],
    ['macOS', '/private/tmp', { TMPDIR: '/private/run/', ARC_TEST_MACHINE_TEMP: '/private/machine' }],
    ['Linux', '/tmp', { TMPDIR: '/run', TMP: '/alternate' }],
  ];
  for (const [platform, temporary, env] of cases) {
    const result = observations.coordinationEnvironment(env, temporary);
    assert.equal(result.temporary, temporary, platform);
    for (const name of ['ARC_TEST_MACHINE_TEMP', 'TEMP', 'TMP', 'TMPDIR'])
      assert.equal(result.variables[name], env[name] ?? null, `${platform}: ${name}`);
  }
});

test('lock observations follow changing holders and measure only time actually observed', async () => {
  const lockPath = lockFixture();
  const timing = timingFixture();
  const logs = [];
  const original = console.log;
  console.log = (line) => logs.push(line);
  let polls = 0;
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 601, cwd: '/first', startedAt: 'historical' }));
  try {
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 602,
      observation: timing.observation,
      now: () => 100_000 + polls,
      monotonicNow: () => polls * 2,
      pollMs: 2,
      isProcessAlive: () => true,
      waitForPoll: async () => {
        polls++;
        timing.advance(2);
        if (polls === 1) fs.writeFileSync(lockPath, JSON.stringify({ pid: 603, cwd: '/second', startedAt: 'later' }));
        else fs.unlinkSync(lockPath);
      },
    });
    const holders = timing.events.filter((event) => event.event === 'holder');
    assert.deepEqual(
      holders.map((event) => event.holder.pid),
      [601, 603],
    );
    assert.deepEqual(
      holders.map((event) => event.observedHolderMs),
      [0, 0],
    );
    assert.ok(holders.every((event) => event.observedAt && event.queuePosition === 0));
    assert.equal(timing.events.find((event) => event.phase === 'queue' && event.event === 'end').durationMs, 4);
    assert.ok(logs.some((line) => /holder observed.*PID 603/.test(line)));
    timing.observation.begin('cleanup');
    assert.equal(lock.release(), true);
    timing.observation.end('cleanup');
    timing.observation.unavailable('execution', 'fixture');
    timing.observation.unavailable('build', 'fixture');
    timing.observation.finish({ outcome: 'success' });
    assert.equal(timing.events.find((event) => event.event === 'release').released, true);
  } finally {
    timing.observation.finish();
    console.log = original;
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('unavailable browser capacity ends the queued request without launching a child', async () => {
  const root = fixture();
  const lockPath = lockFixture();
  const timing = timingFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 801, cwd: '/holder' }));
  try {
    await assert.rejects(
      runner.runBrowserLane([], {
        testRoot: root,
        observationFactory: () => timing.observation,
        acquireLock: (options) =>
          browserLock.acquireBrowserLock({
            ...options,
            lockPath,
            deadlineMs: 0,
            monotonicNow: () => 0,
            isProcessAlive: () => true,
          }),
        spawn: () => assert.fail('Unavailable capacity must start no child.'),
      }),
      /Timed out waiting/,
    );
    const result = timing.events.at(-1);
    assert.equal(result.event, 'result');
    assert.equal(result.outcome, 'failure');
    assert.equal(result.intervals.queue.durationMs, 0);
    assert.equal(result.intervals.execution.durationMs, null);
    assert.equal(readLockOwner(lockPath).pid, 801);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('browser launch observations separate slot wait, launch and failed close', async () => {
  const root = slotFixture();
  const timing = timingFixture();
  const browser = {
    close: async () => {
      timing.advance(3);
      throw new Error('close failed');
    },
    version: () => 'fixture-version',
  };
  const result = await browserChannels.launchAnyBrowser({
    observation: timing.observation,
    acquireSlot: (options) => browserChannels.acquireBrowserSlot({ ...options, rootPath: root, slotCount: 1 }),
    loadChromium: async () => ({
      launch: async () => {
        timing.advance(5);
        return browser;
      },
    }),
  });
  try {
    assert.equal(timing.events.filter((event) => event.event === 'result').length, 0);
    await assert.rejects(result.browser.close(), /close failed/);
    const terminal = timing.events.at(-1);
    assert.equal(terminal.outcome, 'failure');
    assert.equal(terminal.intervals.queue.durationMs, 0);
    assert.equal(terminal.intervals.launch.durationMs, 5);
    assert.equal(terminal.intervals.cleanup.durationMs, 3);
    assert.equal(terminal.intervals.execution.durationMs, null);
    assert.equal(fs.existsSync(path.join(root, 'slot-1')), false);
  } finally {
    timing.observation.finish();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a signalled Node child retains its signal and normalized command status', () => {
  const root = fixture();
  const timing = timingFixture();
  try {
    assert.equal(
      runner.runTestMode('node', [], {
        testRoot: root,
        observationFactory: () => timing.observation,
        spawn: () => ({ status: null, signal: 'SIGTERM' }),
      }),
      1,
    );
    const terminal = timing.events.at(-1);
    assert.equal(terminal.signal, 'SIGTERM');
    assert.equal(terminal.outcome, 'cancelled');
    assert.equal(terminal.exitCode, 1);
    const execution = timing.events.find((event) => event.phase === 'execution' && event.event === 'end');
    assert.equal(execution.exitCode, null);
    assert.equal(execution.signal, 'SIGTERM');
  } finally {
    timing.observation.finish();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('browser cleanup errors retain the failed release', async () => {
  const timing = timingFixture();
  const launched = await browserChannels.launchAnyBrowser({
    observation: timing.observation,
    acquireSlot: async () => {
      timing.observation.begin('queue');
      timing.observation.end('queue');
      return {
        release: () => {
          throw new Error('release failed');
        },
      };
    },
    loadChromium: async () => ({ launch: async () => ({ close: async () => {} }) }),
  });
  await assert.rejects(launched.browser.close(), /release failed/);
  const terminal = timing.events.at(-1);
  assert.equal(terminal.outcome, 'failure');
  assert.equal(terminal.reason, 'release failed');
  assert.equal(timing.events.find((event) => event.phase === 'cleanup' && event.event === 'end').released, false);
});

test('isolated editor timing distinguishes settled work failure from unfinished work', async () => {
  const editor = await import('./isolated-editor.mjs');
  const timing = timingFixture();
  const lines = [];
  let released = false;
  const status = await editor.runCommand(
    { timeoutSeconds: 30 },
    {
      observation: timing.observation,
      acquireLock: async () => {
        timing.observation.begin('queue');
        timing.observation.end('queue');
        return { release: () => (released = true) };
      },
      work: async () => {
        timing.advance(6);
        throw new Error('driver failed');
      },
      write: (line) => lines.push(line),
    },
  );
  assert.equal(status, 1);
  assert.equal(released, true);
  assert.deepEqual(JSON.parse(lines.at(-1)).errors, ['driver failed']);
  const terminal = timing.events.at(-1);
  assert.equal(terminal.outcome, 'failure');
  assert.equal(terminal.complete, true);
  assert.equal(terminal.intervals.execution.durationMs, 6);
  assert.equal(
    timing.events.find((event) => event.phase === 'execution' && event.event === 'end').error,
    'driver failed',
  );
});

test('isolated editor signal timing retains each mapped process exit code', async () => {
  const editor = await import('./isolated-editor.mjs');
  const signals = [
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ];
  for (const [signal, expectedCode] of signals) {
    const timing = timingFixture();
    const started = Promise.withResolvers();
    const work = Promise.withResolvers();
    const exited = Promise.withResolvers();
    const handlersBefore = new Map(signals.map(([name]) => [name, process.listeners(name)]));
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => exited.resolve(code));
    const lines = [];
    let released = false;
    let command;
    try {
      command = editor.runCommand(
        { timeoutSeconds: 30 },
        {
          observation: timing.observation,
          acquireLock: async () => {
            timing.observation.begin('queue');
            timing.observation.end('queue');
            return { release: () => (released = true) };
          },
          work: () => {
            started.resolve();
            return work.promise;
          },
          write: (line) => lines.push(line),
        },
      );
      await started.promise;
      const handlers = process.listeners(signal).filter((handler) => !handlersBefore.get(signal).includes(handler));
      assert.equal(handlers.length, 1);
      handlers[0]();
      assert.equal(await exited.promise, expectedCode, `${signal} must exit with its mapped code.`);
      const terminal = timing.events.at(-1);
      assert.equal(terminal.event, 'result');
      assert.equal(
        terminal.exitCode,
        expectedCode,
        'Isolated editor signal timing must report the mapped process exit code.',
      );
      assert.equal(terminal.signal, signal);
      assert.equal(terminal.outcome, 'cancelled');
      assert.equal(terminal.intervals.execution.durationMs, null);
      assert.equal(terminal.intervals.execution.reason, 'Driver work did not settle before cleanup.');
      assert.equal(terminal.complete, false);
      assert.equal(released, true);
      assert.deepEqual(JSON.parse(lines.at(-1)).errors, [`Stopped by ${signal}.`]);
      assert.equal(timing.events.filter((event) => event.event === 'result').length, 1);
    } finally {
      work.resolve();
      try {
        if (command) assert.equal(await command, 1);
      } finally {
        timing.observation.finish();
        exit.mockRestore();
        for (const [name] of signals) assert.deepEqual(process.listeners(name), handlersBefore.get(name));
      }
    }
  }
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-test-runner-'));
  for (const file of [
    'src/store.test.ts',
    'src/panel.layout.test.ts',
    'src/panel.layout.rail.test.ts',
    'src/chrome.browser.test.ts',
    'src/webview/integration.browser.test.ts',
    'src/webview/panel.test.ts',
  ]) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '');
  }
  return root;
}

function slotFixture() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'arc-browser-slots-test-'));
}

function readSlotOwner(root, index) {
  return JSON.parse(fs.readFileSync(path.join(root, `slot-${index}`, 'owner.json'), 'utf8'));
}

test('sixteen browser slots run at once and a seventeenth waits for one to close', async () => {
  assert.equal(browserChannels.BROWSER_SLOT_COUNT, 16);
  const root = slotFixture();
  const alive = new Set(Array.from({ length: 17 }, (_, index) => 101 + index));
  const permits = [];
  const logs = [];
  const originalLog = console.log;
  console.log = (message) => logs.push(message);
  let clock = 10_000;
  let monotonicClock = 100;
  let seventeenth;
  try {
    for (let index = 1; index <= 16; index++) {
      permits.push(
        await browserChannels.acquireBrowserSlot({
          rootPath: root,
          pid: 100 + index,
          token: `owner-${index}`,
          now: () => clock,
          isProcessAlive: (pid) => alive.has(pid),
        }),
      );
    }
    seventeenth = await browserChannels.acquireBrowserSlot({
      rootPath: root,
      pid: 117,
      token: 'seventeenth',
      now: () => clock,
      monotonicNow: () => monotonicClock,
      isProcessAlive: (pid) => alive.has(pid),
      waitForPoll: async (milliseconds) => {
        assert.deepEqual(
          Array.from({ length: 16 }, (_, index) => readSlotOwner(root, index + 1).pid),
          Array.from({ length: 16 }, (_, index) => 101 + index),
        );
        assert.equal(permits[1].release(), true);
        alive.delete(102);
        clock -= 60_000;
        monotonicClock += milliseconds;
      },
    });
    assert.equal(seventeenth.index, 2);
    assert.deepEqual(readSlotOwner(root, 2), { pid: 117, token: 'seventeenth' });
    assert.deepEqual(logs, ['Browser launch waiting for one of 16 test slots.', 'Browser test slot wait: 500 ms.']);
  } finally {
    console.log = originalLog;
    seventeenth?.release();
    for (const permit of permits) permit.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a browser slot recovers a dead owner', async () => {
  const root = slotFixture();
  const slot = path.join(root, 'slot-1');
  fs.mkdirSync(slot);
  fs.writeFileSync(path.join(slot, 'owner.json'), JSON.stringify({ pid: 303, token: 'dead' }));
  let permit;
  try {
    permit = await browserChannels.acquireBrowserSlot({
      rootPath: root,
      slotCount: 1,
      pid: 404,
      token: 'replacement',
      isProcessAlive: () => false,
    });
    assert.deepEqual(readSlotOwner(root, 1), { pid: 404, token: 'replacement' });
  } finally {
    permit?.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a browser slot recovers an abandoned stale-owner claim', async () => {
  const root = slotFixture();
  const slot = path.join(root, 'slot-1');
  fs.mkdirSync(slot);
  fs.writeFileSync(path.join(slot, 'owner.json'), JSON.stringify({ pid: 313, token: 'dead' }));
  const claim = path.join(slot, '.claim-stale-dead');
  fs.mkdirSync(claim);
  let clock = fs.statSync(claim).mtimeMs;
  let polls = 0;
  let permit;
  try {
    permit = await browserChannels.acquireBrowserSlot({
      rootPath: root,
      slotCount: 1,
      pid: 414,
      token: 'replacement',
      now: () => clock,
      deadlineMs: 20,
      incompleteGraceMs: 5,
      pollMs: 5,
      isProcessAlive: () => false,
      waitForPoll: async (milliseconds) => {
        polls++;
        clock += milliseconds;
      },
    });
    assert.equal(polls, 1);
    assert.deepEqual(readSlotOwner(root, 1), { pid: 414, token: 'replacement' });
  } finally {
    permit?.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a browser slot gives an incomplete owner record a grace period', async () => {
  const root = slotFixture();
  const slot = path.join(root, 'slot-1');
  fs.mkdirSync(slot);
  let clock = fs.statSync(slot).mtimeMs;
  let polls = 0;
  let permit;
  try {
    permit = await browserChannels.acquireBrowserSlot({
      rootPath: root,
      slotCount: 1,
      pid: 707,
      token: 'after-grace',
      now: () => clock,
      incompleteGraceMs: 2_000,
      pollMs: 500,
      waitForPoll: async (milliseconds) => {
        polls++;
        clock += milliseconds;
      },
    });
    assert.equal(polls, 4);
    assert.deepEqual(readSlotOwner(root, 1), { pid: 707, token: 'after-grace' });
  } finally {
    permit?.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('conservative slots retain an interrupted publisher when it resumes after a contender', async () => {
  const root = slotFixture();
  const options = {
    rootPath: root,
    slotCount: 1,
    conservativeRecovery: true,
    tryOnly: true,
    isProcessAlive: () => true,
  };
  let contender = Promise.resolve(null);
  let publisher;
  try {
    publisher = await browserChannels.acquireBrowserSlot({
      ...options,
      pid: 1101,
      token: 'publisher',
      afterSlotCreated: () => {
        contender = browserChannels.acquireBrowserSlot({
          ...options,
          pid: 1102,
          token: 'contender',
          now: () => Date.now() + 10_000,
        });
      },
    });
    assert.equal(await contender, null);
    assert.deepEqual(readSlotOwner(root, 1), { pid: 1101, token: 'publisher' });
    assert.equal(await browserChannels.acquireBrowserSlot({ ...options, pid: 1103, token: 'extra' }), null);
    assert.equal(publisher.release(), true);
    const successor = await browserChannels.acquireBrowserSlot({ ...options, pid: 1102, token: 'contender' });
    assert.equal(successor.release(), true);
  } finally {
    publisher?.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('conservative slots retain a paused live reclaimer through its final removal', async () => {
  const root = slotFixture();
  const slot = path.join(root, 'slot-1');
  fs.mkdirSync(slot);
  fs.writeFileSync(path.join(slot, 'owner.json'), JSON.stringify({ pid: 1200, token: 'dead' }));
  const options = {
    rootPath: root,
    slotCount: 1,
    conservativeRecovery: true,
    tryOnly: true,
    isProcessAlive: (pid) => pid !== 1200,
  };
  let contender = Promise.resolve(null);
  let reclaimer;
  try {
    reclaimer = await browserChannels.acquireBrowserSlot({
      ...options,
      pid: 1201,
      token: 'reclaimer',
      beforeSlotRemoval: () => {
        contender = browserChannels.acquireBrowserSlot({
          ...options,
          pid: 1202,
          token: 'contender',
          now: () => Date.now() + 10_000,
        });
        assert.equal(fs.existsSync(path.join(slot, '.claim-stale-dead')), true);
      },
    });
    assert.equal(await contender, null);
    assert.deepEqual(readSlotOwner(root, 1), { pid: 1201, token: 'reclaimer' });
    assert.equal(await browserChannels.acquireBrowserSlot({ ...options, pid: 1203, token: 'extra' }), null);
    assert.equal(reclaimer.release(), true);
    const successor = await browserChannels.acquireBrowserSlot({ ...options, pid: 1202, token: 'contender' });
    assert.equal(successor.release(), true);
  } finally {
    reclaimer?.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a stale browser-slot reclaimer cannot delete its replacement', async () => {
  const root = slotFixture();
  const slot = path.join(root, 'slot-1');
  fs.mkdirSync(slot);
  fs.writeFileSync(path.join(slot, 'owner.json'), JSON.stringify({ pid: 818, token: 'old' }));
  try {
    const removed = browserChannels.removeBrowserSlotIfOwned(slot, 'old', () => {
      fs.rmSync(slot, { recursive: true, force: true });
      fs.mkdirSync(slot);
      fs.writeFileSync(path.join(slot, 'owner.json'), JSON.stringify({ pid: 919, token: 'replacement' }));
    });
    assert.equal(removed, false);
    assert.deepEqual(readSlotOwner(root, 1), { pid: 919, token: 'replacement' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a launched browser releases its slot when it closes', async () => {
  let releases = 0;
  let closes = 0;
  const browser = {
    async close() {
      closes++;
    },
  };
  const result = await browserChannels.launchAnyBrowser({
    acquireSlot: async () => ({
      release: () => {
        releases++;
        return true;
      },
    }),
    loadChromium: async () => ({ launch: async () => browser }),
  });
  assert.equal(result.channel, undefined);
  assert.equal(releases, 0);
  await result.browser.close();
  await result.browser.close();
  assert.deepEqual({ closes, releases }, { closes: 1, releases: 1 });
});

test('failed browser channels release their slot', async () => {
  let releases = 0;
  let launches = 0;
  const result = await browserChannels.launchAnyBrowser({
    acquireSlot: async () => ({
      release: () => {
        releases++;
        return true;
      },
    }),
    loadChromium: async () => ({
      launch: async () => {
        launches++;
        throw new Error('unavailable');
      },
    }),
  });
  assert.equal(result, null);
  assert.deepEqual({ launches, releases }, { launches: 3, releases: 1 });
});

test('stalled browser channels reach an available fallback before the mockup test deadline', async () => {
  vi.useFakeTimers();
  let releases = 0;
  const channels = [];
  const browser = { close: async () => {} };
  try {
    const launched = browserChannels.launchAnyBrowser({
      acquireSlot: async () => ({
        release: () => {
          releases++;
          return true;
        },
      }),
      loadChromium: async () => ({
        launch: ({ channel, timeout = 180_000 }) => {
          channels.push(channel);
          if (channel === 'chrome') return Promise.resolve(browser);
          return new Promise((_, reject) => {
            setTimeout(() => reject(new Error('browser did not start')), timeout);
          });
        },
      }),
    });
    let result;
    void launched.then((value) => {
      result = value;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    assert.ok(result, 'stalled preferred channels prevented the available browser from launching');
    assert.deepEqual(channels, [undefined, 'msedge', 'chrome']);
    assert.equal(result.browser, browser);
    assert.equal(releases, 0);
    await result.browser.close();
    assert.equal(releases, 1);
  } finally {
    vi.useRealTimers();
  }
});

test('Edge and Chrome launches turn off the feature that fails Windows sign-in', async () => {
  const launches = [];
  await browserChannels.launchAnyBrowser({
    args: ['--hide-scrollbars'],
    acquireSlot: async () => ({ release: () => true }),
    loadChromium: async () => ({
      launch: async ({ channel, args }) => {
        launches.push({ channel, args });
        throw new Error('unavailable');
      },
    }),
  });
  const workaround = browserChannels.EDGE_SIGN_IN_WORKAROUND;
  assert.match(workaround, /AutofillAiWalletPrivatePasses/);
  assert.deepEqual(launches, [
    { channel: undefined, args: ['--hide-scrollbars'] },
    { channel: 'msedge', args: ['--hide-scrollbars', workaround] },
    { channel: 'chrome', args: ['--hide-scrollbars', workaround] },
  ]);
});

test.each([{ CI: 'true' }, { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' }])(
  'the extension install skips the test browser download under %o',
  (env) => {
    const spawn = vi.fn();
    testBrowser.installTestBrowser({ env, spawn, log: () => {} });
    assert.strictEqual(spawn.mock.calls.length, 0);
  },
);

test('the extension install skips the test browser download without playwright-core', () => {
  const spawn = vi.fn();
  const resolvePackage = () => {
    throw new Error("Cannot find module 'playwright-core/package.json'");
  };
  testBrowser.installTestBrowser({ env: {}, resolvePackage, spawn, log: () => {} });
  assert.strictEqual(spawn.mock.calls.length, 0);
});

test('a failed test browser download returns and names the command to run later', () => {
  const messages = [];
  const spawn = vi.fn(() => ({ status: 1, stderr: 'Error: connect ECONNREFUSED\n    at connect\n' }));
  testBrowser.installTestBrowser({ env: {}, spawn, log: (text) => messages.push(text) });
  assert.deepStrictEqual(spawn.mock.calls[0][1].slice(1), ['install', 'chromium-headless-shell']);
  assert.strictEqual(messages.length, 1);
  assert.match(messages[0], /npm --prefix extension exec -- playwright-core install chromium-headless-shell/);
  assert.doesNotMatch(messages[0], /at connect/);
});

test('the Edge sign-in workaround repeats the installed Playwright disabled-feature list', () => {
  const bundle = fs.readFileSync(
    require.resolve('playwright-core/lib/coreBundle', { paths: [path.join(__dirname, '../extension')] }),
    'utf8',
  );
  const list = /disabledFeatures = \[([\s\S]*?)\]\.filter/.exec(bundle);
  assert.ok(list, 'Playwright no longer declares disabledFeatures in coreBundle.js');
  const installed = [...list[1].replace(/\/\/.*$/gm, '').matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(browserChannels.PLAYWRIGHT_DISABLED_FEATURES, installed);
});

function lockFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-browser-lock-test-'));
  return path.join(dir, 'arc-browser-tests.lock');
}

function readLockOwner(lockPath) {
  return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
}

test('a free browser lock is taken by the first run and released', async () => {
  const lockPath = lockFixture();
  try {
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 501,
      cwd: '/repo/worktree-a',
      now: () => 1_700_000_000_000,
    });
    assert.deepEqual(readLockOwner(lockPath), {
      pid: 501,
      cwd: '/repo/worktree-a',
      startedAt: new Date(1_700_000_000_000).toISOString(),
    });
    assert.equal(lock.release(), true);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a lock with a label names that label in its wait, resume, and timeout messages', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 601, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  const logs = [];
  const original = console.log;
  console.log = (message) => logs.push(message);
  try {
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 602,
      label: 'subprocess',
      isProcessAlive: (pid) => pid === 601,
      waitForPoll: async () => fs.rmSync(lockPath, { force: true }),
    });
    assert.match(logs[0], /^Subprocess tests are waiting for another run to finish: held by PID 601/);
    assert.match(logs[1], /^Subprocess tests resumed after \d+ ms waiting\.$/);
    lock.release();
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 601, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
    await assert.rejects(
      browserLock.acquireBrowserLock({
        lockPath,
        label: 'subprocess',
        isProcessAlive: () => true,
        deadlineMs: 0,
        waitForPoll: async () => {},
      }),
      /^Error: Timed out waiting for the subprocess test lock held by PID 601/,
    );
  } finally {
    console.log = original;
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a browser lock waits for a live holder and proceeds once it releases', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 601, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  const logs = [];
  const original = console.log;
  console.log = (message) => logs.push(message);
  try {
    let polls = 0;
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 602,
      cwd: '/repo/worktree-b',
      isProcessAlive: (pid) => pid === 601,
      waitForPoll: async () => {
        polls++;
        fs.rmSync(lockPath, { force: true });
      },
    });
    assert.equal(polls, 1);
    assert.equal(
      logs[0],
      'Browser tests are waiting for another run to finish: held by PID 601 in /repo/worktree-a (started earlier). 0 ahead in the queue.',
    );
    assert.match(logs[1], /^Browser tests resumed after \d+ ms waiting\.$/);
    assert.equal(logs.length, 2);
    assert.equal(readLockOwner(lockPath).pid, 602);
    lock.release();
  } finally {
    console.log = original;
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a browser lock takes over a lock left by a dead process', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 703, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  try {
    let polled = false;
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 704,
      isProcessAlive: () => false,
      waitForPoll: async () => {
        polled = true;
      },
    });
    assert.equal(polled, false);
    assert.equal(readLockOwner(lockPath).pid, 704);
    lock.release();
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a browser lock takes over an empty or corrupt lock file immediately', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, '');
  try {
    let polled = false;
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 808,
      waitForPoll: async () => {
        polled = true;
      },
    });
    assert.equal(polled, false);
    assert.equal(readLockOwner(lockPath).pid, 808);
    lock.release();
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('the owner record carries the time the lock was actually acquired, not when the wait began', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 1101, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  const clockTicks = [1_000, 5_000];
  let tick = 0;
  try {
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 1102,
      now: () => clockTicks[tick],
      isProcessAlive: (pid) => pid === 1101,
      waitForPoll: async () => {
        tick++;
        fs.rmSync(lockPath, { force: true });
      },
    });
    assert.equal(readLockOwner(lockPath).startedAt, new Date(5_000).toISOString());
    lock.release();
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a lock heartbeat refreshes the file mtime only while this process still owns it', async () => {
  const lockPath = lockFixture();
  let tick;
  // The heartbeat's clock is injected, so the test sets the exact time each tick writes instead
  // of racing NTFS's sub-millisecond write-time precision against `Date.now`'s millisecond one.
  let clock = new Date('2024-01-01T00:00:00.000Z').getTime();
  try {
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 1201,
      now: () => clock,
      scheduleHeartbeat: (fn) => {
        tick = fn;
        return 'timer';
      },
      cancelHeartbeat: () => {},
    });
    const old = new Date('2020-01-01T00:00:00.000Z');
    fs.utimesSync(lockPath, old, old);

    clock = new Date('2024-06-01T00:00:00.000Z').getTime();
    tick();
    assert.equal(fs.statSync(lockPath).mtimeMs, clock);
    assert.ok(fs.statSync(lockPath).mtimeMs > old.getTime());

    // Once another owner holds the path, a heartbeat tick from the old owner must not touch it.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 1202, cwd: '/repo/worktree-b', startedAt: 'now' }));
    const untouched = fs.statSync(lockPath).mtimeMs;
    clock = new Date('2024-12-01T00:00:00.000Z').getTime();
    tick();
    assert.equal(fs.statSync(lockPath).mtimeMs, untouched);
    lock.release();
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a stale rename that keeps failing polls toward the deadline instead of spinning', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 1801, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  let clock = 0;
  let polls = 0;
  try {
    await assert.rejects(
      browserLock.acquireBrowserLock({
        lockPath,
        pid: 1802,
        deadlineMs: 1_000,
        isProcessAlive: () => false,
        monotonicNow: () => clock,
        rename: () => {
          const error = new Error('resource busy or locked');
          error.code = 'EBUSY';
          throw error;
        },
        waitForPoll: async (milliseconds) => {
          polls++;
          clock += milliseconds;
        },
      }),
      /Timed out waiting for the browser test lock/,
    );
    // The failing rename never removes the lock, so a fix that retries at once instead of
    // polling would spin without ever calling waitForPoll and without ever reaching the
    // deadline check above.
    assert.ok(polls > 0);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('an empty lock file with a rename that keeps failing polls toward the deadline instead of throwing', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, '');
  let clock = 0;
  let polls = 0;
  const logs = [];
  const originalLog = console.log;
  console.log = (message) => logs.push(message);
  try {
    await assert.rejects(
      browserLock.acquireBrowserLock({
        lockPath,
        pid: 1803,
        deadlineMs: 1_000,
        isProcessAlive: () => false,
        monotonicNow: () => clock,
        rename: () => {
          const error = new Error('resource busy or locked');
          error.code = 'EBUSY';
          throw error;
        },
        waitForPoll: async (milliseconds) => {
          polls++;
          clock += milliseconds;
        },
      }),
      /Timed out waiting for the browser test lock held by an unreadable lock record/,
    );
    assert.ok(polls > 0);
    assert.deepEqual(logs, [
      'Browser tests are waiting for another run to finish: held by an unreadable lock record. 0 ahead in the queue.',
    ]);
  } finally {
    console.log = originalLog;
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a live-held lock is taken over only once this waiter has watched it sit unchanged for the whole stale age', async () => {
  const lockPath = lockFixture();
  // The mtime is already old by wall-clock time before this waiter ever looks at it. That alone
  // must not cause an immediate takeover: only this waiter's own sustained observation counts.
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 1301, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  const oldMtime = new Date(Date.now() - 10 * 60_000);
  fs.utimesSync(lockPath, oldMtime, oldMtime);
  let clock = 0;
  let polls = 0;
  try {
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 1302,
      staleAfterMs: 6_000,
      pollMs: 2_000,
      isProcessAlive: (pid) => pid === 1301,
      monotonicNow: () => clock,
      waitForPoll: async (milliseconds) => {
        polls++;
        clock += milliseconds;
      },
    });
    // The file's mtime never moves in this trace, so three full poll intervals on the waiter's
    // own monotonic clock (0 -> 2000 -> 4000 -> 6000) are what reach the stale age, not the
    // file's wall-clock age from before the waiter started watching.
    assert.equal(polls, 3);
    assert.equal(readLockOwner(lockPath).pid, 1302);
    lock.release();
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('the stale observation step marks a live lock stale only after its mtime sits unchanged for the whole stale age', () => {
  const staleAfterMs = 6_000;
  const pollMs = 2_000;
  let observation = null;
  let clock = 0;
  const step = (mtime) => {
    const result = browserLock.forTesting.stepStaleObservation(
      observation,
      { pid: 1 },
      mtime,
      () => clock,
      () => true,
      staleAfterMs,
      pollMs,
    );
    observation = result.observation;
    return result.stale;
  };
  assert.equal(step(100), false); // just started watching
  clock = 2_000;
  assert.equal(step(100), false);
  clock = 4_000;
  assert.equal(step(100), false);
  clock = 6_000;
  assert.equal(step(100), true); // unchanged for the whole stale age now
});

test('a poll gap of more than five poll intervals restarts the stale observation instead of counting toward it', () => {
  const staleAfterMs = 6_000;
  const pollMs = 2_000;
  let observation = null;
  let clock = 0;
  const step = (mtime) => {
    const result = browserLock.forTesting.stepStaleObservation(
      observation,
      { pid: 1 },
      mtime,
      () => clock,
      () => true,
      staleAfterMs,
      pollMs,
    );
    observation = result.observation;
    return result.stale;
  };
  assert.equal(step(100), false);
  clock = 2_000;
  assert.equal(step(100), false); // 2000ms unchanged so far
  clock = 22_000; // a 20s gap between polls, more than five 2s poll intervals: the machine slept
  assert.equal(step(100), false); // the gap restarts the window instead of reading 22000ms as stale
  clock = 24_000;
  assert.equal(step(100), false); // only 2000ms into the restarted window
  clock = 28_000;
  assert.equal(step(100), true); // 6000ms unchanged since the restart
});

test('the mtime moving restarts the stale observation, the same as a heartbeat tick', () => {
  const staleAfterMs = 6_000;
  const pollMs = 2_000;
  let observation = null;
  let clock = 0;
  const step = (mtime) => {
    const result = browserLock.forTesting.stepStaleObservation(
      observation,
      { pid: 1 },
      mtime,
      () => clock,
      () => true,
      staleAfterMs,
      pollMs,
    );
    observation = result.observation;
    return result.stale;
  };
  assert.equal(step(100), false);
  clock = 4_000;
  assert.equal(step(100), false); // 4000ms unchanged, short of the 6000ms stale age
  clock = 5_000;
  assert.equal(step(200), false); // the mtime moved: a heartbeat tick, so the window restarts
  clock = 10_000;
  assert.equal(step(200), false); // only 5000ms unchanged since the restart
  clock = 11_000;
  assert.equal(step(200), true); // 6000ms unchanged since the restart
});

test('a dead or unparseable owner is stale at once, without any observation', () => {
  assert.equal(
    browserLock.forTesting.stepStaleObservation(
      null,
      null,
      100,
      () => 0,
      () => true,
      6_000,
      2_000,
    ).stale,
    true,
  );
  assert.equal(
    browserLock.forTesting.stepStaleObservation(
      null,
      { pid: 1 },
      100,
      () => 0,
      () => false,
      6_000,
      2_000,
    ).stale,
    true,
  );
});

test('a lock held by a live process within the stale age is not taken over', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 1401, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  try {
    let polls = 0;
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 1402,
      staleAfterMs: 3 * 60_000,
      isProcessAlive: (pid) => pid === 1401,
      waitForPoll: async () => {
        polls++;
        fs.rmSync(lockPath, { force: true });
      },
    });
    assert.equal(polls, 1);
    lock.release();
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a browser lock wait times out on a deadline instead of waiting forever', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 1501, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  let clock = 0;
  try {
    await assert.rejects(
      browserLock.acquireBrowserLock({
        lockPath,
        pid: 1502,
        deadlineMs: 1_000,
        isProcessAlive: () => true,
        monotonicNow: () => clock,
        waitForPoll: async (milliseconds) => {
          clock += milliseconds;
        },
      }),
      /Timed out waiting for the browser test lock/,
    );
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a cancelled browser lock wait rejects and leaves the queue', async () => {
  const lockPath = lockFixture();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 1551, cwd: '/repo/worktree-a', startedAt: 'earlier' }));
  const controller = new AbortController();
  try {
    await assert.rejects(
      browserLock.acquireBrowserLock({
        lockPath,
        pid: 1552,
        isProcessAlive: () => true,
        signal: controller.signal,
        waitForPoll: async () => controller.abort(),
      }),
      (error) => error.code === 'ARC_LOCK_CANCELLED',
    );
    assert.deepEqual(fs.readdirSync(`${lockPath}.queue`), []);
    assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, 1551);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('release never throws, even when the lock file cannot be read', async () => {
  const lockPath = lockFixture();
  try {
    const lock = await browserLock.acquireBrowserLock({ lockPath, pid: 1601 });
    fs.rmSync(lockPath, { force: true });
    fs.mkdirSync(lockPath); // A directory in the lock's place makes a read throw a non-ENOENT error.
    assert.doesNotThrow(() => lock.release());
    assert.equal(lock.release(), false);
  } finally {
    fs.rmSync(lockPath, { recursive: true, force: true });
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('a retire that cannot rename the lock reports not-retired instead of throwing', () => {
  const lockPath = lockFixture();
  const staleText = JSON.stringify({ pid: 1701, cwd: '/repo/worktree-a', startedAt: 'earlier' });
  fs.writeFileSync(lockPath, staleText);
  const rename = () => {
    const error = new Error('resource busy or locked');
    error.code = 'EBUSY';
    throw error;
  };
  try {
    assert.equal(browserLock.forTesting.retireStaleLock(lockPath, staleText, 1702, { rename }), 'busy');
    assert.equal(fs.existsSync(lockPath), true);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('forwarding a signal kills the child, releases the lock only after it closes, and exits 128+signo', async () => {
  const { EventEmitter } = require('node:events');
  const processEmitter = new EventEmitter();
  const child = new EventEmitter();
  const killed = [];
  const released = [];
  const exitCodes = [];
  child.kill = () => killed.push('kill');
  const lock = { release: () => released.push('release') };
  const baseline = processEmitter.listenerCount('SIGINT');
  processEmitter.exit = (code) => exitCodes.push(code);
  const detach = browserLock.forwardSignalToChildAndRelease(child, lock, {
    processEmitter,
    killTree: (target, signal) => killed.push(signal),
  });
  processEmitter.emit('SIGINT');
  assert.deepEqual(killed, ['SIGINT']);
  assert.deepEqual(released, []);
  child.emit('close');
  assert.deepEqual(released, ['release']);
  assert.deepEqual(exitCodes, [130]);
  detach();
  assert.equal(processEmitter.listenerCount('SIGINT'), baseline);
});

test('a run killed while it waits for a lock leaves no queue ticket', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  // Alone, the queue handler exits. With forwarding, the exit waits for the child to close.
  // Two waits in one process exit once.
  for (const setup of ['alone', 'forwarding', 'two waits']) {
    const lockPath = lockFixture();
    const queue = `${lockPath}.queue`;
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 1701, cwd: '/holder' }));
    const processEmitter = new EventEmitter();
    const exits = [];
    processEmitter.exit = (code) => {
      exits.push(code);
      processEmitter.emit('exit', code);
    };
    const child = new EventEmitter();
    const detach =
      setup === 'forwarding'
        ? browserLock.forwardSignalToChildAndRelease(child, null, {
            processEmitter,
            killTree: () => {},
            scheduleFallback: () => null,
            cancelFallback: () => {},
          })
        : () => {};
    let polls = 0;
    for (const pid of setup === 'two waits' ? [1702, 1703] : [1702])
      browserLock.acquireBrowserLock({
        lockPath,
        pid,
        processEmitter,
        isProcessAlive: () => true,
        waitForPoll: () => {
          polls++;
          return new Promise(() => {});
        },
      });
    const waits = setup === 'two waits' ? 2 : 1;
    try {
      await vi.waitFor(() => assert.equal(polls, waits));
      assert.equal(fs.existsSync(queue) && fs.readdirSync(queue).length, waits, setup);
      processEmitter.emit('SIGINT');
      child.emit('close');
      assert.deepEqual(exits, [130], setup);
      assert.deepEqual(fs.readdirSync(queue), [], setup);
    } finally {
      detach();
      fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
    }
  }
});

test('a waiter passes a living older ticket only after watching it go unrefreshed for the stale age', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const lockPath = lockFixture();
  const queue = `${lockPath}.queue`;
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 1801, cwd: '/holder' }));
  let olderPolls = 0;
  // The older waiter's process lives on, but its waiter stops refreshing its ticket.
  browserLock.acquireBrowserLock({
    lockPath,
    pid: 1802,
    now: () => 1_000,
    processEmitter: new EventEmitter(),
    isProcessAlive: () => true,
    waitForPoll: () => {
      olderPolls++;
      return new Promise(() => {});
    },
  });
  let clock = 0;
  const gaps = [];
  try {
    await vi.waitFor(() => assert.equal(olderPolls, 1));
    fs.rmSync(lockPath);
    // The first gap is a machine sleep longer than the stale age. It restarts the observation instead of ending it.
    const waits = [600_000, 2_000, 2_000, 2_000];
    const lock = await browserLock.acquireBrowserLock({
      lockPath,
      pid: 1803,
      now: () => 2_000 + clock,
      monotonicNow: () => clock,
      processEmitter: new EventEmitter(),
      isProcessAlive: () => true,
      pollMs: 2_000,
      staleAfterMs: 6_000,
      waitForPoll: async () => {
        assert.ok(waits.length, 'The younger waiter must pass the unrefreshed ticket after the stale age.');
        const gap = waits.shift();
        gaps.push(gap);
        clock += gap;
      },
    });
    assert.deepEqual(gaps, [600_000, 2_000, 2_000, 2_000]);
    assert.equal(readLockOwner(lockPath).pid, 1803);
    assert.deepEqual(fs.readdirSync(queue), []);
    lock.release();
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('signal forwarding without a lock retains child shutdown and mapped exits', () => {
  for (const [signal, expected] of [
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ]) {
    for (const fallback of [false, true]) {
      const processEmitter = new EventEmitter();
      const child = new EventEmitter();
      const killed = [];
      const exited = [];
      const cancelled = [];
      const events = [];
      let scheduled;
      processEmitter.exit = (code) => exited.push(code);
      const detach = browserLock.forwardSignalToChildAndRelease(child, null, {
        processEmitter,
        killTree: (target, receivedSignal) => {
          assert.equal(target, child);
          killed.push(receivedSignal);
        },
        scheduleFallback: (callback, milliseconds) => {
          assert.equal(milliseconds, 1_000);
          scheduled = callback;
          return 'fallback';
        },
        cancelFallback: (timer) => cancelled.push(timer),
        observation: { event: (...event) => events.push(event) },
      });
      try {
        processEmitter.emit(signal);
        processEmitter.emit(signal);
        assert.deepEqual(killed, [signal]);
        assert.deepEqual(exited, []);
        assert.deepEqual(events[0], ['run', 'cancellation', { signal }]);
        if (fallback) {
          scheduled();
          assert.deepEqual(events[1], ['cleanup', 'shutdown-fallback', { signal, childClosed: false }]);
          assert.deepEqual(cancelled, []);
          assert.deepEqual(killed, [signal, 'SIGKILL']);
          assert.deepEqual(exited, []);
          child.emit('close');
        } else {
          child.emit('close');
          assert.deepEqual(cancelled, ['fallback']);
        }
        assert.deepEqual(exited, [expected]);
      } finally {
        detach();
      }
      assert.equal(processEmitter.listenerCount(signal), 0);
    }
  }
});

test('nested cancellation escalates owned Windows trees and Unix groups before releasing resources', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const emitter = new EventEmitter();
    const child = new EventEmitter();
    child.pid = 73;
    child.arcProcessGroup = platform !== 'win32';
    const order = [];
    let deadline;
    emitter.exit = (code) => order.push(['exit', code]);
    const detach = browserLock.forwardSignalToChildAndRelease(
      child,
      { release: () => order.push(['release']) },
      {
        processEmitter: emitter,
        killTree: (target, signal) =>
          browserLock.forTesting.killProcessTree(target, signal, {
            platform,
            killGroup: (pid, sent) => order.push(['group', pid, sent]),
            killWindowsTree: (pid) => {
              order.push(['tree', pid]);
              return true;
            },
          }),
        scheduleFallback: (fn) => {
          deadline = fn;
          return 'deadline';
        },
        cancelFallback: () => {},
      },
    );
    try {
      emitter.emit('SIGTERM');
      deadline();
      assert.ok(order.every(([event]) => event !== 'release' && event !== 'exit'));
      child.emit('close');
      assert.deepEqual(
        order,
        platform === 'win32'
          ? [['tree', 73], ['tree', 73], ['release'], ['exit', 143]]
          : [['group', -73, 'SIGTERM'], ['group', -73, 'SIGKILL'], ['release'], ['exit', 143]],
      );
    } finally {
      detach();
    }
  }
});

test('a closed Unix group leader cannot leave nested workers behind', () => {
  for (const platform of ['darwin', 'linux']) {
    const emitter = new EventEmitter();
    const child = new EventEmitter();
    child.pid = 74;
    child.arcProcessGroup = true;
    const order = [];
    emitter.exit = (code) => order.push(['exit', code]);
    const detach = browserLock.forwardSignalToChildAndRelease(
      child,
      { release: () => order.push(['release']) },
      {
        processEmitter: emitter,
        killTree: (target, signal) =>
          browserLock.forTesting.killProcessTree(target, signal, {
            platform,
            killGroup: (pid, sent) => order.push([pid, sent]),
          }),
        scheduleFallback: () => 1,
        cancelFallback: () => {},
      },
    );
    try {
      emitter.emit('SIGTERM');
      child.emit('close');
      assert.deepEqual(order, [[-74, 'SIGTERM'], [-74, 'SIGKILL'], ['release'], ['exit', 143]]);
    } finally {
      detach();
    }
  }
});

test('asynchronous Node timing accounts for every required phase', async () => {
  const root = fixture();
  const timing = timingFixture();
  try {
    assert.equal(
      await runner.runNodeLane([], {
        testRoot: root,
        observationFactory: () => timing.observation,
        spawn: () => ({ status: 0 }),
      }),
      0,
    );
    assert.equal(timing.events.at(-1).complete, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the browser lane fails without a browser and releases the lock after detection', async () => {
  const root = fixture();
  const order = [];
  try {
    const status = await runner.runBrowserLane([], {
      testRoot: root,
      detectBrowser: async () => {
        order.push('detected');
        return null;
      },
      acquireLock: async () => {
        order.push('acquired');
        return {
          release: () => {
            order.push('released');
            return true;
          },
        };
      },
      spawn: () => {
        throw new Error('must not spawn when no browser is found');
      },
    });
    assert.equal(status, 1);
    assert.deepEqual(order, ['acquired', 'detected', 'released']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a non-zero vitest status still releases the lock and keeps the status', async () => {
  const root = fixture();
  const released = [];
  try {
    const status = await runner.runBrowserLane([], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      acquireLock: async () => ({
        release: () => {
          released.push('released');
          return true;
        },
      }),
      spawn: () => ({ status: 7 }),
    });
    assert.equal(status, 7);
    assert.deepEqual(released, ['released']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a spawn error still releases the lock and reports a failing status', async () => {
  const root = fixture();
  const released = [];
  try {
    const status = await runner.runBrowserLane([], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      acquireLock: async () => ({
        release: () => {
          released.push('released');
          return true;
        },
      }),
      spawn: () => ({ error: new Error('spawn EPERM') }),
    });
    assert.equal(status, 1);
    assert.deepEqual(released, ['released']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('two concurrent takeovers of the same stale lock yield exactly one holder', () => {
  const lockPath = lockFixture();
  const staleText = JSON.stringify({ pid: 909, cwd: '/repo/worktree-a', startedAt: 'earlier' });
  fs.writeFileSync(lockPath, staleText);
  try {
    // The first racer reads the stale content and wins the rename: it discards what it read
    // and the path is free.
    assert.equal(browserLock.forTesting.retireStaleLock(lockPath, staleText, 910), 'retired');
    assert.equal(fs.existsSync(lockPath), false);

    // It recreates the lock with its own record, the way acquireBrowserLock does next.
    const freshText = JSON.stringify({ pid: 910, cwd: '/repo/worktree-b', startedAt: 'now' });
    fs.writeFileSync(lockPath, freshText, { flag: 'wx' });

    // The second racer still holds the stale content it read before the first racer acted, and
    // only now gets to its own rename. It must not discard the fresh lock.
    assert.equal(browserLock.forTesting.retireStaleLock(lockPath, staleText, 911), 'taken');
    assert.equal(fs.readFileSync(lockPath, 'utf8'), freshText);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('an EPERM restore falls back to an exclusive create instead of a rename that could overwrite a fresh lock', () => {
  const lockPath = lockFixture();
  const staleText = JSON.stringify({ pid: 909, cwd: '/repo/worktree-a', startedAt: 'earlier' });
  const takenByMistake = JSON.stringify({ pid: 910, cwd: '/repo/worktree-b', startedAt: 'now' });
  const thirdRunText = JSON.stringify({ pid: 911, cwd: '/repo/worktree-c', startedAt: 'now' });
  fs.writeFileSync(lockPath, takenByMistake); // A racer's rename lands after this replaced the stale content it meant to take.
  // Simulates a third run publishing its own lock at lockPath in the window between this
  // racer's rename and its restore attempt, then fails the link the way a filesystem without
  // hard-link support does.
  const linkThrowsEPERM = () => {
    fs.writeFileSync(lockPath, thirdRunText, { flag: 'wx' });
    const error = new Error('operation not permitted');
    error.code = 'EPERM';
    throw error;
  };
  try {
    assert.equal(browserLock.forTesting.retireStaleLock(lockPath, staleText, 912, { link: linkThrowsEPERM }), 'taken');
    // The third run's lock, published during the restore attempt, must survive: an exclusive
    // create fails against it instead of a rename silently replacing it.
    assert.equal(fs.readFileSync(lockPath, 'utf8'), thirdRunText);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('an EPERM restore fallback puts a mis-retired lock back when nothing else has claimed the path', () => {
  const lockPath = lockFixture();
  const staleText = JSON.stringify({ pid: 920, cwd: '/repo/worktree-a', startedAt: 'earlier' });
  const freshText = JSON.stringify({ pid: 921, cwd: '/repo/worktree-b', startedAt: 'now' });
  // The rename below captures freshText instead of staleText, the same as a racer whose rename
  // lands just after a fresh lock replaced the stale one it meant to take.
  fs.writeFileSync(lockPath, freshText);
  const linkThrowsEPERM = () => {
    const error = new Error('operation not permitted');
    error.code = 'EPERM';
    throw error;
  };
  try {
    assert.equal(browserLock.forTesting.retireStaleLock(lockPath, staleText, 922, { link: linkThrowsEPERM }), 'taken');
    assert.equal(fs.readFileSync(lockPath, 'utf8'), freshText);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('release removes only a lock this process still owns', async () => {
  const lockPath = lockFixture();
  try {
    const lock = await browserLock.acquireBrowserLock({ lockPath, pid: 1010 });
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 1011, cwd: '/repo/worktree-c', startedAt: 'later' }));
    assert.equal(lock.release(), false);
    assert.equal(readLockOwner(lockPath).pid, 1011);
  } finally {
    fs.rmSync(path.dirname(lockPath), { recursive: true, force: true });
  }
});

test('the browser lane acquires and releases the machine-wide lock around the spawn', async () => {
  const root = fixture();
  const acquired = [];
  try {
    const status = await runner.runBrowserLane([], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      spawn: () => {
        acquired.push('spawned');
        return { status: 0 };
      },
      acquireLock: async (options) => {
        acquired.push('acquired');
        assert.equal(options.cwd, root);
        return {
          release() {
            acquired.push('released');
            return true;
          },
        };
      },
    });
    assert.equal(status, 0);
    assert.deepEqual(acquired, ['acquired', 'spawned', 'released']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('discovers nested browser tests and keeps the lanes disjoint', () => {
  const root = fixture();
  try {
    const files = runner.discoverTestFiles(path.join(root, 'src'), root);
    assert.deepEqual(files, [
      'src/chrome.browser.test.ts',
      'src/panel.layout.rail.test.ts',
      'src/panel.layout.test.ts',
      'src/store.test.ts',
      'src/webview/integration.browser.test.ts',
      'src/webview/panel.test.ts',
    ]);
    const node = runner.selectTestFiles(files, 'node');
    const browser = runner.selectTestFiles(files, 'browser');
    const full = runner.selectTestFiles(files, 'full');
    assert.deepEqual(browser, [
      'src/chrome.browser.test.ts',
      'src/panel.layout.rail.test.ts',
      'src/panel.layout.test.ts',
      'src/webview/integration.browser.test.ts',
    ]);
    assert.deepEqual(node, ['src/store.test.ts', 'src/webview/panel.test.ts']);
    assert.deepEqual([...node, ...browser].sort(), full);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rejects an invalid mode without starting Node', () => {
  const root = fixture();
  const errors = [];
  const original = console.error;
  console.error = (message) => errors.push(message);
  try {
    assert.equal(
      runner.runTestMode('slow', [], {
        testRoot: root,
        spawn: () => {
          throw new Error('must not run');
        },
      }),
      1,
    );
    assert.deepEqual(errors, ['Unknown test mode "slow". Expected full, node, or browser.']);
  } finally {
    console.error = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the command-line entry point rejects an invalid mode', SUBPROCESS, () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'extension', 'test.mjs'), 'slow'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown test mode "slow"\. Expected full, node, or browser\./);
});

test('forwards Vitest flags with the node lane worker cap and returns the child status', () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '');
  const root = fixture();
  let command;
  let args;
  let options;
  try {
    assert.equal(
      runner.runTestMode('node', ['--testNamePattern', 'saved state'], {
        testRoot: root,
        spawn: (receivedCommand, receivedArgs, receivedOptions) => {
          command = receivedCommand;
          args = receivedArgs;
          options = receivedOptions;
          return { status: 23 };
        },
      }),
      23,
    );
    assert.equal(command, process.execPath);
    assert.deepEqual(args, [
      path.join(root, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      '--fileParallelism',
      '--maxWorkers=4',
      'src/store.test.ts',
      'src/webview/panel.test.ts',
      '--testNamePattern',
      'saved state',
    ]);
    assert.deepEqual(options, { cwd: root, stdio: 'inherit' });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a caller cannot raise a lane above four Vitest workers', () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '8');
  const root = fixture();
  const logs = [];
  vi.spyOn(console, 'log').mockImplementation((line) => logs.push(line));
  const runs = [];
  const spawn = (_command, args, options) => {
    runs.push({ args, env: options.env });
    return { status: 0 };
  };
  try {
    for (const extra of [['--maxWorkers=8'], ['--maxWorkers', '8'], ['--max-workers=16'], []])
      assert.equal(runner.runTestMode('node', extra, { testRoot: root, spawn }), 0);
    for (const { args, env } of runs) {
      const text = args.join(' ');
      assert.deepEqual(
        text.match(/--max-?[wW]orkers[= ]\S+/g).map((flag) => flag.slice(-1)),
        ['4'],
        text,
      );
      assert.equal(env.VITEST_MAX_WORKERS, '4');
    }
    assert.deepEqual(
      machineLoad.clampWorkerArgs(
        ['--maxWorkers=50%', '--maxWorkers=10%', '--maxWorkers=8.0', '--maxWorkers=1e1', '--maxWorkers=2.5'],
        { cores: 32, log: () => {} },
      ),
      ['--maxWorkers=4', '--maxWorkers=10%', '--maxWorkers=4', '--maxWorkers=4', '--maxWorkers=2.5'],
    );
    assert.ok(logs.some((line) => /instead of --maxWorkers 8/.test(line)));
    assert.ok(logs.some((line) => /instead of VITEST_MAX_WORKERS=8/.test(line)));
    vi.stubEnv('VITEST_MAX_WORKERS', '2');
    runs.length = 0;
    assert.equal(runner.runTestMode('node', ['--maxWorkers=3'], { testRoot: root, spawn }), 0);
    assert.ok(runs[0].args.includes('--maxWorkers=3'));
    assert.equal(runs[0].env, undefined);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('free memory reads the platform source on Windows, macOS, and Linux', () => {
  const read = (platform, sources) =>
    machineLoad.freeMemoryBytes({
      platform,
      readText: () => sources.meminfo ?? assert.fail('Only Linux reads /proc/meminfo.'),
      run: () => sources.vmStat ?? assert.fail('Only macOS runs vm_stat.'),
      osFree: () => 123,
    });
  const meminfo = [
    'MemTotal:       32000000 kB',
    'MemFree:          100000 kB',
    'MemAvailable:    7000000 kB',
    '',
  ].join('\n');
  assert.equal(read('linux', { meminfo }), 7000000 * 1024);
  assert.equal(read('linux', { meminfo: 'MemFree: 1 kB\n' }), 123);
  const vmStat = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                               1000.',
    'Pages active:                             9000.',
    'Pages inactive:                           2000.',
    'Pages speculative:                         300.',
    'Pages purgeable:                           500.',
  ].join('\n');
  assert.equal(read('darwin', { vmStat }), 3300 * 16384);
  assert.equal(read('darwin', { vmStat: 'vm_stat: unexpected output' }), 123);
  assert.equal(read('win32', {}), 123);
  assert.equal(
    machineLoad.freeMemoryBytes({
      platform: 'darwin',
      run: () => {
        throw Error('vm_stat is missing');
      },
      osFree: () => 456,
    }),
    456,
  );
});

test('the standalone and full browser invocations use four workers', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '');
  const root = fixture();
  const args = [];
  const acquireLock = async () => ({ release: () => true });
  try {
    const standaloneStatus = await runner.runBrowserLane([], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      acquireLock,
      spawn: (_command, receivedArgs) => {
        args.push(receivedArgs);
        return { status: 0 };
      },
    });
    assert.equal(standaloneStatus, 0);
    const status = await runner.runFull(['--testNamePattern', 'saved state'], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      acquireLock,
      spawn: (_command, receivedArgs) => {
        args.push(receivedArgs);
        return { status: 0 };
      },
    });
    assert.equal(status, 0);
    assert.equal(args.length, 3);
    assert.deepEqual(args[0].slice(2, 4), ['--fileParallelism', '--maxWorkers=4']);
    assert.deepEqual(args[1].slice(2, 4), ['--fileParallelism', '--maxWorkers=4']);
    assert.deepEqual(args[2].slice(2, 4), ['--fileParallelism', '--maxWorkers=4']);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a named file narrows the node lane instead of running every node test', () => {
  const root = fixture();
  let args;
  try {
    assert.equal(
      runner.runTestMode('node', ['src/store.test.ts'], {
        testRoot: root,
        spawn: (_command, receivedArgs) => {
          args = receivedArgs;
          return { status: 0 };
        },
      }),
      0,
    );
    const testFileArgs = args.filter((arg) => arg.endsWith('.test.ts'));
    assert.deepEqual(testFileArgs, ['src/store.test.ts']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a named file narrows the browser lane instead of running every browser test', async () => {
  const root = fixture();
  let args;
  try {
    const status = await runner.runBrowserLane(['src/chrome.browser.test.ts'], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      acquireLock: async () => ({ release: () => true }),
      spawn: (_command, receivedArgs) => {
        args = receivedArgs;
        return { status: 0 };
      },
    });
    assert.equal(status, 0);
    const testFileArgs = args.filter((arg) => arg.endsWith('.test.ts'));
    assert.deepEqual(testFileArgs, ['src/chrome.browser.test.ts']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a file that does not belong to the lane fails clearly instead of running the whole lane', () => {
  const root = fixture();
  const errors = [];
  const original = console.error;
  console.error = (message) => errors.push(message);
  try {
    assert.equal(
      runner.runTestMode('node', ['src/chrome.browser.test.ts'], {
        testRoot: root,
        spawn: () => {
          throw new Error('must not run');
        },
      }),
      1,
    );
    assert.deepEqual(errors, [
      '"src/chrome.browser.test.ts" is not a node lane test file. Run without file arguments to run the whole lane.',
    ]);
  } finally {
    console.error = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a file argument after a boolean flag still narrows the lane instead of running in full', async () => {
  const root = fixture();
  let args;
  try {
    const status = await runner.runBrowserLane(['--update', 'src/chrome.browser.test.ts'], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      acquireLock: async () => ({ release: () => true }),
      spawn: (_command, receivedArgs) => {
        args = receivedArgs;
        return { status: 0 };
      },
    });
    assert.equal(status, 0);
    const testFileArgs = args.filter((arg) => arg.endsWith('.test.ts'));
    assert.deepEqual(testFileArgs, ['src/chrome.browser.test.ts']);
    // --update takes an optional value, so Vitest's own CLI parser reads a following
    // positional as that value unless nothing follows the flag. Placing the file first keeps
    // it out of --update's reach the same way it stays out of ours.
    assert.ok(args.indexOf('src/chrome.browser.test.ts') < args.indexOf('--update'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('full mode gives each lane only its own named file instead of failing the other lane', async () => {
  const root = fixture();
  const calls = [];
  try {
    const status = await runner.runFull(['src/panel.layout.test.ts'], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      acquireLock: async () => ({ release: () => true }),
      spawn: (_command, receivedArgs) => {
        calls.push(receivedArgs);
        return { status: 0 };
      },
    });
    assert.equal(status, 0);
    assert.equal(calls.length, 1);
    const testFileArgs = calls[0].filter((arg) => arg.endsWith('.test.ts'));
    assert.deepEqual(testFileArgs, ['src/panel.layout.test.ts']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('full mode fails with a clear error naming a file that matches no test in either lane', async () => {
  const root = fixture();
  const errors = [];
  const original = console.error;
  console.error = (message) => errors.push(message);
  try {
    const status = await runner.runFull(['src/missing.test.ts'], {
      testRoot: root,
      detectBrowser: async () => 'msedge',
      spawn: () => {
        throw new Error('must not run');
      },
    });
    assert.equal(status, 1);
    assert.deepEqual(errors, ['No test file matches "src/missing.test.ts".']);
  } finally {
    console.error = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('full mode fails when no browser is available even when Node tests pass', async () => {
  const root = fixture();
  const logs = [];
  const original = console.error;
  console.error = (message) => logs.push(message);
  try {
    const status = await runner.runFull([], {
      testRoot: root,
      detectBrowser: async () => null,
      acquireLock: async () => ({ release: () => true }),
      spawn: (_command, receivedArgs) => {
        if (!receivedArgs.includes('src/store.test.ts')) {
          throw new Error('must not run the browser lane');
        }
        return { status: 0 };
      },
    });
    assert.equal(status, 1);
    assert.ok(logs.includes('Browser tests cannot run: no supported browser is available.'));
  } finally {
    console.error = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a known value flag keeps its following positional token out of file selection', () => {
  const root = fixture();
  try {
    for (const [flag, value] of [
      ['--testNamePattern', 'foo.test.ts'],
      ['--dir', 'src'],
    ]) {
      let args;
      assert.equal(
        runner.runTestMode('node', [flag, value], {
          testRoot: root,
          spawn: (_command, receivedArgs) => {
            args = receivedArgs;
            return { status: 0 };
          },
        }),
        0,
      );
      assert.deepEqual(args.slice(-2), [flag, value]);
      assert.deepEqual(
        args.filter((arg) => arg.endsWith('.test.ts') && arg !== value),
        ['src/store.test.ts', 'src/webview/panel.test.ts'],
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Extracts a balanced object body while skipping quoted text and escaped characters.
function sliceBalancedBraces(source, openIndex, chunkPath) {
  if (source[openIndex] !== '{') {
    throw new Error(`expected "{" at offset ${openIndex} of ${chunkPath}`);
  }
  let depth = 0;
  let inString = null;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(openIndex + 1, i);
    }
  }
  throw new Error(`the "{" at offset ${openIndex} of ${chunkPath} never closes`);
}

function splitTopLevelEntries(body, chunkPath) {
  const entries = [];
  let i = 0;
  const n = body.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(body[i])) i++;
    if (i >= n) break;
    const keyMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(body.slice(i));
    if (!keyMatch) {
      throw new Error(`could not read a key at offset ${i} of cliOptionsConfig in ${chunkPath}`);
    }
    const key = keyMatch[0];
    i += key.length;
    while (i < n && /\s/.test(body[i])) i++;
    if (body[i] !== ':') {
      throw new Error(`expected ":" after key "${key}" of cliOptionsConfig in ${chunkPath}`);
    }
    i++;
    while (i < n && /\s/.test(body[i])) i++;
    if (body.startsWith('null', i) && !/[A-Za-z0-9_$]/.test(body[i + 4] ?? '')) {
      entries.push([key, null]);
      i += 4;
      continue;
    }
    if (body[i] === '{') {
      const start = i;
      let depth = 0;
      let inString = null;
      for (; i < n; i++) {
        const ch = body[i];
        if (inString) {
          if (ch === '\\') {
            i++;
            continue;
          }
          if (ch === inString) inString = null;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
          inString = ch;
          continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      if (depth !== 0) {
        throw new Error(`the object for key "${key}" of cliOptionsConfig in ${chunkPath} never closes`);
      }
      entries.push([key, body.slice(start, i)]);
      continue;
    }
    throw new Error(`key "${key}" of cliOptionsConfig in ${chunkPath} has an unexpected value shape`);
  }
  return entries;
}

// Read required-value flags and their aliases from Vitest's CLI option table.
// Skip nested subcommands so their options do not enter VALUE_FLAGS.
function extractRequiredValueFlags(source, chunkPath) {
  const marker = 'const cliOptionsConfig = {';
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error(`could not find "${marker}" in ${chunkPath}`);
  }
  const body = sliceBalancedBraces(source, markerIndex + marker.length - 1, chunkPath);
  const entries = splitTopLevelEntries(body, chunkPath);
  const flags = new Set();
  for (const [key, value] of entries) {
    if (value === null) continue;
    const ownFields = value.includes('subcommands:') ? value.slice(0, value.indexOf('subcommands:')) : value;
    const argumentMatch = /argument:\s*"([^"]*)"/.exec(ownFields);
    if (!argumentMatch || !/^<.*>$/.test(argumentMatch[1])) continue;
    flags.add(`--${key}`);
    const shorthandMatch = /shorthand:\s*"([^"]*)"/.exec(ownFields);
    if (shorthandMatch) flags.add(`-${shorthandMatch[1]}`);
    const aliasMatch = /alias:\s*"([^"]*)"/.exec(ownFields);
    if (aliasMatch) flags.add(`--${aliasMatch[1]}`);
  }
  if (flags.size < 10) {
    throw new Error(
      `parsed only ${flags.size} required-value flags out of ${chunkPath}; its cliOptionsConfig shape may have changed`,
    );
  }
  return flags;
}

function findVitestCacChunk() {
  const searched = [];
  const candidateDirs = [];
  try {
    const vitestPkg = require.resolve('vitest/package.json', { paths: [path.join(__dirname, '..', 'extension')] });
    candidateDirs.push(path.join(path.dirname(vitestPkg), 'dist', 'chunks'));
  } catch {
    // Falls through to the fixed extension/node_modules layout below.
  }
  candidateDirs.push(path.join(__dirname, '..', 'extension', 'node_modules', 'vitest', 'dist', 'chunks'));
  for (const dir of candidateDirs) {
    searched.push(dir);
    if (!fs.existsSync(dir)) continue;
    const match = fs.readdirSync(dir).find((name) => /^cac.*\.js$/.test(name));
    if (match) return path.join(dir, match);
  }
  throw new Error(`could not find a Vitest "cac*.js" chunk. Looked in: ${searched.join(', ')}`);
}

test('VALUE_FLAGS matches every required-value flag in the installed Vitest CLI table', () => {
  const chunkPath = findVitestCacChunk();
  const source = fs.readFileSync(chunkPath, 'utf8');
  const installed = extractRequiredValueFlags(source, chunkPath);
  const missing = [...installed].filter((flag) => !runner.VALUE_FLAGS.has(flag)).sort();
  const extra = [...runner.VALUE_FLAGS].filter((flag) => !installed.has(flag)).sort();
  assert.deepEqual(
    { missing, extra },
    { missing: [], extra: [] },
    `VALUE_FLAGS in extension/test.mjs drifted from ${chunkPath}. Missing: ${JSON.stringify(missing)}. Extra: ${JSON.stringify(extra)}.`,
  );
});

test('full mode stops after a signalled Node child in whole and named selections', async () => {
  const root = fixture();
  try {
    for (const files of [[], ['src/store.test.ts', 'src/chrome.browser.test.ts']]) {
      let browserCalls = 0;
      const child = new EventEmitter();
      const pending = runner.runFull(files, {
        testRoot: root,
        asyncNode: true,
        spawn: () => child,
        detectBrowser: async () => {
          browserCalls++;
          assert.fail('Signalled Node child must not start browser detection.');
        },
      });
      child.emit('close', null, 'SIGTERM');
      assert.equal(await pending, 1);
      assert.equal(browserCalls, 0);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
