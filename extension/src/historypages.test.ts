import { test, vi } from 'vitest';
import assert from 'node:assert';
import * as fs from 'node:fs';
import { tempDir } from './temproot.ts';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import {
  createCommitRepositoryCursor,
  scanCommitRepositorySource,
  COMMIT_REPOSITORY_RECORD_BYTES,
  COMMIT_REPOSITORY_FACT_LIMIT,
} from './codexhistory.ts';
import { worktreeCreationCommand } from './turnfixtures.ts';

import {
  SessionHistory,
  HISTORY_BUDGET_MAX_MIB,
  HISTORY_BUDGET_MIN_MIB,
  HISTORY_EMPTY_RUN_LIMIT,
  HISTORY_PAGE_READ_CEILING,
  HISTORY_PAGE_TURNS,
  HistoryPage,
  HistoryPageOutcome,
  admitHistoryRecords,
  afterFarPage,
  farHistoryControl,
  followingStart,
  farPageTurns,
  historyPartReads,
  withoutFarCursor,
  type HistoryCursorPosition,
  admitFarPage,
  afterHistoryPage,
  historyGap,
  loadedHistoryStart,
  afterHistoryRequest,
  historyAfterRevision,
  historyBudgetBytes,
  historyBytes,
  historyEvictions,
  historyPageBytes,
  historyPageReads,
  historyRecordKeys,
  historyRecordsOutside,
  historyRequestContinues,
  historyStateAfterRevision,
  retainDisplacedWindow,
  olderHistoryControl,
  olderHistoryPossible,
  restartHistoryCoverage,
  restartHistoryAfterStuckCursor,
  staleCursorIsStuck,
  startSessionHistory,
  historyOfOtherPath,
  loadedHistoryRevision,
} from './historypages.ts';
import { turnsBeforeGap } from './agentspend.ts';
import { ClaudeHistoryCursor, readClaudeHistoryPageAsync, readClaudeHistoryTargetAsync } from './claudehistory.ts';
import {
  CodexHistoryCursor,
  readCodexHistoryPageAsync,
  readCodexHistoryTargetAsync,
  readCodexSessionIncrementalAsync,
} from './codexhistory.ts';
import { codexTurnStartsIn, discoverCodexNewestTurn, openingRecordOf, readCodexSession } from './codex.ts';
import * as codexReader from './codex.ts';
import { Compaction, Turn, readSession, revisionOf, tailOf } from './transcript.ts';
import { compressedByteSource, decodeCompressedRollout } from './compressedrollouts.ts';
import { preservesLoadedHistory, type ProgressiveCheckpoint, type ProgressiveResult } from './progressiveworker.ts';
import { claudeCostState, compaction, turn } from './turnfixtures.ts';
import { turnKey } from './turnread.ts';
import { EXPORT_LIMITS, ExportLimitError } from './exportlimits.ts';
import {
  readSemanticHistoryPageAsync,
  readSemanticHistoryPage,
  readSemanticHistoryTargetAsync,
  readStableRange,
  type HistoryTarget,
  type SemanticHistoryResult,
  type SemanticHistoryTargetResult,
  type SemanticSourceAdapter,
  type SourceHistoryCursor,
} from './history.ts';

type HistoryCursor = ClaudeHistoryCursor | CodexHistoryCursor;

const drawnHistoryRevision = { size: 20, mtimeMs: 1, dev: 2, ino: 3 };

test.each([
  { name: 'an equal revision', expected: 'same' },
  { name: 'a plain append', live: { size: 30, mtimeMs: 2 }, expected: 'grown' },
  { name: 'an unavailable stat', live: { size: -1 }, expected: 'unknown' },
  { name: 'another path', file: 'other.jsonl', expected: 'replaced' },
  { name: 'a missing window', missing: true, expected: 'replaced' },
  { name: 'a window behind the pages', drawn: { size: 10 }, expected: 'replaced' },
  { name: 'another device', live: { dev: 4 }, expected: 'replaced' },
  { name: 'another inode', live: { size: 30, ino: 4 }, expected: 'replaced' },
  { name: 'a shrink', live: { size: 10 }, expected: 'replaced' },
  { name: 'a same-size rewrite', live: { mtimeMs: 2 }, expected: 'replaced' },
  { name: 'a changed compressed body', live: { size: 30 }, compressed: true, expected: 'replaced' },
])('loaded history classifies $name', ({ file, live, drawn, missing, compressed, expected }) => {
  assert.equal(
    loadedHistoryRevision(
      { ...drawnHistoryRevision, file },
      'session.jsonl',
      missing ? undefined : { ...drawnHistoryRevision, ...drawn },
      { ...drawnHistoryRevision, ...live },
      compressed ?? false,
    ),
    expected,
  );
});

test.each([
  { name: 'different stable anchor bytes', reason: 'content' },
  { name: 'an unstable anchor range', reason: undefined },
  { name: 'a refused cursor without anchor bytes', reason: 'cursor' },
])('a continued page reports $name', async ({ name, reason }) => {
  const file = path.join(tempDir('older-cursor-anchor-'), 'session.jsonl');
  fs.writeFileSync(file, 'old\nanchor\n');
  const cursor: SourceHistoryCursor<null> = {
    source: 'claude',
    sessionId: 'session',
    revision: revisionOf(fs.statSync(file, { bigint: true })),
    end: 4,
    fragment: Buffer.from(reason === 'cursor' ? '' : 'anchor'),
    pageEnd: 4,
    heldRecords: [],
    adapterState: null,
  };
  fs.writeFileSync(file, 'old\nchange\nappend\n');
  const adapter: SemanticSourceAdapter<null> = {
    source: 'claude',
    initialState: () => null,
    accepts: () => true,
    parse: () => ({ turns: [], compactions: [], openRange: null, adapterState: null }),
  };
  const rawFs = createRequire(__filename)('node:fs') as typeof fs;
  const read = rawFs.readSync;
  let moved = false;
  if (name === 'an unstable anchor range') {
    rawFs.readSync = ((...args: unknown[]) => {
      const count = Reflect.apply(read, rawFs, args);
      if (args[4] === cursor.end) {
        fs.appendFileSync(file, 'another append\n');
        moved = true;
      }
      return count;
    }) as typeof fs.readSync;
    syncBuiltinESMExports();
  }
  try {
    const result = await readSemanticHistoryPageAsync(file, 'session', adapter, cursor);
    if (name === 'an unstable anchor range') assert.ok(moved);
    assert.ok(result.kind === 'stale');
    assert.equal(result.reason, reason);
  } finally {
    rawFs.readSync = read;
    syncBuiltinESMExports();
  }
});

// These captures catch lost recorded text and source admission before reducer accumulation.
for (const agent of ['claude', 'codex'] as const) {
  const captureRecords = (finished: boolean, asks = 13, identity = 'first'): string[] => {
    let sequence = 0;
    const at = () => new Date(Date.UTC(2026, 8, 29, 12, 0, sequence++)).toISOString();
    const record = (type: string, data: object) => JSON.stringify({ type, timestamp: at(), ...data });
    const opening = agent === 'codex' ? [record('session_meta', { payload: { id: 'capture', cwd: '/project' } })] : [];
    const start =
      agent === 'claude'
        ? [record('user', { promptId: identity, message: { role: 'user', content: 'opening prompt' } })]
        : [
            record('event_msg', { payload: { type: 'task_started', turn_id: identity } }),
            record('response_item', {
              payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'opening prompt' }] },
            }),
          ];
    const followups = Array.from({ length: asks }, (_item, index) =>
      agent === 'claude'
        ? record('attachment', {
            attachment: { type: 'queued_command', commandMode: 'prompt', prompt: `submission ${index}` },
          })
        : record('response_item', {
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `submission ${index}` }] },
          }),
    );
    const body = 'commentary '.repeat(1000);
    const commentary =
      agent === 'claude'
        ? record('assistant', {
            uuid: `${identity}-commentary`,
            message: {
              id: 'commentary',
              role: 'assistant',
              stop_reason: 'tool_use',
              content: [{ type: 'text', text: body }],
            },
          })
        : record('response_item', {
            payload: {
              type: 'message',
              id: 'commentary',
              role: 'assistant',
              phase: 'commentary',
              content: [{ type: 'output_text', text: body }],
            },
          });
    const answer =
      agent === 'claude'
        ? record('assistant', {
            uuid: `${identity}-answer`,
            message: {
              id: 'answer',
              role: 'assistant',
              stop_reason: finished ? 'end_turn' : undefined,
              content: [{ type: 'text', text: 'recorded answer' }],
            },
          })
        : record('response_item', {
            payload: {
              type: 'message',
              id: 'answer',
              role: 'assistant',
              phase: 'final_answer',
              content: [{ type: 'output_text', text: 'recorded answer' }],
            },
          });
    const end =
      finished && agent === 'codex'
        ? [record('event_msg', { payload: { type: 'task_complete', turn_id: identity } })]
        : [];
    return [...opening, ...start, ...followups, commentary, answer, ...end];
  };

  test(`${agent} capture retains thirteen submissions and full commentary on an unfinished first turn`, async () => {
    const file = path.join(tempDir('capture-unfinished-'), 'capture.jsonl');
    fs.writeFileSync(file, captureRecords(false).join('\n') + '\n');
    const options = { targetTurns: 1, chunkBytes: 127, exportLimits: EXPORT_LIMITS };
    const result: SemanticHistoryResult =
      agent === 'claude'
        ? await readClaudeHistoryPageAsync(file, 'capture', null, options)
        : await readCodexHistoryPageAsync(file, 'capture', null, options);
    assert.equal(result.kind, 'page');
    if (result.kind !== 'page') return;
    const unfinished = result.page.unfinished;
    assert.ok(unfinished, 'the first unfinished turn has no recorded body');
    assert.equal(unfinished.turn.finished, false);
    assert.equal(unfinished.turn.prompt, 'opening prompt');
    assert.deepEqual(
      unfinished.turn.laterPrompts.map((ask) => ask.text),
      Array.from({ length: 13 }, (_item, index) => `submission ${index}`),
    );
    assert.equal(
      unfinished.turn.updates.find((update) => update.kind === 'commentary')?.text,
      'commentary '.repeat(1000),
    );
    assert.ok(
      [unfinished.turn.summary, ...unfinished.turn.answers.map((answer) => answer.text)].includes('recorded answer'),
    );
    assert.equal(result.page.turns.length, 0);
    assert.equal(result.page.nextOlderCursor, null);
  });

  test(`${agent} capture admits bounded records and rejects oversized records and indivisible turns`, async () => {
    const file = path.join(tempDir('capture-limits-'), 'capture.jsonl');
    fs.writeFileSync(file, captureRecords(true, 0).join('\n') + '\n');
    const read = (
      limits: typeof EXPORT_LIMITS | { sliceBytes: number; recordBytes: number; turnBytes: number; pageBytes: number },
    ) =>
      agent === 'claude'
        ? readClaudeHistoryPageAsync(file, 'capture', null, { targetTurns: 1, exportLimits: limits })
        : readCodexHistoryPageAsync(file, 'capture', null, { targetTurns: 1, exportLimits: limits });
    assert.equal((await read(EXPORT_LIMITS)).kind, 'page');
    await assert.rejects(
      read({ ...EXPORT_LIMITS, recordBytes: 1024 }),
      (error) => error instanceof ExportLimitError && error.boundary === 'record',
    );
    await assert.rejects(
      read({ ...EXPORT_LIMITS, turnBytes: 1024 }),
      (error) => error instanceof ExportLimitError && error.boundary === 'turn',
    );
    await assert.rejects(
      read({ ...EXPORT_LIMITS, pageBytes: 1024 }),
      (error) => error instanceof ExportLimitError && error.boundary === 'page',
    );
  });

  test(`${agent} capture pages every completed turn and returns its unfinished body once at equal timestamps`, async () => {
    const file = path.join(tempDir('capture-pages-'), 'capture.jsonl');
    const records = [
      captureRecords(true, 13, 'first'),
      captureRecords(true, 13, 'second'),
      captureRecords(false, 13, 'third'),
    ].flatMap((rows, index) => (agent === 'codex' && index > 0 ? rows.slice(1) : rows));
    fs.writeFileSync(file, records.join('\n') + '\n');
    let cursor: HistoryCursor | null = null;
    const completed: string[] = [];
    const unfinished: string[] = [];
    do {
      const options = { exportLimits: EXPORT_LIMITS, chunkBytes: 4096 };
      const result:
        | Awaited<ReturnType<typeof readClaudeHistoryPageAsync>>
        | Awaited<ReturnType<typeof readCodexHistoryPageAsync>> =
        agent === 'claude'
          ? await readClaudeHistoryPageAsync(file, 'capture', cursor as ClaudeHistoryCursor | null, options)
          : await readCodexHistoryPageAsync(file, 'capture', cursor as CodexHistoryCursor | null, options);
      assert.equal(result.kind, 'page');
      if (result.kind !== 'page') break;
      assert.ok(result.page.turns.length <= 1);
      completed.push(...result.page.turns.map((turn) => turn.promptId));
      if (result.page.unfinished) unfinished.push(result.page.unfinished.turn.promptId);
      for (const turn of [...result.page.turns, ...(result.page.unfinished ? [result.page.unfinished.turn] : [])]) {
        assert.equal(turn.laterPrompts.length, 13);
        assert.ok((turn.laterPrompts[0].sourceOrder ?? Infinity) < (turn.updates[0].sourceOrder ?? 0));
      }
      cursor = result.page.nextOlderCursor;
    } while (cursor);
    assert.deepEqual(completed, ['second', 'first']);
    assert.deepEqual(unfinished, ['third']);
  });

  test(`${agent} capture accounts omitted records in the raw turn limit`, async () => {
    const file = path.join(tempDir('capture-omitted-bytes-'), 'capture.jsonl');
    fs.writeFileSync(
      file,
      captureRecords(true, 0).join('\n') +
        '\n' +
        JSON.stringify({ type: 'ignored', payload: 'x'.repeat(16000) }) +
        '\n',
    );
    const options = { exportLimits: { ...EXPORT_LIMITS, turnBytes: 20000 } };
    await assert.rejects(
      agent === 'claude'
        ? readClaudeHistoryPageAsync(file, 'capture', null, options)
        : readCodexHistoryPageAsync(file, 'capture', null, options),
      (error) => error instanceof ExportLimitError && error.boundary === 'turn',
    );
  });
}

test('capture rejects an oversized held page before calling the semantic parser', async () => {
  const file = path.join(tempDir('capture-page-admission-'), 'capture.jsonl');
  fs.writeFileSync(
    file,
    Array.from({ length: 8 }, () => JSON.stringify({ type: 'ignored', payload: 'x'.repeat(100) })).join('\n') + '\n',
  );
  let parsed = 0;
  const adapter: SemanticSourceAdapter<null> = {
    source: 'claude',
    initialState: () => null,
    accepts: () => true,
    parse() {
      parsed++;
      return { turns: [], compactions: [], openRange: null, adapterState: null };
    },
  };
  await assert.rejects(
    readSemanticHistoryPageAsync(file, 'capture', adapter, null, {
      exportLimits: { ...EXPORT_LIMITS, pageBytes: 128 },
    }),
    (error) => error instanceof ExportLimitError && error.boundary === 'page',
  );
  assert.equal(parsed, 0);
});

test('Claude capture retains every unfinished assistant text block before a closing answer', async () => {
  const file = path.join(tempDir('capture-text-blocks-'), 'capture.jsonl');
  const record = (type: string, message: object) =>
    JSON.stringify({ type, timestamp: '2026-09-29T12:00:00Z', promptId: 'same-clock', message });
  fs.writeFileSync(
    file,
    [
      record('user', { role: 'user', content: 'question' }),
      record('assistant', {
        role: 'assistant',
        content: [
          { type: 'text', text: 'first text' },
          { type: 'text', text: 'second text' },
        ],
      }),
      record('assistant', {
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [
          { type: 'text', text: 'first answer' },
          { type: 'text', text: 'second answer' },
        ],
      }),
    ].join('\n') + '\n',
  );
  const result = await readClaudeHistoryPageAsync(file, 'capture', null, { exportLimits: EXPORT_LIMITS });
  assert.equal(result.kind, 'page');
  if (result.kind !== 'page') return;
  assert.deepEqual(
    result.page.turns[0].recordedAnswers?.map((answer) => answer.text),
    ['first text', 'second text', 'first answer', 'second answer'],
  );
  assert.deepEqual(
    result.page.turns[0].answers.map((answer) => answer.text),
    ['first answer', 'second answer'],
  );
});

// Request records hold the whole request body, so a filtered page keeps only their id and send time.
test('filtered Claude history pages time responses from compact request records', async () => {
  const file = path.join(tempDir('request-timing-'), 'session.jsonl');
  const at = (second: number) => new Date(Date.UTC(2026, 0, 2, 0, 0, second)).toISOString();
  const body = { system: 'x'.repeat(20 * 1024) };
  const request = (id: string, second: number) =>
    JSON.stringify({ type: 'api-request', sessionId: 'timed', id, timestamp: at(second), params: body });
  const prompt = (promptId: string, second: number) =>
    JSON.stringify({ type: 'user', promptId, timestamp: at(second), message: { role: 'user', content: promptId } });
  const answer = (id: string, requestRef: string, second: number, output: number) =>
    JSON.stringify({
      type: 'assistant',
      requestRef,
      timestamp: at(second),
      message: {
        role: 'assistant',
        id,
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: `answer ${id}` }],
        usage: { input_tokens: 10, output_tokens: output },
      },
    });
  fs.writeFileSync(
    file,
    [
      prompt('older', 0),
      ...Array.from({ length: 200 }, (_, index) => request(`older-${index}`, 2)),
      answer('m-older', 'older-199', 6, 200),
      prompt('newest', 10),
      request('newest', 11),
      answer('m-newest', 'newest', 13, 300),
    ].join('\n') + '\n',
  );
  const options = { targetTurns: 1, chunkBytes: 64 * 1024 };
  const first = await readClaudeHistoryPageAsync(file, 'timed', null, options);
  assert.equal(first.kind, 'page');
  if (first.kind !== 'page') return;
  assert.deepEqual(
    first.page.turns.map((turn) => turn.outputRate),
    [{ output: 300, milliseconds: 2000 }],
  );
  assert.equal(first.page.turns[0].outputRateBasis, 'request');
  const cursor = first.page.nextOlderCursor;
  assert.ok(cursor);
  const heldText = cursor.heldRecords.reduce((total, record) => total + record.text.length, 0);
  assert.ok(heldText < 256 * 1024, `the page held ${heldText} characters of request text`);
  const older = await readClaudeHistoryPageAsync(file, 'timed', cursor, options);
  assert.equal(older.kind, 'page');
  if (older.kind !== 'page') return;
  assert.deepEqual(
    older.page.turns.map((turn) => turn.outputRate),
    [{ output: 200, milliseconds: 4000 }],
  );
  // The export shows the turn that still runs, so it reads the effort of that turn's request.
  const attachment = { type: 'model', identity: { modelId: 'claude-opus-5' } };
  const { params: _params, ...ahead } = JSON.parse(request('open', 22));
  const params = { model: 'claude-opus-5', output_config: { effort: 'high' }, ...body };
  const sent = { ...ahead, querySource: 'sdk', params };
  const records = [{ type: 'attachment', timestamp: at(20), attachment }, JSON.parse(prompt('open', 21)), sent];
  fs.appendFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const exported = await readClaudeHistoryPageAsync(file, 'timed', null, {
    targetTurns: 1,
    exportLimits: { ...EXPORT_LIMITS, recordBytes: 64 * 1024, pageBytes: 8 * 1024 * 1024 },
  });
  assert.equal(exported.kind, 'page');
  if (exported.kind !== 'page') return;
  const turn = exported.page.unfinished?.turn;
  assert.deepEqual([turn?.prompt, turn?.model, turn?.openEffort], ['open', null, 'high']);
});

test('commit ownership quanta count every range read and preserve split UTF-8 and ownership records', async () => {
  const directory = tempDir('commit-ownership-quanta-');
  const file = path.join(directory, 'parent.jsonl');
  const record = (type: string, payload: object) =>
    JSON.stringify({ type, timestamp: '2026-08-25T12:00:00Z', payload }) + '\n';
  fs.writeFileSync(
    file,
    record('session_meta', { id: 'parent' }) +
      record('event_msg', { type: 'task_started', turn_id: 'turn' }) +
      record('turn_context', { turn_id: 'turn', current_date: '2026-08-25' }) +
      record('ignored', { text: '🙂'.repeat(400_000) }) +
      record('event_msg', {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          command: ['powershell.exe', '-Command', worktreeCreationCommand(['C:/first'])],
          parsed_cmd: [{ cmd: worktreeCreationCommand(['C:/first']) }],
          cwd: 'file:///C:/outer',
          stdout: '',
          status: 'completed',
          exit_code: 0,
          started_at_ms: 1,
          completed_at_ms: 2,
        },
      }),
  );
  const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(file, { bigint: true }));
  const cursor = createCommitRepositoryCursor(
    { file, sessionId: 'parent', revision: { size, mtimeMs, dev, ino } },
    null,
  );
  const rawFs = createRequire(__filename)('node:fs') as typeof fs;
  const originalRead = rawFs.readSync;
  let observed = 0;
  rawFs.readSync = ((...args: unknown[]) => {
    const read = Reflect.apply(originalRead, rawFs, args);
    observed += read;
    return read;
  }) as typeof fs.readSync;
  syncBuiltinESMExports();
  try {
    let requests = 0;
    for (; requests < 32; requests++) {
      observed = 0;
      const result = await scanCommitRepositorySource(cursor, 64 * 1024 + 1, undefined, () => 0);
      assert.equal(result.readBytes, observed, 'opening or boundary reads were omitted');
      assert.ok(observed <= 64 * 1024 + 1, 'a request exceeded its reserved allowance');
      if (result.status !== 'pending') {
        assert.equal(result.status, 'complete');
        break;
      }
    }
    assert.ok(requests > 1, 'the long parent turn did not require continuation');
    assert.equal(cursor.facts[0].relationships[0].repository, 'C:/first');
    assert.equal(cursor.through, size);
    let clock = 0;
    const timed = createCommitRepositoryCursor(cursor.source, null);
    const quantum = await scanCommitRepositorySource(timed, 1024 * 1024, undefined, () => (clock += 20));
    assert.equal(quantum.status, 'pending');
    assert.ok(timed.through < size);
  } finally {
    rawFs.readSync = originalRead;
    syncBuiltinESMExports();
  }
});

