import { discoveryCompatibility } from './progressiveworker';
import { test, vi } from 'vitest';
import assert from 'node:assert';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import fsBuiltin from 'node:fs';
import * as ts from '../test/source-parser.mjs';
import { tempDir } from './temproot.ts';
import * as path from 'node:path';
import {
  normalizeFsPath,
  scanClaudeRelationshipQuantum,
  RelationshipReader,
  revisionOf,
  scanForHumanPrompt,
} from './transcript';
import { scanCodexDispatchReferencesAsync, readCodexAgentSpend } from './codex';
import { commitSourceStamp } from './transcript';
import {
  MAX_COMMIT_REPOSITORIES,
  MAX_SOURCE_COMMIT_REPOSITORIES,
  MAX_COMMIT_REPOSITORY_BYTES,
  boundedCommitRepositories,
  type VerifiedCommitRepository,
} from './commitrepositories';

// The newest generation the legacy cache format was written at.
const LEGACY_GENERATION = 64;

test('the derived cache keeps the plain path of an unsettled adoption across a restart', () => {
  const cache = path.join(tempDir('derived-unsettled'), 'derived-session-cache-v2.json');
  saveDerivedCache(
    cache,
    [],
    [],
    [],
    undefined,
    undefined,
    [],
    undefined,
    undefined,
    [],
    [['plain.jsonl', 'plain.jsonl.zst']],
  );
  assert.deepEqual([...loadDerivedCache(cache).unsettledAdoptions!], [['plain.jsonl', 'plain.jsonl.zst']]);
});

test('verified commit cache bounds and validates its independent observation format', () => {
  const directory = folder();
  const file = path.join(directory, 'source.jsonl');
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(file, '{}\n');
  const row: VerifiedCommitRepository = {
    version: 2,
    file,
    stamp: commitSourceStamp(file)!,
    dir: directory,
    occurrence: '1'.repeat(64),
    sha: 'a'.repeat(40),
    root: { path: directory, dev: '1', ino: '2' },
    command: { path: directory, dev: '1', ino: '2' },
    common: { path: path.join(directory, '.git'), dev: '1', ino: '3' },
  };
  const rows = Array.from({ length: MAX_SOURCE_COMMIT_REPOSITORIES + 1 }, (_, index) => ({
    ...row,
    occurrence: index.toString(16).padStart(64, '0'),
  }));
  saveDerivedCache(cache, [], [], [], undefined, undefined, [...rows, row]);
  assert.equal(loadDerivedCache(cache).commitRepositories?.length, MAX_SOURCE_COMMIT_REPOSITORIES);
  const stored = JSON.parse(fs.readFileSync(cache, 'utf8'));
  for (const invalid of [
    { ...row, version: 1 },
    { ...row, sha: 'a'.repeat(8) },
    { ...row, stamp: { ...row.stamp, mtimeNs: '0' } },
    { ...row, root: { ...row.root, ino: '0' } },
    {
      ...row,
      recovered: {
        intent: 'quiet',
        commit: { sha: 'b'.repeat(8), subject: 'Fix', at: 1, files: 1, added: 1, removed: 0 },
      },
    },
    {
      ...row,
      recovered: {
        intent: 'quiet',
        commit: { sha: 'a'.repeat(8), subject: 'Fix', at: 1, files: -1, added: 1, removed: 0 },
      },
    },
  ]) {
    stored.commitRepositories = [invalid];
    fs.writeFileSync(cache, JSON.stringify(stored));
    assert.deepEqual(loadDerivedCache(cache).commitRepositories, []);
  }
  const many = Array.from({ length: MAX_COMMIT_REPOSITORIES + 1 }, (_, index) => ({
    ...row,
    file: `/source/${index}`,
    dir: '/repo',
    root: { ...row.root, path: '/repo' },
    command: { ...row.command, path: '/repo' },
    common: { ...row.common, path: '/repo/.git' },
  }));
  assert.equal(boundedCommitRepositories(many).length, MAX_COMMIT_REPOSITORIES);
  const large = many.map((item) => ({ ...item, dir: 'x'.repeat(4096) }));
  const bounded = boundedCommitRepositories(large);
  assert.ok(bounded.length < large.length);
  assert.ok(
    bounded.reduce((bytes, item) => bytes + Buffer.byteLength(JSON.stringify(item)), 0) <= MAX_COMMIT_REPOSITORY_BYTES,
  );
});

test('Codex skipped relationship records retain incomplete coverage through cache reload', () => {
  const directory = folder();
  const file = path.join(directory, 'oversized.jsonl');
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({ type: 'session_meta', payload: { id: 'parent' } }) +
      '\n' +
      JSON.stringify({ type: 'ignored', payload: 'x'.repeat(5 * 1024 * 1024) }) +
      '\n',
  );
  const scan = scanCodexDispatchReferences(file, 'parent');
  assert.equal(scan.traversed, true);
  assert.equal(scan.complete, false);
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'codex',
    sessionId: 'parent',
    childTranscript: false,
    ...scan.cursor.evidence!.provisional,
    references: [],
    complete: false,
    relationshipComplete: false,
    visitedEof: true,
    cursor: scan.cursor,
  };
  saveDerivedCache(cache, [], [[file, entry]]);
  const restored = loadDerivedCache(cache).claudeChildReferences.get(normalizeFsPath(file));
  assert.ok(restored?.cursor);
  assert.equal(restored.cursor.lostRecords, true);
  assert.equal(scanCodexDispatchReferences(file, 'parent', restored.cursor).complete, false);
});

test.each(['claude', 'codex'] as const)(
  '%s terminal deadline checkpoints retain progress through reload',
  async (agent) => {
    const directory = folder();
    const file = path.join(directory, 'terminal.jsonl');
    const cache = path.join(directory, 'cache.json');
    fs.writeFileSync(
      file,
      '{"type":"event_msg","timestamp":"2026-10-08T12:00:00Z","payload":{"type":"task_complete"}}',
    );
    const parent = { file, sessionId: 'parent' };
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const first =
      agent === 'claude'
        ? await scanClaudeRelationshipQuantum(parent, undefined)
        : await scanCodexDispatchReferencesAsync(file, 'parent');
    assert.equal(first.cursor.terminalApplied, true);
    fs.appendFileSync(file, '\n');
    const read = RelationshipReader.prototype.read;
    const observed = vi.spyOn(RelationshipReader.prototype, 'read').mockImplementation(function (
      this: RelationshipReader,
      ...args
    ) {
      const bytes = read.apply(this, args);
      clock = 15;
      return bytes;
    });
    const pending =
      agent === 'claude'
        ? await scanClaudeRelationshipQuantum(parent, first.cursor as import('./transcript').ClaudeRelationshipCursor)
        : await scanCodexDispatchReferencesAsync(file, 'parent', first.cursor as import('./codex').CodexDispatchCursor);
    observed.mockRestore();
    assert.equal(pending.qualified, false);
    assert.equal(pending.reset, false);
    assert.equal(pending.cursor.offset, first.cursor.offset);
    assert.equal(pending.cursor.evidence?.validation, undefined);
    const entry: ClaudeChildReferenceCacheEntry = {
      parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
      source: agent,
      ...pending.cursor.evidence!.provisional,
      sessionId: 'parent',
      childTranscript: false,
      complete: false,
      relationshipComplete: false,
      references: [],
      ...(agent === 'claude'
        ? { claudeCursor: pending.cursor as import('./transcript').ClaudeRelationshipCursor }
        : { cursor: pending.cursor as import('./codex').CodexDispatchCursor }),
    };
    saveDerivedCache(cache, [], [[file, entry]]);
    const restored = loadDerivedCache(cache).claudeChildReferences.get(normalizeFsPath(file));
    assert.ok(restored, 'reload discarded the terminal checkpoint');
    clock = 0;
    const resumed =
      agent === 'claude'
        ? await scanClaudeRelationshipQuantum(parent, restored.claudeCursor)
        : await scanCodexDispatchReferencesAsync(file, 'parent', restored.cursor);
    assert.equal(resumed.reset, false);
    assert.equal(resumed.complete, true);
    assert.equal(resumed.cursor.offset, first.cursor.offset + 1);
    assert.equal(resumed.readBytes, 2, 'resume reread the already matched prefix');
  },
);

// An evicted launch or fragment cannot be recovered from the retained byte offset.
test('Claude pending cursors survive soft cache pressure and reject corrupt durable fragments', async () => {
  const directory = folder();
  const file = path.join(directory, 'parent.jsonl');
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch' }] } }) +
      '\n' +
      '{"type":"ignored","payload":"' +
      'x'.repeat(300000) +
      '"}\n',
  );
  const scan = await scanClaudeRelationshipQuantum({ file, sessionId: 'parent' }, undefined, 65536);
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    sourceGeneration: 2,
    sequence: 5,
    source: 'claude',
    complete: false,
    ...scan.cursor.revision,
    sessionId: 'parent',
    childTranscript: false,
    references: [],
    claudeCursor: scan.cursor,
  };
  const limited = limitCodexDispatchCursors([[file, entry]], 1);
  assert.equal(limited[0][1].claudeCursor, scan.cursor, 'pressure dropped pending launch ownership');
  const parent = { file, sessionId: 'parent', agent: 'claude' as const, ...scan.cursor.revision };
  const discovery = {
    epoch: 'durable-epoch',
    compatibility: discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    parents: [parent],
    catalog: [parent],
    repositoryRoots: [directory],
    completed: [],
    position: 1,
    sequence: 5,
    spendSources: { claude: [{ file, sessionId: 'parent', primary: true }], codex: [], children: [] },
  };
  saveDerivedCache(cache, [], limited, [], undefined, discovery);
  assert.deepEqual(loadDerivedCache(cache).discovery, discovery);
  const restored = loadDerivedCache(cache).claudeChildReferences.get(normalizeFsPath(file));
  assert.deepEqual(restored?.claudeCursor, scan.cursor);
  assert.equal(restored?.sourceGeneration, 2);
  assert.equal(restored?.sequence, 5);
  const data = JSON.parse(fs.readFileSync(cache, 'utf8'));
  data.claudeChildReferences[0].entry.claudeCursor.fragmentBytes++;
  fs.writeFileSync(cache, JSON.stringify(data));
  assert.equal(loadDerivedCache(cache).claudeChildReferences.size, 0, 'corrupt fragments survived durable validation');
});
import {
  METADATA_GENERATIONS,
  CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
  DISPATCH_FACTS_VERSION,
  MAX_CLAUDE_CHILD_REFERENCE_FILES,
  CLAUDE_METADATA_TAIL_BYTES,
  MAX_CLAUDE_CHILD_REFERENCES_PER_FILE,
  savedLinksRefusal,
  MAX_SAVED_DISCOVERY_LINKS,
  MAX_SAVED_PROMPT_SCANS,
  PROMPT_SCAN_RULES_VERSION,
  DerivedCacheCheckpointState,
  carryDerivedTitleFacts,
  derivedTitleCacheCurrent,
  derivedTitleCacheRevision,
  derivedTitleCacheStats,
  derivedTitleNeedsRailFacts,
  derivedTitleStats,
  enrichDerivedTitleEntry,
  loadDerivedCache,
  limitCodexDispatchCursors,
  needsAgentRunScan,
  provedAtStart,
  agentRunScanUnread,
  agentRunScanPending,
  withStartProof,
  railEnrichmentNeeds,
  METADATA_EXHAUSTED_RULE,
  saveDerivedCache,
  scanForRailEnrichment,
  shownTitleFacts,
  shownTurnStarts,
  withAgentRunScanProgress,
  withRailEnrichment,
  withMetadataCoverage,
  withSessionName,
  CLAUDE_OPENINGS_RULES_VERSION,
  MAX_SAVED_CLAUDE_OPENINGS,
  type ClaudeChildReferenceCacheEntry,
  type DerivedCache,
  type DerivedCacheSources,
  type DerivedTitleEntry,
  loadSavedSpendSources,
  saveSavedSpendSources,
  MAX_SAVED_SPEND_SOURCES,
  SAVED_SPEND_SOURCES_FILE,
  SAVED_SPEND_SOURCES_VERSION,
} from './derivedcache.ts';
import { savedOpeningCurrent, savedParentOpeningCurrent, type SavedClaudeOpening } from './filerevision.ts';
// The Claude metadata generation used by current-format fixtures.
const VERSION = METADATA_GENERATIONS.claude;
// Test sessions live outside both source roots. These helpers qualify every entry as a Claude session.
const claudeSession = () => 'claude' as const;
function saveClaudeCache(...args: Parameters<typeof saveDerivedCache>): void {
  const [
    file,
    titles,
    references = [],
    names = [],
    replace,
    discovery,
    repositories = [],
    agentOf = claudeSession,
    links,
    promptScans,
    unsettledAdoptions,
    claudeOpenings,
  ] = args;
  saveDerivedCache(
    file,
    titles,
    references,
    names,
    replace,
    discovery,
    repositories,
    agentOf,
    links,
    promptScans,
    unsettledAdoptions,
    claudeOpenings,
  );
}
function loadClaudeCache(file: string, sources: string | DerivedCacheSources = {}): DerivedCache {
  return loadDerivedCache(file, {
    agentOf: claudeSession,
    ...(typeof sources === 'string' ? { legacy: sources } : sources),
  });
}

test('saved links load at any age and name why a start cannot use them', () => {
  const compatibility = discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION);
  const scope = JSON.stringify(['/repo']);
  const cache = path.join(folder(), 'cache.json');
  const links = { savedAt: 1000, scope, compatibility, receiptStore: '1:2', references: [], children: [] };
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, links);
  const load = (file: string) => {
    const loaded = loadClaudeCache(file);
    return savedLinksRefusal(loaded.links, loaded.linksMalformed === true, scope, compatibility);
  };
  vi.useFakeTimers({ now: 1000 + 2 * 24 * 60 * 60 * 1000 });
  try {
    assert.equal(load(cache), null, 'a set older than a day was refused');
  } finally {
    vi.useRealTimers();
  }
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, { ...links, compatibility: 'older' });
  assert.equal(load(cache), 'incompatible');
  assert.equal(load(path.join(folder(), 'absent.json')), 'missing');
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, {
    ...links,
    scope: JSON.stringify(['/other']),
  });
  assert.equal(load(cache), 'scope');
});

test('the derived cache and spend source loaders pass the size of the file they read, and a save passes the size it wrote', () => {
  const root = folder();
  const cache = path.join(root, 'cache.json');
  // Each loader passes the sizes it read. A read gets the size of the file, not the length of its text.
  const sizes = (load: (read: (bytes: number) => void) => unknown) => {
    const read: number[] = [];
    load((bytes) => read.push(bytes));
    return read;
  };
  const written: (number | null)[] = [];
  const save = (label: string) =>
    saveDerivedCache(
      cache,
      [],
      [],
      [['/repo/carried.jsonl', { label, fullLabel: `${label} ☕` }]],
      undefined,
      undefined,
      [],
      claudeSession,
      undefined,
      [],
      [],
      undefined,
      (_dropped, bytes) => written.push(bytes),
    );
  save('café');
  save('café crème brûlée');
  const size = fs.statSync(cache).size;
  assert.notEqual(size, fs.readFileSync(cache, 'utf8').length, 'the saved cache holds no character of several bytes');
  assert.equal(written.length, 2);
  assert.equal(written[1], size, 'the save passed another size than the file it wrote');
  assert.deepEqual(
    sizes((read) => loadDerivedCache(cache, { agentOf: claudeSession, read })),
    [size],
    'the derived cache load passed another size or read count',
  );
  const absent = path.join(root, 'absent.json');
  assert.deepEqual(
    sizes((read) => loadDerivedCache(absent, { read })),
    [],
    'a missing cache passed a size',
  );
  const malformed = path.join(root, 'malformed.json');
  fs.writeFileSync(malformed, '{"titles": "é', 'utf8');
  assert.deepEqual(
    sizes((read) => loadDerivedCache(malformed, { read })),
    [Buffer.byteLength('{"titles": "é')],
    'a malformed cache did not pass its size once',
  );
  const sources = path.join(root, SAVED_SPEND_SOURCES_FILE);
  const set = JSON.stringify({
    version: SAVED_SPEND_SOURCES_VERSION,
    scope: 'é',
    compatibility: '☕',
    sources: [],
    files: [],
  });
  fs.writeFileSync(sources, set, 'utf8');
  assert.deepEqual(
    sizes((read) => loadSavedSpendSources(sources, read)),
    [Buffer.byteLength(set)],
    'the spend source load passed another size or read count',
  );
  assert.deepEqual(
    sizes((read) => loadSavedSpendSources(absent, read)),
    [],
    'a missing set passed a size',
  );
  fs.writeFileSync(sources, '{"sources": "é', 'utf8');
  assert.deepEqual(
    sizes((read) => loadSavedSpendSources(sources, read)),
    [Buffer.byteLength('{"sources": "é')],
    'a malformed set did not pass its size once',
  );
});

test('a derived cache load keeps the current file and passes its size once when the close of the file throws', () => {
  const root = folder();
  const cache = path.join(root, 'cache.json');
  saveDerivedCache(cache, [], []);
  const previous = path.join(root, 'previous.json');
  fs.writeFileSync(previous, JSON.stringify({ formatVersion: 1, metadataVersion: 0, titles: [] }), 'utf8');
  const size = fs.statSync(cache).size;
  assert.notEqual(size, fs.statSync(previous).size, 'the two candidates have one size');
  const realClose = fsBuiltin.closeSync;
  const close = vi.spyOn(fsBuiltin, 'closeSync').mockImplementation((descriptor) => {
    realClose(descriptor);
    throw Object.assign(new Error('close failed'), { code: 'ENOENT' });
  });
  const read: number[] = [];
  let loaded: DerivedCache;
  try {
    loaded = loadDerivedCache(cache, { previous, agentOf: claudeSession, read: (bytes) => read.push(bytes) });
  } finally {
    close.mockRestore();
  }
  assert.equal(loaded.reuse?.source, 'current', 'a close that threw lost the current file');
  assert.deepEqual(read, [size], 'the load did not pass the size of the current file once');
});

test('a derived cache save passes every argument of the write to its replacement', () => {
  const cache = path.join(folder(), 'cache.json');
  const calls: unknown[][] = [];
  saveDerivedCache(cache, [], [], [], (...args: unknown[]) => {
    calls.push(args);
    fs.renameSync(String(args[0]), String(args[1]));
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 3, 'the replacement got another number of arguments than the write passes');
  assert.match(String(calls[0][0]), /\.tmp$/);
  assert.deepEqual(calls[0].slice(1), [cache, undefined]);
  assert.ok(fs.existsSync(cache));
});

test('the derived cache keeps the saved discovery links and drops a malformed or oversized set', () => {
  const cache = path.join(folder(), 'cache.json');
  const child = '/repo/parent/subagents/agent-child.jsonl';
  const links = {
    savedAt: 1000,
    scope: JSON.stringify(['/repo']),
    compatibility: discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
    receiptStore: '1:2',
    references: [
      { kind: 'subagent' as const, parentSessionId: 'parent', sessionId: 'child', file: child, toolUseIds: ['tool'] },
      {
        kind: 'dispatch' as const,
        agent: 'codex' as const,
        parentSessionId: 'parent',
        sessionId: '0199a1b2-0000-7000-8000-000000000001',
        file: '/codex/rollout.jsonl',
        toolUseIds: ['call'],
        name: null,
        owned: true,
      },
    ],
    children: [
      {
        agent: 'claude' as const,
        file: child,
        sessionId: 'child',
        parentSessionId: 'parent',
        toolUseIds: ['tool'],
        childTranscript: true as const,
        agentRun: true as const,
        cwd: '/repo',
        size: 10,
        mtimeMs: 5,
        dev: '1',
        ino: '2',
      },
    ],
  };
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, links);
  assert.deepEqual(loadClaudeCache(cache).links, links, 'the saved links did not survive a restart');
  assert.equal(loadClaudeCache(cache).linksMalformed, undefined);
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, {
    ...links,
    children: [{ ...links.children[0], cwd: '' }],
  });
  assert.equal(loadClaudeCache(cache).links, undefined, 'a child row without a working directory kept the set');
  assert.equal(loadClaudeCache(cache).linksMalformed, true, 'a set that failed validation read as absent');
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, {
    ...links,
    references: Array.from({ length: MAX_SAVED_DISCOVERY_LINKS }, () => links.references[0]),
  });
  assert.equal(loadClaudeCache(cache).links, undefined, 'a link set over the limit was saved');
});

// A complete prompt scan travels with the revision it read and the prompt rules version. An unfinished scan, a scan with
// an unresolved command, a scan of another rules version and a file written before saved scans existed load none.
test('the derived cache keeps complete prompt scans of the current rules version and only those', () => {
  const cache = path.join(folder(), 'cache.json');
  const source = (mtimeMs: number) => ({ size: 400, mtimeMs, dev: '7', ino: '9' });
  const found = { bytes: 120, found: true, complete: true, source: source(5) };
  const noPrompt = { bytes: 400, found: false, complete: true, source: source(6) };
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, undefined, [
    ['/repo/found.jsonl', found],
    ['/repo/silent.jsonl', noPrompt],
    ['/repo/unfinished.jsonl', { bytes: 100, found: false, complete: false, source: source(7) }],
    ['/repo/short.jsonl', { bytes: 100, found: false, complete: true, source: source(8) }],
    [
      '/repo/command.jsonl',
      { bytes: 400, found: false, complete: true, source: source(9), command: { withdrawn: false } as never },
    ],
    [
      '/repo/unidentified.jsonl',
      { bytes: 120, found: true, complete: true, source: { size: 400, mtimeMs: 10 } as never },
    ],
  ]);
  assert.deepEqual(
    [...(loadClaudeCache(cache).promptScans ?? [])].sort(([a], [b]) => a.localeCompare(b)),
    [
      ['/repo/found.jsonl', found],
      ['/repo/silent.jsonl', noPrompt],
    ],
    'a complete scan was lost, or a scan that is not complete and identified was saved',
  );

  const stored = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.equal(stored.promptScans.rulesVersion, PROMPT_SCAN_RULES_VERSION);
  fs.writeFileSync(
    cache,
    JSON.stringify({ ...stored, promptScans: { ...stored.promptScans, rulesVersion: PROMPT_SCAN_RULES_VERSION + 1 } }),
  );
  assert.equal(loadClaudeCache(cache).promptScans?.size, 0, 'scans of another rules version were loaded');
  fs.writeFileSync(cache, JSON.stringify({ ...stored, promptScans: { ...stored.promptScans, rulesVersion: 1 } }));
  assert.equal(loadClaudeCache(cache).promptScans?.size, 0, 'scans that miss attachment-only prompts were loaded');

  // A file that a build without saved scans wrote has no scan field. It loads its other content and no scan.
  const { promptScans: _promptScans, ...older } = stored;
  fs.writeFileSync(cache, JSON.stringify({ ...older, titles: [] }));
  const loaded = loadClaudeCache(cache);
  assert.equal(loaded.reuse?.reason, 'reused', 'the older cache file was not reused');
  assert.equal(loaded.promptScans?.size, 0, 'an older cache file loaded a scan');
});

// A typed prompt with a record id opens a command, and the model's answer confirms it. The complete scan then holds the
// found prompt beside that command, and the derived cache saves the found prompt without the command.
test('the derived cache saves the found prompt scan of a transcript whose typed prompt the model answered', () => {
  const directory = folder();
  const transcript = path.join(directory, 'answered.jsonl');
  const at = '2026-11-07T10:00:00.000Z';
  fs.writeFileSync(
    transcript,
    [
      { type: 'user', uuid: 'prompt', timestamp: at, message: { role: 'user', content: 'actual task' } },
      {
        type: 'assistant',
        uuid: 'answer',
        parentUuid: 'prompt',
        timestamp: at,
        message: { model: 'claude-test', role: 'assistant', content: [{ type: 'text', text: 'done' }] },
      },
    ]
      .map((row) => JSON.stringify(row) + '\n')
      .join(''),
  );
  const source = revisionOf(fs.statSync(transcript, { bigint: true }));
  const scan = { ...scanForHumanPrompt(transcript, source.size), source };
  assert.equal(scan.found, true, 'the fixture scan found no prompt');
  assert.ok(scan.command, 'the fixture scan holds no command, so it does not reach the save rule under test');
  const cache = path.join(directory, 'cache.json');
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, undefined, [[transcript, scan]]);
  assert.deepEqual(
    loadClaudeCache(cache).promptScans?.get(transcript),
    { bytes: scan.bytes, found: true, complete: true, source },
    'the found scan of an answered prompt was not saved',
  );
});

