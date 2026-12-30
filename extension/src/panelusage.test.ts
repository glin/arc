import { afterEach, beforeEach, test, vi } from 'vitest';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempDir } from './temproot';
import {
  openPanelUsageMetrics,
  PANEL_USAGE_DIRECTORY,
  PanelUsageMetrics,
  usageDayName,
  USAGE_KEY_LIMIT,
  USAGE_QUERY_LIMIT,
  USAGE_WRITE_MS,
  type PanelUsageMetricsFile,
} from './panelusage.ts';
import { parsePanelToHost, type PanelToHost } from './webview/protocol.ts';
import { settingDefault, SETTING_KEYS, type SettingKey, type SettingType } from './settings.ts';
import { USAGE_IDLE_MS, usageFilterOf, type UsageFilter, type UsageFocusReport } from './view/panel-usage-keys.ts';
import { RAIL_LENS_WORDS, railLensWords } from './domain/rail-filters.ts';
import { parseActiveWindow } from './domain/session-query.ts';
import {
  chordName,
  createPageUsageMetrics,
  startPageUsageMetrics,
  USAGE_POST_MS,
  type ChordEvent,
} from './webview/panel-usage-metrics.ts';

beforeEach(() => {
  // Real file promises keep running. Only the clock and its timers are controlled.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function usageHome(): { home: string; directory: string } {
  const home = tempDir('panel-metrics-');
  const directory = path.join(home, PANEL_USAGE_DIRECTORY);
  fs.mkdirSync(directory);
  return { home, directory };
}

function readUsage(file: string): PanelUsageMetricsFile {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// File promises run on the real event loop. This polls real loop turns without moving the fake clock.
async function untilSettled(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, 'the write did not settle');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function temporaryFiles(file: string): string[] {
  return fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'));
}

test('with no panel-usage folder, Arc keeps no metrics and creates nothing', () => {
  const home = tempDir('panel-metrics-off-');
  assert.equal(openPanelUsageMetrics(home), undefined);
  assert.deepEqual(fs.readdirSync(home), []);
  fs.writeFileSync(path.join(home, PANEL_USAGE_DIRECTORY), 'not a folder');
  assert.equal(openPanelUsageMetrics(home), undefined);
});

test('the host writes no sooner than a minute after its last write, only after a change, and on dispose', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const file = metrics.fileFor('2026-11-07');
  // The first write step starts on a timer turn, so this count reads whether a write began.
  const writes = vi.spyOn(fs.promises, 'mkdir');
  metrics.count('cmd:arc.newSession');
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS - 1);
  assert.equal(writes.mock.calls.length, 0, 'the first write came within a minute of opening');
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(writes.mock.calls.length, 1);
  await metrics.flush();
  assert.deepEqual(readUsage(file), { v: 1, counts: { 'cmd:arc.newSession': 1 }, queries: {} });

  // A count inside the minute after the preceding write waits for the end of that minute.
  metrics.count('cmd:arc.newSession');
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS - 1);
  assert.equal(writes.mock.calls.length, 1, 'a write came within a minute of the preceding write');
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(writes.mock.calls.length, 2);
  await metrics.flush();
  assert.deepEqual(readUsage(file).counts, { 'cmd:arc.newSession': 2 });

  // With no change nothing is written, however long the window sits idle.
  await vi.advanceTimersByTimeAsync(3 * USAGE_WRITE_MS);
  assert.equal(writes.mock.calls.length, 2, 'the host wrote with no changed count');

  // After an idle minute, the next count writes at once.
  metrics.count('cmd:arc.newSession');
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(writes.mock.calls.length, 3, 'the count after an idle interval did not write at once');
  await metrics.flush();
  assert.deepEqual(readUsage(file).counts, { 'cmd:arc.newSession': 3 });

  metrics.count('cmd:arc.newSession');
  metrics.dispose();
  assert.deepEqual(readUsage(file).counts, { 'cmd:arc.newSession': 4 });
  assert.deepEqual(
    fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp')),
    [],
  );
  writes.mockRestore();
});

test('a window open across local midnight writes the old day one last time, then starts from zero', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 23, 59, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  metrics.count('key:Ctrl+Enter');
  metrics.count('key:Ctrl+Enter');
  vi.setSystemTime(new Date(2026, 10, 8, 0, 1, 0));
  await metrics.flush();
  assert.deepEqual(readUsage(metrics.fileFor('2026-11-07')).counts, { 'key:Ctrl+Enter': 2 });
  metrics.count('key:Escape');
  await metrics.flush();
  assert.deepEqual(readUsage(metrics.fileFor('2026-11-08')).counts, { 'key:Escape': 1 });
  assert.deepEqual(readUsage(metrics.fileFor('2026-11-07')).counts, { 'key:Ctrl+Enter': 2 });
  metrics.dispose();
});

for (const [first, act] of [
  ['count', (metrics: PanelUsageMetrics) => metrics.count('msg:goForward')],
  ['merge', (metrics: PanelUsageMetrics) => metrics.merge({ 'msg:goForward': 1 }, [])],
] as const) {
  test(`a ${first} after an idle midnight joins the new day and leaves the finished day untouched`, async () => {
    vi.setSystemTime(new Date(2026, 10, 7, 23, 59, 0));
    const { home } = usageHome();
    const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
    metrics.count('msg:goBack');
    await metrics.flush();
    vi.setSystemTime(new Date(2026, 10, 8, 0, 10, 0));
    act(metrics);
    metrics.merge({ 'key:Escape': 1 }, ['is:running']);
    await metrics.flush();
    assert.deepEqual(readUsage(metrics.fileFor('2026-11-07')), { v: 1, counts: { 'msg:goBack': 1 }, queries: {} });
    assert.deepEqual(readUsage(metrics.fileFor('2026-11-08')), {
      v: 1,
      counts: { 'msg:goForward': 1, 'key:Escape': 1 },
      queries: { 'is:running': 1 },
    });
    metrics.dispose();
  });
}

