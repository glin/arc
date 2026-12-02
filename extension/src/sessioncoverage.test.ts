import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  sessionPresence,
  sessionCoverageMember,
  reconcileSessionCollisions,
  type SessionCollisionEvidence,
  type SessionCollisionObservation,
  type SessionCoverage,
  type SessionCoverageContext,
  type SourceEnumeration,
} from './sessioncoverage';
import { sessionPageSources, sessionSourceKey, type SessionPageSource } from './sessionreads';
import { normalizeFsPath, sameSessionRevision, supportedFileIdentity, type SessionFile } from './transcript';

const context = { domain: 'admitted' as const, scope: 'repository', revision: 'accepted' };
const source: SessionFile = {
  agent: 'claude',
  sessionId: 'retained',
  file: 'C:/sources/retained.jsonl',
  size: 1,
  mtimeMs: 1,
  dev: 1,
  ino: 2,
};
const fact = (status: SessionCoverage['status'] = 'complete'): SessionCoverage => ({
  ...context,
  status,
  files: [],
  uncertain: [],
  members: new Set(),
});

test('absence requires the matching domain scope and accepted revision', () => {
  const complete = fact();
  assert.equal(sessionPresence(complete, context, { sessionId: 'missing' }), 'absent');
  for (const field of ['domain', 'scope', 'revision'] as const) {
    assert.equal(sessionPresence({ ...complete, [field]: 'other' }, context, { sessionId: 'missing' }), 'unknown');
  }
  for (const domain of ['published', 'relationships', 'classification', 'selected', 'accounting', 'durable'] as const) {
    assert.equal(sessionPresence({ ...complete, domain }, { ...context, domain }, { sessionId: 'missing' }), 'unknown');
  }
  for (const status of ['incomplete', 'unavailable'] as const) {
    assert.equal(sessionPresence(fact(status), context, { sessionId: 'missing' }), 'unknown');
  }
});

test('retained sources and colliding identities remain unknown until current membership qualifies', () => {
  const complete = fact();
  assert.equal(sessionPresence(complete, context, { sessionId: source.sessionId }, [source]), 'unknown');
  complete.members = new Set([sessionCoverageMember(source)]);
  assert.equal(sessionPresence(complete, context, { sessionId: source.sessionId }, [source]), 'present');
  for (const collision of [
    { ...source, ino: 3 },
    { ...source, file: 'C:/sources/duplicate.jsonl' },
    { ...source, agent: 'codex' as const },
  ]) {
    assert.equal(sessionPresence(complete, context, { sessionId: source.sessionId }, [source, collision]), 'unknown');
  }
  assert.equal(sessionPresence(complete, context, { sessionId: source.sessionId }, [{ ...source, ino: 0 }]), 'unknown');
});

test('physical absence is local to completely visited paths', () => {
  const physical = { domain: 'physical' as const, scope: context.scope, revision: context.revision };
  const coverage: SessionCoverage = {
    ...physical,
    status: 'incomplete',
    files: ['C:/sources/known.jsonl'],
    uncertain: ['C:/sources/Unread'],
  };
  assert.equal(sessionPresence(coverage, physical, { file: 'c:/sources/unread/retained.jsonl' }), 'unknown');
  assert.equal(sessionPresence(coverage, physical, { file: 'C:/sources/known.jsonl' }), 'present');
  assert.equal(
    sessionPresence({ ...coverage, uncertain: ['C:/sources/known.jsonl'] }, physical, {
      file: 'C:/sources/known.jsonl',
    }),
    'unknown',
  );
  assert.equal(sessionPresence(coverage, physical, { file: 'C:/sources/read/missing.jsonl' }), 'absent');
  assert.equal(
    sessionPresence({ ...coverage, status: 'complete', uncertain: [] }, physical, {
      file: 'C:/sources/Unread/retained.jsonl',
    }),
    'absent',
  );
});

test('a completed supported traversal retains child paths outside its visited directories', () => {
  const context = { domain: 'physical' as const, scope: 'repository', revision: 'accepted' };
  const coverage: SessionCoverage = {
    ...context,
    root: 'C:/sources',
    directories: ['C:/sources/project'],
    status: 'complete',
    files: [],
    uncertain: [],
  };
  const child = { file: 'C:/sources/project/parent/subagents/retained.jsonl' };
  assert.equal(sessionPresence(coverage, context, child), 'unknown');
  assert.equal(sessionPresence(coverage, context, { file: 'C:/sources/project/missing.jsonl' }), 'absent');
  assert.equal(sessionPresence(coverage, context, { file: 'D:/elsewhere/missing.jsonl' }), 'unknown');
  assert.equal(sessionPresence({ ...coverage, missingRoot: true }, context, child), 'absent');
});

