import type { ModelChoice } from './domain/model-catalog';
export type { ModelChoice, EffortChoice } from './domain/model-catalog';
// Shared prompt, request, event, and outcome types for both agents.
// Claude uses tagged JSON and a control channel. Codex uses JSON-RPC requests and notifications.
// Wire adapters translate these protocols so the prompt box reads shared types.

// One extension-staged file carried with a prompt. The path always points into extension
// storage, never to the file the reader selected. Vendor adapters decide how to represent
// it on their own wire.
export interface PromptAsset {
  id: string;
  name: string;
  mime: string;
  size: number;
  digest: string;
  path: string;
}

export interface AgentPrompt {
  text: string;
  assets: readonly PromptAsset[];
}

export type AgentPromptInput = string | AgentPrompt;

export function normalizeAgentPrompt(input: AgentPromptInput): AgentPrompt {
  return typeof input === 'string' ? { text: input, assets: [] } : { text: input.text, assets: [...input.assets] };
}

// Stop came before the prompt was written to the agent, so the agent never saw it.
export const PROMPT_STOPPED = 'the prompt was stopped before it reached the agent';

// Arc wrote the prompt and the agent never answered, so the agent can have started it.
export class PromptUnconfirmed extends Error {}

// The words `AgentSession.prompt` puts before a driver's failure, which it keeps as the cause.
export const PROMPT_REFUSED = 'the agent would not take the prompt';

// What the panel needs to know about an entry the reader can invoke from the prompt.
// Commands and skills are distinct because Codex assigns them different prefixes.
export interface PromptEntry {
  kind: 'command' | 'skill';
  name: string;
  description: string;
  argumentHint: string;
  // Claude marks harness commands and bundled skills. A send to Claude reads it. The panel view drops it.
  builtin?: boolean;
  path?: string;
  sessionSkillRelease?: string;
}

// A tool call awaiting reader permission. Claude permission asks and Codex approval requests both block the turn.
export interface PermissionAsk {
  kind: 'permission';
  id: string;
  // The request can come from another session. Only the reader's choice on its card answers it.
  unconfirmed?: boolean;
  toolName: string;
  displayName: string;
  description: string;
  input: Record<string, unknown>;
  toolUseId: string;
}

export interface QuestionOption {
  label: string;
  description: string;
}

export interface Question {
  // The answer key supplied by the wire adapter. Claude uses the question text. Codex uses its question id.
  id: string;
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
  // Whether the answer is a secret. Codex supplies this per question.
  // Secret answers use a password field and stay off the tab reporting the selection. Claude always supplies false.
  secret: boolean;
}

// A question the model asked the reader outright.
export interface QuestionAsk {
  kind: 'question';
  id: string;
  // As in `PermissionAsk`.
  unconfirmed?: boolean;
  questions: Question[];
  input: Record<string, unknown>;
  toolUseId: string;
  // Codex asked without waiting for the answer, so a refusal sends it nothing.
  sendsNothing?: true;
  // `stopped` marks a saved question that no live session asks.
  recovery?: { blocked: boolean; detail: string; stopped?: boolean };
}

export type Ask = PermissionAsk | QuestionAsk;

// The reader's selected options and free-form text for one question.
// `labels` holds offered choices, including multiple selections. `written` holds text outside those choices.
// Separate fields let the panel reject stale option labels without rejecting free-form answers.
// Both wire adapters pass the written text to their agent.
export interface AskQuestionAnswer {
  labels: string[];
  written: string;
}

// How the reader answered. A denial carries its reason because the model is shown that
// text, and a bare refusal tells it nothing about what to try instead.
export type AskAnswer =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }
  // Keyed by `Question.id`. Claude receives one answer string. Codex receives an answer list.
  | { decision: 'answer'; answers: Record<string, AskQuestionAnswer> };

// How a turn ended. Both providers report Stop through failure-shaped results.
// The interrupted outcome distinguishes a reader's Stop from a failed turn.
export interface TurnOutcome {
  status: 'ok' | 'interrupted' | 'error';
  text: string;
  costUsd: number | null;
  turns: number | null;
  deniedTools: string[];
}

export interface SettledOutcome {
  turnId: number;
  status: TurnOutcome['status'];
}

// One account rate limit, with utilization expressed as a fraction from 0 to 1.
// `group` identifies the reset window, such as session or weekly. Empty means the agent supplied no group.
// `scope` identifies a model-specific limit. Empty means the limit covers all models.
// Limits with the same group remain distinct by scope.
export interface RateLimit {
  window: string;
  utilization: number;
  resetsAtSeconds: number | null;
  status: string;
  group: string;
  scope: string;
}

