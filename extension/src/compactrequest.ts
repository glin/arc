import { createHash, randomUUID } from 'node:crypto';
import type { GuardedAttempt, NativeEvent, WireEvent } from './agentwire';

export const COMPACT_LIMITS = { records: 256, retentionMs: 60 * 60_000 } as const;
export interface CompactPayload {
  requestId: string;
  window: string;
  self: true;
  afterTurn: true;
  continuation?: { text: string; sha256: string };
  // The secret Arc writes into the environment of each agent process it launches. It names that process.
  token?: string;
  // The Codex thread that ran the command. Sessions that share one Codex process share its token.
  threadId?: string;
}
export type CompactCommand = Omit<CompactPayload, 'continuation' | 'token' | 'threadId'> & {
  continuation?: { sha256: string };
};
export const CONTINUATION_LIMITS = { bytes: 8192 } as const;
export interface ContinuationObservation {
  state: 'waiting' | 'preparing' | 'attempting' | 'accepted' | 'cancelled' | 'refused' | 'uncertain';
  sequence: number;
  text: string;
  sha256: string;
  reason: string;
  write: 'not-written' | 'unknown' | 'accepted';
  nativeTurnId: string | null;
}
export interface CompactReceipt {
  version: 1;
  owner: string;
  admittedAt: number;
  terminalAt: number | null;
  binding: CompactBinding;
  observation: CompactObservation;
}
export interface CompactPersistence {
  reserve(snapshot: () => CompactReceipt): Promise<void>;
  save(receipt: CompactReceipt, inferredBinding?: Readonly<CompactBinding>): Promise<void>;
  read(id: string): CompactReceipt | null;
  ended(owner: string): boolean;
  release(): void;
}
export function validContinuation(text: unknown, sha256: unknown): text is string {
  return (
    typeof text === 'string' &&
    typeof sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(sha256) &&
    Buffer.byteLength(text) <= CONTINUATION_LIMITS.bytes &&
    text.trim().length > 0 &&
    !text.includes('\0') &&
    !text.startsWith('\uFEFF') &&
    !text.trimStart().startsWith('/') &&
    Buffer.from(text).toString('utf8') === text &&
    createHash('sha256').update(text).digest('hex') === sha256
  );
}
export function validContinuationPath(file: string, platform = process.platform): boolean {
  if (file.length > 1024) return false;
  const prefix = platform === 'win32' ? /^[A-Za-z]:\// : /^\//;
  if (!prefix.test(file)) return false;
  const relative = file.replace(prefix, '');
  return (
    /^[A-Za-z0-9 _.()/-]+$/.test(relative) &&
    relative.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}
// Why `compact-ready` holds no live call for a payload. Only `not-observed` can still change.
export type CompactRejection = 'not-observed' | 'reader-acted' | 'request-used' | 'capacity' | 'withdrawn';
export const COMPACT_REJECTIONS: Record<CompactRejection, string> = {
  'not-observed':
    'Arc has not seen this command run in the session yet. No compaction was queued. Run arc compact request as its own command, with no chain, pipe, or substitution.',
  'reader-acted': 'The reader acted in this session after the command. No compaction was queued.',
  'request-used': 'This request ID was already used in this Arc window. No compaction was queued.',
  capacity: 'Too many compaction requests are active in this Arc window. No compaction was queued.',
  withdrawn: 'The session changed or closed before Arc could accept the request. No compaction was queued.',
};
// Why an admitted request stopped before Arc sent it. Each change that ends a request names itself.
export type CompactLoss = 'reader' | 'replaced' | 'exited';
export const COMPACT_LOSSES: Record<CompactLoss, string> = {
  reader: 'The reader acted in this session before compaction started.',
  replaced: 'The agent process was replaced before compaction started.',
  exited: 'The agent process exited or moved to another session before compaction started.',
};
// Why `compact-cancel` cancelled nothing. Only `not-observed` can still change.
export type CompactCancelRefusal = 'not-observed' | 'unknown' | 'other-session' | 'delivered';
export const COMPACT_CANCEL_REFUSALS: Record<CompactCancelRefusal, string> = {
  'not-observed':
    'Arc has not seen this command run in a session yet. Nothing was cancelled. Run arc compact cancel as its own command, with no chain, pipe, or substitution.',
  unknown: 'This Arc window holds no compaction request with this ID. Nothing was cancelled.',
  'other-session': 'Another session made this compaction request. Nothing was cancelled.',
  delivered: 'Arc already sent this compaction to the agent. Nothing was cancelled.',
};
export const COMPACT_CANCELLED = 'The requesting agent cancelled this request before compaction started.';
// The line Arc appends to reader text it delivers while the session holds a carried request.
export function compactCarryLine(requestId: string): string {
  return `Arc: compaction request ${requestId} runs after this turn. Run arc compact cancel to drop it.`;
}
// How a reader instruction treats an admitted request. A plain message or queued prompt carries it to the turn
// that answers it, and a queue change keeps it. Stop, setting picks, compact, a slash command and answers cancel it.
export function readerCarry(type: string, text?: string): 'send' | 'queue' | null {
  if (type === 'sendPrompt') return text?.trimStart().startsWith('/') ? null : 'send';
  return type === 'dequeue' || type === 'acceptQueuedEdit' ? 'queue' : null;
}
export interface CompactCancelPayload {
  requestId: string;
  window: string;
  self: true;
}
export type CompactReadiness = { ready: true } | { ready: false; code: CompactRejection; reason: string };
export type CompactState = 'queued' | 'started' | 'completed' | 'cancelled' | 'refused' | 'failed' | 'uncertain';
export interface CompactBinding {
  activation: string;
  provider: 'claude' | 'codex';
  sessionId: string;
  childGeneration: number;
  turn: string;
  submissionId: string;
  readerRevision: number;
  assignmentId?: string;
  authority?: string;
  sourceIdentity?: string;
}
export interface CompactObservation {
  requestId: string;
  admission: 'queued';
  state: CompactState;
  sequence: number;
  reason: string;
  provider: 'claude' | 'codex';
  sessionId: string;
  childGeneration: number;
  turn: string;
  toolId: string;
  submissionId: string;
  readerRevision: number;
  originWindow?: string;
  servedByWindow?: string;
  continuation?: ContinuationObservation;
  compactGeneration?: number;
}

const PENDING_COMPACTION_OUTCOME = 'Compaction was submitted. Its native outcome is pending.';

export function compactObservationAfterWindowEnd(observation: CompactObservation): CompactObservation {
  const compact =
    observation.state === 'queued' ||
    observation.state === 'started' ||
    (observation.state === 'uncertain' && observation.reason === PENDING_COMPACTION_OUTCOME)
      ? {
          ...observation,
          state: 'uncertain' as const,
          reason: 'The originating window ended. The compaction outcome is unknown.',
          sequence: observation.sequence + 1,
        }
      : observation;
  const continuation = compact.continuation;
  if (!continuation || !['waiting', 'preparing', 'attempting'].includes(continuation.state)) return compact;
  const attempted = continuation.state === 'attempting';
  return {
    ...compact,
    continuation: {
      ...continuation,
      state: attempted ? 'uncertain' : 'cancelled',
      write: attempted ? 'unknown' : 'not-written',
      reason: 'The originating window ended. Continuation will not restart.',
      sequence: continuation.sequence + 1,
    },
  };
}

interface Assignment {
  payload: CompactPayload;
  binding: Readonly<CompactBinding>;
  toolId: string;
  // The requesting turn ended, with or without success.
  turnEnded: boolean;
  // Admitted by launch token before Arc saw the requesting tool start. The binding names the child's
  // last known turn, and the first root ending of the child's session ends it.
  floating: boolean;
  submitted: boolean;
  delivering: boolean;
  terminalAt: number | null;
  observation: CompactObservation;
  operation?: NativeCompactOperation;
  admittedAt: number;
  persisted: boolean;
  observedBinding?: { inferred: Readonly<CompactBinding>; exact: Readonly<CompactBinding> };
  possibleWrite?: boolean;
  retired?: boolean;
  // Set while a reader message waits for the turn that answers it. Holds the host turns that message started or joined.
  carry?: Set<string>;
}
interface Call {
  turnEnded: boolean;
  payload: CompactCommand;
  binding: Readonly<CompactBinding>;
  toolId: string;
}

export function validRequesterThread(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

export function validCompactPayload(input: unknown): input is CompactPayload {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const value = input as Record<string, unknown>;
  return (
    Object.keys(value)
      .filter((key) => key !== 'token' && key !== 'continuation' && key !== 'threadId')
      .sort()
      .join(',') === 'afterTurn,requestId,self,window' &&
    (value.token === undefined || (typeof value.token === 'string' && /^[a-f0-9]{32}$/.test(value.token))) &&
    (!('threadId' in value) || validRequesterThread(value.threadId)) &&
    (!('continuation' in value) || value.continuation !== undefined) &&
    (!('token' in value) || value.token !== undefined) &&
    (value.continuation === undefined ||
      (!!value.continuation &&
        typeof value.continuation === 'object' &&
        Object.keys(value.continuation).sort().join(',') === 'sha256,text' &&
        validContinuation(
          (value.continuation as { text: unknown }).text,
          (value.continuation as { sha256: unknown }).sha256,
        ))) &&
    value.self === true &&
    value.afterTurn === true &&
    typeof value.window === 'string' &&
    /^[a-f0-9]{24}$/.test(value.window) &&
    typeof value.requestId === 'string' &&
    new RegExp('^' + value.window + ':[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$').test(value.requestId)
  );
}

export function validCompactCancel(input: unknown): input is CompactCancelPayload {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const value = input as Record<string, unknown>;
  return (
    Object.keys(value).sort().join(',') === 'requestId,self,window' &&
    value.self === true &&
    typeof value.window === 'string' &&
    /^[a-f0-9]{24}$/.test(value.window) &&
    typeof value.requestId === 'string' &&
    new RegExp('^' + value.window + ':[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$').test(value.requestId)
  );
}

// Codex on Windows reports a shell command inside its own PowerShell wrapper. The executable is
// quoted with an optional drive path, or bare. The path holds only letters, digits, spaces, backslashes
// and `_.()-`, so it cannot carry a substitution, a quote or a command separator. `-NoProfile` is
// optional. The script sits in single quotes, or in double quotes when it holds a single quote. No other
// flag or argument is admitted.
const POWERSHELL_WRAPPER =
  /^(?:"(?:[A-Za-z]:[A-Za-z0-9 _.()\\-]*\\)?(?:powershell|pwsh)\.exe"|(?:powershell|pwsh)\.exe)(?: -NoProfile)? -Command (?:"([^"\r\n]*)"|'([^'\r\n]*)')$/;

// Codex quotes one /bin/sh script. The inner grammar excludes expansion and escape characters.
const POSIX_WRAPPER = /^\/bin\/sh -c (?:"([^"\r\n]*)"|'([^'\r\n]*)')$/;

