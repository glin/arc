import { test, vi } from 'vitest';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
  CacheExpiryScan,
  cacheExpiryExtraCost,
  classifyCacheExpiry,
  discoverClaudeSessionSpendSources,
  emptyCacheExpiryLedger,
  indexSpendFile,
  loadSpendLedger,
  publicProjectSpendPrice,
  requestCacheLifetime,
  saveSpendLedger,
  sessionCacheFactsBySession,
  spendDisplayRecord,
  type CacheExpiryCarry,
  type CacheExpiryFacts,
  type ProjectUsageBucket,
  type SpendFileIndex,
  type UsageEvent,
  type UsageReducerFactory,
} from './projectspend.ts';
import { createClaudeUsageLineReducer, readClaudeAgentSpend, type ClaudeUsageReducerState } from './transcript.ts';
import { createCodexUsageLineReducer, type CodexUsageReducerState } from './codex.ts';
import { RETAINED_COMPACTIONS } from './parserstate.ts';
import { createClaudeRepeatedFilter } from './clauderepeated.ts';
import { tempDir } from './temproot.ts';
import { sessionCacheExpiryStats } from './turncard.ts';
import { readSessionRequests } from './sessioncost.ts';
import { readClaudeHistoryPage } from './claudehistory.ts';
import { ChildCacheExpiryAttribution } from './childcacheexpiry.ts';
import { readSession } from './transcript.ts';
import { toCard, turnCacheExpiryWarning } from './turncard.ts';
import { turnKey } from './domain/read.ts';
import { codexLeadingCompactionRecords } from './turnfixtures';
import { cacheExpiryReturnCount, sessionCostProjection, sessionCostUsageOf } from './turncard';
import { turnCacheExpiryReturn } from './turncard';
import { readCodexSession } from './codex';

test('a leading billed compaction counts the cold return once before its delayed prompt', () => {
  for (const snapshotBeforeCompaction of [false, true]) {
    const { records, responseId } = codexLeadingCompactionRecords({ snapshotBeforeCompaction, duplicateBill: true });
    const record = indexed(
      records.map((row) => JSON.stringify(row)),
      createCodexUsageLineReducer,
    );
    assert.deepEqual(facts(record).counts, { '5m': 0, '30m': 1, '1h': 0 });
    assert.equal(facts(record).returns[0].requestKey, `codex-response:${responseId}`);
    assert.equal(
      record.lifetimeBuckets!.filter((item) => item.compactionUsage).reduce((sum, item) => sum + item.requests, 0),
      1,
    );
    const parts = record.lifetimeBuckets!.map((bucket) => sessionCostUsageOf({ bucket, role: 'main' }));
    const total = sessionCostProjection(parts, false).stats[0].dollars;
    const projection = sessionCostProjection(parts, false, { compactionCount: 1, expiry: facts(record) });
    assert.equal(projection.stats[0].dollars, total);
    assert.equal(facts(record).returns[0].request.compactionUsage, true);
    assert.ok(projection.stats[0].detailList!.notes!.some((note) => note.includes('overlap')));
    const rebuilt = indexSpendFile(
      { ...record, parserGeneration: 65, cacheExpiry: emptyCacheExpiryLedger() },
      record.file,
      'w',
      createCodexUsageLineReducer,
      BASE,
      stillClock,
    );
    assert.equal(rebuilt.rebuilt, true);
    assert.equal(facts(rebuilt.record).counts['30m'], 1);
  }
});

test('a leading compaction excludes changed effort through context and delayed settings', () => {
  const reference = indexed(
    codexLeadingCompactionRecords().records.map((row) => JSON.stringify(row)),
    createCodexUsageLineReducer,
  );
  const total = (record: SpendFileIndex) =>
    sessionCostProjection(
      record.lifetimeBuckets!.map((bucket) => sessionCostUsageOf({ bucket, role: 'main' })),
      false,
    ).stats[0].dollars;
  for (const identity of ['context', 'settings', 'delayed settings'] as const) {
    for (const effort of ['xhigh', 'high']) {
      const { records, turnId } = codexLeadingCompactionRecords({ duplicateBill: true });
      const context = records.find((row) => row.type === 'turn_context' && row.payload.turn_id === turnId)!;
      const settings = records.filter((row) => row.payload.type === 'thread_settings_applied').at(-1)!;
      context.payload.effort = effort;
      (settings.payload.thread_settings as Record<string, unknown>).reasoning_effort = effort;
      if (identity === 'context') {
        records.splice(records.indexOf(context), 1);
        records.splice(
          records.findIndex((row) => row.type === 'compacted'),
          0,
          context,
        );
        delete (settings.payload.thread_settings as Record<string, unknown>).reasoning_effort;
      } else if (identity === 'delayed settings') {
        records.splice(records.indexOf(settings), 1);
        records.splice(records.length - 1, 0, settings);
      }
      const lines = records.map((row) => JSON.stringify(row));
      const usage = createCodexUsageLineReducer();
      const compaction = records.findIndex((row) => row.type === 'compacted');
      for (const line of lines.slice(0, compaction)) usage.pushLine(line);
      const initial = usage
        .pushLine(lines[compaction])
        .find((event) => event.compactionUsage && (event.usage.requests ?? 1) > 0);
      assert.ok(initial);
      assert.equal(initial.effort, identity === 'context' ? effort : 'xhigh', `${identity}, initial effort`);
      const record = indexed(lines, createCodexUsageLineReducer);
      const label = `${identity}, ${effort}`;
      assert.equal(facts(record).counts['30m'], effort === 'high' ? 0 : 1, label);
      assert.equal(facts(record).excluded, effort === 'high' ? 1 : 0, label);
      assert.equal(total(record), total(reference), label);
      assert.equal(
        record.lifetimeBuckets!.reduce((sum, bucket) => sum + bucket.requests, 0),
        reference.lifetimeBuckets!.reduce((sum, bucket) => sum + bucket.requests, 0),
        label,
      );
      for (let seam = 1; seam < lines.length; seam++) {
        const folder = dir();
        const file = path.join(folder, 'source.jsonl');
        fs.writeFileSync(file, lines.slice(0, seam).join('\n') + '\n');
        fs.utimesSync(file, BASE / 1000, BASE / 1000);
        const first = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, BASE, stillClock).record;
        saveSpendLedger(folder, 'w', [first]);
        const restored = loadSpendLedger(folder, 'w').files[0];
        assert.ok(restored, `${label}, saved seam ${seam}`);
        fs.appendFileSync(file, lines.slice(seam).join('\n') + '\n');
        fs.utimesSync(file, BASE / 1000 + 1, BASE / 1000 + 1);
        const resumed = indexSpendFile(restored, file, 'w', createCodexUsageLineReducer, BASE + 1, stillClock).record;
        assert.deepEqual(resumed.cacheExpiry, record.cacheExpiry, `${label}, expiry seam ${seam}`);
        assert.deepEqual(resumed.lifetimeBuckets, record.lifetimeBuckets, `${label}, cost seam ${seam}`);
      }
    }
  }
});

test('a leading compaction preserves exact return evidence through append and ledger restoration', () => {
  const { records } = codexLeadingCompactionRecords({ duplicateBill: true, snapshotBeforeCompaction: true });
  const lines = records.map((row) => JSON.stringify(row));
  const expected = indexed(lines, createCodexUsageLineReducer);
  for (let seam = 1; seam < lines.length; seam++) {
    const folder = dir();
    const file = path.join(folder, 'source.jsonl');
    fs.writeFileSync(file, lines.slice(0, seam).join('\n') + '\n');
    fs.utimesSync(file, BASE / 1000, BASE / 1000);
    const first = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, BASE, stillClock).record;
    saveSpendLedger(folder, 'w', [first]);
    const restored = loadSpendLedger(folder, 'w').files[0];
    assert.ok(restored, `saved seam ${seam}`);
    fs.appendFileSync(file, lines.slice(seam).join('\n') + '\n');
    fs.utimesSync(file, BASE / 1000 + 1, BASE / 1000 + 1);
    const resumed = indexSpendFile(restored, file, 'w', createCodexUsageLineReducer, BASE + 1, stillClock).record;
    assert.deepEqual(resumed.cacheExpiry, expected.cacheExpiry, `ledger seam ${seam}`);
    assert.deepEqual(resumed.lifetimeBuckets, expected.lifetimeBuckets, `cost seam ${seam}`);
  }
});

test('a leading compaction without a prompt counts only its own verified session return', () => {
  const { records, turnId } = codexLeadingCompactionRecords({ prompt: false });
  const file = path.join(dir(), 'source.jsonl');
  fs.writeFileSync(file, records.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const record = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, BASE, stillClock).record;
  assert.equal(facts(record).counts['30m'], 1);
  assert.equal(facts(record).returns[0].visibleTurnId, `codex-turn:${turnId}`);
  const parsed = readSessionRequests(file, 'codex');
  assert.equal(parsed.filter((item) => item.compactionUsage).length, 1);
  const visible = readCodexSession(file, 'session').turns;
  assert.equal(visible.length, 1);
  assert.equal(turnCacheExpiryReturn(visible[0], facts(record).returns), null);
});

test('a delayed copied native turn withdraws its leading compaction return', () => {
  const { records, turnId } = codexLeadingCompactionRecords();
  const rows = [
    ...records,
    {
      type: 'turn_context',
      timestamp: '2026-10-30T03:20:00Z',
      payload: { turn_id: turnId, model: 'gpt-6.1-sol', current_date: '2026-10-28' },
    },
  ];
  const file = path.join(dir(), 'source.jsonl');
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const record = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, BASE, stillClock).record;
  assert.equal(facts(record).counts['30m'], 0);
  assert.equal(record.compactionCount, 0);
  assert.equal(readCodexSession(file, 'session').compactions.length, 0);
});

test('a warm leading compaction and an unresolved compaction bill add no expiry', () => {
  for (const mode of ['warm', 'unresolved'] as const) {
    const { records } = codexLeadingCompactionRecords({ gapMinutes: mode === 'warm' ? 10 : 364 });
    const lines = records.filter(
      (row) => mode !== 'unresolved' || (row.payload.type !== 'thread_settings_applied' && row.type !== 'turn_context'),
    );
    const record = indexed(
      lines.map((row) => JSON.stringify(row)),
      createCodexUsageLineReducer,
    );
    assert.equal(facts(record).counts['30m'], 0, mode);
  }
});

test('a leading compaction return revises late identity and retracts revoked ownership', () => {
  const { records } = codexLeadingCompactionRecords();
  const reducer = createCodexUsageLineReducer();
  const scan = new CacheExpiryScan();
  let billed: UsageEvent | undefined;
  const ordinary: UsageEvent[] = [];
  for (const row of records) {
    for (const event of reducer.pushLine(JSON.stringify(row))) {
      scan.push(event);
      if (!event.compactionUsage && (event.usage.requests ?? 1) > 0) ordinary.push(event);
      if (event.compactionUsage && !event.incomplete && (event.usage.requests ?? 1) > 0) billed = event;
    }
    for (const signal of reducer.takeCompactionSignals()) scan.signal(signal);
    scan.compactionCount(reducer.compactionCount());
  }
  assert.ok(billed);
  assert.ok(billed.requestKey);
  const delayed = new CacheExpiryScan();
  delayed.push(ordinary[0]);
  delayed.signal({ ordinal: 1, at: billed.timestamp, prefixTokens: null, preparatoryRequestKey: billed.requestKey });
  delayed.push(ordinary.at(-1)!);
  const restored = new CacheExpiryScan(structuredClone(delayed.ledger(reducer.recentCompactions())));
  restored.push(billed);
  assert.equal(restored.ledger(reducer.recentCompactions()).facts.counts['30m'], 1, 'identity after ordinary work');
  assert.equal(scan.ledger(reducer.recentCompactions()).facts.counts['30m'], 1);
  const removal = { ...billed, usage: { ...billed.usage, requests: -1 } };
  for (const changed of [
    { model: 'gpt-6-astra' },
    { provider: 'amazon-bedrock' },
    { serviceTier: 'standard' },
    { effort: 'high' },
  ]) {
    scan.push(removal);
    scan.push({ ...billed, ...changed });
    assert.equal(scan.ledger(reducer.recentCompactions()).facts.counts['30m'], 0, JSON.stringify(changed));
    assert.equal(scan.ledger(reducer.recentCompactions()).facts.excluded, 1);
    scan.push(billed);
    assert.equal(scan.ledger(reducer.recentCompactions()).facts.excluded, 0);
    assert.equal(scan.ledger(reducer.recentCompactions()).facts.counts['30m'], 1, JSON.stringify(changed));
  }
  scan.compactionCount(0);
  assert.equal(scan.ledger([]).facts.counts['30m'], 0);
  assert.equal(scan.ledger([]).facts.longestGapMs, null);
});

test('a cold opening request excludes a later cold compaction inside the same native turn', () => {
  const { records, turnId } = codexLeadingCompactionRecords();
  const started = records.findIndex((row) => row.payload.type === 'task_started' && row.payload.turn_id === turnId);
  const openingAt = Date.parse(records[started].timestamp) + 10;
  const context = records.find((row) => row.type === 'turn_context' && row.payload.turn_id === turnId)!;
  const settings = records.find((row) => row.payload.type === 'thread_settings_applied')!;
  const snapshot = records.find((row) => row.payload.type === 'token_count')!;
  const first = [
    { ...context, timestamp: new Date(openingAt).toISOString() },
    { ...settings, timestamp: new Date(openingAt + 1).toISOString() },
    {
      type: 'event_msg',
      timestamp: new Date(openingAt + 2).toISOString(),
      payload: { type: 'user_message', message: 'continue' },
    },
    { ...snapshot, timestamp: new Date(openingAt + 3).toISOString() },
  ];
  const later = records
    .slice(started + 1)
    .map((row) => ({ ...row, timestamp: new Date(Date.parse(row.timestamp) + 31 * MINUTE).toISOString() }));
  const rows = [...records.slice(0, started + 1), ...first, ...later];
  const file = path.join(dir(), 'source.jsonl');
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const record = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, BASE, stillClock).record;
  assert.equal(facts(record).counts['30m'], 1);
  assert.equal(facts(record).returns[0].request.compactionUsage, undefined);
  const parsed = readCodexSession(file, 'session');
  assert.equal(parsed.compactions[0].trigger, 'auto');
  assert.equal(parsed.compactions[0].preparesTurnId, undefined);
  assert.equal(turnCacheExpiryReturn(parsed.turns.at(-1)!, facts(record).returns), facts(record).returns[0]);
});

const dir = () => tempDir('cache-expiry-');

const MINUTE = 60_000;
const BASE = Date.parse('2026-09-01T09:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * MINUTE).toISOString();

// ## Claude records
//
// A prompt the reader typed, one billed response, and a compaction summary, each in the shape
// Claude Code writes it. Only the fields the usage reducer reads are filled.

const claudePrompt = (minutes: number, id: string) =>
  JSON.stringify({
    type: 'user',
    uuid: `u-${id}`,
    timestamp: at(minutes),
    message: { role: 'user', content: `prompt ${id}` },
  });

const claudeToolResult = (minutes: number, id: string) =>
  JSON.stringify({
    type: 'user',
    uuid: `r-${id}`,
    timestamp: at(minutes),
    toolUseResult: { stdout: 'ok' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'ok' }] },
  });

const claudeCompaction = (minutes: number, id: string) =>
  JSON.stringify({
    type: 'user',
    uuid: `c-${id}`,
    timestamp: at(minutes),
    isCompactSummary: true,
    message: { role: 'user', content: 'compacted summary' },
  });

interface ClaudeResponse {
  id: string;
  model?: string;
  input?: number;
  read?: number;
  write5m?: number;
  write1h?: number;
  unsplitWrite?: number;
  tier?: string;
  cost?: number;
}

const claudeResponse = (minutes: number, response: ClaudeResponse) =>
  JSON.stringify({
    type: 'assistant',
    uuid: `a-${response.id}`,
    timestamp: at(minutes),
    message: {
      id: response.id,
      model: response.model ?? 'claude-sonnet-5',
      usage: {
        input_tokens: response.input ?? 0,
        cache_read_input_tokens: response.read ?? 0,
        ...(response.unsplitWrite === undefined ? {} : { cache_creation_input_tokens: response.unsplitWrite }),
        ...(response.write5m || response.write1h
          ? {
              cache_creation: {
                ...(response.write5m ? { ephemeral_5m_input_tokens: response.write5m } : {}),
                ...(response.write1h ? { ephemeral_1h_input_tokens: response.write1h } : {}),
              },
            }
          : {}),
        output_tokens: 5,
        ...(response.tier ? { service_tier: response.tier } : {}),
        ...(response.cost === undefined ? {} : { cost_usd: response.cost }),
      },
    },
  });

// ## Codex records

const CODEX_COUNTS = {
  input_tokens: 0,
  cached_input_tokens: 0,
  cache_write_input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
};

const codexMeta = (provider = 'openai') =>
  JSON.stringify({
    timestamp: at(0),
    type: 'session_meta',
    payload: { session_id: 'codex-session', id: 'codex-session', cwd: 'c:\\repo', model_provider: provider },
  });

const codexTaskStarted = (minutes: number, turnId: string) =>
  JSON.stringify({
    timestamp: at(minutes),
    type: 'event_msg',
    payload: { type: 'task_started', turn_id: turnId, model_context_window: 272_000 },
  });

