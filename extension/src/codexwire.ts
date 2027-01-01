import { randomBytes, randomUUID } from 'node:crypto';
import { readTailLines } from './apierrorresume';
import { canonicalServiceTier, isServiceTier, type RequestedServiceTier, type ServiceTier } from './launchpolicy';
import {
  fastModelChoice,
  unavailableDefaults,
  type AppliedDefaults,
  type ServiceTierEvidence,
} from './view/model-picks';
import { contextNumber, type CodexAutoCompact } from './domain/context-detail';
import type { ListedModel } from './domain/model-catalog';
import { SessionNameUncertain } from './sessionrename';
import { promptToken } from './domain/composer-editing';
import { compareVersion, parseVersion } from './domain/version';
import { canonicalToolPath } from './toolownership';
import { CODEX_COMMANDS } from './domain/codex-commands';
import { usageAccountKey, usageIdentityHash } from './usageaccount';
import {
  codexSkillConfigurationRefusal,
  codexSkillListing,
  reportWithheld,
  type SessionComponentsWithheld,
  type SessionSkillRelease,
} from './sessionskills';
// Adapts Codex app-server messages to the shared agent wire events.
// JSON-RPC messages travel over stdio as one object per line without the jsonrpc field.
// Responses have id only, notifications have method only, and server requests have both.
// Approval requests need an answer, so routing them as notifications stalls the turn.

import {
  Ask,
  AskAnswer,
  AskQuestionAnswer,
  Question,
  QuestionAsk,
  QuestionOption,
  RateLimit,
  TurnOutcome,
  UsageReading,
  WireActivity,
  WireEvent,
  PromptEntry,
  EffortChoice,
  McpServer,
  ModelChoice,
  ModelList,
  Json,
  obj,
  str,
  num,
  arr,
  AgentPromptInput,
  CodexEffectiveMode,
  GuardedAttempt,
  normalizeAgentPrompt,
  PromptUnconfirmed,
  CompactionFailed,
  type CompactionOutcome,
  type ReaderCompaction,
  type FirstTurn,
  type RemoteControlPairing,
  type RemoteControlResult,
  type RemoteControlState,
} from './agentwire';
import {
  QuestionReply,
  asyncQuestionId,
  asyncQuestionItem,
  buildQuestionReply,
  parseQuestionReply,
} from './codexreply';
import { readerCompactionTraceId } from './codexcompactiontrace';

// Controls when Codex requests approval.
// untrusted requests approval for most actions. on-request lets the model request it. never disables requests.
// The panel offers these named policies and supplies their labels.
// The granular object policy has no panel control.
export type ApprovalPolicy = 'untrusted' | 'on-request' | 'never';

// Selects the recipient of approval requests.
// auto_review assesses eligible requests and forwards requests requiring reader approval.
// The user default requires an explicit auto_review override for automatic review.
export type ApprovalsReviewer = 'user' | 'auto_review';

// Limits server access independently of its approval policy.
// The panel sends both fields together to apply the reader's selected permissions.
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

// thread/start takes the sandbox mode name. turn/start takes a sandboxPolicy object with a camelCase type.
// The map requires a policy type for every SandboxMode.
// Network-access flags and writable roots are omitted, so the server applies their defaults.
const SANDBOX_POLICY_TYPES: Record<SandboxMode, string> = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  'danger-full-access': 'dangerFullAccess',
};

export function sandboxPolicy(mode: SandboxMode): Json {
  return { type: SANDBOX_POLICY_TYPES[mode] };
}

export interface CodexSpawnOptions {
  serviceTier?: RequestedServiceTier;
  ephemeral?: boolean;
  cwd: string;
  model?: string;
  // Reasoning effort advertised by model/list. turn/start applies it because thread/start has no effort field.
  effort?: string;
  approvalPolicy?: ApprovalPolicy;
  approvalsReviewer?: ApprovalsReviewer;
  sandbox?: SandboxMode;
}

// Every Codex app-server starts with Remote Control off, whatever preference Codex saved. A later request can turn it on.
export const CODEX_REMOTE_CONTROL_OFF = { CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: '1' };

// Arguments for the app-server subcommand.
export function appServerArgs(): string[] {
  return ['app-server'];
}

// What a client tells the server about itself. The name is echoed back inside the user
// agent the server reports, so it is what identifies this panel in OpenAI's logs.
export interface ClientInfo {
  name: string;
  title: string;
  version: string;
}

interface CodexUsageAccount {
  supported: boolean;
  key: string | null;
  workspace: string | null;
}

export interface CodexWireOptions {
  sessionSkills?: {
    release: SessionSkillRelease;
    refresh(): boolean;
    withheld?(record: SessionComponentsWithheld): void;
  };
  send(line: string): void;
  emit(event: WireEvent): void;
  clientInfo: ClientInfo;
  cwd: string;
  // Request response deadline.
  deadlineMs?: number;
}