// Exact literal commands exclude shell composition and inherited selectors.
export function compactCommandPayload(command: string): CompactCommand | null {
  if (/[\r\n\u2028\u2029]/.test(command)) return null;
  const wrapped = POWERSHELL_WRAPPER.exec(command) ?? POSIX_WRAPPER.exec(command);
  const literal = wrapped ? (wrapped[1] ?? wrapped[2]) : command;
  const match =
    /^arc compact request --self --after-turn(?: --continuation-file '([^'\r\n]+)' --continuation-sha256 ([a-f0-9]{64}))? --request-id ([a-f0-9]{24}:[a-f0-9-]{36}) --window ([a-f0-9]{24}) --json$/.exec(
      literal,
    );
  if (!match) return null;
  const payload = { requestId: match[3], window: match[4], self: true as const, afterTurn: true as const };
  if (!validCompactPayload(payload) || (match[1] && !validContinuationPath(match[1]))) return null;
  return match[1] ? { ...payload, continuation: { sha256: match[2] } } : payload;
}

// The cancel command takes the same wrappers as the request command, and the same exact literal form.
export function compactCancelPayload(command: string): CompactCancelPayload | null {
  if (/[\r\n\u2028\u2029]/.test(command)) return null;
  const wrapped = POWERSHELL_WRAPPER.exec(command) ?? POSIX_WRAPPER.exec(command);
  const literal = wrapped ? (wrapped[1] ?? wrapped[2]) : command;
  const match =
    /^arc compact cancel --self --request-id ([a-f0-9]{24}:[a-f0-9-]{36}) --window ([a-f0-9]{24}) --json$/.exec(
      literal,
    );
  if (!match) return null;
  const payload = { requestId: match[1], window: match[2], self: true as const };
  return validCompactCancel(payload) ? payload : null;
}

function sameBinding(a: CompactBinding, b: CompactBinding): boolean {
  return (
    a.activation === b.activation &&
    a.provider === b.provider &&
    a.sessionId === b.sessionId &&
    a.childGeneration === b.childGeneration &&
    a.turn === b.turn &&
    a.submissionId === b.submissionId &&
    a.readerRevision === b.readerRevision
  );
}

function payloadKey(payload: CompactCommand): string {
  return JSON.stringify([
    payload.requestId,
    payload.window,
    payload.self,
    payload.afterTurn,
    payload.continuation?.sha256,
  ]);
}

function eventMatches(binding: CompactBinding, event: NativeEvent): boolean {
  return (
    event.provider === binding.provider &&
    event.sessionId === binding.sessionId &&
    (event.provider === 'codex' ? event.turnId === binding.turn : String(event.generation) === binding.turn)
  );
}

export interface CompactDelivery {
  // False while the child is busy, asks, or holds reader work. The assignment then keeps waiting.
  eligible(binding: Readonly<CompactBinding>): boolean;
  // The retained adapter invokes beforeWrite synchronously at its provider write boundary.
  submit(binding: Readonly<CompactBinding>, beforeWrite: () => void): Promise<unknown>;
}

// Thrown at the provider write boundary when the session is not ready yet. No provider input is written.
class NotReady extends Error {}

export class CompactRequests {
  private calls = new Map<string, Call>();
  private assignments = new Map<string, Assignment>();
  private seenCalls = new Set<string>();
  // Replay identities remain until this window closes, independently of active capacity.
  private consumed = new Set<string>();
  // The assignment whose provider command is being written. The adapter emits its submission
  // event synchronously after the write callback, and that event names the operation's generation.
  private claiming: Assignment | null = null;
  private disposed = false;
  private readonly rejections = new Map<string, CompactRejection>();
  private readonly admissions = new Map<string, Promise<Readonly<CompactObservation>>>();
  constructor(
    private readonly activation: string,
    private readonly now = Date.now,
    private readonly capacity: number = COMPACT_LIMITS.records,
    private readonly persistence?: CompactPersistence,
  ) {}

  observe(binding: CompactBinding, event: NativeEvent): void {
    if (
      binding.activation !== this.activation ||
      event.provider !== binding.provider ||
      event.sessionId !== binding.sessionId
    )
      return;
    if (this.disposed || !eventMatches(binding, event)) return;
    const key = `${binding.provider}:${binding.sessionId}:${binding.childGeneration}:${binding.turn}:${event.kind === 'toolStart' || event.kind === 'toolEnd' ? event.toolId : ''}`;
    if (event.kind === 'toolStart') {
      const payload = compactCommandPayload(event.command);
      const admitted = payload ? this.assignments.get(payload.requestId) : undefined;
      if (
        payload &&
        admitted?.floating &&
        event.initiating &&
        payload.window === this.activation &&
        admitted.binding.provider === binding.provider &&
        admitted.binding.sessionId === binding.sessionId &&
        admitted.binding.childGeneration === binding.childGeneration &&
        payloadKey(admitted.payload) === payloadKey(payload)
      ) {
        // The tool start of a request that its launch token already admitted names its exact turn and tool.
        this.seenCalls.add(key);
        if (!admitted.submitted && admitted.observation.state === 'queued') {
          admitted.toolId = event.toolId;
          admitted.observation = { ...admitted.observation, toolId: event.toolId };
          if (!admitted.carry) this.rebind(payload.requestId, binding, true);
          admitted.floating = false;
        }
      } else if (
        event.initiating &&
        payload?.window === this.activation &&
        !this.seenCalls.has(key) &&
        ![...this.assignments.values()].some((a) => sameBinding(a.binding, binding) && a.toolId === event.toolId)
      ) {
        this.seenCalls.add(key);
        if (this.calls.size < this.capacity)
          this.calls.set(key, {
            payload,
            binding: Object.freeze({ ...binding }),
            toolId: event.toolId,
            turnEnded: false,
          });
        else this.rejectPayload(payload, 'capacity');
      }
    }
    if (event.kind === 'toolEnd') this.calls.delete(key);
    // A turn that fails still ends. The session asked for the compaction, so the request keeps waiting for idle.
    if (event.kind === 'rootEnd') {
      for (const call of this.calls.values()) if (sameBinding(call.binding, binding)) call.turnEnded = true;
      for (const assignment of this.assignments.values())
        if (sameBinding(assignment.binding, binding) && !assignment.submitted) assignment.turnEnded = true;
    }
  }

  // A root turn of this child's session ended. It ends every request that its launch token admitted
  // before Arc saw the requesting tool start, unless a reader message holds the request.
  endTurn(provider: 'claude' | 'codex', sessionId: string, childGeneration: number): void {
    for (const assignment of this.assignments.values())
      if (
        assignment.floating &&
        !assignment.carry &&
        !assignment.submitted &&
        assignment.binding.provider === provider &&
        assignment.binding.sessionId === sessionId &&
        assignment.binding.childGeneration === childGeneration
      )
        assignment.turnEnded = true;
  }

  // Routes native compaction evidence to the one operation whose submission generation it names.
  // It never changes an unsubmitted assignment or another submitted operation.
  // Returns true when an unfinished operation took the compaction evidence. A finished operation still receives it,
  // so a conflicting outcome can reach the request, but the evidence belongs to a later turn.
  observeSubmitted(event: NativeEvent, childGeneration: number): boolean {
    const owns = (assignment: Assignment) =>
      assignment.submitted &&
      !assignment.retired &&
      assignment.binding.provider === event.provider &&
      assignment.binding.sessionId === event.sessionId &&
      assignment.binding.childGeneration === childGeneration;
    if (event.generation === null) return false;
    if (event.kind === 'submission') {
      const claiming = this.claiming;
      if (!claiming || !owns(claiming)) return false;
      this.claiming = null;
      if (event.text === '/compact' && claiming.operation) claiming.operation.generation = event.generation;
      if (claiming.observation.continuation) {
        claiming.observation = { ...claiming.observation, compactGeneration: event.generation };
        void this.persist(claiming).catch(() => {});
      }
      return false;
    }
    if (event.kind !== 'compact') return false;
    for (const assignment of this.assignments.values())
      if (owns(assignment) && assignment.operation?.generation === event.generation) {
        const open = !assignment.operation.finished;
        assignment.operation.observe(event);
        return open;
      }
    return false;
  }

