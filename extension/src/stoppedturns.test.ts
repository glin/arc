import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as path from 'node:path';
import {
  STOPPED_TURN_LIFETIME_MS,
  STOPPED_TURN_LIMIT,
  StoppedTurnStore,
  type StoppedTurn,
  type StoppedTurnFacts,
} from './stoppedturns';
import { tempDir } from './temproot';

const NOW = Date.UTC(2026, 10, 1);

function facts(session: string, stoppedAt = NOW, file = path.join(tempDir('Stopped-Source-'), `${session}.jsonl`)) {
  return {
    agent: 'claude',
    session,
    file,
    revision: { size: 10, mtimeMs: NOW - 1, dev: '1', ino: '2' },
    stoppedAt,
    pid: 4242,
    exitConfirmed: false,
  } satisfies StoppedTurnFacts;
}

const names = (root: string) => fs.readdirSync(root).filter((name) => name.endsWith('.json'));

// The token of the record that a new window reads for the session.
function readToken(root: string, session: string): string | undefined {
  const reader = new StoppedTurnStore(root, () => NOW);
  reader.reload();
  return reader.records.get(`claude:${session}`)?.token;
}

// Runs `between` once, inside the next call of the file operation and before the operation itself.
function inside(name: 'unlinkSync' | 'renameSync', between: () => void): () => void {
  const original = fs[name] as (...args: unknown[]) => unknown;
  let pending = true;
  const spy = vi.spyOn(fs, name).mockImplementation((...args: unknown[]) => {
    if (pending) {
      pending = false;
      between();
    }
    return original.apply(fs, args);
  });
  syncBuiltinESMExports();
  return () => {
    spy.mockRestore();
    syncBuiltinESMExports();
  };
}

test('stop records reach a new window and keep mixed-case session ids apart', () => {
  const root = tempDir('Stopped-Turns-');
  const upper = new StoppedTurnStore(root, () => NOW).save(facts('Sess'))!;
  const lower = new StoppedTurnStore(root, () => NOW).save(facts('sess'))!;
  const reader = new StoppedTurnStore(root, () => NOW);
  assert.equal(reader.reload(), true);
  assert.deepEqual(reader.records.get('claude:Sess'), upper);
  assert.deepEqual(reader.records.get('claude:sess'), lower);
  assert.equal(names(root).length, 2);
  assert.equal(reader.reload(), false, 'an unchanged directory changes no record');
});

test('a clear with a stale token leaves the newer record of another window', () => {
  const root = tempDir('Stopped-Turns-');
  const first = new StoppedTurnStore(root, () => NOW);
  const stale = first.save(facts('Sess'))!;
  const other = new StoppedTurnStore(root, () => NOW);
  const newer = other.save({ ...facts('Sess', NOW + 1), exitConfirmed: true })!;
  first.clear(stale);
  assert.equal(names(root).length, 1, 'the newer record stays');
  const reader = new StoppedTurnStore(root, () => NOW);
  reader.reload();
  assert.equal(reader.records.get('claude:Sess')?.token, newer.token);
  other.clear(newer);
  assert.deepEqual(names(root), []);
});

test('a reload removes expired records and the oldest past the limit after each save, and skips malformed and oversized files', () => {
  const root = tempDir('Stopped-Turns-');
  const store = new StoppedTurnStore(root, () => NOW);
  store.save(facts('expired', NOW - STOPPED_TURN_LIFETIME_MS - 1));
  store.save(facts('kept', NOW - STOPPED_TURN_LIFETIME_MS));
  fs.writeFileSync(path.join(root, `${'a'.repeat(64)}.${randomUUID()}.json`), '{"version":1');
  fs.writeFileSync(path.join(root, `${'b'.repeat(64)}.${randomUUID()}.json`), ' '.repeat(9000));
  const reader = new StoppedTurnStore(root, () => NOW);
  reader.reload();
  assert.deepEqual([...reader.records.keys()], ['claude:kept'], 'a reload skips an expired record');
  assert.equal(names(root).length, 3, 'only the expired record is removed');

  const full = tempDir('Stopped-Turns-Full-');
  const writer = new StoppedTurnStore(full, () => NOW);
  const file = facts('shared').file;
  for (let index = 0; index <= STOPPED_TURN_LIMIT; index++) writer.save(facts(`s${index}`, NOW - index, file));
  const capped = new StoppedTurnStore(full, () => NOW);
  capped.reload();
  assert.equal(capped.records.size, STOPPED_TURN_LIMIT);
  assert.equal(capped.records.has(`claude:s${STOPPED_TURN_LIMIT}`), false, 'the oldest record goes first');
  assert.equal(names(full).length, STOPPED_TURN_LIMIT);
  // A later save past the limit removes the oldest record at the next reload of any window.
  writer.save(facts('later', NOW + 1, file));
  capped.reload();
  assert.equal(capped.records.size, STOPPED_TURN_LIMIT);
  assert.equal(
    capped.records.has(`claude:s${STOPPED_TURN_LIMIT - 1}`),
    false,
    'the oldest record goes after a later save',
  );
  assert.equal(names(full).length, STOPPED_TURN_LIMIT);
});

