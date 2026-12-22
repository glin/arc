import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import type { RateLimit, UsageReading } from '../../extension/src/agentwire.ts';
import { tempDir } from '../../extension/src/temproot.ts';
import { UsageRecorder, USAGE_STORE_DIRECTORY } from '../../extension/src/usagerecord.ts';
import { runUsage } from '../src/usage.ts';

const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
const RESETS = NOW / 1000 + 2 * 86_400 + 3 * 3_600;
const MINUTE = 60_000;

function limit(window: string, utilization: number, scope = '', resetsAtSeconds: number | null = RESETS): RateLimit {
  return { window, utilization, resetsAtSeconds, status: '', group: 'weekly', scope };
}

function reading(readAt: number, complete: boolean, limits: RateLimit[]): UsageReading {
  return { plan: 'max', limits, complete, spend: null, readAt };
}

// Each drain appends its own gzip member, so the store holds several members per day.
async function home(entries: [agent: string, reading: UsageReading][], root = tempDir('cli-usage-')): Promise<string> {
  for (const [agent, value] of entries) {
    const recorder = new UsageRecorder(path.join(root, 'usage', USAGE_STORE_DIRECTORY), { now: () => NOW });
    recorder.record(agent, value);
    await recorder.drain();
  }
  return root;
}

const run = (root: string, ...args: string[]) => runUsage(['--home', root, ...args], () => NOW);
const usage = async (root: string, ...args: string[]) => (await run(root, ...args)).output;
const storeOf = (root: string) => path.join(path.resolve(root), 'usage', USAGE_STORE_DIRECTORY);
const DAY = 86_400_000;

function slotOf(readAt: number): string {
  return String(Math.floor(readAt / DAY) % 30).padStart(2, '0');
}

test('usage prefers the newest complete reading over a newer incomplete one', async () => {
  const root = await home([
    ['claude', reading(NOW - 30 * MINUTE, true, [limit('seven_day', 0.4)])],
    ['claude', reading(NOW - 20 * MINUTE, true, [limit('seven_day', 0.5)])],
    ['claude', reading(NOW - 5 * MINUTE, false, [limit('seven_day', 0.9)])],
  ]);
  const { readings } = JSON.parse(await usage(root, '--json'));
  assert.equal(readings.length, 1);
  assert.equal(readings[0].utilization, 0.5);
  assert.equal(readings[0].complete, true);
  assert.equal(readings[0].readAt, NOW - 20 * MINUTE);
  assert.doesNotMatch(await usage(root), /incomplete/);
});

test('usage falls back to the newest incomplete reading and marks it', async () => {
  const root = await home([
    ['codex', reading(NOW - 30 * MINUTE, false, [limit('seven_day', 0.2)])],
    ['codex', reading(NOW - 10 * MINUTE, false, [limit('seven_day', 0.25)])],
  ]);
  const { readings } = JSON.parse(await usage(root, '--json'));
  assert.deepEqual(
    readings.map((value: { utilization: number; complete: boolean }) => [value.utilization, value.complete]),
    [[0.25, false]],
  );
  assert.match(await usage(root), /^codex +seven_day +25% .* \(10m ago\) incomplete$/m);
});

test('usage prints one line for each agent and window, and filters by agent', async () => {
  const root = await home([
    ['codex', reading(NOW - 90 * MINUTE, true, [limit('seven_day', 0.125), limit('five_hour', 1)])],
    ['claude', reading(NOW - 5 * MINUTE, true, [limit('weekly_all', 0.53), limit('weekly_scoped', 0.071, 'Fable')])],
  ]);
  assert.equal(
    await usage(root),
    [
      'Agent   Window                Used  Resets                           Read',
      'claude  weekly_all             53%  2026-11-08T15:00:00Z (in 2d 3h)  2026-11-06T11:55:00Z (5m ago)',
      'claude  weekly_scoped Fable   7.1%  2026-11-08T15:00:00Z (in 2d 3h)  2026-11-06T11:55:00Z (5m ago)',
      'codex   five_hour             100%  2026-11-08T15:00:00Z (in 2d 3h)  2026-11-06T10:30:00Z (1h 30m ago)',
      'codex   seven_day            12.5%  2026-11-08T15:00:00Z (in 2d 3h)  2026-11-06T10:30:00Z (1h 30m ago)',
    ].join('\n'),
  );
  const codex = JSON.parse(await usage(root, '--agent', 'codex', '--json')).readings;
  assert.deepEqual(
    codex.map((value: { agent: string; window: string }) => `${value.agent} ${value.window}`),
    ['codex five_hour', 'codex seven_day'],
  );
  await assert.rejects(usage(root, '--agent', 'gemini'), /--agent must be claude or codex/);
});