  // Lists sessions that hold unsubmitted queued assignments.
  waitingSessions(): string[] {
    return [
      ...new Set(
        [...this.assignments.values()]
          .filter((a) => (!a.submitted && a.observation.state === 'queued') || this.continuationPending(a))
          .map((a) => a.binding.sessionId),
      ),
    ];
  }

  // Lists queued assignments whose requesting turn ended.
  deliverable(sessionId: string): { id: string; binding: Readonly<CompactBinding> }[] {
    this.prune();
    return [...this.assignments]
      .filter(
        ([, a]) =>
          a.binding.sessionId === sessionId &&
          !a.submitted &&
          this.savedForDelivery(a) &&
          !a.delivering &&
          a.observation.state === 'queued' &&
          a.turnEnded,
      )
      .map(([id, a]) => ({ id, binding: a.binding }));
  }

  readiness(payload: CompactPayload): CompactReadiness {
    const refuse = (code: CompactRejection): CompactReadiness => ({
      ready: false,
      code,
      reason: COMPACT_REJECTIONS[code],
    });
    if (this.disposed) return refuse('not-observed');
    const live = [...this.calls.values()].find((call) => payloadKey(call.payload) === payloadKey(payload));
    if (this.consumed.has(payload.requestId)) return refuse('request-used');
    if (live) return { ready: true };
    return refuse(this.rejections.get(payloadKey(payload)) ?? 'not-observed');
  }

  ready(payload: CompactPayload): boolean {
    return this.readiness(payload).ready;
  }

  // Keeps why an exact request command gained no live call, so readiness reports the reason.
  reject(command: string, code: CompactRejection): void {
    const payload = compactCommandPayload(command);
    if (payload && payload.window === this.activation) this.rejectPayload(payload, code);
  }

  private rejectPayload(payload: CompactCommand, code: CompactRejection): void {
    this.rejections.delete(payloadKey(payload));
    this.rejections.set(payloadKey(payload), code);
    if (this.rejections.size > this.capacity) this.rejections.delete(this.rejections.keys().next().value!);
  }

  // Admits a request on its observed live call. A request that its launch token proves comes with
  // `bound`, the binding of the child that holds the token, and needs no observed call. `ended` says
  // that the bound turn already ended and the child is idle, so no later root ending is needed.
  admit(
    payload: CompactPayload,
    eligible: (binding: Readonly<CompactBinding>) => boolean,
    bound?: Readonly<CompactBinding>,
    ended = false,
  ): Readonly<CompactObservation> {
    this.prune();
    const live = [...this.calls].find(
      ([, call]) =>
        payloadKey(call.payload) === payloadKey(payload) &&
        (!bound ||
          (call.binding.provider === bound.provider &&
            call.binding.sessionId === bound.sessionId &&
            call.binding.childGeneration === bound.childGeneration)),
    );
    const existing = this.assignments.get(payload.requestId);
    this.reclaim();
    if (existing && payloadKey(existing.payload) !== payloadKey(payload))
      throw new Error('This compaction request ID has different arguments.');
    if (this.consumed.has(payload.requestId)) {
      // A copied payload in another live tool call consumes that call and gets no assignment.
      if (live) {
        this.calls.delete(live[0]);
        throw new Error('This compaction request ID was already used in this Arc window.');
      }
      if (existing) return { ...existing.observation };
      throw new Error('This compaction request ID was already used in this Arc window.');
    }
    if (
      this.disposed ||
      !validCompactPayload(payload) ||
      payload.window !== this.activation ||
      this.assignments.size >= this.capacity
    )
      throw new Error('This compaction request is unavailable in this Arc window.');
    if (!live && !bound) {
      const readiness = this.readiness(payload);
      throw new Error(readiness.ready ? COMPACT_REJECTIONS['not-observed'] : readiness.reason);
    }
    const key = live?.[0];
    const call = live?.[1] ?? { binding: bound!, toolId: '', turnEnded: ended };
    if (!eligible(call.binding)) throw new Error(COMPACT_REJECTIONS.withdrawn);
    if (payload.continuation && !this.persistence)
      throw new Error('This continuation cannot be saved for the session.');
    // A request without an observed call names the child's last known turn, which can lag the turn's
    // later events. Such a request matches every request of the same submission.
    const sameTurn = (a: Assignment) =>
      a.floating || !live || a.binding.turn === '' || call.binding.turn === ''
        ? a.binding.submissionId === call.binding.submissionId
        : a.binding.turn === call.binding.turn &&
          (call.binding.provider === 'codex' || a.binding.submissionId === call.binding.submissionId);
    if (
      [...this.assignments.values()].some(
        (a) =>
          a.binding.sessionId === call.binding.sessionId &&
          a.binding.childGeneration === call.binding.childGeneration &&
          sameTurn(a) &&
          ['queued', 'started', 'uncertain'].includes(a.observation.state),
      )
    )
      throw new Error('This turn already has a pending compaction request.');
    if (key !== undefined) this.calls.delete(key);
    this.consumed.add(payload.requestId);
    const acknowledgement = Object.freeze({
      requestId: payload.requestId,
      admission: 'queued' as const,
      state: 'queued' as const,
      sequence: 1,
      reason: '',
      provider: call.binding.provider,
      sessionId: call.binding.sessionId,
      childGeneration: call.binding.childGeneration,
      turn: call.binding.turn,
      toolId: call.toolId,
      submissionId: call.binding.submissionId,
      readerRevision: call.binding.readerRevision,
      ...(payload.continuation
        ? {
            originWindow: this.activation,
            continuation: {
              ...payload.continuation,
              state: 'waiting' as const,
              sequence: 1,
              reason: '',
              write: 'not-written' as const,
              nativeTurnId: null,
            },
          }
        : {}),
    });
    this.assignments.set(payload.requestId, {
      payload: { ...payload },
      binding: call.binding,
      toolId: call.toolId,
      turnEnded: call.turnEnded,
      floating: !live,
      submitted: false,
      delivering: false,
      terminalAt: null,
      observation: { ...acknowledgement },
      admittedAt: this.now(),
      persisted: !payload.continuation,
    });
    return { ...acknowledgement };
  }

  admitSaved(
    payload: CompactPayload,
    eligible: (binding: Readonly<CompactBinding>) => boolean,
    bound?: Readonly<CompactBinding>,
    ended = false,
  ): Promise<Readonly<CompactObservation>> {
    const pending = this.admissions.get(payload.requestId);
    if (pending) {
      const assignment = this.assignments.get(payload.requestId);
      return assignment && payloadKey(assignment.payload) === payloadKey(payload)
        ? pending
        : Promise.reject(new Error('This compaction request ID has different arguments.'));
    }
    let observation: Readonly<CompactObservation>;
    try {
      observation = this.admit(payload, eligible, bound, ended);
    } catch (error) {
      return Promise.reject(error);
    }
    const assignment = this.assignments.get(payload.requestId)!;
    if (assignment.persisted || assignment.observation.continuation?.state !== 'waiting')
      return Promise.resolve(observation);
    const result = (async () => {
      try {
        await this.persistence!.reserve(() => this.receipt(assignment));
        if (!this.readyAssignment(assignment) || !eligible(assignment.binding)) {
          this.cancelContinuation(assignment, 'Arc canceled the compaction request before it could run.');
          this.change(assignment, 'cancelled', 'Arc canceled the compaction request before it could run.');
        }
        assignment.persisted = true;
        const savedBinding = assignment.binding;
        await this.persist(assignment);
        if (
          assignment.observedBinding?.inferred === savedBinding &&
          assignment.observedBinding.exact === assignment.binding
        )
          await this.persist(assignment);
        return this.status(payload.requestId)!;
      } catch {
        this.cancelContinuation(assignment, 'The continuation could not be saved.');
        this.change(assignment, 'refused', 'The continuation could not be saved.');
        return this.status(payload.requestId)!;
      }
    })();
    this.admissions.set(payload.requestId, result);
    void result.then(
      () => this.admissions.delete(payload.requestId),
      () => this.admissions.delete(payload.requestId),
    );
    return result;
  }

  // The reserved receipt can accept state updates while the admission save still blocks delivery.
  private savedForDelivery(assignment: Assignment): boolean {
    return assignment.persisted && !this.admissions.has(assignment.payload.requestId);
  }

  private readyAssignment(assignment: Assignment): boolean {
    return !this.disposed && assignment.observation.state === 'queued';
  }

  private continuationPending(assignment: Assignment): boolean {
    return (
      !!assignment.observation.continuation &&
      ['waiting', 'preparing', 'attempting'].includes(assignment.observation.continuation.state)
    );
  }

