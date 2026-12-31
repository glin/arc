import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { tempDir } from './temproot';
import {
  DispatchLaunchClosed,
  DispatchReceipts,
  outsideDispatchStorage,
  safeDispatchPath,
  type DispatchEvent,
  type StandaloneOptions,
} from './dispatchreceipts';
import { HostedDispatch, type SavedDispatchResponse } from './dispatchhost';
import { payloadSha256 } from './sessionwrites';
import { openReadWindow, closeReadWindow } from './readmeter';
import type { NativeEvent } from './agentwire';
import { claudeBlockedCalls, claudeDenialFields } from './claudedenials';
import { savedDispatchResponse, savedDispatchRevision, SESSION_READ_LIMITS } from './sessionreads';
import { revisionOf, type SessionFile } from './transcript';
import { ClaudeWire } from './claudewire';
import { comparableKeyPath, writtenKeyPath } from './repositorykey';
import type { DispatchLaunchProof, DispatchRelationshipAllowance, DispatchRelationshipStep } from './dispatchreceipts';

const origin = 'a'.repeat(24);
const session = 'aaaaaaaa-1111-2222-3333-444444444444';
const turn = 'bbbbbbbb-1111-2222-3333-444444444444';
const ending: Extract<NativeEvent, { kind: 'rootEnd' }> = {
  kind: 'rootEnd',
  provider: 'codex',
  sessionId: session,
  turnId: turn,
  generation: null,
  evidence: {},
  success: true,
};
const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  vi.useRealTimers();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});
function scratch(prefix: string) {
  const directory = tempDir(prefix);
  homes.push(directory);
  return directory;
}
function fixture(completion: 'manual' | 'wait' = 'manual', alias: string | null = null, prompt = 'review') {
  const home = scratch('arc-dispatch-');
  const receipts = new DispatchReceipts(home);
  const launch = receipts.reserve({
    origin,
    requester: { provider: 'codex', id: session },
    policy: null,
    promptSha256: payloadSha256(prompt),
    completion,
    alias,
  });
  return { home, receipts, launch };
}
function report(receipts: DispatchReceipts, id: string, text = 'Report'): DispatchEvent {
  return receipts.publish(
    id,
    { outcome: 'succeeded', availability: 'available', nativeEnding: ending, askId: null },
    text,
  );
}
function settings(home: string, standalone: Partial<StandaloneOptions> = {}): StandaloneOptions {
  const provider = standalone.provider ?? 'codex';
  return {
    provider,
    command: provider,
    args: [],
    cwd: home,
    model: 'test',
    effort: 'high',
    name: 'test',
    agentRun: false,
    background: false,
    sessionHint: null,
    logAlias: path.join(home, 'live.log'),
    deadlineMs: 10_000,
    ...standalone,
  };
}
function standaloneFixture(standalone: Partial<StandaloneOptions> = {}) {
  const fx = fixture();
  const launch = fx.receipts.reserve({
    ...fx.launch,
    transport: 'standalone',
    standalone: settings(fx.home, standalone),
  });
  return { ...fx, standalone: launch };
}

function joinedFixture(joined?: string) {
  const fx = fixture();
  const launch = fx.receipts.reserve(
    {
      ...fx.launch,
      transport: 'standalone',
      standalone: settings(fx.home, { provider: 'claude', args: ['-p', '--add-dir', fx.home], logAlias: null }),
    },
    joined,
  );
  return { ...fx, standalone: launch, directory: path.join(fx.receipts.root, launch.launchId) };
}

test('a reservation with joined instructions saves them beside the receipt and passes their path', () => {
  const { receipts, standalone, directory, home } = joinedFixture('Joined rule ✓.');
  const file = receipts.artifact(standalone.launchId, 'instructions.md');
  assert.equal(file, path.join(directory, 'instructions.md'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'Joined rule ✓.');
  assert.deepEqual(receipts.launch(standalone.launchId).standalone!.args, [
    '-p',
    '--add-dir',
    home,
    '--append-system-prompt-file',
    file,
  ]);
  assert.ok(!fs.readFileSync(path.join(directory, 'receipt.json'), 'utf8').includes('Joined rule'));
});

test('a reservation without joined instructions keeps its arguments and writes no instruction file', () => {
  const { receipts, standalone, directory, home } = joinedFixture();
  assert.deepEqual(receipts.launch(standalone.launchId).standalone!.args, ['-p', '--add-dir', home]);
  assert.equal(fs.existsSync(path.join(directory, 'instructions.md')), false);
});

// Fails the write into the opened instruction file after part of the text lands.
function failInstructionWrite() {
  const open = fs.openSync;
  const write = fs.writeFileSync;
  const opened = new Set<number>();
  vi.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    const fd = open(file, flags, mode);
    if (String(file).endsWith('instructions.md')) opened.add(fd);
    return fd;
  }) as typeof fs.openSync);
  vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string, options: never) => {
    if (typeof file !== 'number' || !opened.has(file)) return write(file, data, options);
    write(file, data.slice(0, 3), options);
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  }) as typeof fs.writeFileSync);
  syncBuiltinESMExports();
}

test('a joined instruction write that fails leaves no receipt', () => {
  const fx = fixture();
  failInstructionWrite();
  const before = fs.readdirSync(fx.receipts.root).sort();
  assert.throws(
    () =>
      fx.receipts.reserve(
        {
          ...fx.launch,
          transport: 'standalone',
          standalone: settings(fx.home, { provider: 'claude', logAlias: null }),
        },
        'Joined rule.',
      ),
    { code: 'ENOSPC' },
  );
  const added = fs.readdirSync(fx.receipts.root).filter((name) => !before.includes(name));
  assert.equal(added.length, 1, 'no anchor names the launch');
  assert.deepEqual(fs.readdirSync(path.join(fx.receipts.root, added[0])), []);
});

test('a joined instruction file that already exists stays when the reservation cannot create it', () => {
  const fx = fixture();
  const mkdir = fs.mkdirSync;
  let existing: string | null = null;
  vi.spyOn(fs, 'mkdirSync').mockImplementation(((directory: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
    const made = mkdir(directory, options);
    if (path.dirname(String(directory)) === fx.receipts.root && !options?.recursive) {
      existing = path.join(String(directory), 'instructions.md');
      fs.writeFileSync(existing, 'Other text.');
    }
    return made;
  }) as typeof fs.mkdirSync);
  syncBuiltinESMExports();
  assert.throws(
    () =>
      fx.receipts.reserve(
        {
          ...fx.launch,
          transport: 'standalone',
          standalone: settings(fx.home, { provider: 'claude', logAlias: null }),
        },
        'Joined rule.',
      ),
    { code: 'EEXIST' },
  );
  assert.equal(fs.readFileSync(existing!, 'utf8'), 'Other text.');
});

function relationshipFixture(
  parentProvider: 'claude' | 'codex' = 'codex',
  childProvider: 'claude' | 'codex' = 'codex',
  agentRun = false,
  cwd?: string,
  name = 'native.jsonl',
) {
  const fx = fixture();
  const launch = fx.receipts.reserve({
    ...fx.launch,
    transport: 'standalone',
    requester: { provider: parentProvider, id: session },
    standalone: settings(fx.home, { provider: childProvider, agentRun, ...(cwd ? { cwd } : {}) }),
  });
  const file = path.join(fx.home, name);
  const ancestor = path.dirname(file);
  fs.mkdirSync(ancestor, { recursive: true });
  const opening = Buffer.from(JSON.stringify({ sessionId: turn, cwd: cwd ?? fx.home }) + '\n' + 'x'.repeat(2048));
  fs.writeFileSync(file, opening);
  const stat = fs.statSync(file, { bigint: true });
  const directory = fs.statSync(ancestor, { bigint: true });
  fx.receipts.startup(launch.launchId, {
    file,
    identity: `${stat.dev}:${stat.ino}`,
    ancestor,
    directory: `${directory.dev}:${directory.ino}`,
    cwd: fs.realpathSync.native(cwd ?? fx.home),
    bytes: opening.length,
    sha256: payloadSha256(opening.toString()),
  });
  fx.receipts.standaloneSession(launch.launchId, turn);
  const catalog: SessionFile[] = [
    { agent: parentProvider, sessionId: session, file: path.join(fx.home, 'parent.jsonl'), size: 0, mtimeMs: 0 },
    { agent: childProvider, sessionId: turn, file, ...revisionOf(stat) },
  ];
  return { ...fx, launch, catalog, file, opening };
}

function drainRelationships(
  scan: Generator<DispatchRelationshipStep, unknown, DispatchRelationshipAllowance>,
  bytes = 37,
  refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [],
) {
  const references: NonNullable<DispatchRelationshipStep['reference']>[] = [];
  const allowance = { bytes, entries: 1, checks: 1 };
  for (let steps = 0; steps < 100_000; steps++) {
    const next = scan.next(allowance);
    if (next.done) return references;
    assert.ok(next.value.bytes <= bytes && next.value.entries <= 1 && next.value.checks <= 1);
    if (next.value.reference) references.push(next.value.reference);
    if (next.value.refusal) refusals.push(next.value.refusal);
  }
  scan.return(undefined);
  return assert.fail('The bounded receipt scan did not finish.');
}

test('a store modified inside the write margin gives no revision until it ages', () => {
  const receipts = new DispatchReceipts(tempDir('store-revision-'));
  const absent = receipts.storeRevision();
  assert.equal(absent, '\0', 'a missing store has a revision of its own');
  fs.mkdirSync(receipts.root, { recursive: true });
  const { mtimeMs } = fs.statSync(receipts.root);
  assert.equal(receipts.storeRevision(mtimeMs + 1_999), undefined);
  assert.equal(typeof receipts.storeRevision(mtimeMs + 2_001), 'string');
  assert.notEqual(receipts.storeRevision(mtimeMs + 2_001), absent);
});