// A money cap on an account, rather than a share of a clock. Money stays in the minor
// units and exponent the agent reports, so it is not rounded before the panel words it.
export interface SpendCap {
  usedMinor: number;
  limitMinor: number;
  exponent: number;
  // The ISO code the agent named. Carried rather than assumed, and worded at the reader.
  currency: string;
  // The share spent, on the same 0-to-1 scale every `RateLimit` uses.
  utilization: number;
}

// The model catalog returned by an agent, with its read time.
export interface ModelList {
  models: ModelChoice[];
  readAt: number;
  // The CLI file that gave this list, when it is known.
  cliFile?: CliFile;
}

// The file that an agent launch starts from. A package script that Node runs is its own file.
export interface CliFile {
  // The path with its links followed.
  path: string;
  size: number;
  modifiedAt: number;
}

// Whether two readings name one unchanged file. An unknown file matches nothing.
export function sameCliFile(one: CliFile | null | undefined, other: CliFile | null | undefined): boolean {
  return !!one && !!other && one.path === other.path && one.size === other.size && one.modifiedAt === other.modifiedAt;
}

// One MCP server reported by an agent.
// `status` retains the agent's value, including values without known display wording.
// Claude statuses include connected, failed, needs-auth, pending, and disabled. Only disabled identifies a switched-off server.
export interface McpServer {
  name: string;
  status: string;
  // Why it will not connect, in the agent's words. Empty for a server that is not failing.
  error: string;
  // Tool names reported for a connected server. Empty when the agent supplies no tool names.
  tools: string[];
  // The configuration scope reported by the agent, without translation. Claude reports project, user, local, claudeai, managed, or dynamic.
  // Empty when no scope is supplied.
  scope: string;
  // What the server called itself once connected, and empty until it has. This is the
  // server's own name for itself rather than the key it is configured under, and the two are
  // often different.
  title: string;
  // Whether the client supports switching this server. Claude exposes a toggle call. Codex exposes status without a per-server toggle.
  // An omitted value permits switching for compatibility.
  mutable?: boolean;
}

// Explicit unavailable limits carry no reading. Null means no usable answer.
export type UsageReadResult = UsageReading | 'unavailable' | null;

// An agent's normalized account usage from one exchange.
// `plan` retains the reported subscription name. Unrequested mid-turn events leave it empty.
export interface UsageReading {
  plan: string;
  limits: RateLimit[];
  // A requested answer covers the account and can clear a cap. A free mid-turn event is
  // partial and says nothing about whether the account still has one.
  complete: boolean;
  // The account's money cap, where the agent reports one. Free mid-turn events carry no
  // cap, because they report one rate window and nothing else.
  spend: SpendCap | null;
  // The money cap's own reset clock. The account answer omits it, while Claude's live
  // rate-limit event can report it beside another window.
  creditResetsAtSeconds?: number | null;
  // When the answer arrived. A figure is only as fresh as the moment it was read, and the
  // strip says so once it has aged.
  readAt: number;
}

// One visible activity from a running turn. The source id identifies the provider's item or tool call.
// Completion replaces its start. The recorded activity replaces the live copy.
export interface WireActivity {
  sourceId: string;
  kind: 'tool' | 'commentary' | 'reasoning' | 'plan' | 'collaboration';
  name: string;
  headline: string;
  detail: string;
  status: 'running' | 'done' | 'failed' | 'interrupted';
}

// The effective Codex permission fields returned when a thread opens. They remain in the
// server's vocabulary so a later presentation layer can match only the presets it knows.
export interface CodexEffectiveMode {
  approvalPolicy: string | Json;
  approvalsReviewer: string;
  sandbox: string;
}

export type NativeEvent = {
  provider: 'claude' | 'codex';
  sessionId: string;
  turnId: string | null;
  generation: number | null;
  evidence: Json;
} & (
  | { kind: 'toolStart'; toolId: string; command: string; initiating: boolean; background?: boolean }
  | { kind: 'toolEnd'; toolId: string; success: boolean; background?: boolean }
  | { kind: 'rootEnd'; success: boolean }
  | { kind: 'background' }
  // A root tool call that runs on after its turn, and the task notice that names that call when its work ends.
  | { kind: 'launch'; toolId: string; agentId: string | null }
  | { kind: 'wake'; toolId: string; runId: string | null }
  | { kind: 'submission'; text: string }
  | {
      kind: 'compact';
      stage: 'accepted' | 'refused' | 'status' | 'boundary' | 'itemStart' | 'itemEnd' | 'turnStart' | 'turnEnd';
    }
);

export type CommandDiscoveryOutcome = 'unanswered' | 'success' | 'failed';

