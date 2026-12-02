import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, vi } from 'vitest';
import {
  CodexMetaCache,
  readCodexSessionMeta,
  readQualifiedCodexOpening,
  readRolloutStat,
  type CodexSessionMeta,
} from './codex';
import {
  CODEX_META_VERSION,
  CODEX_OPENINGS_FILE_IO,
  CodexOpeningsWriter,
  codexOpeningsAtStartup,
  loadCodexOpenings,
  localCodexOpeningsSave,
  saveCodexOpenings,
  storedCodexMetas,
  type CodexOpeningsFileIo,
  type CodexOpeningsSave,
  type CodexOpeningsSaveRequest,
} from './codexopenings';
import { loadDerivedCache, METADATA_GENERATIONS } from './derivedcache';
import { tempDir } from './temproot';

test('the shared writer retains the file identity captured by an opening read', async () => {
  const root = tempDir('codex-openings-');
  const rollout = path.join(root, 'rollout.jsonl');
  fs.writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { id: 'session', cwd: root } }) + '\n');
  const cache = new CodexMetaCache();
  const file = path.join(root, 'openings.json');
  const writer = new CodexOpeningsWriter(file, cache, false);
  writer.setWalk([rollout]);
  try {
    const opening = cache.get(rollout)!;
    writer.write();
    await writer.settled();
    assert.deepEqual(loadCodexOpenings(file)?.get(rollout), readCodexSessionMeta(rollout));
    assert.ok(opening.size! > 0);
    assert.ok(Number.isFinite(opening.mtimeMs));
    assert.ok(opening.fileIdentity?.dev !== undefined);
    assert.ok(opening.fileIdentity?.ino !== undefined);
  } finally {
    writer.dispose();
  }
});

test('an append keeps the revision and reaches the saved file at the next save', async () => {
  const root = tempDir('codex-openings-');
  const rollout = path.join(root, 'rollout.jsonl');
  const next = path.join(root, 'next.jsonl');
  const opening = JSON.stringify({ type: 'session_meta', payload: { id: 'session', cwd: root } }) + '\n';
  fs.writeFileSync(rollout, opening);
  const cache = new CodexMetaCache();
  const file = path.join(root, 'openings.json');
  const writer = new CodexOpeningsWriter(file, cache, false);
  writer.setWalk([rollout, next]);
  try {
    cache.get(rollout);
    writer.write();
    await writer.settled();
    const savedSize = loadCodexOpenings(file)?.get(rollout)?.size;
    const revision = cache.revision;
    fs.appendFileSync(rollout, '{}\n');
    const grown = fs.statSync(rollout).size;
    assert.ok(cache.get(rollout, () => assert.fail('append reads the opening'), readRolloutStat(rollout)));
    assert.equal(cache.revision, revision, 'an append moved the revision');
    assert.equal(cache.snapshot()[0][1].size, grown);
    writer.write();
    await writer.settled();
    assert.equal(loadCodexOpenings(file)?.get(rollout)?.size, savedSize, 'an append saved the file');
    fs.writeFileSync(next, opening);
    cache.get(next);
    writer.write();
    await writer.settled();
    assert.equal(loadCodexOpenings(file)?.get(rollout)?.size, grown);
  } finally {
    writer.dispose();
  }
});

test('growth of a colliding rollout keeps the revision, and a replacement moves it', () => {
  const root = tempDir('codex-openings-');
  const rollout = path.join(root, 'rollout.jsonl');
  const opening = JSON.stringify({ type: 'session_meta', payload: { id: 'session', cwd: root } }) + '\n';
  fs.writeFileSync(rollout, opening);
  const cache = new CodexMetaCache();
  const qualify = () => cache.install(rollout, readQualifiedCodexOpening(rollout)!.value);
  qualify();
  const revision = cache.revision;
  fs.appendFileSync(rollout, '{}\n');
  qualify();
  assert.equal(cache.revision, revision, 'growth of a colliding rollout moved the revision');
  assert.equal(cache.savedOpening(rollout)?.size, fs.statSync(rollout).size);
  fs.renameSync(rollout, `${rollout}.retired`);
  fs.writeFileSync(rollout, opening);
  qualify();
  assert.equal(cache.revision, revision + 1, 'a replacement left the revision still');
});