// A completed scan follows a moved store root by its entry names. So each write of a root entry creates the entry, as
// an exclusive file, a new directory or a hard link, which fails on a name that exists. A rewrite in place, a rename or
// copy over an entry and a removal keep the names. The scan reads each module that names the store root. It follows an
// alias of the root or of an entry through a declaration, and a join, resolve or dirname with one name. It misses a
// path that a string concatenation, a function argument or a property builds.
test('each write of a store root entry creates the entry, through any sync, callback or promise write and any root alias', () => {
  const repository = path.join(__dirname, '..', '..');
  const join = String.raw`\bpaths?\.(?:join|resolve)\(\s*`;
  const seeds = (file: string) => [
    ...(file === 'extension/src/dispatchreceipts.ts' ? [String.raw`this\.root`] : []),
    String.raw`\breceipts\.root\b`,
    String.raw`${join}[^()]*'dispatch'\)`,
  ];
  const modules = ['extension/src', 'cli/src']
    .flatMap((folder) =>
      fs
        .readdirSync(path.join(repository, folder), { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
        .map((name) => `${folder}/${name.replaceAll('\\', '/')}`),
    )
    .filter((file) => {
      const source = fs.readFileSync(path.join(repository, file), 'utf8');
      return seeds(file).some((seed) => new RegExp(seed).test(source));
    })
    .sort();
  assert.deepEqual(
    modules,
    ['cli/src/run.ts', 'cli/src/standalone.ts', 'extension/src/dispatchreceipts.ts'],
    'a module that names the store root joined or left the scan',
  );
  // The argument text of the call whose parenthesis opens at `open`, split at its top-level commas.
  const argumentsAt = (source: string, open: number) => {
    const parts: string[] = [];
    let depth = 0;
    let start = open + 1;
    for (let index = open; index < source.length; index++) {
      const char = source[index];
      if (char === "'" || char === '"') {
        index = source.indexOf(char, index + 1);
        continue;
      }
      if (char === '(' || char === '[' || char === '{') depth++;
      else if (char === ')' || char === ']' || char === '}') depth--;
      if ((char === ',' && depth === 1) || depth === 0) {
        parts.push(source.slice(start, index).trim());
        start = index + 1;
      }
      if (depth === 0) return parts;
    }
    return parts;
  };
  const writes =
    /\b(?:fs\.promises\.|fsp\.|promises\.|fs\.)(writeFile|appendFile|open|rename|copyFile|cp|link|symlink|unlink|rm|rmdir|truncate|utimes|lutimes|chmod|chown|mkdir)(?:Sync)?\(|\b(writeFileAtomically|this\.replace|exclusive|mark)\(/g;
  const creators: string[] = [];
  const refused: string[] = [];
  for (const file of modules) {
    const source = fs.readFileSync(path.join(repository, file), 'utf8');
    const roots = new Set(seeds(file));
    const entries = new Set<string>();
    const pattern = () => {
      const names = entries.size ? String.raw`|\b(?:${[...entries].join('|')})\b` : '';
      const root = String.raw`(?:${[...roots].join('|')}${entries.size ? String.raw`|paths?\.dirname\(\s*(?:${[...entries].join('|')})\s*\)` : ''})`;
      return { root, entry: String.raw`(?:${join}${root}\s*,\s*[^,()]+\)${names})` };
    };
    for (let size = -1; size !== roots.size + entries.size;) {
      size = roots.size + entries.size;
      const { root, entry } = pattern();
      const declared = (value: string) =>
        [...source.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+(\w+)\s*=\s*${value}\s*[;,\n]`, 'g'))].map(
          (match) => match[1],
        );
      for (const name of declared(root)) roots.add(String.raw`\b${name}\b`);
      for (const name of declared(entry)) entries.add(name);
    }
    const { root, entry } = pattern();
    const rootPath = new RegExp(String.raw`^(?:${entry}|${root})$`);
    for (const match of source.matchAll(writes)) {
      const call = match[1] ?? match[2];
      const args = argumentsAt(source, match.index + match[0].length - 1);
      if (!args.some((arg) => rootPath.test(arg))) continue;
      // `open` takes its flags as the second argument. `writeFile` takes them as the `flag` property of its options.
      const flags = call === 'open' ? (args[1] ?? '') : call === 'writeFile' ? (args[2] ?? '') : '';
      if (call === 'open' && !/['"][wa]|\+['"]|O_WRONLY|O_RDWR|O_CREAT|O_TRUNC|O_APPEND/.test(flags)) continue;
      const exclusiveCreate =
        call === 'open'
          ? /['"]wx['"]|O_EXCL/.test(flags)
          : call === 'writeFile' && /\bflag\s*:\s*(?:['"]wx['"]|[^,}]*O_EXCL)/.test(flags);
      const linkedCreate = call === 'link' && !rootPath.test(args[0]);
      if (['mkdir', 'exclusive', 'mark'].includes(call) || exclusiveCreate || linkedCreate)
        creators.push(`${file} ${call}`);
      else refused.push(`${file}: ${match[0]}${args.join(', ').slice(0, 100)})`);
    }
  }
  assert.deepEqual(refused, [], 'a write replaces, removes or rewrites a store root entry in place');
  assert.ok(creators.length >= 4, `the scan found ${creators.length} root entry creations`);
});

test('a receipt that names a compressed child transcript links no session', () => {
  const fx = relationshipFixture('claude', 'codex', false, undefined, 'native.jsonl.zst');
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
});

test.each(['claude', 'codex'] as const)('verified %s receipt links survive removal of launch cwd', (provider) => {
  const cwd = scratch('arc-dispatch-worker-');
  const fx = relationshipFixture('claude', provider, false, cwd);
  const linked = drainRelationships(fx.receipts.relationships(fx.catalog));
  assert.equal(linked.length, 1);
  fx.receipts.checkpointRelationships();
  fs.rmdirSync(cwd);
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), linked);
  const restarted = new DispatchReceipts(fx.home);
  assert.deepEqual(drainRelationships(restarted.relationships(fx.catalog)), linked);
});

// Every step of a scan, with the first argument of each filesystem call that names `id`.
function scanTouching(scan: Generator<DispatchRelationshipStep, unknown, DispatchRelationshipAllowance>, id: string) {
  const touched: string[] = [];
  for (const name of [
    'lstatSync',
    'statSync',
    'openSync',
    'opendirSync',
    'readFileSync',
    'existsSync',
    'unlinkSync',
  ] as const) {
    const original = fs[name] as (...args: unknown[]) => unknown;
    const spy = vi.spyOn(fs, name) as unknown as { mockImplementation(next: (...args: unknown[]) => unknown): void };
    spy.mockImplementation((file: unknown, ...args: unknown[]) => {
      if (String(file).includes(id)) touched.push(`${name} ${String(file)}`);
      return original(file, ...args);
    });
  }
  syncBuiltinESMExports();
  const steps: DispatchRelationshipStep[] = [];
  try {
    for (let count = 0; count < 100_000; count++) {
      const next = scan.next({ bytes: 64 * 1024, entries: 1, checks: 1 });
      if (next.done) return { steps, touched };
      steps.push(next.value);
    }
    return assert.fail('The bounded receipt scan did not finish.');
  } finally {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  }
}

test('a launch that the scope skips gives one step, reads no file of it and keeps its relationship cache entry', () => {
  const cwd = scratch('arc-dispatch-worker-');
  const fx = relationshipFixture('claude', 'codex', false, cwd);
  assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 1);
  fx.receipts.checkpointRelationships();
  const cache = path.join(fx.home, 'cache', 'dispatch-relationships', `${fx.launch.launchId}.json`);
  assert.ok(fs.existsSync(cache));
  // The cache entry of a launch that the store no longer holds, which the prune at the end of the scan removes.
  const orphan = path.join(path.dirname(cache), 'abababab-9999-2222-3333-444444444444.json');
  fs.copyFileSync(cache, orphan);
  const root: { names: Map<string, string>; complete: boolean } = { names: new Map(), complete: false };
  const { steps, touched } = scanTouching(
    new DispatchReceipts(fx.home).relationships(fx.catalog, undefined, root, true, {
      skip: (id) => id === fx.launch.launchId,
    }),
    fx.launch.launchId,
  );
  assert.deepEqual(touched, []);
  assert.deepEqual(
    steps.filter((step) => step.launchId === fx.launch.launchId),
    [{ entries: 0, bytes: 0, checks: 0, launchId: fx.launch.launchId, skipped: true }],
  );
  assert.ok(root.complete && root.names.has(fx.launch.launchId), 'the listing lost the names of the skipped launch');
  assert.ok(fs.existsSync(cache), 'the scan pruned the relationship cache entry of the skipped launch');
  assert.ok(!fs.existsSync(orphan), 'the scan kept the cache entry of a launch that the store lacks');
});

test('the final step of a launch names what the key index holds for it', () => {
  const fx = relationshipFixture('claude', 'codex');
  const hosted = fx.receipts.reserve({
    origin,
    requester: { provider: 'codex', id: session },
    policy: null,
    promptSha256: payloadSha256('review'),
    completion: 'manual',
    alias: null,
  });
  const placed = fx.receipts.reserve({
    ...hosted,
    hosted: { cwd: path.join(fx.home, 'Hosted'), name: null, agentRun: true },
  });
  const unasked = fx.receipts.reserve({ ...hosted, requester: null });
  const unmatched = fx.receipts.reserve({
    ...fx.launch,
    transport: 'standalone',
    requester: { provider: 'claude', id: 'dddddddd-1111-2222-3333-444444444444' },
    standalone: settings(fx.home, { cwd: path.join(fx.home, 'Elsewhere') }),
  });
  // A launch whose receipt text no longer matches the digest of its anchor ends its read before the parse.
  const torn = fx.receipts.reserve({
    ...fx.launch,
    transport: 'standalone',
    standalone: settings(fx.home, { cwd: path.join(fx.home, 'Torn') }),
  });
  const tornFile = path.join(fx.receipts.root, torn.launchId, 'receipt.json');
  fs.writeFileSync(tornFile, fs.readFileSync(tornFile, 'utf8').replace('Torn', 'Tore'));
  const keyed = new Map<string, DispatchRelationshipStep['keyed']>();
  const { steps } = scanTouching(fx.receipts.relationships(fx.catalog), '\0');
  for (const step of steps) if (step.launchId) keyed.set(step.launchId, step.keyed);
  assert.ok(keyed.has(torn.launchId) && keyed.get(torn.launchId) === undefined, 'a read before the parse named a key');
  assert.ok(keyed.has(hosted.launchId) && keyed.get(hosted.launchId) === undefined, 'a hosted launch named no folder');
  assert.deepEqual(keyed.get(placed.launchId), { cwd: path.join(fx.home, 'Hosted') });
  assert.equal(keyed.get(unasked.launchId), 'never');
  assert.deepEqual(keyed.get(unmatched.launchId), { cwd: path.join(fx.home, 'Elsewhere') });
  assert.ok(
    steps.some((step) => step.reference),
    'the linked launch gave no link',
  );
  const linked = steps.find((step) => step.reference)!;
  assert.deepEqual(linked.keyed, { cwd: fx.home });
});

test('the key index binds its store, replaces the entries of a write, keeps the others and drops launches that a complete listing lacks', () => {
  const fx = relationshipFixture('claude', 'codex');
  const [one, two, three, four, five, six] = [
    'aaaaaaaa',
    'bbbbbbbb',
    'cccccccc',
    'dddddddd',
    'eeeeeeee',
    'ffffffff',
  ].map((part) => `${part}-9999-2222-3333-444444444444`);
  const platform = process.platform;
  // The repository key root, the real folder and the written folder of a folder in the home. Equal paths share a position.
  const key = (folder: string) => ({
    repository: comparableKeyPath(fx.home, platform),
    folder: comparableKeyPath(path.join(fx.home, folder), platform),
    written: writtenKeyPath(path.join(fx.home, folder), platform),
  });
  const a = key('A');
  const b = key('B');
  assert.equal(fx.receipts.writeKeyIndex(new Map([[one, a]]))?.written, true);
  // Another window writes its own launches. The write keeps the entries that the file holds.
  new DispatchReceipts(fx.home).writeKeyIndex(new Map([[two, null]]));
  fx.receipts.writeKeyIndex(new Map([[three, b]]));
  assert.deepEqual(
    [...fx.receipts.readKeyIndex()].sort(),
    [
      [one, a],
      [three, b],
      [two, null],
    ].sort(),
  );
  const file = path.join(fx.home, 'cache', 'dispatch-keys-2.json');
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.version, 2);
  assert.equal(written.store, fx.receipts.storeIdentity());
  assert.deepEqual(written.keys, [a.repository, a.folder, b.folder]);
  assert.deepEqual(written.launches[one], [0, 1, 1]);
  assert.equal(written.launches[two], -1);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // The entry of a later write replaces the entry of its launch.
  fx.receipts.writeKeyIndex(new Map([[one, b]]));
  assert.deepEqual(fx.receipts.readKeyIndex().get(one), b);
  // A write for a store identity that the store directory no longer has changes nothing.
  const held = fs.readFileSync(file, 'utf8');
  assert.equal(fx.receipts.writeKeyIndex(new Map([[two, a]]), undefined, '1:2'), null);
  assert.equal(fs.readFileSync(file, 'utf8'), held);
  // The read allocates for the size of the file, not for the read ceiling.
  const allocated: number[] = [];
  const alloc = Buffer.alloc.bind(Buffer);
  vi.spyOn(Buffer, 'alloc').mockImplementation((size: number, ...rest: unknown[]) => {
    allocated.push(size);
    return alloc(size, ...(rest as []));
  });
  assert.equal(fx.receipts.readKeyIndex().size, 3);
  vi.restoreAllMocks();
  assert.ok(Math.max(...allocated) <= fs.statSync(file).size + 1, `the read allocated ${Math.max(...allocated)} bytes`);
  fx.receipts.writeKeyIndex(new Map(), { ids: new Set([one, three]), index: fx.receipts.keyIndexRevision() });
  assert.deepEqual([...fx.receipts.readKeyIndex().keys()].sort(), [one, three].sort());
  // A file of another store, another version, or one that does not parse gives no keys.
  for (const text of [
    JSON.stringify({ ...written, store: '1:2' }),
    JSON.stringify({ ...written, version: 3 }),
    '{"version":2',
  ]) {
    fs.writeFileSync(file, text);
    assert.equal(fx.receipts.readKeyIndex().size, 0, text);
  }
  // An entry with a position outside the keys, a path that is not absolute or not in comparison form, or two paths is left
  // out, and its launch stays unknown.
  const keys = [
    a.repository,
    a.folder,
    'relative/folder',
    `${a.repository}/inner/..`,
    a.folder.replaceAll('/', '\\'),
    `${a.folder}/`,
  ];
  const launches: Record<string, unknown> = {
    [one]: [0, 9, 1],
    [two]: [2, 1, 1],
    [three]: [0, 1, 1],
    [four]: [3, 1, 1],
    [five]: [0, 1, 4],
    [six]: [0, 1, 5],
    nonsense: -1,
    'abababab-9999-2222-3333-444444444444': [0, 1],
  };
  fs.writeFileSync(file, JSON.stringify({ ...written, keys, launches }));
  assert.deepEqual([...fx.receipts.readKeyIndex().keys()], [three]);
  // Windows compares paths with letter case folded, so an entry in other case is not in comparison form there.
  fs.writeFileSync(
    file,
    JSON.stringify({ ...written, keys: [a.repository.toUpperCase(), a.folder], launches: { [three]: [0, 1, 1] } }),
  );
  assert.equal(fx.receipts.readKeyIndex().size, process.platform === 'win32' ? 0 : 1);
});

test('two versions of the key index and of the saved proofs stand beside each other in one store', () => {
  const fx = savedProofFixture();
  const [placed, marked, added] = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map(
    (part) => `${part}-9999-2222-3333-444444444444`,
  );
  const key = comparableKeyPath(fx.home, process.platform);
  const paths = { repository: key, folder: key, written: writtenKeyPath(fx.home, process.platform) };
  const cache = path.join(fx.home, 'cache');
  // The files of a build that settles each hosted launch without a link.
  const olderIndex = path.join(cache, 'dispatch-keys.json');
  const indexText = JSON.stringify({
    version: 1,
    store: fx.receipts.storeIdentity(),
    keys: [paths.repository, paths.written],
    launches: { [placed]: [0, 0, 1], [marked]: -1 },
  });
  fs.writeFileSync(olderIndex, indexText);
  const repository = comparableKeyPath(fx.roots[0], process.platform);
  const olderProofs = path.join(
    cache,
    'dispatch-proofs',
    `${payloadSha256(JSON.stringify([process.platform, repository])).slice(0, 32)}.json`,
  );
  const save = fx.write();
  fs.writeFileSync(olderProofs, 'proofs of the older version');
  // The paths of the older index stand in until this version writes a file. Its marks never do.
  assert.deepEqual([...fx.receipts.readKeyIndex()], [[placed, paths]]);
  assert.equal(fx.receipts.writeKeyIndex(new Map([[added, null]]))?.added, 1);
  const own = [
    [placed, paths],
    [added, null],
  ].sort();
  assert.deepEqual([...fx.receipts.readKeyIndex()].sort(), own);
  assert.notEqual(save.file, olderProofs);
  assert.deepEqual([...fx.restore().launches.keys()].sort(), [...fx.proofs.keys()].sort());
  // Neither version replaces the file of the other.
  assert.equal(fs.readFileSync(olderIndex, 'utf8'), indexText);
  fs.writeFileSync(olderIndex, JSON.stringify({ ...JSON.parse(indexText), launches: { [added]: -1 } }));
  assert.deepEqual([...fx.receipts.readKeyIndex()].sort(), own);
  fx.write();
  assert.equal(fs.readFileSync(olderProofs, 'utf8'), 'proofs of the older version');
});

test('a key index merge reads the file, writes only a change, and prunes only with a listing that is not older than the file', () => {
  const fx = relationshipFixture('claude', 'codex');
  const [one, two, three, four] = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd'].map(
    (part) => `${part}-9999-2222-3333-444444444444`,
  );
  const platform = process.platform;
  const key = (folder: string) => ({
    repository: comparableKeyPath(fx.home, platform),
    folder: comparableKeyPath(path.join(fx.home, folder), platform),
    written: writtenKeyPath(path.join(fx.home, folder), platform),
  });
  const [a, b] = [key('A'), key('B')];
  const file = path.join(fx.home, 'cache', 'dispatch-keys-2.json');
  assert.equal(fx.receipts.writeKeyIndex(new Map([[one, a]]))?.written, true);
  // A window that holds a stale entry of its own in memory still merges with the file. Another window wrote a newer entry
  // for one launch, and a merge of an unrelated launch keeps it.
  const other = new DispatchReceipts(fx.home);
  other.writeKeyIndex(new Map([[one, b]]));
  const merged = fx.receipts.writeKeyIndex(new Map([[two, a]]));
  assert.deepEqual(merged?.launches.get(one), b);
  assert.equal(merged?.added, 1);
  assert.deepEqual(fx.receipts.readKeyIndex().get(one), b);
  // A merge whose result equals the file writes nothing.
  const revision = fx.receipts.keyIndexRevision();
  const unchanged = fx.receipts.writeKeyIndex(new Map([[two, a]]));
  assert.equal(unchanged?.written, false);
  assert.equal(unchanged?.added, 0);
  assert.equal(fx.receipts.keyIndexRevision(), revision);
  // A listing taken before another window wrote the file is older than the file. It drops no launch that it lacks, and the
  // merge still leaves out an entry of its own that the listing lacks.
  const listedBefore = fx.receipts.keyIndexRevision();
  other.writeKeyIndex(new Map([[three, a]]));
  const older = fx.receipts.writeKeyIndex(new Map([[four, b]]), { ids: new Set([one, two]), index: listedBefore });
  assert.equal(older?.written, false);
  assert.deepEqual([...fx.receipts.readKeyIndex().keys()].sort(), [one, two, three].sort());
  // A listing taken after the last write drops each launch that it lacks, also one that only the file holds.
  const listedAfter = fx.receipts.keyIndexRevision();
  const pruned = fx.receipts.writeKeyIndex(new Map(), { ids: new Set([one, two]), index: listedAfter });
  assert.equal(pruned?.written, true);
  assert.deepEqual([...fx.receipts.readKeyIndex().keys()].sort(), [one, two].sort());
  // A merge checks the store identity last, so a store replaced after the merge read the file receives no write.
  const held = fs.readFileSync(file, 'utf8');
  const identity = fx.receipts.storeIdentity();
  vi.spyOn(fx.receipts, 'storeIdentity').mockReturnValue('1:2');
  assert.equal(fx.receipts.writeKeyIndex(new Map([[four, a]]), undefined, identity), null);
  vi.restoreAllMocks();
  assert.equal(fs.readFileSync(file, 'utf8'), held);
});

// A new store directory takes the place of the store while a merge of the old store writes. The writer of the new store then
// writes its own index.
test.each(['temporary file write', 'rename retry'] as const)(
  'a store swap during the %s of a key index merge leaves the index of the new store unchanged',
  (interval) => {
    const one = 'aaaaaaaa-9999-2222-3333-444444444444';
    const two = 'bbbbbbbb-9999-2222-3333-444444444444';
    const home = scratch('arc-dispatch-key-swap-');
    const key = (folder: string) => ({
      repository: comparableKeyPath(home, process.platform),
      folder: comparableKeyPath(path.join(home, folder), process.platform),
      written: writtenKeyPath(path.join(home, folder), process.platform),
    });
    const file = path.join(home, 'cache', 'dispatch-keys-2.json');
    let swapped = false;
    let held = '';
    const swap = () => {
      if (swapped) return;
      swapped = true;
      const root = path.join(home, 'dispatch');
      fs.renameSync(root, `${root}.old`);
      fs.mkdirSync(root);
      assert.equal(new DispatchReceipts(home).writeKeyIndex(new Map([[two, key('B')]]))?.written, true);
      held = fs.readFileSync(file, 'utf8');
    };
    let renames = 0;
    const receipts = new DispatchReceipts(home, process.platform, {
      pause: () => {
        if (interval === 'rename retry') swap();
      },
    });
    fs.mkdirSync(receipts.root, { recursive: true });
    const write = fs.writeFileSync;
    const rename = fs.renameSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((target, ...rest) => {
      write(target, ...rest);
      if (interval === 'temporary file write' && String(target).endsWith('.tmp')) swap();
    });
    // The first rename of the index fails as a busy file does on Windows.
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (interval === 'rename retry' && !swapped && String(to) === file && renames++ === 0)
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      rename(from, to);
    });
    try {
      assert.equal(receipts.writeKeyIndex(new Map([[one, key('A')]])), null);
    } finally {
      vi.restoreAllMocks();
    }
    assert.ok(swapped, 'the store was not swapped');
    assert.equal(fs.readFileSync(file, 'utf8'), held);
    assert.deepEqual(
      fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp')),
      [],
      'the refused write left its temporary file',
    );
  },
);

test('concurrent verification publications preserve a retained receipt link during validation', () => {
  const cwd = scratch('arc-dispatch-worker-');
  const fx = relationshipFixture('claude', 'codex', false, cwd);
  const other = new DispatchReceipts(fx.home);
  const linked = drainRelationships(fx.receipts.relationships(fx.catalog));
  assert.equal(linked.length, 1);
  assert.deepEqual(drainRelationships(other.relationships(fx.catalog)), linked);
  const cache = path.join(fx.home, 'cache', 'dispatch-relationships', `${fx.launch.launchId}.json`);
  const scan = new DispatchReceipts(fx.home).relationship(fx.launch.launchId, fx.catalog);
  const write = fs.writeFileSync;
  const rename = fs.renameSync;
  const open = fs.openSync;
  let interleaved = false;
  let sourceOpened = false;
  let publications = 0;
  let timestamp = 1_700_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => timestamp++);
  vi.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, ...args: any[]) => {
    if (String(file) === fx.file) sourceOpened = true;
    return Reflect.apply(open, fs, [file, ...args]);
  }) as typeof fs.openSync);
  vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...args: any[]) => {
    Reflect.apply(write, fs, [file, ...args]);
    if (!interleaved && String(file).startsWith(cache + '.') && String(file).endsWith('.tmp')) {
      interleaved = true;
      other.checkpointRelationships();
    }
  }) as typeof fs.writeFileSync);
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    if (String(to) !== cache || ++publications !== 1) return;
    fs.rmdirSync(cwd);
    for (let steps = 0; steps < 100_000; steps++) {
      if (sourceOpened) break;
      const next = scan.next({ entries: 1, checks: 1, bytes: 37 });
      assert.equal(next.done, false);
    }
    assert.equal(sourceOpened, true);
  });
  syncBuiltinESMExports();
  try {
    fx.receipts.checkpointRelationships();
    other.checkpointRelationships();
    assert.equal(interleaved, true);
    assert.deepEqual(drainRelationships(scan), linked);
    assert.equal(publications, 1);
  } finally {
    scan.return(null);
  }
});

test.each(['claude', 'codex'] as const)(
  'unverified %s receipt links refuse an already missing launch cwd',
  (provider) => {
    const cwd = scratch('arc-dispatch-worker-');
    const fx = relationshipFixture('claude', provider, false, cwd);
    fs.rmdirSync(cwd);
    assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
    fx.receipts.checkpointRelationships();
    assert.deepEqual(drainRelationships(new DispatchReceipts(fx.home).relationships(fx.catalog)), []);
  },
);

test.each(['receipt', 'anchor', 'accepted', 'startup', 'source', 'refused', 'collision', 'redirected-cwd'] as const)(
  'retained receipt links refuse changed %s evidence',
  (mode) => {
    const cwd = scratch('arc-dispatch-worker-');
    const fx = relationshipFixture('claude', 'codex', false, cwd);
    assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 1);
    fx.receipts.checkpointRelationships();
    fs.rmdirSync(cwd);
    const directory = path.join(fx.receipts.root, fx.launch.launchId);
    if (mode === 'receipt') {
      const file = path.join(directory, 'receipt.json');
      const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
      receipt.standalone.name = 'different';
      fs.renameSync(file, file + '.old');
      fs.writeFileSync(file, JSON.stringify(receipt));
      const stat = fs.statSync(file, { bigint: true });
      const anchorFile = path.join(fx.receipts.root, `${fx.launch.launchId}.json`);
      const anchor = JSON.parse(fs.readFileSync(anchorFile, 'utf8'));
      anchor.receipt = { dev: String(stat.dev), ino: String(stat.ino) };
      anchor.sha256 = payloadSha256(JSON.stringify(receipt));
      fs.writeFileSync(anchorFile, JSON.stringify(anchor));
    }
    if (mode === 'anchor' || mode === 'accepted' || mode === 'startup') {
      const file = path.join(fx.receipts.root, `${fx.launch.launchId}${mode === 'anchor' ? '' : `.${mode}`}.json`);
      const bytes = fs.readFileSync(file);
      fs.renameSync(file, file + '.old');
      fs.writeFileSync(file, bytes);
    }
    if (mode === 'source') fs.writeFileSync(fx.file, Buffer.alloc(fx.opening.length, 120));
    if (mode === 'refused') fx.receipts.startupRefused(fx.launch.launchId, true);
    if (mode === 'collision') fx.catalog.push({ ...fx.catalog[1], file: fx.file + '.other' });
    if (mode === 'redirected-cwd') fs.symlinkSync(fx.home, cwd, process.platform === 'win32' ? 'junction' : 'dir');
    assert.deepEqual(drainRelationships(new DispatchReceipts(fx.home).relationships(fx.catalog)), []);
    if (mode === 'redirected-cwd') fs.unlinkSync(cwd);
  },
);

test('retained verification rejects a forged requester even when file revisions appear unchanged', () => {
  const cwd = scratch('arc-dispatch-worker-');
  const fx = relationshipFixture('claude', 'codex', false, cwd);
  assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 1);
  fx.receipts.checkpointRelationships();
  fs.rmdirSync(cwd);
  const receiptFile = path.join(fx.receipts.root, fx.launch.launchId, 'receipt.json');
  const anchorFile = path.join(fx.receipts.root, `${fx.launch.launchId}.json`);
  const revisions = new Map([receiptFile, anchorFile].map((file) => [file, fs.lstatSync(file, { bigint: true })]));
  const forged = 'cccccccc-1111-2222-3333-444444444444';
  const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
  receipt.requester.id = forged;
  const text = JSON.stringify(receipt);
  fs.writeFileSync(receiptFile, text);
  const anchor = JSON.parse(fs.readFileSync(anchorFile, 'utf8'));
  anchor.sha256 = payloadSha256(text);
  fs.writeFileSync(anchorFile, JSON.stringify(anchor));
  fx.catalog[0].sessionId = forged;
  const stat = fs.lstatSync;
  vi.spyOn(fs, 'lstatSync').mockImplementation(
    ((file: fs.PathLike, options: any) => revisions.get(String(file)) ?? stat(file, options)) as typeof fs.lstatSync,
  );
  syncBuiltinESMExports();
  assert.deepEqual(drainRelationships(new DispatchReceipts(fx.home).relationships(fx.catalog)), []);
});

function competingRelationshipFixture(
  parent: 'claude' | 'codex',
  child: 'claude' | 'codex',
  fx = relationshipFixture(parent, child),
) {
  const other = 'cccccccc-1111-2222-3333-444444444444';
  const competitor = fx.receipts.reserve({ ...fx.launch, requester: { provider: parent, id: other } });
  const { launchId: _launchId, ...startup } = JSON.parse(
    fs.readFileSync(path.join(fx.receipts.root, fx.launch.launchId, 'startup.json'), 'utf8'),
  );
  fx.receipts.startup(competitor.launchId, startup);
  fx.receipts.standaloneSession(competitor.launchId, turn);
  fx.catalog.push({ ...fx.catalog[0], sessionId: other });
  return { ...fx, competitor };
}

test.each(['launch-folder', 'dispatch-root'] as const)(
  'receipt discovery prunes verification entries after removing the %s',
  (removed) => {
    const fx = competingRelationshipFixture('claude', 'codex');
    assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 2);
    fx.receipts.checkpointRelationships();
    const cache = path.join(fx.home, 'cache', 'dispatch-relationships');
    const expired = path.join(cache, `${fx.launch.launchId}.json`);
    const retained = path.join(cache, `${fx.competitor.launchId}.json`);
    const retainedBytes = fs.readFileSync(retained);
    const retainedIdentity = fs.statSync(retained, { bigint: true }).ino;
    const unrelated = path.join(cache, 'unrelated.json');
    fs.writeFileSync(unrelated, 'keep');
    const folder = removed === 'dispatch-root' ? fx.receipts.root : path.join(fx.receipts.root, fx.launch.launchId);
    fs.renameSync(folder, folder + '.removed');
    const unlink = fs.unlinkSync;
    let deletions = 0;
    vi.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
      deletions++;
      unlink(file);
    });
    syncBuiltinESMExports();
    const scan = new DispatchReceipts(fx.home).relationships(fx.catalog);
    let complete = false;
    try {
      for (let steps = 0; steps < 100_000; steps++) {
        const checks = steps % 2;
        const before = deletions;
        const next = scan.next({ entries: 1, checks, bytes: 37 });
        assert.ok(deletions - before <= checks);
        if (next.done) {
          complete = true;
          break;
        }
        assert.ok(next.value.checks <= checks && next.value.entries <= 1 && next.value.bytes <= 37);
      }
      assert.equal(complete, true);
      assert.equal(fs.existsSync(expired), false);
      if (removed === 'dispatch-root') assert.equal(fs.existsSync(retained), false);
      else {
        assert.deepEqual(fs.readFileSync(retained), retainedBytes);
        assert.equal(fs.statSync(retained, { bigint: true }).ino, retainedIdentity);
      }
      assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
      assert.equal(deletions, removed === 'dispatch-root' ? 2 : 1);
    } finally {
      scan.return();
    }
  },
);

test.each(['startup', 'witness', 'bytes'] as const)('receipt refusals retain competing %s evidence', (stage) => {
  for (const parent of ['claude', 'codex'] as const)
    for (const child of ['claude', 'codex'] as const)
      for (const code of ['EACCES', 'EPERM'] as const) {
        const fx = competingRelationshipFixture(parent, child);
        assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 2);
        const startup = path.join(fx.receipts.root, fx.competitor.launchId, 'startup.json');
        const target =
          stage === 'witness' ? path.join(fx.receipts.root, `${fx.competitor.launchId}.startup.json`) : startup;
        const before = fs.readFileSync(startup);
        const failure = Object.assign(new Error('Receipt evidence is unavailable.'), { code });
        const originalOpen = fs.openSync;
        const originalRead = fs.readSync;
        const originalClose = fs.closeSync;
        const opened = new Map<number, string>();
        let denied = false;
        const writers = ['writeFileSync', 'linkSync', 'renameSync', 'mkdirSync', 'unlinkSync'] as const;
        const spies = writers.map((name) =>
          vi.spyOn(fs, name).mockImplementation(() => {
            throw new Error('Receipt reads must not write.');
          }),
        );
        const open = vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
          if (stage !== 'bytes' && String(file) === target) {
            denied = true;
            throw failure;
          }
          const fd = Reflect.apply(originalOpen, fs, [file, ...args]);
          opened.set(fd, String(file));
          return fd;
        });
        const read = vi.spyOn(fs, 'readSync').mockImplementation(((fd, ...args) => {
          if (stage === 'bytes' && opened.get(fd) === target) {
            denied = true;
            throw failure;
          }
          return Reflect.apply(originalRead, fs, [fd, ...args]);
        }) as typeof fs.readSync);
        const close = vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
          opened.delete(fd);
          originalClose(fd);
        });
        syncBuiltinESMExports();
        try {
          const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
          const references = drainRelationships(fx.receipts.relationships(fx.catalog), 37, refusals);
          assert.equal(denied, true);
          assert.deepEqual(
            references.map((reference) => reference.parentSessionId),
            [session],
          );
          assert.deepEqual(refusals, [{ error: failure, launchId: fx.competitor.launchId }]);
          assert.equal(opened.size, 0);
          assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 1);
          assert.deepEqual(drainRelationships(fx.receipts.relationship(fx.competitor.launchId, fx.catalog)), []);
          assert.equal(opened.size, 0);
        } finally {
          close.mockRestore();
          read.mockRestore();
          open.mockRestore();
          for (const spy of spies) spy.mockRestore();
          syncBuiltinESMExports();
        }
        assert.deepEqual(fs.readFileSync(startup), before);
        assert.equal(fs.existsSync(fx.file), true);
      }
});

test.each(['EACCES', 'EPERM'] as const)(
  'receipt store truncation retains its %s refusal after a qualified claim',
  (code) => {
    for (const parent of ['claude', 'codex'] as const) {
      const fx = competingRelationshipFixture(parent, 'codex');
      assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 2);
      const entries = fs.readdirSync(fx.receipts.root, { withFileTypes: true });
      const first = entries.find((entry) => entry.name === fx.launch.launchId)!;
      const original = fs.opendirSync;
      const failure = Object.assign(new Error('Receipt directory is unavailable.'), { code });
      let attempted = 0;
      let closed = false;
      const open = vi.spyOn(fs, 'opendirSync').mockImplementation((file, ...args) => {
        const directory = Reflect.apply(original, fs, [file, ...args]);
        if (String(file) !== fx.receipts.root) return directory;
        vi.spyOn(directory, 'readSync').mockImplementation(() => {
          if (attempted++ === 0) return first;
          throw failure;
        });
        const close = directory.closeSync.bind(directory);
        vi.spyOn(directory, 'closeSync').mockImplementation(() => {
          closed = true;
          close();
        });
        return directory;
      });
      syncBuiltinESMExports();
      try {
        const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
        const references = drainRelationships(fx.receipts.relationships(fx.catalog), 11, refusals);
        assert.equal(attempted, 2);
        assert.deepEqual(
          references.map((reference) => reference.parentSessionId),
          [session],
        );
        assert.deepEqual(refusals, [{ error: failure, storeOpened: true }]);
        assert.equal(closed, true);
        assert.equal(fs.existsSync(path.join(fx.receipts.root, fx.competitor.launchId, 'startup.json')), true);
      } finally {
        open.mockRestore();
        syncBuiltinESMExports();
      }
    }
  },
);

test('receipt store opening exposes refusal while ordinary readers retain an empty result', () => {
  const fx = relationshipFixture();
  const original = fs.opendirSync;
  const failure = Object.assign(new Error('Receipt storage is unavailable.'), { code: 'EACCES' });
  vi.spyOn(fs, 'opendirSync').mockImplementation((file, ...args) => {
    if (String(file) === fx.receipts.root) throw failure;
    return Reflect.apply(original, fs, [file, ...args]);
  });
  syncBuiltinESMExports();
  const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog), 11, refusals), []);
  assert.deepEqual(refusals, [{ error: failure, storeOpened: false }]);
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
});

test.each(['ENOENT', 'ENOTDIR'] as const)('receipt disappearance stays pending for %s', (code) => {
  const fx = competingRelationshipFixture('claude', 'codex');
  assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 2);
  const target = path.join(fx.receipts.root, fx.competitor.launchId, 'startup.json');
  const held = target + '.held';
  const original = fs.openSync;
  let removed = false;
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
    if (String(file) === target && !removed) {
      fs.renameSync(target, held);
      removed = true;
      throw Object.assign(new Error('Receipt evidence disappeared.'), { code });
    }
    return Reflect.apply(original, fs, [file, ...args]);
  });
  syncBuiltinESMExports();
  const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
  const references = drainRelationships(fx.receipts.relationships(fx.catalog), 11, refusals);
  assert.equal(removed, true);
  assert.deepEqual(
    references.map((reference) => reference.parentSessionId),
    [session],
  );
  assert.deepEqual(refusals, []);
  assert.equal(fs.existsSync(held), true);
  assert.equal(fs.existsSync(fx.file), true);
});

test.each(['missing', 'non-directory'] as const)('receipt storage supplies no refusal when %s', (mode) => {
  const fx = competingRelationshipFixture('claude', 'codex');
  assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 2);
  fs.renameSync(fx.receipts.root, fx.receipts.root + '.held');
  if (mode === 'non-directory') fs.writeFileSync(fx.receipts.root, 'unavailable');
  const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog), 11, refusals), []);
  assert.deepEqual(refusals, []);
  assert.equal(fs.existsSync(fx.file), true);
});

test.each(['claude', 'codex'] as const)('receipt relationships retain reader ownership for %s parents', (parent) => {
  for (const child of ['claude', 'codex'] as const) {
    const reserving = Date.now();
    const fx = relationshipFixture(parent, child);
    const reserved = Date.now();
    const writers = ['writeFileSync', 'linkSync', 'renameSync', 'mkdirSync', 'unlinkSync'] as const;
    for (const name of writers)
      vi.spyOn(fs, name).mockImplementation(() => {
        throw new Error('Receipt reads must not write.');
      });
    syncBuiltinESMExports();
    const references = drainRelationships(fx.receipts.relationships(fx.catalog));
    assert.equal(references.length, 1);
    assert.deepEqual(references[0], {
      kind: 'dispatch',
      agent: child,
      parentSessionId: session,
      sessionId: turn,
      file: fx.file,
      toolUseIds: [],
      name: 'test',
      owned: true,
      reservedAt: fx.launch.reservedAt,
    });
    // The link carries the time that the receipt recorded when the launch was reserved.
    assert.ok(fx.launch.reservedAt! >= reserving && fx.launch.reservedAt! <= reserved);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(fx.receipts.root, fx.launch.launchId, 'receipt.json'), 'utf8')).reservedAt,
      fx.launch.reservedAt,
    );
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  }
});

// Receipt file times as each platform reports them. `born` and `modified` are epoch milliseconds.
const RECEIPT_BORN = 1_763_200_000_123n;
test.each([
  { shape: 'a Windows creation time', born: RECEIPT_BORN, modified: RECEIPT_BORN + 4n, expected: Number(RECEIPT_BORN) },
  {
    shape: 'a macOS birth time equal to its change',
    born: RECEIPT_BORN,
    modified: RECEIPT_BORN,
    expected: Number(RECEIPT_BORN),
  },
  { shape: 'a Linux file system without birth time', born: 0n, modified: RECEIPT_BORN, expected: undefined },
  {
    shape: 'a copy born after its kept change time',
    born: RECEIPT_BORN + 60_000n,
    modified: RECEIPT_BORN,
    expected: undefined,
  },
])('a receipt that records no reservation time takes it from $shape', ({ born, modified, expected }) => {
  for (const child of ['claude', 'codex'] as const) {
    for (const records of [false, true]) {
      const fx = relationshipFixture('claude', child);
      const receipt = path.join(fx.receipts.root, fx.launch.launchId, 'receipt.json');
      const anchor = path.join(fx.receipts.root, `${fx.launch.launchId}.json`);
      const { reservedAt, ...older } = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      assert.equal(typeof reservedAt, 'number');
      if (!records) {
        // Rewrite the receipt in place, so it keeps its file identity, and publish its new digest.
        const text = JSON.stringify(older);
        fs.writeFileSync(receipt, text);
        fs.writeFileSync(
          anchor,
          JSON.stringify({ ...JSON.parse(fs.readFileSync(anchor, 'utf8')), sha256: payloadSha256(text) }),
        );
      }
      const stat = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) => {
        const held = stat(file, options);
        return path.resolve(String(file)) === path.resolve(receipt)
          ? Object.assign(Object.create(Object.getPrototypeOf(held)), held, { birthtimeMs: born, mtimeMs: modified })
          : held;
      }) as typeof fs.lstatSync);
      syncBuiltinESMExports();
      const references = drainRelationships(new DispatchReceipts(fx.home).relationships(fx.catalog));
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      assert.equal(references.length, 1);
      // A recorded reservation time comes first.
      assert.equal(references[0].reservedAt, records ? reservedAt : expected);
      assert.equal('reservedAt' in references[0], records || expected !== undefined);
    }
  }
});

test.each([
  { platform: 'win32', mixed: false, temporary: false, canonical: false, expected: 1 },
  { platform: 'linux', mixed: false, temporary: false, canonical: false, expected: 1 },
  { platform: 'darwin', mixed: false, temporary: false, canonical: false, expected: 1 },
  { platform: 'win32', mixed: true, temporary: false, canonical: false, expected: 1 },
  { platform: 'linux', mixed: true, temporary: false, canonical: false, expected: 0 },
  { platform: 'darwin', mixed: true, temporary: false, canonical: false, expected: 0 },
  { platform: 'win32', mixed: false, temporary: true, canonical: true, expected: 0 },
  { platform: 'linux', mixed: false, temporary: true, canonical: true, expected: 0 },
  { platform: 'darwin', mixed: false, temporary: true, canonical: true, expected: 1 },
  { platform: 'darwin', mixed: false, temporary: true, canonical: false, expected: 0 },
] as const)(
  'receipt reader uses $platform path rules for mixed=$mixed temporary=$temporary canonical=$canonical',
  ({ platform, mixed, temporary, canonical, expected }) => {
    const fx = relationshipFixture();
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const virtualHome =
      platform === 'win32' ? (temporary ? 'C:/tmp/ArcHome' : 'C:/ArcHome') : temporary ? '/tmp/ArcHome' : '/ArcHome';
    const virtualRoot = paths.join(virtualHome, 'dispatch');
    const virtualSource = paths.join(virtualHome, platform === 'win32' && mixed ? 'NATIVE.jsonl' : 'native.jsonl');
    const virtualCwd = paths.join(virtualHome, 'Worktrees', 'WorkerTree');
    const physicalCwd = path.join(
      fx.home,
      ...(platform === 'win32' ? ['worktrees', 'workertree'] : ['Worktrees', 'WorkerTree']),
    );
    fs.mkdirSync(physicalCwd, { recursive: true });
    const receiptFile = path.join(fx.receipts.root, fx.launch.launchId, 'receipt.json');
    const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    receipt.standalone.cwd = virtualCwd;
    fs.writeFileSync(receiptFile, JSON.stringify(receipt));
    const anchorFile = path.join(fx.receipts.root, `${fx.launch.launchId}.json`);
    const anchor = JSON.parse(fs.readFileSync(anchorFile, 'utf8'));
    anchor.sha256 = payloadSha256(JSON.stringify(receipt));
    fs.writeFileSync(anchorFile, JSON.stringify(anchor));
    const startupFile = path.join(fx.receipts.root, fx.launch.launchId, 'startup.json');
    const startup = JSON.parse(fs.readFileSync(startupFile, 'utf8'));
    Object.assign(startup, { file: virtualSource, ancestor: virtualHome, cwd: virtualCwd });
    fs.writeFileSync(startupFile, JSON.stringify(startup));
    const witnessFile = path.join(fx.receipts.root, `${fx.launch.launchId}.startup.json`);
    const witness = JSON.parse(fs.readFileSync(witnessFile, 'utf8'));
    witness.sha256 = payloadSha256(JSON.stringify(startup));
    fs.writeFileSync(witnessFile, JSON.stringify(witness));
    const catalog = [
      { ...fx.catalog[0], file: paths.join(virtualHome, 'parent.jsonl') },
      {
        ...fx.catalog[1],
        file: paths.join(virtualHome, mixed && platform !== 'win32' ? 'NATIVE.jsonl' : 'native.jsonl'),
      },
    ];
    const key = (value: string) => {
      const absolute = paths.resolve(value);
      return platform === 'win32' ? absolute.toLowerCase() : absolute;
    };
    const ancestors = new Map<string, string>();
    for (let current = paths.dirname(virtualHome); ; current = paths.dirname(current)) {
      const owned = path.join(fx.home, 'virtual-ancestors', String(ancestors.size));
      fs.mkdirSync(owned, { recursive: true });
      ancestors.set(key(current), owned);
      if (current === paths.dirname(current)) break;
    }
    const unmapped: string[] = [];
    const physicalTargets: string[] = [];
    const sourceOpens: string[] = [];
    const logicalSourceOpens: string[] = [];
    const translate = (file: fs.PathLike) => {
      const value = String(file);
      const relative = paths.relative(key(virtualHome), key(value));
      if (relative === '' || (!relative.startsWith('..') && !paths.isAbsolute(relative)))
        return path.join(fx.home, ...relative.split(paths.sep));
      const ancestor = ancestors.get(key(value));
      if (ancestor) return ancestor;
      unmapped.push(value);
      throw new Error(`Unmapped filesystem path: ${value}`);
    };
    const stat = fs.lstatSync;
    const open = fs.openSync;
    const openDirectory = fs.opendirSync;
    const temporaryRoot = platform === 'win32' ? paths.normalize('C:/tmp') : '/tmp';
    let aliasChecks = 0;
    let redirectedCwdParent = false;
    vi.spyOn(os, 'homedir').mockReturnValue(platform === 'win32' ? 'C:/Reader' : '/reader');
    vi.spyOn(os, 'tmpdir').mockReturnValue(platform === 'win32' ? 'C:/ConfiguredTemp' : '/configured/temp');
    vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) => {
      const target = String(file) === temporaryRoot ? fx.home : translate(file);
      physicalTargets.push(target);
      const held = stat(target, options);
      if (redirectedCwdParent && key(String(file)) === key(paths.dirname(virtualCwd)))
        return Object.assign(Object.create(Object.getPrototypeOf(held)), held, { isSymbolicLink: () => true });
      if (String(file) === temporaryRoot) {
        aliasChecks++;
        return Object.assign(Object.create(Object.getPrototypeOf(held)), held, { isSymbolicLink: () => true });
      }
      return held;
    }) as typeof fs.lstatSync);
    vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
      const target = translate(file);
      physicalTargets.push(target);
      const basename = paths.basename(String(file));
      if ((platform === 'win32' ? basename.toLowerCase() : basename) === 'native.jsonl') {
        logicalSourceOpens.push(String(file));
        sourceOpens.push(target);
      }
      return open(target, ...args);
    });
    vi.spyOn(fs, 'opendirSync').mockImplementation(((file: fs.PathLike, options: any) => {
      const target = translate(file);
      physicalTargets.push(target);
      return openDirectory(target, options);
    }) as typeof fs.opendirSync);
    vi.spyOn(fs.realpathSync, 'native').mockImplementation((file) => {
      if (String(file) === '/tmp') {
        aliasChecks++;
        return canonical ? '/private/tmp' : '/redirected/tmp';
      }
      if (key(String(file)) === key(virtualHome)) return virtualHome;
      if (key(String(file)) === key(virtualCwd)) return virtualCwd;
      unmapped.push(String(file));
      throw new Error(`Unmapped real path: ${String(file)}`);
    });
    syncBuiltinESMExports();
    const receipts = new DispatchReceipts(virtualHome, platform);
    assert.equal(receipts.root, virtualRoot);
    const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
    let references: ReturnType<typeof drainRelationships> = [];
    try {
      references = drainRelationships(receipts.relationships(catalog), 31, refusals);
      if (expected) {
        fs.rmdirSync(physicalCwd);
        assert.deepEqual(drainRelationships(receipts.relationships(catalog), 31, refusals), references);
        assert.deepEqual(drainRelationships(new DispatchReceipts(virtualHome, platform).relationships(catalog)), []);
        redirectedCwdParent = true;
        assert.deepEqual(drainRelationships(receipts.relationships(catalog)), []);
        redirectedCwdParent = false;
        fs.rmdirSync(path.dirname(physicalCwd));
        assert.deepEqual(drainRelationships(receipts.relationships(catalog), 31, refusals), references);
      }
    } finally {
      assert.deepEqual(unmapped, []);
      for (const target of physicalTargets) {
        const relative = path.relative(fx.home, target);
        assert.ok(
          target === path.dirname(fx.home) ||
            relative === '' ||
            (!relative.startsWith('..') && !path.isAbsolute(relative)),
          `Receipt fixture accessed an unowned path: ${target}`,
        );
      }
    }
    assert.deepEqual(refusals, []);
    assert.equal(references.length, expected);
    if (expected) {
      assert.equal(references[0].file, catalog[1].file);
      assert.deepEqual([...new Set(sourceOpens)], [fx.file]);
    }
    if (platform === 'win32' && mixed)
      assert.deepEqual([...new Set(logicalSourceOpens)], [paths.join(virtualHome, 'NATIVE.jsonl')]);
    if (temporary) assert.ok(aliasChecks > 0);
  },
);

test('resumable receipt paths refuse redirected ancestors', () => {
  const fx = relationshipFixture();
  const stat = fs.lstatSync;
  let reached = false;
  vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) => {
    const held = stat(file, options);
    if (String(file) !== fx.home) return held;
    reached = true;
    return Object.assign(Object.create(Object.getPrototypeOf(held)), held, { isSymbolicLink: () => true });
  }) as typeof fs.lstatSync);
  syncBuiltinESMExports();
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog), 11), []);
  assert.equal(reached, true);
});

test('directory entry charges survive partial launch abandonment', () => {
  const fx = relationshipFixture();
  const openDirectory = fs.opendirSync;
  const read = fs.readSync;
  let entries = 0;
  let bodyReads = 0;
  let directoryClosed = false;
  vi.spyOn(fs, 'opendirSync').mockImplementation((...args) => {
    const directory = Reflect.apply(openDirectory, fs, args);
    const next = directory.readSync.bind(directory);
    const close = directory.closeSync.bind(directory);
    vi.spyOn(directory, 'readSync').mockImplementation(() => {
      entries++;
      return next();
    });
    vi.spyOn(directory, 'closeSync').mockImplementation(() => {
      directoryClosed = true;
      close();
    });
    return directory;
  });
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    bodyReads++;
    return Reflect.apply(read, fs, args);
  }) as typeof fs.readSync);
  syncBuiltinESMExports();
  const scan = fx.receipts.relationships(fx.catalog);
  let charged = 0;
  for (let step = 0; step < 10_000; step++) {
    const before = entries;
    const next = scan.next({ entries: 1, bytes: 11, checks: 1 });
    assert.equal(next.done, false);
    if (next.done) break;
    assert.equal(next.value.entries, entries - before);
    charged += next.value.entries;
    if (bodyReads) break;
  }
  assert.ok(entries > 0 && bodyReads > 0);
  assert.equal(charged, entries);
  scan.return();
  assert.equal(directoryClosed, true);
});

test('receipt byte grants bound physical reads and retain partial source validation', () => {
  const fx = relationshipFixture();
  const originalRead = fs.readSync;
  let supplied = 0;
  let returned = 0;
  let entries = 0;
  const openDirectory = fs.opendirSync;
  vi.spyOn(fs, 'opendirSync').mockImplementation((...args) => {
    const directory = Reflect.apply(openDirectory, fs, args);
    const readEntry = directory.readSync.bind(directory);
    vi.spyOn(directory, 'readSync').mockImplementation(() => {
      entries++;
      return readEntry();
    });
    return directory;
  });
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    assert.ok(typeof args[3] === 'number' && args[3] <= supplied, 'A physical read exceeded the remaining byte grant.');
    const count = Reflect.apply(originalRead, fs, args) as number;
    returned += count;
    return count;
  }) as typeof fs.readSync);
  syncBuiltinESMExports();
  const scan = fx.receipts.relationships(fx.catalog);
  const references = [];
  for (let step = 0; step < 100_000; step++) {
    supplied = step % 3 === 0 ? 0 : 13;
    const before = returned;
    const beforeEntries = entries;
    const entryGrant = step % 2;
    const next = scan.next({ bytes: supplied, entries: entryGrant, checks: 1 });
    assert.ok(returned - before <= supplied);
    if (next.done) break;
    assert.equal(next.value.entries, entries - beforeEntries);
    assert.ok(next.value.entries <= entryGrant);
    if (next.value.reference) references.push(next.value.reference);
  }
  assert.equal(references.length, 1);
  assert.ok(returned >= fx.opening.length);
});

test.each(['startup', 'accepted'] as const)(
  'receipt reads refuse missing or replaced %s witnesses without recovery',
  (kind) => {
    const fx = relationshipFixture();
    const witness = path.join(fx.receipts.root, `${fx.launch.launchId}.${kind}.json`);
    const original = fs.readFileSync(witness);
    fs.unlinkSync(witness);
    assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
    assert.equal(fs.existsSync(witness), false);
    fs.writeFileSync(witness, original);
    const binding = path.join(fx.receipts.root, fx.launch.launchId, `${kind}.json`);
    const bytes = fs.readFileSync(binding);
    fs.renameSync(binding, binding + '.old');
    fs.writeFileSync(binding, bytes);
    assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
  },
);

test.each(['source', 'ancestor', 'malformed', 'refused', 'legacy', 'collision'] as const)(
  'receipt relationships refuse invalid %s evidence',
  (failure) => {
    const fx = relationshipFixture();
    if (failure === 'source') {
      fs.renameSync(fx.file, fx.file + '.old');
      fs.writeFileSync(fx.file, fx.opening);
    }
    if (failure === 'ancestor') {
      const old = fx.home + '.old';
      fs.renameSync(fx.home, old);
      homes.push(old);
      fs.mkdirSync(fx.home);
      for (const entry of fs.readdirSync(old)) fs.renameSync(path.join(old, entry), path.join(fx.home, entry));
    }
    if (failure === 'malformed') fs.writeFileSync(path.join(fx.receipts.root, `${fx.launch.launchId}.json`), '{}');
    if (failure === 'refused') fx.receipts.startupRefused(fx.launch.launchId, true);
    if (failure === 'legacy') {
      fs.unlinkSync(path.join(fx.receipts.root, fx.launch.launchId, 'startup.json'));
      fs.unlinkSync(path.join(fx.receipts.root, `${fx.launch.launchId}.startup.json`));
    }
    if (failure === 'collision') fx.catalog.push({ ...fx.catalog[1], file: fx.file + '.other' });
    const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
    assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog), 37, refusals), []);
    assert.deepEqual(refusals, []);
  },
);

test('receipt scans revisit delayed bindings, new store tails and changed scope', () => {
  const delayed = relationshipFixture();
  const deferredLaunch = delayed.receipts.reserve({ ...delayed.launch });
  const { launchId: _deferredId, ...deferredStartup } = JSON.parse(
    fs.readFileSync(path.join(delayed.receipts.root, delayed.launch.launchId, 'startup.json'), 'utf8'),
  );
  delayed.receipts.startup(deferredLaunch.launchId, deferredStartup);
  assert.deepEqual(drainRelationships(delayed.receipts.relationship(deferredLaunch.launchId, delayed.catalog)), []);
  delayed.receipts.standaloneSession(deferredLaunch.launchId, turn);
  assert.equal(drainRelationships(delayed.receipts.relationship(deferredLaunch.launchId, delayed.catalog)).length, 1);
  const fx = relationshipFixture('claude', 'codex', true);
  assert.deepEqual(drainRelationships(fx.receipts.relationships([fx.catalog[0]])), []);
  assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog))[0].owned, false);
  const binding = path.join(fx.receipts.root, fx.launch.launchId, 'accepted.json');
  const original = fs.readFileSync(binding);
  fs.renameSync(binding, binding + '.old');
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
  fs.writeFileSync(binding, original);
  assert.notEqual(fs.statSync(binding, { bigint: true }).ino, fs.statSync(binding + '.old', { bigint: true }).ino);
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
  // Replacement cannot recover an accepted witness. A fresh launch remains discoverable.
  const tail = fx.receipts.reserve({ ...fx.launch });
  const { launchId: _launchId, ...startup } = JSON.parse(
    fs.readFileSync(path.join(fx.receipts.root, fx.launch.launchId, 'startup.json'), 'utf8'),
  );
  fx.receipts.startup(tail.launchId, startup);
  fx.receipts.standaloneSession(tail.launchId, turn);
  assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 1);
});

test('receipt source digests reject stable same-identity rewrites', () => {
  const fx = relationshipFixture();
  const original = fs.readFileSync(fx.file);
  fs.writeFileSync(fx.file, Buffer.alloc(original.length, 120));
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
});

test('publication rechecks changed catalog scope', () => {
  const fx = relationshipFixture();
  let lookups = 0;
  assert.deepEqual(
    drainRelationships(fx.receipts.relationships(() => (++lookups <= 2 ? fx.catalog : [fx.catalog[0]]))),
    [],
  );
  assert.equal(drainRelationships(fx.receipts.relationships(fx.catalog)).length, 1);
});

// Reads one launch to its final step and adds up the filesystem checks the scan reported.
function readOneLaunch(scan: Generator<DispatchRelationshipStep, unknown, DispatchRelationshipAllowance>) {
  let checks = 0;
  let last: DispatchRelationshipStep | undefined;
  for (let steps = 0; steps < 100_000; steps++) {
    const next = scan.next({ bytes: 64 * 1024, entries: 1, checks: 1 });
    if (next.done) return { checks, last };
    checks += next.value.checks;
    if (next.value.launchId) last = next.value;
  }
  return assert.fail('The bounded receipt read did not finish.');
}

test('a launch whose requester is outside the catalog stops at the requester reads and names only the requester', () => {
  const fx = relationshipFixture();
  const id = fx.launch.launchId;
  const open = vi.spyOn(fs, 'openSync');
  const lstat = vi.spyOn(fs, 'lstatSync');
  syncBuiltinESMExports();
  const rejected = readOneLaunch(fx.receipts.relationship(id, [fx.catalog[1]]));
  assert.deepEqual(
    open.mock.calls.map(([file]) => path.basename(String(file))),
    [`${id}.json`, 'receipt.json'],
    'the read opened a file after the requester was known',
  );
  const later = lstat.mock.calls
    .map(([file]) => path.basename(String(file)))
    .filter((name) => /accepted|startup/.test(name));
  assert.deepEqual(later, [], 'the read checked a binding after the requester was known');
  assert.deepEqual(rejected.last?.identities, {
    requester: { agent: fx.catalog[0].agent, sessionId: fx.catalog[0].sessionId },
  });
  assert.equal(rejected.last?.reference, undefined);
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  const full = readOneLaunch(fx.receipts.relationship(id, fx.catalog));
  assert.ok(rejected.checks * 2 < full.checks, `${rejected.checks} checks against ${full.checks} for a full read`);
});

test('a launch rejected at its requester links once a later catalog holds the requester', () => {
  const fx = relationshipFixture();
  let catalog = [fx.catalog[1]];
  const id = fx.launch.launchId;
  assert.equal(readOneLaunch(fx.receipts.relationship(id, () => catalog)).last?.reference, undefined);
  catalog = fx.catalog;
  const retried = readOneLaunch(fx.receipts.relationship(id, () => catalog)).last;
  assert.equal(retried?.reference?.sessionId, fx.catalog[1].sessionId);
  assert.equal(retried?.identities?.child?.sessionId, fx.catalog[1].sessionId);
});

test('a launch whose requester is in the catalog reads its bindings and names both identities', () => {
  const fx = relationshipFixture();
  const open = vi.spyOn(fs, 'openSync');
  syncBuiltinESMExports();
  const read = readOneLaunch(fx.receipts.relationship(fx.launch.launchId, fx.catalog));
  const opened = open.mock.calls.map(([file]) => path.basename(String(file)));
  assert.ok(opened.includes('accepted.json') && opened.includes('startup.json'), opened.join(', '));
  assert.ok(read.last?.reference);
  assert.deepEqual(read.last?.identities, {
    requester: { agent: fx.catalog[0].agent, sessionId: fx.catalog[0].sessionId },
    child: { agent: fx.catalog[1].agent, sessionId: fx.catalog[1].sessionId },
  });
});

test('the final step of each launch names it and the identities its catalog lookup matched', () => {
  const fx = relationshipFixture('claude', 'codex');
  const ends = (catalog: SessionFile[]) => {
    const steps: DispatchRelationshipStep[] = [];
    const scan = fx.receipts.relationships(catalog);
    for (let next = scan.next(); !next.done; next = scan.next({ bytes: 1 << 20, entries: 1, checks: 1 }))
      if (next.value.launchId === fx.launch.launchId) steps.push(next.value);
    return steps;
  };
  const identities = {
    requester: { agent: 'claude', sessionId: session },
    child: { agent: 'codex', sessionId: turn },
  };
  const [linked] = ends(fx.catalog);
  assert.equal(linked.launchId, fx.launch.launchId);
  assert.deepEqual(linked.identities, identities);
  assert.equal(linked.reference?.sessionId, turn);
  assert.equal(linked.stop, undefined);
  // A lookup that misses still names the identities, so a later catalog can read the launch again.
  const [missed] = ends([fx.catalog[0]]);
  assert.deepEqual(missed.identities, identities);
  assert.equal(missed.reference, undefined);
  assert.equal(missed.stop, 'session');
  const [elsewhere] = ends([fx.catalog[0], { ...fx.catalog[1], file: path.join(fx.home, 'elsewhere.jsonl') }]);
  assert.deepEqual([elsewhere.reference, elsewhere.stop], [undefined, 'file']);
  // The same bytes in another order keep the identity and size of the opening, and fail its digest.
  fs.writeFileSync(fx.file, Buffer.from(fx.opening).reverse());
  const [opening] = ends(fx.catalog);
  assert.deepEqual([opening.reference, opening.stop], [undefined, 'opening']);
  fs.rmSync(path.join(fx.receipts.root, `${fx.launch.launchId}.json`));
  const [unread] = ends(fx.catalog);
  assert.equal(unread.launchId, fx.launch.launchId);
  assert.equal(unread.identities, undefined);
  assert.equal(unread.stop, undefined);
});

// The transcript lies in its own directory. A new directory at the same path has another identity than the startup binding.
test('the final step of a launch whose startup ancestor was replaced names the stop path', () => {
  const fx = relationshipFixture('claude', 'codex', false, undefined, path.join('transcripts', 'native.jsonl'));
  const ancestor = path.dirname(fx.file);
  fs.renameSync(ancestor, `${ancestor}-replaced`);
  fs.mkdirSync(ancestor);
  const { last } = readOneLaunch(fx.receipts.relationship(fx.launch.launchId, fx.catalog));
  assert.deepEqual([last?.reference, last?.stop], [undefined, 'path']);
});

// A linked launch with its working folder and its transcript in folders of their own. The clock reads an hour after the
// real time, so each file is older than the write margin. `read` gives the final step of one read of the launch, and
// `proved` the final step of a read that takes a proof.
function proofFixture(name = path.join('transcripts', 'native.jsonl')) {
  const cwd = path.join(scratch('arc-dispatch-worker-'), 'work');
  fs.mkdirSync(cwd);
  const fx = relationshipFixture('claude', 'codex', false, cwd, name);
  const id = fx.launch.launchId;
  const now = Date.now() + 3_600_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const read = (catalog: Parameters<DispatchReceipts['relationship']>[1] = fx.catalog, receipts = fx.receipts) =>
    readOneLaunch(receipts.relationship(id, catalog)).last!;
  const proved = (proof: DispatchLaunchProof, catalog = fx.catalog) =>
    readOneLaunch(
      new DispatchReceipts(fx.home).relationship(id, catalog, undefined, false, {
        proof: () => proof,
        shared: { run: 0, states: new Map() },
      }),
    ).last!;
  // The proof of a second read, with the revision of the verification that the first read saved.
  const link = () => {
    read();
    fx.receipts.checkpointRelationships();
    const proof = read().proof!;
    return { ...proof, saved: fx.receipts.checkpointRelationships().get(id)! };
  };
  const entry = (name: string) => path.join(fx.receipts.root, name.replaceAll('<id>', id));
  return { ...fx, id, cwd, now, read, proved, link, entry };
}
type ProofFixture = ReturnType<typeof proofFixture>;
const aCatalogThat = (fx: ProofFixture, change: (lookup: number) => boolean) => {
  let lookups = 0;
  return () => (change(++lookups) ? [] : fx.catalog);
};

test.each<[string, (fx: ProofFixture) => SessionFile[], (step: DispatchRelationshipStep, fx: ProofFixture) => void]>([
  [
    'a link',
    (fx) => {
      // The first checkpoint writes the verification. The next can return its unchanged revision.
      assert.ok(fx.read().proof);
      fx.receipts.checkpointRelationships();
      return fx.catalog;
    },
    (step) => {
      assert.equal(step.reference?.sessionId, turn);
      assert.deepEqual(
        { ...step.proof?.link, reservedAt: undefined },
        { name: 'test', owned: true, reservedAt: undefined },
      );
    },
  ],
  [
    'a link whose working folder is gone and whose verification is saved',
    (fx) => {
      fx.link();
      fs.rmdirSync(fx.cwd);
      return fx.catalog;
    },
    (step) => {
      assert.equal(step.reference?.sessionId, turn);
      assert.equal(step.proof?.cache, true);
    },
  ],
  [
    'a stop at the requester',
    () => [],
    (step) => assert.deepEqual(step.proof?.identities, { requester: { agent: 'claude', sessionId: session } }),
  ],
  ['a stop at the dispatched session', (fx) => fx.catalog.slice(0, 1), (step) => assert.equal(step.stop, 'session')],
  [
    'a stop at the row file',
    (fx) => [fx.catalog[0], { ...fx.catalog[1], file: `${fx.file}.other` }],
    (step) => assert.equal(step.stop, 'file'),
  ],
  [
    'a missing binding',
    (fx) => {
      fs.rmSync(fx.entry('<id>/accepted.json'));
      return fx.catalog;
    },
    (step, fx) => assert.ok(step.absent?.includes(`${fx.id}.accepted.json`)),
  ],
])('%s gives a proof that another read of the launch confirms', (_name, prepare, check) => {
  const fx = proofFixture();
  const catalog = prepare(fx);
  const receipts = new DispatchReceipts(fx.home);
  const step = fx.read(catalog, receipts);
  assert.ok(step.proof);
  check(step, fx);
  const proof = { ...step.proof };
  if (proof.real !== undefined) proof.saved = receipts.checkpointRelationships().get(fx.id);
  const replay = fx.proved(proof, catalog);
  assert.equal(replay.proved, true);
  assert.deepEqual(
    { ...replay, proof: undefined, proved: undefined },
    { ...step, proof: undefined, proved: undefined },
  );
});

// Only one timestamp on the launch anchor crosses the two-second write margin.
function youngAnchor(fx: ProofFixture, field: 'mtimeNs' | 'ctimeNs') {
  const file = fx.entry('<id>.json');
  const stat = fs.lstatSync;
  let time = BigInt(fx.now - 2_000) * 1_000_000n;
  vi.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options: any) => {
    const held = stat(target, options);
    if (held && String(target) === file && options?.bigint) Object.assign(held, { [field]: time });
    return held;
  }) as typeof fs.lstatSync);
  syncBuiltinESMExports();
  const atMargin = fx.read();
  assert.ok(atMargin.proof);
  assert.equal(atMargin.reference?.sessionId, turn);
  time += 1n;
  const inside = fx.read();
  assert.deepEqual(inside.reference, atMargin.reference);
  return inside;
}

test.each<[string, (fx: ProofFixture) => DispatchRelationshipStep]>([
  [
    'a refusal',
    (fx) => {
      failStat(fx.entry('<id>/accepted.json'));
      return fx.read();
    },
  ],
  [
    'a cancel',
    (fx) => {
      const controller = new AbortController();
      const catalog = () => (controller.abort(), []);
      return readOneLaunch(fx.receipts.relationship(fx.id, catalog, controller.signal)).last!;
    },
  ],
  [
    'a transcript that can grow',
    (fx) => readOneLaunch(fx.receipts.relationship(fx.id, fx.catalog, undefined, true)).last!,
  ],
  [
    'a verification that only the memory holds',
    (fx) => {
      fx.read();
      fs.rmdirSync(fx.cwd);
      const step = fx.read();
      assert.ok(step.reference, 'the retained verification gave no link');
      return step;
    },
  ],
  [
    'a witness that does not parse',
    (fx) => {
      fs.writeFileSync(fx.entry('<id>.accepted.json'), '{');
      return fx.read();
    },
  ],
  [
    'a stop at the paths',
    (fx) => {
      const ancestor = path.dirname(fx.file);
      fs.renameSync(ancestor, `${ancestor}-replaced`);
      fs.mkdirSync(ancestor);
      const step = fx.read();
      assert.equal(step.stop, 'path');
      return step;
    },
  ],
  [
    'a stop at the opening',
    (fx) => {
      const step = fx.read(aCatalogThat(fx, (lookup) => lookup === 3));
      assert.equal(step.stop, 'opening');
      return step;
    },
  ],
  ['a young modification time', (fx) => youngAnchor(fx, 'mtimeNs')],
  ['a young change time', (fx) => youngAnchor(fx, 'ctimeNs')],
])('a read with %s gives no proof', (_name, last) => {
  assert.equal(last(proofFixture()).proof, undefined);
});

// Throws an access failure for each stat of one path.
function failStat(file: string, times = Infinity) {
  const stat = fs.lstatSync;
  vi.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options: any) => {
    if (String(target) === file && times-- > 0) throw Object.assign(new Error('No access'), { code: 'EACCES' });
    return stat(target, options);
  }) as typeof fs.lstatSync);
  syncBuiltinESMExports();
}

// The store lies in `/tmp` of a simulated macOS. When the alias resolves to `/private/tmp`, the read stops its walk
// there.
test.each([
  ['/private/tmp', false],
  ['/tmp', true],
])('a read below a macOS /tmp whose real path is %s gives a proof: %s', (physical, provable) => {
  const fx = proofFixture();
  const ancestors = new Map([
    ['/', path.join(fx.home, 'virtual-root')],
    ['/tmp', path.join(fx.home, 'virtual-tmp')],
  ]);
  for (const directory of ancestors.values()) fs.mkdirSync(directory);
  const unmapped: string[] = [];
  const mapped = (file: fs.PathLike) => {
    const value = String(file);
    const relative = path.posix.relative('/tmp/arc', value);
    if (relative === '' || (!relative.startsWith('..') && !path.posix.isAbsolute(relative)))
      return path.join(fx.home, relative);
    const ancestor = ancestors.get(value);
    if (ancestor) return ancestor;
    unmapped.push(value);
    throw new Error(`Unmapped filesystem path: ${value}`);
  };
  const { lstatSync, openSync } = fs;
  vi.spyOn(os, 'homedir').mockReturnValue('/reader');
  vi.spyOn(os, 'tmpdir').mockReturnValue('/configured/temp');
  vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) =>
    lstatSync(mapped(file), options)) as typeof fs.lstatSync);
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => openSync(mapped(file), ...args));
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((file) => {
    if (String(file) === '/tmp') return physical;
    unmapped.push(String(file));
    throw new Error(`Unmapped real path: ${String(file)}`);
  });
  syncBuiltinESMExports();
  const step = fx.read([], new DispatchReceipts('/tmp/arc', 'darwin'));
  assert.deepEqual(step.identities, { requester: { agent: 'claude', sessionId: session } });
  assert.equal(step.proof !== undefined, provable);
  assert.deepEqual(unmapped, []);
});

test('a proof that holds gives the final step of a read and opens no file, and each changed part breaks it', () => {
  const fx = proofFixture();
  const proof = fx.link();
  const read = fx.read();
  const open = vi.spyOn(fs, 'openSync');
  syncBuiltinESMExports();
  const step = fx.proved(proof);
  assert.equal(open.mock.calls.length, 0);
  assert.equal(step.proof, proof);
  assert.deepEqual({ ...step, proof: undefined, proved: undefined }, { ...read, proof: undefined, proved: undefined });
  assert.equal(step.proved, true);
  const stat = fs.lstatSync;
  const changed = (file: string, change: (held: fs.BigIntStats) => object) => {
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options: any) => {
      const held = stat(target, options) as unknown as fs.BigIntStats | undefined;
      if (String(target) !== file) return held;
      return held
        ? Object.assign(Object.create(Object.getPrototypeOf(held)), held, change(held))
        : stat(fx.file, options);
    }) as typeof fs.lstatSync);
    syncBuiltinESMExports();
    const last = fx.proved(proof);
    spy.mockRestore();
    syncBuiltinESMExports();
    return last.proved;
  };
  assert.ok(proof.states.length > 15);
  for (const [file, state] of proof.states) {
    assert.equal(
      changed(file, (held) => ({ ino: held.ino + 1n })),
      undefined,
      `another identity of ${file}`,
    );
    if (state !== '-')
      assert.equal(
        changed(file, () => ({ isSymbolicLink: () => true })),
        undefined,
        `a link at ${file}`,
      );
    if (state.split(':').length === 5)
      for (const part of ['size', 'mtimeNs', 'ctimeNs'] as const)
        assert.equal(
          changed(file, (held) => ({ [part]: held[part] + 1n })),
          undefined,
          `another ${part} of ${file}`,
        );
  }
  const native = vi.spyOn(fs.realpathSync, 'native').mockImplementation(() => `${proof.real}-other`);
  syncBuiltinESMExports();
  assert.equal(fx.proved(proof).proved, undefined, 'another real path');
  native.mockRestore();
  syncBuiltinESMExports();
  assert.equal(fx.proved({ ...proof, saved: undefined }).proved, undefined, 'no saved revision');
  assert.equal(fx.proved(proof).proved, true, 'the restored parts');
  // A failed call breaks the proof without a refusal, and the read that follows gives the link.
  failStat(fx.entry('<id>.json'), 1);
  const failed = fx.proved(proof);
  assert.deepEqual([failed.proved, failed.refusal, !!failed.reference], [undefined, undefined, true]);
  fs.rmSync(path.join(fx.home, 'cache', 'dispatch-relationships', `${fx.id}.json`));
  assert.equal(fx.proved(proof).proved, undefined, 'a deleted verification');
});

test('two proofs share one stat of each folder above their paths and take their own of the folders that they name', () => {
  // The transcript lies in the home, so the startup ancestor is also the folder above the store root.
  const fx = proofFixture('native.jsonl');
  const { competitor } = competingRelationshipFixture('claude', 'codex', fx);
  const read = () => readOneLaunch(fx.receipts.relationship(competitor.launchId, fx.catalog)).last!;
  read();
  fx.receipts.checkpointRelationships();
  const other = read().proof!;
  other.saved = fx.receipts.checkpointRelationships().get(competitor.launchId);
  const proof = fx.link();
  const shared = { run: 0, states: new Map<string, string>() };
  const calls = new Map<string, number>();
  const stat = fs.lstatSync;
  vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) => {
    calls.set(String(file), (calls.get(String(file)) ?? 0) + 1);
    return stat(file, options);
  }) as typeof fs.lstatSync);
  const native = vi.spyOn(fs.realpathSync, 'native');
  syncBuiltinESMExports();
  for (const [id, held] of [
    [fx.id, proof],
    [competitor.launchId, other],
  ] as const) {
    const { last } = readOneLaunch(
      new DispatchReceipts(fx.home).relationship(id, fx.catalog, undefined, false, { proof: () => held, shared }),
    );
    assert.equal(last?.proved, true);
  }
  for (const file of [path.dirname(fx.home), path.dirname(fx.cwd)])
    assert.ok(shared.states.has(file), `${file} is not shared`);
  for (const file of shared.states.keys()) assert.equal(calls.get(file), 1, file);
  for (const file of [fx.cwd, fx.receipts.root, fx.home, fx.file]) assert.equal(calls.get(file), 4, file);
  for (const id of [fx.id, competitor.launchId]) assert.equal(calls.get(path.join(fx.receipts.root, id)), 2, id);
  assert.deepEqual(native.mock.calls, [[fx.cwd], [fx.cwd]]);
});

test('a saved verification gives a revision only when it was equal, unchanged and older than the write margin', () => {
  const fx = proofFixture();
  const cache = path.join(fx.home, 'cache', 'dispatch-relationships', `${fx.id}.json`);
  const saved = () => {
    assert.ok(fx.read().reference);
    return fx.receipts.checkpointRelationships().has(fx.id);
  };
  assert.equal(saved(), false, 'the write gave a revision');
  assert.equal(saved(), true);
  const young = (fx.now - 1_000) / 1000;
  fs.utimesSync(cache, young, young);
  assert.equal(saved(), false, 'a young file gave a revision');
  const old = young - 3600;
  fs.utimesSync(cache, old, old);
  const close = fs.closeSync;
  let closes = 0;
  // Another process replaces the times of the file just after each read.
  const spy = vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
    close(fd);
    closes++;
    fs.utimesSync(cache, old - closes, old - closes);
  });
  syncBuiltinESMExports();
  assert.equal(saved(), false, 'a file that changed during the read gave a revision');
  spy.mockRestore();
  syncBuiltinESMExports();
  assert.equal(saved(), true);
  fs.writeFileSync(cache, JSON.stringify('0'.repeat(64)));
  assert.equal(saved(), false, 'a repaired file gave a revision');
});

const hostedOptions = (home: string) => ({ cwd: path.join(home, 'work'), name: 'Review', agentRun: true });
// A hosted launch of a Claude session by a Codex session. The clock reads an hour after the real time, so a read of the
// launch gives a proof.
function hostedLaunchFixture(options?: (home: string) => ReturnType<typeof hostedOptions>, submission = 1) {
  const home = scratch('arc-dispatch-hosted-');
  const receipts = new DispatchReceipts(home);
  const host = new HostedDispatch(
    receipts,
    () => null,
    () => null,
  );
  const request = { requester: session, requesterProvider: 'codex' as const };
  const id = options
    ? host.reserve(
        origin,
        { ...request, params: { prompt: 'review', name: options(home).name, agentRun: options(home).agentRun } },
        { cwd: options(home).cwd },
      )
    : receipts.reserve({
        origin,
        requester: { provider: 'codex', id: session },
        policy: null,
        promptSha256: payloadSha256('review'),
        completion: 'manual',
        alias: null,
      }).launchId;
  const bind = () =>
    receipts.bind(id, { provider: 'claude', sessionId: turn, submissionId: submission, nativeTurnId: '1' });
  const row = (agent: 'claude' | 'codex', sessionId: string, name: string): SessionFile => ({
    agent,
    sessionId,
    file: path.join(home, name),
    size: 0,
    mtimeMs: 0,
  });
  const catalog = [row('codex', session, 'parent.jsonl'), row('claude', turn, 'child.jsonl')];
  const now = Date.now() + 3_600_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const read = (rows = catalog, proof?: DispatchLaunchProof) =>
    readOneLaunch(
      new DispatchReceipts(home).relationship(id, rows, undefined, false, {
        proof: () => proof,
        shared: { run: 0, states: new Map() },
      }),
    ).last!;
  return { home, receipts, id, bind, row, catalog, read };
}

test.each([
  ['with its working folder, name and ownership', hostedOptions],
  ['without them', undefined],
] as const)('a hosted launch links from its receipt and its binding %s', (_name, options) => {
  const fx = hostedLaunchFixture(options, 3);
  const pending = fx.read();
  assert.deepEqual([pending.reference, pending.absent], [undefined, [`${fx.id}.accepted.json`]]);
  fx.bind();
  const { reservedAt } = fx.receipts.launch(fx.id);
  const linked = fx.read();
  assert.deepEqual(linked.reference, {
    kind: 'dispatch',
    agent: 'claude',
    parentSessionId: session,
    sessionId: turn,
    file: fx.catalog[1].file,
    toolUseIds: [],
    name: options ? 'Review' : null,
    owned: false,
    ...(options ? {} : { ownerUnknown: true }),
    reservedAt,
  });
  assert.deepEqual(linked.keyed, options ? { cwd: hostedOptions(fx.home).cwd } : undefined);
  // The link needs one row for each end, a plain transcript of a session of its own, and two different sessions.
  const [parent, child] = fx.catalog;
  for (const [name, rows] of [
    ['no row of the worker', [parent]],
    ['two rows of the worker', [parent, child, fx.row('claude', turn, 'copy.jsonl')]],
    ['a child transcript', [parent, { ...child, childTranscript: true }]],
    ['a compressed transcript', [parent, { ...child, file: `${child.file}.zst` }]],
  ] as const)
    assert.deepEqual([fx.read([...rows]).reference, fx.read([...rows]).stop], [undefined, 'session'], name);
  const twice = fx.read([parent, child, fx.row('codex', session, 'copy.jsonl')]);
  assert.deepEqual([twice.reference, twice.identities?.child], [undefined, undefined]);
  // The saved proof of the link settles the launch for every catalog, and a changed binding breaks it.
  const roots = [fx.home];
  assert.ok(linked.proof);
  assert.ok(fx.receipts.writeLaunchProofs(roots, new Map([[fx.id, linked.proof]]), null));
  const proof = fx.receipts.readLaunchProofs(roots).launches.get(fx.id);
  assert.deepEqual(proof, linked.proof);
  const proved = fx.read(fx.catalog, proof);
  assert.deepEqual([proved.proved, proved.reference], [true, linked.reference]);
  assert.deepEqual([fx.read([parent], proof).proved, fx.read([parent], proof).stop], [true, 'session']);
  const binding = path.join(fx.receipts.root, fx.id, 'accepted.json');
  fs.writeFileSync(binding, fs.readFileSync(binding, 'utf8').replace(turn, session));
  assert.deepEqual([fx.read(fx.catalog, proof).proved, fx.read(fx.catalog, proof).reference], [undefined, undefined]);
});

test('a hosted launch whose worker is its own requester gives no link', () => {
  const fx = hostedLaunchFixture(hostedOptions);
  fx.receipts.bind(fx.id, { provider: 'codex', sessionId: session, submissionId: 1, nativeTurnId: 'turn' });
  const last = fx.read();
  assert.deepEqual([last.reference, last.stop], [undefined, 'session']);
});

test('a hosted launch that the reader asked for claims reader ownership', () => {
  const fx = hostedLaunchFixture((home) => ({ ...hostedOptions(home), agentRun: false }));
  fx.bind();
  assert.equal(fx.read().reference?.owned, true);
});

// The proofs of five launch IDs, one of each kind: a link, a link whose working folder is gone, a missing binding, a
// stop at the requester and a stop at the dispatched session.
function savedProofFixture() {
  const fx = proofFixture();
  const link = fx.link();
  fs.rmdirSync(fx.cwd);
  const gone = fx.read(fx.catalog, new DispatchReceipts(fx.home)).proof!;
  assert.equal(gone.cache, true);
  const [requester, session] = [fx.read([]).proof!, fx.read(fx.catalog.slice(0, 1)).proof!];
  fs.rmSync(fx.entry('<id>/accepted.json'));
  const missing = fx.read().proof!;
  // Each proof names the paths of its own launch.
  const proofs = new Map(
    [link, gone, missing, requester, session].map((proof, index): [string, DispatchLaunchProof] => {
      const id = `${String(index).repeat(8)}-9999-2222-3333-444444444444`;
      return [id, JSON.parse(JSON.stringify(proof).replaceAll(fx.id, id))];
    }),
  );
  const roots = [path.join(fx.home, 'repository')];
  fs.mkdirSync(path.join(roots[0], '.git'), { recursive: true });
  const write = (held: Parameters<DispatchReceipts['writeLaunchProofs']>[2] = null, launches = proofs) => {
    const save = fx.receipts.writeLaunchProofs(roots, launches, held);
    assert.ok(save);
    return save;
  };
  const restore = (of = roots) => new DispatchReceipts(fx.home).readLaunchProofs(of);
  const content = (file: string) =>
    JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[1]) as { text: string[]; launches: Record<string, any> };
  // Changes the content of the file and gives it the digest of the new content.
  const forge = (file: string, change: (value: ReturnType<typeof content>) => void) => {
    const value = content(file);
    change(value);
    const line = JSON.stringify(value);
    fs.writeFileSync(file, `${payloadSha256(line)}\n${line}`);
  };
  return { ...fx, proofs, roots, write, restore, content, forge };
}

test('saved launch proofs come back equal, share their paths and give the state of their save', () => {
  const fx = savedProofFixture();
  const save = fx.write();
  const restored = fx.restore();
  assert.deepEqual([...restored.launches], [...fx.proofs]);
  assert.deepEqual(restored.save, save);
  const { text } = fx.content(save.file);
  assert.equal(new Set(text).size, text.length, 'a text stands twice');
  for (const id of fx.proofs.keys()) assert.ok(!text.some((value) => value.includes(id)), 'a text holds a launch ID');
  // The order of the reads does not change the text.
  assert.deepEqual(fx.write(null, new Map([...fx.proofs].reverse())), save);
});

test('every worktree of a repository takes the same saved proofs, in any order of the roots', () => {
  const fx = savedProofFixture();
  const [main, other] = [fx.roots[0], path.join(fx.home, 'other')];
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const worktree = path.join(fx.home, 'worktree');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'one'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'one', 'commondir'), '../..\n');
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: ../repository/.git/worktrees/one\n');
  const { file } = fx.write();
  for (const roots of [[worktree], [worktree, main]]) assert.equal(fx.restore(roots).save?.file, file);
  for (const roots of [[other], [main, other]]) assert.equal(fx.restore(roots).save, null);
  const both = fx.receipts.writeLaunchProofs([main, other], fx.proofs, null);
  assert.ok(both);
  assert.notEqual(both.file, file);
  assert.equal(fx.restore([other, worktree]).save?.file, both.file);
  fs.rmSync(path.join(worktree, '.git'));
  fs.rmdirSync(worktree);
  assert.equal(fx.restore([other, worktree, main]).save?.file, both.file);
});

test.each<[string, number, (saved: Record<string, any>, text: string[]) => void, boolean?]>([
  ['no state', 0, (saved) => (saved.states = [])],
  ['a state that is no revision', 0, (saved) => (saved.states[0][1] = '1:2:3')],
  ['a position outside the texts', 0, (saved, text) => (saved.states[0][0] = text.length)],
  ['a relative path', 0, (saved, text) => (saved.states[0][0] = text.push('arc') - 1)],
  ['an unknown provider', 0, (saved) => (saved.identities.child.agent = 'other')],
  ['a session that is no ID', 0, (saved) => (saved.identities.requester.sessionId = 'other')],
  ['an invalid requester on a negative proof', 2, (saved) => (saved.requester.sessionId = 'other')],
  ['a link without its startup file', 0, (saved) => delete saved.file],
  ['a link without its startup revision', 1, (saved) => delete saved.startup],
  ['a link without its owner', 1, (saved) => delete saved.link.owned],
  ['an extra field in its link', 0, (saved) => (saved.link.file = 'other'), true],
  ['a real path without a working folder', 0, (saved) => delete saved.keyed],
  ['a real path without a saved verification', 0, (saved) => delete saved.saved],
])('saved proofs keep only valid entries and known fields with %s', (_name, index, change, keep) => {
  const fx = savedProofFixture();
  const { file } = fx.write();
  const id = [...fx.proofs.keys()][index];
  fx.forge(file, ({ launches, text }) => change(launches[id], text));
  assert.deepEqual(
    [...fx.restore().launches],
    [...fx.proofs].filter(([other]) => keep || other !== id),
  );
});

test('saved proofs use a 64 MiB limit for reading and writing', () => {
  const fx = savedProofFixture();
  const limit = 64 * 1024 * 1024;
  const held = fx.write();
  const byteLength = Buffer.byteLength;
  let measured = limit + 1;
  const sizes = vi
    .spyOn(Buffer, 'byteLength')
    .mockImplementation((value, encoding) =>
      typeof value === 'string' && value.startsWith('{"version":') && value.includes('"savedAt":')
        ? measured - 65
        : byteLength(value, encoding),
    );
  const changed = new Map([...fx.proofs].slice(1));
  assert.deepEqual(fx.write(held, changed), held);
  measured = limit;
  assert.notDeepEqual(fx.write(held, changed), held);
  sizes.mockRestore();
  assert.equal(fx.restore().launches.size, 4);
  fs.truncateSync(held.file, limit + 1);
  const read = vi.spyOn(fs, 'readSync');
  syncBuiltinESMExports();
  assert.equal(fx.restore().launches.size, 0);
  assert.equal(read.mock.calls.length, 0);
});

test('an equal save renews an old file and a write removes expired regular files', () => {
  const fx = savedProofFixture();
  const day = 24 * 60 * 60_000;
  const save = fx.write();
  const aged = (file: string, age: number) => fs.utimesSync(file, (fx.now - age) / 1000, (fx.now - age) / 1000);
  const state = () => {
    const { ino, mtimeMs } = fs.statSync(save.file);
    return { ino, age: Math.round(fx.now - mtimeMs) };
  };
  aged(save.file, day - 1000);
  const { ino } = state();
  assert.deepEqual(fx.write(save), save);
  assert.deepEqual(state(), { ino, age: day - 1000 });
  const [old, recent] = ['old', 'recent'].map((name) => path.join(path.dirname(save.file), `${name}.json`));
  const folder = path.join(path.dirname(save.file), 'folder');
  fs.mkdirSync(folder);
  aged(folder, 30 * day + 1000);
  for (const file of [old, recent]) fs.writeFileSync(file, '');
  aged(old, 30 * day + 1000);
  aged(recent, 30 * day - 1000);
  aged(save.file, day + 1000);
  assert.deepEqual(fx.write(save), save);
  assert.deepEqual(state(), { ino, age: 0 });
  assert.ok(fs.existsSync(old), 'a save that wrote nothing deleted a file');
  fx.write(save, new Map([...fx.proofs].slice(1)));
  assert.deepEqual([fs.existsSync(old), fs.existsSync(recent)], [false, true]);
  assert.ok(fs.existsSync(folder));
  assert.equal(fx.restore().launches.size, 4);
  // A file that is gone is written again.
  fs.rmSync(save.file);
  fx.write(save);
  assert.equal(fx.restore().launches.size, 5);
});

test('proofs of a replaced store are neither saved nor restored', () => {
  const fx = savedProofFixture();
  assert.throws(() => fx.receipts.writeLaunchProofs(fx.roots, fx.proofs, null, '1:2'));
  assert.equal(fs.existsSync(path.join(fx.home, 'cache', 'dispatch-proofs')), false);
  fx.write();
  assert.equal(fx.receipts.readLaunchProofs(fx.roots, '1:2').launches.size, 0);
});

test('receipt readers recheck early evidence after partial source reads', () => {
  const fx = relationshipFixture();
  const original = fs.readSync;
  const source = fs.statSync(fx.file, { bigint: true });
  let changed = false;
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    const count = Reflect.apply(original, fs, args) as number;
    if (!changed && fs.fstatSync(args[0], { bigint: true }).ino === source.ino) {
      changed = true;
      fs.writeFileSync(path.join(fx.receipts.root, `${fx.launch.launchId}.accepted.json`), '{}');
    }
    return count;
  }) as typeof fs.readSync);
  syncBuiltinESMExports();
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
  assert.equal(changed, true);
});

test('a proof drops the link when two refusal markers trade places during its checks', () => {
  const fx = proofFixture();
  const proof = fx.link();
  const outer = fx.entry('<id>.startup-refused.json');
  const inner = fx.entry('<id>/startup-refused.json');
  fs.writeFileSync(outer, '');
  const stat = fs.lstatSync;
  vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) => {
    const held = stat(file, options);
    if (String(file) === inner && !held) {
      fs.writeFileSync(inner, '');
      fs.rmSync(outer);
    }
    return held;
  }) as typeof fs.lstatSync);
  syncBuiltinESMExports();
  const step = fx.proved(proof);
  assert.ok(fs.existsSync(inner));
  assert.equal(step.proved, undefined);
  assert.equal(step.reference, undefined);
});

test.each(
  (['claude', 'codex'] as const).flatMap((provider) =>
    (
      [
        'append',
        'touch',
        'siblings',
        'rewrite',
        'rewrite-growth',
        'shrink',
        'drop-tail',
        'replace',
        'append-replace',
        'append-rewrite',
        'append-drop',
        'cwd',
        'redirect',
      ] as const
    ).flatMap((mode) => [false, true].map((growingTranscripts) => ({ provider, mode, growingTranscripts }))),
  ),
)('receipt reader preserves $provider source evidence for $mode (growing $growingTranscripts)', (row) => {
  const { provider, mode, growingTranscripts } = row;
  const current = relationshipFixture('codex', provider);
  if (mode === 'drop-tail') fs.appendFileSync(current.file, 'tail');
  const sourceStat = fs.statSync(current.file, { bigint: true });
  const read = fs.readSync;
  let touched = false;
  let reads = 0;
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    const count = Reflect.apply(read, fs, args) as number;
    if (args[4] !== 0 || count === 0 || fs.fstatSync(args[0], { bigint: true }).ino !== sourceStat.ino) return count;
    // The file grows during each read before the last one. The replacement comes during the last, so no later read sees it.
    reads++;
    if (touched && mode === 'append-replace') {
      if (reads < 4) fs.appendFileSync(current.file, 'appended');
      else {
        fs.renameSync(current.file, current.file + '.old');
        fs.copyFileSync(current.file + '.old', current.file);
      }
    }
    // The rewrite comes during the second read, which only growth starts.
    if (touched && mode === 'append-rewrite') {
      const fd = fs.openSync(current.file, 'r+');
      fs.writeSync(fd, Buffer.from('!'), 0, 1, 0);
      fs.closeSync(fd);
    }
    if (!touched) {
      touched = true;
      if (mode.startsWith('append')) fs.appendFileSync(current.file, 'appended');
      if (mode === 'touch') fs.utimesSync(current.file, new Date(0), new Date(0));
      if (mode === 'drop-tail') fs.truncateSync(current.file, current.opening.length);
      if (mode === 'siblings') {
        fs.writeFileSync(path.join(current.receipts.root, 'parallel.lock'), 'lock');
        fs.writeFileSync(path.join(current.receipts.root, current.launch.launchId, 'checkpoint.json'), '{}');
      }
      if (mode === 'rewrite' || mode === 'rewrite-growth') {
        const fd = fs.openSync(current.file, 'r+');
        fs.writeSync(fd, Buffer.from('!'), 0, 1, 0);
        fs.closeSync(fd);
        if (mode === 'rewrite-growth') fs.appendFileSync(current.file, 'growth');
      }
      if (mode === 'shrink') fs.truncateSync(current.file, current.opening.length - 1);
      if (mode === 'replace') {
        fs.renameSync(current.file, current.file + '.old');
        fs.writeFileSync(current.file, current.opening);
      }
      if (mode === 'redirect') {
        fs.renameSync(current.file, current.file + '.old');
        fs.symlinkSync(current.file + '.old', current.file);
      }
    }
    return count;
  }) as typeof fs.readSync);
  // The descriptor check sees the appended bytes, and the path check after it sees the first size again.
  if (mode === 'append-drop') {
    const lstat = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation((file: fs.PathLike, options?: fs.StatSyncOptions) => {
      if (touched && String(file) === current.file) fs.truncateSync(current.file, Number(sourceStat.size));
      return lstat(file, options);
    });
  }
  if (mode === 'cwd') {
    const realpath = fs.realpathSync.native;
    vi.spyOn(fs.realpathSync, 'native').mockImplementation((file) =>
      String(file) === current.home ? current.home + '.different' : realpath(file),
    );
  }
  syncBuiltinESMExports();
  const scope = { skip: () => false, growingTranscripts };
  const references = drainRelationships(
    current.receipts.relationships(current.catalog, undefined, undefined, true, scope),
    11,
  );
  const linked = mode === 'siblings' || (growingTranscripts && (mode === 'append' || mode === 'touch'));
  assert.equal(references.length, linked ? 1 : 0, `${provider} ${mode}`);
  if (mode !== 'cwd') assert.equal(touched, true);
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

test.each(['changing', 'other-launch', 'later-quiet'] as const)('source deferral permits %s progress', (assertion) => {
  const growing = relationshipFixture();
  const other = relationshipFixture();
  const otherId = 'f1234567-1234-1234-1234-123456789abc';
  const later = growing.receipts.reserve({ ...other.launch });
  const { launchId: _otherLaunch, ...startup } = JSON.parse(
    fs.readFileSync(path.join(other.receipts.root, other.launch.launchId, 'startup.json'), 'utf8'),
  );
  growing.receipts.startup(later.launchId, startup);
  growing.receipts.standaloneSession(later.launchId, otherId);
  const catalog = [...growing.catalog, { ...other.catalog[1], sessionId: otherId }];
  const sourceStat = fs.statSync(growing.file, { bigint: true });
  const originalRead = fs.readSync;
  let appends = 0;
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    const count = Reflect.apply(originalRead, fs, args) as number;
    if (count > 0 && fs.fstatSync(args[0], { bigint: true }).ino === sourceStat.ino) {
      fs.appendFileSync(growing.file, 'x');
      appends++;
    }
    return count;
  }) as typeof fs.readSync);
  syncBuiltinESMExports();
  const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
  const references = drainRelationships(growing.receipts.relationships(catalog), 11, refusals);
  assert.deepEqual(refusals, []);
  assert.ok(appends > 0);
  if (assertion === 'changing')
    assert.equal(
      references.some((reference) => reference.sessionId === turn),
      false,
    );
  if (assertion === 'other-launch')
    assert.equal(
      references.some((reference) => reference.sessionId === otherId),
      true,
    );
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  if (assertion === 'later-quiet')
    assert.equal(drainRelationships(growing.receipts.relationships(catalog), 11).length, 2);
});

test.each(['short', 'throw', 'unqualified'] as const)('requested byte charges survive %s reads', (mode) => {
  const fx = relationshipFixture();
  const originalRead = fs.readSync;
  const readWindow = openReadWindow();
  let requested = 0;
  let returned = 0;
  let attempts = 0;
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    requested += args[3];
    attempts++;
    if (mode === 'throw') throw new Error('injected read failure');
    const count = Reflect.apply(originalRead, fs, [args[0], args[1], args[2], Math.min(args[3], 1), args[4]]) as number;
    returned += count;
    if (mode === 'unqualified') (args[1] as Buffer).fill(33, args[2], args[2] + count);
    return count;
  }) as typeof fs.readSync);
  syncBuiltinESMExports();
  const scan = fx.receipts.relationship(fx.launch.launchId, fx.catalog);
  const references = [];
  let completed = false;
  for (let step = 0; step < 100_000; step++) {
    const before = requested;
    const next = scan.next({ bytes: 13, entries: 1, checks: 1 });
    if (next.done) {
      completed = true;
      break;
    }
    assert.equal(next.value.bytes, requested - before);
    if (next.value.reference) references.push(next.value.reference);
  }
  scan.return(null);
  assert.equal(completed, true);
  assert.ok(attempts > 0);
  assert.ok(requested > returned);
  assert.equal(closeReadWindow(readWindow).bytes, returned);
  assert.equal(references.length, mode === 'short' ? 1 : 0);
});

test('receipt anchor digests reject same-identity receipt edits', () => {
  const fx = relationshipFixture();
  const file = path.join(fx.receipts.root, fx.launch.launchId, 'receipt.json');
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  receipt.standalone.name = 'changed name';
  fs.writeFileSync(file, JSON.stringify(receipt));
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
});

test('receipt readers reject changed committed digests', () => {
  const fx = relationshipFixture();
  const file = path.join(fx.receipts.root, `${fx.launch.launchId}.accepted.json`);
  const witness = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...witness, sha256: '0'.repeat(64) }));
  assert.deepEqual(drainRelationships(fx.receipts.relationships(fx.catalog)), []);
});

test('opened receipt descriptors enforce the JSON limit before body reads', () => {
  const fx = relationshipFixture();
  const originalOpen = fs.openSync;
  const originalStat = fs.fstatSync;
  const originalRead = fs.readSync;
  const anchor = path.join(fx.receipts.root, `${fx.launch.launchId}.json`);
  let descriptor: number | undefined;
  let oversized = false;
  let bodyReads = 0;
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
    const fd = originalOpen(file, ...args);
    if (String(file) === anchor) descriptor = fd;
    return fd;
  });
  vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, options: any) => {
    const stat = originalStat(fd, options);
    if (fd !== descriptor) return stat;
    oversized = true;
    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
      size: BigInt(48 * 1024 + 1),
      isFile: () => true,
    });
  }) as typeof fs.fstatSync);
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    if (args[0] === descriptor) bodyReads++;
    return Reflect.apply(originalRead, fs, args);
  }) as typeof fs.readSync);
  syncBuiltinESMExports();
  assert.deepEqual(drainRelationships(fx.receipts.relationship(fx.launch.launchId, fx.catalog), 64 * 1024), []);
  assert.equal(oversized, true);
  assert.equal(bodyReads, 0);
});

test.each(['directory', 'receipt'] as const)(
  'cancellation during %s opening closes the returned resource',
  (resource) => {
    const fx = relationshipFixture();
    const controller = new AbortController();
    const originalDirectory = fs.opendirSync;
    const originalOpen = fs.openSync;
    const originalClose = fs.closeSync;
    let directoryClosed = false;
    let receiptClosed = false;
    let target: number | undefined;
    vi.spyOn(fs, 'opendirSync').mockImplementation((...args) => {
      const directory = Reflect.apply(originalDirectory, fs, args);
      const close = directory.closeSync.bind(directory);
      vi.spyOn(directory, 'closeSync').mockImplementation(() => {
        directoryClosed = true;
        close();
      });
      if (resource === 'directory') controller.abort();
      return directory;
    });
    vi.spyOn(fs, 'openSync').mockImplementation((...args) => {
      const fd = Reflect.apply(originalOpen, fs, args);
      if (resource === 'receipt') {
        target = fd;
        controller.abort();
      }
      return fd;
    });
    vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      if (fd === target) receiptClosed = true;
      originalClose(fd);
    });
    syncBuiltinESMExports();
    const scan = fx.receipts.relationships(fx.catalog, controller.signal);
    const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
    for (let step = 0; step < 10_000 && !controller.signal.aborted; step++) {
      const next = scan.next({ entries: 1, bytes: 11, checks: 1 });
      if (!next.done && next.value.refusal) refusals.push(next.value.refusal);
    }
    assert.deepEqual(refusals, []);
    const closedWhenCanceled = resource === 'directory' ? directoryClosed : receiptClosed;
    scan.return();
    assert.equal(controller.signal.aborted, true);
    assert.equal(closedWhenCanceled, true);
  },
);

test('an already canceled scan performs no bounded filesystem step', () => {
  const fx = relationshipFixture();
  const controller = new AbortController();
  const stat = vi.spyOn(fs, 'lstatSync');
  syncBuiltinESMExports();
  const scan = fx.receipts.relationships(fx.catalog, controller.signal);
  controller.abort();
  const refusals: NonNullable<DispatchRelationshipStep['refusal']>[] = [];
  assert.deepEqual(drainRelationships(scan, 11, refusals), []);
  assert.deepEqual(refusals, []);
  assert.equal(stat.mock.calls.length, 0);
});

test('cancellation at the final catalog lookup suppresses publication', () => {
  const fx = relationshipFixture();
  const controller = new AbortController();
  let lookups = 0;
  const catalog = () => {
    if (++lookups === 2) controller.abort();
    return fx.catalog;
  };
  assert.deepEqual(drainRelationships(fx.receipts.relationships(catalog, controller.signal), 11), []);
  assert.equal(lookups, 2);
});

test.each([false, true])('cancellation closes partial descriptors for native source=%s', (source) => {
  const fx = relationshipFixture();
  const controller = new AbortController();
  const originalOpen = fs.openSync;
  const opened = new Set<number>();
  const closed = new Set<number>();
  let target: number | undefined;
  let partial = false;
  let reads = 0;
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
    const fd = Reflect.apply(originalOpen, fs, [file, ...args]);
    opened.add(fd);
    closed.delete(fd);
    if ((String(file) === fx.file) === source) target = fd;
    return fd;
  });
  const originalClose = fs.closeSync;
  const originalRead = fs.readSync;
  vi.spyOn(fs, 'readSync').mockImplementation(((
    ...args: [number, NodeJS.ArrayBufferView, number, number, number | null]
  ) => {
    reads++;
    const count = Reflect.apply(originalRead, fs, args) as number;
    if (args[0] === target && count > 0) partial = true;
    return count;
  }) as typeof fs.readSync);
  vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
    closed.add(fd);
    originalClose(fd);
  });
  syncBuiltinESMExports();
  const scan = fx.receipts.relationships(fx.catalog, controller.signal);
  for (let steps = 0; steps < 100_000; steps++) {
    scan.next({ bytes: 11, checks: 1, entries: 1 });
    if (partial) break;
  }
  assert.notEqual(target, undefined);
  assert.equal(partial, true);
  const beforeAbort = reads;
  controller.abort();
  const closedAtAbort = closed.has(target!);
  const remaining = drainRelationships(scan, 11);
  const readsAfterAbort = reads;
  scan.return();
  assert.ok(closedAtAbort);
  assert.deepEqual(remaining, []);
  assert.equal(readsAfterAbort, beforeAbort);
  assert.ok([...opened].every((fd) => closed.has(fd)));
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

test.each(['live', 'uncertain', 'dead', 'legacy', 'malformed'] as const)(
  'native release retains exclusive pending witness ownership: %s',
  (mode) => {
    const { receipts, standalone } = standaloneFixture();
    const id = standalone.launchId;
    const file = path.join(receipts.root, id, 'monitor.json');
    const owner = receipts.monitor(id);
    owner.releaseNative();
    const pending = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(pending, { pid: process.pid, token: owner.token, released: true, phase: 'witness-pending' });
    const output = receipts.monitor(id, 'output-monitor');
    assert.throws(() => output.releaseNative(), /no pending session source/);
    assert.throws(() => receipts.monitor(id, 'output-monitor'), /Another process/);
    output.release();
    if (mode === 'legacy') {
      const { phase: _phase, ...legacy } = pending;
      fs.writeFileSync(file, JSON.stringify(legacy));
    }
    if (mode === 'malformed') {
      pending.phase = 'unknown';
      fs.writeFileSync(file, JSON.stringify(pending));
    }
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (mode === 'uncertain') throw Object.assign(new Error('Unavailable.'), { code: 'EPERM' });
      if (mode === 'dead') throw Object.assign(new Error('Gone.'), { code: 'ESRCH' });
      return true;
    });
    if (mode === 'dead' || mode === 'legacy') {
      const next = receipts.monitor(id);
      assert.notEqual(next.token, owner.token);
      assert.throws(() => owner.release(), /owner changed/);
      assert.throws(() => owner.releaseNative(), /owner changed/);
      next.release();
    } else {
      assert.throws(() => receipts.monitor(id), mode === 'malformed' ? /identity is unavailable/ : /Another process/);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), pending);
      if (mode === 'malformed') assert.equal(kill.mock.calls.length, 0);
      owner.release();
      const next = receipts.monitor(id);
      next.release();
    }
  },
);

test('monitor transitions refuse acquisition before and after atomic native and witness release', () => {
  const { receipts, standalone } = standaloneFixture();
  const id = standalone.launchId;
  const file = path.join(receipts.root, id, 'monitor.json');
  const owner = receipts.monitor(id);
  const rename = fs.renameSync;
  let transitions = 0;
  vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
    if (String(destination) !== file) return rename(source, destination);
    assert.throws(() => receipts.monitor(id), /Another process holds this dispatch write/);
    rename(source, destination);
    transitions++;
    assert.throws(() => receipts.monitor(id), /Another process holds this dispatch write/);
  });
  syncBuiltinESMExports();
  owner.releaseNative();
  assert.throws(() => receipts.monitor(id), /Another process is observing/);
  owner.release();
  assert.equal(transitions, 2);
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  const next = receipts.monitor(id);
  const { eventId } = receipts.publish(
    id,
    { outcome: 'succeeded', availability: 'available', nativeEnding: null, askId: null },
    'Report',
  );
  receipts.observation(id, {
    supervisor: { pid: process.pid, token: next.token },
    worker: null,
    sessionId: null,
    exitCode: 0,
    signal: null,
    monitor: 'finished',
  });
  fs.writeFileSync(standalone.standalone!.logAlias!, 'Log');
  next.releaseNative();
  next.close(eventId);
  const closed = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(closed), { token: next.token, released: true, phase: 'closed' });
  next.release();
  assert.throws(() => receipts.monitor(id), DispatchLaunchClosed);
  assert.equal(fs.readFileSync(file, 'utf8'), closed);
});
const nativeBackground: Partial<StandaloneOptions> = { provider: 'claude', args: ['--bg'], background: true };
test.each([false, true])('standalone accepted identity preserves startup requirement %s', (initialStartup) => {
  const { home, receipts, standalone } = standaloneFixture();
  const id = standalone.launchId;
  const file = path.join(home, 'native.jsonl');
  fs.writeFileSync(file, 'x');
  const source = fs.statSync(file, { bigint: true });
  const parent = fs.statSync(home, { bigint: true });
  const evidence = {
    file,
    identity: `${source.dev}:${source.ino}`,
    ancestor: home,
    directory: `${parent.dev}:${parent.ino}`,
    cwd: home,
    bytes: 1,
    sha256: payloadSha256('x'),
  };
  if (initialStartup) receipts.startup(id, evidence);
  assert.equal(receipts.standaloneSession(id, session), session);
  const accepted = path.join(receipts.root, id, 'accepted.json');
  const original = fs.readFileSync(accepted);
  assert.equal(JSON.parse(original.toString('utf8')).startupRequired, initialStartup ? true : undefined);
  if (!initialStartup) receipts.startup(id, evidence);
  assert.doesNotThrow(() => assert.equal(receipts.standaloneSession(id, session), session));
  assert.deepEqual(fs.readFileSync(accepted), original);
  receipts.startupRefused(id, true);
  assert.equal(receipts.standaloneSession(id), session);
  assert.deepEqual(fs.readFileSync(accepted), original);
});
test.each(['sourceBaseline', 'sourceCandidate'] as const)(
  'standalone %s refuses missing or replaced retained evidence',
  (kind) => {
    for (const change of ['missing', 'replaced']) {
      const { home, receipts, standalone } = standaloneFixture();
      const stat = fs.statSync(home, { bigint: true });
      const directory = `${stat.dev}:${stat.ino}`;
      if (kind === 'sourceBaseline')
        receipts.sourceBaseline(standalone.launchId, {
          root: home,
          ancestor: home,
          directory,
          cwd: home,
          state: 'unavailable',
        });
      else
        receipts.sourceCandidate(standalone.launchId, {
          file: path.join(home, 'native.jsonl'),
          identity: directory,
          ancestor: home,
          directory,
          cwd: home,
          bytes: 1,
          sha256: payloadSha256('x'),
        });
      const file = path.join(
        receipts.root,
        standalone.launchId,
        kind === 'sourceBaseline' ? 'source-baseline.json' : 'source-candidate.json',
      );
      const original = fs.readFileSync(file);
      fs.renameSync(file, file + '.original');
      if (change === 'replaced') fs.writeFileSync(file, original);
      assert.throws(() => receipts[kind](standalone.launchId), /unavailable|cannot change|replaced/);
    }
  },
);
const unloggedAgentRun: Partial<StandaloneOptions> = {
  model: 'sol',
  name: '',
  agentRun: true,
  logAlias: null,
  deadlineMs: 1000,
};
const largeObservation = {
  supervisor: { pid: process.pid, token: 'f'.repeat(64) },
  worker: {
    pid: process.pid,
    command: 'c'.repeat(10 * 1024),
    startedAt: 'native-lifetime',
    argsSha256: payloadSha256('args'),
    commandLineSha256: payloadSha256('native\0args\0'),
  },
  sessionId: session,
  exitCode: 0,
  signal: null,
  monitor: 'finished' as const,
};
function drainAlias(capture: ReturnType<DispatchReceipts['capture']>) {
  for (let pass = 0; pass < 8 && capture.flushAlias(); pass++) {
    /* Drain bounded alias writes. */
  }
}
function savedResponse(text: string, extra: Partial<SavedDispatchResponse> = {}): SavedDispatchResponse {
  return { text, prompt: 'review', promptId: turn, responseIds: [], finished: true, failed: false, ...extra };
}
function hosted(
  receipts: DispatchReceipts,
  id: string,
  evidence: () => SavedDispatchResponse | null,
  {
    agent = 'codex',
    exited = false,
    submitted = true,
    prompt = null,
    revision = () => null,
  }: {
    agent?: 'claude' | 'codex';
    exited?: boolean;
    submitted?: boolean;
    prompt?: string | null;
    revision?: ConstructorParameters<typeof HostedDispatch>[2];
  } = {},
) {
  const host = new HostedDispatch(receipts, evidence, revision);
  const child = { key: 'worker', agent, state: () => ({ sessionId: session, exited }) };
  host.register(id, child, prompt);
  if (submitted) host.submitted(id, 1);
  return { host, child };
}
function failWitness(receipts: DispatchReceipts, id: string) {
  const witness = path.join(receipts.root, `${id}.accepted.json`);
  const link = fs.linkSync;
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
    if (String(to) === witness) throw new Error('witness storage unavailable');
    link(from, to);
  });
  syncBuiltinESMExports();
  return witness;
}
function directoryLink(target: string, link: string) {
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}
function sessionSource(
  home: string,
  agent: 'claude' | 'codex',
  text: string | null,
  turnId: string,
  {
    parts = [text ?? ''],
    padding = false,
    prompt = 'review',
    sessionId = session,
    fileName = `${agent}.jsonl`,
    recordedAnswer = false,
  }: {
    parts?: string[];
    padding?: boolean;
    prompt?: string;
    sessionId?: string;
    fileName?: string;
    recordedAnswer?: boolean;
  } = {},
) {
  const at = '2026-01-01T00:00:00Z';
  const filler = padding ? [{ type: 'progress', padding: 'x'.repeat(600 * 1024) }] : [];
  const rows =
    agent === 'claude'
      ? [
          { type: 'user', uuid: 'prompt', timestamp: at, message: { role: 'user', content: prompt } },
          ...filler,
          {
            type: 'assistant',
            timestamp: at,
            message: {
              id: 'response',
              role: 'assistant',
              stop_reason: 'end_turn',
              content: parts.map((part) => ({ type: 'text', text: part })),
              usage: { input_tokens: 1, output_tokens: 2 },
            },
          },
        ]
      : [
          { type: 'session_meta', payload: { id: sessionId, cwd: home, source: 'vscode' } },
          { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id: turnId } },
          { type: 'event_msg', timestamp: at, payload: { type: 'user_message', message: prompt } },
          ...filler,
          ...(text === null
            ? []
            : [
                {
                  type: 'response_item',
                  timestamp: at,
                  payload: {
                    type: 'message',
                    role: 'assistant',
                    ...(recordedAnswer ? { phase: 'final_answer', id: 'response' } : {}),
                    content: [{ type: 'output_text', text }],
                  },
                },
              ]),
          {
            type: 'event_msg',
            timestamp: at,
            payload: { type: 'task_complete', turn_id: turnId, last_agent_message: text ?? undefined },
          },
        ];
  const file = path.join(home, fileName);
  const encoded = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  fs.writeFileSync(file, encoded);
  const source = { file, agent, sessionId, ...revisionOf(fs.statSync(file, { bigint: true })) } as SessionFile;
  return { rows, source, encoded };
}
test('private reports remain independent when output aliases collide', () => {
  const aliasHome = scratch('arc-alias-');
  const alias = path.join(aliasHome, 'report.md');
  const a = fixture('manual', alias);
  const b = fixture('manual', alias);
  const first = report(a.receipts, a.launch.launchId, 'First');
  const second = report(b.receipts, b.launch.launchId, 'Second');
  assert.notEqual(first.report!.path, second.report!.path);
  assert.equal((a.receipts.result(a.launch.launchId, first.eventId) as { text: string }).text, 'First');
  assert.equal(fs.readFileSync(alias, 'utf8'), 'Second');
  assert.equal(a.receipts.refresh(a.launch.launchId), null);
  assert.equal(a.receipts.status(a.launch.launchId).events.length, 1);
});
function sourceSlice(receipts: DispatchReceipts, id: string, name: 'stdout.log' | 'stderr.log', text: string) {
  const file = receipts.artifact(id, name);
  fs.appendFileSync(file, text);
  const stat = fs.statSync(file, { bigint: true });
  return { bytes: Buffer.from(text), cursor: { offset: Number(stat.size), identity: `${stat.dev}:${stat.ino}` } };
}

test('source file capture keeps stdout and stderr without a duplicate worker log', () => {
  const { receipts, standalone } = standaloneFixture();
  const id = standalone.launchId;
  const capture = receipts.capture(id, 3, true);
  const stale = receipts.capture(id, 3, true);
  const alias = standalone.standalone!.logAlias!;
  try {
    const first = sourceSlice(receipts, id, 'stdout.log', 'abc');
    capture.write(first.bytes, 'stdout.log', first.cursor);
    stale.write(first.bytes, 'stdout.log', { ...first.cursor });
    const error = sourceSlice(receipts, id, 'stderr.log', 'ERR');
    stale.write(error.bytes, 'stderr.log', error.cursor);
    const tail = sourceSlice(receipts, id, 'stdout.log', 'def');
    capture.write(tail.bytes, 'stdout.log', tail.cursor);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'abcERRdef');
    assert.equal(fs.readFileSync(receipts.artifact(id, 'stdout.log'), 'utf8'), 'abcdef');
    assert.equal(fs.readFileSync(receipts.artifact(id, 'stderr.log'), 'utf8'), 'ERR');
    assert.equal(fs.statSync(receipts.artifact(id, 'worker.log')).size, 0);
    assert.equal(capture.delivered(), 9);
    const history = fs.readdirSync(path.dirname(receipts.artifact(id, 'capture.json')));
    for (let pass = 0; pass < 3; pass++) assert.equal(capture.flushAlias(), false);
    assert.deepEqual(fs.readdirSync(path.dirname(receipts.artifact(id, 'capture.json'))), history);
  } finally {
    capture.close();
    stale.close();
  }
});

test('source file capture selects the checkpoint accepted after concurrent initialization', () => {
  const { receipts, standalone, home } = standaloneFixture();
  const id = standalone.launchId;
  const first = receipts.capture(id, 3, true);
  const checkpoint = receipts.artifact(id, 'capture.json');
  const exists = fs.existsSync;
  let staleSnapshot = true;
  const checking = vi.spyOn(fs, 'existsSync').mockImplementation((file) => {
    // The first reader sees the marker before the initializing writer publishes its checkpoint.
    if (String(file) === checkpoint && staleSnapshot) {
      staleSnapshot = false;
      return false;
    }
    return exists(file);
  });
  syncBuiltinESMExports();
  let second: ReturnType<DispatchReceipts['capture']> | undefined;
  try {
    second = new DispatchReceipts(home).capture(id, 3, true);
    assert.equal(staleSnapshot, false);
    const opening = sourceSlice(receipts, id, 'stdout.log', 'abc');
    second.write(opening.bytes, 'stdout.log', opening.cursor);
    assert.equal(fs.statSync(receipts.artifact(id, 'worker.log')).size, 0);
    const tail = sourceSlice(receipts, id, 'stderr.log', 'ERR');
    first.write(tail.bytes, 'stderr.log', tail.cursor);
    assert.equal(second.cursor('stderr.log').offset, 3);
    assert.equal(fs.readFileSync(standalone.standalone!.logAlias!, 'utf8'), 'abcERR');
  } finally {
    checking.mockRestore();
    syncBuiltinESMExports();
    first.close();
    second?.close();
  }
});

test.each(['alias open', 'checkpoint', 'short write'] as const)(
  'source file capture retries a failed %s within its alias byte allowance',
  (failure) => {
    const { receipts, standalone } = standaloneFixture();
    const id = standalone.launchId;
    const alias = standalone.standalone!.logAlias!;
    const capture = receipts.capture(id, 2, true);
    const slice = sourceSlice(receipts, id, 'stdout.log', 'abcd');
    assert.throws(() => capture.write(slice.bytes, 'stdout.log', slice.cursor), /byte allowance/);
    assert.equal(fs.statSync(alias).size, 0);
    const cursor = { ...slice.cursor, offset: 2 };
    const open = fs.openSync;
    const rename = fs.renameSync;
    const write = fs.writeSync;
    let fired = false;
    let checkpointWrites = 0;
    const opening = vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
      if (failure === 'alias open' && String(file) === alias) {
        fired = true;
        throw Object.assign(new Error('alias busy'), { code: 'EPERM' });
      }
      return (open as any)(file, ...args);
    });
    const renaming = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (failure === 'checkpoint' && String(to) === receipts.artifact(id, 'capture.json')) {
        if (++checkpointWrites === 2) {
          fired = true;
          throw new Error('checkpoint unavailable');
        }
      }
      return rename(from, to);
    });
    const writing = vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, buffer: any, ...args: any[]) => {
      if (failure === 'short write' && Buffer.isBuffer(buffer) && buffer.equals(Buffer.from('ab'))) {
        fired = true;
        return (write as any)(fd, buffer, args[0], 1, args[2]);
      }
      return (write as any)(fd, buffer, ...args);
    }) as typeof fs.writeSync);
    syncBuiltinESMExports();
    try {
      if (failure === 'short write') capture.write(slice.bytes.subarray(0, 2), 'stdout.log', cursor);
      else assert.throws(() => capture.write(slice.bytes.subarray(0, 2), 'stdout.log', cursor), /unavailable/);
      assert.equal(fired, true);
      if (failure === 'checkpoint') {
        assert.equal(fs.readFileSync(alias, 'utf8'), 'ab');
        const saved = JSON.parse(fs.readFileSync(receipts.artifact(id, 'capture.json'), 'utf8'));
        assert.equal(saved.bytes, 0);
        assert.equal(saved.aliasBytes ?? 0, 0);
        assert.equal(saved.sources['stdout.log'], undefined);
        assert.deepEqual(
          saved.pending.map((slice: { offset: number }) => slice.offset),
          [2],
        );
      }
    } finally {
      opening.mockRestore();
      renaming.mockRestore();
      writing.mockRestore();
      syncBuiltinESMExports();
      capture.close();
    }
    const resumed = receipts.capture(id, 2, true);
    try {
      if (failure !== 'checkpoint') resumed.flushAlias();
      resumed.write(slice.bytes.subarray(0, 2), 'stdout.log', cursor);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'ab');
      resumed.write(slice.bytes.subarray(2), 'stdout.log', slice.cursor);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'abcd');
      assert.equal(resumed.cursor('stdout.log').offset, 4);
      assert.equal(fs.statSync(receipts.artifact(id, 'worker.log')).size, 0);
    } finally {
      resumed.close();
    }
  },
);

test('source file capture keeps its alias through an unrelated error that carries the redirect message', () => {
  const { receipts, standalone } = standaloneFixture();
  const id = standalone.launchId;
  const alias = standalone.standalone!.logAlias!;
  const capture = receipts.capture(id, 3, true);
  const slice = sourceSlice(receipts, id, 'stdout.log', 'abc');
  const realpath = fs.realpathSync.native;
  const failure = vi.spyOn(fs.realpathSync, 'native').mockImplementation(((file: fs.PathLike, ...args: any[]) => {
    if (String(file) === path.dirname(alias)) throw new Error('The dispatch path is redirected.');
    return (realpath as any)(file, ...args);
  }) as typeof fs.realpathSync.native);
  try {
    assert.throws(() => capture.write(slice.bytes, 'stdout.log', slice.cursor), /temporarily unavailable/);
    failure.mockRestore();
    capture.write(slice.bytes, 'stdout.log', slice.cursor);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'abc');
    assert.equal(capture.delivered(), 3);
  } finally {
    failure.mockRestore();
    capture.close();
  }
});

test('source capture advances through a mapped uncommitted alias tail and retries trimming', () => {
  const { receipts, standalone } = standaloneFixture();
  const id = standalone.launchId;
  const alias = standalone.standalone!.logAlias!;
  const capture = receipts.capture(id, 6, true);
  const slice = sourceSlice(receipts, id, 'stdout.log', 'abcdef');
  const rename = fs.renameSync;
  let checkpoints = 0;
  const failure = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to) === receipts.artifact(id, 'capture.json') && ++checkpoints === 2)
      throw new Error('checkpoint unavailable');
    return rename(from, to);
  });
  syncBuiltinESMExports();
  assert.throws(() => capture.write(slice.bytes, 'stdout.log', slice.cursor), /checkpoint unavailable/);
  failure.mockRestore();
  const truncate = vi.spyOn(fs, 'ftruncateSync').mockImplementation(() => {
    throw Object.assign(new Error('mapped view'), { code: 'UNKNOWN', errno: -4094 });
  });
  syncBuiltinESMExports();
  try {
    capture.write(slice.bytes.subarray(0, 3), 'stdout.log', { ...slice.cursor, offset: 3 });
    assert.equal(capture.cursor('stdout.log').offset, 3);
    assert.equal(capture.delivered(), 3);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'abcdef');
    assert.equal(capture.flushAlias(), true);
    assert.equal(truncate.mock.calls.length, 1);
    truncate.mockRestore();
    syncBuiltinESMExports();
    assert.equal(capture.flushAlias(), false);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'abc');
    capture.write(slice.bytes.subarray(3), 'stdout.log', slice.cursor);
    assert.equal(capture.flushAlias(), false);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'abcdef');
    assert.equal(capture.cursor('stdout.log').offset, 6);
  } finally {
    capture.close();
  }
});

test.each(['replaced', 'missing', 'reused', 'no witness'] as const)(
  'source file capture keeps private output away from a %s alias',
  (change) => {
    const { receipts, standalone } = standaloneFixture();
    const id = standalone.launchId;
    const alias = standalone.standalone!.logAlias!;
    const capture = receipts.capture(id, 3, true);
    const first = sourceSlice(receipts, id, 'stdout.log', 'abc');
    capture.write(first.bytes, 'stdout.log', first.cursor);
    if (change === 'reused') {
      const second = receipts.reserve({ ...standalone, origin: 'b'.repeat(24) });
      receipts.capture(second.launchId, 3, true).close();
    } else if (change === 'no witness') {
      const file = receipts.artifact(id, 'capture.json');
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...state, alias: null }));
    } else {
      fs.renameSync(alias, alias + '.old');
      if (change === 'replaced') fs.writeFileSync(alias, 'other');
    }
    const before = fs.existsSync(alias) ? fs.readFileSync(alias) : null;
    const tail = sourceSlice(receipts, id, 'stdout.log', 'def');
    try {
      capture.write(tail.bytes, 'stdout.log', tail.cursor);
      capture.flushAlias();
      assert.deepEqual(fs.existsSync(alias) ? fs.readFileSync(alias) : null, before);
      if (change === 'replaced' || change === 'missing') assert.equal(fs.readFileSync(alias + '.old', 'utf8'), 'abc');
      assert.equal(fs.readFileSync(receipts.artifact(id, 'stdout.log'), 'utf8'), 'abcdef');
      assert.equal(capture.cursor('stdout.log').offset, 6);
    } finally {
      capture.close();
    }
  },
);

test.each(['source replaced', 'source truncated', 'marker replaced', 'folder replaced'] as const)(
  'source file capture refuses output after %s',
  (change) => {
    const { receipts, standalone } = standaloneFixture();
    const id = standalone.launchId;
    const capture = receipts.capture(id, 3, true);
    const first = sourceSlice(receipts, id, 'stdout.log', 'abc');
    capture.write(first.bytes, 'stdout.log', first.cursor);
    const source = receipts.artifact(id, 'stdout.log');
    const alias = standalone.standalone!.logAlias!;
    if (change === 'source replaced') {
      fs.renameSync(source, source + '.old');
      fs.writeFileSync(source, 'other');
    } else if (change === 'source truncated') fs.truncateSync(source, 1);
    else if (change === 'marker replaced') {
      const marker = receipts.artifact(id, 'worker.log');
      fs.renameSync(marker, marker + '.old');
      fs.writeFileSync(marker, '');
    } else {
      const folder = path.dirname(source);
      fs.renameSync(folder, folder + '.old');
      fs.mkdirSync(folder);
      for (const name of fs.readdirSync(folder + '.old'))
        fs.copyFileSync(path.join(folder + '.old', name), path.join(folder, name));
    }
    try {
      assert.throws(() => capture.cursor('stdout.log'), /replaced|truncated/);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'abc');
    } finally {
      capture.close();
    }
  },
);

test.each(['alias', 'checkpoint'] as const)(
  'source capture retains its witness after failed initial %s publication',
  (failure) => {
    const { receipts, standalone } = standaloneFixture();
    const id = standalone.launchId;
    const alias = standalone.standalone!.logAlias!;
    const checkpoint = receipts.artifact(id, 'capture.json');
    const rename = fs.renameSync;
    const renaming = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === (failure === 'alias' ? alias : checkpoint)) throw new Error('publication unavailable');
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      assert.throws(() => receipts.capture(id, 3, true), /requested log is unavailable/);
    } finally {
      renaming.mockRestore();
      syncBuiltinESMExports();
    }
    assert.equal(fs.statSync(receipts.artifact(id, 'worker.log')).size, 0);
    assert.equal(fs.existsSync(checkpoint), false);
    fs.writeFileSync(alias, 'other');
    const resumed = receipts.capture(id, 3, true);
    try {
      const slice = sourceSlice(receipts, id, 'stdout.log', 'abc');
      resumed.write(slice.bytes, 'stdout.log', slice.cursor);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'other');
      assert.equal(JSON.parse(fs.readFileSync(checkpoint, 'utf8')).alias, null);
    } finally {
      resumed.close();
    }
  },
);

test('source capture without its checkpoint never reclaims an alias', () => {
  const { receipts, standalone } = standaloneFixture();
  const id = standalone.launchId;
  const alias = standalone.standalone!.logAlias!;
  const capture = receipts.capture(id, 3, true);
  const first = sourceSlice(receipts, id, 'stdout.log', 'abc');
  capture.write(first.bytes, 'stdout.log', first.cursor);
  capture.close();
  fs.unlinkSync(receipts.artifact(id, 'capture.json'));
  fs.renameSync(alias, alias + '.old');
  fs.writeFileSync(alias, 'other');
  const resumed = receipts.capture(id, 3, true);
  try {
    resumed.write(first.bytes, 'stdout.log', first.cursor);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'other');
    assert.equal(fs.readFileSync(alias + '.old', 'utf8'), 'abc');
    assert.equal(JSON.parse(fs.readFileSync(receipts.artifact(id, 'capture.json'), 'utf8')).alias, null);
  } finally {
    resumed.close();
  }
});

test('source file capture selection preserves legacy checkpoints and native background capture', () => {
  for (const background of [false, true]) {
    const { receipts, standalone } = standaloneFixture(background ? nativeBackground : {});
    const id = standalone.launchId;
    const original = receipts.capture(id);
    original.write(Buffer.from('diagnostic'));
    original.close();
    const resumed = receipts.capture(id, 3, true);
    try {
      if (background) {
        resumed.native(Buffer.from('native'));
        drainAlias(resumed);
      } else resumed.write(Buffer.from(' tail'));
      assert.equal(fs.readFileSync(standalone.standalone!.logAlias!, 'utf8'), background ? 'native' : 'diagnostic ta');
      assert.equal(
        fs.readFileSync(receipts.artifact(id, 'worker.log'), 'utf8'),
        background ? 'diagnostic' : 'diagnostic tail',
      );
    } finally {
      resumed.close();
    }
  }
});

test('concurrent channel captures retain each source byte once across stale cursors', () => {
  const { receipts, standalone } = standaloneFixture();
  const a = receipts.capture(standalone.launchId);
  const b = receipts.capture(standalone.launchId);
  try {
    const first = { offset: 3, identity: 'source' };
    a.write(Buffer.from('abc'), 'stdout.log', first);
    b.write(Buffer.from('abcde'), 'stdout.log', { offset: 5, identity: 'source' });
    a.write(Buffer.from('abc'), 'stdout.log', first);
    assert.deepEqual(first, { offset: 5, identity: 'source' });
    const c = receipts.capture(standalone.launchId);
    c.close();
    a.write(Buffer.from('fg'), 'stdout.log', { offset: 7, identity: 'source' });
    b.write(Buffer.from('ERR'), 'stderr.log', { offset: 3, identity: 'stderr' });
    assert.deepEqual(a.cursor('stdout.log'), { offset: 7, identity: 'source' });
    assert.equal(fs.readFileSync(receipts.artifact(standalone.launchId, 'worker.log'), 'utf8'), 'abcdefgERR');
    assert.equal(fs.readFileSync(standalone.standalone!.logAlias!, 'utf8'), 'abcdefgERR');
  } finally {
    a.close();
    b.close();
  }
});

test('native capture reconciles overlapping snapshots and preserves a reused alias', () => {
  const { receipts, standalone } = standaloneFixture(nativeBackground);
  const a = receipts.capture(standalone.launchId);
  const b = receipts.capture(standalone.launchId);
  try {
    a.native(Buffer.from('abc'), { offset: 3, identity: 'native' });
    b.native(Buffer.from('abcde'), { offset: 5, identity: 'native' });
    const stale = { offset: 3, identity: 'native' };
    a.native(Buffer.from('abc'), stale);
    assert.deepEqual(stale, { offset: 5, identity: 'native' });
    a.native(Buffer.from('old snapshot'));
    assert.equal(fs.readFileSync(standalone.standalone!.logAlias!, 'utf8'), 'abcde');
    const second = receipts.reserve({ ...standalone, origin: 'b'.repeat(24) });
    const replacement = receipts.capture(second.launchId);
    try {
      replacement.native(Buffer.from('Second launch'));
      const resumed = receipts.capture(standalone.launchId);
      try {
        assert.deepEqual(resumed.cursor('native-source.log'), { offset: 5, identity: 'native' });
        resumed.native(Buffer.from('fg'), { offset: 7, identity: 'native' });
      } finally {
        resumed.close();
      }
      assert.equal(fs.readFileSync(receipts.artifact(standalone.launchId, 'native.log'), 'utf8'), 'abcdefg');
      assert.equal(fs.readFileSync(standalone.standalone!.logAlias!, 'utf8'), 'Second launch');
      assert.throws(() => b.native(Buffer.from('x'), { offset: 8, identity: 'replacement' }), /position changed/);
    } finally {
      replacement.close();
    }
  } finally {
    a.close();
    b.close();
  }
});

test.each(
  (['print', 'native'] as const).flatMap((kind) =>
    (['continue', 'resume', 'legacy resume', 'bounded replay', 'replaced', 'reused'] as const).map((recovery) => ({
      kind,
      recovery,
    })),
  ),
)('failed log alias writes recover complete $kind bytes on $recovery', ({ kind, recovery }) => {
  const native = kind === 'native';
  const { receipts, standalone } = standaloneFixture(native ? nativeBackground : {});
  const alias = standalone.standalone!.logAlias!;
  const aliasByteBudget = recovery === 'bounded replay' ? 17 : undefined;
  let capture = receipts.capture(standalone.launchId, aliasByteBudget);
  const name = native ? 'native-source.log' : 'stdout.log';
  let offset = 0;
  const append = (bytes: Buffer) => {
    offset += bytes.length;
    const cursor = { offset, identity: 'source' };
    if (native) capture.native(bytes, cursor);
    else capture.write(bytes, name, cursor);
  };
  const prefix = Buffer.from('prefix\n');
  const missing = Buffer.alloc(recovery === 'bounded replay' ? 39 : 2 * 64 * 1024 + 17, 255);
  const tail = Buffer.from('tail\n');
  const privateFile = receipts.artifact(standalone.launchId, native ? 'native.log' : 'worker.log');
  try {
    append(prefix);
    const open = fs.openSync;
    let failed = false;
    const failure = vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
      if (String(file) === alias && !failed) {
        failed = true;
        throw Object.assign(new Error('alias temporarily unavailable'), { code: 'EPERM' });
      }
      return (open as any)(file, ...args);
    });
    syncBuiltinESMExports();
    assert.doesNotThrow(() => append(missing));
    failure.mockRestore();
    syncBuiltinESMExports();
    assert.equal(failed, true);
    assert.equal(fs.readFileSync(alias).equals(prefix), true);
    const captured = Buffer.concat([prefix, missing]);
    assert.equal(fs.readFileSync(privateFile).equals(captured), true);
    assert.deepEqual(capture.cursor(name), { offset: captured.length, identity: 'source' });
    const event = report(receipts, standalone.launchId);
    assert.equal((receipts.result(standalone.launchId, event.eventId) as { text: string }).text, 'Report');

    let replacement: Buffer | undefined;
    if (recovery === 'replaced') {
      fs.renameSync(alias, alias + '.old');
      replacement = Buffer.from('Replacement');
      fs.writeFileSync(alias, replacement);
    } else if (recovery === 'reused') {
      const second = receipts.reserve({ ...standalone, origin: 'b'.repeat(24) });
      const other = receipts.capture(second.launchId);
      replacement = Buffer.from('Second launch');
      try {
        if (native) other.native(replacement);
        else other.write(replacement);
      } finally {
        other.close();
      }
    } else if (recovery === 'legacy resume') {
      const checkpoint = receipts.artifact(standalone.launchId, 'capture.json');
      const state = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
      delete state.aliasBytes;
      fs.writeFileSync(checkpoint, JSON.stringify(state));
    }

    if (recovery !== 'continue') {
      capture.close();
      capture = new DispatchReceipts(path.dirname(receipts.root)).capture(standalone.launchId, aliasByteBudget);
      if (recovery === 'bounded replay') {
        const delivered = prefix.length + aliasByteBudget!;
        assert.deepEqual(fs.readFileSync(alias), captured.subarray(0, delivered));
        const checkpoint = JSON.parse(fs.readFileSync(receipts.artifact(standalone.launchId, 'capture.json'), 'utf8'));
        assert.equal(checkpoint.aliasBytes, delivered);
        assert.ok(delivered < captured.length);
      }
      drainAlias(capture);
      assert.ok(
        fs.readFileSync(alias).equals(replacement ?? captured),
        'resumed alias must contain every captured byte',
      );
    }
    append(tail);
    drainAlias(capture);
    const complete = Buffer.concat([captured, tail]);
    assert.equal(fs.readFileSync(privateFile).equals(complete), true);
    assert.ok(
      fs.readFileSync(alias).equals(replacement ?? complete),
      'alias must contain every captured byte exactly once',
    );
  } finally {
    capture.close();
  }
});

test.each(
  ['capture.json', 'capture-write.lock'].flatMap((name) =>
    ['open', 'read'].flatMap((phase) =>
      (name === 'capture.json' ? [false, true] : [false]).map((construction) => ({ name, phase, construction })),
    ),
  ),
)(
  'concurrent capture replacement remains retryable at $name during $phase with construction=$construction',
  ({ name, phase, construction }) => {
    const { receipts, home, standalone } = standaloneFixture();
    const alias = standalone.standalone!.logAlias!;
    const id = standalone.launchId;
    const a = receipts.capture(id, 2);
    const b = new DispatchReceipts(home).capture(id, 2);
    const source = receipts.artifact(id, 'stdout.log');
    fs.writeFileSync(source, 'abcdefghij');
    const stat = fs.statSync(source, { bigint: true });
    const cursor = { offset: 10, identity: `${stat.dev}:${stat.ino}` };
    const target = path.join(path.dirname(source), name);
    const open = fs.openSync;
    const read = fs.readSync;
    const lstat = fs.lstatSync;
    let descriptor: number | undefined;
    let readStarted = false;
    let fired = false;
    const replace = () => {
      fired = true;
      b.write(Buffer.from('abcdefghij'), 'stdout.log', cursor);
    };
    const opening = vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
      if (!fired && String(file) === target && phase === 'open') replace();
      const fd = (open as any)(file, ...args);
      if (!fired && String(file) === target) descriptor = fd;
      return fd;
    });
    const reading = vi.spyOn(fs, 'readSync').mockImplementation(((fd: number, ...args: any[]) => {
      const count = (read as any)(fd, ...args);
      if (fd === descriptor) readStarted = true;
      return count;
    }) as typeof fs.readSync);
    const stating = vi.spyOn(fs, 'lstatSync').mockImplementation(((file: any, ...args: any[]) => {
      const stat = (lstat as any)(file, ...args);
      if (readStarted && String(file) === target && phase === 'read') {
        fired = true;
        return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          ino: typeof stat.ino === 'bigint' ? stat.ino + 1n : stat.ino + 1,
        });
      }
      return stat;
    }) as typeof fs.lstatSync);
    syncBuiltinESMExports();
    try {
      assert.throws(
        () =>
          construction
            ? receipts.capture(id, 2).cursor('stdout.log')
            : name === 'capture.json'
              ? a.cursor('stdout.log')
              : a.write(Buffer.from('abcdefghij'), 'stdout.log', cursor),
        /dispatch write changed during recovery/,
      );
      assert.equal(fired, true);
      opening.mockRestore();
      reading.mockRestore();
      stating.mockRestore();
      syncBuiltinESMExports();
      if (phase === 'read') b.write(Buffer.from('abcdefghij'), 'stdout.log', cursor);
      assert.equal(a.cursor('stdout.log').offset, 10);
      drainAlias(a);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'abcdefghij');
      assert.equal(fs.readFileSync(receipts.artifact(id, 'worker.log'), 'utf8'), 'abcdefghij');
    } finally {
      opening.mockRestore();
      reading.mockRestore();
      stating.mockRestore();
      syncBuiltinESMExports();
      a.close();
      b.close();
    }
  },
);

test.each([false, true])(
  'idle alias flushes preserve lock history and repair changed files, background %s',
  (background) => {
    const { receipts, standalone } = standaloneFixture({ provider: background ? 'claude' : 'codex', background });
    const alias = standalone.standalone!.logAlias!;
    const raw = receipts.artifact(standalone.launchId, 'worker.log');
    const directory = path.dirname(raw);
    const history = () =>
      fs
        .readdirSync(directory)
        .filter((name) => name.startsWith('capture-write'))
        .sort();
    const source = receipts.artifact(standalone.launchId, background ? 'native-source.log' : 'stdout.log');
    const a = receipts.capture(standalone.launchId, 2);
    const b = receipts.capture(standalone.launchId, 2);
    const append = (text: string) => {
      fs.appendFileSync(source, text);
      const stat = fs.statSync(source, { bigint: true });
      const cursor = { offset: Number(stat.size), identity: `${stat.dev}:${stat.ino}` };
      if (background) b.native(Buffer.from(text), cursor);
      else b.write(Buffer.from(text), 'stdout.log', cursor);
    };
    const drain = () => drainAlias(a);
    try {
      append('abcdef');
      drain();
      assert.equal(fs.readFileSync(alias, 'utf8'), 'abcdef');
      const idle = history();
      for (let pass = 0; pass < 12; pass++) assert.equal(a.flushAlias(), false);
      assert.deepEqual(history(), idle);

      fs.appendFileSync(raw, 'uncommitted');
      fs.appendFileSync(alias, 'uncommitted');
      a.flushAlias();
      assert.equal(fs.statSync(raw).size, background ? 0 : 6);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'abcdef');

      append('ghij');
      drain();
      assert.equal(fs.readFileSync(alias, 'utf8'), 'abcdefghij');
      const settled = history();
      for (let pass = 0; pass < 12; pass++) assert.equal(a.flushAlias(), false);
      assert.deepEqual(history(), settled);

      fs.renameSync(alias, alias + '.old');
      fs.writeFileSync(alias, 'Replacement');
      const replaced = history();
      for (let pass = 0; pass < 12; pass++) assert.equal(a.flushAlias(), false);
      assert.deepEqual(history(), replaced);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'Replacement');
      fs.unlinkSync(alias);
      for (let pass = 0; pass < 12; pass++) assert.equal(a.flushAlias(), false);
      assert.deepEqual(history(), replaced);
      assert.equal(fs.existsSync(alias), false);
      fs.writeFileSync(alias, 'Replacement');
      const checkpoint = path.join(directory, 'capture.json');
      const state = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
      fs.writeFileSync(checkpoint, JSON.stringify({ ...state, alias: null }));
      for (let pass = 0; pass < 12; pass++) assert.equal(a.flushAlias(), false);
      assert.deepEqual(history(), replaced);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'Replacement');
      assert.equal(
        fs.readFileSync(background ? receipts.artifact(standalone.launchId, 'native.log') : raw, 'utf8'),
        'abcdefghij',
      );
    } finally {
      a.close();
      b.close();
    }
  },
);

test('held reader retries one publication and refuses unrelated rename failures without a pause', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY', 'ENOENT']) {
    const home = scratch('arc-held-reader-');
    let now = 0;
    let held = true;
    const pauses: number[] = [];
    const receipts = new DispatchReceipts(home, process.platform, {
      now: () => now,
      pause: (milliseconds: number) => {
        pauses.push(milliseconds);
        now += milliseconds;
        held = false;
      },
    });
    const launch = receipts.reserve({
      origin,
      requester: null,
      policy: null,
      promptSha256: payloadSha256('review'),
      completion: 'wait',
      alias: null,
    });
    const directory = path.join(receipts.root, launch.launchId);
    const target = path.join(directory, 'state.json');
    const rename = fs.renameSync;
    let attempts = 0;
    const replacement = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) !== target || !held) return rename(from, to);
      attempts++;
      if (process.platform === 'win32' && code === 'EPERM') {
        const descriptor = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          rename(from, to);
          assert.fail('The held reader must prevent replacement.');
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, 'EPERM');
          throw error;
        } finally {
          fs.closeSync(descriptor);
        }
      }
      throw Object.assign(new Error(`${code}: operation not permitted, rename '${from}' -> '${to}'`), { code });
    });
    syncBuiltinESMExports();
    try {
      if (code === 'ENOENT') {
        assert.throws(() => report(receipts, launch.launchId), { code });
        assert.deepEqual(pauses, []);
        assert.equal(attempts, 1);
      } else {
        const event = report(receipts, launch.launchId);
        assert.deepEqual(receipts.latest(launch.launchId), event);
        assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).events.length, 1);
        for (const suffix of ['json', 'md', 'anchor.json']) {
          assert.deepEqual(
            fs
              .readdirSync(directory)
              .filter((name) => new RegExp(`^[a-f0-9-]{36}[.]${suffix.replace('.', '[.]')}$`).test(name)),
            [`${event.eventId}.${suffix}`],
          );
        }
        assert.deepEqual(pauses, [10]);
        assert.equal(attempts, 1);
      }
      assert.equal(
        fs.readdirSync(directory).some((name) => /^state[.]json[.].*[.]tmp$/.test(name)),
        false,
      );
    } finally {
      replacement.mockRestore();
      syncBuiltinESMExports();
    }
  }
});

test('interrupted claims retain their token and acknowledgments retain exactly one disposition', () => {
  const { receipts, launch } = fixture();
  const event = report(receipts, launch.launchId);
  const claim = receipts.claim(launch.launchId, event.eventId, origin, 'owner') as { token: string };
  const reopened = new DispatchReceipts(path.dirname(receipts.root));
  const retry = reopened.claim(launch.launchId, event.eventId, origin, 'owner') as { token: string; status: string };
  assert.equal(retry.status, 'already-claimed');
  assert.equal(retry.token, claim.token);
  assert.throws(() => receipts.claim(launch.launchId, event.eventId, origin, 'foreign'));
  assert.throws(() => receipts.claim(launch.launchId, event.eventId, 'b'.repeat(24), 'owner'));
  const ack = receipts.ack(launch.launchId, event.eventId, origin, 'owner', claim.token, 'Accepted ✓');
  assert.deepEqual(receipts.ack(launch.launchId, event.eventId, origin, 'owner', claim.token, 'Accepted ✓'), ack);
  assert.equal(
    fs.readFileSync(path.join(receipts.root, launch.launchId, `${event.eventId}.disposition.md`), 'utf8'),
    'Accepted ✓',
  );
  assert.throws(() => receipts.ack(launch.launchId, event.eventId, origin, 'owner', claim.token, 'Rejected'));
});
test('changed report observations remain unread after an older event is consumed', () => {
  const aliasHome = scratch('arc-refresh-');
  const alias = path.join(aliasHome, 'report.md');
  const { receipts, launch } = fixture('manual', alias);
  const first = report(receipts, launch.launchId);
  const claim = receipts.claim(launch.launchId, first.eventId, origin, 'owner') as { token: string };
  receipts.ack(launch.launchId, first.eventId, origin, 'owner', claim.token, 'Accepted');
  fs.writeFileSync(receipts.status(launch.launchId).reportSource!, 'Changed');
  const changed = receipts.refresh(launch.launchId)!;
  assert.notEqual(changed.eventId, first.eventId);
  assert.equal(receipts.status(launch.launchId).events.at(-1)!.consumption.dispositionSha256, undefined);
  assert.throws(() => receipts.ack(launch.launchId, changed.eventId, origin, 'owner', claim.token, 'Accepted'));
  assert.equal((receipts.result(launch.launchId, first.eventId) as { text: string }).text, 'Report');
  assert.equal(receipts.refresh(launch.launchId), null);
});
// The largest list of blocked calls that an event can hold.
const fullDenials = () => {
  const char = '漢';
  const list = Array.from({ length: 20 }, (_, index) => ({
    tool_name: char.repeat(100),
    tool_use_id: `call-${index}`,
    tool_input: { command: char.repeat(300) },
  }));
  return claudeDenialFields(
    claudeBlockedCalls(list),
    new Map(list.map((one) => [one.tool_use_id, char.repeat(300)] as const)),
  );
};
const deniedReport = (receipts: DispatchReceipts, id: string, text = 'Report') =>
  receipts.publish(
    id,
    { outcome: 'succeeded', availability: 'available', nativeEnding: ending, askId: null, ...fullDenials() },
    text,
  );

test('a full list of blocked calls stays with its event through refresh, claim, acknowledgment and result', () => {
  const { receipts, launch } = fixture();
  const id = launch.launchId;
  const { denials, moreDenials } = fullDenials();
  assert.equal(moreDenials, 12);
  const first = deniedReport(receipts, id);
  fs.writeFileSync(receipts.status(id).reportSource!, 'Changed');
  const changed = receipts.refresh(id)!;
  const reopened = new DispatchReceipts(path.dirname(receipts.root));
  for (const [event, text] of [
    [first, 'Report'],
    [changed, 'Changed'],
  ] as const) {
    assert.equal(event.outcome, 'succeeded');
    const claim = reopened.claim(id, event.eventId, origin, 'owner') as { token: string };
    assert.doesNotMatch(JSON.stringify(claim), /denials|漢/i);
    const disposition = '"'.repeat(16 * 1024);
    const ack = reopened.ack(id, event.eventId, origin, 'owner', claim.token, disposition);
    assert.doesNotMatch(JSON.stringify(ack), /denials|漢/i);
    const result = reopened.result(id, event.eventId) as DispatchEvent & { text: string };
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 48 * 1024);
    assert.deepEqual([result.denials, result.moreDenials, result.text], [denials, moreDenials, text]);
  }
  assert.deepEqual(
    reopened.status(id).events.map((event) => [event.eventId, event.denials, event.moreDenials]),
    [first, changed].map((event) => [event.eventId, denials, moreDenials]),
  );
});

test('an event without blocked calls lists none, also after a refresh', () => {
  const { receipts, launch } = fixture();
  report(receipts, launch.launchId);
  fs.writeFileSync(receipts.status(launch.launchId).reportSource!, 'Changed');
  const changed = receipts.refresh(launch.launchId)!;
  assert.doesNotMatch(
    JSON.stringify([changed, receipts.status(launch.launchId), receipts.result(launch.launchId, changed.eventId)]),
    /denials/i,
  );
});

test('status pages of events with full lists of blocked calls name each event once', () => {
  const { receipts, launch } = fixture();
  const ids = Array.from({ length: 20 }, (_, index) =>
    index % 5 ? deniedReport(receipts, launch.launchId).eventId : report(receipts, launch.launchId).eventId,
  );
  for (const limit of [1, 7, 128]) {
    const found: string[] = [];
    let pages = 0;
    let cursor: string | undefined;
    do {
      const page = receipts.status(launch.launchId, cursor, limit);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 44 * 1024);
      assert.ok(page.events.length > 0 && page.events.length <= limit);
      found.push(...page.events.map((event) => event.eventId));
      cursor = page.next ?? undefined;
      pages++;
    } while (cursor);
    assert.deepEqual(found, ids);
    assert.ok(pages > 1);
  }
});

test('report text and serialized text both respect reply allowances', () => {
  const { receipts, launch } = fixture();
  for (const text of ['x'.repeat(16_001), '\u0001'.repeat(16_000)]) {
    const event = report(receipts, launch.launchId, text);
    const result = receipts.result(launch.launchId, event.eventId) as { text: string | null };
    assert.equal(result.text, null);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 48 * 1024);
  }
});

test('retained reports reach the event limit without exceeding the internal state read allowance', () => {
  const { receipts, launch } = fixture();
  let last: DispatchEvent | null = null;
  for (let index = 0; index < 256; index++) last = report(receipts, launch.launchId);
  assert.equal(receipts.latest(launch.launchId)!.eventId, last!.eventId);
  assert.equal((receipts.result(launch.launchId, last!.eventId) as { text: string }).text, 'Report');
  fs.copyFileSync(
    path.join(receipts.root, launch.launchId, 'state.json'),
    path.join(receipts.root, launch.launchId, 'state.0.json'),
  );
  const next = report(receipts, launch.launchId, 'Final after capacity');
  assert.equal((receipts.result(launch.launchId, next.eventId) as { text: string }).text, 'Final after capacity');
});
test('authoritative receipt, report and accepted-turn replacements refuse', () => {
  const { receipts, launch } = fixture();
  const event = report(receipts, launch.launchId);
  const file = event.report!.path;
  fs.renameSync(file, `${file}.old`);
  fs.writeFileSync(file, 'Report');
  assert.throws(() => receipts.result(launch.launchId, event.eventId), /replaced/);
  const binding = { provider: 'codex' as const, sessionId: session, submissionId: 1, nativeTurnId: turn };
  receipts.bind(launch.launchId, binding);
  assert.throws(() => receipts.bind(launch.launchId, { ...binding, nativeTurnId: 'changed' }));
  const accepted = path.join(receipts.root, launch.launchId, 'accepted.json');
  fs.renameSync(accepted, `${accepted}.old`);
  fs.writeFileSync(accepted, JSON.stringify({ launchId: launch.launchId, ...binding }));
  assert.throws(() => receipts.bind(launch.launchId, binding));
  const receipt = path.join(receipts.root, launch.launchId, 'receipt.json');
  fs.renameSync(receipt, `${receipt}.old`);
  fs.writeFileSync(receipt, fs.readFileSync(`${receipt}.old`));
  assert.throws(() => receipts.launch(launch.launchId), /replaced/);
  assert.throws(() => receipts.launch('../unsafe'));
});
test('redirected receipt directories and private report aliases refuse', () => {
  const { receipts, launch, home } = fixture();
  const target = scratch('arc-dispatch-target-');
  const aliasDirectory = path.join(home, 'redirected');
  directoryLink(target, aliasDirectory);
  try {
    assert.throws(() => receipts.reserve({ ...launch, alias: path.join(aliasDirectory, 'report.md') }));
  } finally {
    fs.unlinkSync(aliasDirectory);
  }
  assert.throws(() => receipts.reserve({ ...launch, alias: path.join(receipts.root, 'alias.md') }));
  const directory = path.join(receipts.root, launch.launchId);
  fs.renameSync(directory, `${directory}.old`);
  directoryLink(`${directory}.old`, directory);
  try {
    assert.throws(() => receipts.launch(launch.launchId), /redirected|replaced/);
  } finally {
    fs.unlinkSync(directory);
  }
  assert.ok(fs.existsSync(home));
});
test('native successful completion waits for matching saved root evidence', () => {
  const { receipts, launch } = fixture();
  let saved: SavedDispatchResponse | null = null;
  const { host, child } = hosted(receipts, launch.launchId, () => saved);
  host.observe(child, { kind: 'text', text: 'Final', sourceId: 'response', nativeTurnId: turn }, 1);
  host.observe(child, { kind: 'native', event: { ...ending, sessionId: 'cccccccc-1111-2222-3333-444444444444' } }, 1);
  assert.equal(receipts.status(launch.launchId).events.length, 0);
  host.observe(child, { kind: 'native', event: ending }, 2);
  assert.equal(receipts.status(launch.launchId).events.length, 0);
  host.observe(child, { kind: 'native', event: ending }, 1);
  assert.equal(receipts.status(launch.launchId).events.at(-1)!.availability, 'pending');
  saved = savedResponse('Wrong');
  host.reconcileAll();
  assert.equal(receipts.status(launch.launchId).events.length, 1);
  saved.text = 'Final';
  host.reconcileAll();
  assert.equal(receipts.status(launch.launchId).events.at(-1)!.availability, 'available');
  host.observe(child, { kind: 'native', event: { ...ending, success: false } }, 1);
  assert.equal(receipts.status(launch.launchId).events.at(-1)!.outcome, 'succeeded');
});
test('native failure, input requests and unknown process exit remain distinct', () => {
  for (const mode of ['failed', 'needs-input', 'exit']) {
    const { receipts, launch } = fixture();
    const host = new HostedDispatch(
      receipts,
      () => savedResponse('Failure', { finished: false, failed: true }),
      () => null,
    );
    const child = {
      key: mode,
      agent: 'codex',
      dispatchRootActive: () => true,
      state: () => ({ sessionId: session, exited: mode === 'exit' }),
    };
    host.register(launch.launchId, child, null);
    host.submitted(launch.launchId, 1);
    if (mode === 'failed') {
      host.observe(child, { kind: 'text', text: 'Failure', sourceId: 'response' }, 1);
      host.observe(child, { kind: 'native', event: { ...ending, success: false } }, 1);
      host.observe(
        child,
        { kind: 'turnEnd', outcome: { status: 'error', text: '', costUsd: null, turns: null, deniedTools: [] } },
        1,
      );
    } else if (mode === 'exit') host.exited(child);
    else
      host.observe(
        child,
        {
          kind: 'ask',
          ask: {
            kind: 'permission',
            id: 'ask',
            toolName: 'tool',
            displayName: 'Tool',
            description: '',
            toolUseId: '',
            input: {},
          },
        },
        undefined,
      );
    const event = receipts.status(launch.launchId).events.at(-1)!;
    assert.equal(event.outcome, mode === 'exit' ? 'unknown' : mode);
    if (mode !== 'failed') assert.equal(event.report, null);
  }
});
test('a hosted dispatch names the session whose turn it observed', () => {
  const { receipts, launch } = fixture();
  const { host, child } = hosted(receipts, launch.launchId, () => null, { agent: 'claude' });
  assert.equal(host.hasSession(session), false);
  host.observe(
    child,
    { kind: 'turnEnd', outcome: { status: 'error', text: '', costUsd: null, turns: null, deniedTools: [] } },
    1,
  );
  assert.equal(receipts.status(launch.launchId).events.at(-1)!.outcome, 'failed');
  assert.equal(host.hasSession(session), true);
  assert.equal(host.hasSession('bbbbbbbb-1111-2222-3333-444444444444'), false);
});
test('wait deadline and disconnection retain the exact worker and receipt', async () => {
  vi.useFakeTimers();
  const { receipts, launch } = fixture('wait');
  const { host, child } = hosted(receipts, launch.launchId, () => null, { submitted: false });
  const signal = new AbortController();
  const waited = host.wait(launch.launchId, 100, signal.signal);
  signal.abort();
  assert.deepEqual(await waited, {
    launchId: launch.launchId,
    state: 'uncertain',
    reason: 'The wait disconnected. Read dispatch status or recover this receipt.',
  });
  const deadline = host.wait(launch.launchId, 100, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(100);
  assert.equal(((await deadline) as { state: string }).state, 'deadline');
  assert.equal(receipts.launch(launch.launchId).launchId, launch.launchId);
  assert.throws(() => host.register(launch.launchId, child, null));
});
test('retained launches continue admission after 256 unconsumed receipts', () => {
  const { receipts, launch } = fixture();
  for (let index = 0; index < 256; index++) receipts.reserve(launch);
  assert.equal(receipts.launch(launch.launchId).launchId, launch.launchId);
  assert.equal(fs.readdirSync(receipts.root).filter((name) => !name.includes('.')).length, 257);
});

test('large dispositions never hide later event identities in bounded status pages', () => {
  const { receipts, launch } = fixture();
  const ids: string[] = [];
  for (let index = 0; index < 70; index++) {
    const event = report(receipts, launch.launchId, String(index));
    ids.push(event.eventId);
    const claim = receipts.claim(launch.launchId, event.eventId, origin, 'owner') as { token: string };
    receipts.ack(launch.launchId, event.eventId, origin, 'owner', claim.token, '\u0001'.repeat(6000));
  }
  const found: string[] = [];
  let cursor: string | undefined;
  do {
    const page = receipts.status(launch.launchId, cursor);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 48 * 1024);
    found.push(...page.events.map((event) => event.eventId));
    cursor = page.next ?? undefined;
  } while (cursor);
  assert.deepEqual(found, ids);
  assert.equal((receipts.result(launch.launchId, ids[0]) as any).consumption.disposition, '\u0001'.repeat(6000));
});

test.each(['hosted', 'standalone'] as const)(
  'exact-boundary %s launch keeps every status event readable',
  (transport) => {
    const { receipts, launch, home } = fixture();
    const input = {
      ...launch,
      transport,
      policy: { readOnly: true as const, readTools: [''] },
      ...(transport === 'standalone' ? { standalone: settings(home, unloggedAgentRun) } : {}),
    };
    const measured = receipts.reserve(input);
    input.policy.readTools[0] = 'x'.repeat(48 * 1024 - Buffer.byteLength(JSON.stringify(measured)));
    const large = receipts.reserve(input);
    assert.equal(Buffer.byteLength(JSON.stringify(large)), 48 * 1024);
    assert.deepEqual(receipts.launch(large.launchId), large);
    const empty = receipts.status(large.launchId);
    assert.ok(
      Buffer.byteLength(JSON.stringify(empty)) <= 44 * 1024,
      'an admitted launch needs a readable empty status',
    );
    if (transport === 'standalone') receipts.observation(large.launchId, largeObservation);
    const ids: string[] = [];
    for (let index = 0; index < 4; index++) {
      const event = receipts.publish(
        large.launchId,
        {
          outcome: 'needs-input',
          availability: 'available',
          nativeEnding: ending,
          askId: 'a'.repeat(26 * 1024) + index,
        },
        'Original ' + index,
      );
      ids.push(event.eventId);
      const owner = 'o'.repeat(128);
      const claim = receipts.claim(large.launchId, event.eventId, origin, owner) as { token: string };
      receipts.ack(large.launchId, event.eventId, origin, owner, claim.token, 'Disposition ' + index);
    }
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const page = receipts.status(large.launchId, cursor, 128);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 44 * 1024);
      assert.ok(page.events.length > 0, 'the first accepted event must remain discoverable');
      assert.notEqual(page.next, cursor, 'a nonterminal status cursor must advance');
      assert.deepEqual(page.launch, {
        launchId: large.launchId,
        transport,
        origin,
        completion: large.completion,
      });
      if (transport === 'standalone') {
        assert.equal(page.observation!.sessionId, session);
        assert.equal(page.observation!.exitCode, 0);
        assert.equal(page.observation!.monitor, 'finished');
      }
      for (const event of page.events) {
        assert.equal(event.delivery, 'unavailable');
        assert.equal(event.consumption.dispositionSha256, payloadSha256('Disposition ' + ids.indexOf(event.eventId)));
      }
      assert.ok(page.reportSource);
      found.push(...page.events.map((event) => event.eventId));
      cursor = page.next ?? undefined;
      assert.ok(found.length <= ids.length);
    } while (cursor);
    assert.deepEqual(found, ids);
    assert.equal((receipts.result(large.launchId, ids[0]) as any).text, 'Original 0');
    assert.equal((receipts.result(large.launchId, ids[0]) as any).consumption.disposition, 'Disposition 0');
  },
);

test('first accepted event advances beside large readable launch and observation metadata', () => {
  const { receipts, standalone } = standaloneFixture({ ...unloggedAgentRun, args: ['x'.repeat(14 * 1024)] });
  receipts.observation(standalone.launchId, largeObservation);
  assert.ok(Buffer.byteLength(JSON.stringify(receipts.launch(standalone.launchId))) < 48 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(receipts.observation(standalone.launchId))) < 48 * 1024);
  const first = receipts.publish(
    standalone.launchId,
    {
      outcome: 'needs-input',
      availability: 'available',
      nativeEnding: ending,
      askId: 'a'.repeat(26 * 1024),
    },
    'First original',
  );
  const second = report(receipts, standalone.launchId, 'Second original');
  const page = receipts.status(standalone.launchId, undefined, 1);
  assert.deepEqual(
    page.events.map((event) => event.eventId),
    [first.eventId],
    'the first accepted event must remain discoverable',
  );
  assert.equal(page.next, `${standalone.launchId}:1`);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 44 * 1024);
  const next = receipts.status(standalone.launchId, page.next, 1);
  assert.deepEqual(
    next.events.map((event) => event.eventId),
    [second.eventId],
  );
  assert.equal(next.next, null);
  assert.equal((receipts.result(standalone.launchId, first.eventId) as any).text, 'First original');
});

test('unreadable observations leave the last readable observation intact', () => {
  const { receipts, standalone } = standaloneFixture(unloggedAgentRun);
  const observation = {
    supervisor: { pid: process.pid, token: 'f'.repeat(64) },
    worker: null,
    sessionId: null,
    exitCode: null,
    signal: null,
    monitor: 'starting' as const,
  };
  receipts.observation(standalone.launchId, observation);
  assert.throws(() =>
    receipts.observation(standalone.launchId, {
      ...observation,
      reason: 'x'.repeat(48 * 1024),
    }),
  );
  assert.deepEqual(receipts.observation(standalone.launchId), observation);
});

test('dead write owners allow exact claim recovery while live owners remain protected', () => {
  const { receipts, launch } = fixture();
  const event = report(receipts, launch.launchId);
  const first = receipts.claim(launch.launchId, event.eventId, origin, 'owner') as { token: string };
  const lock = path.join(receipts.root, launch.launchId, 'write.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: 2147483647, token: turn, launchId: launch.launchId }));
  assert.equal((receipts.claim(launch.launchId, event.eventId, origin, 'owner') as any).token, first.token);
  fs.writeFileSync(
    lock,
    JSON.stringify({ pid: process.pid, token: 'dddddddd-1111-2222-3333-444444444444', launchId: launch.launchId }),
  );
  assert.throws(() => receipts.claim(launch.launchId, event.eventId, origin, 'owner'), /holds/);
  fs.unlinkSync(lock);
});

test('two stale recoverers cannot remove the newly acquired live owner or change a retained claim', () => {
  const { receipts, launch } = fixture();
  const event = report(receipts, launch.launchId);
  const claim = receipts.claim(launch.launchId, event.eventId, origin, 'owner') as { token: string };
  const lock = path.join(receipts.root, launch.launchId, 'write.lock');
  const deadPid = 2147483647;
  const held = JSON.stringify({ pid: deadPid, token: turn, launchId: launch.launchId });
  fs.writeFileSync(lock, held);
  const successor = path.join(receipts.root, launch.launchId, `write.${turn}.next.lock`);
  const live = JSON.stringify({ pid: process.pid, token: session, launchId: launch.launchId });
  const link = fs.linkSync;
  const unlink = fs.unlinkSync;
  let interleaved = false;
  const recoverOther = () => {
    interleaved = true;
    // The other recoverer has already validated the same dead owner and now holds its successor.
    fs.writeFileSync(successor, live, { flag: 'wx' });
    fs.writeFileSync(lock, live);
  };
  vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
    if (String(to) === successor && !interleaved) recoverOther();
    return link(from, to);
  });
  vi.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
    // A stale recoverer reaches removal after its final ownership check.
    if (String(file) === lock && !interleaved) recoverOther();
    return unlink(file);
  });
  syncBuiltinESMExports();
  assert.throws(() => receipts.claim(launch.launchId, event.eventId, origin, 'owner'));
  assert.equal(interleaved, true);
  assert.equal(fs.readFileSync(lock, 'utf8'), live);
  assert.equal((receipts.result(launch.launchId, event.eventId) as any).consumption.owner, 'owner');
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  fs.writeFileSync(path.join(receipts.root, launch.launchId, `write.${session}.released`), live);
  assert.equal((receipts.claim(launch.launchId, event.eventId, origin, 'owner') as any).token, claim.token);
});

test.each([1, 40])(
  'death after reserving %s recovery successors remains recoverable and uncertain owners remain protected',
  (count) => {
    const { receipts, launch } = fixture();
    const event = report(receipts, launch.launchId);
    const claim = receipts.claim(launch.launchId, event.eventId, origin, 'owner') as { token: string };
    const directory = path.join(receipts.root, launch.launchId);
    let owner = { pid: 2147483647, token: turn, launchId: launch.launchId };
    fs.writeFileSync(path.join(directory, 'write.lock'), JSON.stringify(owner));
    for (let i = 0; i < count; i++) {
      const next = { ...owner, token: String(i).padStart(8, '0') + '-1111-2222-3333-444444444444' };
      fs.writeFileSync(path.join(directory, `write.${owner.token}.next.lock`), JSON.stringify(next));
      owner = next;
    }
    if (count > 32) assert.throws(() => receipts.claim(launch.launchId, event.eventId, origin, 'owner'), /Try again/);
    assert.equal((receipts.claim(launch.launchId, event.eventId, origin, 'owner') as any).token, claim.token);
    // Use a valid distinct owner token with an inaccessible process.
    fs.writeFileSync(
      path.join(directory, 'write.lock'),
      JSON.stringify({ pid: 2147483646, token: 'dddddddd-1111-2222-3333-444444444444', launchId: launch.launchId }),
    );
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('permission denied'), { code: 'EPERM' });
    });
    assert.throws(() => receipts.claim(launch.launchId, event.eventId, origin, 'owner'), /holds/);
  },
);

test.each(['retry', 'conflict', 'replacement', 'redirect'] as const)(
  'accepted binding publication recovers only exact retained identity after witness failure: %s',
  (change) => {
    const { receipts, launch } = fixture();
    const binding = { provider: 'codex' as const, sessionId: session, submissionId: 1, nativeTurnId: turn };
    const accepted = path.join(receipts.root, launch.launchId, 'accepted.json');
    const witness = failWitness(receipts, launch.launchId);
    assert.throws(() => receipts.bind(launch.launchId, binding), /witness storage/);
    assert.ok(fs.existsSync(accepted));
    assert.equal(fs.existsSync(witness), false);
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    if (change === 'replacement' || change === 'redirect') {
      fs.renameSync(accepted, accepted + '.old');
      if (change === 'replacement') fs.copyFileSync(accepted + '.old', accepted);
      else directoryLink(path.dirname(accepted), accepted);
    }
    if (change !== 'retry') {
      assert.throws(() =>
        receipts.bind(launch.launchId, change === 'conflict' ? { ...binding, nativeTurnId: 'foreign' } : binding),
      );
      if (change === 'redirect') fs.unlinkSync(accepted);
      return;
    }
    const reopened = new DispatchReceipts(path.dirname(receipts.root));
    assert.doesNotThrow(() => reopened.bind(launch.launchId, binding));
    assert.ok(fs.existsSync(witness));
    assert.doesNotThrow(() => reopened.bind(launch.launchId, binding));
  },
);

// The second reader runs between the creation and the content of each file that the binding writes, and after each link.
test.each(['removed', 'held'] as const)(
  'a second reader during the accepted binding gets the session or null while the temporary witness is %s',
  (temporary) => {
    const { home, receipts, standalone } = standaloneFixture();
    const id = standalone.launchId;
    const reader = new DispatchReceipts(home);
    const reads: unknown[] = [];
    const observe = () => {
      try {
        reads.push(reader.standaloneSession(id));
      } catch (error) {
        reads.push(error);
      }
    };
    const { writeFileSync: write, linkSync: link, unlinkSync: unlink } = fs;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, text, options) => {
      if (typeof file !== 'string') return write(file, text, options);
      const fd = fs.openSync(file, 'wx', 0o600);
      try {
        observe();
        write(fd, text);
      } finally {
        fs.closeSync(fd);
      }
    });
    vi.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
      link(from, to);
      observe();
    });
    vi.spyOn(fs, 'unlinkSync').mockImplementation((file) => {
      if (temporary === 'held' && String(file).includes('.witness.'))
        throw Object.assign(new Error('The file is in use.'), { code: 'EPERM' });
      unlink(file);
    });
    syncBuiltinESMExports();
    assert.equal(receipts.standaloneSession(id, session), session);
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    assert.deepEqual([...new Set(reads)], [null, session]);
    assert.equal(reader.standaloneSession(id), session);
    const kept = fs.readdirSync(path.join(receipts.root, id)).filter((name) => name.endsWith('.pending'));
    assert.equal(kept.length, temporary === 'held' ? 1 : 0);
  },
);

test('host reconciliation recovers a witness fault without another submission or worker', () => {
  const { receipts, launch } = fixture();
  const { host, child } = hosted(receipts, launch.launchId, () => savedResponse('Final'));
  const witness = failWitness(receipts, launch.launchId);
  host.accepted(launch.launchId, turn);
  host.observe(child, { kind: 'text', text: 'Final', sourceId: 'response' }, 1);
  host.observe(child, { kind: 'native', event: ending }, 1);
  assert.ok(fs.existsSync(path.join(receipts.root, launch.launchId, 'accepted.json')));
  assert.equal(fs.existsSync(witness), false);
  assert.equal(receipts.latest(launch.launchId), null);
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  host.reconcileAll();
  assert.equal(receipts.latest(launch.launchId)!.availability, 'available');
  assert.equal((receipts.result(launch.launchId, receipts.latest(launch.launchId)!.eventId) as any).text, 'Final');
  host.reconcileAll();
  assert.equal(receipts.status(launch.launchId).events.length, 1);
});

test('receipt write errors preserve native observation and retry without repeating input', () => {
  const { receipts, launch } = fixture();
  const saved = savedResponse('Final', { promptId: 'turn-opaque' });
  const { host, child } = hosted(receipts, launch.launchId, () => saved);
  const bind = vi.spyOn(receipts, 'bind').mockImplementationOnce(() => {
    throw new Error('storage unavailable');
  });
  assert.doesNotThrow(() => host.accepted(launch.launchId, 'turn-opaque'));
  bind.mockRestore();
  host.observe(child, { kind: 'text', text: 'Final', sourceId: 'response' }, 1);
  const publish = vi.spyOn(receipts, 'publish').mockImplementationOnce(() => {
    throw new Error('storage unavailable');
  });
  assert.doesNotThrow(() => host.observe(child, { kind: 'native', event: { ...ending, turnId: 'turn-opaque' } }, 1));
  assert.equal(receipts.status(launch.launchId).events.length, 0);
  publish.mockRestore();
  host.reconcileAll();
  assert.equal(receipts.latest(launch.launchId)!.availability, 'available');
  assert.equal(receipts.latest(launch.launchId)!.outcome, 'succeeded');
});

test('interrupted native endings agree with interrupted saved evidence without becoming failed', () => {
  const { receipts, launch } = fixture();
  const { host, child } = hosted(receipts, launch.launchId, () => savedResponse('Partial', { interrupted: true }));
  host.observe(child, { kind: 'text', text: 'Partial', sourceId: 'response' }, 1);
  host.observe(child, { kind: 'native', event: { ...ending, success: false } }, 1);
  assert.equal(receipts.latest(launch.launchId), null);
  host.observe(
    child,
    { kind: 'turnEnd', outcome: { status: 'interrupted', text: '', costUsd: null, turns: null, deniedTools: [] } },
    1,
  );
  assert.equal(receipts.latest(launch.launchId)!.outcome, 'interrupted');
  assert.equal(receipts.latest(launch.launchId)!.availability, 'available');
});

test('startup error observation and subsequent child exit publish one unknown event', () => {
  const { receipts, launch } = fixture();
  const { host, child } = hosted(receipts, launch.launchId, () => null, { exited: true, submitted: false });
  host.unavailable(launch.launchId);
  host.exited(child);
  assert.equal(receipts.status(launch.launchId).events.length, 1);
});

test.each([
  {
    name: 'accepts a prompt with a trailing newline',
    prompt: 'review\n',
    savedPrompt: 'review\n',
    cleaned: 'review',
    availability: 'available',
  },
  {
    name: 'accepts a prompt wrapped in a tag',
    prompt: '<note>review</note>',
    savedPrompt: '<note>review</note>',
    cleaned: 'review',
    availability: 'available',
  },
  {
    name: 'accepts a prompt with an indented line',
    prompt: 'review\n  this',
    savedPrompt: 'review\n  this',
    cleaned: 'review\nthis',
    availability: 'available',
  },
  {
    name: 'accepts a prompt with a double space',
    prompt: 'review  this',
    savedPrompt: 'review  this',
    cleaned: 'review this',
    availability: 'available',
  },
  {
    name: 'keeps a different saved prompt pending',
    prompt: 'review\n',
    savedPrompt: 'revise\n',
    cleaned: 'revise',
    availability: 'pending',
  },
  {
    name: 'accepts a matching trimmed Codex answer',
    prompt: 'review',
    savedPrompt: 'review',
    cleaned: 'review',
    availability: 'available',
    answer: { live: 'Done\n', recorded: 'Done\n', saved: 'Done' },
  },
  {
    name: 'keeps a different trimmed Codex answer pending',
    prompt: 'review',
    savedPrompt: 'review',
    cleaned: 'review',
    availability: 'pending',
    answer: { live: 'Done\n', recorded: 'Gone\n', saved: 'Gone' },
  },
  {
    name: 'keeps a whitespace-only Codex answer pending when saved text is absent',
    prompt: 'review',
    savedPrompt: 'review',
    cleaned: 'review',
    availability: 'pending',
    answer: { live: '\n', recorded: null, saved: '' },
  },
])('hosted dispatch $name', ({ prompt, savedPrompt, cleaned, availability, answer }) => {
  const agents = answer ? (['codex'] as const) : (['claude', 'codex'] as const);
  for (const agent of agents) {
    const { receipts, launch, home } = fixture('manual', null, prompt);
    const { source } = sessionSource(home, agent, answer ? answer.recorded : 'Final', turn, {
      prompt: savedPrompt,
      recordedAnswer: answer !== undefined,
    });
    const evidence = vi.fn<() => SavedDispatchResponse | null>(() =>
      savedDispatchResponse(source, agent === 'claude' ? '1' : turn),
    );
    const { host, child } = hosted(receipts, launch.launchId, evidence, { agent, prompt });
    host.observe(child, { kind: 'text', text: answer?.live ?? 'Final', sourceId: 'response' }, 1);
    host.observe(
      child,
      {
        kind: 'native',
        event: agent === 'claude' ? { ...ending, provider: agent, turnId: null, generation: 1 } : ending,
      },
      1,
    );
    const saved = evidence.mock.results[0]?.value;
    const event = receipts.latest(launch.launchId);
    assert.equal(saved?.prompt, cleaned, agent);
    if (answer) assert.equal(saved?.text, answer.saved, agent);
    assert.equal(event?.availability, availability, agent);
    if (answer && availability === 'available') {
      assert.deepEqual(fs.readFileSync(event!.report!.path), Buffer.from('Done\n'));
    }
  }
});

test('an empty saved prompt does not match a launch with only tags and whitespace', () => {
  const prompt = '<note></note>\n';
  const { receipts, launch } = fixture('manual', null, prompt);
  const { host, child } = hosted(receipts, launch.launchId, () => savedResponse('Final', { prompt: '' }), { prompt });
  host.observe(child, { kind: 'text', text: 'Final', sourceId: 'response' }, 1);
  host.observe(child, { kind: 'native', event: ending }, 1);
  assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
});

test('ended mismatches across 33 saved sessions survive an unavailable catalog', () => {
  const { receipts, launch, home } = fixture();
  const sources = new Map<string, SessionFile>();
  const ended = new Set<string>();
  let ready = true;
  const sourceFor = (provider: string, sessionId: string) => {
    const source = sources.get(sessionId);
    return ready && source?.agent === provider ? source : null;
  };
  const host = new HostedDispatch(
    receipts,
    (provider, sessionId, nativeTurn) => {
      const saved = savedDispatchResponse(sourceFor(provider, sessionId), nativeTurn);
      if (saved?.finished && saved.text === 'Saved') ended.add(sessionId);
      return saved;
    },
    (provider, sessionId) => savedDispatchRevision(sourceFor(provider, sessionId)),
  );
  for (let index = 0; index < 33; index++) {
    const sessionId = `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`;
    const turnId = `root-${index}`;
    const { launchId } = index === 0 ? launch : receipts.reserve(launch);
    const { rows, source, encoded } = sessionSource(home, 'codex', 'Saved', turnId, {
      padding: true,
      sessionId,
      fileName: `${sessionId}.jsonl`,
    });
    sources.set(sessionId, source);
    const child = { key: sessionId, agent: 'codex', state: () => ({ sessionId, exited: true }) };
    host.register(launchId, child, null);
    host.submitted(launchId, 1);
    host.observe(child, { kind: 'text', text: 'Observed', sourceId: 'response' }, 1);
    host.observe(child, { kind: 'native', event: { ...ending, sessionId, turnId } }, 1);
    const readCallBudget = Math.ceil(Buffer.byteLength(encoded) / SESSION_READ_LIMITS.bytes) + rows.length + 1;
    for (let attempt = 0; attempt < readCallBudget && !ended.has(sessionId); attempt++) host.exited(child);
    assert.ok(ended.has(sessionId), sessionId);
    assert.equal(receipts.latest(launchId)?.availability, 'pending');
  }

  const opening = vi.spyOn(fs, 'openSync');
  syncBuiltinESMExports();
  host.reconcileAll();
  assert.equal(opening.mock.calls.length, 0);
  ready = false;
  host.reconcileAll();
  assert.ok(opening.mock.calls.length > 0);
  ready = true;
  opening.mockClear();
  host.reconcileAll();
  assert.equal(opening.mock.calls.length, 0);
});

test('a changed saved file, response block or outcome rechecks a hosted mismatch', async () => {
  const { receipts, launch, home } = fixture('wait');
  const { source } = sessionSource(home, 'claude', 'Final', '1');
  const saved = vi.fn<() => SavedDispatchResponse | null>(() => savedDispatchResponse(source, '1'));
  const bind = vi.spyOn(receipts, 'bind');
  const { host, child } = hosted(receipts, launch.launchId, saved, {
    agent: 'claude',
    revision: () => savedDispatchRevision(source),
  });
  const outcome = { status: 'error' as const, text: '', costUsd: null, turns: null, deniedTools: [] };
  host.observe(child, { kind: 'text', text: 'Draft', sourceId: 'another' }, 1);
  host.observe(
    child,
    { kind: 'native', event: { ...ending, provider: 'claude', turnId: null, generation: 1, success: false } },
    1,
  );
  host.observe(child, { kind: 'turnEnd', outcome }, 1);
  assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const signal = new AbortController();
  const waited = host.wait(launch.launchId, 1000, signal.signal);
  try {
    for (const [change, apply, availability] of [
      [
        'file revision',
        () => {
          const interrupted = {
            type: 'user',
            uuid: 'interruption',
            timestamp: '2026-01-01T00:00:01Z',
            message: { role: 'user', content: '[Request interrupted by user]' },
          };
          fs.appendFileSync(source.file, JSON.stringify(interrupted) + '\n');
          Object.assign(source, revisionOf(fs.statSync(source.file, { bigint: true })));
        },
        'pending',
      ],
      ['block text', () => host.observe(child, { kind: 'text', text: 'Final', sourceId: 'another' }, 1), 'pending'],
      ['block ID', () => host.observe(child, { kind: 'text', text: 'Final', sourceId: 'response' }, 1), 'pending'],
      [
        'outcome',
        () => host.observe(child, { kind: 'turnEnd', outcome: { ...outcome, status: 'interrupted' } }, 1),
        'available',
      ],
    ] as const) {
      bind.mockClear();
      saved.mockClear();
      host.reconcileAll();
      assert.equal(bind.mock.calls.length, 0, change);
      assert.equal(saved.mock.calls.length, 0, change);
      apply();
      host.reconcileAll();
      assert.equal(bind.mock.calls.length, 1, change);
      assert.equal(saved.mock.calls.length, 1, change);
      assert.equal(receipts.latest(launch.launchId)?.availability, availability, change);
    }
  } finally {
    signal.abort();
  }
  const event = receipts.latest(launch.launchId)!;
  assert.deepEqual(await waited, {
    launchId: launch.launchId,
    state: 'observed',
    eventId: event.eventId,
    outcome: 'interrupted',
  });
  assert.equal(fs.readFileSync(event.report!.path, 'utf8'), 'Final');
});

test('a different file at revision lookup does not hide a matching saved response', () => {
  const { receipts, launch, home } = fixture();
  const current = path.join(home, 'current');
  const original = path.join(home, 'original');
  const replacement = path.join(home, 'replacement');
  fs.mkdirSync(current);
  fs.mkdirSync(original);
  const { source: originalFile } = sessionSource(original, 'codex', 'Saved', turn);
  const { source: matchingFile } = sessionSource(current, 'codex', 'Final', turn);
  const originalRow = { ...originalFile, file: matchingFile.file };
  const matchingChangeTime = fs.statSync(matchingFile.file, { bigint: true }).ctimeNs;
  let source = originalRow;
  const { host, child } = hosted(receipts, launch.launchId, () => savedDispatchResponse(source, turn), {
    revision: () => {
      const revision = savedDispatchRevision(source);
      if (source === originalRow) {
        fs.renameSync(current, replacement);
        fs.renameSync(original, current);
      }
      return revision;
    },
  });
  host.observe(child, { kind: 'text', text: 'Final', sourceId: 'response' }, 1);
  host.observe(child, { kind: 'native', event: ending }, 1);
  assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');

  fs.renameSync(current, original);
  fs.renameSync(replacement, current);
  source = matchingFile;
  assert.equal(fs.statSync(matchingFile.file, { bigint: true }).ctimeNs, matchingChangeTime);
  host.reconcileAll();
  assert.equal(receipts.latest(launch.launchId)?.availability, 'available');
});

test('a failed bind and a needs input publication each reopen a hosted mismatch', () => {
  const { receipts, launch } = fixture();
  let revision: string | null = 'revision';
  const host = new HostedDispatch(
    receipts,
    () => savedResponse('Saved'),
    () => revision,
  );
  const child = {
    key: 'worker',
    agent: 'codex',
    dispatchRootActive: () => true,
    state: () => ({ sessionId: session, exited: false }),
  };
  host.register(launch.launchId, child, null);
  host.submitted(launch.launchId, 1);
  host.observe(child, { kind: 'text', text: 'Observed' }, 1);
  host.observe(child, { kind: 'native', event: ending }, 1);
  assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');

  const bind = vi.spyOn(receipts, 'bind');
  host.reconcileAll();
  assert.equal(bind.mock.calls.length, 0);
  bind.mockImplementationOnce(() => {
    throw new Error('storage unavailable');
  });
  revision = null;
  host.reconcileAll();
  assert.equal(bind.mock.calls.length, 1);
  revision = 'revision';
  host.reconcileAll();
  assert.equal(bind.mock.calls.length, 2);
  host.reconcileAll();
  assert.equal(bind.mock.calls.length, 2);

  host.observe(
    child,
    {
      kind: 'ask',
      ask: {
        kind: 'permission',
        id: 'ask',
        toolName: 'tool',
        displayName: 'Tool',
        description: '',
        toolUseId: '',
        input: {},
      },
    },
    undefined,
  );
  assert.equal(receipts.latest(launch.launchId)?.outcome, 'needs-input');
  host.reconcileAll();
  assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
});

test.each(['claude', 'codex'] as const)(
  'complete large %s evidence retains root identity and full final response',
  (agent) => {
    const { receipts, launch, home } = fixture();
    const { rows, source } = sessionSource(home, agent, 'First\nSecond', 'root-turn', {
      parts: ['First', ' ', 'Second'],
      padding: true,
    });
    let saved: SavedDispatchResponse | null = null;
    for (let attempts = 0; attempts < 100 && !saved; attempts++)
      saved = savedDispatchResponse(source, agent === 'claude' ? '1' : 'root-turn');
    assert.ok(saved);
    assert.equal(saved.text, agent === 'claude' ? 'First\n \nSecond' : 'First\nSecond');
    assert.equal(saved.prompt, 'review');
    assert.equal(saved.finished, true);
    if (agent === 'claude') assert.deepEqual(saved.responseIds, ['response']);
    const { host, child } = hosted(receipts, launch.launchId, () => saved, { agent });
    if (agent === 'claude') {
      const wire = new ClaudeWire({
        send: () => {},
        emit: (event) => host.observe(child, event, 1),
        sessionId: session,
      });
      wire.receive(JSON.stringify({ ...rows.at(-1), session_id: session }));
    } else host.observe(child, { kind: 'text', text: 'First\nSecond', sourceId: 'response' }, 1);
    host.observe(
      child,
      {
        kind: 'native',
        event:
          agent === 'claude'
            ? { ...ending, provider: 'claude', turnId: null, generation: 1 }
            : { ...ending, turnId: 'root-turn' },
      },
      1,
    );
    assert.equal(receipts.latest(launch.launchId)!.availability, 'available');
    assert.equal(fs.readFileSync(receipts.latest(launch.launchId)!.report!.path, 'utf8'), saved.text);
    assert.equal(savedDispatchResponse(source, agent === 'claude' ? '2' : 'foreign-turn'), null);
  },
);

test.each(
  (['claude', 'codex'] as const).flatMap((agent) => [
    { agent, escaping: 'backslash', character: 92, bytes: 4 * 1024 * 1024 + 1 },
    { agent, escaping: 'six-to-one', character: 1, bytes: 8 * 1024 * 1024 },
  ]),
)(
  'escaped $agent $escaping final response above four MiB survives bounded saved recovery',
  ({ agent, character, bytes }) => {
    const { receipts, launch, home } = fixture();
    const text = String.fromCharCode(character).repeat(bytes);
    const { rows, source, encoded } = sessionSource(home, agent, text, turn);
    const native = agent === 'claude' ? '1' : turn;
    let saved: SavedDispatchResponse | null = null;
    const readCallBudget = Math.ceil(Buffer.byteLength(encoded) / SESSION_READ_LIMITS.bytes) + rows.length + 1;
    for (let attempts = 0; attempts < readCallBudget && !saved; attempts++)
      saved = savedDispatchResponse(source, native);
    assert.ok(saved);
    assert.equal(saved.text.length, text.length);
    assert.equal(saved.text, text);
    assert.equal(saved.finished, true);
    if (agent === 'claude') assert.deepEqual(saved.responseIds, ['response']);
    else assert.equal(saved.promptId, turn);
    const { host, child } = hosted(receipts, launch.launchId, () => saved, { agent });
    host.observe(child, { kind: 'text', text, sourceId: 'response' }, 1);
    host.observe(
      child,
      {
        kind: 'native',
        event: agent === 'claude' ? { ...ending, provider: 'claude', turnId: null, generation: 1 } : ending,
      },
      1,
    );
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.availability, 'available');
    assert.equal(event.report!.bytes, Buffer.byteLength(text));
    assert.equal(fs.readFileSync(event.report!.path, 'utf8'), text);
  },
);

test.each([
  ['win32', 'C:\\Private\\dispatch', 'D:\\Reports\\result.md', true],
  ['win32', 'C:\\Private\\dispatch', 'c:\\private\\dispatch\\result.md', false],
  ['darwin', '/private/var/Arc/dispatch', '/private/var/Arc/dispatch/result.md', false],
  ['darwin', '/private/var/Arc/dispatch', '/Users/Reader/Reports/result.md', true],
  ['linux', '/home/reader/.arc/dispatch', '/home/reader/.arc/dispatch/result.md', false],
  ['linux', '/home/reader/.arc/dispatch', '/home/reader/reports/result.md', true],
] as const)('report aliases retain independent %s admission for %s and %s', (platform, root, alias, expected) => {
  assert.equal(outsideDispatchStorage(root, alias, platform), expected);
});

test('physical private parents refuse case variants and replaced private sources refuse refresh', () => {
  const { receipts, launch } = fixture();
  const event = report(receipts, launch.launchId);
  const candidate = path.join(receipts.root.toUpperCase(), 'report.md');
  if (fs.existsSync(path.dirname(candidate)))
    assert.throws(() => receipts.reserve({ ...launch, alias: candidate }), /private dispatch/);
  const source = receipts.status(launch.launchId).reportSource!;
  fs.renameSync(source, source + '.old');
  fs.writeFileSync(source, 'Replaced');
  assert.throws(() => receipts.refresh(launch.launchId), /replaced/);
  assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
});

test('trusted system temp roots resolve their physical parents without admitting private aliases', () => {
  const { receipts, launch, home } = fixture();
  const aliasHome = scratch('arc-system-temp-');
  const aliasDirectory = path.join(aliasHome, 'temp');
  directoryLink(home, aliasDirectory);
  const temporary = vi.spyOn(os, 'tmpdir').mockReturnValue(aliasDirectory);
  syncBuiltinESMExports();
  try {
    assert.doesNotThrow(() => receipts.reserve({ ...launch, alias: path.join(aliasDirectory, 'report.md') }));
    assert.throws(
      () => receipts.reserve({ ...launch, alias: path.join(aliasDirectory, 'dispatch', 'report.md') }),
      /private dispatch/,
    );
  } finally {
    temporary.mockRestore();
    syncBuiltinESMExports();
    fs.unlinkSync(aliasDirectory);
  }
});

test.each(['darwin', 'linux', 'win32'] as const)(
  'canonical /tmp admission retains independent %s expectations with configured temp elsewhere',
  (platform) => {
    const stat = fs.lstatSync;
    const realpath = fs.realpathSync.native;
    vi.spyOn(os, 'tmpdir').mockReturnValue(platform === 'win32' ? 'C:\\ConfiguredTemp' : '/configured/temp');
    vi.spyOn(fs, 'lstatSync').mockImplementation(((file: any, options: any) => {
      if (String(file) === '/tmp') return { isSymbolicLink: () => true };
      if (String(file).startsWith('/tmp/')) return { isSymbolicLink: () => String(file).includes('redirected') };
      if (String(file) === 'C:\\tmp') return { isSymbolicLink: () => true };
      if (String(file) === 'C:\\tmp\\reports') return { isSymbolicLink: () => false };
      return stat(file, options);
    }) as typeof fs.lstatSync);
    vi.spyOn(fs.realpathSync, 'native').mockImplementation((file) =>
      String(file) === '/tmp' ? '/private/tmp' : realpath(file),
    );
    syncBuiltinESMExports();
    if (platform === 'darwin') {
      assert.doesNotThrow(() => safeDispatchPath('/tmp/reports', platform));
      assert.throws(() => safeDispatchPath('/tmp/redirected', platform), /redirected/);
      vi.spyOn(fs.realpathSync, 'native').mockReturnValue('/mutable/elsewhere');
      assert.throws(() => safeDispatchPath('/tmp/reports', platform), /redirected/);
    } else
      assert.throws(
        () => safeDispatchPath(platform === 'win32' ? 'C:\\tmp\\reports' : '/tmp/reports', platform),
        /redirected/,
      );
  },
);

test('a hosted skill launch reaches its report through the rewritten prompt row', () => {
  const { receipts, launch } = fixture();
  const saved = savedResponse('Skill report', {
    prompt:
      '<command-message>probe-skill</command-message>\n<command-name>/probe-skill</command-name>\n<command-args>second</command-args>',
    responseIds: ['response'],
  });
  const { host, child } = hosted(receipts, launch.launchId, () => saved, {
    agent: 'claude',
    prompt: '/probe-skill second\n',
  });
  host.observe(child, { kind: 'text', text: 'Skill report', sourceId: 'response' }, 1);
  host.observe(child, { kind: 'native', event: { ...ending, provider: 'claude', turnId: null, generation: 1 } }, 1);
  const event = receipts.latest(launch.launchId)!;
  assert.equal(event.availability, 'available');
  assert.equal(event.outcome, 'succeeded');
});
