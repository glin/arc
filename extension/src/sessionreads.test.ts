import {
  folderMatcher,
  revisionOf,
  supportedFileIdentity,
  type ClaudeChildSessionFile,
  type ClaudeChildSessionReference,
  type SessionFile,
} from './transcript';
import {
  guardedSourceRevision,
  guardedSourceIdentity,
  AgentReadSources,
  AGENT_SOURCE_LIMITS,
  sessionSourceAdmitted,
  RecordedReplies,
  RECORDED_REPLY_LIMITS,
  refusedLinkCounts,
} from './sessionreads';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import filesystem from 'node:fs';
import * as crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import * as path from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { tempDir } from './temproot.ts';
import { claudeSubagentResult } from './turnfixtures.ts';
import {
  boundedSessionRead,
  sessionQuestions,
  encodeSessionCursor,
  readSessionCursor,
  sessionAttention,
  sessionReadStatus,
  sessionPageSources,
  sessionScopeDigest,
  sessionSourceKey,
  SESSION_PAGE_LIMITS,
  SESSION_READ_LIMITS,
} from './sessionreads.ts';
import { openReadWindow, closeReadWindow } from './readmeter.ts';
import { CODEX_OPENING_BYTES } from './codex.ts';
import * as repeatedRecords from './clauderepeated.ts';
import { projectAgentRead, currentAgentRead, type AgentReadRecord } from './domain/read.ts';

import { PageOptions, pageFile, pageBytes, variedName, createSessionPages } from '../test/session-pages';

let pageProjections = 0;
const { pageSecret, pageScope, listPage, traverse } = createSessionPages(() => pageProjections++);

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const walkedParent: SessionFile = {
  agent: 'claude',
  file: 'C:/Project/Parent.jsonl',
  sessionId: 'parent',
  cwd: 'C:/Project',
  mtimeMs: 0,
  size: 10,
};
const savedLinkChild: ClaudeChildSessionFile = {
  ...walkedParent,
  file: 'C:/Project/Child.jsonl',
  sessionId: 'child',
  cwd: 'C:/Project',
  dev: 1,
  ino: 2,
  parentSessionId: 'parent',
  toolUseIds: [],
  childTranscript: true,
  agentRun: true,
  agent: 'claude',
};
const savedSubagentLink = {
  file: savedLinkChild.file,
  sessionId: savedLinkChild.sessionId,
  parentSessionId: 'parent',
  toolUseIds: [],
};
const savedDispatchLink = {
  ...savedSubagentLink,
  kind: 'dispatch',
  agent: 'codex',
  name: null,
  owned: false,
} as const satisfies ClaudeChildSessionReference;

test.each([
  ['gone', 'the scan omits the file', null, true],
  ['unread', 'the working directory is missing', { cwd: undefined, sessionId: 'other' }, true],
  ['identity', 'the session ID changes', { sessionId: 'other', size: 0 }, true],
  ['identity', 'the device changes', { dev: 9 }, true],
  ['identity', 'the inode changes', { ino: 9 }, true],
  ['smaller', 'the file shrinks and the working directory changes', { size: 0, cwd: 'C:/Elsewhere' }, true],
  ['folder', 'the working directory changes', { cwd: 'C:/Elsewhere' }, false],
  ['scope', 'the file falls outside the scope', {}, false],
  ['parent', 'the parent is missing', {}, true],
] as const)('a saved child row counts only the %s cause when %s', (cause, _name, changes, inScope) => {
  const parents = cause === 'parent' ? [] : [walkedParent];
  const census = changes ? [{ ...savedLinkChild, ...changes }] : [];
  assert.deepEqual(
    refusedLinkCounts([savedLinkChild], [], parents, census, () => inScope),
    {
      'savedLinks:size:child': 1,
      'savedLinks:size:dispatch': 0,
      'savedLinks:size:subagent': 0,
      [`savedLinks:child:${cause}`]: 1,
    },
  );
});

test.each([
  ['dispatch', 'file', savedDispatchLink],
  ['dispatch', 'parent', savedDispatchLink],
  ['subagent', 'file', savedSubagentLink],
  ['subagent', 'parent', savedSubagentLink],
] as const)('a saved %s link counts its %s failure', (kind, cause, link) => {
  const reference =
    cause === 'file' ? { ...link, file: 'C:/Project/Gone.jsonl' } : { ...link, parentSessionId: 'gone' };
  assert.deepEqual(
    refusedLinkCounts([], [reference], [walkedParent], [savedLinkChild], () => true),
    {
      'savedLinks:size:child': 0,
      'savedLinks:size:dispatch': Number(kind === 'dispatch'),
      'savedLinks:size:subagent': Number(kind === 'subagent'),
      [`savedLinks:${kind}:${cause}`]: 1,
    },
  );
});

test('saved child rows and links count missing parents independently of missing files', () => {
  assert.deepEqual(
    refusedLinkCounts([savedLinkChild], [savedDispatchLink], [], [], () => true),
    {
      'savedLinks:size:child': 1,
      'savedLinks:size:dispatch': 1,
      'savedLinks:size:subagent': 0,
      'savedLinks:child:gone': 1,
      'savedLinks:child:parent': 1,
      'savedLinks:dispatch:file': 1,
      'savedLinks:dispatch:parent': 1,
    },
  );
});

test('saved link counts use the last normalized path, parent IDs across agents and dispatches without files', () => {
  const parents: SessionFile[] = [
    { ...walkedParent, sessionId: 'replaced-parent' },
    { ...walkedParent, file: 'c:\\PROJECT\\parent.jsonl', agent: 'codex' },
  ];
  const census = [
    { ...savedLinkChild, sessionId: 'replaced-child', size: 0 },
    { ...savedLinkChild, file: 'c:\\PROJECT\\child.jsonl' },
  ];
  const walkedParentLink = { ...savedDispatchLink, file: 'C:/PROJECT/parent.jsonl' };
  const censusParentLink = { ...savedDispatchLink, file: null, parentSessionId: savedLinkChild.sessionId };
  assert.deepEqual(
    refusedLinkCounts([savedLinkChild], [walkedParentLink, censusParentLink], parents, census, () => true),
    {
      'savedLinks:size:child': 1,
      'savedLinks:size:dispatch': 2,
      'savedLinks:size:subagent': 0,
    },
  );
  assert.deepEqual(
    refusedLinkCounts(
      [],
      [
        { ...walkedParentLink, parentSessionId: 'replaced-parent' },
        { ...savedSubagentLink, parentSessionId: 'replaced-child' },
      ],
      parents,
      census,
      () => true,
    ),
    {
      'savedLinks:size:child': 0,
      'savedLinks:size:dispatch': 1,
      'savedLinks:size:subagent': 1,
      'savedLinks:dispatch:parent': 1,
      'savedLinks:subagent:parent': 1,
    },
  );
});