test('collision release requires current scope coverage and the complete listed revision', () => {
  const physical = { ...context, domain: 'physical' as const };
  const competitor = { ...source, file: 'C:/sources/competitor.jsonl', ino: 3 };
  const enumeration = {
    claude: { status: 'complete' as const, files: [source.file], directories: ['C:/sources'], uncertain: [] },
    codex: { status: 'complete' as const, files: [], uncertain: [] },
  };
  const previous = { scope: context.scope, sources: [source, competitor] };
  const current = sessionPageSources([source]);
  const observation = { ...physical, source, excluded: false };
  for (const invalid of [
    { ...observation, scope: 'other' },
    { ...observation, revision: 'other' },
    { ...observation, source: { ...source, size: source.size + 1 } },
    { ...observation, source: { ...source, mtimeMs: source.mtimeMs + 1 } },
    { ...observation, source: { ...source, ino: 4 } },
    { ...observation, source: { ...source, sessionId: 'other' } },
  ]) {
    assert.ok(reconcileSessionCollisions(current, previous, physical, enumeration, [invalid]).sources.length);
  }
  assert.deepEqual(reconcileSessionCollisions(current, previous, physical, enumeration, [observation]).sources, []);
  assert.ok(reconcileSessionCollisions(current, previous, physical, enumeration, []).sources.length);
});

test('hidden Codex collision evidence reserves current identity without a displayed row', () => {
  const physical = { ...context, domain: 'physical' as const };
  const competitor = { ...source, agent: 'codex' as const, file: 'C:/sources/competitor.jsonl', ino: 3 };
  const replacement = { ...competitor, sessionId: 'replacement', ino: 4 };
  const enumeration = {
    claude: { status: 'complete' as const, files: [source.file], directories: ['C:/sources'], uncertain: [] },
    codex: { status: 'complete' as const, files: [competitor.file], directories: ['C:/sources'], uncertain: [] },
  };
  const previous = { scope: context.scope, sources: [source, competitor] };
  const survivor = { ...physical, source, excluded: false };
  const hidden: SessionCollisionObservation = { ...physical, source: replacement, excluded: false, hidden: true };
  const current = sessionPageSources([source]);
  const result = reconcileSessionCollisions(current, previous, physical, enumeration, [survivor, hidden]);
  assert.deepEqual(result.sources, []);
  for (const invalid of [
    { ...hidden, scope: 'other' },
    { ...hidden, revision: 'other' },
    { ...hidden, source: { ...replacement, agent: 'claude' as const } },
    { ...hidden, source: { ...replacement, agent: 'unsupported' } } as unknown as SessionCollisionObservation,
    { ...hidden, source: { ...replacement, ino: 0 } },
    { ...hidden, source: { ...replacement, dev: -1 } },
    { ...hidden, source: { ...replacement, size: -1 } },
    { ...hidden, source: { ...replacement, size: 0.5 } },
    { ...hidden, source: { ...replacement, size: NaN } },
    { ...hidden, source: { ...replacement, mtimeMs: NaN } },
    { ...hidden, source: { ...replacement, mtimeMs: -1 } },
    { ...hidden, hidden: false },
  ]) {
    const denied = reconcileSessionCollisions(current, previous, physical, enumeration, [survivor, invalid]);
    assert.ok(denied.sources.some((entry) => entry.sessionId === source.sessionId));
  }
  assert.ok(
    reconcileSessionCollisions(
      current,
      previous,
      physical,
      { ...enumeration, codex: { ...enumeration.codex, status: 'unavailable', files: [] } },
      [survivor, hidden],
    ).sources.some((entry) => entry.sessionId === source.sessionId),
  );
  assert.ok(
    reconcileSessionCollisions(
      sessionPageSources([source, { ...replacement, ino: 5 }]),
      previous,
      physical,
      enumeration,
      [survivor, hidden],
    ).sources.some((entry) => entry.sessionId === source.sessionId),
  );
  const sameId = { ...hidden, source: { ...replacement, sessionId: source.sessionId } };
  assert.equal(
    reconcileSessionCollisions(current, previous, physical, enumeration, [survivor, sameId]).sources.length,
    2,
  );
  const third = { ...source, sessionId: replacement.sessionId, file: 'C:/sources/third.jsonl', ino: 5 };
  const newCollision = reconcileSessionCollisions(
    sessionPageSources([source, third]),
    previous,
    physical,
    { ...enumeration, claude: { ...enumeration.claude, files: [source.file, third.file] } },
    [survivor, hidden],
  );
  assert.deepEqual(
    newCollision.sources.map((entry) => entry.sessionId),
    ['replacement', 'replacement'],
  );
  assert.ok(
    reconcileSessionCollisions(current, previous, physical, enumeration, [hidden]).sources.some(
      (entry) => entry.sessionId === source.sessionId,
    ),
    'hidden evidence released an unqualified displayed survivor',
  );
});