// A server error alone does not establish whether the request took effect.
class RequestRefused extends Error {
  constructor(
    message: string,
    readonly code?: unknown,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

// The server did not answer a request before the deadline. The request can still have
// taken effect.
class NoAnswer extends Error {}

// Routes async answers to the thread that asked and to its running turn.
// turnId becomes null when the turn ends. ask retains unanswered questions.
interface AsyncAsk {
  threadId: string | null;
  turnId: string | null;
  ask: QuestionAsk;
}

interface Waiting {
  strictResult?: boolean;
  resolve(value: Json): void;
  reject(error: Error): void;
  // Cleared wherever the entry leaves the map, so a settled request leaves no timer behind.
  timer: ReturnType<typeof setTimeout> | null;
}

interface ActiveTurn {
  threadId: string;
  id: string | null;
  start: Promise<string>;
  // A very short turn can finish while the response that accepted it is queued for its
  // promise continuation. Keep the outcomes until the response identifies which turn began.
  endingsBeforeStart: Map<string, { outcome: TurnOutcome; emitted: boolean }>;
}

// Bounds the unanswered compactions whose late turns a wire still reports. At a full bound, a reader's
// compaction drops an unbound reader receipt and is still written. Lost identity withholds attribution
// until the thread changes. Deferred and already-bound receipts stay retained.
const UNANSWERED_COMPACTIONS = 8;
const COMPACTION_TRACE_BYTES = 64 * 1024;
const COMPACTION_TRACE_RETRIES = [25, 100, 400];

interface PendingCompaction {
  requestId: number | null;
  // Numbers each compaction request. Native compaction evidence carries it as its generation.
  generation: number;
  threadId: string;
  turnId: string | null;
  started: Promise<string>;
  resolveStarted(turnId: string): void;
  rejectStarted(error: Error): void;
  finished: Promise<CompactionOutcome>;
  resolveFinished(outcome: CompactionOutcome): void;
  rejectFinished(error: Error): void;
  reader?: ReaderCompaction;
  traceId?: string;
  traceRetry?: ReturnType<typeof setTimeout>;
  traceReads?: number;
  startRefused?: true;
  replacementInstalled: boolean;
  interrupt?: Promise<boolean>;
  cancelDeadline?: ReturnType<typeof setTimeout>;
}

interface McpStartup {
  status: string;
  error: string;
}

// Bounds request waits so an unanswered read cannot block later reads or retain an idle child indefinitely.
// Turn event streams continue independently of request deadlines.
export const CODEX_DEADLINE_MS = 60_000;
// Codex starts the removal of Arc's skill root only after an abandoned skill listing ends.
const CODEX_SKILL_WITHDRAWAL_DEADLINE_MS = 20_000;
// Bounds the skill listings of one catalog run in a child that continues without Arc's session skill.
const CODEX_SKIPPED_LISTING_DEADLINE_MS = 15_000;
// The end of that shared budget, set by the first plain listing of the run.
interface SkippedListingBudget {
  deadline?: number;
}

// Approval verdicts accepted by Codex.
// The panel sends accept or decline. acceptForSession grants approval for the session. cancel requests a turn stop.
export type Decision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

// Answerable server requests use distinct reply shapes.
// Command and file approvals take a decision. User-input requests take an answer map.
// Other requests receive a method-not-found error.
// item/permissions/requestApproval requires a permission profile and scope.
// mcpServer/elicitation/request requires an input surface the panel does not provide.
const COMMAND_APPROVAL = 'item/commandExecution/requestApproval';
const FILE_APPROVAL = 'item/fileChange/requestApproval';
const USER_INPUT = 'item/tool/requestUserInput';
const ANSWERABLE = new Set([COMMAND_APPROVAL, FILE_APPROVAL, USER_INPUT]);

// Bounds the read of another thread's parent, because that thread's approval requests wait for it.
const THREAD_READ_DEADLINE_MS = 10_000;

// Bounds the whole thread check of one launch token request. The CLI waits 20 seconds for an unread reply.
const THREAD_ADMISSION_DEADLINE_MS = 4_000;

// Bounds the wait for a connection after an enable. Codex retries a failed connection by itself in that time.
const REMOTE_CONNECT_DEADLINE_MS = 20_000;

// Bounds the answer to a disable, and the whole pairing check.
const REMOTE_ANSWER_DEADLINE_MS = 15_000;

// Keeps an unanswered disable registered until the child closes, so that its late answer still settles the state.
// It is the longest delay that a timer accepts.
const REMOTE_LATE_ANSWER_MS = 2_147_483_647;

// Every enable and disable is ephemeral. Without it Codex saves the setting for every later Arc child, and the
// background service saves it for its own later starts.
export const REMOTE_EPHEMERAL = { ephemeral: true };

// One server request that waits for the reader. Two requests can name the same item, so the request id is its identity.
interface OpenRequest {
  requestId: number;
  method: string;
  params: Json;
  itemId: string;
  ask: Ask;
  // Codex did not say whether the request's thread belongs to this session.
  unconfirmed: boolean;
  // The turn that made the request has ended.
  turnEnded?: boolean;
}

// A server message that can belong to a thread other than this session's.
interface ThreadMessage {
  requestId: number | null;
  method: string;
  params: Json;
}

// How a thread relates to this session. `unreadable` covers a failed or unanswered read of one of its parents.
type ThreadStanding = 'own' | 'subagent' | 'other' | 'unreadable' | { unread: string };

function itemText(item: Json): string {
  const direct = str(item.text);
  if (direct) {
    return direct;
  }
  return arr(item.content)
    .map((entry) => str(obj(entry)?.text) ?? '')
    .filter(Boolean)
    .join('\n');
}

function reasoningSummary(item: Json): string {
  const direct = str(item.summaryText) ?? str(item.summary_text) ?? str(item.summary);
  if (direct) {
    return direct;
  }
  const value = item.summary ?? item.summary_text;
  return arr(value)
    .map((entry) => (typeof entry === 'string' ? entry : (str(obj(entry)?.text) ?? '')))
    .filter(Boolean)
    .join('\n');
}

function completedStatus(item: Json): WireActivity['status'] {
  const status = (str(item.status) ?? '').toLowerCase();
  if (status === 'failed' || status === 'error') {
    return 'failed';
  }
  if (status === 'interrupted' || status === 'aborted' || status === 'cancelled' || status === 'canceled') {
    return 'interrupted';
  }
  const exit = num(item.exitCode) ?? num(item.exit_code);
  return exit !== null && exit !== 0 ? 'failed' : 'done';
}

function collaborationHeadline(tool: string, running: boolean): string {
  switch (tool) {
    case 'wait':
      return running ? 'Waiting for subagents' : 'Waited for subagents';
    case 'spawn_agent':
      return running ? 'Starting a subagent' : 'Started a subagent';
    case 'send_message':
      return running ? 'Messaging a subagent' : 'Messaged a subagent';
    default:
      return running ? 'Coordinating subagents' : 'Coordinated subagents';
  }
}

function fileChangePaths(item: Json | null): string[] {
  if (!item) {
    return [];
  }
  const paths: string[] = [];
  const direct = str(item.path) ?? str(item.filePath);
  if (direct) {
    paths.push(direct);
  }
  if (Array.isArray(item.changes)) {
    for (const change of item.changes) {
      const path = str(obj(change)?.path);
      if (path) {
        paths.push(path);
      }
    }
  } else {
    const changes = obj(item.changes);
    if (changes) {
      paths.push(...Object.keys(changes));
    }
  }
  return [...new Set(paths)];
}

function codexItemActivity(item: Json, status: WireActivity['status']): WireActivity | null {
  const sourceId = str(item.id);
  const type = str(item.type);
  if (!sourceId || !type) {
    return null;
  }
  const running = status === 'running';
  if (type === 'commandExecution') {
    return {
      sourceId,
      kind: 'tool',
      name: 'Shell',
      headline: running ? 'Running' : 'Ran',
      detail: str(item.command) ?? '',
      status,
    };
  }
  if (type === 'fileChange') {
    return {
      sourceId,
      kind: 'tool',
      name: 'Edit',
      headline: running ? 'Editing' : 'Edited',
      detail: fileChangePaths(item).join('\n'),
      status,
    };
  }
  if (type === 'plan' || type === 'planUpdate') {
    return {
      sourceId,
      kind: 'plan',
      name: 'Plan',
      headline: running ? 'Updating plan' : 'Updated plan',
      detail: str(item.text) ?? str(item.plan) ?? str(item.explanation) ?? '',
      status,
    };
  }
  if (type === 'collabAgentToolCall') {
    const tool = str(item.tool) ?? '';
    const receivers = arr(item.receiverThreadIds ?? item.receiver_thread_ids)
      .map((entry) => str(entry) ?? '')
      .filter(Boolean)
      .join(', ');
    return {
      sourceId,
      kind: 'collaboration',
      name: tool || 'Collaboration',
      headline: collaborationHeadline(tool, running),
      detail: receivers,
      status,
    };
  }
  return null;
}

// Builds one envelope entry per answered async question.
// Picked labels and written input form the answer. No answers produce an empty string.
function asyncReply(questions: { id: string; question: string }[], answers: Record<string, AskQuestionAnswer>): string {
  const replies: QuestionReply[] = [];
  for (const { id: questionItemId, question } of questions) {
    const given = answers[questionItemId];
    const answer = given ? [...given.labels, given.written].filter(Boolean).join(', ') : '';
    if (answer) {
      replies.push({ questionItemId, question, answer });
    }
  }
  return replies.length ? buildQuestionReply(replies) : '';
}

export class CodexWire {
  private readonly send: (line: string) => void;
  private readonly emit: (event: WireEvent) => void;
  private readonly clientInfo: ClientInfo;
  private readonly cwd: string;
  private readonly deadlineMs: number;
  private readonly waiting = new Map<number, Waiting>();
  // Which server request each pending ask came in on. The answer goes back on that id, in
  // the server's own id space, which is separate from the ids this client hands out.
  private readonly askIds = new Map<string, OpenRequest>();
  // True once Remote Control has connected this child. A second client can then drive its threads. It stays true until
  // the child closes.
  private shared = false;
  // The parent each other thread named. Null means no parent, and false means the read failed. The thread's next
  // server request reads a failed one again.
  private readonly threadParents = new Map<string, string | null | false>();
  private readonly parentReads = new Map<string, Promise<void>>();
  // Messages of a thread whose standing is still being read, in arrival order.
  private readonly heldMessages = new Map<string, ThreadMessage[]>();
  // Questions the server closed. Their outcome waits for a new item of their turn, or for a turn change in their thread.
  private closedQuestions: { id: string; threadId: string | null; turnId: string | null }[] = [];
  // Ids of the user messages this client sent.
  private readonly sentMessages = new Set<string>();
  // Turns that a prompt or a compaction of this client owned.
  private readonly ownTurns = new Set<string>();
  // Running turns whose owner is not decided yet.
  private readonly undecidedTurns = new Set<string>();
  private remoteQualified = false;
  private remoteState: RemoteControlState = 'off';
  // Codex reported that a live connection dropped. It tries again by itself.
  private remoteReconnecting = false;
  // True from a requested enable until the state returns to `off`. A connection without it was never asked for.
  private remoteRequested = false;
  // Codex reported `errored` during the current attempt to connect. It gives no reason.
  private remoteErrored = false;
  private remoteEnvironment: string | null = null;
  // Counts the enables, so that a late disable answer settles only the connection it was sent for.
  private remoteConnection = 0;
  // Ends the wait for a connection, and the wait for a disable.
  private remoteConnected: ((outcome: 'connected' | 'closed') => void) | null = null;
  private remoteDisabled: (() => void) | null = null;
  // True while a connecting toggle has yet to return its result. That toggle then reports an ended connection itself.
  private remoteReporting = false;
  // The disable that answers a connection nobody asked for.
  private strayDisable: Promise<void> | null = null;
  // Receives results that no toggle waits for.
  private remoteObserver: ((result: RemoteControlResult) => void) | null = null;
  // An async question ask is built from a notification, not a server request, so it never
  // gets an `askIds` entry. No request waits for its answer, so the answer goes into the
  // thread as new input.
  private readonly asyncAsks = new Map<string, AsyncAsk>();
  private readonly activeItems = new Map<
    string,
    { type: string; phase: string; delivery: string; questions: Json[] | null; item: Json }
  >();
  private readonly activityText = new Map<string, string>();
  private nextId = 0;
  private closed = false;
  private wroteInput = false;
  private thread: string | null = null;
  private rolloutPath: string | null = null;
  // The mode Codex resolved from command-line flags, project configuration, user
  // configuration, and folder trust. This is separate from `approval`, which exists only
  // after the reader picks an override that must ride a later turn.
  private effectiveMode: CodexEffectiveMode | null = null;
  // Starts stay in send order. Codex can accept another prompt into the turn already in
  // progress, so starts that return the same id are folded into one server turn.
  private readonly turns: ActiveTurn[] = [];
  // Preparation ends at the native write, so later input can still join a running turn.
  private preparing: Promise<void> | null = null;
  private readonly pendingPrompts = new Set<() => void>();
  // The compaction request only acknowledges startup. Notifications identify and end its native turn.
  // Caller errors transfer any running turn to a receipt without ending native ownership.
  private compaction: PendingCompaction | null = null;
  // Compactions with unanswered requests or caller errors during a native turn can still run.
  // Each retained turn reports native evidence under its own generation after caller settlement.
  // A receipt ends with its turn, with its thread or with the wire.
  private unanswered: {
    requestId: number;
    generation: number;
    threadId: string;
    turnId: string | null;
    deferred: boolean;
    traceId?: string;
  }[] = [];
  private compactions = 0;
  private lostCompactionIdentity = false;
  private ambiguousCompaction = false;
  // Root turn ids this child has seen in any notification or response, each with the order of its
  // first sighting. A guarded start that returns one seen before its write joined existing work.
  private readonly seenTurns = new Map<string, number>();
  // `pending` from the start of a new thread until its first turn, from any client. A resumed thread is `had` when Codex
  // returns turns with it, and otherwise `unknown`.
  private threadFirstTurn: FirstTurn = 'unknown';
  // Root turns the server reported as started and has not yet ended, including turns no
  // request of this client started.
  private readonly runningRootTurns = new Set<string>();
  // Native compaction ownership does not require an attributable request generation.
  private readonly runningCompactionTurns = new Set<string>();
  // The commands of this thread that run in their own process and have not completed. Such a command can outlive its
  // turn, and Codex then reports its completion under the ID of that turn. Any other command ends with its turn.
  private readonly runningCommands = new Set<string>();
  // Completed items retain root-ending attribution without blocking later ordinary work.
  private readonly activeCompactionItems = new Map<string, Set<string>>();
  private endedRootTurns = 0;
  // Permission overrides selected by the reader travel together on the next turn/start.
  // The server applies them to that turn and subsequent turns.
  // Without an override, the thread retains its startup permissions.
  private approval: {
    policy: ApprovalPolicy;
    reviewer: ApprovalsReviewer;
    sandbox: SandboxMode;
  } | null = null;
  // Reader-selected model and effort overrides apply on the next turn/start and subsequent turns.
  // thread/start accepts a model but no effort field.
  // Null overrides leave the thread's current settings unchanged.
  private model: string | null = null;
  private serviceTier: ServiceTier | undefined;
  private appliedTier: ServiceTierEvidence | undefined;
  private tierStale = false;
  private tierModel: string | null = null;
  private effectiveModel: string | null = null;
  private effectiveModelRequestId = 0;
  private effort: string | null = null;
  // The list response carries inventory and auth, while startup state arrives beside it as
  // notifications. Kept by server name so one reading can join the two halves.
  private readonly mcpStartup = new Map<string, McpStartup>();
  private commandsOpening = false;
  private commandsPending: Promise<PromptEntry[]> | null = null;
  private commandsOpened = false;
  private skillRefresh: Promise<void> | null = null;
  private skillRefreshAgain = false;
  private skills = new Map<string, { name: string; path: string } | null>();
  private readonly sessionSkills: CodexWireOptions['sessionSkills'];
  private optionalRoots = false;
  private optionalRootsAcknowledged = false;
  private optionalUnsupported = false;
  private optionalSkipped = false;
  // Set at the skip. The abandoned listing already reloads, so the next listing does not reload again.
  private skippedReloadDone = false;
  private skipNotice!: () => void;
  private readonly skipped = new Promise<void>((resolve) => {
    this.skipNotice = resolve;
  });
  private optionalAdmitted = false;
  private optionalNativeExact = false;
  private optionalRootsAttempted = false;
  private optionalFailure: Error | undefined;
  // Refusals already recorded for this child. An admission clears them.
  private readonly withheldReasons = new Set<string>();

  constructor(options: CodexWireOptions) {
    this.sessionSkills = options.sessionSkills;
    this.send = options.send;
    this.emit = options.emit;
    this.clientInfo = options.clientInfo;
    this.cwd = options.cwd;
    this.deadlineMs = options.deadlineMs ?? CODEX_DEADLINE_MS;
  }

  threadId(): string | null {
    return this.thread;
  }

  hasOpenTurns(): boolean {
    return (
      this.pendingPrompts.size > 0 ||
      this.turns.length > 0 ||
      this.compaction !== null ||
      this.runningCompactionTurns.size > 0 ||
      (this.shared && this.runningRootTurns.size > 0)
    );
  }

  commandRunning(): boolean {
    return this.runningCommands.size > 0;
  }

  // True while a settled caller's compaction can still start or finish its native turn.
  compactionUnresolved(): boolean {
    return this.unanswered.length > 0 || this.lostCompactionIdentity || this.ambiguousCompaction;
  }

  // Positive idle evidence: a root turn has ended in this child, and no root turn or request is open.
  // A compaction that got no answer can still start its late turn, so it also withholds the evidence.
  idleEvidence(): boolean {
    return (
      !this.closed &&
      !this.hasOpenTurns() &&
      !this.compactionUnresolved() &&
      this.runningRootTurns.size === 0 &&
      this.endedRootTurns > 0
    );
  }

  untouched(): boolean {
    return (
      !this.closed &&
      !this.hasOpenTurns() &&
      !this.compactionUnresolved() &&
      this.runningRootTurns.size === 0 &&
      this.endedRootTurns === 0 &&
      !this.wroteInput
    );
  }

  private seeTurn(turnId: string): void {
    this.threadFirstTurn = 'had';
    if (!this.seenTurns.has(turnId)) this.seenTurns.set(turnId, this.seenTurns.size + 1);
  }

  // An item of another thread supplies no reply or activity of this thread. On a shared child, `admit` has already
  // dropped the messages of other sessions, so the other thread is a subagent's.
  private otherThread(params: Json): boolean {
    const threadId = str(params.threadId);
    return Boolean(this.thread && threadId && threadId !== this.thread);
  }

  private rootTurn(params: Json): string | null {
    const threadId = str(params.threadId);
    if (!this.thread || (threadId && threadId !== this.thread)) return null;
    return str(obj(params.turn)?.id) ?? str(params.turnId);
  }

  // Limits applied-default reads to server versions that pass `codexDefaultsQualified`.
  private defaultsQualified = false;
  private tierReadingQualified = false;
  private compactionCancelQualified = false;

  async initialize(): Promise<Json> {
    const result = await this.request('initialize', {
      clientInfo: this.clientInfo,
      // The recovery fork uses `excludeTurns` so the server returns only the new id, and
      // app-server rejects that field unless the client opted into experimental fields.
      capabilities: { experimentalApi: true },
    }).catch((error: unknown) => {
      if (error instanceof NoAnswer) {
        throw new NoAnswer(`Codex did not start within ${Math.round(this.deadlineMs / 1000)} seconds`);
      }
      throw error;
    });
    this.defaultsQualified = codexDefaultsQualified(str(result.userAgent));
    this.tierReadingQualified = codexDefaultsQualified(
      str(result.userAgent),
      CODEX_DEFAULTS_REFUSED,
      CODEX_TIER_READING_FLOOR,
    );
    this.compactionCancelQualified = codexDefaultsQualified(str(result.userAgent), [], CODEX_COMPACTION_CANCEL_FLOOR);
    this.remoteQualified = codexRemoteControlQualified(result.userAgent);
    this.notify('initialized', {});
    return result;
  }

  // Lists panel commands and skills available in this working directory.
  commands(): Promise<PromptEntry[]> {
    if (this.commandsPending) return this.commandsPending;
    const pending = this.openCommands().finally(() => {
      if (this.commandsPending === pending) this.commandsPending = null;
    });
    this.commandsPending = pending;
    return pending;
  }

  private async openCommands(): Promise<PromptEntry[]> {
    const deadline = performance.now() + 15_000;
    this.commandsOpening = true;
    this.skills.clear();
    const skippedBudget: SkippedListingBudget = {};
    try {
      let commands: PromptEntry[];
      do {
        if (this.sessionSkills) this.skillRefreshAgain = false;
        commands = await this.commandCatalog(false, deadline, skippedBudget);
      } while (this.sessionSkills && this.skillRefreshAgain && !this.closed);
      this.emit({ kind: 'ready', commands, commandOutcome: 'success' });
      return commands;
    } catch (error) {
      if (this.sessionSkills && this.optionalFailure) throw error;
      const commands = CODEX_COMMANDS.map((command) => ({ ...command }));
      this.emit({ kind: 'ready', commands, commandOutcome: 'failed' });
      return commands;
    } finally {
      this.commandsOpening = false;
      this.commandsOpened = true;
      if (this.skillRefreshAgain && !this.closed && !this.optionalFailure) {
        this.skillRefreshAgain = false;
        this.refreshCommandCatalog();
      }
    }
  }

  private async commandCatalog(
    forceReload: boolean,
    deadline: number,
    skippedBudget: SkippedListingBudget,
  ): Promise<PromptEntry[]> {
    const commands: PromptEntry[] = CODEX_COMMANDS.map((command) => ({ ...command }));
    let result: Json;
    if (this.sessionSkills && !this.optionalUnsupported && !this.optionalSkipped) {
      result = await this.sessionSkillCatalog(deadline);
    } else if (this.optionalSkipped) {
      // A skipped child never registers Arc's root, so it lists the skills Codex already has.
      // The plain listings of one refresh run share one budget, so repeated skill notifications cannot hold prompts.
      skippedBudget.deadline ??= performance.now() + CODEX_SKIPPED_LISTING_DEADLINE_MS;
      const remaining = skippedBudget.deadline - performance.now();
      if (remaining <= 0) throw new NoAnswer('Codex did not list its skills in time.');
      const reload = forceReload && !this.skippedReloadDone;
      this.skippedReloadDone = false;
      result = await this.request(
        'skills/list',
        { cwds: [this.cwd], ...(reload ? { forceReload: true } : {}) },
        undefined,
        undefined,
        remaining,
      );
    } else {
      result = await this.request('skills/list', {
        cwds: [this.cwd],
        ...(forceReload ? { forceReload: true } : {}),
      });
    }
    const names = new Set<string>();
    const skills = new Map<string, { name: string; path: string } | null>();
    for (const group of arr(result.data)) {
      for (const entry of arr(obj(group)?.skills)) {
        const skill = obj(entry);
        const name = skill && str(skill.name);
        const path = skill && str(skill.path);
        // A skipped child that never sent a registration holds no root of Arc's, so an entry at the bundled
        // definition is the owner's own. After a registration the entry can come from Arc's root.
        if (
          this.sessionSkills &&
          path &&
          !(this.optionalSkipped && !this.optionalRootsAttempted) &&
          !this.optionalAdmitted &&
          !this.optionalNativeExact &&
          canonicalToolPath(path) === canonicalToolPath(this.sessionSkills.release.codexDefinition)
        )
          continue;
        if (name && obj(group)?.cwd === this.cwd) {
          const key = name.toLowerCase();
          skills.set(
            key,
            skills.has(key) || skill?.enabled !== true || !path || !/^[a-z0-9][a-z0-9_.:-]*$/i.test(name)
              ? null
              : { name, path },
          );
        }
        if (
          name &&
          !names.has(name.toLowerCase()) &&
          (path || !CODEX_COMMANDS.some((command) => command.name.toLowerCase() === name.toLowerCase()))
        ) {
          commands.push({
            kind: 'skill',
            name,
            description: (skill && str(skill.description)) ?? '',
            argumentHint: '',
            path: str(skill.path) ?? undefined,
            ...(this.optionalAdmitted && name.toLowerCase() === 'arc-sessions'
              ? { sessionSkillRelease: this.sessionSkills!.release.contentId }
              : {}),
          });
          names.add(name.toLowerCase());
        }
      }
    }
    if (!this.closed && (this.optionalSkipped || !this.skillRefreshAgain)) this.skills = skills;
    return commands;
  }

  private async sessionSkillCatalog(deadline: number): Promise<Json> {
    if (this.optionalFailure) throw this.optionalFailure;
    this.optionalAdmitted = false;
    // The provider request in flight, which names a failed request in the diagnostics log.
    let pending: string | undefined;
    const optionalRequest = async (method: string, params: Json) => {
      pending = method;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return Promise.reject(new NoAnswer('Codex did not finish loading its skills in time.'));
      const result = await this.request(method, params, undefined, undefined, remaining, true);
      if (performance.now() >= deadline) throw new NoAnswer('Codex did not finish loading its skills in time.');
      return result;
    };
    const selected = this.sessionSkills!;
    const exact = (path: string) => canonicalToolPath(path) === canonicalToolPath(selected.release.codexDefinition);
    type Refusal = { reason: string; check?: string };
    // Returns the reason the settings refuse the skill, or nothing when they admit it.
    const settings = async (): Promise<Refusal | undefined> => {
      const config = await optionalRequest('config/read', { cwd: this.cwd, includeLayers: true });
      const requirements = await optionalRequest('configRequirements/read', {});
      if (!selected.refresh()) return { reason: 'unavailable-release' };
      const check = codexSkillConfigurationRefusal(config, requirements, selected.release);
      return check ? { reason: 'settings-refusal', check } : undefined;
    };
    // Records each distinct refusal once. A provider's error text can carry settings or credentials, so the record
    // keeps Arc's own message with the failed method and error code.
    const withheld = (refusal: Refusal, failure?: unknown) => {
      if (this.closed) return;
      const key = JSON.stringify([refusal.reason, refusal.check]);
      if (this.withheldReasons.has(key)) return;
      this.withheldReasons.add(key);
      const failed =
        failure === undefined
          ? {}
          : failure instanceof RequestRefused
            ? {
                error: 'Codex refused a skill request.',
                method: pending,
                code: typeof failure.code === 'number' || typeof failure.code === 'string' ? failure.code : undefined,
              }
            : failure instanceof NoAnswer
              ? { error: 'Codex did not answer a skill request in time.', method: pending }
              : { error: 'Codex returned an unexpected skill response.', method: pending };
      reportWithheld(selected.withheld, {
        provider: 'codex',
        stage: 'running',
        withheld: { skill: refusal.reason },
        check: refusal.check,
        ...failed,
      });
    };
    const listing = async () => {
      const result = await optionalRequest('skills/list', { cwds: [this.cwd], forceReload: true });
      const { skills, unreadablePaths } = codexSkillListing(result, this.cwd);
      const matches = skills.filter((skill) => skill.name.toLowerCase() === 'arc-sessions');
      this.optionalNativeExact =
        !this.optionalRootsAttempted && matches.some((skill) => exact(skill.path) && skill.enabled);
      for (const check of unreadablePaths) withheld({ reason: 'unreadable-skill', check });
      return { result, matches, unreadable: unreadablePaths.length > 0 };
    };
    const withdraw = async (deadlineMs?: number) => {
      if (!this.optionalRoots) return;
      const method = 'skills/extraRoots/set';
      const params = { extraRoots: [] };
      const response =
        deadlineMs === undefined
          ? await optionalRequest(method, params)
          : await this.request(method, params, undefined, undefined, deadlineMs, true);
      if (Object.keys(response).length) throw new Error('Codex did not confirm removal of the Arc session skill.');
      this.optionalRoots = false;
      this.optionalRootsAcknowledged = false;
    };
    const withdrawAndList = async () => {
      await withdraw();
      return (await listing()).result;
    };
    try {
      const initial = await listing();
      if (initial.unreadable) return this.optionalRoots ? await withdrawAndList() : initial.result;
      const conflicts = initial.matches.some((skill) => !this.optionalRoots || !exact(skill.path) || !skill.enabled);
      const refused = conflicts ? { reason: 'conflicting-skill' } : await settings();
      if (refused) {
        // A preserved native link to the exact definition still supplies the skill.
        if (!this.optionalNativeExact) withheld(refused);
        return await withdrawAndList();
      }
      if (!this.optionalRoots) {
        // A registration that the spent budget keeps from leaving Arc leaves no root to remove.
        pending = 'skills/extraRoots/set';
        // One reading of the clock decides between the skip and the write, so a registration never fails unsent.
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw new NoAnswer('Codex did not finish loading its skills in time.');
        // From this write onward, failed acknowledgement leaves root ownership uncertain.
        this.optionalRootsAttempted = true;
        this.optionalRoots = true;
        let response: Json;
        try {
          response = await this.request(
            'skills/extraRoots/set',
            { extraRoots: [selected.release.codexRoot] },
            undefined,
            undefined,
            remaining,
            true,
          );
        } catch (error) {
          if (error instanceof RequestRefused && error.code === -32601) this.optionalRoots = false;
          throw error;
        }
        if (performance.now() >= deadline) throw new NoAnswer('Codex did not finish loading its skills in time.');
        if (Object.keys(response).length) throw new Error('Codex did not confirm the Arc session skill.');
        this.optionalRootsAcknowledged = true;
      }
      const current = await listing();
      if (current.unreadable) return await withdrawAndList();
      const supplied = current.matches;
      const missing =
        supplied.length > 1
          ? { reason: 'conflicting-skill' }
          : supplied.length !== 1 || !exact(supplied[0].path) || !supplied[0].enabled
            ? { reason: 'skill-not-supplied' }
            : await settings();
      if (missing) {
        withheld(missing);
        return await withdrawAndList();
      }
      this.optionalAdmitted = true;
      this.withheldReasons.clear();
      return current.result;
    } catch (error) {
      if (error instanceof RequestRefused && error.code === -32601 && !this.optionalRoots) {
        this.optionalUnsupported = true;
        withheld({ reason: 'unsupported-registration' }, error);
        return this.request('skills/list', { cwds: [this.cwd], forceReload: true });
      }
      withheld({ reason: error instanceof NoAnswer ? 'deadline' : 'uncertain-registration' }, error);
      if (error instanceof NoAnswer) {
        if (this.optionalRootsAcknowledged) await withdraw(CODEX_SKILL_WITHDRAWAL_DEADLINE_MS).catch(() => {});
        if (!this.optionalRoots) {
          this.optionalSkipped = true;
          // One listing is owed so the owner's skills return without Arc's root.
          this.skippedReloadDone = true;
          this.skillRefreshAgain = true;
          this.skipNotice();
        } else if (this.optionalRootsAcknowledged) {
          this.optionalFailure = new Error('Codex did not confirm removal of the Arc session skill');
        } else {
          this.optionalFailure = new NoAnswer('Codex did not confirm the Arc session skill in time');
        }
      } else {
        this.optionalFailure = error instanceof Error ? error : new Error(String(error));
      }
      this.skills.clear();
      this.emit({ kind: 'commands', commands: [], optionalOnly: true });
      throw this.optionalFailure ?? error;
    }
  }

  private refreshCommandCatalog(): void {
    if (!this.optionalSkipped) this.skills.clear();
    this.optionalAdmitted = false;
    if (this.sessionSkills) this.emit({ kind: 'commands', commands: [], optionalOnly: true });
    if (this.closed) {
      return;
    }
    if (!this.commandsOpened || this.commandsOpening || this.skillRefresh) {
      this.skillRefreshAgain = true;
      return;
    }
    const refresh = async () => {
      const deadline = performance.now() + 15_000;
      // A pass that finds this budget spent fails without a request and ends the run.
      const skippedBudget: SkippedListingBudget = {};
      do {
        this.skillRefreshAgain = false;
        try {
          const commands = await this.commandCatalog(true, deadline, skippedBudget);
          if (!this.closed && (!this.sessionSkills || this.optionalSkipped || !this.skillRefreshAgain)) {
            this.emit({ kind: 'commands', commands, commandOutcome: 'success' });
          }
        } catch {
          // Autocomplete retains its last complete catalog.
          if (!this.closed) this.emit({ kind: 'commands', commands: [], commandOutcome: 'failed' });
        }
      } while (this.skillRefreshAgain && !this.closed && !this.optionalFailure);
    };
    const pending = refresh().finally(() => {
      if (this.skillRefresh === pending) {
        this.skillRefresh = null;
      }
    });
    this.skillRefresh = pending;
  }

  private async skillWorkReady(): Promise<void> {
    while (this.commandsPending || this.skillRefresh) await (this.commandsPending ?? this.skillRefresh);
    if (this.optionalFailure) throw this.optionalFailure;
    if (this.closed) throw new Error('the agent is no longer running');
  }

  // A skipped child never registers Arc's root again, so a thread opening does not wait for its skill listing.
  private async threadWorkReady(): Promise<void> {
    while (this.commandsPending || (this.skillRefresh && !this.optionalSkipped)) {
      await (this.commandsPending ?? Promise.race([this.skillRefresh, this.skipped]));
    }
    if (this.optionalFailure) throw this.optionalFailure;
    if (this.closed) throw new Error('the agent is no longer running');
  }

  private async checkServiceTier(tier: ServiceTier, model: string | null): Promise<void> {
    if (tier === 'default') return;
    const catalog = await this.models();
    if (!catalog) throw new Error(`Codex did not report its models, so Arc cannot confirm service tier ${tier}.`);
    const choice = model ? fastModelChoice(readModels(catalog, 0)?.models ?? [], model) : null;
    const offered = choice?.serviceTiers;
    if (offered?.includes(tier)) return;
    const name = model ? (choice?.label ?? codexModelLabel(model)) : 'the selected model';
    // Only a reported speed list supports saying that Fast is not available.
    if (tier !== 'priority') throw new Error(`Codex does not offer service tier ${tier} for ${model || name}.`);
    throw new Error(
      offered ? `Fast is not available for ${name}.` : `Codex has not reported whether Fast is available for ${name}.`,
    );
  }

  private async prepareServiceTier(options?: Pick<CodexSpawnOptions, 'model' | 'serviceTier'>): Promise<void> {
    if (options?.serviceTier !== undefined && options.model)
      await this.checkServiceTier(canonicalServiceTier(options.serviceTier), options.model);
  }

  // A thread reply reports the speed and model that the thread applies when no turn overrides them.
  private noteThreadSettings(result: Json): void {
    if ('serviceTier' in result) this.appliedTier = tierEvidence(result.serviceTier);
    const model = str(result.model);
    if (model) this.effectiveModel = model;
  }

  // Reads the speed the next turn uses when the session names none. A control read starts no turn. A thread reply that
  // names a speed answers even when Arc cannot read that speed, and only a reply without a speed reads the configuration.
  async nextServiceTier(): Promise<ServiceTierEvidence | null> {
    if (this.serviceTier !== undefined) return { status: 'known', tier: this.serviceTier };
    if (this.tierReadingQualified && this.appliedTier && this.appliedTier.status !== 'absent') return this.appliedTier;
    return (await this.appliedDefaults(this.cwd, '')).serviceTier ?? null;
  }

  // Checks a next-turn speed and leaves this adapter unchanged. The caller saves the selection, then calls the returned
  // function to publish it. A false answer means that this adapter must not send again, so `prompt` refuses from then on.
  async stageServiceTier(tier: ServiceTier): Promise<() => boolean> {
    const thread = this.thread;
    const model = this.model ?? this.effectiveModel;
    await this.checkServiceTier(tier, model);
    return () => {
      if (this.closed || this.thread !== thread) {
        this.tierStale = true;
        return false;
      }
      this.serviceTier = tier;
      this.tierModel = model;
      return true;
    };
  }

  private async acceptServiceTier(
    result: Json,
    options?: Pick<CodexSpawnOptions, 'model' | 'serviceTier'>,
  ): Promise<void> {
    const tier = options?.serviceTier === undefined ? undefined : canonicalServiceTier(options.serviceTier);
    const model = str(result.model) || options?.model || null;
    if (tier !== undefined) {
      if (result.serviceTier !== tier)
        throw new Error(`Codex did not accept service tier ${tier}. No prompt was sent.`);
      if (!options?.model || model !== options.model) await this.checkServiceTier(tier, model);
    }
    this.serviceTier = tier;
    this.effectiveModel = model;
    this.tierModel = model;
  }

  async startThread(
    options: CodexSpawnOptions,
    name: string = '',
    beforeWrite?: () => void,
    writeAttempted?: () => void,
  ): Promise<string> {
    if (this.sessionSkills) await this.threadWorkReady();
    if (options.serviceTier !== undefined) await this.prepareServiceTier(options);
    const result = await this.request(
      'thread/start',
      {
        cwd: options.cwd,
        ...(options.serviceTier === undefined ? {} : { serviceTier: canonicalServiceTier(options.serviceTier) }),
        ...(options.ephemeral ? { ephemeral: true } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.approvalPolicy ? { approvalPolicy: options.approvalPolicy } : {}),
        ...(options.approvalsReviewer ? { approvalsReviewer: options.approvalsReviewer } : {}),
        ...(options.sandbox ? { sandbox: options.sandbox } : {}),
      },
      beforeWrite,
      writeAttempted,
    );
    this.noteThreadSettings(result);
    if (options?.serviceTier !== undefined) await this.acceptServiceTier(result, options);
    const threadId = this.adoptThread(result, true);
    if (name) {
      try {
        await this.renameThread(threadId, name);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.emit({
          kind: 'error',
          message: `the new session opened, but its name was not saved${reason ? `: ${reason}` : ''}`,
        });
      }
    }
    return threadId;
  }

  async resumeThread(
    threadId: string,
    options?: Pick<CodexSpawnOptions, 'approvalPolicy' | 'approvalsReviewer' | 'sandbox' | 'model' | 'serviceTier'>,
  ): Promise<string> {
    if (this.sessionSkills) await this.threadWorkReady();
    if (options?.serviceTier !== undefined) await this.prepareServiceTier(options);
    const result = await this.request('thread/resume', {
      threadId,
      ...(options?.serviceTier === undefined
        ? {}
        : {
            serviceTier: canonicalServiceTier(options.serviceTier),
            ...(options.model ? { model: options.model } : {}),
          }),
      ...(options?.approvalPolicy ? { approvalPolicy: options.approvalPolicy } : {}),
      ...(options?.approvalsReviewer ? { approvalsReviewer: options.approvalsReviewer } : {}),
      ...(options?.sandbox ? { sandbox: options.sandbox } : {}),
    });
    this.noteThreadSettings(result);
    if (options?.serviceTier !== undefined) await this.acceptServiceTier(result, options);
    return this.adoptThread(result);
  }

  // A session another client still owns cannot be resumed by this app-server process.
  // Forking continues from what that client has saved without taking its writer lock.
  async forkThread(
    threadId: string,
    options: CodexSpawnOptions,
    beforeWrite?: () => void,
    writeAttempted?: () => void,
  ): Promise<string> {
    if (this.sessionSkills) await this.threadWorkReady();
    if (options.serviceTier !== undefined) await this.prepareServiceTier(options);
    const result = await this.request(
      'thread/fork',
      {
        threadId,
        cwd: options.cwd,
        ...(options.serviceTier === undefined ? {} : { serviceTier: canonicalServiceTier(options.serviceTier) }),
        ...(options.model ? { model: options.model } : {}),
        ...(options.approvalPolicy ? { approvalPolicy: options.approvalPolicy } : {}),
        ...(options.approvalsReviewer ? { approvalsReviewer: options.approvalsReviewer } : {}),
        ...(options.sandbox ? { sandbox: options.sandbox } : {}),
        // An inherited goal belongs to the source client until the reader sends this fork its
        // first prompt. Without this, opening the recovery session can start work by itself.
        deferGoalContinuation: true,
        // The caller needs the new id, not a second copy of the inherited turns in the response.
        excludeTurns: true,
      },
      beforeWrite,
      writeAttempted,
    );
    this.noteThreadSettings(result);
    if (options?.serviceTier !== undefined) await this.acceptServiceTier(result, options);
    return this.adoptThread(result);
  }

  // Starts compaction through thread/compact/start.
  // Its response acknowledges startup. Turn notifications settle completion and report failures.
  // The pending operation keeps the session busy until completion.
  // Only deferred delivery passes beforeWrite, so its presence marks the request's receipt as deferred.
  async compact(beforeWrite?: () => void, reader?: ReaderCompaction): Promise<CompactionOutcome | void> {
    const admission = reader;
    if (!this.compactionCancelQualified) reader = undefined;
    reader?.enableCancel?.();
    if (reader?.signal.aborted) return 'canceled';
    try {
      if (this.sessionSkills) await this.skillWorkReady();
    } catch (error) {
      if (reader?.signal.aborted) return 'canceled';
      throw error;
    }
    if (reader?.signal.aborted) return 'canceled';
    if (!this.thread) {
      throw new Error('no Codex session has been started yet');
    }
    if (this.hasOpenTurns()) {
      throw new Error('the session already has a turn running');
    }
    // Everything from here to the request runs synchronously. A withdrawn command leaves the receipts unchanged.
    admission?.beforeWrite?.();
    if (admission?.signal.aborted) return 'canceled';
    const deferred = beforeWrite !== undefined;
    if (this.unanswered.length >= UNANSWERED_COMPACTIONS) {
      if (deferred) throw new Error('the agent has not answered earlier compaction requests');
      // Deferred delivery waits while any receipt is open, so a full bound holds at most one deferred receipt.
      const dropped = this.unanswered.findIndex((receipt) => !receipt.deferred && receipt.turnId === null);
      if (dropped >= 0) this.unanswered.splice(dropped, 1);
      this.lostCompactionIdentity = true;
    }
    const pending = this.pendingCompaction(this.thread);
    pending.reader = reader;
    if (reader) pending.traceId = readerCompactionTraceId(reader.beforeWrite !== undefined);
    this.compaction = pending;
    try {
      beforeWrite?.();
      this.emit({
        kind: 'native',
        event: {
          kind: 'submission',
          provider: 'codex',
          sessionId: pending.threadId,
          turnId: null,
          generation: pending.generation,
          evidence: {},
          text: '/compact',
        },
      });
      if (reader?.signal.aborted) {
        this.compaction = null;
        return 'canceled';
      }
      const accepted = this.request(
        'thread/compact/start',
        { threadId: this.thread },
        (id) => {
          pending.requestId = id;
        },
        undefined,
        undefined,
        false,
        pending.traceId ? `00-${pending.traceId}-${randomBytes(8).toString('hex')}-00` : undefined,
      ).then(
        () => {
          if (reader && this.compaction !== pending) return;
          this.emit({
            kind: 'native',
            event: {
              kind: 'compact',
              provider: 'codex',
              sessionId: pending.threadId,
              turnId: pending.turnId,
              generation: pending.generation,
              evidence: {},
              stage: 'accepted',
            },
          });
        },
        (error: unknown) => {
          if (error instanceof RequestRefused) {
            this.emit({
              kind: 'native',
              event: {
                kind: 'compact',
                provider: 'codex',
                sessionId: pending.threadId,
                turnId: pending.turnId,
                generation: pending.generation,
                evidence: { error: error.message },
                stage: 'refused',
              },
            });
            if (reader && pending.turnId !== null) {
              reader.unknown();
              return;
            }
            if (reader) throw new CompactionFailed(error.message);
          }
          if (reader && error instanceof NoAnswer) {
            this.bindReaderCompaction();
            if (pending.turnId !== null) return;
          }
          throw error;
        },
      );
      if (reader) {
        const outcome = await Promise.race([accepted.then(() => null), pending.finished]);
        if (outcome) return outcome;
      } else await accepted;
      const timer = setTimeout(() => {
        if (pending.turnId === null) pending.rejectFinished(new NoAnswer('the agent did not finish compaction'));
      }, this.deadlineMs);
      if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
      try {
        const outcome = await pending.finished;
        if (reader) return outcome;
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      // Caller settlement cannot end a native turn. Its receipt keeps ownership until termination.
      if (this.compaction === pending && (error instanceof NoAnswer || pending.turnId !== null)) {
        if (this.unanswered.length < UNANSWERED_COMPACTIONS)
          this.unanswered.push({
            requestId: pending.requestId!,
            generation: pending.generation,
            threadId: pending.threadId,
            turnId: pending.turnId,
            deferred,
            traceId: pending.traceId,
          });
        else this.lostCompactionIdentity = true;
      }
      if (this.compaction === pending) {
        this.failCompaction(pending, error as Error);
      }
      if (reader && error instanceof NoAnswer) return 'unknown';
      throw error;
    }
  }

  // Returns the turn id after the server accepts the prompt.
  // Notifications report the turn's subsequent progress and completion.
  async prompt(
    input: AgentPromptInput,
    guard?: GuardedAttempt,
    beforeWrite?: () => void,
    writeAttempted?: () => void,
  ): Promise<string> {
    if (!this.thread) {
      throw new Error('no Codex session has been started yet');
    }
    if (guard && (this.closed || this.hasOpenTurns() || this.compactionUnresolved() || this.runningRootTurns.size))
      throw new Error('the session is not idle');
    const threadId = this.thread;
    const prompt = normalizeAgentPrompt(input);
    const first = prompt.text.search(/\S/);
    const token = first < 0 ? null : promptToken('codex', prompt.text, first);
    const previous = this.preparing;
    let release!: () => void;
    const prepared = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.preparing = prepared;
    let stopped = false;
    let cancel!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      cancel = () => {
        stopped = true;
        resolve();
      };
    });
    this.pendingPrompts.add(cancel);
    try {
      if (previous) await Promise.race([previous, cancelled]);
      if (token || this.sessionSkills) {
        while (this.commandsPending || this.skillRefresh) {
          if (stopped) break;
          await Promise.race([this.commandsPending ?? this.skillRefresh, cancelled]);
        }
      }
      const model = this.serviceTier === undefined ? this.model : (this.model ?? this.effectiveModel);
      if (this.serviceTier !== undefined && model !== this.tierModel) {
        await Promise.race([this.checkServiceTier(this.serviceTier, model), cancelled]);
        if (!stopped) this.tierModel = model;
      }
      if (stopped) throw new Error('the prompt was stopped before it reached the agent');
      if (this.optionalFailure) throw this.optionalFailure;
      if (this.closed || threadId !== this.thread || this.tierStale)
        throw new Error('the Codex session changed before delivery');
      // The native write checks for other work. This prompt's preparation ends before that check.
      if (guard) this.pendingPrompts.delete(cancel);
      // oxlint-disable-next-line typescript/return-await -- No await: the next prompt can go out before Codex accepts this one.
      return this.startPrompt(prompt, token, threadId, model, guard, beforeWrite, writeAttempted);
    } finally {
      this.pendingPrompts.delete(cancel);
      if (this.preparing === prepared) this.preparing = null;
      release();
    }
  }

  private async startPrompt(
    prompt: ReturnType<typeof normalizeAgentPrompt>,
    token: ReturnType<typeof promptToken>,
    threadId: string,
    model: string | null,
    guard?: GuardedAttempt,
    beforeWrite?: () => void,
    writeAttempted?: () => void,
  ): Promise<string> {
    const content: Record<string, unknown>[] = [];
    if (prompt.text) {
      content.push({ type: 'text', text: prompt.text });
    }
    const skill = token && this.skills.get(token.typed.toLowerCase());
    if (
      token &&
      skill &&
      (token.prefix === '$' ||
        !CODEX_COMMANDS.some((command) => command.name.toLowerCase() === token.typed.toLowerCase()))
    ) {
      content.push({ type: 'skill', name: skill.name, path: skill.path });
    }
    for (const asset of prompt.assets) {
      content.push(
        asset.mime.startsWith('image/')
          ? { type: 'localImage', path: asset.path }
          : { type: 'mention', name: asset.name, path: asset.path },
      );
    }
    if (!content.length) {
      throw new Error('the prompt has no text or attachments');
    }
    // A guarded start records how many turns were known when it wrote its input. A response naming one of them is a shared turn.
    const known = guard ? this.seenTurns.size : 0;
    if (
      guard &&
      (this.closed ||
        this.turns.length ||
        this.compaction !== null ||
        this.compactionUnresolved() ||
        this.runningRootTurns.size ||
        this.runningCompactionTurns.size)
    )
      throw new Error('the session is not idle');
    beforeWrite?.();
    guard?.prepareWrite();
    let requestId = 0;
    let wrote = false;
    const response = this.request(
      'turn/start',
      {
        threadId,
        clientUserMessageId: this.newMessageId(),
        input: content,
        ...(this.approval
          ? {
              approvalPolicy: this.approval.policy,
              approvalsReviewer: this.approval.reviewer,
              sandboxPolicy: sandboxPolicy(this.approval.sandbox),
            }
          : {}),
        ...(this.serviceTier === undefined ? {} : { serviceTier: this.serviceTier }),
        ...(model !== null ? { model } : {}),
        ...(this.effort !== null ? { effort: this.effort } : {}),
      },
      (id) => {
        requestId = id;
      },
      () => {
        writeAttempted?.();
        wrote = true;
      },
    );
    guard?.markWritten();
    let active: ActiveTurn;
    const start = response.then((result) => {
      const turn = obj(result.turn);
      const turnId = turn && str(turn.id);
      if (!turnId) {
        throw new Error('the agent accepted a turn without naming it');
      }
      const shared =
        !!guard &&
        ((this.seenTurns.get(turnId) ?? Infinity) <= known ||
          this.turns.some((turn) => turn !== active && turn.id === turnId && turn.threadId === threadId));
      if (threadId === this.thread) this.seeTurn(turnId);
      if (!shared && threadId === this.thread) this.resolveRepliedAsks({ content });
      guard?.settle(
        shared
          ? {
              outcome: 'unknown',
              nativeTurnId: turnId,
              reason: 'The prompt joined a turn that was already running.',
              sharedTurn: true,
            }
          : { outcome: 'accepted', nativeTurnId: turnId, reason: '' },
      );
      if (model && requestId > this.effectiveModelRequestId) {
        this.effectiveModel = model;
        this.effectiveModelRequestId = requestId;
      }
      active.id = turnId;
      this.ownTurns.add(turnId);
      this.decideTurns();
      const ending = active.endingsBeforeStart.get(turnId);
      active.endingsBeforeStart.clear();
      if (ending) {
        this.forgetTurn(active);
        if (!ending.emitted) {
          this.markEndingEmitted(threadId, turnId);
          this.emit({ kind: 'turnEnd', outcome: ending.outcome, nativeTurnId: turnId });
        }
      } else {
        const sameTurn = this.turns.find((turn) => turn !== active && turn.id === turnId && turn.threadId === threadId);
        if (sameTurn) {
          const keep = this.turns.indexOf(sameTurn) < this.turns.indexOf(active) ? sameTurn : active;
          this.forgetTurn(keep === active ? sameTurn : active);
        }
      }
      return turnId;
    });
    active = { threadId, id: null, start, endingsBeforeStart: new Map() };
    this.turns.push(active);
    try {
      return await start;
    } catch (error) {
      this.forgetTurn(active);
      this.decideTurns();
      // The guarded rejection allowlist is empty. No error response proves this input had no effect.
      guard?.settle({ outcome: 'unknown', nativeTurnId: null, reason: (error as Error).message });
      if (error instanceof NoAnswer || (wrote && this.closed))
        throw new PromptUnconfirmed((error as Error).message, { cause: error });
      throw error;
    }
  }

  // Exactly one established root can receive live input outside compaction.
  steerable(): boolean {
    return (
      !this.closed &&
      !!this.thread &&
      this.runningRootTurns.size === 1 &&
      !this.compaction &&
      !this.compactionUnresolved() &&
      !this.activeCompactionItems.size &&
      !this.preparing &&
      !this.pendingPrompts.size &&
      this.turns.every((turn) => turn.id !== null)
    );
  }

  // Live input never creates a turn or retries an uncertain request.
  async steer(text: string, attempt: GuardedAttempt): Promise<void> {
    if (this.sessionSkills) await this.skillWorkReady();
    try {
      if (!this.steerable()) throw new Error('The session has no eligible running turn.');
      const turnId = [...this.runningRootTurns][0];
      const result = await this.request(
        'turn/steer',
        {
          threadId: this.thread,
          expectedTurnId: turnId,
          clientUserMessageId: this.newMessageId(),
          input: [{ type: 'text', text }],
        },
        () => {
          attempt.prepareWrite();
          if (!this.steerable() || !this.runningRootTurns.has(turnId))
            throw new Error('The running turn changed before delivery.');
        },
        () => attempt.markWritten(),
      );
      if (str(result.turnId) !== turnId) throw new Error('The agent did not confirm the expected running turn.');
      attempt.settle({ outcome: 'accepted', nativeTurnId: turnId, reason: '' });
    } catch (error) {
      attempt.settle({ outcome: 'unknown', nativeTurnId: null, reason: (error as Error).message });
    }
  }

  // Stores permission overrides for the next prompt and subsequent turns.
  async setApproval(policy: ApprovalPolicy, sandbox: SandboxMode, reviewer: ApprovalsReviewer): Promise<void> {
    this.approval = { policy, reviewer, sandbox };
  }

  // Stores a model override for the next prompt and subsequent turns.
  // An empty selection clears the override and leaves the server's current model unchanged.
  async setModel(model: string): Promise<void> {
    this.model = model || null;
  }

  async setEffort(effort: string): Promise<void> {
    this.effort = effort || null;
  }

  async interrupt(): Promise<void> {
    for (const cancel of this.pendingPrompts) cancel();
    while (this.turns.length) {
      const active = this.turns[0];
      let turnId: string;
      try {
        turnId = active.id ?? (await active.start);
      } catch {
        // A later prompt can already have been accepted when the oldest start is refused.
        // Remove the refused entry and continue to the next server turn.
        this.forgetTurn(active);
        continue;
      }
      if (this.turns[0] !== active || active.id !== turnId) {
        continue;
      }
      await this.request('turn/interrupt', { threadId: active.threadId, turnId });
      return;
    }
    const nativeTurnId = this.runningCompactionTurns.values().next().value;
    if (nativeTurnId) {
      await this.request('turn/interrupt', { threadId: this.thread, turnId: nativeTurnId });
      return;
    }
    const pending = this.compaction;
    // A compaction without a turn waits behind a turn that another client started, so Stop ends that turn first.
    const blocked =
      pending?.turnId === null &&
      [...this.runningRootTurns].some((turnId) => !this.ownTurns.has(turnId) && !this.undecidedTurns.has(turnId));
    if (pending && !(this.shared && blocked)) {
      const turnId = pending.turnId ?? (await pending.started.catch(() => null));
      if (turnId !== null) {
        if (this.compaction !== pending || pending.turnId !== turnId) return;
        await this.request('turn/interrupt', { threadId: pending.threadId, turnId });
        return;
      }
    }
    // A turn that another client started has no entry among this client's own turns.
    const running = this.shared ? this.runningRootTurns.values().next().value : undefined;
    if (running) await this.request('turn/interrupt', { threadId: this.thread, turnId: running });
  }

  cancelCompaction(reader: ReaderCompaction): void {
    const pending = this.compaction;
    if (pending?.reader !== reader || pending.replacementInstalled || pending.interrupt) return;
    if (pending.turnId) this.interruptCompaction(pending);
    // startCompactionTurn sends the interrupt when a turn ID is still pending.
  }

  private interruptCompaction(pending: PendingCompaction): void {
    if (
      this.compaction !== pending ||
      !pending.turnId ||
      pending.startRefused ||
      pending.replacementInstalled ||
      pending.interrupt
    )
      return;
    pending.interrupt = this.request('turn/interrupt', { threadId: pending.threadId, turnId: pending.turnId }).then(
      () => true,
      () => {
        if (!pending.replacementInstalled) pending.reader?.unknown();
        return false;
      },
    );
    pending.cancelDeadline = setTimeout(() => {
      if (!pending.replacementInstalled) pending.reader?.unknown();
    }, this.deadlineMs);
    pending.cancelDeadline.unref?.();
  }

  private usageDiscovery: Promise<CodexUsageAccount> | null = null;

  usageAccount(rediscover = false, refreshToken = false): Promise<CodexUsageAccount> {
    if (rediscover || !this.usageDiscovery) {
      const discovery = this.request('account/read', { refreshToken }).then((answer) => {
        const workspace = obj(answer.workspaceRouting)?.chatgptAccountId;
        return {
          supported: obj(answer.account)?.type !== 'amazonBedrock',
          key: usageAccountKey(workspace, answer.userId),
          workspace: typeof workspace === 'string' && workspace ? usageIdentityHash(workspace) : null,
        };
      });
      this.usageDiscovery = discovery;
      void discovery.catch(() => {
        if (this.usageDiscovery === discovery) this.usageDiscovery = null;
      });
    }
    return this.usageDiscovery;
  }

  async usageSupported(rediscover = false): Promise<boolean> {
    return (await this.usageAccount(rediscover)).supported;
  }

  // What the reader's account has left. The server answers this on a bare handshake, with
  // no thread started and no prompt sent, so asking it costs no model tokens.
  async rateLimits(refreshAuthentication = false): Promise<Json> {
    if (!(await this.usageSupported())) return {};
    if (refreshAuthentication) await this.usageAccount(true, true);
    return await this.request('account/rateLimits/read', {});
  }

  // Reads applied model and effort defaults for a supported server version.
  async appliedDefaults(cwd: string, model: string): Promise<AppliedDefaults> {
    if (!this.defaultsQualified)
      return unavailableDefaults('This Codex version has no confirmed default-settings behavior.');
    const snapshot = await this.appliedDefaultsSnapshot(cwd);
    return snapshot
      ? this.withTierEvidence(
          readAppliedDefaults(snapshot.configuration, snapshot.catalog, snapshot.policy, model),
          snapshot,
        )
      : unavailableDefaults('Codex did not report its configuration or policy.');
  }

  private withTierEvidence(applied: AppliedDefaults, snapshot: CodexDefaultsSnapshot): AppliedDefaults {
    if (!this.tierReadingQualified || applied.status !== 'ready') return applied;
    return { ...applied, serviceTier: readServiceTierEvidence(snapshot.configuration, snapshot.policy) };
  }

  async appliedDefaultsSnapshot(cwd: string): Promise<CodexDefaultsSnapshot | null> {
    if (!this.defaultsQualified) return null;
    try {
      const [configuration, catalog, policy] = await Promise.all([
        this.request('config/read', { includeLayers: false, cwd }),
        this.models(),
        this.request('configRequirements/read', {}),
      ]);
      const safe = readDefaultConfiguration(configuration);
      const requirements = obj(policy);
      if (
        !safe ||
        !requirements ||
        !('requirements' in requirements) ||
        (requirements.requirements !== null && !obj(requirements.requirements))
      )
        return null;
      return {
        configuration: safe,
        catalog,
        policy: {
          requirements:
            requirements.requirements === null ? null : safeTierRequirements(requirements.requirements as Json),
        },
      };
    } catch {
      return null;
    }
  }

  async models(): Promise<Json | null> {
    const data: unknown[] = [];
    let cursor: string | null = null;
    try {
      do {
        const result = await this.request('model/list', {
          limit: 100,
          includeHidden: true,
          ...(cursor ? { cursor } : {}),
        });
        data.push(...arr(result.data));
        cursor = str(result.nextCursor);
      } while (cursor);
      return { data };
    } catch {
      return null;
    }
  }

  // Reads paginated MCP tool and authentication status without resources.
  async mcpStatus(): Promise<McpServer[]> {
    const threadId = this.threadId();
    const data: Json[] = [];
    let cursor: string | null = null;
    do {
      const result = await this.request('mcpServerStatus/list', {
        detail: 'toolsAndAuthOnly',
        ...(threadId ? { threadId } : {}),
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of arr(result.data)) {
        const server = obj(entry);
        if (server) {
          data.push(server);
        }
      }
      cursor = str(result.nextCursor);
    } while (cursor);
    return readCodexMcpServers(data, this.mcpStartup);
  }

  // Server archiving moves the rollout file and applies across Codex clients.
  async archive(threadId: string): Promise<void> {
    await this.request('thread/archive', { threadId });
  }

  async unarchive(threadId: string): Promise<void> {
    await this.request('thread/unarchive', { threadId });
  }

  // Names a thread through the server, which writes the name where every Codex client reads
  // it. A refusal rejects with the server's own message.
  async renameThread(threadId: string, name: string): Promise<void> {
    try {
      await this.request('thread/name/set', { threadId, name });
    } catch (error) {
      if (error instanceof RequestRefused) throw error;
      throw new SessionNameUncertain(error instanceof Error ? error.message : String(error));
    }
  }

  async listThreads(limit = 20): Promise<Json[]> {
    const result = await this.request('thread/list', { limit });
    return arr(result.data)
      .map((t) => obj(t))
      .filter((t): t is Json => t !== null);
  }

  // Answers approvals and questions in their corresponding protocol shapes.
  answer(id: string, answer: AskAnswer): boolean {
    const asked = this.asyncAsks.get(id);
    if (asked) {
      this.asyncAsks.delete(id);
      const text = answer.decision === 'answer' ? asyncReply(asked.ask.questions, answer.answers) : '';
      if (text) {
        void this.sendAsyncReply(id, asked, text);
      } else {
        // A dismissal sends nothing. No request is waiting on it, so the agent is not left
        // stalled, and the question stays readable in its Activity row.
        this.emit({ kind: 'askResolved', id, outcome: answer.decision === 'deny' ? 'declined' : 'unknown' });
      }
      return true;
    }
    const pending = this.askIds.get(id);
    if (!pending) {
      return false;
    }
    this.askIds.delete(id);
    try {
      if (pending.method === USER_INPUT) {
        // User-input requests take an answer map. Denial returns an empty map.
        if (answer.decision === 'deny') {
          this.write({ id: pending.requestId, result: { answers: {} } });
        } else {
          const answers: Record<string, { answers: string[] }> = {};
          const picked = answer.decision === 'answer' ? answer.answers : {};
          // An answer the reader wrote themselves rides in the same list as the labels. The
          // server takes a string it never offered and the model reads it back unchanged.
          for (const [question, given] of Object.entries(picked)) {
            answers[question] = { answers: [...given.labels, ...(given.written ? [given.written] : [])] };
          }
          this.write({ id: pending.requestId, result: { answers } });
        }
      } else {
        const decision: Decision = answer.decision === 'deny' ? 'decline' : 'accept';
        this.write({ id: pending.requestId, result: { decision } });
      }
    } catch {
      this.askIds.set(id, pending);
      this.emit({ kind: 'askResolved', id, outcome: 'failed' });
      this.emit({ kind: 'ask', ask: pending.ask });
      return false;
    }
    this.emit({ kind: 'askResolved', id, outcome: answer.decision === 'deny' ? 'declined' : 'unknown' });
    return true;
  }

  receive(line: string): void {
    const text = line.trim();
    if (!text) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.emit({ kind: 'error', message: 'The agent returned an unreadable response.' });
      return;
    }
    const message = obj(parsed);
    if (!message) {
      return;
    }

    const id = num(message.id);
    const method = str(message.method);

    // Both an id and a method: a request the server is waiting on us to answer.
    if (id !== null && method) {
      this.admit({ requestId: id, method, params: obj(message.params) ?? {} });
      return;
    }
    if (id !== null) {
      this.settle(id, message);
      return;
    }
    if (method) {
      this.admit({ requestId: null, method, params: obj(message.params) ?? {} });
    }
  }

  // Keeps messages of other sessions' threads out of this session on a shared child. No other child can hold such a
  // thread, so it sends no read and handles each message at once.
  private admit(message: ThreadMessage): void {
    const threadId = str(message.params.threadId);
    if (this.shared && threadId && message.method === 'mcpServer/startupStatus/updated') {
      // The status names a server only, so another session's server of the same name would replace this session's.
      const standing = this.standing(threadId);
      if (standing === 'own' || standing === 'subagent') this.deliver(message);
      return;
    }
    if (
      !this.shared ||
      !threadId ||
      (message.requestId === null && !/^(item|turn|serverRequest)\//.test(message.method))
    ) {
      this.deliver(message);
      return;
    }
    const held = this.heldMessages.get(threadId);
    if (held) {
      held.push(message);
      return;
    }
    if (message.requestId !== null) this.forgetFailedRead(threadId);
    const standing = this.standing(threadId);
    if (typeof standing === 'string') {
      this.deliverFrom(message, standing);
      return;
    }
    this.heldMessages.set(threadId, [message]);
    void this.releaseHeld(threadId);
  }

  private async releaseHeld(threadId: string): Promise<void> {
    const standing = await this.settledStanding(threadId);
    const held = this.heldMessages.get(threadId) ?? [];
    this.heldMessages.delete(threadId);
    if (this.closed) return;
    for (const message of held) this.deliverFrom(message, standing);
  }

  private deliverFrom(message: ThreadMessage, standing: Exclude<ThreadStanding, object>): void {
    if (standing === 'other') return;
    if (standing === 'unreadable') {
      // The thread can be a subagent's, so its approval requests and questions still show and close.
      if (message.requestId === null) this.settleClosedQuestions(message);
      if (message.requestId === null ? message.method !== 'serverRequest/resolved' : !ANSWERABLE.has(message.method))
        return;
    }
    this.deliver(message, standing === 'unreadable');
  }

  private deliver({ requestId, method, params }: ThreadMessage, unconfirmed = false): void {
    if (requestId !== null) {
      this.serverRequest(requestId, method, params, unconfirmed);
      return;
    }
    this.settleClosedQuestions({ requestId, method, params });
    this.notification(method, params);
  }

  // Follows known parents from a thread. A chain that reaches this session's thread belongs to a subagent. The result
  // is never saved, because a cleared session changes this thread.
  private standing(threadId: string): ThreadStanding {
    if (threadId === this.thread) return 'own';
    const seen = new Set<string>();
    for (let at = threadId; !seen.has(at);) {
      seen.add(at);
      const parent = this.threadParents.get(at);
      if (parent === undefined) return { unread: at };
      if (parent === false) return 'unreadable';
      if (parent === null) return 'other';
      if (parent === this.thread) return 'subagent';
      at = parent;
    }
    return 'other';
  }

  // Lets the next check of a thread read a parent again whose read failed.
  private forgetFailedRead(threadId: string): void {
    const seen = new Set<string>();
    for (let at: string | null | undefined | false = threadId; at && !seen.has(at);) {
      seen.add(at);
      const parent = this.threadParents.get(at);
      if (parent === false) this.threadParents.delete(at);
      at = parent;
    }
  }

  private async settledStanding(threadId: string): Promise<Exclude<ThreadStanding, object>> {
    for (;;) {
      const standing = this.standing(threadId);
      if (typeof standing === 'string') return standing;
      await this.readParent(standing.unread);
    }
  }

  private readParent(threadId: string): Promise<void> {
    const reading = this.parentReads.get(threadId);
    if (reading) return reading;
    const read = this.request(
      'thread/read',
      { threadId, includeTurns: false },
      undefined,
      undefined,
      THREAD_READ_DEADLINE_MS,
    )
      .then(
        (result) => {
          const thread = obj(result.thread);
          this.learnParent(threadId, thread ? str(thread.parentThreadId) : false);
          // A request shown after a failed read leaves without an answer once its thread is another session's.
          this.closeRequests((thread) => this.standing(thread) === 'other', 'cancelled');
          this.confirmRequests();
        },
        () => this.learnParent(threadId, false),
      )
      .finally(() => this.parentReads.delete(threadId));
    this.parentReads.set(threadId, read);
    return read;
  }

  // A thread change can classify a thread while its read is open. That classification stays.
  private learnParent(threadId: string, parent: string | null | false): void {
    if (!this.threadParents.has(threadId)) this.threadParents.set(threadId, parent);
  }

  // Makes the old thread, and each thread whose parent read is open or failed, another session's. The new thread has no
  // subagent yet, so none of them can be its own. Subagents with a known parent follow the old thread.
  private leaveThread(previous: string): void {
    for (const [threadId, parent] of this.threadParents) if (parent === false) this.threadParents.set(threadId, null);
    for (const threadId of this.parentReads.keys()) this.threadParents.set(threadId, null);
    this.threadParents.set(previous, null);
  }

  // Republishes each request shown after a failed read once its thread is known to be a subagent's.
  private confirmRequests(): void {
    for (const [id, open] of this.askIds) {
      const threadId = str(open.params.threadId);
      if (!open.unconfirmed || !threadId || this.standing(threadId) !== 'subagent') continue;
      open.unconfirmed = false;
      open.ask = this.requestAsk(id, open);
      this.emit({ kind: 'ask', ask: open.ask });
    }
  }

  // Whether a request that carries this child's launch token comes from this session. Codex passes the token to every
  // session on the child, so a shared child needs the requesting thread.
  admitsThread(threadId: string | undefined): boolean | Promise<boolean> {
    if (!this.shared) return true;
    if (!threadId) return false;
    this.forgetFailedRead(threadId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), THREAD_ADMISSION_DEADLINE_MS);
      timer.unref?.();
    });
    const admitted = this.settledStanding(threadId).then((standing) => standing === 'own' || standing === 'subagent');
    return Promise.race([admitted, late]).finally(() => clearTimeout(timer));
  }

  // Closes the open requests and closed questions of the threads that match, and sends no answer.
  private closeRequests(matches: (threadId: string) => boolean, closedOutcome: 'cancelled' | 'unknown'): void {
    for (const [id, open] of [...this.askIds]) {
      const threadId = str(open.params.threadId);
      if (!threadId || !matches(threadId)) continue;
      this.askIds.delete(id);
      this.emit({ kind: 'askResolved', id, outcome: 'cancelled' });
    }
    const settled = this.closedQuestions.filter(({ threadId }) => threadId !== null && matches(threadId));
    this.closedQuestions = this.closedQuestions.filter((question) => !settled.includes(question));
    for (const { id } of settled) this.emit({ kind: 'askResolved', id, outcome: closedOutcome });
  }

  private share(): void {
    if (this.shared) return;
    this.shared = true;
    for (const turnId of this.runningRootTurns) this.undecidedTurns.add(turnId);
    this.decideTurns();
  }

  // Reports each running turn that no prompt or compaction of this client owns. The decision waits while one of them
  // has no turn id yet.
  private decideTurns(): void {
    if (
      this.turns.some((turn) => turn.id === null) ||
      this.compaction?.turnId === null ||
      this.unanswered.some((receipt) => receipt.turnId === null)
    )
      return;
    for (const turnId of [...this.undecidedTurns]) {
      this.undecidedTurns.delete(turnId);
      if (!this.ownTurns.has(turnId)) this.emit({ kind: 'foreignTurn', turnId });
    }
  }

  private newMessageId(): string {
    const id = randomUUID();
    this.sentMessages.add(id);
    return id;
  }

  // The server closes a request for an answer and also when its turn ends or withdraws it. The closure can arrive before
  // or after the turn's ending. Only a new item in the question's turn shows that the turn went on with an answer.
  // An ending can arrive after a newer turn started, so it counts only for requests of its own turn.
  private settleClosedQuestions({ method, params }: ThreadMessage): void {
    const started = method === 'turn/started';
    const turnChanged = started || method === 'turn/completed' || method === 'turn/failed';
    if (!turnChanged && method !== 'item/started') return;
    const threadId = str(params.threadId);
    const turnId = str(obj(params.turn)?.id) ?? str(params.turnId);
    const concerns = (thread: string | null, turn: string | null): boolean =>
      thread === threadId && (started || (turnId !== null && turn === turnId));
    if (turnChanged)
      for (const open of this.askIds.values())
        if (concerns(str(open.params.threadId), str(open.params.turnId))) open.turnEnded = true;
    const settled = this.closedQuestions.filter((question) => concerns(question.threadId, question.turnId));
    if (!settled.length) return;
    this.closedQuestions = this.closedQuestions.filter((question) => !settled.includes(question));
    for (const { id } of settled) this.emit({ kind: 'askResolved', id, outcome: turnChanged ? 'unknown' : 'answered' });
  }

  // An answer sent from here already removed its entry, so its own notice finds none.
  private requestResolved(params: Json): void {
    const requestId = num(params.requestId);
    for (const [id, open] of this.askIds) {
      if (open.requestId !== requestId) continue;
      this.askIds.delete(id);
      if (open.ask.kind === 'question') {
        this.emit({ kind: 'askResolved', id, settling: true });
        if (open.turnEnded) this.emit({ kind: 'askResolved', id, outcome: 'unknown' });
        else
          this.closedQuestions.push({
            id,
            threadId: str(open.params.threadId),
            turnId: str(open.params.turnId),
          });
      } else this.emit({ kind: 'askResolved', id, outcome: 'unknown' });
      return;
    }
  }

  close(reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    // The connection ends with the child.
    this.remoteObserver = null;
    this.setRemoteState('off');
    this.remoteConnected?.('closed');
    this.remoteDisabled?.();
    for (const cancel of this.pendingPrompts) cancel();
    this.turns.splice(0);
    if (this.compaction) {
      this.failCompaction(this.compaction, new Error(reason));
    }
    this.unanswered = [];
    this.runningCompactionTurns.clear();
    this.activeCompactionItems.clear();
    this.lostCompactionIdentity = false;
    this.ambiguousCompaction = false;
    for (const [, waiting] of this.waiting) {
      if (waiting.timer) {
        clearTimeout(waiting.timer);
      }
      waiting.reject(new Error(reason));
    }
    this.waiting.clear();
    this.askIds.clear();
    this.asyncAsks.clear();
    this.heldMessages.clear();
    this.closedQuestions = [];
    this.undecidedTurns.clear();
  }

  private adoptThread(result: Json, started = false): string {
    const thread = obj(result.thread);
    const id = (thread && str(thread.id)) ?? str(result.threadId);
    if (!id) {
      throw new Error('the agent started a session without naming it');
    }
    const sandbox = obj(result.sandbox);
    const approvalPolicy = str(result.approvalPolicy) ?? obj(result.approvalPolicy);
    const approvalsReviewer = str(result.approvalsReviewer);
    const sandboxType = sandbox && str(sandbox.type);
    this.effectiveMode =
      approvalPolicy && approvalsReviewer && sandboxType
        ? { approvalPolicy, approvalsReviewer, sandbox: sandboxType }
        : null;
    const previous = this.thread;
    // The old thread is another session's from here. Its requests close under the old session, before the thread changes.
    if (this.shared && previous !== id) this.closeRequests((threadId) => threadId !== id, 'unknown');
    if (previous && previous !== id) this.leaveThread(previous);
    this.thread = id;
    const turns = thread?.turns;
    this.threadFirstTurn = started ? 'pending' : Array.isArray(turns) && turns.length ? 'had' : 'unknown';
    this.rolloutPath = str(thread?.path) ?? (previous === id ? this.rolloutPath : null);
    // The wire ignores another thread's turns, so that thread's receipts can never end.
    this.unanswered = this.unanswered.filter((receipt) => receipt.threadId === id);
    if (previous !== id) {
      this.lostCompactionIdentity = false;
      this.ambiguousCompaction = false;
      this.runningRootTurns.clear();
      this.undecidedTurns.clear();
      this.runningCompactionTurns.clear();
      this.activeCompactionItems.clear();
      this.runningCommands.clear();
    }
    // An answer to a question asked on another thread must never reach this one. A cleared
    // session starts a new thread, so its open questions close with it.
    for (const [askId, asked] of [...this.asyncAsks]) {
      if (asked.threadId !== id) {
        this.asyncAsks.delete(askId);
        this.emit({ kind: 'askResolved', id: askId, outcome: 'cancelled' });
      }
    }
    this.emit({
      kind: 'session',
      sessionId: id,
      previous,
      ...(this.effectiveMode ? { effectiveMode: this.effectiveMode } : {}),
    });
    return id;
  }

  private serverRequest(requestId: number, method: string, params: Json, unconfirmed: boolean): void {
    if (!ANSWERABLE.has(method)) {
      // Refuse unsupported requests so they cannot stall the turn or receive an invalid answer.
      this.write({ id: requestId, error: { code: -32601, message: `the panel cannot answer ${method}` } });
      return;
    }
    const itemId = str(params.itemId) ?? `codex-${requestId}`;
    const id = `${itemId}#${requestId}`;
    const ask = this.requestAsk(id, { method, params, itemId, unconfirmed });
    this.askIds.set(id, { requestId, method, params, itemId, ask, unconfirmed });
    this.emit({ kind: 'ask', ask });
  }

  private requestAsk(
    id: string,
    { method, params, itemId, unconfirmed }: Pick<OpenRequest, 'method' | 'params' | 'itemId' | 'unconfirmed'>,
  ): Ask {
    const ask = method === USER_INPUT ? this.userInputAsk(id, params) : this.approvalAsk(id, itemId, method, params);
    return unconfirmed ? { ...ask, unconfirmed } : ask;
  }

  // Rebuilds each open file approval of an item whose changes arrived after its request.
  private refreshFileApprovals(itemId: string): void {
    for (const [id, open] of this.askIds) {
      if (open.itemId !== itemId || open.method !== FILE_APPROVAL) continue;
      open.ask = this.requestAsk(id, open);
      this.emit({ kind: 'ask', ask: open.ask });
    }
  }

  private approvalAsk(id: string, itemId: string, method: string, params: Json): Ask {
    const command = str(params.command);
    const isFile = method === FILE_APPROVAL;
    const active = this.activeItems.get(itemId)?.item ?? null;
    const paths = isFile ? fileChangePaths(active) : [];
    const path = str(params.path) ?? str(params.filePath);
    const grantRoot = str(params.grantRoot) ?? str(params.grant_root);
    return {
      kind: 'permission',
      id,
      toolName: isFile ? 'Edit' : 'Bash',
      displayName: isFile ? 'File change' : 'Shell',
      description: str(params.reason) ?? '',
      input: command
        ? { command }
        : paths.length
          ? { paths }
          : path
            ? { file_path: path }
            : grantRoot
              ? { path: grantRoot }
              : params,
      toolUseId: itemId,
    };
  }

  // Converts synchronous questions to the shared question ask with answers keyed by question id.
  // The card always offers written input, so isOther does not change its choices.
  private userInputAsk(askId: string, params: Json): Ask {
    const questions: Question[] = [];
    for (const entry of arr(params.questions)) {
      const q = obj(entry);
      const text = q && str(q.question);
      const id = q && str(q.id);
      if (!text || !id) {
        continue;
      }
      const options: QuestionOption[] = [];
      for (const o of arr(q?.options)) {
        const option = obj(o);
        const label = option && (str(option.label) ?? str(option.value));
        if (label) {
          options.push({ label, description: (option && str(option.description)) ?? '' });
        }
      }
      questions.push({
        id,
        question: text,
        header: (q && str(q.header)) ?? '',
        options,
        // Codex says nothing about several answers per question, so one is assumed. A
        // question with no options at all is answered in the reader's own words, which the
        // card offers on every question.
        multiSelect: false,
        secret: q?.isSecret === true,
      });
    }
    return { kind: 'question', id: askId, questions, input: params, toolUseId: str(params.itemId) ?? '' };
  }

  // Async questions have titles and plain option labels, without individual ids or descriptions.
  // Their reply-envelope ids come from asyncQuestionId.
  private asyncQuestionAsk(itemId: string, questions: Json[]): Ask {
    const built: Question[] = [];
    questions.forEach((entry, index) => {
      const q = obj(entry);
      const title = q && str(q.title);
      if (!title) {
        return;
      }
      const options: QuestionOption[] = arr(q?.options)
        .map((label) => (typeof label === 'string' ? label : ''))
        .filter(Boolean)
        .map((label) => ({ label, description: '' }));
      built.push({
        id: asyncQuestionId(itemId, index),
        question: title,
        header: '',
        options,
        multiSelect: false,
        secret: false,
      });
    });
    return { kind: 'question', id: itemId, questions: built, input: {}, toolUseId: itemId, sendsNothing: true };
  }

  // Whether an ask stays open after its turn ends. An async question does: nothing on the
  // server waits for its answer, and the reader can still answer it into a new turn.
  outlivesTurn(id: string): boolean {
    return this.asyncAsks.has(id);
  }

  // Whether the turn that made a request still runs. On a shared child, an older turn can end after a newer one started.
  requestTurnRuns(id: string): boolean {
    const turnId = str(this.askIds.get(id)?.params.turnId);
    return this.shared && turnId !== null && this.runningRootTurns.has(turnId);
  }

  // Steers an answer into its running turn.
  // After the turn ends or the server refuses steering, send the same text as a prompt to the originating thread.
  // An unanswered request is never retried because its answer can already have arrived.
  private async sendAsyncReply(id: string, asked: AsyncAsk, text: string): Promise<void> {
    let stopped = false;
    let cancel!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      cancel = () => {
        stopped = true;
        resolve();
      };
    });
    const beforeWrite = () => {
      if (stopped) throw new Error('the answer was stopped before it reached the agent');
    };
    let fallback = false;
    let possibleDelivery = false;
    const writeAttempted = () => {
      possibleDelivery = true;
    };
    this.pendingPrompts.add(cancel);
    try {
      if (this.sessionSkills) await Promise.race([this.skillWorkReady(), cancelled]);
      beforeWrite();
      if (asked.turnId && asked.threadId) {
        try {
          await this.request(
            'turn/steer',
            {
              threadId: asked.threadId,
              input: [{ type: 'text', text }],
              expectedTurnId: asked.turnId,
              clientUserMessageId: this.newMessageId(),
            },
            beforeWrite,
            writeAttempted,
          );
          this.pendingPrompts.delete(cancel);
          this.emit({ kind: 'askResolved', id, outcome: 'answered' });
          return;
        } catch (error) {
          if (!(error instanceof RequestRefused)) throw error;
          possibleDelivery = false;
          if (stopped) throw error;
        }
      }
      if (asked.threadId !== null && asked.threadId !== this.thread) {
        this.pendingPrompts.delete(cancel);
        this.emit({
          kind: 'error',
          message: 'the session changed before the answer was sent, so it was not sent',
        });
        this.emit({ kind: 'askResolved', id, outcome: 'cancelled' });
        return;
      }
      beforeWrite();
      fallback = true;
      await this.prompt(text, undefined, beforeWrite, writeAttempted);
      // Acceptance opens the turn before the host settles answer delivery.
      this.pendingPrompts.delete(cancel);
      this.emit({ kind: 'askResolved', id, outcome: 'answered' });
    } catch (error) {
      this.pendingPrompts.delete(cancel);
      if (error instanceof RequestRefused) possibleDelivery = false;
      if (possibleDelivery || this.closed) {
        this.abandonAsyncReply(id);
        return;
      }
      // Nothing reached the agent, so the question is offered again while its thread is open.
      this.emit({ kind: 'error', message: `the answer did not reach the agent: ${(error as Error).message}` });
      if (asked.threadId === null || asked.threadId === this.thread) {
        this.asyncAsks.set(id, { ...asked, turnId: stopped || fallback ? null : asked.turnId });
        this.emit({ kind: 'askResolved', id, outcome: 'failed' });
        this.emit({ kind: 'ask', ask: asked.ask });
      } else {
        this.emit({ kind: 'askResolved', id, outcome: 'cancelled' });
      }
    } finally {
      this.pendingPrompts.delete(cancel);
    }
  }

  // A closed wire says nothing more, so the reason it closed stays the session's last error.
  // A request with no answer can still have delivered the reply, so it is not offered again.
  private abandonAsyncReply(id: string): void {
    if (this.closed) {
      return;
    }
    this.emit({
      kind: 'error',
      message: 'the agent did not confirm the answer to its question, so it was not sent again',
    });
    this.emit({ kind: 'askResolved', id, outcome: 'unknown' });
  }

  // An async question outlives its turn, but a steer naming that turn would be refused.
  private endAsyncAskTurn(params: Json): void {
    const turnId = str(obj(params.turn)?.id) ?? str(params.turnId);
    if (!turnId) {
      return;
    }
    for (const asked of this.asyncAsks.values()) {
      if (asked.turnId === turnId) {
        asked.turnId = null;
      }
    }
  }

  // A user message that is only a reply envelope answers async questions rather than asking
  // anything. It can come from another client on the same thread, and each question it
  // answers then leaves this panel too. The panel's own reply comes back the same way, after
  // its ask has already gone, and changes nothing.
  private resolveRepliedAsks(item: Json): void {
    const content = arr(item.content).map((entry) => obj(entry));
    if (!content.length || content.some((entry) => !entry || str(entry.type) !== 'text')) {
      return;
    }
    const replies = parseQuestionReply(content.map((entry) => str(entry?.text) ?? '').join(''));
    const answered = new Map<string, Set<string>>();
    for (const reply of replies ?? []) {
      const itemId = asyncQuestionItem(reply.questionItemId);
      if (itemId && this.asyncAsks.has(itemId)) {
        answered.set(itemId, (answered.get(itemId) ?? new Set()).add(reply.questionItemId));
      }
    }
    // One item can ask several questions, and a reply can answer some of them. The ask stays
    // open with the rest, and resolves when the last one is answered.
    for (const [itemId, questionIds] of answered) {
      const asked = this.asyncAsks.get(itemId)!;
      const open = asked.ask.questions.filter((question) => !questionIds.has(question.id));
      if (!open.length) {
        this.asyncAsks.delete(itemId);
        this.emit({ kind: 'askResolved', id: itemId, outcome: 'answered' });
      } else if (open.length < asked.ask.questions.length) {
        asked.ask = { ...asked.ask, questions: open };
        this.emit({ kind: 'ask', ask: asked.ask });
      }
    }
  }

  private notification(method: string, params: Json): void {
    switch (method) {
      case 'turn/started': {
        const turnId = this.rootTurn(params);
        if (turnId) {
          this.seeTurn(turnId);
          this.runningRootTurns.add(turnId);
          if (this.shared) this.undecidedTurns.add(turnId);
        }
        this.bindReaderCompaction();
        this.retryReaderCompactionTrace();
        this.startCompactionTurn(params);
        this.decideTurns();
        return;
      }
      case 'item/started':
        this.nativeItem(params, false);
        this.itemStarted(obj(params.item), params);
        return;
      case 'item/completed':
        this.nativeItem(params, true);
        this.noteForeignPrompt(params);
        this.itemCompleted(obj(params.item), params);
        return;
      case 'serverRequest/resolved':
        // An unshared child has no second client to answer a request, and its open requests keep their handling.
        if (this.shared) this.requestResolved(params);
        return;
      case 'remoteControl/status/changed':
        this.remoteStatus(params);
        return;
      case 'item/fileChange/patchUpdated': {
        const id = str(params.itemId);
        if (!id) {
          return;
        }
        const held = this.activeItems.get(id);
        const item: Json = {
          ...(held?.item ?? {}),
          type: 'fileChange',
          id,
          status: 'inProgress',
          changes: arr(params.changes),
        };
        this.activeItems.set(id, {
          type: 'fileChange',
          phase: held?.phase ?? '',
          delivery: held?.delivery ?? '',
          questions: held?.questions ?? null,
          item,
        });
        const activity = this.otherThread(params) ? null : codexItemActivity(item, 'running');
        if (activity) {
          this.emit({ kind: 'activity', activity });
        }
        this.refreshFileApprovals(id);
        return;
      }
      // Streams agent-message text from delta. item/completed supplies the complete message.
      case 'item/agentMessage/delta': {
        const text = str(params.delta);
        if (!text || this.otherThread(params)) {
          return;
        }
        const itemId = str(params.itemId);
        const active = itemId ? this.activeItems.get(itemId) : null;
        // Known async and commentary items accumulate activity text outside the reply stream.
        if (!itemId || !active || (active.phase !== 'commentary' && active.delivery !== 'async')) {
          this.emit({ kind: 'delta', text, ...(str(params.turnId) ? { nativeTurnId: str(params.turnId)! } : {}) });
          return;
        }
        const detail = (this.activityText.get(itemId) ?? '') + text;
        this.activityText.set(itemId, detail);
        this.emit({
          kind: 'activity',
          activity: {
            sourceId: itemId,
            kind: 'commentary',
            name: 'Update',
            headline: 'Working',
            detail,
            status: 'running',
          },
        });
        return;
      }
      case 'turn/completed':
        {
          this.bindReaderCompaction(this.rootTurn(params));
          this.nativeEnding(params);
          this.endRootTurn(params);
          this.endAsyncAskTurn(params);
          const outcome = turnOutcome(obj(params.turn));
          const compaction = this.finishCompaction(params, outcome);
          if (compaction) {
            this.emit({
              kind: 'turnEnd',
              outcome,
              ...(compaction.reader ? { readerCompaction: true as const } : {}),
              nativeTurnId: str(obj(params.turn)?.id) ?? str(params.turnId) ?? undefined,
            });
            return;
          }
          if (this.finishTurn(params, outcome)) {
            this.emit({
              kind: 'turnEnd',
              outcome,
              nativeTurnId: str(obj(params.turn)?.id) ?? str(params.turnId) ?? undefined,
            });
          }
        }
        return;
      case 'turn/failed':
        {
          this.bindReaderCompaction(this.rootTurn(params));
          this.nativeEnding(params, true);
          this.endRootTurn(params);
          this.endAsyncAskTurn(params);
          const outcome: TurnOutcome = {
            status: 'error',
            text: errorText(params.error),
            costUsd: null,
            turns: null,
            deniedTools: [],
          };
          const compaction = this.finishCompaction(params, outcome);
          if (compaction) {
            this.emit({
              kind: 'turnEnd',
              outcome,
              ...(compaction.reader ? { readerCompaction: true as const } : {}),
              nativeTurnId: str(obj(params.turn)?.id) ?? str(params.turnId) ?? undefined,
            });
            return;
          }
          if (this.finishTurn(params, outcome)) {
            this.emit({
              kind: 'turnEnd',
              outcome,
              nativeTurnId: str(obj(params.turn)?.id) ?? str(params.turnId) ?? undefined,
            });
          }
        }
        return;
      case 'account/rateLimits/updated':
        this.reportRateLimits(obj(params.rateLimits));
        return;
      case 'skills/changed':
        this.refreshCommandCatalog();
        return;
      case 'mcpServer/startupStatus/updated': {
        const name = str(params.name);
        if (name) {
          this.mcpStartup.set(name, {
            status: str(params.status) ?? '',
            error: str(params.error) ?? '',
          });
        }
        return;
      }
      default:
        return;
    }
  }

  remoteControlState(): RemoteControlState {
    return this.remoteState;
  }

  firstTurn(): FirstTurn {
    return this.threadFirstTurn;
  }

  // Connects Remote Control when it is off. In `connected` and `uncertain` it disconnects. No request starts a turn.
  // `prepare` runs directly before the enable, after the checks that can refuse it. A result from it ends the toggle
  // without an enable, and it throws when the target changed during the reads.
  // `observer` receives results that arrive after the toggle settled.
  async toggleRemoteControl(
    observer: (result: RemoteControlResult) => void,
    prepare?: () => Promise<RemoteControlResult | undefined>,
  ): Promise<RemoteControlResult> {
    if (this.closed) return { outcome: 'closed' };
    if (this.remoteState === 'connecting' || this.remoteState === 'disconnecting')
      return { outcome: 'busy', state: this.remoteState };
    if (this.remoteState === 'off') return await this.connectRemote(observer, prepare);
    this.remoteObserver = observer;
    return await this.disconnectRemote();
  }

  // Disconnects Remote Control so that another child can connect. The caller runs it between toggles and only in
  // `connected` or `uncertain`. Later results still go to the observer of this child's last toggle.
  async releaseRemoteControl(): Promise<RemoteControlResult> {
    return await this.disconnectRemote();
  }

  private async connectRemote(
    observer: (result: RemoteControlResult) => void,
    prepare?: () => Promise<RemoteControlResult | undefined>,
  ): Promise<RemoteControlResult> {
    if (!this.remoteQualified) return { outcome: 'refused', reason: '', late: false, cause: 'version' };
    this.setRemoteState('connecting');
    try {
      const account = obj((await this.request('account/read', { refreshToken: false })).account);
      if (account?.type !== 'chatgpt') {
        this.setRemoteState('off');
        return { outcome: 'refused', reason: '', late: false, cause: 'signIn' };
      }
      await this.strayDisable;
      const stopped = await prepare?.();
      if (stopped) {
        this.setRemoteState('off');
        return this.closed ? { outcome: 'closed' } : stopped;
      }
    } catch (error) {
      this.setRemoteState('off');
      if (this.closed) return { outcome: 'closed' };
      throw error;
    }
    if (this.closed) return { outcome: 'closed' };
    this.remoteObserver = observer;
    this.remoteRequested = true;
    this.remoteErrored = false;
    this.remoteEnvironment = null;
    this.remoteConnection++;
    this.remoteReporting = true;
    try {
      return await this.finishConnect();
    } finally {
      this.remoteReporting = false;
    }
  }

  private async finishConnect(): Promise<RemoteControlResult> {
    const connected = await this.enableRemote();
    if (connected === 'closed' || this.closed) return { outcome: 'closed' };
    if (connected instanceof Error) {
      // Codex refused the request, so nothing is connected. The disable covers an enable that failed part of the way.
      this.setRemoteState('off');
      this.disableStray();
      return { outcome: 'refused', reason: connected.message, late: false };
    }
    if (connected === 'deadline') {
      this.setRemoteState('disconnecting');
      const disabled = await this.disableRemote();
      if (this.closed) return { outcome: 'closed' };
      this.setRemoteState(disabled === 'off' ? 'off' : 'uncertain');
      return disabled === 'off'
        ? {
            outcome: 'refused',
            reason: '',
            late: false,
            cause: 'deadline',
            ...(this.remoteErrored ? { errored: true as const } : {}),
          }
        : { outcome: 'uncertain' };
    }
    const pairing = await this.remotePairing();
    if (this.closed) return { outcome: 'closed' };
    // The connection can end while the pairing is read, and then its pairing says nothing.
    if (this.remoteState !== 'connected') return { outcome: 'ended', reason: '' };
    return {
      outcome: 'connected',
      url: null,
      late: false,
      pairing,
      ...(this.remoteReconnecting ? { reconnecting: true as const } : {}),
    };
  }

  // Codex answers the enable at once and reports the connection later. An `errored` status is not final.
  private async enableRemote(): Promise<'connected' | 'closed' | 'deadline' | Error> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise((resolve) => {
        this.remoteConnected = resolve;
        timer = setTimeout(() => resolve('deadline'), REMOTE_CONNECT_DEADLINE_MS);
        timer.unref?.();
        this.request('remoteControl/enable', REMOTE_EPHEMERAL, undefined, undefined, REMOTE_CONNECT_DEADLINE_MS).then(
          (reply) => {
            this.remoteEnvironment = str(reply.environmentId) ?? this.remoteEnvironment;
            // A notification that overtook this reply already holds a newer status.
            if (this.remoteConnected === resolve && this.remoteState === 'connecting') this.remoteStatus(reply);
          },
          (error: Error) => {
            if (!(error instanceof NoAnswer)) resolve(error);
          },
        );
      });
    } finally {
      clearTimeout(timer);
      this.remoteConnected = null;
    }
  }

  private async disconnectRemote(): Promise<RemoteControlResult> {
    const from = this.remoteState;
    this.setRemoteState('disconnecting');
    const disabled = await this.disableRemote();
    if (this.closed) return { outcome: 'closed' };
    if (disabled === 'off') {
      this.setRemoteState('off');
      return { outcome: 'disconnected', late: false };
    }
    if (disabled !== 'unanswered' && from === 'connected') {
      this.setRemoteState('connected');
      return { outcome: 'refused', reason: disabled.message, late: false };
    }
    this.setRemoteState('uncertain');
    return { outcome: 'uncertain' };
  }

  // A `disabled` status settles the wait, and so does the successful answer to any disable of this connection. Either
  // also outranks a refusal or a deadline that settled the wait just before it.
  private async disableRemote(): Promise<'off' | 'unanswered' | Error> {
    const connection = this.remoteConnection;
    let off = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await new Promise<'off' | 'unanswered' | Error>((resolve) => {
        this.remoteDisabled = () => {
          off = true;
          resolve('off');
        };
        timer = setTimeout(() => resolve('unanswered'), REMOTE_ANSWER_DEADLINE_MS);
        timer.unref?.();
        this.request('remoteControl/disable', REMOTE_EPHEMERAL, undefined, undefined, REMOTE_LATE_ANSWER_MS).then(
          () => {
            if (connection === this.remoteConnection) this.remoteTurnedOff();
          },
          (error: Error) => resolve(error instanceof NoAnswer ? 'unanswered' : error),
        );
      });
      return off ? 'off' : answer;
    } finally {
      clearTimeout(timer);
      this.remoteDisabled = null;
    }
  }

  // Codex confirmed that the current connection is off. A waiting disable takes the result. A connection that is still
  // being made keeps waiting for `connected` or its deadline.
  private remoteTurnedOff(): void {
    if (this.closed || this.remoteState === 'off' || this.remoteState === 'connecting') return;
    if (this.remoteState === 'disconnecting') {
      this.remoteDisabled?.();
      return;
    }
    const uncertain = this.remoteState === 'uncertain';
    this.setRemoteState('off');
    if (uncertain) this.remoteObserver?.({ outcome: 'disconnected', late: true });
    else if (!this.remoteReporting) this.remoteObserver?.({ outcome: 'ended', reason: '' });
  }

  // Ends a connection that no toggle asked for.
  private disableStray(): void {
    if (this.strayDisable || this.closed) return;
    this.strayDisable = this.request('remoteControl/disable', REMOTE_EPHEMERAL).then(
      () => {
        this.strayDisable = null;
      },
      () => {
        this.strayDisable = null;
      },
    );
  }

  // Reads one status from a notification or from the enable's reply.
  private remoteStatus(params: Json): void {
    const status = str(params.status);
    if (status === 'connected') this.share();
    if (!this.remoteRequested) {
      if (status === 'connected' || status === 'connecting') this.disableStray();
      return;
    }
    this.remoteEnvironment = str(params.environmentId) ?? this.remoteEnvironment;
    if (this.remoteState === 'connecting') {
      if (status === 'errored') this.remoteErrored = true;
      if (status !== 'connected') return;
      this.setRemoteState('connected');
      this.remoteConnected?.('connected');
      return;
    }
    if (status === 'disabled') {
      this.remoteTurnedOff();
      return;
    }
    if (status !== 'connected' && status !== 'connecting' && status !== 'errored') return;
    const reconnecting = status !== 'connected';
    if (reconnecting === this.remoteReconnecting) return;
    this.remoteReconnecting = reconnecting;
    this.emitRemoteState();
  }

  private setRemoteState(state: RemoteControlState): void {
    if (state === 'off') {
      this.remoteRequested = false;
      this.remoteReconnecting = false;
    }
    if (this.remoteState === state) return;
    this.remoteState = state;
    this.emitRemoteState();
  }

  private emitRemoteState(): void {
    this.emit({
      kind: 'remoteControl',
      state: this.remoteState,
      ...(this.remoteReconnecting ? { reconnecting: true as const } : {}),
    });
  }

  // Reads whether a phone or a tablet is paired, and asks for a code only when Codex lists none.
  private async remotePairing(): Promise<RemoteControlPairing> {
    const environmentId = this.remoteEnvironment;
    if (!environmentId) return { kind: 'unknown' };
    const deadline = Date.now() + REMOTE_ANSWER_DEADLINE_MS;
    const ask = (method: string, params: Json): Promise<Json> =>
      this.request(method, params, undefined, undefined, Math.max(0, deadline - Date.now()));
    try {
      const seen = new Set<string>();
      let untyped = false;
      for (let cursor: string | null = null; ;) {
        if (this.remoteState !== 'connected') return { kind: 'unknown' };
        const page: Json = await ask('remoteControl/client/list', { environmentId, ...(cursor ? { cursor } : {}) });
        if (!Array.isArray(page.data)) return { kind: 'unknown' };
        for (const client of page.data) {
          const type = str(obj(client)?.deviceType)?.toLowerCase();
          if (type === 'phone' || type === 'tablet') return { kind: 'paired' };
          if (!type) untyped = true;
        }
        cursor = str(page.nextCursor);
        if (!cursor) break;
        if (seen.has(cursor)) return { kind: 'unknown' };
        seen.add(cursor);
      }
      if (untyped || this.remoteState !== 'connected') return { kind: 'unknown' };
      const started = await ask('remoteControl/pairing/start', { manualCode: true });
      const code = str(started.manualPairingCode);
      const expiresAt = num(started.expiresAt);
      return code && expiresAt !== null ? { kind: 'code', code, expiresAt: expiresAt * 1000 } : { kind: 'unknown' };
    } catch {
      return { kind: 'unknown' };
    }
  }

  private noteForeignPrompt(params: Json): void {
    const item = obj(params.item);
    if (!this.shared || this.otherThread(params) || item?.type !== 'userMessage') return;
    const clientId = str(item.clientId);
    if (clientId && this.sentMessages.has(clientId)) return;
    const turnId = str(params.turnId);
    // A compaction turn holds no user message, so this turn is not the one that a waiting compaction expects.
    if (turnId && this.turns.every((turn) => turn.id !== null) && this.undecidedTurns.delete(turnId))
      this.emit({ kind: 'foreignTurn', turnId });
    this.emit({ kind: 'foreignPrompt', turnId });
  }

  private pendingCompaction(threadId: string): PendingCompaction {
    let resolveStarted!: (turnId: string) => void;
    let rejectStarted!: (error: Error) => void;
    let resolveFinished!: (outcome: CompactionOutcome) => void;
    let rejectFinished!: (error: Error) => void;
    const started = new Promise<string>((resolve, reject) => {
      resolveStarted = resolve;
      rejectStarted = reject;
    });
    const finished = new Promise<CompactionOutcome>((resolve, reject) => {
      resolveFinished = resolve;
      rejectFinished = reject;
    });
    // Either promise can settle before its caller reaches the corresponding await.
    void started.catch(() => undefined);
    void finished.catch(() => undefined);
    return {
      requestId: null,
      generation: ++this.compactions,
      threadId,
      turnId: null,
      started,
      resolveStarted,
      rejectStarted,
      finished,
      resolveFinished,
      rejectFinished,
      replacementInstalled: false,
    };
  }

  private nativeItem(params: Json, completed: boolean): void {
    const sessionId = str(params.threadId);
    const turnId = str(params.turnId);
    const item = obj(params.item);
    const toolId = str(item?.id);
    if (!sessionId || sessionId !== this.thread || !turnId || !item || !toolId) return;
    const base = { provider: 'codex' as const, sessionId, turnId, generation: null, evidence: params };
    if (item.type === 'commandExecution' && str(item.command)) {
      if (completed) this.runningCommands.delete(toolId);
      else if (item.source === 'unifiedExecStartup' && typeof item.processId === 'string')
        this.runningCommands.add(toolId);
      if (completed)
        this.emit({
          kind: 'native',
          event: { ...base, kind: 'toolEnd', toolId, success: item.status === 'completed' && item.exitCode === 0 },
        });
      else
        this.emit({
          kind: 'native',
          event: {
            ...base,
            kind: 'toolStart',
            toolId,
            command: str(item.command)!,
            initiating:
              item.status === 'inProgress' &&
              ((item.source === 'agent' && item.processId === null) ||
                (item.source === 'unifiedExecStartup' && typeof item.processId === 'string')),
          },
        });
    }
    if (item.type === 'contextCompaction') {
      if (this.runningRootTurns.has(turnId)) {
        this.runningCompactionTurns.add(turnId);
        const items = this.activeCompactionItems.get(turnId) ?? new Set<string>();
        if (completed) items.delete(toolId);
        else items.add(toolId);
        if (items.size) this.activeCompactionItems.set(turnId, items);
        else this.activeCompactionItems.delete(turnId);
      }
      this.bindReaderCompaction(completed ? turnId : null);
      if (this.shared && this.undecidedTurns.has(turnId)) {
        this.startCompactionTurn(params, true);
        this.decideTurns();
      }
      if (completed && this.compaction?.turnId === turnId && this.compaction.threadId === sessionId) {
        this.compaction.replacementInstalled = true;
        this.compaction.reader?.ending();
      }
      const generation = this.compactionTurn(turnId);
      this.emit({
        kind: 'native',
        event: { ...base, generation, kind: 'compact', stage: completed ? 'itemEnd' : 'itemStart' },
      });
    }
  }

  // Names the generation of the compaction that owns a turn, or null for any other turn.
  private compactionTurn(turnId: string): number | null {
    if (this.compaction?.turnId === turnId) return this.compaction.generation;
    return this.unanswered.find((receipt) => receipt.turnId === turnId)?.generation ?? null;
  }

  private nativeEnding(params: Json, failed = false): void {
    const sessionId = str(params.threadId);
    const turnId = str(obj(params.turn)?.id) ?? str(params.turnId);
    if (!sessionId || sessionId !== this.thread || !turnId) return;
    const base = { provider: 'codex' as const, sessionId, turnId, generation: null, evidence: params };
    const generation = this.compactionTurn(turnId);
    if (generation !== null || this.runningCompactionTurns.has(turnId)) {
      this.emit({ kind: 'native', event: { ...base, generation, kind: 'compact', stage: 'turnEnd' } });
    }
    if (generation === null)
      this.emit({
        kind: 'native',
        event: { ...base, kind: 'rootEnd', success: !failed && obj(params.turn)?.status === 'completed' },
      });
  }

  private endRootTurn(params: Json): void {
    const turnId = this.rootTurn(params);
    if (!turnId) return;
    this.seeTurn(turnId);
    this.runningRootTurns.delete(turnId);
    this.undecidedTurns.delete(turnId);
    this.runningCompactionTurns.delete(turnId);
    this.activeCompactionItems.delete(turnId);

    this.endedRootTurns += 1;
    if (!this.compaction && !this.unanswered.length && !this.runningRootTurns.size) this.ambiguousCompaction = false;
  }

  // On a shared child, another client can start a turn while a compaction waits for its own. The compaction then takes
  // a turn only once the turn shows a `contextCompaction` item.
  private startCompactionTurn(params: Json, compacting = !this.shared): void {
    const pending = this.compaction;
    const turnId = str(obj(params.turn)?.id) ?? str(params.turnId);
    if (!turnId || str(params.threadId) !== this.thread || this.compactionTurn(turnId) !== null) return;
    const unbound = this.unanswered.filter((receipt) => receipt.turnId === null);
    const candidates = unbound.length + (pending && pending.turnId === null ? 1 : 0);
    if (candidates > 1 || (candidates > 0 && !this.shared && this.runningRootTurns.size > 1))
      this.ambiguousCompaction = true;
    if (this.lostCompactionIdentity || this.ambiguousCompaction || this.turns.length > 0 || !compacting) return;
    const late = unbound[0];
    if (late && !late.traceId && candidates === 1) {
      const turnId = str(obj(params.turn)?.id) ?? str(params.turnId);
      if (str(params.threadId) !== late.threadId || !turnId) return;
      late.turnId = turnId;
      this.ownTurns.add(turnId);
      this.runningCompactionTurns.add(turnId);
      this.emit({
        kind: 'native',
        event: {
          kind: 'compact',
          provider: 'codex',
          sessionId: late.threadId,
          turnId,
          generation: late.generation,
          evidence: params,
          stage: 'turnStart',
        },
      });
      return;
    }
    if (!pending || pending.reader || pending.turnId) {
      return;
    }
    const threadId = str(params.threadId);
    if (threadId && threadId !== pending.threadId) {
      return;
    }
    pending.turnId = turnId;
    this.ownTurns.add(turnId);
    this.runningCompactionTurns.add(turnId);
    if (threadId === pending.threadId)
      this.emit({
        kind: 'native',
        event: {
          kind: 'compact',
          provider: 'codex',
          sessionId: threadId,
          turnId,
          generation: pending.generation,
          evidence: params,
          stage: 'turnStart',
        },
      });
    pending.resolveStarted(turnId);
  }

  // The start reply contains no turn ID. Codex saves the request's trace ID on its task start.
  private bindReaderCompaction(ending: string | null = null): void {
    const pending = this.compaction;
    const active = pending?.requestId != null && pending.turnId === null ? pending.traceId : undefined;
    const late = this.unanswered.filter((receipt) => receipt.traceId && receipt.turnId === null);
    if ((!active && !late.length) || !this.rolloutPath || !this.runningRootTurns.size) return;
    let lines: string[];
    try {
      lines = readTailLines(this.rolloutPath, COMPACTION_TRACE_BYTES).lines;
    } catch {
      return;
    }
    for (const line of lines) {
      if (!line.includes('"trace_id"') || !(line.includes('task_started') || line.includes('turn_started'))) continue;
      let record: Json | null;
      try {
        record = obj(JSON.parse(line));
      } catch {
        continue;
      }
      if (record?.type !== 'event_msg') continue;
      const evidence = obj(record.payload);
      if (evidence?.type !== 'task_started' && evidence?.type !== 'turn_started') continue;
      const trace = str(evidence.trace_id);
      const turnId = str(evidence.turn_id);
      if (!trace || !turnId || !this.runningRootTurns.has(turnId) || this.compactionTurn(turnId) !== null) continue;
      const owner = trace === active ? pending : late.find((receipt) => receipt.traceId === trace);
      if (!owner || owner.threadId !== this.thread || owner.turnId !== null) continue;
      owner.turnId = turnId;
      this.ownTurns.add(turnId);
      if (pending && owner === pending) {
        clearTimeout(pending.traceRetry);
        pending.replacementInstalled =
          this.runningCompactionTurns.has(turnId) && !this.activeCompactionItems.has(turnId);
        pending.resolveStarted(turnId);
        if (pending.replacementInstalled || turnId === ending) pending.reader?.ending();
      }
      this.runningCompactionTurns.add(turnId);
      this.emit({
        kind: 'native',
        event: {
          kind: 'compact',
          provider: 'codex',
          sessionId: owner.threadId,
          turnId,
          generation: owner.generation,
          evidence,
          stage: 'turnStart',
        },
      });
      if (pending && owner === pending && turnId !== ending && pending.reader?.signal.aborted)
        this.interruptCompaction(pending);
    }
    this.decideTurns();
  }

  private retryReaderCompactionTrace(): void {
    const pending = this.compaction;
    if (!pending?.traceId || pending.turnId || pending.traceRetry || !this.rolloutPath) return;
    const reads = pending.traceReads ?? 0;
    const delay = COMPACTION_TRACE_RETRIES[reads];
    if (delay === undefined) return;
    pending.traceReads = reads + 1;
    pending.traceRetry = setTimeout(() => {
      pending.traceRetry = undefined;
      this.bindReaderCompaction();
      this.retryReaderCompactionTrace();
    }, delay);
    pending.traceRetry.unref?.();
  }

  private finishCompaction(params: Json, outcome: TurnOutcome): PendingCompaction | null {
    if (str(params.threadId) !== this.thread) return null;
    // The late turn of an unanswered compaction ends its receipt and never settles a later compaction.
    const ended = str(obj(params.turn)?.id) ?? str(params.turnId);
    if (ended && this.unanswered.some((receipt) => receipt.turnId === ended)) {
      this.unanswered = this.unanswered.filter((receipt) => receipt.turnId !== ended);
      if (!this.unanswered.length && !this.compaction && !this.runningRootTurns.size) this.ambiguousCompaction = false;
      return null;
    }
    const pending = this.compaction;
    if (!pending) {
      return null;
    }
    const threadId = str(params.threadId);
    if (threadId && threadId !== pending.threadId) {
      return null;
    }
    const turnId = str(obj(params.turn)?.id) ?? str(params.turnId);
    if (!turnId || pending.turnId !== turnId) {
      return null;
    }
    this.compaction = null;
    pending.reader?.ending();
    clearTimeout(pending.cancelDeadline);
    clearTimeout(pending.traceRetry);
    if (pending.startRefused) {
      pending.resolveFinished('unknown');
    } else if (outcome.status === 'ok' || (pending.reader && pending.replacementInstalled)) {
      pending.resolveFinished('completed');
    } else if (pending.interrupt) {
      void pending.interrupt.then((accepted) =>
        pending.resolveFinished(
          accepted && !pending.startRefused && outcome.status === 'interrupted' ? 'canceled' : 'unknown',
        ),
      );
    } else if (pending.reader?.signal.aborted) {
      pending.resolveFinished('unknown');
    } else {
      // Use the server's reason when present. An interrupted compaction has a fallback message.
      // Other failures keep an empty reason so the panel can report that none was supplied.
      if (outcome.status === 'interrupted') {
        pending.rejectFinished(new Error(outcome.text || 'the compaction was interrupted'));
      } else {
        pending.rejectFinished(new Error(outcome.text));
      }
    }
    return pending;
  }

  private failCompaction(pending: PendingCompaction, error: Error): void {
    clearTimeout(pending.cancelDeadline);
    clearTimeout(pending.traceRetry);
    if (this.compaction === pending) {
      this.compaction = null;
    }
    if (!this.unanswered.length && !this.compaction && !this.runningRootTurns.size) this.ambiguousCompaction = false;
    pending.rejectStarted(error);
    pending.rejectFinished(error);
    this.decideTurns();
  }

  private finishTurn(params: Json, outcome: TurnOutcome): boolean {
    const turnId = str(obj(params.turn)?.id) ?? str(params.turnId);
    if (!turnId) {
      return false;
    }
    const threadId = str(params.threadId);
    const ended = this.turns.filter((active) => active.id === turnId && (!threadId || threadId === active.threadId));
    const pending = this.turns.filter((active) => active.id === null && (!threadId || threadId === active.threadId));
    if (ended.length) {
      for (const active of ended) {
        this.forgetTurn(active);
      }
      for (const active of pending) {
        active.endingsBeforeStart.set(turnId, { outcome, emitted: true });
      }
      return true;
    }
    for (const active of pending) {
      const recorded = active.endingsBeforeStart.get(turnId);
      active.endingsBeforeStart.set(turnId, { outcome, emitted: recorded?.emitted ?? false });
    }
    // On a shared child, a subagent's ending leaves this session's turn and its open asks alone.
    return this.turns.length === 0 && (!this.shared || !this.otherThread(params));
  }

  private markEndingEmitted(threadId: string, turnId: string): void {
    for (const active of this.turns) {
      if (active.threadId !== threadId) {
        continue;
      }
      const ending = active.endingsBeforeStart.get(turnId);
      if (ending) {
        ending.emitted = true;
      }
    }
  }

  private forgetTurn(active: ActiveTurn): boolean {
    const index = this.turns.indexOf(active);
    if (index < 0) {
      return false;
    }
    this.turns.splice(index, 1);
    return true;
  }

  private itemStarted(item: Json | null, params: Json): void {
    if (!item) {
      return;
    }
    const type = str(item.type);
    const id = str(item.id);
    if (!type || !id) {
      return;
    }
    this.activeItems.set(id, {
      type,
      phase: str(item.phase) ?? '',
      delivery: str(item.delivery) ?? '',
      // null means no question array. Arrays retain raw entries for itemCompleted to validate.
      // Entries without titles do not produce questions.
      questions: Array.isArray(item.questions) ? (item.questions as Json[]) : null,
      item,
    });
    this.refreshFileApprovals(id);
    if (this.otherThread(params)) return;
    if (type === 'reasoning') {
      this.emit({
        kind: 'activity',
        activity: {
          sourceId: id,
          kind: 'reasoning',
          name: 'Reasoning',
          headline: 'Thinking',
          detail: '',
          status: 'running',
        },
      });
      return;
    }
    const activity = codexItemActivity(item, 'running');
    if (activity) {
      this.emit({ kind: 'activity', activity });
    }
  }

  private itemCompleted(item: Json | null, params: Json): void {
    if (!item) {
      return;
    }
    const id = str(item.id);
    const active = id ? this.activeItems.get(id) : null;
    const type = str(item.type) ?? active?.type ?? '';
    const phase = str(item.phase) ?? active?.phase ?? '';
    const delivery = str(item.delivery) ?? active?.delivery ?? '';
    const questions = Array.isArray(item.questions)
      ? (item.questions as Json[])
      : item.questions === null
        ? null
        : (active?.questions ?? null);
    const completedItem = active ? { ...active.item, ...item, type, phase } : item;
    const other = this.otherThread(params);
    const report = (event: WireEvent): void => {
      if (!other) this.emit(event);
    };
    if (type === 'agentMessage') {
      const text = itemText(completedItem);
      // Async tools can set final_answer without ending the turn.
      // delivery identifies those items and keeps them out of the reply stream.
      if (delivery === 'async') {
        // Only entries with titles produce questions. An empty ask remains an activity message.
        const ask = id && questions ? this.asyncQuestionAsk(id, questions) : null;
        if (id && ask && ask.kind === 'question' && ask.questions.length > 0) {
          this.asyncAsks.set(id, {
            threadId: str(params.threadId) ?? this.thread,
            turnId: str(params.turnId),
            ask,
          });
          this.emit({ kind: 'ask', ask });
          // The ask leaves the live panel once the reader answers or dismisses it. For this
          // thread's ask, a done Activity row keeps the question and its options visible.
          report({
            kind: 'activity',
            activity: {
              sourceId: id,
              kind: 'commentary',
              name: 'Update',
              headline: 'Asked',
              detail: ask.questions
                .map((q) => [q.question, ...q.options.map((option) => `- ${option.label}`)].join('\n'))
                .join('\n\n'),
              status: 'done',
            },
          });
        } else if (id) {
          report({
            kind: 'activity',
            activity: {
              sourceId: id,
              kind: 'commentary',
              name: 'Update',
              headline: 'Said',
              detail: text,
              status: 'done',
            },
          });
        }
      } else if (phase === 'commentary' && id && text) {
        report({
          kind: 'activity',
          activity: {
            sourceId: id,
            kind: 'commentary',
            name: 'Update',
            headline: 'Worked',
            detail: text,
            status: 'done',
          },
        });
      } else if (phase !== 'commentary' && text) {
        report({
          kind: 'text',
          text,
          ...(id ? { sourceId: id } : {}),
          ...(str(params.turnId) ? { nativeTurnId: str(params.turnId)! } : {}),
        });
      }
    } else if (type === 'userMessage') {
      this.resolveRepliedAsks(completedItem);
    } else if (type === 'reasoning' && id) {
      const detail = reasoningSummary(completedItem);
      report({
        kind: 'activity',
        activity: {
          sourceId: id,
          kind: 'reasoning',
          name: 'Reasoning',
          headline: detail ? 'Reasoned' : 'Thinking',
          detail,
          status: completedStatus(item),
        },
      });
    } else {
      const activity = codexItemActivity(completedItem, completedStatus(completedItem));
      if (activity) {
        report({ kind: 'activity', activity });
      }
    }
    if (id) {
      this.activeItems.delete(id);
      this.activityText.delete(id);
    }
  }

  // Reports available primary and secondary windows in that order.
  // Named updates retain their model scope. The usage strip chooses the binding window.
  private reportRateLimits(limits: Json | null): void {
    const scope = (limits && str(limits.limitName)) ?? '';
    const limitId = limits && str(limits.limitId);
    // Account updates without limitId remain unscoped.
    // Other identified buckets need a readable name to keep their figures separate from the account aggregate.
    if (limitId && limitId !== 'codex' && !scope.trim()) {
      return;
    }
    for (const limit of readLimits(limits, scope)) {
      this.emit({ kind: 'rateLimit', limit, creditResetsAtSeconds: null });
    }
  }

  // Takes one request out of the map and stops its clock. Every path that settles a request
  // goes through here, so no timer outlives the request it belongs to.
  private take(id: number): Waiting | null {
    const waiting = this.waiting.get(id);
    if (!waiting) {
      return null;
    }
    this.waiting.delete(id);
    if (waiting.timer) {
      clearTimeout(waiting.timer);
    }
    return waiting;
  }

  private settle(id: number, message: Json): void {
    const failure = obj(message.error);
    const pending = this.compaction;
    const refusedCompaction = failure && pending?.requestId === id && pending.reader ? pending : null;
    // A native turn ending can follow the refusal in the same stdout chunk.
    if (refusedCompaction) refusedCompaction.startRefused = true;
    const waiting = this.take(id);
    if (!waiting) {
      const receipt = this.unanswered.find((entry) => entry.requestId === id);
      if (refusedCompaction?.turnId) refusedCompaction.reader?.unknown();
      if (receipt && failure) {
        // A refusal cannot remove a turn the server already reported as running.
        if (receipt.turnId === null) this.unanswered = this.unanswered.filter((entry) => entry !== receipt);
        this.decideTurns();
        if (!this.unanswered.length && !this.compaction && !this.runningRootTurns.size)
          this.ambiguousCompaction = false;
        this.emit({
          kind: 'native',
          event: {
            kind: 'compact',
            provider: 'codex',
            sessionId: receipt.threadId,
            turnId: receipt.turnId,
            generation: receipt.generation,
            evidence: { error: str(failure.message) ?? 'the agent refused the request' },
            stage: 'refused',
          },
        });
      }
      return;
    }
    if (failure) {
      waiting.reject(
        new RequestRefused(str(failure.message) ?? 'the agent refused the request', failure.code, failure.data),
      );
    } else if (waiting.strictResult && !obj(message.result))
      waiting.reject(new Error('Codex returned an unreadable response.'));
    else waiting.resolve(obj(message.result) ?? {});
  }

  private request(
    method: string,
    params: Json,
    beforeWrite?: (id: number) => void,
    writeAttempted?: () => void,
    deadlineMs = this.deadlineMs,
    strictResult = false,
    traceparent?: string,
  ): Promise<Json> {
    if (this.closed) {
      return Promise.reject(new Error('the agent is no longer running'));
    }
    const id = ++this.nextId;
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        const late = this.take(id);
        if (late) {
          late.reject(new NoAnswer('the agent did not answer'));
        }
      }, deadlineMs);
      // A pending request timer must not keep the extension host process alive.
      if (typeof timer === 'object' && typeof timer.unref === 'function') {
        timer.unref();
      }
      this.waiting.set(id, { resolve, reject, timer, strictResult });
      try {
        beforeWrite?.(id);
        if (this.closed) throw new Error('the agent is no longer running');
        writeAttempted?.();
        if (this.closed) throw new Error('the agent is no longer running');
        if (method === 'turn/start' || method === 'turn/steer' || method === 'thread/compact/start')
          this.wroteInput = true;
        this.write({ id, method, params, ...(traceparent ? { trace: { traceparent } } : {}) });
      } catch (error) {
        this.take(id)?.reject(error as Error);
      }
    });
  }

  private notify(method: string, params: Json): void {
    this.write({ method, params });
  }

  private write(message: Json): void {
    if (this.closed) {
      return;
    }
    this.send(JSON.stringify(message) + '\n');
  }
}

