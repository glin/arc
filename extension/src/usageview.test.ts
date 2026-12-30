import { onTestFinished, test, vi } from 'vitest';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { usageAccountKey } from './usageaccount';
import { UsageReadQueue, type AgentPlan, type askIdle } from './agenthost';
import { tempDir } from './temproot';
import { SHARED_CODEX_REFRESH_MS, SharedUsageFile, sharedUsageLocation } from './usageshared';
import { SHARED_USAGE_POLL_MS, SharedUsageWindow, UsageLoginChecks, UsagePublication } from './usagewindow';
import {
  AgentUsage,
  SpendReading,
  UsageBook,
  UsageResetTimer,
  type UsageTimerHost,
  UsageWriteQueue,
  WindowReading,
  MAX_USAGE_RESET_DELAY_MS,
  USAGE_FRESH_MS,
  USAGE_NOT_RETURNED,
  USAGE_OTHER_LOGIN,
  USAGE_AGENT_ORDER,
  agentsWithNewTurns,
  foldUsage,
  limitReading,
  moneyWord,
  nextMonthStartUtc,
  resetWord,
  usageBar,
  windowWord,
  withClaudeProfile,
} from './usageview';
import { CONTEXT_BANDS } from './turnview';
import { RateLimit, UsageReading } from './agentwire';

type UsageTimerCallback = Parameters<UsageTimerHost['set']>[0];

// A fixed local afternoon, built out of the parts rather than parsed, so the clock wording
// below is the same on a machine in any time zone. It is a Friday.
const NOW = new Date(2026, 7, 28, 14, 32, 0).getTime();
const seconds = (at: number): number => Math.round(at / 1000);
const inHours = (h: number): number => seconds(NOW + h * 3600_000);
const at = (...parts: [number, number, number, number, number]): number =>
  seconds(new Date(parts[0], parts[1], parts[2], parts[3], parts[4], 0).getTime());

function limit(over: Partial<RateLimit> = {}): RateLimit {
  return {
    window: 'five_hour',
    utilization: 0.31,
    resetsAtSeconds: inHours(3),
    status: '',
    group: '',
    scope: '',
    ...over,
  };
}

function reading(over: Partial<WindowReading> = {}): WindowReading {
  return { ...limit(), readAt: NOW, ...over };
}

function spendReading(over: Partial<SpendReading> = {}): SpendReading {
  return {
    usedMinor: 187519,
    limitMinor: 200000,
    exponent: 2,
    currency: 'USD',
    utilization: 187519 / 200000,
    readAt: NOW,
    ...over,
  };
}

function usage(over: Partial<AgentUsage> = {}): AgentUsage {
  return {
    agent: 'claude',
    plan: 'max',
    windows: [reading()],
    ...over,
    spend: over.spend ?? null,
    creditResetsAtSeconds: over.creditResetsAtSeconds ?? null,
    checkedAt: over.checkedAt ?? NOW,
  };
}

// Claude fixture windows include session, weekly, and model-scoped limits in a different order from their display order.

const CLAUDE = usage({
  agent: 'claude',
  plan: 'max',
  windows: [
    reading({ window: 'weekly_all', group: 'weekly', utilization: 0.07, resetsAtSeconds: at(2026, 7, 30, 16, 0) }),
    reading({
      window: 'weekly_scoped',
      group: 'weekly',
      scope: 'Fable',
      utilization: 0.02,
      resetsAtSeconds: at(2026, 7, 30, 16, 0),
    }),
    reading({ window: 'session', group: 'session', utilization: 0.1, resetsAtSeconds: at(2026, 7, 28, 19, 0) }),
  ],
});

// The Codex fixture names its account windows by duration.

const CODEX = usage({
  agent: 'codex',
  plan: 'plus',
  windows: [
    reading({ window: 'five_hour', group: 'session', utilization: 0.38, resetsAtSeconds: at(2026, 7, 28, 17, 44) }),
    reading({ window: 'seven_day', group: 'weekly', utilization: 0.1, resetsAtSeconds: at(2026, 8, 1, 9, 0) }),
  ],
});

test('each group names its oldest displayed reading while the footer names the oldest across groups', () => {
  const claude = usage({
    windows: [reading({ readAt: NOW - 3600_000 })],
    spend: spendReading({ readAt: NOW - 3 * 3600_000 }),
  });
  const codex = usage({ agent: 'codex' });
  const bar = usageBar([claude, codex], NOW)!;
  assert.equal(bar.age, 'updated 3h ago');
  assert.equal(bar.read, 'updated 3h ago \u00b7 refresh');
  assert.deepEqual(
    bar.groups.map((group) => group.age),
    ['3h ago', ''],
  );
  const mixed = usageBar([claude, usage({ agent: 'codex', windows: [reading({ readAt: NOW - 25 * 60_000 })] })], NOW)!;
  assert.deepEqual(
    mixed.groups.map((group) => group.age),
    ['3h ago', '25m ago'],
  );
  assert.equal(mixed.read, 'updated 3h ago \u00b7 refresh');
  const boundary = usage({ agent: 'codex', windows: [reading({ readAt: NOW - USAGE_FRESH_MS })] });
  assert.equal(usageBar([boundary], NOW)!.groups[0].age, '');
  assert.ok(bar.groups[0].exact);
  assert.notEqual(bar.groups[0].exact, bar.groups[1].exact);
  const book = new UsageBook([claude, codex]);
  book.note('claude', {
    plan: 'max',
    limits: [limit()],
    complete: true,
    spend: null,
    creditResetsAtSeconds: null,
    readAt: NOW,
  });
  assert.equal(book.bar(NOW)?.age, '');
  assert.ok(book.bar(NOW)?.groups.every((group) => group.age === ''));
  assert.equal(book.bar(NOW)?.read, 'updated just now · refresh');
});

test('failed and empty groups omit the provider prefix while accessible refresh wording keeps it', () => {
  for (const [agent, label] of [
    ['claude', 'Claude'],
    ['codex', 'Codex'],
  ]) {
    for (const [phase, detail, text] of [
      ['failed', 'refresh to retry.', 'Usage reading failed. refresh to retry.'],
      ['empty', USAGE_NOT_RETURNED, `${label} did not report any usage`],
      ['empty', USAGE_OTHER_LOGIN, 'No usage figures for this login'],
      ['empty', '', 'Usage reading ended before an answer came'],
    ] as const) {
      const refresh = { id: 9, agents: { [agent]: { phase, detail } } };
      const bar = usageBar([], NOW, refresh)!;
      assert.equal(bar.groups[0].status, text);
      assert.equal(bar.groups[0].age, '');
      // A status that starts with the agent's name is not named a second time.
      const spoken = text.startsWith(label) ? text : `${label}: ${text}`;
      assert.ok(bar.name.includes(spoken));
      assert.ok(bar.refresh!.name.includes(spoken));
      assert.equal(bar.refresh!.announcement, spoken);
      // A group that still draws saved figures gives the same reason.
      const kept = usageBar([usage({ agent })], NOW, refresh)!;
      assert.equal(kept.groups[0].status, text);
      assert.equal(kept.refresh!.announcement, spoken);
    }
  }
});

test('a Claude answer without limits says that no usage was reported', () => {
  const none = 'Claude did not report any usage';
  const read = (phase: 'success' | 'unavailable', over: Parameters<typeof usage>[0]) =>
    usageBar([usage(over)], NOW, { id: 1, agents: { claude: { phase, detail: '' } } })!.groups[0].none;
  assert.equal(read('success', { windows: [] }), none);
  // No answer yet, an account without limits, and limits whose reset passed keep the plain line.
  const waiting = usageBar([{ ...usage({ windows: [] }), checkedAt: null }], NOW, {
    id: 1,
    agents: { claude: { phase: 'reading', detail: '' } },
  })!;
  assert.equal(waiting.groups[0].none, undefined);
  assert.equal(read('unavailable', { windows: [] }), undefined);
  assert.equal(read('success', { windows: [reading({ resetsAtSeconds: seconds(NOW - 1) })] }), undefined);
});

test('usage progress survives absent or expired figures and retains retry after mixed outcomes', () => {
  const refresh: import('./view/usage').UsageRefresh = {
    id: 7,
    agents: { claude: { phase: 'waiting', detail: '' }, codex: { phase: 'success', detail: '' } },
  };
  for (const readings of [[], [usage({ windows: [reading({ resetsAtSeconds: seconds(NOW - 1) })] })]]) {
    const bar = usageBar(readings, NOW, refresh)!;
    assert.equal(bar.groups.length, 2);
    assert.equal(bar.briefs.length, 0);
    assert.match(
      bar.name,
      /^Account usage, Claude: Waiting for current work, Codex: Usage read\. Press to show every limit\.$/,
    );
    assert.equal(bar.age, '');
    assert.equal(bar.groups[0].status, '');
    assert.equal(bar.groups[0].exact, '');
    assert.equal(bar.groups[1].status, '');
    assert.equal(bar.refresh?.busy, true);
    assert.equal(bar.refresh?.announcement, '');
    assert.match(bar.refresh!.name, /Claude: Waiting.*Codex: Usage read/);
    refresh.agents.claude = { phase: 'failed', detail: 'refresh to retry.' };
    const terminal = usageBar(readings, NOW, refresh)!;
    assert.equal(terminal.refresh?.busy, false);
    assert.equal(terminal.read, 'refresh');
    assert.match(
      terminal.name,
      /^Account usage, Claude: Usage reading failed.*Codex: Usage read\. Press to show every limit\.$/,
    );
    assert.ok(terminal.groups[0].status);
    assert.equal(terminal.groups[1].status, '');
    assert.match(terminal.refresh!.announcement, /Claude.*failed.*Codex.*read/);
    refresh.agents.claude = { phase: 'waiting', detail: '' };
  }
});

test('only the bottom usage status reports queued and reading progress for either provider', () => {
  for (const agents of [['claude'], ['codex'], ['claude', 'codex']]) {
    for (const phase of ['queued', 'waiting', 'reading', 'success'] as const) {
      for (const readings of [
        [],
        [CLAUDE, CODEX],
        [usage({ windows: [reading({ resetsAtSeconds: seconds(NOW - 1) })] })],
      ]) {
        const bar = usageBar(readings, NOW, {
          id: 9,
          agents: Object.fromEntries(agents.map((agent) => [agent, { phase, detail: '' }])),
        })!;
        assert.ok(bar);
        assert.ok(
          bar.groups.every((group) => group.status === ''),
          `${agents.join(', ')} ${phase} adds a progress row`,
        );
        assert.equal(bar.refresh?.busy, phase !== 'success');
        if (!bar.briefs.length) {
          assert.match(bar.name, /^Account usage, /);
          assert.match(bar.name, /\. Press to show every limit\.$/);
        }
        if (phase !== 'success') {
          assert.equal(bar.read, 'Reading usage');
          assert.equal(bar.refresh?.announcement, '');
        }
      }
    }
  }
});

test('the collapsed usage name includes its visible label during mixed queued and reading progress', () => {
  for (const readings of [[], [usage({ windows: [reading({ resetsAtSeconds: seconds(NOW - 1) })] })]]) {
    const bar = usageBar(readings, NOW, {
      id: 10,
      agents: { claude: { phase: 'queued', detail: '' }, codex: { phase: 'reading', detail: '' } },
    })!;
    assert.equal(bar.briefs.length, 0);
    assert.equal(bar.name, 'Account usage, Claude: Queued, Codex: Reading usage. Press to show every limit.');
  }
});

test('Bedrock discovery removes saved Codex limits and rejects obsolete process readings', () => {
  const recorded: string[] = [];
  const book = new UsageBook([CLAUDE, CODEX], (agent) => recorded.push(agent));
  const old = book.beginDiscovery('codex', 1);
  const current = book.beginDiscovery('codex', 2);
  assert.equal(book.resolveDiscovery('codex', 2, current, false), true);
  assert.equal(book.resolveDiscovery('codex', 1, old, true), false);
  book.note('codex', limitReading(limit(), NOW), 1);
  book.note('codex', limitReading(limit(), NOW), 2);
  assert.deepEqual(
    book.usages().map((u) => u.agent),
    ['claude'],
  );
  assert.deepEqual(recorded, []);
  assert.deepEqual(book.toAsk(['claude', 'codex'], NOW, false), []);
  assert.deepEqual(book.toAsk(['codex'], NOW, true), ['codex']);
  assert.equal(book.beginDiscovery('codex', 1), 0);
  const supported = book.beginDiscovery('codex', 3);
  assert.equal(book.resolveDiscovery('codex', 3, supported, true), true);
  book.note('codex', limitReading(limit(), NOW), 2);
  assert.deepEqual(recorded, []);
  book.note('codex', limitReading(limit(), NOW), 3);
  assert.deepEqual(
    book.usages().map((u) => u.agent),
    ['claude', 'codex'],
  );
  assert.deepEqual(recorded, ['codex']);
});