test('recorded Claude recovery keeps pending duplicate searches and rejects old repeated identities', () => {
  const root = tempDir('recorded-prefix-recovery-');
  const file = path.join(root, 'session.jsonl');
  const at = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  const assistant = (id: string, uuid: string) => ({
    type: 'assistant',
    uuid,
    timestamp: at(1),
    message: { role: 'assistant', id, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Saved.' }] },
  });
  const records = [
    { type: 'user', timestamp: at(0), message: { role: 'user', content: 'Finish.' } },
    { type: 'progress', uuid: 'repeated', timestamp: at(1) },
    { type: 'progress', uuid: 'huge', timestamp: at(2), text: 'x'.repeat(2 * 1024 * 1024) },
    ...Array.from({ length: 3000 }, (_, index) => ({
      type: 'progress',
      uuid: `unique-${index}`,
      timestamp: at(index + 3),
    })),
    assistant('duplicate-answer', 'repeated'),
    assistant('unique-answer', 'older-unique'),
  ];
  fs.writeFileSync(
    file,
    records.map((record) => JSON.stringify(record)).join('\n') +
      '\n' +
      (JSON.stringify({ type: 'progress', text: 'x'.repeat(4096) }) + '\n').repeat(800),
  );
  const source = {
    agent: 'claude',
    sessionId: 'wanted',
    file,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  } as SessionFile;
  let localChecks = 0;
  const original = repeatedRecords.createClaudeRepeatedFilter;
  vi.spyOn(repeatedRecords, 'createClaudeRepeatedFilter').mockImplementation(() => {
    const filter = original();
    return (line) => {
      localChecks++;
      return filter(line);
    };
  });
  const replies = new RecordedReplies();
  const saved: string[] = [];
  for (const sourceId of ['duplicate-answer', 'unique-answer'])
    replies.note('wanted', {
      provider: 'claude',
      sourceId,
      text: 'Saved.',
      wanted: () => !saved.includes(sourceId),
      saved: () => {
        saved.push(sourceId);
      },
    });
  let lastBytes = 0;
  let passes = 0;
  let paused = false;
  let previousThrough = -1;
  for (; passes < 80 && !saved.length; passes++) {
    const window = openReadWindow();
    replies.poll([source]);
    assert.ok(closeReadWindow(window).bytes <= RECORDED_REPLY_LIMITS.tailBytes + 128 * 1024);
    const held = [...((replies as any).scans as Map<string, any>).values()][0];
    if (!held) continue;
    assert.ok(held.control.actualReadBytes >= lastBytes);
    if (held.control.through === previousThrough && held.control.actualReadBytes > lastBytes) paused = true;
    lastBytes = held.control.actualReadBytes;
    previousThrough = held.control.through;
  }
  assert.deepEqual(saved, ['unique-answer']);
  assert.ok(passes > 3 && paused, 'the same pending record waits while its prefix lookup advances');
  assert.equal(localChecks, 0, 'recovery must not populate a hidden local identity collection');
  assert.deepEqual(replies.sessions(), ['wanted'], 'the rejected duplicate callback remains wanted');
  replies.clear();
});

test('recorded recovery covers replies registered after their turns passed without restarting active work', () => {
  const root = tempDir('recorded-generation-');
  const file = path.join(root, 'session.jsonl');
  const records = Array.from({ length: 8 }, (_, index) => [
    {
      type: 'user',
      promptId: `prompt-${index}`,
      timestamp: new Date(Date.UTC(2026, 9, 1, 0, 0, index * 2)).toISOString(),
      message: { role: 'user', content: `Finish ${index}.` },
    },
    {
      type: 'assistant',
      timestamp: new Date(Date.UTC(2026, 9, 1, 0, 0, index * 2 + 1)).toISOString(),
      message: {
        role: 'assistant',
        id: `answer-${index}`,
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Saved.' }],
      },
    },
  ]).flat();
  const turns = records.map((record) => JSON.stringify(record)).join('\n') + '\n';
  fs.writeFileSync(file, turns + (JSON.stringify({ type: 'progress', text: 'x'.repeat(4096) }) + '\n').repeat(1400));
  const source = {
    agent: 'claude',
    sessionId: 'wanted',
    file,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  } as SessionFile;
  const replies = new RecordedReplies();
  const saved: string[] = [];
  const note = (sourceId: string, nativeTurnId: string) =>
    replies.note('wanted', {
      provider: 'claude',
      sourceId,
      nativeTurnId,
      text: 'Saved.',
      wanted: () => true,
      saved: () => {
        saved.push(nativeTurnId);
      },
    });
  const poll = () => {
    const window = openReadWindow();
    replies.poll([source]);
    const tally = closeReadWindow(window);
    assert.ok(tally.bytes <= RECORDED_REPLY_LIMITS.tailBytes + 128 * 1024);
    const scans = (replies as any).scans as Map<string, any>;
    assert.ok(scans.size <= 1);
    return [...scans.values()][0];
  };
  note('missing', 'unresolved');
  const active = poll();
  assert.ok(active.control.through > Buffer.byteLength(turns), 'all eight turns passed before registration');
  note('answer-1', 'prompt-1');
  note('answer-2', 'wrong-turn');
  const through = active.control.through;
  assert.equal(poll(), active, 'registration preserves the active finite job');
  assert.ok(active.control.through > through);
  note('answer-2', 'prompt-2');
  assert.equal(poll(), active, 'another registration preserves forward progress');
  for (let pass = 0; pass < 40 && saved.length < 2; pass++) poll();
  assert.deepEqual(saved, ['prompt-1', 'prompt-2']);
  for (let pass = 0; pass < 16; pass++) poll();
  assert.deepEqual(saved, ['prompt-1', 'prompt-2'], 'unchanged evidence settles each exact callback once');
  assert.deepEqual(replies.sessions(), ['wanted'], 'unresolved and wrong-turn callbacks remain wanted');
  replies.clear();
});

test('recorded recovery stops at its finite extent and defers unchanged payload-limit failures', () => {
  const root = tempDir('recorded-finite-extent-');
  const file = path.join(root, 'session.jsonl');
  const chunk = (JSON.stringify({ type: 'progress', text: 'x'.repeat(4096) }) + '\n').repeat(300);
  fs.writeFileSync(file, chunk + chunk);
  const source = {
    agent: 'claude',
    sessionId: 'wanted',
    file,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  } as SessionFile;
  const replies = new RecordedReplies();
  let saves = 0;
  replies.note('wanted', {
    sourceId: 'missing',
    text: 'Saved.',
    wanted: () => true,
    saved: () => {
      saves++;
    },
  });
  replies.poll([source]);
  const held = [...((replies as any).scans as Map<string, any>).values()][0];
  for (let pass = 0; pass < 12 && [...(replies as any).scans.values()].includes(held); pass++) {
    fs.appendFileSync(file, chunk + chunk);
    replies.poll([source]);
  }
  assert.equal(
    [...(replies as any).scans.values()].includes(held),
    false,
    'append growth does not extend the admitted target',
  );
  replies.clear();
  replies.note('wanted', {
    sourceId: 'missing',
    text: 'Saved.',
    wanted: () => true,
    saved: () => {
      saves++;
    },
  });
  replies.poll([source]);
  const limited = [...((replies as any).scans as Map<string, any>).values()][0];
  limited.control.retainedLimit = 0;
  replies.poll([source]);
  const window = openReadWindow();
  for (let pass = 0; pass < 5; pass++) replies.poll([source]);
  assert.equal(closeReadWindow(window).bytes, 0, 'unchanged limited evidence never restarts the same prefix');
  assert.deepEqual(replies.sessions(), ['wanted']);
  assert.equal(saves, 0);
  replies.clear();
});

test('recorded recovery releases absent, replaced and ineligible sources while callbacks remain wanted', () => {
  const root = tempDir('recorded-source-reconcile-');
  const file = path.join(root, 'a.jsonl');
  fs.writeFileSync(file, (JSON.stringify({ type: 'progress', text: 'x'.repeat(4096) }) + '\n').repeat(800));
  const source = {
    agent: 'claude',
    sessionId: 'wanted',
    file,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  } as SessionFile;
  const replies = new RecordedReplies();
  let saved = false;
  replies.note('wanted', {
    provider: 'claude',
    sourceId: 'answer',
    text: 'Saved.',
    wanted: () => !saved,
    saved: () => {
      saved = true;
    },
  });
  const scans = () => (replies as any).scans as Map<string, unknown>;
  replies.poll([source]);
  assert.equal(scans().size, 1);
  replies.poll([{ ...source, agent: 'codex' }]);
  assert.equal(scans().size, 0, 'provider mismatch releases recovery without retiring its callback');
  assert.deepEqual(replies.sessions(), ['wanted']);
  replies.poll([source]);
  fs.renameSync(file, path.join(root, 'old.jsonl'));
  fs.writeFileSync(file, '');
  replies.poll([source]);
  assert.equal(scans().size, 0, 'the catalog cannot retain the replaced physical file');
  const replacement = { ...source, ...revisionOf(fs.statSync(file, { bigint: true })) };
  replies.poll([replacement]);
  replies.poll([]);
  assert.equal(scans().size, 0, 'temporary absence releases recovery independently of callback lifetime');
  fs.writeFileSync(
    file,
    [
      { type: 'user', timestamp: '2026-10-01T00:00:00Z', message: { role: 'user', content: 'Finish.' } },
      {
        type: 'assistant',
        timestamp: '2026-10-01T00:00:01Z',
        message: {
          role: 'assistant',
          id: 'answer',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Saved.' }],
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  replies.poll([{ ...replacement, ...revisionOf(fs.statSync(file, { bigint: true })) }]);
  assert.equal(saved, true, 'a current source can still settle the original callback');
});

test('recorded recovery shares source work and resident slots across matching files', () => {
  const root = tempDir('recorded-source-budget-');
  const padding = (JSON.stringify({ type: 'progress', text: 'x'.repeat(4096) }) + '\n').repeat(800);
  const sources = Array.from({ length: 9 }, (_, index): SessionFile => {
    const file = path.join(root, `${index}.jsonl`);
    const records =
      index === 8
        ? [
            { type: 'user', timestamp: '2026-10-01T00:00:00Z', message: { role: 'user', content: 'Finish.' } },
            {
              type: 'assistant',
              timestamp: '2026-10-01T00:00:01Z',
              message: {
                role: 'assistant',
                id: 'answer',
                stop_reason: 'end_turn',
                content: [{ type: 'text', text: 'Saved.' }],
              },
            },
          ]
            .map((record) => JSON.stringify(record))
            .join('\n') + '\n'
        : '';
    fs.writeFileSync(file, records + padding);
    return {
      agent: 'claude',
      sessionId: 'wanted',
      file,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    };
  });
  const replies = new RecordedReplies();
  let saves = 0;
  replies.note('wanted', {
    provider: 'claude',
    sourceId: 'answer',
    text: 'Saved.',
    wanted: () => saves === 0,
    saved: () => {
      saves++;
    },
  });
  const visited = new Set<string>();
  for (let pass = 0; pass < 200; pass++) {
    if (saves !== 0) break;
    const window = openReadWindow();
    replies.poll(sources);
    const tally = closeReadWindow(window);
    assert.ok(tally.bytes <= RECORDED_REPLY_LIMITS.tailBytes + 128 * 1024, `aggregate source reads ${tally.bytes}`);
    assert.ok(tally.files <= 1, 'one source receives the read quantum');
    const scans = (replies as any).scans as Map<string, { source: SessionFile }>;
    assert.ok(scans.size <= RECORDED_REPLY_LIMITS.sources);
    for (const held of scans.values()) visited.add(held.source.file);
  }
  assert.equal(saves, 1, 'a later source receives service beyond the resident slots');
  assert.ok(visited.size > RECORDED_REPLY_LIMITS.sources);
  replies.clear();
  assert.deepEqual(replies.sessions(), []);
  assert.equal((replies as any).scans.size, 0);
});

test('read receipts contain only completed turns retained after the bounded response budget', () => {
  const directory = tempDir('read-receipt-budget-');
  const file = path.join(directory, 'session.jsonl');
  const records: unknown[] = [];
  for (let index = 1; index <= 3; index++) {
    const timestamp = `2026-10-08T12:00:0${index}Z`;
    records.push({
      type: 'user',
      promptId: `prompt-${index}`,
      sessionId: 'known',
      cwd: directory,
      timestamp,
      message: { role: 'user', content: index === 3 ? 'unfinished' : 'p'.repeat(22000) },
    });
    if (index < 3)
      records.push({
        type: 'assistant',
        timestamp,
        message: {
          id: `reply-${index}`,
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [{ type: 'text', text: 'answer' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
  }
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const source = { agent: 'claude' as const, sessionId: 'known', file, size: stat.size, mtimeMs: stat.mtimeMs };
  let delivered: AgentReadRecord[] = [];
  const read = () =>
    boundedSessionRead(
      source,
      3,
      () => 'scope',
      'reader',
      folderMatcher([directory]),
      undefined,
      (facts) => {
        delivered = facts.records;
        return 'signed';
      },
    );
  const result = read();
  assert.equal(result.turns.length, 2);
  assert.equal(
    delivered.length,
    1,
    JSON.stringify(result.turns.map(({ promptId, finished, endedAt }) => ({ promptId, finished, endedAt }))),
  );
  assert.equal(delivered[0].promptId, result.turns[1].promptId);
  assert.equal(result.turns[0].finished, false);
  assert.equal(delivered[0].sourceRevision, guardedSourceRevision(file));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= SESSION_READ_LIMITS.outputBytes);
  const overflow = boundedSessionRead(
    source,
    3,
    () => 'scope',
    'reader',
    folderMatcher([directory]),
    undefined,
    () => 'x'.repeat(13000),
  );
  assert.equal('readObservation' in overflow, false);
});

// Native Claude records for the turns of one session. The first prompt carries a screenshot of `imageBytes`, and the
// record that names the directory ends after the first 64 KiB.
function screenshotSession(directory: string, imageBytes: number, turns: number, opening: object = {}) {
  const file = path.join(directory, 'screenshot.jsonl');
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(imageBytes) } };
  const native = { sessionId: 'known', cwd: directory, isSidechain: false, userType: 'external', gitBranch: 'main' };
  const at = (second: number) => new Date(Date.UTC(2026, 9, 8, 12, 0, second)).toISOString();
  const records: object[] = [
    { type: 'queue-operation', operation: 'enqueue', timestamp: at(0), sessionId: 'known', content: [image] },
    { type: 'queue-operation', operation: 'dequeue', timestamp: at(0), sessionId: 'known' },
  ];
  for (let turn = 1; turn <= turns; turn++) {
    const text = { type: 'text', text: `prompt ${turn}` };
    records.push(
      {
        ...native,
        type: 'user',
        uuid: `user-${turn}`,
        parentUuid: turn === 1 ? null : `assistant-${turn - 1}`,
        promptId: `prompt-${turn}`,
        timestamp: at(turn * 2),
        message: { role: 'user', content: turn === 1 ? [image, text] : [text] },
        ...(turn === 1 ? opening : {}),
      },
      {
        ...native,
        type: 'assistant',
        uuid: `assistant-${turn}`,
        parentUuid: `user-${turn}`,
        requestId: `request-${turn}`,
        timestamp: at(turn * 2 + 1),
        message: {
          id: `reply-${turn}`,
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [{ type: 'text', text: `answer ${turn}` }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    );
  }
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  return screenshotSource(file);
}

function screenshotSource(file: string): SessionFile {
  return { agent: 'claude', file, sessionId: 'known', ...revisionOf(fs.statSync(file, { bigint: true })) };
}

test('a session read finds the opening of a Claude session past the first 64 KiB', () => {
  const directory = tempDir('session-read-far-');
  const inScope = folderMatcher([directory]);
  const source = screenshotSession(directory, 100_000, 1);
  const result = boundedSessionRead(source, 2, () => 'scope', null, inScope);
  assert.deepEqual(result.notes, []);
  assert.equal(result.state, 'current');
  assert.equal(result.turns[0].summary, 'answer 1');
  const facts = new AgentReadSources().resolve(source, () => 'scope', inScope);
  assert.equal(facts?.turns[0].promptId, 'prompt-1');

  for (const [opening, note] of [
    [{ sessionId: 'other' }, /different session/],
    [{ sessionId: undefined }, /identity is unavailable/],
    [{ cwd: path.join(directory, '..', 'outside') }, /repository scope/],
  ] as const) {
    const altered = screenshotSession(directory, 100_000, 1, opening);
    const refused = boundedSessionRead(altered, 2, () => 'scope', null, inScope);
    assert.equal(refused.state, 'stale');
    assert.deepEqual(refused.turns, []);
    assert.match(refused.notes.join(' '), note);
    assert.equal(
      new AgentReadSources().resolve(altered, () => 'scope', inScope),
      null,
    );
  }
});

test('the first read of a session with a 600 KiB first prompt returns its turns without the image', () => {
  const directory = tempDir('session-read-image-');
  for (const turns of [1, 2]) {
    repeatedRecords.forgetClaudeRepeatedMaps();
    const source = screenshotSession(directory, 600 * 1024, turns);
    const window = openReadWindow();
    const result = boundedSessionRead(source, 5, () => 'scope', null, folderMatcher([directory]));
    const tally = closeReadWindow(window);
    assert.equal(result.state, 'current');
    assert.deepEqual(
      result.turns.map((turn) => [turn.promptId, turn.summary]),
      [
        ['prompt-2', 'answer 2'],
        ['prompt-1', 'answer 1'],
      ].slice(2 - turns),
    );
    assert.match(result.turns.at(-1)!.prompt, /prompt 1/);
    assert.equal(result.partial, false);
    assert.deepEqual(result.notes, []);
    assert.doesNotMatch(JSON.stringify(result), /AAAA/);
    // The directory check and the turns each read the file at most once.
    assert.ok(tally.bytes <= 2 * source.size, `read ${tally.bytes} of ${source.size} bytes`);
  }
});

test('a session read that holds the whole file returns every turn when the repeated-record map runs out of time', () => {
  const directory = tempDir('session-read-repeated-');
  // The opening of the first file lies in the first 64 KiB, and the opening of the second lies past them.
  for (const imageBytes of [0, 600 * 1024]) {
    repeatedRecords.forgetClaudeRepeatedMaps();
    const { file } = screenshotSession(directory, imageBytes, 3);
    const records = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    const progress = JSON.stringify({ type: 'progress', text: 'x'.repeat(300 * 1024) });
    const later = records.splice(-2);
    // The third turn follows a second copy of the second turn, as a resumed session records it.
    fs.writeFileSync(file, [...records, progress, ...records.slice(4), ...later].join('\n') + '\n');
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 20));
    const result = boundedSessionRead(screenshotSource(file), 5, () => 'scope', null, folderMatcher([directory]));
    clock.mockRestore();
    assert.deepEqual(
      result.turns.map((turn) => [turn.promptId, turn.summary]),
      [
        ['prompt-3', 'answer 3'],
        ['prompt-2', 'answer 2'],
        ['prompt-1', 'answer 1'],
      ],
    );
    assert.equal(result.partial, false);
  }
});

test('a session read keeps its tail when more than the tail follows a far opening', () => {
  const directory = tempDir('session-read-image-tail-');
  const { file } = screenshotSession(directory, 600 * 1024, 2);
  const [last, ...earlier] = fs.readFileSync(file, 'utf8').trimEnd().split('\n').reverse();
  const progress = JSON.stringify({ type: 'progress', text: 'x'.repeat(SESSION_READ_LIMITS.bytes) });
  const prompt = earlier.shift()!;
  fs.writeFileSync(file, [...earlier.reverse(), progress, prompt, last].join('\n') + '\n');
  repeatedRecords.claudeRepeatedMap(file, Number.MAX_SAFE_INTEGER);
  const window = openReadWindow();
  const result = boundedSessionRead(screenshotSource(file), 5, () => 'scope', null, folderMatcher([directory]));
  const tally = closeReadWindow(window);
  assert.deepEqual(
    result.turns.map((turn) => turn.promptId),
    ['prompt-2'],
  );
  assert.equal(result.partial, true);
  assert.match(result.notes.join(' '), /does not establish complete session history/);
  assert.ok(tally.bytes < fs.statSync(file).size + SESSION_READ_LIMITS.bytes);

  // A file past the whole-file limit keeps the tail too, and the tail holds no prompt.
  const large = screenshotSession(directory, SESSION_READ_LIMITS.wholeBytes / 2, 1);
  const largeWindow = openReadWindow();
  const unread = boundedSessionRead(large, 5, () => 'scope', null, folderMatcher([directory]));
  assert.ok(closeReadWindow(largeWindow).bytes < large.size + SESSION_READ_LIMITS.bytes);
  assert.equal(unread.state, 'unparsed');
  assert.equal(unread.partial, true);
});

test('a session read takes the whole file up to exactly 448 KiB after a far opening', () => {
  const directory = tempDir('session-read-image-edge-');
  const tailBytes = SESSION_READ_LIMITS.bytes - 64 * 1024;
  // The newline of the opening record is the last byte of one read, then the first byte of the next.
  const readEnd = 64 * 1024 + 3 * 256 * 1024;
  for (const openingEnd of [readEnd, readEnd + 1]) {
    const session = (padding: string) => {
      const { file } = screenshotSession(directory, 400_000, 1, { padding });
      const records = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
      const answer = records.pop()!;
      return { file, answer, head: records.join('\n') + '\n' };
    };
    const { file, answer, head } = session('x'.repeat(openingEnd - session('').head.length));
    assert.equal(head.length, openingEnd);
    for (const [after, turns] of [
      [tailBytes, ['prompt-1']],
      [tailBytes + 1, []],
    ] as const) {
      const progress = (text: string) => JSON.stringify({ type: 'progress', text }) + '\n';
      const rest = after - answer.length - 1 - progress('').length;
      fs.writeFileSync(file, head + answer + '\n' + progress('x'.repeat(rest)));
      assert.equal(fs.statSync(file).size, openingEnd + after);
      const result = boundedSessionRead(screenshotSource(file), 5, () => 'scope', null, folderMatcher([directory]));
      assert.deepEqual(
        result.turns.map((turn) => turn.promptId),
        turns,
      );
      assert.equal(result.partial, turns.length === 0);
    }
  }
});

test('source resolution keeps its byte total when the opening is far into a large source', () => {
  const directory = tempDir('session-read-image-total-');
  // The file holds about 6 MiB and its opening ends near the end, so reading both would pass the total.
  const source = screenshotSession(directory, 3 * 1024 * 1024, 1);
  const window = openReadWindow();
  const facts = new AgentReadSources().resolve(source, () => 'scope', folderMatcher([directory]));
  assert.ok(closeReadWindow(window).bytes <= AGENT_SOURCE_LIMITS.bytes);
  assert.equal(facts, null);
});

test('bounded session reads preserve native provider turns and reject stale scope and source revisions', () => {
  const directory = tempDir('session-read-');
  for (const agent of ['claude', 'codex'] as const) {
    const file = path.join(directory, `${agent}.jsonl`);
    const head =
      agent === 'claude'
        ? {
            type: 'user',
            promptId: 'first',
            sessionId: 'known',
            cwd: directory,
            timestamp: '2026-10-08T12:00:00Z',
            message: { role: 'user', content: 'first prompt' },
          }
        : {
            type: 'session_meta',
            timestamp: '2026-10-08T12:00:00Z',
            payload: { id: 'known', cwd: directory, source: 'cli' },
          };
    const records: unknown[] = [head, { type: 'ignored', text: 'x'.repeat(SESSION_READ_LIMITS.bytes * 2) }];
    for (let n = 1; n <= 3; n++) {
      const timestamp = `2026-10-08T12:00:0${n}Z`;
      if (agent === 'claude')
        records.push(
          {
            type: 'user',
            promptId: `prompt-${n}`,
            sessionId: 'known',
            cwd: directory,
            timestamp,
            message: { role: 'user', content: `prompt ${n}` },
          },
          {
            type: 'assistant',
            timestamp,
            message: {
              id: `reply-${n}`,
              role: 'assistant',
              model: 'claude-opus-5-5',
              content: [{ type: 'text', text: `answer ${n}` }],
              stop_reason: 'end_turn',
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
        );
      else
        records.push(
          { type: 'event_msg', timestamp, payload: { type: 'task_started', turn_id: `turn-${n}` } },
          { type: 'turn_context', timestamp, payload: { turn_id: `turn-${n}`, model: 'gpt-6.1-sol', effort: 'high' } },
          { type: 'event_msg', timestamp, payload: { type: 'user_message', message: `prompt ${n}` } },
          {
            type: 'event_msg',
            timestamp,
            payload: { type: 'task_complete', turn_id: `turn-${n}`, last_agent_message: `answer ${n}` },
          },
        );
    }
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const source = { agent, file, sessionId: 'known', cwd: directory, ...stat };
    const window = openReadWindow();
    const result = boundedSessionRead(source, 2, () => 'scope', 'local-agent', folderMatcher([directory]));
    const tally = closeReadWindow(window);
    assert.ok(tally.bytes <= 512 * 1024, `${agent} read ${tally.bytes} bytes`);
    assert.equal(result.state, 'current');
    assert.equal(result.partial, true);
    assert.equal(result.turns.length, 2);
    assert.equal(result.turns[0].prompt, 'prompt 3');
    assert.equal(result.turns[0].summary, 'answer 3');
    assert.equal(result.requester, 'local-agent');
    assert.equal('observation' in result, false);
    const sourceFacts = new AgentReadSources().resolve(source, () => 'scope', folderMatcher([directory]))!;
    assert.equal(sourceFacts.identitiesComplete, true);
    let completed = 0;
    const partial = boundedSessionRead(
      source,
      2,
      () => 'scope',
      'local-agent',
      folderMatcher([directory]),
      undefined,
      (facts) => {
        completed = facts.records.length;
        for (const record of facts.records) assert.equal(currentAgentRead(record, sourceFacts), true);
        return 'signed';
      },
    );
    assert.equal(partial.partial, true);
    assert.equal(completed, 2);
    assert.equal('readObservation' in partial, true);
    const observed = boundedSessionRead(
      source,
      2,
      () => 'scope',
      'local-agent',
      folderMatcher([directory]),
      (facts) => JSON.stringify(facts),
    ) as { observation?: string; turns: { promptId: string }[] };
    assert.deepEqual(JSON.parse(observed.observation!), {
      scope: 'scope',
      sourceRevision: guardedSourceRevision(file),
      latestTurn: observed.turns[0].promptId,
    });
    assert.equal(
      'observation' in
        boundedSessionRead(
          source,
          2,
          () => 'scope',
          null,
          folderMatcher([directory]),
          () => null,
        ),
      false,
    );
    assert.equal(
      boundedSessionRead(
        { ...source, dev: '999999999999999999999' },
        2,
        () => 'scope',
        null,
        folderMatcher([directory]),
      ).state,
      'stale',
    );
    assert.equal(
      boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([path.join(directory, 'other')])).state,
      'stale',
    );
    // Current opening checks must distinguish identity and directory changes from an append.
    const original = fs.readFileSync(file);
    for (const change of ['identity', 'missing identity', 'directory', 'outside'] as const) {
      const altered = structuredClone(head);
      const opening = agent === 'codex' ? (altered as any).payload : (altered as any);
      if (change === 'identity') opening[agent === 'codex' ? 'id' : 'sessionId'] = 'other';
      else if (change === 'missing identity') delete opening[agent === 'codex' ? 'id' : 'sessionId'];
      else
        opening.cwd = change === 'directory' ? path.join(directory, 'nested') : path.join(directory, '..', 'outside');
      fs.writeFileSync(
        file,
        [altered, ...records.slice(1), { type: 'ignored', text: 'x'.repeat(512) }]
          .map((record) => JSON.stringify(record))
          .join('\n') + '\n',
      );
      const refused = boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory]));
      assert.equal(refused.state, 'stale');
      assert.deepEqual(refused.turns, []);
      assert.match(
        refused.notes.join(' '),
        change === 'identity'
          ? /different session/
          : change === 'missing identity'
            ? /unavailable/
            : change === 'directory'
              ? /working directory changed/
              : /repository scope/,
      );
      fs.writeFileSync(file, original);
    }
    fs.renameSync(file, `${file}.retained`);
    fs.writeFileSync(file, original);
    const replaced = boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory]));
    assert.equal(replaced.state, 'stale');
    assert.match(replaced.notes.join(' '), /replaced/);
    fs.unlinkSync(file);
    fs.renameSync(`${file}.retained`, file);
    const openingRead = filesystem.openSync;
    const unavailable = vi.spyOn(filesystem, 'openSync').mockImplementation((...args: any[]) => {
      if (args[0] === file) throw Object.assign(new Error('unread opening'), { code: 'EACCES' });
      return (openingRead as any)(...args);
    });
    syncBuiltinESMExports();
    try {
      const refused = boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory]));
      assert.equal(refused.state, 'stale');
      assert.match(refused.notes.join(' '), /opening is unavailable/);
    } finally {
      unavailable.mockRestore();
      syncBuiltinESMExports();
    }
    const clock = vi
      .spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(SESSION_READ_LIMITS.qualificationMs + 1);
    try {
      const refused = boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory]));
      assert.equal(refused.state, 'stale');
      assert.match(refused.notes.join(' '), /time limit/);
    } finally {
      clock.mockRestore();
    }
    const nativeRead = filesystem.readSync;
    let wrote = false;
    const writing = vi.spyOn(filesystem, 'readSync').mockImplementation((...args: any[]) => {
      const bytes = (nativeRead as any)(...args);
      if (!wrote) {
        wrote = true;
        fs.appendFileSync(file, '\n');
      }
      return bytes;
    });
    syncBuiltinESMExports();
    try {
      const refused = boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory]));
      assert.equal(refused.state, 'stale');
      assert.deepEqual(refused.turns, []);
      assert.match(refused.notes.join(' '), /changed while Arc checked it/);
    } finally {
      writing.mockRestore();
      syncBuiltinESMExports();
      fs.writeFileSync(file, original);
    }
    let calls = 0;
    const stale = boundedSessionRead(
      source,
      2,
      () => (++calls === 1 ? 'before' : 'after'),
      null,
      folderMatcher([directory]),
    );
    assert.equal(stale.state, 'stale');
    assert.deepEqual(stale.turns, []);
    calls = 0;
    const changed = boundedSessionRead(
      source,
      2,
      () => {
        if (++calls === 3) fs.appendFileSync(file, '\n');
        return 'scope';
      },
      null,
      folderMatcher([directory]),
    );
    assert.equal(changed.state, 'stale');
    assert.deepEqual(changed.turns, []);
  }
  // A latest turn too large for the response leaves the reply without that turn, so it carries no observation.
  const file = path.join(directory, 'oversized.jsonl');
  const prompt = (content: string, timestamp: string) => ({
    type: 'user',
    sessionId: 'known',
    cwd: directory,
    timestamp,
    message: { role: 'user', content },
  });
  const reply = (n: number, timestamp: string) => ({
    type: 'assistant',
    timestamp,
    message: {
      id: `reply-${n}`,
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: `answer ${n}` }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const records = [
    prompt('small prompt', '2026-10-08T12:00:01Z'),
    reply(1, '2026-10-08T12:00:01Z'),
    prompt('y'.repeat(SESSION_READ_LIMITS.outputBytes), '2026-10-08T12:00:02Z'),
    reply(2, '2026-10-08T12:00:02Z'),
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const source = {
    agent: 'claude' as const,
    file,
    sessionId: 'known',
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ino: stat.ino,
  };
  const oversized = boundedSessionRead(
    source,
    2,
    () => 'scope',
    'local-agent',
    folderMatcher([directory]),
    () => 'signed',
  );
  assert.equal(oversized.state, 'current');
  assert.deepEqual(oversized.turns, []);
  assert.equal('observation' in oversized, false);
});

// A Codex opening record whose line, with its newline, takes exactly `bytes` bytes.
function codexOpeningLine(directory: string, bytes: number): Buffer {
  const record = (padding: string) =>
    JSON.stringify({
      type: 'session_meta',
      timestamp: '2026-10-08T12:00:00Z',
      payload: { id: 'known', cwd: directory, source: 'cli', base_instructions: padding },
    });
  const line = Buffer.from(record('x'.repeat(bytes - 1 - Buffer.byteLength(record('')))) + '\n');
  assert.equal(line.length, bytes);
  return line;
}

const codexTurn = Buffer.from(
  [
    { type: 'event_msg', timestamp: '2026-10-08T12:00:01Z', payload: { type: 'task_started', turn_id: 'turn-1' } },
    {
      type: 'turn_context',
      timestamp: '2026-10-08T12:00:01Z',
      payload: { turn_id: 'turn-1', model: 'gpt-6.1-sol', effort: 'high' },
    },
    { type: 'event_msg', timestamp: '2026-10-08T12:00:01Z', payload: { type: 'user_message', message: 'prompt' } },
    {
      type: 'event_msg',
      timestamp: '2026-10-08T12:00:01Z',
      payload: { type: 'task_complete', turn_id: 'turn-1', last_agent_message: 'answer' },
    },
  ]
    .map((record) => JSON.stringify(record) + '\n')
    .join(''),
);

function sessionSource(agent: SessionFile['agent'], file: string, directory: string) {
  return { agent, file, sessionId: 'known', cwd: directory, ...revisionOf(fs.statSync(file, { bigint: true })) };
}

const OPENING_UNAVAILABLE = 'The session opening is unavailable or changed while Arc checked it. Retry the command.';

test('a session read refuses a Codex opening record past 128 KiB without retry advice after reading at most 128 KiB', () => {
  const directory = tempDir('session-read-');
  const file = path.join(directory, 'codex.jsonl');
  fs.writeFileSync(file, Buffer.concat([codexOpeningLine(directory, CODEX_OPENING_BYTES + 1), codexTurn]));
  const window = openReadWindow();
  const refused = boundedSessionRead(
    sessionSource('codex', file, directory),
    2,
    () => 'scope',
    null,
    folderMatcher([directory]),
  );
  const tally = closeReadWindow(window);
  assert.equal(refused.state, 'stale');
  assert.deepEqual(refused.turns, []);
  assert.deepEqual(refused.notes, [
    'The session opening exceeds the 128 KiB read limit. This command cannot read this session.',
  ]);
  assert.doesNotMatch(refused.notes.join(' '), /retry/i);
  assert.ok(tally.bytes <= CODEX_OPENING_BYTES, `the qualification read ${tally.bytes} bytes`);
});

test('a session read keeps the retry refusals for an opening that a retry can read', () => {
  const directory = tempDir('session-read-');
  const file = path.join(directory, 'codex.jsonl');
  const read = (agent: SessionFile['agent'] = 'codex') =>
    boundedSessionRead(sessionSource(agent, file, directory), 2, () => 'scope', null, folderMatcher([directory]));
  // An opening record that ends at the last byte of the limit reads.
  fs.writeFileSync(file, Buffer.concat([codexOpeningLine(directory, CODEX_OPENING_BYTES), codexTurn]));
  const fits = read();
  assert.equal(fits.state, 'current');
  assert.deepEqual(
    fits.turns.map((turn) => [turn.prompt, turn.summary]),
    [['prompt', 'answer']],
  );
  // A first record that a writer has not finished, in a file that ends inside the limit or at it.
  for (const bytes of [512, CODEX_OPENING_BYTES]) {
    fs.writeFileSync(file, codexOpeningLine(directory, CODEX_OPENING_BYTES + 1).subarray(0, bytes));
    const unfinished = read();
    assert.equal(unfinished.state, 'stale');
    assert.deepEqual(unfinished.notes, [OPENING_UNAVAILABLE], `a file of ${bytes} bytes`);
  }
  const oversized = Buffer.concat([codexOpeningLine(directory, CODEX_OPENING_BYTES + 1), codexTurn]);
  fs.writeFileSync(file, oversized);
  const source = sessionSource('codex', file, directory);
  const openFile = filesystem.openSync;
  const unreadable = vi.spyOn(filesystem, 'openSync').mockImplementation((...args: any[]) => {
    if (args[0] === file) throw Object.assign(new Error('unread opening'), { code: 'EACCES' });
    return (openFile as any)(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory])).notes, [
      OPENING_UNAVAILABLE,
    ]);
  } finally {
    unreadable.mockRestore();
    syncBuiltinESMExports();
  }
  const readFile = filesystem.readSync;
  let wrote = false;
  const writing = vi.spyOn(filesystem, 'readSync').mockImplementation((...args: any[]) => {
    const bytes = (readFile as any)(...args);
    if (!wrote) {
      wrote = true;
      fs.appendFileSync(file, '\n');
    }
    return bytes;
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory])).notes, [
      OPENING_UNAVAILABLE,
    ]);
  } finally {
    writing.mockRestore();
    syncBuiltinESMExports();
  }
  fs.renameSync(file, `${file}.retained`);
  fs.writeFileSync(file, oversized);
  assert.deepEqual(boundedSessionRead(source, 2, () => 'scope', null, folderMatcher([directory])).notes, [
    'The session source was replaced. Retry after session discovery.',
  ]);
  // A Claude transcript that names no directory keeps its refusal, past the Codex limit too.
  fs.writeFileSync(
    file,
    JSON.stringify({
      type: 'user',
      sessionId: 'known',
      timestamp: '2026-10-08T12:00:00Z',
      message: { role: 'user', content: 'x'.repeat(CODEX_OPENING_BYTES) },
    }) + '\n',
  );
  assert.deepEqual(read('claude').notes, [OPENING_UNAVAILABLE]);
});

