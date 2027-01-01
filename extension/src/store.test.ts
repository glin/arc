// Snapshot store and workspace cache behavior.
import { test } from 'vitest';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempDir } from './temproot.ts';
import { writeFileAtomically } from './atomicfile.ts';
import {
  createWorkspaceCacheRoot,
  readManifest,
  normalizedWorkspaceIdentity,
  sweepOldSessions,
  SNAPSHOT_KEEP_DAYS,
  storeRoot,
  fileDiffersOnDisk,
  workspaceCacheKey,
  WorkspaceCachePartition,
  FOLDERLESS_OWNER_FILE,
  FOLDERLESS_CLEANUP_LIMITS,
  linuxProcessStart,
} from './store.ts';

test('linuxProcessStart reads the state and start time after a process name that holds brackets', () => {
  const stat = (state: string) => `7 (name with ) brackets) ${state} ${Array(18).fill('0').join(' ')} 12345 0\n`;
  assert.deepEqual(linuxProcessStart(stat('S')), { state: 'S', start: '12345' });
  assert.deepEqual(linuxProcessStart(stat('Z')), { state: 'Z', start: '12345' });
  for (const text of ['', 'not a stat line', '7 (node) S 1 2']) assert.equal(linuxProcessStart(text), null);
});

test('readManifest rejects malformed roots and nested values', () => {
  const dir = tempDir('manifest-');
  const file = path.join(dir, 'manifest.json');
  const valid = {
    sessionId: 'session',
    cwd: null,
    title: 'A session',
    files: [{ path: 'C:\\work\\file.ts', snapshot: 'C:\\store\\baseline', isNew: false }],
  };
  const write = (value: unknown) => fs.writeFileSync(file, JSON.stringify(value));

  write(valid);
  assert.deepEqual(readManifest(file), valid);

  for (const value of [
    null,
    [],
    { ...valid, sessionId: 42 },
    { ...valid, cwd: false },
    { ...valid, title: 42 },
    { ...valid, files: {} },
    { ...valid, files: [null] },
    { ...valid, files: [{ ...valid.files[0], path: '' }] },
    { ...valid, files: [{ ...valid.files[0], snapshot: 42 }] },
    { ...valid, files: [{ ...valid.files[0], isNew: 'false' }] },
  ]) {
    write(value);
    assert.equal(readManifest(file), null);
  }

  fs.writeFileSync(file, '{');
  assert.equal(readManifest(file), null);
});

// A session dir under the store root, aged by its trigger file, holding one file that either
// still differs from its snapshot or matches it.
function makeAgedSession(root: string, name: string, ageDays: number, differs: boolean): void {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'baseline'), { recursive: true });
  const live = path.join(tempDir('wk-'), 'f.txt');
  const snap = path.join(dir, 'baseline', 'k');
  fs.writeFileSync(snap, 'BASE');
  fs.writeFileSync(live, differs ? 'CHANGED' : 'BASE');
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ sessionId: name, cwd: null, files: [{ path: live, snapshot: snap, isNew: false }] }),
  );
  const trig = path.join(dir, 'trigger');
  fs.writeFileSync(trig, '1');
  const t = new Date(Date.now() - ageDays * 86400000);
  fs.utimesSync(trig, t, t);
}

test('sweepOldSessions drops a session past the age cut and keeps one inside it', () => {
  const root = tempDir('arc-');
  makeAgedSession(root, 'old', 30, false);
  makeAgedSession(root, 'recent', 1, false);

  const removed = sweepOldSessions(root, 14, Date.now());
  assert.deepEqual(removed, ['old']);
  assert.equal(fs.existsSync(path.join(root, 'old')), false);
  assert.ok(fs.existsSync(path.join(root, 'recent')));
  assert.deepEqual(sweepOldSessions(root, 0, Date.now()), []); // disabled

  // The default sweep uses SNAPSHOT_KEEP_DAYS.
  const byDefault = tempDir('arc-');
  makeAgedSession(byDefault, 'past', SNAPSHOT_KEEP_DAYS + 10, false);
  makeAgedSession(byDefault, 'inside', SNAPSHOT_KEEP_DAYS - 10, false);
  assert.deepEqual(sweepOldSessions(byDefault), ['past']);
});

