import type { AgentName } from './agenthost';
import type { CompactionOutcome, ReaderCompaction } from './agentwire';
import {
  failedCompactionDelivery,
  idleChoice,
  requestedIdleChoice,
  type CompactionDelivery,
  type SessionSettingSelection,
} from './composerview';
import { readKeepaliveFacts, type KeepaliveFacts, type KeepaliveFactsResult, type KeepalivePorts } from './keepalive';
import { CACHE_LIFETIME_MS } from './pricing';
import type { IdleCompactParams } from './sessionwrites';
import type { FileRevision } from './transcript';
import { formatTokens } from './view/tokens';

const MINUTE_MS = 60_000;
// An attempt is due this long before the provider's own cache expiry.
const IDLE_COMPACT_LEAD_MS = 3 * MINUTE_MS;
// An attempt waits at least this long after the turn ended, because a long turn can end with its cache almost cold.
const IDLE_COMPACT_REST_MS = 10 * MINUTE_MS;
// The model request of a turn can carry a record time this long after the child reported the turn over.
const RECORD_SLACK_MS = 5_000;

// Each agent's wait after the last model request.
const IDLE_COMPACT_WAIT_MS: Record<AgentName, number> = {
  claude: CACHE_LIFETIME_MS['1h'] - IDLE_COMPACT_LEAD_MS,
  codex: CACHE_LIFETIME_MS['30m'] - IDLE_COMPACT_LEAD_MS,
};

// The figures that the Compact when idle button names in its hint.
export function idleCompactTerms(agent: AgentName, minimum: number): { minutes: number; minimum: number } {
  return { minutes: Math.round(IDLE_COMPACT_WAIT_MS[agent] / MINUTE_MS), minimum };
}

export interface IdleCompactReply {
  version: 1;
  session: string;
  status: 'on' | 'off' | 'refused';
  // Whether the session follows the VS Code setting. Absent from a refusal.
  followsSetting?: boolean;
  reason: string;
}

// Answers `arc compact idle`. A save that fails rejects and leaves the choice and the wait as they were.
export async function idleCompactRequest(
  ports: {
    terms(session: string): ReturnType<typeof idleCompactTerms> | null;
    setting(): boolean;
    saved(session: string): Pick<SessionSettingSelection, 'compactWhenIdle'>;
    // Saves the choice, then updates what `saved` returns.
    save(session: string, choice: Pick<SessionSettingSelection, 'compactWhenIdle'>): Promise<void>;
    // Shows the saved choice, and arms or ends the wait.
    apply(session: string): void;
  },
  { sessionId: session, idleCompact }: IdleCompactParams,
): Promise<IdleCompactReply> {
  const terms = ports.terms(session);
  if (!terms)
    return {
      version: 1,
      session,
      status: 'refused',
      reason: 'This window does not list the session, or an agent runs it. Nothing changed.',
    };
  if (idleCompact !== 'status') {
    await ports.save(session, requestedIdleChoice(idleCompact === 'on', ports.setting()));
    ports.apply(session);
  }
  const { on, own } = idleChoice(ports.saved(session), ports.setting());
  const state = `Compact when idle is ${on ? 'on' : 'off'}${own ? ' for this session' : ', as in the VS Code setting'}.`;
  return {
    version: 1,
    session,
    status: on ? 'on' : 'off',
    followsSetting: !own,
    reason: on
      ? `${state} Arc compacts the session about ${terms.minutes} minutes after the last model request of a turn, if no input arrives first and it holds at least ${formatTokens(terms.minimum)} tokens.`
      : state,
  };
}

// Why an attempt was dropped, for the panel usage metrics. A closed list, so no other text can reach a count.
// - `context`: the context is under the minimum, or its size is unknown.
// - `unsent`: the prompt box holds input that is not sent.
// - `keepalive`: a keepalive loop runs or waits for the session.
// - `work`: the busy check holds for the child that ran the turn, or the session has a question, waiting messages,
//   background work, a scheduled wake, or a running command.
// - `cache`: the cache is cold, or no usable cache facts of the turn exist.
// - `failed`: the agent process refused the compaction or failed it.
// - `other`: every other block, such as a busy check that holds while that child is not the session's one live child.
export type IdleSkip = 'context' | 'unsent' | 'keepalive' | 'work' | 'cache' | 'failed' | 'other';

// `ended` is the normal end of an attempt: the reader acted, another turn started, the process closed, or the choice is
// off. It is not reported.
type IdleRefusal = IdleSkip | 'ended';