test('mixed Claude usage excludes Codex discovery and unsupported outcomes from every bar surface', () => {
  for (const phase of ['discovering', 'excluded'] as const) {
    const bar = usageBar([CLAUDE], NOW, {
      id: 1,
      agents: {
        claude: { phase: 'success', detail: '' },
        codex: { phase, detail: '' },
      },
    })!;
    assert.deepEqual(
      bar.groups.map((g) => g.agent),
      ['claude'],
    );
    assert.deepEqual(
      bar.briefs.map((g) => g.agent),
      ['claude'],
    );
    assert.doesNotMatch(bar.name + bar.refresh!.name + bar.refresh!.announcement, /Codex/);
    assert.equal(bar.refresh!.busy, phase === 'discovering');
  }
});

test('mixed supported discovery announces only after every account settles and retry becomes available', () => {
  for (const phase of ['success', 'failed'] as const) {
    const announcements: string[] = [];
    let announcedAttempt = 0;
    let bar: ReturnType<typeof usageBar> = null;
    const queue = new UsageReadQueue((state) => {
      bar = usageBar([CLAUDE], NOW, state);
      if (bar?.refresh?.announcement && bar.refresh.id > announcedAttempt) {
        announcedAttempt = bar.refresh.id;
        announcements.push(bar.refresh.announcement);
      }
    });
    const id = queue.begin(['claude', 'codex'])!;
    queue.result('claude', id, 'success');
    assert.equal(bar!.refresh!.busy, true);
    assert.equal(queue.begin(['claude', 'codex']), null);
    assert.deepEqual(announcements, []);
    assert.doesNotMatch(bar!.refresh!.name, /Codex/);
    queue.reading('codex', id);
    queue.result('codex', id, phase, phase === 'failed' ? 'Account reading refused' : '');
    assert.equal(bar!.refresh!.busy, false);
    assert.equal(announcements.length, 1);
    assert.match(announcements[0], phase === 'failed' ? /Codex: Usage reading failed/ : /Codex: Usage read/);
    assert.ok(queue.begin(['claude', 'codex']));
    queue.dispose();
  }
});

test('a successful refresh updates figures and reading times without a separate outcome row', () => {
  const refresh: import('./view/usage').UsageRefresh = {
    id: 8,
    agents: { claude: { phase: 'success', detail: '' }, codex: { phase: 'success', detail: '' } },
  };
  const old = usageBar([CLAUDE, CODEX], NOW + 12 * 3600_000)!;
  const book = new UsageBook([CLAUDE, CODEX]);
  for (const agent of ['claude', 'codex']) {
    book.note(agent, {
      plan: '',
      limits: [limit({ utilization: 0.23, resetsAtSeconds: seconds(NOW + 16 * 3600_000) })],
      complete: true,
      spend: null,
      readAt: NOW + 12 * 3600_000,
    });
  }
  const current = usageBar(book.usages(), NOW + 12 * 3600_000, refresh)!;
  for (const [index, group] of current.groups.entries()) {
    assert.equal(group.status, '');
    assert.equal(group.age, '');
    assert.notEqual(group.exact, old.groups[index].exact);
    assert.equal(group.lines[0].percent, 23);
    assert.equal(group.lines[0].resets, 'resets in 4h');
  }
  assert.match(current.read, /refresh/);
  assert.equal(current.refresh?.busy, false);
  assert.ok(current.refresh?.announcement);
});

// These limits supply window names without explicit groups.

const UNGROUPED = usage({
  windows: [
    reading({ window: 'seven_day', utilization: 0.07, resetsAtSeconds: at(2026, 7, 30, 16, 0) }),
    reading({ window: 'five_hour', utilization: 0.1, resetsAtSeconds: at(2026, 7, 28, 19, 0) }),
  ],
});

test('the opened list gives each agent its plan and every limit it reported', () => {
  const bar = usageBar([CODEX, CLAUDE], NOW);
  assert.ok(bar);
  assert.deepEqual(
    bar.groups.map((g) => g.agent),
    ['claude', 'codex'],
  );
  assert.deepEqual(
    bar.groups.map((g) => g.label),
    ['Claude', 'Codex'],
  );
  assert.deepEqual(
    bar.groups.map((g) => g.plan),
    ['Max plan', 'Plus plan'],
  );
  assert.deepEqual(
    bar.groups.map((g) => g.lines.length),
    [3, 2],
  );
});

test('an agent that named no plan says nothing where the plan goes', () => {
  const bar = usageBar([usage({ plan: '' })], NOW);
  assert.equal(bar?.groups[0].plan, '', 'a plan nobody reported was invented for the heading');
});

test('Claude Max on the 20x profile tier reads as Ultra plan, with no multiplier beside it', () => {
  const bar = usageBar([usage({ plan: 'max', profileTier: 'default_claude_max_20x' })], NOW);
  assert.equal(bar?.groups[0].plan, 'Ultra plan', 'the Ultra account heading named the old Max plan');
});

test('Claude Max reads as Max plan on the 5x tier, an unknown tier, or with no profile tier', () => {
  for (const tier of ['default_claude_max_5x', 'default_claude_pro', '', undefined]) {
    const bar = usageBar([usage({ plan: 'max', profileTier: tier })], NOW);
    assert.equal(bar?.groups[0].plan, 'Max plan', `tier ${tier} renamed the Max plan`);
  }
});

test('a profile tier that names Ultra, or a reported ultra plan, reads as Ultra plan', () => {
  const tier = usageBar([usage({ plan: 'max', profileTier: 'default_claude_ULTRA' })], NOW);
  const reported = usageBar([usage({ plan: 'ultra' })], NOW);
  assert.equal(tier?.groups[0].plan, 'Ultra plan');
  assert.equal(reported?.groups[0].plan, 'Ultra plan');
});

test('Claude Pro, Team, and Enterprise read capitalized, and a max profile tier leaves a Team seat alone', () => {
  const plans = ['pro', 'team', 'enterprise', 'custom', 'constructor'].map(
    (plan) => usageBar([usage({ plan, profileTier: 'default_claude_max_20x' })], NOW)?.groups[0].plan,
  );
  assert.deepEqual(plans, ['Pro plan', 'Team plan', 'Enterprise plan', 'custom plan', 'constructor plan']);
});

test('the Claude profile tier never renames a Codex plan', () => {
  const bar = usageBar([usage({ agent: 'codex', plan: 'max', profileTier: 'default_claude_max_20x' })], NOW);
  assert.equal(bar?.groups[0].plan, 'max plan');
});

test('a mid-turn reading after a complete Ultra reading keeps Ultra plan', () => {
  const complete = { plan: 'max', limits: [limit()], complete: true, spend: null, readAt: NOW };
  const partial = foldUsage(foldUsage(null, 'claude', complete), 'claude', limitReading(limit(), NOW + 1));
  const bar = usageBar([{ ...partial, profileTier: 'default_claude_max_20x' }], NOW + 1);
  assert.equal(bar?.groups[0].plan, 'Ultra plan', 'a mid-turn event dropped the Ultra name');
});

test('Codex capitalizes Pro and leaves opaque plan names as reported', () => {
  const lite = usageBar([usage({ agent: 'codex', plan: 'prolite' })], NOW);
  const pro = usageBar([usage({ agent: 'codex', plan: 'pro' })], NOW);
  assert.equal(lite?.groups[0].plan, 'prolite plan');
  assert.equal(pro?.groups[0].plan, 'Pro plan');
});

test('a partial mid-turn reading keeps the plan name the complete one carried', () => {
  const complete = { plan: 'max', limits: [limit()], complete: true, spend: null, readAt: NOW };
  const first = foldUsage(null, 'claude', complete);
  const partial = foldUsage(first, 'claude', limitReading(limit(), NOW + 1));
  assert.equal(first.plan, 'max');
  assert.equal(partial.plan, 'max', 'a mid-turn event that names no plan dropped the name');
});

test('the opened list reads the session, then the week, then the models a limit was scoped to', () => {
  // Session limits precede weekly limits on both status surfaces.

  const bar = usageBar([CLAUDE, CODEX], NOW);
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.label),
    ['5h', '7d', 'Fable'],
  );
  assert.deepEqual(
    bar?.groups[1].lines.map((l) => l.label),
    ['5h', '7d'],
  );
});

test('an agent that named no groups is read by its window names instead', () => {
  // Window names supply grouping and duration when no explicit group is present.

  const bar = usageBar([UNGROUPED], NOW);
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.label),
    ['5h', '7d'],
  );
  assert.deepEqual(
    bar?.briefs[0].figures.map((f) => f.unit),
    ['5h', '7d'],
  );
});

test('a limit whose window states its own length is named by that rather than by its clock', () => {
  // A session limit running on some other clock must not be called five hours. Codex names
  // every window for its own length, so the length it reported is the length drawn.
  const bar = usageBar(
    [
      usage({
        windows: [reading({ window: '600_minute', group: 'session', utilization: 0.2 })],
      }),
    ],
    NOW,
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.label),
    ['10h'],
  );
  assert.deepEqual(
    bar?.briefs[0].figures.map((f) => f.unit),
    ['10h'],
  );
});

test('a limit on a clock the panel has no word for is drawn under its own name, after the week', () => {
  const bar = usageBar(
    [
      usage({
        windows: [
          reading({ window: '30_minute', utilization: 0.5, resetsAtSeconds: inHours(0.4) }),
          reading({ window: 'five_hour', utilization: 0.1 }),
          reading({ window: 'seven_day', utilization: 0.2, resetsAtSeconds: inHours(70) }),
        ],
      }),
    ],
    NOW,
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.label),
    ['5h', '7d', '30m'],
  );
  assert.deepEqual(
    bar?.briefs[0].figures.map((f) => f.unit),
    ['5h', '7d', '30m'],
  );
});

test('each line is the figure, its width and when it resets', () => {
  const week = usageBar([CLAUDE], NOW)?.groups[0].lines[1];
  assert.equal(week?.percent, 7);
  assert.equal(week?.fill, 7);
  assert.equal(week?.resets, 'resets in 2d');
  assert.equal(week?.resetsExact, 'Sunday 4:00 PM, 30 August');
  assert.equal(week?.level, null, 'a fourteenth of a limit is below the first caution band');
  assert.equal(usageBar([CODEX], NOW)?.groups[0].lines[0].resets, 'resets in 3h');
});

test('an agent whose only reading is a cap draws one figure and one line', () => {
  const bar = usageBar([usage({ plan: 'enterprise', windows: [], spend: spendReading() })], NOW);
  assert.ok(bar);
  const reset = resetWord(Date.UTC(2026, 8, 1) / 1000, NOW);
  const expectedReset = { resets: reset.resets, resetsExact: `expected ${reset.resetsExact}` };
  assert.deepEqual(
    bar.briefs.map((brief) => brief.figures.map((figure) => `${figure.percent}% ${figure.unit}`)),
    [['94% credits']],
  );
  assert.equal(bar.groups.length, 1);
  assert.equal(bar.groups[0].lines.length, 1);
  assert.deepEqual(bar.groups[0].lines[0], {
    key: 'claude:spend',
    label: 'Credits',
    percent: 94,
    fill: 94,
    level: 'nearlyFull',
    resets: expectedReset.resets,
    resetsExact: expectedReset.resetsExact,
    detail: '$1,875.19 of $2,000.00',
    name: `Credits, 94% used, ${expectedReset.resets}, ${expectedReset.resetsExact}, $1,875.19 of $2,000.00`,
  });
  assert.equal(bar.briefs[0].name, 'Claude, 94% of the credit cap');
});

test('a live overage window supplies the credit reset instead of drawing a second bar', () => {
  const bar = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [
          reading({
            window: 'overage',
            utilization: 0.99,
            resetsAtSeconds: inHours(0.5),
            status: 'allowed_warning',
            source: 'event',
          }),
        ],
        spend: spendReading({
          usedMinor: 198241,
          utilization: 198241 / 200000,
        }),
      }),
    ],
    NOW,
  );
  assert.ok(bar);
  assert.deepEqual(
    bar.briefs[0].figures.map((figure) => `${figure.percent}% ${figure.unit}`),
    ['99% credits'],
  );
  assert.equal(bar.groups[0].lines.length, 1);
  assert.deepEqual(bar.groups[0].lines[0], {
    key: 'claude:spend',
    label: 'Credits',
    percent: 99,
    fill: 99,
    level: 'nearlyFull',
    resets: 'resets in 30m',
    resetsExact: 'Friday 3:02 PM, 28 August',
    detail: '$1,982.41 of $2,000.00',
    name: 'Credits, 99% used, resets in 30m, Friday 3:02 PM, 28 August, $1,982.41 of $2,000.00',
  });
  assert.ok(!bar.groups[0].lines[0].resetsExact.includes('expected'));
  assert.ok(!bar.name.includes('overage'));
});