  continuationDeliverable(sessionId: string): { id: string; binding: Readonly<CompactBinding> }[] {
    this.prune();
    return [...this.assignments]
      .filter(
        ([, a]) =>
          a.binding.sessionId === sessionId &&
          this.savedForDelivery(a) &&
          a.submitted &&
          !a.delivering &&
          a.observation.state === 'completed' &&
          a.observation.continuation?.state === 'waiting',
      )
      .map(([id, a]) => ({ id, binding: a.binding }));
  }

  async continue(
    id: string,
    delivery: {
      eligible(binding: Readonly<CompactBinding>, writing: boolean): boolean;
      submit(text: string, beforeWrite: () => void): GuardedAttempt;
    },
  ): Promise<void> {
    const assignment = this.assignments.get(id);
    if (
      !assignment ||
      assignment.delivering ||
      assignment.observation.state !== 'completed' ||
      assignment.observation.continuation?.state !== 'waiting' ||
      !this.savedForDelivery(assignment)
    )
      return;
    const check = (writing: boolean) =>
      !this.disposed &&
      assignment.observation.state === 'completed' &&
      this.continuationPending(assignment) &&
      delivery.eligible(assignment.binding, writing);
    if (!check(false)) return;
    assignment.delivering = true;
    let entered = false;
    let cancelled = false;
    try {
      this.continuationChange(assignment, 'preparing');
      await this.persist(assignment);
      if (!check(false)) {
        this.cancelContinuation(assignment, 'The session changed before continuation.');
        return;
      }
      this.continuationChange(assignment, 'attempting', '', 'unknown');
      await this.persist(assignment);
      if (!check(false)) {
        this.cancelContinuation(assignment, 'The session changed before continuation.');
        return;
      }
      const attempt = delivery.submit(assignment.observation.continuation.text, () => {
        if (!check(true)) {
          cancelled = true;
          throw new NotReady('The session changed before continuation.');
        }
        // Passing the callback enters the protocol-write boundary. A throwing write is still uncertain.
        entered = true;
        assignment.possibleWrite = true;
      });
      const receipt = await attempt.receipt;
      if (assignment.retired) this.cancelContinuation(assignment, 'The agent process ended during continuation.');
      else if (cancelled || !entered)
        this.cancelContinuation(assignment, receipt.reason || 'The continuation was not written.');
      else
        this.continuationChange(
          assignment,
          receipt.outcome === 'accepted' && !receipt.sharedTurn ? 'accepted' : 'uncertain',
          receipt.reason,
          receipt.outcome === 'accepted' && !receipt.sharedTurn ? 'accepted' : 'unknown',
          receipt.nativeTurnId,
        );
    } catch (error) {
      this.continuationChange(
        assignment,
        entered ? 'uncertain' : 'cancelled',
        error instanceof Error ? error.message : 'Continuation is unavailable.',
        entered ? 'unknown' : 'not-written',
      );
    } finally {
      // Failure after a possible write leaves durable attempting and never permits a second input.
      try {
        await this.persist(assignment);
      } catch {
        if (entered)
          this.continuationChange(assignment, 'uncertain', 'Continuation delivery could not be saved.', 'unknown');
      }
      assignment.delivering = false;
    }
  }

  private receipt(assignment: Assignment): CompactReceipt {
    return structuredClone({
      version: 1,
      owner: this.activation,
      admittedAt: assignment.admittedAt,
      terminalAt: assignment.terminalAt,
      binding: assignment.binding,
      observation: assignment.observation,
    });
  }
  private persist(assignment: Assignment): Promise<void> {
    const observed = assignment.observedBinding;
    return this.persistence!.save(
      this.receipt(assignment),
      observed?.exact === assignment.binding ? observed.inferred : undefined,
    );
  }
  private continuationChange(
    assignment: Assignment,
    state: ContinuationObservation['state'],
    reason = '',
    write?: ContinuationObservation['write'],
    nativeTurnId: string | null = null,
  ): void {
    const held = assignment.observation.continuation;
    if (!held) return;
    assignment.observation = {
      ...assignment.observation,
      continuation: { ...held, state, sequence: held.sequence + 1, reason, write: write ?? held.write, nativeTurnId },
    };
    if (!this.continuationPending(assignment)) assignment.terminalAt = this.now();
  }
  private cancelContinuation(assignment: Assignment, reason: string): void {
    if (!this.continuationPending(assignment)) return;
    this.continuationChange(
      assignment,
      assignment.possibleWrite ? 'uncertain' : 'cancelled',
      reason,
      assignment.possibleWrite ? 'unknown' : 'not-written',
    );
  }

  status(id: string): CompactObservation | null {
    const assignment = this.assignments.get(id);
    if (
      !assignment ||
      (assignment.terminalAt !== null && this.now() - assignment.terminalAt >= COMPACT_LIMITS.retentionMs)
    )
      return null;
    return structuredClone(assignment.observation);
  }

  // Cancels unsubmitted assignments that match. Live calls that match also lose their authority unless keepCalls is set.
  invalidate(
    predicate: (binding: Readonly<CompactBinding>) => boolean,
    reason: string,
    keepCalls = false,
    code?: CompactRejection,
    retire = false,
    keep: ReadonlySet<string> = new Set(),
  ): void {
    if (!keepCalls)
      for (const [key, call] of this.calls)
        if (predicate(call.binding)) {
          this.calls.delete(key);
          this.rejectPayload(call.payload, code ?? 'withdrawn');
        }
    for (const [id, assignment] of this.assignments) {
      if (keep.has(id) || !predicate(assignment.binding)) continue;
      const previous = assignment.observation;
      if (retire && assignment.submitted) assignment.retired = true;
      if (retire && assignment.submitted && ['started', 'uncertain'].includes(assignment.observation.state)) {
        this.cancelContinuation(assignment, reason);
        this.change(assignment, 'uncertain', 'The agent process ended. The compaction outcome is unknown.');
        assignment.terminalAt = this.now();
        if (assignment.persisted && assignment.observation.continuation) void this.persist(assignment).catch(() => {});
        continue;
      }
      this.cancelContinuation(assignment, reason);
      if (!assignment.submitted && assignment.observation.state === 'queued')
        this.change(assignment, 'cancelled', reason);
      else if (assignment.persisted && assignment.observation !== previous)
        void this.persist(assignment).catch(() => {});
    }
  }

  // Lists the unsubmitted queued assignments of a session. A reader message carries each one.
  carriable(sessionId: string): { id: string; binding: Readonly<CompactBinding>; carry: Set<string> | null }[] {
    return [...this.assignments]
      .filter(([, a]) => a.binding.sessionId === sessionId && !a.submitted && a.observation.state === 'queued')
      .map(([id, a]) => ({ id, binding: a.binding, carry: a.carry ?? null }));
  }

  // Holds an assignment until Arc observes the turn that answers the reader message.
  hold(id: string): void {
    const assignment = this.assignments.get(id);
    if (assignment) assignment.carry ??= new Set();
  }

  // Records a host turn that a held reader message started or joined.
  noteTurn(sessionId: string, turn: string): void {
    for (const assignment of this.assignments.values())
      if (assignment.binding.sessionId === sessionId && assignment.carry) assignment.carry.add(turn);
  }

  // Moves an unsubmitted assignment to a new binding and ends its hold. A new turn must end before delivery.
  rebind(id: string, binding: Readonly<CompactBinding>, observedTool = false): void {
    const assignment = this.assignments.get(id);
    if (!assignment || assignment.submitted || assignment.observation.state !== 'queued') return;
    if (assignment.binding.turn !== binding.turn || assignment.binding.submissionId !== binding.submissionId) {
      assignment.turnEnded = false;
      assignment.floating = false;
    }
    const inferred = assignment.binding;
    assignment.binding = Object.freeze({ ...binding });
    if (observedTool) assignment.observedBinding = { inferred, exact: assignment.binding };
    assignment.carry = undefined;
    assignment.observation = {
      ...assignment.observation,
      turn: binding.turn,
      submissionId: binding.submissionId,
      readerRevision: binding.readerRevision,
    };
    if (assignment.persisted && assignment.observation.continuation && (!observedTool || !this.admissions.has(id)))
      void this.persist(assignment).catch(() => {});
  }

  // Names the newest held request of a session, for the line Arc appends to the reader text it delivers.
  carried(sessionId: string): string | null {
    let held: Assignment | null = null;
    for (const assignment of this.assignments.values())
      if (
        assignment.binding.sessionId === sessionId &&
        assignment.carry &&
        !assignment.submitted &&
        assignment.observation.state === 'queued' &&
        (!held || assignment.admittedAt >= held.admittedAt)
      )
        held = assignment;
    return held?.payload.requestId ?? null;
  }

  // Cancels an unsubmitted request for the session that made it. Callers are the sessions whose live
  // tool calls run the exact cancel command for this request ID.
  cancel(
    requestId: string,
    callers: readonly { provider: 'claude' | 'codex'; sessionId: string }[],
  ): CompactObservation | { requestId: string; state: 'refused'; code: CompactCancelRefusal; reason: string } {
    const refuse = (code: CompactCancelRefusal) => ({
      requestId,
      state: 'refused' as const,
      code,
      reason: COMPACT_CANCEL_REFUSALS[code],
    });
    if (!callers.length) return refuse('not-observed');
    this.prune();
    const assignment = this.assignments.get(requestId);
    if (!assignment) return refuse('unknown');
    if (
      !callers.some(
        (caller) =>
          caller.provider === assignment.binding.provider && caller.sessionId === assignment.binding.sessionId,
      )
    )
      return refuse('other-session');
    if (assignment.submitted) return refuse('delivered');
    // A delivery that waits on the activity lease rechecks the state at its write boundary and writes nothing.
    if (assignment.observation.state === 'queued') this.change(assignment, 'cancelled', COMPACT_CANCELLED);
    return structuredClone(assignment.observation);
  }