function promptRules(source: string): { hash: string; reached: Map<string, ts.Statement[]> } {
  const file = ts.createSourceFile('transcript.ts', source);
  const declarations = new Map<string, ts.Statement[]>();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name)
      declarations.set(statement.name.text, [...(declarations.get(statement.name.text) ?? []), statement]);
    else if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name)) declarations.set(declaration.name.text, [statement]);
  }
  const reached = new Set<string>();
  const queue = ['humanPromptScanSteps', 'scanPromptLines', 'promptScanLists'];
  while (queue.length) {
    const name = queue.shift()!;
    if (reached.has(name) || !declarations.has(name)) continue;
    reached.add(name);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && declarations.has(node.text)) queue.push(node.text);
      node.forEachChild(visit);
    };
    for (const statement of declarations.get(name)!) statement.forEachChild(visit);
  }
  const hash = crypto
    .createHash('sha256')
    .update(
      [...reached]
        .sort()
        .flatMap((name) => declarations.get(name)!.map((node) => ts.printNode(node)))
        .join('\n'),
    )
    .digest('hex')
    .slice(0, 16);
  return { hash, reached: new Map([...reached].map((name) => [name, declarations.get(name)!])) };
}

// A saved scan keeps its answer until its file changes, so a change to any declaration that decides the answer must bump
// the rules version. The hash covers every top-level declaration of transcript.ts that the scan reaches, without comments.
test('the prompt scan rules version moves with the source of the prompt rules', () => {
  const source = fs.readFileSync(path.join(__dirname, 'transcript.ts'), 'utf8');
  const { hash, reached } = promptRules(source);
  const userRecord = "const typed = o.type === 'user' ?";
  assert.equal(source.split(userRecord).length, 2);
  const marked = source.replace(userRecord, userRecord.replace("'user'", "'\\uFEFFuser'"));
  assert.notEqual(promptRules(marked).hash, hash, 'the hash misses a byte-order mark at the start of a literal');
  const cacheSource = fs.readFileSync(path.join(__dirname, 'derivedcache.ts'), 'utf8');
  const recorded = /\/\/ Prompt rules hash at version (\d+): ([0-9a-f]{16})\./.exec(cacheSource);
  assert.ok(recorded, 'derivedcache.ts records no prompt rules hash beside PROMPT_SCAN_RULES_VERSION');
  assert.ok(
    Number(recorded[1]) === PROMPT_SCAN_RULES_VERSION && recorded[2] === hash,
    `The prompt rules in transcript.ts changed. Bump PROMPT_SCAN_RULES_VERSION in derivedcache.ts to ${
      PROMPT_SCAN_RULES_VERSION + 1
    } and record "// Prompt rules hash at version ${PROMPT_SCAN_RULES_VERSION + 1}: ${hash}." beside it.`,
  );
  const comment = cacheSource.slice(cacheSource.lastIndexOf('\n\n', recorded.index), recorded.index);
  const unnamed = [...reached]
    .filter(([name, declared]) => declared.some(ts.isFunctionDeclaration) && !comment.includes(`\`${name}\``))
    .map(([name]) => name);
  assert.deepEqual(unnamed, [], 'the comment on PROMPT_SCAN_RULES_VERSION does not name every prompt rule function');
});

test('the derived cache keeps the saved prompt scans of the most recently modified files up to its limit', () => {
  const cache = path.join(folder(), 'cache.json');
  const scans = Array.from({ length: MAX_SAVED_PROMPT_SCANS + 2 }, (_, index) => [
    `/repo/${index}.jsonl`,
    { bytes: 1, found: true, complete: true, source: { size: 10, mtimeMs: index, dev: 1, ino: index + 1 } },
  ]) as [
    string,
    {
      bytes: number;
      found: boolean;
      complete: boolean;
      source: { size: number; mtimeMs: number; dev: number; ino: number };
    },
  ][];
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, undefined, scans);
  const kept = loadClaudeCache(cache).promptScans!;
  assert.equal(kept.size, MAX_SAVED_PROMPT_SCANS);
  assert.equal(kept.has('/repo/0.jsonl') || kept.has('/repo/1.jsonl'), false, 'an oldest scan was kept past the limit');
  assert.equal(kept.has(`/repo/${MAX_SAVED_PROMPT_SCANS + 1}.jsonl`), true, 'the newest scan was dropped');
});

test('durable prefix validation rejects inconsistent stamps offsets framing and oversized evidence', async () => {
  const directory = folder();
  const file = path.join(directory, 'source.jsonl');
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(
    file,
    Array.from({ length: 100 }, () => '{"type":"ignored","text":"' + 'x'.repeat(1024) + '"}\n').join(''),
  );
  const parent = { file, sessionId: 'parent' };
  const first = await scanClaudeRelationshipQuantum(parent, undefined);
  // A same-size change starts a whole-prefix comparison.
  const touched = new Date(first.cursor.revision.mtimeMs + 2000);
  fs.utimesSync(file, touched, touched);
  const pending = await scanClaudeRelationshipQuantum(parent, first.cursor, 32768);
  assert.ok(pending.cursor.evidence?.validation);
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'claude',
    sourceGeneration: 1,
    sequence: 2,
    ...pending.cursor.revision,
    sessionId: 'parent',
    childTranscript: false,
    references: [],
    complete: false,
    relationshipComplete: false,
    claudeCursor: pending.cursor,
  };
  saveClaudeCache(cache, [], [[file, entry]]);
  assert.deepEqual(
    loadClaudeCache(cache).claudeChildReferences.get(normalizeFsPath(file))?.claudeCursor,
    pending.cursor,
  );
  const saved = fs.readFileSync(cache, 'utf8');
  const corruptions = [
    (cursor: typeof pending.cursor) => {
      cursor.evidence!.validation!.required++;
    },
    (cursor: typeof pending.cursor) => {
      cursor.evidence!.provisional.size++;
    },
    (cursor: typeof pending.cursor) => {
      cursor.evidence!.accepted!.ctimeNs = 'invalid';
    },
    (cursor: typeof pending.cursor) => {
      cursor.evidence!.tail += 'AAAA';
    },
    (cursor: typeof pending.cursor) => {
      cursor.evidence!.validation!.digest.offset = cursor.offset + 1;
    },
    (cursor: typeof pending.cursor) => {
      (cursor.evidence as unknown as Record<string, unknown>).extra = 'x'.repeat(16384);
    },
  ];
  for (const corrupt of corruptions) {
    const data = JSON.parse(saved);
    corrupt(data.claudeChildReferences[0].entry.claudeCursor);
    fs.writeFileSync(cache, JSON.stringify(data));
    assert.equal(loadClaudeCache(cache).claudeChildReferences.size, 0);
  }
  const limited = limitCodexDispatchCursors(
    [
      [
        file,
        {
          ...entry,
          claudeCursor: first.cursor,
          complete: true,
          relationshipComplete: true,
          validatedRevision: first.cursor.revision,
        },
      ],
    ],
    0,
  )[0][1];
  assert.equal(limited.complete, true);
  assert.equal(limited.relationshipComplete, true);
  assert.equal(limited.claudeCursor, undefined);
  assert.deepEqual(limited.evidence, first.cursor.evidence);
  assert.deepEqual(limited.validatedRevision, first.cursor.revision);
});

test('partial empty and positive metadata remains eligible and exhaustion survives restart', () => {
  const file = path.join(folder(), 'cache.json');
  for (const stats of [null, { ...title.stats!, turns: [] }]) {
    const entry = {
      ...title,
      sourceIdentity: { dev: '0', ino: '56576470320201115' },
      stats,
      outcome: null,
      starts: { starts: [], whole: false },
    };
    const partial = withMetadataCoverage(entry, { whole: false, windowBytes: 16 * 1024 * 1024 });
    assert.deepEqual(railEnrichmentNeeds(partial, partial), { starts: false, metadata: false, recovery: true });
    const earlier = { ...partial, metadataWindow: { ...partial.metadataWindow!, exhausted: true } };
    const limited = {
      ...partial,
      metadataWindow: { ...earlier.metadataWindow, exhaustedRule: METADATA_EXHAUSTED_RULE },
    };
    saveClaudeCache(file, [
      ['session.jsonl', limited],
      ['earlier.jsonl', earlier],
    ]);
    const loaded = loadClaudeCache(file).titles.get('session.jsonl')!;
    assert.deepEqual(loaded.sourceIdentity, entry.sourceIdentity, 'cache reload lost exact filesystem identity');
    assert.equal(railEnrichmentNeeds(loaded, loaded), null);
    assert.equal(derivedTitleNeedsRailFacts(loaded), false);
    const reopened = loadClaudeCache(file).titles.get('earlier.jsonl')!;
    assert.equal(
      railEnrichmentNeeds(reopened, reopened)?.recovery,
      true,
      'an entry exhausted under the earlier rule stayed closed',
    );
    assert.equal(derivedTitleNeedsRailFacts(reopened), true);
    assert.equal(loaded.expandedStatsRead, undefined);
    assert.equal(
      railEnrichmentNeeds(
        enrichDerivedTitleEntry(loaded, {
          turns: [],
          compactions: [],
          readBytes: 1,
          turnLimitReached: false,
        }),
        loaded,
      )?.recovery,
      true,
    );
    const read = { turns: [], compactions: [], readBytes: 1, turnLimitReached: false };
    assert.deepEqual(
      enrichDerivedTitleEntry(loaded, read).metadataWindow,
      { whole: false, windowBytes: 16 * 1024 * 1024, exhausted: false },
      'an accepted read cleared the exhaustion and kept its rule',
    );
  }
});

test('partial negative coverage retains held facts and detected replacement releases them', () => {
  const grown = { ...title, stats: null, size: title.size + 1, sourceIdentity: { dev: 1, ino: 1 } };
  const previous = { ...title, sourceIdentity: { dev: 1, ino: 1 } };
  const partial = carryDerivedTitleFacts(previous, withMetadataCoverage(grown, { whole: false, windowBytes: 16 }));
  assert.ok(partial.heldStats);
  const complete = carryDerivedTitleFacts(partial, withMetadataCoverage(grown, { whole: true, windowBytes: 16 }));
  assert.equal(complete.heldStats, undefined);
  const replaced = carryDerivedTitleFacts(partial, { ...grown, sourceIdentity: { dev: 1, ino: 2 } });
  assert.equal(replaced.heldStats, undefined);
});

test('reference cache retains a stable subset above its file cap', () => {
  const file = path.join(folder(), 'reference-cap.json');
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'claude',
    complete: true,
    mtimeMs: 1,
    size: 2,
    dev: 3,
    ino: 4,
    sessionId: 'parent',
    childTranscript: false,
    references: [],
  };
  const rows: Array<[string, ClaudeChildReferenceCacheEntry]> = Array.from(
    { length: MAX_CLAUDE_CHILD_REFERENCE_FILES + 1 },
    (_unused, index) => [`/parent-${String(index).padStart(5, '0')}.jsonl`, entry],
  );
  const discovery = {
    compatibility: discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    parents: [],
    catalog: [],
    repositoryRoots: [],
    completed: [rows.at(-1)![0]],
    position: 0,
    sequence: 1,
  };
  saveClaudeCache(file, [], rows, [], undefined, discovery);
  assert.equal(
    JSON.parse(fs.readFileSync(file, 'utf8')).discovery,
    undefined,
    'evicted relationships persisted dependent scheduling',
  );
  assert.equal(loadClaudeCache(file).discovery, undefined, 'evicted relationships retained dependent scheduling');
  const restored = loadClaudeCache(file).claudeChildReferences;
  assert.equal(restored.size, MAX_CLAUDE_CHILD_REFERENCE_FILES);
  assert.ok(restored.has(rows[0][0]));
  assert.ok(!restored.has(rows.at(-1)![0]));
});

test('cursor byte budget preserves unfinished progress and complete parent references', () => {
  const cursor = { candidates: [], seenBloom: 'x'.repeat(200) } as unknown as NonNullable<
    ClaudeChildReferenceCacheEntry['cursor']
  >;
  const entry = (sessionId: string, complete: boolean): ClaudeChildReferenceCacheEntry => ({
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'codex',
    complete,
    cursor,
    mtimeMs: 1,
    size: 2,
    dev: 3,
    ino: 4,
    sessionId,
    childTranscript: false,
    references: [],
  });
  const partial = entry('partial', false);
  const complete = entry('complete', true);
  const budget = Buffer.byteLength(JSON.stringify(cursor));
  const limited = new Map(
    limitCodexDispatchCursors(
      [
        ['partial', partial],
        ['complete', complete],
      ],
      budget,
    ),
  );
  assert.equal(limited.get('partial')?.cursor, cursor);
  assert.equal(limited.get('complete')?.cursor, undefined);
  const evicted = new Map(limitCodexDispatchCursors([['partial', partial]], budget - 1));
  assert.equal(evicted.get('partial')?.cursor, undefined);
  assert.equal(evicted.get('partial')?.complete, false);
});
import {
  CodexMetaCache,
  codexSessionFiles,
  readCodexSessionMeta,
  readCodexSessionActivity,
  scanCodexDispatchReferences,
  staleMetas,
} from './codex.ts';
import type { CodexSessionMeta } from './codex.ts';
import {
  CODEX_META_VERSION,
  CODEX_OPENINGS_FILE_IO,
  CODEX_OPENINGS_LOCK_STALE_MS,
  CODEX_OPENINGS_RETRY_MS,
  CodexOpeningsWriter,
  codexOpeningsAtStartup,
  loadCodexOpenings,
  saveCodexOpenings,
  takeCodexOpeningsLock,
} from './codexopenings.ts';
import { spawn } from 'node:child_process';
import type { AgentRunScan, SessionRead, SessionStatFacts, TurnOutcome } from './transcript.ts';
import { readSessionMeta, scanForAgentRun, readSession, sessionStatFactsOf } from './transcript.ts';
import {
  bedrockAstraRecords,
  runningSdkTranscript,
  powershellDispatchExecution,
  advisorProbeRecords,
  advisorIteration,
  advisorResponseRecords,
  PER_PASS_ITERATIONS,
  MIXED_PASS_ITERATIONS,
} from './turnfixtures.ts';
import { estimateCost } from './pricing.ts';
import { averageContextPerRequest, sessionStatsFromFacts } from './turncard.ts';
import { railCacheMarkOf, railCachesOf } from './turnrail.ts';
import { railBuckets } from './view/rail.ts';

const folder = () => tempDir('derived-cache-');

const codexMeta: CodexSessionMeta = {
  sessionId: 'session',
  cwd: 'c:\\repo',
  modelProvider: 'openai',
  launchSource: 'vscode',
  openedAt: 1,
  startedAt: 1,
  replayBoundaryAt: 1,
  threadSource: 'user',
  parentThreadId: null,
  agentPath: null,
  subagentKind: null,
  hasSubagentSource: false,
};

const outcome: TurnOutcome = { finished: true, error: false, interrupted: false, endedAt: 42 };
const stats: SessionStatFacts = {
  turns: [
    {
      startedAt: 10,
      endedAt: 20,
      finished: true,
      error: false,
      model: 'claude-opus-5',
      provider: null,
      usage: { input: 100, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 20, output: 10, thinking: 0 },
      contextTokens: 120,
      contextWindow: 1_000_000,
      contextRequest: {
        at: 20,
        lifetime: '1h',
        inferenceClass: 'global',
        serviceTier: 'standard',
        readBack: true,
        outputTokens: 40,
      },
      childSpendPartial: false,
    },
  ],
  compactions: [],
};
type StatTurn = SessionStatFacts['turns'][number];
const contextLabel = (entry: DerivedTitleEntry) =>
  sessionStatsFromFacts(derivedTitleStats(entry)).find((chip) => chip.metric === 'context')?.compactLabel;
const title: DerivedTitleEntry = {
  mtimeMs: 10,
  size: 20,
  label: 'A session',
  fullLabel: 'A session',
  activityMs: 30,
  agentRun: false,
  outcome,
  stats,
  starts: { starts: [10], whole: true },
  foldedLabel: 'a session',
};

test('observed Codex turn effort survives metadata and a derived-cache reload', () => {
  const source = path.join(folder(), 'effort.jsonl');
  const cache = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    source,
    [
      { type: 'session_meta', payload: { id: 'effort' } },
      { type: 'event_msg', timestamp: '2026-01-01T00:00:01Z', payload: { type: 'task_started', turn_id: 'turn' } },
      { type: 'event_msg', timestamp: '2026-01-01T00:00:01Z', payload: { type: 'user_message', message: 'work' } },
      {
        type: 'turn_context',
        timestamp: '2026-01-01T00:00:02Z',
        payload: { turn_id: 'turn', model: 'gpt-6.1-sol', effort: 'low' },
      },
      { type: 'event_msg', timestamp: '2026-01-01T00:00:03Z', payload: { type: 'task_complete', turn_id: 'turn' } },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const facts = readCodexSessionActivity(source, 256 * 1024, {
    sessionId: 'effort',
    meta: readCodexSessionMeta(source),
  }).stats!;
  assert.equal(facts.turns[0].effort, 'low');
  saveClaudeCache(cache, [[source, { ...title, stats: facts }]]);
  assert.equal(loadClaudeCache(cache).titles.get(source)!.stats!.turns[0].effort, 'low');
  for (const effort of [null, undefined, 7, '']) {
    saveClaudeCache(cache, [
      [source, { ...title, stats: { ...facts, turns: [{ ...facts.turns[0], effort } as any] } }],
    ]);
    const restored = loadClaudeCache(cache).titles.get(source);
    if (effort === null || effort === undefined) assert.ok(restored);
    else assert.equal(restored, undefined);
  }
});

test('per-pass pricing survives a derived-cache reload with both bands and request input averages', () => {
  const directory = folder();
  const source = path.join(directory, 'session.jsonl');
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(
    source,
    [advisorProbeRecords()[0], ...advisorResponseRecords({ iterations: MIXED_PASS_ITERATIONS, thinking: 3 })]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const facts = sessionStatFactsOf(readSession(source, 's'));
  assert.ok(facts);
  saveClaudeCache(cache, [[source, { ...title, stats: facts }]]);
  const restored = loadClaudeCache(cache).titles.get(source)!.stats!.turns[0];
  assert.ok(Math.abs(estimateCost(restored.usage, restored.model)! - 0.0600315) < 1e-12);
  assert.equal(averageContextPerRequest(restored.usage), 200001);
  assert.deepEqual(restored.usage, facts.turns[0].usage);
});

test.each([
  ['claude-fable-5-2', 12.2],
  ['claude-opus-5-6', 6.2],
  ['claude-sonnet-5-6', 3.1],
])('a %s session restored from saved facts at the current generations reports a cost', (model, dollars) => {
  const file = path.join(folder(), 'cache.json');
  const [turn] = stats.turns;
  const facts: SessionStatFacts = {
    ...stats,
    turns: [
      {
        ...turn,
        model,
        usage: { ...turn.usage, requests: 2, input: 1_000_000, cacheRead: 1_000_000, output: 100_000 },
      },
    ],
  };
  saveClaudeCache(file, [['/priced.jsonl', { ...title, stats: facts }]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).metadataGenerations, METADATA_GENERATIONS);
  const chips = sessionStatsFromFacts(derivedTitleStats(loadClaudeCache(file).titles.get('/priced.jsonl')!));
  const cost = chips.find((chip) => chip.metric === 'cost');
  assert.ok(cost?.dollars !== undefined && Math.abs(cost.dollars - dollars) < 1e-9, `restored cost: ${cost?.dollars}`);
  assert.ok(!cost?.partial, `a ${model} turn left part of its restored usage unpriced`);
});

test('prior derived generations drop saved figures and carry valid names for bounded rereading', () => {
  for (const version of [35, 36, 60]) {
    const file = path.join(folder(), 'cache.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        version,
        codexMetaVersion: CODEX_META_VERSION,
        codexMetas: [{ file: '/empty.jsonl', meta: codexMeta }],
        titles: [
          { file: '/empty.jsonl', entry: { ...title, label: '', fullLabel: '', foldedLabel: '' } },
          { file: '/named.jsonl', entry: title },
        ],
      }),
    );
    const loaded = loadClaudeCache(file);
    assert.equal(loaded.titles.size, 0);
    assert.ok(!loaded.carriedNames.has('/empty.jsonl'));
    assert.equal(loaded.carriedNames.get('/named.jsonl')?.label, title.label);
    assert.deepEqual(loaded.codexMetas.get('/empty.jsonl'), codexMeta);
  }
});

// Version 46 saved Claude turn usage with no request band, so its Haiku 5.5 totals cannot be priced.
test('a derived cache saved before Claude request bands rereads its Haiku 5.5 usage', () => {
  const file = path.join(folder(), 'cache.json');
  const [turn] = stats.turns;
  const haiku = {
    ...title,
    stats: {
      ...stats,
      turns: [
        {
          ...turn,
          model: 'claude-haiku-5-5',
          usage: { ...turn.usage, requests: 2, input: 10_001, cacheRead: 140_000 },
        },
      ],
    },
  };
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 46,
      codexMetaVersion: CODEX_META_VERSION,
      titles: [{ file: '/haiku.jsonl', entry: haiku }],
    }),
  );
  const loaded = loadClaudeCache(file);
  assert.equal(loaded.titles.size, 0, 'a turn total saved without its request bands was read');
  assert.equal(loaded.carriedNames.get('/haiku.jsonl')?.label, title.label);
});