test.each(['shared', 'derived'] as const)(
  'the %s opening loader retains current and legacy file stats',
  async (source) => {
    const root = tempDir('codex-opening-loader-');
    const rollout = path.join(root, 'rollout.jsonl');
    fs.writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { id: 'session', cwd: root } }) + '\n');
    const current = readCodexSessionMeta(rollout)!;
    const { fileIdentity: _fileIdentity, ...legacy } = current;
    const { size: _size, mtimeMs: _mtimeMs, ...unmeasured } = legacy;
    const entries: CodexSessionMeta[] = [current, legacy, unmeasured];
    for (const meta of entries) {
      const file = path.join(root, `${source}.json`);
      fs.writeFileSync(
        file,
        JSON.stringify({
          version: METADATA_GENERATIONS.claude,
          codexMetaVersion: CODEX_META_VERSION,
          codexMetas: [{ file: rollout, meta }],
          titles: [],
        }),
      );
      const loaded = source === 'shared' ? loadCodexOpenings(file) : loadDerivedCache(file).codexMetas;
      assert.ok(loaded);
      assert.deepEqual(loaded.get(rollout), meta);
      const cache = new CodexMetaCache();
      cache.load(loaded);
      await cache.prime([rollout]);
      let reads = 0;
      assert.equal(cache.get(rollout, () => reads++, readRolloutStat(rollout))?.sessionId, 'session');
      assert.equal(reads, 0);
      assert.deepEqual(cache.snapshot()[0][1], current);
    }
  },
);

test('opening validation drops malformed file stats without dropping other rows', () => {
  const root = tempDir('codex-opening-validation-');
  const rollout = path.join(root, 'rollout.jsonl');
  fs.writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { id: 'session', cwd: root } }) + '\n');
  const meta = readCodexSessionMeta(rollout)!;
  const invalid = [
    { size: -1 },
    { size: 1.5 },
    { size: '10' },
    { mtimeMs: 'yesterday' },
    { mtimeMs: undefined },
    { fileIdentity: { dev: 'invalid' } },
    { fileIdentity: { ino: -1 } },
  ];
  const rows = storedCodexMetas({
    codexMetaVersion: CODEX_META_VERSION,
    codexMetas: [
      { file: rollout, meta },
      ...invalid.map((fields, index) => ({ file: `${index}.jsonl`, meta: { ...meta, ...fields } })),
    ],
  });
  assert.deepEqual([...rows], [[rollout, meta]]);
});

test('an opening load passes the size of the shared file once, and a missing file passes nothing', () => {
  const root = tempDir('codex-openings-read-');
  const rollout = path.join(root, 'café ☕.jsonl');
  fs.writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { id: 'session', cwd: root } }) + '\n');
  const meta = readCodexSessionMeta(rollout)!;
  const shared = path.join(root, 'openings.json');
  const text = JSON.stringify({ codexMetaVersion: CODEX_META_VERSION, codexMetas: [{ file: rollout, meta }] });
  fs.writeFileSync(shared, text, 'utf8');
  assert.notEqual(Buffer.byteLength(text), text.length, 'the shared file holds no character of several bytes');
  // The sizes that the load passed, and the size and the seed mark of the start from the same file.
  const sizes = (file: string) => {
    const read: number[] = [];
    loadCodexOpenings(file, (bytes) => read.push(bytes));
    const started = codexOpeningsAtStartup(file, undefined);
    return [read, started.readBytes, started.seeded] as const;
  };
  const size = Buffer.byteLength(text);
  assert.deepEqual(sizes(shared), [[size], size, false], 'the load passed another size or read count');
  assert.deepEqual(sizes(path.join(root, 'absent.json')), [[], null, true], 'a missing file passed a size');
  const malformed = '{"codexMetas": "é';
  fs.writeFileSync(shared, malformed, 'utf8');
  assert.deepEqual(
    sizes(shared),
    [[Buffer.byteLength(malformed)], Buffer.byteLength(malformed), true],
    'a malformed file did not pass its size once',
  );
});

