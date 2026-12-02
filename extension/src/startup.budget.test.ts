// @module-tag subprocess
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import type { Worker } from 'node:worker_threads';
import { beforeAll, test, vi } from 'vitest';
import {
  initializeBudgetHost,
  workspace,
  replaceWorkspace,
  modules,
  paddedRoot,
  paddedRootPath,
  serializedBytes,
  ROOT_BYTES,
  workerTemporaryEnvironment,
  counts,
  difference,
  outsideBudget,
  activate,
  CHECKPOINT_WAIT_MS,
  BUDGET_FILE,
  hostFieldBytes,
  hostBytesGrowth,
  updateHostBytesRows,
  outsideHostBytes,
  HOST_BYTES_FLOOR,
  HOST_OBJECTS,
  HOST_OBJECTS_MARGIN,
} from '../test/budgethostfixture.ts';
import type { Counts, HostBytesRow, HostSample } from '../test/budgethostfixture.ts';
import { tempDir } from './temproot.ts';

beforeAll(() => initializeBudgetHost());

test('a temporary root takes one serialized byte length on each platform', () => {
  const branches = [
    { paths: path.win32, base: 'C:\\Temp\\run' },
    { paths: path.posix, base: '/private/var/folders/run' },
    { paths: path.posix, base: '/tmp/run' },
  ];
  for (const { paths, base } of branches)
    for (const real of [base, `${base}é漢`, paths.join(base, 'deeper', 'still')])
      assert.equal(serializedBytes(paddedRootPath(real, paths)), ROOT_BYTES, real);
});

test('the worker stops its receipt walk at the real temporary directory on macOS', async () => {
  const { safeDispatchPath } = await import('./dispatchreceipts.ts');
  const unresolved = '/var/folders/ab/T';
  const resolved = `/private${unresolved}`;
  const environment = workerTemporaryEnvironment(unresolved, (file) => (file === unresolved ? resolved : file));
  const saved = Object.keys(environment).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, environment);
  try {
    // The walk makes no file check at its boundary, so it returns for a path that exists on no host.
    assert.doesNotThrow(() => safeDispatchPath(resolved, 'darwin'));
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('each step of the session list script stays within its recorded counts', async () => {
  const { normalizeFsPath, POLL_BACKSTOP_WALK_MS, BUDGET_CLOCK } = modules;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(BUDGET_CLOCK);
  const intervals: Array<() => void> = [];
  const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void) => {
    intervals.push(callback);
    return 0;
  }) as typeof setInterval);
  const measured: Record<string, Counts> = {};
  let active = activate({ stubReadPasses: true });
  let before: Counts = {};
  const step = async (name: string, act: () => void | Promise<void>) => {
    await act();
    await active.settle();
    const after = counts(active.provider.performanceCounters, active.posts);
    measured[name] = difference(after, before);
    before = after;
  };
  const watcherEvent = (file: string) => {
    active.provider.pendingWatch.noteFileEvent(path.dirname(file), path.basename(file), 'change', normalizeFsPath);
    active.provider.runPendingWatch({ cause: 'quiet', firstAt: 0, lastAt: 0, firedAt: 0 });
  };
  try {
    await step('cold start', () => void active.receive({ type: 'ready' }));
    // Only the host's own checkpoint writes the cache here. A host that stops after a checkpoint keeps what that checkpoint saved.
    await step('automatic save', async () => {
      const child = workspace.children[3];
      workspace.growSource(child, Date.now());
      watcherEvent(child.file);
      await active.settle();
      vi.advanceTimersByTime(CHECKPOINT_WAIT_MS);
    });
    assert.ok(fs.existsSync(workspace.derivedCacheFile), 'the automatic save never wrote the derived cache');
    // A grown parent that the panel selects takes a prompt scan and changes nothing else that the cache saves. The warm start
    // finds that scan only if the scan marked the cache dirty before this second save.
    await step('prompt scan save', async () => {
      const parent = workspace.parents[20];
      workspace.growSource(parent, Date.now());
      void active.receive({ type: 'showSession', session: parent.sessionId });
      await active.settle();
      vi.advanceTimersByTime(CHECKPOINT_WAIT_MS);
    });
    active.provider.writeDerivedCache = () => true;
    active.provider.dispose();
    active.worker.stop();
    intervals.length = 0;
    active = activate({ stubReadPasses: false });
    before = {};
    await step('warm start', () => void active.receive({ type: 'ready' }));
    const completionPosts = active.recordPosts();
    await step('completion', () => {
      workspace.completeRunningRollout(Date.now());
      watcherEvent(workspace.runningRollout.file);
    });
    // The completion closes the turn of the running rollout with no visible work. The first render keeps the turn start that
    // the card drew before the completion, and the follow-up render withdraws it. No other card changes. Each render
    // carries only the cards that changed.
    const completionRenders = (
      completionPosts() as { type: string; rail?: { id: string; newestTurnAt?: number | null }[] }[]
    )
      .filter((message) => message.type === 'render' && message.rail?.length)
      .map((message) =>
        message.rail!.map((card) => [
          card.id,
          typeof card.newestTurnAt === 'number'
            ? 'a turn start'
            : card.newestTurnAt === undefined
              ? 'no field'
              : card.newestTurnAt,
        ]),
      );
    assert.deepEqual(
      completionRenders,
      [[[workspace.runningRollout.sessionId, 'a turn start']], [[workspace.runningRollout.sessionId, null]]],
      'the completion did not draw the card of the finished rollout with its turn start, then without it',
    );
    await step('child watcher event', () => {
      const child = workspace.children[7];
      workspace.growSource(child, Date.now());
      watcherEvent(child.file);
    });
    await step(
      'selection switch',
      () => void active.receive({ type: 'showSession', session: workspace.parents[50].sessionId }),
    );
    await step('session list update', () => void active.receive({ type: 'setRailFilters', railFilters: [] }));
    await step(
      'repeated record coverage',
      () => void active.provider.repeatedCoverage(workspace.parents[60].file, 'worker'),
    );
    await step('enrichment stale file', () => {
      const file = workspace.parents[61].file;
      const enrichment = active.provider.prepareRailEnrichment;
      let answered = false;
      active.provider.prepareRailEnrichment = async (...args: unknown[]) => {
        if (answered) return enrichment.apply(active.provider, args);
        answered = true;
        return { changed: true, progress: false, stale: [file] };
      };
      active.provider.refreshFrom('enrichment', true, true, null);
    });
    const poll = intervals.find((callback) => callback.toString().includes('pollCatalog'));
    assert.ok(poll, 'polling never started');
    await step('poll and backstop walk', async () => {
      vi.setSystemTime(Date.now() + 5_000);
      poll();
      await active.settle();
      vi.setSystemTime(Date.now() + POLL_BACKSTOP_WALK_MS);
      poll();
    });
    await step('collision walk', async () => {
      workspace.addCollisions(Date.now());
      vi.setSystemTime(Date.now() + POLL_BACKSTOP_WALK_MS);
      poll();
      await active.settle();
      vi.setSystemTime(Date.now() + POLL_BACKSTOP_WALK_MS);
      poll();
    });
  } finally {
    active.provider.dispose();
    active.worker.stop();
    interval.mockRestore();
    vi.useRealTimers();
  }
  const failures = outsideBudget(measured, JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8')).rows);
  assert.equal(failures.length, 0, failures.join('\n'));
});

