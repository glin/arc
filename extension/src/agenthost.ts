import {
  refusePolicyChange,
  claudeAutoMode,
  claudeCacheLifetime,
  CACHE_TTL_ENV,
  type LaunchPolicy,
  type ServiceTier,
} from './launchpolicy';
import { MEASUREMENT_ENVIRONMENT } from './identity';
import type { ProcessStartSite } from './performancediagnostics';
import { unavailableDefaults, type AppliedDefaults, type ServiceTierEvidence } from './view/model-picks';
import { CONTEXT_FRAME_BYTES, CONTEXT_PREFIX_BYTES, type ContextFrameGate } from './contextframe';
// Owns this window's agent children, stdout framing, session ownership, and shutdown.
// Wire adapters handle each provider's protocol. Process operations use an injected spawner.
// A live child serves successive turns until retirement, shutdown, or a session reset.

import { spawn as nodeSpawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, type PlatformPath } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { readClaudeAccountKey, type ClaudeAccountReader } from './claudeprofile';
import {
  usageConfig,
  usageHomeValue,
  usageHomeVariable,
  usageIdentityHash,
  type AccountUsageRead,
  type UsageAccount,
} from './usageaccount';
import { USAGE_FRESH_MS, USAGE_TIMED_OUT } from './usageview';
import { defaultsKey } from './configwatch';
import { commandConfiguration, commandScope } from './commandcatalog';
import { parseEnv } from 'node:util';
import {
  ClaudeWire,
  ControlRefused,
  PermissionMode,
  SpawnOptions,
  readUsageResult,
  readModels as readClaudeModels,
  spawnArgs,
} from './claudewire';
import {
  CodexWire,
  ApprovalPolicy,
  ApprovalsReviewer,
  ClientInfo,
  SandboxMode,
  CODEX_REMOTE_CONTROL_OFF,
  appServerArgs,
  readRateLimits,
  readModels as readCodexModels,
  readCachedModels,
  codexModelLabel,
} from './codexwire';
import { CodexService, type CodexServiceFiles, type CodexServiceLaunch } from './codexservice';
import type { ListedModel } from './domain/model-catalog';
import { fullClaudeId } from './domain/model-identity';
import {
  WireEvent,
  NativeEvent,
  Ask,
  AskAnswer,
  type EffortCacheRebuild,
  McpServer,
  type CliFile,
  ModelChoice,
  ModelList,
  sameCliFile,
  PromptEntry,
  UsageReadResult,
  AgentPromptInput,
  GuardedAttempt,
  type CompactionOutcome,
  type ReaderCompaction,
  type SettledOutcome,
  type TurnOutcome,
  type FirstTurn,
  type RemoteControlAim,
  type RemoteControlOrigin,
  type RemoteControlResult,
  type RemoteControlState,
  PROMPT_REFUSED,
  PROMPT_STOPPED,
  PromptUnconfirmed,
} from './agentwire';
import {
  AskMode,
  SessionSettingSelection,
  chosenModel,
  clearCommand,
  compactCommand,
  effortChoices,
  fastTierRefusal,
  sessionSettings,
  toggleFastSelection,
  toggleClaudeFast,
  claudeFastReasonRefusal,
  FAST_UNCHECKED,
  FAST_UNRESOLVED,
  CODEX_SPEEDS,
  type SpeedChoice,
  type SpeedSelection,
  type SpeedState,
  type FastToggleResult,
  type SessionSettingBook,
} from './composerview';
import { confirmClaudeRename, InitialNameCancelled } from './sessionrename';
import {
  readCustomTitleSidecar,
  readInitialCustomTitle,
  readCompleteLines,
  ClaudeBackgroundWork,
  claudeTaskEnd,
  type BackgroundCommand,
} from './transcript';
import { ARC_IDENTITY } from './identity';
import { sessionHookEnvironment, sessionHookRuntime } from './bundledtools';
import { sentence } from './sessionwrites';
import {
  QuestionRecovery,
  questionIdentity,
  type QuestionDisposition,
  type RecoveredQuestion,
} from './questionrecovery';
import { buildQuestionReply, type QuestionReply } from './codexreply';
import {
  admitClaudeSessionComponents,
  claudeSkillHome,
  errorText,
  reportWithheld,
  retainedSessionSkill,
  SessionComponentsRefused,
  type ClaudeSessionComponents,
  type SessionComponentsWithheld,
  type SessionSkillSelection,
  type SessionSkillRelease,
} from './sessionskills';

// The child-process methods used by the host. Tests supply these methods without starting a CLI.
export interface ChildLike {
  stdin: {
    write(chunk: string | Uint8Array): void;
    end(): void;
    on?(event: 'error', listener: (error: Error) => void): void;
  };
  stdout: { on(event: 'data', listener: (chunk: string | Buffer) => void): void; setEncoding(encoding: string): void };
  stderr: { on(event: 'data', listener: (chunk: string | Buffer) => void): void; setEncoding(encoding: string): void };
  kill(): void;
  // The process id that the platform reported at spawn.
  readonly pid?: number;
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  on(event: 'close', listener: () => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
}

export type Spawner = (
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  agent?: AgentName,
  cli?: ArcCliEnvironment,
  inherited?: NodeJS.ProcessEnv,
  // The secret that names this agent process to the Arc command line it runs.
  sessionToken?: string,
) => ChildLike;

// Returns a refusal for Windows batch shims, which cannot be spawned directly without a shell.
// `composerview.ts` resolves a shim's package script or executable before launch.
export function unstartable(command: string, platform: string): string | null {
  const lower = command.toLowerCase();
  if (platform !== 'win32') {
    return null;
  }
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
    return null;
  }
  return (
    `${command} is a batch shim, which cannot be started directly. ` +
    "Point the setting at the real executable, or at the package's own script."
  );
}

// The variables that an Arc CLI launch writes for the child it starts. Standalone launches drop every inherited case variant,
// so a standalone worker cannot target the window or compact the session that started it.
export const LAUNCH_ENV_NAMES: readonly string[] = ['WINDOW', 'EDITOR_EXECUTABLE', 'SESSION_NONCE'].map(
  (name) => ARC_IDENTITY.environmentPrefix + name,
);
const HOST_IDENTITY_ENV_NAMES = [
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_AGENT_SDK_VERSION',
  'CLAUDE_AGENT_SDK_CLIENT_APP',
  'CLAUDE_CODE_REMOTE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_CONTAINER_ID',
  'CLAUDE_CODE_SESSION_ID',
  'CODEX_THREAD_ID',
];

export interface ArcCliEnvironment {
  directory: string;
  editorExecutable: string;
  windowId: string | null;
  platform?: string;
  sessionToken?: string;
}

/** Spells an editor executable as Arc's terminal launchers read it: forward slashes on Windows, unchanged elsewhere. */
export function editorExecutableValue(executable: string, platform: string): string {
  return platform === 'win32' ? executable.replaceAll('\\', '/') : executable;
}

// `childEnv` removes inherited Claude client variables and provider session identities before applying launch variables.
// These variables affect request attribution, session links, generated titles, and child-session behavior.
// Every case variant is removed, including on Windows.
// `childEnv` sets `ELECTRON_RUN_AS_NODE` so VS Code's Electron executable can run a package script.
// Launch variables restore package-specific settings. Claude billing selection overrides attribution for Claude children.
export function childEnv(
  inherited: Record<string, string | undefined>,
  wanted: Record<string, string>,
  agent?: AgentName,
  cwd?: string,
  cli?: ArcCliEnvironment,
  platform = (cli?.platform ?? process.platform) as NodeJS.Platform,
): Record<string, string | undefined> {
  const windows = platform === 'win32';
  const environmentKeys = (source: Record<string, string | undefined>, name: string) =>
    Object.keys(source)
      .filter((key) => (windows ? key.toUpperCase() === name : key === name))
      .sort();
  const env: Record<string, string | undefined> = { ...inherited, ELECTRON_RUN_AS_NODE: '1' };
  for (const key of Object.keys(env)) {
    if (HOST_IDENTITY_ENV_NAMES.includes(key.toUpperCase())) {
      delete env[key];
    }
  }
  Object.assign(env, wanted);
  if (windows) {
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
      const value = usageHomeValue(wanted, name, platform) ?? usageHomeValue(inherited, name, platform);
      for (const key of environmentKeys(env, name)) delete env[key];
      if (value !== undefined) env[name] = value;
    }
  }
  if (cli) {
    const windowKey = `${ARC_IDENTITY.environmentPrefix}WINDOW`;
    const editorKey = `${ARC_IDENTITY.environmentPrefix}EDITOR_EXECUTABLE`;
    const tokenKey = `${ARC_IDENTITY.environmentPrefix}SESSION_NONCE`;
    const pathKeys = (source: Record<string, string | undefined>) => environmentKeys(source, 'PATH');
    const inheritedKey = pathKeys(inherited)[0];
    const wantedKey = pathKeys(wanted)[0];
    const value = wantedKey ? wanted[wantedKey] : inheritedKey ? inherited[inheritedKey] : undefined;
    for (const key of pathKeys(env)) delete env[key];
    env[inheritedKey ?? 'PATH'] = cli.directory + (value ? (windows ? ';' : ':') + value : '');
    for (const key of Object.keys(env)) {
      if (LAUNCH_ENV_NAMES.includes(key.toUpperCase())) delete env[key];
    }
    env[editorKey] = editorExecutableValue(cli.editorExecutable, platform);
    if (cli.windowId !== null) env[windowKey] = cli.windowId;
    if (cli.sessionToken !== undefined) env[tokenKey] = cli.sessionToken;
  }
  // The editor environment takes precedence over the session directory's billing selector.
  const selectorKey = Object.keys(inherited).find(
    (key) => key.toUpperCase() === `${ARC_IDENTITY.environmentPrefix}CLAUDE_BILLING_LABEL`,
  );
  let label = selectorKey ? inherited[selectorKey]?.trim() : undefined;
  if (agent === 'claude' && label === undefined && cwd) {
    try {
      const local = parseEnv(readFileSync(join(cwd, '.env'), 'utf8'));
      const localKey = Object.keys(local).find(
        (key) => key.toUpperCase() === `${ARC_IDENTITY.environmentPrefix}CLAUDE_BILLING_LABEL`,
      );
      label = localKey ? local[localKey]?.trim() : undefined;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
  }
  if (agent === 'claude') {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'CLAUDE_CODE_ENTRYPOINT' || key.toUpperCase() === 'CLAUDE_CODE_ATTRIBUTION_HEADER') {
        delete env[key];
      }
    }
    env.CLAUDE_CODE_ENTRYPOINT = label === 'claude-vscode' ? label : 'sdk-cli';
    env.CLAUDE_CODE_ATTRIBUTION_HEADER = label === 'sdk-cli' || label === 'claude-vscode' ? '1' : '0';
  }
  return env;
}

// Starts agent children. `starts` times the synchronous part of each `spawn` call under the caller that it names.
export function cliSpawner(starts?: ProcessStartSite): Spawner {
  return (command, args, cwd, env, agent, cli, inherited) => {
    if (process.env[MEASUREMENT_ENVIRONMENT.blockAgents] === '1')
      throw new Error('Agent connections are disabled in this measurement window.');
    const refusal = unstartable(command, process.platform);
    if (refusal) {
      throw new Error(refusal);
    }
    const childEnvironment = childEnv(inherited ?? process.env, env, agent, cwd, cli);
    if (agent) {
      const config = usageConfig(agent, cwd, childEnvironment);
      if (config.override) childEnvironment[usageHomeVariable(agent)] = config.override;
    }
    const began = starts ? starts.recorder.processStartBegan() : 0;
    try {
      return nodeSpawn(command, args, {
        cwd,
        env: childEnvironment,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } finally {
      starts?.recorder.processStartEnded(starts.caller, began);
    }
  };
}

export const spawnCli: Spawner = cliSpawner();

export function arcCliSpawner(environment: () => ArcCliEnvironment, spawner: Spawner = spawnCli): Spawner {
  return (command, args, cwd, env, agent, _cli, inherited, sessionToken) =>
    spawner(
      command,
      args,
      cwd,
      env,
      agent,
      sessionToken === undefined ? environment() : { ...environment(), sessionToken },
      inherited,
    );
}

export type AgentName = 'claude' | 'codex';

function codexUsage(options: ConstructorParameters<typeof CodexWire>[0]) {
  const wire = new CodexWire(options);
  let discovery: ReturnType<typeof wire.usageAccount> | undefined;
  let opening: ReturnType<typeof wire.usageAccount> | undefined;
  let reportedKey: string | null = null;
  const lookup = async (rediscover: boolean, refreshToken = false) => {
    const account = await wire.usageAccount(rediscover, refreshToken);
    reportedKey = account.key;
    return account;
  };
  const start = () => {
    opening ??= lookup(false).catch(() => ({ key: null, workspace: null, supported: true }));
    return opening;
  };
  const discover = (rediscover = false) =>
    (discovery = start().then((initial) => (initial.supported || rediscover ? lookup(true) : initial)));
  return {
    wire,
    receive: (line: string) => wire.receive(line),
    start,
    openingUsageKey: async () => (await start()).key,
    discoveredUsageKey: () => reportedKey,
    usageSupported: async (rediscover: boolean) => (await discover(rediscover)).supported,
    async readCodexUsage(refreshAuthentication: boolean) {
      const pending = discovery ?? discover();
      try {
        const discovered = await pending;
        if (!discovered.supported) return { key: null, reading: null, identityRefused: true };
        const current = refreshAuthentication ? await lookup(true, true) : discovered;
        const initial = await start();
        if (!current.supported || !initial.key || initial.key !== current.key)
          return {
            key: null,
            reading: null,
            identityRefused: true,
            ...(initial.key && current.key ? { refusal: 'other' as const } : {}),
          };
        const answer = await wire.rateLimits();
        const missing = typeof answer.accountId !== 'string';
        if (
          current.key !== reportedKey ||
          typeof answer.accountId !== 'string' ||
          current.workspace !== usageIdentityHash(answer.accountId)
        )
          return {
            key: null,
            reading: null,
            identityRefused: true,
            refusal: missing ? ('missing' as const) : ('other' as const),
          };
        return { key: current.key, reading: readRateLimits(answer, Date.now()), identityRefused: false };
      } catch {
        throw new Error('Codex did not return usage figures.');
      } finally {
        if (discovery === pending) discovery = undefined;
      }
    },
  };
}

// The running agent state displayed by the panel. Stop and running-state wording use `busy`.
// The panel displays pending requests from `asks`.
export interface SessionState {
  key: string;
  usageSource?: number;
  agent: AgentName;
  cwd: string;
  sessionId: string | null;
  busy: boolean;
  modelChangeWaiting?: true;
  asks: Ask[];
  commands: PromptEntry[];
  commandScope: string;
  commandOutcome: import('./agentwire').CommandDiscoveryOutcome;
  // Claude's `init` skill list. Empty until the child's first `init` message.
  skills: string[];
  // Present while this process's last report says that an effort change rebuilds the prompt cache.
  effortCacheRebuild?: EffortCacheRebuild;
  // The Claude speed that the process last accepted.
  fastMode?: boolean;
  lastError: string | null;
  ready: boolean;
  exited: boolean;
  // The accepted prompts for which Arc had recorded no ending when the child exited. When Codex prompts share
  // one native turn, its ending is recorded for one of them, so the others stay listed after that turn ends.
  unansweredTurnIds?: readonly number[];
  // An identified background launch has no recorded end, or Claude's list of open background tasks holds the child.
  backgroundPending?: boolean;
  // Claude's list of open background tasks names a subagent or a workflow.
  backgroundAgents?: boolean;
  // Claude scheduled a wake that has not started a turn yet.
  scheduledWake?: boolean;
  // Codex started a command that has not ended. It can outlive its turn.
  commandRunning?: boolean;
  // The process id of the child that writes the transcript. A wrapper launch reports none.
  pid?: number;
  // The launched command starts another process that writes the transcript, or Arc cannot tell which program it names.
  wrapper?: boolean;
}

type RateLimitWireEvent = Extract<WireEvent, { kind: 'rateLimit' }>;

type EffortCacheWireEvent = Extract<WireEvent, { kind: 'effortCache' }>;

type SessionWireEvent =
  | Exclude<WireEvent, RateLimitWireEvent | EffortCacheWireEvent>
  | (RateLimitWireEvent & {
      usageAccount: UsageAccount;
      usageReadAt: number;
    });

export interface SessionEvent {
  key: string;
  usageSource?: number;
  event: SessionWireEvent;
  // Names the accepted submission that owns this response or ending.
  turnId?: number;
  // Keeps a stopped dispatch ending separate from live response ownership.
  dispatchTurnId?: number;
}

// The shared operations an agent session calls. Each wire adapter implements its provider's operations without a common base class.
export interface Driver {
  contextUsage?(): Promise<unknown>;
  contextFrame?(text: string): string | null;
  contextOverflow?(id: string): void;
  receive(line: string): void;
  // Completes initialization. Session plans also open a Codex thread after reading skills.
  open(readUsageIdentity?: boolean): Promise<PromptEntry[]>;
  // A guarded prompt carries an attempt. The wire marks it written when it writes the input and settles it by its provider receipt.
  // `received` runs when the provider reports that it read the prompt. Claude reports it by its replay. Codex never reports it.
  // `canceled` runs when Claude reports at Stop that it removed the prompt unread. `filesRead` runs once Arc has read
  // the files of a Claude prompt and those of the prompts before it.
  // `modelAccepted` distinguishes acknowledged slash input that starts model work from a local command.
  prompt(
    prompt: AgentPromptInput,
    guard?: GuardedAttempt,
    received?: () => void,
    modelAccepted?: () => void,
    written?: (generation: number) => void,
    canceled?: () => void,
    filesRead?: () => void,
  ): Promise<void | string>;
  // Whether the provider positively reported that nothing runs. An absent report is not idle.
  idleEvidence?(): boolean;
  untouched?(): boolean;
  steerable?(): boolean;
  steer?(text: string, attempt: GuardedAttempt): Promise<void>;
  compact(beforeWrite?: () => void): Promise<void>;
  compactForReader?(reader: ReaderCompaction, written: () => void, text?: string): Promise<CompactionOutcome>;
  cancelCompaction?(reader: ReaderCompaction): void;
  clear(name?: string, beforeWrite?: () => void, writeAttempted?: () => void): Promise<void>;
  answer(id: string, answer: AskAnswer): boolean;
  interrupt(): Promise<void>;
  sessionId(): string | null;
  close(reason: string): void;
  // A successful Claude interrupt cancels the active prompt and everything already queued
  // behind it. The session removes those prompts because the CLI sends no ending for each
  // canceled queue entry.
  interruptClearsOpenTurns?: boolean;
  // Codex can accept several prompts into one server turn and end them with one event. Its
  // wire therefore owns the count. Claude ends each prompt separately, so the session can
  // count those events without asking its wire.
  hasOpenTurns?(): boolean;
  // Codex keeps a receipt for each compaction request that got no answer until its late turn ends.
  compactionUnresolved?(): boolean;
  // Whether a command that can outlive its turn still runs.
  commandRunning?(): boolean;
  // Whether an ask stays open when its turn ends. Most asks hold a request the agent stops
  // waiting on when the turn ends. A Codex async question holds none, and the reader can
  // answer it later.
  outlivesTurn?(id: string): boolean;
  // Whether the turn that made a request still runs after another turn of the session ended.
  requestTurnRuns?(id: string): boolean;
  // Whether a request with this child's launch token comes from the child's own session. An absent method admits it.
  admitsThread?(threadId: string | undefined): boolean | Promise<boolean>;
  // Requested spend and context reads. Claude exposes these controls. Codex reports these figures through notifications.
  usage?(): Promise<{ usage: unknown; context: unknown }>;
  // Normalized account usage. Both providers answer without a session or model request.
  rateLimits?(refreshAuthentication?: boolean): Promise<UsageReadResult>;
  usageSupported?(rediscover?: boolean): Promise<boolean>;
  openingUsageKey?(): Promise<string | null>;
  discoveredUsageKey?(): string | null;
  readCodexUsage?(refreshAuthentication: boolean): Promise<{
    key: string | null;
    reading: UsageReadResult;
    identityRefused: boolean;
    refusal?: UsageAccount['refusal'];
  }>;
  // The provider's model catalog. The control read uses no model tokens.
  models?(): Promise<ModelList | null>;
  appliedDefaults?(): Promise<AppliedDefaults>;
  // Reads the speed the next Codex turn uses when the session names none. The read starts no turn.
  nextServiceTier?(): Promise<ServiceTierEvidence | null>;
  // Checks a next-turn speed and leaves the driver unchanged. The returned function publishes the speed.
  // A false answer means that the child cannot adopt it and must be replaced.
  stageServiceTier?(tier: import('./launchpolicy').ServiceTier): Promise<() => boolean>;
  // Changes the session's permission mode. Claude applies a control request immediately.
  // Codex stores approval fields for the next prompt. Completion acknowledges the setting rather than a recorded turn.
  setAskMode?(mode: AskMode): Promise<void>;
  // Changes the session model. Claude applies a control request immediately. Codex sends the model on the next turn.
  setModel?(model: string): Promise<void>;
  // Turns Claude fast mode on or off for the process's next turns.
  setFastMode?(on: boolean): Promise<void>;
  // The Claude speed that the process last accepted. Undefined when none is known.
  fastMode?(): boolean | undefined;
  // Turns fast mode on, then answers with Claude's reason against it, or null. Only a process without a session runs it.
  fastAvailability?(): Promise<string | null>;
  // Remote Control on this child. A child without these operations does not support it. Codex runs `prepare` directly
  // before it connects. A result or an error from it stops the toggle.
  toggleRemoteControl?(
    observer: (result: RemoteControlResult) => void,
    prepare?: () => Promise<RemoteControlResult | undefined>,
  ): Promise<RemoteControlResult>;
  // Disconnects this Codex child so that another one can connect. Every Codex child has it.
  releaseRemoteControl?(): Promise<RemoteControlResult>;
  remoteControlState?(): RemoteControlState;
  // What the child knows about turns of its current thread. Only Codex reports it.
  firstTurn?(): FirstTurn;
  // Changes reasoning effort. Codex sends the level beside the model on the next turn.
  // Claude uses `/effort` because its control channel has no effort-level subtype.
  setEffort?(effort: string): Promise<void>;
  // Whether changing effort starts a command turn. Claude emits a `result` ending for `/effort`.
  // Codex stores a field without starting a turn.
  effortStartsTurn?: boolean;
  // Reads normalized MCP status when the adapter exposes that operation.
  // Claude and Codex both answer. Only Claude exposes the server-changing controls below.
  // Each call requests status. Codex startup notifications join the next list reading.
  mcpStatus?(): Promise<McpServer[] | null>;
  // Sets one server's enabled state explicitly. The request preserves the state the reader selected.
  mcpToggle?(serverName: string, enabled: boolean): Promise<void>;
  // Retries a failed server and returns its connection failure to the caller.
  mcpReconnect?(serverName: string): Promise<void>;
  // Renames a session without a model turn. Claude uses `rename_session`. Codex uses `thread/name/set`.
  rename?(sessionId: string, title: string): Promise<void>;
}

// What to start, and how to talk to it once it is running.
export interface AgentPlan {
  commandConfiguration: string;
  // The command starts another process that writes the transcript, or Arc cannot tell which program it names. Either
  // way the child's process id is not known to be the agent's.
  wrapper?: boolean;
  // The CLI file that the child starts from, or null when it is unknown.
  cliFile?: CliFile | null;
  prepare?(): AgentPlan;
  // The same launch without Arc's session plugins, for a child that refused them while running.
  withoutSessionComponents?(): AgentPlan;
  inheritedEnvironment?: NodeJS.ProcessEnv;
  // How a Codex child reaches the background service of the Codex terminal.
  service?: CodexServiceLaunch;
  policy?: LaunchPolicy;
  agent: AgentName;
  // The provider session identity supplied by the launch plan. A fresh Codex child receives its identity during opening.
  sessionId: string | null;
  command: string;
  args: string[];
  cwd: string;
  // Launch-specific environment values applied after inherited client identity variables are removed.
  env: Record<string, string>;
  driver(send: (line: string) => void, emit: (event: WireEvent) => void): Driver;
}

export type AgentPlanSource = AgentPlan | (() => AgentPlan);

export function prepareAgentPlan(plan: AgentPlan): AgentPlan {
  return plan.prepare?.() ?? plan;
}

// The executable, leading arguments, and environment resolved by `composerview.ts`.
// Leading arguments identify a package script when the launcher uses Node.
export interface Launch {
  sessionSkills?: SessionSkillSelection;
  command: string;
  leadingArgs: string[];
  env: Record<string, string>;
  // The command starts another process that writes the transcript, or Arc cannot tell which program it names.
  wrapper?: boolean;
  cliFile?: CliFile | null;
}

// Returns the provider-specific permission fields selected by the reader.
// Reject a mode for another provider instead of applying an unselected default.
export function claudeAskMode(mode: AskMode): PermissionMode {
  if (!mode.claude) {
    throw new Error(`${mode.label} is not a setting Claude Code can be put in`);
  }
  return mode.claude;
}

export function codexAskMode(mode: AskMode): {
  approvalPolicy: ApprovalPolicy;
  approvalsReviewer: ApprovalsReviewer;
  sandbox: SandboxMode;
} {
  if (!mode.codex) {
    throw new Error(`${mode.label} is not a setting Codex can be put in`);
  }
  return mode.codex;
}

// The CLI reports when it goes idle only when asked. That report ends prompts that joined a running turn.
// The second variable makes that report follow the turn while a background subagent or workflow still runs. Without
// it the CLI reports idle only after the last of them ends.
// A requested cache lifetime replaces a launch value under any letter case.
function claudePlanEnv(env: Record<string, string>, options: SpawnOptions): Record<string, string> {
  const lifetime = claudeCacheLifetime({ ...process.env, ...env }, options.cacheLifetime, options.agentRun === true);
  const kept = lifetime
    ? Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== CACHE_TTL_ENV))
    : env;
  return {
    ...kept,
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    CLAUDE_CODE_BG_TASKS_REPORT_RUNNING: '0',
    ...(lifetime ? { [CACHE_TTL_ENV]: lifetime } : {}),
  };
}