test('each asynchronous write uses its own temporary file', async () => {
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const writes = vi.spyOn(fs.promises, 'writeFile');
  metrics.count('msg:goBack');
  await metrics.flush();
  metrics.count('msg:goBack');
  await metrics.flush();
  const names = writes.mock.calls.map(([name]) => name);
  writes.mockRestore();
  assert.equal(new Set(names).size, 2, String(names));
  metrics.dispose();
});

test('dispose publishes over a write still in flight, and that write leaves no temporary file', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const file = metrics.fileFor('2026-11-07');
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const writeFile = fs.promises.writeFile;
  const held = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...args) => {
    await gate;
    return writeFile(...args);
  });
  metrics.count('msg:goBack');
  const inFlight = metrics.flush();
  await vi.waitFor(() => assert.equal(held.mock.calls.length, 1));
  metrics.count('msg:goBack');
  metrics.dispose();
  assert.deepEqual(readUsage(file).counts, { 'msg:goBack': 2 });
  release();
  await inFlight;
  held.mockRestore();
  assert.deepEqual(readUsage(file).counts, { 'msg:goBack': 2 }, 'an older asynchronous write replaced the newer body');
  assert.deepEqual(
    fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp')),
    [],
  );
});

test('a rename that fails during dispose leaves no temporary file', () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const file = metrics.fileFor('2026-11-07');
  // A folder where the file belongs makes the rename fail after the temporary file is written.
  fs.mkdirSync(file, { recursive: true });
  metrics.count('msg:goBack');
  metrics.dispose();
  assert.deepEqual(temporaryFiles(file), []);
});

test('a failed write retries on the write interval with no new count, and the retry stops at dispose', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const file = metrics.fileFor('2026-11-07');
  fs.mkdirSync(file, { recursive: true });
  const attempts = vi.spyOn(fs.promises, 'mkdir');
  const timers = vi.spyOn(globalThis, 'setTimeout');
  metrics.count('msg:goBack');
  await metrics.flush();
  assert.equal(attempts.mock.calls.length, 1);
  assert.equal(vi.getTimerCount(), 1, 'the failed write armed no retry');
  const retry = timers.mock.results.at(-1)!.value as NodeJS.Timeout;
  assert.equal(retry.hasRef(), false, 'the retry timer holds the host open');

  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS - 1);
  assert.equal(attempts.mock.calls.length, 1, 'the retry came within a minute of the failed write');
  await vi.advanceTimersByTimeAsync(1);
  await untilSettled(() => attempts.mock.calls.length === 2 && vi.getTimerCount() === 1);

  // The file's place clears, and the next retry writes with no new count.
  fs.rmdirSync(file);
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS - 1);
  assert.equal(fs.existsSync(file), false, 'a repeated failure retried within a minute');
  await vi.advanceTimersByTimeAsync(1);
  await untilSettled(() => fs.existsSync(file) && vi.getTimerCount() === 0);
  assert.deepEqual(readUsage(file).counts, { 'msg:goBack': 1 });
  attempts.mockRestore();
  timers.mockRestore();

  // A write that fails again at dispose leaves no timer behind.
  fs.rmSync(file);
  fs.mkdirSync(file);
  metrics.count('msg:goForward');
  await metrics.flush();
  assert.equal(vi.getTimerCount(), 1);
  metrics.dispose();
  assert.equal(vi.getTimerCount(), 0, 'a retry timer outlived dispose');
  assert.deepEqual(temporaryFiles(file), []);
});

test('expiry held past the write interval leaves one failed attempt, and its retry waits a full interval', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 23, 59, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  metrics.message({ type: 'painted', stage: 'railReady' } as PanelToHost);

  // The first write after midnight succeeds, then that day's expiry holds the write queue.
  let release!: (names: string[]) => void;
  const held = new Promise<string[]>((resolve) => {
    release = resolve;
  });
  const listing = vi.spyOn(fs.promises, 'readdir').mockImplementation((() => held) as never);
  vi.setSystemTime(new Date(2026, 10, 8, 0, 0, 1));
  metrics.count('msg:goBack');
  void metrics.flush();
  await untilSettled(() => listing.mock.calls.length === 1);

  // Every later write fails, because a folder takes the file's place.
  const file = metrics.fileFor('2026-11-08');
  fs.rmSync(file);
  fs.mkdirSync(file);
  const attempts = vi.spyOn(fs.promises, 'mkdir');
  metrics.count('msg:goForward');
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS);
  metrics.count('msg:refresh');
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS);
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS);
  assert.equal(attempts.mock.calls.length, 0, 'a write ran while expiry held the queue');

  release([]);
  await untilSettled(() => attempts.mock.calls.length >= 1 && vi.getTimerCount() === 1);
  assert.equal(attempts.mock.calls.length, 1, 'the writes queued during the hold each made an attempt');
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS - 1);
  assert.equal(attempts.mock.calls.length, 1, 'the retry came within a minute of the failed attempt');
  await vi.advanceTimersByTimeAsync(1);
  await untilSettled(() => attempts.mock.calls.length === 2);
  listing.mockRestore();
  attempts.mockRestore();
  metrics.dispose();
});

test('a deleted panel-usage folder stays deleted while the window keeps running', async () => {
  const { home, directory } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  fs.rmSync(directory, { recursive: true });
  metrics.count('msg:goBack');
  await metrics.flush();
  assert.equal(fs.existsSync(directory), false, 'a write recreated the folder');
  assert.equal(vi.getTimerCount(), 0, 'a missing folder kept the retry timer running');

  // The next count tries again, and the retry timer stays off.
  const attempts = vi.spyOn(fs.promises, 'mkdir');
  metrics.count('msg:goBack');
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS);
  await untilSettled(() => attempts.mock.calls.length === 1 && vi.getTimerCount() === 0);
  attempts.mockRestore();
  assert.equal(fs.existsSync(directory), false, 'the next count recreated the folder');

  metrics.count('msg:goBack');
  metrics.dispose();
  assert.equal(fs.existsSync(directory), false, 'the write on dispose recreated the folder');
});