// Serves `activate` from a fresh workspace and returns the step that restores the shared one.
async function useWorkspace(prefix: string) {
  const { budgetWorkspace } = await import('./budgetworkspace.ts');
  const environment = ['ARC_HOME', 'ARC_PROJECTS_ROOT', 'ARC_CODEX_ROOT'];
  const savedEnvironment = environment.map((name) => process.env[name]);
  const next = budgetWorkspace(paddedRoot(tempDir(prefix)));
  const saved = replaceWorkspace(next);
  vi.stubEnv('ARC_HOME', next.home);
  vi.stubEnv('ARC_PROJECTS_ROOT', next.projects);
  vi.stubEnv('ARC_CODEX_ROOT', next.codexSessions);
  return {
    workspace: next,
    restore() {
      replaceWorkspace(saved);
      environment.forEach((name, index) => vi.stubEnv(name, savedEnvironment[index]));
    },
  };
}

test('discovery reaches a settled list while listed sessions gain turns', async () => {
  const { workspace, restore } = await useWorkspace('discovery-writes-');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(modules.BUDGET_CLOCK);
  const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as unknown as typeof setInterval);
  const active = activate({ stubReadPasses: true });
  const { provider, worker } = active;
  const send = worker.run.bind(worker);
  let fullRequests = 0;
  let completeReplies = 0;
  const replies: string[] = [];
  worker.run = async (request: any, ...rest: any[]) => {
    if (request.kind === 'claude-children' && !request.spendOnly) fullRequests++;
    const result = await send(
      request.kind === 'claude-children' && !request.spendOnly ? { ...request, quantumBytes: 64 * 1024 } : request,
      ...rest,
    );
    if (request.kind === 'claude-children') {
      replies.push(result?.value.kind ?? 'missing');
      if (result?.value.kind === 'claude-children') completeReplies++;
    }
    return result;
  };
  const trace: object[] = [];
  const writers = [workspace.parents[3], workspace.parents[4], workspace.dispatches[0].target];
  const quiet = () =>
    completeReplies > 0 &&
    !provider.dispatchDiscoveryPending &&
    !provider.dispatchSpendPending &&
    !provider.refreshController &&
    !provider.pendingRefresh;
  try {
    void active.receive({ type: 'ready' });
    for (let step = 0; step < 128; step++) {
      await Promise.all(active.started.splice(0));
      if (step > 0) {
        for (const source of writers) {
          workspace.growSource(source, Date.now());
          provider.pendingWatch.noteFileEvent(
            path.dirname(source.file),
            path.basename(source.file),
            'change',
            modules.normalizeFsPath,
          );
        }
        provider.runPendingWatch({ cause: 'quiet', firstAt: Date.now(), lastAt: Date.now(), firedAt: Date.now() });
      }
      vi.advanceTimersByTime(1000);
      await Promise.all(active.started.splice(0));
      trace.push({
        step,
        fullRequests,
        completeReplies,
        members: provider.dispatchDiscoveryPending,
        spend: provider.dispatchSpendPending,
        writer: provider.dispatchDiscoveryPendingWriter,
      });
      if (quiet() && completeReplies > 1) break;
    }
    assert.ok(
      quiet(),
      `discovery never settles while listed sessions gain turns: ${JSON.stringify({ trace, replies })}`,
    );
    assert.ok(fullRequests <= 18, `discovery takes ${fullRequests} full requests`);
    assert.equal(provider.authoritativeCatalog.length, 120);
    assert.equal(provider.claudeChildReferences.filter((reference: any) => reference.kind === 'dispatch').length, 6);
  } finally {
    provider.dispose();
    worker.stop();
    interval.mockRestore();
    vi.useRealTimers();
    restore();
  }
});