// Claude Code: one child per session, speaking its stream-json protocol.
export function claudePlan(
  launch: Launch,
  options: SpawnOptions,
  prepared?: {
    release?: SessionSkillRelease;
    components?: { skill: boolean; hooks: boolean };
    refresh?: () => boolean;
    withheld?: (record: SessionComponentsWithheld) => void;
    environment: NodeJS.ProcessEnv;
    args: string[];
    commandConfiguration: string;
  },
): AgentPlan {
  options = { ...options, replayUserMessages: true };
  return {
    ...(!prepared && launch.sessionSkills
      ? {
          prepare: () => {
            const environment = { ...process.env };
            const env = childEnv(environment, claudePlanEnv(launch.env, options), 'claude', options.cwd);
            const home = claudeSkillHome(env, options.cwd);
            const configHome: Record<string, string> = env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: home } : {};
            Object.assign(env, configHome);
            const args = [...launch.leadingArgs, ...spawnArgs(options, env)];
            const selected = launch.sessionSkills!.current();
            const runtime = sessionHookRuntime(launch.sessionSkills!.hookRuntimeStarts);
            // The running child records only its first refusal, whether this plan or the wire finds it.
            let runningRecorded = false;
            const withheld = (record: SessionComponentsWithheld) => {
              if (record.stage === 'running') {
                if (runningRecorded) return;
                runningRecorded = true;
              }
              launch.sessionSkills?.withheld?.({ ...record, cwd: options.cwd });
            };
            const admission = (hooks = true): ClaudeSessionComponents => {
              if (!selected || !retainedSessionSkill(selected, launch.sessionSkills!))
                return {
                  skill: false,
                  hooks: false,
                  reasons: { skill: 'unavailable-release', hooks: 'unavailable-release', configuration: 'admitted' },
                };
              const admitted = admitClaudeSessionComponents(
                { release: selected, cwd: options.cwd, home, env, args },
                hooks,
              );
              if (admitted.hooks) {
                const hookEnvironment = sessionHookEnvironment(env);
                try {
                  if (!selected.claudeHooksPlugin || !hookEnvironment) {
                    admitted.hooks = false;
                    admitted.reasons.hooks = selected.claudeHooksPlugin
                      ? 'unsupported-node-environment'
                      : 'unavailable-hook-plugin';
                  } else runtime(hookEnvironment, options.cwd, process.platform);
                } catch (error) {
                  admitted.hooks = false;
                  admitted.reasons.hooks = 'unsupported-node-runtime';
                  admitted.error = errorText(error);
                }
              }
              return admitted;
            };
            // Names the distinct settings and plugin catalog checks behind the withheld components.
            const settingsCheck = (result: ClaudeSessionComponents, skill: boolean, hooks: boolean) =>
              [...new Set([skill && result.checks?.skill, hooks && result.checks?.hooks].filter(Boolean))].join(' ');
            const components = admission();
            reportWithheld(withheld, {
              provider: 'claude',
              stage: 'launch',
              withheld: {
                skill: !components.skill && components.reasons.skill,
                hooks: !components.hooks && components.reasons.hooks,
              },
              error: components.error,
              check: settingsCheck(components, !components.skill, !components.hooks),
            });
            // The running child calls this until its first input and stops after one refusal.
            const refresh = () => {
              const current = admission(components.hooks);
              const kept = (!components.skill || current.skill) && (!components.hooks || current.hooks);
              if (!kept)
                reportWithheld(withheld, {
                  provider: 'claude',
                  stage: 'running',
                  withheld: {
                    skill: components.skill && !current.skill && current.reasons.skill,
                    hooks: components.hooks && !current.hooks && current.reasons.hooks,
                  },
                  error: current.error,
                  check: settingsCheck(current, components.skill && !current.skill, components.hooks && !current.hooks),
                });
              return kept;
            };
            const release = components.skill || components.hooks ? selected : undefined;
            return claudePlan({ ...launch, env: { ...launch.env, ...configHome } }, options, {
              release,
              components,
              refresh,
              withheld,
              environment,
              args,
              commandConfiguration: commandConfiguration(launch),
            });
          },
        }
      : {}),
    ...(prepared?.release
      ? { withoutSessionComponents: () => claudePlan(launch, options, { ...prepared, release: undefined }) }
      : {}),
    commandConfiguration: prepared?.commandConfiguration ?? commandConfiguration(launch),
    inheritedEnvironment: prepared?.environment,
    policy: options.policy,
    agent: 'claude',
    sessionId: options.resume ?? options.sessionId ?? null,
    command: launch.command,
    ...(launch.wrapper ? { wrapper: true } : {}),
    ...(launch.cliFile ? { cliFile: launch.cliFile } : {}),
    args: [
      ...(prepared?.args ?? [...launch.leadingArgs, ...spawnArgs(options, { ...process.env, ...launch.env })]),
      ...(prepared?.release && prepared.components?.skill ? ['--plugin-dir', prepared.release.claudePlugin] : []),
      ...(prepared?.release && prepared.components?.hooks ? ['--plugin-dir', prepared.release.claudeHooksPlugin!] : []),
    ],
    cwd: options.cwd,
    env: claudePlanEnv(launch.env, options),
    driver(send, emit) {
      // Seed Claude's session identity before the first prompt. A resumed CLI can defer reporting it until output begins.
      const wire = new ClaudeWire({
        send,
        emit,
        sessionId: options.resume ?? options.sessionId,
        sessionSkills: prepared?.release
          ? {
              release: prepared.release,
              refresh: prepared.refresh!,
              ...prepared.components,
              withheld: prepared.withheld,
            }
          : undefined,
      });
      return {
        receive: (line) => wire.receive(line),
        contextUsage: () => wire.contextUsage(),
        contextFrame: (text) => wire.contextFrame(text),
        contextOverflow: (id) => wire.contextOverflow(id),
        open: async () => {
          const commands = await wire.initialize();
          if (options.fastMode === undefined) return commands;
          try {
            await wire.setFastMode(options.fastMode);
          } catch (error) {
            if (options.fastMode)
              throw new Error(`Claude did not turn Fast on: ${errorText(error)}. Send /fast to turn Fast off.`, {
                cause: error,
              });
            // The reader's launch settings can start the process fast. Only its own report of `off` shows Standard.
            if (!wire.openedStandard())
              throw new Error(
                `Claude did not turn Fast off: ${errorText(error)}. The process can still run fast, so Arc closed it.`,
                { cause: error },
              );
          }
          return commands;
        },
        setFastMode: (on) => wire.setFastMode(on),
        fastMode: () => wire.fastMode(),
        fastAvailability: () => wire.fastAvailability(),
        prompt: async (prompt, guard, received, modelAccepted, written, canceled, filesRead) =>
          wire.prompt(
            prompt,
            guard,
            undefined,
            undefined,
            received,
            modelAccepted,
            written,
            undefined,
            canceled,
            filesRead,
          ),
        idleEvidence: () => wire.idleEvidence(),
        untouched: () => wire.untouched(),
        compact: async (beforeWrite) => wire.prompt(compactCommand('claude'), undefined, beforeWrite),
        compactForReader: (reader, written, text) => wire.compactForReader(reader, written, text),
        cancelCompaction: (reader) => wire.cancelCompaction(reader),
        clear: async (_name, beforeWrite, writeAttempted) =>
          wire.prompt(clearCommand('claude'), undefined, beforeWrite, writeAttempted),
        answer: (id, answer) => wire.answer(id, answer),
        interrupt: () => wire.interrupt(true),
        sessionId: () => wire.sessionId(),
        close: (reason) => wire.close(reason),
        interruptClearsOpenTurns: true,
        async usage() {
          const [usage, context] = await Promise.all([wire.usage(), wire.contextUsage()]);
          return { usage, context };
        },
        async rateLimits() {
          return readUsageResult(await wire.usage(), Date.now());
        },
        appliedDefaults: () => wire.appliedDefaults(),
        async models() {
          return readClaudeModels(await wire.listModels(), Date.now());
        },
        setAskMode: (mode) =>
          options.policy
            ? Promise.reject(new Error('This session keeps its read-only launch permissions.'))
            : wire.setPermissionMode(claudeAskMode(mode)),
        setModel: async (model) => {
          if (options.policy)
            await wire.setPermissionMode(
              options.policy.readTools.length || !claudeAutoMode(model) ? 'dontAsk' : 'auto',
            );
          await wire.setModel(model);
        },
        toggleRemoteControl: (observer) => wire.toggleRemoteControl(observer),
        remoteControlState: () => wire.remoteControlState(),
        setEffort: (effort) => wire.effortCommand(effort),
        effortStartsTurn: true,
        mcpStatus: () => wire.mcpStatus(),
        mcpToggle: (serverName, enabled) => wire.mcpToggle(serverName, enabled),
        mcpReconnect: (serverName) => wire.mcpReconnect(serverName),
        rename: (sessionId, title) => wire.renameSession(sessionId, title),
      };
    },
  };
}

// A child started only to rename a session that has no child running. It resumes the
// session so the request reaches the right transcript, sends the rename once it has opened,
// and takes no prompt.
export function claudeRenamePlan(launch: Launch, options: SpawnOptions & { resume: string; title: string }): AgentPlan {
  const ordinary = claudePlan({ ...launch, sessionSkills: undefined }, options);
  return {
    ...ordinary,
    driver(send, emit) {
      const wire = new ClaudeWire({ send, emit, sessionId: options.resume });
      return {
        receive: (line) => wire.receive(line),
        async open() {
          await wire.initialize();
          await wire.renameSession(options.resume, options.title);
          return [];
        },
        ...renameOnlyControls('this child was started to rename a session'),
        sessionId: () => wire.sessionId(),
        close: (reason) => wire.close(reason),
      };
    },
  };
}

// Codex thread-opening settings retain immutable launch restrictions or the reader's selected permission mode.
export interface CodexPlanOptions {
  serviceTier?: import('./launchpolicy').ServiceTier;
  policy?: LaunchPolicy;
  beforeForkWrite?: () => void;
  forkWriteAttempted?: () => void;
  cwd: string;
  model?: string;
  effort?: string;
  resume?: string;
  fork?: string;
  clientInfo: ClientInfo;
  approvalPolicy?: ApprovalPolicy;
  approvalsReviewer?: ApprovalsReviewer;
  sandbox?: SandboxMode;
}

// Reads the release for a Codex child and records a child that starts without one.
function codexSessionRelease(launch: Launch, cwd: string): SessionSkillRelease | undefined {
  const release = launch.sessionSkills!.current();
  if (!release)
    reportWithheld(launch.sessionSkills!.withheld, {
      provider: 'codex',
      stage: 'launch',
      withheld: { skill: 'unavailable-release' },
      cwd,
    });
  return release;
}

function codexEnvironment(launch: Launch): Launch['env'] {
  return { ...launch.env, ...CODEX_REMOTE_CONTROL_OFF };
}

// Starts one Codex app-server child per session through the resolved launch executable and arguments.
// Per-session children keep thread ownership in the host's session map.
export function codexPlan(
  launch: Launch,
  options: CodexPlanOptions,
  prepared?: { release?: SessionSkillRelease; environment: NodeJS.ProcessEnv },
): AgentPlan {
  options = {
    ...options,
    ...(options.policy ? ({ approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'read-only' } as const) : {}),
  };
  return {
    ...(!prepared && launch.sessionSkills
      ? {
          prepare: () =>
            codexPlan(launch, options, {
              release: codexSessionRelease(launch, options.cwd),
              environment: { ...process.env },
            }),
        }
      : {}),
    commandConfiguration: commandConfiguration(launch),
    inheritedEnvironment: prepared?.environment,
    policy: options.policy,
    agent: 'codex',
    sessionId: options.resume ?? null,
    command: launch.command,
    ...(launch.wrapper ? { wrapper: true } : {}),
    ...(launch.cliFile ? { cliFile: launch.cliFile } : {}),
    args: [...launch.leadingArgs, ...appServerArgs()],
    cwd: options.cwd,
    env: codexEnvironment(launch),
    service: {
      command: launch.command,
      leadingArgs: launch.leadingArgs,
      cwd: options.cwd,
      env: codexEnvironment(launch),
      inheritedEnvironment: prepared?.environment,
      clientInfo: options.clientInfo,
    },
    driver(send, emit) {
      const usage = codexUsage({
        send,
        emit,
        clientInfo: options.clientInfo,
        cwd: options.cwd,
        sessionSkills: prepared?.release
          ? {
              release: prepared.release,
              refresh: () => retainedSessionSkill(prepared.release!, launch.sessionSkills!),
              withheld: (record) => launch.sessionSkills?.withheld?.({ ...record, cwd: options.cwd }),
            }
          : undefined,
      });
      const { wire } = usage;
      return {
        receive: usage.receive,
        async open(readUsageIdentity = true) {
          await wire.initialize();
          if (readUsageIdentity) void usage.start();
          const commands = await wire.commands();
          if (options.fork) {
            await wire.forkThread(options.fork, options, options.beforeForkWrite, options.forkWriteAttempted);
          } else if (options.resume) {
            await wire.resumeThread(
              options.resume,
              options.policy || options.serviceTier !== undefined ? options : undefined,
            );
          } else await wire.startThread(options);
          // Apply the reader's settings to later turns, including settings for a resumed thread.
          if (options.approvalPolicy && options.approvalsReviewer && options.sandbox) {
            await wire.setApproval(options.approvalPolicy, options.sandbox, options.approvalsReviewer);
          }
          await wire.setModel(options.model ?? '');
          await wire.setEffort(options.effort ?? '');
          return commands;
        },
        prompt: (prompt, guard) => wire.prompt(prompt, guard),
        steerable: () => wire.steerable(),
        steer: (text, attempt) => wire.steer(text, attempt),
        idleEvidence: () => wire.idleEvidence(),
        untouched: () => wire.untouched(),
        compact: async (beforeWrite) => {
          await wire.compact(beforeWrite);
        },
        compactForReader: async (reader) => (await wire.compact(undefined, reader)) ?? 'completed',
        cancelCompaction: (reader) => wire.cancelCompaction(reader),
        clear: async (name, beforeWrite, writeAttempted) => {
          await wire.startThread(options, name, beforeWrite, writeAttempted);
        },
        answer: (id, answer) => wire.answer(id, answer),
        interrupt: () => wire.interrupt(),
        sessionId: () => wire.threadId(),
        close: (reason) => wire.close(reason),
        hasOpenTurns: () => wire.hasOpenTurns(),
        compactionUnresolved: () => wire.compactionUnresolved(),
        commandRunning: () => wire.commandRunning(),
        outlivesTurn: (id) => wire.outlivesTurn(id),
        requestTurnRuns: (id) => wire.requestTurnRuns(id),
        admitsThread: (threadId) => wire.admitsThread(threadId),
        toggleRemoteControl: (observer, prepare) => wire.toggleRemoteControl(observer, prepare),
        releaseRemoteControl: () => wire.releaseRemoteControl(),
        remoteControlState: () => wire.remoteControlState(),
        firstTurn: () => wire.firstTurn(),
        usageSupported: usage.usageSupported,
        openingUsageKey: usage.openingUsageKey,
        discoveredUsageKey: usage.discoveredUsageKey,
        readCodexUsage: usage.readCodexUsage,
        appliedDefaults: () => wire.appliedDefaults(options.cwd, 'model' in options ? (options.model ?? '') : ''),
        async models() {
          return readCodexModels(await wire.models(), Date.now());
        },
        mcpStatus: () => wire.mcpStatus(),
        setAskMode: async (mode) => {
          if (options.policy) refusePolicyChange();
          const { approvalPolicy, approvalsReviewer, sandbox } = codexAskMode(mode);
          Object.assign(options, { approvalPolicy, approvalsReviewer, sandbox });
          await wire.setApproval(approvalPolicy, sandbox, approvalsReviewer);
        },
        setModel: async (model) => {
          options.model = model || undefined;
          await wire.setModel(model);
        },
        setEffort: (effort) => wire.setEffort(effort),
        nextServiceTier: () => wire.nextServiceTier(),
        stageServiceTier: async (tier) => {
          const adopt = await wire.stageServiceTier(tier);
          return () => {
            const adopted = adopt();
            if (adopted) options.serviceTier = tier;
            return adopted;
          };
        },
        rename: (threadId, title) => wire.renameThread(threadId, title),
      };
    },
  };
}

// Starts a Claude child for control reads without persisting a session.
// The Codex idle plan initializes its server without starting a thread.
// Both plans read account usage and model catalogs without sending prompts.
export function claudeIdlePlan(launch: Launch, cwd: string, model = ''): AgentPlan {
  return claudePlan(launch, { cwd, persistSession: false, ...(model ? { model } : {}) });
}

export async function checkCodexServiceTier(
  launch: Launch,
  options: { cwd: string; model: string; serviceTier: import('./launchpolicy').ServiceTier; clientInfo: ClientInfo },
  environment: NodeJS.ProcessEnv,
  runtime: { spawner?: Spawner; openingDeadlineMs?: number; exitGraceMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  if (runtime.signal?.aborted) throw new Error('The service tier check was cancelled.');
  const plan: AgentPlan = {
    commandConfiguration: commandConfiguration(launch),
    agent: 'codex',
    sessionId: null,
    command: launch.command,
    ...(launch.wrapper ? { wrapper: true } : {}),
    ...(launch.cliFile ? { cliFile: launch.cliFile } : {}),
    args: [...launch.leadingArgs, ...appServerArgs()],
    cwd: options.cwd,
    env: codexEnvironment(launch),
    inheritedEnvironment: environment,
    driver(send, emit) {
      const wire = new CodexWire({ send, emit, cwd: options.cwd, clientInfo: options.clientInfo });
      return {
        ...renameOnlyControls('This child only checks the requested service tier.'),
        receive: (line) => wire.receive(line),
        async open() {
          await wire.initialize();
          await wire.startThread({
            ...options,
            ephemeral: true,
            approvalPolicy: 'never',
            approvalsReviewer: 'user',
            sandbox: 'read-only',
          });
          return [];
        },
        sessionId: () => null,
        close: (reason) => wire.close(reason),
      };
    },
  };
  const session = new AgentSession(
    'service-tier-check',
    plan,
    runtime.spawner ?? spawnCli,
    () => {},
    () => {},
    runtime.openingDeadlineMs ?? 15_000,
    runtime.exitGraceMs,
  );
  const cancel = () => {
    void session.dispose();
  };
  runtime.signal?.addEventListener('abort', cancel, { once: true });
  try {
    await session.startOrThrow();
    if (runtime.signal?.aborted) throw new Error('The service tier check was cancelled.');
  } finally {
    runtime.signal?.removeEventListener('abort', cancel);
    await session.dispose();
  }
}

export function codexIdlePlan(
  launch: Launch,
  options: { cwd: string; clientInfo: ClientInfo; model?: string; discoverCommands?: boolean },
): AgentPlan {
  return {
    commandConfiguration: commandConfiguration(launch),
    inheritedEnvironment: { ...process.env },
    agent: 'codex',
    sessionId: null,
    command: launch.command,
    ...(launch.wrapper ? { wrapper: true } : {}),
    ...(launch.cliFile ? { cliFile: launch.cliFile } : {}),
    args: [...launch.leadingArgs, ...appServerArgs()],
    cwd: options.cwd,
    env: codexEnvironment(launch),
    driver(send, emit) {
      const usage = codexUsage({
        send,
        emit,
        clientInfo: options.clientInfo,
        cwd: options.cwd,
      });
      const { wire } = usage;
      return {
        receive: usage.receive,
        async open(readUsageIdentity = true) {
          // No thread is started: this child will never be prompted, and opening one would
          // leave a session on disk the reader never asked for.
          await wire.initialize();
          if (readUsageIdentity) void usage.start();
          return options.discoverCommands === false ? [] : await wire.commands();
        },
        prompt: () => Promise.reject(new Error('this child was started to be asked a question, not to run a turn')),
        compact: () =>
          Promise.reject(new Error('this child was started to be asked a question, not to compact a session')),
        clear: () => Promise.reject(new Error('this child was started to be asked a question, not to clear a session')),
        answer: () => false,
        interrupt: () => Promise.resolve(),
        sessionId: () => null,
        close: (reason) => wire.close(reason),
        usageSupported: usage.usageSupported,
        openingUsageKey: usage.openingUsageKey,
        discoveredUsageKey: usage.discoveredUsageKey,
        readCodexUsage: usage.readCodexUsage,
        appliedDefaults: () => wire.appliedDefaults(options.cwd, 'model' in options ? (options.model ?? '') : ''),
        async models() {
          return readCodexModels(await wire.models(), Date.now());
        },
        mcpStatus: () => wire.mcpStatus(),
      };
    },
  };
}

// The controls a rename-only child refuses. It exists for one command and runs no turn.
function renameOnlyControls(refusal: string): Pick<Driver, 'prompt' | 'compact' | 'clear' | 'answer' | 'interrupt'> {
  return {
    prompt: () => Promise.reject(new Error(refusal)),
    compact: () => Promise.reject(new Error(refusal)),
    clear: () => Promise.reject(new Error(refusal)),
    answer: () => false,
    interrupt: () => Promise.resolve(),
  };
}

// A child started only to name a thread that has no child running. The request needs only
// the server handshake, so no thread is resumed or started and no model turn can begin.
export function codexRenamePlan(
  launch: Launch,
  options: { cwd: string; clientInfo: ClientInfo; threadId: string; title: string },
): AgentPlan {
  return {
    commandConfiguration: commandConfiguration(launch),
    agent: 'codex',
    sessionId: options.threadId,
    command: launch.command,
    ...(launch.wrapper ? { wrapper: true } : {}),
    ...(launch.cliFile ? { cliFile: launch.cliFile } : {}),
    args: [...launch.leadingArgs, ...appServerArgs()],
    cwd: options.cwd,
    env: codexEnvironment(launch),
    driver(send, emit) {
      const wire = new CodexWire({ send, emit, clientInfo: options.clientInfo, cwd: options.cwd });
      return {
        receive: (line) => wire.receive(line),
        async open() {
          await wire.initialize();
          await wire.renameThread(options.threadId, options.title);
          return [];
        },
        ...renameOnlyControls('this child was started to rename a session'),
        sessionId: () => options.threadId,
        close: (reason) => wire.close(reason),
      };
    },
  };
}

// One session rename. The host picks the running child or a rename-only
// child. Claude Code can report success after failing to save, so a Claude rename
// counts only once the saved title file holds the name.
export interface SessionRenameRequest {
  agent: AgentName;
  sessionId: string;
  // The cleaned name. It goes to the agent as given.
  title: string;
  // The transcript, whose saved title file confirms a Claude rename.
  file: string;
  sourceFile?: () => string;
  initial?: boolean;
  current?: () => boolean;
  // The rename-only child, asked for only when no child runs the session.
  idlePlan: () => AgentPlan;
}

export async function renameAgentSession(
  host: AgentHost,
  request: SessionRenameRequest,
  confirm: { attempts?: number; pause?: () => Promise<void> } = {},
): Promise<void> {
  await host.renameSession(request.agent, request.sessionId, request.title, request.idlePlan, request.current);
  if (request.agent === 'claude') {
    await confirmClaudeRename(
      request.title,
      () => {
        const file = request.sourceFile?.() ?? request.file;
        return (
          (request.initial ? readInitialCustomTitle(file, request.sessionId) : null) ?? readCustomTitleSidecar(file)
        );
      },
      confirm,
    );
  }
}

export interface HostOptions {
  recovery?: QuestionRecovery;
  recoverySource?: (agent: AgentName, session: string) => string | null;
  onRecoveryFailure?: () => void;
  spawner?: Spawner;
  readClaudeAccount?: ClaudeAccountReader;
  idleDurationMs: number;
  timer?: AgentHostTimer;
  // How long shutdown waits before asking the operating system to terminate the child.
  // Injected so lifecycle tests do not wait on the production grace period.
  exitGraceMs?: number;
  // The platform whose rule host disposal follows. Tests inject each supported platform.
  platform?: NodeJS.Platform;
  // The file reads of the Codex background service check. Tests inject them.
  serviceFiles?: CodexServiceFiles;
  // The opening-exchange deadline. Tests inject a shorter duration.
  openingDeadlineMs?: number;
  // The session clock. Tests control Stop-ending expiry through this value.
  now?: () => number;
  // Publishes events and state changes to the panel.
  onEvent(event: SessionEvent): void;
  // Captures native command context before turn ownership waits for a prompt receipt.
  onNativeObservation?(key: string, event: NativeEvent): void;
  onStateChange(state: SessionState): void;
  // Reports a busy child that host disposal closes, with its state before the close. `exited` settles when the child
  // exits.
  onBusyStop?(state: SessionState, exited: Promise<void>): void;
}

export interface AgentHostTimer {
  set(callback: () => void, delayMs: number): unknown;
  clear(timer: unknown): void;
}

export interface AgentHousekeeping {
  readonly key: string;
  readonly session: AgentSession;
  readonly generation: number;
}

const AGENT_HOST_TIMER: AgentHostTimer = {
  set(callback, delayMs) {
    const timer = setTimeout(callback, delayMs);
    (timer as { unref?: () => void }).unref?.();
    return timer;
  },
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

// How long an emptied background task list holds its child when no state report or turn end follows.
const TASK_LIST_RELEASE_MS = 5_000;

// Claude caps the delay of a scheduled wake at one hour.
const MAX_WAKE_DELAY_SECONDS = 3_600;

// How often Arc asks again for MCP status that is still settling, and for how long. A settling
// read measures its window from the child's opening exchange, a pending refresh from its first answer.
const MCP_SETTLE_DELAY_MS = 250;
const MCP_SETTLE_WINDOW_MS = 10_000;

// Settles with the answer, or with undefined when `ms` passes first. A failure after that point is ignored.
function answerWithin<T>(work: Promise<T>, timer: AgentHostTimer, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const handle = timer.set(() => resolve(undefined), ms);
    work.then(
      (value) => {
        timer.clear(handle);
        resolve(value);
      },
      (error: unknown) => {
        timer.clear(handle);
        reject(error);
      },
    );
  });
}

// The timer, clock, and caller check of a settling MCP status read on an idle child.
export interface McpSettleOptions {
  timer?: AgentHostTimer;
  now?: () => number;
  // The read stops asking again once this returns false.
  current?: () => boolean;
}

// Frames complete JSON lines from arbitrary stdout chunks. Chunks can contain partial lines or several complete lines.
export class LineReader {
  private buffer = '';
  private bytes = 0;
  private contextId: string | null = null;
  private discarded = false;
  private identifying = true;

  constructor(
    private readonly onLine: (line: string) => void,
    private readonly gate?: ContextFrameGate,
  ) {}

  push(chunk: string): void {
    let at = 0;
    while (at < chunk.length) {
      const cut = chunk.indexOf('\n', at);
      const end = cut < 0 ? chunk.length : cut;
      let part = chunk.slice(at, end);
      if (!this.discarded) {
        if (this.gate && this.identifying && !this.contextId) {
          const room = Math.max(0, CONTEXT_PREFIX_BYTES - this.bytes);
          let prefix = part.slice(0, room);
          while (Buffer.byteLength(prefix, 'utf8') > room) prefix = prefix.slice(0, -1);
          this.contextId = this.gate.identify(this.buffer + prefix);
          if (!this.contextId && Buffer.byteLength(this.buffer + prefix) >= CONTEXT_PREFIX_BYTES)
            this.identifying = false;
        }
        const size = Buffer.byteLength(part, 'utf8');
        if (this.contextId && this.bytes + size > CONTEXT_FRAME_BYTES) {
          this.gate?.overflow(this.contextId);
          this.buffer = '';
          this.discarded = true;
        } else {
          this.buffer += part;
          this.bytes += size;
        }
      }
      if (cut >= 0) {
        if (!this.discarded && this.buffer.trim()) this.onLine(this.buffer.replace(/\r$/, ''));
        else if (this.discarded && this.contextId)
          this.onLine(JSON.stringify({ type: 'control_response', response: { request_id: this.contextId } }));
        this.reset();
      }
      at = cut < 0 ? chunk.length : cut + 1;
    }
  }

  private reset(): void {
    this.buffer = '';
    this.bytes = 0;
    this.contextId = null;
    this.discarded = false;
    this.identifying = true;
  }

  // Whatever was left when the stream ended. Neither CLI always ends its last line.
  flush(): void {
    const rest = this.buffer.trim();
    if (this.discarded && this.contextId)
      this.onLine(JSON.stringify({ type: 'control_response', response: { request_id: this.contextId } }));
    const discarded = this.discarded;
    this.reset();
    if (rest && !discarded) {
      this.onLine(rest);
    }
  }
}

// The opening-exchange deadline. A cold CLI reads settings, plugins, and memory files before it answers.
export const OPENING_DEADLINE_MS = 60_000;

// Whether a Claude transcript records `sessionKind: 'bg'` on a top-level record. Claude Code
// writes it on the first records of a session its background host runs, and not on every
// record. The read covers only the first BACKGROUND_MARK_BYTES, so a refusal never scans a
// long transcript whole. It parses only the lines that name the field.
const BACKGROUND_MARK_BYTES = 1024 * 1024;
export function claudeBackgroundTranscript(file: string | null): boolean {
  if (!file) return false;
  let size: number;
  try {
    size = Math.min(statSync(file).size, BACKGROUND_MARK_BYTES);
  } catch {
    return false;
  }
  let found = false;
  readCompleteLines(file, 0, size, (text) => {
    for (const line of text.split('\n')) {
      if (!line.includes('"sessionKind"')) continue;
      try {
        if ((JSON.parse(line) as { sessionKind?: unknown } | null)?.sessionKind === 'bg') return (found = true);
      } catch {
        // Not a whole record.
      }
    }
    return false;
  });
  return found;
}