test('the live credit clock follows the overage window and precedes the expected boundary', () => {
  const creditReset = inHours(2);
  const fromEvent = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [reading({ window: 'five_hour', source: 'event' })],
        spend: spendReading(),
        creditResetsAtSeconds: creditReset,
      }),
    ],
    NOW,
  );
  assert.equal(fromEvent?.groups[0].lines[1].resetsExact, resetWord(creditReset, NOW).resetsExact);

  const fromWindow = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [reading({ window: 'overage', resetsAtSeconds: inHours(1), source: 'event' })],
        spend: spendReading(),
        creditResetsAtSeconds: creditReset,
      }),
    ],
    NOW,
  );
  assert.equal(fromWindow?.groups[0].lines[0].resetsExact, resetWord(inHours(1), NOW).resetsExact);

  const expected = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [],
        spend: spendReading(),
        creditResetsAtSeconds: seconds(NOW - 1),
      }),
    ],
    NOW,
  );
  assert.equal(
    expected?.groups[0].lines[0].resetsExact,
    `expected ${resetWord(nextMonthStartUtc(NOW), NOW).resetsExact}`,
  );
});

test('a credit reset over a year away leaves the expected monthly boundary', () => {
  const bar = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [],
        spend: spendReading(),
        creditResetsAtSeconds: seconds(NOW + 366 * 24 * 3600_000),
      }),
    ],
    NOW,
  );
  assert.equal(bar?.groups[0].lines[0].resetsExact, `expected ${resetWord(nextMonthStartUtc(NOW), NOW).resetsExact}`);

  const overage = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [reading({ window: 'overage', resetsAtSeconds: seconds(NOW + 366 * 24 * 3600_000) })],
        spend: spendReading(),
      }),
    ],
    NOW,
  );
  assert.equal(
    overage?.groups[0].lines[0].resetsExact,
    `expected ${resetWord(nextMonthStartUtc(NOW), NOW).resetsExact}`,
  );
});

test('an expired overage window leaves the expected monthly reset on the credits row', () => {
  const bar = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [
          reading({
            window: 'overage',
            resetsAtSeconds: seconds(NOW - 1),
            source: 'event',
          }),
        ],
        spend: spendReading(),
      }),
    ],
    NOW,
  );
  assert.ok(bar);
  const reset = resetWord(Date.UTC(2026, 8, 1) / 1000, NOW);
  assert.equal(bar.groups[0].lines[0].resetsExact, `expected ${reset.resetsExact}`);
});

test('a live overage window draws the credits row before the spend answer arrives', () => {
  const bar = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [
          reading({
            window: 'overage',
            utilization: 0.99,
            resetsAtSeconds: inHours(0.5),
            source: 'event',
          }),
        ],
        spend: null,
      }),
    ],
    NOW,
  );
  assert.ok(bar);
  assert.deepEqual(
    bar.groups[0].lines.map((line) => line.label),
    ['Credits'],
  );
  assert.equal(bar.groups[0].lines[0].key, 'claude:spend');
  assert.equal(bar.groups[0].lines[0].resets, 'resets in 30m');
  assert.equal(bar.groups[0].lines[0].detail, '');
  assert.deepEqual(
    bar.briefs[0].figures.map((figure) => figure.unit),
    ['credits'],
  );
  assert.ok(!bar.name.includes('overage'));
});

// The weekly bucket for one model, as a live event reports it. The window name and the
// clock arrive, and no model at all.
const MODEL_BUCKET = reading({
  window: 'seven_day_overage_included',
  group: 'weekly-overage',
  utilization: 0.42,
  resetsAtSeconds: inHours(48),
  source: 'event',
});

test('the weekly bucket for one model draws no row of its own', () => {
  // The event names no model, so the panel has no name for the row and draws none.
  const bar = usageBar([{ ...CLAUDE, windows: [...CLAUDE.windows, MODEL_BUCKET] }], NOW);
  assert.ok(bar);
  assert.deepEqual(
    bar.groups[0].lines.map((line) => line.label),
    ['5h', '7d', 'Fable'],
  );
  assert.deepEqual(
    bar.briefs[0].figures.map((figure) => figure.unit),
    ['5h', '7d'],
  );
  assert.ok(!bar.name.includes('extra'));
});

test('the same window scoped to a model keeps its row, under the model name', () => {
  // The drop is about the missing model and not about the window. A limit that arrives with
  // a model has a name to draw, so it is drawn.
  const bar = usageBar([usage({ windows: [{ ...MODEL_BUCKET, scope: 'Fable' }] })], NOW);
  assert.deepEqual(
    bar?.groups[0].lines.map((line) => line.label),
    ['Fable'],
  );
});

test('an agent whose only window is that bucket draws no bar at all', () => {
  // The window is dropped before the bar decides whether it has anything to draw. The agent
  // takes no empty group and no name on the collapsed line.
  assert.equal(usageBar([usage({ windows: [MODEL_BUCKET] })], NOW), null);
});

test('the credit cap is still drawn beside that bucket', () => {
  const bar = usageBar(
    [
      usage({
        plan: 'enterprise',
        windows: [MODEL_BUCKET],
        spend: spendReading(),
      }),
    ],
    NOW,
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((line) => line.label),
    ['Credits'],
  );
  assert.deepEqual(
    bar?.briefs[0].figures.map((figure) => figure.unit),
    ['credits'],
  );
});

test('money amounts use the reported currency and fixed grouping', () => {
  assert.equal(moneyWord(187519, 2, 'USD'), '$1,875.19');
  assert.equal(moneyWord(187519, 2, 'CHF'), 'CHF 1,875.19');
  assert.equal(moneyWord(200000, 2, 'USD'), '$2,000.00');
});

test('a figure is rounded to nearest, with 100% kept for a limit with nothing left', () => {
  const percentOf = (utilization: number): number | undefined =>
    usageBar([usage({ windows: [reading({ utilization })] })], NOW)?.groups[0].lines[0].percent;
  const fillOf = (utilization: number): number | undefined =>
    usageBar([usage({ windows: [reading({ utilization })] })], NOW)?.groups[0].lines[0].fill;
  // Round the usage and context figures consistently.

  assert.equal(percentOf(0.4989), 50);
  assert.equal(percentOf(0.004), 1, 'a limit that has been touched reads as untouched');
  assert.equal(percentOf(0.999), 99);
  assert.equal(percentOf(1), 100);
  // Neither end can leave the bar: a share past one, which either CLI is free to report
  // when a limit is overrun, would otherwise draw a bar wider than its own track.
  assert.equal(fillOf(1.4), 100);
  assert.equal(fillOf(-0.2), 0);
  assert.equal(
    usageBar([usage({ windows: [reading({ utilization: 0.999 })] })], NOW)?.briefs[0].figures[0].percent,
    99,
  );
});

test('the bar takes the context chip’s bands, at the context chip’s thresholds', () => {
  // Usage levels use the shared CONTEXT_BANDS thresholds.

  const drawn = (utilization: number) => usageBar([usage({ windows: [reading({ utilization })] })], NOW);
  for (const band of CONTEXT_BANDS) {
    assert.equal(
      drawn(band.at)?.groups[0].lines[0].level,
      band.level,
      `${band.at} should be drawn in the ${band.level} band`,
    );
    assert.equal(
      drawn(band.at)?.briefs[0].figures[0].level,
      band.level,
      `${band.at} took the ${band.level} band on the list but not on the collapsed line`,
    );
    assert.notEqual(
      drawn(band.at - 0.01)?.groups[0].lines[0].level,
      band.level,
      `${band.at - 0.01} is below ${band.level} and took its tone anyway`,
    );
  }
  // And below the first band there is no tone at all, the same as every other quiet figure
  // on the panel.
  assert.equal(drawn(0.49)?.groups[0].lines[0].level, null);
});

test('the collapsed line carries the session first, the week after it, and no bars at all', () => {
  const bar = usageBar([CLAUDE, CODEX], NOW);
  assert.deepEqual(
    bar?.briefs.map((b) => b.figures.map((f) => `${f.percent}%${f.unit}`)),
    [
      ['10%5h', '7%7d'],
      ['38%5h', '10%7d'],
    ],
  );
  // Collapsed figures carry a caution level without a bar fill width.

  const figure = bar?.briefs[0].figures[0];
  assert.ok(figure && !('fill' in figure), 'a collapsed figure carries a width for a bar that is not drawn');
});

test('a limit scoped to one model stays off the collapsed line', () => {
  const bar = usageBar([CLAUDE], NOW);
  assert.equal(bar?.groups[0].lines.length, 3);
  assert.equal(bar?.briefs[0].figures.length, 2, 'the scoped limit took a place on the one collapsed line');
  assert.ok(!bar?.briefs[0].name.includes('Fable'), 'the collapsed line named a model it does not draw');
});

test('an agent whose only live limit is scoped keeps its group and leaves the line alone', () => {
  const bar = usageBar(
    [
      usage({
        windows: [
          reading({ window: 'weekly_all', group: 'weekly', resetsAtSeconds: inHours(-1) }),
          reading({ window: 'session', group: 'session', resetsAtSeconds: inHours(-1) }),
          reading({ window: 'weekly_scoped', group: 'weekly', scope: 'Fable', utilization: 0.02 }),
        ],
      }),
    ],
    NOW,
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.label),
    ['Fable'],
  );
  assert.deepEqual(bar?.briefs, [], 'an agent with nothing to say collapsed put its name there anyway');
  assert.equal(bar?.name, 'Account usage. Press to show every limit.');
});

test('one model with a limit on both clocks keeps a line and a key for each', () => {
  // Distinct clock keys preserve both model-scoped limit rows across redraws.

  const bar = usageBar(
    [
      usage({
        windows: [
          reading({ window: 'five_hour', group: 'session', utilization: 0.04 }),
          reading({
            window: 'weekly_scoped',
            group: 'weekly',
            scope: 'Fable',
            utilization: 0.02,
            resetsAtSeconds: at(2026, 8, 2, 13, 0),
          }),
          reading({ window: 'session', group: 'session', scope: 'Fable', utilization: 0.09 }),
        ],
      }),
    ],
    NOW,
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.label),
    ['5h', 'Fable', 'Fable'],
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.key),
    ['claude:session:', 'claude:weekly:Fable', 'claude:session:Fable'],
  );
  assert.deepEqual(
    bar?.briefs[0].figures.map((f) => f.percent),
    [4],
  );
});

test('a limit that has already rolled over is drawn nowhere', () => {
  // Expired limits appear on neither usage surface.

  const bar = usageBar(
    [
      usage({
        windows: [
          reading({ window: 'seven_day', utilization: 0.93, resetsAtSeconds: inHours(-1), readAt: NOW - 90_000_000 }),
          reading({ window: 'five_hour', utilization: 0.31 }),
        ],
      }),
    ],
    NOW,
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((l) => l.label),
    ['5h'],
  );
  assert.deepEqual(
    bar?.briefs[0].figures.map((f) => f.percent),
    [31],
  );
  assert.ok(!bar?.name.includes('93'), 'a figure for a period that has ended was announced anyway');
});

test('an agent whose every limit has rolled over is left off the bar entirely', () => {
  const bar = usageBar(
    [usage({ windows: [reading({ resetsAtSeconds: inHours(-1), readAt: NOW - 90_000_000 })] }), CODEX],
    NOW,
  );
  assert.deepEqual(
    bar?.groups.map((g) => g.agent),
    ['codex'],
  );
  assert.deepEqual(
    bar?.briefs.map((b) => b.agent),
    ['codex'],
  );
});

test('there is no bar at all when no agent has a live limit', () => {
  assert.equal(usageBar([usage({ windows: [reading({ resetsAtSeconds: inHours(-1) })] })], NOW), null);
  assert.equal(usageBar([usage({ windows: [] })], NOW), null);
  assert.equal(usageBar([], NOW), null);
});

test('a limit with no reset time says nothing about when it resets', () => {
  const bar = usageBar([usage({ windows: [reading({ resetsAtSeconds: null })] })], NOW);
  assert.equal(bar?.groups[0].lines[0].resets, '');
  assert.equal(bar?.groups[0].lines[0].resetsExact, '', 'a moment was written out for a reset the agent never named');
  assert.ok(
    !bar?.groups[0].lines[0].name.includes('resets'),
    'a reset time nobody reported was invented for the line’s name',
  );
});

test('every line is found again by its own key after a repaint', () => {
  assert.deepEqual(
    usageBar([CLAUDE], NOW)?.groups[0].lines.map((l) => l.key),
    ['claude:session:', 'claude:weekly:', 'claude:weekly:Fable'],
  );
  // Equivalent window names retain the same keys across source changes.

  assert.deepEqual(
    usageBar([UNGROUPED], NOW)?.groups[0].lines.map((l) => l.key),
    ['claude:session:', 'claude:weekly:'],
  );
});

