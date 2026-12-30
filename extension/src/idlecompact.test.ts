import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { AgentName } from './agenthost';
import type { CompactionOutcome, ReaderCompaction } from './agentwire';
import { idleChoice } from './composerview';
import {
  IdleCompaction,
  idleCompactHostPorts,
  idleCompactRequest,
  idleCompactTerms,
  type IdleSkip,
} from './idlecompact';
import { keepaliveHostPorts, type KeepaliveFactsResult } from './keepalive';
import { CONSERVATIVE_CACHE_BOUNDARY_MS } from './pricing';
import { idleCompactMinimum } from './view/idle-compaction';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 27, 12);
const SESSION = 's1';

// One window with one live child, a controlled clock, and the real host ports. `write` holds the provider write open
// the way Codex does while it waits for its skills.
function harness(agent: AgentName = 'claude') {
  const lifetimeMs = agent === 'claude' ? HOUR : 30 * MINUTE;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const state = {
    now: START,
    on: true,
    minimum: 150_000,
    busy: false,
    admit: null as string | null,
    keeping: false,
    reserved: false,
    // Whether another delivery held its reservation when the busy check ran.
    delivering: false,
    offered: true,
    barred: false,
    unsent: false,
    background: false as boolean | null,
    sole: true,
    child: { backgroundPending: false, backgroundAgents: false, scheduledWake: false, commandRunning: false },
    waiting: false,
    // Whether the transcript is still the one that the facts came from.
    unchanged: true,
    // How long the last checks before the write take.
    checkMs: 0,
    childKey: 'child' as string | null,
    lifetimeMs,
    contextTokens: 200_000 as number | null,
    // The time of the last request, when it is not the end of the last turn.
    requestAt: null as number | null,
    refusal: false,
    reads: 0,
    compacted: [] as number[],
    withdrawn: 0,
    outcome: 'completed' as CompactionOutcome | Error,
    write: null as Promise<void> | null,
    // Holds the agent's answer after the write.
    answer: null as Promise<void> | null,
    // Stops the compaction as the Cancel button does.
    cancel: null as (() => void) | null,
    skips: [] as IdleSkip[],
  };
  let endedAt = START;
  const child = {
    key: 'child',
    agent,
    state: () => state.child,
    async compactForReader(reader: ReaderCompaction) {
      if (state.write) await state.write;
      reader.beforeWrite?.();
      if (reader.signal.aborted) return 'canceled' as const;
      state.compacted.push(state.now);
      if (state.answer) await state.answer;
      if (state.outcome instanceof Error) throw state.outcome;
      return state.outcome;
    },
  };
  const other = { ...child, key: 'other' };
  const facts = (): KeepaliveFactsResult => {
    state.reads++;
    const lastRequestAt = state.requestAt ?? endedAt;
    if (state.refusal) return { lastRequestAt, refusal: 'No cache.' };
    return {
      lastRequestAt,
      contextTokens: state.contextTokens,
      coldAt: lastRequestAt + state.lifetimeMs - CONSERVATIVE_CACHE_BOUNDARY_MS,
      lifetimeMs: state.lifetimeMs,
      revision: { size: 1, mtimeMs: 1, dev: 1, ino: 1 },
      warm: 0.1,
      cold: 1,
      inputRate: 5,
      outputRate: 25,
    };
  };
  // The session's one live child, which the keepalive ports and the idle compaction ports both read.
  const live = () => (state.childKey === null ? null : state.childKey === child.key ? child : other);
  // The window's own busy check over a child that is idle and holds no work.
  const { busy } = keepaliveHostPorts(
    {
      child: live,
      binding: () => ({ idle: () => null, refusal: () => null }),
      reserved: () => state.delivering,
      panel: { agentMessageWaiting: () => null },
    } as unknown as Parameters<typeof keepaliveHostPorts>[0],
    { now: () => state.now, schedule: () => () => {} },
  );
  const idle = new IdleCompaction(
    idleCompactHostPorts(
      {
        skipped: (reason) => state.skips.push(reason),
        on: () => state.on,
        minimum: () => state.minimum,
        child: live,
        waiting: () => (state.waiting ? 'Waiting.' : null),
        keeping: () => state.keeping,
        reserve: () => (state.reserved ? null : () => {}),
        withActivity: async (key, work) => (key === child.key ? work(child) : null),
        sole: async () => state.sole,
        panel: {
          idleCompactOffered: () => state.offered,
          idleCompactBarred: () => state.barred,
          hasUnsentInput: () => state.unsent,
          guardedTargetFacts: () => ({ background: state.background }),
          keepaliveFactsCurrent: () => state.unchanged,
          compactWhenIdle: async (_session, check, deliver) => {
            const stop = new AbortController();
            state.cancel = () => stop.abort();
            await deliver({
              signal: stop.signal,
              ending() {},
              unknown() {},
              beforeWrite: () => {
                if (check() === null) return;
                state.withdrawn++;
                stop.abort();
              },
            });
            state.busy = false;
          },
          flushAgentQueue() {},
        },
      },
      {
        now: () => state.now,
        schedule: (delayMs, run) => {
          const timer = { at: state.now + delayMs, run, live: true };
          timers.push(timer);
          return () => (timer.live = false);
        },
        facts,
        busy: (session) => state.busy || busy(session),
        admit: () => {
          state.now += state.checkMs;
          return state.admit;
        },
      },
    ),
  );
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const report = (busy: boolean, exited = false) => {
    state.busy = busy;
    idle.onStateChange({ key: 'child', agent, sessionId: SESSION, busy, exited });
  };
  return {
    idle,
    state,
    settle,
    report,
    live: () => timers.filter((one) => one.live).length,
    // Runs one turn of the given length, which ends at the clock's time.
    turn: (ms = MINUTE) => {
      report(true);
      state.now += ms;
      endedAt = state.now;
      report(false);
    },
    advance: async (ms: number) => {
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
    },
    // The machine sleeps, so the clock jumps and every timer fires late.
    sleep: async (ms: number) => {
      state.now += ms;
      for (const timer of timers.filter((one) => one.live)) {
        timer.live = false;
        timer.run();
      }
      await settle();
    },
  };
}