test('expiry keeps day 89, deletes day 91, leaves other names, and runs once a day', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 12, 0, 0));
  const { home, directory } = usageHome();
  const daysAgo = (days: number) => usageDayName(new Date(2026, 10, 7 - days, 12).getTime());
  for (const name of [daysAgo(89), daysAgo(91), 'notes', '2026-02-30']) {
    fs.mkdirSync(path.join(directory, name));
    fs.writeFileSync(path.join(directory, name, 'w0.json'), '{}');
  }
  const metrics = openPanelUsageMetrics(home)!;
  await metrics.expireDue();
  assert.deepEqual(fs.readdirSync(directory).sort(), ['2026-02-30', daysAgo(89), 'notes'].sort());
  fs.mkdirSync(path.join(directory, daysAgo(120)));
  await metrics.expireDue();
  assert.ok(fs.existsSync(path.join(directory, daysAgo(120))), 'expiry ran twice on one day');
  vi.setSystemTime(new Date(2026, 10, 8, 0, 0, 1));
  await metrics.expireDue();
  assert.equal(fs.existsSync(path.join(directory, daysAgo(120))), false, 'expiry did not run on the next day');
  metrics.dispose();
});

test('a session list paint expires old folders, and a later write repeats it once a day without a new paint', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 12, 0, 0));
  const { home, directory } = usageHome();
  const daysAgo = (days: number) => usageDayName(new Date(2026, 10, 7 - days, 12).getTime());
  fs.mkdirSync(path.join(directory, daysAgo(91)));
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  // Before the first session list paint, a write leaves expiry alone.
  metrics.count('msg:goBack');
  await metrics.flush();
  assert.ok(fs.existsSync(path.join(directory, daysAgo(91))), 'a write before the first paint expired a folder');

  metrics.message({ type: 'painted', stage: 'railReady' } as PanelToHost);
  await vi.waitFor(() => assert.equal(fs.existsSync(path.join(directory, daysAgo(91))), false));

  // The same day's writes do not expire again.
  fs.mkdirSync(path.join(directory, daysAgo(120)));
  metrics.count('msg:goBack');
  await metrics.flush();
  assert.ok(fs.existsSync(path.join(directory, daysAgo(120))), 'expiry ran twice on one day');

  // On the next day a write alone expires, with no new paint.
  vi.setSystemTime(new Date(2026, 10, 8, 0, 0, 1));
  metrics.count('msg:goBack');
  await metrics.flush();
  assert.equal(fs.existsSync(path.join(directory, daysAgo(120))), false, 'a write on the next day did not expire');
  metrics.dispose();
});

test('the 201st distinct query adds to other', async () => {
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const queries = Array.from({ length: USAGE_QUERY_LIMIT }, (_, at) => `label:q${at}`);
  metrics.merge({}, queries);
  metrics.merge({}, ['label:q0', 'label:late', 'label:q0', 'label:late']);
  await metrics.flush();
  const written = readUsage(metrics.fileFor(usageDayName(Date.now())));
  assert.equal(Object.keys(written.queries).length, USAGE_QUERY_LIMIT);
  assert.equal(written.queries['label:q0'], 3);
  assert.equal(written.queries['label:late'], undefined);
  assert.equal(written.other, 2);
  metrics.dispose();
});

test('a new count key past the limit is dropped, and existing keys keep counting', async () => {
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  for (let at = 0; at < USAGE_KEY_LIMIT; at += 1) metrics.count(`msg:k${at}`);
  metrics.count('msg:late');
  metrics.merge({ 'msg:lateMerge': 3, 'msg:k0': 2 }, []);
  metrics.count('msg:k1');
  await metrics.flush();
  const { counts } = readUsage(metrics.fileFor(usageDayName(Date.now())));
  assert.equal(Object.keys(counts).length, USAGE_KEY_LIMIT);
  assert.equal(counts['msg:k0'], 3);
  assert.equal(counts['msg:k1'], 2);
  assert.equal(counts['msg:late'], undefined);
  assert.equal(counts['msg:lateMerge'], undefined);
  metrics.dispose();
});

test('a label editor refresh does not count, and a reader opening the editor does', async () => {
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  metrics.message({ type: 'labelEditor', session: 's1', refresh: true });
  metrics.message({ type: 'labelEditor', session: 's1' });
  await metrics.flush();
  assert.deepEqual(readUsage(metrics.fileFor(usageDayName(Date.now()))).counts, { 'msg:labelEditor': 1 });
  metrics.dispose();
});

test('a query repeated from another tab counts once, and an interleaved query counts again', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const firstTab: PanelToHost[] = [];
  const secondTab: PanelToHost[] = [];
  const first = createPageUsageMetrics((message) => firstTab.push(message), pageTimers);
  const second = createPageUsageMetrics((message) => secondTab.push(message), pageTimers);
  const deliver = (posted: PanelToHost[]) => {
    for (const message of posted.splice(0)) {
      if (message.type === 'panelUsageMetrics') metrics.merge(message.counts, message.queries);
    }
  };
  first.query('label:composer');
  first.flush();
  deliver(firstTab);
  second.query('label:composer');
  second.flush();
  deliver(secondTab);
  second.query('is:running');
  first.query('label:composer');
  second.flush();
  first.flush();
  deliver(secondTab);
  deliver(firstTab);
  await metrics.flush();
  assert.deepEqual(readUsage(metrics.fileFor('2026-11-07')).queries, { 'label:composer': 2, 'is:running': 1 });
  metrics.dispose();
});

