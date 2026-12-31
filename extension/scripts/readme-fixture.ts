import { composerView, pickMenu, sessionLauncherView } from '../src/composerview.ts';
import { labelCounts } from '../src/turnlabels.ts';
import { modelLabels } from '../src/turnformat.ts';
import { formatRelative, railSessions, toCard } from '../src/turnview.ts';
import {
  dispatchedAgentCard,
  dispatchedChip,
  nextTurnBasisOf,
  priceDispatchedParts,
  sessionCacheExpiryStats,
  sessionCostProjection,
  toCompactionCard,
  type SessionCostUsage,
  turnCacheExpiryWarning,
  sessionStats,
  renderedReplies,
} from '../src/turncard.ts';
import {
  classifyCacheExpiry,
  emptyCacheExpiryFacts,
  emptyUsage,
  prepareProjectSpendView,
  publicProjectSpendPrice,
} from '../src/projectspend.ts';
import { cacheLifetimeFor, contextBandForRequest, compactionEstimate } from '../src/pricing.ts';
import { combineCacheExpirySummaries } from '../src/cacheexpirysummary.ts';
import type { CacheExpiryCarry, ProjectUsageBucket, SpendFileIndex } from '../src/projectspend.ts';
import { usageBar } from '../src/usageview.ts';
import type { AgentUsage } from '../src/usageview.ts';
import { renderRichMarkdown } from '../src/richtext.ts';
import { colorActivityCommands } from '../src/codehighlight.ts';
import { counts, skillUse, subagent, turn } from '../src/turnfixtures.ts';
import {
  SKILL_STEP_KIND,
  type Turn,
  type Compaction,
  type TurnUsage,
  type TurnUsagePart,
  type UsageCounts,
  type UsageTools,
  type UsageWaits,
} from '../src/transcript.ts';
import type { TurnComment } from '../src/turncomments.ts';
import { railCacheMarkOf, sessionParentOf } from '../src/turnrail.ts';
import { DEMO_DEFAULTS, DEMO_MODELS } from './demo-catalog.ts';
import { idleCompactTerms } from '../src/idlecompact.ts';
import type { PinnedSetup } from '../src/domain/session-setups.ts';
import type { RailCard, RailStatus, SessionParentEdge } from '../src/turnrail.ts';
import { RAIL_FOLDS } from '../src/view/rail.ts';
import { addUsage } from '../src/agentspend.ts';
import { ChildCacheExpiryAttribution } from '../src/childcacheexpiry.ts';
import { turnKey } from '../src/domain/read.ts';

export const CAPTURE_TIME = Date.parse('2026-09-15T14:42:00-05:00');
// Browser timezone for captures.
export const CAPTURE_ZONE = 'America/Chicago';
// Session list width for README captures and the web demo.
export { STATIC_PAGE_RAIL_WIDTH as CAPTURE_RAIL_WIDTH } from '../src/view/static-page.ts';
export const DEMO_RAIL_FOLDS = { [RAIL_FOLDS.agent]: false, [RAIL_FOLDS.archived]: false };
export const ROOT = 'C:/sample/arc';
const TEST_WORKTREE = `${ROOT}/.claude/worktrees/read-state-tests`;
const start = CAPTURE_TIME - 22 * 60_000;
const demoSolStartedAt = start + 6 * 60_000;
const file = (name: string, added: number, removed: number, isNew = false) => ({
  path: `${ROOT}/${name}`,
  added,
  removed,
  isNew,
  edits: [],
});

const readStateTurn: Turn = turn({
  agent: 'codex',
  sessionId: '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
  sessionTitle: 'Keep unread results visible',
  promptId: 'unread-results',
  startedAt: start,
  endedAt: start + 14 * 60_000,
  prompt:
    'Keep finished sessions unread until I open them. Check switching views, and show the files and commits for this turn.',
  summary:
    'Finished sessions stay unread until you open their results. Switching views keeps that mark in place.\n\nOpening one result clears only its own mark. The regression test checks both paths.',
  model: 'gpt-6.3-astra',
  outputRate: { output: 7_200, milliseconds: 288_000 },
  effort: 'high',
  files: [],
  commits: [
    {
      sha: 'b4e7c21',
      subject: 'fix(rail): keep unread results visible across views',
      head: { kind: 'branch', name: 'unread-results' },
      files: 2,
      added: 59,
      removed: 19,
      at: start + 10 * 60_000,
      place: null,
      dir: ROOT,
    },
    {
      sha: 'd29a6f4',
      subject: 'test(rail): cover read state after switching views',
      head: { kind: 'branch', name: 'test/read-state' },
      files: 1,
      added: 44,
      removed: 6,
      at: start + 13 * 60_000,
      place: { kind: 'worktree', dir: TEST_WORKTREE },
      dir: TEST_WORKTREE,
    },
  ],
  agents: [
    subagent({
      id: 'sol-implementation',
      childSessionId: 'arc-sol-read-state',
      description: 'Preserve unread state across views',
      model: 'gpt-6.2-sol',
      outputRate: { output: 4_200, milliseconds: 168_000 },
      outputRateModel: 'gpt-6.2-sol',
      effort: 'medium',
      spend: [
        {
          model: 'gpt-6.2-sol',
          usage: {
            requests: 18,
            input: 128_000,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheRead: 2_320_000,
            output: 136_000,
            thinking: 0,
          },
        },
      ],
      durationMs: 192_000,
      tokens: 2_584_000,
      toolUses: 18,
      commits: [
        {
          sha: 'b4e7c21',
          subject: 'fix(rail): keep unread results visible across views',
          head: { kind: 'branch', name: 'unread-results' },
          files: 2,
          added: 59,
          removed: 19,
          at: start + 10 * 60_000,
          place: null,
          dir: ROOT,
        },
      ],
      artifacts: {
        files: [
          file('extension/src/webview/read-state.ts', 38, 12),
          file('extension/src/webview/session-state.ts', 21, 7),
        ],
        commits: ['b4e7c21'],
        complete: true,
        revision: 'sol-implementation',
      },
    }),
    subagent({
      id: 'luna-tests',
      description: 'Check the view-switching test',
      model: 'gpt-6-luna',
      outputRate: { output: 8_400, milliseconds: 40_000 },
      outputRateModel: 'gpt-6-luna',
      effort: 'medium',
      spend: [
        {
          model: 'gpt-6-luna',
          usage: {
            requests: 12,
            input: 72_000,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheRead: 1_380_000,
            output: 84_000,
            thinking: 0,
          },
        },
      ],
      durationMs: 68_000,
      tokens: 1_536_000,
      toolUses: 7,
      commits: [
        {
          sha: 'd29a6f4',
          subject: 'test(rail): cover read state after switching views',
          head: { kind: 'branch', name: 'test/read-state' },
          files: 1,
          added: 44,
          removed: 6,
          at: start + 13 * 60_000,
          place: { kind: 'worktree', dir: TEST_WORKTREE },
          dir: TEST_WORKTREE,
        },
      ],
      artifacts: {
        files: [file('extension/src/webview/read-state.test.ts', 44, 6)],
        commits: ['d29a6f4'],
        complete: true,
        revision: 'luna-tests',
      },
    }),
    subagent({
      id: 'background-review',
      description: 'Background review',
      model: 'codex-auto-review',
      outputRate: { output: 1_000, milliseconds: 20_000 },
      outputRateModel: 'codex-auto-review',
      effort: 'low',
      spend: [
        {
          model: 'codex-auto-review',
          usage: {
            requests: 2,
            input: 900,
            cacheWrite1h: 0,
            cacheWrite5m: 0,
            cacheRead: 15_000,
            output: 1_000,
            thinking: 0,
          },
        },
      ],
      durationMs: 42_000,
      tokens: 16_900,
      toolUses: 5,
      artifacts: { files: [], commits: [], complete: true, revision: 'background-review' },
    }),
  ],
  usage: {
    requests: 12,
    input: 54_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 1_720_000,
    output: 62_000,
    thinking: 0,
  },
  contextTokens: 52_000,
  contextWindow: 258_400,
  toolUses: 22,
  toolCounts: { edits: 3, reads: 8, searches: 3, commands: 4, agents: 3, coordination: 1, web: 0, other: 0 },
});

// Each synthetic request stays within the short-context pricing band.
readStateTurn.usage.byContextBand = { short: { ...readStateTurn.usage } };
for (const agent of readStateTurn.agents) {
  for (const part of agent.spend) part.usage.byContextBand = { short: { ...part.usage } };
}

const README_REPOSITORY = { key: `${ROOT}/.git`, root: ROOT, own: true };
const readmeFilesTurn: Turn = {
  ...readStateTurn,
  files: [file('extension/src/webview/navigation.ts', 12, 4)],
  commits: readStateTurn.commits.map((commit) => ({ ...commit, repository: README_REPOSITORY })),
  agents: readStateTurn.agents.map((agent) => ({
    ...agent,
    commits: agent.commits?.map((commit) => ({ ...commit, repository: README_REPOSITORY })),
  })),
  landings: [
    {
      id: 'readme-merge-read-state-tests',
      sha: 'd29a6f4',
      subject: 'test(rail): cover read state after switching views',
      from: 'test/read-state',
      mergedBranch: 'test/read-state',
      head: { kind: 'branch', name: 'main' },
      at: start + 13.5 * 60_000,
      place: null,
      dir: ROOT,
      repository: README_REPOSITORY,
    },
    {
      id: 'readme-merge-keyboard-focus',
      sha: 'a87f3d2',
      subject: 'fix(navigation): preserve focus after restoring tabs',
      from: 'keyboard-focus',
      mergedBranch: 'keyboard-focus',
      head: { kind: 'branch', name: 'main' },
      at: start + 14 * 60_000,
      place: null,
      dir: ROOT,
      repository: README_REPOSITORY,
    },
  ],
};

const changesTurn: Turn = turn({
  sessionId: 'arc-open-changes',
  sessionTitle: 'Open changed files',
  promptId: 'open-changed-files',
  startedAt: start - 31 * 60_000,
  endedAt: start - 19 * 60_000,
  prompt: 'Let me open a changed file or the full turn diff from the review card. Cover restored session tabs.',
  summary: 'File names and Open the changes remain available after restoring a session tab.',
  model: 'claude-opus-5-6',
  outputRate: { output: 14_000, milliseconds: 140_000 },
  outputRateBasis: 'request',
  files: [
    file('extension/src/webview/card-rows.ts', 27, 8),
    file('extension/src/webview/card.ts', 14, 5),
    file('extension/src/panel.webview.test.ts', 35, 0),
  ],
  commits: [
    {
      sha: 'a61d9e3',
      subject: 'fix(review): open changed files from restored tabs',
      head: { kind: 'branch', name: 'open-changes' },
      files: 3,
      added: 76,
      removed: 13,
      at: start - 20 * 60_000,
      place: null,
      dir: ROOT,
    },
  ],
  agents: [
    subagent({
      id: 'changes-check',
      description: 'Check file and diff navigation',
      model: 'claude-sonnet-5-6',
      outputRate: { output: 4_200, milliseconds: 60_000 },
      outputRateModel: 'claude-sonnet-5-6',
      spend: [
        {
          model: 'claude-sonnet-5-6',
          usage: {
            requests: 24,
            input: 22_000,
            cacheWrite1h: 0,
            cacheWrite5m: 170_000,
            cacheRead: 1_500_000,
            output: 66_000,
            thinking: 0,
          },
        },
      ],
      durationMs: 260_000,
      tokens: 1_758_000,
      toolUses: 23,
      artifacts: { files: [], commits: [], complete: true, revision: 'changes-check' },
    }),
  ],
  usage: {
    requests: 5,
    input: 6_000,
    cacheWrite1h: 175_000,
    cacheWrite5m: 0,
    cacheRead: 728_000,
    output: 14_000,
    thinking: 0,
  },
  contextTokens: 190_000,
  contextWindow: 1_000_000,
  toolUses: 22,
  toolCounts: { edits: 3, reads: 8, searches: 3, commands: 6, agents: 1, coordination: 1, web: 0, other: 0 },
});