test.each([
  ['claude', 57],
  ['codex', 27],
] as const)('an idle %s session compacts once, %i minutes after its last request', async (agent, minutes) => {
  const h = harness(agent);
  assert.equal(idleCompactTerms(agent, 150_000).minutes, minutes);
  h.turn();
  const ended = h.state.now;
  await h.advance(5 * HOUR);
  assert.deepEqual(h.state.compacted, [ended + minutes * MINUTE]);
  h.turn();
  await h.advance(5 * HOUR);
  assert.equal(h.state.compacted.length, 2, 'a later turn did not arm a new attempt');
  assert.deepEqual(h.state.skips, [], 'a completed compaction gave a reason');
  if (agent !== 'codex') return;
  h.turn();
  h.state.child.commandRunning = true;
  await h.advance(5 * HOUR);
  assert.equal(h.state.compacted.length, 2, 'a command that outlives its turn did not hold the attempt');
});

test('a long turn waits ten idle minutes, and its own request sets the time', async () => {
  const h = harness();
  h.turn(50 * MINUTE);
  const ended = h.state.now;
  h.state.requestAt = ended - 45 * MINUTE;
  await h.advance(HOUR);
  assert.deepEqual(h.state.compacted, [ended + 12 * MINUTE]);
  h.turn(50 * MINUTE);
  const again = h.state.now;
  h.state.requestAt = again - 48 * MINUTE;
  await h.advance(HOUR);
  assert.deepEqual(h.state.compacted.slice(1), [again + 10 * MINUTE]);
  h.turn(50 * MINUTE);
  h.state.requestAt = h.state.now - 49 * MINUTE;
  await h.advance(HOUR);
  assert.equal(h.state.compacted.length, 2, 'the rest after the turn passed the cold boundary');
  // Background work that ends between the first cache read and the due time holds nothing.
  h.turn(50 * MINUTE);
  const last = h.state.now;
  h.state.requestAt = last;
  h.state.child.backgroundPending = true;
  await h.advance(20 * MINUTE);
  h.state.child.backgroundPending = false;
  await h.advance(HOUR);
  assert.deepEqual(h.state.compacted.slice(2), [last + 57 * MINUTE]);
});