// Opening rows that a test changes by hand. Each change moves the revision.
function heldRows(entries: Iterable<[string, CodexSessionMeta]> = []) {
  const rows = new Map(entries);
  return {
    rows,
    revision: 0,
    snapshot() {
      return [...rows];
    },
    set(file: string, meta: CodexSessionMeta) {
      rows.set(file, meta);
      this.revision++;
    },
    delete(file: string) {
      rows.delete(file);
      this.revision++;
    },
  };
}

// The text a save writes, merged step by step from the text it read: walked rows win, a walked row that the file lacks
// stays only if its rollout exists, a file row outside the walk stays only if its rollout exists, and rows sort by path.
function referenceText(
  text: string | null,
  rows: ReadonlyMap<string, CodexSessionMeta>,
  walked: Iterable<string>,
  exists: (rollout: string) => boolean,
): string {
  let disk = new Map<string, CodexSessionMeta>();
  if (text !== null) disk = storedCodexMetas(JSON.parse(text));
  const seen = new Set(walked);
  const merged = new Map<string, CodexSessionMeta>();
  for (const rollout of seen) {
    const stored = disk.get(rollout);
    const meta = rows.get(rollout) ?? stored;
    if (meta && (stored || exists(rollout))) merged.set(rollout, meta);
  }
  for (const [rollout, meta] of disk) if (!seen.has(rollout) && exists(rollout)) merged.set(rollout, meta);
  return JSON.stringify({
    codexMetaVersion: CODEX_META_VERSION,
    codexMetas: [...merged].map(([file, meta]) => ({ file, meta })).sort((a, b) => a.file.localeCompare(b.file)),
  });
}

// A rollout with an opening record, and its opening with the working directory `cwd`. Without `keep`, the rollout file
// is removed after the read.
function openingRollout(root: string, name: string, cwd: string, keep = true): [string, CodexSessionMeta] {
  const file = path.join(root, name);
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id: name, cwd } }) + '\n');
  const meta = readCodexSessionMeta(file)!;
  if (!keep) fs.unlinkSync(file);
  return [file, meta];
}

test('a save writes the bytes of the reference merge, and a later save sends only the changed rows and paths', async () => {
  const root = tempDir('codex-openings-merge-');
  const shared = path.join(root, 'cache', 'codex-openings.json');
  const [stored, storedOnDisk] = openingRollout(root, 'B-walked-stored.jsonl', '/disk');
  const [, storedInWindow] = openingRollout(root, 'B-walked-stored.jsonl', '/window');
  const [added, addedMeta] = openingRollout(root, 'a-walked-new.jsonl', '/window');
  const [missing, missingMeta] = openingRollout(root, 'c-walked-missing.jsonl', '/window', false);
  const [diskOnly, diskOnlyMeta] = openingRollout(root, 'D-walked-disk-only.jsonl', '/disk', false);
  const [outside, outsideMeta] = openingRollout(root, 'e-outside-present.jsonl', '/other');
  const [gone, goneMeta] = openingRollout(root, 'F-outside-gone.jsonl', '/other', false);
  const [accented, accentedMeta] = openingRollout(root, 'ä-walked.jsonl', '/window');
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  const diskRows: [string, CodexSessionMeta][] = [
    [stored, storedOnDisk],
    [diskOnly, diskOnlyMeta],
    [outside, outsideMeta],
    [gone, goneMeta],
  ];
  fs.writeFileSync(
    shared,
    JSON.stringify({
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: diskRows.map(([file, meta]) => ({ file, meta })),
    }),
  );
  const rows = heldRows([
    [stored, storedInWindow],
    [added, addedMeta],
    [missing, missingMeta],
    [accented, accentedMeta],
  ]);
  const requests: CodexOpeningsSaveRequest[] = [];
  const local = localCodexOpeningsSave();
  const writer = new CodexOpeningsWriter(shared, rows, true, undefined, {
    save: (request) => {
      requests.push(request);
      return local(request);
    },
  });
  try {
    let walk = [stored, added, missing, diskOnly, accented];
    writer.setWalk(walk);
    let expected = referenceText(fs.readFileSync(shared, 'utf8'), rows.rows, walk, fs.existsSync);
    writer.write();
    await writer.settled();
    assert.equal(fs.readFileSync(shared, 'utf8'), expected);
    // The window drops one row, reads a new one, and walks another set. The outside rollout disappears.
    const [later, laterMeta] = openingRollout(root, 'G-later.jsonl', '/window');
    rows.delete(added);
    rows.set(later, laterMeta);
    walk = [stored, missing, diskOnly, accented, later];
    writer.setWalk(walk);
    fs.unlinkSync(outside);
    expected = referenceText(fs.readFileSync(shared, 'utf8'), rows.rows, walk, fs.existsSync);
    writer.write();
    await writer.settled();
    assert.equal(fs.readFileSync(shared, 'utf8'), expected);
    assert.deepEqual(
      requests.map((request) => ({
        base: request.base,
        sequence: request.sequence,
        rows: request.rows.map(([file]) => file),
        removed: request.removed,
        walked: request.walked,
        unwalked: request.unwalked,
      })),
      [
        {
          base: 0,
          sequence: 1,
          rows: [stored, added, missing, accented],
          removed: [],
          walked: [stored, added, missing, diskOnly, accented],
          unwalked: [],
        },
        { base: 1, sequence: 2, rows: [later], removed: [added], walked: [later], unwalked: [added] },
      ],
    );
  } finally {
    writer.dispose();
  }
});