test.each([
  [32, 120],
  [64, 120],
  [128, 120],
  [32, 240],
  [32, 2],
])('a native write takes at most two host requests with %i receipt blocks and %i sessions', async (blocks, listed) => {
  const { workspace, restore } = await useWorkspace('discovery-pass-');
  const { receiptDispatchFixture } = await import('./turnfixtures.ts');
  const extra = receiptDispatchFixture(workspace.root, 'claude', 'codex');
  for (let index = 0; index < blocks; index++)
    extra.launch(
      { ...extra.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' },
      extra.child,
      true,
      false,
      36 * 1024,
    );
  // These sources sit outside the workspace folders and supply receipt bytes alone.
  for (const source of extra.catalog) fs.unlinkSync(source.file);
  if (listed === 2) {
    for (const source of [...workspace.parents.slice(1), ...workspace.children, ...workspace.rollouts.slice(1)])
      fs.unlinkSync(source.file);
  }
  for (let index = 120; index < listed; index++) {
    const original = workspace.parents[index % workspace.parents.length];
    const id = `ffffffff-${index.toString(16).padStart(4, '0')}-4000-8000-000000000000`;
    const file = path.join(path.dirname(original.file), `${id}.jsonl`);
    const records = fs
      .readFileSync(original.file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    records[0].sessionId = id;
    records[0].uuid = id;
    fs.writeFileSync(file, JSON.stringify(records[0]) + '\n' + JSON.stringify(records.at(-1)) + '\n');
    fs.utimesSync(file, new Date(modules.BUDGET_CLOCK), new Date(modules.BUDGET_CLOCK));
  }
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(modules.BUDGET_CLOCK);
  const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as unknown as typeof setInterval);
  const workerClock = path.join(tempDir('discovery-pass-clock-'), 'clock');
  fs.writeFileSync(workerClock, '0');
  const active = activate({ stubReadPasses: true, workerClock });
  const { provider, worker } = active;
  const send = worker.run.bind(worker);
  let requests = 0;
  let receiptBytes = 0;
  let receiptSlices = 0;
  let transcriptSlices = 0;
  let publishedBeforeComplete = false;
  worker.run = async (request: any, ...rest: any[]) => {
    const full = request.kind === 'claude-children' && !request.spendOnly;
    if (full && provider.dispatchDiscoveryPending && provider.authoritativeCatalog?.length)
      publishedBeforeComplete = true;
    if (full) requests++;
    const result = await send(
      full ? { ...request, discoveryBytes: 32 * 1024, quantumBytes: 32 * 1024 } : request,
      ...rest,
    );
    if (full) {
      receiptBytes += result?.value.charges?.receiptBytes ?? 0;
      receiptSlices += result?.value.charges?.receiptPassEnds ?? 0;
      transcriptSlices += result?.value.charges?.transcriptPassEnds ?? 0;
    }
    return result;
  };
  try {
    void active.receive({ type: 'ready' });
    await active.settle();
    assert.equal(provider.authoritativeCatalog.length, listed);
    assert.equal(provider.dispatchDiscoveryPending, false);
    assert.equal(publishedBeforeComplete, true, 'the first sessions wait for the full pass');
    if (listed === 2) assert.equal(transcriptSlices, 0, 'the cold-start fixture ends a request on transcripts');
    requests = receiptBytes = receiptSlices = 0;
    provider.settledDiscovery = undefined;
    provider.refreshFrom('transcript', true, false, null);
    await active.settle();
    const unchanged = requests;
    requests = receiptBytes = receiptSlices = 0;
    // The worker clock passes the full pass age bound, so the epoch of the native write reads the store from its first entry.
    fs.writeFileSync(workerClock, String(10 * 60_000 + 1));
    const native = workspace.parents[listed === 2 ? 0 : 20];
    vi.advanceTimersByTime(1000);
    workspace.growSource(native, Date.now());
    provider.pendingWatch.noteFileEvent(
      path.dirname(native.file),
      path.basename(native.file),
      'change',
      modules.normalizeFsPath,
    );
    provider.runPendingWatch({ cause: 'quiet', firstAt: Date.now(), lastAt: Date.now(), firedAt: Date.now() });
    await active.settle();
    assert.ok(receiptBytes >= 20 * 32 * 1024, 'the receipt scan fits fewer than twenty byte slices');
    assert.equal(provider.authoritativeCatalog.length, listed);
    assert.equal(provider.dispatchDiscoveryPending, false);
    assert.ok(requests <= 2, `one native write takes ${requests} host requests`);
    assert.ok(unchanged <= 2, `unchanged inputs take ${unchanged} host requests`);
    if (blocks === 32 && listed === 120) {
      const sources = [workspace.parents[20], workspace.rollouts[10]].map((original, index) => {
        const sessionId = `${index ? 'dddddddd' : 'cccccccc'}-aaaa-4000-8000-000000000000`;
        const file = path.join(
          path.dirname(original.file),
          original.agent === 'codex' ? `rollout-${sessionId}.jsonl` : `${sessionId}.jsonl`,
        );
        fs.writeFileSync(file, fs.readFileSync(original.file, 'utf8').replaceAll(original.sessionId, sessionId));
        fs.utimesSync(file, new Date(Date.now()), new Date(Date.now()));
        return { ...original, sessionId, file };
      });
      const [native, child] = sources;
      const { payloadSha256 } = await import('./sessionwrites.ts');
      const { launchId } = extra.receipts.reserve({
        origin: 'a'.repeat(24),
        requester: { provider: native.agent, id: native.sessionId },
        policy: null,
        promptSha256: payloadSha256('Review the assigned work.'),
        completion: 'manual',
        alias: null,
        transport: 'standalone',
        standalone: {
          provider: child.agent,
          command: child.agent,
          args: [],
          cwd: child.cwd,
          model: 'test',
          effort: 'high',
          name: 'Review',
          agentRun: true,
          background: false,
          env: {},
          sessionHint: null,
          logAlias: null,
          deadlineMs: 1000,
        },
      });
      const bytes = fs.readFileSync(child.file);
      const opening = bytes.subarray(0, bytes.indexOf(10) + 1);
      const stat = fs.statSync(child.file, { bigint: true });
      const ancestor = path.dirname(child.file);
      const directory = fs.statSync(ancestor, { bigint: true });
      extra.receipts.startup(launchId, {
        file: child.file,
        identity: `${stat.dev}:${stat.ino}`,
        ancestor,
        directory: `${directory.dev}:${directory.ino}`,
        cwd: fs.realpathSync.native(child.cwd),
        bytes: opening.length,
        sha256: payloadSha256(opening.toString()),
      });
      extra.receipts.standaloneSession(launchId, child.sessionId);
      provider.refreshFrom('transcript', true, false, null);
      await active.settle();
      assert.ok(provider.authoritativeCatalog.some((row: any) => row.sessionId === native.sessionId));
      assert.ok(provider.authoritativeCatalog.some((row: any) => row.sessionId === child.sessionId));
      assert.ok(
        provider.claudeChildReferences.some(
          (row: any) => row.sessionId === child.sessionId && row.parentSessionId === native.sessionId,
        ),
      );
    }
  } finally {
    provider.dispose();
    worker.stop();
    interval.mockRestore();
    vi.useRealTimers();
    restore();
  }
});

test('a host bytes row without a budget or a margin fails', () => {
  const failures = outsideHostBytes(
    { 'no margin': 100_000, 'no budget': 100_000 },
    { 'no margin': { reason: 'A test row.', budget: 64 }, 'no budget': { reason: 'A test row.', margin: 64 } },
  );
  for (const name of ['no margin', 'no budget'])
    assert.ok(
      failures.some((failure) => failure.includes(`"${name}"`) && failure.includes('ARC_UPDATE_HOST_BYTES=1')),
      `row "${name}" passed: ${failures.join('\n')}`,
    );
  // Only an own `excluded` of `true` skips the budget.
  const flagged = outsideHostBytes(
    { 'text flag': 100_000, inherited: 100_000 },
    {
      'text flag': { reason: 'A test row.', budget: 64, margin: 64, excluded: 'false' as unknown as true },
      inherited: Object.assign(Object.create({ excluded: true }), { reason: 'A test row.', budget: 64, margin: 64 }),
    },
  );
  assert.ok(
    flagged.some((failure) => failure.startsWith('Host bytes row "text flag": its excluded value "false" is not true')),
    `the row with excluded "false" passed as valid: ${flagged.join('\n')}`,
  );
  assert.ok(
    flagged.some((failure) => failure.startsWith('Field inherited: 100000 bytes')),
    `the row with an inherited excluded skipped its budget: ${flagged.join('\n')}`,
  );
  // The sum and the update skip only the row with an own `excluded` of `true`.
  const excludedRow = { reason: 'A test row.', budget: 64, margin: 64, excluded: true as const };
  const rows: Record<string, HostBytesRow> = {
    excluded: { ...excludedRow },
    'text flag': { reason: 'A test row.', budget: 64, margin: 64, excluded: 'false' as unknown as true },
    inherited: Object.assign(Object.create({ excluded: true }), { reason: 'A test row.', budget: 64, margin: 64 }),
  };
  // Each row grows by its own amount, so the sum names the rows that it keeps.
  const added = { excluded: 100_000, 'text flag': 200_000, inherited: 400_000 };
  const names = Object.keys(rows);
  const growth = hostBytesGrowth(
    { bytes: Object.fromEntries(names.map((name) => [name, 0])), objects: 0 },
    { bytes: added, objects: 0 },
    100,
    rows,
  );
  assert.deepEqual(
    names.map((name) => growth[name]),
    [1000, 2000, 4000],
  );
  assert.equal(growth['all fields'], 6000, 'the sum left out a row that is not excluded, or kept the excluded one');
  updateHostBytesRows(rows, growth);
  assert.deepEqual(rows.excluded, excludedRow, 'the update changed the excluded row');
  for (const name of ['text flag', 'inherited'])
    assert.deepEqual(
      [rows[name].budget, rows[name].margin],
      [growth[name], Math.max(HOST_BYTES_FLOOR, growth[name] / 10)],
      `the update skipped the row "${name}"`,
    );
});

test('host bytes rows and fields match by their own names only', () => {
  const failures = outsideHostBytes(
    { toString: 256 },
    { constructor: { reason: 'A test row.', budget: 1, margin: 64 } },
  );
  assert.ok(
    failures.some((failure) => failure.startsWith('Field toString:') && failure.includes('with no row')),
    `the field toString passed with no row: ${failures.join('\n')}`,
  );
  assert.ok(
    failures.some((failure) => failure.startsWith('Host bytes row "constructor": no provider field measures it')),
    `the row constructor passed with no field: ${failures.join('\n')}`,
  );
  for (const name of ['all fields', HOST_OBJECTS]) {
    const sample = { bytes: { [name]: 1 }, objects: 0 };
    const empty = { bytes: {}, objects: 0 };
    assert.throws(
      () => hostBytesGrowth(sample, sample, 1, {}),
      /takes the name of a host bytes total row/,
      `a provider field named "${name}" passed`,
    );
    assert.throws(
      () => hostBytesGrowth(sample, empty, 1, {}),
      /takes the name of a host bytes total row/,
      `a provider field named "${name}" in the low sample only passed`,
    );
    assert.throws(
      () => hostBytesGrowth(empty, sample, 1, {}),
      /takes the name of a host bytes total row/,
      `a provider field named "${name}" in the high sample only passed`,
    );
  }
});

test('the nesting depth of an encoded path and the separators of the root move no host byte', () => {
  // A path below the root as plain text, as JSON text, and as JSON text of each layer before it.
  const encoded = (root: string, paths: path.PlatformPath) => {
    const file = paths.join(root, 'sessions', 'a.jsonl');
    const once = JSON.stringify([file, '1']);
    const twice = JSON.stringify([once]);
    return { file, once, twice, thrice: JSON.stringify([twice]) };
  };
  const count = (root: string, paths: path.PlatformPath, platform: NodeJS.Platform) => {
    const { bytes, failures } = hostFieldBytes({ paths: encoded(root, paths) }, root, platform);
    assert.deepEqual(failures, []);
    return bytes.paths;
  };
  const shallow = `C:\\${'a'.repeat(20)}`;
  const deep = `C:\\${'a\\'.repeat(9)}aa`;
  const posix = `/${'a'.repeat(22)}`;
  assert.equal(new Set([shallow.length, deep.length, posix.length]).size, 1);
  const windows = count(shallow, path.win32, 'win32');
  assert.equal(count(deep, path.win32, 'win32'), windows, 'the separators of the root moved a byte');
  assert.equal(count(posix, path.posix, 'linux'), windows, 'the platform moved a byte');
  const longer = `C:\\${'b\\'.repeat(15)}bb`;
  assert.notEqual(longer.length, shallow.length);
  assert.equal(count(longer, path.win32, 'win32'), windows, 'the length of the root moved a byte');
  assert.equal(count(`/${'b'.repeat(40)}`, path.posix, 'linux'), windows, 'the length of the root moved a byte');
  // An object key that holds a path below the root.
  const keyed = (root: string, paths: path.PlatformPath, platform: NodeJS.Platform) => {
    const { bytes, failures } = hostFieldBytes(
      { keyed: { [paths.join(root, 'sessions', 'a.jsonl')]: 1 } },
      root,
      platform,
    );
    assert.deepEqual(failures, []);
    return bytes.keyed;
  };
  const key = keyed(shallow, path.win32, 'win32');
  assert.equal(keyed(longer, path.win32, 'win32'), key, 'the length of the root in an object key moved a byte');
  assert.equal(keyed(`/${'b'.repeat(40)}`, path.posix, 'linux'), key, 'the platform of an object key moved a byte');
});

test('a custom serializer hides no host byte', () => {
  const cache = { data: 'x'.repeat(4096), toJSON: () => null };
  const held = hostFieldBytes({ cache }, '/root', 'linux').bytes.cache;
  assert.ok(held >= 4096, `a cache of 4 KiB counts ${held} bytes`);
  const when = new Date(0);
  assert.equal(hostFieldBytes({ when }, '/root', 'linux').bytes.when, Buffer.byteLength(JSON.stringify(when)));
});

test('every own data field of the provider counts its host bytes', () => {
  const provider: Record<PropertyKey, unknown> = { plain: 'x' };
  Object.defineProperty(provider, 'hidden', { value: 'y'.repeat(100), enumerable: false });
  provider[Symbol('keyed')] = 'z'.repeat(100);
  let called = false;
  Object.defineProperty(provider, 'computed', {
    enumerable: true,
    get() {
      called = true;
      return 'w'.repeat(100);
    },
  });
  const { bytes, failures } = hostFieldBytes(provider, '/root', 'linux');
  assert.deepEqual(failures, []);
  assert.equal(bytes.hidden, 102, 'a field that is not enumerable');
  assert.equal(bytes.keyed, 102, 'a field with a symbol key');
  assert.equal(Object.hasOwn(bytes, 'computed'), false);
  assert.equal(called, false, 'the measurement called a getter');
});

test('fields that share objects count each object once', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ index }));
  // Each field holds its own array, which counts as one more object.
  assert.equal(hostFieldBytes({ first: rows, second: [...rows] }, '/root', 'linux').objects, 12);
  assert.equal(hostFieldBytes({ first: rows, second: rows.map((row) => ({ ...row })) }, '/root', 'linux').objects, 22);
  // A growth at the budget passes, and one more object for each added session fails.
  const row = { reason: 'A test row.', unit: 'objects', budget: 87.01, margin: HOST_OBJECTS_MARGIN };
  assert.deepEqual(outsideHostBytes({ [HOST_OBJECTS]: 87.01 }, { [HOST_OBJECTS]: row }), []);
  const above = outsideHostBytes({ [HOST_OBJECTS]: 88.01 }, { [HOST_OBJECTS]: row });
  assert.ok(
    above.some((failure) => failure.startsWith(`Field ${HOST_OBJECTS}: 88.01 objects`)),
    `one more object for each session passed: ${above.join('\n')}`,
  );
  // The margin of half an object holds a growth at the budget plus the margin, and no more.
  const ceiling = { reason: 'A test row.', unit: 'objects', budget: 87, margin: HOST_OBJECTS_MARGIN };
  assert.deepEqual(outsideHostBytes({ [HOST_OBJECTS]: 87.5 }, { [HOST_OBJECTS]: ceiling }), []);
  const past = outsideHostBytes({ [HOST_OBJECTS]: 87.51 }, { [HOST_OBJECTS]: ceiling });
  assert.ok(
    past.some((failure) => failure.startsWith(`Field ${HOST_OBJECTS}: 87.51 objects`)),
    `a growth past the margin passed: ${past.join('\n')}`,
  );
});