// What Claude Code writes on stderr when its background host holds the session a second process resumes.
const CLAUDE_BACKGROUND_HELD = /\bsession is running in the background\b/i;

// The refusal for a Claude session that Claude Code runs in the background now. Its background
// commands take the 8-character short id that `claude --bg` prints.
export function claudeBackgroundRefusal(sessionId: string): string {
  const id = sessionId.slice(0, 8);
  return (
    'Claude Code runs this session in the background, so Arc cannot reach it. ' +
    `To type to it, run claude attach ${id} in a terminal. ` +
    `To continue it in Arc, run claude stop ${id}.`
  );
}

// The recovery for a Claude session whose transcript records background mode. The transcript
// keeps that record after `claude stop`, so the commands stay conditional.
export function claudeBackgroundHint(sessionId: string): string {
  const id = sessionId.slice(0, 8);
  return (
    `If Claude Code runs this session in the background, claude attach ${id} opens it in a terminal, ` +
    `and claude stop ${id} lets Arc continue it.`
  );
}

// How long a child being let go has to end on its own before termination is requested.
// This gives the CLI time to write its settings before a replacement waits for confirmed exit.
export const EXIT_GRACE_MS = 2_000;
// How long a child that refused its session plugins can take to exit after the termination request.
const REPLACED_EXIT_MS = 5_000;

// The expiry period for an ending owed by an accepted Stop.
// `handle` consumes the debt only for an interrupted outcome within this period.
// Expiry prevents an unrelated later interrupted turn from consuming the abandoned turn's debt.
export const STOP_ENDING_GRACE_MS = 60_000;

export function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  message = `nothing came back within ${Math.round(ms / 1000)} seconds`,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: Error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// Unique submission sequence within this extension-host process. Cleanup state uses the same process lifetime.
let sessionTurnSequence = 0;
let nextUsageSource = 0;

// One session and the child running it.
export class AgentSession {
  private readonly background = new Map<string, ClaudeBackgroundWork>();

  backgroundWork(sessionId: string): ClaudeBackgroundWork {
    let work = this.background.get(sessionId);
    if (!work) this.background.set(sessionId, (work = new ClaudeBackgroundWork()));
    return work;
  }

  allBackgroundWork(): ReadonlyMap<string, ClaudeBackgroundWork> {
    return this.background;
  }

  // The hold of Claude's background task list. A list that names a task holds the child. Claude empties the list
  // before it reports the turn that reads the last result, so an emptied list holds until the next state report or
  // turn end, or until TASK_LIST_RELEASE_MS passes.
  private taskList: 'none' | 'open' | 'emptied' = 'none';
  private taskListTimer: unknown;
  private listsSubagent = false;

  // The earliest time that Claude can fire the wake it last accepted. It stays until a turn starts at or after that
  // time, until another accepted call replaces or cancels it, or until the process exits.
  private scheduledWake: number | null = null;

  private releaseFiredWake(): void {
    if (this.scheduledWake !== null && this.now() >= this.scheduledWake) this.scheduledWake = null;
  }

  private holdsBackground(): boolean {
    return this.taskList !== 'none' || [...this.background.values()].some((work) => work.pending);
  }

  private observeTaskList(count: number, subagent: boolean): void {
    const held = this.holdsBackground();
    const listed = this.listsSubagent;
    this.listsSubagent = subagent;
    if (count > 0) {
      this.clearTaskListTimer();
      this.taskList = 'open';
    } else if (this.taskList === 'open') {
      this.taskList = 'emptied';
      this.taskListTimer = this.timer.set(() => {
        if (this.releaseTaskList()) this.changed(true);
      }, TASK_LIST_RELEASE_MS);
    }
    if (listed !== subagent || held !== this.holdsBackground()) this.changed();
  }

  // Ends the hold of an emptied list. Returns whether that released the last background hold.
  private releaseTaskList(): boolean {
    if (this.taskList !== 'emptied') return false;
    this.clearTaskListTimer();
    this.taskList = 'none';
    return !this.holdsBackground();
  }

  private clearTaskListTimer(): void {
    if (this.taskListTimer !== undefined) this.timer.clear(this.taskListTimer);
    this.taskListTimer = undefined;
  }

  readonly usageSource = ++nextUsageSource;
  readonly usageFolder: string;
  private readonly usageConfigPath?: string;
  private readonly profileFile: string | undefined;
  private spawnAccountKey: string | null = null;
  private spawnChild?: () => void;
  private openingSpawn?: Promise<void>;
  private openingUsage: Promise<UsageAccount> | undefined;
  private account: UsageAccount | undefined;
  private usageIdentityRefused = false;

  get usageAccount(): UsageAccount | undefined {
    return this.usageIdentityRefused ? undefined : this.account;
  }
  private readonly heldUsage: { event: RateLimitWireEvent; readAt: number }[] = [];
  // A fresh secret for each spawned process. The Arc command line that the process runs sends it back.
  readonly token = randomBytes(16).toString('hex');
  readonly key: string;
  readonly agent: AgentName;
  readonly cwd: string;
  readonly policy: LaunchPolicy | undefined;
  // The CLI file that this child started from, or null when it is unknown.
  readonly cliFile: CliFile | null;
  readonly driver: Driver;
  readonly service: CodexServiceLaunch | undefined;

  private child?: ChildLike;
  private readonly wrapper: boolean;
  private readonly asks = new Map<string, Ask>();
  private commands: PromptEntry[] = [];
  readonly commandScope: string;
  private commandOutcome: import('./agentwire').CommandDiscoveryOutcome = 'unanswered';
  private skills: string[] = [];
  private effortCacheRebuild: EffortCacheRebuild | null = null;
  private commandVersion = 0;
  private busy = false;
  // Answers the driver is still sending to an ask that outlived its turn. The session counts
  // as busy until each settles, so the child is not retired while an answer is on its way.
  private readonly delivering = new Set<string>();
  // Picks wait for the running turn. A second pick for the same setting replaces the first.
  private heldModel: ((send: (model: string) => Promise<void>) => Promise<void>) | null = null;
  private heldEffort: string | null = null;
  private settingsSent: { promise: Promise<void>; release: () => void } | null = null;
  private drainingSettings = false;
  private applyingModel = false;
  // These prompts count as preparing, but the held picks go out before them.
  private readonly promptsBehindSettings = new Set<{ id: number }>();
  // The prompts whose files Arc still reads, with those behind them. A held pick goes out ahead of them.
  private readonly promptsReading = new Set<{ id: number }>();
  // The Stops that wait for Claude's answer. Each receives the prompts that Claude removed before it read them.
  private readonly stopping = new Set<{ canceled?: (turnId: number) => void }>();
  private readonly preparingTurns = new Set<{ id: number }>();
  private readonly openTurns = new Set<{ id: number }>();
  private readonly commandTurns = new WeakSet<{ id: number }>();
  private readonly readerCompactionTurns = new WeakSet<{ id: number }>();
  // A slash input is only a command candidate until Claude names it in a local result.
  private readonly commandNames = new WeakMap<{ id: number }, string>();
  // The owner of a turn Claude starts by itself, such as one a background task notice wakes.
  // It opens at the first root event after a `result` while no live Arc turn is open or being prepared.
  private agentTurn: { id: number } | null = null;
  private readonly agentTurnIds = new Set<number>();
  private resultSeen = false;
  private readonly nativeTurnOwners = new Map<string, number>();
  private readonly nativeToolOwners = new Map<string, { owner: number; background: boolean }>();
  private readonly respondingTurns = new Set<number>();
  private unansweredTurnIds: readonly number[] = [];
  private readonly responseOwners = new Map<string, number>();
  private readonly pendingResponses: WireEvent[] = [];
  private acceptingPrompts = 0;
  private readonly modelInputs = new WeakSet();
  private readonly inputGenerations = new WeakMap<object, number>();
  private readonly settledInputs = new WeakSet();
  // Turn ends this child reported. Guarded observations use it to tell tracked source growth from outside change.
  private turnEnds = 0;
  // Claude reported `running` and has not reported `idle` since. It keeps the session busy
  // through a turn the CLI started by itself. It also covers a prompt that reached the CLI
  // just after its last `result` but before Arc read that `result`, which the `idle` after it settles.
  private agentRunning = false;
  // Model turn endings and the count when each open turn reached the child.
  // A local command result ends only its command. It does not complete following prompts.
  // An idle report settles joined turns only after their model work ends.
  private turnEndings = 0;
  private readonly openedAtEnding = new WeakMap<{ id: number }, number>();
  // The status of the first model ending after each turn opened. Claude can start and end its own turn
  // before it reports idle, and that later ending says nothing about the prompts settled there.
  private readonly endingStatus = new WeakMap<{ id: number }, TurnOutcome['status']>();
  private interruptedTurnEnds = 0;
  private stoppedSubmission: { id: number; generation: number | null } | null = null;
  // When the Stop that owes that ending was accepted, so an ending that never came stops
  // being owed. See STOP_ENDING_GRACE_MS.
  private interruptedTurnEndAt = 0;
  private lastError: string | null = null;
  // The error the opening exchange failed on, kept whole for a caller that throws it.
  private openingFailure: Error | null = null;
  private ready = false;
  // When the opening exchange completed, on the session clock.
  private readyAt: number | null = null;
  // The settling MCP status read in flight and the checks of the callers that share it.
  private mcpSettling: {
    threadId: string | null;
    promise: Promise<McpServer[] | null>;
    callers: (() => boolean)[];
  } | null = null;
  private exited = false;
  private childTerminated = false;
  private disposePromise: Promise<void> | null = null;
  private stderrTail = '';
  // The code of a child that exited with one before Arc ended it, for an operation the exit cut off.
  private exitCode: number | null = null;

  constructor(
    key: string,
    plan: AgentPlan,
    spawner: Spawner,
    private readonly report: (event: SessionWireEvent, turnId?: number, dispatchTurnId?: number) => void,
    private readonly changed: (backgroundReleased?: boolean) => void,
    private readonly openingDeadlineMs: number = OPENING_DEADLINE_MS,
    private readonly exitGraceMs: number = EXIT_GRACE_MS,
    // Tests inject the clock to control Stop-ending expiry.
    private readonly now: () => number = Date.now,
    retainedBackground?: ClaudeBackgroundWork,
    private readonly observeNative?: (event: NativeEvent) => void,
    private readonly readClaudeAccount?: ClaudeAccountReader,
    private readonly timer: AgentHostTimer = AGENT_HOST_TIMER,
  ) {
    if (plan.sessionId && retainedBackground) this.background.set(plan.sessionId, retainedBackground);
    this.key = key;
    this.agent = plan.agent;
    this.wrapper = plan.wrapper === true;
    this.cliFile = plan.cliFile ?? null;
    this.cwd = plan.cwd;
    this.commandScope = commandScope(plan.agent, plan.cwd, plan.commandConfiguration);
    this.policy = plan.policy;
    this.service = plan.service;
    this.driver = plan.driver(
      (line) => this.child!.stdin.write(line),
      (event) => this.handle(event),
    );
    const inherited = plan.inheritedEnvironment ?? process.env;
    const variable = usageHomeVariable(plan.agent);
    const value =
      usageHomeValue(plan.env, variable, process.platform) ?? usageHomeValue(inherited, variable, process.platform);
    const config = usageConfig(plan.agent, plan.cwd, { [variable]: value });
    this.usageFolder = config.folder;
    if (config.override !== config.folder) this.usageConfigPath = config.override;
    if (plan.agent === 'claude' && this.driver.rateLimits && readClaudeAccount) {
      this.profileFile = config.file;
      this.spawnChild = () => this.spawn(plan, spawner);
    } else {
      this.spawn(plan, spawner);
    }
  }

  private spawn(plan: AgentPlan, spawner: Spawner): void {
    const child = (this.child = spawner(
      plan.command,
      plan.args,
      plan.cwd,
      plan.env,
      plan.agent,
      undefined,
      plan.inheritedEnvironment,
      this.token,
    ));

    const out = new LineReader(
      (line) => this.driver.receive(line),
      this.driver.contextFrame
        ? {
            identify: (text) => this.driver.contextFrame?.(text) ?? null,
            overflow: (id) => this.driver.contextOverflow?.(id),
          }
        : undefined,
    );
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => out.push(String(chunk)));