test('session attention stays unknown for hidden panels and unavailable facts', () => {
  assert.equal(sessionAttention(false, 'waiting', true), 'unknown');
  assert.equal(sessionAttention(true, 'waiting', false), 'input');
  for (const status of ['running', 'subagents', 'background'] as const)
    assert.equal(sessionAttention(true, status, false), 'running');
  assert.equal(sessionAttention(true, 'done', true), 'unread');
  assert.equal(sessionAttention(true, 'done', false), 'idle');
  assert.equal(sessionAttention(true, undefined, null), 'unknown');
});

// Agents must read every scoped session when the catalog exceeds one page of rows or of bytes.
test('session pages reach every source exactly once above the row and byte limits in measured pages', () => {
  const files = Array.from({ length: 300 }, (_, n) => pageFile(n));
  const keys = sessionPageSources(files).map((entry) => entry.source);
  for (const replyBytes of [undefined, 6000]) {
    pageProjections = 0;
    const pages = traverse(
      () => files,
      () => ({ replyBytes, row: variedName }),
    );
    const served = pages.flatMap((page) => page.sessions.map((row) => row.source));
    assert.deepEqual(served, keys);
    assert.ok(pages.reduce((sum, page) => sum + pageBytes(page), 0) > 4 * SESSION_READ_LIMITS.outputBytes);
    assert.ok(pages.length > 300 / SESSION_PAGE_LIMITS.rows + 1);
    assert.ok(pageProjections <= files.length + pages.length);
    for (const [index, page] of pages.entries()) {
      assert.ok(pageBytes(page) <= Math.min(SESSION_READ_LIMITS.outputBytes, replyBytes ?? Infinity));
      assert.ok(page.sessions.length > 0);
      assert.equal(page.complete, index === pages.length - 1);
      assert.equal(page.coverage, 'complete');
      assert.equal(page.freshness, 'current');
    }
  }
  const noted = traverse(
    () => files,
    () => ({
      replyBytes: 6000,
      fresh: false,
      row: (session) => ({ ...variedName(session), facts: 'stale', attention: 'unknown' }),
    }),
  );
  assert.deepEqual(
    noted.flatMap((page) => page.sessions.map((row) => row.source)),
    keys,
  );
  for (const page of noted) assert.ok(page.notes.length === 3 && pageBytes(page) <= 6000);
  const rows = traverse(
    () => files,
    () => ({ limit: 7 }),
  );
  assert.ok(rows.every((page) => page.sessions.length <= 7));
  assert.equal(rows.length, Math.ceil(300 / 7));
});

