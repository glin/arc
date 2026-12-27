import {
  CACHE_LIFETIME_MS,
  CONSERVATIVE_CACHE_BOUNDARY_MS,
  cacheLifetimeFor,
  estimateCost,
  nextTurnFloor,
} from './pricing';
import {
  GUARDED_SEND_REASONS,
  KEEPALIVE_LIMIT_MS,
  READER_DIRECTING_CALLBACKS,
  deliverReserved,
  interveneOnReaderInput,
  type AgentMessageBinding,
  type KeepaliveParams,
  type ReservingBinding,
} from './sessionwrites';
import type { FileRevision } from './transcript';
import type { NextTurnBasis } from './turncard';

// The prompt of every tick. A reader of the transcript can tell a tick from other input by this text.
export const KEEPALIVE_TEXT = 'Keepalive tick from Arc. Reply with the single word OK.';
// A tick is due this long before the cache goes cold.
export const KEEPALIVE_LEAD_MS = 5 * 60_000;
// The spending limit counts this many output tokens for each tick's reply.
const TICK_OUTPUT_TOKENS = 1_000;
// The spending limit counts the tick text at about four characters a token.
const TICK_TEXT_TOKENS = Math.ceil(KEEPALIVE_TEXT.length / 4);
const KEEPALIVE_FACTS_READS = 7;
const KEEPALIVE_FACTS_RETRY_MS = 10_000;
export const KEEPALIVE_FACTS_WAIT_MS = (KEEPALIVE_FACTS_READS - 1) * KEEPALIVE_FACTS_RETRY_MS;
const KEEPALIVE_FACTS_READ_MS = 60_000;

// The cache facts of one session, from its latest finished model request. Prices are raw dollars. Rates are dollars per
// million tokens. `coldAt` is the instant the composer shows the cache as cold.
export interface KeepaliveFacts {
  lastRequestAt: number;
  // The context size that the Context control shows for the session, or null when it is unknown.
  contextTokens?: number | null;
  // The revision of the transcript that gave these facts.
  revision?: FileRevision;
  coldAt: number;
  lifetimeMs: number;
  warm: number;
  cold: number;
  inputRate: number;
  outputRate: number;
}

export type KeepaliveFactsResult = KeepaliveFacts | { refusal: string; lastRequestAt: number } | null;

// Derives facts from the next-turn basis. A refusal retains the request time so a loop can check its age.
export function keepaliveFactsOf(basis: NextTurnBasis | null): KeepaliveFactsResult {
  if (!basis) return null;
  const { lastRequestAt } = basis;
  if (basis.afterCompaction)
    return {
      lastRequestAt,
      refusal: 'The session compacted after its last model request, so it has no warm cache to keep.',
    };
  const tier = basis.tier ?? cacheLifetimeFor(basis.model, basis.provider);
  if (!tier) return { lastRequestAt, refusal: 'Arc does not know the cache lifetime of this model.' };
  // A tick's request holds the cached context, the last reply, and the tick text. Input and output price at that size.
  const requestTokens = basis.tokens + basis.outputTokens + TICK_TEXT_TOKENS;
  const floor = nextTurnFloor({
    contextTokens: basis.tokens,
    freshTokens: basis.outputTokens,
    requestTokens,
    model: basis.model,
    provider: basis.provider,
    contextWindow: basis.window,
    tier: basis.tier,
    inferenceClass: basis.inferenceClass,
    serviceTier: basis.serviceTier,
  });
  const output = estimateCost(
    {
      requests: 1,
      input: 0,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      cacheWrite30m: 0,
      cacheRead: 0,
      output: 1_000_000,
      thinking: 0,
    },
    basis.model,
    basis.provider,
    basis.window,
    requestTokens,
    { inferenceClass: basis.inferenceClass, serviceTier: basis.serviceTier },
  );
  if (!floor || output === null) return { lastRequestAt, refusal: 'Arc has no price for this model.' };
  const lifetimeMs = CACHE_LIFETIME_MS[tier];
  return {
    lastRequestAt,
    coldAt: basis.lastRequestAt + lifetimeMs - CONSERVATIVE_CACHE_BOUNDARY_MS,
    lifetimeMs,
    warm: floor.warm,
    cold: floor.cold,
    inputRate: floor.inputRate,
    outputRate: output,
  };
}