test('age alone ends a session, because nothing marks its files kept or reverted any more', () => {
  // Age expiry removes a session even when its live files still differ from the snapshots.

  const root = tempDir('arc-');
  makeAgedSession(root, 'old-and-differing', 30, true);
  makeAgedSession(root, 'recent-and-differing', 1, true);

  assert.deepEqual(sweepOldSessions(root, 14, Date.now()), ['old-and-differing']);
  assert.equal(fs.existsSync(path.join(root, 'old-and-differing')), false);
  assert.ok(fs.existsSync(path.join(root, 'recent-and-differing')));
});

test('read-only Stops renew retention for changed and reverted useful stores', { tags: ['subprocess'] }, () => {
  const home = tempDir('stop-retention-');
  const root = path.join(home, 'snapshots');
  const work = tempDir('stop-work-');
  const file = path.join(work, 'file.txt');
  const hook = path.join(__dirname, '../../plugins/arc-hooks/scripts/stop-manifest.cjs');
  const capture = path.join(__dirname, '../../plugins/arc-hooks/scripts/pretooluse-snapshot.cjs');
  const env = { ...process.env, ARC_HOME: home, ARC_IGNORE_ROOTS: '' };
  for (const reverted of [false, true]) {
    const session = String(reverted);
    fs.writeFileSync(file, 'BASE');
    execFileSync(process.execPath, [capture], {
      env,
      input: JSON.stringify({ session_id: session, cwd: work, tool_name: 'Edit', tool_input: { file_path: file } }),
    });
    fs.writeFileSync(file, 'EDIT');
    const stop = () =>
      execFileSync(process.execPath, [hook], { env, input: JSON.stringify({ session_id: session, cwd: work }) });
    stop();
    if (reverted) {
      fs.writeFileSync(file, 'BASE');
      stop();
    }
    const dir = path.join(root, session);
    const trigger = path.join(dir, 'trigger');
    const old = new Date(Date.now() - (SNAPSHOT_KEEP_DAYS + 1) * 86400000);
    fs.utimesSync(trigger, old, old);
    stop();
    assert.ok(fs.statSync(trigger).mtimeMs > old.getTime());
    assert.deepEqual(sweepOldSessions(root), []);
    assert.ok(fs.existsSync(path.join(dir, 'baseline')));
    assert.equal(readManifest(path.join(dir, 'manifest.json'))?.files.length, reverted ? 0 : 1);
  }
});

test('fileDiffersOnDisk: size short-circuit, equal-size compare, deleted and missing-snapshot cases', () => {
  const dir = tempDir('fd-');
  const p = (name: string, content: string | Buffer) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, content);
    return f;
  };

  // Different sizes establish a difference without reading file contents.
  assert.equal(fileDiffersOnDisk({ path: p('l1', 'longer'), snapshot: p('s1', 'x'), isNew: false }), true);
  // Equal sizes still require a content comparison.
  assert.equal(fileDiffersOnDisk({ path: p('l2', 'abc'), snapshot: p('s2', 'abd'), isNew: false }), true);
  // Identical contents have no difference.
  assert.equal(fileDiffersOnDisk({ path: p('l3', 'same'), snapshot: p('s3', 'same'), isNew: false }), false);
  // Two empty files have no difference.
  assert.equal(fileDiffersOnDisk({ path: p('l4', ''), snapshot: p('s4', ''), isNew: false }), false);
  // A deleted live file has no current contents to compare.
  assert.equal(fileDiffersOnDisk({ path: path.join(dir, 'gone'), snapshot: p('s5', 'x'), isNew: false }), false);
  // A directory replacing the live file has no file contents to compare.
  const asDir = path.join(dir, 'now-a-dir');
  fs.mkdirSync(asDir);
  assert.equal(fileDiffersOnDisk({ path: asDir, snapshot: p('s5b', 'x'), isNew: false }), false);
  // A missing snapshot supplies an empty baseline.
  assert.equal(fileDiffersOnDisk({ path: p('l6', 'x'), snapshot: path.join(dir, 'nosnap'), isNew: true }), true);
  // A difference after the first read chunk must still be detected.
  const big = Buffer.alloc(3 * 1024 * 1024, 7);
  const bigLive = p('l7', big);
  big[big.length - 1] = 8;
  assert.equal(fileDiffersOnDisk({ path: bigLive, snapshot: p('s7', big), isNew: false }), true);
});

