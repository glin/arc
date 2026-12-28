import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { LauncherRequest } from './view/launcher';
import type { SessionListingRow } from './sessionreads';
import { EARLIER_FOLLOW_UP_PENDING, type GuardedAttempt, type GuardedReceipt, type PromptEntry } from './agentwire';
import type { AgentHost, AgentName, AgentPlanSource, AgentSession, SessionState } from './agenthost';
import type { ClaudeWriters } from './claudewriters';
import type { QuestionReply } from './codexreply';
import { SESSION_NAME_LIMIT } from './sessionrename';
import {
  canonicalServiceTier,
  isServiceTier,
  type RequestedServiceTier,
  isCacheLifetime,
  type RequestedCacheLifetime,
} from './launchpolicy';
import {
  currentAgentRead,
  normalizeAgentRead,
  OrderedReadOperations,
  ReadPublicationError,
  ReadPersistenceUnknownError,
  type OrderedReadState,
  type AgentReadRecord,
  type AgentReadSource,
} from './domain/read.ts';

export interface SessionWriteParams {
  sessionId?: string;
  turns?: number;
  setup?: LauncherRequest;
  prompt?: string;
  name?: string;
  labels?: string[];
  pinned?: boolean;
  agentRun?: boolean;
  cacheLifetime?: RequestedCacheLifetime;
  serviceTier?: RequestedServiceTier;
  cwd?: string;
  readOnly?: boolean;
  readTools?: string[];
  dispatch?: boolean;
  completion?: 'manual' | 'wait';
  reportPath?: string;
  launchId?: string;
  eventId?: string;
  deadlineMs?: number;
  action?: 'label-add' | 'label-remove' | 'pin' | 'unpin' | 'archive' | 'unarchive' | 'rename';
  dispatchAction?: 'result' | 'status' | 'wait' | 'refresh';
  dryRun?: boolean;
  force?: boolean;
  // A sessions listing page. The host signs the cursor, and the CLI passes it through unread.
  query?: string;
  cursor?: string;
  limit?: number;
  // A guarded follow-up names the observation that its prompt continues.
  observation?: string;
  answerQuestion?: string;
  delivery?: 'auto';
  keepaliveAction?: 'start' | 'stop' | 'status';
  durationMs?: number;
  idleCompact?: 'on' | 'off' | 'status';
}

// The longest keepalive loop one start admits.
export const KEEPALIVE_LIMIT_MS = 24 * 60 * 60_000;

// A keepalive request names a bare session ID. Only a start carries its duration, relative to the window's clock.
export type KeepaliveParams =
  | { sessionId: string; keepaliveAction: 'start'; durationMs: number }
  | { sessionId: string; keepaliveAction: 'stop' | 'status' };

export function validKeepalive(params: Record<string, unknown>): params is KeepaliveParams {
  const keys = Object.keys(params).sort().join(',');
  const session = typeof params.sessionId === 'string' && params.sessionId.length > 0 && params.sessionId.length <= 256;
  if (params.keepaliveAction === 'start')
    return (
      keys === 'durationMs,keepaliveAction,sessionId' &&
      session &&
      Number.isSafeInteger(params.durationMs) &&
      (params.durationMs as number) >= 1 &&
      (params.durationMs as number) <= KEEPALIVE_LIMIT_MS
    );
  return (
    (params.keepaliveAction === 'stop' || params.keepaliveAction === 'status') &&
    keys === 'keepaliveAction,sessionId' &&
    session
  );
}

// A Compact when idle request names a bare session ID.
export interface IdleCompactParams {
  sessionId: string;
  idleCompact: 'on' | 'off' | 'status';
}

export function validIdleCompact(params: Record<string, unknown>): boolean {
  return (
    Object.keys(params).sort().join(',') === 'idleCompact,sessionId' &&
    typeof params.sessionId === 'string' &&
    params.sessionId.length > 0 &&
    params.sessionId.length <= 256 &&
    (params.idleCompact === 'on' || params.idleCompact === 'off' || params.idleCompact === 'status')
  );
}

// An opaque observation is base64url text with one dot. The host signs it, and the CLI passes it through unread.
export const SESSION_OBSERVATION = /^[A-Za-z0-9_-]{1,900}\.[A-Za-z0-9_-]{43}$/;
export const READ_OBSERVATION_BYTES = 12 * 1024;
export const READ_OBSERVATION = /^[A-Za-z0-9_-]{1,12200}\.[A-Za-z0-9_-]{43}$/;

export function validSessionWrite(method: string, params: Record<string, unknown>): boolean {
  const text = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit;
  const labels = (value: unknown) => Array.isArray(value) && value.length <= 20 && value.every((one) => text(one, 200));
  if (method === 'setups') return Object.keys(params).length === 0;
  if (method === 'read')
    return (
      Object.keys(params).sort().join(',') === 'dryRun,observation,sessionId' &&
      text(params.sessionId, 256) &&
      !!params.sessionId &&
      typeof params.dryRun === 'boolean' &&
      typeof params.observation === 'string' &&
      READ_OBSERVATION.test(params.observation)
    );
  if (method === 'send')
    return (
      [
        'answerQuestion,prompt,sessionId',
        'delivery,prompt,sessionId',
        'observation,prompt,sessionId',
        'prompt,sessionId',
      ].includes(Object.keys(params).sort().join(',')) &&
      (!Object.prototype.hasOwnProperty.call(params, 'delivery') || params.delivery === 'auto') &&
      text(params.sessionId, 256) &&
      !!params.sessionId &&
      text(params.prompt, 48 * 1024) &&
      (!Object.prototype.hasOwnProperty.call(params, 'answerQuestion') ||
        (text(params.answerQuestion, 4096) && !!params.answerQuestion)) &&
      (!Object.prototype.hasOwnProperty.call(params, 'observation') ||
        (typeof params.observation === 'string' && SESSION_OBSERVATION.test(params.observation)))
    );
  if (method === 'start') {
    const setup = params.setup as Record<string, unknown> | undefined;
    const fields = [
      'setup',
      'prompt',
      'name',
      'labels',
      'pinned',
      'agentRun',
      'cacheLifetime',
      'serviceTier',
      'cwd',
      'readOnly',
      'readTools',
      'dispatch',
      'completion',
      'reportPath',
    ];
    return (
      Object.keys(params).every((key) => fields.includes(key)) &&
      text(params.prompt, 48 * 1024) &&
      typeof params.agentRun === 'boolean' &&
      (params.cacheLifetime === undefined || isCacheLifetime(params.cacheLifetime)) &&
      (params.serviceTier === undefined || isServiceTier(params.serviceTier)) &&
      (params.dispatch === undefined || params.dispatch === true) &&
      (params.completion === undefined ||
        (params.dispatch === true && ['manual', 'wait'].includes(params.completion as string))) &&
      (params.reportPath === undefined ||
        (params.dispatch === true && text(params.reportPath, 4096) && !!params.reportPath)) &&
      (params.cwd === undefined || (text(params.cwd, 4096) && !!params.cwd)) &&
      (params.readOnly === undefined || typeof params.readOnly === 'boolean') &&
      (params.readTools === undefined ||
        (Array.isArray(params.readTools) &&
          params.readTools.length <= 20 &&
          params.readTools.every((one) => text(one, 200)))) &&
      (params.name === undefined || text(params.name, 200)) &&
      (params.labels === undefined || labels(params.labels)) &&
      (params.pinned === undefined || typeof params.pinned === 'boolean') &&
      !!setup &&
      !Array.isArray(setup) &&
      (setup.kind === 'row'
        ? Object.keys(setup).sort().join(',') === 'key,kind' && text(setup.key, 200)
        : setup.kind === 'custom' &&
          Object.keys(setup).sort().join(',') === 'agent,effort,kind,model,permissionMode' &&
          ['agent', 'model', 'effort', 'permissionMode'].every((key) => text(setup[key], 200)))
    );
  }
  if (method !== 'curate') return false;
  if (!text(params.sessionId, 256) || !params.sessionId) return false;
  if (params.action === 'rename')
    return (
      Object.keys(params).sort().join(',') === 'action,dryRun,force,name,sessionId' &&
      params.dryRun === false &&
      params.force === false &&
      text(params.name, SESSION_NAME_LIMIT) &&
      !!params.name
    );
  return (
    Object.keys(params).every((key) => ['sessionId', 'action', 'labels', 'dryRun', 'force'].includes(key)) &&
    ['label-add', 'label-remove', 'pin', 'unpin', 'archive', 'unarchive'].includes(params.action as string) &&
    typeof params.dryRun === 'boolean' &&
    typeof params.force === 'boolean' &&
    (params.labels === undefined || labels(params.labels)) &&
    (!(params.action as string).startsWith('label-') || labels(params.labels))
  );
}