    // Keep the last 4000 stderr characters for startup and exit failures.
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-4000);
    });

    child.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const name = plan.agent === 'claude' ? 'Claude Code' : 'Codex';
        this.finish(
          `${name} could not start. Check the session folder and the executable in arc.${plan.agent}Path. ${error.message}`,
        );
      } else {
        this.finish(`the agent could not start: ${error.message}`);
      }
    });
    child.on('exit', (code, signal) => {
      this.childTerminated = true;
      out.flush();
      const how = signal ? `signal ${signal}` : `code ${code}`;
      if (!signal && !this.exited) this.exitCode = code;
      this.finish(code === 0 || signal ? null : `the agent stopped with ${how}. ${this.stderrTail.trim()}`.trim());
    });
    // A failed spawn emits `error` then `close`, without `exit`.
    // Error alone does not confirm termination. A running child retains its session until `exit` or `close`.
    child.on('close', () => {
      this.childTerminated = true;
    });
  }

  // How the child exited, with what it wrote on stderr, when it exited with a code before Arc
  // ended it. Null otherwise. Built when asked, because stderr can arrive after the exit event.
  closedDetail(): string | null {
    if (this.exitCode === null) return null;
    const said = this.stderrTail.trim().replace(/\s+/g, ' ');
    return said ? `It exited with code ${this.exitCode}: ${said}` : `It exited with code ${this.exitCode}.`;
  }

  state(): SessionState {
    const fastMode = this.driver.fastMode?.();
    return {
      key: this.key,
      usageSource: this.usageSource,
      agent: this.agent,
      cwd: this.cwd,
      sessionId: this.driver.sessionId(),
      busy: this.busy || this.applyingModel || this.delivering.size > 0,
      ...(this.heldModel || this.applyingModel ? { modelChangeWaiting: true } : {}),
      asks: [...this.asks.values()],
      commands: this.commands,
      commandScope: this.commandScope,
      commandOutcome: this.commandOutcome,
      skills: this.skills,
      ...(this.effortCacheRebuild ? { effortCacheRebuild: this.effortCacheRebuild } : {}),
      ...(fastMode === undefined ? {} : { fastMode }),
      lastError: this.lastError,
      ready: this.ready,
      exited: this.exited,
      ...(this.unansweredTurnIds.length ? { unansweredTurnIds: this.unansweredTurnIds } : {}),
      ...(this.holdsBackground() ? { backgroundPending: true } : {}),
      ...(this.listsSubagent ? { backgroundAgents: true } : {}),
      ...(this.scheduledWake !== null && !this.exited ? { scheduledWake: true } : {}),
      ...(this.driver.commandRunning?.() && !this.exited ? { commandRunning: true } : {}),
      ...(this.wrapper ? { wrapper: true } : this.child?.pid !== undefined ? { pid: this.child.pid } : {}),
    };
  }

  // Completes the opening exchange before prompts. Failure is retained in session state and closes the child.
  // `startOrThrow` exposes that failure as an exception. With `keepComponentRefusal`, a refusal of the session
  // plugins leaves the child running and unreported, so the caller can close it and start one without them.
  async start(keepComponentRefusal = false, readUsageIdentity = true): Promise<void> {
    const spawn = this.spawnChild;
    if (spawn) {
      this.spawnChild = undefined;
      const open = (key: string | null) => {
        if (this.exited) return;
        this.spawnAccountKey = key;
        spawn();
      };
      const openingKey = readUsageIdentity && this.profileFile ? this.readClaudeAccount!(this.profileFile) : null;
      if (openingKey instanceof Promise) this.openingSpawn = openingKey.then(open);
      else open(openingKey);
    }
    if (this.openingSpawn) await this.openingSpawn;
    if (this.exited) return;
    try {
      // Bound an opening that starts but never answers, including a CLI waiting for terminal authentication.
      const commandVersion = this.commandVersion;
      const name = this.agent === 'claude' ? 'Claude Code' : 'Codex';
      const commands = await withDeadline(
        this.driver.open(readUsageIdentity),
        this.openingDeadlineMs,
        `${name} did not open the session within ${Math.round(this.openingDeadlineMs / 1000)} seconds`,
      );
      if (readUsageIdentity) void this.usageIdentity();
      if (this.commandVersion === commandVersion) {
        this.commands = commands;
        this.commandOutcome = 'success';
      }
      this.ready = true;
      this.readyAt = this.now();
    } catch (error) {
      this.openingFailure = error instanceof Error ? error : new Error(String(error));
      if (keepComponentRefusal && this.componentsRefused()) return;
      this.lastError = `the agent could not finish opening the session: ${(error as Error).message}`;
      void this.dispose();
    }
    this.changed();
  }

  // The opening failed because the running child refused the session plugins it loaded.
  componentsRefused(): boolean {
    return this.openingFailure instanceof SessionComponentsRefused;
  }

  // Reports the opening of a child kept after its refusal as failed, for a caller that cannot replace it.
  failKeptOpening(reason: string, report: boolean): void {
    this.lastError = `the agent could not finish opening the session: ${reason}`;
    if (report) this.changed();
  }

  // The opening exchange for a caller whose whole job is the opening, such as a rename-only
  // child. Its failure is thrown with the agent's own message.
  async startOrThrow(): Promise<void> {
    await this.start();
    if (this.openingFailure) {
      throw this.openingFailure;
    }
  }

  // Renames the caller's resolved session without changing a running turn.
  // Passing the requested id lets the provider reject a child that has switched sessions.
  async rename(sessionId: string, title: string): Promise<void> {
    if (this.exited) {
      throw new Error(this.lastError ?? 'the agent is no longer running');
    }
    if (!this.driver.rename) {
      throw new Error('This agent cannot rename the session.');
    }
    await this.driver.rename(sessionId, title);
  }

  // Returns the native turn identity for an accepted submission.
  nativeTurnIdentity(submission: number): string | null {
    for (const [native, owner] of this.nativeTurnOwners) if (owner === submission) return native;
    return null;
  }

  dispatchRootActive(submission: number): boolean {
    return this.respondingTurns.size === 1 && this.respondingTurns.has(submission);
  }

  // An exited child rejects the prompt and retains the failure in session state. `onReceived` runs
  // when the provider reports that it read the prompt, which can be after the prompt resolves.
  async prompt(
    prompt: AgentPromptInput,
    onSubmitted?: (turnId: number) => void,
    guard?: GuardedAttempt,
    onReceived?: (turnId: number) => void,
  ): Promise<number> {
    if (this.exited) {
      // Retain the opening refusal when its failed child has already closed.
      this.lastError = this.lastError ?? 'the agent is no longer running, so the prompt was not sent';
      this.changed();
      throw new Error(this.lastError);
    }
    this.lastError = null;
    const submitted = { id: ++sessionTurnSequence };
    onSubmitted?.(submitted.id);
    const command = /^\/(\S+)/.exec((typeof prompt === 'string' ? prompt : prompt.text).trim())?.[1];
    if (command) this.commandNames.set(submitted, command);
    if (!this.driver.hasOpenTurns) {
      this.preparingTurns.add(submitted);
    }
    this.busy = true;
    this.changed();
    // An effort pick alone still lets a prompt join the running turn.
    const behindSettings =
      this.settingsSent && (this.heldModel || this.applyingModel || !this.takesPromptNow())
        ? this.settingsSent.promise
        : null;
    if (behindSettings) {
      this.promptsBehindSettings.add(submitted);
      try {
        await behindSettings;
      } finally {
        this.promptsBehindSettings.delete(submitted);
      }
      if (this.exited) {
        this.lastError = this.lastError ?? 'the agent is no longer running, so the prompt was not sent';
        this.changed();
        throw new Error(this.lastError);
      }
    }
    try {
      // A Stop during the wait cancels this prompt the way it cancels one queued in the child.
      if (behindSettings && !this.driver.hasOpenTurns && !this.preparingTurns.has(submitted)) {
        throw new Error(PROMPT_STOPPED);
      }
      this.acceptingPrompts += 1;
      let nativeTurnId: void | string;
      try {
        this.openedAtEnding.set(submitted, this.turnEndings);
        if (this.promptsReading.size || (typeof prompt !== 'string' && prompt.assets.length))
          this.promptsReading.add(submitted);
        nativeTurnId = await this.driver.prompt(
          prompt,
          guard,
          onReceived && (() => onReceived(submitted.id)),
          command
            ? () => {
                if (this.readerTurnOwner(submitted.id) !== undefined) {
                  this.modelInputs.add(submitted);
                  this.agentTurn = null;
                }
              }
            : undefined,
          (generation) => this.inputGenerations.set(submitted, generation),
          () => {
            for (const stop of this.stopping) stop.canceled?.(submitted.id);
          },
          () => this.promptsReading.delete(submitted),
        );
      } finally {
        this.promptsReading.delete(submitted);
        this.acceptingPrompts -= 1;
      }
      // A guarded prompt that joined a shared turn leaves that turn with the submission that already owns it.
      if (nativeTurnId && !(guard?.settled?.sharedTurn && this.nativeTurnOwners.has(nativeTurnId)))
        this.nativeTurnOwners.set(nativeTurnId, submitted.id);
      if (this.driver.hasOpenTurns) {
        this.busy = this.driver.hasOpenTurns();
        this.changed();
      } else {
        if (!this.preparingTurns.delete(submitted)) {
          throw new Error(PROMPT_STOPPED);
        }
        if (!this.settledInputs.has(submitted)) this.openTurn(submitted);
        this.busy = this.countedBusy();
        this.changed();
      }
      if (!this.settledInputs.has(submitted)) this.respondingTurns.add(submitted.id);
      this.drainPendingResponses();
      return submitted.id;
    } catch (error) {
      this.drainPendingResponses();
      if (this.driver.hasOpenTurns) {
        this.busy = this.driver.hasOpenTurns();
      } else {
        this.preparingTurns.delete(submitted);
        this.busy = this.countedBusy();
      }
      const refusal = `${
        error instanceof PromptUnconfirmed ? 'the agent did not confirm the prompt' : PROMPT_REFUSED
      }: ${(error as Error).message}`;
      guard?.settle({ outcome: 'unknown', nativeTurnId: null, reason: (error as Error).message });
      // A prompt that Stop kept back is no failure of the session.
      if ((error as Error).message !== PROMPT_STOPPED) this.lastError = refusal;
      this.changed();
      // A prompt refusal can leave the session idle. Applying held settings retains this diagnostic on success.
      this.drainHeldSettings();
      throw new Error(refusal, { cause: error });
    }
  }

  // Why this child cannot take a guarded prompt now, or null with positive idle evidence.
  // Initial `busy: false` alone is not evidence: the provider must have reported idle after its last input.
  guardedIdle(questionId?: string): string | null {
    return this.pendingInput(questionId) ?? (this.driver.idleEvidence?.() === true ? null : 'unconfirmed');
  }

  readyForFirstInput(): boolean {
    return this.pendingInput() === null && this.untouched();
  }

  untouched(): boolean {
    return this.driver.untouched?.() === true;
  }

  private pendingInput(questionId?: string): string | null {
    if (this.exited || !this.ready || this.childTerminated) return 'unavailable';
    if (
      this.busy ||
      this.delivering.size > 0 ||
      (this.asks.size > 0 && (!questionId || !this.guardedQuestion(questionId))) ||
      this.settingsSent !== null ||
      this.preparingTurns.size > 0 ||
      this.openTurns.size > 0 ||
      this.acceptingPrompts > 0 ||
      this.agentRunning ||
      this.driver.hasOpenTurns?.()
    )
      return 'busy';
    return null;
  }

  guardedQuestion(questionId: string): QuestionReply | null {
    if (this.agent !== 'codex') return null;
    let found: QuestionReply | null = null;
    for (const ask of this.asks.values()) {
      if (ask.kind !== 'question' || ask.recovery || !this.driver.outlivesTurn?.(ask.id)) return null;
      for (const question of ask.questions) {
        if (question.id !== questionId) continue;
        if (found || question.secret) return null;
        found = { questionItemId: question.id, question: question.question, answer: '' };
      }
    }
    return found;
  }

  guardedTurnEnds(): number {
    return this.turnEnds;
  }

  guardedLiveReason(): string | null {
    if (this.exited || !this.ready || this.childTerminated) return 'The agent is unavailable.';
    if (
      !this.busy ||
      this.asks.size ||
      this.delivering.size ||
      this.settingsSent !== null ||
      this.preparingTurns.size ||
      this.acceptingPrompts ||
      this.compactionUnresolved() ||
      [...this.openTurns].some((turn) => this.commandNames.has(turn) && !this.modelInputs.has(turn))
    )
      return 'The agent is waiting for pending work.';
    return this.agent === 'claude' || this.driver.steerable?.() === true
      ? null
      : 'The running turn cannot receive live input.';
  }

  guardedLive(
    text: string,
    clientUuid: string,
    onSubmitted?: (turnId: number) => void,
    beforeWrite?: () => void,
  ): GuardedAttempt {
    if (this.agent === 'claude') {
      const attempt = new GuardedAttempt(clientUuid, beforeWrite, true);
      this.prompt({ text, assets: [] }, onSubmitted, attempt).catch((error: unknown) =>
        attempt.settle({ outcome: 'unknown', nativeTurnId: null, reason: (error as Error).message }),
      );
      return attempt;
    }
    const attempt = new GuardedAttempt(clientUuid, beforeWrite);
    if (this.guardedLiveReason() || !this.driver.steer) {
      attempt.settle({ outcome: 'refused', nativeTurnId: null, reason: 'The running turn cannot receive live input.' });
    } else {
      void this.driver
        .steer(text, attempt)
        .catch((error: unknown) =>
          attempt.settle({ outcome: 'unknown', nativeTurnId: null, reason: (error as Error).message }),
        );
    }
    return attempt;
  }

  // Writes one guarded text prompt through the ordinary prompt accounting. The attempt's
  // `written` promise resolves at the input write, and `receipt` settles by the provider receipt.
  guardedPrompt(
    text: string,
    clientUuid: string,
    onSubmitted?: (turnId: number) => void,
    beforeWrite?: () => void,
  ): GuardedAttempt {
    const attempt = new GuardedAttempt(clientUuid, beforeWrite);
    this.prompt({ text, assets: [] }, onSubmitted, attempt).catch((error: unknown) =>
      attempt.settle({ outcome: 'unknown', nativeTurnId: null, reason: (error as Error).message }),
    );
    return attempt;
  }

  // Compaction uses the same running and refusal state as a prompt but a different driver
  // operation. Claude's operation starts a command turn and ends through its normal result.
  // Codex starts through a native request and its wire keeps the reported control turn open
  // until the server reports how it ended.
  // True while an earlier compaction request can still start or finish a turn without an answer.
  compactionUnresolved(): boolean {
    return this.driver.compactionUnresolved?.() ?? false;
  }

  async compact(beforeWrite?: () => void): Promise<number> {
    return this.commandTurn(() => this.driver.compact(beforeWrite), this.compactionWords);
  }

  private readonly compactionWords = {
    command: 'compact',
    gone: 'the agent is no longer running, so the session was not compacted',
    lost: 'the compaction was stopped before it reached the agent',
    refused: 'compact the session',
  };

  async compactForReader(reader: ReaderCompaction, text?: string): Promise<CompactionOutcome> {
    if (reader.signal.aborted) return 'canceled';
    const cancel = () => this.cancelCompaction(reader);
    reader.signal.addEventListener('abort', cancel, { once: true });
    try {
      let outcome: CompactionOutcome = 'completed';
      await this.commandTurn(
        async (written) => {
          if (this.driver.compactForReader) outcome = await this.driver.compactForReader(reader, written, text);
          else await this.driver.compact();
        },
        this.compactionWords,
        // A compaction that Arc starts for an idle session is not a reader command, so the diagnostic stays.
        !reader.beforeWrite,
        true,
      );
      return outcome;
    } finally {
      reader.signal.removeEventListener('abort', cancel);
    }
  }

  cancelCompaction(reader: ReaderCompaction): void {
    this.driver.cancelCompaction?.(reader);
  }

  // Shares prompt running-state and refusal handling with operations that start a command turn.
  // Book the command's turn so its result cannot close a prompt's turn.
  // Reader commands clear the diagnostic. A successful held effort change retains the refusal that left the session idle.
  private async commandTurn(
    run: (written: () => void) => Promise<void>,
    words: { command: string; gone: string; lost: string; refused: string },
    clearsDiagnostic = true,
    waitsForResult = false,
  ): Promise<number> {
    if (this.exited) {
      this.lastError = this.lastError ?? words.gone;
      this.changed();
      throw new Error(this.lastError);
    }
    if (clearsDiagnostic) {
      this.lastError = null;
    }
    const submitted = { id: ++sessionTurnSequence };
    this.commandTurns.add(submitted);
    this.commandNames.set(submitted, words.command);
    if (waitsForResult) this.readerCompactionTurns.add(submitted);
    if (!this.driver.hasOpenTurns) {
      this.preparingTurns.add(submitted);
    }
    this.busy = true;
    this.changed();
    try {
      await run(() => {
        if (this.preparingTurns.delete(submitted)) this.openTurn(submitted);
      });
      if (this.driver.hasOpenTurns) {
        this.busy = this.driver.hasOpenTurns();
        this.changed();
      } else if (waitsForResult) {
        this.preparingTurns.delete(submitted);
        this.openTurns.delete(submitted);
        this.busy = this.countedBusy();
        this.changed();
        this.drainHeldSettings();
      } else {
        if (!this.preparingTurns.delete(submitted)) {
          throw new Error(words.lost);
        }
        this.openTurn(submitted);
        this.busy = true;
        this.changed();
      }
      return submitted.id;
    } catch (error) {
      if (this.driver.hasOpenTurns) {
        this.busy = this.driver.hasOpenTurns();
      } else {
        this.preparingTurns.delete(submitted);
        if (waitsForResult) this.openTurns.delete(submitted);
        this.busy = this.countedBusy();
      }
      // Session state names the failed operation. The thrown error retains the provider's cause for the panel's operation-specific message.
      const cause = (error as Error).message;
      this.lastError = cause
        ? `the agent would not ${words.refused}: ${cause}`
        : `the agent would not ${words.refused} and gave no reason`;
      this.changed();
      this.drainHeldSettings();
      throw error;
    }
  }

  async clear(name: string = '', beforeWrite?: () => void, writeAttempted?: () => void): Promise<number> {
    if (this.exited) {
      this.lastError = this.lastError ?? 'the agent is no longer running, so the session was not cleared';
      this.changed();
      throw new Error(this.lastError);
    }
    this.lastError = null;
    const submitted = { id: ++sessionTurnSequence };
    this.commandTurns.add(submitted);
    this.commandNames.set(submitted, 'clear');
    if (!this.driver.hasOpenTurns) {
      this.preparingTurns.add(submitted);
    }
    this.busy = true;
    this.changed();
    try {
      await this.driver.clear(name, beforeWrite, writeAttempted);
      if (this.agent === 'codex') {
        this.preparingTurns.delete(submitted);
        this.busy = false;
      } else if (this.driver.hasOpenTurns) {
        this.busy = this.driver.hasOpenTurns();
      } else {
        if (!this.preparingTurns.delete(submitted)) {
          throw new Error('the clear was stopped before it reached the agent');
        }
        this.openTurn(submitted);
        this.busy = true;
      }
      this.changed();
      return submitted.id;
    } catch (error) {
      this.preparingTurns.delete(submitted);
      this.busy = this.driver.hasOpenTurns ? this.driver.hasOpenTurns() : this.countedBusy();
      const cause = (error as Error).message;
      this.lastError = cause
        ? `the agent would not clear the session: ${cause}`
        : 'the agent would not clear the session and gave no reason';
      this.changed();
      // A clear refusal can leave the session idle. Applying held settings retains this diagnostic on success.
      this.drainHeldSettings();
      throw error;
    }
  }

  admitsThread(threadId: string | undefined): boolean | Promise<boolean> {
    return this.driver.admitsThread?.(threadId) ?? true;
  }

  answer(id: string, answer: AskAnswer): boolean {
    if (this.policy && this.asks.get(id)?.kind === 'permission' && answer.decision === 'allow') return false;
    // Before the ask leaves, so the session never reads idle while the answer is sent.
    const outlived = answer.decision === 'answer' && (this.driver.outlivesTurn?.(id) ?? false);
    if (outlived) {
      this.delivering.add(id);
    }
    const answered = this.driver.answer(id, answer);
    if (!answered) {
      this.delivering.delete(id);
    }
    if (answered) {
      this.asks.delete(id);
      this.changed();
    }
    return answered;
  }

  // Answers with the prompts whose responses Stop ended. `canceled` receives those that Claude dropped before it read them,
  // ahead of any other output that arrives with that report.
  async interrupt(canceled?: (turnId: number) => void): Promise<number[]> {
    const responses = [...this.respondingTurns];
    const interrupted = this.driver.interruptClearsOpenTurns ? new Set(this.openTurns) : null;
    const preparing = this.driver.interruptClearsOpenTurns ? new Set(this.preparingTurns) : null;
    const stopped =
      interrupted?.size === 1 && this.preparingTurns.size === 0 ? interrupted.values().next().value : undefined;
    const native = stopped ? this.nativeTurnIdentity(stopped.id) : null;
    // A turn Claude started by itself, such as one for a task notification, has no open turn.
    const wasRunning = this.agentRunning;
    const stop = { canceled };
    this.stopping.add(stop);
    const answered = this.driver.interrupt();
    if (preparing) {
      for (const turn of preparing) {
        this.preparingTurns.delete(turn);
      }
      this.busy = this.countedBusy();
      this.changed();
    }
    try {
      await answered.finally(() => this.stopping.delete(stop));
    } catch (error) {
      this.drainHeldSettings();
      throw error;
    }
    if (interrupted) {
      if (
        this.interruptedTurnEnds === 0 &&
        [...interrupted].every((turn) => this.openTurns.has(turn)) &&
        (interrupted.size || wasRunning)
      ) {
        // Claude reports one ending for the active turn after accepting Stop, but none for the
        // queued prompts it canceled. A turn Claude started by itself ends the same way. Keep
        // that ending away from a turn sent afterward. When no ending comes, the `idle` report
        // or STOP_ENDING_GRACE_MS drops the debt.
        this.interruptedTurnEnds += 1;
        this.interruptedTurnEndAt = this.now();
        this.stoppedSubmission = stopped
          ? { id: stopped.id, generation: native === null ? null : Number(native) }
          : null;
      }
      for (const turn of interrupted) {
        this.openTurns.delete(turn);
      }
      this.agentTurn = null;
      // An accepted Stop leaves the session idle before the CLI says so.
      this.agentRunning = false;
      this.busy = this.countedBusy();
      this.drainHeldSettings();
      this.changed();
    }
    for (const id of responses) this.respondingTurns.delete(id);
    return responses;
  }

  // What the agent says it has spent, or nothing when the agent has no way to be asked.
  async usage(): Promise<{ usage: unknown; context: unknown } | null> {
    return this.driver.usage ? await this.driver.usage() : null;
  }

  async contextUsage(): Promise<unknown> {
    return this.driver.contextUsage ? this.driver.contextUsage() : null;
  }

  usageIdentity(): Promise<UsageAccount> {
    return (this.openingUsage ??= (async () => {
      let key = null;
      if (this.driver.openingUsageKey) key = await this.driver.openingUsageKey();
      else if (this.profileFile) {
        const sample = this.readClaudeAccount!(this.profileFile);
        const confirmed = sample instanceof Promise ? await sample : sample;
        if (confirmed === this.spawnAccountKey) key = confirmed;
      }
      const account = this.accountInFolder(key);
      this.account = account;
      for (const { event, readAt } of this.heldUsage.splice(0)) {
        if (!this.exited) this.report({ ...event, usageAccount: account, usageReadAt: readAt });
      }
      return account;
    })());
  }

  // Reads account usage without model tokens.
  async rateLimits(refreshAuthentication = false): Promise<AccountUsageRead> {
    const account = this.account ?? (await this.usageIdentity());
    if (this.driver.readCodexUsage) {
      const { key, reading, identityRefused, refusal } = await this.driver.readCodexUsage(refreshAuthentication);
      if (identityRefused) this.usageIdentityRefused = true;
      return { account: { ...this.accountInFolder(key), ...(refusal ? { refusal } : {}) }, reading };
    }
    return { account, reading: this.driver.rateLimits ? await this.driver.rateLimits(refreshAuthentication) : null };
  }

  async usageSupported(rediscover = false): Promise<boolean> {
    if (!this.driver.usageSupported) return true;
    const supported = await this.driver.usageSupported(rediscover);
    if (this.driver.discoveredUsageKey && this.account?.key !== this.driver.discoveredUsageKey()) {
      this.usageIdentityRefused = true;
    }
    return supported;
  }

  usageDiscoveryAccount(): UsageAccount {
    return this.accountInFolder(this.driver.discoveredUsageKey?.() ?? null);
  }

  private accountInFolder(key: string | null): UsageAccount {
    return {
      folder: this.usageFolder,
      key,
      ...(this.usageConfigPath !== undefined && { configPath: this.usageConfigPath }),
    };
  }

  // Reads applied CLI settings or returns an unavailable result when the driver exposes no settings read.
  async appliedDefaults(): Promise<AppliedDefaults> {
    return this.driver.appliedDefaults
      ? this.driver.appliedDefaults()
      : unavailableDefaults('This agent did not report its settings.');
  }

  async models(): Promise<ModelList | null> {
    return this.driver.models ? await this.driver.models() : null;
  }

  async nextServiceTier(): Promise<ServiceTierEvidence | null> {
    return this.driver.nextServiceTier ? await this.driver.nextServiceTier() : null;
  }

  async stageServiceTier(tier: import('./launchpolicy').ServiceTier): Promise<() => boolean> {
    if (!this.driver.stageServiceTier) throw new Error('This agent has no speed control.');
    return await this.driver.stageServiceTier(tier);
  }

  // How much this session's agent asks before it acts, from now on.
  async setAskMode(mode: AskMode): Promise<void> {
    if (this.driver.setAskMode) {
      await this.driver.setAskMode(mode);
    }
  }

  // Toggles Remote Control on this child. `observer` receives late settlements and connection failures.
  // A fixed launch policy refuses it, because a Remote Control client can change the child's permission mode.
  async toggleRemoteControl(
    observer: (result: RemoteControlResult) => void,
    prepare?: () => Promise<RemoteControlResult | undefined>,
  ): Promise<RemoteControlResult> {
    if (this.policy) return { outcome: 'policy' };
    return this.driver.toggleRemoteControl
      ? await this.driver.toggleRemoteControl(observer, prepare)
      : { outcome: 'unsupported', available: null };
  }

  async releaseRemoteControl(): Promise<RemoteControlResult> {
    return await this.driver.releaseRemoteControl!();
  }

  // Connecting, connected, disconnecting, and uncertain Remote Control hold the child against ordinary idle retirement.
  remoteControlHeld(): boolean {
    return this.remoteControlState() !== 'off';
  }

  remoteControlState(): RemoteControlState {
    return this.driver.remoteControlState?.() ?? 'off';
  }

  firstTurn(): FirstTurn {
    return this.driver.firstTurn?.() ?? 'unknown';
  }

  async setFastMode(on: boolean): Promise<void> {
    if (!this.driver.setFastMode) throw new Error('This agent has no speed control.');
    await this.driver.setFastMode(on);
  }

  async fastAvailability(): Promise<string | null> {
    if (!this.driver.fastAvailability) throw new Error('This agent has no speed control.');
    return await this.driver.fastAvailability();
  }

  async setModel(model: string): Promise<void> {
    if (this.driver.setModel && !this.holdModelChange((send) => send(model))) {
      await this.driver.setModel(model);
    }
  }

  // Holds the entire model change, including any speed change that must precede its control request.
  holdModelChange(change: (send: (model: string) => Promise<void>) => Promise<void>): boolean {
    if (
      this.agent !== 'claude' ||
      !this.driver.setModel ||
      this.exited ||
      (!this.busy && !this.applyingModel && !this.stopping.size)
    ) {
      return false;
    }
    this.heldModel = change;
    this.holdSettings();
    this.changed();
    return true;
  }

  // Changes effort through the driver. An effort command that starts a turn waits until existing work ends.
  // Prompts submitted during that wait follow the command, so they run at the selected level.
  // An empty level drops a held pick without sending a bare `/effort` command.
  // Non-command effort changes reach the driver immediately.
  async setEffort(effort: string): Promise<void> {
    if (!this.driver.setEffort) {
      return;
    }
    if (!this.driver.effortStartsTurn) {
      await this.driver.setEffort(effort);
      return;
    }
    if (!effort) {
      if (this.heldEffort === null) {
        return;
      }
      this.heldEffort = null;
      if (!this.heldModel && !this.drainingSettings) this.releaseSettings();
      this.changed();
      return;
    }
    if (this.busy || this.applyingModel || this.stopping.size) {
      this.heldEffort = effort;
      this.holdSettings();
      this.changed();
      return;
    }
    await this.sendEffort(effort);
  }

  private holdSettings(): void {
    if (this.settingsSent) return;
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.settingsSent = { promise, release };
  }

  private releaseSettings(): void {
    const sent = this.settingsSent;
    this.settingsSent = null;
    sent?.release();
  }

  // Sends an effort command through `commandTurn`. A drained pick is already marked busy and must bypass the waiting rule.
  private async sendEffort(effort: string, clearsDiagnostic = true): Promise<number> {
    return this.commandTurn(
      () => this.driver.setEffort!(effort),
      {
        command: 'effort',
        gone: 'the agent is no longer running, so the effort level was not changed',
        lost: 'the effort change was stopped before it reached the agent',
        refused: 'change the effort level',
      },
      clearsDiagnostic,
    );
  }

  // Endings, accepted Stops, and refused submissions release held settings before waiting prompts.
  private drainHeldSettings(): void {
    if (!this.settingsSent || this.exited || this.drainingSettings || this.runningBesideHeldPrompts()) return;
    if (!this.heldModel && this.heldEffort === null) {
      this.releaseSettings();
      return;
    }
    this.drainingSettings = true;
    void this.sendHeldSettings().finally(() => {
      this.drainingSettings = false;
      if (this.exited) return;
      if (this.heldModel || this.heldEffort !== null) this.drainHeldSettings();
      else this.releaseSettings();
      this.changed();
    });
  }

  private async sendHeldSettings(): Promise<void> {
    while (this.heldModel && !this.exited && !this.runningBesideHeldPrompts()) {
      const change = this.heldModel;
      this.heldModel = null;
      this.applyingModel = true;
      try {
        await change((model) => this.driver.setModel!(model));
      } catch (error) {
        if (!this.exited) this.lastError = (error as Error).message;
      } finally {
        this.applyingModel = false;
      }
    }
    if (this.exited || this.runningBesideHeldPrompts()) return;
    const effort = this.heldEffort;
    this.heldEffort = null;
    if (effort !== null) await this.sendEffort(effort, false).catch(() => {});
  }

  // Whether this session is working on anything other than prompts that a held pick goes out ahead of.
  private runningBesideHeldPrompts(): boolean {
    if (this.driver.hasOpenTurns) {
      return this.busy;
    }
    if (this.openTurns.size > 0 || this.agentRunning || this.stopping.size > 0) {
      return true;
    }
    return [...this.preparingTurns].some(
      (turn) => !this.promptsBehindSettings.has(turn) && !this.promptsReading.has(turn),
    );
  }

  // Whether Claude runs a turn that a prompt written now joins. Prompts already waiting on a held pick keep their place.
  // A turn that Stop is ending takes no more prompts.
  private takesPromptNow(): boolean {
    return (
      this.stopping.size === 0 &&
      this.promptsBehindSettings.size === 0 &&
      (this.agentRunning || [...this.openTurns].some((turn) => !this.commandTurns.has(turn)))
    );
  }

  // Busy state for a driver that leaves turn counting to the host.
  private countedBusy(): boolean {
    return this.preparingTurns.size > 0 || this.openTurns.size > 0 || this.agentRunning;
  }

  // Whether the provider started this turn without an Arc submission.
  startedByAgent(turnId: number): boolean {
    return this.agentTurnIds.has(turnId);
  }

  // Joined model submissions share the first live owner. Pending local inputs wait behind confirmed model work.
  private liveClaudeTurn(): { id: number } | undefined {
    const live = [...this.openTurns].filter(
      (turn) =>
        !this.readerCompactionTurns.has(turn) &&
        (this.openedAtEnding.get(turn) ?? this.turnEndings) >= this.turnEndings,
    );
    return (
      live.find((turn) => !this.commandNames.has(turn) || this.commandTurns.has(turn) || this.modelInputs.has(turn)) ??
      live[0]
    );
  }

  // A receipt can arrive before prompt preparation resolves. Only membership in this live group permits rebinding.
  readerTurnOwner(submittedTurnId: number): number | undefined {
    if (this.agent !== 'claude' || this.driver.hasOpenTurns) return undefined;
    const submission = [...this.openTurns, ...this.preparingTurns].find((turn) => turn.id === submittedTurnId);
    if (
      !submission ||
      this.settledInputs.has(submission) ||
      (this.openedAtEnding.get(submission) ?? -1) < this.turnEndings
    )
      return undefined;
    return this.liveClaudeTurn()?.id ?? submission.id;
  }

  // Opens the owner of a turn Claude started by itself, when the event can start one, and returns its ID.
  private openAgentTurn(): number | undefined {
    if (
      this.agent !== 'claude' ||
      this.driver.hasOpenTurns ||
      (!this.resultSeen && !this.agentRunning) ||
      this.liveClaudeTurn() !== undefined ||
      this.preparingTurns.size > 0
    )
      return undefined;
    this.resultSeen = false;
    this.releaseFiredWake();
    this.agentTurn = { id: ++sessionTurnSequence };
    this.agentTurnIds.add(this.agentTurn.id);
    if (this.agentTurnIds.size > 64) this.agentTurnIds.delete(this.agentTurnIds.values().next().value!);
    return this.agentTurn.id;
  }

  // Ordinary reader input retires an agent-started owner. Slash input waits for native model acceptance.
  private openTurn(turn: { id: number }): void {
    this.openTurns.add(turn);
    if (!this.commandNames.has(turn)) this.agentTurn = null;
    this.resultSeen = false;
    this.openedAtEnding.set(turn, this.turnEndings);
  }

  // Claude's `idle` report ends every prompt or command turn that was open when model work
  // ended. A joined prompt gets no `result`, so this is the only ending it gets.
  // A turn that reached the child after the latest model result cannot have joined the work it
  // ended. It waits for its own `result`, so an `idle` written before the CLI took it settles
  // nothing. The aborted `result` of a Stop does not count, because nothing joins a stopped
  // turn. Prompts still being prepared have not reached the child and stay open. A Stop ending
  // still owed can no longer arrive, because the CLI writes it before `idle`.
  private settleIdle(): SettledOutcome[] {
    const settled: SettledOutcome[] = [];
    for (const turn of this.openTurns) {
      if (this.readerCompactionTurns.has(turn)) continue;
      const status = this.endingStatus.get(turn);
      if (status === undefined) continue;
      this.openTurns.delete(turn);
      this.respondingTurns.delete(turn.id);
      settled.push({ turnId: turn.id, status });
    }
    if (!this.agentTurn) this.agentRunning = false;
    this.interruptedTurnEnds = 0;
    this.stoppedSubmission = null;
    this.busy = this.countedBusy();
    return settled;
  }

  // Returns MCP status or null when the driver exposes no status operation.
  // Null means unavailable. An empty list means the agent reported no servers.
  async mcpStatus(): Promise<McpServer[] | null> {
    return this.driver.mcpStatus ? await this.driver.mcpStatus() : null;
  }

  // Claude can answer an empty MCP list until its claude.ai connectors load, shortly after the
  // opening exchange. While the list is empty, this read asks a Claude child again every
  // MCP_SETTLE_DELAY_MS until MCP_SETTLE_WINDOW_MS after that exchange. It returns the first
  // nonempty list, or the last list once the window closes. A failed retry keeps the last list.
  // An older child and a Codex child get one request. Concurrent callers share one read on
  // the same Codex thread or Claude child. A `fresh` caller sends a new request that later
  // callers can share. The read returns null if the child exits or no caller still wants it
  // during settling.
  settledMcpStatus(
    timer: AgentHostTimer,
    current: () => boolean = () => true,
    fresh = false,
  ): Promise<McpServer[] | null> {
    const threadId = this.agent === 'codex' ? this.driver.sessionId() : null;
    if (!fresh && this.mcpSettling?.threadId === threadId) {
      this.mcpSettling.callers.push(current);
      return this.mcpSettling.promise;
    }
    const callers = [current];
    const settling = {
      threadId,
      callers,
      promise: this.settleMcpStatus(timer, () => callers.some((caller) => caller())),
    };
    this.mcpSettling = settling;
    const clear = () => {
      if (this.mcpSettling === settling) this.mcpSettling = null;
    };
    settling.promise.then(clear, clear);
    return settling.promise;
  }

  // Whether a settling MCP status read is in flight on this child.
  mcpSettlingInFlight(): boolean {
    return this.mcpSettling !== null;
  }

  // Milliseconds left in the settling window, or zero when this child gets no further request.
  private mcpSettleRemaining(): number {
    if (this.agent !== 'claude' || this.readyAt === null) return 0;
    return Math.max(0, this.readyAt + MCP_SETTLE_WINDOW_MS - this.now());
  }

  private async settleMcpStatus(timer: AgentHostTimer, current: () => boolean): Promise<McpServer[] | null> {
    let servers = await this.mcpStatus();
    while (servers?.length === 0 && this.mcpSettleRemaining() > 0) {
      if (this.exited || !current()) return null;
      await new Promise<void>((resolve) => timer.set(resolve, MCP_SETTLE_DELAY_MS));
      if (this.exited || !current()) return null;
      const remaining = this.mcpSettleRemaining();
      if (remaining === 0) break;
      // A retry that gets no answer ends the read at the window end with the last list.
      const next = await answerWithin(this.mcpStatus(), timer, remaining);
      if (next === undefined) break;
      if (next !== null) servers = next;
    }
    return servers;
  }

  // Sets one server's enabled state when the driver exposes a toggle operation.
  async mcpToggle(serverName: string, enabled: boolean): Promise<void> {
    if (this.driver.mcpToggle) {
      await this.driver.mcpToggle(serverName, enabled);
    }
  }

  // Retries one failed server and propagates its connection failure.
  async mcpReconnect(serverName: string): Promise<void> {
    if (this.driver.mcpReconnect) {
      await this.driver.mcpReconnect(serverName);
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }
    this.finish(null);
    const child = this.child;
    if (!child || this.childTerminated) {
      this.disposePromise = Promise.resolve();
      return this.disposePromise;
    }
    // Close input first so the CLI can persist settings during orderly shutdown.
    // Request termination after the grace period if the child remains alive.
    // Replacement waits for this promise, preventing two children from writing the same session.
    this.disposePromise = new Promise<void>((resolve) => {
      const stop = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Wait for exit or close even when the termination request fails.
        }
      }, this.exitGraceMs);
      (stop as { unref?: () => void }).unref?.();
      const terminated = () => {
        clearTimeout(stop);
        resolve();
      };
      child.on('exit', terminated);
      child.on('close', terminated);
      try {
        child.stdin.end();
      } catch {
        // The pipe cannot be closed. Keep the kill timer as the only remaining way to
        // guarantee that a child which is still alive does not outlive this session.
      }
    });
    return this.disposePromise;
  }

  private drainPendingResponses(): void {
    if (this.acceptingPrompts) return;
    const pending = this.pendingResponses.splice(0);
    for (const event of pending) this.handle(event, true);
  }

  private handle(event: WireEvent, replay = false): void {
    if (this.exited) return;
    if (event.kind === 'rateLimit') {
      if (this.usageIdentityRefused) return;
      const readAt = this.now();
      if (this.usageAccount) this.report({ ...event, usageAccount: this.usageAccount, usageReadAt: readAt });
      else {
        // Keep the newest events while the child reports its opening login.
        if (this.heldUsage.length === 64) this.heldUsage.shift();
        this.heldUsage.push({ event, readAt });
      }
      return;
    }
    // The state carries this value, so no listener receives the event. Claude repeats it on every `init`.
    if (event.kind === 'effortCache') {
      const held = this.effortCacheRebuild;
      if (held?.model === event.rebuild?.model) return;
      // A report for one model never narrows a report that covers every model.
      if (event.rebuild && held?.model === null) return;
      this.effortCacheRebuild = event.rebuild;
      this.changed();
      return;
    }
    if (!replay && event.kind === 'native') this.observeNative?.(event.event);
    if (
      !replay &&
      this.pendingResponses.length &&
      this.acceptingPrompts &&
      (event.kind === 'text' ||
        event.kind === 'delta' ||
        event.kind === 'turnEnd' ||
        (event.kind === 'native' && ['toolStart', 'toolEnd', 'rootEnd'].includes(event.event.kind)))
    ) {
      this.pendingResponses.push(event);
      return;
    }
    if (event.kind === 'backgroundTasks') {
      this.observeTaskList(event.count, event.subagent);
      return;
    }
    if (event.kind === 'scheduledWake') {
      const { delaySeconds, scheduledFor = Infinity } = event;
      // The delay counted from a late result ends after the wake. Claude rounds `scheduledFor` up to a minute and can
      // fire when the delay ends. The earlier of the two times covers both.
      this.scheduledWake =
        delaySeconds === null
          ? null
          : Math.min(scheduledFor, this.now() + Math.min(MAX_WAKE_DELAY_SECONDS, Math.max(0, delaySeconds)) * 1000);
      return;
    }
    if (event.kind === 'sessionState') {
      if (this.driver.hasOpenTurns) return;
      const released = this.releaseTaskList();
      if (event.state === 'running') {
        if (this.agentRunning) {
          if (released) this.changed(true);
          return;
        }
        this.agentRunning = true;
        this.busy = true;
        this.releaseFiredWake();
        this.changed(released);
        return;
      }
      // Before the report, so that nothing reading this session sees it idle with a pick still waiting.
      const settledOutcomes = this.settleIdle();
      this.drainHeldSettings();
      this.report({
        kind: 'sessionState',
        state: 'idle',
        settledTurnIds: settledOutcomes.map((one) => one.turnId),
        ...(settledOutcomes.length ? { settledOutcomes } : {}),
      });
      this.changed(released);
      return;
    }
    // Native events retain one exact live turn owner.
    if (event.kind === 'native') {
      const native = event.event;
      if (native.kind === 'background') {
        if (native.provider !== 'claude' || native.sessionId !== this.driver.sessionId()) return;
        const current = this.backgroundWork(native.sessionId);
        const held = this.holdsBackground();
        // After `/clear`, an end carries the new session id, and its launch is held under the earlier one.
        for (const work of claudeTaskEnd(native.evidence) ? this.background.values() : [current])
          work.observe(native.evidence, `${this.usageSource}:${native.generation}`);
        if (held !== this.holdsBackground()) this.changed(held);
        return;
      }
      if (
        native.kind === 'compact' &&
        (native.stage === 'turnStart' || native.stage === 'itemStart') &&
        this.driver.hasOpenTurns
      ) {
        this.busy = this.driver.hasOpenTurns();
        this.changed();
      }
      const toolKey =
        native.kind === 'toolStart' || native.kind === 'toolEnd'
          ? `${native.provider}:${native.sessionId}:${native.turnId ?? native.generation}:${native.toolId}`
          : null;
      const retainedTool = native.kind === 'toolEnd' && toolKey ? this.nativeToolOwners.get(toolKey) : undefined;
      const toolOwner =
        native.kind === 'toolEnd' && (native.background || retainedTool?.background) ? retainedTool?.owner : undefined;
      let owner =
        toolOwner ??
        (this.driver.hasOpenTurns
          ? native.turnId
            ? this.nativeTurnOwners.get(native.turnId)
            : undefined
          : this.agentTurn
            ? this.agentTurn.id
            : this.liveClaudeTurn() && this.preparingTurns.size === 0
              ? this.liveClaudeTurn()!.id
              : ['toolStart', 'toolEnd', 'rootEnd', 'launch'].includes(native.kind)
                ? this.openAgentTurn()
                : undefined);
      if (native.kind === 'toolEnd' && toolKey) this.nativeToolOwners.delete(toolKey);
      let dispatchTurnId: number | undefined;
      if (
        !this.driver.hasOpenTurns &&
        native.kind === 'rootEnd' &&
        ['aborted_streaming', 'aborted_tools', 'aborted'].includes(String(native.evidence.terminal_reason)) &&
        this.interruptedTurnEnds > 0 &&
        this.now() - this.interruptedTurnEndAt <= STOP_ENDING_GRACE_MS
      ) {
        owner = undefined;
        dispatchTurnId = this.stoppedSubmission?.id;
        if (this.stoppedSubmission)
          event = { kind: 'native', event: { ...native, generation: this.stoppedSubmission.generation } };
      }
      // A root event can arrive before the turn start answer names its owner. Hold it the way responses wait.
      const rooted = native.kind === 'toolStart' || native.kind === 'toolEnd' || native.kind === 'rootEnd';
      if (
        native.kind === 'submission' &&
        !this.driver.hasOpenTurns &&
        native.generation !== null &&
        this.preparingTurns.size === 1
      ) {
        this.nativeTurnOwners.set(String(native.generation), this.preparingTurns.values().next().value!.id);
      }
      if (owner === undefined && rooted && this.driver.hasOpenTurns && native.turnId && this.acceptingPrompts) {
        this.pendingResponses.push(event);
        return;
      }
      if (
        owner === undefined &&
        rooted &&
        this.driver.hasOpenTurns &&
        native.turnId &&
        native.provider === this.agent &&
        native.sessionId === this.driver.sessionId() &&
        native.kind === 'toolStart' &&
        native.initiating
      ) {
        owner = ++sessionTurnSequence;
        this.nativeTurnOwners.set(native.turnId, owner);
        this.agentTurnIds.add(owner);
      }
      if (native.kind === 'toolStart' && toolKey && owner !== undefined)
        this.nativeToolOwners.set(toolKey, { owner, background: native.background === true });
      this.report(event, owner, dispatchTurnId);
      return;
    }
    let endedTurnId: number | undefined;
    // The other prompts that one zero-turn result named.
    const alsoEnded: number[] = [];
    let dispatchTurnId: number | undefined;
    let inputOnly = false;
    if (event.kind === 'delta' || event.kind === 'text' || event.kind === 'turnEnd') {
      if (this.driver.hasOpenTurns) {
        endedTurnId = event.nativeTurnId ? this.nativeTurnOwners.get(event.nativeTurnId) : undefined;
        if (endedTurnId === undefined && this.acceptingPrompts && event.nativeTurnId) {
          this.pendingResponses.push(event);
          return;
        }
      } else if (event.kind !== 'turnEnd') {
        endedTurnId = event.sourceId ? this.responseOwners.get(event.sourceId) : undefined;
        endedTurnId ??= this.agentTurn
          ? this.agentTurn.id
          : // A reply event opens no turn. Only a root event opens a turn Claude started by itself.
            this.preparingTurns.size === 0
            ? this.liveClaudeTurn()?.id
            : undefined;
        if (event.sourceId && endedTurnId !== undefined) this.responseOwners.set(event.sourceId, endedTurnId);
      }
    }
    // Reply deltas and activity do not change session state. Report them without triggering repeated state publication.
    if (event.kind === 'delta' || event.kind === 'activity') {
      this.report(event, endedTurnId);
      return;
    }
    // Publish command catalogs before event listeners read session state.
    // `start` also accepts the opening result when the driver emits no catalog event.
    if (event.kind === 'ready' || event.kind === 'commands') {
      if (!('optionalOnly' in event && event.optionalOnly)) this.commandOutcome = event.commandOutcome ?? 'success';
      if (event.commandOutcome !== 'failed' || !this.commands.length) this.commands = event.commands;
      this.commandVersion += 1;
    }
    if (event.kind === 'skills') {
      this.skills = event.skills;
    }
    if (event.kind === 'ask') {
      this.asks.set(event.ask.id, event.ask);
    }
    if (event.kind === 'askResolved') {
      this.asks.delete(event.id);
    }
    if (event.kind === 'foreignTurn' && this.driver.hasOpenTurns) {
      this.busy = this.driver.hasOpenTurns();
    }
    // A late answer settles through `askResolved` after sending, or through a repeated ask after failure.
    // The wire starts its new prompt and supplies the open-turn state.
    if (
      (event.kind === 'ask' && this.delivering.delete(event.ask.id)) ||
      (event.kind === 'askResolved' && this.delivering.delete(event.id))
    ) {
      if (this.driver.hasOpenTurns) {
        this.busy = this.driver.hasOpenTurns();
      }
    }
    const released = event.kind === 'turnEnd' && this.releaseTaskList();
    if (event.kind === 'turnEnd') {
      if (this.driver.hasOpenTurns) {
        this.busy = this.driver.hasOpenTurns();
      } else if (event.inputGenerations) {
        const inputs = [...this.openTurns, ...this.preparingTurns].filter((turn) => {
          const generation = this.inputGenerations.get(turn);
          return generation !== undefined && event.inputGenerations!.includes(generation);
        });
        const owner = this.liveClaudeTurn() ?? this.preparingTurns.values().next().value;
        const ownsWork = !this.agentTurn && inputs.some((turn) => turn.id === owner?.id);
        inputOnly = !ownsWork || [...this.openTurns, ...this.preparingTurns].some((turn) => !inputs.includes(turn));
        if (ownsWork) this.resultSeen = true;
        for (const turn of inputs) {
          if (endedTurnId === undefined) endedTurnId = turn.id;
          else alsoEnded.push(turn.id);
          this.settledInputs.add(turn);
          this.openTurns.delete(turn);
          this.respondingTurns.delete(turn.id);
        }
        this.busy = this.countedBusy();
      } else if (
        !event.localCommand &&
        event.outcome.status === 'interrupted' &&
        this.interruptedTurnEnds > 0 &&
        this.now() - this.interruptedTurnEndAt <= STOP_ENDING_GRACE_MS
      ) {
        // Claude marks a Stop ending `aborted_streaming`, or `aborted_tools` when a tool was running. The wire translates both to `interrupted`.
        // Consume that ending's debt without closing a later prompt's turn.
        this.interruptedTurnEnds -= 1;
        dispatchTurnId = this.stoppedSubmission?.id;
        this.stoppedSubmission = null;
        this.busy = this.countedBusy();
      } else {
        // Expire old Stop-ending debt. An unrelated outcome does not establish that the interrupted ending will never arrive.
        if (this.now() - this.interruptedTurnEndAt > STOP_ENDING_GRACE_MS) {
          this.interruptedTurnEnds = 0;
          this.stoppedSubmission = null;
        }
        const first = event.localCommand
          ? [...this.openTurns].find(
              (turn) =>
                this.commandNames.get(turn) === event.localCommand &&
                this.readerCompactionTurns.has(turn) === Boolean(event.readerCompaction),
            )
          : (this.liveClaudeTurn() ?? [...this.openTurns].find((turn) => !this.readerCompactionTurns.has(turn)));
        if (!event.localCommand && (this.agentTurn || !first || !this.commandTurns.has(first))) {
          this.turnEndings += 1;
          for (const turn of this.openTurns)
            if (!this.endingStatus.has(turn)) this.endingStatus.set(turn, event.outcome.status);
        }
        if (!event.localCommand) this.resultSeen = true;
        if (this.agentTurn && !event.localCommand) {
          endedTurnId = this.agentTurn.id;
          this.agentTurn = null;
        } else if (first) {
          endedTurnId = first.id;
          this.openTurns.delete(first);
        }
        this.busy = this.countedBusy();
      }
      // Remove asks whose driver no longer waits for an answer after the turn ends.
      // Keep asks that the driver identifies as outliving their turn.
      for (const id of [...this.asks.keys()]) {
        if (
          !event.localCommand &&
          !inputOnly &&
          !this.driver.outlivesTurn?.(id) &&
          !this.driver.requestTurnRuns?.(id)
        ) {
          this.asks.delete(id);
        }
      }
    }
    if (event.kind === 'error') {
      this.lastError = event.message;
    }
    // Apply held settings before reporting the ending and releasing waiting prompts.
    if (event.kind === 'turnEnd') {
      this.turnEnds += 1;
      if (endedTurnId !== undefined) this.respondingTurns.delete(endedTurnId);
      this.drainHeldSettings();
    }
    this.report(event, endedTurnId, dispatchTurnId);
    for (const turnId of alsoEnded) this.report(event, turnId);
    this.changed(released);
  }

  private finish(error: string | null): void {
    if (this.exited) {
      return;
    }
    this.exited = true;
    this.clearTaskListTimer();
    this.taskList = 'none';
    this.listsSubagent = false;
    this.preparingTurns.clear();
    this.openTurns.clear();
    this.agentTurn = null;
    this.nativeTurnOwners.clear();
    this.nativeToolOwners.clear();
    this.unansweredTurnIds = [...this.respondingTurns];
    this.respondingTurns.clear();
    this.responseOwners.clear();
    this.pendingResponses.length = 0;
    this.agentRunning = false;
    this.interruptedTurnEnds = 0;
    this.stoppedSubmission = null;
    this.interruptedTurnEndAt = 0;
    this.busy = false;
    this.delivering.clear();
    if (error) {
      this.lastError = error;
    }
    // After the diagnostic, because a prompt waiting on the pick reads it when it is let go.
    this.heldModel = null;
    this.heldEffort = null;
    this.applyingModel = false;
    this.releaseSettings();
    this.driver.close(error ?? 'the agent is no longer running');
    this.asks.clear();
    this.changed();
  }
}