test('a figure that has aged says when it was read, and a fresh one does not', () => {
  const aged = (ms: number) => usageBar([usage({ windows: [reading({ readAt: NOW - ms })] })], NOW);
  assert.equal(aged(USAGE_FRESH_MS)?.age, '', 'a figure still inside the fresh window put an age on itself');
  assert.equal(aged(USAGE_FRESH_MS + 1000)?.age, 'updated 2m ago');
  // One bar, one age: the oldest figure prevents a newer one from making every fact sound fresh.
  const mixed = usageBar(
    [
      usage({
        windows: [
          reading({ window: 'seven_day', resetsAtSeconds: inHours(70), readAt: NOW - 600_000 }),
          reading({ window: 'five_hour', readAt: NOW - 300_000 }),
        ],
      }),
    ],
    NOW,
  );
  assert.equal(mixed?.age, 'updated 10m ago');
});

test('the age is read in the same units as a reset, in the largest one that fits', () => {
  // Usage ages and reset durations use the same compact units.

  const aged = (ms: number) => usageBar([usage({ windows: [reading({ readAt: NOW - ms })] })], NOW)?.age;
  assert.equal(aged(USAGE_FRESH_MS + 1000), 'updated 2m ago');
  assert.equal(aged(4 * 3600_000), 'updated 4h ago');
  assert.equal(aged(50 * 3600_000), 'updated 2d ago');
  // And rounded down, the way a reset is: a figure a minute short of three hours old is two
  // hours old, never three.
  assert.equal(aged(3 * 3600_000 - 60_000), 'updated 2h ago');
});

test('the age on the line and the age on the control are one wording', () => {
  // The status line and control share the reading's age wording.

  for (const ms of [USAGE_FRESH_MS + 1000, 600_000, 4 * 3600_000, 50 * 3600_000]) {
    const bar = usageBar([usage({ windows: [reading({ readAt: NOW - ms })] })], NOW);
    assert.ok(bar?.read.startsWith(`${bar.age} ·`), `the line says "${bar?.age}" and the control says "${bar?.read}"`);
  }
});

test('the control that reads again always says so, and says how old the figure is', () => {
  const read = (ms: number) => usageBar([usage({ windows: [reading({ readAt: NOW - ms })] })], NOW)?.read;
  assert.equal(read(0), 'updated just now · refresh');
  assert.equal(read(USAGE_FRESH_MS), 'updated just now · refresh');
  assert.equal(read(240_000), 'updated 4m ago · refresh');
});

test('the bar is announced by every figure on the collapsed line, and by what the press does', () => {
  // Colour is what tells a caution band from a quiet figure, and a reader listening to the
  // bar gets none of it, so every figure has to be in the name.
  assert.equal(
    usageBar([CLAUDE, CODEX], NOW)?.name,
    'Claude, 10% of the 5-hour limit, 7% of the weekly limit. ' +
      'Codex, 38% of the 5-hour limit, 10% of the weekly limit. Press to show every limit.',
  );
  assert.equal(usageBar([CLAUDE], NOW)?.briefs[0].name, 'Claude, 10% of the 5-hour limit, 7% of the weekly limit');
});

test('an aged bar says its age out loud, and the moment behind it', () => {
  // The accessible name carries the reading time as well as its relative age.

  const bar = usageBar([usage({ windows: [reading({ readAt: NOW - 600_000 })] })], NOW);
  assert.ok(bar?.name.includes('updated 10m ago, 2:22 PM'), `the age is drawn and never said: ${bar?.name}`);
});

test('each line is announced by its label, its figure and both wordings of its reset', () => {
  // The hover is the one place the exact moment is drawn, and a reader listening to the line
  // reaches no hover, so the name carries it as well as the duration.
  const lines = usageBar([CLAUDE], NOW)?.groups[0].lines ?? [];
  assert.equal(lines[0].name, '5h, 10% used, resets in 4h, Friday 7:00 PM, 28 August');
  assert.equal(lines[2].name, 'Fable, 2% used, resets in 2d, Sunday 4:00 PM, 30 August');
  assert.ok(lines.every((line) => !line.resetsExact.includes('expected')));
});

test('the expected month boundary rolls from December into the next year', () => {
  assert.equal(nextMonthStartUtc(Date.UTC(2026, 11, 15, 12)), Date.UTC(2027, 0, 1) / 1000);
});

test('a reset is worded as how long is left, in the largest unit that fits', () => {
  assert.equal(resetWord(inHours(0.75), NOW).resets, 'resets in 45m');
  assert.equal(resetWord(inHours(3), NOW).resets, 'resets in 3h');
  assert.equal(resetWord(inHours(70), NOW).resets, 'resets in 2d');
  assert.equal(resetWord(null, NOW).resets, '');
});

test('a reset is rounded down, so the time it names is time the reader has', () => {
  // A minute short of five hours is four hours left. Rounding up would promise time that is
  // not there.
  assert.equal(resetWord(inHours(5) - 60, NOW).resets, 'resets in 4h');
  assert.equal(resetWord(inHours(1), NOW).resets, 'resets in 1h');
  assert.equal(resetWord(inHours(1) - 60, NOW).resets, 'resets in 59m');
  assert.equal(resetWord(inHours(24), NOW).resets, 'resets in 1d');
  assert.equal(resetWord(inHours(24) - 60, NOW).resets, 'resets in 23h');
});

test('a reset under a minute keeps the countdown compact', () => {
  assert.equal(resetWord(seconds(NOW + 59_000), NOW).resets, 'resets in <1m');
  assert.equal(resetWord(seconds(NOW + 60_000), NOW).resets, 'resets in 1m');
});

test('the exact moment carries the weekday, the clock and the date, and never a duration', () => {
  // A duration says how long is left and cannot be written into a calendar, so the hover
  // carries the moment itself.
  assert.equal(resetWord(at(2026, 8, 4, 16, 0), NOW).resetsExact, 'Friday 4:00 PM, 4 September');
  assert.equal(resetWord(inHours(3), NOW).resetsExact, 'Friday 5:32 PM, 28 August');
});

test('a reset the agent never named leaves both wordings empty together', () => {
  assert.deepEqual(resetWord(null, NOW), { resets: '', resetsExact: '' });
});

test('a window is named by how long its clock runs, whatever the wire called it', () => {
  assert.equal(windowWord('five_hour'), '5h');
  assert.equal(windowWord('seven_day'), '7d');
  // Unknown numeric window durations retain their formatted duration.

  assert.equal(windowWord('30_minute'), '30m');
  assert.equal(windowWord('60_minute'), '1h');
  assert.equal(windowWord('1440_minute'), '1d');
  assert.equal(windowWord('4320_minute'), '3d');
  // A length that rounds up to a full day of hours is a day, not 24 hours.
  assert.equal(windowWord('1439_minute'), '1d');
  assert.equal(windowWord('1410_minute'), '1d');
  assert.equal(windowWord('1409_minute'), '23h');
  assert.equal(windowWord('rolling_month'), 'rolling month');
  // A name that would find something on the prototype instead of in the table.
  assert.equal(windowWord('constructor'), 'constructor');
});

test('a reading of one limit leaves the others alone', () => {
  // Partial events replace only their named limit.

  const full = foldUsage(null, 'claude', {
    plan: 'max',
    readAt: NOW - 600_000,
    complete: true,
    spend: null,
    limits: [
      limit({ window: 'five_hour', utilization: 0.31 }),
      limit({ window: 'seven_day', utilization: 0.93, resetsAtSeconds: inHours(70) }),
    ],
  });
  const later = foldUsage(full, 'claude', limitReading(limit({ window: 'five_hour', utilization: 0.44 }), NOW));
  assert.equal(later.windows.length, 2, 'the untouched limit was dropped');
  const byName = new Map(later.windows.map((w) => [w.window, w]));
  assert.equal(byName.get('five_hour')?.utilization, 0.44);
  assert.equal(byName.get('five_hour')?.readAt, NOW, 'the replaced limit kept the old reading time');
  assert.equal(byName.get('seven_day')?.utilization, 0.93);
  assert.equal(byName.get('seven_day')?.readAt, NOW - 600_000, 'the untouched limit took a reading time it never had');
  // A partial event without a plan retains the existing plan.

  assert.equal(later.plan, 'max');
});

test('two limits on one clock are kept apart by the model each is scoped to', () => {
  const folded = foldUsage(null, 'claude', {
    plan: 'max',
    readAt: NOW,
    complete: true,
    spend: null,
    limits: [
      limit({ window: 'weekly_all', group: 'weekly', utilization: 0.07 }),
      limit({ window: 'weekly_scoped', group: 'weekly', scope: 'Fable', utilization: 0.02 }),
    ],
  });
  assert.equal(folded.windows.length, 2, 'the scoped weekly limit and the one over every model folded into one');
});

test('one clock an agent named two ways is folded into one limit', () => {
  // Equivalent window names fold into one limit.

  const full = foldUsage(null, 'claude', {
    plan: 'max',
    readAt: NOW - 600_000,
    complete: true,
    spend: null,
    limits: [limit({ window: 'session', group: 'session', utilization: 0.1 })],
  });
  const later = foldUsage(
    full,
    'claude',
    limitReading(limit({ window: 'five_hour', group: 'session', utilization: 0.44 }), NOW),
  );
  assert.equal(later.windows.length, 1);
  assert.equal(later.windows[0].utilization, 0.44);
});

test('a mid-turn limit keeps the cap, and a full reading replaces it', () => {
  const first = foldUsage(null, 'claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: spendReading({ readAt: NOW - 600_000 }),
    readAt: NOW - 600_000,
  });
  const withWindow = foldUsage(first, 'claude', limitReading(limit(), NOW));
  assert.equal(withWindow.spend?.usedMinor, 187519);
  assert.equal(withWindow.spend?.readAt, NOW - 600_000);

  const replacement = spendReading({ usedMinor: 190000, utilization: 0.95 });
  const newer = foldUsage(withWindow, 'claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: replacement,
    readAt: NOW,
  });
  assert.equal(newer.spend?.usedMinor, 190000);
  assert.equal(newer.spend?.readAt, NOW);
});

test('a complete account reading keeps the credit clock from a live event', () => {
  const reset = inHours(2);
  const event = foldUsage(null, 'claude', limitReading(limit(), NOW, reset));
  const account = foldUsage(event, 'claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: spendReading(),
    creditResetsAtSeconds: null,
    readAt: NOW + 1,
  });
  assert.equal(account.creditResetsAtSeconds, reset);
});

test('a complete reading with no cap clears the one previously held', () => {
  const first = foldUsage(null, 'claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: spendReading(),
    readAt: NOW,
  });
  const cleared = foldUsage(first, 'claude', {
    plan: 'max',
    limits: [limit()],
    complete: true,
    spend: null,
    readAt: NOW + 1,
  });
  assert.equal(cleared.spend, null);
  assert.equal(cleared.checkedAt, NOW + 1);
});

test('a complete cap-only reading clears account windows but keeps a live event window', () => {
  const max = foldUsage(null, 'claude', {
    plan: 'max',
    limits: [limit({ window: 'five_hour' }), limit({ window: 'seven_day', resetsAtSeconds: inHours(70) })],
    complete: true,
    spend: null,
    readAt: NOW,
  });
  const live = foldUsage(
    max,
    'claude',
    limitReading(limit({ window: 'five_hour', utilization: 0.44, resetsAtSeconds: inHours(4) }), NOW + 1),
  );
  const enterprise = foldUsage(live, 'claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: spendReading(),
    readAt: NOW + 2,
  });
  assert.deepEqual(
    enterprise.windows.map((window) => ({
      window: window.window,
      utilization: window.utilization,
      resetsAtSeconds: window.resetsAtSeconds,
    })),
    [
      {
        window: 'five_hour',
        utilization: 0.44,
        resetsAtSeconds: inHours(4),
      },
    ],
  );
  assert.equal(enterprise.spend?.usedMinor, 187519);
});

test('a complete account read removes an unmatched unscoped live window', () => {
  const account = foldUsage(null, 'codex', {
    plan: 'pro',
    limits: [limit({ window: 'seven_day', group: 'weekly', utilization: 0.3, resetsAtSeconds: inHours(70) })],
    complete: true,
    spend: null,
    readAt: NOW - 600_000,
  });
  const corrupted = foldUsage(
    account,
    'codex',
    limitReading(
      limit({ window: 'five_hour', group: 'session', utilization: 0, resetsAtSeconds: inHours(4) }),
      NOW - 300_000,
    ),
  );
  const repaired = foldUsage(corrupted, 'codex', {
    plan: 'pro',
    limits: [limit({ window: 'seven_day', group: 'weekly', utilization: 0.31, resetsAtSeconds: inHours(70) })],
    complete: true,
    spend: null,
    readAt: NOW,
  });

  assert.deepEqual(
    repaired.windows.map((window) => [window.group, window.scope, window.utilization]),
    [['weekly', '', 0.31]],
  );
  assert.deepEqual(
    usageBar([repaired], NOW)?.briefs[0].figures.map((figure) => [figure.percent, figure.unit]),
    [[31, '7d']],
  );
});