test('a processing deadline at the final record preserves resumable ownership coverage', async () => {
  const file = path.join(tempDir('commit-ownership-eof-'), 'parent.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id: 'parent' } }) + '\n');
  const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(file, { bigint: true }));
  const cursor = createCommitRepositoryCursor(
    { file, sessionId: 'parent', revision: { size, mtimeMs, dev, ino } },
    null,
  );
  let clock = 0;
  const first = await scanCommitRepositorySource(cursor, 1024, undefined, () => (clock += 20));
  assert.notEqual(first.status, 'exhausted');
  const final = await scanCommitRepositorySource(cursor, 1024, undefined, () => 0);
  assert.equal(final.status, 'complete');
  assert.equal(cursor.through, size);
});

test('a resumed ownership cursor whose allowance cannot fund its head check ends exhausted', async () => {
  const file = path.join(tempDir('commit-ownership-unfunded-'), 'parent.jsonl');
  fs.writeFileSync(
    file,
    Array.from({ length: 8 }, () => JSON.stringify({ type: 'ignored', payload: 'x'.repeat(64) }) + '\n').join(''),
  );
  const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(file, { bigint: true }));
  const cursor = createCommitRepositoryCursor(
    { file, sessionId: 'parent', revision: { size, mtimeMs, dev, ino } },
    null,
  );
  const first = await scanCommitRepositorySource(cursor, 128, undefined, () => 0);
  assert.equal(first.status, 'pending');
  assert.ok(cursor.offset > 0 && cursor.head.length > 1);
  const unfunded = await scanCommitRepositorySource(cursor, cursor.head.length - 1, undefined, () => 0);
  assert.deepEqual(unfunded, { status: 'exhausted', readBytes: 0 });
});

test('commit ownership record exhaustion and cancellation provide no complete coverage', async () => {
  const file = path.join(tempDir('commit-ownership-limit-'), 'parent.jsonl');
  fs.writeFileSync(
    file,
    JSON.stringify({ type: 'session_meta', payload: { id: 'parent' } }) +
      '\n' +
      JSON.stringify({ type: 'ignored', payload: 'x'.repeat(COMMIT_REPOSITORY_RECORD_BYTES) }) +
      '\n',
  );
  const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(file, { bigint: true }));
  const source = { file, sessionId: 'parent', revision: { size, mtimeMs, dev, ino } };
  const cursor = createCommitRepositoryCursor(source, null);
  let outcome;
  for (let request = 0; request < 16; request++) {
    outcome = await scanCommitRepositorySource(cursor, 1024 * 1024, undefined, () => 0);
    assert.ok(cursor.fragment.length <= COMMIT_REPOSITORY_RECORD_BYTES);
    if (outcome.status !== 'pending') break;
  }
  assert.equal(outcome?.status, 'exhausted');
  assert.equal(cursor.complete, false);
  const controller = new AbortController();
  controller.abort();
  const cancelled = await scanCommitRepositorySource(
    createCommitRepositoryCursor(source, null),
    1024 * 1024,
    controller.signal,
  );
  assert.equal(cancelled.status, 'cancelled');
  const operation = JSON.stringify({
    type: 'event_msg',
    timestamp: '2026-08-25T12:00:01Z',
    payload: { type: 'patch_apply_end', success: true, changes: { 'C:/first/.git': { type: 'update' } } },
  });
  fs.writeFileSync(
    file,
    [
      JSON.stringify({ type: 'session_meta', payload: { id: 'parent' } }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-08-25T12:00:00Z',
        payload: { type: 'task_started', turn_id: 'turn' },
      }),
      JSON.stringify({
        type: 'turn_context',
        timestamp: '2026-08-25T12:00:00Z',
        payload: { turn_id: 'turn', current_date: '2026-08-25' },
      }),
      ...Array.from({ length: COMMIT_REPOSITORY_FACT_LIMIT + 1 }, () => operation),
      '',
    ].join('\n'),
  );
  const revision = revisionOf(fs.statSync(file, { bigint: true }));
  const operations = createCommitRepositoryCursor(
    { ...source, revision: { size: revision.size, mtimeMs: revision.mtimeMs, dev: revision.dev, ino: revision.ino } },
    null,
  );
  const capped = await scanCommitRepositorySource(operations, 1024 * 1024, undefined, () => 0);
  assert.equal(capped.status, 'exhausted');
  assert.equal(operations.complete, false);
  assert.equal(operations.facts.length, COMMIT_REPOSITORY_FACT_LIMIT);
});

const at = (minute: number) => new Date(2026, 7, 23, 14, minute).getTime();

const page = (starts: number[], compactions: number[] = []) => ({
  turns: starts.map((minute) => turn({ startedAt: at(minute) })),
  compactions: compactions.map((minute) => compaction({ at: at(minute) })),
});

type FarCursor = HistoryCursorPosition & { name?: string };

const farCursor = (pageEnd: number, over: Partial<FarCursor> = {}): FarCursor => ({
  revision: { size: 900, mtimeMs: 5 },
  pageEnd,
  fragment: { length: 0 },
  heldRecords: [],
  ...over,
});

function held<Cursor = string>(over: Partial<SessionHistory<Cursor>> = {}): SessionHistory<Cursor> {
  return { ...startSessionHistory<Cursor>({ sessionId: 'sess', size: 900, mtimeMs: 5 }, 100), ...over };
}

test('a far page leaves the reading in order as it was, and puts the gap before its newest record', () => {
  const tail = page([50, 51]);
  const before = held({
    cursor: farCursor(700),
    requests: 2,
    emptyRuns: 1,
    oldestPageStart: 700,
    scanTailTurnKeys: ['k'],
  });
  const cursor = farCursor(200, {
    fragment: { length: 7 },
    heldRecords: [{ text: 'é'.repeat(45) }],
    firstBytes: { bytes: { length: 3 } },
  });
  const read = { ...page([10, 11], [12]), cursor, ownedRange: { start: 200, end: 300 } };
  const after = admitFarPage(before, read, tail, 3, 200);
  const { pages, far, usedAt: _usedAt, ...rest } = after;
  assert.deepEqual(far, { cursor, generation: 3, requests: 0, emptyRuns: 0, failed: false });
  assert.equal(historyBytes(pages), historyPageBytes(read) + 100, 'the size leaves out what the cursor holds');
  const { pages: _pages, usedAt: _at, ...was } = before;
  assert.deepEqual(rest, was);
  assert.equal(historyGap(pages), `sess:compact:${at(12)}`);
  // The timeline draws a compaction below the turn that holds it.
  const drawn = [51, 50, 11].map((minute) => `sess:${at(minute)}`).concat(`sess:compact:${at(12)}`, `sess:${at(10)}`);
  assert.equal(historyGap(pages, drawn), `sess:${at(11)}`);
  assert.equal(afterHistoryRequest(after, before).emptyRuns, 2, 'the far page counted as progress in order');
  const state = {
    sessionId: 'sess',
    possible: true,
    paged: false,
    atBeginning: false,
    busy: false,
    failed: false,
    emptyRuns: 0,
    requests: 0,
    loadedTurns: 4,
  };
  assert.equal(olderHistoryControl(state)?.auto, true);
  const control = olderHistoryControl({ ...state, gap: historyGap(pages) });
  assert.deepEqual([control?.auto, control?.gap], [false, historyGap(pages)]);
  assert.equal(control?.name, 'Load older turns between the loaded turns. 4 turns loaded now.');
  // Both parts can fail or load at once, so the names of the other states name the place too.
  const named = (over: Partial<typeof state>) => {
    const { label, name } = olderHistoryControl({ ...state, ...over, gap: 'k' })!;
    return [label, name];
  };
  assert.deepEqual(named({ busy: true }), ['Loading older turns.', 'Loading older turns between the loaded turns.']);
  assert.deepEqual(named({ failed: true }), [
    'Older turns did not load. Try again.',
    'Older turns did not load. Try again. These turns are between the loaded turns.',
  ]);
  assert.equal(olderHistoryControl({ ...state, failed: true })?.name, undefined);
  const grown = retainDisplacedWindow(after, tail, page([51, 52]), 300);
  assert.equal(historyGap(grown.pages), historyGap(pages), 'a new turn dropped the far page');
  assert.equal(historyGap(restartHistoryCoverage(after, { size: 950, mtimeMs: 6 }, 300).pages), historyGap(pages));
  // Two turns of the page share a start and a key, so one is kept. The page still touches no loaded turn.
  const shared = admitFarPage(before, { ...read, ...page([10, 10, 11]) }, tail, 3, 200);
  assert.deepEqual([shared.far?.cursor, historyGap(shared.pages)], [cursor, `sess:${at(11)}`]);
  // The host accepted growth while the target read ran.
  const bare = { ...read, cursor: farCursor(200) };
  const late = admitFarPage({ ...before, size: 950, mtimeMs: 6 }, bare, tail, 3, 200);
  assert.deepEqual(late.far?.cursor?.revision, { size: 950, mtimeMs: 6 });
});

test('pages in order close the gap when they reach the far page, and each turn stays once', () => {
  const tail = page([50]);
  const read12 = { ...page([10, 11, 12]), cursor: farCursor(100), ownedRange: { start: 100, end: 300 } };
  const far = admitFarPage(held<FarCursor>({ emptyRuns: 3 }), read12, tail, 3, 200);
  const c = farCursor(0);
  const read = (from: SessionHistory<FarCursor>, minutes: number[], start: number, cursor: FarCursor | null = c) =>
    afterHistoryPage(
      from,
      { kind: 'page', ...page(minutes), cursor, ownedRange: { start, end: 900 }, openRange: null },
      tail,
      300,
    ).history;
  const minutes = (history: SessionHistory<FarCursor>) =>
    history.pages.flatMap((held) => held.turns.map((held) => (held.startedAt - at(0)) / 60_000)).sort((a, b) => a - b);
  const apart = read(far, [30], 600);
  assert.equal(historyGap(apart.pages), `sess:${at(12)}`);
  const changed = (starts: number[]) => {
    const read = page(starts);
    return { ...read, turns: read.turns.map((held) => ({ ...held, prompt: 'Changed' })) };
  };
  const promptsOf = (history: SessionHistory<FarCursor>, starts: number[]) =>
    history.pages
      .flatMap((held) => held.turns)
      .filter((held) => starts.some((start) => held.startedAt === at(start)))
      .map((held) => held.prompt);
  const overlapping = changed([12, 20]);
  const joined = afterHistoryPage(
    apart,
    { kind: 'page', ...overlapping, cursor: c, ownedRange: { start: 250, end: 600 }, openRange: null },
    tail,
    300,
  ).history;
  assert.equal(historyGap(joined.pages), undefined);
  assert.deepEqual(minutes(joined), [10, 11, 12, 20, 30]);
  assert.deepEqual(promptsOf(joined, [12]), ['Changed'], 'the far copy stayed in place of the one read in order');
  const rest = changed([10, 11]);
  // The gap closed, so the far cursor goes, and the turns in order load automatically again.
  assert.deepEqual([apart.far?.generation, joined.far, joined.emptyRuns], [3, undefined, 0]);
  assert.equal(afterHistoryRequest(joined, apart).emptyRuns, 0);
  assert.equal(joined.cursor, c, 'the two cursors were joined');
  const reread = afterHistoryPage(
    joined,
    { kind: 'page', ...rest, cursor: c, ownedRange: { start: 100, end: 250 }, openRange: null },
    tail,
    300,
  );
  const covered = reread.history;
  assert.equal(reread.added, 0, 'a page that only replaces far copies counts as new turns');
  assert.deepEqual(minutes(covered), [10, 11, 12, 20, 30]);
  assert.deepEqual(promptsOf(covered, [10, 11]), ['Changed', 'Changed'], 'a far copy stayed after the gap closed');
  const touching = read(far, [20], 300);
  assert.equal(historyGap(touching.pages), undefined, 'a gap stayed between two turns that follow each other');
  const whole = read(far, [20], 0, null);
  assert.equal(whole.atBeginning, true);
  assert.equal(historyGap(whole.pages), undefined, 'the whole session is loaded and a gap is still drawn');
});

test('older pages extend the far page, and the reading in order stays as it was', () => {
  const tail = page([50]);
  const target = { ...page([20, 21]), cursor: farCursor(200), ownedRange: { start: 200, end: 300 } };
  const inOrder = held<FarCursor>({ cursor: farCursor(700), requests: 2, emptyRuns: 1, oldestPageStart: 700 });
  const jumped = admitFarPage(inOrder, target, tail, 3, 200);
  const older = (from: SessionHistory<FarCursor>, minutes: number[], cursor: FarCursor | null) =>
    afterFarPage(
      from,
      {
        kind: 'page',
        ...page(minutes, [minutes[0]]),
        cursor,
        ownedRange: { start: cursor?.pageEnd ?? 0, end: 200 },
        openRange: null,
      },
      tail,
      300,
    ).history;
  const next = farCursor(100, { heldRecords: [{ text: 'x'.repeat(50) }] });
  const once = older(jumped, [18, 19], next);
  const minutesOf = (history: SessionHistory<FarCursor>) =>
    history.pages.map((held) => held.turns.map((held) => (held.startedAt - at(0)) / 60_000));
  assert.deepEqual(minutesOf(once), [[18, 19, 20, 21]]);
  assert.deepEqual(once.far, { cursor: next, generation: 3, requests: 1, emptyRuns: 0, failed: false });
  const { pages: _pages, far: _far, usedAt: _at, ...rest } = once;
  const { pages: _was, usedAt: _then, ...before } = inOrder;
  assert.deepEqual(rest, before);
  // The size grows by the new records and by those of the cursor. The turns from before are not measured again.
  assert.equal(historyBytes(once.pages), historyBytes(jumped.pages) + historyPageBytes(page([18, 19], [18])) + 50);
  // The page before a gap borders it with its newest turn only, and no turn takes a successor from another read.
  assert.deepEqual(
    turnsBeforeGap(once.pages).map((held) => held.startedAt),
    [at(21)],
  );
  const successor = followingStart(once.pages);
  assert.deepEqual(once.pages[0].turns.map(successor), [at(19), undefined, at(21), undefined]);
  const stale = afterFarPage(once, { kind: 'stale' }, tail, 300).history;
  assert.deepEqual([stale.far?.cursor, stale.far?.emptyRuns, stale.far?.failed], [next, 1, false]);
  const failed = afterFarPage(once, { kind: 'failed' }, tail, 300).history;
  assert.deepEqual([failed.far?.cursor, failed.far?.failed, failed.failed], [next, true, false]);
  assert.equal(older(failed, [17], next).far?.failed, false);
  const refused = withoutFarCursor(once);
  assert.deepEqual([minutesOf(refused), refused.far?.cursor], [minutesOf(once), null]);
  assert.equal(historyBytes(refused.pages), historyBytes(once.pages) - 50);
  const whole = older(once, [16, 17], null);
  assert.deepEqual([whole.atBeginning, whole.far?.cursor, historyGap(whole.pages)], [false, null, `sess:${at(21)}`]);
  // A page in order that misses a far turn leaves that turn.
  const closed = afterHistoryPage(
    whole,
    { kind: 'page', ...page([16, 17, 18, 19, 21]), cursor: null, ownedRange: { start: 0, end: 700 }, openRange: null },
    tail,
    400,
  ).history;
  assert.deepEqual(minutesOf(closed), [[16, 17, 18, 19, 21], [20]]);
  assert.deepEqual([closed.far, closed.atBeginning], [undefined, true]);
});

test('a page before the far page asks for fewer turns when the far turns are large', () => {
  const mib = 1024 * 1024;
  for (const [bytes, turns] of [
    [mib, 10],
    [16 * mib, 2],
    [160 * mib, 1],
  ]) {
    const read = { ...page([20, 21]), cursor: farCursor(100), ownedRange: { start: 100, end: 100 + bytes } };
    assert.equal(farPageTurns(admitFarPage(held<FarCursor>(), read, page([50]), 1, 200)), turns);
  }
});

test('accepted growth moves the far cursor with a rebase, a restart and an unchanged window', () => {
  const target = { ...page([20]), cursor: farCursor(200), ownedRange: { start: 200, end: 300 } };
  const tail = page([50]);
  const current = { sessionId: 'sess', size: 950, mtimeMs: 6 };
  const after = (over: Partial<SessionHistory<FarCursor>>, revision = current, cursor = target.cursor) =>
    historyStateAfterRevision(admitFarPage(held(over), { ...target, cursor }, tail, 3, 200), revision, true, tail, 300)
      ?.far?.cursor?.revision;
  const moved = { size: 950, mtimeMs: 6 };
  assert.deepEqual(after({ cursor: farCursor(700) }), moved);
  assert.deepEqual(after({ cursor: farCursor(700), scanTailTurnKeys: ['gone'] }), moved);
  assert.deepEqual(after({}, { ...current, size: 900, mtimeMs: 5 }), { size: 900, mtimeMs: 5 });
  const compressed = farCursor(200, { bodyHash: 'h', revision: { size: 4000, mtimeMs: 5 } });
  assert.deepEqual(after({}, current, compressed), { size: 4000, mtimeMs: 5 }, 'a file size replaced a decoded size');
  assert.equal(after({}, { ...current, size: 800 }), undefined, 'a shorter file kept the far page');
  // The cursor of a page that was read during the growth moves too, and a compressed one keeps its decoded size.
  for (const [cursor, revision] of [
    [farCursor(100), moved],
    [
      { ...compressed, revision: { size: 700, mtimeMs: 5 } },
      { size: 700, mtimeMs: 5 },
    ],
  ] as const) {
    const jumped = { ...admitFarPage(held<FarCursor>(), target, tail, 3, 200), ...moved };
    const read = { ...page([19]), cursor, ownedRange: { start: 100, end: 200 }, openRange: null };
    const { history } = afterFarPage(jumped, { kind: 'page', ...read }, tail, 300);
    assert.deepEqual(history.far?.cursor?.revision, revision);
  }
});

test('the controls of the two parts wait for each other and keep their own tokens', () => {
  const far = { cursor: farCursor(200), generation: 3, requests: 2, emptyRuns: 0, failed: false };
  const state = { busy: false, waits: false, loadedTurns: 4 };
  const load = farHistoryControl('sess', far, state);
  assert.deepEqual(load, {
    kind: 'load',
    label: 'Load older turns',
    name: 'Load older turns. 4 turns loaded now.',
    auto: true,
    token: 'sess:far:3:2',
    part: 3,
  });
  assert.equal(farHistoryControl('sess', far, { ...state, waits: true })?.auto, false);
  assert.equal(farHistoryControl('sess', { ...far, emptyRuns: 3 }, state)?.auto, false);
  assert.equal(farHistoryControl('sess', { ...far, failed: true }, state)?.kind, 'retry');
  assert.equal(farHistoryControl('sess', { ...far, cursor: null }, state), null);
  assert.notEqual(farHistoryControl('sess', { ...far, generation: 4 }, state)?.token, load?.token);
  assert.equal(historyPartReads({ far: 3 }, undefined), false);
  assert.equal(historyPartReads({ far: 3, next: {} }, undefined), true);
  assert.equal(historyPartReads({ next: { far: 3 } }, 3), true);
});

test('the start of the loaded turns is the lowest byte of the window and the kept pages', () => {
  const window = { size: 900, readBytes: 300 };
  assert.equal(loadedHistoryStart(undefined, window), 600);
  assert.equal(loadedHistoryStart({ oldestPageStart: 200 }, window), 200);
  assert.equal(loadedHistoryStart({ oldestPageStart: 200, pagesDropped: true }, window), 600);
  assert.equal(loadedHistoryStart(undefined, null), undefined);
});

test('older history is offered while the tail misses bytes or lost a turn to the limit', () => {
  assert.equal(
    olderHistoryPossible({ size: 900, readBytes: 400, turnLimitReached: false }),
    true,
    'a tail short of the file offers nothing to load',
  );
  assert.equal(
    olderHistoryPossible({ size: 400, readBytes: 400, turnLimitReached: true }),
    true,
    'a whole file whose parser cut older turns offers nothing to load',
  );
  assert.equal(
    olderHistoryPossible({ size: 400, readBytes: 400, turnLimitReached: false }),
    false,
    'a session with nothing left to read still offers a request',
  );
  assert.equal(
    olderHistoryPossible({ size: 400, readBytes: 900, turnLimitReached: false }),
    false,
    'a retained tail wider than the file offers a request that cannot add a turn',
  );
});