// The canonical binding of a write request. A send binds the requester with its provider, the activation,
// the target, the observation, and the exact prompt text. The start association is the requester and target
// pair within one activation, so equal bindings always name the same association.
export function sessionWriteBinding(
  activation: string,
  method: string,
  params: SessionWriteParams,
  requester: string | null,
  requesterProvider: RequesterProvider | null,
): unknown {
  return {
    activation,
    method,
    params:
      params.serviceTier === undefined
        ? params
        : {
            ...params,
            serviceTier: canonicalServiceTier(params.serviceTier),
          },
    requester,
    requesterProvider,
  };
}

// The shared result allowance for starts, curation, sends, read acknowledgments, Remote Control toggles and Compact when
// idle choices in one activation.
const SESSION_WRITE_LIMIT = 4096;
// Keepalive stops keep their bindings in their own table of this size, so a stop never takes a shared slot.
const KEEPALIVE_STOP_LIMIT = 4096;
// The guarded allowance bounds sends alone, so a runaway send loop stops well before the shared allowance.
const GUARDED_SEND_LIMIT = 256;

// Retention never evicts an admitted ID. New guarded sends reserve lifetime capacity before their handlers run.
// Refused sends move to a separate table, so they keep their bindings without filling the shared result table.
export class SessionWriteRequests {
  private readonly results = new Map<string, { payload: string; result: Promise<unknown> }>();
  private readonly refusals = new Map<string, { payload: string; result: unknown }>();
  private readonly stops = new Map<string, { payload: string; result: Promise<unknown> }>();
  private guardedAdmissions = 0;
  constructor(
    private readonly windowId: string,
    private readonly limit = SESSION_WRITE_LIMIT,
    private readonly guardedLimit = Math.min(limit, GUARDED_SEND_LIMIT),
    private readonly stopLimit = KEEPALIVE_STOP_LIMIT,
  ) {}
  run(id: string, payload: unknown, apply: () => unknown | Promise<unknown>): Promise<unknown> {
    return this.runBound(id, payload, apply, false);
  }

  // Binds a keepalive stop in its own table, so a stop works when the shared allowance is spent and takes none of it.
  // A full stop table drops its oldest binding.
  runStop(id: string, payload: unknown, apply: () => unknown | Promise<unknown>): Promise<unknown> {
    const hash = this.hash(payload);
    const retained = this.retained(id, hash);
    if (retained) return retained;
    if (this.stops.size >= this.stopLimit) this.stops.delete(this.stops.keys().next().value!);
    const result = Promise.resolve().then(apply);
    this.stops.set(id, { payload: hash, result });
    return result;
  }

  // Evaluates a request that changes nothing. It keeps the activation and ID checks but retains no result,
  // so a retry evaluates again and the ID stays free for a later write.
  evaluate(id: string, payload: unknown, apply: () => unknown | Promise<unknown>): Promise<unknown> {
    return this.retained(id, this.hash(payload)) ?? Promise.resolve().then(apply);
  }

  // The outcome an ID already holds in this activation, or null for an ID that is free.
  private retained(id: string, hash: string): Promise<unknown> | null {
    if (!id.startsWith(this.windowId + ':'))
      return Promise.reject(new Error('The request outcome belongs to another Arc activation and is unknown.'));
    const refused = this.refusals.get(id);
    if (refused)
      return refused.payload === hash
        ? Promise.resolve(refused.result)
        : Promise.reject(new Error('The request ID already names a different request.'));
    const held = this.results.get(id) ?? this.stops.get(id);
    if (held)
      return held.payload === hash
        ? held.result
        : Promise.reject(new Error('The request ID already names a different request.'));
    return null;
  }

  private runBound(
    id: string,
    payload: unknown,
    apply: () => unknown | Promise<unknown>,
    guarded: boolean,
  ): Promise<unknown> {
    const hash = this.hash(payload);
    const retained = this.retained(id, hash);
    if (retained) return retained;
    if (this.results.size >= this.limit || (guarded && this.guardedAdmissions >= this.guardedLimit))
      return Promise.reject(
        new Error('This Arc window has reached its session-write request limit. Reload the window to reset it.'),
      );
    if (guarded) this.guardedAdmissions += 1;
    const result = Promise.resolve().then(apply);
    this.results.set(id, { payload: hash, result });
    return result;
  }

  // Runs a guarded send. Its guarded rejection allowlist is empty, so a refused result never follows attempted input.
  runGuarded(id: string, payload: unknown, apply: () => GuardedSendResult | Promise<GuardedSendResult>) {
    return this.runBound(id, payload, apply, true).then((result) => {
      const held = this.results.get(id);
      if ((result as GuardedSendResult).status === 'refused' && held) {
        this.results.delete(id);
        this.refusals.set(id, { payload: held.payload, result });
      }
      return result;
    });
  }

  private hash(payload: unknown): string {
    return createHash('sha256')
      .update(
        JSON.stringify(payload, (_key, value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
            : value,
        ),
      )
      .digest('hex');
  }
}

export const ARCHIVE_COMPLETION_UNAVAILABLE =
  'Arc cannot tell whether the session finished. Use --force when the reader asked to archive this session.';

export const ARCHIVE_HOSTED_WORK_UNKNOWN =
  'Arc still runs this session and cannot tell whether background work in it ended. Archiving can end that work. Use --force only when the reader confirmed that the work can end.';

// What the window's live child of a session says about background work.
// `pending` means an identified background launch has no recorded end, or Claude's list of open background tasks holds
// the child. `live` means neither does, which does not rule out work, because Codex children record none.
export type HostedBackground = 'pending' | 'live' | 'none';

// Matches the session ID without the agent, as archive retirement does.
export function hostedBackgroundOf(
  states: readonly Pick<SessionState, 'sessionId' | 'exited' | 'backgroundPending'>[],
  sessionId: string,
): HostedBackground {
  const live = states.filter((state) => !state.exited && state.sessionId === sessionId);
  if (live.some((state) => state.backgroundPending)) return 'pending';
  return live.length ? 'live' : 'none';
}

// Current no-turn rows use the same archive checks as completed turns.
// Rows listed as subagents or background refuse archive even with force. The listing reports them while Arc has
// no end record for that work. The CLI reports idle while that work runs, so archive retirement can end the
// process that holds it.
// Known running or Needs input evidence admits a forced archive whatever the transcript facts say.
// Force also admits a session whose state is unavailable, as archiving from the rail does.
// Archive keeps the current turn and open asks, and retirement waits for both to settle.
// Retirement ignores pending background work, so without force that work refuses even a finished session. After
// `/clear` a child can hold work of the earlier session while the new transcript reads as finished.
export function archiveRefusal(row: SessionListingRow, force: boolean, hosted: HostedBackground): string | null {
  if (row.runStatus === 'subagents' || row.runStatus === 'background')
    return "Arc cannot tell whether background work in the session ended, and archive can end it. Once the reader confirms the work ended, archive the session from Arc's session list.";
  if (hosted === 'pending' && !force) return ARCHIVE_HOSTED_WORK_UNKNOWN;
  if (['running', 'waiting'].includes(row.runStatus) || ['running', 'input'].includes(row.attention))
    return force
      ? null
      : 'The session is running or needs input. Use --force only when the reader asked to archive this session.';
  if (row.facts !== 'current' || row.runStatus === 'unknown') {
    if (force) return null;
    return hosted === 'live' ? ARCHIVE_HOSTED_WORK_UNKNOWN : ARCHIVE_COMPLETION_UNAVAILABLE;
  }
  if (row.attention === 'unknown')
    return force
      ? null
      : 'The Arc panel is hidden, so Arc cannot see whether the session needs input. Show Arc and retry. Use --force only when the reader asked to archive this session or its finished set.';
  if (row.attention === 'unread' && !force)
    return 'The completed session is unread. Use --force only when the reader asked to archive this session or its finished set.';
  return null;
}

export type RequesterProvider = 'claude' | 'codex';

// Trusted attribution within the authenticated local channel. It is not cryptographic proof of the caller.
export interface RequesterIdentity {
  provider: RequesterProvider;
  id: string;
}

export interface ReadObservationFacts {
  records: AgentReadRecord[];
  projection: string;
}

export interface ReadWriteResult {
  version: 1;
  status: 'applied' | 'dry-run' | 'refused' | 'unknown';
  requestId: string;
  sessionId: string;
  requester: RequesterIdentity | null;
  marked: { promptId: string; startedAt: number }[];
  reason: string;
}

// Read receipts authorize delivered completed identities independently of send ownership.
export class SessionReadObservations {
  constructor(
    private readonly activation: string,
    private readonly secret = randomBytes(32),
  ) {}
  observe(requester: RequesterIdentity | null, facts: ReadObservationFacts): string | null {
    if (
      !requester ||
      !facts.records.length ||
      facts.records.length > 20 ||
      normalizeAgentRead(facts.records).length !== facts.records.length
    )
      return null;
    const first = facts.records[0];
    if (
      facts.records.some((record) =>
        ['provider', 'sessionId', 'source', 'scope', 'sourceRevision'].some(
          (key) => record[key as 'source'] !== first[key as 'source'],
        ),
      )
    )
      return null;
    const body = Buffer.from(JSON.stringify({ version: 1, activation: this.activation, requester, ...facts })).toString(
      'base64url',
    );
    const token = `${body}.${createHmac('sha256', this.secret).update(body).digest('base64url')}`;
    return READ_OBSERVATION.test(token) &&
      Buffer.byteLength(JSON.stringify({ readObservation: token })) <= READ_OBSERVATION_BYTES
      ? token
      : null;
  }
  admit(
    observation: string,
    requester: RequesterIdentity | null,
    sessionId: string,
    facts: (record: AgentReadRecord) => AgentReadSource | null,
  ): AgentReadRecord[] | null {
    if (!requester || !READ_OBSERVATION.test(observation)) return null;
    const [body, signature] = observation.split('.');
    const expected = createHmac('sha256', this.secret).update(body).digest();
    const supplied = Buffer.from(signature, 'base64url');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (
        parsed.version !== 1 ||
        parsed.activation !== this.activation ||
        parsed.requester?.provider !== requester.provider ||
        parsed.requester?.id !== requester.id ||
        typeof parsed.projection !== 'string'
      )
        return null;
      const records = normalizeAgentRead(parsed.records);
      if (
        !records.length ||
        records.length !== parsed.records.length ||
        records.some((record) => record.sessionId !== sessionId || !currentAgentRead(record, facts(record)))
      )
        return null;
      return records;
    } catch {
      return null;
    }
  }
}