test('named Codex live buckets stay scoped after an account refresh but stay out of the usage bar', () => {
  const account = foldUsage(null, 'codex', {
    plan: 'pro',
    limits: [limit({ window: 'seven_day', group: 'weekly', utilization: 0.31, resetsAtSeconds: inHours(70) })],
    complete: true,
    spend: null,
    readAt: NOW - 1,
  });
  const spark = foldUsage(
    account,
    'codex',
    limitReading(
      limit({
        window: 'five_hour',
        group: 'session',
        scope: 'GPT-5.3-Codex-Spark',
        utilization: 0,
        resetsAtSeconds: inHours(4),
      }),
      NOW,
    ),
  );
  const sparkOnBothClocks = foldUsage(
    spark,
    'codex',
    limitReading(
      limit({
        window: 'seven_day',
        group: 'weekly',
        scope: 'GPT-5.3-Codex-Spark',
        utilization: 0.08,
        resetsAtSeconds: inHours(70),
      }),
      NOW + 1,
    ),
  );
  const refreshed = foldUsage(sparkOnBothClocks, 'codex', {
    plan: 'pro',
    limits: [limit({ window: 'seven_day', group: 'weekly', utilization: 0.31, resetsAtSeconds: inHours(70) })],
    complete: true,
    spend: null,
    readAt: NOW + 1,
  });
  const bar = usageBar([refreshed], NOW + 1);

  assert.deepEqual(refreshed.windows.map((window) => `${window.window}:${window.scope}`).sort(), [
    'five_hour:GPT-5.3-Codex-Spark',
    'seven_day:',
    'seven_day:GPT-5.3-Codex-Spark',
  ]);
  assert.deepEqual(
    bar?.briefs[0].figures.map((figure) => [figure.percent, figure.unit]),
    [[31, '7d']],
  );
  assert.deepEqual(
    bar?.groups[0].lines.map((line) => [line.label, line.percent]),
    [['7d', 31]],
  );
  assert.ok(!bar?.groups[0].lines.some((line) => line.label === 'GPT-5.3-Codex-Spark'));
});

test('the cap reads last after every rate window', () => {
  const bar = usageBar([usage({ ...CLAUDE, spend: spendReading() })], NOW);
  assert.deepEqual(
    bar?.groups[0].lines.map((line) => line.label),
    ['5h', '7d', 'Fable', 'Credits'],
  );
  assert.deepEqual(
    bar?.briefs[0].figures.map((figure) => figure.unit),
    ['5h', '7d', 'credits'],
  );
});

test('the bar draws every agent the folder uses, in the offered order', () => {
  // Show usage for every agent with folder readings, independently of the selected session.

  const bar = usageBar([CODEX, CLAUDE], NOW);
  assert.deepEqual(
    bar?.briefs.map((b) => b.agent),
    ['claude', 'codex'],
  );
  assert.deepEqual(
    bar?.groups.map((g) => g.agent),
    ['claude', 'codex'],
  );
  // An agent without a reading adds no usage group.
  assert.deepEqual(
    usageBar([CLAUDE], NOW)?.groups.map((g) => g.agent),
    ['claude'],
  );
});

test('the book records complete and live readings before it folds them', () => {
  const recorded: { agent: string; complete: boolean }[] = [];
  const book = new UsageBook([], (agent, value) => recorded.push({ agent, complete: value.complete }));
  book.note('claude', { plan: 'max', limits: [limit()], complete: true, spend: null, readAt: NOW });
  book.note('codex', limitReading(limit(), NOW + 1));
  assert.deepEqual(recorded, [
    { agent: 'claude', complete: true },
    { agent: 'codex', complete: false },
  ]);
});

test('recorder callback failures preserve current complete and live figures and persistence values', () => {
  const book = new UsageBook([], () => {
    throw new Error('history unavailable');
  });
  book.noteSilent('claude');
  assert.doesNotThrow(() =>
    book.note('claude', { plan: 'max', limits: [limit()], complete: true, spend: null, readAt: NOW }),
  );
  assert.doesNotThrow(() => book.note('codex', limitReading(limit(), NOW + 1)));
  assert.equal(book.usages().length, 2);
  assert.equal(book.usages()[0].checkedAt, NOW);
  assert.equal(book.bar(NOW)?.groups.length, 2);
  assert.deepEqual(book.toAsk(['claude'], NOW, false), []);
});

test('a refresh asks only for what has gone stale, and a press asks for everything', () => {
  const book = new UsageBook();
  // Nothing read yet: both are worth asking.
  assert.deepEqual(book.toAsk(USAGE_AGENT_ORDER, NOW, false), ['claude', 'codex']);
  book.note('claude', { plan: 'max', limits: [limit()], complete: true, spend: null, readAt: NOW });
  assert.deepEqual(
    book.toAsk(USAGE_AGENT_ORDER, NOW, false),
    ['codex'],
    'a figure read this instant was asked for again, which is a process start for nothing',
  );
  assert.deepEqual(book.toAsk(USAGE_AGENT_ORDER, NOW + USAGE_FRESH_MS + 1, false), ['claude', 'codex']);
  // The press means now, whatever is on screen.
  assert.deepEqual(book.toAsk(USAGE_AGENT_ORDER, NOW, true), ['claude', 'codex']);
});

test('a fresh cap alone prevents another read until it ages', () => {
  const book = new UsageBook();
  book.note('claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: spendReading(),
    readAt: NOW,
  });
  assert.deepEqual(book.toAsk(['claude'], NOW, false), []);
  assert.deepEqual(book.toAsk(['claude'], NOW + USAGE_FRESH_MS + 1, false), ['claude']);
});

test('an idle cap repaints at the month boundary before its reset wording expires', () => {
  const book = new UsageBook([
    usage({
      plan: 'enterprise',
      windows: [],
      spend: spendReading(),
      checkedAt: NOW,
    }),
  ]);
  const boundary = nextMonthStartUtc(NOW);
  const before = book.bar(NOW)?.groups[0].lines[0];
  assert.ok(before);
  assert.equal(book.nextReset(NOW), boundary);
  const after = book.bar(boundary * 1000 + 1)?.groups[0].lines[0];
  assert.ok(after);
  assert.notEqual(after.resetsExact, before.resetsExact);
  assert.equal(book.nextReset(boundary * 1000 + 1), nextMonthStartUtc(boundary * 1000 + 1));
});

test('a fresh live event does not hide that the complete account reading is stale', () => {
  const book = new UsageBook();
  book.note('claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: spendReading({ readAt: NOW - 600_000 }),
    readAt: NOW - 600_000,
  });
  book.note('claude', limitReading(limit({ utilization: 0.44, resetsAtSeconds: inHours(4) }), NOW));
  assert.deepEqual(book.toAsk(['claude'], NOW, false), ['claude']);
});

test('the bar age describes the oldest figure it displays', () => {
  const book = new UsageBook();
  book.note('claude', {
    plan: 'enterprise',
    limits: [],
    complete: true,
    spend: spendReading({ readAt: NOW - 600_000 }),
    readAt: NOW - 600_000,
  });
  book.note('claude', limitReading(limit({ utilization: 0.44, resetsAtSeconds: inHours(4) }), NOW));
  assert.equal(book.bar(NOW)?.age, 'updated 10m ago');
});

test('an agent that could not answer is not asked again until the reader asks', () => {
  const book = new UsageBook();
  book.noteSilent('codex');
  assert.deepEqual(
    book.toAsk(USAGE_AGENT_ORDER, NOW, false),
    ['claude'],
    'a machine without one of the CLIs pays a failed process start on every glance at the panel',
  );
  // An explicit refresh clears the failed-read state.
  assert.deepEqual(book.toAsk(['codex'], NOW, true), ['codex']);
  assert.deepEqual(book.toAsk(USAGE_AGENT_ORDER, NOW, false), ['claude', 'codex']);
});

test('the book keeps the last figure an agent gave, and grows its age by itself', () => {
  const book = new UsageBook();
  book.note('claude', { plan: 'max', limits: [limit()], complete: true, spend: null, readAt: NOW });
  assert.equal(book.bar(NOW)?.age, '');
  // Calculate age from the draw clock even when no new reading arrives.

  assert.equal(book.bar(NOW + USAGE_FRESH_MS + 1000)?.age, 'updated 2m ago');
});

test('a restored live reset survives reload and leaves the bar after its reset time', () => {
  const reset = inHours(4);
  const book = new UsageBook([
    usage({
      windows: [reading({ source: 'event', resetsAtSeconds: reset })],
      checkedAt: NOW,
    }),
  ]);
  assert.equal(book.bar(NOW)?.groups[0].lines[0].resets, 'resets in 4h');
  assert.equal(book.nextReset(NOW), reset);
  assert.equal(book.bar(reset * 1000 + 1), null);
  assert.equal(book.nextReset(reset * 1000 + 1), null);
});

test('the credit clock schedules the credits row without an overage window', () => {
  const reset = inHours(2);
  const book = new UsageBook([
    usage({
      plan: 'enterprise',
      windows: [],
      spend: spendReading(),
      creditResetsAtSeconds: reset,
    }),
  ]);
  assert.equal(book.nextReset(NOW), reset);
});

test('the model bucket sets no repaint timer of its own', () => {
  // The bucket resets first, and a repaint at its reset changes nothing on screen. The week
  // beside it is the next reset the bar has anything to redraw for.
  const book = new UsageBook([
    usage({
      windows: [MODEL_BUCKET, reading({ source: 'event', resetsAtSeconds: inHours(96) })],
      checkedAt: NOW,
    }),
  ]);
  assert.equal(book.nextReset(NOW), inHours(96));
});

test('clearing remembered usage removes every figure and reset', () => {
  const book = new UsageBook([CLAUDE]);
  book.noteSilent('codex');
  book.clear();
  assert.deepEqual(book.usages(), []);
  assert.equal(book.bar(NOW), null);
  assert.equal(book.nextReset(NOW), null);
  assert.deepEqual(book.toAsk(['claude', 'codex'], NOW, false), ['claude', 'codex']);
});

test('the reset timer repaints at the reset and clamps delays Node cannot hold', () => {
  let callback: UsageTimerCallback | null = null;
  let delay = -1;
  let cleared = 0;
  const timer = new UsageResetTimer({
    set: (run, wait) => {
      callback = run;
      delay = wait;
      return 1;
    },
    clear: () => {
      cleared += 1;
    },
  });
  let repaints = 0;
  timer.schedule(inHours(4), NOW, () => {
    repaints += 1;
  });
  assert.equal(delay, 4 * 3600_000 + 1);
  assert.ok(callback);
  void (callback as UsageTimerCallback)();
  assert.equal(repaints, 1);

  timer.schedule(seconds(NOW + 40 * 24 * 3600_000), NOW, () => {
    repaints += 1;
  });
  assert.equal(delay, MAX_USAGE_RESET_DELAY_MS);
  timer.dispose();
  assert.equal(cleared, 1);
});