// A forged or stale cursor must refuse instead of serving a wrong or empty page, and every cursor stays short.
test('session cursors refuse forgery, modification, truncation, other secrets, and foreign bodies, and report scope changes separately', () => {
  const files = Array.from({ length: 3 }, (_, n) => pageFile(n, { sessionId: `${'L'.repeat(100_000)}${n}` }));
  const first = listPage(files, null, { limit: 1 });
  const cursor = first.next!;
  assert.ok(cursor.length <= 512);
  assert.equal(readSessionCursor(cursor, pageSecret, pageScope).status, 'valid');
  const bytes = Buffer.from(cursor, 'base64url');
  const flipped = (index: number) => {
    const copy = Buffer.from(bytes);
    copy[index] ^= 1;
    return copy.toString('base64url');
  };
  const body = JSON.parse(bytes.subarray(32).toString('utf8'));
  const signed = (value: unknown) => {
    const text = Buffer.from(JSON.stringify(value));
    return Buffer.concat([crypto.createHmac('sha256', pageSecret).update(text).digest(), text]).toString('base64url');
  };
  assert.equal(readSessionCursor(signed(body), pageSecret, pageScope).status, 'valid');
  for (const refused of [
    crypto.randomBytes(200).toString('base64url'),
    flipped(0),
    flipped(bytes.length - 3),
    cursor.slice(0, -4),
    cursor.slice(0, 40),
    `${cursor}A`,
    `${cursor}=`,
    'A'.repeat(513),
    '',
    signed({ ...body, extra: true }),
    signed({ ...body, coverage: 'true' }),
    signed({ ...body, version: 2 }),
    signed({ ...body, last: 'short' }),
    signed([body]),
    Buffer.concat([crypto.createHmac('sha256', pageSecret).update('{').digest(), Buffer.from('{')]).toString(
      'base64url',
    ),
    12,
    null,
  ])
    assert.equal(readSessionCursor(refused, pageSecret, pageScope).status, 'refused');
  assert.equal(readSessionCursor(cursor, crypto.randomBytes(32), pageScope).status, 'refused');
  assert.equal(readSessionCursor(cursor, pageSecret, sessionScopeDigest('other scope')).status, 'scope');
  assert.equal(readSessionCursor(cursor, crypto.randomBytes(32), sessionScopeDigest('other scope')).status, 'refused');
  for (const coverage of [true, false])
    for (const fresh of [true, false])
      assert.ok(encodeSessionCursor({ ...body, coverage, fresh }, pageSecret).length <= 512);
});