test('ARC_HOME moves the store root, and snapshots sit below it', () => {
  const previousHome = process.env.ARC_HOME;
  const home = path.join(os.tmpdir(), 'arc-home-fixture');
  try {
    process.env.ARC_HOME = home;
    assert.equal(storeRoot(), path.join(home, 'snapshots'));
    delete process.env.ARC_HOME;
    assert.equal(storeRoot(), path.join(os.homedir(), '.arc', 'snapshots'));
  } finally {
    if (previousHome === undefined) {
      delete process.env.ARC_HOME;
    } else {
      process.env.ARC_HOME = previousHome;
    }
  }
});

// Workspace cache keys identify both the project spend index and derived session cache directories.

test('a workspace cache key keeps its exact value for a known identity', () => {
  assert.equal(
    workspaceCacheKey({ workspaceFile: null, folders: ['c:/work/repo'] }),
    '04a832f31447caa446b9726e4bd80f3e486611349bc482235d15eb6755f53a73',
  );
  assert.equal(
    workspaceCacheKey({ workspaceFile: 'c:/work/repo.code-workspace', folders: ['c:/work/a', 'c:/work/b'] }),
    '4eacfdfb1228c58516dcb5673856a4f34f14c6ff576dcc7f6bc2b437078cba08',
  );
});

test('equivalent workspace roots give one identity and one cache key', () => {
  // A lowercase drive letter names the same folder only where paths ignore case. Elsewhere
  // `C:` is an ordinary relative folder name, and `c:` is a different one.
  const drive = process.platform === 'win32' ? 'c:' : 'C:';
  const plain = normalizedWorkspaceIdentity([path.join('C:', 'Work', 'repo')]);
  const shaped = normalizedWorkspaceIdentity([
    path.join(drive, 'Work', 'repo') + path.sep,
    path.join('C:', 'Work', 'repo'),
  ]);
  assert.deepEqual(shaped, plain);
  assert.equal(workspaceCacheKey(shaped), workspaceCacheKey(plain));
  assert.notEqual(
    workspaceCacheKey(plain),
    workspaceCacheKey(normalizedWorkspaceIdentity([path.join('C:', 'Work', 'other')])),
  );
  assert.equal(workspaceCacheKey(normalizedWorkspaceIdentity([])), null);
});