// The estimated price of one tick: the warm input, the tick text, and a short reply.
export function tickCost(facts: KeepaliveFacts): number {
  return (
    facts.warm + (TICK_TEXT_TOKENS * facts.inputRate) / 1_000_000 + (TICK_OUTPUT_TOKENS * facts.outputRate) / 1_000_000
  );
}

// `busy` means the tick was not written, because another delivery, queued work, or the loop's own check held it.
export type KeepaliveOutcome = 'accepted' | 'refused' | 'unknown' | 'busy';

export interface KeepalivePorts {
  now(): number;
  // Runs the work after the delay and returns a function that cancels it.
  schedule(delayMs: number, run: () => void): () => void;
  facts(session: string, signal: AbortSignal): KeepaliveFactsResult | Promise<KeepaliveFactsResult>;
  // True while the child runs a turn, or while the panel holds queued input, a pending question, or a delivery.
  busy(session: string): boolean;
  // The reason the session cannot take a tick, or null when it can.
  admit(session: string): string | null;
  idleLimitMs(): number;
  // Writes the text unless `check` returns a reason at admission or at the input write.
  deliver(session: string, text: string, check: () => string | null): Promise<KeepaliveOutcome>;
}

// Reads the facts within a deadline. A failed, aborted, or late read gives null.
export function readKeepaliveFacts(
  ports: Pick<KeepalivePorts, 'facts' | 'schedule'>,
  session: string,
  reading: AbortController,
): KeepaliveFactsResult | Promise<KeepaliveFactsResult> {
  const { signal } = reading;
  const cancel = ports.schedule(KEEPALIVE_FACTS_READ_MS, () => reading.abort());
  let result: KeepaliveFactsResult | Promise<KeepaliveFactsResult>;
  try {
    result = ports.facts(session, signal);
  } catch {
    result = null;
  }
  if (!(result instanceof Promise)) {
    cancel();
    return result;
  }
  let abort!: () => void;
  const interrupted = new Promise<null>((resolve) => {
    abort = () => resolve(null);
  });
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  return Promise.race([result.catch(() => null), interrupted]).then((facts) => {
    cancel();
    signal.removeEventListener('abort', abort);
    return signal.aborted ? null : facts;
  });
}

export type KeepaliveStopReason =
  | 'end'
  | 'budget'
  | 'expired'
  | 'owner'
  | 'stopped'
  | 'unknown'
  | 'refused'
  | 'lost'
  | 'unpaid'
  | 'unconfirmed'
  | 'disposed';

export interface KeepaliveReply {
  version: 1;
  status: 'running' | 'waiting' | 'stopped' | 'refused' | 'none';
  reason: string;
  session: string;
  endsAt: string | null;
  nextAt: string | null;
  // Ticks whose model request the facts show.
  ticks: number;
  // Ticks the session received whose model request the facts do not show.
  unconfirmedTicks: number;
  // An estimate for every tick the session received. A cache miss or a longer reply costs more.
  spent: number;
  coldPrice: number | null;
  stoppedAt?: string;
  stopReason?: KeepaliveStopReason;
}

// What the CLI receives: the window's reply, with the request ID of a start or a stop, or the transport receipt of a
// start or stop whose reply was lost.
export type KeepaliveResult =
  | (KeepaliveReply & { requestId?: string })
  | { version: 1; status: 'unknown'; requestId: string; window: string; reason: string };

