import assert from 'node:assert/strict';
import fsBuiltin, * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as path from 'node:path';
import { test, vi } from 'vitest';
import { ClaudeContextReads, SavedClaudeContext } from './claudecontext';
import { tempDir } from './temproot';

const reply = (tokens = 68_000) => ({
  totalTokens: tokens,
  rawMaxTokens: 1_000_000,
  model: 'claude-opus-5-6',
  isAutoCompactEnabled: true,
  categories: [
    { name: 'Messages', kind: 'used', tokens },
    { name: 'Free space', kind: 'free', tokens: 299_000 },
  ],
});

test('a saved reply survives a restart, and a save past the bound drops the oldest', () => {
  const root = path.join(tempDir('claude-context'), 'saved');
  const store = new SavedClaudeContext(root, 2);
  store.save('a', reply(), 1_000);
  const saved = new SavedClaudeContext(root).read('a')!;
  assert.deepEqual([saved.lastKnown, saved.capturedAt, saved.autoCompactLimit], [true, 1_000, 367_000]);
  store.save('a', { totalTokens: 'bad' }, 2_000);
  assert.equal(store.read('a')?.capturedAt, 1_000, 'an unusable reply replaced a measured one');
  const [first] = fs.readdirSync(root);
  fs.utimesSync(path.join(root, first), 1, 1);
  store.save('b', reply(), 3_000);
  assert.ok(store.read('a'));
  store.save('c', reply(), 4_000);
  assert.equal(store.read('a'), null);
  assert.ok(store.read('b') && store.read('c'));
  store.forget('b');
  assert.equal(store.read('b'), null);
  const [last] = fs.readdirSync(root);
  fs.writeFileSync(path.join(root, last), '{');
  assert.equal(store.read('c'), null);
});

test('context reads keep one request open for a session and save only what still describes it', async () => {
  const saves: unknown[][] = [];
  let now = 10;
  const reads = new ClaudeContextReads({ save: (...save) => void saves.push(save) }, () => now);
  const asked: { resolve(value: unknown): void; reject(error: Error): void }[] = [];
  const ask = () => new Promise<unknown>((resolve, reject) => asked.push({ resolve, reject }));
  const request = (generation: number, current = true) => ({
    session: 's',
    generation,
    ask,
    current: () => current,
    latest: () => true,
  });

  const turnEnd = reads.afterTurn(request(1), () => true);
  const popover = reads.read(request(1));
  const later = reads.read(request(2));
  assert.equal(asked.length, 1);
  now = 20;
  asked[0].resolve('one');
  assert.equal(await popover, 'one');
  await turnEnd;
  assert.deepEqual(saves, [['s', 'one', 10]], 'the save does not carry the time of the request');
  assert.equal(asked.length, 2);
  asked[1].reject(new Error('closed'));
  await assert.rejects(later);

  const failed = reads.afterTurn(request(3), () => true);
  asked[2].reject(new Error('closed'));
  await failed;
  await reads.afterTurn(request(4), () => false);
  assert.equal(asked.length, 3, 'a busy process was asked');
  let holds = true;
  const moved = reads.read({ ...request(5), current: () => holds });
  holds = false;
  asked[3].resolve('moved');
  await moved;
  assert.equal(saves.length, 1, 'a reply from a process that left the session was saved');
});

test('an outdated reply whose file cannot be deleted stays hidden until a later save', () => {
  const root = path.join(tempDir('claude-context'), 'saved');
  const store = new SavedClaudeContext(root);
  store.save('a', reply(), 1_000);
  const refused = vi.spyOn(fsBuiltin, 'rmSync').mockImplementation(() => {
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
  });
  syncBuiltinESMExports();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    store.forget('a');
    assert.equal(refused.mock.calls.length, 1);
  } finally {
    refused.mockRestore();
    syncBuiltinESMExports();
    warn.mockRestore();
  }
  assert.equal(fs.readdirSync(root).length, 1, 'the fixture deleted the outdated reply');
  assert.equal(store.read('a'), null, 'the outdated reply is still shown');
  store.save('a', reply(), 2_000);
  assert.equal(store.read('a')?.capturedAt, 2_000);
});

test('a waiting read asks only for a present session, and a popover gets an answer that a skipped turn-end read lacks', async () => {
  const saves: unknown[][] = [];
  const reads = new ClaudeContextReads({ save: (...save) => void saves.push(save) }, () => 1);
  const held = { current: true, latest: true, idle: true };
  const asked: ((value: unknown) => void)[] = [];
  const request = (generation: number, checked = false) => ({
    session: 's',
    generation,
    ask: () => new Promise<unknown>((resolve) => asked.push(resolve)),
    current: () => !checked || held.current,
    latest: () => !checked || held.latest,
  });
  for (const lost of ['current', 'latest'] as const) {
    const before = asked.length;
    const first = reads.read(request(1));
    const waiting = reads.read(request(2, true));
    held[lost] = false;
    asked[before]('first');
    assert.deepEqual([await first, await waiting], ['first', null]);
    assert.equal(asked.length, before + 1, `a waiting read asked after it lost its ${lost} session`);
    held[lost] = true;
  }

  // The popover joins the waiting turn-end read before a prompt starts.
  let before = asked.length;
  let first = reads.read(request(1));
  let turnEnd = reads.afterTurn(request(2), () => held.idle);
  const joined = reads.read(request(2));
  held.idle = false;
  asked[before]('first');
  await first;
  await vi.waitFor(() => assert.equal(asked.length, before + 2, 'the joined popover read was never asked'));
  asked[before + 1]('joined');
  assert.equal(await joined, 'joined');
  await turnEnd;

  // The popover asks in the same turn of the event loop in which the turn-end read skips its request.
  held.idle = true;
  before = asked.length;
  first = reads.read(request(1));
  let late: Promise<unknown> | undefined;
  turnEnd = reads.afterTurn(request(2), () => {
    if (held.idle) return true;
    queueMicrotask(() => {
      late = reads.read(request(2));
    });
    return false;
  });
  held.idle = false;
  asked[before]('first');
  await first;
  await turnEnd;
  await vi.waitFor(() => assert.equal(asked.length, before + 2, 'the popover shared the answer of a skipped read'));
  asked[before + 1]('late');
  assert.equal(await late, 'late');
});