// Reads MCP status through one idle child for an explicit reader request.
// Claude can list a local server as pending before it connects, and can answer an empty list until
// claude.ai connectors load, so the child stays open while its settling read asks again.
// Returns null for an opening failure, a status failure, or an unavailable status operation.
export async function askIdleMcp(
  plan: AgentPlan,
  spawner: Spawner,
  openingDeadlineMs: number = OPENING_DEADLINE_MS,
  settle: McpSettleOptions = {},
): Promise<McpServer[] | null> {
  const session = new AgentSession(
    'idle-mcp',
    prepareAgentPlan(plan),
    spawner,
    () => {},
    () => {},
    openingDeadlineMs,
    undefined,
    settle.now,
  );
  try {
    await session.start(false, false);
    if (session.state().lastError) {
      return null;
    }
    return await session.settledMcpStatus(settle.timer ?? AGENT_HOST_TIMER, settle.current);
  } catch {
    return null;
  } finally {
    void session.dispose();
  }
}

// One press on the servers switch, said in the two ways the row can ask.
export interface McpChange {
  serverName: string;
  // What the switch is being set to, or null where the press was asking for another try at a
  // server that failed.
  enabled: boolean | null;
}

// The resulting MCP status, per-server failures, and whole-operation refusal from an idle change request.
// The idle child applies changes before reading status and completing orderly shutdown.
export interface McpChangeResult {
  // Current server status, or null when the read fails.
  servers: McpServer[] | null;
  // One line per server that refused, empty where all of them answered.
  failures: string[];
  // A startup or operation refusal, separate from failures naming individual servers. Empty when the exchange succeeds.
  refusal: string;
}

export async function askIdleMcpChange(
  plan: AgentPlan,
  spawner: Spawner,
  changes: readonly McpChange[],
  openingDeadlineMs: number = OPENING_DEADLINE_MS,
  settle: McpSettleOptions = {},
): Promise<McpChangeResult> {
  const session = new AgentSession(
    'idle-mcp-set',
    prepareAgentPlan(plan),
    spawner,
    () => {},
    () => {},
    openingDeadlineMs,
    undefined,
    settle.now,
  );
  try {
    await session.start(false, false);
    const refusal = session.state().lastError;
    if (refusal) {
      return { servers: null, failures: [], refusal };
    }
    // Collect individual server failures so remaining requested changes still run.
    const failures: string[] = [];
    for (const change of changes) {
      try {
        if (change.enabled === null) {
          await session.mcpReconnect(change.serverName);
        } else {
          await session.mcpToggle(change.serverName, change.enabled);
        }
      } catch (error) {
        failures.push(`${change.serverName} (${(error as Error).message})`);
      }
    }
    const servers = await session.settledMcpStatus(settle.timer ?? AGENT_HOST_TIMER, settle.current);
    return { servers, failures, refusal: '' };
  } catch (error) {
    return { servers: null, failures: [], refusal: (error as Error).message };
  } finally {
    // Wait for shutdown before returning so the next child reads the CLI's persisted changes.
    await session.dispose();
  }
}

// Everything one idle child was asked for in the exchange it was started for.
export interface IdleAnswers {
  child?: { key: string; usageSource: number };
  usage: UsageReadResult;
  usageFailure: string;
  models: ModelList | null;
  // Commands returned by the opening handshake, available before the reader sends a prompt.
  // Empty when the completed handshake publishes none.
  commands: PromptEntry[];
  commandOutcome: import('./agentwire').CommandDiscoveryOutcome;
}

// Reads account usage and model catalogs through one idle child, then closes it.
// Usage and model requests handle failures independently. Opening or spawner failure rejects the exchange.
export async function askIdle(
  plan: AgentPlan,
  spawner: Spawner,
  openingDeadlineMs: number = OPENING_DEADLINE_MS,
  onUsage?: (reading: UsageReadResult, failure: string, account: UsageAccount) => unknown,
  admit: () => boolean = () => true,
  onDiscovery: (
    supported: boolean | null,
    source: number,
    account: UsageAccount,
    confirmed?: boolean,
  ) => boolean = () => true,
  force = false,
  options: {
    onCommands?: (commands: PromptEntry[], outcome: import('./agentwire').CommandDiscoveryOutcome) => void;
    controls?: boolean;
    usageOnly?: boolean;
    signal?: AbortSignal;
    readClaudeAccount?: ClaudeAccountReader;
  } = {},
): Promise<IdleAnswers> {
  if (options.signal?.aborted) throw new Error('The command read was cancelled.');
  const session = new AgentSession(
    'idle',
    prepareAgentPlan(plan),
    spawner,
    () => {},
    () => {},
    openingDeadlineMs,
    undefined,
    undefined,
    undefined,
    undefined,
    options.controls === false ? undefined : (options.readClaudeAccount ?? readClaudeAccountKey),
  );
  const cancel = () => {
    void session.dispose();
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    await session.start(false, options.controls !== false);
    const failed = session.state().lastError;
    if (failed) {
      throw new Error(failed);
    }
    if (!admit() || options.signal?.aborted || session.state().exited)
      return { usage: null, usageFailure: '', models: null, commands: [], commandOutcome: 'unanswered' };
    // The completed handshake has already supplied commands.
    const commands = session.state().commands;
    const commandOutcome = session.state().commandOutcome;
    options.onCommands?.(commands, commandOutcome);
    if (options.controls === false) return { usage: null, usageFailure: '', models: null, commands, commandOutcome };
    // Exclude MCP status here because that read asks again while claude.ai connectors load.
    // Account usage and model requests run independently through the same child.
    let usageFailure = '';
    let publishUsage = true;
    let account: UsageAccount = { folder: session.usageFolder, key: null };
    const readUsage = async () => {
      account = session.usageAccount ?? (await session.usageIdentity());
      if (!onDiscovery(null, session.usageSource, account)) {
        publishUsage = false;
        return null;
      }
      if (session.agent !== 'codex') {
        publishUsage = onDiscovery(true, session.usageSource, account);
        return publishUsage ? session.rateLimits(force) : null;
      }
      return (async () => {
        let supported: boolean;
        try {
          supported = await session.usageSupported();
        } catch (error) {
          publishUsage = onDiscovery(true, session.usageSource, account, false);
          throw error;
        }
        const discovered = session.usageDiscoveryAccount();
        publishUsage = onDiscovery(supported, session.usageSource, discovered) && supported;
        if (!publishUsage) return null;
        return await session.rateLimits(force);
      })();
    };
    const [usage, models] = await Promise.all([
      readUsage()
        .catch((error: Error) => {
          usageFailure = error.message;
          return null;
        })
        .then(async (answer) => {
          if (publishUsage) await onUsage?.(answer?.reading ?? null, usageFailure, answer?.account ?? account);
          return answer?.reading ?? null;
        }),
      options.usageOnly ? null : session.models().catch(() => null),
    ]);
    return {
      usage,
      usageFailure,
      models,
      commands,
      commandOutcome,
      ...(commands.some((command) => command.sessionSkillRelease)
        ? { child: { key: session.key, usageSource: session.usageSource } }
        : {}),
    };
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    if (options.controls === false || options.usageOnly) await session.dispose();
    else void session.dispose();
  }
}

// Reads an agent's models through one idle child, without an account usage request.
export async function askIdleModels(plan: AgentPlan, spawner: Spawner): Promise<ModelList | null> {
  return (await askIdle(plan, spawner, undefined, undefined, undefined, () => false)).models;
}

export const USAGE_REFRESH_DEADLINE_MS = 120_000;

// Serializes account reads independently of the remaining catalog work.
// Repeated requests share an answer only when they target the same owner-scoped MCP discovery.
export class UsageReadQueue {
  private nextAttempt = 0;
  private nextOperation = 0;
  private expiresAt = 0;
  private attempt: import('./view/usage.ts').UsageRefresh | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  constructor(
    private readonly publish: (state: import('./view/usage.ts').UsageRefresh) => void = () => {},
    private readonly excluded: (agent: string) => boolean = () => false,
  ) {}

  begin(agents: readonly string[]): number | null {
    if (
      this.disposed ||
      (this.attempt && Object.values(this.attempt.agents).some((state) => this.pending(state.phase)))
    )
      return null;
    const id = ++this.nextAttempt;
    this.expiresAt = Date.now() + USAGE_REFRESH_DEADLINE_MS;
    this.attempt = {
      id,
      agents: Object.fromEntries(
        agents.map((agent) => [agent, { phase: agent === 'codex' ? 'discovering' : 'queued', detail: '' }]),
      ),
    };
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const [agent, state] of Object.entries(this.attempt?.agents ?? {})) {
        if (!this.pending(state.phase)) continue;
        this.update(agent, id, 'failed', USAGE_TIMED_OUT);
        const waiting = this.deferred.get(agent);
        if (waiting?.attempt === id) this.failDeferred(agent, new Error(USAGE_TIMED_OUT));
      }
    }, USAGE_REFRESH_DEADLINE_MS);
    this.emit();
    return id;
  }

  private pending(phase: string): boolean {
    return ['discovering', 'queued', 'waiting', 'reading'].includes(phase);
  }
  current(agent: string, id?: number): boolean {
    return (
      !this.disposed &&
      (id === undefined ||
        (this.attempt?.id === id && Date.now() < this.expiresAt && this.pending(this.attempt.agents[agent]?.phase)))
    );
  }
  private emit(): void {
    if (!this.attempt) return;
    if (!Object.values(this.attempt.agents).some((state) => this.pending(state.phase)) && this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.publish({ id: this.attempt.id, agents: structuredClone(this.attempt.agents) });
  }
  private update(agent: string, id: number, phase: import('./view/usage.ts').UsageRefreshPhase, detail = ''): void {
    if (phase === 'excluded' && !this.disposed && this.attempt?.id === id && this.attempt.agents[agent]) {
      this.attempt.agents[agent] = { phase, detail: '' };
      this.emit();
      return;
    }
    if (this.disposed || this.attempt?.id !== id || !this.pending(this.attempt.agents[agent]?.phase)) return;
    if (Date.now() >= this.expiresAt) {
      phase = 'failed';
      detail = USAGE_TIMED_OUT;
    }
    if (phase === 'failed' && this.excluded(agent)) {
      phase = 'excluded';
      detail = '';
    }
    if (phase === 'waiting' && this.attempt.agents[agent].phase === 'discovering') phase = 'discovering';
    this.attempt.agents[agent] = { phase, detail };
    this.emit();
  }
  reading(agent: string, id?: number, operation?: number): boolean {
    if (!this.current(agent, id)) return false;
    const active = this.active.get(agent);
    if (operation !== undefined && active?.operation !== operation) return false;
    if (active) active.sent = true;
    if (id !== undefined) this.update(agent, id, 'reading');
    return true;
  }
  admitted(agent: string): void {
    const state = this.attempt?.agents[agent];
    if (!state || this.pending(state.phase) || state.superseded) return;
    state.superseded = true;
    this.emit();
  }
  result(
    agent: string,
    id: number | undefined,
    phase: 'success' | 'empty' | 'failed' | 'excluded' | 'unavailable',
    detail = '',
    operation?: number,
  ): void {
    const active = this.active.get(agent);
    if (operation !== undefined && active?.operation !== operation) return;
    if (active && active.attempt === id) {
      for (const joined of active.joined) this.update(agent, joined, phase, detail);
      this.active.delete(agent);
      active.release();
    }
    if (id !== undefined) this.update(agent, id, phase, detail);
    else if (phase === 'excluded' && this.attempt?.agents[agent] && !this.pending(this.attempt.agents[agent].phase)) {
      this.attempt.agents[agent] = { phase, detail: '' };
      this.emit();
    }
    if (phase === 'excluded') {
      const waiting = this.deferred.get(agent);
      if (waiting) {
        this.deferred.delete(agent);
        waiting.resolve();
      }
    }
  }
  // Attempts that an interrupted reading left unfinished, for a later reading to publish to.
  private readonly handed = new Map<string, number[]>();
  handOver(agent: string, operation?: number): void {
    const active = this.active.get(agent);
    if (!active || active.operation !== operation) return;
    const attempts = active.attempt === undefined ? [...active.joined] : [active.attempt, ...active.joined];
    this.handed.set(agent, [...(this.handed.get(agent) ?? []), ...attempts]);
    this.active.delete(agent);
    active.release();
  }
  takeOver(agent: string, operation: number): void {
    const active = this.active.get(agent);
    if (active?.operation !== operation) return;
    for (const attempt of this.handed.get(agent) ?? []) active.joined.add(attempt);
    this.handed.delete(agent);
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const request of this.active.values()) request.background?.abort();
    for (const agent of this.deferred.keys()) this.failDeferred(agent, new Error('Usage reading stopped.'));
    if (this.attempt)
      for (const agent of Object.keys(this.attempt.agents))
        this.update(agent, this.attempt.id, 'failed', 'Usage reading stopped.');
    this.disposed = true;
  }
  private readonly active = new Map<
    string,
    {
      force: boolean;
      requestOwner: string;
      promise: Promise<void>;
      operation: number;
      release: () => void;
      attempt?: number;
      sent: boolean;
      joined: Set<number>;
      background?: AbortController;
    }
  >();
  private readonly deferred = new Map<
    string,
    {
      promise: Promise<void>;
      resolve: () => void;
      reject: (error: Error) => void;
      attempt?: number;
      operation?: number;
    }
  >();

  runBackground(agent: string, read: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const phase = this.attempt?.agents[agent]?.phase;
    if (this.active.has(agent) || (phase && this.pending(phase))) return Promise.resolve();
    const background = new AbortController();
    return this.run(agent, false, () => read(background.signal), '', undefined, undefined, background);
  }

  run(
    agent: string,
    force: boolean,
    read: (force: boolean, operation: number) => Promise<void>,
    requestOwner = '',
    attempt?: number,
    ownedOperation?: number,
    background?: AbortController,
  ): Promise<void> {
    if (!this.current(agent, attempt)) return Promise.resolve();
    const active = this.active.get(agent);
    if (ownedOperation !== undefined) {
      return active?.operation === ownedOperation
        ? Promise.resolve().then(() => (this.current(agent, attempt) ? read(force, ownedOperation) : undefined))
        : Promise.resolve();
    }
    if (active?.background) {
      active.background.abort();
      this.result(agent, active.attempt, 'empty', '', active.operation);
      return this.run(agent, force, read, requestOwner, attempt);
    }
    if (active) {
      if (attempt !== undefined && active.force && active.sent && active.requestOwner === requestOwner) {
        active.joined.add(attempt);
        this.update(agent, attempt, 'reading');
        return active.promise;
      }
      if (
        active.requestOwner === requestOwner &&
        (!force || active.force) &&
        (attempt === undefined || active.attempt === attempt)
      ) {
        return active.promise;
      }
      return active.promise.then(
        () => this.run(agent, force, read, requestOwner, attempt),
        () => this.run(agent, force, read, requestOwner, attempt),
      );
    }

    const operation = ++this.nextOperation;
    let release = () => {};
    const account = new Promise<void>((resolve) => {
      release = resolve;
    });
    const promise = Promise.resolve().then(() =>
      this.current(agent, attempt) && !background?.signal.aborted ? read(force, operation) : undefined,
    );
    this.active.set(agent, {
      force,
      requestOwner,
      promise: account,
      operation,
      release,
      attempt,
      sent: false,
      joined: new Set(),
      background,
    });
    const clear = () => {
      this.result(agent, attempt, 'empty', '', operation);
      release();
    };
    void promise.then(clear, (error: Error) => {
      this.result(agent, attempt, 'failed', error.message, operation);
      clear();
    });
    return promise;
  }

  waitUntilIdle(agent: string, force: boolean, attempt?: number, operation?: number): Promise<void> | null {
    if (!force) {
      return null;
    }
    const waiting = this.deferred.get(agent);
    if (waiting) {
      return waiting.promise;
    }
    let resolve = () => {};
    let reject = (_error: Error) => {};
    const promise = new Promise<void>((settle, fail) => {
      resolve = settle;
      reject = fail;
    });
    this.deferred.set(agent, {
      promise,
      resolve,
      reject,
      attempt,
      operation: operation ?? this.active.get(agent)?.operation,
    });
    if (attempt !== undefined) this.update(agent, attempt, 'waiting');
    return promise;
  }

  resumeDeferred(agent: string, read: (attempt?: number, operation?: number) => Promise<void>): Promise<void> | null {
    const waiting = this.deferred.get(agent);
    if (!waiting) {
      return null;
    }
    this.deferred.delete(agent);
    try {
      if (!this.current(agent, waiting.attempt)) waiting.resolve();
      else void read(waiting.attempt, waiting.operation).then(waiting.resolve, waiting.reject);
    } catch (error) {
      waiting.reject(error as Error);
    }
    return waiting.promise;
  }

  failDeferred(agent: string, error: Error): boolean {
    const waiting = this.deferred.get(agent);
    if (!waiting) {
      return false;
    }
    this.deferred.delete(agent);
    waiting.reject(error);
    return true;
  }
}

// The model catalog's refresh interval. CLI releases change catalogs less often than turns change account usage.
export const MODELS_FRESH_MS = 12 * 60 * 60 * 1000;