// The commented sentence ends a longer response, so the comment box covers the list above it and leaves the turn heading in view.
const commentTurn: Turn = {
  ...changesTurn,
  summary: `The review card opens each changed file and the full turn diff.

- A file name opens the file in the editor.
- Open the changes shows the diff of the turn.
- A commit opens its own diff.
- Each row works with the keyboard.
- Line counts stay beside the file names.

${changesTurn.summary}`,
};

export const NEXT_TURN_MODEL = 'claude-fable-5-2';
const SCENE_MODEL = 'claude-opus-5-6';
const nextTurn: Turn = {
  ...changesTurn,
  model: NEXT_TURN_MODEL,
  outputRate: { output: 50, milliseconds: 1_000 },
  contextTokens: 198_000,
  contextWindow: 1_000_000,
  usage: { ...emptyUsage(), requests: 1, cacheWrite1h: 198_000, output: 50 },
  contextRequest: {
    at: changesTurn.endedAt,
    lifetime: '1h',
    inferenceClass: null,
    serviceTier: null,
    readBack: true,
    outputTokens: 50,
  },
};

const beforeExpiry: Turn = turn({
  agent: 'claude',
  sessionId: changesTurn.sessionId,
  sessionTitle: changesTurn.sessionTitle,
  promptId: 'inspect-file-navigation',
  startedAt: changesTurn.startedAt - 83 * 60_000,
  endedAt: changesTurn.startedAt - 72 * 60_000,
  prompt: 'Inspect file and diff navigation in the review card before changing restored tabs.',
  summary: 'The file and full diff actions open the editor from an active session tab.',
  model: changesTurn.model,
  outputRate: { output: 1_000, milliseconds: 10_000 },
  outputRateBasis: 'request',
  usage: {
    requests: 1,
    input: 2_000,
    cacheWrite1h: 126_000,
    cacheWrite5m: 0,
    cacheRead: 0,
    output: 1_000,
    thinking: 0,
  },
  contextTokens: 128_000,
  contextWindow: 1_000_000,
});

const expiryUsage = {
  requests: 1,
  input: 2_000,
  cacheWrite1h: 160_000,
  cacheWrite5m: 0,
  cacheRead: 0,
  output: 2_300,
  thinking: 0,
};
// The main agent makes five requests. The first starts the subagent and rewrites the expired cache, which is the request the expiry evidence holds. The other four read the rewritten cache while the context grows from about 160k to 190k tokens.
const expiryTurnUsage = changesTurn.usage;
const expiryTurn: Turn = {
  ...changesTurn,
  usage: expiryTurnUsage,
  contextTokens: 190_000,
  outputRate: { output: 14_000, milliseconds: 140_000 },
};
// The cache expiry evidence reads the request that crossed the lifetime, which is the first request of a turn.
function firstRequestUsage(item: Turn): Turn['usage'] {
  return item.promptId === expiryTurn.promptId ? expiryUsage : item.usage;
}
const expiryHistory: Turn[] = [
  expiryTurn,
  { ...beforeExpiry, usage: expiryUsage, contextTokens: 162_000 },
  {
    ...beforeExpiry,
    promptId: 'trace-restored-file-actions',
    startedAt: beforeExpiry.startedAt - 83 * 60_000,
    endedAt: beforeExpiry.endedAt - 83 * 60_000,
    prompt: 'Trace file actions after restoring a session tab.',
    usage: expiryUsage,
    contextTokens: 162_000,
  },
  {
    ...beforeExpiry,
    promptId: 'inspect-restored-session',
    startedAt: beforeExpiry.startedAt - 166 * 60_000,
    endedAt: beforeExpiry.endedAt - 166 * 60_000,
    prompt: 'Inspect the restored session and its changed files.',
  },
].map((item) => ({
  ...item,
  outputRate: { output: item.usage.output, milliseconds: item.usage.output * 10 },
  openingResponseId: `demo-${item.promptId}`,
  contextRequest: {
    at: item.startedAt,
    lifetime: '1h' as const,
    inferenceClass: null,
    serviceTier: null,
    readBack: false,
    outputTokens: firstRequestUsage(item).output,
  },
}));
const expiryRequest: ProjectUsageBucket = {
  localDate: '2026-09-15',
  agent: 'claude',
  provider: null,
  model: changesTurn.model,
  contextWindow: 1_000_000,
  contextBand: 'short',
  billingClass: 'metered',
  inferenceClass: null,
  serviceTier: null,
  reportedCost: null,
  usage: expiryUsage,
  requests: 1,
};
const previousRequest: CacheExpiryCarry = {
  requestKey: 'inspect-file-navigation',
  timestamp: beforeExpiry.startedAt,
  visibleTurnId: beforeExpiry.promptId,
  lifetime: '1h',
  model: changesTurn.model,
  provider: null,
  serviceTier: null,
  inferenceClass: null,
  compactionsBefore: 0,
  inputTokens: beforeExpiry.usage.input + beforeExpiry.usage.cacheWrite1h,
  incomplete: false,
};
const expiryFacts = emptyCacheExpiryFacts();
for (let index = expiryHistory.length - 2; index >= 0; index--) {
  const current = expiryHistory[index];
  const previous = expiryHistory[index + 1];
  const carry = (item: Turn): CacheExpiryCarry => ({
    ...previousRequest,
    requestKey: `claude:${item.openingResponseId}`,
    visibleTurnId: item.promptId,
    timestamp: item.startedAt,
    inputTokens: firstRequestUsage(item).input + firstRequestUsage(item).cacheWrite1h,
  });
  const verdict = classifyCacheExpiry(carry(previous), carry(current), firstRequestUsage(current));
  if (verdict.kind !== 'return') throw new Error('The README return request did not cross its cache lifetime.');
  expiryFacts.counts[verdict.lifetime]++;
  expiryFacts.longestGapMs = Math.max(expiryFacts.longestGapMs ?? 0, verdict.gapMs);
  expiryFacts.returns.push({
    lifetime: verdict.lifetime,
    gapMs: verdict.gapMs,
    request: { ...expiryRequest, usage: firstRequestUsage(current) },
    visibleTurnId: current.promptId,
    requestKey: carry(current).requestKey,
    previousInputSide: carry(previous).inputTokens,
  });
}

const cacheUsage: Turn['usage'] = {
  requests: 48,
  input: 50_000,
  cacheWrite1h: 0,
  cacheWrite5m: 0,
  cacheWrite30m: 6_000_000,
  cacheRead: 20_000,
  output: 12_000,
  thinking: 0,
};
const cacheTurn: Turn = turn({
  agent: 'codex',
  sessionId: 'arc-cache-run',
  sessionTitle: 'Inspect low cache reuse',
  promptId: 'cache-run',
  startedAt: start - 2 * 60 * 60_000,
  endedAt: start - 60 * 60_000,
  prompt: 'Find why this long Arc test run spent so much on input. Show cache writes and reads.',
  summary:
    'This run recorded repeated cache writes with little reuse. The cost detail shows how much went to cache writes.',
  model: 'gpt-6.2-sol',
  outputRate: { output: 12_000, milliseconds: 480_000 },
  provider: 'openai',
  effort: 'medium',
  usage: { ...cacheUsage, byContextBand: { short: { ...cacheUsage } } },
  usageParts: [
    {
      model: 'gpt-6.2-sol',
      provider: 'openai',
      contextWindow: 475_000,
      contextBand: 'short',
      inferenceClass: null,
      serviceTier: null,
      usage: cacheUsage,
    },
  ],
  contextTokens: 130_000,
  contextWindow: 475_000,
  toolUses: 7,
  toolCounts: { edits: 0, reads: 3, searches: 1, commands: 3, agents: 0, coordination: 0, web: 0, other: 0 },
});

export const README_SCENES = [
  'main',
  'review',
  'files',
  'comment',
  'comment-editor',
  'session-menu',
  'response-menu',
  'cost',
  'next-turn',
  'cache-expiry',
  'cache',
  'project-cost',
  'usage',
] as const;

// Derive the capture day in the capture timezone so host timezone changes leave it unchanged.
const CAPTURE_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: CAPTURE_ZONE }).format(CAPTURE_TIME);