// Oversized recorded values must not hide a session or push the reply past its budget.
test('session pages cap oversized fields, reduce a row to its identity, and refuse when no row or empty page fits', () => {
  const huge = 'x'.repeat(20_000);
  const file = pageFile(1, { sessionId: 'I'.repeat(5000), file: `C:/Users/Mixed/${'P'.repeat(5000)}.jsonl` });
  const capped = listPage([file], null, {
    row: () => ({
      name: '\u{1F600}'.repeat(3000),
      setup: { model: huge, effort: huge, source: 'recorded' },
      labels: Array.from({ length: 300 }, (_, n) => ({ name: `label-${n}`, source: 'reader' as const })),
      parent: { id: huge, relation: 'reader' },
    }),
  });
  const [row] = capped.sessions;
  assert.deepEqual(row.truncated, ['id', 'path', 'name', 'setup.model', 'setup.effort', 'labels', 'parent.id']);
  assert.deepEqual([row.id, row.path, row.setup.model, row.setup.effort, row.labels], [null, null, null, null, null]);
  assert.deepEqual(row.parent, { id: null, relation: 'reader' });
  assert.ok(row.name!.length > 2000 && pageBytes(row.name) <= SESSION_PAGE_LIMITS.fieldBytes);
  assert.equal(row.name, '\u{1F600}'.repeat(row.name!.length / 2));
  assert.equal(row.source, sessionSourceKey(file.agent, file.sessionId, file.file));
  assert.ok(capped.notes.some((note) => note.includes('truncated')));
  const edge = 'n'.repeat(SESSION_PAGE_LIMITS.fieldBytes - 2);
  const kept = listPage([pageFile(2)], null, {
    row: () => ({ name: edge, setup: { model: edge, effort: null, source: 'recorded' } }),
  });
  assert.deepEqual([kept.sessions[0].name, kept.sessions[0].setup.model, kept.sessions[0].truncated], [edge, edge, []]);
  const tight = traverse(
    () => [pageFile(3), pageFile(4)],
    () => ({ replyBytes: 1500, row: () => ({ name: 'n'.repeat(4000) }) }),
  );
  assert.equal(tight.length, 2);
  for (const page of tight) {
    assert.ok(pageBytes(page) <= 1500);
    assert.equal(page.sessions.length, 1);
    const [minimal] = page.sessions;
    assert.deepEqual(
      [minimal.id, minimal.path, minimal.name, minimal.setup.model, minimal.labels],
      [null, null, null, null, null],
    );
    assert.deepEqual(minimal.truncated, ['id', 'path', 'name', 'setup.model', 'setup.effort', 'labels']);
    assert.deepEqual([minimal.runStatus, minimal.facts, minimal.ambiguous], ['done', 'current', false]);
  }
  assert.throws(() => listPage([pageFile(3)], null, { replyBytes: 300 }), /window metadata/);
  const pair = sessionPageSources([pageFile(5), pageFile(6)]).map((entry) => entry.session);
  const exhausted = listPage(pair, null, { limit: 1 }).next;
  for (const [files, cursor, catalog] of [
    [[], null, 'complete'],
    [[], null, 'unavailable'],
    [pair.slice(0, 1), exhausted, 'complete'],
  ] as const) {
    const empty = listPage([...files], cursor, { catalog });
    assert.deepEqual([empty.sessions, empty.next], [[], null]);
    const bytes = pageBytes(empty);
    assert.deepEqual(listPage([...files], cursor, { catalog, replyBytes: bytes }), empty);
    assert.throws(() => listPage([...files], cursor, { catalog, replyBytes: bytes - 1 }), /window metadata/);
  }
});