test('a page adds each turn once, whatever the tail and the earlier pages already hold', () => {
  const admitted = admitHistoryRecords([turnKey({ sessionId: 'sess', startedAt: at(30) })], page([20, 30, 40], [25]));
  assert.deepEqual(
    admitted.turns.map((t) => t.startedAt),
    [at(20), at(40)],
    'a turn the tail already lists is drawn twice',
  );
  assert.equal(admitted.compactions.length, 1, 'a new compaction is dropped with the duplicate turns');

  const again = admitHistoryRecords(['sess:compact:' + at(25)], page([20], [25]));
  assert.equal(again.compactions.length, 0, 'a compaction on a page boundary is drawn twice');
});

test('retained pages give the list everything the ordinary tail does not already list', () => {
  const pages = [
    { ...page([40, 50], [45]), bytes: 10 },
    { ...page([20, 30]), bytes: 10 },
    { ...page([20, 10]), bytes: 10 },
  ];
  const outside = historyRecordsOutside(pages, page([50, 60], [45]));
  assert.deepEqual(
    outside.turns.map((t) => t.startedAt),
    [at(40), at(20), at(30), at(10)],
    'loading three pages does not add each turn exactly once',
  );
  assert.equal(outside.compactions.length, 0, 'a compaction already in the tail is listed twice');
  assert.deepEqual(historyRecordKeys(pages).length, 7, 'the retained identities are not all counted');
});

const minutes = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
// The turns of each page. The timeline sorts them, so their order in a page has no meaning.
const startsOf = (pages: readonly HistoryPage[]) =>
  pages.map((entry) => entry.turns.map((each) => each.startedAt).sort((a, b) => a - b));

test('every finished turn that leaves a full tail stays in the recent page', () => {
  let history = held();
  for (const newest of [41, 42, 43]) {
    history = retainDisplacedWindow(
      history,
      page(minutes(newest - 40, newest - 1)),
      page(minutes(newest - 39, newest)),
      200,
    );
  }
  assert.deepEqual(startsOf(history.pages), [[at(1), at(2), at(3)]], 'a new turn removed an older turn');
  assert.equal(history.pages[0].bytes, historyPageBytes(history.pages[0]), 'the recent page has a wrong byte charge');
});

test('displaced turns stay beside an explicit older page without a hole or a second copy', () => {
  const loaded = page(minutes(1, 20), [20]);
  const explicit = { ...loaded, bytes: historyPageBytes(loaded) };
  // Both kinds of record at minute 20 already belong to the older page. Only minute 21 moves to the recent page.
  const retained = retainDisplacedWindow(
    held({ pages: [explicit] }),
    page(minutes(20, 60), [20, 21]),
    page(minutes(22, 61)),
    200,
  );
  assert.equal(retained.pages[0], explicit, 'an accepted window replaced an explicitly loaded page');
  assert.deepEqual(startsOf(retained.pages.slice(1)), [[at(21)]]);
  assert.deepEqual(
    retained.pages[1].compactions.map((entry) => entry.at),
    [at(21)],
  );
});

test('the recent page keeps a displaced compaction and leaves out an unfinished turn', () => {
  const unfinished = turn({ startedAt: at(2), finished: false });
  const previous = page([3, 4], [1, 4]);
  const retained = retainDisplacedWindow(
    held(),
    { ...previous, turns: [unfinished, ...previous.turns] },
    page([4, 5], [4]),
    200,
  );
  assert.deepEqual(startsOf(retained.pages), [[at(3)]], 'the page holds an unfinished turn or lost the finished one');
  assert.deepEqual(
    retained.pages[0].compactions.map((entry) => entry.at),
    [at(1)],
    'a compaction older than every retained turn left the page',
  );
});

test('a page that adds nothing still moves the cursor on', () => {
  const first = afterHistoryPage(
    held(),
    {
      kind: 'page',
      ...page([50, 60]),
      cursor: 'older',
      ownedRange: { start: 500, end: 900 },
      openRange: null,
    },
    page([50, 60]),
    200,
  );
  assert.equal(first.added, 0, 'a page inside the tail is counted as progress');
  assert.deepEqual(first.history.pages, [], 'a page with nothing new is retained and charged for');
  assert.equal(
    first.history.cursor,
    'older',
    'the cursor stays put, so the next request reads the same bytes for ever',
  );
  assert.equal(
    first.history.emptyRuns,
    0,
    'a read inside a request counts as an empty request, so a long walk back stops the sentinel asking',
  );
  assert.equal(first.history.requests, 1, 'the request is not counted, so the panel cannot tell it happened');

  const second = afterHistoryPage(
    first.history,
    {
      kind: 'page',
      ...page([30, 40]),
      cursor: null,
      ownedRange: { start: 0, end: 500 },
      openRange: { start: 500, end: 700 },
    },
    page([50, 60]),
    300,
  );
  assert.equal(second.added, 2, 'the older page is not admitted');
  assert.equal(second.history.atBeginning, true, 'a null cursor is not read as the beginning of the file');
  assert.deepEqual(
    second.history.coverage,
    {
      ownedRange: { start: 0, end: 500 },
      openRange: { start: 500, end: 700 },
      tailTurnKeys: page([50, 60]).turns.map(turnKey),
    },
    'the completed prefix keeps no evidence that a later append can validate',
  );
  assert.ok(second.history.pages[0].bytes > 0, 'an admitted page is charged nothing against the budget');
});

test('completed coverage keeps dependencies from every page in the scan', () => {
  const firstTail = page([30, 40]);
  const skipped = afterHistoryPage(
    held(),
    {
      kind: 'page',
      ...page([30, 40]),
      cursor: 'older',
      ownedRange: { start: 400, end: 900 },
      openRange: null,
    },
    firstTail,
    200,
  );
  assert.deepEqual(
    skipped.history.scanTailTurnKeys,
    firstTail.turns.map(turnKey),
    'an intermediate page forgets the tail turns that let it advance',
  );

  const rotatedTail = page([40, 50]);
  const revision = { sessionId: 'sess', size: 1200, mtimeMs: 6 };
  assert.equal(
    historyAfterRevision(skipped.history, revision, true, rotatedTail),
    'restart',
    'an append keeps scanning after an intermediate dependency leaves the tail',
  );
  const restarted = restartHistoryCoverage(skipped.history, revision, 250);
  const incomplete = afterHistoryPage(
    skipped.history,
    {
      kind: 'page',
      ...page([10, 20]),
      cursor: null,
      ownedRange: { start: 0, end: 400 },
      openRange: null,
    },
    rotatedTail,
    300,
  );
  assert.equal(
    incomplete.history.atBeginning,
    false,
    'the final page certifies complete coverage after an earlier dependency left the tail',
  );
  assert.equal(incomplete.history.coverage, null, 'invalid coverage stays available for a later append to accept');

  const recovered = afterHistoryPage(
    restarted,
    {
      kind: 'page',
      ...page([30, 40, 50]),
      cursor: 'older',
      ownedRange: { start: 400, end: 1200 },
      openRange: null,
    },
    rotatedTail,
    400,
  );
  const completed = afterHistoryPage(
    recovered.history,
    {
      kind: 'page',
      ...page([10, 20]),
      cursor: null,
      ownedRange: { start: 0, end: 400 },
      openRange: null,
    },
    rotatedTail,
    500,
  );
  const visible = [...rotatedTail.turns, ...historyRecordsOutside(completed.history.pages, rotatedTail).turns].map(
    turnKey,
  );
  assert.equal(completed.history.atBeginning, true, 'the recovery scan does not certify the rebuilt prefix');
  assert.deepEqual(
    new Set(visible),
    new Set(page([10, 20, 30, 40, 50]).turns.map(turnKey)),
    'the turn that left the tail remains missing after the recovery scan',
  );
});

test('a completed first turn returns after it leaves the ordinary tail', () => {
  const openFirst = turn({ startedAt: at(10), finished: false });
  const completedFirst = { ...openFirst, finished: true };
  const activeSecond = turn({ startedAt: at(20), finished: false });
  const firstTail = { turns: [openFirst], compactions: [] };
  const initial = afterHistoryPage(
    held<HistoryCursor>(),
    {
      kind: 'page',
      turns: [],
      compactions: [],
      cursor: null,
      ownedRange: { start: 0, end: 400 },
      openRange: { start: 400, end: 700 },
    },
    firstTail,
    200,
  ).history;
  assert.equal(initial.atBeginning, true, 'the empty page did not preserve the open first turn as tail-owned coverage');

  const completedTail = { turns: [completedFirst, activeSecond], compactions: [] };
  const completedRevision = { sessionId: 'sess', size: 1200, mtimeMs: 6 };
  const completed = historyStateAfterRevision(initial, completedRevision, true, completedTail, 250);
  assert.ok(completed, 'completing the first turn drops history while the tail still covers it');
  assert.equal(
    completed.atBeginning,
    true,
    'completing the first turn restarts history while the tail still covers it',
  );

  const secondOnlyTail = { turns: [activeSecond], compactions: [] };
  const rotatedRevision = { sessionId: 'sess', size: 1500, mtimeMs: 7 };
  let rotated = historyStateAfterRevision(completed, rotatedRevision, true, secondOnlyTail, 300);
  assert.ok(rotated, 'the selected append drops retained history when coverage becomes incomplete');
  if (!rotated.atBeginning) {
    rotated = afterHistoryPage(
      rotated,
      {
        kind: 'page',
        turns: [completedFirst],
        compactions: [],
        cursor: null,
        ownedRange: { start: 0, end: 1200 },
        openRange: { start: 1200, end: 1500 },
      },
      secondOnlyTail,
      400,
    ).history;
  }

  const visibleKeys = [...secondOnlyTail.turns, ...historyRecordsOutside(rotated.pages, secondOnlyTail).turns].map(
    turnKey,
  );
  assert.deepEqual(
    new Set(visibleKeys),
    new Set([turnKey(completedFirst), turnKey(activeSecond)]),
    'the completed first turn disappeared after it left the ordinary tail',
  );
  assert.equal(visibleKeys.length, 2, 'the recovered first turn duplicates a turn already in the tail');
  const control = olderHistoryControl({
    sessionId: 'sess',
    possible: true,
    paged: true,
    atBeginning: rotated.atBeginning,
    busy: false,
    failed: false,
    emptyRuns: 0,
    requests: rotated.requests,
    loadedTurns: visibleKeys.length,
  });
  assert.equal(
    control?.label,
    'The whole session is loaded. 2 turns.',
    'the completed session does not report both visible turns',
  );
  assert.notEqual(
    control?.label,
    'The whole session is loaded. 1 turn.',
    'the two-turn session still reports the original one-turn symptom',
  );
});

test('ordinary appends keep completed coverage while its witnessed turn remains in the tail', () => {
  const openFirst = turn({ startedAt: at(10), finished: false });
  const initial = afterHistoryPage(
    held<HistoryCursor>(),
    {
      kind: 'page',
      turns: [],
      compactions: [],
      cursor: null,
      ownedRange: { start: 0, end: 400 },
      openRange: { start: 400, end: 700 },
    },
    { turns: [openFirst], compactions: [] },
    200,
  ).history;
  const pages = initial.pages;
  const coverage = initial.coverage;
  let current = initial;
  const appendedTails = [
    {
      revision: { sessionId: 'sess', size: 1200, mtimeMs: 6 },
      turns: [{ ...openFirst, finished: true }, turn({ startedAt: at(20), finished: false })],
    },
    {
      revision: { sessionId: 'sess', size: 1500, mtimeMs: 7 },
      turns: [
        { ...openFirst, finished: true },
        turn({ startedAt: at(20) }),
        turn({ startedAt: at(30), finished: false }),
      ],
    },
  ];
  for (const [index, append] of appendedTails.entries()) {
    const updated = historyStateAfterRevision(
      current,
      append.revision,
      true,
      {
        turns: append.turns,
      },
      300 + index,
    );
    assert.ok(updated, 'an ordinary append drops completed history');
    current = updated;
  }
  assert.equal(current.atBeginning, true, 'ordinary appends clear valid completed coverage');
  assert.strictEqual(current.pages, pages, 'ordinary appends replace retained pages');
  assert.strictEqual(current.coverage, coverage, 'ordinary appends replace an unchanged coverage witness');
  assert.equal(current.requests, initial.requests, 'ordinary appends start another history read');
});

test('an append during a page read keeps the pages and leaves the reader nothing to press', () => {
  // An append leaves earlier page bytes intact, so those pages and their cursor remain usable.
  // The next request uses the rebased cursor.
  const first = afterHistoryPage(
    held({ cursor: 'older', pages: [{ ...page([30]), bytes: 9 }] }),
    {
      kind: 'page',
      ...page([20]),
      cursor: 'older2',
      ownedRange: { start: 300, end: 600 },
      openRange: null,
    },
    page([]),
    200,
  );
  const stale = afterHistoryPage(first.history, { kind: 'stale' }, page([]), 300);
  assert.equal(stale.added, 0);
  assert.equal(stale.history.failed, false, 'an append while a page was read makes the reader press a retry button');
  assert.deepEqual(stale.history.pages, first.history.pages, 'an append throws away pages the reader can still see');
  assert.equal(stale.history.cursor, 'older2', 'an append throws away the cursor it never used');
  assert.equal(stale.history.requests, 2, 'the read is not counted, so the sentinel cannot ask again');
});

test('a failed read keeps the cursor and asks the reader rather than looping', () => {
  const after = afterHistoryPage(held({ cursor: 'older', requests: 2 }), { kind: 'failed' }, page([]), 400);
  assert.equal(after.history.failed, true, 'a failed read is not remembered');
  assert.equal(after.history.cursor, 'older', 'a failed read throws away the cursor it never used');
  assert.equal(after.history.requests, 3, 'a failed read is not counted, so the panel repeats it');

  const recovered = afterHistoryPage(
    after.history,
    {
      kind: 'page',
      ...page([30]),
      cursor: 'older2',
      ownedRange: { start: 300, end: 600 },
      openRange: null,
    },
    page([]),
    500,
  );
  assert.equal(recovered.history.failed, false, 'a session stays marked as failed after it recovered');
});

test('a request stops on the first page that adds a turn, and on anything that is not a page', () => {
  const outcome = (over: Partial<{ added: number; atBeginning: boolean }> = {}) => ({
    history: held({ atBeginning: over.atBeginning ?? false }),
    added: over.added ?? 0,
  });
  const pageOutcome: HistoryPageOutcome<string> = {
    kind: 'page',
    ...page([10]),
    cursor: 'older',
    ownedRange: { start: 100, end: 200 },
    openRange: null,
  };
  assert.equal(
    historyRequestContinues(pageOutcome, outcome()),
    true,
    'a request gives up before it walks past the turns the tail already lists',
  );
  assert.equal(
    historyRequestContinues(pageOutcome, outcome({ added: 1 })),
    false,
    'a request keeps reading after it found the turn it went for',
  );
  assert.equal(
    historyRequestContinues(pageOutcome, outcome({ atBeginning: true })),
    false,
    'a request keeps reading past the beginning of the file',
  );
  assert.equal(
    historyRequestContinues({ kind: 'stale' }, outcome()),
    false,
    'a request reads on through a file that moved under it',
  );
  assert.equal(historyRequestContinues({ kind: 'failed' }, outcome()), false, 'a request repeats a read that failed');
});

test('the automatic trigger counts requests, never the reads inside one', () => {
  // One request can read several pages already present in the ordinary tail.
  // Count empty requests rather than internal reads when limiting automatic loading.
  // Internal reads must not exhaust the limit within a single request.
  const before = held({ emptyRuns: 1 });
  const walked = held({ emptyRuns: 1, requests: 8, pages: [] });
  assert.equal(
    afterHistoryRequest(walked, before).emptyRuns,
    2,
    'a request that read eight pages and found nothing counts as eight',
  );

  const found = held({ emptyRuns: 1, requests: 3, pages: [{ ...page([10]), bytes: 5 }] });
  assert.equal(
    afterHistoryRequest(found, before).emptyRuns,
    0,
    'a request that added a page leaves the empty run standing',
  );

  // Three requests in a row that add nothing, and the sentinel stops asking on its own. The
  // button is still there, so the reader can still go further.
  let run = held();
  for (let request = 0; request < HISTORY_EMPTY_RUN_LIMIT; request++) {
    run = afterHistoryRequest(held({ emptyRuns: run.emptyRuns, requests: run.requests + 1 }), run);
  }
  assert.equal(run.emptyRuns, HISTORY_EMPTY_RUN_LIMIT);
  const control = olderHistoryControl({
    sessionId: 'sess',
    possible: true,
    paged: true,
    atBeginning: false,
    busy: false,
    failed: false,
    emptyRuns: run.emptyRuns,
    requests: run.requests,
    loadedTurns: 40,
  });
  assert.equal(control?.auto, false, 'requests that add nothing keep asking on their own');
  assert.equal(control?.kind, 'load', 'the reader loses the button after the automatic requests stopped');
});

test('older requests keep the lowest page start and clear a drop when they pass it', () => {
  const before = held({ oldestPageStart: 100, emptyRuns: 2, pagesDropped: true });
  const tail = page([10]);
  const apply = (start: number, previous = before) =>
    afterHistoryPage(
      previous,
      {
        kind: 'page',
        ...tail,
        cursor: 'older',
        ownedRange: { start, end: 300 },
        openRange: null,
      },
      tail,
      200,
    ).history;
  const repeated = apply(200);
  assert.equal(repeated.oldestPageStart, 100);
  assert.equal(afterHistoryRequest(apply(100), before).emptyRuns, 3);
  const settled = afterHistoryRequest(apply(50, repeated), before);
  assert.equal(settled.oldestPageStart, 50);
  assert.equal(settled.emptyRuns, 0);
  assert.equal(settled.pagesDropped, undefined);
});

test('older requests count only pages they admit inside the visited range', () => {
  const before = held({ oldestPageStart: 100, emptyRuns: 2 });
  const restarted = restartHistoryCoverage(before, { size: 1200, mtimeMs: 6 }, 200);
  assert.equal(restarted.oldestPageStart, 100);
  const newer = { ...page([10]), bytes: 5 };
  assert.equal(afterHistoryRequest({ ...restarted, pages: [{ ...newer, fromWindow: true }] }, before).emptyRuns, 3);
  const admitted = afterHistoryPage(
    restarted,
    { kind: 'page', ...page([10]), cursor: 'older', ownedRange: { start: 150, end: 300 }, openRange: null },
    page([]),
    250,
  ).history;
  assert.equal(afterHistoryRequest(admitted, before).emptyRuns, 0);
  assert.equal(afterHistoryRequest({ ...admitted, pagesDropped: true }, before).emptyRuns, 2);
});

test('a stuck cursor restart carries progress only for the same source identity', () => {
  const revision = { size: 900, mtimeMs: 5, dev: 1, ino: 2 };
  const drawn = { ...revision, ino: 3 };
  const applied = held({
    file: 'source.jsonl',
    cursor: { revision },
    pages: [{ ...page([10]), bytes: 5 }],
    requests: 8,
    emptyRuns: 2,
    oldestPageStart: 100,
  });
  const fresh = restartHistoryAfterStuckCursor(applied, 'fallback.jsonl', drawn, revision);
  assert.deepEqual(
    fresh,
    held({
      file: 'source.jsonl',
      requests: 8,
      emptyRuns: 2,
      oldestPageStart: 100,
      pagesDropped: true,
    }),
  );
  assert.equal(restartHistoryAfterStuckCursor(applied, 'fallback.jsonl', drawn, drawn), null);
  const withoutCursor = { ...applied, cursor: null, file: undefined };
  assert.equal(restartHistoryAfterStuckCursor(withoutCursor, 'fallback.jsonl', undefined, revision), null);
  assert.equal(
    restartHistoryAfterStuckCursor(withoutCursor, 'fallback.jsonl', revision, revision)?.file,
    'fallback.jsonl',
  );
});

test('a stale answer over a file that never moved is a cursor nothing can repair', () => {
  // The ordinary case: the agent appended while the page was read. The next refresh rebases
  // the cursor and the next request reads it through.
  assert.equal(
    staleCursorIsStuck({ size: 900, mtimeMs: 5 }, { size: 1200, mtimeMs: 6 }),
    false,
    'an append during a read throws the session back to the end of the file',
  );
  // The stuck case: a transcript copied over its own path keeps its size and its write time
  // and takes a new inode, which no rebase reaches. Every later request would answer stale.
  assert.equal(
    staleCursorIsStuck({ size: 900, mtimeMs: 5 }, { size: 900, mtimeMs: 5 }),
    true,
    'a cursor that can never be used again is kept, so every press returns nothing',
  );
  assert.equal(
    staleCursorIsStuck({ size: 900, mtimeMs: 5 }, { size: -1, mtimeMs: -1 }),
    false,
    'a transcript that cannot be read at all is treated as a cursor to throw away',
  );
});

test('the first request pays one read per page of loaded turns, and never more than the ceiling', () => {
  assert.equal(historyPageReads(0, HISTORY_PAGE_TURNS), 1, 'an empty session pays for skipped pages');
  assert.equal(historyPageReads(40, 20), 3, 'a 40-turn tail gives up before it reaches a new turn');
  assert.equal(
    historyPageReads(10_000, 20),
    HISTORY_PAGE_READ_CEILING,
    'a long session reads without a ceiling on one request',
  );
});

