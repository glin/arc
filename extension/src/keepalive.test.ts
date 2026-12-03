import assert from 'node:assert/strict';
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
} from './keepalive';
import { CONSERVATIVE_CACHE_BOUNDARY_MS } from './pricing';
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

// Injected ports with a controlled clock. Each delivery records its time and resolves with the next queued outcome.
function harness(lifetimeMs = HOUR) {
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
    facts: () => state.facts,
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
  const advance = async (ms: number) => {
    const end = state.now + ms;
    for (;;) {
      const next = timers.filter((one) => one.live && one.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      state.now = Math.max(state.now, next.at);
      next.live = false;
      next.run();
      await settle();
    }
    state.now = end;
  };
  const live = () => timers.filter((one) => one.live).length;
  return { loops, state, advance, settle, live };
}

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

test('a session without facts refuses a start', async () => {
  const { loops, state } = harness();
  state.facts = null;
  const reply = await loops.start('s', HOUR);
  assert.equal(reply.status, 'refused');
  assert.match(reply.reason, /no cache facts/);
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

test('each stop reason reaches the status, and an unknown tick stops the loop', async () => {
  const outcome = async (result: KeepaliveOutcome) => {
    const { loops, state, advance } = harness();
    state.outcomes.push(result);
    await loops.start('s', 3 * HOUR);
    await advance(HOUR);
    return loops.status('s');
  };
  assert.equal((await outcome('unknown')).stopReason, 'unknown');
  assert.equal((await outcome('refused')).stopReason, 'refused');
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
  const reply = await loops.start('s', 3 * HOUR);
  const coldAt = (state.facts as KeepaliveFacts).coldAt;
  assert.equal(reply.status, 'waiting');
  assert.equal(reply.nextAt, new Date(coldAt).toISOString());
  await advance(coldAt - state.now);
  assert.equal(loops.status('s').stopReason, 'expired');
});

// Catches a refusal or an unpaid stop taken from the facts the panel held before it read the finished turn.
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
        await advance(0);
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