// Agents must tell apart transcripts that share a session ID, and notes must not echo that ID.
test('session pages mark every source of a shared session ID, including an oversized one, without naming it in notes', () => {
  const longId = 'S'.repeat(9000);
  const files = [
    pageFile(1, { sessionId: 'shared-id' }),
    pageFile(2, { sessionId: 'shared-id' }),
    pageFile(3, { sessionId: longId }),
    pageFile(4, { sessionId: longId }),
    pageFile(5),
  ];
  const pages = traverse(
    () => files,
    () => ({ limit: 1 }),
  );
  const rows = pages.flatMap((page) => page.sessions);
  assert.deepEqual(
    rows.map((row) => row.source),
    sessionPageSources(files).map((entry) => entry.source),
  );
  assert.deepEqual(
    rows
      .filter((row) => row.ambiguous)
      .map((row) => sessionSourceKey(row.provider, row.id ?? longId, row.path!))
      .sort(),
    files
      .slice(0, 4)
      .map((file) => sessionSourceKey(file.agent, file.sessionId, file.file))
      .sort(),
  );
  for (const page of pages) {
    const notes = page.notes.join(' ');
    assert.ok(!notes.includes('shared-id') && !notes.includes('SSS'));
    assert.equal(notes.includes('more than one transcript'), page.sessions[0].ambiguous);
  }
});

// A traversal must report incomplete coverage whenever a source before the cursor could have been missed.
test('session page coverage survives appends and later additions but clears on earlier changes, missing identity, and incomplete discovery', () => {
  const sorted = sessionPageSources(Array.from({ length: 6 }, (_, n) => pageFile(n))).map((entry) => entry.session);
  const key = (file: SessionFile) => sessionSourceKey(file.agent, file.sessionId, file.file);
  const extras = Array.from({ length: 200 }, (_, n) => pageFile(100 + n));
  const after = extras.find((file) => key(file) > key(sorted.at(-1)!))!;
  const before = extras.find((file) => key(file) < key(sorted[0]))!;
  const run = (change: (page: number) => SessionFile[], options: (page: number) => PageOptions = () => ({})) =>
    traverse(change, (page) => ({ limit: 2, ...options(page) }));
  const grown = run((page) => sorted.map((file) => ({ ...file, size: file.size + page * 100, mtimeMs: page + 1 })));
  assert.deepEqual([grown.at(-1)!.coverage, grown.at(-1)!.complete], ['complete', true]);
  for (const dev of [0, '0']) {
    const zero = run(() => [{ ...sorted[0], dev }, ...sorted.slice(1)]);
    assert.deepEqual([zero.at(-1)!.coverage, zero.at(-1)!.complete], ['complete', true]);
  }
  const added = run((page) => (page ? [...sorted, after] : sorted));
  assert.deepEqual(
    added.flatMap((page) => page.sessions.map((row) => row.source)),
    sessionPageSources([...sorted, after]).map((entry) => entry.source),
  );
  assert.deepEqual([added.at(-1)!.coverage, added.at(-1)!.complete], ['complete', true]);
  for (const change of [
    (page: number) => (page === 1 ? [before, ...sorted] : sorted),
    (page: number) => (page ? sorted.slice(1) : sorted),
    (page: number) => (page ? [{ ...sorted[0], dev: '8' }, ...sorted.slice(1)] : sorted),
    () => [{ ...sorted[0], dev: undefined }, ...sorted.slice(1)],
    () => [{ ...sorted[0], ino: 2 ** 60 }, ...sorted.slice(1)],
    () => [{ ...sorted[0], ino: 0 }, ...sorted.slice(1)],
    () => [{ ...sorted[0], ino: '0' }, ...sorted.slice(1)],
  ]) {
    const pages = run(change);
    assert.deepEqual(
      pages.slice(1).map((page) => [page.coverage, page.complete]),
      pages.slice(1).map(() => ['incomplete', false]),
    );
    assert.ok(pages.at(-1)!.notes.some((note) => note.includes('incomplete')));
  }
  const discovery = run(
    () => sorted,
    (page) => ({ catalog: page === 1 ? 'incomplete' : 'complete' }),
  );
  assert.deepEqual(
    discovery.map((page) => page.coverage),
    ['complete', 'incomplete', 'incomplete'],
  );
  for (const [options, freshness] of [
    [(page: number): PageOptions => ({ fresh: page !== 0 }), ['stale', 'stale', 'stale']],
    [
      (page: number): PageOptions => ({ current: (file) => page !== 1 || file !== sorted[2] }),
      ['current', 'stale', 'stale'],
    ],
  ] as const) {
    const pages = run(() => sorted, options);
    assert.deepEqual(
      pages.map((page) => page.freshness),
      freshness,
    );
    assert.deepEqual([pages.at(-1)!.coverage, pages.at(-1)!.complete], ['complete', false]);
  }
  assert.throws(() => listPage(sorted, grown[0].next, { catalog: 'unavailable' }), /catalog is unavailable/);
  const empty = listPage([], null, { catalog: 'unavailable' });
  assert.deepEqual([empty.sessions, empty.next, empty.coverage, empty.complete], [[], null, 'unavailable', false]);
});

test('exact decimal source identity distinguishes adjacent Windows inodes and keeps conservative fallback', () => {
  const snapshot = fs.statSync(__filename, { bigint: true });
  const before = revisionOf(
    Object.assign(Object.create(snapshot), { dev: 0n, ino: 56576470320201115n, size: 100n, mtimeNs: 1234567890n }),
  );
  const after = revisionOf(
    Object.assign(Object.create(snapshot), { dev: 0n, ino: 56576470320201114n, size: 150n, mtimeNs: 1234567890n }),
  );
  const source = { agent: 'claude' as const, file: 'source', sessionId: 's', ...before };
  assert.equal(before.dev, '0');
  assert.equal(before.ino, '56576470320201115');
  assert.equal(before.mtimeMs, 1234.56789);
  assert.notEqual(before.ino, after.ino, 'adjacent inodes collapsed');
  assert.equal(supportedFileIdentity(before), true);
  assert.equal(sessionSourceAdmitted(source, { ...before, size: 150 }), true);
  assert.equal(sessionSourceAdmitted(source, after), false, 'a larger replacement acquired source ownership');
  assert.equal(sessionSourceAdmitted({ ...source, dev: undefined, ino: undefined }, { ...before, size: 150 }), false);
  assert.equal(sessionSourceAdmitted({ ...source, dev: undefined, ino: undefined }, before), true);
  assert.equal(sessionSourceAdmitted({ ...source, dev: undefined, ino: 0 }, { ...before, ino: 0 }), true);
  for (const ino of ['01', 'NaN', '-1', '1.5']) {
    assert.equal(sessionSourceAdmitted({ ...source, ino }, { ...before, ino }), false);
  }
  for (const change of [
    { size: -1 },
    { size: 0.5 },
    { size: Number.MAX_SAFE_INTEGER + 1 },
    { mtimeMs: NaN },
    { mtimeMs: Infinity },
  ]) {
    assert.equal(sessionSourceAdmitted(source, { ...before, ...change }), false);
  }
});