  dispose(): void {
    this.invalidate(() => true, 'The Arc window closed before compaction started.', false, undefined, true);
    this.disposed = true;
    this.calls.clear();
  }

  async deliver(id: string, delivery: CompactDelivery): Promise<void> {
    this.prune();
    const assignment = this.assignments.get(id);
    if (
      !assignment ||
      assignment.submitted ||
      assignment.delivering ||
      !this.savedForDelivery(assignment) ||
      assignment.observation.state !== 'queued' ||
      !assignment.turnEnded
    )
      return;
    // Reader actions and child changes cancel through invalidate. A failed check here
    // only means the session is not ready yet.
    const check = () =>
      !this.disposed &&
      !assignment.submitted &&
      assignment.observation.state === 'queued' &&
      delivery.eligible(assignment.binding);
    if (!check()) {
      this.prune();
      return;
    }
    assignment.delivering = true;
    try {
      await delivery.submit(assignment.binding, () => {
        if (!check()) throw new NotReady('The session was not ready for compaction.');
        assignment.submitted = true;
        assignment.operation = new NativeCompactOperation(assignment.binding, (state, reason) =>
          this.nativeOutcome(id, bindingCopy(assignment.binding), state, reason),
        );
        this.claiming = assignment;
        this.change(assignment, 'uncertain', PENDING_COMPACTION_OUTCOME);
      });
    } catch (error) {
      this.prune();
      const state = assignment.observation.state as CompactState;
      if (!assignment.submitted && state === 'queued') {
        if (!(error instanceof NotReady))
          this.change(assignment, 'refused', error instanceof Error ? error.message : 'Compaction was refused.');
      } else if (assignment.submitted && !assignment.retired && state === 'uncertain')
        this.change(
          assignment,
          'uncertain',
          'The compaction outcome is unavailable. Observe this request without retrying.',
        );
    } finally {
      assignment.delivering = false;
      if (this.claiming === assignment) this.claiming = null;
    }
  }

  nativeOutcome(
    id: string,
    binding: CompactBinding,
    state: 'started' | 'completed' | 'failed' | 'uncertain',
    reason = '',
  ): void {
    const assignment = this.assignments.get(id);
    if (!assignment?.submitted || assignment.retired || !sameBinding(assignment.binding, binding)) return;
    const previous = assignment.observation.state;
    if (previous === state) return;
    if (previous === 'completed' || previous === 'failed') {
      if (state !== 'started') {
        this.cancelContinuation(assignment, 'Native compaction outcomes conflict.');
        this.change(assignment, 'uncertain', 'Native compaction outcomes conflict.');
      }
      return;
    }
    if (state === 'failed' || state === 'uncertain')
      this.cancelContinuation(assignment, 'Native compaction did not complete conclusively.');
    this.change(assignment, state, reason);
  }

  private change(assignment: Assignment, state: CompactState, reason: string): void {
    assignment.observation = {
      ...assignment.observation,
      state,
      reason,
      sequence: assignment.observation.sequence + 1,
    };
    assignment.terminalAt = ['completed', 'cancelled', 'refused', 'failed'].includes(state) ? this.now() : null;
    if (state !== 'completed' && ['cancelled', 'refused', 'failed'].includes(state))
      this.cancelContinuation(assignment, reason);
    if (this.continuationPending(assignment)) assignment.terminalAt = null;
    if (assignment.persisted && assignment.observation.continuation) void this.persist(assignment).catch(() => {});
  }
  private prune(): void {
    for (const [id, assignment] of this.assignments)
      if (
        assignment.terminalAt !== null &&
        (!assignment.delivering || assignment.retired) &&
        this.now() - assignment.terminalAt >= COMPACT_LIMITS.retentionMs
      )
        this.assignments.delete(id);
  }

  private reclaim(): void {
    const terminal = [...this.assignments]
      .filter(
        ([, a]) =>
          a.terminalAt !== null &&
          (!a.delivering || a.retired) &&
          (!a.possibleWrite || a.observation.continuation?.state === 'accepted'),
      )
      .sort((a, b) => a[1].terminalAt! - b[1].terminalAt!);
    for (const [id] of terminal) {
      if (this.assignments.size < this.capacity) break;
      this.assignments.delete(id);
    }
  }
}

function bindingCopy(binding: Readonly<CompactBinding>): CompactBinding {
  return { ...binding };
}

// Names whether native compaction evidence starts or ends a provider compaction, or null for other evidence.
// Claude reports a start as a compacting status, and an end as a compact result or a boundary.
// Codex reports each compaction item's start and end.
export function automaticCompactionEdge(event: NativeEvent): 'start' | 'end' | null {
  if (event.kind !== 'compact') return null;
  if (event.provider === 'claude') {
    if (event.stage === 'boundary') return 'end';
    if (event.stage !== 'status') return null;
    if (typeof event.evidence.compact_result === 'string') return 'end';
    return event.evidence.status === 'compacting' ? 'start' : null;
  }
  return event.stage === 'itemStart' ? 'start' : event.stage === 'itemEnd' ? 'end' : null;
}

// One submitted command owns this evidence join. It never sends provider input.
// CompactRequests sets the submission generation and routes only evidence that names it.
class NativeCompactOperation {
  generation: number | null = null;
  private turn: string | null = null;
  private item: string | null = null;
  private itemCompleted = false;
  private terminal: NativeEvent | null = null;
  private compactSuccess = false;
  private manualBoundary = false;
  private conflictingRefusal = false;
  constructor(
    private readonly binding: Readonly<CompactBinding>,
    private readonly report: (state: 'started' | 'completed' | 'failed' | 'uncertain', reason?: string) => void,
  ) {}
  // True once the compaction turn ended. Claude advances the generation only on submitted input, so a later turn
  // that a background task starts reports its evidence under this generation.
  get finished(): boolean {
    return this.terminal !== null;
  }
  observe(event: NativeEvent): void {
    if (
      event.provider !== this.binding.provider ||
      event.sessionId !== this.binding.sessionId ||
      event.kind !== 'compact' ||
      this.generation === null ||
      event.generation !== this.generation
    )
      return;
    if (event.provider === 'claude') {
      if (event.stage === 'status') {
        if (event.evidence.status === 'compacting') this.report('started');
        if (event.evidence.compact_result === 'success') this.compactSuccess = true;
        else if (typeof event.evidence.compact_result === 'string')
          this.report('failed', 'The agent did not compact the session.');
      }
      if (
        event.stage === 'boundary' &&
        (event.evidence.compact_metadata as { trigger?: string } | undefined)?.trigger === 'manual'
      )
        this.manualBoundary = true;
      if (event.stage === 'turnEnd') this.terminal = event;
      if (this.terminal) {
        if (this.terminal.evidence.subtype !== 'success' || this.terminal.evidence.is_error !== false)
          this.report('failed', 'The agent did not compact the session.');
        else if (this.compactSuccess && this.manualBoundary) this.report('completed');
      }
      return;
    }
    if (event.stage === 'refused') {
      if (this.turn !== null) {
        this.conflictingRefusal = true;
        this.report('uncertain', 'The agent reported both a compaction turn and a refusal.');
      } else this.report('failed', 'The agent refused the compaction request.');
      return;
    }
    if (this.conflictingRefusal) return;
    if (event.stage === 'accepted') {
      this.report('started');
      return;
    }
    if (event.stage === 'turnStart' && event.turnId && event.turnId !== this.binding.turn && this.turn === null) {
      this.turn = event.turnId;
      this.report('started');
    }
    if (!this.turn || event.turnId !== this.turn) return;
    const item = event.evidence.item as { id?: string } | undefined;
    if (event.stage === 'itemStart' && item?.id && this.item === null) this.item = item.id;
    if (event.stage === 'itemEnd' && item?.id === this.item && this.item !== null) this.itemCompleted = true;
    if (event.stage === 'turnEnd') this.terminal = event;
    if (this.terminal) {
      const turn = this.terminal.evidence.turn as { status?: string } | undefined;
      if (turn?.status !== 'completed') this.report('failed', 'The native compaction failed or was interrupted.');
      else if (this.itemCompleted) this.report('completed');
    }
  }
}

export interface CompactChild {
  readonly key: string;
  readonly agent: string;
  state(): {
    sessionId: string | null;
    busy: boolean;
    asks: readonly unknown[];
    ready: boolean;
    exited: boolean;
  };
  // True while an earlier compaction request of this child can still start or finish a turn.
  compactionUnresolved(): boolean;
  // True for a turn Claude started by itself, such as one a background task notice woke.
  startedByAgent?(turnId: number): boolean;
  // The live shared Claude owner of this submission, including a joined prompt awaiting preparation settlement.
  readerTurnOwner?(submittedTurnId: number): number | undefined;
  compact(beforeWrite: () => void): Promise<unknown>;
  // Whether a request with this child's launch token comes from the child's own session.
  admitsThread(threadId: string | undefined): boolean | Promise<boolean>;
  guardedIdle?(): string | null;
  guardedPrompt?(
    text: string,
    uuid: string,
    onSubmitted: (turn: number) => void,
    beforeWrite: () => void,
  ): GuardedAttempt;
}