test('an append keeps validated coverage until a witnessed tail turn leaves the tail', () => {
  const tail = page([50, 60]);
  const was = held({
    atBeginning: true,
    coverage: {
      ownedRange: { start: 0, end: 500 },
      openRange: { start: 500, end: 700 },
      tailTurnKeys: tail.turns.map(turnKey),
    },
  });
  assert.equal(historyAfterRevision(was, { ...was }, true, tail), 'keep', 'an unchanged file is read again');
  assert.equal(
    historyAfterRevision(was, { ...was, size: 1200, mtimeMs: 6 }, true),
    'rebase',
    'an append to the session on screen throws its loaded history away',
  );
  assert.equal(
    historyAfterRevision(was, { ...was, size: 1200, mtimeMs: 6 }, true, page([50, 60, 70])),
    'rebase',
    'an append restarts a completed scan while every witnessed turn remains in the tail',
  );
  const cursor = { revision: { size: 900, mtimeMs: 5 }, end: 600 };
  const rebased = historyStateAfterRevision(
    held<typeof cursor>({ cursor }),
    {
      sessionId: 'sess',
      size: 1200,
      mtimeMs: 6,
    },
    true,
    page([50, 60, 70]),
    200,
  );
  assert.ok(rebased, 'an append drops retained history instead of rebasing it');
  assert.deepEqual(
    rebased.cursor?.revision,
    { size: 1200, mtimeMs: 6 },
    'an append leaves the history cursor on the old revision',
  );
  assert.equal(
    historyAfterRevision(was, { ...was, size: 1200, mtimeMs: 6 }, true, page([60, 70])),
    'restart',
    'a completed scan survives after a witnessed turn leaves the tail',
  );
  assert.equal(
    historyAfterRevision({ ...was, size: 1200, mtimeMs: 6 }, { ...was, size: 1200, mtimeMs: 6 }, true, page([60, 70])),
    'restart',
    'a tail accepted after the revision rebase cannot invalidate completed coverage',
  );
  const restarted = restartHistoryCoverage(was, { size: 1200, mtimeMs: 6 }, 200);
  assert.equal(restarted.cursor, null, 'incomplete coverage restarts from the retained cursor');
  assert.equal(restarted.atBeginning, false, 'incomplete coverage still claims the first byte is covered');
  assert.equal(restarted.coverage, null, 'an invalid witness remains available as completed evidence');
  assert.strictEqual(restarted.pages, was.pages, 'incomplete coverage discards retained pages');
  assert.equal(
    historyAfterRevision(was, { ...was, size: 1200, mtimeMs: 6 }, false),
    'reset',
    'a session off screen keeps pages nothing validated',
  );
  assert.equal(
    historyAfterRevision(was, { ...was, size: 400, mtimeMs: 6 }, true),
    'reset',
    'a truncated file keeps byte positions that name other records',
  );
  assert.equal(
    historyAfterRevision(was, { ...was, mtimeMs: 6 }, true),
    'reset',
    'a same-size rewrite keeps pages read from the replaced bytes',
  );
  assert.equal(
    historyAfterRevision(was, { ...was, sessionId: 'other' }, true),
    'reset',
    'another session at the same path inherits these pages',
  );
});

test('eviction keeps every session while the total fits, then releases the least recently used first', () => {
  const entries = [
    { sessionId: 'shown', bytes: 4000, usedAt: 10 },
    { sessionId: 'recent', bytes: 4000, usedAt: 30 },
    { sessionId: 'older', bytes: 4000, usedAt: 20 },
    { sessionId: 'oldest', bytes: 4000, usedAt: 5 },
  ];
  assert.deepEqual(
    historyEvictions(entries, new Set(['shown']), 1_000_000),
    [],
    'every optional session fits the budget and none is evicted',
  );
  assert.deepEqual(
    historyEvictions(entries, new Set(['shown']), 13_000),
    ['oldest'],
    'the least recently used optional session alone brings the total under budget',
  );
  assert.deepEqual(
    historyEvictions(entries, new Set(['shown']), 9_000),
    ['older', 'oldest'],
    'the two least recently used optional sessions are evicted and the rest stay',
  );
  assert.deepEqual(
    historyEvictions([{ sessionId: 'shown', bytes: 99_000_000, usedAt: 10 }], new Set(['shown']), 5000),
    [],
    'the session on screen is never evicted, even when it alone exceeds the budget',
  );
  assert.deepEqual(
    historyEvictions(entries, new Set(['shown', 'oldest']), 5000),
    ['older', 'recent'],
    'every session shown by an open panel survives after optional windows are exhausted',
  );
});

test('historyBudgetBytes clamps a MiB setting to the supported range and bytes', () => {
  assert.equal(historyBudgetBytes(0), HISTORY_BUDGET_MIN_MIB * 1024 * 1024, 'a value below the minimum is clamped up');
  assert.equal(historyBudgetBytes(1), HISTORY_BUDGET_MIN_MIB * 1024 * 1024);
  assert.equal(historyBudgetBytes(16), 16 * 1024 * 1024);
  assert.equal(
    historyBudgetBytes(1.5),
    1 * 1024 * 1024,
    'a fractional MiB value is floored before it is scaled to bytes',
  );
  assert.equal(historyBudgetBytes(256), HISTORY_BUDGET_MAX_MIB * 1024 * 1024);
  assert.equal(
    historyBudgetBytes(1000),
    HISTORY_BUDGET_MAX_MIB * 1024 * 1024,
    'a value above the maximum is clamped down',
  );
  assert.equal(historyBudgetBytes(NaN), 16 * 1024 * 1024, 'a non-finite value falls back to the setting default');
});

test('a page is charged what it retains, and an unserializable page is still charged', () => {
  const small = historyPageBytes(page([10]));
  const large = historyPageBytes(page([10, 20, 30]));
  assert.ok(large > small, 'a page holding more turns is charged the same as a page holding one');

  const cyclic = turn({ startedAt: at(10) }) as unknown as { self?: unknown };
  cyclic.self = cyclic;
  assert.ok(
    historyPageBytes({ turns: [cyclic as never], compactions: [] }) > 0,
    'a page the serializer refuses is charged nothing and never evicted',
  );

  assert.equal(
    historyBytes([
      { ...page([10]), bytes: 7 },
      { ...page([20]), bytes: 11 },
    ]),
    18,
    'the retained total does not add its pages',
  );
});

test('the sentinel offers a real button, and never a request that cannot add a turn', () => {
  const base = {
    sessionId: 'sess',
    possible: true,
    paged: false,
    atBeginning: false,
    busy: false,
    failed: false,
    emptyRuns: 0,
    requests: 0,
    loadedTurns: 40,
  };
  const load = olderHistoryControl(base);
  assert.equal(load?.kind, 'load', 'a session with older history offers no way to reach it');
  assert.equal(load?.auto, true, 'the sentinel never asks on its own');
  assert.equal(load?.label, 'Load older turns');
  assert.equal(load?.name, 'Load older turns. 40 turns loaded now.', 'the spoken name leaves out how much is loaded');

  assert.equal(
    olderHistoryControl({ ...base, possible: false }),
    null,
    'a fully read session still offers a request that cannot add a turn',
  );
  assert.equal(
    olderHistoryControl({ ...base, busy: true })?.kind,
    'busy',
    'a request in flight leaves a button that would start a second one',
  );
  assert.equal(
    olderHistoryControl({ ...base, paged: true, atBeginning: true, possible: false })?.kind,
    'beginning',
    'the beginning of the file leaves the request control in place',
  );
  assert.equal(
    olderHistoryControl({
      ...base,
      paged: true,
      atBeginning: true,
      possible: false,
      loadedTurns: 1,
    })?.label,
    'The whole session is loaded. 1 turn.',
    'the closing line does not count one turn',
  );
  assert.equal(
    olderHistoryControl({ ...base, possible: false, paged: true })?.kind,
    'load',
    'a paged session short of the beginning loses its way further back',
  );

  const retry = olderHistoryControl({ ...base, failed: true });
  assert.equal(retry?.kind, 'retry', 'a failed read leaves nothing to press');
  assert.equal(retry?.auto, false, 'a failed read is repeated on its own, in a loop nobody pressed for');

  assert.equal(
    olderHistoryControl({ ...base, emptyRuns: HISTORY_EMPTY_RUN_LIMIT })?.auto,
    false,
    'requests that add nothing keep asking on their own',
  );
  assert.equal(
    olderHistoryControl({ ...base, emptyRuns: HISTORY_EMPTY_RUN_LIMIT })?.kind,
    'load',
    'the reader loses the button after the automatic requests stopped',
  );
});

test('the sentinel token moves whenever another request could answer differently', () => {
  const base = {
    sessionId: 'sess',
    possible: true,
    paged: true,
    atBeginning: false,
    busy: false,
    failed: false,
    emptyRuns: 0,
    requests: 1,
    loadedTurns: 40,
  };
  const first = olderHistoryControl(base)?.token;
  assert.notEqual(
    olderHistoryControl({ ...base, requests: 2 })?.token,
    first,
    'a completed request leaves the token where it was, so the panel never asks again',
  );
  assert.notEqual(
    olderHistoryControl({ ...base, loadedTurns: 60 })?.token,
    first,
    'turns arriving leave the token where it was',
  );
  assert.notEqual(
    olderHistoryControl({ ...base, sessionId: 'other' })?.token,
    first,
    'two sessions share one token, so one answers for the other',
  );
});

// Generate transcripts whose ordinary tail excludes older turns.
// Loading their earlier history requires at least three page requests.
// These fixtures serve the page-loading tests in this file.

function transcriptDir(): string {
  return tempDir('older-pages-');
}

function stamp(second: number): string {
  return new Date(Date.UTC(2026, 7, 23, 12, 0, second)).toISOString();
}

function claudeTranscript(turns: number, bodyBytes: number): string {
  const file = path.join(transcriptDir(), 'sess.jsonl');
  const lines: string[] = [];
  for (let index = 1; index <= turns; index++) {
    const second = index * 10;
    lines.push(
      JSON.stringify({
        type: 'user',
        promptId: `p${index}`,
        timestamp: stamp(second),
        message: { role: 'user', content: [{ type: 'text', text: `Generated request ${index}` }] },
      }),
    );
    lines.push(
      JSON.stringify({
        type: 'assistant',
        timestamp: stamp(second + 1),
        message: {
          role: 'assistant',
          id: `pad-${index}`,
          model: 'claude-opus-5',
          content: [{ type: 'text', text: 'x'.repeat(bodyBytes) }],
        },
      }),
    );
    lines.push(
      JSON.stringify({
        type: 'assistant',
        timestamp: stamp(second + 2),
        message: {
          role: 'assistant',
          id: `answer-${index}`,
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: `Completed generated request ${index}.` }],
          usage: { input_tokens: 20, output_tokens: 10 },
        },
      }),
    );
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

function codexTranscript(turns: number, bodyBytes: number, dispatchFirst = false, serviceTier?: string): string {
  const file = path.join(transcriptDir(), 'rollout.jsonl');
  const lines: string[] = [
    JSON.stringify({
      timestamp: stamp(0),
      type: 'session_meta',
      payload: {
        session_id: '01a032c9-1a92-7931-845c-723117d24dbe',
        id: '01a032c9-1a92-7931-845c-723117d24dbe',
        cwd: 'c:\\generated',
        originator: 'codex_vscode',
        source: 'vscode',
        model_provider: 'openai',
      },
    }),
  ];
  for (let index = 1; index <= turns; index++) {
    const second = index * 10;
    const turnId = `01a032c9-1e07-78b2-ae0c-${index.toString().padStart(12, '0')}`;
    if (serviceTier) {
      lines.push(
        JSON.stringify({
          timestamp: stamp(second),
          type: 'thread_settings_applied',
          payload: { thread_settings: { service_tier: serviceTier, model_provider_id: 'openai' } },
        }),
      );
    }
    lines.push(
      JSON.stringify({
        timestamp: stamp(second),
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: turnId, model_context_window: 258400 },
      }),
    );
    lines.push(
      JSON.stringify({
        timestamp: stamp(second + 1),
        type: 'turn_context',
        payload: { turn_id: turnId, cwd: 'c:\\generated', model: 'gpt-5.6-sol', effort: 'high' },
      }),
    );
    lines.push(
      JSON.stringify({
        timestamp: stamp(second + 2),
        type: 'event_msg',
        payload: { type: 'user_message', message: `Generated request ${index}` },
      }),
    );
    if (index === 1 && dispatchFirst) {
      lines.push(
        JSON.stringify({
          timestamp: stamp(second + 2),
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'older-launch',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
              stdout: 'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881"}',
            },
          },
        }),
      );
    }
    if (serviceTier) {
      const usage = { input_tokens: 100 + index, output_tokens: 10, total_tokens: 110 + index };
      lines.push(
        JSON.stringify({
          timestamp: stamp(second + 3),
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: { last_token_usage: usage, total_token_usage: usage, model_context_window: 258400 },
          },
        }),
      );
    }
    lines.push(
      JSON.stringify({
        timestamp: stamp(second + 3),
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: `call-${index}`,
          output: [{ type: 'input_text', text: 'x'.repeat(bodyBytes) }],
        },
      }),
    );
    lines.push(
      JSON.stringify({
        timestamp: stamp(second + 4),
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          turn_id: turnId,
          last_agent_message: `Completed generated request ${index}.`,
          duration_ms: 1000,
        },
      }),
    );
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

// Match loadOlderHistory's request loop in panelhost.ts.
// Read until a page adds a turn not already held by the session.
// historyPageReads limits the number of internal reads.
async function requestOlderPage(
  source: 'claude' | 'codex',
  file: string,
  sessionId: string,
  held: SessionHistory<HistoryCursor>,
  tail: { turns: Turn[]; compactions: Compaction[] },
  targetTurns: number,
  chunkBytes?: number,
): Promise<{ history: SessionHistory<HistoryCursor>; reads: number }> {
  const loaded = tail.turns.length + historyRecordsOutside(held.pages, tail).turns.length;
  const allowed = historyPageReads(loaded, targetTurns);
  let reads = 0;
  let current = held;
  const before = held;
  for (let attempt = 0; attempt < allowed; attempt++) {
    reads += 1;
    const result =
      source === 'codex'
        ? await readCodexHistoryPageAsync(file, sessionId, current.cursor as CodexHistoryCursor | null, {
            targetTurns,
            chunkBytes,
          })
        : await readClaudeHistoryPageAsync(file, sessionId, current.cursor as ClaudeHistoryCursor | null, {
            targetTurns,
          });
    const outcome: HistoryPageOutcome<HistoryCursor> =
      result.kind === 'page'
        ? {
            kind: 'page',
            turns: result.page.turns,
            compactions: result.page.compactions,
            cursor: result.page.nextOlderCursor,
            ownedRange: result.page.ownedRange,
            openRange: result.openRange,
          }
        : { kind: 'failed' };
    const applied = afterHistoryPage(current, outcome, tail, Date.now());
    current = applied.history;
    if (!historyRequestContinues(outcome, applied)) {
      break;
    }
  }
  return { history: afterHistoryRequest(current, before), reads };
}

test('one older Codex request reduces sparse turns only when a page fits', async () => {
  const turnsPerChunk = HISTORY_PAGE_TURNS / 2;
  const chunkBytes = 64 * 1024;
  const file = codexTranscript(6 * turnsPerChunk, 4096, false, 'priority');
  const [meta, ...records] = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  const settings = records.flatMap((record, index) => (record.includes('thread_settings_applied') ? [index] : []));
  const chunks: string[] = [];
  for (let index = 0; index < settings.length; index += turnsPerChunk) {
    const body = records.slice(settings[index], settings[index + turnsPerChunk]).join('\n') + '\n';
    const padding = JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: '' } });
    chunks.push(
      padding.replace('""', `"${'x'.repeat(chunkBytes - Buffer.byteLength(body + padding + '\n'))}"`) + '\n' + body,
    );
  }
  const source = Buffer.from([meta, chunks.join('')].join('\n'));
  fs.writeFileSync(file, source);
  const revision = revisionOf(fs.statSync(file, { bigint: true }));
  const tail = readCodexSession(file, 'sess', { maxTurns: 4, tailBytes: chunkBytes });
  assert.equal(tail.turns.length, 4);
  const createSession = codexReader.createCodexSessionReducer;
  const createUsage = codexReader.createCodexUsageLineReducer;
  let sessionBytes = 0;
  let usageBytes = 0;
  const sessionSpy = vi.spyOn(codexReader, 'createCodexSessionReducer').mockImplementation((...args) => {
    const reducer = createSession(...args);
    const push = reducer.pushLine;
    reducer.pushLine = (record) => {
      sessionBytes += Buffer.byteLength(typeof record === 'string' ? record : record.text);
      push(record);
    };
    return reducer;
  });
  const usageSpy = vi.spyOn(codexReader, 'createCodexUsageLineReducer').mockImplementation((...args) => {
    const reducer = createUsage(...args);
    const push = reducer.pushLine;
    reducer.pushLine = (line) => {
      usageBytes += Buffer.byteLength(line);
      return push(line);
    };
    return reducer;
  });
  try {
    const initial = startSessionHistory<HistoryCursor>({ sessionId: 'sess', ...revision }, 100);
    const { history, reads } = await requestOlderPage(
      'codex',
      file,
      'sess',
      initial,
      tail,
      HISTORY_PAGE_TURNS,
      chunkBytes,
    );
    assert.equal(reads, 1);
    const added = historyRecordsOutside(history.pages, tail).turns;
    assert.equal(added.length, HISTORY_PAGE_TURNS - tail.turns.length);
    assert.deepEqual(
      added.at(-1)?.usageParts?.map((part) => part.serviceTier),
      ['priority'],
    );
    const end = source.length - 4 * chunkBytes;
    assert.equal(history.cursor?.end, end);
    const records = source
      .subarray(source.indexOf(10, end) + 1)
      .toString('utf8')
      .split('\n');
    const expected = records.reduce((sum, line) => sum + Buffer.byteLength(line), 0);
    assert.deepEqual([sessionBytes, usageBytes], [expected, expected]);
  } finally {
    sessionSpy.mockRestore();
    usageSpy.mockRestore();
  }
});

test('a sparse Codex page reduces its records at byte zero', async () => {
  const file = codexTranscript(2, 256);
  const signal = new AbortController().signal;
  const aborted = vi.spyOn(signal, 'aborted', 'get');
  let checks = 0;
  aborted.mockImplementation(() => ++checks > 100);
  try {
    const result = await readCodexHistoryPageAsync(file, 'sess', null, { chunkBytes: 512, signal });
    assert.ok(result.kind === 'page');
    assert.equal(result.page.turns.length, 2);
    assert.equal(result.page.nextOlderCursor, null);
  } finally {
    aborted.mockRestore();
  }
});

test('an export page reduces sparse batches before byte zero', async () => {
  const file = codexTranscript(2, 4096);
  const adapter: SemanticSourceAdapter<null> = {
    source: 'codex',
    initialState: () => null,
    accepts: () => true,
    opensTurn: () => false,
    parse: vi.fn<SemanticSourceAdapter<null>['parse']>(() => ({
      turns: [],
      compactions: [],
      openRange: null,
      adapterState: null,
    })),
  };
  const result = await readSemanticHistoryPageAsync(file, 'sess', adapter, null, {
    chunkBytes: 2048,
    exportLimits: EXPORT_LIMITS,
  });
  assert.equal(result.kind, 'page');
  assert.ok(vi.mocked(adapter.parse).mock.calls.length > 1);
});