// The running Claude process reported that an effort change rebuilds the prompt cache. A null model covers every model.
export interface EffortCacheRebuild {
  model: string | null;
}

// Remote Control on one child. `uncertain` follows a request that passed its deadline without a reply.
// Every state except `off` holds the child against ordinary idle retirement.
export type RemoteControlState = 'off' | 'connecting' | 'connected' | 'disconnecting' | 'uncertain';

// Whether a phone is paired with a connected Codex child. `code` holds the short code that pairs one, and its expiry in
// Unix milliseconds. Only the notification shows the code.
export type RemoteControlPairing =
  | { kind: 'paired' }
  | { kind: 'code'; code: string; expiresAt: number }
  | { kind: 'unknown' };

// What a child knows about turns of its current thread: a new thread without one, a thread with one, or neither.
export type FirstTurn = 'pending' | 'had' | 'unknown';

// What a Codex `/rc` asks for. The host reads it when Arc accepts the command, because the connection and the process can
// change before the command runs. `start` found no running child and is the only one that may start a process. `on` found
// Remote Control off, `off` found it connected or uncertain, and `changing` found another toggle of the same child.
export type RemoteControlAim = 'start' | 'on' | 'off' | 'changing';

// Where a new Codex connection came from: another session of this window, or the background service of the terminal.
export type RemoteControlOrigin = { session: string | null } | 'terminal';

// The settled result of one Remote Control toggle. `url` is null when Claude reported success without a session link,
// and always for Codex. Only Codex results hold `pairing`, `reconnecting`, `movedFrom`, `cause`, `errored` and `turning`.
export type RemoteControlResult =
  | {
      outcome: 'connected';
      url: string | null;
      late: boolean;
      pairing?: RemoteControlPairing;
      reconnecting?: true;
      movedFrom?: RemoteControlOrigin;
    }
  | { outcome: 'disconnected'; late: boolean }
  | { outcome: 'ended'; reason: string }
  // `errored` is set when Codex reported an error before the deadline. It gives no reason.
  | {
      outcome: 'refused';
      reason: string;
      late: boolean;
      cause?: 'deadline' | 'version' | 'signIn';
      errored?: true;
    }
  // `turning` is the direction of a Codex change that runs or waits its turn. Without it, `state` tells what is true.
  | { outcome: 'busy'; state: RemoteControlState; turning?: 'on' | 'off' }
  | { outcome: 'unsupported'; available: boolean | null }
  | { outcome: 'policy' }
  | { outcome: 'uncertain' }
  | { outcome: 'closed' };

export type WireEvent =
  | { kind: 'native'; event: NativeEvent }
  | { kind: 'ready'; commands: PromptEntry[]; commandOutcome?: CommandDiscoveryOutcome }
  | { kind: 'commands'; commands: PromptEntry[]; optionalOnly?: boolean; commandOutcome?: CommandDiscoveryOutcome }
  | { kind: 'sessionInitialized'; sessionId: string; changed: boolean }
  // `previous` identifies the session the child left. It is null when the child first reports its identity.
  // A reset can change the session while retaining the process.
  | {
      kind: 'session';
      sessionId: string;
      previous: string | null;
      effectiveMode?: CodexEffectiveMode;
    }
  // Claude's own skill list, published on the `init` system message that follows a
  // session's first prompt. Codex never emits this: its skills arrive through its own
  // catalog instead.
  | { kind: 'skills'; skills: string[] }
  // Whether an effort change rebuilds the running Claude process's prompt cache. Null withdraws an earlier report.
  | { kind: 'effortCache'; rebuild: EffortCacheRebuild | null }
  // Claude reports the effective mode after settings and launch flags resolve. It remains
  // separate from Arc's stored override because an empty override still has live behavior.
  | { kind: 'permissionMode'; sessionId: string; mode: string }
  | { kind: 'thinking' }
  | { kind: 'text'; text: string; sourceId?: string; nativeTurnId?: string }
  // Incremental reply text, separate from completed `text` blocks.
  // The panel replaces streamed deltas with their completed block instead of displaying both.
  | { kind: 'delta'; text: string; sourceId?: string; nativeTurnId?: string }
  | { kind: 'tool'; name: string; input: Record<string, unknown> }
  | { kind: 'activity'; activity: WireActivity }
  | { kind: 'ask'; ask: Ask }
  // `settling` closes the ask now and promises a second event with its outcome.
  | {
      kind: 'askResolved';
      id: string;
      outcome?: 'answered' | 'declined' | 'cancelled' | 'unknown' | 'failed';
      settling?: true;
    }
  // Another client of the same Codex process started a turn in this session, or sent it a prompt.
  | { kind: 'foreignTurn'; turnId: string }
  | { kind: 'foreignPrompt'; turnId: string | null }
  | {
      kind: 'turnEnd';
      outcome: TurnOutcome;
      nativeTurnId?: string;
      localCommand?: string;
      readerCompaction?: true;
      inputGenerations?: number[];
      // The result succeeded with zero model turns, as a slash command that the harness handled does.
      commandOnly?: true;
    }
  // Claude's own report that it started work or has nothing left to do. A prompt that joins a
  // running turn gets no `result` of its own, so only `idle` shows that its work is over.
  // The wire emits it without the settled fields. The host adds the prompt and command turns the report closed,
  // and the status of the model ending each one shared. It omits `settledOutcomes` when the report closed none.
  | {
      kind: 'sessionState';
      state: 'idle' | 'running';
      settledTurnIds?: readonly number[];
      settledOutcomes?: readonly SettledOutcome[];
    }
  // Claude's complete list of its open background tasks, sent at each change. `subagent` is true when it names a
  // subagent or a workflow.
  | { kind: 'backgroundTasks'; count: number; subagent: boolean }
  // Claude accepted a root `ScheduleWakeup` call. A null delay means that the call left no wake outstanding.
  // `scheduledFor` is the epoch time in milliseconds that Claude gave in the result.
  | { kind: 'scheduledWake'; delaySeconds: number | null; scheduledFor?: number }
  | { kind: 'rateLimit'; limit: RateLimit | null; creditResetsAtSeconds: number | null }
  // Remote Control state on one child. The event carries no session link.
  // `reconnecting` says that Codex lost its connection and tries again by itself.
  | { kind: 'remoteControl'; state: RemoteControlState; reconnecting?: true }
  | { kind: 'error'; message: string };