// Only Haiku 5.5 requests carry a band, so a turn that also holds a Sonnet request has a total no band covers.
test('a turn of Haiku 5.5 and Sonnet requests survives a save and reload of the derived cache', async () => {
  const { readSession, sessionStatFactsOf } = await import('./transcript.ts');
  const directory = folder();
  const source = path.join(directory, 'mixed.jsonl');
  const cache = path.join(directory, 'cache.json');
  const at = (second: number) => new Date(Date.UTC(2026, 9, 7, 12, 0, second)).toISOString();
  const request = (second: number, model: string, stop: string) => ({
    type: 'assistant',
    timestamp: at(second),
    message: {
      role: 'assistant',
      id: `m${second}`,
      model,
      stop_reason: stop,
      content: [{ type: 'text', text: `step ${second}` }],
      usage: { input_tokens: 50_000, output_tokens: 1_000 },
    },
  });
  const records = [
    { type: 'user', promptId: 'p1', timestamp: at(0), message: { role: 'user', content: 'Summarize the logs' } },
    request(1, 'claude-haiku-5-5', 'tool_use'),
    request(2, 'claude-sonnet-5-5', 'end_turn'),
  ];
  fs.writeFileSync(source, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const stats = sessionStatFactsOf(readSession(source, 'mixed'));
  assert.equal(stats?.turns[0].usage.requests, 2);
  assert.equal(stats?.turns[0].usage.input, 100_000);
  const entry: DerivedTitleEntry = { ...title, stats };
  saveClaudeCache(cache, [[source, entry]]);
  assert.deepEqual(loadClaudeCache(cache).titles.get(source), entry, 'the saved mixed-model turn was rejected');
});

test('a full parse fills missing derived facts without replacing facts already cached', () => {
  const read = {
    turns: [
      {
        startedAt: 10,
        endedAt: 20,
        model: 'claude-opus-5',
        provider: null,
        usage: stats.turns[0].usage,
        contextTokens: 120,
        contextWindow: 1_000_000,
        contextRequest: stats.turns[0].contextRequest,
        agents: [],
        finished: true,
        error: null,
        interrupted: false,
      },
    ],
    compactions: [],
    readBytes: 1,
    turnLimitReached: false,
  } as unknown as SessionRead;
  const missing = { ...title, stats: null, outcome: null };
  const enriched = enrichDerivedTitleEntry(missing, read);
  assert.deepEqual(enriched.stats, stats);
  assert.deepEqual(enriched.outcome, { ...outcome, startedAt: 10, endedAt: 20 });
  assert.equal(enrichDerivedTitleEntry(title, read), title);
});

test('complete persisted rail facts suppress another discovery pass', () => {
  assert.equal(derivedTitleNeedsRailFacts(title), false);
  assert.equal(derivedTitleNeedsRailFacts({ ...title, stats: null }), true);
  assert.equal(derivedTitleNeedsRailFacts({ ...title, outcome: null }), true);
  assert.equal(derivedTitleNeedsRailFacts({ ...title, starts: undefined }), true);
  assert.equal(derivedTitleNeedsRailFacts({ ...title, foldedLabel: undefined }), true);
  assert.equal(
    derivedTitleNeedsRailFacts({ ...title, stats: null, expandedStatsRead: true }),
    false,
    'a completed expanded read with no parsed turn remained eligible for every refresh',
  );
});

test('a later cache entry checkpoints even when the first render changed nothing', () => {
  const checkpoint = new DerivedCacheCheckpointState(1_000);
  const delayAt = (now: number) => checkpoint.nextDelay(now, 30_000, 12_000);
  assert.equal(delayAt(1_000), null);

  checkpoint.markChanged(true);
  assert.equal(delayAt(1_001), 0, 'an urgent change waits behind the ordinary interval');
  checkpoint.markSaved(1_001);
  assert.equal(delayAt(1_001), null);

  checkpoint.markChanged();
  assert.equal(delayAt(2_001), 29_000, 'an ordinary revision update bypassed the checkpoint interval');
  assert.equal(delayAt(31_001), 0);
  const ordinaryDelayAfterRollback = delayAt(1_000);

  checkpoint.markChanged('limited');
  checkpoint.markChanged();
  assert.deepEqual(
    { ordinary: ordinaryDelayAfterRollback, limited: delayAt(1_000) },
    { ordinary: 30_000, limited: 12_000 },
    'a backward clock change extended the checkpoint intervals',
  );
  assert.equal(delayAt(2_001), 11_000, 'a plain mark hides the earlier limited save');
  assert.equal(delayAt(13_001), 0, 'a limited save waits past its due time');
  assert.equal(delayAt(13_002), 0);

  checkpoint.markChanged(true);
  checkpoint.markChanged('limited');
  assert.equal(delayAt(2_001), 0, 'a limited mark delays an urgent save');
  checkpoint.markSaved(2_001);
  assert.equal(delayAt(2_001), null);
  checkpoint.markChanged();
  assert.equal(delayAt(2_001), 30_000, 'a saved limited mark shortens the next plain save');
});

test('generation 61 discards mixed-tier normal and held context facts and persists inferred lifetime', () => {
  const directory = folder();
  const source = path.join(directory, 'advisor.jsonl');
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(
    source,
    [advisorProbeRecords()[0], ...advisorResponseRecords({ iterations: PER_PASS_ITERATIONS })]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const fresh = sessionStatFactsOf(readSession(source, 'advisor-probe'))!;
  assert.equal(fresh.turns[0].contextRequest?.lifetime, '1h');
  const stale = {
    ...fresh,
    turns: fresh.turns.map((turn) => ({ ...turn, contextRequest: { ...turn.contextRequest!, lifetime: null } })),
  };
  fs.writeFileSync(
    cache,
    JSON.stringify({
      version: 61,
      codexMetas: [],
      titles: [
        { file: source, entry: { ...title, stats: stale } },
        { file: '/held.jsonl', entry: { ...title, stats: null, heldStats: stale } },
      ],
    }),
  );
  const loaded = loadClaudeCache(cache);
  assert.equal(loaded.titles.size, 0);
  assert.equal(loaded.reuse?.reason, 'generation-mismatch');
  saveClaudeCache(cache, [
    [source, { ...title, stats: fresh }],
    ['/held.jsonl', { ...title, stats: null, heldStats: fresh }],
  ]);
  for (let refresh = 0; refresh < 3; refresh++) {
    const restored = loadClaudeCache(cache).titles;
    assert.equal(restored.get(source)?.stats?.turns[0].contextRequest?.lifetime, '1h');
    assert.equal(restored.get('/held.jsonl')?.heldStats?.turns[0].contextRequest?.lifetime, '1h');
  }
});

test('derived cache round trips positive metadata and outcome facts', () => {
  const file = path.join(folder(), 'nested', 'cache.json');
  saveClaudeCache(file, [['/session.jsonl', title]]);
  const loaded = loadClaudeCache(file);
  assert.deepEqual(loaded.titles.get('/session.jsonl'), title);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /status/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['cache.json']);
});

test('derived outcomes retain task classification and reject malformed completion evidence', () => {
  const file = path.join(folder(), 'tasks.json');
  const completion = {
    taskId: 'command-task',
    toolId: 'bash-call',
    status: 'completed',
    closedAt: 42,
    kind: 'command' as const,
  };
  const entry = { ...title, outcome: { ...outcome, taskCompletions: [completion] } };
  saveClaudeCache(file, [['/session.jsonl', entry]]);
  assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl')?.outcome?.taskCompletions, [completion]);
  const previous = JSON.parse(fs.readFileSync(file, 'utf8'));
  previous.metadataGenerations.claude = 71;
  previous.titles[0].entry.outcome = { ...outcome, closedChildren: [{ id: 'command-task', closedAt: 42 }] };
  fs.writeFileSync(file, JSON.stringify(previous));
  assert.equal(loadDerivedCache(file).titles.size, 0);
  for (const invalid of [
    { ...completion, kind: 'other' },
    { ...completion, taskId: 1 },
    { ...completion, taskId: null },
    { ...completion, ambiguous: true },
    { ...completion, closedAt: null },
  ]) {
    saveClaudeCache(file, [
      ['/session.jsonl', { ...entry, outcome: { ...outcome, taskCompletions: [invalid] } } as any],
    ]);
    assert.equal(loadDerivedCache(file).titles.get('/session.jsonl'), undefined);
  }
});

// Earlier cache versions discard outcomes, including stored child state.
// Current-version outcomes preserve open children without requiring a closed-child list.
// A missing closed-child list has the same meaning as an empty list.
test('a derived cache from an earlier version keeps no outcome that predates the closed children', () => {
  const file = path.join(folder(), 'cache.json');
  const open = { ...title, outcome: { ...outcome, openChildren: ['x1'] } };
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION - 1,
      codexMetas: [],
      titles: [{ file: '/open.jsonl', entry: open }],
    }),
  );
  assert.equal(loadClaudeCache(file).titles.size, 0, 'a cache written before this version was read');
  // Current-version outcomes retain open children through a save and reload.
  // Stored child state remains available for carried subagents.
  saveClaudeCache(file, [
    ['/open.jsonl', open],
    ['/quiet.jsonl', title],
  ]);
  const again = loadClaudeCache(file);
  assert.deepEqual(again.titles.get('/open.jsonl'), open);
  assert.deepEqual(again.titles.get('/quiet.jsonl'), title);
});

// A version bump drops every stored fact, and only a well-formed name survives it. The name
// then waits in the file until a title for the same session is stored.
test('a derived cache from an earlier version carries only well-formed names', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION - 1,
      titles: [
        { file: '/named.jsonl', entry: { ...title, label: 'Named', fullLabel: 'Named in full' } },
        { file: '/empty.jsonl', entry: { ...title, label: '' } },
        { file: '/numbered.jsonl', entry: { ...title, fullLabel: 7 } },
        { file: '/unlabelled.jsonl', entry: { ...title, label: undefined } },
        { file: '/bare.jsonl' },
        { file: '', entry: title },
        { file: 3, entry: title },
        'row',
      ],
      carriedNames: [
        { file: '/older.jsonl', label: 'Older', fullLabel: 'Older in full' },
        { file: '/blank.jsonl', label: '', fullLabel: 'Blank' },
      ],
    }),
  );
  const loaded = loadClaudeCache(file);
  assert.equal(loaded.titles.size, 0, 'a cache written before this version was read');
  assert.deepEqual(
    loaded.carriedNames,
    new Map([
      ['/older.jsonl', { label: 'Older', fullLabel: 'Older in full' }],
      ['/named.jsonl', { label: 'Named', fullLabel: 'Named in full' }],
    ]),
    'a malformed row carried a name, or a well-formed one was lost',
  );

  saveClaudeCache(file, [], [], loaded.carriedNames);
  const unread = loadClaudeCache(file);
  assert.deepEqual(unread.carriedNames, loaded.carriedNames, 'saving before a session read lost its carried name');
  assert.equal(unread.titles.size, 0);

  saveClaudeCache(file, [['/older.jsonl', title]], [], unread.carriedNames);
  const again = loadClaudeCache(file);
  assert.deepEqual(again.titles.get('/older.jsonl'), title);
  assert.deepEqual(
    again.carriedNames,
    new Map([['/named.jsonl', { label: 'Named', fullLabel: 'Named in full' }]]),
    'a carried name outlived the title stored for its session, or an unread one was lost',
  );
});

test('derived cache round trips completed Claude child-reference facts including negative results', () => {
  const file = path.join(folder(), 'cache.json');
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    mtimeMs: 10,
    size: 20,
    dev: 1,
    ino: 2,
    sessionId: 'parent',
    childTranscript: false,
    references: [
      {
        kind: 'subagent',
        parentSessionId: 'parent',
        sessionId: 'child',
        file: '/agent-child.jsonl',
        toolUseIds: ['launch'],
      },
      {
        kind: 'dispatch',
        agent: 'claude',
        parentSessionId: 'parent',
        sessionId: '4f4bf298',
        file: null,
        toolUseIds: ['dispatch'],
        name: 'Review branch',
        owned: false,
      },
    ],
  };
  const negative = { ...entry, sessionId: 'quiet', references: [] };
  saveClaudeCache(
    file,
    [],
    [
      ['C:\\Parent.jsonl', entry],
      ['/quiet.jsonl', negative],
    ],
  );
  const loaded = loadClaudeCache(file).claudeChildReferences;
  assert.deepEqual(loaded.get('c:/parent.jsonl'), entry);
  assert.deepEqual(loaded.get('/quiet.jsonl'), negative);

  // A dispatch reference without an explicit owned value requires a parent rescan.
  // Missing ownership must not classify the dispatch as unowned.
  const { owned: _owned, ...unmarked } = entry.references[1] as { owned: boolean };
  saveClaudeCache(file, [], [['/parent.jsonl', { ...entry, references: [entry.references[0], unmarked as never] }]]);
  assert.equal(
    loadClaudeCache(file).claudeChildReferences.size,
    0,
    'a stored dispatch reference without its owned mark was kept',
  );
});

test('derived cache rejects child references from another parser generation', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: LEGACY_GENERATION,
      codexMetas: [],
      titles: [],
      claudeChildReferences: [
        {
          file: '/parent.jsonl',
          entry: {
            parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION + 1,
            mtimeMs: 10,
            size: 20,
            dev: 1,
            ino: 2,
            sessionId: 'parent',
            childTranscript: false,
            references: [],
          },
        },
      ],
    }),
  );
  assert.equal(loadClaudeCache(file).claudeChildReferences.size, 0);
});

test('derived cache drops saved dispatched facts of another facts version and keeps their rows', () => {
  const file = path.join(folder(), 'cache.json');
  const revision = { size: 20, mtimeMs: 10, dev: 1, ino: 2 };
  const source = path.join(path.dirname(file), 'child.jsonl');
  fs.writeFileSync(
    source,
    [
      { type: 'session_meta', payload: { id: 'child', model_provider: 'openai' } },
      {
        type: 'event_msg',
        payload: {
          type: 'thread_settings_applied',
          thread_settings: { model_provider_id: 'openai', service_tier: 'default' },
        },
      },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'work' } },
      { type: 'turn_context', payload: { turn_id: 'work', model: 'gpt-6.1-sol', service_tier: 'default' } },
      {
        type: 'event_msg',
        payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } },
      },
    ]
      .map((row) => JSON.stringify({ ...row, timestamp: '2026-10-01T00:00:00Z' }))
      .join('\n') + '\n',
  );
  const before = fs.statSync(source);
  const dispatch = (sessionId: string, toolUses: number) => ({
    version: DISPATCH_FACTS_VERSION,
    revision,
    tree: '20:10',
    facts: {
      sessionId,
      refreshAt: null,
      revision,
      spend: readCodexAgentSpend(source),
      startedAt: null,
      endedAt: null,
      toolUses,
      person: false,
    },
  });
  const entry = (sessionId: string, toolUses: number): ClaudeChildReferenceCacheEntry => ({
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    ...revision,
    sessionId,
    childTranscript: false,
    references: [],
    dispatch: dispatch(sessionId, toolUses),
  });
  saveClaudeCache(file, [['/parent.jsonl', title]], [['/dispatched.jsonl', entry('dispatched', 1)]]);
  assert.deepEqual(
    loadClaudeCache(file).claudeChildReferences.get('/dispatched.jsonl')?.dispatch,
    dispatch('dispatched', 1),
  );
  const currentBytes = fs.readFileSync(file, 'utf8');
  // Version 7 saved a GovCloud child under the regional class. Versions 10 and 11 saved a Codex child's successful
  // `claude -p` run without its cost. Version 12 saved no blocked calls.
  for (const version of [7, 10, 11, 12, DISPATCH_FACTS_VERSION + 1]) {
    const stored = JSON.parse(currentBytes);
    stored.claudeChildReferences[0].entry.dispatch.version = version;
    fs.writeFileSync(file, JSON.stringify(stored));
    const loaded = loadClaudeCache(file);
    const row = loaded.claudeChildReferences.get('/dispatched.jsonl');
    assert.equal(loaded.reuse?.rejectedRelationships, 0, `version ${version}`);
    assert.ok(row, `version ${version}`);
    assert.equal(row.sessionId, 'dispatched', `version ${version}`);
    assert.equal(row.dispatch, undefined, `version ${version}`);
  }
  const denial = { id: 'call-1', tool: 'Bash', operation: 'curl a', reason: null };
  const withDenials = (blockedCalls: unknown) => {
    const stored = JSON.parse(currentBytes);
    stored.claudeChildReferences[0].entry.dispatch.facts.spend.blockedCalls = blockedCalls;
    fs.writeFileSync(file, JSON.stringify(stored));
    return loadClaudeCache(file).claudeChildReferences.get('/dispatched.jsonl')?.dispatch?.facts.spend.blockedCalls;
  };
  assert.deepEqual(withDenials({ calls: [denial], more: 2 }), { calls: [denial], more: 2 });
  assert.equal(withDenials({ calls: [{ ...denial, tool: '' }], more: 2 }), undefined);
  assert.equal(withDenials({ calls: [denial] }), undefined);
  const parentCache = JSON.parse(currentBytes);
  parentCache.metadataGenerations = { claude: 71, codex: 71 };
  parentCache.claudeChildReferences[0].entry.dispatch.version = 3;
  delete parentCache.claudeChildReferences[0].entry.dispatch.facts.spend.ownModelTiers;
  fs.writeFileSync(file, JSON.stringify(parentCache));
  assert.equal(loadClaudeCache(file).claudeChildReferences.get('/dispatched.jsonl')?.dispatch, undefined);
  assert.equal(loadClaudeCache(file).titles.size, 0);
  saveClaudeCache(file, [['/parent.jsonl', title]], [['/dispatched.jsonl', entry('dispatched', 1)]]);
  assert.deepEqual(
    loadClaudeCache(file).claudeChildReferences.get('/dispatched.jsonl')?.dispatch?.facts.spend.ownModelTiers,
    [{ model: 'gpt-6.1-sol', provider: 'openai', serviceTier: 'default' }],
  );
  const beforeAttachments = JSON.parse(currentBytes);
  beforeAttachments.metadataGenerations = { ...METADATA_GENERATIONS, claude: 76 };
  beforeAttachments.claudeChildReferences[0].entry.dispatch.version = 6;
  fs.writeFileSync(file, JSON.stringify(beforeAttachments));
  const missing = loadClaudeCache(file);
  assert.equal(missing.titles.size, 0, 'metadata that misses attachment-only prompts was loaded');
  assert.equal(
    missing.claudeChildReferences.get('/dispatched.jsonl')?.dispatch,
    undefined,
    'dispatched facts that miss attachment-only prompts were loaded',
  );
  assert.equal(fs.statSync(source).size, before.size);
  assert.equal(fs.statSync(source).mtimeMs, before.mtimeMs);
  // The byte cap keeps the smaller saved facts and the row of the larger.
  const large = { ...entry('large', 1), dispatch: { ...dispatch('large', 1), tree: 'x'.repeat(9 * 1024 * 1024) } };
  const small = { ...entry('small', 1), dispatch: { ...dispatch('small', 1), tree: 'x'.repeat(9 * 1024 * 1024 - 1) } };
  saveClaudeCache(
    file,
    [],
    [
      ['/large.jsonl', large],
      ['/small.jsonl', small],
    ],
  );
  const capped = loadClaudeCache(file).claudeChildReferences;
  assert.equal(capped.get('/large.jsonl')?.dispatch, undefined);
  assert.equal(capped.get('/large.jsonl')?.sessionId, 'large');
  assert.equal(capped.get('/small.jsonl')?.dispatch?.facts.sessionId, 'small');
});

// References from older parser generations require an unchanged parent to be rescanned.
// This includes receipt detection, heredoc boundaries, and launch classification.
// Cache format compatibility alone does not establish parser compatibility.
test('derived cache rescans an unchanged parent after the receipt parser upgrade', () => {
  const file = path.join(folder(), 'cache.json');
  for (const parserVersion of [2, 7, 12, 13, 14, 17, 18, 24]) {
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: LEGACY_GENERATION,
        codexMetas: [],
        titles: [],
        claudeChildReferences: [
          {
            file: '/parent.jsonl',
            entry: {
              parserVersion,
              mtimeMs: 10,
              size: 20,
              dev: 1,
              ino: 2,
              sessionId: 'parent',
              childTranscript: false,
              references: [],
            },
          },
        ],
      }),
    );
    assert.equal(loadClaudeCache(file).claudeChildReferences.size, 0, `parser ${parserVersion} was kept`);
  }
  const parent = path.join(folder(), 'parent.jsonl');
  fs.writeFileSync(parent, JSON.stringify({ type: 'session_meta', payload: { id: 'parent' } }) + '\n');
  const cursor = scanCodexDispatchReferences(parent, 'parent').cursor;
  for (const complete of [true, false]) {
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: LEGACY_GENERATION,
        codexMetaVersion: CODEX_META_VERSION,
        codexMetas: [{ file: '/opening.jsonl', meta: codexMeta }],
        titles: [{ file: '/unrelated.jsonl', entry: title }],
        claudeChildReferences: [
          {
            file: parent,
            entry: {
              parserVersion: 18,
              source: 'codex',
              complete,
              visitedEof: true,
              cursor,
              mtimeMs: cursor.mtimeMs,
              size: cursor.size,
              dev: cursor.dev,
              ino: cursor.ino,
              sessionId: 'parent',
              childTranscript: false,
              references: [],
            },
          },
        ],
      }),
    );
    const loaded = loadClaudeCache(file);
    assert.equal(
      loaded.claudeChildReferences.size,
      0,
      `a parser 18 ${complete ? 'complete' : 'visited-EOF'} entry survived`,
    );
    assert.equal(loaded.carriedNames.get('/unrelated.jsonl')?.label, title.label);
    assert.deepEqual(loaded.codexMetas.get('/opening.jsonl'), codexMeta);
  }
  fs.writeFileSync(
    file,
    JSON.stringify({ version: 28, codexMetas: [], titles: [{ file: '/bg.jsonl', entry: title }] }),
  );
  assert.equal(loadClaudeCache(file).titles.size, 0, 'a cache from version 28 was kept');
});

test('an oversized child-reference entry falls back to scanning instead of truncating relationships', () => {
  const file = path.join(folder(), 'cache.json');
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    mtimeMs: 10,
    size: 20,
    dev: 1,
    ino: 2,
    sessionId: 'parent',
    childTranscript: false,
    references: Array.from({ length: MAX_CLAUDE_CHILD_REFERENCES_PER_FILE + 1 }, (_unused, index) => ({
      parentSessionId: 'parent',
      kind: 'subagent' as const,
      sessionId: `child-${index}`,
      file: `/agent-child-${index}.jsonl`,
      toolUseIds: [`launch-${index}`],
    })),
  };
  saveClaudeCache(file, [], [['/parent.jsonl', entry]]);
  assert.equal(loadClaudeCache(file).claudeChildReferences.size, 0);
});

test('derived cache retains a completed expanded read with no stats', () => {
  const file = path.join(folder(), 'cache.json');
  const completed = { ...title, stats: null, expandedStatsRead: true };
  saveClaudeCache(file, [['/session.jsonl', completed]]);
  assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl'), completed);
});

test('derived cache rejects malformed bounded starts and folded labels', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [],
      titles: [
        { file: '/starts.jsonl', entry: { ...title, starts: { starts: ['later'], whole: true } } },
        { file: '/label.jsonl', entry: { ...title, foldedLabel: 4 } },
      ],
    }),
  );
  assert.equal(loadClaudeCache(file).titles.size, 0);
});

test('derived cache keeps a saved list of scheduled starts and rejects a malformed one', () => {
  const file = path.join(folder(), 'cache.json');
  const starts = { starts: [10, 20], whole: true, scheduled: [20] };
  saveClaudeCache(file, [['/session.jsonl', { ...title, starts }]]);
  assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl')?.starts, starts);
  const saved = fs.readFileSync(file, 'utf8');
  assert.ok(saved.includes('"scheduled":[20]'));
  for (const scheduled of ['5', '["later"]']) {
    fs.writeFileSync(file, saved.replace('"scheduled":[20]', `"scheduled":${scheduled}`));
    assert.equal(loadClaudeCache(file).titles.size, 0);
  }
});

test('derived cache round trips request pricing bands', () => {
  const file = path.join(folder(), 'cache.json');
  const counts = {
    requests: 1,
    input: 300_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 20_000,
    thinking: 0,
  };
  const banded: DerivedTitleEntry = {
    ...title,
    stats: {
      turns: [
        {
          ...stats.turns[0],
          model: 'gpt-5.5',
          provider: 'openai',
          usage: { ...counts, byContextBand: { long: counts } },
          usageParts: [
            {
              model: 'gpt-5.5',
              provider: 'openai',
              contextWindow: 1_000_000,
              contextBand: 'long',
              inferenceClass: null,
              serviceTier: 'priority',
              usage: { ...counts, byContextBand: { long: counts } },
            },
          ],
        },
      ],
      compactions: [],
    },
  };
  saveClaudeCache(file, [['/session.jsonl', banded]]);
  assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl'), banded);
});

test('derived cache round trips subagent wait usage and drops an impossible timeout count', () => {
  const file = path.join(folder(), 'cache.json');
  const turn = stats.turns[0];
  const waitPart = (timedOut: number) => ({
    model: 'gpt-6-sol',
    provider: 'openai',
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    waits: { requests: 2, timedOut, usage: { ...turn.usage, requests: 2 } },
    usage: { ...turn.usage, requests: 3 },
  });
  const waited = (timedOut: number): DerivedTitleEntry => ({
    ...title,
    stats: { turns: [{ ...turn, model: 'gpt-6-sol', usageParts: [waitPart(timedOut)] }], compactions: [] },
  });
  saveClaudeCache(file, [['/session.jsonl', waited(1)]]);
  assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl'), waited(1));
  saveClaudeCache(file, [['/session.jsonl', waited(3)]]);
  assert.equal(loadClaudeCache(file).titles.get('/session.jsonl'), undefined);
});