test('the usage write queue continues after a rejected write and drains the last write', async () => {
  const queue = new UsageWriteQueue();
  const order: string[] = [];
  let release: () => void = () => {
    throw new Error('the queued write did not start');
  };
  void queue.write(() => {
    order.push('rejected');
    return Promise.reject(new Error('storage unavailable'));
  });
  void queue.write(
    () =>
      new Promise<void>((resolve) => {
        order.push('saved');
        release = resolve;
      }),
  );
  let drained = false;
  const done = queue.drain().then(() => {
    drained = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['rejected', 'saved']);
  assert.equal(drained, false);
  release();
  await done;
  assert.equal(drained, true);
});

test('the first look after a reload counts nothing, so opening a window pays no reads', () => {
  // The first completed-turn scan initializes its seen set without starting additional usage reads.

  const first = agentsWithNewTurns(new Set(), [
    { id: 'a', agent: 'claude', finished: true },
    { id: 'b', agent: 'codex', finished: true },
  ]);
  assert.deepEqual(first.agents, []);
  assert.deepEqual([...first.seen].sort(), ['a', 'b'], 'a primed look forgot what it had already seen');
  // And the next look names only what arrived after it.
  const second = agentsWithNewTurns(first.seen, [
    { id: 'a', agent: 'claude', finished: true },
    { id: 'b', agent: 'codex', finished: true },
    { id: 'c', agent: 'codex', finished: true },
  ]);
  assert.deepEqual(second.agents, ['codex']);
});

test('a turn still running is counted when it finishes, and not before', () => {
  const seen = new Set(['a']);
  const running = agentsWithNewTurns(seen, [
    { id: 'a', agent: 'claude', finished: true },
    { id: 'b', agent: 'codex', finished: false },
  ]);
  assert.deepEqual(running.agents, []);
  assert.ok(!running.seen.has('b'), 'an unfinished turn was counted, so it can never be counted again');
  const done = agentsWithNewTurns(running.seen, [{ id: 'b', agent: 'codex', finished: true }]);
  assert.deepEqual(done.agents, ['codex']);
});

test('an agent that finished several turns is named once, in the offered order', () => {
  const { agents } = agentsWithNewTurns(new Set(['old']), [
    { id: 'a', agent: 'codex', finished: true },
    { id: 'b', agent: 'codex', finished: true },
    { id: 'c', agent: 'claude', finished: true },
    { id: 'd', agent: 'codex', finished: true },
  ]);
  assert.deepEqual(agents, ['claude', 'codex']);
});

test('activation restores only the usage snapshot for the confirmed login', () => {
  const current = usageAccountKey('fixture-current', 'fixture-org')!;
  const other = usageAccountKey('fixture-other', 'fixture-org')!;
  for (const saved of [current, other, undefined]) {
    const book = new UsageBook([{ ...CLAUDE, accountKey: saved }], undefined, { claude: 'default' });
    assert.equal(book.bar(NOW), null);
    book.setAccount('claude', current);
    assert.deepEqual(book.bar(NOW)?.groups.map(({ agent }) => agent) ?? [], saved === current ? ['claude'] : []);
    assert.equal(book.snapshot()[0]?.accountKey, saved === current ? current : undefined);
  }
});

test('a matching account in another configuration folder reaches the usage bar', () => {
  const key = usageAccountKey('fixture-user', 'fixture-org');
  const book = new UsageBook([], undefined, { claude: 'default' });
  book.setAccount('claude', key);
  assert.equal(book.admit('claude', { folder: '/fixture/.claude', key }, limitReading(limit(), NOW)), true);
  assert.equal(book.bar(NOW)?.groups[0].agent, 'claude');
});

test('unidentified Claude readings stay in the window with the same configuration folder', () => {
  const book = new UsageBook([], undefined, { claude: 'default' });
  const reading = limitReading(limit(), NOW);
  assert.equal(book.admit('claude', { folder: '/fixture/.claude', key: null }, reading), false);
  assert.equal(book.admit('claude', { folder: 'default', key: null }, reading), true);
  assert.ok(book.bar(NOW)?.groups[0].lines.length);
  assert.deepEqual(book.snapshot(), []);
});

test('a partial Claude reading keeps the confirmed heading until a complete reading supplies its plan', () => {
  const partial = foldUsage(null, 'claude', limitReading(limit(), NOW));
  const tier = 'default_claude_max_20x';
  assert.equal(usageBar(withClaudeProfile([partial], tier, true), NOW)?.groups[0].plan, 'Ultra plan');
  assert.equal(
    usageBar(withClaudeProfile([{ ...partial, plan: 'team' }], tier, true), NOW)?.groups[0].plan,
    'Team plan',
  );
});

test('an obsolete idle failure leaves automatic reads available for the new login', () => {
  const old = usageAccountKey('fixture-old', 'fixture-org');
  const current = usageAccountKey('fixture-current', 'fixture-org');
  const book = new UsageBook([], undefined, { claude: 'default' });
  book.setAccount('claude', old);
  book.setAccount('claude', current);
  const result = book.finishRead(
    'claude',
    { account: { folder: 'default', key: old }, reading: null },
    1,
    'Read failed',
  );
  assert.equal(result.phase, 'empty');
  assert.deepEqual(book.toAsk(['claude'], NOW, false), ['claude']);
});

test('a refused source retains its refresh phase and leaves the current source eligible', () => {
  const key = usageAccountKey('fixture-workspace', 'fixture-person');
  const book = new UsageBook([], undefined, { codex: 'default' });
  book.setAccount('codex', key);
  const rev = book.beginDiscovery('codex', 2);
  book.resolveDiscovery('codex', 2, rev, true);
  const answer = { account: { folder: 'default', key }, reading: limitReading(limit(), NOW) };
  assert.deepEqual(book.finishRead('codex', answer, 1), { phase: 'empty', detail: '' });
  assert.deepEqual(book.toAsk(['codex'], NOW, false), ['codex']);
  book.resolveDiscovery('codex', 2, rev, false);
  assert.deepEqual(book.finishRead('codex', answer, 1), { phase: 'excluded', detail: '' });
});

async function sharedHome(): Promise<string> {
  return fs.realpath(tempDir('shared-usage-'));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const sharedAccount = { folder: 'default', key: usageAccountKey('fixture-account', 'fixture-org')! };

function sharedBook(agent: string, store?: SharedUsageFile) {
  const history = vi.fn<(agent: string, reading: UsageReading) => void>();
  const book = new UsageBook([], history, { [agent]: sharedAccount.folder }, (figures, identity) =>
    store?.write(figures, identity, () => book.accountKey(agent) === identity.key),
  );
  book.setAccount(agent, sharedAccount.key);
  return { book, history };
}

function sharingWindow(...args: ConstructorParameters<typeof SharedUsageWindow>): SharedUsageWindow {
  const window = new SharedUsageWindow(...args);
  onTestFinished(() => window.closed());
  return window;
}

function sharedWindowSetup(store: SharedUsageFile, agent: string, now = () => NOW, timers?: UsageTimerHost) {
  const login = new UsageLoginChecks();
  const history = vi.fn<(agent: string, reading: UsageReading) => void>();
  const book = new UsageBook(
    [],
    history,
    { [agent]: sharedAccount.folder },
    (usage, account) => window.write(usage, account),
    undefined,
    now,
  );
  const window = sharingWindow(store, book, { now, timers, configs: { [agent]: sharedAccount.folder }, login });
  book.setAccount(agent, sharedAccount.key);
  return { book, window, history, login };
}

function sharedUsageClock() {
  let now = NOW;
  const scheduled = new Map<UsageTimerCallback, number>();
  const timers: UsageTimerHost = {
    set: (callback, delay) => {
      scheduled.set(callback, now + delay);
      return callback;
    },
    clear: (timer) => scheduled.delete(timer as UsageTimerCallback),
  };
  return {
    now: () => now,
    pending: () => scheduled.size,
    timers,
    async tick() {
      now += SHARED_USAGE_POLL_MS;
      for (const [callback, due] of [...scheduled]) {
        assert.equal(due, now);
        scheduled.delete(callback);
        await Promise.resolve(callback());
      }
    },
  };
}

test('a reading taken in one window reaches another window without replacing newer figures', async () => {
  const home = await sharedHome();
  const files = new SharedUsageFile(home);
  const { book: first } = sharedBook('claude', files);
  const { book: second, history } = sharedBook('claude');
  first.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.75 }), NOW));
  await files.drain();
  const receiving = sharingWindow(new SharedUsageFile(home), second, { now: () => NOW });
  await receiving.check(true);
  assert.equal(second.bar(NOW)?.groups[0]?.lines[0]?.percent, 75);
  assert.equal(history.mock.calls.length, 0);
  second.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.9 }), NOW + 1));
  await receiving.check(true);
  assert.equal(second.bar(NOW + 1)?.groups[0]?.lines[0]?.percent, 90);
});

test('overlapping window writes retain the newest reading for each limit', async () => {
  const home = await sharedHome();
  const reachedRename = deferred<void>();
  const allowRename = deferred<void>();
  const firstFile = new SharedUsageFile(home, {
    ...fs,
    rename: async (from, to) => {
      if (String(to).endsWith('.json')) {
        reachedRename.resolve();
        await allowRename.promise;
      }
      await fs.rename(from, to);
    },
  });
  const secondFile = new SharedUsageFile(home);
  const first = sharedWindowSetup(firstFile, 'claude');
  const second = sharedWindowSetup(secondFile, 'claude');
  const read = (book: UsageBook, session: number, week: number) => {
    book.admit('claude', sharedAccount, limitReading(limit({ window: 'five_hour' }), NOW + session));
    book.admit('claude', sharedAccount, limitReading(limit({ window: 'seven_day' }), NOW + week));
  };
  // The first rename pauses after its final check. The other window checks its own write before the first rename.
  read(first.book, 8, 2);
  await reachedRename.promise;
  read(second.book, 3, 9);
  await secondFile.drain();
  allowRename.resolve();
  await firstFile.drain();
  await second.window.check(true);
  await secondFile.drain();
  await first.window.check(true);
  await firstFile.drain();
  const stamp = await firstFile.stamp();
  const writes = vi.spyOn(firstFile, 'write');
  await first.window.check();
  await second.window.check();
  await Promise.all([firstFile.drain(), secondFile.drain()]);
  for (const { book } of [first, second]) {
    assert.deepEqual(
      book.usages()[0]?.windows.map(({ readAt }) => readAt),
      [NOW + 8, NOW + 9],
    );
  }
  assert.equal(writes.mock.calls.length, 0);
  assert.equal(await firstFile.stamp(), stamp);
});

test('a partial live event shares every retained limit and the credit cap', async () => {
  const home = await sharedHome();
  const store = new SharedUsageFile(home);
  const { book: first } = sharedBook('claude', store);
  const { book: second } = sharedBook('claude');
  const complete = { plan: 'max', limits: CLAUDE.windows, complete: true, spend: spendReading(), readAt: NOW };
  assert.equal(first.finishRead('claude', { account: sharedAccount, reading: complete }, 1).phase, 'success');
  first.admit('claude', sharedAccount, limitReading(limit({ group: 'session', utilization: 0.8 }), NOW + 1));
  await store.drain();
  await sharingWindow(new SharedUsageFile(home), second).check(true);
  assert.deepEqual(
    second.usages()[0]?.windows.map(({ utilization }) => utilization),
    [0.07, 0.02, 0.8],
  );
  assert.equal(second.usages()[0]?.spend?.usedMinor, complete.spend.usedMinor);
  assert.equal(second.bar(NOW + 3 * 60_000)?.age, 'updated 3m ago');
});

test('a complete reading removes an older limit in both windows and keeps the scoped event', async () => {
  const home = await sharedHome();
  const firstFile = new SharedUsageFile(home);
  const secondFile = new SharedUsageFile(home);
  const first = sharedWindowSetup(firstFile, 'claude');
  const second = sharedWindowSetup(secondFile, 'claude');
  const complete = { plan: 'max', complete: true, spend: null, limits: [limit()], readAt: NOW };
  const old = NOW - 13 * 3600_000;
  first.book.admit('claude', sharedAccount, { ...complete, readAt: old, limits: [limit({ window: 'seven_day' })] });
  first.book.admit('claude', sharedAccount, limitReading(limit({ window: 'seven_day', scope: 'Fable' }), old));
  await firstFile.drain();
  await second.window.check(true);
  second.book.admit('claude', sharedAccount, complete);
  await secondFile.drain();
  await first.window.check(true);
  first.book.admit('claude', sharedAccount, limitReading(limit({ window: 'seven_day' }), old));
  await firstFile.drain();
  await second.window.check(true);
  for (const { book } of [first, second]) {
    assert.deepEqual(
      book.usages()[0]?.windows.map(({ window, scope }) => [window, scope]),
      [
        ['seven_day', 'Fable'],
        ['five_hour', ''],
      ],
    );
  }
  const cap = { ...complete, readAt: NOW + 2, limits: [], spend: spendReading({ usedMinor: -50, utilization: -0.01 }) };
  first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.9 }), NOW + 1));
  await firstFile.drain();
  await second.window.check(true);
  second.book.admit('claude', sharedAccount, cap);
  await secondFile.drain();
  await first.window.check(true);
  for (const { book } of [first, second]) {
    assert.equal(book.usages()[0]?.windows.find(({ window }) => window === 'five_hour')?.utilization, 0.9);
    assert.equal(book.usages()[0]?.spend?.usedMinor, -50);
  }
});

test('a delayed local event leaves the newer imported limit on screen and an equal local time wins', async () => {
  const home = await sharedHome();
  const firstFile = new SharedUsageFile(home);
  const first = sharedWindowSetup(firstFile, 'claude');
  const second = sharedWindowSetup(new SharedUsageFile(home), 'claude');
  first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.7 }), NOW));
  await firstFile.drain();
  await second.window.check(true);
  second.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.1 }), NOW - 1));
  assert.equal(second.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 70);
  second.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.9 }), NOW));
  assert.equal(second.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 90);
});

test('failed or superseded login checks unblock sharing after the current revision settles', async () => {
  const home = await sharedHome();
  const store = new SharedUsageFile(home);
  const first = sharedWindowSetup(store, 'codex');
  const second = sharedWindowSetup(new SharedUsageFile(home), 'codex');
  const oldCheck = deferred<void>();
  const currentCheck = deferred<void>();
  const obsolete = first.login.run('codex', () => oldCheck.promise);
  const current = first.login.run('codex', async () => {
    await currentCheck.promise;
    throw new Error('Login check interrupted');
  });
  seedCodex(first.book, NOW);
  oldCheck.resolve();
  await obsolete;
  await first.window.check(true);
  await store.drain();
  await second.window.check(true);
  assert.equal(second.book.bar(NOW), null);
  currentCheck.resolve();
  await current;
  await first.window.check(true);
  await store.drain();
  await second.window.check(true);
  assert.equal(second.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 45);
  assert.equal(first.book.accountKey('codex'), sharedAccount.key);
});