const retainedSessionReads = new WeakMap<
  OrderedReadOperations,
  Map<string, { payload: string; result: Promise<ReadWriteResult> }>
>();

export function runSessionRead(
  request: {
    requestId: string;
    sessionId: string;
    observation: string;
    requester: RequesterIdentity | null;
    dryRun: boolean;
  },
  observations: SessionReadObservations,
  operations: OrderedReadOperations,
  facts: (record: AgentReadRecord) => AgentReadSource | null,
  persist: (state: OrderedReadState) => Promise<import('./domain/read.ts').ReadStorageSettlement | void>,
  publish: (state: OrderedReadState) => void | Promise<void>,
  orderedFacts: (record: AgentReadRecord) => AgentReadSource | null = facts,
): Promise<ReadWriteResult> {
  const payload = JSON.stringify(request);
  const retained = retainedSessionReads.get(operations) ?? new Map();
  retainedSessionReads.set(operations, retained);
  const held = retained.get(request.requestId);
  if (held && held.payload === payload) return held.result;
  if (held || retained.size >= 256 || payload.length > READ_OBSERVATION_BYTES + 4096)
    return Promise.resolve({
      version: 1,
      requestId: request.requestId,
      sessionId: request.sessionId,
      requester: request.requester,
      marked: [],
      status: 'refused',
      reason: held ? 'The request ID names a different read action.' : 'The read request limit was reached.',
    });
  const admitted = structuredClone(request);
  const result = applySessionRead(admitted, observations, operations, facts, persist, publish, orderedFacts);
  retained.set(request.requestId, { payload, result });
  return result;
}

async function applySessionRead(
  request: {
    requestId: string;
    sessionId: string;
    observation: string;
    requester: RequesterIdentity | null;
    dryRun: boolean;
  },
  observations: SessionReadObservations,
  operations: OrderedReadOperations,
  facts: (record: AgentReadRecord) => AgentReadSource | null,
  persist: (state: OrderedReadState) => Promise<import('./domain/read.ts').ReadStorageSettlement | void>,
  publish: (state: OrderedReadState) => void | Promise<void>,
  orderedFacts: (record: AgentReadRecord) => AgentReadSource | null,
): Promise<ReadWriteResult> {
  const base = {
    version: 1 as const,
    requestId: request.requestId,
    sessionId: request.sessionId,
    requester: request.requester,
    marked: [] as { promptId: string; startedAt: number }[],
  };
  const records = observations.admit(request.observation, request.requester, request.sessionId, facts);
  if (!records)
    return {
      ...base,
      status: 'refused',
      reason: 'The read observation is stale or unavailable. Read the session again.',
    };
  if (request.dryRun)
    return {
      ...base,
      status: 'dry-run',
      marked: records.map(({ promptId, startedAt }) => ({ promptId, startedAt })),
      reason: 'The completed turns can be marked read. No state was saved.',
    };
  try {
    const accepted = await operations.run(
      {
        id: request.requestId,
        namespace: 'cli',
        observedRevision: operations.snapshot().revision,
        action: 'acknowledge',
        records,
      },
      orderedFacts,
      persist,
      publish,
    );
    if (!accepted)
      return { ...base, status: 'refused', reason: 'The session changed before marking read. Read the session again.' };
    return {
      ...base,
      status: 'applied',
      marked: records.map(({ promptId, startedAt }) => ({ promptId, startedAt })),
      reason: 'The delivered completed turns are marked read.',
    };
  } catch (error) {
    if (error instanceof ReadPersistenceUnknownError) return { ...base, status: 'unknown', reason: error.message };
    if (error instanceof ReadPublicationError)
      return {
        ...base,
        status: 'unknown',
        reason: 'The read state was saved, but Arc cannot confirm that the panel shows it. Preserve this request ID.',
      };
    return { ...base, status: 'refused', reason: 'Arc could not save the read state. No read state changed.' };
  }
}

export const GUARDED_SEND_REASONS = {
  ownership: 'Arc cannot send because it no longer owns this session’s input. No prompt was sent.',
  changed: 'The session changed outside the work Arc tracked. No prompt was sent.',
  unrelated: 'The requesting session did not start this session in this Arc window. No prompt was sent.',
  requester:
    'Arc cannot tell which session is asking. Run send from one Claude Code or Codex session. No prompt was sent.',
  prompt: 'Supply a nonempty prompt. No prompt was sent.',
  stale: 'The observation is stale. Read the session again and prepare a new follow-up. No prompt was sent.',
  unsettled: EARLIER_FOLLOW_UP_PENDING,
  blocked:
    'An earlier follow-up to this session has an unknown outcome. Arc sends no more follow-ups until the reader directs this session in the panel. No prompt was sent.',
  busy: 'The session is running or needs input. No prompt was sent.',
  unavailable: 'The session state is unavailable. Show Arc and retry. No prompt was sent.',
  accepted: 'The session received the prompt. This does not confirm that its work succeeded.',
  unknown: 'Delivery is unknown. Arc will not resend this prompt.',
} as const;

// The retained child as the policy reads it. `AgentSession` implements it.
export interface GuardedChild {
  readonly key: string;
  readonly agent: string;
  state(): {
    sessionId: string | null;
    exited: boolean;
    ready?: boolean;
    backgroundAgents?: boolean;
    lastError: string | null;
    commands: SlashSendTarget['commands'];
    skills: SlashSendTarget['skills'];
  };
  guardedIdle(questionId?: string): string | null;
  // How many turns this child has ended. Source growth with a new turn end is tracked work, not an outside change.
  guardedTurnEnds(): number;
}

// The start association. The host records it during the start operation, before it saves session metadata.
export interface GuardedOwner<C extends GuardedChild = GuardedChild> {
  requester: RequesterIdentity;
  activation: string;
  worker: string;
  child: C;
}