test.each(['bedrock-regional', 'bedrock-govcloud'] as const)(
  'derived cache round trips a %s request',
  (inferenceClass) => {
    const file = path.join(folder(), 'cache.json');
    const turn = stats.turns[0];
    const bedrock: DerivedTitleEntry = {
      ...title,
      stats: {
        turns: [
          {
            ...turn,
            model: 'claude-opus-5-5',
            contextRequest: {
              ...turn.contextRequest!,
              inferenceClass,
              bedrock: true,
              effort: 'high',
              claudeCodeVersion: '2.1.347',
            },
            usageParts: [
              {
                model: 'claude-opus-5-5',
                provider: null,
                contextWindow: null,
                contextBand: null,
                inferenceClass,
                bedrockProfile: inferenceClass === 'bedrock-govcloud' ? 'us-gov' : 'us',
                serviceTier: 'standard',
                usage: { ...turn.usage, requests: 1 },
              },
            ],
          },
        ],
        compactions: [],
      },
    };
    saveClaudeCache(file, [['/session.jsonl', bedrock]]);
    assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl'), bedrock);
    // Claude generation 77 saved a GovCloud request under the regional class.
    const earlier = JSON.parse(fs.readFileSync(file, 'utf8'));
    earlier.metadataGenerations = { claude: 77, codex: 75 };
    fs.writeFileSync(file, JSON.stringify(earlier));
    assert.equal(loadClaudeCache(file).titles.size, 0, 'a saved regional class outlived the GovCloud price');
    for (const [version, kept] of [
      [null, true],
      [undefined, true],
      ['', false],
      [347, false],
    ] as const) {
      const entry = structuredClone(bedrock);
      Object.assign(entry.stats!.turns[0].contextRequest!, { claudeCodeVersion: version });
      saveClaudeCache(file, [['/session.jsonl', entry]]);
      assert.equal(loadClaudeCache(file).titles.has('/session.jsonl'), kept, String(version));
    }
    const nameless = structuredClone(bedrock);
    nameless.stats!.turns[0].usageParts![0].bedrockProfile = '';
    saveClaudeCache(file, [['/session.jsonl', nameless]]);
    assert.equal(loadClaudeCache(file).titles.size, 0, 'an empty Bedrock profile was served');
  },
);

// Unsupported cache versions must not supply stored Bedrock pricing.
test('a derived cache from before the Bedrock charge serves no list-priced Bedrock parse', () => {
  const file = path.join(folder(), 'cache.json');
  const turn = stats.turns[0];
  const listPriced: DerivedTitleEntry = {
    ...title,
    stats: {
      turns: [
        {
          ...turn,
          model: 'claude-opus-5-5',
          usageParts: [
            {
              model: 'claude-opus-5-5',
              provider: null,
              contextWindow: null,
              contextBand: null,
              inferenceClass: null,
              serviceTier: 'standard',
              usage: { ...turn.usage, requests: 1 },
            },
          ],
        },
      ],
      compactions: [],
    },
  };
  fs.writeFileSync(
    file,
    JSON.stringify({ version: 27, codexMetas: [], titles: [{ file: '/bedrock.jsonl', entry: listPriced }] }),
  );
  assert.equal(loadClaudeCache(file).titles.size, 0, 'a parse stored before the Bedrock charge was served');
});

test('derived cache discards GPT-6.1 Sol Bedrock facts saved without provider support', () => {
  const file = path.join(folder(), 'cache.json');
  const unpriced: DerivedTitleEntry = {
    ...title,
    stats: {
      turns: [
        {
          ...stats.turns[0],
          model: 'openai.gpt-6.1-sol',
          provider: 'amazon-bedrock',
          contextWindow: null,
          contextRequest: null,
        },
      ],
      compactions: [],
    },
  };
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 33,
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: [],
      titles: [{ file: '/bedrock.jsonl', entry: unpriced }],
    }),
  );
  const loaded = loadClaudeCache(file);
  assert.equal(loaded.titles.size, 0, 'saved unavailable provider facts prevented a fresh context read');
  assert.deepEqual(loaded.carriedNames.get('/bedrock.jsonl'), { label: title.label, fullLabel: title.fullLabel });
});

test('a version 70 Codex entry rebuilds Terra facts from its unchanged source and carries its name', async () => {
  const { readCodexSession } = await import('./codex.ts');
  const { sessionStatFactsOf } = await import('./transcript.ts');
  for (const [model, provider, expected] of [
    ['gpt-6.1-terra', 'openai', 0.8],
    ['openai.gpt-6.1-terra', 'amazon-bedrock', 0.88],
    ['us.openai.gpt-6.1-terra', 'amazon-bedrock', 0.88],
    ['global.openai.gpt-6.1-terra', 'amazon-bedrock', 0.8],
  ] as const) {
    const directory = folder();
    const source = path.join(directory, 'terra.jsonl');
    const cache = path.join(directory, 'cache.json');
    const at = '2026-11-02T00:00:00Z';
    const records: object[] = [
      { type: 'session_meta', timestamp: at, payload: { id: 'terra', model_provider: provider } },
    ];
    for (const [index, input] of [220_000, 220_000, 320_000].entries()) {
      const turn_id = `terra-${index}`;
      const requestUsage = {
        input_tokens: input,
        cached_input_tokens: index === 2 ? 150_000 : 100_000,
        cache_write_input_tokens: 20_000,
        output_tokens: 10_000,
        reasoning_output_tokens: 0,
        total_tokens: input + 10_000,
      };
      records.push(
        { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id, model_context_window: 500_000 } },
        { type: 'turn_context', timestamp: at, payload: { turn_id, model, service_tier: 'default' } },
        { type: 'event_msg', timestamp: at, payload: { type: 'user_message', message: 'price the request' } },
        {
          type: 'event_msg',
          timestamp: at,
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: requestUsage,
              total_token_usage: requestUsage,
              model_context_window: 500_000,
            },
          },
        },
        { type: 'event_msg', timestamp: at, payload: { type: 'task_complete', turn_id } },
      );
    }
    fs.writeFileSync(source, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const before = fs.statSync(source);
    const fresh = sessionStatFactsOf(readCodexSession(source, 'terra'));
    assert.ok(fresh);
    const stale: DerivedTitleEntry = {
      ...title,
      size: before.size,
      mtimeMs: before.mtimeMs,
      stats: {
        ...fresh,
        turns: fresh.turns.map((turn) => ({
          ...turn,
          contextWindow: null,
          contextRequest: null,
          usageParts: undefined,
          usage: { ...turn.usage, byContextBand: undefined },
        })),
      },
    };
    const previous = path.join(directory, 'previous.json');
    const codexSession = () => 'codex' as const;
    fs.writeFileSync(
      previous,
      JSON.stringify({ formatVersion: 1, metadataVersion: 70, titles: [{ file: source, entry: stale }] }),
    );
    const loaded = loadDerivedCache(cache, { previous, agentOf: codexSession });
    assert.equal(loaded.titles.size, 0);
    assert.equal(loaded.reuse?.reason, 'generation-mismatch');
    assert.equal(loaded.migrationPending, true);
    assert.deepEqual(loaded.carriedNames.get(source), { label: title.label, fullLabel: title.fullLabel });
    const rebuilt = { ...stale, stats: sessionStatFactsOf(readCodexSession(source, 'terra')) };
    saveDerivedCache(cache, [[source, rebuilt]], [], [], undefined, undefined, [], codexSession);
    const persisted = loadDerivedCache(cache, { previous, agentOf: codexSession }).titles.get(source);
    assert.ok(persisted?.stats);
    assert.equal(persisted.stats.turns.length, 3);
    for (const [index, turn] of persisted.stats.turns.entries()) {
      assert.equal(turn.contextWindow, 500_000);
      assert.equal(turn.contextRequest?.lifetime, '30m');
      assert.equal(turn.usageParts?.[0]?.contextBand, index === 2 ? 'long' : 'short');
    }
    const dollars = persisted.stats.turns.reduce((sum, turn) => sum + estimateCost(turn.usage, model, provider)!, 0);
    assert.ok(Math.abs(dollars - expected) < 1e-12);
    assert.equal(persisted.label, title.label);
    assert.equal(persisted.fullLabel, title.fullLabel);
    assert.equal(persisted.size, before.size);
    assert.equal(persisted.mtimeMs, before.mtimeMs);
    assert.equal(fs.statSync(source).size, before.size);
    assert.equal(fs.statSync(source).mtimeMs, before.mtimeMs);
  }
});

test('derived cache rejects malformed request pricing identities', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [],
      titles: [
        {
          file: '/bad-parts.jsonl',
          entry: {
            ...title,
            stats: {
              ...stats,
              turns: [
                {
                  ...stats.turns[0],
                  usageParts: [
                    {
                      model: 'gpt-5.5',
                      provider: 'openai',
                      contextWindow: 1_000_000,
                      contextBand: 'huge',
                      inferenceClass: null,
                      serviceTier: 'priority',
                      usage: stats.turns[0].usage,
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
    }),
  );
  assert.equal(loadClaudeCache(file).titles.size, 0);
});

test('derived cache rejects a rail request fact that cannot name a cache state', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [],
      titles: [
        {
          file: '/session.jsonl',
          entry: {
            ...title,
            stats: {
              ...stats,
              turns: [
                {
                  ...stats.turns[0],
                  contextRequest: { ...stats.turns[0].contextRequest, at: 'later' },
                },
              ],
            },
          },
        },
      ],
    }),
  );
  assert.equal(
    loadClaudeCache(file).titles.size,
    0,
    'an invalid request clock would let an old rail row claim that a cache remains warm',
  );
});

test('derived cache rejects rail facts that cannot say whether the last context is complete', () => {
  const file = path.join(folder(), 'cache.json');
  const { finished: _finished, ...unfinishedFacts } = stats.turns[0];
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [],
      titles: [
        {
          file: '/session.jsonl',
          entry: { ...title, stats: { ...stats, turns: [unfinishedFacts] } },
        },
      ],
    }),
  );
  assert.equal(
    loadClaudeCache(file).titles.size,
    0,
    'a row with no completion fact could quote a request before an unmeasured tool result',
  );
});

test('derived cache rejects rail facts that cannot say whether the last request failed', () => {
  const file = path.join(folder(), 'cache.json');
  const { error: _error, ...unknownFailureFacts } = stats.turns[0];
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [],
      titles: [
        {
          file: '/session.jsonl',
          entry: { ...title, stats: { ...stats, turns: [unknownFailureFacts] } },
        },
      ],
    }),
  );
  assert.equal(
    loadClaudeCache(file).titles.size,
    0,
    'a row with no failure fact could mark an earlier successful request as warm',
  );
});

test('derived cache uses the transcript lifetime guard for rail request facts', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [],
      titles: [
        {
          file: '/session.jsonl',
          entry: {
            ...title,
            stats: {
              ...stats,
              turns: [
                {
                  ...stats.turns[0],
                  contextRequest: { ...stats.turns[0].contextRequest, lifetime: 'forever' },
                },
              ],
            },
          },
        },
      ],
    }),
  );
  assert.equal(
    loadClaudeCache(file).titles.size,
    0,
    'a lifetime accepted outside the transcript union can outlive the cache a provider sold',
  );
});

test('missing, corrupt, and invalid-version caches are empty', () => {
  const file = path.join(folder(), 'cache.json');
  assert.equal(loadClaudeCache(file).codexMetas.size, 0);
  fs.writeFileSync(file, '{');
  assert.equal(loadClaudeCache(file).titles.size, 0);
  fs.writeFileSync(file, JSON.stringify({ version: 99, codexMetas: [], titles: [] }));
  assert.equal(loadClaudeCache(file).codexMetas.size, 0);
  fs.writeFileSync(
    file,
    JSON.stringify({ version: VERSION - 1, codexMetas: [], titles: [{ file: '/old.jsonl', entry: title }] }),
  );
  assert.equal(loadClaudeCache(file).titles.size, 0);
});

test('a cache row without its full title is rejected on reload', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [],
      titles: [{ file: '/old.jsonl', entry: { ...title, fullLabel: undefined } }],
    }),
  );
  assert.equal(
    loadClaudeCache(file).titles.size,
    0,
    'a cache written before full titles can pair a new detail value with an old display title',
  );
});

test('workspace-specific cache files keep their rows separate', () => {
  const root = folder();
  const first = path.join(root, 'first', 'cache.json');
  const second = path.join(root, 'second', 'cache.json');
  saveClaudeCache(first, [['/first.jsonl', title]]);
  saveClaudeCache(second, [['/second.jsonl', { ...title, label: 'second' }]]);
  assert.deepEqual([...loadClaudeCache(first).titles.keys()], ['/first.jsonl']);
  assert.deepEqual([...loadClaudeCache(second).titles.keys()], ['/second.jsonl']);
});

test('invalid rows and old title entries are discarded without losing valid rows', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: LEGACY_GENERATION,
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: [
        { file: '/good-rollout.jsonl', meta: codexMeta },
        { file: '/bad-rollout.jsonl', meta: { ...codexMeta, hasSubagentSource: 'yes' } },
        { file: '/bad-boundary.jsonl', meta: { ...codexMeta, replayBoundaryAt: 'early' } },
        { file: '/bad-kind.jsonl', meta: { ...codexMeta, subagentKind: 1 } },
      ],
      titles: [
        { file: '/good-session.jsonl', entry: title },
        { file: '/old-session.jsonl', entry: { ...title, stats: undefined } },
        { file: '/bad-session.jsonl', entry: { ...title, outcome: { ...outcome, endedAt: 'later' } } },
        { file: '/bad-process-end.jsonl', entry: { ...title, outcome: { ...outcome, processEndedAt: null } } },
        {
          file: '/bad-stats.jsonl',
          entry: { ...title, stats: { ...stats, turns: [{ ...stats.turns[0], contextTokens: 'many' }] } },
        },
        {
          file: '/bad-bands.jsonl',
          entry: {
            ...title,
            stats: {
              ...stats,
              turns: [
                {
                  ...stats.turns[0],
                  usage: { ...stats.turns[0].usage, byContextBand: { short: { input: 'many' } } },
                },
              ],
            },
          },
        },
        {
          file: '/empty-bands.jsonl',
          entry: {
            ...title,
            stats: {
              ...stats,
              turns: [
                {
                  ...stats.turns[0],
                  usage: { ...stats.turns[0].usage, byContextBand: {} },
                },
              ],
            },
          },
        },
        {
          file: '/mismatched-bands.jsonl',
          entry: {
            ...title,
            stats: {
              ...stats,
              turns: [
                {
                  ...stats.turns[0],
                  usage: {
                    ...stats.turns[0].usage,
                    byContextBand: {
                      short: { ...stats.turns[0].usage, input: 99 },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    }),
  );
  // The legacy format carries Codex openings. Only the current format holds the current generation.
  assert.equal(loadClaudeCache(file).codexMetas.size, 1);
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(
    file,
    JSON.stringify({
      formatVersion: 2,
      metadataGenerations: METADATA_GENERATIONS,
      titles: rows.titles.map((row: object) => ({ ...row, agent: 'claude' })),
    }),
  );
  const loaded = loadClaudeCache(file);
  assert.deepEqual(loaded.titles.get('/good-session.jsonl'), title);
  assert.equal(loaded.titles.has('/old-session.jsonl'), false);
  assert.equal(loaded.titles.has('/bad-session.jsonl'), false);
  assert.equal(loaded.titles.has('/bad-stats.jsonl'), false);
  assert.equal(loaded.titles.has('/bad-bands.jsonl'), false);
  assert.equal(loaded.titles.has('/empty-bands.jsonl'), false);
  assert.equal(loaded.titles.has('/mismatched-bands.jsonl'), false);
});

test('a half-written target is treated as a cold cache', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(file, `{"version":${VERSION},"codexMetas":[`);
  const loaded = loadClaudeCache(file);
  assert.equal(loaded.codexMetas.size, 0);
  assert.equal(loaded.titles.size, 0);
});

test('a failed replacement preserves the old cache and removes its temporary file', () => {
  const file = path.join(folder(), 'cache.json');
  saveClaudeCache(file, [['/old.jsonl', title]]);
  let temporary = '';
  assert.throws(
    () =>
      saveClaudeCache(file, [['/new.jsonl', title]], [], [], (from) => {
        temporary = from;
        throw new Error('replacement failed');
      }),
    /replacement failed/,
  );
  assert.deepEqual([...loadClaudeCache(file).titles.keys()], ['/old.jsonl']);
  assert.equal(fs.existsSync(temporary), false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['cache.json']);
});

test('a save clears the temporaries a killed process left beside the cache', () => {
  const file = path.join(folder(), 'cache.json');
  saveClaudeCache(file, []);
  for (const at of [1, 2, 3]) {
    fs.writeFileSync(`${file}.${process.pid}.${at}.tmp`, '');
  }
  saveClaudeCache(file, [['/session.jsonl', title]]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['cache.json']);
  assert.deepEqual([...loadClaudeCache(file).titles.keys()], ['/session.jsonl']);
});

test('an empty cached Codex field is rejected and the next lookup reads the rollout', () => {
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION,
      codexMetas: [{ file: '/empty-rollout.jsonl', meta: { ...codexMeta, cwd: '' } }],
      titles: [],
    }),
  );
  const loaded = loadClaudeCache(file);
  let reads = 0;
  const cache = new CodexMetaCache(() => {
    reads += 1;
    return codexMeta;
  });
  cache.load(loaded.codexMetas);
  assert.deepEqual(cache.get('/empty-rollout.jsonl'), codexMeta);
  assert.equal(reads, 1);
});

test('a metadata read that finds no facts publishes the last ones, and still asks for the whole file', () => {
  const grown: DerivedTitleEntry = { ...title, mtimeMs: 11, size: 40, stats: null };
  const carried = carryDerivedTitleFacts(title, grown);
  assert.equal(carried.stats, null, 'the empty read is filled in, so nothing asks for the whole file');
  assert.deepEqual(derivedTitleStats(carried), stats);
  assert.deepEqual(railEnrichmentNeeds(carried, { mtimeMs: 11, size: 40 }), { starts: false, metadata: true });
  assert.deepEqual(carried.heldRevision, { mtimeMs: 10, size: 20 }, 'the held facts lost the revision that read them');
  const again = carryDerivedTitleFacts(carried, { ...title, mtimeMs: 12, size: 60, stats: null });
  assert.deepEqual(derivedTitleStats(again), stats, 'the held facts last one read only');
  assert.deepEqual(again.heldRevision, { mtimeMs: 10, size: 20 }, 'a later read moved the revision of held facts');
  const found = carryDerivedTitleFacts(again, { ...title, mtimeMs: 13, size: 80 });
  assert.equal(found.heldStats, undefined, 'a read of its own keeps a stand-in beside it');
  assert.equal(found.heldRevision, undefined, 'a read of its own keeps the revision of released facts');
  assert.deepEqual(derivedTitleStats(found), stats);
  const cold = carryDerivedTitleFacts(undefined, grown);
  assert.equal(derivedTitleStats(cold), null);
});

test('held session facts survive a cache round trip and a malformed one is rejected', () => {
  const file = path.join(folder(), 'cache.json');
  const held: DerivedTitleEntry = { ...title, stats: null, heldStats: stats, heldRevision: { mtimeMs: 9, size: 10 } };
  saveClaudeCache(file, [['/session.jsonl', held]]);
  assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl'), held);
  const withoutHeld: Partial<DerivedTitleEntry> = { ...held };
  delete withoutHeld.heldStats;
  for (const entry of [
    { ...held, heldStats: { turns: 'none', compactions: [] } },
    { ...held, heldRevision: { mtimeMs: 9 } },
    withoutHeld,
  ]) {
    fs.writeFileSync(
      file,
      JSON.stringify({ version: VERSION, codexMetas: [], titles: [{ file: '/session.jsonl', entry }] }),
    );
    assert.equal(loadClaudeCache(file).titles.size, 0, JSON.stringify(entry));
  }
});

test('a hold ends when a read of the whole file proves there are no facts', () => {
  const grown: DerivedTitleEntry = { ...title, mtimeMs: 11, size: 40, stats: null };
  const carried = carryDerivedTitleFacts(title, grown);
  assert.deepEqual(derivedTitleStats(carried), stats);
  const proved = carryDerivedTitleFacts(carried, {
    ...grown,
    mtimeMs: 12,
    size: 50,
    expandedStatsRead: true,
  });
  assert.equal(
    proved.heldStats,
    undefined,
    'a session whose whole file holds no facts keeps the earlier figures for good',
  );
  assert.equal(derivedTitleStats(proved), null);
});

test('a transcript that shrank does not inherit the figures of the one it replaced', () => {
  const carried = carryDerivedTitleFacts(title, { ...title, mtimeMs: 11, size: 40, stats: null });
  const rewritten = carryDerivedTitleFacts(carried, { ...title, mtimeMs: 12, size: 4, stats: null });
  assert.equal(rewritten.heldStats, undefined, 'figures read from one transcript are drawn on the card of another');
  assert.equal(derivedTitleStats(rewritten), null);
});

test('a grown transcript draws the turn starts of its earlier revision until a read of its own', () => {
  const previous: DerivedTitleEntry = { ...title, sourceIdentity: { dev: 1, ino: 1 }, headKey: 'a' };
  const grown: DerivedTitleEntry = { ...previous, mtimeMs: 11, size: 40 };
  delete grown.starts;
  const carried = carryDerivedTitleFacts(previous, grown);
  assert.equal(carried.starts, undefined, 'the starts of the earlier revision read as starts of this one');
  assert.deepEqual(shownTurnStarts(carried), title.starts, 'the grown transcript drew no turn starts');
  assert.deepEqual(
    railEnrichmentNeeds(carried, { mtimeMs: 11, size: 40 }),
    { starts: true, metadata: false },
    'the carried starts took the place of a read',
  );
  // Only starts that a read of the earlier revision returned carry. A second growth before that read carries none.
  const again = carryDerivedTitleFacts(carried, { ...grown, mtimeMs: 12, size: 60 });
  assert.equal(shownTurnStarts(again), undefined, 'a second growth before the read carried the carried starts again');
  const read = withRailEnrichment(carried, { starts: [10, 30], whole: true }, undefined);
  assert.equal(read.heldStarts, undefined, 'a read of its own kept the carried starts beside it');
  assert.deepEqual(shownTurnStarts(read), { starts: [10, 30], whole: true });
  for (const [subject, next] of [
    ['shrank', { ...grown, size: 4 }],
    ['kept its size', { ...grown, size: previous.size }],
    ['changed its device or inode', { ...grown, sourceIdentity: { dev: 1, ino: 2 } }],
    ['changed its first record', { ...grown, headKey: 'b' }],
  ] as const) {
    assert.equal(shownTurnStarts(carryDerivedTitleFacts(previous, next)), undefined, `a transcript that ${subject}`);
  }
  assert.equal(shownTurnStarts(carryDerivedTitleFacts(undefined, grown)), undefined, 'a first read');
  // A Codex entry has no head key. Each metadata read takes its full label from the first prompt at the head of the file.
  const rollout: DerivedTitleEntry = { ...title, sourceIdentity: { dev: 1, ino: 1 } };
  const appended: DerivedTitleEntry = { ...rollout, mtimeMs: 11, size: 40 };
  delete appended.starts;
  assert.deepEqual(
    shownTurnStarts(carryDerivedTitleFacts(rollout, appended)),
    title.starts,
    'a rollout that kept its first prompt drew no turn starts',
  );
  assert.equal(
    shownTurnStarts(carryDerivedTitleFacts(rollout, { ...appended, label: 'Another', fullLabel: 'Another' })),
    undefined,
    'a rollout that changed its first prompt',
  );
  // A carry needs equal head keys on both entries, or equal full labels that are not empty when neither entry has a head
  // key. It also needs the same known device and inode on both entries.
  const withoutHeadKey: DerivedTitleEntry = { ...grown };
  delete withoutHeadKey.headKey;
  const withoutIdentity: DerivedTitleEntry = { ...previous };
  delete withoutIdentity.sourceIdentity;
  const grownWithoutIdentity: DerivedTitleEntry = { ...grown };
  delete grownWithoutIdentity.sourceIdentity;
  const unproven = [
    [
      'had no head key and no full label',
      { ...rollout, label: '', fullLabel: '' },
      { ...appended, label: '', fullLabel: '' },
    ],
    ['gained a head key', rollout, { ...appended, headKey: 'a' }],
    ['lost its head key', previous, withoutHeadKey],
    ['had no device or inode before', withoutIdentity, grown],
    ['has no device or inode now', previous, grownWithoutIdentity],
  ] as const;
  assert.deepEqual(
    unproven.flatMap(([subject, before, after]) =>
      shownTurnStarts(carryDerivedTitleFacts(before, after)) === undefined ? [] : [subject],
    ),
    [],
    'a transcript without evidence that it kept its prefix carried turn starts',
  );
  const file = path.join(folder(), 'cache.json');
  saveClaudeCache(file, [['/session.jsonl', carried]]);
  assert.equal(
    loadClaudeCache(file).titles.get('/session.jsonl')?.heldStarts,
    undefined,
    'the derived cache saved the turn starts of an earlier revision',
  );
});

