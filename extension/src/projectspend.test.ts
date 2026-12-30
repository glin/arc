import { codexLeadingCompactionRecords } from './turnfixtures';
import { syncBuiltinESMExports } from 'node:module';
import { describe, test, vi, onTestFinished } from 'vitest';
import { IntegrityScheduler } from './scheduler';
import { publicPricingValidUntil } from './pricing';
import {
  costStateDependency,
  costStateIdentity,
  matchingCostSupplementSteps,
  materializeCostAllocation,
  type Allocation,
  costStateNeedsReplacement,
  reconcileClaudeCostState,
  CLAUDE_COST_STATE_SNAPSHOTS,
  CLAUDE_COST_STATE_MODELS,
  type ClaudeCostProgress,
  validClaudeCostProgress,
  CLAUDE_COST_STATE_BYTES,
} from './claudecoststate';
import * as claudeAccounting from './claudecoststate';
import { ClaudeCostStateQueue } from './claudecostqueue';
import * as modelIdentity from './domain/model-identity';
import { costModelIdentity, normalizeModelIdentity } from './domain/model-identity';
import { claudeCostState } from './turnfixtures';
import {
  ClaudeCostStateDependencyIndex,
  claudeCostStateDependencies,
  invalidateClaudeCostSupplements,
} from './projectspend';
import assert from 'node:assert';
import { parseSpendLedger } from './projectspendstate';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import * as ts from '../test/source-parser.mjs';
import { revisionOf as fileRevisionOf } from './transcript';
import { isCompressedRollout } from './compressedrollouts';
import {
  PROJECT_SPEND_INTEGRITY_MILLISECONDS,
  PROJECT_SPEND_SAVE_MAX_MS,
  PROJECT_SPEND_SAVE_MS,
  PROJECT_SPEND_HELD_LINE_BYTES,
  PROJECT_SPEND_PARSER_GENERATIONS,
  spendLedgerFile,
  spendParserCurrent,
  spendRecordHoldsLongLine,
  releaseSpendHeldLine,
  sessionCacheFactsBySession,
  SessionFiguresCache,
  aggregateUsageEvents,
  cacheExpiryExtraCost,
  discoverClaudeSessionSpendSources,
  claudeSessionSpendSourceSteps,
  discoverClaudeSpendSources,
  discoverCodexSessionSpendSources,
  discoverCodexSpendSources,
  formatProjectCost,
  indexSpendFile,
  createSpendLineScan,
  localDate,
  invalidateSpendFileNormalization,
  loadSpendLedger,
  compressedSpendDisplayFiles,
  normalizeSpendFile,
  spendFileName,
  spendRecordTotal,
  spendDisplayRecord,
  type CompressedSpendCandidate,
  normalizeWorkspace,
  prepareProjectSpendView,
  completeProjectSpendDisplayFiles,
  projectSpendDisplayFiles,
  projectSpendHistoryCutoff,
  projectSpendOfferDecision,
  projectSpendSourceOfferDue,
  projectSpendWindows,
  truncateProjectSpendView,
  pruneSpendFiles,
  pruneSpendFilesWithResult,
  publicProjectSpendPrice,
  saveSpendLedger,
  saveSpendLedgerAsync,
  snapshotSpendLedger,
  spendLedgerPieces,
  SpendLedgerDuplicatePath,
  SpendLedgerSaveQueue,
  SpendCoverage,
  NewSessionSpendSources,
  SessionSpendSourceIndex,
  sessionLifetimeDisplayFiles,
  sessionRailFactsBySession,
  sessionSpendBySession,
  sessionSpendPartsBySession,
  spendSourceHeld,
  withDispatchedSpendSources,
  dispatchedSpendPartsBySession,
  type SessionSpendPart,
  type SessionSpendCoverage,
  sessionTurnStatsBySession,
  spendFileIsClaudeChild,
  spendRecordAgent,
  spendRecordChangesRail,
  spendRecordHasLifetimeFacts,
  SUBAGENT_DIRECTORY_SETTLE_MS,
  SubagentDirectoryCache,
  type ProjectUsageBucket,
  type SessionSpendSource,
  type SpendChildFile,
  type SpendSessionFile,
  type SpendFileIndex,
  type SpendRecordView,
  type SpendSourcePending,
  type UsageEvent,
  type UsageCounts,
  type UsageReducerFactory,
} from './projectspend.ts';
import { RETAINED_COMPACTIONS, RETAINED_REQUESTS, retainedParserPayload } from './parserstate.ts';
import {
  CLAUDE_COMPACTION_INSTRUCTION_TOKENS,
  CLAUDE_COMPACTION_SUMMARY_CHARS_PER_TOKEN,
  estimateCompactionCost,
  estimateCost,
  MODEL_DEFINITIONS,
  type ModelDefinition,
} from './pricing.ts';
import {
  readClaudeHistoryPage,
  readClaudeHistoryPageAsync,
  readClaudeSessionIncremental,
  readClaudeSessionIncrementalAsync,
} from './claudehistory.ts';
import { idleCompactionUuid } from './claudecompactionmark.ts';
import { claudeCompactCommandRecords } from './turnfixtures.ts';
import {
  costDetail,
  sessionCompactionContextDetail,
  sessionCostProjection,
  sessionCostUsageOf,
  toCompactionCard,
  turnCost,
} from './turncard.ts';
import { dispatchedParents, sessionParentIndex } from './turnrail.ts';
import {
  COMPACTION_SAMPLES,
  ADVISOR_MODEL,
  ADVISOR_MODEL_USAGE,
  advisorIteration,
  advisorProbeRecords,
  advisorResponseRecords,
  MIXED_PASS_ITERATIONS,
  PER_PASS_ITERATIONS,
  claudeCompactionTranscript,
  previousContextOf,
  subagent,
  turn,
  type ClaudeCompactionTranscriptOptions,
  CLAUDE_CLI_SESSION,
  claudeCliExecution,
  claudeCliRollout,
} from './turnfixtures.ts';
import {
  claudeUsage,
  createClaudeUsageLineReducer,
  emptyClaudeUsageReducerState,
  readClaudeAgentSpend,
  readSession,
  type ClaudeUsageReducerState,
  type Compaction,
  type SessionRead,
  projectSlug,
  sessionFilesFor,
} from './transcript.ts';
import { addUsageTools, emptyUsage } from './agentspend.ts';
import { CODEX_USAGE_ASSOCIATION_LIMIT, createCodexUsageLineReducer, emptyCodexUsageReducerState } from './codex.ts';
import { tempDir } from './temproot.ts';
import { STREAMED_WRITE_UNITS } from './atomicfile.ts';

const dir = () => tempDir('project-spend-');

// Fails with `message` when `wait` has not settled within four seconds.
function within<T>(wait: Promise<T>, message: string): Promise<T> {
  const signal = AbortSignal.timeout(4_000);
  return Promise.race([
    wait,
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new assert.AssertionError({ message })), { once: true }),
    ),
  ]);
}
const usage = () => ({
  input: 1,
  cacheWrite1h: 0,
  cacheWrite5m: 0,
  cacheWrite30m: 0,
  cacheRead: 0,
  output: 1,
  thinking: 0,
});
const event = (timestamp: number, more: Partial<UsageEvent> = {}): UsageEvent => ({
  timestamp,
  agent: 'Claude',
  provider: 'anthropic',
  model: 'model',
  contextWindow: null,
  billingClass: 'metered',
  inferenceClass: null,
  serviceTier: null,
  reportedCost: null,
  usage: usage(),
  requestKey: null,
  ...more,
});
const reducer: UsageReducerFactory<ClaudeUsageReducerState> = (state) => {
  let lines = state?.closedTurns ?? 0;
  return {
    parserKind: 'claude',
    pushLine(line) {
      lines++;
      return line ? [JSON.parse(line) as UsageEvent] : [];
    },
    snapshot: () => ({
      seenRequestKeys: [],
      closedTurns: lines,
      openTurn: false,
      openTurnAnswered: false,
      compactionCount: 0,
      recentCompactions: [],
      visibleTurns: 0,
      firstTurnAt: null,
      currentTurnStartedAt: null,
      currentTurnEndedAt: null,
      currentTurnOutcome: null,
    }),
  };
};

test('the spend-source census stops between parents and answers what the synchronous census answers', () => {
  const parents = ['a', 'b', 'c'].map((sessionId) => ({ sessionId, file: `${sessionId}.jsonl` }));
  const reader = { files: () => [] };
  const steps = claudeSessionSpendSourceSteps(parents, reader);
  let stops = 0;
  let step = steps.next();
  while (!step.done) {
    stops += 1;
    step = steps.next();
  }
  assert.equal(stops, parents.length, 'the census ran more than one parent without a stop');
  assert.deepEqual(step.value, discoverClaudeSessionSpendSources(parents, reader));
});

test('a cold archived source gains terminal usage after a missed watcher append', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-10-21T12:00:00Z'));
    const root = tempDir('spend-cold-resume-');
    const file = path.join(root, 'session.jsonl');
    const at = Date.now();
    fs.writeFileSync(file, JSON.stringify(event(at, { reportedCost: 1 })) + '\n');
    fs.utimesSync(file, (at - 8 * 86_400_000) / 1000, (at - 8 * 86_400_000) / 1000);
    let record = indexSpendFile(undefined, file, root, reducer, at).record;
    let checks = 0;
    const scheduler = new IntegrityScheduler(
      async (files, current) => {
        for (const source of files) {
          await fs.promises.stat(source);
          if (!current()) return;
          record = indexSpendFile(record, source, root, reducer).record;
          checks++;
        }
      },
      () => {},
    );
    scheduler.update([{ file, warm: false }]);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(1);
    fs.appendFileSync(file, JSON.stringify(event(at + 1000, { reportedCost: 2 })) + '\n');
    fs.utimesSync(file, (at + 1000) / 1000, (at + 1000) / 1000);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await vi.waitFor(() => assert.equal(checks, 1));
    assert.equal(
      record.buckets.reduce((sum, bucket) => sum + (bucket.reportedCost ?? 0), 0),
      3,
    );
    scheduler.pause();
  } finally {
    vi.useRealTimers();
  }
});

test.each(['EACCES', 'EPERM', 'EBUSY', 'EIO'])(
  'a %s source check retains completed spend without reporting absence',
  (code) => {
    const root = tempDir('spend-locked-');
    const file = path.join(root, 'session.jsonl');
    fs.writeFileSync(file, '');
    const previous = indexSpendFile(undefined, file, root, reducer, 100).record;
    const stat = vi.spyOn(fs, 'statSync').mockImplementation(() => {
      throw Object.assign(new Error(code), { code });
    });
    try {
      const result = indexSpendFile(previous, file, root, reducer, 200);
      assert.equal(result.record, previous);
      assert.equal(result.record.missingAt, undefined);
      assert.equal(result.stateChanged, false);
      assert.equal(result.found, false);
    } finally {
      stat.mockRestore();
    }
  },
);
const stamp = (value: string) => new Date(value).getTime();

test('literal native spend generation 30 rebuilds an unchanged zero-usage decision', () => {
  const folder = dir();
  const file = path.join(folder, 'native.jsonl');
  const at = (second: number) => new Date(Date.UTC(2026, 8, 26, 0, 0, second)).toISOString();
  const records = [
    {
      type: 'session_meta',
      timestamp: at(10),
      payload: {
        id: 'native',
        session_id: 'parent',
        parent_thread_id: 'parent',
        timestamp: at(0),
        model_provider: 'openai',
        thread_source: 'subagent',
        source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } },
      },
    },
    {
      type: 'event_msg',
      timestamp: at(11),
      payload: { type: 'task_started', turn_id: 'own', started_at: stamp(at(1)) / 1000 },
    },
    { type: 'turn_context', timestamp: at(12), payload: { turn_id: 'own', model: 'gpt-6-astra', effort: 'high' } },
    {
      type: 'event_msg',
      timestamp: at(13),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 1000, output_tokens: 100 },
        },
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const current = indexSpendFile(undefined, file, 'workspace', createCodexUsageLineReducer, 1).record;
  const state = structuredClone(current.parserState as ReturnType<typeof emptyCodexUsageReducerState>);
  state.openingTimestamp = stamp(at(10));
  state.currentTurnCopied = true;
  state.copiedTurnIds.own = true;
  state.nativeSpawnedAt = null;
  const stale = {
    ...current,
    parserGeneration: 30,
    buckets: [],
    lifetimeBuckets: [],
    turnCount: 0,
    firstTurnAt: null,
    lastTurnAt: null,
    newestTurnStartedAt: null,
    outcome: null,
    parserState: state,
  };
  const result = indexSpendFile(stale, file, 'workspace', createCodexUsageLineReducer, 2);
  assert.equal(result.rebuilt, true);
  assert.deepEqual(result.record.lifetimeBuckets, current.lifetimeBuckets);
  assert.equal(result.record.turnCount, 1);
  const targetState = emptyCodexUsageReducerState('openai', stamp(at(10)), 'native');
  Object.assign(targetState, {
    currentTurnId: 'own',
    currentTurnCopied: true,
    recentTurnIds: ['own'],
    seenTurnIds: { own: true },
    copiedTurnIds: { own: true },
  });
  const frozenTargetState = { ...targetState } as Record<string, unknown>;
  for (const key of ['nativeSpawnedAt', 'pendingOwnership', 'currentTurnRepeated']) delete frozenTargetState[key];
  for (const parserGeneration of [31, 32]) {
    const targetResult = indexSpendFile(
      {
        ...stale,
        parserGeneration,
        parserState: frozenTargetState as unknown as ReturnType<typeof emptyCodexUsageReducerState>,
      },
      file,
      'workspace',
      createCodexUsageLineReducer,
      2,
    );
    assert.equal(targetResult.rebuilt, true, `generation ${parserGeneration} kept the unchanged native source empty`);
    assert.deepEqual(targetResult.record.lifetimeBuckets, current.lifetimeBuckets);
    assert.equal(targetResult.record.turnCount, 1);
  }
});

test('saved spend buckets keep subagent wait requests across a reload', () => {
  const folder = dir();
  const file = path.join(folder, 'rollout-2026-09-26T00-00-00-waits.jsonl');
  const at = (second: number) => new Date(Date.UTC(2026, 8, 26, 0, 0, second)).toISOString();
  const usage = (input: number) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: 10 });
  const bill = (second: number, response: string, input: number) => ({
    type: 'token_usage_record',
    timestamp: at(second),
    payload: { thread_id: 'waits', turn_id: 'turn', response_id: response, usage: usage(input) },
  });
  const snapshot = (second: number, input: number) => ({
    type: 'event_msg',
    timestamp: at(second),
    payload: { type: 'token_count', info: { last_token_usage: usage(input), total_token_usage: usage(input) } },
  });
  const records = [
    { type: 'session_meta', timestamp: at(0), payload: { id: 'waits', source: 'cli', model_provider: 'openai' } },
    { type: 'event_msg', timestamp: at(1), payload: { type: 'task_started', turn_id: 'turn' } },
    { type: 'turn_context', timestamp: at(2), payload: { turn_id: 'turn', model: 'gpt-6-sol' } },
    bill(3, 'issuer', 1000),
    { type: 'response_item', timestamp: at(4), payload: { type: 'function_call', name: 'wait_agent', call_id: 'w' } },
    {
      type: 'response_item',
      timestamp: at(5),
      payload: { type: 'function_call_output', call_id: 'w', output: '{"timed_out":true}' },
    },
    snapshot(6, 1000),
    bill(7, 'reader', 2000),
    snapshot(8, 2000),
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const current = indexSpendFile(undefined, file, 'workspace', createCodexUsageLineReducer, Date.parse(at(9))).record;
  const waits = (buckets: readonly ProjectUsageBucket[] | undefined) => buckets?.map((bucket) => bucket.waits);
  const expected = [
    { requests: 1, timedOut: 1, tools: { wait_agent: 1 }, usage: { ...current.buckets[0].waits!.usage } },
  ];
  assert.deepEqual(waits(current.buckets), expected);
  assert.equal(expected[0].usage.input, 2000);
  // The request that read the wait return holds it as its one tool result.
  const tools = (buckets: readonly ProjectUsageBucket[] | undefined) => buckets?.map((bucket) => bucket.tools);
  assert.deepEqual(tools(current.buckets), [
    { requests: 1, kinds: { wait: { requests: 1, usage: { ...current.buckets[0].waits!.usage } } } },
  ]);
  saveSpendLedger(folder, 'workspace', [current]);
  const [loaded] = loadSpendLedger(folder, 'workspace').files;
  assert.deepEqual(waits(loaded.buckets), expected);
  assert.deepEqual(waits(loaded.lifetimeBuckets), expected);
  assert.deepEqual(tools(loaded.buckets), tools(current.buckets));
  assert.deepEqual(tools(loaded.lifetimeBuckets), tools(current.buckets));
});

test('saved spend buckets load after a correction retracts fractional tool usage', () => {
  const folder = dir();
  const file = path.join(folder, 'rollout-2026-09-26T00-00-00-retract.jsonl');
  const at = (second: number) => new Date(Date.UTC(2026, 8, 26, 0, 0, second)).toISOString();
  const records = [
    { type: 'session_meta', timestamp: at(0), payload: { id: 'retract', source: 'cli', model_provider: 'openai' } },
    { type: 'event_msg', timestamp: at(1), payload: { type: 'task_started', turn_id: 'turn' } },
    { type: 'turn_context', timestamp: at(2), payload: { turn_id: 'turn', model: 'gpt-6-sol' } },
    {
      type: 'token_usage_record',
      timestamp: at(3),
      payload: {
        thread_id: 'retract',
        turn_id: 'turn',
        response_id: 'only',
        usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 },
      },
    },
    {
      type: 'event_msg',
      timestamp: at(4),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 },
          total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 },
        },
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const current = indexSpendFile(undefined, file, 'workspace', createCodexUsageLineReducer, Date.parse(at(9))).record;
  const toolResults = ['file read', 'search', 'git'];
  const request = (requests: number, input: number, cacheRead: number) => ({
    toolResults,
    usage: { requests, input, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead, output: 0, thinking: 0 },
  });
  for (const bucket of [current.buckets[0], current.lifetimeBuckets![0]]) {
    for (let index = 0; index < 12; index++) addUsageTools(bucket, request(1, 0, 1));
    addUsageTools(bucket, request(1, 30, 0));
    for (let index = 0; index < 12; index++) addUsageTools(bucket, request(-1, 0, -1));
  }
  const kinds = current.buckets[0].tools!.kinds;
  assert.deepEqual(Object.keys(kinds).sort(), ['file read', 'git', 'search']);
  for (const part of Object.values(kinds)) assert.equal(part.usage.cacheRead, 0);
  saveSpendLedger(folder, 'workspace', [current]);
  const [loaded] = loadSpendLedger(folder, 'workspace').files;
  assert.deepEqual(loaded?.buckets[0].tools, current.buckets[0].tools);
});

test('unconfirmed native spend keeps project totals unknown through a saved checkpoint', () => {
  const folder = dir();
  const file = path.join(folder, 'native.jsonl');
  const at = (second: number) => new Date(Date.UTC(2026, 8, 26, 0, 0, second)).toISOString();
  const records = [
    {
      type: 'session_meta',
      timestamp: at(10),
      payload: {
        id: 'native',
        session_id: 'parent',
        parent_thread_id: 'parent',
        timestamp: new Date(stamp(at(0)) + 750).toISOString(),
        model_provider: 'openai',
        thread_source: 'subagent',
        source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } },
      },
    },
    {
      type: 'event_msg',
      timestamp: at(11),
      payload: { type: 'task_started', turn_id: 'own', started_at: stamp(at(0)) / 1000 },
    },
    { type: 'turn_context', timestamp: at(12), payload: { turn_id: 'own', model: 'gpt-6-astra', effort: 'high' } },
    {
      type: 'event_msg',
      timestamp: at(13),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 1000, output_tokens: 100 },
        },
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const current = indexSpendFile(undefined, file, 'workspace', createCodexUsageLineReducer, stamp(at(14))).record;
  saveSpendLedger(folder, 'workspace', [current]);
  const loaded = loadSpendLedger(folder, 'workspace').files;
  assert.equal(loaded.length, 1);
  const view = prepareProjectSpendView(loaded, publicProjectSpendPrice, { now: stamp(at(14)) });
  assert.equal(view.windows[0].dollars, null);
  assert.equal(view.windows[0].status, 'unknown');
  // Push the unconfirmed opening request beyond the reducer's association horizon.
  const later = Array.from({ length: CODEX_USAGE_ASSOCIATION_LIMIT + 1 }, (_, ordinal) => {
    const turnId = `later-${ordinal}`;
    return [
      { type: 'event_msg', timestamp: at(20 + ordinal), payload: { type: 'task_started', turn_id: turnId } },
      { type: 'turn_context', timestamp: at(20 + ordinal), payload: { turn_id: turnId, model: 'gpt-6-astra' } },
      {
        type: 'event_msg',
        timestamp: at(20 + ordinal),
        payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 2000, output_tokens: 100 } } },
      },
      { type: 'event_msg', timestamp: at(20 + ordinal), payload: { type: 'task_complete', turn_id: turnId } },
    ];
  }).flat();
  fs.appendFileSync(file, later.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const evicted = indexSpendFile(current, file, 'workspace', createCodexUsageLineReducer, stamp(at(100))).record;
  assert.ok(evicted.lifetimeBuckets!.some((bucket) => bucket.incomplete));
  saveSpendLedger(folder, 'workspace', [evicted]);
  const restored = loadSpendLedger(folder, 'workspace').files;
  assert.equal(restored.length, 1);
  const sources = [{ sessionId: 'native', file, primary: true }];
  const coverage = new Map<string, SessionSpendCoverage>();
  const parts = sessionSpendPartsBySession(restored, sources, undefined, undefined, coverage).native;
  assert.equal(
    parts.reduce((sum, part) => sum + part.bucket.usage.input, 0),
    2000 * (CODEX_USAGE_ASSOCIATION_LIMIT + 1),
  );
  assert.equal(sessionCostProjection(parts.map(sessionCostUsageOf), coverage.get('native')).total.partial, true);
});

test('spend path normalization resolves the same input only once', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, '');
  const nativeRealpath = fs.realpathSync.native;
  let realpathCalls = 0;
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((candidate: fs.PathLike) => {
    realpathCalls++;
    return nativeRealpath(candidate);
  });

  assert.equal(normalizeSpendFile(file), normalizeSpendFile(file));
  assert.equal(realpathCalls, 1);
});

test('missing source validation invalidates its normalized path', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, '');
  const nativeRealpath = fs.realpathSync.native;
  let realpathCalls = 0;
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((candidate: fs.PathLike) => {
    realpathCalls++;
    return nativeRealpath(candidate);
  });

  normalizeSpendFile(file);
  fs.unlinkSync(file);
  assert.equal(indexSpendFile(undefined, file, 'w', reducer, 1).found, false);
  fs.writeFileSync(file, '');
  normalizeSpendFile(file);
  assert.equal(realpathCalls, 2);
  invalidateSpendFileNormalization(file);
  normalizeSpendFile(file);
  assert.equal(realpathCalls, 3);
});

// Calculate one session's lifetime figures from its spend sources.
function sessionFactsOf(
  sessionId: string,
  files: readonly SpendRecordView[],
  sources: readonly SessionSpendSource[],
  pending?: (file: string, record: SpendRecordView | undefined) => boolean,
) {
  const awaiting = new Set<string>();
  const parts = sessionSpendPartsBySession(files, sources, awaiting, pending)[sessionId];
  const turns = sessionTurnStatsBySession(files, sources)[sessionId];
  const cache = sessionCacheFactsBySession(files, sources)[sessionId];
  return parts || turns || cache
    ? { parts: parts ?? null, awaiting: awaiting.has(sessionId), turns: turns ?? null, cache: cache ?? null }
    : undefined;
}

// Recalculate lifetime figures for all sessions from the complete project sources.
function projectFactsOf(
  files: readonly SpendFileIndex[],
  sources: readonly SessionSpendSource[],
  pending?: () => boolean,
) {
  const awaiting = new Set<string>();
  const parts = sessionSpendPartsBySession(files, sources, awaiting, pending);
  const turns = sessionTurnStatsBySession(files, sources);
  const cache = sessionCacheFactsBySession(files, sources);
  const ids = new Set([...Object.keys(parts), ...Object.keys(turns), ...Object.keys(cache)]);
  return Object.fromEntries(
    [...ids].map((id) => [
      id,
      { parts: parts[id] ?? null, awaiting: awaiting.has(id), turns: turns[id] ?? null, cache: cache[id] ?? null },
    ]),
  );
}

function sessionFiguresReader() {
  const cache = new SessionFiguresCache<NonNullable<ReturnType<typeof sessionFactsOf>>, object>();
  const calculated: string[] = [];
  const projected: unknown[] = [];
  const read = (
    files: readonly SpendFileIndex[],
    sources: readonly SessionSpendSource[],
    pending?: (file: string, record: SpendRecordView | undefined) => boolean,
    input?: unknown,
  ) =>
    cache.read(
      files,
      sources,
      (sessionId, own, from, reads) => {
        calculated.push(sessionId);
        return sessionFactsOf(sessionId, own, from, reads);
      },
      (figures) => Object.fromEntries(figures),
      pending,
      input === undefined
        ? undefined
        : {
            input,
            project: (figures) => {
              projected.push(input);
              return figures;
            },
          },
    );
  return { read, calculated, projected };
}

function lifetimeRecord(file: string, tokens: number, whole = true): SpendFileIndex {
  return {
    file,
    workspace: 'w',
    size: tokens,
    mtimeMs: tokens,
    offset: tokens,
    trailing: '',
    buckets: [],
    lifetimeBuckets: [{ agent: 'claude', model: 'm', usage: { input: tokens } } as unknown as ProjectUsageBucket],
    turnCount: tokens,
    compactionCount: 0,
    firstTurnAt: 1,
    lastTurnAt: tokens,
    cacheExpiry: {
      facts: {
        counts: { '5m': tokens, '30m': 0, '1h': 0 },
        longestGapMs: null,
        returns: [],
        excluded: 0,
        unavailable: 0,
        truncated: false,
      },
      compactions: [],
    } as unknown as SpendFileIndex['cacheExpiry'],
    indexedAt: tokens,
    complete: whole,
  };
}

test('coverage retains a checked revision until its replacement publishes', () => {
  const coverage = new SpendCoverage();
  const shown = lifetimeRecord('a', 1);
  const replacement = lifetimeRecord('a', 2);
  coverage.discover(['a'], 300);
  coverage.account('a', true);
  coverage.publish();
  coverage.set(shown, 100);
  coverage.set(replacement, 200);
  Array.from(coverage.prepare([shown], () => false));
  assert.equal(coverage.oldest(null), 100, 'a newer revision erased the build input check');
  assert.equal(coverage.get(shown), 100, 'a newer revision erased the build input check');
  assert.equal(coverage.get(replacement), 200);

  Array.from(coverage.prepare([replacement]));
  assert.equal(coverage.oldest(null), 200);
  assert.equal(coverage.get(shown), undefined, 'a current build kept an obsolete revision check');
});

test('coverage advances when three replaced builds include the joined file', () => {
  const coverage = new SpendCoverage();
  const shown = lifetimeRecord('a', 1);
  const added = lifetimeRecord('b', 1);
  const retired = lifetimeRecord('c', 1);
  coverage.discover(['a', 'c'], 100);
  coverage.set(shown, 100);
  coverage.set(retired, 100);
  coverage.account('a');
  coverage.account('c');
  coverage.publish();
  Array.from(coverage.prepare([shown, retired]));
  const previous = coverage.oldest(null);
  assert.equal(previous, 100);

  const beforeJoin = coverage.publishedMembership;
  coverage.discover(['a', 'b'], 500);
  coverage.account('b');
  coverage.publish();
  coverage.set(shown, 500);
  coverage.set(added, 200);
  let visible = true;
  const preparing = coverage.prepare([shown, retired], () => visible, beforeJoin);
  assert.equal(preparing.next().done, false);
  assert.equal(preparing.next().done, false);
  visible = false;
  Array.from(preparing);
  assert.equal(coverage.oldest(previous), 100, 'the old list advanced the age for new membership');
  coverage.account('a');
  assert.equal(coverage.oldest(previous), 100, 'the old list cleared the pending publication');

  let files = [shown, added];
  for (const at of [200, 300, 400]) {
    const membership = coverage.publishedMembership;
    visible = true;
    const preparing = coverage.prepare(files, () => visible, membership);
    assert.equal(preparing.next().done, false);
    const next = lifetimeRecord('b', at);
    coverage.set(next, at + 100);
    files = [shown, next];
    visible = false;
    Array.from(preparing);
    assert.equal(coverage.oldest(previous), at, 'the replaced build left the age on the former membership');
    assert.equal(coverage.get(retired), 100, 'the replaced list pruned the latest check of a retired file');
  }

  const beforeRemoval = coverage.publishedMembership;
  coverage.discover(['a'], 600);
  coverage.account('a', true);
  Array.from(coverage.prepare(files, () => false, beforeRemoval));
  assert.equal(coverage.oldest(previous), 500, 'the replaced build rolled back displayed membership');

  Array.from(coverage.prepare(files));
  assert.equal(coverage.oldest(previous), 500);
  assert.equal(coverage.get(retired), undefined);
});

test('held lifetime figures copy the record list, which the ledger edits in place', () => {
  const { read, calculated } = sessionFiguresReader();
  const sources: SessionSpendSource[] = [{ sessionId: 'a', file: 'a.jsonl', primary: true }];
  const files = [lifetimeRecord('a.jsonl', 1)];
  const first = read(files, sources);
  assert.equal(read([files[0]], sources), first);
  files[0] = lifetimeRecord('a.jsonl', 2);
  assert.notEqual(read(files, sources), first);
  assert.deepEqual(calculated, ['a', 'a']);
});

// Model display names change the figures without a record change. New names run only the last
// step again, over the held figures, so no session is calculated again.
test('held lifetime figures project again without a calculation when the projection input changes', () => {
  const { read, calculated, projected } = sessionFiguresReader();
  const sources: SessionSpendSource[] = [{ sessionId: 'a', file: 'a.jsonl', primary: true }];
  const files = [lifetimeRecord('a.jsonl', 1)];
  const names = new Map([['claude-fable-5-1', 'Fable 5.1']]);
  const renamed = new Map(names);
  const first = read(files, sources, undefined, names);
  assert.equal(read(files, sources, undefined, names), first);
  const second = read(files, sources, undefined, renamed);
  assert.notEqual(second, first, 'new names kept the assembled figures');
  assert.equal(read(files, sources, undefined, renamed), second);
  assert.deepEqual(calculated, ['a'], 'new names calculated the session again');
  assert.deepEqual(projected, [names, renamed]);
});

test('shared child supplements reject either parent-child recency direction after the child changes', () => {
  const now = stamp('2026-08-31T12:00:00');
  const [bucket] = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const supplement = (parent: SpendFileIndex, child: SpendFileIndex) => ({
    identity: `${parent.file}:${child.file}`,
    dependencies: [costStateDependency(parent), costStateDependency(child, 1)],
    snapshots: [],
    lifetime: [],
    dated: [bucket],
    lifetimeAllocations: [],
    datedAllocations: [],
  });
  for (const [parentMtime, childMtime] of [
    [2, 1],
    [1, 2],
  ]) {
    const child = lifetimeRecord('shared-child.jsonl', childMtime);
    const left = lifetimeRecord(`left-${parentMtime}-${childMtime}.jsonl`, parentMtime);
    const right = lifetimeRecord(`right-${parentMtime}-${childMtime}.jsonl`, parentMtime + 10);
    const files = [
      { ...left, costStateSupplement: supplement(left, child) },
      { ...right, costStateSupplement: supplement(right, child) },
      child,
    ];
    const price = () => ({
      dollars: 1,
      source: 'test',
      effectiveDate: null,
      estimated: false,
      provenance: 'public' as const,
    });
    const dependencySteps = matchingCostSupplementSteps(
      files[0].costStateSupplement,
      new Map(files.map((file) => [file.file, file])),
    );
    assert.equal(dependencySteps.next().done, false);
    assert.equal(dependencySteps.next().done, false);
    assert.deepEqual(dependencySteps.next(), { done: true, value: true });
    assert.equal(prepareProjectSpendView(files, price, { now }).windows[1].dollars, 2);
    const changed = files.map((file) => (file.file === child.file ? { ...file, mtimeMs: file.mtimeMs + 1 } : file));
    assert.equal(prepareProjectSpendView(changed, price, { now }).windows[1].dollars, 0);
  }
});

// Queue changes recalculate sessions with unread dispatched sources. Other unread sources retain their existing figures.

test('a source the ledger queues or lets go recalculates only the sessions it was dispatched to', () => {
  const { read, calculated } = sessionFiguresReader();
  const sources: SessionSpendSource[] = [
    { sessionId: 'parent', file: 'parent.jsonl', primary: true },
    { sessionId: 'parent', file: 'child.jsonl', primary: false, dispatchedFrom: 'child' },
    { sessionId: 'other', file: 'other.jsonl', primary: true },
    { sessionId: 'other', file: 'other-agent.jsonl', primary: false },
    { sessionId: 'quiet', file: 'quiet.jsonl', primary: true },
  ];
  const files = ['parent.jsonl', 'other.jsonl', 'quiet.jsonl'].map((file) => lifetimeRecord(file, 1));
  // The ledger queues a file under its resolved path.
  const queued = new Set(['child.jsonl', 'other-agent.jsonl'].map(normalizeSpendFile));
  const pending = (file: string) => queued.has(file);
  const first = read(files, sources, pending) as Record<string, { awaiting: boolean }>;
  assert.equal(first.parent.awaiting, true, 'a queued dispatched source left its parent whole');
  assert.deepEqual(calculated.splice(0), ['parent', 'other', 'quiet']);
  assert.equal(read(files, sources, pending), first, 'an unchanged queue moved the figures');
  queued.delete(normalizeSpendFile('other-agent.jsonl'));
  assert.equal(read(files, sources, pending), first, 'a queue change no dispatched source sees moved the figures');
  queued.delete(normalizeSpendFile('child.jsonl'));
  const settled = read(files, sources, pending) as Record<string, { awaiting: boolean }>;
  assert.equal(settled.parent.awaiting, false, 'a dispatched source the ledger let go kept its parent a lower bound');
  assert.deepEqual(calculated, ['parent'], 'a queue change recalculated a session with no unread dispatched source');
});

// A partially read dispatched source marks its parent while queued. An unfinished last line keeps that mark until it falls outside the history limit.

test('a dispatched source read in part lets its parent go once the ledger stops queueing it', () => {
  const sources: SessionSpendSource[] = [
    { sessionId: 'parent', file: 'parent.jsonl', primary: true },
    { sessionId: 'parent', file: 'child.jsonl', primary: false, dispatchedFrom: 'child' },
  ];
  const child = lifetimeRecord('child.jsonl', 7);
  for (const [state, record, cutoff, held] of [
    ['went away during a read', { ...child, complete: false, scanOffset: 3, missingAt: 1 }, null, false],
    ['the history limit now skips', { ...child, complete: false, scanOffset: 3 }, null, false],
    ['is still being written', { ...child, trailing: '{"type":' }, null, true],
    ['stopped mid-line before the history limit', { ...child, trailing: '{"type":' }, child.mtimeMs + 1, false],
  ] as const) {
    const { read } = sessionFiguresReader();
    const files = [lifetimeRecord('parent.jsonl', 1), record];
    let queued = true;
    const pending = (file: string, found: SpendRecordView | undefined) =>
      spendSourceHeld(found, queued && file.endsWith('child.jsonl'), cutoff);
    type Figures = Record<string, { awaiting: boolean; parts: readonly unknown[] | null }>;
    const reading = (read(files, sources, pending) as Figures).parent;
    assert.equal(reading.awaiting, true, `a queued child that ${state} left its parent whole`);
    assert.equal(reading.parts?.length, 1, `the parent counted a queued child that ${state}`);
    queued = false;
    const settled = (read(files, sources, pending) as Figures).parent;
    assert.equal(settled.awaiting, held, `the parent's mark after the queue cleared, for a child that ${state}`);
    assert.equal(
      settled.parts?.length,
      held ? 1 : 2,
      `the parent's parts after the queue cleared, for a child that ${state}`,
    );
  }
});

test('a grown transcript recalculates the lifetime figures of the one session that reads it', () => {
  const { read, calculated } = sessionFiguresReader();
  const sources: SessionSpendSource[] = ['a', 'b', 'c'].map((id) => ({
    sessionId: id,
    file: `${id}.jsonl`,
    primary: true,
  }));
  const files = sources.map((source) => lifetimeRecord(source.file, 1));
  const first = read(files, sources);
  assert.deepEqual(calculated.sort(), ['a', 'b', 'c']);

  calculated.length = 0;
  // The ledger replaces the record of the file that grew, and keeps the other two.
  const grown = [files[0], lifetimeRecord('b.jsonl', 2), files[2]];
  const moved = read(grown, sources);
  assert.deepEqual(calculated, ['b'], `one grown transcript recalculated ${calculated.length} sessions`);
  assert.notEqual(moved, first);
  assert.deepEqual(moved, projectFactsOf(grown, sources));

  // A source list listed again with the same sources recalculates nothing.
  calculated.length = 0;
  assert.equal(
    read(
      grown,
      sources.map((source) => ({ ...source })),
    ),
    moved,
  );
  assert.deepEqual(calculated, []);

  // A source that changes its role moves its session, though its record is the same.
  const relisted = sources.map((source) => (source.sessionId === 'c' ? { ...source, primary: false } : source));
  assert.deepEqual(read(grown, relisted), projectFactsOf(grown, relisted));
  assert.deepEqual(calculated, ['c']);
});

test('lifetime figures held or filled per session equal a calculation from scratch after any sequence of changes', () => {
  // A small seeded generator, so a failure names a sequence that can be replayed.
  let seed = 0x5eed;
  const random = (below: number) => {
    seed = (seed * 16_807) % 2_147_483_647;
    return Math.floor((seed / 2_147_483_647) * below);
  };
  const sessions = ['a', 'b', 'c', 'd'];
  const paths = [...sessions.map((id) => `${id}.jsonl`), 'a-agent.jsonl', 'b-agent.jsonl', 'orphan.jsonl'];
  const sourcesFor = (layout: number): SessionSpendSource[] => {
    const own = sessions.map((id) => ({ sessionId: id, file: `${id}.jsonl`, primary: true }));
    // A subagent transcript that moves between parents, and a dispatched session counted
    // under the session that dispatched it.
    const agent = { sessionId: sessions[layout % 4], file: 'a-agent.jsonl', primary: layout % 7 === 0 };
    const other = { sessionId: 'b', file: layout % 2 ? 'sub/../b-agent.jsonl' : 'b-agent.jsonl', primary: false };
    const dispatched =
      layout % 3 === 0 ? [{ sessionId: 'a', file: 'd.jsonl', primary: false, dispatchedFrom: 'd' }] : [];
    const listed = layout % 5 === 4 ? own.filter((source) => source.sessionId !== 'c') : own;
    return [...listed, agent, other, ...dispatched];
  };
  // Each session's figures carry the end of their price window, and the projection adds the present name.
  type Figures = NonNullable<ReturnType<typeof sessionFactsOf>> & { pricedUntil: number };
  const calculated: string[] = [];
  let sources = sourcesFor(0);
  let files: SpendFileIndex[] = [];
  let quotedAt = Date.parse('2027-02-01T00:00:00Z');
  let name = 'name-0';
  let open = true;
  const inputs = () => {
    const [present, held] = [name, open];
    return {
      calculate: (
        id: string,
        own: readonly SpendRecordView[],
        from: readonly SessionSpendSource[],
        reads: SpendSourcePending,
        at: number,
      ) => {
        calculated.push(id);
        const facts = sessionFactsOf(id, own, from, reads);
        return facts && { ...facts, pricedUntil: publicPricingValidUntil(at) };
      },
      assemble: (figures: ReadonlyMap<string, unknown>) => Object.fromEntries(figures),
      pending: () => held,
      projection: { input: present, project: (figures: Figures) => ({ ...figures, name: present }) },
    };
  };
  const cache = new SessionFiguresCache<Figures, Record<string, unknown>, Figures & { name: string }>();
  let reused = 0;
  let recalculated = 0;
  let taken = 0;
  const filled = new Set<unknown>();
  for (let step = 0; step < 1_000; step++) {
    const change = random(10);
    const file = paths[random(paths.length)];
    const at = files.findIndex((record) => record.file === file);
    if (change < 5) {
      // A record is added or replaced: a transcript grew, or a rescan is part-way.
      const record = lifetimeRecord(file, step + 1, random(6) !== 0);
      files = at < 0 ? [...files, record] : files.map((held, index) => (index === at ? record : held));
    } else if (change < 7) {
      // A prune or a history-limit change drops a record.
      files = files.filter((record) => record.file !== file);
    } else if (change < 9) {
      sources = sourcesFor(random(30));
    } else if (change === 9 && random(4) === 0) {
      // A workspace change starts from an empty ledger.
      files = [];
      sources = sourcesFor(random(30));
    }
    if (random(8) === 0) name = `name-${random(3)}`;
    if (random(8) === 0) open = !open;
    // The clock crosses the price change of 2027-03-01 in both directions.
    if (random(20) === 0)
      quotedAt = Date.parse(quotedAt < Date.parse('2027-03-01T08:00:00Z') ? '2027-04-01' : '2027-02-01');
    // A slice computes some changed sessions, and more changes follow before the next read.
    if (random(2) === 0) {
      const { calculate, pending, projection } = inputs();
      const compared = cache.compare(files, sources, pending, projection.input, quotedAt);
      for (const session of compared?.changed ?? []) {
        if (random(3) === 0) continue;
        cache.fill(compared!, session, calculate, (facts) => {
          const projected = projection.project(facts);
          filled.add(projected);
          return projected;
        });
      }
      if (random(2) === 0) continue;
    }
    const { calculate, assemble, pending, projection } = inputs();
    const pricedUntil = publicPricingValidUntil(quotedAt);
    const scratch = Object.fromEntries(
      Object.entries(projectFactsOf(files, sources, pending)).map(([id, facts]) => [
        id,
        { ...facts, pricedUntil, name },
      ]),
    );
    calculated.length = 0;
    const previous = cache.last();
    const figures = cache.read(files, sources, calculate, assemble, pending, projection, quotedAt);
    assert.deepEqual(figures, scratch, `step ${step} after change ${change}`);
    assert.deepEqual(cache.last(), scratch);
    recalculated += calculated.length;
    // Only a returned session can demonstrate reuse. Distinguish a fill from the previous read.
    for (const [id, value] of Object.entries(figures)) {
      if (calculated.includes(id)) continue;
      if (filled.has(value)) taken++;
      else if (previous?.[id] === value) reused++;
    }
    filled.clear();
  }
  assert.ok(taken > 0, 'no read took a filled result');
  assert.ok(reused > 0, 'every read replaced all the previous figures');
  assert.ok(recalculated > 0, 'the sequence changed nothing the figures read');
});

test('lifetime figures follow an alias that resolves to another record after its path is invalidated', () => {
  const alias = 'alias-session.jsonl';
  const [one, two] = ['real-one.jsonl', 'real-two.jsonl'];
  let target = one;
  const nativeRealpath = fs.realpathSync.native;
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((candidate: fs.PathLike) =>
    String(candidate) === path.resolve(alias) ? path.resolve(target) : nativeRealpath(candidate),
  );
  invalidateSpendFileNormalization(alias);
  const { read, calculated } = sessionFiguresReader();
  // Only the resolved path associates this alias with its spend record.
  const sources: SessionSpendSource[] = [
    { sessionId: 'a', file: alias, primary: true },
    { sessionId: 'b', file: 'b.jsonl', primary: true },
  ];
  const files = [lifetimeRecord(one, 1), lifetimeRecord(two, 2), lifetimeRecord('b.jsonl', 3)];
  const before = projectFactsOf(files, sources);
  assert.deepEqual(read(files, sources), before);

  target = two;
  invalidateSpendFileNormalization(alias);
  calculated.length = 0;
  const expected = projectFactsOf(files, sources);
  assert.notDeepEqual(expected, before, 'the alias names the same record after its path was invalidated');
  assert.deepEqual(read(files, sources), expected, 'the figures kept the record the alias named before');
  assert.deepEqual(calculated, ['a']);
});

test('spend source integrity checks leave quiet polls alone', () => {
  assert.equal(projectSpendSourceOfferDue(true, 1, 1), true);
  assert.equal(projectSpendSourceOfferDue(false, PROJECT_SPEND_INTEGRITY_MILLISECONDS - 1, 0), false);
  assert.equal(projectSpendSourceOfferDue(false, PROJECT_SPEND_INTEGRITY_MILLISECONDS, 0), true);
});

test('the ledger saves five minutes after the first unsaved change', () => {
  assert.equal(PROJECT_SPEND_SAVE_MAX_MS, 300_000);
  assert.equal(PROJECT_SPEND_SAVE_MS, PROJECT_SPEND_SAVE_MAX_MS);
});

test('rail cost refreshes when a source becomes incomplete or completes', () => {
  const record = (complete: boolean): SpendFileIndex => ({
    file: 'source.jsonl',
    workspace: 'workspace',
    size: 1,
    mtimeMs: 1,
    offset: 0,
    trailing: '',
    buckets: [],
    indexedAt: 1,
    complete,
  });
  assert.equal(spendRecordChangesRail(record(true), record(false)), true);
  assert.equal(spendRecordChangesRail(record(false), record(true)), true);
  assert.equal(spendRecordChangesRail(undefined, record(true)), true);
  assert.equal(spendRecordChangesRail(undefined, record(false)), false);
  assert.equal(spendRecordChangesRail(record(false), record(false)), false);
});

function fixtureHours(rows: { last: number; bucket: ProjectUsageBucket }[]): NonNullable<SpendFileIndex['rolling']> {
  return {
    rows: rows.map(({ last, bucket }) => ({
      last,
      bucket: { ...bucket, localDate: new Date(last).toISOString().slice(0, 10) },
    })),
    uncertain: [],
  };
}

function rollingEvents(events: UsageEvent[], scannedAt: number): SpendFileIndex {
  const scan = createSpendLineScan('timed.jsonl', 'w', reducer(undefined), () => scannedAt);
  let size = 0;
  for (const usage of events) {
    const line = JSON.stringify(usage);
    size += Buffer.byteLength(line) + 1;
    scan.pushLine(line, size);
  }
  return scan.finish({ size, mtimeMs: scannedAt, sourceIdentity: 'timed' });
}

test('rolling dollars survive midnight and expire by UTC hour', () => {
  const before = Date.UTC(2026, 0, 13, 23, 50);
  const after = Date.UTC(2026, 0, 14, 0, 10);
  const priorZone = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const file = rollingEvents([event(before, { reportedCost: 12 }), event(after, { reportedCost: 3 })], after);
    const view = (now: number) => prepareProjectSpendView([file], () => null, { now });
    assert.equal(prepareProjectSpendView([file], () => null, { now: after }).windows[0].dollars, 15);
    assert.deepEqual(
      view(after).windows.map(({ dollars }) => dollars),
      [15, 15, 15],
    );
    assert.deepEqual(view(Date.UTC(2026, 0, 14, 23)).windows[0], {
      id: 'last24Hours',
      label: '24 hours',
      dollars: 15,
      display: '$15',
      status: 'exact',
      partial: false,
      pricedRequests: 2,
      unpricedRequests: 0,
    });
    assert.equal(view(Date.UTC(2026, 0, 15)).windows[0].display, '$3.00');
    assert.equal(view(Date.UTC(2026, 0, 15, 1)).windows[0].display, '$0.00');
    assert.equal(spendRecordTotal(file).dollars, 15);
  } finally {
    if (priorZone === undefined) delete process.env.TZ;
    else process.env.TZ = priorZone;
  }
});

test('a charge after the clock qualifies only its own agent', () => {
  const now = Date.UTC(2026, 0, 14, 14, 7);
  const minute = 60_000;
  const later = [event(now + 3 * minute, { reportedCost: 40 }), event(now + 12 * minute, { reportedCost: 2 })];
  for (const [dollars, display] of [
    [5, 'At least $5.00'],
    [10.6, 'At least $10'],
    [1.019, 'At least $1.01'],
    [0.09999999999999999, 'At least $0.09'],
    [0.049999999999999996, 'At least $0.04'],
    [0.004, 'At least $0.00'],
  ] as const) {
    const file = rollingEvents([...later, event(now, { agent: 'codex', reportedCost: dollars })], now);
    const read = viewAt(file, now);
    assert.equal(read.windows[0].display, display);
    assert.equal(read.windows[0].dollars, dollars);
    assert.equal(read.categories[0].windows[0].display, 'Cost unknown');
    assert.equal(read.categories[1].windows[0].status, 'exact');
  }
  const current = event(now, { reportedCost: 5 });
  assert.equal(viewAt(rollingEvents([current], now), now).windows[0].dollars, 5);
  assert.equal(
    viewAt(rollingEvents([current, event(now + 1, { reportedCost: 3 })], now), now).windows[0].display,
    'Cost unknown',
  );
  assert.equal(viewAt(rollingEvents([event(now + 60 * minute, { reportedCost: 3 })], now), now).windows[0].dollars, 0);
  assert.equal(
    viewAt(rollingEvents([event(now, { reportedCost: 0, usage: { ...emptyUsage(), requests: 0 } })], now), now)
      .windows[0].dollars,
    0,
  );
});

function viewAt(file: SpendRecordView, now: number) {
  return prepareProjectSpendView([file], () => null, { now });
}

function withCostSupplement(source: SpendFileIndex, allocations: Allocation[]): SpendFileIndex {
  const dependencies = [costStateDependency(source)];
  return {
    ...source,
    costStateSupplement: {
      identity: costStateIdentity(dependencies),
      dependencies,
      snapshots: [],
      lifetime: allocations.map(materializeCostAllocation),
      dated: allocations.filter(({ at }) => at !== null).map(materializeCostAllocation),
      lifetimeAllocations: allocations,
      datedAllocations: allocations,
    },
  };
}

test('charges on both sides of the cutoff in one UTC hour count in full until the next UTC hour', () => {
  const start = Date.UTC(2026, 0, 13, 14);
  const now = Date.UTC(2026, 0, 14, 14, 7);
  const minute = 60_000;
  const opening = [event(start + 3 * minute, { reportedCost: 40 }), event(start + 12 * minute, { reportedCost: 2 })];
  const file = rollingEvents([...opening, event(now, { reportedCost: 5 })], now);
  assert.deepEqual(viewAt(file, now).windows[0], {
    id: 'last24Hours',
    label: '24 hours',
    dollars: 47,
    display: '$47',
    status: 'exact',
    partial: false,
    pricedRequests: 3,
    unpricedRequests: 0,
  });
  assert.equal(viewAt(file, Date.UTC(2026, 0, 14, 15) - 1).windows[0].display, '$47');
  assert.equal(viewAt(file, Date.UTC(2026, 0, 14, 15)).windows[0].display, '$5.00');
  const edge = rollingEvents([event(start - 1, { reportedCost: 100 }), event(start, { reportedCost: 1 })], start);
  for (const at of [start + 86_400_000, now]) assert.equal(viewAt(edge, at).windows[0].display, '$1.00');
});

test('possible spend at the first instant of the 24-hour window qualifies the figure', () => {
  const start = Date.UTC(2026, 0, 13, 14);
  const possible = (end: number): SpendFileIndex => ({
    ...rollingEvents([], start),
    rolling: { rows: [], uncertain: [{ agent: 'Claude', linkedSessionId: null, start: start - 60_000, end }] },
  });
  for (const now of [start + 86_400_000, start + 86_400_000 + 7 * 60_000]) {
    assert.equal(viewAt(possible(start), now).windows[0].display, '$0.00');
    assert.equal(viewAt(possible(start + 1), now).windows[0].display, 'Cost unknown');
  }
});

describe('a small unpriced share of a Project cost window', () => {
  const now = Date.UTC(2026, 0, 14, 14, 7);
  const spent = (requests: number, tokens: Partial<UsageEvent['usage']>, more: Partial<UsageEvent> = {}) =>
    event(now, { usage: { ...emptyUsage(), ...tokens, requests }, ...more });
  const faces = (view: ReturnType<typeof viewAt>) =>
    view.windows.map(({ display, status, partial }) => [display, status, partial]);
  const plain = ['$5.00', 'exact', false];
  const bounded = ['At least $5.00', 'atLeast', true];

  test('one unpriced request among many leaves every figure plain', () => {
    const charges = Array.from({ length: 99 }, () => event(now, { reportedCost: 1 }));
    const view = viewAt(rollingEvents([...charges, event(now, { model: 'unpriced' })], now), now);
    for (const owner of [view, view.categories[0]]) {
      for (const window of owner.windows) {
        assert.deepEqual(
          [window.display, window.status, window.partial, window.pricedRequests, window.unpricedRequests],
          ['$99', 'exact', false, 99, 1],
        );
      }
    }
  });

  test('a small unpriced supplement part without requests leaves every figure plain', () => {
    const source = rollingEvents([spent(10, { input: 99_000 }, { reportedCost: 5 })], now);
    const supplemented = (input: number) =>
      withCostSupplement(source, [{ at: now, model: 'unpriced', tier: null, usage: { input } }]);
    assert.deepEqual(faces(viewAt(supplemented(1_000), now)), [plain, plain, plain]);
    assert.deepEqual(faces(viewAt(supplemented(1_001), now)), [bounded, bounded, bounded]);
  });

  test.each([
    ['exactly 1% of the requests', 198, {}, 2, {}, plain],
    ['over 1% of the requests alone', 197, { input: 1_000_000 }, 2, {}, bounded],
    [
      'exactly 1% of the tokens',
      1_000,
      {
        input: 40_000,
        cacheRead: 40_000,
        cacheWrite5m: 9_000,
        cacheWrite1h: 5_000,
        cacheWrite30m: 4_000,
        output: 1_000,
      },
      1,
      {
        input: 500,
        cacheRead: 100,
        cacheWrite5m: 100,
        cacheWrite1h: 100,
        cacheWrite30m: 100,
        output: 100,
        thinking: 90,
      },
      plain,
    ],
    ['over 1% of the tokens alone', 1_000, { input: 99_000 }, 1, { cacheRead: 901, output: 100 }, bounded],
  ] as const)('a share of %s decides the figure', (_name, priced, pricedTokens, unpriced, unpricedTokens, expected) => {
    const file = rollingEvents(
      [spent(priced, pricedTokens, { reportedCost: 5 }), spent(unpriced, unpricedTokens, { model: 'unpriced' })],
      now,
    );
    assert.deepEqual(faces(viewAt(file, now)), [expected, expected, expected]);
  });

  test('each agent and the total compare the gap with their own usage', () => {
    const view = viewAt(
      rollingEvents(
        [
          spent(1, { input: 10 }, { reportedCost: 2 }),
          spent(1, { input: 10 }, { model: 'unpriced' }),
          spent(1_000, { input: 10_000 }, { agent: 'codex', reportedCost: 3 }),
        ],
        now,
      ),
      now,
    );
    assert.deepEqual(
      view.windows.map(({ display }) => display),
      ['$5.00', '$5.00', '$5.00'],
    );
    assert.deepEqual(
      view.categories.map(({ windows }) => windows.map(({ display }) => display)),
      [
        ['At least $2.00', 'At least $2.00', 'At least $2.00'],
        ['$3.00', '$3.00', '$3.00'],
      ],
    );
  });

  test('only unclassified cache writes keep the share at the limit', () => {
    const file = rollingEvents(
      [
        spent(1_000, {}, { reportedCost: 5, unclassifiedCacheWrite: 99_000 }),
        spent(1, { input: 1_000 }, { model: 'unpriced' }),
      ],
      now,
    );
    assert.deepEqual(faces(viewAt(file, now)), [plain, plain, plain]);
  });

  test('a small unpriced share of zero-dollar usage leaves every cost unknown', () => {
    const charges = Array.from({ length: 99 }, () => spent(1, { input: 10 }, { reportedCost: 0 }));
    const file = rollingEvents([...charges, spent(1, { input: 10 }, { model: 'unpriced' })], now);
    const unknown = ['Cost unknown', 'unknown', true];
    assert.deepEqual(faces(viewAt(file, now)), [unknown, unknown, unknown]);
  });

  test('an unpriced correction does not cancel an unpriced charge of another model', () => {
    const buckets = aggregateUsageEvents([
      spent(1_000, { input: 100_000 }, { reportedCost: 5 }),
      spent(20, { input: 2_000 }, { model: 'unpriced' }),
      spent(-20, { input: -2_000 }, { model: 'other unpriced' }),
    ]);
    const rolling = fixtureHours(buckets.map((bucket) => ({ last: now, bucket })));
    const view = viewAt({ ...rollingEvents([], now), buckets, lifetimeBuckets: buckets, rolling }, now);
    assert.deepEqual(faces(view), [bounded, bounded, bounded]);
    assert.deepEqual(
      view.windows.map(({ unpricedRequests }) => unpricedRequests),
      [0, 0, 0],
    );
  });

  test('one failed Claude print result inside a Codex command keeps every lower bound', () => {
    const folder = dir();
    const file = path.join(folder, 'rollout-2026-01-14T14-00-00-printed.jsonl');
    const at = (second: number) => new Date(now - 60_000 + second * 1_000).toISOString();
    const command = 'claude -p review --output-format json';
    const records = [
      { type: 'session_meta', timestamp: at(0), payload: { id: 'printed', source: 'cli', model_provider: 'openai' } },
      { type: 'event_msg', timestamp: at(1), payload: { type: 'task_started', turn_id: 'own' } },
      { type: 'turn_context', timestamp: at(2), payload: { turn_id: 'own', model: 'gpt-5.6-sol' } },
      {
        type: 'event_msg',
        timestamp: at(3),
        payload: {
          type: 'item_completed',
          item: {
            type: 'CommandExecution',
            id: 'print',
            command: command.split(' '),
            parsed_cmd: [{ type: 'unknown', cmd: command }],
            status: 'failed',
            exit_code: 1,
            stdout: '',
          },
        },
      },
      { type: 'event_msg', timestamp: at(4), payload: { type: 'task_complete', turn_id: 'own' } },
    ];
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const printed = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, now).record;
    saveSpendLedger(folder, 'w', [printed]);
    const priced = rollingEvents([spent(999, { input: 100_000 }, { reportedCost: 5 })], now);
    const view = prepareProjectSpendView([priced, ...loadSpendLedger(folder, 'w').files], () => null, { now });
    for (const owner of [view, view.categories[0]]) {
      assert.deepEqual(
        owner.windows.map(({ display, unpricedRequests }) => [display, unpricedRequests]),
        Array.from({ length: 3 }, () => ['At least $5.00', 1]),
      );
    }
  });

  test.each([
    ['a Claude request with an unrecognized iteration', {}, { input: 100 }],
    ['a Codex count without usage', { agent: 'codex', model: null }, {}],
    ['a released Codex request', { agent: 'codex' }, { input: 100 }],
    [
      'a released Claude print result',
      { linkedSessionId: 'printed', linkedInvocationId: 'print:printed', requestCountExact: false },
      { input: 100 },
    ],
  ] as const)('%s counts toward the limit', (_name, more, tokens) => {
    const file = rollingEvents(
      [spent(999, { input: 100_000 }, { reportedCost: 5 }), spent(1, tokens, { ...more, incomplete: true })],
      now,
    );
    assert.deepEqual(
      viewAt(file, now).windows.map(({ display }) => display),
      ['$5.00', '$5.00', '$5.00'],
    );
  });

  test('a gap of unknown size keeps its lower bound', () => {
    const charges = [
      spent(1_000, { input: 100_000 }, { reportedCost: 5 }),
      spent(1, { input: 100 }, { model: 'unpriced' }),
    ];
    const file = rollingEvents(charges, now);
    const historyCutoff = projectSpendHistoryCutoff(7, now);
    const limited = prepareProjectSpendView([file], () => null, { now, historyCutoff });
    assert.deepEqual(faces(limited), [plain, plain, bounded]);
    assert.deepEqual(truncateProjectSpendView(viewAt(file, now), now, historyCutoff).windows, limited.windows);
    assert.deepEqual(faces(viewAt({ ...file, trailing: '{' }, now)), [bounded, bounded, bounded]);
    const possible = { agent: 'Claude', linkedSessionId: null, start: now - 1, end: now };
    const uncertain = { ...file, rolling: { ...file.rolling!, uncertain: [possible] } };
    assert.deepEqual(faces(viewAt(uncertain, now)), [bounded, plain, plain]);
    const inexact = rollingEvents(
      charges.map((charge) => ({ ...charge, agent: 'codex', requestCountExact: false as const })),
      now,
    );
    assert.deepEqual(faces(viewAt(inexact, now)), [bounded, bounded, bounded]);
  });
});

test('retention keeps the cutoff hour until it expires in full', () => {
  const at = Date.UTC(2026, 0, 1, 10, 21);
  const expires = at + 86_400_000;
  const foldAt = Date.UTC(2026, 0, 2, 11);
  const charge = event(at, { reportedCost: 8 });
  const source = path.join(dir(), 'expired.jsonl');
  fs.writeFileSync(source, JSON.stringify(charge) + '\n');
  const initial = indexSpendFile(undefined, source, 'w', reducer, at, { now: () => 0 }).record;
  assert.equal(initial.rolling!.rows!.length, 1);
  fs.appendFileSync(source, '\n');
  const cutoff = indexSpendFile(initial, source, 'w', reducer, expires, { now: () => 0 }).record;
  assert.equal(pruneSpendFilesWithResult([initial], expires).pruned, false);
  assert.deepEqual(cutoff.rolling, rollingEvents([charge], expires).rolling);
  assert.deepEqual(cutoff.rolling, initial.rolling);
  fs.appendFileSync(source, '\n');
  const resumed = indexSpendFile(cutoff, source, 'w', reducer, foldAt, { now: () => 0 }).record;
  const quiet = pruneSpendFilesWithResult([initial], foldAt);
  assert.equal(quiet.pruned, true);
  assert.deepEqual(quiet.files[0].rolling, resumed.rolling);
  assert.deepEqual(quiet.files[0].buckets, initial.buckets);
  assert.deepEqual(quiet.files[0].lifetimeBuckets, initial.lifetimeBuckets);
  for (const record of [rollingEvents([charge], foldAt), resumed, quiet.files[0]]) {
    assert.equal(record.rolling!.rows, undefined);
    assert.equal(viewAt(record, foldAt - 1).windows[0].display, 'Cost unknown');
    assert.equal(viewAt(record, foldAt).windows[0].dollars, 0);
  }
});

test('plain ledgers reopen hourly cost for a request with tool results', () => {
  const at = Date.UTC(2026, 0, 14, 12);
  const charge = { ...event(at, { reportedCost: 4 }), toolResults: ['file read'] };
  const file = rollingEvents([charge], at);
  const storage = dir();
  saveSpendLedger(storage, 'w', [file]);
  const ledger = loadSpendLedger(storage, 'w');
  for (const record of [ledger.files[0], ledger.completeFiles[0]]) {
    assert.deepEqual(
      viewAt(record, at).windows.map((window) => window.dollars),
      [4, 4, 4],
    );
  }
  assert.ok(file.buckets[0].tools);
  assert.equal(spendRecordTotal(ledger.files[0]).dollars, 4);
});

test('a source modified outside the history limit stays outside the rolling figure until admitted', () => {
  const now = Date.UTC(2026, 0, 14, 14);
  const file = path.join(dir(), 'offered.jsonl');
  fs.writeFileSync(file, JSON.stringify(event(now - 2 * 3_600_000, { reportedCost: 6 })) + '\n');
  fs.utimesSync(file, new Date(now - 26 * 3_600_000), new Date(now - 26 * 3_600_000));
  const stat = fs.statSync(file);
  const offer = (historyDays: number) =>
    projectSpendOfferDecision(undefined, stat, projectSpendHistoryCutoff(historyDays, now), now);
  assert.equal(offer(1), 'skip');
  assert.equal(offer(0), 'queue');
  const record = indexSpendFile(undefined, file, 'w', reducer, now, { now: () => 0 }).record;
  assert.equal(viewAt(record, now).windows[0].dollars, 6);
});

test('a one-day history limit offers a source that changed only in the first hour of the 24-hour window', () => {
  const start = Date.UTC(2026, 0, 13, 14);
  const now = Date.UTC(2026, 0, 14, 14, 7);
  const file = path.join(dir(), 'first-hour.jsonl');
  const charge = event(start + 180_000, { reportedCost: 6 });
  fs.writeFileSync(file, JSON.stringify(charge) + '\n');
  const offer = (mtimeMs: number) =>
    projectSpendOfferDecision(undefined, { size: 1, mtimeMs }, projectSpendHistoryCutoff(1, now), now);
  assert.equal(offer(charge.timestamp), 'queue');
  assert.equal(offer(start), 'queue');
  assert.equal(offer(start - 1), 'skip');
  const record = indexSpendFile(undefined, file, 'w', reducer, now, { now: () => 0 }).record;
  assert.equal(viewAt(record, now).windows[0].display, '$6.00');
});

test('a legacy append preserves its offset and known new hours', () => {
  const oldScanAt = Date.UTC(2025, 11, 31, 10);
  const oldAt = Date.UTC(2026, 0, 1, 12, 30);
  const futureAt = Date.UTC(2026, 0, 31, 12);
  const now = Date.UTC(2026, 0, 2, 11);
  const source = path.join(dir(), 'legacy.jsonl');
  const lines = [event(oldAt, { reportedCost: 9 }), event(futureAt, { reportedCost: 7 })];
  const zone = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    fs.writeFileSync(source, lines.map((line) => JSON.stringify(line) + '\n').join(''));
    const indexed = indexSpendFile(undefined, source, 'w', reducer, oldScanAt, { now: () => 0 }).record;
    const { rolling: _rolling, ...legacy } = indexed;
    const storage = dir();
    saveSpendLedger(storage, 'w', [legacy], [{ ...legacy, buckets: legacy.buckets.slice(1) }]);
    const loaded = loadSpendLedger(storage, 'w');
    const prefix = loaded.files[0];
    const display = loaded.completeFiles[0];
    assert.equal(viewAt(display, now).categories[0].windows[0].display, 'Cost unknown');
    assert.equal(viewAt(display, Date.UTC(2026, 0, 15)).windows[0].dollars, 0);
    assert.equal(viewAt(display, Date.UTC(2026, 1, 1, 11)).windows[0].display, 'Cost unknown');
    assert.equal(viewAt(prefix, Date.UTC(2026, 0, 3, 12) - 1).windows[0].display, 'Cost unknown');
    assert.equal(viewAt(prefix, Date.UTC(2026, 0, 3, 12)).windows[0].dollars, 0);

    fs.appendFileSync(source, '\n');
    const metadata = indexSpendFile(prefix, source, 'w', reducer, now, { now: () => 0 });
    assert.equal(metadata.rebuilt, false);
    assert.equal(metadata.record.offset, prefix.offset + 1);
    assert.equal(metadata.totalsChanged, true);
    assert.equal(metadata.record.rolling?.rows, undefined);
    const frozen = structuredClone(metadata.record.rolling!.uncertain);
    assert.equal(prefix.rolling, undefined);
    saveSpendLedger(storage, 'w', [metadata.record]);
    const resumed = loadSpendLedger(storage, 'w').files[0];
    fs.appendFileSync(source, JSON.stringify(event(now, { reportedCost: 3 })) + '\n');
    const appended = indexSpendFile(resumed, source, 'w', reducer, now + 1, { now: () => 0 });
    assert.equal(appended.rebuilt, false);
    assert.deepEqual(appended.record.rolling!.uncertain, frozen);
    assert.equal(viewAt(appended.record, now + 1).windows[0].display, 'At least $3.00');
    const pruned = pruneSpendFiles([appended.record], futureAt)[0];
    saveSpendLedger(storage, 'w', [pruned]);
    const reopened = loadSpendLedger(storage, 'w').files[0];
    assert.deepEqual(reopened.rolling!.uncertain, frozen);
    assert.equal(viewAt(reopened, Date.UTC(2026, 0, 15)).windows[0].dollars, 0);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test('a compressed winner contributes its own hours', () => {
  const now = Date.UTC(2026, 0, 14, 12);
  const at = now - 3_600_000;
  const plain = { ...rollingEvents([event(at, { reportedCost: 8 })], now), file: 'plain.jsonl' };
  const saved = {
    ...rollingEvents([event(at - 86_400_000, { reportedCost: 9 }), event(at, { reportedCost: 2 })], now),
    file: 'plain.jsonl.zst',
  };
  const picked = compressedSpendDisplayFiles(
    [plain],
    [
      {
        pairKey: normalizeSpendFile(plain.file),
        threadId: 'thread',
        spend: spendDisplayRecord(saved),
        complete: true,
      },
    ],
    () => 'thread',
    now,
  );
  assert.equal(picked.length, 1);
  assert.deepEqual(
    prepareProjectSpendView(picked, () => null, { now }).windows.map(({ dollars }) => dollars),
    [2, 11, 11],
  );
});

test('bad rolling data preserves calendar and lifetime totals', () => {
  const now = Date.UTC(2026, 0, 10, 12);
  const valid = rollingEvents(
    [event(now - 3_600_000, { reportedCost: 6 }), event(now - 1, { model: 'recorded-zero', reportedCost: 0 })],
    now,
  );
  const storage = dir();
  saveSpendLedger(storage, 'w', [valid]);
  const reopened = loadSpendLedger(storage, 'w').files[0];
  assert.equal(reopened.rolling!.rows![1].bucket.reportedCost, 0);
  for (const bad of [
    { ...valid.rolling!, rows: [{ ...valid.rolling!.rows![0], last: now + 0.5 }] },
    { ...valid.rolling!, rows: [valid.rolling!.rows![0], valid.rolling!.rows![0]] },
    { ...valid.rolling!, uncertain: [{ agent: 'Claude', linkedSessionId: null, start: now, end: now }] },
  ]) {
    saveSpendLedger(storage, 'w', [{ ...valid, rolling: bad }]);
    const parsed = loadSpendLedger(storage, 'w').files[0];
    assert.equal(parsed.rolling, undefined);
    assert.deepEqual(parsed.buckets, reopened.buckets);
    assert.deepEqual(parsed.lifetimeBuckets, reopened.lifetimeBuckets);
    assert.deepEqual(
      viewAt(parsed, now).windows.map(({ dollars }) => dollars),
      [null, 6, 6],
    );
    assert.equal(spendRecordTotal(parsed).dollars, 6);
  }
});

test('a dated supplement crosses the cutoff once', () => {
  const now = Date.UTC(2026, 0, 14, 14, 7);
  const source = rollingEvents([], now);
  const cutoff = now - 86_400_000;
  const allocations: Allocation[] = [
    { at: cutoff - 8 * 60_000, model: 'old', tier: null, usage: { input: 11 } },
    { at: cutoff + 60 * 60_000, model: 'recent', tier: null, usage: { input: 5 } },
    { at: null, model: 'undated', tier: null, usage: { input: 8 } },
  ];
  const withSupplement = withCostSupplement(source, allocations);
  const view = (record: SpendFileIndex, at: number) =>
    prepareProjectSpendView(
      [record],
      (bucket) => ({
        dollars: bucket.usage.input,
        source: bucket.model!,
        effectiveDate: null,
        provenance: 'public',
        estimated: true,
      }),
      { now: at },
    );
  const figures = view(withSupplement, now);
  assert.deepEqual(
    figures.windows.map(({ dollars, pricedRequests }) => [dollars, pricedRequests]),
    [
      [5, 0],
      [16, 0],
      [16, 0],
    ],
  );
  assert.equal(view(withSupplement, Date.UTC(2026, 0, 14, 16) - 1).windows[0].dollars, 5);
  assert.equal(view(withSupplement, Date.UTC(2026, 0, 14, 16)).windows[0].dollars, 0);
  assert.equal(view({ ...withSupplement, mtimeMs: source.mtimeMs + 1 }, now).windows[0].dollars, 0);
});

test('rolling-only pricing does not enter the calendar rate list', () => {
  const now = Date.UTC(2026, 0, 14, 12);
  const file = rollingEvents([event(now, { model: 'calendar-rate' })], now);
  file.rolling!.rows![0].bucket.model = 'hourly-rate';
  file.buckets.push({ ...file.buckets[0], localDate: '2026-01-16', model: 'future-rate' });
  const view = prepareProjectSpendView(
    [file],
    (bucket) => ({
      dollars: bucket.model === 'hourly-rate' ? 7 : 3,
      source: bucket.model!,
      effectiveDate: null,
      provenance: 'public',
      estimated: true,
    }),
    { now },
  );
  assert.deepEqual(
    view.windows.map(({ dollars }) => dollars),
    [7, 3, 3],
  );
  assert.deepEqual(
    view.rateSources.map(({ source }) => source),
    ['calendar-rate'],
  );
});

test.each([
  ['America/Chicago', '2026-03-08T08:00:00Z', '2026-03-08', '2026-03-02', '2026-02-07'],
  ['America/Chicago', '2026-11-01T07:30:00Z', '2026-11-01', '2026-10-26', '2026-10-03'],
  ['Asia/Kolkata', '2026-01-01T18:30:00Z', '2026-01-02', '2025-12-27', '2025-12-04'],
  ['Asia/Kathmandu', '2026-01-01T18:15:00Z', '2026-01-02', '2025-12-27', '2025-12-04'],
  ['Australia/Lord_Howe', '2026-04-04T15:00:00Z', '2026-04-05', '2026-03-30', '2026-03-07'],
  ['Australia/Lord_Howe', '2026-10-03T15:30:00Z', '2026-10-04', '2026-09-28', '2026-09-05'],
])(
  'calendar boundaries and the first UTC hour agree with their clocks in %s at %s',
  (zone, instant, today, week, month) => {
    const previousZone = process.env.TZ;
    process.env.TZ = zone;
    try {
      const now = Date.parse(instant);
      const [rolling, seven, thirty] = projectSpendWindows(now);
      assert.deepEqual(
        [rolling.startMs, localDate(now), seven.startDate, thirty.startDate],
        [Math.floor(now / 3_600_000) * 3_600_000 - 86_400_000, today, week, month],
      );
      const file = rollingEvents(
        [
          event(now, { reportedCost: 1 }),
          event(Date.parse(week + 'T12:00:00'), { reportedCost: 2 }),
          event(Date.parse(month + 'T12:00:00'), { reportedCost: 3 }),
        ],
        now,
      );
      assert.deepEqual(
        viewAt(file, now).windows.map(({ dollars }) => dollars),
        [1, 3, 6],
      );
    } finally {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  },
);

test('calendar windows include local days rather than fixed hours', () => {
  const windows = projectSpendWindows(stamp('2026-03-09T12:00:00'));
  assert.deepEqual(
    [localDate(stamp('2026-03-09T12:00:00')), windows[1].startDate, windows[2].startDate],
    ['2026-03-09', '2026-03-03', '2026-02-08'],
  );
});

test('day windows cross daylight-saving time by calendar date', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/Chicago';
  try {
    const start = new Date(2026, 2, 8).getTime();
    const next = new Date(2026, 2, 9).getTime();
    assert.equal(next - start, 23 * 60 * 60 * 1000);
    assert.equal(projectSpendWindows(next)[1].startDate, '2026-03-03');
  } finally {
    if (previous === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previous;
    }
  }
});

test('raw buckets retain pricing identity and split before and after midnight', () => {
  const buckets = aggregateUsageEvents([
    event(stamp('2026-08-30T23:59:00')),
    event(stamp('2026-08-31T00:01:00'), { serviceTier: 'priority' }),
  ]);
  assert.equal(buckets.length, 2);
  assert.deepEqual(
    buckets.map((bucket) => bucket.localDate),
    ['2026-08-30', '2026-08-31'],
  );
});

test('raw buckets keep inexact request counts separate from exact requests', () => {
  const at = stamp('2026-08-31T10:00:00');
  const buckets = aggregateUsageEvents([event(at), event(at + 1, { requestCountExact: false })]);
  assert.equal(buckets.length, 2);
  assert.deepEqual(
    buckets.map((bucket) => bucket.requestCountExact),
    [undefined, false],
  );
});

describe('Project cost history limit', () => {
  const now = stamp('2026-08-31T12:00:00');
  const old = stamp('2026-08-01T10:00:00');
  const recent = stamp('2026-08-30T10:00:00');
  const saved = (more: Partial<SpendFileIndex> = {}): SpendFileIndex => ({
    file: 'a',
    workspace: 'w',
    size: 10,
    mtimeMs: old,
    offset: 10,
    trailing: '',
    buckets: [],
    indexedAt: 1,
    lifetimeBuckets: [],
    turnCount: 0,
    compactionCount: 0,
    firstTurnAt: null,
    lastTurnAt: null,
    newestTurnStartedAt: null,
    outcome: null,
    cacheExpiry: undefined,
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserKind: 'claude',
    ...more,
  });
  const offers = (cutoff: number | null) => [
    projectSpendOfferDecision(undefined, undefined, cutoff, now),
    projectSpendOfferDecision(undefined, { size: 10, mtimeMs: old }, cutoff, now),
    projectSpendOfferDecision(saved(), { size: 10, mtimeMs: old }, cutoff, now),
    projectSpendOfferDecision(saved(), { size: 20, mtimeMs: old }, cutoff, now),
    projectSpendOfferDecision(saved({ complete: false }), { size: 10, mtimeMs: old }, cutoff, now),
    projectSpendOfferDecision(saved(), null, cutoff, now),
    projectSpendOfferDecision(saved({ missingAt: 1 }), null, cutoff, now),
    projectSpendOfferDecision(saved({ mtimeMs: recent }), { size: 20, mtimeMs: recent }, cutoff, now),
  ];
  const buckets = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), { reportedCost: 1.25 }),
    event(stamp('2026-08-10T10:00:00'), { reportedCost: 3.5 }),
  ]);
  const files = [
    saved({
      buckets,
      lifetimeBuckets: buckets,
      rolling: fixtureHours(buckets.map((bucket) => ({ last: stamp(`${bucket.localDate}T12:00:00`), bucket }))),
    }),
  ];

  test('a limit of 0 offers every source and shows every window as before', () => {
    const cutoff = projectSpendHistoryCutoff(0, now);
    assert.equal(cutoff, null);
    assert.deepEqual(offers(cutoff), ['queue', 'queue', 'current', 'queue', 'queue', 'queue', 'current', 'queue']);
    assert.deepEqual(
      prepareProjectSpendView(files, () => null, { now, historyCutoff: cutoff }),
      prepareProjectSpendView(files, () => null, { now }),
    );
  });

  test('the offer skips a new or saved source that last changed before the limit', () => {
    const cutoff = projectSpendHistoryCutoff(7, now);
    assert.equal(cutoff, now - 7 * 86_400_000);
    assert.deepEqual(offers(cutoff), ['queue', 'skip', 'skip', 'skip', 'skip', 'queue', 'current', 'queue']);
  });

  test.each([2, 7])('a limit of %s days reads a source from its exact time', (historyDays) => {
    const at = now + 7 * 60_000;
    const cutoff = projectSpendHistoryCutoff(historyDays, at)!;
    assert.equal(cutoff, at - historyDays * 86_400_000);
    assert.equal(projectSpendOfferDecision(undefined, { size: 1, mtimeMs: cutoff }, cutoff, at), 'queue');
    assert.equal(projectSpendOfferDecision(undefined, { size: 1, mtimeMs: cutoff - 1 }, cutoff, at), 'skip');
  });

  test('a window that starts before the limit is a lower bound and a window inside it stays exact', () => {
    const week = prepareProjectSpendView(files, () => null, { now, historyCutoff: projectSpendHistoryCutoff(7, now) });
    assert.deepEqual(
      week.windows.map((window) => window.status),
      ['exact', 'exact', 'atLeast'],
    );
    assert.deepEqual(
      week.windows.map((window) => window.display),
      ['$1.25', '$1.25', 'At least $4.75'],
    );
    assert.deepEqual(
      week.categories[0].windows.map((window) => window.status),
      ['exact', 'exact', 'atLeast'],
    );
    const days = prepareProjectSpendView(files, () => null, { now, historyCutoff: projectSpendHistoryCutoff(3, now) });
    assert.deepEqual(
      days.windows.map((window) => window.status),
      ['exact', 'atLeast', 'atLeast'],
    );
    const month = prepareProjectSpendView(files, () => null, {
      now,
      historyCutoff: projectSpendHistoryCutoff(30, now),
    });
    assert.deepEqual(
      month.windows.map((window) => window.status),
      ['exact', 'exact', 'exact'],
    );
    const empty = prepareProjectSpendView([], () => null, { now, historyCutoff: projectSpendHistoryCutoff(3, now) });
    assert.deepEqual(
      empty.windows.map((window) => window.display),
      ['$0.00', 'At least $0.00', 'At least $0.00'],
    );
  });

  test('a session whose skipped source has no saved record retains known lifetime usage', () => {
    const parts = sessionSpendPartsBySession(
      [saved({ file: 'parent', lifetimeBuckets: buckets })],
      [
        { sessionId: 's', file: 'parent', primary: true },
        { sessionId: 's', file: 'child', primary: false },
      ],
    );
    assert.deepEqual(
      parts.s.map((part) => part.bucket),
      buckets,
    );
  });
});

test('agent categories require local evidence and retain a confirmed zero', () => {
  const empty = prepareProjectSpendView([], () => null, { now: stamp('2026-08-31T12:00:00') });
  assert.deepEqual(empty.categories, []);

  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'), { reportedCost: 0 })]);
  const evidenced = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets, indexedAt: 1 }],
    () => null,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.deepEqual(
    evidenced.categories.map((category) => category.id),
    ['claude'],
  );
  assert.equal(evidenced.categories[0].windows[1].display, '$0.00');

  const lifetimeOnly = prepareProjectSpendView(
    [
      {
        file: 'old',
        workspace: 'w',
        size: 1,
        mtimeMs: 1,
        offset: 1,
        trailing: '',
        buckets: [],
        lifetimeBuckets: buckets,
        indexedAt: 1,
      },
    ],
    () => null,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.deepEqual(
    lifetimeOnly.categories.map((category) => category.id),
    ['claude'],
  );
  assert.equal(lifetimeOnly.categories[0].windows[1].display, '$0.00');
});

test('view separates Claude and Codex spend regardless of billing class', () => {
  const files = [
    {
      file: 'a',
      workspace: 'w',
      size: 0,
      mtimeMs: 0,
      offset: 0,
      trailing: '',
      buckets: [
        ...aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'), { reportedCost: 4.82 })]),
        ...aggregateUsageEvents([
          event(stamp('2026-08-31T11:00:00'), {
            agent: 'codex',
            provider: 'openai',
            billingClass: 'subscription',
          }),
        ]),
        ...aggregateUsageEvents([event(stamp('2026-08-31T12:00:00'), { model: 'unknown' })]),
      ],
      indexedAt: stamp('2026-08-31T12:30:00'),
    },
  ];
  const view = prepareProjectSpendView(
    files,
    (bucket) =>
      bucket.model === 'unknown'
        ? null
        : { dollars: 99, source: 'Public rate', effectiveDate: '2026-01-01', estimated: true, provenance: 'public' },
    { now: stamp('2026-08-31T13:00:00') },
  );
  assert.equal(view.windows[1].display, 'At least $104');
  assert.equal(view.windows[1].status, 'atLeast');
  assert.equal(view.categories[0].label, 'Claude spend');
  assert.equal(view.categories[0].windows[1].display, 'At least $4.82');
  assert.equal(view.categories[1].label, 'Codex spend');
  assert.equal(view.categories[1].windows[1].display, '$99');
  assert.deepEqual(view.rateSources.map((source) => source.provenance).sort(), ['public', 'reported']);
});

test('an unsupported price marks only the relevant agent and combined windows unknown', () => {
  const buckets = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), { billingClass: 'unknown' }),
    event(stamp('2026-08-28T10:00:00'), { agent: 'codex', provider: 'openai', model: 'unknown' }),
    event(stamp('2026-08-03T10:00:00'), { provider: 'amazon-bedrock', model: 'unknown' }),
  ]);
  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets, indexedAt: 1 }],
    () => null,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.deepEqual(
    view.windows.map((window) => window.display),
    ['Cost unknown', 'Cost unknown', 'Cost unknown'],
  );
  assert.deepEqual(
    view.categories[0].windows.map((window) => window.display),
    ['Cost unknown', 'Cost unknown', 'Cost unknown'],
  );
  assert.deepEqual(
    view.categories[1].windows.map((window) => window.display),
    ['$0.00', 'Cost unknown', 'Cost unknown'],
  );
  for (const [model, dollars] of [
    ['claude-opus-5-6', 4],
    ['claude-sonnet-5-6', 2],
  ] as const) {
    const priced = aggregateUsageEvents([
      event(stamp('2026-08-31T10:00:00'), {
        model,
        provider: null,
        usage: { ...usage(), input: 1_000_000, output: 0 },
      }),
    ]);
    const quoted = prepareProjectSpendView(
      [{ file: 'b', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets: priced, indexedAt: 1 }],
      (bucket) => publicProjectSpendPrice(bucket, [], stamp('2026-08-31T12:00:00')),
      { now: stamp('2026-08-31T12:00:00') },
    );
    assert.equal(quoted.windows[1].dollars, dollars, model);
  }
});

test('an unknown amount is not presented as at least zero dollars', () => {
  const buckets = [
    ...aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'), { reportedCost: 0 })]),
    ...aggregateUsageEvents([event(stamp('2026-08-31T11:00:00'), { model: 'unknown' })]),
  ];
  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets, indexedAt: 1 }],
    () => null,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.equal(view.windows[0].display, 'Cost unknown');
  assert.equal(view.categories[0].windows[0].display, 'Cost unknown');
});

test('reported request costs are summed and expired buckets stay out of the detail', () => {
  const recent = stamp('2026-08-31T10:00:00');
  const buckets = aggregateUsageEvents([
    event(recent, { reportedCost: 1.25 }),
    event(recent + 1, { reportedCost: 2.5 }),
    event(stamp('2026-09-01T00:01:00'), { reportedCost: 8 }),
    event(stamp('2026-07-01T10:00:00'), { billingClass: 'subscription' }),
  ]);
  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets, indexedAt: recent }],
    () => ({ dollars: 99, source: 'Public rate', effectiveDate: '2026-01-01', estimated: true, provenance: 'public' }),
    {
      now: stamp('2026-08-31T12:00:00'),
    },
  );
  assert.equal(view.windows[1].display, '$3.75');
  assert.equal(view.categories[0].windows[1].display, '$3.75');
});

test('a linked Claude result is used only when its direct transcript is absent', () => {
  const at = stamp('2026-09-01T12:00:00');
  const sessionId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const linked = aggregateUsageEvents([
    event(at, {
      agent: 'claude',
      provider: null,
      model: 'claude-opus-5',
      reportedCost: 3.25,
      reportedCostBasis: 'list',
      linkedSessionId: sessionId,
      linkedInvocationId: `parent-command:${sessionId}`,
      requestCountExact: false,
    }),
  ]);
  const direct = aggregateUsageEvents([
    event(at, {
      agent: 'claude',
      provider: null,
      model: 'claude-opus-5',
      reportedCost: 3.25,
      reportedCostBasis: 'list',
    }),
  ]);
  const record = (
    file: string,
    buckets: ProjectUsageBucket[],
    parserState: unknown = emptyClaudeUsageReducerState(),
    parserKind: 'claude' | 'codex' = 'claude',
  ): SpendFileIndex => ({
    file: normalizeSpendFile(file),
    workspace: normalizeWorkspace('w'),
    size: 1,
    mtimeMs: at,
    offset: 1,
    trailing: '',
    buckets,
    rolling: fixtureHours(buckets.map((bucket) => ({ last: at, bucket }))),
    lifetimeBuckets: buckets,
    turnCount: 1,
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS[parserKind],
    parserKind,
    indexedAt: at,
    complete: true,
    parserState,
  });
  const parent = record(
    'rollout-parent.jsonl',
    linked,
    {
      ...emptyCodexUsageReducerState(),
      recentClaudeInvocationIds: [`parent-command:${sessionId}`],
      seenClaudeInvocations: { [`parent-command:${sessionId}`]: 'parent-command' },
    },
    'codex',
  );
  const directSource = record(path.join('claude-project', `${sessionId}.jsonl`), direct);
  const onlyLinked = prepareProjectSpendView([parent], publicProjectSpendPrice, { now: at });
  assert.equal(onlyLinked.windows[0].dollars, 3.25);
  assert.equal(onlyLinked.windows[0].status, 'exact');
  assert.equal(onlyLinked.windows[0].display, '$3.25');
  assert.equal(onlyLinked.rateSources[0]?.source, 'Claude CLI recorded list price');

  for (const files of [
    [parent, directSource],
    [directSource, parent],
  ]) {
    const view = prepareProjectSpendView(files, publicProjectSpendPrice, { now: at });
    assert.equal(view.windows[0].dollars, 3.25);
    assert.equal(view.categories.find((category) => category.id === 'claude')?.windows[0].dollars, 3.25);
  }
  const emptyDirect = record(path.join('empty-project', `${sessionId}.jsonl`), []);
  assert.equal(
    prepareProjectSpendView([parent, emptyDirect], publicProjectSpendPrice, { now: at }).windows[0].dollars,
    3.25,
  );
  const unfinishedDirect = {
    ...record(path.join('unfinished-project', `${sessionId}.jsonl`), direct),
    trailing: '{"type":"assistant"',
  };
  const unfinishedView = prepareProjectSpendView([parent, unfinishedDirect], publicProjectSpendPrice, { now: at });
  assert.equal(unfinishedView.windows[0].dollars, 3.25);
  assert.equal(unfinishedView.windows[1].status, 'atLeast');
  assert.deepEqual(
    sessionSpendBySession([parent, directSource], [{ sessionId: 'codex-parent', file: parent.file, primary: true }])[
      'codex-parent'
    ],
    linked,
  );

  const storage = dir();
  saveSpendLedger(storage, 'w', [parent, directSource]);
  const loaded = loadSpendLedger(storage, 'w');
  assert.deepEqual(loaded.files.find((file) => file.file === parent.file)?.parserState, parent.parserState);
  assert.equal(prepareProjectSpendView(loaded.files, publicProjectSpendPrice, { now: at }).windows[0].dollars, 3.25);
});

test('incomplete linked usage keeps known project cost partial and unclassified cache survives reload', () => {
  const at = stamp('2026-09-01T12:00:00');
  const linkedSessionId = 'linked-claude-session';
  const incomplete = event(at, {
    agent: 'claude',
    provider: null,
    model: null,
    incomplete: true,
    linkedSessionId,
    linkedInvocationId: 'claude-incomplete:command',
    usage: { ...usage(), requests: 1, input: 0, output: 0 },
  });
  const priced = event(at + 1, { reportedCost: 1 });
  const cache = event(at + 2, {
    agent: 'claude',
    model: 'claude-opus-5',
    reportedCost: 3.25,
    reportedCostBasis: 'list',
    linkedSessionId,
    linkedInvocationId: 'complete-command',
    unclassifiedCacheWrite: 110,
  });
  const buckets = aggregateUsageEvents([incomplete, priced, cache]);
  assert.equal(buckets.find((bucket) => bucket.linkedInvocationId === 'complete-command')?.unclassifiedCacheWrite, 110);
  const view = prepareProjectSpendView(
    [
      {
        file: 'parent.jsonl',
        workspace: 'w',
        size: 1,
        mtimeMs: 1,
        offset: 1,
        trailing: '',
        buckets,
        lifetimeBuckets: buckets,
        indexedAt: at,
        complete: true,
      },
    ],
    publicProjectSpendPrice,
    { now: at },
  );
  assert.equal(view.windows[1].display, 'At least $4.25');

  const storage = dir();
  saveSpendLedger(storage, 'w', [
    {
      file: 'parent.jsonl',
      workspace: normalizeWorkspace('w'),
      size: 1,
      mtimeMs: 1,
      offset: 1,
      trailing: '',
      buckets,
      lifetimeBuckets: buckets,
      indexedAt: at,
      complete: true,
    },
  ]);
  const loaded = loadSpendLedger(storage, 'w').files[0];
  assert.equal(
    loaded.buckets.find((bucket) => bucket.linkedInvocationId === 'complete-command')?.unclassifiedCacheWrite,
    110,
  );
  assert.equal(loaded.buckets.find((bucket) => bucket.incomplete)?.requests, 1);
});

test('an accepted result removes an earlier incomplete bucket', () => {
  const at = stamp('2026-09-01T12:00:00');
  const marker = event(at, {
    agent: 'claude',
    provider: null,
    model: null,
    incomplete: true,
    linkedInvocationId: 'incomplete-command',
    usage: { ...usage(), requests: 1, input: 0, output: 0 },
  });
  const remove = { ...marker, usage: { ...marker.usage, requests: -1 } };
  const complete = event(at + 1, {
    agent: 'claude',
    model: 'claude-opus-5',
    reportedCost: 3.25,
    reportedCostBasis: 'list',
    linkedInvocationId: 'complete-command',
    unclassifiedCacheWrite: 110,
  });
  const buckets = aggregateUsageEvents([marker, remove, complete]);
  assert.equal(
    buckets.some((bucket) => bucket.incomplete),
    false,
  );
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].unclassifiedCacheWrite, 110);
});

test('metered Codex usage remains Codex spend', () => {
  const buckets = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'codex',
      provider: 'my-company-gateway',
      reportedCost: 1,
    }),
  ]);
  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets, indexedAt: 1 }],
    () => null,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.deepEqual(
    view.categories.map((category) => category.id),
    ['codex'],
  );
  assert.equal(view.categories[0].windows[1].display, '$1.00');
});

test('an unfinished long line stays in memory once, as pending bytes', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const first = JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\n';
  const giant = JSON.stringify(event(stamp('2026-08-31T10:30:00'), { requestKey: 'x'.repeat(6 * 1024 * 1024) })) + '\n';
  fs.writeFileSync(file, first + giant);
  // A stopped clock leaves the byte budget as the only limit, so each slice reads 1 MiB.
  const budget = { maxBytes: 1024 * 1024, now: () => 0 };
  let record = indexSpendFile(undefined, file, 'w', reducer, budget).record;
  let slices = 1;
  while (record.complete === false) {
    const held = (record.scanOffset ?? record.offset) - record.offset;
    assert.equal(record.trailing, '', `slice ${slices} kept the held line as text`);
    assert.equal(record.trailingBytes, undefined, `slice ${slices} kept a second copy of the held line`);
    assert.ok(
      (record.pendingBytes?.length ?? 0) <= 1.4 * held,
      `slice ${slices} kept ${record.pendingBytes?.length} characters for ${held} held bytes`,
    );
    assert.equal(spendRecordHoldsLongLine(record), held > PROJECT_SPEND_HELD_LINE_BYTES);
    record = indexSpendFile(record, file, 'w', reducer, budget).record;
    slices++;
  }
  assert.equal(slices, 7);
  assert.equal(
    record.buckets.reduce((sum, bucket) => sum + bucket.requests, 0),
    2,
  );
});

test('a record holds a long line only when it holds more than PROJECT_SPEND_HELD_LINE_BYTES', () => {
  const holding = (bytes: number) =>
    ({ complete: false, pendingBytes: Buffer.alloc(bytes).toString('base64') }) as never;
  assert.equal(spendRecordHoldsLongLine(holding(PROJECT_SPEND_HELD_LINE_BYTES)), false);
  assert.equal(
    spendRecordHoldsLongLine(holding(PROJECT_SPEND_HELD_LINE_BYTES + 1)),
    true,
    'a record that holds one byte past the limit does not count as holding a long line',
  );
});

test('a source that disappears in the middle of a long line lets the held bytes go', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(
    file,
    JSON.stringify(event(stamp('2026-08-31T10:30:00'), { requestKey: 'x'.repeat(512 * 1024) })) + '\n',
  );
  const budget = { maxBytes: 256 * 1024, now: () => 0 };
  const held = indexSpendFile(undefined, file, 'w', reducer, budget).record;
  assert.equal(spendRecordHoldsLongLine(held), true);
  fs.rmSync(file);
  const missing = indexSpendFile(held, file, 'w', reducer, budget).record;
  assert.notEqual(missing.missingAt, undefined);
  assert.equal(missing.pendingBytes, undefined, 'a disappeared source kept its unfinished line');
});

test('incremental source reading preserves an incomplete UTF-8 CRLF line and does not rescan completed bytes', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const first = JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\r\n';
  const second = Buffer.from(JSON.stringify(event(stamp('2026-08-31T10:30:00'), { requestKey: '€' })), 'utf8');
  fs.writeFileSync(file, Buffer.concat([Buffer.from(first), second.subarray(0, second.length - 1)]));
  let record = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  assert.equal(record.buckets[0].requests, 1);
  assert.equal(record.offset, Buffer.byteLength(first));
  fs.appendFileSync(
    file,
    Buffer.concat([
      second.subarray(second.length - 1),
      Buffer.from('\n' + JSON.stringify(event(stamp('2026-08-31T11:00:00'))) + '\n'),
    ]),
  );
  const next = indexSpendFile(record, file, 'w', reducer, 2);
  record = next.record;
  assert.equal((record.parserState as ClaudeUsageReducerState).closedTurns, 3, 'completed first line was rescanned');
  assert.equal(record.buckets[0].requests, 3);
});

test('a growing Claude child response contributes its final cumulative usage exactly once', () => {
  const folder = dir();
  const file = path.join(folder, 'child.jsonl');
  const record = (output: number) =>
    JSON.stringify({
      type: 'assistant',
      isSidechain: true,
      uuid: `u${output}`,
      timestamp: '2026-08-31T10:00:00Z',
      message: { id: 'm1', model: 'claude-opus-5', usage: { input_tokens: 3, output_tokens: output } },
    });
  fs.writeFileSync(file, record(4) + '\n');
  const makeChildReducer = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const first = indexSpendFile(undefined, file, 'w', makeChildReducer, 1).record;
  fs.appendFileSync(file, record(10) + '\n');
  const final = indexSpendFile(first, file, 'w', makeChildReducer, 2).record;
  assert.equal(final.buckets[0].requests, 1);
  assert.equal(final.buckets[0].usage.input, 3);
  assert.equal(final.buckets[0].usage.output, 10);
  assert.equal(final.lifetimeBuckets?.[0].usage.output, 10);
});

test('a completed Claude child turn supplies lifetime timing and outcome facts', () => {
  const folder = dir();
  const file = path.join(folder, 'child.jsonl');
  fs.writeFileSync(
    file,
    [
      JSON.stringify({
        type: 'user',
        isSidechain: true,
        timestamp: '2026-08-31T10:00:00Z',
        message: { role: 'user', content: 'Inspect the failure.' },
      }),
      JSON.stringify({
        type: 'assistant',
        isSidechain: true,
        timestamp: '2026-08-31T10:00:05Z',
        message: {
          id: 'child-answer',
          role: 'assistant',
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'The failure is fixed.' }],
          usage: { input_tokens: 3, output_tokens: 4 },
        },
      }),
    ].join('\n') + '\n',
  );
  const makeChildReducer = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const indexed = indexSpendFile(undefined, file, 'w', makeChildReducer, 1).record;

  assert.equal(indexed.turnCount, 1);
  assert.equal(indexed.firstTurnAt, stamp('2026-08-31T10:00:00Z'));
  assert.equal(indexed.lastTurnAt, stamp('2026-08-31T10:00:05Z'));
  assert.equal(indexed.newestTurnStartedAt, stamp('2026-08-31T10:00:00Z'));
  assert.deepEqual(indexed.outcome, {
    startedAt: stamp('2026-08-31T10:00:00Z'),
    endedAt: stamp('2026-08-31T10:00:05Z'),
    finished: true,
    error: false,
    interrupted: false,
  });
  const stale = {
    ...indexed,
    turnCount: 0,
    firstTurnAt: null,
    lastTurnAt: null,
    newestTurnStartedAt: null,
    outcome: null,
    parserGeneration: 0,
  };
  const rebuilt = indexSpendFile(stale, file, 'w', makeChildReducer, 2);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(rebuilt.record.turnCount, 1);
  assert.equal(rebuilt.record.firstTurnAt, stamp('2026-08-31T10:00:00Z'));
  assert.equal(rebuilt.record.lastTurnAt, stamp('2026-08-31T10:00:05Z'));
});

function childSpendAnswer(id: string, at: number, dollars: number, model = 'claude-opus-5'): string {
  return JSON.stringify({
    type: 'assistant',
    isSidechain: true,
    uuid: `${id}-${dollars}`,
    timestamp: new Date(at).toISOString(),
    message: { id, model, usage: { input_tokens: 3, output_tokens: Math.ceil(dollars), cost_usd: dollars } },
  });
}

function childSpendReducer(state: ClaudeUsageReducerState | undefined) {
  return createClaudeUsageLineReducer(state, { childTranscript: true });
}

test('a signed correction subtracts only its original hourly row', () => {
  const source = path.join(dir(), 'corrected.jsonl');
  const original = Date.UTC(2026, 0, 14, 23, 50);
  const next = Date.UTC(2026, 0, 15, 0, 10);
  const scan = createSpendLineScan(source + '.zst', 'w', childSpendReducer(undefined), () => next);
  let position = 0;
  const rows = [
    childSpendAnswer('corrected', original, 8),
    childSpendAnswer('neighbor', original + 1, 1),
    childSpendAnswer('corrected', original, 9),
    childSpendAnswer('neighbor', original + 1, 2),
    childSpendAnswer('next-hour', next - 1, 10),
  ];
  const zone = process.env.TZ;
  const feed = (line: string) => scan.pushLine(line, (position += Buffer.byteLength(line) + 1));
  try {
    process.env.TZ = 'UTC';
    rows.forEach(feed);
    fs.writeFileSync(source, rows.join('\n') + '\n');
    const prior = indexSpendFile(undefined, source, 'w', childSpendReducer, next, { now: () => 0 }).record;
    assert.equal(viewAt(prior, next).windows[0].display, '$21');
    const shown = structuredClone(prior.rolling);
    process.env.TZ = 'Asia/Kolkata';
    const replacement = childSpendAnswer('corrected', next, 4);
    feed(replacement);
    fs.appendFileSync(source, replacement + '\n');
    const resumed = indexSpendFile(prior, source, 'w', childSpendReducer, next, { now: () => 0 });
    assert.equal(resumed.rebuilt, false);
    assert.deepEqual(prior.rolling, shown);
    const complete = scan.finish({ size: position, mtimeMs: next, sourceIdentity: 'compressed' });
    for (const file of [resumed.record, complete]) {
      assert.deepEqual(
        file.buckets.map(({ localDate, reportedCost }) => [localDate, reportedCost]),
        [
          ['2026-01-14', 11],
          ['2026-01-15', 5],
        ],
      );
      assert.equal(spendRecordTotal(file).dollars, 16);
      const project = viewAt(file, next);
      assert.deepEqual(
        project.windows.map(({ dollars }) => dollars),
        [16, 16, 16],
      );
      assert.equal(project.windows[0].display, '$16');
      assert.equal(project.categories[0].windows[0].display, '$16');
      assert.equal(viewAt(file, Date.UTC(2026, 0, 16, 1)).windows[0].status, 'exact');
    }
    process.env.TZ = 'UTC';
    const only = path.join(dir(), 'missing-daily-key.jsonl');
    fs.writeFileSync(only, rows[2] + '\n');
    const beforeTravel = indexSpendFile(undefined, only, 'w', childSpendReducer, next, { now: () => 0 }).record;
    process.env.TZ = 'Asia/Kolkata';
    fs.appendFileSync(only, replacement + '\n');
    const afterTravel = indexSpendFile(beforeTravel, only, 'w', childSpendReducer, next, { now: () => 0 }).record;
    assert.deepEqual(
      viewAt(afterTravel, next).windows.map((window) => window.dollars),
      [4, 13, 13],
    );
    assert.equal(viewAt(afterTravel, next).windows[0].status, 'exact');
    assert.equal(spendRecordTotal(afterTravel).dollars, 13);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test('a child debit with floating-point residue keeps other hourly charges', () => {
  const source = path.join(dir(), 'child.jsonl');
  const original = Date.UTC(2026, 0, 14, 12, 5);
  const next = Date.UTC(2026, 0, 14, 13, 5);
  const lines = [
    childSpendAnswer('first', original, 0.01),
    childSpendAnswer('second', original, 0.02),
    childSpendAnswer('independent', original, 7, 'claude-sonnet-5'),
    childSpendAnswer('first', next, 0.04),
    childSpendAnswer('second', next, 0.05),
  ];
  fs.writeFileSync(source, lines.join('\n') + '\n');
  const { record } = indexSpendFile(undefined, source, 'w', childSpendReducer, next, { now: () => 0 });
  assert.equal(viewAt(record, next).windows[0].display, '$7.09');
});

test('a child debit moves the surviving hourly bound after a ledger reload', () => {
  const root = dir();
  const source = path.join(root, 'child.jsonl');
  const early = Date.UTC(2026, 0, 14, 12, 5);
  const late = Date.UTC(2026, 0, 14, 12, 55);
  const next = Date.UTC(2026, 0, 14, 13, 5);
  fs.writeFileSync(source, [childSpendAnswer('kept', early, 2), childSpendAnswer('moved', late, 9)].join('\n') + '\n');
  const first = indexSpendFile(undefined, source, 'w', childSpendReducer, late, { now: () => 0 }).record;
  saveSpendLedger(root, 'w', [first]);
  const restored = loadSpendLedger(root, 'w').files[0];
  const rollback = Date.UTC(2026, 0, 14, 12, 30);
  assert.equal(viewAt(restored, rollback).windows[0].display, 'Cost unknown');
  fs.appendFileSync(source, childSpendAnswer('moved', next, 4) + '\n');
  const resumed = indexSpendFile(restored, source, 'w', childSpendReducer, next, { now: () => 0 });
  assert.equal(resumed.rebuilt, false);
  const full = indexSpendFile(undefined, source, 'w', childSpendReducer, next, { now: () => 0 }).record;
  for (const record of [resumed.record, full]) {
    const displays = [rollback, rollback + 24 * 60 * 60 * 1000].map((at) => viewAt(record, at).windows[0].display);
    assert.deepEqual(displays, ['$2.00', '$6.00']);
  }
});

test('a debit in the oldest UTC hour preserves a later charge in the same hour', () => {
  const source = path.join(dir(), 'child.jsonl');
  const early = Date.UTC(2026, 0, 14, 12, 5);
  const late = Date.UTC(2026, 0, 14, 12, 55);
  const replacement = Date.UTC(2026, 0, 14, 13, 5);
  const at = Date.UTC(2026, 0, 15, 12, 30);
  const lines = [
    childSpendAnswer('moved', early, 2),
    childSpendAnswer('kept', late, 2),
    childSpendAnswer('moved', replacement, 4),
  ];
  fs.writeFileSync(source, lines.join('\n') + '\n');
  for (const scanAt of [Date.UTC(2026, 0, 15, 11, 30), at]) {
    const { record } = indexSpendFile(undefined, source, 'w', childSpendReducer, scanAt, { now: () => 0 });
    assert.deepEqual(
      viewAt(record, at).windows.map((window) => window.display),
      ['$6.00', '$6.00', '$6.00'],
      new Date(scanAt).toISOString(),
    );
    assert.equal(viewAt(record, at - 2 * 60 * 60 * 1000).windows[0].display, '$6.00');
    assert.equal(spendRecordTotal(record).dollars, 6);
  }
});

test('two charges at the same timestamp and price keep separate counts after a correction', () => {
  const root = dir();
  const source = path.join(root, 'child.jsonl');
  const at = Date.UTC(2026, 0, 14, 12, 5);
  const next = Date.UTC(2026, 0, 14, 13, 5);
  const lines = [childSpendAnswer('moved', at, 2), childSpendAnswer('kept', at, 2)];
  fs.writeFileSync(source, lines.join('\n') + '\n');
  const first = indexSpendFile(undefined, source, 'w', childSpendReducer, at, { now: () => 0 }).record;
  saveSpendLedger(root, 'w', [first]);
  const [restored] = loadSpendLedger(root, 'w').files;
  fs.appendFileSync(source, childSpendAnswer('moved', next, 4) + '\n');
  const record = indexSpendFile(restored, source, 'w', childSpendReducer, next, { now: () => 0 }).record;
  assert.equal(viewAt(record, at).windows[0].display, '$2.00');
  assert.equal(viewAt(record, next).windows[0].display, '$6.00');
});

test('a rollback debit cannot subtract a charge with the folded charge’s timestamp and price', () => {
  const root = dir();
  const source = path.join(root, 'child.jsonl');
  const at = Date.UTC(2026, 0, 14, 12, 5);
  const next = Date.UTC(2026, 0, 14, 13, 5);
  fs.writeFileSync(source, childSpendAnswer('moved', at, 2) + '\n');
  const first = indexSpendFile(undefined, source, 'w', childSpendReducer, at, { now: () => 0 }).record;
  const [pruned] = pruneSpendFiles([first], next + 86_400_000);
  saveSpendLedger(root, 'w', [pruned]);
  const [restored] = loadSpendLedger(root, 'w').files;
  assert.equal(restored.rolling?.rows, undefined);
  fs.appendFileSync(
    source,
    [
      childSpendAnswer('same-time', at, 2),
      childSpendAnswer('same-hour', at + 1, 3),
      childSpendAnswer('moved', next, 4),
      childSpendAnswer('after-debit', at + 2, 1),
    ].join('\n') + '\n',
  );
  const resumed = indexSpendFile(restored, source, 'w', childSpendReducer, next, { now: () => 0 });
  assert.equal(resumed.rebuilt, false);
  assert.deepEqual(
    viewAt(resumed.record, next).windows.map(({ display }) => display),
    ['At least $5.00', '$10', '$10'],
  );
  assert.equal(spendRecordTotal(resumed.record).dollars, 10);
});

test('a legacy rollback debit cannot subtract a new charge with the same timestamp and price', () => {
  const root = dir();
  const source = path.join(root, 'child.jsonl');
  const at = Date.UTC(2026, 0, 2, 13, 5);
  const next = Date.UTC(2026, 0, 2, 14, 5);
  const scanAt = Date.UTC(2026, 0, 31, 12);
  const budget = { now: () => 0 };
  const zone = process.env.TZ;
  const clockZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const append = (id: string, time: number, dollars: number) =>
    fs.appendFileSync(source, childSpendAnswer(id, time, dollars) + '\n');
  try {
    process.env.TZ = 'UTC';
    append('travel', Date.UTC(2026, 0, 1, 23), 2);
    append('moved', at, 2);
    const first = indexSpendFile(undefined, source, 'w', childSpendReducer, at, budget);

    process.env.TZ = 'Asia/Kolkata';
    append('travel', Date.UTC(2026, 0, 5, 12), 2);
    const traveled = indexSpendFile(first.record, source, 'w', childSpendReducer, scanAt, budget);
    const [{ rolling: _rolling, ...legacy }] = pruneSpendFiles([traveled.record], scanAt);
    assert.deepEqual(
      legacy.buckets.map(({ localDate }) => localDate),
      ['2026-01-05'],
    );
    assert.deepEqual(
      legacy.lifetimeBuckets?.map(({ localDate }) => localDate),
      ['2026-01-01', '2026-01-05'],
    );
    saveSpendLedger(root, 'w', [legacy]);

    const [prefix] = loadSpendLedger(root, 'w').files;
    append('same-time', at, 2);
    const resumed = indexSpendFile(prefix, source, 'w', childSpendReducer, at, budget);
    assert.equal(resumed.rebuilt, false);
    saveSpendLedger(root, 'w', [resumed.record]);

    const [restored] = loadSpendLedger(root, 'w').files;
    process.env.TZ = 'Pacific/Kiritimati';
    append('moved', next, 4);
    const corrected = indexSpendFile(restored, source, 'w', childSpendReducer, next, budget);
    assert.equal(corrected.rebuilt, false);
    assert.deepEqual(
      viewAt(corrected.record, Date.UTC(2026, 0, 3, 12, 30)).windows.map(({ display }) => display),
      ['At least $4.00', '$6.00', '$6.00'],
    );
    assert.equal(spendRecordTotal(corrected.record).dollars, 10);
  } finally {
    process.env.TZ = zone ?? clockZone;
    if (zone === undefined) delete process.env.TZ;
  }
});

test('a production child correction subtracts both price bands and retains independent linked spend', () => {
  const source = path.join(dir(), 'child.jsonl');
  const at = Date.UTC(2026, 9, 11, 10);
  const lines = [150000, 350000].flatMap((input, i) =>
    advisorResponseRecords({
      sidechain: true,
      at: i,
      blocks: 1,
      iterations: [advisorIteration({ input_tokens: 100000 }), advisorIteration({ input_tokens: input })],
    }),
  );
  const linked = event(Date.UTC(2026, 9, 11, 9, 8), { linkedSessionId: 'independent', reportedCost: 7 });
  fs.writeFileSync(source, ['linked', ...lines.map((line) => JSON.stringify(line))].join('\n') + '\n');
  const { record } = indexSpendFile(
    undefined,
    source,
    'w',
    (state: ClaudeUsageReducerState | undefined) => {
      const reducer = childSpendReducer(state);
      return { ...reducer, pushLine: (line, end) => (line === 'linked' ? [linked] : reducer.pushLine(line, end)) };
    },
    at,
    { now: () => 0 },
  );
  const pricer = (bucket: ProjectUsageBucket) => ({
    dollars: (bucket.usage.input / 50000) * (bucket.contextBand === 'long' ? 2 : 1),
    source: 'Test price',
    effectiveDate: null,
    estimated: true,
    provenance: 'public' as const,
  });
  const inputs = (buckets: ProjectUsageBucket[]) =>
    buckets.map(({ contextBand, usage }) => [contextBand, usage.input, usage.requests]);
  const child = record.lifetimeBuckets!.filter((bucket) => !bucket.linkedSessionId);
  assert.deepEqual(inputs(child), [
    ['long', 350000, 1],
    ['short', 100000, 0],
  ]);
  assert.equal(
    child.reduce((sum, bucket) => sum + pricer(bucket).dollars, 0),
    16,
  );
  assert.equal(record.lifetimeBuckets!.find((bucket) => bucket.linkedSessionId === 'independent')?.reportedCost, 7);
  assert.deepEqual(
    prepareProjectSpendView([record], pricer, { now: at }).windows.map(({ display }) => display),
    ['$23', '$23', '$23'],
  );
});

test('an overdrawn or missing split-band debit leaves linked spend intact', () => {
  const at = Date.UTC(2026, 0, 14, 12);
  const split = (sign: number) =>
    event(at, {
      usage: {
        ...emptyUsage(),
        input: 5 * sign,
        requests: sign,
        byContextBand: {
          short: { ...emptyUsage(), input: 2 * sign, requests: 0 },
          long: { ...emptyUsage(), input: 3 * sign, requests: sign },
        },
      },
    });
  const linked = event(at + 1, { linkedSessionId: 'independent', reportedCost: 7 });
  const pricer = (bucket: ProjectUsageBucket) => ({
    dollars: bucket.usage.input * (bucket.contextBand === 'long' ? 2 : 1),
    source: 'Test price',
    effectiveDate: null,
    estimated: true,
    provenance: 'public' as const,
  });
  const display = (file: SpendFileIndex) =>
    prepareProjectSpendView([file], pricer, { now: at + 1 }).windows.map(({ display }) => display);
  const overdrawn = rollingEvents([split(2), linked, split(-3)], at + 1);
  assert.deepEqual(display(overdrawn), ['At least $7.00', '$-1.00', '$-1.00']);
  assert.deepEqual(overdrawn.lifetimeBuckets, overdrawn.buckets);
  const missing = rollingEvents([linked, split(-1), split(-1)], at + 1);
  assert.deepEqual(display(missing), ['At least $7.00', '$7.00', '$7.00']);
  assert.equal(spendRecordTotal(missing).dollars, 7);
  assert.equal(missing.rolling!.uncertain.length, 1);
});

test('a direct Claude transcript with only hourly rows replaces linked hourly usage', () => {
  const at = Date.UTC(2026, 0, 14, 12);
  const parent = rollingEvents([event(at, { linkedSessionId: 'child', reportedCost: 9 })], at);
  const child = { ...rollingEvents([event(at, { reportedCost: 3 })], at), file: 'child.jsonl', buckets: [] };
  const view = prepareProjectSpendView([parent, child], () => null, { now: at });
  assert.deepEqual(
    view.windows.map((window) => window.dollars),
    [3, 9, 9],
  );
  assert.equal(view.windows[0].status, 'exact');
});

test('the rolling figure keeps measured Codex compaction usage after a correction', () => {
  const { records } = codexLeadingCompactionRecords({ snapshotBeforeCompaction: true });
  const now = Date.parse(records.at(-1)!.timestamp);
  const usageReducer = createCodexUsageLineReducer();
  const scan = createSpendLineScan('compaction.jsonl.zst', 'w', usageReducer, () => now);
  let size = 0;
  for (const row of records) {
    const line = JSON.stringify(row);
    size += Buffer.byteLength(line) + 1;
    scan.pushLine(line, size);
  }
  const record = scan.finish({ size, mtimeMs: now, sourceIdentity: 'compaction' });
  const hourly = record.rolling!.rows!.map(({ bucket }) => bucket);
  const view = prepareProjectSpendView([record], publicProjectSpendPrice, { now, quotedAt: now });
  const expected = spendRecordTotal(record, now);
  assert.equal(
    hourly.filter((bucket) => bucket.compactionUsage).reduce((sum, bucket) => sum + bucket.requests, 0),
    1,
  );
  assert.ok(expected.dollars > 0);
  assert.equal(view.windows[1].dollars, expected.dollars);
  assert.equal(view.windows[0].dollars, expected.dollars);
  assert.equal(view.windows[0].status, 'exact');
  assert.equal(view.categories[0].id, 'codex');
});

test('a Claude child replacement moves the request when date and cost provenance change', () => {
  const folder = dir();
  const file = path.join(folder, 'child.jsonl');
  const record = (timestamp: string, output: number, cost?: number) =>
    JSON.stringify({
      type: 'assistant',
      isSidechain: true,
      uuid: `u${output}`,
      timestamp,
      message: {
        id: 'm1',
        model: 'claude-opus-5',
        usage: { input_tokens: 3, output_tokens: output, ...(cost === undefined ? {} : { cost_usd: cost }) },
      },
    });
  fs.writeFileSync(file, record('2026-08-31T23:59:00', 4) + '\n');
  const makeChildReducer = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const first = indexSpendFile(undefined, file, 'w', makeChildReducer, 1).record;
  fs.appendFileSync(file, record('2026-09-01T00:01:00', 10, 0.42) + '\n');
  const final = indexSpendFile(first, file, 'w', makeChildReducer, 2).record;
  assert.equal(final.buckets.length, 1);
  assert.equal(final.buckets[0].localDate, '2026-09-01');
  assert.equal(final.buckets[0].reportedCost, 0.42);
  assert.equal(final.buckets[0].requests, 1);
  assert.equal(final.buckets[0].usage.input, 3);
  assert.equal(final.buckets[0].usage.output, 10);
  assert.equal(final.lifetimeBuckets?.length, 1);
  assert.equal(final.lifetimeBuckets?.[0].reportedCost, 0.42);
});

test('truncation and same-size replacement rebuild one source', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, JSON.stringify(event(stamp('2026-08-30T10:00:00'))) + '\n');
  const first = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  fs.writeFileSync(file, JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\n');
  fs.utimesSync(file, new Date(2_000), new Date(2_000));
  const replacement = indexSpendFile(first, file, 'w', reducer, 2);
  assert.equal(replacement.rebuilt, true);
  assert.equal(replacement.record.buckets[0].localDate, '2026-08-31');
  fs.writeFileSync(file, '');
  assert.equal(indexSpendFile(replacement.record, file, 'w', reducer, 3).rebuilt, true);
});

test('deleted records persist until their last possible 30-day contribution expires', () => {
  const file = {
    file: 'gone',
    workspace: 'w',
    size: 0,
    mtimeMs: 0,
    offset: 0,
    trailing: '',
    buckets: aggregateUsageEvents([event(stamp('2026-08-02T10:00:00'))]),
    indexedAt: 1,
    missingAt: 2,
  };
  assert.equal(pruneSpendFiles([file], stamp('2026-08-31T12:00:00')).length, 1);
  assert.equal(pruneSpendFiles([file], stamp('2026-09-01T12:00:00')).length, 0);
});

test('pruning drops expired buckets from live sources but retains their incremental cursor', () => {
  const old = event(stamp('2026-07-31T10:00:00'));
  const current = event(stamp('2026-08-31T10:00:00'));
  const file = {
    file: 'live',
    workspace: 'w',
    size: 123,
    mtimeMs: 456,
    offset: 123,
    trailing: '',
    buckets: aggregateUsageEvents([old, current]),
    lifetimeBuckets: aggregateUsageEvents([old, current]),
    indexedAt: 789,
    parserState: { lines: 2 },
  };
  const result = pruneSpendFilesWithResult([file], stamp('2026-08-31T12:00:00'));
  assert.equal(result.pruned, true);
  assert.deepEqual(
    result.files[0].buckets.map((bucket) => bucket.localDate),
    ['2026-08-31'],
  );
  assert.deepEqual(
    result.files[0].lifetimeBuckets?.map((bucket) => bucket.localDate),
    ['2026-07-31', '2026-08-31'],
  );
  assert.deepEqual(result.files[0].parserState, { lines: 2 });
  assert.equal(result.files[0].offset, 123);
});

test('an append after pruning keeps expired usage in the lifetime total', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const old = event(stamp('2026-07-01T10:00:00'));
  const current = event(stamp('2026-08-31T10:00:00'));
  fs.writeFileSync(file, `${JSON.stringify(old)}\n${JSON.stringify(current)}\n`);
  const indexed = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  const pruned = pruneSpendFiles([indexed], stamp('2026-08-31T12:00:00'))[0];
  fs.appendFileSync(file, `${JSON.stringify(event(stamp('2026-08-31T11:00:00')))}\n`);
  const updated = indexSpendFile(pruned, file, 'w', reducer, 2).record;
  assert.equal(updated.buckets[0].requests, 2);
  assert.deepEqual(
    updated.lifetimeBuckets?.map((bucket) => bucket.localDate),
    ['2026-07-01', '2026-08-31'],
  );
  assert.equal(
    updated.lifetimeBuckets?.reduce((sum, bucket) => sum + bucket.requests, 0),
    3,
  );
});

test('a source that returns at the same version clears its missing state', () => {
  const folder = dir();
  const source = path.join(folder, 'source.jsonl');
  const line = JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\n';
  fs.writeFileSync(source, line);
  const original = indexSpendFile(undefined, source, 'w', reducer, 1).record;
  fs.unlinkSync(source);
  const missing = indexSpendFile(original, source, 'w', reducer, 2).record;
  fs.writeFileSync(source, line);
  fs.utimesSync(source, new Date(original.mtimeMs), new Date(original.mtimeMs));
  const restored = indexSpendFile(missing, source, 'w', reducer, 3);
  assert.equal(restored.rebuilt, true);
  assert.equal(restored.record.missingAt, undefined);
  assert.equal(restored.record.buckets[0].requests, 1);
});

test('persistence tolerates malformed data and keeps workspaces partitioned', () => {
  const folder = dir();
  fs.writeFileSync(path.join(folder, 'junk.json'), '{');
  assert.deepEqual(loadSpendLedger(folder, 'one').files, []);
  saveSpendLedger(folder, 'One', []);
  saveSpendLedger(folder, 'two', []);
  assert.equal(fs.readdirSync(folder).filter((name) => name.endsWith('.json')).length, 3);
  const resolved = path.resolve('One').replace(/\\/g, '/');
  const expected = { win32: resolved.toLowerCase(), darwin: resolved, linux: resolved };
  assert.equal(loadSpendLedger(folder, 'One').workspace, expected[process.platform as keyof typeof expected]);
});

test('persistence keeps the last complete display ledger apart from resumable scan progress', () => {
  const folder = dir();
  const source = path.join(folder, 'source.jsonl');
  fs.writeFileSync(source, JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\n');
  const complete = indexSpendFile(undefined, source, 'one', reducer, 1).record;
  fs.appendFileSync(source, JSON.stringify(event(stamp('2026-08-31T11:00:00'))) + '\n');
  const partial = indexSpendFile(complete, source, 'one', reducer, 2, { maxBytes: 1 }).record;
  assert.equal(partial.complete, false);
  saveSpendLedger(folder, 'one', [partial], [complete]);
  const stored = JSON.parse(ledgerText(folder));
  assert.ok(Array.isArray(stored.files[0].lifetimeBuckets));
  assert.ok(Array.isArray(stored.displayFiles[0].lifetimeBuckets));
  const loaded = loadSpendLedger(folder, 'one');
  const checkpoint = { ...partial, scanOffset: partial.offset, trailing: '' };
  delete checkpoint.pendingBytes;
  delete checkpoint.trailingBytes;
  assert.deepEqual(loaded.files, [checkpoint]);
  assert.deepEqual(loaded.completeFiles, [complete]);
  const resumed = indexSpendFile(loaded.files[0], source, 'one', reducer, 3);
  assert.equal(resumed.rebuilt, false);
  assert.equal(resumed.complete, true);
  assert.equal(resumed.record.buckets[0].requests, 2);
});

test('a ledger save writes the whole ledger in pieces under 1 MiB', () => {
  const folder = dir();
  // Multi-byte text and records longer than one write, with surrogate pairs at both parities.
  const records = Array.from({ length: 2_000 }, (_, at) =>
    spendRecord(`source-${at}.jsonl`, { indexedAt: at, trailing: `€${at}`.repeat(200) }),
  );
  records[7] = spendRecord('long-even.jsonl', { trailing: '😀'.repeat(300_000) });
  records[8] = spendRecord('long-odd.jsonl', { trailing: `a${'😀'.repeat(300_000)}` });
  const expected =
    `{"workspace":${JSON.stringify(normalizeWorkspace('one'))}` +
    `,"parserGeneration":${Math.max(...Object.values(PROJECT_SPEND_PARSER_GENERATIONS))}` +
    `,"files":[${records.map((record) => JSON.stringify(record)).join(',')}]` +
    `,"displayFiles":[${records.map((_, at) => at).join(',')}]}`;
  const writes: number[] = [];
  const write = fs.writeSync;
  const spy = vi.spyOn(fs, 'writeSync').mockImplementation((...args: unknown[]) => {
    const written = (write as (...values: unknown[]) => number)(...args);
    writes.push(written);
    return written;
  });
  try {
    saveSpendLedger(folder, 'one', records);
  } finally {
    spy.mockRestore();
  }
  assert.equal(ledgerText(folder), expected);
  assert.ok(writes.length > 10, `the save wrote ${writes.length} times`);
  assert.equal(
    writes.reduce((sum, bytes) => sum + bytes, 0),
    Buffer.byteLength(expected),
  );
  assert.ok(Math.max(...writes) < 1024 * 1024, `one write held ${Math.max(...writes)} bytes`);
});

test('an asynchronous ledger save that yields after each piece writes the bytes of the synchronous save', async () => {
  const shared = spendRecord('shared.jsonl', { trailing: 'a quote " a backslash \\ a euro € and 😀' });
  const same = spendRecord('same.jsonl', { indexedAt: 2 });
  const current = spendRecord('revised.jsonl', { size: 20, mtimeMs: 2, offset: 20 });
  const olderRevision = spendRecord('revised.jsonl');
  const padded = spendRecord('padded.jsonl', {
    size: 12,
    trailing: '\0\0',
    trailingBytes: Buffer.alloc(2).toString('base64'),
  });
  const compressed = spendRecord('rollout-a.jsonl.zst');
  const claude = spendRecord('claude.jsonl', {
    parserKind: 'claude',
    claudeRepeated: { through: 10, newest: 5, checkpoints: [0, 1, 2], runs: [3, 4], origin: 0, searched: 0 },
    costStateProgress: {
      identity: 'parent|child',
      dependencies: [],
      child: 1,
      offset: 4,
      pending: '',
      recorded: [{}],
      estimated: [{}],
      activeRecorded: [{}],
      activeEstimated: [{}],
      totals: { 'claude-opus': { input: 1 } },
      estimates: {},
      blocked: [],
      activeBlocked: [],
    },
  });
  // The long record comes first, so its text starts a slice of its own and a surrogate pair spans the slice end.
  const long = spendRecord('long.jsonl');
  const before = JSON.stringify(long).indexOf('"trailing":""') + '"trailing":"'.length;
  long.trailing = `${'x'.repeat(STREAMED_WRITE_UNITS - 1 - before)}${'😀'.repeat(4)}`;
  const longText = JSON.stringify(long);
  const high = longText.charCodeAt(STREAMED_WRITE_UNITS - 1);
  assert.ok(high >= 0xd800 && high <= 0xdbff, 'the long record has no surrogate pair across the slice end');
  const files = [long, shared, same, current, padded, compressed, claude];
  // Shared by identity, the same path and content in another object, an older revision of a present path, and the rest.
  const shown = [shared, { ...same }, olderRevision, long, padded, compressed, claude];
  const [synchronous, sliced] = [dir(), dir()];
  saveSpendLedger(synchronous, 'one', files, shown);
  const snapshot = snapshotSpendLedger(files, shown);
  await within(
    saveSpendLedgerAsync(sliced, 'one', snapshot, { sliceMs: 0 }),
    'the asynchronous ledger save never ended',
  );
  const text = [...spendLedgerPieces('one', snapshot)].filter((piece) => piece !== null).join('');
  assert.ok(text.startsWith(`{"workspace":`) && text.includes(longText), 'the pieces do not hold the long record');
  assert.equal(ledgerText(sliced), text, 'the sliced save changed a character of the ledger text');
  assert.ok(
    fs
      .readFileSync(path.join(sliced, ledgerName(sliced)))
      .equals(fs.readFileSync(path.join(synchronous, ledgerName(synchronous)))),
    'the sliced save wrote other bytes than the synchronous save',
  );
  assert.deepEqual(
    JSON.parse(text).displayFiles.slice(0, 2),
    [1, 2],
    'the shared display records were written in full',
  );
});

// Resolves each path through `links`, by its normalized form, and treats a path without a link as missing.
function linkedPaths(): Map<string, string> {
  const links = new Map<string, string>();
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((candidate: fs.PathLike) => {
    const target = links.get(normalizeWorkspace(String(candidate)));
    if (target !== undefined) return target;
    throw Object.assign(new Error(`ENOENT: no such file or directory, realpath '${String(candidate)}'`), {
      code: 'ENOENT',
    });
  });
  return links;
}

// Saves `files` in slices that yield after each piece. `change` runs at each pause before the save goes on.
function saveWithPauses(folder: string, files: SpendFileIndex[], shown: SpendFileIndex[], change: () => void) {
  let pauses = 0;
  return saveSpendLedgerAsync(folder, 'one', snapshotSpendLedger(files, shown), {
    sliceMs: 0,
    pause: async () => {
      if (++pauses > 100_000) throw new Error('the save paused past its cap');
      change();
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
}

test.each(['files', 'displayFiles'] as const)(
  'a ledger save whose %s give two records one path refuses before its first text, in slices and in one call',
  async (list) => {
    try {
      const links = linkedPaths();
      const folder = dir();
      const [first, second] = [path.join(folder, 'p.jsonl'), path.join(folder, 'q.jsonl')];
      // Both raw paths resolve to the first file. Neither has a normalization before the save.
      links.set(normalizeWorkspace(first), first);
      links.set(normalizeWorkspace(second), first);
      const one = { ...spendRecord('p.jsonl'), file: first };
      const two = { ...spendRecord('q.jsonl'), file: second };
      // The display list of the first case holds one of the two records, so only `files` repeats a path there.
      const [present, shown] = list === 'files' ? [[one, two], [one]] : [[one], [one, two]];
      saveSpendLedger(folder, 'one', [spendRecord(path.join(folder, 'kept.jsonl'))]);
      const before = ledgerText(folder);
      const snapshot = snapshotSpendLedger(present, shown);
      const text: string[] = [];
      assert.throws(() => {
        for (const piece of spendLedgerPieces('one', snapshot)) if (piece !== null) text.push(piece);
      }, SpendLedgerDuplicatePath);
      assert.deepEqual(text, [], 'the refused save gave a text piece');
      assert.throws(() => saveSpendLedger(folder, 'one', present, shown), SpendLedgerDuplicatePath);
      await assert.rejects(
        within(saveSpendLedgerAsync(folder, 'one', snapshot, { sliceMs: 0 }), 'the sliced save never ended'),
        SpendLedgerDuplicatePath,
      );
      assert.equal(ledgerText(folder), before, 'a refused save changed the ledger on disk');
      assert.deepEqual(
        fs.readdirSync(folder).filter((name) => name.endsWith('.tmp')),
        [],
        'a refused save left a temporary',
      );
    } finally {
      vi.restoreAllMocks();
    }
  },
);

test('a ledger save normalizes each raw path once and writes that path for each record of it in both lists', () => {
  const calls = new Map<string, number>();
  // Each later normalization of a raw path gives another path, as a link that changes during the save does.
  const normalize = (file: string) => {
    const call = (calls.get(file) ?? 0) + 1;
    calls.set(file, call);
    return `${file}#${call}`;
  };
  const walked = spendRecord('walked.jsonl');
  // Another object of the same raw path with other content, so the display list holds it in full.
  const revision = { ...walked, size: 20, mtimeMs: 2, offset: 20 };
  const other = spendRecord('other.jsonl');
  const snapshot = snapshotSpendLedger([walked, other], [revision, other]);
  const ledger = JSON.parse(
    [...spendLedgerPieces('one', snapshot, normalize)].filter((piece) => piece !== null).join(''),
  );
  assert.deepEqual([...calls.values()], [1, 1], 'the save normalized a raw path more than once');
  assert.equal(ledger.files[0].file, `${walked.file}#1`);
  assert.equal(ledger.displayFiles[0].file, `${walked.file}#1`, 'the display record took another path than the walk');
  assert.deepEqual(ledger.displayFiles.slice(1), [1]);
});

test('a display record of the path of a present record serializes as its index while that path changes during the save', async () => {
  try {
    const links = linkedPaths();
    const folder = dir();
    const [file, moved] = [path.join(folder, 'p.jsonl'), path.join(folder, 'q.jsonl')];
    links.set(normalizeWorkspace(file), file);
    const present = [spendRecord(file)];
    // The display record has the path and the content of the present record in another object.
    const shown = [{ ...present[0] }];
    const expected = dir();
    saveSpendLedger(expected, 'one', present, shown);
    let changed = false;
    // The first pause comes after the walk read the path. A missing-source check then drops its normalization, and the
    // path is now a link to another file.
    await within(
      saveWithPauses(folder, present, shown, () => {
        if (changed) return;
        changed = true;
        links.set(normalizeWorkspace(present[0].file), moved);
        invalidateSpendFileNormalization(present[0].file);
      }),
      'the save never ended',
    );
    assert.equal(changed, true, 'no path changed during the save');
    assert.deepEqual(JSON.parse(ledgerText(folder)).displayFiles, [0], 'the display record was written in full');
    assert.equal(ledgerText(folder), ledgerText(expected), 'the save did not write the ledger of its lists');
  } finally {
    vi.restoreAllMocks();
  }
});

test('a sliced ledger save completes while each pause drops the normalization of a missing source', async () => {
  try {
    const links = linkedPaths();
    const folder = dir();
    const [present, missing] = [path.join(folder, 'present.jsonl'), path.join(folder, 'missing.jsonl')];
    links.set(normalizeWorkspace(present), present);
    const files = [spendRecord(present), spendRecord(missing)];
    const expected = dir();
    saveSpendLedger(expected, 'one', files);
    let dropped = 0;
    await assert.doesNotReject(
      within(
        saveWithPauses(folder, files, files, () => {
          // An index step normalizes the missing source again, and its next check drops that value.
          normalizeSpendFile(files[1].file);
          dropped++;
          invalidateSpendFileNormalization(files[1].file);
        }),
        'the save never ended',
      ),
      'the save stopped while the missing source kept its path',
    );
    assert.ok(dropped > 1, `the normalization dropped ${dropped} times`);
    assert.equal(ledgerText(folder), ledgerText(expected), 'the save did not write the ledger of its lists');
  } finally {
    vi.restoreAllMocks();
  }
});

test.each(['settled', 'marked'] as const)(
  'a ledger save queue whose %s call throws reports the error and still ends its idle wait',
  async (call) => {
    const failures: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    try {
      const queue = new SpendLedgerSaveQueue({
        save: () => held,
        settled: () => {
          if (call === 'settled') throw new Error('settled threw');
        },
        marked: () => {
          if (call === 'marked') throw new Error('marked threw');
        },
        failed: (error) => failures.push(error instanceof Error ? error.message : String(error)),
      });
      queue.enqueue({
        target: 'ledger.json',
        directory: 'storage',
        workspace: 'one',
        snapshot: snapshotSpendLedger([]),
        epoch: 0,
        reason: 'quiet',
        check: () => true,
      });
      // One more save is asked for while the first one runs, so the queue calls `marked` when it runs empty.
      queue.ask('quiet');
      const idle = queue.idle();
      release();
      await within(idle, `the idle wait never ended after the ${call} call threw`);
      assert.deepEqual(failures, [`${call} threw`], `the queue did not report the error of its ${call} call`);
      assert.equal(queue.busy, false);
    } finally {
      release();
    }
  },
);

test('cache rewrites preserve historical lifetime usage and missing sources in the existing array format', () => {
  const folder = dir();
  const source = path.join(folder, 'source.jsonl');
  const now = stamp('2026-10-04T12:00:00');
  fs.writeFileSync(source, JSON.stringify(event(now, { reportedCost: 4.25 })) + '\n');
  const complete = indexSpendFile(undefined, source, 'one', reducer, now).record;
  const historical = {
    ...complete,
    file: normalizeSpendFile(path.join(folder, 'historical.jsonl')),
    lifetimeBuckets: [
      ...complete.lifetimeBuckets!,
      ...aggregateUsageEvents([event(stamp('2026-08-01T12:00:00'), { reportedCost: 9 })]),
    ],
  };
  const missing = {
    ...complete,
    file: normalizeSpendFile(path.join(folder, 'missing.jsonl')),
    missingAt: now,
  };
  const records = [complete, historical, missing];
  saveSpendLedger(folder, 'one', records);
  const stored = JSON.parse(ledgerText(folder));
  assert.ok(Array.isArray(stored.files[0].lifetimeBuckets));
  assert.deepEqual(stored.files[1].lifetimeBuckets, historical.lifetimeBuckets);
  assert.ok(Array.isArray(stored.files[2].lifetimeBuckets));
  const loaded = loadSpendLedger(folder, 'one');
  assert.deepEqual(loaded.files, records);
  assert.deepEqual(
    prepareProjectSpendView(loadSpendLedger(folder, 'one').completeFiles, publicProjectSpendPrice, { now }),
    prepareProjectSpendView(records, publicProjectSpendPrice, { now }),
  );
  const retainedInput = loaded.files[0].lifetimeBuckets![0].usage.input;
  loaded.files[0].buckets[0].usage.input++;
  assert.equal(loaded.files[0].lifetimeBuckets![0].usage.input, retainedInput);
  const expired = pruneSpendFiles(loadSpendLedger(folder, 'one').files, stamp('2026-12-01T12:00:00'));
  assert.equal(expired[0].buckets.length, 0);
  assert.deepEqual(expired[0].lifetimeBuckets, complete.lifetimeBuckets);

  fs.writeFileSync(path.join(folder, ledgerName(folder)), JSON.stringify(stored));
  assert.deepEqual(loadSpendLedger(folder, 'one').files, records);
  stored.files[0].lifetimeBuckets = false;
  fs.writeFileSync(path.join(folder, ledgerName(folder)), JSON.stringify(stored));
  assert.deepEqual(loadSpendLedger(folder, 'one').files, []);
});

test('a valid ledger restores canonical record paths without resolving them again', () => {
  const folder = dir();
  const sources = ['one.jsonl', 'two.jsonl'].map((name) => path.join(folder, name));
  for (const source of sources) {
    fs.writeFileSync(source, '');
  }
  const records = sources.map((source) =>
    spendRecord(source, {
      file: normalizeSpendFile(source),
      parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
      complete: true,
    }),
  );
  saveSpendLedger(folder, 'one', records);
  for (const record of records) {
    invalidateSpendFileNormalization(record.file);
  }
  const nativeRealpath = fs.realpathSync.native;
  let realpathCalls = 0;
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((candidate: fs.PathLike) => {
    realpathCalls++;
    return nativeRealpath(candidate);
  });

  const loaded = loadSpendLedger(folder, 'one');

  assert.deepEqual(
    loaded.files.map((record) => record.file),
    records.map((record) => record.file),
  );
  assert.equal(realpathCalls, 0, 'restoring canonical ledger paths resolved every source again');
});

test('ledger restoration keeps lexical platform path normalization', () => {
  const folder = dir();
  const source = path.join(folder, 'Case-Source.jsonl');
  fs.writeFileSync(source, '');
  saveSpendLedger(folder, 'one', [spendRecord(source, { complete: true })]);
  const target = path.join(folder, ledgerName(folder));
  const saved = JSON.parse(ledgerText(folder)) as { files: Array<{ file: string }> };
  saved.files[0].file =
    process.platform === 'win32'
      ? saved.files[0].file.toUpperCase()
      : path.join(path.dirname(saved.files[0].file), '.', path.basename(saved.files[0].file));
  fs.writeFileSync(target, JSON.stringify(saved));

  assert.equal(loadSpendLedger(folder, 'one').files[0].file, normalizeWorkspace(saved.files[0].file));
});

test('lifetime projection does not resolve restored canonical records again', () => {
  const folder = dir();
  const source = path.join(folder, 'source.jsonl');
  fs.writeFileSync(source, '');
  const record = spendRecord(source, {
    file: normalizeSpendFile(source),
    complete: true,
    turnCount: 1,
    compactionCount: 0,
    firstTurnAt: 1,
    lastTurnAt: 2,
    newestTurnStartedAt: 1,
    outcome: { finished: true, error: false, interrupted: false, endedAt: 2 },
  });
  saveSpendLedger(folder, 'one', [record]);
  const loaded = loadSpendLedger(folder, 'one').files[0];
  invalidateSpendFileNormalization(source);
  invalidateSpendFileNormalization(loaded.file);
  const nativeRealpath = fs.realpathSync.native;
  let realpathCalls = 0;
  vi.spyOn(fs.realpathSync, 'native').mockImplementation((candidate: fs.PathLike) => {
    realpathCalls++;
    return nativeRealpath(candidate);
  });
  const sources = [{ sessionId: 'session', file: source, primary: true }];

  sessionSpendPartsBySession([loaded], sources);
  sessionTurnStatsBySession([loaded], sources);
  sessionRailFactsBySession({ source: loaded }, sources);

  assert.equal(realpathCalls, 0, 'projecting restored records repeated startup realpath work');
});

test('a checkpoint does not serialize an in-progress JSONL record', () => {
  const folder = dir();
  const held = Buffer.alloc(2 * 1024 * 1024, 0x78);
  const record = {
    file: 'large.jsonl',
    workspace: normalizeWorkspace('one'),
    size: held.length + 10,
    mtimeMs: 1,
    offset: 10,
    scanOffset: held.length + 10,
    trailing: held.toString('utf8'),
    trailingBytes: held.toString('base64'),
    pendingBytes: held.toString('base64'),
    buckets: [],
    lifetimeBuckets: [],
    indexedAt: 1,
    complete: false,
  };
  saveSpendLedger(folder, 'one', [record]);
  const [saved] = loadSpendLedger(folder, 'one').files;
  assert.equal(saved.offset, 10);
  assert.equal(saved.scanOffset, 10);
  assert.equal(saved.trailing, '');
  assert.equal(saved.trailingBytes, undefined);
  assert.equal(saved.pendingBytes, undefined);
  assert.ok(fs.statSync(path.join(folder, fs.readdirSync(folder)[0])).size < 10_000);
});

const spendRecord = (name: string, more: Partial<SpendFileIndex> = {}): SpendFileIndex => ({
  file: normalizeSpendFile(name),
  workspace: normalizeWorkspace('one'),
  size: 10,
  mtimeMs: 1,
  offset: 10,
  trailing: '',
  buckets: [],
  lifetimeBuckets: [],
  indexedAt: 1,
  ...more,
});

// One record worth `dollars`, at one request per dollar so the pick orders by its total.
const dollarRecord = (name: string, dollars: number, more: Partial<SpendFileIndex> = {}): SpendFileIndex =>
  spendRecord(name, {
    lifetimeBuckets: [
      { requests: dollars, reportedCost: dollars, reportedCostBasis: 'list' } as unknown as ProjectUsageBucket,
    ],
    ...more,
  });

const compressedCandidate = (
  name: string,
  dollars: number | null,
  more: Partial<CompressedSpendCandidate> = {},
): CompressedSpendCandidate => ({
  pairKey: normalizeSpendFile(name),
  threadId: 'thread',
  spend: dollars === null ? null : dollarRecord(name, dollars),
  complete: true,
  ...more,
});

const noSessionId = () => null;

test('an adopted $7 compression shows $7, and a resume shows the twin until the appends finish', () => {
  const plain = 'rollout-a.jsonl';
  const shown = (files: SpendFileIndex[], candidate: CompressedSpendCandidate) =>
    compressedSpendDisplayFiles(files, [candidate], noSessionId).map((record) => spendRecordTotal(record).dollars);
  // The ledger keeps the plain record, and the join shows one total.
  assert.deepEqual(shown([dollarRecord(plain, 7)], compressedCandidate(plain, 7)), [7]);
  // A resume rescans the plain file from byte 0: while the scan runs the plain record is incomplete, so the twin's $7 shows.
  assert.deepEqual(
    shown([dollarRecord(plain, 2, { complete: false })], compressedCandidate(plain, 7)),
    [7],
    'a rescan of the plain file lowered the shown total',
  );
  // The appends finish, and the $10 plain record is the largest complete total.
  assert.deepEqual(shown([dollarRecord(plain, 10)], compressedCandidate(plain, 7)), [10]);
});

test('a second compression shows the plain $10 before the backfill decode and the compressed $10 after, also when the decode skips usage', () => {
  const plain = 'rollout-b.jsonl';
  const display = (candidate: CompressedSpendCandidate) =>
    compressedSpendDisplayFiles([dollarRecord(plain, 10)], [candidate], noSessionId).map(
      (record) => spendRecordTotal(record).dollars,
    );
  // Before its decode, the adopted entry and the plain record both hold $10.
  assert.deepEqual(display(compressedCandidate(plain, 10)), [10]);
  // After the decode, the compressed record holds the same stream.
  assert.deepEqual(display(compressedCandidate(plain, 10, { spend: dollarRecord(plain, 10) })), [10]);
  // A decode that skips a usage record reports $8 with the mark. The plain record keeps the shown total.
  assert.deepEqual(display(compressedCandidate(plain, 8)), [10]);
});

test('a twin of another thread joins nothing and the plain record counts as it did', () => {
  const plain = dollarRecord('rollout-c.jsonl', 5);
  const other = compressedCandidate('rollout-other.jsonl', 9, { threadId: 'other-thread' });
  const shown = compressedSpendDisplayFiles([plain], [other], () => 'this-thread');
  assert.deepEqual(
    shown.map((record) => record.file).sort(),
    [other.spend!.file, plain.file].sort(),
    'the unrelated twin took the plain record',
  );
});

test.skipIf(process.platform === 'win32' && !process.env.SystemRoot)(
  'a plain record joins an entry through a junction alias of its directory',
  () => {
    const root = dir();
    const real = path.join(root, 'real');
    fs.mkdirSync(real);
    const alias = path.join(root, 'alias');
    fs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const twinPath = path.join(real, 'rollout-e.jsonl');
    fs.writeFileSync(twinPath, '{}');
    const plain = dollarRecord(twinPath, 2, { file: path.join(alias, 'rollout-e.jsonl') });
    assert.notEqual(plain.file, normalizeSpendFile(twinPath), 'the record does not name the alias');
    const entry = compressedCandidate(twinPath, 9);
    const shown = compressedSpendDisplayFiles([plain], [entry], noSessionId);
    assert.deepEqual(
      shown.map((record) => spendRecordTotal(record).dollars),
      [9],
      'the join did not follow the alias',
    );
    invalidateSpendFileNormalization(path.join(alias, 'rollout-e.jsonl'));
  },
);

// Both separators end a part on every host, so each row has one answer on Windows, macOS and Linux.
test.each([
  ['a forward slash path', 'D:/sessions/2026/12/02/rollout-a.jsonl', 'rollout-a.jsonl'],
  ['a backslash path', 'D:\\sessions\\2026\\rollout-b.jsonl', 'rollout-b.jsonl'],
  ['a mixed path', 'D:/sessions\\2026/12\\rollout-c.jsonl', 'rollout-c.jsonl'],
  ['a name in upper case', '/home/me/sessions/ROLLOUT-D.JSONL', 'rollout-d.jsonl'],
  ['a .zst ending', '/home/me/sessions/rollout-e.jsonl.zst', 'rollout-e.jsonl'],
  ['a .ZST ending', '/home/me/sessions/rollout-f.jsonl.ZST', 'rollout-f.jsonl.zst'],
  ['a name with no separator', 'rollout-g.jsonl', 'rollout-g.jsonl'],
  ['a trailing slash', '/s/b.jsonl/', null],
  ['a trailing backslash', 'C:\\s\\b.jsonl\\', null],
  ['a last part of .', '/s/b.jsonl/.', null],
  ['a last part of ..', '/s/b.jsonl/..', null],
  ['a last part of .zst', '/s/.zst', null],
  ['a drive-relative name', 'C:b.jsonl', null],
] as const)('the spend file name of %s in %s is %s', (_shape, file, name) => {
  assert.equal(spendFileName(file), name);
});

test('a thread with no complete record counts its plain records as they stand', () => {
  const plain = dollarRecord('rollout-f.jsonl', 2, { complete: false });
  const incomplete = compressedCandidate('rollout-f.jsonl', 5, { complete: false });
  assert.deepEqual(compressedSpendDisplayFiles([plain], [incomplete], noSessionId), [plain]);
});

test('other threads pass through the pick unchanged and no candidate leaves the list as it was', () => {
  const unrelated = dollarRecord('rollout-g.jsonl', 4);
  assert.deepEqual(compressedSpendDisplayFiles([unrelated], [], noSessionId), [unrelated]);
  const another = dollarRecord('rollout-h.jsonl', 1);
  const pick = compressedSpendDisplayFiles(
    [unrelated, another],
    [compressedCandidate('rollout-h.jsonl', 3)],
    noSessionId,
  );
  assert.deepEqual(pick.length, 2);
  assert.ok(pick.includes(unrelated));
});

// A compressed candidate whose spend record holds a reducer state, as the worker stores it, and the same candidate in
// the display form that the host keeps.
const withState = (record: SpendFileIndex, state: object = {}): SpendFileIndex => ({
  ...record,
  parserKind: 'codex',
  parserState: {
    recentRequestEvents: [{ requestKey: 'kept-only-in-the-store' }],
    pendingOwnership: {},
    pendingRequests: {},
    ...state,
  },
});
const displayCandidate = (candidate: CompressedSpendCandidate): CompressedSpendCandidate => ({
  ...candidate,
  spend: candidate.spend && spendDisplayRecord(candidate.spend as SpendFileIndex),
});

// One priced request of `input` tokens of GPT-6.2 Sol in `tier`. The ultrafast rate doubles at the 2027-03-01 deadline.
const pricedBucket = (more: Partial<ProjectUsageBucket>): ProjectUsageBucket => ({
  localDate: '2027-02-28',
  agent: 'Codex',
  provider: 'openai',
  model: 'gpt-6.2-sol',
  contextWindow: null,
  contextBand: 'short',
  billingClass: 'metered',
  inferenceClass: null,
  serviceTier: null,
  reportedCost: null,
  usage: { ...emptyUsage(), requests: 1 },
  requests: 1,
  ...more,
});
const pricedRecord = (name: string, tier: string, input: number): SpendFileIndex =>
  spendRecord(name, {
    lifetimeBuckets: [pricedBucket({ serviceTier: tier, usage: { ...emptyUsage(), input, requests: 1 } })],
  });

test('the display form of a compressed spend record shows the same pick, Project cost and session costs as the full form', () => {
  const deadline = Date.parse('2027-03-01T08:00:00Z');
  // Each candidate records its usage on `date`, both dated and lifetime.
  const record = (
    name: string,
    dollars: number,
    requests = dollars,
    more: Partial<SpendFileIndex> = {},
    date = '2026-09-01',
  ) => {
    const bucket = pricedBucket({ localDate: date, requests, reportedCost: dollars, reportedCostBasis: 'list' });
    return spendRecord(name, { buckets: [bucket], lifetimeBuckets: [bucket], ...more });
  };
  const datedPricedRecord = (name: string, tier: string, input: number): SpendFileIndex => {
    const priced = pricedRecord(name, tier, input);
    return { ...priced, buckets: priced.lifetimeBuckets ?? [] };
  };
  const candidate = (
    name: string,
    spend: SpendFileIndex,
    threadId = 'thread',
    state: object = {},
  ): CompressedSpendCandidate => ({
    pairKey: normalizeSpendFile(name),
    threadId,
    spend: withState(spend, state),
    complete: true,
  });
  // A delegated child of every session, a compressed rollout of its own thread.
  const childFile = 'rollout-child.jsonl';
  const childDollars = 2;
  const child = (date?: string) =>
    candidate(childFile, record(childFile, childDollars, childDollars, {}, date), 'child-thread', {
      agentPath: '/root/reviewer',
    });
  const scenarios: {
    name: string;
    files: SpendFileIndex[];
    candidates: CompressedSpendCandidate[];
    sessionIdOf?: (file: string) => string | null;
    date?: string;
    quotedAt?: number;
    shown: { dollars: number; requests: number }[];
  }[] = [
    {
      name: 'an adopted twin',
      files: [record('rollout-a.jsonl', 7)],
      candidates: [candidate('rollout-a.jsonl', record('rollout-a.jsonl', 7))],
      shown: [{ dollars: 7, requests: 7 }],
    },
    {
      name: 'a resumed plain file',
      files: [record('rollout-b.jsonl', 2, 2, { complete: false })],
      candidates: [candidate('rollout-b.jsonl', record('rollout-b.jsonl', 7))],
      shown: [{ dollars: 7, requests: 7 }],
    },
    {
      name: 'a plain alias',
      files: [record('rollout-c-alias.jsonl', 3)],
      candidates: [candidate('rollout-c.jsonl', record('rollout-c.jsonl', 9), 'thread-c')],
      sessionIdOf: (file) => (file === normalizeSpendFile('rollout-c-alias.jsonl') ? 'thread-c' : null),
      shown: [{ dollars: 9, requests: 9 }],
    },
    {
      name: 'a same-thread pair under different paths',
      files: [record('rollout-d-plain.jsonl', 8)],
      candidates: [
        candidate('rollout-d-1.jsonl', record('rollout-d-1.jsonl', 7)),
        candidate('rollout-d-2.jsonl', record('rollout-d-2.jsonl', 10)),
      ],
      sessionIdOf: (file) => (file === normalizeSpendFile('rollout-d-plain.jsonl') ? 'thread' : null),
      shown: [{ dollars: 10, requests: 10 }],
    },
    {
      // The candidate with fewer requests comes first, so a pick that ignores request counts keeps it.
      name: 'an equal-dollar pair with unequal request counts',
      files: [],
      candidates: [
        candidate('rollout-e-2.jsonl', record('rollout-e-2.jsonl', 5, 5)),
        candidate('rollout-e-1.jsonl', record('rollout-e-1.jsonl', 5, 7)),
      ],
      shown: [{ dollars: 5, requests: 7 }],
    },
    {
      name: 'a priority pair before the pricing deadline',
      files: [],
      candidates: [
        candidate('rollout-f-1.jsonl', datedPricedRecord('rollout-f-1.jsonl', 'ultrafast', 100_000)),
        candidate('rollout-f-2.jsonl', datedPricedRecord('rollout-f-2.jsonl', 'priority', 250_000)),
      ],
      date: '2027-02-28',
      quotedAt: deadline - 1_000,
      shown: [{ dollars: 1, requests: 1 }],
    },
    {
      name: 'the same pair after the pricing deadline',
      files: [],
      candidates: [
        candidate('rollout-f-1.jsonl', datedPricedRecord('rollout-f-1.jsonl', 'ultrafast', 100_000)),
        candidate('rollout-f-2.jsonl', datedPricedRecord('rollout-f-2.jsonl', 'priority', 250_000)),
      ],
      date: '2027-02-28',
      quotedAt: deadline + 1_000,
      shown: [{ dollars: 1.2, requests: 1 }],
    },
  ];
  const rounded = (dollars: number | null | undefined) =>
    dollars === null || dollars === undefined ? null : Math.round(dollars * 1e6) / 1e6;
  for (const scenario of scenarios) {
    const date = scenario.date ?? '2026-09-01';
    const now = stamp(`${date}T12:00:00`);
    const quotedAt = scenario.quotedAt ?? now;
    const screen = (candidates: CompressedSpendCandidate[]) => {
      const picked = compressedSpendDisplayFiles(
        scenario.files,
        candidates,
        scenario.sessionIdOf ?? noSessionId,
        quotedAt,
      );
      const sources = picked.map((spend) => ({
        sessionId: 'thread',
        file: spend.file,
        primary: spend.file !== normalizeSpendFile(childFile),
      }));
      const coverage = new Map<string, SessionSpendCoverage>();
      const session = sessionSpendPartsBySession(picked, sources, undefined, undefined, coverage);
      const parts = session.thread ?? [];
      const project = prepareProjectSpendView(picked, publicProjectSpendPrice, { now, quotedAt });
      const cost = (held: SessionSpendPart[]) =>
        rounded(
          sessionCostProjection(held.map(sessionCostUsageOf), coverage.get('thread'), { quotedAt }).total.dollars,
        );
      return {
        shown: picked
          .filter((spend) => spend.file !== normalizeSpendFile(childFile))
          .map((spend) => {
            const total = spendRecordTotal(spend, quotedAt);
            return { dollars: rounded(total.dollars), requests: total.requests };
          }),
        costs: {
          project: rounded(project.windows.find((window) => window.id === 'sevenDays')?.dollars),
          session: cost(parts),
          delegated: cost(parts.filter((part) => part.role === 'delegated')),
          label: parts.find((part) => part.role === 'delegated')?.agentName,
        },
        project,
        session,
        coverage: [...coverage],
      };
    };
    const candidates = [...scenario.candidates, child(scenario.date)];
    const full = screen(candidates);
    const display = screen(candidates.map(displayCandidate));
    const main = scenario.shown[0].dollars;
    assert.deepEqual(full.shown, scenario.shown, `${scenario.name}: the full form`);
    assert.deepEqual(
      full.costs,
      {
        project: rounded(main + childDollars),
        session: rounded(main + childDollars),
        delegated: childDollars,
        label: 'reviewer',
      },
      `${scenario.name}: the full form shows other costs`,
    );
    assert.deepEqual(display, full, `${scenario.name}: the display form changed the screen`);
  }
});

test('a compressed child in display form holds its usage open on each pending condition alone, then settles, and keeps its label', () => {
  const at = stamp('2026-08-31T10:00:00Z');
  const buckets = (input: number) =>
    aggregateUsageEvents([
      event(at, { model: 'gpt-6.2-sol', provider: 'openai', usage: { ...usage(), requests: 1, input } }),
    ]);
  const parent = spendRecord('parent', { mtimeMs: at, lifetimeBuckets: buckets(100_000) });
  const child = (state: object) =>
    spendDisplayRecord(
      withState(spendRecord('child', { mtimeMs: at, lifetimeBuckets: buckets(40_000) }), {
        agentPath: '/root/reviewer',
        openingSessionId: 'child-thread',
        ...state,
      }),
    );
  const sources = [
    { sessionId: 'parent', file: 'parent', primary: true },
    { sessionId: 'parent', file: 'child', primary: false },
  ];
  const read = (record: SpendRecordView) => {
    const coverage = new Map<string, SessionSpendCoverage>();
    const parts = sessionSpendPartsBySession([parent, record], sources, undefined, undefined, coverage).parent;
    const project = prepareProjectSpendView([parent, record], publicProjectSpendPrice, { now: at, quotedAt: at });
    return {
      partial: sessionCostProjection(parts.map(sessionCostUsageOf), coverage.get('parent')).total.partial,
      projectPartial: project.windows.slice(1).some((window) => window.partial),
      label: parts.find((part) => part.role === 'delegated')?.agentName,
    };
  };
  for (const [name, state, open] of [
    ['an ownership-only state', { pendingOwnership: { turn: true } }, true],
    ['a requests-only state', { pendingRequests: { request: [{ at: 1 }] } }, true],
    ['an empty request array', { pendingRequests: { request: [] } }, false],
  ] as const) {
    const pending = read(child(state));
    assert.deepEqual(
      [pending.partial, pending.projectPartial],
      [open, open],
      `${name}: the session or Project cost took the wrong state`,
    );
    assert.equal(pending.label, 'reviewer', `${name}: the delegated label`);
    const settled = read(child({ pendingOwnership: {}, pendingRequests: {} }));
    assert.deepEqual(
      [settled.partial, settled.projectPartial],
      [false, false],
      `${name}: the settled child stayed open`,
    );
  }
});

const ledgerName = (folder: string): string => fs.readdirSync(folder).filter((entry) => entry.endsWith('.json'))[0];

const ledgerText = (folder: string): string => fs.readFileSync(path.join(folder, ledgerName(folder)), 'utf8');

test('persistence accepts one complete Codex usage snapshot and rejects malformed counter arrays', () => {
  const validSnapshot = { turnId: 'turn-1', last: [1, 2, 3, 4, 5, 6], total: [7, 8, 9, 10, 11, 12] };
  const savedRecord = spendRecord('snapshot.jsonl', {
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.codex,
    parserKind: 'codex',
    parserState: { ...emptyCodexUsageReducerState(), lastUsageSnapshot: validSnapshot },
  });
  const folder = dir();
  saveSpendLedger(folder, 'one', [savedRecord]);
  assert.deepEqual(
    (loadSpendLedger(folder, 'one').files[0].parserState as ReturnType<typeof emptyCodexUsageReducerState>)
      .lastUsageSnapshot,
    validSnapshot,
  );

  const target = path.join(folder, ledgerName(folder));
  const saved = JSON.parse(ledgerText(folder)) as {
    files: Array<{ parserState: { lastUsageSnapshot: typeof validSnapshot } }>;
  };
  for (const bad of [[], [1, 2, 3, 4, 5]]) {
    const malformed = structuredClone(saved);
    malformed.files[0].parserState.lastUsageSnapshot.last = bad;
    fs.writeFileSync(target, JSON.stringify(malformed));
    assert.deepEqual(loadSpendLedger(folder, 'one').files, []);
  }
});

test('persistence keeps a withdrawn Claude command turn and rejects a damaged one', () => {
  const turn = { open: true, answered: false, startedAt: 2000, endedAt: 3000, firstTurnAt: 1000, outcome: null };
  const savedRecord = spendRecord('withdrawn.jsonl', {
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserKind: 'claude',
    parserState: {
      ...emptyClaudeUsageReducerState(),
      currentTurnPrevious: { ...turn, localStopAt: 2500 },
      currentTurnWithdrawn: { ...turn, compact: false, localStopAt: 2500 },
    },
  });
  const folder = dir();
  saveSpendLedger(folder, 'one', [savedRecord]);
  const state = loadSpendLedger(folder, 'one').files[0]?.parserState as ClaudeUsageReducerState | undefined;
  assert.deepEqual(
    [state?.currentTurnPrevious, state?.currentTurnWithdrawn],
    [
      { ...turn, localStopAt: 2500 },
      { ...turn, compact: false, localStopAt: 2500 },
    ],
  );

  const target = path.join(folder, ledgerName(folder));
  const saved = JSON.parse(ledgerText(folder)) as { files: Array<{ parserState: Record<string, any> }> };
  for (const [field, key, bad] of [
    ['currentTurnWithdrawn', 'compact', 'yes'],
    ['currentTurnWithdrawn', 'localStopAt', 'soon'],
    ['currentTurnPrevious', 'localStopAt', 'soon'],
  ] as const) {
    const malformed = structuredClone(saved);
    malformed.files[0].parserState[field][key] = bad;
    fs.writeFileSync(target, JSON.stringify(malformed));
    assert.deepEqual(loadSpendLedger(folder, 'one').files, [], `a damaged ${field}.${key} loaded`);
  }
});

function malformedSpendFixture() {
  const folder = dir();
  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const valid = spendRecord('valid.jsonl', {
    buckets,
    lifetimeBuckets: buckets,
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserKind: 'claude',
    parserState: emptyClaudeUsageReducerState(),
    complete: true,
  });
  saveSpendLedger(folder, 'one', [valid]);
  const target = path.join(folder, ledgerName(folder));
  const saved = JSON.parse(ledgerText(folder)) as {
    parserGeneration: unknown;
    files: Record<string, unknown>[];
    displayFiles: unknown[];
  };
  const changed = (change: (record: Record<string, unknown>) => void): string => {
    const copy = structuredClone(saved);
    change(copy.files[0]);
    copy.files[0].parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS[copy.files[0].parserKind as 'claude' | 'codex'];
    return JSON.stringify(copy);
  };
  const cases = new Map<string, string>([
    [
      'wrong record workspace',
      changed((record) => {
        record.workspace = 'another workspace';
      }),
    ],
    [
      'offset past the file end',
      changed((record) => {
        record.offset = 11;
      }),
    ],
    [
      'invalid calendar date',
      changed((record) => {
        (record.buckets as Record<string, unknown>[])[0].localDate = '2026-02-30';
      }),
    ],
    [
      'negative token count',
      changed((record) => {
        ((record.buckets as Record<string, unknown>[])[0].usage as Record<string, unknown>).input = -1;
      }),
    ],
    [
      'malformed parser state',
      changed((record) => {
        record.parserState = {
          ...emptyClaudeUsageReducerState(),
          seenRequestKeys: [null],
        };
      }),
    ],
    [
      'malformed Codex parser state',
      changed((record) => {
        record.parserState = { ...emptyCodexUsageReducerState(), requestNumber: -1 };
      }),
    ],
    [
      'parser state for another source kind',
      changed((record) => {
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
      }),
    ],
    [
      'event from another source kind',
      changed((record) => {
        record.parserState = {
          ...emptyClaudeUsageReducerState(),
          seenRequestKeys: ['codex:request'],
          requestEvents: { 'codex:request': event(1, { agent: 'codex', requestKey: 'codex:request' }) },
        };
      }),
    ],
    [
      'Claude event in a Codex pending request',
      changed((record) => {
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          recentTurnIds: ['turn'],
          seenTurnIds: { turn: true },
          pendingRequestKeys: ['claude:request'],
          pendingRequests: { turn: [event(1, { agent: 'claude', model: null, requestKey: 'claude:request' })] },
        };
      }),
    ],
    [
      'Codex event in a pending Claude result',
      changed((record) => {
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          pendingClaudeResultIds: ['command'],
          pendingClaudeResults: { command: event(1, { agent: 'codex', requestKey: 'codex:request' }) },
        };
      }),
    ],
    [
      'copied current Codex turn without copied-turn evidence',
      changed((record) => {
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          currentTurnId: 'turn',
          currentTurnCopied: true,
          recentTurnIds: ['turn'],
          seenTurnIds: { turn: true },
        };
      }),
    ],
    [
      'current Codex turn marked copied only in its identity map',
      changed((record) => {
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          currentTurnId: 'turn',
          recentTurnIds: ['turn'],
          seenTurnIds: { turn: true },
          copiedTurnIds: { turn: true },
        };
      }),
    ],
    [
      'duplicate pending Codex request',
      changed((record) => {
        const pending = event(1, { agent: 'codex', model: null, requestKey: 'codex:request' });
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          recentTurnIds: ['turn'],
          seenTurnIds: { turn: true },
          pendingRequestKeys: ['codex:request'],
          pendingRequests: { turn: [pending, pending] },
        };
      }),
    ],
    [
      'pending Codex request with a resolved model',
      changed((record) => {
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          recentTurnIds: ['turn'],
          seenTurnIds: { turn: true },
          pendingRequestKeys: ['codex:request'],
          pendingRequests: { turn: [event(1, { agent: 'codex', requestKey: 'codex:request' })] },
        };
      }),
    ],
    [
      'Codex retention queue above its bound',
      changed((record) => {
        const ids = Array.from({ length: CODEX_USAGE_ASSOCIATION_LIMIT + 1 }, (_, index) => `turn-${index}`);
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          recentTurnIds: ids,
          seenTurnIds: Object.fromEntries(ids.map((id) => [id, true])),
        };
      }),
    ],
    [
      'Codex retention queue that disagrees with its identity map',
      changed((record) => {
        record.parserKind = 'codex';
        record.parserGeneration = PROJECT_SPEND_PARSER_GENERATIONS.codex;
        record.parserState = {
          ...emptyCodexUsageReducerState(),
          recentTurnIds: ['missing'],
        };
      }),
    ],
    [
      'event timestamp outside the JavaScript date range',
      changed((record) => {
        record.parserState = {
          ...emptyClaudeUsageReducerState(),
          seenRequestKeys: ['claude:request'],
          requestEvents: { 'claude:request': event(1e308, { agent: 'claude', requestKey: 'claude:request' }) },
        };
      }),
    ],
    ...[-1, 1.5, '40000', null].map(
      (contextTokens) =>
        [
          `invalid retained context measurement ${JSON.stringify(contextTokens)}`,
          changed((record) => {
            record.parserState = {
              ...emptyClaudeUsageReducerState(),
              seenRequestKeys: ['claude:request'],
              requestEvents: {
                'claude:request': {
                  ...event(1, { agent: 'claude', contextBand: null, requestKey: 'claude:request' }),
                  contextTokens,
                },
              },
            };
          }),
        ] as [string, string],
    ),
    [
      'invalid interrupted checkpoint',
      changed((record) => {
        record.complete = false;
        record.scanOffset = 11;
      }),
    ],
    [
      'interrupted checkpoint with an unaccounted byte gap',
      changed((record) => {
        record.complete = false;
        record.size = 100;
        record.scanOffset = 50;
      }),
    ],
    [
      'completed checkpoint with unaccounted trailing bytes',
      changed((record) => {
        record.trailing = 'skipped';
        record.trailingBytes = Buffer.from('skipped').toString('base64');
      }),
    ],
    [
      'legacy completed checkpoint with an unaccounted trailing string',
      changed((record) => {
        record.trailing = 'skipped';
      }),
    ],
    [
      'timestamp outside the JavaScript date range',
      changed((record) => {
        record.mtimeMs = 1e308;
      }),
    ],
    [
      'nonfinite token count',
      changed((record) => {
        ((record.buckets as Record<string, unknown>[])[0].usage as Record<string, unknown>).input = '__INFINITY__';
      }).replace('"__INFINITY__"', '1e400'),
    ],
    [
      'negative compaction count',
      changed((record) => {
        record.compactionCount = -1;
      }),
    ],
    [
      'non-integer compaction count',
      changed((record) => {
        record.compactionCount = 1.5;
      }),
    ],
    [
      'non-numeric first turn timestamp',
      changed((record) => {
        record.firstTurnAt = 'not-a-timestamp';
      }),
    ],
    [
      'last turn timestamp outside the JavaScript date range',
      changed((record) => {
        record.lastTurnAt = 1e308;
      }),
    ],
    [
      'last turn earlier than the first turn',
      changed((record) => {
        record.firstTurnAt = stamp('2026-08-31T10:00:00');
        record.lastTurnAt = stamp('2026-08-31T09:00:00');
      }),
    ],
    [
      'first turn without a matching last turn',
      changed((record) => {
        record.firstTurnAt = stamp('2026-08-31T09:00:00');
      }),
    ],
    [
      'last turn without a matching first turn',
      changed((record) => {
        record.lastTurnAt = stamp('2026-08-31T09:00:00');
      }),
    ],
  ]);

  return { cases, folder, saved, target };
}

const malformedSpend = malformedSpendFixture();

describe('persisted spend validation refuses malformed nested state before it reaches totals', () => {
  test.each([...malformedSpend.cases])('%s', (_name, ledger) => {
    fs.writeFileSync(malformedSpend.target, ledger);
    const loaded = loadSpendLedger(malformedSpend.folder, 'one');
    assert.deepEqual(loaded.files, []);
    assert.deepEqual(loaded.completeFiles, []);
  });

  test('malformed ledger version', () => {
    fs.writeFileSync(malformedSpend.target, JSON.stringify({ ...malformedSpend.saved, parserGeneration: '4' }));
    assert.deepEqual(loadSpendLedger(malformedSpend.folder, 'one').files, []);
  });
});

function duplicateSpendFixture() {
  const folder = dir();
  const bucket = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))])[0];
  const valid = spendRecord('valid.jsonl', {
    buckets: [bucket],
    lifetimeBuckets: [bucket],
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserKind: 'claude',
    parserState: emptyClaudeUsageReducerState(),
    complete: true,
  });
  saveSpendLedger(folder, 'one', [valid]);
  const target = path.join(folder, ledgerName(folder));
  const saved = JSON.parse(ledgerText(folder)) as {
    files: Record<string, unknown>[];
    displayFiles: unknown[];
  };

  return { folder, saved, target };
}

const duplicateSpend = duplicateSpendFixture();

describe('persisted spend validation rejects duplicate bucket and source identities', () => {
  test('duplicate current bucket', () => {
    const { folder, saved, target } = duplicateSpend;
    const copy = structuredClone(saved);
    const buckets = copy.files[0].buckets as unknown[];
    buckets.push(structuredClone(buckets[0]));
    fs.writeFileSync(target, JSON.stringify(copy));
    assert.deepEqual(loadSpendLedger(folder, 'one').files, []);
  });
  test('duplicate lifetime bucket', () => {
    const { folder, saved, target } = duplicateSpend;
    const copy = structuredClone(saved);
    const buckets = copy.files[0].lifetimeBuckets as unknown[];
    buckets.push(structuredClone(buckets[0]));
    fs.writeFileSync(target, JSON.stringify(copy));
    assert.deepEqual(loadSpendLedger(folder, 'one').files, []);
  });
  test('same source under a noncanonical path', () => {
    const { folder, saved, target } = duplicateSpend;
    const copy = structuredClone(saved);
    const duplicate = structuredClone(copy.files[0]);
    duplicate.file = path.join('.', path.basename(String(duplicate.file)));
    copy.files.push(duplicate);
    copy.displayFiles = [0, 1];
    fs.writeFileSync(target, JSON.stringify(copy));
    assert.deepEqual(loadSpendLedger(folder, 'one').files, []);
  });
});

test('a record from a reducer that reports zero turns and no span passes stored-record validation', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const at = (second: number) => new Date(Date.UTC(2026, 7, 25, 12, 0, second)).toISOString();
  const line = (payload: Record<string, unknown>, second: number) =>
    JSON.stringify({
      timestamp: at(second),
      type: 'event_msg',
      payload,
    });
  // The Codex reducer reports no turn span for this empty task. Stored-record validation must accept both absent timestamps.

  fs.writeFileSync(
    file,
    [
      line({ type: 'task_started', turn_id: 'empty-one' }, 1),
      line({ type: 'task_complete', turn_id: 'empty-one', last_agent_message: '' }, 2),
    ].join('\n') + '\n',
  );

  const indexed = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, 1).record;
  assert.equal(indexed.turnCount, 0);
  assert.equal(indexed.firstTurnAt, null);
  assert.equal(indexed.lastTurnAt, null);

  saveSpendLedger(folder, 'w', [indexed]);
  const loaded = loadSpendLedger(folder, 'w');
  assert.equal(loaded.files.length, 1, 'a record with both span timestamps null was rejected');
  assert.equal(loaded.files[0].firstTurnAt, null);
  assert.equal(loaded.files[0].lastTurnAt, null);
});

test('a saved Claude index withdraws a local command whose answer arrives after the load', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const prompt = (text: string, second: number, uuid: string) =>
    JSON.stringify({ type: 'user', uuid, timestamp: at(second), message: { role: 'user', content: text } });
  const indexed = createClaudeUsageLineReducer();
  indexed.pushLine(prompt('an unanswered prompt', 0, 'prompt-1'));
  indexed.pushLine(
    prompt('<command-name>/rename</command-name>\n<command-args>next name</command-args>', 1, 'rename-1'),
  );
  const folder = dir();
  const saved = spendRecord('local-command.jsonl', {
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserKind: 'claude',
    parserState: indexed.snapshot(),
  });
  saveSpendLedger(folder, 'one', [saved]);
  const loaded = loadSpendLedger(folder, 'one').files[0];
  assert.ok(loaded.parserState, 'the saved index state was rejected on load');

  const resumed = createClaudeUsageLineReducer(loaded.parserState as ClaudeUsageReducerState);
  resumed.pushLine(
    JSON.stringify({
      type: 'system',
      subtype: 'local_command',
      parentUuid: 'rename-1',
      timestamp: at(1),
      content: '<local-command-stdout>Session renamed to: next name</local-command-stdout>',
    }),
  );
  assert.equal(resumed.turnCount(), 1, 'the loaded index counts the command as a turn');
  assert.equal(
    resumed.newestTurnOutcome()?.startedAt,
    Date.parse(at(0)),
    'the loaded index lost the unanswered prompt',
  );

  // The withdrawn command is saved with the index, so model work read after a second load
  // answers the prompt before it and clears the stop the answer gave that prompt.
  saveSpendLedger(folder, 'one', [
    spendRecord('local-command.jsonl', {
      parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
      parserKind: 'claude',
      parserState: resumed.snapshot(),
    }),
  ]);
  const reloaded = loadSpendLedger(folder, 'one').files[0];
  assert.ok(reloaded.parserState, 'the saved withdrawn command was rejected on load');
  const again = createClaudeUsageLineReducer(reloaded.parserState as ClaudeUsageReducerState);
  again.pushLine(
    JSON.stringify({
      type: 'assistant',
      timestamp: at(2),
      message: {
        role: 'assistant',
        id: 'reply-1',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'The prompt is answered.' }],
      },
    }),
  );
  assert.equal(again.turnCount(), 1, 'the reloaded index counts the command as a turn');
  assert.equal(again.newestTurnOutcome()?.startedAt, Date.parse(at(0)), 'the reply did not land on the waiting prompt');
  assert.equal(again.newestTurnOutcome()?.processEndedAt, undefined, 'the reloaded index kept the inferred stop');
});

test('a record both ledgers share is written once, and a differing one is written twice', () => {
  const folder = dir();
  const shared = [0, 1, 2, 3].map((at) =>
    spendRecord(`shared-${at}.jsonl`, {
      parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
      parserKind: 'claude',
      parserState: {
        ...emptyClaudeUsageReducerState(),
        seenRequestKeys: [`claude:k${at}`],
        closedTurns: at,
      },
    }),
  );
  const whole = spendRecord('rescanned.jsonl', { size: 40, offset: 40 });
  const rescanning = spendRecord('rescanned.jsonl', { size: 90, complete: false, scanOffset: 40 });
  saveSpendLedger(folder, 'one', [...shared, rescanning], [...shared, whole]);

  const text = ledgerText(folder);
  for (const record of shared) {
    assert.equal(
      text.split(`"${record.file}"`).length - 1,
      1,
      `${record.file} is identical in both ledgers, so it belongs in the file once`,
    );
  }
  assert.equal(
    text.split(JSON.stringify(whole.file)).length - 1,
    2,
    'the rescanned file differs between the two ledgers, so each keeps its own record',
  );

  const loaded = loadSpendLedger(folder, 'one');
  assert.deepEqual(loaded.files, [...shared, { ...rescanning, scanOffset: rescanning.offset, trailing: '' }]);
  assert.deepEqual(loaded.completeFiles, [...shared, whole]);
  assert.ok(
    loaded.files[0] === loaded.completeFiles[0],
    'an index loads the record it names, so both lists hold one object',
  );
});

test('a display ledger index that names no record refuses the whole file', () => {
  const folder = dir();
  saveSpendLedger(folder, 'one', [spendRecord('whole.jsonl')]);
  const name = ledgerName(folder);
  const saved = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(path.join(folder, name), JSON.stringify({ ...saved, displayFiles: [-1] }), 'utf8');

  const loaded = loadSpendLedger(folder, 'one');
  assert.deepEqual(loaded.files, [], 'a damaged file starts over rather than showing a short ledger');
  assert.deepEqual(loaded.completeFiles, []);
});

test('a gap in either list handed over does not spoil the written file', () => {
  const folder = dir();
  const whole = spendRecord('whole.jsonl');
  const second = spendRecord('second.jsonl');
  const gapped: SpendFileIndex[] = [whole];
  gapped[2] = second;
  const gappedDisplay: SpendFileIndex[] = [whole];
  gappedDisplay[2] = second;

  saveSpendLedger(folder, 'one', gapped, gappedDisplay);
  const loaded = loadSpendLedger(folder, 'one');
  assert.deepEqual(
    loaded.files.map((record) => record.file),
    [whole.file, second.file],
  );
  assert.deepEqual(
    loaded.completeFiles.map((record) => record.file),
    [whole.file, second.file],
  );
});

test('a ledger load passes the size of the ledger file once, and a missing ledger passes nothing', () => {
  const folder = dir();
  saveSpendLedger(folder, 'one', [spendRecord('café ☕.jsonl', { size: 40, offset: 40 })]);
  const file = path.join(folder, ledgerName(folder));
  const size = fs.statSync(file).size;
  assert.notEqual(size, fs.readFileSync(file, 'utf8').length, 'the ledger holds no character of several bytes');
  const sizes = (storage: string) => {
    const read: number[] = [];
    loadSpendLedger(storage, 'one', (bytes) => read.push(bytes));
    return read;
  };
  assert.deepEqual(sizes(folder), [size], 'the load passed another size or read count');
  assert.deepEqual(sizes(dir()), [], 'a missing ledger passed a size');
  fs.writeFileSync(file, '{"files": "é', 'utf8');
  assert.deepEqual(sizes(folder), [Buffer.byteLength('{"files": "é')], 'a malformed ledger did not pass its size once');
});

test('a ledger load whose size callback throws still loads the whole ledger', () => {
  const folder = dir();
  saveSpendLedger(folder, 'one', [
    spendRecord('first.jsonl', { size: 40, offset: 40 }),
    spendRecord('second.jsonl', { size: 50, offset: 50 }),
  ]);
  let called = 0;
  const loaded = loadSpendLedger(folder, 'one', () => {
    called++;
    throw new Error('callback failed');
  });
  assert.equal(called, 1);
  assert.equal(loaded.files.length, 2, 'a callback that throws emptied the ledger');
  assert.deepEqual(loaded, loadSpendLedger(folder, 'one'), 'a callback that throws changed the loaded ledger');
});

test('a ledger keeps its records when its list of outside folders is malformed', () => {
  const folder = dir();
  const folders = new Map([['c:/projects/other/far.jsonl', 'C:\\ws\\other']]);
  saveSpendLedger(folder, 'one', [spendRecord('a.jsonl')], undefined, undefined, folders);
  const file = path.join(folder, ledgerName(folder));
  const original = loadSpendLedger(folder, 'one');
  assert.deepEqual(original.outsideFolders, folders);
  assert.equal(original.files.length, 1);
  assert.equal(original.completeFiles.length, 1);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const outsideFolders of [
    {},
    [['c:/projects/other/far.jsonl']],
    [['c:/projects/other/far.jsonl', 5]],
    [null],
    [...folders, null],
  ]) {
    fs.writeFileSync(file, JSON.stringify({ ...saved, outsideFolders }));
    const loaded = loadSpendLedger(folder, 'one');
    assert.deepEqual(loaded.files, original.files);
    assert.deepEqual(loaded.completeFiles, original.completeFiles);
    assert.equal(loaded.outsideFolders.size, 0);
  }
});

test('a ledger written before the display ledger was shared still loads whole', () => {
  const folder = dir();
  const whole = spendRecord('rescanned.jsonl', { size: 40, offset: 40 });
  const rescanning = spendRecord('rescanned.jsonl', { size: 90, complete: false, scanOffset: 10 });
  saveSpendLedger(folder, 'one', [whole]);
  fs.writeFileSync(
    path.join(folder, ledgerName(folder)),
    JSON.stringify({
      workspace: loadSpendLedger(folder, 'one').workspace,
      parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
      files: [rescanning],
      completeFiles: [whole],
    }),
    'utf8',
  );

  const loaded = loadSpendLedger(folder, 'one');
  assert.equal(
    loaded.parserGeneration,
    PROJECT_SPEND_PARSER_GENERATIONS.claude,
    'an older file reads at the current generation, so nothing rebuilds',
  );
  assert.deepEqual(loaded.files, [rescanning]);
  assert.deepEqual(loaded.completeFiles, [whole], 'the older array still names the display ledger');
});

test('saved shared generation 65 rebuilds Claude and Codex reductions', () => {
  const folder = dir();
  const at = '2026-11-01T10:00:00.000Z';
  const claudeFile = path.join(folder, 'claude.jsonl');
  fs.writeFileSync(
    claudeFile,
    [
      { type: 'user', timestamp: at, message: { role: 'user', content: 'Read the inputs' } },
      {
        type: 'assistant',
        timestamp: at,
        requestId: 'request-1',
        message: {
          id: 'message-1',
          role: 'assistant',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'Done' }],
          usage: { input_tokens: 100, output_tokens: 10 },
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const codexFile = path.join(folder, 'codex.jsonl');
  fs.writeFileSync(
    codexFile,
    [
      { type: 'session_meta', timestamp: at, payload: { id: 'codex', model_provider: 'openai' } },
      { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id: 'turn' } },
      { type: 'turn_context', timestamp: at, payload: { turn_id: 'turn', model: 'gpt-6.1-terra' } },
      {
        type: 'event_msg',
        timestamp: at,
        payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, output_tokens: 100 } } },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const claude = indexSpendFile(undefined, claudeFile, 'w', createClaudeUsageLineReducer, 1).record;
  const codex = indexSpendFile(undefined, codexFile, 'w', createCodexUsageLineReducer, 1).record;
  assert.equal(claude.parserKind, 'claude');
  assert.equal(codex.parserKind, 'codex');
  const reload = (records: SpendFileIndex[]) => {
    saveSpendLedger(folder, 'w', records);
    return new Map(loadSpendLedger(folder, 'w').files.map((record) => [record.file, record]));
  };
  const earlier = reload([
    { ...claude, parserGeneration: 65 },
    { ...codex, parserGeneration: 65 },
  ]);
  const savedClaude = earlier.get(claude.file)!;
  const savedCodex = earlier.get(codex.file)!;
  assert.equal(savedClaude.parserState, undefined, 'an earlier Claude record kept its parser state');
  assert.equal(savedCodex.parserState, undefined, 'an earlier Codex record kept its parser state');
  const rebuiltClaude = indexSpendFile(savedClaude, claudeFile, 'w', createClaudeUsageLineReducer, 2);
  assert.equal(rebuiltClaude.rebuilt, true);
  assert.equal(rebuiltClaude.record.parserGeneration, PROJECT_SPEND_PARSER_GENERATIONS.claude);
  assert.deepEqual(rebuiltClaude.record.buckets, claude.buckets);
  const rebuiltCodex = indexSpendFile(savedCodex, codexFile, 'w', createCodexUsageLineReducer, 2);
  assert.equal(rebuiltCodex.rebuilt, true);
  assert.equal(rebuiltCodex.record.parserGeneration, PROJECT_SPEND_PARSER_GENERATIONS.codex);
  assert.deepEqual(rebuiltCodex.record.buckets, codex.buckets);
  // Claude generation 71 precedes the turn that an attachment-only prompt opens.
  const beforeAttachments = reload([
    { ...claude, parserGeneration: 71 },
    { ...codex, parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.codex },
  ]);
  assert.equal(beforeAttachments.get(claude.file)!.parserState, undefined);
  assert.ok(beforeAttachments.get(codex.file)!.parserState, 'the Claude change dropped a Codex record');
  const current = reload([
    { ...claude, parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude },
    { ...codex, parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.codex },
  ]);
  for (const [record, file, reducer] of [
    [current.get(claude.file)!, claudeFile, createClaudeUsageLineReducer],
    [current.get(codex.file)!, codexFile, createCodexUsageLineReducer],
  ] as const) {
    assert.ok(record.parserState);
    assert.equal(indexSpendFile(record, file, 'w', reducer as UsageReducerFactory, 2).record, record);
  }
  // A generation that no writer mapping names rebuilds both agents.
  const unknown = reload([
    { ...claude, parserGeneration: 64 },
    { ...codex, parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.codex + 1 },
  ]);
  assert.equal(
    indexSpendFile(unknown.get(claude.file), claudeFile, 'w', createClaudeUsageLineReducer, 2).rebuilt,
    true,
  );
  assert.equal(indexSpendFile(unknown.get(codex.file), codexFile, 'w', createCodexUsageLineReducer, 2).rebuilt, true);
});

test('a current parser snapshot without a source kind rebuilds instead of resuming ambiguously', () => {
  const folder = dir();
  const record = spendRecord('source.jsonl', {
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserState: emptyClaudeUsageReducerState(),
  });
  saveSpendLedger(folder, 'one', [record]);

  const loaded = loadSpendLedger(folder, 'one').files[0];
  assert.equal(spendParserCurrent(loaded.parserKind, loaded.parserGeneration), false);
  assert.equal(loaded.parserState, undefined);
});

test('saving trims a retained request window written under a larger limit', () => {
  const folder = dir();
  const keys = Array.from({ length: RETAINED_REQUESTS + 20 }, (unused, at) => `claude:m${at}`);
  const requestEvents = Object.fromEntries(
    keys.map((key) => [
      key,
      event(1, {
        agent: 'claude',
        contextBand: null,
        requestKey: key,
      }),
    ]),
  );
  const buckets = aggregateUsageEvents([event(1)]);
  const record = spendRecord('child.jsonl', {
    buckets,
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserKind: 'claude',
    parserState: {
      seenRequestKeys: keys,
      closedTurns: 1,
      openTurn: false,
      openTurnAnswered: false,
      compactionCount: 0,
      recentCompactions: [],
      visibleTurns: 0,
      firstTurnAt: null,
      currentTurnStartedAt: null,
      currentTurnEndedAt: null,
      currentTurnOutcome: null,
      requestEvents,
    },
  });
  saveSpendLedger(folder, 'one', [record]);

  const [saved] = loadSpendLedger(folder, 'one').files;
  const state = saved.parserState as { seenRequestKeys: string[]; requestEvents: Record<string, UsageEvent> };
  assert.deepEqual(Object.keys(state.requestEvents), keys.slice(-RETAINED_REQUESTS));
  assert.deepEqual(state.seenRequestKeys, keys, 'the save trims the event map and leaves the saved queue alone');
  assert.deepEqual(saved.buckets, record.buckets, 'trimming the window changes no total');
});

test('a save clears the temporaries an earlier save in this process left behind', () => {
  const folder = dir();
  saveSpendLedger(folder, 'one', []);
  const name = ledgerName(folder);
  for (const at of [1, 2, 3]) {
    fs.writeFileSync(path.join(folder, `${name}.${process.pid}.${at}.tmp`), '');
  }
  saveSpendLedger(folder, 'one', []);
  assert.deepEqual(
    fs.readdirSync(folder).filter((entry) => entry.endsWith('.tmp')),
    [],
  );
});

test('a save that cannot finish leaves no temporary behind', () => {
  const folder = dir();
  saveSpendLedger(folder, 'one', []);
  const held = path.join(folder, ledgerName(folder));
  fs.unlinkSync(held);
  fs.mkdirSync(held);
  fs.writeFileSync(path.join(held, 'blocking'), 'x');

  assert.throws(() => saveSpendLedger(folder, 'one', []));
  assert.deepEqual(
    fs.readdirSync(folder).filter((entry) => entry.endsWith('.tmp')),
    [],
  );
});

test('a subagent transcript read as a parent saves complete and empty', () => {
  // A parent reducer skips all sidechain records and stores a complete empty result. Reader role therefore affects the persisted figures.

  const folder = dir();
  const file = path.join(folder, 'p', 'subagents', 'child.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      type: 'assistant',
      isSidechain: true,
      uuid: 'u1',
      timestamp: '2026-08-31T10:00:00Z',
      message: { id: 'm1', model: 'claude-opus-5', usage: { input_tokens: 3, output_tokens: 4 } },
    }) + '\n',
  );
  const readAs = (primary: boolean) => (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
    createClaudeUsageLineReducer(state, { childTranscript: !primary });

  const asParent = indexSpendFile(undefined, file, 'w', readAs(true), 1).record;
  assert.deepEqual(asParent.buckets, [], 'a parent read must count none of a subagent transcript');
  assert.equal(asParent.complete, true, 'and must then hold the file as finished');

  const byPath = indexSpendFile(undefined, file, 'w', readAs(!spendFileIsClaudeChild(file)), 1).record;
  assert.equal(byPath.buckets[0]?.requests, 1, 'the role taken from the path did not count the subagent transcript');
});

test('a saved record names the reader that made it, not its first surviving bucket', () => {
  // Embedded Claude usage sorts before Codex usage. Reader identity must remain Codex even when the retained buckets change.

  const rollout = {
    file: 'rollout.jsonl',
    workspace: 'w',
    size: 0,
    mtimeMs: 0,
    offset: 0,
    trailing: '',
    buckets: aggregateUsageEvents([event(stamp('2026-08-02T10:00:00'), { agent: 'claude' })]),
    lifetimeBuckets: aggregateUsageEvents([
      event(stamp('2026-07-20T10:00:00'), { agent: 'codex' }),
      event(stamp('2026-08-02T10:00:00'), { agent: 'claude' }),
    ]),
    indexedAt: 1,
  };
  assert.equal(
    spendRecordAgent(rollout),
    'codex',
    'a Codex rollout was handed to the Claude reader, which counts nothing in it',
  );
  assert.equal(spendRecordAgent({ ...rollout, lifetimeBuckets: rollout.buckets }), 'claude');
  assert.equal(spendRecordAgent({ ...rollout, parserKind: 'codex', lifetimeBuckets: rollout.buckets }), 'codex');
  assert.equal(
    spendRecordAgent({
      ...rollout,
      lifetimeBuckets: aggregateUsageEvents([event(stamp('2026-08-02T10:00:00'), { agent: 'Codex' })]),
    }),
    'codex',
    'an agent saved under another case named the wrong reader',
  );
});

test('a re-offered record takes the same role discovery gave the same file', () => {
  // A record re-offered from the saved ledger carries no role of its own, so the re-offer
  // reads the role off the path. The two must agree for every file discovery can offer.
  const folder = dir();
  const parent = path.join(folder, 'parent.jsonl');
  const children = path.join(folder, 'p', 'subagents');
  fs.mkdirSync(children, { recursive: true });
  fs.writeFileSync(parent, '');
  fs.writeFileSync(path.join(children, 'child.jsonl'), '');

  const sources = discoverClaudeSessionSpendSources([{ file: parent, sessionId: 'p' }]);
  assert.equal(sources.length, 2, 'the fixture must offer one parent and one child');
  for (const source of sources) {
    assert.equal(
      !spendFileIsClaudeChild(normalizeSpendFile(source.file)),
      source.primary,
      'the re-offer and discovery disagree about ' + source.file,
    );
  }
});

test('source discovery includes all parent and child sources once', () => {
  const folder = dir();
  const parent = path.join(folder, 'parent.jsonl');
  const children = path.join(folder, 'p', 'subagents');
  fs.mkdirSync(children, { recursive: true });
  fs.writeFileSync(parent, '');
  fs.writeFileSync(path.join(children, 'child.jsonl'), '');
  assert.deepEqual(
    discoverClaudeSpendSources([{ file: parent, sessionId: 'p' }]).sort(),
    [parent, path.join(children, 'child.jsonl')].sort(),
  );
  assert.equal(
    discoverCodexSpendSources([{ file: parent }], [{ file: parent }, { file: path.join(children, 'child.jsonl') }])
      .length,
    2,
  );
  assert.deepEqual(
    discoverClaudeSessionSpendSources([{ file: parent, sessionId: 'p' }]).map((source) => [
      source.sessionId,
      source.primary,
    ]),
    [
      ['p', true],
      ['p', false],
    ],
  );
  const codex = discoverCodexSessionSpendSources(
    [{ file: parent, sessionId: 'root' }],
    [
      { file: path.join(children, 'child.jsonl'), threadId: 'child', parentThreadId: 'root' },
      { file: path.join(children, 'grandchild.jsonl'), threadId: 'grandchild', parentThreadId: 'child' },
    ],
  );
  assert.deepEqual(
    codex.map((source) => [source.sessionId, source.primary]),
    [
      ['root', true],
      ['root', false],
      ['root', false],
    ],
  );
});

// Reference source discovery follows each child's parent chain. The indexed traversal must return the same sources.

function referenceCodexSessionSpendSources(sessions: readonly SpendSessionFile[], children: readonly SpendChildFile[]) {
  const byThread = new Map(children.map((child) => [child.threadId, child]));
  const out: SessionSpendSource[] = [];
  for (const session of sessions) {
    out.push({ sessionId: session.sessionId, file: session.file, primary: true });
    for (const child of children) {
      let parent = child.parentThreadId;
      const seen = new Set<string>();
      while (parent && !seen.has(parent)) {
        if (parent === session.sessionId) {
          out.push({ sessionId: session.sessionId, file: child.file, primary: false });
          break;
        }
        seen.add(parent);
        parent = byThread.get(parent)?.parentThreadId ?? null;
      }
    }
  }
  return out;
}

function referenceClaudeSessionSpendSources(
  parents: readonly SpendSessionFile[],
  files: (directory: string) => readonly string[],
) {
  const sources: SessionSpendSource[] = [];
  const seen = new Set<string>();
  const add = (source: SessionSpendSource) => {
    const key = `${source.sessionId}\0${source.file}`;
    if (!seen.has(key)) {
      seen.add(key);
      sources.push(source);
    }
  };
  const bySession = new Map(parents.map((parent) => [parent.sessionId, parent]));
  for (const parent of parents) {
    add({ sessionId: parent.sessionId, file: parent.file, primary: true });
    for (const file of files(path.join(path.dirname(parent.file), parent.sessionId, 'subagents'))) {
      add({ sessionId: parent.sessionId, file, primary: false });
    }
    for (const candidate of parents) {
      let ancestor = candidate.parentSessionId;
      const visited = new Set<string>();
      while (ancestor && !visited.has(ancestor)) {
        if (ancestor === parent.sessionId) {
          add({ sessionId: parent.sessionId, file: candidate.file, primary: false });
          break;
        }
        visited.add(ancestor);
        ancestor = bySession.get(ancestor)?.parentSessionId;
      }
    }
  }
  return sources;
}

test('indexed spend source discovery matches the chain walk for cycles, missing parents, and repeats', () => {
  let state = 20260915;
  const pick = (limit: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % limit;
  };
  const ids = ['', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const folder = path.join(dir(), 'sessions');
  const fileOf = (index: number) => path.join(folder, `f${index}.jsonl`);
  const listing = (directory: string) =>
    directory.length % 3 === 0 ? [path.join(directory, 'agent.jsonl'), fileOf(1)] : [];
  for (let round = 0; round < 400; round++) {
    const sessions = Array.from({ length: pick(7) }, () => ({
      sessionId: ids[pick(ids.length)],
      file: fileOf(pick(6)),
    }));
    const children = Array.from({ length: pick(12) }, () => ({
      threadId: ids[pick(ids.length)],
      parentThreadId: pick(5) === 0 ? null : ids[pick(ids.length)],
      file: fileOf(pick(10)),
    }));
    assert.deepEqual(
      discoverCodexSessionSpendSources(sessions, children),
      referenceCodexSessionSpendSources(sessions, children),
      'Codex sources differ for ' + JSON.stringify({ sessions, children }),
    );
    const parents = Array.from({ length: pick(10) }, () => ({
      sessionId: ids[pick(ids.length)],
      file: fileOf(pick(8)),
      ...(pick(4) === 0 ? {} : { parentSessionId: ids[pick(ids.length)] }),
    }));
    assert.deepEqual(
      discoverClaudeSessionSpendSources(parents, { files: listing }).map(
        ({ nativeParentFile: _parent, ...source }) => source,
      ),
      referenceClaudeSessionSpendSources(parents, listing),
      'Claude sources differ for ' + JSON.stringify(parents),
    );
  }
  const chain = Array.from({ length: 150 }, (_, index) => ({
    threadId: `t${index}`,
    parentThreadId: index ? `t${index - 1}` : 'root',
    file: fileOf(index),
  }));
  const siblings = Array.from({ length: 150 }, (_, index) => ({
    threadId: `s${index}`,
    parentThreadId: `t${(index * 7) % 150}`,
    file: fileOf(1000 + index),
  }));
  const deep = [...siblings, ...chain].sort((a, b) => a.file.localeCompare(b.file));
  const owners = [
    { sessionId: 'root', file: fileOf(-1) },
    ...chain.map((child) => ({ sessionId: child.threadId, file: child.file })),
  ];
  assert.deepEqual(
    discoverCodexSessionSpendSources(owners, deep),
    referenceCodexSessionSpendSources(owners, deep),
    'a deep chain with many siblings lost or reordered a source',
  );
});

test('a Claude subagent listing is read again when its directory time moves', () => {
  const folder = dir();
  const parent = path.join(folder, 'parent.jsonl');
  const children = path.join(folder, 'p', 'subagents');
  fs.mkdirSync(children, { recursive: true });
  fs.writeFileSync(parent, '');
  fs.writeFileSync(path.join(children, 'one.jsonl'), '');
  const settled = new Date('2026-08-01T00:00:00Z');
  const moved = new Date('2026-08-02T00:00:00Z');
  fs.utimesSync(children, settled, settled);
  const directories = new SubagentDirectoryCache();
  const names = (reader = directories) =>
    discoverClaudeSessionSpendSources([{ file: parent, sessionId: 'p' }], reader)
      .map((source) => path.basename(source.file))
      .sort();
  assert.deepEqual(names(), ['one.jsonl', 'parent.jsonl']);
  fs.writeFileSync(path.join(children, 'two.jsonl'), '');
  fs.utimesSync(children, settled, settled);
  assert.deepEqual(names(), ['one.jsonl', 'parent.jsonl'], 'an unchanged directory time listed the directory again');
  fs.utimesSync(children, moved, moved);
  assert.deepEqual(
    names(),
    ['one.jsonl', 'parent.jsonl', 'two.jsonl'],
    'a new subagent transcript never became a spend source',
  );
  const young = new SubagentDirectoryCache(undefined, () => moved.getTime() + SUBAGENT_DIRECTORY_SETTLE_MS / 2);
  names(young);
  fs.writeFileSync(path.join(children, 'three.jsonl'), '');
  fs.utimesSync(children, moved, moved);
  assert.deepEqual(
    names(young),
    ['one.jsonl', 'parent.jsonl', 'three.jsonl', 'two.jsonl'],
    'a listing read inside the settle window hid a transcript added in the same clock tick',
  );
});

test('early spend offers keep their identity and leave each listed session with one set of sources', () => {
  const index = new NewSessionSpendSources();
  const row = (sessionId: string, file = `/work/${sessionId}.jsonl`, agent: 'claude' | 'codex' = 'claude') => ({
    sessionId,
    file,
    agent,
  });
  const main = row('main');
  const codex = row('codex', '/work/codex.jsonl', 'codex');
  const native = { ...row('native'), childTranscript: true };
  const codexChild = row('codex-child', 'C:/Work/Child.jsonl', 'codex');
  const rows = [
    row('saved'),
    main,
    codex,
    native,
    codexChild,
    row('compressed', '/work/rollout.jsonl.zst', 'codex'),
    row('duplicate'),
    row('duplicate', '/other/duplicate.jsonl', 'codex'),
  ];
  const known = vi.fn<() => ReadonlySet<string>>(() => new Set(['saved']));
  const excluded = [{ file: 'c:/work/child.jsonl' }];
  const offered = index.list(rows, known, excluded);
  const mainSource = { sessionId: main.sessionId, file: main.file, primary: true };
  const codexSource = { sessionId: codex.sessionId, file: codex.file, primary: true };
  assert.deepEqual(
    offered,
    [
      { source: { ...mainSource, unsettled: true }, agent: 'claude' },
      { source: { ...codexSource, unsettled: true }, agent: 'codex' },
    ],
    'only unique main records qualify for an early source',
  );
  assert.equal(index.list([...rows].reverse(), known, excluded), offered, 'the same offer changed identity');
  assert.equal(known.mock.calls.length, 1);

  const discovered = { ...mainSource, file: '/work/discovered-main.jsonl' };
  const child = { sessionId: main.sessionId, file: native.file, primary: false };
  const unrelated = { sessionId: 'saved', file: '/work/saved.jsonl', primary: true };
  const base = [discovered, child, unrelated];
  const merged = index.merged(base);
  assert.deepEqual(
    merged,
    [{ ...discovered, unsettled: true }, { ...child, unsettled: true }, unrelated, { ...codexSource, unsettled: true }],
    'the merge added a second source for the discovered session',
  );
  assert.equal(index.merged(base), merged, 'the same merge changed identity');
  assert.equal(index.list([{ ...main, childTranscript: true }], known, []).length, 0);
  assert.equal(index.merged(base), base);

  index.reset();
  assert.deepEqual(
    index.list([main, codex, row('old')], () => null, []).map(({ source }) => source.sessionId),
    ['main', 'codex'],
    'the new scope treated earlier offers as old rows',
  );
  index.reset();
  assert.deepEqual(
    index.list([main, codex], () => new Set(['main']), []).map(({ source }) => source.sessionId),
    ['codex'],
    'the remembered offers overrode the saved set',
  );
  index.settle();
  index.reset();
  assert.equal(index.list(rows, known, excluded).length, 0);
  assert.equal(index.merged(base), base);
});

test('session spend sources are built again when a listed file or a parent link changes', () => {
  const index = new SessionSpendSourceIndex();
  const claude = [{ sessionId: 'c', file: 'c.jsonl', primary: true }];
  const sessions = [
    { sessionId: 'root', file: 'root.jsonl' },
    { sessionId: 'other', file: 'other.jsonl' },
  ];
  const pairs = () => index.sources.map((source) => `${source.sessionId}:${source.file}:${source.primary}`);
  index.update(claude, [], sessions, []);
  const held = index.sources;
  const first = index.revision;
  index.update([...claude], [], [...sessions], []);
  assert.equal(index.sources, held, 'an unchanged listing built the sources again');
  assert.equal(index.revision, first, 'an unchanged listing moved the revision');
  index.update(claude, [], sessions, [{ threadId: 'kid', parentThreadId: 'root', file: 'kid.jsonl' }]);
  assert.deepEqual(
    pairs(),
    ['c:c.jsonl:true', 'root:root.jsonl:true', 'root:kid.jsonl:false', 'other:other.jsonl:true'],
    'a new child session never became a spend source',
  );
  const kid = [{ threadId: 'kid', parentThreadId: 'other', file: 'kid.jsonl' }];
  index.update(claude, [], sessions, kid);
  assert.deepEqual(
    pairs(),
    ['c:c.jsonl:true', 'root:root.jsonl:true', 'other:other.jsonl:true', 'other:kid.jsonl:false'],
    'a changed parent kept the old owner',
  );
  const grown = [...sessions, { sessionId: 'new', file: 'new.jsonl' }];
  index.update(claude, [], grown, kid);
  assert.equal(pairs().at(-1), 'new:new.jsonl:true', 'a new session file never became a spend source');
  const moved = index.revision;
  assert.ok(moved > first, 'a changed source list kept the revision');
  index.update([{ ...claude[0], primary: false }], [], grown, kid);
  assert.ok(index.revision > moved, 'a source changing between main and delegated work kept the revision');
});

// A dispatched session contributes its whole cost as delegated work to its parent. Project totals count each transcript once.

describe('a dispatched session in lifetime cost', () => {
  const at = stamp('2026-08-31T10:00:00');
  const record = (file: string, input: number): SpendFileIndex => {
    const lifetimeBuckets = aggregateUsageEvents([
      event(at, { agent: 'claude', provider: null, model: 'claude-opus-5', usage: { ...usage(), input } }),
    ]);
    return {
      file,
      workspace: 'w',
      size: 10,
      mtimeMs: at,
      offset: 10,
      trailing: '',
      buckets: lifetimeBuckets,
      indexedAt: 1,
      lifetimeBuckets,
      turnCount: 1,
      compactionCount: 0,
      firstTurnAt: at,
      lastTurnAt: at,
      newestTurnStartedAt: at,
      outcome: null,
      cacheExpiry: undefined,
      parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    };
  };
  const records = [
    record('parent.jsonl', 100_000),
    record('child.jsonl', 150_000),
    record('child-agent.jsonl', 50_000),
  ];
  const claude = discoverClaudeSessionSpendSources(
    [
      { file: 'parent.jsonl', sessionId: 'parent' },
      { file: 'child.jsonl', sessionId: 'child' },
    ],
    { files: (directory) => (directory.includes('child') ? ['child-agent.jsonl'] : []) },
  );
  const launch = (toolUseId: string) => ({
    kind: 'dispatch' as const,
    parentSessionId: 'parent',
    sessionId: 'child',
    file: 'child.jsonl',
    toolUseIds: [toolUseId],
  });
  const sourcesWith = (references: Parameters<typeof sessionParentIndex>[0]) =>
    new SessionSpendSourceIndex().update(
      claude,
      [],
      [],
      [],
      undefined,
      dispatchedParents(sessionParentIndex(references)),
    );
  // Project the session figures supplied to the panel.
  const costs = (
    sources: readonly SessionSpendSource[],
    files: readonly SpendFileIndex[] = records,
    pending?: (file: string, record: SpendRecordView | undefined) => boolean,
  ) => {
    const awaiting = new Set<string>();
    return Object.fromEntries(
      Object.entries(sessionSpendPartsBySession(files, sources, awaiting, pending)).map(([id, parts]) => [
        id,
        sessionCostProjection(
          parts.map(({ bucket, role, scopeId }) => ({ ...bucket, role, scopeId })),
          awaiting.has(id),
        ),
      ]),
    );
  };
  const projectTotal = (sources: readonly SessionSpendSource[], held = records) => {
    const files = new Set(sources.map((source) => source.file));
    return prepareProjectSpendView(
      held.filter((file) => files.has(file.file)),
      publicProjectSpendPrice,
      { now: at },
    ).windows[1].dollars;
  };

  // What each dispatched session adds to a turn card of a session above it.
  const contributionCost = (contribution: { parts: Record<string, SessionSpendPart[]> } | undefined) =>
    sessionCostProjection(
      Object.values(contribution?.parts ?? {}).flatMap((parts) =>
        parts.map(({ bucket, role, scopeId }) => ({ ...bucket, role, scopeId })),
      ),
    ).total.dollars;
  const chain = (parents: [string, string][], delegators: [string, string][] = []) =>
    withDispatchedSpendSources(
      ['parent', 'helper', 'child', 'other', 'grandchild'].map((id) => ({
        sessionId: id,
        file: `${id}.jsonl`,
        primary: true,
      })),
      new Map(parents),
      new Map(delegators),
    );
  const chainRecords = ['parent', 'helper', 'child', 'other', 'grandchild'].map((id, at) =>
    record(`${id}.jsonl`, 100_000 * (at + 1)),
  );

  test('a session dispatched into another repository counts in no lifetime cost of the window, and a native subagent keeps its parent', () => {
    const projects = tempDir('spend-scope-projects-');
    const home = tempDir('spend-scope-home-');
    const other = path.join(home, 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    fs.writeFileSync(path.join(other, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const transcript = (id: string, cwd: string, folder = projectSlug(cwd)) => {
      const file = path.join(projects, folder, `${id}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd }) + '\n');
      return file;
    };
    const parent = transcript('parent', home);
    const near = transcript('near', home);
    const far = transcript('far', other);
    // The native subagent works in the other repository, and its transcript lies in the folder of its parent.
    const native = transcript('agent-native', other, path.join(projectSlug(home), 'parent', 'subagents'));
    // The saved ledger counted every file before the window left the other repository out.
    const ledger = [record(parent, 100_000), record(near, 150_000), record(far, 50_000), record(native, 25_000)];
    const listed = sessionFilesFor(projects, [home]);
    const sources = new SessionSpendSourceIndex().update(
      discoverClaudeSessionSpendSources(listed),
      [],
      [],
      [],
      undefined,
      dispatchedParents(
        sessionParentIndex(
          ['near', 'far'].map((sessionId) => ({
            kind: 'dispatch' as const,
            parentSessionId: 'parent',
            sessionId,
            file: sessionId === 'far' ? far : near,
            toolUseIds: [sessionId],
          })),
        ),
      ),
    );
    const own = ledger.filter((held) => held.file !== far);
    assert.deepEqual(Object.keys(costs(sources, ledger)).sort(), ['near', 'parent']);
    assert.deepEqual(costs(sources, ledger), costs(sources, own));
    // The parent, the session that it dispatched into its own folder and its native subagent hold 275,000 input tokens at
    // $5 for each million. The other figures of the three records add less than a hundredth of a cent.
    assert.equal(costs(sources, ledger).parent.total.dollars!.toFixed(4), '1.3751');
  });

  test('a dispatched contribution waits per group by the session total rule and its history limit', () => {
    const sources = chain([['child', 'parent']]);
    const writing = chainRecords.map((held) =>
      held.file === 'child.jsonl' ? { ...held, trailing: '{"type":', mtimeMs: at } : held,
    );
    const waiting = dispatchedSpendPartsBySession(writing, sources, () => true).parent.child;
    assert.deepEqual([waiting.short, waiting.parts], [true, {}]);
    const past = dispatchedSpendPartsBySession(writing, sources, (_file, held) => spendSourceHeld(held, false, at + 1))
      .parent.child;
    assert.equal(past.short, false);
    assert.deepEqual(
      past.parts.child.map((part) => part.bucket),
      writing.find((held) => held.file === 'child.jsonl')!.lifetimeBuckets,
    );
    assert.equal(past.own?.file.endsWith('child.jsonl'), true);
    // A child the ledger never read waits while the ledger queues it, then adds nothing.
    const unread = chainRecords.filter((held) => held.file !== 'child.jsonl');
    assert.equal(dispatchedSpendPartsBySession(unread, sources, () => true).parent.child.short, true);
    const dropped = dispatchedSpendPartsBySession(unread, sources, () => false).parent.child;
    assert.deepEqual([dropped.short, dropped.parts.child], [false, []]);
  });

  test('a dispatched contribution holds the sessions its session dispatched, and the session total does not move', () => {
    const sources = chain([
      ['child', 'parent'],
      ['grandchild', 'child'],
    ]);
    const writing = chainRecords.map((held) =>
      held.file === 'grandchild.jsonl' ? { ...held, trailing: '{"type":' } : held,
    );
    const contribution = dispatchedSpendPartsBySession(writing, sources, () => true).parent.child;
    assert.equal(contribution.short, true, 'a waiting grandchild left the contribution whole');
    assert.deepEqual(Object.keys(contribution.parts), ['child']);
    const total = costs(sources, writing, () => true).parent.total.dollars!;
    // The parent's own 100k input and the ready child's 300k, without the waiting grandchild.
    assert.ok(Math.abs(total - 2.00005) < 1e-9, `the session total moved to ${total}`);
    const own = costs(chain([]), writing).parent.total.dollars!;
    assert.ok(Math.abs(contributionCost(contribution)! - (total - own)) < 1e-9);
    const ready = dispatchedSpendPartsBySession(chainRecords, sources, () => true).parent.child;
    assert.deepEqual([ready.short, Object.keys(ready.parts).sort()], [false, ['child', 'grandchild']]);
  });

  test('a session that a subagent dispatched reaches the top session under its own id', () => {
    const sources = chain(
      [
        ['child', 'helper'],
        ['grandchild', 'child'],
        ['other', 'helper'],
      ],
      [['helper', 'parent']],
    );
    const top = dispatchedSpendPartsBySession(chainRecords, sources, () => true).parent;
    assert.deepEqual(Object.keys(top).sort(), ['child', 'other']);
    assert.deepEqual(Object.keys(top.child.parts).sort(), ['child', 'grandchild']);
    assert.deepEqual(Object.keys(top.other.parts), ['other']);
    assert.equal(top.helper, undefined, 'a subagent became a contribution key');
  });

  test("a parent's delegated work holds the dispatched session's whole cost once", () => {
    const alone = costs(sourcesWith([]));
    const child = alone.child.total.dollars;
    const parent = alone.parent.total.dollars;
    assert.ok(child !== null && parent !== null && child > 0 && parent > 0, 'the fixture priced nothing');
    for (const references of [[launch('toolu_1')], [launch('toolu_1'), launch('toolu_2')]]) {
      const linked = costs(sourcesWith(references));
      assert.ok(
        Math.abs((linked.parent.total.dollars ?? 0) - (parent + child)) < 1e-9,
        `${references.length} launch results put ${linked.parent.total.dollars} on the parent, not ${parent} plus the child's ${child}`,
      );
      const delegated = linked.parent.stats[0]?.detailList?.entries.find((entry) => entry.label === 'Delegated work');
      assert.ok(delegated, "the parent's cost names no delegated work");
      assert.equal(
        delegated.value,
        alone.child.stats[0]?.detailList?.heading?.value,
        "the parent's delegated work does not read as the child's own total",
      );
      assert.equal(linked.child.total.dollars, child, "the dispatched session's own total moved");
      assert.equal(linked.parent.total.partial, false, "the parent's whole figure reads as a lower bound");
    }
  });

  // A subagent's shell command can dispatch a session too. The top session's figure already
  // holds the subagent's transcript, and the dispatched session joins it through the subagent.
  test("a session a subagent dispatched counts once in the top session's delegated work", () => {
    const held = [record('top.jsonl', 100_000), record('helper.jsonl', 40_000), record('launched.jsonl', 150_000)];
    const directories = { files: (directory: string) => (directory.includes('top') ? ['helper.jsonl'] : []) };
    const helper = { sessionId: 'helper', file: 'helper.jsonl', parentSessionId: 'top' };
    const sessions = discoverClaudeSessionSpendSources(
      [
        { file: 'top.jsonl', sessionId: 'top' },
        { file: 'launched.jsonl', sessionId: 'launched' },
      ],
      directories,
    );
    const dispatch = (toolUseId: string) => ({
      kind: 'dispatch' as const,
      parentSessionId: 'helper',
      sessionId: 'launched',
      file: 'launched.jsonl',
      toolUseIds: [toolUseId],
    });
    const nested = (references: Parameters<typeof sessionParentIndex>[0]) =>
      new SessionSpendSourceIndex().update(
        sessions,
        [helper],
        [],
        [],
        directories,
        dispatchedParents(sessionParentIndex(references, [helper])),
      );
    const without = nested([]);
    const alone = costs(without, held);
    const top = alone.top.total.dollars ?? 0;
    const launched = alone.launched.total.dollars ?? 0;
    assert.ok(top > 0 && launched > 0 && (alone.helper.total.dollars ?? 0) > 0, 'the fixture priced nothing');
    for (const references of [[dispatch('toolu_1')], [dispatch('toolu_1'), dispatch('toolu_2')]]) {
      const linked = nested(references);
      const figures = costs(linked, held);
      assert.ok(
        Math.abs((figures.top.total.dollars ?? 0) - (top + launched)) < 1e-9,
        `${references.length} launch results put ${figures.top.total.dollars} on the top session, not ${top} plus the dispatched ${launched}`,
      );
      const delegated = figures.top.stats[0]?.detailList?.entries.find((entry) => entry.label === 'Delegated work');
      assert.equal(
        delegated?.value,
        figures.helper.stats[0]?.detailList?.heading?.value,
        "the top session's delegated work does not read as the subagent's whole figure",
      );
      assert.equal(figures.launched.total.dollars, launched, "the dispatched session's own total moved");
      assert.equal(
        projectTotal(linked, held),
        projectTotal(without, held),
        "the subagent's dispatch edge changed the project total",
      );
    }
  });

  // An unfinished dispatched session leaves the parent's own cost available and contributes a lower-bound delegated figure.

  test("a parent keeps its own figure while a dispatched session's source is not whole", () => {
    const alone = costs(sourcesWith([]));
    const parent = alone.parent.total.dollars;
    const sources = sourcesWith([launch('toolu_1')]);
    const unsettled: [string, (file: string) => SpendFileIndex[]][] = [
      ['missing', (file) => records.filter((record) => record.file !== file)],
      [
        'unfinished',
        (file) => records.map((record) => (record.file === file ? { ...record, complete: false } : record)),
      ],
      [
        'half a line',
        (file) => records.map((record) => (record.file === file ? { ...record, trailing: '{"type"' } : record)),
      ],
    ];
    for (const [state, files] of unsettled) {
      for (const file of ['child.jsonl', 'child-agent.jsonl']) {
        const linked = costs(sources, files(file));
        assert.ok(linked.parent, `the parent's figure went blank while the dispatched ${file} was ${state}`);
        assert.equal(
          linked.parent.total.dollars,
          parent,
          `the parent counted part of a dispatched session while its ${file} was ${state}`,
        );
        assert.equal(
          linked.parent.total.partial,
          true,
          `the parent's figure was not a lower bound while the dispatched ${file} was ${state}`,
        );
        assert.match(
          linked.parent.stats[0]?.label ?? '',
          /[+]$/,
          `the parent's cost drew no lower-bound mark while the dispatched ${file} was ${state}`,
        );
      }
    }
  });

  // A skipped or missing source retains recorded usage without a lower-bound mark. A queued or unfinished source keeps that mark.

  test('a dispatched source the ledger no longer reads keeps the usage it read and marks nothing', () => {
    const own = costs(sourcesWith([])).parent.total.dollars;
    const sources = sourcesWith([launch('toolu_1')]);
    const child = (change: Partial<SpendFileIndex> | null) =>
      records.flatMap((record) =>
        record.file !== 'child.jsonl' ? [record] : change === null ? [] : [{ ...record, ...change }],
      );
    const whole = costs(sources).parent.total.dollars ?? 0;
    const subagentOnly = costs(sources, child({ lifetimeBuckets: [] })).parent.total.dollars ?? 0;
    assert.ok(subagentOnly > (own ?? 0) && whole > subagentOnly, 'the fixture priced no subagent of the child');
    for (const [state, files, expected] of [
      ['has no record while its subagent was read', child(null), subagentOnly],
      ['went away before any read', child({ missingAt: 1, complete: false, lifetimeBuckets: undefined }), subagentOnly],
      ['went away after a read', child({ missingAt: 1, complete: false }), whole],
    ] as const) {
      const reading = costs(sources, files, () => true).parent;
      assert.equal(
        reading.total.dollars,
        own,
        `the parent counted part of a child the ledger still reads that ${state}`,
      );
      assert.equal(
        reading.total.partial,
        true,
        `the parent drew whole while the ledger still reads a child that ${state}`,
      );
      const done = costs(sources, files, () => false).parent;
      assert.ok(
        Math.abs((done.total.dollars ?? 0) - expected) < 1e-9,
        `the parent drew ${done.total.dollars}, not ${expected}, for a child that ${state}`,
      );
      assert.equal(done.total.partial, false, `the parent stayed a lower bound for a child that ${state}`);
      assert.doesNotMatch(
        done.stats[0]?.label ?? '',
        /[+]$/,
        `the parent drew a lower bound for a child that ${state}`,
      );
    }
    const writing = child({ trailing: '{"type":' });
    const heldUntil = (cutoff: number | null) => (_file: string, record: SpendRecordView | undefined) =>
      spendSourceHeld(record, false, cutoff);
    assert.equal(
      costs(sources, writing, heldUntil(null)).parent.total.partial,
      true,
      'the parent hid a child still being written',
    );
    const cut = costs(sources, writing, heldUntil(Number.MAX_SAFE_INTEGER)).parent;
    assert.equal(cut.total.partial, false, 'a child cut off mid-line past the history limit held its parent');
    assert.ok(
      Math.abs((cut.total.dollars ?? 0) - whole) < 1e-9,
      `a child cut off mid-line past the history limit put ${cut.total.dollars} on the parent, not ${whole}`,
    );
  });

  // Two sessions that each name the other as the session they dispatched climb once around the
  // loop and stop. Each figure counts every transcript once.
  test('a dispatch cycle counts each session once and ends', () => {
    const alone = costs(sourcesWith([]));
    const back = {
      kind: 'dispatch' as const,
      parentSessionId: 'child',
      sessionId: 'parent',
      file: 'parent.jsonl',
      toolUseIds: ['toolu_9'],
    };
    const sources = sourcesWith([launch('toolu_1'), back]);
    const both = (alone.parent.total.dollars ?? 0) + (alone.child.total.dollars ?? 0);
    const linked = costs(sources);
    for (const id of ['parent', 'child']) {
      assert.ok(
        Math.abs((linked[id].total.dollars ?? 0) - both) < 1e-9,
        `the cycle put ${linked[id].total.dollars} on ${id}, not the two sessions' ${both}`,
      );
    }
    assert.equal(projectTotal(sources), projectTotal(sourcesWith([])), 'the cycle changed the project total');
  });

  test('a Codex subagent dispatch joins its parent cost once', () => {
    const held = [record('codex-a.jsonl', 10_000), record('codex-b.jsonl', 20_000), record('claude-c.jsonl', 30_000)];
    const children = [{ threadId: 'codex-b', parentThreadId: 'codex-a', file: 'codex-b.jsonl' }];
    const codex = [{ sessionId: 'codex-a', file: 'codex-a.jsonl' }];
    const claude = [{ sessionId: 'claude-c', file: 'claude-c.jsonl', primary: true }];
    const references = [
      {
        kind: 'dispatch' as const,
        parentSessionId: 'codex-b',
        sessionId: 'claude-c',
        file: 'claude-c.jsonl',
        toolUseIds: ['launch', 'repeated-launch'],
      },
    ];
    const sources = new SessionSpendSourceIndex().update(
      claude,
      [],
      codex,
      children,
      undefined,
      dispatchedParents(sessionParentIndex(references)),
    );
    const figures = costs(sources, held);
    const alone = costs(new SessionSpendSourceIndex().update(claude, [], codex, children), held);
    assert.equal(
      sources.filter((source) => source.sessionId === 'codex-a' && source.file === 'claude-c.jsonl').length,
      1,
    );
    assert.ok(
      Math.abs(
        (figures['codex-a'].total.dollars ?? 0) -
          ((alone['codex-a'].total.dollars ?? 0) + (alone['claude-c'].total.dollars ?? 0)),
      ) < 1e-9,
    );
    assert.equal(
      projectTotal(sources, held),
      projectTotal(new SessionSpendSourceIndex().update(claude, [], codex, children), held),
    );
  });

  // Follow the mixed subagent and dispatch chain once. An unfinished deepest source marks the top session's delegated figure as a lower bound.

  test("a mixed chain of subagents and dispatched sessions counts once in the top session's figure", () => {
    const ids = ['top', 'helper', 'launched', 'worker', 'deep'];
    const held = ids.map((id, at) => record(`${id}.jsonl`, 10_000 * (at + 1)));
    const directories = {
      files: (directory: string) =>
        directory.includes('top') ? ['helper.jsonl'] : directory.includes('launched') ? ['worker.jsonl'] : [],
    };
    const children = [
      { sessionId: 'helper', file: 'helper.jsonl', parentSessionId: 'top' },
      { sessionId: 'worker', file: 'worker.jsonl', parentSessionId: 'launched' },
    ];
    const sessions = discoverClaudeSessionSpendSources(
      ['top', 'launched', 'deep'].map((id) => ({ file: `${id}.jsonl`, sessionId: id })),
      directories,
    );
    const dispatch = (parentSessionId: string, sessionId: string) => ({
      kind: 'dispatch' as const,
      parentSessionId,
      sessionId,
      file: `${sessionId}.jsonl`,
      toolUseIds: [`toolu_${sessionId}`],
    });
    const chain = (references: Parameters<typeof sessionParentIndex>[0]) =>
      new SessionSpendSourceIndex().update(
        sessions,
        children,
        [],
        [],
        directories,
        dispatchedParents(sessionParentIndex(references, children)),
      );
    const alone = costs(chain([]), held);
    const linked = chain([dispatch('helper', 'launched'), dispatch('worker', 'deep')]);
    const figures = costs(linked, held);
    const whole = ['top', 'launched', 'deep'].reduce((sum, id) => sum + (alone[id].total.dollars ?? 0), 0);
    assert.ok(
      Math.abs((figures.top.total.dollars ?? 0) - whole) < 1e-9,
      `the chain put ${figures.top.total.dollars} on the top session, not ${whole}`,
    );
    const below = (alone.launched.total.dollars ?? 0) + (alone.deep.total.dollars ?? 0);
    assert.ok(
      Math.abs((figures.launched.total.dollars ?? 0) - below) < 1e-9,
      `the chain put ${figures.launched.total.dollars} on the dispatched session, not ${below}`,
    );
    assert.equal(projectTotal(linked, held), projectTotal(chain([]), held), 'the chain changed the project total');
    const delegatedOf = (figure: (typeof figures)[string]) => {
      const value = figure.stats[0]?.detailList?.entries.find((entry) => entry.label === 'Delegated work')?.value;
      return typeof value === 'string' ? value : '';
    };
    const footerOf = (figure: (typeof figures)[string]) => figure.stats[0]?.detailList?.footer ?? [];
    const writing = held.map((file) => (file.file === 'deep.jsonl' ? { ...file, complete: false } : file));
    const short = costs(linked, writing).top;
    assert.match(delegatedOf(short), /[+]$/, "the top session's delegated work drew no lower-bound mark");
    assert.ok(
      footerOf(short).some((line) => typeof line === 'string' && line.includes('may be low')),
      'the top session lost the may-be-low note',
    );
    const done = costs(linked, held).top;
    assert.doesNotMatch(delegatedOf(done), /[+]$/, 'the delegated work kept its mark once the record completed');
    assert.ok(
      !footerOf(done).some((line) => typeof line === 'string' && line.includes('may be low')),
      'the may-be-low note outlived the partial record',
    );
  });

  // Resolving a path can read the filesystem, so a project with thousands of sessions and one
  // dispatch edge resolves only the paths of the two sessions the edge names.
  test('a dispatch edge resolves only the paths of the sessions it names', () => {
    const folder = dir();
    const sources: SessionSpendSource[] = [
      { sessionId: 'parent', file: path.join(folder, 'parent.jsonl'), primary: true },
      { sessionId: 'child', file: path.join(folder, 'child.jsonl'), primary: true },
      ...Array.from({ length: 200 }, (_, at) => ({
        sessionId: `other-${at}`,
        file: path.join(folder, `other-${at}.jsonl`),
        primary: true,
      })),
    ];
    const nativeRealpath = fs.realpathSync.native;
    let realpathCalls = 0;
    vi.spyOn(fs.realpathSync, 'native').mockImplementation((candidate: fs.PathLike) => {
      realpathCalls++;
      return nativeRealpath(candidate);
    });
    const out = withDispatchedSpendSources(sources, new Map([['child', 'parent']]));
    assert.deepEqual(out.at(-1), {
      sessionId: 'parent',
      file: sources[1].file,
      primary: false,
      dispatchedFrom: 'child',
      dispatchedVia: 'child',
      dispatchedPrimary: true,
    });
    assert.equal(realpathCalls, 2, 'a dispatch edge resolved the path of a session it does not name');
  });

  test('the project total is equal with and without the dispatch edge', () => {
    const without = sourcesWith([]);
    const linked = sourcesWith([launch('toolu_1')]);
    const files = (sources: readonly SessionSpendSource[]) => [...new Set(sources.map((source) => source.file))].sort();
    assert.deepEqual(files(linked), files(without), 'the dispatch edge added a transcript for the project to count');
    assert.equal(projectTotal(linked), projectTotal(without), 'the dispatch edge changed the project total');
    const alone = costs(without);
    const sessions = (alone.parent.total.dollars ?? 0) + (alone.child.total.dollars ?? 0);
    assert.ok(
      Math.abs((projectTotal(linked) ?? 0) - sessions) < 1e-9,
      `the project total ${projectTotal(linked)} does not count each session once, ${sessions}`,
    );
  });
});

test('session spend sources are not built again for the same inputs in another order', () => {
  const folder = dir();
  const runs = { claude: 0, codex: 0 };
  const index = new SessionSpendSourceIndex({
    claude: (...args) => {
      runs.claude++;
      return discoverClaudeSessionSpendSources(...args);
    },
    codex: (...args) => {
      runs.codex++;
      return discoverCodexSessionSpendSources(...args);
    },
  });
  const directories = new SubagentDirectoryCache();
  const claude = [{ sessionId: 'p', file: path.join(folder, 'p.jsonl'), primary: true }];
  const children = [
    { sessionId: 'k1', file: path.join(folder, 'k1.jsonl'), parentSessionId: 'p' },
    { sessionId: 'k2', file: path.join(folder, 'k2.jsonl'), parentSessionId: 'k1' },
  ];
  const codex = [
    { sessionId: 'a', file: 'a.jsonl' },
    { sessionId: 'b', file: 'b.jsonl' },
  ];
  const threads = [
    { threadId: 't', parentThreadId: 'a', file: 't.jsonl' },
    { threadId: 'u', parentThreadId: 'b', file: 'u.jsonl' },
  ];
  const held = index.update(claude, children, codex, threads, directories);
  index.update(claude, [...children].reverse(), [...codex].reverse(), [...threads].reverse(), directories);
  assert.equal(index.sources, held, 'the same sessions in another order built the sources again');
  assert.deepEqual(runs, { claude: 1, codex: 1 }, 'an unchanged set of session files and parents ran discovery again');
  const nested = path.join(folder, 'k2', 'subagents');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'agent.jsonl'), '');
  index.update(claude, children, codex, threads, directories);
  assert.ok(
    index.sources.some((source) => source.sessionId === 'k2' && source.file === path.join(nested, 'agent.jsonl')),
    'a subagent transcript under a Claude child never became a spend source',
  );
});

test('a subagent listing that failed is read again with the same directory time', () => {
  const folder = dir();
  const parent = path.join(folder, 'parent.jsonl');
  const children = path.join(folder, 'p', 'subagents');
  fs.mkdirSync(children, { recursive: true });
  fs.writeFileSync(path.join(children, 'one.jsonl'), '');
  const settled = new Date('2026-08-01T00:00:00Z');
  fs.utimesSync(children, settled, settled);
  let denied = true;
  const directories = new SubagentDirectoryCache((directory) =>
    denied ? null : fs.readdirSync(directory).map((name) => path.join(directory, name)),
  );
  const names = () =>
    discoverClaudeSessionSpendSources([{ file: parent, sessionId: 'p' }], directories).map((source) =>
      path.basename(source.file),
    );
  assert.deepEqual(names(), ['parent.jsonl']);
  denied = false;
  assert.deepEqual(
    names(),
    ['parent.jsonl', 'one.jsonl'],
    'a subagent transcript stayed out of spend after read access returned',
  );
});

test('a subagent directory no pass listed is forgotten', () => {
  const folder = dir();
  const settled = new Date('2026-08-01T00:00:00Z');
  const [kept, dropped] = ['kept', 'dropped'].map((name) => {
    const directory = path.join(folder, name);
    fs.mkdirSync(directory);
    fs.utimesSync(directory, settled, settled);
    return directory;
  });
  let reads = 0;
  const directories = new SubagentDirectoryCache(() => {
    reads++;
    return [];
  });
  directories.files(kept);
  directories.files(dropped);
  directories.sweep();
  directories.files(kept);
  directories.sweep();
  directories.files(kept);
  directories.files(dropped);
  assert.equal(reads, 3, 'a directory that left the scope stayed held, or a listed one was forgotten');
});

test('Claude lifetime cost follows a root-child-grandchild tree', () => {
  const folder = dir();
  const root = path.join(folder, 'root.jsonl');
  const children = path.join(folder, 'root', 'subagents');
  const child = path.join(children, 'agent-child.jsonl');
  const grandchild = path.join(children, 'agent-grandchild.jsonl');
  fs.mkdirSync(children, { recursive: true });
  for (const file of [root, child, grandchild]) {
    fs.writeFileSync(file, '');
  }
  const childSessions = [
    { file: child, sessionId: 'child', parentSessionId: 'root' },
    { file: grandchild, sessionId: 'grandchild', parentSessionId: 'child' },
  ];
  const sources = [
    ...discoverClaudeSessionSpendSources([{ file: root, sessionId: 'root' }]),
    ...discoverClaudeSessionSpendSources(childSessions),
  ];
  const bucket = (model: string, dollars: number) =>
    aggregateUsageEvents([event(stamp('2026-08-31T10:00:00Z'), { model, reportedCost: dollars })]);
  const record = (file: string, model: string, dollars: number): SpendFileIndex => ({
    file,
    workspace: 'w',
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets: bucket(model, dollars),
    lifetimeBuckets: bucket(model, dollars),
    indexedAt: 1,
    complete: true,
  });
  const files = [record(root, 'root', 1), record(child, 'child', 2), record(grandchild, 'grandchild', 4)];
  const spend = sessionSpendPartsBySession(files, sources);
  const total = (sessionId: string) => spend[sessionId].reduce((sum, part) => sum + (part.bucket.reportedCost ?? 0), 0);

  assert.equal(total('root'), 7);
  assert.equal(total('child'), 6);
  assert.equal(total('grandchild'), 4);
  assert.deepEqual(
    spend.child.map((part) => [part.bucket.model, part.role]),
    [
      ['child', 'main'],
      ['grandchild', 'delegated'],
    ],
  );
  assert.deepEqual(
    discoverClaudeSpendSources([{ file: root, sessionId: 'root' }]).sort(),
    [root, child, grandchild].sort(),
  );
});

test('session spend includes lifetime buckets from children and retains missing-source coverage', () => {
  const folder = dir();
  const parent = path.join(folder, 'parent.jsonl');
  const child = path.join(folder, 'child.jsonl');
  const old = aggregateUsageEvents([event(stamp('2026-01-01T10:00:00'))]);
  const recent = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const record = (file: string, lifetimeBuckets: ProjectUsageBucket[]) => ({
    file,
    workspace: 'w',
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets: recent,
    lifetimeBuckets,
    indexedAt: 1,
    complete: true,
  });
  const sources = [
    { sessionId: 'complete', file: parent },
    { sessionId: 'complete', file: child },
    { sessionId: 'complete', file: child },
    { sessionId: 'waiting', file: 'missing' },
  ];
  const bySession = sessionSpendBySession([record(parent, old), record(child, recent)], sources);
  assert.deepEqual(bySession.complete, [...old, ...recent]);
  assert.deepEqual(bySession.waiting, []);
});

test('an unresolved child preserves the safe lifetime heading subtotal and compaction exactly once', () => {
  const at = stamp('2026-08-31T10:00:00Z');
  const buckets = (input: number, more: Partial<UsageEvent> = {}) =>
    aggregateUsageEvents([
      event(at, { model: 'claude-opus-5', provider: null, usage: { ...usage(), requests: 1, input }, ...more }),
    ]).map((bucket) => ({ ...bucket, ...(more.compactionEstimate ? { compactionEstimate: true as const } : {}) }));
  const parent = spendRecord('parent', {
    lifetimeBuckets: [...buckets(100_000), ...buckets(20_000, { compactionEstimate: true })],
  });
  const child = spendRecord('child', { lifetimeBuckets: buckets(40_000) });
  const uncertain = spendRecord('uncertain', {
    parserKind: 'codex',
    parserState: { pendingOwnership: { unresolved: true } },
    lifetimeBuckets: [...buckets(30_000), ...buckets(900_000, { incomplete: true })],
  });
  const sources = [
    { sessionId: 'parent', file: 'parent', primary: true },
    { sessionId: 'parent', file: 'child', primary: false },
    { sessionId: 'parent', file: 'uncertain', primary: false },
    { sessionId: 'parent', file: 'uncertain', primary: false },
  ];
  const coverage = new Map<string, SessionSpendCoverage>();
  const parts = sessionSpendPartsBySession([parent, child, uncertain], sources, undefined, undefined, coverage).parent;
  const projection = sessionCostProjection(parts.map(sessionCostUsageOf), coverage.get('parent'));
  const safe = sessionCostProjection(
    [...parent.lifetimeBuckets!, ...child.lifetimeBuckets!, ...buckets(30_000)].map((bucket) =>
      sessionCostUsageOf({ bucket, role: 'main' }),
    ),
  );
  assert.equal(parts.length, 4);
  assert.equal(projection.total.dollars, safe.total.dollars);
  assert.equal(projection.total.partial, true);
  assert.match(projection.stats[0].compactLabel, /\+$/);
  assert.match(projection.stats[0].detail, /Includes an estimated \$0\.10 for 1 compaction\./);
  // The estimate stays in the visible footer, not under the notes disclosure.
  assert.match(projection.stats[0].detailList?.footer?.[0] ?? '', /Includes an estimated \$0\.10 for 1 compaction\./);
  const entries = projection.stats[0].detailList!.entries;
  assert.doesNotMatch(String(entries[0].value), /\+$/);
  assert.match(String(entries[1].value), /\+$/);
  const complete = sessionSpendPartsBySession(
    [parent, child, { ...uncertain, parserState: { pendingOwnership: {} }, lifetimeBuckets: buckets(30_000) }],
    sources,
    undefined,
    undefined,
    coverage,
  ).parent;
  assert.equal(sessionCostProjection(complete.map(sessionCostUsageOf), coverage.get('parent')).total.partial, false);
  const missing = sessionSpendPartsBySession([], sources, undefined, undefined, coverage).parent;
  assert.deepEqual(sessionCostProjection(missing.map(sessionCostUsageOf), coverage.get('parent')), {
    stats: [],
    total: { dollars: null, partial: true },
  });
});

test.each(['ordinary', 'warning', 'identity', 'review'] as const)(
  'excluded lifetime buckets suppress only affected scope statistics in the %s cost detail layout',
  (layout) => {
    const at = stamp('2026-08-31T10:00:00Z');
    const buckets = (model: string, more: Partial<UsageEvent> = {}) =>
      aggregateUsageEvents([
        event(at, {
          model,
          provider: null,
          usage: { ...usage(), requests: layout === 'warning' ? 5 : 4, input: 1_000, cacheWrite5m: 900_000 },
          ...more,
        }),
      ]);
    const childModel = layout === 'review' ? 'codex-auto-review' : 'claude-opus-5';
    const records = [
      spendRecord('parent', { lifetimeBuckets: buckets('claude-opus-5') }),
      spendRecord('child', {
        lifetimeBuckets: buckets(childModel, layout === 'review' ? { agent: 'codex', provider: 'openai' } : {}),
      }),
      spendRecord('peer', {
        lifetimeBuckets: buckets('claude-sonnet-5', {
          usage: { ...usage(), requests: 5, input: 1_000, cacheWrite5m: layout === 'warning' ? 3_000_000 : 0 },
        }),
      }),
      ...(layout === 'identity'
        ? [
            spendRecord('review', {
              lifetimeBuckets: buckets('codex-auto-review', {
                agent: 'codex',
                provider: 'openai',
                usage: { ...usage(), requests: 1 },
              }),
            }),
          ]
        : []),
    ];
    const sources = records.map((record, index) => ({ sessionId: 'parent', file: record.file, primary: index === 0 }));
    const projection = (main: boolean, child: boolean) => {
      const coverage = new Map<string, SessionSpendCoverage>();
      const files = records.map((record) => {
        const incomplete = (record.file === records[0].file && main) || (record.file === records[1].file && child);
        return {
          ...record,
          lifetimeBuckets: [
            ...record.lifetimeBuckets!,
            ...(incomplete ? record.lifetimeBuckets!.map((bucket) => ({ ...bucket, incomplete: true })) : []),
          ],
        };
      });
      const parts = sessionSpendPartsBySession(files, sources, undefined, undefined, coverage).parent;
      assert.equal(parts.length, records.length, 'incomplete buckets entered the priced subtotal');
      return sessionCostProjection(parts.map(sessionCostUsageOf), coverage.get('parent')).stats[0];
    };
    const details = (chip: ReturnType<typeof projection>) => {
      const entries = chip.detailList!.entries;
      const main = entries.find((entry) => entry.label.startsWith('Main agent'))!;
      assert.ok(main, `${layout}: ${JSON.stringify(entries)}`);
      if (layout === 'ordinary') {
        const lines = entries.find((entry) => entry.label === 'Delegated work')!.lines!;
        const child = lines.find((line) => typeof line === 'object' && 'text' in line && line.text.includes('Opus 5'))!;
        const peer = lines.find(
          (line) => typeof line === 'object' && 'text' in line && line.text.includes('Sonnet 5'),
        )!;
        return {
          main,
          child: { value: typeof child === 'object' && 'text' in child ? child.text : '', lines: [child] },
          peer: [peer],
        };
      }
      const child = entries.find((entry) =>
        layout === 'warning'
          ? entry.label.startsWith('Subagent 1')
          : layout === 'review'
            ? entry.label === 'Codex Auto Review'
            : entry.label.startsWith('Claude'),
      )!;
      const peer = entries.find((entry) => entry.label.includes('Sonnet 5'))!;
      return { main, child, peer: peer.lines! };
    };
    const cacheFacts = (lines: NonNullable<ReturnType<typeof details>['main']['lines']>) =>
      lines.filter((line) => typeof line === 'object' && 'cacheHit' in line);
    const complete = details(projection(false, false));
    assert.ok(cacheFacts(complete.main.lines!).length, `${layout}: complete main statistics absent`);
    assert.ok(cacheFacts(complete.child.lines!).length, `${layout}: complete child statistics absent`);
    assert.ok(cacheFacts(complete.peer).length, `${layout}: complete peer statistics absent`);
    for (const [mainShort, childShort] of [
      [true, false],
      [false, true],
      [true, true],
    ]) {
      const chip = projection(mainShort, childShort);
      const held = details(chip);
      for (const [name, incomplete] of [
        ['main', mainShort],
        ['child', childShort],
      ] as const) {
        const entry = held[name];
        assert.equal(String(entry.value).endsWith('+'), incomplete, `${layout}: ${name} subtotal`);
        assert.deepEqual(
          cacheFacts(entry.lines!),
          incomplete ? [] : cacheFacts(complete[name].lines!),
          `${layout}: ${name} cache statistics`,
        );
        if (incomplete) {
          assert.doesNotMatch(
            JSON.stringify(entry.lines),
            /% cached|avg input|cacheHit/,
            `${layout}: ${name} incomplete statistics`,
          );
        }
      }
      assert.deepEqual(cacheFacts(held.peer), cacheFacts(complete.peer), `${layout}: complete peer statistics changed`);
      assert.equal(
        (chip.warnings ?? []).some((warning) => warning.scope === 'main'),
        layout === 'warning' && !mainShort,
      );
      assert.equal(
        (chip.warnings ?? []).some((warning) => 'id' in warning && warning.id?.endsWith('child')),
        layout === 'warning' && !childShort,
      );
    }
  },
);

test('session spend identifies main, child-transcript, and linked delegated usage', () => {
  const at = stamp('2026-08-31T10:00:00');
  const main = aggregateUsageEvents([event(at, { model: 'main-model' })]);
  const linked = aggregateUsageEvents([
    event(at + 1, {
      model: 'linked-model',
      linkedSessionId: 'linked-session',
      linkedInvocationId: 'shell-call',
    }),
  ]);
  const child = aggregateUsageEvents([event(at + 2, { model: 'child-model' })]);
  const record = (file: string, lifetimeBuckets: ProjectUsageBucket[]) => ({
    file,
    workspace: 'w',
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets: lifetimeBuckets,
    lifetimeBuckets,
    indexedAt: 1,
    complete: true,
  });

  const parts = sessionSpendPartsBySession(
    [record('parent', [...main, ...linked]), record('child', child)],
    [
      { sessionId: 'session', file: 'parent', primary: true },
      { sessionId: 'session', file: 'child', primary: false },
    ],
  ).session;

  assert.deepEqual(
    parts.map((part) => [part.bucket.model, part.role, part.scopeId]),
    [
      ['main-model', 'main', undefined],
      ['linked-model', 'delegated', 'invocation:shell-call'],
      ['child-model', 'delegated', `source:${normalizeSpendFile('child')}`],
    ],
  );
});

test('session turn stats come only from the complete primary transcript', () => {
  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const record = (file: string, turnCount: number, more: Partial<SpendFileIndex> = {}): SpendFileIndex => ({
    file,
    workspace: 'w',
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets,
    lifetimeBuckets: buckets,
    turnCount,
    indexedAt: 1,
    complete: true,
    ...more,
  });
  const files = [
    record('parent', 4, {
      compactionCount: 2,
      firstTurnAt: stamp('2026-08-31T09:00:00'),
      lastTurnAt: stamp('2026-08-31T10:00:00'),
    }),
    record('child', 20),
    record('unfinished', 3, { complete: false }),
  ];
  assert.deepEqual(
    sessionTurnStatsBySession(files, [
      { sessionId: 'ready', file: 'parent', primary: true },
      { sessionId: 'ready', file: 'child', primary: false },
      { sessionId: 'waiting', file: 'unfinished', primary: true },
    ]),
    {
      ready: {
        turnCount: 4,
        compactionCount: 2,
        firstTurnAt: stamp('2026-08-31T09:00:00'),
        lastTurnAt: stamp('2026-08-31T10:00:00'),
      },
    },
  );
  assert.deepEqual(
    sessionTurnStatsBySession(
      [{ ...record('legacy', 1), turnCount: undefined }],
      [{ sessionId: 'legacy', file: 'legacy', primary: true }],
    ),
    {},
  );
});

test('session rail facts select one completed primary source and follow source replacement', () => {
  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const outcome = (endedAt: number) => ({ finished: true, error: false, interrupted: false, endedAt });
  const record = (file: string, startedAt: number, more: Partial<SpendFileIndex> = {}): SpendFileIndex => ({
    file,
    workspace: 'w',
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets,
    lifetimeBuckets: buckets,
    newestTurnStartedAt: startedAt,
    outcome: outcome(startedAt + 1),
    indexedAt: 1,
    complete: true,
    ...more,
  });
  const files = {
    parent: record('parent', 10),
    child: record('child', 20),
    replacement: record('replacement', 30),
    incomplete: record('incomplete', 40, { complete: false }),
  };
  assert.deepEqual(
    sessionRailFactsBySession(files, [
      { sessionId: 'ready', file: 'parent', primary: true },
      { sessionId: 'ready', file: 'child', primary: false },
      { sessionId: 'replaced', file: 'replacement', primary: true },
      { sessionId: 'waiting', file: 'incomplete', primary: true },
    ]),
    {
      ready: { newestTurnStartedAt: 10, outcome: outcome(11) },
      replaced: { newestTurnStartedAt: 30, outcome: outcome(31) },
    },
  );
  assert.deepEqual(sessionRailFactsBySession(files, [{ sessionId: 'ready', file: 'replacement', primary: true }]), {
    ready: { newestTurnStartedAt: 30, outcome: outcome(31) },
  });
});

test('a forced render during indexing keeps the last complete session total', () => {
  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const record = (file: string) => ({
    file,
    workspace: 'w',
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets,
    lifetimeBuckets: buckets,
    indexedAt: 1,
  });
  const visible = { ...record('source'), complete: true };
  const resumable = { ...visible, indexedAt: 2, complete: false };
  const sources = [{ sessionId: 'session', file: 'source' }];
  assert.deepEqual(
    sessionSpendBySession(projectSpendDisplayFiles(true, [resumable], [visible]), sources).session,
    buckets,
  );
  const held = sessionLifetimeDisplayFiles(true, [resumable], [visible]);
  assert.deepEqual(sessionSpendBySession(held, sources).session, buckets);
  assert.equal(held[0].indexedAt, 1, 'the partial replacement hid the last complete session facts');
  assert.equal(sessionLifetimeDisplayFiles(true, [{ ...resumable, complete: true }], [visible])[0].indexedAt, 2);
  assert.deepEqual(
    sessionSpendBySession(projectSpendDisplayFiles(false, [resumable], [visible]), sources).session,
    buckets,
  );

  const currentB = record('b');
  const priorB = { ...currentB, complete: true };
  const newC = { ...record('c'), complete: false };
  const priorD = { ...record('d'), complete: true };
  const current = [currentB, resumable, newC];
  const previous = [visible, priorB, priorD];
  const display = completeProjectSpendDisplayFiles(current, previous);
  assert.equal(display.length, 2);
  assert.equal(display[0], currentB);
  assert.equal(display[1], visible);
  assert.equal(sessionLifetimeDisplayFiles(true, current, previous)[2], newC);

  const completeA = { ...resumable, complete: true };
  const completeC = { ...newC, complete: true };
  const completed = completeProjectSpendDisplayFiles([currentB, completeA, completeC], display);
  assert.equal(completed.length, 3);
  assert.equal(completed[0], currentB);
  assert.equal(completed[1], completeA);
  assert.equal(completed[2], completeC);
});

test('session spend retains unavailable cost for an unfinished first record', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, JSON.stringify(event(stamp('2026-08-31T10:00:00'))));
  const unfinished = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  const sources = [{ sessionId: 'session', file }];
  assert.equal(unfinished.complete, true);
  assert.notEqual(unfinished.trailing, '');
  assert.deepEqual(sessionSpendBySession([unfinished], sources).session, []);
  fs.appendFileSync(file, '\n');
  const finished = indexSpendFile(unfinished, file, 'w', reducer, 2).record;
  assert.equal(finished.trailing, '');
  assert.equal(sessionSpendBySession([finished], sources).session?.length, 1);
});

test('session spend matches the canonical path used by the index', () => {
  const folder = dir();
  const target = path.join(folder, 'target');
  const alias = path.join(folder, 'alias');
  fs.mkdirSync(target);
  fs.symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const physical = path.join(target, 'source.jsonl');
  fs.writeFileSync(physical, '');
  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const record = {
    file: physical,
    workspace: 'w',
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets,
    lifetimeBuckets: buckets,
    indexedAt: 1,
    complete: true,
  };
  const found = sessionSpendBySession([record], [{ sessionId: 'session', file: path.join(alias, 'source.jsonl') }]);
  assert.deepEqual(found.session, buckets);
});

test('a persisted canonical record does not hide a retargeted live symlink', () => {
  const folder = dir();
  const firstTarget = path.join(folder, 'first');
  const secondTarget = path.join(folder, 'second');
  const alias = path.join(folder, 'alias');
  fs.mkdirSync(firstTarget);
  fs.mkdirSync(secondTarget);
  fs.symlinkSync(firstTarget, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const live = path.join(alias, 'source.jsonl');
  const firstEvent = event(stamp('2026-08-30T10:00:00'), { usage: { ...usage(), input: 3, output: 5 } });
  const secondEvent = event(stamp('2026-08-31T10:00:00'), { usage: { ...usage(), input: 17, output: 19 } });
  const firstLine = JSON.stringify(firstEvent) + '\n';
  const secondLine = JSON.stringify(secondEvent) + '\n';
  fs.writeFileSync(path.join(firstTarget, 'source.jsonl'), firstLine);
  fs.writeFileSync(path.join(secondTarget, 'source.jsonl'), secondLine);
  const first = indexSpendFile(undefined, live, 'one', reducer, 1).record;
  saveSpendLedger(folder, 'one', [first]);
  const restored = loadSpendLedger(folder, 'one').files[0];
  const source = [{ sessionId: 'session', file: live }];
  const restoredTotals = sessionSpendBySession([restored], source).session;

  fs.unlinkSync(alias);
  fs.symlinkSync(secondTarget, alias, process.platform === 'win32' ? 'junction' : 'dir');
  invalidateSpendFileNormalization(live);
  const reconciled = indexSpendFile(restored, live, 'one', reducer, 2);

  assert.equal(reconciled.rebuilt, true);
  assert.equal(reconciled.record.file, normalizeSpendFile(path.join(secondTarget, 'source.jsonl')));
  assert.equal(reconciled.record.buckets[0].localDate, '2026-08-31');
  const reconciledTotals = sessionSpendBySession([reconciled.record], source).session;
  assert.notDeepEqual(reconciledTotals, restoredTotals);
  assert.deepEqual(reconciledTotals, reconciled.record.lifetimeBuckets);
});

test('an old spend record without lifetime buckets rebuilds once', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\n');
  const current = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  const legacy = { ...current, lifetimeBuckets: undefined };
  const rebuilt = indexSpendFile(legacy, file, 'w', reducer, 2);
  assert.equal(rebuilt.rebuilt, true);
  assert.deepEqual(rebuilt.record.lifetimeBuckets, rebuilt.record.buckets);
});

test('an old spend record without a turn count rebuilds once', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\n');
  const current = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  const legacy = { ...current };
  delete legacy.turnCount;
  assert.equal(spendRecordHasLifetimeFacts(legacy), false);
  assert.equal(
    spendRecordHasLifetimeFacts({
      ...current,
      parserGeneration: 66,
      outcome: {
        finished: true,
        error: false,
        interrupted: false,
        endedAt: 42,
        closedChildren: [{ id: 'command-task', closedAt: 42 }],
      },
    }),
    false,
  );
  assert.equal(spendRecordHasLifetimeFacts({ ...current, turnCount: -1 }), false);
  assert.equal(spendRecordHasLifetimeFacts({ ...current, turnCount: 'four' as unknown as number }), false);
  const rebuilt = indexSpendFile(legacy, file, 'w', reducer, 2);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(rebuilt.record.turnCount, null);
  assert.equal(spendRecordHasLifetimeFacts(rebuilt.record), true);
  assert.equal(
    spendRecordHasLifetimeFacts({
      ...rebuilt.record,
      outcome: { finished: false, error: false, interrupted: false, endedAt: 1, processEndedAt: Number.NaN },
    }),
    false,
  );
  assert.equal(indexSpendFile(rebuilt.record, file, 'w', reducer, 3).rebuilt, false);
});

test('manual CLI compaction rebuilds generation 38 at unchanged EOF and preserves pending restart state', () => {
  const directory = dir();
  const file = path.join(directory, 'compact.jsonl');
  const storage = dir();
  const opening = {
    type: 'user',
    uuid: 'compact-opening',
    timestamp: '2026-10-07T09:17:51.416Z',
    message: { role: 'user', content: '/compact' },
  };
  const completion = [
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
  fs.writeFileSync(file, JSON.stringify(opening) + '\n');
  const pending = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record;
  saveSpendLedger(storage, 'w', [pending]);
  const loaded = loadSpendLedger(storage, 'w').files[0];
  assert.equal((loaded.parserState as ClaudeUsageReducerState).currentTurnCompact, true);
  fs.appendFileSync(file, completion.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const current = indexSpendFile(loaded, file, 'w', createClaudeUsageLineReducer, 2).record;
  assert.equal(current.turnCount, 0);
  assert.equal(current.outcome, null);
  assert.equal(current.compactionCount, 1);
  const before = fs.statSync(file);
  saveSpendLedger(storage, 'w', [
    {
      ...current,
      parserGeneration: 38,
      turnCount: 1,
      outcome: { finished: false, error: false, interrupted: false, endedAt: Date.parse(opening.timestamp) },
    },
  ]);
  const stale = loadSpendLedger(storage, 'w').files[0];
  const rebuilt = indexSpendFile(stale, file, 'w', createClaudeUsageLineReducer, 3);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(rebuilt.record.turnCount, 0);
  assert.equal(rebuilt.record.outcome, null);
  assert.deepEqual(rebuilt.record.lifetimeBuckets, current.lifetimeBuckets);
  saveSpendLedger(storage, 'w', [rebuilt.record]);
  assert.equal(
    indexSpendFile(loadSpendLedger(storage, 'w').files[0], file, 'w', createClaudeUsageLineReducer, 4).rebuilt,
    false,
  );
  assert.equal(fs.statSync(file).size, before.size);
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
});

test('a ledger saved inside an idle Claude compaction still names it idle', () => {
  const directory = dir();
  const file = path.join(directory, 'idle.jsonl');
  const lines = claudeCompactCommandRecords(0, idleCompactionUuid()).map((record) => JSON.stringify(record) + '\n');
  fs.writeFileSync(file, lines.slice(0, 2).join(''));
  const save = (record: SpendFileIndex) => {
    saveSpendLedger(directory, 'w', [record]);
    return loadSpendLedger(directory, 'w').files[0];
  };
  const label = (record: SpendFileIndex) =>
    sessionCompactionContextDetail(record.cacheExpiry!.compactions)?.entries[0].value;
  const open = save(indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record);
  assert.equal(label(open), 'Manual');
  fs.appendFileSync(file, lines.slice(2).join(''));
  const next = indexSpendFile(open, file, 'w', createClaudeUsageLineReducer, 2);
  assert.equal(next.rebuilt, false);
  assert.equal(label(save(next.record)), 'When idle');
});

test('an older parser generation rebuilds an unchanged source once', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, JSON.stringify(event(stamp('2026-08-31T10:00:00'))) + '\n');
  const current = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  const legacy = { ...current, parserGeneration: 0 };
  const rebuilt = indexSpendFile(legacy, file, 'w', reducer, 2);
  assert.equal(spendRecordHasLifetimeFacts(legacy), false);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(rebuilt.record.parserGeneration, PROJECT_SPEND_PARSER_GENERATIONS.claude);
  assert.equal(rebuilt.stateChanged, true);
  assert.equal(indexSpendFile(rebuilt.record, file, 'w', reducer, 3).rebuilt, false);

  saveSpendLedger(folder, 'w', [rebuilt.record]);
  assert.equal(
    loadSpendLedger(folder, 'w').parserGeneration,
    Math.max(PROJECT_SPEND_PARSER_GENERATIONS.claude, PROJECT_SPEND_PARSER_GENERATIONS.codex),
  );
});

test('Codex append indexing preserves retained checkpoint outcomes and display persistence', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const startedAt = Date.parse('2026-10-03T03:10:08Z');
  const finishedAt = startedAt + 30_000;
  const line = (type: string, payload: Record<string, unknown>, at = startedAt) =>
    JSON.stringify({ type, timestamp: new Date(at).toISOString(), payload });
  fs.writeFileSync(
    file,
    [
      line('session_meta', {
        id: 'sess',
        source: 'vscode',
        model_provider: 'openai',
        timestamp: new Date(startedAt - 1000).toISOString(),
      }),
      line('event_msg', { type: 'task_started', turn_id: 'turn-1', started_at: startedAt / 1000 }),
      line('turn_context', { turn_id: 'turn-1', model: 'gpt-5.6-sol', effort: 'high' }),
      line('response_item', {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Complete the task' }],
        internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] },
      }),
      line('event_msg', {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: 10, output_tokens: 1 } },
      }),
      '',
    ].join('\n'),
  );
  fs.utimesSync(file, startedAt / 1000, startedAt / 1000);
  const predecessor = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, startedAt).record;
  const retained = structuredClone(predecessor);
  const unfinished = { finished: false, error: false, interrupted: false, endedAt: startedAt, startedAt };
  assert.equal(predecessor.turnCount, 1);
  assert.deepEqual(predecessor.outcome, unfinished);
  saveSpendLedger(folder, 'w', [predecessor]);
  const savedBytes = fs.readFileSync(path.join(folder, ledgerName(folder)));

  fs.appendFileSync(
    file,
    line('event_msg', { type: 'task_complete', turn_id: 'turn-1', last_agent_message: 'Task complete' }, finishedAt) +
      '\n',
  );
  fs.utimesSync(file, finishedAt / 1000, finishedAt / 1000);
  const appended = indexSpendFile(predecessor, file, 'w', createCodexUsageLineReducer, finishedAt);
  assert.equal(appended.rebuilt, false);
  assert.equal(appended.complete, true);
  assert.deepEqual(predecessor, retained, 'append indexing must preserve the retained predecessor');
  saveSpendLedger(folder, 'w', [predecessor]);
  assert.deepEqual(fs.readFileSync(path.join(folder, ledgerName(folder))), savedBytes);
  const successor = appended.record;
  const finished = { ...unfinished, finished: true, endedAt: finishedAt };
  assert.deepEqual(successor.outcome, finished);
  assert.deepEqual(
    (successor.parserState as ReturnType<typeof emptyCodexUsageReducerState>).currentTurnOutcome,
    finished,
  );
  assert.equal(successor.lastTurnAt, finishedAt);
  saveSpendLedger(folder, 'w', [successor], [predecessor]);
  const loaded = loadSpendLedger(folder, 'w');
  assert.equal(loaded.files.length, 1);
  assert.equal(loaded.completeFiles.length, 1);
  assert.deepEqual(loaded.files[0].outcome, finished);
  assert.deepEqual(loaded.completeFiles[0].outcome, unfinished);
  assert.deepEqual(
    (loaded.files[0].parserState as ReturnType<typeof emptyCodexUsageReducerState>).currentTurnOutcome,
    finished,
  );
  assert.deepEqual(
    (loaded.completeFiles[0].parserState as ReturnType<typeof emptyCodexUsageReducerState>).currentTurnOutcome,
    unfinished,
  );
  const fresh = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, finishedAt).record;
  assert.deepEqual(successor.parserState, fresh.parserState);
  assert.deepEqual(successor, fresh);
});

test('a saved delayed Codex opening rebuilds the missing first turn and its usage', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const envelope = '2026-10-03T03:10:22.496Z';
  const line = (type: string, payload: Record<string, unknown>, timestamp = envelope) =>
    JSON.stringify({ type, timestamp, payload });
  const opening = { id: 'sess', source: 'vscode', model_provider: 'openai' };
  const turns = ['original-turn', 'second-turn', 'third-turn'].flatMap((turn_id, n) => {
    const start = Date.parse('2026-10-03T03:10:08Z') + n * 60_000;
    return [
      line('event_msg', { type: 'task_started', turn_id, started_at: start / 1000 }),
      line('turn_context', { turn_id, model: 'gpt-5.6-sol', effort: 'high' }),
      line('response_item', {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: `${turn_id} prompt` }],
        internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] },
      }),
      line('event_msg', {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: n + 10, output_tokens: 1 } },
      }),
      line(
        'event_msg',
        { type: 'task_complete', turn_id, last_agent_message: `${turn_id} answer` },
        new Date(start + 30_000).toISOString(),
      ),
    ];
  });
  fs.writeFileSync(
    file,
    [line('session_meta', { ...opening, timestamp: '2026-10-03T03:10:04.531Z' }), ...turns, ''].join('\n'),
  );
  const oldReducer: UsageReducerFactory = () => {
    const reader = createCodexUsageLineReducer();
    return {
      ...reader,
      pushLine(text) {
        const record = JSON.parse(text);
        if (record.type === 'session_meta') delete record.payload.timestamp;
        return reader.pushLine(JSON.stringify(record));
      },
    };
  };
  const wrong = indexSpendFile(undefined, file, 'w', oldReducer, 1).record;
  assert.equal(wrong.turnCount, 2);
  const stale = { ...wrong, parserGeneration: 28 };
  saveSpendLedger(folder, 'w', [stale]);
  const saved = loadSpendLedger(folder, 'w').files[0];
  assert.equal(saved.turnCount, 2);
  const rebuilt = indexSpendFile(saved, file, 'w', createCodexUsageLineReducer, 2);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(rebuilt.record.turnCount, 3);
  assert.deepEqual(
    Object.keys((rebuilt.record.parserState as ReturnType<typeof emptyCodexUsageReducerState>).copiedTurnIds),
    [],
  );
  assert.equal(
    (rebuilt.record.lifetimeBuckets ?? []).reduce((total, bucket) => total + bucket.usage.input, 0),
    33,
  );
  assert.equal(indexSpendFile(rebuilt.record, file, 'w', createCodexUsageLineReducer, 3).rebuilt, false);
  saveSpendLedger(folder, 'w', [rebuilt.record]);
  assert.equal(loadSpendLedger(folder, 'w').files[0].turnCount, 3);
});

test("a spend record carries a transcript reducer's compaction count and turn span", () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const promptAt = '2026-08-31T10:00:00.000Z';
  const answerAt = '2026-08-31T10:00:01.000Z';
  const compactionAt = '2026-08-31T10:00:02.000Z';
  const prompt = JSON.stringify({
    type: 'user',
    timestamp: promptAt,
    message: { role: 'user', content: 'first' },
  });
  const answer = JSON.stringify({
    type: 'assistant',
    uuid: 'answer-1',
    timestamp: answerAt,
    message: {
      id: 'answer-1',
      model: 'claude-sonnet-5',
      content: [{ type: 'text', text: 'done' }],
      usage: { output_tokens: 1 },
    },
  });
  const compaction = JSON.stringify({
    type: 'user',
    timestamp: compactionAt,
    isCompactSummary: true,
    message: { content: 'summary' },
  });
  fs.writeFileSync(file, [prompt, answer, compaction].join('\n') + '\n');
  const indexed = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record;
  assert.equal(indexed.turnCount, 1);
  assert.equal(indexed.compactionCount, 1);
  assert.equal(indexed.firstTurnAt, Date.parse(promptAt));
  assert.equal(indexed.lastTurnAt, Date.parse(answerAt));
  assert.equal(spendRecordHasLifetimeFacts(indexed), true);
});

test('a session total counts a Claude compaction as an estimate beside its main requests', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const row = COMPACTION_SAMPLES[0];
  const lines = claudeCompactionTranscript(row);
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  const record = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record;
  const parts = sessionSpendPartsBySession([record], [{ sessionId: 's', file, primary: true }]).s;
  const projection = sessionCostProjection(parts.map(({ bucket, role, scopeId }) => ({ ...bucket, role, scopeId })));
  const answer = lines[1] as { timestamp: string; message: { usage: Parameters<typeof claudeUsage>[0] } };
  const main = estimateCost(claudeUsage(answer.message.usage), row.model);
  assert.ok(
    main !== null && (projection.total.dollars ?? 0) > main + 0.01,
    `the session total ${projection.total.dollars} leaves out the compaction after the $${main} answer`,
  );
  const compaction = estimateCompactionCost({
    model: row.model,
    at: Date.parse((lines[3] as { timestamp: string }).timestamp),
    contextBefore: previousContextOf(row),
    contextAfter: row.postTokens!,
    previousRequest: {
      tokens: previousContextOf(row),
      cacheRead: row.previousRead,
      cacheWrite: row.previousWrite,
      at: Date.parse(answer.timestamp),
      lifetime: '5m',
    },
    summaryChars: row.summaryChars,
  });
  assert.ok(main !== null && compaction !== null);
  assert.ok(
    Math.abs((projection.total.dollars ?? 0) - (main + compaction)) < 1e-9,
    `${projection.total.dollars} should be ${main} for the answer plus ${compaction} for the compaction`,
  );
  assert.match(projection.stats[0]?.detail ?? '', /compaction/i, 'the total says it holds a compaction estimate');
});

const COMPACTION_ROW = COMPACTION_SAMPLES[0];
const COMPACTION_OUTPUT = Math.round(COMPACTION_ROW.summaryChars / CLAUDE_COMPACTION_SUMMARY_CHARS_PER_TOKEN);

// Indexes a parent transcript and optional child, then projects their session cost.
// An unterminated child has no final newline, and the export record limit lets the index accept its last record.
function indexCompactionSession(
  lines: readonly object[],
  child?: readonly object[],
  unterminated = false,
  childName = 'child.jsonl',
  sibling?: readonly object[],
) {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const write = (target: string, items: readonly object[], end = '\n') =>
    fs.writeFileSync(target, items.map((line) => JSON.stringify(line)).join('\n') + end);
  // Use an unlimited time budget so indexing completes in one pass, including the 256 KiB filler.

  const whole = { maxMilliseconds: Number.POSITIVE_INFINITY };
  write(file, lines);
  const record = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1, whole).record;
  const records = [record];
  const sources: SessionSpendSource[] = [{ sessionId: 's', file, primary: true }];
  if (child) {
    const childFile = path.join(folder, childName);
    fs.mkdirSync(path.dirname(childFile), { recursive: true });
    write(childFile, child, unterminated ? '' : '\n');
    const makeChildReducer = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
      createClaudeUsageLineReducer(state, { childTranscript: true });
    const childBudget = unterminated ? { ...whole, exportRecordBytes: 1 << 20 } : whole;
    records.push(indexSpendFile(undefined, childFile, 'w', makeChildReducer, 1, childBudget).record);
    sources.push({ sessionId: 's', file: childFile, primary: false });
    if (sibling) {
      const siblingFile = path.join(path.dirname(childFile), 'agent-sibling.jsonl');
      write(siblingFile, sibling);
      records.push(indexSpendFile(undefined, siblingFile, 'w', makeChildReducer, 1, whole).record);
      sources.push({ sessionId: 's', file: siblingFile, primary: false });
    }
  }
  const parts = sessionSpendPartsBySession(records, sources).s;
  const projection = sessionCostProjection(parts.map(({ bucket, role, scopeId }) => ({ ...bucket, role, scopeId })));
  const estimates = parts.filter(({ bucket }) => bucket.compactionEstimate);
  return { file, childFile: path.join(folder, childName), record, records, sources, parts, projection, estimates };
}

test('per-pass pricing replaces growing child bands after a ledger reload without losing zero-request slices', () => {
  const folder = dir();
  const file = path.join(folder, 'child.jsonl');
  const storage = path.join(folder, 'ledger');
  const makeChildReducer = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const budget = { maxBytes: 1 << 20, maxMilliseconds: Number.POSITIVE_INFINITY };
  const write = (records: object[]) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';
  fs.writeFileSync(
    file,
    write(advisorResponseRecords({ sidechain: true, iterations: MIXED_PASS_ITERATIONS.slice(0, 1), blocks: 1 })),
  );
  const first = indexSpendFile(undefined, file, 'w', makeChildReducer, 1, budget).record;
  saveSpendLedger(storage, 'w', [first]);
  const restored = loadSpendLedger(storage, 'w').files[0];
  // The grown response is written twice, so the resumed read also proves that a replayed line adds nothing.
  for (let replay = 0; replay < 2; replay++)
    fs.appendFileSync(file, write(advisorResponseRecords({ sidechain: true, iterations: MIXED_PASS_ITERATIONS })));
  const resumed = indexSpendFile(restored, file, 'w', makeChildReducer, 2, budget).record;
  const full = indexSpendFile(undefined, file, 'w', makeChildReducer, 2, budget).record;
  assert.deepEqual(resumed.buckets, full.buckets);
  assert.equal(
    resumed.buckets.reduce((sum, bucket) => sum + bucket.requests, 0),
    1,
  );
  assert.equal(resumed.buckets.find((bucket) => bucket.contextBand === 'short')?.requests, 0);
  const dollars = resumed.buckets.reduce((sum, bucket) => sum + publicProjectSpendPrice(bucket)!.dollars, 0);
  assert.ok(Math.abs(dollars - 0.0600315) < 1e-12);
});

test('Project cost counts a recorded response cost once across two pass bands', () => {
  const { record } = indexCompactionSession(
    advisorResponseRecords({ iterations: MIXED_PASS_ITERATIONS, reportedCost: 0.123 }),
  );
  assert.equal(record.buckets[0].reportedCost, 0.123);
  assert.equal(publicProjectSpendPrice(record.buckets[0])?.dollars, 0.123);
  assert.equal(
    record.buckets.reduce((sum, bucket) => sum + (bucket.reportedCost ?? 0), 0),
    0.123,
  );
  assert.equal(
    record.buckets.reduce((sum, bucket) => sum + (publicProjectSpendPrice(bucket)?.dollars ?? 0), 0),
    0.123,
  );
  assert.equal(record.buckets.length, 1);
});

test('Project cost keeps same-model advisor and executor buckets separate on later responses', () => {
  const iterations = [
    advisorIteration({ input_tokens: 1000 }),
    advisorIteration({ type: 'advisor_message', model: 'claude-haiku-5-5', input_tokens: 2000 }),
  ];
  const { record } = indexCompactionSession([
    ...advisorResponseRecords({ id: 'first', iterations }),
    ...advisorResponseRecords({ id: 'second', at: 30, iterations }),
  ]);
  const advisor = event(stamp('2026-10-11T09:08:09Z'), { usageOrigin: 'claude-advisor' });
  const executor = event(advisor.timestamp);
  const once = aggregateUsageEvents([advisor, executor]);
  assert.deepEqual(once.map((b) => b.usageOrigin ?? null).sort(), ['claude-advisor', null]);
  assert.equal(aggregateUsageEvents([], once).length, 2);
  assert.equal(record.buckets.length, 2);
  assert.deepEqual(
    record.buckets.map((bucket) => [bucket.usageOrigin ?? null, bucket.requests, bucket.usage.input]),
    [
      ['claude-advisor', 2, 4000],
      [null, 2, 2000],
    ],
  );
});

test('generation 60 mixed-tier lifetime rebuilds once and resumes bounded slices through warm ledger reuse', () => {
  for (const [seconds, returns] of [
    [600, 0],
    [3601, 1],
  ] as const) {
    const prompt = {
      ...advisorProbeRecords()[0],
      uuid: 'later-prompt',
      timestamp: new Date(Date.parse('2026-10-11T09:08:09Z') + seconds * 1000).toISOString(),
      message: { role: 'user', content: 'Review the next item.' },
    };
    const fixture = indexCompactionSession([
      advisorProbeRecords()[0],
      ...advisorResponseRecords({ id: 'prefix', iterations: PER_PASS_ITERATIONS }),
      prompt,
      ...advisorResponseRecords({ id: 'return', at: seconds, iterations: [advisorIteration({ input_tokens: 66035 })] }),
    ]);
    const storage = dir();
    saveSpendLedger(storage, 'w', [{ ...fixture.record, parserGeneration: 60 }]);
    let record = loadSpendLedger(storage, 'w').files[0];
    const options = { maxBytes: 2048, maxMilliseconds: Number.POSITIVE_INFINITY };
    let rebuilds = 0;
    let slices = 0;
    do {
      assert.ok(slices++ < 32, 'bounded ledger slices stopped advancing');
      const before = record.scanOffset ?? record.offset;
      const result = indexSpendFile(record, fixture.file, 'w', createClaudeUsageLineReducer, 2, options);
      rebuilds += Number(result.rebuilt);
      if (!result.rebuilt) assert.ok((result.record.scanOffset ?? result.record.offset) > before);
      record = result.record;
      saveSpendLedger(storage, 'w', [record]);
      record = loadSpendLedger(storage, 'w').files[0];
    } while (!record.complete);
    assert.equal(rebuilds, 1);
    assert.equal(record.cacheExpiry?.facts.returns.length, returns);
    assert.equal(record.cacheExpiry?.facts.unavailable, 0);
    assert.equal((record.parserState as ClaudeUsageReducerState).lastRequest?.lifetime, '1h');
    for (let refresh = 0; refresh < 3; refresh++) {
      const result = indexSpendFile(record, fixture.file, 'w', createClaudeUsageLineReducer, 3 + refresh, options);
      assert.equal(result.rebuilt, false);
      assert.equal(result.changed, false);
      assert.strictEqual(result.record, record);
    }
  }
});

test('a Claude explicit unknown lifetime never acquires a documented model lifetime in saved expiry facts', () => {
  const file = path.join(dir(), 'unknown-lifetime.jsonl');
  const first = event(stamp('2026-10-11T09:00:00Z'), {
    model: 'gpt-6.1-sol',
    provider: 'openai',
    visibleTurnId: 'first',
    cacheLifetime: null,
    usage: { ...usage(), cacheWrite5m: 1000 },
  });
  const second = event(first.timestamp + 31 * 60000, {
    model: first.model,
    provider: first.provider,
    visibleTurnId: 'second',
    cacheLifetime: null,
  });
  fs.writeFileSync(file, [first, second].map((item) => JSON.stringify(item)).join('\n') + '\n');
  const makeReducer: typeof reducer = (state) => ({ ...reducer(state), recentCompactions: () => [] });
  const record = indexSpendFile(undefined, file, 'w', makeReducer, 1).record;
  const storage = dir();
  saveSpendLedger(storage, 'w', [record]);
  const saved = loadSpendLedger(storage, 'w').files[0];
  assert.equal(saved.cacheExpiry?.facts.unavailable, 1);
  assert.equal(saved.cacheExpiry?.facts.returns.length, 0);
  assert.equal(saved.cacheExpiry?.carry?.lifetime, null);
});

test('per-pass pricing retains first-pass expiry cost through a spend-ledger reload', () => {
  const prompt = (at: number) => ({
    ...advisorProbeRecords()[0],
    uuid: `prompt-${at}`,
    timestamp: new Date(Date.parse('2026-10-11T09:08:09Z') + at * 1000).toISOString(),
  });
  const lines = [
    prompt(0),
    ...advisorResponseRecords({
      id: 'before',
      iterations: [
        advisorIteration({ cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 0 } }),
      ],
    }),
    prompt(599),
    ...advisorResponseRecords({
      id: 'after',
      at: 600,
      iterations: [
        advisorIteration({ cache_creation: { ephemeral_5m_input_tokens: 100000, ephemeral_1h_input_tokens: 0 } }),
        advisorIteration({ cache_read_input_tokens: 100001 }),
      ],
    }),
  ];
  const { record } = indexCompactionSession(lines);
  const storage = dir();
  saveSpendLedger(storage, 'w', [record]);
  const facts = loadSpendLedger(storage, 'w').files[0].cacheExpiry!.facts;
  assert.equal(facts.returns.length, 1);
  assert.ok(Math.abs(cacheExpiryExtraCost(facts, publicProjectSpendPrice).dollars! - 0.000115) < 1e-12);
  assert.equal(facts.returns[0].firstPassContextBand, 'short');
});

const estimatedRequests = (buckets: readonly ProjectUsageBucket[]) =>
  buckets.filter((bucket) => bucket.compactionEstimate).reduce((sum, bucket) => sum + bucket.requests, 0);

test('Project spend prices an expired return from final executor context across checkpoint restoration', () => {
  for (const childTranscript of [false, true]) {
    const prompt = { ...advisorProbeRecords()[0], isSidechain: childTranscript };
    const before = [
      prompt,
      ...advisorResponseRecords({
        id: 'two-pass',
        sidechain: childTranscript,
        iterations: [
          advisorIteration({ cache_creation: { ephemeral_5m_input_tokens: 30_000, ephemeral_1h_input_tokens: 0 } }),
          advisorIteration({ cache_creation: { ephemeral_5m_input_tokens: 40_000, ephemeral_1h_input_tokens: 0 } }),
          advisorIteration({ type: 'advisor_message', model: ADVISOR_MODEL, input_tokens: 90_000 }),
        ],
      }),
    ];
    const after = [
      {
        ...prompt,
        uuid: 'return-prompt',
        timestamp: '2026-10-11T09:14:10.214Z',
        message: { role: 'user', content: 'Continue after the cache expires.' },
      },
      ...advisorResponseRecords({
        id: 'return',
        at: 361,
        sidechain: childTranscript,
        iterations: [
          advisorIteration({ cache_creation: { ephemeral_5m_input_tokens: 70_000, ephemeral_1h_input_tokens: 0 } }),
          advisorIteration({ type: 'advisor_message', model: ADVISOR_MODEL, input_tokens: 90_000 }),
        ],
      }),
    ];
    const file = path.join(dir(), 'source.jsonl');
    const makeReducer = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
      createClaudeUsageLineReducer(state, { childTranscript });
    const budget = { maxMilliseconds: Number.POSITIVE_INFINITY };
    fs.writeFileSync(file, before.map((line) => JSON.stringify(line)).join('\n') + '\n');
    const first = indexSpendFile(undefined, file, 'w', makeReducer, 1, budget).record;
    const storage = dir();
    saveSpendLedger(storage, 'w', [first]);
    const [loaded] = loadSpendLedger(storage, 'w').files;
    assert.ok(loaded);
    fs.appendFileSync(file, after.map((line) => JSON.stringify(line)).join('\n') + '\n');
    const resumed = indexSpendFile(loaded, file, 'w', makeReducer, 2, budget);
    assert.equal(resumed.rebuilt, false);
    const whole = indexSpendFile(undefined, file, 'w', makeReducer, 2, budget).record;
    for (const record of [whole, resumed.record]) {
      assert.ok(record.cacheExpiry);
      const extra = cacheExpiryExtraCost(record.cacheExpiry.facts, publicProjectSpendPrice);
      assert.equal(extra.status, 'exact');
      const expected = 0.0046;
      assert.ok(Math.abs(extra.dollars! - expected) < 1e-12, `expired context cost was ${extra.dollars}`);
      assert.equal(record.cacheExpiry.facts.counts['5m'], 1);
      assert.equal(record.cacheExpiry.facts.returns[0].previousInputSide, 40_000);
      assert.equal(record.cacheExpiry.facts.returns[0].timestamp, record.cacheExpiry.carry?.timestamp);
      assert.equal(record.cacheExpiry.carry?.requestKey, 'claude:return');
    }
    assert.equal(loaded.cacheExpiry?.carry?.inputTokens, 40_000);
    assert.equal(loaded.lifetimeBuckets?.find((bucket) => !bucket.usageOrigin)?.usage.cacheWrite5m, 70_000);
    if (childTranscript) {
      const state = loaded.parserState as ClaudeUsageReducerState;
      assert.equal(state.requestEvents?.['claude:two-pass'].contextTokens, 40_000);
    }
    assert.deepEqual(resumed.record.cacheExpiry, whole.cacheExpiry);
  }
});

test('Project spend compaction figures use final executor context across checkpoint restoration', () => {
  const [prompt, , boundary, summary] = claudeCompactionTranscript(COMPACTION_ROW, { gapMs: 60_000 });
  const [before] = advisorResponseRecords({
    id: 'before-compaction',
    iterations: [
      advisorIteration({ cache_read_input_tokens: 30_000 }),
      advisorIteration({ cache_read_input_tokens: 40_000 }),
      advisorIteration({ type: 'advisor_message', model: ADVISOR_MODEL, input_tokens: 90_000 }),
    ],
    blocks: 1,
  });
  const [after] = advisorResponseRecords({
    id: 'after-compaction',
    iterations: [
      advisorIteration({ cache_read_input_tokens: 5_000 }),
      advisorIteration({ cache_read_input_tokens: 6_000 }),
      advisorIteration({ type: 'advisor_message', model: ADVISOR_MODEL, input_tokens: 90_000 }),
    ],
    blocks: 1,
  });
  const prefix = [prompt, { ...before, timestamp: '2026-09-20T10:00:01.000Z' }, boundary, summary];
  const suffix = { ...after, timestamp: '2026-09-20T10:01:02.000Z' };
  const { file, record: first } = indexCompactionSession(prefix);
  const storage = dir();
  saveSpendLedger(storage, 'w', [first]);
  const [loaded] = loadSpendLedger(storage, 'w').files;
  assert.ok(loaded);
  fs.appendFileSync(file, JSON.stringify(suffix) + '\n');
  const resumed = indexSpendFile(loaded, file, 'w', createClaudeUsageLineReducer, 2, {
    maxMilliseconds: Number.POSITIVE_INFINITY,
  });
  assert.equal(resumed.rebuilt, false);
  const whole = indexCompactionSession([...prefix, suffix]).record;
  for (const record of [whole, resumed.record]) {
    const [fact] = record.cacheExpiry!.compactions;
    assert.equal(fact.contextBefore, 40_000);
    assert.equal(fact.contextAfter, 6_000);
    assert.equal(fact.requestsAfter, 1);
    assert.equal(fact.firstRequestAfter?.usage.cacheRead, 11_000);
    assert.equal(record.cacheExpiry?.carry?.requestKey, 'claude:after-compaction');
  }
  assert.equal(loaded.cacheExpiry?.compactions[0].contextBefore, 40_000);
  assert.equal(loaded.cacheExpiry?.compactions[0].contextAfter, null);
  assert.deepEqual(resumed.record.cacheExpiry, whole.cacheExpiry);
});

test('a Claude compaction reaches the session total whichever of its summary and boundary comes first', () => {
  for (const summaryFirst of [false, true]) {
    const { projection, estimates } = indexCompactionSession(
      claudeCompactionTranscript(COMPACTION_ROW, { summaryFirst }),
    );
    const name = summaryFirst ? 'summary first' : 'boundary first';
    assert.equal(
      estimates.reduce((sum, { bucket }) => sum + bucket.requests, 0),
      1,
      name,
    );
    assert.equal(estimates[0].bucket.usage.output, COMPACTION_OUTPUT, name);
    assert.match(projection.stats[0]?.detail ?? '', /for 1 compaction\./, name);
  }
});

test('a boundary that no summary claims lends its sizes to no later compaction', () => {
  const lines = claudeCompactionTranscript(COMPACTION_ROW, { rounds: 2, summaryFirst: true });
  const answerAt = Date.parse((lines[1] as { timestamp: string }).timestamp);
  const orphan = {
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'orphan',
    timestamp: new Date(answerAt + 5_000).toISOString(),
    compactMetadata: { trigger: 'auto', preTokens: 170_000, postTokens: 99_999 },
  };
  const { estimates } = indexCompactionSession([...lines.slice(0, 2), orphan, ...lines.slice(2)]);
  assert.deepEqual(
    estimates.map(({ bucket }) => [bucket.requests, bucket.usage.output]),
    [[2, COMPACTION_OUTPUT * 2]],
    'each compaction is priced with its own summary size',
  );
});

test('a compaction card and the session total price the same compaction the same way', () => {
  const cases: Array<[string, ClaudeCompactionTranscriptOptions]> = [
    ['the request before it has no clock', { untimedAnswers: true, gapMs: 10 * 60_000 }],
    [
      'its request started inside the lifetime and finished after it',
      { gapMs: 5 * 60_000 + 30_000, durationMs: 60_000 },
    ],
  ];
  for (const [name, options] of cases) {
    const { file, projection } = indexCompactionSession(claudeCompactionTranscript(COMPACTION_ROW, options));
    const [compacted] = readSession(file, 's').compactions;
    const cost = toCompactionCard(compacted).chips.find((chip) => chip.metric === 'cost');
    assert.match(cost?.detail ?? '', /cached input reads, .*because the session was still cached\./, name);
    assert.ok(
      (projection.stats[0]?.detail ?? '').includes(`Includes an estimated ${cost?.label} for 1 compaction.`),
      `${name}: the total says ${projection.stats[0]?.detail}`,
    );
  }
});

const COLD_ROW = COMPACTION_SAMPLES.find((row) => row.name === '386c0253 cold')!;

test('a zero read after five minutes preserves a cold Claude compaction prefix across main cache lifetimes', () => {
  for (const lifetime of ['5m', '1h'] as const) {
    for (const passes of [1, 2]) {
      for (const [minutes, read] of [
        [4, 0],
        [5, 0],
        [6, 0],
        [6, 18825],
      ] as const) {
        const lines = claudeCompactionTranscript({ ...COLD_ROW, lifetime });
        const { file, record } = indexCompactionSession(lines);
        const folder = dir();
        saveSpendLedger(folder, 'w', [record]);
        const [restored] = loadSpendLedger(folder, 'w').files;
        const lastAt = Math.max(...lines.map((line) => Date.parse((line as { timestamp: string }).timestamp)));
        lines.push({
          type: 'assistant',
          uuid: 'following-response',
          timestamp: new Date(lastAt + minutes * 60_000).toISOString(),
          message: {
            id: 'following-response',
            model: COLD_ROW.model,
            content: [{ type: 'text', text: 'Complete.' }],
            usage: {
              input_tokens: 2000 + (passes === 2 ? 2 : 0),
              cache_read_input_tokens: read + (passes === 2 ? 18825 : 0),
              output_tokens: 30 + (passes === 2 ? 4 : 0),
              ...(passes === 2
                ? {
                    iterations: [
                      advisorIteration({ input_tokens: 2000, cache_read_input_tokens: read, output_tokens: 30 }),
                      advisorIteration({ input_tokens: 2, cache_read_input_tokens: 18825, output_tokens: 4 }),
                    ],
                  }
                : {}),
            },
          },
        });
        fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
        const reducer: UsageReducerFactory = (state) =>
          createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined);
        const resumed = indexSpendFile(restored, file, 'w', reducer, 2, { maxMilliseconds: Infinity }).record;
        const whole = indexSpendFile(undefined, file, 'w', reducer, 2, { maxMilliseconds: Infinity }).record;
        assert.deepEqual(resumed.lifetimeBuckets, whole.lifetimeBuckets);
        const [compaction] = readSession(file, 's').compactions;
        const expected = read > 0 ? read : minutes < 5 ? 0 : null;
        assert.equal(
          compaction.postCompactionCacheRead,
          expected,
          `${lifetime}, ${passes} passes, ${minutes} minutes, ${read} read`,
        );
        const estimate = resumed.lifetimeBuckets!.find((bucket) => bucket.compactionEstimate)!;
        const prefix = expected ?? COLD_ROW.firstRead!;
        assert.equal(estimate.usage.cacheWrite1h + estimate.usage.cacheWrite5m, prefix);
        assert.equal(estimate.usage.input, previousContextOf(COLD_ROW) + CLAUDE_COMPACTION_INSTRUCTION_TOKENS - prefix);
        assert.equal(
          toCompactionCard(compaction).chips.find((chip) => chip.metric === 'cost')?.label,
          `$${publicProjectSpendPrice(estimate)!.dollars.toFixed(2)}`,
        );
      }
    }
  }
});

test('a cold Claude compaction reaches the session total as a write of the shared prefix and uncached input', () => {
  const { file, projection, estimates } = indexCompactionSession(claudeCompactionTranscript(COLD_ROW));
  assert.equal(estimates.length, 1);
  const { usage } = estimates[0].bucket;
  assert.deepEqual(
    [usage.input, usage.cacheRead, usage.cacheWrite5m, usage.cacheWrite1h],
    [
      previousContextOf(COLD_ROW) + CLAUDE_COMPACTION_INSTRUCTION_TOKENS - COLD_ROW.firstRead!,
      0,
      0,
      COLD_ROW.firstRead,
    ],
  );
  const cost = toCompactionCard(readSession(file, 's').compactions[0]).chips.find((chip) => chip.metric === 'cost');
  assert.match(
    cost?.detail ?? '',
    /Estimated as 10k of 1-hour cache writes and 222k of uncached input, because the cache had expired and the context was sent again without it\./,
  );
  assert.doesNotMatch(cost?.detail ?? '', /cached input reads/);
  assert.ok((projection.stats[0]?.detail ?? '').includes(`Includes an estimated ${cost?.label} for 1 compaction.`));
});

// A cold compaction transcript whose first request sits outside a 64 KB read of its tail.
function coldCompactionPastTheWindow(options: ClaudeCompactionTranscriptOptions = {}): object[] {
  const lines = claudeCompactionTranscript(COLD_ROW, options);
  const filler = {
    type: 'system',
    subtype: 'informational',
    timestamp: new Date(Date.UTC(2026, 8, 20, 9, 59, 0)).toISOString(),
    content: 'x'.repeat(256 * 1024),
    ...(options.sidechain ? { isSidechain: true } : {}),
  };
  return [...lines.slice(0, 2), filler, ...lines.slice(2)];
}

const WINDOW_BYTES = 64 * 1024;

// Asserts that one compaction card read from the tail prices what the session total prices.
function assertCardMatchesTotal(name: string, compactions: readonly Compaction[], totalDetail: string) {
  assert.equal(compactions.length, 1, name);
  const cost = toCompactionCard(compactions[0]).chips.find((chip) => chip.metric === 'cost');
  assert.match(cost?.detail ?? '', /10k of 1-hour cache writes/, name);
  assert.ok(
    totalDetail.includes(`Includes an estimated ${cost?.label} for 1 compaction.`),
    `${name}: the card says ${cost?.label} and the total says ${totalDetail}`,
  );
}

test('a compaction card on a transcript larger than its read window prices the first request the total prices', async () => {
  const { file, projection } = indexCompactionSession(coldCompactionPastTheWindow());
  const totalDetail = projection.stats[0]?.detail ?? '';
  const tailBytes = WINDOW_BYTES;
  const page = await readClaudeHistoryPageAsync(file, 's', null, { chunkBytes: WINDOW_BYTES, targetTurns: 1 });
  assert.ok(page.page && page.page.ownedRange.start > 0, 'the page does not reach the first request');
  const cards = [
    ['the tail read', readSession(file, 's', { tailBytes }).compactions],
    ['the incremental read', readClaudeSessionIncremental(file, 's', undefined, { tailBytes }).read?.compactions ?? []],
    [
      'the async incremental read',
      (await readClaudeSessionIncrementalAsync(file, 's', undefined, { tailBytes })).read?.compactions ?? [],
    ],
    ['the history page', page.page?.compactions ?? []],
    [
      'the sync history page',
      readClaudeHistoryPage(file, 's', null, { chunkBytes: WINDOW_BYTES, targetTurns: 1 }).page?.compactions ?? [],
    ],
  ] as const;
  for (const [name, compactions] of cards) {
    assertCardMatchesTotal(name, compactions, totalDetail);
  }
});

test('a child transcript compaction card past its read window prices the first request its share prices', () => {
  const parent = claudeCompactionTranscript(COMPACTION_ROW).slice(0, 2);
  const { childFile, projection } = indexCompactionSession(parent, coldCompactionPastTheWindow({ sidechain: true }));
  const compactions = readSession(childFile, 's', { tailBytes: WINDOW_BYTES, childTranscript: true }).compactions;
  assert.ok(compactions[0]?.previousRequest, 'the child compaction has a request before it');
  assertCardMatchesTotal('the child read', compactions, projection.stats[0]?.detail ?? '');
});

test('a transcript is read from its head once until the file is replaced', () => {
  const { file } = indexCompactionSession(coldCompactionPastTheWindow());
  const tailBytes = WINDOW_BYTES;
  const firstRead = (read: SessionRead | null) => read?.compactions[0]?.firstRequestCachedTokens;
  const first = readClaudeSessionIncremental(file, 's', undefined, { tailBytes });
  assert.equal(firstRead(first.read), COLD_ROW.firstRead);
  // The same file with a different first request, the same size and the same identity.
  const text = fs.readFileSync(file, 'utf8');
  const changed = text.replace(
    `"cache_read_input_tokens":${COLD_ROW.firstRead}`,
    `"cache_read_input_tokens":${COLD_ROW.firstRead! + 1}`,
  );
  assert.notEqual(changed, text);
  assert.equal(changed.length, text.length);
  const fd = fs.openSync(file, 'r+');
  try {
    fs.writeSync(fd, changed, 0, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  const refreshed = readClaudeSessionIncremental(file, 's', first.checkpoint ?? undefined, { tailBytes });
  assert.equal(firstRead(refreshed.read), COLD_ROW.firstRead, 'a refresh reads the head again');
  // A new file in its place has a new identity.
  const replacement = `${file}.next`;
  fs.writeFileSync(replacement, changed);
  fs.renameSync(replacement, file);
  const replaced = readClaudeSessionIncremental(file, 's', refreshed.checkpoint ?? undefined, { tailBytes });
  assert.equal(firstRead(replaced.read), COLD_ROW.firstRead! + 1, 'a replaced file is read from its head again');
});

test('every Claude compaction counts in the lifetime total past the retained compaction window', () => {
  const rounds = RETAINED_COMPACTIONS + 2;
  const { record, projection } = indexCompactionSession(claudeCompactionTranscript(COMPACTION_ROW, { rounds }));
  assert.equal(record.compactionCount, rounds);
  assert.equal(estimatedRequests(record.lifetimeBuckets ?? []), rounds);
  assert.ok((projection.stats[0]?.detail ?? '').includes(`for ${rounds} compactions.`));
});

test('project cost windows leave a Claude compaction estimate out', () => {
  const { record } = indexCompactionSession(claudeCompactionTranscript(COMPACTION_ROW));
  assert.equal(estimatedRequests(record.lifetimeBuckets ?? []), 1);
  assert.equal(estimatedRequests(record.buckets), 0);
  assert.equal(
    record.buckets.reduce((sum, bucket) => sum + bucket.requests, 0),
    1,
    'the recorded answer stays',
  );
  const now = Date.UTC(2026, 8, 20, 11);
  const measured = event(now - 60_000, { reportedCost: 5 });
  const estimate = event(now - 45_000, { compactionEstimate: true, reportedCost: 7 });
  const refinement = event(estimate.timestamp, {
    compactionEstimate: true,
    reportedCost: -7,
    usage: { ...emptyUsage(), requests: -1 },
  });
  for (const events of [
    [measured, estimate],
    [measured, estimate, refinement, { ...estimate, reportedCost: 3 }],
  ]) {
    const source = rollingEvents(events, now);
    assert.deepEqual(
      viewAt(source, now).windows.map(({ dollars }) => dollars),
      [5, 5, 5],
    );
    assert.equal(viewAt(source, now).windows[0].status, 'exact');
  }
});

test('a missing Claude clock stays in lifetime beside a timed charge', () => {
  const now = Date.UTC(2026, 0, 15, 12);
  const source = path.join(dir(), 'untimed.jsonl');
  const { timestamp: _timestamp, ...undated } = haikuAnswer('undated', now, false);
  const dated = haikuAnswer('dated', now, false);
  const record = createSpendLineScan(source, 'w', createClaudeUsageLineReducer(), () => now);
  const lines = [undated, dated].map((row) => JSON.stringify(row) + '\n');
  let size = 0;
  for (const line of lines) record.pushLine(line.trimEnd(), (size += Buffer.byteLength(line)));
  const finished = record.finish({ size, mtimeMs: now, sourceIdentity: 'untimed' });
  const view = prepareProjectSpendView([finished], publicProjectSpendPrice, { now });
  assert.equal(view.windows[0].pricedRequests, 1);
  assert.equal(view.windows[0].status, 'exact');
  assert.equal(spendRecordTotal(finished).requests, 2);
  assert.deepEqual(finished.rolling!.uncertain, []);
});

test('a child transcript compaction estimate counts as delegated work', () => {
  const parent = claudeCompactionTranscript(COMPACTION_ROW).slice(0, 2);
  const child = claudeCompactionTranscript(COMPACTION_ROW, { sidechain: true });
  const { estimates } = indexCompactionSession(parent, child);
  assert.deepEqual(
    estimates.map(({ role, bucket }) => [role, bucket.requests]),
    [['delegated', 1]],
  );
});

// A subagent's row figure and cost detail beside its part of the session total, for one child
// transcript under a parent that answered once.
function subagentCompactionParity(child: readonly object[]) {
  const parent = claudeCompactionTranscript(COMPACTION_ROW).slice(0, 2);
  const { parts, childFile } = indexCompactionSession(parent, child);
  const delegated = parts.filter(({ role }) => role === 'delegated');
  const share = (estimated: boolean) =>
    sessionCostProjection(
      delegated
        .filter(({ bucket }) => Boolean(bucket.compactionEstimate) === estimated)
        .map(({ bucket, role, scopeId }) => ({ ...bucket, role, scopeId })),
    ).total.dollars ?? 0;
  const spend = readClaudeAgentSpend(childFile);
  const own = turn({ usage: emptyUsage(), usageParts: [], agents: [] });
  const withChild = { ...own, agents: [subagent({ model: COMPACTION_ROW.model, spend: spend.models })] };
  return {
    requests: share(false),
    estimate: share(true),
    estimated: estimatedRequests(delegated.map(({ bucket }) => bucket)),
    figure: (turnCost(withChild).dollars ?? 0) - (turnCost(own).dollars ?? 0),
    detail: costDetail(withChild),
  };
}

// One recorded Claude request outside the compaction fixture's model.
const haikuAnswer = (id: string, at: number, sidechain: boolean) => ({
  type: 'assistant',
  uuid: id,
  timestamp: new Date(at).toISOString(),
  ...(sidechain ? { isSidechain: true } : {}),
  message: {
    id,
    model: 'claude-haiku-4-5',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'ok' }],
    usage: { input_tokens: 3_000, output_tokens: 100 },
  },
});

test('a subagent that compacted costs the same on its row as in the delegated share', () => {
  const cases: Array<[string, readonly object[], number]> = [
    ['one warm compaction', claudeCompactionTranscript(COMPACTION_ROW, { sidechain: true }), 1],
    ['two compactions', claudeCompactionTranscript(COMPACTION_ROW, { sidechain: true, rounds: 2 }), 2],
    [
      'the summary before its boundary',
      claudeCompactionTranscript(COMPACTION_ROW, { sidechain: true, summaryFirst: true }),
      1,
    ],
    ['a cold compaction', claudeCompactionTranscript(COMPACTION_ROW, { sidechain: true, gapMs: 6 * 60_000 }), 1],
  ];
  for (const [name, child, count] of cases) {
    const { requests, estimate, estimated, figure, detail } = subagentCompactionParity(child);
    assert.equal(estimated, count, `${name}: the delegated share holds each compaction`);
    assert.ok(requests > 0 && estimate > 0, `${name}: the delegated share holds the answers and the estimates`);
    assert.ok(
      Math.abs(figure - (requests + estimate)) < 1e-9,
      `${name}: subagent ${figure} against delegated ${requests + estimate}`,
    );
    const words = ` for ${count} compaction${count === 1 ? '' : 's'}.`;
    assert.ok(
      detail.some((line) => /Includes an estimated \$[\d.]+ for/.test(line) && line.includes(words)),
      `${name}: the subagent figure says ${detail.join(' | ')}`,
    );
  }
});

test('a subagent compaction with no request before it costs nothing on its row or in the total', () => {
  const [prompt, answer, boundary, summary] = claudeCompactionTranscript(COMPACTION_ROW, { sidechain: true });
  const { requests, estimate, estimated, figure, detail } = subagentCompactionParity([
    prompt,
    boundary,
    summary,
    answer,
  ]);
  assert.equal(estimated, 0, 'the delegated share holds no estimate');
  assert.equal(estimate, 0);
  assert.ok(requests > 0 && Math.abs(figure - requests) < 1e-9, `subagent ${figure} against delegated ${requests}`);
  assert.ok(
    !detail.some((line) => /Includes an estimated/.test(line)),
    `the subagent figure says ${detail.join(' | ')}`,
  );
});

test('a subagent compaction note names the model that ran it', () => {
  const child = claudeCompactionTranscript(COMPACTION_ROW, { sidechain: true });
  const last = Date.parse((child.at(-1) as { timestamp: string }).timestamp);
  const { detail } = subagentCompactionParity([...child, haikuAnswer('haiku-1', last + 1_000, true)]);
  const note = detail.find((line) => /Includes an estimated \$[\d.]+ for 1 compaction\./.test(line));
  assert.ok(note, `the subagent figure says ${detail.join(' | ')}`);
  assert.match(note, /^[^:]*· [^:]*opus[^:]*: Includes/i, `the note names ${note}`);
  assert.ok(
    detail.some((line) => /· .*haiku/i.test(line)),
    `the Haiku request has its own block: ${detail.join(' | ')}`,
  );
});

test('a dispatched session sizes a compaction from its main request, not an inline subagent request', () => {
  const lines = claudeCompactionTranscript(COMPACTION_ROW);
  const answerAt = Date.parse((lines[1] as { timestamp: string }).timestamp);
  const withSidechain = [...lines.slice(0, 2), haikuAnswer('side-1', answerAt + 5_000, true), ...lines.slice(2)];
  const { file, estimates } = indexCompactionSession(withSidechain);
  assert.equal(estimates.length, 1);
  const own = estimates[0].bucket;
  const dispatched = readClaudeAgentSpend(file, [], false)
    .models.flatMap((model) => model.usageParts ?? [])
    .filter((part) => part.compactionEstimate);
  assert.deepEqual(
    dispatched.map((part) => [
      part.model,
      part.usage.input,
      part.usage.cacheRead,
      part.usage.cacheWrite5m,
      part.usage.output,
    ]),
    [[own.model, own.usage.input, own.usage.cacheRead, own.usage.cacheWrite5m, own.usage.output]],
  );
});

test('a spend record saved between the halves of a compaction keeps its estimate', () => {
  for (const summaryFirst of [false, true]) {
    const name = summaryFirst ? 'summary first' : 'boundary first';
    const lines = claudeCompactionTranscript(COMPACTION_ROW, { summaryFirst });
    const folder = dir();
    const file = path.join(folder, 'source.jsonl');
    fs.writeFileSync(
      file,
      lines
        .slice(0, 3)
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    const first = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record;
    const storage = dir();
    saveSpendLedger(storage, 'w', [first]);
    const [loaded] = loadSpendLedger(storage, 'w').files;
    assert.ok(loaded, `${name}: the saved record reads back`);
    const state = loaded.parserState as ClaudeUsageReducerState;
    assert.ok(summaryFirst ? state.unsizedCompaction : state.pendingCompactionSize, `${name}: the first half survives`);
    assert.equal(
      state.firstRequestCachedTokens,
      COMPACTION_ROW.previousRead + COMPACTION_ROW.previousWrite,
      `${name}: the first request survives`,
    );
    assert.deepEqual(
      [state.lastRequest?.cacheRead, state.lastRequest?.cacheWrite],
      [COMPACTION_ROW.previousRead, COMPACTION_ROW.previousWrite],
      `${name}: the cache split of the request before it survives`,
    );
    if (summaryFirst) {
      assert.equal(state.unsizedCompaction?.summaryChars, COMPACTION_ROW.summaryChars, name);
    }
    fs.appendFileSync(file, JSON.stringify(lines[3]) + '\n');
    const resumed = indexSpendFile(loaded, file, 'w', createClaudeUsageLineReducer, 2).record;
    assert.equal(estimatedRequests(resumed.lifetimeBuckets ?? []), 1, name);
    const whole = indexCompactionSession(lines).record;
    const estimate = (record: typeof whole) =>
      (record.lifetimeBuckets ?? []).find((bucket) => bucket.compactionEstimate);
    assert.deepEqual(
      estimate(resumed),
      estimate(whole),
      `${name}: the resumed estimate matches a read of the whole file`,
    );
  }
});

test('a session with no compaction reports a zero count, not a missing one', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const prompt = JSON.stringify({
    type: 'user',
    timestamp: '2026-08-31T10:00:00.000Z',
    message: { role: 'user', content: 'first' },
  });
  fs.writeFileSync(file, `${prompt}\n`);
  const indexed = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record;
  assert.equal(indexed.compactionCount, 0);
  assert.notEqual(indexed.compactionCount, null);
  assert.notEqual(indexed.compactionCount, undefined);
  assert.equal(indexed.newestTurnStartedAt, stamp('2026-08-31T10:00:00.000Z'));
  assert.deepEqual(indexed.outcome, {
    finished: false,
    error: false,
    interrupted: false,
    startedAt: stamp('2026-08-31T10:00:00.000Z'),
    endedAt: stamp('2026-08-31T10:00:00.000Z'),
  });
});

test('indexing notices a change when only the compaction count or turn span moves', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, 'first\n');
  let compactions = 0;
  const spanningReducer: UsageReducerFactory<ClaudeUsageReducerState> = () => ({
    parserKind: 'claude',
    pushLine: () => [],
    snapshot: () => ({
      seenRequestKeys: [],
      closedTurns: 1,
      openTurn: false,
      openTurnAnswered: false,
      compactionCount: 0,
      recentCompactions: [],
      visibleTurns: 0,
      firstTurnAt: null,
      currentTurnStartedAt: null,
      currentTurnEndedAt: null,
      currentTurnOutcome: null,
    }),
    turnCount: () => 1,
    compactionCount: () => compactions,
    firstTurnAt: () => stamp('2026-08-31T09:00:00'),
    lastTurnAt: () => stamp('2026-08-31T09:00:00'),
  });
  const first = indexSpendFile(undefined, file, 'w', spanningReducer, 1);
  assert.equal(first.record.compactionCount, 0);
  fs.appendFileSync(file, 'second\n');
  compactions = 1;
  const second = indexSpendFile(first.record, file, 'w', spanningReducer, 2);
  assert.equal(second.record.compactionCount, 1);
  assert.equal(second.totalsChanged, true, 'a moved compaction count alone must mark the record changed');
});

test('a source rebuilds when it is offered to a different reducer kind', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(file, '');
  const claude = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  const codex = indexSpendFile(claude, file, 'w', createCodexUsageLineReducer, 2);
  assert.equal(claude.parserKind, 'claude');
  assert.equal(codex.rebuilt, true);
  assert.equal(codex.record.parserKind, 'codex');
});

test('indexing does not change a known cost into a partial amount', () => {
  const buckets: ProjectUsageBucket[] = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const view = prepareProjectSpendView(
    [
      {
        file: 'a',
        workspace: 'w',
        size: 1,
        mtimeMs: 1,
        offset: 0,
        trailing: '',
        buckets,
        rolling: fixtureHours([{ last: stamp('2026-08-31T10:00:00'), bucket: buckets[0] }]),
        indexedAt: stamp('2026-08-31T11:00:00'),
      },
    ],
    () => ({
      dollars: 0.004,
      source: 'Configured rate',
      effectiveDate: '2026-08-01',
      estimated: true,
      provenance: 'configured',
    }),
    { now: stamp('2026-08-31T12:00:00'), indexing: true },
  );
  assert.equal(view.windows[0].display, '<$0.01');
  assert.equal(view.windows[0].status, 'exact');
  assert.equal(view.indexing, true);
  assert.equal(view.earliestRecord, '2026-08-31');
  assert.equal(view.rateSources[0].source, 'Configured rate');
  assert.equal(view.rateSources[0].provenance, 'configured');
  assert.equal(formatProjectCost(0), '$0.00');
  assert.equal(formatProjectCost(4.82), '$4.82');
  assert.equal(formatProjectCost(1234), '$1,234');
});

test('a Claude Sonnet 5.5 bucket is priced from its stored usage, cache writes included', () => {
  const [bucket] = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'claude',
      provider: null,
      model: 'claude-sonnet-5-5',
      billingClass: 'unknown',
      usage: {
        ...usage(),
        input: 1_000_000,
        cacheRead: 1_000_000,
        cacheWrite5m: 1_000_000,
        cacheWrite1h: 1_000_000,
        output: 1_000_000,
      },
    }),
  ]);
  assert.equal(bucket.reportedCost, null);
  assert.equal(publicProjectSpendPrice(bucket)?.dollars, 2 + 0.1 + 2.5 + 4 + 10);
});

test('Claude uses its public price without a billing route and accepts a configured override', () => {
  const [bucket] = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'claude',
      provider: null,
      model: 'claude-sonnet-5',
      billingClass: 'unknown',
      usage: { ...usage(), input: 1_000_000, output: 0 },
    }),
  ]);
  assert.equal(publicProjectSpendPrice(bucket)?.dollars, 2);
  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets: [bucket], indexedAt: 1 }],
    publicProjectSpendPrice,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.equal(view.categories[0].windows[1].display, '$2.00');
  const configured = publicProjectSpendPrice(bucket, [
    {
      model: 'claude-sonnet-5',
      input: 7,
      output: 9,
      source: 'Workspace agreement',
      effectiveDate: '2026-08-01',
    },
  ]);
  assert.deepEqual(configured, {
    dollars: 7,
    source: 'Workspace agreement',
    effectiveDate: '2026-08-01',
    estimated: true,
    provenance: 'configured',
  });
});

test('Project cost prices retained bands at a synthetic model threshold', () => {
  const definition: ModelDefinition = {
    pattern: /^synthetic-model$/,
    cachePolicy: { kind: 'unknown', sources: ['https://example.com/synthetic-model'] },
    rate: { input: 2, output: 10 },
    providers: ['openai'],
    window: 1_000_000,
    longContext: { threshold: 500_000, inputMultiplier: 2, outputMultiplier: 1.5 },
  };
  const definitions = [definition, ...MODEL_DEFINITIONS];
  const lookup = vi.spyOn(MODEL_DEFINITIONS, 'find').mockImplementation((predicate) => definitions.find(predicate));
  try {
    const buckets = aggregateUsageEvents(
      [300_000, 300_000, 600_000].map((input, index) =>
        event(stamp(`2026-10-01T1${index}:00:00`), {
          agent: 'codex',
          provider: 'openai',
          model: 'synthetic-model',
          usage: { ...usage(), input, output: 0 },
        }),
      ),
    );
    assert.equal(buckets.length, 2);
    assert.equal(buckets.find((bucket) => bucket.contextBand === 'short')?.requests, 2);
    assert.equal(publicProjectSpendPrice(buckets.find((bucket) => bucket.contextBand === 'short')!)?.dollars, 1.2);
    assert.equal(publicProjectSpendPrice(buckets.find((bucket) => bucket.contextBand === 'long')!)?.dollars, 2.4);
  } finally {
    lookup.mockRestore();
  }
});

test('configured Claude Bedrock rates match recorded regional evidence', () => {
  const [bucket] = aggregateUsageEvents([
    event(stamp('2026-10-01T10:00:00'), {
      provider: null,
      model: 'claude-opus-5-5',
      inferenceClass: 'bedrock-regional',
      usage: { ...usage(), input: 1_000_000, output: 0 },
    }),
  ]);
  const configured = {
    model: 'claude-opus-5-5',
    inferenceClass: 'bedrock-regional' as const,
    input: 7,
    output: 9,
    source: 'Workspace agreement',
    effectiveDate: '2026-08-01',
  };
  assert.equal(publicProjectSpendPrice(bucket, [configured])?.dollars, 7);
  assert.equal(publicProjectSpendPrice({ ...bucket, inferenceClass: null }, [configured])?.dollars, 4);
  assert.equal(publicProjectSpendPrice(bucket)?.dollars, 4.4);
});

test('Bedrock rate bands stay with each request before daily aggregation', () => {
  const buckets = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'codex',
      provider: 'amazon-bedrock',
      model: 'openai.gpt-5.6-sol',
      usage: { ...usage(), input: 150_000, output: 0 },
    }),
    event(stamp('2026-08-31T11:00:00'), {
      agent: 'codex',
      provider: 'amazon-bedrock',
      model: 'openai.gpt-5.6-sol',
      usage: { ...usage(), input: 150_000, output: 0 },
    }),
  ]);
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].contextBand, 'short');
  assert.equal(
    publicProjectSpendPrice(buckets[0])?.dollars,
    1.32,
    'two short requests were priced as one long request',
  );
});

test('GPT-6.1 Sol and Terra rebuild saved unpriced requests without treating two short requests as long', () => {
  for (const [model, expected] of [
    ['gpt-6.1-terra', 0.8],
    ['openai.gpt-6.1-terra', 0.88],
    ['us.openai.gpt-6.1-terra', 0.88],
    ['global.openai.gpt-6.1-terra', 0.8],
    ['openai.gpt-6.1-sol', 1.76],
    ['us.openai.gpt-6.1-sol', 1.76],
    ['global.openai.gpt-6.1-sol', 1.6],
  ] as const) {
    const folder = dir();
    const file = path.join(folder, 'bedrock-sol.jsonl');
    // Codex records of shared generation 65 predate Terra Bedrock pricing.
    const codexReducer: UsageReducerFactory = () => ({
      ...reducer(undefined),
      parserKind: 'codex',
      snapshot: () => emptyCodexUsageReducerState(),
    });
    const events = [100_000, 100_000, 150_000].map((input, index) =>
      event(stamp(`2026-10-01T1${index}:00:00`), {
        agent: 'codex',
        provider: model === 'gpt-6.1-terra' ? 'openai' : 'amazon-bedrock',
        model,
        serviceTier: 'default',
        usage: {
          ...usage(),
          input,
          cacheWrite30m: 20_000,
          cacheRead: index === 2 ? 150_000 : 100_000,
          output: 10_000,
        },
      }),
    );
    fs.writeFileSync(file, events.map((request) => JSON.stringify(request)).join('\n') + '\n');
    const current = indexSpendFile(undefined, file, 'w', codexReducer, 1).record;
    const unbanded = {
      ...current.buckets[0],
      contextBand: null,
      requests: 3,
      input: 350_000,
      cacheWrite30m: 60_000,
      cacheRead: 350_000,
      output: 30_000,
    };
    assert.equal(publicProjectSpendPrice(unbanded), null);
    const storage = dir();
    saveSpendLedger(storage, 'w', [
      {
        ...current,
        parserGeneration: model.includes('gpt-6.1-terra') ? 65 : 27,
        buckets: [unbanded],
        lifetimeBuckets: [unbanded],
      },
    ]);
    const loaded = loadSpendLedger(storage, 'w').files[0];
    assert.ok(loaded);
    assert.equal(loaded.offset, loaded.size);
    const upgraded = indexSpendFile(loaded, file, 'w', codexReducer, 2);
    assert.equal(upgraded.rebuilt, true);
    assert.equal(upgraded.record.parserGeneration, PROJECT_SPEND_PARSER_GENERATIONS.codex);
    assert.equal(upgraded.record.buckets.find((bucket) => bucket.contextBand === 'short')?.requests, 2);
    assert.equal(upgraded.record.buckets.find((bucket) => bucket.contextBand === 'long')?.requests, 1);
    saveSpendLedger(storage, 'w', [upgraded.record]);
    const restored = loadSpendLedger(storage, 'w').files[0];
    const dollars = restored.buckets.reduce((sum, bucket) => sum + publicProjectSpendPrice(bucket)!.dollars, 0);
    assert.ok(Math.abs(dollars - expected) < 1e-12);
    assert.equal(indexSpendFile(restored, file, 'w', codexReducer, 3).rebuilt, false);
  }
});

test('direct OpenAI rate bands stay with each request before daily aggregation', () => {
  const buckets = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'codex',
      provider: 'openai',
      model: 'gpt-5.5',
      usage: { ...usage(), input: 150_000, output: 0 },
    }),
    event(stamp('2026-08-31T11:00:00'), {
      agent: 'codex',
      provider: 'openai',
      model: 'gpt-5.5',
      usage: { ...usage(), input: 150_000, output: 0 },
    }),
    event(stamp('2026-08-31T12:00:00'), {
      agent: 'codex',
      provider: 'openai',
      model: 'gpt-5.5',
      usage: { ...usage(), input: 272_001, output: 0 },
    }),
  ]);
  assert.equal(buckets.length, 2);
  const short = buckets.find((bucket) => bucket.contextBand === 'short');
  const long = buckets.find((bucket) => bucket.contextBand === 'long');
  assert.equal(short?.requests, 2);
  assert.ok(Math.abs(publicProjectSpendPrice(short!)!.dollars - 1.5) < 1e-12);
  assert.equal(long?.requests, 1);
  assert.ok(Math.abs(publicProjectSpendPrice(long!)!.dollars - 2.72001) < 1e-12);
});

test('Project cost includes Auto Review in an exact Codex total', () => {
  const buckets = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'codex',
      provider: 'openai',
      billingClass: 'subscription',
      model: 'gpt-5.6-sol',
      usage: { ...usage(), input: 100_000, output: 20_000 },
    }),
    event(stamp('2026-08-31T11:00:00'), {
      agent: 'codex',
      provider: 'openai',
      billingClass: 'subscription',
      model: 'codex-auto-review',
      usage: { ...usage(), input: 100_000, cacheWrite30m: 20_000, output: 20_000 },
    }),
  ]);
  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets, indexedAt: 1 }],
    publicProjectSpendPrice,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.equal(view.windows[1].display, '$1.35');
  assert.equal(view.windows[1].status, 'exact');
  assert.equal(view.categories.find((category) => category.id === 'codex')?.windows[1].unpricedRequests, 0);
  assert.deepEqual(view.rateSources.map((source) => source.source).sort(), [
    'OpenAI Codex rate card',
    'OpenAI list price',
  ]);
});

test('Project cost prices OpenAI default-tier usage at the standard public rate', () => {
  const [bucket] = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'codex',
      provider: 'openai',
      model: 'gpt-5.6-sol',
      serviceTier: 'default',
      usage: { ...usage(), input: 1_000_000, output: 0 },
    }),
  ]);
  assert.equal(
    publicProjectSpendPrice(bucket)?.dollars,
    8,
    "the default service tier still uses the request's long-context rate",
  );

  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets: [bucket], indexedAt: 1 }],
    publicProjectSpendPrice,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.equal(view.categories[0].windows[1].display, '$8.00');
  assert.equal(view.categories[0].windows[1].unpricedRequests, 0);
});

test('Project cost does not silently drop an unpublished OpenAI cache-write category', () => {
  const [bucket] = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'codex',
      provider: 'openai',
      model: 'gpt-5.5',
      usage: { ...usage(), input: 0, cacheWrite30m: 1, output: 0 },
    }),
  ]);
  assert.equal(publicProjectSpendPrice(bucket), null);
});

test('a configured input rate retains a published 30-minute cache-write multiplier', () => {
  const [bucket] = aggregateUsageEvents([
    event(stamp('2026-08-31T10:00:00'), {
      agent: 'codex',
      provider: 'amazon-bedrock',
      model: 'openai.gpt-5.6-sol',
      serviceTier: 'priority',
      usage: { ...usage(), input: 1_000, cacheWrite30m: 2_000, output: 500 },
    }),
  ]);
  const priced = publicProjectSpendPrice(bucket, [
    {
      model: 'openai.gpt-5.6-sol',
      provider: 'amazon-bedrock',
      serviceTier: 'priority',
      input: 7,
      output: 9,
      source: 'Workspace agreement',
      effectiveDate: '2026-08-01',
    },
  ]);
  assert.ok(Math.abs(priced!.dollars - 0.029) < 1e-12);
  assert.deepEqual(
    { ...priced, dollars: 0.029 },
    {
      dollars: 0.029,
      source: 'Workspace agreement',
      effectiveDate: '2026-08-01',
      estimated: true,
      provenance: 'configured',
    },
  );
});

// A configured rate without a service tier applies only to Standard usage.

test('a Standard configured rate leaves Fast on its public or explicit configured price', () => {
  const bucketAt = (serviceTier: string) =>
    aggregateUsageEvents([
      event(stamp('2026-08-31T10:00:00'), {
        provider: null,
        model: 'claude-opus-5-5',
        serviceTier,
        usage: { ...usage(), input: 1_000_000, output: 0 },
      }),
    ])[0];
  const configured = {
    model: 'claude-opus-5-5',
    input: 3,
    output: 15,
    source: 'Workspace agreement',
    effectiveDate: '2026-08-01',
  };
  assert.equal(publicProjectSpendPrice(bucketAt('standard'), [configured])?.dollars, 3);
  assert.equal(publicProjectSpendPrice(bucketAt('fast'), [configured])?.dollars, 8);
  assert.equal(publicProjectSpendPrice(bucketAt('fast'), [configured])?.provenance, 'public');
  assert.equal(publicProjectSpendPrice(bucketAt('fast'))?.dollars, 8, 'a fast turn takes the fast list rate');
  const fastConfigured = { ...configured, serviceTier: 'fast', input: 6 };
  assert.deepEqual(publicProjectSpendPrice(bucketAt('fast'), [fastConfigured]), {
    dollars: 6,
    source: 'Workspace agreement',
    effectiveDate: '2026-08-01',
    estimated: true,
    provenance: 'configured',
  });
});

test('a legacy multi-request long-context bucket stays unpriced without request bands', () => {
  const bucket: ProjectUsageBucket = {
    localDate: '2026-08-31',
    agent: 'codex',
    provider: 'openai',
    model: 'gpt-5.5',
    contextWindow: 1_050_000,
    contextBand: null,
    billingClass: 'subscription',
    inferenceClass: null,
    serviceTier: null,
    reportedCost: null,
    usage: { ...usage(), input: 300_000, output: 0 },
    requests: 2,
  };
  assert.equal(publicProjectSpendPrice(bucket), null);
  assert.deepEqual(
    publicProjectSpendPrice(bucket, [
      {
        model: 'gpt-5.5',
        provider: 'openai',
        input: 7,
        output: 9,
        source: 'Workspace agreement',
        effectiveDate: '2026-08-01',
      },
    ]),
    {
      dollars: 2.1,
      source: 'Workspace agreement',
      effectiveDate: '2026-08-01',
      estimated: true,
      provenance: 'configured',
    },
  );
  assert.deepEqual(publicProjectSpendPrice({ ...bucket, reportedCost: 0.42 }), {
    dollars: 0.42,
    source: 'Provider-reported cost',
    effectiveDate: null,
    estimated: false,
    provenance: 'reported',
  });
  assert.equal(
    publicProjectSpendPrice({
      ...bucket,
      usage: { ...bucket.usage, input: 100_000 },
    })?.dollars,
    0.5,
    'an aggregate below the threshold can only contain short requests',
  );
});

test('cold indexing continues within a byte budget without retaining earlier lines', () => {
  const folder = dir();
  const file = path.join(folder, 'large.jsonl');
  const lines = Array.from(
    { length: 800 },
    (_, index) => JSON.stringify(event(stamp('2026-08-31T10:00:00') + index)) + '\n',
  );
  fs.writeFileSync(file, lines.join(''));
  let result = indexSpendFile(undefined, file, 'w', reducer, { maxBytes: 512, maxMilliseconds: 1000 });
  assert.equal(result.complete, false);
  const targetSize = result.record.size;
  while (!result.complete) {
    result = indexSpendFile(result.record, file, 'w', reducer, { maxBytes: 512, maxMilliseconds: 1000 });
    assert.equal(result.record.size, targetSize);
  }
  assert.equal(result.record.buckets[0].requests, lines.length);
  assert.equal((result.record.parserState as ClaudeUsageReducerState).closedTurns, lines.length);
});

test('a slice whose deadline passes before its first read still reads forward', () => {
  const folder = dir();
  const file = path.join(folder, 'late.jsonl');
  const lines = Array.from(
    { length: 40 },
    (_, index) => JSON.stringify(event(stamp('2026-08-31T10:00:00') + index)) + '\n',
  );
  fs.writeFileSync(file, lines.join(''));
  // The clock sets the deadline on its first call and reads past it on every later call.
  const late = () => {
    let calls = 0;
    return { now: () => (calls++ === 0 ? 0 : 1_000), maxBytes: 512 };
  };
  let result = indexSpendFile(undefined, file, 'w', reducer, late());
  let reached = 0;
  for (let slice = 0; !result.complete && slice < lines.length * 4; slice++) {
    const position = result.record.scanOffset ?? result.record.offset;
    assert.ok(position > reached, `slice ${slice} stopped at byte ${position} without reading`);
    reached = position;
    result = indexSpendFile(result.record, file, 'w', reducer, late());
  }
  assert.equal(result.complete, true);
  assert.equal(result.record.buckets[0].requests, lines.length);
});

test('pricing overrides use the newest valid historical date in a stable order', () => {
  const [bucket] = aggregateUsageEvents([
    event(stamp('2026-06-15T10:00:00'), {
      agent: 'claude',
      provider: null,
      model: 'private-model',
      usage: { ...usage(), input: 1_000_000, output: 0 },
    }),
  ]);
  const overrides = [
    { model: 'private-model', input: 9, output: 9, source: 'Future', effectiveDate: '2026-07-01' },
    { model: 'private-model', input: 3, output: 3, source: 'January', effectiveDate: '2026-01-01' },
    { model: 'private-model', input: 5, output: 5, source: 'May', effectiveDate: '2026-05-01' },
  ];
  assert.equal(publicProjectSpendPrice(bucket, overrides)?.dollars, 5);
  assert.equal(publicProjectSpendPrice(bucket, [...overrides].reverse())?.source, 'May');
  const [older] = aggregateUsageEvents([
    event(stamp('2025-12-31T10:00:00'), { agent: 'claude', provider: null, model: 'private-model' }),
  ]);
  assert.equal(publicProjectSpendPrice(older, overrides), null, 'a future override priced history');
});

test('a window with only unpriced usage says that its cost is unknown', () => {
  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'), { billingClass: 'unknown' })]);
  const view = prepareProjectSpendView(
    [{ file: 'a', workspace: 'w', size: 1, mtimeMs: 1, offset: 1, trailing: '', buckets, indexedAt: 1 }],
    () => null,
    { now: stamp('2026-08-31T12:00:00') },
  );
  assert.equal(view.windows[0].dollars, null);
  assert.equal(view.windows[0].display, 'Cost unknown');
  assert.equal(view.windows[0].status, 'unknown');
  assert.equal(view.categories[0].windows[0].display, 'Cost unknown');
  assert.deepEqual(
    view.categories.map((category) => category.id),
    ['claude'],
  );
});

test('bounded scan progress is not reported as an incomplete source', () => {
  const buckets = aggregateUsageEvents([event(stamp('2026-08-31T10:00:00'))]);
  const file = {
    file: 'a',
    workspace: 'w',
    size: 2,
    mtimeMs: 1,
    offset: 1,
    trailing: 'partial',
    trailingBytes: Buffer.from('partial').toString('base64'),
    buckets,
    indexedAt: 1,
    complete: false,
  };
  const view = prepareProjectSpendView(
    [file],
    () => ({
      dollars: 1,
      source: 'Public rate',
      effectiveDate: null,
      estimated: true,
      provenance: 'public',
    }),
    { now: stamp('2026-08-31T12:00:00'), indexing: true },
  );
  assert.equal(view.windows[1].display, '$1.00');
  assert.equal(view.categories[0].windows[1].display, '$1.00');
});

test('a Bedrock session keeps its profile and its regional charge through a saved spend ledger', () => {
  const folder = dir();
  const file = path.join(folder, 'bedrock.jsonl');
  fs.copyFileSync(path.join(__dirname, '..', '..', 'test', 'fixtures', 'bedrock-tool-calls.jsonl'), file);
  const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
  const indexed = indexSpendFile(undefined, file, 'w', claude, 1).record;
  const storage = dir();
  saveSpendLedger(storage, 'w', [indexed]);
  const loaded = loadSpendLedger(storage, 'w').files[0];
  assert.ok(loaded, 'the saved ledger was rejected on load');
  assert.equal((loaded.parserState as ClaudeUsageReducerState).modelProfile, 'us.anthropic.claude-opus-5-5[1m]');
  assert.deepEqual(
    loaded.buckets.map((bucket) => [bucket.inferenceClass, bucket.requests]),
    [['bedrock-regional', 2]],
  );
  const dollars = publicProjectSpendPrice(loaded.buckets[0])?.dollars ?? Number.NaN;
  assert.ok(Math.abs(dollars - 0.1585482 * 1.1) < 1e-9, `priced at ${dollars}`);
});

test('an older build accepts a ledger with GovCloud spend, and this build restores the exact class', () => {
  const folder = dir();
  const file = path.join(folder, 'switched.jsonl');
  const session = fs.readFileSync(
    path.join(__dirname, '..', '..', 'test', 'fixtures', 'bedrock-tool-calls.jsonl'),
    'utf8',
  );
  // One session with a commercial profile and then a GovCloud one, so one day holds both classes of one model.
  const govcloud = session
    .replaceAll('us.anthropic.', 'us-gov.anthropic.')
    .replaceAll('msg_bdrk_', 'msg_bdrk_gov')
    .replaceAll('uid":"', 'uid":"gov');
  fs.writeFileSync(file, session + govcloud);
  const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
  const indexed = indexSpendFile(undefined, file, 'w', claude, 1).record;
  assert.deepEqual(indexed.buckets.map((bucket) => bucket.inferenceClass).sort(), [
    'bedrock-govcloud',
    'bedrock-regional',
  ]);
  const deleted = { ...indexed, file: path.join(folder, 'deleted.jsonl'), missingAt: 2 };
  const storage = dir();
  saveSpendLedger(storage, 'w', [indexed, deleted]);
  const text = fs.readFileSync(spendLedgerFile(storage, 'w'), 'utf8');
  // The classes that a build without the GovCloud class accepts. It rejects the ledger for any other.
  const older = new Set<unknown>([null, 'in-region', 'geo', 'global', 'bedrock-regional']);
  const classes: unknown[] = [];
  const parsed = JSON.parse(text, (key, value) => {
    if (key === 'inferenceClass') classes.push(value);
    return value;
  });
  assert.ok(classes.length >= 8, 'the ledger held too few classes to check');
  assert.deepEqual(
    classes.filter((value) => !older.has(value)),
    [],
  );
  // Without the restore step, the loader applies the other rules of that build, such as one bucket for one usage key.
  const read = parseSpendLedger(parsed, normalizeWorkspace('w'), spendParserCurrent, normalizeWorkspace);
  assert.equal(read?.files.length, 2, 'an older build rejects the ledger');
  const loaded = loadSpendLedger(storage, 'w').files;
  assert.equal(loaded.length, 2);
  for (const record of loaded)
    for (const field of ['buckets', 'lifetimeBuckets', 'rolling', 'cacheExpiry', 'parserState'] as const)
      assert.deepEqual(record[field], JSON.parse(JSON.stringify(indexed[field])), field);
});

test('a GovCloud cost saved at the regional price rebuilds at 1.2 times list', () => {
  const folder = dir();
  const claudeFile = path.join(folder, 'govcloud.jsonl');
  const session = fs.readFileSync(
    path.join(__dirname, '..', '..', 'test', 'fixtures', 'bedrock-tool-calls.jsonl'),
    'utf8',
  );
  fs.writeFileSync(claudeFile, session.replace('us.anthropic.', 'us-gov.anthropic.'));
  const codexFile = path.join(folder, 'codex.jsonl');
  const result = {
    type: 'result',
    is_error: false,
    session_id: '4ad8b9ff-2c40-4a47-9a7d-3b0d9c0f5d11',
    duration_ms: 1000,
    total_cost_usd: 0.5,
    usage: {
      input_tokens: 20,
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 300,
      output_tokens: 40,
      cache_creation: { ephemeral_1h_input_tokens: 80, ephemeral_5m_input_tokens: 20 },
    },
    modelUsage: {
      'us-gov.anthropic.claude-opus-5-5': {
        inputTokens: 20,
        outputTokens: 40,
        cacheReadInputTokens: 300,
        cacheCreationInputTokens: 100,
        thinkingTokens: 12,
        costUSD: 0.5,
        contextWindow: 1_000_000,
        canonicalModel: 'claude-opus-5-5',
        costBasis: 'list',
      },
    },
  };
  const at = '2026-12-21T10:00:00.000Z';
  fs.writeFileSync(
    codexFile,
    [
      { type: 'session_meta', timestamp: at, payload: { id: 'codex', model_provider: 'openai' } },
      { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id: 'turn' } },
      {
        type: 'event_msg',
        timestamp: at,
        payload: {
          type: 'item_completed',
          turn_id: 'turn',
          item: {
            type: 'CommandExecution',
            id: 'govcloud-child',
            command: ['powershell.exe', '-Command', 'claude -p Review --output-format json'],
            parsed_cmd: [{ type: 'unknown', cmd: 'claude -p Review --output-format json' }],
            status: 'completed',
            exit_code: 0,
            stdout: JSON.stringify(result),
          },
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const storage = dir();
  const priced = (record: SpendFileIndex) =>
    record.buckets.reduce((sum, bucket) => sum + (publicProjectSpendPrice(bucket)?.dollars ?? 0), 0);
  const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
  for (const [file, factory, list] of [
    [claudeFile, claude as UsageReducerFactory, 0.1585482],
    [codexFile, createCodexUsageLineReducer as UsageReducerFactory, 0.5],
  ] as const) {
    const current = indexSpendFile(undefined, file, 'w', factory, 1).record;
    assert.ok(Math.abs(priced(current) - list * 1.2) < 1e-9, `${file} priced at ${priced(current)}`);
    // Claude generation 72 held the regional class. Codex generation 71 held 1.1 times the cost that Claude Code
    // recorded under the bare basis.
    const regional = current.buckets.map((bucket) => ({
      ...bucket,
      ...(bucket.reportedCost === null
        ? { inferenceClass: 'bedrock-regional' as const }
        : { reportedCost: list * 1.1, reportedCostBasis: 'bedrock-list' }),
    }));
    const parserGeneration = current.parserKind === 'claude' ? 72 : 71;
    saveSpendLedger(storage, 'w', [{ ...current, parserGeneration, buckets: regional, lifetimeBuckets: regional }]);
    const saved = loadSpendLedger(storage, 'w').files[0];
    assert.ok(Math.abs(priced(saved) - list * 1.1) < 1e-9);
    // The record of a deleted source has no better figure, so it keeps this one.
    fs.renameSync(file, `${file}.gone`);
    const deleted = indexSpendFile(saved, file, 'w', factory, 2).record;
    fs.renameSync(`${file}.gone`, file);
    assert.ok(Math.abs(priced(deleted) - list * 1.1) < 1e-9);
    const rebuilt = indexSpendFile(saved, file, 'w', factory, 2);
    assert.equal(rebuilt.rebuilt, true, file);
    saveSpendLedger(storage, 'w', [rebuilt.record]);
    const restored = loadSpendLedger(storage, 'w').files[0];
    assert.ok(Math.abs(priced(restored) - list * 1.2) < 1e-9, `${file} restored at ${priced(restored)}`);
    assert.equal(indexSpendFile(restored, file, 'w', factory, 3).rebuilt, false);
  }
  // A Codex record of the same generation without that basis stays, also when it holds a commercial Bedrock result.
  fs.writeFileSync(codexFile, fs.readFileSync(codexFile, 'utf8').replaceAll('us-gov.', 'us.'));
  const commercial = indexSpendFile(undefined, codexFile, 'w', createCodexUsageLineReducer as UsageReducerFactory, 1);
  assert.ok(Math.abs(priced(commercial.record) - 0.55) < 1e-9);
  saveSpendLedger(storage, 'w', [commercial.record]);
  const [kept] = loadSpendLedger(storage, 'w').files;
  assert.equal(
    indexSpendFile(kept, codexFile, 'w', createCodexUsageLineReducer as UsageReducerFactory, 2).rebuilt,
    false,
  );
});

test('a Claude run with only aggregated output adds its cost once, and a record of generation 71 is read again', () => {
  const file = path.join(dir(), 'rollout-2026-12-20T10-00-00-parent.jsonl');
  fs.writeFileSync(file, claudeCliRollout(claudeCliExecution(), claudeCliExecution()));
  const factory = createCodexUsageLineReducer as UsageReducerFactory;
  const current = indexSpendFile(undefined, file, 'w', factory, 1).record;
  const linked = (buckets: readonly ProjectUsageBucket[]) =>
    buckets
      .filter((bucket) => bucket.linkedInvocationId)
      .map((bucket) => [bucket.linkedSessionId, publicProjectSpendPrice(bucket)?.dollars, Boolean(bucket.incomplete)]);
  const once = [[CLAUDE_CLI_SESSION, 0.25, false]];
  assert.deepEqual(linked(current.buckets), once);
  assert.deepEqual(linked(current.lifetimeBuckets!), once);
  const now = Date.UTC(2026, 11, 20, 11);
  const { windows } = prepareProjectSpendView([current], () => null, { now });
  assert.deepEqual(
    windows.map((window) => [window.id, window.display, window.unpricedRequests]),
    [
      ['last24Hours', '$0.25', 0],
      ['sevenDays', '$0.25', 0],
      ['thirtyDays', '$0.25', 0],
    ],
  );

  // Codex generation 71 stored the run without a cost.
  const unpriced = current.buckets.map((bucket) => ({
    ...bucket,
    model: null,
    reportedCost: null,
    reportedCostBasis: null,
    incomplete: true as const,
  }));
  const storage = dir();
  saveSpendLedger(storage, 'w', [
    { ...current, parserGeneration: 71, buckets: unpriced, lifetimeBuckets: unpriced } as SpendFileIndex,
  ]);
  const saved = loadSpendLedger(storage, 'w').files[0];
  assert.deepEqual(linked(saved.buckets), [[CLAUDE_CLI_SESSION, undefined, true]]);
  const rebuilt = indexSpendFile(saved, file, 'w', factory, 2);
  assert.equal(rebuilt.rebuilt, true);
  assert.deepEqual(linked(rebuilt.record.buckets), once);
});

test('newline followed by NUL padding indexes an appended line the same after a rebuild', () => {
  const folder = dir();
  const file = path.join(folder, 'padded.jsonl');
  const first = JSON.stringify(event(stamp('2026-09-23T10:00:00'), { reportedCost: 2 })) + '\n';
  const padding = Buffer.alloc(19);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(first), padding]));
  fs.utimesSync(file, new Date('2026-09-23T10:00:00'), new Date('2026-09-23T10:00:00'));
  const indexed = indexSpendFile(undefined, file, 'one', reducer, 1).record;
  assert.equal(indexed.offset, indexed.size);
  assert.equal(indexed.trailing, '');
  assert.equal(indexed.trailingBytes, '');
  assert.equal(indexed.buckets[0].requests, 1);
  const storage = dir();
  saveSpendLedger(storage, 'one', [indexed]);
  const loaded = loadSpendLedger(storage, 'one').files[0];
  assert.equal(loaded.offset, indexed.size);
  assert.equal(loaded.trailing, '');
  assert.deepEqual(
    prepareProjectSpendView([loaded], publicProjectSpendPrice, { now: stamp('2026-09-29T12:00:00') }).windows.map(
      (window) => window.display,
    ),
    ['$0.00', '$2.00', '$2.00'],
  );
  fs.appendFileSync(file, JSON.stringify(event(stamp('2026-09-29T10:00:00'), { reportedCost: 3 })) + '\n');
  const resumed = indexSpendFile(loaded, file, 'one', reducer, 2);
  assert.equal(resumed.rebuilt, false);
  assert.equal(resumed.record.offset, resumed.record.size);
  assert.equal(
    resumed.record.buckets.reduce((sum, bucket) => sum + bucket.requests, 0),
    2,
  );
  assert.equal(
    prepareProjectSpendView([resumed.record], publicProjectSpendPrice, { now: stamp('2026-09-29T12:00:00') }).windows[0]
      .display,
    '$3.00',
  );
  const rebuilt = indexSpendFile(undefined, file, 'one', reducer, 3).record;
  assert.deepEqual(rebuilt.buckets, resumed.record.buckets);
  assert.equal(rebuilt.offset, rebuilt.size);
  assert.equal(rebuilt.trailing, '');
});

test('an old padded checkpoint becomes complete on load without rescanning the source', () => {
  const folder = dir();
  const file = path.join(folder, 'padded.jsonl');
  const line = JSON.stringify(event(stamp('2026-09-23T10:00:00'), { reportedCost: 2 })) + '\n';
  const padding = Buffer.alloc(7);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(line), padding]));
  fs.utimesSync(file, new Date('2026-09-23T10:00:00'), new Date('2026-09-23T10:00:00'));
  const indexed = indexSpendFile(undefined, file, 'one', reducer, 1).record;
  const old = {
    ...indexed,
    offset: Buffer.byteLength(line),
    trailing: '\0'.repeat(7),
    trailingBytes: padding.toString('base64'),
  };
  const storage = dir();
  saveSpendLedger(storage, 'one', [old]);
  const loaded = loadSpendLedger(storage, 'one');
  assert.equal(loaded.files[0].offset, old.size);
  assert.equal(loaded.completeFiles[0].offset, old.size);
  assert.equal(loaded.files[0].trailing, '');
  assert.equal(indexSpendFile(loaded.files[0], file, 'one', reducer, 2).rebuilt, false);
  assert.equal(
    prepareProjectSpendView(loaded.completeFiles, publicProjectSpendPrice, { now: stamp('2026-09-29T12:00:00') })
      .windows[1].display,
    '$2.00',
  );
});

test('an unfinished line stays unfinished and a bounded NUL scan waits for EOF', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  const line = JSON.stringify(event(stamp('2026-09-29T10:00:00'))) + '\n';
  for (const tail of [Buffer.from('{'), Buffer.from([0, 0, 0x7b])]) {
    fs.writeFileSync(file, Buffer.concat([Buffer.from(line), tail]));
    const indexed = indexSpendFile(undefined, file, 'one', reducer, 1).record;
    assert.equal(indexed.offset, Buffer.byteLength(line));
    assert.equal(indexed.trailingBytes, tail.toString('base64'));
  }
  fs.writeFileSync(file, Buffer.alloc(3));
  const withoutNewline = indexSpendFile(undefined, file, 'one', reducer, 1).record;
  assert.equal(withoutNewline.offset, 0);
  assert.equal(withoutNewline.trailingBytes, Buffer.alloc(3).toString('base64'));
  const padding = Buffer.alloc(12);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(line), padding]));
  const partial = indexSpendFile(undefined, file, 'one', reducer, 1, { maxBytes: Buffer.byteLength(line) + 3 }).record;
  assert.equal(partial.complete, false);
  assert.equal(partial.offset, Buffer.byteLength(line));
  assert.equal(partial.pendingBytes, padding.subarray(0, 3).toString('base64'));
  const finished = indexSpendFile(partial, file, 'one', reducer, 2).record;
  assert.equal(finished.complete, true);
  assert.equal(finished.offset, finished.size);
  assert.equal(finished.buckets[0].requests, 1);
});

test('unfinished tails affect only reachable windows and agent categories', () => {
  const now = stamp('2026-09-29T12:35:00');
  const older = stamp('2026-09-23T10:00:00');
  const oldBucket = aggregateUsageEvents([event(older, { reportedCost: 2 })]);
  const codexBucket = aggregateUsageEvents([event(now, { agent: 'codex', reportedCost: 4 })]);
  const unfinished = (
    file: string,
    mtimeMs: number,
    parserKind?: 'claude' | 'codex',
    buckets: ProjectUsageBucket[] = [],
  ): SpendFileIndex => ({
    file,
    workspace: 'w',
    size: 2,
    mtimeMs,
    offset: 1,
    trailing: '{',
    trailingBytes: Buffer.from('{').toString('base64'),
    buckets,
    rolling: fixtureHours(buckets.map((bucket) => ({ last: mtimeMs, bucket }))),
    lifetimeBuckets: buckets,
    indexedAt: now,
    complete: true,
    ...(parserKind ? { parserKind } : {}),
  });
  const old = unfinished('old.jsonl', older, 'claude', oldBucket);
  const oldView = prepareProjectSpendView([old], publicProjectSpendPrice, { now });
  assert.deepEqual(
    oldView.windows.map((window) => window.display),
    ['$0.00', 'At least $2.00', 'At least $2.00'],
  );
  const cutoff = new Date(now - 86_400_000);
  const cutoffHour = cutoff.setUTCMinutes(0, 0, 0);
  for (const [mtimeMs, rollingDisplay] of [
    [cutoffHour - 1, '$0.00'],
    [cutoffHour, 'Cost unknown'],
  ] as const) {
    const view = prepareProjectSpendView([unfinished('at-cutoff.jsonl', mtimeMs, 'claude')], publicProjectSpendPrice, {
      now,
    });
    assert.deepEqual(
      view.windows.map((window) => window.display),
      [rollingDisplay, 'Cost unknown', 'Cost unknown'],
    );
  }
  const recent = { ...unfinished('recent.jsonl', now, 'claude', oldBucket), rolling: fixtureHours([]) };
  assert.equal(prepareProjectSpendView([recent], publicProjectSpendPrice, { now }).windows[0].display, 'Cost unknown');
  assert.equal(
    prepareProjectSpendView([unfinished('empty.jsonl', now, 'claude')], publicProjectSpendPrice, { now }).windows[0]
      .display,
    'Cost unknown',
  );
  const codex = { ...unfinished('codex.jsonl', now, 'codex', codexBucket), trailing: '', trailingBytes: '', offset: 2 };
  const separated = prepareProjectSpendView([recent, codex], publicProjectSpendPrice, { now });
  assert.equal(separated.windows[0].display, 'At least $4.00');
  assert.equal(separated.categories.find((category) => category.id === 'claude')?.windows[0].display, 'Cost unknown');
  assert.equal(separated.categories.find((category) => category.id === 'codex')?.windows[0].display, '$4.00');
  const linkedClaude = aggregateUsageEvents([event(now, { reportedCost: 1, linkedSessionId: 'linked' })]);
  for (const kind of ['codex', undefined] as const) {
    const mixed = prepareProjectSpendView(
      [codex, unfinished('other.jsonl', now, kind, linkedClaude)],
      publicProjectSpendPrice,
      { now },
    );
    assert.equal(mixed.categories.find((category) => category.id === 'claude')?.windows[0].status, 'atLeast');
    assert.equal(mixed.categories.find((category) => category.id === 'codex')?.windows[0].status, 'atLeast');
  }
});

test('unresolved Codex usage qualifies the 24-hour figure from the cutoff hour', () => {
  const now = Date.UTC(2026, 8, 29, 12, 35);
  const cutoffHour = Date.UTC(2026, 8, 28, 12);
  const complete = rollingEvents([], now);
  for (const parserState of [
    { pendingOwnership: { unresolved: true } },
    { pendingRequests: { unresolved: [event(cutoffHour, { agent: 'codex' })] } },
  ]) {
    for (const [mtimeMs, rollingDisplay] of [
      [cutoffHour - 1, '$0.00'],
      [cutoffHour, 'Cost unknown'],
    ] as const) {
      const record = { ...complete, mtimeMs, parserKind: 'codex' as const, parserState };
      for (const source of [record, spendDisplayRecord(record)]) {
        const view = prepareProjectSpendView([source], publicProjectSpendPrice, { now });
        assert.deepEqual(
          view.windows.map((window) => window.display),
          [rollingDisplay, 'Cost unknown', 'Cost unknown'],
        );
        assert.equal(view.categories.find((category) => category.id === 'codex')?.windows[0].display, rollingDisplay);
      }
    }
  }
});

test('loaded padded child contributes its session and delegated lifetime cost', () => {
  const folder = dir();
  const parentFile = path.join(folder, 'parent.jsonl');
  const childFile = path.join(folder, 'child.jsonl');
  fs.writeFileSync(parentFile, 'parent\n');
  fs.writeFileSync(childFile, Buffer.concat([Buffer.from('child\n'), Buffer.alloc(5)]));
  const at = stamp('2026-09-23T10:00:00');
  const lifetimeBuckets = aggregateUsageEvents([event(at, { reportedCost: 2 })]);
  const parent = spendRecord(parentFile, {
    size: 7,
    offset: 7,
    lifetimeBuckets,
    turnCount: 1,
    compactionCount: 0,
    firstTurnAt: at,
    lastTurnAt: at,
  });
  const child = spendRecord(childFile, {
    size: 11,
    offset: 6,
    trailing: '\0'.repeat(5),
    trailingBytes: Buffer.alloc(5).toString('base64'),
    lifetimeBuckets,
    turnCount: 1,
    compactionCount: 0,
    firstTurnAt: at,
    lastTurnAt: at,
  });
  const storage = dir();
  saveSpendLedger(storage, 'one', [parent, child]);
  const loaded = loadSpendLedger(storage, 'one').files;
  const sources: SessionSpendSource[] = [
    { sessionId: 'parent', file: parentFile, primary: true },
    { sessionId: 'child', file: childFile, primary: true },
    { sessionId: 'parent', file: childFile, primary: false, dispatchedFrom: 'child' },
  ];
  const awaiting = new Set<string>();
  const parts = sessionSpendPartsBySession(loaded, sources, awaiting);
  assert.equal(parts.child.length, 1);
  assert.equal(parts.parent.length, 2);
  assert.deepEqual([...awaiting], []);
  assert.equal(sessionTurnStatsBySession(loaded, sources).child.turnCount, 1);
  assert.equal(spendSourceHeld(loaded[1], false, null), false);
  const unfinished = { ...loaded[1], offset: 6, trailing: '{', trailingBytes: Buffer.from('{').toString('base64') };
  assert.equal(spendSourceHeld(unfinished, false, null), true);
});

test('generation 34 zero-return Bedrock ledgers rebuild and persist corrected facts without source growth', () => {
  for (const parserGeneration of [33, 34]) {
    const folder = dir();
    const file = path.join(folder, 'bedrock-lifetime.jsonl');
    const base = Date.parse('2026-10-01T00:00:00Z');
    const line = (type: string, minute: number, payload: object) =>
      JSON.stringify({ type, timestamp: new Date(base + minute * 60_000).toISOString(), payload });
    fs.writeFileSync(
      file,
      [
        line('session_meta', 0, { id: 'sess', cwd: folder, model_provider: 'amazon-bedrock' }),
        ...[1, 32].flatMap((minute, n) => [
          line('event_msg', minute, { type: 'task_started', turn_id: `t${n}` }),
          line('turn_context', minute, { turn_id: `t${n}`, model: 'openai.gpt-6.1-sol' }),
          line('event_msg', minute, { type: 'user_message', message: `prompt ${n}` }),
          line('event_msg', minute, {
            type: 'token_count',
            info: { last_token_usage: { input_tokens: 1000, output_tokens: 10 } },
          }),
          line('event_msg', minute, { type: 'task_complete', turn_id: `t${n}` }),
        ]),
        '',
      ].join('\n'),
    );
    const before = fs.statSync(file);
    const current = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, 1).record;
    assert.ok(current.cacheExpiry?.carry);
    const stale: SpendFileIndex = {
      ...current,
      parserGeneration,
      cacheExpiry: {
        ...current.cacheExpiry,
        carry: { ...current.cacheExpiry.carry, lifetime: null },
        facts: {
          ...current.cacheExpiry.facts,
          counts: { '5m': 0, '30m': 0, '1h': 0 },
          returns: [],
          unavailable: 1,
          longestGapMs: null,
        },
      },
    };
    saveSpendLedger(folder, 'w', [stale]);
    const saved = loadSpendLedger(folder, 'w').files[0];
    assert.equal(saved.cacheExpiry?.facts.counts['30m'], 0);
    const rebuilt = indexSpendFile(saved, file, 'w', createCodexUsageLineReducer, 2);
    assert.equal(rebuilt.rebuilt, true);
    assert.equal(rebuilt.record.cacheExpiry?.facts.counts['30m'], 1);
    assert.equal(rebuilt.record.cacheExpiry?.carry?.lifetime, '30m');
    assert.equal(fs.statSync(file).size, before.size);
    assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
    saveSpendLedger(folder, 'w', [rebuilt.record]);
    const persisted = loadSpendLedger(folder, 'w').files[0];
    assert.equal(persisted.parserGeneration, PROJECT_SPEND_PARSER_GENERATIONS.codex);
    assert.equal(persisted.cacheExpiry?.facts.counts['30m'], 1);
    assert.equal(persisted.cacheExpiry?.carry?.lifetime, '30m');
    assert.equal(indexSpendFile(persisted, file, 'w', createCodexUsageLineReducer, 3).rebuilt, false);
  }
});

describe('Claude background cost accounting', () => {
  const at = new Date(2026, 9, 4, 12).getTime();
  const model = 'claude-haiku-4-5';
  const clock = (time = at) => ({ type: 'progress', timestamp: new Date(time).toISOString() });
  const cli = (input: number, output = 0, cacheRead = 0, cacheWrite = 0) => ({
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheWrite,
  });
  const snapshot = (input: number, more: Record<string, Record<string, number>> = {}) =>
    claudeCostState({ [model]: cli(input), ...more });
  const answer = (id: string, time: number, input: number, sidechain = false) => {
    const record = haikuAnswer(id, time, sidechain);
    record.message.usage = { input_tokens: input, output_tokens: 0 };
    return record;
  };
  const replay = (fixture: ReturnType<typeof indexCompactionSession>, budget = {}, progress?: ClaudeCostProgress) => {
    const capture = (fixture.records[0].parserState as ClaudeUsageReducerState).costState!;
    const result = reconcileClaudeCostState(
      capture,
      fixture.records,
      (state) =>
        createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
          childTranscript: true,
          retainAllRequests: true,
        }),
      progress,
      { maxMilliseconds: Number.POSITIVE_INFINITY, ...budget },
    );
    if (result.supplement)
      fixture.records[0] = {
        ...fixture.records[0],
        costStateSupplement: result.supplement,
        costStateProgress: result.progress,
      };
    return result;
  };
  const tokens = (buckets: readonly ProjectUsageBucket[], field: keyof UsageCounts = 'input') =>
    buckets.reduce((sum, bucket) => sum + (bucket.usage[field] ?? 0), 0);

  const DAY = 86_400_000;
  type HostState = { files: SpendFileIndex[]; visible: SpendFileIndex[] };
  const effects = { recordChanged() {}, sourcesChanged() {}, withheld() {} };
  const finishPass = ({ files, visible }: HostState, now: number): HostState => {
    const pruned = pruneSpendFiles(files, now);
    return { files: pruned, visible: completeProjectSpendDisplayFiles(pruned, visible) };
  };
  const runQueue = (files: SpendFileIndex[], sources: readonly SessionSpendSource[]) => {
    const queue = new ClaudeCostStateQueue();
    while (queue.advance(files, sources, effects));
  };
  // The host reads the changed and missing files, runs the queue and finishes the pass. The source list changes on its
  // own, before or after that. Then the ledger saves and loads.
  const hostPass = (state: HostState, sources: readonly SessionSpendSource[], now: number, listFirst: boolean) => {
    const present = sources.filter((source) => fs.existsSync(source.file));
    const listed = ({ files, visible }: HostState): HostState => ({
      files: invalidateClaudeCostSupplements(files, present),
      visible: invalidateClaudeCostSupplements(visible, present),
    });
    const indexed = (held: HostState, list: readonly SessionSpendSource[]) => {
      // The host reads a subagent transcript as a child.
      const files = held.files.map((record) => {
        const childTranscript = /[\\/]subagents[\\/]/.test(record.file);
        const reducer = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
          createClaudeUsageLineReducer(state, { childTranscript });
        return indexSpendFile(record, record.file, 'w', reducer, now).record;
      });
      runQueue(files, list);
      return finishPass({ files, visible: held.visible }, now);
    };
    let next = listFirst ? indexed(listed(state), present) : listed(indexed(state, sources));
    runQueue(next.files, present);
    next = finishPass(next, now);
    const storage = dir();
    saveSpendLedger(storage, 'w', next.files, next.visible);
    const ledger = loadSpendLedger(storage, 'w');
    next = listed({
      files: pruneSpendFiles(ledger.files, now),
      visible: pruneSpendFiles(ledger.completeFiles, now),
    });
    runQueue(next.files, present);
    return finishPass(next, now);
  };
  // The session total from the current sources, and the Project cost of a window that indexes nothing.
  const shownFigures = ({ files, visible }: HostState, sources: readonly SessionSpendSource[], now: number) => ({
    session: tokens(
      (
        sessionSpendPartsBySession(
          sessionLifetimeDisplayFiles(false, files, visible),
          sources.filter((source) => fs.existsSync(source.file)),
        ).s ?? []
      ).map((part) => part.bucket),
    ),
    // The host builds the Project cost from its visible list in every state.
    project: prepareProjectSpendView(visible, publicProjectSpendPrice, { now })
      .windows.slice(1)
      .map((window) => window.dollars),
  });
  const orders = [
    ['the list drops it first', true],
    ['the index marks it first', false],
  ] as const;
  const nested = 'source/subagents/agent-child.jsonl';
  const settled = (child: readonly object[] | undefined, unsettled = false, sibling?: readonly object[]) => {
    const fixture = indexCompactionSession([answer('own', at, 30), snapshot(220)], child, false, nested, sibling);
    // A transcript's write time is the time of its last line, which a record without parser state falls back to.
    [child, sibling].forEach((lines, offset) => {
      const record = lines && fixture.records[offset + 1];
      const stamped: readonly { timestamp?: string }[] = lines ?? [];
      const last = stamped
        .map((line) => line.timestamp)
        .filter(Boolean)
        .at(-1);
      if (!record || !last) return;
      fs.utimesSync(record.file, new Date(last), new Date(last));
      fixture.records[offset + 1] = { ...record, mtimeMs: fs.statSync(record.file).mtimeMs };
    });
    if (unsettled) return fixture;
    // The queue also settles a child that holds its own snapshot.
    runQueue(fixture.records, fixture.sources);
    return fixture;
  };
  const childAnswer = [answer('child', at, 40, true)];

  // An Arc update advances the parser generation, so the next scan rebuilds the record in slices.
  const rebuilding = (head: readonly object[]) => {
    const filler = { ...clock(at - 40 * DAY), text: 'x'.repeat(16_384) };
    const fixture = indexCompactionSession([...head, filler, answer('new', at, 200)]);
    const storage = dir();
    const older = { ...fixture.record, parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude - 1 };
    saveSpendLedger(storage, 'w', [older]);
    const ledger = loadSpendLedger(storage, 'w');
    const partial = indexSpendFile(ledger.files[0], fixture.file, 'w', createClaudeUsageLineReducer, at, {
      maxBytes: 4096,
      maxMilliseconds: Number.POSITIVE_INFINITY,
    }).record;
    assert.equal(partial.complete, false);
    return { fixture, state: { files: [partial], visible: ledger.completeFiles } };
  };
  test.each(
    orders.flatMap(([order, listFirst]) => [
      ['usage that has left the window', order, [answer('old', at - 40 * DAY, 100)], listFirst] as const,
      ['no usage', order, [], listFirst] as const,
    ]),
  )('a deleted session keeps its cost when its rebuild had read %s and %s', (_name, _order, head, listFirst) => {
    const { fixture, state } = rebuilding(head);
    const before = shownFigures({ files: state.visible, visible: state.visible }, fixture.sources, at);
    fs.rmSync(fixture.file);
    const after = hostPass(state, fixture.sources, at + DAY, listFirst);
    assert.deepEqual(shownFigures(after, fixture.sources, at).project, before.project);
    // The window that a finished deleted session ages out of also ends the copy.
    const expired = hostPass(after, fixture.sources, at + 32 * DAY, listFirst);
    assert.deepEqual([expired.files.length, expired.visible.length], [0, 0]);
  });

  test('a moved transcript does not count the copy at its old path', () => {
    const { fixture, state } = rebuilding([]);
    const moved = path.join(dir(), path.basename(fixture.file));
    fs.renameSync(fixture.file, moved);
    const found = indexSpendFile(undefined, moved, 'w', createClaudeUsageLineReducer, at).record;
    const sources = [{ ...fixture.sources[0], file: moved }];
    const after = hostPass({ ...state, files: [...state.files, found] }, sources, at, true);
    assert.deepEqual(
      shownFigures(after, sources, at).project,
      shownFigures({ files: [found], visible: [found] }, sources, at).project,
    );
  });

  test.each(
    orders.flatMap(([order, listFirst]) =>
      (
        [
          ['a deleted session', undefined, ['source'], ''],
          ['a deleted session and child', childAnswer, ['source', 'child'], ''],
          ['a deleted child without usage', [clock()], ['child'], ''],
          ['a deleted session and child without usage', [clock()], ['source', 'child'], ''],
          ['a deleted child', childAnswer, ['child'], ''],
          ['a deleted child of a parent that grows', childAnswer, ['child'], 'grows'],
          [
            'a deleted child with old usage, of a parent that grows',
            [answer('child', at - 40 * DAY, 40, true)],
            ['child'],
            'grows',
          ],
          [
            'a deleted child with old usage and its own supplement, of a parent from an older parser',
            [answer('child', at - 40 * DAY, 40, true), snapshot(100)],
            ['child'],
            'parser',
          ],
          ['an older deleted child beside a newer one', [answer('child', at - DAY, 40, true)], ['child'], 'sibling'],
          ['a deleted child of a parent with a profile supplement', childAnswer, ['child'], 'profile'],
          ['a deleted session that had not settled', childAnswer, ['source', 'child'], 'unsettled'],
        ] as const
      ).map(([name, child, gone, then]) => [name, order, child, gone, then, listFirst] as const),
    ),
  )('%s keeps the recorded cost when %s', (_name, _order, child, gone, then, listFirst) => {
    const sibling = then === 'sibling' ? [answer('sibling', at, 20, true)] : undefined;
    const fixture = settled(child, then === 'unsettled', sibling);
    const identity = fixture.records[0].costStateSupplement?.identity;
    let state: HostState = { files: fixture.records, visible: fixture.records };
    const before = shownFigures(state, fixture.sources, at);
    assert.equal(before.session, then === 'unsettled' ? 70 : 220);
    for (const name of gone) fs.rmSync(name === 'source' ? fixture.file : fixture.childFile);
    state = hostPass(state, fixture.sources, at + DAY, listFirst);
    if (then === 'grows') fs.appendFileSync(fixture.file, JSON.stringify(clock()) + '\n');
    if (then === 'profile') {
      const [parent, ...others] = state.files;
      const supplement = parent.costStateSupplement!;
      const named = supplement.lifetimeAllocations.map((item) => ({
        ...item,
        model: `us.anthropic.${item.model}-v1:0`,
      }));
      state.files = [{ ...parent, costStateSupplement: { ...supplement, lifetimeAllocations: named } }, ...others];
    }
    // An Arc update: a newer build loads the ledger, and one pass ends before it reads the parent.
    const generations = PROJECT_SPEND_PARSER_GENERATIONS as { claude: number };
    const generation = generations.claude;
    onTestFinished(() => {
      generations.claude = generation;
    });
    if (then === 'parser') {
      const storage = dir();
      saveSpendLedger(storage, 'w', state.files, state.visible);
      generations.claude++;
      const ledger = loadSpendLedger(storage, 'w');
      const present = fixture.sources.filter((source) => fs.existsSync(source.file));
      state = finishPass(
        {
          files: invalidateClaudeCostSupplements(ledger.files, present),
          visible: invalidateClaudeCostSupplements(ledger.completeFiles, present),
        },
        at + 2 * DAY,
      );
    }
    state = hostPass(state, fixture.sources, at + 2 * DAY, listFirst);
    const listed = !gone.some((name) => name === 'source');
    const after = shownFigures(state, fixture.sources, at);
    assert.deepEqual(after, listed ? before : { ...before, session: 0 }, JSON.stringify([after, before]));
    if (then === 'sibling') assert.equal(state.files[0].costStateSupplement?.identity, identity);
    if (then === 'profile') assert.equal(costStateNeedsReplacement(state.files[0]), false);
    // A kept record leaves with the windows of the session that holds its supplemental usage.
    if (!listed) {
      const expired = hostPass(state, fixture.sources, at + 32 * DAY, listFirst);
      assert.deepEqual([expired.files.length, expired.visible.length], [0, 0]);
    }
  });

  // The parent holds no supplement between the scan of its growth and the next replay.
  test('a pass before the next replay keeps a deleted subagent record that has old usage', () => {
    const fixture = settled([answer('child', at - 40 * DAY, 40, true)]);
    const [{ costStateSupplement: _supplement, ...parent }, child] = fixture.records;
    const files = pruneSpendFiles([parent, { ...child, missingAt: at }], at);
    assert.equal(files.length, 2);
  });

  test('the queue ends while a deleted child that never settled waits for its missing mark', () => {
    const fixture = settled([answer('child', at, 40, true), snapshot(100)], true);
    fs.rmSync(fixture.childFile);
    const queue = new ClaudeCostStateQueue();
    let turns = 0;
    while (turns < 50 && queue.advance(fixture.records, fixture.sources.slice(0, 1), effects)) turns++;
    assert.equal(turns, 1);
  });

  test('a deleted session drops a supplement that waits for replacement', () => {
    const fixture = settled(childAnswer);
    const [parent, child] = fixture.records;
    const supplement = parent.costStateSupplement!;
    const lifetimeAllocations = supplement.lifetimeAllocations.map((item) => ({
      ...item,
      model: `us.anthropic.${item.model}-v1:0`,
    }));
    const files = [{ ...parent, costStateSupplement: { ...supplement, lifetimeAllocations } }, child];
    fs.rmSync(fixture.file);
    const after = hostPass({ files, visible: files }, fixture.sources, at + DAY, true);
    assert.deepEqual(
      after.files.map((record) => record.costStateSupplement),
      [undefined, undefined],
    );
  });

  // The clock sets the deadline on its first call and reads past it on every later call.
  const late = () => {
    let calls = 0;
    return {
      maxMilliseconds: 15,
      now: () => (calls++ === 0 ? 0 : 1_000),
      maxBytes: 4096,
      maxWorkingSetBytes: 1 << 20,
    };
  };

  test.each(['win32', 'darwin', 'linux'] as const)(
    'dependency replacement with unchanged size and time rejects supplement on %s',
    (platform) => {
      const fixture = indexCompactionSession([clock(), snapshot(120)], [answer('child', at, 100, true)]);
      const dependency = fixture.records[1];
      const originalPath = dependency.file;
      const acceptedPath =
        platform === 'win32'
          ? 'C:/Work/Child.jsonl'
          : platform === 'darwin'
            ? '/Users/Work/Child.jsonl'
            : '/home/Work/Child.jsonl';
      const identityA = '9007199254740992';
      const identityB = '9007199254740993';
      dependency.file = acceptedPath;
      dependency.sourceIdentity = `1:${identityA}`;
      const originalStat = fs.statSync;
      const originalOpen = fs.openSync;
      const originalFstat = fs.fstatSync;
      const acceptedPhysical = originalStat(originalPath, { bigint: true });
      const originalBytes = fs.readFileSync(originalPath, 'utf8');
      const replacementBytes = originalBytes.replace('"input_tokens":100', '"input_tokens":900');
      assert.notEqual(replacementBytes, originalBytes);
      assert.equal(Buffer.byteLength(replacementBytes), dependency.size);
      let replacement = false;
      let replaceAtClose = false;
      const descriptorFiles = new Map<number, string>();
      const unmapped: string[] = [];
      const physicalTargets: string[] = [];
      const ownedRoot = path.dirname(fixture.file);
      const mapped = (file: fs.PathLike) => {
        const target = file === acceptedPath ? originalPath : String(file);
        const relative = path.relative(ownedRoot, target);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
          unmapped.push(String(file));
          throw new Error(`Unmapped spend fixture path: ${file}`);
        }
        physicalTargets.push(target);
        return target;
      };
      const revision = (_file: string) => ({
        size: acceptedPhysical.size,
        mtimeMs: acceptedPhysical.mtimeMs,
        mtimeNs: acceptedPhysical.mtimeNs,
        dev: 1n,
        ino: BigInt(replacement ? identityB : identityA),
        isFile: () => true,
      });
      const stat = vi.spyOn(fs, 'statSync').mockImplementation(((file: any, options: any) => {
        const target = mapped(file);
        return file === acceptedPath
          ? options?.bigint
            ? revision(originalPath)
            : {
                size: dependency.size,
                mtimeMs: dependency.mtimeMs,
                dev: 1,
                ino: Number(replacement ? identityB : identityA),
              }
          : originalStat(target, options);
      }) as typeof fs.statSync);
      const open = vi.spyOn(fs, 'openSync').mockImplementation(((file: any, flags: any) => {
        const fd = originalOpen(mapped(file), flags);
        descriptorFiles.set(fd, String(file));
        return fd;
      }) as typeof fs.openSync);
      const fstat = vi
        .spyOn(fs, 'fstatSync')
        .mockImplementation(((fd: number, options: any) =>
          descriptorFiles.get(fd) === acceptedPath
            ? revision(originalPath)
            : originalFstat(fd, options)) as typeof fs.fstatSync);
      const originalClose = fs.closeSync;
      const close = vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
        originalClose(fd);
        if (replaceAtClose && descriptorFiles.get(fd) === acceptedPath) {
          replacement = true;
          fs.writeFileSync(originalPath, replacementBytes);
        }
        descriptorFiles.delete(fd);
      });
      syncBuiltinESMExports();
      try {
        const accepted = replay(fixture);
        assert.ok(accepted.supplement, 'accepted identity A did not publish');
        const complete = fixture.records[0];
        const total = tokens(sessionSpendPartsBySession(fixture.records, fixture.sources).s.map((part) => part.bucket));
        fs.writeFileSync(originalPath, replacementBytes);
        replacement = true;
        const rejected = replay(fixture);
        assert.equal(rejected.invalidated, true, 'identity B bytes were admitted under identity A');
        assert.equal(rejected.supplement, undefined);
        assert.equal(fixture.records[0], complete);
        assert.equal(
          tokens(sessionSpendPartsBySession(fixture.records, fixture.sources).s.map((part) => part.bucket)),
          total,
        );
        fs.writeFileSync(originalPath, originalBytes);
        replacement = false;
        replaceAtClose = true;
        const changedAfterRead = replay(fixture);
        assert.equal(changedAfterRead.invalidated, true, 'final dependency admission missed replacement B');
        assert.equal(changedAfterRead.supplement, undefined);
      } finally {
        stat.mockRestore();
        open.mockRestore();
        fstat.mockRestore();
        close.mockRestore();
        syncBuiltinESMExports();
        assert.deepEqual(unmapped, [], platform);
        assert.ok(physicalTargets.includes(originalPath));
        for (const target of physicalTargets) {
          const relative = path.relative(ownedRoot, target);
          assert.ok(relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative), target);
        }
      }
    },
  );

  test('an expired cost-state slice advances without buffering the transcript', () => {
    const filler = Array.from({ length: 5000 }, (_, index) => clock(at - 10_000 + index));
    const fixture = indexCompactionSession([clock(), snapshot(120)], [...filler, answer('last', at - 1, 100, true)]);
    assert.ok(fixture.records[1].size > 256 * 1024);
    const capture = (fixture.records[0].parserState as ClaudeUsageReducerState).costState!;
    const whole = reconcileClaudeCostState(
      capture,
      fixture.records,
      (state) =>
        createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
          childTranscript: true,
          retainAllRequests: true,
        }),
      undefined,
      { maxMilliseconds: Number.POSITIVE_INFINITY },
    );
    assert.equal(tokens(whole.supplement!.lifetime), 20);
    let result = replay(fixture, late());
    let buffered = 0;
    for (let slice = 0; !result.complete && slice < filler.length * 2; slice++) {
      result = replay(fixture, late(), result.progress);
      buffered = Math.max(buffered, Buffer.from(result.progress.pending, 'base64').length);
    }
    assert.equal(result.complete, true);
    assert.equal(result.progress.reason, undefined);
    assert.ok(buffered <= 2 * 4096, `the pending buffer reached ${buffered} bytes`);
    assert.deepEqual(result.supplement, whole.supplement);
  });

  test('an expired cost-state slice completes at most one zero-byte native child', () => {
    const fixture = indexCompactionSession([clock(), snapshot(120)], [answer('a', at, 100, true)]);
    for (let index = 0; index < 20; index++) {
      const file = path.join(path.dirname(fixture.file), `empty-${index}.jsonl`);
      fs.writeFileSync(file, '');
      fixture.records.push(
        indexSpendFile(
          undefined,
          file,
          'w',
          (state) =>
            createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, { childTranscript: true }),
          1,
          { maxMilliseconds: Infinity },
        ).record,
      );
    }
    const capture = (fixture.records[0].parserState as ClaudeUsageReducerState).costState!;
    const whole = reconcileClaudeCostState(
      capture,
      fixture.records,
      (state) =>
        createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
          childTranscript: true,
          retainAllRequests: true,
        }),
      undefined,
      { maxMilliseconds: Number.POSITIVE_INFINITY },
    );
    assert.equal(tokens(whole.supplement!.lifetime), 20);
    let result = replay(fixture, late());
    let slices = 1;
    while (!result.complete && slices < fixture.records.length * 4) {
      const child = result.progress.child;
      result = replay(fixture, late(), result.progress);
      slices++;
      assert.ok(result.progress.child - child <= 1, `one slice completed ${result.progress.child - child} children`);
    }
    assert.equal(result.complete, true);
    assert.equal(result.progress.reason, undefined);
    assert.deepEqual(result.supplement, whole.supplement);
  });

  test('an export skips a repeated child record and counts the record after it in the final chunk', () => {
    const child = [
      answer('first', at - 3, 100, true),
      answer('first', at - 3, 100, true),
      answer('second', at - 2, 7, true),
    ];
    const fixture = indexCompactionSession([clock(), snapshot(140)], child);
    const lines = child.map((line) => Buffer.byteLength(JSON.stringify(line)) + 1);
    // The repeated record starts at its run start, and the next record starts at its run end.
    assert.deepEqual(fixture.records[1].claudeRepeated?.runs, [lines[0], lines[0] + lines[1]]);
    const exported = { now: () => 0, maxBytes: 1 << 20, exportRecordBytes: 1 << 20 };
    // One read holds the whole child, so every line sits in the final chunk of the export.
    assert.equal(tokens(replay(fixture, { now: () => 0, maxBytes: 1 << 20 }).supplement!.lifetime), 33);
    assert.equal(tokens(replay(fixture, exported).supplement!.lifetime), 33);
    // A slice that expires inside the final chunk resumes from its buffered lines.
    let result = replay(fixture, { ...late(), exportRecordBytes: 1 << 20 });
    for (let slice = 0; !result.complete && slice < 20; slice++)
      result = replay(fixture, { ...late(), exportRecordBytes: 1 << 20 }, result.progress);
    assert.equal(result.complete, true);
    assert.equal(tokens(result.supplement!.lifetime), 33);
  });

  test('an export counts the unterminated last record of a child after a repeated record', () => {
    const child = [
      answer('first', at - 3, 100, true),
      answer('first', at - 3, 100, true),
      answer('second', at - 2, 7, true),
    ];
    const fixture = indexCompactionSession([clock(), snapshot(140)], child, true);
    const exported = { now: () => 0, maxBytes: 1 << 20, exportRecordBytes: 1 << 20 };
    assert.equal(tokens(replay(fixture, exported).supplement!.lifetime), 33);
    // Each expired slice parses one record, and the last one has only the unterminated record pending.
    let result = replay(fixture, { ...late(), exportRecordBytes: 1 << 20 });
    for (let slice = 0; !result.complete && slice < 20; slice++)
      result = replay(fixture, { ...late(), exportRecordBytes: 1 << 20 }, result.progress);
    assert.equal(result.complete, true);
    assert.equal(tokens(result.supplement!.lifetime), 33);
    // Outside an export the unterminated record is not complete, and each expired slice still returns.
    result = replay(fixture, late());
    for (let slice = 0; slice < 3; slice++) {
      assert.equal(result.complete, false);
      result = replay(fixture, late(), result.progress);
    }
    assert.equal(result.complete, false);
  });

  test('repeated CLI counters correct intervening parent and child usage in session and Project totals', () => {
    for (const child of [false, true]) {
      const fixture = indexCompactionSession(
        child
          ? [clock(at), snapshot(120), clock(at + 2000), snapshot(120)]
          : [answer('first', at, 100), snapshot(120), answer('second', at + 1000, 20), snapshot(120)],
        child ? [answer('first', at - 1, 100, true), answer('second', at + 1000, 20, true)] : undefined,
      );
      const result = replay(fixture);
      assert.equal(result.supplement!.lifetime.length, 0);
      assert.equal(
        tokens(sessionSpendPartsBySession(fixture.records, fixture.sources).s.map((part) => part.bucket)),
        120,
      );
      assert.equal(
        prepareProjectSpendView(fixture.records, publicProjectSpendPrice, { now: at + 2000 }).windows[0].dollars,
        estimateCost({ ...emptyUsage(), input: 120 }, model),
      );
    }
  });

  test('native child cache-write evidence supplies the latest tier and preserves tied uncertainty', () => {
    const write = (id: string, time: number, hour: boolean, sidechain: boolean) => {
      const record = answer(id, time, 0, sidechain);
      Object.assign(record.message.usage, {
        cache_creation_input_tokens: 10,
        cache_creation: { ephemeral_1h_input_tokens: hour ? 10 : 0, ephemeral_5m_input_tokens: hour ? 0 : 10 },
      });
      return record;
    };
    for (const kind of ['child-only', 'later-child', 'later-parent', 'tie'] as const) {
      const parent =
        kind === 'child-only' ? [] : [write('parent', kind === 'later-parent' ? at + 1000 : at, false, false)];
      const child = write('child', kind === 'later-child' || kind === 'child-only' ? at + 1000 : at, true, true);
      const recorded = kind === 'child-only' ? 10 : 20;
      const fixture = indexCompactionSession(
        [...parent, clock(at + 2000), claudeCostState({ [model]: cli(0, 0, 0, recorded + 20) })],
        [child],
      );
      replay(fixture);
      const supplement = fixture.records[0].costStateSupplement!;
      assert.equal(
        tokens(supplement.lifetime, 'cacheWrite1h'),
        kind === 'child-only' || kind === 'later-child' ? 20 : 0,
      );
      assert.equal(supplement.lifetime[0].incomplete, kind === 'tie');
      const projection = sessionCostProjection(
        sessionSpendPartsBySession(fixture.records, fixture.sources).s.map(sessionCostUsageOf),
      );
      assert.equal(projection.total.partial, kind === 'tie');
      if (kind !== 'tie') {
        const expected = estimateCost(
          {
            ...emptyUsage(),
            cacheWrite1h: kind === 'child-only' ? 30 : kind === 'later-child' ? 30 : 10,
            cacheWrite5m: kind === 'later-child' ? 10 : kind === 'later-parent' ? 30 : 0,
          },
          model,
        );
        assert.equal(projection.total.dollars, expected);
        assert.equal(
          prepareProjectSpendView(fixture.records, publicProjectSpendPrice, { now: at + 2000 }).windows[0].dollars,
          expected,
        );
      }
    }
  });

  test('restored substantial request history respects zero budgets and cooperatively withholds oversized state', () => {
    const fixture = indexCompactionSession([clock(), snapshot(18020)], [answer('stub', at - 1, 1, true)]);
    const reducer = createClaudeUsageLineReducer(undefined, { childTranscript: true, retainAllRequests: true });
    for (let index = 0; index < 18000; index++)
      reducer.pushLine(JSON.stringify(answer(`history-${index}`, at - 1, 1, true)));
    const restored = replay(fixture, { maxBytes: 0 }).progress;
    restored.reducer = reducer.snapshot();
    const factory = vi.fn<(state: unknown) => ReturnType<typeof createClaudeUsageLineReducer>>((state: unknown) =>
      createClaudeUsageLineReducer(state as ClaudeUsageReducerState, {
        childTranscript: true,
        retainAllRequests: true,
      }),
    );
    const clone = vi.spyOn(globalThis, 'structuredClone');
    const capture = (fixture.records[0].parserState as ClaudeUsageReducerState).costState!;
    const paused = reconcileClaudeCostState(capture, fixture.records, factory, restored, {
      maxBytes: 0,
      maxMilliseconds: 0,
    });
    assert.equal(paused.progress, restored);
    assert.equal(factory.mock.calls.length, 0);
    assert.equal(clone.mock.calls.length, 0);
    clone.mockRestore();
    const read = vi.spyOn(fs, 'readSync');
    let result = paused;
    for (let turn = 0; turn < 100 && !result.complete; turn++) {
      result = reconcileClaudeCostState(capture, fixture.records, factory, result.progress, {
        maxMilliseconds: Infinity,
      });
      assert.equal(result.progress.offset, 0);
    }
    assert.equal(result.progress.reason, 'working set limit');
    assert.equal(result.supplement, undefined);
    assert.equal(result.progress.reducer, undefined);
    assert.equal(factory.mock.calls.length, 0);
    assert.equal(read.mock.calls.length, 0);
    read.mockRestore();
    assert.equal(validClaudeCostProgress(result.progress), true);
  });

  test('task-notification checkpoints retain accounting through a saved ledger restart', () => {
    const child = [
      {
        type: 'user',
        isSidechain: true,
        timestamp: new Date(at - 2).toISOString(),
        message: { role: 'user', content: 'Work' },
      },
      answer('notice-request', at - 1, 100, true),
      {
        type: 'user',
        timestamp: new Date(at).toISOString(),
        origin: { kind: 'task-notification' },
        message: {
          role: 'user',
          content:
            '<task-notification><task-id>native</task-id><tool-use-id>native</tool-use-id><status>completed</status></task-notification>',
        },
      },
    ];
    const bytes = Buffer.byteLength(child.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const fixture = indexCompactionSession(
      [clock(at + 1), snapshot(120)],
      [...child, { type: 'progress', text: 'x'.repeat(1024) }],
    );
    const partial = replay(fixture, { maxBytes: bytes });
    assert.equal(partial.complete, false);
    assert.equal(
      (partial.progress.reducer as ClaudeUsageReducerState).currentTurnOutcome?.taskCompletions?.[0].kind,
      'unknown',
    );
    fixture.records[0] = { ...fixture.records[0], costStateProgress: partial.progress };
    const store = dir();
    saveSpendLedger(store, 'w', fixture.records);
    const loaded = loadSpendLedger(store, 'w');
    assert.equal(loaded.files.length, 2);
    assert.equal(
      (loaded.files[0].costStateProgress!.reducer as ClaudeUsageReducerState).currentTurnOutcome?.taskCompletions?.[0]
        .kind,
      'unknown',
    );
    const resumed = replay(fixture, {}, loaded.files[0].costStateProgress);
    assert.equal(tokens(resumed.supplement!.lifetime), 20);
    assert.equal(
      tokens(sessionSpendPartsBySession(fixture.records, fixture.sources).s.map((part) => part.bucket)),
      120,
    );
  });

  test.each(['user task-notification', 'attachment task-notification', 'deferred tool-name'] as const)(
    'substantial %s history withholds before admission loses the saved baseline',
    (format) => {
      const notices = Array.from({ length: 650 }, (_, index) => {
        const prompt = `<task-notification><task-id>${index}-${'x'.repeat(10000)}</task-id><status>completed</status></task-notification>`;
        return format === 'user task-notification'
          ? {
              type: 'user',
              timestamp: new Date(at).toISOString(),
              origin: { kind: 'task-notification' },
              message: { role: 'user', content: prompt },
            }
          : format === 'attachment task-notification'
            ? {
                type: 'attachment',
                timestamp: new Date(at).toISOString(),
                attachment: { type: 'queued_command', commandMode: 'task-notification', prompt },
              }
            : {
                type: 'attachment',
                timestamp: new Date(at).toISOString(),
                attachment: { type: 'deferred_tools_delta', addedNames: [`${index}-${'x'.repeat(10000)}`] },
              };
      });
      const fixture = indexCompactionSession(
        [clock(at + 1), snapshot(120)],
        [
          { type: 'user', isSidechain: true, message: { role: 'user', content: 'Work' } },
          answer('notice-history', at - 1, 100, true),
          ...notices,
        ],
      );
      const store = dir();
      fixture.records[1] = indexSpendFile(
        undefined,
        fixture.childFile,
        'w',
        (state) =>
          createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, { childTranscript: true }),
        1,
        { maxBytes: Infinity, maxMilliseconds: Infinity },
      ).record;
      let result = replay(fixture);
      for (let turn = 0; turn < 100; turn++) {
        if (!result.complete) assert.ok(retainedParserPayload(result.progress) * 4 < CLAUDE_COST_STATE_BYTES);
        fixture.records[0] = { ...fixture.records[0], costStateProgress: result.progress };
        saveSpendLedger(store, 'w', fixture.records);
        const loaded = loadSpendLedger(store, 'w');
        assert.equal(loaded.files.length, 2);
        assert.equal(tokens(loaded.files[1].lifetimeBuckets!), 100);
        if (result.complete) break;
        result = replay(fixture, {}, result.progress);
      }
      assert.equal(result.complete, true);
      assert.equal(result.progress.reason, 'working set limit');
      assert.equal(result.supplement, undefined);
      assert.equal(result.progress.reducer, undefined);
      assert.equal(result.progress.pending, '');
      assert.equal(result.progress.activeTierRequests, undefined);
      const loaded = loadSpendLedger(store, 'w');
      assert.equal(replay(fixture, {}, loaded.files[0].costStateProgress).progress.reason, 'working set limit');
      assert.equal(tokens(sessionSpendPartsBySession(loaded.files, fixture.sources).s.map((part) => part.bucket)), 100);
    },
  );

  test('replaced writes price residuals from surviving request evidence across saved cuts', () => {
    const write = (id: string, time: number, hour: boolean | null) => {
      const record = answer(id, time, 0, true);
      // Claude Code gives each rewrite of a growing response its own uuid.
      record.uuid = `${id}-${String(hour)}`;
      Object.assign(record.message.usage, {
        cache_creation_input_tokens: hour === null ? 0 : 10,
        cache_creation: {
          ephemeral_1h_input_tokens: hour === true ? 10 : 0,
          ephemeral_5m_input_tokens: hour === false ? 10 : 0,
        },
      });
      return record;
    };
    for (const kind of ['same-clock', 'remove-latest', 'independent-tie', 'parent-capture'] as const) {
      const writes =
        kind === 'remove-latest'
          ? [write('older', at - 2, true), write('latest', at - 1, false), write('latest', at - 1, null)]
          : [write('latest', at - 1, true), write(kind === 'independent-tie' ? 'other' : 'latest', at - 1, false)];
      const recorded = kind === 'independent-tie' ? 20 : 10;
      const cuts = [clock(at), claudeCostState({ [model]: cli(0, 0, 0, recorded + 20) })];
      const fixture = indexCompactionSession(
        kind === 'parent-capture' ? [...writes, ...cuts] : cuts,
        kind === 'parent-capture' ? undefined : writes,
      );
      if (kind === 'parent-capture') {
        const reducer = createClaudeUsageLineReducer(undefined, { childTranscript: true });
        reducer.pushLine(JSON.stringify(writes[0]));
        fixture.records[0] = { ...fixture.records[0], parserState: reducer.snapshot() };
        const captureStore = dir();
        saveSpendLedger(captureStore, 'w', fixture.records);
        const savedCapture = loadSpendLedger(captureStore, 'w').files[0].parserState as ClaudeUsageReducerState;
        const resumed = createClaudeUsageLineReducer(savedCapture, { childTranscript: true });
        for (const record of [...writes.slice(1), ...cuts]) resumed.pushLine(JSON.stringify(record));
        fixture.records[0] = { ...fixture.records[0], parserState: resumed.snapshot() };
      }
      const partial = replay(fixture, {
        maxBytes: kind === 'parent-capture' ? 0 : Buffer.byteLength(JSON.stringify(writes[0]) + '\n'),
      });
      fixture.records[0] = { ...fixture.records[0], costStateProgress: partial.progress };
      const store = dir();
      saveSpendLedger(store, 'w', fixture.records);
      const loaded = loadSpendLedger(store, 'w');
      assert.equal(loaded.files.length, fixture.records.length);
      const result = replay(fixture, {}, loaded.files[0].costStateProgress);
      const bucket = result.supplement!.lifetime[0];
      assert.equal(bucket.incomplete, kind === 'independent-tie');
      assert.equal(tokens(result.supplement!.lifetime, kind === 'remove-latest' ? 'cacheWrite1h' : 'cacheWrite5m'), 20);
      assert.equal(
        sessionCostProjection(
          result.supplement!.lifetime.map((item) => sessionCostUsageOf({ bucket: item, role: 'main' })),
        ).total.partial,
        kind === 'independent-tie',
      );
      if (kind !== 'parent-capture') {
        const expected = estimateCost(
          {
            ...emptyUsage(),
            cacheWrite1h: kind === 'remove-latest' ? 30 : kind === 'independent-tie' ? 10 : 0,
            cacheWrite5m: kind === 'remove-latest' ? 0 : kind === 'independent-tie' ? 10 : 30,
          },
          model,
        );
        if (kind !== 'independent-tie')
          assert.equal(
            prepareProjectSpendView(fixture.records, publicProjectSpendPrice, { now: at }).windows[1].dollars,
            expected,
          );
      }
    }
  });

  test('record-boundary deadlines retain pending records and resume without rereading frozen bytes', () => {
    const fixture = indexCompactionSession(
      [clock(), snapshot(120)],
      Array.from({ length: 100 }, (_, index) => answer(`clocked-${index}`, at - 1, 1, true)),
    );
    const read = vi.spyOn(fs, 'readSync');
    let tick = 0;
    const paused = replay(fixture, { maxMilliseconds: 8, now: () => tick++ });
    assert.equal(paused.complete, false);
    assert.equal(paused.progress.offset, fixture.records[1].size);
    assert.ok(paused.progress.pending.length > 0);
    const done = replay(fixture, {}, paused.progress);
    assert.equal(tokens(done.supplement!.lifetime), 20);
    assert.equal(
      read.mock.results.reduce((sum, result) => sum + Number(result.value), 0),
      fixture.records[1].size,
    );
    read.mockRestore();
  });

  test('retained replay checkpoints share full history and admit payload before parsing more requests', () => {
    const fixture = indexCompactionSession(
      [clock(), snapshot(5000)],
      Array.from({ length: 1500 }, (_, index) => answer(`many-${index}`, at - 1, 1, true)),
    );
    let result = replay(fixture, { maxBytes: 32 * 1024 });
    const history = (result.progress.reducer as ClaudeUsageReducerState).requestEvents;
    assert.ok(Object.keys(history!).length > 64);
    const before = result.progress.offset;
    const stringify = vi.spyOn(JSON, 'stringify');
    const clone = vi.spyOn(globalThis, 'structuredClone');
    result = replay(fixture, { maxBytes: 32 * 1024 }, result.progress);
    assert.equal((result.progress.reducer as ClaudeUsageReducerState).requestEvents, history);
    assert.ok(result.progress.offset > before);
    assert.equal(clone.mock.calls.length, 0);
    assert.equal(
      stringify.mock.calls.some((call) => call[0] === result.progress),
      false,
    );
    clone.mockRestore();
    stringify.mockRestore();
    assert.ok((result.progress.resourceBytes ?? 0) < CLAUDE_COST_STATE_BYTES);
    assert.ok(
      retainedParserPayload([result.progress, (fixture.records[0].parserState as ClaudeUsageReducerState).costState]) *
        4 <
        result.progress.resourceBytes!,
    );
    const saved = structuredClone(result.progress);
    const factory = vi.fn<(state: unknown) => ReturnType<typeof createClaudeUsageLineReducer>>((state: unknown) =>
      createClaudeUsageLineReducer(state as ClaudeUsageReducerState, {
        childTranscript: true,
        retainAllRequests: true,
      }),
    );
    const admitted = reconcileClaudeCostState(
      (fixture.records[0].parserState as ClaudeUsageReducerState).costState!,
      fixture.records,
      factory,
      saved,
      { maxMilliseconds: Infinity },
    );
    assert.equal(admitted.progress.offset, saved.offset);
    assert.equal(factory.mock.calls.length, 0, 'restoration must yield before constructing the retained request index');
    for (let turn = 0; turn < 100 && !result.complete; turn++)
      result = replay(fixture, { maxBytes: 32 * 1024 }, result.progress);
    assert.equal(result.progress.reason, 'working set limit');
    assert.equal(result.supplement, undefined);
    assert.equal(tokens(fixture.records[1].lifetimeBuckets!), 1500);
  });

  test('an unrecorded Haiku request reaches existing session and Project figures with zero requests', () => {
    const fixture = indexCompactionSession([clock(), claudeCostState({ [model]: cli(1050, 13) })]);
    const before = prepareProjectSpendView(fixture.records, publicProjectSpendPrice, { now: at });
    assert.equal(before.windows[0].dollars, 0);
    const result = replay(fixture);
    assert.equal(result.complete, true);
    const parts = sessionSpendPartsBySession(fixture.records, fixture.sources).s;
    const expected = estimateCost({ ...emptyUsage(), input: 1050, output: 13 }, model)!;
    assert.ok(expected > 0);
    assert.equal(sessionCostProjection(parts.map(sessionCostUsageOf)).total.dollars, expected);
    const view = prepareProjectSpendView(fixture.records, publicProjectSpendPrice, { now: at });
    assert.equal(view.windows[0].dollars, expected);
    assert.equal(view.windows[0].pricedRequests, 0);
    assert.equal(view.categories[0].windows[0].dollars, expected);
    assert.equal(fixture.records[0].buckets.length, 0);
    assert.equal(parts[0].bucket.usageOrigin, 'claude-cost-state');
    assert.equal(sessionCostUsageOf(parts[0]).usageOrigin, 'claude-cost-state');
  });

  test('an unpriced supplemental-only window keeps unknown cost and zero request counts', () => {
    const fixture = indexCompactionSession([clock(), claudeCostState({ unknown: cli(1000) })]);
    replay(fixture);
    const view = prepareProjectSpendView(fixture.records, publicProjectSpendPrice, { now: at });
    assert.equal(view.windows[0].status, 'unknown');
    assert.equal(view.categories[0].windows[0].status, 'unknown');
    assert.equal(view.windows[0].unpricedRequests, 0);
    assert.equal(
      sessionCostProjection(sessionSpendPartsBySession(fixture.records, fixture.sources).s.map(sessionCostUsageOf))
        .total.dollars,
      null,
    );
  });

  test('advisor usage explains its cost-state counters, so Claude supplemental accounting adds nothing', () => {
    const expected = Object.values(ADVISOR_MODEL_USAGE).reduce((sum, usage) => sum + usage.costUSD, 0);
    const check = (fixture: ReturnType<typeof indexCompactionSession>) => {
      assert.equal(replay(fixture).complete, true);
      const parts = sessionSpendPartsBySession(fixture.records, fixture.sources).s;
      // A zero supplement alone proves nothing: reconciliation skips a model whose recorded usage exceeds its counter.
      assert.deepEqual(
        parts.filter(({ bucket }) => bucket.usageOrigin === 'claude-cost-state'),
        [],
      );
      const total = sessionCostProjection(parts.map(sessionCostUsageOf)).total.dollars;
      assert.ok(Math.abs(total! - expected) < 1e-9, String(total));
    };
    check(indexCompactionSession(advisorProbeRecords()));
    // An ancestor's process-end record also counts the advisor usage of its native child.
    const probe = advisorProbeRecords();
    check(indexCompactionSession([probe[0], ...probe.slice(-2)], advisorResponseRecords({ sidechain: true })));
  });

  test('Project cost includes actual compaction residual independently of lifetime estimates', () => {
    const lines = claudeCompactionTranscript(COMPACTION_ROW);
    const baseline = indexCompactionSession(lines);
    const recorded = baseline.record.lifetimeBuckets!.filter((bucket) => !bucket.compactionEstimate);
    const estimates = baseline.record.lifetimeBuckets!.filter((bucket) => bucket.compactionEstimate);
    const raw = cli(
      tokens(recorded) + tokens(estimates),
      tokens(recorded, 'output') + tokens(estimates, 'output'),
      tokens(recorded, 'cacheRead') + tokens(estimates, 'cacheRead'),
      tokens(recorded, 'cacheWrite5m') +
        tokens(recorded, 'cacheWrite1h') +
        tokens(estimates, 'cacheWrite5m') +
        tokens(estimates, 'cacheWrite1h'),
    );
    const fixture = indexCompactionSession([...lines, claudeCostState({ [COMPACTION_ROW.model]: raw })]);
    const result = replay(fixture);
    assert.equal(result.supplement!.lifetime.length, 0);
    assert.equal(tokens(result.supplement!.dated), tokens(estimates));
    const overestimated = indexCompactionSession([
      ...lines,
      claudeCostState({ [COMPACTION_ROW.model]: { ...raw, inputTokens: tokens(recorded) + 1 } }),
    ]);
    const corrected = replay(overestimated).supplement!;
    assert.equal(tokens(corrected.lifetime), 0);
    assert.equal(tokens(corrected.dated), 1);
  });

  test('a child compaction between parent snapshots saves no negative estimate', () => {
    const lines = claudeCompactionTranscript(COMPACTION_ROW) as { subtype?: string; timestamp: string }[];
    const buckets = indexCompactionSession(lines).record.lifetimeBuckets!;
    const total = cli(
      tokens(buckets),
      tokens(buckets, 'output'),
      tokens(buckets, 'cacheRead'),
      tokens(buckets, 'cacheWrite5m') + tokens(buckets, 'cacheWrite1h'),
    );
    const boundary = lines.findIndex((line) => line.subtype === 'compact_boundary');
    const between = clock(Date.parse(lines[boundary - 1].timestamp) + 1);
    const after = clock(Date.parse(lines[boundary].timestamp) + 1000);
    for (const profile of ['', 'us.anthropic.']) {
      const state = claudeCostState({ [profile + COMPACTION_ROW.model]: total });
      const child = [...lines.slice(0, boundary), state, ...lines.slice(boundary), state];
      for (const parent of [
        [between, state],
        [between, state, after, state],
      ]) {
        const fixture = indexCompactionSession(parent, child);
        const own = reconcileClaudeCostState(
          (fixture.records[1].parserState as ClaudeUsageReducerState).costState!,
          [fixture.records[1]],
          createClaudeUsageLineReducer as never,
        );
        fixture.records[1] = { ...fixture.records[1], costStateProgress: own.progress };
        fixture.records[1].costStateSupplement = own.supplement;
        const result = replay(fixture);
        // The validator is the one that older builds run.
        assert.equal(validClaudeCostProgress(result.progress), true);
        // The counters hold the recorded and estimated usage, so the parent adds nothing.
        assert.deepEqual(result.supplement!.lifetime, []);

        // An older build saves the negative estimate. The record loads, keeps its figures, and starts over.
        const older = structuredClone(result.progress);
        older.estimated[0] = { [COMPACTION_ROW.model]: { input: -1 } };
        const storage = dir();
        saveSpendLedger(storage, 'w', [{ ...fixture.records[0], costStateProgress: older }, fixture.records[1]]);
        const [loaded] = loadSpendLedger(storage, 'w').files;
        assert.ok(loaded, 'the saved ledger was rejected on load');
        assert.deepEqual(loaded.costStateSupplement!.lifetime, []);
        assert.equal(claudeAccounting.costStateNeedsReplacement(loaded), true);
        assert.deepEqual(replay(fixture, {}, loaded.costStateProgress).supplement, result.supplement);
      }
    }
  });

  test('a repaired grandchild starts each ancestor over, also when the window closes between replacements', () => {
    const lines = claudeCompactionTranscript(COMPACTION_ROW) as { subtype?: string; timestamp: string }[];
    const buckets = indexCompactionSession(lines).record.lifetimeBuckets!;
    const usage = (gap: number) =>
      claudeCostState({
        [COMPACTION_ROW.model]: cli(
          tokens(buckets) + gap,
          tokens(buckets, 'output'),
          tokens(buckets, 'cacheRead'),
          tokens(buckets, 'cacheWrite5m') + tokens(buckets, 'cacheWrite1h'),
        ),
      });
    const boundary = lines.findIndex((line) => line.subtype === 'compact_boundary');
    const between = clock(Date.parse(lines[boundary - 1].timestamp) + 1);
    const after = clock(Date.parse(lines[boundary].timestamp) + 1000);
    // The grandchild compacts between the two snapshots of the middle session. The top counter holds 50000 more.
    const fixture = indexCompactionSession([after, usage(50_000)], [between, usage(0), after, usage(0)]);
    const grandchildFile = path.join(path.dirname(fixture.file), 'grandchild.jsonl');
    const grandchild = [...lines.slice(0, boundary), usage(0), ...lines.slice(boundary), usage(0)];
    fs.writeFileSync(grandchildFile, grandchild.map((line) => JSON.stringify(line)).join('\n') + '\n');
    const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) =>
      createClaudeUsageLineReducer(state, { childTranscript: true });
    const whole = { maxMilliseconds: Number.POSITIVE_INFINITY };
    fixture.records.push(indexSpendFile(undefined, grandchildFile, 'w', claude, 1, whole).record);
    fixture.sources[1].nativeParentFile = fixture.file;
    fixture.sources.push({ sessionId: 's', file: grandchildFile, primary: false, nativeParentFile: fixture.childFile });
    const lifetime = (files: SpendFileIndex[]) =>
      sessionCostProjection(
        sessionSpendPartsBySession(files, fixture.sources).s.map(({ bucket, role, scopeId }) => ({
          ...bucket,
          role,
          scopeId,
        })),
      ).total;
    const fresh = structuredClone(fixture.records);
    drainCostQueue(fresh, fixture.sources);
    const truth = lifetime(fresh);

    // An older build adds a child's estimate without a floor, so its middle session saves a negative estimate. Its
    // supplements then differ from the true ones by the grandchild's compaction, which the middle session holds and the
    // top session lacks.
    const older = structuredClone(fresh);
    const taken = older[2].costStateSupplement!.datedAllocations.reduce((sum, item) => sum + item.usage.output!, 0);
    assert.ok(taken > 0);
    older[1].costStateProgress!.estimated[0] = { [COMPACTION_ROW.model]: { output: -taken } };
    const shift = (record: SpendFileIndex, output: number) => {
      const supplement = record.costStateSupplement!;
      const extra = { ...supplement.lifetimeAllocations[0], at, model: COMPACTION_ROW.model, tier: null };
      supplement.lifetimeAllocations = [...supplement.lifetimeAllocations, { ...extra, usage: { output } }];
      supplement.lifetime = supplement.lifetimeAllocations.map(claudeAccounting.materializeCostAllocation);
    };
    shift(older[1], taken * 2);
    const top = older[0].costStateSupplement!;
    top.lifetimeAllocations = top.lifetimeAllocations.map((item) => ({
      ...item,
      usage: { ...item.usage, input: item.usage.input! - 20_000 },
    }));
    top.lifetime = top.lifetimeAllocations.map(claudeAccounting.materializeCostAllocation);

    const storage = dir();
    const reopen = (files: SpendFileIndex[]) => {
      saveSpendLedger(storage, 'w', files);
      const loaded = loadSpendLedger(storage, 'w').files;
      assert.equal(loaded.length, 3, 'the saved ledger was rejected on load');
      return loaded;
    };
    let files = reopen(older);
    // Each turn is followed by a closed window.
    for (let turns = 0; new ClaudeCostStateQueue().advance(files, fixture.sources, costQueueEffects); turns++) {
      assert.ok(turns < 50, 'the queue never finishes');
      files = reopen(files);
      const shown = lifetime(files);
      assert.ok(shown.partial || shown.dollars! >= truth.dollars! - 1e-9, `${shown.dollars} ${truth.dollars}`);
    }
    assert.equal(lifetime(files).dollars, truth.dollars);
    assert.deepEqual(lifetime(files), truth);
  });

  test('a resumed progress with a profile name in its replay totals starts over', () => {
    const profile = 'us.anthropic.' + model;
    const request = (id: string, time: number) => {
      const record = answer(id, time, 100, true);
      record.message.model = profile;
      return record;
    };
    const fixture = indexCompactionSession(
      [clock(), snapshot(120)],
      [request('first', at + 1000), request('second', at + 2000)],
    );
    // An older build reads the first request and stops. Its totals then hold the only profile name.
    const older = [
      vi.spyOn(modelIdentity, 'costModelIdentity').mockImplementation(normalizeModelIdentity),
      vi.spyOn(modelIdentity, 'bedrockModelOf').mockReturnValue(null),
    ];
    const line = fs.readFileSync(fixture.childFile, 'utf8').indexOf('\n') + 1;
    const stopped = replay(fixture, { maxBytes: line }).progress;
    for (const spy of older) spy.mockRestore();
    assert.deepEqual(Object.keys(stopped.totals), [profile]);
    const storage = dir();
    saveSpendLedger(storage, 'w', [{ ...fixture.records[0], costStateProgress: stopped }, fixture.records[1]]);
    const [loaded] = loadSpendLedger(storage, 'w').files;
    const resumed = replay(fixture, {}, loaded.costStateProgress);
    assert.deepEqual(resumed.progress.blocked, []);
    assert.deepEqual(resumed.supplement, replay(fixture).supplement);
  });

  test('a same-day child cut excludes later usage and preserves signed revision timestamps', () => {
    const fixture = indexCompactionSession(
      [clock(at), snapshot(120), clock(at + 2000), snapshot(340)],
      [answer('a', at - 1000, 100, true), answer('b', at + 1000, 200, true)],
    );
    const result = replay(fixture);
    assert.equal(tokens(result.supplement!.lifetime), 40);
    assert.equal(result.progress.recorded[0][model].input, 100);
    assert.equal(tokens(result.supplement!.dated), 40);
    assert.equal(tokens(fixture.records[1].lifetimeBuckets!), 300);
    const revised = indexCompactionSession(
      [clock(at), snapshot(120), clock(at + 2000), snapshot(170)],
      [answer('a', at - 1000, 100, true), answer('a', at + 1000, 150, true)],
    );
    assert.equal(tokens(replay(revised).supplement!.lifetime), 20);
  });

  test('full child retention withholds a model when the displayed buckets counted an evicted revision twice', () => {
    const child = [
      answer('old', at - 1000, 100, true),
      ...Array.from({ length: 65 }, (_, index) => answer(`filler-${index}`, at - 500, 0, true)),
      answer('old', at + 1000, 150, true),
    ];
    const fixture = indexCompactionSession([clock(at + 2000), snapshot(170)], child);
    assert.equal(tokens(fixture.records[1].lifetimeBuckets!), 250);
    let result = replay(fixture, { maxBytes: 1300 });
    while (!result.complete) {
      fixture.records[0] = { ...fixture.records[0], costStateProgress: result.progress };
      const store = dir();
      saveSpendLedger(store, 'w', fixture.records);
      const restored = loadSpendLedger(store, 'w');
      assert.equal(restored.files.length, 2);
      result = replay(fixture, { maxBytes: 1300 }, restored.files[0].costStateProgress);
    }
    assert.deepEqual(result.progress.blocked, [model]);
    assert.equal(result.supplement!.lifetime.length, 0);
  });

  test('decreasing gaps correct their original dates after a persisted restart', () => {
    const fixture = indexCompactionSession([
      clock(at - 86400000),
      snapshot(20),
      clock(at),
      snapshot(10),
      clock(at + 86400000),
      snapshot(20),
    ]);
    const result = replay(fixture);
    assert.equal(tokens(result.supplement!.dated), 20);
    assert.deepEqual(
      result.supplement!.dated.map((bucket) => bucket.usage.input),
      [10, 10],
    );
    assert.ok(result.supplement!.dated.every((bucket) => bucket.usage.input >= 0));
    const store = dir();
    saveSpendLedger(store, 'w', fixture.records);
    const loaded = loadSpendLedger(store, 'w');
    assert.equal(tokens(loaded.files[0].costStateSupplement!.dated), 20);
    assert.equal(loaded.files[0].costStateSupplement!.dated[0].usageOrigin, 'claude-cost-state');
  });

  test('deficits retain eligible counters while other counters and missing models still reconcile', () => {
    const fixture = indexCompactionSession([
      answer('a', at, 100),
      snapshot(120),
      claudeCostState({ [model]: cli(90, 10) }),
      claudeCostState({ other: cli(5) }),
    ]);
    const result = replay(fixture).supplement!;
    assert.equal(tokens(result.lifetime), 25);
    assert.equal(tokens(result.lifetime, 'output'), 10);
  });

  test('duplicates, empty records, lineage resets, and malformed counters cannot add new usage', () => {
    const malformed = { ...snapshot(500), modelUsage: { [model]: { ...cli(500), inputTokens: -1 } } };
    const fixture = indexCompactionSession([
      clock(),
      snapshot(20),
      snapshot(20),
      claudeCostState({}),
      malformed,
      { ...snapshot(100), startTime: 2 },
      snapshot(500),
    ]);
    const capture = (fixture.record.parserState as ClaudeUsageReducerState).costState!;
    assert.equal(capture.snapshots.length, 3);
    assert.equal(tokens(replay(fixture).supplement!.lifetime), 20);
  });

  test('tool-result clocks date snapshots and missing clocks supply lifetime usage only', () => {
    const fixture = indexCompactionSession([
      {
        type: 'user',
        timestamp: new Date(at).toISOString(),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] },
      },
      snapshot(10),
    ]);
    assert.equal(replay(fixture).supplement!.dated[0].localDate, '2026-10-04');
    const unknown = indexCompactionSession([snapshot(10)]);
    const result = replay(unknown).supplement!;
    assert.equal(tokens(result.lifetime), 10);
    assert.equal(result.dated.length, 0);
  });

  test('unknown child clocks withhold the comparison instead of proving zero child usage', () => {
    const child = { ...answer('a', at, 100, true), timestamp: '' };
    const fixture = indexCompactionSession([clock(), snapshot(120)], [child]);
    const result = replay(fixture);
    assert.equal(result.supplement!.lifetime.length, 0);
  });

  test('native dependencies exclude dispatched and unrelated sources and deduplicate paths', () => {
    const fixture = indexCompactionSession([clock(), snapshot(120)], [answer('a', at, 100, true)]);
    const own = fixture.sources[0];
    const sources = [
      ...fixture.sources,
      fixture.sources[1],
      { sessionId: 's', file: 'foreign', primary: false, dispatchedFrom: 'foreign', dispatchedVia: 'foreign' },
      { sessionId: 'unrelated', file: 'direct', primary: true },
    ];
    assert.equal(claudeCostStateDependencies(own, sources, fixture.records)!.length, 2);
    assert.equal(
      claudeCostStateDependencies(own, [...sources, { sessionId: 's', file: 'late', primary: false }], fixture.records),
      null,
    );
    assert.equal(tokens(replay(fixture).supplement!.lifetime), 20);
    const late = [...fixture.sources, { sessionId: 's', file: 'late', primary: false }];
    const invalidated = invalidateClaudeCostSupplements(fixture.records, late);
    assert.equal(invalidated[0].costStateSupplement, undefined);
    assert.equal(tokens(invalidated[1].lifetimeBuckets!), 100);
  });

  test('a current supplement is invalidated when a contributor has shared generation 65', () => {
    const fixture = indexCompactionSession([clock(), snapshot(120)], [answer('a', at, 100, true)]);
    const identity = replay(fixture).supplement!.identity;
    const [parent, child] = fixture.records;
    assert.equal(
      invalidateClaudeCostSupplements(fixture.records, fixture.sources)[0].costStateSupplement?.identity,
      identity,
    );
    for (const parserKind of ['claude', 'codex'] as const) {
      const stale = [parent, { ...child, parserKind, parserGeneration: 65 }];
      assert.equal(claudeCostStateDependencies(fixture.sources[0], fixture.sources, stale), null);
      assert.equal(invalidateClaudeCostSupplements(stale, fixture.sources)[0].costStateSupplement, undefined);
    }
  });

  test('native grandchildren and a child accounting owner each contribute once', () => {
    const fixture = indexCompactionSession(
      [clock(at + 2000), snapshot(170)],
      [answer('a', at, 100, true), clock(at + 1000), snapshot(120)],
    );
    const childCapture = (fixture.records[1].parserState as ClaudeUsageReducerState).costState!;
    const childSupplement = reconcileClaudeCostState(
      childCapture,
      [fixture.records[1]],
      (state) =>
        createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
          childTranscript: true,
          retainAllRequests: true,
        }),
      undefined,
      { maxMilliseconds: Number.POSITIVE_INFINITY },
    ).supplement!;
    fixture.records[1] = { ...fixture.records[1], costStateSupplement: childSupplement };
    const grandchildFile = path.join(path.dirname(fixture.file), 'grandchild.jsonl');
    fs.writeFileSync(grandchildFile, JSON.stringify(answer('grandchild', at, 30, true)) + '\n');
    fixture.records.push(
      indexSpendFile(
        undefined,
        grandchildFile,
        'w',
        (state) =>
          createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, { childTranscript: true }),
        1,
        { maxMilliseconds: Infinity },
      ).record,
    );
    fixture.sources.push({ sessionId: 's', file: grandchildFile, primary: false });
    const result = replay(fixture).supplement!;
    assert.equal(tokens(result.lifetime), 20);
    const parts = sessionSpendPartsBySession(fixture.records, fixture.sources).s;
    assert.equal(tokens(parts.map((part) => part.bucket)), 170);
    assert.equal(
      prepareProjectSpendView(fixture.records, publicProjectSpendPrice, { now: at + 2000 }).windows[0].dollars,
      estimateCost({ ...emptyUsage(), input: 170 }, model),
    );
  });

  test('cancellation and time exhaustion retain the cursor and parse each frozen child byte once', () => {
    const fixture = indexCompactionSession([clock(), snapshot(120)], [answer('a', at, 100, true)]);
    const cancelled = replay(fixture, { maxBytes: 0 });
    assert.equal(cancelled.complete, false);
    assert.equal(cancelled.progress.offset, 0);
    const read = vi.spyOn(fs, 'readSync');
    const bytesRead = () => read.mock.results.reduce((sum, result) => sum + Number(result.value), 0);
    let clockTick = 0;
    const exhausted = replay(fixture, { maxMilliseconds: 1, now: () => clockTick++ }, cancelled.progress);
    assert.equal(exhausted.complete, false);
    assert.equal(exhausted.progress.offset, fixture.records[1].size);
    assert.equal(exhausted.progress.offset, bytesRead());
    assert.equal(Buffer.from(exhausted.progress.pending, 'base64').length, bytesRead());
    const completed = replay(fixture, {}, exhausted.progress);
    assert.equal(tokens(completed.supplement!.lifetime), 20);
    assert.equal(bytesRead(), fixture.records[1].size);
    read.mockRestore();
    assert.equal(
      reconcileClaudeCostState(
        (fixture.record.parserState as ClaudeUsageReducerState).costState!,
        [{ ...fixture.record, parserGeneration: 34 }, fixture.records[1]],
        (state) =>
          createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
            childTranscript: true,
            retainAllRequests: true,
          }),
        completed.progress,
        { maxBytes: 0 },
      ).progress.child,
      1,
    );
  });

  test('a working-set overflow preserves baseline usage and a resumable valid ledger', () => {
    const fixture = indexCompactionSession([clock(), snapshot(120)], [answer('a', at, 100, true)]);
    fs.appendFileSync(fixture.childFile, JSON.stringify({ type: 'progress', text: 'x'.repeat(64 * 1024) }) + '\n');
    fixture.records[1] = indexSpendFile(
      fixture.records[1],
      fixture.childFile,
      'w',
      (state) => createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, { childTranscript: true }),
      2,
      { maxMilliseconds: Infinity, maxBytes: Infinity },
    ).record;
    const result = replay(fixture, { maxBytes: Infinity, maxWorkingSetBytes: 32 * 1024 });
    assert.equal(result.progress.reason, 'working set limit');
    assert.equal(result.supplement, undefined);
    fixture.records[0] = { ...fixture.records[0], costStateProgress: result.progress };
    const store = dir();
    saveSpendLedger(store, 'w', fixture.records);
    const restored = loadSpendLedger(store, 'w');
    assert.equal(restored.files.length, 2);
    assert.equal(tokens(restored.files[1].lifetimeBuckets!), 100);
  });

  test('a changed child cannot publish a frozen result or join it against newer display buckets', () => {
    const fixture = indexCompactionSession([clock(), snapshot(120)], [answer('a', at, 100, true)]);
    const partial = replay(fixture, { maxBytes: 5 });
    assert.equal(partial.complete, false);
    assert.equal(partial.supplement, undefined);
    fs.appendFileSync(fixture.childFile, JSON.stringify(answer('b', at - 1, 20, true)) + '\n');
    assert.equal(replay(fixture, {}, partial.progress).invalidated, true);
    fixture.records[1] = indexSpendFile(
      fixture.records[1],
      fixture.childFile,
      'w',
      (state) => createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, { childTranscript: true }),
      2,
      { maxMilliseconds: Infinity },
    ).record;
    const published = replay(fixture).supplement!;
    assert.equal(tokens(published.lifetime), 0);
    fixture.records[0] = {
      ...fixture.records[0],
      costStateSupplement: {
        ...published,
        lifetime: [{ ...published.dated[0], usage: { ...emptyUsage(), input: 50 } }],
      },
    };
    fixture.records[1] = { ...fixture.records[1], mtimeMs: fixture.records[1].mtimeMs + 1 };
    assert.equal(
      sessionSpendPartsBySession(fixture.records, fixture.sources).s.filter((part) => part.bucket.usageOrigin).length,
      0,
    );
  });

  test('snapshots and raw-model overflow withhold the whole supplemental figure', () => {
    const snapshots = indexCompactionSession([
      clock(),
      ...Array.from({ length: CLAUDE_COST_STATE_SNAPSHOTS + 1 }, (_, index) => snapshot(index + 1)),
    ]);
    assert.equal(replay(snapshots).supplement, undefined);
    const models = indexCompactionSession([
      clock(),
      claudeCostState(
        Object.fromEntries(Array.from({ length: CLAUDE_COST_STATE_MODELS + 1 }, (_, index) => [`m-${index}`, cli(1)])),
      ),
    ]);
    assert.equal(replay(models).supplement, undefined);
  });

  test('cache writes use each model tier and unknown request-size pricing remains unpriced', () => {
    const recorded = answer('one', at, 0);
    Object.assign(recorded.message.usage, {
      cache_creation: { ephemeral_1h_input_tokens: 10, ephemeral_5m_input_tokens: 0 },
      cache_creation_input_tokens: 10,
    });
    const fixture = indexCompactionSession([
      recorded,
      claudeCostState({ [model]: cli(0, 0, 0, 30), 'gpt-5.4': cli(10), 'claude-haiku-4-5[1m]': cli(0) }),
    ]);
    const result = replay(fixture).supplement!;
    assert.equal(
      result.lifetime.some((bucket) => bucket.model === model),
      false,
      'unproved aliases must not reuse one transcript comparison',
    );
    const tiers = indexCompactionSession([
      recorded,
      claudeCostState({ [model]: cli(0, 0, 0, 30), 'gpt-5.4': cli(10) }),
    ]);
    const buckets = replay(tiers).supplement!.lifetime;
    assert.equal(buckets.find((bucket) => bucket.model === model)!.usage.cacheWrite1h, 20);
    assert.equal(buckets.find((bucket) => bucket.model === 'gpt-5.4')!.incomplete, true);
    const projection = sessionCostProjection(
      sessionSpendPartsBySession(tiers.records, tiers.sources).s.map(sessionCostUsageOf),
    );
    assert.equal(projection.total.partial, true);
  });

  test('supplements do not change dispatched card usage, request metrics, or cache predecessors', () => {
    const fixture = indexCompactionSession([
      answer('a', at - 1000, 100),
      clock(),
      snapshot(120),
      answer('b', at + 1000, 100),
    ]);
    const before = structuredClone(fixture.record.cacheExpiry);
    replay(fixture);
    const sources = [
      {
        sessionId: 'codex',
        file: fixture.file,
        primary: false,
        dispatchedFrom: 's',
        dispatchedVia: 's',
        dispatchedPrimary: true as const,
      },
      ...fixture.sources,
    ];
    const parts = sessionSpendPartsBySession(fixture.records, sources).codex;
    assert.equal(tokens(parts.map((part) => part.bucket)), 220);
    const dispatched = dispatchedSpendPartsBySession(fixture.records, sources).codex.s.parts.s;
    assert.equal(tokens(dispatched.map((part) => part.bucket)), 200);
    assert.deepEqual(fixture.records[0].cacheExpiry, before);
    assert.equal(fixture.records[0].lifetimeBuckets![0].requests, 2);
    const baselineRead = readClaudeAgentSpend(fixture.file, [], false);
    assert.equal(baselineRead.models[0].usage.input, 200);
  });
});

test('Bedrock Astra rebuilds literal parser generation 37 at unchanged EOF before saved spend is priced', () => {
  const folder = dir();
  const file = path.join(folder, 'bedrock-astra.jsonl');
  const events = [100_000, 100_000].map((input, index) =>
    event(stamp(`2026-10-01T1${index}:00:00`), {
      agent: 'codex',
      provider: 'amazon-bedrock',
      model: 'openai.gpt-6-astra',
      serviceTier: 'default',
      usage: { ...usage(), input, cacheWrite30m: 20_000, cacheRead: 100_000, output: 10_000 },
    }),
  );
  fs.writeFileSync(file, events.map((request) => JSON.stringify(request)).join('\n') + '\n');
  const current = indexSpendFile(undefined, file, 'w', reducer, 1).record;
  const unpriced = current.buckets.map((bucket) => ({ ...bucket, contextBand: null, inferenceClass: null }));
  const storage = dir();
  saveSpendLedger(storage, 'w', [{ ...current, parserGeneration: 37, buckets: unpriced, lifetimeBuckets: unpriced }]);
  const before = fs.statSync(file);
  const loaded = loadSpendLedger(storage, 'w').files[0];
  assert.equal(loaded.offset, loaded.size);
  const rebuilt = indexSpendFile(loaded, file, 'w', reducer, 2);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(rebuilt.record.buckets[0]?.requests, 2);
  assert.equal(rebuilt.record.buckets[0]?.contextBand, 'short');
  saveSpendLedger(storage, 'w', [rebuilt.record]);
  const restored = loadSpendLedger(storage, 'w').files[0];
  assert.ok(Math.abs(publicProjectSpendPrice(restored.buckets[0])!.dollars - 4.07) < 1e-12);
  assert.equal(indexSpendFile(restored, file, 'w', reducer, 3).rebuilt, false);
  assert.equal(fs.statSync(file).size, before.size);
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
});

for (const childTranscript of [false, true])
  test(`a cold Claude prefix follows the first later cache read across ledger restoration, child=${childTranscript}`, () => {
    const reducer: UsageReducerFactory = (state) =>
      createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, { childTranscript });
    const lines = claudeCompactionTranscript(COLD_ROW);
    const folder = dir();
    const file = path.join(folder, 'source.jsonl');
    fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
    const initial = indexSpendFile(undefined, file, 'w', reducer, 1, {
      maxMilliseconds: Infinity,
    }).record;
    saveSpendLedger(folder, 'w', [initial]);
    const [restored] = loadSpendLedger(folder, 'w').files;
    assert.ok(restored);
    const lastAt = Math.max(...lines.map((line) => Date.parse((line as { timestamp: string }).timestamp)));
    lines.push(
      {
        type: 'user',
        uuid: 'following-prompt',
        timestamp: new Date(lastAt + 1000).toISOString(),
        message: { role: 'user', content: 'Continue.' },
      },
      {
        type: 'assistant',
        uuid: 'following-response',
        timestamp: new Date(lastAt + 2000).toISOString(),
        message: {
          id: 'following-response',
          model: COLD_ROW.model,
          content: [{ type: 'text', text: 'Complete.' }],
          usage: { input_tokens: 2000, cache_read_input_tokens: 18825, output_tokens: 30 },
        },
      },
    );
    fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
    const resumed = indexSpendFile(restored, file, 'w', reducer, 2, {
      maxMilliseconds: Infinity,
    }).record;
    const whole = indexSpendFile(undefined, file, 'w', reducer, 2, {
      maxMilliseconds: Infinity,
    }).record;
    assert.deepEqual(resumed.lifetimeBuckets, whole.lifetimeBuckets);
    const estimates = resumed.lifetimeBuckets!.filter((bucket) => bucket.compactionEstimate);
    assert.equal(
      estimates.reduce((sum, bucket) => sum + bucket.requests, 0),
      1,
    );
    assert.equal(estimates[0].usage.cacheRead, 0);
    assert.equal(estimates[0].usage.cacheWrite1h, 18825);
    const [compaction] = readSession(file, 'session').compactions;
    assert.equal(compaction.postCompactionCacheRead, 18825);
    const dollars = publicProjectSpendPrice(estimates[0])!.dollars;
    assert.equal(
      toCompactionCard(compaction).chips.find((chip) => chip.metric === 'cost')?.label,
      `$${dollars.toFixed(2)}`,
    );
  });

test('persisted compaction associations reject duplicate identities and unsupported categories', () => {
  const folder = dir();
  const file = path.join(folder, 'source.jsonl');
  fs.writeFileSync(
    file,
    codexLeadingCompactionRecords()
      .records.map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  );
  const record = indexSpendFile(undefined, file, 'one', createCodexUsageLineReducer).record;
  saveSpendLedger(folder, 'one', [record]);
  const target = path.join(folder, ledgerName(folder));
  const saved = JSON.parse(ledgerText(folder));
  const check = (name: string, change: (expiry: any, record: any) => void, accepted = false) => {
    const copy = structuredClone(saved);
    change(copy.files[0].cacheExpiry, copy.files[0]);
    fs.writeFileSync(target, JSON.stringify(copy));
    assert.equal(loadSpendLedger(folder, 'one').files.length, accepted ? 1 : 0, name);
  };
  check('duplicate key', (expiry, record) => {
    const held = structuredClone(expiry.compactionReturns[0]);
    held.ordinal = 2;
    held.next.compactionsBefore = 1;
    expiry.compactionReturns.push(held);
    expiry.facts.counts['30m'] = 2;
    expiry.facts.truncated = true;
    record.compactionCount = 2;
  });
  check('duplicate ordinal', (expiry) => {
    const held = structuredClone(expiry.compactionReturns[0]);
    held.requestKey = 'other';
    held.next.requestKey = 'other';
    expiry.compactionReturns.push(held);
    expiry.facts.counts['30m'] = 2;
    expiry.facts.truncated = true;
  });
  check('zero support', (expiry) => {
    expiry.facts.counts['30m'] = 0;
    expiry.facts.returns = [];
    expiry.facts.truncated = true;
  });
  check('wrong tier', (expiry) => {
    expiry.compactionReturns[0].verdict.lifetime = '5m';
    expiry.facts.returns = [];
    expiry.facts.truncated = true;
  });
  check('contradictory detail', (expiry) => {
    expiry.facts.returns[0].gapMs++;
  });
  check('duplicate detail', (expiry) => {
    expiry.facts.returns.push(structuredClone(expiry.facts.returns[0]));
    expiry.facts.counts['30m']++;
  });
  check(
    'valid historical totals',
    (expiry) => {
      expiry.facts.truncated = true;
      expiry.facts.returns = [];
      expiry.facts.counts['30m'] += 40;
    },
    true,
  );
});

test('a saved Astra tier bucket reprices from retained request facts after reload', () => {
  const folder = dir();
  const file = path.join(folder, 'tier.jsonl');
  const rows = [
    { type: 'session_meta', payload: { id: 'tier', model_provider: 'openai' } },
    {
      type: 'event_msg',
      payload: {
        type: 'thread_settings_applied',
        thread_settings: { service_tier: 'priority', model_provider_id: 'openai' },
      },
    },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn' } },
    { type: 'turn_context', payload: { turn_id: 'turn', model: 'gpt-6-astra' } },
    {
      type: 'token_usage_record',
      payload: {
        thread_id: 'tier',
        turn_id: 'turn',
        response_id: 'response',
        usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10 },
      },
    },
    {
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10 },
          total_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10 },
        },
      },
    },
  ];
  fs.writeFileSync(
    file,
    rows
      .map((row, index) =>
        JSON.stringify({ ...row, timestamp: new Date(Date.UTC(2026, 8, 26, 0, 0, index)).toISOString() }),
      )
      .join('\n') + '\n',
  );
  const current = indexSpendFile(
    undefined,
    file,
    'workspace',
    createCodexUsageLineReducer,
    Date.UTC(2026, 8, 26, 0, 1),
  ).record;
  assert.equal(current.buckets[0].serviceTier, 'priority');
  saveSpendLedger(folder, 'workspace', [current]);
  const [restored] = loadSpendLedger(folder, 'workspace').files;
  assert.deepEqual(restored.buckets, current.buckets);
  assert.equal(publicProjectSpendPrice(restored.buckets[0])?.dollars, 0.021);
  assert.equal(restored.parserGeneration, PROJECT_SPEND_PARSER_GENERATIONS.codex);
});

test('configured Standard and Fast rates select independently of order', () => {
  for (const [provider, tier, configuredTier] of [
    ['openai', 'priority', 'fast'],
    ['amazon-bedrock', 'priority', 'priority'],
    [null, 'fast', 'fast'],
  ] as const) {
    const [bucket] = aggregateUsageEvents([
      event(stamp('2026-09-01T12:00:00'), {
        provider,
        serviceTier: tier,
        model: 'private-model',
        reportedCost: null,
        usage: { ...usage(), input: 1_000_000, output: 0 },
      }),
    ]);
    const fast = {
      model: 'private-model',
      serviceTier: configuredTier,
      input: 7,
      output: 7,
      source: 'Fast',
      effectiveDate: '2026-01-01',
    };
    const standard = { model: 'private-model', input: 3, output: 3, source: 'Standard', effectiveDate: '2026-08-01' };
    for (const overrides of [
      [fast, standard],
      [standard, fast],
    ]) {
      assert.equal(publicProjectSpendPrice(bucket, overrides)?.dollars, 7);
      assert.equal(
        publicProjectSpendPrice({ ...bucket, serviceTier: provider ? 'default' : 'standard' }, overrides)?.dollars,
        3,
      );
      assert.equal(publicProjectSpendPrice(bucket, [standard]), null);
    }
  }
});

test('parent generation 66 rereads unchanged Claude Standard for configured prices', () => {
  const folder = dir();
  const file = path.join(folder, 'standard.jsonl');
  fs.writeFileSync(
    file,
    JSON.stringify({
      type: 'assistant',
      uuid: 'response',
      timestamp: '2026-10-01T00:00:00Z',
      message: {
        id: 'response',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: 'Complete.' }],
        usage: { input_tokens: 1000, output_tokens: 10, speed: 'standard' },
      },
    }) + '\n',
  );
  const current = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record;
  assert.equal(current.buckets[0].serviceTier, 'standard');
  const staleBuckets = current.buckets.map((bucket) => ({ ...bucket, serviceTier: null }));
  saveSpendLedger(folder, 'w', [
    { ...current, parserGeneration: 66, buckets: staleBuckets, lifetimeBuckets: staleBuckets },
  ]);
  const before = fs.statSync(file);
  const [loaded] = loadSpendLedger(folder, 'w').files;
  const rebuilt = indexSpendFile(loaded, file, 'w', createClaudeUsageLineReducer, 2);
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(rebuilt.record.buckets[0].serviceTier, 'standard');
  saveSpendLedger(folder, 'w', [rebuilt.record]);
  const [restored] = loadSpendLedger(folder, 'w').files;
  assert.equal(
    publicProjectSpendPrice(restored.buckets[0], [
      {
        model: 'claude-sonnet-5-5',
        serviceTier: 'standard',
        input: 7,
        output: 7,
        source: 'Configured',
        effectiveDate: '2026-01-01',
      },
    ])?.dollars,
    0.00707,
  );
  assert.equal(indexSpendFile(restored, file, 'w', createClaudeUsageLineReducer, 3).rebuilt, false);
  assert.equal(fs.statSync(file).size, before.size);
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
});

test('one thread with entries at two paths shows one largest total, joined by its session id', () => {
  const record = (name: string, dollars: number): SpendFileIndex =>
    ({
      file: normalizeSpendFile(name),
      buckets: [{ requests: dollars, reportedCost: dollars, reportedCostBasis: 'list', usage: emptyUsage() }],
    }) as unknown as SpendFileIndex;
  const seven = record('a.jsonl', 7);
  const ten = record('b.jsonl', 10);
  const other = record('other.jsonl', 3);
  const plain = record('c.jsonl', 8);
  const shown = compressedSpendDisplayFiles(
    [plain, other],
    [
      { pairKey: normalizeSpendFile('a.jsonl'), threadId: 'thread', spend: seven, complete: true },
      { pairKey: normalizeSpendFile('b.jsonl'), threadId: 'thread', spend: ten, complete: true },
    ],
    (file) => (file === plain.file ? 'thread' : null),
  );
  assert.deepEqual(
    [...shown].map((file) => file.file).sort(),
    [other.file, ten.file].sort(),
    'the thread counted more than one record',
  );
});

function referenceClaudeCostStateDependencies(
  owner: SessionSpendSource,
  sources: readonly SessionSpendSource[],
  files: readonly SpendFileIndex[],
): SpendFileIndex[] | null {
  const records = new Map(files.map((file) => [file.file, file]));
  const root = normalizeSpendFile(owner.file);
  const children = new Map<string, Set<string>>();
  for (const source of sources) {
    if (source.dispatchedFrom || source.dispatchedVia) continue;
    const child = normalizeSpendFile(source.file);
    const parent = source.nativeParentFile
      ? normalizeSpendFile(source.nativeParentFile)
      : owner.primary !== false && source.sessionId === owner.sessionId && child !== root
        ? root
        : null;
    if (!parent || child === parent) continue;
    const siblings = children.get(parent) ?? new Set<string>();
    siblings.add(child);
    children.set(parent, siblings);
  }
  const keys = [root];
  const seen = new Set(keys);
  for (let at = 0; at < keys.length; at++) {
    for (const child of children.get(keys[at]) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      keys.push(child);
    }
  }
  const dependencies = keys.map((key) => records.get(key));
  const listed = new Set(sources.map((source) => normalizeSpendFile(source.file)));
  // A deleted descendant stays a dependency, whatever parser read it.
  if (
    dependencies.some(
      (file, at) =>
        !file ||
        file.complete === false ||
        (at === 0 && file.missingAt) ||
        file.trailing ||
        file.trailingBytes ||
        (!(at > 0 && (file.missingAt || !listed.has(file.file))) &&
          !spendParserCurrent(file.parserKind, file.parserGeneration)),
    )
  )
    return null;
  return dependencies as SpendFileIndex[];
}

function referenceInvalidateClaudeCostSupplements(
  files: readonly SpendFileIndex[],
  sources: readonly SessionSpendSource[],
): SpendFileIndex[] {
  return files.map((record) => {
    if (!record.costStateSupplement && !record.costStateProgress) return record;
    const owner = sources.find(
      (source) => !source.dispatchedFrom && !source.dispatchedVia && normalizeSpendFile(source.file) === record.file,
    );
    const dependencies = owner && referenceClaudeCostStateDependencies(owner, sources, files);
    const identity = dependencies ? costStateIdentity(dependencies.map(costStateDependency)) : null;
    if (identity === (record.costStateSupplement?.identity ?? record.costStateProgress?.identity)) return record;
    const { costStateSupplement: _supplement, costStateProgress: _progress, ...baseline } = record;
    return baseline;
  });
}

function countSpendNormalizations(action: () => void): number {
  const marker = path.join(dir(), 'normalization-marker');
  const get = Map.prototype.get;
  const caches = new Set<Map<unknown, unknown>>();
  let calls = 0;
  const spy = vi.spyOn(Map.prototype, 'get').mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
    if (key === marker) caches.add(this);
    if (caches.has(this)) calls++;
    return get.call(this, key);
  });
  try {
    normalizeSpendFile(marker);
    calls = 0;
    action();
    return calls;
  } finally {
    spy.mockRestore();
  }
}

function plainSpendIndexHost(makeReducer: UsageReducerFactory<ClaudeUsageReducerState>) {
  const source = fs.readFileSync(path.join(__dirname, 'panelhost.ts'), 'utf8');
  const parsed = ts.createSourceFile('panelhost.ts', source);
  const host = parsed.statements.find(
    (node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'PanelProvider',
  )!;
  const method = host.members.find(
    (node) => ts.isMethodDeclaration(node) && node.name.getText(parsed) === 'indexNextProjectSpendFile',
  )!;
  const compiled = ts.transpileModule(`return class { ${method.getText(parsed)} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const values = {
    fs,
    normalizeSpendFile,
    invalidateSpendFileNormalization,
    ClaudeCostStateQueue,
    createClaudeUsageLineReducer: makeReducer,
    createCodexUsageLineReducer,
    fileRevisionOf,
    isCompressedRollout,
    indexSpendFile,
    spendRecordChangesRail,
    spendRecordHoldsLongLine,
    releaseSpendHeldLine,
  };
  const Host = compileFunction(compiled, Object.keys(values))(...Object.values(values));
  return Object.assign(new Host(), {
    projectSpendRevision: 0,
    projectSpendFiles: [] as SpendFileIndex[],
    sessionSpendSources: [] as SessionSpendSource[],
    invalidateProjectSpendSnapshot() {},
    scheduleProjectSpendSave() {},
    scheduleNextProjectSpendFile() {},
  });
}

for (const pruneEmpty of [true, false]) {
  test.each(['win32', 'darwin', 'linux'] as const)(
    `a returning alias counts one file after its missing record ${pruneEmpty ? 'is pruned' : 'stays'} on %s`,
    (platform) => {
      const folder = dir();
      const target = path.join(folder, 'Target.jsonl');
      const alias = path.join(folder, 'Alias.jsonl');
      const now = Date.now();
      fs.writeFileSync(target, JSON.stringify(event(now, { reportedCost: 5 })) + '\n');
      const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
      const stat = fs.statSync;
      const open = fs.openSync;
      const realpath = fs.realpathSync.native;
      let present = true;
      const unmapped: string[] = [];
      const key = (file: string) => (platform === 'linux' ? file : file.toLowerCase());
      const mapped = (file: fs.PathLike) => {
        const raw = String(file);
        if ([key(alias), key(target)].includes(key(raw))) {
          if (!present) throw Object.assign(new Error('Missing fixture file'), { code: 'ENOENT' });
          return target;
        }
        const relative = path.relative(folder, raw);
        if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) return raw;
        unmapped.push(raw);
        throw new Error(`Unmapped fixture path: ${raw}`);
      };
      const statSpy = vi
        .spyOn(fs, 'statSync')
        .mockImplementation(((file: fs.PathLike, options: any) => stat(mapped(file), options)) as typeof fs.statSync);
      const openSpy = vi
        .spyOn(fs, 'openSync')
        .mockImplementation(((file: fs.PathLike, flags: any) => open(mapped(file), flags)) as typeof fs.openSync);
      const resolveSpy = vi
        .spyOn(fs.realpathSync, 'native')
        .mockImplementation((file: fs.PathLike) => realpath(mapped(file)));
      Object.defineProperty(process, 'platform', { value: platform });
      try {
        const expectedTarget = realpath(target).replace(/\\/g, '/');
        const expected = platform === 'win32' ? expectedTarget.toLowerCase() : expectedTarget;
        const provider = plainSpendIndexHost(reducer);
        provider.projectSpendWorkspace = folder;
        provider.projectSpendStorageDir = folder;
        provider.projectSpendQueued = new Set();
        provider.projectSpendFiles = [indexSpendFile(undefined, target, folder, reducer, now).record];
        assert.equal(normalizeSpendFile(alias), expected);
        const tick = () => {
          provider.projectSpendQueue = [{ file: alias, agent: 'claude', primary: true }];
          provider.indexNextProjectSpendFile();
        };
        present = false;
        tick();
        tick();
        tick();
        assert.ok(
          provider.projectSpendFiles.some((record: SpendFileIndex) => record.missingAt && !record.buckets.length),
        );
        if (pruneEmpty) {
          provider.projectSpendFiles = pruneSpendFiles(provider.projectSpendFiles, now);
          provider.spendRecordsByFile = undefined;
          assert.equal(provider.projectSpendFiles.length, 1);
        }
        present = true;
        tick();
        const records: SpendFileIndex[] = pruneSpendFiles(provider.projectSpendFiles, now);
        assert.equal(records.length, 1, 'one file has multiple records');
        assert.equal(records[0].file, expected);
        assert.equal(
          records.reduce((total, record) => total + spendRecordTotal(record).dollars, 0),
          5,
        );
      } finally {
        Object.defineProperty(process, 'platform', descriptor);
        statSpy.mockRestore();
        openSpy.mockRestore();
        resolveSpy.mockRestore();
        assert.deepEqual(unmapped, []);
      }
    },
  );
}

test('cost-state dependencies and invalidation match the reference across seeded source graphs', () => {
  const folder = dir();
  let seed = 73519;
  const random = (limit: number) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % limit;
  };
  for (let sample = 0; sample < 240; sample++) {
    const names = Array.from({ length: 24 }, (_, at) => normalizeWorkspace(path.join(folder, `${at}.jsonl`)));
    const files = names.map((file, at): SpendFileIndex => ({
      file,
      workspace: folder,
      size: at + 1,
      mtimeMs: 1,
      offset: at + 1,
      trailing: '',
      buckets: [],
      indexedAt: 1,
      parserKind: 'claude',
      parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
      sourceIdentity: `source-${at}`,
    }));
    const sources: SessionSpendSource[] = [
      { sessionId: 'parent', file: names[0], primary: true },
      { sessionId: 'parent', file: names[1], primary: false, nativeParentFile: names[0] },
      { sessionId: 'parent', file: names[2], primary: false },
      { sessionId: 'parent', file: names[3], primary: false, nativeParentFile: names[1] },
      { sessionId: 'shared', file: names[0], primary: false },
      { sessionId: 'dispatch', file: names[4], dispatchedFrom: 'parent', dispatchedVia: 'parent' },
    ];
    for (let at = 0; at < 50; at++) {
      const mode = random(7);
      sources.push({
        sessionId: ['parent', 'shared', 'other'][random(3)],
        file: names[random(names.length)],
        ...(mode === 0 ? {} : { primary: mode === 1 }),
        ...(mode === 2 || mode === 3 ? { nativeParentFile: names[random(names.length)] } : {}),
        ...(mode === 4 ? { dispatchedFrom: 'parent' } : {}),
        ...(mode === 5 ? { dispatchedVia: 'parent' } : {}),
      });
    }
    if (sample % 3 === 0) {
      const at = random(files.length);
      Object.assign(
        files[at],
        [
          { complete: false },
          { missingAt: 1 },
          { trailing: 'unfinished' },
          { trailingBytes: 'YQ==' },
          { parserGeneration: 0 },
          { missingAt: 0 },
        ][random(6)],
      );
    }
    if (sample % 5 === 0) files.push({ ...files[0], size: 99 });
    if (sample % 7 === 0) files.splice(random(files.length), 1);
    const shared = new ClaudeCostStateDependencyIndex(sources, files);
    for (const record of files)
      assert.equal(
        shared.firstRecordIndex(record.file),
        files.findIndex((file) => file.file === record.file),
      );
    for (const owner of sources) {
      const expected = referenceClaudeCostStateDependencies(owner, sources, files);
      const actual = shared.dependencies(owner);
      assert.deepEqual(actual, expected, `sample ${sample}`);
      if (expected && actual) {
        expected.forEach((file, at) => assert.equal(actual[at], file));
        assert.equal(
          costStateIdentity(actual.map(costStateDependency)),
          costStateIdentity(expected.map(costStateDependency)),
        );
      }
    }
    for (const record of files) {
      const owner = sources.find(
        (source) => !source.dispatchedFrom && !source.dispatchedVia && normalizeSpendFile(source.file) === record.file,
      );
      const dependencies = owner && referenceClaudeCostStateDependencies(owner, sources, files);
      const identity = dependencies ? costStateIdentity(dependencies.map(costStateDependency)) : 'unmatched';
      if (random(2))
        record.costStateSupplement = {
          identity,
          dependencies: [],
          snapshots: [],
          dated: [],
          lifetime: [],
          lifetimeAllocations: [],
          datedAllocations: [],
        };
      else record.costStateProgress = { identity, dependencies: [] } as unknown as ClaudeCostProgress;
      if (random(3) === 0) {
        if (record.costStateSupplement) record.costStateSupplement.identity = 'stale';
        else record.costStateProgress!.identity = 'stale';
      }
    }
    const expected = referenceInvalidateClaudeCostSupplements(files, sources);
    const actual = invalidateClaudeCostSupplements(files, sources);
    assert.deepEqual(actual, expected, `invalidation sample ${sample}`);
    expected.forEach((record, at) => assert.equal(actual[at] === files[at], record === files[at]));
    const replacement = { ...files[0], size: files[0].size + 1 };
    files[0] = replacement;
    assert.deepEqual(shared.dependencies(sources[0]), referenceClaudeCostStateDependencies(sources[0], sources, files));
  }
});

test('cost-state invalidation bounds normalizations across 200 supplemental files', () => {
  const folder = dir();
  const sources = Array.from({ length: 2000 }, (_, at) => ({
    sessionId: `session-${at}`,
    file: normalizeWorkspace(path.join(folder, `${at}.jsonl`)),
    primary: true,
  }));
  const files = sources.slice(0, 200).map((source): SpendFileIndex => ({
    file: source.file,
    workspace: folder,
    size: 1,
    mtimeMs: 1,
    offset: 1,
    trailing: '',
    buckets: [],
    indexedAt: 1,
    parserKind: 'claude',
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    costStateProgress: { identity: 'stale', dependencies: [] } as unknown as ClaudeCostProgress,
  }));
  const calls = countSpendNormalizations(() => {
    assert.equal(invalidateClaudeCostSupplements(files, sources).filter((file) => file.costStateProgress).length, 0);
  });
  assert.ok(calls <= sources.length * 3, `${calls} normalizations for ${sources.length} sources`);
});

const costQueueEffects = { recordChanged() {}, sourcesChanged() {}, withheld() {} };

test('Claude cost-state queue admission and child supplement reoffers bound source normalizations', () => {
  const folder = dir();
  const sources: SessionSpendSource[] = Array.from({ length: 2000 }, (_, at) => ({
    sessionId: `session-${at}`,
    file: path.join(folder, `${at}.jsonl`),
    primary: true,
  }));
  for (let at = 1; at < 200; at++)
    sources.push({ sessionId: 'child', file: sources[0].file, nativeParentFile: sources[at].file, primary: false });
  const files = sources.slice(0, 200).map((source): SpendFileIndex => ({
    ...dollarRecord(source.file, 1),
    parserKind: 'claude',
    parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
    parserState: { costState: { snapshots: [{}] } },
  }));
  const reconcile = vi
    .spyOn(claudeAccounting, 'reconcileClaudeCostState')
    .mockImplementation((_capture, dependencies) => ({
      complete: true,
      progress: {} as ClaudeCostProgress,
      supplement: {
        identity: costStateIdentity(dependencies.map(costStateDependency)),
      } as claudeAccounting.ClaudeCostSupplement,
    }));
  const queue = new ClaudeCostStateQueue();
  const calls = countSpendNormalizations(() => assert.equal(queue.advance(files, sources, costQueueEffects), true));
  assert.equal(reconcile.mock.calls.length, 1);
  assert.ok(files[0].costStateSupplement);
  assert.equal(queue['owners'].size, 200);
  assert.equal(queue['pending']?.length, 200);
  assert.ok(calls <= sources.length * 3, `${calls} normalizations for ${sources.length} sources`);
});

test('Claude cost-state slices match the reference through replacements and earlier-owner reoffers', () => {
  const folder = dir();
  const raw = (name: string) => path.join(folder, 'nested') + path.sep + '..' + path.sep + `${name}.jsonl`;
  const sources: SessionSpendSource[] = [
    { sessionId: 'parent', file: raw('parent'), primary: true },
    { sessionId: 'child', file: raw('child'), primary: true, nativeParentFile: raw('parent') },
  ];
  assert.notEqual(sources[0].file, normalizeSpendFile(sources[0].file));
  const build = () => {
    const copies = sources.map((source) => ({ ...source }));
    const files = copies.map((source) => ({
      ...dollarRecord(normalizeSpendFile(source.file), 1),
      parserKind: 'claude' as const,
      parserGeneration: PROJECT_SPEND_PARSER_GENERATIONS.claude,
      parserState: { costState: { snapshots: [{}] } },
      costStateSupplement: { identity: 'stale' } as claudeAccounting.ClaudeCostSupplement,
    })) as SpendFileIndex[];
    return { queue: new ClaudeCostStateQueue(), files, sources: copies, reads: [] as (readonly SpendFileIndex[])[] };
  };
  const actual = build();
  const expected = build();
  let current = actual;
  const prototype = ClaudeCostStateDependencyIndex.prototype;
  const { firstRecordIndex, dependencies } = prototype;
  vi.spyOn(prototype, 'firstRecordIndex').mockImplementation(function (this: ClaudeCostStateDependencyIndex, key) {
    return current === actual ? firstRecordIndex.call(this, key) : current.files.findIndex((file) => file.file === key);
  });
  vi.spyOn(prototype, 'dependencies').mockImplementation(function (this: ClaudeCostStateDependencyIndex, owner) {
    return current === actual
      ? dependencies.call(this, owner)
      : referenceClaudeCostStateDependencies(owner, current.sources, current.files);
  });
  vi.spyOn(claudeAccounting, 'reconcileClaudeCostState').mockImplementation((_capture, files) => {
    current.reads.push(files);
    const complete = current.reads.length > 1;
    return {
      complete,
      progress: {} as ClaudeCostProgress,
      ...(complete
        ? {
            supplement: {
              identity: costStateIdentity(files.map(costStateDependency)),
            } as claudeAccounting.ClaudeCostSupplement,
          }
        : {}),
    };
  });
  const checkTick = () => {
    current = actual;
    const more = actual.queue.advance(actual.files, actual.sources, costQueueEffects);
    current = expected;
    assert.equal(more, expected.queue.advance(expected.files, expected.sources, costQueueEffects));
    assert.deepEqual(actual.files, expected.files);
    assert.deepEqual(actual.queue['pending'], expected.queue['pending']);
    assert.deepEqual(actual.reads, expected.reads);
  };
  const original = [...actual.files];
  checkTick();
  assert.notEqual(actual.reads[0][0], original[1], 'admission keeps a stale record in the dependency index');
  assert.equal(actual.reads[0][0].costStateSupplement, undefined);
  const parentKey = normalizeSpendFile(sources[0].file);
  for (const state of [actual, expected]) {
    state.sources = sources.map((source) => ({ ...source }));
    state.files[0] = {
      ...state.files[0],
      costStateSupplement: {
        identity: costStateIdentity(state.files.map(costStateDependency)),
      } as claudeAccounting.ClaudeCostSupplement,
    };
    assert.notEqual(state.queue['owners'].get(parentKey)?.owner, state.sources[0]);
  }
  const beforeReoffer = actual.files[0];
  checkTick();
  const replacement = actual.files[0];
  assert.notEqual(replacement, beforeReoffer);
  assert.equal(replacement.costStateSupplement, undefined);
  assert.deepEqual(actual.queue['pending'], [parentKey]);
  checkTick();
  assert.equal(actual.reads[2][0], replacement, 'the parent slice reads the replacement from the reoffer');
  assert.equal(actual.reads[2][1], actual.files[1]);
  assert.ok(actual.reads[2][1].costStateSupplement);
  checkTick();
});

test('GPT-6.2 and GPT-6.3 unchanged sources rebuild literal spend generation request bands', () => {
  for (const [model, generation, expected] of [
    ['gpt-6.2-sol', 69, 1.882004],
    ['gpt-6.2-astra', 69, 7.528016],
    ['gpt-6.3-astra', 70, 7.528016],
  ] as const) {
    const root = dir();
    const file = path.join(root, 'gpt62.jsonl');
    const at = '2026-11-18T00:00:00Z';
    const records = [
      { type: 'session_meta', timestamp: at, payload: { id: 'gpt62', model_provider: 'openai' } },
      ...[272000, 272001].flatMap((input, i) => [
        { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id: `turn-${i}` } },
        { type: 'turn_context', timestamp: at, payload: { turn_id: `turn-${i}`, model } },
        {
          type: 'event_msg',
          timestamp: at,
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: {
                input_tokens: input,
                output_tokens: 10000,
                cached_input_tokens: 0,
                total_tokens: input + 10000,
              },
            },
          },
        },
        { type: 'event_msg', timestamp: at, payload: { type: 'task_complete', turn_id: `turn-${i}` } },
      ]),
    ];
    fs.writeFileSync(
      file,
      records.map((record) => JSON.stringify(record)).join(String.fromCharCode(10)) + String.fromCharCode(10),
    );
    const indexed = indexSpendFile(undefined, file, 'w', createCodexUsageLineReducer, 1).record;
    const unbanded = {
      ...indexed.buckets[0],
      contextBand: null,
      contextWindow: null,
      requests: 2,
      usage: { ...indexed.buckets[0].usage, requests: 2, input: 544001, output: 20000, byContextBand: undefined },
    };
    const stale = { ...indexed, parserGeneration: generation, buckets: [unbanded], lifetimeBuckets: [unbanded] };
    saveSpendLedger(root, 'w', [stale]);
    const saved = loadSpendLedger(root, 'w').files[0];
    assert.ok(saved, 'the saved ledger lost its source');
    assert.equal(indexSpendFile(stale, file, 'w', createCodexUsageLineReducer, 2).rebuilt, true);
    const before = fs.statSync(file);
    const rebuilt = indexSpendFile(saved, file, 'w', createCodexUsageLineReducer, 2);
    assert.equal(rebuilt.rebuilt, true);
    assert.deepEqual(rebuilt.record.buckets.map((bucket) => bucket.contextBand).sort(), ['long', 'short']);
    const total = rebuilt.record.buckets.reduce((sum, bucket) => sum + publicProjectSpendPrice(bucket)!.dollars, 0);
    assert.ok(Math.abs(total - expected) < 1e-12, String(total));
    assert.equal(fs.statSync(file).size, before.size);
    assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
  }
});

test('GPT-6.2 and GPT-6.3 advisor requests rebuild literal Claude spend generation 70 bands', () => {
  const root = dir();
  const file = path.join(root, 'advisor.jsonl');
  const records = [
    advisorProbeRecords()[0],
    ...advisorResponseRecords({
      iterations: [
        advisorIteration({ input_tokens: 1 }),
        advisorIteration({ type: 'advisor_message', model: 'gpt-6.2-sol', input_tokens: 272000 }),
        advisorIteration({ type: 'advisor_message', model: 'gpt-6.2-astra', input_tokens: 272001 }),
        advisorIteration({ type: 'advisor_message', model: 'gpt-6.3-astra', input_tokens: 272001 }),
      ],
    }),
  ];
  fs.writeFileSync(
    file,
    records.map((record) => JSON.stringify(record)).join(String.fromCharCode(10)) + String.fromCharCode(10),
  );
  const current = indexSpendFile(undefined, file, 'w', createClaudeUsageLineReducer, 1).record;
  const stale = {
    ...current,
    parserGeneration: 70,
    buckets: current.buckets.map((bucket) => ({ ...bucket, contextBand: null })),
  };
  const rebuilt = indexSpendFile(stale, file, 'w', createClaudeUsageLineReducer, 2);
  assert.equal(rebuilt.rebuilt, true);
  const advisors = rebuilt.record.buckets.filter((bucket) => bucket.model?.startsWith('gpt-6.'));
  assert.deepEqual(advisors.map((bucket) => [bucket.model, bucket.contextBand]).sort(), [
    ['gpt-6.2-astra', 'long'],
    ['gpt-6.2-sol', 'short'],
    ['gpt-6.3-astra', 'long'],
  ]);
});

test('GPT-6.2 recorded prototype-property tiers leave neighboring Project cost priced', () => {
  for (const tier of ['constructor', 'toString', '__proto__']) {
    const root = dir();
    const file = path.join(root, 'unknown-tier.jsonl');
    const at = '2026-11-18T12:00:00Z';
    const rows = [
      { type: 'session_meta', payload: { id: 'unknown-tier', model_provider: 'amazon-bedrock' } },
      ...['default', tier].flatMap((serviceTier, i) => [
        { type: 'event_msg', payload: { type: 'task_started', turn_id: `turn-${i}` } },
        {
          type: 'event_msg',
          payload: { type: 'thread_settings_applied', thread_settings: { service_tier: serviceTier } },
        },
        { type: 'turn_context', payload: { turn_id: `turn-${i}`, model: 'openai.gpt-6.2-astra' } },
        {
          type: 'event_msg',
          payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } },
        },
        { type: 'event_msg', payload: { type: 'task_complete', turn_id: `turn-${i}` } },
      ]),
    ];
    fs.writeFileSync(file, rows.map((row) => JSON.stringify({ ...row, timestamp: at })).join('\n') + '\n');
    const record = indexSpendFile(undefined, file, root, createCodexUsageLineReducer, Date.parse(at), {
      now: () => 0,
    }).record;
    const unknown = record.buckets.find((bucket) => bucket.serviceTier === tier)!;
    assert.ok(unknown, tier);
    assert.equal(publicProjectSpendPrice(unknown), null, tier);
    const window = prepareProjectSpendView([record], publicProjectSpendPrice, { now: Date.parse(at) }).windows[0];
    assert.ok(Math.abs(window.dollars! - 0.00132) < 1e-12, `${tier}: ${window.dollars}`);
    assert.equal(window.status, 'atLeast', tier);
  }
});

test('a ledger that an older build saves before it rebuilds keeps the cost of a deleted session', () => {
  const folder = dir();
  const file = path.join(folder, 'kept.jsonl');
  const session = fs
    .readFileSync(path.join(__dirname, '..', '..', 'test', 'fixtures', 'bedrock-tool-calls.jsonl'), 'utf8')
    .replaceAll('us.anthropic.', '')
    .replaceAll('msg_bdrk_', 'msg_');
  fs.writeFileSync(file, session);
  const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
  const indexed = indexSpendFile(undefined, file, 'w', claude, 1).record;
  const gone = path.join(folder, 'deleted.jsonl');
  const deleted = { ...indexed, file: normalizeSpendFile(gone) };
  const partial = { ...indexed, file: normalizeSpendFile(path.join(folder, 'partial.jsonl')), complete: false };
  const marked = { ...indexed, file: normalizeSpendFile(path.join(folder, 'marked.jsonl')), missingAt: 1 };
  const rollout = path.join(folder, 'rollout.jsonl');
  const timestamp = '2026-09-24T00:08:04.503Z';
  fs.writeFileSync(
    rollout,
    [
      { type: 'session_meta', timestamp, payload: { id: 'codex', model_provider: 'openai' } },
      { type: 'turn_context', timestamp, payload: { turn_id: 'turn', model: 'gpt-6-astra' } },
      {
        type: 'event_msg',
        timestamp,
        payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, output_tokens: 100 } } },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const codex = indexSpendFile(undefined, rollout, 'w', createCodexUsageLineReducer, 1).record;
  const storage = dir();
  // A record that differs from its copy in `files` is saved in full in the second list.
  saveSpendLedger(
    storage,
    'w',
    [indexed, deleted, partial, marked, codex],
    [indexed, { ...deleted, indexedAt: 0 }, { ...partial, complete: true, indexedAt: 0 }],
  );
  const figures = (ledger: ReturnType<typeof loadSpendLedger>) =>
    [ledger.files, ledger.completeFiles].map((list) =>
      prepareProjectSpendView(list, publicProjectSpendPrice, { now: stamp('2026-09-24T12:00:00Z') }).windows.map(
        (window) => window.display,
      ),
    );
  const current = loadSpendLedger(storage, 'w');
  assert.equal(current.files.length, 5);
  assert.equal(current.completeFiles.length, 3);
  for (const record of [...current.files, ...current.completeFiles]) assert.ok(record.parserState);
  const before = figures(current);
  assert.ok(before.every((list) => list.some((display) => display.includes('$'))));

  // This loader, given the generation before each current one, stands in for an older build. It drops the parser state
  // and keeps the generation.
  const older = parseSpendLedger(
    JSON.parse(fs.readFileSync(spendLedgerFile(storage, 'w'), 'utf8')),
    normalizeWorkspace('w'),
    (kind, generation) =>
      (kind === 'claude' || kind === 'codex') && generation === PROJECT_SPEND_PARSER_GENERATIONS[kind] - 1,
    normalizeWorkspace,
  )!;
  saveSpendLedger(storage, 'w', older.files, older.completeFiles);

  const loaded = loadSpendLedger(storage, 'w');
  const records = [...loaded.files, ...loaded.completeFiles];
  assert.equal(records.length, 8, 'this build discarded the ledger');
  assert.deepEqual(figures(loaded), before);
  for (const record of records) {
    const saved = record.parserKind === 'codex' ? codex : indexed;
    assert.deepEqual(record.lifetimeBuckets, JSON.parse(JSON.stringify(saved.lifetimeBuckets)));
    assert.equal(record.parserGeneration, 0);
    assert.equal(record.parserState, undefined);
  }

  // The stale form stays the same over a save, so a start with nothing to read writes the same text.
  saveSpendLedger(storage, 'w', loaded.files, loaded.completeFiles);
  const text = fs.readFileSync(spendLedgerFile(storage, 'w'), 'utf8');
  const again = loadSpendLedger(storage, 'w');
  assert.deepEqual(again, loaded);
  saveSpendLedger(storage, 'w', again.files, again.completeFiles);
  assert.equal(fs.readFileSync(spendLedgerFile(storage, 'w'), 'utf8'), text);

  const [kept, lost] = again.files;
  const reread = indexSpendFile(kept, file, 'w', claude, 2);
  assert.equal(reread.rebuilt, true);
  assert.equal(reread.record.parserGeneration, PROJECT_SPEND_PARSER_GENERATIONS.claude);
  assert.equal(indexSpendFile(reread.record, file, 'w', claude, 3).changed, false);
  const missing = indexSpendFile(lost, gone, 'w', claude, 2).record;
  assert.deepEqual(missing.lifetimeBuckets, lost.lifetimeBuckets);
  const later = indexSpendFile(missing, gone, 'w', claude, 3);
  assert.equal(later.changed, false);
  saveSpendLedger(storage, 'w', [reread.record, later.record]);
  assert.deepEqual(loadSpendLedger(storage, 'w').files[1].lifetimeBuckets, lost.lifetimeBuckets);
});

// Indexes a session and reconciles its own cost-state counters, as the supplemental queue does.
function reconciledBedrockSession(session: string) {
  const file = path.join(dir(), 'bedrock.jsonl');
  fs.writeFileSync(file, session);
  const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
  const indexed = indexSpendFile(undefined, file, 'w', claude, 1).record;
  const capture = (indexed.parserState as ClaudeUsageReducerState).costState!;
  const result = reconcileClaudeCostState(capture, [indexed], claude as never);
  assert.equal(result.complete, true);
  return { ...indexed, costStateProgress: result.progress, costStateSupplement: result.supplement! };
}

const bedrockSession = () =>
  fs.readFileSync(path.join(__dirname, '..', '..', 'test', 'fixtures', 'bedrock-tool-calls.jsonl'), 'utf8');

test('a Bedrock session does not count its cost-state usage a second time', () => {
  const record = reconciledBedrockSession(bedrockSession());
  const { costStateSupplement: supplement, ...recorded } = record;
  assert.deepEqual(familyFigures([record]), familyFigures([recorded]));
  assert.deepEqual([supplement.lifetime, supplement.dated], [[], []]);
});

// The fixture's session with its counters spread over `keys`, and 1000 output tokens that no request records.
function bedrockGapSession(keys: readonly string[]): string {
  return bedrockSession()
    .split('\n')
    .map((line) => {
      if (!line.startsWith('{"type":"cost-state"')) return line;
      const state = JSON.parse(line) as { modelUsage: Record<string, Record<string, number>> };
      const [counters] = Object.values(state.modelUsage);
      state.modelUsage = Object.fromEntries(
        keys.map((key, at) => [
          key,
          Object.fromEntries(
            Object.entries(counters).map(([field, count]) => [
              field,
              Math.floor(count / keys.length) +
                (at === 0 ? (count % keys.length) + (field === 'outputTokens' ? 1000 : 0) : 0),
            ]),
          ),
        ]),
      );
      return JSON.stringify(state);
    })
    .join('\n');
}

test('a Bedrock cost-state gap takes the class of the profile that its key names', () => {
  const cases: [string[], string | null, boolean][] = [
    [['us.anthropic.claude-opus-5-5[1m]'], 'bedrock-regional', false],
    [['us-gov.anthropic.claude-opus-5-5'], 'bedrock-govcloud', false],
    [['global.anthropic.claude-opus-5-5'], null, false],
    [['anthropic.claude-opus-5-5'], null, false],
    [['claude-opus-5-5'], null, false],
    [['us.anthropic.claude-opus-5-5-v1:0'], 'bedrock-regional', false],
    [['arn:aws:bedrock:us-east-1:1:inference-profile/global.anthropic.claude-opus-5-5'], null, false],
    [['global.anthropic.claude-opus-5-5', 'anthropic.claude-opus-5-5'], null, false],
    [['arn:aws:bedrock:us-east-1:1:inference-profile/us.anthropic.claude-opus-5-5'], 'bedrock-regional', false],
    [['us.anthropic.claude-opus-5-5', 'us.anthropic.claude-opus-5-5-20260101-v1:0'], 'bedrock-regional', false],
    [['us.anthropic.claude-opus-5-5', 'eu.anthropic.claude-opus-5-5'], 'bedrock-regional', false],
    // A gap across classes has no price.
    [['us.anthropic.claude-opus-5-5', 'global.anthropic.claude-opus-5-5'], null, true],
  ];
  for (const [keys, inferenceClass, incomplete] of cases) {
    const { lifetime, dated } = reconciledBedrockSession(bedrockGapSession(keys)).costStateSupplement;
    for (const buckets of [lifetime, dated])
      assert.deepEqual(
        buckets.map((bucket) => [
          bucket.model,
          bucket.inferenceClass,
          bucket.incomplete,
          bucket.usage.input,
          bucket.usage.output,
          bucket.usage.cacheRead,
        ]),
        [['claude-opus-5-5', inferenceClass, incomplete, 0, 1000, 0]],
        keys.join(' '),
      );
  }
});

// The ledger needs only the price class of a request. An older build returns an empty ledger when a parser state that it
// reads holds a key that it does not know at the top level.
test('a saved ledger and its unfinished parser states hold no Bedrock region', () => {
  // A child with its own cost-state record waits for its own supplement first.
  const requested = bedrockSession()
    .split('\n')
    .filter((line) => !line.startsWith('{"type":"cost-state"'))
    .map((line) =>
      line.replace('"type":"assistant"', '"requestedModel":"us.anthropic.claude-opus-5-5","type":"assistant"'),
    )
    .join('\n');
  const child = (state: Parameters<typeof createClaudeUsageLineReducer>[0]) =>
    createClaudeUsageLineReducer(state, { childTranscript: true });
  const file = path.join(dir(), 'child.jsonl');
  fs.writeFileSync(file, requested);
  // The first slice ends after the first record of a response.
  const lines = requested.split('\n');
  const answered = lines.findIndex((line) => line.includes('"type":"assistant"')) + 1;
  const maxBytes = Buffer.byteLength(lines.slice(0, answered).join('\n') + '\n');
  const budget = { maxBytes, maxMilliseconds: Number.POSITIVE_INFINITY };
  const middle = indexSpendFile(undefined, file, 'w', child, 1, budget).record;
  const end = indexSpendFile(undefined, file, 'w', child, 1).record;
  assert.equal(middle.complete, false);
  const parent = path.join(dir(), 'parent.jsonl');
  fs.writeFileSync(parent, bedrockSession());
  const owner = indexSpendFile(undefined, parent, 'w', createClaudeUsageLineReducer, 1).record;
  const capture = (owner.parserState as ClaudeUsageReducerState).costState!;
  const progressOf = (limits: object) =>
    reconcileClaudeCostState(
      capture,
      [owner, end],
      (state) =>
        createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
          childTranscript: true,
          retainAllRequests: true,
        }),
      undefined,
      { maxMilliseconds: Number.POSITIVE_INFINITY, ...limits },
    );
  const unfinished = progressOf({ maxBytes });
  assert.equal(unfinished.complete, false);
  assert.ok(unfinished.progress.reducer, 'the replay stopped without a reducer state');
  const finished = progressOf({});
  const records = [
    middle,
    { ...owner, costStateProgress: unfinished.progress },
    {
      ...owner,
      file: normalizeSpendFile(path.join(dir(), 'done.jsonl')),
      costStateProgress: finished.progress,
      costStateSupplement: finished.supplement!,
    },
  ];
  const storage = dir();
  saveSpendLedger(storage, 'w', records);
  const text = fs.readFileSync(spendLedgerFile(storage, 'w'), 'utf8');
  assert.ok(text.includes('"inferenceClass":"bedrock-regional"'));
  assert.equal(text.includes('bedrockProfile'), false);
  const saved = JSON.parse(text).files as SpendFileIndex[];
  const states = [saved[0].parserState, saved[1].costStateProgress!.reducer] as ClaudeUsageReducerState[];
  for (const state of states) {
    const [request] = Object.values(state.requestEvents!);
    assert.deepEqual(Object.keys(request).sort(), [
      'agent',
      'billingClass',
      'cacheLifetime',
      'compactionsBefore',
      'contextBand',
      'contextTokens',
      'contextWindow',
      'effort',
      'inferenceClass',
      'model',
      'provider',
      'reportedCost',
      'requestKey',
      'serviceTier',
      'timestamp',
      'toolListVersion',
      'usage',
      'visibleTurnId',
    ]);
    assert.deepEqual(Object.keys(state.lastRequest!).sort(), [
      'at',
      'cacheRead',
      'cacheWrite',
      'inferenceClass',
      'lifetime',
      'model',
      'serviceTier',
      'tokens',
    ]);
  }
  assert.equal(loadSpendLedger(storage, 'w').files.length, 3);
});

test('a saved Bedrock supplement keeps its class in a form that older builds accept', () => {
  for (const profile of ['us', 'us-gov']) {
    const record = reconciledBedrockSession(bedrockGapSession([`${profile}.anthropic.claude-opus-5-5`]));
    const storage = dir();
    saveSpendLedger(storage, 'w', [record]);
    const text = fs.readFileSync(spendLedgerFile(storage, 'w'), 'utf8');
    const saved = JSON.parse(text).files[0].costStateSupplement;
    // An older build rebuilds these buckets from the allocations, without a class.
    assert.deepEqual(saved.lifetime, JSON.parse(JSON.stringify(saved.lifetimeAllocations.map(plainAllocationBucket))));
    const [loaded] = loadSpendLedger(storage, 'w').files;
    assert.deepEqual(loaded.costStateSupplement, JSON.parse(JSON.stringify(record.costStateSupplement)));
    // A loaded record has its own key order, so the two texts compare as values.
    saveSpendLedger(storage, 'w', [loaded]);
    assert.deepEqual(JSON.parse(fs.readFileSync(spendLedgerFile(storage, 'w'), 'utf8')), JSON.parse(text));
  }
});

const plainAllocationBucket = ({ bedrockClass: _class, ...allocation }: claudeAccounting.Allocation) =>
  materializeCostAllocation(allocation);

test('a Bedrock counter key matches the recorded model in each form, and other ids stay as before', () => {
  const haiku = 'claude-haiku-4-5';
  for (const [key, model] of [
    ['us.anthropic.claude-haiku-4-5-20251001-v1:0', haiku],
    ['anthropic.claude-haiku-4-5-v1:0', haiku],
    ['arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0', haiku],
    // An application inference profile names no model, and an id without a profile keeps its suffix.
    ['arn:aws:bedrock:us-east-1:1:application-inference-profile/ab12', null],
    ['claude-haiku-4-5-v1:0', null],
  ] as const)
    assert.equal(costModelIdentity(key), model ?? normalizeModelIdentity(key), key);
});

test('a Bedrock cost-state gap ignores a profile counter that did not grow', () => {
  const session = bedrockGapSession(['us.anthropic.claude-opus-5-5', 'global.anthropic.claude-opus-5-5']);
  const line = session.split('\n').find((text) => text.startsWith('{"type":"cost-state"'))!;
  const state = JSON.parse(line) as { modelUsage: Record<string, Record<string, number>> };
  state.modelUsage['us.anthropic.claude-opus-5-5'].outputTokens += 500;
  const { lifetime } = reconciledBedrockSession(`${session.trimEnd()}\n${JSON.stringify(state)}\n`).costStateSupplement;
  assert.deepEqual(
    lifetime.map((bucket) => [bucket.inferenceClass, bucket.incomplete, bucket.usage.output]),
    [
      [null, true, 1000],
      ['bedrock-regional', false, 500],
    ],
  );
});

test('a Bedrock supplement never makes the saved ledger unreadable', () => {
  const record = reconciledBedrockSession(bedrockGapSession(['us.anthropic.claude-opus-5-5']));
  const storage = dir();
  const reload = (changed: SpendFileIndex) => {
    saveSpendLedger(storage, 'w', [changed]);
    const [loaded] = loadSpendLedger(storage, 'w').files;
    assert.ok(loaded, 'the saved ledger was rejected on load');
    return loaded.costStateSupplement!;
  };
  // A class from a later build has no price here.
  const later = structuredClone(record);
  for (const item of later.costStateSupplement.lifetimeAllocations) item.bedrockClass = 'bedrock-new' as never;
  later.costStateSupplement.lifetime = later.costStateSupplement.lifetimeAllocations.map(plainAllocationBucket);
  assert.equal(reload(later).lifetime[0].incomplete, true);
  // A counter key with the name of the record's field stays a counter.
  const named = structuredClone(record);
  const capture = (named.parserState as ClaudeUsageReducerState).costState!;
  capture.snapshots[0].models.costStateSupplement = { output: 1 };
  assert.ok(reload(named).lifetime.length);
  // Two counters whose sum passes the safe integer limit.
  const huge = bedrockGapSession(['us.anthropic.claude-opus-5-5', 'eu.anthropic.claude-opus-5-5']).replace(
    /"outputTokens":\d+/g,
    `"outputTokens":${Number.MAX_SAFE_INTEGER}`,
  );
  reload(reconciledBedrockSession(huge));
});

// A parent and its native child, each with its own cost-state counters. The `gaps` are output tokens that no request
// records, and the parent's counter also holds all of the child's usage.
function bedrockFamily(parentGap: number, childGap: number) {
  const folder = dir();
  const session = (gap: number, requests: number) =>
    bedrockSession()
      .split('\n')
      .map((line) => {
        if (!line.startsWith('{"type":"cost-state"')) return line;
        const state = JSON.parse(line) as { modelUsage: Record<string, Record<string, number>> };
        for (const counters of Object.values(state.modelUsage)) {
          for (const field of Object.keys(counters)) counters[field] *= requests;
          counters.outputTokens += gap;
        }
        return JSON.stringify(state);
      })
      .join('\n');
  const parent = path.join(folder, 'parent.jsonl');
  const child = path.join(folder, 'child.jsonl');
  fs.writeFileSync(parent, session(parentGap + childGap, 2));
  fs.writeFileSync(child, session(childGap, 1).replaceAll('msg_bdrk_', 'msg_bdrk_child'));
  const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
  const sources: SessionSpendSource[] = [
    { sessionId: 's', file: parent, primary: true },
    { sessionId: 's', file: child, primary: false, nativeParentFile: parent },
  ];
  const files = sources.map((source) => indexSpendFile(undefined, source.file, 'w', claude, 1).record);
  return { sources, files };
}

// Runs the supplemental queue until it has no work, and returns its number of turns.
function drainCostQueue(files: SpendFileIndex[], sources: SessionSpendSource[], queue = new ClaudeCostStateQueue()) {
  let turns = 0;
  while (turns < 50 && queue.advance(files, sources, costQueueEffects)) turns++;
  assert.ok(turns < 50, 'the queue never finishes');
  return turns;
}

const familyFigures = (files: SpendFileIndex[]) =>
  prepareProjectSpendView(files, publicProjectSpendPrice, { now: stamp('2026-09-24T12:00:00Z') }).windows.map(
    (window) => window.display,
  );

test('an update keeps a doubled Bedrock figure until the queue replaces it with the true one', () => {
  for (const [parentGap, childGap] of [
    [2000, 1000],
    [3000, 5000],
  ]) {
    const { sources, files } = bedrockFamily(parentGap, childGap);
    const fresh = structuredClone(files);
    drainCostQueue(fresh, sources);
    // An older build compares each counter key with its profile prefix.
    const older = [
      vi.spyOn(modelIdentity, 'costModelIdentity').mockImplementation(normalizeModelIdentity),
      vi.spyOn(modelIdentity, 'bedrockModelOf').mockReturnValue(null),
    ];
    drainCostQueue(files, sources);
    const doubled = familyFigures(files);
    const storage = dir();
    saveSpendLedger(storage, 'w', files);
    for (const spy of older) spy.mockRestore();
    assert.ok(doubled[0].startsWith('At least'), doubled[0]);

    const loaded = loadSpendLedger(storage, 'w').files;
    assert.deepEqual(familyFigures(loaded), doubled);
    const truth = familyFigures(fresh);
    // The parent waits for its child, whose saved totals are not replaced yet.
    const [parent] = loaded;
    const capture = (parent.parserState as ClaudeUsageReducerState).costState!;
    const early = reconcileClaudeCostState(
      capture,
      loaded,
      (state) => createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined),
      parent.costStateProgress && structuredClone(parent.costStateProgress),
    );
    assert.equal(early.complete, false);
    const dollars = (display: string) => Number(display.slice(display.indexOf('$') + 1));
    const queue = new ClaudeCostStateQueue();
    for (let turns = 0; turns < 50 && queue.advance(loaded, sources, costQueueEffects); turns++) {
      const [shown] = familyFigures(loaded);
      assert.ok(shown.startsWith('At least') || dollars(shown) >= dollars(truth[0]), shown);
    }
    assert.deepEqual(familyFigures(loaded), truth, `${parentGap} ${childGap}`);
    assert.equal(drainCostQueue(loaded, sources), 0);
  }
});

test('the cost-state queue leaves an owner whose file differs from its record until a record changes', () => {
  for (const changed of [0, 1]) {
    const { sources, files } = bedrockFamily(2000, 1000);
    // The history limit skips the source, so its record stays as it is.
    fs.utimesSync(sources[changed].file, new Date(1), new Date(1));
    const queue = new ClaudeCostStateQueue();
    assert.ok(drainCostQueue(files, sources, queue) <= 3);
    assert.equal(drainCostQueue(files, sources, queue), 0);
    // A later pass does not try a file that differs from its record.
    queue.reset();
    assert.equal(drainCostQueue(files, sources, queue), 0);
    const claude: UsageReducerFactory<ClaudeUsageReducerState> = (state) => createClaudeUsageLineReducer(state);
    files[changed] = indexSpendFile(files[changed], sources[changed].file, 'w', claude, 2).record;
    // The host resets the queue when the index changes a record.
    queue.reset();
    drainCostQueue(files, sources, queue);
    assert.ok(files[0].costStateSupplement);
    // Another workspace offers none of these records.
    fs.utimesSync(sources[changed].file, new Date(2), new Date(2));
    delete files[0].costStateSupplement;
    queue.reset();
    drainCostQueue(files, sources, queue);
    queue.reset();
    assert.equal(drainCostQueue(files, sources, queue), 0);
    // An empty offer forgets the owner, so the same record is tried again.
    queue.reset();
    drainCostQueue([], [], queue);
    queue.reset();
    assert.ok(drainCostQueue(files, sources, queue) > 0);
  }
});

const withoutSupplement = (record: SpendFileIndex): SpendFileIndex => {
  const bare = { ...record };
  delete bare.costStateSupplement;
  return bare;
};

test('the cost-state queue tries a file that fails to open again in later passes, a limited number of times', () => {
  const { sources, files } = bedrockFamily(2000, 1000);
  const fresh = structuredClone(files);
  drainCostQueue(fresh, sources);
  const truth = familyFigures(fresh);
  const older = [
    vi.spyOn(modelIdentity, 'costModelIdentity').mockImplementation(normalizeModelIdentity),
    vi.spyOn(modelIdentity, 'bedrockModelOf').mockReturnValue(null),
  ];
  drainCostQueue(files, sources);
  for (const spy of older) spy.mockRestore();
  const dollars = (display: string) => Number(display.slice(display.indexOf('$') + 1));
  const open = fs.openSync;
  let failures = 0;
  let opens = 0;
  const spy = vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
    if (String(file).endsWith('child.jsonl') && (opens++, failures-- > 0)) throw new Error('EBUSY');
    return open(file, flags, mode);
  });
  try {
    // A saved double count and a record with no supplement yet both recover in the next pass.
    for (const records of [structuredClone(files), files.map(withoutSupplement)]) {
      const queue = new ClaudeCostStateQueue();
      failures = 1;
      for (let turns = 0; turns < 50 && queue.advance(records, sources, costQueueEffects); turns++) {
        const [shown] = familyFigures(records);
        if (records[0].costStateSupplement)
          assert.ok(shown.startsWith('At least') || dollars(shown) >= dollars(truth[0]), shown);
      }
      assert.notDeepEqual(familyFigures(records), truth);
      queue.reset();
      drainCostQueue(records, sources, queue);
      assert.deepEqual(familyFigures(records), truth);
    }
    const [, child] = structuredClone(files);
    const records = [files[0], child].map(withoutSupplement);
    const queue = new ClaudeCostStateQueue();
    failures = Infinity;
    opens = 0;
    for (let pass = 0; pass < 10; pass++) {
      queue.reset();
      drainCostQueue(records, sources, queue);
    }
    assert.equal(opens, 4);
  } finally {
    spy.mockRestore();
  }
});