function spendDate(daysBack: number): string {
  const date = new Date(`${CAPTURE_DAY}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysBack);
  return date.toISOString().slice(0, 10);
}

// Use noon of the capture day on the host calendar for Project cost windows.
const [captureYear, captureMonth, captureDate] = CAPTURE_DAY.split('-').map(Number);
const SPEND_NOW = new Date(captureYear, captureMonth - 1, captureDate, 12).getTime();

// Estimate the context band from average request input. Production indexing bands individual requests.
function spendBucket(
  agent: 'claude' | 'codex',
  daysBack: number,
  tokens: { input: number; cacheRead: number; output: number },
  requests: number,
) {
  const last = SPEND_NOW - (daysBack * 24 + 1) * 3_600_000;
  const provider = agent === 'codex' ? 'openai' : null;
  const model = agent === 'codex' ? 'gpt-6.3-astra' : 'claude-opus-5-6';
  const bucket: ProjectUsageBucket = {
    localDate: spendDate(daysBack),
    agent,
    provider,
    model,
    contextWindow: null,
    contextBand: contextBandForRequest(model, provider, Math.ceil((tokens.input + tokens.cacheRead) / requests)),
    billingClass: 'metered',
    inferenceClass: null,
    serviceTier: null,
    reportedCost: null,
    usage: { ...emptyUsage(), ...tokens, requests },
    requests,
  };
  return { last, bucket };
}

function spendFile(agent: 'claude' | 'codex', charges: ReturnType<typeof spendBucket>[]): SpendFileIndex {
  return {
    file: `C:/sample/${agent}/${agent}-sessions.jsonl`,
    workspace: ROOT,
    size: 1,
    mtimeMs: CAPTURE_TIME - 60_000,
    offset: 0,
    trailing: '',
    buckets: charges.map(({ bucket }) => bucket),
    rolling: {
      rows: charges.map(({ last, bucket }) => ({
        last,
        bucket: { ...bucket, localDate: new Date(last).toISOString().slice(0, 10) },
      })),
      uncertain: [],
    },
    parserKind: agent,
    indexedAt: CAPTURE_TIME - 60_000,
  };
}

// Day 0 covers at least the sample sessions, which all ran within 24 hours of the capture.
// In each period, the rounded Claude and Codex figures add up to the rounded total.
const README_PROJECT_SPEND = {
  ...prepareProjectSpendView(
    [
      spendFile('claude', [
        spendBucket('claude', 0, { input: 980_000, cacheRead: 98_000_000, output: 285_000 }, 228),
        spendBucket('claude', 3, { input: 900_000, cacheRead: 90_000_000, output: 260_000 }, 210),
        spendBucket('claude', 17, { input: 2_400_000, cacheRead: 240_000_000, output: 700_000 }, 600),
      ]),
      spendFile('codex', [
        spendBucket('codex', 0, { input: 900_000, cacheRead: 30_000_000, output: 160_000 }, 200),
        spendBucket('codex', 2, { input: 400_000, cacheRead: 13_000_000, output: 50_000 }, 90),
        spendBucket('codex', 12, { input: 1_000_000, cacheRead: 33_000_000, output: 120_000 }, 230),
      ]),
    ],
    publicProjectSpendPrice,
    { now: SPEND_NOW, name: 'Project cost' },
  ),
  calculating: false,
  indexingStatus: null,
};

// Each agent has a usage reading from one minute before capture. Claude Ultra and Codex Pro accounts report no 5-hour limit.
const README_USAGE: AgentUsage[] = [
  {
    agent: 'claude',
    plan: 'max',
    profileTier: 'default_claude_max_20x',
    spend: null,
    checkedAt: CAPTURE_TIME - 60_000,
    windows: [
      {
        window: 'weekly_all',
        group: 'weekly',
        scope: '',
        utilization: 0.21,
        resetsAtSeconds: CAPTURE_TIME / 1000 + 280_000,
        status: '',
        readAt: CAPTURE_TIME - 60_000,
      },
      {
        window: 'weekly_scoped',
        group: 'weekly',
        scope: 'Fable',
        utilization: 0.12,
        resetsAtSeconds: CAPTURE_TIME / 1000 + 280_000,
        status: '',
        readAt: CAPTURE_TIME - 60_000,
      },
    ],
  },
  {
    agent: 'codex',
    plan: 'pro',
    spend: null,
    checkedAt: CAPTURE_TIME - 60_000,
    windows: [
      {
        window: 'seven_day',
        group: 'weekly',
        scope: '',
        utilization: 0.18,
        resetsAtSeconds: CAPTURE_TIME / 1000 + 350_000,
        status: '',
        readAt: CAPTURE_TIME - 60_000,
      },
    ],
  },
];

const DEMO_SKILL_PATH = `${ROOT}/.claude/skills/review-changes/SKILL.md`;

const readStateAgents: Turn['agents'] = readStateTurn.agents.map((agent) =>
  agent.id === 'luna-tests'
    ? { ...agent, childSessionId: 'arc-luna-read-state-tests' }
    : agent.id === 'sol-implementation'
      ? { ...agent, status: 'running', startedAt: demoSolStartedAt, spendPartial: true, durationMs: null }
      : agent,
);

// The share of a usage total that some of its requests hold, at the total's average per request.
function usageShare(usage: UsageCounts, requests: number): TurnUsage {
  const share = requests / usage.requests!;
  return {
    requests,
    input: usage.input * share,
    cacheWrite1h: usage.cacheWrite1h * share,
    cacheWrite5m: usage.cacheWrite5m * share,
    cacheWrite30m: (usage.cacheWrite30m ?? 0) * share,
    cacheRead: usage.cacheRead * share,
    output: usage.output * share,
    thinking: usage.thinking * share,
  };
}

function usageLess(usage: UsageCounts, less: UsageCounts): TurnUsage {
  return {
    requests: usage.requests! - less.requests!,
    input: usage.input - less.input,
    cacheWrite1h: usage.cacheWrite1h - less.cacheWrite1h,
    cacheWrite5m: usage.cacheWrite5m - less.cacheWrite5m,
    cacheWrite30m: (usage.cacheWrite30m ?? 0) - (less.cacheWrite30m ?? 0),
    cacheRead: usage.cacheRead - less.cacheRead,
    output: usage.output - less.output,
    thinking: usage.thinking - less.thinking,
  };
}

// Tool results by kind, where each request read one kind. A kind in `fixed` holds the usage given
// for it, and the other kinds share the rest evenly by request. Requests that no kind counts read no tool result.
function demoTools(
  usage: UsageCounts,
  kinds: Record<string, number>,
  fixed: Record<string, TurnUsage> = {},
): UsageTools {
  const rest = Object.values(fixed).reduce<TurnUsage>((left, held) => usageLess(left, held), usage);
  const entries = [
    ...Object.entries(fixed).map(([kind, held]) => [kind, { requests: held.requests!, usage: held }] as const),
    ...Object.entries(kinds).map(
      ([kind, count]) => [kind, { requests: count, usage: usageShare(rest, count) }] as const,
    ),
  ];
  return { requests: entries.reduce((sum, [, held]) => sum + held.requests, 0), kinds: Object.fromEntries(entries) };
}

// One recorded usage part in the short context band.
function demoUsagePart(
  model: string,
  contextWindow: number,
  usage: TurnUsage,
  read: { tools?: UsageTools; waits?: UsageWaits },
): TurnUsagePart {
  return {
    model,
    provider: null,
    contextWindow,
    contextBand: 'short',
    inferenceClass: null,
    serviceTier: null,
    ...read,
    usage,
  };
}

const demoHistoryUsage: TurnUsage = {
  requests: 6,
  input: 120_000,
  cacheWrite1h: 0,
  cacheWrite5m: 24_000,
  cacheRead: 30_000,
  output: 3_000,
  thinking: 0,
};

// The Codex main agent reads 8 wait returns, and 3 of them time out.
const demoCodexWaits: UsageWaits = {
  requests: 8,
  timedOut: 3,
  tools: { wait_agent: 8 },
  usage: {
    requests: 8,
    input: 6_000,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    cacheRead: 1_000_000,
    output: 16_000,
    thinking: 0,
  },
};

const demoSketchUsage: TurnUsage = {
  ...emptyUsage(),
  requests: 8,
  input: 120_000,
  cacheRead: 400_000,
  output: 120_000,
};

// Each request of the Haiku test subagent stays under Haiku 5.5's 100,000-token long-context threshold.
const demoHaikuTestUsage: TurnUsage = {
  requests: 12,
  input: 48_000,
  cacheWrite1h: 0,
  cacheWrite5m: 0,
  cacheRead: 960_000,
  output: 84_000,
  thinking: 0,
};
demoHaikuTestUsage.byContextBand = { short: { ...demoHaikuTestUsage } };

const demoReadStateSummary = `Finished sessions stay unread when you switch views. Opening a result clears only its own unread mark.

\`\`\`diff
--- a/extension/src/webview/read-state.ts
+++ b/extension/src/webview/read-state.ts
@@ -41,3 +41,3 @@
 export function switchView(state: SessionState, view: View) {
-  return { ...state, view, unread: new Set() };
+  return { ...state, view };
 }
\`\`\`

Regression tests cover both behaviors.

<details><summary>Regression test coverage</summary>

The tests switch views with two unread sessions, then open one result and check that the other stays unread.
</details>`;

const demoReadStateEarlierReply = {
  text: 'The first regression test passes. Switching views keeps both unread marks until you open a result.',
  stepsBefore: 19,
  at: start + 9 * 60_000,
};

const demoCodexReadStateTurn: Turn = {
  ...readStateTurn,
  agents: readStateAgents.filter((agent) => agent.id !== 'background-review'),
  summary: demoReadStateSummary,
  answers: [demoReadStateEarlierReply, { text: demoReadStateSummary, stepsBefore: 22, at: readStateTurn.endedAt }],
  steps: [
    { ordinal: 16, name: 'rg', detail: 'read-state view-switching test', at: start + 3 * 60_000, status: 'done' },
    {
      ordinal: 17,
      name: 'npm test',
      detail: 'read-state test failed after switching views',
      at: start + 4 * 60_000,
      status: 'failed',
    },
    {
      ordinal: 18,
      name: 'Edit',
      detail: 'extension/src/webview/read-state.ts',
      at: start + 6 * 60_000,
      status: 'done',
    },
    { ordinal: 19, name: 'npm test', detail: 'read-state test passed', at: start + 8 * 60_000, status: 'done' },
    {
      ordinal: 20,
      name: 'Send message',
      detail: 'Review the read-state result',
      at: start + 11 * 60_000,
      status: 'done',
    },
    {
      ordinal: 21,
      name: 'Read',
      detail: 'extension/src/webview/read-state.test.ts',
      at: start + 12 * 60_000,
      status: 'done',
    },
    // Codex reads SKILL.md through a command. The fixture includes that command and its best-effort skill use.
    {
      ordinal: 22,
      name: 'exec_command',
      detail: `Get-Content ${DEMO_SKILL_PATH}`,
      at: start + 12.5 * 60_000,
      status: 'done',
    },
  ],
  skillUses: [
    skillUse({
      sourceId: 'demo-read-state-skill',
      name: 'review-changes',
      description: 'Review a change before it lands',
      path: DEMO_SKILL_PATH,
      at: start + 12.5 * 60_000,
      evidence: 'best-effort',
    }),
  ],
  skillUseCount: 1,
  toolUses: 22,
  toolCounts: { ...readStateTurn.toolCounts, commands: readStateTurn.toolCounts.commands + 1, agents: 2 },
  updates: [
    {
      sourceId: 'demo-read-state-start',
      stepsBefore: 16,
      kind: 'commentary',
      text: 'The view-switching test shows an unread result losing its mark. I will keep that mark with its session.',
      at: start + 3 * 60_000,
      status: 'done',
    },
    {
      sourceId: 'demo-read-state-recovery',
      stepsBefore: 19,
      kind: 'commentary',
      text: 'The test passes after the read-state change. I will check the result after switching views again.',
      at: start + 8 * 60_000,
      status: 'done',
    },
  ],
  stepCount: 22,
  stepKinds: [
    'edits',
    'edits',
    'reads',
    'reads',
    'reads',
    'reads',
    'reads',
    'reads',
    'reads',
    'searches',
    'searches',
    'commands',
    'commands',
    'agents',
    'agents',
    'searches',
    'commands',
    'edits',
    'commands',
    'coordination',
    'reads',
    'commands',
  ],
  failedOrdinals: [17],
  failures: [{ tool: 'npm test', message: 'The read-state test failed after switching views.' }],
};

const demoReadStateTurn: Turn = {
  ...demoCodexReadStateTurn,
  agent: 'claude',
  model: 'claude-opus-5-6',
  outputRate: { output: 6_000, milliseconds: 60_000 },
  outputRateBasis: 'request',
  contextWindow: 1_000_000,
  usageParts: [
    demoUsagePart('claude-opus-5-6', 1_000_000, readStateTurn.usage, {
      tools: demoTools(readStateTurn.usage, {
        'file read': 3,
        'test or build': 3,
        'subagent launch': 3,
        'file edit': 2,
      }),
    }),
  ],
  // The finished subagents' results are in context. The running implementation has not returned yet.
  subagentContext: {
    tokens: 3_000,
    partial: false,
    removed: false,
    agents: [
      { name: 'Check the view-switching test', tokens: 2_000 },
      { name: 'Find earlier unread fixes', tokens: 1_000 },
    ],
  },
  agents: [
    ...demoCodexReadStateTurn.agents.map((agent) => {
      const model = agent.id === 'luna-tests' ? 'claude-haiku-5-5' : 'claude-sonnet-5-6';
      const kinds: Record<string, number> =
        agent.id === 'luna-tests'
          ? { 'test or build': 4, 'file read': 3 }
          : { 'file edit': 6, 'file read': 6, 'test or build': 5 };
      return {
        ...agent,
        model,
        outputRate: {
          output: agent.id === 'luna-tests' ? 2_800 : 8_400,
          milliseconds: agent.id === 'luna-tests' ? 40_000 : 120_000,
        },
        outputRateModel: model,
        effort: 'high',
        ...(agent.id === 'luna-tests'
          ? { tokens: demoHaikuTestUsage.input + demoHaikuTestUsage.cacheRead + demoHaikuTestUsage.output }
          : {}),
        spend: agent.spend.map((part) => {
          const usage = agent.id === 'luna-tests' ? demoHaikuTestUsage : part.usage;
          return {
            ...part,
            model,
            usage,
            usageParts: [demoUsagePart(model, 200_000, usage, { tools: demoTools(usage, kinds) })],
          };
        }),
      };
    }),
    subagent({
      id: 'unread-history',
      description: 'Find earlier unread fixes',
      model: 'claude-opus-5-6',
      outputRate: { output: 3_000, milliseconds: 30_000 },
      outputRateModel: 'claude-opus-5-6',
      effort: 'medium',
      spend: [
        {
          model: 'claude-opus-5-6',
          usage: demoHistoryUsage,
          usageParts: [
            demoUsagePart('claude-opus-5-6', 1_000_000, demoHistoryUsage, {
              tools: demoTools(demoHistoryUsage, { search: 3, git: 2 }),
            }),
          ],
        },
      ],
      startedAt: start + 5 * 60_000,
      durationMs: 7 * 60_000,
      tokens: 177_000,
      toolUses: 5,
      artifacts: { files: [], commits: [], complete: true, revision: 'unread-history' },
    }),
  ],
  steps: [
    ...demoCodexReadStateTurn.steps.map((step) => ({
      ...(step.ordinal === 22
        ? { ...step, name: 'Skill', detail: 'review-changes' }
        : step.ordinal === 16
          ? { ...step, name: 'Read', detail: 'extension/src/webview/read-state.test.ts' }
          : step),
      ordinal: step.ordinal >= 18 ? step.ordinal + 1 : step.ordinal,
    })),
    { ordinal: 18, name: 'Agent', detail: 'Find earlier unread fixes', at: start + 4.5 * 60_000, status: 'done' },
    {
      ordinal: 24,
      name: 'Bash',
      detail: 'codex exec --json --model gpt-6.2-sol -c model_reasoning_effort=high "Review the read-state change"',
      at: start + 12.6 * 60_000,
      status: 'done',
    },
  ].sort((a, b) => a.ordinal - b.ordinal) as Turn['steps'],
  skillUses: demoCodexReadStateTurn.skillUses.map((use) =>
    skillUse({ sourceId: use.sourceId, name: use.name, description: use.description, path: use.path, at: use.at }),
  ),
  answers: [
    { ...demoReadStateEarlierReply, stepsBefore: 20 },
    { text: demoReadStateSummary, stepsBefore: 24, at: readStateTurn.endedAt },
  ],
  updates: demoCodexReadStateTurn.updates.map((update) => ({
    ...update,
    stepsBefore: update.stepsBefore >= 18 ? update.stepsBefore + 1 : update.stepsBefore,
  })),
  stepCount: 24,
  stepKinds: [
    ...demoCodexReadStateTurn.stepKinds
      .map((kind, index) => (index === 21 ? SKILL_STEP_KIND : kind === 'searches' ? 'reads' : kind))
      .flatMap((kind, index) => (index === 16 ? [kind, 'agents'] : [kind])),
    'commands',
  ],
  toolUses: 24,
  toolCounts: {
    ...demoCodexReadStateTurn.toolCounts,
    reads: demoCodexReadStateTurn.toolCounts.reads + demoCodexReadStateTurn.toolCounts.searches,
    searches: 0,
    agents: demoCodexReadStateTurn.toolCounts.agents + 1,
    other: 0,
  },
};

const demoTestAgent = demoReadStateTurn.agents.find((agent) => agent.id === 'luna-tests')!;
const demoTestEndedAt = demoTestAgent.commits![0].at;

export const DEMO_TURNS: Record<string, Turn[]> = {
  '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91': [
    demoReadStateTurn,
    turn({
      agent: 'codex',
      sessionId: '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
      sessionTitle: readStateTurn.sessionTitle,
      promptId: 'inspect-unread-reproduction',
      outputRate: { output: 900, milliseconds: 36_000 },
      startedAt: start - 35 * 60_000,
      endedAt: start - 28 * 60_000,
      prompt: 'Reproduce the unread mark disappearing after switching views.',
      summary: `Switching views removes the unread mark before the result opens. Here is the bug report:

\`\`\`markdown
## Unread mark disappears after switching views

1. Finish two sessions and open neither result.
2. Switch to another view, then switch back.

- Expected: both sessions keep their unread marks.
- Actual: \`switchView\` resets \`unread\` to an empty set.

See [the read-state test](extension/src/webview/read-state.test.ts).
\`\`\``,
      model: 'gpt-6.3-astra',
      effort: 'high',
      contextTokens: 30_000,
      contextWindow: 258_400,
      contextRequest: {
        at: start - 28 * 60_000,
        lifetime: cacheLifetimeFor('gpt-6.3-astra', null),
        inferenceClass: null,
        serviceTier: null,
        readBack: false,
        outputTokens: 900,
      },
      usage: { ...emptyUsage(), requests: 1, input: 30_000, output: 900 },
    }),
    turn({
      agent: 'codex',
      sessionId: '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91',
      sessionTitle: readStateTurn.sessionTitle,
      promptId: 'map-unread-behavior',
      outputRate: { output: 700, milliseconds: 28_000 },
      startedAt: start - 65 * 60_000,
      endedAt: start - 58 * 60_000,
      prompt: 'Map how opening a result changes its session unread state.',
      summary: `Read marks belong to each response. The session stays unread while another response remains unread.

\`\`\`ts
// A session is unread while any of its responses is unread.
export function isUnread(session: Session, unread: ReadonlySet<string>) {
  return session.responses.some((response) => unread.has(response.id));
}
\`\`\``,
      model: 'gpt-6.3-astra',
      effort: 'high',
      contextTokens: 18_000,
      contextWindow: 258_400,
      contextRequest: {
        at: start - 58 * 60_000,
        lifetime: cacheLifetimeFor('gpt-6.3-astra', null),
        inferenceClass: null,
        serviceTier: null,
        readBack: false,
        outputTokens: 700,
      },
      usage: { ...emptyUsage(), requests: 1, input: 18_000, output: 700 },
    }),
  ],
  'arc-cache-run': [
    turn({
      agent: 'codex',
      sessionId: 'arc-cache-run',
      sessionTitle: cacheTurn.sessionTitle,
      promptId: 'cache-follow-up',
      startedAt: CAPTURE_TIME - 3 * 60_000,
      endedAt: CAPTURE_TIME,
      finished: false,
      model: 'gpt-6.2-sol',
      effort: 'high',
      prompt: 'Check the repeated cache writes against the current model.',
      summary: 'The recorded run has repeated cache writes with little reuse. Checking the current request settings.',
      contextTokens: 240_000,
      contextWindow: 475_000,
      toolUses: 1,
      toolCounts: { ...turn().toolCounts, commands: 1 },
      steps: [
        {
          ordinal: 1,
          name: 'npm test',
          detail: 'Checking cache accounting',
          at: CAPTURE_TIME - 60_000,
          status: 'running',
        },
      ],
      stepCount: 1,
      stepKinds: ['commands'],
    }),
    cacheTurn,
  ],
  'arc-luna-read-state-tests': [
    turn({
      agent: 'claude',
      sessionId: 'arc-luna-read-state-tests',
      sessionTitle: 'Check the view-switching test',
      promptId: 'subagent-read-state-test-turn',
      outputRate: demoTestAgent.outputRate,
      outputRateBasis: 'request',
      startedAt: demoTestEndedAt - demoTestAgent.durationMs!,
      endedAt: demoTestEndedAt,
      prompt: 'Check the view-switching regression test in the read-state worktree.',
      summary:
        'The test checks that switching views preserves unread results. Opening a result clears only its own mark.',
      model: demoTestAgent.model,
      effort: 'high',
      contextTokens: 18_000,
      contextWindow: 200_000,
      usage: demoTestAgent.spend[0].usage,
      usageParts: demoTestAgent.spend[0].usageParts,
      toolUses: demoTestAgent.toolUses ?? 0,
      toolCounts: counts({ commands: 4, reads: 3 }),
      files: [file('extension/src/webview/read-state.test.ts', 44, 6)],
      commits: demoTestAgent.commits,
    }),
  ],
  'arc-sol-read-state': [
    turn({
      agent: 'claude',
      sessionId: 'arc-sol-read-state',
      sessionTitle: 'Preserve unread state',
      promptId: 'subagent-read-state-turn',
      outputRate: demoReadStateTurn.agents[0].outputRate,
      outputRateBasis: 'request',
      startedAt: demoSolStartedAt,
      endedAt: CAPTURE_TIME,
      finished: false,
      prompt: 'Preserve the unread mark when the reader changes views.',
      summary: 'The unread mark stays with the session until the reader opens its result.',
      model: 'claude-sonnet-5-6',
      effort: 'high',
      contextTokens: 22_000,
      contextWindow: 200_000,
      usage: demoReadStateTurn.agents[0].spend[0].usage,
      usageParts: demoReadStateTurn.agents[0].spend[0].usageParts,
      toolUses: demoReadStateTurn.agents[0].toolUses ?? 0,
      toolCounts: counts({ edits: 6, reads: 7, commands: 5 }),
      files: readStateTurn.agents[0].artifacts!.files.map((item) => ({ ...item, edits: [] })),
      commits: readStateTurn.agents[0].commits,
    }),
  ],
  '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12': [
    turn({
      agent: 'claude',
      sessionId: '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12',
      sessionTitle: 'Count delegated work once',
      promptId: 'delegated-cost-turn',
      outputRate: { output: 2_300, milliseconds: 23_000 },
      outputRateBasis: 'request',
      startedAt: expiryTurn.startedAt,
      endedAt: CAPTURE_TIME - 4 * 60_000,
      prompt: 'Show main-agent and subagent costs separately. Check file navigation after restoring a session tab.',
      summary: `The session cost separates main-agent usage from delegated usage.\n\n${changesTurn.summary}`,
      model: 'claude-opus-5-6',
      effort: 'high',
      contextTokens: 162_000,
      contextWindow: 1_000_000,
      contextRequest: {
        at: CAPTURE_TIME - 4 * 60_000,
        lifetime: '1h',
        inferenceClass: null,
        serviceTier: null,
        readBack: true,
        outputTokens: 2_300,
      },
      usage: expiryUsage,
      finished: true,
      // Remove these subagent links so only the unread-results session opens Preserve unread state.
      agents: [
        ...readStateTurn.agents
          .filter((agent) => agent.id !== 'background-review')
          .map((agent) => {
            const unlinked = { ...agent };
            delete unlinked.childSessionId;
            return unlinked;
          }),
        // Its requests write most of their input to the cache and read little of it back.
        subagent({
          id: 'restored-tab-check',
          description: 'Check file actions in restored tabs',
          model: 'claude-sonnet-5-6',
          outputRate: { output: 4_000, milliseconds: 80_000 },
          outputRateModel: 'claude-sonnet-5-6',
          effort: 'high',
          spend: [
            {
              model: 'claude-sonnet-5-6',
              contextWindow: 200_000,
              usage: {
                requests: 24,
                input: 30_000,
                cacheWrite1h: 0,
                cacheWrite5m: 3_000_000,
                cacheRead: 300_000,
                output: 40_000,
                thinking: 0,
              },
            },
          ],
          durationMs: 210_000,
          tokens: 3_370_000,
          toolUses: 23,
          artifacts: { files: [], commits: [], complete: true, revision: 'restored-tab-check' },
        }),
      ],
      files: [file('extension/src/turncard.ts', 28, 6)],
    }),
    ...[
      ...expiryHistory.slice(1),
      {
        ...expiryHistory[3],
        promptId: 'list-restored-file-actions',
        startedAt: expiryHistory[3].startedAt - 83 * 60_000,
        endedAt: expiryHistory[3].endedAt - 83 * 60_000,
        prompt: 'List the file actions a restored session tab offers.',
        summary: 'A restored session tab offers the file names and the full diff action.',
        openingResponseId: 'demo-list-restored-file-actions',
        contextRequest: { ...expiryHistory[3].contextRequest!, at: expiryHistory[3].contextRequest!.at - 83 * 60_000 },
      },
    ].map((item) => ({
      ...item,
      sessionId: '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12',
      sessionTitle: 'Count delegated work once',
    })),
  ],
  'arc-demo-sketch': [
    turn({
      agent: 'codex',
      sessionId: 'arc-demo-sketch',
      sessionTitle: 'Review unread result changes',
      promptId: 'unread-code-review',
      outputRate: { output: 1_000, milliseconds: 40_000 },
      startedAt: start + 12.6 * 60_000,
      endedAt: start + 13.5 * 60_000,
      prompt:
        'Review the read-state changes and regression tests. Report any correctness issue without changing files.',
      summary:
        'The changes preserve unread marks across view switches. The regression tests cover both sessions and keep opening one result separate from the other.\n\nNo correctness issue found.',
      model: 'gpt-6.2-sol',
      effort: 'high',
      contextTokens: 16_000,
      contextWindow: 475_000,
      usage: demoSketchUsage,
      usageParts: [
        demoUsagePart('gpt-6.2-sol', 475_000, demoSketchUsage, {
          tools: demoTools(demoSketchUsage, { 'file read': 5, search: 2 }),
        }),
      ],
      toolUses: 7,
      toolCounts: counts({ reads: 5, searches: 2 }),
    }),
  ],
  '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60': [
    turn({
      agent: 'claude',
      sessionId: '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60',
      sessionTitle: 'Review the web demo',
      promptId: 'demo-dispatch-prompt',
      outputRate: { output: 2_500, milliseconds: 25_000 },
      outputRateBasis: 'request',
      startedAt: start - 18 * 60_000,
      endedAt: start - 4 * 60_000,
      prompt: 'Ask Codex to review the web demo. Report any behavior that needs a follow-up.',
      summary:
        'Codex found one read-state issue. Marking a response unread leaves its session outside the Unread filter.\n\nRead [Check the demo read state](arc-session:arc-demo-review) for the finding. A fresh session can check that small follow-up.',
      model: 'claude-opus-5-6',
      effort: 'high',
      usage: { ...emptyUsage(), requests: 4, input: 8_000, cacheWrite5m: 20_000, cacheRead: 64_000, output: 2_500 },
      contextTokens: 36_000,
      contextWindow: 1_000_000,
      toolUses: 3,
      toolCounts: { ...turn().toolCounts, reads: 2, commands: 1 },
      steps: [
        { ordinal: 1, name: 'Read', detail: 'extension/scripts/web-demo.ts', at: start - 17 * 60_000, status: 'done' },
        {
          ordinal: 2,
          name: 'Bash',
          detail: 'codex exec --model gpt-6.2-sol -c model_reasoning_effort=xhigh "Review the web demo"',
          at: start - 16 * 60_000,
          status: 'done',
        },
        { ordinal: 3, name: 'Read', detail: `${ROOT}/demo-review.txt`, at: start - 5 * 60_000, status: 'done' },
      ],
      stepCount: 3,
      stepKinds: ['reads', 'commands', 'reads'],
    }),
  ],
  'arc-demo-review': [
    turn({
      agent: 'codex',
      sessionId: 'arc-demo-review',
      sessionTitle: 'Check the demo read state',
      promptId: 'demo-review-prompt',
      outputRate: { output: 4_000, milliseconds: 160_000 },
      startedAt: start - 16 * 60_000,
      endedAt: start - 5 * 60_000,
      prompt: 'Review the web demo without changing files. Check response read marks and the Unread filter.',
      summary:
        'Marking a response unread does not return its session to the Unread filter.\n\nOpen a response, mark it unread, then select Unread. Its session stays outside the filtered list. Check that both read states change together.',
      model: 'gpt-6.2-sol',
      effort: 'xhigh',
      usage: { ...emptyUsage(), requests: 7, input: 6_000, cacheRead: 90_000, output: 4_000 },
      contextTokens: 28_000,
      contextWindow: 475_000,
      toolUses: 5,
      toolCounts: counts({ reads: 2, commands: 3 }),
      agents: [
        subagent({
          id: 'arc-claude-review-read-state',
          invocationId: 'claude-command:review-read-state-test',
          description: 'Review the read-state test',
          agentType: 'claude-cli',
          model: null,
          requested: { model: 'claude-haiku-5-5', effort: 'low' },
          spend: [
            {
              model: 'claude-haiku-5-5',
              contextWindow: 1_000_000,
              usage: { ...emptyUsage(), requests: 1, input: 40_000, output: 2_000 },
              recordedCost: 0.005,
              costBasis: 'list',
            },
          ],
          durationMs: null,
          toolUses: null,
          status: 'done',
        }),
      ],
      steps: [
        {
          ordinal: 1,
          name: 'Read',
          detail: 'extension/scripts/web-demo-adapter.js',
          at: start - 15 * 60_000,
          status: 'done',
        },
        {
          ordinal: 2,
          name: 'Read',
          detail: 'extension/src/web-demo.browser.test.ts',
          at: start - 13 * 60_000,
          status: 'done',
        },
        {
          ordinal: 3,
          name: 'exec',
          detail: 'git ls-remote origin HEAD',
          rejected: 'caught',
          rejectionReason: 'Network access is disabled for this session.',
          at: start - 12 * 60_000,
          status: 'failed',
        },
        {
          ordinal: 4,
          name: 'exec_command',
          detail: 'node extension/test.mjs browser src/web-demo.browser.test.ts',
          at: start - 10 * 60_000,
          status: 'done',
        },
        {
          ordinal: 5,
          name: 'exec',
          detail:
            'claude -p --name "Review the read-state test" --model claude-haiku-5-5 --effort low --output-format json "Review the read-state test without editing files."',
          at: start - 7 * 60_000,
          status: 'done',
        },
      ],
      stepCount: 5,
      stepKinds: ['reads', 'reads', 'commands', 'commands', 'commands'],
      failedOrdinals: [3],
    }),
  ],
  'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43': [
    turn({
      agent: 'claude',
      sessionId: 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43',
      sessionTitle: 'Check unread marks in fresh context',
      promptId: 'demo-continuation-prompt',
      outputRate: { output: 1_500, milliseconds: 15_000 },
      outputRateBasis: 'request',
      startedAt: start + 2 * 60_000,
      endedAt: start + 10 * 60_000,
      prompt:
        'Check the demo review finding in fresh context. Focus on marking a response unread and the Unread filter.',
      summary: `The follow-up needs the response read marks and session unread state to change together.

Check opening a response, marking it unread, and switching sessions before selecting Unread. Then run the demo test:

\`\`\`bash
cd extension
# Keep the screenshots for the review.
ARC_DEMO_SHOTS="$HOME/demo-shots" node test.mjs browser src/web-demo.browser.test.ts
\`\`\``,
      model: 'claude-opus-5-6',
      effort: 'high',
      usage: { ...emptyUsage(), requests: 2, input: 4_000, cacheWrite1h: 9_000, cacheRead: 9_000, output: 1_500 },
      contextTokens: 15_000,
      contextWindow: 1_000_000,
      toolUses: 1,
      toolCounts: { ...turn().toolCounts, reads: 1 },
      steps: [
        {
          ordinal: 1,
          name: 'Read',
          detail: 'extension/scripts/web-demo-adapter.js',
          at: start + 3 * 60_000,
          status: 'done',
        },
      ],
      stepCount: 1,
      stepKinds: ['reads'],
    }),
  ],
};

DEMO_TURNS['arc-codex-read-state'] = DEMO_TURNS['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'].map((item, index) => {
  const source = index === 0 ? demoCodexReadStateTurn : item;
  return {
    ...source,
    sessionId: 'arc-codex-read-state',
    sessionTitle: 'Review unread results with Codex',
    promptId: `codex-${source.promptId}`,
    // Only the Codex session reads wait returns. Its subagents record no tool results.
    ...(index === 0
      ? {
          usageParts: [
            demoUsagePart('gpt-6.3-astra', 258_400, source.usage, {
              tools: demoTools(source.usage, { 'test or build': 2, 'file edit': 1 }, { wait: demoCodexWaits.usage }),
              waits: demoCodexWaits,
            }),
          ],
        }
      : {}),
    agents: source.agents.map((agent) => {
      const unlinked = { ...agent };
      delete unlinked.childSessionId;
      return {
        ...unlinked,
        status: 'done' as const,
        spendPartial: false,
        durationMs: agent.id === 'sol-implementation' ? 192_000 : agent.durationMs,
      };
    }),
  };
});
DEMO_TURNS['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'] = DEMO_TURNS['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'].map(
  (item, index) =>
    index === 0
      ? item
      : {
          ...item,
          agent: 'claude',
          model: 'claude-opus-5-6',
          outputRate: { output: item.usage.output, milliseconds: item.usage.output * 10 },
          outputRateBasis: 'request',
          contextWindow: 1_000_000,
          startedAt: item.startedAt - (index === 2 ? 60 * 60_000 : 0),
          endedAt: item.endedAt - (index === 2 ? 60 * 60_000 : 0),
          contextRequest: {
            ...item.contextRequest!,
            at: item.contextRequest!.at - (index === 2 ? 60 * 60_000 : 0),
            lifetime: '1h' as const,
          },
          contextTokens: index === 2 ? 160_000 : 180_000,
          usage: { ...item.usage, input: 0, cacheWrite1h: index === 2 ? 160_000 : 180_000 },
        },
);

for (const [id, turns] of Object.entries(DEMO_TURNS)) {
  for (const item of turns) {
    if (item.agent === 'codex' && !item.usage.byContextBand) {
      const banded = emptyUsage();
      addUsage(banded, item.usage, 'short');
      item.usage = banded;
    }
    item.contextRequest ??= {
      at: item.endedAt,
      lifetime: null,
      inferenceClass: null,
      serviceTier: null,
      readBack: item.usage.cacheRead > 0,
      outputTokens: item.usage.output,
    };
  }
  if (
    id === 'arc-demo-sketch' ||
    id === 'arc-cache-run' ||
    id === '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12' ||
    id === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91' ||
    id === 'arc-codex-read-state' ||
    id === 'arc-sol-read-state' ||
    id === 'arc-luna-read-state-tests'
  )
    continue;
  const age =
    id === 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43'
      ? 46 * 60_000
      : id === '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60' || id === 'arc-demo-review'
        ? 120 * 60_000
        : 2 * 24 * 60 * 60_000;
  DEMO_TURNS[id] = turns.map((item) => ({
    ...item,
    startedAt: item.startedAt - age,
    endedAt: item.endedAt - age,
    contextRequest: item.contextRequest ? { ...item.contextRequest, at: item.contextRequest.at - age } : undefined,
    ...(id === 'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43'
      ? {
          contextRequest: {
            at: item.endedAt - age,
            lifetime: '1h' as const,
            inferenceClass: null,
            serviceTier: null,
            readBack: true,
            outputTokens: 1_500,
          },
        }
      : {}),
    steps: item.steps.map((step) => ({ ...step, at: step.at - age })),
    updates: item.updates.map((update) => ({ ...update, at: update.at - age })),
    commits: item.commits.map((commit) => ({ ...commit, at: commit.at - age })),
    agents: item.agents.map((agent) => ({
      ...agent,
      commits: agent.commits?.map((commit) => ({ ...commit, at: commit.at - age })),
    })),
  }));
}

export const DEMO_COMPACTIONS: Record<string, Compaction[]> = {};
const compactedTurn = DEMO_TURNS['c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43'][0];
const compactionSummary =
  'Keep response read marks and session unread state together. Check opening a response, marking it unread, and switching sessions.';
DEMO_COMPACTIONS['c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43'] = [
  {
    sessionId: compactedTurn.sessionId,
    at: compactedTurn.endedAt + 15_000,
    durationMs: 15_000,
    trigger: 'manual',
    model: compactedTurn.model,
    contextWindow: compactedTurn.contextWindow,
    contextBefore: compactedTurn.contextTokens,
    contextAfter: 3_000,
    retainedContext: { tokens: 3_000, window: compactedTurn.contextWindow },
    droppedTokens: compactedTurn.contextTokens - 3_000,
    summary: compactionSummary,
    summaryChars: compactionSummary.length,
    previousRequest: {
      tokens: compactedTurn.contextTokens,
      cacheRead: 9_000,
      cacheWrite: 6_000,
      at: compactedTurn.contextRequest!.at,
      lifetime: '1h',
    },
  },
];

export const DEMO_DEFAULT_EXPIRY = emptyCacheExpiryFacts();
const demoCodexExpiry = emptyCacheExpiryFacts();
const demoDelegatedExpiry = emptyCacheExpiryFacts();
// The history search resumes six minutes after a request with a five-minute cache lifetime.
const historyRequest = usageShare(demoHistoryUsage, 1);
const historyCarry: CacheExpiryCarry = {
  requestKey: 'history-before-pause',
  visibleTurnId: null,
  timestamp: start + 5.5 * 60_000,
  lifetime: '5m',
  model: 'claude-opus-5-6',
  provider: null,
  serviceTier: null,
  inferenceClass: null,
  compactionsBefore: 0,
  inputTokens: 29_000,
  incomplete: false,
  effort: 'medium',
};
const historyReturn = { ...historyCarry, requestKey: 'history-after-pause', timestamp: start + 11.5 * 60_000 };
const historyVerdict = classifyCacheExpiry(historyCarry, historyReturn, historyRequest, true);
if (historyVerdict.kind !== 'return') throw new Error('The demo history request must cross its cache lifetime');
const historyBucket: ProjectUsageBucket = {
  ...spendBucket('claude', 0, historyRequest, 1).bucket,
  contextWindow: 1_000_000,
  usage: historyRequest,
};
const historyFacts = emptyCacheExpiryFacts();
historyFacts.counts[historyVerdict.lifetime] = 1;
historyFacts.longestGapMs = historyVerdict.gapMs;
historyFacts.returns.push({
  ...historyVerdict,
  timestamp: historyReturn.timestamp,
  request: historyBucket,
  visibleTurnId: null,
  requestKey: historyReturn.requestKey,
  previousInputSide: historyCarry.inputTokens,
});
DEMO_DEFAULT_EXPIRY.childSources = [
  {
    source: `${ROOT}/subagents/agent-unread-history.jsonl`,
    childId: 'unread-history',
    revision: spendFile('claude', [{ last: historyReturn.timestamp, bucket: historyBucket }]),
    facts: historyFacts,
    endedAt: start + 12 * 60_000,
    outcome: null,
  },
];
// Request identities let the production warning match the opening response.
for (const turns of Object.values(DEMO_TURNS)) {
  for (const item of turns) {
    if (item.agent === 'claude') item.openingResponseId = `demo-${item.promptId}`;
  }
}
// Single-request turns supply complete adjacent request evidence.
for (const [sessionId, facts] of [
  ['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', DEMO_DEFAULT_EXPIRY],
  ['arc-codex-read-state', demoCodexExpiry],
  ['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12', demoDelegatedExpiry],
] as const) {
  const defaultHistory = DEMO_TURNS[sessionId].filter((item) => item.usage.requests === 1).reverse();
  for (let index = 1; index < defaultHistory.length; index++) {
    const carry = (item: Turn): CacheExpiryCarry => ({
      requestKey: item.agent === 'claude' ? `claude:${item.openingResponseId}` : item.promptId,
      visibleTurnId: item.agent === 'codex' ? `codex-turn:${item.promptId}` : item.promptId,
      timestamp: item.contextRequest!.at,
      lifetime: item.contextRequest!.lifetime,
      model: item.model,
      provider: item.provider ?? null,
      serviceTier: item.contextRequest!.serviceTier,
      inferenceClass: item.contextRequest!.inferenceClass,
      compactionsBefore: 0,
      inputTokens: item.contextTokens,
      incomplete: false,
      effort: item.effort,
    });
    const previous = defaultHistory[index - 1];
    const current = defaultHistory[index];
    const verdict = classifyCacheExpiry(carry(previous), carry(current), current.usage);
    if (verdict.kind !== 'return') continue;
    facts.counts[verdict.lifetime]++;
    facts.longestGapMs = Math.max(facts.longestGapMs ?? 0, verdict.gapMs);
    facts.returns.push({
      lifetime: verdict.lifetime,
      gapMs: verdict.gapMs,
      visibleTurnId: carry(current).visibleTurnId!,
      requestKey: carry(current).requestKey,
      previousInputSide: carry(previous).inputTokens,
      request: {
        localDate: '2026-09-15',
        agent: current.agent,
        provider: current.provider ?? null,
        model: current.model,
        contextWindow: current.contextWindow,
        contextBand: contextBandForRequest(current.model, current.provider ?? null, current.contextTokens),
        billingClass: 'metered',
        inferenceClass: null,
        serviceTier: null,
        reportedCost: null,
        usage: current.usage,
        requests: 1,
      },
    });
  }
}

const demoExpirySummary = combineCacheExpirySummaries(
  [DEMO_DEFAULT_EXPIRY, ...DEMO_DEFAULT_EXPIRY.childSources.map((child) => child.facts)].map((facts) => ({
    ...facts,
    longestGap: facts.longestGapMs,
  })),
);
Object.assign(DEMO_DEFAULT_EXPIRY, {
  counts: demoExpirySummary.counts,
  longestGapMs: demoExpirySummary.longestGap,
  excluded: demoExpirySummary.excluded,
  unavailable: demoExpirySummary.unavailable,
});

export const DEMO_PINNED_SETUPS: PinnedSetup[] = [
  { id: 'claude-opus-high', agent: 'claude', model: 'claude-opus-5-6', effort: 'high', permissionMode: 'auto' },
  { id: 'codex-sol-high', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', permissionMode: 'never' },
];

// Complete invented sources and unfinished sources share the production cost projection.
export function demoSessionCostParts(root: string): SessionCostUsage[] {
  const parts: SessionCostUsage[] = [];
  const visited = new Set<string>();
  const visit = (id: string, delegated: boolean, incomplete = false) => {
    if (visited.has(id)) return;
    visited.add(id);
    for (const item of DEMO_TURNS[id]) {
      const main = item.usageParts?.length
        ? item.usageParts
        : [
            {
              model: item.model,
              provider: item.provider ?? null,
              contextWindow: item.contextWindow,
              usage: item.usage,
            },
          ];
      parts.push(
        ...main.map((part) => ({
          ...part,
          agent: item.agent,
          role: delegated ? ('delegated' as const) : ('main' as const),
          scopeId: id,
          incomplete: incomplete || !item.finished || ('incomplete' in part && part.incomplete),
        })),
      );
      for (const agent of item.agents) {
        if (agent.childSessionId && demoParentEdges.get(agent.childSessionId)?.parent === id) continue;
        // A spend part with usage parts carries their tool results.
        parts.push(
          ...agent.spend.flatMap((part) =>
            (part.usageParts?.length ? part.usageParts : [part]).map((held) => ({
              ...held,
              agent: item.agent,
              role: 'delegated' as const,
              scopeId: agent.id ?? undefined,
              provider: held.provider ?? null,
              contextWindow: held.contextWindow ?? item.contextWindow,
              incomplete: incomplete || agent.spendPartial || !agent.spendFound,
            })),
          ),
        );
      }
    }
    parts.push(
      ...(DEMO_COMPACTIONS[id] ?? []).map((item) => ({
        agent: DEMO_TURNS[id][0].agent,
        role: delegated ? ('delegated' as const) : ('main' as const),
        scopeId: id,
        model: item.model,
        provider: item.provider ?? null,
        contextWindow: item.contextWindow ?? null,
        compactionEstimate: true as const,
        incomplete,
        usage: compactionEstimate(item)!.usage,
      })),
    );
    for (const [child, edge] of demoParentEdges) {
      if (edge.parent !== id) continue;
      const partial = DEMO_TURNS[id].some((item) =>
        item.agents.some((agent) => agent.childSessionId === child && (agent.spendPartial || !agent.spendFound)),
      );
      visit(child, true, incomplete || partial);
    }
  };
  visit(root, false);
  return parts;
}

// Display names from the demo model catalog, built the way the panel host builds them.
export const DEMO_MODEL_LABELS = modelLabels([DEMO_MODELS.claude, DEMO_MODELS.codex]);

export function demoSessionOverheads(id: string) {
  return {
    labels: DEMO_MODEL_LABELS,
    compactionCount: DEMO_COMPACTIONS[id]?.length ?? 0,
    expiry:
      id === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'
        ? DEMO_DEFAULT_EXPIRY
        : id === 'arc-codex-read-state'
          ? demoCodexExpiry
          : id === '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12'
            ? demoDelegatedExpiry
            : null,
  };
}

export function demoContextSample(sessionId: string) {
  const item = DEMO_TURNS[sessionId][0];
  const newest = DEMO_COMPACTIONS[sessionId]?.find((compaction) => compaction.at > item.endedAt);
  return {
    agent: item.agent,
    model: item.model,
    contextTokens: newest?.contextAfter ?? item.contextTokens,
    contextWindow: item.contextWindow,
    autoCompact: item.agent === 'codex' ? DEMO_DEFAULTS.codex.base?.autoCompact : undefined,
  };
}

export const DEMO_SESSION_IDS = Object.keys(DEMO_TURNS).filter((id) => id !== 'arc-codex-read-state');
DEMO_SESSION_IDS.splice(1, 0, 'arc-codex-read-state');

// Map linked unread-results subagent session IDs to their parent edges.
export const demoParentEdges = new Map<string, SessionParentEdge>(
  demoReadStateTurn.agents.flatMap((agent) =>
    agent.childSessionId
      ? [[agent.childSessionId, { parent: readStateTurn.sessionId, relation: 'subagent' } as const]]
      : [],
  ),
);
demoParentEdges.set('arc-demo-sketch', { parent: '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', relation: 'dispatched' });
demoParentEdges.set('arc-demo-review', { parent: '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60', relation: 'dispatched' });

export const demoReaderParents: Readonly<Record<string, string>> = {
  'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43': '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60',
};

// Initial demo session labels. The adapter edits a page-local copy and rebuilds session list label fields from it.
export const DEMO_LABELS: Readonly<Record<string, readonly string[]>> = {
  '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91': ['review', 'navigation'],
  'arc-codex-read-state': ['navigation'],
  'arc-cache-run': ['cost'],
  'arc-luna-read-state-tests': [],
  'arc-sol-read-state': [],
  '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12': ['cost'],
  'arc-demo-sketch': [],
  '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60': ['demo'],
  'arc-demo-review': [],
  'c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43': ['demo'],
};

export function demoPayload(sessionId: string): Record<string, unknown> {
  const selected = DEMO_TURNS[sessionId] ? sessionId : '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91';
  const childExpiry = new ChildCacheExpiryAttribution().read(
    DEMO_TURNS[selected],
    { [selected]: demoSessionOverheads(selected).expiry ?? emptyCacheExpiryFacts() },
    CAPTURE_TIME,
  );
  const base = readmePayload('main');
  const rows = Object.entries(DEMO_TURNS).map(([id, turns]) => {
    const item = turns[0];
    const at = item.endedAt;
    return {
      id,
      label: item.sessionTitle!,
      agent: item.agent === 'codex' ? 'Codex' : 'Claude',
      agentKey: item.agent,
      agentRun: demoParentEdges.has(id),
      at,
      relative: formatRelative(at, CAPTURE_TIME),
      when: new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: CAPTURE_ZONE }),
      persisted: true,
    };
  });
  const stats = Object.fromEntries(
    rows.map((row) => {
      const parts = demoSessionCostParts(row.id);
      const overheads = demoSessionOverheads(row.id);
      return [
        row.id,
        [
          ...sessionStats(DEMO_TURNS[row.id], DEMO_COMPACTIONS[row.id] ?? []).filter((chip) => chip.metric !== 'cost'),
          ...sessionCostProjection(
            parts,
            {
              main: parts.some((part) => part.role === 'main' && part.incomplete),
              delegated: parts.some((part) => part.role === 'delegated' && part.incomplete),
              delegatedScopeIds: new Set(
                parts
                  .filter((part) => part.role === 'delegated' && part.incomplete && part.scopeId !== undefined)
                  .map((part) => part.scopeId!),
              ),
            },
            overheads,
          ).stats,
          ...(overheads.expiry ? sessionCacheExpiryStats(overheads.expiry) : []),
        ],
      ];
    }),
  );
  const readerParentId = demoReaderParents[selected];
  const readerParent = readerParentId ? rows.find((row) => row.id === readerParentId) : undefined;
  const parent = readerParentId
    ? readerParent
      ? { id: readerParent.id, label: readerParent.label, relation: 'reader' as const }
      : undefined
    : sessionParentOf(rows, demoParentEdges, selected);
  const sketch = DEMO_TURNS['arc-demo-sketch'][0];
  const statuses = new Map<string, RailStatus>([
    ['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', 'subagents'],
    ['arc-sol-read-state', 'running'],
    ['arc-cache-run', 'running'],
  ]);
  const newest = new Map(rows.map((row) => [row.id, DEMO_TURNS[row.id][0].startedAt]));
  const cacheById = Object.fromEntries(
    Object.entries(DEMO_TURNS).map(([id, turns]) => [
      id,
      railCacheMarkOf({ turns, compactions: DEMO_COMPACTIONS[id] ?? [] }, CAPTURE_TIME),
    ]),
  );
  const runningSince = new Map([
    ['arc-cache-run', DEMO_TURNS['arc-cache-run'][0].startedAt],
    ['arc-sol-read-state', DEMO_TURNS['arc-sol-read-state'][0].startedAt],
  ]);
  const railFor = (
    archived: ReadonlySet<string>,
    pinned: ReadonlySet<string>,
    unread: ReadonlyMap<string, { count: number; atLeast: boolean }>,
    labels: Readonly<Record<string, readonly string[]>> = DEMO_LABELS,
  ) =>
    railSessions(
      rows,
      unread,
      newest,
      statuses,
      archived,
      selected,
      pinned,
      new Map(),
      stats,
      labels,
      cacheById,
      {},
      runningSince,
      CAPTURE_TIME,
      new Map([['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', 1]]),
    );
  const rail = railFor(
    new Set(['2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60']),
    new Set(['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12']),
    new Map([['c4d91f07-3b6a-4e25-b7a8-5f0c2d9e1b43', { count: 1, atLeast: false }]]),
  );
  type RailVariant = Pick<
    RailCard,
    | 'agentRun'
    | 'runByAgent'
    | 'agentWord'
    | 'nameBeforeAge'
    | 'nameAfterAge'
    | 'indicator'
    | 'newCount'
    | 'unread'
    | 'menuSection'
  >;
  const railVariants: Record<string, Record<string, RailVariant>> = {};
  const everyId = new Set(rows.map((row) => row.id));
  for (const membership of ['normal', 'pinned', 'archived'] as const) {
    for (const reading of ['read', 'unread'] as const) {
      const cards = railFor(
        membership === 'archived' ? everyId : new Set(),
        membership === 'pinned' ? everyId : new Set(),
        reading === 'unread' ? new Map(rows.map((row) => [row.id, { count: 1, atLeast: false }])) : new Map(),
        // Omit labels because the page appends their accessible-name clause.
        {},
      );
      railVariants[`${membership}:${reading}`] = Object.fromEntries(
        cards.map((card) => [
          card.id,
          {
            agentRun: card.agentRun,
            runByAgent: card.runByAgent,
            agentWord: card.agentWord,
            nameBeforeAge: card.nameBeforeAge,
            nameAfterAge: card.nameAfterAge,
            indicator: card.indicator,
            newCount: card.newCount,
            unread: card.unread,
            menuSection: card.menuSection,
          },
        ]),
      );
    }
  }
  const item = DEMO_TURNS[selected][0];
  const commentScene = readmePayload('comment') as { comments: TurnComment[]; usage: { composer: { draft: string } } };
  const commentCard = toCard(item, true, CAPTURE_TIME, [], null, false, new Set(), [], null, DEMO_MODEL_LABELS);
  const comments =
    selected === '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12'
      ? commentScene.comments.map((comment) => ({
          ...comment,
          sessionId: selected,
          turnKey: commentCard.key,
          headline: item.sessionTitle!,
          sessionTitle: item.sessionTitle!,
          turnAt: item.startedAt,
        }))
      : [];
  const draft = selected === '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12' ? commentScene.usage.composer.draft : '';
  const recordedModel = item.model ?? '';
  const defaults = DEMO_DEFAULTS[item.agent];
  const composer = {
    agent: item.agent,
    session: item.sessionTitle ?? '',
    draft,
    onScreen: draft,
    queued: [],
    history: [],
    running: !item.finished,
    asks: [],
    comments,
    sessionId: selected,
    models: DEMO_MODELS[item.agent],
    defaults,
    commands: [],
    settings: {
      selectedModel: recordedModel,
      selectedEffort: item.effort ?? '',
      effortModel: recordedModel,
      pendingModel: null,
      pendingEffort: null,
      confirmedModel: recordedModel,
      confirmedEffort: item.effort,
    },
    askMode: item.agent === 'codex' ? 'never' : 'auto',
    effectiveMode:
      item.agent === 'codex'
        ? { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access' }
        : null,
    effectivePermissionMode: item.agent === 'claude' ? 'auto' : null,
    context: { used: demoContextSample(selected).contextTokens, max: item.contextWindow ?? 200_000 },
    idleCompact: demoParentEdges.has(selected) ? null : { ...idleCompactTerms(item.agent, 150_000), setting: false },
    nextTurn: nextTurnBasisOf(
      item,
      (DEMO_COMPACTIONS[selected] ?? []).reduce<Compaction | null>(
        (latest, compaction) => (!latest || compaction.at > latest.at ? compaction : latest),
        null,
      ),
    ),
    mcpServers: [],
    live: [],
    claudeSkills: null,
  };
  return {
    ...base,
    cards: [
      ...DEMO_TURNS[selected].map((item) => {
        const card = toCard(
          item,
          item === DEMO_TURNS[selected][0],
          CAPTURE_TIME,
          [],
          null,
          !item.finished,
          selected === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91' ? new Set(['sol-implementation']) : new Set(),
          selected === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91' && item === demoReadStateTurn
            ? [
                {
                  sessionId: sketch.sessionId,
                  name: sketch.sessionTitle!,
                  costs: priceDispatchedParts([
                    {
                      agent: sketch.agent,
                      role: 'delegated',
                      scopeId: sketch.sessionId,
                      // The whole usage part, so its context band prices each tool kind.
                      ...sketch.usageParts![0],
                      own: true,
                    },
                  ]),
                  short: false,
                  ownSettledAt: sketch.startedAt,
                },
              ]
            : [],
          turnCacheExpiryWarning(
            item,
            selected === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91'
              ? DEMO_DEFAULT_EXPIRY
              : selected === '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12'
                ? demoDelegatedExpiry
                : selected === 'arc-codex-read-state'
                  ? demoCodexExpiry
                  : null,
            childExpiry.get(turnKey(item)),
          ),
          DEMO_MODEL_LABELS,
        );
        if (
          selected === '2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60' ||
          (selected === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91' && item === demoReadStateTurn)
        ) {
          const review =
            DEMO_TURNS[selected === '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91' ? 'arc-demo-sketch' : 'arc-demo-review'][0];
          card.dispatched = [
            dispatchedAgentCard(
              review.sessionId,
              review.sessionTitle!,
              {
                models: [{ model: review.model!, usage: review.usage }],
                effort: review.effort,
                found: true,
                partial: false,
                commits: [],
                artifacts: { files: [], commits: [], complete: true, revision: review.promptId },
              },
              'done',
              review.startedAt,
              review.endedAt,
              review.toolUses,
              [],
              CAPTURE_TIME,
            ),
          ];
          card.chips.push(dispatchedChip(card.dispatched));
        }
        return {
          ...card,
          summaryHtml: renderRichMarkdown(item.summary, undefined, false, 'highlighted'),
          saidMessages: card.saidMessages.map((message) => ({
            ...message,
            summaryHtml: renderRichMarkdown(message.text),
          })),
          ...renderedReplies(card, (text) => renderRichMarkdown(text, undefined, false, 'highlighted')),
          activity: colorActivityCommands(card.activity, process.platform).map((row) =>
            row.kind === 'message' && !row.brief
              ? { ...row, summaryHtml: renderRichMarkdown(row.text!, undefined, false, 'highlighted') }
              : row,
          ),
        };
      }),
      ...(DEMO_COMPACTIONS[selected] ?? []).map((item) => ({
        ...toCompactionCard(item, CAPTURE_TIME),
        sessionTitle: DEMO_TURNS[selected][0].sessionTitle,
        summaryHtml: renderRichMarkdown(item.summary, undefined, false, 'highlighted'),
      })),
    ].sort((a, b) => ('startedAt' in b ? b.startedAt : b.at) - ('startedAt' in a ? a.startedAt : a.at)),
    sessions: rows.map((row) => ({
      ...row,
      ...(row.id === selected && parent ? { parent } : {}),
      shown: row.id === selected,
    })),
    rail,
    railVariants,
    // The session list resolves id: terms against this identity catalog.
    queryContext: {
      identities: rows.map((row) => ({ sessionId: row.id, agent: row.agentKey })),
      coverage: 'complete' as const,
      scope: 'demo',
      revision: 'demo',
    },
    labels: labelCounts(DEMO_LABELS),
    views: [{ id: 'review', name: 'Review', query: 'label:review', archived: false }],
    railFilters: [],
    stats,
    hidden: ['2b8e6d14-5a7c-4f39-8c02-9e1d4a7b3f60'],
    pinnedTop: ['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12'],
    comments,
    bookmarks: [],
    projectSpend: README_PROJECT_SPEND,
    showing: selected,
    timelineLayout: { cardLayout: 'two-columns', promptPosition: 'above' },
    usage: {
      composer: composerView(composer, CAPTURE_TIME),
      menus: Object.fromEntries(
        ['model', 'effort', 'speed', 'askmode']
          .map((kind) => [kind, pickMenu(kind, composer)])
          .filter(([, menu]) => menu),
      ),
      launcher: sessionLauncherView(composer, [], DEMO_MODELS, DEMO_PINNED_SETUPS, DEMO_DEFAULTS),
      bar: usageBar(README_USAGE, CAPTURE_TIME),
    },
  };
}

export function readmePayload(scene: (typeof README_SCENES)[number] = 'main'): Record<string, unknown> {
  const selected =
    scene === 'next-turn'
      ? nextTurn
      : scene === 'cache-expiry' || scene === 'cost'
        ? expiryHistory[0]
        : scene === 'comment' || scene === 'comment-editor'
          ? commentTurn
          : scene === 'cache'
            ? cacheTurn
            : scene === 'review'
              ? { ...readStateTurn, agents: readStateAgents }
              : scene === 'files'
                ? readmeFilesTurn
                : readStateTurn;
  const rows = [
    ['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', 'Keep unread results visible', 'Codex', CAPTURE_TIME - 8 * 60_000],
    ['session-search', 'Search across sessions', 'Codex', CAPTURE_TIME - 2 * 60_000],
    ['arc-open-changes', 'Open changed files', 'Claude', CAPTURE_TIME - 5 * 60_000],
    ['archive', 'Keep the list responsive', 'Codex', CAPTURE_TIME - 47 * 60_000],
    ['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12', 'Count delegated work once', 'Claude', CAPTURE_TIME - 74 * 60_000],
    ['arc-sol-read-state', 'Preserve unread state', 'Codex', CAPTURE_TIME - 4 * 60 * 60_000],
  ]
    .map((row) =>
      scene === 'cache' && row[0] === 'session-search'
        ? ['arc-cache-run', 'Inspect low cache reuse', 'Codex', CAPTURE_TIME - 60 * 60_000]
        : row,
    )
    .map((row) =>
      scene === 'review' && row[0] === 'arc-sol-read-state' ? [row[0], row[1], row[2], CAPTURE_TIME] : row,
    )
    .map(([id, label, agent, at]) => ({
      id: String(id),
      label: String(label),
      agent: String(agent),
      at: Number(at),
      when: new Date(Number(at)).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: CAPTURE_ZONE,
      }),
      relative: formatRelative(Number(at), CAPTURE_TIME),
      persisted: true,
      agentKey: String(agent).toLowerCase(),
    }));
  const labels = {
    '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91': ['review', 'navigation'],
    'session-search': ['review'],
    'arc-open-changes': ['review'],
    archive: ['navigation'],
    '9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12': ['cost'],
    'arc-sol-read-state': ['review'],
    'arc-cache-run': ['cost'],
  };
  const stats = {
    '7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91': sessionStats(
      scene === 'review' || scene === 'files' ? [selected] : [readStateTurn],
      [],
    ),
    'arc-open-changes': [
      ...sessionStats(
        scene === 'cache-expiry' ? expiryHistory : scene === 'next-turn' ? [nextTurn] : [changesTurn],
        [],
      ),
      ...(scene === 'cache-expiry' ? sessionCacheExpiryStats(expiryFacts) : []),
    ],
    'arc-cache-run': sessionStats([cacheTurn], []),
  };
  const statuses = new Map<string, RailStatus>([
    ['session-search', 'running'],
    ['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12', 'waiting'],
    ...(scene === 'review'
      ? ([
          ['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', 'subagents'],
          ['arc-sol-read-state', 'running'],
        ] as [string, RailStatus][])
      : []),
  ]);
  const unread = new Map([['archive', { count: 1, atLeast: false }]]);
  const rail = railSessions(
    rows,
    unread,
    new Map(),
    statuses,
    new Set(),
    selected.sessionId,
    new Set(['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12']),
    new Map(),
    stats,
    labels,
    {},
    {},
    new Map<string, number>([
      ['session-search', CAPTURE_TIME - 7 * 60_000],
      ...(scene === 'review' ? [['arc-sol-read-state', DEMO_TURNS['arc-sol-read-state'][0].startedAt] as const] : []),
    ]),
    CAPTURE_TIME,
    scene === 'review' ? new Map([['7f3a1c52-9d4e-4b8a-a1f6-2c5e8b0d4a91', 1]]) : new Map(),
  );
  const catalogModel = (agent: 'claude' | 'codex', value: string) => {
    // The catalog lists a current Claude model under its short name and an older one under its full ID.
    const entry = DEMO_MODELS[agent].find(
      (model) => model.value !== 'default' && (model.value === value || model.resolvedModel === value),
    );
    if (!entry) throw new Error(`Demo model catalog has no ${value}.`);
    return entry;
  };
  const claudeModel = {
    value: SCENE_MODEL,
    resolvedModel: selected.model ?? undefined,
    label: catalogModel('claude', selected === nextTurn ? NEXT_TURN_MODEL : SCENE_MODEL).label,
    description: '',
    efforts: [{ value: 'high', label: 'High', description: '' }],
  };
  const codexModel = {
    value: selected === cacheTurn ? 'gpt-6.2-sol' : 'gpt-6.3-astra',
    label: catalogModel('codex', selected === cacheTurn ? 'gpt-6.2-sol' : 'gpt-6.3-astra').label,
    description: '',
    efforts: [{ value: 'high', label: 'High', description: '' }],
  };
  const model = selected.agent === 'codex' ? codexModel : claudeModel;
  const card = toCard(
    selected,
    true,
    CAPTURE_TIME,
    [],
    null,
    false,
    scene === 'review' ? new Set(['sol-implementation']) : new Set(),
    [],
    turnCacheExpiryWarning(selected, scene === 'cache-expiry' || scene === 'cost' ? expiryFacts : null),
    DEMO_MODEL_LABELS,
  );
  const comments: TurnComment[] =
    scene === 'comment' || scene === 'comment-editor'
      ? [
          {
            id: 'comment-open-changes',
            sessionId: selected.sessionId,
            turnKey: card.key,
            part: 'summary',
            quote: 'after restoring a session tab.',
            note: 'Please check this after reopening a session tab.',
            headline: 'Open changed files',
            sessionTitle: selected.sessionTitle ?? '',
            turnAt: selected.startedAt,
            at: CAPTURE_TIME - 60_000,
          },
        ]
      : [];
  const composer = {
    agent: selected.agent,
    session: selected.sessionTitle ?? '',
    draft:
      scene === 'comment' || scene === 'comment-editor' ? 'Please check the restored-tab case before merging.' : '',
    onScreen:
      scene === 'comment' || scene === 'comment-editor' ? 'Please check the restored-tab case before merging.' : '',
    queued: [],
    history: [],
    running: false,
    comments,
    sessionId: selected.sessionId,
    models: [model],
    commands: [],
    settings: {
      selectedModel: model.value,
      selectedEffort: 'high',
      effortModel: model.value,
      pendingModel: null,
      pendingEffort: null,
      confirmedModel: null,
      confirmedEffort: null,
    },
    askMode: selected.agent === 'codex' ? 'on-request' : 'auto',
    context: { used: selected.contextTokens, max: selected.contextWindow ?? 200_000 },
    nextTurn: nextTurnBasisOf(selected, null),
    mcpServers: [],
    live: [],
    claudeSkills: null,
  };
  return {
    type: 'render',
    cards: [
      {
        ...card,
        activity: colorActivityCommands(card.activity, process.platform),
        summaryHtml: renderRichMarkdown(selected.summary, undefined, false, 'highlighted'),
        ...renderedReplies(card, (text) => renderRichMarkdown(text, undefined, false, 'highlighted')),
      },
      ...(scene === 'cache-expiry'
        ? expiryHistory.slice(1).map((item) => {
            const earlier = toCard(item, true, CAPTURE_TIME, [], null, false, new Set(), [], null, DEMO_MODEL_LABELS);
            return {
              ...earlier,
              activity: colorActivityCommands(earlier.activity, process.platform),
              summaryHtml: renderRichMarkdown(item.summary, undefined, false, 'highlighted'),
              ...renderedReplies(earlier, (text) => renderRichMarkdown(text, undefined, false, 'highlighted')),
            };
          })
        : []),
    ],
    sessions: rows.map((row) => ({ ...row, shown: row.id === selected.sessionId })),
    rail,
    labels: labelCounts(labels),
    views: [{ id: 'review', name: 'Review', query: 'label:review', archived: false }],
    railFilters: [],
    stats,
    hidden: [],
    pinnedTop: ['9a5e2c78-1d03-4bf6-9e4a-7c8b0f3d6a12'],
    comments,
    bookmarks: [],
    showing: selected.sessionId,
    sessionAdoptions: [],
    maxSessions: 10,
    timelineLayout: {
      cardLayout: scene === 'review' || scene === 'files' ? 'one-column' : 'two-columns',
      promptPosition: 'above',
    },
    olderHistory: null,
    diagnosis: null,
    iconFonts: [],
    projectSpend: scene === 'project-cost' ? README_PROJECT_SPEND : null,
    usage: {
      bar: scene === 'usage' || scene === 'next-turn' ? usageBar(README_USAGE, CAPTURE_TIME) : null,
      menus: Object.fromEntries(
        ['model', 'effort', 'speed', 'askmode']
          .map((kind) => [kind, pickMenu(kind, composer)])
          .filter(([, menu]) => menu),
      ),
      composer: composerView(composer, CAPTURE_TIME),
      launcher: sessionLauncherView(composer, [], { claude: [claudeModel], codex: [codexModel] }),
    },
  };
}