test('cold source facts validate restored completed identities and invalidate exact source changes', () => {
  const directory = tempDir('agent-source-facts-');
  const file = path.join(directory, 'session.jsonl');
  const timestamp = '2026-10-08T12:00:01Z';
  const records = [
    {
      type: 'user',
      promptId: 'p1',
      sessionId: 'known',
      cwd: directory,
      timestamp,
      message: { role: 'user', content: 'prompt' },
    },
    {
      type: 'assistant',
      timestamp,
      message: {
        id: 'answer',
        role: 'assistant',
        content: [{ type: 'text', text: 'answer' }],
        stop_reason: 'end_turn',
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const source = () => ({
    agent: 'claude' as const,
    file,
    sessionId: 'known',
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const cache = new AgentReadSources();
  const facts = cache.resolve(source(), () => 'scope', folderMatcher([directory]))!;
  assert.equal(facts.identitiesComplete, true);
  assert.equal(facts.historyComplete, true);
  assert.equal(facts.source, guardedSourceIdentity(source()));
  const record = {
    provider: facts.provider,
    sessionId: facts.sessionId,
    source: facts.source,
    scope: facts.scope,
    sourceRevision: facts.sourceRevision,
    promptId: 'p1',
    startedAt: Date.parse(timestamp),
  };
  const restored = JSON.parse(JSON.stringify([record])) as AgentReadRecord[];
  assert.equal(
    projectAgentRead(restored, (one) =>
      new AgentReadSources().resolve(source(), () => 'scope', folderMatcher([directory]), one.sourceRevision),
    ).size,
    1,
  );
  assert.equal(
    cache.resolve(source(), () => 'scope', folderMatcher([directory])),
    facts,
  );
  const snapshot = fs.statSync(file, { bigint: true });
  const stamp = vi.spyOn(filesystem, 'statSync').mockReturnValue({ ...snapshot, ctimeNs: snapshot.ctimeNs + 1n });
  syncBuiltinESMExports();
  try {
    assert.equal(
      cache.resolve(source(), () => 'scope', folderMatcher([directory]), record.sourceRevision),
      null,
    );
    assert.notEqual(guardedSourceRevision(file), record.sourceRevision);
  } finally {
    stamp.mockRestore();
    syncBuiltinESMExports();
  }
  fs.appendFileSync(file, '\n');
  assert.equal(
    projectAgentRead(restored, (one) =>
      cache.resolve(source(), () => 'scope', folderMatcher([directory]), one.sourceRevision),
    ).size,
    0,
  );
  const appended = cache.resolve(source(), () => 'scope', folderMatcher([directory]))!;
  assert.notEqual(appended.sourceRevision, record.sourceRevision);
  assert.equal(cache.resolve(source(), () => 'other', folderMatcher([directory]))!.scope, 'other');
  fs.writeFileSync(file, '{}\n');
  assert.equal(
    projectAgentRead(restored, (one) =>
      cache.resolve(source(), () => 'scope', folderMatcher([directory]), one.sourceRevision),
    ).size,
    0,
  );
  fs.renameSync(file, `${file}.old`);
  fs.writeFileSync(file, records.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  assert.notEqual(guardedSourceIdentity(source()), record.source);
  assert.equal(
    projectAgentRead(restored, (one) =>
      cache.resolve(source(), () => 'scope', folderMatcher([directory]), one.sourceRevision),
    ).size,
    0,
  );
  assert.equal(
    cache.resolve(source(), () => null, folderMatcher([directory])),
    null,
  );
  assert.equal(
    cache.resolve(source(), () => 'scope', folderMatcher([path.join(directory, 'elsewhere')])),
    null,
  );
  fs.rmSync(file);
  assert.equal(
    cache.resolve(
      { agent: 'claude', file, sessionId: 'known', size: 0, mtimeMs: 0 },
      () => 'scope',
      folderMatcher([directory]),
    ),
    null,
  );
});

test('source facts bound bytes and identity coverage without certifying omitted identities', () => {
  const directory = tempDir('agent-source-bounds-');
  const file = path.join(directory, 'session.jsonl');
  const source = () => ({
    agent: 'claude' as const,
    file,
    sessionId: 'known',
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const records = Array.from({ length: AGENT_SOURCE_LIMITS.identities + 1 }, (_, index) => [
    {
      type: 'user',
      promptId: `p${index}`,
      sessionId: 'known',
      cwd: directory,
      timestamp: new Date(1000000 + index * 1000).toISOString(),
      message: { role: 'user', content: 'prompt' },
    },
    {
      type: 'assistant',
      timestamp: new Date(1000000 + index * 1000).toISOString(),
      message: {
        id: `a${index}`,
        role: 'assistant',
        content: [{ type: 'text', text: 'answer' }],
        stop_reason: 'end_turn',
      },
    },
  ]).flat();
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const cache = new AgentReadSources();
  const facts = cache.resolve(source(), () => 'scope', folderMatcher([directory]))!;
  assert.equal(facts.identitiesComplete, false);
  assert.equal(facts.historyComplete, false);
  assert.equal(facts.turns.length, AGENT_SOURCE_LIMITS.identities);
  const last = facts.turns.at(-1)!;
  assert.equal(currentAgentRead({ ...facts, ...last }, facts), false);
  const firstBytes = source().size;
  const other = path.join(directory, 'other.jsonl');
  fs.writeFileSync(other, JSON.stringify(records[0]) + '\n');
  cache.resolve(
    { agent: 'claude', file: other, sessionId: 'known', ...revisionOf(fs.statSync(other, { bigint: true })) },
    () => 'scope',
    folderMatcher([directory]),
  );
  const evictedWindow = openReadWindow();
  cache.resolve(source(), () => 'scope', folderMatcher([directory]));
  assert.ok(closeReadWindow(evictedWindow).bytes > firstBytes);
  fs.writeFileSync(file, JSON.stringify(records[0]) + '\n' + ' '.repeat(AGENT_SOURCE_LIMITS.bytes));
  const window = openReadWindow();
  const large = cache.resolve(source(), () => 'scope', folderMatcher([directory]))!;
  const tally = closeReadWindow(window);
  assert.ok(tally.bytes <= AGENT_SOURCE_LIMITS.bytes);
  assert.equal(large.identitiesComplete, false);
  assert.deepEqual(large.turns, []);
  cache.clear();
  for (let index = 0; index <= AGENT_SOURCE_LIMITS.sources; index++) {
    const next = path.join(directory, `source-${index}.jsonl`);
    fs.writeFileSync(next, JSON.stringify(records[0]) + '\n');
    cache.resolve(
      { agent: 'claude', file: next, sessionId: 'known', ...revisionOf(fs.statSync(next, { bigint: true })) },
      () => 'scope',
      folderMatcher([directory]),
    );
  }
  const oldest = path.join(directory, 'source-0.jsonl');
  const evictedSources = openReadWindow();
  cache.resolve(
    { agent: 'claude', file: oldest, sessionId: 'known', ...revisionOf(fs.statSync(oldest, { bigint: true })) },
    () => 'scope',
    folderMatcher([directory]),
  );
  assert.equal(closeReadWindow(evictedSources).bytes, 2 * fs.statSync(oldest).size);
});

test('guarded source revisions refuse growth that ordinary admission accepts, replacement, and unreadable sources', () => {
  const file = path.join(tempDir('guarded-source-'), 'session.jsonl');
  fs.writeFileSync(file, '{}\n');
  const observed = guardedSourceRevision(file)!;
  assert.equal(guardedSourceRevision(file), observed);
  const before = revisionOf(fs.statSync(file, { bigint: true }));
  fs.appendFileSync(file, '{"type":"summary"}\n');
  const after = revisionOf(fs.statSync(file, { bigint: true }));
  if (supportedFileIdentity(before) && supportedFileIdentity(after))
    assert.equal(
      sessionSourceAdmitted(
        {
          agent: 'claude',
          file,
          sessionId: 's',
          size: before.size,
          mtimeMs: before.mtimeMs,
          dev: before.dev,
          ino: before.ino,
        },
        after,
      ),
      true,
    );
  const grown = guardedSourceRevision(file);
  assert.notEqual(grown, observed);
  fs.writeFileSync(file, '{"a":1}\n');
  assert.notEqual(guardedSourceRevision(file), observed);
  assert.notEqual(guardedSourceRevision(file), grown);
  fs.rmSync(file);
  assert.equal(guardedSourceRevision(file), null);
});

test('accepted no-turn commands retain positive status until qualified process closure', () => {
  const commands = [{ id: 'command', startedAt: 100 }];
  const status = (running: boolean, waiting: boolean, exited?: number, unchanged = true) =>
    sessionReadStatus('session', null, running, waiting, undefined, exited, { unchanged, mtimeMs: 150 }, commands);
  assert.equal(status(false, false), 'background');
  assert.equal(status(true, false), 'running');
  assert.equal(status(false, true), 'waiting');
  assert.equal(status(false, false, 200), 'stopped');
  assert.equal(status(false, false, 200, false), 'background');
  assert.equal(status(false, false, 99), 'background');
  assert.equal(status(false, false, 149), 'background');
});

test('the session read reports the subagent text in the current context', () => {
  const directory = tempDir('session-subagents-');
  const timestamp = (second: number) => new Date(Date.UTC(2026, 9, 22, 10, 0, second)).toISOString();
  const report = 'The reducer keys its cache by path.';
  const records = (subagent: boolean) => [
    { type: 'user', timestamp: timestamp(0), cwd: directory, message: { role: 'user', content: 'Review the reducer' } },
    ...(subagent
      ? [
          {
            type: 'assistant',
            timestamp: timestamp(1),
            message: {
              role: 'assistant',
              model: 'claude-opus-5',
              content: [{ type: 'tool_use', id: 'tu', name: 'Agent', input: { description: 'Review' } }],
            },
          },
          claudeSubagentResult.foreground(timestamp(2), 'tu', 'agent-review', 'Review', report),
        ]
      : []),
    {
      type: 'assistant',
      timestamp: timestamp(3),
      message: {
        role: 'assistant',
        id: 'm1',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Reviewed.' }],
        usage: { input_tokens: 1000, output_tokens: 1 },
      },
    },
  ];
  const read = (lines: object[], name: string, scope: string | null = 'scope') => {
    const file = path.join(directory, `${name}.jsonl`);
    const stamped = lines.map((record) => ({ ...record, sessionId: name }));
    fs.writeFileSync(file, stamped.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const source = { agent: 'claude' as const, file, sessionId: name, cwd: directory, ...stat };
    return boundedSessionRead(source, 2, () => scope, 'local-agent', folderMatcher([directory]));
  };
  const tokens = Math.ceil(Buffer.byteLength(report) / 2.79);
  const figure = read(records(true), 'figure');
  assert.deepEqual(figure.subagentContext, { tokens, share: tokens / 1000, partial: false }, JSON.stringify(figure));
  // A prompt that waits for its first reply leaves the figure on the turn before it.
  const waiting = [
    ...records(true),
    { type: 'user', timestamp: timestamp(4), cwd: directory, message: { role: 'user', content: 'Again' } },
  ];
  assert.deepEqual(read(waiting, 'waiting').subagentContext, figure.subagentContext);
  // A compaction after the request replaces the results, also when the turn's end moves past it.
  const boundary = (second: number, postTokens?: number) => ({
    type: 'system',
    subtype: 'compact_boundary',
    timestamp: timestamp(second),
    compactMetadata: { trigger: 'manual', preTokens: 1000, ...(postTokens ? { postTokens } : {}) },
  });
  const summary = (second: number) => ({
    type: 'user',
    timestamp: timestamp(second),
    isCompactSummary: true,
    message: { role: 'user', content: 'Summary' },
  });
  const interrupted = {
    type: 'user',
    timestamp: timestamp(5),
    cwd: directory,
    message: { role: 'user', content: '[Request interrupted by user]' },
  };
  for (const [name, after] of [
    ['measured', 200],
    ['unmeasured', undefined],
  ] as const) {
    const moved = read([...records(true), boundary(4, after), summary(4), interrupted], `moved-${name}`);
    assert.equal(moved.subagentContext?.tokens, 0, name);
    assert.equal(moved.subagentContext?.share, after ? 0 : null, name);
    // With no recorded level in the read, the compaction still supplies one to a prompt that follows it.
    const only = read([boundary(3, after), summary(3), waiting.at(-1)!], `only-${name}`);
    assert.deepEqual(only.subagentContext, { tokens: 0, share: after ? 0 : null, partial: false }, name);
  }
  assert.deepEqual(read(records(false), 'none').subagentContext, { tokens: 0, share: 0, partial: false });
  assert.equal(read(records(true), 'stale', null).subagentContext, null);
});

test('the session read marks the subagent text partial when the only result lost its launch', () => {
  const directory = tempDir('session-dropped-launch-');
  const timestamp = (second: number) => new Date(Date.UTC(2026, 9, 22, 10, 0, second)).toISOString();
  const launches = Array.from({ length: 1025 }, (_, index) => ({
    type: 'assistant',
    timestamp: timestamp(1),
    message: {
      role: 'assistant',
      model: 'claude-opus-5',
      content: [
        {
          type: 'tool_use',
          id: `tu-${index}`,
          name: 'Agent',
          input: { description: `Review ${index}`, run_in_background: true },
        },
      ],
    },
  }));
  const lines = [
    { type: 'user', timestamp: timestamp(0), cwd: directory, message: { role: 'user', content: 'Run many reviews' } },
    ...launches,
    claudeSubagentResult.notice(timestamp(2), 'tu-0', 'agent-0', 'The oldest review finished.'),
    {
      type: 'assistant',
      timestamp: timestamp(3),
      message: {
        role: 'assistant',
        id: 'm1',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Reviewed.' }],
        usage: { input_tokens: 1000, output_tokens: 1 },
      },
    },
  ].map((record) => ({ ...record, sessionId: 'dropped' }));
  const file = path.join(directory, 'dropped.jsonl');
  fs.writeFileSync(file, lines.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const source = { agent: 'claude' as const, file, sessionId: 'dropped', cwd: directory, ...stat };
  const read = boundedSessionRead(source, 2, () => 'scope', 'local-agent', folderMatcher([directory]));
  assert.deepEqual(read.subagentContext, { tokens: 0, share: 0, partial: true });
});

test('the session read keeps the subagent text a Codex compaction retained', () => {
  const directory = tempDir('session-codex-subagents-');
  const timestamp = (second: number) => new Date(Date.UTC(2026, 9, 22, 10, 0, second)).toISOString();
  const turnId = '01a032c9-1e07-78b2-ae0c-dc76f2dd7901';
  const sessionId = '01a032c9-1a92-7931-845c-723117d24dbe';
  const notification = {
    type: 'message',
    role: 'user',
    content: [
      {
        type: 'input_text',
        text: `<subagent_notification>\n${JSON.stringify({ agent_path: '/root/review_sol', status: { completed: 'The reducer keys its cache by path.' } })}\n</subagent_notification>`,
      },
    ],
    internal_chat_message_metadata_passthrough: { content_item_kinds: ['multi_agent.subagent_notification'] },
  };
  const counts = { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0 };
  const records = (kept: object[]) => [
    {
      timestamp: timestamp(0),
      type: 'session_meta',
      payload: { id: sessionId, session_id: sessionId, cwd: directory, originator: 'codex_vscode', source: 'vscode' },
    },
    { timestamp: timestamp(1), type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } },
    {
      timestamp: timestamp(2),
      type: 'turn_context',
      payload: { turn_id: turnId, cwd: directory, model: 'gpt-5.6-sol' },
    },
    { timestamp: timestamp(3), type: 'event_msg', payload: { type: 'user_message', message: 'Review the reducer' } },
    {
      timestamp: timestamp(4),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'spawn_agent',
        call_id: 'call_review',
        arguments: JSON.stringify({ task_name: 'review_sol' }),
      },
    },
    { timestamp: timestamp(5), type: 'response_item', payload: notification },
    {
      timestamp: timestamp(6),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { last_token_usage: counts, total_token_usage: counts, model_context_window: 258400 },
      },
    },
    { timestamp: timestamp(7), type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId } },
    { timestamp: timestamp(8), type: 'compacted', payload: { replacement_history: kept } },
    // The context the compaction kept, measured before any later request.
    {
      timestamp: timestamp(9),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { ...counts, input_tokens: 0, output_tokens: 0, total_tokens: 400 },
          model_context_window: 258400,
        },
      },
    },
  ];
  const read = (lines: object[], name: string) => {
    const file = path.join(directory, `rollout-2026-10-22T10-00-00-${name}.jsonl`);
    fs.writeFileSync(file, lines.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const source = { agent: 'codex' as const, file, sessionId, cwd: directory, ...stat };
    return boundedSessionRead(source, 2, () => 'scope', 'local-agent', folderMatcher([directory]));
  };
  const tokens = Math.ceil(Buffer.byteLength(notification.content[0].text) / 4);
  const kept = read(records([notification]), 'kept').subagentContext;
  assert.deepEqual(kept, { tokens, share: tokens / 400, partial: false });
  assert.deepEqual(read(records([]), 'removed').subagentContext, { tokens: 0, share: 0, partial: false });
});

test('the session read keeps the subagent text a delayed Codex turn context reports', () => {
  const directory = tempDir('session-codex-delayed-subagents-');
  const timestamp = (second: number) => new Date(Date.UTC(2026, 9, 22, 10, 0, second)).toISOString();
  const turnId = '01a032c9-1e07-78b2-ae0c-dc76f2dd7902';
  const sessionId = '01a032c9-1a92-7931-845c-723117d24dbf';
  const text = `<subagent_notification>\n${JSON.stringify({ agent_path: '/root/review_sol', status: { completed: 'The reducer keys its cache by path.' } })}\n</subagent_notification>`;
  const counts = { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0 };
  const lines = [
    {
      timestamp: timestamp(0),
      type: 'session_meta',
      payload: { id: sessionId, session_id: sessionId, cwd: directory, originator: 'codex_vscode', source: 'vscode' },
    },
    { timestamp: timestamp(1), type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } },
    { timestamp: timestamp(2), type: 'event_msg', payload: { type: 'user_message', message: 'Review the reducer' } },
    {
      timestamp: timestamp(3),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'spawn_agent',
        call_id: 'call_review',
        arguments: JSON.stringify({ task_name: 'review_sol' }),
      },
    },
    {
      timestamp: timestamp(4),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text }],
        internal_chat_message_metadata_passthrough: { content_item_kinds: ['multi_agent.subagent_notification'] },
      },
    },
    {
      timestamp: timestamp(5),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        content: [{ type: 'output_text', text: 'Reviewed.' }],
      },
    },
    {
      timestamp: timestamp(6),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { last_token_usage: counts, total_token_usage: counts, model_context_window: 258400 },
      },
    },
    { timestamp: timestamp(7), type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId } },
    // The turn context arrives after the turn closed, so it bills the request the turn already holds.
    {
      timestamp: timestamp(8),
      type: 'turn_context',
      payload: { turn_id: turnId, cwd: directory, model: 'gpt-5.6-sol' },
    },
  ];
  const file = path.join(directory, 'rollout-2026-10-22T10-00-00-delayed.jsonl');
  fs.writeFileSync(file, lines.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const source = { agent: 'codex' as const, file, sessionId, cwd: directory, ...stat };
  const tokens = Math.ceil(Buffer.byteLength(text) / 4);
  const read = boundedSessionRead(source, 2, () => 'scope', 'local-agent', folderMatcher([directory]));
  assert.deepEqual(read.subagentContext, { tokens, share: tokens / 1000, partial: false });
});