test('a folderless window gets a fresh cache partition and a workspace reuses its own', () => {
  const root = tempDir('arc-cache-');
  try {
    const cache = path.join(root, 'cache');
    const first = createWorkspaceCacheRoot(cache, normalizedWorkspaceIdentity([]));
    const second = createWorkspaceCacheRoot(cache, normalizedWorkspaceIdentity([]));
    assert.notEqual(first, second, 'a folderless window must not reuse another window partition');
    assert.equal(fs.existsSync(cache), false, 'allocation must not create a cache directory');
    assert.ok(path.basename(first).startsWith('folderless-'));
    const identity = normalizedWorkspaceIdentity([path.join(root, 'repo')]);
    assert.equal(createWorkspaceCacheRoot(cache, identity), createWorkspaceCacheRoot(cache, identity));
    assert.equal(path.basename(createWorkspaceCacheRoot(cache, identity)), workspaceCacheKey(identity));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('folderless activations without writes leave no partitions and publish ownership before cache bytes', () => {
  const cache = path.join(tempDir('lazy-cache-'), 'cache');
  for (let i = 0; i < 100; i++) new WorkspaceCachePartition(cache, normalizedWorkspaceIdentity([])).close();
  assert.equal(fs.existsSync(cache), false);
  const first = new WorkspaceCachePartition(cache, normalizedWorkspaceIdentity([]));
  const second = new WorkspaceCachePartition(cache, normalizedWorkspaceIdentity([]));
  const fileOnly = new WorkspaceCachePartition(cache, { folders: [], workspaceFile: null });
  assert.notEqual(first.root, second.root);
  assert.notEqual(first.root, fileOnly.root);
  const write = (partition: WorkspaceCachePartition, flush = false) =>
    partition.write(() => {
      const owner = JSON.parse(fs.readFileSync(path.join(partition.root, FOLDERLESS_OWNER_FILE), 'utf8'));
      assert.equal(path.basename(partition.root), `folderless-${owner.generation}`);
      fs.writeFileSync(path.join(partition.root, 'data'), owner.generation);
    }, flush);
  write(first);
  write(second);
  assert.notEqual(
    fs.readFileSync(path.join(first.root, 'data'), 'utf8'),
    fs.readFileSync(path.join(second.root, 'data'), 'utf8'),
  );
  first.close(() => {
    assert.equal(
      first.write(() => assert.fail('new admission during flush')),
      false,
    );
    write(first, true);
  });
  assert.equal(
    first.write(() => assert.fail('closed admission')),
    false,
  );
  const old = first.root;
  first.resume();
  assert.notEqual(first.root, old);
  assert.equal(fs.existsSync(first.root), false);
  write(first);
  assert.ok(fs.existsSync(path.join(old, 'released.json')));
  first.close();
  second.close();
  fileOnly.close();
});

function ownedCacheFixture(cache: string): WorkspaceCachePartition {
  const partition = new WorkspaceCachePartition(cache, normalizedWorkspaceIdentity([]));
  partition.write(() => fs.writeFileSync(path.join(partition.root, 'data'), 'kept'));
  return partition;
}

test('a cache partition refuses a write through a linked folder', () => {
  const cache = tempDir('retained-cache-');
  const outside = tempDir('cache-link-target-');
  const linkedWriter = ownedCacheFixture(cache);
  fs.symlinkSync(outside, path.join(linkedWriter.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(
    () =>
      linkedWriter.write(
        () => assert.fail('write through linked descendant'),
        false,
        path.join(linkedWriter.root, 'linked', 'data'),
      ),
    /linked folder or file/,
  );
});

// Lost ownership must block the real atomic writer, which otherwise recreates parent folders.
test.each(['directory', 'missing', 'generation', 'pid', 'oversized'] as const)(
  'folderless ownership loss %s blocks later atomic writes and release',
  (loss) => {
    const cache = tempDir('lost-owner-cache-');
    const partition = ownedCacheFixture(cache);
    const file = path.join(partition.root, FOLDERLESS_OWNER_FILE);
    if (loss === 'directory') fs.renameSync(partition.root, `${partition.root}-saved`);
    else if (loss === 'missing') fs.unlinkSync(file);
    else if (loss === 'oversized') fs.writeFileSync(file, 'x'.repeat(FOLDERLESS_CLEANUP_LIMITS.ownerBytes + 1));
    else {
      const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (loss === 'generation') owner.generation = 'foreign';
      else owner.pid++;
      fs.writeFileSync(file, JSON.stringify(owner));
    }
    let writes = 0;
    const destination = path.join(partition.root, 'later.json');
    const write = () =>
      partition.write(() => {
        writes++;
        writeFileAtomically(destination, 'later');
      });
    assert.equal(write(), false, loss);
    partition.close(() => {
      assert.equal(
        partition.write(() => writeFileAtomically(destination, 'flush'), true),
        false,
        loss,
      );
    });
    assert.equal(writes, 0, loss);
    assert.equal(fs.existsSync(destination), false, loss);
    assert.equal(fs.existsSync(path.join(partition.root, 'released.json')), false, loss);
    if (loss === 'directory') assert.equal(fs.existsSync(partition.root), false);
  },
);

test('a linked cache root or partition is rejected before anything is written through it', () => {
  const root = tempDir('arc-cache-');
  try {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    const linkedCache = path.join(root, 'linked-cache');
    try {
      fs.symlinkSync(outside, linkedCache, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return;
    }
    assert.throws(
      () => createWorkspaceCacheRoot(linkedCache, normalizedWorkspaceIdentity([])),
      /linked folder or file/,
    );
    const cache = path.join(root, 'cache');
    const identity = normalizedWorkspaceIdentity([path.join(root, 'repo')]);
    const key = workspaceCacheKey(identity);
    assert.ok(key);
    fs.mkdirSync(cache, { recursive: true });
    fs.symlinkSync(outside, path.join(cache, key), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => createWorkspaceCacheRoot(cache, identity), /linked folder or file/);
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