test('a stop needs a supported file identity when it is saved and when it is read', () => {
  const root = tempDir('Stopped-Turns-');
  const store = new StoppedTurnStore(root, () => NOW);
  assert.equal(
    store.save({
      ...facts('Sess'),
      revision: { size: 10, mtimeMs: NOW - 1, dev: '1', ino: '0' },
    }),
    undefined,
  );
  const saved = store.save(facts('Sess'))!;
  const file = path.join(root, names(root)[0]);
  fs.writeFileSync(file, JSON.stringify({ ...saved, revision: { ...saved.revision, ino: 0 } }));
  const reader = new StoppedTurnStore(root, () => NOW);
  reader.reload();
  assert.equal(reader.records.size, 0, 'a record file with a zero inode names no stop');
});

// Each platform keeps the transcript path exactly as discovery listed it, with its letter case.
test.each([
  [
    'Windows',
    path.win32,
    'C:\\Users\\Reader\\.Claude\\Projects\\Repo\\Sess.jsonl',
    ['Users\\Reader\\Sess.jsonl', 'Sess.jsonl'],
  ],
  [
    'macOS',
    path.posix,
    '/Users/Reader/.Claude/Projects/Repo/Sess.jsonl',
    ['Users/Reader/Sess.jsonl', 'C:\\Users\\Reader\\Sess.jsonl'],
  ],
  [
    'Linux',
    path.posix,
    '/home/Reader/.Codex/Sessions/Rollout-Sess.jsonl',
    ['home/Reader/Rollout-Sess.jsonl', 'D:\\Home\\Rollout-Sess.jsonl'],
  ],
] as const)(
  'a %s stop keeps an absolute mixed-case transcript path and refuses a relative or foreign one',
  (_platform, paths, absolute, refused) => {
    const root = tempDir('Stopped-Turns-');
    const store = new StoppedTurnStore(root, () => NOW, undefined, paths);
    for (const file of refused) assert.equal(store.save(facts('Refused', NOW, file)), undefined, file);
    assert.ok(store.save(facts('Sess', NOW, absolute)));
    const reader = new StoppedTurnStore(root, () => NOW, undefined, paths);
    reader.reload();
    assert.equal(reader.records.get('claude:Sess')?.file, absolute);
    assert.equal(reader.records.size, 1);
  },
);

test('a confirmation brings back no removed record and leaves a newer record of another window', () => {
  const root = tempDir('Stopped-Turns-');
  const closing = new StoppedTurnStore(root, () => NOW);
  const other = new StoppedTurnStore(root, () => NOW);
  const exit = { size: 11, mtimeMs: NOW, dev: '1', ino: '2' };
  const removed = closing.save(facts('Removed'))!;
  other.clear(removed);
  assert.equal(closing.confirm(removed, exit), false);
  assert.deepEqual(names(root), [], 'a removed record stays removed');
  const replaced = closing.save(facts('Replaced'))!;
  const newer = other.save(facts('Replaced', NOW + 1))!;
  closing.confirm(replaced, exit);
  const kept = closing.save(facts('Kept'))!;
  assert.equal(closing.confirm(kept, exit), true);
  const reader = new StoppedTurnStore(root, () => NOW);
  reader.reload();
  assert.equal(reader.records.get('claude:Replaced')?.token, newer.token, 'a newer record stays');
  assert.deepEqual(reader.records.get('claude:Kept'), {
    ...kept,
    revision: exit,
    exitConfirmed: true,
  });
});