const STOP_TEXT: Record<KeepaliveStopReason, string> = {
  end: 'The loop reached its end time.',
  budget: 'The next tick would cost more than a warm cache saves on the next request.',
  expired: 'The cache went cold before the next tick.',
  owner: 'Reader input to the session ended the loop.',
  stopped: 'A stop request ended the loop.',
  unknown:
    'Arc cannot tell whether the session received the last tick. Arc sends nothing more until the reader directs the session.',
  refused: 'The session refused the last tick.',
  lost: 'The session can no longer take a tick.',
  unpaid: 'Arc has no usable prompt cache information for this session.',
  unconfirmed: 'The transcript does not show the model request of the last tick.',
  disposed: 'The Arc window closed or reloaded.',
};

const RUNNING = 'Arc sends a tick five minutes before the cache goes cold.';
const WAITING = 'Arc waits for the session to turn idle and for new prompt cache information.';
const NO_FRESH_FACTS = 'Arc has no prompt cache information from a request at or after the start.';
const NONE = 'No keepalive loop runs for this session.';
const FIVE_MINUTES =
  'The cache of this session lasts five minutes. A tick every few minutes costs more than one cache rewrite.';

interface Loop {
  session: string;
  // A waiting loop needs an idle session and facts from a request at or after the start.
  phase: 'waiting' | 'running';
  startedAt: number;
  endsAt: number;
  ticks: number;
  unconfirmedTicks: number;
  spent: number;
  nextAt: number | null;
  // The cold boundary and price from the latest facts the loop read.
  coldAt: number | null;
  coldPrice: number | null;
  // The time from a request to its cold boundary, from the latest facts.
  span: number | null;
  // The time of an accepted tick whose model request the facts do not show yet.
  tickAt: number | null;
  idleAt: number | null;
  factsWait: {
    idleAt: number;
    reads: number;
    reason: KeepaliveStopReason;
    detail?: string;
  } | null;
  reading: AbortController | null;
  delivering: boolean;
  cancel: (() => void) | null;
  stoppedAt: number | null;
  stopReason: KeepaliveStopReason | null;
  detail: string | null;
}

interface StartingRead {
  loop: Loop;
  reading: AbortController;
  stateChanged: boolean;
  reply: Promise<KeepaliveReply>;
}

// Keepalive loops of one window. State lives in memory, so a reload or a closed window ends every loop.
export class KeepaliveLoops {
  private readonly loops = new Map<string, Loop>();
  // The last ended loop of each session. A tick receipt that settles after the end still adds to its spending.
  private readonly ended = new Map<string, Loop>();
  // The tick in flight for each session, including the tick of an ended loop. A start waits for its receipt.
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly starting = new Map<string, StartingRead>();

  constructor(private readonly ports: KeepalivePorts) {}

  start(session: string, durationMs: number): Promise<KeepaliveReply> {
    const pending = this.inflight.get(session);
    if (pending) return pending.then(() => this.start(session, durationMs));
    return this.begin(session, durationMs);
  }

  stop(session: string): KeepaliveReply {
    this.cancelStart(session);
    const loop = this.loops.get(session);
    if (loop) this.end(loop, 'stopped');
    return this.status(session);
  }

  status(session: string): KeepaliveReply {
    const loop = this.loops.get(session) ?? this.ended.get(session);
    if (!loop)
      return {
        version: 1,
        status: 'none',
        reason: NONE,
        session,
        endsAt: null,
        nextAt: null,
        ticks: 0,
        unconfirmedTicks: 0,
        spent: 0,
        coldPrice: null,
      };
    const reply: KeepaliveReply = {
      version: 1,
      status: loop.stopReason ? 'stopped' : loop.phase,
      reason: loop.stopReason
        ? (loop.detail ?? STOP_TEXT[loop.stopReason])
        : loop.phase === 'waiting'
          ? WAITING
          : RUNNING,
      session,
      endsAt: iso(loop.endsAt),
      nextAt: loop.nextAt === null ? null : iso(loop.nextAt),
      ticks: loop.ticks,
      unconfirmedTicks: loop.unconfirmedTicks,
      spent: loop.spent,
      coldPrice: loop.coldPrice,
    };
    if (loop.stopReason) {
      reply.stoppedAt = iso(loop.stoppedAt!);
      reply.stopReason = loop.stopReason;
    }
    return reply;
  }