// Codex splits one server reading across the list response and startup notifications. The
// list names tools as an object keyed by tool name, unlike Claude's array, and publishes no
// config scope. Rows are read-only because app-server has no per-server toggle request.
export function readCodexMcpServers(
  entries: readonly Json[],
  startup: ReadonlyMap<string, McpStartup> = new Map(),
): McpServer[] {
  const servers: McpServer[] = [];
  for (const entry of entries) {
    const name = str(entry.name);
    if (!name) {
      continue;
    }
    const state = startup.get(name);
    const serverInfo = obj(entry.serverInfo);
    const tools = obj(entry.tools);
    servers.push({
      name,
      status: state?.status ?? (serverInfo ? 'ready' : (str(entry.authStatus) ?? '')),
      error: state?.error ?? '',
      tools: tools ? Object.keys(tools) : [],
      scope: '',
      title: (serverInfo && (str(serverInfo.title) ?? str(serverInfo.name))) ?? '',
      mutable: false,
    });
  }
  return servers;
}

// Names five-hour and seven-day windows. Other durations retain their minute count.
const WINDOW_NAMES: Record<number, string> = { 300: 'five_hour', 10080: 'seven_day' };

function windowName(minutes: number): string {
  return Object.prototype.hasOwnProperty.call(WINDOW_NAMES, minutes) ? WINDOW_NAMES[minutes] : `${minutes}_minute`;
}