// The state of a child as the timer reads it.
export interface IdleChildState {
  key: string;
  agent: AgentName;
  sessionId: string | null;
  busy: boolean;
  exited: boolean;
}

export interface IdleCompactPorts extends Pick<KeepalivePorts, 'now' | 'schedule' | 'facts' | 'admit'> {
  // Whether the choice that applies to the session is on.
  on(session: string): boolean;
  // The smallest context that Arc compacts now.
  minimum(): number;
  // The reason that the busy check holds the attempt, or null when the session is not busy.
  busy(session: string, child: string): IdleSkip | null;
  // The reason that unsent input, other work, or the session's own kind holds the attempt, or null. The state of the
  // child's turn is not a reason here, because the attempt reads this again while its own command runs.
  held(session: string, child: string): IdleSkip | null;
  // Whether the transcript is still the one that gave the facts.
  unchanged(session: string, facts: KeepaliveFacts): boolean;
  // Whether no other process can write to the session.
  sole(session: string, child: string): Promise<boolean>;
  // Compacts through the named child, unless `check` gives a reason at the provider write. Resolves to `failed` when the
  // agent failed the compaction, `other` when another delivery holds the session, and null otherwise.
  compact(session: string, child: string, check: () => string | null): Promise<IdleSkip | null>;
  // Hears the first reason that dropped an attempt, once for each dropped attempt.
  skipped(reason: IdleSkip): void;
}

interface Attempt {
  cancel: (() => void) | null;
  reading: AbortController | null;
  // The cache facts of the last read.
  facts: KeepaliveFacts | null;
  // The attempt handed its command to the child. The child's next busy and idle reports are its own.
  delivering: boolean;
  canceled: boolean;
}

// The last turn that a child of this window ran.
interface ChildTurn {
  child: string;
  agent: AgentName;
  session: string;
  startedAt: number;
  endedAt: number | null;
  // An attempt for this turn ended. No other one starts until another turn ends.
  spent: boolean;
  // The reader acted after the turn ended, while no attempt waited.
  touched: boolean;
  attempt: Attempt | null;
}

// Compacts a session once, shortly before its prompt cache expires, when the reader turned the choice on and stayed
// away. State lives in memory, so a reload arms nothing. Each turn has at most one timer, and no timer repeats.
export class IdleCompaction {
  private readonly turns = new Map<string, ChildTurn>();

  constructor(private readonly ports: IdleCompactPorts) {}

  onStateChange(state: IdleChildState): void {
    const turn = this.turns.get(state.key);
    if (state.exited) {
      if (turn) this.drop(turn);
      this.turns.delete(state.key);
      return;
    }
    if (turn?.attempt?.delivering && !turn.attempt.canceled) return;
    if (state.busy) {
      if (turn && turn.endedAt === null) return;
      if (turn) this.drop(turn);
      this.turns.set(state.key, {
        child: state.key,
        agent: state.agent,
        session: state.sessionId ?? '',
        startedAt: this.ports.now(),
        endedAt: null,
        spent: false,
        touched: false,
        attempt: null,
      });
      return;
    }
    if (!turn || turn.endedAt !== null || !state.sessionId) return;
    turn.session = state.sessionId;
    turn.endedAt = this.ports.now();
    this.arm(turn);
  }

  // Any reader action for the session, including a draft edit, ends its attempt for good.
  onReaderInput(session: string): void {
    for (const turn of this.turns.values()) {
      if (turn.session !== session) continue;
      if (turn.attempt) this.drop(turn);
      else if (turn.endedAt !== null) turn.touched = true;
    }
  }

  // Turning the choice on arms the last turn that ended. Turning it off cancels at once. A change of the VS Code setting
  // names no session and applies to every one, but it arms no turn that the reader already returned to.
  onChoice(session?: string): void {
    for (const turn of this.turns.values()) {
      if (session !== undefined && turn.session !== session) continue;
      if (this.ports.on(turn.session)) {
        if (session !== undefined || !turn.touched) this.arm(turn);
      } else if (turn.attempt) {
        const { delivering } = turn.attempt;
        this.drop(turn);
        // Turning the choice off ended this wait. An attempt that never started can still run after the reader turns it
        // on again.
        turn.spent = delivering;
      }
    }
  }

  dispose(): void {
    for (const turn of this.turns.values()) this.drop(turn);
    this.turns.clear();
  }