test('an unresolved task notice withholds completion after a quiet turn without a process end', () => {
  const endedAt = Date.now() - 2 * 60 * 60 * 1000;
  const outcome = {
    startedAt: endedAt - 1000,
    endedAt,
    finished: false,
    error: false,
    interrupted: false,
    taskCompletions: [
      {
        toolId: 'missing-tool',
        taskId: 'missing-task',
        status: 'completed',
        kind: 'unknown' as const,
        closedAt: endedAt,
      },
    ],
  };
  assert.equal(
    sessionReadStatus('session', outcome, false, false, undefined, undefined, { unchanged: true, mtimeMs: endedAt }),
    undefined,
  );
  assert.equal(
    sessionReadStatus('session', outcome, false, false, undefined, endedAt + 1, { unchanged: true, mtimeMs: endedAt }),
    'stopped',
  );
});

test('current question reads retain exact identities and options within the reply limit without secret questions', () => {
  const question = {
    id: '["request_user_input_async","item",0]',
    question: 'Which result?',
    header: '',
    options: [{ label: 'Yes', description: 'Keep it' }],
    multiSelect: false,
    secret: false,
  };
  const ask = {
    kind: 'question' as const,
    id: 'item',
    questions: [question, { ...question, id: 'secret', question: 'private', secret: true }],
    input: {},
    toolUseId: 'item',
  };
  const current = sessionQuestions({ turns: [] }, [ask]);
  assert.deepEqual(current.questions, {
    state: 'current',
    items: [{ id: question.id, question: question.question, options: question.options }],
  });
  assert.equal(JSON.stringify(current).includes('private'), false);
  assert.deepEqual(sessionQuestions({}, null).questions, { state: 'unavailable', items: [] });
  const bounded = sessionQuestions({}, [
    {
      ...ask,
      questions: [question, { ...question, id: 'big', question: 'x'.repeat(SESSION_READ_LIMITS.outputBytes) }],
    },
  ]);
  assert.equal(bounded.questions.state, 'partial');
  assert.equal(bounded.questions.items.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) < SESSION_READ_LIMITS.outputBytes);
});