// Groups five-hour windows as session and seven-day windows as weekly.
// Other durations remain ungrouped.
const WINDOW_GROUPS: Record<number, string> = { 300: 'session', 10080: 'weekly' };

function windowGroup(minutes: number): string {
  return Object.prototype.hasOwnProperty.call(WINDOW_GROUPS, minutes) ? WINDOW_GROUPS[minutes] : '';
}

// Converts primary and secondary limits to panel fractions in that order.
// Both request responses and notifications use this decoder.
// rateLimitsByLimitId inventory is excluded. Live named updates supply their own scope.
function readLimits(limits: Json | null, scope: string): RateLimit[] {
  if (!limits) {
    return [];
  }
  const status = str(limits.rateLimitReachedType) ?? '';
  const out: RateLimit[] = [];
  for (const key of ['primary', 'secondary']) {
    const window = obj(limits[key]);
    const used = window === null ? null : num(window.usedPercent);
    if (window === null || used === null) {
      continue;
    }
    const minutes = num(window.windowDurationMins) ?? 0;
    out.push({
      window: windowName(minutes),
      utilization: used / 100,
      resetsAtSeconds: num(window.resetsAt),
      status,
      group: windowGroup(minutes),
      scope,
    });
  }
  return out;
}

// Reads account usage from rateLimits, or returns null when no window has a used percentage.
export function readRateLimits(payload: unknown, readAt: number): UsageReading | null {
  const answer = obj(payload);
  const limits = obj(answer?.rateLimits);
  // The top-level object is the account aggregate. Named model buckets beside it remain
  // inventory until the server actively publishes one as a live update.
  const read = readLimits(limits, '');
  if (!read.length) {
    return null;
  }
  return {
    plan: (limits && str(limits.planType)) ?? '',
    limits: read,
    complete: true,
    spend: null,
    creditResetsAtSeconds: null,
    readAt,
  };
}