  private arm(turn: ChildTurn): void {
    if (turn.spent || turn.attempt || turn.endedAt === null || !this.ports.on(turn.session)) return;
    turn.attempt = { cancel: null, reading: null, facts: null, delivering: false, canceled: false };
    // The request that filled the cache cannot be older than the turn, so nothing is due before this time.
    this.wait(
      turn,
      turn.attempt,
      Math.max(turn.endedAt + IDLE_COMPACT_REST_MS, turn.startedAt + IDLE_COMPACT_WAIT_MS[turn.agent]),
    );
  }

  private wait(turn: ChildTurn, attempt: Attempt, at: number): void {
    attempt.cancel = this.ports.schedule(Math.max(0, at - this.ports.now()), () => {
      if (this.ports.now() < at) this.wait(turn, attempt, at);
      else void this.run(turn, attempt);
    });
  }

  private drop(turn: ChildTurn): void {
    const { attempt } = turn;
    if (!attempt) return;
    turn.spent = true;
    attempt.canceled = true;
    attempt.cancel?.();
    attempt.reading?.abort();
    if (!attempt.delivering) turn.attempt = null;
  }

  private skip(turn: ChildTurn, reason: IdleRefusal): void {
    this.drop(turn);
    this.report(reason);
  }

  private report(reason: IdleRefusal | null): void {
    if (reason !== null && reason !== 'ended') this.ports.skipped(reason);
  }

  // Whether the due attempt can still start.
  private open(turn: ChildTurn, attempt: Attempt): boolean {
    if (attempt.canceled) return false;
    const reason = this.ports.busy(turn.session, turn.child) ?? this.refusal(turn, attempt);
    if (reason === null) return true;
    this.skip(turn, reason);
    return false;
  }

  private refusal(turn: ChildTurn, attempt: Attempt): IdleRefusal | null {
    if (attempt.canceled || this.turns.get(turn.child) !== turn || !this.ports.on(turn.session)) return 'ended';
    const { facts } = attempt;
    if (!facts) return 'cache';
    if ((facts.contextTokens ?? 0) < this.ports.minimum()) return 'context';
    if (this.ports.admit(turn.session) !== null) return 'other';
    const reason = this.ports.held(turn.session, turn.child);
    if (reason !== null) return reason;
    // The checks above can read files while another process writes, so the transcript comes after them and the clock last.
    if (!this.ports.unchanged(turn.session, facts)) return 'other';
    return this.ports.now() >= facts.coldAt ? 'cache' : null;
  }

  private async run(turn: ChildTurn, attempt: Attempt): Promise<void> {
    const reading = (attempt.reading = new AbortController());
    const facts = await readKeepaliveFacts(this.ports, turn.session, reading);
    attempt.reading = null;
    if (attempt.canceled) return;
    if (!compactable(turn, facts)) return this.skip(turn, 'cache');
    attempt.facts = facts;
    // Work that runs before the due time does not block the attempt.
    const due = facts.lastRequestAt + facts.lifetimeMs - IDLE_COMPACT_LEAD_MS;
    if (this.ports.now() < due) return this.wait(turn, attempt, due);
    if (!this.open(turn, attempt)) return;
    const sole = await this.ports.sole(turn.session, turn.child).catch(() => false);
    if (attempt.canceled) return;
    if (!sole) return this.skip(turn, 'other');
    if (!this.open(turn, attempt)) return;
    turn.spent = true;
    attempt.delivering = true;
    let refused: IdleRefusal | null = null;
    const check = () => {
      const reason = this.refusal(turn, attempt);
      refused ??= reason;
      return reason;
    };
    const result = await this.ports.compact(turn.session, turn.child, check).catch(() => null);
    if (turn.attempt === attempt) turn.attempt = null;
    if (!attempt.canceled) this.report(refused ?? result);
  }
}

// Whether the turn's own last request filled the cache. A five-minute cache is always cold when the rest after the turn
// ends, so its attempt ends at the cold boundary.
function compactable(turn: ChildTurn, facts: KeepaliveFactsResult): facts is KeepaliveFacts {
  if (!facts || 'refusal' in facts || turn.endedAt === null) return false;
  return facts.lastRequestAt >= turn.startedAt && facts.lastRequestAt <= turn.endedAt + RECORD_SLACK_MS;
}

// The child as an attempt uses it. `AgentSession` implements it.
export interface IdleChild {
  readonly key: string;
  readonly agent: AgentName;
  state(): {
    backgroundPending?: boolean;
    backgroundAgents?: boolean;
    scheduledWake?: boolean;
    commandRunning?: boolean;
  };
  compactForReader(reader: ReaderCompaction): Promise<CompactionOutcome>;
}