test('a read that confirms carried turn starts or widens its coverage changes no drawn fact', () => {
  const session = { agent: 'claude', size: 40 };
  const source: DerivedTitleEntry = { ...title, sourceIdentity: { dev: 1, ino: 1 } };
  const grown: DerivedTitleEntry = { ...source, mtimeMs: 11, size: 40 };
  delete grown.starts;
  const carried = carryDerivedTitleFacts(source, grown);
  const confirmed = withRailEnrichment(carried, title.starts!, undefined);
  const drawn = shownTitleFacts(carried, session);
  assert.equal(shownTitleFacts(confirmed, session), drawn, 'a read that found the carried starts');
  assert.equal(
    shownTitleFacts(withMetadataCoverage(confirmed, { whole: true, windowBytes: 40 }), session),
    drawn,
    'a read that only widened its coverage',
  );
  assert.equal(shownTitleFacts(withStartProof(confirmed, { metadata: true }), session), drawn, 'a proof of a read');
  for (const [subject, next] of [
    ['a new turn start', withRailEnrichment(carried, { starts: [10, 30], whole: true }, undefined)],
    ['new context', { ...confirmed, stats: { ...stats, turns: [{ ...stats.turns[0], contextTokens: 200 }] } }],
    ['a new label', { ...confirmed, label: 'Another session' }],
    ['a field that no list names', { ...confirmed, withdrawnPrompt: true }],
  ] as [string, DerivedTitleEntry][]) {
    assert.notEqual(shownTitleFacts(next, session), drawn, subject);
  }
  const large = { agent: 'claude', size: 300_000 };
  const scan = (bytes: number, person: boolean): AgentRunScan => ({
    bytes,
    prompts: 0,
    finished: false,
    unattended: false,
    changedFile: false,
    deniedTool: false,
    command: false,
    bridgeSession: false,
    bg: false,
    person,
  });
  const scanned = (bytes: number, person: boolean) => ({
    ...confirmed,
    size: large.size,
    agentRunScan: scan(bytes, person),
  });
  assert.equal(
    shownTitleFacts(scanned(200_000, true), large),
    shownTitleFacts(scanned(300_000, true), large),
    'the cursor of a settled person scan',
  );
  assert.notEqual(
    shownTitleFacts(scanned(200_000, false), large),
    shownTitleFacts(scanned(300_000, false), large),
    'an agent-run answer that no longer waits for its scan',
  );
});

// A session above the metadata tail with a person scan that read `source`.
const provedSource = { size: 300_000, mtimeMs: 10, dev: '1', ino: '2' };
const personScan = (change: Partial<AgentRunScan> = {}): AgentRunScan => ({
  bytes: 262_144,
  prompts: 0,
  finished: false,
  unattended: false,
  changedFile: false,
  deniedTool: false,
  command: false,
  bridgeSession: false,
  bg: false,
  person: true,
  source: provedSource,
  ...change,
});
const provedTitle = {
  ...withStartProof({ ...title, size: 300_000, sourceIdentity: { dev: '1', ino: '2' } }, { metadata: true }),
};

test.each([
  { name: 'a sign of a person', scan: personScan(), verdict: true },
  { name: 'the end of the file', scan: personScan({ person: false, bytes: 300_000 }), verdict: true },
  { name: 'a half-written last line', scan: personScan({ person: false, end: 300_000 }), verdict: true },
  {
    name: 'numbers for the device and inode',
    scan: personScan({ source: { ...provedSource, dev: 1, ino: 2 } }),
    verdict: true,
  },
  { name: 'unread bytes', scan: personScan({ person: false }) },
  { name: 'a malformed line', scan: personScan({ malformed: true }) },
  { name: 'no revision', scan: personScan({ source: undefined }) },
  { name: 'another write time', scan: personScan({ source: { ...provedSource, mtimeMs: 9 } }) },
  { name: 'another inode', scan: personScan({ source: { ...provedSource, ino: '3' } }) },
  {
    name: 'an agent run',
    scan: personScan({ person: false, bytes: 300_000, entrypoint: 'sdk', prompts: 1, finished: true }),
  },
])('an agent-run scan that ended at $name proves a negative answer only with evidence', ({ scan, verdict }) => {
  const held = withStartProof(provedTitle, { verdict: true });
  const next = withRailEnrichment(held, title.starts!, scan, provedSource);
  assert.deepEqual(next.startProof, { rules: 1, metadata: true, starts: true, ...(verdict ? { verdict } : {}) });
  assert.equal(provedAtStart(next), verdict === true);
});

test('turn starts are proved only by a complete read of the revision of the entry', () => {
  const held = withStartProof(provedTitle, { starts: true, verdict: true });
  for (const revision of [undefined, null, { ...provedSource, mtimeMs: 9 }, { ...provedSource, ino: '3' }])
    assert.deepEqual(withRailEnrichment(held, title.starts!, undefined, revision).startProof, {
      rules: 1,
      metadata: true,
      verdict: true,
    });
});

test('a scan charge follows the file identity and the cursor', () => {
  const session = { agent: 'claude' as const, ...provedSource };
  const old = personScan({ source: undefined });
  for (const [listed, scan, bytes] of [
    [session, old, 262_144],
    [{ ...session, size: 262_145 }, { ...old, bytes: 400_000 }, 262_145],
    [session, personScan(), 0],
    [{ ...session, ino: 0 }, { ...old, person: false }, 37_856],
  ] as const) {
    assert.equal(agentRunScanUnread(listed, scan), bytes);
  }
  assert.equal(agentRunScanPending(session, old), false, 'a session of a person waits for its answer again');
  const entry = { ...provedTitle, agentRunScan: old };
  assert.deepEqual(withAgentRunScanProgress(entry, personScan())?.agentRunScan, personScan());
  assert.equal(withAgentRunScanProgress({ ...entry, agentRunScan: personScan() }, personScan()), null);
});

test('the cache keeps an entry without a proof and drops only a malformed proof or a proof of other rules', () => {
  const file = path.join(folder(), 'cache.json');
  const proof = { rules: 1, metadata: true as const, starts: true as const, verdict: true as const };
  const { startProof: _proof, ...unproved } = { ...provedTitle, agentRunScan: personScan() };
  saveClaudeCache(
    file,
    ['none', 'held', 'rules', 'member', 'text'].map((name) => [`/${name}.jsonl`, { ...unproved, startProof: proof }]),
  );
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  const row = (name: string) => stored.titles.find((entry: { file: string }) => entry.file === `/${name}.jsonl`).entry;
  delete row('none').startProof;
  row('rules').startProof.rules = 0;
  row('member').startProof.verdict = false;
  row('text').startProof = 'proved';
  fs.writeFileSync(file, JSON.stringify(stored));
  const { titles } = loadClaudeCache(file);
  assert.deepEqual(titles.get('/held.jsonl'), { ...unproved, startProof: proof });
  for (const name of ['none', 'rules', 'member', 'text'])
    assert.deepEqual(titles.get(`/${name}.jsonl`), unproved, name);
});

test('a turn that has not reported its context draws the figures the session last had', () => {
  const started: SessionStatFacts = {
    turns: [...stats.turns, { ...stats.turns[0], startedAt: 30, endedAt: 30, contextTokens: 0 }],
    compactions: [],
  };
  const drawn = contextLabel(title);
  assert.ok(drawn);
  const boundary = carryDerivedTitleFacts(title, { ...title, mtimeMs: 11, size: 40, stats: started });
  assert.equal(contextLabel(boundary), drawn, 'the context chip leaves the card at every turn boundary');
  const waiting = { ...started, turns: started.turns.slice(1) };
  const held = carryDerivedTitleFacts(boundary, { ...title, mtimeMs: 12, size: 50, stats: waiting });
  assert.deepEqual(held.heldStats, started, 'a read with only the waiting turn holds no earlier facts');
  assert.equal(contextLabel(held), drawn);
  const reread = carryDerivedTitleFacts(held, { ...title, mtimeMs: 13, size: 60, stats: started });
  assert.equal(reread.heldStats, undefined, 'a read with the measured turn keeps earlier facts beside its own');
  const reported = carryDerivedTitleFacts(held, {
    ...title,
    mtimeMs: 13,
    size: 60,
    stats: {
      ...started,
      turns: [...stats.turns, { ...stats.turns[0], startedAt: 30, endedAt: 30, contextTokens: 300 }],
    },
  });
  assert.equal(reported.heldStats, undefined, 'the first usage record of a turn does not end the hold');
  assert.equal(derivedTitleStats(reported)?.turns.length, 2);
});

test('a waiting turn draws the newest level or compaction result that a read with a measured turn found', () => {
  const measured = (contextTokens: number, startedAt: number, requestAt = startedAt): StatTurn => ({
    ...stats.turns[0],
    startedAt,
    endedAt: requestAt,
    contextTokens,
    contextRequest: { ...stats.turns[0].contextRequest!, at: requestAt },
  });
  const waiting = (startedAt: number): StatTurn => ({ ...measured(0, startedAt), contextRequest: null });
  const compaction = (at: number, contextAfter: number) => ({
    at,
    contextAfter,
    trigger: 'auto' as const,
    model: null,
  });
  const reads: [name: string, stats: SessionStatFacts, label: string | undefined][] = [
    ['a reply', { turns: [measured(370_000, 10)], compactions: [] }, '37% ctx'],
    [
      'a compaction with its size after the next prompt',
      { turns: [measured(370_000, 10), waiting(30)], compactions: [compaction(40, 60_000)] },
      '6% ctx',
    ],
    ['only the waiting turn', { turns: [waiting(30)], compactions: [] }, '6% ctx'],
    [
      'a newer compaction without a size',
      { turns: [measured(370_000, 10), waiting(30)], compactions: [compaction(40, 60_000), compaction(50, 0)] },
      undefined,
    ],
    [
      'the size of that compaction',
      { turns: [measured(370_000, 10), waiting(30)], compactions: [compaction(40, 60_000), compaction(50, 50_000)] },
      '5% ctx',
    ],
    [
      'a request of the same turn after the compaction, then another prompt',
      { turns: [measured(80_000, 30, 60), waiting(70)], compactions: [compaction(50, 50_000)] },
      '8% ctx',
    ],
    [
      'a compaction before the measured turn',
      { turns: [measured(90_000, 80), waiting(90)], compactions: [compaction(75, 50_000)] },
      '9% ctx',
    ],
    [
      'a compaction after that turn',
      { turns: [measured(90_000, 80), waiting(90)], compactions: [compaction(95, 40_000)] },
      '4% ctx',
    ],
    [
      'the same turns without the compaction',
      { turns: [measured(90_000, 80), waiting(90)], compactions: [] },
      '9% ctx',
    ],
  ];
  let entry: DerivedTitleEntry | undefined;
  const drawn = reads.map(([name, found], index) => {
    entry = carryDerivedTitleFacts(entry, { ...title, mtimeMs: 10 + index, size: 20 + index, stats: found });
    return [name, contextLabel(entry)];
  });
  assert.deepEqual(
    drawn,
    reads.map(([name, , label]) => [name, label]),
  );
});

test('a loaded entry with a measured turn beside held facts draws its own facts', () => {
  const file = path.join(folder(), 'cache.json');
  const own: SessionStatFacts = {
    turns: [
      { ...stats.turns[0], contextTokens: 370_000 },
      { ...stats.turns[0], startedAt: 30, endedAt: 30, contextTokens: 0, contextRequest: null },
    ],
    compactions: [{ at: 40, contextAfter: 60_000, trigger: 'auto', model: null }],
  };
  const saved = {
    ...title,
    stats: own,
    heldStats: { ...own, compactions: [] },
    heldRevision: { mtimeMs: 9, size: 10 },
  };
  saveClaudeCache(file, [['/session.jsonl', saved]]);
  const loaded = loadClaudeCache(file).titles.get('/session.jsonl')!;
  assert.ok(loaded.heldStats);
  assert.equal(contextLabel(loaded), '6% ctx');
  // Without the compaction, only the measured turn selects the entry's own cache facts.
  const uncompacted: DerivedTitleEntry = { ...loaded, stats: { ...own, compactions: [] } };
  assert.equal(derivedTitleCacheStats(uncompacted), uncompacted.stats);
});

test('a Codex retained-context record releases the facts held over a compaction', () => {
  const source = path.join(folder(), 'compacted.jsonl');
  const row = (second: number, type: string, payload: object) =>
    JSON.stringify({ type, timestamp: `2026-01-01T00:00:0${second}Z`, payload }) + '\n';
  const usage = (input: number, output: number, total: number) =>
    ({ input_tokens: input, cached_input_tokens: 0, output_tokens: output, total_tokens: total }) as const;
  const tokens = (second: number, last: ReturnType<typeof usage>) =>
    row(second, 'event_msg', {
      type: 'token_count',
      info: { last_token_usage: last, total_token_usage: usage(100_000, 10, 100_010), model_context_window: 200_000 },
    });
  let entry: DerivedTitleEntry | undefined;
  const read = (...rows: string[]) => {
    fs.appendFileSync(source, rows.join(''));
    const { size } = fs.statSync(source);
    const facts = readCodexSessionActivity(source, 256 * 1024, {
      sessionId: 'compacted',
      meta: readCodexSessionMeta(source),
    }).stats!;
    entry = carryDerivedTitleFacts(entry, { ...title, mtimeMs: size, size, stats: facts });
    return { label: contextLabel(entry), held: entry.heldStats !== undefined };
  };
  assert.deepEqual(
    read(
      row(0, 'session_meta', { id: 'compacted' }),
      row(1, 'event_msg', { type: 'task_started', turn_id: 'turn', model_context_window: 200_000 }),
      row(1, 'event_msg', { type: 'user_message', message: 'work' }),
      row(2, 'turn_context', { turn_id: 'turn', model: 'gpt-6.1-sol' }),
      tokens(3, usage(100_000, 10, 100_010)),
    ),
    { label: '50% ctx', held: false },
  );
  assert.deepEqual(
    read(row(4, 'compacted', { message: '', replacement_history: [] })),
    { label: '50% ctx', held: true },
    'the compaction of the only measured turn holds no earlier facts',
  );
  assert.deepEqual(read(tokens(5, usage(0, 0, 20_000))), { label: '10% ctx', held: false }, 'the retained estimate');
  assert.deepEqual(read(tokens(6, usage(30_000, 10, 30_010))), { label: '15% ctx', held: false }, 'the next request');
});

test('a compaction ends the cache mark of a waiting turn, and a short read does not bring it back', () => {
  const now = 1_000_000;
  const priced: StatTurn = {
    ...stats.turns[0],
    startedAt: now - 1_000,
    endedAt: now,
    contextTokens: 300_000,
    contextRequest: { ...stats.turns[0].contextRequest!, at: now },
  };
  const waiting: StatTurn = { ...priced, startedAt: now + 1, endedAt: now + 1, contextTokens: 0, contextRequest: null };
  const compactions = [{ at: now + 2, contextAfter: 3, trigger: 'auto' as const, model: null }];
  const read = (previous: DerivedTitleEntry | undefined, mtimeMs: number, found: SessionStatFacts) =>
    carryDerivedTitleFacts(previous, { ...title, mtimeMs, size: mtimeMs, stats: found });
  const markOf = (entry: DerivedTitleEntry) => railCacheMarkOf(derivedTitleCacheStats(entry), now + 3);
  const replied = read(undefined, 100, { turns: [priced], compactions: [] });
  const warm = markOf(replied);
  assert.ok(warm);
  const prompted = read(replied, 200, { turns: [priced, waiting], compactions: [] });
  assert.deepEqual(markOf(prompted), warm);
  assert.equal(
    markOf(read(prompted, 300, { turns: [waiting], compactions })),
    null,
    'a short read with the compaction dated the held request by the waiting turn',
  );
  const compacted = read(prompted, 300, { turns: [priced, waiting], compactions });
  assert.equal(markOf(compacted), null);
  const short = read(compacted, 400, { turns: [waiting], compactions: [] });
  assert.equal(markOf(short), null, 'a short read brought back the mark from before the compaction');

  const shown = (timeline: { mtimeMs: number; size: number }) =>
    railCachesOf(
      { session: { mark: warm, ...timeline } },
      { session: markOf(short) },
      { session: derivedTitleCacheRevision(short) },
    ).session;
  assert.equal(shown({ mtimeMs: 200, size: 200 }), null, 'a timeline read from before the compaction kept its mark');
  assert.deepEqual(shown({ mtimeMs: 500, size: 500 }), warm, 'a later timeline read lost its mark');
});

test('cache facts rest on the revision of the read that found them', () => {
  const own = { mtimeMs: 12, size: 50 };
  const heldAt = { mtimeMs: 11, size: 40 };
  const entry = { ...title, ...own };
  const pending: SessionStatFacts = {
    turns: [{ ...stats.turns[0], startedAt: 30, endedAt: 30, contextTokens: 0, contextRequest: null }],
    compactions: [],
  };
  const failed: SessionStatFacts = { ...pending, turns: [{ ...pending.turns[0], error: true }] };
  const compaction = { at: 40, contextAfter: 3, trigger: 'manual' as const, model: null };
  const compacted: SessionStatFacts = {
    turns: [{ ...pending.turns[0], startedAt: 50, endedAt: 50 }],
    compactions: [compaction],
  };
  const held = { heldStats: stats, heldRevision: heldAt };
  const cases: [name: string, entry: DerivedTitleEntry, revision: typeof own | null][] = [
    ['current context', entry, own],
    [
      'a measured turn before a pending turn',
      { ...entry, stats: { ...pending, turns: [...stats.turns, ...pending.turns] } },
      own,
    ],
    ['held facts beside a pending turn', { ...entry, stats: pending, ...held }, heldAt],
    ['held facts without a revision', { ...entry, stats: pending, heldStats: stats }, null],
    ['held facts beside a tail with no prompt', { ...entry, stats: null, ...held }, heldAt],
    ['held facts beside a current failure', { ...entry, stats: failed, ...held }, own],
    ['held facts beside a later compaction', { ...entry, stats: compacted, ...held }, own],
    [
      'held facts beside an earlier compaction',
      { ...entry, stats: { ...pending, compactions: [{ ...compaction, at: 5 }] }, ...held },
      heldAt,
    ],
    ['a compaction without held facts', { ...entry, stats: compacted }, own],
    ['a pending turn without held facts', { ...entry, stats: pending }, null],
    ['no facts', { ...entry, stats: null }, null],
  ];
  for (const [name, entry, revision] of cases) {
    assert.deepEqual(derivedTitleCacheRevision(entry), revision, name);
    assert.equal(derivedTitleCacheCurrent(entry), revision === own, name);
  }
});

test('a stored Claude name survives a later metadata read that saw only a lower-ranked source', () => {
  const named: DerivedTitleEntry = {
    ...title,
    size: 100,
    label: 'Fix login flow',
    fullLabel: 'Fix login flow',
    nameSource: 'generated',
    foldedLabel: 'fix login flow',
  };
  const prompt: DerivedTitleEntry = {
    ...title,
    size: 200,
    label: 'retry',
    fullLabel: 'retry',
    nameSource: 'prompt',
    foldedLabel: 'retry',
  };
  const carried = carryDerivedTitleFacts(named, prompt);
  assert.deepEqual(
    [carried.label, carried.nameSource, carried.foldedLabel],
    ['Fix login flow', 'generated', 'fix login flow'],
  );
  const replaced = carryDerivedTitleFacts(named, { ...prompt, size: 50 });
  assert.equal(replaced.label, 'retry', 'a file that shrank is a new transcript');
});

test('a stored Claude name is dropped when the transcript at its path is replaced', () => {
  const named: DerivedTitleEntry = {
    ...title,
    size: 100,
    label: 'Owner',
    fullLabel: 'Owner',
    nameSource: 'custom',
    nameAt: 40,
    headKey: 'a',
  };
  const prompt: DerivedTitleEntry = {
    ...title,
    size: 200,
    label: 'typed',
    fullLabel: 'typed',
    nameSource: 'prompt',
    nameAt: 0,
    headKey: 'a',
  };
  assert.equal(carryDerivedTitleFacts(named, prompt).label, 'Owner');
  assert.equal(carryDerivedTitleFacts(named, { ...prompt, headKey: 'b' }).label, 'typed', 'a reused session id');
  const renamed = carryDerivedTitleFacts(named, {
    ...prompt,
    label: 'Renamed',
    fullLabel: 'Renamed',
    nameSource: 'custom',
    nameAt: 150,
  });
  assert.deepEqual([renamed.label, renamed.nameAt], ['Renamed', 150]);
  const lagging = carryDerivedTitleFacts(renamed, {
    ...prompt,
    label: 'Owner',
    fullLabel: 'Owner',
    nameSource: 'custom',
    nameAt: 40,
  });
  assert.equal(lagging.label, 'Renamed', 'a read that reached only the older record');
});

test('a held name survives a save and a load of the derived cache', () => {
  const file = path.join(tempDir('arc-derived-name-'), 'cache.json');
  const entry = withSessionName(
    {
      ...title,
      size: 100,
      label: 'typed',
      fullLabel: 'typed',
      nameSource: 'prompt',
      nameAt: 0,
      foldedLabel: 'typed',
      headKey: 'a',
    },
    { label: 'Rail row names', fullLabel: 'Rail row names', source: 'generated', at: 60 },
  );
  saveClaudeCache(file, new Map([['session.jsonl', entry]]));
  const loaded = loadClaudeCache(file).titles.get('session.jsonl');
  assert.deepEqual(
    [loaded?.label, loaded?.nameSource, loaded?.nameAt, loaded?.foldedLabel, loaded?.headKey],
    ['Rail row names', 'generated', 60, 'rail row names', 'a'],
  );
});

test('a child transcript drops a carried agent-run scan instead of reapplying it', () => {
  const staleScan: AgentRunScan = {
    bytes: 20,
    prompts: 0,
    finished: true,
    unattended: true,
    changedFile: false,
    deniedTool: false,
    command: false,
    bridgeSession: false,
    bg: false,
    person: false,
  };
  const cached: DerivedTitleEntry = { ...title, agentRun: false, agentRunScan: staleScan };
  const session = { agent: 'claude', size: 300_000, childTranscript: true as const };
  const reread: DerivedTitleEntry = { ...title, agentRun: true, size: 300_000, agentRunScan: undefined };
  const carried = carryDerivedTitleFacts(cached, reread, session);
  assert.equal(carried.agentRunScan, undefined, 'a child transcript still carries a stale agent-run scan forward');
});

test('rail enrichment for a child transcript past the metadata tail keeps the metadata reading and drops a stale scan', () => {
  const staleScan: AgentRunScan = {
    bytes: 20,
    prompts: 0,
    finished: true,
    unattended: true,
    changedFile: false,
    deniedTool: false,
    command: false,
    bridgeSession: false,
    bg: false,
    person: false,
  };
  const session = { agent: 'claude', size: CLAUDE_METADATA_TAIL_BYTES + 1024, childTranscript: true as const };
  const metadataEntry: DerivedTitleEntry = { ...title, agentRun: true };
  const found = withRailEnrichment(metadataEntry, title.starts!, scanForRailEnrichment(session, staleScan));
  assert.equal(
    found.agentRun,
    true,
    'a stale scan overrode the metadata reading for a child transcript past the metadata tail',
  );
  assert.equal(
    found.agentRunScan,
    undefined,
    'a stale scan survived rail enrichment for a child transcript past the metadata tail',
  );
});

// Build the progressive worker's metadata entry for one Claude transcript.
// Only an explicit true agent-run reading classifies the session as an agent run.
function metadataEntry(file: string): DerivedTitleEntry {
  const size = fs.statSync(file).size;
  const meta = readSessionMeta(file, CLAUDE_METADATA_TAIL_BYTES);
  return { ...title, size, agentRun: meta.agentRun === true, ...(meta.headKey ? { headKey: meta.headKey } : {}) };
}

// Return the session list buckets for one metadata entry.
function railBucketsOf(entry: DerivedTitleEntry): string[] {
  const now = new Date(2026, 0, 1).getTime();
  const card = { at: now, pinnedTop: false, current: false, archived: false, agentRun: entry.agentRun ?? false };
  return railBuckets([card], now).buckets.map((bucket) => bucket.id);
}