export interface CompactHostPort<C extends CompactChild> {
  find(provider: 'claude' | 'codex', sessionId: string): C | null;
  // The live child whose launch environment holds this token, or null.
  findToken?(token: string): C | null;
  // Runs work under an activity lease on this exact child. It resolves null without opening a missing child.
  withActivity(child: C, work: (live: C) => Promise<void>): Promise<unknown>;
  // Names queued reader prompts or a clear in progress as pending. Pending reader work blocks delivery.
  // Unknown membership counts as no reader work.
  readerWork(sessionId: string): 'none' | 'pending' | 'absent' | 'unknown';
  // Stable physical source, current scope, cwd and effective setup, recorded in a continuation receipt.
  authority?(provider: 'claude' | 'codex', sessionId: string): string | null;
  source?(provider: 'claude' | 'codex', sessionId: string): string | null;
  continuationWork?(sessionId: string): 'none' | 'pending' | 'absent' | 'unknown';
  // Shows or ends a compaction the provider runs on its own. `itemId` names the Codex compaction item, or is null for Claude.
  automaticCompaction?(
    provider: 'claude' | 'codex',
    sessionId: string,
    edge: 'start' | 'end',
    itemId: string | null,
  ): void;
  // Shows a native compaction as it starts and returns the callback that receives its outcome.
  compacting?(
    provider: 'claude' | 'codex',
    sessionId: string,
  ): ((outcome: { turnId: unknown } | { error: unknown }) => void) | null;
}

export function currentTokenChild<C extends CompactChild>(
  port: Pick<CompactHostPort<C>, 'find' | 'findToken'>,
  token: string,
): { child: C; provider: 'claude' | 'codex'; sessionId: string; busy: boolean } | null {
  const child = port.findToken?.(token);
  const state = child?.state();
  const provider = child?.agent;
  if (!child || !state?.sessionId || state.exited || (provider !== 'claude' && provider !== 'codex')) return null;
  const { sessionId, busy } = state;
  return port.find(provider, sessionId) === child ? { child, provider, sessionId, busy } : null;
}

interface Submission {
  sessionId: string | null;
}

const SUBMISSIONS_PER_CHILD = 32;

// Joins host observations to deferred assignments for one window activation.
// The reader revision advances synchronously at each reader action. A reader message carries unsubmitted work
// to the turn that answers it. Queue changes keep it, and other reader actions cancel it.
export class CompactHost<C extends CompactChild> {
  readonly requests: CompactRequests;
  private readonly revisions = new Map<string, number>();
  private readonly generations = new WeakMap<C, number>();
  private readonly children = new Map<string, C>();
  private readonly submissions = new WeakMap<C, Map<number, Submission>>();
  private readonly bindings = new WeakMap<C, Map<string, CompactBinding>>();
  // The last root turn Arc saw from each child, which a token request binds to before its tool start arrives,
  // and whether Arc saw that turn's root ending.
  private readonly latest = new WeakMap<C, { sessionId: string; turn: string; submissionId: string; ended: boolean }>();
  private readonly observations = new WeakMap<
    NativeEvent,
    Pick<CompactBinding, 'childGeneration' | 'readerRevision' | 'authority' | 'sourceIdentity'>
  >();
  private generation = 0;
  // Live cancel command calls, keyed by child, session and tool call, with the child that runs each one.
  private readonly cancels = new Map<
    string,
    { requestId: string; provider: 'claude' | 'codex'; sessionId: string; child: C }
  >();
  private disposed = false;

  constructor(
    private readonly activation: string,
    private readonly port: CompactHostPort<C>,
    now: () => number = Date.now,
    private readonly persistence?: CompactPersistence,
  ) {
    this.requests = new CompactRequests(activation, now, COMPACT_LIMITS.records, persistence);
  }

  // An answer can approve the requesting command inside its own turn, so it keeps the reader
  // revision and live calls. It still cancels admitted work that has not been submitted.
  // A reader message holds admitted work until its answering turn rebinds it. A queue change keeps
  // the work on its turn under the new revision. Live request calls lose their authority either way.
  readerAction(sessionId: string, answer = false, carry: 'send' | 'queue' | null = null): void {
    if (!answer) this.revisions.set(sessionId, this.revision(sessionId) + 1);
    const kept = new Set<string>();
    if (carry && !answer)
      for (const held of this.requests.carriable(sessionId)) {
        kept.add(held.id);
        if (carry === 'send') this.requests.hold(held.id);
        else if (!held.carry) this.rebind(held.id, held.binding, { readerRevision: this.revision(sessionId) });
      }
    this.requests.invalidate(
      (binding) => binding.sessionId === sessionId,
      COMPACT_LOSSES.reader,
      answer,
      'reader-acted',
      false,
      kept,
    );
  }

  // Rejected submissions lose their turn. Accepted input keeps its hold until native answering evidence arrives.
  // Unknown membership releases held work like no reader work, because a catalog that never publishes the session never confirms it.
  unsent(child: C | string, rejectedTurn?: number): void {
    const sessionId = typeof child === 'string' ? child : child.state().sessionId;
    if (!sessionId || this.disposed) return;
    const heldRequests = this.requests.carriable(sessionId);
    if (rejectedTurn !== undefined) for (const held of heldRequests) held.carry?.delete(String(rejectedTurn));
    if (this.port.readerWork(sessionId) === 'pending') return;
    for (const held of heldRequests)
      if (held.carry && !held.carry.size)
        this.rebind(held.id, held.binding, { readerRevision: this.revision(sessionId) });
    // Remove, Edit or a failed agent message can clear the last blocker of an idle session, and no later event starts
    // its waiting work.
    queueMicrotask(() => void this.drain(sessionId));
  }

  // Names the request Arc reports in reader text delivered to the session, while one is held.
  carriedLine(sessionId: string): string | null {
    const id = this.disposed ? null : this.requests.carried(sessionId);
    return id ? compactCarryLine(id) : null;
  }

  archived(sessionIds: ReadonlySet<string>): void {
    this.requests.invalidate(
      (binding) => sessionIds.has(binding.sessionId),
      'The session was archived before continuation.',
    );
  }

  // Runs after each full rows refresh. Waiting work drains again.
  sessionsRefreshed(): void {
    if (this.disposed) return;
    for (const sessionId of this.requests.waitingSessions()) void this.drain(sessionId);
  }

  // Retains the session identity of an Arc submission without requiring one for native turns.
  submitted(
    child: C,
    turnId: number,
    origin: 'reader' | 'followup' | 'continuation' = 'reader',
    _operationId?: string,
  ): void {
    if (this.disposed) return;
    const book = this.submissions.get(child) ?? new Map<number, Submission>();
    this.submissions.set(child, book);
    book.set(turnId, { sessionId: child.state().sessionId });
    if (book.size > SUBMISSIONS_PER_CHILD) book.delete(book.keys().next().value!);
    this.generationOf(child);
    const sessionId = child.state().sessionId;
    if (sessionId) this.latest.set(child, { sessionId, turn: '', submissionId: String(turnId), ended: false });
    if (origin === 'reader' && sessionId) this.requests.noteTurn(sessionId, String(turnId));
  }

  // Joined reader input uses the same live response owner.
  read(child: C, turnId: number): void {
    const submission = this.submissions.get(child)?.get(turnId);
    const owner = child.readerTurnOwner?.(turnId);
    if (submission && owner !== undefined) this.submissions.get(child)!.set(owner, submission);
    const sessionId = child.state().sessionId;
    if (owner !== undefined && sessionId && !this.disposed) this.requests.noteTurn(sessionId, String(owner));
  }

  // Freezes command context at arrival, before an early native turn has a response owner.
  observeNative(child: C, event: NativeEvent): void {
    if (this.disposed || event.kind !== 'toolStart' || !event.initiating || !compactCommandPayload(event.command))
      return;
    this.observations.set(event, {
      childGeneration: this.generationOf(child),
      readerRevision: this.revision(event.sessionId),
      authority: this.port.authority?.(event.provider, event.sessionId) ?? undefined,
      sourceIdentity: (this.port.source ?? this.port.authority)?.(event.provider, event.sessionId) ?? undefined,
    });
  }