  // Directing reader input ends the loop. Input from another agent, a worker report, or a task notice does not reach here.
  onReaderInput(session: string): void {
    this.cancelStart(session);
    const loop = this.loops.get(session);
    if (loop) this.end(loop, 'owner');
  }

  // A child state change can be the idle state a waiting loop needs. The check runs after the change settles.
  onStateChange(session: string): void {
    const starting = this.starting.get(session);
    const loop = starting?.loop ?? this.loops.get(session);
    if (!loop || loop.delivering) return;
    const now = this.ports.now();
    const busy = this.ports.busy(session);
    if (busy) loop.idleAt = null;
    else if (!loop.factsWait) loop.idleAt ??= now;
    if (starting) {
      starting.stateChanged = true;
      if (busy) starting.reading.abort();
      return;
    }
    if (busy) {
      loop.factsWait = null;
      const reading = loop.reading;
      loop.reading = null;
      reading?.abort();
    }
    if (loop.reading) this.showPendingReadWake(loop);
    else if (!loop.factsWait) this.wait(loop, now);
  }

  // Published facts can wake a retry whose scheduled time has arrived.
  onFactsPublished(): void {
    const now = this.ports.now();
    for (const loop of this.loops.values()) {
      if (loop.factsWait && !loop.reading && loop.nextAt !== null && loop.nextAt <= now) void this.evaluate(loop);
    }
  }

  dispose(): void {
    for (const session of this.starting.keys()) this.cancelStart(session);
    for (const loop of [...this.loops.values()]) this.end(loop, 'disposed');
  }

  private cancelStart(session: string): void {
    const starting = this.starting.get(session);
    if (!starting) return;
    this.starting.delete(session);
    this.cancelWake(starting.loop);
    starting.reading.abort();
  }