// Read transcript metadata, then scan beyond the metadata window when needed.
// Enrichment combines the metadata and scan before assigning session list buckets.
// Return the transcript size alongside its buckets.
function railBucketsOfTranscript(file: string): { size: number; buckets: string[] } {
  const entry = metadataEntry(file);
  const session = { agent: 'claude', size: entry.size };
  const scan = needsAgentRunScan(session) ? scanForAgentRun(file, entry.size) : undefined;
  const found = withRailEnrichment(entry, title.starts!, scanForRailEnrichment(session, scan));
  return { size: entry.size, buckets: railBucketsOf(found) };
}

function writeRunningTranscript(records: object[], tail = '\n'): string {
  const file = path.join(folder(), 'running.jsonl');
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + tail);
  return file;
}

const pastWindow = 'x'.repeat(CLAUDE_METADATA_TAIL_BYTES);

// Both sizes, so the tail reader answers for the small file and the whole-file scan for the
// large one.
const transcriptSizes = [
  { name: 'inside the metadata window', padding: 'ok' },
  { name: 'past the metadata window', padding: pastWindow },
];

// Return session list buckets for each generated transcript size.
// and whether each file is past the metadata window.
function railBucketsBySize(records: (padding: string) => object[]): {
  buckets: Record<string, string[]>;
  past: boolean[];
} {
  const read = transcriptSizes.map(({ name, padding }) => ({
    name,
    ...railBucketsOfTranscript(writeRunningTranscript(records(padding))),
  }));
  return {
    buckets: Object.fromEntries(read.map(({ name, buckets }) => [name, buckets])),
    past: read.map(({ size }) => size > CLAUDE_METADATA_TAIL_BYTES),
  };
}

const eachSize = (buckets: string[]) => Object.fromEntries(transcriptSizes.map(({ name }) => [name, buckets]));

test('a running SDK-only run files under Run by agents before its turn finishes', () => {
  const found = railBucketsBySize((padding) => runningSdkTranscript({ padding }));
  assert.deepEqual(found.past, [false, true], 'the running SDK transcripts do not straddle the metadata window');
  assert.deepEqual(found.buckets, eachSize(['agent']), 'a running SDK-only run filed under today');
});

test('a running SDK transcript whose prompt carries a human origin files under Today', () => {
  assert.deepEqual(
    railBucketsBySize((padding) => runningSdkTranscript({ padding, origin: { kind: 'human' } })).buckets,
    eachSize(['today']),
    'a panel-sent SDK session filed as a run',
  );
});

// A running transcript already files under Today because its turn has not finished, so that
// alone cannot show what a claude-vscode entrypoint does. Finishing the turn removes that
// confound: `personSignIn` locks a non-SDK entrypoint to a person on its first record, so a
// finished claude-vscode session still files under Today even though every other sign here
// reads as a run.
test('a finished claude-vscode session files under Today because its entrypoint locks a person', () => {
  const finished = (padding: string) => [
    ...runningSdkTranscript({ padding, entrypoint: 'claude-vscode' }),
    {
      type: 'assistant',
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, 3)).toISOString(),
      entrypoint: 'claude-vscode',
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Done.' }],
      },
    },
  ];
  assert.deepEqual(
    railBucketsBySize(finished).buckets,
    eachSize(['today']),
    'a finished claude-vscode session filed as a run',
  );
});

// `claude --bg` sends its first prompt with a human origin, often under an SDK entrypoint.
test('a running background session files under Today until its turn finishes', () => {
  const background = (padding: string) => {
    const [prompt, ...rest] = runningSdkTranscript({ padding, origin: { kind: 'human' } });
    return [{ ...prompt, sessionKind: 'bg' }, ...rest];
  };
  assert.deepEqual(
    railBucketsBySize(background).buckets,
    eachSize(['today']),
    'a running background session filed as a run',
  );
});

// A read can land while Claude Code is still writing the last record.
const halfWritten = '\n{"type":"assistant","message":{"role":"assi';

test('a running SDK-only run whose last record is half written files under Run by agents', () => {
  const file = writeRunningTranscript(runningSdkTranscript(), halfWritten);
  assert.deepEqual(
    railBucketsOfTranscript(file).buckets,
    ['agent'],
    'a half-written last record filed a running run under today',
  );
});

test('a running SDK-only run past the metadata window whose last record is half written files under Run by agents', () => {
  const found = railBucketsOfTranscript(
    writeRunningTranscript(runningSdkTranscript({ padding: pastWindow }), halfWritten),
  );
  assert.equal(found.size > CLAUDE_METADATA_TAIL_BYTES, true, 'the transcript fits the metadata window');
  assert.deepEqual(found.buckets, ['agent'], 'a half-written last record filed a large running run under today');
});

// Each append makes a new metadata entry before the rail enrichment scans the appended bytes.
test('a running SDK-only run past the metadata window stays under Run by agents while it grows', () => {
  const file = writeRunningTranscript(runningSdkTranscript({ padding: pastWindow }));
  const session = () => ({ agent: 'claude', size: fs.statSync(file).size });
  const first = metadataEntry(file);
  const scanned = withRailEnrichment(first, title.starts!, scanForAgentRun(file, first.size));
  assert.deepEqual(railBucketsOf(scanned), ['agent'], 'the scanned run filed under today');
  const append = (record: object) => {
    fs.appendFileSync(file, JSON.stringify(record) + '\n');
    return metadataEntry(file);
  };
  const grown = append({
    type: 'assistant',
    entrypoint: 'sdk-cli',
    message: {
      role: 'assistant',
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'git diff' } }],
    },
  });
  const carried = carryDerivedTitleFacts(scanned, grown, session());
  assert.deepEqual(
    railBucketsOf(carried),
    ['agent'],
    'an append filed the running run under today before the scan read it',
  );
  const rewritten = carryDerivedTitleFacts(scanned, { ...grown, headKey: 'another transcript' }, session());
  assert.deepEqual(railBucketsOf(rewritten), ['today'], 'a replaced transcript kept the run answer of the one before');
  const typed = append({
    type: 'user',
    entrypoint: 'sdk-cli',
    origin: { kind: 'human' },
    message: { role: 'user', content: [{ type: 'text', text: 'a person typed this' }] },
  });
  const held = carryDerivedTitleFacts(carried, typed, session());
  assert.deepEqual(railBucketsOf(held), ['agent'], 'a second append dropped the run answer before the scan read it');
  const rescanned = withRailEnrichment(held, title.starts!, scanForAgentRun(file, held.size, held.agentRunScan));
  assert.deepEqual(railBucketsOf(rescanned), ['today'], 'the scan kept a run answer past a typed prompt');
});

// A running SDK-only transcript retains its agent-run classification while crossing the metadata window.
// The small file receives its classification from the metadata tail without a scan.
// The larger metadata entry must retain that classification until the first scan completes.
test('a running SDK-only run crossing the metadata window stays under Run by agents until the first scan', () => {
  const file = writeRunningTranscript(runningSdkTranscript());
  const before = metadataEntry(file);
  assert.equal(before.agentRun, true, 'the running transcript inside the window was not read as a run');
  assert.equal(before.agentRunScan, undefined, 'the running transcript inside the window already carried a scan');
  fs.appendFileSync(
    file,
    JSON.stringify({
      type: 'user',
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: pastWindow }] },
    }) + '\n',
  );
  const grown = metadataEntry(file);
  assert.equal(grown.size > CLAUDE_METADATA_TAIL_BYTES, true, 'the append did not cross the metadata window');
  assert.equal(grown.agentRun, false, 'the grown entry answered a run on its own tail read past the window');
  const carried = carryDerivedTitleFacts(before, grown, { agent: 'claude', size: grown.size });
  assert.deepEqual(railBucketsOf(carried), ['agent'], 'the crossing append filed the running run under today');
});

// The no-scan carry only forwards a run answer while the file grows in place. Without that
// gate a replaced or shrunk transcript would keep a stale run answer indefinitely.
test('a run answer carried past the metadata window does not survive a replaced or shrunk transcript', () => {
  const file = writeRunningTranscript(runningSdkTranscript());
  const before = metadataEntry(file);
  fs.appendFileSync(
    file,
    JSON.stringify({
      type: 'user',
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: pastWindow }] },
    }) + '\n',
  );
  const grown = metadataEntry(file);
  const session = { agent: 'claude', size: grown.size };
  const carried = carryDerivedTitleFacts(before, grown, session);
  assert.deepEqual(railBucketsOf(carried), ['agent'], 'the crossing append did not carry the run answer to build from');

  const replaced = carryDerivedTitleFacts(carried, { ...grown, headKey: 'another transcript' }, session);
  assert.deepEqual(
    railBucketsOf(replaced),
    ['today'],
    'a replaced transcript carried a stale run answer past the window',
  );

  const shrunk = { ...grown, size: grown.size - 64 };
  assert.equal(
    shrunk.size > CLAUDE_METADATA_TAIL_BYTES,
    true,
    'the shrunk transcript no longer fits the case being tested',
  );
  const afterShrink = carryDerivedTitleFacts(carried, shrunk, { agent: 'claude', size: shrunk.size });
  assert.deepEqual(
    railBucketsOf(afterShrink),
    ['today'],
    'a shrunk transcript carried a stale run answer past the window',
  );
});

test('an agent-run scan that arrived through a stale worker read still carries its run answer to the next append', () => {
  const file = writeRunningTranscript(runningSdkTranscript({ padding: pastWindow }));
  const entry = metadataEntry(file);
  assert.equal(entry.agentRun, false, 'the tail read past the window answered anything but a person');
  const scan = scanForAgentRun(file, entry.size);
  assert.equal(scan.person, false, 'the scan found a person in a running SDK-only transcript');
  const stale = withAgentRunScanProgress(entry, scan);
  assert.ok(stale);
  assert.equal(stale.agentRun, false, 'a scan arriving through the stale path touched the agentRun field');
  const session = () => ({ agent: 'claude', size: fs.statSync(file).size });
  fs.appendFileSync(
    file,
    JSON.stringify({
      type: 'assistant',
      entrypoint: 'sdk-cli',
      message: {
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'git diff' } }],
      },
    }) + '\n',
  );
  const grown = metadataEntry(file);
  const carried = carryDerivedTitleFacts(stale, grown, session());
  assert.deepEqual(
    railBucketsOf(carried),
    ['agent'],
    'a run answer the scan itself found was lost because the entry it arrived on answered agentRun: false',
  );
});

test('a scan that found a person files under Today and stays there across the next append', () => {
  const file = writeRunningTranscript(runningSdkTranscript({ padding: pastWindow, origin: { kind: 'human' } }));
  const entry = metadataEntry(file);
  const scan = scanForAgentRun(file, entry.size);
  assert.equal(scan.person, true, 'the scan did not find the human-origin prompt past the metadata window');
  const scanned = withRailEnrichment(entry, title.starts!, scan);
  assert.deepEqual(railBucketsOf(scanned), ['today'], 'a scan that found a person filed the session under agent');
  const session = () => ({ agent: 'claude', size: fs.statSync(file).size });
  fs.appendFileSync(
    file,
    JSON.stringify({
      type: 'assistant',
      entrypoint: 'sdk-cli',
      message: {
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'git diff' } }],
      },
    }) + '\n',
  );
  const grown = metadataEntry(file);
  const carried = carryDerivedTitleFacts(scanned, grown, session());
  assert.deepEqual(
    railBucketsOf(carried),
    ['today'],
    'an append carried a run answer beside a scan that found a person',
  );
});

// A late first scan finds a human-origin prompt outside the metadata window.
// Two intervening metadata entries have retained agentRun: true without a scan.
// The scan's person classification must clear the carried agent-run value immediately.
test('a stale first scan that finds a person clears a previously carried run answer', () => {
  const file = writeRunningTranscript(runningSdkTranscript());
  const before = metadataEntry(file);
  const session = () => ({ agent: 'claude', size: fs.statSync(file).size });
  fs.appendFileSync(
    file,
    JSON.stringify({
      type: 'user',
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: pastWindow }] },
    }) + '\n',
  );
  const grown = metadataEntry(file);
  const carried = carryDerivedTitleFacts(before, grown, session());
  assert.deepEqual(railBucketsOf(carried), ['agent'], 'the crossing append did not carry a run answer to build from');

  fs.appendFileSync(
    file,
    JSON.stringify({
      type: 'user',
      entrypoint: 'sdk-cli',
      origin: { kind: 'human' },
      message: { role: 'user', content: [{ type: 'text', text: 'a person typed this' }] },
    }) + '\n',
  );
  const grownAgain = metadataEntry(file);
  const carriedAgain = carryDerivedTitleFacts(carried, grownAgain, session());
  assert.deepEqual(
    railBucketsOf(carriedAgain),
    ['agent'],
    'a second crossing append lost the carried run answer before the first scan ran',
  );

  const scan = scanForAgentRun(file, carriedAgain.size);
  assert.equal(scan.person, true, 'the first whole-file scan did not find the human-origin prompt');
  const stale = withAgentRunScanProgress(carriedAgain, scan);
  assert.ok(stale);
  assert.equal(
    stale.agentRun,
    false,
    'a person scan arriving through the stale path left a carried run answer standing',
  );
  assert.deepEqual(railBucketsOf(stale), ['today'], 'a stale scan that found a person still filed under agent');
});

// A Codex sessions tree with one rollout per id, each opened in the tree's own root.
function rolloutTree(count: number, opening: (id: string, root: string) => object = userOpening) {
  const root = tempDir('codex-openings-');
  const day = path.join(root, '2026', '09', '20');
  fs.mkdirSync(day, { recursive: true });
  const files = Array.from({ length: count }, (_, n) => {
    const id = `01a032c9-0000-7000-8000-${String(n).padStart(12, '0')}`;
    const file = path.join(day, `rollout-2026-09-20T10-00-00-${id}.jsonl`);
    const turn = { timestamp: '2026-09-20T10:00:01.000Z', type: 'event_msg', payload: { type: 'task_started' } };
    fs.writeFileSync(file, [JSON.stringify(opening(id, root)), JSON.stringify(turn), ''].join('\n'));
    return file;
  });
  return { root, files };
}

function userOpening(id: string, root: string): object {
  return {
    timestamp: '2026-09-20T10:00:00.000Z',
    type: 'session_meta',
    payload: { id, cwd: root, source: 'vscode', thread_source: 'user' },
  };
}

// A Codex opening cache whose every head read is counted.
function countingCodexMetas() {
  let reads = 0;
  const cache = new CodexMetaCache((file) => {
    reads += 1;
    return readCodexSessionMeta(file);
  });
  const list = (root: string, folders: string[]) => codexSessionFiles(root, folders, (file) => cache.get(file));
  return { cache, list, reads: () => reads };
}

function storedRows(cache: CodexMetaCache) {
  return cache.snapshot().map(([file, meta]) => ({ file, meta }));
}

test('a derived cache from an earlier version keeps Codex opening rows at the current Codex meta version', () => {
  const { root } = rolloutTree(3);
  const first = countingCodexMetas();
  first.list(root, [root]);
  assert.equal(first.reads(), 3);
  const file = path.join(folder(), 'cache.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: VERSION - 1,
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: storedRows(first.cache),
      titles: [],
    }),
  );
  const again = countingCodexMetas();
  again.cache.load(loadClaudeCache(file).codexMetas);
  assert.equal(again.list(root, [root]).sessions.length, 3);
  assert.equal(again.reads(), 0, 'a derived cache version bump read every rollout head again');
});

test('a second workspace with no cache partition reads no opening record the shared file holds', async () => {
  const { root } = rolloutTree(3);
  const shared = path.join(folder(), 'codex-openings.json');
  const first = countingCodexMetas();
  const listing = first.list(root, [root]);
  assert.ok(await saveCodexOpenings(shared, new Map(first.cache.snapshot()), listing.walked));
  const second = countingCodexMetas();
  const partition = path.join(folder(), 'second', 'derived-session-cache.json');
  second.cache.load(codexOpeningsAtStartup(shared, loadClaudeCache(partition).codexMetas).rows);
  assert.equal(second.list(root, [path.join(root, 'elsewhere')]).sessions.length, 0);
  assert.equal(second.reads(), 0, 'a workspace opened for the first time read every rollout head');
});

test('legacy workspace files discard opening rows with obsolete clocks', () => {
  const { root } = rolloutTree(3);
  const first = countingCodexMetas();
  first.list(root, [root]);
  const missing = path.join(folder(), 'codex-openings.json');
  for (const [version, reads] of [
    [29, 3],
    [28, 3],
    [27, 3],
    [26, 3],
  ]) {
    const workspace = path.join(folder(), 'derived-session-cache.json');
    fs.writeFileSync(
      workspace,
      JSON.stringify({ version, codexMetas: storedRows(first.cache), titles: [], claudeChildReferences: [] }),
    );
    const openings = codexOpeningsAtStartup(missing, loadClaudeCache(workspace).codexMetas);
    assert.equal(openings.seeded, true);
    const window = countingCodexMetas();
    window.cache.load(openings.rows);
    window.list(root, [root]);
    assert.equal(window.reads(), reads, `a version ${version} workspace file`);
  }
});

test('obsolete opening clocks rebuild guardian and delayed direct metadata', () => {
  for (const guardian of [true, false]) {
    const payloadClock = '2026-09-20T09:59:52.000Z';
    const { root, files } = rolloutTree(1, (id, cwd) => ({
      timestamp: '2026-09-20T10:00:00.000Z',
      type: 'session_meta',
      payload: {
        id,
        cwd,
        timestamp: payloadClock,
        thread_source: guardian ? 'guardian_review' : 'user',
        parent_thread_id: guardian ? 'parent' : undefined,
        source: guardian ? { subagent: { other: 'guardian' } } : 'vscode',
      },
    }));
    const current = readCodexSessionMeta(files[0]);
    assert.equal(current?.startedAt, Date.parse(payloadClock));
    const shared = path.join(folder(), 'codex-openings.json');
    const stale = { ...current, startedAt: current?.openedAt, replayBoundaryAt: current?.openedAt };
    fs.writeFileSync(shared, JSON.stringify({ codexMetaVersion: 1, codexMetas: [{ file: files[0], meta: stale }] }));
    const window = countingCodexMetas();
    window.cache.load(codexOpeningsAtStartup(shared, undefined).rows);
    const listing = window.list(root, [root]);
    assert.equal(window.reads(), 1, 'a row from an older Codex meta version was served');
    assert.equal(
      guardian ? listing.subagents[0]?.startedAt : window.cache.get(files[0])?.startedAt,
      Date.parse(payloadClock),
    );
    assert.equal(window.cache.get(files[0])?.replayBoundaryAt, Date.parse(payloadClock) + (guardian ? 4_000 : 0));
  }
});

test('literal native opening generation 2 rebuilds an unchanged delayed spawn clock', () => {
  const created = '2026-09-20T09:59:52.750Z';
  const { root, files } = rolloutTree(1, (id, cwd) => ({
    type: 'session_meta',
    timestamp: '2026-09-20T10:00:00.000Z',
    payload: {
      id,
      cwd,
      timestamp: created,
      session_id: 'parent',
      parent_thread_id: 'parent',
      thread_source: 'subagent',
      source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } },
    },
  }));
  const current = readCodexSessionMeta(files[0])!;
  const stale = { ...current, startedAt: current.openedAt, replayBoundaryAt: current.openedAt, nativeSpawnedAt: null };
  const shared = path.join(folder(), 'codex-openings.json');
  fs.writeFileSync(shared, JSON.stringify({ codexMetaVersion: 2, codexMetas: [{ file: files[0], meta: stale }] }));
  const window = countingCodexMetas();
  window.cache.load(codexOpeningsAtStartup(shared, undefined).rows);
  window.list(root, [root]);
  assert.equal(window.reads(), 1);
  assert.equal(window.cache.get(files[0])?.nativeSpawnedAt, Date.parse(created));
  assert.equal(window.cache.get(files[0])?.replayBoundaryAt, Date.parse(created) + 5000);
});

test('manual CLI compaction drops generation 45 running facts at unchanged EOF', () => {
  const directory = folder();
  const source = path.join(directory, 'compact.jsonl');
  const cache = path.join(directory, 'cache.json');
  const records = [
    {
      type: 'user',
      uuid: 'compact-opening',
      timestamp: '2026-10-07T09:17:51.416Z',
      message: { role: 'user', content: '/compact' },
    },
    {
      type: 'system',
      subtype: 'compact_boundary',
      timestamp: '2026-10-07T09:18:03.839Z',
      compactMetadata: { trigger: 'manual', preTokens: 62077, postTokens: 4336, durationMs: 12409 },
    },
    {
      type: 'user',
      isCompactSummary: true,
      timestamp: '2026-10-07T09:18:03.827Z',
      message: { role: 'user', content: 'Retained summary' },
    },
  ];
  fs.writeFileSync(source, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const before = fs.statSync(source);
  const stale: DerivedTitleEntry = {
    ...title,
    size: before.size,
    mtimeMs: before.mtimeMs,
    outcome: { finished: false, error: false, interrupted: false, endedAt: Date.parse(records[0].timestamp) },
  };
  fs.writeFileSync(cache, JSON.stringify({ version: 45, codexMetas: [], titles: [{ file: source, entry: stale }] }));
  const loaded = loadClaudeCache(cache);
  assert.equal(loaded.titles.size, 0);
  assert.equal(loaded.reuse?.reason, 'generation-mismatch');
  const fresh = { ...stale, outcome: readSessionMeta(source).outcome };
  assert.equal(fresh.outcome, null);
  saveClaudeCache(cache, [[source, fresh]]);
  assert.equal(loadClaudeCache(cache).titles.get(source)?.outcome, null);
  assert.equal(fs.statSync(source).size, before.size);
  assert.equal(fs.statSync(source).mtimeMs, before.mtimeMs);
});

test('literal native derived generation 38 discards saved missing-turn figures', () => {
  const file = path.join(folder(), 'cache.json');
  const stale = { ...title, stats: { turns: [], compactions: [] }, starts: { starts: [], whole: true } };
  for (const version of [38, 39, 40]) {
    fs.writeFileSync(
      file,
      JSON.stringify({ version, codexMetas: [], titles: [{ file: '/native.jsonl', entry: stale }] }),
    );
    const loaded = loadClaudeCache(file);
    assert.equal(loaded.titles.has('/native.jsonl'), false);
    assert.equal(loaded.carriedNames.get('/native.jsonl')?.label, title.label);
  }
});

test('literal native child-reference generation 22 discards an excluded dispatch cursor at unchanged EOF', () => {
  const directory = folder();
  const file = path.join(directory, 'native.jsonl');
  fs.writeFileSync(
    file,
    JSON.stringify({
      type: 'session_meta',
      timestamp: '2026-09-20T10:00:10Z',
      payload: {
        id: 'native',
        session_id: 'parent',
        parent_thread_id: 'parent',
        timestamp: '2026-09-20T10:00:00Z',
        thread_source: 'subagent',
        source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } },
      },
    }) +
      '\n' +
      [
        {
          type: 'event_msg',
          timestamp: '2026-09-20T10:00:11Z',
          payload: {
            type: 'task_started',
            turn_id: 'own',
            started_at: Date.parse('2026-09-20T10:00:01Z') / 1000,
          },
        },
        {
          type: 'turn_context',
          timestamp: '2026-09-20T10:00:12Z',
          payload: { turn_id: 'own', model: 'gpt-6-astra', effort: 'high' },
        },
        {
          type: 'event_msg',
          timestamp: '2026-09-20T10:00:13Z',
          payload: { type: 'item_completed', item: powershellDispatchExecution },
        },
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') +
      '\n',
  );
  const scan = scanCodexDispatchReferences(file, 'native');
  assert.equal(scan.references.length, 1);
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const cursor = {
    ...scan.cursor,
    openingTimestamp: Date.parse('2026-09-20T10:00:10Z'),
    nativeSpawnedAt: null,
    currentTurnCopied: true,
    candidates: [],
    pendingOwnershipTurnIds: [],
  };
  const entry = {
    parserVersion: 22,
    source: 'codex',
    sessionId: 'native',
    childTranscript: true,
    complete: true,
    visitedEof: true,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    dev: stat.dev,
    ino: stat.ino,
    references: [],
    cursor,
  };
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(
    cache,
    JSON.stringify({ version: VERSION, codexMetas: [], titles: [], claudeChildReferences: [{ file, entry }] }),
  );
  const loaded = loadClaudeCache(cache).claudeChildReferences;
  assert.equal(loaded.has(normalizeFsPath(file)), false);
  assert.equal(
    scanCodexDispatchReferences(file, 'native', loaded.get(normalizeFsPath(file))?.cursor ?? null).references.length,
    1,
  );
});