// Start context port. The host carries it through draft delivery for a channel start.
export interface GuardedStartContext {
  requestId: string;
  requester: RequesterIdentity | null;
  launchId?: string;
}

// The facts a session read binds into an observation.
export interface GuardedObservationFacts {
  scope: string | null;
  sourceRevision: string | null;
  latestTurn: string | null;
}

// Read facts port. The host reports these for one target at admission. Facts it cannot establish refuse.
export interface GuardedTargetFacts extends GuardedObservationFacts {
  current: boolean;
  archived: boolean;
  queued: number;
  pendingSubmissions: number;
  pendingControls: number;
  // Known background work. Null means the host cannot tell.
  background: boolean | null;
  writerConflict: boolean;
}

export type GuardedFactsPort = (sessionId: string) => GuardedTargetFacts | null;

export interface GuardedSendRequest {
  requestId: string;
  activation: string;
  sessionId: string;
  prompt: string;
  observation: string;
  requester: RequesterIdentity | null;
}

export interface GuardedSendResult {
  version: 1;
  status: 'accepted' | 'queued' | 'refused' | 'unknown';
  requestId: string;
  payloadSha256: string;
  nativeTurnId: string | null;
  reason: string;
  queuedSubmissionId?: string | null;
  delivery?: 'turn' | 'steer' | 'live';
  opened?: true;
}

// Activation-local binding to one existing child. Saved queues never retain this authority.
export interface AgentMessageBinding {
  readonly agent: string;
  readonly sessionId: string;
  current(): boolean;
  idle(): string | null;
  opening?(): boolean;
  firstInput(): boolean;
  deliverFirst(text: string, beforeWrite: () => void): Promise<GuardedReceipt>;
  question?(id: string): QuestionReply | null;
  questionIdle?(id: string): string | null;
  deliverAnswer?(id: string, text: string, beforeWrite: () => void): Promise<GuardedReceipt>;
  refusal(): string | null;
  // The bound child's published commands, read when the slash rule runs.
  sendTarget(): SlashSendTarget;
  invalidate(): void;
  reserve?(): (() => void) | null;
  liveReason?(): string | null;
  pendingControl?(queueDrain?: number): boolean;
  deliverLive?(text: string, beforeWrite: () => void): Promise<GuardedReceipt>;
  deliver(text: string, beforeWrite: () => void): Promise<GuardedReceipt>;
}

// A binding to a child that takes the target's send reservation, as every binding `agentMessageBinding` returns does.
export type ReservingBinding = AgentMessageBinding & { reserve(): (() => void) | null };

interface MessageTarget {
  agent: AgentName;
  session: string;
  cwd: string;
  // Read after the first Claude writer check. False refuses before a process starts.
  current?: () => boolean;
}

export interface MessageOpening {
  reserve(session: string): (() => void) | null;
  refusal(session: string): string | null;
  // True from the start of an `open` for the session until that `open` settles.
  pending(session: string): boolean;
  // `abandon` closes the process that this `open` started when nothing uses it. It returns false when that process stays
  // open.
  open(
    target: MessageTarget,
  ): Promise<{ refused: string } | { binding: AgentMessageBinding; opened: boolean; abandon(): boolean }>;
}

const CLAUDE_WRITER_LIMIT_MS = 10_000;
const CLAUDE_WRITERS_UNAVAILABLE = 'Arc cannot check whether another process runs this session.';
const CLAUDE_WRITER_HELD = 'Claude Code already runs this session in another window or terminal.';
const MESSAGE_TARGET_CHANGED = 'The session is changing. Use a fresh request ID after the change ends.';

export function createMessageOpening(
  policy: Pick<GuardedSends<AgentSession>, 'reserve' | 'messageRefusal'>,
  host: Pick<AgentHost, 'find' | 'withActivity' | 'withSessionActivity' | 'retireUnusedSession'>,
  ports: {
    key(agent: AgentName, session: string): string;
    plan(agent: AgentName, session: string, cwd: string): AgentPlanSource;
    binding(child: AgentSession): AgentMessageBinding;
    writers: ReadClaudeWriters;
  },
): MessageOpening {
  const pending = new Set<string>();
  return {
    reserve: (session) => policy.reserve(session),
    refusal: (session) => policy.messageRefusal(session),
    pending: (session) => pending.has(session),
    async open(target) {
      const { agent, session, cwd } = target;
      pending.add(session);
      let existing = host.find(agent, session);
      const started: { child?: AgentSession } = {};
      const abandon = () => {
        const child = started.child;
        if (!child) return true;
        if (host.find(agent, session) === child) return host.retireUnusedSession(child);
        // A `/clear` gives the running process another session.
        const moved = child.state().sessionId;
        return moved === null || host.find(agent, moved) !== child;
      };
      try {
        if (agent === 'claude' && !existing) {
          const writers = await boundedClaudeWriterRead(ports.writers, target, CLAUDE_WRITER_LIMIT_MS);
          if (writers.kind === 'unknown') return { refused: CLAUDE_WRITERS_UNAVAILABLE };
          existing = host.find(agent, session);
          if (writers.pids.length && (writers.pids.length !== 1 || writers.pids[0] !== existing?.state().pid))
            return { refused: CLAUDE_WRITER_HELD };
          if (target.current?.() === false) return { refused: MESSAGE_TARGET_CHANGED };
        }
        const bind = async (child: AgentSession) => {
          const state = child.state();
          if (child.agent !== agent || state.sessionId !== session)
            throw new Error(
              'The process now holds a different session. Use a fresh request ID for the session you want.',
            );
          if (agent === 'claude') await checkClaudeWriter({ ...target, cwd: state.cwd }, state.pid, ports.writers);
          if (child.state().sessionId !== session || host.find(agent, session) !== child)
            throw new Error(MESSAGE_TARGET_CHANGED);
          return { binding: ports.binding(child), opened: started.child === child, abandon };
        };
        // An existing child can already be retiring. Reopening it would bypass the closed-session ownership check.
        const result = existing
          ? await host.withActivity(existing.key, bind)
          : await host.withSessionActivity(
              ports.key(agent, session),
              ports.plan(agent, session, cwd),
              bind,
              (child) => {
                started.child = child;
              },
            );
        if (!result) throw new Error(MESSAGE_TARGET_CHANGED);
        return result;
      } catch (error) {
        abandon();
        return { refused: error instanceof Error ? error.message : 'Arc could not open the session.' };
      } finally {
        pending.delete(session);
      }
    },
  };
}

export interface RemoteControlReply {
  version: 1;
  // The session that holds the process after the toggle. A `/clear` during the toggle changes it.
  session: string;
  status: 'connected' | 'disconnected' | 'refused' | 'unknown';
  state: 'on' | 'off' | 'unknown';
  reason: string;
  // This request started the process, and the process stays open. A refusal by the opening itself leaves it out.
  opened?: true;
}

export const REMOTE_CONTROL_TARGET_CHANGED = 'The session changed before Remote Control could change. Nothing changed.';
const REMOTE_CONTROL_OPENING = 'Another request is opening this session. Send /rc again when it ends.';

type LiveCount = LiveChild<unknown>['live'];

export interface RemoteControlTogglePorts {
  // Read again on every call.
  live(): LiveCount;
  // `live` selects the rules. A closed session also needs its folder in the window.
  refusal(live: LiveCount): string | null;
  source(): { cwd: string | null; identity: string } | null;
  // True without a live child, or with one whose process is not ready.
  needsOpening(): boolean;
  // Whether the panel holds a Remote Control connection for the session.
  connected(): boolean;
  // Why a fixed launch policy refuses Remote Control for a closed session, or null.
  policyRefusal(): string | null;
  opening: MessageOpening;
  // `asked` is false when the toggle stopped before it asked Claude, or found another request in progress. A result with
  // a known state, such as a fixed launch policy, counts as asked.
  run(current: () => boolean): Promise<{ reply: RemoteControlReply; asked: boolean }>;
  flush(): void;
}