  private async begin(session: string, durationMs: number): Promise<KeepaliveReply> {
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > KEEPALIVE_LIMIT_MS)
      return this.refused(session, 'Choose a duration from one minute to 24 hours.');
    const admission = this.ports.admit(session);
    if (admission) return this.refused(session, admission);
    const now = this.ports.now();
    const existing = this.loops.get(session);
    if (existing) {
      // A new start keeps the count and spending, and schedules the next wake.
      existing.endsAt = now + durationMs;
      if (existing.reading) this.waitForRead(existing);
      else if (existing.factsWait) this.waitForRetry(existing);
      else if (existing.tickAt !== null && existing.idleAt === null)
        this.wait(existing, Math.min(existing.endsAt, existing.coldAt ?? existing.endsAt));
      else await this.evaluate(existing);
      return this.status(session);
    }
    const pending = this.starting.get(session);
    if (pending) {
      pending.loop.endsAt = now + durationMs;
      this.wait(pending.loop, pending.loop.endsAt, () => pending.reading.abort());
      return pending.reply;
    }
    const loop: Loop = {
      session,
      phase: 'running',
      startedAt: now,
      endsAt: now + durationMs,
      ticks: 0,
      unconfirmedTicks: 0,
      spent: 0,
      nextAt: null,
      coldAt: null,
      coldPrice: null,
      span: null,
      tickAt: null,
      idleAt: null,
      factsWait: null,
      reading: null,
      delivering: false,
      cancel: null,
      stoppedAt: null,
      stopReason: null,
      detail: null,
    };
    const busyAtStart = this.ports.busy(session);
    const reading = new AbortController();
    const result = readKeepaliveFacts(this.ports, session, reading);
    if (!(result instanceof Promise)) return this.finishStart(loop, result, busyAtStart, busyAtStart);
    const reply = result.then((facts) => {
      if (this.starting.get(session) !== starting) return this.refused(session, 'The keepalive start was interrupted.');
      this.starting.delete(session);
      this.cancelWake(loop);
      if (this.ports.now() >= loop.endsAt) return this.refused(session, STOP_TEXT.end);
      const currentAdmission = this.ports.admit(session);
      if (currentAdmission) return this.refused(session, currentAdmission);
      return this.finishStart(
        loop,
        reading.signal.aborted ? null : facts,
        this.ports.busy(session),
        busyAtStart || starting.stateChanged,
      );
    });
    const starting: StartingRead = { loop, reading, stateChanged: false, reply };
    this.starting.set(session, starting);
    this.wait(loop, loop.endsAt, () => reading.abort());
    return reply;
  }

  private finishStart(
    loop: Loop,
    facts: KeepaliveFactsResult,
    busy: boolean,
    needsFreshFacts: boolean,
  ): KeepaliveReply {
    const { session } = loop;
    const checkedAt = this.ports.now();
    if (checkedAt >= loop.endsAt) return this.refused(session, STOP_TEXT.end);
    if (busy || needsFreshFacts) {
      loop.phase = 'waiting';
      if (facts && !('refusal' in facts) && facts.lastRequestAt >= loop.startedAt) loop.coldAt = facts.coldAt;
      this.admitted(loop);
      if (busy) this.wait(loop, Math.min(loop.endsAt, loop.coldAt ?? loop.endsAt));
      else {
        loop.idleAt ??= checkedAt;
        this.applyFacts(loop, checkedAt, facts);
      }
      return this.status(session);
    }
    if (!facts || 'refusal' in facts) return this.refused(session, facts?.refusal ?? STOP_TEXT.unpaid);
    const refusal = this.refusal(facts, checkedAt);
    if (refusal) return this.refused(session, refusal);
    this.admitted(loop);
    this.applyFacts(loop, checkedAt, facts);
    return this.status(session);
  }

  // A refused start keeps the reason the last loop ended.
  private admitted(loop: Loop): void {
    this.ended.delete(loop.session);
    this.loops.set(loop.session, loop);
  }

  // The refusals a loop meets before its first tick.
  private refusal(facts: KeepaliveFacts, now: number): string | null {
    if (facts.lifetimeMs <= KEEPALIVE_LEAD_MS) return FIVE_MINUTES;
    const span = facts.coldAt - facts.lastRequestAt;
    if (this.ports.idleLimitMs() < span)
      return `Arc ends an idle agent after arc.agentIdleMinutes, which is shorter than the ${Math.ceil(span / 60_000)} minutes this cache stays warm. Raise that setting to keep the cache warm.`;
    if (now >= facts.coldAt) return 'The cache of this session is already cold.';
    if (tickCost(facts) > facts.cold - facts.warm)
      return 'One tick costs more than a warm cache saves on the next request.';
    return null;
  }

  private ready(loop: Loop, now: number): boolean {
    if (now >= loop.endsAt) {
      this.end(loop, 'end');
      return false;
    }
    const admission = this.ports.admit(loop.session);
    if (admission) this.end(loop, loop.phase === 'waiting' ? 'refused' : 'lost', admission);
    else if (this.ports.busy(loop.session)) {
      loop.idleAt = null;
      loop.factsWait = null;
      const coldAt = loop.tickAt !== null && loop.span !== null ? loop.tickAt + loop.span : loop.coldAt;
      if (coldAt !== null && now >= coldAt) this.end(loop, 'expired');
      else this.wait(loop, Math.min(loop.endsAt, coldAt ?? loop.endsAt));
    } else return true;
    return false;
  }

  private async evaluate(loop: Loop): Promise<void> {
    if (this.loops.get(loop.session) !== loop || loop.delivering) return;
    const now = this.ports.now();
    if (loop.reading) return;
    this.cancelWake(loop);
    if (!this.ready(loop, now)) return;
    if (loop.factsWait) loop.factsWait.reads++;

    const reading = new AbortController();
    const result = readKeepaliveFacts(this.ports, loop.session, reading);
    let facts: KeepaliveFactsResult;
    if (result instanceof Promise) {
      loop.reading = reading;
      this.waitForRead(loop);
      facts = await result;
      if (loop.reading !== reading) return;
      loop.reading = null;
      this.cancelWake(loop);
    } else facts = result;
    const checkedAt = this.ports.now();
    if (!this.ready(loop, checkedAt)) return;
    this.applyFacts(loop, checkedAt, facts);
  }

  private applyFacts(loop: Loop, now: number, facts: KeepaliveFactsResult): void {
    const idleAt = loop.idleAt;
    loop.idleAt = null;
    const requestAt = facts?.lastRequestAt;
    const staleTick = requestAt !== undefined && loop.tickAt !== null && requestAt < loop.tickAt;
    const staleStart = requestAt !== undefined && loop.phase === 'waiting' && requestAt < loop.startedAt;
    if (!facts || 'refusal' in facts || staleTick || staleStart) {
      const previous = loop.factsWait;
      const reason =
        !facts && previous
          ? previous.reason
          : staleTick
            ? 'unconfirmed'
            : loop.phase === 'waiting'
              ? 'refused'
              : 'unpaid';
      const detail =
        reason !== 'unconfirmed' && facts && 'refusal' in facts
          ? facts.refusal
          : ((previous?.reason === reason ? previous.detail : undefined) ??
            (reason === 'refused' ? NO_FRESH_FACTS : undefined));
      if (previous) {
        previous.reason = reason;
        previous.detail = detail;
        if (previous.reads < KEEPALIVE_FACTS_READS) return this.waitForRetry(loop);
      } else if (idleAt !== null) {
        loop.factsWait = { idleAt, reads: 1, reason, detail };
        return this.waitForRetry(loop);
      }
      return this.end(loop, reason, detail);
    }
    loop.factsWait = null;
    if (loop.tickAt !== null) {
      loop.ticks += loop.unconfirmedTicks;
      loop.unconfirmedTicks = 0;
      loop.tickAt = null;
    }
    if (loop.phase === 'waiting') {
      const refusal = this.refusal(facts, now);
      if (refusal) return this.end(loop, 'refused', refusal);
      loop.phase = 'running';
    } else if (facts.lifetimeMs <= KEEPALIVE_LEAD_MS) return this.end(loop, 'unpaid', FIVE_MINUTES);
    loop.coldAt = facts.coldAt;
    loop.coldPrice = facts.cold;
    loop.span = facts.coldAt - facts.lastRequestAt;
    if (now >= facts.coldAt) return this.end(loop, 'expired');
    const due = facts.coldAt - KEEPALIVE_LEAD_MS;
    if (now < due) return this.wait(loop, Math.min(loop.endsAt, due));
    const cost = tickCost(facts);
    if (loop.spent + cost > facts.cold - facts.warm) return this.end(loop, 'budget');
    this.deliver(loop, now, cost);
  }

  private nextFactsReadAt(loop: Loop): number | null {
    const idleAt = loop.factsWait?.idleAt ?? loop.idleAt;
    const reads = loop.factsWait?.reads ?? 1;
    return idleAt === null || reads >= KEEPALIVE_FACTS_READS ? null : idleAt + reads * KEEPALIVE_FACTS_RETRY_MS;
  }

  private waitForRetry(loop: Loop): void {
    const at = Math.min(loop.endsAt, this.nextFactsReadAt(loop) ?? loop.endsAt);
    if (at <= this.ports.now()) void this.evaluate(loop);
    else this.wait(loop, at);
  }

  private showPendingReadWake(loop: Loop): void {
    const at = this.nextFactsReadAt(loop);
    loop.nextAt = at !== null && at < loop.endsAt ? at : null;
  }

  private waitForRead(loop: Loop): void {
    this.showPendingReadWake(loop);
    this.scheduleWake(loop, loop.endsAt, () => this.end(loop, 'end'));
  }

  private wait(loop: Loop, at: number, run: () => void = () => void this.evaluate(loop)): void {
    loop.nextAt = at;
    this.scheduleWake(loop, at, run);
  }

  private scheduleWake(loop: Loop, at: number, run: () => void): void {
    this.cancelWake(loop);
    loop.cancel = this.ports.schedule(Math.max(0, at - this.ports.now()), () => {
      if (this.ports.now() < at) this.scheduleWake(loop, at, run);
      else run();
    });
  }

  private cancelWake(loop: Loop): void {
    loop.cancel?.();
    loop.cancel = null;
  }

  // The loop's own check at the input write. A stop, the end time, or the cold boundary leaves the tick unwritten.
  private writable(loop: Loop): string | null {
    const now = this.ports.now();
    if (this.loops.get(loop.session) !== loop) return 'The keepalive loop ended before the tick was written.';
    if (now >= loop.endsAt) return 'The keepalive loop reached its end time before the tick was written.';
    if (loop.coldAt !== null && now >= loop.coldAt) return 'The cache went cold before the tick was written.';
    return null;
  }

  private deliver(loop: Loop, at: number, cost: number): void {
    loop.delivering = true;
    loop.nextAt = null;
    // The end time keeps its own wake while the receipt is pending.
    loop.cancel = this.ports.schedule(Math.max(0, loop.endsAt - at), () => this.end(loop, 'end'));
    const settled: Promise<void> = this.ports
      .deliver(loop.session, KEEPALIVE_TEXT, () => this.writable(loop))
      .catch((): KeepaliveOutcome => 'unknown')
      .then((outcome) => {
        loop.delivering = false;
        if (this.inflight.get(loop.session) === settled) this.inflight.delete(loop.session);
        // The session received the tick, so its spending counts against this loop even after the loop ended.
        if (outcome === 'accepted') {
          loop.spent += cost;
          loop.unconfirmedTicks += 1;
          loop.tickAt = at;
        }
        if (this.loops.get(loop.session) !== loop) return;
        this.cancelWake(loop);
        if (outcome === 'unknown') return this.end(loop, 'unknown');
        if (outcome === 'refused') return this.end(loop, 'refused');
        // The tick turn and any busy work end with a state change, which checks the facts again.
        this.wait(loop, Math.min(loop.endsAt, loop.coldAt ?? loop.endsAt));
      });
    this.inflight.set(loop.session, settled);
  }

  private end(loop: Loop, reason: KeepaliveStopReason, detail?: string): void {
    if (this.loops.get(loop.session) !== loop) return;
    this.cancelWake(loop);
    loop.reading?.abort();
    loop.reading = null;
    loop.nextAt = null;
    loop.factsWait = null;
    loop.stoppedAt = this.ports.now();
    loop.stopReason = reason;
    loop.detail = detail ?? null;
    this.loops.delete(loop.session);
    this.ended.set(loop.session, loop);
  }

  private refused(session: string, reason: string): KeepaliveReply {
    return {
      version: 1,
      status: 'refused',
      reason,
      session,
      endsAt: null,
      nextAt: null,
      ticks: 0,
      unconfirmedTicks: 0,
      spent: 0,
      coldPrice: null,
    };
  }
}