// Keeps each agent's latest model catalog and suppresses repeated failed automatic reads.
// A seeded catalog from an earlier run is carried. It draws the fields and offers its rows, but `get` and `pending`
// treat its agent as pending, so it never rejects a pick. The first fresh catalog replaces it.
export class ModelBook {
  private readonly byAgent = new Map<string, ModelList>();
  private readonly carried: Map<string, ModelList>;
  // Agents whose catalog read failed, with the time and the CLI file that failed or null when it was unknown or missing.
  // An explicit refresh or another file clears this suppression. It expires for an agent whose catalog was dropped.
  private readonly silent = new Map<string, { file: CliFile | null; at: number }>();
  // The last known CLI file of each agent. Catalogs and failures from another file are refused.
  private readonly files = new Map<string, CliFile>();
  // Agents whose catalog a changed CLI file dropped, until another catalog answers.
  private readonly replaced = new Set<string>();

  constructor(
    seed: Readonly<Record<string, ModelList>> = {},
    private readonly save: (agent: string, list: ModelList, readPath?: string) => void = () => {},
    private readonly forget: (agent: string, file: CliFile) => void = () => {},
  ) {
    this.carried = new Map(Object.entries(seed));
    for (const [agent, list] of this.carried) if (list.cliFile) this.files.set(agent, list.cliFile);
  }

  // Records the CLI file that the agent's next child starts from, and returns whether it replaced another known file.
  // A replaced file drops the catalog, its saved copy, and the failure suppression. An unknown file changes nothing.
  see(agent: string, file: CliFile | null): boolean {
    if (!file) return false;
    if (!sameCliFile(this.silent.get(agent)?.file, file)) this.silent.delete(agent);
    const replaced = this.obsolete(agent, file);
    this.files.set(agent, file);
    if (!replaced) return false;
    if (this.byAgent.delete(agent) || this.carried.has(agent)) this.replaced.add(agent);
    this.carried.delete(agent);
    this.forget(agent, file);
    return true;
  }

  private obsolete(agent: string, file: CliFile | null | undefined): boolean {
    const known = this.files.get(agent);
    return !!known && !!file && !sameCliFile(known, file);
  }

  // `readPath` is the CLI path setting when the read that answered `list` started, and `file` the CLI file that the
  // answering child started from. An answer from a replaced file is refused.
  note(agent: string, list: ModelList, readPath?: string, file?: CliFile | null): boolean {
    if (this.obsolete(agent, file)) return false;
    const held = file ? { ...list, cliFile: file } : list;
    this.byAgent.set(agent, held);
    this.carried.delete(agent);
    this.silent.delete(agent);
    this.replaced.delete(agent);
    this.save(agent, held, readPath);
    return true;
  }

  // Suppress automatic retries while retaining the existing catalog. `file` is the CLI file that the failed child started
  // from, and `current` the file at the failure. A file that is missing then allows a retry when it returns.
  noteSilent(agent: string, file: CliFile | null = null, current: CliFile | null = file): void {
    if (this.obsolete(agent, file)) return;
    this.silent.set(agent, { file: current && file, at: Date.now() });
  }

  // Whether a changed CLI file dropped the agent's catalog and no other catalog answered yet.
  dropped(agent: string): boolean {
    return this.replaced.has(agent);
  }

  // Drop a carried catalog, as when its CLI path changes.
  dropCarried(agent: string): void {
    this.carried.delete(agent);
  }

  // The fresh catalog of this run. A carried catalog answers null, so a pick it lacks is kept.
  get(agent: string): ModelList | null {
    return this.byAgent.get(agent) ?? null;
  }

  // An agent without a fresh catalog is pending while a read can still answer or a carried catalog stands in. It is also
  // pending after a changed CLI file dropped its catalog, so a failed read rejects no saved value.
  pending(agent: string): boolean {
    if (this.byAgent.has(agent)) return false;
    return this.carried.has(agent) || this.replaced.has(agent) || !this.silent.has(agent);
  }

  // Every list the fields draw from, keyed by agent. A fresh catalog wins over a carried one.
  lists(): Record<string, ModelChoice[]> {
    const out: Record<string, ModelChoice[]> = {};
    for (const [agent, list] of this.carried) out[agent] = list.models;
    for (const [agent, list] of this.byAgent) out[agent] = list.models;
    return out;
  }

  // Selects agents whose catalogs need a refresh. Force clears failure suppression and bypasses the age check.
  // A carried catalog never counts as read, so the first request of each run reads the CLI. An agent whose catalog was
  // dropped has none to show, so its failure suppresses requests only for the usage refresh interval.
  toAsk(agents: readonly string[], now: number, force: boolean): string[] {
    if (force) {
      for (const agent of agents) this.silent.delete(agent);
      return [...agents];
    }
    return agents.filter((agent) => {
      const failed = this.silent.get(agent);
      if (failed && !(this.replaced.has(agent) && now - failed.at >= USAGE_FRESH_MS)) {
        return false;
      }
      const list = this.byAgent.get(agent);
      return !list || now - list.readAt > MODELS_FRESH_MS;
    });
  }
}

// The saved-state calls the stores below use. `globalState` supplies them.
export interface SavedStateStorage {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
  keys(): readonly string[];
}

const SAVED_CATALOG_PREFIX = 'arc.savedModelCatalog.v1:';

// Reads the saved catalog of each agent whose saved CLI path matches the configured one.
export function savedCatalogs(
  storage: SavedStateStorage,
  cliPath: (agent: string) => string,
  agents: readonly string[],
): Record<string, ModelList> {
  const out: Record<string, ModelList> = {};
  for (const agent of agents) {
    const entry = storage.get(SAVED_CATALOG_PREFIX + agent) as { cliPath?: unknown; list?: ModelList } | undefined;
    if (entry?.cliPath !== cliPath(agent) || !Array.isArray(entry.list?.models)) continue;
    // A saved list can still carry the label that Codex published.
    out[agent] =
      agent === 'codex'
        ? { ...entry.list, models: entry.list.models.map((m) => ({ ...m, label: codexModelLabel(m.label) })) }
        : entry.list;
  }
  return out;
}

// Saves one catalog per agent, with the CLI path that started its read. A catalog from another path replaces it.
// A read that started under a path other than the configured one saves nothing. A failed save is logged.
export async function saveCatalog(
  storage: SavedStateStorage,
  agent: string,
  readPath: string | undefined,
  configuredPath: string,
  list: ModelList,
): Promise<void> {
  if (readPath === undefined || readPath !== configuredPath) return;
  try {
    await storage.update(SAVED_CATALOG_PREFIX + agent, { cliPath: readPath, list });
  } catch (error) {
    console.warn('Arc: the model list was not saved, so the next window reads it again.', error);
  }
}

// Removes an agent's saved catalog after its CLI file changed to `file`. Another window can already have saved the
// catalog of that file, which stays.
export async function forgetCatalog(storage: SavedStateStorage, agent: string, file: CliFile): Promise<void> {
  const entry = storage.get(SAVED_CATALOG_PREFIX + agent) as { list?: ModelList } | undefined;
  if (!entry || sameCliFile(entry.list?.cliFile, file)) return;
  try {
    await storage.update(SAVED_CATALOG_PREFIX + agent, undefined);
  } catch {
    // The next window compares the file of a catalog that stayed, and drops it then.
  }
}

// The model list Codex saves as `models_cache.json`. A read stats the file and parses it again
// only when its modification time changed, so an unchanged file costs one stat. A missing file
// reads as no models.
export class CodexModelsCacheFile {
  private modifiedAt: number | null = null;
  private models: readonly ListedModel[] = [];

  constructor(
    private readonly file: string,
    private readonly files: {
      statSync(file: string): { mtimeMs: number };
      readFileSync(file: string, encoding: 'utf8'): string;
    } = {
      statSync,
      readFileSync,
    },
  ) {}

  read(): readonly ListedModel[] {
    let modifiedAt: number;
    try {
      modifiedAt = this.files.statSync(this.file).mtimeMs;
    } catch {
      this.modifiedAt = null;
      // An empty list stays the same array, so readers that compare lists see no change.
      if (this.models.length) this.models = [];
      return this.models;
    }
    if (modifiedAt === this.modifiedAt) return this.models;
    let text: string;
    try {
      text = this.files.readFileSync(this.file, 'utf8');
    } catch {
      // Codex can hold the file while it rewrites it. The held list stays, and the next call reads again.
      return this.models;
    }
    this.modifiedAt = modifiedAt;
    this.models = readCachedModels(text);
    return this.models;
  }
}

const SAVED_DEFAULTS_PREFIX = 'arc.savedDefaults.v1:';
// The number of applied defaults readings the store keeps, newest first by save time.
export const SAVED_DEFAULTS_LIMIT = 64;

interface SavedDefaultsEntry {
  key: string;
  defaults: AppliedDefaults;
  savedAt: number;
}

function savedDefaultsEntry(raw: unknown): SavedDefaultsEntry | null {
  const entry = raw as Partial<SavedDefaultsEntry> | undefined;
  const defaults = entry?.defaults;
  if (typeof entry?.key !== 'string' || typeof entry.savedAt !== 'number' || !defaults) return null;
  if (defaults.status !== 'ready' && defaults.status !== 'unavailable') return null;
  return entry as SavedDefaultsEntry;
}

// Saved applied defaults readings, one saved-state key per reading, so two windows never overwrite each other.
// The key name hashes the defaults key. The value holds the key, and a lookup matches it.
export class SavedDefaults {
  constructor(
    private readonly storage: SavedStateStorage,
    private readonly rules: PlatformPath,
    private readonly now: () => number = Date.now,
  ) {}

  private name(key: string): string {
    return SAVED_DEFAULTS_PREFIX + createHash('sha256').update(key).digest('hex');
  }

  get(agent: string, cwd: string, model: string): AppliedDefaults | undefined {
    const key = defaultsKey(agent, cwd, model, this.rules);
    const entry = savedDefaultsEntry(this.storage.get(this.name(key)));
    return entry?.key === key ? entry.defaults : undefined;
  }

  // A failed save is logged and never rejects.
  async save(agent: string, cwd: string, model: string, defaults: AppliedDefaults): Promise<void> {
    if (defaults.status === 'loading') return;
    const key = defaultsKey(agent, cwd, model, this.rules);
    try {
      await this.storage.update(this.name(key), { key, defaults, savedAt: this.now() });
      const saved = this.storage
        .keys()
        .filter((name) => name.startsWith(SAVED_DEFAULTS_PREFIX))
        .map((name) => ({ name, savedAt: savedDefaultsEntry(this.storage.get(name))?.savedAt ?? -1 }))
        .sort((a, b) => b.savedAt - a.savedAt);
      await Promise.all(saved.slice(SAVED_DEFAULTS_LIMIT).map(({ name }) => this.storage.update(name, undefined)));
    } catch (error) {
      console.warn('Arc: the model and effort defaults were not saved, so the next window reads them again.', error);
    }
  }
}

// Keeps each draft or recorded session's last MCP status without a freshness timer.
// Revisions reject outdated readings. Toggle and reconnect operations trigger another read.
// An unanswered initial read can retry. A child-start failure suppresses automatic initial retries.
export class McpBook {
  private readonly byAgent = new Map<string, McpServer[]>();
  private readonly revisions = new Map<string, number>();
  private readonly initialReads = new Set<string>();
  private readonly initialReadsInFlight = new Map<string, { revision: number; attached: boolean }>();

  revision(agent: string): number {
    return this.revisions.get(agent) ?? 0;
  }

  change(agent: string): number {
    const revision = this.revision(agent) + 1;
    this.revisions.set(agent, revision);
    return revision;
  }

  needsInitialRead(agent: string): boolean {
    return !this.initialReads.has(agent) && !this.initialReadsInFlight.has(agent);
  }

  beginInitialRead(agent: string, expectedRevision = this.revision(agent), attached = false): number | null {
    if (expectedRevision !== this.revision(agent) || !this.needsInitialRead(agent)) {
      return null;
    }
    const revision = this.change(agent);
    this.initialReadsInFlight.set(agent, { revision, attached });
    return revision;
  }

  finishInitialRead(agent: string, revision: number, answered: boolean): void {
    if (this.initialReadsInFlight.get(agent)?.revision !== revision) {
      return;
    }
    this.initialReadsInFlight.delete(agent);
    if (answered) {
      this.initialReads.add(agent);
    }
  }

  invalidateInitialReads(): void {
    this.initialReadsInFlight.clear();
  }

  // Reject replies for owners the reader left. An attached read can restart on return.
  // Keep a detached read registered until it ends to avoid starting another child.
  leaveInitialReads(kept: string | null): void {
    for (const [owner, read] of this.initialReadsInFlight) {
      if (owner === kept) continue;
      this.change(owner);
      if (read.attached) this.initialReadsInFlight.delete(owner);
    }
  }

  noteSilent(agent: string, revision: number): void {
    this.finishInitialRead(agent, revision, true);
  }

  note(agent: string, servers: McpServer[], revision = this.revision(agent)): boolean {
    if (revision !== this.revision(agent)) {
      return false;
    }
    this.byAgent.set(agent, servers);
    this.initialReads.add(agent);
    if (this.initialReadsInFlight.get(agent)?.revision === revision) {
      this.initialReadsInFlight.delete(agent);
    }
    return true;
  }

  adopt(provisional: string, actual: string): void {
    const servers = this.byAgent.get(provisional);
    const revision = this.revision(provisional);
    this.change(provisional);
    this.byAgent.delete(provisional);
    this.initialReads.delete(provisional);
    this.initialReadsInFlight.delete(provisional);
    if (servers) {
      this.byAgent.set(actual, servers);
    }
    this.revisions.set(actual, revision);
    if (servers) {
      this.initialReads.add(actual);
    }
  }

  forget(owner: string): void {
    this.change(owner);
    this.byAgent.delete(owner);
    this.initialReads.delete(owner);
    this.initialReadsInFlight.delete(owner);
  }

  // Returns null before an accepted reading. An empty list means the agent reported no servers.
  get(agent: string): McpServer[] | null {
    return this.byAgent.get(agent) ?? null;
  }

  // Every reading, keyed by its draft or recorded session owner.
  lists(): Record<string, McpServer[]> {
    const out: Record<string, McpServer[]> = {};
    for (const [agent, servers] of this.byAgent) out[agent] = servers;
    return out;
  }
}

export class McpPendingRefreshes {
  private readonly timer: AgentHostTimer;
  private readonly now: () => number;
  private readonly delayMs: number;
  private readonly deadlineMs: number;
  private readonly active = new Map<
    string,
    {
      retryTimer: unknown | null;
      deadlineTimer: unknown;
      deadline: number;
    }
  >();

  constructor(
    options: {
      timer?: AgentHostTimer;
      now?: () => number;
      delayMs?: number;
      deadlineMs?: number;
    } = {},
  ) {
    this.timer = options.timer ?? AGENT_HOST_TIMER;
    this.now = options.now ?? Date.now;
    this.delayMs = options.delayMs ?? MCP_SETTLE_DELAY_MS;
    this.deadlineMs = options.deadlineMs ?? MCP_SETTLE_WINDOW_MS;
  }

  follow(
    owner: string,
    servers: readonly McpServer[],
    read: () => Promise<McpServer[] | null>,
    publish: (servers: McpServer[]) => void,
  ): void {
    this.cancel(owner);
    if (!servers.some((server) => server.status === 'pending')) {
      return;
    }
    const deadline = this.now() + this.deadlineMs;
    let deadlineTimer: unknown;
    deadlineTimer = this.timer.set(() => {
      if (this.active.get(owner)?.deadlineTimer === deadlineTimer) {
        this.cancel(owner);
      }
    }, this.deadlineMs);
    this.active.set(owner, { retryTimer: null, deadlineTimer, deadline });
    const schedule = () => {
      if (this.now() >= deadline) {
        this.cancel(owner);
        return;
      }
      let retryTimer: unknown;
      retryTimer = this.timer.set(() => {
        const current = this.active.get(owner);
        if (!current || current.retryTimer !== retryTimer) {
          return;
        }
        this.timer.clear(retryTimer);
        current.retryTimer = null;
        void read().then(
          (next) => {
            if (!next || this.active.get(owner) !== current || this.now() >= deadline) {
              if (this.now() >= deadline && this.active.get(owner) === current) {
                this.cancel(owner);
              }
              return;
            }
            publish(next);
            if (next.some((server) => server.status === 'pending')) {
              schedule();
            } else {
              this.cancel(owner);
            }
          },
          () => {
            if (this.active.get(owner) === current) {
              this.cancel(owner);
            }
          },
        );
      }, this.delayMs);
      const current = this.active.get(owner);
      if (current) {
        current.retryTimer = retryTimer;
      }
    };
    schedule();
  }

  cancel(owner: string): void {
    const current = this.active.get(owner);
    if (!current) {
      return;
    }
    this.active.delete(owner);
    if (current.retryTimer !== null) {
      this.timer.clear(current.retryTimer);
    }
    this.timer.clear(current.deadlineTimer);
  }

  dispose(): void {
    for (const owner of [...this.active.keys()]) {
      this.cancel(owner);
    }
  }
}

// Keeps the reader's stored model unless a loaded catalog excludes it.
// A missing catalog preserves the pick until the agent's models are known.
export function pickedModel(picked: string, list: ModelList | null): string {
  if (!picked || !list) {
    return picked;
  }
  return chosenModel(list.models, picked) ? picked : '';
}

// Keeps the picked effort when the loaded catalog offers it.
// With a model, check that model's levels. Without one, check levels across the catalog.
export function pickedEffort(picked: string, list: ModelList | null, model: string): string {
  if (!picked || !list) {
    return picked;
  }
  const choices = model ? effortChoices(list.models, model) : list.models.flatMap((item) => item.efforts);
  return choices.some((e) => e.value === picked) ? picked : '';
}

// What a model change leaves behind for one session.
export interface ModelChange {
  // The level that survives the change. Empty when the new model offers no such level.
  effort: string;
  // Whether to tell the live child that its selected effort changed. Unsupported effort drops trigger that notification.
  tellChild: boolean;
  // The fields the session stores. A field left out keeps the standing it had.
  settings: Partial<SessionSettingSelection>;
}

// Resolves selected and pending settings after a model change.
// An accepted live Claude change clears the pending model. A held pick uses the same settings as a pick for the next launch.
// Codex keeps a pending model until a turn records it.
// An effort drop clears pending effort and requests a live-child notification.
// Surviving effort retains its existing pending state.
// A Claude change records when it was accepted, so an earlier turn's model never answers for it.
export function modelChange(
  agent: AgentName,
  model: string,
  held: string,
  list: ModelList | null,
  live: boolean,
  at: number = Date.now(),
): ModelChange {
  const effort = pickedEffort(held, list, model);
  const settings: Partial<SessionSettingSelection> = {
    selectedModel: model,
    selectedEffort: effort,
    effortModel: effort ? model : '',
    pendingModel: agent === 'codex' || !live ? model || null : null,
    ...(agent === 'claude' ? { modelPickedAt: at } : {}),
  };
  if (!effort) {
    settings.pendingEffort = null;
  }
  return { effort, tellChild: live && effort !== held, settings };
}

// Runs one settings change at a time for each session, so a speed toggle and a model pick cannot interleave.
export type SettingTurns = <T>(session: string, work: () => Promise<T>) => Promise<T>;

export function settingTurns(): SettingTurns {
  const turns = new Map<string, Promise<unknown>>();
  return <T>(session: string, work: () => Promise<T>): Promise<T> => {
    const turn = (turns.get(session) ?? Promise.resolve()).catch(() => {}).then(work);
    turns.set(session, turn);
    void turn
      .catch(() => {})
      .finally(() => {
        if (turns.get(session) === turn) turns.delete(session);
      });
    return turn;
  };
}

// Claude decides whether it accepts the saved full ID. Other picks follow the catalog, and Fast can name its own model.
export function sessionLaunchModel(
  agent: string,
  book: SessionSettingBook,
  session: string,
  list: ModelList | null,
): string {
  const { selectedModel } = sessionSettings(book, session);
  return agent === 'claude' && fullClaudeId(selectedModel) ? selectedModel : pickedModel(selectedModel, list);
}

// Changes the model of a Claude session with Fast on. The process leaves Fast first, so the new model never runs fast.
// A refused model restores Fast when `fast` is true. After any other failure the process may already run the new model,
// so it is retired and the next prompt starts from the saved settings.
export async function changeModelLeavingFast(
  setFast: (on: boolean) => Promise<void>,
  retire: () => Promise<void>,
  fast: boolean,
  setModel: () => Promise<void>,
  setEffort: () => Promise<void>,
): Promise<void> {
  let kept = false;
  try {
    await setFast(false);
    try {
      await setModel();
    } catch (error) {
      if (error instanceof ControlRefused) {
        if (fast) await setFast(true);
        kept = true;
      }
      throw error;
    }
    await setEffort();
  } catch (error) {
    // Retirement waits for a running turn. The failure does not.
    if (!kept) void retire().catch(() => {});
    throw error;
  }
}

export interface SessionFastToggleSteps {
  // The Claude parts of a toggle. `check` answers with a refusal or null. Without them only Codex has a speed.
  claude?: {
    state: (session: string, cwd: string | null) => SpeedState;
    commit: (session: string, fields: Partial<SessionSettingSelection>) => Promise<void>;
    check: (cwd: string | null, model: string) => Promise<string | null>;
  };
  turns: SettingTurns;
  models: Pick<ModelBook, 'get' | 'lists'>;
  read: () => SessionSettingBook;
  commit: (session: string, serviceTier: ServiceTier) => Promise<void>;
  // Reads a speed setting for a session without a running child.
  idleEvidence: (cwd: string | null, model: string) => Promise<ServiceTierEvidence | null>;
  host: Pick<AgentHost, 'find' | 'withActivity' | 'retireSession'>;
  published: () => void;
}

// A typed /fast, or a press on `speed`, on a saved session. `recordedModel` answers for a launch that omits its model.
// The model is resolved inside the settings turn, so a model pick queued ahead of the command decides which speeds apply.
export function sessionFastToggle(steps: SessionFastToggleSteps) {
  const claude = async (
    session: string,
    cwd: string | null,
    target?: 'fast' | 'standard',
  ): Promise<FastToggleResult> => {
    let before: SpeedSelection = {};
    let saved: SpeedSelection | null = null;
    const own = steps.claude;
    if (!own) return { outcome: 'refused', notice: FAST_UNRESOLVED };
    const child = () => steps.host.find('claude', session);
    const started = child();
    // The process found before the save, under whatever session ID it now has.
    const holder = () => (started && !started.state().exited ? started : child());
    const result = await toggleClaudeFast({
      changed: FAST_UNRESOLVED,
      target,
      // After `/clear` the process follows a new session ID, so this ID no longer names the reader's session.
      state: () => {
        const state = started?.state();
        return state && !state.exited && state.sessionId !== session ? null : own.state(session, cwd);
      },
      check: (model) => own.check(cwd, model),
      commit: async (speed) => {
        const { fastMode, fastModel, fastPickedAt } = sessionSettings(steps.read(), session);
        before = { fastMode, fastModel, fastPickedAt };
        await own.commit(session, speed);
        saved = speed;
      },
      apply: async (on) => {
        const live = holder();
        if (!live) return null;
        let refusal: string | null = null;
        try {
          await steps.host.withActivity(live.key, (active) => active.setFastMode(on), { waitForRetirement: false });
        } catch (error) {
          // A process that refuses Fast keeps its earlier speed, so the earlier selection returns and the process stays.
          // A refused Off retires it, because Fast can bill.
          if (!on || !(error instanceof ControlRefused)) throw error;
          await own.commit(session, before);
          saved = before;
          refusal = `Speed not changed. Claude refused to turn Fast on: ${error.message}`;
        } finally {
          // A `/clear` during a save or the request moves the process to another session. Its saved speed follows, with
          // the other settings when that session has none yet. The process can move again during that save. A failed
          // request saves the speed too, because the next process of that session reads it.
          let stored = session;
          for (let now = live.state().sessionId; now && now !== stored; now = live.state().sessionId) {
            const book = steps.read();
            await own.commit(now, { ...(book[now] ? {} : sessionSettings(book, session)), ...saved });
            stored = now;
          }
        }
        return refusal;
      },
      // Retirement waits for a running turn. The command does not. A later prompt waits for the replacement process.
      retire: async () => {
        const live = holder();
        if (live) void steps.host.retireSession(live.key).catch(() => {});
      },
    });
    // A refused Fast also publishes, because the panel can have read the speed while the request ran.
    if (saved) steps.published();
    return result;
  };
  return (
    session: string,
    cwd: string | null,
    recordedModel: () => string,
    agent: AgentName = 'codex',
    speed?: SpeedChoice,
  ): Promise<FastToggleResult> =>
    steps.turns(session, async () => {
      if (agent === 'claude') return await claude(session, cwd, speed && (speed === 'standard' ? 'standard' : 'fast'));
      const model = sessionLaunchModel('codex', steps.read(), session, steps.models.get('codex')) || recordedModel();
      const child = () => steps.host.find('codex', session);
      const result = await toggleFastSelection({
        session,
        target: speed && CODEX_SPEEDS[speed],
        read: steps.read,
        commit: (serviceTier) => steps.commit(session, serviceTier),
        evidence: async () => {
          const live = child();
          const applied = live
            ? await steps.host.withActivity(live.key, (active) => active.nextServiceTier(), {
                waitForRetirement: false,
              })
            : null;
          return applied ?? (await steps.idleEvidence(cwd, model));
        },
        stage: async (tier) => {
          const live = child();
          if (live) {
            const adopt = await steps.host.withActivity(live.key, (active) => active.stageServiceTier(tier), {
              waitForRetirement: false,
            });
            if (adopt) return adopt;
          }
          // A child retiring or exiting answers null without checking the speed. The next launch reads this catalog.
          // The prompt box and its command list offer speeds from this same catalog.
          const refusal = fastTierRefusal(steps.models.lists().codex ?? [], model, tier);
          if (refusal) throw new Error(refusal);
          return null;
        },
        retire: async () => {
          const live = child();
          if (live) void steps.host.retireSession(live.key).catch(() => {});
        },
      });
      if (result.outcome === 'changed') steps.published();
      return result;
    });
}

// Routes the child events that Remote Control reads: a dropped or restored connection, and a prompt from another client.
export function routeRemoteControlEvent(
  panel: {
    noteRemoteControlReconnecting(session: string, reconnecting: boolean): void;
    noteRemoteControlOff(session: string): void;
    onReaderDirected: ((session: string) => void) | null;
  },
  child: Pick<AgentSession, 'agent' | 'state' | 'remoteControlHeld'> | null,
  event: WireEvent,
): void {
  const session = child?.state().sessionId;
  if (!child || !session) return;
  // No toggle reports the end of a Codex connection that moved to another session, so the event removes its item.
  if (event.kind === 'remoteControl' && event.state === 'off' && child.agent === 'codex')
    panel.noteRemoteControlOff(session);
  else if (event.kind === 'remoteControl') panel.noteRemoteControlReconnecting(session, event.reconnecting === true);
  // The reader wrote this prompt on the phone.
  if (event.kind === 'foreignPrompt' && child.remoteControlHeld()) panel.onReaderDirected?.(session);
}

// How long a closing window waits for the give-back of the Codex background service.
const CLOSING_SERVICE_WAIT_MS = 2_000;

// Owns children started by this window. Other windows read their work from disk.
export class AgentHost {
  private recovery?: QuestionRecovery;
  private readonly recoveryAsks = new Map<string, Ask>();
  private readonly completedLiveQuestions = new Set<string>();
  // Questions that the reader answered or dismissed live in this window.
  private readonly pressedQuestions = new Set<string>();
  // Presses that saved an attempt, which only a failed send takes back.
  private readonly attemptedQuestions = new Set<string>();
  // Presses that already reported a failed save.
  private readonly warnedQuestions = new Set<string>();
  // Outcomes that wait until this window owns the saved questions.
  private readonly unsavedOutcomes = new Map<string, QuestionDisposition>();
  // Saved questions that the agent closed and whose outcome is not known yet, by ask key.
  private readonly settlingQuestions = new Map<string, { identity: string; session: AgentSession }>();