for (const source of ['claude', 'codex'] as const) {
  test(`three ${source} pages add each turn exactly once and reach the first turn`, async () => {
    // Twelve complete turns exceed the four-turn tail and two-turn page targets.
    // At least three page requests must add older history before loading reaches the beginning.
    const turns = 12;
    const body = 6 * 1024;
    const file = source === 'codex' ? codexTranscript(turns, body, true) : claudeTranscript(turns, body);
    const sessionId = 'sess';
    const size = fs.statSync(file).size;
    const options = { maxTurns: 4, tailBytes: Math.floor(size / 3) };
    const tail =
      source === 'codex' ? readCodexSession(file, sessionId, options) : readSession(file, sessionId, options);
    assert.ok(
      tail.turns.length > 0 && tail.turns.length < turns,
      'the generated tail already holds the whole session, so this proves nothing',
    );
    assert.equal(
      olderHistoryPossible({
        size,
        readBytes: tail.readBytes,
        turnLimitReached: tail.turnLimitReached,
      }),
      true,
      'the generated session offers no older history to load',
    );

    let held = startSessionHistory<HistoryCursor>({ sessionId, size, mtimeMs: fs.statSync(file).mtimeMs }, 1);
    let pages = 0;
    let loaded = 0;
    while (!held.atBeginning && pages < 12) {
      const before = held.requests;
      const answer = await requestOlderPage(source, file, sessionId, held, tail, 2);
      held = answer.history;
      assert.ok(held.requests > before, 'a request completed without being counted');
      pages += 1;
      // Every request either adds turns or reaches the beginning of the file. A page whose
      // turns were all in the tail is skipped inside the request, not handed back as a
      // press that did nothing.
      const outside = historyRecordsOutside(held.pages, tail);
      const keys = [...tail.turns, ...outside.turns].map(turnKey);
      assert.equal(new Set(keys).size, keys.length, `page ${pages} put a turn on the list that was already there`);
      if (pages <= 3) {
        assert.ok(
          outside.turns.length > loaded || held.atBeginning,
          `page ${pages} added no turn and did not reach the beginning of the file`,
        );
      }
      loaded = outside.turns.length;
    }
    assert.equal(held.atBeginning, true, 'paging never reached the beginning of the file');
    assert.ok(pages >= 3, `the whole session loaded in ${pages} pages, so three pages prove nothing`);

    // Each turn exactly once, over the tail and every page together, and the same turns a
    // single read of the whole file produces.
    const outside = historyRecordsOutside(held.pages, tail);
    const merged = [...tail.turns, ...outside.turns].map(turnKey);
    assert.equal(new Set(merged).size, merged.length, 'a turn reached the list more than once');
    const whole =
      source === 'codex'
        ? readCodexSession(file, sessionId, { maxTurns: Number.MAX_SAFE_INTEGER, tailBytes: size })
        : readSession(file, sessionId, { maxTurns: Number.MAX_SAFE_INTEGER, tailBytes: size });
    assert.deepEqual(
      [...merged].sort(),
      whole.turns.map(turnKey).sort(),
      'the paged session is not the session a single read produces',
    );
    assert.equal(merged.length, turns, 'the paged session lost or gained a turn');
    if (source === 'codex') {
      assert.deepEqual(
        outside.turns.find(
          (turn) =>
            turnKey(turn) === turnKey(whole.turns.find((turn) => turn.dispatchToolUseIds?.includes('older-launch'))!),
        )?.dispatchToolUseIds,
        ['older-launch'],
      );
    }

    // Nothing is loaded for a session with no pages, whatever another one has read.
    assert.deepEqual(historyRecordsOutside([], tail).turns, [], 'a session with no pages of its own is widened anyway');

    // The sentinel goes once the file has no older bytes, and says what is loaded.
    const control = olderHistoryControl({
      sessionId,
      possible: false,
      paged: true,
      atBeginning: true,
      busy: false,
      failed: false,
      emptyRuns: 0,
      requests: held.requests,
      loadedTurns: merged.length,
    });
    assert.equal(control?.kind, 'beginning', 'the sentinel still offers a page at the first turn');
    assert.equal(control?.label, `The whole session is loaded. ${turns} turns.`);
  });
}

// A target read of one turn. The small limits make a small file take every step of the search.
const TARGET_LIMITS = { rangeBytes: 1024, searchFirstBytes: 256, searchSliceBytes: 512, windowSliceBytes: 2048 };

type TargetOptions = NonNullable<Parameters<typeof readClaudeHistoryTargetAsync>[3]>;

const readTarget = (
  source: 'claude' | 'codex',
  file: string,
  target: HistoryTarget,
  options: TargetOptions = {},
): Promise<SemanticHistoryTargetResult> =>
  (source === 'claude' ? readClaudeHistoryTargetAsync : readCodexHistoryTargetAsync)(file, 'sess', target, {
    chunkBytes: 4096,
    ...options,
    limits: { ...TARGET_LIMITS, ...options.limits },
  });

const targetOutcome = (result: SemanticHistoryTargetResult): string =>
  result.kind === 'miss' ? result.reason : result.kind;

async function targetPage(source: 'claude' | 'codex', file: string, target: HistoryTarget, options?: TargetOptions) {
  const result = await readTarget(source, file, target, options);
  assert.equal(targetOutcome(result), 'page', `the target at ${new Date(target.startedAt).toISOString()}`);
  if (result.kind !== 'page') throw new Error('no page');
  return { ...result.page, settledBy: result.settledBy };
}

// A target read, and the bytes that it reads after its search.
async function countedTarget(
  source: 'claude' | 'codex',
  file: string,
  target: HistoryTarget,
  limits?: TargetOptions['limits'],
) {
  let bytes = 0;
  const readRange: NonNullable<TargetOptions['readRange']> = (name, start, length, revision) => {
    bytes += length;
    return readStableRange(name, start, length, revision);
  };
  const options = { limits, readRange, evidenceReadRange: readStableRange };
  // A target inside the loaded turns costs only its search.
  assert.equal(targetOutcome(await readTarget(source, file, { ...target, loadedFrom: 0 }, options)), 'near');
  const searched = bytes;
  const result = await readTarget(source, file, target, options);
  return { result, bytes: bytes - 2 * searched };
}

// Every completed turn and compaction of a file, read in pages from its end.
async function pagesInOrder(source: 'claude' | 'codex', file: string) {
  const turns: Turn[] = [];
  const compactions: Compaction[] = [];
  let cursor: HistoryCursor | null = null;
  do {
    const result: SemanticHistoryResult =
      source === 'claude'
        ? await readClaudeHistoryPageAsync(file, 'sess', cursor as ClaudeHistoryCursor | null)
        : await readCodexHistoryPageAsync(file, 'sess', cursor as CodexHistoryCursor | null);
    assert.equal(result.kind, 'page');
    if (result.kind !== 'page') break;
    turns.unshift(...result.page.turns);
    compactions.unshift(...result.page.compactions);
    cursor = result.page.nextOlderCursor as HistoryCursor | null;
  } while (cursor);
  return { turns, compactions };
}

const startOf = (index: number) => Date.parse(stamp(index * 10));

// The byte where the first record with this time starts.
const lineStartAt = (file: string, second: number) => {
  const body = fs.readFileSync(file);
  return body.lastIndexOf('\n', body.indexOf(`"timestamp":"${stamp(second)}"`)) + 1;
};

type TargetRecord = { type: string; timestamp?: string; payload?: Record<string, unknown>; [key: string]: unknown };

// A generated session of `turns` turns whose records `change` replaces, one turn at a time. Turn 0 is the Codex opening.
function targetSession(
  source: 'claude' | 'codex',
  turns = 60,
  change: (index: number, records: TargetRecord[]) => TargetRecord[] = (_index, records) => records,
  bodyBytes = 200,
): string {
  const file = source === 'claude' ? claudeTranscript(turns, bodyBytes) : codexTranscript(turns, bodyBytes);
  const records = fs
    .readFileSync(file, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as TargetRecord);
  const opening = source === 'codex' ? records.splice(0, 1) : [];
  const size = records.length / turns;
  const changed = [
    ...opening,
    ...Array.from({ length: turns }, (_, index) =>
      change(index + 1, records.slice(index * size, (index + 1) * size)),
    ).flat(),
  ];
  fs.writeFileSync(file, changed.map((record) => JSON.stringify(record) + '\n').join(''));
  return file;
}

// The end of a Codex turn that answered nothing.
const completion = (second: number): TargetRecord => ({
  type: 'event_msg',
  timestamp: stamp(second),
  payload: { type: 'task_complete' },
});

const compactionRecords = (source: 'claude' | 'codex', second: number): TargetRecord[] =>
  source === 'claude'
    ? [
        {
          type: 'system',
          subtype: 'compact_boundary',
          timestamp: stamp(second),
          compactMetadata: { trigger: 'auto', preTokens: 152_010, postTokens: 9_000 },
        },
        {
          type: 'user',
          timestamp: stamp(second),
          isCompactSummary: true,
          message: { role: 'user', content: 'summary' },
        },
      ]
    : [{ type: 'compacted', timestamp: stamp(second), payload: { message: '', replacement_history: [] } }];

for (const source of ['claude', 'codex'] as const) {
  test(`a ${source} target read of every turn returns it as the newest turn, as pages in order do`, async () => {
    const file = targetSession(source, 60, (index, records) =>
      index % 7 === 0
        ? [...records.slice(0, -1), ...compactionRecords(source, index * 10 + 2), ...records.slice(-1)]
        : records,
    );
    const whole = await pagesInOrder(source, file);
    assert.equal(whole.turns.length, 60);
    assert.equal(whole.compactions.length, 8);
    for (const [index, turn] of whole.turns.entries()) {
      const page = await targetPage(source, file, { startedAt: turn.startedAt });
      const first = Math.max(0, index + 1 - page.turns.length);
      assert.ok(page.turns.length >= Math.min(index + 1, 10), `turn ${index + 1} came with ${page.turns.length} turns`);
      assert.deepStrictEqual(page.turns, whole.turns.slice(first, index + 1), `turn ${index + 1}`);
      assert.deepStrictEqual(
        page.compactions,
        whole.compactions.filter((entry) => entry.at >= whole.turns[first].startedAt && entry.at < startOf(index + 2)),
        `the compactions of turn ${index + 1}`,
      );
      assert.equal(page.settledBy, index + 1 < 50 ? 'turns' : 'end', `what settles turn ${index + 1}`);
      const text = fs.readFileSync(file, 'utf8');
      const next = text.indexOf(`"timestamp":"${stamp((index + 2) * 10)}"`);
      const nextStart = next < 0 ? text.length : text.lastIndexOf('\n', next) + 1;
      assert.equal(page.ownedRange.end, nextStart, `the end of turn ${index + 1}`);
    }
  });

  test(`pages from the cursor of a ${source} target continue it as pages in order do`, async () => {
    // Every ninth turn holds a compaction. The Claude session has a subagent whose notice comes three turns later. The
    // Codex session has turns that a dated context in the next turn proves copied.
    const compacts = (index: number) => index % 9 === 0;
    const copied = (index: number) => source === 'codex' && index % 11 === 0;
    const launch: TargetRecord = {
      type: 'assistant',
      timestamp: stamp(170.5),
      message: {
        role: 'assistant',
        id: 'launch',
        model: 'claude-opus-5',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'bg4', name: 'Agent', input: { description: 'Trace the submit path' } }],
      },
    };
    let copy: TargetRecord[] = [];
    const sessionOf = (bodyBytes: number) =>
      targetSession(
        source,
        60,
        (index, records) => {
          const held = copy;
          copy = [];
          let changed = records;
          if (copied(index)) {
            const context = records.find((record) => record.type === 'turn_context')!;
            copy = [
              {
                ...context,
                timestamp: stamp(index * 10 + 11),
                payload: { ...context.payload, current_date: '2026-01-01' },
              },
            ];
            changed = records.filter((record) => record !== context);
          }
          if (held.length) changed = [...changed.slice(0, 2), ...held, ...changed.slice(2)];
          if (compacts(index))
            changed = [...changed.slice(0, -1), ...compactionRecords(source, index * 10 + 2), ...changed.slice(-1)];
          if (source === 'claude' && index === 17) changed = [changed[0], launch, ...changed.slice(1)];
          if (source === 'claude' && index === 20) changed = [...changed, noticeRecord(205)];
          return changed;
        },
        bodyBytes,
      );
    // The context that earlier subagents still hold depends on how far before its page a read starts, for ordinary pages
    // of different sizes too.
    const known = <T extends Turn | Compaction>({ subagentContext: _subagentContext, ...record }: T) => record;
    // Small turns lie inside one read. The large ones start the page read before the Claude lead ends.
    for (const [bodyBytes, chunkBytes, targets] of [
      [200, 700, undefined],
      [400_000, 1024 * 1024, [12, 28, 31, 45]],
    ] as const) {
      const file = sessionOf(bodyBytes);
      const whole = await pagesInOrder(source, file);
      assert.equal(whole.turns.length, source === 'codex' ? 55 : 60);
      if (source === 'claude') assert.equal(whole.turns[16].agents[0]?.status, 'completed');
      for (const [index, turn] of whole.turns.entries()) {
        if (targets && !(targets as readonly number[]).includes(index)) continue;
        const page = await targetPage(source, file, { startedAt: turn.startedAt }, { chunkBytes });
        const turns = [...page.turns];
        const compactions = [...page.compactions];
        let cursor = page.nextOlderCursor as HistoryCursor | null;
        let end = page.ownedRange.start;
        assert.equal(cursor === null, end === 0, `turn ${index + 1} has a cursor above byte zero only`);
        for (let read = 0; cursor; read++) {
          const options = { chunkBytes, targetTurns: [1, 4, 10, 2][(index + read) % 4] };
          const result: SemanticHistoryResult =
            source === 'claude'
              ? await readClaudeHistoryPageAsync(file, 'sess', cursor as ClaudeHistoryCursor, options)
              : await readCodexHistoryPageAsync(file, 'sess', cursor as CodexHistoryCursor, options);
          assert.ok(result.kind === 'page');
          assert.equal(result.page.ownedRange.end, end, 'a page ends where the page before it starts');
          assert.ok(result.page.turns.length <= options.targetTurns);
          turns.unshift(...result.page.turns);
          compactions.unshift(...result.page.compactions);
          end = result.page.ownedRange.start;
          cursor = result.page.nextOlderCursor as HistoryCursor | null;
        }
        assert.equal(end, 0);
        assert.deepStrictEqual(
          turns.map(known),
          whole.turns.slice(0, index + 1).map(known),
          `the turns up to turn ${index + 1}`,
        );
        assert.deepStrictEqual(
          compactions.map(known),
          whole.compactions.filter((entry) => entry.at < (whole.turns[index + 1]?.startedAt ?? Infinity)).map(known),
          `the compactions up to turn ${index + 1}`,
        );
      }
    }
  });

  test(`a ${source} target is chosen by its prompt among turns that share a start`, async () => {
    const file = targetSession(source, 60, (index, records) =>
      index === 31 ? [{ ...records[0], timestamp: stamp(300) }, ...records.slice(1)] : records,
    );
    const { turns } = await pagesInOrder(source, file);
    assert.equal(turns[29].startedAt, turns[30].startedAt);
    const startedAt = turns[29].startedAt;
    for (const index of [29, 30]) {
      const page = await targetPage(source, file, { startedAt, promptId: turns[index].promptId });
      assert.deepStrictEqual(page.turns.at(-1), turns[index]);
    }
    assert.equal(targetOutcome(await readTarget(source, file, { startedAt })), 'ambiguous');
    assert.equal(targetOutcome(await readTarget(source, file, { startedAt, promptId: 'other' })), 'ambiguous');
    const alone = { startedAt: turns[20].startedAt, promptId: 'other' };
    assert.equal(targetOutcome(await readTarget(source, file, alone)), 'absent');
    // An empty ID names no turn, also when one of the turns has none.
    const unnamed = targetSession(source, 60, (index, records) => {
      if (index !== 31) return records;
      const { promptId: _promptId, ...opening } = records[0];
      const rest = [{ ...opening, timestamp: stamp(300) }, ...records.slice(1)];
      return rest.map((record) => {
        if (!record.payload) return record;
        const { turn_id: _turnId, ...payload } = record.payload;
        return { ...record, payload };
      });
    });
    const pair = (await pagesInOrder(source, unnamed)).turns.slice(29, 31);
    assert.deepStrictEqual(
      pair.map((turn) => [turn.startedAt, turn.promptId]),
      [
        [startedAt, turns[29].promptId],
        [startedAt, ''],
      ],
    );
    assert.equal(targetOutcome(await readTarget(source, unnamed, { startedAt, promptId: '' })), 'ambiguous');
    // The window reads one byte before turn 30, and ends with turn 41, the eleventh turn after it.
    const limits = { windowBytes: lineStartAt(file, 420) - lineStartAt(file, 300) + 1 };
    const first = await targetPage(source, file, { startedAt, promptId: turns[29].promptId }, { limits });
    assert.deepStrictEqual(first.turns.at(-1), turns[29]);
    const second = { startedAt, promptId: turns[30].promptId };
    assert.equal(targetOutcome(await readTarget(source, file, second, { limits })), 'limit');
  });

  test(`a ${source} target read names a time without a turn and a count past its byte limit`, async () => {
    const file = targetSession(source, 60, (index, records) =>
      index === 40
        ? [
            ...records.slice(0, -1),
            { type: 'ignored', timestamp: stamp(402), value: 'x'.repeat(64 * 1024) },
            ...records.slice(-1),
          ]
        : records,
    );
    for (const startedAt of [startOf(0) - 1, startOf(20) + 1, startOf(20) + 9999, startOf(60) + 60_000]) {
      assert.equal(targetOutcome(await readTarget(source, file, { startedAt })), 'absent');
    }
    // The window reads one byte before turn 21. Turns 21 to 31 make the count, and turns 21 to 30 do not.
    for (const [last, reason] of [
      [31, 'absent'],
      [30, 'limit'],
    ] as const) {
      const windowBytes = lineStartAt(file, (last + 1) * 10) - lineStartAt(file, 210) + 1;
      const between = await readTarget(source, file, { startedAt: startOf(20) + 9999 }, { limits: { windowBytes } });
      assert.equal(targetOutcome(between), reason, `a window that ends with turn ${last}`);
    }
    const limits = { windowBytes: 6 * 1024 };
    assert.equal(targetOutcome(await readTarget(source, file, { startedAt: startOf(20) }, { limits })), 'limit');
    const own = { windowBytes: 32 * 1024 };
    assert.equal((await targetPage(source, file, { startedAt: startOf(20) }, { limits: own })).turns.length, 11);
    assert.equal(
      targetOutcome(await readTarget(source, file, { startedAt: startOf(40) }, { limits: own })),
      'limit',
      'the records of the target pass the limit',
    );
  });

  test(`a ${source} target read of turns larger than a slice reads its page once, without an older turn past its budget`, async () => {
    // Turns 19 and 20 hold a compaction each.
    const file = targetSession(
      source,
      60,
      (index, records) =>
        index === 19 || index === 20
          ? [...records.slice(0, -1), ...compactionRecords(source, index * 10 + 2), ...records.slice(-1)]
          : records,
      6000,
    );
    const { turns, compactions } = await pagesInOrder(source, file);
    assert.equal(compactions.length, 2);
    assert.ok(lineStartAt(file, 310) - lineStartAt(file, 300) > 2 * TARGET_LIMITS.windowSliceBytes);
    for (const [limits, older] of [
      [{}, 10],
      [{ pageBytes: 1 }, 0],
    ] as const) {
      let pageReads = 0;
      const readRange: NonNullable<TargetOptions['readRange']> = (name, start, length, revision) => {
        // One chunk of a page read takes everything before the end of the window.
        if (start === 0 && length > TARGET_LIMITS.windowSliceBytes) pageReads++;
        return readStableRange(name, start, length, revision);
      };
      const options = { limits, chunkBytes: fs.statSync(file).size, readRange, evidenceReadRange: readStableRange };
      const page = await targetPage(source, file, { startedAt: startOf(20) }, options);
      assert.equal(pageReads, 1, `${pageReads} page reads with ${JSON.stringify(limits)}`);
      assert.equal(page.settledBy, 'turns');
      assert.deepStrictEqual(page.turns, turns.slice(19 - older, 20));
      assert.deepStrictEqual(page.compactions, compactions.slice(older ? 0 : 1));
      assert.deepStrictEqual(page.ownedRange, {
        start: lineStartAt(file, (20 - older) * 10),
        end: lineStartAt(file, 210),
      });
    }
  });

  test(`a ${source} target with too few turn starts in a full window gets no page read`, async () => {
    const file = targetSession(source, 60, undefined, 6000);
    const target = { startedAt: startOf(20) };
    for (const [last, outcome, pageRead] of [
      [31, 'page', true],
      [30, 'limit', true],
      [29, 'limit', false],
      [20, 'limit', false],
    ] as const) {
      // The window reads one byte before turn 20.
      const windowBytes = lineStartAt(file, (last + 1) * 10) - lineStartAt(file, 200) + 1;
      const { result, bytes } = await countedTarget(source, file, target, { windowBytes });
      assert.equal(targetOutcome(result), outcome, `a window that ends with turn ${last}`);
      // A page read goes through the window again.
      assert.equal(bytes > 1.5 * windowBytes, pageRead, `${bytes} bytes for a window of ${windowBytes}`);
    }
  });

  test(`a ${source} target close before the loaded turns, or inside them, is near`, async () => {
    const file = targetSession(source);
    const target = { startedAt: startOf(20) };
    const text = fs.readFileSync(file, 'utf8');
    const offset = text.lastIndexOf('\n', text.indexOf(`"timestamp":"${stamp(200)}"`)) + 1;
    const distance = (source === 'claude' ? 32 : 8) * 1024 * 1024;
    for (const loadedFrom of [offset + distance - 1, offset, offset - 100]) {
      assert.equal(targetOutcome(await readTarget(source, file, { ...target, loadedFrom })), 'near');
    }
    const page = await targetPage(source, file, { ...target, loadedFrom: offset + distance });
    assert.equal(page.turns.at(-1)?.startedAt, target.startedAt);
  });

  test(`a ${source} time search pauses at each halving and reads a long record once`, async () => {
    const long = 4 * 1024 * 1024;
    const file = targetSession(source, 60, (index, records) =>
      index === 30 ? [...records, { type: 'ignored', value: 'x'.repeat(long) }] : records,
    );
    let bytes = 0;
    let pauses = 0;
    const result = await readTarget(
      source,
      file,
      { startedAt: startOf(20), loadedFrom: 0 },
      {
        readRange: (name, start, length, revision) => {
          bytes += length;
          return readStableRange(name, start, length, revision);
        },
        pause: async () => {
          pauses++;
        },
        limits: { searchFirstBytes: 16 * 1024, searchSliceBytes: 256 * 1024 },
      },
    );
    assert.equal(targetOutcome(result), 'near');
    assert.ok(bytes > long / 2 && bytes < long * 1.5, `the search requested ${bytes} bytes`);
    assert.equal(result.kind === 'miss' && result.recoveryBytes, bytes);
    // Every halving of a small file finds its record in the first slice.
    const small = targetSession(source);
    pauses = 0;
    const slices = { searchFirstBytes: 64 * 1024, searchSliceBytes: 64 * 1024 };
    const near = { startedAt: startOf(20), loadedFrom: 0 };
    await readTarget(source, small, near, {
      pause: async () => {
        pauses++;
      },
      limits: slices,
    });
    const halvings = Math.ceil(Math.log2(fs.statSync(small).size / TARGET_LIMITS.rangeBytes));
    assert.ok(halvings > 3 && pauses >= halvings - 1, `${pauses} pauses in ${halvings} halvings`);
  });

  test(`a ${source} target read goes on through growth at every step, and an abort at every step ends it`, async () => {
    const target = { startedAt: startOf(20) };
    // Counts the steps of a read, and runs `act` between two of them.
    const readWith = async (file: string, wanted: HistoryTarget, act: (step: number) => void, signal?: AbortSignal) => {
      let steps = 0;
      const held: unknown[] = [];
      const result = await readTarget(source, file, wanted, {
        signal,
        heldRevision: (revision) => held.push(revision),
        pause: async () => act(steps++),
      });
      return { result, steps, held };
    };
    const file = targetSession(source);
    const before = await readWith(file, target, () => {});
    assert.equal(before.result.kind, 'page');
    assert.ok(before.steps > 10, `the read took ${before.steps} steps`);
    const body = fs.readFileSync(file);
    const growth = JSON.stringify({ type: 'ignored', timestamp: stamp(900) }) + '\n';
    for (let step = 0; step < before.steps; step++) {
      fs.writeFileSync(file, body);
      const { result, held } = await readWith(file, target, (at) => {
        if (at === step) fs.appendFileSync(file, growth);
      });
      assert.equal(targetOutcome(result), 'page', `growth at step ${step} of ${before.steps}`);
      assert.deepStrictEqual(result.page?.turns, before.result.page?.turns);
      assert.equal(held.length, 1);
      const controller = new AbortController();
      const aborted = await readWith(file, target, (at) => at === step && controller.abort(), controller.signal);
      assert.equal(aborted.result.kind, 'cancelled', `an abort at step ${step}`);
      assert.equal(aborted.steps, step + 1);
    }
    // The end of the file settles turn 55 only while the read holds no later revision.
    let grew = 0;
    for (let step = 0, steps = 1; step < steps; step++) {
      fs.writeFileSync(file, body);
      const read = await readWith(file, { startedAt: startOf(55) }, (at) => {
        if (at === step) fs.appendFileSync(file, growth);
      });
      steps = read.steps;
      assert.ok(read.result.kind === 'page', `growth at step ${step} of ${steps}`);
      const seen = (read.held[0] as { size: number }).size > body.length;
      if (seen) grew++;
      assert.equal(read.result.settledBy, seen ? null : 'end', `growth at step ${step} of ${steps}`);
    }
    assert.ok(grew > 5, `${grew} reads held the growth`);
    const loadedFrom = fs.statSync(file).size;
    for (const [wanted, reason] of [
      [{ startedAt: startOf(20) + 1 }, 'absent'],
      [{ ...target, loadedFrom }, 'near'],
    ] as const) {
      fs.writeFileSync(file, body);
      const { result, held } = await readWith(file, wanted, (at) => {
        if (at === 1) fs.appendFileSync(file, growth);
      });
      assert.equal(targetOutcome(result), reason);
      assert.deepStrictEqual(held, [revisionOf(fs.statSync(file, { bigint: true }))], 'a miss names its revision');
    }
  });

  test(`a ${source} target in the middle of a 40 MiB file requests few bytes`, async () => {
    const evidence = (index: number): TargetRecord =>
      source === 'claude'
        ? {
            type: 'attachment',
            timestamp: stamp(index * 10),
            attachment: { type: 'model', identity: { modelId: 'claude-opus-5' } },
          }
        : {
            type: 'event_msg',
            timestamp: stamp(index * 10),
            payload: {
              type: 'thread_settings_applied',
              thread_settings: { model: 'gpt-5.6-sol', model_provider_id: 'openai', service_tier: 'priority' },
            },
          };
    const file = targetSession(
      source,
      400,
      (index, records) => (index % 5 === 0 ? [evidence(index), ...records] : records),
      100 * 1024,
    );
    assert.ok(fs.statSync(file).size > 39 * 1024 * 1024);
    let bytes = 0;
    const readRange: NonNullable<TargetOptions['readRange']> = (name, start, length, revision) => {
      bytes += length;
      return readStableRange(name, start, length, revision);
    };
    const run = source === 'claude' ? readClaudeHistoryTargetAsync : readCodexHistoryTargetAsync;
    const result = await run(file, 'sess', { startedAt: startOf(200) }, { readRange, evidenceReadRange: readRange });
    assert.equal(result.kind, 'page');
    assert.equal(result.page?.turns.at(-1)?.startedAt, startOf(200));
    const allowed = (source === 'claude' ? 16 : 8) * 1024 * 1024;
    assert.ok(bytes < allowed, `the read requested ${bytes} bytes`);
    assert.ok((result.page?.recoveryBytes ?? 0) > 1024 * 1024, 'the search bytes are not counted');
  });

  test(`a long record after the twelfth later prompt costs a ${source} target read one page read for each end`, async () => {
    const long = 256 * 1024;
    const ignored = (second: number, bytes: number) => ({
      type: 'ignored',
      timestamp: stamp(second),
      value: 'x'.repeat(bytes),
    });
    // Turn 29 counts as a start and is no turn of its own: a Claude prompt without a reply, or a Codex turn with the ID of
    // the turn before it. So the window that ends before the long record holds one turn too few.
    let before: TargetRecord[] = [];
    const file = targetSession(source, 60, (index, records) => {
      if (index === 28) before = records;
      if (index === 29) return source === 'claude' ? records.slice(0, 1) : before;
      return index === 32 ? [records[0], ignored(325, long), ...records.slice(1)] : records;
    });
    assert.equal((await pagesInOrder(source, file)).turns.length, 59);
    const longStart = lineStartAt(file, 325);
    for (const [windowBytes, outcome] of [
      [long * 2, 'page'],
      [long / 2, 'limit'],
    ] as const) {
      const ends: number[] = [];
      const readRange: NonNullable<TargetOptions['readRange']> = (name, start, length, revision) => {
        ends.push(start + length);
        return readStableRange(name, start, length, revision);
      };
      const result = await readTarget(source, file, { startedAt: startOf(20) }, { readRange, limits: { windowBytes } });
      assert.equal(targetOutcome(result), outcome);
      // Only a page read ends where the long record starts.
      const pageReads = ends.filter((end) => end === longStart).length;
      assert.equal(pageReads, 1, `${pageReads} page reads end before the long record`);
    }
  });

  test(`many records with the time of a later turn cost a ${source} target read no more page reads`, async () => {
    const repeats = Array.from({ length: 63 }, () => ({ type: 'ignored', timestamp: stamp(310) }));
    const file = targetSession(source, 60, (index, records) =>
      index === 30
        ? [...records, ...repeats]
        : index === 32
          ? [{ ...records[0], timestamp: stamp(310) }, ...records.slice(1)]
          : records,
    );
    let bytes = 0;
    const readRange: NonNullable<TargetOptions['readRange']> = (name, start, length, revision) => {
      bytes += length;
      return readStableRange(name, start, length, revision);
    };
    await targetPage(source, file, { startedAt: startOf(20) }, { readRange });
    const limit = 3 * fs.statSync(file).size;
    assert.ok(bytes < limit, `the read requested ${bytes} bytes, past ${limit}`);
  });

  test(`a ${source} target keeps its page and its prompt when the clock falls back after it`, async () => {
    // Turns 20 and 21 share a start, and the next nine turns start earlier.
    const file = targetSession(source, 60, (index, records) =>
      index >= 21 && index <= 30
        ? [{ ...records[0], timestamp: stamp(index === 21 ? 200 : 100 + index) }, ...records.slice(1)]
        : records,
    );
    const { turns } = await pagesInOrder(source, file);
    for (const index of [19, 20]) {
      const page = await targetPage(source, file, { startedAt: startOf(20), promptId: turns[index].promptId });
      assert.deepStrictEqual(page.turns.at(-1), turns[index]);
    }
  });

  test(`records of 1 MiB before and after a ${source} target keep its page`, async () => {
    const large = (index: number, timed: boolean): TargetRecord => ({
      type: 'ignored',
      ...(timed ? { timestamp: stamp(index * 10 + 5) } : {}),
      value: 'x'.repeat(1024 * 1024),
    });
    for (const timed of [true, false]) {
      const file = targetSession(source, 60, (index, records) =>
        index === 29 || index === 31 ? [...records, large(index, timed)] : records,
      );
      const { turns } = await pagesInOrder(source, file);
      for (const index of [29, 30, 31, 32]) {
        const page = await targetPage(source, file, { startedAt: startOf(index) });
        assert.deepStrictEqual(page.turns.at(-1), turns[index - 1]);
      }
    }
  });
}