test('a deleted rollout stays gone when another window saved it earlier', async () => {
  const { root, files } = rolloutTree(3);
  const shared = path.join(folder(), 'codex-openings.json');
  const other = countingCodexMetas();
  const walked = other.list(root, [root]).walked;
  assert.ok(await saveCodexOpenings(shared, new Map(other.cache.snapshot()), walked));
  assert.equal(loadCodexOpenings(shared)?.size, 3);
  fs.unlinkSync(files[0]);
  const window = countingCodexMetas();
  window.cache.load(codexOpeningsAtStartup(shared, undefined).rows);
  const listing = window.list(root, [root]);
  for (const file of staleMetas(window.cache.keys(), listing.walked)) {
    window.cache.delete(file);
  }
  assert.ok(await saveCodexOpenings(shared, new Map(window.cache.snapshot()), listing.walked));
  const saved = loadCodexOpenings(shared);
  assert.equal(saved?.has(files[0]), false, 'the older file brought a deleted rollout back');
  assert.equal(saved?.size, fs.readdirSync(path.dirname(files[0])).length);
  // The first window saves again from its walk before the deletion.
  other.list(root, [root]);
  assert.ok(await saveCodexOpenings(shared, new Map(other.cache.snapshot()), walked));
  const after = loadCodexOpenings(shared);
  assert.equal(after?.has(files[0]), false, 'an older walk brought a deleted rollout back');
  assert.equal(after?.size, fs.readdirSync(path.dirname(files[0])).length);
});

test('two windows that judge one lock abandoned leave only one of them holding it', () => {
  const lock = path.join(folder(), 'codex-openings.json.lock');
  fs.writeFileSync(lock, 'a window that died');
  const abandoned = (Date.now() - CODEX_OPENINGS_LOCK_STALE_MS - 1_000) / 1000;
  fs.utimesSync(lock, abandoned, abandoned);
  let second: string | null = null;
  // The second window takes the lock between the first window's judgment and its removal.
  const first = takeCodexOpeningsLock(lock, Date.now(), () => {
    second = takeCodexOpeningsLock(lock, Date.now());
  });
  assert.notEqual(second, null, 'the second window did not take the abandoned lock');
  assert.equal(first, null, 'both windows hold the lock');
  assert.equal(fs.readFileSync(lock, 'utf8'), second);
});

test('a save whose file replacement fails releases the lock', async () => {
  const { root, files } = rolloutTree(1);
  const window = countingCodexMetas();
  const listing = window.list(root, [root]);
  const shared = path.join(folder(), 'codex-openings.json');
  const failing = () => {
    throw new Error('the replacement failed');
  };
  await assert.rejects(saveCodexOpenings(shared, new Map(window.cache.snapshot()), listing.walked, failing));
  assert.equal(fs.existsSync(`${shared}.lock`), false, 'a failed save kept the lock');
  assert.ok(await saveCodexOpenings(shared, new Map(window.cache.snapshot()), listing.walked));
  assert.deepEqual([...(loadCodexOpenings(shared)?.keys() ?? [])], files);
});

test('a save that finds the lock busy saves once the lock is free with no further checkpoint', async () => {
  // The frozen clock and the lock time keep the lock short of the takeover age.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  try {
    const { root, files } = rolloutTree(1);
    const window = countingCodexMetas();
    const shared = path.join(folder(), 'codex-openings.json');
    const writer = new CodexOpeningsWriter(shared, window.cache, false);
    writer.setWalk(window.list(root, [root]).walked);
    fs.writeFileSync(`${shared}.lock`, 'another window');
    const taken = Date.now() / 1000;
    fs.utimesSync(`${shared}.lock`, taken, taken);
    writer.write();
    await writer.settled();
    assert.equal(fs.existsSync(shared), false, 'a save wrote while another window held the lock');
    fs.unlinkSync(`${shared}.lock`);
    vi.advanceTimersByTime(CODEX_OPENINGS_RETRY_MS);
    await writer.settled();
    assert.deepEqual([...(loadCodexOpenings(shared)?.keys() ?? [])], files, 'the busy save never ran again');
    writer.dispose();
  } finally {
    vi.useRealTimers();
  }
});

test('a workspace seed reaches the shared file at the first save when the walk reads nothing new', async () => {
  const { root } = rolloutTree(3);
  const first = countingCodexMetas();
  first.list(root, [root]);
  const directory = folder();
  const shared = path.join(directory, 'codex-openings.json');
  const workspace = path.join(directory, 'derived-session-cache.json');
  // The workspace cache carries opening rows with the current clock classification.
  fs.writeFileSync(
    workspace,
    JSON.stringify({
      version: 29,
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: storedRows(first.cache),
      titles: [],
      claudeChildReferences: [],
    }),
  );
  const cached = loadClaudeCache(workspace);
  const openings = codexOpeningsAtStartup(shared, cached.codexMetas);
  const window = countingCodexMetas();
  window.cache.load(openings.rows);
  const writer = new CodexOpeningsWriter(shared, window.cache, openings.seeded);
  writer.setWalk(window.list(root, [root]).walked);
  assert.equal(window.reads(), 0);
  // The first checkpoint writes both files and removes the workspace opening seed.
  saveClaudeCache(workspace, cached.titles, cached.claudeChildReferences);
  writer.write();
  await writer.settled();
  assert.ok(writer.seedPersisted);
  const next = countingCodexMetas();
  next.cache.load(codexOpeningsAtStartup(shared, loadClaudeCache(workspace).codexMetas).rows);
  next.list(root, [root]);
  assert.equal(next.reads(), 0, 'the first checkpoint lost the rows the workspace file held');
});

test('a save skips a held lock and removes an abandoned one', async () => {
  const { root, files } = rolloutTree(1);
  const window = countingCodexMetas();
  const listing = window.list(root, [root]);
  const shared = path.join(folder(), 'codex-openings.json');
  const lock = `${shared}.lock`;
  fs.writeFileSync(lock, '');
  assert.equal(await saveCodexOpenings(shared, new Map(window.cache.snapshot()), listing.walked), false);
  assert.equal(fs.existsSync(shared), false, 'a save wrote while another window held the lock');
  const abandoned = (Date.now() - CODEX_OPENINGS_LOCK_STALE_MS - 1_000) / 1000;
  fs.utimesSync(lock, abandoned, abandoned);
  assert.equal(await saveCodexOpenings(shared, new Map(window.cache.snapshot()), listing.walked), true);
  assert.deepEqual([...(loadCodexOpenings(shared)?.keys() ?? [])], files);
  assert.equal(fs.existsSync(lock), false);
});

test('a holder paused past the stale age replaces nothing once another window took its lock over and saved', async () => {
  const paused = rolloutTree(1);
  const other = rolloutTree(1);
  const pausedWindow = countingCodexMetas();
  const pausedListing = pausedWindow.list(paused.root, [paused.root]);
  const otherWindow = countingCodexMetas();
  const otherListing = otherWindow.list(other.root, [other.root]);
  const shared = path.join(folder(), 'codex-openings.json');
  const lock = `${shared}.lock`;
  let tookOver = false;
  // The paused window stops in its merge, after it read the file and before it checks its
  // token. Its lock ages past the stale age, and the other window takes it over and saves.
  const pausedSave = await saveCodexOpenings(
    shared,
    new Map(pausedWindow.cache.snapshot()),
    pausedListing.walked,
    fs.renameSync,
    {
      ...CODEX_OPENINGS_FILE_IO,
      exists: async (rollout) => {
        if (!tookOver) {
          tookOver = true;
          const abandoned = (Date.now() - CODEX_OPENINGS_LOCK_STALE_MS - 1_000) / 1000;
          fs.utimesSync(lock, abandoned, abandoned);
          assert.equal(
            await saveCodexOpenings(shared, new Map(otherWindow.cache.snapshot()), otherListing.walked),
            true,
            'the other window never took the stale lock over',
          );
        }
        return fs.existsSync(rollout);
      },
    },
  );
  assert.ok(tookOver, 'the paused window never paused');
  assert.deepEqual(
    [...(loadCodexOpenings(shared)?.keys() ?? [])],
    other.files,
    "the paused holder replaced the file and lost the other window's rows",
  );
  assert.equal(pausedSave, false, 'a holder whose lock was taken reported its save as done');
  assert.equal(fs.existsSync(lock), false);
});

// One editor window that dies inside a stale-lock takeover. It exits in the removal of the
// abandoned lock, before or after the removal, the way a killed process stops.
const DYING_WINDOW_SCRIPT = `
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && path.extname(specifier) === '') {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const [modulePath, lock, death] = process.argv.slice(2);
const unlink = fs.unlinkSync;
fs.unlinkSync = (file) => {
  if (file === lock && death === 'before') {
    process.exit(9);
  }
  unlink(file);
  if (file === lock) {
    process.exit(9);
  }
};
syncBuiltinESMExports();
const { takeCodexOpeningsLock } = await import(pathToFileURL(modulePath).href);
takeCodexOpeningsLock(lock);
`;

test(
  'a window that dies inside a stale-lock takeover blocks no save past the stale age and leaves no guard',
  { tags: ['subprocess'] },
  async () => {
    const { root } = rolloutTree(1);
    const window = countingCodexMetas();
    const listing = window.list(root, [root]);
    const script = path.join(folder(), 'dying-window.mjs');
    fs.writeFileSync(script, DYING_WINDOW_SCRIPT);
    const age = (file: string) => {
      const abandoned = (Date.now() - CODEX_OPENINGS_LOCK_STALE_MS - 1_000) / 1000;
      fs.utimesSync(file, abandoned, abandoned);
    };
    for (const death of ['before', 'after']) {
      const directory = folder();
      const shared = path.join(directory, 'codex-openings.json');
      const lock = `${shared}.lock`;
      fs.writeFileSync(lock, 'a window that died holding the lock');
      age(lock);
      const code = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(process.execPath, [script, path.join(__dirname, 'codexopenings.ts'), lock, death], {
          stdio: 'ignore',
        });
        child.on('error', reject);
        child.on('exit', resolve);
      });
      assert.equal(code, 9, `${death}: the window did not die inside the takeover`);
      // Time passes, and every guard the dead window left ages past the stale age. The lock
      // keeps its time, because a guard is named for it.
      for (const name of fs.readdirSync(directory).filter((name) => name.endsWith('.takeover'))) {
        age(path.join(directory, name));
      }
      let saved = false;
      for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        saved = await saveCodexOpenings(shared, new Map(window.cache.snapshot()), listing.walked);
      }
      assert.ok(saved, `${death}: a window that died in a takeover blocked every later save`);
      assert.deepEqual(
        fs.readdirSync(directory).filter((name) => name.endsWith('.takeover')),
        [],
        `${death}: the guard of a window that died in a takeover stays beside the shared file`,
      );
    }
  },
);

// One editor window saving the shared file. It loads the file at startup, adds its own new
// rollout, and saves. The rename that commits its write waits until the other window has read
// the file or found the lock busy, so both windows read before either writes whenever nothing
// serializes them.
const WINDOW_SCRIPT = `
import { registerHooks } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

// The extension's sources import each other with no file extension.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && path.extname(specifier) === '') {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const [modulePath, shared, signals, self, peer, ownJson, walkedJson] = process.argv.slice(2);
const { loadCodexOpenings, saveCodexOpenings } = await import(pathToFileURL(modulePath).href);
const deadline = Date.now() + 20000;
const pause = new Int32Array(new SharedArrayBuffer(4));
function poll(done) {
  while (!done()) {
    if (Date.now() > deadline) {
      throw new Error(self + ' waited past its deadline');
    }
    Atomics.wait(pause, 0, 0, 5);
  }
}
const signal = (name) => fs.writeFileSync(path.join(signals, self + '.' + name), '');
const peerSaid = (name) => fs.existsSync(path.join(signals, peer + '.' + name));
const rows = new Map([...(loadCodexOpenings(shared) ?? new Map()), ...JSON.parse(ownJson)]);
const replace = (temporary, target) => {
  signal('read');
  poll(() => peerSaid('read') || peerSaid('busy'));
  fs.renameSync(temporary, target);
};
while (!(await saveCodexOpenings(shared, rows, JSON.parse(walkedJson), replace))) {
  signal('busy');
  if (Date.now() > deadline) {
    throw new Error(self + ' waited past its deadline');
  }
  Atomics.wait(pause, 0, 0, 5);
}
`;

test(
  'two windows that read the shared file before either saves both keep their new rows',
  { tags: ['subprocess'], timeout: 30_000 },
  async () => {
    const { root, files } = rolloutTree(4);
    const all = countingCodexMetas();
    all.list(root, [root]);
    const metas = new Map(all.cache.snapshot());
    const base = files.slice(0, 2);
    const shared = path.join(folder(), 'codex-openings.json');
    assert.ok(await saveCodexOpenings(shared, new Map(base.map((file) => [file, metas.get(file)!])), base));
    const signals = folder();
    const script = path.join(signals, 'window.mjs');
    fs.writeFileSync(script, WINDOW_SCRIPT);
    const window = (self: string, peer: string, own: string) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            script,
            path.join(__dirname, 'codexopenings.ts'),
            shared,
            signals,
            self,
            peer,
            JSON.stringify([[own, metas.get(own)]]),
            JSON.stringify([...base, own]),
          ],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        );
        let stderr = '';
        child.stderr.on('data', (chunk) => (stderr += String(chunk)));
        child.on('error', reject);
        child.on('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`window ${self} exited ${code}: ${stderr}`)),
        );
      });
    await Promise.all([window('a', 'b', files[2]), window('b', 'a', files[3])]);
    assert.deepEqual([...(loadCodexOpenings(shared)?.keys() ?? [])].sort(), [...files].sort());
  },
);

test('version 42 null Bedrock lifetimes rebuild and persist with unchanged source statistics', async () => {
  const { readCodexSession } = await import('./codex.ts');
  const { sessionStatFactsOf } = await import('./transcript.ts');
  for (const version of [41, 42]) {
    const directory = folder();
    const source = path.join(directory, 'bedrock.jsonl');
    const cache = path.join(directory, 'cache.json');
    const at = '2026-10-01T00:00:00Z';
    const records = [
      {
        type: 'session_meta',
        timestamp: at,
        payload: { id: 'sess', cwd: directory, model_provider: 'amazon-bedrock' },
      },
      { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id: 't1' } },
      { type: 'turn_context', timestamp: at, payload: { turn_id: 't1', model: 'openai.gpt-6.1-sol' } },
      { type: 'event_msg', timestamp: at, payload: { type: 'user_message', message: 'prompt' } },
      {
        type: 'event_msg',
        timestamp: at,
        payload: {
          type: 'token_count',
          info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 1000, output_tokens: 10 } },
        },
      },
      { type: 'event_msg', timestamp: at, payload: { type: 'task_complete', turn_id: 't1' } },
    ];
    fs.writeFileSync(source, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const before = fs.statSync(source);
    const fresh = sessionStatFactsOf(readCodexSession(source, 'sess'));
    assert.ok(fresh);
    assert.equal(fresh.turns[0].contextRequest?.lifetime, '30m');
    const stale = {
      ...title,
      size: before.size,
      mtimeMs: before.mtimeMs,
      stats: {
        ...fresh,
        turns: fresh.turns.map((turn) => ({ ...turn, contextRequest: { ...turn.contextRequest!, lifetime: null } })),
      },
    };
    fs.writeFileSync(cache, JSON.stringify({ version, codexMetas: [], titles: [{ file: source, entry: stale }] }));
    const loaded = loadClaudeCache(cache);
    assert.equal(loaded.titles.size, 0);
    assert.equal(loaded.reuse?.reason, 'generation-mismatch');
    const rebuilt = { ...stale, stats: sessionStatFactsOf(readCodexSession(source, 'sess')) };
    saveClaudeCache(cache, [[source, rebuilt]]);
    const persisted = loadClaudeCache(cache).titles.get(source);
    assert.equal(persisted?.stats?.turns[0].contextRequest?.lifetime, '30m');
    assert.equal(persisted?.size, before.size);
    assert.equal(persisted?.mtimeMs, before.mtimeMs);
    assert.equal(fs.statSync(source).size, before.size);
    assert.equal(fs.statSync(source).mtimeMs, before.mtimeMs);
    assert.deepEqual(JSON.parse(fs.readFileSync(cache, 'utf8')).metadataGenerations, METADATA_GENERATIONS);
  }
});

test('Bedrock Astra discards literal derived generation 44 and rebuilds unchanged short-request source facts', async () => {
  const { readCodexSession } = await import('./codex.ts');
  const { sessionStatFactsOf } = await import('./transcript.ts');
  const directory = folder();
  const source = path.join(directory, 'rollout-astra.jsonl');
  const cache = path.join(directory, 'cache.json');
  fs.writeFileSync(
    source,
    bedrockAstraRecords()
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const clock = new Date('2026-10-06T20:00:00Z');
  fs.utimesSync(source, clock, clock);
  const before = fs.statSync(source);
  const fresh = sessionStatFactsOf(readCodexSession(source, 'bedrock-astra-parent'));
  assert.ok(fresh);
  const usage = fresh.turns[0].usage;
  assert.equal(usage.requests, 33);
  assert.ok(usage.input + usage.cacheRead + (usage.cacheWrite30m ?? 0) > 272_000);
  assert.equal(usage.byContextBand?.short?.requests, 33);
  const stale: DerivedTitleEntry = {
    ...title,
    size: before.size,
    mtimeMs: before.mtimeMs,
    stats: {
      ...fresh,
      turns: fresh.turns.map((turn) => ({
        ...turn,
        contextWindow: null,
        contextRequest: null,
        usage: { ...turn.usage, byContextBand: undefined },
      })),
    },
  };
  fs.writeFileSync(cache, JSON.stringify({ version: 44, codexMetas: [], titles: [{ file: source, entry: stale }] }));
  const loaded = loadClaudeCache(cache);
  assert.equal(loaded.titles.size, 0);
  assert.equal(loaded.reuse?.reason, 'generation-mismatch');
  assert.deepEqual(loaded.carriedNames.get(source), { label: title.label, fullLabel: title.fullLabel });
  const rebuilt = { ...stale, stats: sessionStatFactsOf(readCodexSession(source, 'bedrock-astra-parent')) };
  saveClaudeCache(cache, [[source, rebuilt]]);
  const persisted = loadClaudeCache(cache).titles.get(source);
  assert.equal(persisted?.stats?.turns[0].contextWindow, 258_400);
  assert.equal(persisted?.stats?.turns[0].contextRequest?.lifetime, null);
  assert.equal(persisted?.stats?.turns[0].usage.byContextBand?.short?.requests, 33);
  assert.equal(persisted?.size, before.size);
  assert.equal(persisted?.mtimeMs, before.mtimeMs);
  assert.equal(fs.statSync(source).size, before.size);
  assert.equal(fs.statSync(source).mtimeMs, before.mtimeMs);
});

test('derived cache retains global Bedrock request effort without changing pricing class', () => {
  const file = path.join(folder(), 'cache.json');
  const saved = {
    ...title,
    stats: {
      ...stats,
      turns: [
        {
          ...stats.turns[0],
          contextRequest: { ...stats.turns[0].contextRequest!, effort: 'high', bedrock: true, inferenceClass: null },
        },
      ],
    },
  };
  saveClaudeCache(file, [['/session.jsonl', saved]]);
  assert.deepEqual(loadClaudeCache(file).titles.get('/session.jsonl'), saved);
});

// These families retain different semantic dependencies across quiet-source restarts.
test('cache family admission and format fallback preserve only qualified facts', async () => {
  const root = folder();
  const current = path.join(root, 'derived-session-cache-v2.json');
  const legacy = path.join(root, 'derived-session-cache.json');
  const file = path.join(root, 'parent.jsonl');
  fs.writeFileSync(file, '{"type":"ignored","text":"' + 'x'.repeat(100000) + '"}\n');
  const scan = await scanClaudeRelationshipQuantum({ file, sessionId: 'parent' }, undefined, 32768);
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'claude',
    sessionId: 'parent',
    ...scan.cursor.evidence!.provisional,
    childTranscript: false,
    references: [],
    complete: false,
    claudeCursor: scan.cursor,
  };
  saveClaudeCache(current, [[file, title]], [[file, entry]]);
  const supported = JSON.parse(fs.readFileSync(current, 'utf8'));
  const old = { version: 63, titles: supported.titles, claudeChildReferences: supported.claudeChildReferences };
  const legacyBytes = JSON.stringify(old);
  fs.writeFileSync(legacy, legacyBytes);
  const read = (value: unknown) => {
    fs.writeFileSync(current, JSON.stringify(value));
    return loadClaudeCache(current, legacy);
  };
  const mismatch = read({
    ...supported,
    metadataGenerations: { ...METADATA_GENERATIONS, claude: METADATA_GENERATIONS.claude - 1 },
  });
  assert.equal(mismatch.titles.size, 0);
  assert.equal(mismatch.carriedNames.get(file)?.label, title.label);
  assert.deepEqual(mismatch.claudeChildReferences.get(normalizeFsPath(file)), entry);
  assert.equal(read({ ...supported, titles: null }).claudeChildReferences.size, 1);
  assert.equal(read({ ...supported, claudeChildReferences: null }).titles.size, 1);
  const discovery = {
    compatibility: discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    epoch: 'qualified',
    parents: [],
    catalog: [],
    repositoryRoots: [root],
    completed: [],
    position: 0,
    sequence: 1,
  };
  assert.ok(read({ ...supported, discovery }).discovery);
  const rejected = read({
    ...supported,
    discovery,
    claudeChildReferences: [{ file, entry: { ...entry, parserVersion: 25 } }],
  });
  assert.equal(rejected.titles.size, 1);
  assert.equal(rejected.claudeChildReferences.size, 0);
  assert.equal(rejected.discovery, undefined, 'a rejected relationship retained dependent discovery');
  assert.equal(read({ ...supported, discovery: { ...discovery, compatibility: undefined } }).discovery, undefined);
  assert.equal(read({ ...supported, formatVersion: 9 }).titles.size, 0);
  fs.writeFileSync(current, '{');
  assert.equal(loadClaudeCache(current, legacy).carriedNames.size, 0, 'corruption revived legacy names');
  assert.equal(loadClaudeCache(current, legacy).titles.size, 0, 'corruption revived legacy metadata');
  assert.equal(
    loadClaudeCache(current, legacy).claudeChildReferences.size,
    0,
    'corruption revived legacy relationships',
  );
  const directory = path.join(root, 'directory');
  fs.mkdirSync(directory);
  assert.equal(loadClaudeCache(directory, legacy).titles.size, 0, 'a failed read revived legacy metadata');
  fs.unlinkSync(current);
  const imported = loadClaudeCache(current, legacy);
  assert.equal(imported.migrationPending, true);
  assert.equal(imported.claudeChildReferences.size, 1);
  assert.equal(imported.titles.size, 0, `legacy metadata 63 survived generation ${VERSION}`);
  fs.writeFileSync(legacy, JSON.stringify({ ...old, version: LEGACY_GENERATION }));
  const main64 = loadClaudeCache(current, legacy);
  assert.equal(main64.titles.size, 0, `legacy metadata ${LEGACY_GENERATION} survived generation ${VERSION}`);
  assert.equal(main64.carriedNames.size, 1);
  assert.equal(main64.claudeChildReferences.size, 1);
  fs.writeFileSync(legacy, JSON.stringify({ ...old, version: 62 }));
  assert.equal(
    loadClaudeCache(current, legacy).claudeChildReferences.size,
    0,
    'unknown legacy rows acquired compatibility',
  );
  fs.writeFileSync(legacy, legacyBytes);
  saveClaudeCache(current, [], imported.claudeChildReferences);
  assert.equal(loadClaudeCache(current, legacy).carriedNames.size, 0, 'a removed name returned beside legacy data');
  assert.equal(fs.readFileSync(legacy, 'utf8'), legacyBytes);
});