test('two saves requested while one runs give one more save with the newest rows', async () => {
  const root = tempDir('codex-openings-queue-');
  const shared = path.join(root, 'codex-openings.json');
  const [first, firstMeta] = openingRollout(root, 'first.jsonl', '/window');
  const [second, secondMeta] = openingRollout(root, 'second.jsonl', '/window');
  const [third, thirdMeta] = openingRollout(root, 'third.jsonl', '/window');
  const rows = heldRows([[first, firstMeta]]);
  const requests: CodexOpeningsSaveRequest[] = [];
  let release!: () => void;
  const local = localCodexOpeningsSave();
  const save: CodexOpeningsSave = async (request) => {
    requests.push(request);
    if (requests.length === 1) await new Promise<void>((resolve) => (release = resolve));
    return local(request);
  };
  const writer = new CodexOpeningsWriter(shared, rows, true, undefined, { save });
  try {
    writer.setWalk([first, second, third]);
    writer.write();
    rows.set(second, secondMeta);
    writer.write();
    rows.set(third, thirdMeta);
    writer.write();
    assert.equal(requests.length, 1, 'a save started while another save ran');
    release();
    await writer.settled();
    assert.equal(requests.length, 2, 'the saves requested during a save did not give exactly one more save');
    assert.deepEqual(
      requests[1].rows.map(([file]) => file),
      [second, third],
    );
    assert.deepEqual([...(loadCodexOpenings(shared)?.keys() ?? [])], [first, second, third]);
  } finally {
    writer.dispose();
  }
});

test('a save whose merge gives the text it read leaves the file as it is', async () => {
  const root = tempDir('codex-openings-unchanged-');
  const shared = path.join(root, 'codex-openings.json');
  const [rollout, meta] = openingRollout(root, 'rollout.jsonl', '/window');
  const rows = new Map([[rollout, meta]]);
  let replaced = 0;
  const replace = (temporary: string, target: string) => {
    replaced++;
    fs.renameSync(temporary, target);
  };
  assert.equal(await saveCodexOpenings(shared, rows, [rollout], replace), true);
  assert.equal(replaced, 1);
  assert.equal(await saveCodexOpenings(shared, rows, [rollout], replace), true);
  assert.equal(replaced, 1, 'a save with nothing to change rewrote the file');
  assert.deepEqual(fs.readdirSync(root).sort(), ['codex-openings.json', 'rollout.jsonl']);
  const [next, nextMeta] = openingRollout(root, 'next.jsonl', '/window');
  assert.equal(await saveCodexOpenings(shared, new Map([...rows, [next, nextMeta]]), [rollout, next], replace), true);
  assert.equal(replaced, 2);
});