const codexTurnContext = (minutes: number, turnId: string, model: string, effort?: string) =>
  JSON.stringify({
    timestamp: at(minutes),
    type: 'turn_context',
    payload: { turn_id: turnId, cwd: 'c:\\repo', model, ...(effort ? { effort } : {}) },
  });

const codexTokens = (minutes: number, counts: Record<string, number>, total = counts) =>
  JSON.stringify({
    timestamp: at(minutes),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        model_context_window: 272_000,
        last_token_usage: { ...CODEX_COUNTS, ...counts },
        total_token_usage: { ...CODEX_COUNTS, ...total },
      },
    },
  });

const codexCompacted = (minutes: number) =>
  JSON.stringify({
    timestamp: at(minutes),
    type: 'compacted',
    payload: { type: 'compacted' },
  });

const codexSettings = (minutes: number, serviceTier: string) =>
  JSON.stringify({
    timestamp: at(minutes),
    type: 'thread_settings_applied',
    payload: { thread_settings: { service_tier: serviceTier } },
  });

const claudeReducer: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
const codexReducer: UsageReducerFactory<CodexUsageReducerState> = (state) => createCodexUsageLineReducer(state);

// A spend scan stops at a wall-clock deadline. This clock never advances, so a loaded machine cannot end a scan
// early, and only a byte budget ends a slice.
const stillClock = { now: () => 0 };

function indexed<State>(
  lines: readonly string[],
  makeReducer: UsageReducerFactory<State>,
  previous?: SpendFileIndex,
  budget = {},
): SpendFileIndex {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return indexSpendFile(previous, file, 'w', makeReducer, Date.now(), { ...stillClock, ...budget }).record;
}

function facts(record: SpendFileIndex): CacheExpiryFacts {
  assert.ok(record.cacheExpiry, 'the source recorded a derived cache-expiry ledger');
  return record.cacheExpiry.facts;
}

// A one-line reading of a source's cache-expiry answer, so a failure names the whole shape
// instead of one field of it.
function summary(record: SpendFileIndex): Record<string, unknown> {
  const result = facts(record);
  return {
    counts: result.counts,
    excluded: result.excluded,
    unavailable: result.unavailable,
    longestGapMs: result.longestGapMs,
    truncated: result.truncated,
  };
}

const NOTHING = {
  counts: { '5m': 0, '30m': 0, '1h': 0 },
  excluded: 0,
  unavailable: 0,
  longestGapMs: null,
  truncated: false,
};

// A new prompt after the cache lifetime records an idle return with cold input.

test('a 30-minute cache crossed by a 31-minute gap reports one exact return', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTaskStarted(33, 'turn-b'),
      codexTurnContext(33, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(33, { input_tokens: 6_000, total_tokens: 11_000 }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), {
    counts: { '5m': 0, '30m': 1, '1h': 0 },
    excluded: 0,
    unavailable: 0,
    longestGapMs: 31 * MINUTE,
    truncated: false,
  });
  const [returned] = facts(record).returns;
  assert.equal(returned.lifetime, '30m');
  assert.equal(returned.request.usage.input, 6_000);
});

test('a 30-minute cache crossed by only 29 minutes reports nothing at all', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTaskStarted(31, 'turn-b'),
      codexTurnContext(31, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(31, { input_tokens: 6_000, total_tokens: 11_000 }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), NOTHING);
});

test('a Claude 5-minute write and a Claude 1-hour write each report their own lifetime', () => {
  const short = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write5m: 4_000 }),
      claudePrompt(8, 'p2'),
      claudeResponse(8, { id: 'm2', input: 5_000, write5m: 1_000 }),
    ],
    claudeReducer,
  );
  assert.deepEqual(summary(short), {
    counts: { '5m': 1, '30m': 0, '1h': 0 },
    excluded: 0,
    unavailable: 0,
    longestGapMs: 7 * MINUTE,
    truncated: false,
  });

  const long = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudePrompt(62, 'p2'),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );
  assert.deepEqual(summary(long), {
    counts: { '5m': 0, '30m': 0, '1h': 1 },
    excluded: 0,
    unavailable: 0,
    longestGapMs: 61 * MINUTE,
    truncated: false,
  });
});

test('an automatic resume 15 minutes after an API error counts as a return to an expired cache', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write5m: 4_000 }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'e-1',
        timestamp: at(2),
        isApiErrorMessage: true,
        error: 'server_error',
        message: {
          model: '<synthetic>',
          role: 'assistant',
          content: [{ type: 'text', text: 'API Error: Unable to connect to API: SSL certificate has expired' }],
        },
      }),
      claudePrompt(17, 'resume'),
      claudeResponse(17, { id: 'm2', input: 100, write5m: 4_100 }),
    ],
    claudeReducer,
  );
  assert.deepEqual(summary(record), {
    counts: { '5m': 1, '30m': 0, '1h': 0 },
    excluded: 0,
    unavailable: 0,
    longestGapMs: 16 * MINUTE,
    truncated: false,
  });
});

test('a 1-hour cache returned to after 59 minutes reports nothing', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudePrompt(60, 'p2'),
      claudeResponse(60, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), NOTHING);
});

// ## What must never count
//
// These lifetime-crossing gaps do not represent idle returns to a new visible turn.

test('a long tool execution inside one visible turn is not an idle return', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudeToolResult(70, 'r1'),
      claudeResponse(75, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), NOTHING);
});

test('several requests inside one visible turn never compare against each other', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTokens(40, { input_tokens: 6_000, total_tokens: 11_000 }),
      codexTokens(90, { input_tokens: 7_000, total_tokens: 18_000 }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), NOTHING);
});

test('a compaction between the two requests is excluded, not counted as an idle return', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudeCompaction(30, 'c1'),
      claudePrompt(62, 'p2'),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, excluded: 1 });
});

test('a model change between the two requests is excluded', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', model: 'claude-sonnet-5', input: 100, write1h: 4_000 }),
      claudePrompt(62, 'p2'),
      claudeResponse(62, { id: 'm2', model: 'claude-opus-5', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, excluded: 1 });
});

test('a service-tier change between the two requests is excluded', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000, tier: 'standard' }),
      claudePrompt(62, 'p2'),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000, tier: 'priority' }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, excluded: 1 });
});

test('a provider change between the two requests is excluded', () => {
  const record = indexed(
    [
      codexMeta('openai'),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      JSON.stringify({
        timestamp: at(32),
        type: 'thread_settings_applied',
        payload: { thread_settings: { model_provider_id: 'amazon-bedrock' } },
      }),
      codexTaskStarted(33, 'turn-b'),
      codexTurnContext(33, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(33, { input_tokens: 6_000, total_tokens: 11_000 }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, excluded: 1 });
});

test('an unknown lifetime on the earlier request stays unavailable rather than zero', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      // A response that only read a cache names no lifetime, and no Claude price row carries
      // one either. The record cannot say when that cache would have expired.
      claudeResponse(1, { id: 'm1', input: 0, read: 4_000 }),
      claudePrompt(62, 'p2'),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, unavailable: 1 });
});

test('delayed Codex turn contexts keep their effort changes on the requests they release', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTurnContext(3, 'turn-a', 'gpt-5.6-sol', 'high'),
      codexTaskStarted(34, 'turn-b'),
      codexTokens(34, { input_tokens: 6_000, total_tokens: 11_000 }),
      codexTurnContext(35, 'turn-b', 'gpt-5.6-sol', 'xhigh'),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, excluded: 1 });
});

test('requests under no recorded prompt stay unavailable rather than counting as one turn', () => {
  // A transcript whose typed prompts sit outside the scanned bytes still bills requests. Two
  // requests with no visible turn are not evidence that they shared one.
  const record = indexed(
    [
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, unavailable: 1 });
});

test('a request whose usage the record does not carry stays unavailable', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTaskStarted(33, 'turn-b'),
      codexTurnContext(33, 'turn-b', 'gpt-5.6-sol'),
      JSON.stringify({
        timestamp: at(33),
        type: 'event_msg',
        payload: { type: 'token_count', info: { model_context_window: 272_000 } },
      }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, unavailable: 1 });
});

test('a fully warm return after the lifetime counts as nothing in every category', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTaskStarted(33, 'turn-b'),
      codexTurnContext(33, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(33, { input_tokens: 6_000, cached_input_tokens: 6_000, total_tokens: 11_000 }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), NOTHING);
});

test('a partly warm return keeps its own categories and attributes only its cold input', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTaskStarted(33, 'turn-b'),
      codexTurnContext(33, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(33, { input_tokens: 6_000, cached_input_tokens: 4_000, total_tokens: 11_000 }),
    ],
    codexReducer,
  );

  const result = facts(record);
  assert.deepEqual(result.counts, { '5m': 0, '30m': 1, '1h': 0 });
  const [returned] = result.returns;
  assert.equal(returned.request.usage.input, 2_000);
  assert.equal(returned.request.usage.cacheRead, 4_000, 'the observed warm half is retained');
});

// ## Recording the same request twice

test('a Claude response written as several records counts one return, not several', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudePrompt(62, 'p2'),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
      claudeResponse(63, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(summary(record), {
    counts: { '5m': 0, '30m': 0, '1h': 1 },
    excluded: 0,
    unavailable: 0,
    longestGapMs: 61 * MINUTE,
    truncated: false,
  });
});

test('a repeated Codex usage snapshot counts one return, not two', () => {
  const cold = { input_tokens: 6_000, total_tokens: 11_000 };
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexTaskStarted(33, 'turn-b'),
      codexTurnContext(33, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(33, cold),
      codexTokens(34, cold),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), {
    counts: { '5m': 0, '30m': 1, '1h': 0 },
    excluded: 0,
    unavailable: 0,
    longestGapMs: 31 * MINUTE,
    truncated: false,
  });
});

// ## Reading the same bytes in pieces

test('an incremental rescan gives the same answer as one whole scan', () => {
  const lines = [
    claudePrompt(0, 'p1'),
    claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
    claudePrompt(62, 'p2'),
    claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
    claudePrompt(130, 'p3'),
    claudeResponse(130, { id: 'm3', input: 7_000, write1h: 1_000 }),
  ];
  const whole = indexed(lines, claudeReducer);

  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  let previous: SpendFileIndex | undefined;
  for (let held = 1; held <= lines.length; held++) {
    fs.writeFileSync(file, `${lines.slice(0, held).join('\n')}\n`);
    previous = indexSpendFile(previous, file, 'w', claudeReducer, Date.now() + held, stillClock).record;
  }

  assert.deepEqual(summary(previous!), summary(whole));
  assert.deepEqual(
    previous!.cacheExpiry!.facts.returns.map((item) => item.gapMs),
    whole.cacheExpiry!.facts.returns.map((item) => item.gapMs),
  );
});

test('a byte-budgeted scan resumed across a line boundary gives the same answer', () => {
  const lines = [
    claudePrompt(0, 'p1'),
    claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
    claudePrompt(62, 'p2'),
    claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
  ];
  const whole = indexed(lines, claudeReducer);

  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  let record = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), { ...stillClock, maxBytes: 64 }).record;
  let guard = 0;
  while (record.complete === false && guard++ < 200) {
    record = indexSpendFile(record, file, 'w', claudeReducer, Date.now(), { ...stillClock, maxBytes: 64 }).record;
  }

  assert.equal(record.complete, true);
  assert.deepEqual(summary(record), summary(whole));
});

// Retained compaction usage and context facts.

test('a compaction retains its recorded time, both context sizes, and its later requests', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, read: 40_000, write1h: 4_000 }),
      claudeCompaction(10, 'c1'),
      claudePrompt(11, 'p2'),
      claudeResponse(11, { id: 'm2', input: 9_000, write1h: 1_000 }),
      claudeResponse(12, { id: 'm3', input: 200, read: 10_000 }),
    ],
    claudeReducer,
  );

  assert.deepEqual(record.cacheExpiry!.compactions, [
    {
      ordinal: 1,
      at: Date.parse(at(10)),
      trigger: null,
      contextBefore: 44_100,
      contextAfter: 10_000,
      requestsAfter: 2,
      firstRequestAfter: record.cacheExpiry!.compactions[0].firstRequestAfter,
      // A Claude compaction summary bills no request of its own.
      requestUsage: null,
      requestModel: null,
      requestProvider: null,
      requestServiceTier: null,
      requestContextWindow: null,
    },
  ]);
  assert.equal(record.cacheExpiry!.compactions[0].firstRequestAfter!.usage.input, 9_000);
});

test('a Codex compaction is dated from its own record', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexCompacted(6),
      codexTaskStarted(7, 'turn-b'),
      codexTurnContext(7, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(7, { input_tokens: 900, total_tokens: 5_900 }),
    ],
    codexReducer,
  );

  assert.equal(record.compactionCount, 1);
  assert.deepEqual(
    record.cacheExpiry!.compactions.map((item) => [item.ordinal, item.at, item.contextBefore, item.contextAfter]),
    [[1, Date.parse(at(6)), 5_000, 900]],
  );
});

test('a compaction that ends a session still keeps its time and the context before it', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, read: 40_000, write1h: 4_000 }),
      claudeCompaction(10, 'c1'),
    ],
    claudeReducer,
  );

  assert.equal(record.compactionCount, 1);
  assert.deepEqual(record.cacheExpiry!.compactions, [
    {
      ordinal: 1,
      at: Date.parse(at(10)),
      trigger: null,
      contextBefore: 44_100,
      contextAfter: null,
      requestsAfter: 0,
      firstRequestAfter: null,
      requestUsage: null,
      requestModel: null,
      requestProvider: null,
      requestServiceTier: null,
      requestContextWindow: null,
    },
  ]);
});

test('incomplete post-compaction usage stays unavailable through reduction and scan', () => {
  const lines = [
    codexMeta(),
    codexTaskStarted(1, 'turn-a'),
    codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
    codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
    codexCompacted(6),
    codexTaskStarted(7, 'turn-b'),
    codexTurnContext(7, 'turn-b', 'gpt-5.6-sol'),
    JSON.stringify({
      timestamp: at(7),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { model_context_window: 272_000 },
      },
    }),
  ];
  const reducer = createCodexUsageLineReducer();
  const events = lines.flatMap((line) => reducer.pushLine(line));
  assert.equal(events.at(-1)?.incomplete, true, 'the missing request usage was reduced as a complete zero');

  const fact = indexed(lines, codexReducer).cacheExpiry!.compactions[0];
  assert.equal(fact.contextAfter, null, 'the incomplete request became a zero-token context');
  assert.equal(fact.firstRequestAfter?.incomplete, true);
});

test('a request after a session-ending compaction completes that same fact, not a second one', () => {
  const lines = [
    claudePrompt(0, 'p1'),
    claudeResponse(1, { id: 'm1', input: 100, read: 40_000, write1h: 4_000 }),
    claudeCompaction(10, 'c1'),
  ];
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const trailing = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), stillClock).record;
  assert.equal(trailing.cacheExpiry!.compactions.length, 1);

  fs.writeFileSync(
    file,
    `${[...lines, claudePrompt(11, 'p2'), claudeResponse(11, { id: 'm2', input: 9_000, write1h: 1_000 })].join('\n')}\n`,
  );
  const grown = indexSpendFile(trailing, file, 'w', claudeReducer, Date.now() + 1, stillClock).record;

  assert.equal(grown.cacheExpiry!.compactions.length, 1, 'the request completed the open fact');
  assert.deepEqual(
    [
      grown.cacheExpiry!.compactions[0].contextBefore,
      grown.cacheExpiry!.compactions[0].contextAfter,
      grown.cacheExpiry!.compactions[0].requestsAfter,
    ],
    [44_100, 10_000, 1],
  );
});

// ## Abandoned and replayed compactions
//
// Claude Code can write a compaction that the session then leaves: the next prompt names a
// record from before the compaction as its parent. It can also replay a stretch of the file with
// the same record ids.

const linked = (line: string, parentUuid: string | null) => JSON.stringify({ ...JSON.parse(line), parentUuid });

const claudeCompactCommand = (minutes: number, id: string) =>
  JSON.stringify({ ...JSON.parse(claudePrompt(minutes, id)), message: { role: 'user', content: '/compact' } });

// A manual compaction as Claude Code writes it. The boundary links back only through
// `logicalParentUuid`, and the summary names the boundary.
const claudeLinkedCompaction = (
  minutes: number,
  id: string,
  logicalParentUuid: string,
  preservedSegment?: Record<string, string>,
) => [
  JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: `b-${id}`,
    parentUuid: null,
    logicalParentUuid,
    timestamp: at(minutes),
    compactMetadata: {
      trigger: 'manual',
      preTokens: 40_000,
      postTokens: 2_000,
      durationMs: 30_000,
      ...(preservedSegment ? { preservedSegment } : {}),
    },
  }),
  linked(claudeCompaction(minutes, id), `b-${id}`),
];

const SIXTEEN_HOURS = 16 * 60;