// Each change comes after the turn ends and before the attempt is due. The last value is the one reason that Arc counts.
test.each<[string, (h: ReturnType<typeof harness>) => void, IdleSkip?]>([
  ['the choice is off', (h) => (h.state.on = false)],
  ['the cache lasts five minutes', (h) => (h.state.lifetimeMs = 5 * MINUTE), 'cache'],
  ['the context size is unknown', (h) => (h.state.contextTokens = null), 'context'],
  ['the context is under the minimum', (h) => (h.state.contextTokens = 149_999), 'context'],
  ['the session has no usable cache', (h) => (h.state.refusal = true), 'cache'],
  ['another process made a later request', (h) => (h.state.requestAt = h.state.now + 6_000), 'cache'],
  ['the last request is older than the turn', (h) => (h.state.requestAt = h.state.now - 2 * MINUTE), 'cache'],
  ['another process can write to the session', (h) => (h.state.sole = false), 'other'],
  ['another delivery holds the session at the busy check', (h) => (h.state.delivering = true), 'work'],
  ['another delivery holds the session at the write', (h) => (h.state.reserved = true), 'other'],
  ['the window cannot confirm an earlier delivery', (h) => (h.state.admit = 'Blocked.'), 'other'],
  ['a turn, a question, or queued input is open', (h) => (h.state.busy = true), 'work'],
  ['the draft has content', (h) => (h.state.unsent = true), 'unsent'],
  ['a keepalive loop runs over a draft', (h) => (h.state.keeping = h.state.unsent = true), 'unsent'],
  ['an agent runs the session', (h) => (h.state.offered = false), 'other'],
  ['a keepalive loop runs', (h) => (h.state.keeping = true), 'keepalive'],
  ['the child has background work', (h) => (h.state.child.backgroundPending = true), 'work'],
  ['the session list shows background work', (h) => (h.state.background = true), 'work'],
  ['Claude scheduled a wake', (h) => (h.state.child.scheduledWake = true), 'work'],
  ['the process closed', (h) => ((h.state.childKey = null), h.report(false, true))],
  ['another process of this window holds the session', (h) => (h.state.childKey = 'other'), 'other'],
  ['another process of this window runs a turn', (h) => ((h.state.childKey = 'other'), (h.state.busy = true)), 'other'],
  ['the session has two live processes', (h) => (h.state.childKey = null), 'other'],
])('an idle session stays as it is when %s', async (_name, change, skip) => {
  const h = harness();
  h.turn();
  change(h);
  await h.advance(58 * MINUTE);
  assert.deepEqual(h.state.compacted, []);
  // The block ends while the cache is still warm. The dropped attempt stays dropped.
  const { skips } = h.state;
  Object.assign(h.state, harness().state, { now: h.state.now, on: true, skips });
  await h.advance(5 * HOUR);
  assert.deepEqual([h.state.compacted, skips], [[], skip ? [skip] : []]);
  assert.equal(h.live(), 0);
});

test('both agents compact from the minimum context that applies when the attempt is due', async () => {
  for (const agent of ['claude', 'codex'] as const)
    for (const minimum of [80_000, 150_000, 300_000])
      for (const [tokens, compacts] of [
        [minimum - 1, 0],
        [minimum, 1],
      ]) {
        const h = harness(agent);
        h.state.contextTokens = tokens;
        h.turn();
        h.state.minimum = minimum;
        await h.advance(HOUR);
        assert.equal(h.state.compacted.length, compacts, `${agent} at ${tokens} of ${minimum}`);
      }
});

test('a minimum setting that Arc cannot use falls back to the lowest or the default one', () => {
  assert.deepEqual(
    [200_000, 150_000.4, 50_000, 49_999, -1, null, '90000', NaN].map(idleCompactMinimum),
    [200_000, 150_000, 50_000, 50_000, 50_000, 150_000, 150_000, 150_000],
  );
});

test('a change of the VS Code setting starts and ends the waits of the sessions that follow it', async () => {
  for (const [saved, whileOff, whileOn] of [
    [undefined, 0, 1],
    [true, 1, 1],
    [false, 0, 0],
  ] as const) {
    const h = harness();
    const change = (setting: boolean) => {
      h.state.on = idleChoice({ compactWhenIdle: saved }, setting).on;
      h.idle.onChoice();
    };
    change(false);
    h.turn();
    const ended = h.state.now;
    for (const setting of [true, false, true]) {
      change(setting);
      assert.equal(h.live(), setting ? whileOn : whileOff, `saved ${saved}, setting ${setting}`);
    }
    await h.advance(HOUR);
    assert.deepEqual(h.state.compacted, whileOn ? [ended + 57 * MINUTE] : [], `saved ${saved}`);
  }
});

