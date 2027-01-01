// Turn-card tests keep local builders here. Shared builders live in turnfixtures.ts, and cross-module tests live in turnview.test.ts.

import { spendTokens } from './agentspend.ts';
import type { ClaudeStepRun } from './claudedenials';
import { contextReadingHead } from './view/stat-detail';
import { test, vi } from 'vitest';
import { formatDuration } from './view/time.ts';
import { claudeWakeupSequence } from './turnfixtures.ts';
import { ChildCacheExpiryAttribution } from './childcacheexpiry.ts';
import { turnKey } from './domain/read.ts';
import {
  CacheExpiryScan,
  cacheExpiryExtraCost,
  emptyCacheExpiryFacts,
  publicProjectSpendPrice,
  type NativeChildCacheFacts,
  withDispatchedSpendSources,
} from './projectspend.ts';
import { dispatchedParents, groupBySession, sessionParentIndex } from './turnrail.ts';
import {
  afterHistoryPage,
  admitFarPage,
  followingStart,
  historyRecordsOutside,
  retainDisplacedWindow,
  startSessionHistory,
} from './historypages.ts';
import { turnCacheExpiryWarning, turnFileContributors, type CacheExpiryWarning } from './turncard.ts';
import { AGENT_NAMES, orderTimelineEntries, type ToolTallyRow } from './turncard.ts';

// Draws turns and compactions the way the panel hands them to the timeline order.
function drawnTimeline(turns: readonly Turn[], compactions: readonly Compaction[]) {
  return [
    ...turns.map((value) => ({ ...toCard(value, true, value.endedAt), at: value.startedAt, turnId: value.promptId })),
    ...compactions.map((value) => ({
      ...toCompactionCard(value, value.at),
      at: value.at,
      preparesTurnId: value.preparesTurnId,
    })),
  ];
}

// Billed subagent tokens, or the result count of a subagent without billed usage.
function agentTokensOf(turn: Turn): number {
  return turn.agents.reduce(
    (total, agent) => total + (agent.spend.length ? spendTokens(agent.spend) : (agent.tokens ?? 0)),
    0,
  );
}

test('a compaction that finished inside a turn is placed below that turn', () => {
  const clock = (time: string) => `2026-12-22T${time}Z`;
  const user = (uuid: string, timestamp: string, content: string, extra: object = {}) => ({
    type: 'user',
    uuid,
    timestamp,
    message: { role: 'user', content },
    ...extra,
  });
  const reply = (id: string, timestamp: string) => ({
    type: 'assistant',
    uuid: id,
    timestamp,
    message: {
      id,
      model: 'claude-opus-5-6',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'done' }],
      usage: { input_tokens: 2, output_tokens: 10 },
    },
  });
  const records = [
    user('prompt', '2026-12-21T23:57:25.694Z', 'Fix it'),
    reply('answer', '2026-12-21T23:58:00.000Z'),
    {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'boundary',
      timestamp: clock('01:44:54.703'),
      compactMetadata: { trigger: 'manual', preTokens: 1000, postTokens: 100 },
    },
    user('summary', clock('01:44:54.677'), 'Summary.', { isCompactSummary: true }),
    user('command', clock('01:44:25.999'), '<command-name>/compact</command-name>'),
    user('stdout', clock('01:44:25.999'), '<local-command-stdout>Compacted</local-command-stdout>'),
    user('notice', clock('01:44:54.809'), '<task-notification><task-id>a1</task-id></task-notification>'),
    reply('last', clock('01:44:58.661')),
  ];
  const file = path.join(tempDir('compaction-inside-turn-'), 'session.jsonl');
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const read = readSession(file, 'inside');
  assert.equal(read.turns.length, 1);
  assert.equal(read.compactions.length, 1);
  const [subject] = read.turns;
  const boundary = read.compactions[0];
  assert.ok(subject.startedAt < boundary.at && boundary.at < subject.endedAt);
  // A second session's turn starts between the first turn's prompt and the compaction.
  const between = Date.parse(clock('01:00:00.000'));
  const other = { ...subject, sessionId: 'other', startedAt: between, endedAt: between + 1000 };
  const ordered = orderTimelineEntries(drawnTimeline([subject, other], [boundary]));
  const expected = [turnKey(subject), `inside:compact:${boundary.at}`, turnKey(other)];
  assert.deepEqual(
    ordered.map((card) => card.key),
    expected,
  );
  assert.deepEqual(
    groupBySession(ordered).map((card) => card.key),
    expected,
  );
});

type OrderTurn = Partial<Turn> & { startedAt: number; endedAt: number };

const orderTurn = (over: OrderTurn): Turn => turn({ sessionId: 'one', finished: true, ...over });
const orderCompaction = (at: number, trigger = 'auto', over: Partial<Compaction> = {}): Compaction =>
  compaction({ sessionId: 'one', at, trigger, ...over });

// The drawn keys, as `session:start` for a turn and `session:compact:finish` for a compaction.
const drawnKeys = (turns: readonly OrderTurn[], compactions: readonly Compaction[]) =>
  orderTimelineEntries(drawnTimeline(turns.map(orderTurn), compactions)).map((card) => card.key);

test('a manual compaction after a turn ended stays above it, however the turn ended', () => {
  for (const ended of [
    { finished: true },
    { finished: false, interrupted: true },
    { finished: false, error: 'API error' },
    { finished: false },
    { finished: false, processEndedAt: 25 },
  ]) {
    assert.deepEqual(
      drawnKeys([{ startedAt: 10, endedAt: 20, ...ended }], [orderCompaction(30, 'manual')]),
      ['one:compact:30', 'one:10'],
      JSON.stringify(ended),
    );
  }
});

test('an open turn holds an automatic compaction until its process ends', () => {
  const open = { startedAt: 10, endedAt: 20, finished: false };
  const boundary = orderCompaction(30);
  assert.deepEqual(drawnKeys([open], [boundary]), ['one:10', 'one:compact:30']);
  assert.deepEqual(drawnKeys([{ ...open, processEndedAt: 40 }], [boundary]), ['one:10', 'one:compact:30']);
  assert.deepEqual(drawnKeys([{ ...open, processEndedAt: 30 }], [boundary]), ['one:compact:30', 'one:10']);
  assert.deepEqual(drawnKeys([open, { startedAt: 50, endedAt: 60 }], [boundary]), [
    'one:50',
    'one:10',
    'one:compact:30',
  ]);
  for (const closed of [{ finished: true }, { interrupted: true }, { error: 'API error' }]) {
    assert.deepEqual(drawnKeys([{ ...open, ...closed }], [boundary]), ['one:compact:30', 'one:10']);
  }
  assert.deepEqual(drawnKeys([open], [orderCompaction(30, '')]), ['one:compact:30', 'one:10']);
});

test('every compaction a turn holds is drawn once below it, newest first', () => {
  const span = { startedAt: 10, endedAt: 100 };
  // The turn takes the place of its newest held compaction, ahead of a turn that started after it.
  const later = { startedAt: 40, endedAt: 45, sessionId: 'two' };
  assert.deepEqual(drawnKeys([span, later], [orderCompaction(30), orderCompaction(50)]), [
    'one:10',
    'one:compact:50',
    'one:compact:30',
    'two:40',
  ]);
  const linked = orderCompaction(5, 'auto', { preparesTurnId: 'native' });
  assert.deepEqual(drawnKeys([{ ...span, promptId: 'native' }], [linked, orderCompaction(50)]), [
    'one:10',
    'one:compact:50',
    'one:compact:5',
  ]);
  const heldLink = orderCompaction(30, 'auto', { preparesTurnId: 'native' });
  assert.deepEqual(drawnKeys([{ ...span, promptId: 'native' }], [heldLink]), ['one:10', 'one:compact:30']);
});

test('turns that share a prompt ID keep a compaction on the turn that holds it', () => {
  const turns = [
    { startedAt: 10, endedAt: 40, promptId: '' },
    { startedAt: 50, endedAt: 60, promptId: '' },
  ];
  assert.deepEqual(drawnKeys(turns, [orderCompaction(30)]), ['one:50', 'one:10', 'one:compact:30']);
});

test('only a turn of the same session holds a compaction, from its start up to its end', () => {
  const span = { startedAt: 10, endedAt: 40 };
  assert.deepEqual(drawnKeys([{ ...span, sessionId: 'two' }], [orderCompaction(30)]), ['one:compact:30', 'two:10']);
  assert.deepEqual(drawnKeys([span], [orderCompaction(10)]), ['one:10', 'one:compact:10']);
  assert.deepEqual(drawnKeys([span], [orderCompaction(40)]), ['one:compact:40', 'one:10']);
});

test('linked preparatory compactions change placement while card identity and clocks stay intact', () => {
  const comment = { text: 'Keep this comment' };
  const prepared = { sessionId: 'one', key: 'turn', at: 10, turnId: 'native', comments: [comment], read: true };
  const boundary = { sessionId: 'one', key: 'compact', at: 30, preparesTurnId: 'native' };
  const unrelated = { sessionId: 'two', key: 'other', at: 25, turnId: 'native' };
  const unlinked = { sessionId: 'one', key: 'unlinked', at: 20 };
  const input = [boundary, prepared, unrelated, unlinked];
  const ordered = orderTimelineEntries(input);
  assert.deepEqual(
    ordered.map((item) => item.key),
    ['other', 'unlinked', 'turn', 'compact'],
  );
  assert.equal(ordered[2], prepared);
  assert.equal(ordered[3], boundary);
  assert.equal(prepared.comments[0], comment);
  assert.equal(prepared.read, true);
  assert.equal(boundary.at, 30);
  assert.deepEqual(orderTimelineEntries([boundary, unrelated]), [boundary, unrelated]);
  const sameClock = { ...prepared, key: 'other-native-turn', turnId: 'other-native-turn' };
  assert.deepEqual(orderTimelineEntries([boundary, sameClock]), [boundary, sameClock]);
  assert.deepEqual(
    orderTimelineEntries([boundary, sameClock, prepared]).map((item) => item.key),
    ['other-native-turn', 'turn', 'compact'],
  );
  assert.deepEqual(input, [boundary, prepared, unrelated, unlinked]);
});
import assert from 'node:assert';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { readCodexAgentSpend, readCodexSession, refreshCodexStructuralAgents } from './codex.ts';
import {
  AgentSpendCache,
  addUsage,
  emptyUsage,
  heaviestModel,
  readChildSpend,
  spendFileVersion,
  requestSpans,
  spanHolding,
  turnsBeforeGap,
} from './agentspend.ts';
import { tempDir } from './temproot.ts';
import * as pricing from './pricing.ts';
import * as projectspend from './projectspend.ts';
import * as richtext from './richtext.ts';
import {
  Compaction,
  NARRATION_DETAIL_LIMIT,
  SessionStatFacts,
  STEP_DETAIL_LIMIT,
  Turn,
  TurnAgent,
  TurnCommit,
  TurnLanding,
  type TurnUsagePart,
  cleanPrompt,
  readClaudeAgentSpend,
  readSession,
  createClaudeSessionReducer,
  sessionOutcomeOf,
  refreshClaudeAgentFacts,
  refreshRetainedClaudeAgentFacts,
  sessionStatFactsOf,
  stepDetail,
} from './transcript.ts';
import {
  CACHED_INPUT_READ_EXPLANATION,
  CARD_ACTIONS,
  CARD_CONTENT_FIELDS,
  CARD_TIME_FIELDS,
  CONTEXT_BANDS,
  MARKS,
  TITLE_HEADLINE_LIMIT,
  TURN_MENU_SECTIONS,
  TURN_QUIET_MS,
  statusMoved,
  logOf,
  withBlockedCalls,
  blockedWorkersOf,
  askLine,
  averageContextPerRequest,
  canMarkRead,
  cardPrint,
  composerRuntimeBySession,
  commitCard,
  costDetail,
  currentContextOf,
  diffTitle,
  nextTurnBasisOf,
  distinctNames,
  dispatchedAgentCard,
  type AgentCard,
  dispatchedCostPrint,
  movedDispatchedCards,
  dispatchedState,
  doingOf,
  durationWord,
  enumeratedCount,
  fileRowNames,
  headlineFor,
  landingCard,
  leadingSymbol,
  pendingAskOf,
  cacheExpiryReturnCount,
  sessionCacheExpiryStats,
  CACHE_EXPIRY_COST_ADDED_HINT,
  sessionCompactionContextDetail,
  sessionCostProjection,
  sessionCostUsageOf,
  sessionCostStats,
  turnCacheExpiryReturn,
  cacheExpiryWarningText,
  CACHE_EXPIRY_SIGN_DOLLARS,
  sessionStats,
  sessionStatsFromFacts,
  repliesOf,
  saidMessagesOf,
  sessionTurnStats,
  statusOf,
  stepCode,
  stepFigure,
  stepLine,
  toCard,
  commitRowsOf,
  toCompactionCard,
  tokenLines,
  toolCategoriesOf,
  toolMixOf,
  countedDispatchReferences,
  countedDispatchedCosts,
  dispatchedRowReferences,
  receiptSpans,
  priceDispatchedParts,
  turnCardCost,
  turnCost,
  type DispatchedCostUsage,
  type DispatchedTurnCost,
  turnMenuSection,
  waitingOn,
  wholePercent,
  withLiveActivity,
  withSessionContextDetail,
  withoutLeadingSymbol,
} from './turncard.ts';
import { turnMenuContext } from './view/card-menu.ts';
import type {
  SessionCostUsage,
  SessionOverheads,
  SessionStatChip,
  StatDetailLine,
  StatDetailList,
  WaitShareWarning,
  TurnCard,
} from './turncard.ts';
import type { TurnStep } from './transcript.ts';
import { formatTokens, formatWhen, friendlyModel, modelLabels } from './turnformat.ts';
import {
  COMPACTION_SAMPLES,
  MARKDOWN_LINK_RESPONSE,
  SESSION_LINK_RESPONSE,
  NOW,
  advisorProbeRecords,
  advisorResponseRecords,
  advisorIteration,
  PER_PASS_ITERATIONS,
  MIXED_PASS_ITERATIONS,
  claudeCompactionTranscript,
  compaction,
  counts,
  recordCommit,
  recordLanding,
  skillUse,
  subagent,
  subagentCommitTurn,
  claudeCliExecution,
  claudeCliRollout,
  turn,
} from './turnfixtures.ts';
import { commitRowSpoken, commitRowTitle } from './webview/card-rows.ts';
import { reduceChildArtifacts } from './childartifacts.ts';
import { applyHiddenTurnFields, hiddenTurnFields } from './parserstate.ts';
import type { ChildArtifacts } from './childartifacts.ts';
import { normalizeFsPath, sameCommitSha } from './transcript.ts';
import { formatCost } from './view/cost.ts';
// Shared panel fixture for screenshots and measurements.
import { FIXTURE_CLOCK, FIXTURE_TURNS, LONG_TURN_INDEX, waitWarningPayload } from './panelfixture.ts';

test('turn token detail places qualified measurement under Output before Thinking', () => {
  for (const provider of ['claude', 'codex'] as const) {
    const subject = {
      ...FIXTURE_TURNS[0],
      agent: provider,
      usage: { ...FIXTURE_TURNS[0].usage, output: 168, thinking: 40 },
      outputRate: { output: 84, milliseconds: 10000 },
    };
    const entries = toCard(subject, false, NOW).chips.find((chip) => chip.metric === 'rate')!.detailList!.entries;
    const output = entries.find((entry) => entry.label === 'Output')!;
    const line = output.lines![0];
    assert.ok(typeof line === 'object' && 'text' in line);
    assert.equal(line.text, '8.4 tok/s');
    assert.ok(line.title?.includes(provider === 'claude' ? 'first response event' : 'local tool waits'));
    assert.ok(typeof output.lines![1] === 'string');
    assert.ok(!entries.some((entry) => entry.label === 'Speed'));
    const flat = tokenLines(subject);
    assert.ok(
      flat.findIndex((text) => text.includes('Output:')) < flat.findIndex((text) => text.includes('8.4 tok/s')),
    );
    assert.ok(
      flat.findIndex((text) => text.includes('8.4 tok/s')) < flat.findIndex((text) => text.includes('Thinking:')),
    );
    for (const outputRate of [
      undefined,
      { output: 84, milliseconds: 0 },
      { output: 0, milliseconds: 1000 },
      { output: -1, milliseconds: 1000 },
      { output: 1, milliseconds: Infinity },
      { output: NaN, milliseconds: 1000 },
      { output: Number.MAX_SAFE_INTEGER + 1, milliseconds: 1000 },
      { output: 1, milliseconds: Number.MIN_VALUE },
    ]) {
      assert.ok(!tokenLines({ ...subject, outputRate }).some((text) => text.includes('tok/s')));
    }
    assert.ok(!tokenLines({ ...subject, interrupted: true }).some((text) => text.includes('tok/s')));
    assert.ok(
      !tokenLines({ ...subject, usage: { ...subject.usage, output: 0 } }).some((text) => text.includes('tok/s')),
    );
  }
});

// A cost record's rows in reading order, each with its section's label.
const costRecordRows = (record: StatDetailList | undefined) =>
  (record?.cost?.sections ?? []).flatMap((section, at) =>
    (record?.cost?.tabs[0]?.parts[at]?.rows ?? []).map((row) => ({ section: section.label, ...row })),
  );

// The Output row's title lines after its dollars line, where a measured speed and the thinking go.
const outputRowTitle = (record: StatDetailList | undefined, section?: RegExp) =>
  costRecordRows(record)
    .filter((row) => row.label === 'Output' && (!section || section.test(row.section)))
    .map((row) => row.title.split('\n').slice(1))[0];

test('child usage measurement keeps measured identity separate from its displayed model', () => {
  for (const priced of [false, true]) {
    const child = agent({
      model: null,
      spendFound: true,
      outputRate: { output: 168, milliseconds: 20000 },
      outputRateModel: 'gpt-6.1-sol',
      spend: [
        {
          model: priced ? 'gpt-6.1-sol' : 'unknown-sol',
          usage: { ...emptyUsage(), input: 1000, output: 168, thinking: 40 },
        },
        { model: priced ? 'gpt-6-astra' : 'unknown-astra', usage: { ...emptyUsage(), input: 100000, output: 1000 } },
      ],
    });
    const row = toCard(turn({ agent: 'codex', agents: [child] }), false, NOW).agents[0];
    if (priced) assert.equal(row.model?.toLowerCase(), 'gpt-6-astra');
    const figure = row.figures.find((value) => value.metric === (priced ? 'cost' : 'tokens'))!;
    if (priced) {
      // The speed joins the Output row of the measured model's section alone.
      const timed = costRecordRows(figure.record).filter((held) => held.title.includes('tok/s'));
      assert.deepEqual(
        timed.map((held) => held.label),
        ['Output'],
      );
      assert.match(timed[0].section, /sol/i);
      assert.match(timed[0].title, /\n8\.4 tok\/s\. .*gpt-6\.1-sol\. Only this subagent/);
    } else {
      const line = figure.record!.entries.find((entry) => entry.label === 'Output')!.lines![0];
      assert.ok(typeof line === 'object' && 'text' in line);
      assert.equal(line.text, '8.4 tok/s');
      assert.ok(line.title?.includes('gpt-6.1-sol'));
      assert.ok(line.title?.includes('Only this subagent'));
      assert.ok(figure.detail?.includes('8.4 tok/s'));
    }
    assert.ok(
      !JSON.stringify(toCard(turn({ agents: [{ ...child, outputRateModel: undefined }] }), false, NOW)).includes(
        'tok/s',
      ),
    );
  }
});

test('dispatched Codex usage retains qualified measurement in priced and unpriced detail', () => {
  for (const priced of [false, true]) {
    const spend = {
      found: true,
      partial: false,
      effort: 'high',
      outputRate: { output: 168, milliseconds: 20000 },
      outputRateModel: 'gpt-6.1-sol',
      models: [{ model: priced ? 'gpt-6.1-sol' : 'unknown-sol', usage: { ...emptyUsage(), output: 168 } }],
    };
    const row = dispatchedAgentCard('child', 'Review the card', spend, 'done', 1000, 65000, 2, [], NOW, 'codex');
    const figure = row.figures.find((value) => value.metric === (priced ? 'cost' : 'tokens'))!;
    const speed =
      '8.4 tok/s. Output tokens per second. Actual output includes reasoning. Request time includes preparation and hooks. Blocking local tool waits and untimed responses are excluded. Measured model: gpt-6.1-sol. Only this dispatched session is timed. Usage totals include any delegated work.';
    if (priced) {
      assert.deepEqual(outputRowTitle(figure.record), [speed]);
    } else {
      const line = figure.record!.entries.find((entry) => entry.label === 'Output')!.lines![0];
      assert.ok(typeof line === 'object' && 'text' in line);
      assert.equal(line.text, '8.4 tok/s');
      assert.equal(line.title, speed);
      assert.ok(figure.detail?.includes('8.4 tok/s'));
    }
    const unqualified = dispatchedAgentCard(
      'child',
      'Review the card',
      { ...spend, outputRateModel: undefined },
      'done',
      1000,
      65000,
      2,
      [],
      NOW,
      'codex',
    );
    assert.ok(!JSON.stringify(unqualified).includes('tok/s'));
  }
});
import type { CacheExpiryFacts, CompactionFact, ProjectUsageBucket, SessionTurnStats } from './projectspend.ts';

test('a dispatched child row carries its own figures and full session target', () => {
  const spend = {
    found: true,
    partial: false,
    effort: 'high',
    models: [
      {
        model: 'claude-sonnet-5',
        usage: {
          requests: 1,
          input: 1000,
          cacheWrite1h: 0,
          cacheWrite5m: 0,
          cacheRead: 10000,
          output: 500,
          thinking: 0,
        },
      },
    ],
    artifacts: {
      complete: false,
      revision: 'one',
      files: [{ path: 'C:/repo/src/card.ts', added: 8, removed: 2, isNew: false }],
      commits: ['abc1234'],
    },
    commits: [
      {
        sha: 'abc1234',
        subject: 'Render the dispatched row',
        at: 2000,
        files: 1,
        added: 8,
        removed: 2,
        place: null,
        dir: 'C:/repo',
      },
    ],
  };
  const id = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const row = dispatchedAgentCard(id, 'Review the card', spend, 'done', 1000, 65000, 9);
  assert.equal(row.kind, 'dispatch');
  assert.equal(row.sessionId, id);
  assert.deepEqual(
    row.figures.map((figure) => figure.metric),
    ['cost', 'duration', 'commits', 'files'],
  );
  assert.deepEqual(row.figures.find((figure) => figure.metric === 'files')?.paths, ['C:/repo/src/card.ts']);
  assert.deepEqual(row.figures.find((figure) => figure.metric === 'commits')?.shas, ['abc1234']);
  assert.deepEqual(
    row.files?.map((file) => [file.path, file.added, file.removed]),
    [['C:/repo/src/card.ts', 8, 2]],
  );
  assert.deepEqual(
    row.commits?.map((commit) => [commit.sha, commit.dir]),
    [['abc1234', 'C:/repo']],
  );
  assert.deepEqual(row.figures.find((figure) => figure.metric === 'files')?.record?.footer, [
    "This child session's record ended early, so this list holds only what Arc read.",
  ]);
  const unfinished = dispatchedAgentCard(
    id,
    'Review the card',
    { ...spend, unfinished: true },
    'stopped',
    1000,
    65000,
    9,
  );
  assert.match(unfinished.figures.find((figure) => figure.metric === 'cost')?.name ?? '', /^At least /);
  assert.doesNotMatch(JSON.stringify(unfinished.figures), /Some nested subagents are still running or left no record/);
  const running = dispatchedAgentCard(id, 'Review the card', spend, 'running', 1000, null, 9);
  assert.deepEqual([running.state, running.since, running.stateWord], ['running', 1000, 'running']);
  assert.deepEqual([running.files, running.commits], [[], []]);
  // A running dispatched session draws its cost so far, as a lower bound, and nothing else.
  assert.deepEqual(
    running.figures.map((figure) => [figure.metric, figure.compactLabel, figure.name]),
    [['cost', '<$0.01+', 'At least <$0.01 spent']],
  );
});

const economicRequest = (over: Partial<ProjectUsageBucket> = {}): ProjectUsageBucket => ({
  localDate: '2026-09-01',
  agent: 'codex',
  provider: 'openai',
  model: 'gpt-5.6-sol',
  contextWindow: 272000,
  contextBand: 'short',
  billingClass: 'metered',
  inferenceClass: null,
  serviceTier: null,
  reportedCost: null,
  reportedCostBasis: null,
  linkedSessionId: null,
  linkedInvocationId: null,
  incomplete: false,
  usage: {
    requests: 1,
    input: 100000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 0,
    thinking: 0,
  },
  requests: 1,
  ...over,
});

const compactionFact = (over: Partial<CompactionFact> = {}): CompactionFact => ({
  ordinal: 1,
  at: NOW,
  trigger: 'manual',
  contextBefore: null,
  contextAfter: null,
  requestsAfter: 0,
  firstRequestAfter: null,
  requestUsage: null,
  requestModel: null,
  requestProvider: null,
  requestServiceTier: null,
  requestContextWindow: null,
  ...over,
});

test('cache expiry presentation keeps exact, lower-bound, and recording-limit facts distinct', () => {
  const exact: CacheExpiryFacts = {
    counts: { '5m': 0, '30m': 2, '1h': 1 },
    longestGapMs: 26 * 60 * 60 * 1000,
    returns: [
      {
        lifetime: '30m',
        gapMs: 31 * 60 * 1000,
        request: economicRequest(),
        visibleTurnId: 'turn-b',
        requestKey: null,
        previousInputSide: 100_000,
      },
    ],
    excluded: 2,
    unavailable: 0,
    truncated: false,
  };
  const chip = sessionCacheExpiryStats(exact)[0];
  assert.equal(chip.label, '3 cache expiries');
  assert.equal(chip.focusable, true);
  assert.deepEqual(chip.detailList?.heading, { label: 'Cache expiry', value: '3 affected requests' });
  assert.deepEqual(
    chip.detailList?.entries.map((entry) => entry.label),
    ['Cache lifetimes', 'Cost added', 'Longest counted gap', 'Gaps not counted'],
  );
  assert.match(chip.detail, /Longest counted gap: 1d 2h/);
  assert.ok(chip.detail.includes('Codex does not record every change that can end cache reuse.'));
  // The Codex caveat explains the count, so it folds into the notes.
  assert.deepEqual(chip.detailList?.notes, ['Codex does not record every change that can end cache reuse.']);
  assert.deepEqual(chip.detailList?.footer, []);
  const lower = sessionCacheExpiryStats({
    ...exact,
    returns: [
      ...exact.returns,
      {
        lifetime: '1h',
        gapMs: 61 * 60 * 1000,
        request: economicRequest({ reportedCost: 4.1 }),
        visibleTurnId: 'turn-c',
        requestKey: null,
        previousInputSide: 100_000,
      },
    ],
  })[0];
  assert.match(lower.detail, /Cost added: At least \$/);
  // The row prices the resent context only, and its hover says so.
  const added = chip.detailList?.entries.find((entry) => entry.label === 'Cost added');
  assert.equal(added?.valueTitle, CACHE_EXPIRY_COST_ADDED_HINT);
  assert.ok(Number(String(added?.value).replace('$', '')) > 0);
  const unknownPrefix = sessionCacheExpiryStats({
    ...exact,
    returns: [{ ...exact.returns[0], previousInputSide: null }],
  })[0];
  assert.match(unknownPrefix.detail, /Cost added: Unavailable/);
  assert.deepEqual(unknownPrefix.detailList?.footer, [
    'One or more affected requests follow a compaction whose cached size is not recorded. Cost added is not available for them.',
  ]);
  // A return saved by an older ledger names neither its turn nor its reusable size, and no compaction.
  const olderSaved = sessionCacheExpiryStats({
    ...exact,
    returns: [{ ...exact.returns[0], visibleTurnId: null, requestKey: null, previousInputSide: null }],
  })[0];
  assert.match(olderSaved.detail, /Cost added: Unavailable/);
  assert.deepEqual(olderSaved.detailList?.footer, [
    'One or more affected requests were recorded before Arc measured cost added. Cost added is not available for them.',
  ]);
  assert.ok(!lower.detail.includes('recommend'));
});

const tokenUsage = (over: Partial<Turn['usage']> = {}): Turn['usage'] => ({
  requests: 1,
  input: 0,
  cacheWrite1h: 0,
  cacheWrite5m: 0,
  cacheWrite30m: 0,
  cacheRead: 0,
  output: 0,
  thinking: 0,
  ...over,
});

const sonnetPart = {
  agent: 'claude' as const,
  role: 'main' as const,
  model: 'claude-sonnet-5',
  provider: null,
  contextWindow: null,
  contextBand: null,
  inferenceClass: null,
  serviceTier: null,
};

const oneExpiry = (over: Partial<CacheExpiryFacts> = {}): CacheExpiryFacts => ({
  counts: { '5m': 0, '30m': 0, '1h': 1 },
  longestGapMs: 72 * 60 * 1000,
  returns: [
    {
      lifetime: '1h',
      gapMs: 72 * 60 * 1000,
      request: economicRequest(),
      visibleTurnId: 'codex-turn:turn-b',
      requestKey: 'codex:turn-b:1',
      previousInputSide: 100_000,
    },
  ],
  excluded: 0,
  unavailable: 0,
  truncated: false,
  ...over,
});

test('the session cost popover names compactions and cache expiries under Included above', () => {
  const parts = [
    { ...sonnetPart, usage: tokenUsage({ requests: 20, input: 50_000, cacheRead: 2_000_000, output: 40_000 }) },
    {
      ...sonnetPart,
      compactionEstimate: true as const,
      usage: tokenUsage({ requests: 3, cacheRead: 600_000, output: 30_000 }),
    },
  ];
  const expiry = oneExpiry();
  const list = sessionCostProjection(parts, false, { compactionCount: 3, expiry }).stats[0].detailList!;
  const group = list.entries.slice(-3);
  assert.deepEqual(
    group.map((entry) => entry.label),
    ['Included above', '3 compactions', '1 cache expiry'],
  );
  assert.deepEqual(group[0], { label: 'Included above', group: true, separateBefore: true });
  // The value column holds plain money, and every estimated compaction is priced.
  assert.match(String(group[1].value), /^\$\d+\.\d\d$/);
  // The row and the heading cache-expiry figure read one source.
  const heading = sessionCacheExpiryStats(expiry)[0].detailList!.entries.find((entry) => entry.label === 'Cost added');
  assert.equal(group[2].value, heading?.value);
  assert.equal(group[2].valueTitle, CACHE_EXPIRY_COST_ADDED_HINT);
  assert.equal(list.footer?.[0], 'Compaction costs are estimates. Claude Code records no usage for a compaction.');
  assert.ok(
    list.notes?.includes(
      "A cache expiry's cost is the estimated extra cost of resending context, compared with reading the same tokens from cache.",
    ),
  );
  // Without the counts there is no group, and the estimate note keeps its count and dollars.
  const bare = sessionCostProjection(parts).stats[0].detailList!;
  assert.ok(!bare.entries.some((entry) => entry.group));
  assert.match(bare.footer?.[0] ?? '', /^Includes an estimated \$\d+\.\d\d for 3 compactions\./);
});

// One return that resends `side` input tokens a warm cache would have read.
const sidedExpiry = (side: number | null, over: Partial<CacheExpiryFacts> = {}): CacheExpiryFacts => {
  const request = economicRequest();
  return oneExpiry({
    returns: [
      {
        ...oneExpiry().returns[0],
        request: { ...request, usage: { ...request.usage, input: (side ?? 100_000) + 1_000 } },
        previousInputSide: side,
      },
    ],
    ...over,
  });
};

// Names each warning sentence among `texts` by its kind, in order, and skips other text.
const warningKinds = (texts: readonly string[]) =>
  texts.flatMap((text) =>
    /^\s*Waiting on subagents/.test(text)
      ? ['wait']
      : /^\s*(Cache expired|\d+ cache expir)/.test(text)
        ? ['cache-expiry']
        : /^\s*Low cache reuse/.test(text)
          ? ['cache-write']
          : [],
  );

// The session popover's warning area names the expiries from $1 of cost added, main and children
// together. Under the floor, or with no price, they stay under "Included above".
test('the session cost popover leads with cache expiries from $1 and keeps them in the figure', () => {
  const parts = [
    { ...sonnetPart, usage: tokenUsage({ requests: 20, input: 4_000_000, cacheRead: 2_000_000, output: 40_000 }) },
  ];
  const facts = sidedExpiry;
  const project = (expiry: CacheExpiryFacts, coverage: boolean = false) =>
    sessionCostProjection(parts, coverage, { expiry }).stats[0];
  const seen = new Set<boolean>();
  for (const side of [100_000, 400_000, 600_000, 2_000_000]) {
    const expiry = facts(side);
    const added = cacheExpiryExtraCost(expiry, publicProjectSpendPrice).dollars!;
    const visible = added >= CACHE_EXPIRY_SIGN_DOLLARS;
    seen.add(visible);
    const chip = project(expiry);
    const cost = chip.detailList!.cost!;
    const lead = cost.warnings.find((warning) => warning.title === CACHE_EXPIRY_COST_ADDED_HINT);
    assert.equal(Boolean(lead), visible, `$${added} drew the warning at the wrong floor`);
    assert.equal(
      cost.included.some((row) => row.label === '1 cache expiry added'),
      !visible,
      'the expiry shows in both places or in neither',
    );
    assert.equal(chip.warnings?.some((warning) => warning.scope === 'cache-expiry') ?? false, visible);
    if (!visible) continue;
    const total = sessionCostProjection(parts).total.dollars!;
    assert.equal(lead!.text, `1 cache expiry added ${formatCost(added)}`);
    assert.equal(lead!.quiet, `${Math.round((added / total) * 100)}% of the total`);
    // The plain text leads with the warning and has no empty "Included above" group.
    assert.deepEqual(chip.detailList!.entries[0], { label: `${lead!.text}, ${lead!.quiet}`, warning: true });
    assert.ok(!chip.detailList!.entries.some((entry) => entry.group));
    assert.ok(chip.name?.startsWith(`Estimated total: ${chip.compactLabel}\n\n${lead!.text}, ${lead!.quiet}`));
    // A lower bound, or a partial session total, has no share of the total.
    const atLeast = project(facts(side, { truncated: true })).detailList!.cost!.warnings[0];
    assert.deepEqual([atLeast.text, atLeast.quiet], [`1 cache expiry added at least ${formatCost(added)}`, undefined]);
    const partial = project(expiry, true).detailList!.cost!.warnings[0];
    assert.deepEqual([partial.text, partial.quiet], [lead!.text, undefined]);
    // A count that is a lower bound leaves every priced return's cost a lower bound too.
    const counted = project(facts(side, { unavailable: 1 }));
    const uncounted = counted.detailList!.cost!.warnings[0];
    assert.deepEqual(
      [uncounted.text, uncounted.quiet],
      [`1 cache expiry added at least ${formatCost(added)}`, undefined],
    );
    assert.equal(counted.detailList!.entries[0].label, uncounted.text);
    assert.deepEqual(
      counted.warnings?.map((warning) => warning.scope === 'cache-expiry' && warning.status),
      ['atLeast'],
    );
  }
  assert.deepEqual([...seen].sort(), [false, true], 'the sweep missed one side of the floor');
  // The floor reads the main session's and its children's amounts together, each under $1 here.
  const child = (side: number): NativeChildCacheFacts => ({
    source: `agent-${side}.jsonl`,
    revision: {} as NativeChildCacheFacts['revision'],
    facts: sidedExpiry(side),
    endedAt: null,
    outcome: null,
  });
  const added = (side: number) => cacheExpiryExtraCost(facts(side), publicProjectSpendPrice).dollars!;
  for (const [mainSide, childSide, visible] of [
    [200_000, 200_000, true],
    [100_000, 150_000, false],
  ] as const) {
    assert.ok(added(mainSide) < CACHE_EXPIRY_SIGN_DOLLARS && added(childSide) < CACHE_EXPIRY_SIGN_DOLLARS);
    assert.equal(added(mainSide) + added(childSide) >= CACHE_EXPIRY_SIGN_DOLLARS, visible);
    const chip = project(facts(mainSide, { counts: { '5m': 0, '30m': 0, '1h': 2 }, childSources: [child(childSide)] }));
    const lead = chip.detailList!.cost!.warnings.find((warning) => warning.title === CACHE_EXPIRY_COST_ADDED_HINT);
    assert.equal(
      lead?.text,
      visible ? `2 cache expiries added ${formatCost(added(mainSide) + added(childSide))}` : undefined,
    );
    assert.equal(chip.warnings?.some((warning) => warning.scope === 'cache-expiry') ?? false, visible);
    assert.equal(
      chip.detailList!.cost!.included.some((row) => row.label === '2 cache expiries added'),
      !visible,
    );
  }
  // An unavailable amount never warns.
  const unpriced = project(facts(null));
  assert.equal(unpriced.warnings, undefined);
  assert.deepEqual(
    unpriced.detailList!.cost!.included.map((row) => [row.label, row.value]),
    [['1 cache expiry added', 'cost unavailable']],
  );
});

test('the session cost popover orders its warnings as wait, cache expiry, then cache writes', () => {
  const payload = waitWarningPayload('five', true, true, true) as { stats: Record<string, SessionStatChip[]> };
  const chip = payload.stats.s1.find((stat) => stat.metric === 'cost')!;
  assert.deepEqual(
    chip.detailList!.cost!.warnings.map((warning) => [warning.text, warning.quiet]),
    [
      ['Waiting on subagents took $18', "35% of the main agent's cost"],
      ['3 cache expiries added $4.75', '6% of the total'],
    ],
  );
  assert.deepEqual(
    chip.warnings?.map((warning) => warning.scope),
    ['wait', 'cache-expiry'],
  );
  // The plain text leads with the wait entry, then the expiry entry.
  assert.match(chip.detailList!.entries[0].label, /^Waiting on subagents took/);
  assert.deepEqual(chip.detailList!.entries[1], {
    label: '3 cache expiries added $4.75, 6% of the total',
    warning: true,
  });
  assert.ok(!chip.detailList!.entries.some((entry) => entry.group));
  // A session that also writes most of its input to the cache draws all three, in one order
  // on the popover, the figure, the plain text and the accessible name.
  const writeHeavy = tokenUsage({ requests: 5, cacheWrite1h: 2_000_000, cacheRead: 100_000 });
  const waits = { requests: 5, timedOut: 2, usage: tokenUsage({ requests: 5, cacheWrite1h: 1_000_000 }) };
  const heavy = sessionCostProjection([{ ...sonnetPart, usage: writeHeavy, waits }], false, {
    expiry: sidedExpiry(2_000_000),
  }).stats[0];
  assert.deepEqual(warningKinds(heavy.detailList!.cost!.warnings.map((warning) => warning.text)), [
    'wait',
    'cache-expiry',
    'cache-write',
  ]);
  assert.deepEqual(
    heavy.warnings?.map((warning) => warning.scope),
    ['wait', 'cache-expiry', 'main'],
  );
  assert.deepEqual(warningKinds(heavy.detail.split('\n')), ['wait', 'cache-expiry', 'cache-write']);
  assert.deepEqual(warningKinds(heavy.name!.split('\n')), ['wait', 'cache-expiry', 'cache-write']);
});

// The hover box of a session list row gives one line to each reason for the sign on its cost figure.
test('a session cost figure carries a short text for each warning it signs and for each reason it is partial', () => {
  const costOf = (stats: readonly SessionStatChip[]) => stats.find((stat) => stat.metric === 'cost')!;
  const payload = waitWarningPayload('five', true, true, true) as { stats: Record<string, SessionStatChip[]> };
  assert.deepEqual(costOf(payload.stats.s1).warningTexts, [
    'Waiting on subagents took $18',
    '3 cache expiries added $4.75',
  ]);
  const usage = tokenUsage({ requests: 5, cacheWrite1h: 2_000_000, cacheRead: 100_000 });
  const child = (scopeId: string) => ({ ...sonnetPart, role: 'delegated' as const, scopeId, usage });
  const parts = [{ ...sonnetPart, usage }, child('one'), child('two')];
  const writes = costOf(sessionCostProjection(parts).stats);
  assert.equal(writes.warnings?.length, 3);
  assert.deepEqual(writes.warningTexts, ['Low cache reuse in this session', 'Low cache reuse in delegated work']);
  assert.equal(writes.incompleteTexts, undefined);
  // Incomplete usage has its own text, with a warning on the figure and without one.
  const delegated = ['Delegated work usage is incomplete'];
  const short = costOf(sessionCostProjection(parts, true).stats);
  assert.deepEqual([short.warningTexts, short.incompleteTexts], [writes.warningTexts, delegated]);
  const plain = costOf(sessionCostProjection([{ ...sonnetPart, usage: tokenUsage({ input: 50_000 }) }], true).stats);
  assert.equal(plain.partial, true);
  assert.deepEqual([plain.warnings, plain.warningTexts, plain.incompleteTexts], [undefined, undefined, delegated]);
  // Usage of a model with no price has its own text, with full coverage and beside an incomplete scope. A part whose
  // record is incomplete adds none beside its scope's text, and gets that text when no scope is incomplete.
  const main = { ...sonnetPart, usage: tokenUsage({ input: 50_000 }) };
  const reasons = (part: Partial<SessionCostUsage>, short: boolean) => {
    const cost = costOf(sessionCostProjection([main, { ...main, role: 'delegated', ...part }], short).stats);
    assert.match(cost.compactLabel, /\+$/);
    // The popover's footer names each fact once.
    assert.equal(cost.detail.match(/Some usage could not be priced/g)?.length, 1);
    return cost.incompleteTexts;
  };
  const unpriced = 'Some usage could not be priced';
  assert.deepEqual(reasons({ model: 'unlisted-model' }, false), [unpriced]);
  assert.deepEqual(reasons({ model: 'unlisted-model' }, true), [...delegated, unpriced]);
  assert.deepEqual(reasons({ incomplete: true }, true), delegated);
  assert.deepEqual(reasons({ incomplete: true }, false), [unpriced]);
});

// The low-cache warning marks the cached share on a section's fact line.
test('a cost section fact line warns on a low cached share under the cache-rate rule', () => {
  const sessionFacts = (parts: SessionCostUsage[], coverage: Parameters<typeof sessionCostProjection>[1] = false) =>
    sessionCostProjection(parts, coverage).stats[0].detailList!.cost!.sections.map((section) => section.facts);
  // 20 requests, $4.20 of input at 17% cached.
  const low = { ...sonnetPart, usage: tokenUsage({ requests: 20, input: 2_000_000, cacheRead: 400_000 }) };
  const healthy = { ...sonnetPart, usage: tokenUsage({ requests: 20, input: 200_000, cacheRead: 4_000_000 }) };
  const [main] = sessionFacts([low]);
  assert.deepEqual(main, {
    parts: ['20 requests', '17% cached', '120k average input'],
    title: main!.title,
    warning: 1,
  });
  // A healthy share carries no mark of any kind.
  assert.deepEqual(Object.keys(sessionFacts([healthy])[0]!), ['parts', 'title']);
  // Short main usage never warns.
  assert.equal(
    sessionFacts([low], { main: true, delegated: false, delegatedScopeIds: new Set() })[0]!.warning,
    undefined,
  );
  // Many short children under the request floor do not warn together. One child over every floor does.
  const child = (id: string, requests: number) => ({
    ...sonnetPart,
    role: 'delegated' as const,
    scopeId: id,
    usage: tokenUsage({ requests, input: 300_000 * requests, cacheRead: 60_000 * requests }),
  });
  const short = Array.from({ length: 8 }, (_, at) => child(`child-${at}`, 2));
  assert.equal(sessionFacts([healthy, ...short])[1]!.warning, undefined);
  assert.equal(sessionFacts([healthy, ...short, child('long', 10)])[1]!.warning, 1);
  // The turn popover warns on its Main agent section and never on its Delegated section.
  const turnFacts = (agents: TurnAgent[]) =>
    toCard(
      turn({ model: 'claude-sonnet-5', usage: low.usage, usageParts: [{ ...sonnetPart, usage: low.usage }], agents }),
      false,
      NOW,
    )
      .chips.find((chip) => chip.metric === 'cost')!
      .detailList!.cost!.sections.map((section) => section.facts?.warning);
  assert.deepEqual(turnFacts([]), [1]);
  const { agent: _agent, role: _role, ...lowPart } = low;
  const spend = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    usage: low.usage,
    usageParts: [lowPart],
  };
  assert.deepEqual(turnFacts([subagent({ model: 'claude-sonnet-5', spend: [spend] })]), [1, undefined]);
});

test('beside a compactions row the session popover keeps the delegated compaction estimate', () => {
  const main = {
    ...sonnetPart,
    usage: tokenUsage({ requests: 20, input: 50_000, cacheRead: 2_000_000, output: 40_000 }),
  };
  const delegatedEstimate = {
    ...sonnetPart,
    role: 'delegated' as const,
    scopeId: 'agent-1',
    compactionEstimate: true as const,
    usage: tokenUsage({ requests: 2, cacheRead: 400_000, output: 20_000 }),
  };
  const footer = (parts: SessionCostUsage[]) =>
    sessionCostProjection(parts, false, { compactionCount: 1 }).stats[0].detailList!.footer ?? [];
  // The main compaction has no estimate, so only the delegated amount and its count show.
  const delegatedOnly = footer([main, delegatedEstimate]);
  assert.ok(!delegatedOnly.includes('Compaction costs are estimates. Claude Code records no usage for a compaction.'));
  assert.ok(delegatedOnly.some((line) => /^Includes an estimated \$\d+\.\d\d for 2 compactions\./.test(line)));
  const both = footer([
    main,
    {
      ...sonnetPart,
      compactionEstimate: true as const,
      usage: tokenUsage({ requests: 1, cacheRead: 300_000, output: 10_000 }),
    },
    delegatedEstimate,
  ]);
  assert.equal(both[0], 'Compaction costs are estimates. Claude Code records no usage for a compaction.');
  assert.match(both[1] ?? '', /^Includes an estimated \$\d+\.\d\d for 2 compactions\./);
});

test('a session row prices only the compactions its total contains', () => {
  const codex = {
    agent: 'codex' as const,
    role: 'main' as const,
    model: 'gpt-5.6-sol',
    provider: 'openai',
    contextWindow: 272_000,
    contextBand: 'short' as const,
    inferenceClass: null,
    serviceTier: null,
  };
  // Retained Codex facts carry recorded usage that the total does not hold.
  const facts = Array.from({ length: 16 }, (_, index) =>
    compactionFact({
      ordinal: index + 5,
      trigger: 'auto',
      requestUsage: tokenUsage({ input: 100_000, output: 4_000 }),
      requestModel: 'gpt-5.6-sol',
      requestProvider: 'openai',
      requestContextWindow: 272_000,
    }),
  );
  const codexUsage = { ...codex, usage: tokenUsage({ requests: 40, input: 900_000, output: 50_000 }) };
  const list = sessionCostProjection([codexUsage], false, {
    compactionCount: 20,
    compactions: facts,
  } as SessionOverheads).stats[0].detailList!;
  assert.equal(list.entries.find((entry) => entry.label === '20 compactions')?.value, 'cost unavailable');
  assert.ok(!(list.footer ?? []).some((line) => line.includes('estimate')));
  // Claude estimates are in the total, so they price the row, and the unpriced rest makes it a lower bound.
  const mixed = sessionCostProjection(
    [
      codexUsage,
      {
        ...sonnetPart,
        compactionEstimate: true as const,
        usage: tokenUsage({ requests: 1, cacheRead: 300_000, output: 10_000 }),
      },
    ],
    false,
    { compactionCount: 3 },
  ).stats[0].detailList!;
  assert.match(String(mixed.entries.find((entry) => entry.label === '3 compactions')?.value), /^\$\d+\.\d\d\+$/);
});

test('a turn card finds the cache-expiry return that opened it', () => {
  const claudeReturn = { ...oneExpiry().returns[0], request: economicRequest({ agent: 'claude' }) };
  const claude = turn({ agent: 'claude', responseIds: ['m1', 'm2'] });
  assert.equal(turnCacheExpiryReturn(claude, [{ ...claudeReturn, requestKey: 'claude:m1' }])?.requestKey, 'claude:m1');
  assert.equal(turnCacheExpiryReturn(claude, [{ ...claudeReturn, requestKey: 'claude:m9' }]), null);
  // A saved return without a request key never matches a Claude turn.
  assert.equal(turnCacheExpiryReturn(claude, [{ ...claudeReturn, requestKey: null }]), null);
  const codex = turn({ agent: 'codex', promptId: 'turn-b' });
  assert.equal(turnCacheExpiryReturn(codex, oneExpiry().returns)?.visibleTurnId, 'codex-turn:turn-b');
  assert.equal(turnCacheExpiryReturn(turn({ agent: 'codex', promptId: 'turn-c' }), oneExpiry().returns), null);
});

test('child expiry attribution sums its own threshold and retains disjoint recorded history', () => {
  const start = NOW - 60_000;
  const usage = tokenUsage({ input: 10_000 });
  const parent = turn({
    startedAt: start,
    endedAt: start + 1_000,
    finished: true,
    model: sonnetPart.model,
    usage,
    usageParts: [{ ...sonnetPart, usage }],
  });
  const entry = (timestamp: number) => ({ ...oneExpiry().returns[0], timestamp });
  const source = (returns: ReturnType<typeof entry>[]): NativeChildCacheFacts => ({
    source: 'agent-child.jsonl',
    revision: {} as NativeChildCacheFacts['revision'],
    facts: { ...emptyCacheExpiryFacts(), counts: { '5m': returns.length, '30m': 0, '1h': 0 }, returns },
    endedAt: null,
    outcome: null,
  });
  const facts = (returns: ReturnType<typeof entry>[]) => ({
    [parent.sessionId]: {
      ...emptyCacheExpiryFacts(),
      counts: { '5m': returns.length, '30m': 0, '1h': 0 },
      childSources: [source(returns)],
    },
  });
  const quote = (dollars: number) => (bucket: { usage: { cacheRead: number } }) => ({
    dollars: bucket.usage.cacheRead ? 0 : dollars,
  });
  for (const [count, dollars] of [
    [2, 0.004],
    [2, 0.495],
    [2, 0.5],
    [2, 0.6],
  ]) {
    const cache = facts(Array.from({ length: count }, (_, at) => entry(start + at * 10_000)));
    const result = new ChildCacheExpiryAttribution().read(
      [parent],
      cache,
      NOW,
      new Map(),
      new Set(),
      quote(dollars) as never,
    );
    const cost = result.get(turnKey(parent))!;
    assert.equal(cost.count, count);
    assert.equal(cost.dollars, dollars * count);
    const retained = JSON.stringify(cache);
    const session = sessionCacheExpiryStats(cache[parent.sessionId]);
    const warning = turnCacheExpiryWarning(parent, cache[parent.sessionId], cost);
    const card = toCard(parent, false, NOW, [], null, false, new Set(), [], warning);
    assert.equal(
      Boolean(
        card.chips.find((chip) => chip.metric === 'cost')?.warnings?.some((item) => item.scope === 'cache-expiry'),
      ),
      dollars * count >= 1,
    );
    const chip = card.chips.find((chip) => chip.metric === 'cost')!;
    assert.equal(
      chip.detailList?.entries.some((item) => item.warning),
      dollars * count >= CACHE_EXPIRY_SIGN_DOLLARS,
    );
    assert.equal(chip.detail.includes('Cache expiry affected'), dollars * count >= CACHE_EXPIRY_SIGN_DOLLARS);
    assert.equal(chip.label, toCard(parent, false, NOW).chips.find((chip) => chip.metric === 'cost')?.label);
    assert.deepEqual(sessionCacheExpiryStats(cache[parent.sessionId]), session);
    assert.equal(JSON.stringify(cache), retained);
    assert.equal(
      new ChildCacheExpiryAttribution().read([parent], cache, NOW + 1_000_000).get(turnKey(parent))?.count,
      count,
      'quiet expiry contracted recorded child history',
    );
  }
  const cache = facts([entry(start + 10_000), entry(start + 20_000), entry(start + 30_000)]);
  const next = turn({ startedAt: start + 20_000, endedAt: start + 30_000 });
  const result = new ChildCacheExpiryAttribution().read([parent, next], cache, NOW);
  assert.equal(result.get(turnKey(parent))?.count, 1);
  assert.equal(result.get(turnKey(next))?.count, 2, 'the later prompt must own start equality');
  const capped = { ...parent, processEndedAt: start + 10_000 };
  assert.equal(
    new ChildCacheExpiryAttribution().read([capped], cache, NOW).get(turnKey(parent))?.count,
    1,
    'recorded process-end equality must remain included',
  );
  const reversed = { ...parent, endedAt: start - 1 };
  assert.equal(new ChildCacheExpiryAttribution().read([reversed], cache, NOW).size, 0);
  assert.equal(new ChildCacheExpiryAttribution().read([parent, { ...parent }], cache, NOW).size, 0);
  const unknown = source([{ ...entry(start), previousInputSide: null }]);
  assert.equal(
    new ChildCacheExpiryAttribution()
      .read([parent], { [parent.sessionId]: { ...emptyCacheExpiryFacts(), childSources: [unknown] } }, NOW)
      .get(turnKey(parent))?.status,
    'unknown',
  );
});

test('parent warnings respect child closure margins before and after main completion and across prompts', () => {
  const start = NOW - 60_000;
  const closedAt = start + 10_000;
  const usage = tokenUsage({ input: 10_000 });
  const priced = { model: sonnetPart.model, usage, usageParts: [{ ...sonnetPart, usage }] };
  for (const endedAt of [closedAt - 1_000, closedAt + 3_000]) {
    for (const offset of [-500, 0, 500, 1_000, 1_001]) {
      for (const nextPrompt of [false, true]) {
        if (nextPrompt && endedAt > closedAt) continue;
        const parent = turn({ ...priced, startedAt: start, endedAt, finished: true });
        const next = turn({ ...priced, startedAt: closedAt + 250, endedAt: closedAt + 2_000, finished: true });
        const timestamp = closedAt + offset;
        const source: NativeChildCacheFacts = {
          source: 'agent-child.jsonl',
          childId: 'child',
          revision: {} as NativeChildCacheFacts['revision'],
          facts: { ...emptyCacheExpiryFacts(), returns: [{ ...oneExpiry().returns[0], timestamp }] },
          endedAt: timestamp,
          outcome: null,
        };
        const facts = { [parent.sessionId]: { ...emptyCacheExpiryFacts(), childSources: [source] } };
        const outcome = {
          startedAt: parent.startedAt,
          endedAt,
          finished: true,
          error: false,
          interrupted: false,
          closedChildren: [{ id: 'child', closedAt }],
        };
        const attribution = new ChildCacheExpiryAttribution().read(
          nextPrompt ? [parent, next] : [parent],
          facts,
          NOW,
          new Map([[parent.sessionId, outcome]]),
          new Set(),
          ((bucket) => ({ dollars: bucket.usage.cacheRead ? 0 : 1.2 })) as typeof publicProjectSpendPrice,
        );
        const target = nextPrompt && timestamp >= next.startedAt ? next : parent;
        const warning = turnCacheExpiryWarning(target, facts[parent.sessionId], attribution.get(turnKey(target)));
        const card = toCard(target, false, NOW, [], null, false, new Set(), [], warning);
        const signed = Boolean(card.chips.find((chip) => chip.metric === 'cost')?.warnings?.length);
        assert.equal(
          signed,
          offset <= 0 || offset > 1_000,
          `child closure +${offset}ms signed the parent with main end ${endedAt - closedAt}ms and next prompt ${nextPrompt}`,
        );
      }
    }
  }
});

test('a card batch inspects native child returns once and prices only changed source revisions', () => {
  for (const count of [100, 1000]) {
    const cards = Array.from({ length: 40 }, (_, at) =>
      turn({ startedAt: NOW - (40 - at) * 60_000, endedAt: NOW - (40 - at) * 60_000 + 30_000 }),
    );
    const sources: NativeChildCacheFacts[] = Array.from({ length: count }, (_, at) => ({
      source: `agent-${at}.jsonl`,
      revision: {} as NativeChildCacheFacts['revision'],
      endedAt: null,
      outcome: null,
      facts: {
        ...emptyCacheExpiryFacts(),
        counts: { '5m': 32, '30m': 0, '1h': 0 },
        returns: Array.from({ length: 32 }, (_, request) => ({
          ...oneExpiry().returns[0],
          timestamp: NOW - (request + 1) * 60_000 + 10_000,
        })),
      },
    }));
    const session = cards[0].sessionId;
    const facts = { [session]: { ...emptyCacheExpiryFacts(), childSources: sources } };
    const quote = vi.fn<typeof publicProjectSpendPrice>(publicProjectSpendPrice);
    let inspections = 0;
    const inspect = () => {
      inspections++;
    };
    const cache = new ChildCacheExpiryAttribution();
    cache.read(cards, facts, NOW, new Map(), new Set(), quote, inspect);
    assert.equal(inspections, count * 32, 'initial cards rescanned child returns');
    assert.equal(quote.mock.calls.length, count * 32 * 2);
    inspections = 0;
    quote.mockClear();
    cache.read(cards, facts, NOW + 1, new Map(), new Set(), quote, inspect);
    assert.equal(inspections, count * 32, 'warning-change cards rescanned child returns');
    assert.equal(quote.mock.calls.length, 0, 'unchanged source revisions repriced child returns');
    facts[session].childSources[0] = { ...sources[0], revision: {} as NativeChildCacheFacts['revision'] };
    quote.mockClear();
    cache.read(cards, facts, NOW, new Map(), new Set(), quote);
    assert.equal(quote.mock.calls.length, 64, 'one source revision repriced other sources');
  }
});

test('a turn that returned to an expired cache warns in its cost popover and figure from $1', () => {
  const usage = tokenUsage({ requests: 2, input: 40_000, cacheWrite1h: 300_000, output: 2_000 });
  const ran = turn({
    model: 'claude-sonnet-5',
    usage,
    usageParts: [{ ...sonnetPart, usage }],
  });
  const cost = (dollars: number | null, over: Partial<CacheExpiryWarning> = {}) =>
    toCard(ran, false, NOW, [], null, false, new Set(), [], {
      scope: 'cache-expiry',
      gapMs: 72 * 60 * 1000,
      dollars,
      ...over,
    }).chips.find((chip) => chip.metric === 'cost')!;
  const signed = cost(2.34);
  const sentence = 'Cache expired after a 1h 12m gap and added $2.34';
  assert.deepEqual(signed.detailList?.entries[0], { label: sentence, warning: true });
  assert.deepEqual(
    signed.warnings?.map((warning) => warning.scope),
    ['cache-expiry'],
  );
  assert.ok(signed.name?.includes(sentence), 'the accessible name carries the full sentence');
  const atLimit = cost(CACHE_EXPIRY_SIGN_DOLLARS);
  assert.equal(atLimit.warnings?.length, 1);
  const plain = toCard(ran, false, NOW).chips.find((chip) => chip.metric === 'cost')!;
  const child = (dollars: number | null, status: 'exact' | 'atLeast' | 'unknown' = 'exact', count = 1) => ({
    count,
    dollars,
    status,
    longestGapMs: 72 * 60 * 1000,
  });
  for (const dollars of [0, 0.004, 0.5, 0.999, 1, 1.2]) {
    const visible = dollars >= CACHE_EXPIRY_SIGN_DOLLARS;
    for (const children of [undefined, child(dollars)]) {
      const chip = cost(dollars, { children });
      assert.equal(
        chip.detailList?.entries.some((item) => item.warning),
        visible,
      );
      assert.equal(chip.detail.includes(children ? 'Cache expiry affected' : 'Cache expired'), visible);
      assert.equal(Boolean(chip.warnings?.length), visible, 'the text and figure sign disagree');
      assert.equal(chip.label, plain.label, 'warning visibility changed the total');
      if (visible) assert.ok(chip.name?.includes(children ? 'Cache expiry affected' : 'Cache expired'));
      if (!visible) {
        assert.deepEqual(chip.detailList, plain.detailList);
        assert.equal(chip.name, plain.name, 'a hidden warning remained in the accessible name');
      }
    }
    for (const mainDollars of [0.004, 0.5, 1, 1.2]) {
      const chip = cost(dollars, {
        children: child(dollars),
        main: { dollars: mainDollars, status: 'exact', gapMs: 72 * 60 * 1000 },
      });
      assert.equal(chip.detail.includes('Cache expired'), mainDollars >= CACHE_EXPIRY_SIGN_DOLLARS);
      assert.equal(chip.detail.includes('Cache expiry affected'), visible);
      assert.equal(Boolean(chip.warnings?.length), visible || mainDollars >= CACHE_EXPIRY_SIGN_DOLLARS);
      assert.equal(chip.name?.includes('Cache expired') ?? false, mainDollars >= CACHE_EXPIRY_SIGN_DOLLARS);
      assert.equal(chip.name?.includes('Cache expiry affected') ?? false, visible);
      assert.doesNotMatch(chip.detail, /^\.|\. \n/);
    }
  }
  for (const status of ['atLeast', 'unknown'] as const) {
    for (const dollars of [null, 0, 0.004, 0.5, 0.999, 1, 1.2]) {
      for (const children of [undefined, child(dollars, status)]) {
        const chip = cost(dollars, { status, children });
        const visible = dollars !== null && dollars >= CACHE_EXPIRY_SIGN_DOLLARS;
        assert.equal(
          chip.detailList?.entries.some((item) => item.warning),
          visible,
        );
        assert.equal(Boolean(chip.warnings?.length), visible, 'uncertain text and figure sign disagree');
        assert.equal(chip.name?.includes(children ? 'Cache expiry affected' : 'Cache expired') ?? false, visible);
        assert.equal(chip.label, plain.label);
        if (!visible) assert.deepEqual(chip.detailList, plain.detailList);
        if (status === 'atLeast' && visible) assert.match(chip.detail, /added at least /);
      }
    }
  }
  assert.equal(
    cost(1.2, { children: child(1.2) }).detailList?.entries[0]?.label,
    'Cache expiry affected 1 subagent request and added $1.20',
  );
  assert.equal(
    cost(1.2, { children: child(1.2, 'exact', 3) }).detailList?.entries[0]?.label,
    'Cache expiry affected 3 subagent requests and added $1.20',
  );
  for (const [main, delegated, signed] of [
    [0.6, 0.6, false],
    [1, 0.004, true],
    [0.004, 1, true],
  ] as const) {
    const chip = cost(delegated, {
      children: child(delegated),
      main: { dollars: main, status: 'exact', gapMs: 72 * 60 * 1000 },
    });
    assert.equal(Boolean(chip.warnings?.length), signed);
    assert.equal(chip.name?.includes('Cache expired') ?? false, signed && main >= CACHE_EXPIRY_SIGN_DOLLARS);
    assert.equal(
      chip.name?.includes('Cache expiry affected') ?? false,
      signed && delegated >= CACHE_EXPIRY_SIGN_DOLLARS,
    );
  }
  assert.ok(
    !toCard(ran, false, NOW)
      .chips.find((chip) => chip.metric === 'cost')
      ?.detail.includes('Cache expired'),
  );
  const gap = (minutes: number) =>
    cacheExpiryWarningText({ scope: 'cache-expiry', gapMs: minutes * 60 * 1000, dollars: 1 });
  assert.equal(gap(8 * 60), 'Cache expired after an 8h 0m gap and added $1.00');
  assert.equal(gap(11), 'Cache expired after an 11m gap and added $1.00');
  assert.equal(gap(18 * 60), 'Cache expired after an 18h 0m gap and added $1.00');
  assert.equal(gap(61), 'Cache expired after a 1h 1m gap and added $1.00');
});

test('a Codex turn whose main agent spent a fifth of its cost on waits warns in its cost popover and figure', () => {
  // claude-sonnet-5 input costs $2 per million tokens, so these fixtures price in whole dollars.
  const waited = (requests: number, input: number, mainInput: number, over: Partial<Turn> = {}) => {
    const usage = tokenUsage({ requests: 20, input: mainInput });
    const waits = { requests, timedOut: 1, usage: tokenUsage({ requests, input }) };
    return turn({
      agent: 'codex',
      finished: true,
      model: 'claude-sonnet-5',
      usage,
      usageParts: [{ ...sonnetPart, usage, waits }],
      ...over,
    });
  };
  const cost = (ran: Turn, expiry: CacheExpiryWarning | null = null) =>
    toCard(ran, false, NOW, [], null, false, new Set(), [], expiry).chips.find((chip) => chip.metric === 'cost')!;
  const sentence =
    "Waiting on subagents took 20% of this turn's main agent cost: $2.00 of $10 went to 5 waits, 1 of them timed out";
  const signed = cost(waited(5, 1_000_000, 5_000_000));
  assert.deepEqual(signed.detailList?.entries[0], { label: sentence, warning: true });
  assert.deepEqual(
    signed.warnings?.map((warning) => warning.scope),
    ['wait'],
  );
  assert.ok(signed.name?.includes(sentence), 'the accessible name carries the full sentence');
  const plainUsage = tokenUsage({ requests: 20, input: 5_000_000 });
  const plain = cost(
    turn({
      agent: 'codex',
      finished: true,
      model: 'claude-sonnet-5',
      usage: plainUsage,
      usageParts: [{ ...sonnetPart, usage: plainUsage }],
    }),
  );
  assert.equal(signed.label, plain.label, 'the warning changed the total');
  assert.deepEqual(signed.detailList?.entries.slice(1), plain.detailList?.entries);
  // Under any one floor, the turn shows neither the sentence nor the sign.
  for (const under of [
    waited(4, 1_000_000, 5_000_000),
    waited(5, 495_000, 1_000_000),
    waited(5, 1_000_000, 5_100_000),
    waited(5, 1_000_000, 5_000_000, { finished: false }),
  ]) {
    const chip = cost(under);
    assert.equal(chip.warnings, undefined);
    assert.ok(!chip.detail.includes('Waiting on subagents'));
    assert.ok(!chip.detailList?.entries.some((entry) => entry.warning));
  }
  // The wait sentence leads, and the cache-expiry sentence follows as its own entry. The
  // popover's warning lines and the figure's warnings keep the same order.
  const both = cost(waited(5, 1_000_000, 5_000_000), { scope: 'cache-expiry', gapMs: 72 * 60 * 1000, dollars: 2.34 });
  assert.deepEqual(both.detailList?.entries.slice(0, 2), [
    { label: sentence, warning: true },
    { label: 'Cache expired after a 1h 12m gap and added $2.34', warning: true },
  ]);
  assert.deepEqual(
    both.detailList?.cost?.warnings.map((warning) => warning.text),
    ['Waiting on subagents took $2.00', 'Cache expired after a 1h 12m gap and added $2.34'],
  );
  assert.deepEqual(
    both.warnings?.map((warning) => warning.scope),
    ['wait', 'cache-expiry'],
  );
  // A turn that also writes most of its input to the cache draws all three in that order.
  const writeUsage = tokenUsage({ requests: 20, cacheWrite1h: 5_000_000, cacheRead: 100_000 });
  const heavy = cost(
    turn({
      agent: 'codex',
      finished: true,
      model: 'claude-sonnet-5',
      usage: writeUsage,
      usageParts: [
        {
          ...sonnetPart,
          usage: writeUsage,
          waits: { requests: 5, timedOut: 1, usage: tokenUsage({ requests: 5, cacheWrite1h: 1_250_000 }) },
        },
      ],
    }),
    { scope: 'cache-expiry', gapMs: 72 * 60 * 1000, dollars: 2.34 },
  );
  assert.deepEqual(warningKinds(heavy.detailList!.cost!.warnings.map((warning) => warning.text)), [
    'wait',
    'cache-expiry',
    'cache-write',
  ]);
  assert.deepEqual(
    heavy.warnings?.map((warning) => warning.scope),
    ['wait', 'cache-expiry', 'main'],
  );
  assert.deepEqual(warningKinds(heavy.detail.split('\n')), ['wait', 'cache-expiry', 'cache-write']);
});

// The Tools tab and the wait warning read one wait definition, so the Waits row names the
// warning's request count. The tab merges the CLI's kinds into five rows.
test('the cost popovers lead with the wait warning, and their Waits rows count the warning requests', () => {
  const payload = waitWarningPayload() as {
    cards: TurnCard[];
    stats: Record<string, SessionStatChip[]>;
  };
  const session = payload.stats.s1.find((chip) => chip.metric === 'cost')!;
  const turn = payload.cards[0].chips.find((chip) => chip.metric === 'cost')!;
  for (const [figure, of] of [
    [session, "the main agent's cost"],
    [turn, 'this turn'],
  ] as const) {
    const warning = figure.warnings?.find((held) => held.scope === 'wait') as WaitShareWarning;
    const cost = figure.detailList!.cost!;
    // The dollars lead, and the share follows in the quiet tone.
    assert.equal(cost.warnings[0].text, 'Waiting on subagents took $1.51');
    assert.match(cost.warnings[0].quiet!, /^21% of /);
    assert.equal(
      cost.warnings[0].title,
      `$1.51 of $7.20 went to ${warning.requests} waits, ${warning.timedOut} of them timed out`,
    );
    assert.deepEqual(
      cost.tabs.map((tab) => tab.name),
      ['Usage', 'Tools'],
    );
    const tools = cost.tabs[1].parts[0];
    assert.deepEqual(
      tools.rows.map((row) => [row.label, row.percent]),
      [
        ['No tool result', '32%'],
        ['Waits', '21%'],
        ['Other tool results', '18%'],
        ['File read', '17%'],
        ['Test or build', '13%'],
      ],
    );
    const waits = tools.rows.find((row) => row.label === 'Waits')!;
    assert.equal(waits.title, `$1.51, ${warning.requests} requests, 21% of ${of} (wait_agent 36, write_stdin 6)`);
    assert.equal(waits.percent, `${Math.round(warning.share * 100)}%`);
    assert.match(tools.rows[2].title, /, 28 requests, 18% of .* \(other 12, git 10, search 6\)$/);
    assert.deepEqual(cost.sections[0].facts, {
      parts: ['160 requests', '97% cached', '193k average input'],
      title:
        '30,000,000 of 30,900,000 input tokens served from the cache. 193,125 input tokens per request on average.',
    });
  }
  // The session splits into the main agent and its delegated work. The turn delegated nothing,
  // so it has no split bar, no Delegated section and no dollars on its heading.
  const split = session.detailList!.cost!;
  assert.deepEqual(
    split.sections.map((section) => [section.label, section.detail]),
    [
      ['Main agent', 'GPT-6.1-Sol'],
      ['Delegated', '3 agents'],
    ],
  );
  assert.equal(Number.parseInt(split.split!.main) + Number.parseInt(split.split!.delegated), 100);
  assert.equal(turn.detailList!.cost!.split, undefined);
  assert.equal(turn.detailList!.cost!.sections.length, 1);
  assert.equal(turn.detailList!.cost!.sections[0].value, undefined);
  // Delegated work reads one row per model, with its agent count in its own column.
  const models = split.tabs[0].parts[1];
  assert.deepEqual(
    models.rows.map((row) => [row.label, row.count]),
    [
      ['GPT-6.1-Sol', '2 agents'],
      ['GPT-6-Astra', '1 agent'],
    ],
  );
  assert.equal(models.more, undefined);
  assert.match(models.rows[1].title, /^gpt-6-astra · OpenAI, 1 agent\. \$[0-9.]+, \d+% of delegated work\.$/);
  // Delegated work reads its own tool rows, as shares of delegated work.
  const delegatedTools = split.tabs[1].parts[1].rows;
  assert.deepEqual(
    delegatedTools.map((row) => row.label),
    ['File read', 'Other tool results', 'Test or build', 'No tool result'],
  );
  assert.ok(delegatedTools.every((row) => row.title.includes('% of delegated work')));
});

// An incomplete priced part marks its model row's dollars as a lower bound, as its section does.
test('a session Delegated model row with an incomplete part reads its dollars as a lower bound', () => {
  const main = { ...sonnetPart, model: 'claude-opus-5-5', usage: tokenUsage({ requests: 4, input: 40_000 }) };
  const child = (scopeId: string, model: string, incomplete: boolean) => ({
    ...sonnetPart,
    role: 'delegated' as const,
    scopeId,
    model,
    ...(incomplete ? { incomplete: true } : {}),
    usage: tokenUsage({ requests: 2, input: 10_000, output: 5_000 }),
  });
  const cost = sessionCostProjection([
    main,
    child('agent-1', 'claude-sonnet-5-5', true),
    child('agent-2', 'claude-haiku-5-5', false),
  ]).stats[0].detailList!.cost!;
  assert.match(cost.sections[1].value!, /[+]$/);
  assert.deepEqual(
    cost.tabs[0].parts[1].rows.map((row) => [row.label, row.value.endsWith('+')]),
    [
      ['Sonnet 5.5', true],
      ['Haiku 5.5', false],
    ],
  );
});

// Each delegated model reads its reading name, most expensive first, with its agent count.
// Past three models the rest wait behind the View more expander.
test('the Delegated section lists one row per model with its agent count', () => {
  const main = { ...sonnetPart, model: 'claude-opus-5-5', usage: tokenUsage({ requests: 4, input: 40_000 }) };
  const child = (scopeId: string | undefined, model: string | null, output: number) => ({
    ...sonnetPart,
    role: 'delegated' as const,
    ...(scopeId ? { scopeId } : {}),
    model,
    ...(model?.startsWith('gpt') ? { agent: 'codex' as const, provider: 'openai' } : {}),
    usage: tokenUsage({ requests: 2, input: 10_000, output }),
  });
  const delegatedOf = (parts: SessionCostUsage[]) => {
    const cost = sessionCostProjection(parts).stats[0].detailList!.cost!;
    return { section: cost.sections[1], part: cost.tabs[0].parts[1] };
  };
  const rowsOf = (part: { rows: { label: string; count?: string }[] }) =>
    part.rows.map((row) => [row.label, row.count ?? '']);
  // Two snapshots of one model share its row.
  const sonnets = delegatedOf([
    main,
    child('agent-1', 'claude-sonnet-5-5', 5_000),
    child('agent-2', 'claude-sonnet-5-5-20261001', 6_000),
  ]);
  assert.deepEqual(rowsOf(sonnets.part), [
    ['Sonnet 5.5', '1 agent'],
    ['Sonnet 5.5', '1 agent'],
  ]);
  assert.match(sonnets.part.rows[0].title, /^claude-sonnet-5-5-20261001, 1 agent\. /);
  const six = delegatedOf([
    main,
    child('agent-1', 'claude-sonnet-5-5', 900_000),
    child('agent-2', 'claude-sonnet-5-5', 900_000),
    child('agent-3', 'claude-opus-5-5', 600_000),
    child('agent-4', 'claude-haiku-5-5', 1_000),
    child('agent-5', 'gpt-6.1-sol', 2_000),
    child('agent-6', 'gpt-6-astra', 3_000),
  ]);
  assert.equal(six.section.detail, '6 agents');
  assert.match(six.section.title, /, 6 agents, /);
  assert.deepEqual(rowsOf(six.part).slice(0, 2), [
    ['Sonnet 5.5', '2 agents'],
    ['Opus 5.5', '1 agent'],
  ]);
  assert.equal(six.part.rows.length, 5);
  assert.deepEqual(six.part.more, { shown: 3, open: 'View 2 more models', close: 'Show fewer models' });
  const four = delegatedOf([
    main,
    child('agent-1', 'claude-sonnet-5-5', 900_000),
    child('agent-2', 'claude-opus-5-5', 600_000),
    child('agent-3', 'claude-haiku-5-5', 1_000),
    child('agent-4', 'gpt-6.1-sol', 2_000),
  ]);
  assert.equal(four.part.more?.open, 'View 1 more model');
  // A child with two models counts once in each model's row, and once in the heading.
  const mixed = delegatedOf([
    main,
    child('agent-1', 'claude-sonnet-5-5', 900_000),
    child('agent-1', 'claude-haiku-5-5', 1_000),
    child('agent-2', 'claude-opus-5-5', 200_000),
  ]);
  assert.equal(mixed.section.detail, '2 agents');
  assert.deepEqual(rowsOf(mixed.part), [
    ['Sonnet 5.5', '1 agent'],
    ['Opus 5.5', '1 agent'],
    ['Haiku 5.5', '1 agent'],
  ]);
  // Delegated work without a child scope adds dollars to its model's row and no agent.
  const unscoped = delegatedOf([
    main,
    child('agent-1', 'claude-sonnet-5-5', 5_000),
    child(undefined, 'claude-sonnet-5-5', 5_000),
    child(undefined, 'claude-haiku-5-5', 5_000),
  ]);
  assert.deepEqual(rowsOf(unscoped.part), [
    ['Sonnet 5.5', '1 agent'],
    ['Haiku 5.5', ''],
  ]);
  assert.match(unscoped.section.title, /, 1 agent, and other delegated work, /);
  const none = delegatedOf([main, child(undefined, 'claude-sonnet-5-5', 5_000)]);
  assert.equal(none.section.detail, '');
  assert.match(none.section.title, /, no agent recorded, /);
  // Two invocations that resume one child session hold two scopes, and the child counts once.
  const resumed = delegatedOf([
    main,
    { ...child('invocation:c1:S', 'claude-sonnet-5-5', 900_000), linkedSessionId: 'S' },
    { ...child('invocation:c2:S', 'claude-sonnet-5-5', 900_000), linkedSessionId: 'S' },
    child('agent-2', 'claude-opus-5-5', 200_000),
  ]);
  assert.equal(resumed.section.detail, '2 agents');
  assert.deepEqual(rowsOf(resumed.part)[0], ['Sonnet 5.5', '1 agent']);
  // A model without a price reads its recorded ID and no share. A missing model has its own row.
  const unknown = delegatedOf([
    main,
    child('agent-1', 'claude-sonnet-5-5', 5_000),
    child('agent-2', 'mystery-model-1', 5_000),
    child('agent-3', null, 5_000),
  ]);
  const mystery = unknown.part.rows.find((row) => row.label === 'mystery-model-1')!;
  assert.deepEqual([mystery.value, mystery.percent, mystery.share], ['cost unavailable', '', 0]);
  assert.ok(unknown.part.rows.some((row) => row.label === 'Model not recorded'));
  // The turn ranks its models by each subagent's price, not by how many children they hold.
  const priced = (model: string, recordedCost: number) =>
    agent({ model, spendFound: true, spend: [{ model, recordedCost, costBasis: 'list', usage: tokenUsage({}) }] });
  const turnCost = toCard(
    turn({
      model: 'claude-opus-5-5',
      usage: main.usage,
      usageParts: [main],
      agents: [
        priced('claude-sonnet-5-5', 1),
        priced('claude-sonnet-5-5', 1),
        priced('claude-haiku-5-5', 0.5),
        priced('claude-haiku-5-5', 0.5),
        priced('claude-opus-5-5', 9),
      ],
    }),
    false,
    NOW,
  ).chips.find((chip) => chip.metric === 'cost')!.detailList!.cost!;
  assert.equal(turnCost.sections[1].detail, '5 agents');
  assert.ok(turnCost.split);
  assert.deepEqual(rowsOf(turnCost.tabs[0].parts[1]), [
    ['Opus 5.5', '1 agent'],
    ['Sonnet 5.5', '2 agents'],
    ['Haiku 5.5', '2 agents'],
  ]);
});

for (const scope of ['turn', 'session'] as const)
  test(`${scope} cost charts retain priced work across unavailable and recorded-only scopes`, () => {
    type ChartUsage = SessionCostUsage & TurnUsagePart;
    const priced: ChartUsage = {
      ...sonnetPart,
      usage: tokenUsage({ requests: 1, input: 100_000, cacheRead: 100_000, output: 10_000 }),
    };
    const unknown: ChartUsage = {
      ...priced,
      model: 'unlisted-model',
      usage: tokenUsage({ requests: 1, input: 900_000, cacheRead: 0, output: 90_000 }),
    };
    const child = { ...priced, role: 'delegated' as const, scopeId: 'child' };
    const project = (main: ChartUsage[], children: ChartUsage[], childOverrides: Partial<TurnAgent> = {}) => {
      const usage = emptyUsage();
      for (const part of main) addUsage(usage, part.usage);
      const chips = [
        toCard(
          turn({
            model: main[0]?.model ?? null,
            usage,
            usageParts: main,
            agents: children.map((part) =>
              agent({
                model: part.model,
                spendFound: true,
                spend: [{ ...part, usageParts: [part] }],
                ...childOverrides,
              }),
            ),
          }),
          false,
          NOW,
        ).chips.find((chip) => chip.metric === 'cost'),
        sessionCostProjection([...main, ...children]).stats[0],
      ];
      return [chips[scope === 'turn' ? 0 : 1]];
    };
    for (const chip of project([unknown], [child])) {
      assert.ok(chip);
      assert.ok(chip.label.endsWith('+'));
      const detail = chip.detailList!;
      const chart = detail.cost!;
      assert.ok(chart, 'unpriced main usage hid the priced child chart');
      assert.equal(chart.sections[0].value, 'cost unavailable');
      assert.match(chart.sections[0].title, /cost unavailable/);
      assert.equal(chart.tabs[0].parts[0].empty, 'Cost unavailable');
      assert.ok(chart.tabs[0].parts[1].rows.some((row) => row.share > 0));
      assert.equal(chart.split, undefined);
      assert.doesNotMatch(JSON.stringify(chart.sections), /of the total/);
      assert.match(detail.footer!.join('\n'), /unlisted-model.*no reliable list price for this usage/);
    }
    if (scope === 'turn') {
      for (const [childOverrides, explanation] of [
        [{ spendPartial: true }, 'Some nested subagents are still running or left no record. This is the cost so far.'],
        [{ spendPartial: true, agentType: 'claude-cli' }, 'Claude CLI did not report the full cost of this run.'],
        [{ status: 'launched' }, 'This subagent recorded no ending. This is the cost Arc read.'],
      ] as const) {
        const chip = project([unknown], [child], childOverrides)[0]!;
        const detail = chip.detailList!;
        assert.ok(detail.cost, 'the priced child must keep the chart available');
        assert.ok(chip.label.endsWith('+'));
        assert.ok(
          detail.footer?.some((line) => line.startsWith('Audit the parser') && line.endsWith(explanation)),
          `the chart footer lost the child explanation: ${explanation}`,
        );
      }
    }
    for (const chip of project([priced], [child, { ...unknown, role: 'delegated', scopeId: 'unknown-child' }])) {
      const chart = chip!.detailList!.cost!;
      assert.equal(chart.split, undefined);
      assert.ok(chip!.label.endsWith('+'));
      assert.ok(chart.sections[1].value!.endsWith('+'));
      const rows = chart.tabs[0].parts[1].rows;
      assert.match(rows.find((row) => row.share > 0)!.title, /of priced delegated work/);
      const missing = rows.find((row) => row.value === 'cost unavailable')!;
      assert.deepEqual([missing.percent, missing.share], ['', 0]);
    }
    for (const chip of project([priced, unknown], [child])) {
      const chart = chip!.detailList!.cost!;
      assert.ok(chart.sections[0].value!.endsWith('+'));
      assert.equal(chart.split, undefined);
      const rows = chart.tabs[0].parts[0].rows;
      assert.match(rows.find((row) => row.label === 'Output')!.title, /10,000 tokens, .*of priced main agent cost/);
      assert.match(
        rows.find((row) => row.label === 'Cached input reads')!.title,
        /100,000 tokens.*50% of input tokens/,
      );
      assert.doesNotMatch(JSON.stringify(rows), /90,000|900,000/);
      assert.match(chip!.detailList!.footer!.join('\n'), /unlisted-model/);
    }
    for (const chip of project([], [child])) {
      const chart = chip!.detailList!.cost!;
      assert.equal(chart.sections[0].value, 'no billed usage');
      assert.equal(chart.tabs[0].parts[0].empty, 'No billed usage');
      assert.ok(chart.tabs[0].parts[1].rows.some((row) => row.share > 0));
    }
    for (const recordedCost of [0, 2.5]) {
      for (const chip of project([{ ...unknown, recordedCost, costBasis: 'list' }], [child])) {
        const chart = chip!.detailList!.cost!;
        assert.equal(chart.sections[0].value, formatCost(recordedCost) ?? '$0');
        assert.equal(chart.tabs[0].parts[0].empty, 'No breakdown recorded');
        assert.doesNotMatch(JSON.stringify(chart), /unavailable/);
      }
      for (const chip of project([priced], [{ ...child, recordedCost, costBasis: 'list' }])) {
        const chart = chip!.detailList!.cost!;
        assert.equal(chart.sections[1].value, formatCost(recordedCost) ?? '$0');
        if (!recordedCost) {
          assert.equal(chart.tabs[0].parts[1].rows[0].percent, '');
          assert.doesNotMatch(chart.tabs[0].parts[1].rows[0].title, /%/);
        }
      }
    }
    for (const chip of project([priced, { ...unknown, recordedCost: 2.5, costBasis: 'list' }], [child])) {
      assert.equal(chip!.detailList!.cost!.tabs[0].parts[0].empty, 'No breakdown recorded for $2.50');
    }
    for (const chip of project([unknown], [{ ...child, model: 'another-unlisted-model' }])) {
      assert.equal(chip, undefined, 'fully unavailable usage invented chart dollars');
    }
    const captured = {
      main: { dollars: 4, partial: false },
      delegated: { dollars: 6, partial: false },
      combined: { dollars: 10, partial: false },
    };
    const saved = sessionCostProjection(
      [{ ...unknown, recordedCost: 4, costBasis: 'list' }, child],
      false,
      {},
      captured,
    ).stats[0];
    assert.equal(saved.label, '$10');
    assert.equal(saved.detailList!.cost!.sections[0].value, '$4.00');
    assert.equal(saved.detailList!.cost!.sections[1].value, '$6.00');
    assert.equal(saved.detailList!.cost!.tabs[0].parts[0].empty, 'No breakdown recorded');
  });

// Model names match the CLI lists in the Main agent detail and Delegated rows.
test('the cost popovers name models with the display names their CLIs list', () => {
  const labels = modelLabels([
    [{ value: 'fable', resolvedModel: 'claude-fable-5-1', label: 'Fable 5.1' }],
    [{ value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' }],
  ]);
  const main = { ...sonnetPart, model: 'claude-fable-5-1', usage: tokenUsage({ requests: 4, input: 40_000 }) };
  const delegated = (model: string, agentKind: 'claude' | 'codex') => ({
    ...sonnetPart,
    agent: agentKind,
    role: 'delegated' as const,
    scopeId: model,
    model,
    usage: tokenUsage({ requests: 2, input: 10_000, output: 5_000 }),
  });
  const child = (model: string) =>
    agent({
      model,
      spendFound: true,
      spend: [{ model, usage: tokenUsage({ requests: 2, input: 10_000 }), usageParts: [delegated(model, 'claude')] }],
    });
  const shown = turn({
    model: 'claude-fable-5-1',
    usage: main.usage,
    usageParts: [main],
    agents: [child('claude-fable-5-1'), child('claude-sonnet-5-5'), child('claude-mystery-1')],
  });
  const turnCost = toCard(shown, false, NOW, [], null, false, new Set(), [], null, labels).chips.find(
    (chip) => chip.metric === 'cost',
  )!.detailList!.cost!;
  assert.equal(turnCost.sections[0].detail, 'Fable 5.1');
  assert.deepEqual(turnCost.tabs[0].parts[1].rows.map((row) => row.label).sort(), [
    'Fable 5.1',
    'Sonnet 5.5',
    'claude-mystery-1',
  ]);
  const plain = toCard(shown, false, NOW).chips.find((chip) => chip.metric === 'cost')!.detailList!.cost!;
  assert.equal(plain.sections[0].detail, 'Fable 5.1', 'a popover without lists lost the family name');
  const session = sessionCostProjection(
    [main, delegated('claude-fable-5-1', 'claude'), delegated('gpt-6.1-sol', 'codex')],
    false,
    { labels },
  ).stats[0].detailList!.cost!;
  assert.equal(session.sections[0].detail, 'Fable 5.1');
  assert.deepEqual(session.tabs[0].parts[1].rows.map((row) => row.label).sort(), ['Fable 5.1', 'GPT-6.1-Sol']);
});

// The compact names on a card read the model list's spelling, then the hyphenated GPT spelling.
test('a GPT turn names its models with the model list spelling in the header, child rows and log', () => {
  const shown = turn({
    agent: 'codex',
    model: 'gpt-6.1-sol',
    steps: [step({ name: 'spawn_agent', id: 'agent-1', detail: 'Audit the parser' })],
    stepCount: 1,
    agents: [agent({ toolUseId: 'agent-1', model: 'openai.gpt-6.2-sol', effort: 'high', spend: [] })],
  });
  const plain = toCard(shown, true, NOW);
  assert.equal(plain.model, 'GPT-6.1-Sol');
  assert.equal(plain.agents[0].model, 'GPT-6.2-Sol');

  const labels = modelLabels([[{ value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol Listed' }]]);
  const listed = toCard(shown, true, NOW, [], null, false, new Set(), [], null, labels);
  assert.equal(listed.model, 'GPT-6.1-Sol');
  assert.equal(listed.agents[0].model, 'GPT-6.2 Sol Listed');
  assert.equal(logOf(shown, null, true, NOW, labels).rows[0].figure, 'GPT-6.2 Sol Listed high');
  assert.match(listed.chips.find((chip) => chip.metric === 'agents')!.detail, /GPT-6\.2 Sol Listed high/);
});

// A Claude turn header reads the name the model picker shows, with or without a model list.
test('a Claude turn header reads the model name with and without a model list', () => {
  const labels = modelLabels([
    [
      { value: 'fable', resolvedModel: 'claude-fable-5-1', label: 'Fable 5.1' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', label: 'Opus 5.5' },
    ],
  ]);
  for (const [model, name] of [
    ['claude-fable-5-1', 'Fable 5.1'],
    ['claude-opus-5-5', 'Opus 5.5'],
  ]) {
    const shown = turn({ model });
    assert.equal(
      toCard(shown, true, NOW, [], null, false, new Set(), [], null, labels).model,
      name,
      `${model} with a list`,
    );
    assert.equal(toCard(shown, true, NOW).model, name, `${model} without a list`);
  }
});

// Two Bedrock Runtime profiles of one model publish separate labels, and the global one can come first.
test('a Bedrock turn header reads the label of its own profile when the Global profile is listed first', () => {
  for (const [listed, expected] of [
    [
      [
        { value: 'global.openai.gpt-6.3-astra', label: 'GPT-6.3 Astra (Global)' },
        { value: 'us.openai.gpt-6.3-astra', label: 'GPT-6.3 Astra (US)' },
      ],
      [
        ['us.openai.gpt-6.3-astra', 'GPT-6.3 Astra (US)'],
        ['global.openai.gpt-6.3-astra', 'GPT-6.3 Astra (Global)'],
        ['openai.gpt-6.3-astra', 'GPT-6.3 Astra (Global)'],
      ],
    ],
    // A Claude model ID reads its label through the deployment suffix.
    [
      [
        { value: 'global.anthropic.claude-opus-5-5', label: 'Opus 5.5 (Global)' },
        { value: 'us.anthropic.claude-opus-5-5', label: 'Opus 5.5 (US)' },
      ],
      [
        ['us.anthropic.claude-opus-5-5-v1:0', 'Opus 5.5 (US)'],
        ['us.anthropic.claude-opus-5-5-20261001-v1:0', 'Opus 5.5 (US)'],
        ['global.anthropic.claude-opus-5-5-v1:0', 'Opus 5.5 (Global)'],
        ['anthropic.claude-opus-5-5-v1:0', 'Opus 5.5 (Global)'],
      ],
    ],
  ] as const) {
    const labels = modelLabels([[...listed]]);
    for (const [model, name] of expected)
      assert.equal(toCard(turn({ model }), true, NOW, [], null, false, new Set(), [], null, labels).model, name, model);
  }
  const older = new Map([['us.anthropic.claude-opus-5-5-v1:0', 'Opus 5.5 (US)']]);
  assert.equal(friendlyModel('us.anthropic.claude-opus-5-5-v1:0', older), 'Opus 5.5 (US)');
});

// A model list can spell a GPT model differently from the hyphenated fallback. Every name on the
// card, its child rows and their popovers, and the session figures then reads the list's spelling,
// including a main agent without usage parts, a child without usage parts and usage without a price.
test('a listed GPT spelling reaches child cost records, main fallback, unpriced usage and turn context', () => {
  const labels = modelLabels([[{ value: 'gpt-5.6-sol', label: 'GPT-5.6-Sol Listed' }]]);
  const usage = tokenUsage({ requests: 1, input: 1_000_000 });
  const part = {
    model: 'gpt-5.6-sol',
    provider: 'openai',
    contextWindow: 272_000,
    contextBand: 'short' as const,
    inferenceClass: null,
    serviceTier: 'default',
    usage,
  };
  const unpriced = { ...part, serviceTier: 'unsupported' };
  const shown = turn({
    agent: 'codex',
    model: 'gpt-5.6-sol',
    provider: 'openai',
    usage,
    contextTokens: 200_000,
    contextWindow: null,
    agents: [
      agent({
        model: 'gpt-5.6-sol',
        spendFound: true,
        spend: [{ model: 'gpt-5.6-sol', provider: 'openai', usage, usageParts: [part, unpriced] }],
      }),
      agent({
        description: 'Check the writer',
        model: 'gpt-5.6-sol',
        spendFound: true,
        spend: [{ model: 'gpt-5.6-sol', provider: 'openai', contextWindow: 272_000, usage }],
      }),
    ],
  });
  // Only the raw ID and the listed spelling remain once the list names the model.
  const fallback = /GPT-5\.6-Sol(?! Listed)/;
  const listed = toCard(shown, false, NOW, [], null, false, new Set(), [], null, labels);
  assert.doesNotMatch(JSON.stringify(listed), fallback);
  const childCost = listed.agents[0].figures.find((figure) => figure.metric === 'cost')!;
  assert.match(JSON.stringify(childCost.record), /"label":"GPT-5\.6-Sol Listed"/);
  assert.match(JSON.stringify(childCost.record), /Cost unavailable for GPT-5\.6-Sol Listed/);
  const secondCost = listed.agents[1].figures.find((figure) => figure.metric === 'cost')!;
  assert.match(JSON.stringify(secondCost.record), /"label":"GPT-5\.6-Sol Listed"/);
  const cost = JSON.stringify(listed.chips.find((chip) => chip.metric === 'cost')!.detailList);
  assert.match(cost, /Main agent · GPT-5\.6-Sol Listed/);
  assert.match(cost, /Check the writer · GPT-5\.6-Sol Listed/);
  assert.match(
    listed.chips.find((chip) => chip.label.includes(' ctx '))!.detail,
    /Arc estimated this window size from the model and provider\./,
  );
  // Without a list, the same card reads the hyphenated fallback.
  assert.match(JSON.stringify(toCard(shown, false, NOW)), /Main agent · GPT-5\.6-Sol"/);
  const session = sessionCostProjection(
    [
      { agent: 'codex', role: 'main', ...part },
      { agent: 'codex', role: 'main', ...unpriced },
      { agent: 'codex', role: 'delegated', ...unpriced },
      { agent: 'codex', role: 'delegated', scopeId: 'scope', ...part },
      { agent: 'codex', role: 'delegated', scopeId: 'scope', ...unpriced },
    ],
    false,
    { labels },
  ).stats[0];
  assert.doesNotMatch(JSON.stringify(session), fallback);
  assert.match(session.partialDetail!, /Cost unavailable for Codex · GPT-5\.6-Sol Listed/);
  assert.match(
    JSON.stringify(session.detailList),
    /Delegated work[\s\S]*Codex · GPT-5\.6-Sol Listed · OpenAI: cost unavailable/,
  );
  const mainOnly = sessionCostProjection(
    [
      { agent: 'codex', role: 'main', ...part },
      { agent: 'codex', role: 'main', ...unpriced },
    ],
    false,
    { labels },
  ).stats[0];
  assert.match(JSON.stringify(mainOnly.detailList), /Cost unavailable for Codex · GPT-5\.6-Sol Listed/);
});

// A turn's delegated tool rows read the tool kinds its subagents' usage parts carry, whether the
// part's dollars come from its usage or from a recorded list cost.
for (const recorded of [false, true]) {
  test(`the turn Tools tab lists the delegated tool rows${recorded ? ' when the child recorded its list cost' : ''}`, () => {
    const main = { ...sonnetPart, model: 'claude-opus-5-5', usage: tokenUsage({ requests: 4, input: 40_000 }) };
    const read = tokenUsage({ requests: 3, input: 30_000, output: 3_000 });
    const child = agent({
      model: 'claude-sonnet-5-5',
      spendFound: true,
      spend: [
        {
          model: 'claude-sonnet-5-5',
          ...(recorded ? { recordedCost: 1, costBasis: 'list' } : {}),
          usage: tokenUsage({ requests: 5, input: 50_000, output: 5_000 }),
          usageParts: [
            {
              ...sonnetPart,
              usage: tokenUsage({ requests: 5, input: 50_000, output: 5_000 }),
              tools: { requests: 3, kinds: { 'file read': { requests: 3, usage: read } } },
            },
          ],
        },
      ],
    });
    const cost = toCard(
      turn({ model: 'claude-opus-5-5', usage: main.usage, usageParts: [main], agents: [child] }),
      false,
      NOW,
    ).chips.find((chip) => chip.metric === 'cost')!.detailList!.cost!;
    assert.deepEqual(
      cost.tabs.map((tab) => tab.name),
      ['Usage', 'Tools'],
    );
    assert.deepEqual(cost.tabs[1].parts[0].rows, []);
    // The Main agent section has no tool rows, so it says so where its rows would be.
    assert.equal(cost.tabs[1].parts[0].empty, 'No tool results');
    assert.equal(cost.tabs[1].parts[1].empty, undefined);
    assert.deepEqual(cost.tabs[1].parts[1].rows.map((row) => row.label).sort(), ['File read', 'No tool result']);
    if (!recorded) {
      assert.deepEqual(
        cost.tabs[1].parts[1].rows.map((row) => [row.label, row.percent]),
        [
          ['File read', '60%'],
          ['No tool result', '40%'],
        ],
      );
    }
    assert.equal(cost.sections[1].facts!.parts[0], '5 requests');
  });
}

// A subagent that has spent nothing yet still holds a model row, so the model rows count every
// agent the heading counts, and the heading's dollars read as a lower bound.
test('the turn Delegated section gives an agent with no spend a cost unavailable row', () => {
  const main = { model: 'claude-sonnet-5', usage: tokenUsage({ requests: 2, input: 50_000, output: 2000 }) };
  const spend = [{ model: 'claude-haiku-4-5', usage: tokenUsage({ requests: 1, input: 100_000, output: 1000 }) }];
  const hero = heroOf(
    turn({
      ...main,
      agents: [
        agent({ id: 'a1', description: 'Planner', spendFound: true, spend }),
        agent({ id: 'a2', description: 'Reviewer', model: 'claude-opus-5-5', spend: [] }),
      ],
    }),
  );
  assert.equal(hero.sections[1].detail, '2 agents');
  assert.match(hero.sections[1].value!, /[+]$/, 'the Delegated dollars read as exact');
  assert.match(hero.sections[1].title, /^At least /);
  assert.deepEqual(
    hero.tabs[0].parts[1].rows.map((row) => [row.label, row.count]),
    [
      ['Haiku 4.5', '1 agent'],
      ['Opus 5.5', '1 agent'],
    ],
  );
  assert.equal(hero.tabs[0].parts[1].rows[1].value, 'cost unavailable');
  // Delegated work with no priced dollars keeps its section and drops the split bar.
  const unpriced = heroOf(
    turn({ ...main, agents: [agent({ id: 'a2', description: 'Reviewer', model: 'claude-opus-5-5', spend: [] })] }),
  );
  assert.equal(unpriced.split, undefined, 'the split bar read Main agent 100%');
  assert.equal(unpriced.sections[1].label, 'Delegated');
});

// A lower bound marks only the model rows whose own dollars are partial. Incomplete usage of the
// child as a whole names no model, so it still marks every row of that child.
test('a turn Delegated model row reads a lower bound only for the model whose part is partial', () => {
  const main = { model: 'claude-sonnet-5', usage: tokenUsage({ requests: 2, input: 50_000, output: 2000 }) };
  const spend = [
    { model: 'claude-haiku-4-5', unclassifiedCacheWrite: 100, usage: tokenUsage({ requests: 1, input: 100_000 }) },
    { model: 'claude-opus-5-5', usage: tokenUsage({ requests: 1, input: 100_000, output: 1000 }) },
  ];
  const marks = (over: Partial<TurnAgent>) => {
    const hero = heroOf(turn({ ...main, agents: [agent({ id: 'a1', spendFound: true, spend, ...over })] }));
    assert.match(hero.sections[1].value!, /[+]$/, 'the Delegated dollars do not read as a lower bound');
    return hero.tabs[0].parts[1].rows.map((row) => [row.label, row.value.endsWith('+')]);
  };
  assert.deepEqual(marks({}), [
    ['Opus 5.5', false],
    ['Haiku 4.5', true],
  ]);
  assert.deepEqual(marks({ spendIncomplete: true }), [
    ['Opus 5.5', true],
    ['Haiku 4.5', true],
  ]);
});

// A dispatched session's partial part marks its own model row. A short read names no model, so it
// marks every row of that session.
test('a turn Delegated model row of a dispatched session reads a lower bound only for its partial part', () => {
  const main = { model: 'claude-sonnet-5', usage: tokenUsage({ requests: 2, input: 50_000, output: 2000 }) };
  const parts = [
    dispatchedPart(1_000_000, { own: true, incomplete: true }),
    dispatchedPart(2_000_000, { own: true, model: 'claude-opus-5-5' }),
  ];
  const marks = (short: boolean) => {
    const hero = heroOf(turn(main), [dispatchedCost({ parts, short })]);
    assert.match(hero.sections[1].value!, /[+]$/, 'the Delegated dollars do not read as a lower bound');
    return hero.tabs[0].parts[1].rows.map((row) => [row.label, row.value.endsWith('+')]);
  };
  assert.deepEqual(marks(false), [
    ['Opus 5.5', false],
    ['Haiku 4.5', true],
  ]);
  assert.deepEqual(marks(true), [
    ['Opus 5.5', true],
    ['Haiku 4.5', true],
  ]);
});

test('wait warning fixture signs the turn and session cost figures under a quarter of the session total', () => {
  const payload = waitWarningPayload() as { cards: TurnCard[]; stats: Record<string, SessionStatChip[]> };
  const turnFigure = payload.cards[0].chips.find((chip) => chip.metric === 'cost')!;
  assert.deepEqual(
    turnFigure.warnings?.map((warning) => warning.scope),
    ['wait'],
  );
  assert.match(
    String(turnFigure.detailList?.entries[0].label),
    /^Waiting on subagents took 21% of this turn's main agent cost/,
  );
  const sessionCost = payload.stats.s1.find((chip) => chip.metric === 'cost')!;
  const wait = sessionCost.warnings?.find((warning) => warning.scope === 'wait');
  assert.ok(wait?.scope === 'wait' && wait.waitCost / Number(sessionCost.dollars) < 0.25);
});

test('a turn that holds a compaction names it under Included above', () => {
  const plain = tokenUsage({ requests: 4, input: 20_000, cacheRead: 400_000, output: 3_000 });
  const estimated = tokenUsage({ requests: 1, cacheRead: 300_000, output: 12_000 });
  const ran = turn({
    model: 'claude-sonnet-5',
    usage: tokenUsage({ requests: 5, input: 20_000, cacheRead: 700_000, output: 15_000 }),
    usageParts: [
      { ...sonnetPart, usage: plain },
      { ...sonnetPart, compactionEstimate: true, usage: estimated },
    ],
  });
  const list = toCard(ran, false, NOW).chips.find((chip) => chip.metric === 'cost')!.detailList!;
  assert.deepEqual(
    list.entries.slice(-2).map((entry) => entry.label),
    ['Included above', '1 compaction'],
  );
  assert.match(String(list.entries.at(-1)?.value), /^\$\d+\.\d\d$/);
  assert.deepEqual(list.footer, ['Compaction costs are estimates. Claude Code records no usage for a compaction.']);
  const none = toCard(
    turn({ model: 'claude-sonnet-5', usage: plain, usageParts: [{ ...sonnetPart, usage: plain }] }),
    false,
    NOW,
  );
  assert.ok(!none.chips.find((chip) => chip.metric === 'cost')?.detailList?.entries.some((entry) => entry.group));
});

// Input at $2 per million tokens list price, from a Claude request on a Bedrock profile.
const bedrockPart = (profile: string | undefined, millions: number, over: Partial<TurnUsagePart> = {}) => ({
  ...sonnetPart,
  inferenceClass:
    profile === 'us-gov'
      ? ('bedrock-govcloud' as const)
      : profile === 'global' || profile === 'unknown'
        ? null
        : ('bedrock-regional' as const),
  ...(profile === undefined ? {} : { bedrockProfile: profile }),
  usage: tokenUsage({ requests: 1, input: millions * 1_000_000 }),
  ...over,
});
const estimatedPart = (inferenceClass: TurnUsagePart['inferenceClass'], millions: number) =>
  bedrockPart(undefined, millions, { inferenceClass, compactionEstimate: true });
const partsTurn = (parts: TurnUsagePart[], over: Partial<Turn> = {}) =>
  turn({ model: 'claude-sonnet-5', usage: tokenUsage({ requests: parts.length }), usageParts: parts, ...over });
const shownIncluded = (chip: { detailList?: StatDetailList }) =>
  chip.detailList!.cost!.included.map((row) => `${row.label} ${row.value}`);

test.each<[string, TurnUsagePart[], string[]]>([
  ['US', [bedrockPart('us', 0.7)], ['Bedrock US +10% $0.14']],
  ['EU', [bedrockPart('eu', 0.7)], ['Bedrock EU +10% $0.14']],
  ['Japan', [bedrockPart('jp', 0.7)], ['Bedrock Japan +10% $0.14']],
  ['Australia', [bedrockPart('au', 0.7)], ['Bedrock Australia +10% $0.14']],
  ['India', [bedrockPart('in', 0.7)], ['Bedrock India +10% $0.14']],
  ['GovCloud', [bedrockPart('us-gov', 0.5)], ['Bedrock GovCloud +20% $0.20']],
  ['EU and US', [bedrockPart('eu', 0.5), bedrockPart('us', 0.5)], ['Bedrock US and EU +10% $0.20']],
  ['GovCloud and US', [bedrockPart('us-gov', 2.5), bedrockPart('us', 5)], ['Bedrock US and GovCloud $2.00']],
  [
    'three regions',
    [bedrockPart('us', 0.5), bedrockPart('eu', 0.5), bedrockPart('jp', 0.5)],
    ['Bedrock regions +10% $0.30'],
  ],
  [
    'three regions with two percents',
    [bedrockPart('us', 0.5), bedrockPart('eu', 0.5), bedrockPart('us-gov', 0.5)],
    ['Bedrock regions $0.40'],
  ],
  [
    'US and usage without a region',
    [bedrockPart('us', 0.5), bedrockPart(undefined, 0.5)],
    ['Bedrock regions +10% $0.20'],
  ],
  ['US beside Global', [bedrockPart('us', 0.7), bedrockPart('global', 5)], ['Bedrock US +10% $0.14']],
  ['less than a cent', [bedrockPart('us', 0.01)], ['Bedrock US +10% <$0.01']],
  ['exactly one cent', [bedrockPart('us-gov', 0.025)], ['Bedrock GovCloud +20% $0.01']],
  ['Global', [bedrockPart('global', 0.7)], []],
  ['an unknown profile', [bedrockPart('unknown', 0.7)], []],
  ['the direct API', [{ ...sonnetPart, usage: tokenUsage({ requests: 1, input: 700_000 }) }], []],
  ['a direct in-region request', [bedrockPart(undefined, 0.7, { inferenceClass: 'in-region' })], []],
  [
    'US with a compaction',
    [bedrockPart('us', 0.5), estimatedPart('bedrock-regional', 0.5)],
    ['1 compaction $1.10', 'Bedrock US +10% $0.20'],
  ],
  [
    'US with a compaction at list price',
    [bedrockPart('us', 0.5), estimatedPart(null, 0.5)],
    ['1 compaction $1.00', 'Bedrock US +10% $0.10'],
  ],
  [
    'two regions with a compaction',
    [bedrockPart('us', 0.5), bedrockPart('eu', 0.5), estimatedPart('bedrock-regional', 0.5)],
    ['1 compaction $1.10', 'Bedrock regions +10% $0.30'],
  ],
  [
    'Global with a compaction from a regional request',
    [bedrockPart('global', 0.5), estimatedPart('bedrock-regional', 0.5)],
    ['1 compaction $1.10', 'Bedrock regions +10% $0.10'],
  ],
])('the turn cost popover names the Bedrock surcharge last under Included above: %s', (_, parts, shown) => {
  const figure = costFigure(toCard(partsTurn(parts), false, NOW));
  assert.deepEqual(shownIncluded(figure), shown);
  const entries = figure.detailList!.entries;
  const heading = entries.findIndex((entry) => entry.group);
  if (shown.length) {
    assert.ok(heading >= 0);
    assert.deepEqual(
      entries.slice(heading).map((entry) => entry.label),
      ['Included above', ...shown.map((row) => row.replace(/ \S+$/, ''))],
    );
  } else {
    assert.equal(heading, -1, 'an empty group appeared below the cost');
  }
  assert.equal(
    /Bedrock/.test(figure.detail),
    shown.some((row) => row.includes('Bedrock')),
  );
  // The closed figure has the total alone, and no name of its own.
  assert.equal(figure.label, formatCost(turnCost(partsTurn(parts)).dollars));
  assert.equal(figure.name, undefined);
});

test('a Bedrock turn read from a transcript shows the surcharge of its recorded profile', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'test', 'fixtures', 'bedrock-tool-calls.jsonl'),
    'utf8',
  );
  const read = (profile: string) => {
    const file = path.join(tempDir('arc-bedrock-row-'), 'session.jsonl');
    fs.writeFileSync(file, source.replace('us.anthropic.', `${profile}.anthropic.`));
    return costFigure(toCard(readSession(file, 'sess').turns[0], false, NOW));
  };
  assert.deepEqual(shownIncluded(read('us')), ['Bedrock US +10% $0.02']);
  assert.deepEqual(shownIncluded(read('us-gov')), ['Bedrock GovCloud +20% $0.03']);
  assert.deepEqual(shownIncluded(read('global')), []);
});

test('a turn counts the Bedrock surcharge of its delegated work once, and a subagent popover names its own', () => {
  const child = bedrockPart('us', 1);
  const row = agent({
    id: 'child',
    agentType: 'claude-cli',
    model: 'claude-sonnet-5',
    spendFound: true,
    spend: [{ model: child.model, provider: null, usage: child.usage, usageParts: [child] }],
  });
  const main = bedrockPart('us', 0.5);
  const card = toCard(partsTurn([main], { agents: [row] }), false, NOW);
  assert.deepEqual(shownIncluded(costFigure(card)), ['Bedrock US +10% $0.30']);
  // The row names the surcharge of its own usage, in its popover and that popover's text alone.
  const own = card.agents[0].figures.find((figure) => figure.metric === 'cost')!;
  assert.deepEqual(shownIncluded({ detailList: own.record }), ['Bedrock US +10% $0.20']);
  assert.match(own.detail!, /\n\nIncluded above\nBedrock US \+10%: \$0\.20/);
  assert.doesNotMatch(own.name!, /Bedrock|Included above/);
  const included = (held: AgentCard) =>
    shownIncluded({ detailList: held.figures.find((figure) => figure.metric === 'cost')!.record });
  const dispatchedRow = (part: TurnUsagePart, runner: 'claude' | 'codex', turnAgent: 'claude' | 'codex') =>
    dispatchedAgentCard(
      'child',
      'Review the card',
      {
        found: true,
        partial: false,
        effort: null,
        models: [{ model: part.model, provider: null, usage: part.usage, usageParts: [part] }],
      },
      'done',
      1000,
      65000,
      2,
      [],
      NOW,
      runner,
      undefined,
      undefined,
      turnAgent,
    );
  assert.deepEqual(included(dispatchedRow(child, 'claude', 'claude')), ['Bedrock US +10% $0.20']);
  assert.deepEqual(included(dispatchedRow(child, 'claude', 'codex')), []);
  assert.deepEqual(included(dispatchedRow(child, 'codex', 'claude')), []);
  assert.deepEqual(included(dispatchedRow(bedrockPart('global', 1), 'claude', 'claude')), []);
  const inCodex = toCard(partsTurn([main], { agent: 'codex', agents: [row] }), false, NOW);
  assert.deepEqual(included(inCodex.agents[0]), []);
  // The closed figure's name holds the breakdown of delegated work, and not the surcharge.
  const listed = toCard(
    partsTurn([{ ...main, bedrockProfile: 'global', inferenceClass: null }], { agents: [row] }),
    false,
    NOW,
  );
  for (const { name, detail } of [costFigure(card), costFigure(listed)]) {
    assert.doesNotMatch(name!, /Bedrock|Included above/);
    assert.equal(name, detail.replace(/\n\nIncluded above\n.*Bedrock US.*/, ''));
  }
  // The dispatched session holds the row's printed usage, and its ledger usage names no region.
  const dispatched = dispatchedCost({
    parts: [{ ...sonnetPart, own: true, inferenceClass: 'bedrock-regional', usage: child.usage }],
    ownSettledAt: NOW,
  });
  const covered = toCard(partsTurn([main], { agents: [row] }), false, NOW, [], null, false, new Set(), [dispatched]);
  assert.deepEqual(shownIncluded(costFigure(covered)), ['Bedrock regions +10% $0.30']);
});

test('a Codex turn or session and a recorded Claude total show no Bedrock surcharge', () => {
  const main = bedrockPart(undefined, 1, {
    model: 'us.openai.gpt-6-sol',
    provider: 'amazon-bedrock',
    inferenceClass: 'geo',
  });
  const codex = partsTurn([main], { agent: 'codex', model: main.model, provider: main.provider });
  const own = turnCost(codex).dollars!;
  assert.ok(own > 0);
  assert.deepEqual(shownIncluded(costFigure(toCard(codex, false, NOW))), []);
  // The Claude session that it dispatched costs $2.20 with its surcharge, which the totals keep.
  const claude = bedrockPart(undefined, 1);
  const dispatched = dispatchedCost({ parts: [{ ...claude, own: true }], ownSettledAt: NOW });
  const session = sessionCostProjection([
    { ...main, agent: 'codex', role: 'main' },
    { ...claude, agent: 'claude', role: 'delegated', scopeId: 'child' },
  ]).stats[0];
  for (const figure of [costFigure(toCard(codex, false, NOW, [], null, false, new Set(), [dispatched])), session]) {
    assert.equal(figure.label, formatCost(own + 2.2));
    assert.deepEqual(shownIncluded(figure), []);
    assert.doesNotMatch(figure.detail, /Included above|Bedrock regions/);
  }
  const recorded = sessionCostProjection([
    { ...bedrockPart(undefined, 1), agent: 'claude', recordedCost: 2.2, costBasis: 'bedrock-list-1.1' },
  ]).stats[0];
  assert.equal(recorded.label, '$2.20');
  assert.doesNotMatch(recorded.detail, /Bedrock US|Bedrock regions|Included above/);
});

test('the session cost popover names the Bedrock surcharge without a region after its other rows', () => {
  const parts = [
    {
      ...sonnetPart,
      agent: 'claude',
      inferenceClass: 'bedrock-regional' as const,
      usage: tokenUsage({ requests: 20, input: 30_000_000 }),
    },
    {
      ...sonnetPart,
      role: 'delegated' as const,
      scopeId: 'child',
      inferenceClass: 'bedrock-regional' as const,
      usage: tokenUsage({ requests: 2, input: 2_950_000 }),
    },
    { ...sonnetPart, agent: 'claude', usage: tokenUsage({ requests: 4, input: 1_000_000 }) },
  ];
  const bare = sessionCostProjection(parts).stats[0];
  assert.equal(bare.label, formatCost(74.49));
  assert.deepEqual(shownIncluded(bare), ['Bedrock regions +10% $6.59']);
  assert.deepEqual(
    bare.detailList!.entries.slice(-2).map((entry) => [entry.label, entry.value]),
    [
      ['Included above', undefined],
      ['Bedrock regions +10%', '$6.59'],
    ],
  );
  const overheads = { expiry: oneExpiry(), quotedAt: NOW, costForm: 'onRead' as const };
  const full = sessionCostProjection(parts, false, overheads).stats[0];
  assert.deepEqual(
    shownIncluded(full).map((row) => row.replace(/ \S+$/, '')),
    ['1 cache expiry added', 'Bedrock regions +10%'],
  );
  // A warning gives the closed figure a name, which leaves the surcharge out.
  const warned = sessionCostProjection(parts, false, { ...overheads, expiry: sidedExpiry(2_000_000) }).stats[0];
  assert.match(warned.detail, /Included above\nBedrock regions \+10%/);
  assert.match(warned.name!, /1 cache expiry added/);
  assert.doesNotMatch(warned.name!, /Included above|Bedrock/);
});

// Cache-expiry counts are lower bounds when any adjacent pair remains unavailable.

test('a cache-expiry count with unavailable pairs is marked as a floor', () => {
  const judged: CacheExpiryFacts = {
    counts: { '5m': 0, '30m': 2, '1h': 1 },
    longestGapMs: null,
    returns: [],
    excluded: 0,
    unavailable: 0,
    truncated: false,
  };
  assert.deepEqual(cacheExpiryReturnCount(judged), { count: 3, atLeast: false });
  assert.deepEqual(cacheExpiryReturnCount({ ...judged, unavailable: 2 }), { count: 3, atLeast: true });
});

test('latest compaction selection follows ordinal when the array is reversed', () => {
  const detail = sessionCompactionContextDetail([
    compactionFact({ ordinal: 2, at: NOW - 60_000, trigger: 'auto' }),
    compactionFact({ ordinal: 1, at: NOW, trigger: 'manual' }),
  ]);
  assert.deepEqual(detail, { entries: [{ label: 'Latest compaction', value: 'Automatic' }] });
});

test('latest compaction selection ignores backward timestamps', () => {
  const detail = sessionCompactionContextDetail([
    compactionFact({ ordinal: 1, at: NOW, trigger: 'auto' }),
    compactionFact({ ordinal: 2, at: NOW - 60_000, trigger: 'manual' }),
  ]);
  assert.deepEqual(detail, { entries: [{ label: 'Latest compaction', value: 'Manual' }] });
});

test('latest compaction selection keeps a null timestamp on the greatest ordinal', () => {
  const detail = sessionCompactionContextDetail([
    compactionFact({ ordinal: 1, at: NOW, trigger: 'auto' }),
    compactionFact({ ordinal: 2, at: null, trigger: 'manual' }),
  ]);
  assert.deepEqual(detail, { entries: [{ label: 'Latest compaction', value: 'Manual' }] });
});

test('latest compaction shows a trigger Arc does not know as its recorded word', () => {
  const value = (trigger: string | null) =>
    sessionCompactionContextDetail([compactionFact({ trigger })])?.entries[0].value;
  assert.equal(value('manual'), 'Manual');
  assert.equal(value('auto'), 'Automatic');
  assert.equal(value('refusal'), 'After a refusal');
  assert.equal(value('scheduled'), 'Scheduled');
  assert.equal(value(''), 'Unknown');
  assert.equal(value(null), 'Unknown');
});

test('indexed compaction detail attaches to context and preserves its existing content', () => {
  const context = {
    metric: 'context' as const,
    compactLabel: '44% ctx',
    kind: 'plain' as const,
    label: '44% ctx',
    detail: 'Context: 12k\nLatest turn cached input reads: $0.39\nExisting caveat.',
    detailList: {
      entries: [
        { label: 'Context', value: '12k' },
        { label: 'Latest turn cached input reads', value: '$0.39' },
      ],
      footer: ['Existing caveat.'],
    },
  };
  const turns = sessionTurnStats({ turnCount: 22, compactionCount: 3, firstTurnAt: NOW - 60_000, lastTurnAt: NOW })[0];
  const merged = withSessionContextDetail(
    [turns, context],
    sessionCompactionContextDetail([compactionFact({ trigger: 'manual' })]),
  );
  assert.deepEqual(merged[1].detailList?.entries, [
    { label: 'Context', value: '12k' },
    { label: 'Latest turn cached input reads', value: '$0.39' },
    { label: 'Latest compaction', value: 'Manual' },
  ]);
  assert.deepEqual(merged[1].detailList?.footer, ['Existing caveat.']);
  assert.equal(
    merged[1].detail,
    'Context: 12k\nLatest turn cached input reads: $0.39\nLatest compaction: Manual\nExisting caveat.',
  );
  assert.deepEqual(merged[0], turns);
});

test('indexed compaction detail falls back to turns and preserves lifetime turn facts', () => {
  const turns = sessionTurnStats({ turnCount: 22, compactionCount: 3, firstTurnAt: NOW - 60_000, lastTurnAt: NOW })[0];
  const [merged] = withSessionContextDetail(
    [turns],
    sessionCompactionContextDetail([compactionFact({ trigger: 'auto' })]),
  );
  assert.deepEqual(
    merged.detailList?.entries.map((entry) => entry.label),
    ['Turns in the main session', 'First to last turn', 'Compactions', 'Latest compaction'],
  );
  assert.equal(merged.detailList?.entries.at(-1)?.value, 'Automatic');
  assert.deepEqual(merged.detailList?.notes, [
    'Turns of subagents and dispatched sessions are not counted.',
    'Elapsed time includes gaps between turns.',
  ]);
  assert.equal(
    merged.detail,
    [
      'Turns in the main session: 22',
      'First to last turn: 1m',
      'Compactions: 3',
      'Latest compaction: Automatic',
      'Turns of subagents and dispatched sessions are not counted.',
      'Elapsed time includes gaps between turns.',
    ].join('\n'),
  );
  assert.match(merged.detail, /Turns of subagents and dispatched sessions are not counted\./);
  assert.match(merged.detail, /Elapsed time includes gaps between turns\./);
});

test('absent indexed compaction evidence adds no row or fallback detail', () => {
  const turns = sessionTurnStats({ turnCount: 1, compactionCount: 7, firstTurnAt: null, lastTurnAt: null })[0];
  assert.equal(sessionCompactionContextDetail([]), null);
  assert.deepEqual(withSessionContextDetail([turns], sessionCompactionContextDetail([])), [turns]);
});

// Join the step label and code in their spoken order.

const said = (s: TurnStep): string => [stepLine(s), stepCode(s)].filter(Boolean).join(' ');
const costLines = (...texts: string[]) =>
  texts.map((text) => {
    const rate = text.match(/^(.*)( [(]([0-9]+)% cached(?: · [^)]+)?[)])$/);
    const scale = rate?.[2].match(/ · ([0-9]+) requests? · ([0-9,.]+)([kMB]?) avg input/);
    const multipliers: Record<string, number> = { '': 1, k: 1_000, M: 1_000_000, B: 1_000_000_000 };
    return rate
      ? {
          text: rate[1],
          cost: true as const,
          cacheHit: {
            percent: Number(rate[3]),
            warning: false,
            ...(scale
              ? {
                  requestScale: [Number(scale[1]), Number(scale[2].replace(',', '')) * multipliers[scale[3]]] as [
                    number,
                    number,
                  ],
                }
              : {}),
          },
        }
      : { text, cost: true as const };
  });

const agent = (over: Partial<TurnAgent> = {}): TurnAgent => ({
  id: null,
  description: 'Audit the parser',
  agentType: 'Explore',
  model: 'claude-haiku-4-5-20251001',
  effort: null,
  spend: [],
  spendFound: false,
  spendPartial: false,
  durationMs: null,
  tokens: null,
  toolUses: null,
  status: 'completed',
  ...over,
});

// Read the card's cost figure label.
const costChip = (card: TurnCard): string | undefined => card.chips.find((c) => c.label.startsWith('$'))?.label;

// Read the card's context figure.
const ctxChip = (card: TurnCard) => card.chips.find((c) => c.label.includes('ctx'));

test('a child commit stays attributed while the turn counts each sha once', () => {
  const card = toCard(subagentCommitTurn(), false, NOW);
  const commits = card.chips.find((chip) => chip.metric === 'commits');
  assert.equal(card.agents[0].figures.find((figure) => figure.metric === 'commits')?.compactLabel, '2 commits');
  assert.deepEqual([commits?.label, commits?.name], ['2 commits', '2 commits, 2 made by a subagent']);
  assert.deepEqual(
    card.commits.map((commit) => [commit.sha, commit.madeBy]),
    [
      ['abc1234a', 'Parser reviewer'],
      ['def5678', 'Parser reviewer'],
    ],
  );
  assert.doesNotMatch(card.commits[0].detail, /made by/, 'the maker line leaves the hover to the name on the row');
  assert.doesNotMatch(
    commitRowSpoken(card.commits[0]),
    /made by Parser reviewer/,
    'the hidden time text repeats attribution that the visible facts already announce',
  );
  assert.equal(sessionStats([subagentCommitTurn()], []).find((chip) => chip.metric === 'commits')?.label, '2 commits');
  const childOnly = subagentCommitTurn();
  childOnly.commits = [];
  assert.equal(sessionStats([childOnly], []).find((chip) => chip.metric === 'commits')?.label, '2 commits');
  const parentOnly = subagentCommitTurn();
  parentOnly.agents = [];
  assert.equal(toCard(parentOnly, false, NOW).chips.find((chip) => chip.metric === 'commits')?.name, '1 commit');
});

test('commit-row projection preserves child attribution and landing order without reading response or activity', () => {
  const subject = subagentCommitTurn();
  subject.landings = [
    {
      id: 'merge:landing',
      sha: 'bbbb2222',
      subject: 'Land topic',
      from: 'topic',
      head: { kind: 'branch', name: 'main' },
      at: Math.max(...toCard(subject, false, NOW).commits.map((row) => row.at)) + 1,
      place: null,
      dir: 'c:/repo',
    },
  ];
  const expected = toCard(subject, false, NOW, ['c:/repo']).commits;
  for (const field of ['summary', 'steps', 'files'])
    Object.defineProperty(subject, field, {
      get() {
        throw new Error(`commit projection read ${field}`);
      },
    });
  assert.deepEqual(commitRowsOf(subject, NOW, ['c:/repo']).rows, expected);
  assert.equal(expected.at(-1)?.kind, 'landing');
  assert.ok(expected.some((row) => row.madeBy));
});

test('a native Codex child supplies both commit rows behind its two-commit figure', () => {
  const file = path.join(tempDir('codex-child-commits-'), 'child.jsonl');
  const record = (type: string, second: number, payload: Record<string, unknown>) => ({
    timestamp: new Date(NOW - 60_000 + second * 1000).toISOString(),
    type,
    payload,
  });
  const records = [
    record('session_meta', 0, { id: 'child', cwd: 'C:/repo', source: 'vscode' }),
    record('event_msg', 1, { type: 'task_started', turn_id: 'child-turn' }),
    record('turn_context', 2, { turn_id: 'child-turn', cwd: 'C:/repo', model: 'gpt-6.1-sol' }),
    record('event_msg', 3, { type: 'user_message', message: 'Fix the parser.' }),
    ...['abc1234', 'def5678'].map((sha, index) =>
      record('event_msg', 4 + index, {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: `commit-${index}`,
          command: 'git commit -m fix',
          status: 'completed',
          exit_code: 0,
          cwd: 'C:/repo',
          stdout: `[main ${sha}] ${index === 0 ? 'Fix the parser' : 'Cover child commits'}\n 1 file changed, 1 insertion(+)`,
        },
      }),
    ),
    record('event_msg', 8, { type: 'task_complete', turn_id: 'child-turn', last_agent_message: 'Finished.' }),
  ];
  fs.writeFileSync(file, records.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  const cache = new AgentSpendCache();
  const parent = turn({ agent: 'codex', commits: [], agents: [agent({ id: 'child', description: 'Parser fixer' })] });
  refreshCodexStructuralAgents([parent], 'parent', [], () =>
    readChildSpend(cache, file, 'completed', spendFileVersion(file), readCodexAgentSpend, 'native', false, NOW),
  );
  const card = toCard(parent, false, NOW);
  assert.equal(card.agents[0].figures.find((figure) => figure.metric === 'commits')?.compactLabel, '2 commits');
  assert.equal(card.chips.find((figure) => figure.metric === 'commits')?.label, '2 commits');
  assert.equal(sessionStats([parent], []).find((figure) => figure.metric === 'commits')?.label, '2 commits');
  assert.deepEqual(
    card.commits.map(({ sha, subject, madeBy }) => [sha, subject, madeBy]),
    [
      ['abc1234', 'Fix the parser', 'Parser fixer'],
      ['def5678', 'Cover child commits', 'Parser fixer'],
    ],
  );
  parent.commits.push({ ...parent.agents[0].commits![0], sha: 'abc1234a' });
  assert.equal(toCard(parent, false, NOW).commits.length, 2);
  assert.equal(sessionStats([parent], []).find((figure) => figure.metric === 'commits')?.label, '2 commits');
});

test('the opening card text distinguishes reader prompts from subagent assignments', () => {
  const prompt = toCard(turn({ prompt: 'Check the parser.' }), false, NOW);
  assert.deepEqual(
    [prompt.prompt, prompt.delegation, prompt.promptHeading, prompt.promptNotice],
    ['Check the parser.', '', 'You asked', ''],
  );

  const complete = toCard(turn({ prompt: '', delegation: { text: 'Review the parser.', complete: true } }), false, NOW);
  assert.deepEqual(
    [complete.prompt, complete.delegation, complete.promptHeading, complete.promptNotice],
    ['', 'Review the parser.', 'Assigned task', ''],
  );

  const incomplete = toCard(
    turn({
      prompt: '',
      delegation: { text: '/root/review_parser', complete: false },
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    [incomplete.prompt, incomplete.delegation, incomplete.promptHeading, incomplete.promptNotice],
    ['', '/root/review_parser', 'Assigned task', 'Full instructions unavailable in this session'],
  );

  const mixed = toCard(
    turn({
      prompt: 'Check the reader-visible result.',
      delegation: { text: '/root/review_parser', complete: false },
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    [mixed.prompt, mixed.delegation, mixed.promptHeading, mixed.promptNotice],
    ['Check the reader-visible result.', '/root/review_parser', 'You asked', ''],
  );
});

test('a completed write-heavy turn carries warning metadata beneath its main-agent cost entry', () => {
  const usage = {
    requests: 5,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheRead: 100_000,
    output: 0,
    thinking: 0,
  };
  const card = toCard(
    turn({
      model: 'claude-sonnet-5',
      usage,
      usageParts: [
        {
          model: 'claude-sonnet-5',
          provider: null,
          contextWindow: null,
          contextBand: null,
          inferenceClass: null,
          serviceTier: null,
          usage,
        },
      ],
    }),
    false,
    NOW,
  );
  const cost = card.chips.find((chip) => chip.metric === 'cost')!;
  assert.equal(cost.warnings?.length, 1);
  assert.deepEqual(cost.detailList?.entries[0].lines?.[0], {
    text: 'Low cache reuse in this session: $8.00 of $8.02 went to cache writes',
    warning: true,
  });
  assert.match(cost.name ?? '', /Low cache reuse in this session/);
});

test('one completed write-heavy child lights the turn cost chip without pooling child scopes', () => {
  const usage = {
    requests: 5,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheRead: 100_000,
    output: 0,
    thinking: 0,
  };
  const usagePart = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const card = toCard(
    turn({
      usage: { requests: 1, input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
      usageParts: [],
      agents: [
        agent({
          description: 'Audit the parser',
          spendFound: true,
          spend: [{ model: 'claude-sonnet-5', usage, usageParts: [usagePart] }],
        }),
        agent({
          description: 'Check the renderer',
          spendFound: true,
          spend: [
            {
              model: 'claude-sonnet-5',
              usage: { ...usage, requests: 4 },
              usageParts: [{ ...usagePart, usage: { ...usage, requests: 4 } }],
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  const cost = card.chips.find((chip) => chip.metric === 'cost')!;
  assert.deepEqual(
    cost.warnings?.map((warning) => warning.scope),
    ['delegated'],
  );
  assert.match(cost.detailList?.entries[1].label ?? '', /Audit the parser/);
  assert.match((cost.detailList!.entries[1].lines![0] as { text: string }).text, /Low cache reuse in delegated work/);
  assert.match(cost.detailList?.entries[2].label ?? '', /Check the renderer/);
  assert.equal(
    cost.detailList?.entries[2].lines?.some((line) => typeof line === 'object' && 'warning' in line),
    false,
  );
});

test('mixed exact main and child identities keep the cost chip and warning evidence consistent', () => {
  const heavy = {
    requests: 5,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 100_000,
    output: 0,
    thinking: 0,
  };
  const light = {
    requests: 1,
    input: 0,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 1_000_000,
    output: 0,
    thinking: 0,
  };
  const heavyPart = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: 'in-region' as const,
    serviceTier: 'standard',
    usage: heavy,
  };
  const lightPart = {
    model: 'claude-haiku-4-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage: light,
  };
  const combined = {
    requests: 6,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 1_100_000,
    output: 0,
    thinking: 0,
  };
  const card = toCard(
    turn({
      model: 'claude-haiku-4-5',
      usage: combined,
      usageParts: [heavyPart, lightPart],
      agents: [
        agent({
          spendFound: true,
          spend: [{ model: 'claude-haiku-4-5', usage: combined, usageParts: [heavyPart, lightPart] }],
        }),
      ],
    }),
    false,
    NOW,
  );
  const cost = card.chips.find((chip) => chip.metric === 'cost')!;
  assert.equal(cost.label, '$18');
  assert.deepEqual(
    cost.warnings
      ?.filter((warning) => 'cacheWriteCost' in warning)
      .map((warning) => [warning.scope, warning.cacheWriteCost, warning.scopeCost]),
    [
      ['main', 8.8, 8.922],
      ['delegated', 8.8, 8.922],
    ],
  );
  assert.match(cost.detail, /Main agent · Sonnet 5, Haiku 4\.5: \$8\.92/);
  assert.match(cost.detail, /Audit the parser · Sonnet 5, Haiku 4\.5: \$8\.92/);
});

test('nested delegated costs keep the direct child warning eligible while the total remains a floor', () => {
  const usage = {
    requests: 5,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 100_000,
    output: 0,
    thinking: 0,
  };
  const usagePart = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const card = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          spendPartial: true,
          spend: [{ model: 'claude-sonnet-5', usage, usageParts: [usagePart] }],
        }),
      ],
    }),
    false,
    NOW,
  );
  const cost = card.chips.find((chip) => chip.metric === 'cost')!;
  assert.equal(cost.label, '$8.02+');
  assert.deepEqual(
    cost.warnings?.map((warning) => warning.scope),
    ['delegated'],
  );
});

test('an incomplete direct child request suppresses its cache-write warning', () => {
  const usage = {
    requests: 5,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 100_000,
    output: 0,
    thinking: 0,
  };
  const usagePart = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const card = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          spendIncomplete: true,
          spend: [{ model: 'claude-sonnet-5', usage, usageParts: [usagePart] }],
        }),
      ],
    }),
    false,
    NOW,
  );
  const cost = card.chips.find((chip) => chip.metric === 'cost');
  assert.equal(cost?.warnings, undefined);
  assert.equal(cost?.label, '$8.02+');
});

test('an inexact linked invocation does not suppress a complete direct child warning', () => {
  const usage = {
    requests: 5,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 100_000,
    output: 0,
    thinking: 0,
  };
  const direct = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const linked = { ...direct, linkedInvocationId: 'nested', requestCountExact: false as const };
  const card = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          spend: [
            {
              model: 'claude-sonnet-5',
              usage: { ...usage, requests: 10, cacheWrite1h: 4_000_000, cacheRead: 200_000 },
              usageParts: [direct, linked],
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    card.chips
      .find((chip) => chip.metric === 'cost')
      ?.warnings?.map((warning) => ('id' in warning ? warning.id : undefined)),
    ['0:direct'],
  );
});

test('exact direct child detail stays consistent beside a recorded nested result', () => {
  const usage = {
    requests: 5,
    input: 0,
    cacheWrite1h: 2_000_000,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 100_000,
    output: 0,
    thinking: 0,
  };
  const direct = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const card = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          spend: [
            { model: 'claude-haiku-4-5', usage, usageParts: [direct] },
            {
              model: 'claude-opus-5',
              recordedCost: 3.24,
              costBasis: 'list',
              usage: {
                requests: 1,
                input: 0,
                cacheWrite1h: 0,
                cacheWrite5m: 0,
                cacheWrite30m: 0,
                cacheRead: 0,
                output: 0,
                thinking: 0,
              },
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  const cost = card.chips.find((chip) => chip.metric === 'cost')!;
  assert.equal(cost.label, '$11');
  assert.match(cost.detail, /Audit the parser · Sonnet 5: \$8\.02/);
  assert.match(cost.detail, /Audit the parser .* Opus 5: \$3\.24/);
});

// Context bands carry a level, a word, and tooltip text because color alone conveys no accessible information.

const bandAt = (share: number) => {
  const window = 1_000_000; // opus-5
  const chip = ctxChip(toCard(turn({ contextTokens: Math.round(window * share) }), false, NOW))!;
  return { level: chip.level, word: chip.word, kind: chip.kind, detail: chip.detail };
};

// Card mark IDs preserve the MARKS table order.

const markIds = (over: Partial<Turn>) => toCard(turn(over), false, NOW).marks.map((m) => m.id);

const changed = (path: string, added: number, removed: number) => ({ path, added, removed, isNew: false, edits: [] });

// Read figures and marks from a summary containing both closing rows.

const closingCard = (rows: string[]) => {
  const card = toCard(turn({ summary: ['- The work landed.', '', ...rows].join('\n'), toolUses: 1 }), false, NOW);
  return {
    labels: card.chips.map((c) => c.label),
    kinds: card.chips.map((c) => c.kind),
    marks: card.marks.map((m) => m.id),
  };
};

// Find a session-heading figure by its label prefix.

const statOf = (chips: { label: string; detail: string; added?: number; removed?: number }[], starts: string) =>
  chips.find((c) => c.label.startsWith(starts));

// Read the session-heading context detail.

const ctxDetail = (turns: Turn[], compactions: Compaction[] = []) =>
  sessionStats(turns, compactions).find((c) => c.label.includes('ctx'))?.detail ?? '';

const hoverLines = (turns: Turn[], compactions: Compaction[] = []) =>
  ctxDetail(turns, compactions)
    .split('\n')
    .map((line) => line.trim());

const step = (over: Partial<TurnStep> = {}): TurnStep => ({
  ordinal: 1,
  name: 'Read',
  detail: 'extension/src/store.ts',
  at: 1_700_000_000_000,
  status: 'done',
  ...over,
});

test('a share is rounded to nearest, with neither end reached by a figure short of it', () => {
  // Interior percentages round to the nearest whole number.

  assert.equal(wholePercent(0.4989), 50);
  assert.equal(wholePercent(0.735), 74);
  assert.equal(wholePercent(0.104), 10);
  // Only an empty or full window reports 0% or 100%.

  assert.equal(wholePercent(0.999), 99);
  assert.equal(wholePercent(1), 100);
  assert.equal(wholePercent(0.0004), 1);
  assert.equal(wholePercent(0), 0);
  // A share past the window passes through: an overrun says so rather than reading as full.
  assert.equal(wholePercent(1.5), 150);
  // Negative shares report zero.
  assert.equal(wholePercent(-0.2), 0);
});

test('every mark is one character and one id, and no two share either', () => {
  // Each mark needs a distinct ID and character.

  assert.equal(new Set(MARKS.map((m) => m.id)).size, MARKS.length);
  assert.equal(new Set(MARKS.map((m) => m.character)).size, MARKS.length);
  assert.ok(
    MARKS.every((m) => m.word.trim().length),
    'a mark with no word is silent to a screen reader',
  );
});

test('a symbol is read as one character, joined sequence and all, and taken off whole', () => {
  // Symbol parsing preserves Unicode code points instead of splitting surrogate pairs.

  assert.equal(leadingSymbol('\u{1F64B} Your turn.'), '\u{1F64B}');
  assert.equal(withoutLeadingSymbol('\u{1F64B} Your turn.'), 'Your turn.');
  // The selector after a symbol belongs to it and goes with it.
  assert.equal(leadingSymbol('⚠️ Careful.'), '⚠');
  assert.equal(withoutLeadingSymbol('⚠️ Careful.'), 'Careful.');
  // Removing a joined symbol also removes its trailing joiners, modifiers, and variation selectors.

  assert.equal(leadingSymbol('\u{1F64B}‍♂️ Your turn.'), '\u{1F64B}');
  assert.equal(withoutLeadingSymbol('\u{1F64B}‍♂️ Your turn.'), 'Your turn.');
  // A line that opens with anything else is left exactly as it is.
  assert.equal(leadingSymbol('Ordinary prose.'), null);
  assert.equal(withoutLeadingSymbol('Ordinary prose.'), 'Ordinary prose.');
  assert.equal(leadingSymbol(''), null);
  assert.equal(withoutLeadingSymbol('\u{1F984} An invented one.'), '\u{1F984} An invented one.');
});

test('a diff title says nothing extra when every file is an exact record of the turn', () => {
  assert.equal(diffTitle('Add the picker', 0, 0), 'Changes · Add the picker');
});

test('a diff title names the count of each file it cannot show exactly', () => {
  assert.equal(diffTitle('Add the picker', 2, 0), 'Changes · Add the picker · 2 may include earlier edits');
  assert.equal(diffTitle('Add the picker', 0, 3), 'Changes · Add the picker · 3 as hunks only');
  assert.equal(
    diffTitle('Add the picker', 1, 1),
    'Changes · Add the picker · 1 may include earlier edits, 1 as hunks only',
  );
});

test('a headline too long for a tab title is cut to fit, and one that fits is left alone', () => {
  const exact = 'x'.repeat(TITLE_HEADLINE_LIMIT);
  assert.equal(diffTitle(exact, 0, 0), 'Changes · ' + exact);
  const over = 'y'.repeat(TITLE_HEADLINE_LIMIT + 1);
  const cut = diffTitle(over, 0, 0).slice('Changes · '.length);
  assert.equal(cut.length, TITLE_HEADLINE_LIMIT, 'the cut title must not be longer than the limit');
  assert.equal(cut, 'y'.repeat(TITLE_HEADLINE_LIMIT - 1) + '…');
});

test('a headline is cut between characters, so a tab title never shows half an emoji', () => {
  // A title must not end with an unmatched high surrogate.

  const halfACharacter = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/;
  const title = (headline: string) => diffTitle(headline, 0, 0).slice('Changes · '.length);

  // The emoji straddles the cut, so a count of code units ends on its first half.
  const straddling = 'y'.repeat(TITLE_HEADLINE_LIMIT - 2) + '\u{1F6A7} and the rest of it';
  assert.ok(!halfACharacter.test(title(straddling)), 'the tab title carries half a character');
  assert.equal(title(straddling), 'y'.repeat(TITLE_HEADLINE_LIMIT - 2) + '…');

  // One place earlier the emoji is whole, and is kept whole.
  const whole = 'y'.repeat(TITLE_HEADLINE_LIMIT - 3) + '\u{1F6A7} and the rest of it';
  assert.equal(title(whole), 'y'.repeat(TITLE_HEADLINE_LIMIT - 3) + '\u{1F6A7}…');
  assert.ok(title(whole).length <= TITLE_HEADLINE_LIMIT, 'the cut title is longer than the limit');
});

test('a file row is named by its basename, until two of them collide', () => {
  assert.deepEqual(distinctNames(['c:/repo/src/store.ts', 'c:/repo/docs/plan.md']), ['store.ts', 'plan.md']);
  // Both grow, and only as far as they have to: the third row is already distinct.
  assert.deepEqual(distinctNames(['c:/repo/a/index.ts', 'c:/repo/b/index.ts', 'c:/repo/one.ts']), [
    'a/index.ts',
    'b/index.ts',
    'one.ts',
  ]);
  // One segment is not always enough.
  assert.deepEqual(distinctNames(['c:/repo/x/src/index.ts', 'c:/repo/y/src/index.ts']), [
    'x/src/index.ts',
    'y/src/index.ts',
  ]);
  // Paths accept both slash spellings.

  assert.deepEqual(distinctNames(['c:\\repo\\a\\index.ts', 'c:/repo/b/index.ts']), ['a/index.ts', 'b/index.ts']);
  // Identical paths retain their full names because no directory suffix distinguishes them.

  assert.deepEqual(distinctNames(['c:/repo/a.ts', 'c:/repo/a.ts']), ['c:/repo/a.ts', 'c:/repo/a.ts']);
  assert.deepEqual(distinctNames([]), []);
});

test('a file no open folder holds is drawn by its whole path, and said as one too', () => {
  const inside = 'c:/repo/src/store.ts';
  const outside = 'c:/Users/dev/AppData/Local/Temp/scratch/notes.md';
  // Outside files retain their full paths even when their basenames match files inside the workspace.

  assert.deepEqual(fileRowNames([inside, outside], ['c:/repo']), [
    { name: 'store.ts', spoken: 'store.ts' },
    { lead: 'c:/Users/dev/AppData/Local/Temp/scratch/', name: 'notes.md', spoken: outside },
  ]);
  // Colliding basenames grow across all open folders.

  assert.deepEqual(fileRowNames(['c:/repo/src/index.ts', 'c:/other/src/index.ts', outside], ['c:/repo', 'c:/other']), [
    { name: 'index.ts', spoken: 'repo/src/index.ts' },
    { name: 'index.ts', spoken: 'other/src/index.ts' },
    { lead: 'c:/Users/dev/AppData/Local/Temp/scratch/', name: 'notes.md', spoken: outside },
  ]);
  // A folder path counts as inside that folder.

  assert.deepEqual(fileRowNames(['c:/repo'], ['c:/repo']), [{ name: 'repo', spoken: 'repo' }]);
  // A sibling folder whose name starts with the open one's is not inside it.
  assert.deepEqual(fileRowNames(['c:/repo-two/a.ts'], ['c:/repo']), [
    { lead: 'c:/repo-two/', name: 'a.ts', spoken: 'c:/repo-two/a.ts' },
  ]);
  // Without open folders, file rows use basename labels.

  assert.deepEqual(fileRowNames([inside, outside], []), [
    { name: 'store.ts', spoken: 'store.ts' },
    { name: 'notes.md', spoken: 'notes.md' },
  ]);
});

test('the inside test reads a path in either spelling, and the drive letter in either case', () => {
  // Folder membership accepts both slash spellings and drive-letter case differences.

  assert.deepEqual(fileRowNames(['c:\\repo\\src\\store.ts'], ['c:/repo']), [{ name: 'store.ts', spoken: 'store.ts' }]);
  assert.deepEqual(fileRowNames(['c:/repo/src/store.ts'], ['c:\\repo']), [{ name: 'store.ts', spoken: 'store.ts' }]);
  assert.deepEqual(fileRowNames(['C:/repo/src/store.ts'], ['c:/repo']), [{ name: 'store.ts', spoken: 'store.ts' }]);
  // Outside paths use forward slashes in their visible and spoken names.

  const outside = 'c:\\Users\\dev\\AppData\\Local\\Temp\\notes.md';
  assert.deepEqual(fileRowNames([outside], ['c:/repo']), [
    { lead: 'c:/Users/dev/AppData/Local/Temp/', name: 'notes.md', spoken: 'c:/Users/dev/AppData/Local/Temp/notes.md' },
  ]);
});

test('only the rows that will draw a basename are told apart from one another', () => {
  // An outside path does not force a workspace file's basename to grow.

  assert.deepEqual(fileRowNames(['c:/repo/notes.md', 'c:/temp/notes.md'], ['c:/repo']), [
    { name: 'notes.md', spoken: 'notes.md' },
    { lead: 'c:/temp/', name: 'notes.md', spoken: 'c:/temp/notes.md' },
  ]);
  // Outside rows preserve the positions of disambiguated workspace names.

  assert.deepEqual(fileRowNames(['c:/repo/a/index.ts', 'c:/temp/index.ts', 'c:/repo/b/index.ts'], ['c:/repo']), [
    { name: 'index.ts', spoken: 'a/index.ts' },
    { lead: 'c:/temp/', name: 'index.ts', spoken: 'c:/temp/index.ts' },
    { name: 'index.ts', spoken: 'b/index.ts' },
  ]);
});

test('a row drawn by its whole path hands over the directory and the filename separately', () => {
  const outside = 'c:/Users/dev/AppData/Local/Temp/scratch/notes.md';
  // Separate directory and filename fields let the row truncate the directory while retaining the filename.

  assert.deepEqual(fileRowNames([outside], ['c:/repo']), [
    { lead: 'c:/Users/dev/AppData/Local/Temp/scratch/', name: 'notes.md', spoken: outside },
  ]);
  // Backslash paths normalize before their directory and filename fields are split.

  const back = 'c:\\Users\\dev\\AppData\\Local\\Temp\\notes.md';
  assert.deepEqual(fileRowNames([back], ['c:/repo']), [
    { lead: 'c:/Users/dev/AppData/Local/Temp/', name: 'notes.md', spoken: 'c:/Users/dev/AppData/Local/Temp/notes.md' },
  ]);
  // Workspace rows have no separate directory prefix.
  assert.deepEqual(fileRowNames(['c:/repo/src/store.ts'], ['c:/repo']), [{ name: 'store.ts', spoken: 'store.ts' }]);
  // And so is a path with no directory in front of the filename.
  assert.deepEqual(fileRowNames(['notes.md'], ['c:/repo']), [{ name: 'notes.md', spoken: 'notes.md' }]);
});

test('every control the panel can be operated with has something to be called', () => {
  // Nested action tables contain labels at their leaves.

  const leaves: [string, unknown][] = [];
  const walk = (name: string, value: unknown): void => {
    if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        walk(`${name}.${key}`, inner);
      }
      return;
    }
    leaves.push([name, value]);
  };
  for (const [key, value] of Object.entries(CARD_ACTIONS)) {
    walk(key, value);
  }
  assert.ok(leaves.length > 0, 'the label table is empty');
  for (const [key, label] of leaves) {
    assert.equal(typeof label, 'string', `${key} is not a string`);
    if (typeof label !== 'string') {
      continue;
    }
    assert.match(label, /\S/, `${key} would be read out as nothing`);
  }
  assert.equal(CARD_ACTIONS.expandShownDetail, 'Shift+click or Shift+Enter expands every shown turn');
  assert.equal(CARD_ACTIONS.collapseShownDetail, 'Shift+click or Shift+Enter collapses every shown turn');
});

// Closing rows distinguish reader actions from explicit statements that nothing remains open.

test('a row that says it holds nothing is not something waiting on the reader', () => {
  // Explicit negations describe a closing row with no reader action.

  const nothing = [
    'none blocking. Items 1 and 2 can start whenever the other session frees turnview.ts.',
    'None for me. Both decisions are settled and recorded.',
    'nothing right now; I will report when the icons land.',
    'none open.',
  ];
  for (const text of nothing) {
    assert.equal(waitingOn(`- 🙋 **Your actions** — ${text}`).needsYou, false, text);
  }
  // A row with an action remains actionable even when it also describes work that is unblocked.

  const waiting = [
    'reload the window, then open a turn and confirm the badge.',
    'decide the icon question above; nothing else is blocked on you.',
    'answer the two open questions below so phase 1 can start',
  ];
  for (const text of waiting) {
    assert.equal(waitingOn(`- 🙋 **Your actions** — ${text}`).needsYou, true, text);
  }
  // Negation words require a word boundary.

  assert.equal(waitingOn('- 🙋 **Your actions** — Nonetheless, decide the icon set.').needsYou, true);
  assert.equal(waitingOn('- 🙋 **Your actions** — Note the two questions below.').needsYou, true);
});

test('a summary with no closing row at all is waiting on nothing', () => {
  assert.deepEqual(waitingOn('- Done, and the suite is green.'), {
    needsYou: false,
    questions: false,
    questionCount: null,
  });
});

test('questions are counted from the numbering the row was written with', () => {
  assert.equal(enumeratedCount('(1) keep the store? (2) rename the view?'), 2);
  assert.equal(enumeratedCount('(1) first (2) second (3) third (4) fourth'), 4);
  // Unnumbered questions have no inferred count.
  assert.equal(enumeratedCount('whether to keep the store, and what to call it.'), null);
  assert.equal(enumeratedCount('the three above.'), null);
  // A single numbering marker does not establish a question list.
  assert.equal(enumeratedCount('only one thing: (1) the store.'), null);
  // Question counts require consecutive numbering starting at one.
  assert.equal(enumeratedCount('as in (2) and (3) above'), null);
  assert.equal(enumeratedCount('(1) first (3) third'), null);
});

test('a session with no turns read has nothing to say about itself', () => {
  assert.deepEqual(sessionStats([], []), []);
});

test('the log names a mid-turn prompt without printing the whole of it twice', () => {
  // The Activity row uses the prompt's first line and limits its length.

  const long = 'a'.repeat(STEP_DETAIL_LIMIT + 40);
  const row = askLine({
    stepsBefore: 0,
    text: `${long}
and a second line`,
    at: 1,
  });
  assert.ok(row.startsWith('You asked: '), 'the row never says whose it is');
  assert.ok(
    row.length <= STEP_DETAIL_LIMIT + 'You asked: '.length,
    'a long prompt was drawn at full length in the log',
  );
  assert.ok(!row.includes('and a second line'), 'the row took more than the first line of the prompt');
});

test('a card projects its heading agent separately from its complete identity', () => {
  const claude = toCard(turn(), false, NOW);
  const codex = toCard(turn({ agent: 'codex', model: 'gpt-5.6-sol', effort: 'high' }), false, NOW);
  assert.equal(claude.agent, 'Claude');
  assert.equal(codex.agent, 'Codex');
  assert.equal(claude.headingAgent, null);
  assert.equal(toCard(turn({ model: null }), false, NOW).headingAgent, 'Claude');
  assert.equal(codex.headingAgent, null);
  assert.equal(toCard(turn({ agent: 'codex', model: null }), false, NOW).headingAgent, 'Codex');
  assert.equal(toCompactionCard(compaction(), NOW).headingAgent, null);
  const codexName = AGENT_NAMES.codex;
  try {
    AGENT_NAMES.codex = 'Renamed Codex';
    const renamed = toCard(turn({ agent: 'codex', model: 'gpt-5.6-sol' }), false, NOW);
    assert.equal(renamed.headingAgent, null);
    assert.equal(renamed.agent, 'Renamed Codex');
  } finally {
    AGENT_NAMES.codex = codexName;
  }
  // The card's accessible name includes the agent word alongside its model.

  assert.match(codex.label, /Codex GPT-5\.6-Sol high/);
  assert.match(claude.label, /Claude Opus 5/);
});

test('a Codex turn that ran commands and recorded no files is marked as a gap, and a Claude one is not', () => {
  const ran = { toolCounts: counts({ commands: 6 }), files: [] };
  const gap = (t: Turn) => toCard(t, false, NOW).marks.some((m) => m.id === 'gap');
  assert.equal(gap(turn({ agent: 'codex', ...ran })), true);
  // A Claude turn with commands and no recorded files carries no gap mark.

  assert.equal(gap(turn({ agent: 'claude', ...ran })), false);
  // A Codex turn that did record a change has no gap to report.
  assert.equal(
    gap(
      turn({
        agent: 'codex',
        toolCounts: counts({ commands: 6 }),
        files: [{ path: 'c:/repo/a.ts', added: 1, removed: 0, isNew: false, edits: [] }],
      }),
    ),
    false,
  );
  // A Codex turn with no commands carries no command-related gap mark.
  assert.equal(gap(turn({ agent: 'codex', toolCounts: counts({ edits: 2 }), files: [] })), false);
  // The gap mark includes an accessible word.
  const mark = MARKS.find((m) => m.id === 'gap');
  assert.equal(mark?.word, 'a gap in what it recorded');
});

test('the window a turn recorded beats the one the price table would have guessed', () => {
  // The recorded 258,400-token window puts 200,000 tokens at 77%. The 272,000-token fallback puts them at 74%, in a different band.

  const recorded = toCard(
    turn({
      agent: 'codex',
      model: 'gpt-5.6-sol',
      contextTokens: 200_000,
      contextWindow: 258_400,
    }),
    false,
    NOW,
  );
  const chip = recorded.chips.find((c) => c.label.includes(' ctx '));
  assert.equal(chip?.label, '77% of 258k ctx (200k)');
  assert.equal(chip?.level, 'gettingFull');
  // The tooltip identifies the recorded window separately from the model fallback.

  assert.match(chip?.detail ?? '', /77% of 258k[\s\S]*Context window size from the session record/);
  // An absent recorded window uses the pricing table's model window.

  const tabled = toCard(
    turn({
      agent: 'codex',
      model: 'gpt-5.6-sol',
      contextTokens: 200_000,
      contextWindow: null,
    }),
    false,
    NOW,
  );
  const fallback = tabled.chips.find((c) => c.label.includes(' ctx '));
  assert.equal(fallback?.label, '74% of 272k ctx (200k)');
  assert.equal(fallback?.level, 'filling', 'the two windows no longer put the share in two bands');
  assert.match(fallback?.detail ?? '', /74% of 272k[\s\S]*Arc estimated this window size/);
});

// Quiet-window checks use the fixture turn's end time.

const TURN_END = turn().endedAt;

test('status separates a finished turn from a failed, stopped, running or cut-short one', () => {
  assert.equal(statusOf(turn({ summary: 'Done.' }), false), 'done');
  assert.equal(statusOf(turn({ error: 'Overloaded.' }), false), 'failed');
  assert.equal(statusOf(turn({ finished: false, interrupted: true }), false), 'interrupted');
  // A stopped turn with a closing response counts as answered.
  assert.equal(statusOf(turn({ interrupted: true }), false), 'done');
  // Mid-turn text leaves the newest unfinished turn running.
  assert.equal(statusOf(turn({ finished: false, summary: 'Working on it.' }), true, TURN_END), 'running');
  assert.equal(statusOf(turn({ finished: false }), false, TURN_END), 'stopped');
  const processEndedAt = TURN_END + 4 * 60_000;
  const stopped = turn({ startedAt: TURN_END, endedAt: TURN_END + 60_000, processEndedAt, finished: false });
  assert.equal(statusOf(stopped, true, TURN_END + 90_000), 'stopped');
  const card = toCard(stopped, true, TURN_END + 90_000);
  assert.equal(card.duration, '4m');
  assert.equal(card.endedAt, stopped.endedAt, 'the process boundary must not replace the turn activity time');
  assert.equal(statusOf({ ...stopped, finished: true }, true), 'done');
  assert.equal(statusOf({ ...stopped, interrupted: true }, true), 'interrupted');
});

test('a turn that has recorded nothing for an hour has been left unfinished, not left running', () => {
  // An unfinished newest turn stays running through its quiet deadline and stops after it.

  const abandoned = turn({ finished: false, interrupted: false, error: null });
  assert.equal(
    statusOf(abandoned, true, TURN_END + 3_600_000),
    'running',
    'the newest unfinished turn stays running at exactly one hour',
  );
  assert.equal(
    statusOf(abandoned, true, TURN_END + 3_600_001),
    'stopped',
    'the newest unfinished turn stops one millisecond after the deadline',
  );
  // A stopped card accepts read state and exposes the unread menu section.

  const dead = toCard(abandoned, true, TURN_END + TURN_QUIET_MS + 1);
  assert.equal(dead.live, false, 'the card still counts its duration up from a dead agent');
  assert.equal(canMarkRead(dead), true, 'the reader still has no way to mark the session read');
  assert.equal(
    turnMenuSection(dead, false),
    TURN_MENU_SECTIONS.unread,
    'the card still offers no entry for marking it read',
  );
  // Recent unfinished turns remain live and cannot be marked read.
  const busy = toCard(abandoned, true, TURN_END + 60_000);
  assert.equal(busy.live, true);
  assert.equal(canMarkRead(busy), false);
});

test('a turn cut off in the middle of a call stops saying it is on that call', () => {
  // A running step supplies both card clocks until the unfinished turn passes its quiet deadline.

  const cut = turn({
    finished: false,
    steps: [step({ name: 'Bash', detail: 'npm test', status: 'running' })],
    stepCount: 1,
  });
  const working = toCard(cut, true, TURN_END + 60_000);
  assert.equal(working.doing, 'Running');
  assert.equal(working.doingCode, 'npm test');
  assert.equal(working.doingSince, cut.steps[0].at, 'the folded card has stopped naming the call in flight');
  assert.equal(working.activity[0].since, cut.steps[0].at, 'the log has stopped counting the call in flight');

  const dead = toCard(cut, true, TURN_END + TURN_QUIET_MS + 1);
  assert.equal(dead.status, 'stopped');
  assert.equal(dead.doing, '', 'the card says the turn was left unfinished and names a command it is still on');
  assert.equal(dead.doingSince, null, 'the folded clock counts up from a process that is gone');
  assert.equal(dead.activity[0].since, null, 'the log counts up from a process that is gone');
  assert.equal(dead.activity[0].line, 'Running', 'the call left the log with the clock');
});

test('the poll is woken by a turn going quiet, and by nothing else about it', () => {
  // Crossing the quiet deadline triggers a refresh even when the source listing is unchanged.

  const dying = [turn({ finished: false })];
  const deadline = TURN_END + TURN_QUIET_MS;

  assert.equal(
    statusMoved(dying, deadline, deadline + 1),
    true,
    'the turn crossed the window between two polls and the poll slept through it',
  );
  assert.equal(
    statusMoved(dying, deadline - 2, deadline - 1),
    false,
    'a poll inside the window rebuilds every card for nothing',
  );
  assert.equal(
    statusMoved(dying, deadline + 1, deadline + 60_000),
    false,
    'a turn already past the window wakes the poll again on every tick',
  );
  const metadataOnly = [{ finished: false, error: false, interrupted: false, endedAt: TURN_END }];
  assert.equal(
    statusMoved(metadataOnly, deadline, deadline + 1),
    true,
    'a session outside the parse cut crosses the quiet window without waking the rail',
  );

  // The first refresh has no previous clock to compare.
  assert.equal(statusMoved(dying, 0, deadline + 1), false, 'the first refresh compares against a clock nobody set');

  // A clock moving backward across the deadline also changes status.

  assert.equal(statusMoved(dying, deadline + 1, deadline), true);

  // A session whose turn already ended is not woken by the clock at all.
  assert.equal(statusMoved([turn({ summary: 'Done.' })], deadline, deadline + 60_000), false);
  assert.equal(statusMoved([], 0, deadline + 1), false, 'a panel with nothing parsed still asks for a repaint');
});

test('a turn whose end time could not be read keeps the word it had', () => {
  // An unreadable timestamp is zero, which must not expire a newest unfinished turn.

  const untimed = turn({ finished: false, endedAt: 0 });
  assert.equal(
    statusOf(untimed, true, TURN_END + TURN_QUIET_MS + 1),
    'running',
    'a turn with no readable end time is aged out of running on sight',
  );
  assert.equal(statusOf(untimed, false, TURN_END), 'stopped', 'the zero now outranks the turn not being the newest');
  // A clock behind the turn is the other direction, and it must not read as old either.
  const ahead = turn({ finished: false, endedAt: TURN_END + TURN_QUIET_MS * 2 });
  assert.equal(statusOf(ahead, true, TURN_END), 'running');
});

test('the tool mix is ordered by how much of the turn each kind was', () => {
  assert.equal(toolMixOf(counts({ edits: 3, commands: 12, reads: 5 })), '12 run · 5 read · 3 edit');
  assert.equal(
    toolMixOf(counts({ agents: 2, coordination: 3, other: 1 })),
    ['3 coordinate', '2 agent', '1 other'].join(' \u00b7 '),
  );
  assert.equal(toolMixOf(counts()), '');
  assert.deepEqual(toolCategoriesOf(counts({ edits: 3, commands: 12, reads: 5 })), [
    { key: 'commands', label: 'run', count: 12 },
    { key: 'reads', label: 'read', count: 5 },
    { key: 'edits', label: 'edit', count: 3 },
  ]);
});

test('a launch row carries the outcome recorded for its subagent', () => {
  const rows = logOf(
    turn({
      steps: [step({ name: 'Agent', id: 'agent-1', detail: 'Review the diff' })],
      stepCount: 1,
      agents: [
        agent({
          toolUseId: 'agent-1',
          description: 'Review the diff',
          agentType: 'Explore',
          model: 'gpt-5.6-sol',
          durationMs: 252_000,
          tokens: 38_000,
          toolUses: 38,
          status: 'completed',
        }),
      ],
    }),
  ).rows;
  assert.equal(rows[0].figure, ['GPT-5.6-Sol', '4m', '38 tools', '38k'].join(' \u00b7 '));
});

test('a launch row omits a zero tool count rather than drawing it', () => {
  const rows = logOf(
    turn({
      steps: [step({ name: 'Agent', id: 'agent-1', detail: 'Review the diff' })],
      stepCount: 1,
      agents: [
        agent({
          toolUseId: 'agent-1',
          description: 'Review the diff',
          agentType: 'Explore',
          model: 'gpt-5.6-sol',
          durationMs: 252_000,
          tokens: 38_000,
          toolUses: 0,
          status: 'completed',
        }),
      ],
    }),
  ).rows;
  assert.equal(rows[0].figure, ['GPT-5.6-Sol', '4m', '38k'].join(' \u00b7 '));
});

test('the card tally includes calls beyond the activity step window', () => {
  const tally = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`tool-${i}`, 1]));
  const card = toCard(turn({ toolTally: tally }), false, NOW);
  assert.equal(
    card.toolTally.reduce((sum, row) => sum + row.count, 0),
    80,
  );
  assert.deepEqual(
    card.toolTally.slice(0, 3).map((row) => row.name),
    ['tool-0', 'tool-1', 'tool-10'],
  );
  assert.deepEqual(new Set(card.toolTally.map((row) => row.category)), new Set(['other']));
});

test('the card tally keeps each provider tool category', () => {
  const card = toCard(
    turn({
      agent: 'codex',
      toolTally: { exec: 17, apply_patch: 1, wait_agent: 1, Bash: 1 },
    }),
    false,
    NOW,
  );
  assert.deepEqual(card.toolTally, [
    { name: 'exec', count: 17, category: 'commands' },
    { name: 'apply_patch', count: 1, category: 'edits' },
    { name: 'Bash', count: 1, category: 'other' },
    { name: 'wait_agent', count: 1, category: 'coordination' },
  ]);
});

test('the headline is the summary, the error, or what the turn ended up doing', () => {
  assert.equal(
    headlineFor(turn({ summary: '## TLDR\n\n- Review findings addressed (11/11)' }), 'done'),
    'Review findings addressed (11/11)',
  );
  assert.equal(
    headlineFor(turn({ error: 'Usage credits are required for this model.' }), 'failed'),
    'Usage credits are required for this model.',
  );
  // A running turn without response text uses the prompt's first line, or the empty-prompt fallback.

  assert.equal(headlineFor(turn({ prompt: 'take the sandbox off' }), 'running'), 'take the sandbox off');
  assert.equal(headlineFor(turn({ prompt: 'first line\nand a second' }), 'running'), 'first line');
  assert.equal(headlineFor(turn({ prompt: '' }), 'running'), 'Still working.');
  assert.equal(headlineFor(turn(), 'interrupted'), 'Stopped by you before it answered.');
  assert.equal(headlineFor(turn(), 'stopped'), 'Ended without a closing message.');
});

// The plain and formatted headlines read one selected source. A second selection would parse the whole response again.
test('a card parses its response once to select the plain and formatted headlines', () => {
  const parses = vi.spyOn(richtext, 'markdownCodeBlocks');
  try {
    for (const summary of [
      '**Done.** The `build` passes.\n\n```ts\nconst a = 1;\n```',
      '## Summary',
      MARKDOWN_LINK_RESPONSE,
    ]) {
      parses.mockClear();
      toCard(turn({ summary }), false, NOW);
      assert.equal(
        parses.mock.calls.length,
        1,
        `a card for ${JSON.stringify(summary)} parsed its response ${parses.mock.calls.length} times`,
      );
    }
  } finally {
    parses.mockRestore();
  }
});

test('the collapsed headline keeps an inline-code identifier intact', () => {
  // headlineFor preserves the leading symbol. The card removes it separately after stripping Markdown.

  const summary =
    '✅ **Phase 0 is done and folded into the plan.** Codex publishes ' +
    '`CODEX_SESSION_ID`, so both agents can name themselves and no step in the plan is ' +
    'unsolved now. Phase 1 is next and needs your go.';
  const headline = headlineFor(turn({ summary }), 'done');
  assert.equal(
    headline,
    '✅ Phase 0 is done and folded into the plan. Codex publishes ' +
      'CODEX_SESSION_ID, so both agents can name themselves and no step in the plan is ' +
      'unsolved now. Phase 1 is next and needs your go.',
  );
  assert.equal(
    withoutLeadingSymbol(headline),
    'Phase 0 is done and folded into the plan. ' +
      'Codex publishes CODEX_SESSION_ID, so both agents can name themselves and no step in ' +
      'the plan is unsolved now. Phase 1 is next and needs your go.',
  );
});

test('a headline with inline markup carries headlineHtml, and a plain one carries none', () => {
  const summary =
    '✅ **Phase 0 is done and folded into the plan.** Codex publishes ' +
    '`CODEX_SESSION_ID`, so both agents can name themselves and no step in the plan is ' +
    'unsolved now. Phase 1 is next and needs your go.';
  const card = toCard(turn({ summary }), false, NOW);
  assert.equal(
    card.headline,
    'Phase 0 is done and folded into the plan. Codex publishes ' +
      'CODEX_SESSION_ID, so both agents can name themselves and no step in the plan is ' +
      'unsolved now. Phase 1 is next and needs your go.',
  );
  assert.match(card.headlineHtml ?? '', /<code>CODEX_SESSION_ID<\/code>/);
  assert.match(card.headlineHtml ?? '', /<strong>Phase 0 is done and folded into the plan\.<\/strong>/);
  assert.doesNotMatch(card.headlineHtml ?? '', /✅/, 'the checkmark is a mark, not a headline character');

  const plain = toCard(turn({ summary: '## TLDR\n\n- Review findings addressed (11/11)' }), false, NOW);
  assert.equal(plain.headlineHtml, undefined);

  const errored = toCard(turn({ error: 'Usage credits are required for this model.' }), false, NOW);
  assert.equal(errored.headlineHtml, undefined);

  const running = toCard(turn({ prompt: 'take the sandbox off', finished: false, endedAt: NOW - 60_000 }), true, NOW);
  assert.equal(running.statusWord, 'running');
  assert.equal(running.headlineHtml, undefined);

  // A symbol inside emphasis prevents headlineHtml when the rendered and plain headlines disagree.

  const markedSymbol = toCard(turn({ summary: '**✅ Done**' }), false, NOW);
  assert.equal(markedSymbol.headlineHtml, undefined);

  // An unmatched backtick prevents headlineHtml when rendered and plain headlines disagree.

  const unclosedBacktick = toCard(turn({ summary: 'Ran `npm test' }), false, NOW);
  assert.equal(unclosedBacktick.headlineHtml, undefined);

  // An underscore inside a word remains literal. A headline without rendered markup carries no headlineHtml.

  const strayUnderscore = toCard(turn({ summary: 'calc_total is a function' }), false, NOW);
  assert.equal(strayUnderscore.headline, 'calc_total is a function');
  assert.equal(strayUnderscore.headlineHtml, undefined);

  // Strikethrough prevents headlineHtml because plain stripping retains the tildes.

  const strikethrough = toCard(turn({ summary: '~~old~~ `new`' }), false, NOW);
  assert.equal(strikethrough.headlineHtml, undefined);

  // Nested and tripled emphasis produce matching rendered and plain headline text.

  const nested = toCard(turn({ summary: 'nested **bold *em* inside** text' }), false, NOW);
  assert.equal(nested.headline, 'nested bold em inside text');
  assert.equal(nested.headlineHtml, 'nested <strong>bold <em>em</em> inside</strong> text');

  const tripled = toCard(turn({ summary: 'a ***bold em*** line' }), false, NOW);
  assert.equal(tripled.headline, 'a bold em line');
  assert.equal(tripled.headlineHtml, 'a <em><strong>bold em</strong></em> line');

  // Emphasis around a code span is removed, and the code text stays literal.

  for (const [source, headline, headlineHtml] of [
    ['**Use `foo` now** ok', 'Use foo now ok', '<strong>Use <code>foo</code> now</strong> ok'],
    ['***a `b` c*** d', 'a b c d', '<em><strong>a <code>b</code> c</strong></em> d'],
    ['✅ **Done `x`** y', 'Done x y', '<strong>Done <code>x</code></strong> y'],
    ['**a `x*y` b** d', 'a x*y b d', '<strong>a <code>x*y</code> b</strong> d'],
  ]) {
    const card = toCard(turn({ summary: source }), false, NOW);
    assert.equal(card.headline, headline, source);
    assert.equal(card.headlineHtml, headlineHtml, source);
  }
});

test('the reported escaped session response retains a collapsed session anchor', () => {
  const card = toCard(turn({ summary: SESSION_LINK_RESPONSE }), false, NOW);
  assert.equal(card.headline, 'Launched code-coordinate-1-native-session-skills-sol, pinned under packaging.');
  assert.match(card.headlineHtml ?? '', /<a href="#" data-link="arc-session:01a137a5-3d93-71d0-9492-965abeb0fa32"/);
  assert.match(card.headlineHtml ?? '', />code-coordinate-1-native-session-skills-sol<\/a>/);
  assert.match(card.headlineHtml ?? '', /<strong>packaging<\/strong>/);
});

test('the reported Markdown-fenced response retains a readable collapsed GitHub link and its source', () => {
  const card = toCard(turn({ summary: MARKDOWN_LINK_RESPONSE }), false, NOW);
  assert.equal(
    card.headline,
    'Codex’s 60-second wait guidance causes repeated parent-model requests while subagents work, charging to process the conversation again.',
  );
  assert.match(
    card.headlineHtml ?? '',
    /<a href="#" data-link="https:\/\/github.com\/openai\/codex\/issues\/31935">60-second wait guidance<\/a>/,
  );
  assert.equal(richtext.visibleTextOf(card.headlineHtml ?? ''), card.headline);
  assert.equal(card.summary, MARKDOWN_LINK_RESPONSE);
  const expanded = richtext.renderRichMarkdown(card.summary);
  assert.match(expanded, /<pre><code class="language-markdown">/);
  assert.doesNotMatch(expanded, /<a /);
});

test('collapsed fenced and inline session examples remain literal', () => {
  const line = String.raw`[code\-example](arc-session:01a137a5-3d93-71d0-9492-965abeb0fa32)`;
  for (const fence of ['```markdown', '~~~~text']) {
    const card = toCard(
      turn({ summary: `${fence}\n${line}\n${fence.slice(0, fence.startsWith('`') ? 3 : 4)}` }),
      false,
      NOW,
    );
    assert.equal(card.headline, line);
    assert.equal(card.headlineHtml, undefined);
  }
  for (const summary of [
    `- \`\`\`\n\t${line}\n\t\`\`\``,
    `1. \`\`\`\n\t${line}\n\t\`\`\``,
    `- \`\`\`\n  ${line}\n  \`\`\``,
    `> - \`\`\`\n>   ${line}\n>   \`\`\``,
    `> 1. > ~~~~text\n>    > ${line}\n>    > ~~~~`,
    `- \`\`\`\`markdown\n  ${line}\n  \`\`\``,
  ]) {
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, line, summary);
    assert.equal(card.headlineHtml, undefined, summary);
  }
  const inline = toCard(turn({ summary: `Example: \`${line}\`` }), false, NOW);
  assert.equal(inline.headline, `Example: ${line}`);
  assert.doesNotMatch(inline.headlineHtml ?? '', /<a /);
  const after = toCard(turn({ summary: `~~~\n\n~~~\n${SESSION_LINK_RESPONSE}` }), false, NOW);
  assert.match(after.headlineHtml ?? '', /<a /);
});

test('collapsed external links respect fence languages and literal Markdown examples', () => {
  const link = '[guide](https://example.com/guide)';
  const line = `${link} **literal** [session](arc-session:abc) [file](src/a.ts) [bad](javascript:alert) <b>raw</b> \`${link}\` \\${link}`;
  for (const summary of [
    `\`\`\`markdown\n${line}\n\`\`\``,
    `~~~MARKDOWN\n${line}\n~~~`,
    `> - \`\`\`markdown\n>   ${line}\n>   \`\`\``,
    `1. ~~~~Markdown\n\t${line}\n\t~~~~`,
  ]) {
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, line.replace(link, 'guide'), summary);
    assert.equal((card.headlineHtml?.match(/<a /g) ?? []).length, 1, summary);
    assert.equal(richtext.visibleTextOf(card.headlineHtml ?? ''), card.headline, summary);
    assert.doesNotMatch(card.headlineHtml ?? '', /<strong>|<code>|<b>|data-link="(?:arc-session:|src\/|javascript:)/);
  }
  for (const language of ['', 'md', 'text', 'typescript']) {
    const card = toCard(turn({ summary: `\`\`\`${language}\n${line}\n\`\`\`` }), false, NOW);
    assert.equal(card.headline, line);
    assert.equal(card.headlineHtml, undefined);
  }
  const prose = toCard(turn({ summary: `See **the** ${link}.` }), false, NOW);
  assert.equal(prose.headline, 'See the guide.');
  assert.match(
    prose.headlineHtml ?? '',
    /<strong>the<\/strong> <a href="#" data-link="https:\/\/example.com\/guide">guide<\/a>/,
  );
  const bare = toCard(turn({ summary: 'See https://example.com/guide' }), false, NOW);
  assert.equal(bare.headline, 'See https://example.com/guide');
  assert.match(
    bare.headlineHtml ?? '',
    /<a href="#" data-link="https:\/\/example.com\/guide">https:\/\/example.com\/guide<\/a>/,
  );
  for (const target of ['javascript:alert', 'data:text/html,bad', 'file:///tmp/a', 'ftp://example.com']) {
    const card = toCard(turn({ summary: `See [label](${target}).` }), false, NOW);
    assert.doesNotMatch(card.headlineHtml ?? '', /<a /);
  }
});

test('Markdown preview autolinks preserve multiple query parameters', () => {
  const summary = '```markdown\n<https://example.com/a?x=1&y=2>\n```';
  const card = toCard(turn({ summary }), false, NOW);
  assert.equal(card.headline, 'https://example.com/a?x=1&y=2');
  assert.equal(
    card.headlineHtml,
    '<a href="#" data-link="https://example.com/a?x=1&amp;y=2">https://example.com/a?x=1&amp;y=2</a>',
  );
  assert.equal(card.summary, summary);
});

test('Markdown preview literal entities retain their written text', () => {
  for (const [line, expected] of [
    ['&lt; example &gt;', '&lt; example &gt;'],
    ['&amp;lt; &#39; &quot;', '&amp;lt; &#39; &quot;'],
    ['&lt; [guide](https://example.com) &gt;', '&lt; guide &gt;'],
  ]) {
    const summary = `\`\`\`markdown\n${line}\n\`\`\``;
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, expected);
    assert.equal(card.summary, summary);
  }
});

test('collapsed escaped prose link examples remain inert beside standalone URLs', () => {
  for (const example of [String.raw`\[guide](https://example.com)`, String.raw`**\[guide](https://example.com)**`]) {
    const card = toCard(turn({ summary: `${example} and https://example.org` }), false, NOW);
    assert.equal(card.headline, '[guide](https://example.com) and https://example.org');
    assert.doesNotMatch(card.headlineHtml ?? '', /data-link="https:\/\/example.com"/);
    assert.match(card.headlineHtml ?? '', /data-link="https:\/\/example.org"/);
  }
});

test('collapsed leading linked marks retain the anchor after the mark moves', () => {
  for (const summary of ['[✅ Done](https://example.com)', '```markdown\n[✅ Done](https://example.com)\n```']) {
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, 'Done');
    assert.equal(card.headlineHtml, '<a href="#" data-link="https://example.com">Done</a>');
    assert.equal(card.summary, summary);
  }
});

test('collapsed formatted leading marks retain meaningful link labels', () => {
  for (const [summary, expectedHtml] of [
    ['[**✅** Done](https://example.com)', '<a href="#" data-link="https://example.com">Done</a>'],
    ['[✅](https://example.com) Done', '<a href="#" data-link="https://example.com">Done</a>'],
    ['```markdown\n[✅](https://example.com) Done\n```', '<a href="#" data-link="https://example.com">Done</a>'],
    ['**[✅](https://example.com)** **Done**', '<strong><a href="#" data-link="https://example.com">Done</a></strong>'],
    ['[✅](https://example.com) [Done](https://example.org)', '<a href="#" data-link="https://example.org">Done</a>'],
    [
      '[✅](arc-session:01a137a5-3d93-71d0-9492-965abeb0fa32) Done',
      '<a href="#" data-link="arc-session:01a137a5-3d93-71d0-9492-965abeb0fa32" aria-label="Open session: Done">Done</a>',
    ],
    [
      '[✅ Done](arc-session:s1#5.p)',
      '<a href="#" data-link="arc-session:s1#5.p" aria-label="Go to turn: Done">Done</a>',
    ],
    ['[✅](https://a.example)[✅](https://b.example) Done', '<a href="#" data-link="https://b.example">Done</a>'],
    [
      '[✅ Done](arc-session:01a137a5-3d93-71d0-9492-965abeb0fa32)',
      '<a href="#" data-link="arc-session:01a137a5-3d93-71d0-9492-965abeb0fa32" aria-label="Open session: Done">Done</a>',
    ],
  ]) {
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, 'Done', summary);
    assert.equal(card.headlineHtml, expectedHtml, summary);
    assert.equal(card.summary, summary);
  }
});

for (const [name, label, escaped] of [
  ['attribute-like text', 'go $& style=position:fixed;inset:0 x', 'go $&amp; style=position:fixed;inset:0 x'],
  ['double dollar', 'go $$ x', 'go $$ x'],
]) {
  test(`collapsed session link preserves ${name} in its accessible name`, () => {
    const destination = 'arc-session:01a137a5-3d93-71d0-9492-965abeb0fa32';
    const card = toCard(turn({ summary: `[\u2705 ${label}](${destination})` }), false, NOW);
    assert.equal(card.headline, label);
    assert.equal(
      card.headlineHtml,
      `<a href="#" data-link="${destination}" aria-label="Open session: ${escaped}">${escaped}</a>`,
    );
  });
}

test('collapsed prose hard breaks retain headline anchors', () => {
  for (const whitespace of [' ', '  ', '\t', '\r']) {
    const summary = `  Read [guide](https://example.com/guide).${whitespace}\nNext line.`;
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, 'Read guide.');
    assert.equal(card.headlineHtml, 'Read <a href="#" data-link="https://example.com/guide">guide</a>.');
    assert.equal(card.summary, summary);
  }
});

test('collapsed prose entities retain written text beside headline links', () => {
  for (const [entity, expected, written] of [
    ['&#169;', 'A &#169; guide &#169;', '&amp;#169;'],
    ['&copy;', 'A &copy; guide &copy;', '&amp;copy;'],
    ['&#x1f600;', 'A &#x1f600; guide &#x1f600;', '&amp;#x1f600;'],
    ['&amp;lt;', 'A &amp;lt; guide &amp;lt;', '&amp;amp;lt;'],
    ['&quot;', 'A &quot; guide &quot;', '&amp;quot;'],
    ['&lt;', 'A &lt; guide &lt;', '&amp;lt;'],
  ]) {
    const summary = `A ${entity} [guide ${entity}](https://example.com/a?x=1&y=2)`;
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, expected);
    assert.equal(
      card.headlineHtml,
      `A ${written} <a href="#" data-link="https://example.com/a?x=1&amp;y=2">guide ${written}</a>`,
    );
    assert.equal(card.summary, summary);
  }
});

test('collapsed prose entity text stays literal in image labels and autolinks', () => {
  const image = toCard(turn({ summary: 'A ![&#169;](chart.png) [guide](https://example.com)' }), false, NOW);
  assert.equal(image.headline, 'A &#169; guide');
  assert.equal(image.headlineHtml, 'A &amp;#169; <a href="#" data-link="https://example.com">guide</a>');
  const autolink = toCard(turn({ summary: '<https://example.com/a?x=1&copy;=2>' }), false, NOW);
  assert.equal(autolink.headline, 'https://example.com/a?x=1&copy;=2');
  assert.equal(
    autolink.headlineHtml,
    '<a href="#" data-link="https://example.com/a?x=1&amp;copy;=2">https://example.com/a?x=1&amp;copy;=2</a>',
  );
});

test('collapsed prose links retain balanced destination parentheses', () => {
  const card = toCard(
    turn({ summary: 'See [wiki](https://en.wikipedia.org/wiki/Function_(mathematics)).' }),
    false,
    NOW,
  );
  assert.equal(card.headline, 'See wiki.');
  assert.equal(
    card.headlineHtml,
    'See <a href="#" data-link="https://en.wikipedia.org/wiki/Function_(mathematics)">wiki</a>.',
  );
});

test('collapsed plain prose omits redundant escaped HTML', () => {
  for (const summary of ['Tom & Jerry ok', 'A < B > C', `Tom's "guide"`]) {
    const card = toCard(turn({ summary }), false, NOW);
    assert.equal(card.headline, summary);
    assert.equal(card.headlineHtml, undefined);
  }
});

test("a folded headline keeps a file name's underscore and gets headlineHtml", () => {
  // Filename underscores remain intact in the plain headline and its rendered HTML.

  const card = toCard(turn({ summary: 'Renamed `a` in my_file.py' }), false, NOW);
  assert.equal(card.headline, 'Renamed a in my_file.py');
  assert.equal(card.headlineHtml, 'Renamed <code>a</code> in my_file.py');
});

test('the collapsed headline translates a visualization reference like the full response', () => {
  const file = path.resolve('fixtures', 'session-rail-details.html');
  const reference = `\uE200visualize\uE202${JSON.stringify({
    path: file,
    title: 'Roadmap [phase one]',
  })}\uE201`;
  const headline = headlineFor(turn({ summary: reference }), 'done');

  assert.equal(headline, 'Open interactive visualization: Roadmap [phase one]');
  assert.doesNotMatch(headline, /[\uE200-\uE202]/);
});

test('a card carries the figures the panel shows, and omits the ones with nothing in them', () => {
  const card = toCard(
    turn({
      summary: 'Done and committed.',
      effort: 'xhigh',
      files: [
        { path: 'c:/repo/a.ts', added: 80, removed: 12, isNew: false, edits: [] },
        { path: 'c:/repo/new.md', added: 5, removed: 0, isNew: true, edits: [] },
      ],
      toolUses: 68,
      toolCounts: counts({ edits: 20, commands: 40, reads: 8 }),
      failures: [
        { tool: 'Bash', message: 'exit code 1' },
        { tool: 'Edit', message: 'old_string not found' },
      ],
      usage: {
        input: 200,
        cacheWrite1h: 40_000,
        cacheWrite5m: 0,
        cacheRead: 3_000_000,
        output: 206_000,
        thinking: 120_000,
      },
      contextTokens: 160_000,
      commits: [
        {
          sha: '00facf2a',
          subject: 'Add the timeline',
          files: 3,
          added: 12,
          removed: 0,
          at: NOW,
          place: null,
          dir: null,
        },
      ],
      agents: [agent({ durationMs: 109_000, toolUses: 20, tokens: 70_000 })],
    }),
    false,
    NOW,
  );

  assert.equal(card.duration, '12m');
  assert.equal(card.model, 'Opus 5');
  assert.equal(card.effort, 'xhigh');
  // Commit rows carry the navigation and display fields consumed by the panel.

  assert.deepEqual(card.commits, [
    {
      kind: 'commit',
      key: 'commit:00facf2a',
      sha: '00facf2a',
      subject: 'Add the timeline',
      added: 12,
      removed: 0,
      at: NOW,
      repository: null,
      branch: null,
      headKind: null,
      madeBySession: null,
      dir: null,
      where: null,
      absolute: formatWhen(NOW, NOW),
      detail: 'Add the timeline\n3 files changed',
    },
  ]);
  assert.equal(card.status, 'done');
  assert.equal(card.headline, 'Done and committed.');
  assert.deepEqual([card.fileCount, card.added, card.removed], [2, 85, 12]);
  assert.deepEqual(
    card.files.map((f) => f.name),
    ['a.ts', 'new.md'],
  );
  assert.equal(card.toolMix, '40 run · 20 edit · 8 read');
  assert.deepEqual(card.agents[0], {
    description: 'Audit the parser',
    model: 'Haiku 4.5',
    effort: null,
    // A child without spend detail shows duration followed by its recorded token count.

    figures: [
      { metric: 'duration', compactLabel: '2m', name: 'Ran for 2m' },
      { metric: 'tokens', compactLabel: '70k tokens', name: '70k tokens' },
    ],
    state: 'done',
    stateWord: '',
    since: null,
    hintDetail: '20 tools',
    sessionId: null,
  });
  // Parent usage costs $0.001 + $0.40 + $1.50 + $5.15. Missing child spend makes the displayed total a lower bound.
  // Two tool failures add no figure or mark.
  assert.deepEqual(
    card.chips.map((c) => c.label),
    ['$7.05+', '16% of 1M ctx (160k)', '2 files', '1 commit', '1 subagent'],
  );
  // The files figure tooltip includes file and line totals.

  assert.deepEqual(card.chips[2].detail.split('\n'), [
    // A file with no removals omits that count.
    '2 files: +85 −12',
    '',
    'a.ts: +80 −12',
    'new.md: +5 new',
  ]);
  // The Activity heading carries the tool mix without a separate tool-count figure.

  assert.equal(
    card.chips.some((c) => c.label.endsWith(' tools')),
    false,
    'the tool count is drawn twice on one open card, once as a chip and once as a heading',
  );
  assert.equal(card.toolMix, '40 run · 20 edit · 8 read', 'the heading has no mix left to draw');
  assert.deepEqual(card.chips[4].detail.split('\n'), ['Audit the parser', '  Haiku 4.5 · 2m · 20 tools · 70k']);
  // The commits figure tooltip lists the same commits as its popover.

  assert.equal(card.chips[3].detail, ['1 commit: +12', '', '00facf2a: Add the timeline'].join('\n'));

  // A turn that answered in text with no file changes carries the no-change figure and its cost.

  const empty = toCard(
    turn({ summary: 'Answered your question.', usage: { ...turn().usage, output: 50 } }),
    false,
    NOW,
  );
  assert.deepEqual(
    empty.chips.map((c) => c.label),
    ['<$0.01', 'no file changes'],
  );
});

test('a shell edit named without hunks reports no counts, and the chip says how many', () => {
  const card = toCard(
    turn({
      files: [
        { path: 'c:/repo/a.ts', added: 2, removed: 1, isNew: false, edits: [] },
        { path: 'c:/repo/unlisted.ts', added: 0, removed: 0, isNew: false, edits: [], countsUnknown: true },
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    [card.fileCount, card.added, card.removed],
    [2, 2, 1],
    'the unhunked row counts toward the file total but not the line totals',
  );
  const files = card.chips.find((c) => c.metric === 'files')!;
  assert.equal(files.label, '2 files');
  // The files figure keeps unknown line-count details in its footer, separate from its label and accessible name.

  assert.equal(files.name, '2 files, 2 lines added, 1 removed');
  assert.deepEqual(files.detail.split('\n'), ['2 files: +2 −1', '', 'a.ts: +2 −1', 'unlisted.ts']);
  assert.deepEqual(files.detailList?.footer, ['1 file carries no line counts.']);
});

test('an Edit and then a whole-file Write keeps the lines and says the file was written whole', () => {
  // A whole-file write retains counted lines and marks their coverage partial in both turn and session figures.

  const written = turn({
    files: [
      {
        path: 'c:/repo/src/config.ts',
        added: 4,
        removed: 3,
        isNew: false,
        edits: [],
        countsUnknown: true,
        unknownReason: 'write',
      },
    ],
  });
  const card = toCard(written, false, NOW);
  assert.deepEqual([card.added, card.removed], [4, 3], 'the turn dropped the lines the Edit counted');
  const files = card.chips.find((c) => c.metric === 'files')!;
  assert.equal(files.name, '1 file, 4 lines added, 3 removed');
  assert.deepEqual(files.detailList?.footer, ['1 file was written whole, so its line counts are partial.']);
  const heading = sessionStats([written], []).find((c) => c.metric === 'files')!;
  assert.equal(heading.name, files.name, 'the session heading names the file apart from the turn figure');
  assert.deepEqual(heading.detailList?.footer, ['1 file was written whole, so its line counts are partial.']);
});

test('the files figure names a Write and a shell edit apart, and folds a subagent write in too', () => {
  // The files footer names whole-file writes before shell edits. Neither cause changes the figure's label or accessible name.

  const card = toCard(
    turn({
      files: [
        changed('c:/repo/src/kept.ts', 3, 0),
        {
          path: 'c:/repo/src/shelled.ts',
          added: 0,
          removed: 0,
          isNew: false,
          edits: [],
          countsUnknown: true,
          unknownReason: 'shell',
        },
      ],
      agents: [
        agent({
          description: 'Rewrite the config',
          artifacts: {
            files: [
              {
                path: 'c:/repo/src/written.ts',
                added: 0,
                removed: 0,
                isNew: false,
                countsUnknown: true,
                unknownReason: 'write',
              },
            ],
            commits: [],
            complete: true,
            revision: 'child-write',
          },
        }),
      ],
    }),
    false,
    NOW,
  );
  const files = card.chips.find((c) => c.metric === 'files')!;
  assert.equal(files.label, '3 files');
  assert.equal(files.name, '3 files, 3 lines added, 1 changed by a subagent');
  // The flat run names the three files and does not repeat the causes its own footer carries.
  assert.deepEqual(files.detail.split('\n'), ['3 files: +3', '', 'kept.ts: +3', 'shelled.ts', 'written.ts']);
  assert.deepEqual(files.detailList?.footer, [
    '1 file was written whole, so its old lines are unknown.',
    '1 file was reported by a shell command, so its line counts are unknown.',
  ]);
  // The child file row retains its maker attribution independently of the files figure's footer.

  const written = card.files.find((file) => file.name === 'written.ts');
  assert.equal(written?.detail, 'c:/repo/src/written.ts\nchanged by Rewrite the config');
});

test('the files figure names the replaceAll, notebook and zero causes in their own sentences', () => {
  const card = toCard(
    turn({
      files: [
        changed('c:/repo/src/kept.ts', 3, 0),
        {
          path: 'c:/repo/src/all.ts',
          added: 0,
          removed: 0,
          isNew: false,
          edits: [],
          countsUnknown: true,
          unknownReason: 'replaceAll',
        },
        {
          path: 'c:/repo/notebook.ipynb',
          added: 0,
          removed: 0,
          isNew: false,
          edits: [],
          countsUnknown: true,
          unknownReason: 'notebook',
        },
        {
          path: 'c:/repo/other.ipynb',
          added: 0,
          removed: 0,
          isNew: false,
          edits: [],
          countsUnknown: true,
          unknownReason: 'notebook',
        },
        {
          path: 'c:/repo/src/same.ts',
          added: 0,
          removed: 0,
          isNew: false,
          edits: [],
          countsUnknown: true,
          unknownReason: 'zero',
        },
      ],
    }),
    false,
    NOW,
  );
  const files = card.chips.find((c) => c.metric === 'files')!;
  // Two notebooks share one sentence, which stays true in the plural.
  assert.deepEqual(files.detailList?.footer, [
    '1 file was edited with replace_all, which does not say how many times it matched, so its line counts are unknown.',
    '2 files were notebooks edited with no record of what their cells held before, so their line counts are unknown.',
    '1 file was edited in a way Arc cannot count, so its line counts are unknown.',
  ]);
});

test('the card draws one ordered row of chips', () => {
  // Open and folded cards preserve figure order. Closing action and question rows add no figures.

  const loaded = toCard(
    turn({
      summary: [
        '- Landed it.',
        '',
        '- 🙋 **Your actions** — reload the window and confirm.',
        '- ❓ **Open questions / follow-ups** — (1) keep the store? (2) rename the view?',
      ].join('\n'),
      files: [{ path: 'c:/repo/a.ts', added: 80, removed: 12, isNew: false, edits: [] }],
      toolUses: 68,
      toolCounts: counts({ edits: 20, commands: 40, reads: 8 }),
      usage: {
        input: 200,
        cacheWrite1h: 40_000,
        cacheWrite5m: 0,
        cacheRead: 3_000_000,
        output: 206_000,
        thinking: 120_000,
      },
      contextTokens: 160_000,
      failures: [
        { tool: 'Bash', message: 'exit code 1' },
        { tool: 'Edit', message: 'no match' },
        { tool: 'Read', message: 'missing' },
      ],
      agents: [agent({ durationMs: 109_000, toolUses: 20, tokens: 70_000 })],
      commits: [
        {
          sha: '00facf2a',
          subject: 'Add the timeline',
          files: 3,
          added: 12,
          removed: 0,
          at: NOW,
          place: null,
          dir: null,
        },
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    loaded.chips.map((c) => c.label),
    ['$7.05+', '16% of 1M ctx (160k)', '1 file', '1 commit', '1 subagent'],
  );
  // The files figure carries both added and removed line counts.

  assert.deepEqual([loaded.chips[2].kind, loaded.chips[2].added, loaded.chips[2].removed], ['diff', 80, 12]);
  // The tones travel with the chips, so each remaining figure keeps its role in the row.
  assert.deepEqual(
    loaded.chips.map((c) => c.kind),
    ['plain', 'plain', 'diff', 'plain', 'plain'],
  );

  // Absent cost and context figures leave no gap before the file count.

  const cheap = toCard(
    turn({
      files: [{ path: 'c:/repo/a.ts', added: 1, removed: 0, isNew: false, edits: [] }],
      toolUses: 4,
      toolCounts: counts({ reads: 4 }),
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    cheap.chips.map((c) => c.label),
    ['1 file'],
  );
});

test('the files and the lines are one chip, and it is announced in words', () => {
  // One files figure announces added and removed line counts in words.

  const card = toCard(
    turn({
      files: [
        { path: 'c:/repo/a.ts', added: 80, removed: 12, isNew: false, edits: [] },
        { path: 'c:/repo/new.md', added: 5, removed: 0, isNew: true, edits: [] },
      ],
    }),
    false,
    NOW,
  );
  assert.equal(card.chips.filter((c) => c.kind === 'diff').length, 1, 'the lines are a chip of their own again');
  const chip = card.chips.find((c) => c.kind === 'diff')!;
  assert.equal(chip.label, '2 files');
  assert.equal(chip.name, '2 files, 85 lines added, 12 removed');
  assert.equal(
    card.chips.some((c) => !c.label),
    false,
    'a chip is drawn with nothing on its face, which is what the lines used to be',
  );

  // One file and one line, so the name is not `1 files, 1 lines added`.
  const one = toCard(
    turn({
      files: [{ path: 'c:/repo/a.ts', added: 1, removed: 1, isNew: false, edits: [] }],
    }),
    false,
    NOW,
  );
  assert.equal(one.chips.find((c) => c.kind === 'diff')!.name, '1 file, 1 line added, 1 removed');

  // Session headings use the same file-count wording as turn cards.

  const heading = sessionStats(
    [
      turn({
        files: [{ path: '/w/a.ts', added: 4, removed: 0, isNew: false, edits: [] }],
      }),
    ],
    [],
  ).find((c) => c.kind === 'diff')!;
  assert.equal(heading.label, '1 file');
  assert.equal(heading.name, '1 file, 4 lines added');
  assert.match(heading.detail, /Lines changed: \+4\n/);
  // The session-heading detail states its coverage once.
  assert.equal(
    heading.detail.split('\n').filter((l) => l.trim().startsWith('Across the ')).length,
    1,
    'the session heading says what window its figures cover more than once',
  );
});

test('the context chip leads with the share of the window, once that window is known', () => {
  const card = toCard(turn({ contextTokens: 204_000, model: 'claude-opus-5' }), false, NOW);
  const chip = ctxChip(card)!;
  assert.equal(chip.label, '20% of 1M ctx (204k)');
  assert.equal(chip.kind, 'plain');
  assert.deepEqual(chip.detail.split('\n'), [
    'Context window used: 20% of 1M',
    'Context at the end of the turn: 204,000 tokens',
    'Arc estimated this window size from the model and provider.',
  ]);
  const head = contextReadingHead(chip.detailList!.contextHead!);
  assert.equal(head.value, '20% of 1M (204k)');
  assert.equal(head.title, '20% of the context window used, 204,000 of 1,000,000 tokens');
  assert.equal(head.when, 'Context at the end of the turn');
  const hover = (held: Partial<Turn>, isLatest: boolean) => {
    const card = toCard(turn({ contextTokens: 204_000, finished: false, endedAt: NOW, ...held }), isLatest, NOW);
    return [card.status, ctxChip(card)!.detailList!.contextHead!.when];
  };
  assert.deepEqual(hover({ contextRequest: CONTEXT_REQUEST }, true), [
    'running',
    'Context at the latest request of this turn',
  ]);
  // A newer turn follows this one, so its card says stopped.
  assert.deepEqual(hover({ contextRequest: CONTEXT_REQUEST }, false), ['stopped', 'Context at the end of the turn']);
  assert.deepEqual(hover({}, true), ['running', 'Context after the latest compaction']);
});

test('the share is rounded down, so 100% is not claimed while the window has room left', () => {
  const nearly = ctxChip(toCard(turn({ contextTokens: 996_000, model: 'claude-opus-5' }), false, NOW))!;
  assert.equal(nearly.label, '99% of 1M ctx (996k)', '4,000 tokens are still free');
  assert.match(nearly.detail, /99% of 1M/);
  const full = ctxChip(toCard(turn({ contextTokens: 1_000_000, model: 'claude-opus-5' }), false, NOW))!;
  assert.equal(full.label, '100% of 1M ctx (1M)', 'a turn exactly at the window is full');
  assert.match(full.detail, /100% of 1M/);
  // A full window keeps the highest context band and changes its accessible name.

  assert.equal(full.level, 'nearlyFull', 'the full window changed band as well as wording');
  assert.equal(full.word, 'context full');
  assert.equal(nearly.word, 'context nearly full', '99% is not full, and must not be worded as it');
});

test('the context chip stays a bare count when the model has no known window', () => {
  const card = toCard(turn({ contextTokens: 160_000, model: 'some-other-model' }), false, NOW);
  const chip = ctxChip(card)!;
  assert.equal(chip.label, '160k ctx');
  assert.equal(chip.kind, 'plain');
  assert.equal(chip.detail, 'Context at the end of the turn: 160,000 tokens');
});

test('the context chip takes its band at each threshold, and stays plain under the first', () => {
  // Context thresholds preserve their order, levels, and words.

  assert.deepEqual(
    CONTEXT_BANDS.map((b) => [b.at, b.level, b.word]),
    [
      [0.5, 'filling', 'context filling up'],
      [0.75, 'gettingFull', 'context getting full'],
      [0.9, 'nearlyFull', 'context nearly full'],
    ],
  );

  // Below the first band, context figures carry no level, band word, or fullness sentence.

  for (const share of [0.1, 0.49]) {
    const quiet = bandAt(share);
    assert.equal(quiet.level, undefined, `${share} of the window is toned`);
    assert.equal(quiet.word, undefined, `${share} of the window is worded as a band`);
    assert.doesNotMatch(quiet.detail, /The window is/, `${share} of the window says how full it is`);
  }

  // A share rounded to a threshold receives that threshold's band.

  const carried = bandAt(CONTEXT_BANDS[0].at - 0.0004);
  assert.equal(carried.level, CONTEXT_BANDS[0].level, 'a figure printed at the threshold was left untoned');
  assert.equal(carried.word, CONTEXT_BANDS[0].word);

  // Context bands travel in level while the figure's kind remains plain.

  const edges: [number, string, string][] = [
    [0.5, 'filling', 'context filling up'],
    [0.75, 'gettingFull', 'context getting full'],
    [0.9, 'nearlyFull', 'context nearly full'],
  ];
  const below = ['filling', 'gettingFull'];
  for (let i = 0; i < edges.length; i += 1) {
    const [at, level, word] = edges[i];
    const on = bandAt(at);
    assert.equal(on.level, level, `${at} of the window is not in the ${level} band`);
    assert.equal(on.word, word, `${at} of the window is worded wrong`);
    assert.equal(on.kind, 'plain', 'the band reached kind, which every other chip is drawn from');
    // One point under, which is the band below, or none at all under the first.
    const under = bandAt(at - 0.01);
    assert.equal(
      under.level,
      i === 0 ? undefined : below[i - 1],
      `a share one point under ${at} takes the band above it`,
    );
  }

  // And the top band runs to the ceiling rather than stopping at a fourth threshold.
  assert.equal(bandAt(0.99).level, 'nearlyFull');
});

test('a context size past the window falls back rather than claiming an impossible share', () => {
  // Context exceeding the model window displays its token count without a percentage.

  const card = toCard(turn({ contextTokens: 1_200_000, model: 'claude-opus-5' }), false, NOW);
  const chip = ctxChip(card)!;
  assert.equal(chip.label, '1.2M ctx');
  assert.equal(chip.kind, 'plain');
  assert.equal(chip.detail, 'Context at the end of the turn: 1,200,000 tokens');
  // The popover says where the window size comes from, as it does below the window. The flat text does not.
  assert.deepEqual(chip.detailList!.footer, ['Arc estimated this window size from the model and provider.']);
  const recorded = ctxChip(toCard(turn({ contextTokens: 210_000, contextWindow: 200_000 }), false, NOW))!;
  assert.deepEqual(recorded.detailList!.notes, ['Context window size from the session record.']);
  assert.equal(recorded.detail, 'Context at the end of the turn: 210,000 tokens');
  const session = sessionStats([turn({ contextTokens: 210_000, contextWindow: 200_000 })], []).find(
    (stat) => stat.metric === 'context',
  )!;
  assert.ok(session.detailList!.notes!.includes('Context window size from the session record.'));
  assert.doesNotMatch(session.detail, /Context window size from the session record|Context window used/);
  const guessed = sessionStats([turn({ contextTokens: 160_000, model: 'claude-opus-5' })], []).find(
    (stat) => stat.metric === 'context',
  )!;
  assert.ok(guessed.detailList!.notes!.includes('Arc estimated this window size from the model and provider.'));
  assert.ok(!guessed.detailList!.notes!.includes('Context window size from the session record.'));
});

test('a chip with no share behind it wears no band, whichever way the share went unknown', () => {
  // An unknown model window or an overrun leaves the context figure without a band.

  for (const [why, held] of [
    ['a model the table does not name', turn({ contextTokens: 160_000, model: 'some-other-model' })],
    ['a turn past the window it was measured against', turn({ contextTokens: 1_200_000, model: 'claude-opus-5' })],
  ] as [string, Turn][]) {
    const chip = ctxChip(toCard(held, false, NOW))!;
    assert.equal(chip.level, undefined, `${why} still carries a band`);
    assert.equal(chip.word, undefined, `${why} still carries a band word`);
    assert.doesNotMatch(chip.detail, /The window is/, `${why} still says how full the window is`);
  }
});

test('a subagent still running says so instead of showing blank figures', () => {
  const card = toCard(
    turn({ finished: false, endedAt: NOW, agents: [agent({ model: null, status: 'running' })] }),
    true,
    NOW,
  );
  assert.deepEqual(card.agents[0], {
    description: 'Audit the parser',
    model: null,
    effort: null,
    figures: [],
    state: 'running',
    stateWord: 'running',
    since: null,
    hintDetail: '',
    sessionId: null,
  });
  assert.deepEqual(card.chips.find((chip) => chip.metric === 'agents')?.detailList?.entries, [
    { label: 'Audit the parser', lines: ['running'] },
  ]);
});

test('a live session keeps only a background child of a finished turn running', () => {
  const launched = NOW - 21 * 60_000;
  const base = turn({
    steps: [step({ name: 'Agent', id: 'agent-1', at: launched, status: 'done' })],
    stepCount: 1,
    agents: [agent({ toolUseId: 'agent-1', status: 'async_launched' })],
  });
  const live = toCard(base, false, NOW, [], null, true);
  const liveAgent = live.agents[0];
  assert.ok(liveAgent);
  assert.deepEqual([liveAgent.state, liveAgent.since], ['running', launched]);
  assert.equal(live.chips.find((chip) => chip.metric === 'agents')?.detailList?.heading?.busyValue, true);

  const idle = toCard(base, false, NOW);
  const idleAgent = idle.agents[0];
  assert.ok(idleAgent);
  assert.deepEqual([idleAgent.state, idleAgent.since], ['open', null]);
  assert.equal(idle.chips.find((chip) => chip.metric === 'agents')?.detailList?.heading?.busyValue, undefined);

  const synchronous = toCard(
    turn({
      steps: base.steps,
      stepCount: 1,
      agents: [agent({ toolUseId: 'agent-1', status: 'running' })],
    }),
    false,
    NOW,
    [],
    null,
    true,
  );
  assert.deepEqual([synchronous.agents[0].state, synchronous.agents[0].since], ['open', null]);
});

test('an open child cost hint makes no live-process claim', () => {
  const usage = { requests: 1, input: 1_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 100, thinking: 0 };
  const card = toCard(
    turn({
      agents: [
        agent({
          status: 'async_launched',
          spendFound: true,
          spend: [{ model: 'claude-haiku-4-5', usage }],
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.doesNotMatch(card.agents[0].hintDetail, /Still running/);
});

test('a subagent row draws model, effort and its figures, and leaves the tool uses to its hint', () => {
  const launched = NOW - 21 * 60_000;
  const usage = {
    requests: 6,
    input: 41_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: 7_000,
    thinking: 0,
  };
  const card = toCard(
    turn({
      finished: false,
      endedAt: NOW,
      steps: [
        step({ name: 'Agent', id: 'agent-1', at: launched, status: 'running' }),
        step({ ordinal: 2, name: 'Agent', id: 'agent-2', at: launched + 60_000, status: 'running' }),
      ],
      stepCount: 2,
      agents: [
        agent({
          effort: 'high',
          durationMs: 240_000,
          toolUses: 23,
          spendFound: true,
          spend: [{ model: 'claude-haiku-4-5', usage }],
        }),
        agent({ toolUseId: 'agent-1', status: 'running', toolUses: 4 }),
        agent({ toolUseId: 'agent-unknown', status: 'async_launched' }),
        agent({
          toolUseId: 'agent-2',
          status: 'running',
          toolUses: 31,
          spendFound: true,
          spendPartial: true,
          spend: [{ model: 'claude-haiku-4-5', usage }],
        }),
      ],
    }),
    true,
    NOW,
  );
  assert.equal(card.status, 'running');
  // The child row's hint carries tool counts. Cost and duration have separate figures.

  assert.deepEqual(
    card.agents.map((held) => [
      held.model,
      held.effort,
      held.figures.map((figure) => [figure.metric, figure.compactLabel]),
      held.state,
      held.stateWord,
      held.since,
      held.hintDetail,
    ]),
    [
      [
        'Haiku 4.5',
        'high',
        [
          ['cost', '$0.08'],
          ['duration', '4m'],
        ],
        'done',
        '',
        null,
        '23 tools',
      ],
      // A running child's time is the running word's figure, taken from its launch step.
      ['Haiku 4.5', null, [], 'running', 'running', launched, '4 tools'],
      ['Haiku 4.5', null, [], 'running', 'running', null, ''],
      // A running child with recorded spend draws its cost so far, marked as a lower bound.
      ['Haiku 4.5', null, [['cost', '$0.08+']], 'running', 'running', launched + 60_000, '31 tools'],
    ],
  );
  assert.deepEqual(
    card.agents[0].figures[0].record?.cost?.sections.map((section) => [section.label, section.detail, section.value]),
    [['Haiku 4.5', 'high', undefined]],
  );
});

// Each child figure carries its own detail. The row tooltip retains the run information.

test('each subagent figure carries its own record and the row keeps the run line', () => {
  const made = (sha: string, subject: string): TurnCommit => ({
    sha,
    subject,
    files: 1,
    added: 2,
    removed: 0,
    at: NOW,
    place: null,
    dir: 'c:/repo',
  });
  const commits = [
    made('9d7be30', 'test(card): measure the open card at the three panel widths'),
    made('b83e0d1', 'fix(rail): keep the pinned row in view when the rail narrows'),
  ];
  const card = toCard(
    turn({
      agents: [
        agent({
          model: 'claude-sonnet-5',
          effort: 'high',
          durationMs: 214_000,
          toolUses: 23,
          spendFound: true,
          spend: [
            {
              model: 'claude-sonnet-5',
              usage: {
                requests: 18,
                input: 6_000,
                cacheWrite1h: 0,
                cacheWrite5m: 42_000,
                cacheRead: 610_000,
                output: 9_400,
                thinking: 0,
              },
            },
          ],
          commits,
          artifacts: {
            files: [
              { path: 'extension/src/a.ts', added: 10, removed: 2, isNew: false },
              { path: 'extension/src/b.ts', added: 6, removed: 2, isNew: false },
              { path: 'extension/src/c.ts', added: 2, removed: 0, isNew: false },
            ],
            commits: commits.map((held) => held.sha),
            complete: true,
            revision: 'child-r1',
          },
        }),
      ],
    }),
    false,
    NOW,
  );
  const drawn = card.agents[0].figures;
  // Each child figure's detail heading uses its own accessible wording.

  assert.deepEqual(
    drawn.map((figure) => [figure.metric, figure.record?.heading?.label]),
    [
      ['cost', '$0.33 spent'],
      ['duration', undefined],
      ['commits', '2 commits'],
      ['files', '3 files, 18 lines added, 4 removed'],
    ],
  );
  // The cost detail separates values from their breakdown and ends with usage totals.

  assert.deepEqual(drawn[0].record?.entries, []);
  assert.deepEqual(
    costRecordRows(drawn[0].record).map((row) => [row.label, row.value]),
    [
      ['Cached input reads', '$0.12'],
      ['5-minute cache writes', '$0.10'],
      ['Output', '$0.09'],
      ['Uncached input', '$0.01'],
    ],
  );
  // Commit and file figures select card rows by their SHAs and paths.

  assert.deepEqual(
    [drawn[2].record?.layout, drawn[2].record?.entries, drawn[2].shas],
    ['commits', [], ['9d7be30', 'b83e0d1']],
  );
  assert.deepEqual(
    [drawn[3].record?.layout, drawn[3].record?.entries, drawn[3].paths],
    ['files', [], ['extension/src/a.ts', 'extension/src/b.ts', 'extension/src/c.ts']],
  );
  // The child row tooltip contains tool counts without duplicating figure detail.

  assert.equal(card.agents[0].hintDetail, '23 tools');
  // An unpriced child without commits retains its tool tooltip and duration figure.

  const bare = toCard(turn({ agents: [agent({ durationMs: 60_000, toolUses: 4 })] }), false, NOW);
  assert.equal(bare.agents[0].hintDetail, '4 tools');
  assert.deepEqual(
    bare.agents[0].figures.map((figure) => [figure.metric, figure.compactLabel]),
    [['duration', '1m']],
  );
  // A finished child with no tools has no tool-count tooltip.

  const noToolsYet = toCard(turn({ agents: [agent({ durationMs: 60_000, toolUses: 0 })] }), false, NOW);
  assert.equal(noToolsYet.agents[0].hintDetail, '');

  // An unpriced child has no cost figure or empty cost section in its tooltip.

  const unpriced = toCard(
    turn({
      agents: [
        agent({
          durationMs: 60_000,
          toolUses: 4,
          spendFound: true,
          spend: [
            {
              model: 'unlisted-model-v7',
              provider: 'private-gateway',
              usage: {
                requests: 2,
                input: 1_000,
                cacheWrite1h: 0,
                cacheWrite5m: 0,
                cacheRead: 0,
                output: 500,
                thinking: 0,
              },
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    unpriced.agents[0].figures.filter((figure) => figure.metric === 'cost'),
    [],
  );
  // Unpriced usage retains its token figure and detail.

  const unpricedTokens = unpriced.agents[0].figures.find((figure) => figure.metric === 'tokens');
  assert.deepEqual(
    unpricedTokens?.record?.entries.map((entry) => entry.label),
    ['Input', 'Output', 'Model requests', 'Input breakdown'],
    'a child whose spend carried no price lost the usage it recorded',
  );
  assert.deepEqual(
    unpriced.agents[0].hintDetail.split('\n').slice(1),
    [],
    'the row hover opens a block of its own again',
  );

  // Partial spend places its explanation under the priced detail.

  const partialSpend = toCard(
    turn({
      agents: [
        agent({
          durationMs: 60_000,
          toolUses: 4,
          spendFound: true,
          spendPartial: true,
          spend: [
            {
              model: 'claude-sonnet-5',
              usage: {
                requests: 2,
                input: 1_000,
                cacheWrite1h: 0,
                cacheWrite5m: 0,
                cacheRead: 0,
                output: 500,
                thinking: 0,
              },
            },
            {
              model: 'unlisted-model-v7',
              provider: 'private-gateway',
              usage: {
                requests: 2,
                input: 1_000,
                cacheWrite1h: 0,
                cacheWrite5m: 0,
                cacheRead: 0,
                output: 500,
                thinking: 0,
              },
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  const partialCost = partialSpend.agents[0].figures.find((figure) => figure.metric === 'cost');
  // The figure keeps its lower-bound mark, the unpriced model keeps its section, and the coverage
  // line stays visible.
  assert.equal(partialCost?.name, 'At least <$0.01 spent');
  assert.deepEqual(
    partialCost?.record?.cost?.sections.map((section) => [section.label === 'Sonnet 5', section.value]),
    [
      [true, '<$0.01'],
      [false, 'cost unavailable'],
    ],
  );
  assert.ok(
    partialCost?.record?.footer?.includes(
      'Some nested subagents are still running or left no record. This is the cost so far.',
    ),
    JSON.stringify(partialCost?.record?.footer),
  );

  // The scrollable commits popover includes every recorded commit.

  const listed = (count: number) =>
    Array.from({ length: count }, (_, at) => made(`sha${at}`, `fix(card): the ${at} change`));
  const withCommits = (count: number) =>
    toCard(
      turn({
        agents: [
          agent({
            durationMs: 60_000,
            toolUses: 4,
            commits: listed(count),
            artifacts: {
              files: [],
              commits: listed(count).map((held) => held.sha),
              complete: true,
              revision: 'child-r1',
            },
          }),
        ],
      }),
      false,
      NOW,
    );
  const commitFigure = (built: ReturnType<typeof withCommits>) =>
    built.agents[0].figures.find((figure) => figure.metric === 'commits');
  assert.equal(commitFigure(withCommits(8))?.shas?.length, 8);
  assert.deepEqual(commitFigure(withCommits(8))?.detail?.split('\n').slice(-1), ['sha7 fix(card): the 7 change']);

  // A running child's figures include cost alone. Its tooltip omits commits.

  const live = toCard(
    turn({
      finished: false,
      agents: [
        agent({
          status: 'running',
          durationMs: 60_000,
          toolUses: 4,
          spendFound: true,
          spend: [
            {
              model: 'claude-sonnet-5',
              usage: {
                requests: 18,
                input: 6_000,
                cacheWrite1h: 0,
                cacheWrite5m: 42_000,
                cacheRead: 610_000,
                output: 9_400,
                thinking: 0,
              },
            },
          ],
          commits: [made('9d7be30', 'test(card): measure the open card at the three panel widths')],
        }),
      ],
    }),
    true,
    NOW,
  );
  assert.deepEqual(
    live.agents[0].figures.map((figure) => figure.metric),
    ['cost'],
  );
  assert.equal(live.agents[0].hintDetail, '1m · 4 tools');
  // A running child with no tools retains its duration tooltip without a zero tool count.

  const liveNoToolsYet = toCard(
    turn({
      finished: false,
      agents: [
        agent({
          status: 'running',
          durationMs: 60_000,
          toolUses: 0,
        }),
      ],
    }),
    true,
    NOW,
  );
  assert.equal(liveNoToolsYet.agents[0].hintDetail, '1m');
});

// Retained worker reads clone turns before refreshing child facts and clone the refreshed result before returning it.

// The host sends the retained pages first and the newest window last, the way `refreshAgentFacts` sends them.
function retainedWorkerPages(held: Turn[][], spend: Parameters<typeof refreshClaudeAgentFacts>[1]): Turn[][] {
  const pages = held.map((turns) => {
    const hidden = turns.map(hiddenTurnFields);
    const page = structuredClone(turns);
    page.forEach((turn, index) => applyHiddenTurnFields(turn, hidden[index], false));
    return { turns: page };
  });
  refreshRetainedClaudeAgentFacts(pages, spend, undefined, true);
  return pages.map(({ turns }) => {
    const refreshed = turns.map(hiddenTurnFields);
    const result = structuredClone(turns);
    result.forEach((turn, index) => applyHiddenTurnFields(turn, refreshed[index], false));
    return result;
  });
}

function retainedWorkerRead(held: Turn[], spend: Parameters<typeof refreshClaudeAgentFacts>[1]): Turn[] {
  return retainedWorkerPages([held], spend)[0];
}

// A growing finished child's transcript replaces its earlier fallback tool count.

test('a finished background subagent refills its shown tool count when a later read finds more calls', () => {
  const artifactsOf = (tools: Record<string, number>, revision: string): ChildArtifacts => ({
    files: [],
    commits: [],
    tools,
    complete: true,
    revision,
  });
  const lookupOf = (artifacts: ChildArtifacts) => () => ({
    models: [],
    found: true,
    partial: false,
    effort: null,
    artifacts,
  });
  let turns = [
    turn({
      agents: [
        agent({
          id: 'child-bg9',
          toolUseId: 'toolu_bg9',
          status: 'completed',
          toolUses: null,
        }),
      ],
    }),
  ];

  turns = retainedWorkerRead(turns, lookupOf(artifactsOf({ Bash: 2 }, 'child-r1')));
  assert.equal(toCard(turns[0], false, NOW).agents[0].hintDetail, '2 tools');

  turns = retainedWorkerRead(turns, lookupOf(artifactsOf({ Bash: 2, Edit: 3 }, 'child-r2')));
  assert.equal(toCard(turns[0], false, NOW).agents[0].hintDetail, '5 tools');
});

// A later child read replaces a zero fallback tool count when it finds calls.

test('a finished background subagent with a zero tool count fills in once a later read finds calls', () => {
  const artifactsOf = (tools: Record<string, number>, revision: string): ChildArtifacts => ({
    files: [],
    commits: [],
    tools,
    complete: true,
    revision,
  });
  const lookupOf = (artifacts: ChildArtifacts) => () => ({
    models: [],
    found: true,
    partial: false,
    effort: null,
    artifacts,
  });
  let turns = [
    turn({
      agents: [
        agent({
          id: 'child-bg9',
          toolUseId: 'toolu_bg9',
          status: 'completed',
          toolUses: null,
        }),
      ],
    }),
  ];

  turns = retainedWorkerRead(turns, lookupOf(artifactsOf({}, 'child-r1')));
  assert.equal(turns[0].agents[0].toolUses, 0);
  assert.equal(toCard(turns[0], false, NOW).agents[0].hintDetail, '');

  turns = retainedWorkerRead(turns, lookupOf(artifactsOf({ Bash: 3 }, 'child-r2')));
  assert.equal(toCard(turns[0], false, NOW).agents[0].hintDetail, '3 tools');
});

// A result or notification count outranks the artifact fallback even when their initial values match.

test('a genuine tool count survives a later artifacts read that recomputes the same figure', () => {
  const artifactsOf = (tools: Record<string, number>, revision: string): ChildArtifacts => ({
    files: [],
    commits: [],
    tools,
    complete: true,
    revision,
  });
  const lookupOf = (artifacts: ChildArtifacts) => () => ({
    models: [],
    found: true,
    partial: false,
    effort: null,
    artifacts,
  });
  const turns = [turn({ agents: [agent({ id: 'child-bg9', status: 'completed', toolUses: null })] })];

  // Artifacts supply a fallback tool count when the child has no result or notification count.

  refreshClaudeAgentFacts(turns, lookupOf(artifactsOf({ Bash: 5 }, 'child-r1')), undefined);
  assert.equal(turns[0].agents[0].toolUses, 5);

  // A notification count matching the fallback still changes the count's source.

  turns[0].agents[0].toolUses = 5;
  delete turns[0].agents[0].toolUsesFromArtifacts;

  // A larger artifact count must not replace the notification count.

  refreshClaudeAgentFacts(turns, lookupOf(artifactsOf({ Bash: 5, Edit: 4 }, 'child-r2')), undefined);
  assert.equal(turns[0].agents[0].toolUses, 5);
});

// A priced child keeps request and token totals in cost detail. Duration remains a separate figure.

test('a subagent cost record folds its compaction note, and the turn cost keeps it visible', () => {
  const usage = {
    requests: 2,
    input: 1_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 100_000,
    output: 2_000,
    thinking: 0,
  };
  const recorded = {
    model: 'claude-sonnet-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const estimate = { ...recorded, compactionEstimate: true as const, usage: { ...usage, requests: 1 } };
  const card = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          spend: [{ model: 'claude-sonnet-5', usage, usageParts: [recorded, estimate] }],
        }),
      ],
    }),
    false,
    NOW,
  );
  const record = card.agents[0].figures.find((figure) => figure.metric === 'cost')?.record;
  const note = /Includes an estimated \$[\d.]+ for 1 compaction\./;
  assert.ok(
    record?.notes?.some((line) => note.test(line)),
    `the subagent record notes are ${JSON.stringify(record?.notes)}`,
  );
  assert.ok(
    !record?.entries.some((entry) =>
      (entry.lines ?? []).some((line) => note.test(typeof line === 'string' ? line : JSON.stringify(line))),
    ),
    'the subagent record still draws the compaction note as a visible line',
  );
  const turnCost = card.chips.find((chip) => chip.metric === 'cost')?.detailList;
  assert.ok(
    turnCost?.footer?.some((line) => note.test(line)),
    `the turn cost footer is ${JSON.stringify(turnCost?.footer)}`,
  );
});

test("a priced child's cost record names its model, one fact line and one dollar row per usage category", () => {
  const card = toCard(
    turn({
      agents: [
        agent({
          durationMs: 60_000,
          toolUses: 4,
          spendFound: true,
          spend: [
            {
              model: 'claude-sonnet-5',
              usage: {
                requests: 18,
                input: 6_000,
                cacheWrite1h: 0,
                cacheWrite5m: 42_000,
                cacheRead: 610_000,
                output: 9_400,
                thinking: 0,
              },
            },
          ],
          artifacts: {
            files: [{ path: 'extension/src/a.ts', added: 2, removed: 0, isNew: false }],
            commits: ['9d7be30'],
            complete: true,
            revision: 'child-r1',
          },
          commits: [
            {
              sha: '9d7be30',
              subject: 'fix(card): one change',
              files: 1,
              added: 2,
              removed: 0,
              at: NOW,
              place: null,
              dir: 'c:/repo',
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  const figures = card.agents[0].figures;
  assert.deepEqual(
    figures.map((figure) => [figure.metric, figure.compactLabel]),
    [
      ['cost', '$0.33'],
      ['duration', '1m'],
      ['commits', '1 commit'],
      ['files', '1 file'],
    ],
  );
  const cost = figures[0];
  // Every visible figure in a row is a cost, largest first. The token counts sit in the row titles
  // and the fact line, and the bar fills to the row's share of the child's cost.
  assert.deepEqual(cost.record?.entries, []);
  assert.deepEqual(
    cost.record?.cost?.sections.map((section) => [section.label, section.detail, section.value, section.facts?.parts]),
    [['Sonnet 5', '', undefined, ['18 requests', '93% cached', '37k average input']]],
  );
  assert.deepEqual(
    costRecordRows(cost.record).map((row) => [
      row.label,
      row.value,
      row.percent,
      Math.round(row.share * 100),
      row.title,
    ]),
    [
      [
        'Cached input reads',
        '$0.12',
        '37%',
        37,
        "$0.12, 610,000 tokens at the cache-read rate, 37% of this subagent's cost, 93% of input tokens served from the cache",
      ],
      ['5-minute cache writes', '$0.10', '32%', 32, "$0.10, 42,000 tokens, 32% of this subagent's cost"],
      ['Output', '$0.09', '28%', 28, "$0.09, 9,400 tokens, 28% of this subagent's cost"],
      ['Uncached input', '$0.01', '4%', 4, "$0.01, 6,000 tokens, 4% of this subagent's cost"],
    ],
  );
  // No tab strip, no split bar and no "Included above".
  assert.deepEqual(
    [cost.record?.cost?.tabs.length, cost.record?.cost?.split, cost.record?.cost?.included],
    [1, undefined, []],
  );
  // The plain-text detail states each figure once.
  assert.equal(
    cost.detail,
    [
      '$0.33 spent',
      '',
      'Sonnet 5',
      '  18 requests · 93% cached · 37k average input',
      '  Cached input reads: $0.12 (37%)',
      '  5-minute cache writes: $0.10 (32%)',
      '  Output: $0.09 (28%)',
      '  Uncached input: $0.01 (4%)',
    ].join('\n'),
  );
  // Without spend detail, the child's recorded token count has no popover.

  const counted = toCard(turn({ agents: [agent({ durationMs: 60_000, toolUses: 4, tokens: 12_400 })] }), false, NOW);
  assert.deepEqual(
    counted.agents[0].figures.map((figure) => [figure.metric, figure.compactLabel, !!figure.record]),
    [
      ['duration', '1m', false],
      ['tokens', '12k tokens', false],
    ],
  );
});

test("a child's duration figure opens what it ran and when, from its own record", () => {
  const artifacts = {
    files: [],
    commits: [],
    complete: true,
    revision: 'child-run',
    tools: { Edit: 24, Bash: 71, PowerShell: 1, Read: 1 },
    failed: { count: 3, byTool: { Bash: 2, Edit: 1 } },
    startedAt: NOW - 300_000,
    endedAt: NOW - 60_000,
  };
  const ran = (over: Partial<typeof artifacts> & { complete?: boolean; turnCount?: number }) =>
    toCard(
      turn({
        agents: [agent({ durationMs: 240_000, toolUses: 97, artifacts: { ...artifacts, ...over } })],
      }),
      false,
      NOW,
    ).agents[0].figures.find((figure) => figure.metric === 'duration');
  const figure = ran({});
  assert.deepEqual(figure?.record, {
    heading: { label: 'Ran for 4m' },
    entries: [
      // Tool counts sort by descending count, then name. Their detail omits the total carried by the row tooltip.

      { label: 'Calls by tool', lines: ['71 Bash', '24 Edit', '1 PowerShell', '1 Read'] },
      { label: 'Failed calls', value: '3', lines: ['2 Bash', '1 Edit'] },
      { label: 'Started', value: formatWhen(NOW - 300_000, NOW), separateBefore: true },
      { label: 'Ended', value: formatWhen(NOW - 60_000, NOW) },
    ],
  });
  // The plain reading is the same record in the same order.
  assert.deepEqual(figure?.detail?.split('\n').slice(0, 4), ['Ran for 4m', '', 'Calls by tool', '  71 Bash']);
  // A child none of whose calls failed draws no failure line at all.
  const { failed: _failed, ...clean } = artifacts;
  const quiet = toCard(
    turn({ agents: [agent({ durationMs: 240_000, artifacts: clean })] }),
    false,
    NOW,
  ).agents[0].figures.find((entry) => entry.metric === 'duration');
  assert.deepEqual(
    quiet?.record?.entries.map((entry) => entry.label),
    ['Calls by tool', 'Started', 'Ended'],
  );
  // A child that ran no tool opens on its span, with no rule above it.
  const { tools: _tools, ...idle } = clean;
  const still = toCard(
    turn({ agents: [agent({ durationMs: 240_000, artifacts: idle })] }),
    false,
    NOW,
  ).agents[0].figures.find((entry) => entry.metric === 'duration');
  assert.deepEqual(still?.record?.entries, [
    { label: 'Started', value: formatWhen(NOW - 300_000, NOW) },
    { label: 'Ended', value: formatWhen(NOW - 60_000, NOW) },
  ]);
  // Turn count precedes the child's start and end times.

  const again = ran({ turnCount: 3 });
  assert.deepEqual(again?.record?.entries.slice(-3), [
    { label: 'Turns', value: '3', separateBefore: true },
    { label: 'Started', value: formatWhen(NOW - 300_000, NOW) },
    { label: 'Ended', value: formatWhen(NOW - 60_000, NOW) },
  ]);
  // A record cut short says so under the facts it did hold.
  assert.deepEqual(ran({ complete: false })?.record?.footer, [
    "This child session's record ended early, so this list holds only what Arc read.",
  ]);
  // A child whose own transcript Arc never read keeps a figure with nothing behind it.
  const unread = toCard(turn({ agents: [agent({ durationMs: 240_000 })] }), false, NOW);
  assert.equal(unread.agents[0].figures.find((entry) => entry.metric === 'duration')?.record, undefined);
});

test("a Codex child's rollout reaches its duration figure's record", () => {
  const stamp = (second: number) => new Date(NOW - 60_000 + second * 1000).toISOString();
  const record = (type: string, second: number, payload: Record<string, unknown>) => ({
    timestamp: stamp(second),
    type,
    payload,
  });
  const call = (second: number, id: string) =>
    record('response_item', second, {
      type: 'custom_tool_call',
      name: 'exec',
      call_id: id,
      input: 'await tools.shell_command({command:"npm test"});',
    });
  const output = (second: number, id: string, text: string) =>
    record('response_item', second, {
      type: 'custom_tool_call_output',
      call_id: id,
      output: [{ type: 'input_text', text }],
    });
  const turnId = '01a032c9-1e07-78b2-ae0c-dc76f2dd7901';
  // A second prompt adds another task_started and task_complete pair under a distinct turn ID.

  const turnId2 = '01a032c9-1e07-78b2-ae0c-dc76f2dd7902';
  const rollout = [
    record('session_meta', 0, { id: '01a032c9-1a92-7931-845c-723117d24dbe', cwd: 'c:\\repo', source: 'vscode' }),
    record('event_msg', 1, { type: 'task_started', turn_id: turnId }),
    record('turn_context', 2, { turn_id: turnId, cwd: 'c:\\repo', model: 'gpt-5.6-sol', effort: 'high' }),
    record('event_msg', 3, { type: 'user_message', message: 'run the tests' }),
    call(4, 'call_a'),
    output(5, 'call_a', 'Script completed\nExit code: 0\nOutput:\nok'),
    call(6, 'call_b'),
    output(7, 'call_b', 'Script error:\nnpm is not installed'),
    // An output whose call the rollout never recorded still fails, under no tool name.
    output(8, 'call_lost', 'Script error:\nthe shell closed'),
    record('event_msg', 9, { type: 'task_complete', turn_id: turnId, last_agent_message: 'The tests fail.' }),
    record('event_msg', 10, { type: 'task_started', turn_id: turnId2 }),
    record('turn_context', 11, { turn_id: turnId2, cwd: 'c:\\repo', model: 'gpt-5.6-sol', effort: 'high' }),
    record('event_msg', 12, { type: 'user_message', message: 'install npm and run them again' }),
    record('event_msg', 13, { type: 'task_complete', turn_id: turnId2, last_agent_message: 'Still failing.' }),
  ];
  const file = path.join(
    tempDir('codex-child-run-'),
    'rollout-2026-08-25T12-00-00-01a032c9-1a92-7931-845c-723117d24dbe.jsonl',
  );
  fs.writeFileSync(file, `${rollout.map((line) => JSON.stringify(line)).join('\n')}\n`);
  const { artifacts } = readCodexAgentSpend(file);
  const figure = toCard(turn({ agents: [agent({ durationMs: 5_000, artifacts })] }), false, NOW).agents[0].figures.find(
    (entry) => entry.metric === 'duration',
  );
  assert.deepEqual(figure?.record?.entries, [
    { label: 'Calls by tool', lines: ['2 exec'] },
    { label: 'Failed calls', value: '2', lines: ['1 exec'] },
    // The parent's second prompt to this child shows as a second turn, next to when it ran.
    { label: 'Turns', value: '2', separateBefore: true },
    { label: 'Started', value: formatWhen(Date.parse(stamp(1)), NOW) },
    { label: 'Ended', value: formatWhen(Date.parse(stamp(13)), NOW) },
  ]);
  // A Codex parent records no tool count for its child, so the row's hint counts the child's own calls.
  const parent = turn({ agents: [agent()] });
  refreshCodexStructuralAgents([parent], 'parent-thread', [], () => ({
    models: [],
    effort: null,
    found: true,
    partial: false,
    artifacts,
  }));
  assert.equal(toCard(parent, false, NOW).agents[0].hintDetail, '2 tools');
});

// Read dispatched Claude sessions with childTranscript disabled so later prompts count as separate turns.

function dispatchedClaudeSessionSpend(prompts: string[]) {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const folder = tempDir('claude-dispatch-turns-');
  const session = path.join(folder, 'sess.jsonl');
  const records: object[] = [];
  prompts.forEach((text, index) => {
    const second = index * 2;
    records.push({
      type: 'user',
      promptId: `p${index}`,
      timestamp: at(second),
      message: { role: 'user', content: [{ type: 'text', text }] },
    });
    records.push({
      type: 'assistant',
      timestamp: at(second + 1),
      message: {
        role: 'assistant',
        id: `m${index}`,
        model: 'claude-haiku-4-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Done.' }],
        usage: { input_tokens: 1000, output_tokens: 0 },
      },
    });
  });
  fs.writeFileSync(session, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  return readClaudeAgentSpend(session, [], false);
}

test('a dispatched Claude session someone resumed and prompted again counts its turns', () => {
  const spend = dispatchedClaudeSessionSpend(['do the first thing', 'now do the second thing']);
  const row = dispatchedAgentCard('sess', 'Review the card', spend, 'done', 1000, 65000, 2);
  const entries = row.figures.find((figure) => figure.metric === 'duration')?.record?.entries ?? [];
  assert.deepEqual(
    entries.find((entry) => entry.label === 'Turns'),
    { label: 'Turns', value: '2' },
  );

  const once = dispatchedClaudeSessionSpend(['do the only thing']);
  const singleRow = dispatchedAgentCard('sess2', 'Review the card', once, 'done', 1000, 65000, 1);
  const singleEntries = singleRow.figures.find((figure) => figure.metric === 'duration')?.record?.entries ?? [];
  assert.equal(
    singleEntries.some((entry) => entry.label === 'Turns'),
    false,
  );
});

test('a completed subagent carries cost, commits, and files while a running one carries its cost so far alone', () => {
  const usage = { requests: 1, input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 };
  const artifacts = {
    files: [
      { path: 'extension/src/a.ts', added: 10, removed: 2, isNew: false },
      { path: 'extension/src/b.ts', added: 6, removed: 2, isNew: false },
      { path: 'extension/src/c.ts', added: 2, removed: 0, isNew: false },
    ],
    commits: ['1234567', '89abcde'],
    complete: true,
    revision: 'child-r1',
  };
  const card = toCard(
    turn({
      finished: false,
      endedAt: NOW,
      agents: [
        agent({
          effort: 'high',
          spendFound: true,
          spend: [{ model: 'claude-haiku-4-5', recordedCost: 1.23, costBasis: 'list', usage }],
          artifacts,
        }),
        agent({
          status: 'running',
          spendFound: true,
          spend: [{ model: 'claude-haiku-4-5', recordedCost: 1.23, costBasis: 'list', usage }],
          artifacts,
        }),
      ],
    }),
    true,
    NOW,
  );
  assert.deepEqual(card.agents[0], {
    description: 'Audit the parser',
    model: 'Haiku 4.5',
    effort: 'high',
    state: 'done',
    stateWord: '',
    since: null,
    figures: [
      // A recorded list-price total keeps its dollars and has no split by usage. Its basis folds
      // into the notes.

      {
        metric: 'cost',
        compactLabel: '$1.23',
        name: '$1.23 spent',
        record: {
          heading: { label: '$1.23 spent' },
          entries: [],
          cost: {
            warnings: [],
            sections: [
              {
                label: 'Haiku 4.5',
                detail: 'high',
                title: '$1.23, 1 request.',
                facts: { parts: ['1 request'], title: '0 of 0 input tokens served from the cache.' },
              },
            ],
            tabs: [{ name: 'Usage', parts: [{ rows: [], empty: 'No breakdown recorded' }] }],
            included: [],
          },
          notes: ['Total recorded by Claude CLI at list price'],
        },
        detail: [
          '$1.23 spent',
          '',
          'Haiku 4.5 · high',
          '  1 request',
          '  No breakdown recorded',
          'Total recorded by Claude CLI at list price',
        ].join('\n'),
      },
      // Commit figures retain SHAs without subjects. Their row layout enables actions so the popover exposes commit controls.

      {
        metric: 'commits',
        compactLabel: '2 commits',
        name: '2 commits made',
        shas: ['1234567', '89abcde'],
        record: { heading: { label: '2 commits' }, layout: 'commits', actions: true, entries: [] },
        detail: ['2 commits made', '1234567', '89abcde'].join('\n'),
      },
      {
        metric: 'files',
        compactLabel: '3 files',
        name: '3 files, 18 lines added, 4 removed',
        added: 18,
        removed: 4,
        paths: ['extension/src/a.ts', 'extension/src/b.ts', 'extension/src/c.ts'],
        record: {
          heading: { label: '3 files, 18 lines added, 4 removed' },
          layout: 'files',
          actions: true,
          entries: [],
        },
        detail: [
          '3 files, 18 lines added, 4 removed',
          'extension/src/a.ts',
          'extension/src/b.ts',
          'extension/src/c.ts',
        ].join('\n'),
      },
      // Absent token and duration counts add no figures.
    ],
    hintDetail: '',
    sessionId: null,
  });
  assert.deepEqual(
    card.agents[1].figures.map((figure) => [figure.metric, figure.compactLabel, figure.name]),
    [['cost', '$1.23+', 'At least $1.23 spent']],
  );

  // Zero commit and file counts add no figures, even beside a nonzero cost.

  const none = { files: [], commits: [], complete: true, revision: 'child-r2' };
  const costOnly = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          spend: [{ model: 'claude-haiku-4-5', recordedCost: 1.23, costBasis: 'list', usage }],
          artifacts: none,
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    costOnly.agents[0].figures.map((figure) => figure.compactLabel),
    ['$1.23'],
  );
  const nothing = toCard(turn({ agents: [agent({ artifacts: none })] }), false, NOW);
  assert.deepEqual(nothing.agents[0].figures, []);
  // Incomplete evidence still omits zero commit and file counts.

  const partialZeros = toCard(turn({ agents: [agent({ artifacts: { ...none, complete: false } })] }), false, NOW);
  assert.deepEqual(partialZeros.agents[0].figures, []);
  // A child that only removed lines names them in the figure it speaks.
  const removedOnly = toCard(
    turn({
      agents: [
        agent({
          artifacts: {
            ...none,
            files: [{ path: 'extension/src/a.ts', added: 0, removed: 3, isNew: false }],
          },
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(removedOnly.agents[0].figures, [
    {
      metric: 'files',
      compactLabel: '1 file',
      name: '1 file, 3 lines removed',
      added: 0,
      removed: 3,
      paths: ['extension/src/a.ts'],
      record: { heading: { label: '1 file, 3 lines removed' }, layout: 'files', actions: true, entries: [] },
      detail: ['1 file, 3 lines removed', 'extension/src/a.ts'].join('\n'),
    },
  ]);
});

test("a child's file changes reach the card as rows its record can draw", () => {
  // Parent and child artifacts supply separate file lists, including different spellings of their shared path.

  const card = toCard(
    turn({
      files: [changed('c:/repo/src/parent.ts', 4, 1)],
      agents: [
        agent({
          artifacts: {
            files: [
              { path: String.raw`C:\repo\src\parent.ts`, added: 3, removed: 0, isNew: false },
              { path: 'c:/repo/src/child.ts', added: 7, removed: 2, isNew: true },
            ],
            commits: [],
            complete: true,
            revision: 'child-r4',
          },
        }),
      ],
    }),
    false,
    NOW,
  );
  const figure = card.agents[0].figures.find((entry) => entry.metric === 'files');
  // Shared parent and child paths combine line counts. Child-only paths retain child attribution.

  assert.deepEqual(
    card.files.map((file) => [file.path, file.added, file.removed, file.detail ?? null, file.label]),
    [
      ['c:/repo/src/parent.ts', 7, 1, null, 'File parent.ts'],
      [
        'c:/repo/src/child.ts',
        7,
        2,
        'c:/repo/src/child.ts\nchanged by Audit the parser',
        'File child.ts, new, changed by Audit the parser',
      ],
    ],
  );
  // Each path selected by the child figure matches a card file row.

  assert.deepEqual(figure?.paths, ['c:/repo/src/parent.ts', 'c:/repo/src/child.ts']);
  assert.deepEqual(card.files.filter((file) => figure?.paths?.includes(file.path)).length, 2);
  // The turn's files figure includes child changes and names how many files only a child changed.

  const chip = card.chips.find((held) => held.metric === 'files');
  assert.deepEqual(
    [chip?.label, chip?.name],
    ['2 files', '2 files, 14 lines added, 3 removed, 1 changed by a subagent'],
  );
  assert.equal(card.fileCount, 2);

  // Two children changing one path combine their counts without attributing the shared row to a single child.

  const child = (description: string, added: number, revision: string) =>
    agent({
      description,
      artifacts: {
        files: [{ path: 'c:/repo/src/both.ts', added, removed: 1, isNew: false }],
        commits: [],
        complete: true,
        revision,
      },
    });
  const shared = toCard(turn({ agents: [child('First child', 2, 'r1'), child('Second child', 5, 'r2')] }), false, NOW);
  assert.deepEqual(
    shared.files.map((file) => [file.path, file.added, file.removed, file.detail ?? null]),
    [['c:/repo/src/both.ts', 7, 2, null]],
  );
  assert.deepEqual(
    shared.agents.map((held) => held.figures.find((entry) => entry.metric === 'files')?.paths),
    [['c:/repo/src/both.ts'], ['c:/repo/src/both.ts']],
  );
});

test("a child's uncounted mention keeps the lines the turn counted on the same path", () => {
  // An uncounted child mention preserves the parent's measured lines. The files footer marks their coverage partial.

  const card = toCard(
    turn({
      files: [changed('c:/repo/src/parent.ts', 4, 1)],
      agents: [
        agent({
          artifacts: {
            files: [
              { path: String.raw`C:\repo\src\parent.ts`, added: 0, removed: 0, isNew: false, countsUnknown: true },
            ],
            commits: [],
            complete: true,
            revision: 'child-r5',
          },
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    [card.fileCount, card.added, card.removed],
    [1, 4, 1],
    'the turn total dropped lines the turn counted because a child named the path',
  );
  assert.deepEqual(
    card.files.map((file) => [file.path, file.added, file.removed, file.countsUnknown ?? null]),
    [['c:/repo/src/parent.ts', 4, 1, null]],
    'the row lost the lines the turn counted, or it reads as a file with no counts at all',
  );
  const chip = card.chips.find((held) => held.metric === 'files');
  assert.deepEqual([chip?.added, chip?.removed], [4, 1]);
  assert.deepEqual(chip?.detail.split('\n'), ['1 file: +4 −1', '', 'parent.ts: +4 −1']);
  assert.deepEqual(chip?.detailList?.footer, ['1 file carries partial line counts.']);

  // A child-only uncounted path contributes a file row without line totals.

  const mentioned = toCard(
    turn({
      agents: [
        agent({
          artifacts: {
            files: [{ path: 'c:/repo/src/child.ts', added: 0, removed: 0, isNew: false, countsUnknown: true }],
            commits: [],
            complete: true,
            revision: 'child-r6',
          },
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual([mentioned.files[0].countsUnknown ?? null, mentioned.added, mentioned.removed], [true, 0, 0]);

  // Two children on one path, one carrying its hunks and one naming the file without them. The
  // counted child's lines reach the row and the total whichever child is read first.
  const child = (description: string, revision: string, counted: boolean) =>
    agent({
      description,
      artifacts: {
        files: [
          counted
            ? { path: 'c:/repo/src/both.ts', added: 5, removed: 1, isNew: false }
            : { path: 'c:/repo/src/both.ts', added: 0, removed: 0, isNew: false, countsUnknown: true },
        ],
        commits: [],
        complete: true,
        revision,
      },
    });
  for (const order of [
    [true, false],
    [false, true],
  ]) {
    const shared = toCard(
      turn({
        agents: order.map((counted, index) => child(`Child ${index}`, `r${index}`, counted)),
      }),
      false,
      NOW,
    );
    assert.deepEqual(
      [
        shared.files.map((file) => [file.added, file.removed, file.countsUnknown ?? null]),
        shared.added,
        shared.removed,
      ],
      [[[5, 1, null]], 5, 1],
      'the order the children were read in changed what the turn counted',
    );
  }
});

test('one child that both counted and mentioned a path keeps the floor on its own row', () => {
  // Child edits and whole-file writes retain measured lines and their partial-coverage cause, within one turn or across separate turns.

  const counted = { path: 'c:/repo/src/both.ts', added: 5, removed: 1, isNew: false, edits: [] };
  const mentioned = {
    path: 'c:/repo/src/both.ts',
    added: 0,
    removed: 0,
    isNew: false,
    edits: [],
    countsUnknown: true as const,
    unknownReason: 'write' as const,
  };
  for (const turns of [
    [{ files: [{ ...counted, countsUnknown: true as const, unknownReason: 'write' as const }], commits: [] }],
    [
      { files: [counted], commits: [] },
      { files: [mentioned], commits: [] },
    ],
  ]) {
    const artifacts = reduceChildArtifacts(
      { turns },
      {
        revision: 'child-r7',
        complete: true,
        pathKey: normalizeFsPath,
        sameCommit: sameCommitSha,
      },
    );
    const card = toCard(turn({ agents: [agent({ artifacts })] }), false, NOW);
    // The child file row retains its measured lines.

    assert.deepEqual(
      card.files.map((file) => [file.added, file.removed, file.countsUnknown ?? null]),
      [[5, 1, null]],
    );
    // Partial line counts remain included in turn totals.
    assert.deepEqual([card.added, card.removed], [5, 1]);
    const figure = card.agents[0].figures.find((entry) => entry.metric === 'files');
    assert.deepEqual([figure?.compactLabel, figure?.added, figure?.removed], ['1 file', 5, 1]);
    // The accessible figure name reports measured counts without the partial-coverage explanation.
    assert.equal(figure?.name, '1 file, 5 lines added, 1 removed');
    // Flat file detail omits the footer's coverage explanation.
    assert.deepEqual((figure?.detail ?? '').split('\n'), ['1 file, 5 lines added, 1 removed', 'c:/repo/src/both.ts']);
    // The footer identifies the whole-file write as the cause of partial line coverage.

    assert.deepEqual(figure?.record?.footer, ['1 file was written whole, so its line counts are partial.']);
  }
});

test("a child's written-whole row keeps its cause where the turn already holds the path", () => {
  // A shared parent path retains the child's counted lines and whole-file-write cause in the turn figure's footer.

  const artifacts = reduceChildArtifacts(
    {
      turns: [
        {
          files: [
            { path: 'c:/repo/src/app.ts', added: 3, removed: 0, isNew: false, edits: [] },
            {
              path: 'c:/repo/src/app.ts',
              added: 0,
              removed: 0,
              isNew: false,
              edits: [],
              countsUnknown: true,
              unknownReason: 'write',
            },
          ],
          commits: [],
        },
      ],
    },
    { revision: 'child-r8', complete: true, pathKey: normalizeFsPath, sameCommit: sameCommitSha },
  );
  const card = toCard(
    turn({
      files: [changed('c:/repo/src/app.ts', 2, 0)],
      agents: [agent({ description: 'Rewrite app', artifacts })],
    }),
    false,
    NOW,
  );
  const said = '1 file was written whole, so its line counts are partial.';
  assert.deepEqual(card.agents[0].figures.find((entry) => entry.metric === 'files')?.record?.footer, [said]);
  assert.deepEqual([card.added, card.removed], [5, 0]);
  assert.deepEqual(
    card.chips.find((chip) => chip.metric === 'files')?.detailList?.footer,
    [said],
    "the turn's record lost the cause the subagent's record gives for the same file",
  );
});

test("a child's files record names the card's own spelling of a path the child recorded another way", () => {
  // The child figure uses the card's path spelling so exact row selection still finds the shared file.

  const card = toCard(
    turn({
      files: [{ path: 'C:\\repo\\src\\A.ts', added: 2, removed: 0, isNew: false, edits: [] }],
      agents: [
        agent({
          artifacts: {
            files: [{ path: 'c:/repo/src/a.ts', added: 2, removed: 0, isNew: false }],
            commits: [],
            complete: true,
            revision: 'child-r3',
          },
        }),
      ],
    }),
    false,
    NOW,
  );
  const figure = card.agents[0].figures.find((entry) => entry.metric === 'files');
  assert.deepEqual(figure?.paths, [card.files[0].path]);
});

// Footer text for incomplete child evidence.

const CUT_SHORT = "This child session's record ended early, so this list holds only what Arc read.";

test('a completed subagent marks incomplete commit and file evidence without obscuring line counts', () => {
  const artifacts = {
    files: [
      { path: 'extension/src/a.ts', added: 10, removed: 2, isNew: false },
      { path: 'extension/src/b.ts', added: 6, removed: 2, isNew: false },
      { path: 'extension/src/c.ts', added: 2, removed: 0, isNew: false },
    ],
    commits: ['1234567', '89abcde'],
    complete: false,
    revision: 'child-r1',
  };
  const card = toCard(turn({ agents: [agent({ artifacts })] }), false, NOW);
  // Incomplete child figures show lower-bound wording and explain their coverage in the footer.

  assert.deepEqual(card.agents[0].figures, [
    {
      metric: 'commits',
      compactLabel: '2+ commits',
      name: 'At least 2 commits made',
      shas: ['1234567', '89abcde'],
      record: {
        heading: { label: 'At least 2 commits' },
        layout: 'commits',
        actions: true,
        entries: [],
        footer: [CUT_SHORT],
      },
      detail: ['At least 2 commits made', '1234567', '89abcde'].join('\n'),
    },
    {
      metric: 'files',
      compactLabel: '3+ files',
      name: 'At least 3 files, 18 lines added, 4 removed',
      added: 18,
      removed: 4,
      paths: ['extension/src/a.ts', 'extension/src/b.ts', 'extension/src/c.ts'],
      record: {
        heading: { label: 'At least 3 files, 18 lines added, 4 removed' },
        layout: 'files',
        actions: true,
        entries: [],
        footer: [CUT_SHORT],
      },
      detail: [
        'At least 3 files, 18 lines added, 4 removed',
        'extension/src/a.ts',
        'extension/src/b.ts',
        'extension/src/c.ts',
      ].join('\n'),
    },
  ]);
  // The incomplete-coverage sentence appears only in the footer.

  for (const figure of card.agents[0].figures) {
    const count = (text: string) => text.split(CUT_SHORT).length - 1;
    assert.equal(count(figure.detail ?? '') + count((figure.record?.footer ?? []).join('\n')), 1);
  }
});

test('an incomplete subagent runs the record-cut-short sentence once on its duration figure too', () => {
  const artifacts = {
    files: [],
    commits: [],
    complete: false,
    revision: 'child-r2',
    startedAt: NOW - 120_000,
    endedAt: NOW - 60_000,
  };
  const card = toCard(turn({ agents: [agent({ artifacts, durationMs: 60_000 })] }), false, NOW);
  const figure = card.agents[0].figures.find((entry) => entry.metric === 'duration');
  assert.ok(figure?.record, 'the duration figure drew no record for a child with a recorded span');
  // Duration detail also keeps the incomplete-coverage sentence in its footer alone.

  const count = (text: string) => text.split(CUT_SHORT).length - 1;
  assert.equal(count(figure?.detail ?? '') + count((figure?.record?.footer ?? []).join('\n')), 1);
});

test('every status a reader records draws its own state, and only a real failure draws failed', () => {
  // running, async_launched, and launched map to running. completed maps to done. failed and interrupted retain their names. Other terminal statuses become stopped.

  const statuses = [
    'running',
    'async_launched',
    'launched',
    'completed',
    'failed',
    'interrupted',
    'killed',
    'stopped',
    'shutdown',
  ];
  const card = toCard(
    turn({ finished: false, endedAt: NOW, agents: statuses.map((status) => agent({ model: null, status })) }),
    true,
    NOW,
  );
  assert.equal(card.status, 'running');
  assert.deepEqual(
    card.agents.map((held) => [held.state, held.stateWord]),
    [
      ['running', 'running'],
      ['running', 'running'],
      ['running', 'running'],
      ['done', ''],
      ['failed', 'failed'],
      ['interrupted', 'interrupted'],
      ['stopped', 'stopped'],
      ['stopped', 'stopped'],
      ['stopped', 'stopped'],
    ],
  );
  assert.deepEqual(card.chips.find((chip) => chip.metric === 'agents')?.detailList?.heading, {
    label: '9 subagents in this turn',
    value: '3 running',
    busyValue: true,
  });
});

// The agents heading includes carried running children. Its footer counts children started before this turn, independent of their launching turns.

test('the agents popover heading counts every subagent its running figure counts', () => {
  const finished = turn({
    finished: true,
    endedAt: NOW - 60_000,
    agents: [agent({ id: 'own-1', status: 'completed' })],
  });
  const popover = (children: string[], held = finished) =>
    toCard(held, true, NOW, [], null, false, new Set(children)).chips.find((chip) => chip.metric === 'agents')
      ?.detailList;
  const read = (list: ReturnType<typeof popover>) => ({ heading: list?.heading, footer: list?.footer });
  assert.deepEqual(
    read(popover([])),
    { heading: { label: '1 subagent in this turn' }, footer: undefined },
    'a card with no carried subagent lost its own wording',
  );
  const resumed = toCard(finished, true, NOW, [], null, false, new Set(['own-1']));
  assert.deepEqual(
    {
      row: [resumed.agents[0].state, resumed.agents[0].stateWord],
      heading: resumed.chips.find((chip) => chip.metric === 'agents')?.detailList?.heading,
      footer: resumed.chips.find((chip) => chip.metric === 'agents')?.detailList?.footer,
    },
    {
      row: ['running', 'running'],
      heading: { label: '1 subagent in this turn', value: '1 running', busyValue: true },
      footer: undefined,
    },
    'a resumed completed row was duplicated as a carried child instead of becoming live',
  );
  assert.deepEqual(read(popover(['carried-1'])), {
    heading: { label: '2 subagents', value: '1 running', busyValue: true },
    footer: ['1 subagent started before this turn'],
  });
  assert.deepEqual(read(popover(['carried-1', 'carried-2'])), {
    heading: { label: '3 subagents', value: '2 running', busyValue: true },
    footer: ['2 subagents started before this turn'],
  });
  // Without launches in this turn, the agents heading names the carried children directly.

  assert.deepEqual(read(popover(['carried-1', 'carried-2'], turn({ finished: true, endedAt: NOW - 60_000 }))), {
    heading: { label: '2 subagents started before this turn', value: '2 running', busyValue: true },
    footer: undefined,
  });
});

test('an open subagent counts up only while its own turn runs', () => {
  const launched = NOW - 3 * 24 * 60 * 60_000;
  const record = {
    endedAt: launched + 5_000,
    steps: [step({ name: 'spawn_agent', id: 'spawn-1', at: launched, status: 'done' })],
    stepCount: 1,
    agents: [agent({ toolUseId: 'spawn-1', status: 'launched' })],
  };
  const drawn = (over: Partial<Turn>, isLatest = true) => {
    const card = toCard(turn({ ...record, ...over }), isLatest, NOW);
    const heading = card.chips.find((chip) => chip.metric === 'agents')?.detailList?.heading;
    return [
      card.status,
      card.agents[0].state,
      card.agents[0].stateWord,
      card.agents[0].since,
      heading?.value,
      heading?.busyValue ?? false,
    ];
  };
  // A child of a running turn counts up from its launch, in the busy tone.
  assert.deepEqual(drawn({ finished: false, endedAt: NOW - 1_000 }), [
    'running',
    'running',
    'running',
    launched,
    '1 running',
    true,
  ]);
  // Outside a running parent turn, an unfinished child reports no recorded ending and carries no live clock or running count.

  const open = ['open', 'no ending recorded', null, undefined, false];
  assert.deepEqual(drawn({ finished: true }), ['done', ...open]);
  assert.deepEqual(drawn({ finished: true }, false), ['done', ...open]);
  assert.deepEqual(drawn({ finished: true, processEndedAt: launched + 10_000 }), ['done', ...open]);
  assert.deepEqual(drawn({ finished: false }), ['stopped', ...open]);
  assert.deepEqual(drawn({ finished: false, error: 'API error' }), ['failed', ...open]);
  assert.deepEqual(drawn({ finished: false, interrupted: true }), ['interrupted', ...open]);
});

test('a completed subagent detail puts its recorded effort before its usage', () => {
  const card = toCard(
    turn({
      agents: [
        agent({
          model: 'gpt-5.6-sol',
          effort: 'high',
          spend: [
            {
              model: 'gpt-5.6-sol',
              usage: {
                requests: 69,
                input: 8_400_000,
                cacheWrite1h: 0,
                cacheWrite5m: 0,
                cacheRead: 0,
                output: 17_000,
                thinking: 0,
              },
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(card.chips.find((chip) => chip.metric === 'agents')?.detailList, {
    layout: 'agents',
    actions: true,
    heading: { label: '1 subagent in this turn' },
    entries: [
      {
        label: 'Audit the parser',
        lines: ['GPT-5.6-Sol high \u00b7 69 requests \u00b7 8.4M in \u00b7 17k out'],
      },
    ],
  });
});

test('a subagent status is not repeated inside its detail, and a finished one names no state', () => {
  const running = toCard(
    turn({ finished: false, endedAt: NOW, agents: [agent({ model: null, status: 'running' })] }),
    true,
    NOW,
  );
  const completed = toCard(turn({ agents: [agent({ model: null, status: 'completed' })] }), true, NOW);
  const failed = toCard(turn({ agents: [agent({ model: null, status: 'failed' })] }), true, NOW);
  assert.deepEqual(
    [running, completed, failed].map((held) => [
      held.agents[0].figures,
      held.agents[0].state,
      held.agents[0].stateWord,
    ]),
    [
      [[], 'running', 'running'],
      [[], 'done', ''],
      [[], 'failed', 'failed'],
    ],
  );
  // The chip's text and the popover entries drawn without the record rows name no state either.
  const chip = completed.chips.find((held) => held.metric === 'agents');
  assert.deepEqual(
    [chip?.detail, chip?.detailList?.entries],
    ['Audit the parser', [{ label: 'Audit the parser', lines: [] }]],
  );
  const failedChip = failed.chips.find((held) => held.metric === 'agents');
  assert.deepEqual(
    [failedChip?.detail, failedChip?.detailList?.entries],
    ['Audit the parser\n  failed', [{ label: 'Audit the parser', lines: ['failed'] }]],
  );
});

// Child usage fixture with only input tokens populated.

const ran = (model: string | null, input: number) => ({
  model,
  usage: { input, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
});

test('a subagent whose call named no model takes it from what the child billed', () => {
  const card = toCard(
    turn({
      agents: [
        agent({
          model: null,
          spend: [ran('claude-opus-5', 66_000)],
        }),
      ],
    }),
    true,
    NOW,
  );
  assert.equal(card.agents[0].model, 'Opus 5');
});

test('a subagent that changed model names the one it spent most under', () => {
  const card = toCard(
    turn({
      agents: [
        agent({
          model: null,
          spend: [ran('claude-haiku-4-5', 10_000), ran('claude-opus-5', 90_000)],
        }),
      ],
    }),
    true,
    NOW,
  );
  assert.equal(card.agents[0].model, 'Opus 5');
});

test('a subagent row names the model the child ran, not the alias on the call or a nested model', () => {
  // The spend includes a nested subagent that read more under haiku than the child did under opus.
  const launched = turn({
    steps: [step({ name: 'Agent', id: 'agent-1', detail: 'Audit the parser' })],
    stepCount: 1,
    agents: [
      agent({
        toolUseId: 'agent-1',
        model: 'opus',
        ownModel: 'claude-opus-5-5',
        effort: 'high',
        spend: [ran('claude-opus-5-5', 30_000), ran('claude-haiku-4-5', 60_000)],
      }),
    ],
  });
  const card = toCard(launched, true, NOW);
  assert.equal(card.agents[0].model, 'Opus 5.5');
  assert.equal(logOf(launched).rows[0].figure, 'Opus 5.5 high');
  assert.equal(card.chips.find((chip) => chip.metric === 'agents')?.detail.split('\n')[1], '  Opus 5.5 high · 90k in');
  // A child with no recorded spend keeps the model named on the call.
  const unpriced = toCard(turn({ agents: [agent({ model: 'opus', spend: [] })] }), true, NOW);
  assert.equal(unpriced.agents[0].model, 'opus');
});

test('billed usage that names no model never outweighs usage that does', () => {
  const card = toCard(
    turn({
      agents: [
        agent({
          model: null,
          spend: [ran(null, 90_000), ran('claude-opus-5', 10_000)],
        }),
      ],
    }),
    true,
    NOW,
  );
  assert.equal(card.agents[0].model, 'Opus 5');
});

test('a launch row reads the model the same way the card does', () => {
  const rows = logOf(
    turn({
      steps: [step({ name: 'Agent', id: 'agent-1', detail: 'Audit the parser' })],
      stepCount: 1,
      agents: [
        agent({
          toolUseId: 'agent-1',
          model: null,
          spend: [ran('claude-opus-5', 66_000)],
        }),
      ],
    }),
  ).rows;
  assert.equal(rows[0].figure, 'Opus 5');
});

test('a running turn counts from its start to now, a finished one to its last activity', () => {
  const running = toCard(turn({ finished: false, endedAt: NOW - 60_000 }), true, NOW);
  assert.equal(running.live, true);
  assert.equal(running.duration, '5h 28m'); // 2:32 PM to the 8:00 PM "now"
  const done = toCard(turn(), false, NOW);
  assert.equal(done.live, false);
  assert.equal(done.duration, '12m');
});

test('the card key is stable for one turn and distinct between sessions', () => {
  const a = toCard(turn(), false, NOW);
  const b = toCard(turn({ sessionId: 'other' }), false, NOW);
  assert.equal(a.key, toCard(turn(), false, NOW).key);
  assert.notEqual(a.key, b.key);
});

test('the token detail reconciles output, thinking, input and cache volume', () => {
  const t = turn({
    usage: {
      requests: 1,
      input: 3000,
      cacheWrite1h: 10_000,
      cacheWrite5m: 20_000,
      cacheWrite30m: 30_000,
      cacheRead: 60_000,
      output: 1440,
      thinking: 1037,
    },
  });
  assert.deepEqual(tokenLines(t), [
    'Input: 123k tokens',
    'Output: 1,440 tokens',
    '  Thinking: 1,037 tokens (72% of output), included in output',
    'Model requests: 1',
    '',
    'Input breakdown',
    '  Cached input reads: 60k tokens (49% of input)',
    '  Uncached input: 3,000 tokens',
    '  1-hour cache writes: 10k tokens',
    '  5-minute cache writes: 20k tokens',
    '  30-minute cache writes: 30k tokens',
  ]);
});

test('turn token detail keeps advisor billing and executor cache percentages and averages', () => {
  const file = path.join(tempDir('advisor-token-detail-'), 'session.jsonl');
  fs.writeFileSync(
    file,
    [advisorProbeRecords()[0], ...advisorResponseRecords(), ...advisorResponseRecords({ id: 'second', at: 30 })]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const subject = readSession(file, 'advisor-probe').turns[0];
  assert.equal(subject.usage.requests, 4);
  assert.equal(subject.usage.input, 89_622);
  assert.equal(subject.usage.output, 1_066);
  const detail = tokenLines(subject).join('\n');
  assert.match(detail, /Model requests: 4/);
  assert.match(detail, /Cached input reads: .*\(50% of input\)/);
  assert.ok(detail.includes(`Average input per request: ${formatTokens(86_702)} tokens`));
  assert.ok(detail.includes(`Input: ${formatTokens(263_018)} tokens`));
});

test('per-pass pricing corrects turn cost and executor input facts without an advisor entry', () => {
  const file = path.join(tempDir('pass-cost-'), 'session.jsonl');
  fs.writeFileSync(
    file,
    [advisorProbeRecords()[0], ...advisorResponseRecords({ iterations: PER_PASS_ITERATIONS, thinking: 152 })]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const subject = readSession(file, 'advisor-probe').turns[0];
  assert.ok(Math.abs(turnCost(subject).dollars! - 0.153730325) < 1e-12);
  assert.ok(Math.abs(pricing.estimateCost(subject.usageParts![0].usage, subject.model)! - 0.013920325) < 1e-12);
  assert.equal(averageContextPerRequest(subject.usageParts![0].usage), 131617);
  const detail = costDetail(subject).join('\n');
  assert.match(detail, /50% cached · 1 request · 132k avg input/);
  assert.doesNotMatch(detail, /advisor/i);
  assert.equal(subject.usage.requests, 2);
  assert.equal(subject.usage.cacheRead, 65580);
});

test('per-pass pricing keeps both threshold bands on a turn without an advisor', () => {
  const file = path.join(tempDir('pass-bands-'), 'session.jsonl');
  fs.writeFileSync(
    file,
    [advisorProbeRecords()[0], ...advisorResponseRecords({ iterations: MIXED_PASS_ITERATIONS, thinking: 3 })]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const subject = readSession(file, 'advisor-probe').turns[0];
  assert.ok(Math.abs(turnCost(subject).dollars! - 0.0600315) < 1e-12);
  assert.equal(subject.usage.requests, 1);
  assert.equal(subject.usageParts?.[0].contextBand, null);
  assert.deepEqual([subject.usage.byContextBand?.short?.requests, subject.usage.byContextBand?.long?.requests], [0, 1]);
  assert.equal(subject.usage.byContextBand?.long?.thinking, 3);
});

test('per-pass pricing uses only the final answer for the next-turn starting price', () => {
  const file = path.join(tempDir('pass-next-'), 'session.jsonl');
  const iterations = [
    advisorIteration({ input_tokens: 99800, output_tokens: 150 }),
    advisorIteration({ cache_read_input_tokens: 99980, output_tokens: 10 }),
  ];
  fs.writeFileSync(
    file,
    [advisorProbeRecords()[0], ...advisorResponseRecords({ iterations })]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const subject = readSession(file, 'advisor-probe').turns[0];
  const basis = nextTurnBasisOf(subject, null)!;
  assert.equal(basis.tokens, 99980);
  assert.equal(basis.outputTokens, 10);
  assert.equal(subject.contextRequest?.readBack, true);
  const price = pricing.nextTurnFloor({
    contextTokens: basis.tokens,
    freshTokens: basis.outputTokens,
    model: basis.model,
    tier: '5m',
  })!;
  assert.ok(Math.abs(price.cold - 0.01249875) < 1e-12);
  fs.appendFileSync(
    file,
    advisorResponseRecords({
      id: 'cold-final',
      at: 30,
      iterations: [advisorIteration({ cache_read_input_tokens: 4500 }), advisorIteration({ input_tokens: 99990 })],
    })
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  assert.equal(readSession(file, 'advisor-probe').turns[0].contextRequest?.readBack, false);
});

test('token and cost details keep shared usage labels in one relative order', () => {
  const t = turn({
    agent: 'codex',
    model: 'gpt-5.6-sol',
    provider: 'openai',
    usage: {
      requests: 1,
      input: 200,
      cacheWrite1h: 40_000,
      cacheWrite5m: 8000,
      cacheWrite30m: 5000,
      cacheRead: 100_000,
      output: 10_000,
      thinking: 0,
    },
  });
  const labelOf = (line: string) => line.trim().split(':', 1)[0];
  const costLabels = costDetail(t)
    .filter((line) => /^ {2}\S/.test(line))
    .map(labelOf);
  const tokenLabels = tokenLines(t).map(labelOf);

  assert.equal(costLabels.length, 6, 'the all-category turn did not print every cost category');
  assert.deepEqual(
    tokenLabels.filter((label) => costLabels.includes(label)),
    costLabels,
  );
});

test('the token detail keeps request counts when no input volume was recorded', () => {
  const usage = { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 500, thinking: 0 };
  assert.deepEqual(tokenLines(turn({ usage: { ...usage, requests: 1 } })), ['Output: 500 tokens', 'Model requests: 1']);
  assert.deepEqual(tokenLines(turn({ usage: { ...usage, requests: 2 } })), ['Output: 500 tokens', 'Model requests: 2']);
});

test('a turn explains its priced cached input reads once', () => {
  const card = toCard(
    turn({
      usage: { requests: 1, input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 1_000_000, output: 0, thinking: 0 },
    }),
    false,
    NOW,
  );
  const cost = card.chips[0];
  assert.equal(cost.label, '$0.50');
  assert.match(cost.detail, /Cached input reads: \$0\.50/);
  assert.equal(cost.detail.split(CACHED_INPUT_READ_EXPLANATION).length - 1, 1);
  assert.match(cost.detail, /Estimated from API list prices\. Your actual charge can differ/);
  assert.equal(
    card.chips.some((chip) => chip.label.endsWith(' reread')),
    false,
    'the reread amount is still presented as a second cost',
  );
  assert.doesNotMatch(
    costDetail(turn()).join('\n'),
    new RegExp(CACHED_INPUT_READ_EXPLANATION),
    'a turn with no priced cached input category gets no cache explanation',
  );
});

test('a cached-read cost shows its cache share and request scale on one line', () => {
  const card = toCard(
    turn({
      usage: {
        requests: 206,
        input: 0,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheRead: 100_528_000,
        output: 0,
        thinking: 0,
      },
    }),
    false,
    NOW,
  );
  const entry = card.chips[0].detailList!.entries[0];
  // Request scale carries the request count and average input rounded to whole tokens.

  assert.deepEqual(entry.lines, [
    {
      text: 'Cached input reads: $50',
      cost: true,
      cacheHit: { percent: 100, warning: false, requestScale: [206, 488_000] },
    },
  ]);
  assert.match(card.chips[0].detail, /Cached input reads: \$50 \(100% cached · 206 requests · 488k avg input\)/);
});

test('aggregate and exact turn cost detail keep the same cached-read facts', () => {
  const usage = {
    requests: 11,
    input: 132_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 2_068_000,
    output: 0,
    thinking: 0,
  };
  const usagePart = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const turnChip = toCard(turn({ model: 'claude-opus-5', usage, usageParts: [usagePart] }), false, NOW).chips.find(
    (chip) => chip.metric === 'cost',
  )!;
  const aggregateTurnChip = toCard(turn({ model: 'claude-opus-5', usage }), false, NOW).chips.find(
    (chip) => chip.metric === 'cost',
  )!;
  const sessionChip = sessionCostStats([{ agent: 'claude', role: 'main', ...usagePart }])[0];
  const cachedRead = (chip: typeof turnChip) =>
    chip.detailList!.entries[0].lines!.find(
      (line) => typeof line === 'object' && 'text' in line && line.text.startsWith('Cached input reads:'),
    );

  assert.deepEqual(cachedRead(turnChip), cachedRead(aggregateTurnChip));
  assert.deepEqual(cachedRead(turnChip), cachedRead(sessionChip));
  assert.deepEqual(cachedRead(turnChip), {
    text: 'Cached input reads: $1.03',
    cost: true,
    cacheHit: { percent: 94, warning: false, requestScale: [11, 200_000] },
  });

  const zeroReadUsage = { ...usage, input: 2_200_000, cacheRead: 0 };
  const zeroReadPart = { ...usagePart, usage: zeroReadUsage };
  const zeroReadTurnChip = toCard(
    turn({ model: 'claude-opus-5', usage: zeroReadUsage, usageParts: [zeroReadPart] }),
    false,
    NOW,
  ).chips.find((chip) => chip.metric === 'cost')!;
  const zeroReadAggregateChip = toCard(turn({ model: 'claude-opus-5', usage: zeroReadUsage }), false, NOW).chips.find(
    (chip) => chip.metric === 'cost',
  )!;
  const zeroReadSessionChip = sessionCostStats([{ agent: 'claude', role: 'main', ...zeroReadPart }])[0];
  assert.deepEqual(cachedRead(zeroReadTurnChip), cachedRead(zeroReadAggregateChip));
  assert.deepEqual(cachedRead(zeroReadTurnChip), cachedRead(zeroReadSessionChip));
  assert.deepEqual(cachedRead(zeroReadTurnChip), {
    text: 'Cached input reads: $0',
    cost: true,
    cacheHit: { percent: 0, warning: true, requestScale: [11, 200_000] },
  });
});

test('a Bedrock Codex turn shows recorded usage and its list-price estimate', () => {
  const card = toCard(
    turn({
      agent: 'codex',
      model: 'openai.gpt-5.6-sol',
      provider: 'amazon-bedrock',
      outputRate: { output: 807, milliseconds: 10_000 },
      usage: {
        requests: 1,
        input: 292,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 20562,
        cacheRead: 35714,
        output: 807,
        thinking: 190,
      },
    }),
    false,
    NOW,
  );
  assert.equal(costChip(card), '$0.15');
  const cost = card.chips.find((chip) => chip.label === '$0.15')!;
  assert.match(cost.detail, /30-minute cache writes: \$0\.11/);
  assert.match(cost.detail, /Estimated from API list prices\. Your actual charge can differ/);
  const token = card.chips.find((chip) => chip.metric === 'rate')!;
  assert.equal(token.label, '81 tok/s');
  assert.match(token.detail, /30-minute cache writes: 21k tokens/);
  assert.match(token.detail, /Uncached input: 292 tokens/);
});

test('a single legacy Bedrock request can recover its context band from token volume', () => {
  const card = toCard(
    turn({
      agent: 'codex',
      model: 'openai.gpt-5.6-sol',
      provider: 'amazon-bedrock',
      contextWindow: 1_000_000,
      usage: {
        requests: 1,
        input: 300_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 0,
        cacheRead: 0,
        output: 1000,
        thinking: 0,
      },
    }),
    false,
    NOW,
  );
  assert.equal(costChip(card), '$2.67');
  assert.equal(
    card.chips.some((chip) => chip.metric === 'tokens'),
    false,
  );
});

test('a direct OpenAI turn prices mixed request bands together', () => {
  const card = toCard(
    turn({
      agent: 'codex',
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      usage: {
        requests: 2,
        input: 400_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 0,
        cacheRead: 0,
        output: 30_000,
        thinking: 0,
        byContextBand: {
          short: {
            requests: 1,
            input: 100_000,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheWrite30m: 0,
            cacheRead: 0,
            output: 10_000,
            thinking: 0,
          },
          long: {
            requests: 1,
            input: 300_000,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheWrite30m: 0,
            cacheRead: 0,
            output: 20_000,
            thinking: 0,
          },
        },
      },
    }),
    false,
    NOW,
  );
  assert.equal(costChip(card), '$4.70');
  assert.match(
    card.chips.find((chip) => chip.label === '$4.70')!.detail,
    /Estimated from API list prices\. Your actual charge can differ/,
  );
});

test('a direct OpenAI turn stays unpriced when it records a cache write with no published rate', () => {
  const card = toCard(
    turn({
      agent: 'codex',
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 258_400,
      usage: {
        requests: 1,
        input: 0,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 100_000,
        cacheRead: 0,
        output: 0,
        thinking: 0,
        byContextBand: {
          short: {
            requests: 1,
            input: 0,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheWrite30m: 100_000,
            cacheRead: 0,
            output: 0,
            thinking: 0,
          },
        },
      },
    }),
    false,
    NOW,
  );
  assert.equal(costChip(card), undefined);
  assert.ok(card.chips.some((chip) => chip.label.includes('100k in')));
});

test('a mixed-band cached reread keeps its long-context price in the cost detail', () => {
  const card = toCard(
    turn({
      agent: 'codex',
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      usage: {
        requests: 2,
        input: 0,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 0,
        cacheRead: 400_000,
        output: 0,
        thinking: 0,
        byContextBand: {
          short: {
            requests: 1,
            input: 0,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheWrite30m: 0,
            cacheRead: 100_000,
            output: 0,
            thinking: 0,
          },
          long: {
            requests: 1,
            input: 0,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheWrite30m: 0,
            cacheRead: 300_000,
            output: 0,
            thinking: 0,
          },
        },
      },
    }),
    false,
    NOW,
  );
  assert.equal(costChip(card), '$0.35');
  assert.match(card.chips.find((chip) => chip.label === '$0.35')!.detail, /Cached input reads: \$0\.35/);
});

// Cached-read cost detail includes request count and average input.

test('the cached-input-reads money line says how many requests bought the reads', () => {
  const many = costDetail(
    turn({
      usage: {
        requests: 206,
        input: 528_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheRead: 100_000_000,
        output: 0,
        thinking: 0,
      },
    }),
  ).join('\n');
  assert.match(
    many,
    /Cached input reads: \$[\d,.]+ \(99% cached · 206 requests · 488k avg input\)/,
    `the money list drops the scale behind the reads: ${many}`,
  );
  // Request scale belongs to the cached-read line, not uncached-input or output lines.

  assert.doesNotMatch(many, /Uncached input: [^\n]*requests/);
  // A single request retains its request count and average input.
  const one = costDetail(
    turn({
      usage: {
        requests: 1,
        input: 0,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheRead: 3_000_000,
        output: 0,
        thinking: 0,
      },
    }),
  ).join('\n');
  assert.match(
    one,
    /Cached input reads: \$1\.50 \(100% cached · 1 request · 3M avg input\)$/m,
    `a single request loses its scale: ${one}`,
  );
});

// High cache share retains request-scale detail independently of the priced total.

test('the cached-read line keeps request scale when the cache share is high', () => {
  const usage = {
    requests: 200,
    input: 1_000_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 99_000_000,
    output: 400_000,
    thinking: 0,
  };
  const part = {
    agent: 'claude',
    role: 'main' as const,
    model: 'claude-opus-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const priced = sessionCostStats([part])[0];
  assert.match(
    priced.detail,
    /Cached input reads: \$50 \(99% cached · 200 requests · 500k avg input\)/,
    `a 99% cached session loses its request scale: ${priced.detail}`,
  );
  // High cached-input share adds no cost warning.
  assert.equal(priced.warnings, undefined);

  // An inexact request count omits average input.
  const counted = sessionCostStats([{ ...part, requestCountExact: false }])[0];
  assert.equal(counted.label, priced.label);
  assert.equal(counted.incompleteTexts, undefined);
  const linked = {
    ...part,
    role: 'delegated' as const,
    linkedInvocationId: 'printed',
    requestCountExact: false as const,
  };
  assert.equal(sessionCostProjection([linked]).total.partial, false);
  assert.doesNotMatch(
    counted.detail,
    /avg input/,
    `an estimated request count still reports an exact scale: ${counted.detail}`,
  );

  // An incomplete usage scope omits average input.
  const open = sessionCostStats([{ ...part, incomplete: true }])[0];
  assert.doesNotMatch(open.detail, /avg input/);

  // An unpriced part retains recorded request scale alongside priced cached-read detail.
  const unpriced = sessionCostStats([
    part,
    {
      ...part,
      model: 'a-model-with-no-published-price',
      usage: { ...usage, requests: 4, cacheRead: 1_000_000 },
    },
  ])[0];
  assert.match(unpriced.detail, /Cached input reads:/, `the priced part lost its cached-read line: ${unpriced.detail}`);
  assert.match(unpriced.detail, /204 requests · 500k avg input/);
});

// Running turns and children retain request scale for their recorded usage.
test('a running turn and child keep recorded request scale', () => {
  const usage = {
    requests: 8,
    input: 0,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 4_000_000,
    output: 0,
    thinking: 0,
  };
  const usagePart = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const priced = (over: Partial<Turn>) =>
    costDetail(turn({ model: 'claude-opus-5', usage, usageParts: [usagePart], ...over })).join('\n');

  assert.match(priced({}), /8 requests · 500k avg input/);
  assert.match(priced({ finished: false }), /8 requests · 500k avg input/);

  // Child run state leaves its recorded request scale available.
  const withChild = (status: string) =>
    costDetail(
      turn({
        model: 'claude-opus-5',
        usage,
        usageParts: [usagePart],
        agents: [
          agent({
            status,
            spendFound: true,
            spend: [{ model: 'claude-opus-5', provider: null, usage, usageParts: [usagePart] }],
          }),
        ],
      }),
    ).join('\n');
  assert.equal((withChild('completed').match(/8 requests · 500k avg input/g) ?? []).length, 2);
  assert.equal((withChild('running').match(/8 requests · 500k avg input/g) ?? []).length, 2);
});

// A cost record permits at most two full-usage pricing calls per main or child part. Reference-based counts require at least one call. Per-category pricing uses separate usage objects and is excluded.

const PRICINGS_PER_COST_RECORD = { mainOnly: 2, childPart: 2 };

test('building one cost record prices a usage no more times than the bound allows', () => {
  const usage = {
    requests: 6,
    input: 40_000,
    cacheWrite1h: 0,
    cacheWrite5m: 9_000,
    cacheWrite30m: 0,
    cacheRead: 300_000,
    output: 8_000,
    thinking: 2_000,
  };
  const childUsage = {
    requests: 12,
    input: 40_000,
    cacheWrite1h: 0,
    cacheWrite5m: 9_000,
    cacheWrite30m: 0,
    cacheRead: 300_000,
    output: 8_000,
    thinking: 2_000,
  };
  const spy = vi.spyOn(pricing, 'estimateCost');
  const pricingsOf = (counted: object): number =>
    spy.mock.calls.filter(([calledUsage]) => calledUsage === counted).length;

  spy.mockClear();
  costDetail(turn({ model: 'claude-opus-5', usage }));
  const mainOnly = pricingsOf(usage);

  spy.mockClear();
  costDetail(
    turn({
      model: 'claude-opus-5',
      usage,
      agents: [agent({ spendFound: true, spend: [{ model: 'claude-opus-5', usage: childUsage }] })],
    }),
  );
  const childPart = pricingsOf(childUsage);
  spy.mockRestore();

  assert.ok(
    mainOnly >= 1 &&
      mainOnly <= PRICINGS_PER_COST_RECORD.mainOnly &&
      childPart >= 1 &&
      childPart <= PRICINGS_PER_COST_RECORD.childPart,
    `one cost record priced a usage outside the bound: a turn with no subagent priced ` +
      `its own usage ${mainOnly} times against a bound of 1 to ${PRICINGS_PER_COST_RECORD.mainOnly}, and a ` +
      `subagent's spend part priced its own usage ${childPart} times against a bound of 1 to ` +
      `${PRICINGS_PER_COST_RECORD.childPart}`,
  );
});

// A Codex session with one main part, its waits and two tool kinds, at the short context band.
// The main part takes one quote for its total and one for each of its three priced categories.
// Those are output, cached input reads and uncached input. Thinking has no category of its own.
// The waits take one quote. Each tool kind takes one. Neither prices its categories.
const PRICINGS_PER_CODEX_PROJECTION = 1 + 3 + 1 + 2;

// A Codex session with one main part and one tool kind, with no context band on the part. The
// part's usage and the tool kind's usage each hold a short and a long band. The count counts calls
// to `estimateCost`, and one call prices both bands of a usage. So the main part takes one call
// for its total and one for each of its three priced categories. The tool kind is priced band by
// band, so it takes one call for each of its two bands, and prices no category.
const PRICINGS_PER_BANDED_TOOL_PROJECTION = 1 + 3 + 2;

// The same session with its cost form built on read. The tool kind's two calls wait for that
// read. The main part's call for its total and its three category calls remain.
const PRICINGS_PER_BANDED_TOOL_PROJECTION_ON_READ = 1 + 3;

// The numbers the built cost form of that session formats with `toLocaleString`, and a form built
// on read does not. Its three Usage rows each format a token count. The Main agent title formats
// the request total. The Main agent facts format the request count, the cached and the input
// token counts, and the average input per request. Its two Tools rows, File read and No tool
// result, each format a request count.
const NUMBER_TEXTS_PER_BANDED_TOOL_FORM = 3 + 1 + 4 + 2;

// A fixed estimate for the count checks, so the counts hold at any list rate. Each usage costs one
// dollar plus 5 dollars per million cache-write tokens.
const fixedEstimate = (usage: Turn['usage']): number =>
  1 + (5 * (usage.cacheWrite1h + usage.cacheWrite5m + (usage.cacheWrite30m ?? 0))) / 1_000_000;

// With a quote time, the warnings and the per-scope layout read the prices of the projection's own pass.
test('a session cost projection prices each part once', () => {
  const toolKinds = (scale: number) => ({
    requests: 4 * scale,
    kinds: {
      'file read': {
        requests: 3 * scale,
        usage: tokenUsage({ requests: 3 * scale, input: 30_000 * scale, cacheRead: 600_000 * scale, output: 3_000 }),
      },
      search: {
        requests: scale,
        usage: tokenUsage({ requests: scale, input: 10_000, cacheRead: 200_000, output: 1_000 }),
      },
    },
  });
  const scope = (id: string, usage: Turn['usage']): SessionCostUsage => ({
    ...sonnetPart,
    role: 'delegated',
    scopeId: id,
    tools: toolKinds(1),
    usage,
  });
  const main: SessionCostUsage = {
    ...sonnetPart,
    tools: toolKinds(2),
    usage: tokenUsage({ requests: 20, input: 200_000, cacheRead: 4_000_000, output: 40_000 }),
  };
  // Six requests that write 20M of their 20.12M input tokens to the 5-minute cache. At the fixed
  // estimate that is $101, over the warning's $5 floor.
  const writeHeavy = scope(
    'heavy',
    tokenUsage({ requests: 6, input: 20_000, cacheWrite5m: 20_000_000, cacheRead: 100_000, output: 10_000 }),
  );
  const parts = [
    main,
    writeHeavy,
    scope('light', tokenUsage({ requests: 8, input: 40_000, cacheWrite5m: 50_000, cacheRead: 900_000, output: 9_000 })),
    scope('quiet', tokenUsage({ requests: 5, input: 30_000, cacheRead: 700_000, output: 6_000 })),
  ];
  const codex: SessionCostUsage = {
    agent: 'codex',
    role: 'main',
    model: 'gpt-6.1-sol',
    provider: 'openai',
    contextWindow: 272_000,
    contextBand: 'short',
    inferenceClass: null,
    serviceTier: null,
    tools: toolKinds(2),
    waits: {
      requests: 6,
      timedOut: 1,
      usage: tokenUsage({ requests: 6, input: 60_000, cacheRead: 900_000, output: 4_000 }),
    },
    usage: tokenUsage({ requests: 30, input: 300_000, cacheRead: 6_000_000, output: 60_000, thinking: 20_000 }),
  };
  // Usage that holds a short and a long band, with totals equal to the sums of the bands.
  const banded = (short: Turn['usage'], long: Turn['usage']): Turn['usage'] => ({
    ...tokenUsage({
      requests: (short.requests ?? 0) + (long.requests ?? 0),
      input: short.input + long.input,
      cacheRead: short.cacheRead + long.cacheRead,
      output: short.output + long.output,
    }),
    byContextBand: { short, long },
  });
  const bandedTool: SessionCostUsage = {
    agent: 'codex',
    role: 'main',
    model: 'gpt-5.5',
    provider: 'openai',
    contextWindow: 1_050_000,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    tools: {
      requests: 3,
      kinds: {
        'file read': {
          requests: 3,
          usage: banded(
            tokenUsage({ requests: 2, input: 40_000, cacheRead: 200_000, output: 2_000 }),
            tokenUsage({ requests: 1, input: 300_000, cacheRead: 100_000, output: 1_000 }),
          ),
        },
      },
    },
    usage: banded(
      tokenUsage({ requests: 4, input: 100_000, cacheRead: 400_000, output: 20_000 }),
      tokenUsage({ requests: 2, input: 600_000, cacheRead: 200_000, output: 10_000 }),
    ),
  };
  const quotedAt = Date.UTC(2026, 10, 15);
  // Each subagent entry shows the price of its own scope's one part, estimated apart from the projection.
  const ownValues = parts
    .filter((part) => part.role === 'delegated')
    .map((part) => formatCost(fixedEstimate(part.usage)));
  const spy = vi.spyOn(pricing, 'estimateCost').mockImplementation(fixedEstimate);
  const pricingsOf = () => parts.map((part) => spy.mock.calls.filter(([usage]) => usage === part.usage).length);
  try {
    const chip = sessionCostProjection(parts, false, { quotedAt }).stats[0];
    const counts = pricingsOf();
    // The per-scope layout runs only under a cache-write warning.
    assert.deepEqual(
      chip.warnings?.map((warning) => warning.scope),
      ['delegated'],
    );
    assert.deepEqual(
      chip.detailList?.entries.filter((entry) => entry.label.startsWith('Subagent ')).map((entry) => entry.value),
      ownValues,
      'each subagent entry shows the price of its own part',
    );
    assert.deepEqual(counts, [1, 1, 1, 1], `each part's usage reached estimateCost ${counts.join(', ')} times`);
    // The price of a part without a quote time can depend on the clock, so each site prices it again.
    // The total, the cache-write warning and the wait warning each price the main part. The total,
    // the cache-write warning and the per-scope layout each price each delegated part.
    spy.mockClear();
    sessionCostProjection(parts);
    const unquoted = pricingsOf();
    assert.deepEqual(
      unquoted,
      [3, 3, 3, 3],
      `without a quote time, each part's usage reached estimateCost ${unquoted.join(', ')} times`,
    );
    spy.mockClear();
    sessionCostProjection([codex], false, { quotedAt });
    assert.equal(spy.mock.calls.length, PRICINGS_PER_CODEX_PROJECTION);
    spy.mockClear();
    sessionCostProjection([bandedTool], false, { quotedAt });
    assert.equal(spy.mock.calls.length, PRICINGS_PER_BANDED_TOOL_PROJECTION);
    // A form built on read prices no tool kind until its read. The read projects the session once more.
    spy.mockClear();
    const onRead = sessionCostProjection([bandedTool], false, { quotedAt, costForm: 'onRead' }).stats[0];
    assert.equal(spy.mock.calls.length, PRICINGS_PER_BANDED_TOOL_PROJECTION_ON_READ);
    spy.mockClear();
    assert.deepEqual(
      onRead.detailList?.cost?.tabs.map((tab) => tab.name),
      ['Usage', 'Tools'],
    );
    assert.equal(spy.mock.calls.length, PRICINGS_PER_BANDED_TOOL_PROJECTION);
    // A form built on read formats no row until its read. The difference of the two counts leaves
    // out the text the chip shares with the form.
    const texts = vi.spyOn(Number.prototype, 'toLocaleString');
    try {
      sessionCostProjection([bandedTool], false, { quotedAt, costForm: 'built' });
      const built = texts.mock.calls.length;
      texts.mockClear();
      sessionCostProjection([bandedTool], false, { quotedAt, costForm: 'onRead' });
      assert.equal(
        built - texts.mock.calls.length,
        NUMBER_TEXTS_PER_BANDED_TOOL_FORM,
        'a form built on read formatted the text of its rows before the read',
      );
    } finally {
      texts.mockRestore();
    }
  } finally {
    spy.mockRestore();
  }
});

// A cost form built on read leaves every result of the projection equal, key order included.
test('a session cost form built on read equals the built form', () => {
  const quotedAt = Date.UTC(2026, 10, 15);
  const kinds = (scale: number): SessionCostUsage['tools'] => ({
    requests: 3 * scale,
    kinds: {
      'file read': {
        requests: 2 * scale,
        usage: tokenUsage({ requests: 2 * scale, input: 20_000 * scale, cacheRead: 400_000 * scale, output: 2_000 }),
      },
      search: {
        requests: scale,
        usage: tokenUsage({ requests: scale, input: 10_000, cacheRead: 100_000, output: 1_000 }),
      },
    },
  });
  const main = (over: Partial<SessionCostUsage> = {}): SessionCostUsage => ({
    ...sonnetPart,
    usage: tokenUsage({ requests: 8, input: 100_000, cacheRead: 2_000_000, output: 20_000 }),
    ...over,
  });
  const child = (scopeId: string | undefined, over: Partial<SessionCostUsage> = {}): SessionCostUsage => ({
    ...sonnetPart,
    role: 'delegated',
    ...(scopeId === undefined ? {} : { scopeId }),
    usage: tokenUsage({ requests: 5, input: 30_000, cacheRead: 600_000, output: 6_000 }),
    ...over,
  });
  // A main part with no category rows. Its recorded total takes no category breakdown.
  const recorded = (dollars: number, over: Partial<SessionCostUsage> = {}): SessionCostUsage => ({
    ...sonnetPart,
    recordedCost: dollars,
    costBasis: 'list',
    usage: tokenUsage({ requests: 2, input: 1_000, output: 100 }),
    ...over,
  });
  // Ten requests that read wait returns, most of the main agent's cost, as the wait warning needs.
  const waitUsage = tokenUsage({ requests: 10, input: 1_000_000, cacheRead: 10_000_000, output: 200_000 });
  const codex: SessionCostUsage = {
    agent: 'codex',
    role: 'main',
    model: 'gpt-6.1-sol',
    provider: 'openai',
    contextWindow: 272_000,
    contextBand: 'short',
    inferenceClass: null,
    serviceTier: null,
    tools: { requests: 16, kinds: { ...kinds(2)!.kinds, wait: { requests: 10, usage: waitUsage } } },
    waits: { requests: 10, timedOut: 2, usage: waitUsage },
    usage: tokenUsage({ requests: 12, input: 1_200_000, cacheRead: 12_000_000, output: 240_000 }),
  };
  type Projection = ReturnType<typeof sessionCostProjection>;
  const toolsTab = (projection: Projection) =>
    projection.stats[0].detailList?.cost?.tabs.some((tab) => tab.name === 'Tools') ?? false;
  const toolRows = (projection: Projection) =>
    projection.stats[0].detailList?.cost?.tabs.find((tab) => tab.name === 'Tools')?.parts[0].rows ?? [];
  // Fixed prices for the fixtures whose fact needs a price over a floor, so the fact holds at any
  // list rate. Each million tokens costs $1, and each million cached input reads costs 10 cents.
  const fixedPrice = (usage: Turn['usage']): number =>
    (usage.input + usage.cacheWrite1h + usage.cacheWrite5m + (usage.cacheWrite30m ?? 0) + usage.output) / 1_000_000 +
    usage.cacheRead / 10_000_000;
  const labels = modelLabels([[{ value: 'claude-sonnet-5', label: 'Sonnet Listed' }]]);
  const cases: {
    name: string;
    parts: SessionCostUsage[];
    coverage?: Parameters<typeof sessionCostProjection>[1];
    overheads?: Parameters<typeof sessionCostProjection>[2];
    captured?: Parameters<typeof sessionCostProjection>[3];
    // The fixture prices its parts and its cache expiries with `fixedPrice`.
    fixed?: true;
    // The fact the fixture holds, read from the built projection or from the one built on read.
    holds?: (built: Projection, onRead: Projection) => boolean | undefined;
  }[] = [
    {
      name: 'tools and delegated scopes',
      parts: [
        main({ tools: kinds(2) }),
        child('a', { tools: kinds(1) }),
        child('b', { tools: kinds(1) }),
        child(undefined),
      ],
      holds: (built) => toolsTab(built),
    },
    {
      name: 'a cache-write warning',
      // At the fixed price the 200M 5-minute cache writes cost $200, over the warning's $5 floor.
      fixed: true,
      parts: [
        main(),
        child('heavy', {
          usage: tokenUsage({
            requests: 6,
            input: 20_000,
            cacheWrite5m: 200_000_000,
            cacheRead: 100_000,
            output: 10_000,
          }),
        }),
      ],
      holds: (built) => built.stats[0].warnings?.some((warning) => warning.scope === 'delegated'),
    },
    {
      name: 'a wait warning',
      // At the fixed price the waits cost $2.20 of the main agent's $2.64. That is over the
      // warning's $1 floor and its 20% share.
      fixed: true,
      parts: [codex],
      holds: (built) => built.stats[0].warnings?.some((warning) => warning.scope === 'wait'),
    },
    {
      name: 'unavailable usage',
      parts: [main(), main({ model: 'mystery-model-1' })],
      holds: (built) => built.stats[0].detailList?.footer?.some((line) => line.includes('mystery-model-1')),
    },
    {
      name: 'incomplete coverage',
      parts: [main(), child('a', { tools: kinds(1) }), child('b')],
      coverage: { main: false, delegated: true, delegatedScopeIds: new Set(['b']) },
      holds: (built) => toolsTab(built),
    },
    { name: 'no tools', parts: [main()], holds: (built) => !toolsTab(built) },
    {
      name: 'tools without a kind under half a cent',
      parts: [
        recorded(0.004, { tools: { requests: 2, kinds: {} } }),
        child(undefined, { recordedCost: 1, costBasis: 'list' }),
      ],
      holds: (built) => !toolsTab(built),
    },
    {
      name: 'tools without a kind at half a cent',
      parts: [
        recorded(0.005, { tools: { requests: 2, kinds: {} } }),
        child(undefined, { recordedCost: 1, costBasis: 'list' }),
      ],
      holds: (built) => toolsTab(built),
    },
    {
      name: 'a request without a tool result under half a cent',
      parts: [
        recorded(0.004, {
          usage: tokenUsage({ requests: 3, input: 1_000, output: 100 }),
          tools: { requests: 2, kinds: {} },
        }),
        child(undefined, { recordedCost: 1, costBasis: 'list' }),
      ],
      holds: (built) => toolRows(built).some((row) => row.label === 'No tool result'),
    },
    {
      name: 'a tool kind under half a cent',
      parts: [
        recorded(0.004, {
          tools: {
            requests: 2,
            kinds: { search: { requests: 2, usage: tokenUsage({ requests: 2, input: 1_000, output: 100 }) } },
          },
        }),
        child(undefined, { recordedCost: 1, costBasis: 'list' }),
      ],
      holds: (built) => toolsTab(built),
    },
    {
      name: 'a cached input reads row at $0',
      parts: [main({ usage: tokenUsage({ requests: 3, input: 40_000, output: 4_000 }) })],
      holds: (built) =>
        built.stats[0].detailList?.cost?.tabs[0].parts[0].rows.some((row) => row.label === 'Cached input reads'),
    },
    {
      name: 'captured totals',
      parts: [main({ tools: kinds(2) }), child('a')],
      captured: {
        main: { dollars: 3, partial: false },
        delegated: { dollars: 1, partial: false },
        combined: { dollars: 4, partial: false },
      },
    },
    {
      name: 'model labels and a priced cache expiry',
      // At the fixed price the expiry resends 2M input tokens for $2.00, against $0.20 for a cache
      // read of them. The $1.80 it adds is over the warning's $1 floor.
      fixed: true,
      parts: [main()],
      overheads: { labels, expiry: sidedExpiry(2_000_000) },
      holds: (_built, onRead) => {
        const form = onRead.stats[0].detailList?.cost;
        return (
          form?.warnings.some((warning) => warning.title === CACHE_EXPIRY_COST_ADDED_HINT) &&
          form.sections[0].detail === 'Sonnet Listed'
        );
      },
    },
    {
      name: 'a session with no cost form',
      parts: [recorded(2)],
      holds: (built, onRead) =>
        !Object.hasOwn(built.stats[0].detailList!, 'cost') && !Object.hasOwn(onRead.stats[0].detailList!, 'cost'),
    },
  ];
  for (const { name, parts, coverage, overheads, captured, fixed, holds } of cases) {
    const prices = fixed
      ? [
          vi.spyOn(pricing, 'estimateCost').mockImplementation(fixedPrice),
          vi.spyOn(projectspend, 'publicProjectSpendPrice').mockImplementation((bucket) => ({
            dollars: fixedPrice(bucket.usage),
            source: 'fixed price',
            effectiveDate: null,
            estimated: true,
            provenance: 'public',
          })),
        ]
      : [];
    try {
      const built = sessionCostProjection(parts, coverage, { ...overheads, quotedAt, costForm: 'built' }, captured);
      const onRead = sessionCostProjection(parts, coverage, { ...overheads, quotedAt, costForm: 'onRead' }, captured);
      const chip = onRead.stats[0];
      assert.equal(chip.detail, built.stats[0].detail, `${name}: the detail text`);
      assert.equal(chip.name, built.stats[0].name, `${name}: the name`);
      const form = () => Object.getOwnPropertyDescriptor(chip.detailList, 'cost');
      const formed = 'cost' in built.stats[0].detailList!;
      assert.equal(typeof form()?.get, formed ? 'function' : 'undefined', `${name}: the form waits for its read`);
      assert.equal(JSON.stringify(onRead), JSON.stringify(built), `${name}: the projection`);
      if (formed) {
        assert.ok(form()?.enumerable && 'value' in form()!, `${name}: the read keeps the form`);
      }
      assert.ok(!holds || holds(built, onRead) === true, `${name}: the fixture holds what its name says`);
    } finally {
      for (const price of prices) price.mockRestore();
    }
  }
  // A list frozen before its first read keeps the form that the read builds.
  const frozenParts = [main({ tools: kinds(2) }), child('a')];
  const frozenBuilt = sessionCostProjection(frozenParts, false, { quotedAt, costForm: 'built' });
  const frozen = sessionCostProjection(frozenParts, false, { quotedAt, costForm: 'onRead' });
  Object.freeze(frozen.stats[0].detailList);
  assert.equal(JSON.stringify(frozen), JSON.stringify(frozenBuilt), 'a frozen list: the projection');
  const firstRead = frozen.stats[0].detailList?.cost;
  assert.ok(firstRead, 'a frozen list has no cost form');
  assert.ok(frozen.stats[0].detailList?.cost === firstRead, 'two reads of a frozen list returned two forms');
  // Without a quote time the projection builds the form at once.
  const unquoted = sessionCostProjection([main({ tools: kinds(2) })], false, { costForm: 'onRead' }).stats[0];
  assert.ok('value' in Object.getOwnPropertyDescriptor(unquoted.detailList, 'cost')!);
});

// Recorded Claude CLI totals retain request scale in child cost detail.
test('a recorded Claude CLI total keeps request scale on the turn card and in session detail', () => {
  const usage = {
    requests: 4,
    input: 0,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 1_000_000,
    output: 0,
    thinking: 0,
  };
  const card = costDetail(
    turn({
      agents: [
        agent({
          description: 'Audit the parser',
          model: 'claude-opus-5',
          spendFound: true,
          spend: [{ model: 'claude-opus-5', provider: null, usage, recordedCost: 2, costBasis: 'list' }],
        }),
      ],
    }),
  ).join('\n');
  assert.match(card, /Total recorded by Claude CLI at list price/);
  assert.match(card, /4 requests · 250k avg input/);
});

test('an ambiguous legacy aggregate leaves both its total and tier costs unavailable', () => {
  const lines = costDetail(
    turn({
      agent: 'codex',
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      usage: {
        requests: 2,
        input: 200_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 0,
        cacheRead: 200_000,
        output: 1_000,
        thinking: 0,
      },
    }),
  );
  assert.match(lines.join('\n'), /Estimated total: cost unavailable/);
  assert.doesNotMatch(lines.join('\n'), /Uncached input:|Cached input reads:|Output:/);
});

test('a turn labels model requests separately from tool calls in its usage details', () => {
  const usage = {
    requests: 206,
    input: 528_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 100_000_000,
    output: 0,
    thinking: 0,
  };
  assert.equal(
    averageContextPerRequest(usage),
    488_000,
    'the average omits one input-side tier or divides by something other than model requests',
  );
  const card = toCard(turn({ usage }), false, NOW);
  const detail = tokenLines(turn({ usage })).join('\n');
  assert.match(detail, /Input: 100\.5M tokens\nModel requests: 206/);
  assert.match(detail, /Average input per request: 488k tokens/);
  assert.match(
    card.chips[0].detail,
    /206 requests · 488k avg input/,
    'the cached-read scale does not distinguish model requests from tool calls',
  );
  assert.equal(
    card.chips.some((chip) => chip.label.includes('request') || chip.label.includes('avg ctx')),
    false,
    'request diagnostics still occupy their own chip',
  );
  assert.equal(
    averageContextPerRequest({ ...usage, requests: 0 }),
    null,
    'a turn with no counted request invents an average',
  );
});

test('what a subagent spent is reported beside the cost, never inside it', () => {
  // A combined child token total has no input/output breakdown or model-specific price.

  const t = turn({
    usage: { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 100_000, output: 5000, thinking: 0 },
    agents: [agent({ tokens: 176_721 }), agent({ tokens: null })],
  });
  assert.equal(agentTokensOf(t), 176_721, 'an agent still running contributes nothing yet');
  const card = toCard(t, false, NOW);
  assert.doesNotMatch(
    tokenLines(t).join('\n'),
    /subagent/,
    'subagent usage is repeated in the main agent token detail',
  );
  assert.match(costDetail(t).join('\n'), /Audit the parser: cost unavailable\n  177k tokens recorded/);
  assert.equal(costChip(card), '$0.17+', 'a partial dollar figure claims to cover the whole turn');
});

// A cost popover's flat entries, without the tabbed form the popover draws from them.
const flatForm = (list: StatDetailList | undefined): Omit<StatDetailList, 'cost'> | undefined => {
  if (!list) return list;
  const { cost: _cost, ...flat } = list;
  return flat;
};

test('the cost chip includes child transcripts and its hover breaks the total down by agent', () => {
  const t = turn({
    usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    agents: [
      agent({
        tokens: 70_000,
        spendFound: true,
        spend: [
          {
            model: 'claude-haiku-4-5',
            usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
          },
        ],
      }),
    ],
  });
  const card = toCard(t, false, NOW);
  assert.equal(costChip(card), '$6.00');
  const expectedDetail = [
    'Estimated total: $6.00',
    '',
    'Main agent · Opus 5: $5.00',
    '  Cached input reads: $0 (0% cached)',
    '  Uncached input: $5.00',
    'Audit the parser · Haiku 4.5: $1.00',
    '  Cached input reads: $0 (0% cached)',
    '  Uncached input: $1.00',
    'Some usage does not record its speed setting.',
    'Estimated from API list prices. Your actual charge can differ.',
  ];
  assert.deepEqual(costDetail(t), expectedDetail);
  const cost = card.chips.find((chip) => chip.label.startsWith('$'));
  assert.deepEqual(flatForm(cost?.detailList), {
    heading: { label: 'Estimated total', value: '$6.00' },
    entries: [
      {
        label: 'Main agent · Opus 5',
        value: '$5.00',
        lines: costLines('Cached input reads: $0 (0% cached)', 'Uncached input: $5.00'),
      },
      {
        label: 'Audit the parser · Haiku 4.5',
        value: '$1.00',
        lines: costLines('Cached input reads: $0 (0% cached)', 'Uncached input: $1.00'),
      },
    ],
    notes: [
      'Some usage does not record its speed setting.',
      'Estimated from API list prices. Your actual charge can differ.',
    ],
  });
  assert.equal(cost?.headDetail, true);
  assert.match(cost!.name!, /Audit the parser .* Haiku 4\.5: \$1\.00/);
  assert.match(
    card.label,
    /Audit the parser .* Haiku 4\.5: \$1\.00/,
    'the existing roving card control does not announce the child breakdown',
  );
  assert.equal(agentTokensOf(t), 1_000_000, 'the child row kept the final-context count instead of its billed usage');
  assert.deepEqual(tokenLines(t), [
    'Main agent only',
    'Input: 1M tokens',
    '',
    'Input breakdown',
    '  Uncached input: 1M tokens',
  ]);
  const agents = card.chips.find((chip) => chip.label === '1 subagent');
  assert.deepEqual(flatForm(agents?.detailList), {
    layout: 'agents',
    actions: true,
    heading: { label: '1 subagent in this turn' },
    entries: [{ label: 'Audit the parser', lines: ['Haiku 4.5 · 1M in'] }],
  });
});

test('turn and compaction chips keep semantic identities while optional roles change', () => {
  const card = toCard(
    turn({
      contextTokens: 200_000,
      files: [changed('src/cost.ts', 3, 1)],
      usage: { input: 10_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 100, thinking: 0 },
      agents: [agent()],
      commits: [
        {
          sha: 'abc1234',
          subject: 'Record cost detail',
          files: 1,
          added: 1,
          removed: 0,
          at: NOW,
          place: null,
          dir: null,
        },
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    card.chips.map((chip) => chip.metric),
    ['cost', 'context', 'files', 'commits', 'agents'],
  );
  assert.deepEqual(
    toCompactionCard(compaction(), NOW).chips.map((chip) => chip.metric),
    ['cost'],
  );
});

test('a compaction cost figure names its model, the context sent and the summary written, and prices each part', () => {
  const cost = toCompactionCard(compaction(), NOW).chips.find((chip) => chip.metric === 'cost')!;
  const list = cost.detailList!;
  assert.deepEqual(list.entries, []);
  assert.deepEqual(
    list.cost?.sections.map((section) => [section.label, section.detail, section.value, section.facts]),
    [
      [
        'Compaction',
        'Opus 5',
        undefined,
        {
          parts: ['631k of context sent', '14k summary written'],
          title:
            '631,292 input tokens sent in the one request, 629,292 of them served from the cache. 14,172 summary tokens written.',
        },
      ],
    ],
  );
  // One row per usage category with a cost, largest first, and the output named for what it wrote.
  assert.deepEqual(
    list.cost?.tabs[0].parts[0].rows.map((row) => [row.label, row.percent, row.title.replace(/^[$][0-9.]+, /, '')]),
    [
      ['Summary written', '52%', "14,172 tokens, 52% of this compaction's cost"],
      [
        'Cached input reads',
        '46%',
        "629,292 tokens at the cache-read rate, 46% of this compaction's cost, 100% of input tokens served from the cache",
      ],
      ['Uncached input', '1%', "2,000 tokens, 1% of this compaction's cost"],
    ],
  );
  // The reader sees that a Claude compaction cost is modelled without opening the notes.
  assert.deepEqual(list.footer, ['Claude Code records no usage for a compaction, so this cost is an estimate.']);
  assert.equal(list.notes?.at(-1), 'Estimated from API list prices. Your actual charge can differ.');
  assert.match(list.notes?.[0] ?? '', /^Estimated as /, 'the estimate basis joins the notes');
  assert.equal(cost.detail.split('\n')[0], 'Compaction · Opus 5');
  assert.ok(cost.detail.endsWith([...list.footer!, ...list.notes!].join('\n')), cost.detail);
});

// The rows price each category with the inputs the figure uses, here a priority tier at twice the
// standard rate, so they add up to the figure within one cent.
test("a compaction's cost rows add up to its figure for an exact and an estimated compaction", () => {
  const usage = {
    requests: 1,
    input: 40_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 300_000,
    output: 30_000,
    thinking: 0,
  };
  const exact = { model: 'gpt-6-astra', provider: 'openai', usage };
  const estimated = {
    model: 'gpt-6-astra',
    contextBefore: 400_000,
    contextAfter: 30_000,
    previousRequest: { tokens: 400_000, at: null, lifetime: null },
  };
  const chipOf = (over: Partial<Compaction>) =>
    toCompactionCard(compaction(over), NOW).chips.find((chip) => chip.metric === 'cost');
  for (const [over, tiered] of [
    [exact, { ...exact, serviceTier: 'priority' }],
    [estimated, { ...estimated, previousRequest: { ...estimated.previousRequest, serviceTier: 'priority' } }],
  ] as [Partial<Compaction>, Partial<Compaction>][]) {
    const chip = chipOf(tiered);
    assert.ok(chip?.detailList?.cost, `no cost form for ${JSON.stringify(tiered)}`);
    assert.notEqual(chip.label, chipOf(over)?.label, 'the fixture tier changes the figure');
    const dollars = Number(chip.label.slice(1));
    // Each row's share is its dollars over the figure's, so the shares of rows that add up to the figure make one.
    const rows = chip.detailList.cost.tabs[0].parts[0].rows;
    const sum = rows.reduce((total, row) => total + row.share, 0);
    assert.ok(Math.abs(sum - 1) * dollars <= 0.01, `the rows add up to ${sum} of ${chip.label}`);
  }
});

// A child that used two models draws one section per model, largest first.
test('a subagent that used two models draws one section per model, each with its dollars', () => {
  const sonnet = {
    requests: 10,
    input: 400_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 100_000,
    output: 20_000,
    thinking: 4_000,
  };
  const haiku = {
    requests: 4,
    input: 2_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 40_000,
    output: 3_000,
    thinking: 0,
  };
  const card = toCard(
    turn({
      agents: [
        agent({
          model: 'claude-haiku-4-5',
          effort: 'high',
          spendFound: true,
          spend: [
            { model: 'claude-haiku-4-5', usage: haiku },
            { model: 'claude-sonnet-5', usage: sonnet },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  const record = card.agents[0].figures.find((figure) => figure.metric === 'cost')?.record;
  // The effort belongs to the child's own model. The larger section leads.
  assert.deepEqual(
    record?.cost?.sections.map((section) => [section.label, section.detail, section.value]),
    [
      ['Sonnet 5', '', '$1.02'],
      ['Haiku 4.5', 'high', '$0.02'],
    ],
  );
  // A low cached share on the child's own usage warns on its fact line, as the Main agent's does.
  assert.deepEqual(
    record?.cost?.sections.map((section) => [section.facts?.parts, section.facts?.warning]),
    [
      [['10 requests', '20% cached', '50k average input'], 1],
      [['4 requests', '95% cached', '11k average input'], undefined],
    ],
  );
  // Every share is of the child's whole cost, so the rows of both sections add up to one.
  const shares = costRecordRows(record).reduce((total, row) => total + row.share, 0);
  assert.ok(Math.abs(shares - 1) < 1e-9, String(shares));
  assert.deepEqual(outputRowTitle(record, /Sonnet/), ['Thinking: 4,000 tokens (20% of output), included in output']);
});

// Incomplete child usage keeps the cached share muted, as the Main agent section does.
test('a subagent section keeps a low cached share muted while its usage is incomplete', () => {
  const usage = {
    ...emptyUsage(),
    requests: 10,
    input: 400_000,
    cacheRead: 100_000,
    output: 20_000,
  };
  const warnings = (child: Partial<TurnAgent>) =>
    toCard(turn({ agents: [agent({ spendFound: true, ...child })] }), false, NOW)
      .agents[0].figures.find((figure) => figure.metric === 'cost')
      ?.record?.cost?.sections.map((section) => [section.facts?.parts[1], section.facts?.warning]);
  const spend = [{ model: 'claude-sonnet-5', usage }];
  assert.deepEqual(warnings({ spend }), [['20% cached', 1]]);
  for (const child of [
    { status: 'running' as const, spend },
    { spendPartial: true, spend },
    {
      spend: [{ model: 'claude-sonnet-5', usage, unclassifiedCacheWrite: 5_000 }],
    },
  ]) {
    assert.deepEqual(warnings(child), [['20% cached', undefined]], JSON.stringify(child));
  }
});

test('a subagent section with no Output row carries the measured speed on its heading', () => {
  const usage = { ...emptyUsage(), requests: 4, input: 1000, output: 168 };
  const timed = (record: StatDetailList | undefined) =>
    (record?.cost?.sections ?? [])
      .filter((section) => section.title.includes('tok/s'))
      .map((section) => [section.label, section.title.split('\n')[0]]);
  // A recorded list price has no rows.
  const listed = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          outputRate: { output: 168, milliseconds: 20000 },
          outputRateModel: 'claude-haiku-4-5',
          spend: [
            {
              model: 'claude-haiku-4-5',
              recordedCost: 1.23,
              costBasis: 'list',
              usage,
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  ).agents[0].figures.find((figure) => figure.metric === 'cost')?.record;
  assert.deepEqual(timed(listed), [['Haiku 4.5', '$1.23, 4 requests.']]);
  // An unpriced measured model gives the child a cost figure for its other model, and no tokens figure.
  const row = toCard(
    turn({
      agent: 'codex',
      agents: [
        agent({
          model: null,
          spendFound: true,
          outputRate: { output: 168, milliseconds: 20000 },
          outputRateModel: 'unknown-sol',
          spend: [
            { model: 'unknown-sol', usage },
            {
              model: 'gpt-6-astra',
              usage: { ...emptyUsage(), input: 100000, output: 1000 },
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  ).agents[0];
  assert.deepEqual(
    row.figures.map((figure) => figure.metric),
    ['cost'],
  );
  const record = row.figures[0].record;
  assert.deepEqual(timed(record), [['unknown-sol', 'Cost unavailable, 4 requests.']]);
  assert.equal(record?.cost?.sections[1].value, 'cost unavailable');
  assert.ok(!costRecordRows(record).some((held) => held.title.includes('tok/s')));
});

// A model section with a recorded list price and split usage names the dollars its rows leave out.
test('a subagent model section with a recorded list price and split usage says its split is incomplete', () => {
  const listed = {
    ...emptyUsage(),
    requests: 2,
    input: 40_000,
    output: 50_000,
  };
  const split = { ...emptyUsage(), requests: 3, input: 20_000, output: 3_000 };
  const record = toCard(
    turn({
      agents: [
        agent({
          spendFound: true,
          spend: [
            {
              model: 'claude-haiku-4-5',
              recordedCost: 1.23,
              costBasis: 'list',
              usage: listed,
            },
            { model: 'claude-haiku-4-5', usage: split },
          ],
        }),
      ],
    }),
    false,
    NOW,
  ).agents[0].figures.find((figure) => figure.metric === 'cost')?.record;
  assert.equal(record?.cost?.sections.length, 1);
  assert.equal(record?.cost?.tabs[0].parts[0].empty, 'No breakdown recorded for $1.23');
  // The row titles count the split usage alone.
  const titles = costRecordRows(record).map((held) => [held.label, held.title.match(/([\d,]+) tokens/)?.[1]]);
  assert.deepEqual(titles, [
    ['Uncached input', '20,000'],
    ['Output', '3,000'],
    ['Cached input reads', '0'],
  ]);
  assert.match(
    toCard(
      turn({
        agents: [
          agent({
            spendFound: true,
            spend: [{ model: 'claude-haiku-4-5', usage: split }],
          }),
        ],
      }),
      false,
      NOW,
    ).agents[0].figures[0].detail ?? '',
    /^(?!.*No breakdown)/s,
  );
});

// The long-turn fixture supplies file, subagent, and commit detail layouts.

test('the record chips name the record their popovers draw', () => {
  const card = toCard(FIXTURE_TURNS[LONG_TURN_INDEX], false, FIXTURE_CLOCK);
  const listFor = (metric: string) => card.chips.find((chip) => chip.metric === metric)?.detailList;

  const files = listFor('files');
  assert.deepEqual([files?.layout, files?.actions], ['files', true]);
  assert.deepEqual(files?.heading, { label: '8 files', diff: { added: 594, removed: 118 } });
  // Seven files the turn recorded itself, and one its fold child changed and it did not.
  assert.deepEqual(
    card.files.map((file) => file.name),
    [
      'card.ts',
      'panel.css',
      'turncard.ts',
      'section-fold-memory.ts',
      'section-fold.test.ts',
      'architecture.md',
      'README.md',
      'panel.layout.cards.test.ts',
    ],
  );
  assert.equal(
    card.files[7].detail,
    [
      'c:/repo/extension/src/panel.layout.cards.test.ts',
      'changed by Fold the Files rows behind a head line and prove the height guard goes red',
    ].join('\n'),
  );

  // The finished fixture has no live child evidence, so its agents heading reports no running count.

  const agents = listFor('agents');
  assert.deepEqual([agents?.layout, agents?.actions], ['agents', true]);
  // The turn has ended, so its open child recorded no ending and the heading counts nothing.
  assert.deepEqual(agents?.heading, { label: '3 subagents in this turn' });
  assert.deepEqual(
    card.agents.map((held) => [held.state, held.stateWord, held.sessionId]),
    [
      ['open', 'no ending recorded', null],
      ['done', '', 's2'],
      ['done', '', null],
    ],
  );

  const commits = listFor('commits');
  assert.deepEqual([commits?.layout, commits?.actions], ['commits', true]);
  assert.deepEqual(commits?.heading, { label: '3 commits', diff: { added: 271, removed: 59 } });
  // The turn itself records all three commits, including commits also reported by its child.

  assert.deepEqual(
    FIXTURE_TURNS[LONG_TURN_INDEX].commits.map((held) => held.sha),
    ['4f2a91c', '9d7be30', 'b83e0d1'],
    'a commit left the long turn and rode in on its child',
  );
  assert.deepEqual(commits?.entries, [
    { label: '4f2a91c', value: 'feat(card): fold the Files, Subagents and Commits sections' },
    { label: '9d7be30', value: 'test(card): measure the open card at the three panel widths' },
    { label: 'b83e0d1', value: 'fix(rail): keep the pinned row in view when the rail narrows' },
  ]);
  // Commit tooltip text matches the popover's heading and entries.
  const commitsChip = card.chips.find((chip) => chip.metric === 'commits');
  assert.deepEqual(
    commitsChip?.detail.split('\n'),
    [
      `${commits!.heading!.label}: +${commits!.heading!.diff!.added} −${commits!.heading!.diff!.removed}`,
      '',
      ...commits!.entries.map((entry) => `${entry.label}: ${entry.value as string}`),
    ],
    'the Commits chip hover and the list its popover draws say different things',
  );

  // File and commit detail layouts select the card's arrays without copying their rows into figure payloads.

  assert.deepEqual(
    card.chips.filter((chip) => chip.detailList && 'rows' in chip.detailList).map((chip) => chip.metric),
    [],
    'a record chip carries a second copy of the turn record',
  );
  const printedChips = (JSON.parse(cardPrint(card)) as unknown[])[CARD_CONTENT_FIELDS.indexOf('chips')] as unknown[];
  assert.equal(printedChips.length, card.chips.length, 'the repaint print dropped a chip');
  assert.deepEqual(
    card.commits.map((held) => [held.sha, held.branch, held.where, held.dir]),
    [
      ['4f2a91c', 'main', null, 'c:/repo'],
      // The worktree is named for the branch it holds, so the row says the branch and no place.
      ['9d7be30', 'turn-card-density', null, 'c:/repo-trees/turn-card-density'],
      ['b83e0d1', 'fix/rail-pin', 'in worktree rail-review', 'c:/repo-trees/rail-review'],
    ],
  );
  // Child-made commits retain maker attribution. Parent-only commits carry no maker line.

  const fold = 'Fold the Files rows behind a head line and prove the height guard goes red';
  assert.deepEqual(
    card.commits.map((held) => held.madeBy ?? null),
    [null, fold, fold],
  );
  // The maker's name opens the child's own session, so each row carries that session.
  assert.deepEqual(
    card.commits.map((held) => held.madeBySession),
    [null, 's2', 's2'],
  );
  assert.doesNotMatch(card.commits[1].detail, /made by/, 'the maker line leaves the hover to the name button');
  assert.equal(card.chips.find((chip) => chip.metric === 'commits')?.name, '3 commits, 2 made by a subagent');
});

test('a completed current Codex child spend appears once in the card and parent cost', () => {
  const t = turn({
    usage: { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    agents: [
      agent({
        id: 'child-thread',
        description: 'Laplace',
        model: 'gpt-5.6-sol',
        status: 'completed',
        spendFound: true,
        spend: [
          {
            model: 'claude-haiku-4-5',
            usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
          },
        ],
      }),
    ],
  });
  const card = toCard(t, false, NOW);
  assert.deepEqual(card.agents, [
    {
      description: 'Laplace',
      model: 'GPT-5.6-Sol',
      effort: null,
      state: 'done',
      stateWord: '',
      since: null,
      figures: [
        {
          metric: 'cost',
          compactLabel: '$1.00',
          name: '$1.00 spent',
          record: {
            heading: { label: '$1.00 spent' },
            entries: [],
            cost: {
              warnings: [],
              sections: [
                {
                  label: 'Haiku 4.5',
                  detail: '',
                  title: '$1.00.',
                  facts: { parts: ['0% cached'], title: '0 of 1,000,000 input tokens served from the cache.' },
                },
              ],
              tabs: [
                {
                  name: 'Usage',
                  parts: [
                    {
                      rows: [
                        {
                          label: 'Uncached input',
                          percent: '100%',
                          share: 1,
                          value: '$1.00',
                          title: "$1.00, 1,000,000 tokens, 100% of this subagent's cost",
                        },
                        {
                          label: 'Cached input reads',
                          percent: '0%',
                          share: 0,
                          value: '$0',
                          title:
                            "$0.00, 0 tokens at the cache-read rate, 0% of this subagent's cost, 0% of input tokens served from the cache",
                        },
                      ],
                    },
                  ],
                },
              ],
              included: [],
            },
          },
          detail: [
            '$1.00 spent',
            '',
            'Haiku 4.5',
            '  0% cached',
            '  Uncached input: $1.00 (100%)',
            '  Cached input reads: $0 (0%)',
          ].join('\n'),
        },
      ],
      hintDetail: '',
      sessionId: null,
    },
  ]);
  assert.equal(costChip(card), '$1.00');
  assert.deepEqual(turnCost(t), { dollars: 1, partial: false });
  assert.deepEqual(card.chips.find((chip) => chip.label === '1 subagent')?.detailList, {
    layout: 'agents',
    actions: true,
    heading: { label: '1 subagent in this turn' },
    entries: [{ label: 'Laplace', lines: ['GPT-5.6-Sol \u00b7 1M in'] }],
  });
});

test('a Claude CLI child uses its recorded list cost without inventing a cache lifetime', () => {
  const t = turn({
    agents: [
      agent({
        description: 'claude -p',
        spendFound: true,
        spend: [
          {
            model: 'claude-opus-5',
            recordedCost: 3.24,
            costBasis: 'list',
            unclassifiedCacheWrite: 100,
            usage: { input: 20, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 300, output: 40, thinking: 12 },
          },
        ],
      }),
    ],
  });
  assert.equal(costChip(toCard(t, false, NOW)), '$3.24');
  assert.match(costDetail(t).join('\n'), /claude -p .* Opus 5: \$3\.24/);
  assert.match(costDetail(t).join('\n'), /Cache writes without a recorded lifetime: 100 tokens/);
  assert.match(costDetail(t).join('\n'), /Total recorded by Claude CLI at list price/);
  assert.equal(agentTokensOf(t), 460);
});

test('a child mixed across direct OpenAI request bands keeps both prices', () => {
  const short = {
    requests: 2,
    input: 300_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 0,
    thinking: 0,
  };
  const long = {
    requests: 1,
    input: 300_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 0,
    thinking: 0,
  };
  const t = turn({
    agents: [
      agent({
        spendFound: true,
        spend: [
          {
            model: 'gpt-5.5',
            provider: 'openai',
            contextWindow: 1_050_000,
            usage: {
              requests: 3,
              input: 600_000,
              cacheWrite1h: 0,
              cacheWrite5m: 0,
              cacheWrite30m: 0,
              cacheRead: 0,
              output: 0,
              thinking: 0,
              byContextBand: { short, long },
            },
          },
        ],
      }),
    ],
  });
  assert.equal(costChip(toCard(t, false, NOW)), '$4.50');
  assert.match(costDetail(t).join('\n'), /Audit the parser .* GPT-5\.5: \$4\.50/);
});

test('a child that launched nested work leaves the cost total explicitly partial', () => {
  const t = turn({
    agents: [
      agent({
        spendFound: true,
        spend: [
          {
            model: 'claude-haiku-4-5',
            usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
          },
        ],
        spendPartial: true,
      }),
    ],
  });
  const card = toCard(t, false, NOW);
  assert.equal(costChip(card)?.endsWith('+'), true);
  assert.match(costDetail(t).join('\n'), /Some nested subagents are still running or left no record/);
});

test('a partial Claude CLI child says the run reported no full cost, not that nested work is missing', () => {
  const t = turn({
    agents: [
      agent({
        description: 'claude -p',
        agentType: 'claude-cli',
        spendFound: true,
        spendPartial: true,
        spend: [
          {
            model: 'claude-haiku-4-5',
            usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
          },
        ],
      }),
    ],
  });
  const detail = costDetail(t).join('\n');
  assert.match(detail, /Claude CLI did not report the full cost of this run/);
  assert.doesNotMatch(detail, /nested subagents/);
});

test('a partial Codex child says its own subagents are left out, on the row and in the turn cost', () => {
  const t = turn({
    agent: 'codex',
    provider: 'openai',
    agents: [
      agent({
        description: 'Audit the parser',
        agentType: '/root/audit',
        spendFound: true,
        spendPartial: true,
        spend: [
          {
            model: 'gpt-5.5',
            provider: 'openai',
            contextWindow: 1_050_000,
            usage: {
              requests: 1,
              input: 100_000,
              cacheWrite1h: 0,
              cacheWrite5m: 0,
              cacheRead: 0,
              output: 0,
              thinking: 0,
            },
          },
        ],
      }),
    ],
  });
  const detail = costDetail(t).join('\n');
  assert.match(detail, /This cost leaves out the subagents that this subagent started/);
  assert.doesNotMatch(detail, /still running or left no record/);
  const row = toCard(t, false, NOW).agents[0].figures.find((figure) => figure.metric === 'cost');
  // The coverage line stays visible under the rows.
  assert.deepEqual(row?.record?.footer, ['This cost leaves out the subagents that this subagent started.']);
  assert.doesNotMatch(JSON.stringify(row?.record ?? {}), /left no record/);
});

// The main transcript launches a flat-folder child chain through depth. Metadata identifies each child's launcher. Each transcript bills one million Haiku input tokens.

function nestedAgentTurn(depth: number, omit: { meta?: string; transcript?: string } = {}): Turn {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const folder = tempDir('nested-agents-');
  const subagents = path.join(folder, 'sess', 'subagents');
  fs.mkdirSync(subagents, { recursive: true });
  const write = (file: string, records: object[]) =>
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const turnOf = (level: number): object[] => {
    const sidechain = level > 0;
    const next = level + 1;
    const say = (id: string, second: number, content: object[], input: number) => ({
      type: 'assistant',
      timestamp: at(second),
      isSidechain: sidechain,
      message: {
        role: 'assistant',
        id,
        model: 'claude-haiku-4-5',
        stop_reason: next <= depth && input ? 'tool_use' : 'end_turn',
        content,
        usage: { input_tokens: input, output_tokens: 0 },
      },
    });
    const prompt = {
      type: 'user',
      promptId: `p${level}`,
      timestamp: at(level),
      isSidechain: sidechain,
      message: { role: 'user', content: [{ type: 'text', text: `Work at level ${level}.` }] },
    };
    if (next > depth) {
      return [prompt, say(`m${level}`, level + 1, [{ type: 'text', text: 'Done.' }], 1_000_000)];
    }
    return [
      prompt,
      say(
        `m${level}`,
        level + 1,
        [{ type: 'tool_use', id: `launch-${next}`, name: 'Agent', input: { description: `Level ${next}` } }],
        1_000_000,
      ),
      {
        type: 'user',
        timestamp: at(level + 20),
        isSidechain: sidechain,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `launch-${next}`, content: 'done' }] },
        toolUseResult: { agentId: `a${next}`, status: 'completed', totalToolUseCount: 1 },
      },
      say(`m${level}-end`, level + 21, [{ type: 'text', text: 'Done.' }], 0),
    ];
  };
  write(path.join(folder, 'sess.jsonl'), turnOf(0));
  for (let level = 1; level <= depth; level++) {
    const id = `a${level}`;
    if (omit.transcript !== id) {
      write(path.join(subagents, `agent-${id}.jsonl`), turnOf(level));
    }
    if (omit.meta !== id) {
      fs.writeFileSync(
        path.join(subagents, `agent-${id}.meta.json`),
        JSON.stringify({
          agentType: 'general-purpose',
          description: `Level ${level}`,
          toolUseId: `launch-${level}`,
          ...(level > 1 ? { parentAgentId: `a${level - 1}` } : {}),
          spawnDepth: level,
        }),
      );
    }
  }
  const [read] = readSession(path.join(folder, 'sess.jsonl'), 'sess', {
    agentSpendOf: (launched) => readClaudeAgentSpend(path.join(subagents, `agent-${launched.id}.jsonl`)),
  }).turns;
  return read;
}

test('a subagent that launched its own subagent carries their spend in the turn cost', () => {
  const t = nestedAgentTurn(2);
  assert.equal(costChip(toCard(t, false, NOW)), '$3.00', 'the turn left out the nested agent the session total counts');
  assert.doesNotMatch(costDetail(t).join('\n'), /nested subagents/);
});

test('a three-level subagent chain folds every level into the first row', () => {
  const t = nestedAgentTurn(3);
  assert.equal(costChip(toCard(t, false, NOW)), '$4.00');
  assert.match(
    costDetail(t).join('\n'),
    /^agent · Haiku 4\.5: \$3\.00$/m,
    'the first row carries both levels below it',
  );
});

test('a nested launch with no meta file or no transcript keeps the turn cost a floor', () => {
  for (const omit of [{ meta: 'a2' }, { transcript: 'a2' }, { meta: 'a3' }]) {
    const t = nestedAgentTurn(omit.meta === 'a3' ? 3 : 2, omit);
    const priced = omit.meta === 'a3' ? '$3.00+' : '$2.00+';
    assert.equal(costChip(toCard(t, false, NOW)), priced, JSON.stringify(omit));
    assert.match(costDetail(t).join('\n'), /Some nested subagents are still running or left no record/);
  }
});

// Turn 1 launches a Haiku subagent, whose first request writes 1.6 million tokens to the
// five-minute cache. Turn 2 is a short main-agent turn. Turn 3 starts ten minutes after the launch
// and resumes the subagent. Its cache has expired, so its next request writes two million tokens
// to the cache. One more subagent request runs after turn 3 ends and before turn 4 starts. The
// main agent bills nothing.
function resumedAgentSession(
  resume: 'SendMessage' | 'Agent' = 'SendMessage',
  launchRequest = true,
  laterTurn = true,
  // A compaction at second `at` replaces the child's two requests in the resuming turn. The
  // first request bills `launchUsage`, so a zero request leaves the compaction estimate as the
  // child's only use of the model.
  compacted?: { launchUsage: 'billed' | 'zero'; at: number },
  // A signal ends the process in turn 3, at second 760. Its recorded end reads before the turn, as in a resumed session.
  stopped = false,
) {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const folder = tempDir('resumed-agent-');
  const subagents = path.join(folder, 'sess', 'subagents');
  fs.mkdirSync(subagents, { recursive: true });
  const write = (file: string, records: object[]) =>
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const say = (id: string, second: number, stop: string, content: object[], usage: object, sidechain = false) => ({
    type: 'assistant',
    timestamp: at(second),
    isSidechain: sidechain,
    message: { role: 'assistant', id, model: 'claude-haiku-4-5', stop_reason: stop, content, usage },
  });
  const ask = (promptId: string, second: number, text: string, sidechain = false) => ({
    type: 'user',
    promptId,
    timestamp: at(second),
    isSidechain: sidechain,
    message: { role: 'user', content: [{ type: 'text', text }] },
  });
  const result = (id: string, second: number, extra: object = {}) => ({
    type: 'user',
    timestamp: at(second),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] },
    ...extra,
  });
  const reply = (id: string, second: number, text: string) =>
    say(id, second, 'end_turn', [{ type: 'text', text }], none);
  const none = { input_tokens: 0, output_tokens: 0 };
  const cacheWrite = (tokens: number) => ({
    input_tokens: 0,
    cache_creation_input_tokens: tokens,
    cache_creation: { ephemeral_5m_input_tokens: tokens, ephemeral_1h_input_tokens: 0 },
    output_tokens: 0,
  });
  const resumeCall =
    resume === 'SendMessage'
      ? { type: 'tool_use', id: 'resume-1', name: 'SendMessage', input: { to: 'a1', message: 'Apply the review.' } }
      : { type: 'tool_use', id: 'resume-1', name: 'Agent', input: { description: 'Planner' } };
  write(path.join(folder, 'sess.jsonl'), [
    ask('p1', 0, 'Draft the plan.'),
    say(
      'm1',
      1,
      'tool_use',
      [{ type: 'tool_use', id: 'launch-1', name: 'Agent', input: { description: 'Planner' } }],
      none,
    ),
    result('launch-1', 20, {
      toolUseResult: { agentId: 'a1', status: 'completed', totalToolUseCount: 1, totalTokens: 3_200_000 },
    }),
    reply('m1-end', 21, 'Drafted.'),
    ask('p2', 60, 'Name the file.'),
    reply('m2-end', 61, 'Named.'),
    ask('p3', 600, 'Apply the review.'),
    say('m3', 601, 'tool_use', [resumeCall], none),
    ...(stopped
      ? [
          { type: 'cost-state', startTime: Date.parse(at(0)), totalDuration: 90_000 },
          {
            ...result('resume-1', 760),
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: 'resume-1', is_error: true, content: 'Stopped' }],
            },
            toolUseResult: 'Error: Stopped',
          },
        ]
      : [
          result('resume-1', 700, resume === 'Agent' ? { toolUseResult: { agentId: 'a1', status: 'completed' } } : {}),
          reply('m3-end', 701, 'Applied.'),
        ]),
    ...(laterTurn ? [ask('p4', 900, 'Thanks.'), reply('m4-end', 901, 'Done.')] : []),
  ]);
  const child = path.join(subagents, 'agent-a1.jsonl');
  write(child, [
    ...(launchRequest
      ? [
          ask('c1', 2, 'Draft the plan.', true),
          say('c1-reply', 10, 'end_turn', [], compacted?.launchUsage === 'zero' ? none : cacheWrite(1_600_000), true),
        ]
      : []),
    ask('c2', 602, 'Apply the review.', true),
    ...(compacted
      ? [
          {
            type: 'system',
            subtype: 'compact_boundary',
            timestamp: at(compacted.at),
            isSidechain: true,
            compactMetadata: { trigger: 'auto', preTokens: 150_000, postTokens: 8_000, durationMs: 30_000 },
          },
          {
            type: 'user',
            timestamp: at(compacted.at + 1),
            isCompactSummary: true,
            isSidechain: true,
            message: {
              role: 'user',
              content: 'This session is being continued from a previous conversation.'.padEnd(2_000, '.'),
            },
          },
        ]
      : [
          say('c2-reply', 610, 'tool_use', [], cacheWrite(2_000_000), true),
          say('c3-reply', 750, 'end_turn', [], { input_tokens: 400_000, output_tokens: 0 }, true),
        ]),
  ]);
  fs.writeFileSync(
    path.join(subagents, 'agent-a1.meta.json'),
    JSON.stringify({ agentType: 'general-purpose', description: 'Planner', toolUseId: 'launch-1' }),
  );
  const lookup = (launched: { id: string | null }) =>
    readClaudeAgentSpend(path.join(subagents, `agent-${launched.id}.jsonl`));
  const turns = readSession(path.join(folder, 'sess.jsonl'), 'sess', { agentSpendOf: lookup }).turns;
  // The cache-expiry facts come from the subagent's own requests, the way the spend ledger scans them.
  const scan = new CacheExpiryScan(undefined, () => true);
  for (const request of readClaudeAgentSpend(child).requests ?? []) scan.push(request);
  const childFacts = scan.ledger([]).facts;
  const facts = {
    sess: {
      ...emptyCacheExpiryFacts(),
      childSources: [
        {
          source: child,
          childId: 'a1',
          revision: {} as NativeChildCacheFacts['revision'],
          facts: childFacts,
          endedAt: null,
          outcome: null,
        },
      ],
    },
  };
  const warned = (all: Turn[]) => {
    const costs = new ChildCacheExpiryAttribution().read(all, facts, NOW);
    return all.map((turn) =>
      Boolean(
        toCard(
          turn,
          false,
          NOW,
          [],
          null,
          false,
          new Set(),
          [],
          turnCacheExpiryWarning(turn, facts.sess, costs.get(turnKey(turn))),
        )
          .chips.find((chip) => chip.metric === 'cost')
          ?.warnings?.some((item) => item.scope === 'cache-expiry'),
      ),
    );
  };
  return { turns, lookup, childFacts, warned };
}

const subagentLines = (turn: Turn) => costDetail(turn).filter((line) => line.startsWith('agent · '));

const heroOf = (turn: Turn, dispatched: DispatchedTurnCost[] = []) =>
  toCard(turn, false, NOW, [], null, false, new Set(), dispatched).chips.find((chip) => chip.metric === 'cost')!
    .detailList!.cost!;

test('the turn Delegated section counts a child once when one turn holds its launch row and its resume row', () => {
  const spend = [
    {
      model: 'claude-haiku-4-5',
      usage: tokenUsage({ requests: 1, input: 100_000, output: 1000 }),
    },
  ];
  const main = { model: 'claude-sonnet-5', usage: tokenUsage({ requests: 2, input: 50_000, output: 2000 }) };
  // The reader gives a resume row in the launching turn an empty share, since the launch row holds the requests.
  const resumed = turn({
    ...main,
    agents: [
      agent({ id: 'a1', description: 'Planner', spendFound: true, spend }),
      agent({ id: 'a1', description: 'Planner', spendFound: true, spend: [] }),
    ],
  });
  assert.equal(heroOf(resumed).sections[1].detail, '1 agent');
  assert.equal(heroOf(resumed).tabs[0].parts[1].rows[0].count, '1 agent', 'the count agrees with the model rows');
  const two = turn({
    ...main,
    agents: [
      agent({ id: 'a1', description: 'Planner', spendFound: true, spend }),
      agent({ id: 'a2', description: 'Reviewer', spendFound: true, spend }),
    ],
  });
  assert.equal(heroOf(two).sections[1].detail, '2 agents');
});

test('the turn Delegated section counts a dispatched session once when a row or another share names the same session', () => {
  const spend = [{ model: 'claude-haiku-4-5', usage: tokenUsage({ requests: 1, input: 100_000, output: 1000 }) }];
  const main = { model: 'claude-sonnet-5', usage: tokenUsage({ requests: 2, input: 50_000, output: 2000 }) };
  const named = turn({ ...main, agents: [agent({ id: 'child', description: 'Planner', spendFound: true, spend })] });
  const hero = heroOf(named, [dispatchedCost()]);
  assert.equal(hero.sections[1].detail, '1 agent', 'a row and a share of one session read as two');
  assert.deepEqual(
    hero.tabs[0].parts[1].rows.map((row) => [row.label, row.count]),
    [['Haiku 4.5', '1 agent']],
  );
  assert.equal(heroOf(turn(main), [dispatchedCost(), dispatchedCost()]).sections[1].detail, '1 agent');
  assert.equal(
    heroOf(named, [dispatchedCost({ sessionId: 'other' })]).sections[1].detail,
    '2 agents',
    'a share of another session stays a second child',
  );
});

test('the Delegated section counts a child session once when two invocations resume it', () => {
  // A Codex turn that runs `claude -p` and then `claude -p --resume` gives each command its own scope.
  const bucket = (session: string, command: string) =>
    economicRequest({ linkedSessionId: session, linkedInvocationId: `${command}:${session}` });
  const part = (session: string, command: string) =>
    sessionCostUsageOf({
      bucket: bucket(session, command),
      role: 'delegated',
      scopeId: `invocation:${command}:${session}`,
    });
  const main = sessionCostUsageOf({ bucket: economicRequest(), role: 'main' });
  const delegated = (parts: ReturnType<typeof part>[]) =>
    sessionCostProjection([main, ...parts]).stats[0].detailList!.cost!;
  const resumed = delegated([part('S', 'c1'), part('S', 'c2'), part('T', 'c3')]);
  assert.match(resumed.sections[1].title, /, 2 agents, /);
  assert.equal(resumed.tabs[0].parts[1].rows[0].count, '2 agents', 'the count agrees with the model counts');
  const distinct = delegated([part('S', 'c1'), part('U', 'c2'), part('T', 'c3')]);
  assert.match(distinct.sections[1].title, /, 3 agents, /);
  assert.equal(resumed.sections[1].value, distinct.sections[1].value, 'merging scopes changes no dollars');
});

test('a subagent resumed in a later turn shows in both turn cards, each priced by its own requests', () => {
  const { turns, lookup, childFacts, warned } = resumedAgentSession();
  assert.equal(childFacts.counts['5m'], 1, 'the fixture records one expired five-minute cache');
  const check = () => {
    const [first, second, third, fourth] = turns;
    assert.deepEqual(warned(turns), [false, false, true, false], 'the warning sits on the turn that rebuilt the cache');
    assert.equal(costChip(toCard(first, false, NOW)), '$2.00', 'the launching turn kept the resumed requests');
    assert.deepEqual(subagentLines(first), ['agent · Haiku 4.5: $2.00']);
    assert.deepEqual(
      [second.agents.length, fourth.agents.length],
      [0, 0],
      'a turn without subagent requests lists none',
    );
    assert.equal(third.agents.length, 1, 'the resuming turn lists the subagent once');
    assert.equal(costChip(toCard(third, false, NOW)), '$2.90', 'the resuming turn total left out the subagent');
    assert.deepEqual(
      subagentLines(third),
      ['agent · Haiku 4.5: $2.90'],
      'the resuming turn cost list left out a request',
    );
  };
  check();
  refreshClaudeAgentFacts(turns, lookup, undefined);
  check();
});

test('a stopped turn of a resumed session keeps the requests that its subagent sent before the stop', () => {
  const { turns } = resumedAgentSession('SendMessage', true, true, undefined, true);
  assert.equal(toCard(turns[2], false, NOW).status, 'stopped');
  assert.deepEqual(turns.map(subagentLines), [['agent · Haiku 4.5: $2.00'], [], ['agent · Haiku 4.5: $2.90'], []]);
});

// A turn's share of a child keeps each incomplete request in its usage parts, so the share's
// incomplete mark reaches only the model row of that request.
test('a refreshed turn share of a child marks only the model of its incomplete request as a lower bound', () => {
  const { turns, lookup } = resumedAgentSession();
  const resumedAt = Date.UTC(2026, 0, 1, 0, 0, 610);
  // The child's first request in the resuming turn ran on another model, and its usage is incomplete.
  const split: typeof lookup = (launched) => {
    const spend = lookup(launched);
    return {
      ...spend,
      requests: spend.requests?.map((request) =>
        request.timestamp === resumedAt ? { ...request, model: 'claude-sonnet-5', incomplete: true } : request,
      ),
    };
  };
  refreshClaudeAgentFacts(turns, split, undefined);
  const third = turns[2];
  assert.equal(third.agents.length, 1, 'the resuming turn lists the subagent once');
  assert.equal(third.agents[0].spendIncomplete, true, 'the share took no incomplete mark, so nothing was measured');
  // Priced main usage gives the popover its Main agent and Delegated sections.
  const usage = tokenUsage({ requests: 1, input: 50_000 });
  const main = { model: 'claude-sonnet-5', provider: null, contextWindow: null, contextBand: null, usage };
  const hero = heroOf({ ...third, usage, usageParts: [{ ...main, inferenceClass: null, serviceTier: null }] });
  assert.match(hero.sections[1].value!, /[+]$/, 'the Delegated dollars do not read as a lower bound');
  assert.deepEqual(
    hero.tabs[0].parts[1].rows.map((row) => [row.label, row.value.endsWith('+')]),
    [
      ['Sonnet 5', true],
      ['Haiku 4.5', false],
    ],
  );
});

test('a child that compacts on a model it billed nothing on still prices the estimate in its turn', () => {
  // The whole child stays in the launching turn, so no split prices it.
  const { turns } = resumedAgentSession('SendMessage', true, true, { launchUsage: 'zero', at: 15 });
  const [first, , third] = turns;
  assert.equal(costChip(toCard(first, false, NOW)), '$0.02', 'the estimate left the card total');
  assert.deepEqual(subagentLines(first).slice(0, 1), ['agent · Haiku 4.5: $0.02']);
  assert.equal(third.agents.length, 0, 'the child made no request in the resuming turn');
});

test('a resuming turn whose only subagent request is a compaction estimate keeps its dollars', () => {
  // The first request billed the model in turn 1. Turn 3 holds only the estimated compaction.
  const { turns, lookup } = resumedAgentSession('SendMessage', true, true, { launchUsage: 'billed', at: 620 });
  const check = () => {
    const [first, , third] = turns;
    assert.equal(costChip(toCard(first, false, NOW)), '$2.00');
    assert.equal(third.agents.length, 1, 'the resuming turn lists the subagent once');
    assert.equal(costChip(toCard(third, false, NOW)), '$2.01', 'the share lost the estimate');
    assert.deepEqual(subagentLines(third).slice(0, 1), ['agent · Haiku 4.5: $2.01']);
  };
  check();
  refreshClaudeAgentFacts(turns, lookup, undefined);
  check();
});

test('retained history pages refreshed apart never price a subagent onto a turn without its requests', () => {
  const { turns, lookup } = resumedAgentSession();
  const [first, second, third, fourth] = turns;
  refreshClaudeAgentFacts([first, second], lookup, undefined, false);
  refreshClaudeAgentFacts([third, fourth], lookup, undefined, false);
  assert.equal(second.agents.length, 0, 'the last turn of the older page took requests from a newer page');
  assert.equal(third.agents.length, 0);
  assert.deepEqual(
    subagentLines(first),
    ['agent · Haiku 4.5: $4.90'],
    'requests outside the page stay on the launching row',
  );
  refreshClaudeAgentFacts(turns, lookup, undefined, false);
  assert.deepEqual(
    [first, second, third, fourth].map(subagentLines),
    [['agent · Haiku 4.5: $2.00'], [], ['agent · Haiku 4.5: $2.90'], []],
    'pages refreshed together place each request in its own turn',
  );
});

test('a subagent request in the gap after a far page counts on no card until its turn loads', () => {
  const { turns, lookup } = resumedAgentSession();
  const [first, second, third, fourth] = turns;
  const split = (far: { end?: number; reached?: true }, loaded: Turn[]) => {
    refreshRetainedClaudeAgentFacts([{ turns: [first, second], far }, { turns: loaded }], lookup, undefined, true);
    return [first, second, ...loaded].map((held) => [agentTokensOf(held), costChip(toCard(held, false, NOW))]);
  };
  assert.deepEqual(split({ end: 1 }, [fourth]), [
    [1_600_000, '$2.00+'],
    [0, undefined],
    [0, undefined],
  ]);
  assert.deepEqual(split({ end: 1, reached: true }, [third, fourth]), [
    [1_600_000, '$2.00'],
    [0, undefined],
    [2_400_000, '$2.90'],
    [0, undefined],
  ]);
});

test('a subagent launched in a far page and resumed in a loaded turn counts each request once', () => {
  const { turns, lookup } = resumedAgentSession('Agent');
  const [first, second, third, fourth] = turns;
  refreshRetainedClaudeAgentFacts(
    [{ turns: [first, second], far: { end: 1 } }, { turns: [third, fourth] }],
    lookup,
    undefined,
    true,
  );
  assert.deepEqual([first, second, third, fourth].map(agentTokensOf), [1_600_000, 0, 2_400_000, 0]);
});

test('the span of the newest far turn ends with the turn, for the split and for the cache-expiry warning', () => {
  const [ended, open, loaded] = [
    { startedAt: 10, endedAt: 15 },
    { startedAt: 20, endedAt: 25 },
    { startedAt: 90, endedAt: 95 },
  ];
  const gaps = turnsBeforeGap([{ turns: [open, ended], far: {} }, { turns: [loaded] }]);
  assert.deepEqual(gaps, [open]);
  assert.deepEqual(turnsBeforeGap([{ turns: [open], far: { reached: true } }]), []);
  const spans = requestSpans([loaded, open, ended], null, (turn) => gaps.includes(turn));
  assert.deepEqual(
    [18, 24, 50, 99].map((at) => spanHolding(spans, at)?.turn),
    [ended, open, undefined, loaded],
  );
});

test('a child write refreshing the newest window keeps a request after the resuming turn ends on that turn', () => {
  // Turn 3 is the newest turn, and the last subagent request runs after it ends.
  const { turns: read, lookup, warned } = resumedAgentSession('SendMessage', true, false);
  const turns = retainedWorkerRead(read, lookup);
  const [first, second, third] = turns;
  assert.deepEqual(warned(turns), [false, false, true], 'the warning sits on the turn that rebuilt the cache');
  assert.deepEqual(subagentLines(second), []);
  assert.deepEqual(subagentLines(first), ['agent · Haiku 4.5: $2.00'], 'the launching row took the later request');
  assert.deepEqual(subagentLines(third), ['agent · Haiku 4.5: $2.90'], 'the resuming row lost the later request');
  assert.equal(costChip(toCard(third, false, NOW)), '$2.90', 'the resuming turn total left out the later request');
});

test('a subagent launched on a retained page and resumed in the newest window prices each turn by its requests', () => {
  const { turns, lookup, warned } = resumedAgentSession();
  const [first, second, third, fourth] = turns;
  // A history page and the newest window each read apart first.
  refreshClaudeAgentFacts([first, second], lookup, undefined, false);
  refreshClaudeAgentFacts([third, fourth], lookup, undefined);
  assert.equal(third.agents.length, 0, 'the window read alone has no row for a subagent an older page launched');
  // The page also holds a copy of the window's first turn. The cards show the window copy.
  const [page, window] = retainedWorkerPages(
    [
      [first, second, structuredClone(third)],
      [third, fourth],
    ],
    lookup,
  );
  const shown = [...page.slice(0, 2), ...window];
  assert.deepEqual(warned(shown), [false, false, true, false], 'the warning sits on the turn that rebuilt the cache');
  assert.deepEqual(
    shown.map(subagentLines),
    [['agent · Haiku 4.5: $2.00'], [], ['agent · Haiku 4.5: $2.90'], []],
    'the resuming card lost the requests the warning places on it',
  );
  assert.equal(costChip(toCard(window[0], false, NOW)), '$2.90', 'the resuming turn total left out the subagent');
  assert.equal(costChip(toCard(page[0], false, NOW)), '$2.00', 'the launching turn kept the resumed requests');
});

test('a subagent resumed by a second Agent call counts each of its requests once', () => {
  const [first, , third] = resumedAgentSession('Agent').turns;
  assert.equal(third.agents.length, 1);
  assert.deepEqual([first, third].map(agentTokensOf), [1_600_000, 2_400_000]);
});

test('a launching turn whose subagent made no request in it shows no billed usage for that row', () => {
  const [first, , third] = resumedAgentSession('SendMessage', false).turns;
  assert.equal(agentTokensOf(first), 0, 'the launching row fell back to the subagent result token count');
  assert.ok(costDetail(first).includes('agent: no billed usage'), 'the launching row lost its zero share');
  assert.deepEqual(subagentLines(third), ['agent · Haiku 4.5: $2.90']);
});

// A timed response: a request record, then two content blocks of one response. The first block
// records the opening output count, and only the last records the stop reason and final count.
// The tag keeps the ids of a second timed response in the same transcript distinct.
function timedResponse(model: string, sidechain: boolean, at: (second: number) => string, tag = ''): object[] {
  const block = (second: number, output: number, stop: string | null) => ({
    type: 'assistant',
    requestRef: `req-1${tag}`,
    isSidechain: sidechain,
    timestamp: at(second),
    message: {
      role: 'assistant',
      id: `m-timed${tag}`,
      model,
      stop_reason: stop,
      content: [{ type: 'text', text: `Block ${second}.` }],
      usage: { input_tokens: 1000, output_tokens: output },
    },
  });
  return [
    {
      type: 'user',
      promptId: `p-timed${tag}`,
      timestamp: at(2),
      isSidechain: sidechain,
      message: { role: 'user', content: [{ type: 'text', text: 'Time this work.' }] },
    },
    {
      type: 'api-request',
      sessionId: 'sess',
      ...(sidechain ? { agentId: 'a1' } : {}),
      id: `req-1${tag}`,
      timestamp: at(10),
    },
    block(12, 5, null),
    block(14, 400, 'end_turn'),
  ];
}

// The main transcript launches one subagent whose own transcript holds a timed response.
function timedAgentTurn(model: string): { turn: Turn; child: string; at: (second: number) => string } {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const folder = tempDir('timed-agent-');
  const subagents = path.join(folder, 'sess', 'subagents');
  fs.mkdirSync(subagents, { recursive: true });
  const write = (file: string, records: object[]) =>
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const say = (id: string, second: number, stop: string, content: object[]) => ({
    type: 'assistant',
    timestamp: at(second),
    message: {
      role: 'assistant',
      id,
      model: 'claude-haiku-4-5',
      stop_reason: stop,
      content,
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  });
  write(path.join(folder, 'sess.jsonl'), [
    {
      type: 'user',
      promptId: 'p0',
      timestamp: at(0),
      message: { role: 'user', content: [{ type: 'text', text: 'Launch a timed agent.' }] },
    },
    say('m0', 1, 'tool_use', [{ type: 'tool_use', id: 'launch-1', name: 'Agent', input: { description: 'Timed' } }]),
    {
      type: 'user',
      timestamp: at(20),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'launch-1', content: 'done' }] },
      toolUseResult: { agentId: 'a1', status: 'completed', totalToolUseCount: 0 },
    },
    say('m0-end', 21, 'end_turn', [{ type: 'text', text: 'Done.' }]),
  ]);
  write(path.join(subagents, 'agent-a1.jsonl'), timedResponse(model, true, at));
  fs.writeFileSync(
    path.join(subagents, 'agent-a1.meta.json'),
    JSON.stringify({ agentType: 'general-purpose', description: 'Timed', toolUseId: 'launch-1' }),
  );
  const [read] = readSession(path.join(folder, 'sess.jsonl'), 'sess', {
    agentSpendOf: (launched) => readClaudeAgentSpend(path.join(subagents, `agent-${launched.id}.jsonl`)),
  }).turns;
  return { turn: read, child: path.join(subagents, 'agent-a1.jsonl'), at };
}

// 400 tokens over the 4 seconds from the request send time to the last content block.
const childRequestTitle = (model: string) =>
  `100.0 tok/s. Output tokens per second. Actual output includes thinking. Request time includes the wait for the first response event. Untimed responses are excluded. Measured model: ${model}. Only this subagent is timed. Usage totals include any delegated work.`;

// A priced child's speed sits in its Output row's title. An unpriced child's sits on its Output line.
const outputSpeedTitle = (row: ReturnType<typeof toCard>['agents'][number], metric: string) => {
  const record = row.figures.find((figure) => figure.metric === metric)?.record;
  if (metric === 'cost') return outputRowTitle(record)?.[0];
  const line = record?.entries.find((entry) => entry.label === 'Output')?.lines?.[0];
  return typeof line === 'object' && 'text' in line && line.text === '100.0 tok/s' ? line.title : undefined;
};

test.each([
  ['claude-haiku-4-5', 'cost'],
  ['claude-unpriced-9', 'rate'],
] as const)('a %s subagent row names request time in its speed figure', (model, metric) => {
  const row = toCard(timedAgentTurn(model).turn, false, NOW).agents[0];
  assert.equal(
    row.figures.some((figure) => figure.metric === 'cost'),
    metric === 'cost',
  );
  assert.equal(outputSpeedTitle(row, metric), childRequestTitle(model));
});

test('a Claude subagent row drops its output speed once the subagent times a second model', () => {
  const { turn, child, at } = timedAgentTurn('claude-haiku-4-5');
  assert.equal(outputSpeedTitle(toCard(turn, false, NOW).agents[0], 'cost'), childRequestTitle('claude-haiku-4-5'));
  fs.appendFileSync(
    child,
    timedResponse('claude-sonnet-4-5', true, (second) => at(second + 30), '-second')
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  refreshClaudeAgentFacts([turn], () => readClaudeAgentSpend(child), undefined);
  const row = toCard(turn, false, NOW).agents[0];
  assert.ok(row.figures.some((figure) => figure.metric === 'cost'));
  assert.doesNotMatch(JSON.stringify(row), /tok\/s/);
});

const OUTPUT_RATE = { output: 3_300, milliseconds: 100_000 };
const rowUsage = (over: Partial<Turn['usage']> = {}): Turn['usage'] => ({
  requests: 3,
  input: 1_000,
  cacheWrite1h: 0,
  cacheWrite5m: 0,
  cacheRead: 9_000,
  output: 2_000,
  thinking: 0,
  ...over,
});
const rowSpend = (model: string, over: Partial<Turn['usage']> = {}) => ({ model, usage: rowUsage(over) });
const rateAgent = (over: Partial<TurnAgent> = {}): TurnAgent =>
  agent({
    id: 'rate-child',
    model: 'claude-sonnet-5',
    spendFound: true,
    durationMs: 60_000,
    spend: [rowSpend('claude-sonnet-5')],
    outputRate: OUTPUT_RATE,
    outputRateModel: 'claude-sonnet-5',
    ...over,
  });
const rowOf = (over: Partial<TurnAgent> = {}) => toCard(turn({ agents: [rateAgent(over)] }), false, NOW).agents[0];
const figureOf = (row: ReturnType<typeof rowOf>, metric: string) => row.figures.find((held) => held.metric === metric);
const metricsOf = (row: ReturnType<typeof rowOf>) => row.figures.map((held) => held.metric);

test('a finished subagent row draws its output speed after the duration, and the figure opens the counts', () => {
  const row = rowOf();
  assert.deepEqual(metricsOf(row), ['cost', 'duration', 'rate']);
  const rate = figureOf(row, 'rate')!;
  assert.equal(rate.compactLabel, '33 tok/s');
  assert.equal(rate.name, '33 tok/s output speed');
  assert.equal(rate.record?.heading?.label, '33 tok/s');
  const output = rate.record?.entries.find((entry) => entry.label === 'Output');
  const line = output?.lines?.[0];
  assert.ok(typeof line === 'object' && 'text' in line);
  assert.equal(line.text, '33.0 tok/s', 'the popover line lost its one decimal');
  assert.equal(output?.value, '2,000 tokens');
});

test('a priced Codex subagent row in a Codex turn draws dollars, duration and speed, with the Codex hover', () => {
  const model = 'gpt-5.6-sol';
  const row = toCard(
    turn({
      agent: 'codex',
      agents: [rateAgent({ model, spend: [{ ...rowSpend(model), provider: 'openai' }], outputRateModel: model })],
    }),
    false,
    NOW,
  ).agents[0];
  assert.deepEqual(metricsOf(row), ['cost', 'duration', 'rate']);
  assert.equal(figureOf(row, 'rate')?.compactLabel, '33 tok/s');
  const line = figureOf(row, 'rate')?.record?.entries.find((entry) => entry.label === 'Output')?.lines?.[0];
  assert.ok(typeof line === 'object' && 'title' in line);
  assert.ok(line.title?.includes('Actual output includes reasoning.'), 'the hover lost the Codex wording');
});

test('a rate that rounds to zero reads under one token per second', () => {
  assert.equal(figureOf(rowOf({ outputRate: { output: 1, milliseconds: 10_000 } }), 'rate')?.compactLabel, '<1 tok/s');
});

test('a running subagent row has no speed figure', () => {
  const row = toCard(turn({ finished: false, agents: [rateAgent({ status: 'running', durationMs: null })] }), true, NOW)
    .agents[0];
  assert.equal(metricsOf(row).includes('rate'), false);
});

test('a row or turn with no measured speed follows its price', () => {
  // A priced row holds its counts in the cost figure.
  assert.deepEqual(metricsOf(rowOf({ outputRate: undefined, outputRateModel: undefined })), ['cost', 'duration']);
  // An unpriced row keeps its tokens figure, or trades it for the speed figure when one is measured.
  const unpriced = { model: 'claude-unpriced-9', spend: [rowSpend('claude-unpriced-9')] };
  assert.deepEqual(metricsOf(rowOf({ ...unpriced, outputRate: undefined, outputRateModel: undefined })), [
    'duration',
    'tokens',
  ]);
  const rated = rowOf({ ...unpriced, outputRateModel: 'claude-unpriced-9' });
  assert.deepEqual(metricsOf(rated), ['duration', 'rate']);
  assert.equal(
    figureOf(rated, 'rate')?.record?.entries.find((entry) => entry.label === 'Output')?.value,
    '2,000 tokens',
  );
});

test('an unpriced main agent with a measured speed draws the speed figure alone', () => {
  const { chips } = toCard(
    turn({ model: 'claude-unpriced-9', usage: rowUsage(), outputRate: OUTPUT_RATE }),
    false,
    NOW,
  );
  const speed = chips.find((held) => held.metric === 'rate');
  assert.equal(speed?.label, '33 tok/s');
  assert.ok(speed?.detailList?.entries.length, 'the speed figure lost the counts');
  assert.equal(
    chips.some((held) => held.metric === 'tokens'),
    false,
  );
});

test("the main agent's figure is its output speed, and an unpriced main agent keeps its counts without one", () => {
  const priced = toCard(turn({ usage: rowUsage(), outputRate: OUTPUT_RATE }), false, NOW);
  const chip = priced.chips.find((held) => held.metric === 'rate');
  assert.equal(chip?.label, '33 tok/s');
  assert.ok(chip?.detailList?.entries.length);
  assert.equal(
    toCard(turn({ usage: rowUsage() }), false, NOW).chips.some(
      (held) => held.metric === 'tokens' || held.metric === 'rate',
    ),
    false,
    'a priced turn with no speed drew a token figure',
  );
  // The turn is unpriced even though a child's cost makes a cost figure.
  const unpricedMain = toCard(
    turn({ model: 'claude-unpriced-9', usage: rowUsage(), agents: [rateAgent()] }),
    false,
    NOW,
  );
  assert.ok(unpricedMain.chips.some((held) => held.metric === 'cost'));
  assert.ok(unpricedMain.chips.some((held) => held.metric === 'tokens' && held.label.includes(' in')));
  // An interrupted turn has no rate, and no output means no speed.
  assert.equal(
    toCard(turn({ usage: rowUsage(), outputRate: OUTPUT_RATE, interrupted: true }), false, NOW).chips.some(
      (held) => held.metric === 'rate',
    ),
    false,
  );
  assert.equal(
    toCard(turn({ usage: rowUsage({ output: 0 }), outputRate: OUTPUT_RATE }), false, NOW).chips.some(
      (held) => held.metric === 'rate',
    ),
    false,
  );
});

test('a running main turn draws its speed once a response has finished', () => {
  const running = (over: Partial<Turn>) => turn({ finished: false, usage: rowUsage(), ...over });
  assert.ok(toCard(running({ outputRate: OUTPUT_RATE }), true, NOW).chips.some((held) => held.metric === 'rate'));
  assert.equal(
    toCard(running({}), true, NOW).chips.some((held) => held.metric === 'rate'),
    false,
  );
});

test('a dispatched row keeps its figures', () => {
  const card = dispatchedAgentCard(
    'child',
    'Audit the parser',
    {
      models: [rowSpend('claude-sonnet-5', { requests: 6, input: 300_000, cacheRead: 100_000 })],
      found: true,
      partial: false,
      effort: null,
      outputRate: OUTPUT_RATE,
      outputRateModel: 'claude-sonnet-5',
    },
    'done',
    1,
    60_001,
    0,
    [],
    NOW,
  );
  assert.equal(metricsOf(card).includes('rate'), false);
  assert.equal(figureOf(card, 'cost')?.warnings, undefined);
});

test('the speed figure requires one measured model', () => {
  const haiku = rowSpend('claude-haiku-4-5');
  // Two measured models.
  assert.equal(
    metricsOf(
      rowOf({
        ownModelTiers: [{ model: 'claude-sonnet-5' }, { model: 'claude-haiku-4-5' }],
      }),
    ).includes('rate'),
    false,
  );
  // One measured model and one unmeasured model, read from spend.
  assert.equal(metricsOf(rowOf({ spend: [rowSpend('claude-sonnet-5'), haiku] })).includes('rate'), false);
  // A nested helper's usage is not the child's own model.
  assert.ok(
    metricsOf(
      rowOf({
        spend: [rowSpend('claude-sonnet-5'), haiku],
        ownModelTiers: [{ model: 'claude-sonnet-5' }],
      }),
    ).includes('rate'),
  );
});

// Over the low cached share thresholds on its own.
const LOW_USAGE = { requests: 6, input: 300_000, cacheRead: 100_000, cacheWrite5m: 0 };
// One invocation's writes are over the cache write thresholds. The direct reads keep the child's cached share high.
const INVOCATION_WRITES = rowUsage({ requests: 6, input: 1_000, cacheRead: 100_000, cacheWrite5m: 2_200_000 });
const DIRECT_READS = rowUsage({ requests: 20, input: 0, cacheRead: 20_000_000, output: 100 });
const usagePart = (usage: Turn['usage'], linkedInvocationId?: string) => ({
  model: 'claude-sonnet-5',
  provider: null,
  contextWindow: null,
  contextBand: null,
  inferenceClass: null,
  serviceTier: null,
  usage,
  ...(linkedInvocationId ? { linkedInvocationId } : {}),
});
const writeAgent = (over: Partial<TurnAgent> = {}): TurnAgent =>
  rateAgent({
    spend: [
      {
        model: 'claude-sonnet-5',
        usage: rowUsage({ requests: 26, input: 1_000, cacheRead: 20_100_000, cacheWrite5m: 2_200_000, output: 2_100 }),
        usageParts: [usagePart(DIRECT_READS), usagePart(INVOCATION_WRITES, 'nested')],
      },
    ],
    ...over,
  });
const expiryOf = (
  entries: { childId: string; count?: number; dollars: number | null }[],
  dollars = 0,
): CacheExpiryWarning => ({
  scope: 'cache-expiry',
  gapMs: 60_000,
  dollars,
  status: 'exact',
  children: {
    count: 0,
    longestGapMs: 60_000,
    dollars,
    status: 'exact',
    agents: entries.map((entry) => ({
      count: 2,
      longestGapMs: 60_000,
      status: entry.dollars === null ? ('unknown' as const) : ('exact' as const),
      ...entry,
    })),
  },
});
const expiryRows = (agents: TurnAgent[], expiry: CacheExpiryWarning) =>
  toCard(turn({ agents }), false, NOW, [], null, false, new Set(), [], expiry).agents;

test('a low cached share signs the dollars and names the warning', () => {
  const row = rowOf({ spend: [rowSpend('claude-sonnet-5', LOW_USAGE)] });
  const cost = figureOf(row, 'cost')!;
  assert.deepEqual(cost.warnings, ['low-cache']);
  assert.match(cost.name ?? '', /^\$[\d.]+ spent\. Warning: 25% cached$/);
  // The popover heading keeps the plain amount.
  assert.match(cost.record?.heading?.label ?? '', /^\$[\d.]+ spent$/);
});

test('a child under the low cached share thresholds draws no sign', () => {
  const row = rowOf({ spend: [rowSpend('claude-sonnet-5', { ...LOW_USAGE, requests: 4 })] });
  assert.equal(figureOf(row, 'cost')?.warnings, undefined);
  assert.match(figureOf(row, 'cost')?.name ?? '', /spent$/);
});

// Each case misses one cache write threshold and meets the other two.
for (const [threshold, over] of [
  ['request count', { requests: 4 }],
  ['cache write share', { cacheRead: 2_300_000 }],
  ['cache write cost', { cacheWrite5m: 1_000_000 }],
] as const) {
  test(`a child under the cache write ${threshold} threshold draws no sign and no popover line`, () => {
    const invocation = { ...INVOCATION_WRITES, ...over };
    const row = rowOf({
      spend: [
        {
          model: 'claude-sonnet-5',
          usage: rowUsage({
            requests: DIRECT_READS.requests! + invocation.requests!,
            input: invocation.input,
            cacheRead: DIRECT_READS.cacheRead + invocation.cacheRead,
            cacheWrite5m: invocation.cacheWrite5m,
            output: DIRECT_READS.output + invocation.output,
          }),
          usageParts: [usagePart(DIRECT_READS), usagePart(invocation, 'nested')],
        },
      ],
    });
    const cost = figureOf(row, 'cost')!;
    assert.equal(cost.warnings, undefined);
    assert.deepEqual(cost.record?.cost?.warnings, []);
  });
}

test("a nested invocation's cache write warning signs the row that holds it, and adds its popover line", () => {
  const card = toCard(
    turn({ agents: [writeAgent({ id: 'other', spend: [rowSpend('claude-sonnet-5')] }), writeAgent()] }),
    false,
    NOW,
  );
  const [other, row] = card.agents;
  assert.equal(figureOf(other, 'cost')?.warnings, undefined);
  const cost = figureOf(row, 'cost')!;
  assert.deepEqual(cost.warnings, ['cache-write'], 'the low cached share signed too');
  assert.match(cost.name ?? '', /^\$[\d.]+ spent\. .*went to cache writes$/);
  assert.match(cost.record?.cost?.warnings[0].text ?? '', /went to cache writes$/);
});

test('a row waits for its turn to finish before it signs a cache write', () => {
  const row = toCard(turn({ finished: false, agents: [writeAgent()] }), true, NOW).agents[0];
  assert.equal(figureOf(row, 'cost')?.warnings, undefined);
});

test('cache expiry signs the dollars from one cent and adds its popover line', () => {
  const rows = (dollars: number | null) =>
    expiryRows([rateAgent({ id: 'child-a' })], expiryOf([{ childId: 'child-a', dollars }]))[0];
  const cost = figureOf(rows(0.6), 'cost')!;
  assert.deepEqual(cost.warnings, ['cache-expiry']);
  assert.deepEqual(cost.record?.cost?.warnings, [
    { text: 'Cache expiry affected 2 requests and added $0.60', title: CACHE_EXPIRY_COST_ADDED_HINT },
  ]);
  assert.match(cost.name ?? '', /spent\. Cache expiry affected 2 requests and added \$0\.60$/);
  assert.equal(figureOf(rows(0.004), 'cost')?.warnings, undefined);
  assert.equal(figureOf(rows(0.006), 'cost')?.warnings, undefined, 'a row signed with a sub-cent amount');
  assert.deepEqual(figureOf(rows(0.01), 'cost')?.warnings, ['cache-expiry']);
  assert.equal(figureOf(rows(null), 'cost')?.warnings, undefined);
});

test('an expiry entry signs the first row that names its child, and a row with no match signs nothing', () => {
  // The entry's id matches both subagent rows' `childSessionId`.
  const [first, second] = expiryRows(
    [rateAgent({ id: 'a', childSessionId: 'shared' }), rateAgent({ id: 'b', childSessionId: 'shared' })],
    expiryOf([{ childId: 'shared', dollars: 0.6 }]),
  );
  assert.deepEqual(figureOf(first, 'cost')?.warnings, ['cache-expiry']);
  assert.equal(figureOf(second, 'cost')?.warnings, undefined);
  const expiry = expiryOf([{ childId: 'nested-helper', count: 3, dollars: 2 }], 2);
  const [row] = expiryRows([rateAgent({ id: 'a' })], expiry);
  assert.equal(figureOf(row, 'cost')?.warnings, undefined);
  // The turn total keeps what no row claimed.
  const card = toCard(turn({ agents: [rateAgent({ id: 'a' })] }), false, NOW, [], null, false, new Set(), [], {
    ...expiry,
    children: { ...expiry.children!, count: 3 },
  });
  assert.ok(
    card.chips
      .find((chip) => chip.metric === 'cost')
      ?.warnings?.some((warning) => warning.scope === 'cache-expiry' && warning.children?.count === 3),
  );
});

// The dispatched row's speed names the dispatched session, never a subagent.
const dispatchedRequestTitle = (model: string) =>
  childRequestTitle(model).replace('Only this subagent is timed.', 'Only this dispatched session is timed.');

test('a dispatched Claude session row shows the output speed its own request records measure', () => {
  for (const [model, metric] of [
    ['claude-haiku-4-5', 'cost'],
    ['claude-unpriced-9', 'tokens'],
  ]) {
    const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
    const file = path.join(tempDir('timed-dispatch-'), 'sess.jsonl');
    fs.writeFileSync(
      file,
      timedResponse(model, false, at)
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    assert.equal(readSession(file, 'sess').turns[0].outputRateBasis, 'request', 'the session turn itself is timed');
    const spend = readClaudeAgentSpend(file, [], false);
    const row = dispatchedAgentCard('sess', 'Review the card', spend, 'done', 1000, 65000, 2, [], NOW, 'claude');
    assert.equal(
      row.figures.some((figure) => figure.metric === 'cost'),
      metric === 'cost',
    );
    assert.equal(outputSpeedTitle(row, metric), dispatchedRequestTitle(model));
  }
});

test('a completed child with no billed response is an exact zero', () => {
  const t = turn({
    usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    agents: [agent({ spendFound: true })],
  });
  const card = toCard(t, false, NOW);
  assert.equal(costChip(card), '$5.00');
  assert.match(costDetail(t).join('\n'), /Audit the parser: no billed usage/);
  assert.deepEqual(card.chips.find((chip) => chip.label === '1 subagent')?.detailList, {
    layout: 'agents',
    actions: true,
    heading: { label: '1 subagent in this turn' },
    entries: [{ label: 'Audit the parser', lines: ['Haiku 4.5'] }],
  });
  assert.doesNotMatch(
    card.chips.find((chip) => chip.label === '1 subagent')?.detail ?? '',
    /billed usage|cost unavailable/,
  );
  const chart = card.chips.find((chip) => chip.metric === 'cost')!.detailList!.cost!;
  assert.equal(chart.sections[1].value, '$0');
  assert.equal(chart.sections[1].title, '$0.00, 1 agent');
  assert.deepEqual(chart.tabs[0].parts[1], { rows: [], empty: 'No billed usage' });
  const sibling = agent({
    id: 'priced-sibling',
    spendFound: true,
    spend: [{ model: 'claude-sonnet-5-5', usage: emptyUsage(), recordedCost: 2, costBasis: 'list' }],
  });
  const withSibling = toCard({ ...t, agents: [...t.agents, sibling] }, false, NOW);
  assert.equal(costChip(withSibling), '$7.00');
  const shared = withSibling.chips.find((chip) => chip.metric === 'cost')!.detailList!.cost!;
  assert.equal(shared.sections[1].value, '$2.00');
  assert.equal(shared.sections[1].title, '$2.00, 2 agents');
  assert.deepEqual(shared.split, { main: '71%', delegated: '29%', mainShare: 5 / 7 });
  assert.doesNotMatch(JSON.stringify(shared), /unavailable|priced delegated work|\$2\.00\+/);
});

test('a completed child with an incomplete billed response does not claim no billed usage', () => {
  const t = turn({
    usage: { requests: 1, input: 10_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    agents: [agent({ spendFound: true, spendIncomplete: true })],
  });
  assert.equal(costChip(toCard(t, false, NOW)), '$0.05+');
  assert.match(costDetail(t).join('\n'), /Audit the parser: cost unavailable/);
  assert.doesNotMatch(costDetail(t).join('\n'), /no billed usage/);
});

test('Auto Review child detail uses exact service and inference identities', () => {
  const standard = {
    requests: 1,
    input: 1_000_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 100_000,
    thinking: 0,
  };
  const priority = {
    requests: 1,
    input: 2_000_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 200_000,
    thinking: 0,
  };
  const aggregate = {
    requests: 2,
    input: 3_000_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 300_000,
    thinking: 0,
  };
  const card = toCard(
    turn({
      usage: {
        requests: 0,
        input: 0,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 0,
        cacheRead: 0,
        output: 0,
        thinking: 0,
      },
      agents: [
        agent({
          description: 'Codex Auto Review',
          spendFound: true,
          spend: [
            {
              model: 'codex-auto-review',
              provider: 'openai',
              usage: aggregate,
              usageParts: [
                {
                  model: 'codex-auto-review',
                  provider: 'openai',
                  contextWindow: null,
                  contextBand: null,
                  inferenceClass: 'global',
                  serviceTier: 'standard',
                  usage: standard,
                },
                {
                  model: 'codex-auto-review',
                  provider: 'openai',
                  contextWindow: null,
                  contextBand: null,
                  inferenceClass: 'in-region',
                  serviceTier: 'priority',
                  usage: priority,
                },
              ],
            },
          ],
        }),
      ],
    }),
    false,
    NOW,
  );
  const cost = card.chips.find((chip) => chip.metric === 'cost')!;
  const review = cost.detailList?.entries.find((entry) => entry.label === 'Codex Auto Review');
  assert.equal(review?.value, cost.label);
  assert.match(cost.detail, /Fast-mode price unavailable\./);
});

test('a running child keeps a priced subtotal marked as incomplete', () => {
  // The turn is still running, so the child reads as running rather than as idle.
  const t = turn({
    finished: false,
    agents: [
      agent({
        status: 'running',
        spendFound: true,
        spend: [
          {
            model: 'claude-haiku-4-5',
            usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
          },
        ],
      }),
    ],
  });
  assert.equal(costChip(toCard(t, false, NOW))?.endsWith('+'), true);
  assert.match(
    costDetail(t).join('\n'),
    /Still running\. This is the cost so far\./,
    'the running line says the figure beside it is a subtotal',
  );
});

test('a running child draws its cost and tokens so far as a lower bound, and no commits or files', () => {
  const usage = {
    requests: 18,
    input: 6_000,
    cacheWrite1h: 0,
    cacheWrite5m: 42_000,
    cacheRead: 610_000,
    output: 9_400,
    thinking: 0,
  };
  const artifacts = {
    files: [{ path: 'extension/src/a.ts', added: 10, removed: 2, isNew: false }],
    commits: ['1234567'],
    complete: true,
    revision: 'child-r1',
  };
  const running = { status: 'running', spendFound: true, artifacts };
  // An unfinished child on a finished parent turn is open. Its detail describes recorded usage without claiming the child still runs.

  const cases = [
    ['running', false, 'running', 'Still running. This is the cost so far.'],
    ['async_launched', true, 'no ending recorded', 'This subagent recorded no ending. This is the cost Arc read.'],
  ] as const;
  for (const [status, finished, word, note] of cases) {
    const priced = toCard(
      turn({
        finished,
        endedAt: NOW,
        agents: [agent({ ...running, status, spend: [{ model: 'claude-sonnet-5', usage }] })],
      }),
      !finished,
      NOW,
    ).agents[0];
    assert.equal(priced.stateWord, word);
    assert.deepEqual(
      priced.figures.map((figure) => figure.metric),
      ['cost'],
      status,
    );
    const [cost] = priced.figures;
    assert.match(cost.compactLabel, /^\$[\d.]+\+$/);
    assert.equal(cost.name, `At least ${cost.compactLabel.slice(0, -1)} spent`);
    assert.ok(cost.detail?.includes(note), cost.detail);
    if (finished) {
      assert.equal(priced.state, 'open');
      assert.doesNotMatch(cost.detail ?? '', /Still running/, 'an idle subagent row claims the child still runs');
    }
  }
  // A spend Arc cannot price draws its tokens so far instead, with the same lower-bound mark.
  const unpriced = toCard(
    turn({
      finished: false,
      endedAt: NOW,
      agents: [agent({ ...running, spend: [{ model: 'unknown-model-x', usage }] })],
    }),
    true,
    NOW,
  ).agents[0];
  assert.deepEqual(
    unpriced.figures.map((figure) => [figure.metric, figure.compactLabel, figure.name]),
    [['tokens', '667k+ tokens', 'At least 667k tokens']],
  );
  assert.deepEqual(unpriced.figures[0].record?.footer, ['Still running. This is the usage so far.']);
  // The same unpriced child on a finished parent turn reports recorded usage without claiming continued activity.

  const idle = toCard(
    turn({
      finished: true,
      endedAt: NOW,
      agents: [agent({ ...running, status: 'async_launched', spend: [{ model: 'unknown-model-x', usage }] })],
    }),
    false,
    NOW,
  ).agents[0];
  assert.equal(idle.state, 'open');
  assert.deepEqual(idle.figures[0].record?.footer, ['This subagent recorded no ending. This is the usage Arc read.']);
});

test('an idle subagent with nothing priced says no ending was recorded', () => {
  // An unpriced open child reports its missing ending. costDetail and the card figure use the same turn-based wording.

  const idle = turn({
    finished: true,
    endedAt: NOW,
    usage: { requests: 2, input: 40_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 2_000, thinking: 0 },
    agents: [agent({ status: 'async_launched', tokens: 22_000 })],
  });
  const cost = toCard(idle, false, NOW).chips.find((chip) => chip.metric === 'cost');
  assert.match(cost?.detail ?? '', /This subagent recorded no ending\. No cost is recorded\./);
  assert.doesNotMatch(cost?.detail ?? '', /Still running/, 'the turn cost list claims an idle subagent still runs');
  assert.equal(costDetail(idle).join('\n'), cost?.detail);
});

test('a running child with nothing priced says no cost is recorded yet', () => {
  // An unpriced running child explains that no cost is recorded yet.

  const t = turn({ finished: false, agents: [agent({ status: 'running', tokens: 22_000 })] });
  const detail = costDetail(t).join('\n');
  assert.match(
    detail,
    /Audit the parser: cost unavailable\n {2}22k tokens recorded\n {2}Still running\. No cost is recorded yet\./,
  );
  assert.doesNotMatch(detail, /costs unavailable/, 'the running line repeats the figure it sits under');
});

test('a priced child still contributes when the main model is unknown', () => {
  const t = turn({
    model: 'unknown',
    usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    agents: [
      agent({
        spendFound: true,
        spend: [
          {
            model: 'claude-haiku-4-5',
            usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
          },
        ],
      }),
    ],
  });
  const card = toCard(t, false, NOW);
  assert.equal(costChip(card), '$1.00+');
  assert.match(costDetail(t).join('\n'), /Main agent · unknown: cost unavailable/);
});

test('the cost detail follows the shared usage category order', () => {
  const lines = costDetail(
    turn({
      usage: {
        input: 200,
        cacheWrite1h: 40_000,
        cacheWrite5m: 8000,
        cacheRead: 3_000_000,
        output: 206_000,
        thinking: 120_000,
      },
    }),
  );
  assert.deepEqual(lines, [
    'Estimated total: $7.10',
    '',
    'Cost by usage · Opus 5',
    '  Output: $5.15',
    '  Cached input reads: $1.50 (98% cached)',
    '  Uncached input: <$0.01',
    '  1-hour cache writes: $0.40',
    '  5-minute cache writes: $0.05',
    'Some usage does not record its speed setting.',
    CACHED_INPUT_READ_EXPLANATION,
    'Estimated from API list prices. Your actual charge can differ.',
  ]);
});

test('turn and session cost detail share the exact main-model label', () => {
  const usage = {
    requests: 1,
    input: 100_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: 10_000,
    thinking: 0,
  };
  const usagePart = {
    model: 'gpt-5.5',
    provider: 'openai',
    contextWindow: 1_050_000,
    contextBand: 'short' as const,
    inferenceClass: null,
    serviceTier: null,
    usage,
  };
  const turnChip = toCard(
    turn({
      agent: 'codex',
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      usage,
      usageParts: [usagePart],
    }),
    false,
    NOW,
  ).chips.find((chip) => chip.metric === 'cost')!;
  const sessionChip = sessionCostStats([{ agent: 'codex', role: 'main', ...usagePart }])[0];

  assert.equal(turnChip.detailList?.entries[0].label, sessionChip.detailList?.entries[0].label);
  assert.equal(turnChip.detailList?.entries[0].label, 'Cost by usage · GPT-5.5');

  const unknownUsage = {
    requests: 1,
    input: 1_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: 100,
    thinking: 0,
  };
  const unknownUsagePart = {
    model: null,
    provider: 'openai',
    contextWindow: null,
    contextBand: 'short' as const,
    inferenceClass: null,
    serviceTier: null,
    usage: unknownUsage,
  };
  const combinedUsage = {
    requests: usage.requests + unknownUsage.requests,
    input: usage.input + unknownUsage.input,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: usage.output + unknownUsage.output,
    thinking: 0,
  };
  const mixedTurnChip = toCard(
    turn({
      agent: 'codex',
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      usage: combinedUsage,
      usageParts: [usagePart, unknownUsagePart],
    }),
    false,
    NOW,
  ).chips.find((chip) => chip.metric === 'cost')!;
  const mixedSessionChip = sessionCostStats([
    { agent: 'codex', role: 'main', ...usagePart },
    { agent: 'codex', role: 'main', ...unknownUsagePart },
  ])[0];

  assert.equal(mixedTurnChip.detailList?.entries[0].label, mixedSessionChip.detailList?.entries[0].label);
  assert.equal(mixedTurnChip.detailList?.entries[0].label, 'Cost by usage · GPT-5.5, model not recorded');
});

test('failed calls stay in Activity and out of the header', () => {
  const failed = [1, 2, 3].map((ordinal) => step({ ordinal, status: 'failed' }));
  const failedTurn = turn({
    failures: failed.map((_, index) => ({ tool: 'Bash', message: `exit 1 (${index + 1})` })),
    steps: failed,
    stepCount: failed.length,
    stepKinds: Array(failed.length).fill('commands'),
  });
  const card = toCard(failedTurn, false, NOW);
  const activity = logOf(failedTurn).rows[0];
  assert.equal(
    card.chips.some((chip) => chip.label.includes('tool calls failed')),
    false,
  );
  assert.equal(
    card.marks.some((mark) => mark.id === 'failures'),
    false,
  );
  assert.equal(activity.failed, 3);
  assert.equal(activity.status, 'done', 'failed child calls make the settled group claim a failed outcome');
  assert.equal(activity.figure, '3 failed');
  assert.equal(activity.steps?.filter((row) => row.figure === 'failed').length, 3);
});

test('an interrupted child gives its group an interrupted status independently', () => {
  const activity = logOf(
    turn({
      steps: [step({ ordinal: 1, status: 'interrupted' }), step({ ordinal: 2 })],
      stepCount: 2,
      stepKinds: ['commands', 'commands'],
    }),
  ).rows[0];
  assert.equal(activity.status, 'interrupted');
  assert.equal(activity.failed, 0);
});

test('a card is marked by what its summary declared, from the list it opens with and no other', () => {
  const summary = [
    '**TLDR**',
    '',
    '- \u2705 The batch landed.',
    '- \u2753 One decision is still open.',
    '- \u2705 And a second thing is done.',
    '',
    'Prose, which ends the list above.',
    '',
    '- \u{1F64B} **Your actions** - reload the panel',
    '- \u2753 **Open questions** - none',
  ].join('\n');
  // Opening-list and closing-row marks appear once each in table order.

  assert.deepEqual(
    toCard(turn({ summary }), false, NOW).marks.map((m) => m.id),
    ['needsYou', 'question', 'done'],
  );

  // Settling both closing rows removes the action mark but retains the opening list's question mark.

  const settled = summary
    .replace('**Your actions** - reload the panel', '**Your actions** - none blocking')
    .replace('**Open questions** - none', '**Open questions** - none open');
  assert.deepEqual(
    toCard(turn({ summary: settled }), false, NOW).marks.map((m) => m.id),
    ['question', 'done'],
  );
});

test('a symbol the table does not hold marks nothing, and a variation selector changes nothing', () => {
  // The variation selector leaves the warning mark unchanged.

  assert.deepEqual(markIds({ summary: '- \u26A0\uFE0F This could bite later.' }), ['caveat']);
  assert.deepEqual(markIds({ summary: '- \u26A0 The same thing, written bare.' }), ['caveat']);
  // An unknown symbol creates no mark.

  assert.deepEqual(markIds({ summary: '- \u{1F984} An invented one.' }), []);
  assert.deepEqual(markIds({ summary: '- No symbol at all.' }), []);
  assert.deepEqual(markIds({ summary: '' }), []);
});

test("the rest of a card's marks are worked out from what the turn changed", () => {
  assert.deepEqual(markIds({ files: [changed('c:/repo/docs/architecture.md', 4, 1)] }), ['docs']);
  assert.deepEqual(markIds({ files: [changed('c:/repo/README.md', 4, 1)] }), ['docs']);
  assert.deepEqual(markIds({ files: [changed('c:/repo/extension/src/store.test.ts', 9, 0)] }), ['tests']);
  assert.deepEqual(markIds({ files: [changed('c:/repo/test/hooks-smoke.sh', 9, 0)] }), ['tests']);
  // A backslash separates a path the store wrote, and it names the same directory.
  assert.deepEqual(markIds({ files: [changed('c:\\repo\\docs\\spec.md', 4, 1)] }), ['docs']);
  assert.deepEqual(markIds({ agents: [agent()] }), ['agents']);
  assert.deepEqual(
    markIds({
      commits: [
        {
          sha: '00facf2a',
          subject: 'Add the timeline',
          files: 3,
          added: 12,
          removed: 0,
          at: NOW,
          place: null,
          dir: null,
        },
      ],
    }),
    ['commit'],
  );
  // The removal mark requires a positive removed count at least twice the added count.

  assert.deepEqual(markIds({ files: [changed('c:/repo/a.ts', 5, 40)] }), ['removal']);
  assert.deepEqual(markIds({ files: [changed('c:/repo/a.ts', 30, 40)] }), []);
  assert.deepEqual(markIds({ files: [changed('c:/repo/a.ts', 0, 0)] }), []);
  // The context mark begins at the first context band.

  const window = 1_000_000; // opus-5, which the fixture runs on
  const atShare = (share: number) => markIds({ contextTokens: Math.round(window * share) });
  assert.deepEqual(atShare(CONTEXT_BANDS[0].at), ['context']);
  assert.deepEqual(atShare(CONTEXT_BANDS[0].at - 0.01), []);
  // The context mark uses the printed percentage, matching the figure's band.

  assert.deepEqual(atShare(CONTEXT_BANDS[0].at - 0.0004), ['context']);
  // Shares between the first two thresholds still carry the context mark.

  assert.deepEqual(atShare(CONTEXT_BANDS[1].at - 0.01), ['context']);
  assert.deepEqual(markIds({ contextTokens: 160_000 }), []);
});

test('the spoken name of a card says its marks in words, and carries no pictograph', () => {
  const card = toCard(
    turn({
      summary: '- \u2705 The batch landed.',
      commits: [
        {
          sha: '00facf2a',
          subject: 'Add the timeline',
          files: 3,
          added: 12,
          removed: 0,
          at: NOW,
          place: null,
          dir: null,
        },
      ],
    }),
    false,
    NOW,
  );
  assert.equal(
    card.label,
    'Turn, finished, 5 hours ago, ran in 12m, started 2:32 PM, Claude Opus 5, done, committed. The batch landed.',
  );
  // Accessible card names use mark words instead of pictographs.

  assert.ok(!/\p{Extended_Pictographic}/u.test(card.label), 'the spoken name still carries a pictograph');
  // Recognized symbols leave the headline and remain in card marks.

  assert.equal(card.headline, 'The batch landed.');
  assert.ok(
    card.marks.some((m) => m.character === '\u2705'),
    'the symbol left the headline with nothing carrying it',
  );
  // Unknown symbols remain in the headline because no mark represents them.

  const invented = toCard(turn({ summary: '- \u{1F984} An invented one.' }), false, NOW);
  assert.equal(invented.headline, '\u{1F984} An invented one.');
  assert.deepEqual(invented.marks, []);
});

test('a turn is marked read once it has finished, and a running one or a compaction never is', () => {
  assert.equal(canMarkRead(toCard(turn({ summary: 'Done.' }), false, NOW)), true);
  const running = toCard(turn({ finished: false, endedAt: NOW - 60_000 }), true, NOW);
  assert.equal(running.live, true);
  assert.equal(canMarkRead(running), false);
  assert.equal(canMarkRead(toCompactionCard(compaction(), NOW)), false);
});

test('a card names the section its own menu is matched on, from both of the two axes', () => {
  // Menu section identity combines read-state availability with response-copy availability.

  const finished = toCard(turn({ summary: 'Done.' }), false, NOW);
  assert.equal(turnMenuSection(finished, false), 'arcTurnUnreadSummary');
  assert.equal(turnMenuSection(finished, true), 'arcTurnReadSummary');

  // A running turn copies its response, and a compaction copies its summary, so each has its own section.

  const running = toCard(turn({ finished: false, endedAt: NOW - 60_000, summary: 'Halfway.' }), true, NOW);
  assert.equal(running.live, true, 'the fixture is not a running turn, so it cannot see the rule');
  assert.equal(turnMenuSection(running, false), 'arcTurnSummary');
  assert.equal(turnMenuSection(toCompactionCard(compaction(), NOW), false), 'arcCompactionSummary');

  // A compaction with no summary supplies no turn-menu section.

  assert.equal(turnMenuSection(toCompactionCard(compaction({ summary: '' }), NOW), false), null);

  // A finished turn with a whitespace-only summary retains its read-state menu section.

  const blank = toCard(turn({ summary: '   \n  ' }), false, NOW);
  assert.equal(turnMenuSection(blank, false), 'arcTurnUnread');
  assert.equal(turnMenuSection(blank, true), 'arcTurnRead');

  // Every returned section name belongs to TURN_MENU_SECTIONS.

  const named = new Set(Object.values(TURN_MENU_SECTIONS));
  for (const section of [
    turnMenuSection(finished, false),
    turnMenuSection(finished, true),
    turnMenuSection(running, false),
    turnMenuSection(toCompactionCard(compaction(), NOW), false),
    turnMenuSection(blank, false),
    turnMenuSection(blank, true),
  ]) {
    assert.ok(named.has(section as never), `${section} is not in TURN_MENU_SECTIONS`);
  }
  assert.equal(
    new Set(Object.values(TURN_MENU_SECTIONS)).size,
    6,
    'the table no longer holds six names, so a card lost its own menu section',
  );
});

test('a card carries sessionLabeled only while its session has a label, on every kind of card', () => {
  // The label context is present or absent and never false.
  const finished = toCard(turn({ summary: 'Done.' }), false, NOW);
  assert.equal(turnMenuContext(finished, false, 'body', false, false, true)?.sessionLabeled, true);
  assert.equal('sessionLabeled' in (turnMenuContext(finished, false, 'body', false) ?? {}), false);
  // Selected text keeps both sessionLabeled and arcSelection. Clearing the selection removes arcSelection so the label action can appear.

  assert.equal(turnMenuContext(finished, false, 'body', false, true, true)?.sessionLabeled, true);
  assert.equal(turnMenuContext(finished, false, 'body', false, true, true)?.arcSelection, true);
  assert.equal('arcSelection' in (turnMenuContext(finished, false, 'body', false, false, true) ?? {}), false);
  // A compaction with nothing to copy, mark, or comment on still names its source session.
  const bare = toCompactionCard(compaction({ summary: '' }), NOW);
  assert.deepEqual(turnMenuContext(bare, false, 'body', false), { key: bare.key, session: bare.sessionId });
  assert.deepEqual(turnMenuContext(bare, false, 'body', false, false, true), {
    key: bare.key,
    session: bare.sessionId,
    sessionLabeled: true,
  });
});

test('every turn card that can have a link carries its prompt ID for the menu, and no other card does', () => {
  const linked = (card: Parameters<typeof turnMenuContext>[0], isRead = false) =>
    (['head', 'body'] as const).map((where) => turnMenuContext(card, isRead, where, false)?.arcTurnLink);
  const running = { finished: false, endedAt: NOW - 60_000 };
  for (const of of [{ summary: 'Done.' }, { summary: '' }]) {
    const finished = toCard(turn({ ...of, promptId: 'p1' }), false, NOW);
    assert.deepEqual(linked(finished), ['p1', 'p1']);
    assert.deepEqual(linked(finished, true), ['p1', 'p1']);
    assert.deepEqual(linked(toCard(turn({ ...of, ...running, promptId: 'p1' }), true, NOW)), ['p1', 'p1']);
  }
  // A missing start time is recorded as zero, and a link cannot hold white space in an ID.
  for (const of of [{ promptId: '' }, { promptId: 'p 1' }, { promptId: 'p1', startedAt: 0 }])
    assert.deepEqual(linked(toCard(turn(of), false, NOW)), [undefined, undefined], JSON.stringify(of));
  assert.deepEqual(linked(toCompactionCard(compaction(), NOW)), [undefined, undefined]);
});

test('a card carries its status as a word, for the head row hover', () => {
  // The card supplies a status word for its heading tooltip.

  assert.equal(toCard(turn(), false, NOW).statusWord, 'finished');
  assert.equal(toCard(turn({ finished: false, endedAt: NOW - 60_000 }), true, NOW).statusWord, 'running');
  assert.equal(toCard(turn({ interrupted: true, finished: false }), false, NOW).statusWord, 'stopped by you');
  assert.equal(toCompactionCard(compaction(), NOW).statusWord, 'compaction');
});

test('a compaction says why it ran, what it cost and how long it took', () => {
  const card = toCompactionCard(compaction(), NOW);
  assert.equal(card.kind, 'compaction');
  assert.equal(card.headline, 'Compacted manually. 629k of context became a 14k summary.');
  assert.equal(card.key, 'sess:compact:' + compaction().at);
  assert.equal(card.duration, '2m');
  assert.equal(card.durationWord, CARD_ACTIONS.ranFor);
  assert.equal(card.durationDetail, 'Compacted 3:05 PM');
  // Without an earlier request, the estimate prices 629k cached-input tokens, a 2k uncached instruction, and a 14k output summary.

  assert.deepEqual(
    card.chips.map((c) => c.label),
    ['$0.68'],
  );
  assert.equal(card.chips[0].detail.split('\n')[1], '  631k of context sent · 14k summary written');
  assert.match(card.chips[0].detail, /Claude Code records no usage for a compaction, so this cost is an estimate\./);
  assert.match(card.chips[0].detail, /Estimated from API list prices\. Your actual charge can differ/);
});

test('a compaction card names a refusal trigger and any other recorded trigger', () => {
  assert.equal(
    toCompactionCard(compaction({ trigger: 'refusal' }), NOW).headline,
    'Compacted after a refusal. 629k of context became a 14k summary.',
  );
  assert.equal(
    toCompactionCard(compaction({ trigger: 'scheduled' }), NOW).headline,
    'Compacted (Scheduled). 629k of context became a 14k summary.',
  );
  assert.equal(
    toCompactionCard(compaction({ trigger: '' }), NOW).headline,
    'Compacted. 629k of context became a 14k summary.',
  );
});

test('an idle compaction has its own words and keeps its recorded trigger', () => {
  const card = toCompactionCard(compaction({ trigger: 'manual', idle: true }), NOW);
  const cut = toCompactionCard(compaction({ trigger: '', idle: true }), NOW);
  assert.equal(cut.headline, card.headline, 'an ending that never came');
  assert.equal(card.headline, 'Compacted when idle. 629k of context became a 14k summary.');
  assert.match(card.label, /Compacted when idle\./);
  assert.equal(card.trigger, 'manual');
  assert.deepEqual(sessionCompactionContextDetail([compactionFact({ trigger: 'manual', idle: true })]), {
    entries: [{ label: 'Latest compaction', value: 'When idle' }],
  });
});

test('a compaction that ran because the context filled up says so', () => {
  const card = toCompactionCard(compaction({ trigger: 'auto' }), NOW);
  assert.equal(card.headline, 'Compacted automatically. 629k of context became a 14k summary.');
  assert.equal(
    card.label,
    'Compaction, 4 hours ago, ran in 2m. Compacted automatically. 629k of context became a 14k summary.',
  );
});

test('a compaction with no figures recorded still reads as a sentence', () => {
  const card = toCompactionCard(
    compaction({
      contextBefore: 0,
      contextAfter: 0,
      droppedTokens: 0,
      durationMs: 0,
      trigger: '',
      summary: '',
    }),
    NOW,
  );
  assert.equal(card.headline, 'Compacted.');
  assert.deepEqual(card.chips, []);
});

test('a compaction headline distinguishes which resulting context facts were recorded', () => {
  const sizeOnly = toCompactionCard(compaction({ contextBefore: 0, contextAfter: 14_172, summary: '' }), NOW);
  assert.equal(sizeOnly.headline, 'Compacted manually. The resulting context was 14k.');
  assert.equal(sizeOnly.summary, '');

  const summaryOnly = toCompactionCard(compaction({ contextBefore: 0, contextAfter: 0 }), NOW);
  assert.equal(summaryOnly.headline, 'Compacted manually. The context was replaced by a summary.');
  assert.equal(summaryOnly.summary, '# What carried over');

  const neither = toCompactionCard(compaction({ contextAfter: 0, summary: '' }), NOW);
  assert.equal(neither.headline, 'Compacted manually. 629k of context was compacted.');

  const complete = toCompactionCard(compaction(), NOW);
  assert.equal(complete.headline, 'Compacted manually. 629k of context became a 14k summary.');
});

test('cost is omitted for a model the price table does not know', () => {
  const card = toCard(
    turn({
      model: 'some-other-model',
      usage: { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 1000, output: 500, thinking: 0 },
    }),
    false,
    NOW,
  );
  assert.equal(costChip(card), undefined, 'an unpriced model draws no cost chip');
  assert.deepEqual(
    tokenLines(turn({ usage: { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 } })),
    [],
  );
});

test('cardPrint holds still under the clock and moves with the content', () => {
  // The fixture end time is ahead of the first clock and within the second clock's quiet window.

  const running = turn({
    finished: false,
    endedAt: new Date(2026, 7, 23, 23, 40).getTime(),
    summary: 'Working on it.',
    answers: [{ text: 'The first part is done.', at: new Date(2026, 7, 23, 11, 0).getTime(), stepsBefore: 0 }],
  });
  // Crossing midnight changes clock wording without changing card content.

  const NOON = new Date(2026, 7, 23, 12, 0).getTime();
  const PAST_MIDNIGHT = new Date(2026, 7, 24, 0, 5).getTime();
  const early = toCard(running, true, NOON);
  const late = toCard(running, true, PAST_MIDNIGHT);
  assert.notEqual(early.relative, late.relative, 'the fixture no longer moves the clock wording');
  assert.notEqual(early.absolute, late.absolute, 'the fixture no longer crosses midnight');
  assert.notEqual(early.label, late.label);
  assert.notEqual(early.replies![0].relative, late.replies![0].relative, 'the age of a reply no longer moves');
  assert.equal(
    cardPrint(early),
    cardPrint(late),
    'the clock alone changed the print, so every poll rebuilds every card',
  );
  // Content moves it: a new summary, a status change, and a chip change each rewrite.
  const spoke = toCard(
    turn({ finished: false, endedAt: new Date(2026, 7, 23, 23, 40).getTime(), summary: 'Done differently.' }),
    true,
    NOON,
  );
  assert.notEqual(cardPrint(early), cardPrint(spoke), 'a changed summary reads as unchanged');
  const finished = toCard(turn({ summary: 'Working on it.' }), true, NOON);
  assert.notEqual(cardPrint(early), cardPrint(finished), 'a finished turn reads as still running');
  // The payload fields the host adds on top of the card count as content too.
  const bare = { ...early, summaryHtml: '<p>a</p>' };
  const rendered = { ...early, summaryHtml: '<p>b</p>' };
  assert.notEqual(
    cardPrint(bare),
    cardPrint(rendered),
    'the rendered summary is not compared, so an icon or html change never redraws',
  );
  const dispatched = { ...early, dispatched: [{ description: 'Review the change', state: 'running' }] };
  const completedDispatch = { ...early, dispatched: [{ description: 'Review the change', state: 'done' }] };
  assert.notEqual(
    cardPrint(dispatched),
    cardPrint(completedDispatch),
    'a dispatched session changed without redrawing its parent card',
  );
  // A field the card lacks stringifies as null on both sides rather than throwing.
  assert.equal(cardPrint({}), cardPrint({}));
  // Clock wording inside answer and commit rows does not change the card print.

  const answeredAt = (absolute: string) => ({
    key: 'k',
    earlierAnswers: [{ summary: 'First answer.', at: 5, summaryHtml: '<p>First answer.</p>', absolute }],
  });
  assert.equal(
    cardPrint(answeredAt('2:32 PM')),
    cardPrint(answeredAt('Aug 27 2:32 PM')),
    'the hover clock alone changed the print, so midnight rebuilds every multi-answer card',
  );
  const reworded = {
    key: 'k',
    earlierAnswers: [{ summary: 'Another answer.', at: 5, summaryHtml: '<p>Another answer.</p>', absolute: '2:32 PM' }],
  };
  assert.notEqual(
    cardPrint(answeredAt('2:32 PM')),
    cardPrint(reworded),
    'a changed earlier answer reads as unchanged, so the card on screen goes stale',
  );
  const committedAt = (absolute: string) => ({
    key: 'k',
    commits: [{ sha: '00facf2a', subject: 'Add the timeline', detail: 'Add the timeline', at: 5, absolute }],
  });
  assert.equal(
    cardPrint(committedAt('2:32 PM')),
    cardPrint(committedAt('Aug 27 2:32 PM')),
    'the commit hover clock alone changed the print, so midnight rebuilds every card holding a commit',
  );
  // A branch landing adds a commit row whose absolute time gains a date across midnight.

  const branchMerged = turn({
    commits: [recordCommit('aaaa1111', 'Write it', 0, { head: { kind: 'branch', name: 'topic' } })],
    landings: [recordLanding('bbbb2222', 'Merge topic', 5, 'topic')],
  });
  const beforeMidnight = toCard(branchMerged, false, new Date(2026, 7, 23, 18, 0).getTime());
  const afterMidnight = toCard(branchMerged, false, new Date(2026, 7, 24, 0, 5).getTime());
  assert.notEqual(
    beforeMidnight.commits?.[1]?.absolute,
    afterMidnight.commits?.[1]?.absolute,
    'the fixture no longer crosses midnight',
  );
  assert.equal(beforeMidnight.chips.find((chip) => chip.metric === 'commits')?.detailList?.heading?.fact, '· on topic');
  assert.equal(
    cardPrint(beforeMidnight),
    cardPrint(afterMidnight),
    'the merge time alone changed the print, so midnight rebuilds every card whose branch merged',
  );
  const amended = {
    key: 'k',
    commits: [
      {
        sha: '00facf2a',
        subject: 'Add the timeline',
        detail: 'Add the timeline\n4 files changed',
        at: 5,
        absolute: '2:32 PM',
      },
    ],
  };
  assert.notEqual(
    cardPrint(committedAt('2:32 PM')),
    cardPrint(amended),
    'a changed commit row reads as unchanged, so the row on screen goes stale',
  );
});

test("every field a card carries is either compared or the clock's, and none is both", () => {
  // Turn and compaction payload fields belong to exactly one content or time list.

  const turnPayload = {
    ...toCard(
      turn({
        summary: 'Ran `npm test` and it passed.',
        answers: [{ text: 'Running it.', at: 1, stepsBefore: 0 }],
        origin: 'scheduled',
        finished: false,
      }),
      true,
      NOW,
    ),
    summaryHtml: '<p>s</p>',
    at: 1,
    dispatched: [],
  };
  const compaction = {
    sessionId: 'sess',
    at: NOW - 1000,
    trigger: 'auto' as const,
    summary: 'carried over',
    contextBefore: 100_000,
    contextAfter: 8_000,
    durationMs: 20_000,
    droppedTokens: 100_000,
    model: 'claude-opus-5',
  };
  const compactionPayload = { ...toCompactionCard(compaction, NOW), summaryHtml: '<p>s</p>' };
  for (const [name, payload] of [
    ['turn', turnPayload],
    ['compaction', compactionPayload],
  ] as const) {
    for (const field of Object.keys(payload)) {
      assert.ok(
        CARD_CONTENT_FIELDS.includes(field) || CARD_TIME_FIELDS.includes(field),
        `a ${name} card carries "${field}", which neither list places, so the in-place path ignores it`,
      );
    }
  }
  for (const field of CARD_CONTENT_FIELDS) {
    assert.ok(!CARD_TIME_FIELDS.includes(field), `"${field}" is in both lists`);
    assert.ok(
      field in turnPayload || field in compactionPayload,
      `the content list names "${field}", which no card carries`,
    );
  }
  for (const field of CARD_TIME_FIELDS) {
    assert.ok(
      field in turnPayload || field in compactionPayload,
      `the time list names "${field}", which no card carries`,
    );
  }
});

// Commentary and earlier answers reach the card in chronological order.

test('every message the agent sent while the turn ran reaches the card, oldest first', () => {
  const at = (minutes: number) => new Date(2026, 7, 23, 14, 32 + minutes).getTime();
  const working = turn({
    summary: 'The last word.',
    // Earlier-answer indexes differ from their positions in the chronological message list.

    answers: [
      { stepsBefore: 0, text: 'A first pass, closed.', at: at(2) },
      { stepsBefore: 0, text: 'A second pass, closed.', at: at(5) },
      { stepsBefore: 0, text: 'The last word.', at: at(6) },
    ],
    updates: [
      {
        stepsBefore: 0,
        sourceId: 'u1',
        kind: 'commentary',
        text: 'Reading the parser now.',
        at: at(1),
        status: 'done',
      },
      // Thinking, not a message. It has a row in the log and no place here.
      {
        stepsBefore: 0,
        sourceId: 'u2',
        kind: 'reasoning',
        text: 'The table may be the wrong shape.',
        at: at(3),
        status: 'done',
      },
      {
        stepsBefore: 0,
        sourceId: 'u3',
        kind: 'commentary',
        text: 'The table was wrong. Rewriting it.',
        at: at(4),
        status: 'done',
      },
    ],
  });
  const card = toCard(working, false, NOW);
  assert.deepEqual(
    card.saidMessages.map((m) => m.kind),
    ['commentary', 'answer', 'commentary', 'answer'],
    'the two records are not merged into one run in the order the transcript recorded them',
  );
  assert.deepEqual(
    card.saidMessages.map((m) => m.text),
    [
      'Reading the parser now.',
      'A first pass, closed.',
      'The table was wrong. Rewriting it.',
      'A second pass, closed.',
    ],
    'a message was dropped, reordered, or drawn as another kind of thing',
  );
  assert.deepEqual(
    card.saidMessages.map((m) => m.at),
    [at(1), at(2), at(4), at(5)],
  );
  // The response is the turn's last answer and it is drawn above this section, never in it.
  assert.equal(
    card.saidMessages.some((m) => m.text === 'The last word.'),
    false,
    'the response is repeated inside the section that sits under it',
  );

  // Each message carries clock and absolute timestamp wording.

  assert.deepEqual(
    card.saidMessages.map((m) => m.when),
    ['2:33 PM', '2:34 PM', '2:36 PM', '2:37 PM'],
  );
  assert.deepEqual(
    card.saidMessages.map((m) => m.absolute),
    ['2:33 PM', '2:34 PM', '2:36 PM', '2:37 PM'],
  );

  // Chronological message sorting preserves newest-first earlier-answer indexes used by comment anchors.

  const answers = card.saidMessages.filter((m) => m.kind === 'answer');
  assert.deepEqual(
    answers.map((m) => m.answerIndex),
    [1, 0],
  );
  for (const answer of answers) {
    assert.equal(
      card.earlierAnswers[answer.answerIndex!].summary,
      answer.text,
      'a note written before this section existed now resolves to a different answer',
    );
  }

  // The section name and folded summary count messages and replies.

  assert.equal(card.saidName, 'Said while working, 4 messages, 2 replies');
  assert.equal(card.saidMix, '4 messages, 2 replies');
});

test('the messages are put in clock order, whatever order the two lists arrived in', () => {
  // Answer and update timestamps need not follow source-list order. The displayed message list sorts their combined timestamps.

  const out = toCard(
    turn({
      summary: 'The last word.',
      answers: [
        { stepsBefore: 0, text: 'A first pass, closed.', at: 15 },
        { stepsBefore: 0, text: 'The last word.', at: 30 },
      ],
      updates: [
        { stepsBefore: 0, sourceId: 'u1', kind: 'commentary', text: 'Second thought.', at: 20, status: 'done' },
        { stepsBefore: 0, sourceId: 'u2', kind: 'commentary', text: 'First thought.', at: 10, status: 'done' },
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    out.saidMessages.map((m) => m.text),
    ['First thought.', 'A first pass, closed.', 'Second thought.'],
    'the section is drawn in an order none of the messages were written in',
  );

  // Commentary precedes an answer with the same timestamp.

  const tied = toCard(
    turn({
      summary: 'The last word.',
      answers: [
        { stepsBefore: 0, text: 'A first pass, closed.', at: 15 },
        { stepsBefore: 0, text: 'The last word.', at: 30 },
      ],
      updates: [{ stepsBefore: 0, sourceId: 'u1', kind: 'commentary', text: 'Still reading.', at: 15, status: 'done' }],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    tied.saidMessages.map((m) => m.text),
    ['Still reading.', 'A first pass, closed.'],
    'an answer is drawn above the narration it closed',
  );
});

test('sorting the section renumbers nothing, and leaves the record it was built from alone', () => {
  // Answer timestamps can run backward relative to their source order.
  const backwards = toCard(
    turn({
      summary: 'The last word.',
      answers: [
        { stepsBefore: 0, text: 'Recorded first, stamped later.', at: 40 },
        { stepsBefore: 0, text: 'Recorded second, stamped earlier.', at: 20 },
        { stepsBefore: 0, text: 'The last word.', at: 50 },
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    backwards.saidMessages.map((m) => m.text),
    ['Recorded second, stamped earlier.', 'Recorded first, stamped later.'],
  );
  // Sorting messages preserves the answer indexes assigned by earlierAnswersOf.

  for (const said of backwards.saidMessages) {
    assert.equal(
      backwards.earlierAnswers[said.answerIndex!].summary,
      said.text,
      'the sort renumbered the answers, so every note left on one now names another',
    );
  }

  // earlierAnswers retains newest-first source order independently of displayed message sorting.

  const recorded = toCard(
    turn({
      summary: 'The last word.',
      answers: [
        { stepsBefore: 0, text: 'A first pass, closed.', at: 20 },
        { stepsBefore: 0, text: 'A second pass, closed.', at: 40 },
        { stepsBefore: 0, text: 'The last word.', at: 50 },
      ],
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    recorded.earlierAnswers.map((a) => a.at),
    [40, 20],
    'the record was sorted along with the display list, so a search snippet is cut in a new order',
  );
});

test('the said section counts what it holds, and says nothing about replies it has none of', () => {
  const one = toCard(
    turn({
      updates: [
        {
          stepsBefore: 0,
          sourceId: 'u1',
          kind: 'commentary',
          text: 'Reading the parser now.',
          at: NOW - 1000,
          status: 'done',
        },
      ],
    }),
    false,
    NOW,
  );
  assert.equal(one.saidName, 'Said while working, 1 message');
  assert.equal(one.saidMix, '1 message');
  const answered = toCard(
    turn({
      summary: 'The last word.',
      answers: [
        { stepsBefore: 0, text: 'A first pass, closed.', at: NOW - 2000 },
        { stepsBefore: 0, text: 'The last word.', at: NOW - 1000 },
      ],
    }),
    false,
    NOW,
  );
  assert.equal(answered.saidName, 'Said while working, 1 message, 1 reply');
  // A turn that said nothing draws no section at all, so its head has no counts to carry.
  const quiet = toCard(turn(), false, NOW);
  assert.deepEqual(quiet.saidMessages, []);
  assert.equal(quiet.saidMix, '');
  assert.equal(quiet.saidName, 'Said while working');
});

test('the hover clock on a mid-turn message alone does not rebuild the card', () => {
  // Message tooltip wording changes across midnight without changing the card print.

  const saidAt = (absolute: string) => ({
    key: 'k',
    saidMessages: [
      {
        id: 'answer:5:0',
        kind: 'answer',
        at: 5,
        text: 'A first pass, closed.',
        summaryHtml: '<p>A first pass, closed.</p>',
        when: '2:32 PM',
        absolute,
        answerIndex: 0,
      },
    ],
  });
  assert.equal(
    cardPrint(saidAt('2:32 PM')),
    cardPrint(saidAt('Aug 27 2:32 PM')),
    'the hover clock alone changed the print, so midnight rebuilds every card that said anything',
  );
  const reworded = {
    key: 'k',
    saidMessages: [
      {
        id: 'answer:5:0',
        kind: 'answer',
        at: 5,
        text: 'A second pass, closed.',
        summaryHtml: '<p>A second pass, closed.</p>',
        when: '2:32 PM',
        absolute: '2:32 PM',
        answerIndex: 0,
      },
    ],
  };
  assert.notEqual(
    cardPrint(saidAt('2:32 PM')),
    cardPrint(reworded),
    'a changed mid-turn message reads as unchanged, so the section on screen goes stale',
  );
  // Rendered message HTML changes the card print even when source text stays identical.

  const rerendered = {
    key: 'k',
    saidMessages: [
      {
        ...saidAt('2:32 PM').saidMessages[0],
        summaryHtml: '<p>A first pass, <em>closed</em>.</p>',
      },
    ],
  };
  assert.notEqual(
    cardPrint(saidAt('2:32 PM')),
    cardPrint(rerendered),
    'a message rendered again reads as unchanged, so the section draws the markup it first had',
  );
  // The message clock field remains in the card print.

  const reclocked = {
    key: 'k',
    saidMessages: [{ ...saidAt('2:32 PM').saidMessages[0], when: '2:33 PM' }],
  };
  assert.notEqual(
    cardPrint(saidAt('2:32 PM')),
    cardPrint(reclocked),
    'the time drawn on a message is out of the print, so a card drawn again shows the old one',
  );
  // A narration arriving is content, and the card has to repaint for the reader to see it.
  const grown = {
    key: 'k',
    saidMessages: [
      ...saidAt('2:32 PM').saidMessages,
      {
        id: 'commentary:6:0',
        kind: 'commentary',
        at: 6,
        text: 'Rewriting it.',
        summaryHtml: '<p>Rewriting it.</p>',
        when: '2:33 PM',
        absolute: '2:33 PM',
      },
    ],
  };
  assert.notEqual(
    cardPrint(saidAt('2:32 PM')),
    cardPrint(grown),
    'a message arriving reads as no change, so the section freezes while the turn runs',
  );
});

// Stable message IDs preserve expansion and overflow state across card updates.

test('a mid-turn message keeps one identity, and a message arriving moves nobody else', () => {
  const at = (minutes: number) => new Date(2026, 7, 23, 14, 32 + minutes).getTime();
  const written = (updates: object[], answers: object[]) =>
    saidMessagesOf({ summary: 'The last word.', answers, updates } as Parameters<typeof saidMessagesOf>[0], NOW);
  const closed = [
    { text: 'A first pass, closed.', at: at(4) },
    { text: 'The last word.', at: at(9) },
  ];
  // Two commentary messages with the same timestamp retain distinct IDs.

  const tied = written(
    [
      { sourceId: 'u1', kind: 'commentary', text: 'Reading the parser.', at: at(2), status: 'done' },
      { sourceId: 'u2', kind: 'commentary', text: 'And the lexer beside it.', at: at(2), status: 'done' },
    ],
    [{ text: 'The last word.', at: at(9) }],
  );
  assert.equal(tied.length, 2, 'the fixture no longer draws two messages, so this measures nothing');
  assert.notEqual(tied[0].id, tied[1].id, 'two messages on one stamp share an id, so a press on one opens the other');

  // A newly arrived message with an earlier timestamp preserves existing message IDs.

  const reading = { sourceId: 'u1', kind: 'commentary', text: 'Reading the parser.', at: at(3), status: 'done' };
  const before = written([reading], closed);
  const after = written(
    [{ sourceId: 'u0', kind: 'commentary', text: 'Starting on it.', at: at(1), status: 'done' }, reading],
    closed,
  );
  assert.equal(after.length, before.length + 1, 'the message did not arrive, so this measures nothing');
  for (const was of before) {
    const now = after.find((m) => m.text === was.text);
    assert.equal(
      now?.id,
      was.id,
      `"${was.text}" was renumbered by a message arriving above it, so the reader's press moved to another`,
    );
  }
});

// Zero message timestamps represent unavailable time and produce no visible or tooltip clock.

test('a mid-turn message the record gave no time carries no clock at all', () => {
  const unstamped = saidMessagesOf(
    {
      summary: 'The last word.',
      answers: [
        { stepsBefore: 0, text: 'A first pass, closed.', at: 0 },
        { stepsBefore: 0, text: 'The last word.', at: NOW - 1000 },
      ],
      updates: [
        { stepsBefore: 0, sourceId: 'u1', kind: 'commentary', text: 'Reading the parser.', at: 0, status: 'done' },
      ],
    },
    NOW,
  );
  assert.equal(unstamped.length, 2, 'the fixture no longer carries two unstamped messages');
  assert.deepEqual(
    unstamped.map((m) => m.when),
    ['', ''],
    'a message with no time draws one off the epoch, so the card says the agent spoke in 1969',
  );
  assert.deepEqual(
    unstamped.map((m) => m.absolute),
    ['', ''],
    'the hover on a message with no time reveals a moment off the epoch',
  );
  // And a message the record did stamp keeps the clock it draws.
  const stamped = saidMessagesOf(
    {
      summary: 'The last word.',
      answers: [],
      updates: [
        {
          stepsBefore: 0,
          sourceId: 'u1',
          kind: 'commentary',
          text: 'Reading the parser.',
          at: NOW - 60_000,
          status: 'done',
        },
      ],
    },
    NOW,
  );
  assert.equal(stamped[0].when, '7:59 PM', 'a stamped message lost the clock the meta line draws');
  assert.equal(stamped[0].absolute, '7:59 PM', 'a stamped message lost the moment its hover reveals');
});

test('the reply list holds unmarked answers and reader messages in Activity order', () => {
  const answer = (text: string, stepsBefore: number, at: number, notResponse?: 'repeat-notice') => ({
    text,
    stepsBefore,
    at,
    ...(notResponse ? { notResponse } : {}),
  });
  const message = (text: string, stepsBefore: number, at: number, toReader = true) => ({
    sourceId: text,
    kind: 'commentary' as const,
    text,
    stepsBefore,
    at,
    status: 'done' as const,
    ...(toReader ? { toReader: true as const } : {}),
  });
  // Each entry reads as part, text, time, and whether it is the response.
  type Entry = [string, string, number, boolean];
  const cases: { name: string; of: Partial<Turn>; expected: Entry[]; activity?: string[] }[] = [
    {
      name: 'no reply',
      of: { summary: '', updates: [message('Reading.', 0, 5, false)] },
      expected: [],
    },
    {
      name: 'one reply',
      of: { summary: 'Done.', answers: [answer('Done.', 3, 10)] },
      expected: [['summary', 'Done.', 10, true]],
    },
    {
      name: 'two replies with calls and a typed prompt between them',
      of: {
        summary: 'Second.',
        answers: [answer('First.', 2, 10), answer('Second.', 16, 30)],
        laterPrompts: [{ text: 'And the tests?', stepsBefore: 2, at: 20 }],
      },
      expected: [
        ['answer:0', 'First.', 10, false],
        ['summary', 'Second.', 30, true],
      ],
    },
    {
      name: 'a marked reply keeps its number and stays out',
      of: {
        summary: 'Third.',
        answers: [answer('First.', 0, 10), answer('Again.', 1, 20, 'repeat-notice'), answer('Third.', 4, 30)],
      },
      expected: [
        ['answer:1', 'First.', 10, false],
        ['summary', 'Third.', 30, true],
      ],
    },
    {
      name: 'a completion that repeats an older answer',
      of: { summary: 'A', answers: [answer('A', 0, 10), answer('B', 1, 20)] },
      expected: [
        ['answer:1', 'A', 10, false],
        ['answer:0', 'B', 20, false],
        ['summary', 'A', 0, true],
      ],
    },
    {
      name: 'a reader message before the final answer',
      of: {
        summary: 'Done.',
        answers: [answer('Done.', 5, 30)],
        updates: [message('Told you.', 2, 10)],
      },
      expected: [
        ['said:commentary:10:0', 'Told you.', 10, false],
        ['summary', 'Done.', 30, true],
      ],
    },
    {
      name: 'a reader message after the final answer',
      of: {
        summary: 'Done.',
        answers: [answer('Done.', 1, 10)],
        updates: [message('Told you.', 1, 20)],
      },
      expected: [
        ['summary', 'Done.', 10, true],
        ['said:commentary:20:0', 'Told you.', 20, false],
      ],
    },
    {
      name: 'a reader message alone, beside ordinary narration of the same time',
      of: {
        summary: '',
        updates: [message('Reading.', 0, 10, false), message('Told you.', 0, 10)],
      },
      expected: [['said:commentary:10:1', 'Told you.', 10, false]],
    },
    {
      name: 'equal times',
      of: {
        summary: 'Done.',
        answers: [answer('First.', 1, 10), answer('Done.', 1, 10)],
        updates: [message('Told you.', 1, 10)],
      },
      expected: [
        ['said:commentary:10:0', 'Told you.', 10, false],
        ['answer:0', 'First.', 10, false],
        ['summary', 'Done.', 10, true],
      ],
    },
    {
      name: 'a typed prompt tied with a reader message',
      of: {
        summary: 'Done.',
        answers: [answer('First.', 1, 10), answer('Done.', 3, 30)],
        laterPrompts: [{ text: 'And the tests?', stepsBefore: 1, at: 10 }],
        updates: [message('Reading.', 1, 10, false), message('Told you.', 1, 10)],
      },
      expected: [
        ['said:commentary:10:1', 'Told you.', 10, false],
        ['answer:0', 'First.', 10, false],
        ['summary', 'Done.', 30, true],
      ],
      activity: ['You asked: And the tests?', 'said:commentary:10:0', 'said:commentary:10:1', 'answer:0', 'summary'],
    },
    {
      name: 'a clock that runs backward follows the recorded place',
      of: { summary: 'Second.', answers: [answer('First.', 1, 30), answer('Second.', 4, 20)] },
      expected: [
        ['answer:0', 'First.', 30, false],
        ['summary', 'Second.', 20, true],
      ],
    },
  ];
  for (const { name, of, expected, activity } of cases) {
    const source = turn({ answers: [], updates: [], ...of });
    const replies = repliesOf(source, NOW);
    assert.deepEqual(
      replies.map((reply) => [reply.part, reply.text, reply.at, reply.response]),
      expected,
      name,
    );
    assert.equal(new Set(replies.map((reply) => reply.id)).size, replies.length, `${name}: two entries share an id`);
    const card = toCard(source, false, NOW);
    const rows = card.activity.filter((row) => row.kind === 'message');
    // A response that stands alone gets no list and no row.
    const listed = replies.some((reply) => !reply.response) ? replies : [];
    assert.deepEqual(
      card.replies,
      listed.length ? listed.map(({ text: _text, response: _response, ...reply }) => reply) : undefined,
      name,
    );
    // Activity holds one line for every listed entry with a recorded place, in the order of the list.
    assert.deepEqual(
      rows.filter((row) => row.brief).map((row) => [row.id, row.line, row.text]),
      listed.filter((reply) => reply.id !== 'summary').map((reply) => [reply.id, reply.text, undefined]),
      name,
    );
    if (activity)
      assert.deepEqual(
        card.activity.flatMap((row) =>
          row.kind === 'ask'
            ? [row.line]
            : row.kind === 'message'
              ? [replies.find((reply) => reply.id === row.id)?.part ?? `said:${row.id}`]
              : [],
        ),
        activity,
        name,
      );
    // Each row counts once as a message. The reply count holds the earlier answers alone.
    const count = (size: number, one: string, many: string) => (size ? [`${size} ${size === 1 ? one : many}`] : []);
    assert.deepEqual(
      card.activityCounts,
      [...count(rows.length, 'message', 'messages'), ...count(card.earlierAnswers.length, 'reply', 'replies')],
      name,
    );
  }
});

test('an empty reply keeps its row, place and comment anchor and stays out of the counts', () => {
  const marks = ['no-response-requested', 'repeat-notice', 'after-handback'] as const;
  const cards = marks.map((notResponse) => {
    const source = turn({
      summary: 'Third.',
      answers: [
        { text: 'First.', stepsBefore: 0, at: 10 },
        { text: 'No response requested.', stepsBefore: 1, at: 20, notResponse },
        { text: 'Third.', stepsBefore: 4, at: 30 },
      ],
      laterPrompts: [{ text: 'And the tests?', stepsBefore: 2, at: 25 }],
      stepCount: 4,
    });
    return toCard(source, false, NOW);
  });
  const [empty, ...others] = cards;
  for (const other of others) {
    // The mark is the only difference between the rows.
    assert.deepEqual(
      empty.activity.map(({ emptyReply: _mark, ...row }) => row),
      other.activity,
    );
    assert.deepEqual(other.activityCounts, ['3 messages', '2 replies']);
    assert.match(other.activityName, /^Activity, 3 messages, 2 replies, 4 steps/);
  }
  assert.deepEqual(
    empty.activity.filter((row) => row.emptyReply).map((row) => [row.text, row.answerIndex]),
    [['No response requested.', 0]],
  );
  assert.deepEqual(empty.activityCounts, ['2 messages', '1 reply']);
  assert.match(empty.activityName, /^Activity, 2 messages, 1 reply, 4 steps/);
});

test('the Activity line of a listed reply is its first line as plain text', () => {
  for (const [text, line] of [
    ['## The parser is done\n\nIt walks a table.', 'The parser is done'],
    ['| File | Lines |\n| --- | --- |\n| a.ts | 4 |', '| File | Lines |'],
    ['```sh\nnpm test\n```\nIt passed.', 'npm test'],
    ['See [the **plan**](docs/plan.md) first.\nThen build.', 'See the plan first.'],
    ['## Summary', 'Summary'],
    ['```\n```\n\n- **Result:**', 'Result:'],
  ]) {
    const card = toCard(
      turn({
        summary: 'Done.',
        answers: [
          { text, at: NOW - 60_000, stepsBefore: 0 },
          { text: 'Done.', at: NOW, stepsBefore: 2 },
        ],
      }),
      false,
      NOW,
    );
    const [row] = card.activity.filter((entry) => entry.brief);
    assert.equal(row.line, line);
    assert.equal(row.summaryHtml, undefined);
    // The hover of the row gives its time. The line in the response gives its age.
    assert.deepEqual([row.when, row.absolute], [undefined, '7:59 PM']);
    assert.deepEqual([card.replies![0].relative, card.replies![0].absolute], ['1 min ago', '7:59 PM']);
  }
});

test('a message sent to the reader joins the response and changes no state', () => {
  const asks = 'The build is blocked.\n\nOpen questions:\n\n- Which port should it use?';
  for (const [state, of] of [
    ['running', { finished: false, endedAt: NOW - 1000 }],
    ['stopped', { finished: false, interrupted: true }],
    ['finished', { finished: true, summary: 'Done.', answers: [{ text: 'Done.', at: NOW - 100, stepsBefore: 1 }] }],
  ] as [string, Partial<Turn>][]) {
    const card = (toReader: boolean) =>
      toCard(
        turn({
          agent: 'codex',
          summary: '',
          answers: [],
          ...of,
          updates: [
            {
              sourceId: 'told',
              kind: 'commentary',
              text: asks,
              at: NOW - 500,
              stepsBefore: 0,
              status: 'done',
              ...(toReader ? { toReader: true } : {}),
            },
          ],
        }),
        true,
        NOW,
      );
    const marked = card(true);
    const plain = card(false);
    assert.equal(marked.replies?.[0].part, `said:${marked.saidMessages[0].id}`, state);
    assert.equal(plain.replies, undefined, state);
    // The list, the row that repeats it and the message count are the whole difference.
    const { replies: _replies, activity: _activity, ...rest } = marked;
    const { activity: _plainActivity, ...before } = plain;
    const counts = ['activityCounts', 'activityName', 'toolMix'] as const;
    for (const name of counts) {
      if (state === 'finished') delete (rest as Partial<TurnCard>)[name];
      if (state === 'finished') delete (before as Partial<TurnCard>)[name];
    }
    assert.deepEqual(rest, before, state);
  }
});

test('a card leads with latest activity and carries its start on the duration hover', () => {
  const card = toCard(turn({ startedAt: NOW - 5 * 60_000, endedAt: NOW - 60_000 }), false, NOW);
  assert.equal(card.relative, '5 mins ago');
  assert.equal(card.absolute, '7:55 PM');
  assert.equal(card.lastRelative, '1 min ago');
  assert.equal(card.lastAbsolute, '7:59 PM');
  assert.equal(card.duration, '4m');
  assert.equal(card.durationDetail, 'Started 7:55 PM');
  const cc = toCompactionCard(compaction(), NOW);
  assert.equal(cc.relative, '4 hours ago'); // 3:05 PM to the 8:00 PM "now"
  assert.equal(cc.absolute, '3:05 PM');
});

test('a turn that did work and changed no files says so, in every status but a running one', () => {
  const chipLabels = (card: TurnCard) => card.chips.map((c) => c.label);
  // Finished, failed, interrupted, and stopped turns all expose the no-file-change figure when their file list is empty.

  for (const [status, card] of [
    ['done', toCard(turn({ summary: 'Read the parser.', toolUses: 1 }), false, NOW)],
    ['failed', toCard(turn({ error: 'Overloaded.', toolUses: 1 }), false, NOW)],
    ['interrupted', toCard(turn({ finished: false, interrupted: true, toolUses: 1 }), false, NOW)],
    ['stopped', toCard(turn({ finished: false, toolUses: 1 }), false, NOW)],
  ] as [string, TurnCard][]) {
    assert.equal(card.status, status, `the ${status} fixture is not a ${status} turn`);
    assert.ok(chipLabels(card).includes('no file changes'), `a ${status} turn should say it changed nothing`);
  }
  // Running turns omit the no-file-change figure.

  const running = toCard(turn({ finished: false, endedAt: NOW - 60_000 }), true, NOW);
  assert.equal(running.status, 'running', 'the fixture must be a running turn');
  assert.ok(!chipLabels(running).includes('no file changes'));
  // And a turn that did change files says how many, not that there were none.
  const edited = toCard(
    turn({
      files: [{ path: 'c:/repo/a.ts', added: 3, removed: 1, isNew: false, edits: [] }],
    }),
    false,
    NOW,
  );
  assert.ok(!chipLabels(edited).includes('no file changes'));
  assert.ok(chipLabels(edited).includes('1 file'));
  // A turn where nothing happened has no files figure: no tool calls, subagents, commits, or output.
  const failedEarly = toCard(turn({ error: 'Credit balance is too low' }), false, NOW);
  assert.equal(failedEarly.status, 'failed', 'the fixture must be a failed turn');
  assert.ok(!failedEarly.chips.some((chip) => chip.metric === 'files'));
  // A turn whose only work is a subagent, or only a commit, keeps the figure.
  const agentOnly = toCard(turn({ summary: 'Delegated.', agents: [subagent()] }), false, NOW);
  assert.ok(
    chipLabels(agentOnly).includes('no file changes'),
    'a turn with only a subagent should say it changed nothing',
  );
  const commitOnly = toCard(
    turn({ summary: 'Committed.', commits: [recordCommit('abc1234', 'Record the change', 0)] }),
    false,
    NOW,
  );
  assert.ok(
    chipLabels(commitOnly).includes('no file changes'),
    'a turn with only a commit should say it changed nothing',
  );
  // A turn that recorded output tokens keeps the figure.
  const answered = toCard(turn({ summary: 'Answered.', usage: { ...turn().usage, output: 50 } }), false, NOW);
  assert.ok(chipLabels(answered).includes('no file changes'));
  const emptyDetail = toCard(turn({ summary: 'Read the parser.', toolUses: 1 }), false, NOW).chips.find(
    (chip) => chip.label === 'no file changes',
  )!.detail;
  assert.match(emptyDetail, /Changes outside edit tools/);
  assert.match(emptyDetail, /Delegated changes/);
  assert.match(emptyDetail, /Changes in scratch directories/);
});

test('a path is drawn and announced with forward slashes, and acted on as it was recorded', () => {
  // Visible and spoken paths use forward slashes independently of their recorded spelling.

  const inside = 'c:\\repo\\src\\store.ts';
  const outside = 'c:\\Users\\dev\\AppData\\Local\\Temp\\scratch\\notes.md';
  const card = toCard(
    turn({
      files: [
        { path: inside, added: 3, removed: 1, isNew: false, edits: [] },
        { path: outside, added: 1, removed: 0, isNew: true, edits: [] },
      ],
    }),
    false,
    NOW,
    ['c:/repo'],
  );

  // Workspace file rows use basename labels and a normalized full path for their tooltip.

  assert.deepEqual(
    [card.files[0].name, card.files[0].lead, card.files[0].label],
    ['store.ts', undefined, 'File store.ts'],
  );
  assert.equal(card.files[0].shownPath, 'c:/repo/src/store.ts');

  // A whole-path row: the directory, the filename, the spoken name and the hover.
  assert.equal(card.files[1].lead, 'c:/Users/dev/AppData/Local/Temp/scratch/');
  assert.equal(card.files[1].name, 'notes.md');
  assert.equal(card.files[1].label, 'File c:/Users/dev/AppData/Local/Temp/scratch/notes.md, new');
  assert.equal(card.files[1].shownPath, 'c:/Users/dev/AppData/Local/Temp/scratch/notes.md');

  // The card retains the recorded path separately for file actions.

  assert.deepEqual(
    card.files.map((f) => f.path),
    [inside, outside],
  );

  // Colliding basename labels use normalized directory suffixes.

  const collide = toCard(
    turn({
      files: [
        { path: 'c:\\repo\\a\\index.ts', added: 1, removed: 0, isNew: false, edits: [] },
        { path: 'c:/repo/b/index.ts', added: 1, removed: 0, isNew: false, edits: [] },
      ],
    }),
    false,
    NOW,
    ['c:/repo'],
  );
  assert.deepEqual(
    collide.files.map((f) => f.label),
    ['File a/index.ts', 'File b/index.ts'],
  );
  assert.deepEqual(
    collide.files.map((f) => f.path),
    ['c:\\repo\\a\\index.ts', 'c:/repo/b/index.ts'],
  );
});

test('a commit made in a worktree of this repository is not read as another repository', () => {
  const made = (over: Partial<TurnCommit> = {}): TurnCommit => ({
    sha: 'abc1234',
    subject: 'Note the run',
    files: 3,
    added: 12,
    removed: 1,
    at: NOW,
    place: null,
    dir: null,
    ...over,
  });

  // A linked worktree remains part of the same repository and receives a worktree location label.

  const card = commitCard(
    made({
      place: { kind: 'worktree', dir: 'C:/Users/dev/arc-worktrees/usage-model-bucket' },
      head: { kind: 'branch', name: 'feat/usage-model-bucket' },
    }),
    NOW,
  );
  assert.equal(card.where, 'in worktree usage-model-bucket');
  assert.equal(card.detail, 'Note the run\n3 files changed');
  // The branch and worktree directory remain separate fields.

  assert.equal(card.branch, 'feat/usage-model-bucket');
  if (card.where === null) {
    assert.fail('the worktree label is missing');
  }
  assert.doesNotMatch(card.where, /feat/);
  // A directory written with backslashes draws in the one spelling the panel uses.
  const backslashed = commitCard(
    made({ place: { kind: 'worktree', dir: 'C:\\Users\\dev\\arc-worktrees\\usage-model-bucket' } }),
    NOW,
  );
  assert.equal(backslashed.where, 'in worktree usage-model-bucket');
  assert.equal(backslashed.detail, 'Note the run\n3 files changed');
});

test('the tree the worktrees came from is not called a worktree', () => {
  const made = (over: Partial<TurnCommit> = {}): TurnCommit => ({
    sha: 'abc1234',
    subject: 'Note the run',
    files: 3,
    added: 12,
    removed: 1,
    at: NOW,
    place: null,
    dir: null,
    ...over,
  });

  // The main checkout of the same repository receives a main-tree label.

  const main = 'C:/Users/dev/Projects/work/arc';
  const card = commitCard(made({ place: { kind: 'maintree', dir: main } }), NOW);
  assert.equal(card.where, 'in the main checkout');
  assert.equal(card.detail, 'Note the run\n3 files changed');
  if (card.where === null) {
    assert.fail('the main-tree label is missing');
  }
  assert.doesNotMatch(card.where, /worktree/);

  // An unknown location kind supplies no location wording.

  const unknown = commitCard(
    made({ place: { kind: 'somewhere-new', dir: main } as unknown as TurnCommit['place'] }),
    NOW,
  );
  assert.equal(unknown.where, null);
  assert.equal(unknown.detail, 'Note the run\n3 files changed');
});

test('a commit row says which repository it landed in, and only when that is not this one', () => {
  const made = (over: Partial<TurnCommit> = {}): TurnCommit => ({
    sha: 'abc1234',
    subject: 'Note the run',
    files: 3,
    added: 12,
    removed: 1,
    at: NOW,
    place: null,
    dir: null,
    ...over,
  });

  // A workspace commit without location evidence adds no location label.

  const here = commitCard(made(), NOW);
  assert.deepEqual([here.branch, here.headKind, here.repository], [null, null, null]);
  assert.equal(here.where, null);
  assert.equal(here.detail, 'Note the run\n3 files changed');
  // Another repository uses its directory basename as the location label and its full path in the tooltip.

  const away = commitCard(made({ place: { kind: 'named', dir: 'C:/Users/dev/Projects/side-repo' } }), NOW);
  assert.equal(away.where, 'in side-repo');
  assert.equal(away.detail, 'Note the run\n3 files changed\nin C:/Users/dev/Projects/side-repo');
  const branch = commitCard(made({ head: { kind: 'branch', name: 'main' } }), NOW);
  assert.deepEqual([branch.branch, branch.headKind], ['main', 'branch']);
  // The group heading owns the branch, so the hover does not repeat it.
  assert.doesNotMatch(branch.detail, /on main/);
  const detached = commitCard(made({ head: { kind: 'detached' } }), NOW);
  assert.deepEqual([detached.branch, detached.headKind], [null, 'detached']);
  // Nested repositories use workspace-relative names. Outside repositories use directory basenames. Repository identity distinguishes a nested repository without separate location evidence.

  const repository = (place: TurnCommit['place'], root: string, own: boolean) =>
    commitCard(
      made({
        place,
        repository: { key: `${root}/.git`, root, own },
      }),
      NOW,
      null,
      null,
      ['C:/Users/dev/Projects/arc'],
    ).repository;
  assert.deepEqual(repository(null, 'C:/Users/dev/Projects/arc/.claude/plans', false), {
    key: 'C:/Users/dev/Projects/arc/.claude/plans/.git',
    name: '.claude/plans',
    own: false,
  });
  assert.deepEqual(
    repository({ kind: 'named', dir: 'C:/Users/dev/Projects/side-repo' }, 'C:/Users/dev/Projects/side-repo', false),
    { key: 'C:/Users/dev/Projects/side-repo/.git', name: 'side-repo', own: false },
  );
  assert.equal(repository(null, 'C:/Users/dev/Projects/arc', true)?.own, true);
  assert.equal(repository({ kind: 'worktree', dir: 'C:/Users/dev/trees/x' }, 'C:/Users/dev/trees/x', true)?.own, true);
  // Repository location labels and tooltip paths accept backslash spelling.

  const backslashed = commitCard(made({ place: { kind: 'named', dir: 'C:\\Users\\dev\\Projects\\side-repo' } }), NOW);
  assert.equal(backslashed.where, 'in side-repo');
  assert.equal(backslashed.detail, 'Note the run\n3 files changed\nin C:/Users/dev/Projects/side-repo');
  // An ambiguous repository location keeps generic wording and explains the ambiguity in its tooltip.

  const elsewhere = commitCard(made({ place: { kind: 'unnamed' } }), NOW);
  assert.equal(elsewhere.where, 'in another repository');
  assert.equal(
    elsewhere.detail,
    'Note the run\n3 files changed\nIn another repository. The command committed to more than one, and Arc cannot tell which.',
  );
  // Ambiguous repository detail names no directory.
  if (elsewhere.where === null) {
    assert.fail('the other-repository label is missing');
  }
  assert.doesNotMatch(elsewhere.where, /[/\\]/);
  assert.doesNotMatch(elsewhere.detail, /[/\\]/);
  // Absent commit statistics add no file-count line.

  const quiet = commitCard(
    made({ files: null, added: null, removed: null, place: { kind: 'named', dir: 'C:/Users/dev/Projects/side-repo' } }),
    NOW,
  );
  assert.equal(quiet.detail, 'Note the run\nin C:/Users/dev/Projects/side-repo');
  assert.equal(commitCard(made({ files: null, added: null, removed: null }), NOW).detail, 'Note the run');
  assert.equal(
    commitCard(made({ files: null, added: null, removed: null, place: { kind: 'unnamed' } }), NOW).detail,
    'Note the run\nIn another repository. The command committed to more than one, and Arc cannot tell which.',
  );
  // One file changed is one file, not one files.
  assert.equal(commitCard(made({ files: 1 }), NOW).detail, 'Note the run\n1 file changed');
  // The figures and the commit time travel through unchanged.
  assert.deepEqual([away.sha, away.added, away.removed, away.at], ['abc1234', 12, 1, NOW]);
});

test('a worktree named for its branch draws the branch alone, and the hover keeps the time', () => {
  const made = (over: Partial<TurnCommit> = {}): TurnCommit => ({
    sha: 'abc1234',
    subject: 'Note the run',
    files: 3,
    added: 12,
    removed: 1,
    at: NOW,
    place: null,
    dir: null,
    ...over,
  });
  const dir = 'C:/Users/dev/arc-worktrees/turn-card-density';
  // The worktree repeats the branch name, so the row says the branch once.
  const same = commitCard(
    made({ place: { kind: 'worktree', dir }, head: { kind: 'branch', name: 'turn-card-density' } }),
    NOW,
  );
  assert.equal(same.branch, 'turn-card-density');
  assert.equal(same.where, null);
  // A name that differs, a detached head and a repository of the same name all keep the place.
  const differs = commitCard(
    made({ place: { kind: 'worktree', dir }, head: { kind: 'branch', name: 'feat/turn-card-density' } }),
    NOW,
  );
  assert.equal(differs.where, 'in worktree turn-card-density');
  assert.equal(
    commitCard(made({ place: { kind: 'worktree', dir }, head: { kind: 'detached' } }), NOW).where,
    'in worktree turn-card-density',
  );
  assert.equal(
    commitCard(made({ place: { kind: 'named', dir }, head: { kind: 'branch', name: 'turn-card-density' } }), NOW).where,
    'in turn-card-density',
  );
  // Commit absolute time stays separate from detail text so clock wording does not change the card print.

  const lastWeek = NOW - 7 * 86_400_000;
  const old = commitCard(made({ at: lastWeek }), NOW);
  assert.equal(old.absolute, formatWhen(lastWeek, NOW));
  assert.match(old.absolute, /^[A-Z][a-z]{2} \d+ /);
  assert.equal(old.detail, 'Note the run\n3 files changed');
});

test('a landing row carries the branch it merged and the branch it moved', () => {
  const landed = (over: Partial<TurnLanding> = {}): TurnLanding => ({
    id: 'merge-1:landing-1',
    sha: '1ede4cb1',
    subject: 'Bundle the panel script from a TypeScript entry',
    from: 'panel-ts/ui-1',
    head: { kind: 'branch', name: 'main' },
    mergedBranch: 'panel-ts/ui-1',
    at: NOW,
    place: null,
    dir: 'C:/Users/dev/Projects/arc',
    ...over,
  });
  const card = landingCard(landed());
  assert.equal(card.sha, '1ede4cb1');
  assert.equal(card.kind, 'landing');
  assert.equal(card.subject, 'Bundle the panel script from a TypeScript entry');
  assert.equal(card.mergedBranch, 'panel-ts/ui-1');
  assert.equal(card.landingTarget, 'main');
  // A landing row groups under the branch whose head moved.
  assert.deepEqual([card.branch, card.headKind], ['main', 'branch']);
  assert.equal(card.detail, 'Bundle the panel script from a TypeScript entry');
  assert.equal(commitRowSpoken(card), `, merged into main ${card.absolute}`);
  assert.equal(
    commitRowTitle(card),
    `Bundle the panel script from a TypeScript entry\nMerged into main at ${card.absolute}, as 1ede4cb1, from panel-ts/ui-1.`,
  );
  const unexplained = landingCard(landed({ mergedBranch: null }));
  assert.equal(unexplained.mergedBranch, null);
  assert.match(commitRowTitle(unexplained), /as 1ede4cb1\. The record does not say which branch it came from\.$/);
  assert.doesNotMatch(commitRowTitle(card), /Committed/);
  // A landing changes no files, so it carries no counts.
  assert.deepEqual([card.added, card.removed], [null, null]);
  assert.equal(card.at, NOW);
  assert.equal(card.dir, 'C:/Users/dev/Projects/arc');
});

test('a landing reaches the card beside the commits, in the order it happened', () => {
  const one = turn({
    commits: [
      {
        sha: 'aaaa1111',
        subject: 'Write it',
        head: null,
        files: 1,
        added: 1,
        removed: 0,
        at: NOW - 60_000,
        place: null,
        dir: 'c:/repo',
      },
    ],
    landings: [
      {
        id: 'merge-1:landing-1',
        sha: 'bbbb2222',
        subject: 'Write it',
        from: 'topic',
        head: { kind: 'branch', name: 'main' },
        at: NOW - 30_000,
        place: null,
        dir: 'c:/repo',
      },
    ],
  });
  const card = toCard(one, false, NOW, ['c:/repo']);
  assert.deepEqual(
    card.commits.map((c) => c.kind),
    ['commit', 'landing'],
  );
  const chip = card.chips.find((c) => c.metric === 'commits');
  assert.equal(chip?.label, '1 commit\u00a0· 1 merged', 'the landing is named beside the commit figure');
  assert.equal(
    card.chips.some((c) => c.metric === 'landings'),
    false,
    'the landing rides the commits chip rather than a chip of its own',
  );
  assert.deepEqual(
    chip?.detailList?.entries?.map((entry) => entry.value),
    ['Write it', 'merged into main'],
    'the popover lists both rows in the order they happened',
  );
  assert.notEqual(card.commits[0].key, card.commits[1].key);
});

test('a landing-only turn says it landed and claims no commit', () => {
  const card = toCard(
    turn({
      landings: [
        {
          id: 'merge-1:landing-1',
          sha: 'bbbb2222',
          subject: 'Write it',
          from: 'topic',
          head: { kind: 'branch', name: 'main' },
          at: NOW,
          place: null,
          dir: 'c:/repo',
        },
      ],
    }),
    false,
    NOW,
  );
  const chip = card.chips.find((c) => c.metric === 'commits');
  assert.equal(chip?.label, '1 merged', 'a turn that wrote no commit never says it wrote one');
  // One group, the branch that moved, so the heading names it beside the figure.
  assert.equal(chip?.detailList?.heading?.fact, '· on main');
  assert.equal(chip?.focusable, true);
  assert.equal(card.commits.filter((row) => row.kind === 'commit').length, 0);
  assert.equal(card.commits.filter((row) => row.kind === 'landing').length, 1);
});

test('a card names its file rows from the folders it was handed', () => {
  const files = [
    { path: 'c:/repo/src/store.ts', added: 3, removed: 1, isNew: false, edits: [] },
    { path: 'c:/Users/dev/AppData/Local/Temp/scratch/notes.md', added: 1, removed: 0, isNew: true, edits: [] },
  ];
  const held = toCard(turn({ files }), false, NOW, ['c:/repo']);
  assert.deepEqual(
    held.files.map((f) => f.name),
    ['store.ts', 'notes.md'],
  );
  // Separate directory and filename fields let only the directory shrink.

  assert.deepEqual(
    held.files.map((f) => f.lead),
    [undefined, 'c:/Users/dev/AppData/Local/Temp/scratch/'],
  );
  assert.deepEqual(
    held.files.map((f) => f.label),
    ['File store.ts', 'File c:/Users/dev/AppData/Local/Temp/scratch/notes.md, new'],
  );
  // The path is still what the row opens and what its hover carries, whichever name it drew.
  assert.deepEqual(
    held.files.map((f) => f.path),
    files.map((f) => f.path),
  );
  // Without folder context, every file row uses its basename.
  const bare = toCard(turn({ files }), false, NOW);
  assert.deepEqual(
    bare.files.map((f) => f.name),
    ['store.ts', 'notes.md'],
  );
  assert.deepEqual(
    bare.files.map((f) => f.lead),
    [undefined, undefined],
  );
  assert.deepEqual(
    bare.files.map((f) => f.label),
    ['File store.ts', 'File notes.md, new'],
  );
});

test('every file row leaves here with an icon on it, whatever the file is', () => {
  const paths = ['c:/repo/src/store.ts', 'c:/repo/package.json', 'c:/repo/odd.qqzz', 'c:/repo/Makefile'];
  const card = toCard(
    turn({
      files: paths.map((path) => ({ path, added: 1, removed: 0, isNew: path === 'c:/repo/odd.qqzz', edits: [] })),
    }),
    false,
    NOW,
  );
  assert.deepEqual(card.files.map((file) => file.path).sort(), [...paths].sort());
  for (const file of card.files) {
    assert.ok(file.icon?.label, `${file.path} has nothing to draw in its icon column`);
    assert.ok(!file.icon.glyph && !file.icon.image, `${file.path} has a themed icon before the editor supplies one`);
  }
});

test('a head row is announced by everything it shows, since its glyph says nothing', () => {
  const card = toCard(
    turn({
      summary: 'Fixed the parser.',
      effort: 'xhigh',
      files: [{ path: 'c:/repo/a.ts', added: 1, removed: 0, isNew: false, edits: [] }],
    }),
    false,
    NOW,
  );
  // The latest activity and duration are visible. The start time follows them in the name
  // because the duration hover reveals it to a reader who can see.
  assert.equal(
    card.label,
    'Turn, finished, 5 hours ago, ran in 12m, started 2:32 PM, Claude Opus 5 xhigh. Fixed the parser.',
  );
  // Accessible card names include status words independently of visible color.

  const failed = toCard(turn({ error: 'Overloaded.' }), false, NOW);
  assert.match(failed.label, /^Turn, failed, /);
  const running = toCard(turn({ finished: false, endedAt: NOW - 60_000 }), true, NOW);
  assert.match(running.label, /^Turn, running, /);
  // A model with nothing to say about it leaves no empty gap in the middle of the name.
  const bare = toCard(turn({ model: null, summary: 'Done.' }), false, NOW);
  // Every turn card name includes its agent even when the model is absent.
  assert.equal(bare.label, 'Turn, finished, 5 hours ago, ran in 12m, started 2:32 PM, Claude. Done.');
  assert.match(toCompactionCard(compaction(), NOW).label, /^Compaction, 4 hours ago, ran in 2m\. Compacted manually\./);
});

test('the duration phrase matches the turn status', () => {
  // Running turns use present-tense duration wording.

  assert.equal(durationWord('running'), CARD_ACTIONS.runningFor);
  for (const status of ['done', 'failed', 'interrupted', 'stopped'] as const) {
    assert.equal(
      durationWord(status),
      CARD_ACTIONS.ranFor,
      `a ${status} turn has ended, so its duration takes the past tense`,
    );
  }
  // The card's accessible name uses its duration word.

  const running = toCard(turn({ finished: false, endedAt: NOW - 60_000 }), true, NOW);
  assert.equal(running.durationWord, CARD_ACTIONS.runningFor);
  assert.match(running.label, /running, 1 min ago, running for 5h 28m, started 2:32 PM,/);
  const done = toCard(turn({}), false, NOW);
  assert.equal(done.durationWord, CARD_ACTIONS.ranFor);
  assert.match(done.label, /finished, 5 hours ago, ran in 12m, started 2:32 PM,/);
  // Stopped unfinished turns use past-tense duration wording.

  const stopped = toCard(turn({ finished: false }), false, NOW);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.durationWord, CARD_ACTIONS.ranFor);
});

test('a file row says which file it opens, and whether the turn created it', () => {
  const card = toCard(
    turn({
      files: [
        { path: 'c:/repo/src/index.ts', added: 1, removed: 0, isNew: false, edits: [] },
        { path: 'c:/repo/docs/index.ts', added: 2, removed: 0, isNew: true, edits: [] },
      ],
    }),
    false,
    NOW,
  );
  // Visible rows retain basenames while accessible names distinguish their directories.
  assert.deepEqual(
    card.files.map((f) => f.name),
    ['index.ts', 'index.ts'],
  );
  assert.deepEqual(
    card.files.map((f) => f.label),
    ['File src/index.ts', 'File docs/index.ts, new'],
  );
});

test('a turn waiting on the reader draws no chip for it, and its marks still say so', () => {
  // Closing action and question rows add marks without adding figures.

  const both = closingCard([
    '- 🙋 **Your actions** — reload the window and confirm.',
    '- ❓ **Open questions / follow-ups** — (1) keep the store? (2) rename the view?',
  ]);
  assert.ok(
    !both.labels.some((l) => /needs you|waiting|question/i.test(l)),
    'a chip is worded as something the reader has to answer',
  );
  // Reader-action marks do not change figure kinds.

  assert.deepEqual(
    [...new Set(both.kinds)],
    ['plain'],
    'a chip on a turn that is waiting is drawn in a tone of its own again',
  );
  assert.deepEqual(both.marks, ['needsYou', 'question']);
  // Each nonempty closing row adds its own mark. Explicit negations add neither mark.

  assert.deepEqual(closingCard(['- 🙋 **Your actions** — reload the window.']).marks, ['needsYou']);
  assert.deepEqual(closingCard(['- ❓ **Open questions** — whether to keep the store.']).marks, ['question']);
  assert.deepEqual(closingCard(['- 🙋 **Your actions** — none.']).marks, []);
});

test('a session total is worked out over the turns read, and says so', () => {
  // Two turns each use 100k input at $5 per million and 20k output at $25 per million, totaling $2.00.

  const usage = { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 };
  const chips = sessionStats(
    [turn({ usage, startedAt: 1_000, endedAt: 2_000 }), turn({ usage, startedAt: 3_000, endedAt: 4_000 })],
    [],
  );
  const cost = statOf(chips, '$');
  assert.equal(cost?.label, '$2.00');
  // No trailing mark, because every turn was priced.
  assert.match(cost!.detail, /Over the 2 turns read, not the whole session\./);
});

test('session figures carry stable identities and compact rail faces', () => {
  const usage = { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 };
  const commit = { sha: 'abc1234', subject: 'x', files: 1, added: 1, removed: 0, at: 0, place: null, dir: null };
  const chips = sessionStats(
    [
      turn({
        usage,
        contextTokens: 620_000,
        contextWindow: 1_000_000,
        files: [{ path: '/w/a.ts', added: 4, removed: 1, isNew: false, edits: [] }],
        commits: [commit],
      }),
    ],
    [],
  );

  assert.deepEqual(
    chips.map((chip) => chip.metric),
    ['cost', 'context', 'files', 'commits'],
  );
  assert.equal(chips.find((chip) => chip.metric === 'cost')?.compactLabel, '$1.00');
  const context = chips.find((chip) => chip.metric === 'context');
  assert.equal(context?.compactLabel, '62% ctx');
  assert.equal(context?.label, '62% of 1M ctx (620k)', 'the session heading label changed with the rail face');

  const autoReview = sessionStats(
    [
      turn({
        model: 'codex-auto-review',
        usage,
        contextTokens: 140_000,
        contextWindow: 1_000_000,
      }),
    ],
    [],
  );
  assert.deepEqual(
    autoReview.map((chip) => chip.metric),
    ['cost', 'context'],
  );
  assert.equal(autoReview[0].compactLabel, '$0.55');
  assert.equal(autoReview[1].compactLabel, '14% ctx');
});

test('a fast Opus 5.5 session prices its card, its session figures and its cached reads at the fast rate', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const prompt = (id: string, second: number) => ({
    type: 'user',
    promptId: id,
    timestamp: at(second),
    message: { role: 'user', content: [{ type: 'text', text: 'Price this.' }] },
  });
  const reply = (id: string, second: number, usage: Record<string, number>) => ({
    type: 'assistant',
    timestamp: at(second),
    message: {
      role: 'assistant',
      id,
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Done.' }],
      usage: { output_tokens: 0, ...usage, service_tier: 'standard', speed: 'fast' },
    },
  });
  const file = path.join(tempDir('fast-card-'), 'sess.jsonl');
  fs.writeFileSync(
    file,
    [
      prompt('p1', 0),
      reply('m1', 1, { input_tokens: 1_000_000 }),
      prompt('p2', 2),
      reply('m2', 3, { input_tokens: 0, cache_read_input_tokens: 1_000_000 }),
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n',
  );
  const read = readSession(file, 'sess');
  const card = toCard(read.turns[0], false, NOW);
  assert.equal(
    card.chips.find((chip) => chip.metric === 'cost')?.label,
    '$8.00',
    'the card priced a fast turn at the standard rate',
  );
  const figures = {
    parsed: sessionStats(read.turns, read.compactions),
    indexed: sessionStatsFromFacts(sessionStatFactsOf(read)),
  };
  for (const [scope, chips] of Object.entries(figures)) {
    assert.equal(chips.find((chip) => chip.metric === 'cost')?.compactLabel, '$8.40', `${scope} session cost`);
    assert.match(
      chips.find((chip) => chip.metric === 'context')?.detail ?? '',
      /Latest turn cached input reads: \$0\.40\n/,
      `${scope} cached reads`,
    );
  }
});

test('metadata facts produce only rail cost and context, with missing child spend marked', () => {
  const facts: SessionStatFacts = {
    turns: [
      {
        startedAt: 1_000,
        endedAt: 2_000,
        finished: true,
        error: false,
        model: 'claude-opus-5',
        provider: null,
        usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
        contextTokens: 620_000,
        contextWindow: 1_000_000,
        childSpendPartial: true,
      },
    ],
    compactions: [],
  };
  const chips = sessionStatsFromFacts(facts);
  assert.deepEqual(
    chips.map((chip) => chip.metric),
    ['cost', 'context'],
  );
  assert.equal(chips[0].compactLabel, '$1.00+', 'the metadata pass does not read child transcripts');
  assert.equal(chips[1].compactLabel, '62% ctx');
  assert.deepEqual(sessionStatsFromFacts(null), []);
});

test('indexed lifetime cost prices Auto Review and names every remaining unpriced identity', () => {
  const priced = {
    agent: 'claude',
    role: 'main' as const,
    model: 'claude-opus-5',
    provider: null,
    contextWindow: 1_000_000,
    usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
  };
  const autoReview = {
    agent: 'codex',
    role: 'delegated' as const,
    model: 'codex-auto-review',
    provider: 'openai',
    contextWindow: null,
    usage: { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 },
  };
  const autoReviewWithoutProvider = { ...autoReview, provider: null };
  const unfamiliar = {
    agent: 'codex',
    role: 'delegated' as const,
    model: 'unlisted-model-v7',
    provider: 'private-gateway',
    contextWindow: null,
    usage: { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 },
  };
  const chips = sessionCostStats([priced, autoReview, autoReviewWithoutProvider, autoReview, unfamiliar]);
  assert.equal(chips.length, 1);
  assert.equal(chips[0].metric, 'cost');
  assert.equal(chips[0].compactLabel, '$1.00+');
  assert.match(chips[0].detail, /Codex Auto Review: <\$0\.01/);
  assert.match(
    chips[0].detail,
    /Codex · unlisted-model-v7 · private-gateway: cost unavailable\n  No reliable list price for this usage\./,
  );
  assert.equal(
    chips[0].detailList?.entries.filter((entry) => entry.label === 'Codex Auto Review').length,
    2,
    'raw provider variants retain separate detail entries',
  );
  assert.match(chips[0].detail, /Some usage could not be priced, so the estimated total may be low\./);
  assert.match(chips[0].detail, /Includes the main session and delegated work\./);
  assert.match(chips[0].detail, /Estimated from published model rates\. Your actual charge may differ\./);
  assert.equal(
    chips[0].partialDetail,
    'Cost unavailable for Codex · unlisted-model-v7 · private-gateway: no reliable list price for this usage. Some usage could not be priced, so the estimated total may be low.',
  );
  assert.deepEqual(chips[0].detailList?.heading, { label: 'Estimated total', value: '$1.00+' });
  assert.deepEqual(
    chips[0].detailList?.entries[0].lines?.slice(0, 3),
    costLines('Output: $0.50', 'Cached input reads: $0 (0% cached)', 'Uncached input: $0.50'),
    'the partial detail omits the categories that make up its known amount',
  );
});

test('indexed lifetime cost names the main agent model in its detail', () => {
  const chip = sessionCostStats([
    {
      agent: 'codex',
      role: 'main',
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      usage: {
        requests: 1,
        input: 100_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheRead: 0,
        output: 10_000,
        thinking: 0,
      },
    },
  ])[0];

  assert.equal(chip.detailList?.entries[0].label, 'Cost by usage · GPT-5.5');
});

test('indexed lifetime cost rolls every priced bucket into one ordered usage breakdown', () => {
  const chip = sessionCostStats([
    {
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      contextBand: 'short',
      usage: {
        requests: 1,
        input: 100_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheRead: 1_000_000,
        output: 10_000,
        thinking: 0,
      },
    },
    {
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      contextBand: 'long',
      usage: {
        requests: 1,
        input: 100_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheRead: 1_000_000,
        output: 10_000,
        thinking: 0,
      },
    },
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      usage: {
        requests: 1,
        input: 0,
        cacheWrite1h: 100_000,
        cacheWrite5m: 100_000,
        cacheRead: 0,
        output: 10_000,
        thinking: 0,
      },
    },
    {
      model: 'gpt-5.6',
      provider: 'openai',
      contextWindow: 272_000,
      contextBand: 'short',
      usage: {
        requests: 1,
        input: 0,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheWrite30m: 100_000,
        cacheRead: 0,
        output: 0,
        thinking: 0,
      },
    },
  ])[0];
  const lineTexts = [
    'Output: $1.00',
    'Cached input reads: $1.50 (80% cached · 4 requests · 625k avg input)',
    'Uncached input: $1.50',
    '1-hour cache writes: $1.00',
    '5-minute cache writes: $0.63',
    '30-minute cache writes: $0.50',
  ];
  assert.equal(chip.compactLabel, '$6.13');
  assert.deepEqual(flatForm(chip.detailList), {
    heading: { label: 'Estimated total', value: '$6.13' },
    entries: [{ label: 'Cost by usage · GPT-5.5, Opus 5, GPT-5.6', lines: costLines(...lineTexts) }],
    footer: [],
    notes: [
      CACHED_INPUT_READ_EXPLANATION,
      'Includes the main session and delegated work.',
      'Estimated from API list prices. Your actual charge can differ.',
    ],
  });
  assert.equal(
    chip.detail,
    [
      'Estimated total: $6.13',
      '',
      'Cost by usage · GPT-5.5, Opus 5, GPT-5.6',
      ...lineTexts.map((line) => `  ${line}`),
      CACHED_INPUT_READ_EXPLANATION,
      'Includes the main session and delegated work.',
      'Estimated from API list prices. Your actual charge can differ.',
    ].join('\n'),
    'the rail hover and selected-heading detail were built from different content',
  );
  assert.equal(
    chip.detail.split(CACHED_INPUT_READ_EXPLANATION).length - 1,
    1,
    'the flat rail hover includes the explanation once',
  );
  assert.equal(
    chip.detailList?.notes?.filter((line) => line === CACHED_INPUT_READ_EXPLANATION).length,
    1,
    'the structured selected-heading detail includes the explanation once',
  );
});

test('indexed lifetime cost separates the main agent from rolled-up delegated work', () => {
  const usage = { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 };
  const chip = sessionCostStats([
    {
      agent: 'claude',
      role: 'main',
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      usage: { ...usage, input: 100_000, output: 20_000 },
    },
    {
      agent: 'codex',
      role: 'main',
      model: 'gpt-5.6-sol',
      provider: 'openai',
      contextWindow: 1_000_000,
      serviceTier: 'unsupported',
      usage,
    },
    {
      agent: 'claude',
      role: 'delegated',
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      recordedCost: 2.5,
      costBasis: 'list',
      usage,
    },
    {
      agent: 'codex',
      role: 'delegated',
      model: 'codex-auto-review',
      provider: 'openai',
      contextWindow: null,
      usage,
    },
  ])[0];

  assert.equal(chip.compactLabel, '$3.50+');
  assert.deepEqual(flatForm(chip.detailList), {
    heading: { label: 'Estimated total', value: '$3.50+' },
    entries: [
      {
        label: 'Main agent · Opus 5',
        value: '$1.00',
        lines: costLines('Output: $0.50', 'Cached input reads: $0 (0% cached)', 'Uncached input: $0.50'),
      },
      {
        label: 'Main agent · GPT-5.6-Sol',
        value: 'cost unavailable',
        lines: ['Unsupported service-tier price unavailable.'],
      },
      {
        label: 'Claude · Opus 5',
        value: '$2.50',
        lines: ['Some recorded cost cannot be split by usage.'],
      },
      {
        label: 'Codex Auto Review',
        value: '<$0.01',
        lines: costLines('Output: <$0.01', 'Cached input reads: $0 (0% cached)', 'Uncached input: <$0.01'),
      },
    ],
    footer: [
      'Some usage could not be priced, so the estimated total may be low.',
      'Cost unavailable for Codex · GPT-5.6-Sol · OpenAI: unsupported service-tier price unavailable.',
    ],
    notes: [
      'Codex Auto Review uses the OpenAI Codex rate card.',
      'Includes the main session and delegated work.',
      'Estimated from published model rates. Your actual charge may differ.',
    ],
  });
  assert.doesNotMatch(
    chip.detail,
    /provider "|model "/,
    'pricing identities returned to diagnostic grammar instead of readable names',
  );
});

test('indexed lifetime cost prices aggregated Auto Review volume without changing token scope', () => {
  const firstReview = {
    requests: 1,
    input: 1_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 300,
    cacheRead: 2_000,
    output: 400,
    thinking: 100,
  };
  const secondReview = {
    requests: 2,
    input: 4_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 700,
    cacheRead: 6_000,
    output: 1_600,
    thinking: 300,
  };
  const chip = sessionCostStats([
    {
      agent: 'claude',
      role: 'main',
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      usage: {
        requests: 1,
        input: 100_000,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        cacheRead: 0,
        output: 20_000,
        thinking: 0,
      },
    },
    {
      agent: 'claude',
      role: 'delegated',
      model: 'claude-haiku-4-5',
      provider: null,
      contextWindow: 1_000_000,
      recordedCost: 2.5,
      costBasis: 'list',
      usage: { requests: 1, input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 },
    },
    {
      agent: 'codex',
      role: 'delegated',
      model: 'codex-auto-review',
      provider: 'openai',
      contextWindow: null,
      usage: firstReview,
    },
    {
      agent: 'codex',
      role: 'delegated',
      model: 'codex-auto-review',
      provider: null,
      contextWindow: null,
      usage: secondReview,
    },
  ])[0];

  assert.equal(chip.compactLabel, '$3.54');
  assert.deepEqual(chip.detailList?.entries, [
    {
      label: 'Main agent · Opus 5',
      value: '$1.00',
      lines: costLines(
        'Output: $0.50',
        'Cached input reads: $0 (0% cached · 1 request · 100k avg input)',
        'Uncached input: $0.50',
      ),
    },
    {
      label: 'Claude · Haiku 4.5',
      value: '$2.50',
      lines: ['Some recorded cost cannot be split by usage.'],
    },
    {
      label: 'Codex Auto Review',
      value: '$0.04',
      lines: costLines(
        'Output: $0.02',
        'Cached input reads: <$0.01 (56% cached · 2 requests · 5,350 avg input)',
        'Uncached input: $0.01',
      ),
    },
    {
      label: 'Codex Auto Review',
      value: '<$0.01',
      lines: costLines(
        'Output: <$0.01',
        'Cached input reads: <$0.01 (61% cached · 1 request · 3,300 avg input)',
        'Uncached input: <$0.01',
      ),
    },
  ]);
  assert.equal(chip.detailList?.entries.filter((entry) => entry.label === 'Codex Auto Review').length, 2);
  assert.equal(chip.partialDetail, undefined);
  assert.match(chip.detail, /Codex Auto Review uses the OpenAI Codex rate card\./);
  assert.match(chip.detail, /Estimated from published model rates\. Your actual charge may differ\./);
  assert.doesNotMatch(chip.detail, /1-hour cache writes|5-minute cache writes|\b0 tokens\b/);

  const parent = turn({
    usage: {
      requests: 1,
      input: 1_000,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheRead: 1_000,
      output: 200,
      thinking: 50,
    },
    agents: [
      agent({
        description: 'Codex Auto Review',
        model: 'codex-auto-review',
        spendFound: true,
        spend: [
          { model: 'codex-auto-review', provider: 'openai', usage: firstReview },
          { model: 'codex-auto-review', provider: 'openai', usage: secondReview },
        ],
      }),
    ],
  });
  const card = toCard(parent, false, NOW);
  assert.match(tokenLines(parent).join('\n'), /Input: 2,000 tokens\nOutput: 200 tokens/);
  const wholeReview = sessionCostStats(
    [firstReview, secondReview].map((usage) => ({
      agent: 'codex',
      role: 'delegated' as const,
      model: 'codex-auto-review',
      provider: 'openai',
      contextWindow: null,
      usage,
    })),
  )[0].detailList?.entries.find((entry) => entry.label === 'Codex Auto Review');
  const turnReview = card.chips
    .find((held) => held.label.startsWith('$'))
    ?.detailList?.entries.find((entry) => entry.label.includes('Auto Review'));
  assert.deepEqual(turnReview, wholeReview, 'turn and whole-session cost detail share the Auto Review entry formatter');
  assert.deepEqual(tokenLines(parent), [
    'Main agent only',
    'Input: 2,000 tokens',
    'Output: 200 tokens',
    '  Thinking: 50 tokens (25% of output), included in output',
    'Model requests: 1',
    '',
    'Input breakdown',
    '  Cached input reads: 1,000 tokens (50% of input)',
    '  Uncached input: 1,000 tokens',
  ]);
  assert.deepEqual(card.agents, [
    {
      description: 'Codex Auto Review',
      model: 'codex-auto-review',
      effort: null,
      state: 'done',
      stateWord: '',
      since: null,
      // Auto Review spend parts combine under one cost-by-usage heading.

      figures: [
        {
          metric: 'cost',
          compactLabel: '$0.04',
          name: '$0.04 spent',
          record: {
            heading: { label: '$0.04 spent' },
            entries: [],
            cost: {
              warnings: [],
              sections: [
                {
                  label: 'Codex Auto Review',
                  detail: '',
                  title: '$0.04, 3 requests.',
                  facts: {
                    parts: ['3 requests', '57% cached', '5k average input'],
                    title:
                      '8,000 of 14,000 input tokens served from the cache. 4,667 input tokens per request on average.',
                  },
                },
              ],
              tabs: [
                {
                  name: 'Usage',
                  parts: [
                    {
                      rows: [
                        {
                          label: 'Output',
                          percent: '67%',
                          share: 0.6741573033707864,
                          value: '$0.03',
                          title:
                            "$0.03, 2,000 tokens, 67% of this subagent's cost\nThinking: 400 tokens (20% of output), included in output",
                        },
                        {
                          label: 'Uncached input',
                          percent: '28%',
                          share: 0.28089887640449435,
                          value: '$0.01',
                          title: "$0.01, 5,000 tokens, 28% of this subagent's cost",
                        },
                        {
                          label: 'Cached input reads',
                          percent: '4%',
                          share: 0.0449438202247191,
                          value: '<$0.01',
                          title:
                            "$0.00, 8,000 tokens at the cache-read rate, 4% of this subagent's cost, 57% of input tokens served from the cache",
                        },
                      ],
                    },
                  ],
                },
              ],
              included: [],
            },
          },
          detail: [
            '$0.04 spent',
            '',
            'Codex Auto Review',
            '  3 requests · 57% cached · 5k average input',
            '  Output: $0.03 (67%)',
            '  Uncached input: $0.01 (28%)',
            '  Cached input reads: <$0.01 (4%)',
          ].join('\n'),
        },
      ],
      hintDetail: '',
      sessionId: null,
    },
  ]);
  assert.deepEqual(card.chips.find((held) => held.label === '1 subagent')?.detailList, {
    layout: 'agents',
    actions: true,
    heading: { label: '1 subagent in this turn' },
    entries: [
      {
        label: 'Codex Auto Review',
        lines: ['codex-auto-review · 3 requests · 14k in · 2k out'],
      },
    ],
  });
  assert.doesNotMatch(
    card.chips.find((held) => held.label === '1 subagent')?.detail ?? '',
    /billed usage|cost unavailable/,
  );
  assert.match(
    card.chips.find((held) => held.metric === 'cost')?.detail ?? '',
    /Codex Auto Review uses the OpenAI Codex rate card\./,
  );
});

test('lifetime cost retains raw dated identities when their reading names match', () => {
  const usage = { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 };
  const chip = sessionCostStats([
    {
      agent: 'claude',
      role: 'main',
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      recordedCost: 1,
      costBasis: 'list',
      usage,
    },
    {
      agent: 'claude',
      role: 'delegated',
      model: 'claude-haiku-4-5',
      provider: null,
      contextWindow: 1_000_000,
      recordedCost: 2,
      costBasis: 'list',
      usage,
    },
    {
      agent: 'claude',
      role: 'delegated',
      model: 'claude-haiku-4-5-20251001',
      provider: null,
      contextWindow: 1_000_000,
      recordedCost: 3,
      costBasis: 'list',
      usage,
    },
  ])[0];

  assert.equal(chip.detailList?.entries[0].label, 'Main agent · Opus 5');
  assert.deepEqual(chip.detailList?.entries[1].lines, [
    {
      text: 'Claude · Haiku 4.5: $3.00',
      cacheHit: { percent: 0, warning: false },
    },
    {
      text: 'Claude · Haiku 4.5: $2.00',
      cacheHit: { percent: 0, warning: false },
    },
  ]);

  const unpriced = sessionCostStats([
    {
      agent: 'claude',
      role: 'main',
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      recordedCost: 1,
      costBasis: 'list',
      usage,
    },
    { agent: 'claude', model: 'unlisted-model', provider: null, contextWindow: null, usage },
    { agent: 'claude', model: 'unlisted-model-20251001', provider: null, contextWindow: null, usage },
  ])[0];
  assert.equal(
    unpriced.partialDetail,
    'Cost unavailable for Claude · unlisted-model: no reliable list price for this usage. Cost is also unavailable for 1 more. Some usage could not be priced, so the estimated total may be low.',
  );
});

test('indexed lifetime cost includes Auto Review in the exact rail total', () => {
  const usage = { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 };
  const chip = sessionCostStats([
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      usage: { ...usage, input: 100_000, output: 20_000 },
    },
    { model: 'codex-auto-review', provider: null, contextWindow: null, usage },
  ])[0];
  assert.equal(chip.compactLabel, '$1.00');
  assert.equal(chip.partialDetail, undefined);
});

test('Codex Auto Review keeps a recorded third-party provider visible', () => {
  const usage = { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 };
  const detail = sessionCostStats([
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      usage: { ...usage, input: 100_000, output: 20_000 },
    },
    { model: 'codex-auto-review', provider: 'private-gateway', contextWindow: null, usage },
  ])[0].detail;
  assert.match(
    detail,
    /Cost unavailable for Codex Auto Review · private-gateway: no reliable list price for this usage\./,
  );
  assert.doesNotMatch(detail, /OpenAI Codex rate card/);
});

test('Auto Review rate detail excludes third-party and recorded amounts', () => {
  const usage = {
    requests: 1,
    input: 1_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: 100,
    thinking: 20,
  };
  const publicSpend = { model: 'codex-auto-review', provider: 'openai', usage };
  const privateSpend = { model: 'codex-auto-review', provider: 'private-gateway', usage };
  const recordedSpend = { ...publicSpend, recordedCost: 0.25, costBasis: 'list' };
  const detailFor = (spend: TurnAgent['spend'][number]) =>
    costDetail(
      turn({
        agents: [agent({ description: 'Codex Auto Review', spendFound: true, spend: [spend] })],
      }),
    ).join('\n');

  assert.match(detailFor(publicSpend), /Codex Auto Review uses the OpenAI Codex rate card\./);
  assert.doesNotMatch(detailFor(privateSpend), /OpenAI Codex rate card/);
  const recordedTurn = detailFor(recordedSpend);
  assert.match(recordedTurn, /^  Total recorded by Claude CLI at list price$/m);
  assert.doesNotMatch(recordedTurn, /OpenAI Codex rate card/);

  const recordedLifetime = sessionCostStats([
    {
      agent: 'codex',
      role: 'delegated',
      model: 'codex-auto-review',
      provider: 'openai',
      contextWindow: null,
      usage,
      recordedCost: 0.25,
      costBasis: 'list',
    },
  ])[0];
  assert.equal(recordedLifetime.compactLabel, '$0.25');
  assert.match(recordedLifetime.detail, /^  Total recorded by Claude CLI at list price$/m);
  assert.doesNotMatch(recordedLifetime.detail, /OpenAI Codex rate card/);
});

test('a child whose whole spend is the Auto Review heads its block with the review once', () => {
  const usage = {
    requests: 1,
    input: 1_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: 100,
    thinking: 20,
  };
  // `Background review` is the description a Codex background review child carries into a card.
  const review = { model: 'codex-auto-review', provider: 'private-gateway', usage };
  const reviewOnly = costDetail(
    turn({
      agents: [agent({ description: 'Background review', spendFound: true, spend: [review] })],
    }),
  ).join('\n');
  assert.match(
    reviewOnly,
    /^Codex Auto Review · private-gateway: /m,
    'a child that billed only the review names the review once',
  );
  assert.doesNotMatch(reviewOnly, /Background review · Codex Auto Review/);

  const alsoBilledModelWork = costDetail(
    turn({
      agents: [
        agent({
          description: 'Background review',
          spendFound: true,
          spend: [{ model: 'gpt-5.4-codex', provider: 'openai', usage }, review],
        }),
      ],
    }),
  ).join('\n');
  assert.match(
    alsoBilledModelWork,
    /^Background review · Codex Auto Review · private-gateway: /m,
    'a child that billed work beyond the review keeps its description over the review block',
  );
});

test('indexed lifetime cost leaves an unfamiliar single identity exact and omits all-unpriced totals', () => {
  const priced = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: 1_000_000,
    usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
  };
  const unknown = {
    model: 'unlisted-model-v7',
    provider: 'private-gateway',
    contextWindow: null,
    usage: { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 },
  };
  const mixed = sessionCostStats([priced, unknown]);
  assert.match(
    mixed[0].detail,
    /Cost unavailable for unlisted-model-v7 · private-gateway: no reliable list price for this usage\./,
  );
  assert.match(mixed[0].detail, /Some usage could not be priced, so the estimated total may be low\./);
  assert.deepEqual(sessionCostStats([unknown]), []);
  assert.deepEqual(sessionCostStats([]), []);
});

test('indexed lifetime usage prices each retained request band', () => {
  const chips = sessionCostStats([
    {
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      contextBand: 'short',
      usage: { requests: 2, input: 300_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
    {
      model: 'gpt-5.5',
      provider: 'openai',
      contextWindow: 1_050_000,
      contextBand: 'long',
      usage: { requests: 1, input: 300_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
  ]);
  assert.equal(chips[0].compactLabel, '$4.50');
  assert.doesNotMatch(chips[0].detail, /estimated total may be low/);
});

test('indexed lifetime cost prices OpenAI default-tier usage at the standard public rate', () => {
  const chip = sessionCostStats([
    {
      agent: 'codex',
      role: 'main',
      model: 'gpt-5.6-sol',
      provider: 'openai',
      contextWindow: 272_000,
      contextBand: 'short',
      serviceTier: 'default',
      usage: { requests: 1, input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
  ])[0];
  assert.equal(chip.compactLabel, '$4.00');
  assert.deepEqual(
    chip.detailList?.entries[0].lines,
    costLines('Cached input reads: $0 (0% cached · 1 request · 1M avg input)', 'Uncached input: $4.00'),
  );
  assert.doesNotMatch(chip.detail, /cost unavailable|estimated total may be low/i);
});

test('indexed lifetime cost prices Bedrock default-tier usage at its standard rate', () => {
  const chip = sessionCostStats([
    {
      agent: 'codex',
      role: 'main',
      model: 'openai.gpt-5.6-sol',
      provider: 'amazon-bedrock',
      contextWindow: 258_400,
      contextBand: 'short',
      serviceTier: 'default',
      usage: { requests: 1, input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
  ])[0];
  assert.equal(chip.compactLabel, '$4.40');
  assert.deepEqual(
    chip.detailList?.entries[0].lines,
    costLines('Cached input reads: $0 (0% cached · 1 request · 1M avg input)', 'Uncached input: $4.40'),
  );
  assert.doesNotMatch(chip.detail, /default service-tier price unavailable|estimated total may be low/i);
});

test('indexed lifetime cost explains an unavailable tier beside priced usage from the same model', () => {
  const part = {
    agent: 'codex',
    role: 'main' as const,
    model: 'gpt-5.6-sol',
    provider: 'openai',
    contextWindow: 272_000,
    contextBand: 'short' as const,
    usage: { requests: 1, input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
  };
  const chip = sessionCostStats([
    { ...part, serviceTier: 'default' },
    { ...part, serviceTier: 'unsupported' },
  ])[0];
  assert.equal(chip.compactLabel, '$4.00+');
  assert.deepEqual(chip.detailList?.entries[0].lines, [
    ...costLines('Uncached input: $4.00'),
    'Cost unavailable for Codex · GPT-5.6-Sol · OpenAI: unsupported service-tier price unavailable.',
  ]);
});

test('indexed lifetime cost prices a fast-mode turn at the fast rate where the model publishes one', () => {
  const part = {
    agent: 'claude',
    role: 'main' as const,
    model: 'claude-opus-5-5',
    provider: null,
    contextWindow: null,
    contextBand: null,
    usage: { requests: 1, input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
  };
  const chip = sessionCostStats([
    { ...part, serviceTier: 'standard' },
    { ...part, serviceTier: 'fast' },
  ])[0];
  assert.match(chip.detail, /^Estimated total: \$12\n/);
  assert.doesNotMatch(chip.detail, /Cost unavailable/);
});

test('indexed lifetime cost words a fast-mode turn for the speed the reader chose, not a service tier', () => {
  const part = {
    agent: 'claude',
    role: 'main' as const,
    model: 'claude-opus-4-7',
    provider: null,
    contextWindow: null,
    contextBand: null,
    usage: { requests: 1, input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
  };
  const chip = sessionCostStats([
    { ...part, serviceTier: 'standard' },
    { ...part, serviceTier: 'fast' },
  ])[0];
  assert.match(chip.detail, /Cost unavailable for [^:]+: fast-mode price unavailable\./);
  assert.doesNotMatch(chip.detail, /fast service-tier price unavailable/);
});

test('indexed lifetime cost prices inference classes and rejects unsupported service tiers', () => {
  const chip = sessionCostStats([
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      inferenceClass: null,
      serviceTier: null,
      usage: { requests: 1, input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
    {
      model: 'claude-sonnet-4-6',
      provider: null,
      contextWindow: 1_000_000,
      inferenceClass: 'in-region',
      serviceTier: 'standard',
      usage: { requests: 1, input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
    {
      model: 'claude-sonnet-4-6',
      provider: null,
      contextWindow: 1_000_000,
      inferenceClass: 'in-region',
      serviceTier: 'priority',
      usage: { requests: 1, input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
  ])[0];
  assert.equal(chip.compactLabel, '$3.80+');
  assert.deepEqual(chip.detailList?.entries[0].lines?.[0], costLines('Uncached input: $3.80')[0]);
  assert.match(
    chip.detail,
    /Cost unavailable for Sonnet 4\.6 · provider not recorded: priority service-tier price unavailable\./,
  );
});

test('indexed lifetime cost does not call an indeterminate published tier an absent rate', () => {
  const priced = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: 1_000_000,
    usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
  };
  const indeterminateTier = {
    model: 'openai.gpt-5.6-sol',
    provider: 'amazon-bedrock',
    contextWindow: 1_000_000,
    usage: { requests: 2, input: 300_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 },
  };
  const detail = sessionCostStats([priced, indeterminateTier])[0].detail;
  assert.match(detail, /Cost unavailable for GPT-5\.6-Sol · Amazon Bedrock: no reliable list price for this usage\./);
  assert.match(detail, /Some usage could not be priced, so the estimated total may be low/);
  const runtime = { ...indeterminateTier, provider: 'amazon-bedrock-runtime' };
  assert.match(
    sessionCostStats([priced, runtime])[0].detail,
    /Cost unavailable for GPT-5\.6-Sol · Amazon Bedrock Runtime:/,
  );
});

test('indexed lifetime cost keeps structured identities distinct before display', () => {
  const priced = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: 1_000_000,
    usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
  };
  const usage = { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 };
  const detail = sessionCostStats([
    priced,
    { model: 'west / model', provider: 'acme', contextWindow: null, usage },
    { model: 'model', provider: 'acme / west', contextWindow: null, usage },
  ])[0].detail;
  assert.match(detail, /Cost unavailable for west \/ model · acme: no reliable list price for this usage\./);
  assert.match(detail, /Cost unavailable for model · acme \/ west: no reliable list price for this usage\./);
});

test('indexed lifetime cost distinguishes a missing model from a recorded unknown model', () => {
  const priced = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: 1_000_000,
    usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
  };
  const usage = { input: 1, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 1, thinking: 0 };
  const detail = sessionCostStats([
    priced,
    { model: null, provider: null, contextWindow: null, usage },
    { model: 'unlisted-without-provider', provider: null, contextWindow: null, usage },
    { model: null, provider: 'x', contextWindow: null, usage },
    { model: 'unknown', provider: 'x', contextWindow: null, usage },
  ])[0].detail;
  assert.match(detail, /Cost unavailable for Model and provider not recorded: no reliable list price for this usage\./);
  assert.match(
    detail,
    /Cost unavailable for unlisted-without-provider · provider not recorded: no reliable list price for this usage\./,
  );
  assert.match(detail, /Cost unavailable for model not recorded · x: no reliable list price for this usage\./);
  assert.match(detail, /Cost unavailable for unknown · x: no reliable list price for this usage\./);
});

test('indexed lifetime cost keeps an exact fully-priced total unchanged', () => {
  const chips = sessionCostStats([
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
    },
  ]);
  assert.equal(chips[0].compactLabel, '$1.00');
  assert.equal(chips[0].detailList?.heading?.label, 'Estimated total');
  assert.deepEqual(
    chips[0].detailList?.entries[0].lines,
    costLines('Output: $0.50', 'Cached input reads: $0 (0% cached)', 'Uncached input: $0.50'),
    'zero lifetime categories were not omitted',
  );
  assert.doesNotMatch(
    chips[0].detail,
    new RegExp(CACHED_INPUT_READ_EXPLANATION),
    'a lifetime detail with no priced cached input category gets no cache explanation',
  );
});

const turnStats = (turnCount: number, extra: Partial<SessionTurnStats> = {}): SessionTurnStats => ({
  turnCount,
  compactionCount: null,
  firstTurnAt: null,
  lastTurnAt: null,
  ...extra,
});

test('an indexed primary transcript produces a whole-session turn chip', () => {
  assert.deepEqual(
    sessionTurnStats(turnStats(1)).map((chip) => [chip.metric, chip.compactLabel]),
    [['turns', '1 turn']],
  );
  assert.deepEqual(
    sessionTurnStats(turnStats(12)).map((chip) => [chip.metric, chip.compactLabel]),
    [['turns', '12 turns']],
  );
  assert.deepEqual(sessionTurnStats(turnStats(0)), []);
  assert.deepEqual(sessionTurnStats(null), []);
  assert.deepEqual(sessionTurnStats(undefined), []);
});

test('a ledger with no span and no compaction count leaves both lines out of the turn chip hover', () => {
  // Missing ledger span and compaction count remain null and add no detail lines.

  assert.equal(
    sessionTurnStats(turnStats(12))[0].detail,
    'Turns in the main session: 12\nTurns of subagents and dispatched sessions are not counted.',
  );
});

test('the turn figure lists its counts as label and value rows and folds its notes', () => {
  const first = Date.UTC(2026, 0, 1, 9, 0, 0);
  const last = first + (9 * 24 + 3) * 60 * 60_000; // 9d 3h later
  const [chip] = sessionTurnStats(turnStats(22, { compactionCount: 3, firstTurnAt: first, lastTurnAt: last }));
  assert.deepEqual(flatForm(chip.detailList), {
    layout: 'economics',
    entries: [
      { label: 'Turns in the main session', value: '22' },
      { label: 'First to last turn', value: '9d 3h' },
      { label: 'Compactions', value: '3' },
    ],
    notes: ['Turns of subagents and dispatched sessions are not counted.', 'Elapsed time includes gaps between turns.'],
  });
  assert.equal(
    chip.detail,
    'Turns in the main session: 22\nFirst to last turn: 9d 3h\nCompactions: 3\n' +
      'Turns of subagents and dispatched sessions are not counted.\nElapsed time includes gaps between turns.',
  );
});

test('a session with no compactions omits the compaction row', () => {
  const chip = sessionTurnStats(turnStats(12, { compactionCount: 0 }))[0];
  assert.equal(
    chip.detailList?.entries.some((entry) => entry.label === 'Compactions'),
    false,
  );
});

test('a first running turn and unavailable clocks omit elapsed detail', () => {
  const first = Date.UTC(2026, 0, 1);
  for (const [firstTurnAt, lastTurnAt] of [
    [first, first],
    [first, first + 499],
    [0, first],
    [first, 0],
    [0, 0],
    [first, first - 1000],
    [NaN, first],
    [first, Infinity],
    [-1000, first],
    [null, first],
    [first, null],
  ]) {
    const chip = sessionTurnStats(turnStats(1, { firstTurnAt, lastTurnAt, compactionCount: 0 }))[0];
    assert.equal(
      chip.detail,
      'Turns in the main session: 1\nTurns of subagents and dispatched sessions are not counted.',
    );
  }
  const chip = sessionTurnStats(turnStats(1, { firstTurnAt: first, lastTurnAt: first + 500, compactionCount: 1 }))[0];
  assert.deepEqual(chip.detailList?.entries.slice(1), [
    { label: 'First to last turn', value: '1s' },
    { label: 'Compactions', value: '1' },
  ]);
  assert.ok(chip.detailList?.notes?.includes('Elapsed time includes gaps between turns.'));
});

test('a total that could not price every turn is marked as a floor and says how many', () => {
  const usage = { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 };
  const chips = sessionStats(
    [
      turn({ usage, startedAt: 1_000, endedAt: 2_000 }),
      // A model with no row in the price table, and tokens that were really spent on it.
      turn({ usage, model: 'unlisted-model', startedAt: 3_000, endedAt: 4_000 }),
    ],
    [],
  );
  const cost = statOf(chips, '$');
  assert.equal(cost?.label, '$1.00+');
  assert.match(cost!.detail, /Some usage could not be priced in 1 of 2 turns, so the estimated total may be low\./);
});

test('a session cost includes priced child transcripts', () => {
  const child = agent({
    spendFound: true,
    spend: [
      {
        model: 'claude-haiku-4-5',
        usage: { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
      },
    ],
  });
  const parent = { input: 1_000_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 };
  const cost = statOf(sessionStats([turn({ usage: parent, agents: [child] })], []), '$');
  assert.equal(cost?.label, '$6.00');
});

test('an indexed session keeps a recorded Claude list cost', () => {
  const cost = sessionCostStats([
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      recordedCost: 3.24,
      costBasis: 'list',
      unclassifiedCacheWrite: 100,
      usage: { input: 20, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 300, output: 40, thinking: 12 },
    },
  ])[0];
  assert.equal(cost?.label, '$3.24');
  assert.deepEqual(cost?.detailList?.entries[0].lines, ['Some recorded cost cannot be split by usage.']);
  assert.doesNotMatch(
    cost.detail,
    /Cached input reads|Uncached input|Output:/,
    'a provider-recorded total was presented as if public category rates explained it',
  );
});

test('unclassified cache writes keep a lifetime category total partial without inventing a tier', () => {
  const chip = sessionCostStats([
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
    },
    {
      model: 'claude-opus-5',
      provider: null,
      contextWindow: 1_000_000,
      unclassifiedCacheWrite: 100,
      usage: { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
    },
  ])[0];
  assert.equal(chip.compactLabel, '$1.00+');
  assert.deepEqual(chip.detailList?.heading, { label: 'Estimated total', value: '$1.00+' });
  assert.match(chip.detail, /Output: \$0\.50\n  Uncached input: \$0\.50/);
  assert.match(chip.detail, /Cost unavailable for Opus 5 · provider not recorded: cache-write duration not recorded\./);
  assert.doesNotMatch(chip.detail, /cache writes: \$/i);
});

test('an indexed session does not replace list price with a provider amount of unknown basis', () => {
  const cost = statOf(
    sessionCostStats([
      {
        model: 'claude-opus-5',
        provider: null,
        contextWindow: 1_000_000,
        recordedCost: 0.01,
        usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
      },
    ]),
    '$',
  );
  assert.equal(cost?.label, '$1.00');
});

test('an incomplete indexed child keeps a known lifetime cost marked as a floor', () => {
  const cost = statOf(
    sessionCostStats([
      {
        model: 'claude-opus-5',
        provider: null,
        contextWindow: 1_000_000,
        usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
      },
      {
        model: null,
        provider: null,
        contextWindow: null,
        incomplete: true,
        usage: { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 0, thinking: 0 },
      },
    ]),
    '$',
  );
  assert.equal(cost?.label, '$1.00+');
  assert.match(cost!.detail, /Model and provider not recorded/);
});

test('a session whose every turn is unpriced carries no cost at all, rather than a zero', () => {
  const chips = sessionStats(
    [
      turn({
        model: 'unlisted-model',
        usage: { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 },
      }),
    ],
    [],
  );
  assert.equal(statOf(chips, '$'), undefined);
});

test('a file several turns touched is one file in the total, not several', () => {
  const chips = sessionStats(
    [
      turn({
        files: [
          { path: '/w/a.ts', added: 10, removed: 2, isNew: false, edits: [] },
          { path: '/w/b.ts', added: 5, removed: 0, isNew: true, edits: [] },
        ],
      }),
      turn({
        files: [
          // A repeated path contributes lines without increasing the distinct file count.
          { path: '/w/a.ts', added: 3, removed: 1, isNew: false, edits: [] },
        ],
      }),
    ],
    [],
  );
  assert.equal(statOf(chips, '2 file')?.label, '2 files');
  // Line totals sum each edit's counts. File totals count distinct paths.
  const lines = chips.find((c) => c.added !== undefined);
  assert.equal(lines?.added, 18);
  assert.equal(lines?.removed, 3);
});

test('context is the newest turn level, never a sum of the turns', () => {
  const chips = sessionStats(
    [
      turn({ contextTokens: 500_000, startedAt: 1_000, endedAt: 2_000 }),
      // The newest turn supplies 200k tokens in a 1M window, or 20%.
      turn({ contextTokens: 200_000, startedAt: 9_000, endedAt: 9_500 }),
    ],
    [],
  );
  const ctx = chips.find((c) => c.label.includes('ctx'));
  assert.equal(ctx?.label, '20% of 1M ctx (200k)');
  assert.match(ctx!.detail, /This is the latest recorded context, not all the tokens used\./);
  // The standing explanation sits under the notes disclosure, not in the visible breakdown.
  assert.ok(ctx!.detailList?.notes?.includes('This is the latest recorded context, not all the tokens used.'));
  assert.ok(
    !ctx!.detailList?.entries.some((entry) =>
      (entry.lines ?? []).some(
        (line) => typeof line === 'string' && line.startsWith('This is the latest recorded context'),
      ),
    ),
    'the context explanation is still a visible line',
  );
  // Session context must not sum the turns' token levels.
  assert.ok(!chips.some((c) => c.label.includes('700k')));
});

test('a newer compaction supplies the session context level', () => {
  const held = turn({ contextTokens: 760_000, startedAt: 1_000, endedAt: 2_000 });
  const chips = sessionStats(
    [held],
    [
      compaction({
        at: 3_000,
        contextAfter: 14_172,
        model: 'claude-opus-5',
      }),
    ],
  );
  const ctx = chips.find((chip) => chip.label.includes('ctx'));
  assert.equal(ctx?.label, '1% of 1M ctx (14k)');
  assert.match(ctx!.detail, /after the latest compaction/);
  assert.doesNotMatch(ctx!.detail, /newest turn's context/);
});

test('an unknown post-compaction level does not leave the earlier turn on screen', () => {
  const held = turn({ contextTokens: 760_000, startedAt: 1_000, endedAt: 2_000 });
  const chips = sessionStats([held], [compaction({ at: 3_000, contextAfter: 0 })]);
  assert.equal(
    chips.some((chip) => chip.label.includes('ctx')),
    false,
  );
});

test.each(['claude', 'codex'] as const)('a %s turn with no reply leaves the context on the turn before it', (agent) => {
  const model = agent === 'claude' ? 'claude-opus-5' : 'gpt-6.1-sol';
  const answered = turn({
    agent,
    model,
    contextRequest: {
      at: 1_500,
      lifetime: null,
      inferenceClass: null,
      serviceTier: null,
      readBack: false,
      outputTokens: 0,
    },
    startedAt: 1_000,
    endedAt: 2_000,
    contextTokens: 100_000,
    contextWindow: 200_000,
    subagentContext: { tokens: 5_000, partial: false, removed: false, agents: [] },
  });
  const waiting = turn({ agent, startedAt: 3_000, endedAt: 4_000, model: null, finished: false });
  const read = (turns: Turn[], compactions: Compaction[] = []) =>
    composerRuntimeBySession(turns, new Map(compactions.map((one) => [one.sessionId, one]))).get('sess')!;
  const figure = (turns: Turn[], compactions: Compaction[] = []) =>
    sessionStats(turns, compactions).find((chip) => chip.metric === 'context');
  const held = { tokens: 100_000, window: 200_000, afterCompaction: false };

  assert.deepEqual(read([answered, waiting]).context, held);
  assert.equal(read([answered]).nextTurn?.tokens, 100_000);
  assert.equal(read([answered, waiting]).nextTurn, null);
  assert.equal(read([answered, waiting]).confirmedModel, null);
  assert.deepEqual(figure([answered, waiting]), figure([answered]), 'the session figure reads the same turn');
  assert.deepEqual(read([answered, { ...waiting, finished: true, interrupted: true }]).context, held);
  const reply = { ...waiting, model, contextTokens: 120_000, contextWindow: 1_000_000 };
  assert.deepEqual(read([answered, reply]).context, { tokens: 120_000, window: 1_000_000, afterCompaction: false });
  assert.equal(read([waiting]).context, null, 'a first turn');
  assert.equal(figure([waiting]), undefined);
  const measured = compaction({ at: 2_500, contextAfter: 14_000, model });
  assert.deepEqual(read([answered, waiting], [measured]).context?.tokens, 14_000);
  const unmeasured = compaction({ at: 2_500, contextAfter: 0 });
  assert.equal(read([answered, waiting], [unmeasured]).context, null);
  assert.equal(figure([answered, waiting], [unmeasured]), undefined);
  // A tool result, an interruption or a synthetic reply moves a turn's end past a compaction that follows its request.
  const moved = { ...answered, endedAt: 2_800 };
  assert.equal(read([moved, waiting], [measured]).context?.tokens, 14_000);
  assert.equal(figure([moved, waiting], [measured])?.label, figure([answered, waiting], [measured])?.label);
  assert.equal(read([moved, waiting], [unmeasured]).context, null);
  assert.equal(figure([moved, waiting], [unmeasured]), undefined);
  // With no recorded level in the read, a compaction supplies one, also when the waiting prompt follows it.
  for (const at of [2_500, 3_500]) {
    const result = compaction({ at, contextAfter: 14_000, model });
    assert.equal(read([waiting], [result]).context?.tokens, 14_000);
    assert.match(figure([waiting], [result])!.label, /\(14k\)/);
    assert.equal(read([waiting], [compaction({ at, contextAfter: 0 })]).context, null);
    assert.equal(figure([waiting], [compaction({ at, contextAfter: 0 })]), undefined);
  }
  // A Codex retained reading clears the request and moves the turn's end to the reading, so its level stays.
  const retained = { ...answered, contextRequest: undefined, contextTokens: 30_000, endedAt: 2_600 };
  assert.equal(read([retained], [measured]).context?.tokens, 30_000);
  const failure = { ...waiting, finished: true, error: 'failed' };
  assert.equal(read([failure], [measured]).context?.tokens, 14_000);
});

test('a running turn with no reply takes its heading from the model attachment', () => {
  const waiting = turn({
    model: null,
    finished: false,
    startedAt: NOW - 2_000,
    endedAt: NOW - 1_000,
    openModelAttachment: 'claude-opus-5-5[1m]',
  });
  const card = toCard(waiting, true, NOW, [], null, true);
  const replied = toCard({ ...waiting, model: 'claude-opus-5-5' }, true, NOW, [], null, true);
  assert.equal(card.status, 'running');
  assert.deepEqual([card.model, card.headingAgent, card.speed], [replied.model, null, null]);
  assert.match(card.label, /Claude Opus 5\.5/);
  const bare = toCard({ ...waiting, openModelAttachment: undefined }, true, NOW, [], null, true);
  assert.deepEqual([bare.model, bare.headingAgent], [null, 'Claude']);
  assert.notEqual(cardPrint(card), cardPrint(bare));
  assert.deepEqual(card.chips, bare.chips);
  const stopped = toCard({ ...waiting, openEffort: 'high', finished: true, interrupted: true }, true, NOW);
  assert.deepEqual([stopped.model, stopped.headingAgent, stopped.effort], [null, 'Claude', null]);
  assert.doesNotMatch(stopped.label, /high/);

  // The effort of the turn's own request joins the heading and the spoken name, and no other figure reads it.
  const requested = { ...waiting, openEffort: 'high' };
  const sent = toCard(requested, true, NOW, [], null, true);
  assert.deepEqual([card.effort, sent.effort], [null, 'high']);
  assert.match(sent.label, /Claude Opus 5\.5 high/);
  assert.notEqual(cardPrint(sent), cardPrint(card));
  assert.deepEqual(sent.chips, card.chips);
  const runtime = (one: Turn) => composerRuntimeBySession([one], new Map()).get(one.sessionId);
  assert.equal(runtime(requested)?.confirmedEffort, null);
  assert.deepEqual(runtime(requested), runtime(waiting));
  const reply = { ...requested, model: 'claude-opus-5-5' };
  assert.equal(toCard({ ...reply, effort: 'low' }, true, NOW, [], null, true).effort, 'low');
  assert.equal(toCard(reply, true, NOW, [], null, true).effort, null, 'a reply that records no effort');
});

test('current context selects the newest recorded boundary', () => {
  const held = turn({
    contextTokens: 760_000,
    contextWindow: 1_000_000,
    startedAt: 1_000,
    endedAt: 2_000,
  });
  assert.deepEqual(currentContextOf(held, null), {
    tokens: 760_000,
    window: 1_000_000,
    afterCompaction: false,
  });
  assert.equal(currentContextOf(held, compaction({ at: 3_000, contextAfter: 0 })), null);
  assert.deepEqual(
    currentContextOf(
      held,
      compaction({
        at: 3_000,
        contextAfter: 14_172,
        model: 'claude-opus-5',
      }),
    ),
    { tokens: 14_172, window: 1_000_000, afterCompaction: true },
  );
  assert.deepEqual(
    currentContextOf(
      turn({ ...held, contextTokens: 200_000, startedAt: 4_000, endedAt: 5_000 }),
      compaction({ at: 3_000, contextAfter: 14_172 }),
    ),
    { tokens: 200_000, window: 1_000_000, afterCompaction: false },
  );
});

test('a turn after compaction supplies the current session context', () => {
  const chips = sessionStats(
    [
      turn({ contextTokens: 760_000, startedAt: 1_000, endedAt: 2_000 }),
      turn({ contextTokens: 200_000, startedAt: 4_000, endedAt: 5_000 }),
    ],
    [compaction({ at: 3_000, contextAfter: 14_172 })],
  );
  assert.equal(chips.find((chip) => chip.label.includes('ctx'))?.label, '20% of 1M ctx (200k)');
});

test('commits are counted across the turns read', () => {
  const commit = { sha: 'abc1234', subject: 'x', files: 1, added: 1, removed: 0, at: 0, place: null, dir: null };
  const chips = sessionStats([turn({ commits: [commit, commit] }), turn({ commits: [commit] })], []);
  assert.equal(statOf(chips, '3 commit')?.label, '3 commits');
});

test('a turn that spent nothing is not a hole in the total, so the figure keeps no floor mark', () => {
  // A model-less turn with no usage leaves a fully priced total complete.

  const usage = { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 };
  const chips = sessionStats(
    [turn({ usage, startedAt: 1_000, endedAt: 2_000 }), turn({ model: null, startedAt: 3_000, endedAt: 4_000 })],
    [],
  );
  const cost = statOf(chips, '$');
  assert.equal(cost?.label, '$1.00');
  assert.doesNotMatch(cost!.detail, /floor/);
});

test('the session context detail includes no forecast of remaining turns', () => {
  assert.doesNotMatch(ctxDetail([turn({ contextTokens: 950_000 })]), /turns? (left|remaining)|per turn|room for/);
});

test('the context hover says what the newest turn paid for cached input reads', () => {
  // 1M cache-read tokens on opus-5: $5 per MTok at a tenth is $0.50.
  const reread = { input: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 1_000_000, output: 0, thinking: 0 };
  // The cached-input figure needs its list-price caveat beside the context facts.
  const said = 'Latest turn cached input reads: $0.50';
  assert.ok(
    hoverLines([turn({ contextTokens: 200_000, usage: reread })]).includes(said),
    `the hover does not say: ${said}`,
  );
  assert.match(ctxDetail([turn({ contextTokens: 200_000, usage: reread })]), /Estimated from API list prices\./);
  // A fact about the turn that ran, never a rate for the ones to come.
  assert.doesNotMatch(ctxDetail([turn({ contextTokens: 200_000, usage: reread })]), /per turn|turns? (left|remaining)/);
  assert.ok(
    hoverLines([
      turn({ contextTokens: 200_000, usage: reread, startedAt: 1_000, endedAt: 2_000 }),
      turn({ contextTokens: 0, finished: false, startedAt: 3_000, endedAt: 3_000 }),
    ]).includes(said),
    'a turn that waits for its first reply removes the line of the measured turn',
  );
  // No cached input reads produce no cached-read cost line.

  assert.doesNotMatch(ctxDetail([turn({ contextTokens: 200_000 })]), /cached input reads/);
  // Nor for a model the price table cannot price at all.
  assert.doesNotMatch(
    ctxDetail([turn({ contextTokens: 200_000, usage: reread, model: 'unlisted-model' })]),
    /cached input reads/,
  );
});

test('the context hover does not substitute loaded compactions for indexed evidence', () => {
  const held = [turn({ contextTokens: 200_000, startedAt: 9_000, endedAt: 9_500 })];
  const detail = ctxDetail(held, [
    compaction({ at: 9_100, trigger: 'manual' }),
    compaction({ at: 9_200, trigger: 'auto' }),
  ]);
  assert.doesNotMatch(detail, /Compactions:|Latest compaction: automatic|reason not recorded/);
});

test('one file reached through both path shapes is one file, not two', () => {
  // Slash and drive-letter normalization count the two Windows path spellings as one file.

  const chips = sessionStats(
    [
      turn({ files: [{ path: 'C:\\Users\\dev\\work\\a.ts', added: 3, removed: 0, isNew: false, edits: [] }] }),
      turn({ files: [{ path: 'c:/Users/dev/work/a.ts', added: 2, removed: 1, isNew: false, edits: [] }] }),
    ],
    [],
  );
  assert.equal(chips.find((c) => c.label.endsWith('file'))?.label, '1 file');
});

test('a path the shell names without hunks in one turn and a later turn edits keeps a partial count', () => {
  // An uncounted shell mention and a later counted edit contribute one file with partial line coverage.

  const chips = sessionStats(
    [
      turn({
        files: [
          {
            path: 'c:/repo/src/shared.ts',
            added: 0,
            removed: 0,
            isNew: false,
            edits: [],
            countsUnknown: true,
            unknownReason: 'shell',
          },
        ],
      }),
      turn({ files: [{ path: 'c:/repo/src/shared.ts', added: 5, removed: 0, isNew: false, edits: [] }] }),
    ],
    [],
  );
  const files = chips.find((c) => c.metric === 'files')!;
  assert.equal(files.name, '1 file, 5 lines added');
  assert.deepEqual(files.detail.split('\n'), [
    'Files changed: 1',
    'Lines changed: +5',
    '  Across the 2 loaded turns',
    // The sentence names its file, so it never reads as a sentence about the turns above it.
    '1 file was reported by a shell command, so its line counts are partial.',
    'Each file counts once, even when several turns change it.',
    'Line totals add up every recorded edit in those turns.',
  ]);
});

test('the cost hover explains missing pricing and still limits the total to the turns read', () => {
  const usage = { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 };
  const floor = sessionStats([turn({ usage }), turn({ usage, model: 'unlisted-model' })], []).find((c) =>
    c.label.startsWith('$'),
  );
  assert.match(floor!.detail, /Some usage could not be priced in 1 of 2 turns, so the estimated total may be low\./);
  assert.match(floor!.detail, /Over the 2 turns read, not the whole session\./);
});

test('a session cost chip carries the number its label was worded from', () => {
  // The cost figure retains its numeric estimate alongside formatted wording for aggregation.

  const usage = { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 };
  const whole = sessionStats(
    [turn({ usage, startedAt: 1_000, endedAt: 2_000 }), turn({ usage, startedAt: 3_000, endedAt: 4_000 })],
    [],
  ).find((chip) => chip.metric === 'cost');
  assert.equal(whole?.compactLabel, '$2.00');
  assert.equal(whole?.dollars, 2);
  // Every turn was priced, so the figure is the total and the label wears no mark.
  assert.equal(whole?.partial, false);

  // Auto Review's published rate prices its recorded usage without making the total partial.
  const withAutoReview = sessionStats(
    [
      turn({ usage, startedAt: 1_000, endedAt: 2_000 }),
      turn({ usage, model: 'codex-auto-review', startedAt: 3_000, endedAt: 4_000 }),
    ],
    [],
  ).find((chip) => chip.metric === 'cost');
  assert.equal(withAutoReview?.compactLabel, '$1.55');
  assert.equal(withAutoReview?.dollars, 1.55);
  assert.equal(withAutoReview?.partial, false);

  // Only cost figures carry dollars and partial fields.

  const others = sessionStats(
    [
      turn({
        usage,
        contextTokens: 620_000,
        contextWindow: 1_000_000,
        files: [{ path: '/w/a.ts', added: 4, removed: 1, isNew: false, edits: [] }],
      }),
    ],
    [],
  ).filter((chip) => chip.metric !== 'cost');
  assert.ok(others.length > 0, 'the case needs a chip that is not the cost chip');
  assert.deepEqual(
    others.map((chip) => [chip.dollars, chip.partial]),
    others.map(() => [undefined, undefined]),
  );
});

test('a step is said in the panel own words, and in the tense the call is in', () => {
  // Known tools use shared panel verbs and present tense while their calls run.

  assert.equal(said(step()), 'Read extension/src/store.ts');
  assert.equal(said(step({ status: 'running' })), 'Reading extension/src/store.ts');
  assert.equal(said(step({ name: 'Bash', detail: 'npm test' })), 'Ran npm test');
  assert.equal(said(step({ name: 'Bash', detail: 'npm test', status: 'running' })), 'Running npm test');
  assert.equal(said(step({ name: 'Grep', detail: 'livePressOver' })), 'Searched for livePressOver');
  assert.equal(said(step({ name: 'Edit', detail: 'a.ts' })), 'Edited a.ts');

  // A skill is the one row whose noun needs saying: "Loaded polish" reads as a file.
  assert.equal(said(step({ name: 'Skill', detail: 'polish' })), 'Loaded the polish skill');
  assert.equal(said(step({ name: 'Skill', detail: '' })), 'Loaded a skill');

  // An exec step with no recorded detail carries its verb alone.

  assert.equal(said(step({ name: 'exec', detail: '' })), 'Ran');
  assert.equal(said(step({ name: 'apply_patch', detail: 'src/a.ts' })), 'Edited src/a.ts');
  // A step with no detail omits the trailing colon.

  assert.equal(
    said(step({ name: 'spawn_agent', detail: '' })),
    'Started a subagent',
    'a row ends on a colon with nothing behind it, which reads as a fault',
  );
  assert.equal(said(step({ name: 'spawn_agent', detail: 'head_review' })), 'Started a subagent: head_review');
  assert.equal(said(step({ name: 'wait', detail: '' })), 'Waited for subagents');
  assert.equal(said(step({ name: 'ToolSearch', detail: 'calendar tools' })), 'Searched tools for calendar tools');
  assert.equal(said(step({ name: 'followup_task', detail: 'reviewer' })), 'Followed up with a subagent: reviewer');
  assert.equal(said(step({ name: 'view_image', detail: 'shots/panel.png' })), 'Viewed shots/panel.png');
  assert.equal(said(step({ name: 'write_stdin', detail: '' })), 'Continued command');
  assert.equal(said(step({ name: 'SubagentHandback', detail: '' })), 'Handed back the report');
  assert.equal(said(step({ name: 'SubagentHandback', detail: '', status: 'running' })), 'Handing back the report');

  // Unknown tools retain their recorded names.

  assert.equal(said(step({ name: 'DesignSync', detail: 'the canvas' })), 'DesignSync: the canvas');
  assert.equal(said(step({ name: 'DesignSync', detail: '' })), 'DesignSync');
});

test('a command that Codex rejected before it ran says so in its row and gives the recorded reason below', () => {
  const rejected = (over: Partial<TurnStep>): TurnStep => {
    const { rejectionReason, rejectedCommand, ...fields } = over;
    const made = step({ name: 'exec', status: 'failed', rejected: 'caught', detail: '', ...fields });
    Object.defineProperty(made, 'rejectionReason', { value: rejectionReason });
    Object.defineProperty(made, 'rejectedCommand', { value: rejectedCommand });
    return made;
  };
  const row = (value: TurnStep) => {
    const { line, code, figure, title, name, note, status } = logOf(turn({ steps: [value], stepCount: 1 })).rows[0];
    return { line, code, figure, title, name, note, status };
  };
  assert.deepEqual(row(rejected({ detail: 'git push', rejectionReason: 'It leaves this computer.' })), {
    line: 'Rejected',
    code: 'git push',
    figure: '',
    title: 'git push',
    name: 'Rejected git push',
    note: 'Codex rejected this command before it ran. Reason: It leaves this computer.',
    status: 'failed',
  });
  const long = `git push ${'a'.repeat(200)}`;
  const quoted = row(rejected({ rejectedCommand: long }));
  assert.deepEqual([quoted.line, quoted.title, quoted.name], ['Rejected', long, `Rejected ${long}`]);
  assert.equal(quoted.code, `${long.slice(0, 117)}...`);
  assert.deepEqual(row(rejected({})), {
    line: 'Rejected command',
    code: '',
    figure: '',
    title: '',
    name: 'Rejected command',
    note: 'Codex rejected this command before it ran.',
    status: 'failed',
  });
});

test('what the agent handed the tool is kept apart from the words about it', () => {
  // Commands, paths, patterns, and URLs remain separate from their step verbs.

  assert.deepEqual(
    [stepLine(step({ name: 'Bash', detail: 'npm test' })), stepCode(step({ name: 'Bash', detail: 'npm test' }))],
    ['Ran', 'npm test'],
  );
  assert.equal(stepCode(step()), 'extension/src/store.ts');
  assert.equal(stepCode(step({ name: 'Grep', detail: 'livePressOver' })), 'livePressOver');
  // Unknown tools also retain a separate literal argument.

  assert.deepEqual(
    [
      stepLine(step({ name: 'DesignSync', detail: 'the canvas' })),
      stepCode(step({ name: 'DesignSync', detail: 'the canvas' })),
    ],
    ['DesignSync:', 'the canvas'],
  );

  // Skill names, child descriptions, and search queries stay in prose instead of the literal-code field.

  assert.equal(stepCode(step({ name: 'Skill', detail: 'polish' })), '');
  assert.equal(stepCode(step({ name: 'Task', detail: 'find the config loader' })), '');
  assert.equal(stepCode(step({ name: 'spawn_agent', detail: 'head_review' })), '');
  assert.equal(stepCode(step({ name: 'WebSearch', detail: 'how to pin a chip' })), '');
  // And a row with no detail at all has no literal half to draw.
  assert.equal(stepCode(step({ name: 'exec', detail: '' })), '');
  // A Codex exec whose rollout named the command it ran is read the same way a Bash row is.
  assert.deepEqual(
    [
      stepLine(step({ name: 'exec', detail: 'git status --short' })),
      stepCode(step({ name: 'exec', detail: 'git status --short' })),
    ],
    ['Ran', 'git status --short'],
  );
  assert.deepEqual(
    [
      stepLine(step({ name: 'exec_command', detail: 'git status --short', status: 'running' })),
      stepCode(step({ name: 'exec_command', detail: 'git status --short' })),
    ],
    ['Running', 'git status --short'],
  );
});

test('a human tool headline leads its bounded command preview and hovers the exact command', () => {
  const exact = ['npm test', '-- --runInBand', 'x'.repeat(STEP_DETAIL_LIMIT)].join('\n');
  const command = step({
    name: 'Bash',
    sourceId: 'bash-one',
    headline: 'Run the focused checks',
    detail: stepDetail({ command: exact }),
  });
  Object.defineProperty(command, 'fullDetail', { value: exact });
  const card = toCard(turn({ steps: [command], stepCount: 1 }), false, NOW);
  const [row] = card.activity;
  assert.equal(row.sourceId, 'bash-one');
  assert.equal(row.line, 'Run the focused checks (done):');
  assert.equal(row.code.length, STEP_DETAIL_LIMIT);
  assert.equal(row.title, exact);
  assert.equal(row.name, `Run the focused checks (done): ${exact}`);
  assert.equal('fullDetail' in row, false);
});

test('an exact headline activity name includes each status once', () => {
  const cases: Array<[TurnStep['status'], string]> = [
    ['running', 'running'],
    ['done', 'done'],
    ['failed', 'failed'],
    ['interrupted', 'stopped'],
  ];
  for (const [status, word] of cases) {
    const command = step({ name: 'Bash', headline: 'Run focused checks', detail: 'npm test', status });
    Object.defineProperty(command, 'fullDetail', { value: 'npm test' });
    const [row] = logOf(turn({ steps: [command], stepCount: 1 })).rows;
    assert.equal(row.name, `Run focused checks (${word}): npm test`, status);
  }
});

test('a failed step says so in words, and nothing else carries a word at all', () => {
  // Failed steps carry an explicit failure word.

  assert.equal(stepFigure(step({ status: 'failed' })), 'failed');
  assert.equal(stepFigure(step()), '');
  assert.equal(
    stepFigure(step({ status: 'running' })),
    '',
    'a running step carries a word as well as a clock, so the row says two things at once',
  );
});

test('the rows of the log carry the clock on the one call still in flight', () => {
  const rows = logOf(
    turn({
      steps: [
        step(),
        step({ ordinal: 2, name: 'Bash', detail: 'npm test', status: 'failed', at: 2 }),
        step({ ordinal: 3, name: 'Grep', detail: 'live', status: 'running', at: 3 }),
      ],
      stepCount: 3,
    }),
  ).rows[0].steps!;
  assert.deepEqual(
    rows.map((r) => [r.kind, r.line, r.code, r.figure, r.since]),
    [
      ['step', 'Read', 'extension/src/store.ts', '', null],
      ['step', 'Ran', 'npm test', 'failed', null],
      // A figure growing beside a call that came back would read as work still being done.
      ['step', 'Searching for', 'live', '', 3],
    ],
  );
});

test('what the reader typed mid-turn is drawn among the calls, where it happened', () => {
  // The Activity log places a mid-turn prompt between the calls surrounding its submission.

  const rows = logOf(
    turn({
      steps: [step({ at: 10 }), step({ ordinal: 2, name: 'Bash', detail: 'npm test', at: 30 })],
      stepCount: 2,
      laterPrompts: [{ stepsBefore: 1, text: 'and keep the tests green', at: 20 }],
    }),
  ).rows;
  assert.deepEqual(
    rows.map((r) => [r.kind, r.line]),
    [
      ['step', 'Read'],
      ['ask', 'You asked: and keep the tests green'],
      ['step', 'Ran'],
    ],
  );
  // Prompt rows carry no literal-code field, status figure, or running clock.

  assert.deepEqual([rows[1].code, rows[1].figure, rows[1].since], ['', '', null]);

  // A prompt sent after the last call still lands, at the end.
  const after = logOf(
    turn({
      steps: [step({ at: 10 })],
      stepCount: 1,
      laterPrompts: [{ stepsBefore: 1, text: 'one more thing', at: 99 }],
    }),
  ).rows;
  assert.deepEqual(
    after.map((r) => r.kind),
    ['step', 'ask'],
  );

  // Tool calls retain transcript order independently of their timestamps.

  const unsorted = logOf(
    turn({
      steps: [step({ at: 90 }), step({ ordinal: 2, name: 'Bash', detail: 'npm test', at: 10 })],
      stepCount: 2,
      laterPrompts: [],
    }),
  ).rows[0].steps!;
  assert.deepEqual(
    unsorted.map((r) => r.line),
    ['Read', 'Ran'],
  );
});

test('Activity partitions complete interleaved commands with bounded ordinal reads', () => {
  const count = 2000;
  let ordinalReads = 0;
  const steps = Array.from({ length: count }, (_, index) => ({
    ...step({ name: 'Bash', detail: `command ${index + 1}`, at: 0, status: index % 2 ? 'failed' : 'done' }),
    get ordinal() {
      ordinalReads++;
      return index + 1;
    },
  }));
  const rows = logOf(
    turn({
      startedAt: 0,
      steps,
      stepCount: count,
      stepKinds: Array(count).fill('commands'),
      failedOrdinals: Array.from({ length: count / 2 }, (_, index) => index * 2 + 2),
      updates: Array.from({ length: count }, (_, index) => ({
        sourceId: `message-${index}`,
        kind: 'commentary',
        text: `After command ${index + 1}`,
        at: 0,
        stepsBefore: index + 1,
        status: 'done',
      })),
    }),
    null,
    false,
    10000,
  ).rows;
  assert.equal(rows.length, count * 2);
  for (let index = 0; index < count; index++) {
    assert.equal(rows[index * 2].code, `command ${index + 1}`);
    assert.equal(rows[index * 2].status, index % 2 ? 'failed' : 'done');
    assert.equal(rows[index * 2 + 1].text, `After command ${index + 1}`);
  }
  assert.ok(ordinalReads < count * 20, `${ordinalReads} ordinal reads exceed the complete Activity traversal bound`);
});

test('activity merges narration, reasoning, prompts and tools while tool totals stay tool-only', () => {
  const card = toCard(
    turn({
      steps: [
        step({ sourceId: 'read-one', at: 10 }),
        step({ ordinal: 2, sourceId: 'bash-one', name: 'Bash', detail: 'npm test', at: 30 }),
      ],
      updates: [
        {
          stepsBefore: 1,
          sourceId: 'comment-one',
          kind: 'commentary',
          text: 'I am checking the current files.',
          at: 20,
          status: 'done',
        },
        {
          stepsBefore: 1,
          sourceId: 'reason-one',
          kind: 'reasoning',
          text: 'The parser and card need one shared model.',
          at: 30,
          status: 'done',
        },
      ],
      laterPrompts: [{ stepsBefore: 1, text: 'also check the tests', at: 25 }],
      stepCount: 2,
      toolCounts: counts({ reads: 1, commands: 1 }),
      toolTally: { Read: 1, Bash: 1 },
    }),
    false,
    NOW,
  );
  assert.deepEqual(
    card.activity.map((row) => [row.kind, row.sourceId, row.text ?? row.line, row.code]),
    [
      ['step', 'read-one', 'Read', 'extension/src/store.ts'],
      ['message', undefined, 'I am checking the current files.', ''],
      ['ask', undefined, 'You asked: also check the tests', ''],
      ['reasoning', 'reason-one', 'The parser and card need one shared model.', ''],
      ['step', 'bash-one', 'Ran', 'npm test'],
    ],
  );
  assert.equal(card.activityCount, 2);
  assert.equal(card.activityName, 'Activity, 1 message, 2 steps, 1 run · 1 read, 1 prompt');
  assert.deepEqual(card.toolTally, [
    { name: 'Bash', count: 1, category: 'commands' },
    { name: 'Read', count: 1, category: 'reads' },
  ]);
});

test('a narration reaches the log whole so its rendered block owns the bound', () => {
  // Activity messages retain complete text so their rendered blocks own truncation.

  const ordinary = `Checking the parser. ${'x'.repeat(400)}`;
  const past = `Checking the parser\n${'x'.repeat(NARRATION_DETAIL_LIMIT * 2)}`;
  const [whole, cut] = logOf(
    turn({
      updates: [
        { stepsBefore: 0, sourceId: 'comment-ordinary', kind: 'commentary', text: ordinary, at: 1, status: 'done' },
        { stepsBefore: 0, sourceId: 'comment-long', kind: 'commentary', text: past, at: 2, status: 'done' },
      ],
    }),
  ).rows;
  assert.equal(whole.kind, 'message');
  assert.equal(whole.text, ordinary, 'an ordinary narration block was cut');
  assert.equal(whole.code, '');
  assert.equal(cut.text, past);
  assert.ok(NARRATION_DETAIL_LIMIT > STEP_DETAIL_LIMIT, 'prose is bounded wider than a tool argument');
});

test('live protocol activity joins the card without changing recorded tool totals', () => {
  const base = turn({
    startedAt: 1_000,
    finished: false,
    steps: [{ ordinal: 1, name: 'Read', sourceId: 'recorded', detail: 'one.ts', at: 1_100, status: 'done' }],
    updates: [
      {
        stepsBefore: 0,
        sourceId: 'same-comment',
        kind: 'commentary',
        text: 'Already recorded.',
        at: 1_150,
        status: 'done',
      },
    ],
    stepCount: 1,
    toolUses: 1,
    stepKinds: ['reads'],
  });
  const exact = `npm test\n${'x'.repeat(STEP_DETAIL_LIMIT * 2)}`;
  const merged = withLiveActivity(base, [
    { sourceId: 'recorded', kind: 'tool', name: 'Read', headline: 'Read', detail: 'one.ts', status: 'done', at: 1_100 },
    {
      sourceId: 'same-comment',
      kind: 'commentary',
      name: 'Update',
      headline: 'Worked',
      detail: 'Already recorded.',
      status: 'done',
      at: 1_150,
    },
    {
      sourceId: 'live-comment',
      kind: 'commentary',
      name: 'Update',
      headline: 'Working',
      detail: 'Checking the renderer.',
      status: 'running',
      at: 1_200,
    },
    {
      sourceId: 'live-command',
      kind: 'tool',
      name: 'Bash',
      headline: 'Run focused checks',
      detail: exact,
      status: 'running',
      at: 1_300,
    },
  ]);
  assert.notEqual(merged, base);
  assert.equal(merged.stepCount, 1);
  assert.equal(merged.toolUses, 1);
  assert.deepEqual(merged.stepKinds, ['reads', 'commands']);
  assert.deepEqual(base.stepKinds, ['reads']);
  assert.deepEqual(
    merged.updates.map((update) => update.sourceId),
    ['same-comment', 'live-comment'],
  );
  assert.deepEqual(
    merged.steps.map((item) => item.sourceId),
    ['recorded', 'live-command'],
  );
  assert.equal(merged.steps[1].headline, 'Run focused checks');
  assert.equal(merged.steps[1].detail.length, STEP_DETAIL_LIMIT);
  assert.equal(merged.steps[1].fullDetail, exact);
  assert.equal(Object.keys(merged.steps[1]).includes('fullDetail'), false);
});

test('live activity retains any exact detail changed by its preview', () => {
  const path = `C:\\workspace\\${'deep-folder\\'.repeat(20)}file.ts`;
  const merged = withLiveActivity(turn({ startedAt: 1_000, finished: false }), [
    { sourceId: 'read-one', kind: 'tool', name: 'Read', headline: 'Read', detail: path, status: 'running', at: 1_100 },
    {
      sourceId: 'plan-one',
      kind: 'plan',
      name: 'update_plan',
      headline: 'Updated the plan',
      detail: 'Implement parser',
      status: 'done',
      at: 1_200,
    },
  ]);
  assert.deepEqual(
    merged.steps.map((step) => step.fullDetail),
    [path, undefined],
  );
  assert.deepEqual(
    logOf(merged).rows[0].steps!.map((row) => row.title),
    [path, 'Implement parser'],
  );
  assert.equal(logOf(merged).rows[0].steps![0].name, `Reading ${path} running`);
});

for (const recordedCount of [0, 1]) {
  test(`Activity heading and run agree with ${recordedCount ? 'recorded plus live' : 'live-only'} calls`, () => {
    const base = turn({
      startedAt: 1_000,
      endedAt: 1_100,
      finished: false,
      stepCount: recordedCount,
      stepKinds: recordedCount ? ['reads'] : [],
      steps: recordedCount ? [step({ sourceId: 'read', at: 1_100 })] : [],
    });
    const read = {
      sourceId: 'read',
      kind: 'tool' as const,
      name: 'Read',
      headline: '',
      detail: 'one.ts',
      status: 'done' as const,
      at: 1_100,
    };
    const command = { ...read, sourceId: 'command', name: 'Bash', detail: 'npm test', at: 1_200 };
    const shown = withLiveActivity(base, recordedCount ? [command] : [read, command]);
    const card = toCard(shown, true, 1_300);
    const [run] = card.activity;
    assert.deepEqual(
      [card.activityCount, card.activityName, card.activityTools, run.count, run.mix],
      [2, 'Activity, 2 steps, 1 run · 1 read', '1 run · 1 read', 2, '1 run · 1 read'],
    );
    assert.equal(shown.stepCount, recordedCount);
    assert.equal(base.stepCount, recordedCount);
    if (!recordedCount) {
      const single = toCard(withLiveActivity(base, [command]), true, 1_300);
      assert.deepEqual(
        [single.activityCount, single.activityName, single.activityTools, single.activity[0].kind],
        [1, 'Activity, 1 step, 1 run', '1 run', 'step'],
      );
    }
  });
}

test('a category that only live calls or a saved Codex edit reach has popover rows', () => {
  const live = (agent: 'claude' | 'codex', name: string, kind: 'tool' | 'collaboration' = 'tool', headline = '') => {
    const base = turn({ agent, startedAt: 1_000, finished: false });
    const item = { sourceId: name, kind, name, headline, detail: 'a.ts', status: 'done' as const, at: 1_100 };
    return { base, shown: withLiveActivity(base, [item]) };
  };
  const cases: { base: Turn; shown: Turn; rows: ToolTallyRow[] }[] = [
    { ...live('claude', 'Read'), rows: [{ name: 'Read', count: 1, category: 'reads', unrecorded: 1 }] },
    { ...live('codex', 'Shell'), rows: [{ name: 'Shell', count: 1, category: 'commands', unrecorded: 1 }] },
    { ...live('codex', 'Edit'), rows: [{ name: 'Edit', count: 1, category: 'edits', unrecorded: 1 }] },
    {
      ...live('codex', 'spawn_agent', 'collaboration', 'Started an agent'),
      rows: [{ name: 'Started an agent', count: 1, category: 'agents', unrecorded: 1 }],
    },
    { ...live('claude', 'Skill'), rows: [] },
  ];
  const saved = turn({
    agent: 'codex',
    stepCount: 1,
    toolTally: { exec: 1 },
    stepKinds: ['edits'],
    steps: [step({ name: 'apply_patch' })],
  });
  cases.push({
    base: saved,
    shown: saved,
    rows: [
      { name: 'apply_patch', count: 1, category: 'edits' },
      { name: 'exec', count: 1, category: 'commands' },
    ],
  });
  for (const { shown, rows } of cases) {
    const input = structuredClone(shown);
    const card = toCard(shown, true, 1_300);
    assert.deepEqual(card.toolTally, rows);
    for (const { key } of card.activityToolCategories) assert.ok(card.toolTally.some((row) => row.category === key));
    assert.deepEqual(shown, input);
  }
});

test('totals without step kinds fill no row from the steps', () => {
  const saved = turn({
    stepCount: 1,
    toolCounts: { ...turn({}).toolCounts, other: 1 },
    stepKinds: [],
    steps: [step({ name: 'Read' })],
  });
  assert.deepEqual(toCard(saved, true, 1_300).toolTally, []);
});

test('a category with a recorded row gets no filled row', () => {
  const base = turn({
    startedAt: 1_000,
    finished: false,
    stepCount: 1,
    toolTally: { Read: 1 },
    stepKinds: ['reads'],
    steps: [step({ name: 'Read', sourceId: 'recorded' })],
  });
  const call = { kind: 'tool' as const, headline: '', detail: 'a.ts', status: 'done' as const, at: 1_100 };
  const shown = withLiveActivity(base, [{ ...call, sourceId: 'live', name: 'Read' }]);
  assert.deepEqual(toCard(shown, true, 1_300).toolTally, [{ name: 'Read', count: 1, category: 'reads' }]);
});

test('an interrupted live command remains interrupted on its activity row', () => {
  const merged = withLiveActivity(turn({ startedAt: 1_000, finished: false }), [
    {
      sourceId: 'stopped-command',
      kind: 'tool',
      name: 'Shell',
      headline: 'Run focused checks',
      detail: 'npm test',
      status: 'interrupted',
      at: 1_100,
    },
  ]);
  assert.equal(merged.steps[0].status, 'interrupted');
  const [row] = logOf(merged).rows;
  assert.equal(row.status, 'interrupted');
  assert.equal(row.line, 'Run focused checks (stopped):');
});

test('live activity before the turn is not attached to it', () => {
  const base = turn({ startedAt: 2_000, finished: false });
  assert.equal(
    withLiveActivity(base, [
      {
        sourceId: 'older',
        kind: 'commentary',
        name: 'Update',
        headline: 'Worked',
        detail: 'This belonged to an earlier turn.',
        status: 'done',
        at: 1_999,
      },
    ]),
    base,
  );
});

test('a sent image without words stays on the card until its own record arrives', () => {
  const running = turn({ startedAt: 1_000, endedAt: 9_000, finished: false });
  const sent = { text: 'Attached: pasted.png', at: 5_000, midTurn: true, attachmentOnly: true as const };
  const record = (at: number) => ({ text: 'Attached: image', at, stepsBefore: 0, attachmentOnly: true as const });
  assert.deepEqual(pendingAskOf(running, sent, true), {
    text: 'Attached: pasted.png',
    at: 5_000,
    stepsBefore: 0,
    attachmentOnly: true,
  });
  assert.equal(pendingAskOf({ ...running, laterPrompts: [record(5_100)] }, sent, true), null);
  const next = { ...sent, at: 6_000 };
  assert.ok(pendingAskOf({ ...running, laterPrompts: [record(5_100)] }, next, true));
  assert.equal(pendingAskOf({ ...running, laterPrompts: [record(6_050)] }, next, true), null);
  const typed = { text: 'Attached: image', at: 5_000, midTurn: true };
  assert.ok(
    pendingAskOf({ ...running, laterPrompts: [record(5_100)] }, typed, true),
    'an attachment label removed words the reader typed',
  );
});

test('a prompt the panel has sent and the transcript has not caught up with is on the card', () => {
  // A submitted mid-turn prompt appears before the transcript records its matching text.

  const running = turn({ startedAt: 1_000, endedAt: 9_000, finished: false });
  const sent = { text: 'follow up msg test', at: 5_000, midTurn: true };
  const ask = pendingAskOf(running, sent, true);
  assert.deepEqual(ask, { text: 'follow up msg test', at: 5_000, stepsBefore: 0 });

  // A matching recorded prompt removes its pending copy.

  assert.equal(
    pendingAskOf({ ...running, laterPrompts: [{ stepsBefore: 0, text: 'follow up msg test', at: 5_100 }] }, sent, true),
    null,
  );

  // A press that started its own turn is not one of these, whatever else is true.
  assert.equal(pendingAskOf(running, { ...sent, midTurn: false }, true), null);
  // Nor is one made before this turn began: it belongs to whatever turn was running then.
  assert.equal(pendingAskOf(running, { ...sent, at: 500 }, true), null);
  // And a turn that has stopped answers nothing more, so nothing is pending on it.
  assert.equal(pendingAskOf(running, sent, false), null);
  // A compaction press carries none of the reader's words and leaves no line on the card.
  assert.equal(pendingAskOf(running, { ...sent, text: '' }, true), null);
  assert.equal(pendingAskOf(running, null, true), null);
});

test('a pending prompt keeps its submitted position after later recorded and live calls', () => {
  const base = turn({
    startedAt: 1_000,
    endedAt: 9_000,
    finished: false,
    stepCount: 1,
    stepKinds: ['commands'],
    steps: [step({ ordinal: 1, sourceId: 'first', at: 2_000 })],
  });
  const live = [
    {
      sourceId: 'live-first',
      kind: 'tool' as const,
      name: 'Bash',
      headline: '',
      detail: 'first live call',
      status: 'done' as const,
      at: 3_000,
    },
  ];
  const shown = withLiveActivity(base, live);
  const sent = {
    text: 'Keep this between calls',
    at: 4_000,
    midTurn: true,
    stepsBefore: Math.max(shown.stepCount, ...shown.steps.map((step) => step.ordinal)),
  };
  const later = withLiveActivity(
    {
      ...base,
      stepCount: 2,
      stepKinds: ['commands', 'commands'],
      steps: [...base.steps, step({ ordinal: 2, sourceId: 'live-first', at: 3_000 })],
    },
    [...live, { ...live[0], sourceId: 'live-later', at: 5_000 }],
  );
  const card = toCard(later, true, 9_000, [], sent);
  assert.deepEqual(
    card.activity.map((row) => [row.kind, row.id]),
    [
      ['run', 'run:1'],
      ['ask', undefined],
      ['step', 'step:3'],
    ],
  );
  const recordedLater = { ...later, stepCount: 3 };
  assert.deepEqual(toCard(recordedLater, true, 9_000, [], sent).activity, card.activity);
});

test('a slash command sent mid-turn stops being pending once the transcript carries it', () => {
  // Slash-command tags normalize to the submitted line so the card removes its pending copy.

  const running = turn({ startedAt: 1_000, endedAt: 9_000, finished: false });
  const sent = { text: '/write-ppm-docs review the plugin pages', at: 5_000, midTurn: true };
  const recorded = cleanPrompt(
    '<command-message>write-ppm-docs</command-message>\n<command-name>/write-ppm-docs</command-name>\n<command-args>review the plugin pages</command-args>',
  );
  assert.equal(recorded, sent.text, 'the recorded prompt reads as a different prompt from the one the composer holds');
  assert.equal(
    pendingAskOf({ ...running, laterPrompts: [{ stepsBefore: 0, text: recorded, at: 5_100 }] }, sent, true),
    null,
    'the card draws the pending copy beside the recorded one',
  );
});

test('the card says which of the prompts on it the transcript has and which it has just sent', () => {
  const card = toCard(
    turn({
      startedAt: NOW - 60_000,
      endedAt: NOW,
      finished: false,
      laterPrompts: [{ stepsBefore: 1, text: 'the recorded one', at: NOW - 40_000 }],
      steps: [step({ at: NOW - 50_000 })],
      stepCount: 1,
    }),
    true,
    NOW,
    [],
    { text: 'the one just sent', at: NOW - 10_000, midTurn: true },
  );
  assert.deepEqual(
    card.laterPrompts.map((a) => [a.text, a.label]),
    [
      ['the recorded one', CARD_ACTIONS.askedMidTurn],
      ['the one just sent', CARD_ACTIONS.askedJustSent],
    ],
  );
  // This pending prompt follows all recorded calls in the Activity log.

  assert.deepEqual(
    card.activity.map((r) => [r.kind, r.line]),
    [
      ['step', 'Read'],
      ['ask', 'You asked: the recorded one'],
      ['ask', 'You asked: the one just sent'],
    ],
  );
  // A finished turn takes none of it: nothing more is coming back on that card.
  const done = toCard(turn({ startedAt: NOW - 60_000, endedAt: NOW - 1_000 }), false, NOW, [], {
    text: 'the one just sent',
    at: NOW - 10_000,
    midTurn: true,
  });
  assert.deepEqual(done.laterPrompts, []);
});

test('the log control counts what is under it, which is not only the calls', () => {
  // Activity counts include prompts even when the turn made no tool calls.

  const asked = toCard(
    turn({
      steps: [],
      stepCount: 0,
      toolCounts: counts(),
      laterPrompts: [{ stepsBefore: 0, text: 'and keep the tests green', at: 2 }],
    }),
    false,
    NOW,
  );
  assert.equal(asked.activityName, 'Activity, 1 prompt');
  assert.ok(!asked.activityName.includes('0 steps'), 'the control counts calls that were never made');

  // Activity names list tool counts before prompt counts.

  const both = toCard(
    turn({
      steps: [step()],
      stepCount: 3,
      toolCounts: counts({ reads: 3 }),
      laterPrompts: [
        { stepsBefore: 0, text: 'one', at: 2 },
        { stepsBefore: 0, text: 'two', at: 3 },
      ],
    }),
    false,
    NOW,
  );
  assert.equal(both.activityName, 'Activity, 3 steps, 3 read, 2 prompts');

  // Without later prompts, Activity names contain tool counts alone.

  assert.equal(
    toCard(turn({ steps: [step()], stepCount: 1, toolCounts: counts({ reads: 1 }) }), false, NOW).activityName,
    'Activity, 1 step, 1 read',
  );
});

test('a card says how many steps it is not showing', () => {
  // Activity rows report earlier omitted steps separately from visible steps.

  assert.equal(logOf(turn({ steps: [step()], stepCount: 1 })).rows[0].earlierLine, undefined);
  assert.equal(logOf(turn({ steps: [step({ ordinal: 2 })], stepCount: 2 })).rows[0].earlierLine, 'and 1 earlier step');
  assert.equal(
    logOf(turn({ steps: [step({ ordinal: 92 })], stepCount: 92 })).rows[0].earlierLine,
    'and 91 earlier steps',
  );
});

test('the capped log retains messages, original run counts, failures and tool mixes', () => {
  const fixture = turn({
    stepCount: 65,
    stepKinds: Array(65).fill('reads'),
    failedOrdinals: [1],
    toolCounts: counts({ reads: 65 }),
    steps: Array.from({ length: 60 }, (_, n) => step({ ordinal: n + 6, at: 100 + n })),
    updates: Array.from({ length: 6 }, (_, n) => ({
      kind: 'commentary',
      sourceId: `message-${n}`,
      text: `Message ${n + 1}`,
      at: 99 - n,
      status: 'done',
      stepsBefore: (n + 1) * 10,
    })),
    answers: [{ text: 'An earlier reply', at: 95, stepsBefore: 20 }],
    summary: 'Closing response',
    laterPrompts: [{ text: 'Also check the tests', at: 94, stepsBefore: 30 }],
  });
  const log = logOf(fixture);
  assert.equal(log.rows.filter((row) => row.kind === 'message').length, 7);
  assert.equal(log.rows.filter((row) => row.messageKind === 'answer').length, 1);
  assert.equal(log.rows.filter((row) => row.kind === 'ask').length, 1);
  const runs = log.rows.filter((row) => row.kind === 'run');
  assert.deepEqual(
    runs.map((row) => row.count),
    [10, 10, 10, 10, 10, 10, 5],
  );
  assert.equal(runs[0].earlier, 5);
  assert.equal(runs[0].failed, 1);
  assert.equal(runs[0].mix, '10 read');
  assert.match(runs[0].label!, /10 tool calls, 1 failed, 5 earlier, 10 read/);
  assert.deepEqual(log.counts, ['7 messages', '1 reply']);
  const card = toCard(fixture, false, NOW);
  assert.deepEqual(card.activityCounts, log.counts);
  assert.equal(card.activityTools, '65 read');
  assert.match(card.activityName, /^Activity, 7 messages, 1 reply,/);
  assert.match(card.toolMix, /^7 messages, 1 reply/);
  assert.equal(
    CARD_CONTENT_FIELDS.some((field: string) => ['activityOpen', 'activityMore'].includes(field)),
    false,
  );

  const empty = logOf({ ...fixture, steps: fixture.steps.filter((step) => step.ordinal > 10) }).rows[0];
  assert.equal(empty.kind, 'run');
  assert.equal(empty.earlier, empty.count);
  assert.equal(empty.count, 10);
  assert.equal(empty.mix, '10 read');
  assert.equal(empty.failed, 1);
  assert.equal(empty.steps!.length, 0);
  assert.equal(logOf(turn({ stepCount: 1, steps: [step()] })).rows[0].kind, 'step');
  const active = turn({ stepCount: 2, steps: [step(), step({ ordinal: 2, status: 'running' })] });
  assert.equal(logOf(active, null, true).rows[0].inFlight, true);
  assert.equal(logOf(active, null, false).rows[0].inFlight, false);
  assert.equal(
    logOf({ ...active, steps: active.steps.map((step) => ({ ...step, status: 'done' })) }).rows[0].inFlight,
    false,
  );
});

test('the folded card names what the agent is on, and only while it is on something', () => {
  // The folded doing line names only a newest step that is still running.

  assert.equal(doingOf(turn({ steps: [step({ status: 'running' })], stepCount: 1 }))?.name, 'Read');
  assert.equal(doingOf(turn({ steps: [step()], stepCount: 1 })), null);
  assert.equal(doingOf(turn({ steps: [], stepCount: 0 })), null);
  // When two steps run together, the doing line names the newest one.

  const both = turn({
    steps: [step({ status: 'running' }), step({ name: 'Bash', detail: 'npm test', status: 'running' })],
    stepCount: 2,
  });
  assert.equal(doingOf(both)?.name, 'Bash');
});

test('the card carries the log, its heading and what the agent is doing', () => {
  const running = toCard(
    turn({
      steps: [step({ ordinal: 4, name: 'Bash', detail: 'npm test', status: 'running' })],
      stepCount: 4,
      toolCounts: counts({ reads: 2, commands: 2 }),
      endedAt: Date.now(),
      finished: false,
    }),
    true,
    Date.now(),
  );
  assert.equal(running.activityCount, 4);
  assert.equal(running.activityWord, 'Activity');
  assert.ok(running.activityName.includes('4 steps'), 'the control never says how much it opens');
  assert.ok(running.activityName.includes('Activity'));
  assert.equal('activityOpen' in running, false);
  assert.equal('activityMore' in running, false);
  assert.equal(running.doing, 'Running');
  assert.equal(running.doingCode, 'npm test', 'the folded line drew the command as prose');
  assert.equal(running.doingSince, running.activity[0].steps![0].since);

  // Finished turns carry no current doing line or running clock.
  const done = toCard(turn({ steps: [step()], stepCount: 1 }), false);
  assert.equal('activityOpen' in done, false);
  assert.equal(done.doing, '', 'a finished card still says the agent is doing something');
  assert.equal(done.doingCode, '');
  assert.equal(done.doingSince, null);
});

test('a folded running card uses the latest commentary when no tool is running', () => {
  const running = toCard(
    turn({
      steps: [step({ status: 'done', at: NOW - 20_000 })],
      updates: [
        {
          stepsBefore: 0,
          sourceId: 'older',
          kind: 'commentary',
          text: 'I am reading the plan.',
          at: NOW - 10_000,
          status: 'done',
        },
        {
          stepsBefore: 0,
          sourceId: 'reasoning',
          kind: 'reasoning',
          text: 'Internal clear summary.',
          at: NOW - 5_000,
          status: 'done',
        },
        {
          stepsBefore: 0,
          sourceId: 'newer',
          kind: 'commentary',
          text: 'I am preparing the result.',
          at: NOW - 1_000,
          status: 'done',
        },
      ],
      stepCount: 1,
      startedAt: NOW - 60_000,
      endedAt: NOW,
      finished: false,
    }),
    true,
    NOW,
  );
  assert.equal(running.doing, 'I am preparing the result.');
  assert.equal(running.doingCode, '');
  assert.equal(running.doingSince, null);

  const screenshot =
    'The [ship skill](C:/work/skills/ship/SKILL.md) says a test that also fails on the base \u201cstill blocks the landing.\u201d\nThat is why these failures need a scope decision. The category budget remains authorized.';
  const readable =
    'The ship skill says a test that also fails on the base \u201cstill blocks the landing.\u201d That is why these failures need a scope decision. The category budget remains authorized.';
  const cases = [
    [screenshot, readable.slice(0, 117) + '...'],
    [
      'Read [the **plan**](https://example.com/' + 'x'.repeat(200) + ')\nthen\tcontinue.',
      'Read the plan then continue.',
    ],
    [
      '`[sample](target) &amp; **bold**` and \\[escaped](target)',
      '[sample](target) &amp; **bold** and [escaped](target)',
    ],
    ['&amp; &lt; &quot; &#39; &amp;lt; &#65; &copy;', '&amp; &lt; &quot; &#39; &amp;lt; &#65; &copy;'],
    ['Read [plan](a).  \nThen continue.', 'Read plan. Then continue.'],
    ['Read [plan](a).\\\nThen continue.', 'Read plan. Then continue.'],
    ['Literal <br> and `<br/>` and \\<br> and &lt;br&gt;.', 'Literal <br> and <br/> and <br> and &lt;br&gt;.'],
    ['[label][ref]\n\n[ref]: https://example.com', '[label][ref] [ref]: https://example.com'],
    ['```markdown\n[sample](target) &amp; **bold**\n```', '```markdown [sample](target) &amp; **bold** ```'],
    ['~~~text\n[sample](target)\n~~~', '~~~text [sample](target) ~~~'],
    ['> - ```markdown\n>   [sample](target)\n>   ```', '> - ```markdown > [sample](target) > ```'],
    ['Before [one](a).\n```text\n[two](b)\n```\nAfter [three](c).', 'Before one. ```text [two](b) ``` After three.'],
  ];
  for (const [text, expected] of cases) {
    const card = toCard(
      turn({
        steps: [],
        stepCount: 0,
        updates: [
          {
            stepsBefore: 0,
            sourceId: 'older',
            kind: 'commentary',
            text: '[older](target)',
            at: NOW - 2_000,
            status: 'done',
          },
          { stepsBefore: 0, sourceId: 'newer', kind: 'commentary', text, at: NOW - 1_000, status: 'running' },
        ],
        startedAt: NOW - 60_000,
        endedAt: NOW,
        finished: false,
      }),
      true,
      NOW,
    );
    assert.equal(card.doing, expected, text);
    assert.equal(card.doingCode, '');
    assert.equal(card.doingSince, NOW - 1_000);
    assert.equal(card.activity.find((row) => row.kind === 'message' && row.at === NOW - 1_000)?.text, text);
  }

  const withTool = toCard(
    turn({
      steps: [step({ name: 'Bash', detail: 'npm test', status: 'running', at: NOW - 500 })],
      updates: [
        {
          stepsBefore: 0,
          sourceId: 'newer',
          kind: 'commentary',
          text: 'I am preparing [the result](https://example.com).',
          at: NOW - 100,
          status: 'done',
        },
      ],
      stepCount: 1,
      startedAt: NOW - 60_000,
      endedAt: NOW,
      finished: false,
    }),
    true,
    NOW,
  );
  assert.equal(withTool.doing, 'Running');
  assert.equal(withTool.doingCode, 'npm test');
});

test('a folded running card reuses unchanged commentary and refreshes changed text', () => {
  const text = 'Read [the plan](https://example.com/plan) then continue.';
  const update = {
    stepsBefore: 0,
    sourceId: 'latest',
    kind: 'commentary' as const,
    text,
    at: NOW - 1_000,
    status: 'running' as const,
  };
  const input = turn({
    summary: '',
    steps: [],
    stepCount: 0,
    updates: [update],
    startedAt: NOW - 60_000,
    endedAt: NOW,
    finished: false,
  });
  const renders = vi.spyOn(richtext, 'renderInlineMarkdown');
  const commentaryCalls = () => renders.mock.calls.filter(([source]) => source === update.text).length;
  try {
    assert.equal(toCard(input, true, NOW).doing, 'Read the plan then continue.');
    assert.equal(commentaryCalls(), 1);
    renders.mockClear();
    assert.equal(toCard({ ...input }, true, NOW + 100).doing, 'Read the plan then continue.');
    assert.equal(commentaryCalls(), 0, 'unchanged commentary was parsed again');

    update.text = 'Check [the result](https://example.com/result).';
    renders.mockClear();
    const changed = toCard(input, true, NOW + 200);
    assert.equal(changed.doing, 'Check the result.');
    assert.equal(commentaryCalls(), 1);
    assert.equal(changed.activity.find((row) => row.kind === 'message')?.text, update.text);
    renders.mockClear();
    assert.equal(toCard(input, true, NOW + 300).doing, 'Check the result.');
    assert.equal(commentaryCalls(), 0);

    input.updates = [{ ...update, text }];
    renders.mockClear();
    assert.equal(toCard(input, true, NOW + 400).doing, 'Read the plan then continue.');
    assert.equal(renders.mock.calls.filter(([source]) => source === text).length, 1);

    input.updates = [];
    const live = {
      sourceId: 'live-commentary',
      kind: 'commentary' as const,
      name: 'Update',
      headline: '',
      detail: text,
      status: 'done' as const,
      at: NOW - 1_000,
    };
    renders.mockClear();
    assert.equal(toCard(withLiveActivity(input, [live]), true, NOW).doing, 'Read the plan then continue.');
    assert.equal(renders.mock.calls.filter(([source]) => source === text).length, 1);
    renders.mockClear();
    assert.equal(toCard(withLiveActivity(input, [live]), true, NOW + 100).doing, 'Read the plan then continue.');
    assert.equal(renders.mock.calls.filter(([source]) => source === text).length, 0);
    live.detail = update.text;
    renders.mockClear();
    assert.equal(toCard(withLiveActivity(input, [live]), true, NOW + 200).doing, 'Check the result.');
    assert.equal(commentaryCalls(), 1);
  } finally {
    renders.mockRestore();
  }
});

// Next-turn cost basis uses the context-setting request's timestamp and cache lifetime, independently of aggregate turn usage and later activity.

const CONTEXT_REQUEST = {
  at: 9_000,
  lifetime: '1h' as const,
  inferenceClass: null,
  serviceTier: null,
  readBack: true,
  outputTokens: 100,
};

test('the floor is dated by the request that set the level, not by the end of the turn', () => {
  // Tool results, interruptions, and notifications do not refresh the model request's cache timestamp.

  const held = turn({
    contextTokens: 620_000,
    contextWindow: 1_000_000,
    startedAt: 1_000,
    endedAt: 7_200_000,
    contextRequest: CONTEXT_REQUEST,
  });
  assert.equal(
    nextTurnBasisOf(held, null)?.lastRequestAt,
    9_000,
    'the turn own clock dates the cache, so a long tool run reads as a fresh request',
  );
});

test('the lifetime comes from that request, not from what the whole turn wrote', () => {
  // The latest request's five-minute lifetime outranks earlier one-hour writes in aggregate usage.

  const held = turn({
    contextTokens: 620_000,
    contextWindow: 1_000_000,
    usage: {
      requests: 4,
      input: 0,
      cacheWrite1h: 620_000,
      cacheWrite5m: 6_000,
      cacheRead: 500_000,
      output: 100,
      thinking: 0,
    },
    contextRequest: { ...CONTEXT_REQUEST, lifetime: '5m' as const },
  });
  assert.equal(nextTurnBasisOf(held, null)?.tier, '5m');
});

test('the next request adds only the latest answer to its recorded input', () => {
  const held = turn({
    contextTokens: 271_999,
    usage: {
      requests: 4,
      input: 271_999,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheRead: 0,
      output: 80_000,
      thinking: 0,
    },
    contextRequest: { ...CONTEXT_REQUEST, outputTokens: 2 },
  });
  const basis = nextTurnBasisOf(held, null);
  assert.equal(basis?.tokens, 271_999);
  assert.equal(
    basis?.outputTokens,
    2,
    'the turn output total includes older answers that its last request input already contains',
  );
});

test('a request naming no lifetime leaves the panel with none to report', () => {
  const held = turn({
    contextTokens: 620_000,
    contextWindow: 1_000_000,
    usage: {
      requests: 1,
      input: 0,
      cacheWrite1h: 620_000,
      cacheWrite5m: 0,
      cacheRead: 0,
      output: 100,
      thinking: 0,
    },
    contextRequest: { ...CONTEXT_REQUEST, lifetime: null },
  });
  // The write above is charged at the hour because that is the price fallback. It is not
  // evidence that an hour was bought, and the basis must not report it as one.
  assert.equal(nextTurnBasisOf(held, null)?.tier, null);
});

test('the floor carries what the request was billed under', () => {
  const held = turn({
    contextTokens: 620_000,
    contextWindow: 1_000_000,
    contextRequest: { ...CONTEXT_REQUEST, inferenceClass: 'in-region' as const, serviceTier: 'priority' },
  });
  const basis = nextTurnBasisOf(held, null);
  assert.equal(basis?.inferenceClass, 'in-region');
  assert.equal(basis?.serviceTier, 'priority');
});

test('a turn with no recorded request has no forward price', () => {
  const held = turn({ contextTokens: 620_000, contextWindow: 1_000_000, startedAt: 1_000, endedAt: 2_000 });
  assert.equal(nextTurnBasisOf(held, null), null, 'a price without the last answer would understate the next request');
});

test('an unfinished turn has no forward price until a request measures its later tool results', () => {
  const held = turn({
    contextTokens: 620_000,
    contextWindow: 1_000_000,
    startedAt: 1_000,
    endedAt: 90_000,
    finished: false,
    interrupted: true,
    contextRequest: CONTEXT_REQUEST,
    steps: [{ ordinal: 1, name: 'Read', detail: 'a large result', at: 80_000, status: 'done' }],
  });
  assert.equal(
    nextTurnBasisOf(held, null),
    null,
    'the last request cannot measure a tool result that arrived after it',
  );
});

test('a newer compaction claims no cache for the history it just wrote', () => {
  const held = turn({
    contextTokens: 760_000,
    contextWindow: 1_000_000,
    startedAt: 1_000,
    endedAt: 2_000,
    contextRequest: CONTEXT_REQUEST,
  });
  const basis = nextTurnBasisOf(
    held,
    compaction({
      at: 30_000,
      contextAfter: 14_172,
      model: 'claude-sonnet-5',
    }),
  );
  assert.equal(basis?.tokens, 14_172);
  assert.equal(basis?.outputTokens, 0);
  assert.equal(basis?.model, 'claude-sonnet-5');
  // The compaction timestamp becomes the latest request time.
  assert.equal(basis?.lastRequestAt, 30_000);
  // Compacted context carries neither the preceding request's cache lifetime nor its cache-read evidence.

  assert.equal(basis?.tier, null);
  assert.equal(basis?.readBack, false);
  // afterCompaction distinguishes replacement context from missing cache evidence.

  assert.equal(basis?.afterCompaction, true);
});

// A compaction can follow the last model request while preceding later turn activity.

test('a compaction newer than the last request drops the cache, whenever the turn ended', () => {
  const held = turn({
    contextTokens: 620_000,
    contextWindow: 1_000_000,
    startedAt: 1_000,
    endedAt: 90_000,
    contextRequest: CONTEXT_REQUEST,
  });
  const basis = nextTurnBasisOf(held, compaction({ at: 30_000, contextAfter: 14_172, model: 'claude-sonnet-5' }));
  assert.equal(basis?.afterCompaction, true, 'the cache state is dated from the end of the turn');
  assert.equal(basis?.tier, null, 'the lifetime the request before the compaction bought is carried over');
  assert.equal(basis?.readBack, false);
  assert.equal(basis?.lastRequestAt, 30_000, 'the compaction is the newest request and is not the clock');
  assert.equal(basis?.tokens, 14_172);
  assert.equal(basis?.outputTokens, 0);
  assert.equal(basis?.model, 'claude-sonnet-5');
});

test('no floor at all where there is no current context to price', () => {
  assert.equal(nextTurnBasisOf(null, null), null);
  assert.equal(
    nextTurnBasisOf(
      turn({ contextTokens: 760_000, startedAt: 1_000, endedAt: 2_000 }),
      compaction({ at: 3_000, contextAfter: 0 }),
    ),
    null,
    'a compaction with no recorded result leaves the earlier level in place',
  );
});

test('the card draws one row for each skill, in the order the turn first loaded it', () => {
  const card = toCard(
    turn({
      skillUses: [
        skillUse({ sourceId: 'a1', name: 'polish', at: 1_000 }),
        skillUse({
          sourceId: 'b1',
          name: 'panel-mockup',
          at: 2_000,
          evidence: 'best-effort',
          description: 'Review the panel and draw a mockup of it.',
          fullDescription: 'Review the panel and draw a mockup of it, then compare candidates.',
          path: 'C:\\repo\\.claude\\skills\\panel-mockup\\SKILL.md',
        }),
        skillUse({ sourceId: 'a2', name: 'polish', at: 3_000 }),
      ],
      skillUseCount: 3,
    }),
    false,
    NOW,
  );
  assert.deepEqual(card.activitySkills, [
    {
      name: 'polish',
      count: 2,
      path: 'C:/Users/dev/.claude/skills/polish/SKILL.md',
      shownPath: 'C:/Users/dev/.claude/skills/polish/SKILL.md',
      evidence: 'recorded',
    },
    {
      name: 'panel-mockup',
      count: 1,
      description: 'Review the panel and draw a mockup of it.',
      fullDescription: 'Review the panel and draw a mockup of it, then compare candidates.',
      path: 'C:\\repo\\.claude\\skills\\panel-mockup\\SKILL.md',
      shownPath: 'C:/repo/.claude/skills/panel-mockup/SKILL.md',
      evidence: 'best-effort',
    },
  ]);
  assert.equal(card.activitySkillCount, 3);
  assert.equal(card.activitySkillLabel, '3 skills');
  assert.equal(toCard(turn({ skillUses: [skillUse()], skillUseCount: 1 }), false, NOW).activitySkillLabel, '1 skill');
  assert.deepEqual(toCard(turn(), false, NOW).activitySkills, []);
});

test('the strongest evidence and the first recorded file win for one skill', () => {
  // Recorded skill loads outrank inferred file reads for the same skill.

  const card = toCard(
    turn({
      skillUses: [
        skillUse({
          sourceId: 'c1',
          name: 'polish',
          evidence: 'best-effort',
          at: 1_000,
          description: 'Tidy the wording.',
          path: undefined,
        }),
        skillUse({ sourceId: 'c2', name: 'polish', at: 2_000, path: 'C:/repo/skills/polish/SKILL.md' }),
        skillUse({ sourceId: 'c3', name: 'polish', at: 3_000, path: 'C:/elsewhere/polish/SKILL.md' }),
      ],
      skillUseCount: 3,
    }),
    false,
    NOW,
  );
  assert.deepEqual(card.activitySkills, [
    {
      name: 'polish',
      count: 3,
      description: 'Tidy the wording.',
      path: 'C:/repo/skills/polish/SKILL.md',
      shownPath: 'C:/repo/skills/polish/SKILL.md',
      evidence: 'recorded',
    },
  ]);
});

test('the card counts every load the turn recorded, not the rows it drew', () => {
  // A turn past the bound on the list, and a skill loaded twice, both make the two differ.
  const card = toCard(turn({ skillUses: [skillUse()], skillUseCount: 9 }), false, NOW);
  assert.equal(card.activitySkills.length, 1);
  assert.equal(card.activitySkillCount, 9);
  assert.equal(card.activitySkillLabel, '9 skills');
});

test('a skill load is counted in no tool category, and listed under its own', () => {
  const card = toCard(
    turn({
      stepCount: 2,
      stepKinds: ['reads', 'skill'],
      toolUses: 2,
      toolTally: { Read: 1, Skill: 1 },
      steps: [step(), step({ ordinal: 2, name: 'Skill', detail: 'polish' })],
    }),
    false,
    NOW,
  );
  assert.deepEqual(card.activityToolCategories, [{ key: 'reads', label: 'read', count: 1 }]);
  assert.equal(card.activityTools, '1 read');
  assert.deepEqual(card.toolTally, [
    { name: 'Read', count: 1, category: 'reads' },
    { name: 'Skill', count: 1, category: 'skill' },
  ]);
  assert.equal(card.activityCount, 2, "the call is still one of the turn's calls");
});

test('a live skill load is counted the way a recorded one is', () => {
  const merged = withLiveActivity(turn({ stepCount: 0, stepKinds: [], steps: [] }), [
    {
      sourceId: 'live-skill',
      kind: 'tool',
      name: 'Skill',
      headline: 'Loading',
      detail: 'polish',
      status: 'running',
      at: NOW - 1_000,
    },
  ]);
  assert.deepEqual(merged.stepKinds, ['skill']);
  assert.deepEqual(toCard(merged, false, NOW).activityToolCategories, []);
});

test('turn cache-rate color excludes output spend and respects the input-cost minimum', () => {
  for (const [input, output, warning] of [
    [100, 1000000, false],
    [100000, 0, true],
  ] as const) {
    const card = toCard(
      turn({
        model: 'claude-opus-5',
        usage: { requests: 5, input, output, cacheRead: 0, cacheWrite1h: 0, cacheWrite5m: 0, thinking: 0 },
      }),
      false,
      NOW,
    );
    const descendants = (lines: readonly StatDetailLine[]): StatDetailLine[] =>
      lines.flatMap((line) => [
        line,
        ...(typeof line === 'object' && 'text' in line ? descendants(line.lines ?? []) : []),
      ]);
    const lines = card.chips[0].detailList!.entries.flatMap((entry) => descendants(entry.lines ?? []));
    const rate = lines.find((line) => typeof line === 'object' && 'cacheHit' in line);
    assert.equal((rate as { cacheHit: { warning: boolean } }).cacheHit.warning, warning);
  }
});

test('a compaction card estimates each measured warm Claude compaction within 20% of its real cost', () => {
  const folder = tempDir('compaction-card-');
  for (const row of COMPACTION_SAMPLES.filter((sample) => sample.firstRead === null)) {
    const file = path.join(folder, `${row.name.replace(/\W+/g, '-')}.jsonl`);
    fs.writeFileSync(
      file,
      claudeCompactionTranscript(row)
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    const [compacted] = readSession(file, 'sess').compactions;
    const cost = toCompactionCard(compacted, NOW).chips.find((chip) => chip.metric === 'cost');
    const dollars = Number(cost?.label.replace('$', ''));
    assert.ok(Math.abs(dollars / row.realCost - 1) <= 0.2, `${row.name}: ${cost?.label} against $${row.realCost}`);
    assert.match(cost?.detail ?? '', /estimate/i);
  }
});

test('a compaction estimate raises no cache-write warning and leaves the cached share alone', () => {
  const recorded = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: null,
    role: 'main' as const,
    usage: {
      requests: 5,
      input: 1_000,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheRead: 200_000,
      output: 1_000,
      thinking: 0,
    },
  };
  // An estimate with $5.63 of writes, most of the scope's input.
  const estimate = {
    ...recorded,
    compactionEstimate: true as const,
    usage: { requests: 1, input: 0, cacheWrite1h: 0, cacheWrite5m: 900_000, cacheRead: 0, output: 3_000, thinking: 0 },
  };
  const cacheHit = (parts: Parameters<typeof sessionCostProjection>[0]) => {
    const chip = sessionCostProjection(parts).stats[0];
    const lines = chip.detailList?.entries.flatMap((entry) => entry.lines ?? []) ?? [];
    return {
      warnings: chip.warnings,
      cacheHit: lines.find(
        (line): line is StatDetailLine & { cacheHit: unknown } => typeof line === 'object' && 'cacheHit' in line,
      )?.cacheHit,
    };
  };
  const alone = cacheHit([recorded]);
  const both = cacheHit([recorded, estimate]);
  assert.equal(both.warnings, undefined);
  assert.deepEqual(both.cacheHit, alone.cacheHit);
  assert.ok(alone.cacheHit, 'the recorded usage carries a cached share');
});

test('delegated advisor usage cannot dilute executor cache detail or create advisor-only cache detail', () => {
  const executor: SessionCostUsage = {
    role: 'delegated',
    scopeId: 'child',
    model: 'claude-sonnet-5-5',
    provider: null,
    contextWindow: null,
    usage: { requests: 2, input: 2_000, cacheRead: 18_000, cacheWrite1h: 0, cacheWrite5m: 0, output: 20, thinking: 0 },
  };
  const advisor: SessionCostUsage = {
    ...executor,
    usageOrigin: 'claude-advisor',
    usage: { ...executor.usage, requests: 1, input: 95_000, cacheRead: 0, output: 300 },
  };
  const detail = (parts: SessionCostUsage[]) => {
    const projection = sessionCostProjection(parts);
    const lines = projection.stats[0].detailList!.entries.flatMap((entry) => entry.lines ?? []);
    return {
      dollars: projection.total.dollars!,
      hits: lines.flatMap((line) => (typeof line === 'object' && 'cacheHit' in line ? [line.cacheHit] : [])),
    };
  };
  const plain = detail([executor]);
  const advised = detail([executor, advisor]);
  assert.ok(advised.dollars > plain.dollars);
  assert.deepEqual(advised.hits, [{ percent: 90, warning: false, requestScale: [2, 10_000] }]);
  assert.deepEqual(advised.hits, plain.hits);
  assert.deepEqual(detail([advisor]).hits, []);
});

// Unjoined dispatched cost marks the delegated remainder across detail layouts. Independently priced scopes and model entries keep their own totals.

test('each cost popover layout marks the delegated line that holds work not joined yet', () => {
  const usage = {
    requests: 5,
    input: 1_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: 1_000,
    thinking: 0,
  };
  const main = { model: 'claude-opus-5', provider: null, contextWindow: null, role: 'main' as const, usage };
  const warm = { ...main, usage: { ...usage, cacheWrite5m: 900_000 } };
  const scoped = { ...main, role: 'delegated' as const, scopeId: 'invocation:a' };
  const other = { ...main, role: 'delegated' as const };
  const review = { ...other, agent: 'codex' as const, model: 'codex-auto-review', provider: 'openai' };
  const drawn = (parts: Parameters<typeof sessionCostProjection>[0]) => {
    const chip = sessionCostProjection(parts, true).stats[0];
    const heading = chip.detailList?.heading?.value;
    assert.match(typeof heading === 'string' ? heading : '', /[+]$/, 'the heading lost its lower-bound mark');
    return {
      warned: !!chip.warnings?.length,
      lines: Object.fromEntries((chip.detailList?.entries ?? []).map((entry) => [entry.label, entry.value])),
    };
  };
  const alone = drawn([main]);
  assert.equal(alone.lines['Delegated work'], 'cost unavailable');

  const warned = drawn([warm, scoped]);
  assert.ok(warned.warned, 'the fixture raised no cache-write warning');
  assert.equal(warned.lines['Other delegated work'], 'cost unavailable');
  const subagent = Object.entries(warned.lines).find(([label]) => label.startsWith('Subagent 1'));
  assert.ok(subagent, 'the fixture drew no subagent line');
  assert.doesNotMatch(String(subagent[1]), /[+]$/, 'a subagent line that does not hold the pending work drew its mark');
  const unscoped = drawn([warm, scoped, other]).lines['Other delegated work'];
  assert.match(String(unscoped), /^[$][0-9.]+[+]$/, 'the warning layout left the Other delegated work line unmarked');

  // An unpriced delegated remainder reports cost unavailable.
  const unpriced = { ...other, model: 'unknown' };
  assert.equal(
    drawn([main, unpriced]).lines['Delegated work'],
    'cost unavailable',
    'an unpriced Delegated work line lost its mark',
  );
  assert.equal(
    drawn([warm, scoped, unpriced]).lines['Other delegated work'],
    'cost unavailable',
    'an unpriced Other delegated work line lost its mark',
  );

  const reviewed = drawn([main, review]);
  assert.equal(reviewed.lines['Other delegated work'], 'cost unavailable');
  assert.doesNotMatch(String(reviewed.lines['Codex Auto Review']), /[+]$/);
});

test('missing-only usage is unavailable and scope coverage suppresses incomplete cache-write warnings', () => {
  const known = {
    model: 'claude-opus-5',
    provider: null,
    contextWindow: null,
    role: 'main' as const,
    usage: {
      requests: 5,
      input: 1_000,
      cacheWrite1h: 0,
      cacheWrite5m: 900_000,
      cacheRead: 0,
      output: 1_000,
      thinking: 0,
    },
  };
  const missing = {
    ...known,
    incomplete: true,
    usage: { ...known.usage, requests: 1, input: 0, output: 0, cacheWrite5m: 0 },
  };
  assert.deepEqual(sessionCostProjection([missing]), { stats: [], total: { dollars: null, partial: true } });
  assert.deepEqual(sessionCostProjection([{ ...missing, incomplete: false }]).total, { dollars: 0, partial: false });
  const knownTotal = sessionCostProjection([known]).total.dollars;
  assert.equal(sessionCostProjection([known, missing]).total.dollars, knownTotal);
  const delegated = { ...known, role: 'delegated' as const, scopeId: 'source:child' };
  for (const [main, child] of [
    [true, false],
    [false, true],
    [true, true],
  ]) {
    const projection = sessionCostProjection([known, delegated], {
      main,
      delegated: child,
      delegatedScopeIds: new Set(child ? ['source:child'] : []),
    });
    assert.equal(projection.total.partial, true);
    assert.deepEqual(
      (projection.stats[0].warnings ?? []).map((warning) => warning.scope),
      [...(!main ? ['main'] : []), ...(!child ? ['delegated'] : [])],
    );
    const entries = projection.stats[0].detailList!.entries;
    assert.equal(String(entries[0].value).endsWith('+'), main);
    assert.equal(String(entries[1].value).endsWith('+'), child);
  }
});

test('a compaction card words the estimate it priced', () => {
  const at = compaction().at;
  const detail = (over: Partial<Compaction>) =>
    toCompactionCard(compaction({ durationMs: 0, ...over }), NOW).chips.find((chip) => chip.metric === 'cost')
      ?.detail ?? '';
  // A warm estimate reads back what the request before it read and writes what it wrote.
  const warm = detail({
    previousRequest: { tokens: 170_000, cacheRead: 163_000, cacheWrite: 6_998, at: at - 20_000, lifetime: '5m' },
  });
  assert.match(
    warm,
    /Estimated as 163k of cached input reads, 7k of 5-minute cache writes, and 2k of uncached input, because the session was still cached\./,
  );
  assert.match(warm, /Claude Code records no usage for a compaction/);
  // A request before it that missed the cache leaves the warm estimate nothing to read.
  const missed = detail({
    previousRequest: { tokens: 137_049, cacheRead: 0, cacheWrite: 137_047, at: at - 20_000, lifetime: '5m' },
  });
  assert.match(
    missed,
    /Estimated as 137k of 5-minute cache writes and 2k of uncached input, because the request before it read no cached input\./,
  );
  assert.doesNotMatch(missed, /context this small/);
  // A cold estimate reads back the first request's prefix and sends the rest again uncached.
  const lapsed = {
    tokens: 230_090,
    cacheRead: 228_615,
    cacheWrite: 1_473,
    at: at - 10 * 60_000,
    lifetime: '5m' as const,
  };
  const cold = detail({ previousRequest: lapsed, firstRequestCachedTokens: 10_086 });
  assert.match(
    cold,
    /Estimated as 10k of 5-minute cache writes and 222k of uncached input, because the cache had expired and the context was sent again without it\./,
  );
  assert.doesNotMatch(cold, /cached input reads/);
  const coldUnknown = detail({ previousRequest: lapsed });
  assert.match(
    coldUnknown,
    /Estimated as 232k of uncached input, because the cache had expired and the context was sent again without it\./,
  );
  // The summary written is the output the estimate priced, the stored summary text where one is paired.
  assert.match(detail({ previousRequest: lapsed, summaryChars: 22_000 }), /of context sent · 10k summary written/);
  assert.match(coldUnknown, /of context sent · 14k summary written/);
  // Another model is priced as one cache read of the recorded context.
  const other = detail({ model: 'gpt-5.5', contextBefore: 400_000, contextAfter: 10_000 });
  assert.match(other, /Estimated as a cache read of the whole context/);
  assert.doesNotMatch(other, /mostly|Claude Code/);
});

test('parent and subagent commits keep distinct complete identities behind a shared visible prefix', () => {
  const parent = subagentCommitTurn();
  parent.agents[0].commits = [parent.agents[0].commits![0]];
  parent.commits = [
    { ...parent.agents[0].commits[0], printedSha: 'abc1234a' + '1'.repeat(32), subject: 'Parent work' },
  ];
  parent.agents[0].commits[0] = {
    ...parent.agents[0].commits[0],
    printedSha: 'abc1234a' + '2'.repeat(32),
    subject: 'Child work',
  };
  const original = structuredClone(parent);
  const card = toCard(parent, false, NOW);
  assert.deepEqual(
    card.commits.map((commit) => [commit.sha, commit.subject, commit.madeBy ?? null]),
    [
      ['abc1234a', 'Parent work', null],
      ['abc1234a', 'Child work', 'Parser reviewer'],
    ],
  );
  assert.deepEqual(parent, original);
  parent.commits[0].printedSha = parent.agents[0].commits[0].printedSha;
  const sameObject = toCard(parent, false, NOW);
  assert.equal(sameObject.commits.length, 1);
  assert.equal(sameObject.commits[0].madeBy, 'Parser reviewer');
  delete parent.commits[0].printedSha;
  assert.equal(toCard(parent, false, NOW).commits.length, 1);
});

// A dispatched session's lifetime usage, priced at one dollar a million input tokens.
const dispatchedPart = (input: number, over: Partial<DispatchedCostUsage> = {}): DispatchedCostUsage => ({
  model: 'claude-haiku-4-5',
  provider: null,
  contextWindow: null,
  usage: {
    requests: 1,
    input,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheWrite30m: 0,
    cacheRead: 0,
    output: 0,
    thinking: 0,
  },
  ...over,
});
const dispatchedCost = ({
  parts = [dispatchedPart(2_000_000, { own: true })],
  ...over
}: Partial<DispatchedTurnCost> & { parts?: DispatchedCostUsage[] } = {}): DispatchedTurnCost => ({
  sessionId: 'child',
  name: 'Fix the parser',
  costs: priceDispatchedParts(parts),
  short: false,
  ownSettledAt: null,
  ...over,
});
const costFigure = (card: TurnCard) => card.chips.find((chip) => chip.metric === 'cost')!;

test('dispatched cost movement identifies only drawn cards whose contribution or discovery answer changed', () => {
  const original = dispatchedCost();
  const print = (costs = [original], hydrated = true, pending = false) => dispatchedCostPrint(costs, hydrated, pending);
  const drawn = new Map([
    ['parent:1', print()],
    ['other:1', print()],
  ]);
  for (const changed of [
    print([dispatchedCost({ parts: [dispatchedPart(3_000_000)] })]),
    print([{ ...original, short: true }]),
    print([{ ...original, ownSettledAt: NOW }]),
    print([original], false),
    print([original], true, true),
  ]) {
    assert.deepEqual(
      movedDispatchedCards(
        drawn,
        new Map([
          ['parent:1', changed],
          ['other:1', print()],
          ['new:1', changed],
        ]),
      ),
      ['parent:1'],
    );
  }
  assert.deepEqual(movedDispatchedCards(drawn, drawn), []);
});

test('a dispatched session waiting for input remains running on its row', () => {
  assert.equal(dispatchedState('waiting'), 'running');
  assert.equal(dispatchedState('done'), 'done');
});

test('the turn cost adds each dispatched session the card counts, and the session heading does not', () => {
  const t = turn();
  const own = turnCost(t).dollars!;
  const card = toCard(t, false, NOW, [], null, false, new Set(), [dispatchedCost()]);
  const figure = costFigure(card);
  const sum = `$${(own + 2).toFixed(2)}`;
  assert.equal(figure.label, sum);
  assert.equal(figure.detailList?.heading?.value, sum);
  assert.deepEqual(figure.detailList?.entries.at(-1)?.label, 'Fix the parser');
  assert.equal(figure.detailList?.entries.at(-1)?.value, '$2.00');
  assert.ok(figure.name?.includes('Fix the parser: $2.00'), 'the spoken name left out the dispatched session');
  assert.ok(card.label.includes('Fix the parser: $2.00'), 'the card label left out the dispatched session');
  assert.deepEqual(sessionStats([t], []), sessionStats([turn()], []), 'the turns-read total took the dispatched cost');
  assert.equal(turnCost(t).dollars, own, 'turnCost took the dispatched cost');
});

test('a dispatched share marks the turn cost as a lower bound when it is short or partial', () => {
  const short = toCard(turn(), false, NOW, [], null, false, new Set(), [dispatchedCost({ short: true })]);
  assert.match(costFigure(short).label, /[+]$/);
  assert.match(String(costFigure(short).detailList!.heading!.value), /[+]$/);
  assert.equal(costFigure(short).detailList?.entries.at(-1)?.value, '$2.00+');
  for (const part of [
    dispatchedPart(1_000_000, { incomplete: true }),
    dispatchedPart(1_000_000, { unclassifiedCacheWrite: 5 }),
  ]) {
    assert.equal(turnCardCost(turn(), [dispatchedCost({ parts: [part] })]).partial, true);
  }
  assert.equal(turnCardCost(turn(), [dispatchedCost()]).partial, false);
});

test('a dispatched share adds the session total notes for its compactions and auto reviews', () => {
  const list = (part: DispatchedCostUsage) =>
    costFigure(toCard(turn(), false, NOW, [], null, false, new Set(), [dispatchedCost({ parts: [part] })])).detailList!;
  const notes = (part: DispatchedCostUsage) => list(part).notes!.join(' ');
  // The compaction estimate stays in the visible footer.
  assert.match(
    (list(dispatchedPart(1_000_000, { compactionEstimate: true })).footer ?? []).join(' '),
    /estimated \$1\.00 for /,
  );
  assert.match(
    notes({ ...dispatchedPart(1_000_000), model: 'codex-auto-review', provider: 'openai', inferenceClass: 'global' }),
    /Codex Auto Review uses the OpenAI Codex rate card/,
  );
});

// A dispatched session whose own usage settled holds its print row, so the model rows count the
// row's requests once and sum to the Delegated heading.
test('the turn Delegated model rows sum to the heading when a dispatched session holds its print row', () => {
  const t = turn({
    model: 'claude-sonnet-5',
    usage: tokenUsage({ requests: 2, input: 50_000, output: 2000 }),
    agents: [
      agent({
        id: 'child',
        description: 'claude -p',
        agentType: 'claude-cli',
        spendFound: true,
        invocationId: 'a',
        spend: [{ model: 'claude-haiku-4-5', usage: dispatchedPart(500_000).usage }],
      }),
    ],
  });
  const settled = dispatchedCost({ ownSettledAt: t.startedAt });
  const cost = costFigure(toCard(t, false, NOW, [], null, false, new Set(), [settled])).detailList!.cost!;
  const dollars = (value: string) => Number(value.replace(/[$+,]/g, ''));
  const rows = cost.tabs[0].parts[1].rows;
  assert.equal(cost.sections[1].detail, '1 agent');
  assert.deepEqual(
    rows.map((row) => [row.label, row.count]),
    [['Haiku 4.5', '1 agent']],
  );
  assert.equal(
    rows.reduce((sum, row) => sum + dollars(row.value), 0),
    dollars(cost.sections[1].value!),
    'the print row counted twice',
  );
});

test('a Claude run without a price in a Codex command draws its state', () => {
  const read = (execution: Record<string, unknown>) => {
    const file = path.join(tempDir('claude-cli-card-'), 'rollout-2026-12-20T10-00-00-parent.jsonl');
    fs.writeFileSync(file, claudeCliRollout(execution));
    return readCodexSession(file, 'parent').turns[0];
  };
  const row = (execution: Record<string, unknown>) => {
    const turn = read(execution);
    const card = toCard(turn, false, NOW);
    assert.equal(card.agents.length, 1);
    assert.equal(card.agents[0].description, 'claude -p');
    return {
      state: [card.agents[0].state, card.agents[0].stateWord],
      detail: costDetail(turn).join('\n'),
      cost: turnCost(turn),
    };
  };
  const text = row(claudeCliExecution('Example report'));
  assert.deepEqual(text.state, ['done', '']);
  assert.deepEqual(text.cost, { dollars: 0, partial: true });
  assert.match(text.detail, /claude -p.*cost unavailable/);
  assert.doesNotMatch(text.detail, /Still running|no billed usage/);
  const failed = row(claudeCliExecution('Example', undefined, { status: 'failed', exit_code: 1 }));
  assert.deepEqual(failed.state, ['failed', 'failed']);
});

// A Codex turn that ran `claude -p --resume child` holds a print row with the child's id, which
// the child's lifetime usage also holds.
test('a print row of a dispatched session keeps its amount and is not counted twice', () => {
  const print = (invocationId: string) =>
    agent({
      id: 'child',
      description: 'claude -p',
      agentType: 'claude-cli',
      spendFound: true,
      invocationId,
      spend: [{ model: 'claude-haiku-4-5', usage: dispatchedPart(500_000).usage }],
    });
  for (const rows of [[print('a')], [print('a'), print('b')]]) {
    const t = turn({ agent: 'codex', provider: 'openai', agents: rows });
    const own = turnCost(t).dollars!;
    const printed = rows.length * 0.5;
    const settled = dispatchedCost({ ownSettledAt: t.startedAt });
    const figure = costFigure(toCard(t, false, NOW, [], null, false, new Set(), [settled]));
    assert.equal(figure.label, `$${(own + 2 - printed).toFixed(2)}`, `${rows.length} print rows counted again`);
    const entries = figure.detailList!.entries;
    assert.equal(entries.filter((entry) => entry.value === '$0.50').length, rows.length, 'a print row lost its amount');
    assert.equal(entries.at(-1)?.value, `$${(2 - printed).toFixed(2)}`);
    assert.equal(entries.at(-1)?.lines, undefined, 'a reduced share drew the whole session lines');
    // Without settled own usage, printed child requests remain counted separately. Other dispatched contributions remain included.

    for (const [unsettled, rest] of [
      [dispatchedCost({ short: true, parts: [] }), 0],
      [dispatchedCost({ parts: [dispatchedPart(2_000_000)], ownSettledAt: t.startedAt }), 2],
      [dispatchedCost({ ownSettledAt: null }), 0],
      [dispatchedCost({ ownSettledAt: t.startedAt - 1 }), 0],
      // Priced descendants cannot stand in for own requests that have no price.
      [
        dispatchedCost({
          parts: [dispatchedPart(1_000_000, { own: true, model: 'unpriced-model' }), dispatchedPart(2_000_000)],
          ownSettledAt: t.startedAt,
        }),
        2,
      ],
    ] as const) {
      const label = costFigure(toCard(t, false, NOW, [], null, false, new Set(), [unsettled])).label;
      assert.equal(label, `$${(own + rest).toFixed(2)}+`);
    }
  }
});

test('a card that counts a dispatched session shows its cost when the turn prices nothing of its own', () => {
  const base = turn();
  const zero = Object.fromEntries(Object.keys(base.usage).map((key) => [key, 0])) as unknown as Turn['usage'];
  for (const [t, why] of [
    [turn({ usage: zero, agents: [] }), 'a turn with no usage'],
    [turn({ model: 'unpriced-model', agents: [] }), 'a turn with no price'],
  ] as const) {
    assert.equal(costFigure(toCard(t, false, NOW)), undefined, `${why} drew a cost on its own`);
    for (const [cost, label] of [
      [dispatchedCost({ short: true, parts: [] }), '$0.00+'],
      [dispatchedCost({ parts: [dispatchedPart(1_000_000, { model: 'unpriced-model' })] }), '$0.00+'],
    ] as const) {
      const figure = costFigure(toCard(t, false, NOW, [], null, false, new Set(), [cost]));
      assert.equal(figure?.label, label, `${why}: the figure hid the dispatched session`);
      assert.equal(figure?.detailList?.heading?.value, label, why);
      assert.deepEqual(
        [figure?.detailList?.entries.at(-1)?.label, figure?.detailList?.entries.at(-1)?.value],
        ['Fix the parser', '$0.00+'],
        why,
      );
    }
  }
});

test('the cost entry of a dispatched session takes the name its Dispatched row shows', () => {
  const t = turn({ sessionId: 'parent', agents: [] });
  const receipt = (toolUseId: string, name: string) => ({
    kind: 'dispatch',
    parentSessionId: 'parent',
    sessionId: 'child',
    toolUseIds: [toolUseId],
    name,
  });
  const references = [receipt('a', 'First name'), receipt('b', 'Second name')];
  // The Dispatched row keeps the last reference on the card for each session.
  const row = [...new Map(references.map((reference) => [reference.sessionId, reference])).values()][0];
  const counted = countedDispatchReferences(references, t, new Set(['a', 'b']));
  assert.deepEqual(
    counted.map(({ reference }) => reference.name),
    [row.name],
  );
  // A later card that holds the second receipt alone counts nothing.
  assert.deepEqual(countedDispatchReferences(references, t, new Set(['b'])), []);
});

// Three turns of one parent session, and the dispatched sessions only a dispatch receipt links to it.
const RECEIPT_PARENT = 'parent';
const RECEIPT_STARTS = [0, 1, 2].map((hour) => turn().startedAt + hour * 3_600_000);
const receiptTurns = RECEIPT_STARTS.map((startedAt, at) =>
  turn({ sessionId: RECEIPT_PARENT, promptId: `p${at}`, startedAt, endedAt: startedAt + 600_000, agents: [] }),
);
const RECEIPT_CHILDREN = { claude: 'claude-child', codex: '01a1de77-e3e6-7ed0-a27f-0faca9954af7' } as const;
const receiptLink = (
  agent: 'claude' | 'codex',
  reservedAt: number | undefined,
  over: { parentSessionId?: string; toolUseIds?: string[]; name?: string | null } = {},
) => ({
  kind: 'dispatch' as const,
  agent,
  parentSessionId: RECEIPT_PARENT,
  sessionId: RECEIPT_CHILDREN[agent],
  file: `${agent}.jsonl`,
  toolUseIds: [],
  name: `Review by ${agent}` as string | null,
  owned: false,
  ...(reservedAt === undefined ? {} : { reservedAt }),
  ...over,
});
// Each child's lifetime usage costs $2.00. `settledAt` is when its own requests settled.
const receiptCosts = (settledAt: number | null = null) =>
  Object.fromEntries(
    Object.values(RECEIPT_CHILDREN).map((sessionId) => [
      sessionId,
      {
        costs: priceDispatchedParts([dispatchedPart(2_000_000, { own: true })]),
        short: false,
        ownSettledAt: settledAt,
      },
    ]),
  );
// The Dispatched rows and turn cost of each card, as the panel draws them from one reference list. `retained` turns
// come from retained history pages, and the other turns from the tail window. `held` replaces the spans these build.
const receiptCards = (
  references: readonly ReturnType<typeof receiptLink>[],
  turns = receiptTurns,
  costs = receiptCosts(),
  retained: readonly Turn[] = [],
  held?: ReturnType<typeof receiptSpans>,
) =>
  turns.map((t) => {
    const callIds = new Set(t.dispatchToolUseIds ?? []);
    const spans =
      held ??
      receiptSpans(
        turns.filter((each) => !retained.includes(each)),
        retained,
      );
    const counted = countedDispatchedCosts(t, references, callIds, () => costs, false, [], spans);
    return {
      rows: dispatchedRowReferences(references, t, callIds, spans).map((reference) => reference.sessionId),
      cost: costFigure(toCard(t, false, NOW, [], null, false, new Set(), counted))?.label,
    };
  });
// The parent's lifetime sources take each child's own source once.
const receiptLifetime = (references: readonly ReturnType<typeof receiptLink>[]) =>
  withDispatchedSpendSources(
    Object.entries(RECEIPT_CHILDREN).map(([agent, sessionId]) => ({ sessionId, file: `${agent}.jsonl` })),
    dispatchedParents(sessionParentIndex(references)),
  )
    .filter((source) => source.sessionId === RECEIPT_PARENT)
    .map((source) => source.dispatchedFrom)
    .sort();
const NO_CARD = { rows: [], cost: undefined };

test.each(['claude', 'codex'] as const)(
  'a %s session that only a dispatch receipt links shows on the turn that reserved it',
  (agent) => {
    const references = [receiptLink(agent, RECEIPT_STARTS[1] + 60_000)];
    const child = RECEIPT_CHILDREN[agent];
    assert.deepEqual(receiptCards(references), [NO_CARD, { rows: [child], cost: '$2.00' }, NO_CARD]);
    // The newest turn holds a reservation after its own start.
    assert.deepEqual(receiptCards([receiptLink(agent, RECEIPT_STARTS[2] + 86_400_000)]), [
      NO_CARD,
      NO_CARD,
      { rows: [child], cost: '$2.00' },
    ]);
    assert.deepEqual(receiptLifetime(references), [child]);
  },
);

test('Claude and Codex receipt-only sessions add their costs to the one turn that reserved both', () => {
  const references = [receiptLink('claude', RECEIPT_STARTS[0] + 1), receiptLink('codex', RECEIPT_STARTS[0] + 2)];
  assert.deepEqual(receiptCards(references), [
    { rows: Object.values(RECEIPT_CHILDREN), cost: '$4.00' },
    NO_CARD,
    NO_CARD,
  ]);
  assert.deepEqual(receiptLifetime(references), Object.values(RECEIPT_CHILDREN).sort());
});

test.each(['claude', 'codex'] as const)(
  'a receipt-only %s session that finishes after the next prompt stays on the turn that reserved it',
  (agent) => {
    const references = [receiptLink(agent, RECEIPT_STARTS[1] - 1)];
    assert.deepEqual(receiptCards(references, receiptTurns, receiptCosts(RECEIPT_STARTS[2] + 60_000)), [
      { rows: [RECEIPT_CHILDREN[agent]], cost: '$2.00' },
      NO_CARD,
      NO_CARD,
    ]);
  },
);

test.each(['claude', 'codex'] as const)(
  'a %s session that a transcript launch and a receipt both link counts once, on the launching turn',
  (agent) => {
    const turns = receiptTurns.map((t, at) => (at === 0 ? { ...t, dispatchToolUseIds: ['launch'] } : t));
    const child = RECEIPT_CHILDREN[agent];
    for (const references of [
      [receiptLink(agent, undefined, { toolUseIds: ['launch'] }), receiptLink(agent, RECEIPT_STARTS[1] + 1)],
      [receiptLink(agent, RECEIPT_STARTS[1] + 1), receiptLink(agent, undefined, { toolUseIds: ['launch'] })],
      // A merged link that carries both the launch id and the reservation time.
      [receiptLink(agent, RECEIPT_STARTS[1] + 1, { toolUseIds: ['launch'] })],
    ]) {
      assert.deepEqual(receiptCards(references, turns), [{ rows: [child], cost: '$2.00' }, NO_CARD, NO_CARD]);
      assert.deepEqual(receiptLifetime(references), [child]);
    }
  },
);

test.each(['launch output', 'receipt'] as const)(
  'a session whose %s records no name shows the name that its other link records',
  (nameless) => {
    const child = RECEIPT_CHILDREN.codex;
    const over = (link: typeof nameless) => (link === nameless ? { name: null } : {});
    const receipt = (parentSessionId: string) =>
      receiptLink('codex', RECEIPT_STARTS[1] + 1, { parentSessionId, ...over('receipt') });
    const marker = (parentSessionId: string) =>
      receiptLink('codex', undefined, { parentSessionId, toolUseIds: ['launch'], ...over('launch output') });
    const named = (references: Parameters<typeof countedDispatchReferences>[0], t: Turn) => ({
      rows: dispatchedRowReferences(references, t, new Set(['launch']), undefined).map(({ name }) => name),
      costs: countedDispatchedCosts(t, references, new Set(['launch']), receiptCosts, false).map(({ name }) => name),
    });
    const own = { ...receiptTurns[0], dispatchToolUseIds: ['launch'] };
    // The subagent of this turn has its own launch output, and the receipt is placed under the subagent.
    const subagent = { parentSessionId: RECEIPT_PARENT, sessionId: 'agent', toolUseIds: ['launch'] };
    for (const links of [
      [marker, receipt],
      [receipt, marker],
    ]) {
      const under = (parent: string) => links.map((link) => link(parent));
      assert.deepEqual(named(under(RECEIPT_PARENT), own), { rows: ['Review by codex'], costs: ['Review by codex'] });
      assert.deepEqual(named([subagent, ...under('agent')], own), { rows: [], costs: ['Review by codex'] });
    }
    // The receipt of another parent supplies no name.
    const other = [marker(RECEIPT_PARENT), receipt('other')];
    assert.deepEqual(named(other, own).costs, [nameless === 'receipt' ? 'Review by codex' : child]);
  },
);

test.each(['claude', 'codex'] as const)(
  'a receipt-only %s session without one reservation time inside one turn is on no card',
  (agent) => {
    const child = RECEIPT_CHILDREN[agent];
    // A receipt that records no reservation time, alone or beside one that does, and a reservation before every turn.
    for (const references of [
      [receiptLink(agent, undefined)],
      [receiptLink(agent, undefined), receiptLink(agent, RECEIPT_STARTS[1] + 1)],
      [receiptLink(agent, RECEIPT_STARTS[0] - 1)],
    ]) {
      assert.deepEqual(receiptCards(references), [NO_CARD, NO_CARD, NO_CARD]);
      assert.deepEqual(receiptLifetime(references), [child]);
    }
    // A reservation in a turn older than the collected turns.
    assert.deepEqual(receiptCards([receiptLink(agent, RECEIPT_STARTS[0] + 1)], receiptTurns.slice(1)), [
      NO_CARD,
      NO_CARD,
    ]);
    // Receipts that place one session in two turns are ambiguous.
    assert.deepEqual(
      receiptCards([receiptLink(agent, RECEIPT_STARTS[0] + 1), receiptLink(agent, RECEIPT_STARTS[1] + 1)]),
      [NO_CARD, NO_CARD, NO_CARD],
    );
    // Receipts that name two parents for one session are ambiguous.
    const conflicting = [
      receiptLink(agent, RECEIPT_STARTS[1] + 1),
      receiptLink(agent, RECEIPT_STARTS[1] + 1, { parentSessionId: 'other' }),
    ];
    assert.deepEqual(receiptCards(conflicting), [NO_CARD, NO_CARD, NO_CARD]);
  },
);

test.each(['claude', 'codex'] as const)(
  'a receipt-only %s session reserved while two turns share a start is on no card',
  (agent) => {
    // A resumed copy of the second turn shares its start.
    const turns = [...receiptTurns.slice(0, 2), { ...receiptTurns[1], promptId: 'copy' }, receiptTurns[2]];
    assert.deepEqual(receiptCards([receiptLink(agent, RECEIPT_STARTS[1] + 1)], turns), [
      NO_CARD,
      NO_CARD,
      NO_CARD,
      NO_CARD,
    ]);
    // The turn before them still holds its own reservations.
    assert.deepEqual(receiptCards([receiptLink(agent, RECEIPT_STARTS[0] + 1)], turns), [
      { rows: [RECEIPT_CHILDREN[agent]], cost: '$2.00' },
      NO_CARD,
      NO_CARD,
      NO_CARD,
    ]);
  },
);

test.each(['claude', 'codex'] as const)(
  'a turn from a retained history page holds a %s reservation only until it ends',
  (agent) => {
    const child = RECEIPT_CHILDREN[agent];
    // The first turn comes from a retained page, and turns that were not read can follow it.
    const retained = [receiptTurns[0]];
    assert.deepEqual(
      receiptCards([receiptLink(agent, RECEIPT_STARTS[0] + 600_000)], receiptTurns, undefined, retained),
      [{ rows: [child], cost: '$2.00' }, NO_CARD, NO_CARD],
    );
    assert.deepEqual(
      receiptCards([receiptLink(agent, RECEIPT_STARTS[0] + 600_001)], receiptTurns, undefined, retained),
      [NO_CARD, NO_CARD, NO_CARD],
    );
    // A window turn keeps the time until the next turn starts.
    assert.deepEqual(
      receiptCards([receiptLink(agent, RECEIPT_STARTS[1] + 600_001)], receiptTurns, undefined, retained),
      [NO_CARD, { rows: [child], cost: '$2.00' }, NO_CARD],
    );
  },
);

test.each(['claude', 'codex'] as const)(
  'a receipt-only %s session reserved after its turn ends stays on that turn after the turn leaves the newest window',
  (agent) => {
    const child = RECEIPT_CHILDREN[agent];
    const fourth = turn({
      sessionId: RECEIPT_PARENT,
      promptId: 'p3',
      startedAt: RECEIPT_STARTS[2] + 3_600_000,
      endedAt: RECEIPT_STARTS[2] + 4_200_000,
      agents: [],
    });
    // A fourth turn moves the first two out of the newest window. The second never finished, so no page retains it.
    const previous = {
      turns: [receiptTurns[0], { ...receiptTurns[1], finished: false }, receiptTurns[2]],
      compactions: [],
    };
    const tail = { turns: [receiptTurns[2], fourth], compactions: [] };
    const history = retainDisplacedWindow(
      startSessionHistory({ sessionId: RECEIPT_PARENT, size: 0, mtimeMs: 0 }, NOW),
      previous,
      tail,
      NOW,
    );
    const retained = historyRecordsOutside(history.pages, tail).turns;
    assert.deepEqual(retained, [receiptTurns[0]]);
    const spans = receiptSpans(tail.turns, retained, followingStart(history.pages));
    const cards = (reservedAt: number) =>
      receiptCards([receiptLink(agent, reservedAt)], [...retained, ...tail.turns], undefined, retained, spans);
    // Reserved after the first turn's last reply and before the second turn's prompt.
    assert.deepEqual(cards(RECEIPT_STARTS[1] - 1), [{ rows: [child], cost: '$2.00' }, NO_CARD, NO_CARD]);
    // Reserved in the second turn, which no card shows.
    assert.deepEqual(cards(RECEIPT_STARTS[1]), [NO_CARD, NO_CARD, NO_CARD]);
    // A fifth turn moves the third out too. The window it leaves no longer holds the first turn, and the page keeps
    // the first turn's successor.
    const fifth = {
      ...fourth,
      promptId: 'p4',
      startedAt: fourth.startedAt + 3_600_000,
      endedAt: fourth.startedAt + 4_200_000,
    };
    const later = { turns: [fourth, fifth], compactions: [] };
    const moved = retainDisplacedWindow(history, tail, later, NOW);
    const kept = historyRecordsOutside(moved.pages, later).turns;
    assert.deepEqual(kept.map((each) => each.startedAt).sort(), [RECEIPT_STARTS[0], RECEIPT_STARTS[2]]);
    const shown = [...kept, ...later.turns].sort((a, b) => a.startedAt - b.startedAt);
    const spansAfter = receiptSpans(later.turns, kept, followingStart(moved.pages));
    assert.deepEqual(receiptCards([receiptLink(agent, RECEIPT_STARTS[1] - 1)], shown, undefined, kept, spansAfter), [
      { rows: [child], cost: '$2.00' },
      NO_CARD,
      NO_CARD,
      NO_CARD,
    ]);
  },
);

test.each(['claude', 'codex'] as const)(
  'a receipt-only %s session reserved while two turns share a start stays on no card after they leave the window',
  (agent) => {
    const fourth = turn({
      sessionId: RECEIPT_PARENT,
      promptId: 'p3',
      startedAt: RECEIPT_STARTS[2] + 3_600_000,
      endedAt: RECEIPT_STARTS[2] + 4_200_000,
      agents: [],
    });
    // A resumed copy of the second turn shares its start. The page keeps one turn for the pair.
    const previous = {
      turns: [receiptTurns[0], receiptTurns[1], { ...receiptTurns[1], promptId: 'copy' }, receiptTurns[2]],
      compactions: [],
    };
    const reserved = [receiptLink(agent, RECEIPT_STARTS[1] + 1)];
    assert.deepEqual(receiptCards(reserved, previous.turns), [NO_CARD, NO_CARD, NO_CARD, NO_CARD]);
    const tail = { turns: [receiptTurns[2], fourth], compactions: [] };
    const { pages } = retainDisplacedWindow(
      startSessionHistory({ sessionId: RECEIPT_PARENT, size: 0, mtimeMs: 0 }, NOW),
      previous,
      tail,
      NOW,
    );
    const retained = historyRecordsOutside(pages, tail).turns;
    assert.deepEqual(retained.map((each) => each.startedAt).sort(), [RECEIPT_STARTS[0], RECEIPT_STARTS[1]]);
    const shown = [...retained, ...tail.turns].sort((a, b) => a.startedAt - b.startedAt);
    const spans = receiptSpans(tail.turns, retained, followingStart(pages));
    assert.deepEqual(receiptCards(reserved, shown, undefined, retained, spans), [NO_CARD, NO_CARD, NO_CARD, NO_CARD]);
    // The turn before the pair still holds its own reservations.
    assert.deepEqual(receiptCards([receiptLink(agent, RECEIPT_STARTS[1] - 1)], shown, undefined, retained, spans), [
      { rows: [RECEIPT_CHILDREN[agent]], cost: '$2.00' },
      NO_CARD,
      NO_CARD,
      NO_CARD,
    ]);
  },
);

test.each(['claude', 'codex'] as const)(
  'a receipt-only %s session reserved after a turn ends shows on that turn of a loaded older page',
  (agent) => {
    // The window holds the newest turn. One page read loads the two turns before it and reaches the beginning.
    const tail = { turns: [receiptTurns[2]], compactions: [] };
    const { history } = afterHistoryPage(
      startSessionHistory({ sessionId: RECEIPT_PARENT, size: 0, mtimeMs: 0 }, NOW),
      {
        kind: 'page',
        turns: receiptTurns.slice(0, 2),
        compactions: [],
        cursor: null,
        ownedRange: { start: 0, end: 0 },
        openRange: null,
      },
      tail,
      NOW,
    );
    const retained = historyRecordsOutside(history.pages, tail).turns;
    assert.deepEqual(retained, receiptTurns.slice(0, 2));
    const spans = receiptSpans(tail.turns, retained, followingStart(history.pages));
    const cards = (reservedAt: number) =>
      receiptCards([receiptLink(agent, reservedAt)], receiptTurns, undefined, retained, spans);
    // One millisecond after the first turn's last reply.
    assert.deepEqual(cards(RECEIPT_STARTS[0] + 600_001), [
      { rows: [RECEIPT_CHILDREN[agent]], cost: '$2.00' },
      NO_CARD,
      NO_CARD,
    ]);
    // The newest turn of the page has no known successor, so it holds times only until it ends.
    assert.deepEqual(cards(RECEIPT_STARTS[1] + 600_001), [NO_CARD, NO_CARD, NO_CARD]);
  },
);

test('a receipt-only session reserved in the gap before a far page shows on no turn', () => {
  const tail = { turns: [receiptTurns[2]], compactions: [] };
  const history = admitFarPage(
    startSessionHistory<never>({ sessionId: RECEIPT_PARENT, size: 0, mtimeMs: 0 }, NOW),
    { turns: receiptTurns.slice(0, 2), compactions: [], cursor: null, ownedRange: { start: 0, end: 10 } },
    tail,
    1,
    NOW,
  );
  const retained = historyRecordsOutside(history.pages, tail).turns;
  const spans = receiptSpans(tail.turns, retained, followingStart(history.pages));
  const cards = (reservedAt: number) =>
    receiptCards([receiptLink('codex', reservedAt)], receiptTurns, undefined, retained, spans);
  assert.deepEqual(cards(RECEIPT_STARTS[1] + 600_001), [NO_CARD, NO_CARD, NO_CARD]);
  assert.deepEqual(cards(RECEIPT_STARTS[0] + 600_001)[0], { rows: [RECEIPT_CHILDREN.codex], cost: '$2.00' });
});

test('background usage preserves recorded cache-write warnings in main and delegated scopes', () => {
  const recorded = {
    agent: 'claude',
    role: 'main' as const,
    model: 'claude-haiku-4-5',
    provider: null,
    contextWindow: null,
    usage: {
      requests: 5,
      input: 100,
      output: 10,
      thinking: 0,
      cacheRead: 0,
      cacheWrite1h: 0,
      cacheWrite5m: 10_000_000,
    },
  };
  for (const role of ['main', 'delegated'] as const) {
    const part = { ...recorded, role, ...(role === 'delegated' ? { scopeId: 'source:child' } : {}) };
    const baseline = sessionCostProjection([part], true).stats[0].warnings;
    assert.equal(baseline?.length, 1);
    for (const model of ['claude-haiku-4-5', 'unknown']) {
      const background = {
        ...part,
        model,
        usageOrigin: 'claude-cost-state' as const,
        requestCountExact: false as const,
        usage: { ...part.usage, requests: 0, cacheWrite5m: 0, input: 100 },
      };
      assert.deepEqual(sessionCostProjection([part, background], true).stats[0].warnings, baseline);
    }
  }
});

test('the next-turn basis reads request effort independently of later turn effort', () => {
  const held = turn({
    contextTokens: 620000,
    effort: 'low',
    contextRequest: { ...CONTEXT_REQUEST, effort: 'high', bedrock: true },
  });
  assert.equal(nextTurnBasisOf(held, null)?.effort, 'high');
  assert.equal(nextTurnBasisOf(held, null)?.bedrock, true);
  assert.equal(nextTurnBasisOf({ ...held, contextRequest: CONTEXT_REQUEST }, null)?.effort, null);
});

function subagentResultsEntry(chips: readonly { metric?: string; detailList?: StatDetailList }[]) {
  const entries = chips.find((chip) => chip.metric === 'context')?.detailList?.entries ?? [];
  return { entries, entry: entries.find((entry) => entry.label === 'Subagent results') };
}

test('the context chip shows the subagent results in context at the end of each turn', () => {
  const lines = [
    { name: 'Fix the stale cache key in the usage reducer', tokens: 3800 },
    { name: 'Review the parser', tokens: 1000 },
    { name: 'Find the fixtures', tokens: 800 },
  ];
  const card = toCard(
    turn({
      contextTokens: 120_000,
      contextWindow: 200_000,
      subagentContext: { tokens: 12_400, partial: false, removed: false, agents: lines },
    }),
    false,
    Date.now(),
  );
  const { entries, entry } = subagentResultsEntry(card.chips);
  assert.equal(entries.at(-1), entry, 'the entry is last');
  // A meter fills to the share the value prints, and one aligned row per subagent follows it.
  assert.deepEqual(entry, {
    label: 'Subagent results',
    value: '10% (12k)',
    valueTitle: '12,400 tokens, estimate',
    breakdown: {
      share: 12_400 / 120_000,
      rows: [
        {
          label: 'Fix the stale cache key in the usage reducer',
          value: '3,800',
          percent: '3.2%',
          title: 'Fix the stale cache key in the usage reducer: 3,800 tokens, estimate',
        },
        {
          label: 'Review the parser',
          value: '1,000',
          percent: '0.8%',
          title: 'Review the parser: 1,000 tokens, estimate',
        },
        { label: 'Find the fixtures', value: '800', percent: '0.7%', title: 'Find the fixtures: 800 tokens, estimate' },
      ],
    },
  });
  assert.ok(
    card.chips
      .find((chip) => chip.metric === 'context')
      ?.detail.includes(
        'Subagent results: 10% (12k)\n  Fix the stale cache key in the usage reducer: 3,800 tokens (3.2%)',
      ),
  );

  const none = toCard(turn({ contextTokens: 120_000, contextWindow: 200_000 }), false, Date.now());
  assert.equal(subagentResultsEntry(none.chips).entry, undefined, 'a session without subagents shows no entry');
  for (const context of [
    { contextWindow: 200_000 },
    { contextWindow: null, model: 'claude-sonnet-5' },
    { contextWindow: null, model: 'unknown' },
    { contextWindow: 100_000 },
    { contextWindow: 200_000, contextTokens: 0 },
  ]) {
    for (const subagentContext of [undefined, { tokens: 12_400, partial: false, removed: false, agents: lines }]) {
      const chips = toCard(turn({ contextTokens: 120_000, ...context, subagentContext }), false, Date.now()).chips;
      const list = chips.find((chip) => chip.metric === 'context')?.detailList;
      const { entry } = subagentResultsEntry(chips);
      assert.equal(!!list?.notes?.includes('Estimated from text size.'), !!entry);
      if (list) {
        const recorded = !!context.contextWindow;
        const notes = [
          ...(recorded ? ['Context window size from the session record.'] : []),
          ...(entry ? ['Estimated from text size.'] : []),
        ];
        assert.deepEqual(list.notes, notes.length ? notes : undefined);
        assert.deepEqual(
          list.footer,
          context.model === 'claude-sonnet-5'
            ? ['Arc estimated this window size from the model and provider.']
            : undefined,
        );
      }
    }
  }
});

test('the subagent results entry folds rows past the third, marks a partial figure and reports a compaction', () => {
  const agents = Array.from({ length: 12 }, (_, index) => ({
    name: `Subagent ${index + 1}`,
    tokens: 2000 - index * 100,
  }));
  const many = toCard(
    turn({
      contextTokens: 120_000,
      contextWindow: 200_000,
      subagentContext: { tokens: 18_600, partial: true, removed: false, agents },
    }),
    false,
    Date.now(),
  );
  const { entry } = subagentResultsEntry(many.chips);
  assert.equal(entry?.value, '16% (19k)');
  assert.equal(entry?.valueTitle, '18,600 tokens, estimate');
  assert.equal(entry?.breakdown?.share, 18_600 / 120_000);
  assert.deepEqual(
    entry?.breakdown?.rows.slice(0, 4).map((row) => [row.label, row.value, row.percent]),
    [
      ['Subagent 1', '2,000', '1.7%'],
      ['Subagent 2', '1,900', '1.6%'],
      ['Subagent 3', '1,800', '1.5%'],
      ['Subagent 4', '1,700', '1.4%'],
    ],
  );
  assert.equal(entry?.breakdown?.rows.length, 12);
  assert.deepEqual(entry?.breakdown?.more, { shown: 3, open: 'View 9 more subagents', close: 'Show fewer subagents' });
  assert.deepEqual(entry?.lines, ['Part of the session record was not read.']);
  const four = toCard(
    turn({
      contextTokens: 120_000,
      contextWindow: 200_000,
      subagentContext: { tokens: 7_400, partial: false, removed: false, agents: agents.slice(0, 4) },
    }),
    false,
    Date.now(),
  );
  assert.equal(subagentResultsEntry(four.chips).entry?.breakdown?.more?.open, 'View 1 more subagent');
  const three = { tokens: 5_700, partial: false, removed: false, agents: agents.slice(0, 3) };
  const shown = toCard(turn({ contextTokens: 120_000, contextWindow: 200_000, subagentContext: three }), false, NOW);
  assert.equal(subagentResultsEntry(shown.chips).entry?.breakdown?.more, undefined, 'three rows need no expander');

  const compacted = toCard(
    turn({
      contextTokens: 30_000,
      contextWindow: 200_000,
      subagentContext: { tokens: 0, partial: false, removed: true, agents: [] },
    }),
    false,
    Date.now(),
  );
  assert.deepEqual(subagentResultsEntry(compacted.chips).entry?.value, '0% (0)');
  assert.equal(subagentResultsEntry(compacted.chips).entry?.valueTitle, 'No subagent results in context');
  assert.deepEqual(subagentResultsEntry(compacted.chips).entry?.lines, [
    'The latest compaction removed earlier results.',
  ]);
  // No tokens draw no meter, and no subagents draw no rows.
  assert.equal(subagentResultsEntry(compacted.chips).entry?.breakdown, undefined);
  const emptied = toCard(
    turn({
      contextTokens: 30_000,
      contextWindow: 200_000,
      subagentContext: {
        tokens: 0,
        partial: false,
        removed: true,
        agents: [{ name: 'Reviewer', tokens: 0 }],
      },
    }),
    false,
    NOW,
  );
  assert.deepEqual(subagentResultsEntry(emptied.chips).entry?.breakdown, {
    rows: [
      {
        label: 'Reviewer',
        value: '0',
        percent: '0%',
        title: 'Reviewer: 0 tokens, estimate',
      },
    ],
  });
});

// A size estimated from text can pass the recorded context. The printed shares then stop at 100%
// like the meter, and the estimate marks stay.
test('no subagent results share prints above 100% when the estimate exceeds the recorded context', () => {
  const agents = [12_000, 11_000, 10_000, 6000, 5000].map((tokens, index) => ({
    name: `Subagent ${index + 1}`,
    tokens,
  }));
  const card = toCard(
    turn({
      contextTokens: 10_000,
      contextWindow: 200_000,
      subagentContext: { tokens: 44_000, partial: false, removed: false, agents },
    }),
    false,
    NOW,
  );
  const { entry } = subagentResultsEntry(card.chips);
  const chip = card.chips.find((held) => held.metric === 'context');
  const breakdown = entry?.breakdown;
  const rowPercents = breakdown?.rows.map((row) => row.percent);
  const printed = [entry?.value, ...(rowPercents ?? []), breakdown?.rest?.percent, chip?.detail].join(' ');
  const percents = (printed.match(/[0-9.]+%/g) ?? []).map((text) => Number.parseFloat(text));
  assert.deepEqual(
    percents.filter((percent) => percent > 100),
    [],
    printed,
  );
  assert.equal(breakdown?.share, 1);
  assert.equal(entry?.value, '100% (44k)');
  assert.deepEqual(rowPercents, ['100%', '100%', '100%', '60%', '50%']);
  assert.equal(breakdown?.rest?.percent, '100%');
  assert.equal(entry?.valueTitle, '44,000 tokens, estimate');
  assert.equal(breakdown?.rows[0].title, 'Subagent 1: 12,000 tokens, estimate');
  assert.ok(chip?.detailList?.notes?.includes('Estimated from text size.'));
});

// The plain-text detail lists the rows the closed entry shows and one line for the rest.
test('the subagent results plain text lists the shown rows and one line for the rest', () => {
  const agents = Array.from({ length: 12 }, (_, index) => ({
    name: `Subagent ${index + 1}`,
    tokens: 2000 - index * 100,
  }));
  const card = toCard(
    turn({
      contextTokens: 120_000,
      contextWindow: 200_000,
      subagentContext: {
        tokens: 18_600,
        partial: false,
        removed: false,
        agents,
      },
    }),
    false,
    NOW,
  );
  const detail = card.chips.find((chip) => chip.metric === 'context')?.detail ?? '';
  const lines = detail.split('\n').filter((line) => /^ {2}(Subagent \d+|\d+ more):/.test(line));
  assert.deepEqual(lines, [
    '  Subagent 1: 2,000 tokens (1.7%)',
    '  Subagent 2: 1,900 tokens (1.6%)',
    '  Subagent 3: 1,800 tokens (1.5%)',
    '  9 more: 12k tokens (9.8%)',
  ]);
  assert.equal(subagentResultsEntry(card.chips).entry?.breakdown?.rows.length, 12);
});

test('the session heading context chip shows the current subagent results last', () => {
  const figure = { tokens: 4000, partial: false, removed: false, agents: [{ name: 'Reviewer', tokens: 4000 }] };
  const older = turn({ startedAt: 1000, endedAt: 2000, contextTokens: 50_000, contextWindow: 200_000 });
  const newest = turn({
    startedAt: 3000,
    endedAt: 4000,
    contextTokens: 80_000,
    contextWindow: 200_000,
    subagentContext: figure,
  });
  const chips = withSessionContextDetail(sessionStats([older, newest], []), {
    entries: [{ label: 'Latest compaction', value: 'Automatic' }],
  });
  const { entries, entry } = subagentResultsEntry(chips);
  assert.equal(entries.at(-1), entry, 'the entry stays after the latest compaction');
  assert.equal(entry?.value, '5% (4k)', 'the share is of the current context');
  assert.deepEqual(
    entry?.breakdown?.rows.map((row) => [row.label, row.value, row.percent]),
    [['Reviewer', '4,000', '5%']],
  );
  assert.equal(entry?.breakdown?.share, 4000 / 80_000, 'the meter fills to the share of the current context');
  assert.equal(chips.find((chip) => chip.metric === 'context')?.detailList?.notes?.at(-1), 'Estimated from text size.');

  const after = sessionStats([newest], [compaction({ at: 5000, contextAfter: 20_000 })]);
  assert.equal(subagentResultsEntry(after).entry?.value, '0% (0)', 'a later compaction removed the results');
});

test('the session heading keeps the subagent results a later compaction retained', () => {
  const newest = turn({
    startedAt: 3000,
    endedAt: 4000,
    contextTokens: 80_000,
    contextWindow: 200_000,
    subagentContext: { tokens: 4000, partial: false, removed: false, agents: [{ name: 'Reviewer', tokens: 4000 }] },
  });
  const kept = { tokens: 27, partial: false, removed: false, agents: [{ name: 'Reviewer', tokens: 27 }] };
  const chips = sessionStats([newest], [compaction({ at: 5000, contextAfter: 20_000, subagentContext: kept })]);
  const { entry } = subagentResultsEntry(chips);
  assert.equal(entry?.value, '0.1% (27)');
  assert.deepEqual(
    entry?.breakdown?.rows.map((row) => [row.label, row.value, row.percent]),
    [['Reviewer', '27', '0.1%']],
  );
});

test('the session list hover text leaves out the subagent results', () => {
  const figure = { tokens: 4000, partial: false, removed: false, agents: [{ name: 'Reviewer', tokens: 4000 }] };
  const chips = sessionStats([turn({ contextTokens: 80_000, contextWindow: 200_000, subagentContext: figure })], []);
  const context = chips.find((chip) => chip.metric === 'context');
  assert.ok(subagentResultsEntry(chips).entry, 'the context chip popover keeps the entry');
  assert.ok(context?.detail?.includes('Latest recorded context'));
  assert.ok(!context?.detail?.includes('Subagent results'), context?.detail);
  assert.ok(!context?.detail?.includes('Reviewer'), context?.detail);
  assert.ok(!context?.detail?.includes('Estimated from text size.'), context?.detail);
});

test('the file actions select the same rows the card displays, and the card carries no edit text', () => {
  const childFile = (path: string) => ({ path, added: 1, removed: 0, isNew: false });
  const artifacts = (paths: string[], revision: string) => ({
    files: paths.map(childFile),
    commits: [],
    complete: true,
    revision,
  });
  const creator = agent({
    description: 'Create the notes',
    artifacts: artifacts(['c:/repo/shared.ts', 'C:/Repo/Child.md', '/repo/posix.md'], 'a'),
  });
  const editor = agent({ description: 'Edit the notes', artifacts: artifacts(['C:/Repo/Child.md'], 'b') });
  const subject = turn({
    files: [
      {
        path: 'C:/Repo/Shared.ts',
        added: 1,
        removed: 0,
        isNew: false,
        edits: [{ hunks: [], originalFile: 'parent text before', content: 'parent text after', isCreate: false }],
      },
      { path: '/Repo/Posix.md', added: 1, removed: 0, isNew: false, edits: [] },
    ],
    agents: [creator, editor],
  });
  const card = toCard(subject, false, NOW);
  const rows = turnFileContributors(subject);
  assert.deepEqual(
    rows.map((row) => row.path),
    card.files.map((file) => file.path),
  );
  // A drive path compares without case on every platform. A rooted POSIX path compares without case only on Windows.
  const posixRows = { win32: 1, darwin: 2, linux: 2 }[process.platform as 'win32' | 'darwin' | 'linux'];
  assert.equal(rows.filter((row) => row.path.toLowerCase() === '/repo/posix.md').length, posixRows);
  assert.deepEqual(
    rows.map((row) => [row.parent !== null, row.agents.map((one) => one.description)]),
    [
      [true, ['Create the notes']],
      [true, posixRows === 1 ? ['Create the notes'] : []],
      [false, ['Create the notes', 'Edit the notes']],
      ...(posixRows === 1 ? [] : [[false, ['Create the notes']]]),
    ],
  );
  assert.ok(!JSON.stringify(card).includes('parent text'), 'the card payload carries recorded edit text');
});

test('revoked parsed child closure retains its cache-expiry return after checkpoint restoration', () => {
  const at = (second: number) => new Date(NOW - 60_000 + second * 1000).toISOString();
  const prefix = [
    { type: 'user', timestamp: at(0), message: { role: 'user', content: 'Delegate' } },
    {
      type: 'assistant',
      timestamp: at(1),
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'agent1', name: 'Agent', input: { run_in_background: true } }],
        stop_reason: 'tool_use',
      },
    },
    {
      type: 'user',
      timestamp: at(2),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'agent1', content: 'launched' }] },
      toolUseResult: { status: 'async_launched', agentId: 'child1' },
    },
    {
      type: 'user',
      timestamp: at(3),
      origin: { kind: 'task-notification' },
      message: {
        role: 'user',
        content:
          '<task-notification><task-id>child1</task-id><tool-use-id>agent1</tool-use-id><status>completed</status></task-notification>',
      },
    },
  ];
  const first = createClaudeSessionReducer('parent');
  prefix.forEach((record) => first.pushLine(JSON.stringify(record)));
  const restored = createClaudeSessionReducer('parent', {}, structuredClone(first.snapshot()));
  for (const reducer of [first, restored]) {
    reducer.pushLine(
      JSON.stringify({
        type: 'assistant',
        timestamp: at(5),
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'agent1', name: 'Bash', input: {} }],
          stop_reason: 'tool_use',
        },
      }),
    );
    reducer.pushLine(
      JSON.stringify({
        type: 'assistant',
        timestamp: at(7),
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }], stop_reason: 'end_turn' },
      }),
    );
    const read = reducer.finish();
    const parent = read.turns[0];
    const timestamp = Date.parse(at(3.5));
    const source: NativeChildCacheFacts = {
      source: 'agent-child1.jsonl',
      childId: 'child1',
      revision: {} as NativeChildCacheFacts['revision'],
      facts: { ...emptyCacheExpiryFacts(), returns: [{ ...oneExpiry().returns[0], timestamp }] },
      endedAt: timestamp,
      outcome: null,
    };
    const result = new ChildCacheExpiryAttribution().read(
      read.turns,
      { parent: { ...emptyCacheExpiryFacts(), childSources: [source] } },
      NOW,
      new Map([['parent', sessionOutcomeOf(read)]]),
    );
    assert.equal(result.get(turnKey(parent))?.count, 1);
  }
});

test('a child keeps its own speed while its same-model descendant prices separately', () => {
  const model = 'gpt-6.1-sol';
  const part = (serviceTier: string) => ({
    model,
    provider: 'openai',
    contextWindow: 1050000,
    contextBand: 'short' as const,
    inferenceClass: null,
    serviceTier,
    usage: { ...emptyUsage(), requests: 1, input: 100000 },
  });
  const child = agent({
    model,
    ownModel: model,
    ownModelTiers: [{ model, provider: 'openai', serviceTier: 'default' }],
    spendFound: true,
    status: 'completed',
    spend: [
      {
        model,
        provider: 'openai',
        usage: { ...emptyUsage(), input: 200000 },
        usageParts: [part('default'), part('priority')],
      },
    ],
  });
  const t = turn({
    agent: 'codex',
    model,
    provider: 'openai',
    finished: true,
    usage: { ...emptyUsage(), requests: 1, input: 100000 },
    usageParts: [part('priority')],
    agents: [child],
  });
  const card = toCard(t, false, NOW);
  assert.equal(card.speed, 'Fast');
  assert.match(card.label, /Fast speed/);
  assert.equal(card.agents[0].speed, undefined);
  const rows = card.chips.find((chip) => chip.metric === 'cost')!.detailList!.cost!.tabs[0].parts[1].rows;
  assert.deepEqual(
    rows.map((row) => [row.label, row.value, row.count]),
    [
      ['GPT-6.1-Sol Fast', '$0.40', '1 agent'],
      ['GPT-6.1-Sol', '$0.20', '1 agent'],
    ],
  );
  child.ownModelTiers = [{ model, provider: 'openai', serviceTier: 'ultrafast' }];
  assert.equal(toCard(t, false, NOW).agents[0].speed, 'Ultrafast');
  delete child.ownModelTiers;
  assert.equal(toCard(t, false, NOW).agents[0].speed, undefined);
});

test('one retained request cannot attribute speed to an unknown multi-request scope', () => {
  const model = 'gpt-6.1-sol';
  const source = turn({
    agent: 'codex',
    model,
    provider: 'openai',
    usageParts: [],
    usage: { ...emptyUsage(), requests: 2, input: 100000 },
    contextRequest: {
      at: NOW,
      lifetime: null,
      inferenceClass: null,
      serviceTier: 'priority',
      readBack: true,
      outputTokens: 0,
    },
  });
  assert.equal(toCard(source, false, NOW).speed, null);
  source.usage.requests = 1;
  assert.equal(toCard(source, false, NOW).speed, 'Fast');
});

test('own speed uncertainty includes children and excludes other usage scopes', () => {
  const model = 'gpt-6.1-sol';
  const known = {
    model,
    provider: 'openai',
    serviceTier: 'priority',
    contextWindow: null,
    contextBand: 'short' as const,
    inferenceClass: null,
    usage: { ...emptyUsage(), requests: 1, input: 100 },
  };
  const subject = turn({ agent: 'codex', model, provider: 'openai', usage: known.usage, usageParts: [known] });
  const notes = (costs: DispatchedTurnCost[] = []) =>
    costFigure(toCard(subject, false, NOW, [], null, false, new Set(), costs)).detailList!.notes!.includes(
      'Some usage does not record its speed setting.',
    );
  assert.equal(notes(), false);
  subject.usage = { ...known.usage, requests: 2, input: 200 };
  subject.usageParts = [known, { ...known, model: 'gpt-6-astra', serviceTier: null }];
  assert.equal(toCard(subject, false, NOW).speed, 'Fast');
  assert.equal(notes(), false);
  subject.usageParts = [known, { ...known, model: null, serviceTier: null }];
  assert.deepEqual(
    { speed: toCard(subject, false, NOW).speed, incomplete: notes() },
    { speed: null, incomplete: true },
  );
  subject.usageParts = [known];
  subject.usage = known.usage;
  subject.agents = [
    agent({ model, ownModel: model, spendFound: true, spend: [{ model, usage: known.usage, usageParts: [known] }] }),
  ];
  assert.equal(notes(), true);
  subject.agents[0].ownModelTiers = [{ model, provider: 'openai', serviceTier: 'priority' }];
  assert.equal(notes(), false);
  subject.agents[0].ownModelTiers.push({ model, provider: 'openai', serviceTier: null });
  assert.equal(toCard(subject, false, NOW).agents[0].speed, undefined);
  assert.equal(notes(), true);
  subject.agents[0].ownModelTiers = [
    { model, provider: 'openai', serviceTier: 'priority' },
    { model: null, provider: null, serviceTier: null },
  ];
  assert.equal(toCard(subject, false, NOW).agents[0].speed, undefined);
  assert.equal(notes(), true);
  subject.agents = [];
  assert.equal(
    notes([
      dispatchedCost({ parts: [dispatchedPart(100, { model, provider: 'openai', own: true, serviceTier: null })] }),
    ]),
    true,
  );
  assert.equal(
    notes([
      dispatchedCost({
        ownModel: model,
        ownModelTiers: [{ model, provider: 'amazon-bedrock', serviceTier: 'priority' }],
        parts: [dispatchedPart(100, { model, provider: 'amazon-bedrock', own: true, serviceTier: 'priority' })],
      }),
    ]),
    false,
  );
  const dispatched = dispatchedCost({
    ownModel: model,
    ownModelTiers: [{ model, provider: 'openai', serviceTier: 'priority' }],
    parts: [dispatchedPart(100, { model, provider: 'openai', own: true, serviceTier: 'priority' })],
  });
  assert.equal(notes([dispatched]), false);
  const descendant = { ...known, model: 'gpt-6-astra', usage: { ...known.usage, input: 10000 } };
  const nested = dispatchedCost({
    ownModel: heaviestModel([known, descendant]),
    ownModelTiers: dispatched.ownModelTiers,
    parts: [
      dispatchedPart(100, { model, provider: 'openai', own: true, serviceTier: 'priority' }),
      dispatchedPart(10000, { model: descendant.model, provider: 'openai', serviceTier: 'priority' }),
    ],
  });
  assert.equal(nested.ownModel, descendant.model);
  assert.equal(notes([nested]), false);
  nested.ownModelTiers = [...nested.ownModelTiers!, { model, provider: 'openai', serviceTier: 'default' }];
  assert.equal(notes([nested]), false);
  nested.ownModel = model;
  nested.ownModelTiers = [...nested.ownModelTiers, { model: descendant.model, provider: 'openai', serviceTier: null }];
  assert.equal(notes([nested]), true);
  dispatched.ownModelTiers = [...dispatched.ownModelTiers!, { model, provider: 'openai', serviceTier: null }];
  assert.equal(notes([dispatched]), true);
  dispatched.ownModelTiers = [
    { model, provider: 'openai', serviceTier: 'priority' },
    { model: null, provider: null, serviceTier: null },
  ];
  assert.equal(notes([dispatched]), true);
  delete dispatched.ownModelTiers;
  assert.equal(notes([dispatched]), true);
  subject.usageParts = [
    known,
    { ...known, serviceTier: null, linkedInvocationId: 'linked' },
    { ...known, serviceTier: null, compactionEstimate: true },
  ];
  assert.equal(toCard(subject, false, NOW).speed, 'Fast');
  assert.equal(notes(), false);
  subject.usageParts = [];
  subject.usage.requests = 2;
  subject.contextRequest = {
    at: NOW,
    lifetime: null,
    inferenceClass: null,
    serviceTier: 'priority',
    readBack: true,
    outputTokens: 0,
  };
  assert.equal(notes(), true);
});

test('a turn ended by a wakeup call shows its text and its own run time, and the wake opens a scheduled card', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const records = claudeWakeupSequence(at);
  const file = path.join(tempDir('wakeup-card-'), 'sess.jsonl');
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const whole = readSession(file, 'sess');
  const stepwise = createClaudeSessionReducer('sess');
  const wake = records.findIndex((record) => record.wakeupSource === 'loop_wakeup');
  for (const record of records.slice(0, wake)) stepwise.pushLine(JSON.stringify(record));
  const resumed = createClaudeSessionReducer('sess', {}, stepwise.snapshot());
  for (const record of records.slice(wake)) resumed.pushLine(JSON.stringify(record));
  const all = createClaudeSessionReducer('sess');
  for (const record of records) all.pushLine(JSON.stringify(record));
  assert.deepEqual(resumed.read(), all.read());
  for (const read of [whole, resumed.read()]) {
    const [first, second] = read.turns.map((turn, index) => toCard(turn, index === read.turns.length - 1, NOW));
    assert.equal(read.turns.length, 2);
    assert.equal(first.headline, 'Yes, restart now.');
    assert.equal(first.status, 'done');
    assert.equal(first.duration, formatDuration(10_000));
    assert.equal(first.promptHeading, 'You asked');
    assert.ok(!JSON.stringify(first.activity).includes('running'), 'the wakeup call settled at the call');
    assert.equal(second.promptHeading, 'Scheduled wake');
    assert.equal(second.origin, 'scheduled');
    assert.equal(second.headline, 'Still waiting.');
    assert.equal(second.duration, formatDuration(10_000));
  }
});

test('a running scheduled turn headlines the stock working text, not the wake text', () => {
  assert.equal(
    headlineFor({ summary: '', error: null, prompt: 'Loop tick', origin: 'scheduled' }, 'running'),
    'Still working.',
  );
  assert.equal(headlineFor({ summary: '', error: null, prompt: 'Loop tick' }, 'running'), 'Loop tick');
});

test('an uncertain request count is named, and never reads as usage without a price', () => {
  const counted = 'Some requests could not be counted exactly';
  const countedNote = `${counted}, so the estimated total may be off.`;
  const unpriced = 'Some usage could not be priced';
  const falseWords = /could not be priced|Cost unavailable|reliable cost estimate/i;
  const usage = { input: 100_000, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 0, output: 20_000, thinking: 0 };
  const part = {
    agent: 'codex',
    role: 'main' as const,
    model: 'gpt-5.6-terra',
    provider: 'openai',
    contextWindow: null,
    contextBand: null,
    inferenceClass: null,
    serviceTier: null,
    usage: { ...usage, requests: 1 },
  };
  const inexact = { ...part, requestCountExact: false as const };
  const delegated = { ...inexact, role: 'delegated' as const, scopeId: 'child' };
  const unlisted = { ...part, model: 'unlisted-model' };
  for (const [name, parts, lines, other] of [
    ['main count', [inexact], [counted], false],
    ['delegated count', [part, delegated], [counted], false],
    ['count and unpriced model', [inexact, unlisted], [unpriced, counted], true],
    [
      'count and unpriced in one part',
      [part, { ...unlisted, requestCountExact: false as const }],
      [unpriced, counted],
      true,
    ],
    ['count and incomplete record', [inexact, { ...part, incomplete: true }], [unpriced, counted], true],
    ['incomplete and inexact record', [{ ...part, incomplete: true, requestCountExact: false as const }], [], true],
  ] as const) {
    const chip = sessionCostStats(parts)[0];
    const shown = [chip.detail, chip.partialDetail, ...(chip.incompleteTexts ?? [])].join('\n');
    assert.equal(chip.partial, true, name);
    assert.equal(chip.detail.includes(countedNote), lines.includes(counted as never), name);
    assert.equal(chip.partialDetail?.includes(countedNote), lines.includes(counted as never), name);
    if (lines.length) assert.deepEqual(chip.incompleteTexts, lines, name);
    else assert.doesNotMatch(shown, new RegExp(counted), name);
    if (!other) assert.doesNotMatch(shown, falseWords, name);
  }
  const uncertain = turn({ agent: 'codex', model: part.model, provider: 'openai', usage, usageParts: [inexact] });
  const turnDetail = toCard(uncertain, true, uncertain.endedAt).chips.find((chip) => chip.metric === 'cost')!.detail;
  assert.ok(turnDetail.includes(countedNote), turnDetail);
  assert.doesNotMatch(turnDetail, falseWords);

  const child = agent({
    model: part.model,
    spendFound: true,
    spend: [{ model: part.model, usage, usageParts: [inexact] }],
  });
  const row = toCard(turn({ agent: 'codex', agents: [child] }), false, NOW).agents[0];
  const own = row.figures.find((value) => value.metric === 'cost')!;
  assert.ok(own.compactLabel.endsWith('+'), own.compactLabel);
  assert.ok(own.record?.footer?.includes(countedNote), own.detail);
  assert.doesNotMatch(own.detail!, falseWords);
});

test('a command step names its grammar on its Activity row, and another step names none', () => {
  const step = (name: string, ordinal: number): TurnStep => ({
    ordinal,
    name,
    detail: 'ls',
    at: 0,
    status: 'done',
  });
  const { rows } = logOf(turn({ stepCount: 2, steps: [step('Bash', 1), step('Read', 2)] }));
  assert.deepEqual(
    rows[0].steps!.map((row) => row.shell),
    ['bash', undefined],
  );
});

test('the row of a launch command lists the calls that Claude blocked in the workers it started', () => {
  const launch = (ordinal: number, sourceId: string, claudeRuns?: ClaudeStepRun[]): TurnStep => {
    const made = step({ ordinal, name: 'exec', detail: `launch ${ordinal}`, sourceId });
    if (claudeRuns) Object.defineProperty(made, 'claudeRuns', { value: claudeRuns });
    return made;
  };
  const link = (sessionId: string, ...toolUseIds: string[]) => ({
    kind: 'dispatch',
    parentSessionId: 'parent',
    sessionId,
    toolUseIds,
  });
  const call = (id: string, reason: string | null = 'Example Category') => ({
    id,
    tool: 'Bash',
    operation: `curl ${id}`,
    reason,
  });
  const notes = (
    steps: TurnStep[],
    links: ReturnType<typeof link>[],
    workers: Record<string, { startedAt: number | null; ids: string[]; more?: number }> = {},
    reasons: Record<string, [string, string][]> = {},
  ) => {
    const owner = turn({ sessionId: 'parent', steps, stepCount: steps.length });
    return withBlockedCalls(
      logOf(owner).rows,
      owner,
      links,
      blockedWorkersOf(
        new Map(
          Object.entries(workers).map(([id, { startedAt, ids, more = 0 }]) => [
            id,
            { startedAt, spend: ids.length ? { blockedCalls: { calls: ids.map((one) => call(one)), more } } : {} },
          ]),
        ),
      ),
      (id) => new Map(reasons[id]),
    )
      .flatMap((row) => row.steps ?? [row])
      .map((row) => row.note);
  };
  const said = (id: string) => `Claude blocked Bash: curl ${id}. Reason: Example Category`;

  // A later command that names the same worker again, and a worker that only a receipt links, add nothing.
  assert.deepEqual(
    notes(
      [launch(1, 'one'), launch(2, 'two')],
      [link('worker', 'one'), link('worker', 'two'), link('receipt'), link('clean', 'two')],
      {
        worker: { startedAt: 5, ids: ['a'] },
        receipt: { startedAt: 6, ids: ['b'] },
        clean: { startedAt: 7, ids: [] },
      },
    ),
    [said('a'), undefined],
  );
  // One script row that started three workers lists them in start order.
  const run = (
    commandId: string,
    at: number,
    calls: string[] = [],
    sessionId: string | null = null,
  ): ClaudeStepRun => ({
    commandId,
    at,
    sessionId,
    calls: calls.map((id) => ({ id, tool: 'Bash', operation: `curl ${id}` })),
    more: 0,
  });
  assert.deepEqual(
    notes(
      [launch(1, 'script', [run('late', 30, ['c'], 'direct'), run('early', 10)])],
      [link('second', 'early'), link('first', 'early')],
      { first: { startedAt: 11, ids: ['a'] }, second: { startedAt: 12, ids: ['b'] } },
      { direct: [['c', 'Example Category']] },
    ),
    [[said('a'), said('b'), said('c')].join('\n')],
  );
  assert.deepEqual(notes([launch(1, 'one', [run('one', 1, ['c'], 'unlisted')])], []), [
    'Claude blocked Bash: curl c. The result gives no reason.',
  ]);
  const ids = Array.from({ length: 8 }, (_, index) => `n${index}`);
  assert.equal(
    notes([launch(1, 'one')], [link('worker', 'one')], { worker: { startedAt: 1, ids, more: 4 } })[0]!.split('\n')[8],
    '4 more blocked calls.',
  );
});

test('a card whose session started no worker with blocked calls keeps its rows and reads no launch', () => {
  const plain = step({ name: 'exec', detail: 'ls' });
  const owner = turn({ sessionId: 'parent', steps: [plain], stepCount: 1 });
  const rows = logOf(owner).rows;
  Object.defineProperty(plain, 'sourceId', { get: () => assert.fail('the launch map was built') });
  const denials = { calls: [], more: 1 };
  const reference = { kind: 'dispatch', parentSessionId: 'elsewhere', sessionId: 'worker', toolUseIds: ['one'] };
  const links = new Proxy([reference], { get: () => assert.fail('the links were read') });
  assert.equal(
    withBlockedCalls(rows, owner, links, blockedWorkersOf(new Map()), () => new Map()),
    rows,
  );
  const blocked = blockedWorkersOf(new Map([['worker', { startedAt: 1, spend: { blockedCalls: denials } }]]));
  assert.equal(
    withBlockedCalls(rows, owner, [reference], blocked, () => new Map()),
    rows,
  );
});

test('a call that Claude blocked says so in its own row only with a recorded reason', () => {
  const note = (blockedReason: string) => {
    const made = step({ name: 'Bash', status: 'failed', detail: 'curl a' });
    Object.defineProperty(made, 'blockedReason', { value: blockedReason });
    const [row] = logOf(turn({ steps: [made], stepCount: 1 })).rows;
    assert.deepEqual([row.line, row.code, row.figure, row.status], ['Ran', 'curl a', 'failed', 'failed']);
    return row.note;
  };
  assert.equal(note('Example Category'), 'Claude blocked this call. Reason: Example Category');
  assert.equal(note(''), undefined);
});