// Compaction A is kept. Compaction B is abandoned: the prompt 16 hours later names the last
// answer before B's command. A stretch holding compaction A then replays with the same ids, and
// compaction C is kept.
function abandonedCompactionLines(): string[] {
  return [
    claudePrompt(0, 'p1'),
    linked(claudeResponse(1, { id: 'm1', input: 100, read: 40_000, write1h: 4_000 }), 'u-p1'),
    ...claudeLinkedCompaction(10, 'A', 'a-m1'),
    linked(claudePrompt(11, 'p2'), 'c-A'),
    linked(claudeResponse(11, { id: 'm2', input: 2, write1h: 20_000 }), 'u-p2'),
    linked(claudePrompt(20, 'p3'), 'a-m2'),
    linked(claudeResponse(20, { id: 'm3', input: 2, read: 20_000, write1h: 1_000 }), 'u-p3'),
    linked(claudeCompactCommand(30, 'compact-b'), 'a-m3'),
    ...claudeLinkedCompaction(31, 'B', 'u-compact-b'),
    linked(claudePrompt(30 + SIXTEEN_HOURS, 'p4'), 'a-m3'),
    linked(claudeResponse(30 + SIXTEEN_HOURS, { id: 'm4', input: 2, read: 1_000, write1h: 21_000 }), 'u-p4'),
    ...claudeLinkedCompaction(10, 'A', 'a-m1'),
    linked(claudeResponse(11, { id: 'm2', input: 2, write1h: 20_000 }), 'u-p2'),
    linked(claudePrompt(1_000, 'p5'), 'a-m4'),
    linked(claudeResponse(1_000, { id: 'm5', input: 2, read: 22_000, write1h: 500 }), 'u-p5'),
    ...claudeLinkedCompaction(1_080, 'C', 'a-m5'),
    linked(claudePrompt(1_081, 'p6'), 'c-C'),
    linked(claudeResponse(1_081, { id: 'm6', input: 2, write1h: 25_000 }), 'u-p6'),
  ];
}

test('an abandoned compaction before a 16-hour gap leaves that gap counted as one cache expiry', () => {
  const record = indexed(abandonedCompactionLines(), claudeReducer);

  assert.equal(record.compactionCount, 2, 'compaction B was abandoned and compaction A was replayed');
  // The 81 minutes from m5 to m6 hold compaction C. Measured from C, m6 came a minute later, so
  // the cold pass is the compaction's own cost and no pair is excluded.
  assert.deepEqual(summary(record), {
    counts: { '5m': 0, '30m': 0, '1h': 1 },
    excluded: 0,
    unavailable: 0,
    longestGapMs: 970 * MINUTE,
    truncated: false,
  });
  assert.deepEqual(
    record.cacheExpiry!.facts.returns.map((item) => [item.lifetime, item.gapMs, item.request.usage.cacheWrite1h]),
    [['1h', 970 * MINUTE, 21_000]],
  );
  assert.deepEqual(
    record.cacheExpiry!.compactions.map((item) => [
      item.ordinal,
      item.at,
      item.contextBefore,
      item.contextAfter,
      item.requestsAfter,
    ]),
    [
      [1, Date.parse(at(10)), 44_100, 20_002, 4],
      [2, Date.parse(at(1_080)), 22_502, 25_002, 1],
    ],
  );
  assert.deepEqual(
    sessionCacheExpiryStats(facts(record)).map((stat) => stat.label),
    ['1 cache expiry'],
  );
});

test('an abandoned compaction still bills the request that wrote its summary', () => {
  const reducer = createClaudeUsageLineReducer();
  const estimates = abandonedCompactionLines()
    .flatMap((line) => reducer.pushLine(line))
    .filter((event) => event.compactionEstimate);

  const abandoned = estimates.filter((event) => event.timestamp === Date.parse(at(31)));
  assert.equal(abandoned.length, 1, 'the summary request for compaction B left the totals');
  assert.ok(abandoned[0].usage.output > 0);
});

test('a slice that ends between an abandoned summary and the prompt that leaves it gives the whole-scan answer', () => {
  const lines = abandonedCompactionLines();
  const whole = indexed(lines, claudeReducer);
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const summaryLine = lines.indexOf(linked(claudeCompaction(31, 'B'), 'b-B'));
  const firstBytes = Buffer.byteLength(`${lines.slice(0, summaryLine + 1).join('\n')}\n`);

  const first = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), {
    ...stillClock,
    maxBytes: firstBytes,
  }).record;
  assert.equal(first.offset, firstBytes, 'the first slice ended after compaction B');
  assert.equal(first.compactionCount, 2, 'compaction B counts until a later record leaves it');
  const rest = indexSpendFile(first, file, 'w', claudeReducer, Date.now() + 1, {
    ...stillClock,
    maxBytes: 1 << 20,
  }).record;

  assert.equal(rest.complete, true);
  assert.equal(rest.compactionCount, 2);
  assert.deepEqual(summary(rest), summary(whole));
  assert.deepEqual(rest.cacheExpiry!.compactions, whole.cacheExpiry!.compactions);
});

test('a kept compaction stays counted without parent links and across linked attachment lines', () => {
  const unlinked = [
    claudePrompt(0, 'p1'),
    claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
    claudeCompaction(10, 'c1'),
    claudePrompt(11, 'p2'),
    claudeResponse(11, { id: 'm2', input: 2, write1h: 2_000 }),
  ];
  assert.equal(indexed(unlinked, claudeReducer).compactionCount, 1);

  const attached = [
    claudePrompt(0, 'p1'),
    linked(claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }), 'u-p1'),
    ...claudeLinkedCompaction(10, 'A', 'a-m1'),
    JSON.stringify({
      type: 'attachment',
      uuid: 'att-1',
      parentUuid: 'c-A',
      timestamp: at(10),
      attachment: { type: 'deferred_tools_delta', addedNames: [], removedNames: [] },
    }),
    JSON.stringify({
      type: 'system',
      subtype: 'local_command',
      uuid: 'sys-1',
      parentUuid: 'att-1',
      timestamp: at(10),
      content: '<local-command-stdout>Compacted</local-command-stdout>',
    }),
    linked(claudePrompt(11, 'p2'), 'sys-1'),
    linked(claudeResponse(11, { id: 'm2', input: 2, write1h: 2_000 }), 'u-p2'),
  ];
  assert.equal(indexed(attached, claudeReducer).compactionCount, 1);
});

test('revoking a compaction from a full retained list leaves a state that loads again', () => {
  const lines = [claudePrompt(0, 'p0'), linked(claudeResponse(1, { id: 'm0', input: 100, write1h: 4_000 }), 'u-p0')];
  let parent = 'a-m0';
  for (let n = 1; n <= RETAINED_COMPACTIONS; n++) {
    const minute = n * 10;
    lines.push(
      ...claudeLinkedCompaction(minute, `k${n}`, parent),
      linked(claudePrompt(minute + 1, `p${n}`), `c-k${n}`),
      linked(claudeResponse(minute + 1, { id: `m${n}`, input: 2, write1h: 2_000 }), `u-p${n}`),
    );
    parent = `a-m${n}`;
  }
  const last = (RETAINED_COMPACTIONS + 1) * 10;
  lines.push(...claudeLinkedCompaction(last, 'gone', parent), linked(claudePrompt(last + 1, 'back'), parent));
  const record = indexed(lines, claudeReducer);

  assert.equal(record.compactionCount, RETAINED_COMPACTIONS);
  assert.deepEqual(
    (record.parserState as ClaudeUsageReducerState).recentCompactions.map((item) => item.ordinal),
    Array.from({ length: RETAINED_COMPACTIONS }, (_, index) => index + 1),
  );
  const storage = dir();
  saveSpendLedger(storage, 'w', [record]);
  assert.equal(loadSpendLedger(storage, 'w').files.length, 1, 'the saved state survived its own validation');
});

test('a replayed compaction counts once, and a replayed abandoned compaction never counts', () => {
  const opening = [claudePrompt(0, 'p1'), linked(claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }), 'u-p1')];
  const kept = [
    ...opening,
    ...claudeLinkedCompaction(10, 'A', 'a-m1'),
    linked(claudePrompt(11, 'p2'), 'c-A'),
    linked(claudeResponse(11, { id: 'm2', input: 2, write1h: 2_000 }), 'u-p2'),
    ...claudeLinkedCompaction(10, 'A', 'a-m1'),
  ];
  assert.equal(indexed(kept, claudeReducer).compactionCount, 1);
  // A reader skips each repeated record before the reducer reads it.
  const reducer = createClaudeUsageLineReducer();
  const repeated = createClaudeRepeatedFilter();
  const read = kept.filter((line) => !repeated(line));
  assert.equal(read.flatMap((line) => reducer.pushLine(line)).filter((event) => event.compactionEstimate).length, 1);

  const abandoned = [
    ...opening,
    ...claudeLinkedCompaction(10, 'B', 'a-m1'),
    linked(claudePrompt(11, 'p2'), 'a-m1'),
    linked(claudeResponse(11, { id: 'm2', input: 2, write1h: 2_000 }), 'u-p2'),
    ...claudeLinkedCompaction(10, 'B', 'a-m1'),
  ];
  assert.equal(indexed(abandoned, claudeReducer).compactionCount, 0);
});

const opening = () => [
  claudePrompt(0, 'p1'),
  linked(claudeResponse(1, { id: 'm1', input: 100, read: 40_000, write1h: 4_000 }), 'u-p1'),
];

const nextResponse = (minutes: number, id: string, parent: string) =>
  linked(claudeResponse(minutes, { id, input: 2, write1h: 2_000 }), parent);

test('a replayed record between a summary and the prompt after it never decides the compaction', () => {
  const [prompt, answer] = opening();
  const compaction = claudeLinkedCompaction(10, 'A', 'a-m1');
  const replayedAnswer = [
    prompt,
    answer,
    ...compaction,
    answer,
    linked(claudePrompt(11, 'p2'), 'c-A'),
    nextResponse(11, 'm2', 'u-p2'),
  ];
  assert.equal(indexed(replayedAnswer, claudeReducer).compactionCount, 1, 'a replayed answer revoked the compaction');

  const replayedPrompt = [
    prompt,
    answer,
    ...compaction,
    prompt,
    linked(claudePrompt(11, 'p2'), 'a-m1'),
    nextResponse(11, 'm2', 'u-p2'),
  ];
  assert.equal(indexed(replayedPrompt, claudeReducer).compactionCount, 0, 'a replayed prompt kept the compaction');

  // The replayed answer is older than the retained ids, so only its request key shows it was read.
  const early = [prompt, answer];
  let parent = 'a-m1';
  for (let n = 2; n <= 6; n++) {
    early.push(linked(claudePrompt(n * 2, `p${n}`), parent), nextResponse(n * 2 + 1, `m${n}`, `u-p${n}`));
    parent = `a-m${n}`;
  }
  early.push(
    ...claudeLinkedCompaction(30, 'B', parent),
    answer,
    linked(claudePrompt(31, 'q'), parent),
    nextResponse(31, 'mq', 'u-q'),
  );
  assert.equal(indexed(early, claudeReducer).compactionCount, 0, 'a replayed early answer kept the compaction');
});

// Older Claude Code builds keep a stretch of records across a compaction. The next prompt then
// descends from the stretch's last record, so naming a preserved record does not leave the compaction.
// The return is then measured from the compaction, not from the request before it.
test('a prompt that names a preserved record keeps its compaction counted and measures from it', () => {
  const preserved = { headUuid: 'u-p1', anchorUuid: 'c-A', tailUuid: 'a-m1' };
  const unrelated = { headUuid: 'u-other', anchorUuid: 'c-A', tailUuid: 'a-other' };
  const [boundary, summaryLine] = claudeLinkedCompaction(10, 'A', 'a-m1', preserved);
  const [plainBoundary] = claudeLinkedCompaction(10, 'A', 'a-m1', unrelated);
  const after = (parent: string) => [
    linked(claudePrompt(10 + SIXTEEN_HOURS, 'p2'), parent),
    nextResponse(10 + SIXTEEN_HOURS, 'm2', 'u-p2'),
  ];
  const orders: Array<[string, string[]]> = [
    ['boundary first', [boundary, summaryLine]],
    ['summary first', [summaryLine, boundary]],
  ];
  for (const [order, compaction] of orders) {
    for (const parent of ['a-m1', 'u-p1']) {
      const record = indexed([...opening(), ...compaction, ...after(parent)], claudeReducer);
      assert.equal(record.compactionCount, 1, `${order}: a prompt naming ${parent} revoked the compaction`);
      assert.deepEqual(summary(record), {
        counts: { '5m': 0, '30m': 0, '1h': 1 },
        excluded: 0,
        unavailable: 0,
        longestGapMs: SIXTEEN_HOURS * MINUTE,
        truncated: false,
      });
    }
  }
  // Only the named records are exempt. A boundary that names other records still lets a prompt
  // revoke, and the return is measured from the request before the compaction again.
  const revoked = indexed([...opening(), plainBoundary, summaryLine, ...after('a-m1')], claudeReducer);
  assert.equal(revoked.compactionCount, 0);
  assert.equal(facts(revoked).counts['1h'], 1);
  assert.equal(facts(revoked).longestGapMs, (SIXTEEN_HOURS + 9) * MINUTE);
});

test('a billed answer decides a compaction, and a synthetic answer does not', () => {
  const compaction = [...opening(), ...claudeLinkedCompaction(10, 'A', 'a-m1')];
  assert.equal(indexed([...compaction, nextResponse(11, 'm2', 'a-m1')], claudeReducer).compactionCount, 0);
  assert.equal(indexed([...compaction, nextResponse(11, 'm2', 'c-A')], claudeReducer).compactionCount, 1);

  const synthetic = linked(claudeResponse(10, { id: 'syn', model: '<synthetic>', input: 1 }), 'a-m1');
  const lines = [...compaction, synthetic, linked(claudePrompt(11, 'p2'), 'c-A'), nextResponse(11, 'm2', 'u-p2')];
  assert.equal(indexed(lines, claudeReducer).compactionCount, 1, 'a synthetic answer revoked the compaction');
});

// The earlier compaction stays counted. The later one froze the same parents, because no answer
// or prompt sits between them, so a prompt that names a record from before both revokes it.
test('two compactions before one deciding prompt keep the earlier one counted', () => {
  const both = [...opening(), ...claudeLinkedCompaction(10, 'A', 'a-m1'), ...claudeLinkedCompaction(12, 'B', 'c-A')];
  const left = indexed(
    [...both, linked(claudePrompt(13, 'p2'), 'a-m1'), nextResponse(13, 'm2', 'u-p2')],
    claudeReducer,
  );
  assert.equal(left.compactionCount, 1);
  assert.deepEqual(
    (left.parserState as ClaudeUsageReducerState).recentCompactions.map((item) => item.at),
    [Date.parse(at(10))],
  );
  const kept = indexed([...both, linked(claudePrompt(13, 'p2'), 'c-B'), nextResponse(13, 'm2', 'u-p2')], claudeReducer);
  assert.equal(kept.compactionCount, 2);
});

test('a summary that a prompt leaves before its boundary arrives still bills its request', () => {
  const [boundary, summaryLine] = claudeLinkedCompaction(10, 'A', 'a-m1');
  const folder = dir();
  for (const [parent, count] of [
    ['a-m1', 0],
    ['c-A', 1],
  ] as const) {
    const lines = [
      ...opening(),
      summaryLine,
      linked(claudePrompt(10, 'p2'), parent),
      boundary,
      nextResponse(11, 'm2', 'u-p2'),
    ];
    const reducer = createClaudeUsageLineReducer();
    const estimates = lines.flatMap((line) => reducer.pushLine(line)).filter((event) => event.compactionEstimate);
    assert.equal(reducer.compactionCount(), count);
    assert.equal(estimates.length, 1, `the summary request left the totals when the prompt named ${parent}`);
    const file = path.join(folder, `${parent}.jsonl`);
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const own = readClaudeAgentSpend(file, [], false)
      .models.flatMap((model) => model.usageParts ?? [])
      .filter((part) => part.compactionEstimate);
    assert.deepEqual(
      own.map((part) => part.usage),
      estimates.map((event) => event.usage),
      'the own-spend read and the usage reducer price the summary request differently',
    );
  }
});

test('a slice that ends after a summary at full retention keeps every reached compaction fact', () => {
  const lines = [claudePrompt(0, 'p0'), linked(claudeResponse(1, { id: 'm0', input: 100, write1h: 4_000 }), 'u-p0')];
  let parent = 'a-m0';
  for (let n = 1; n <= RETAINED_COMPACTIONS; n++) {
    const minute = n * 10;
    lines.push(
      ...claudeLinkedCompaction(minute, `k${n}`, parent),
      linked(claudePrompt(minute + 1, `p${n}`), `c-k${n}`),
      nextResponse(minute + 1, `m${n}`, `u-p${n}`),
    );
    parent = `a-m${n}`;
  }
  const last = (RETAINED_COMPACTIONS + 1) * 10;
  lines.push(...claudeLinkedCompaction(last, 'gone', parent));
  const firstBytes = Buffer.byteLength(`${lines.join('\n')}\n`);
  lines.push(linked(claudePrompt(last + 1, 'back'), parent), nextResponse(last + 1, 'mb', 'u-back'));
  const whole = indexed(lines, claudeReducer);
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);

  const first = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), {
    ...stillClock,
    maxBytes: firstBytes,
  }).record;
  assert.equal(first.offset, firstBytes, 'the first slice ended after the last summary');
  const storage = dir();
  saveSpendLedger(storage, 'w', [first]);
  const [saved] = loadSpendLedger(storage, 'w').files;
  assert.ok(saved, 'the saved slice survived its own validation');
  const rest = indexSpendFile(saved, file, 'w', claudeReducer, Date.now() + 1, {
    ...stillClock,
    maxBytes: 1 << 20,
  }).record;

  assert.equal(rest.compactionCount, RETAINED_COMPACTIONS);
  assert.equal(whole.cacheExpiry!.compactions.length, RETAINED_COMPACTIONS);
  assert.deepEqual(rest.cacheExpiry, whole.cacheExpiry);
});