test('a repeated query alone changes no count and writes nothing', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  metrics.merge({}, ['is:running']);
  await metrics.flush();
  const writes = vi.spyOn(fs.promises, 'mkdir');
  metrics.merge({}, ['is:running']);
  await vi.advanceTimersByTimeAsync(2 * USAGE_WRITE_MS);
  assert.equal(writes.mock.calls.length, 0, 'a repeated query started a write');
  writes.mockRestore();
  metrics.dispose();
});

test('the summary script totals every file, including query words that name Object members', () => {
  const { home, directory } = usageHome();
  const day = path.join(directory, '2026-11-07');
  fs.mkdirSync(day);
  const body = (one: number, two: number) =>
    `{"v":1,"counts":{"view:sort=latest":${one},"constructor":${two},"toString":${two},"__proto__":${two}},` +
    `"queries":{"constructor":${one},"toString":${one},"__proto__":${two},"label:composer":${two}},"other":${one}}`;
  fs.writeFileSync(path.join(day, 'w1.json'), body(2, 3));
  fs.writeFileSync(path.join(day, 'w2.json'), body(5, 7));
  fs.writeFileSync(path.join(day, 'w3.json'), 'unreadable');
  fs.writeFileSync(path.join(day, 'w1.json.1.tmp'), body(100, 100));
  const script = path.join(__dirname, '..', 'scripts', 'panel-usage-summary.mjs');
  const result = spawnSync(process.execPath, [script, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, ARC_HOME: home },
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.files, 2);
  assert.deepEqual(summary.days, { first: '2026-11-07', last: '2026-11-07', count: 1 });
  assert.equal(summary.counts['view:sort=latest'], 7);
  assert.equal(summary.counts.constructor, 10);
  assert.equal(summary.counts.toString, 10);
  assert.equal(summary.counts['__proto__'], 10);
  assert.equal(summary.topQueries.constructor, 7);
  assert.equal(summary.topQueries.toString, 7);
  assert.equal(summary.topQueries['__proto__'], 10);
  assert.equal(summary.topQueries['label:composer'], 10);
  assert.equal(summary.otherQueries, 7);
  assert.ok(!summary.unusedViewValues.includes('view:sort=latest'));
  assert.ok(summary.unusedViewValues.includes('view:sort=cost-desc'));
  assert.ok(summary.unusedViewValues.includes('view:window=6h'));
  // A day range keeps whole days, and focused time prints apart from the counts with each filter's share.
  const earlier = path.join(directory, '2026-11-06');
  const later = path.join(directory, '2026-11-08');
  fs.mkdirSync(earlier);
  fs.mkdirSync(later);
  fs.writeFileSync(path.join(earlier, 'w1.json'), '{"v":1,"counts":{"view:sort=latest":1000},"queries":{}}');
  fs.writeFileSync(
    path.join(later, 'w1.json'),
    '{"v":1,"counts":{"view:filter-ms=all":90000,"view:filter-ms=running":30000,"view:sort=latest":5},"queries":{}}',
  );
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, ARC_HOME: home } });
  const bounded = JSON.parse(run('--json', '--since', '2026-11-07', '--until=2026-11-07').stdout);
  assert.equal(bounded.counts['view:sort=latest'], 7);
  assert.deepEqual(bounded.focusedMilliseconds, {});
  assert.equal(bounded.until, '2026-11-07');
  assert.equal(JSON.parse(run('--json', '--until', '2026-11-06').stdout).counts['view:sort=latest'], 1000);
  const focused = JSON.parse(run('--json', '--since=2026-11-08').stdout);
  assert.deepEqual(focused.focusedMilliseconds, { all: 90_000, running: 30_000 });
  assert.deepEqual(focused.focusedShare, { all: 75, running: 25 });
  assert.equal(focused.counts['view:filter-ms=all'], undefined);
  const text = run('--since', '2026-11-08').stdout;
  assert.match(text, /Focused session list time \(0h 02m in all\)/);
  assert.match(text, /75%\s+all/);
  const unknown = run('--sinse', '2026-11-08');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown option --sinse/);
});

test('a prompt and a session name never reach the metrics file', async () => {
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const prompt = 'Prompt text that must stay private';
  const title = 'Private session name';
  const messages = [
    parsePanelToHost({ type: 'sendPrompt', text: prompt, session: 's1', revision: 1 }),
    parsePanelToHost({ type: 'renameSession', session: 's1', request: 1, title }),
    parsePanelToHost({ type: 'saveState', state: { railFilter: prompt } }),
  ];
  for (const message of messages) metrics.message(message as PanelToHost);
  await metrics.flush();
  const body = fs.readFileSync(metrics.fileFor(usageDayName(Date.now())), 'utf8');
  assert.deepEqual(JSON.parse(body).counts, { 'msg:sendPrompt': 1, 'msg:renameSession': 1 });
  assert.ok(!body.includes(prompt) && !body.includes(title), body);
  metrics.dispose();
});

test('a failed write keeps the counts for the next try and never throws', async () => {
  const { directory } = usageHome();
  const metrics = new PanelUsageMetrics(directory, { windowId: 'w1' });
  const day = usageDayName(Date.now());
  // A file where the day folder belongs makes the write fail.
  fs.writeFileSync(path.join(directory, day), '');
  metrics.count('msg:goBack');
  await metrics.flush();
  fs.rmSync(path.join(directory, day));
  await metrics.flush();
  assert.deepEqual(readUsage(metrics.fileFor(day)).counts, { 'msg:goBack': 1 });
  metrics.dispose();
  metrics.count('msg:goBack');
});

function chord(key: string, extra: Partial<ChordEvent> = {}): ChordEvent {
  return {
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    defaultPrevented: true,
    isComposing: false,
    ...extra,
  };
}