  setRecovery(recovery: QuestionRecovery): void {
    this.recovery?.release();
    this.completedLiveQuestions.clear();
    this.pressedQuestions.clear();
    this.attemptedQuestions.clear();
    this.warnedQuestions.clear();
    this.unsavedOutcomes.clear();
    this.settlingQuestions.clear();
    this.recovery = recovery;
  }
  private recordOutcome(identity: string, outcome: Extract<WireEvent, { kind: 'askResolved' }>['outcome']): void {
    if (!outcome) return;
    if (outcome === 'failed') {
      // The send definitely failed, so the question comes back.
      this.pressedQuestions.delete(identity);
      this.completedLiveQuestions.delete(identity);
      if (!this.attemptedQuestions.delete(identity)) return;
    } else if (!this.recovery!.owns(true)) {
      this.unsavedOutcomes.set(identity, outcome);
      return;
    }
    try {
      this.recovery!.settle(identity, outcome === 'failed' ? 'unresolved' : outcome);
    } catch {
      if (!this.warnedQuestions.delete(identity)) this.options.onRecoveryFailure?.();
    }
  }
  private saveOutcomes(): void {
    for (const [identity, disposition] of this.unsavedOutcomes) {
      this.unsavedOutcomes.delete(identity);
      try {
        this.recovery!.settle(identity, disposition);
      } catch {
        this.options.onRecoveryFailure?.();
      }
    }
  }
  // A process that ended can no longer report an outcome, so its saved question shows again.
  private forgetSettling(session: AgentSession): void {
    for (const [askKey, entry] of this.settlingQuestions)
      if (entry.session === session) this.settlingQuestions.delete(askKey);
  }

  private readonly sessions = new Map<string, AgentSession>();
  // Children closed after refusing their session plugins at opening. Their events and state no longer reach the reader.
  private readonly replacedOpenings = new WeakSet<AgentSession>();
  // The child that took each replaced child's key. Work that waited on the opening runs on it.
  private readonly openingReplacements = new WeakMap<AgentSession, AgentSession>();
  private readonly backgroundReads = new Map<string, ClaudeBackgroundWork>();

  retainBackgroundWork(
    agent: AgentName,
    sessionId: string,
    commands: readonly BackgroundCommand[],
    children: readonly string[],
  ): void {
    if (agent !== 'claude' || (!commands.length && !children.length)) return;
    const identity = this.sessionIdentity(agent, sessionId);
    let held = this.backgroundReads.get(identity);
    if (!held) {
      held = this.find(agent, sessionId)?.backgroundWork(sessionId) ?? new ClaudeBackgroundWork();
      this.backgroundReads.set(identity, held);
    }
    held.retain(commands, children);
  }
  // Opening promises shared by callers for the same host key.
  private readonly starting = new Map<string, Promise<AgentSession>>();
  private readonly startingSessions = new Map<string, Promise<AgentSession>>();
  private readonly spawner: Spawner;
  private readonly codexService: CodexService;
  private readonly timer: AgentHostTimer;
  private readonly retirementTimers = new Map<string, unknown>();
  private readonly retiringKeys = new Map<string, Promise<void>>();
  private readonly retiringSessions = new Map<string, Promise<void>>();
  private archived = new Set<string>();
  private readonly pendingArchiveRetirement = new Set<string>();
  private housekeepingGeneration = 0;
  private readonly housekeepingGenerations = new Map<AgentSession, number>();
  private readonly settledGenerations = new Map<AgentSession, number>();
  private readonly activityLeases = new Map<AgentSession, number>();
  private readonly exclusiveActivityWaiters = new Map<AgentSession, { promise: Promise<void>; resolve: () => void }>();
  // A requested operation reserves its key before the opening exchange. An archived
  // session can otherwise retire between `session` settling and `withActivity`
  // acquiring its lease.
  private readonly openingReservations = new Map<string, number>();
  private readonly targetedRetirements = new Map<
    string,
    { promise: Promise<void>; resolve: () => void; cancelable: boolean }
  >();
  // Rename-only children, by session identity. An opening of the same session waits for its
  // child to exit, so two writers never share a transcript. Host disposal ends them.
  private readonly renamingSessions = new Map<string, Promise<void>>();
  private readonly renameChildren = new Set<AgentSession>();
  // Every child that this host spawned and that has not exited, including retiring children and failed openings.
  private readonly runningChildren = new Set<ChildLike>();
  private idleDurationMs: number;
  private disposed = false;

  constructor(private readonly options: HostOptions) {
    this.recovery = options.recovery;
    const spawner = options.spawner ?? spawnCli;
    // Its processes are no agent children, so the signals of a closing window do not end a give-back.
    this.codexService = new CodexService(spawner, { platform: options.platform, files: options.serviceFiles });
    this.spawner = (...launch) => {
      const child = spawner(...launch);
      this.runningChildren.add(child);
      const ended = () => this.runningChildren.delete(child);
      child.on('exit', ended);
      child.on('close', ended);
      return child;
    };
    this.timer = options.timer ?? AGENT_HOST_TIMER;
    this.idleDurationMs = options.idleDurationMs;
  }

  // Returns or starts the child under `key`. A resume id reconnects the session from its saved record after a window reload.
  async session(
    key: string,
    source: AgentPlanSource,
    onStarted?: (child: AgentSession) => void,
  ): Promise<AgentSession> {
    this.assertActive();
    const requestedRetirement = this.targetedRetirements.get(key);
    if (requestedRetirement) {
      await requestedRetirement.promise;
      this.assertActive();
    }
    const opening = this.starting.get(key);
    if (opening) {
      const session = await opening;
      this.assertActive();
      return session;
    }

    const running = this.sessions.get(key);
    if (running && !running.state().exited) {
      return running;
    }
    if (running) {
      this.sessions.delete(key);
    }

    const plan = typeof source === 'function' ? source() : source;
    const identity = plan.sessionId ? this.sessionIdentity(plan.agent, plan.sessionId) : null;
    const sessionOpening = identity ? this.startingSessions.get(identity) : null;
    if (sessionOpening) {
      const session = await sessionOpening;
      this.assertActive();
      return session;
    }

    const started = this.startSession(key, plan, identity, typeof source === 'function' ? source : null, onStarted);
    this.starting.set(key, started);
    if (identity) {
      this.startingSessions.set(identity, started);
    }
    try {
      return await started;
    } finally {
      if (this.starting.get(key) === started) {
        this.starting.delete(key);
      }
      if (identity && this.startingSessions.get(identity) === started) {
        this.startingSessions.delete(identity);
      }
    }
  }

  private async startSession(
    key: string,
    initialPlan: AgentPlan,
    identity: string | null,
    refreshPlan: (() => AgentPlan) | null,
    onStarted?: (child: AgentSession) => void,
  ): Promise<AgentSession> {
    const shutdowns = new Set<Promise<void>>();
    const keyShutdown = this.retiringKeys.get(key);
    const sessionShutdown = identity ? this.retiringSessions.get(identity) : null;
    if (keyShutdown) {
      shutdowns.add(keyShutdown);
    }
    if (sessionShutdown) {
      shutdowns.add(sessionShutdown);
    }
    const renaming = identity ? this.renamingSessions.get(identity) : null;
    if (renaming) {
      shutdowns.add(renaming);
    }
    if (shutdowns.size) {
      await Promise.all(shutdowns);
    }
    this.assertActive();
    const plan = prepareAgentPlan(refreshPlan ? refreshPlan() : initialPlan);
    const refreshedIdentity = plan.sessionId ? this.sessionIdentity(plan.agent, plan.sessionId) : null;
    if (plan.agent !== initialPlan.agent || refreshedIdentity !== identity) {
      throw new Error('the agent session changed while its previous process closed');
    }

    const running = this.sessions.get(key);
    if (running && !running.state().exited) {
      return running;
    }
    if (running) {
      this.sessions.delete(key);
    }
    if (plan.sessionId) {
      const adopted = this.find(plan.agent, plan.sessionId);
      if (adopted) {
        return adopted;
      }
    }

    const retainedBackground = identity
      ? (this.backgroundReads.get(identity) ?? new ClaudeBackgroundWork())
      : undefined;
    if (identity && retainedBackground) this.backgroundReads.set(identity, retainedBackground);
    const open = (childPlan: AgentPlan): AgentSession => {
      const session = new AgentSession(
        key,
        childPlan,
        this.spawner,
        (event, turnId, dispatchTurnId) => {
          if (this.replacedOpenings.has(session)) return;
          // A released Remote Control hold starts a new idle window. Later events see the child's settled state.
          if (event.kind === 'remoteControl' && event.state === 'off') {
            queueMicrotask(() => this.applyRetirementEligibility(key, session));
            this.returnCodexService();
          }
          const state = this.sessions.get(key)?.state();
          if (this.recovery && state?.sessionId) {
            const askKey = `${key}:${event.kind === 'ask' ? event.ask.id : event.kind === 'askResolved' ? event.id : ''}`;
            if (event.kind === 'ask') {
              this.recoveryAsks.set(askKey, event.ask);
              if (
                event.ask.kind === 'question' &&
                !this.recovery.capture(
                  state.agent,
                  state.sessionId,
                  state.cwd,
                  event.ask,
                  this.options.recoverySource?.(state.agent, state.sessionId) ?? null,
                )
              )
                this.options.onRecoveryFailure?.();
            }
            if (event.kind === 'askResolved' && event.settling) {
              const ask = this.recoveryAsks.get(askKey);
              if (ask?.kind === 'question')
                this.settlingQuestions.set(askKey, {
                  identity: questionIdentity(state.agent, state.sessionId, state.cwd, ask),
                  session,
                });
            } else if (event.kind === 'askResolved') {
              const ask = this.recoveryAsks.get(askKey);
              const settled = this.settlingQuestions.delete(askKey);
              if (ask?.kind === 'question') {
                // A question that closed without a known answer comes back as a recovery card.
                if (event.outcome && event.outcome !== 'failed' && !(settled && event.outcome === 'unknown'))
                  this.completedLiveQuestions.add(questionIdentity(state.agent, state.sessionId, state.cwd, ask));
                this.recordOutcome(questionIdentity(state.agent, state.sessionId, state.cwd, ask), event.outcome);
              }
              this.recoveryAsks.delete(askKey);
            }
          }
          this.options.onEvent({
            key,
            event,
            ...(['rateLimit', 'ready', 'commands'].includes(event.kind) ? { usageSource: session.usageSource } : {}),
            ...(turnId === undefined ? {} : { turnId }),
            ...(dispatchTurnId === undefined ? {} : { dispatchTurnId }),
          });
        },
        (backgroundReleased) => {
          const state = session.state();
          if (this.settlingQuestions.size && state.exited) this.forgetSettling(session);
          if (this.replacedOpenings.has(session)) return;
          const hosted = this.sessions.get(key) === session;
          if (backgroundReleased) this.applyRetirementEligibility(key, session);
          else this.applyTargetedRetirementEligibility(key, session, state);
          // Retirement reports the exit while disposing a live child.
          if (hosted && !state.exited && this.sessions.get(key) !== session) return;
          const { exited, sessionId } = session.state();
          if (exited) this.returnCodexService();
          if (sessionId && session.firstTurn() === 'had') this.unsavedSessions.delete(sessionId);
          else if (exited && sessionId && session.firstTurn() === 'pending') this.unsavedSessions.add(sessionId);
          this.options.onStateChange(this.sessions.get(key)?.state() ?? session.state());
        },
        this.options.openingDeadlineMs,
        this.options.exitGraceMs,
        this.options.now,
        retainedBackground,
        (event) => this.options.onNativeObservation?.(key, event),
        this.options.readClaudeAccount ?? readClaudeAccountKey,
        this.timer,
      );
      onStarted?.(session);
      return session;
    };
    let opened = open(plan);
    const start = async (session: AgentSession, keepComponentRefusal = false) => {
      this.sessions.set(key, session);
      try {
        await session.start(keepComponentRefusal);
      } catch (error) {
        if (this.sessions.get(key) === session) this.sessions.delete(key);
        throw error;
      }
    };
    await start(opened, Boolean(plan.withoutSessionComponents));
    // A child that refused its session plugins while opening closes, and a child without them takes its key.
    // The first child's record of the refusal stays in the diagnostics log.
    if (opened.componentsRefused() && plan.withoutSessionComponents) {
      const refused = opened;
      this.replacedOpenings.add(refused);
      // The replacement starts only after the refused child exits, so two children never write one session.
      const exited = await this.closeWithin(refused, (this.options.exitGraceMs ?? EXIT_GRACE_MS) + REPLACED_EXIT_MS);
      if (this.disposed) {
        // Host disposal below closes the key.
      } else if (this.sessions.get(key) !== refused) {
        refused.failKeptOpening(
          "the session closed before it could open without Arc's skill and file snapshots.",
          false,
        );
      } else if (!exited) {
        this.replacedOpenings.delete(refused);
        refused.failKeptOpening(
          "Claude Code did not close in time to open the session without Arc's skill and file snapshots.",
          true,
        );
      } else {
        opened = open(plan.withoutSessionComponents());
        this.moveActivity(refused, opened);
        await start(opened);
      }
    }
    if (this.disposed) {
      if (this.sessions.get(key) === opened) {
        this.sessions.delete(key);
      }
      await opened.dispose();
      this.assertActive();
    }
    if (!opened.state().exited) {
      this.settleOpening(key, opened);
    }
    return opened;
  }