test('a compaction with no usable clock never shifts another compaction time onto itself', () => {
  const undated = JSON.stringify({
    type: 'user',
    uuid: 'c-undated',
    isCompactSummary: true,
    message: { role: 'user', content: 'compacted summary' },
  });
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudeCompaction(10, 'c1'),
      claudePrompt(11, 'p2'),
      claudeResponse(11, { id: 'm2', input: 900, write1h: 100 }),
      undated,
      claudePrompt(12, 'p3'),
      claudeResponse(12, { id: 'm3', input: 800, write1h: 100 }),
      claudeCompaction(13, 'c3'),
      claudePrompt(14, 'p4'),
      claudeResponse(14, { id: 'm4', input: 700, write1h: 100 }),
    ],
    claudeReducer,
  );

  assert.equal(record.compactionCount, 3);
  assert.deepEqual(
    record.cacheExpiry!.compactions.map((item) => [item.ordinal, item.at]),
    [
      [1, Date.parse(at(10))],
      [2, null],
      [3, Date.parse(at(13))],
    ],
  );
});

test('a Codex compaction retains the compaction request usage its record carries', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      JSON.stringify({
        timestamp: at(6),
        type: 'compacted',
        payload: {
          type: 'compacted',
          latest_token_usage_record: {
            usage: {
              ...CODEX_COUNTS,
              input_tokens: 30_000,
              cache_write_input_tokens: 30_000,
              output_tokens: 400,
              total_tokens: 30_400,
            },
          },
        },
      }),
      codexTaskStarted(7, 'turn-b'),
      codexTurnContext(7, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(7, { input_tokens: 900, total_tokens: 5_900 }),
    ],
    codexReducer,
  );

  const [compaction] = record.cacheExpiry!.compactions;
  assert.equal(compaction.requestUsage!.cacheWrite30m, 30_000);
  assert.equal(compaction.requestUsage!.output, 400);
  assert.equal(compaction.requestModel, 'gpt-5.6-sol');
  assert.equal(compaction.requestContextWindow, 272_000);
});

test('a compaction takes the billing identity from the settings record that follows it', () => {
  // The compaction runs before any turn context names a model, and the rollout names the
  // identity that billed it in the next settings record. Without that, the retained usage
  // has no model and cannot be priced at all.
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      JSON.stringify({
        timestamp: at(2),
        type: 'compacted',
        payload: {
          type: 'compacted',
          latest_token_usage_record: {
            usage: { ...CODEX_COUNTS, input_tokens: 20_000, cache_write_input_tokens: 20_000, total_tokens: 20_000 },
          },
        },
      }),
      JSON.stringify({
        timestamp: at(2),
        type: 'thread_settings_applied',
        payload: { thread_settings: { model: 'gpt-5.6-terra', model_provider_id: 'openai', service_tier: 'priority' } },
      }),
      codexTurnContext(3, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(3, { input_tokens: 900, total_tokens: 20_900 }),
    ],
    codexReducer,
  );

  const [compaction] = record.cacheExpiry!.compactions;
  assert.deepEqual(
    [compaction.requestModel, compaction.requestProvider, compaction.requestServiceTier],
    ['gpt-5.6-terra', 'openai', 'priority'],
  );
});

test('a settings record after the compaction turn closed names a different request', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      JSON.stringify({
        timestamp: at(2),
        type: 'compacted',
        payload: {
          type: 'compacted',
          latest_token_usage_record: {
            usage: { ...CODEX_COUNTS, input_tokens: 20_000, cache_write_input_tokens: 20_000, total_tokens: 20_000 },
          },
        },
      }),
      JSON.stringify({ timestamp: at(3), type: 'event_msg', payload: { type: 'task_complete' } }),
      JSON.stringify({
        timestamp: at(4),
        type: 'thread_settings_applied',
        payload: { thread_settings: { model: 'gpt-5.6-terra', model_provider_id: 'openai', service_tier: 'priority' } },
      }),
    ],
    codexReducer,
  );

  const [compaction] = record.cacheExpiry!.compactions;
  assert.equal(compaction.requestUsage!.cacheWrite30m, 20_000, 'the usage it did record is kept');
  assert.equal(compaction.requestModel, null, 'no model is claimed from a later request');
});

test('a request released after a later one never measures the next gap from itself', () => {
  // Codex holds a request until a record names its model. The release arrives after requests
  // that ran later, so its own clock puts it behind the one already carried.
  const scan = new CacheExpiryScan();
  const base = {
    agent: 'codex',
    provider: 'openai',
    model: 'gpt-5.6-sol',
    contextWindow: 272_000,
    contextBand: null,
    billingClass: 'metered' as const,
    inferenceClass: null,
    serviceTier: null,
    reportedCost: null,
    cacheLifetime: null,
    compactionsBefore: 0,
    usage: {
      requests: 1,
      input: 1_000,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheWrite30m: 10,
      cacheRead: 0,
      output: 1,
      thinking: 0,
    },
  };
  scan.push({ ...base, timestamp: BASE + 60 * MINUTE, visibleTurnId: 'codex-turn:b', requestKey: 'b' });
  scan.push({ ...base, timestamp: BASE + 1 * MINUTE, visibleTurnId: 'codex-turn:a', requestKey: 'a' });
  scan.push({ ...base, timestamp: BASE + 62 * MINUTE, visibleTurnId: 'codex-turn:c', requestKey: 'c' });

  const ledger = scan.ledger([]);
  assert.deepEqual(
    ledger.facts.counts,
    { '5m': 0, '30m': 0, '1h': 0 },
    'the two-minute gap from the newest request is what the next comparison sees',
  );
  assert.equal(ledger.facts.unavailable, 1, 'the out-of-order release is the one pair that cannot be judged');
});

// ## The persisted schema

test('a ledger written by an older parser generation rebuilds instead of loading', () => {
  const lines = [
    claudePrompt(0, 'p1'),
    claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
    claudePrompt(62, 'p2'),
    claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
  ];
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const current = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), stillClock).record;

  // Use the preceding parser generation to check invalidation independently of its current value.

  const stale: SpendFileIndex = {
    ...current,
    parserGeneration: 0,
    cacheExpiry: undefined,
  };
  const rebuilt = indexSpendFile(stale, file, 'w', claudeReducer, Date.now() + 1, stillClock);

  assert.equal(rebuilt.rebuilt, true);
  assert.deepEqual(summary(rebuilt.record), summary(current));
});

test('a saved ledger carrying the derived facts loads again unchanged', () => {
  // A rejected record discards the whole saved ledger and rebuilds every source from its
  // bytes. The derived shape therefore has to survive its own validation.
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, read: 40_000, write1h: 4_000 }),
      claudeCompaction(10, 'c1'),
      claudePrompt(80, 'p2'),
      claudeResponse(80, { id: 'm2', input: 5_000, write1h: 1_000 }),
      claudePrompt(200, 'p3'),
      claudeResponse(200, { id: 'm3', input: 7_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );
  assert.equal(record.cacheExpiry!.facts.counts['1h'], 1);
  assert.equal(record.cacheExpiry!.compactions.length, 1);

  const storage = dir();
  saveSpendLedger(storage, 'w', [record]);
  const loaded = loadSpendLedger(storage, 'w');

  assert.equal(loaded.files.length, 1, 'the saved ledger survived its own validation');
  assert.deepEqual(loaded.files[0].cacheExpiry, record.cacheExpiry);
  assert.deepEqual(loaded.completeFiles[0].cacheExpiry, record.cacheExpiry);
});

test('a saved ledger whose derived counts contradict its retained returns is rebuilt', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudePrompt(80, 'p2'),
      claudeResponse(80, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );
  const broken: SpendFileIndex = {
    ...record,
    cacheExpiry: {
      ...record.cacheExpiry!,
      facts: { ...record.cacheExpiry!.facts, counts: { '5m': 0, '30m': 0, '1h': 0 } },
    },
  };

  const storage = dir();
  saveSpendLedger(storage, 'w', [broken]);
  assert.deepEqual(
    loadSpendLedger(storage, 'w').files,
    [],
    'a ledger that reports no return while retaining one is not a scan that ran',
  );
});

test('a saved ledger that counts a compaction it did not retain is rebuilt', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudeCompaction(10, 'c1'),
      claudePrompt(80, 'p2'),
      claudeResponse(80, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );
  const state = record.parserState as ClaudeUsageReducerState;
  assert.equal(state.compactionCount, 1);
  assert.equal(state.recentCompactions.length, 1, 'the reducer retained the compaction it counted');

  const broken: SpendFileIndex = { ...record, parserState: { ...state, recentCompactions: [] } };

  const storage = dir();
  saveSpendLedger(storage, 'w', [broken]);
  assert.deepEqual(
    loadSpendLedger(storage, 'w').files,
    [],
    'a state that counts a compaction it did not keep would resume with evidence it never had',
  );
});

test('a saved Codex ledger waiting on a compaction that billed nothing is rebuilt', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      JSON.stringify({
        timestamp: at(6),
        type: 'compacted',
        payload: {
          type: 'compacted',
          latest_token_usage_record: {
            usage: {
              ...CODEX_COUNTS,
              input_tokens: 30_000,
              cache_write_input_tokens: 30_000,
              total_tokens: 30_000,
            },
          },
        },
      }),
    ],
    codexReducer,
  );
  const state = record.parserState as CodexUsageReducerState;
  assert.equal(state.pendingCompactionBilling, 1, 'the compaction billed a request of its own');

  const broken: SpendFileIndex = {
    ...record,
    parserState: {
      ...state,
      recentCompactions: state.recentCompactions.map((item) => ({ ...item, requestUsage: null })),
    },
  };

  const storage = dir();
  saveSpendLedger(storage, 'w', [broken]);
  assert.deepEqual(
    loadSpendLedger(storage, 'w').files,
    [],
    'a marker on a compaction that billed nothing would take a later request identity',
  );

  const stale: SpendFileIndex = {
    ...record,
    parserState: { ...state, pendingCompactionBilling: state.compactionCount + 1 },
  };
  const other = dir();
  saveSpendLedger(other, 'w', [stale]);
  assert.deepEqual(
    loadSpendLedger(other, 'w').files,
    [],
    'a marker naming a compaction the state never counted has no request to identify',
  );
});

test('a saved Codex ledger waiting on a compaction a later one replaced is rebuilt', () => {
  const billed = (minutes: number, input: number) =>
    JSON.stringify({
      timestamp: at(minutes),
      type: 'compacted',
      payload: {
        type: 'compacted',
        latest_token_usage_record: {
          usage: {
            ...CODEX_COUNTS,
            input_tokens: input,
            cache_write_input_tokens: input,
            total_tokens: input,
          },
        },
      },
    });
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      billed(6, 30_000),
      codexTaskStarted(7, 'turn-b'),
      codexTurnContext(7, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(8, { input_tokens: 900, total_tokens: 5_900 }),
      billed(12, 40_000),
    ],
    codexReducer,
  );
  const state = record.parserState as CodexUsageReducerState;
  assert.equal(state.compactionCount, 2);
  assert.equal(state.pendingCompactionBilling, 2, 'the newer compaction holds the marker');
  assert.ok(
    state.recentCompactions.every((item) => item.requestUsage !== null),
    'both compactions billed a request of their own',
  );

  const broken: SpendFileIndex = { ...record, parserState: { ...state, pendingCompactionBilling: 1 } };

  const storage = dir();
  saveSpendLedger(storage, 'w', [broken]);
  assert.deepEqual(
    loadSpendLedger(storage, 'w').files,
    [],
    'the next settings record would name the older compaction, not the request that billed it',
  );
});

// ## The selector beside the turn stats

test('session cache facts require one complete primary source', () => {
  const ready = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudePrompt(62, 'p2'),
      claudeResponse(62, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );
  const child = indexed(
    [claudePrompt(0, 'q1'), claudeResponse(1, { id: 'n1', input: 100, write1h: 4_000 })],
    claudeReducer,
  );
  const unfinished: SpendFileIndex = { ...ready, file: 'unfinished', complete: false, scanOffset: 0 };

  const answered = sessionCacheFactsBySession(
    [ready, child, unfinished],
    [
      { sessionId: 'ready', file: ready.file, primary: true },
      { sessionId: 'ready', file: child.file, primary: false },
      { sessionId: 'waiting', file: 'unfinished', primary: true },
    ],
  );

  assert.deepEqual(Object.keys(answered), ['ready']);
  assert.deepEqual(answered.ready.expiry.counts, { '5m': 0, '30m': 0, '1h': 1 });

  const legacy: SpendFileIndex = { ...ready, cacheExpiry: undefined };
  assert.deepEqual(
    sessionCacheFactsBySession([legacy], [{ sessionId: 'legacy', file: legacy.file, primary: true }]),
    {},
  );
});

test('real Claude sidechain returns count on the session and warn on their parent turn', () => {
  const main = indexed(
    [claudePrompt(0, 'parent'), claudeResponse(1, { id: 'parent-response', input: 100 })],
    claudeReducer,
  );
  const childReducer: UsageReducerFactory<ClaudeUsageReducerState> = (state) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const child = (id: string) =>
    indexed(
      [
        claudePrompt(0, id),
        claudeResponse(1, { id: `${id}-before`, write5m: 4_000_000 }),
        claudeResponse(10, { id: `${id}-return`, input: 4_000_000 }),
      ].map((line) => JSON.stringify({ ...JSON.parse(line), isSidechain: true })),
      childReducer,
    );
  const first = child('child-a'),
    second = child('child-b');
  const sources = [
    { sessionId: 'parent', file: main.file, primary: true },
    { sessionId: 'parent', file: first.file, primary: false },
    { sessionId: 'parent', file: first.file, primary: false },
    { sessionId: 'parent', file: second.file, primary: false },
  ];
  const cache = sessionCacheFactsBySession([main, first, second], sources);
  assert.equal(cache.parent.expiry.counts['5m'], 2, 'two native child returns disappeared from the session count');
  assert.equal(cache.parent.expiry.returns.length, 0, 'child IDs entered the main return list');
  const turn = { ...readSession(main.file, 'parent').turns[0], sessionId: 'parent' };
  const attribution = new ChildCacheExpiryAttribution();
  const costs = attribution.read([turn], { parent: cache.parent.expiry }, BASE + 20 * MINUTE);
  const warning = turnCacheExpiryWarning(turn, cache.parent.expiry, costs.get(turnKey(turn)));
  assert.ok(warning?.children && warning.children.count === 2, 'the parent turn lost its two child returns');
  assert.ok(warning.dollars! >= 1);
  assert.ok(
    toCard(turn, false, BASE + 20 * MINUTE, [], null, false, new Set(), [], warning)
      .chips.find((chip) => chip.metric === 'cost')
      ?.warnings?.some((item) => item.scope === 'cache-expiry'),
    'the parent cost figure has no child expiry sign',
  );
  assert.equal(turnCacheExpiryWarning(turn, cache.parent.expiry), null, 'child response IDs matched the main warning');
  const missing = sessionCacheFactsBySession([main, first], sources).parent.expiry;
  assert.equal(missing.counts['5m'], 1);
  assert.equal(missing.incompleteSources, 1);
  assert.equal(cacheExpiryExtraCost(missing, publicProjectSpendPrice).status, 'atLeast');
  const dispatched = sessionCacheFactsBySession(
    [main, first],
    [sources[0], { ...sources[1], dispatchedFrom: 'separate' }],
  ).parent.expiry;
  assert.equal(dispatched.counts['5m'], 0);
  assert.equal(
    sessionCacheFactsBySession([main, first], [...sources, { sessionId: 'parent', file: first.file, primary: true }])
      .parent,
    undefined,
  );
  const storage = dir();
  saveSpendLedger(storage, 'w', [first]);
  const restored = loadSpendLedger(storage, 'w').files[0];
  assert.equal(restored.cacheExpiry?.facts.returns[0].timestamp, BASE + 10 * MINUTE);
  const rebuilt = indexSpendFile({ ...restored, parserGeneration: 0 }, first.file, 'w', childReducer, BASE, stillClock);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(facts(rebuilt.record).counts['5m'], 1);
});

function indexedNativeExpiry(id: string, model = 'claude-sonnet-5'): SpendFileIndex {
  return indexed(
    [
      claudePrompt(0, id),
      claudeResponse(1, { id: `${id}-before`, model, write5m: 4_000_000 }),
      claudeResponse(10, { id: `${id}-return`, model, input: 4_000_000 }),
    ].map((line) => JSON.stringify({ ...JSON.parse(line), isSidechain: true })),
    (state: ClaudeUsageReducerState | undefined) => createClaudeUsageLineReducer(state, { childTranscript: true }),
  );
}