  native(child: C, event: NativeEvent, turnId: number | undefined): void {
    if (this.disposed) return;
    if (event.kind === 'submission' || event.kind === 'compact') {
      const generation = this.generations.get(child);
      const owned = generation !== undefined && this.requests.observeSubmitted(event, generation);
      const edge = owned ? null : automaticCompactionEdge(event);
      if (edge) {
        // CodexWire emits a compaction item only with a non-empty item id.
        const item = event.provider === 'codex' ? (event.evidence.item as { id: string }).id : null;
        this.port.automaticCompaction?.(event.provider, event.sessionId, edge, item);
      }
      // A terminal turn or an unbound RPC refusal releases the adapter's unanswered receipt.
      if (event.kind === 'compact' && (event.stage === 'turnEnd' || event.stage === 'refused'))
        queueMicrotask(() => void this.drain(event.sessionId));
      return;
    }
    if (event.kind === 'wake' || event.kind === 'launch' || event.kind === 'background') return;
    if (event.kind === 'toolStart' || event.kind === 'toolEnd') this.observeCancel(child, event);
    if (turnId !== undefined) this.carryTo(child, event, turnId);
    const turn =
      child.agent === 'claude' ? (event.generation === null ? null : String(event.generation)) : event.turnId;
    if (turnId !== undefined && turn && event.provider === child.agent) {
      // A late tool event of a turn whose root ending Arc saw keeps that turn ended. Only a new turn reopens it.
      const known = this.latest.get(child);
      const same = known?.sessionId === event.sessionId && known.turn === turn && known.submissionId === String(turnId);
      this.latest.set(child, {
        sessionId: event.sessionId,
        turn,
        submissionId: String(turnId),
        ended: event.kind === 'rootEnd' || (same && known.ended),
      });
    }
    const binding = this.binding(child, event, turnId);
    if (event.kind === 'toolStart' && (!binding || !event.initiating)) this.requests.reject(event.command, 'withdrawn');
    if (event.kind === 'rootEnd') {
      const generation = this.generations.get(child);
      const state = child.state();
      if (generation !== undefined && event.provider === child.agent && state.sessionId === event.sessionId)
        this.requests.endTurn(event.provider, event.sessionId, generation);
      if (binding && turnId !== undefined) this.requests.observe(binding, event);
      // An ended turn can make waiting work deliverable without a rows refresh.
      queueMicrotask(() => void this.drain(event.sessionId));
      return;
    }
    if (!binding || turnId === undefined) return;
    this.requests.observe(binding, event);
  }

  // Rebinds held work to the first event of the turn that answers its reader message. That turn is a host
  // turn the message started or joined, or the held turn under a newer Claude prompt generation.
  private carryTo(child: C, event: NativeEvent, turnId: number): void {
    if (event.kind !== 'toolStart' && event.kind !== 'toolEnd' && event.kind !== 'rootEnd') return;
    const generation = this.generations.get(child);
    const turn =
      child.agent === 'claude' ? (event.generation === null ? null : String(event.generation)) : event.turnId;
    if (generation === undefined || !turn) return;
    const state = child.state();
    if (state.exited || state.sessionId !== event.sessionId) return;
    const submission = String(turnId);
    for (const held of this.requests.carriable(event.sessionId)) {
      const binding = held.binding;
      if (
        !held.carry ||
        binding.childGeneration !== generation ||
        binding.provider !== event.provider ||
        (binding.turn === turn && binding.submissionId === submission) ||
        (!held.carry.has(submission) && binding.submissionId !== submission)
      )
        continue;
      this.rebind(held.id, binding, { turn, submissionId: submission, readerRevision: this.revision(event.sessionId) });
    }
  }

  // Moves held work and the child's turn book to a changed binding, so later events of that turn find it.
  private rebind(id: string, binding: Readonly<CompactBinding>, change: Partial<CompactBinding>): void {
    const next: CompactBinding = { ...binding, ...change };
    if (binding.assignmentId) next.assignmentId = `${next.childGeneration}:${next.turn}:${next.submissionId}`;
    for (const child of this.children.values()) {
      if (this.generations.get(child) !== binding.childGeneration) continue;
      const book = this.bindings.get(child) ?? new Map<string, CompactBinding>();
      this.bindings.set(child, book);
      for (const [key, known] of book) if (sameBinding(known, binding)) book.set(key, { ...next });
      book.set(`${next.submissionId}:${next.turn}`, { ...next });
    }
    this.requests.rebind(id, next);
  }

  // Holds each live root tool call that runs the exact cancel command, with the session that runs it.
  private observeCancel(child: C, event: NativeEvent & { kind: 'toolStart' | 'toolEnd' }): void {
    const key = `${child.key}\0${event.provider}\0${event.sessionId}\0${event.toolId}`;
    if (event.kind === 'toolEnd') {
      this.cancels.delete(key);
      return;
    }
    const payload = compactCancelPayload(event.command);
    if (!payload || !event.initiating || payload.window !== this.activation || child.agent !== event.provider) return;
    const state = child.state();
    if (state.exited || state.sessionId !== event.sessionId) return;
    this.cancels.delete(key);
    this.cancels.set(key, {
      requestId: payload.requestId,
      provider: event.provider,
      sessionId: event.sessionId,
      child,
    });
    if (this.cancels.size > COMPACT_LIMITS.records) this.cancels.delete(this.cancels.keys().next().value!);
  }

  childGone(key: string): void {
    const child = this.children.get(key);
    for (const [id, call] of this.cancels)
      if (call.child.key === key && (!child || call.child === child)) this.cancels.delete(id);
    if (!child) return;
    this.children.delete(key);
    const generation = this.generations.get(child);
    this.requests.invalidate(
      (binding) => binding.childGeneration === generation,
      'The agent process ended before compaction started.',
      false,
      undefined,
      true,
    );
  }

  sessionMoved(previous: string): void {
    for (const [id, call] of this.cancels) if (call.sessionId === previous) this.cancels.delete(id);
    this.requests.invalidate(
      (binding) => binding.sessionId === previous,
      'The session changed before compaction started.',
    );
  }

  async drain(sessionId: string): Promise<void> {
    for (const { id, binding } of this.requests.deliverable(sessionId)) {
      const child = this.resolve(binding);
      // A newer reader revision means a carried request waits for the turn that answers the reader's message.
      // Every other reader action already cancelled it.
      if (child === 'reader') continue;
      if (typeof child === 'string') {
        this.requests.invalidate((current) => current === binding, COMPACT_LOSSES[child]);
        continue;
      }
      if (!this.eligible(binding, 'deliver')) continue;
      let writing = false;
      const result = await this.port.withActivity(child, async (live) => {
        if (live !== child) return;
        await this.requests.deliver(id, {
          eligible: (current) => this.eligible(current, writing ? 'write' : 'deliver'),
          submit: (current, beforeWrite) => {
            writing = true;
            // The panel learns of the compaction only after the final write check passes, so a retry shows nothing.
            let settle: ((outcome: { turnId: unknown } | { error: unknown }) => void) | null = null;
            return live
              .compact(() => {
                beforeWrite();
                settle = this.port.compacting?.(current.provider, current.sessionId) ?? null;
              })
              .then(
                (turnId) => {
                  settle?.({ turnId });
                  return turnId;
                },
                (error: unknown) => {
                  settle?.({ error });
                  throw error;
                },
              );
          },
        });
      });
      if (result === null)
        this.requests.invalidate(
          (current) => current.childGeneration === binding.childGeneration,
          'The agent process ended before compaction started.',
        );
    }
    for (const { id, binding } of this.requests.continuationDeliverable(sessionId)) {
      const child = this.current(binding);
      if (!child) {
        this.requests.invalidate((current) => current === binding, 'The continuation session changed.');
        continue;
      }
      if (!child.guardedPrompt || child.guardedIdle?.() !== null) continue;
      await this.port.withActivity(child, async (live) => {
        if (live !== child) return;
        await this.requests.continue(id, {
          eligible: (current, writing) =>
            this.eligible(current, writing ? 'write' : 'deliver') &&
            this.port.continuationWork?.(sessionId) !== 'pending' &&
            (writing || live.guardedIdle?.() === null),
          submit: (text, beforeWrite) =>
            live.guardedPrompt!(
              text,
              randomUUID(),
              (turn) => this.submitted(live, turn, 'continuation', binding.assignmentId),
              beforeWrite,
            ),
        });
      });
    }
  }

  handle(request: { method: string; params: object }): unknown {
    const params = request.params as Record<string, unknown>;
    if (request.method === 'compact-status') {
      const id = String(params.requestId);
      const current = this.requests.status(id);
      if (current) return current.continuation ? { ...current, servedByWindow: this.activation } : current;
      const persistence = this.persistence;
      const initial = persistence?.read(id);
      // The owning window reads its own request. Another window needs the session's matching source identity.
      const canRead = (receipt: CompactReceipt) => {
        if (receipt.owner === this.activation) return true;
        const source = (this.port.source ?? this.port.authority)?.(receipt.binding.provider, receipt.binding.sessionId);
        return !!source && source === receipt.binding.sourceIdentity;
      };
      if (initial && canRead(initial)) {
        const ended = persistence?.ended(initial.owner);
        const saved = ended ? persistence?.read(id) : initial;
        if (saved && saved.owner === initial.owner && (!ended || canRead(saved))) {
          const observation = structuredClone(saved.observation);
          const status = ended ? compactObservationAfterWindowEnd(observation) : observation;
          return { ...status, servedByWindow: this.activation };
        }
      }
      return {
        requestId: params.requestId,
        state: 'unavailable',
      };
    }
    if (request.method === 'compact-cancel') {
      if (!validCompactCancel(params) || params.window !== this.activation)
        return {
          requestId: params.requestId,
          state: 'refused',
          code: 'unknown',
          reason: COMPACT_CANCEL_REFUSALS.unknown,
        };
      return this.requests.cancel(
        params.requestId,
        [...this.cancels.values()].filter((call) => {
          if (call.requestId !== params.requestId) return false;
          const state = call.child.state();
          return (
            this.port.find(call.provider, call.sessionId) === call.child &&
            !state.exited &&
            state.sessionId === call.sessionId
          );
        }),
      );
    }
    if (request.method === 'compact-ready')
      return validCompactPayload(params)
        ? this.requests.readiness(params)
        : { ready: false, code: 'not-observed', reason: COMPACT_REJECTIONS['not-observed'] };
    try {
      if (request.method !== 'compact-request' || !validCompactPayload(params))
        throw new Error('This compaction request is unavailable in this Arc window.');
      const { threadId, ...payload } = params;
      const holder = payload.token === undefined ? null : currentTokenChild(this.port, payload.token);
      const admission = holder ? holder.child.admitsThread(threadId) : true;
      if (admission === true) return this.request(payload);
      return Promise.resolve(admission)
        .then((admitted) => {
          if (!admitted)
            throw new Error('Arc could not confirm that this session sent the request, so no compaction was queued.');
          return this.request(payload);
        })
        .catch((error: unknown) => this.refusal(payload.requestId, error));
    } catch (error) {
      return this.refusal(params.requestId, error);
    }
  }