test('a same-account Claude login rewrite during a write repairs the missing figure on the next check', async () => {
  const home = await sharedHome();
  const writing = deferred<void>();
  const continueWrite = deferred<void>();
  const loginChecked = deferred<void>();
  const firstFile = new SharedUsageFile(home, {
    ...fs,
    open: async (...args) => {
      const handle = await fs.open(...args);
      if (String(args[0]).endsWith('.tmp')) {
        writing.resolve();
        await continueWrite.promise;
      }
      return handle;
    },
  });
  const first = sharedWindowSetup(firstFile, 'claude');
  const second = sharedWindowSetup(new SharedUsageFile(home), 'claude');
  first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.6 }), NOW));
  await writing.promise;
  const checkingLogin = first.login.run('claude', () => loginChecked.promise);
  continueWrite.resolve();
  await firstFile.drain();
  await second.window.check(true);
  assert.equal(second.book.bar(NOW), null);
  loginChecked.resolve();
  await checkingLogin;
  await firstFile.drain();
  await second.window.check();
  assert.equal(second.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 60);
});

test('a hidden window republishes its figure after another write overtakes it', async () => {
  const home = await sharedHome();
  const clock = sharedUsageClock();
  const reachedRename = deferred<void>();
  const allowRename = deferred<void>();
  const firstFile = new SharedUsageFile(home, fs, clock.now);
  const secondFile = new SharedUsageFile(home, {
    ...fs,
    rename: async (from, to) => {
      reachedRename.resolve();
      await allowRename.promise;
      await fs.rename(from, to);
    },
  });
  const first = sharedWindowSetup(firstFile, 'claude', clock.now, clock.timers);
  const second = sharedWindowSetup(secondFile, 'claude', clock.now);
  second.book.admit('claude', sharedAccount, limitReading(limit({ window: 'seven_day' }), NOW));
  await reachedRename.promise;
  try {
    first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.8 }), NOW));
    await firstFile.drain();
  } finally {
    allowRename.resolve();
  }
  await secondFile.drain();
  await second.window.check(true);
  assert.deepEqual(
    second.book.usages()[0]?.windows.map(({ window }) => window),
    ['seven_day'],
  );
  await clock.tick();
  await firstFile.drain();
  await second.window.check(true);
  assert.equal(second.book.usages()[0]?.windows.find(({ window }) => window === 'five_hour')?.utilization, 0.8);
  assert.deepEqual(
    first.book.usages()[0]?.windows.map(({ window }) => window),
    ['five_hour'],
  );
  await clock.tick();
  assert.equal(clock.pending(), 0);
  first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.9 }), clock.now()));
  await firstFile.drain();
  assert.equal(clock.pending(), 1);
  first.window.dispose();
  assert.equal(clock.pending(), 0);
});

test('a refused shared read preserves the file and a later scan repairs it after the refusal ends', async () => {
  const home = await sharedHome();
  const reader = new SharedUsageFile(home);
  const second = sharedWindowSetup(reader, 'claude');
  const file = path.join(reader.directory, sharedUsageLocation('claude', 'default').name);
  second.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.2 }), NOW - 1));
  await reader.drain();
  const before = await fs.readFile(file, 'utf8');
  let refused = true;
  const writer = new SharedUsageFile(home, {
    ...fs,
    open: async (...args) => {
      if (refused && args[0] === file) throw Object.assign(new Error('Read refused'), { code: 'EIO' });
      return fs.open(...args);
    },
  });
  const first = sharedWindowSetup(writer, 'claude');
  first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.7 }), NOW));
  await writer.drain();
  assert.equal(await fs.readFile(file, 'utf8'), before);
  refused = false;
  const later = JSON.stringify({ ...JSON.parse(before), version: 2 });
  await fs.writeFile(file, later);
  await first.window.check(true);
  await writer.drain();
  assert.equal(await fs.readFile(file, 'utf8'), later);
  for (const damaged of ['{"version":1', ' '.repeat(64 * 1024 + 1)]) {
    await fs.writeFile(file, damaged);
    await first.window.check(true);
    await writer.drain();
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).usage.windows[0].utilization, 0.7);
  }
  await second.window.check(true);
  assert.equal(second.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 70);
});

test('a hidden window coalesces failed writes and stops after three repair checks', async () => {
  const home = await sharedHome();
  const clock = sharedUsageClock();
  let refused = true;
  const rename = vi.fn<typeof fs.rename>(async (from, to) => {
    if (refused) throw new Error('Rename failed');
    await fs.rename(from, to);
  });
  const store = new SharedUsageFile(home, { ...fs, rename }, clock.now);
  const first = sharedWindowSetup(store, 'claude', clock.now, clock.timers);
  const second = sharedWindowSetup(new SharedUsageFile(home), 'claude', clock.now);
  for (const value of [0.23, 0.31]) {
    first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: value }), clock.now()));
    await store.drain();
  }
  assert.equal(clock.pending(), 1);
  for (let check = 0; check < 3; check++) {
    await clock.tick();
    await store.drain();
  }
  assert.equal(rename.mock.calls.length, 5);
  assert.equal(clock.pending(), 0);
  await second.window.check(true);
  assert.equal(second.book.bar(NOW), null);
  first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.8 }), clock.now()));
  await store.drain();
  refused = false;
  await clock.tick();
  await store.drain();
  await second.window.check(true);
  assert.equal(second.book.bar(clock.now())?.groups[0]?.lines[0]?.percent, 80);
  await clock.tick();
  assert.equal(clock.pending(), 0);
  assert.equal(rename.mock.calls.length, 7);
});

test('live events keep only the running write and the newest waiting figures per file', async () => {
  const home = await sharedHome();
  const writing = deferred<void>();
  const resume = deferred<void>();
  const rename = vi.fn<typeof fs.rename>(async (from, to) => {
    writing.resolve();
    await resume.promise;
    await fs.rename(from, to);
  });
  const store = new SharedUsageFile(home, { ...fs, rename });
  const first = sharedWindowSetup(store, 'claude');
  const second = sharedWindowSetup(new SharedUsageFile(home), 'claude');
  first.book.admit('claude', sharedAccount, limitReading(limit(), NOW));
  await writing.promise;
  for (const value of [0.45, 0.6, 0.7, 0.8]) {
    first.book.admit('claude', sharedAccount, limitReading(limit({ utilization: value }), NOW + value * 100));
  }
  resume.resolve();
  await store.drain();
  await second.window.check(true);
  assert.equal(second.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 80);
  assert.equal(rename.mock.calls.length, 2);
});

test('a future clock cannot replace figures or block a current claim', async () => {
  const home = await sharedHome();
  let ahead = NOW + 3600_000;
  const fastFile = new SharedUsageFile(home, fs, () => ahead);
  const first = sharedWindowSetup(fastFile, 'codex', () => ahead);
  const normalFile = new SharedUsageFile(home, fs, () => NOW);
  const second = sharedWindowSetup(normalFile, 'codex');
  seedCodex(first.book, ahead);
  await fastFile.drain();
  const futureClaim = await fastFile.claim(
    sharedAccount.key,
    () => ahead,
    () => true,
  );
  assert.ok(futureClaim.release);
  await second.window.check(true);
  assert.equal(second.book.bar(NOW), null);
  assert.equal(second.book.admit('codex', sharedAccount, limitReading(limit(), ahead)), false);
  seedCodex(second.book, NOW);
  await normalFile.drain();
  const claim = await normalFile.claim(
    sharedAccount.key,
    () => NOW,
    () => true,
  );
  assert.ok(claim.release);
  await claim.release();
  ahead = NOW;
  assert.equal(first.book.bar(NOW), null);
  await first.window.check(true);
  assert.equal(first.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 45);
});

test('cancelling Reset Panel State preserves figures, the reset timer and the import cutoff', async () => {
  const home = await sharedHome();
  const store = new SharedUsageFile(home);
  const first = sharedWindowSetup(store, 'claude');
  const second = sharedWindowSetup(new SharedUsageFile(home), 'claude');
  const timers = { set: vi.fn<() => number>(() => 1), clear: vi.fn<() => void>() };
  const saveReset = vi.fn<(at: number) => Promise<void>>(async () => {});
  const publication = new UsagePublication(
    second.book,
    new UsageResetTimer(timers),
    () => {},
    () => {},
    () => NOW,
  );
  first.book.admit('claude', sharedAccount, limitReading(limit(), NOW - 1));
  await store.drain();
  await second.window.check(true);
  publication.schedule();
  await publication.reset(async () => false, saveReset);
  assert.equal(second.book.bar(NOW)?.groups[0]?.lines[0]?.percent, 31);
  assert.equal(timers.clear.mock.calls.length, 0);
  assert.equal(saveReset.mock.calls.length, 0);
  await publication.reset(async () => true, saveReset);
  await second.window.check(true);
  assert.equal(second.book.bar(NOW), null);
  assert.equal(timers.clear.mock.calls.length, 1);
  assert.deepEqual(saveReset.mock.calls, [[NOW]]);
});

test.each(['open', 'reloaded'])('a %s window shows current figures after a reset under a fast clock', (state) => {
  const resetAt = NOW + 3600_000;
  const folders = { claude: sharedAccount.folder };
  const snapshot = { ...CLAUDE, accountKey: sharedAccount.key };
  let now = state === 'open' ? resetAt : NOW;
  const book = new UsageBook(
    [snapshot],
    undefined,
    folders,
    undefined,
    state === 'reloaded' ? resetAt : undefined,
    () => now,
  );
  book.setAccount('claude', sharedAccount.key);
  if (state === 'open') {
    book.clear(now);
    now = NOW;
    book.admit('claude', sharedAccount, limitReading(limit(), now));
  }
  assert.ok(book.bar(now)?.groups[0]?.lines.length);
  assert.equal(book.snapshot()[0]?.accountKey, sharedAccount.key);
});

test('a focus scan waiting behind another scan does not run after the window closes', async () => {
  const home = await sharedHome();
  const store = new SharedUsageFile(home);
  const stamp = deferred<string>();
  const checks = vi.spyOn(store, 'stamp').mockReturnValue(stamp.promise);
  const { window } = sharedWindowSetup(store, 'claude');
  const first = window.check(true);
  const waiting = window.check(true);
  window.dispose();
  stamp.resolve('');
  await Promise.all([first, waiting]);
  assert.equal(checks.mock.calls.length, 1);
});

test('a visible panel imports on the 30-second check and on focus', async () => {
  const home = await sharedHome();
  const store = new SharedUsageFile(home);
  const reader = new SharedUsageFile(home);
  const listed = vi.spyOn(reader, 'readAll');
  const folderChecks = vi.spyOn(reader, 'stamp');
  const { book: first } = sharedBook('claude', store);
  const { book: second } = sharedBook('claude');
  const clock = sharedUsageClock();
  const window = sharingWindow(reader, second, { now: clock.now, timers: clock.timers });
  window.visibility(true);
  await window.check();
  first.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.6 }), clock.now()));
  await store.drain();
  await clock.tick();
  await window.check();
  assert.equal(second.usages()[0]?.windows[0]?.utilization, 0.6);
  assert.equal(listed.mock.calls.length, 1);
  const checks = folderChecks.mock.calls.length;
  await clock.tick();
  await window.check();
  assert.equal(listed.mock.calls.length, 1);
  assert.equal(folderChecks.mock.calls.length - checks, 1);
  first.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.83 }), clock.now()));
  await store.drain();
  window.panelFocus();
  await window.check();
  assert.equal(second.usages()[0]?.windows[0]?.utilization, 0.83);
  window.visibility(true);
  assert.equal(clock.pending(), 1);
  window.visibility(false);
  assert.equal(clock.pending(), 0);
  window.visibility(true);
  window.dispose();
  assert.equal(clock.pending(), 0);
});

test('shared imports respect exclusions and resets and reschedule the next visible reset', async () => {
  const home = await sharedHome();
  const store = new SharedUsageFile(home);
  const { book, history } = sharedBook('codex');
  const delays: number[] = [];
  const resetTimer = new UsageResetTimer({
    set: (_callback, delay) => delays.push(delay),
    clear: () => {},
  });
  const saved = vi.fn<(snapshot: ReturnType<UsageBook['snapshot']>) => void>();
  const publication = new UsagePublication(
    book,
    resetTimer,
    () => {},
    saved,
    () => NOW,
  );
  const window = sharingWindow(store, book, { now: () => NOW, publication });
  store.write(CODEX, sharedAccount, () => true);
  await store.drain();
  const rev = book.beginDiscovery('codex', 1);
  book.resolveDiscovery('codex', 1, rev, false);
  await window.check(true);
  assert.equal(book.bar(NOW), null);
  book.clear(NOW + 1);
  await window.check(true);
  assert.equal(book.bar(NOW), null);
  book.noteSilent('codex');
  const reset = seconds(NOW) + 30;
  const fresh = { ...CODEX, checkedAt: NOW + 2, windows: [reading({ readAt: NOW + 2, resetsAtSeconds: reset })] };
  store.write(fresh, sharedAccount, () => true);
  await store.drain();
  await window.check(true);
  assert.deepEqual(delays, [30_001]);
  assert.deepEqual(saved.mock.calls, [[book.snapshot()]]);
  assert.equal(book.snapshot()[0]?.windows.length, 1);
  assert.deepEqual(book.toAsk(['codex'], NOW + USAGE_FRESH_MS + 3, false), ['codex']);
  assert.equal(history.mock.calls.length, 0);
});