const zstd = zlib as typeof zlib & { zstdCompressSync?: unknown };

// Real time for all settles of one sample of the host bytes case.
const HOST_BYTES_SAMPLE_NS = 12_000_000_000n;
// Real time for the worker threads of one sample to exit after its stop.
const WORKER_EXIT_NS = 5_000_000_000n;
// Real time for the seeding of one sample, which runs before the deadline of the sample starts.
const HOST_BYTES_SEED_MS = 10_000;
// The time limit of the host bytes case.
const HOST_BYTES_CASE_MS = Number((2n * (HOST_BYTES_SAMPLE_NS + WORKER_EXIT_NS)) / 1_000_000n) + 2 * HOST_BYTES_SEED_MS;
// Real time between two moves of the fake clock in the exit wait, and the distance of each move. A stop arms the 250 ms
// release timer for a worker that opened a store and holds no pending save of the opening records. One move reaches the
// deadline of that timer if the timer is still armed. The host clears the timer when the worker acknowledges the release
// first. With such a save pending, the stop arms the 30 s bound of a stale lock. The moves of one wait do not reach
// that bound. The wait makes any due move first. If work remains, it then checks its bound. Past the bound, it warns
// when a thread still lives or that save still runs.
const WORKER_RELEASE_NS = 250_000_000n;
const WORKER_RELEASE_ADVANCE_MS = 1000;