  private refusal(requestId: unknown, error: unknown): object {
    return {
      requestId,
      state: 'refused',
      reason: error instanceof Error ? error.message : 'Compaction was refused.',
    };
  }

  private request(params: CompactPayload): unknown {
    try {
      const token = params.token === undefined ? undefined : this.tokenBinding(params.token);
      if (token === null) throw new Error('Arc holds no live session for this token. No compaction was queued.');
      const [bound, ended] = [token?.binding, token?.ended ?? false];
      if (params.continuation)
        return this.requests
          .admitSaved(params, (binding) => this.eligible(binding, 'admit'), bound, ended)
          .then((observation) => this.admitted(observation))
          .catch((error: unknown) => this.refusal(params.requestId, error));
      return this.admitted(this.requests.admit(params, (binding) => this.eligible(binding, 'admit'), bound, ended));
    } catch (error) {
      return this.refusal(params.requestId, error);
    }
  }

  // A request admitted on a turn that already ended is deliverable now, and no later root ending drains it.
  private admitted(observation: Readonly<CompactObservation>): Readonly<CompactObservation> {
    const { requestId, sessionId } = observation;
    if (this.requests.deliverable(sessionId).some((work) => work.id === requestId))
      queueMicrotask(() => void this.drain(sessionId));
    return observation;
  }

  dispose(): void {
    this.disposed = true;
    this.cancels.clear();
    this.requests.dispose();
    this.persistence?.release();
  }

  private revision(sessionId: string): number {
    return this.revisions.get(sessionId) ?? 0;
  }

  private generationOf(child: C): number {
    let generation = this.generations.get(child);
    if (generation === undefined) {
      generation = ++this.generation;
      this.generations.set(child, generation);
    }
    if (this.children.has(child.key) && this.children.get(child.key) !== child) this.childGone(child.key);
    this.children.set(child.key, child);
    return generation;
  }

  // Binds a token request to the live child that holds the token, on the last turn Arc saw from it.
  // The request's own tool start, when Arc sees it, replaces that turn with the exact one. A request from
  // a background task of an idle session arrives after that turn's root ending, so its turn has already ended.
  private tokenBinding(token: string): { binding: CompactBinding; ended: boolean } | null {
    const current = currentTokenChild(this.port, token);
    if (!current) return null;
    const { child, provider, sessionId, busy } = current;
    const generation = this.generationOf(child);
    const known = this.latest.get(child);
    const own = known?.sessionId === sessionId ? known : undefined;
    const turn = own?.turn ?? '';
    const submissionId = own?.submissionId ?? '';
    const authority = this.port.authority?.(provider, sessionId) ?? undefined;
    const sourceIdentity = (this.port.source ?? this.port.authority)?.(provider, sessionId) ?? undefined;
    const binding: CompactBinding = {
      activation: this.activation,
      provider,
      sessionId,
      childGeneration: generation,
      turn,
      submissionId,
      readerRevision: this.revision(sessionId),
      assignmentId: `${generation}:${turn}:${submissionId}`,
      ...(authority === undefined ? {} : { authority }),
      ...(sourceIdentity === undefined ? {} : { sourceIdentity }),
    };
    return { binding, ended: !!own?.ended && !busy };
  }

  private binding(child: C, event: NativeEvent, turnId: number | undefined): CompactBinding | null {
    const provider = child.agent;
    if (turnId === undefined || (provider !== 'claude' && provider !== 'codex') || event.provider !== provider)
      return null;
    const submission = this.submissions.get(child)?.get(turnId);
    const turn = provider === 'claude' ? (event.generation === null ? null : String(event.generation)) : event.turnId;
    if (
      !turn ||
      child.state().exited ||
      child.state().sessionId !== event.sessionId ||
      (submission?.sessionId != null && submission.sessionId !== event.sessionId)
    )
      return null;
    const book = this.bindings.get(child) ?? new Map<string, CompactBinding>();
    this.bindings.set(child, book);
    const key = `${turnId}:${turn}`;
    const known = book.get(key);
    if (event.kind !== 'toolStart' || !event.initiating || !compactCommandPayload(event.command)) return known ?? null;
    const generation = this.generationOf(child);
    const binding: CompactBinding = {
      activation: this.activation,
      provider,
      sessionId: event.sessionId,
      childGeneration: generation,
      turn,
      submissionId: String(turnId),
      readerRevision: this.revision(event.sessionId),
      assignmentId: `${generation}:${turn}:${turnId}`,
      ...(this.port.authority ? { authority: this.port.authority(provider, event.sessionId) ?? undefined } : {}),
      ...((this.port.source ?? this.port.authority)
        ? { sourceIdentity: (this.port.source ?? this.port.authority)!(provider, event.sessionId) ?? undefined }
        : {}),
    };
    Object.assign(binding, this.observations.get(event));
    book.set(key, binding);
    return binding;
  }

  // Admission needs only the live child. Asks and queued reader input, including a queued `/compact`,
  // block delivery. Delivery needs an idle, ready child. The provider write callback runs after the
  // child's own command bookkeeping marks it busy, so that check omits the busy flag. Delivery also
  // waits while an earlier compaction of the child has no answer or no ended turn, so its late turn has one owner.
  private eligible(binding: Readonly<CompactBinding>, mode: 'admit' | 'deliver' | 'write'): boolean {
    const child = this.current(binding);
    if (!child) return false;
    if (mode === 'admit') return true;
    const state = child.state();
    if (state.asks.length > 0 || this.port.readerWork(binding.sessionId) === 'pending') return false;
    if (!state.ready || child.compactionUnresolved()) return false;
    return mode === 'write' || !state.busy;
  }

  // Resolves the exact retained child while the binding can still become deliverable.
  private current(binding: Readonly<CompactBinding>): C | null {
    const resolved = this.resolve(binding);
    return typeof resolved === 'string' ? null : resolved;
  }

  // Resolves the exact retained child, or names the first change that ended the binding.
  private resolve(binding: Readonly<CompactBinding>): C | CompactLoss {
    if (this.disposed) return 'exited';
    if (this.revision(binding.sessionId) !== binding.readerRevision) return 'reader';
    const child = this.port.find(binding.provider, binding.sessionId);
    if (!child) return 'exited';
    if (this.generations.get(child) !== binding.childGeneration) return 'replaced';
    const state = child.state();
    return state.exited || state.sessionId !== binding.sessionId ? 'exited' : child;
  }
}

// The panel call that records the final response of a reader turn.
export interface ReplyHolder {
  noteCompletedReply(session: string, text: string, sourceId?: string, turnId?: number): void;
}

// Sends a reader prompt and retains its live session and shared response owner.
export function promptAsReader<C extends CompactChild>(
  compaction: CompactHost<C> | null,
  child: C,
  send: (onSubmitted: (turnId: number) => void, onReceived: (turnId: number) => void) => Promise<number>,
  onSubmitted?: (turnId: number) => void,
): Promise<number> {
  let submittedTurn: number | undefined;
  return send(
    (turnId) => {
      submittedTurn = turnId;
      compaction?.submitted(child, turnId);
      onSubmitted?.(turnId);
    },
    (turnId) => compaction?.read(child, turnId),
  ).catch((error: unknown) => {
    compaction?.unsent(child, submittedTurn);
    throw error;
  });
}

// Returns the prompt the agent receives. While the session holds a carried request, its text ends with Arc's line.
// The reader's draft and queue keep the original prompt.
export function readerPrompt<P extends { text: string }>(
  compaction: { carriedLine(sessionId: string): string | null } | null | undefined,
  sessionId: string,
  prompt: P,
): P {
  const line = compaction?.carriedLine(sessionId);
  return line ? { ...prompt, text: prompt.text ? `${prompt.text}\n\n${line}` : line } : prompt;
}

// Routes the child events that self-compaction reads. Returns true when the event needs no other
// handling. A provider-originated turn has no response card, so its text records no reply.
export function routeCompactionEvent<C extends CompactChild>(
  compaction: CompactHost<C> | null,
  replies: ReplyHolder,
  child: C | null,
  event: WireEvent,
  turnId: number | undefined,
): boolean {
  if (event.kind === 'native') {
    if (child) compaction?.native(child, event.event, turnId);
    return true;
  }
  if (event.kind === 'text') {
    const where = child?.state().sessionId;
    if (!child || !where) return true;
    if (turnId === undefined || !child.startedByAgent?.(turnId))
      replies.noteCompletedReply(where, event.text, event.sourceId, turnId);
    return true;
  }
  return false;
}