test('usage reports an empty or missing store and fails on an unsupported one', async () => {
  const missing = tempDir('cli-usage-');
  const directory = path.join(path.resolve(missing), 'usage', USAGE_STORE_DIRECTORY);
  assert.equal(await usage(missing), `No saved usage exists in ${directory}, where Arc saves usage readings.`);
  assert.deepEqual(JSON.parse(await usage(missing, '--json')).readings, []);
  fs.mkdirSync(directory, { recursive: true });
  assert.match(await usage(missing, '--agent', 'claude'), /^No saved claude usage exists in /);
  assert.equal((await run(missing)).status, 0);
  fs.writeFileSync(path.join(directory, 'format'), 'arc-usage-gzip-v9\n');
  assert.deepEqual(await run(missing), {
    output: `Problems in ${directory}:\n  format: Unsupported usage format.`,
    status: 1,
  });
});

test('usage prints the readable slots and names each unreadable slot', async () => {
  const good = NOW - 2 * DAY;
  const root = await home([
    ['claude', reading(good, true, [limit('seven_day', 0.5)])],
    ['claude', reading(NOW - 5 * MINUTE, true, [limit('seven_day', 0.9)])],
    ['codex', reading(NOW - DAY, true, [limit('seven_day', 0.3)])],
  ]);
  const directory = storeOf(root);
  const short = path.join(directory, `${slotOf(NOW)}.gz`);
  fs.truncateSync(short, fs.statSync(short).size - 5);
  fs.rmSync(path.join(directory, `${slotOf(NOW - DAY)}.gz`));
  const text = await run(root);
  assert.deepEqual(text, {
    output: [
      'Agent   Window     Used  Resets                           Read',
      'claude  seven_day   50%  2026-11-08T15:00:00Z (in 2d 3h)  2026-11-04T12:00:00Z (2d 0h ago)',
      '',
      `Problems in ${directory}:`,
      `  ${slotOf(NOW - DAY)}.gz: Unreadable usage payload.`,
      `  ${slotOf(NOW)}.gz: Unreadable usage payload.`,
    ].join('\n'),
    status: 0,
  });
  const json = await run(root, '--json');
  assert.equal(json.status, 0);
  assert.deepEqual(JSON.parse(json.output).problems, [
    { file: `${slotOf(NOW - DAY)}.gz`, message: 'Unreadable usage payload' },
    { file: `${slotOf(NOW)}.gz`, message: 'Unreadable usage payload' },
  ]);
  fs.rmSync(path.join(directory, `${slotOf(good)}.gz`));
  const none = await run(root, '--json');
  assert.equal(none.status, 1);
  assert.deepEqual(JSON.parse(none.output).readings, []);
  assert.equal(JSON.parse(none.output).problems.length, 3);
});

test('usage prints a reset time outside the date range as unknown and keeps the number in JSON', async () => {
  const root = await home([
    ['claude', reading(NOW - MINUTE, true, [{ ...limit('seven_day', 0.5), resetsAtSeconds: 8.64e12 + 1 }])],
  ]);
  assert.match(await usage(root), /^claude +seven_day +50% +unknown +2026-11-06T11:59:00Z \(1m ago\)$/m);
  assert.equal(JSON.parse(await usage(root, '--json')).readings[0].resetsAt, 8.64e12 + 1);
});

test('usage reports slot files without a format file as a missing format', async () => {
  const root = await home([['claude', reading(NOW - MINUTE, true, [limit('seven_day', 0.5)])]]);
  const directory = storeOf(root);
  fs.rmSync(path.join(directory, 'format'));
  assert.deepEqual(await run(root), {
    output: `Problems in ${directory}:\n  format: Missing usage format.`,
    status: 1,
  });
  assert.deepEqual(JSON.parse(await usage(root, '--json')).problems, [
    { file: 'format', message: 'Missing usage format' },
  ]);
});

test('usage reports a slot payload without its metadata file as missing metadata', async () => {
  const root = await home([['claude', reading(NOW - MINUTE, true, [limit('seven_day', 0.5)])]]);
  const directory = storeOf(root);
  fs.rmSync(path.join(directory, `${slotOf(NOW)}.json`));
  assert.deepEqual(await run(root), {
    output: `Problems in ${directory}:\n  ${slotOf(NOW)}.json: Missing usage metadata.`,
    status: 1,
  });
  assert.deepEqual(JSON.parse(await usage(root, '--json')).problems, [
    { file: `${slotOf(NOW)}.json`, message: 'Missing usage metadata' },
  ]);
});

test('usage JSON keeps the saved record fields with a schema version and build commit', async () => {
  const root = await home([['claude', reading(NOW - MINUTE, true, [limit('seven_day', 0.5)])]]);
  const output = JSON.parse(await usage(root, '--json'));
  assert.deepEqual(Object.keys(output), ['schemaVersion', 'buildCommit', 'directory', 'readings', 'problems']);
  assert.deepEqual(output.problems, []);
  assert.equal(output.schemaVersion, 1);
  assert.equal(output.buildCommit, 'unknown');
  assert.equal(output.directory, path.join(path.resolve(root), 'usage', USAGE_STORE_DIRECTORY));
  assert.deepEqual(output.readings, [
    {
      agent: 'claude',
      readAt: NOW - MINUTE,
      complete: true,
      plan: 'max',
      window: 'seven_day',
      group: 'weekly',
      scope: '',
      utilization: 0.5,
      resetsAt: RESETS,
      creditResetsAt: null,
      status: '',
    },
  ]);
});