// Toggles Remote Control for a channel request. A session without a ready process opens through `ports.opening`, which
// checks for another Claude writer. Unless Remote Control can be on, the flow closes the process that it opened when
// nothing else uses that process.
export async function runRemoteControlToggle(
  session: string,
  ports: RemoteControlTogglePorts,
): Promise<RemoteControlReply> {
  // Whether this request started a process that stays open.
  let opened = false;
  const withOpened = (reply: RemoteControlReply): RemoteControlReply => (opened ? { ...reply, opened } : reply);
  const refuse = (reason: string) =>
    withOpened({
      version: 1,
      session,
      status: 'refused',
      state: ports.connected() ? 'on' : 'unknown',
      reason: sentence(reason),
    });
  const run = async (current: () => boolean) => {
    const { reply, asked } = await ports.run(current);
    return { asked, reply: asked ? reply : { ...reply, state: 'unknown' as const } };
  };
  try {
    const initial = ports.live();
    const blocked = ports.refusal(initial);
    if (blocked) return refuse(blocked);
    const source = ports.source();
    if (!source) return refuse("Arc cannot confirm the session's file.");
    // The session is live after the opening, so the rules for `initial` keep the folder check of a closed session.
    const unchanged = () => {
      const now = ports.source();
      return ports.refusal(initial) === null && now?.cwd === source.cwd && now.identity === source.identity;
    };
    // The child of a pending opening can already be live and ready while its writer check runs.
    if (ports.opening.pending(session)) return refuse(REMOTE_CONTROL_OPENING);
    if (!ports.needsOpening()) return (await run(unchanged)).reply;

    const policy = ports.policyRefusal();
    if (policy) return refuse(policy);
    const release = ports.opening.reserve(session);
    if (!release) return refuse(REMOTE_CONTROL_OPENING);
    let abandon = () => {};
    try {
      const result = await ports.opening.open({
        agent: 'claude',
        session,
        cwd: source.cwd ?? '',
        current: unchanged,
      });
      if ('refused' in result) return refuse(result.refused);
      const { binding } = result;
      opened = result.opened;
      abandon = () => {
        if (result.abandon()) opened = false;
      };
      const current = () => binding.current() && unchanged();
      if (!current()) {
        abandon();
        return refuse(REMOTE_CONTROL_TARGET_CHANGED);
      }
      if (ports.connected())
        return refuse('Remote Control was turned on while Arc opened the session. Arc changed nothing.');
      const { reply, asked } = await run(current);
      if (opened && (!asked || reply.state === 'off')) abandon();
      return withOpened(reply);
    } catch (error) {
      abandon();
      throw error;
    } finally {
      release();
      ports.flush();
    }
  } catch (error) {
    return refuse((error instanceof Error && error.message) || 'Arc could not change Remote Control.');
  }
}

type ReadClaudeWriters = (target: MessageTarget, limitMs: number, signal: AbortSignal) => Promise<ClaudeWriters>;