test('reload lists the folder again only after its modification time moves', () => {
  const root = tempDir('Stopped-Turns-');
  const saved = new StoppedTurnStore(root, () => NOW).save(facts('Sess'))!;
  const settled = new Date(NOW - 10_000);
  fs.utimesSync(root, settled, settled);
  const reader = new StoppedTurnStore(root, () => NOW);
  assert.equal(reader.reload(), true);
  // A write in place moves no directory entry, so a settled folder is not listed again.
  const file = path.join(root, names(root)[0]);
  fs.writeFileSync(file, JSON.stringify({ ...saved, token: 'in-place' }));
  fs.utimesSync(root, settled, settled);
  assert.equal(reader.reload(), false);
  assert.equal(reader.records.get('claude:Sess')?.token, saved.token);
  const newer = new StoppedTurnStore(root, () => NOW).save(facts('Sess', NOW + 1))!;
  assert.equal(reader.reload(), true, 'a save adds a directory entry');
  assert.equal(reader.records.get('claude:Sess')?.token, newer.token);
});

test('a failed listing leaves the folder to list again, and an unchanged folder still drops an expired record', () => {
  const root = tempDir('Stopped-Turns-');
  let now = NOW;
  const saved = new StoppedTurnStore(root, () => now).save(facts('Sess', NOW - STOPPED_TURN_LIFETIME_MS + 1_000))!;
  const settled = new Date(NOW - 10_000);
  fs.utimesSync(root, settled, settled);
  const reader = new StoppedTurnStore(root, () => now);
  const list = fs.readdirSync;
  const refused = vi.spyOn(fs, 'readdirSync').mockImplementation(() => {
    throw Object.assign(new Error('refused'), { code: 'EACCES' });
  });
  syncBuiltinESMExports();
  try {
    assert.equal(reader.reload(), false);
  } finally {
    refused.mockRestore();
    syncBuiltinESMExports();
  }
  assert.equal(fs.readdirSync, list);
  assert.equal(reader.reload(), true, 'the folder lists again after a failed listing');
  assert.equal(reader.records.get('claude:Sess')?.token, saved.token);
  now = NOW + 1_000;
  assert.equal(reader.reload(), false, 'a record inside its lifetime stays');
  now = NOW + 1_001;
  assert.equal(reader.reload(), true, 'a record past its lifetime goes while the folder is unchanged');
  assert.equal(reader.records.size, 0);
});

// Each window writes and removes only the files of its own tokens, so no interleaving of two windows loses the newer
// record or brings back a removed one.
test('two windows that interleave a clear, a confirmation and a save keep the newer record', () => {
  const root = tempDir('Stopped-Turns-');
  const first = new StoppedTurnStore(root, () => NOW);
  const other = new StoppedTurnStore(root, () => NOW);
  const exit = { size: 11, mtimeMs: NOW, dev: '1', ino: '2' };
  let newer: StoppedTurn | undefined;
  const stale = first.save(facts('Cleared'))!;
  let restore = inside('unlinkSync', () => (newer = other.save(facts('Cleared', NOW + 1))));
  try {
    first.clear(stale);
  } finally {
    restore();
  }
  assert.equal(readToken(root, 'Cleared'), newer!.token, 'a save during a clear stays');
  const confirmed = first.save(facts('Confirmed'))!;
  restore = inside('renameSync', () => (newer = other.save(facts('Confirmed', NOW + 1))));
  try {
    assert.equal(first.confirm(confirmed, exit), true);
  } finally {
    restore();
  }
  assert.equal(readToken(root, 'Confirmed'), newer!.token, 'a save during a confirmation stays');
  const removed = first.save(facts('Removed'))!;
  restore = inside('renameSync', () => other.clear(removed));
  try {
    first.confirm(removed, exit);
  } finally {
    restore();
  }
  assert.equal(
    readToken(root, 'Removed'),
    undefined,
    'a confirmation brings back no record that another window removed',
  );
});