test.each([0, 38, 40])('older Claude pages retain child returns after a collision across %s turns', (distance) => {
  const tool = (name: string, minutes: number) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: at(minutes),
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'child-call', name, input: { run_in_background: true } }],
      },
    });
  const reply = (minutes: number, id: string) => {
    const response = JSON.parse(claudeResponse(minutes, { id }));
    response.message.content = [{ type: 'text', text: 'Done.' }];
    response.message.stop_reason = 'end_turn';
    return JSON.stringify(response);
  };
  const records = [
    claudePrompt(0, 'root'),
    tool('Agent', 1),
    JSON.stringify({
      type: 'user',
      timestamp: at(2),
      toolUseResult: { status: 'running', agentId: 'child' },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'child-call', content: 'launched' }] },
    }),
    reply(3, 'root'),
    claudePrompt(9, 'newer'),
    JSON.stringify({
      type: 'user',
      timestamp: at(9.99),
      origin: { kind: 'task-notification' },
      message: {
        role: 'user',
        content:
          '<task-notification><tool-use-id>child-call</tool-use-id><task-id>child</task-id><status>completed</status></task-notification>',
      },
    }),
    reply(10.25, 'received'),
    ...Array.from({ length: distance }, (_value, index) => [
      claudePrompt(10.26 + index * 0.001, `ordinary-${index}`),
      reply(10.2605 + index * 0.001, `ordinary-${index}`),
    ]).flat(),
    claudePrompt(10.5, 'continue'),
    tool('Bash', 11),
    reply(12, 'finished'),
  ];
  const main = indexed(records, claudeReducer);
  const original = indexedNativeExpiry('child');
  const child = { ...original, file: path.join(path.dirname(original.file), 'agent-child.jsonl') };
  fs.copyFileSync(original.file, child.file);
  const cache = sessionCacheFactsBySession(
    [main, child],
    [
      { sessionId: 'root', file: main.file, primary: true },
      { sessionId: 'root', file: child.file, primary: false },
    ],
  ).root.expiry;
  const turns = [];
  let cursor = null;
  do {
    const result = readClaudeHistoryPage(main.file, 'root', cursor, { chunkBytes: 80, targetTurns: 1 });
    assert.equal(result.kind, 'page');
    if (result.kind !== 'page') break;
    turns.unshift(...result.page.turns);
    cursor = structuredClone(result.page.nextOlderCursor);
  } while (cursor);
  const older = turns[0];
  assert.equal(readSession(main.file, 'root').taskCompletions?.[0].ambiguous, true);
  const fullOlder = readSession(main.file, 'root', { maxTurns: 100 }).turns[0];
  for (const turn of [fullOlder, older]) {
    const costs = new ChildCacheExpiryAttribution().read([turn], { root: cache }, BASE + 20 * MINUTE);
    assert.equal(costs.get(turnKey(turn))?.count, 1);
    assert.equal(turn.agents[0].closedAt, undefined);
  }
});

test('native child coverage follows nested ownership through indexed expiry facts', () => {
  const main = indexed([claudePrompt(0, 'root'), claudeResponse(1, { id: 'root', input: 100 })], claudeReducer);
  const folder = dir();
  const directory = path.join(folder, 'root', 'subagents');
  fs.mkdirSync(directory, { recursive: true });
  const records = [main, indexedNativeExpiry('child'), indexedNativeExpiry('grandchild')].map((record, at) => {
    const file = at === 0 ? path.join(folder, 'root.jsonl') : path.join(directory, `agent-${at}.jsonl`);
    fs.copyFileSync(record.file, file);
    return { ...record, file };
  });
  const sources = discoverClaudeSessionSpendSources([
    { sessionId: 'root', file: records[0].file },
    { sessionId: 'child', file: records[1].file, parentSessionId: 'root' },
    { sessionId: 'grandchild', file: records[2].file, parentSessionId: 'child' },
  ]);
  const cache = sessionCacheFactsBySession(records, sources);
  assert.deepEqual(
    ['root', 'child', 'grandchild'].map((id) => cache[id].expiry.counts['5m']),
    [2, 2, 1],
  );
  assert.deepEqual(
    ['root', 'child', 'grandchild'].map((id) => cache[id].expiry.childSources?.length),
    [2, 1, 0],
  );
  const turns = ['root', 'child'].map((sessionId) => ({ ...readSession(main.file, 'root').turns[0], sessionId }));
  const costs = new ChildCacheExpiryAttribution().read(
    turns,
    Object.fromEntries(Object.entries(cache).map(([id, value]) => [id, value.expiry])),
    BASE + 20 * MINUTE,
  );
  assert.deepEqual(
    turns.map((turn) => costs.get(turnKey(turn))?.count),
    [2, 1],
  );
  for (const turn of turns) {
    const warning = turnCacheExpiryWarning(turn, cache[turn.sessionId].expiry, costs.get(turnKey(turn)));
    assert.ok(
      toCard(turn, false, BASE + 20 * MINUTE, [], null, false, new Set(), [], warning).chips.find(
        (chip) => chip.metric === 'cost',
      )?.warnings?.length,
    );
  }
});

test('native child coverage keeps independent mixed-case alias expectations for each platform', () => {
  const main = indexed([claudePrompt(0, 'root'), claudeResponse(1, { id: 'root' })], claudeReducer);
  const child = indexedNativeExpiry('case');
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    for (const [platform, expected] of [
      ['win32', 1],
      ['darwin', 2],
      ['linux', 2],
    ] as const) {
      Object.defineProperty(process, 'platform', { ...original, value: platform });
      const folder = dir();
      const files = ['Agent-Case.jsonl', 'agent-case.jsonl'].map((name) => path.join(folder, name));
      const records = [main, ...files.map((file) => ({ ...child, file }))];
      const cache = sessionCacheFactsBySession(records, [
        { sessionId: 'root', file: main.file, primary: true },
        ...files.map((file) => ({ sessionId: 'root', file, primary: false })),
      ]).root.expiry;
      assert.equal(cache.counts['5m'], expected, platform);
      assert.equal(cache.childSources?.length, expected, platform);
      const turn = { ...readSession(main.file, 'root').turns[0], sessionId: 'root' };
      assert.equal(
        new ChildCacheExpiryAttribution().read([turn], { root: cache }, BASE + 20 * MINUTE).get(turnKey(turn))?.count,
        expected,
        platform,
      );
    }
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
});

test('native child coverage withholds an unfinished return and admits its completed line', () => {
  const main = indexed([claudePrompt(0, 'root'), claudeResponse(1, { id: 'root' })], claudeReducer);
  const child = indexedNativeExpiry('partial');
  const text = fs.readFileSync(child.file, 'utf8');
  fs.writeFileSync(child.file, text.slice(0, -8));
  const reducer: UsageReducerFactory<ClaudeUsageReducerState> = (state) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const partial = indexSpendFile(undefined, child.file, 'w', reducer, BASE, stillClock).record;
  const sources = [
    { sessionId: 'root', file: main.file, primary: true },
    { sessionId: 'root', file: child.file, primary: false },
  ];
  const turn = { ...readSession(main.file, 'root').turns[0], sessionId: 'root' };
  const before = sessionCacheFactsBySession([main, partial], sources).root.expiry;
  assert.equal(before.counts['5m'], 0);
  assert.equal(before.incompleteSources, 1);
  assert.equal(new ChildCacheExpiryAttribution().read([turn], { root: before }, BASE + 20 * MINUTE).size, 0);
  fs.appendFileSync(child.file, text.slice(-8));
  const complete = indexSpendFile(partial, child.file, 'w', reducer, BASE, stillClock).record;
  const after = sessionCacheFactsBySession([main, complete], sources).root.expiry;
  assert.equal(after.counts['5m'], 1);
  assert.equal(after.incompleteSources, 0);
  const cost = new ChildCacheExpiryAttribution().read([turn], { root: after }, BASE + 20 * MINUTE).get(turnKey(turn));
  assert.equal(turnCacheExpiryWarning(turn, after, cost)?.children?.count, 1);
});

test('native child coverage refuses a return with an invalid request clock', () => {
  const main = indexed([claudePrompt(0, 'root'), claudeResponse(1, { id: 'root' })], claudeReducer);
  const invalid = JSON.parse(claudeResponse(10, { id: 'invalid-return', input: 4_000_000 }));
  invalid.timestamp = 'invalid';
  const child = indexed(
    [claudePrompt(0, 'child'), claudeResponse(1, { id: 'before', write5m: 4_000_000 }), JSON.stringify(invalid)].map(
      (line) => JSON.stringify({ ...JSON.parse(line), isSidechain: true }),
    ),
    (state: ClaudeUsageReducerState | undefined) => createClaudeUsageLineReducer(state, { childTranscript: true }),
  );
  const expiry = sessionCacheFactsBySession(
    [main, child],
    [
      { sessionId: 'root', file: main.file, primary: true },
      { sessionId: 'root', file: child.file, primary: false },
    ],
  ).root.expiry;
  assert.equal(expiry.counts['5m'], 0);
  assert.ok(expiry.unavailable > 0);
  const turn = { ...readSession(main.file, 'root').turns[0], sessionId: 'root' };
  const cost = new ChildCacheExpiryAttribution().read([turn], { root: expiry }, BASE + 20 * MINUTE).get(turnKey(turn));
  assert.equal(turnCacheExpiryWarning(turn, expiry, cost), null);
});

test('a Codex child in the display form of a compressed fact keeps its opening session as the cache child', () => {
  const lines = codexLeadingCompactionRecords().records.map((row) => JSON.stringify(row));
  const main = indexed(lines, createCodexUsageLineReducer);
  const child = indexed(lines, createCodexUsageLineReducer);
  const opening = (child.parserState as CodexUsageReducerState).openingSessionId;
  assert.ok(opening, 'the child fixture has no opening session');
  const sources = [
    { sessionId: 'root', file: main.file, primary: true },
    { sessionId: 'root', file: child.file, primary: false },
  ];
  const childIds = (record: SpendFileIndex | ReturnType<typeof spendDisplayRecord>) =>
    sessionCacheFactsBySession([main, record], sources).root.expiry.childSources?.map((source) => source.childId);
  assert.deepEqual(childIds(child), [opening]);
  assert.deepEqual(childIds(spendDisplayRecord(child)), [opening], 'the display form lost the cache child');
});

test('native child coverage gives each child its own expiry entry, and the entries sum to the turn total', () => {
  const main = indexed([claudePrompt(0, 'root'), claudeResponse(1, { id: 'root' })], claudeReducer);
  const directory = dir();
  const named = (id: string, model?: string) => {
    const record = indexedNativeExpiry(id, model);
    const file = path.join(directory, `agent-${id}.jsonl`);
    fs.copyFileSync(record.file, file);
    return { ...record, file };
  };
  const sonnet = named('sonnet');
  const haiku = named('haiku', 'claude-haiku-4-5');
  const unlisted = named('unlisted', 'claude-unlisted');
  const expiry = sessionCacheFactsBySession(
    [main, sonnet, haiku, unlisted],
    [
      { sessionId: 'root', file: main.file, primary: true },
      ...[sonnet, haiku, unlisted].map((record) => ({ sessionId: 'root', file: record.file, primary: false })),
    ],
  ).root.expiry;
  const turn = { ...readSession(main.file, 'root').turns[0], sessionId: 'root' };
  const cost = new ChildCacheExpiryAttribution().read([turn], { root: expiry }, BASE + 20 * MINUTE).get(turnKey(turn))!;
  const entries = cost.agents!;
  assert.equal(entries.length, 3);
  assert.equal(new Set(entries.map((entry) => entry.childId)).size, 3);
  assert.deepEqual(
    entries.map((entry) => entry.count),
    [1, 1, 1],
  );
  const priced = entries.filter((entry) => entry.dollars !== null);
  assert.equal(priced.length, 2);
  assert.notEqual(priced[0].dollars, priced[1].dollars);
  assert.equal(
    entries.reduce((total, entry) => total + (entry.dollars ?? 0), 0),
    cost.dollars,
  );
  assert.equal(
    entries.reduce((total, entry) => total + entry.count, 0),
    cost.count,
  );
  assert.deepEqual(entries.find((entry) => entry.dollars === null)?.status, 'unknown');
});

test('native child coverage signs a known material floor with an unpriced return', () => {
  const main = indexed([claudePrompt(0, 'root'), claudeResponse(1, { id: 'root' })], claudeReducer);
  const known = indexedNativeExpiry('known');
  const unknown = indexedNativeExpiry('unknown', 'claude-unlisted');
  const expiry = sessionCacheFactsBySession(
    [main, known, unknown],
    [
      { sessionId: 'root', file: main.file, primary: true },
      ...[known, unknown].map((record) => ({ sessionId: 'root', file: record.file, primary: false })),
    ],
  ).root.expiry;
  const turn = { ...readSession(main.file, 'root').turns[0], sessionId: 'root' };
  const cost = new ChildCacheExpiryAttribution().read([turn], { root: expiry }, BASE + 20 * MINUTE).get(turnKey(turn))!;
  assert.equal(cost.count, 2);
  assert.equal(cost.status, 'atLeast');
  assert.ok(cost.dollars! >= 1);
  assert.equal(cost.dollars, cacheExpiryExtraCost(facts(known), publicProjectSpendPrice).dollars);
  const warning = turnCacheExpiryWarning(turn, expiry, cost);
  const chip = toCard(turn, false, BASE + 20 * MINUTE, [], null, false, new Set(), [], warning).chips.find(
    (item) => item.metric === 'cost',
  )!;
  assert.ok(chip.warnings?.length);
  assert.match(chip.detail, /at least/);
});

test('native child coverage keeps colliding main and child request IDs separate', () => {
  const main = indexed(
    [
      claudePrompt(0, 'main'),
      claudeResponse(1, { id: 'shared-before', write5m: 100_000 }),
      claudePrompt(10, 'return'),
      claudeResponse(10, { id: 'shared-return', input: 100_000 }),
    ],
    claudeReducer,
  );
  const child = indexedNativeExpiry('shared');
  const expiry = sessionCacheFactsBySession(
    [main, child],
    [
      { sessionId: 'root', file: main.file, primary: true },
      { sessionId: 'root', file: child.file, primary: false },
    ],
  ).root.expiry;
  assert.equal(expiry.returns[0].requestKey, facts(child).returns[0].requestKey);
  assert.equal(expiry.counts['5m'], 2);
  assert.equal(expiry.returns.length, 1);
  const turn = { ...readSession(main.file, 'root').turns[1], sessionId: 'root' };
  const cost = new ChildCacheExpiryAttribution().read([turn], { root: expiry }, BASE + 20 * MINUTE).get(turnKey(turn))!;
  const warning = turnCacheExpiryWarning(turn, expiry, cost)!;
  assert.equal(warning.children?.count, 1);
  assert.ok(warning.main && warning.main.dollars !== null && warning.main.dollars < 1);
  assert.equal(warning.children?.dollars, cacheExpiryExtraCost(facts(child), publicProjectSpendPrice).dollars);
  assert.ok(
    toCard(turn, false, BASE + 20 * MINUTE, [], null, false, new Set(), [], warning).chips.find(
      (chip) => chip.metric === 'cost',
    )?.warnings?.length,
  );
});

test('native child coverage transfers counts and warnings without repricing an unchanged source', () => {
  const parents = ['first', 'second'].map((id) =>
    indexed([claudePrompt(0, id), claudeResponse(1, { id })], claudeReducer),
  );
  const child = indexedNativeExpiry('moving');
  const turns = parents.map((record, at) => ({
    ...readSession(record.file, `parent-${at}`).turns[0],
    sessionId: `parent-${at}`,
  }));
  const attribution = new ChildCacheExpiryAttribution();
  const quote = vi.fn<typeof publicProjectSpendPrice>(publicProjectSpendPrice);
  for (const owner of [0, 1]) {
    const cache = sessionCacheFactsBySession(
      [...parents, child],
      [
        ...parents.map((record, at) => ({ sessionId: `parent-${at}`, file: record.file, primary: true })),
        { sessionId: `parent-${owner}`, file: child.file, primary: false },
      ],
    );
    const facts = Object.fromEntries(Object.entries(cache).map(([id, value]) => [id, value.expiry]));
    const costs = attribution.read(turns, facts, BASE + 20 * MINUTE, new Map(), new Set(), quote);
    assert.deepEqual(
      turns.map((turn) => facts[turn.sessionId].counts['5m']),
      owner === 0 ? [1, 0] : [0, 1],
    );
    assert.deepEqual(
      turns.map((turn) =>
        Boolean(
          toCard(
            turn,
            false,
            BASE + 20 * MINUTE,
            [],
            null,
            false,
            new Set(),
            [],
            turnCacheExpiryWarning(turn, facts[turn.sessionId], costs.get(turnKey(turn))),
          ).chips.find((chip) => chip.metric === 'cost')?.warnings?.length,
        ),
      ),
      owner === 0 ? [true, false] : [false, true],
    );
    assert.equal(quote.mock.calls.length, owner === 0 ? 2 : 0);
    quote.mockClear();
  }
});