const US_CROSS_REGION_SUFFIX = ' (US cross-region)';

// The name Arc shows for a Codex model. Codex labels the US Bedrock profile `(US cross-region)`, and Arc
// shortens that suffix to `(US)`. Every other label stays as Codex published it.
export function codexModelLabel(label: string): string {
  return label.endsWith(US_CROSS_REGION_SUFFIX) ? `${label.slice(0, -US_CROSS_REGION_SUFFIX.length)} (US)` : label;
}

// Reads model choices, including each model's hidden flag.
// Entries without an id are skipped because selections use that id.
export function readModels(payload: unknown, readAt: number): ModelList | null {
  const models: ModelChoice[] = [];
  for (const entry of arr(obj(payload)?.data)) {
    const model = obj(entry);
    const value = model && str(model.id);
    if (!model || !value) {
      continue;
    }
    const efforts: EffortChoice[] = [];
    for (const level of arr(model.supportedReasoningEfforts)) {
      const effort = obj(level);
      const name = effort && str(effort.reasoningEffort);
      // Codex writes a sentence about each effort level, so the panel draws its words
      // rather than any of its own.
      if (effort && name) {
        efforts.push({ value: name, label: name, description: str(effort.description) ?? '' });
      }
    }
    models.push({
      value,
      resolvedModel: str(model.model) ?? value,
      hidden: model.hidden === true,
      isDefault: model.isDefault === true,
      ...(str(model.defaultReasoningEffort) ? { defaultReasoningEffort: str(model.defaultReasoningEffort)! } : {}),
      // Use the model id when displayName is absent.
      label: codexModelLabel(str(model.displayName) ?? value),
      description: str(model.description) ?? '',
      efforts,
      ...(offeredServiceTiers(model) ? { serviceTiers: offeredServiceTiers(model) } : {}),
    });
  }
  if (!models.length) {
    return null;
  }
  return { models, readAt };
}