export type CompactionOutcome = 'completed' | 'canceled' | 'unknown';

export class CompactionFailed extends Error {}

export interface ReaderCompaction {
  signal: AbortSignal;
  enableCancel?(): void;
  ending(): void;
  unknown(): void;
  // Present only for a compaction that Arc starts for an idle session, which each wire then marks in the provider's
  // record. The wire runs it synchronously at the provider write, and it aborts `signal` to withdraw the command.
  beforeWrite?(): void;
}

// Unknown JSON objects read one field at a time by both wire adapters.
export type Json = Record<string, unknown>;

export function obj(v: unknown): Json | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : null;
}

export function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

export function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

// How one guarded prompt ended at the provider. `accepted` confirms receipt of that exact input, not finished work.
// `refused` needs a correlated rejection, and `unknown` covers every attempt without a conclusive answer.
export interface GuardedReceipt {
  outcome: 'accepted' | 'refused' | 'unknown';
  nativeTurnId: string | null;
  reason: string;
  // Codex returned a turn that already existed, so the input joined work in progress.
  sharedTurn?: boolean;
  // The retained writer established that no input write was attempted.
  unwritten?: boolean;
}

// The refusal of a guarded prompt while the result of an earlier one is still awaited.
export const EARLIER_FOLLOW_UP_PENDING =
  'Arc is still waiting for the result of an earlier follow-up to this session. No prompt was sent.';

// One guarded prompt from the input write to its provider receipt. The first settlement wins.
// `written` resolves when the wire writes the input, which is the moment the attempt starts.
export class GuardedAttempt {
  readonly written: Promise<void>;
  readonly receipt: Promise<GuardedReceipt>;
  private wrote = false;
  private result: GuardedReceipt | null = null;
  private resolveWritten!: () => void;
  private resolveReceipt!: (receipt: GuardedReceipt) => void;

  constructor(
    readonly clientUuid: string,
    private readonly beforeWrite?: () => void,
    readonly liveInput = false,
  ) {
    this.written = new Promise((resolve) => (this.resolveWritten = resolve));
    this.receipt = new Promise((resolve) => (this.resolveReceipt = resolve));
  }

  prepareWrite(): void {
    this.beforeWrite?.();
  }

  // The host reads a shared-turn receipt here, because the wire settles it before the prompt call returns.
  get settled(): GuardedReceipt | null {
    return this.result;
  }

  get inputWritten(): boolean {
    return this.wrote;
  }

  markWritten(): void {
    if (this.wrote) return;
    this.wrote = true;
    this.resolveWritten();
  }

  settle(receipt: GuardedReceipt): boolean {
    if (this.result) return false;
    // An attempt without a write can never have reached the provider.
    this.result = this.wrote ? receipt : { outcome: 'refused', nativeTurnId: null, reason: receipt.reason };
    this.resolveReceipt(this.result);
    return true;
  }
}