async function boundedClaudeWriterRead(
  read: ReadClaudeWriters,
  target: MessageTarget,
  limitMs: number,
): Promise<ClaudeWriters> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ClaudeWriters>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: 'unknown' });
      stop.abort();
    }, limitMs);
  });
  try {
    return await Promise.race([read(target, limitMs, stop.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Whether the list of Claude processes holds exactly the session's own child. A wrapper hides the child's process ID,
// so its session never passes.
export async function soleClaudeWriter(
  target: MessageTarget,
  pid: number | undefined,
  read: ReadClaudeWriters,
): Promise<boolean> {
  if (pid === undefined) return false;
  const writers = await boundedClaudeWriterRead(read, target, CLAUDE_WRITER_LIMIT_MS);
  return writers.kind === 'read' && writers.pids.length === 1 && writers.pids[0] === pid;
}

async function checkClaudeWriter(
  target: MessageTarget,
  pid: number | undefined,
  read: ReadClaudeWriters,
): Promise<void> {
  const deadline = performance.now() + CLAUDE_WRITER_LIMIT_MS;
  for (;;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error(CLAUDE_WRITERS_UNAVAILABLE);
    const writers = await boundedClaudeWriterRead(read, target, remaining);
    if (writers.kind === 'unknown' || performance.now() >= deadline) throw new Error(CLAUDE_WRITERS_UNAVAILABLE);
    if (pid !== undefined && writers.pids.includes(pid)) {
      if (writers.pids.some((writer) => writer !== pid)) throw new Error(CLAUDE_WRITER_HELD);
      if (writers.pids.length === 1) return;
      throw new Error(CLAUDE_WRITERS_UNAVAILABLE);
    }
    const wait = Math.min(100, deadline - performance.now());
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
  }
}

// Delivery-mode port. The host supplies the live writer, the activity lease, and the input write.
export interface GuardedDeliveryPort<C extends GuardedChild> {
  // The recorded child while it is still the live writer for its session, otherwise null.
  live(owner: GuardedOwner<C>): C | null;
  // Holds the child's activity lease for the work. Null means the child retired before the lease.
  withLease<T>(child: C, work: () => Promise<T>): Promise<T | null>;
  write(child: C, text: string): GuardedAttempt;
}

interface Observation {
  activation: string;
  worker: string;
  assignment: number;
  steering: number;
  source: string;
  turn: string;
  scope: string;
  // Tracked work on the worker: its child's turn ends plus accepted guarded deliveries.
  tracked: number;
  nonce: string;
}

interface WorkerRecord<C extends GuardedChild> {
  owner: GuardedOwner<C>;
  assignment: number;
  attempt: 'none' | 'unsettled' | 'blocked';
  delivered: number;
  conflict: boolean;
  consumed: Set<string>;
}

const digest = (value: string | null) =>
  value === null ? '' : createHash('sha256').update(value).digest('base64url').slice(0, 22);

export function guardedPromptRefusal(text: string): boolean {
  return !text.trim();
}

// What a slash send reads from its target.
export interface SlashSendTarget {
  agent: string;
  commands: readonly Pick<PromptEntry, 'name' | 'builtin'>[];
  skills: readonly string[];
}

function slashSendTarget(child: GuardedChild): SlashSendTarget {
  const { commands, skills } = child.state();
  return { agent: child.agent, commands, skills };
}

// The refusal for a prompt whose first word is a command this target does not publish, or null when it can go.
// `outcome` is the sentence that tells the caller's reader what happened to the text.
// Codex reads slash text as a prompt, so only Claude targets refuse. A Claude list that marks no built-in cannot
// tell a skill from a harness command, so nothing passes. Names compare exactly.
export function slashSendRefusal(text: string, target: SlashSendTarget, outcome: string): string | null {
  const word = text.trimStart().split(/\s/, 1)[0];
  if (!word.startsWith('/') || target.agent !== 'claude' || word.indexOf('/', 1) !== -1) return null;
  const name = word.slice(1);
  const classified = target.commands.some((entry) => entry.builtin === true);
  const published =
    classified &&
    (target.commands.some((entry) => entry.name === name && entry.builtin !== true) || target.skills.includes(name));
  return published
    ? null
    : `Arc cannot confirm that this session offers ${word} as a skill or custom command. ${outcome}`;
}

function sameRequester(a: RequesterIdentity, b: RequesterIdentity): boolean {
  return a.provider === b.provider && a.id === b.id;
}

// Ownership, assignment revisions, and retained attempts for guarded follow-ups in one activation.
// Every decision here is synchronous, so admission and the input write share one turn of the event loop.
export class GuardedSends<C extends GuardedChild = GuardedChild> {
  private readonly reservations = new Set<string>();
  private readonly secret = randomBytes(32);
  private readonly workers = new Map<string, WorkerRecord<C>>();
  private readonly blocked = new Set<string>();
  private readonly conflicts = new Set<string>();
  // A coordinator's steering revision. Reader input to a coordinator invalidates observations for its workers.
  private readonly steering = new Map<string, number>();
  facts: GuardedFactsPort | null = null;

  constructor(
    readonly activation: string,
    private readonly live: (owner: GuardedOwner<C>) => C | null,
  ) {}

  // Labels, parent links, and supplied IDs never create an association. Only a recorded start does.
  recordStart(owner: GuardedOwner<C>): boolean {
    if (owner.activation !== this.activation || !owner.worker || this.workers.has(owner.worker)) return false;
    this.workers.set(owner.worker, {
      owner,
      assignment: 0,
      attempt: 'none',
      delivered: 0,
      conflict: false,
      consumed: new Set(),
    });
    return true;
  }

  owner(sessionId: string): GuardedOwner<C> | null {
    return this.workers.get(sessionId)?.owner ?? null;
  }

  // A reservation covers admission through receipt, including targets with no worker association.
  reserve(sessionId: string): (() => void) | null {
    if (this.reservations.has(sessionId)) return null;
    this.reservations.add(sessionId);
    let held = true;
    return () => {
      if (held) {
        held = false;
        this.reservations.delete(sessionId);
      }
    };
  }

  reserved(sessionId: string): boolean {
    return this.reservations.has(sessionId);
  }

  // Reader intervention port for accepted input. The host calls it once it knows it accepted directing input,
  // before any provider operation. It is the only place that clears the block an unknown attempt left.
  intervene(sessionId: string): void {
    this.invalidate(sessionId);
    this.blocked.delete(sessionId);
    const worker = this.workers.get(sessionId);
    if (worker?.attempt === 'blocked') worker.attempt = 'none';
  }

  // Directing reader input to a worker advances its assignment, and input to a coordinator advances its steering.
  // Either change makes every earlier observation stale. It can run before the input is known to be accepted.
  invalidate(sessionId: string): void {
    const worker = this.workers.get(sessionId);
    if (worker) worker.assignment += 1;
    for (const one of this.workers.values())
      if (one.owner.requester.id === sessionId) {
        this.steering.set(sessionId, (this.steering.get(sessionId) ?? 0) + 1);
        break;
      }
  }

  // An observed writer-lock failure refuses every later guarded send to that worker in this activation.
  noteWriterConflict(sessionId: string): void {
    this.conflicts.add(sessionId);
    const worker = this.workers.get(sessionId);
    if (worker) worker.conflict = true;
  }

  // Whether Arc wrote input to the session's agent in this activation without a confirmed outcome. Accepted reader
  // input clears this, so false does not prove that Arc confirmed every write.
  unconfirmed(sessionId: string): boolean {
    return this.blocked.has(sessionId);
  }

  messageRefusal(sessionId: string): string | null {
    if (this.unconfirmed(sessionId)) return GUARDED_SEND_REASONS.blocked;
    if (this.conflicts.has(sessionId)) return GUARDED_SEND_REASONS.ownership;
    if (this.workers.get(sessionId)?.attempt === 'unsettled') return GUARDED_SEND_REASONS.unsettled;
    return null;
  }

  // Signs the read facts for the owning requester. Any other requester receives no observation.
  observe(sessionId: string, requester: RequesterIdentity | null, facts: GuardedObservationFacts): string | null {
    const worker = this.workers.get(sessionId);
    if (!worker || !requester || !sameRequester(worker.owner.requester, requester)) return null;
    const child = this.live(worker.owner);
    const state = child?.state();
    if (child !== worker.owner.child || !state || state.exited || state.sessionId !== sessionId) return null;
    if (facts.scope === null || facts.sourceRevision === null) return null;
    const observation: Observation = {
      activation: this.activation,
      worker: sessionId,
      assignment: worker.assignment,
      steering: this.steering.get(worker.owner.requester.id) ?? 0,
      source: facts.sourceRevision,
      turn: digest(facts.latestTurn),
      scope: digest(facts.scope),
      tracked: this.tracked(worker),
      nonce: randomBytes(12).toString('base64url'),
    };
    const body = Buffer.from(JSON.stringify(observation)).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  private tracked(worker: WorkerRecord<C>): number {
    return worker.delivered + worker.owner.child.guardedTurnEnds();
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }

  private read(text: string): Observation | null {
    const [body, signature] = text.split('.');
    if (!body || !signature) return null;
    const expected = Buffer.from(this.sign(body));
    const supplied = Buffer.from(signature);
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
    try {
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Observation;
    } catch {
      return null;
    }
  }

  // Checks that need no live facts. The host runs them before it takes the activity lease.
  precheck(request: GuardedSendRequest): string | null {
    if (guardedPromptRefusal(request.prompt)) return GUARDED_SEND_REASONS.prompt;
    if (!request.requester) return GUARDED_SEND_REASONS.requester;
    const worker = this.workers.get(request.sessionId);
    if (request.activation !== this.activation || !worker || !sameRequester(worker.owner.requester, request.requester))
      return GUARDED_SEND_REASONS.unrelated;
    if (worker.conflict) return GUARDED_SEND_REASONS.ownership;
    const observation = this.read(request.observation);
    if (
      !observation ||
      observation.activation !== this.activation ||
      observation.worker !== request.sessionId ||
      worker.consumed.has(observation.nonce) ||
      observation.assignment !== worker.assignment ||
      observation.steering !== (this.steering.get(worker.owner.requester.id) ?? 0)
    )
      return GUARDED_SEND_REASONS.stale;
    const blocked = this.messageRefusal(request.sessionId);
    if (blocked) return blocked;
    if (worker.attempt === 'unsettled') return GUARDED_SEND_REASONS.unsettled;
    if (worker.attempt === 'blocked') return GUARDED_SEND_REASONS.blocked;
    return null;
  }

  // The final admission check. On success it marks the attempt unsettled, so the caller writes the input
  // before it yields. The observation stays unconsumed until the input write.
  admit(request: GuardedSendRequest, child: C | null, facts: GuardedTargetFacts | null): string | null {
    const early = this.precheck(request);
    if (early) return early;
    const worker = this.workers.get(request.sessionId)!;
    const state = child?.state();
    if (!child || child !== worker.owner.child || !state || state.exited || state.sessionId !== request.sessionId)
      return GUARDED_SEND_REASONS.ownership;
    const slash = slashSendRefusal(request.prompt, slashSendTarget(child), 'No prompt was sent.');
    if (slash) return slash;
    if (facts?.writerConflict) {
      worker.conflict = true;
      return GUARDED_SEND_REASONS.ownership;
    }
    if (!facts || !facts.current || facts.archived) return GUARDED_SEND_REASONS.unavailable;
    const observation = this.read(request.observation)!;
    // Exact revision equality. Unlike ordinary source admission, any growth since the read refuses.
    if (facts.sourceRevision === null || facts.scope === null) return GUARDED_SEND_REASONS.unavailable;
    if (observation.scope !== digest(facts.scope)) return GUARDED_SEND_REASONS.changed;
    const moved = facts.sourceRevision !== observation.source || observation.turn !== digest(facts.latestTurn);
    // Growth after a turn end or an accepted delivery that Arc tracked makes the observation stale.
    if (moved && observation.tracked !== this.tracked(worker)) return GUARDED_SEND_REASONS.stale;
    const idle = child.guardedIdle();
    const busy =
      idle !== 'unavailable' &&
      (idle === 'busy' ||
        facts.queued > 0 ||
        facts.pendingSubmissions > 0 ||
        facts.pendingControls > 0 ||
        state.backgroundAgents === true ||
        facts.background === true);
    // Any known busy state reports busy ahead of the changed reason.
    if (moved && !busy) return GUARDED_SEND_REASONS.changed;
    if (idle === 'unavailable') return GUARDED_SEND_REASONS.ownership;
    if (busy) return GUARDED_SEND_REASONS.busy;
    if (idle !== null || facts.background !== false) return GUARDED_SEND_REASONS.unavailable;
    worker.attempt = 'unsettled';
    return null;
  }

  // The host consumes the observation when it attempts input. A refusal before the write leaves it usable.
  attempted(request: GuardedSendRequest): void {
    const observation = this.read(request.observation);
    if (observation) this.workers.get(request.sessionId)?.consumed.add(observation.nonce);
  }

  // Host-owned settlement. An unknown outcome blocks guarded sends to the worker until reader input.
  // A shared turn also invalidates the assignment, because the input joined work Arc did not admit.
  settle(sessionId: string, receipt: GuardedReceipt): void {
    if (receipt.outcome === 'unknown') this.blocked.add(sessionId);
    const worker = this.workers.get(sessionId);
    if (!worker) return;
    worker.attempt = receipt.outcome === 'unknown' ? 'blocked' : 'none';
    if (receipt.outcome === 'accepted') worker.delivered += 1;
    if (receipt.sharedTurn) worker.assignment += 1;
  }
}

export function payloadSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// Runs one guarded send. It never reopens, resumes, or forks a session, and it never resends.
export async function runGuardedSend<C extends GuardedChild>(
  policy: GuardedSends<C>,
  request: GuardedSendRequest,
  port: GuardedDeliveryPort<C>,
): Promise<GuardedSendResult> {
  const result = (status: GuardedSendResult['status'], reason: string, nativeTurnId: string | null = null) => ({
    version: 1 as const,
    status,
    requestId: request.requestId,
    payloadSha256: payloadSha256(request.prompt),
    nativeTurnId,
    reason,
  });
  const early = policy.precheck(request);
  if (early) return result('refused', early);
  const release = policy.reserve(request.sessionId);
  if (!release) return result('refused', GUARDED_SEND_REASONS.unsettled);
  try {
    const owner = policy.owner(request.sessionId)!;
    const child = port.live(owner);
    if (!child || child !== owner.child) return result('refused', GUARDED_SEND_REASONS.ownership);
    const held: { attempt: GuardedAttempt | null; refusal: string | null } = { attempt: null, refusal: null };
    try {
      // The lease covers only the final admission and the input write.
      const leased = await port.withLease(child, async () => {
        held.refusal = policy.admit(request, port.live(owner), policy.facts?.(request.sessionId) ?? null);
        if (held.refusal) return true;
        held.attempt = port.write(child, request.prompt);
        void held.attempt.written.then(() => policy.attempted(request));
        await Promise.race([held.attempt.written, held.attempt.receipt]);
        return true;
      });
      if (leased === null && !held.attempt) held.refusal = GUARDED_SEND_REASONS.ownership;
    } catch (error) {
      if (held.attempt)
        held.attempt.settle({ outcome: 'unknown', nativeTurnId: null, reason: (error as Error).message });
      else held.refusal ??= GUARDED_SEND_REASONS.unavailable;
    }
    if (held.refusal || !held.attempt) return result('refused', held.refusal ?? GUARDED_SEND_REASONS.unavailable);
    const receipt = await held.attempt.receipt;
    policy.settle(request.sessionId, receipt);
    if (receipt.outcome === 'accepted') return result('accepted', GUARDED_SEND_REASONS.accepted, receipt.nativeTurnId);
    const reason = sentence(receipt.reason);
    if (receipt.outcome === 'refused')
      return result('refused', NOT_SENT.test(reason) ? reason : `${reason} No prompt was sent.`.trim());
    return result('unknown', `${reason} ${GUARDED_SEND_REASONS.unknown}`.trim(), receipt.nativeTurnId);
  } finally {
    release();
  }
}

const NOT_SENT = /\b(?:prompt was not sent|No prompt was sent)\b/i;

// Receipt reasons can carry provider error text, which starts lowercase and has no final stop.
export function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const capital = trimmed[0].toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

// A guarded result for a request that never reached the policy, such as a send to a window without a handler.
export function guardedRefusal(requestId: string, prompt: string, reason: string): GuardedSendResult {
  return { version: 1, status: 'refused', requestId, payloadSha256: payloadSha256(prompt), nativeTurnId: null, reason };
}

// The attribution fields a channel request carries. The requester names a provider only when the CLI sent one.
export interface AttributedRequest {
  id: string;
  requester: string | null;
  requesterProvider?: RequesterProvider;
  params: SessionWriteParams;
}

export function requesterOf(request: Omit<AttributedRequest, 'id' | 'params'>): RequesterIdentity | null {
  return request.requester && request.requesterProvider
    ? { provider: request.requesterProvider, id: request.requester }
    : null;
}

// Start context port. A start without the requester's provider carries no requester, so it records no ownership.
export function guardedStartContext(request: AttributedRequest): GuardedStartContext {
  return { requestId: request.id, requester: requesterOf(request) };
}

// Records ownership only when the fresh child started for this request is the child that took its first prompt.
export function recordGuardedStart<C extends GuardedChild>(
  policy: GuardedSends<C>,
  start: GuardedStartContext | undefined,
  fresh: C,
  prompted: C | null,
): boolean {
  const worker = fresh.state().sessionId;
  if (!start?.requester || !worker || prompted !== fresh) return false;
  return policy.recordStart({ requester: start.requester, activation: policy.activation, worker, child: fresh });
}

// The panel host ports, bound to the one policy instance of an activation. `extension.ts` assigns them
// to the panel host beside its other callbacks.
export interface GuardedPanelPorts {
  // Read facts port. Signs the facts of a current session read for the requester that started the session.
  guardedObservation(request: AttributedRequest, facts: GuardedObservationFacts): string | null;
  // Read facts port. Installs the target facts the policy reads at admission.
  installGuardedFacts(port: GuardedFactsPort | null): void;
  // Reader intervention port. The panel host calls it when directing input arrives, before it knows whether it
  // accepts the input. It makes earlier observations stale and keeps the unknown-delivery block.
  onReaderInput(sessionId: string): void;
  // Reader intervention port. The panel host calls it once it accepted directing input. It also clears the block.
  onReaderDirected(sessionId: string): void;
  // Reports the unknown-delivery block, so the panel host can hold a compaction that would race that delivery.
  unconfirmedDelivery(sessionId: string): boolean;
}

export function guardedPanelPorts<C extends GuardedChild>(policy: GuardedSends<C>): GuardedPanelPorts {
  return {
    guardedObservation: (request, facts) => policy.observe(request.params.sessionId ?? '', requesterOf(request), facts),
    installGuardedFacts: (port) => {
      policy.facts = port;
    },
    onReaderInput: (sessionId) => policy.invalidate(sessionId),
    onReaderDirected: (sessionId) => policy.intervene(sessionId),
    unconfirmedDelivery: (sessionId) => policy.unconfirmed(sessionId),
  };
}

// Adds work outside the panel to its target facts. A deferred self-compaction that waits for the session counts as a
// pending control, so a follow-up never runs on the context the session asked to shrink.
export function guardedFactsWithCompaction(
  panelFacts: GuardedFactsPort,
  compactionWaiting: (sessionId: string) => boolean,
): GuardedFactsPort {
  return (sessionId) => {
    const facts = panelFacts(sessionId);
    return facts && compactionWaiting(sessionId) ? { ...facts, pendingControls: facts.pendingControls + 1 } : facts;
  };
}

type ReaderCallback = ((...args: any[]) => unknown) | null;

// The panel host callbacks that carry directing reader input, each with the argument that holds its session.
// A guarded delivery through `onSendPrompt` carries a sixth argument and is not reader input.
export const READER_DIRECTING_CALLBACKS = {
  onSendPrompt: (args: unknown[]) => (args[5] === undefined ? args[1] : null),
  onCompact: (args: unknown[]) => args[1],
  onClear: (args: unknown[]) => args[1],
  onStopTurn: (args: unknown[]) => args[1],
  onAnswerAsk: (args: unknown[]) => args[0],
} as const;

// Wraps each assigned directing callback so earlier observations become stale before the callback runs, even when
// the callback then rejects the input. It never clears the unknown-delivery block. Only `onReaderDirected` does.
export function interveneOnReaderInput(
  panel: { -readonly [K in keyof typeof READER_DIRECTING_CALLBACKS]: ReaderCallback },
  policy: { invalidate(sessionId: string): void },
): void {
  for (const name of Object.keys(READER_DIRECTING_CALLBACKS) as (keyof typeof READER_DIRECTING_CALLBACKS)[]) {
    const callback = panel[name];
    if (!callback) continue;
    const session = READER_DIRECTING_CALLBACKS[name];
    panel[name] = (...args: unknown[]) => {
      const id = session(args);
      if (typeof id === 'string') policy.invalidate(id);
      return callback(...args);
    };
  }
}

// The live child as the delivery port reads it. `AgentSession` implements it.
export interface GuardedWriter extends GuardedChild {
  guardedQuestion?(id: string): QuestionReply | null;
  guardedLiveReason?(): string | null;
  guardedLive?(
    text: string,
    clientUuid: string,
    onSubmitted?: (turnId: number) => void,
    beforeWrite?: () => void,
  ): GuardedAttempt;
  guardedPrompt(
    text: string,
    clientUuid: string,
    onSubmitted?: (turnId: number) => void,
    beforeWrite?: () => void,
  ): GuardedAttempt;
}

export function agentMessageBinding<C extends GuardedWriter & { readyForFirstInput(): boolean; untouched(): boolean }>(
  policy: GuardedSends<C>,
  child: C,
  host: {
    find(agent: C['agent'], sessionId: string): C | null;
    withActivity<T>(key: string, work: (live: C) => Promise<T>): Promise<T | null>;
    guardedQuestion(child: C, id: string): QuestionReply | null;
    guardedAnswer(
      child: C,
      id: string,
      text: string,
      clientUuid: string,
      onSubmitted?: (turnId: number) => void,
      beforeWrite?: () => void,
    ): GuardedAttempt;
  },
  writerFailure: (error: unknown) => boolean,
  clientUuid: () => string,
  submitted?: (child: C, turnId: number) => void,
): ReservingBinding {
  const session = child.state().sessionId ?? '';
  const current = () =>
    !!session &&
    host.find(child.agent, session) === child &&
    !child.state().exited &&
    child.state().sessionId === session;
  const refusal = () => {
    if (writerFailure(child.state().lastError)) policy.noteWriterConflict(session);
    return policy.messageRefusal(session);
  };
  return {
    agent: child.agent,
    sessionId: session,
    current,
    idle: () => child.guardedIdle(),
    opening: () => current() && child.state().ready === false,
    firstInput: () => child.readyForFirstInput(),
    deliverFirst: (text, beforeWrite) => deliver(text, beforeWrite, 'first'),
    question: (id) => host.guardedQuestion(child, id),
    questionIdle: (id) => child.guardedIdle(id),
    deliverAnswer: (id, text, beforeWrite) => deliver(text, beforeWrite, 'idle', id),
    refusal,
    sendTarget: () => slashSendTarget(child),
    invalidate: () => policy.invalidate(session),
    reserve: () => policy.reserve(session),
    liveReason: () => (child.guardedLiveReason ? child.guardedLiveReason() : 'This agent cannot receive live input.'),
    pendingControl: (queueDrain = 0) => (policy.facts?.(session)?.pendingControls ?? 0) > queueDrain,
    deliverLive: (text, beforeWrite) => deliver(text, beforeWrite, 'live'),
    deliver: (text, beforeWrite) => deliver(text, beforeWrite, 'idle'),
  };
  async function deliver(
    text: string,
    beforeWrite: () => void,
    mode: 'idle' | 'first' | 'live',
    questionId?: string,
  ): Promise<GuardedReceipt> {
    const eligible = () =>
      mode === 'first'
        ? child.readyForFirstInput()
        : mode === 'live'
          ? child.guardedLiveReason?.() === null
          : child.guardedIdle(questionId) === null;
    const question = questionId ? host.guardedQuestion(child, questionId) : null;
    const ends = child.guardedTurnEnds();
    let receipt: GuardedReceipt;
    let attempt: GuardedAttempt | null = null;
    try {
      receipt = (await host.withActivity(child.key, async (live) => {
        if (live !== child || !current() || refusal() || !eligible() || (questionId && !question))
          return {
            outcome: 'refused' as const,
            nativeTurnId: null,
            reason: 'The original agent cannot receive this message.',
          };
        beforeWrite();
        const write = questionId
          ? (text: string, uuid: string, submitted?: (turn: number) => void, before?: () => void) =>
              host.guardedAnswer(child, questionId, text, uuid, submitted, before)
          : mode === 'live'
            ? child.guardedLive!.bind(child)
            : child.guardedPrompt.bind(child);
        attempt = write(
          text,
          clientUuid(),
          (turnId) => submitted?.(child, turnId),
          () => {
            const blocked = refusal();
            if (!current() || blocked)
              throw new Error(
                mode === 'first' && blocked ? blocked : 'The original agent no longer owns this message.',
              );
            if (mode === 'first' && !child.untouched())
              throw new Error('The session received other input before this message was sent.');
            if (
              questionId &&
              (child.guardedTurnEnds() !== ends ||
                JSON.stringify(child.guardedQuestion?.(questionId)) !== JSON.stringify(question))
            )
              throw new Error('The pending question changed before the answer was sent.');
            beforeWrite();
          },
        );
        return attempt.receipt;
      })) ?? { outcome: 'refused', nativeTurnId: null, reason: 'The original agent is no longer available.' };
    } catch (error) {
      receipt = {
        outcome: (attempt as GuardedAttempt | null)?.inputWritten ? 'unknown' : 'refused',
        nativeTurnId: null,
        reason: error instanceof Error ? error.message : 'Message delivery is unknown.',
      };
    }
    if (receipt.outcome !== 'accepted' && writerFailure(receipt.reason)) policy.noteWriterConflict(session);
    if (receipt.outcome === 'refused' && !(attempt as GuardedAttempt | null)?.inputWritten)
      receipt = { ...receipt, unwritten: true };
    policy.settle(session, receipt);
    return receipt;
  }
}

// Delivers one prompt through a bound child under the target's reservation, with the caller's check at admission and
// again at the input write. Null means another delivery holds the reservation, so nothing was written.
// A keepalive tick uses it with the same check as an agent message.
export async function deliverReserved(
  binding: Pick<ReservingBinding, 'reserve' | 'deliver'>,
  text: string,
  check: () => string | null,
): Promise<GuardedReceipt | null> {
  const release = binding.reserve();
  if (!release) return null;
  try {
    const before = check();
    if (before) return { outcome: 'refused', nativeTurnId: null, reason: before, unwritten: true };
    return await binding.deliver(text, () => {
      const reason = check();
      if (reason) throw new Error(reason);
    });
  } finally {
    release();
  }
}

export type LiveChild<C> = { live: 'one'; child: C } | { live: 'none' } | { live: 'both' };

// Without current source facts the session has no eligible child.
// Otherwise the result distinguishes zero, one, or two providers with a live child.
export function soleLiveChild<C>(
  sessionId: string,
  current: boolean,
  find: (agent: 'claude' | 'codex', sessionId: string) => C | null,
): LiveChild<C> {
  if (!current) return { live: 'none' };
  const claude = find('claude', sessionId);
  const codex = find('codex', sessionId);
  if (claude && codex) return { live: 'both' };
  const child = claude ?? codex;
  return child === null ? { live: 'none' } : { live: 'one', child };
}

// Delivery-mode port over the host's retained children. It never opens a child.
export function guardedDeliveryPort<C extends GuardedWriter>(
  policy: GuardedSends<C>,
  host: {
    find(agent: C['agent'], sessionId: string): C | null;
    withActivity<T>(key: string, work: (live: C) => Promise<T>): Promise<T | null>;
  },
  writerFailure: (error: unknown) => boolean,
  clientUuid: () => string,
  // Registers the submission the way ordinary delivery does, so work the guarded turn requests can bind to it.
  submitted?: (child: C, turnId: number) => void,
): GuardedDeliveryPort<C> {
  return {
    live: (owner) => {
      const live = host.find(owner.child.agent, owner.worker);
      if (live === owner.child && writerFailure(live.state().lastError)) policy.noteWriterConflict(owner.worker);
      return live === owner.child ? live : null;
    },
    withLease: (child, work) =>
      host.withActivity(child.key, (live) => (live === child ? work() : Promise.resolve(null))),
    write: (child, text) => {
      const sessionId = child.state().sessionId;
      const owner = sessionId ? policy.owner(sessionId) : null;
      const attempt = child.guardedPrompt(text, clientUuid(), (turnId) => submitted?.(child, turnId));
      // The receipt retains this attempt's diagnostic before reader input clears the child's error.
      // Its child can retire before settlement, so classification never looks up the current live child.
      void attempt.receipt.then((receipt) => {
        if (owner?.child === child && receipt.outcome !== 'accepted' && writerFailure(receipt.reason))
          policy.noteWriterConflict(owner.worker);
      });
      return attempt;
    },
  };
}

// The guarded mode of `onSendPrompt` takes the request without its text, which travels as the prompt.
export type GuardedDelivery = Omit<GuardedSendRequest, 'prompt'>;

export type GuardedPromptSender = (
  agent: string,
  sessionId: string,
  cwd: string | null,
  prompt: { text: string; assets: [] },
  onSubmitted: undefined,
  guarded: GuardedDelivery,
) => Promise<{ guarded?: GuardedSendResult }>;

// The channel's guarded handler. It delivers through the guarded mode of `onSendPrompt`, the one delivery path.
export async function guardedChannelSend<C extends GuardedWriter>(
  policy: GuardedSends<C>,
  request: AttributedRequest,
  send: GuardedPromptSender,
): Promise<GuardedSendResult> {
  const sessionId = request.params.sessionId ?? '';
  const prompt = request.params.prompt ?? '';
  const delivered = await send(
    policy.owner(sessionId)?.child.agent ?? '',
    sessionId,
    null,
    { text: prompt, assets: [] },
    undefined,
    {
      requestId: request.id,
      activation: policy.activation,
      sessionId,
      observation: request.params.observation ?? '',
      requester: requesterOf(request),
    },
  );
  return delivered.guarded ?? guardedRefusal(request.id, prompt, GUARDED_SEND_REASONS.unavailable);
}