test('native Codex same-turn requests qualify while primary requests keep their turn boundary', () => {
  const lines = [
    codexMeta(),
    codexTaskStarted(0, 'one'),
    codexTurnContext(0, 'one', 'gpt-5.6-sol'),
    codexTokens(1, { input_tokens: 100_000 }),
    codexTokens(32, { input_tokens: 100_000 }, { input_tokens: 200_000 }),
  ];
  const opening = JSON.parse(lines[0]);
  const native = [
    JSON.stringify({
      ...opening,
      payload: {
        ...opening.payload,
        parent_thread_id: 'parent',
        source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } },
      },
    }),
    ...lines.slice(1),
  ];
  assert.equal(facts(indexed(lines, codexReducer)).counts['30m'], 0);
  const child = indexed(native, codexReducer);
  assert.equal(facts(child).counts['30m'], 1);
  const own = sessionCacheFactsBySession([child], [{ sessionId: 'child', file: child.file, primary: true }]);
  assert.equal(own.child.expiry.counts['30m'], 1, 'a native child lost its intrinsic policy as its own primary source');
});

// ## The classifier on its own
//
// Every gate the indexed answer rests on, read one at a time.

const carry = (over: Partial<CacheExpiryCarry> = {}): CacheExpiryCarry => ({
  requestKey: 'k',
  timestamp: BASE,
  visibleTurnId: 'turn-a',
  lifetime: '30m',
  model: 'gpt-5.6-sol',
  provider: 'openai',
  serviceTier: null,
  inferenceClass: null,
  compactionsBefore: 0,
  inputTokens: 1_000,
  incomplete: false,
  ...over,
});

const cold = {
  requests: 1,
  input: 100,
  cacheWrite1h: 0,
  cacheWrite5m: 0,
  cacheWrite30m: 0,
  cacheRead: 0,
  output: 0,
  thinking: 0,
};

test('the classifier answers each required condition on its own', () => {
  const later = (minutes: number, over: Partial<CacheExpiryCarry> = {}) =>
    carry({ requestKey: 'k2', visibleTurnId: 'turn-b', timestamp: BASE + minutes * MINUTE, ...over });

  assert.deepEqual(classifyCacheExpiry(carry(), later(31), cold), {
    kind: 'return',
    lifetime: '30m',
    gapMs: 31 * MINUTE,
  });
  assert.deepEqual(classifyCacheExpiry(carry(), later(30), cold), {
    kind: 'return',
    lifetime: '30m',
    gapMs: 30 * MINUTE,
  });
  assert.deepEqual(classifyCacheExpiry(carry(), later(29), cold), { kind: 'none' });
  assert.deepEqual(classifyCacheExpiry(carry(), later(31, { visibleTurnId: 'turn-a' }), cold), { kind: 'none' });
  assert.deepEqual(classifyCacheExpiry(carry({ visibleTurnId: null }), later(31), cold), { kind: 'unavailable' });
  assert.deepEqual(classifyCacheExpiry(carry({ lifetime: null }), later(31), cold), { kind: 'unavailable' });
  assert.deepEqual(classifyCacheExpiry(carry({ timestamp: 0 }), later(31), cold), { kind: 'unavailable' });
  assert.deepEqual(classifyCacheExpiry(carry({ incomplete: true }), later(31), cold), { kind: 'unavailable' });
  assert.deepEqual(classifyCacheExpiry(carry(), later(31, { incomplete: true }), cold), { kind: 'unavailable' });
  assert.deepEqual(
    classifyCacheExpiry(carry({ timestamp: BASE + 60 * MINUTE }), later(31), cold),
    { kind: 'unavailable' },
    'a later request recorded before its predecessor establishes no order',
  );
  assert.deepEqual(classifyCacheExpiry(carry(), later(31, { compactionsBefore: 1 }), cold), { kind: 'excluded' });
  assert.deepEqual(classifyCacheExpiry(carry(), later(31, { model: 'gpt-5.6-terra' }), cold), { kind: 'excluded' });
  assert.deepEqual(classifyCacheExpiry(carry(), later(31, { provider: 'amazon-bedrock' }), cold), { kind: 'excluded' });
  assert.deepEqual(classifyCacheExpiry(carry(), later(31, { serviceTier: 'priority' }), cold), { kind: 'excluded' });
  assert.deepEqual(classifyCacheExpiry(carry(), later(31, { inferenceClass: 'global' }), cold), { kind: 'excluded' });
  assert.deepEqual(classifyCacheExpiry(carry({ effort: 'high' }), later(31, { effort: 'xhigh' }), cold), {
    kind: 'excluded',
  });
  assert.deepEqual(classifyCacheExpiry(carry({ toolListVersion: 1 }), later(31, { toolListVersion: 2 }), cold), {
    kind: 'excluded',
  });
  assert.deepEqual(classifyCacheExpiry(carry(), later(31), { ...cold, input: 0, cacheRead: 100 }), { kind: 'none' });
});

test('Claude request identity and compaction trigger survive the incremental reducer', () => {
  const reducer = createClaudeUsageLineReducer();
  reducer.pushLine(claudePrompt(0, 'first'));
  reducer.pushLine(
    JSON.stringify({
      type: 'attachment',
      attachment: {
        type: 'deferred_tools_delta',
        addedNames: ['Read'],
        removedNames: [],
      },
    }),
  );
  const first = reducer.pushLine(
    JSON.stringify({
      type: 'assistant',
      uuid: 'a1',
      timestamp: at(1),
      effort: 'high',
      message: {
        id: 'm1',
        model: 'claude-sonnet-5',
        usage: {
          input_tokens: 10,
          output_tokens: 1,
          cache_creation: { ephemeral_1h_input_tokens: 100 },
        },
      },
    }),
  )[0];
  reducer.pushLine(
    JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      timestamp: at(2),
      compactMetadata: { trigger: 'manual' },
    }),
  );
  reducer.pushLine(JSON.stringify({ type: 'user', isCompactSummary: true, timestamp: at(2) }));
  assert.equal(first.effort, 'high');
  assert.equal(first.toolListVersion, 1);
  assert.equal(reducer.recentCompactions()[0].trigger, 'manual');
});

test('Codex request identity records reasoning effort and its tool-list limit', () => {
  const reducer = createCodexUsageLineReducer();
  reducer.pushLine(
    JSON.stringify({
      type: 'thread_settings_applied',
      timestamp: at(0),
      payload: {
        thread_settings: { model: 'gpt-5.6-sol', model_provider_id: 'openai', reasoning_effort: 'xhigh' },
      },
    }),
  );
  reducer.pushLine(
    JSON.stringify({
      type: 'event_msg',
      timestamp: at(1),
      payload: {
        type: 'task_started',
        turn_id: 'turn-1',
        model_context_window: 272000,
      },
    }),
  );
  reducer.pushLine(
    JSON.stringify({
      type: 'turn_context',
      timestamp: at(1),
      payload: {
        turn_id: 'turn-1',
        model: 'gpt-5.6-sol',
      },
    }),
  );
  const event = reducer.pushLine(
    JSON.stringify({
      type: 'event_msg',
      timestamp: at(2),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: {
            input_tokens: 100,
            cached_input_tokens: 0,
            output_tokens: 1,
          },
        },
      },
    }),
  )[0];
  assert.equal(event.effort, 'xhigh');
  assert.equal(event.toolListVersion, null);
});

test('the recorded lifetime outranks the model row, and the row answers where the record is silent', () => {
  assert.equal(requestCacheLifetime('5m', 'gpt-5.6-sol', 'openai'), '5m');
  assert.equal(requestCacheLifetime(null, 'gpt-5.6-sol', 'openai'), '30m');
  assert.equal(requestCacheLifetime(null, 'gpt-6-sol', 'openai'), '30m');
  assert.equal(requestCacheLifetime(null, 'gpt-6-luna', 'openai'), '30m');
  assert.equal(requestCacheLifetime(undefined, 'claude-sonnet-5', null), null);
});

// ## The attributed input figure

const priced = (over: Partial<ProjectUsageBucket> = {}): ProjectUsageBucket => ({
  localDate: '2026-09-01',
  agent: 'codex',
  provider: 'openai',
  model: 'gpt-5.6-sol',
  contextWindow: 272_000,
  contextBand: 'short',
  billingClass: 'metered',
  inferenceClass: null,
  serviceTier: null,
  reportedCost: null,
  requests: 1,
  usage: {
    requests: 1,
    input: 1_000_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 1_000_000,
    output: 1_000_000,
    thinking: 0,
  },
  ...over,
});

const pricer = (bucket: ProjectUsageBucket) => publicProjectSpendPrice(bucket);

// ## Bounded storage

test('the retained return list stops growing while its counts stay exact', () => {
  const scan = new CacheExpiryScan(emptyCacheExpiryLedger());
  const request = (index: number): UsageEvent => ({
    timestamp: BASE + index * 61 * MINUTE,
    agent: 'claude',
    provider: null,
    model: 'claude-sonnet-5',
    contextWindow: null,
    contextBand: null,
    billingClass: 'unknown',
    inferenceClass: null,
    serviceTier: null,
    reportedCost: null,
    visibleTurnId: `claude-turn:${index}`,
    cacheLifetime: '1h',
    compactionsBefore: 0,
    usage: {
      requests: 1,
      input: 1_000,
      cacheWrite1h: 10,
      cacheWrite5m: 0,
      cacheWrite30m: 0,
      cacheRead: 0,
      output: 1,
      thinking: 0,
    },
    requestKey: `claude:m${index}`,
  });
  for (let index = 0; index < 50; index++) {
    scan.push(request(index));
  }

  const ledger = scan.ledger([]);
  assert.equal(ledger.facts.counts['1h'], 49);
  assert.equal(ledger.facts.returns.length, 32);
  assert.equal(ledger.facts.truncated, true);
  assert.equal(JSON.stringify(ledger).length < 60_000, true, 'the saved ledger stays bounded');
});

test('delegated work never joins the primary session order', () => {
  const scan = new CacheExpiryScan();
  const base = {
    agent: 'claude',
    provider: null,
    model: 'claude-sonnet-5',
    contextWindow: null,
    contextBand: null,
    billingClass: 'unknown' as const,
    inferenceClass: null,
    serviceTier: null,
    reportedCost: null,
    cacheLifetime: '1h' as const,
    compactionsBefore: 0,
    usage: {
      requests: 1,
      input: 1_000,
      cacheWrite1h: 10,
      cacheWrite5m: 0,
      cacheWrite30m: 0,
      cacheRead: 0,
      output: 1,
      thinking: 0,
    },
  };
  scan.push({ ...base, timestamp: BASE, visibleTurnId: 'claude-turn:1', requestKey: 'a' });
  scan.push({
    ...base,
    timestamp: BASE + 90 * MINUTE,
    visibleTurnId: 'claude-turn:2',
    requestKey: 'b',
    linkedSessionId: 'child',
  });
  scan.push({
    ...base,
    timestamp: BASE + 91 * MINUTE,
    visibleTurnId: 'claude-turn:2',
    requestKey: 'c',
    linkedInvocationId: 'shell',
  });
  scan.push({ ...base, timestamp: BASE + 92 * MINUTE, visibleTurnId: 'claude-turn:2', requestKey: 'd' });

  const ledger = scan.ledger([]);
  assert.equal(ledger.facts.counts['1h'], 1, 'the two primary requests are the only pair compared');
  assert.equal(ledger.facts.returns[0].gapMs, 92 * MINUTE);
});

test('a rewritten request revises what it replaced instead of opening a second comparison', () => {
  const scan = new CacheExpiryScan();
  const base = {
    agent: 'claude',
    provider: null,
    model: 'claude-sonnet-5',
    contextWindow: null,
    contextBand: null,
    billingClass: 'unknown' as const,
    inferenceClass: null,
    serviceTier: null,
    reportedCost: null,
    cacheLifetime: '1h' as const,
    compactionsBefore: 0,
  };
  const counts = (output: number) => ({
    requests: 1,
    input: 1_000,
    cacheWrite1h: 10,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output,
    thinking: 0,
  });
  scan.push({ ...base, timestamp: BASE, visibleTurnId: 'claude-turn:1', requestKey: 'a', usage: counts(1) });
  scan.push({
    ...base,
    timestamp: BASE + 90 * MINUTE,
    visibleTurnId: 'claude-turn:2',
    requestKey: 'b',
    usage: counts(1),
  });
  // The reducer pairs a removal with the replacement that supersedes it. The removal carries a
  // negative request count, and the replacement repeats the key it revises.
  scan.push({
    ...base,
    timestamp: BASE + 90 * MINUTE,
    visibleTurnId: 'claude-turn:2',
    requestKey: 'b',
    usage: { ...counts(-1), requests: -1 },
  });
  scan.push({
    ...base,
    timestamp: BASE + 90 * MINUTE,
    visibleTurnId: 'claude-turn:2',
    requestKey: 'b',
    usage: counts(9),
  });

  const ledger = scan.ledger([]);
  assert.equal(ledger.facts.counts['1h'], 1, 'the revision is the same request, not a second one');
  assert.equal(ledger.facts.unavailable, 0);
  assert.equal(ledger.facts.returns.length, 1);
  assert.equal(ledger.facts.returns[0].request.usage.output, 9, 'the recorded row follows the revision');
});

test('a removal of an earlier request never becomes a request of its own', () => {
  const scan = new CacheExpiryScan();
  const base = {
    agent: 'claude',
    provider: null,
    model: 'claude-sonnet-5',
    contextWindow: null,
    contextBand: null,
    billingClass: 'unknown' as const,
    inferenceClass: null,
    serviceTier: null,
    reportedCost: null,
    cacheLifetime: '1h' as const,
    compactionsBefore: 0,
  };
  const counts = (sign: number) => ({
    requests: sign,
    input: sign * 1_000,
    cacheWrite1h: sign * 10,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: sign,
    thinking: 0,
  });
  scan.push({ ...base, timestamp: BASE, visibleTurnId: 'claude-turn:1', requestKey: 'a', usage: counts(1) });
  scan.push({
    ...base,
    timestamp: BASE + 90 * MINUTE,
    visibleTurnId: 'claude-turn:2',
    requestKey: 'b',
    usage: counts(1),
  });
  // A revision of a request that is no longer the newest one. Its removal carries the older
  // request's own clock, so reading it as a request would put the order backwards.
  scan.push({ ...base, timestamp: BASE, visibleTurnId: 'claude-turn:1', requestKey: 'a', usage: counts(-1) });

  const ledger = scan.ledger([]);
  assert.equal(ledger.facts.counts['1h'], 1);
  assert.equal(ledger.facts.unavailable, 0, 'a removal opens no comparison at all');
});