test('an unchanged merge after another window took the lock over during the existence checks is not a save', async () => {
  const root = tempDir('codex-openings-takeover-');
  const shared = path.join(root, 'codex-openings.json');
  const [walked, walkedMeta] = openingRollout(root, 'Walked.jsonl', '/window');
  const [outside, outsideMeta] = openingRollout(root, 'outside.jsonl', '/other');
  const rows = new Map([[walked, walkedMeta]]);
  assert.equal(await saveCodexOpenings(shared, new Map([...rows, [outside, outsideMeta]]), [walked, outside]), true);
  const text = fs.readFileSync(shared, 'utf8');
  const lock = `${shared}.lock`;
  // The save pauses past the takeover age on its existence check, and another window takes the lock over meanwhile.
  const io: CodexOpeningsFileIo = {
    read: CODEX_OPENINGS_FILE_IO.read,
    exists: async (rollout) => {
      fs.writeFileSync(lock, 'another window');
      return CODEX_OPENINGS_FILE_IO.exists(rollout);
    },
  };
  assert.equal(
    await saveCodexOpenings(shared, rows, [walked], fs.renameSync, io),
    false,
    'a save without its lock saved',
  );
  assert.equal(fs.readFileSync(shared, 'utf8'), text);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'another window', 'the save removed the lock of the other window');
});

test('a row outside the walk whose rollout is a link to a missing target leaves the shared file', async () => {
  const root = tempDir('codex-openings-link-');
  const shared = path.join(root, 'codex-openings.json');
  const [walked, walkedMeta] = openingRollout(root, 'Walked.jsonl', '/window');
  const [dangling, danglingMeta] = openingRollout(root, 'Dangling-Link.jsonl', '/other', false);
  const [live, liveMeta] = openingRollout(root, 'live-Link.jsonl', '/other', false);
  const moved = path.join(root, 'Moved-Target');
  const kept = path.join(root, 'kept-target');
  fs.mkdirSync(moved);
  fs.mkdirSync(kept);
  // A junction on Windows and a symbolic link elsewhere, so neither needs elevated rights.
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(moved, dangling, kind);
  fs.symlinkSync(kept, live, kind);
  fs.rmdirSync(moved);
  assert.equal(await CODEX_OPENINGS_FILE_IO.exists(dangling), false, 'a link to a missing target exists');
  assert.equal(await CODEX_OPENINGS_FILE_IO.exists(live), true);
  fs.writeFileSync(
    shared,
    JSON.stringify({
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: [
        { file: dangling, meta: danglingMeta },
        { file: live, meta: liveMeta },
      ],
    }),
  );
  assert.equal(await saveCodexOpenings(shared, new Map([[walked, walkedMeta]]), [walked]), true);
  const saved = loadCodexOpenings(shared);
  assert.equal(saved?.has(dangling), false, 'the row of a missing rollout stayed');
  assert.ok(saved?.has(live));
  assert.ok(saved?.has(walked));
});

test('a row outside the walk whose rollout answers access but fails stat leaves the shared file on every host', async () => {
  const root = tempDir('codex-openings-access-');
  const shared = path.join(root, 'codex-openings.json');
  const [walked, walkedMeta] = openingRollout(root, 'Walked.jsonl', '/window');
  const [gone, goneMeta] = openingRollout(root, 'Gone-Target.jsonl', '/other', false);
  fs.writeFileSync(
    shared,
    JSON.stringify({ codexMetaVersion: CODEX_META_VERSION, codexMetas: [{ file: gone, meta: goneMeta }] }),
  );
  assert.ok(loadCodexOpenings(shared)?.has(gone));
  // The rollout answers as a link whose target is missing: `access` reaches the link and `stat` finds no target.
  const access = fs.promises.access;
  const stat = fs.promises.stat;
  const accessed = vi
    .spyOn(fs.promises, 'access')
    .mockImplementation((file, mode) => (file === gone ? Promise.resolve() : access(file, mode)));
  const stated = vi
    .spyOn(fs.promises, 'stat')
    .mockImplementation((file: fs.PathLike, options?: fs.StatOptions) =>
      file === gone
        ? Promise.reject(
            Object.assign(new Error(`ENOENT: no such file or directory, stat '${gone}'`), { code: 'ENOENT' }),
          )
        : stat(file, options),
    );
  try {
    assert.equal(await saveCodexOpenings(shared, new Map([[walked, walkedMeta]]), [walked]), true);
  } finally {
    accessed.mockRestore();
    stated.mockRestore();
  }
  const saved = loadCodexOpenings(shared);
  assert.equal(saved?.has(gone), false, 'the row of a rollout that access found and stat did not stayed');
  assert.ok(saved?.has(walked));
});