const pageTimers = {
  setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

test('a chord counts only when a panel handler consumed it, with modifiers in a fixed order', () => {
  const posted: PanelToHost[] = [];
  const page = createPageUsageMetrics((message) => posted.push(message), pageTimers);
  // The capture listener sees the key before any handler runs. A handler marks it consumed afterwards.
  const consumed = chord('Enter', { ctrlKey: true, defaultPrevented: false });
  page.key(consumed);
  consumed.defaultPrevented = true;
  page.key(chord('Enter', { ctrlKey: true, defaultPrevented: false }));
  page.key(chord('k', { metaKey: true, shiftKey: true, altKey: true, ctrlKey: true }));
  page.key(chord('a', { isComposing: true }));
  page.key(chord('Shift', { shiftKey: true }));
  page.key(chord(' '));
  page.flush();
  assert.deepEqual(posted, [
    {
      type: 'panelUsageMetrics',
      counts: { 'key:Ctrl+Enter': 1, 'key:Ctrl+Alt+Shift+Meta+K': 1, 'key:Space': 1 },
      queries: [],
    },
  ]);
  assert.equal(chordName(chord('Control', { ctrlKey: true })), null);
});

test('the page posts at most once every 5 seconds, and queries keep their commit order', async () => {
  const posted: PanelToHost[] = [];
  const page = createPageUsageMetrics((message) => posted.push(message), pageTimers);
  page.view('sort', 'cost-desc');
  page.query(' label:composer ');
  page.query('');
  page.count('key:Escape');
  await vi.advanceTimersByTimeAsync(USAGE_POST_MS - 1);
  assert.deepEqual(posted, []);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(posted, [
    {
      type: 'panelUsageMetrics',
      counts: { 'view:sort=cost-desc': 1, 'key:Escape': 1 },
      queries: ['label:composer'],
    },
  ]);
  await vi.advanceTimersByTimeAsync(10 * USAGE_POST_MS);
  assert.equal(posted.length, 1, 'the page posted with no changed count');
  page.query('is:running');
  page.query('is:running');
  page.query('label:composer');
  page.flush();
  assert.deepEqual(posted.at(-1), {
    type: 'panelUsageMetrics',
    counts: {},
    queries: ['is:running', 'is:running', 'label:composer'],
  });
  for (const message of posted) assert.ok(parsePanelToHost(message), 'the host refuses what the page posts');
});

test('a page whose shell lacks the recording option installs no listener and posts nothing', () => {
  const listeners: unknown[] = [];
  const posted: PanelToHost[] = [];
  const noDocument = { addEventListener() {}, removeEventListener() {} };
  const now = vi.fn<() => number>(() => 0);
  const off = startPageUsageMetrics(
    false,
    (message) => posted.push(message),
    pageTimers,
    (...args) => {
      listeners.push(args);
    },
    noDocument,
    { document: () => 'doc', now, visible: () => true, focused: () => true, onVisibility() {} },
  );
  assert.equal(off, undefined);
  assert.equal(now.mock.calls.length, 0);
  assert.deepEqual(listeners, []);
  assert.deepEqual(posted, []);
  let keydown: ((event: unknown) => void) | undefined;
  const on = startPageUsageMetrics(
    true,
    (message) => posted.push(message),
    pageTimers,
    (type, listener, capture) => {
      assert.equal(type, 'keydown');
      assert.equal(capture, true);
      keydown = listener;
    },
    noDocument,
  )!;
  keydown!(chord('Enter', { ctrlKey: true }));
  on.flush();
  assert.equal(posted.length, 1);
});

// The order a keydown visits the page's listeners: window capture, panel handlers, the document's
// listeners, then VS Code's own window listener, which cancels chords such as Ctrl+V.
test('a chord counts when a panel listener cancels it, not when the webview script does', () => {
  const posted: PanelToHost[] = [];
  const documentListeners = new Set<(event: unknown) => void>();
  let capture: ((event: unknown) => void) | undefined;
  const metrics = startPageUsageMetrics(
    true,
    (message) => posted.push(message),
    pageTimers,
    (_type, listener) => {
      capture = listener;
    },
    {
      addEventListener: (_type, listener) => documentListeners.add(listener),
      removeEventListener: (_type, listener) => documentListeners.delete(listener),
    },
  )!;
  const cancel = (event: ChordEvent) => {
    event.defaultPrevented = true;
  };
  const press = (event: ChordEvent, panelHandler?: (event: ChordEvent) => void) => {
    capture!(event);
    panelHandler?.(event);
    if (panelHandler === stopAfterCancel) return;
    for (const listener of [...documentListeners]) listener(event);
    if (event.key === 'V') cancel(event);
  };
  const stopAfterCancel = (event: ChordEvent) => cancel(event);
  press(chord('v', { ctrlKey: true, defaultPrevented: false, key: 'V' }));
  // A panel handler that stops propagation reaches neither the document nor VS Code's listener.
  press(chord('Z', { ctrlKey: true, defaultPrevented: false }), stopAfterCancel);
  // A document listener added after the metrics' listener still runs first, and its cancel counts.
  documentListeners.add((event) => cancel(event as ChordEvent));
  press(chord('K', { ctrlKey: true, defaultPrevented: false }));
  metrics.flush();
  assert.deepEqual(posted, [{ type: 'panelUsageMetrics', counts: { 'key:Ctrl+Z': 1, 'key:Ctrl+K': 1 }, queries: [] }]);
});

function focus(filter: UsageFilter, idle = 0, extra: Partial<UsageFocusReport> = {}): UsageFocusReport {
  return { document: 'a', active: true, filter, idle, ...extra };
}

test('focused time survives midnight, idle, tab switches and reload exactly once', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 23, 59, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  metrics.focusReport('a', focus('all'));
  vi.setSystemTime(new Date(2026, 10, 7, 23, 59, 50));
  metrics.focusReport('a', focus('all'));
  // The filter changes after midnight. The 10 seconds before midnight stay with the old day.
  vi.setSystemTime(new Date(2026, 10, 8, 0, 0, 30));
  metrics.focusReport('a', focus('running', 40_000));
  vi.setSystemTime(new Date(2026, 10, 8, 0, 1, 10));
  metrics.focusReport('a', focus('running', 0, { active: false }));
  await metrics.flush();
  assert.deepEqual(readUsage(metrics.fileFor('2026-11-07')).counts, { 'view:filter-ms=all': 60_000 });
  assert.deepEqual(readUsage(metrics.fileFor('2026-11-08')).counts, {
    'view:filter-ms=all': 30_000,
    'view:filter-ms=running': 40_000,
  });
  // A page with no activity for ten minutes counts 120 seconds and no more.
  vi.setSystemTime(new Date(2026, 10, 8, 9, 0, 0));
  metrics.focusReport('a', focus('active-2d'));
  vi.setSystemTime(new Date(2026, 10, 8, 9, 10, 0));
  metrics.focusReport('a', focus('active-2d', USAGE_IDLE_MS));
  assert.equal(metrics.snapshot().counts['view:filter-ms=active-2d'], USAGE_IDLE_MS);
  // Activity after the stop starts the interval again from its own report, with no catch-up.
  vi.setSystemTime(new Date(2026, 10, 8, 9, 20, 0));
  metrics.focusReport('a', focus('active-2d'));
  // A second page takes over. The first page's last 10 seconds settle once, and the second page counts to its end.
  vi.setSystemTime(new Date(2026, 10, 8, 9, 20, 10));
  metrics.focusReport('b', focus('all', 0, { document: 'b' }));
  vi.setSystemTime(new Date(2026, 10, 8, 9, 20, 25));
  metrics.focusReport('b', focus('all', 0, { document: 'b', active: false }));
  assert.equal(metrics.snapshot().counts['view:filter-ms=active-2d'], USAGE_IDLE_MS + 10_000);
  assert.equal(metrics.snapshot().counts['view:filter-ms=all'], 30_000 + 15_000);
  // A reload ends the old page. The new page counts its own time.
  vi.setSystemTime(new Date(2026, 10, 8, 9, 30, 0));
  metrics.focusReport('b', focus('all', 0, { document: 'b' }));
  vi.setSystemTime(new Date(2026, 10, 8, 9, 30, 10));
  metrics.stopFocus('b');
  vi.setSystemTime(new Date(2026, 10, 8, 9, 30, 40));
  metrics.focusReport('c', focus('all', 0, { document: 'c' }));
  vi.setSystemTime(new Date(2026, 10, 8, 9, 30, 48));
  metrics.stopFocus('c');
  vi.setSystemTime(new Date(2026, 10, 8, 9, 31, 48));
  metrics.count('key:Escape');
  assert.equal(metrics.snapshot().counts['view:filter-ms=all'], 30_000 + 15_000 + 10_000 + 8_000);
  metrics.dispose();
});