function iso(at: number): string {
  return new Date(at).toISOString();
}

// What the window supplies to its keepalive loops. `child` resolves a bare session ID to its one live child, as the
// guarded send handler does.
export interface KeepaliveHost<C> {
  child(session: string): C | null;
  binding(child: C): ReservingBinding;
  dispatched(session: string): boolean;
  reserved(session: string): boolean;
  panel: {
    keepaliveEligibility(session: string, binding: AgentMessageBinding): string | null;
    agentMessageWaiting(session: string, binding: AgentMessageBinding): string | null;
    keepaliveFacts(session: string, signal: AbortSignal): KeepaliveFactsResult | Promise<KeepaliveFactsResult>;
    flushAgentQueue(session: string): void;
  };
  idleLimitMs(): number;
}

// The window's loop ports. A tick writes through the guarded child path. It never opens, resumes, or forks a session,
// shows no dialog, and is not reader input. It takes the send reservation and passes the agent message's checks at
// admission and at the input write, after the loop's own check.
export function keepaliveHostPorts<C>(
  host: KeepaliveHost<C>,
  clock: Pick<KeepalivePorts, 'now' | 'schedule'>,
): KeepalivePorts {
  return {
    now: clock.now,
    schedule: clock.schedule,
    facts: (session, signal) => host.panel.keepaliveFacts(session, signal),
    // Another delivery that waits for its receipt makes the session busy, not ineligible.
    busy: (session) => {
      const child = host.child(session);
      if (!child) return true;
      const binding = host.binding(child);
      return (
        binding.idle() !== null ||
        host.reserved(session) ||
        binding.refusal() === GUARDED_SEND_REASONS.unsettled ||
        host.panel.agentMessageWaiting(session, binding) !== null
      );
    },
    admit: (session) => {
      const child = host.child(session);
      if (!child) return 'The session has no single live agent in this Arc window.';
      if (host.dispatched(session)) return 'Arc does not keep a dispatched session warm.';
      const reason = host.panel.keepaliveEligibility(session, host.binding(child));
      return reason === GUARDED_SEND_REASONS.unsettled ? null : reason;
    },
    idleLimitMs: () => host.idleLimitMs(),
    deliver: async (session, text, check) => {
      const child = host.child(session);
      if (!child) return 'refused';
      const binding = host.binding(child);
      try {
        const receipt = await deliverReserved(
          binding,
          text,
          () =>
            check() ??
            host.panel.keepaliveEligibility(session, binding) ??
            host.panel.agentMessageWaiting(session, binding),
        );
        return !receipt || (receipt.outcome === 'refused' && receipt.unwritten) ? 'busy' : receipt.outcome;
      } finally {
        host.panel.flushAgentQueue(session);
      }
    },
  };
}