type Enumerations = { claude: SourceEnumeration; codex: SourceEnumeration };
const platforms = ['win32', 'darwin', 'linux'] as const;

function onPlatform<T>(platform: (typeof platforms)[number], run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  try {
    return run();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

// Reference collision check: a copy of the base function. Each presence check gets the merged enumeration and context, as in the base.
function scannedCollisions(
  current: readonly SessionPageSource[],
  previous: SessionCollisionEvidence | undefined,
  context: SessionCoverageContext & { domain: 'physical' },
  enumeration: Enumerations,
  observations: readonly SessionCollisionObservation[],
): SessionCollisionEvidence {
  const known = new Set([
    ...current.filter((entry) => entry.ambiguous).map((entry) => entry.session.sessionId),
    ...(previous?.sources.map((source) => source.sessionId) ?? []),
  ]);
  if (!known.size) return { scope: context.scope, sources: [] };
  const contested = new Set(known);
  const sources = new Map<string, Map<string, SessionFile>>();
  const files = new Map<string, SessionFile>();
  const fileKey = (source: SessionFile) => source.agent + '\0' + normalizeFsPath(source.file);
  for (const entry of current) {
    files.set(fileKey(entry.session), entry.session);
  }
  const qualified = new Map<string, SessionCollisionObservation>();
  for (const observation of observations) {
    const source = observation.source;
    if (
      observation.scope !== context.scope ||
      observation.revision !== context.revision ||
      (source.agent !== 'claude' && source.agent !== 'codex') ||
      !supportedFileIdentity(source) ||
      !Number.isSafeInteger(source.size) ||
      source.size < 0 ||
      !Number.isFinite(source.mtimeMs) ||
      source.mtimeMs < 0 ||
      sessionPresence({ ...enumeration[source.agent], ...context }, context, { file: source.file }) !== 'present'
    )
      continue;
    const listed = files.get(fileKey(source));
    const hidden = observation.hidden === true && source.agent === 'codex';
    if (observation.hidden && (!hidden || listed)) continue;
    if (
      !observation.excluded &&
      !hidden &&
      (!listed ||
        !sameSessionRevision(source, listed) ||
        sessionCoverageMember(source) !== sessionCoverageMember(listed))
    )
      continue;
    qualified.set(fileKey(source), observation);
  }
  for (const observation of qualified.values()) {
    if (observation.excluded || !observation.hidden) continue;
    const source = observation.source;
    known.add(source.sessionId);
    const group = sources.get(source.sessionId) ?? new Map<string, SessionFile>();
    group.set(sessionSourceKey(source.agent, source.sessionId, source.file), source);
    sources.set(source.sessionId, group);
  }
  for (const entry of current) {
    if (!known.has(entry.session.sessionId)) continue;
    const group = sources.get(entry.session.sessionId) ?? new Map<string, SessionFile>();
    group.set(entry.source, entry.session);
    sources.set(entry.session.sessionId, group);
  }
  if (previous) {
    for (const source of previous.sources) {
      const observation = qualified.get(fileKey(source));
      if (observation) continue;
      const physical = { ...enumeration[source.agent], ...context };
      if (sessionPresence(physical, context, { file: source.file }) === 'absent') continue;
      const group = sources.get(source.sessionId) ?? new Map<string, SessionFile>();
      group.set(sessionSourceKey(source.agent, source.sessionId, source.file), source);
      sources.set(source.sessionId, group);
    }
  }
  const retained: SessionFile[] = [];
  for (const id of known) {
    const group = sources.get(id);
    if (!group?.size) continue;
    const only = group.values().next().value;
    if (group.size === 1 && !contested.has(id)) continue;
    const observed = only && files.get(fileKey(only));
    if (
      group.size === 1 &&
      only &&
      observed?.sessionId === id &&
      qualified.get(fileKey(observed))?.source.sessionId === id &&
      sessionCoverageMember(only) === sessionCoverageMember(observed)
    )
      continue;
    retained.push(...group.values());
  }
  return { scope: context.scope, sources: retained };
}

test('the collision check reads each listed file and visited directory at most once, whatever the number of observations', () => {
  const physical = { ...context, domain: 'physical' as const };
  const counted = (values: string[]) => {
    const reads = values.map(() => 0);
    const list = new Proxy(values, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads[Number(key)]++;
        return Reflect.get(target, key, receiver);
      },
    });
    return { list, reads };
  };
  const size = 300;
  const listedFile = (agent: 'claude' | 'codex', index: number) => `C:/sources/${agent}/${index}.jsonl`;
  // `owned` names where the own `paths: undefined` and `directoryPaths: undefined` fields sit.
  const runs = [30, size].flatMap((observed) =>
    [true, false].flatMap((present) =>
      ([undefined, 'enumeration', 'context'] as const).map((owned) => ({ observed, present, owned })),
    ),
  );
  for (const { observed, present, owned } of runs) {
    const lists = (['claude', 'codex'] as const).map((agent) => ({
      agent,
      files: counted(Array.from({ length: size }, (_, index) => listedFile(agent, index))),
      directories: counted([
        ...Array.from({ length: size - 1 }, (_, index) => `C:/sources/${agent}/visited-${index}`),
        `C:/sources/${agent}/missing`,
      ]),
    }));
    const [claude, codex] = lists.map(({ files, directories }): SourceEnumeration => ({
      status: 'complete',
      files: files.list,
      directories: directories.list,
      uncertain: [],
      ...(owned === 'enumeration' ? { paths: undefined, directoryPaths: undefined } : {}),
    }));
    // The type of the context holds no sets, so the context with its own sets is a cast.
    const coverageContext =
      owned === 'context'
        ? ({ ...physical, paths: undefined, directoryPaths: undefined } as typeof physical)
        : physical;
    const sources = lists.flatMap(({ agent }) =>
      Array.from({ length: observed }, (_, index): SessionFile => ({
        ...source,
        agent,
        sessionId: `${agent}-${index}`,
        file: present ? listedFile(agent, index) : `C:/sources/${agent}/missing/${index}.jsonl`,
        ino: index + 3,
      })),
    );
    reconcileSessionCollisions(
      [],
      { scope: context.scope, sources },
      coverageContext,
      { claude, codex },
      sources.map((entry) => ({ ...physical, source: entry, excluded: false })),
    );
    for (const { agent, files, directories } of lists) {
      for (const [name, reads] of [
        ['files', files.reads],
        ['directories', directories.reads],
      ] as const) {
        const most = Math.max(...reads);
        assert.ok(
          most <= 1,
          `${agent} ${name} read an entry ${most} times for ${observed} ${present ? 'present' : 'absent'} observations${owned ? ` with own undefined sets on the ${owned}` : ''}`,
        );
      }
    }
  }
});