// The slug, display name and offered effort names of each model in the model list Codex saves as
// `models_cache.json`. A model with no effort list carries no `efforts`. Text that is not that list
// reads as no models.
export function readCachedModels(text: string): (ListedModel & { efforts?: string[] })[] {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return [];
  }
  const models: (ListedModel & { efforts?: string[] })[] = [];
  for (const entry of arr(obj(payload)?.models)) {
    const model = obj(entry);
    const value = model && str(model.slug);
    const published = model && str(model.display_name);
    if (!value || !published) continue;
    const label = codexModelLabel(published);
    const efforts = arr(model.supported_reasoning_levels)
      .map((level) => str(obj(level)?.effort))
      .filter((effort): effort is string => !!effort);
    models.push(efforts.length ? { value, label, efforts } : { value, label });
  }
  return models;
}

// Reads an error string or an object's message field.
function errorText(error: unknown): string {
  return str(error) ?? str(obj(error)?.message) ?? '';
}

// Converts finished turns to shared outcomes, distinguishing interruptions from failures.
export function turnOutcome(turn: Json | null): TurnOutcome {
  const status = str(turn?.status) ?? '';
  const items = arr(turn?.items);
  let text = '';
  for (const entry of items) {
    const item = obj(entry);
    // Async final_answer items do not supply the turn outcome text.
    if (
      item &&
      str(item.type) === 'agentMessage' &&
      str(item.phase) === 'final_answer' &&
      str(item.delivery) !== 'async'
    ) {
      text = str(item.text) ?? text;
    }
  }
  // A noncompleted turn without reply text uses its error message.
  if (!text && status !== 'completed') {
    text = errorText(turn?.error);
  }
  return {
    status: status === 'completed' ? 'ok' : status === 'aborted' || status === 'interrupted' ? 'interrupted' : 'error',
    text,
    costUsd: null,
    turns: null,
    deniedTools: [],
  };
}