  // Resolves when the child exits, or with false once the deadline passes first.
  private closeWithin(session: AgentSession, deadlineMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const deadline = this.timer.set(() => resolve(false), deadlineMs);
      void session.dispose().then(() => {
        this.timer.clear(deadline);
        resolve(true);
      });
    });
  }

  // Moves the leases and exclusive waiter held on a replaced opening to the child that replaced it.
  private moveActivity(replaced: AgentSession, replacement: AgentSession): void {
    this.openingReplacements.set(replaced, replacement);
    const leases = this.activityLeases.get(replaced);
    if (leases !== undefined) {
      this.activityLeases.delete(replaced);
      this.activityLeases.set(replacement, leases);
    }
    const waiter = this.exclusiveActivityWaiters.get(replaced);
    if (waiter) {
      this.exclusiveActivityWaiters.delete(replaced);
      this.exclusiveActivityWaiters.set(replacement, waiter);
    }
  }

  // A running child, or a refused opening that a child without its plugins is about to replace.
  private leasable(key: string, session: AgentSession): boolean {
    return !session.state().exited || (this.starting.has(key) && this.replacedOpenings.has(session));
  }

  // The child that holds a lease taken on `session` before its opening settled.
  private leased(session: AgentSession): AgentSession {
    return this.openingReplacements.get(session) ?? session;
  }

  get(key: string): AgentSession | null {
    return this.sessions.get(key) ?? null;
  }

  // A fork starts under a temporary host key because its session id is the answer to
  // opening it. Later sends know that id, so find the child by what the agent adopted rather
  // than starting another writer for the same session.
  find(agent: AgentName, sessionId: string): AgentSession | null {
    for (const session of this.sessions.values()) {
      const state = session.state();
      if (session.agent === agent && !state.exited && state.sessionId === sessionId) {
        return session;
      }
    }
    return null;
  }

  // The live session whose process environment holds this token.
  findByToken(token: string): AgentSession | null {
    for (const session of this.sessions.values()) if (session.token === token) return session;
    return null;
  }

  // Renames through the running child or a rename-only child.
  // Wait for opening, retirement, and earlier renames of the session before starting another writer.
  async renameSession(
    agent: AgentName,
    sessionId: string,
    title: string,
    idlePlan: () => AgentPlan,
    current: () => boolean = () => true,
  ): Promise<void> {
    const identity = this.sessionIdentity(agent, sessionId);
    for (;;) {
      this.assertActive();
      const pending: Promise<unknown>[] = [];
      for (const wait of [
        this.startingSessions.get(identity),
        this.renamingSessions.get(identity),
        this.retiringSessions.get(identity),
      ]) {
        if (wait) {
          pending.push(wait);
        }
      }
      if (!pending.length) {
        break;
      }
      await Promise.allSettled(pending);
    }
    if (!current()) throw new InitialNameCancelled();
    const live = this.find(agent, sessionId);
    if (live) {
      await this.whileRenaming(identity, async () => {
        const renamed = await this.withActivity(live.key, async (child) => {
          if (!current()) throw new InitialNameCancelled();
          await child.rename(sessionId, title);
          return true;
        });
        if (renamed === null) {
          throw new Error('The agent stopped before it renamed the session.');
        }
      });
      return;
    }
    const child = new AgentSession(
      `rename:${identity}`,
      idlePlan(),
      this.spawner,
      () => undefined,
      () => undefined,
      this.options.openingDeadlineMs,
      this.options.exitGraceMs,
      this.options.now,
    );
    this.renameChildren.add(child);
    await this.whileRenaming(identity, async () => {
      try {
        await child.startOrThrow();
      } finally {
        await child.dispose();
        this.renameChildren.delete(child);
      }
    });
  }

  // Reserves the rename slot until the operation settles. Another rename waits instead of competing for the same transcript end.
  private async whileRenaming(identity: string, work: () => Promise<void>): Promise<void> {
    const renaming = work();
    const settled = renaming.then(
      () => undefined,
      () => undefined,
    );
    this.renamingSessions.set(identity, settled);
    try {
      await renaming;
    } finally {
      if (this.renamingSessions.get(identity) === settled) {
        this.renamingSessions.delete(identity);
      }
    }
  }

  // Holds a child for one process operation. A lease cancels retirement before the caller
  // can await. Its release starts a new full idle window when the child remains eligible.
  // A settings turn skips a pending retirement so it can release settings the child is waiting for.
  async withActivity<T>(
    key: string,
    work: (session: AgentSession) => Promise<T>,
    { waitForRetirement = true }: { waitForRetirement?: boolean } = {},
  ): Promise<T | null> {
    const targeted = this.targetedRetirements.get(key);
    if (targeted) {
      if (waitForRetirement) await targeted.promise;
      return null;
    }
    const opening = this.starting.get(key);
    let session = this.sessions.get(key) ?? null;
    if (!session || !this.leasable(key, session)) {
      return null;
    }
    this.cancelRetirement(key);
    this.activityLeases.set(session, (this.activityLeases.get(session) ?? 0) + 1);
    try {
      if (opening) {
        await Promise.allSettled([opening]);
        session = this.leased(session);
      }
      if (session.state().exited) {
        return null;
      }
      return await work(session);
    } finally {
      this.releaseActivity(key, session);
    }
  }

  // Holds every named child before one operation can wait on another. Permission changes
  // use this path so an idle target later in the sequence cannot retire during an earlier
  // child's control response.
  async withActivities<T>(
    keys: readonly string[],
    work: (sessions: ReadonlyMap<string, AgentSession>) => Promise<T>,
  ): Promise<T | null> {
    const targeted = new Set(
      keys.map((key) => this.targetedRetirements.get(key)?.promise).filter((wait) => wait !== undefined),
    );
    if (targeted.size) {
      await Promise.all(targeted);
      return null;
    }
    const openings = new Set<Promise<AgentSession>>();
    const held = new Map<string, AgentSession>();
    for (const key of keys) {
      const session = this.sessions.get(key) ?? null;
      if (!session || !this.leasable(key, session)) {
        for (const [heldKey, heldSession] of held) {
          this.releaseActivity(heldKey, heldSession);
        }
        return null;
      }
      if (held.has(key)) {
        continue;
      }
      this.cancelRetirement(key);
      this.activityLeases.set(session, (this.activityLeases.get(session) ?? 0) + 1);
      held.set(key, session);
      const opening = this.starting.get(key);
      if (opening) {
        openings.add(opening);
      }
    }
    try {
      if (openings.size) {
        await Promise.allSettled(openings);
        for (const [key, session] of held) held.set(key, this.leased(session));
      }
      if ([...held.values()].some((session) => session.state().exited)) {
        return null;
      }
      return await work(held);
    } finally {
      for (const [heldKey, heldSession] of held) {
        this.releaseActivity(heldKey, heldSession);
      }
    }
  }

  // Reserves every current child before publishing the barriers that exclude later work.
  // Earlier leases finish before the transition work starts. The old children close only
  // after that work succeeds, so a failed transition leaves queued work on the old child.
  async withRetiringActivities<T>(
    keys: readonly string[],
    work: (sessions: ReadonlyMap<string, AgentSession>) => Promise<T>,
  ): Promise<T | null> {
    const openings = new Set<Promise<AgentSession>>();
    const held = new Map<string, AgentSession>();
    for (const key of keys) {
      if (held.has(key)) {
        continue;
      }
      if (this.targetedRetirements.has(key)) {
        for (const [heldKey, heldSession] of held) {
          this.releaseActivity(heldKey, heldSession);
        }
        return null;
      }
      const session = this.sessions.get(key) ?? null;
      if (!session || !this.leasable(key, session)) {
        for (const [heldKey, heldSession] of held) {
          this.releaseActivity(heldKey, heldSession);
        }
        return null;
      }
      this.cancelRetirement(key);
      this.activityLeases.set(session, (this.activityLeases.get(session) ?? 0) + 1);
      held.set(key, session);
      const opening = this.starting.get(key);
      if (opening) {
        openings.add(opening);
      }
    }
    const retirements = [...held.keys()].map((key) => ({ key, retirement: this.requestRetirement(key, false) }));
    let accepted = false;
    try {
      await Promise.allSettled(openings);
      for (const [key, session] of held) held.set(key, this.leased(session));
      const priorActivities = [...held.values()].map((session) => this.waitForExclusiveActivity(session));
      await Promise.allSettled(priorActivities);
      if ([...held].some(([key, session]) => this.sessions.get(key) !== session || session.state().exited)) {
        return null;
      }
      const result = await work(held);
      accepted = true;
      return result;
    } finally {
      if (!accepted) {
        for (const { key, retirement } of retirements) {
          this.cancelTargetedRetirement(key, retirement);
        }
      }
      for (const [heldKey, heldSession] of held) {
        this.releaseActivity(heldKey, heldSession);
      }
      if (accepted) {
        await Promise.all(retirements.map(({ retirement }) => retirement.promise));
      }
    }
  }

  // Keeps every live target available until each requested change and the final status read
  // have settled. A target later in the sequence cannot retire while an earlier one answers.
  async changeMcp(
    keys: readonly string[],
    changes: readonly McpChange[],
  ): Promise<{ failures: string[]; servers: McpServer[] | null } | null> {
    if (!keys.length) {
      return { failures: [], servers: null };
    }
    return await this.withActivities(keys, async (sessions) => {
      const failures: string[] = [];
      for (const key of keys) {
        const session = sessions.get(key);
        if (!session) {
          continue;
        }
        for (const change of changes) {
          try {
            if (change.enabled === null) {
              await session.mcpReconnect(change.serverName);
            } else {
              await session.mcpToggle(change.serverName, change.enabled);
            }
          } catch (error) {
            failures.push(`${change.serverName} (${(error as Error).message})`);
          }
        }
      }
      let servers: McpServer[] | null = null;
      try {
        // A settling read started before the changes cannot answer for them.
        servers = await this.settledMcpStatus(sessions.get(keys[0])!, undefined, true);
      } catch {
        /* Keep the last complete reading. */
      }
      return { failures, servers };
    });
  }

  // Reads `session`'s MCP status on the host timer, asking a newly started Claude child again while
  // its list is empty. The read also stops when the host closes, when the child is targeted for
  // retirement, or when an operation that retires the child waits for its exclusive activity.
  settledMcpStatus(
    session: AgentSession,
    current: () => boolean = () => true,
    fresh = false,
  ): Promise<McpServer[] | null> {
    return session.settledMcpStatus(
      this.timer,
      () =>
        !this.disposed &&
        !this.exclusiveActivityWaiters.has(session) &&
        ![...this.targetedRetirements.keys()].some((key) => this.sessions.get(key) === session) &&
        current(),
      fresh,
    );
  }

  // Opens or reuses a session and holds it through the operation that asked for it. The
  // reservation exists before the handshake, so opening an archived session cannot
  // retire it in the gap before the ordinary activity lease begins.
  async withSessionActivity<T>(
    key: string,
    plan: AgentPlanSource,
    work: (session: AgentSession) => Promise<T>,
    onStarted?: (child: AgentSession) => void,
  ): Promise<T> {
    const requestedRetirement = this.targetedRetirements.get(key);
    if (requestedRetirement) {
      await requestedRetirement.promise;
      this.assertActive();
    }
    this.reserveOpening(key);
    let session: AgentSession | null = null;
    try {
      session = await this.session(key, plan, onStarted);
      const retirement = this.targetedRetirements.get(key);
      if (retirement) {
        this.releaseOpening(key, session);
        session = null;
        await retirement.promise;
        this.assertActive();
        return await this.withSessionActivity(key, plan, work, onStarted);
      }
      const result = await this.withActivity(session.key, work);
      if (result === null) {
        throw new Error(this.closedReason(session));
      }
      return result;
    } finally {
      this.releaseOpening(key, session);
    }
  }

  // Why a child closed before the operation that opened it. Claude's own stderr says when its
  // background host holds the session now. A transcript that records background mode only
  // adds the recovery as a condition, because that record outlives `claude stop`.
  private closedReason(session: AgentSession): string {
    const state = session.state();
    const detail = session.closedDetail();
    const name = session.agent === 'claude' ? 'Claude Code' : 'Codex';
    // A child that did not exit with a code of its own keeps the error Arc recorded, such as
    // an opening that missed its deadline.
    const cause =
      detail === null && state.lastError
        ? sentence(state.lastError)
        : `${name} closed the session before Arc could reach it.${detail ? ` ${detail}` : ''}`;
    if (session.agent !== 'claude' || !state.exited || !state.sessionId) return cause;
    if (detail && CLAUDE_BACKGROUND_HELD.test(detail)) return claudeBackgroundRefusal(state.sessionId);
    return claudeBackgroundTranscript(this.options.recoverySource?.('claude', state.sessionId) ?? null)
      ? `${sentence(cause)} ${claudeBackgroundHint(state.sessionId)}`
      : cause;
  }

  // Marks the housekeeping batch for the latest turn before either control read starts.
  beginHousekeeping(key: string): AgentHousekeeping | null {
    this.cancelRetirement(key);
    const session = this.sessions.get(key);
    if (!session) {
      return null;
    }
    const generation = ++this.housekeepingGeneration;
    this.housekeepingGenerations.set(session, generation);
    this.settledGenerations.delete(session);
    return { key, session, generation };
  }

  // Turn-end usage and MCP reads call this after both have settled. Only the latest batch
  // for the same live child can start retirement.
  settled(housekeeping: AgentHousekeeping | null): void {
    if (!housekeeping) {
      return;
    }
    const { key, session, generation } = housekeeping;
    if (this.sessions.get(key) !== session || this.housekeepingGenerations.get(session) !== generation) {
      return;
    }
    this.settledGenerations.set(session, generation);
    this.applyRetirementEligibility(key, session);
  }

  // The panel sends the complete archive set. Archive closes an eligible child now and
  // records busy or waiting children for the next settled turn.
  setArchived(sessionIds: Iterable<string>): void {
    const previous = this.archived;
    this.archived = new Set(sessionIds);
    for (const [key, session] of [...this.sessions]) {
      const state = session.state();
      const sessionId = state.sessionId;
      const wasArchived = sessionId !== null && previous.has(sessionId);
      if (this.isArchived(state)) {
        this.cancelRetirement(key);
        if (this.canRetire(key, session, state)) {
          void this.retire(key, session);
        } else this.pendingArchiveRetirement.add(key);
      } else if (wasArchived || this.pendingArchiveRetirement.has(key)) {
        this.pendingArchiveRetirement.delete(key);
        this.cancelRetirement(key);
      }
    }
  }

  // A duration change starts a new full idle window for every eligible child.
  setIdleDuration(durationMs: number): void {
    this.idleDurationMs = durationMs;
    for (const key of [...this.retirementTimers.keys()]) this.cancelRetirement(key);
    for (const [key, session] of [...this.sessions]) {
      const state = session.state();
      if (!this.canRetire(key, session, state)) {
        continue;
      }
      if (this.isArchived(state)) {
        void this.retire(key, session);
      } else {
        this.scheduleRetirement(key, session);
      }
    }
  }

  states(): SessionState[] {
    return [...this.sessions.values()].map((s) => s.state());
  }

  // Release an unused child only when it can close immediately, and return whether it closes. Other work keeps its process.
  retireUnusedSession(session: AgentSession): boolean {
    const { key } = session;
    if (
      this.sessions.get(key) !== session ||
      this.starting.has(key) ||
      this.activityLeases.has(session) ||
      this.openingReservations.has(key) ||
      session.state().backgroundPending ||
      session.remoteControlHeld() ||
      !session.readyForFirstInput()
    )
      return false;
    void this.retire(key, session);
    return true;
  }

  async retireSession(key: string): Promise<void> {
    const requested = this.targetedRetirements.get(key);
    if (requested) {
      return await requested.promise;
    }
    const retirement = this.requestRetirement(key, true);
    this.cancelRetirement(key);
    const opening = this.starting.get(key);
    if (opening) {
      await Promise.allSettled([opening]);
    }
    if (this.targetedRetirements.get(key) !== retirement) {
      return await retirement.promise;
    }
    const session = this.sessions.get(key);
    if (session) {
      this.applyRetirementEligibility(key, session);
    } else {
      this.targetedRetirements.delete(key);
      retirement.resolve();
    }
    await retirement.promise;
  }

  cancelSessionRetirement(key: string): void {
    const requested = this.targetedRetirements.get(key);
    if (!requested) {
      return;
    }
    if (!requested.cancelable) {
      return;
    }
    this.targetedRetirements.delete(key);
    requested.resolve();
  }

  // Lists all asks waiting on the reader across this window's sessions.
  // `held` receives the sessions of the saved questions that this window hides until it owns them.
  waiting(
    sourceFor = this.options.recoverySource,
    held?: Set<string>,
  ): {
    key: string;
    session: string | null;
    ask: Ask;
    recovered?: RecoveredQuestion;
  }[] {
    const out: { key: string; session: string | null; ask: Ask; recovered?: RecoveredQuestion }[] = [];
    const live = new Set<string>();
    let entries = this.recovery?.entries() ?? [];
    // Saved questions show only in the window that owns them.
    const owned = (entries.length > 0 || this.unsavedOutcomes.size > 0) && this.recovery!.owns();
    if (owned) {
      this.saveOutcomes();
      entries = this.recovery!.entries();
    }
    for (const session of this.sessions.values()) {
      const state = session.state();
      for (const ask of state.asks) {
        if (ask.kind === 'question' && state.sessionId)
          live.add(questionIdentity(state.agent, state.sessionId, state.cwd, ask));
        out.push({ key: session.key, session: state.sessionId, ask });
      }
    }
    const settling = new Set([...this.settlingQuestions.values()].map((entry) => entry.identity));
    for (const entry of entries) {
      if (live.has(entry.identity) || settling.has(entry.identity)) continue;
      if (
        this.completedLiveQuestions.has(entry.identity) &&
        (entry.activation === this.recovery?.options.activation || this.pressedQuestions.has(entry.identity))
      )
        continue;
      if (!owned) {
        held?.add(entry.session);
        continue;
      }
      const waiting = out.some((open) => !open.recovered && open.session === entry.session);
      const secret = entry.ask.questions.some((q) => q.secret);
      const sourceUnavailable = Boolean(
        sourceFor && (!entry.source || sourceFor(entry.agent, entry.session) !== entry.source),
      );
      const blocked = sourceUnavailable || entry.disposition === 'unknown' || waiting || secret;
      const detail = sourceUnavailable
        ? 'The saved session cannot be identified yet. You can read this question or dismiss it.'
        : entry.disposition === 'unknown'
          ? 'The agent did not confirm this answer.'
          : waiting
            ? 'Answer the current agent request first, or dismiss this saved question.'
            : secret
              ? 'Ask the agent for a fresh question in the Prompt box. Enter the secret only in that new question.'
              : '';
      out.push({
        key: entry.ask.id,
        session: entry.session,
        recovered: entry,
        ask: { ...entry.ask, recovery: { blocked, detail, stopped: true } },
      });
    }
    return out;
  }

  answer(key: string, id: string, answer: AskAnswer, recovered = false): boolean {
    const session = this.get(key);
    const state = session?.state();
    const ask = state?.asks.find((q) => q.id === id);
    if (!session || !state || !ask) return false;
    if (this.recovery && state.sessionId && ask.kind === 'question') {
      const identity = questionIdentity(state.agent, state.sessionId, state.cwd, ask);
      const saved = this.recovery.entries().find((entry) => entry.identity === identity);
      const earlier = saved && saved.activation !== this.recovery.options.activation;
      // A saved question card keeps its refusals.
      if (earlier && recovered && (saved.disposition === 'unknown' || !this.recovery.owns())) return false;
      this.pressedQuestions.add(identity);
      this.attemptedQuestions.delete(identity);
      this.warnedQuestions.delete(identity);
      // The agent asks an earlier question again, so a live answer goes out whatever the saved entry holds.
      // Only the window that owns the saved questions writes to the entry.
      if (earlier && !this.recovery.owns()) return session.answer(id, answer);
      if (saved && !(earlier && saved.disposition === 'unknown'))
        try {
          this.recovery.begin(identity, null);
          this.attemptedQuestions.add(identity);
        } catch {
          if (recovered) return false;
          this.warnedQuestions.add(identity);
          this.options.onRecoveryFailure?.();
        }
    }
    return session.answer(id, answer);
  }

  guardedQuestion(session: AgentSession, id: string): QuestionReply | null {
    const state = session.state();
    const question = session.guardedQuestion(id);
    if (!question || !state.sessionId || this.find(state.agent, state.sessionId) !== session) return null;
    if (!this.recovery) return null;
    if (!this.recovery.owns()) return null;
    const ask = state.asks.find((q) => q.kind === 'question' && q.questions.some((item) => item.id === id));
    if (ask?.kind !== 'question') return null;
    const identity = questionIdentity(state.agent, state.sessionId, state.cwd, ask);
    const saved = this.recovery.entries().find((entry) => entry.identity === identity);
    if (
      !saved ||
      saved.disposition !== 'unresolved' ||
      !saved.ask.questions.some((item) => item.id === id) ||
      (this.options.recoverySource &&
        (!saved.source || this.options.recoverySource(state.agent, state.sessionId) !== saved.source))
    )
      return null;
    return question;
  }

  guardedAnswer(
    session: AgentSession,
    id: string,
    text: string,
    clientUuid: string,
    onSubmitted?: (turnId: number) => void,
    beforeWrite?: () => void,
  ): GuardedAttempt {
    const recovery = this.recovery;
    let identity: string | null = null;
    const question = this.guardedQuestion(session, id);
    if (!question) throw new Error('The pending question cannot receive this answer.');
    const attempt = session.guardedPrompt(
      buildQuestionReply([{ ...question, answer: text }]),
      clientUuid,
      onSubmitted,
      () => {
        beforeWrite?.();
        if (
          this.recovery !== recovery ||
          JSON.stringify(this.guardedQuestion(session, id)) !== JSON.stringify(question)
        )
          throw new Error('The pending question changed before the answer was sent.');
        if (recovery) {
          const state = session.state();
          const ask = state.asks.find((q) => q.kind === 'question' && q.questions.some((item) => item.id === id));
          if (!state.sessionId || ask?.kind !== 'question')
            throw new Error('The pending question cannot receive this answer.');
          identity = questionIdentity(state.agent, state.sessionId, state.cwd, ask);
          recovery.begin(identity, null, clientUuid);
        }
      },
    );
    void attempt.receipt.then((receipt) => {
      if (!recovery || !identity) return;
      try {
        recovery.finishAnswer(identity, clientUuid, id, receipt);
      } catch {
        this.options.onRecoveryFailure?.();
      }
    });
    return attempt;
  }

  questionRecovery(): QuestionRecovery | undefined {
    return this.recovery;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.recovery?.release();
    this.settlingQuestions.clear();
    for (const key of [...this.retirementTimers.keys()]) this.cancelRetirement(key);
    for (const session of this.sessions.values()) void this.close(session);
    for (const child of this.renameChildren) void child.dispose();
    this.signalRunningChildren();
    this.sessions.clear();
    this.renameChildren.clear();
    this.renamingSessions.clear();
    this.starting.clear();
    this.startingSessions.clear();
    this.pendingArchiveRetirement.clear();
    this.housekeepingGenerations.clear();
    this.settledGenerations.clear();
    this.activityLeases.clear();
    this.openingReservations.clear();
    for (const requested of this.targetedRetirements.values()) {
      requested.resolve();
    }
    this.targetedRetirements.clear();
  }

  // The extension host can exit before the exit grace ends, and Claude finishes its work after its input closes. Each
  // running child therefore gets SIGTERM now, busy or idle. Windows ends the children with the extension host, and
  // `kill` there ends a child at once, before it can write its last records.
  private signalRunningChildren(): void {
    if ((this.options.platform ?? process.platform) === 'win32') return;
    for (const child of this.runningChildren) {
      try {
        child.kill();
      } catch {
        // A failed signal leaves this child to its closed input. The remaining children still get theirs.
      }
    }
  }

  // Archive retirement ignores the background hold, so a job that the session still runs can end with its child.
  private eligible(state: SessionState): boolean {
    return (
      !state.exited && !state.busy && state.asks.length === 0 && (this.isArchived(state) || !state.backgroundPending)
    );
  }

  private requestRetirement(
    key: string,
    cancelable: boolean,
  ): { promise: Promise<void>; resolve: () => void; cancelable: boolean } {
    let resolveRetirement: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      resolveRetirement = resolve;
    });
    const retirement = { promise, resolve: resolveRetirement, cancelable };
    this.targetedRetirements.set(key, retirement);
    this.cancelRetirement(key);
    return retirement;
  }

  private cancelTargetedRetirement(
    key: string,
    retirement: { promise: Promise<void>; resolve: () => void; cancelable: boolean },
  ): void {
    if (this.targetedRetirements.get(key) !== retirement) {
      return;
    }
    this.targetedRetirements.delete(key);
    retirement.resolve();
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('the agent host is no longer running');
    }
  }

  private settleOpening(key: string, session: AgentSession): void {
    if (this.sessions.get(key) !== session) {
      return;
    }
    const generation = ++this.housekeepingGeneration;
    this.housekeepingGenerations.set(session, generation);
    this.settledGenerations.set(session, generation);
    this.applyRetirementEligibility(key, session);
  }

  private canRetire(key: string, session: AgentSession, state = session.state()): boolean {
    const generation = this.housekeepingGenerations.get(session);
    return (
      generation !== undefined &&
      this.settledGenerations.get(session) === generation &&
      !this.activityLeases.has(session) &&
      !this.openingReservations.has(key) &&
      this.eligible(state)
    );
  }

  private applyRetirementEligibility(key: string, session: AgentSession): void {
    if (this.sessions.get(key) !== session) {
      return;
    }
    const state = session.state();
    if (this.applyTargetedRetirementEligibility(key, session, state)) {
      return;
    }
    if (!this.canRetire(key, session, state)) {
      if (this.isArchived(state)) {
        this.pendingArchiveRetirement.add(key);
      }
      return;
    }
    this.pendingArchiveRetirement.delete(key);
    if (this.isArchived(state)) {
      void this.retire(key, session);
    } else {
      this.scheduleRetirement(key, session);
    }
  }

  // Codex sessions whose child ended before their first turn, until a child of this window sees a turn of theirs.
  // Codex saves such a session only when it has a name.
  private readonly unsavedSessions = new Set<string>();

  // Whether a Codex session must have a turn before `/rc` can connect it. The phone lists only saved sessions.
  // A resumed child answers false, also for a named session that is still empty.
  // A session that already holds Remote Control answers false, so that its toggle can disconnect it.
  remoteControlNeedsTurn(sessionId: string): boolean {
    const child = this.find('codex', sessionId);
    return child ? !child.remoteControlHeld() && child.firstTurn() === 'pending' : this.unsavedSessions.has(sessionId);
  }

  // What a `/rc` that the reader sends to this Codex session now asks for.
  remoteControlAim(sessionId: string): RemoteControlAim {
    const child = this.find('codex', sessionId);
    if (!child) return 'start';
    if (this.codexRemoteTurning(child)) return 'changing';
    return child.remoteControlHeld() ? 'off' : 'on';
  }

  // Runs one Codex toggle at a time, because all Codex children of a window share one connection.
  private codexRemoteToggles: Promise<unknown> = Promise.resolve();
  // The children whose toggle runs or waits its turn, with the direction of that toggle. A waiting toggle has not
  // changed its child's own state yet, and a connected child can still read its pairing.
  private readonly codexRemotePending = new Map<AgentSession, 'on' | 'off'>();

  // The direction of a change that runs or waits on this child. A child that loses the connection to another session has
  // no toggle of its own, and its state tells that it is turning off.
  private codexRemoteTurning(child: AgentSession): 'on' | 'off' | undefined {
    return this.codexRemotePending.get(child) ?? (child.remoteControlState() === 'disconnecting' ? 'off' : undefined);
  }

  // Toggles Remote Control on the exact live child for `key`. It starts no process. Without a child it answers null, and
  // so does a retiring or exited Claude child. A Codex toggle waits for the toggles of other sessions. It then takes the
  // connection from another Codex child of this window and from the background service. A toggle of
  // a child that already changes answers `busy` at once. A retiring or ended child answers `closed`.
  // `confirm` runs after that wait and again before the connection, and throws when the target changed.
  // `aim` keeps the direction that the reader asked for. Without it, a Codex toggle reads the state when its turn comes.
  async remoteControl(
    key: string,
    observer: (result: RemoteControlResult) => void,
    confirm?: () => void,
    aim?: RemoteControlAim,
  ): Promise<RemoteControlResult | null> {
    const child = this.sessions.get(key);
    if (child?.agent !== 'codex') return await this.toggleRemoteControl(key, observer);
    const turning = this.codexRemoteTurning(child);
    if (aim === 'changing' || turning)
      return { outcome: 'busy', state: child.remoteControlState(), ...(turning ? { turning } : {}) };
    this.codexRemotePending.set(child, (aim ? aim === 'off' : child.remoteControlHeld()) ? 'off' : 'on');
    const toggle = this.codexRemoteToggles.then(async (): Promise<RemoteControlResult> => {
      if (this.sessions.get(key) !== child || child.state().exited) return { outcome: 'closed' };
      confirm?.();
      const state = child.remoteControlState();
      if (aim === 'off' && state === 'off') return { outcome: 'disconnected', late: false };
      if ((aim === 'on' || aim === 'start') && state !== 'off') return { outcome: 'busy', state };
      this.codexRemotePending.set(child, state === 'off' ? 'on' : 'off');
      let movedFrom: RemoteControlOrigin | undefined;
      const result = await this.toggleRemoteControl(key, observer, async () => {
        confirm?.();
        const holder = this.codexRemoteHolder(child);
        if (holder) {
          movedFrom = { session: holder.state().sessionId };
          const released = await holder.releaseRemoteControl();
          if (holder.remoteControlHeld()) return released;
        }
        // A child that has ended connects to nothing, so it takes nothing. Closing the window ends every child.
        if (child.state().exited) return { outcome: 'closed' };
        if (child.service) await this.codexService.take(child.service);
        if (this.codexService.holds()) movedFrom ??= 'terminal';
        try {
          confirm?.();
        } catch {
          // Another session or the terminal can have lost the connection by now, so the result is a failed connection
          // and not an unchanged one.
          return { outcome: 'refused', reason: '', late: false, cause: 'deadline' };
        }
        return undefined;
      });
      if (!result) return { outcome: 'closed' };
      return result.outcome === 'connected' && movedFrom ? { ...result, movedFrom } : result;
    });
    this.codexRemoteToggles = toggle.catch(() => undefined);
    try {
      return await toggle;
    } finally {
      this.codexRemotePending.delete(child);
      this.returnCodexService();
    }
  }

  // The Codex child of this window, other than `except`, whose Remote Control is on or can be on.
  private codexRemoteHolder(except?: AgentSession): AgentSession | undefined {
    return [...this.sessions.values()].find(
      (child) => child !== except && child.agent === 'codex' && child.remoteControlHeld(),
    );
  }

  // Gives the connection back to the background service, unless a Codex child of this window holds it by then. It waits
  // for the toggles, so a move between two sessions gives nothing back, and a later toggle waits for it.
  private returnCodexService(): void {
    if (!this.codexService.holds()) return;
    this.codexRemoteToggles = this.codexRemoteToggles.then(async () => {
      if (!this.codexRemoteHolder()) await this.codexService.giveBack();
    });
  }

  // Gives the connection back while the window closes, and waits for it at most `CLOSING_SERVICE_WAIT_MS`.
  async closeCodexService(): Promise<void> {
    await withDeadline(this.codexService.giveBack(), CLOSING_SERVICE_WAIT_MS).catch(() => undefined);
  }

  private async toggleRemoteControl(
    key: string,
    observer: (result: RemoteControlResult) => void,
    prepare?: () => Promise<RemoteControlResult | undefined>,
  ): Promise<RemoteControlResult | null> {
    if (this.targetedRetirements.has(key) || this.retiringKeys.has(key)) return null;
    const session = this.sessions.get(key);
    if (!session || session.state().exited) return null;
    return await this.withActivity(key, (child) =>
      child === session ? child.toggleRemoteControl(observer, prepare) : Promise.resolve(null),
    );
  }

  private applyTargetedRetirementEligibility(key: string, session: AgentSession, state = session.state()): boolean {
    if (this.sessions.get(key) !== session) {
      return false;
    }
    const targeted = this.targetedRetirements.get(key);
    if (
      targeted &&
      !this.activityLeases.has(session) &&
      !this.openingReservations.has(key) &&
      !state.busy &&
      !state.backgroundPending &&
      state.asks.length === 0
    ) {
      this.targetedRetirements.delete(key);
      void this.retire(key, session).then(targeted.resolve);
      return true;
    }
    return false;
  }

  private isArchived(state: SessionState): boolean {
    return state.sessionId !== null && this.archived.has(state.sessionId);
  }

  private scheduleRetirement(key: string, session: AgentSession): void {
    if (session.remoteControlHeld()) return;
    let timer: unknown;
    timer = this.timer.set(() => {
      if (this.retirementTimers.get(key) !== timer) {
        return;
      }
      this.retirementTimers.delete(key);
      if (this.sessions.get(key) !== session) {
        return;
      }
      const state = session.state();
      if (!this.canRetire(key, session, state) || (session.remoteControlHeld() && !this.isArchived(state))) {
        if (this.isArchived(state)) {
          this.pendingArchiveRetirement.add(key);
        }
        return;
      }
      void this.retire(key, session);
    }, this.idleDurationMs);
    this.retirementTimers.set(key, timer);
  }

  private cancelRetirement(key: string): void {
    const timer = this.retirementTimers.get(key);
    if (timer === undefined) {
      return;
    }
    this.retirementTimers.delete(key);
    this.timer.clear(timer);
  }

  private releaseActivity(key: string, session: AgentSession): void {
    const leases = this.activityLeases.get(session);
    if (leases === undefined) {
      return;
    }
    if (leases > 1) {
      const remaining = leases - 1;
      this.activityLeases.set(session, remaining);
      if (remaining === 1) {
        const waiter = this.exclusiveActivityWaiters.get(session);
        this.exclusiveActivityWaiters.delete(session);
        waiter?.resolve();
      }
      return;
    }
    this.activityLeases.delete(session);
    if (this.sessions.get(key) !== session) {
      return;
    }
    this.applyRetirementEligibility(key, session);
  }

  private waitForExclusiveActivity(session: AgentSession): Promise<void> {
    if (this.activityLeases.get(session) === 1) {
      return Promise.resolve();
    }
    const existing = this.exclusiveActivityWaiters.get(session);
    if (existing) {
      return existing.promise;
    }
    let resolveWaiter: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      resolveWaiter = resolve;
    });
    this.exclusiveActivityWaiters.set(session, { promise, resolve: resolveWaiter });
    return promise;
  }

  private reserveOpening(key: string): void {
    this.assertActive();
    this.openingReservations.set(key, (this.openingReservations.get(key) ?? 0) + 1);
  }

  private releaseOpening(key: string, session: AgentSession | null): void {
    const reservations = this.openingReservations.get(key);
    if (reservations === undefined) {
      return;
    }
    if (reservations > 1) {
      this.openingReservations.set(key, reservations - 1);
      return;
    }
    this.openingReservations.delete(key);
    if (session) {
      this.applyRetirementEligibility(session.key, session);
    }
  }

  private sessionIdentity(agent: AgentName, sessionId: string): string {
    return JSON.stringify([agent, sessionId]);
  }

  // Closes a hosted child at host disposal and reports it first when the close stops a turn, so the report reads the
  // child's last published state. A rename child is never hosted here.
  private close(session: AgentSession): Promise<void> {
    const state = session.state();
    let settle = () => {};
    const exited = new Promise<void>((resolve) => (settle = resolve));
    try {
      if (state.busy && !state.exited && state.sessionId) this.options.onBusyStop?.(state, exited);
    } catch {
      // A failed report leaves the session to its transcript. The remaining children still close.
    }
    const closing = session.dispose();
    void closing.then(settle, settle);
    return closing;
  }

  private retire(key: string, session: AgentSession): Promise<void> {
    if (this.sessions.get(key) !== session) {
      return Promise.resolve();
    }
    this.cancelRetirement(key);
    this.pendingArchiveRetirement.delete(key);
    this.housekeepingGenerations.delete(session);
    this.settledGenerations.delete(session);
    this.activityLeases.delete(session);
    this.exclusiveActivityWaiters.get(session)?.resolve();
    this.exclusiveActivityWaiters.delete(session);
    this.sessions.delete(key);
    const state = session.state();
    const identity = state.sessionId ? this.sessionIdentity(session.agent, state.sessionId) : null;
    // Only archive retirement passes an open hold. The holds on its open launches close with the child, also for a resumed session.
    if (state.backgroundPending) {
      for (const [sessionId, work] of session.allBackgroundWork()) {
        work.closeOpen();
        this.backgroundReads.set(this.sessionIdentity(session.agent, sessionId), work);
      }
    }
    // Archive retirement can end a child that a targeted request waits on. The request resolves after the exit.
    const targeted = this.targetedRetirements.get(key);
    let completeShutdown: () => void = () => undefined;
    const shutdown = new Promise<void>((resolve) => {
      completeShutdown = resolve;
    });
    this.retiringKeys.set(key, shutdown);
    if (identity) {
      this.retiringSessions.set(identity, shutdown);
    }
    void session.dispose().then(completeShutdown, completeShutdown);
    void shutdown.then(() => {
      if (this.retiringKeys.get(key) === shutdown) {
        this.retiringKeys.delete(key);
      }
      if (identity && this.retiringSessions.get(identity) === shutdown) {
        this.retiringSessions.delete(identity);
      }
      if (targeted && this.targetedRetirements.get(key) === targeted) {
        this.targetedRetirements.delete(key);
        targeted.resolve();
      }
    });
    return shutdown;
  }
}

// Existing sessions use stable host keys so reopening finds the same child.
// Fresh-draft keys include their provisional id to keep simultaneous drafts on separate children.
export function existingHostKey(agent: AgentName, session: string): string {
  return `${agent}:${session}`;
}

export function freshHostKey(agent: AgentName, draftId: string): string {
  return `${agent}:fresh:${draftId}`;
}

export function retireDraftProfile(
  host: AgentHost,
  draft: { draftId: string; profile: { agent: AgentName } },
  mcp: McpBook,
  refreshes: McpPendingRefreshes,
  draftKeys: Map<string, string>,
  acceptedDrafts: ReadonlySet<string>,
): void {
  mcp.forget(draft.draftId);
  refreshes.cancel(draft.draftId);
  const mcpKey = draftKeys.get(draft.draftId);
  draftKeys.delete(draft.draftId);
  const keys = new Set([freshHostKey(draft.profile.agent, draft.draftId)]);
  if (mcpKey) keys.add(mcpKey);
  for (const key of keys) {
    if (!acceptedDrafts.has(key)) {
      void host.retireSession(key);
    }
  }
}

export async function openDraftMcp(
  host: AgentHost,
  key: string,
  plan: AgentPlanSource,
  refreshes: McpPendingRefreshes,
  owner: string,
  publish: (servers: McpServer[]) => boolean,
  current: () => boolean = () => true,
): Promise<boolean> {
  // The first read settles through claude.ai connector loading. Pending refreshes ask once each.
  const read = () => host.withSessionActivity(key, plan, (session) => session.mcpStatus());
  // A stopped read answers undefined, which the activity does not report as a closed session.
  const servers = await host.withSessionActivity(
    key,
    plan,
    async (session) => (await host.settledMcpStatus(session, current)) ?? undefined,
  );
  if (!servers || !publish(servers)) {
    return false;
  }
  refreshes.follow(owner, servers, read, (next) => {
    publish(next);
  });
  return true;
}

export function liveMcpTarget(
  states: readonly SessionState[],
  requestedOwner: string | undefined,
  draftKeys: ReadonlyMap<string, string>,
): { state: SessionState; owner: string } | null {
  if (requestedOwner) {
    const draftKey = draftKeys.get(requestedOwner);
    const state = states.find((candidate) => candidate.sessionId === requestedOwner || candidate.key === draftKey);
    return state ? { state, owner: requestedOwner } : null;
  }
  const provisionalKeys = new Set(draftKeys.values());
  const state = states.find((candidate) => Boolean(candidate.sessionId) && !provisionalKeys.has(candidate.key));
  return state?.sessionId ? { state, owner: state.sessionId } : null;
}

// The longest account check, from the process start to its answer.
export const FAST_CHECK_DEADLINE_MS = 20_000;

// Asks a new idle Claude process whether the account can run its model fast. Answers with the refusal, or null.
// The process saves no session and takes no prompt.
export async function claudeFastAvailability(plan: AgentPlan, spawner: Spawner): Promise<string | null> {
  let session: AgentSession | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const opened = (session = new AgentSession(
      'fast-check',
      prepareAgentPlan(plan),
      spawner,
      () => {},
      () => {},
    ));
    const read = async () => {
      await opened.start(false, false);
      if (opened.state().lastError) throw new Error(opened.state().lastError!);
      return await opened.fastAvailability();
    };
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('the agent did not answer')), FAST_CHECK_DEADLINE_MS);
    });
    const reason = await Promise.race([read(), deadline]);
    return reason === null ? null : claudeFastReasonRefusal(reason);
  } catch {
    return FAST_UNCHECKED;
  } finally {
    clearTimeout(timer);
    // The answer does not wait for the process to exit.
    void session?.dispose().catch(() => {});
  }
}

export async function askIdleDefaults(plan: AgentPlan, spawner: Spawner): Promise<AppliedDefaults> {
  let session: AgentSession | undefined;
  try {
    session = new AgentSession(
      'defaults',
      prepareAgentPlan(plan),
      spawner,
      () => {},
      () => {},
    );
    await session.start(false, false);
    if (session.state().lastError) return unavailableDefaults('The agent could not report its settings.');
    return await session.appliedDefaults();
  } catch {
    return unavailableDefaults('The agent could not report its settings.');
  } finally {
    // The answer does not wait for the process to exit.
    void session?.dispose().catch(() => {});
  }
}