// Watches each thread of a progressive worker that a sample stops. That is the thread at this call, read before the stop
// clears it, and each thread that a later `workerStart` step of the worker starts, such as the thread of the final save
// of the opening records. The step keeps its result and its errors. The returned wait resolves once each of those
// threads exited and `pending` answers false. Under fake timers it moves the fake clock by 1 second at each 250 ms of
// real time that it runs, as a live clock moves past the timers of the stop and of the shutdown save. A due move comes
// before the check of the bound, so a process that pauses past the bound still fires the release timer. At its bound of
// real time the wait writes one warning that names each thread that lives, the worker state and `pending`, and resolves.
// It then removes each exit listener and puts the original step back. Each sample has its own root, so a thread that
// writes after the bound reaches no other sample.
function watchWorkerExit(worker: any, options: { bound?: bigint; pending?: () => boolean } = {}): () => Promise<void> {
  const { bound = WORKER_EXIT_NS, pending = () => false } = options;
  const threads = new Map<Worker, { threadId: number; exited: boolean; listener: () => void }>();
  const watch = (thread: Worker | null | undefined) => {
    if (!thread || threads.has(thread)) return;
    const entry = { threadId: thread.threadId, exited: false, listener: () => (entry.exited = true) };
    threads.set(thread, entry);
    thread.once('exit', entry.listener);
  };
  watch(worker?.worker);
  const step: (<T>(name: string, run: () => T) => T) | undefined = worker?.hostStep;
  if (step)
    worker.hostStep = <T>(name: string, run: () => T): T => {
      const result: T = step.call(worker, name, run) as T;
      if (name === 'workerStart') watch(result as Worker);
      return result;
    };
  const live = () => [...threads.values()].filter((entry) => !entry.exited);
  const done = () => !live().length && !pending();
  return async () => {
    const start = process.hrtime.bigint();
    let moves = 0n;
    try {
      while (!done()) {
        const elapsed = process.hrtime.bigint() - start;
        if (vi.isFakeTimers() && elapsed / WORKER_RELEASE_NS > moves) {
          moves = elapsed / WORKER_RELEASE_NS;
          vi.advanceTimersByTime(WORKER_RELEASE_ADVANCE_MS);
          if (done()) return;
        }
        if (elapsed > bound) {
          const state = worker.snapshot();
          const threadIds = live().map((entry) => entry.threadId);
          console.warn(
            `The exit wait of a sample reached its bound of ${bound / 1_000_000n} ms: worker threads that live ${JSON.stringify(threadIds)}, worker state ${state.state}, ${state.pendingCount} requests pending, shutdown save pending ${pending()}.`,
          );
          return;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      for (const [thread, entry] of threads) thread.off('exit', entry.listener);
      if (step) worker.hostStep = step;
    }
  };
}

// The provider fields after the load of `count` compressed rollouts, as JSON bytes with the root as one token, and the
// distinct objects that they reach.
async function hostBytesAfterLoad(count: number): Promise<HostSample> {
  const { workspace, restore } = await useWorkspace('host-bytes-');
  const { writeCompressedRollouts, seedCompressedFacts, sessionId } = await import('./budgetworkspace.ts');
  let active: ReturnType<typeof activate> | undefined;
  let clock: { mockRestore(): void } | undefined;
  let interval: { mockRestore(): void } | undefined;
  try {
    const files = writeCompressedRollouts(workspace, count);
    await seedCompressedFacts(workspace, files);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(modules.BUDGET_CLOCK);
    clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    interval = vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as unknown as typeof setInterval);
    active = activate({ stubReadPasses: false });
    const deadline = process.hrtime.bigint() + HOST_BYTES_SAMPLE_NS;
    const { provider } = active;
    void active.receive({ type: 'ready' });
    await active.settle(deadline);
    void active.receive({
      type: 'painted',
      generation: provider.refreshGeneration,
      stage: 'railReady',
      usableRows: true,
    });
    for (let pass = 0; provider.compressedLoadPending || provider.compressedFacts.size !== count; pass++) {
      assert.ok(
        pass < 20,
        `The compressed load did not end: compressedLoadPending ${provider.compressedLoadPending}, compressedFacts.size ${provider.compressedFacts.size} of ${count}.`,
      );
      await active.settle(deadline);
    }
    // The panel reports its first complete render, which starts the backfill, the store poll and the adoptions.
    void active.receive({ type: 'painted', generation: provider.refreshGeneration, stage: 'completeRender' });
    await active.settle(deadline);
    assert.equal(provider.compressedLoadPending, false, 'the compressed load restarted before the measurement');
    assert.deepEqual(
      [...provider.compressedFacts.keys()].sort(),
      [...files].sort(),
      'the held facts are not the seeded rollouts',
    );
    const listed = new Set(provider.authoritativeCatalog.map((row: { sessionId: string }) => row.sessionId));
    const missing = files.map((_file, index) => sessionId(8, index)).filter((id) => !listed.has(id));
    assert.deepEqual(missing, [], 'the catalog does not list every compressed rollout');
    const sample = hostFieldBytes(provider, workspace.root);
    assert.deepEqual(sample.failures, [], 'a provider field did not serialize');
    return sample;
  } finally {
    // The opening repairs of the backfill write in the worker thread until it exits, and the final save of the opening
    // records can start one more thread. The next sample starts after each thread exited and the shutdown save ended, or
    // after the bound of the wait.
    const exit = watchWorkerExit(active?.worker, {
      pending: () => active?.provider.shutdownSaveState?.over === false,
    });
    // Each step runs after an error of the step before it.
    try {
      active?.provider.dispose();
    } finally {
      try {
        active?.worker.stop();
      } finally {
        try {
          await exit();
        } finally {
          try {
            clock?.mockRestore();
          } finally {
            try {
              interval?.mockRestore();
            } finally {
              try {
                vi.useRealTimers();
              } finally {
                restore();
              }
            }
          }
        }
      }
    }
  }
}

test('the exit wait of a sample moves the fake clock past the release timer, and warns at its bound', async () => {
  const { EventEmitter } = await import('node:events');
  const thread = (threadId: number) => Object.assign(new EventEmitter(), { threadId });
  const fakeWorker = (first: ReturnType<typeof thread> | null) => {
    const hostStep = <T>(_name: string, run: () => T): T => run();
    return { worker: first, hostStep, original: hostStep, snapshot: () => ({ state: 'cancelled', pendingCount: 0 }) };
  };
  // The controlled real-time clock. Each reading moves it by 50 ms, and `script` gives the next readings in its place.
  const step = 50_000_000n;
  let now = 0n;
  let read = 0n;
  let script: bigint[] = [];
  // The controlled time in milliseconds of each move of the fake clock, and the distance of each move.
  let moves: number[] = [];
  let distances: number[] = [];
  // The controlled time in milliseconds of each warning, and its text.
  let warnings: { at: number; text: string }[] = [];
  let warn: { mockRestore(): void } | undefined;
  let hrtime: { mockRestore(): void } | undefined;
  let advance: { mockRestore(): void } | undefined;
  // Runs one wait from a controlled time of 0, and answers its moves and its warnings. Each move moves the fake clock by
  // the same distance.
  const measure = async (exit: () => Promise<void>, readings: bigint[] = []) => {
    now = 0n;
    script = [...readings];
    moves = [];
    distances = [];
    warnings = [];
    await exit();
    assert.deepEqual(
      distances,
      moves.map(() => 1_000),
      'a move did not move the fake clock by its distance',
    );
    return {
      moves,
      warnings: warnings.map((warning) => warning.text),
      warnedAt: warnings.map((warning) => warning.at),
    };
  };
  // After each wait no thread holds an exit listener, and the worker has its own step again.
  const assertReleased = (worker: ReturnType<typeof fakeWorker>, ...threads: ReturnType<typeof thread>[]) => {
    assert.deepEqual(
      threads.map((entry) => entry.listenerCount('exit')),
      threads.map(() => 0),
      'a wait left its exit listener on a thread',
    );
    assert.equal(worker.hostStep, worker.original, 'a wait left its own step on the worker');
  };
  try {
    warn = vi.spyOn(console, 'warn').mockImplementation((message: unknown) => {
      warnings.push({ at: Number(read / 1_000_000n), text: String(message) });
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const move = vi.advanceTimersByTime.bind(vi);
    advance = vi.spyOn(vi, 'advanceTimersByTime').mockImplementation((ms: number) => {
      moves.push(Number(read / 1_000_000n));
      distances.push(ms);
      return move(ms);
    });
    hrtime = vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => {
      read = script.length ? script.shift()! : now;
      now = read + step;
      return read;
    });
    // A thread that exits on its release timer of 250 ms, as a stopped worker that does not answer exits, ends the wait
    // after one move.
    const released = thread(101);
    const releasedWorker = fakeWorker(released);
    const releasedExit = watchWorkerExit(releasedWorker);
    setTimeout(() => released.emit('exit'), 250);
    assert.deepEqual(
      await measure(releasedExit),
      { moves: [250], warnings: [], warnedAt: [] },
      'the wait did not end after one move at 250 ms',
    );
    assertReleased(releasedWorker, released);
    // No move comes before 250 ms, and the moves are 250 ms apart.
    const slow = thread(102);
    const slowWorker = fakeWorker(slow);
    const slowExit = watchWorkerExit(slowWorker);
    setTimeout(() => slow.emit('exit'), 2500);
    assert.deepEqual(
      await measure(slowExit),
      { moves: [250, 500, 750], warnings: [], warnedAt: [] },
      'the moves did not start at 250 ms and come 250 ms apart',
    );
    assertReleased(slowWorker, slow);
    // The first thread exits on the first move, while the shutdown save runs. The thread of the final save starts on the
    // second move. The wait stays open between the two, and until that thread exits and the save ends.
    const first = thread(103);
    const second = thread(104);
    const saving = fakeWorker(first);
    let pending = true;
    const savingExit = watchWorkerExit(saving, { pending: () => pending });
    assert.throws(
      () =>
        saving.hostStep('workerStart', () => {
          throw new Error('The thread did not start.');
        }),
      /The thread did not start/,
      'the step lost its error',
    );
    let started: unknown;
    let secondExited = false;
    setTimeout(() => first.emit('exit'), 250);
    setTimeout(() => (started = saving.hostStep('workerStart', () => second)), 1500);
    setTimeout(() => (pending = false), 2500);
    setTimeout(() => {
      secondExited = true;
      second.emit('exit');
    }, 3500);
    const savingRun = await measure(savingExit);
    assert.deepEqual(
      [savingRun, started !== undefined, secondExited],
      [{ moves: [250, 500, 750, 1000], warnings: [], warnedAt: [] }, true, true],
      'the wait ended before the thread of the final save started and exited',
    );
    assert.equal(started, second, 'the step lost its result');
    assertReleased(saving, first, second);
    // A thread that never exits ends the wait at its bound with one warning that names it. The warning comes at the first
    // reading past the bound. A shutdown save that never ends does the same.
    const stuck = thread(105);
    const stuckWorker = fakeWorker(stuck);
    const stuckRun = await measure(watchWorkerExit(stuckWorker, { bound: 2_000_000_000n }));
    assert.deepEqual(stuckRun.warnings, [
      'The exit wait of a sample reached its bound of 2000 ms: worker threads that live [105], worker state cancelled, 0 requests pending, shutdown save pending false.',
    ]);
    assert.deepEqual(stuckRun.warnedAt, [2050], 'the warning did not come at the first reading past the bound');
    assertReleased(stuckWorker, stuck);
    const held = fakeWorker(null);
    const heldRun = await measure(watchWorkerExit(held, { bound: 2_000_000_000n, pending: () => true }));
    assert.deepEqual(heldRun.warnings, [
      'The exit wait of a sample reached its bound of 2000 ms: worker threads that live [], worker state cancelled, 0 requests pending, shutdown save pending true.',
    ]);
    assert.deepEqual(heldRun.warnedAt, [2050], 'the warning did not come at the first reading past the bound');
    assertReleased(held);
    // The process pauses from below 250 ms to past the bound. The due move still fires the release timer, and the wait
    // ends with no warning.
    const paused = thread(106);
    const pausedWorker = fakeWorker(paused);
    const pausedExit = watchWorkerExit(pausedWorker);
    setTimeout(() => paused.emit('exit'), 250);
    assert.deepEqual(
      await measure(pausedExit, [0n, 100_000_000n, 6_000_000_000n]),
      { moves: [6000], warnings: [], warnedAt: [] },
      'a pause past the bound gave a warning before the due move',
    );
    assertReleased(pausedWorker, paused);
  } finally {
    hrtime?.mockRestore();
    advance?.mockRestore();
    warn?.mockRestore();
    vi.useRealTimers();
  }
});

test('a settle with a deadline checks the deadline again right before it returns', async () => {
  const { restore } = await useWorkspace('settle-deadline-');
  // Real time for the first settle, and for the mocked clock to reach the tenth quiet move.
  const settleNs = 12_000_000_000n;
  let active: ReturnType<typeof activate> | undefined;
  let interval: { mockRestore(): void } | undefined;
  let advance: { mockRestore(): void } | undefined;
  let hrtime: { mockRestore(): void } | undefined;
  try {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(modules.BUDGET_CLOCK);
    interval = vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as unknown as typeof setInterval);
    active = activate({ stubReadPasses: true });
    const { provider } = active;
    void active.receive({ type: 'ready' });
    await active.settle(process.hrtime.bigint() + settleNs);
    // Each move of the clock that the settle counts as quiet, as the settle counts it.
    let quiet = 0;
    const move = vi.advanceTimersByTime.bind(vi);
    advance = vi.spyOn(vi, 'advanceTimersByTime').mockImplementation((ms: number) => {
      move(ms);
      if (!provider.dispatchDiscoveryPending && !provider.dispatchSpendPending) quiet++;
      return vi;
    });
    // Real time reads before the deadline until after the tenth quiet move, then before it once more, then after it.
    // Past a real-time bound of its own before the tenth quiet move, it reads after the deadline.
    const deadline = 1_000n;
    const now = process.hrtime.bigint.bind(process.hrtime);
    const bound = now() + settleNs;
    let spent = false;
    let idleAtExpiry: boolean | undefined;
    const settling = active;
    hrtime = vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => {
      if (quiet < 10) return now() > bound ? 2n * deadline : 0n;
      if (!spent) {
        spent = true;
        return 0n;
      }
      idleAtExpiry ??= settling.idle();
      return 2n * deadline;
    });
    // Only the check right before the return writes this error.
    await assert.rejects(
      active.settle(deadline),
      new Error(
        'The host passed its deadline right before the settle returned, with no work running: no started call, worker request, refresh, Codex priming or poll runs.',
      ),
    );
    assert.equal(quiet, 10, 'the settle passed its deadline before the tenth quiet move');
    assert.equal(idleAtExpiry, true, 'work ran at the reading that expired the deadline');
  } finally {
    // Each step runs after an error of the step before it.
    try {
      hrtime?.mockRestore();
    } finally {
      try {
        advance?.mockRestore();
      } finally {
        try {
          if (active) {
            active.provider.writeDerivedCache = () => true;
            active.provider.dispose();
          }
        } finally {
          try {
            active?.worker.stop();
          } finally {
            try {
              interval?.mockRestore();
            } finally {
              try {
                vi.useRealTimers();
              } finally {
                restore();
              }
            }
          }
        }
      }
    }
  }
});

// The time limit of the case covers two samples, each with its deadline, its exit wait and its seeding.
test(
  'the host keeps a bounded number of bytes for each added compressed session',
  { timeout: HOST_BYTES_CASE_MS },
  async ({ skip }) => {
    if (!zstd.zstdCompressSync)
      skip(`Node.js ${process.version} has no zstdCompressSync to write compressed rollouts.`);
    const sessions = 100;
    const low = await hostBytesAfterLoad(sessions);
    const high = await hostBytesAfterLoad(2 * sessions);
    const budget = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));
    const rows: Record<string, HostBytesRow> = budget.hostBytes;
    const growth = hostBytesGrowth(low, high, sessions, rows);
    if (process.env.ARC_UPDATE_HOST_BYTES === '1') {
      updateHostBytesRows(rows, growth);
      fs.writeFileSync(BUDGET_FILE, `${JSON.stringify(budget, null, 2)}\n`);
    }
    const failures = outsideHostBytes(growth, rows);
    assert.equal(failures.length, 0, failures.join('\n'));
  },
);