test('a Claude target read skips repeated records and accepts record times that fall back', async () => {
  const named = new Map<number, TargetRecord[]>();
  const copies = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, at) => named.get(from + at)!).flat();
  // The first run of copies holds the middle of the file, and the second one holds turns that follow turn 21.
  const runs = new Map([
    [30, [2, 20]],
    [31, [22, 24]],
    [57, [18, 28]],
  ]);
  const repeated = targetSession('claude', 60, (index, records) => {
    named.set(
      index,
      records.map((record, at) => ({ ...record, uuid: `record-${index}-${at}` })),
    );
    const run = runs.get(index);
    return [...named.get(index)!, ...(run ? copies(run[0], run[1]) : [])];
  });
  // The first answer of each turn is earlier than its prompt, and the last is later than the next prompt.
  const uneven = targetSession('claude', 60, (index, records) => [
    records[0],
    { ...records[1], timestamp: stamp(index * 10 - 3) },
    { ...records[2], timestamp: stamp(index * 10 + 11) },
  ]);
  for (const file of [repeated, uneven]) {
    const { turns } = await pagesInOrder('claude', file);
    assert.equal(turns.length, 60);
    for (const [index, turn] of turns.entries()) {
      const page = await targetPage('claude', file, { startedAt: turn.startedAt });
      assert.deepStrictEqual(
        page.turns,
        turns.slice(Math.max(0, index + 1 - page.turns.length), index + 1),
        `turn ${index + 1}`,
      );
    }
  }
});

// `/cost`, its answer, and a prompt queued behind it at `queuedAt`, which starts the turn.
const queuedBehindCommand = (index: number, queuedAt: string): TargetRecord[] => [
  {
    type: 'user',
    uuid: `command-${index}`,
    promptId: `c${index}`,
    timestamp: stamp(index * 10),
    message: { role: 'user', content: '<command-name>/cost</command-name>' },
  },
  {
    type: 'system',
    subtype: 'local_command',
    parentUuid: `command-${index}`,
    timestamp: stamp(index * 10),
    content: '<local-command-stdout>Total cost</local-command-stdout>',
  },
  {
    type: 'attachment',
    timestamp: stamp(index * 10 + 0.5),
    attachment: {
      type: 'queued_command',
      timestamp: queuedAt,
      commandMode: 'prompt',
      origin: { kind: 'human' },
      prompt: [{ type: 'text', text: `Queued request ${index}` }],
    },
  },
];

test('a Claude target read moves its start past prompts that start no turn of their own', async () => {
  // Turns 20, 29 and 45 to 57 hold a prompt without a reply. Turns 30 and 31 open with a prompt queued behind a command,
  // whose answer gives prompt 29 a turn of its own.
  const file = targetSession('claude', 60, (index, records) =>
    index === 20 || index === 29 || (index >= 45 && index <= 57)
      ? records.slice(0, 1)
      : index === 30 || index === 31
        ? [...queuedBehindCommand(index, stamp(index * 10 + 0.2)), ...records.slice(1)]
        : records,
  );
  const { turns } = await pagesInOrder('claude', file);
  assert.equal(turns.length, 46);
  assert.equal(turns.filter((turn) => turn.prompt.startsWith('Queued request')).length, 2);
  const limit = 6 * fs.statSync(file).size;
  for (const [index, turn] of turns.entries()) {
    let bytes = 0;
    const page = await targetPage(
      'claude',
      file,
      { startedAt: turn.startedAt, promptId: turn.promptId },
      {
        readRange: (name, start, length, revision) => {
          bytes += length;
          return readStableRange(name, start, length, revision);
        },
      },
    );
    assert.deepStrictEqual(
      page.turns,
      turns.slice(Math.max(0, index + 1 - page.turns.length), index + 1),
      `turn ${index + 1}`,
    );
    assert.ok(bytes < limit, `turn ${index + 1} requested ${bytes} bytes`);
  }
});

const noticeRecord = (second: number): TargetRecord => ({
  type: 'attachment',
  timestamp: stamp(second),
  attachment: {
    type: 'queued_command',
    timestamp: stamp(second),
    commandMode: 'task-notification',
    prompt:
      '<task-notification><task-id>child-bg4</task-id><tool-use-id>bg4</tool-use-id><status>completed</status></task-notification>' +
      '<subagent_tokens>204311</subagent_tokens><tool_uses>31</tool_uses><duration_ms>512000</duration_ms>',
  },
});

test('a Claude target read holds each record before the eleventh later turn', async () => {
  // Turn 31 opens with a prompt queued behind `/cost`. The notice stands before `/cost`, or after its answer.
  for (const [queuedAt, beforeCommand] of [
    [304, true],
    [309, false],
  ] as const) {
    const file = targetSession('claude', 60, (index, records) => {
      if (index === 20) {
        const input = { description: 'Trace the submit path', subagent_type: 'Explore' };
        const message = {
          role: 'assistant',
          id: 'launch',
          model: 'claude-opus-5',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'bg4', name: 'Agent', input }],
        };
        return [records[0], { type: 'assistant', timestamp: stamp(200.5), message }, ...records.slice(1)];
      }
      if (index !== 31) return records;
      const queued = queuedBehindCommand(31, stamp(queuedAt));
      const opening = beforeCommand
        ? [noticeRecord(305), ...queued]
        : [...queued.slice(0, 2), noticeRecord(310.2), ...queued.slice(2)];
      return [...opening, ...records.slice(1)];
    });
    const { turns } = await pagesInOrder('claude', file);
    assert.equal(turns[30].startedAt, Date.parse(stamp(queuedAt)));
    const page = await targetPage('claude', file, { startedAt: startOf(20) });
    const agent = page.turns.at(-1)?.agents[0];
    assert.equal(agent?.status, 'completed');
    assert.equal(agent?.tokens, 204311);
    assert.equal(agent?.toolUses, 31);
    assert.equal(agent?.durationMs, 512000);
    assert.deepStrictEqual(page.turns.at(-1), turns[19]);
  }
});

test('a target read at the end of a growing file leaves a later subagent result and a later usage record out', async () => {
  const launch: TargetRecord = {
    type: 'assistant',
    timestamp: stamp(200.5),
    message: {
      role: 'assistant',
      id: 'launch',
      model: 'claude-opus-5',
      stop_reason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: 'bg4',
          name: 'Agent',
          input: { description: 'Trace the submit path', subagent_type: 'Explore' },
        },
      ],
    },
  };
  const claude = targetSession(
    'claude',
    60,
    (index, records) =>
      index === 20
        ? [records[0], launch, ...records.slice(1)]
        : index === 23
          ? [...records, noticeRecord(235)]
          : records,
    6000,
  );
  // The compaction of turn 20 takes over the request that its token count names. The late record names a second request
  // of turn 20 with the same usage.
  const usage = { input_tokens: 1000, output_tokens: 84, total_tokens: 1084 };
  let turnId: unknown;
  const codex = targetSession(
    'codex',
    60,
    (index, records) => {
      if (index === 20) {
        turnId = records[0].payload?.turn_id;
        const info = { last_token_usage: usage, total_token_usage: usage, model_context_window: 258400 };
        return [
          ...records.slice(0, -1),
          { type: 'event_msg', timestamp: stamp(203), payload: { type: 'token_count', info } },
          {
            type: 'compacted',
            timestamp: stamp(203),
            payload: {
              message: '',
              replacement_history: [],
              latest_token_usage_record: { response_id: 'compaction', usage },
            },
          },
          ...records.slice(-1),
        ];
      }
      const payload = {
        thread_id: '01a032c9-1a92-7931-845c-723117d24dbe',
        turn_id: turnId,
        response_id: 'late',
        usage,
      };
      return index === 23 ? [...records, { type: 'token_usage_record', timestamp: stamp(235), payload }] : records;
    },
    6000,
  );
  const target = { startedAt: startOf(20) };
  // The early read starts on a file that ends before turn 23, and the other records arrive during it.
  const read = async (source: 'claude' | 'codex', file: string, early: boolean) => {
    const body = fs.readFileSync(file);
    let rest = early ? body.subarray(lineStartAt(file, 230)) : null;
    if (rest) fs.writeFileSync(file, body.subarray(0, -rest.length));
    const page = await targetPage(source, file, target, {
      pause: async () => {
        if (rest) fs.appendFileSync(file, rest);
        rest = null;
      },
    });
    return { settledBy: page.settledBy, turn: page.turns.at(-1)! };
  };
  const early = await read('claude', claude, true);
  assert.equal(early.turn.agents[0]?.status, 'running');
  assert.equal(early.settledBy, null);
  const late = await read('claude', claude, false);
  assert.equal(late.turn.agents[0]?.status, 'completed');
  assert.equal(late.settledBy, 'turns');
  const before = await read('codex', codex, true);
  assert.equal(before.turn.usage.output, 0);
  assert.equal(before.settledBy, null);
  const after = await read('codex', codex, false);
  assert.equal(after.turn.usage.output, 84);
  assert.equal(after.settledBy, 'turns');
});

test('a Claude target read looks past 16 MiB for 10 complete later turns', async () => {
  const large = { type: 'ignored', value: 'x'.repeat(2 * 1024 * 1024) };
  const file = targetSession('claude', 40, (index, records) =>
    index > 20 && index < 34 ? [...records.slice(0, -1), large, ...records.slice(-1)] : records,
  );
  const { turns } = await pagesInOrder('claude', file);
  const result = await readClaudeHistoryTargetAsync(file, 'sess', { startedAt: startOf(20) });
  if (result.kind !== 'page') throw new Error(targetOutcome(result));
  const { page, settledBy } = result;
  assert.equal(settledBy, 'turns');
  assert.ok(page.turns.length > 1);
  assert.deepStrictEqual(page.turns, turns.slice(20 - page.turns.length, 20));
});

test('a Codex target read counts no start of a turn without work whose records cross slices', async () => {
  // Every third turn only compacts the session, so no page holds it.
  const file = targetSession('codex', 60, (index, records) => {
    if (index % 3) return records;
    const [compacted] = compactionRecords('codex', index * 10 + 2);
    const message = 'x'.repeat(2 * TARGET_LIMITS.windowSliceBytes);
    return [records[0], { ...compacted, payload: { ...compacted.payload, message } }, completion(index * 10 + 3)];
  });
  const { turns } = await pagesInOrder('codex', file);
  assert.equal(turns.length, 40);
  const { result, bytes } = await countedTarget('codex', file, { startedAt: startOf(20) });
  if (result.kind !== 'page') throw new Error(targetOutcome(result));
  // A second page read goes through most of the file again.
  assert.ok(bytes < 1.5 * fs.statSync(file).size, `${bytes} bytes`);
  assert.equal(result.settledBy, 'turns');
  assert.deepStrictEqual(result.page.turns.at(-1), turns[13]);
});

test('a Claude target read uses each complete turn inside its byte limit', async () => {
  const file = targetSession('claude', 60, (index, records) =>
    index === 31 ? [...queuedBehindCommand(31, stamp(304)), ...records.slice(1)] : records,
  );
  // The window reads one byte before the target, and ends with the line break after the reply of turn 31.
  const windowBytes = lineStartAt(file, 320) - lineStartAt(file, 200) + 1;
  const target = { startedAt: startOf(20) };
  const page = await targetPage('claude', file, target, { limits: { windowBytes } });
  assert.equal(page.turns.at(-1)?.startedAt, target.startedAt);
  assert.equal(
    targetOutcome(await readTarget('claude', file, target, { limits: { windowBytes: windowBytes - 1 } })),
    'limit',
  );
});

test('a Claude target miss names the newest revision that its page read held', async () => {
  // A prompt without a reply joins the next turn, so the window holds too few turns for its count. The byte limit ends
  // the search before the page read, so no later read of the search sees the growth.
  const file = targetSession('claude', 60, (index, records) => (index % 2 ? records.slice(0, 1) : records));
  const body = fs.readFileSync(file);
  const run = async (growAt: number) => {
    let steps = 0;
    let held: unknown;
    const result = await readTarget(
      'claude',
      file,
      { startedAt: startOf(20) },
      {
        chunkBytes: 1024,
        limits: { windowBytes: 8 * 1024 },
        heldRevision: (revision) => (held = revision),
        pause: async () => {
          if (steps++ === growAt) fs.appendFileSync(file, JSON.stringify({ type: 'ignored' }) + '\n');
        },
      },
    );
    assert.equal(targetOutcome(result), 'limit');
    return { steps, held };
  };
  const { steps } = await run(-1);
  const { held } = await run(steps - 3);
  assert.ok(fs.statSync(file).size > body.length, 'the file did not grow');
  assert.deepStrictEqual(held, revisionOf(fs.statSync(file, { bigint: true })));
});