test('the VS Code setting never arms a turn that the reader already returned to, and a session choice does', async () => {
  const h = harness();
  h.state.on = false;
  h.turn();
  h.idle.onReaderInput(SESSION);
  h.state.on = true;
  h.idle.onChoice();
  assert.equal(h.live(), 0);
  h.idle.onChoice(SESSION);
  assert.equal(h.live(), 1);
  h.state.on = false;
  h.idle.onChoice();
  h.turn();
  h.state.on = true;
  h.idle.onChoice();
  assert.equal(h.live(), 1, 'the next turn kept the mark of the earlier one');
});

test('a session that an agent runs starts no wait and no read while the setting is on', async () => {
  const h = harness();
  h.state.barred = true;
  h.turn();
  h.idle.onChoice();
  assert.equal(h.live(), 0);
  await h.advance(5 * HOUR);
  assert.deepEqual([h.state.reads, h.state.compacted], [0, []]);
});

test('reader input ends the attempt until another turn ends', async () => {
  const h = harness();
  h.turn();
  await h.advance(30 * MINUTE);
  h.idle.onReaderInput('another session');
  assert.equal(h.live(), 1);
  h.idle.onReaderInput(SESSION);
  assert.equal(h.live(), 0);
  // The reader turns the choice off and on again. The canceled attempt stays canceled.
  h.state.on = false;
  h.idle.onChoice(SESSION);
  h.state.on = true;
  h.idle.onChoice(SESSION);
  await h.advance(HOUR);
  assert.deepEqual(h.state.compacted, []);
  h.turn();
  await h.advance(HOUR);
  assert.deepEqual([h.state.compacted.length, h.state.skips], [1, []]);
});

test('the choice arms the last turn that ended and cancels at once', async () => {
  const h = harness();
  h.state.on = false;
  h.turn();
  const ended = h.state.now;
  await h.advance(20 * MINUTE);
  assert.deepEqual([h.live(), h.state.reads], [0, 0], 'a session with the choice off had a timer or a read');
  h.state.on = true;
  h.idle.onChoice(SESSION);
  assert.equal(h.live(), 1);
  h.state.on = false;
  h.idle.onChoice(SESSION);
  assert.equal(h.live(), 0);
  h.state.on = true;
  h.idle.onChoice(SESSION);
  await h.advance(HOUR);
  assert.deepEqual(h.state.compacted, [ended + 57 * MINUTE]);
});

test('the choice arms nothing for a session whose turn this window did not see', async () => {
  const h = harness();
  h.report(false);
  h.idle.onChoice(SESSION);
  await h.advance(HOUR);
  assert.deepEqual([h.live(), h.state.compacted], [0, []]);
});

test('a turn that starts takes over from the attempt of the last one', async () => {
  const h = harness();
  h.turn();
  await h.advance(50 * MINUTE);
  h.report(true);
  assert.equal(h.live(), 0);
  await h.advance(10 * MINUTE);
  h.report(false);
  assert.deepEqual([h.live(), h.state.compacted], [1, []]);
});

test('a computer that slept past the cold boundary compacts nothing on wake', async () => {
  const h = harness();
  h.turn();
  await h.advance(20 * MINUTE);
  await h.sleep(40 * MINUTE);
  assert.deepEqual([h.state.compacted, h.live(), h.state.skips], [[], 0, ['cache']]);
});

test.each<[string, (h: ReturnType<typeof harness>) => void, IdleSkip?]>([
  ['a prompt arrives', (h) => h.idle.onReaderInput(SESSION)],
  ['the choice turns off', (h) => ((h.state.on = false), h.idle.onChoice(SESSION))],
  ['the draft gets content', (h) => (h.state.unsent = true), 'unsent'],
  ['the window cannot confirm a delivery', (h) => (h.state.admit = 'Blocked.'), 'other'],
  ['the cache goes cold', (h) => (h.state.now += 2 * MINUTE), 'cache'],
  ['the cache goes cold during the last checks', (h) => (h.state.checkMs = 2 * MINUTE), 'cache'],
  ['another writer adds to the transcript', (h) => (h.state.unchanged = false), 'other'],
  ['a question opens', (h) => (h.state.waiting = true), 'work'],
  ['the minimum context rises', (h) => (h.state.minimum = 250_000), 'context'],
])('the provider write is withheld when %s after the reservation', async (_name, change, skip) => {
  const h = harness('codex');
  let release!: () => void;
  h.state.write = new Promise((resolve) => (release = resolve));
  h.turn();
  await h.advance(27 * MINUTE);
  // The command turn makes the child busy before the write.
  h.report(true);
  change(h);
  release();
  await h.settle();
  assert.deepEqual([h.state.compacted, h.state.withdrawn], [[], 1]);
  h.report(false);
  await h.advance(HOUR);
  assert.deepEqual(h.state.compacted, [], 'a later idle report compacted the session');
  assert.deepEqual(h.state.skips, skip ? [skip] : []);
});