test('activity just before the idle stop keeps counting, and a clock that moves back counts from the new time', () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  metrics.focusReport('a', focus('all'));
  // Activity 117 seconds in reaches the host at 122 seconds, so the 2 seconds after the stop belong to the reader.
  vi.setSystemTime(new Date(2026, 10, 7, 10, 2, 2));
  metrics.focusReport('a', focus('all', 5_000));
  vi.setSystemTime(new Date(2026, 10, 7, 10, 2, 10));
  metrics.focusReport('a', focus('all', 0, { active: false }));
  assert.equal(metrics.snapshot().counts['view:filter-ms=all'], 130_000);
  // The clock moves back an hour. The page counts from the new time at once, and no second counts twice.
  vi.setSystemTime(new Date(2026, 10, 7, 11, 0, 0));
  metrics.focusReport('b', focus('running', 0, { document: 'b' }));
  vi.setSystemTime(new Date(2026, 10, 7, 11, 0, 10));
  metrics.focusReport('b', focus('running', 10_000));
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  metrics.focusReport('b', focus('running', 0));
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 30));
  metrics.focusReport('b', focus('running', 0, { active: false }));
  assert.equal(metrics.snapshot().counts['view:filter-ms=running'], 40_000);
  metrics.dispose();
});

test('focused time and starting settings never wait without a write timer', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const settings = { filter: 'all', window: '1h', sort: 'latest', group: 'time', rows: 'comfortable' } as const;
  const first = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  first.focusReport('a', focus('all', 0, { settings }));
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS);
  await untilSettled(() => fs.existsSync(first.fileFor('2026-11-07')));
  assert.equal(readUsage(first.fileFor('2026-11-07')).counts['view:start-sort=latest'], 1);
  first.dispose();
  // The last activity ends exactly at midnight, so the first event of the new day only moves the old day to its write.
  vi.setSystemTime(new Date(2026, 10, 7, 23, 58, 0));
  const second = openPanelUsageMetrics(home, { windowId: 'w2' })!;
  second.focusReport('a', focus('all'));
  vi.setSystemTime(new Date(2026, 10, 8, 0, 0, 30));
  second.focusReport('a', focus('all', 0, { active: false }));
  assert.deepEqual(second.snapshot().counts, {});
  await vi.advanceTimersByTimeAsync(USAGE_WRITE_MS);
  await untilSettled(() => fs.existsSync(second.fileFor('2026-11-07')));
  assert.deepEqual(readUsage(second.fileFor('2026-11-07')).counts, { 'view:filter-ms=all': 120_000 });
  second.dispose();
});