test('shared files follow config folder casing and distinguish the explicit default on each platform', () => {
  for (const [platform, home, upper, lower, same] of [
    ['win32', 'C:\\Users\\Fixture', 'C:\\Users\\Fixture\\.Codex', 'c:/users/fixture/.codex', true],
    ['darwin', '/Users/Fixture', '/Users/Fixture/.Codex', '/Users/Fixture/.codex', false],
    ['linux', '/home/fixture', '/home/fixture/.Codex', '/home/fixture/.codex', false],
  ] as const) {
    const a = sharedUsageLocation('codex', upper, platform, home);
    const b = sharedUsageLocation('codex', lower, platform, home);
    const defaultLocation = sharedUsageLocation('codex', 'default', platform, home);
    const rules = platform === 'win32' ? path.win32 : path.posix;
    const explicitDefault = sharedUsageLocation('codex', rules.join(home, '.codex'), platform, home);
    assert.equal(a.name === b.name, same, platform);
    assert.equal(a.folder, upper, platform);
    assert.equal(defaultLocation.folder, explicitDefault.folder, platform);
    assert.notEqual(defaultLocation.name, explicitDefault.name, platform);
  }
});

test('shared files clean up a missing config folder and refuse a linked latest folder', async () => {
  const home = await sharedHome();
  const store = new SharedUsageFile(home);
  const folder = path.join(home, 'config');
  await fs.mkdir(folder);
  const missingAccount = { ...sharedAccount, folder };
  store.write(CLAUDE, missingAccount, () => true);
  store.write(CLAUDE, sharedAccount, () => true);
  await store.drain();
  assert.equal((await store.readAll()).length, 2);
  await fs.rmdir(folder);
  assert.deepEqual(
    (await store.readAll()).map(({ defaultFolder }) => defaultFolder),
    [true],
  );
  store.write(CLAUDE, missingAccount, () => true);
  await store.drain();
  assert.deepEqual(await fs.readdir(store.directory), [sharedUsageLocation('claude', 'default').name]);
  const target = path.join(home, 'moved-latest');
  await fs.rename(store.directory, target);
  await fs.symlink(target, store.directory, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await assert.rejects(() => store.readAll(), /Unsupported usage directory/);
    store.write(CODEX, sharedAccount, () => true);
    await store.drain();
    assert.deepEqual(await fs.readdir(target), [sharedUsageLocation('claude', 'default').name]);
  } finally {
    if (process.platform === 'win32') await fs.rmdir(store.directory);
    else await fs.unlink(store.directory);
  }
});

test('a login change while files are read or written keeps the old figures out of the new login', async () => {
  const home = await sharedHome();
  const writing = deferred<void>();
  const loginChanged = deferred<void>();
  const writer = new SharedUsageFile(home, {
    ...fs,
    open: async (...args) => {
      const handle = await fs.open(...args);
      if (String(args[0]).endsWith('.tmp')) {
        writing.resolve();
        await loginChanged.promise;
      }
      return handle;
    },
  });
  const { book: first } = sharedBook('claude', writer);
  const store = new SharedUsageFile(home);
  store.write(CLAUDE, sharedAccount, () => true);
  await store.drain();
  const { book: second } = sharedBook('claude');
  const newKey = usageAccountKey('fixture-next', 'fixture-org')!;
  first.admit('claude', sharedAccount, limitReading(limit({ utilization: 0.86 }), NOW + 1));
  await writing.promise;
  const readAll = store.readAll.bind(store);
  vi.spyOn(store, 'readAll').mockImplementation(async () => {
    const rows = await readAll();
    first.setAccount('claude', newKey);
    second.setAccount('claude', newKey);
    loginChanged.resolve();
    return rows;
  });
  const receiving = sharingWindow(store, second);
  await receiving.check(true);
  await writer.drain();
  assert.equal(second.bar(NOW), null);
  assert.deepEqual(
    (await readAll())[0]?.usage.windows.map(({ utilization }) => utilization),
    CLAUDE.windows.map(({ utilization }) => utilization),
  );
});

const codexPlan: AgentPlan = {
  agent: 'codex',
  command: 'codex',
  commandConfiguration: 'codex',
  args: [],
  cwd: '.',
  env: {},
  sessionId: null,
  driver: () => {
    throw new Error('Unexpected driver');
  },
};

function codexWindow(
  home: string,
  now: () => number,
  read: (key: string, signal: AbortSignal) => Promise<void>,
  plan: () => AgentPlan | null = () => codexPlan,
  ask?: typeof askIdle,
) {
  const store = new SharedUsageFile(home, fs, now);
  const { book } = sharedBook('codex');
  const warnings = vi.fn<() => void>();
  const queue = new UsageReadQueue(warnings);
  const window = sharingWindow(store, book, {
    now,
    queue,
    codex: {
      plan,
      spawner: () => {
        throw new Error('Unexpected process');
      },
      ask:
        ask ??
        (async (_plan, _spawn, _deadline, _publish, _current, _discovery, _force, options) => {
          await read(book.accountKey('codex')!, options!.signal!);
          return { usage: null, usageFailure: '', models: null, commands: [], commandOutcome: 'unanswered' };
        }),
    },
  });
  onTestFinished(() => queue.dispose());
  return { book, window, queue, warnings };
}

function seedCodex(book: UsageBook, readAt: number): void {
  book.admit('codex', sharedAccount, limitReading(limit({ utilization: 0.45 }), readAt));
}

test('simultaneous windows start one Codex read and share its failed attempt until the claim expires', async () => {
  const home = await sharedHome();
  let now = NOW;
  const started = deferred<number>();
  let attempts = 0;
  const read = vi.fn<(index: number, signal: AbortSignal) => Promise<void>>(async (index, signal) => {
    if (++attempts > 1) throw new Error('Fixture read failed');
    started.resolve(index);
    if (signal.aborted) return;
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    throw new Error('Fixture read failed');
  });
  const windows = [0, 1, 2, 3].map((index) => {
    const { book, window } = codexWindow(
      home,
      () => now,
      (_key, signal) => read(index, signal),
    );
    seedCodex(book, NOW - SHARED_CODEX_REFRESH_MS);
    window.focus(true);
    window.visibility(true);
    return window;
  });
  const winner = await started.promise;
  windows[winner].dispose();
  await Promise.all(windows.map((window) => window.check()));
  assert.equal(read.mock.calls.length, 1);
  now += SHARED_CODEX_REFRESH_MS - 1;
  await Promise.all(windows.map((window) => window.check()));
  assert.equal(read.mock.calls.length, 1);
  const retry = vi.fn<() => Promise<void>>(async () => {
    throw new Error('Fixture read failed');
  });
  const later = codexWindow(home, () => now, retry);
  seedCodex(later.book, NOW - SHARED_CODEX_REFRESH_MS);
  now++;
  later.window.focus(true);
  later.window.visibility(true);
  await Promise.all([later.window.check(), ...windows.map((window) => window.check())]);
  assert.equal(read.mock.calls.length + retry.mock.calls.length, 2);
  now += SHARED_CODEX_REFRESH_MS - 1;
  await Promise.all([later.window.check(), ...windows.map((window) => window.check())]);
  assert.equal(read.mock.calls.length + retry.mock.calls.length, 2);
  // Release a live winning reader before the test fixture is removed.
  windows.forEach((window) => window.dispose());
  later.window.dispose();
});

test('Codex refresh waits for a visible panel, window focus and an eligible reading aged 30 minutes', async () => {
  const home = await sharedHome();
  const read = vi.fn<() => Promise<void>>(async () => {});
  let now = NOW;
  const { book, window } = codexWindow(home, () => now, read);
  window.focus(true);
  await window.check();
  assert.equal(read.mock.calls.length, 0);
  window.visibility(true);
  await window.check();
  assert.equal(read.mock.calls.length, 0);
  seedCodex(book, now);
  now += SHARED_CODEX_REFRESH_MS - 1;
  await window.check();
  assert.equal(read.mock.calls.length, 0);
  now++;
  window.focus(false);
  await window.check();
  assert.equal(read.mock.calls.length, 0);
  const revision = book.beginDiscovery('codex', 1);
  book.resolveDiscovery('codex', 1, revision, false);
  window.focus(true);
  await window.check();
  assert.equal(read.mock.calls.length, 0);
  book.resetDiscovery('codex');
  seedCodex(book, now - SHARED_CODEX_REFRESH_MS);
  window.visibility(false);
  await window.check();
  assert.equal(read.mock.calls.length, 0);
  window.visibility(true);
  await window.check();
  assert.equal(read.mock.calls.length, 1);
});

test('a newer shared reading prevents an idle Codex read', async () => {
  const home = await sharedHome();
  const read = vi.fn<() => Promise<void>>(async () => {});
  let now = NOW;
  const { book, window } = codexWindow(home, () => now, read);
  seedCodex(book, NOW - SHARED_CODEX_REFRESH_MS);
  const store = new SharedUsageFile(home);
  store.write(CODEX, sharedAccount, () => true);
  await store.drain();
  window.focus(true);
  window.visibility(true);
  await window.check();
  assert.equal(book.usages()[0]?.checkedAt, NOW);
  assert.equal(read.mock.calls.length, 0);
  now += SHARED_CODEX_REFRESH_MS;
  await window.check();
  assert.equal(read.mock.calls.length, 1);
});

test('a window without a Codex launch plan leaves the claim for another window', async () => {
  const home = await sharedHome();
  const read = vi.fn<() => Promise<void>>(async () => {});
  const unavailable = codexWindow(
    home,
    () => NOW,
    read,
    () => null,
  );
  const available = codexWindow(home, () => NOW, read);
  for (const { book } of [unavailable, available]) seedCodex(book, NOW - SHARED_CODEX_REFRESH_MS);
  unavailable.window.focus(true);
  unavailable.window.visibility(true);
  await unavailable.window.check();
  available.window.focus(true);
  available.window.visibility(true);
  await available.window.check();
  assert.equal(read.mock.calls.length, 1);
});

test('a background Codex read continues under the login it discovers and ignores another login claim', async () => {
  const home = await sharedHome();
  const account = { ...sharedAccount, key: usageAccountKey('fixture-next', 'fixture-org')! };
  const store = new SharedUsageFile(home);
  assert.ok(
    (
      await store.claim(
        account.key,
        () => NOW,
        () => true,
      )
    ).release,
  );
  const { book, window } = codexWindow(
    home,
    () => NOW,
    async () => {},
    undefined,
    async (_plan, _spawn, _deadline, publish, current, discover) => {
      assert.ok(current?.());
      assert.ok(discover?.(null, 1, sharedAccount));
      assert.ok(discover?.(true, 1, account));
      const reading = limitReading(limit({ utilization: 0.8 }), NOW);
      await publish?.(reading, '', account);
      return { usage: reading, usageFailure: '', models: null, commands: [], commandOutcome: 'unanswered' };
    },
  );
  seedCodex(book, NOW - SHARED_CODEX_REFRESH_MS);
  window.focus(true);
  window.visibility(true);
  await window.check();
  assert.equal(book.accountKey('codex'), account.key);
  assert.equal(book.bar(NOW)?.groups[0]?.lines[0]?.percent, 80);
});

test('a failed background Codex read publishes no warning and leaves the reading on screen', async () => {
  const home = await sharedHome();
  const fail = vi.fn<() => Promise<void>>(async () => {
    throw new Error('Usage request failed');
  });
  const { book, window, warnings } = codexWindow(home, () => NOW, fail);
  seedCodex(book, NOW - SHARED_CODEX_REFRESH_MS);
  window.focus(true);
  window.visibility(true);
  await window.check();
  assert.equal(fail.mock.calls.length, 1);
  assert.equal(warnings.mock.calls.length, 0);
  assert.equal(book.bar(NOW)?.groups[0]?.lines[0]?.percent, 45);
});

test('a reader refresh starts while a background Codex read is winding down', async () => {
  const queue = new UsageReadQueue();
  onTestFinished(() => queue.dispose());
  const started = deferred<AbortSignal>();
  const stop = deferred<void>();
  const background = queue.runBackground('codex', async (signal) => {
    started.resolve(signal);
    await stop.promise;
  });
  try {
    const signal = await started.promise;
    const attempt = queue.begin(['codex'])!;
    const read = vi.fn<() => Promise<void>>(async () => {});
    await queue.run('codex', true, read, '', attempt);
    assert.equal(signal.aborted, true);
    assert.equal(read.mock.calls.length, 1);
  } finally {
    stop.resolve();
    await background;
  }
});