// The first Codex version whose `config/read`, `model/list`, and `configRequirements/read`
// replies were confirmed to describe the model and effort a new thread applies.
const CODEX_DEFAULTS_FLOOR = parseVersion('0.159.2')!;

// From this Codex version, Arc reads thread replies and the `service_tier` and `models.newThread.serviceTier` settings
// as the speed a new thread applies.
const CODEX_TIER_READING_FLOOR = parseVersion('0.167.0')!;

// Codex 0.166.0 first propagates request trace IDs to the rollout with trace export disabled.
// https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/app-server/src/otel_reloader.rs#L19-L43
const CODEX_COMPACTION_CANCEL_FLOOR = parseVersion('0.166.0')!;

// The first Codex version whose Remote Control requests Arc sends. An older server can ignore `ephemeral` and save the
// setting.
const CODEX_REMOTE_CONTROL_FLOOR = parseVersion('0.179.0')!;

// Whether the Codex server with this user agent honors `ephemeral` in Remote Control requests.
export function codexRemoteControlQualified(userAgent: unknown): boolean {
  return codexDefaultsQualified(str(userAgent), [], CODEX_REMOTE_CONTROL_FLOOR);
}

// Codex versions at or above the floor whose replies misdescribe the applied defaults.
// `last` is the last refused version. A range without `last` refuses every later release,
// because a change of reply meaning carries forward until native evidence shows a fix.
export interface CodexVersionRange {
  first: string;
  last?: string;
}