test.each<[string, CompactionOutcome | Error, IdleSkip[], ((h: ReturnType<typeof harness>) => void)?]>([
  ['fails', new Error('Not enough messages to compact.'), ['failed']],
  ['fails after reader input', new Error('The process closed.'), [], (h) => h.idle.onReaderInput(SESSION)],
  ['fails after the reader cancels it', new Error('The process closed.'), [], (h) => h.state.cancel!()],
  ['is canceled', 'canceled', []],
  ['has an unknown end', 'unknown', []],
])('a compaction that %s gives a reason only for a failure', async (_name, outcome, skips, act) => {
  const h = harness();
  let release!: () => void;
  h.state.answer = new Promise((resolve) => (release = resolve));
  h.state.outcome = outcome;
  h.turn();
  await h.advance(57 * MINUTE);
  act?.(h);
  release();
  await h.settle();
  assert.deepEqual([h.state.compacted.length, h.state.skips], [1, skips]);
});

test('the compaction itself arms no other attempt', async () => {
  const h = harness();
  let release!: () => void;
  h.state.write = new Promise((resolve) => (release = resolve));
  h.turn();
  await h.advance(57 * MINUTE);
  h.report(true);
  release();
  h.report(false);
  await h.settle();
  assert.deepEqual([h.state.compacted.length, h.live()], [1, 0]);
});

test('a request reads and changes the choice only for a session that can compact when idle', async () => {
  const saved = new Map<string, { compactWhenIdle?: boolean }>();
  const applied: (boolean | undefined)[] = [];
  const ports = {
    terms: (session: string) => (session === SESSION ? idleCompactTerms('codex', 150_000) : null),
    setting: () => false,
    saved: (session: string) => saved.get(session) ?? {},
    save: async (session: string, choice: { compactWhenIdle?: boolean }) => void saved.set(session, choice),
    apply: (session: string) => void applied.push(saved.get(session)?.compactWhenIdle),
  };
  const ask = (idleCompact: 'on' | 'off' | 'status', sessionId = SESSION) =>
    idleCompactRequest(ports, { sessionId, idleCompact });
  assert.equal((await ask('status')).status, 'off');
  const on = await ask('on');
  assert.equal(on.status, 'on');
  assert.match(on.reason, /about 27 minutes after the last model request.*at least 150k tokens/);
  assert.equal((await ask('status')).status, 'on');
  assert.equal((await ask('off')).status, 'off');
  const refused = await ask('on', 'agent-run');
  assert.deepEqual([refused.status, 'followsSetting' in refused], ['refused', false]);
  assert.deepEqual([...saved.keys()], [SESSION]);
  ports.save = async () => {
    throw new Error('disk full');
  };
  await assert.rejects(ask('on'), /disk full/);
  assert.deepEqual(applied, [true, undefined], 'the wait changes after each save and never after a failed one');
});

test('a request saves a choice only when it differs from the VS Code setting', async () => {
  for (const setting of [false, true])
    for (const before of [undefined, false, true])
      for (const request of ['status', 'on', 'off'] as const) {
        let saved = before;
        const reply = await idleCompactRequest(
          {
            terms: () => idleCompactTerms('claude', 150_000),
            setting: () => setting,
            saved: () => ({ compactWhenIdle: saved }),
            save: async (_session, { compactWhenIdle }) => void (saved = compactWhenIdle),
            apply() {},
          },
          { sessionId: SESSION, idleCompact: request },
        );
        const on = request === 'status' ? (before ?? setting) : request === 'on';
        const kept = request === 'status' ? before : on === setting ? undefined : on;
        const name = `setting ${setting}, saved ${before}, request ${request}`;
        assert.deepEqual(
          [saved, reply.status, reply.followsSetting],
          [kept, on ? 'on' : 'off', kept === undefined],
          name,
        );
        const words =
          kept === undefined ? `${reply.status}, as in the VS Code setting.` : `${reply.status} for this session.`;
        assert.ok(reply.reason.startsWith(`Compact when idle is ${words}`), `${name}: ${reply.reason}`);
      }
});