test('starting settings count once for each window and day, at the first recent use', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const settings = { filter: 'active-2d', window: '2d', sort: 'latest', group: 'time', rows: 'compact' } as const;
  const first = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const second = openPanelUsageMetrics(home, { windowId: 'w2' })!;
  // A report with no recent activity is not a use.
  first.focusReport('a', focus('active-2d', USAGE_IDLE_MS, { settings }));
  assert.deepEqual(Object.keys(first.snapshot().counts), []);
  first.focusReport('a', focus('active-2d', 0, { settings }));
  first.focusReport('a', focus('active-2d', 0, { settings: { ...settings, rows: 'comfortable' } }));
  second.focusReport('z', focus('active-2d', 0, { document: 'z', settings }));
  const started = {
    'view:start-filter=active-2d': 1,
    'view:start-window=2d': 1,
    'view:start-sort=latest': 1,
    'view:start-group=time': 1,
    'view:start-rows=compact': 1,
  };
  assert.deepEqual(first.snapshot().counts, started);
  assert.deepEqual(second.snapshot().counts, started);
  vi.setSystemTime(new Date(2026, 10, 8, 0, 5, 0));
  first.focusReport('a', focus('active-2d', 0, { settings: { ...settings, group: 'label' } }));
  first.focusReport('a', focus('active-2d', 0, { settings }));
  await first.flush();
  assert.deepEqual(readUsage(first.fileFor('2026-11-07')).counts['view:start-rows=compact'], 1);
  assert.deepEqual(first.snapshot().counts['view:start-group=label'], 1);
  assert.equal(first.snapshot().counts['view:start-group=time'], undefined);
  first.dispose();
  second.dispose();
});

test('a setting counts at its value once a day and at each change, and a path never reaches the file', () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const settings = { filter: 'all', window: '2d', sort: 'latest', group: 'time', rows: 'compact' } as const;
  const chosen: Partial<Record<SettingKey, unknown>> = {
    'autoCompact.whenIdle': true,
    'autoCompact.idleMinimum': 200_000,
    claudePath: '/home/reader/claude',
    'timeline.cardLayout': 'a value the reader typed',
  };
  metrics.readSetting = <K extends SettingKey>(key: K) => (chosen[key] ?? settingDefault(key)) as SettingType<K>;
  metrics.focusReport('a', focus('all', 0, { settings }));
  metrics.focusReport('a', focus('all', 0, { settings }));
  const started = metrics.snapshot().counts;
  for (const key of SETTING_KEYS)
    assert.equal(Object.keys(started).filter((name) => name.startsWith(`view:start-${key}=`)).length, 1, key);
  assert.equal(started['view:start-autoCompact.whenIdle=on'], 1);
  assert.equal(started['view:start-autoCompact.idleMinimum=200000'], 1);
  assert.equal(started['view:start-claudePath=custom'], 1);
  assert.equal(started['view:start-codexPath=default'], 1);
  assert.equal(started['view:start-timeline.cardLayout=other'], 1);
  chosen['autoCompact.whenIdle'] = false;
  metrics.settingsChanged((key) => key === 'autoCompact.whenIdle');
  const changes = Object.entries(metrics.snapshot().counts).filter(([name]) => name.startsWith('view:set-'));
  assert.deepEqual(changes, [['view:set-autoCompact.whenIdle=off', 1]]);
  assert.doesNotMatch(JSON.stringify(metrics.snapshot()), /reader/);
  metrics.dispose();
});

test('a session choice counts its direction, and a prompt box choice counts its control', () => {
  const { home } = usageHome();
  const metrics = openPanelUsageMetrics(home, { windowId: 'w1' })!;
  const idle = (on: boolean) => metrics.message({ type: 'compactWhenIdle', session: 's1', on, press: 1 });
  const pick = (control: string, value: string) =>
    metrics.message({ type: 'pick', control, agent: 'codex', session: 's1', model: 'm1', value });
  idle(true);
  idle(true);
  idle(false);
  pick('speed', 'fast');
  pick('speed', 'a value outside the list');
  pick('mcp', 'the name of a server');
  pick('agent', 'claude');
  pick('a control outside the list', 'on');
  assert.deepEqual(metrics.snapshot().counts, {
    'msg:compactWhenIdle': 3,
    'view:session-idle-compact=on': 2,
    'view:session-idle-compact=off': 1,
    'msg:pick': 5,
    'view:pick=speed': 2,
    'view:pick=mcp': 1,
    'view:pick=agent': 1,
  });
  metrics.dispose();
});

test('the page reports focused use on a state change at once, and activity on the scheduled post', async () => {
  vi.setSystemTime(new Date(2026, 10, 7, 10, 0, 0));
  const posted: PanelToHost[] = [];
  const page = createPageUsageMetrics((message) => posted.push(message), pageTimers, {
    document: () => 'doc',
    now: Date.now,
  });
  const settings = { filter: 'all', window: '1h', sort: 'latest', group: 'time', rows: 'comfortable' } as const;
  page.settingsFrom(() => settings);
  const focusOf = (at: number) => (posted[at] as { focus?: UsageFocusReport }).focus;
  page.state({ visible: true, focus: true });
  assert.equal(posted.length, 0, 'no list is shown yet');
  page.state({ list: true });
  assert.equal(posted.length, 1);
  assert.deepEqual(focusOf(0), { document: 'doc', active: true, filter: 'all', idle: USAGE_IDLE_MS });
  // The first activity reaches the host at once, with the settings.
  page.activity();
  assert.equal(posted.length, 2);
  assert.deepEqual(focusOf(1), { document: 'doc', active: true, filter: 'all', idle: 0, settings });
  // Later activity adds no post of its own until the scheduled post.
  for (let at = 0; at < 50; at += 1) {
    await vi.advanceTimersByTimeAsync(100);
    page.activity();
  }
  assert.equal(posted.length, 2);
  await vi.advanceTimersByTimeAsync(USAGE_POST_MS);
  assert.equal(posted.length, 3);
  assert.equal(focusOf(2)!.idle < USAGE_POST_MS, true);
  // The filter and the focus are state, so each posts once.
  page.filter('running');
  assert.equal(focusOf(3)!.filter, 'running');
  page.state({ focus: false });
  assert.equal(focusOf(4)!.active, false);
  page.state({ focus: false });
  assert.equal(posted.length, 5);
  // Activity while the page is not in focus posts nothing, and the first use after the 120 seconds posts at once.
  page.activity();
  page.state({ focus: true });
  assert.equal(posted.length, 6);
  await vi.advanceTimersByTimeAsync(USAGE_IDLE_MS + 1);
  page.activity();
  assert.equal(posted.length, 7);
  assert.equal(focusOf(6)!.idle, 0);
  page.end();
  assert.equal(focusOf(7)!.active, false);
  for (const message of posted) assert.ok(parsePanelToHost(message), 'the host refuses what the page posts');
});