const HOUR = 60 * MINUTE;
const windowsOf = (output: string) => JSON.parse(output).readings.map((value: { window: string }) => value.window);

test('usage leaves out a window that reset or that newer answers of the same form omit', async () => {
  const reset = (NOW - HOUR) / 1000;
  const weekly = [limit('weekly_all', 0.5), limit('weekly_scoped', 0.1, 'Fable')];
  const root = await home([
    ['claude', reading(NOW - 5 * HOUR, true, [limit('session', 1, '', reset), ...weekly])],
    ['claude', reading(NOW - 4 * HOUR, false, [limit('five_hour', 0.8, '', reset)])],
    ['claude', reading(NOW - 3 * HOUR, true, weekly)],
    ['claude', reading(NOW - 2 * HOUR, true, weekly)],
  ]);
  assert.deepEqual(windowsOf(await usage(root, '--json')), ['weekly_all', 'weekly_scoped']);
  assert.doesNotMatch(await usage(root), /session|five_hour/);

  // Before the reset time, the newer answers alone leave the session window out.
  const before = async () => windowsOf((await runUsage(['--home', root, '--json'], () => NOW - 90 * MINUTE)).output);
  assert.deepEqual(await before(), ['five_hour', 'weekly_all', 'weekly_scoped']);
  await home([['claude', reading(NOW - 100 * MINUTE, false, [limit('session', 0.2, '', reset)])]], root);
  assert.deepEqual(await before(), ['five_hour', 'session', 'weekly_all', 'weekly_scoped']);
});

test('usage keeps windows that a newer answer of another form does not cover', async () => {
  const root = await home([
    ['claude', reading(NOW - 3 * HOUR, true, [limit('weekly_all', 0.5), limit('weekly_scoped', 0.1, 'Fable')])],
    ['claude', reading(NOW - 2 * HOUR, false, [limit('seven_day_overage_included', 0.3)])],
    ['claude', reading(NOW - HOUR, true, [limit('seven_day', 0.6)])],
  ]);
  assert.deepEqual(windowsOf(await usage(root, '--json')), [
    'seven_day',
    'seven_day_overage_included',
    'weekly_all',
    'weekly_scoped',
  ]);
});

test('usage chooses among the readings of a window that are still current', async () => {
  const passed = (NOW - MINUTE) / 1000;
  const one = (minutes: number, complete: boolean, window: string, used: number, resets: number | null) =>
    ['claude', reading(NOW - minutes * MINUTE, complete, [limit(window, used, '', resets)])] as [string, UsageReading];
  const root = await home([
    one(60, true, 'ended', 0, null),
    one(50, true, 'ended', 1, passed),
    one(40, true, 'no_reset', 0.1, null),
    one(30, false, 'no_reset', 0.2, null),
    one(25, true, 'next_period', 1, passed),
    one(20, false, 'next_period', 0.3, RESETS),
    one(10, true, 'resets_now', 0.4, NOW / 1000),
    one(8, true, 'older_resets_later', 1, RESETS),
    one(5, true, 'older_resets_later', 0.05, passed),
  ]);
  const { readings } = JSON.parse(await usage(root, '--json'));
  assert.deepEqual(
    readings.map((value: { window: string; utilization: number }) => [value.window, value.utilization]),
    [
      ['next_period', 0.3],
      ['no_reset', 0.1],
    ],
  );
  assert.match(await usage(root), /^claude +no_reset +10% +unknown /m);
});

test('usage says that no current usage exists when it leaves out every window', async () => {
  const passed = (NOW - MINUTE) / 1000;
  const old = ['claude', reading(NOW - DAY, true, [limit('seven_day', 0.5, '', passed)])] as [string, UsageReading];
  const root = await home([old]);
  const left = 'Arc leaves out limits that have reset or that the account no longer reports.';
  assert.equal(await usage(root), `No current usage exists in ${storeOf(root)}. ${left}`);
  assert.equal(await usage(root, '--agent', 'claude'), `No current claude usage exists in ${storeOf(root)}. ${left}`);
  assert.match(await usage(root, '--agent', 'codex'), /^No saved codex usage exists in /);
  const json = await run(root, '--json');
  assert.equal(json.status, 0);
  assert.deepEqual(JSON.parse(json.output).readings, []);

  const cap = { usedMinor: 1, limitMinor: 2, utilization: 0.5, exponent: 2, currency: 'USD' };
  const capOnly = await home([['claude', { ...reading(NOW - MINUTE, true, []), spend: cap }]]);
  assert.match(await usage(capOnly), /^No saved usage exists in /);

  await home([['claude', reading(NOW - MINUTE, true, [limit('seven_day', 0.5, '', passed)])]], root);
  fs.rmSync(path.join(storeOf(root), `${slotOf(NOW - DAY)}.gz`));
  assert.equal(
    await usage(root),
    `Problems in ${storeOf(root)}:\n  ${slotOf(NOW - DAY)}.gz: Unreadable usage payload.`,
  );
});