// What the window supplies to its idle compactions.
export interface IdleCompactHost<C extends IdleChild> {
  on(session: string): boolean;
  minimum(): number;
  // The one live child of the session, as the keepalive ports resolve it.
  child(session: string): C | null;
  // The question, pending input, or observed background work of the session, or null. It does not count the state of a
  // compaction that already started.
  waiting(session: string, child: C): string | null;
  // Whether a keepalive loop runs or waits for the session.
  keeping(session: string): boolean;
  // Counts the reason that dropped an attempt.
  skipped?(reason: IdleSkip): void;
  // Reserves the session against other writes, or null when another delivery holds it.
  reserve(session: string): (() => void) | null;
  withActivity<T>(key: string, work: (child: C) => Promise<T>): Promise<T | null>;
  // Whether no other process can write to the session of this child.
  sole(child: C): Promise<boolean>;
  panel: {
    idleCompactOffered(session: string): boolean;
    idleCompactBarred(session: string): boolean;
    hasUnsentInput(session: string): boolean;
    guardedTargetFacts(session: string): { background: boolean | null } | null;
    keepaliveFactsCurrent(session: string, revision: FileRevision): boolean;
    compactWhenIdle(
      session: string,
      check: () => string | null,
      deliver: (reader: ReaderCompaction) => Promise<CompactionDelivery | null>,
    ): Promise<void>;
    flushAgentQueue(session: string): void;
  };
}

// A failure reaches the card alone. The reader did not ask for this compaction, so no notification reports it.
async function deliver(child: IdleChild, reader: ReaderCompaction, failed: () => void): Promise<CompactionDelivery> {
  try {
    const outcome = await child.compactForReader(reader);
    return { delivered: outcome === 'completed', reason: '', outcome };
  } catch (error) {
    // A compaction that the reader stopped can also end in an error.
    if (!reader.signal.aborted) failed();
    return failedCompactionDelivery(child.agent, error);
  }
}

// The window's ports. An attempt reuses the keepalive's facts, admission, and busy checks. It writes only through the
// child that ran the turn, so it never opens, resumes, or forks a session.
export function idleCompactHostPorts<C extends IdleChild>(
  host: IdleCompactHost<C>,
  keepalive: Pick<KeepalivePorts, 'now' | 'schedule' | 'facts' | 'busy' | 'admit'>,
): IdleCompactPorts {
  const armed = (session: string, key: string) => {
    const child = host.child(session);
    return child?.key === key ? child : null;
  };
  return {
    now: keepalive.now,
    schedule: keepalive.schedule,
    facts: keepalive.facts,
    admit: keepalive.admit,
    busy: (session, key) => {
      if (!keepalive.busy(session) && host.panel.guardedTargetFacts(session)?.background !== true) return null;
      return armed(session, key) ? 'work' : 'other';
    },
    // The VS Code setting is also on for a session that has no choice, and such a session starts no wait.
    on: (session) => host.on(session) && !host.panel.idleCompactBarred(session),
    minimum: () => host.minimum(),
    held: (session, key) => {
      const child = armed(session, key);
      if (!child || !host.panel.idleCompactOffered(session)) return 'other';
      if (host.panel.hasUnsentInput(session)) return 'unsent';
      if (host.keeping(session)) return 'keepalive';
      const { backgroundPending, backgroundAgents, scheduledWake, commandRunning } = child.state();
      return backgroundPending ||
        backgroundAgents ||
        scheduledWake ||
        commandRunning ||
        host.waiting(session, child) !== null
        ? 'work'
        : null;
    },
    skipped: (reason) => host.skipped?.(reason),
    unchanged: (session, facts) => !!facts.revision && host.panel.keepaliveFactsCurrent(session, facts.revision),
    sole: async (session, key) => {
      const child = armed(session, key);
      return child !== null && (await host.sole(child));
    },
    compact: async (session, key, check) => {
      const release = host.reserve(session);
      if (!release) return 'other';
      let result: IdleSkip | null = null;
      try {
        await host.panel.compactWhenIdle(session, check, (reader) =>
          host.withActivity(key, (child) => deliver(child, reader, () => (result = 'failed'))),
        );
        return result;
      } finally {
        release();
        host.panel.flushAgentQueue(session);
      }
    },
  };
}