test('v1 import keeps each agent by its own generation through migration, restarts, and an older writer', async () => {
  const root = folder();
  const current = path.join(root, 'derived-session-cache-v2.json');
  const previous = path.join(root, 'derived-session-cache-v1.json');
  const legacy = path.join(root, 'derived-session-cache.json');
  const claudeFile = path.join(root, 'claude.jsonl');
  const codexFile = path.join(root, 'codex.jsonl');
  const strayFile = path.join(root, 'stray.jsonl');
  const agents = new Map<string, 'claude' | 'codex'>([
    [claudeFile, 'claude'],
    [codexFile, 'codex'],
  ]);
  const agentOf = (file: string) => agents.get(file) ?? null;
  const named = (label: string): DerivedTitleEntry => ({ ...title, label, fullLabel: label });
  fs.writeFileSync(claudeFile, '{"type":"ignored","text":"' + 'x'.repeat(100000) + '"}\n');
  const scan = await scanClaudeRelationshipQuantum({ file: claudeFile, sessionId: 'parent' }, undefined, 32768);
  const relationship: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'claude',
    sessionId: 'parent',
    ...scan.cursor.evidence!.provisional,
    childTranscript: false,
    references: [],
    complete: false,
    claudeCursor: scan.cursor,
  };
  const v1 = (metadataVersion: number) =>
    JSON.stringify({
      formatVersion: 1,
      metadataVersion,
      titles: [
        { file: claudeFile, entry: named('Claude') },
        { file: codexFile, entry: named('Codex') },
        { file: strayFile, entry: named('Stray') },
      ],
      claudeChildReferences: [{ file: claudeFile, entry: relationship }],
      carriedNames: [],
    });
  const load = () => loadDerivedCache(current, { previous, legacy, agentOf });
  const labels = new Map([
    [claudeFile, 'Claude'],
    [codexFile, 'Codex'],
    [strayFile, 'Stray'],
  ]);
  fs.writeFileSync(legacy, JSON.stringify({ version: 63, titles: [], claudeChildReferences: [] }));
  for (const [version, kept] of [
    [70, []],
    [71, []],
    [72, []],
    [69, []],
    [73, []],
  ] as const) {
    fs.writeFileSync(previous, v1(version));
    const loaded = load();
    assert.equal(loaded.reuse?.source, 'previous');
    assert.deepEqual([...loaded.titles.keys()], kept, `shared version ${version}`);
    for (const [file, label] of labels) {
      if (!loaded.titles.has(file)) assert.equal(loaded.carriedNames.get(file)?.label, label, `${label} lost its name`);
    }
    assert.deepEqual(loaded.claudeChildReferences.get(normalizeFsPath(claudeFile)), relationship);
    assert.equal(loaded.migrationPending, true);
  }
  fs.writeFileSync(previous, v1(71));
  const previousBytes = fs.readFileSync(previous, 'utf8');
  const first = load();
  assert.throws(() =>
    saveDerivedCache(
      current,
      first.titles,
      first.claudeChildReferences,
      first.carriedNames,
      () => {
        throw new Error('interrupted');
      },
      undefined,
      [],
      agentOf,
    ),
  );
  assert.equal(fs.existsSync(current), false);
  const second = load();
  assert.deepEqual([...second.titles.keys()], [], 'an interrupted migration kept stale metadata');
  assert.deepEqual(second.claudeChildReferences.get(normalizeFsPath(claudeFile))?.claudeCursor, scan.cursor);
  saveDerivedCache(
    current,
    second.titles,
    second.claudeChildReferences,
    second.carriedNames,
    undefined,
    undefined,
    [],
    agentOf,
  );
  assert.equal(fs.readFileSync(previous, 'utf8'), previousBytes, 'migration rewrote the rollback file');
  const saved = JSON.parse(fs.readFileSync(current, 'utf8'));
  assert.equal(saved.formatVersion, 2);
  assert.deepEqual(saved.metadataGenerations, METADATA_GENERATIONS);
  assert.deepEqual(
    saved.titles.map((row: { file: string; agent: string }) => [row.file, row.agent]),
    [],
  );
  // An older window keeps writing the previous file after migration.
  fs.writeFileSync(previous, v1(71));
  const restarted = load();
  assert.equal(restarted.reuse?.source, 'current');
  assert.equal(restarted.migrationPending, false);
  assert.deepEqual([...restarted.titles.keys()], [], 'an older writer restored stale metadata');
  assert.equal(restarted.carriedNames.get(codexFile)?.label, 'Codex');
  assert.equal(restarted.carriedNames.get(claudeFile)?.label, 'Claude');
  assert.deepEqual(restarted.claudeChildReferences.get(normalizeFsPath(claudeFile))?.claudeCursor, scan.cursor);
  saveDerivedCache(
    current,
    [
      [claudeFile, named('Claude')],
      [codexFile, named('Codex')],
    ],
    [],
    [],
    undefined,
    undefined,
    [],
    agentOf,
  );
  const both = JSON.parse(fs.readFileSync(current, 'utf8'));
  for (const [agent, survivor] of [
    ['codex', claudeFile],
    ['claude', codexFile],
  ] as const) {
    const generations = { ...METADATA_GENERATIONS, [agent]: METADATA_GENERATIONS[agent] + 1 };
    const loaded = loadDerivedCache(current, { previous, agentOf }, generations);
    assert.deepEqual([...loaded.titles.keys()], [survivor], `a ${agent}-only change kept the wrong entries`);
    assert.equal(loaded.reuse?.rejectedTitles, 1);
  }
  // Codex generation 75 saved a successful `claude -p` run as failed.
  fs.writeFileSync(current, JSON.stringify({ ...both, metadataGenerations: { ...METADATA_GENERATIONS, codex: 75 } }));
  assert.deepEqual([...load().titles.keys()], [claudeFile]);
  fs.writeFileSync(current, JSON.stringify(both));
  const shared = loadDerivedCache(
    current,
    { previous, agentOf },
    { claude: METADATA_GENERATIONS.claude + 1, codex: METADATA_GENERATIONS.codex + 1 },
  );
  assert.equal(shared.titles.size, 0);
  assert.equal(shared.reuse?.reason, 'generation-mismatch');
  assert.equal(shared.carriedNames.size, 2);
  const rows = (titles: unknown[]) => {
    fs.writeFileSync(current, JSON.stringify({ ...both, titles }));
    return load();
  };
  const swapped = rows(
    both.titles.map((row: { agent: string }) => ({ ...row, agent: row.agent === 'claude' ? 'codex' : 'claude' })),
  );
  assert.equal(swapped.titles.size, 0, 'a conflicting agent admitted metadata');
  assert.equal(swapped.carriedNames.size, 2);
  assert.equal(rows(both.titles.map(({ agent: _agent, ...row }: { agent: string }) => row)).titles.size, 0);
  saveDerivedCache(current, [[strayFile, named('Stray')]], [], [], undefined, undefined, [], agentOf);
  assert.deepEqual(JSON.parse(fs.readFileSync(current, 'utf8')).titles, [], 'an entry without an agent was saved');
  assert.equal(load().carriedNames.get(strayFile)?.label, 'Stray');
  for (const text of [
    '{',
    JSON.stringify({ ...both, formatVersion: 3 }),
    JSON.stringify({ ...both, formatVersion: 1, metadataVersion: 71 }),
  ]) {
    fs.writeFileSync(current, text);
    const damaged = load();
    assert.equal(damaged.titles.size, 0, 'a damaged current file revived older metadata');
    assert.equal(damaged.carriedNames.size, 0, 'a damaged current file revived older names');
    assert.equal(damaged.claudeChildReferences.size, 0, 'a damaged current file revived older relationships');
  }
});

test('Codex cursor eviction discards dependent discovery while retaining the source row', async () => {
  const root = folder();
  const file = path.join(root, 'partial.jsonl');
  const cache = path.join(root, 'cache.json');
  fs.writeFileSync(file, JSON.stringify({ type: 'ignored', text: 'x'.repeat(100000) }) + '\n');
  const scan = await scanCodexDispatchReferencesAsync(file, 'parent', null, 32768);
  assert.ok(scan.cursor.offset > 0 && scan.cursor.offset < fs.statSync(file).size);
  const entry: ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'codex',
    sessionId: 'parent',
    ...scan.cursor.evidence!.provisional,
    childTranscript: false,
    references: [],
    complete: false,
    cursor: scan.cursor,
  };
  const discovery = {
    compatibility: discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    epoch: 'evicted-cursor',
    parents: [],
    catalog: [],
    repositoryRoots: [root],
    completed: [],
    position: 1,
    sequence: 1,
  };
  const serialized = JSON.stringify(scan.cursor);
  const byteLength = Buffer.byteLength;
  const size = vi
    .spyOn(Buffer, 'byteLength')
    .mockImplementation((value, encoding) => (value === serialized ? 65 * 1024 * 1024 : byteLength(value, encoding)));
  try {
    saveClaudeCache(cache, [], [[file, entry]], [], undefined, discovery);
  } finally {
    size.mockRestore();
  }
  const loaded = loadClaudeCache(cache);
  assert.equal(loaded.claudeChildReferences.size, 1);
  assert.equal(loaded.claudeChildReferences.get(normalizeFsPath(file))?.cursor, undefined);
  assert.equal(loaded.discovery, undefined, 'an evicted partial cursor retained its scheduler');
});

const openingsOf = (rows: Record<string, unknown>) =>
  new Map(Object.entries(rows)) as unknown as ReadonlyMap<string, SavedClaudeOpening>;

test('the derived cache keeps saved Claude openings of the current rules version and only those', () => {
  const cache = path.join(folder(), 'cache.json');
  const parent = { cwd: '/repo', size: 400, mtimeMs: 5, dev: '7', ino: '9' };
  const noInode = { cwd: '/repo', size: 400, mtimeMs: 6 };
  const child = { cwd: '/repo/nested', size: 100, mtimeMs: 7, dev: 7, ino: 11 };
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, undefined, undefined, undefined, {
    parents: openingsOf({
      '/repo/parent.jsonl': parent,
      '/repo/no-inode.jsonl': noInode,
      '/repo/no-cwd.jsonl': { ...parent, cwd: '' },
      '/repo/no-size.jsonl': { ...parent, size: undefined },
    }),
    children: openingsOf({ '/repo/agent-child.jsonl': child }),
  });
  const loaded = loadClaudeCache(cache).claudeOpenings!;
  assert.deepEqual(
    [...loaded.parents].sort(([a], [b]) => a.localeCompare(b)),
    [
      ['/repo/no-inode.jsonl', noInode],
      ['/repo/parent.jsonl', parent],
    ],
    'a saved opening was lost, or an opening without a working directory or stat was saved',
  );
  assert.deepEqual([...loaded.children], [['/repo/agent-child.jsonl', child]]);

  const stored = JSON.parse(fs.readFileSync(cache, 'utf8'));
  fs.writeFileSync(
    cache,
    JSON.stringify({
      ...stored,
      claudeOpenings: { ...stored.claudeOpenings, rulesVersion: CLAUDE_OPENINGS_RULES_VERSION + 1 },
    }),
  );
  assert.equal(loadClaudeCache(cache).claudeOpenings?.parents.size, 0, 'openings of another rules version were loaded');

  // A file that a build without saved openings wrote has no openings field.
  const { claudeOpenings: _openings, ...older } = stored;
  fs.writeFileSync(cache, JSON.stringify(older));
  const reloaded = loadClaudeCache(cache);
  assert.equal(reloaded.reuse?.reason, 'reused', 'the older cache file was not reused');
  assert.equal(reloaded.claudeOpenings?.parents.size, 0, 'an older cache file loaded an opening');
  assert.equal(reloaded.claudeOpenings?.children.size, 0, 'an older cache file loaded an opening');
});

test('the derived cache keeps the saved Claude openings of the most recently modified files up to its limit', () => {
  const cache = path.join(folder(), 'cache.json');
  const rows = Object.fromEntries(
    Array.from({ length: MAX_SAVED_CLAUDE_OPENINGS + 2 }, (_, index) => [
      `/repo/${index}.jsonl`,
      { cwd: '/repo', size: 1, mtimeMs: index, dev: '7', ino: String(index + 1) },
    ]),
  );
  saveClaudeCache(cache, [], [], [], undefined, undefined, [], undefined, undefined, undefined, undefined, {
    parents: openingsOf(rows),
    children: new Map(),
  });
  const kept = loadClaudeCache(cache).claudeOpenings!.parents;
  assert.equal(kept.size, MAX_SAVED_CLAUDE_OPENINGS);
  assert.equal(kept.has('/repo/0.jsonl'), false, 'the oldest opening stayed past the limit');
  assert.equal(kept.has(`/repo/${MAX_SAVED_CLAUDE_OPENINGS + 1}.jsonl`), true, 'the newest opening left the cache');
});

test.each([
  { platform: 'win32', dev: '4', ino: undefined, identityRefused: false, backwardsRefused: true },
  { platform: 'darwin', dev: 5, ino: 11, identityRefused: true, backwardsRefused: false },
  { platform: 'linux', dev: '6', ino: '18446744073709551557', identityRefused: true, backwardsRefused: false },
])('a saved opening follows the $platform file identity', ({ dev, ino, identityRefused, backwardsRefused }) => {
  const saved = { size: 1000, mtimeMs: 2000, dev, ino };
  const current = (stat: Partial<typeof saved> & { ino?: string | number }) =>
    savedOpeningCurrent(saved, { ...saved, ...stat });
  assert.equal(current({}), true, 'an unchanged file');
  assert.equal(current({ size: 1100, mtimeMs: 2100 }), true, 'an append');
  assert.equal(current({ dev: String(dev) }), true, 'the same device in another form');
  assert.equal(current({ size: 900 }), false, 'a shrunk file');
  assert.equal(current({ mtimeMs: 2100 }), false, 'a rewrite at the same size');
  assert.equal(current({ size: 1100, mtimeMs: 1900 }), !backwardsRefused, 'growth with a backwards modification time');
  assert.equal(current({ dev: '9' }), !identityRefused, 'a changed device');
  if (ino !== undefined) assert.equal(current({ ino: '99' }), false, 'a replaced file with a new inode');
  assert.equal(current({ ino: undefined }), ino === undefined, 'a saved inode with none in the current stat');
  assert.equal(savedParentOpeningCurrent(saved, saved), true, 'an unchanged parent transcript');
  assert.equal(
    savedParentOpeningCurrent(saved, { ...saved, size: 1100, mtimeMs: 2100 }),
    ino !== undefined,
    'a parent transcript that grew',
  );
  if (ino === undefined) {
    assert.equal(current({ ino: 77 }), true, 'a current inode at the recorded stat');
    assert.equal(current({ ino: 77, size: 1100, mtimeMs: 2100 }), false, 'a current inode with growth');
  }
});

test('a source set past the saved limit removes the saved file, so the next start holds no set', () => {
  const file = path.join(tempDir('saved-spend-limit-'), SAVED_SPEND_SOURCES_FILE);
  const source = (at: number) => ({ sessionId: `s${at}`, file: `s${at}.jsonl`, primary: true });
  const set = {
    version: SAVED_SPEND_SOURCES_VERSION,
    scope: '[]',
    compatibility: 'c',
    sources: [source(0)],
    files: [],
  };
  saveSavedSpendSources(file, set);
  assert.deepEqual(loadSavedSpendSources(file).sources?.sources, [source(0)], 'the first set was not saved');
  saveSavedSpendSources(file, {
    ...set,
    sources: Array.from({ length: MAX_SAVED_SPEND_SOURCES + 1 }, (_unused, at) => source(at)),
  });
  assert.deepEqual(loadSavedSpendSources(file), {}, 'a set past the limit left the older set in place');
});

test('relationship load rejection names the provider and parser path stamp cursor or state', async () => {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const root = folder();
  const cache = path.join(root, 'cache.json');
  for (const agent of ['claude', 'codex'] as const) {
    const file = path.join(root, `${agent}.jsonl`);
    fs.writeFileSync(file, '{"type":"ignored"}\n');
    const scan =
      agent === 'claude'
        ? await scanClaudeRelationshipQuantum({ file, sessionId: 'parent' }, undefined, 65536)
        : await scanCodexDispatchReferencesAsync(file, 'parent', null, 65536);
    const entry = {
      parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
      source: agent,
      sessionId: 'parent',
      childTranscript: false,
      references: [],
      complete: true,
      ...revisionOf(fs.statSync(file, { bigint: true })),
      ...(agent === 'claude' ? { claudeCursor: scan.cursor } : { cursor: scan.cursor }),
    };
    saveDerivedCache(cache, [], [[file, entry as ClaudeChildReferenceCacheEntry]]);
    const saved = JSON.parse(fs.readFileSync(cache, 'utf8'));
    for (const [reason, row] of [
      ['parser', { file, entry: { ...entry, parserVersion: 0 } }],
      ['path', { file: '', entry }],
      ['stamp', { file, entry: { ...entry, size: -1 } }],
      ['cursor', { file, entry: { ...entry, [agent === 'claude' ? 'claudeCursor' : 'cursor']: {} } }],
      ['state', { file, entry: { ...entry, references: null } }],
      ['state', { file, entry: { ...entry, source: 'unknown' } }],
    ] as const) {
      fs.writeFileSync(cache, JSON.stringify({ ...saved, claudeChildReferences: [row] }));
      const loaded = loadDerivedCache(cache);
      assert.equal(loaded.claudeChildReferences.size, 0);
      const provider = row.entry.source === 'unknown' ? 'unknown' : agent;
      assert.deepEqual(loaded.reuse?.relationshipRejected, { [`${provider}:${reason}`]: 1 });
      if (reason !== 'path') assert.equal(loaded.relationshipRejections?.get(normalizeFsPath(file)), reason);
    }
  }
});

test('GPT-6.2 and GPT-6.3 pricing rebuild literal saved Codex and Claude advisor metadata generations', async () => {
  const { readSession, sessionStatFactsOf } = await import('./transcript.ts');
  const { readCodexSession } = await import('./codex.ts');
  for (const [agent, oldGeneration, model] of [
    ['codex', 73, 'gpt-6.2-sol'],
    ['claude', 74, 'gpt-6.2-astra'],
    ['codex', 74, 'gpt-6.3-astra'],
    ['claude', 75, 'gpt-6.3-astra'],
  ] as const) {
    const directory = folder();
    const file = path.join(directory, 'cache.json');
    const source = path.join(directory, 'gpt62.jsonl');
    const at = '2026-11-18T00:00:00Z';
    const records =
      agent === 'claude'
        ? [
            advisorProbeRecords()[0],
            ...advisorResponseRecords({
              iterations: [
                advisorIteration({ input_tokens: 1 }),
                advisorIteration({ type: 'advisor_message', model, input_tokens: 272001 }),
              ],
            }),
          ]
        : [
            { type: 'session_meta', timestamp: at, payload: { id: 'gpt62', model_provider: 'openai' } },
            { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id: 'turn' } },
            { type: 'turn_context', timestamp: at, payload: { turn_id: 'turn', model } },
            { type: 'event_msg', timestamp: at, payload: { type: 'user_message', message: 'Price the request' } },
            {
              type: 'event_msg',
              timestamp: at,
              payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 272001, output_tokens: 1 } } },
            },
            { type: 'event_msg', timestamp: at, payload: { type: 'task_complete', turn_id: 'turn' } },
          ];
    fs.writeFileSync(
      source,
      records.map((record) => JSON.stringify(record)).join(String.fromCharCode(10)) + String.fromCharCode(10),
    );
    const read = () => (agent === 'claude' ? readSession(source, 'gpt62') : readCodexSession(source, 'gpt62'));
    const fresh = { ...title, stats: sessionStatFactsOf(read()) };
    assert.ok(
      fresh.stats?.turns[0].usageParts?.some((part) => part.model === model && part.contextBand === 'long'),
      JSON.stringify({ agent, stats: fresh.stats }),
    );
    const stale = {
      ...fresh,
      stats: {
        ...fresh.stats!,
        turns: fresh.stats!.turns.map((turn) => ({
          ...turn,
          usageParts: turn.usageParts?.map((part) => ({ ...part, contextBand: null })),
        })),
      },
    };
    const agentOf = () => agent;
    saveDerivedCache(file, [[source, stale]], [], [], undefined, undefined, [], agentOf);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved.metadataGenerations[agent] = oldGeneration;
    fs.writeFileSync(file, JSON.stringify(saved));
    const before = fs.statSync(source);
    const loaded = loadDerivedCache(file, { agentOf });
    assert.equal(loaded.titles.size, 0, `${agent} kept obsolete ${model} pricing`);
    assert.deepEqual(loaded.carriedNames.get(source), { label: title.label, fullLabel: title.fullLabel });
    const rebuilt = { ...fresh, stats: sessionStatFactsOf(read()) };
    saveDerivedCache(file, [[source, rebuilt]], [], [], undefined, undefined, [], agentOf);
    assert.deepEqual(loadDerivedCache(file, { agentOf }).titles.get(source), rebuilt);
    assert.equal(fs.statSync(source).size, before.size);
    assert.equal(fs.statSync(source).mtimeMs, before.mtimeMs);
  }
});

test('saved dispatch versions 4 and 5 drop unbanded GPT-6 spend and reread unchanged requests', () => {
  for (const [version, model, expected] of [
    [4, 'gpt-6.2-sol', 1.882004],
    [5, 'gpt-6.3-astra', 7.528016],
  ] as const) {
    const file = path.join(folder(), 'cache.json');
    const source = path.join(path.dirname(file), 'child.jsonl');
    const at = '2026-11-18T00:00:00Z';
    const rows = [
      { type: 'session_meta', payload: { id: 'child', model_provider: 'openai' } },
      ...[272000, 272001].flatMap((input, i) => [
        { type: 'event_msg', payload: { type: 'task_started', turn_id: `turn-${i}` } },
        { type: 'turn_context', payload: { turn_id: `turn-${i}`, model } },
        {
          type: 'event_msg',
          payload: { type: 'token_count', info: { last_token_usage: { input_tokens: input, output_tokens: 10000 } } },
        },
        { type: 'event_msg', payload: { type: 'task_complete', turn_id: `turn-${i}` } },
      ]),
    ];
    fs.writeFileSync(source, rows.map((row) => JSON.stringify({ ...row, timestamp: at })).join('\n') + '\n');
    fs.utimesSync(source, Date.parse(at) / 1000, Date.parse(at) / 1000);
    const before = fs.statSync(source);
    const revision = revisionOf(fs.statSync(source, { bigint: true }));
    const fresh = readCodexAgentSpend(source);
    const stale = structuredClone(fresh);
    for (const row of stale.models) delete row.usage.byContextBand;
    const entry: ClaudeChildReferenceCacheEntry = {
      parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
      ...revision,
      sessionId: 'child',
      childTranscript: false,
      references: [],
      dispatch: {
        version: DISPATCH_FACTS_VERSION,
        revision,
        tree: 'unchanged',
        facts: {
          sessionId: 'child',
          refreshAt: null,
          revision,
          spend: stale,
          startedAt: null,
          endedAt: null,
          toolUses: 0,
          person: false,
        },
      },
    };
    saveClaudeCache(file, [], [[source, entry]]);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.claudeChildReferences.length, 1);
    saved.claudeChildReferences[0].entry.dispatch.version = version;
    fs.writeFileSync(file, JSON.stringify(saved));
    const loaded = loadClaudeCache(file).claudeChildReferences.get(normalizeFsPath(source))!;
    assert.equal(loaded.sessionId, 'child');
    assert.deepEqual(loaded.references, []);
    assert.equal(loaded.dispatch, undefined, `saved version-${version} spend retained missing request bands`);
    const reread = readCodexAgentSpend(source);
    assert.deepEqual(Object.keys(reread.models[0].usage.byContextBand!).sort(), ['long', 'short']);
    assert.ok(Math.abs(estimateCost(reread.models[0].usage, model, 'openai')! - expected) < 1e-12);
    entry.dispatch = {
      ...entry.dispatch!,
      version: DISPATCH_FACTS_VERSION,
      facts: { ...entry.dispatch!.facts, spend: reread },
    };
    saveClaudeCache(file, [], [[source, entry]]);
    assert.deepEqual(
      loadClaudeCache(file).claudeChildReferences.get(normalizeFsPath(source))?.dispatch?.facts.spend,
      reread,
    );
    assert.equal(fs.statSync(source).size, before.size);
    assert.equal(fs.statSync(source).mtimeMs, before.mtimeMs);
  }
});