test('the page counts session requests at their origin and refuses a key outside the closed lists', () => {
  const posted: PanelToHost[] = [];
  const page = createPageUsageMetrics((message) => posted.push(message), pageTimers, {
    document: () => 'doc',
    now: Date.now,
  });
  page.filter('active-2d');
  page.showFrom('list');
  page.outgoing({ type: 'showSession', session: 's1' });
  page.showFrom('search');
  page.outgoing({ type: 'showSession', session: 's2' });
  page.showFrom('a label the reader typed');
  page.outgoing({ type: 'showSession', session: 's3' });
  page.outgoing({ type: 'showSession', session: 's4', responseLink: true });
  page.outgoing({ type: 'showSession', session: 's5' });
  page.outgoing({ type: 'goBack' });
  page.count('view:popover=/home/reader');
  for (const name of ['popover-held=/home/reader', 'popover-held', 'card-age=1796000000000', 'older=s1'])
    page.count(`view:${name}`);
  for (const name of ['filter-ms=all', 'start-claudePath=custom', 'set-claudePath=custom', 'pick=speed'])
    page.count(`view:${name}`);
  page.count('view:session-idle-compact=on');
  page.count('view:card=expand');
  page.flush();
  assert.deepEqual((posted[0] as { counts: object }).counts, {
    'view:show=list-active-2d': 1,
    'view:show=search': 1,
    'view:show=other': 2,
    'view:show=response': 1,
    'view:card=expand': 1,
  });
  const skip = { type: 'panelUsageMetrics', counts: { 'idle-compact:skip=work': 1 }, queries: [] };
  assert.equal(parsePanelToHost(skip), null, 'a page can post a count that only the host writes');
});

test('a popover of a turn card counts as held after one second, and an opened turn counts its age', () => {
  const posted: PanelToHost[] = [];
  const now = vi.fn<() => number>(Date.now);
  const page = createPageUsageMetrics((message) => posted.push(message), pageTimers, { document: () => 'doc', now });
  const counts = () => {
    page.flush();
    return (posted.splice(0)[0] as { counts: object }).counts;
  };
  const after = (ms: number) => vi.setSystemTime(Date.now() + ms);
  // A turn card and a compaction card both have a key, and only the first has the turn class.
  const figure = (metric: string, card: 'turn' | 'compaction' | null = 'turn') =>
    ({
      dataset: { metric },
      closest: (selector: string) => (card && (card === 'turn' || !selector.includes('.turn')) ? {} : null),
    }) as unknown as HTMLElement;
  const outer = page.popover();
  const nested = page.popover();
  outer.onOpen(figure('cost'));
  after(999);
  outer.onClose();
  // A close with nothing open, and a popover outside a turn card, read no clock.
  outer.onClose();
  outer.onOpen(figure('context', null));
  outer.onClose();
  outer.onOpen(figure('cost', 'compaction'));
  outer.onClose();
  assert.equal(now.mock.calls.length, 2);
  // Another figure ends an opening, also a figure outside a turn card. Each renderer keeps its own opening.
  outer.onOpen(figure('context'));
  nested.onOpen(figure('rate'));
  after(1_000);
  outer.onOpen(figure('tools'));
  after(999);
  outer.onOpen(figure('files', null));
  after(1_000);
  outer.onClose();
  nested.onClose();
  outer.onOpen(figure('duration'));
  after(1_000);
  assert.deepEqual(counts(), {
    'view:popover=cost': 1,
    'view:popover=context': 1,
    'view:popover=rate': 1,
    'view:popover-held=context': 1,
    'view:popover=tools': 1,
    'view:popover-held=rate': 1,
    'view:popover=duration': 1,
  });
  const hour = 3_600_000;
  for (const age of [0, hour - 1, hour, 24 * hour - 1, 24 * hour, 168 * hour - 1, 168 * hour])
    page.card(true, Date.now() - age);
  page.card(true);
  page.card(true, 0);
  page.card(false, Date.now());
  assert.deepEqual(counts(), {
    'view:card=expand': 9,
    'view:card-age=hour': 2,
    'view:card-age=day': 2,
    'view:card-age=week': 2,
    'view:card-age=older': 1,
    'view:card=collapse': 1,
  });
});

test('restored, typed, combined and cleared filters classify by their terms', () => {
  assert.equal(usageFilterOf(''), 'all');
  assert.equal(usageFilterOf('   '), 'all');
  assert.equal(usageFilterOf(RAIL_LENS_WORDS.running), 'running');
  assert.equal(usageFilterOf(RAIL_LENS_WORDS.unread), 'unread');
  assert.equal(usageFilterOf(RAIL_LENS_WORDS.input), 'input');
  for (const [name, expected] of [
    ['1h', 'active-1h'],
    ['3h', 'active-3h'],
    ['6h', 'active-6h'],
    ['12h', 'active-12h'],
    ['today', 'active-today'],
    ['2d', 'active-2d'],
    ['5d', 'active-other'],
  ] as const) {
    const window = parseActiveWindow(name);
    assert.ok(window, name);
    assert.equal(usageFilterOf(railLensWords('active', window)), expected, name);
  }
  assert.equal(usageFilterOf('label:composer'), 'custom');
  assert.equal(usageFilterOf(`${RAIL_LENS_WORDS.running} label:composer`), 'custom');
  assert.equal(usageFilterOf(`${RAIL_LENS_WORDS.running} ${RAIL_LENS_WORDS.unread}`), 'custom');
  assert.equal(usageFilterOf('composer'), 'custom');
});
