import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import {
  KEEPALIVE_FACTS_WAIT_MS,
  KEEPALIVE_LEAD_MS,
  KEEPALIVE_TEXT,
  KeepaliveLoops,
  endKeepaliveOnReaderInput,
  keepaliveFactsOf,
  keepaliveRequest,
  tickCost,
  type KeepaliveFacts,
  type KeepaliveFactsResult,
  type KeepaliveOutcome,
  type KeepalivePorts,
} from './keepalive';
import { CONSERVATIVE_CACHE_BOUNDARY_MS } from './pricing';
import { tempDir } from './temproot';
import { readSession, type SessionFile } from './transcript';
import type { NextTurnBasis } from './turncard';

const HOUR = 60 * 60_000;
const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 2, 12);

function factsAt(lastRequestAt: number, lifetimeMs = HOUR, warm = 0.06, cold = 0.75): KeepaliveFacts {
  return {
    lastRequestAt,
    coldAt: lastRequestAt + lifetimeMs - CONSERVATIVE_CACHE_BOUNDARY_MS,
    lifetimeMs,
    warm,
    cold,
    inputRate: 5,
    outputRate: 25,
  };
}

function holdFacts() {
  let resolve!: (facts: KeepaliveFactsResult) => void;
  const promise = new Promise<KeepaliveFactsResult>((finish) => (resolve = finish));
  return { promise, resolve };
}