test('the collision check keeps the result of a scan of the listed files and visited directories', () => {
  const physical = { ...context, domain: 'physical' as const };
  const listing = (files: readonly string[], fields: Partial<SourceEnumeration> = {}): SourceEnumeration => ({
    status: 'complete',
    files,
    uncertain: [],
    directories: ['C:\\Sources\\'],
    ...fields,
  });
  const listed = listing(['C:\\SOURCES\\Retained.JSONL']);
  const competitor = { ...source, file: 'C:/Sources/Competitor.jsonl', ino: 3 };
  const codexCompetitor = { ...competitor, agent: 'codex' as const, file: 'C:/Codex/Competitor.jsonl' };
  const codexListed = listing(['c:\\codex\\COMPETITOR.jsonl'], { directories: ['C:/Codex'] });
  const survivor: SessionCollisionObservation = { ...physical, source, excluded: false };
  const posix = { ...source, file: '/Users/Me/Sources/Retained.jsonl' };
  const posixCompetitor = { ...competitor, file: '/Users/Me/Sources/Competitor.jsonl' };
  const unvisited = { ...competitor, file: 'C:/Sources/Unvisited/Competitor.jsonl' };
  const unread = { ...competitor, file: 'c:/sources/unread/competitor.jsonl' };
  const outside = { ...competitor, file: 'D:/Elsewhere/Competitor.jsonl' };
  const top = { ...source, file: '/retained.jsonl' };
  const topCompetitor = { ...competitor, file: '/competitor.jsonl' };
  const drive = { ...source, file: 'C:/Retained.jsonl' };
  const driveCompetitor = { ...competitor, file: 'C:/Competitor.jsonl' };
  type Sets = Pick<SessionCoverage, 'paths' | 'directoryPaths'>;
  const supplied = (listing: SourceEnumeration, sets: Sets): SourceEnumeration => ({ ...listing, ...sets });
  type Retained = readonly string[] | Record<(typeof platforms)[number], readonly string[]>;
  const rows: {
    name: string;
    current?: SessionFile[];
    previous: SessionFile[];
    enumeration: Partial<Enumerations>;
    context?: Partial<SourceEnumeration> & Sets;
    observations?: SessionCollisionObservation[];
    retained: Retained;
  }[] = [
    {
      name: 'a listed file and an absent competitor in a visited directory with a trailing separator',
      previous: [source, competitor],
      enumeration: {},
      retained: [],
    },
    {
      name: 'macOS and Linux paths whose case differs from the listing',
      current: [posix],
      previous: [posix, posixCompetitor],
      enumeration: {
        claude: listing(['/users/me/sources/retained.jsonl'], { directories: ['\\users\\me\\sources\\'] }),
      },
      observations: [{ ...survivor, source: posix }],
      retained: {
        win32: [],
        darwin: [posix.file, posixCompetitor.file],
        linux: [posix.file, posixCompetitor.file],
      },
    },
    {
      name: 'a competitor in a directory that the walk did not visit',
      previous: [source, unvisited],
      enumeration: {},
      retained: [source.file, unvisited.file],
    },
    {
      name: 'a competitor under an uncertain root of a visited directory',
      previous: [source, unread],
      enumeration: {
        claude: {
          ...listed,
          uncertain: ['C:\\Sources\\Unread\\'],
          directories: ['C:\\Sources\\', 'C:/Sources/Unread'],
        },
      },
      retained: [source.file, unread.file],
    },
    {
      name: 'a missing root',
      previous: [source, competitor],
      enumeration: { claude: listing([], { root: 'C:/Sources', missingRoot: true }) },
      retained: [source.file],
    },
    {
      name: 'a competitor outside the root',
      previous: [source, outside],
      enumeration: { claude: { ...listed, root: 'C:\\Sources\\' } },
      retained: [source.file, outside.file],
    },
    {
      name: 'an unavailable enumeration',
      previous: [source, competitor],
      enumeration: { claude: { ...listed, status: 'unavailable' } },
      retained: [source.file, competitor.file],
    },
    {
      name: 'a Codex competitor that the Codex walk lists',
      previous: [source, codexCompetitor],
      enumeration: { codex: codexListed },
      retained: [source.file, codexCompetitor.file],
    },
    {
      name: 'a Codex competitor absent from a visited Codex directory',
      previous: [source, codexCompetitor],
      enumeration: { codex: listing([], { directories: ['C:/Codex/'] }) },
      retained: [],
    },
    {
      name: 'a hidden Codex observation',
      previous: [source, codexCompetitor],
      enumeration: { codex: codexListed },
      observations: [
        survivor,
        { ...physical, source: { ...codexCompetitor, sessionId: 'replacement' }, excluded: false, hidden: true },
      ],
      retained: [],
    },
    {
      name: 'an excluded observation',
      previous: [source, codexCompetitor],
      enumeration: { codex: codexListed },
      observations: [survivor, { ...physical, source: codexCompetitor, excluded: true }],
      retained: [],
    },
    {
      name: 'a context that lists a file the enumeration does not list',
      previous: [source, competitor],
      enumeration: { claude: listing([]) },
      context: { files: [source.file] },
      retained: [],
    },
    {
      name: 'a context that leaves out the file the enumeration lists',
      previous: [source, competitor],
      enumeration: {},
      context: { files: [] },
      retained: [source.file],
    },
    {
      name: 'a context whose visited directories leave out the directory of the competitor',
      previous: [source, competitor],
      enumeration: {},
      context: { directories: ['C:/Elsewhere'] },
      retained: [source.file, competitor.file],
    },
    {
      name: 'a context that visits the directory of the competitor and the enumeration does not',
      previous: [source, competitor],
      enumeration: { claude: { ...listed, directories: ['C:/Elsewhere'] } },
      context: { directories: ['C:\\Sources\\'] },
      retained: [],
    },
    {
      name: 'a context with an empty directory list against a visited directory',
      previous: [source, competitor],
      enumeration: {},
      context: { directories: [] },
      retained: [source.file, competitor.file],
    },
    {
      name: 'an enumeration with its own set of files',
      previous: [source, competitor],
      enumeration: { claude: supplied(listing([]), { paths: new Set(['c:/sources/retained.jsonl']) }) },
      retained: [],
    },
    {
      name: 'an enumeration with its own empty set of files',
      previous: [source, competitor],
      enumeration: { claude: supplied(listed, { paths: new Set() }) },
      retained: [source.file],
    },
    {
      name: 'an enumeration with its own set of directories and an empty directory list',
      previous: [source, competitor],
      enumeration: { claude: supplied({ ...listed, directories: [] }, { directoryPaths: new Set(['c:/sources']) }) },
      retained: [],
    },
    {
      name: 'an enumeration with its own empty set of directories',
      previous: [source, competitor],
      enumeration: { claude: supplied(listed, { directoryPaths: new Set() }) },
      retained: [source.file, competitor.file],
    },
    {
      name: 'an enumeration with its own undefined sets',
      previous: [source, competitor],
      enumeration: { claude: supplied(listed, { paths: undefined, directoryPaths: undefined }) },
      retained: [],
    },
    {
      name: 'a context with its own undefined sets',
      previous: [source, competitor],
      enumeration: {},
      context: { paths: undefined, directoryPaths: undefined },
      retained: [],
    },
    {
      name: 'a file directly in the visited root directory',
      current: [top],
      previous: [top, topCompetitor],
      enumeration: { claude: listing([top.file], { directories: ['/'] }) },
      observations: [{ ...survivor, source: top }],
      retained: [],
    },
    {
      name: 'a file directly in the visited root of a drive',
      current: [drive],
      previous: [drive, driveCompetitor],
      enumeration: { claude: listing(['C:\\Retained.jsonl'], { directories: ['C:\\'] }) },
      observations: [{ ...survivor, source: drive }],
      retained: [],
    },
    {
      name: 'an empty file entry and an empty directory entry beside the listing',
      previous: [source, competitor],
      enumeration: { claude: listing(['', ...listed.files], { directories: ['', 'C:\\Sources\\'] }) },
      retained: [],
    },
    {
      name: 'an empty file entry and an empty directory entry against files in the root directory',
      current: [top],
      previous: [top, topCompetitor],
      enumeration: { claude: listing([''], { directories: [''] }) },
      observations: [{ ...survivor, source: top }],
      retained: [top.file],
    },
    {
      name: 'listed files and visited directories that normalize to the same text',
      previous: [source, competitor],
      enumeration: {
        claude: listing([...listed.files, 'c:/sources/retained.jsonl'], {
          directories: ['C:\\Sources\\', 'c:/sources'],
        }),
      },
      retained: [],
    },
    {
      name: 'an enumeration without a directory list',
      previous: [source, unvisited],
      enumeration: { claude: { status: 'complete', files: listed.files, uncertain: [] } },
      retained: [],
    },
    {
      name: 'an enumeration with an empty directory list',
      previous: [source, competitor],
      enumeration: { claude: listing(listed.files, { directories: [] }) },
      retained: [source.file, competitor.file],
    },
    {
      name: 'an incomplete enumeration',
      previous: [source, competitor],
      enumeration: { claude: { ...listed, status: 'incomplete' } },
      retained: [],
    },
    {
      name: 'an incomplete enumeration and a competitor in a directory that the walk did not visit',
      previous: [source, unvisited],
      enumeration: { claude: { ...listed, status: 'incomplete' } },
      retained: [source.file, unvisited.file],
    },
  ];
  for (const row of rows) {
    const current = sessionPageSources(row.current ?? [source]);
    const previous = { scope: context.scope, sources: row.previous };
    const enumeration = { claude: listed, codex: listing([]), ...row.enumeration };
    const observations = row.observations ?? [survivor];
    const merged = { ...physical, ...row.context };
    for (const platform of platforms) {
      const indexed = onPlatform(platform, () =>
        reconcileSessionCollisions(current, previous, merged, enumeration, observations),
      );
      const scanned = onPlatform(platform, () =>
        scannedCollisions(current, previous, merged, enumeration, observations),
      );
      assert.deepEqual(indexed, scanned, `${row.name} on ${platform} differs from the scan`);
      const retained = 'win32' in row.retained ? row.retained[platform] : row.retained;
      assert.deepEqual(
        indexed.sources.map((entry) => entry.file),
        retained,
        `${row.name} on ${platform}`,
      );
    }
  }
});