test('a settings record that changes only the service tier still splits the pair', () => {
  const record = indexed(
    [
      codexMeta(),
      codexSettings(0, 'standard'),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexSettings(32, 'priority'),
      codexTaskStarted(33, 'turn-b'),
      codexTurnContext(33, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(33, { input_tokens: 6_000, total_tokens: 11_000 }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, excluded: 1 });
});

test('supported Codex visible-turn returns use nominal lifetime rather than the early forward boundary', () => {
  for (const [provider, model] of [
    ['amazon-bedrock', 'openai.gpt-6.1-sol'],
    ['amazon-bedrock', 'us.openai.gpt-6.1-sol'],
    ['amazon-bedrock', 'global.openai.gpt-6.1-sol'],
    ['amazon-bedrock', 'openai.gpt-6-luna'],
    ['amazon-bedrock', 'openai.gpt-6-sol'],
    ['openai', 'gpt-5.5'],
    ['openai', 'gpt-5.5-2026-04-23'],
  ]) {
    for (const [gap, returns] of [
      [4, 0],
      [29, 0],
      [30, 1],
      [31, 1],
    ]) {
      const record = indexed(
        [
          codexMeta(provider),
          codexTaskStarted(1, 'turn-a'),
          codexTurnContext(1, 'turn-a', model),
          codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
          codexTaskStarted(2 + gap, 'turn-b'),
          codexTurnContext(2 + gap, 'turn-b', model),
          codexTokens(2 + gap, { input_tokens: 6_000, total_tokens: 11_000 }),
        ],
        codexReducer,
      );
      assert.equal(facts(record).counts['30m'], returns, `${model} gap ${gap}`);
      assert.equal(facts(record).unavailable, 0, model);
      assert.equal(facts(record).excluded, 0, model);
    }
  }
});

// ## Repeated records
//
// At a later compaction in one process, Claude Code can append earlier records again
// with their original uuids and timestamps. The repeated record carries the writing process's version and
// working folder, and it ends right before a fresh compaction boundary.

const written = (line: string, version: string, cwd: string) => JSON.stringify({ ...JSON.parse(line), version, cwd });

const claudeAttachment = (minutes: number, id: string) =>
  JSON.stringify({
    type: 'attachment',
    uuid: `att-${id}`,
    timestamp: at(minutes),
    attachment: { type: 'todo_reminder' },
  });

const claudeStopHook = (minutes: number, id: string) =>
  JSON.stringify({ type: 'system', subtype: 'stop_hook_summary', uuid: `s-${id}`, timestamp: at(minutes) });

// The source with and without the repeated run. The run starts at compaction A's boundary, whose
// parent is null, and ends right before the fresh boundary of compaction C.
function repeatedRunSource(): { fresh: string[]; repeated: string[] } {
  const before = [
    claudePrompt(0, 'p1'),
    linked(claudeResponse(1, { id: 'm1', input: 100, read: 40_000, write1h: 4_000 }), 'u-p1'),
  ];
  const run = [
    ...claudeLinkedCompaction(10, 'A', 'a-m1'),
    linked(claudePrompt(11, 'p2'), 'c-A'),
    linked(claudeResponse(11, { id: 'm2', input: 2, write1h: 20_000 }), 'u-p2'),
    linked(claudeToolResult(12, 't2'), 'a-m2'),
    linked(claudeAttachment(12, 't2'), 'r-t2'),
    linked(claudeResponse(13, { id: 'm2b', input: 2, read: 20_000, write1h: 500 }), 'att-t2'),
    linked(claudeStopHook(14, 'm2b'), 'a-m2b'),
  ];
  const middle = [
    linked(claudeCompactCommand(19, 'compact-b'), 's-m2b'),
    ...claudeLinkedCompaction(20, 'B', 'u-compact-b'),
    linked(claudePrompt(21, 'p3'), 'c-B'),
    linked(claudeResponse(21, { id: 'm3', input: 2, write1h: 3_000 }), 'u-p3'),
  ];
  const after = [
    ...claudeLinkedCompaction(90, 'C', 'a-m3'),
    linked(claudePrompt(91, 'p4'), 'c-C'),
    linked(claudeResponse(91, { id: 'm4', input: 2, write1h: 2_500 }), 'u-p4'),
  ];
  const original = (line: string) => written(line, '2.1.200', 'C:/work');
  const repeat = (line: string) => written(line, '2.1.210', 'D:/elsewhere');
  const fresh = [...before, ...run, ...middle, ...after].map(original);
  return {
    fresh,
    repeated: [...[...before, ...run, ...middle].map(original), ...run.map(repeat), ...after.map(original)],
  };
}

// What the spend index publishes for a source, without the scan bookkeeping.
function published(record: SpendFileIndex): Record<string, unknown> {
  return {
    turnCount: record.turnCount,
    compactionCount: record.compactionCount,
    firstTurnAt: record.firstTurnAt,
    lastTurnAt: record.lastTurnAt,
    buckets: record.buckets,
    lifetimeBuckets: record.lifetimeBuckets,
    cacheExpiry: record.cacheExpiry,
  };
}

function writtenSource(lines: readonly string[]): string {
  const file = path.join(dir(), 'source.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

function slicedIndex(lines: readonly string[], maxBytes: number): SpendFileIndex {
  const file = writtenSource(lines);
  let record = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), { ...stillClock, maxBytes }).record;
  let guard = 0;
  while (record.complete === false && guard++ < 1_000) {
    record = indexSpendFile(record, file, 'w', claudeReducer, Date.now(), { ...stillClock, maxBytes }).record;
  }
  assert.equal(record.complete, true, 'the sliced scan finished');
  return record;
}

test('a repeated run adds no turn, compaction, cost or cache expiry to the spend index', () => {
  const { fresh, repeated } = repeatedRunSource();
  const expected = published(indexed(fresh, claudeReducer));
  assert.equal(expected.turnCount, 4);
  assert.equal(expected.compactionCount, 3);

  assert.deepEqual(
    published(indexed(repeated, claudeReducer)),
    expected,
    'the repeated run changed the whole-file scan',
  );
  // A 200-byte slice ends inside the run, so a later slice classifies repeated records from saved state.
  const sliced = slicedIndex(repeated, 200);
  assert.deepEqual(published(sliced), expected, 'the repeated run changed a sliced scan');
  assert.equal(sliced.claudeRepeated?.runs.length, 2, 'the repeated-record map holds one run');
  const storage = dir();
  saveSpendLedger(storage, 'w', [sliced]);
  assert.deepEqual(
    loadSpendLedger(storage, 'w').files[0].claudeRepeated,
    sliced.claudeRepeated,
    'the saved repeated-record map was dropped',
  );
});

// A run that repeats the file start after more compactions than the reducer retains.
function farRepeatSource(): { fresh: string[]; repeated: string[] } {
  const lines = [claudePrompt(0, 'p0'), linked(claudeResponse(1, { id: 'm0', input: 100, write1h: 4_000 }), 'u-p0')];
  let parent = 'a-m0';
  for (let n = 1; n <= RETAINED_COMPACTIONS + 2; n++) {
    lines.push(
      ...claudeLinkedCompaction(n * 10, `K${n}`, parent),
      linked(claudePrompt(n * 10 + 1, `p${n}`), `c-K${n}`),
      linked(claudeResponse(n * 10 + 2, { id: `m${n}`, input: 2, write1h: 2_000 }), `u-p${n}`),
    );
    parent = `a-m${n}`;
  }
  const tail = [
    ...claudeLinkedCompaction(1_000, 'Z', parent),
    linked(claudePrompt(1_001, 'pz'), 'c-Z'),
    linked(claudeResponse(1_002, { id: 'mz', input: 2, write1h: 2_000 }), 'u-pz'),
  ];
  return { fresh: [...lines, ...tail], repeated: [...lines, ...lines.slice(0, 5), ...tail] };
}

test('a repeated run adds no request to arc cost or to the own-spend read', () => {
  for (const { fresh, repeated } of [repeatedRunSource(), farRepeatSource()]) {
    const requests = (lines: readonly string[]) =>
      readSessionRequests(writtenSource(lines)).map(({ requestKey, timestamp, model, usage, toolCalls }) => ({
        requestKey,
        timestamp,
        model,
        usage,
        toolCalls,
      }));
    assert.deepEqual(requests(repeated), requests(fresh), 'arc cost counted a repeated request');

    const spend = (lines: readonly string[]) => readClaudeAgentSpend(writtenSource(lines), [], false).models;
    assert.deepEqual(spend(repeated), spend(fresh), 'the own-spend read counted a repeated request');
  }
});

test('a repeated record whose original sits more than 16 compactions back adds nothing', () => {
  const { fresh, repeated } = farRepeatSource();
  const expected = published(indexed(fresh, claudeReducer));
  assert.deepEqual(
    published(indexed(repeated, claudeReducer)),
    expected,
    'the repeated run changed the whole-file scan',
  );
  assert.deepEqual(
    published(slicedIndex(repeated, 300)),
    expected,
    'a sliced scan missed a repeated record from the file start',
  );
});

test('a child response rewritten after a compaction keeps that compaction in the cache-expiry facts', () => {
  const childReducer: UsageReducerFactory<ClaudeUsageReducerState> = (state) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const first = claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 });
  // The rewrite has a new uuid, the first response's message id and more output.
  const grown = JSON.parse(first);
  grown.uuid = 'a-m1-grown';
  grown.timestamp = at(10.5);
  grown.message.usage.output_tokens = 50;
  const lines = [
    claudePrompt(0, 'p1'),
    first,
    ...claudeLinkedCompaction(10, 'A', 'a-m1'),
    JSON.stringify(grown),
    linked(claudePrompt(11, 'p2'), 'c-A'),
    linked(claudeResponse(11, { id: 'm2', input: 2, write1h: 2_000 }), 'u-p2'),
  ];
  const record = indexed(lines, childReducer);
  assert.deepEqual(
    record.cacheExpiry!.compactions.map((item) => [item.ordinal, item.contextBefore, item.contextAfter]),
    [[1, 4_100, 2_002]],
    'the rewrite moved the compaction behind the request it revised',
  );
});

// ## Cost added and the compaction a return is measured from

const claudeBucket = (usage: Partial<ProjectUsageBucket['usage']>, over: Partial<ProjectUsageBucket> = {}) =>
  priced({
    agent: 'claude',
    provider: null,
    model: 'claude-sonnet-5',
    contextWindow: null,
    contextBand: null,
    billingClass: 'unknown',
    usage: { ...cold, input: 0, ...usage },
    ...over,
  });

// The price of one token in each category, read from the public price list so the expected
// figures below come from token counts alone.
const perToken = (category: 'input' | 'cacheWrite1h' | 'cacheWrite5m' | 'cacheRead') =>
  pricer(claudeBucket({ [category]: 1_000_000 }))!.dollars / 1_000_000;

const expiryReturn = (request: ProjectUsageBucket, previousInputSide: number | null) => ({
  lifetime: '5m' as const,
  gapMs: 60 * MINUTE,
  request,
  visibleTurnId: 'claude-turn:2',
  requestKey: 'claude:m2',
  previousInputSide,
});

const expiryFactsOf = (
  returns: CacheExpiryFacts['returns'],
  over: Partial<CacheExpiryFacts> = {},
): CacheExpiryFacts => ({
  counts: { '5m': returns.length, '30m': 0, '1h': 0 },
  returns,
  truncated: false,
  longestGapMs: 60 * MINUTE,
  excluded: 0,
  unavailable: 0,
  ...over,
});