test('a Claude target read takes no time from a queue record or from inside a message', async () => {
  const file = targetSession('claude', 60, (index, records) => [
    { type: 'queue-operation', timestamp: stamp(5000), operation: 'dequeue' },
    { type: 'user', isMeta: true, message: { role: 'user', content: [], timestamp: stamp(5000) } },
    ...records,
    { type: 'last-prompt', lastPrompt: 'x'.repeat(600), sessionId: 'sess' },
  ]);
  for (const index of [1, 15, 30, 45, 60]) {
    const page = await targetPage('claude', file, { startedAt: startOf(index) });
    assert.equal(page.turns.at(-1)?.startedAt, startOf(index));
  }
});

test('a Codex target is the newest turn when the context of a later turn stands before it', async () => {
  let context: TargetRecord | undefined;
  targetSession('codex', 60, (index, records) => {
    if (index === 31) context = records.find(({ type }) => type === 'turn_context');
    return records;
  });
  const file = targetSession('codex', 60, (index, records) => {
    if (index === 29) return [...records, { ...context!, timestamp: stamp(299) }];
    return index === 31 ? records.filter(({ type }) => type !== 'turn_context') : records;
  });
  const { turns } = await pagesInOrder('codex', file);
  for (const [limits, older] of [
    [{}, 10],
    [{ pageBytes: 1 }, 0],
  ] as const) {
    const page = await targetPage('codex', file, { startedAt: startOf(30) }, { limits });
    assert.deepStrictEqual(page.turns, turns.slice(29 - older, 30));
    assert.deepStrictEqual(page.ownedRange, {
      start: lineStartAt(file, (30 - older) * 10),
      end: lineStartAt(file, 310) - 1,
    });
  }
  // The count misses a turn that a later prompt replaced after its answer, so the newest turns of its page leave out
  // the target, and the early contexts of later turns still start before it.
  const replaced = (index: number, second: number): TargetRecord[] => [
    {
      type: 'response_item',
      timestamp: stamp(second),
      payload: {
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        content: [{ type: 'output_text', text: `Answer ${index}` }],
      },
    },
    { type: 'event_msg', timestamp: stamp(second + 1), payload: { type: 'turn_aborted', reason: 'replaced' } },
  ];
  const early: TargetRecord[] = [];
  const isContext = ({ type }: TargetRecord) => type === 'turn_context';
  targetSession('codex', 60, (index, records) => {
    if (index > 30 && index < 35) early.push({ ...records.find(isContext)!, timestamp: stamp(299) });
    return records;
  });
  const undercounted = targetSession('codex', 60, (index, records) => {
    if (index === 29) return [...records, ...early];
    if (index > 30 && index < 35) return records.filter((record) => !isContext(record));
    return index > 34 && index < 38 ? [...records.slice(0, 2), ...replaced(index, index * 10 + 2)] : records;
  });
  const drawn = (await pagesInOrder('codex', undercounted)).turns;
  assert.equal(drawn.length, 60);
  assert.ok(codexTurnStartsIn(fs.readFileSync(undercounted, 'utf8').split('\n'), null).length < 60);
  const page = await targetPage('codex', undercounted, { startedAt: startOf(30) }, { limits: { pageBytes: 1 } });
  assert.deepStrictEqual(page.turns, drawn.slice(29, 30));
});

test('a Codex target page finds the service tier that the first settings record names', async () => {
  const file = targetSession('codex', 60, (index, records) => {
    const usage = { input_tokens: 1000 + index, output_tokens: 100, total_tokens: 1100 + index };
    const counted: TargetRecord = {
      timestamp: stamp(index * 10 + 3),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { last_token_usage: usage, total_token_usage: usage, model_context_window: 258400 },
      },
    };
    const settings: TargetRecord = {
      timestamp: stamp(1),
      type: 'event_msg',
      payload: {
        type: 'thread_settings_applied',
        thread_settings: { model: 'gpt-5.6-sol', model_provider_id: 'openai', service_tier: 'priority' },
      },
    };
    return [...(index === 1 ? [settings] : []), ...records.slice(0, -1), counted, ...records.slice(-1)];
  });
  const { turns } = await pagesInOrder('codex', file);
  const page = await targetPage('codex', file, { startedAt: startOf(40) });
  assert.ok(page.ownedRange.start > 0, 'the page holds the settings record');
  assert.deepStrictEqual(
    page.turns.map((turn) => turn.usageParts?.map((part) => part.serviceTier)),
    page.turns.map(() => ['priority']),
  );
  assert.deepStrictEqual(page.turns, turns.slice(40 - page.turns.length, 40));
});

// Each line is one turn that starts at its own number.
test('a target read checks the bytes at its start and does not depend on the count of turns', async () => {
  const file = path.join(transcriptDir(), 'numbered.jsonl');
  const line = (time: number, fill = 'x') => JSON.stringify({ time, fill: fill.repeat(300) }) + '\n';
  const body = Array.from({ length: 60 }, (_, index) => line(1000 + index)).join('');
  const timeOf = (text: string) => (text ? (JSON.parse(text) as { time: number }).time : null);
  const adapterOf = (act: () => void = () => {}): SemanticSourceAdapter<null> => ({
    source: 'codex',
    // Runs after the search and before the page read.
    initialState: () => {
      act();
      return null;
    },
    accepts: (record) => record.text.length > 0,
    parse: (records) => ({
      turns: records.map((record) => ({
        turn: { ...turn(), startedAt: timeOf(record.text)! },
        start: record.start,
        end: record.end,
      })),
      compactions: [],
      openRange: null,
      adapterState: null,
    }),
  });
  const read = (act: () => void, counted = (records: number) => records, limits: TargetOptions['limits'] = {}) => {
    fs.writeFileSync(file, body);
    return readSemanticHistoryTargetAsync(
      file,
      'sess',
      () => adapterOf(act),
      {
        recordTime: (record) => timeOf(record.text),
        countStarts: (records) => counted(records.length),
        nearBytes: 0,
      },
      { startedAt: 1020 },
      { limits: { ...TARGET_LIMITS, ...limits }, chunkBytes: 1024 },
    );
  };
  const page = await read(() => {});
  assert.deepStrictEqual(
    page.page?.turns.map((entry) => entry.startedAt),
    Array.from({ length: 11 }, (_, index) => 1010 + index),
  );
  assert.equal(targetOutcome(await read(() => fs.appendFileSync(file, line(1060)))), 'page');
  const rewritten = body.replace(line(1040), line(1040, 'y'));
  assert.equal(targetOutcome(await read(() => fs.writeFileSync(file, rewritten + line(1060)))), 'stale');
  assert.deepStrictEqual(
    await read(() => fs.truncateSync(file, body.length - 1)),
    { kind: 'stale', page: null, openRange: null },
    'a shorter file kept the read, or its answer refused a cursor that the caller never sent',
  );
  // A full window with the target and 11 later turns keeps its page when the count misses one start.
  for (const [missed, outcome] of [
    [1, 'page'],
    [2, 'limit'],
  ] as const) {
    let left = missed;
    const counted = (records: number) => {
      const found = Math.max(0, records - left);
      left -= records - found;
      return found;
    };
    const windowBytes = 12 * line(1000).length + 1;
    assert.equal(targetOutcome(await read(() => {}, counted, { windowBytes })), outcome, `${missed} missed`);
  }
  // A high count returns at most 10 older turns. A low one still returns the target.
  for (const [counted, returned] of [
    [(records: number) => records * 2, 11],
    [() => 0, 1],
  ] as const) {
    const { page: other } = await read(() => {}, counted);
    assert.deepStrictEqual(
      other?.turns.map((entry) => entry.startedAt),
      Array.from({ length: returned }, (_, index) => 1021 - returned + index),
    );
    assert.equal(other?.ownedRange.end, page.page?.ownedRange.end);
    assert.equal(other?.nextOlderCursor?.pageEnd, other?.ownedRange.start, 'the cursor left out a turn of the scan');
    const rest = readSemanticHistoryPage(
      file,
      'sess',
      adapterOf(),
      other!.nextOlderCursor as SourceHistoryCursor<null>,
      {
        targetTurns: 100,
      },
    );
    assert.deepStrictEqual(
      rest.page?.turns.map((entry) => entry.startedAt),
      Array.from({ length: 21 - returned }, (_, index) => 1000 + index),
    );
    assert.equal(rest.page?.nextOlderCursor, null);
  }
  // The host accepts growth while a far read runs. The next read compares the bytes that the returned cursor holds, and a
  // cursor without bytes moves to the accepted size.
  const { page: target } = await read(() => {});
  const first = target!.nextOlderCursor as SourceHistoryCursor<null>;
  assert.ok(first.firstBytes?.bytes.length);
  const bare = { ...first, end: first.pageEnd, heldRecords: [], firstBytes: undefined };
  const cut = first.pageEnd - 100;
  const partial = { ...bare, end: cut, fragment: Buffer.from(body.slice(cut, first.pageEnd)) };
  for (const [cursor, rewritten] of [
    [first, false],
    [first, true],
    [partial, false],
    [partial, true],
    [bare, false],
  ] as const) {
    fs.writeFileSync(file, (rewritten ? body.replaceAll('x', 'y') : body) + line(1060));
    const { size, mtimeMs } = fs.statSync(file);
    const answer = { ...target!, cursor };
    const none = { turns: [], compactions: [] };
    const jumped = admitFarPage(held<typeof first>({ size, mtimeMs }), answer, none, 1, 200);
    const older = afterFarPage(jumped, { ...answer, kind: 'page', openRange: null }, none, 200).history;
    for (const { far } of [jumped, older]) {
      const next = readSemanticHistoryPage(file, 'sess', adapterOf(), far!.cursor, { targetTurns: 2 });
      assert.deepStrictEqual(
        next.kind === 'stale' ? next.reason : next.page?.turns.map((entry) => entry.startedAt),
        rewritten ? 'content' : [1008, 1009],
      );
    }
  }
  // The older turns are those that fit in the page budget, and a count of zero does not stop the read.
  const lineBytes = Buffer.byteLength(line(1020));
  for (const [pageBytes, older] of [
    [lineBytes / 2, 0],
    [lineBytes * 3.5, 3],
    [lineBytes * 50, 10],
  ]) {
    const { page: other } = await read(() => {}, undefined, { pageBytes });
    assert.deepStrictEqual(
      other?.turns.map((entry) => entry.startedAt),
      Array.from({ length: older + 1 }, (_, index) => 1020 - older + index),
    );
  }
  const uncounted = await read(
    () => {},
    () => 0,
    { pageBytes: 1 },
  );
  // A count of zero repeats the page read with twice the turns until it reaches the target.
  assert.deepStrictEqual(
    uncounted.page?.turns.map((entry) => entry.startedAt),
    [1020],
  );
  assert.deepStrictEqual(uncounted.page?.ownedRange, { start: 20 * lineBytes, end: 21 * lineBytes });
  assert.equal(targetOutcome(await read(() => fs.rmSync(file))), 'missing');
});