type ReaderCallback = ((...args: any[]) => unknown) | null;

// Every directing reader callback, the panel's reader input port, and its accepted reader direction port end the
// session's loop. Queue removal, queued edits, and queued compaction reach only the last. The guarded policy still
// invalidates observations first, and the panel's existing ports still run.
export function endKeepaliveOnReaderInput(
  panel: { -readonly [K in keyof typeof READER_DIRECTING_CALLBACKS]: ReaderCallback } & {
    onReaderInput: ((session: string) => void) | null;
    onReaderDirected: ((session: string) => void) | null;
  },
  policy: { invalidate(sessionId: string): void },
  loops: Pick<KeepaliveLoops, 'onReaderInput'>,
): void {
  interveneOnReaderInput(panel, {
    invalidate: (session) => {
      policy.invalidate(session);
      loops.onReaderInput(session);
    },
  });
  const readerInput = panel.onReaderInput;
  panel.onReaderInput = (session) => {
    readerInput?.(session);
    loops.onReaderInput(session);
  };
  const readerDirected = panel.onReaderDirected;
  panel.onReaderDirected = (session) => {
    readerDirected?.(session);
    loops.onReaderInput(session);
  };
}

// The window channel's keepalive handler, for params the channel validated.
export function keepaliveRequest(
  loops: Pick<KeepaliveLoops, 'start' | 'stop' | 'status'>,
  params: KeepaliveParams,
): KeepaliveReply | Promise<KeepaliveReply> {
  if (params.keepaliveAction === 'start') return loops.start(params.sessionId, params.durationMs);
  if (params.keepaliveAction === 'stop') return loops.stop(params.sessionId);
  return loops.status(params.sessionId);
}