test('Cost added counts only the context a warm cache would have read', () => {
  const close = (actual: number | null, expected: number) =>
    assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} is ${expected}`);
  const write5m = perToken('cacheWrite5m');
  const write1h = perToken('cacheWrite1h');
  const read = perToken('cacheRead');
  const input = perToken('input');
  assert.ok(write1h > write5m && write5m > read && input > read, 'the price list separates the categories');

  // A 300k previous request and a fully cold 310k return: 300k was resent, 10k is new text.
  const fullyCold = claudeBucket({ input: 10_000, cacheWrite5m: 300_000 });
  close(
    cacheExpiryExtraCost(expiryFactsOf([expiryReturn(fullyCold, 300_000)]), pricer).dollars,
    300_000 * (write5m - read),
  );

  // A return that still read 290k and wrote 20k resent only the 10k the cache lost.
  const partlyWarm = claudeBucket({ cacheRead: 290_000, cacheWrite5m: 20_000 });
  close(
    cacheExpiryExtraCost(expiryFactsOf([expiryReturn(partlyWarm, 300_000)]), pricer).dollars,
    10_000 * (write5m - read),
  );

  // A return that read the whole previous context added nothing, whatever new text it sent.
  const warm = claudeBucket({ cacheRead: 300_000, input: 4_000, cacheWrite5m: 6_000 });
  assert.deepEqual(cacheExpiryExtraCost(expiryFactsOf([expiryReturn(warm, 300_000)]), pricer), {
    dollars: 0,
    status: 'exact',
  });

  // Mixed lifetimes: the 1-hour write is taken first, then the 5-minute write, each at its own rate.
  const mixed = claudeBucket({ cacheWrite1h: 100_000, cacheWrite5m: 250_000, input: 50_000 });
  close(
    cacheExpiryExtraCost(expiryFactsOf([expiryReturn(mixed, 300_000)]), pricer).dollars,
    100_000 * (write1h - read) + 200_000 * (write5m - read),
  );

  // Uncached input is resent context too when the return wrote nothing.
  const uncached = claudeBucket({ input: 50_000 });
  close(cacheExpiryExtraCost(expiryFactsOf([expiryReturn(uncached, 30_000)]), pricer).dollars, 30_000 * (input - read));
});

test('Cost added says at least, or unavailable, when a return cannot be priced', () => {
  const resent = claudeBucket({ cacheWrite5m: 100_000 });
  const exact = cacheExpiryExtraCost(expiryFactsOf([expiryReturn(resent, 100_000)]), pricer);
  assert.equal(exact.status, 'exact');
  const dollars = exact.dollars!;
  const atLeast = { dollars, status: 'atLeast' };

  const dropped = expiryFactsOf([expiryReturn(resent, 100_000)], {
    truncated: true,
    counts: { '5m': 40, '30m': 0, '1h': 0 },
  });
  assert.deepEqual(cacheExpiryExtraCost(dropped, pricer), atLeast, 'returns dropped past the retained list');
  for (const [reason, other] of [
    ['an incomplete return', expiryReturn(claudeBucket({ cacheWrite5m: 1_000 }, { incomplete: true }), 100_000)],
    ['a provider-reported total', expiryReturn(claudeBucket({ cacheWrite5m: 1_000 }, { reportedCost: 3 }), 100_000)],
    ['a missing price', expiryReturn(claudeBucket({ cacheWrite5m: 1_000 }, { model: 'claude-unlisted' }), 100_000)],
    ['an unknown prefix after a compaction', expiryReturn(claudeBucket({ cacheWrite5m: 1_000 }), null)],
  ] as const) {
    assert.deepEqual(
      cacheExpiryExtraCost(expiryFactsOf([expiryReturn(resent, 100_000), other]), pricer),
      atLeast,
      reason,
    );
    assert.deepEqual(
      cacheExpiryExtraCost(expiryFactsOf([other]), pricer),
      { dollars: null, status: 'unknown' },
      `${reason} alone prices nothing`,
    );
  }
  assert.deepEqual(cacheExpiryExtraCost(expiryFactsOf([]), pricer), { dollars: 0, status: 'exact' });
});

const orderedRequest = (
  minutes: number,
  turn: string,
  usage: Partial<UsageEvent['usage']>,
  compactionsBefore = 0,
): UsageEvent => ({
  timestamp: BASE + minutes * MINUTE,
  agent: 'claude',
  provider: null,
  model: 'claude-sonnet-5',
  contextWindow: null,
  billingClass: 'unknown',
  inferenceClass: null,
  serviceTier: null,
  reportedCost: null,
  visibleTurnId: turn,
  cacheLifetime: '5m',
  compactionsBefore,
  usage: { ...cold, input: 0, ...usage },
  requestKey: `request-${minutes}`,
});

function orderedLedger(steps: ReadonlyArray<UsageEvent | Parameters<CacheExpiryScan['signal']>[0]>) {
  const scan = new CacheExpiryScan();
  for (const step of steps) {
    if ('ordinal' in step) scan.signal(step);
    else scan.push(step);
  }
  return scan.ledger([]);
}

const before = orderedRequest(0, 'turn-a', { input: 100, cacheWrite5m: 300_000 });
const after = orderedRequest(60, 'turn-b', { input: 5_000, cacheWrite5m: 25_000 }, 1);

test('a compaction between two requests measures the expiry from the compaction and prices its prefix', () => {
  const ledger = orderedLedger([before, { ordinal: 1, at: BASE + 2 * MINUTE, prefixTokens: 19_000 }, after]);

  assert.deepEqual(ledger.facts.counts, { '5m': 1, '30m': 0, '1h': 0 });
  assert.equal(ledger.facts.excluded, 0);
  const [returned] = ledger.facts.returns;
  assert.equal(returned.gapMs, 58 * MINUTE, 'measured from the compaction, not from the request before it');
  assert.equal(returned.previousInputSide, 19_000, 'the prefix the compaction left, not the old 300k context');
  assert.equal(returned.visibleTurnId, 'turn-b');
  const extra = cacheExpiryExtraCost(ledger.facts, pricer);
  assert.ok(
    Math.abs(extra.dollars! - 19_000 * (perToken('cacheWrite5m') - perToken('cacheRead'))) < 1e-9,
    'only the prefix is priced',
  );
  assert.deepEqual(
    ledger.compactions.map((item) => [item.ordinal, item.contextBefore, item.contextAfter, item.requestsAfter]),
    [[1, 300_100, 30_000, 1]],
  );
});

test('a compaction signal with no time leaves the next pair unavailable', () => {
  const ledger = orderedLedger([before, { ordinal: 1, at: null, prefixTokens: null }, after]);
  assert.deepEqual(ledger.facts.counts, { '5m': 0, '30m': 0, '1h': 0 });
  assert.equal(ledger.facts.unavailable, 1);
  assert.equal(ledger.facts.excluded, 0);
});

test('a cold compaction pass belongs to the compaction and never counts as an expiry too', () => {
  const ledger = orderedLedger([
    before,
    { ordinal: 1, at: BASE + 120 * MINUTE, prefixTokens: 19_000 },
    orderedRequest(121, 'turn-b', { input: 5_000, cacheRead: 19_000, cacheWrite5m: 6_000 }, 1),
  ]);
  assert.deepEqual(ledger.facts.counts, { '5m': 0, '30m': 0, '1h': 0 });
  assert.equal(ledger.facts.excluded + ledger.facts.unavailable, 0);
});

test('a revoked compaction measures the next return from the request before it again', () => {
  const ledger = orderedLedger([
    before,
    { ordinal: 1, at: BASE + 2 * MINUTE, prefixTokens: 19_000 },
    orderedRequest(60, 'turn-b', { input: 5_000, cacheWrite5m: 25_000 }, 0),
  ]);
  assert.equal(ledger.facts.returns.length, 1);
  assert.equal(ledger.facts.returns[0].gapMs, 60 * MINUTE);
  assert.equal(ledger.facts.returns[0].previousInputSide, 300_100);
  assert.deepEqual(ledger.compactions, []);
});

test('a compaction dated before the request it follows leaves the next pair unavailable', () => {
  const ledger = orderedLedger([
    orderedRequest(60, 'turn-a', { input: 100, cacheWrite5m: 300_000 }),
    { ordinal: 1, at: BASE + 2 * MINUTE, prefixTokens: 19_000 },
    orderedRequest(61, 'turn-b', { input: 5_000, cacheWrite5m: 25_000 }, 1),
  ]);
  assert.deepEqual(ledger.facts.counts, { '5m': 0, '30m': 0, '1h': 0 });
  assert.equal(ledger.facts.unavailable, 1, 'the backwards compaction clock cannot be judged');
  assert.deepEqual(
    ledger.compactions.map((item) => [item.ordinal, item.requestsAfter]),
    [[1, 1]],
    'the compaction fact stays',
  );
});

// Compaction A is revoked by the prompt at minute 58, and compaction B then reuses its ordinal.
function reusedOrdinalLines(estimated: boolean): string[] {
  return [
    claudePrompt(0, 'p1'),
    linked(claudeResponse(1, { id: 'm1', input: 100, write5m: 300_000 }), 'u-p1'),
    ...claudeLinkedCompaction(2, 'A', 'a-m1'),
    linked(claudePrompt(58, 'p2'), 'a-m1'),
    ...(estimated ? claudeLinkedCompaction(59, 'B', 'u-p2') : [linked(claudeCompaction(59, 'B'), 'u-p2')]),
    linked(claudePrompt(60, 'p3'), 'c-B'),
    linked(claudeResponse(60, { id: 'm2', input: 5_000, write5m: 25_000 }), 'u-p3'),
  ];
}

test('a compaction that reuses a revoked ordinal is measured from its own time', () => {
  const lines = reusedOrdinalLines(true);
  const record = indexed(lines, claudeReducer);

  assert.equal(record.compactionCount, 1, 'compaction A was revoked');
  assert.deepEqual(summary(record), NOTHING, 'the request came a minute after compaction B');
  assert.deepEqual(
    record.cacheExpiry!.compactions.map((item) => [item.ordinal, item.at]),
    [[1, Date.parse(at(59))]],
  );

  // A slice that ends on the revoking prompt resumes from the saved ledger to the same answer.
  const storage = dir();
  const file = path.join(storage, 'source.jsonl');
  fs.writeFileSync(file, `${lines.slice(0, 5).join('\n')}\n`);
  const first = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), stillClock).record;
  saveSpendLedger(storage, 'w', [first]);
  const [restored] = loadSpendLedger(storage, 'w').files;
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const resumed = indexSpendFile(restored, file, 'w', claudeReducer, Date.now() + 1, stillClock).record;
  assert.deepEqual(summary(resumed), NOTHING);
  assert.deepEqual(resumed.cacheExpiry!.compactions, record.cacheExpiry!.compactions);
});

test('a compaction signal under the ordinal of the held compaction replaces it', () => {
  const ledger = orderedLedger([
    before,
    { ordinal: 1, at: BASE + 2 * MINUTE, prefixTokens: 19_000 },
    { ordinal: 1, at: BASE + 59 * MINUTE, prefixTokens: 19_000 },
    after,
  ]);
  assert.deepEqual(ledger.facts.counts, { '5m': 0, '30m': 0, '1h': 0 }, 'measured from the newer compaction');
  assert.equal(ledger.facts.excluded + ledger.facts.unavailable, 0);
});

test('an unestimated compaction after a revoked one leaves the pair excluded', () => {
  const record = indexed(reusedOrdinalLines(false), claudeReducer);
  assert.equal(record.compactionCount, 1);
  assert.deepEqual(summary(record), { ...NOTHING, excluded: 1 });
});

test('a Claude compaction between two prompts counts one expiry from the compaction time', () => {
  const lines = [
    claudePrompt(0, 'p1'),
    claudeResponse(1, { id: 'm1', input: 100, write5m: 300_000 }),
    ...claudeLinkedCompaction(2, 'c1', 'a-m1'),
    claudePrompt(60, 'p2'),
    claudeResponse(60, { id: 'm2', input: 5_000, write5m: 25_000 }),
  ];
  const record = indexed(lines, claudeReducer);

  assert.deepEqual(summary(record), { ...NOTHING, counts: { '5m': 1, '30m': 0, '1h': 0 }, longestGapMs: 58 * MINUTE });
  const [returned] = facts(record).returns;
  assert.equal(returned.visibleTurnId, 'claude-turn:2');
  assert.equal(returned.previousInputSide, null);
  assert.deepEqual(cacheExpiryExtraCost(facts(record), pricer), { dollars: null, status: 'unknown' });
  assert.deepEqual(
    record.cacheExpiry!.compactions.map((item) => [item.ordinal, item.at, item.contextBefore, item.contextAfter]),
    [[1, Date.parse(at(2)), 300_100, 30_000]],
  );

  // A slice that ends on the trailing compaction resumes from the saved ledger to the same answer.
  const storage = dir();
  const file = path.join(storage, 'source.jsonl');
  fs.writeFileSync(file, `${lines.slice(0, 4).join('\n')}\n`);
  const trailing = indexSpendFile(undefined, file, 'w', claudeReducer, Date.now(), stillClock).record;
  assert.deepEqual(trailing.cacheExpiry!.carry!.compaction, {
    ordinal: 1,
    at: Date.parse(at(2)),
    prefixTokens: 300_000,
  });
  saveSpendLedger(storage, 'w', [trailing]);
  const [restored] = loadSpendLedger(storage, 'w').files;
  assert.deepEqual(restored.cacheExpiry, trailing.cacheExpiry, 'the carry measured from a compaction loads again');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const resumed = indexSpendFile(restored, file, 'w', claudeReducer, Date.now() + 1, stillClock).record;
  assert.deepEqual(summary(resumed), summary(record));
  assert.deepEqual(resumed.cacheExpiry!.compactions, record.cacheExpiry!.compactions);
});

test('a Codex compaction between two turns counts one expiry from its own record', () => {
  const record = indexed(
    [
      codexMeta(),
      codexTaskStarted(1, 'turn-a'),
      codexTurnContext(1, 'turn-a', 'gpt-5.6-sol'),
      codexTokens(2, { input_tokens: 5_000, cache_write_input_tokens: 5_000, total_tokens: 5_000 }),
      codexCompacted(6),
      codexTaskStarted(40, 'turn-b'),
      codexTurnContext(40, 'turn-b', 'gpt-5.6-sol'),
      codexTokens(40, { input_tokens: 900, total_tokens: 5_900 }),
    ],
    codexReducer,
  );

  assert.deepEqual(summary(record), { ...NOTHING, counts: { '5m': 0, '30m': 1, '1h': 0 }, longestGapMs: 34 * MINUTE });
  assert.equal(facts(record).returns[0].previousInputSide, null, 'a Codex record names no cached prefix');
  assert.deepEqual(cacheExpiryExtraCost(facts(record), pricer), { dollars: null, status: 'unknown' });
});

test('a saved return without the cost-added fields keeps a deleted source and leaves its cost added unavailable', () => {
  const record = indexed(
    [
      claudePrompt(0, 'p1'),
      claudeResponse(1, { id: 'm1', input: 100, write1h: 4_000 }),
      claudePrompt(80, 'p2'),
      claudeResponse(80, { id: 'm2', input: 5_000, write1h: 1_000 }),
    ],
    claudeReducer,
  );
  const [returned] = record.cacheExpiry!.facts.returns;
  assert.equal(returned.previousInputSide, 4_100);
  assert.equal(returned.requestKey, 'claude:m2', 'the return names its request, which a Claude card matches');
  const { visibleTurnId: _turn, requestKey: _key, previousInputSide: _side, ...older } = returned;
  // A source deleted since an older parser generation saved it is never read again, so its
  // saved record is the only copy of its spend.
  const deleted: SpendFileIndex = {
    ...record,
    parserGeneration: 0,
    missingAt: Date.now(),
    cacheExpiry: {
      ...record.cacheExpiry!,
      facts: { ...record.cacheExpiry!.facts, returns: [older as typeof returned] },
    },
  };
  const storage = dir();
  saveSpendLedger(storage, 'w', [deleted]);
  const [loaded] = loadSpendLedger(storage, 'w').files;

  assert.ok(loaded, 'the saved ledger survived its own validation');
  assert.deepEqual(loaded.buckets, record.buckets);
  assert.deepEqual(facts(loaded).counts, facts(record).counts);
  assert.equal(facts(loaded).returns[0].visibleTurnId, null);
  assert.equal(facts(loaded).returns[0].requestKey, null);
  assert.equal(facts(loaded).returns[0].previousInputSide, null);
  assert.deepEqual(cacheExpiryExtraCost(facts(loaded), pricer), { dollars: null, status: 'unknown' });
});

test('removing an earlier copied compaction preserves the later cold return across saved seams', () => {
  const a = codexLeadingCompactionRecords({ gapMinutes: 10, prompt: false });
  const b = codexLeadingCompactionRecords({ duplicateBill: true });
  const later = b.records
    .slice(8)
    .map((row) =>
      JSON.parse(
        JSON.stringify(row).replaceAll(b.turnId, 'surviving-turn').replaceAll(b.responseId, 'surviving-response'),
      ),
    );
  const rows = [
    ...a.records,
    ...later,
    {
      type: 'turn_context',
      timestamp: '2026-10-30T03:30:00Z',
      payload: { turn_id: a.turnId, model: 'gpt-6.1-sol', current_date: '2026-10-28' },
    },
  ];
  const lines = rows.map((row) => JSON.stringify(row));
  const expected = indexed(lines, createCodexUsageLineReducer);
  const check = (record: SpendFileIndex) => {
    assert.equal(record.compactionCount, 1);
    assert.equal(facts(record).counts['30m'], 1);
    const returned = facts(record).returns.find((item) => item.requestKey === 'codex-response:surviving-response');
    assert.ok(returned);
    assert.equal(returned.previousInputSide, 360_000);
    assert.equal(returned.gapMs, Date.parse(b.records[10].timestamp) - 1 - Date.parse(a.records[5].timestamp));
    assert.equal(
      record.cacheExpiry!.compactionReturns!.find((item) => item.requestKey === returned.requestKey)!.ordinal,
      1,
    );
  };
  check(expected);
  const bounded = indexed(lines.slice(0, -1), createCodexUsageLineReducer);
  bounded.cacheExpiry!.compactionReturns = bounded.cacheExpiry!.compactionReturns!.filter((held) => held.ordinal !== 1);
  fs.appendFileSync(bounded.file, lines.at(-1)! + '\n');
  fs.utimesSync(bounded.file, BASE / 1000 + 2, BASE / 1000 + 2);
  const uncertain = indexSpendFile(
    bounded,
    bounded.file,
    'w',
    createCodexUsageLineReducer,
    BASE + 2,
    stillClock,
  ).record;
  assert.equal(facts(uncertain).counts['30m'], 0);
  assert.equal(facts(uncertain).unavailable, 1, 'missing ownership history cannot establish the ordinary predecessor');
  for (let seam = 1; seam < lines.length; seam++) {
    const folder = dir();
    const file = path.join(folder, 'source.jsonl');
    fs.writeFileSync(file, lines.slice(0, seam).join('\n') + '\n');
    fs.utimesSync(file, BASE / 1000, BASE / 1000);
    const first = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, BASE, stillClock).record;
    saveSpendLedger(folder, 'w', [first]);
    const restored = loadSpendLedger(folder, 'w').files[0];
    assert.ok(restored, `saved seam ${seam}`);
    fs.appendFileSync(file, lines.slice(seam).join('\n') + '\n');
    fs.utimesSync(file, BASE / 1000 + 1, BASE / 1000 + 1);
    const resumed = indexSpendFile(restored, file, 'w', createCodexUsageLineReducer, BASE + 1, stillClock).record;
    check(resumed);
    assert.deepEqual(resumed.cacheExpiry, expected.cacheExpiry, `seam ${seam}`);
    assert.deepEqual(resumed.lifetimeBuckets, expected.lifetimeBuckets, `bills ${seam}`);
  }
});

test('a resolved dedicated compaction with unknown lifetime qualifies the existing session count', () => {
  const known = codexLeadingCompactionRecords();
  const unknown = codexLeadingCompactionRecords({ prompt: false });
  const rows = unknown.records
    .slice(1)
    .map((row) =>
      JSON.parse(
        JSON.stringify(row)
          .replaceAll('gpt-6.1-sol', 'unknown-timing-model')
          .replaceAll(unknown.turnId, 'unknown-turn')
          .replaceAll(unknown.responseId, 'unknown-response')
          .replaceAll('previous', 'unknown-previous'),
      ),
    );
  const shift = Date.parse(known.records.at(-1)!.timestamp) - Date.parse(rows[0].timestamp) + 1_000;
  for (const row of rows) row.timestamp = new Date(Date.parse(row.timestamp) + shift).toISOString();
  const record = indexed(
    [...known.records, ...rows].map((row) => JSON.stringify(row)),
    createCodexUsageLineReducer,
  );
  assert.equal(facts(record).counts['30m'], 1);
  assert.equal(facts(record).unavailable, 1);
  const parts = record.lifetimeBuckets!.map((bucket) => sessionCostUsageOf({ bucket, role: 'main' }));
  const projection = sessionCostProjection(parts, false, {
    compactionCount: record.compactionCount!,
    expiry: facts(record),
  });
  assert.deepEqual(cacheExpiryReturnCount(facts(record)), { count: 1, atLeast: true });
  assert.ok(projection.stats[0].detailList);
});

test('removing a middle copied compaction keeps surrounding boundaries and accepts an ordinal reused by a new bill', () => {
  const first = codexLeadingCompactionRecords({ gapMinutes: 10, prompt: false });
  const rows = [...first.records];
  for (const [id, minutes] of [
    ['middle', 20],
    ['last', 364],
  ] as const) {
    const next = codexLeadingCompactionRecords({ gapMinutes: minutes, prompt: false });
    rows.push(
      ...next.records.slice(8).map((row) =>
        JSON.parse(
          JSON.stringify(row)
            .replaceAll(next.turnId, id)
            .replaceAll(next.responseId, id + '-response'),
        ),
      ),
    );
  }
  rows.push({
    type: 'turn_context',
    timestamp: '2026-10-30T03:30:00Z',
    payload: { turn_id: 'middle', model: 'gpt-6.1-sol', current_date: '2026-10-28' },
  });
  const final = codexLeadingCompactionRecords({ gapMinutes: 400, prompt: false });
  rows.push(
    ...final.records
      .slice(8)
      .map((row) =>
        JSON.parse(JSON.stringify(row).replaceAll(final.turnId, 'new').replaceAll(final.responseId, 'new-response')),
      ),
  );
  const record = indexed(
    rows.map((row) => JSON.stringify(row)),
    createCodexUsageLineReducer,
  );
  assert.equal(record.compactionCount, 3);
  assert.equal(facts(record).counts['30m'], 2);
  assert.deepEqual(
    record.cacheExpiry!.compactionReturns!.map((held) => [held.requestKey, held.ordinal]),
    [
      ['codex-response:leading-compaction-response', 1],
      ['codex-response:last-response', 2],
      ['codex-response:new-response', 3],
    ],
  );
  const last = facts(record).returns.find((item) => item.requestKey === 'codex-response:last-response')!;
  assert.equal(last.previousInputSide, null);
  assert.equal(
    last.gapMs,
    Date.parse(
      rows.find((row) => row.type === 'compacted' && row.payload.compaction_response_id === 'last-response')!.timestamp,
    ) - first.compactAt,
  );
});

test('GPT-6.2 unchanged native child warnings reprice at the Ultrafast boundary', () => {
  vi.useFakeTimers();
  const boundary = Date.parse('2027-03-01T08:00:00Z');
  vi.setSystemTime(boundary - 1);
  try {
    const main = indexed([claudePrompt(0, 'parent'), claudeResponse(1, { id: 'parent' })], claudeReducer);
    const opening = JSON.parse(codexMeta());
    opening.payload.parent_thread_id = 'parent';
    opening.payload.source = { subagent: { thread_spawn: { parent_thread_id: 'parent' } } };
    const child = indexed(
      [
        JSON.stringify(opening),
        codexTaskStarted(0, 'one'),
        codexSettings(0, 'ultrafast'),
        codexTurnContext(0, 'one', 'gpt-6.2-sol'),
        codexTokens(1, { input_tokens: 100000 }),
        codexTokens(32, { input_tokens: 100000 }, { input_tokens: 200000 }),
      ],
      codexReducer,
    );
    assert.equal(facts(child).counts['30m'], 1);
    const cache = sessionCacheFactsBySession(
      [main, child],
      [
        { sessionId: 'parent', file: main.file, primary: true },
        { sessionId: 'parent', file: child.file, primary: false },
      ],
    ).parent.expiry;
    const turn = { ...readSession(main.file, 'parent').turns[0], endedAt: BASE + 40 * MINUTE };
    const attribution = new ChildCacheExpiryAttribution();
    const quote = vi.fn<typeof publicProjectSpendPrice>(publicProjectSpendPrice);
    const read = () =>
      attribution.read([turn], { parent: cache }, Date.now(), new Map(), new Set(), quote).get(turnKey(turn))!;
    const before = read();
    assert.ok(Math.abs(before.dollars! - 0.57) < 1e-12);
    quote.mockClear();
    assert.equal(read().dollars, before.dollars);
    assert.equal(quote.mock.calls.length, 0, 'unchanged pricing repeated child quotes');
    vi.setSystemTime(boundary);
    const after = read();
    const fresh = cacheExpiryExtraCost(cache, publicProjectSpendPrice);
    assert.ok(Math.abs(fresh.dollars! - 1.14) < 1e-12);
    assert.equal(after.dollars, fresh.dollars, 'retained child warning disagrees with the current public price');
    assert.equal(after.status, fresh.status);
    assert.equal(quote.mock.calls.length, 2);
  } finally {
    vi.useRealTimers();
  }
});