// History pages use the backward adapter rather than the tail's forward reducer.
// The adapter reads a background subagent's completion attachment from the transcript.
// Completion updates the subagent's status and identifies its child session.
// The child identity makes its usage available for the launching turn's total.
// Both attachment and launch must survive page boundaries.
test('a paged turn reads a background agent that reported back as an attachment', async () => {
  const file = path.join(transcriptDir(), 'sess.jsonl');
  const body = 8 * 1024;
  const lines: string[] = [
    JSON.stringify({
      type: 'user',
      promptId: 'p1',
      timestamp: stamp(10),
      message: { role: 'user', content: [{ type: 'text', text: 'trace the submit path in the background' }] },
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: stamp(11),
      message: {
        role: 'assistant',
        id: 'launch-1',
        model: 'claude-opus-5',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: 'bg4',
            name: 'Agent',
            input: { description: 'Trace webview submit render path', subagent_type: 'Explore' },
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      timestamp: stamp(12),
      message: {
        role: 'assistant',
        id: 'answer-1',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'x'.repeat(body) }],
        usage: { input_tokens: 20, output_tokens: 10 },
      },
    }),
  ];
  for (let index = 2; index <= 4; index++) {
    const second = index * 100;
    lines.push(
      JSON.stringify({
        type: 'user',
        promptId: `p${index}`,
        timestamp: stamp(second),
        message: { role: 'user', content: [{ type: 'text', text: `Generated request ${index}` }] },
      }),
    );
    lines.push(
      JSON.stringify({
        type: 'assistant',
        timestamp: stamp(second + 2),
        message: {
          role: 'assistant',
          id: `answer-${index}`,
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'x'.repeat(body) }],
          usage: { input_tokens: 20, output_tokens: 10 },
        },
      }),
    );
    // The completion attachment belongs to a later turn than its launch.
    // A typed prompt separates their pages.
    // An attachment beside its launch is handled by the page's forward reducer.
    // Separating them exercises the backward adapter's child-status update.
    if (index === 2) {
      lines.push(
        JSON.stringify({
          type: 'attachment',
          timestamp: stamp(second + 5),
          attachment: {
            type: 'queued_command',
            timestamp: stamp(second + 5),
            commandMode: 'task-notification',
            prompt:
              '<task-notification><task-id>child-bg4</task-id><tool-use-id>bg4</tool-use-id><status>completed</status></task-notification>' +
              '<subagent_tokens>204311</subagent_tokens><tool_uses>31</tool_uses><duration_ms>512000</duration_ms>',
          },
        }),
      );
    }
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`);

  const sessionId = 'sess';
  const size = fs.statSync(file).size;
  const tail = readSession(file, sessionId, { maxTurns: 2, tailBytes: Math.floor(size / 3) });
  assert.ok(
    tail.turns.every((entry) => entry.agents.length === 0),
    'the tail already holds the launch, so paging proves nothing here',
  );

  let cursor: ClaudeHistoryCursor | null = null;
  let launch: Turn | undefined;
  let launchPage: readonly Turn[] = [];
  for (let page = 0; page < 8 && !launch; page++) {
    const result = await readClaudeHistoryPageAsync(file, sessionId, cursor, { targetTurns: 1 });
    assert.equal(result.kind, 'page', 'the backward reader refused a page');
    if (result.kind !== 'page') {
      break;
    }
    launch = result.page.turns.find((entry) => entry.agents.length > 0);
    if (launch) {
      launchPage = result.page.turns;
    }
    cursor = result.page.nextOlderCursor;
    if (!cursor) {
      break;
    }
  }
  assert.ok(launch, 'the paged session never produced the turn that launched the agent');
  assert.deepEqual(
    launchPage.map((entry) => entry.startedAt),
    [Date.parse(stamp(10))],
    'the notice reached the page that holds its launch, so the forward reducer answered it and the backward path was never asked',
  );
  assert.equal(launch.agents[0].status, 'completed', 'the paged row kept the status its launch wrote');
  assert.equal(launch.agents[0].id, 'child-bg4', 'the paged row never learned the child id');
  assert.equal(launch.agents[0].tokens, 204311);
  assert.equal(launch.agents[0].toolUses, 31);
  assert.equal(launch.agents[0].durationMs, 512000);
});

type ClaudeRecords = (second: number) => object[];

function claudeUser(text: string, second: number) {
  return {
    type: 'user',
    uuid: `user-${second}`,
    promptId: `p${second}`,
    timestamp: stamp(second),
    message: { role: 'user', content: text },
  };
}

function claudeReply(text: string, second: number, finished = true) {
  return {
    type: 'assistant',
    timestamp: stamp(second),
    message: {
      id: `reply-${second}`,
      role: 'assistant',
      model: 'claude-opus-5',
      ...(finished ? { stop_reason: 'end_turn' } : {}),
      content: [{ type: 'text', text }],
      usage: { input_tokens: 20, output_tokens: 10 },
    },
  };
}

function claudeQueued(text: string, second: number) {
  return {
    type: 'attachment',
    timestamp: stamp(second),
    attachment: {
      type: 'queued_command',
      timestamp: stamp(second),
      commandMode: 'prompt',
      origin: { kind: 'human' },
      prompt: [{ type: 'text', text }],
    },
  };
}

const answeredTurn =
  (name: string): ClaudeRecords =>
  (second) => [claudeUser(`ask ${name}`, second), claudeReply(`reply ${name}`, second + 1)];

// A prompt without a reply, a command that the CLI answers, and a queued prompt. `between` follows the answer.
function unansweredGroup(
  name: string,
  {
    command = '/cost',
    queuedAfter = false,
    replied = true,
    finished = true,
    between = () => [],
  }: {
    command?: '/cost' | '/compact';
    queuedAfter?: boolean;
    replied?: boolean;
    finished?: boolean;
    between?: ClaudeRecords;
  } = {},
): ClaudeRecords {
  return (second) => {
    const typed = claudeUser(command === '/compact' ? command : `<command-name>${command}</command-name>`, second + 1);
    const answer =
      command === '/compact'
        ? claudeBoundary(second + 3, { trigger: 'manual', preTokens: 10000, postTokens: 2000, durationMs: 4000 })
        : {
            type: 'system',
            subtype: 'local_command',
            parentUuid: typed.uuid,
            timestamp: stamp(second + 3),
            content: '<local-command-stdout>Total cost</local-command-stdout>',
          };
    const queued = claudeQueued(`queued ${name}`, second + (queuedAfter ? 6 : 2));
    return [
      claudeUser(`lost ${name}`, second),
      typed,
      ...(queuedAfter ? [answer, ...between(second + 4), queued] : [queued, answer, ...between(second + 4)]),
      ...(replied ? [claudeReply(`did ${name}`, second + 7, finished)] : []),
    ];
  };
}

function writeClaudeParts(parts: readonly ClaudeRecords[]): string {
  const file = path.join(transcriptDir(), 'sess.jsonl');
  const records = parts.flatMap((part, index) => part((index + 1) * 10));
  fs.writeFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
  return file;
}

const promptsOf = (turns: readonly Turn[]) => turns.map((entry) => entry.prompt);

async function claudePages(file: string, targetTurns: number) {
  const pages: Extract<Awaited<ReturnType<typeof readClaudeHistoryPageAsync>>, { kind: 'page' }>[] = [];
  let cursor: ClaudeHistoryCursor | null = null;
  do {
    const result = await readClaudeHistoryPageAsync(file, 'sess', cursor, { targetTurns });
    assert.equal(result.kind, 'page');
    if (result.kind !== 'page') break;
    pages.unshift(result);
    cursor = result.page.nextOlderCursor;
  } while (cursor);
  return pages;
}

// Reads the session at every page size, and returns the turns that one whole page holds.
async function sameTurnsAtEveryPageSize(file: string): Promise<Turn[]> {
  const whole = (await claudePages(file, 1000)).flatMap(({ page }) => page.turns);
  for (let targetTurns = 1; targetTurns <= whole.length; targetTurns++) {
    const paged = (await claudePages(file, targetTurns)).flatMap(({ page }) => page.turns);
    assert.deepStrictEqual(paged, whole, `${targetTurns} turns per page`);
  }
  return whole;
}

const claudeSummary = (second: number) => ({
  type: 'user',
  isCompactSummary: true,
  timestamp: stamp(second),
  message: { role: 'user', content: `summary ${second}` },
});

const claudeBoundary = (second: number, compactMetadata: object) => ({
  type: 'system',
  subtype: 'compact_boundary',
  timestamp: stamp(second),
  compactMetadata,
});

for (const [name, options, card] of [
  ['before the answer of /cost', {}, 'queued a'],
  ['after the answer of /cost', { queuedAfter: true }, 'queued a'],
  ['after the boundary of /compact', { command: '/compact', queuedAfter: true }, '/compact'],
] as const) {
  test(`older pages keep an unanswered prompt when another prompt is queued ${name}`, async () => {
    const file = writeClaudeParts([
      answeredTurn('one'),
      answeredTurn('two'),
      unansweredGroup('a', options),
      answeredTurn('three'),
      answeredTurn('four'),
    ]);
    const prompts = ['ask one', 'ask two', 'lost a', card, 'ask three', 'ask four'];
    assert.deepEqual(promptsOf(await sameTurnsAtEveryPageSize(file)), prompts);
  });
}

test('a manual compaction after an unanswered prompt gives no figures to a compaction of an older page', async () => {
  // The manual boundary at second 23 is six seconds after the automatic one.
  const file = writeClaudeParts([
    (second) => [
      claudeUser('ask one', second),
      claudeReply('part one', second + 1, false),
      claudeBoundary(second + 7, { trigger: 'auto', preTokens: 150000, postTokens: 9000 }),
      claudeSummary(second + 7),
      claudeReply('reply one', second + 8),
    ],
    unansweredGroup('a', { command: '/compact', queuedAfter: true, between: (second) => [claudeSummary(second)] }),
    answeredTurn('two'),
    answeredTurn('three'),
  ]);
  // The page of three turns cuts right after the lost prompt, so the oldest page holds the first compaction.
  for (const targetTurns of [1, 3]) {
    const pages = await claudePages(file, targetTurns);
    assert.deepEqual(promptsOf(pages.flatMap(({ page }) => page.turns)), [
      'ask one',
      'lost a',
      '/compact',
      'ask two',
      'ask three',
    ]);
    assert.deepEqual(
      pages.flatMap(({ page }) =>
        page.compactions.map((entry) => [entry.trigger, entry.contextBefore, entry.contextAfter, entry.durationMs]),
      ),
      [
        ['auto', 150000, 9000, 0],
        ['manual', 10000, 2000, 4000],
      ],
    );
  }
});

test('older pages count each turn after a task notice once when a prompt before it is unanswered', async () => {
  const file = writeClaudeParts([
    answeredTurn('one'),
    answeredTurn('two'),
    unansweredGroup('a'),
    (second) => [
      claudeUser('ask three', second),
      {
        type: 'attachment',
        timestamp: stamp(second + 1),
        attachment: {
          type: 'queued_command',
          commandMode: 'task-notification',
          prompt:
            '<task-notification><task-id>child</task-id><tool-use-id>launch</tool-use-id>' +
            '<status>completed</status></task-notification>',
        },
      },
      claudeReply('reply three', second + 2),
    ],
  ]);
  const remaining = (await claudePages(file, 1)).map(({ page }) =>
    page.nextOlderCursor?.adapterState.terminalChildren.map((notice) => notice.turnsRemaining),
  );
  assert.deepEqual(remaining, [undefined, [397], [398], [399], [400]]);
});

test('an export page holds a lost prompt whose settling records leave less than one read under the page limit', async () => {
  const limits = { sliceBytes: 8192, recordBytes: 32768, turnBytes: 65536, pageBytes: 3 * 65536 };
  const text = (name: string) => `${name} `.padEnd(31500, 'text ');
  const padding = { type: 'progress', data: 'ignored' };
  const file = writeClaudeParts([
    (second) => [claudeUser('ask one', second), claudeReply(text('reply one'), second + 1)],
    (second) => [claudeUser(text('ask two'), second), claudeReply(text('reply two'), second + 1)],
    (second) => {
      const [, command, answer] = unansweredGroup('a', { queuedAfter: true })(second);
      return [
        claudeUser(text('lost early'), second - 1),
        claudeUser(text('lost late'), second),
        command,
        answer,
        padding,
        claudeQueued(text('queued early'), second + 5),
        claudeQueued(text('queued late'), second + 6),
        claudeReply('did a', second + 7),
      ];
    },
    (second) => [claudeUser('ask three', second), claudeReply('reply three '.repeat(500), second + 1)],
  ]);
  const read = (cursor: ClaudeHistoryCursor | null) =>
    readClaudeHistoryPageAsync(file, 'sess', cursor, { exportLimits: limits });
  const content = fs.readFileSync(file);
  const start = content.lastIndexOf('\n', content.indexOf('ask two')) + 1;
  const needed = content.indexOf('did a') - start;
  // Full reads from the end of the file pass the page limit before they hold the turn before the lost prompt.
  const fullReads = Math.ceil((content.length - start) / limits.sliceBytes) * limits.sliceBytes;
  const passed = needed + fullReads - (content.length - start);
  assert.ok(needed < limits.pageBytes && passed > limits.pageBytes, `${needed} ${passed}`);
  const prompts: string[] = [];
  let cursor: ClaudeHistoryCursor | null = null;
  do {
    const result: Awaited<ReturnType<typeof read>> = await read(cursor);
    assert.equal(result.kind, 'page');
    if (result.kind !== 'page') break;
    prompts.unshift(...result.page.turns.map((entry) => entry.prompt.slice(0, 10)));
    cursor = result.page.nextOlderCursor;
    assert.ok(!cursor?.heldRecords.some((held) => held.start > cursor!.pageEnd && held.text.includes('ignored')));
  } while (cursor);
  assert.deepEqual(prompts, ['ask one', 'ask two te', 'lost early', 'queued ear', 'ask three']);
});

test('older pages keep the unanswered prompts of two command groups in a row', async () => {
  const file = writeClaudeParts([answeredTurn('one'), unansweredGroup('a'), unansweredGroup('b'), answeredTurn('two')]);
  const prompts = ['ask one', 'lost a', 'queued a', 'lost b', 'queued b', 'ask two'];
  assert.deepEqual(promptsOf(await sameTurnsAtEveryPageSize(file)), prompts);
});

test('the oldest page ends where the next turn starts when an unanswered prompt opens the file', async () => {
  for (const finished of [true, false]) {
    const file = writeClaudeParts([unansweredGroup('a', { finished }), answeredTurn('one')]);
    assert.deepEqual(promptsOf(await sameTurnsAtEveryPageSize(file)), ['lost a', 'queued a', 'ask one']);
    const [oldest] = await claudePages(file, 1);
    assert.deepEqual(promptsOf(oldest.page.turns), ['lost a']);
    assert.equal(oldest.page.nextOlderCursor, null);
    const pageEnd = fs.readFileSync(file).indexOf('\n') + 1;
    assert.deepEqual(oldest.page.ownedRange, { start: 0, end: pageEnd });
    // A finished next turn leaves no open range.
    assert.equal(oldest.openRange?.start, finished ? undefined : pageEnd);
  }
});

test('an older page joins an unanswered prompt that lies before the read of the newer page', async () => {
  const file = writeClaudeParts([
    answeredTurn('one'),
    (second) => [
      claudeUser('lost early', second),
      ...Array.from({ length: 36 }, () => ({ type: 'progress', data: 'x'.repeat(256 * 1024) })),
    ],
    unansweredGroup('a'),
    answeredTurn('two'),
    answeredTurn('three'),
  ]);
  const newer = await readClaudeHistoryPageAsync(file, 'sess', null, { targetTurns: 3 });
  assert.equal(newer.kind, 'page');
  const early = fs.readFileSync(file).indexOf('lost early');
  assert.ok(newer.page!.nextOlderCursor!.end > early, 'the newer page read the earlier prompt');
  const prompts = ['ask one', 'lost early\n\nlost a', 'queued a', 'ask two', 'ask three'];
  assert.deepEqual(promptsOf(await sameTurnsAtEveryPageSize(file)), prompts);
});

test('an older page takes the stop time of its last turn from the records after a command answer', async () => {
  const processEnd: ClaudeRecords = (second) => [claudeCostState({}, Date.parse(stamp(second)) - 1, 'sess')];
  const time = (second: number) => Date.parse(stamp(second));
  for (const [options, stoppedAt] of [
    [{}, undefined],
    [{ replied: false }, time(20)],
    [{ queuedAfter: true, between: processEnd }, time(24)],
  ] as const) {
    const file = writeClaudeParts([answeredTurn('one'), unansweredGroup('a', options), answeredTurn('two')]);
    const last = 'replied' in options ? ['queued a\n\nask two'] : ['queued a', 'ask two'];
    const whole = await sameTurnsAtEveryPageSize(file);
    assert.deepEqual(promptsOf(whole), ['ask one', 'lost a', ...last]);
    assert.equal(whole[1].processEndedAt, stoppedAt);
  }
  // The turn before the command has a reply.
  const answered: ClaudeRecords = (second) => [
    ...answeredTurn('answered')(second),
    ...unansweredGroup('a', { queuedAfter: true, between: processEnd })(second).slice(1),
  ];
  const whole = await sameTurnsAtEveryPageSize(writeClaudeParts([answeredTurn('one'), answered, answeredTurn('two')]));
  assert.deepEqual(promptsOf(whole), ['ask one', 'ask answered', 'queued a', 'ask two']);
  assert.equal(whole[1].processEndedAt, time(24));
});

test('Codex capture reuses older evidence bytes across semantic pages within the raw page allowance', async () => {
  const file = path.join(tempDir('capture-evidence-reads-'), 'capture.jsonl');
  const record = (type: string, payload: object) =>
    JSON.stringify({ type, timestamp: '2026-09-29T12:00:00Z', payload });
  const rows = [record('session_meta', { id: 'capture', cwd: '/project' })];
  const ids = Array.from({ length: 96 }, (_value, index) => `turn-${index}`);
  for (const id of ids)
    rows.push(
      record('event_msg', { type: 'task_started', turn_id: id }),
      record('event_msg', { type: 'user_message', message: id }),
      record('event_msg', { type: 'task_complete', turn_id: id, last_agent_message: 'answer '.repeat(100) }),
    );
  fs.writeFileSync(file, rows.join('\n') + '\n');
  const size = fs.statSync(file).size;
  const readRange = (source: string, start: number, length: number) => {
    const fd = fs.openSync(source, 'r');
    try {
      const bytes = Buffer.alloc(length);
      assert.equal(fs.readSync(fd, bytes, 0, length, start), length);
      physicalBytes += length;
      return bytes;
    } finally {
      fs.closeSync(fd);
    }
  };
  let physicalBytes = 0;
  let cursor: CodexHistoryCursor | null = null;
  const found: string[] = [];
  do {
    const result = await readCodexHistoryPageAsync(file, 'capture', cursor, {
      exportLimits: EXPORT_LIMITS,
      chunkBytes: Math.ceil(size * 0.72),
      readRange,
    });
    assert.equal(result.kind, 'page');
    if (result.kind !== 'page') break;
    found.push(...result.page.turns.map((turn) => turn.promptId));
    cursor = result.page.nextOlderCursor;
    if (cursor) {
      const retained = (cursor.exportRanges ?? []).reduce((bytes, range) => bytes + range.bytes.length, 0);
      const held = cursor.heldRecords.reduce((bytes, record) => bytes + record.end - record.start + 1, 0);
      assert.ok(retained + held + cursor.fragment.length <= EXPORT_LIMITS.pageBytes);
    }
  } while (cursor);
  assert.deepEqual(found, ids.slice().reverse());
  assert.equal(physicalBytes, size);
});

test('Codex capture shares the raw page allowance with growing unfinished fragments', async () => {
  const file = path.join(tempDir('capture-fragment-budget-'), 'capture.jsonl');
  const limits = {
    ...EXPORT_LIMITS,
    sliceBytes: 4 * 1024,
    recordBytes: 128 * 1024,
    turnBytes: 256 * 1024,
    pageBytes: 768 * 1024,
  };
  const record = (type: string, payload: object) =>
    JSON.stringify({ type, timestamp: '2026-09-29T12:00:00Z', payload });
  const rows = [record('session_meta', { id: 'capture', cwd: '/project' })];
  for (let index = 0; index < 7; index++) rows.push(record('ignored', { padding: 'x'.repeat(112 * 1024) }));
  const ids = Array.from({ length: 96 }, (_value, index) => `turn-${index}`);
  for (const id of ids)
    rows.push(
      record('event_msg', { type: 'task_started', turn_id: id }),
      record('event_msg', { type: 'user_message', message: id }),
      record('event_msg', { type: 'task_complete', turn_id: id, last_agent_message: 'answer '.repeat(100) }),
    );
  fs.writeFileSync(file, rows.join('\n') + '\n');
  let cursor: CodexHistoryCursor | null = null;
  const found: string[] = [];
  let fragments = 0;
  let reachedPageLimit = false;
  do {
    let result: Awaited<ReturnType<typeof readCodexHistoryPageAsync>>;
    try {
      result = await readCodexHistoryPageAsync(file, 'capture', cursor, { exportLimits: limits });
    } catch (error) {
      assert.ok(error instanceof ExportLimitError && error.boundary === 'page');
      reachedPageLimit = true;
      break;
    }
    assert.equal(result.kind, 'page');
    if (result.kind !== 'page') break;
    found.push(...result.page.turns.map((turn) => turn.promptId));
    cursor = result.page.nextOlderCursor;
    if (cursor) {
      if (cursor.fragment.length) fragments++;
      const retained = (cursor.exportRanges ?? []).reduce((bytes, range) => bytes + range.bytes.length, 0);
      const held = cursor.heldRecords.reduce((bytes, record) => bytes + record.end - record.start + 1, 0);
      assert.ok(
        retained + held + cursor.fragment.length <= limits.pageBytes,
        `cursor retains ${retained + held + cursor.fragment.length} bytes against ${limits.pageBytes}`,
      );
    }
  } while (cursor);
  assert.ok(found.length > 0);
  assert.deepEqual(found, ids.slice(-found.length).reverse());
  assert.ok(fragments > 0);
  assert.equal(reachedPageLimit, true);
});

const zstdCompress = (zlib as { zstdCompressSync?: (input: Buffer, options?: object) => Buffer }).zstdCompressSync;

// A 70 MiB Codex rollout whose newest turn holds 8 MiB, so the window reads past its tail to find that turn's start.
function largeCodexRollout(): Buffer {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const output = 'o'.repeat(60 * 1024);
  const lines = [
    JSON.stringify({
      timestamp: at(0),
      type: 'session_meta',
      payload: { id: 'large', cwd: 'c:\\large', model_provider: 'openai' },
    }),
  ];
  const turn = (index: number, outputs: number) => {
    const turnId = `turn-${index}`;
    lines.push(
      JSON.stringify({
        timestamp: at(index * 10),
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: turnId },
      }),
      JSON.stringify({
        timestamp: at(index * 10 + 1),
        type: 'turn_context',
        payload: { turn_id: turnId, model: 'gpt-5.6-sol' },
      }),
      JSON.stringify({
        timestamp: at(index * 10 + 2),
        type: 'event_msg',
        payload: { type: 'user_message', message: `request ${index}` },
      }),
    );
    for (let call = 0; call < outputs; call++)
      lines.push(
        JSON.stringify({
          timestamp: at(index * 10 + 3),
          type: 'response_item',
          payload: {
            type: 'custom_tool_call_output',
            call_id: `call-${index}-${call}`,
            output: [{ type: 'input_text', text: output }],
          },
        }),
      );
    lines.push(
      JSON.stringify({
        timestamp: at(index * 10 + 4),
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: turnId },
      }),
    );
  };
  for (let index = 1; index <= 270; index++) turn(index, 4);
  turn(271, 8 * 17);
  return Buffer.from(lines.join('\n') + '\n');
}

test.skipIf(!zstdCompress)(
  'a compressed rollout reads the window and every page of its plain copy',
  async () => {
    const body = largeCodexRollout();
    assert.ok(body.length > 70 * 1024 * 1024, 'the fixture is smaller than 70 MiB');
    const directory = transcriptDir();
    const plain = path.join(directory, 'rollout-large.jsonl');
    fs.writeFileSync(plain, body);
    const contentSize = (zlib.constants as { ZSTD_c_contentSizeFlag?: number }).ZSTD_c_contentSizeFlag!;
    const variants = {
      'with a decoded length': zstdCompress!(body),
      'without a decoded length': zstdCompress!(body, { params: { [contentSize]: 0 } }),
    };
    const window = async (
      file: string,
      work: Parameters<typeof readCodexSessionIncrementalAsync>[4],
      tail: typeof tailOf,
    ) => {
      const options = { maxTurns: 40, tailBytes: 4 * 1024 * 1024 };
      const first = await readCodexSessionIncrementalAsync(file, 'large', undefined, options, work);
      assert.equal(
        first.read?.turns.length,
        0,
        'the newest turn fit in the tail, so the window never searched for its start',
      );
      const cursor = tail(file, options.tailBytes, true).cursor!;
      const found = await discoverCodexNewestTurn(file, cursor, undefined, {
        readRange: work?.readRange,
        agentPath: work?.opening?.()?.agentPath,
      });
      assert.equal(found.kind, 'found');
      const bytes = found.kind === 'found' ? found.readBytes : 0;
      const read = await readCodexSessionIncrementalAsync(
        file,
        'large',
        undefined,
        { ...options, tailBytes: bytes },
        work,
      );
      return { readBytes: bytes, read: read.read };
    };
    const pages = async (file: string, options: Parameters<typeof readCodexHistoryPageAsync>[3]) => {
      const all: unknown[] = [];
      let cursor: CodexHistoryCursor | null = null;
      do {
        const result = await readCodexHistoryPageAsync(file, 'large', cursor, { targetTurns: 20, ...options });
        assert.equal(result.kind, 'page');
        if (result.kind !== 'page') break;
        all.push({
          turns: result.page.turns,
          compactions: result.page.compactions,
          ownedRange: result.page.ownedRange,
        });
        cursor = result.page.nextOlderCursor;
      } while (cursor && all.length < 40);
      return all;
    };
    const plainWindow = await window(plain, {}, tailOf);
    assert.equal(plainWindow.read?.turns.length, 1);
    const plainPages = await pages(plain, {});
    assert.ok(plainPages.length >= 13, `the plain copy gave ${plainPages.length} pages`);
    for (const [name, bytes] of Object.entries(variants)) {
      const file = path.join(directory, `rollout-large-${name.replace(/ /g, '-')}.jsonl.zst`);
      fs.writeFileSync(file, bytes);
      const decoded = await decodeCompressedRollout(file);
      assert.equal(decoded.kind, 'body', `${name}: the body did not decode`);
      if (decoded.kind !== 'body') continue;
      assert.equal(decoded.body.length, body.length, name);
      assert.equal(decoded.body.complete, true, name);
      const source = compressedByteSource(decoded.body);
      const opening = () => openingRecordOf(source.opening());
      const work = { revision: source.revision, readRange: source.readRange, opening };
      const compressedWindow = await window(file, work, (_file, tail, keep) => source.tail(tail, keep));
      assert.deepEqual(compressedWindow, plainWindow, `${name}: the window differs from the plain copy`);
      const compressedPages = await pages(file, { ...work, evidenceReadRange: source.readRange });
      assert.equal(compressedPages.length, plainPages.length, `${name}: the page count differs`);
      compressedPages.forEach((page, index) =>
        assert.deepEqual(page, plainPages[index], `${name}: page ${index} differs`),
      );
    }
  },
  120_000,
);

test.skipIf(!zstdCompress)('a compressed rollout finds a service tier before its window and its page', async () => {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const record = (second: number, type: string, payload: object) =>
    JSON.stringify({ timestamp: at(second), type, payload }) + '\n';
  const turn = (index: number) => {
    const turnId = `turn-${index}`;
    const usage = { input_tokens: 1000 + index, output_tokens: 100, total_tokens: 1100 + index };
    return (
      record(index * 10, 'event_msg', { type: 'task_started', turn_id: turnId }) +
      record(index * 10 + 1, 'turn_context', { turn_id: turnId, model: 'gpt-5.6-sol' }) +
      record(index * 10 + 2, 'event_msg', { type: 'user_message', message: `request ${index}` }) +
      record(index * 10 + 3, 'event_msg', {
        type: 'token_count',
        info: { last_token_usage: usage, total_token_usage: usage, model_context_window: 258400 },
      }) +
      record(index * 10 + 4, 'event_msg', { type: 'task_complete', turn_id: turnId })
    );
  };
  const body = Buffer.from(
    record(0, 'session_meta', { id: 'tier', cwd: 'c:\\tier', model_provider: 'openai' }) +
      record(1, 'event_msg', {
        type: 'thread_settings_applied',
        thread_settings: { model: 'gpt-5.6-sol', model_provider_id: 'openai', service_tier: 'priority' },
      }) +
      Array.from({ length: 12 }, (_value, index) => turn(index + 1)).join(''),
  );
  const file = path.join(transcriptDir(), 'rollout-tier.jsonl.zst');
  fs.writeFileSync(file, zstdCompress!(body));
  const decoded = await decodeCompressedRollout(file);
  assert.equal(decoded.kind, 'body');
  if (decoded.kind !== 'body') return;
  const source = compressedByteSource(decoded.body);
  const work = {
    revision: source.revision,
    readRange: source.readRange,
    opening: () => openingRecordOf(source.opening()),
  };
  const tailBytes = Buffer.byteLength(turn(11) + turn(12)) + 5;
  const window = await readCodexSessionIncrementalAsync(file, 'tier', undefined, { tailBytes }, work);
  const page = await readCodexHistoryPageAsync(file, 'tier', null, {
    ...work,
    evidenceReadRange: source.readRange,
    targetTurns: 2,
    chunkBytes: 700,
  });
  for (const read of [window.read, page.page]) {
    assert.deepEqual(
      read?.turns.map((entry) => [entry.promptId, entry.usageParts?.map((part) => part.serviceTier)]),
      [
        ['turn-11', ['priority']],
        ['turn-12', ['priority']],
      ],
    );
  }
});

test('a history record that startSessionHistory creates is dropped by a window for another path', () => {
  const held = startSessionHistory({ sessionId: 'sess', size: 10, mtimeMs: 1, file: 'rollout-a.jsonl.zst' }, 1);
  assert.equal(historyOfOtherPath(held, 'rollout-a.jsonl'), true, 'a window for another path kept the pages');
  assert.equal(historyOfOtherPath(held, 'rollout-a.jsonl.zst'), false, 'a window for the same path dropped the pages');
});

test('a changed body hash drops the loaded pages, and an equal one keeps them', () => {
  const revision = { size: 10, mtimeMs: 1, dev: 1, ino: 1 };
  const result = (bodyHash?: string): ProgressiveResult => ({
    generation: 1,
    revision,
    value: {
      kind: 'window',
      read: { turns: [], compactions: [], readBytes: 0, turnLimitReached: false },
      checkpoint: { bodyHash } as unknown as ProgressiveCheckpoint,
      reset: false,
      appendFrom: null,
      readBytes: 0,
      retainedBytes: 0,
      checkpointBytes: 0,
      agentKey: '',
      structuralKey: '',
    },
  });
  assert.equal(preservesLoadedHistory(revision, result('a'), 'a'), true);
  assert.equal(preservesLoadedHistory(revision, result('b'), 'a'), false, 'a new body hash kept the pages');
  assert.equal(preservesLoadedHistory(revision, result(), 'a'), false, 'a plain window kept compressed pages');
  assert.equal(preservesLoadedHistory(revision, result('a')), false, 'a compressed window kept plain pages');
  assert.equal(preservesLoadedHistory(revision, result()), true);
});