// Each entry names the evidence that refuses its range.
export const CODEX_DEFAULTS_REFUSED: readonly CodexVersionRange[] = [];

// Reads the version from the first `product/version` token of the server user agent.
// Codex names the product after the client, so the product name is not checked. A version
// below the floor, inside a refused range, or not parseable leaves defaults unavailable.
export function codexDefaultsQualified(
  userAgent: string | null | undefined,
  refused: readonly CodexVersionRange[] = CODEX_DEFAULTS_REFUSED,
  floor = CODEX_DEFAULTS_FLOOR,
): boolean {
  const token = /^[^\s/]+\/(\S+)/.exec(userAgent?.trim() ?? '');
  const version = token ? parseVersion(token[1]) : null;
  if (!version || compareVersion(version, floor) < 0) return false;
  return !refused.some((range) => {
    const first = parseVersion(range.first);
    const last = range.last === undefined ? null : parseVersion(range.last);
    // A range is unreadable when a bound does not parse or its last version ranks below its
    // first. An unreadable range refuses, so a mistyped entry cannot admit a refused version.
    if (!first || (range.last !== undefined && !last)) return true;
    if (last && compareVersion(last, first) < 0) return true;
    return compareVersion(version, first) >= 0 && (!last || compareVersion(version, last) <= 0);
  });
}

export interface CodexDefaultsSnapshot {
  configuration: { config: Json };
  catalog: Json | null;
  policy: { requirements: Json | null };
}

export function readDefaultConfiguration(configuration: unknown): { config: Json } | null {
  const config = obj(obj(configuration)?.config);
  if (!config) return null;
  const safe: Json = {};
  for (const key of ['model', 'model_reasoning_effort']) {
    if (!(key in config)) continue;
    const value = config[key];
    if (value !== undefined && value !== null && typeof value !== 'string') return null;
    safe[key] = value;
  }
  if ('service_tier' in config) safe.service_tier = safeTierValue(config.service_tier);
  for (const key of ['model_auto_compact_token_limit', 'model_auto_compact_token_limit_scope']) {
    const value = config[key];
    // A value of another type stays visibly malformed.
    if (key in config) safe[key] = ['string', 'number'].includes(typeof value) || value === null ? value : false;
  }
  return { config: safe };
}

// Retains a speed setting without other text from the reply. A value of another type stays visibly malformed.
function safeTierValue(value: unknown): string | null | false {
  return typeof value === 'string' || value === null ? value : false;
}

function safeTierRequirements(requirements: Json): Json {
  const held = requirements.models;
  if (held === undefined || held === null) return {};
  const models = obj(held);
  if (!models) return { models: false };
  if (models.newThread === undefined || models.newThread === null) return {};
  const newThread = obj(models.newThread);
  if (!newThread) return { models: { newThread: false } };
  return 'serviceTier' in newThread
    ? { models: { newThread: { serviceTier: safeTierValue(newThread.serviceTier) } } }
    : {};
}

function tierEvidence(value: unknown): ServiceTierEvidence {
  if (value === undefined || value === null) return { status: 'absent' };
  if (typeof value !== 'string') return { status: 'malformed' };
  return isServiceTier(value) ? { status: 'known', tier: canonicalServiceTier(value) } : { status: 'unsupported' };
}

// Reads the settings that lower Codex's own auto-compact limit. Undefined when they do not establish the limit. With the
// `body_after_prefix` scope, the limit counts only part of the context.
export function readAutoCompact(configuration: unknown): CodexAutoCompact | undefined {
  const config = obj(obj(configuration)?.config);
  if (!config || (config.model_auto_compact_token_limit_scope ?? 'total') !== 'total') return undefined;
  const limit = config.model_auto_compact_token_limit ?? null;
  return limit === null || (contextNumber(limit) && limit > 0) ? { limit } : undefined;
}

// Combines the configured speed with the managed default for new threads. Two different named speeds conflict.
export function readServiceTierEvidence(configuration: unknown, policy: unknown): ServiceTierEvidence {
  const config = obj(obj(configuration)?.config);
  if (!config) return { status: 'malformed' };
  const configured = tierEvidence(config.service_tier);
  const requirements = obj(obj(policy)?.requirements);
  const held = requirements?.models;
  let managed: ServiceTierEvidence = { status: 'absent' };
  if (held !== undefined && held !== null) {
    const models = obj(held);
    const newThread = models?.newThread;
    if (!models) managed = { status: 'malformed' };
    else if (newThread !== undefined && newThread !== null)
      managed = obj(newThread) ? tierEvidence(obj(newThread)!.serviceTier) : { status: 'malformed' };
  }
  if (managed.status === 'absent') return configured;
  if (configured.status === 'absent') return managed;
  if (configured.status !== 'known') return configured;
  if (managed.status !== 'known') return managed;
  return configured.tier === managed.tier ? managed : { status: 'conflicting' };
}

// The canonical speeds a model-list entry offers. A present `serviceTiers` list takes precedence over the legacy
// `additionalSpeedTiers` list. Legacy `fast` means `priority`. An entry with neither list reports nothing.
function offeredServiceTiers(entry: Json): string[] | undefined {
  const canonical = (id: string | null) => (id === 'fast' ? 'priority' : id);
  const listed = Array.isArray(entry.serviceTiers)
    ? entry.serviceTiers.map((item: unknown) => canonical(str(obj(item)?.id)))
    : Array.isArray(entry.additionalSpeedTiers)
      ? entry.additionalSpeedTiers.map((item: unknown) => canonical(str(item)))
      : undefined;
  return listed?.filter((id: string | null): id is string => Boolean(id));
}

export function readAppliedDefaults(
  configuration: unknown,
  catalog: unknown,
  policy: unknown,
  selected = '',
): AppliedDefaults {
  const config = obj(obj(configuration)?.config);
  const requirements = obj(policy);
  if (
    !config ||
    !requirements ||
    !('requirements' in requirements) ||
    (requirements.requirements !== null && !obj(requirements.requirements))
  ) {
    return unavailableDefaults('Codex did not report its configuration or policy.');
  }
  const models = readModels(catalog, 0)?.models ?? [];
  const configured = config.model;
  const configuredEffort = config.model_reasoning_effort;
  if (
    (configured !== undefined && configured !== null && typeof configured !== 'string') ||
    (configuredEffort !== undefined && configuredEffort !== null && typeof configuredEffort !== 'string')
  ) {
    return unavailableDefaults('Codex reported incomplete settings.');
  }
  const model = selected || str(configured) || models.find((item) => item.isDefault)?.value || models[0]?.value;
  const choice = models.find((item) => item.value === model || item.resolvedModel === model);
  const effort = str(configuredEffort) || choice?.defaultReasoningEffort;
  if (!model) {
    return unavailableDefaults('Codex did not report supported model and effort defaults.');
  }
  const autoCompact = readAutoCompact(configuration);
  const effortKnown = choice
    ? effort
      ? choice.efforts.some((item) => item.value === effort)
      : choice.efforts.length === 0
    : Boolean(effort);
  return {
    status: 'ready',
    model: choice?.resolvedModel || choice?.value || model,
    effort: effortKnown ? (effort ?? null) : null,
    ...(effortKnown ? {} : { effortStatus: 'unavailable' as const }),
    ...(autoCompact ? { autoCompact } : {}),
    reason: effortKnown ? '' : 'Codex did not report an effort for this model.',
  };
}