// Injected ports with a controlled clock. Each delivery records its time and resolves with the next queued outcome.
function harness(lifetimeMs = HOUR, readFacts?: KeepalivePorts['facts']) {
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const state = {
    now: START,
    busy: false,
    admit: null as string | null,
    facts: factsAt(START - 10 * MINUTE, lifetimeMs) as KeepaliveFactsResult,
    idleLimit: HOUR,
    outcomes: [] as KeepaliveOutcome[],
    delivered: [] as number[],
    pending: null as ((outcome: KeepaliveOutcome) => void) | null,
    // The loop's own check at the input write, for the latest delivery.
    check: null as (() => string | null) | null,
    hold: false,
  };
  const loops = new KeepaliveLoops({
    now: () => state.now,
    schedule: (delayMs, run) => {
      const timer = { at: state.now + delayMs, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    facts: readFacts ?? (() => state.facts),
    busy: () => state.busy,
    admit: () => state.admit,
    idleLimitMs: () => state.idleLimit,
    deliver: (_session, text, check) => {
      assert.equal(text, KEEPALIVE_TEXT);
      state.delivered.push(state.now);
      state.check = check;
      if (state.hold) return new Promise((resolve) => (state.pending = resolve));
      return Promise.resolve(state.outcomes.shift() ?? 'accepted');
    },
  });
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  // Runs every live timer due by the target time, in order, and lets each delivery settle.
  const advance = async (ms: number, earlyBy = 0) => {
    const end = state.now + ms;
    for (;;) {
      const next = timers
        .filter((one) => one.live && one.at + Math.max(0, -earlyBy) <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      state.now = Math.max(state.now, next.at - earlyBy);
      next.live = false;
      next.run();
      await settle();
    }
    state.now = end;
  };
  const live = () => timers.filter((one) => one.live).length;
  return { loops, state, advance, settle, live };
}

test.each([
  { name: 'visible panel', visible: true, revision: true },
  { name: 'hidden panel and earlier cached window', earlierCache: true },
  { name: 'current retained page', visible: true, retained: 'current' },
  { name: 'earlier retained page', visible: true, retained: 'earlier' },
  { name: 'retained page from another device', visible: true, retained: 'current', replaced: 'dev' },
  { name: 'retained page from another inode', visible: true, retained: 'current', replaced: 'ino' },
  { name: 'append during the read', visible: true, append: true },
  { name: 'compressed rollout', visible: true, compressed: true },
])('a hosted loop checks its facts after a selection change with $name', async (scenario) => {
  vi.stubGlobal('PANEL_CSS', '');
  vi.stubGlobal('PANEL_JS', '');
  vi.stubGlobal('PANEL_DEV_SERVER_URL', null);
  let PanelProvider: typeof import('./panelhost').PanelProvider;
  try {
    ({ PanelProvider } = await import('./panelhost.ts'));
  } finally {
    vi.unstubAllGlobals();
  }
  const cwd = tempDir('keepalive-');
  const file = join(cwd, 's.jsonl');
  const requestAt = START - MINUTE;
  writeFileSync(
    file,
    [
      {
        type: 'user',
        uuid: 'prompt',
        sessionId: 's',
        cwd,
        timestamp: new Date(requestAt - 1_000).toISOString(),
        message: { role: 'user', content: 'Review the work.' },
      },
      {
        type: 'assistant',
        sessionId: 's',
        timestamp: new Date(requestAt).toISOString(),
        message: {
          id: 'reply',
          role: 'assistant',
          model: 'claude-opus-5',
          content: [{ type: 'text', text: 'Complete.' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 100, cache_creation: { ephemeral_1h_input_tokens: 300_000 } },
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const session: SessionFile = { agent: 'claude', sessionId: 's', file, cwd, size: 0, mtimeMs: 0 };
  const read = readSession(file, session.sessionId);
  const empty = { ...read, turns: [] };
  let tail = read;
  const cache = new Map();
  const history = new Map();
  let source = session;
  const readWindow = async (input: { session: SessionFile }, generation: number) => {
    if (scenario.append && generation === 0) appendFileSync(file, '\n');
    if (scenario.retained) {
      const revision = scenario.replaced ? { ...input.session, [scenario.replaced]: -2 } : input.session;
      cache.set(file, { revision, read: empty });
    }
    return {
      generation,
      revision: input.session,
      value: { kind: 'window', read: scenario.retained ? empty : read },
    };
  };
  const run = vi.fn<typeof readWindow>(readWindow);
  const hidden = vi.fn<(canStop: boolean) => void>();
  const progressiveWorker = {
    runKeepaliveWindow: run,
    stopAfterKeepaliveRead: (canStop: () => boolean) => hidden(canStop()),
  };
  const panel: InstanceType<typeof PanelProvider> = Object.assign(Object.create(PanelProvider.prototype), {
    showing: session.sessionId,
    readWindows: new Map(),
    turnsByKey: new Map(),
    history,
    newestBySession: new Map(),
    promptsBySession: new Map(),
    sentPrompts: {},
    membershipOf: () => 'present',
    trimOlderHistory() {},
    readFor: (selected: SessionFile) => ({
      read: selected === session ? tail : empty,
      revision: panel['revisionOf'](selected),
      maxTurns: 10,
    }),
    observeParsedNames() {},
    folders: () => [],
    drawTurnCards: () => [],
    dispatchSource: () => source,
    cache,
    anyVisible: () => scenario.visible === true,
    progressiveWorker,
    stateFor: (id: string) => ({
      agent: 'claude',
      sessionId: id,
      models: [],
      settings: {},
      nextTurn: panel['composerRuntime'].get(id)?.nextTurn,
    }),
  });
  const revision = panel['revisionOf'](session);
  cache.set(file, { revision, read });
  panel['collect']([session], START);
  const { loops, state, advance } = harness(HOUR, (id, signal) => panel.keepaliveFacts(id, signal));
  const due = requestAt + HOUR - CONSERVATIVE_CACHE_BOUNDARY_MS - KEEPALIVE_LEAD_MS;
  const started = await loops.start(session.sessionId, 2 * HOUR);
  assert.equal(started.status, 'running');
  assert.equal(started.nextAt, new Date(due).toISOString());
  assert.equal(run.mock.calls.length, 0);
  const facts = scenario.revision
    ? (panel.keepaliveFacts(session.sessionId, new AbortController().signal) as KeepaliveFacts)
    : null;
  if (facts) assert.equal(panel.keepaliveFactsCurrent(session.sessionId, facts.revision!), true);

  if (scenario.retained) {
    history.set(session.sessionId, {
      file,
      mtimeMs: revision.mtimeMs,
      size: revision.size - (scenario.retained === 'earlier' ? 1 : 0),
      pages: [{ turns: read.turns, compactions: read.compactions, bytes: 1 }],
    });
    tail = empty;
    panel['collect']([session], START);
    assert.equal(panel['composerRuntime'].get(session.sessionId)?.nextTurn?.lastRequestAt, requestAt);
  }
  panel['showing'] = 'other';
  panel['collect']([{ ...session, sessionId: 'other' }], START);
  assert.equal(panel['composerRuntime'].has(session.sessionId), false);
  cache.delete(file);
  if (scenario.earlierCache) cache.set(file, { revision: { ...revision, size: revision.size - 1 }, read: empty });
  if (scenario.compressed) {
    source = { ...session, agent: 'codex', file: join(cwd, 's.jsonl.zst') };
    writeFileSync(source.file, 'compressed rollout');
  }
  await advance(due - START);
  const unpaid = scenario.compressed || scenario.retained === 'earlier' || scenario.replaced !== undefined;
  assert.equal(loops.status(session.sessionId).stopReason, unpaid ? 'unpaid' : undefined);
  assert.deepEqual(state.delivered, unpaid ? [] : [due]);
  assert.equal(run.mock.calls.length, scenario.compressed ? 0 : scenario.append ? 2 : 1);
  assert.deepEqual(hidden.mock.calls, scenario.compressed ? [] : [[!scenario.visible]]);
  if (!facts) return;
  appendFileSync(file, '\n');
  assert.equal(panel.keepaliveFactsCurrent(session.sessionId, facts.revision!), false);
});

test('a one-hour loop and a 30-minute loop tick five minutes before the cold boundary', async () => {
  for (const lifetimeMs of [HOUR, 30 * MINUTE]) {
    const { loops, state, advance } = harness(lifetimeMs);
    state.idleLimit = HOUR;
    const facts = state.facts as KeepaliveFacts;
    const started = await loops.start('s', 3 * HOUR);
    assert.equal(started.status, 'running');
    assert.equal(started.nextAt, new Date(facts.coldAt - KEEPALIVE_LEAD_MS).toISOString());
    await advance(facts.coldAt - KEEPALIVE_LEAD_MS - state.now - 1);
    assert.deepEqual(state.delivered, []);
    await advance(1);
    assert.deepEqual(state.delivered, [facts.coldAt - KEEPALIVE_LEAD_MS]);
    // The facts show the tick's request, so the next tick follows from them.
    const tick = state.delivered[0];
    state.facts = factsAt(tick + 2_000, lifetimeMs);
    loops.onStateChange('s');
    await advance(0);
    const next = state.facts.coldAt - KEEPALIVE_LEAD_MS;
    assert.equal(loops.status('s').nextAt, new Date(next).toISOString());
    await advance(next - state.now);
    assert.equal(state.delivered.length, 2);
    assert.equal(loops.status('s').ticks, 1, 'the facts show the first tick only');
    assert.equal(loops.status('s').unconfirmedTicks, 1);
  }
});

test('a wake whose facts predate the accepted tick stops unconfirmed, and a wake without facts stops unpaid', async () => {
  const { loops, state, advance } = harness();
  await loops.start('s', 3 * HOUR);
  await advance(45 * MINUTE);
  assert.equal(state.delivered.length, 1);
  assert.equal(loops.status('s').status, 'running');
  await advance(10 * MINUTE);
  assert.equal(loops.status('s').stopReason, 'unconfirmed');

  const second = harness();
  await second.loops.start('s', 3 * HOUR);
  second.state.facts = null;
  await second.advance(HOUR);
  assert.deepEqual(second.state.delivered, []);
  assert.equal(second.loops.status('s').stopReason, 'unpaid');
});

test('an eleven-second facts read at a tick wake still delivers the tick', async () => {
  const current = factsAt(START - 10 * MINUTE);
  const held = holdFacts();
  const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValueOnce(current).mockReturnValue(held.promise);
  const { loops, state, advance, settle } = harness(HOUR, facts);
  const started = await loops.start('s', HOUR);
  const due = Date.parse(started.nextAt!);
  await advance(due - START);
  await advance(11_000);
  held.resolve(current);
  await settle();
  assert.deepEqual(state.delivered, [due + 11_000]);
  assert.equal(facts.mock.calls.length, 2);
});

test('an idle report during a tick read keeps the read and schedules a retry if it returns nothing', async () => {
  const held = holdFacts();
  const old = factsAt(START - 10 * MINUTE);
  const fresh = factsAt(old.coldAt - KEEPALIVE_LEAD_MS + 1);
  const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValue(old);
  const { loops, state, advance, settle } = harness(HOUR, facts);
  const started = await loops.start('s', 2 * HOUR);
  facts.mockReturnValueOnce(held.promise).mockReturnValue(fresh);
  await advance(Date.parse(started.nextAt!) - START + 1);
  const nextRead = state.now + 10_000;
  const signal = facts.mock.lastCall![1];
  loops.onStateChange('s');
  loops.onFactsPublished();
  await settle();
  assert.equal(signal.aborted, false);
  assert.equal(facts.mock.calls.length, 2);
  assert.equal(loops.status('s').nextAt, new Date(nextRead).toISOString());
  held.resolve(null);
  await settle();
  assert.equal(loops.status('s').status, 'running');
  assert.equal(loops.status('s').nextAt, new Date(nextRead).toISOString());
  await advance(nextRead - state.now);
  assert.equal(facts.mock.calls.length, 3);
  assert.equal(loops.status('s').status, 'running');
  assert.equal(loops.status('s').nextAt, new Date(fresh.coldAt - KEEPALIVE_LEAD_MS).toISOString());
  assert.deepEqual(state.delivered, []);
});

test('a second start keeps a pending tick read past the original end time', async () => {
  const held = holdFacts();
  const current = factsAt(START - 10 * MINUTE);
  const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValue(current);
  const { loops, state, advance, settle } = harness(HOUR, facts);
  const due = current.coldAt - KEEPALIVE_LEAD_MS;
  await loops.start('s', due - START + 1_000);
  facts.mockReturnValueOnce(held.promise);
  await advance(due - START);
  const signal = facts.mock.lastCall![1];
  const renewed = await loops.start('s', 2 * HOUR);
  assert.equal(renewed.endsAt, new Date(due + 2 * HOUR).toISOString());
  assert.equal(renewed.nextAt, null);
  await advance(1_001);
  held.resolve(current);
  await settle();
  assert.equal(signal.aborted, false);
  assert.equal(facts.mock.calls.length, 2);
  assert.equal(loops.status('s').status, 'running');
  assert.deepEqual(state.delivered, [due + 1_001]);
});

test('a session without facts refuses a start', async () => {
  const { loops, state } = harness();
  state.facts = null;
  const reply = await loops.start('s', HOUR);
  assert.equal(reply.status, 'refused');
  assert.match(reply.reason, /no usable prompt cache information/);
});

test('each start refusal names its own reason', async () => {
  const basis: NextTurnBasis = {
    tokens: 300_000,
    outputTokens: 600,
    window: null,
    model: 'claude-opus-5',
    provider: null,
    tier: '1h',
    lastRequestAt: START - MINUTE,
    inferenceClass: null,
    serviceTier: null,
    readBack: true,
    afterCompaction: false,
  };
  const priced = keepaliveFactsOf(basis) as KeepaliveFacts;
  assert.ok(priced.cold > priced.warm && priced.outputRate > 0, 'a priced basis yields facts');
  const reasons = new Map<string, string>();
  const refuse = async (name: string, change: (state: ReturnType<typeof harness>['state']) => void) => {
    const { loops, state } = harness();
    change(state);
    const reply = await loops.start('s', HOUR);
    assert.equal(reply.status, 'refused', name);
    reasons.set(name, reply.reason);
  };
  await refuse('five-minute lifetime', (state) => (state.facts = factsAt(START - MINUTE, 5 * MINUTE)));
  await refuse('cold-only', (state) => (state.facts = keepaliveFactsOf({ ...basis, afterCompaction: true })));
  await refuse(
    'no price',
    (state) => (state.facts = keepaliveFactsOf({ ...basis, model: 'no-such-model', tier: '1h' })),
  );
  await refuse(
    'no lifetime',
    (state) => (state.facts = keepaliveFactsOf({ ...basis, model: 'no-such-model', tier: null })),
  );
  const span = HOUR - CONSERVATIVE_CACHE_BOUNDARY_MS;
  await refuse('idle limit under the interval', (state) => (state.idleLimit = span - KEEPALIVE_LEAD_MS - MINUTE));
  await refuse('idle limit under the interval plus five minutes', (state) => (state.idleLimit = span - MINUTE));
  await refuse('cold cache', (state) => (state.facts = factsAt(START - 2 * HOUR)));
  await refuse(
    'one tick costs more than it saves',
    (state) => (state.facts = factsAt(START - MINUTE, HOUR, 0.06, 0.061)),
  );
  for (const admission of [
    'Arc does not keep a dispatched session warm.',
    'The session is unavailable in this Arc window.',
    'The session has no single live agent in this Arc window.',
    'Arc will not send to this session until the reader directs it.',
  ])
    await refuse(admission, (state) => (state.admit = admission));
  assert.match(reasons.get('five-minute lifetime')!, /five minutes/);
  assert.match(reasons.get('cold-only')!, /compacted/);
  assert.match(reasons.get('no price')!, /no price/);
  assert.match(reasons.get('no lifetime')!, /cache lifetime/);
  assert.match(reasons.get('idle limit under the interval')!, /arc\.agentIdleMinutes/);
  assert.match(reasons.get('idle limit under the interval plus five minutes')!, /arc\.agentIdleMinutes/);
  assert.match(reasons.get('cold cache')!, /already cold/);
  assert.match(reasons.get('one tick costs more than it saves')!, /costs more/);
  const distinct = new Set(reasons.values());
  // Both idle limit cases share one reason. Every other case has its own.
  assert.equal(distinct.size, reasons.size - 1);
  const { loops } = harness();
  assert.equal((await loops.start('s', 0)).status, 'refused');
  assert.equal((await loops.start('s', 24 * HOUR + 1)).status, 'refused');
  assert.equal((await loops.start('s', 24 * HOUR)).status, 'running');
});

test('a busy session gets no tick and the loop recomputes at idle', async () => {
  const { loops, state, advance } = harness();
  await loops.start('s', 3 * HOUR);
  const facts = state.facts as KeepaliveFacts;
  state.busy = true;
  await advance(facts.coldAt - KEEPALIVE_LEAD_MS - state.now);
  assert.deepEqual(state.delivered, []);
  assert.equal(loops.status('s').nextAt, new Date(facts.coldAt).toISOString(), 'one wake at the cold boundary');
  state.busy = false;
  state.now += MINUTE;
  loops.onStateChange('s');
  await advance(0);
  assert.equal(state.delivered.length, 1, 'the idle state recomputes the due time');

  // An idle state after the boundary stops the loop.
  const late = harness();
  await late.loops.start('s', 3 * HOUR);
  late.state.busy = true;
  await late.advance(HOUR - 11 * MINUTE);
  late.state.now = (late.state.facts as KeepaliveFacts).coldAt + 1;
  late.state.busy = false;
  late.loops.onStateChange('s');
  await late.advance(0);
  assert.equal(late.loops.status('s').stopReason, 'expired');
  assert.deepEqual(late.state.delivered, []);

  // A child that never reports idle stops at the cold boundary, exactly at it.
  const stuck = harness();
  await stuck.loops.start('s', 3 * HOUR);
  stuck.state.busy = true;
  const coldAt = (stuck.state.facts as KeepaliveFacts).coldAt;
  await stuck.advance(coldAt - stuck.state.now);
  assert.equal(stuck.state.now, coldAt);
  assert.equal(stuck.loops.status('s').stopReason, 'expired');
});

test('a child that never reports idle stops at the end time before the cold boundary', async () => {
  const { loops, state, advance } = harness();
  await loops.start('s', 20 * MINUTE);
  state.busy = true;
  await advance(HOUR);
  assert.equal(loops.status('s').stopReason, 'end');
  assert.equal(loops.status('s').stoppedAt, new Date(START + 20 * MINUTE).toISOString());
});

test('a wake after the cold boundary, as after system sleep, stops expired and delivers nothing', async () => {
  const { loops, state, advance } = harness();
  await loops.start('s', 3 * HOUR);
  state.now = (state.facts as KeepaliveFacts).coldAt + 10 * MINUTE;
  await advance(0);
  assert.deepEqual(state.delivered, []);
  assert.equal(loops.status('s').stopReason, 'expired');
});

test('reader input stops the loop, and a state change from other input does not', async () => {
  const { loops, state, advance } = harness();
  await loops.start('s', 3 * HOUR);
  state.busy = true;
  loops.onStateChange('s');
  await advance(0);
  state.busy = false;
  loops.onStateChange('s');
  await advance(0);
  assert.equal(loops.status('s').status, 'running');
  loops.onReaderInput('other');
  assert.equal(loops.status('s').status, 'running');
  loops.onReaderInput('s');
  assert.equal(loops.status('s').stopReason, 'owner');
  await advance(2 * HOUR);
  assert.deepEqual(state.delivered, []);
});

test('the budget stops the loop when the next tick would pass the cold price minus the warm price', async () => {
  const { loops, state, advance } = harness();
  const facts = factsAt(START - 10 * MINUTE, HOUR, 0.1, 0.36);
  state.facts = facts;
  // Two ticks fit under the saving, and a third does not.
  assert.ok(2 * tickCost(facts) <= 0.26 && 3 * tickCost(facts) > 0.26);
  await loops.start('s', 5 * HOUR);
  for (let tick = 0; tick < 3; tick++) {
    const current = state.facts;
    await advance(current.coldAt - KEEPALIVE_LEAD_MS - state.now);
    if (tick < 2) {
      state.facts = factsAt(state.now + 1_000, HOUR, 0.1, 0.36);
      loops.onStateChange('s');
      await advance(0);
    }
  }
  assert.equal(state.delivered.length, 2);
  assert.equal(loops.status('s').stopReason, 'budget');
  assert.equal(loops.status('s').spent, 2 * tickCost(facts));
});

test('a self-start on a busy session waits for idle, then starts or refuses', async () => {
  const { loops, state, advance } = harness();
  state.busy = true;
  state.facts = null;
  const reply = await loops.start('s', 3 * HOUR);
  assert.equal(reply.status, 'waiting');
  state.busy = false;
  state.facts = factsAt(state.now);
  loops.onStateChange('s');
  await advance(0);
  assert.equal(loops.status('s').status, 'running');

  const refused = harness();
  refused.state.busy = true;
  await refused.loops.start('s', 3 * HOUR);
  refused.state.busy = false;
  refused.state.facts = factsAt(refused.state.now, 5 * MINUTE);
  refused.loops.onStateChange('s');
  await refused.advance(0);
  const status = refused.loops.status('s');
  assert.equal(status.stopReason, 'refused');
  assert.match(status.reason, /five minutes/);
});

// Catches a refusal or an early tick based on the request before the busy turn.
test('a loop started while busy waits for a request from that turn', async () => {
  for (const old of [factsAt(START - 5 * MINUTE, 5 * MINUTE), factsAt(START - 55 * MINUTE)]) {
    const { loops, state, advance } = harness();
    state.busy = true;
    state.facts = old;
    assert.equal((await loops.start('s', 2 * HOUR)).status, 'waiting');
    await advance(0);
    assert.equal(loops.status('s').status, 'waiting');

    state.busy = false;
    loops.onStateChange('s');
    await advance(0);
    assert.equal(loops.status('s').status, 'waiting');
    assert.deepEqual(state.delivered, []);

    await advance(KEEPALIVE_FACTS_WAIT_MS / 2);
    state.facts = factsAt(state.now);
    loops.onFactsPublished();
    await advance(10_000);
    assert.equal(loops.status('s').nextAt, new Date(state.facts.coldAt - KEEPALIVE_LEAD_MS).toISOString());
    assert.equal(loops.status('s').status, 'running');
    assert.deepEqual(state.delivered, []);
  }
});

test('a turn that starts and finishes during a start read requires fresh facts', async () => {
  const held = holdFacts();
  const old = factsAt(START - 55 * MINUTE);
  const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValue(old).mockReturnValueOnce(held.promise);
  const { loops, state, advance } = harness(HOUR, facts);
  const starting = loops.start('s', 2 * HOUR);
  assert.equal(facts.mock.calls.length, 1);
  state.busy = true;
  loops.onStateChange('s');
  state.busy = false;
  loops.onStateChange('s');
  held.resolve(old);
  assert.equal((await starting).status, 'waiting');
  assert.deepEqual(state.delivered, []);

  facts.mockReturnValue(factsAt(START));
  loops.onFactsPublished();
  await advance(10_000);
  assert.equal(loops.status('s').status, 'running');
  assert.deepEqual(state.delivered, []);
});

test('a second start keeps the pending initial facts read', async () => {
  const held = holdFacts();
  const current = factsAt(START - 10 * MINUTE);
  const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValue(current).mockReturnValueOnce(held.promise);
  const { loops, state, advance } = harness(HOUR, facts);
  const starting = loops.start('s', HOUR);
  await advance(1_000);
  const renewed = loops.start('s', 2 * HOUR);
  held.resolve(current);
  assert.equal((await starting).status, 'running');
  assert.equal((await renewed).endsAt, new Date(state.now + 2 * HOUR).toISOString());
  assert.equal(facts.mock.calls.length, 1);
  assert.equal(facts.mock.lastCall?.[1].aborted, false);
});

test.each([null, { refusal: 'The session compacted after its last model request.', lastRequestAt: START - 1 }])(
  'a waiting loop that cannot get usable facts reports the cause with %j',
  async (result) => {
    const { loops, state, advance } = harness();
    state.busy = true;
    await loops.start('s', 2 * HOUR);
    state.busy = false;
    state.facts = result;
    loops.onStateChange('s');
    await advance(0);
    state.facts = null;
    await advance(KEEPALIVE_FACTS_WAIT_MS);
    const status = loops.status('s');
    assert.equal(status.stopReason, 'refused');
    assert.equal(
      status.reason,
      result?.refusal ?? 'Arc has no prompt cache information from a request at or after the start.',
    );
    assert.equal(status.ticks, 0);
    assert.deepEqual(state.delivered, []);
  },
);

async function holdFinalFacts() {
  const held = holdFacts();
  const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValue(null);
  const fixture = harness(HOUR, facts);
  const { loops, state, advance } = fixture;
  state.busy = true;
  await loops.start('s', 2 * HOUR);
  state.busy = false;
  loops.onStateChange('s');
  await advance(KEEPALIVE_FACTS_WAIT_MS - 1);
  facts.mockReturnValue(held.promise);
  return { ...fixture, held, facts };
}

test.each([0, 1])('the final facts read aborts when its timer fires %i ms early', async (earlyBy) => {
  const { loops, state, advance, settle, held, facts } = await holdFinalFacts();
  await advance(1);
  const signal = facts.mock.lastCall![1];
  if (earlyBy === 0) {
    await advance(MINUTE - 1);
    assert.equal(signal.aborted, false);
    await advance(1);
  } else await advance(MINUTE, earlyBy);
  assert.equal(signal.aborted, true);
  held.resolve(factsAt(START));
  await settle();
  assert.equal(loops.status('s').stopReason, 'refused');
  assert.deepEqual(state.delivered, []);
});

test('a final facts result remains usable until its timer fires', async () => {
  const { loops, state, advance, settle, held, facts } = await holdFinalFacts();
  await advance(1);
  state.now += MINUTE;
  held.resolve(factsAt(START));
  await settle();
  assert.equal(loops.status('s').status, 'running');
  assert.equal(facts.mock.lastCall?.[1].aborted, false);
});

test.each(['idle report', 'second start'] as const)('the final facts read survives the %s', async (event) => {
  const { loops, state, advance, settle, held, facts } = await holdFinalFacts();
  await advance(1);
  const reads = facts.mock.calls.length;
  const signal = facts.mock.lastCall![1];
  await advance(event === 'idle report' ? 1 : 1_000);
  const renewed = event === 'second start' ? loops.start('s', 3 * HOUR) : undefined;
  const extendedEnd = new Date(state.now + 3 * HOUR).toISOString();
  if (event === 'idle report') loops.onStateChange('s');
  loops.onFactsPublished();
  await advance(event === 'idle report' ? 1 : 1_000);
  held.resolve(factsAt(state.now));
  await settle();
  await renewed;
  const status = loops.status('s');
  assert.equal(status.status, 'running');
  assert.equal(signal.aborted, false);
  assert.equal(facts.mock.calls.length, reads);
  if (renewed) assert.equal(status.endsAt, extendedEnd);
});

test.each([
  [45, 0],
  [55, 0],
  [55, 1],
  [55, 15],
])(
  'a waiting loop reads facts that arrive %i seconds into the wait with timers %i ms late',
  async (seconds, lateBy) => {
    const { loops, state, advance } = harness();
    state.busy = true;
    await loops.start('s', 2 * HOUR);
    state.busy = false;
    state.facts = null;
    loops.onStateChange('s');
    await advance(seconds * 1_000, -lateBy);
    state.facts = factsAt(state.now);
    await advance(KEEPALIVE_FACTS_WAIT_MS - seconds * 1_000 + lateBy, -lateBy);
    const status = loops.status('s');
    assert.equal(status.status, 'running');
    assert.equal(status.nextAt, new Date(state.facts.coldAt - KEEPALIVE_LEAD_MS).toISOString());
    assert.deepEqual(state.delivered, []);
  },
);

test('a busy start keeps the idle anchor when its first read settles late', async () => {
  const held = holdFacts();
  const readTimes: number[] = [];
  const facts = vi.fn<KeepalivePorts['facts']>().mockImplementation(() => {
    readTimes.push(state.now - START);
    return null;
  });
  const { loops, state, advance } = harness(HOUR, facts);
  state.busy = true;
  facts.mockImplementationOnce(() => {
    readTimes.push(state.now - START);
    return held.promise;
  });
  const starting = loops.start('s', HOUR);
  await advance(1_000);
  state.busy = false;
  loops.onStateChange('s');
  await advance(49_000);
  assert.deepEqual(readTimes, [0]);
  held.resolve(null);
  assert.equal((await starting).status, 'waiting');
  assert.deepEqual(readTimes, [0, 50_000, 50_000, 50_000, 50_000]);
  await advance(11_000);
  assert.deepEqual(readTimes, [0, 50_000, 50_000, 50_000, 50_000, 51_000, 61_000]);
  assert.equal(loops.status('s').stopReason, 'refused');
  await advance(MINUTE);
  assert.equal(readTimes.length, 7);
});

test('a facts wait runs delayed retries in order and accepts a late seventh result', async () => {
  const stalled = holdFacts();
  const final = holdFacts();
  const readTimes: number[] = [];
  const facts = vi.fn<KeepalivePorts['facts']>().mockImplementation(() => {
    const elapsed = state.now - START;
    readTimes.push(elapsed);
    if (elapsed === 10_000) return stalled.promise;
    if (elapsed === 60_000) return final.promise;
    return null;
  });
  const { loops, state, advance, settle } = harness(HOUR, facts);
  state.busy = true;
  await loops.start('s', 2 * HOUR);
  readTimes.length = 0;
  state.busy = false;
  loops.onStateChange('s');
  await advance(25_000);
  assert.deepEqual(readTimes, [0, 10_000]);
  assert.equal(facts.mock.lastCall?.[1].aborted, false);
  assert.equal(loops.status('s').nextAt, new Date(START + 20_000).toISOString());
  stalled.resolve(null);
  await settle();
  assert.deepEqual(readTimes, [0, 10_000, 25_000]);
  await advance(KEEPALIVE_FACTS_WAIT_MS - 25_000);
  assert.deepEqual(readTimes, [0, 10_000, 25_000, 30_000, 40_000, 50_000, 60_000]);
  assert.equal(facts.mock.lastCall?.[1].aborted, false);
  assert.equal(loops.status('s').status, 'waiting');
  assert.equal(loops.status('s').nextAt, null);
  const fresh = factsAt(START + 55_000);
  await advance(1);
  final.resolve(fresh);
  await settle();
  assert.equal(loops.status('s').status, 'running');
  assert.equal(loops.status('s').nextAt, new Date(fresh.coldAt - KEEPALIVE_LEAD_MS).toISOString());
  assert.deepEqual(state.delivered, []);
});

test('a busy turn clears a facts wait and the next idle report starts a new one', async () => {
  const { loops, state, advance } = harness();
  state.busy = true;
  state.facts = null;
  assert.equal((await loops.start('s', 2 * HOUR)).status, 'waiting');
  state.busy = false;
  loops.onStateChange('s');
  await advance(5_000);

  state.busy = true;
  loops.onStateChange('s');
  await advance(KEEPALIVE_FACTS_WAIT_MS + 1);
  assert.equal(loops.status('s').status, 'waiting');

  state.busy = false;
  loops.onStateChange('s');
  await advance(0);
  assert.equal(loops.status('s').status, 'waiting');
  state.facts = factsAt(state.now);
  await advance(KEEPALIVE_FACTS_WAIT_MS);
  assert.equal(loops.status('s').status, 'running');
  assert.deepEqual(state.delivered, []);
});

test.each(['stopped', 'owner', 'disposed', 'end', 'busy report'] as const)(
  'a pending wake read cannot deliver after %s',
  async (cause) => {
    const held = holdFacts();
    const old = factsAt(START - 10 * MINUTE);
    const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValue(old);
    const { loops, state, advance, settle } = harness(HOUR, facts);
    const tickDue = old.coldAt - KEEPALIVE_LEAD_MS - START;
    const started = await loops.start('s', cause === 'end' ? tickDue + 1_000 : HOUR);
    facts.mockReturnValueOnce(held.promise);
    await advance(tickDue);
    assert.equal(facts.mock.calls.length, 2);
    let expected: string | undefined = cause;
    if (cause === 'stopped') loops.stop('s');
    else if (cause === 'owner') loops.onReaderInput('s');
    else if (cause === 'disposed') loops.dispose();
    else if (cause === 'end') await advance(Date.parse(started.endsAt!) - state.now);
    else {
      expected = undefined;
      state.busy = true;
      loops.onStateChange('s');
      await advance(0);
      assert.equal(loops.status('s').status, 'running');
    }
    held.resolve(old);
    await settle();
    assert.equal(facts.mock.calls[1]?.[1].aborted, true);
    assert.equal(loops.status('s').stopReason, expected);
    assert.deepEqual(state.delivered, []);
  },
);

test.each(['throw', 'reject'])('a facts read that fails with %s stops the loop at its wake', async (failure) => {
  const facts = vi.fn<KeepalivePorts['facts']>().mockReturnValueOnce(factsAt(START - 10 * MINUTE));
  facts.mockImplementation(() => {
    const error = new Error('Cannot read facts');
    if (failure === 'throw') throw error;
    return Promise.reject(error);
  });
  const { loops, state, advance, live } = harness(HOUR, facts);
  const started = await loops.start('s', HOUR);
  await advance(Date.parse(started.nextAt!) - START);
  assert.equal(loops.status('s').stopReason, 'unpaid');
  assert.deepEqual(state.delivered, []);
  assert.equal(live(), 0);
});

test('each stop reason reaches the status, and an unknown tick stops the loop', async () => {
  const outcome = async (result: KeepaliveOutcome) => {
    const { loops, state, advance } = harness();
    state.outcomes.push(result);
    await loops.start('s', 3 * HOUR);
    await advance(HOUR);
    return loops.status('s');
  };
  assert.equal((await outcome('unknown')).stopReason, 'unknown');
  const refused = await outcome('refused');
  assert.equal(refused.stopReason, 'refused');
  assert.equal(refused.reason, 'The session refused the last tick.');
  const busy = await outcome('busy');
  assert.equal(busy.status, 'stopped', 'a tick refused for busy work waits, then meets the cold boundary');
  assert.equal(busy.stopReason, 'expired');

  const { loops, state, advance } = harness();
  await loops.start('s', 3 * HOUR);
  state.admit = 'The session is unavailable in this Arc window.';
  await advance(HOUR);
  assert.equal(loops.status('s').stopReason, 'lost');
  assert.equal(loops.status('s').reason, 'The session is unavailable in this Arc window.');

  const stopped = harness();
  await stopped.loops.start('s', 3 * HOUR);
  assert.equal(stopped.loops.stop('s').stopReason, 'stopped');
  assert.equal(stopped.live(), 0);
  await stopped.loops.start('t', 3 * HOUR);
  stopped.loops.dispose();
  assert.equal(stopped.loops.status('t').stopReason, 'disposed');
  assert.equal(stopped.live(), 0);
  assert.equal(stopped.loops.status('none').status, 'none');
  await stopped.loops.start('s', HOUR);
  assert.equal(stopped.loops.status('s').status, 'running', 'a new start drops the stopped record');
});

test('a start while a tick is in flight settles after the receipt, and keeps the counts and one timer', async () => {
  const { loops, state, advance, settle, live } = harness();
  await loops.start('s', 3 * HOUR);
  state.hold = true;
  await advance(HOUR - 15 * MINUTE + 1);
  assert.equal(state.delivered.length, 1);
  assert.equal(live(), 1, 'the end time keeps its wake while the receipt is pending');
  let replied = false;
  const extended = loops.start('s', 5 * HOUR).then((reply) => ((replied = true), reply));
  await settle();
  assert.equal(replied, false, 'the start waits for the receipt');
  state.pending!('accepted');
  const reply = await extended;
  assert.equal(reply.endsAt, new Date(state.now + 5 * HOUR).toISOString());
  assert.equal(live(), 1);
  assert.equal(reply.ticks, 0);
  assert.equal(reply.unconfirmedTicks, 1);
  assert.equal(reply.spent, tickCost(state.facts as KeepaliveFacts));
  await loops.start('s', 4 * HOUR);
  assert.equal(live(), 1, 'a start on a running loop replaces its timer');
  assert.equal(loops.status('s').unconfirmedTicks, 1);
});

// Catches a tick that reaches the provider after its loop stopped, ended, or met its cold boundary while the provider
// prepared the write, as Codex does while it refreshes its skills.
test('a stop, the end time, or the cold boundary while the provider prepares the write leaves the tick unwritten', async () => {
  for (const cause of ['stop', 'end', 'cold'] as const) {
    const { loops, state, advance } = harness();
    const facts = state.facts as KeepaliveFacts;
    const due = facts.coldAt - KEEPALIVE_LEAD_MS;
    await loops.start('s', cause === 'end' ? due - state.now + MINUTE : 3 * HOUR);
    state.hold = true;
    await advance(due - state.now);
    assert.equal(state.delivered.length, 1, cause);
    assert.equal(state.check!(), null, `${cause}: the write proceeds while the loop runs`);
    if (cause === 'stop') loops.stop('s');
    else await advance(cause === 'end' ? MINUTE : facts.coldAt - state.now);
    assert.match(state.check!() ?? '', /before the tick was written/, cause);
    state.pending!('busy');
    await advance(0);
    assert.equal(loops.status('s').spent, 0, cause);
    if (cause !== 'cold') assert.equal(loops.status('s').stopReason, cause === 'stop' ? 'stopped' : 'end');
  }
});

test('a pending receipt keeps the end time, and a tick received after the loop ended counts against it', async () => {
  for (const cause of ['end', 'stop'] as const) {
    const { loops, state, advance, settle } = harness();
    const due = (state.facts as KeepaliveFacts).coldAt - KEEPALIVE_LEAD_MS;
    await loops.start('s', due - state.now + MINUTE);
    state.hold = true;
    await advance(due - state.now);
    assert.equal(state.check!(), null, 'the tick is written before the loop ends');
    if (cause === 'stop') loops.stop('s');
    else await advance(HOUR);
    const ended = loops.status('s');
    assert.equal(ended.status, 'stopped', `${cause}: status never reports a running loop past its end`);
    assert.equal(ended.stopReason, cause === 'stop' ? 'stopped' : 'end');
    state.pending!('accepted');
    await settle();
    const late = loops.status('s');
    assert.equal(late.spent, tickCost(state.facts as KeepaliveFacts), cause);
    assert.equal(late.ticks, 0, `${cause}: the facts never showed the tick`);
    assert.equal(late.unconfirmedTicks, 1, cause);
  }
});

test('a running loop whose later request bought a five-minute cache stops unpaid without another tick', async () => {
  const { loops, state, advance } = harness();
  await loops.start('s', 3 * HOUR);
  await advance(HOUR - 15 * MINUTE + 1);
  assert.equal(state.delivered.length, 1);
  state.facts = factsAt(state.now + 1_000, 5 * MINUTE);
  loops.onStateChange('s');
  await advance(0);
  assert.equal(loops.status('s').stopReason, 'unpaid');
  assert.match(loops.status('s').reason, /five minutes/);
  await advance(HOUR);
  assert.equal(state.delivered.length, 1);
});

test('a busy start waits at most until the known cold boundary', async () => {
  const { loops, state, advance } = harness();
  state.busy = true;
  state.facts = factsAt(START);
  const reply = await loops.start('s', 3 * HOUR);
  const coldAt = state.facts.coldAt;
  assert.equal(reply.status, 'waiting');
  assert.equal(reply.nextAt, new Date(coldAt).toISOString());
  await advance(coldAt - state.now);
  assert.equal(loops.status('s').stopReason, 'expired');
});

test('an idle report before the panel publishes the finished turn waits for the facts, up to a bound', async () => {
  for (const phase of ['waiting', 'running'] as const) {
    for (const published of [true, false]) {
      const { loops, state, advance } = harness();
      const name = `${phase}, ${published ? 'published' : 'never published'}`;
      state.busy = phase === 'waiting';
      await loops.start('s', 3 * HOUR);
      if (phase === 'running') {
        await advance(HOUR - 15 * MINUTE + 1);
        assert.equal(state.delivered.length, 1);
      }
      // The child reports idle while the panel still holds no basis for the finished turn.
      state.busy = false;
      state.facts = null;
      loops.onStateChange('s');
      await advance(0);
      assert.equal(loops.status('s').status, phase, `${name}: the idle report decided before publication`);
      if (published) {
        await advance(KEEPALIVE_FACTS_WAIT_MS / 2);
        state.facts = factsAt(state.now);
        loops.onFactsPublished();
        await advance(10_000);
        const status = loops.status('s');
        assert.equal(status.status, 'running', name);
        assert.equal(status.nextAt, new Date(state.facts.coldAt - KEEPALIVE_LEAD_MS).toISOString(), name);
        assert.equal(status.ticks, phase === 'running' ? 1 : 0, `${name}: the published facts confirm the tick`);
      } else {
        await advance(KEEPALIVE_FACTS_WAIT_MS);
        assert.equal(loops.status('s').stopReason, phase === 'waiting' ? 'refused' : 'unpaid', name);
      }
    }
  }
});

test('a refused restart keeps the reason the last loop ended', async () => {
  const { loops, state } = harness();
  await loops.start('s', 3 * HOUR);
  loops.stop('s');
  state.admit = 'The session is unavailable in this Arc window.';
  assert.equal((await loops.start('s', HOUR)).status, 'refused');
  assert.equal(loops.status('s').stopReason, 'stopped');
});

test('reader input through every directing callback ends the loop for both providers, and a guarded send does not', () => {
  for (const agent of ['claude', 'codex']) {
    const readerInput = vi.fn<(session: string) => void>();
    const directed = vi.fn<(session: string) => void>();
    const panel = {
      onSendPrompt: vi.fn<(...args: unknown[]) => unknown>(),
      onCompact: vi.fn<(...args: unknown[]) => unknown>(),
      onClear: vi.fn<(...args: unknown[]) => unknown>(),
      onStopTurn: vi.fn<(...args: unknown[]) => unknown>(),
      onAnswerAsk: vi.fn<(...args: unknown[]) => unknown>(),
      onReaderInput: readerInput as ((session: string) => void) | null,
      onReaderDirected: directed as ((session: string) => void) | null,
    };
    const invalidate = vi.fn<(session: string) => void>();
    const ended = vi.fn<(session: string) => void>();
    endKeepaliveOnReaderInput(panel, { invalidate }, { onReaderInput: ended });
    panel.onSendPrompt(agent, 'prompt', null, { text: 'x', assets: [] });
    panel.onAnswerAsk('answer', 'ask', 'yes');
    panel.onStopTurn(agent, 'stop');
    panel.onCompact(agent, 'compact');
    panel.onClear(agent, 'clear');
    panel.onReaderInput!('queued');
    panel.onReaderDirected!('dequeued');
    panel.onSendPrompt(agent, 'guarded', null, { text: 'x', assets: [] }, undefined, { requestId: 'r' });
    const sessions = ['prompt', 'answer', 'stop', 'compact', 'clear', 'queued', 'dequeued'];
    assert.deepEqual(
      ended.mock.calls.map(([session]) => session),
      sessions,
      agent,
    );
    assert.deepEqual(
      invalidate.mock.calls.map(([session]) => session),
      sessions.slice(0, 5),
    );
    assert.deepEqual(readerInput.mock.calls, [['queued']], 'the existing reader input handler still runs');
    assert.deepEqual(directed.mock.calls, [['dequeued']], 'the existing reader direction handler still runs');
  }
});

test('the channel keepalive handler reaches the loops with the bare session ID', async () => {
  const { loops } = harness();
  assert.equal(
    (await keepaliveRequest(loops, { sessionId: 's', keepaliveAction: 'start', durationMs: HOUR })).status,
    'running',
  );
  assert.equal((await keepaliveRequest(loops, { sessionId: 's', keepaliveAction: 'status' })).status, 'running');
  assert.equal((await keepaliveRequest(loops, { sessionId: 's', keepaliveAction: 'stop' })).stopReason, 'stopped');
});
