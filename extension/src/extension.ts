import { type LaunchPolicy, refusePolicyChange } from './launchpolicy';
import { LaunchPolicyStore } from './launchpolicystore';
import { ApiErrorResumer } from './apierrorresume';
import { DispatchReceipts } from './dispatchreceipts';
import { HostedDispatch } from './dispatchhost';
import { savedDispatchResponse, savedDispatchRevision } from './sessionreads';
import { MEASUREMENT_ENVIRONMENT } from './identity';
import { askIdleDefaults } from './agenthost';
import { hostedPanelLink } from './hostedpanel';
import { ClaudeContextReads, ClaudeContextSource, SavedClaudeContext } from './claudecontext';
import {
  unavailableDefaults,
  unlistedClaudeId,
  type AppliedDefaults,
  type ServiceTierEvidence,
} from './view/model-picks';
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { QuestionRecovery, questionContinuation, questionIdentity } from './questionrecovery';
import { CompactionFailed, GuardedAttempt, PROMPT_STOPPED, type AgentPrompt } from './agentwire';
import { ControlRefused } from './claudewire';
import { QuestionEvidenceReader } from './questionrecords';
import {
  arcHome,
  cacheRoot,
  WorkspaceCachePartition,
  normalizedWorkspaceIdentity,
  storeRoot,
  sweepOldSessions,
} from './store';
import { SCHEME } from './uris';
import { relativePath, nativePath, menuLinkTarget, menuPathTarget, projectsRoot, sessionFileFor } from './transcript';
import { sessionRenameTitle } from './sessionrename';
import { watchInitialCodexName } from './codex';
import { commandRegistrar, registerPanel, PanelProvider } from './panelhost';
import { openPanelUsageMetrics } from './panelusage';
import { readSetting } from './config';
import { STORED_STATE_KEYS } from './identity';
import { nodeGitRunner } from './gitcommits';
import { ProjectSetupStore, SetupProjects } from './projectsetups';
import { settingName } from './settings';
import { sessionComponentsDiagnostics, type SessionComponentsWithheld } from './sessionskills';
import { uriStringsFromCommand } from './droppeduris';
import {
  AgentHost,
  AgentSession,
  AgentName,
  AgentPlan,
  AgentPlanSource,
  CodexModelsCacheFile,
  McpBook,
  McpChange,
  McpPendingRefreshes,
  ModelBook,
  sessionFastToggle,
  changeModelLeavingFast,
  claudeFastAvailability,
  sessionLaunchModel,
  settingTurns,
  SavedDefaults,
  askIdleModels,
  forgetCatalog,
  saveCatalog,
  savedCatalogs,
  UsageReadQueue,
  askIdle,
  askIdleMcp,
  askIdleMcpChange,
  claudeAskMode,
  claudeIdlePlan,
  claudePlan,
  claudeRenamePlan,
  codexAskMode,
  codexIdlePlan,
  codexPlan,
  codexRenamePlan,
  modelChange,
  renameAgentSession,
  pickedEffort,
  pickedModel,
  arcCliSpawner,
  cliSpawner,
  existingHostKey,
  freshHostKey,
  retireDraftProfile,
  liveMcpTarget,
  openDraftMcp,
  routeRemoteControlEvent,
} from './agenthost';
import { McpServer, type CliFile, type ModelList } from './agentwire';
import {
  CommandCatalogs,
  CommandCatalogUpdate,
  CommandDiscovery,
  commandScope,
  commandSources,
} from './commandcatalog';
import { validateResolvedPromptAssets } from './promptassets';
import {
  claudeLaunch,
  codexLaunch,
  Machine,
  acceptedAskAnswer,
  acceptedAskModePick,
  activeWriterFailure,
  agentChoices,
  AskMode,
  askMode,
  savedAskMode,
  storedAskValue,
  busyInSession,
  failedPromptDelivery,
  START_CAUSE_LIMIT,
  promptWasStopped,
  type PromptDelivery,
  failedCompactionDelivery,
  failedClearDelivery,
  acceptedSessionSettings,
  sessionSettingStore,
  acceptedPermissionMode,
  SessionSettingBook,
  type SessionSettingSelection,
  idleChoice,
  requestedIdleChoice,
  sessionSettings,
  launchSpeed,
  effortRefusal,
  pickLeavesFast,
  FAST_UNCHECKED,
  sessionSettingsForProfile,
  withSessionSettings,
  NewSessionDraft,
  turnEndCompletesEveryPrompt,
} from './composerview';
import { cliFile, ModelListReads } from './climodels';
import { MCP_RECONNECT, failedServers, mcpToggleWanted } from './mcpview';
import {
  limitReading,
  withClaudeProfile,
  type SavedAgentUsage,
  UsageBook,
  UsageResetTimer,
  UsageWriteQueue,
  USAGE_AGENT_ORDER,
  USAGE_NOT_RETURNED,
  USAGE_OTHER_LOGIN,
} from './usageview';
import { usageConfig, type AccountUsageRead, type UsageAccount } from './usageaccount';
import { ClaudeProfileReader, gateUsageOnClaudeTier } from './claudeprofile';
import { UsageRecorder, USAGE_STORE_DIRECTORY } from './usagerecord';
import { SharedUsageFile } from './usageshared';
import { SharedUsageWindow, UsageLoginChecks, UsagePublication } from './usagewindow';
import { sameSkillList, withDirectorySkills } from './domain/claude-skills';
import { normalizeWorkspace } from './projectspend';
import { comparableFolder, ConfigWatches, defaultsKey, defaultsKeyParts } from './configwatch';
import { WindowChannel } from './sessionrequests';
import { terminalOwnership, localTerminalPlacement, readProcessIdentities } from './terminalownership';
import {
  recordWindowPipeStarts,
  reportWindowTransport,
  windowTransportErrorCode,
  type WindowTransportSink,
} from './windowpipe';
import { hostHeapUsed, type ProcessStartRecorder, type ProcessStartSite } from './performancediagnostics';
import { CompactHost, currentTokenChild, promptAsReader, readerPrompt, routeCompactionEvent } from './compactrequest';
import { CompactStore } from './compactstore';
import { IdleCompaction, idleCompactHostPorts, idleCompactRequest } from './idlecompact';
import { idleCompactMinimum } from './view/idle-compaction';
import { KeepaliveLoops, endKeepaliveOnReaderInput, keepaliveHostPorts, keepaliveRequest } from './keepalive';
import {
  GuardedSends,
  guardedChannelSend,
  agentMessageBinding,
  createMessageOpening,
  REMOTE_CONTROL_TARGET_CHANGED,
  guardedDeliveryPort,
  guardedFactsWithCompaction,
  guardedPanelPorts,
  hostedBackgroundOf,
  recordGuardedStart,
  soleClaudeWriter,
  soleLiveChild,
  runGuardedSend,
  type GuardedDelivery,
  type GuardedSendResult,
  type GuardedStartContext,
} from './sessionwrites';
import { claudeConfigHome, codexHome } from './agentpaths';
import { readClaudeWriters } from './claudewriters';
import { ClaudePluginOffer, ClaudePluginSetup, pluginRunner, pluginSpawn, pluginTarget } from './claudeplugin';
import {
  BundledTools,
  probeToolRuntime,
  readToolPackage,
  resolveToolRuntime,
  scheduleReleaseCollection,
  toolRoot,
  prepareEditorCommands,
} from './bundledtools';
import { TerminalTools } from './toolpath';

// Codex children share this client identity. The build supplies `EXTENSION_VERSION` from the extension manifest.
declare const EXTENSION_VERSION: string;
const CLIENT_INFO = { name: 'arc', title: 'Arc', version: EXTENSION_VERSION };
const usageWrites = new UsageWriteQueue();
const sessionSettingsWrites = new UsageWriteQueue();
let usageRecorder: UsageRecorder | null = null;
let stopSharedUsage: (() => Promise<void>) | undefined;
let windowChannel: WindowChannel | null = null;
let snapshotSetup: ClaudePluginOffer | undefined;
let panelProvider: PanelProvider | null = null;
// Closes the agent children of this window. Deactivation runs it before the panel closes.
let closeAgentChildren: (() => Promise<void>) | null = null;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const activationAt = performance.now();
  const activationHeapBytes = hostHeapUsed();
  // Process starts on the host thread count in the counters of the panel. A start before the panel exists counts nowhere.
  const processStarts: ProcessStartRecorder = {
    processStartBegan: () => panelProvider?.processStartBegan() ?? 0,
    processStartEnded: (caller, began) => panelProvider?.processStartEnded(caller, began),
  };
  recordWindowPipeStarts(processStarts);
  const identityStarts: ProcessStartSite = { recorder: processStarts, caller: 'processIdentities' };
  let channel: WindowChannel | null = null;
  let channelConstructionError: string | undefined;
  try {
    channel = new WindowChannel();
    channel.setTerminalOwnership(
      terminalOwnership(
        {
          terminals: () => vscode.window.terminals,
          allowed: () => vscode.workspace.isTrusted && !vscode.env.remoteName && localTerminalPlacement(),
        },
        (pids, signal) => readProcessIdentities(pids, signal, identityStarts),
      ),
    );
  } catch (error) {
    channelConstructionError = windowTransportErrorCode(error);
    /* Window discovery failure leaves panel activation available. */
  }
  windowChannel = channel;
  const privateTools = new TerminalTools(
    context.environmentVariableCollection,
    () => {
      if (!vscode.workspace.isTrusted) return null;
      return {
        root: toolRoot(),
        identity: JSON.stringify([
          context.extensionPath,
          vscode.workspace.workspaceFile?.toString() ?? null,
          (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.toString()),
          os.hostname(),
        ]),
      };
    },
    (admission, signal) =>
      prepareEditorCommands(
        path.join(context.extensionPath, 'dist'),
        admission.root,
        signal,
        context.extensionMode === vscode.ExtensionMode.Development,
      ),
    process.execPath,
    process.platform,
    { recorder: processStarts, caller: 'shortPath' },
  );
  context.subscriptions.push(privateTools);
  const releaseCollection = scheduleReleaseCollection(() => privateTools.selectedDirectory());
  context.subscriptions.push(releaseCollection);
  let privatePreparation = privateTools.refresh();
  void privatePreparation.then(releaseCollection.collect);
  // The panel supplies the diagnostics log when it registers.
  let sessionDiagnostics: ((record: SessionComponentsWithheld) => void) | undefined;
  const sessionSkillSelection = {
    admitted: () => vscode.workspace.isTrusted && !vscode.env.remoteName,
    current: () => (vscode.workspace.isTrusted && !vscode.env.remoteName ? privateTools.sessionSkills() : undefined),
    withheld: (record: SessionComponentsWithheld) => sessionDiagnostics?.(record),
    hookRuntimeStarts: { recorder: processStarts, caller: 'hookRuntimeProbe' },
  };
  let invalidatePreparedDefaults: (() => void) | undefined;
  // Idle children read usage, models, defaults and commands, and read or change MCP servers. The agent host starts its
  // children itself.
  const cliEnvironment = () => privateTools.current(channel?.windowId ?? null);
  const spawner = arcCliSpawner(cliEnvironment, cliSpawner({ recorder: processStarts, caller: 'idleChild' }));
  if (channel)
    context.subscriptions.push({
      dispose: () => {
        void channel?.dispose();
      },
    });
  const root = storeRoot();
  const policies = new LaunchPolicyStore(path.join(arcHome(), 'launch-policies'));
  const policyMoves = new Map<string, { source: string; successor: string }>();
  const savePolicy = async (id: string, policy?: LaunchPolicy) => {
    if (policy) policies.write(id, policy);
  };
  const workspaceFolders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const workspaceIdentity = normalizedWorkspaceIdentity(
    workspaceFolders,
    vscode.workspace.workspaceFile?.fsPath ?? null,
  );
  const workspaceCache = new WorkspaceCachePartition(cacheRoot(), workspaceIdentity);
  fs.mkdirSync(root, { recursive: true });

  // The baseline provider reads the snapshot filename from the `s` query parameter. The URI path names the real file for diff headers.
  const provider: vscode.TextDocumentContentProvider = {
    provideTextDocumentContent(uri) {
      const snapshot = new URLSearchParams(uri.query).get('s');
      if (!snapshot) {
        return '';
      }
      try {
        return fs.readFileSync(snapshot, 'utf8');
      } catch {
        return '';
      }
    },
  };
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider));

  // Watch every session's trigger file (which lives outside the workspace).
  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(root), '*/trigger'),
  );
  context.subscriptions.push(watcher);

  // Panel usage metrics record only while their folder exists. One stat decides it for this window.
  const usageMetrics = openPanelUsageMetrics(arcHome());
  if (usageMetrics) context.subscriptions.push(usageMetrics);
  const registerCommand = commandRegistrar(usageMetrics);

  // Register the panel that displays recorded turns.
  let snapshotOffer: ClaudePluginOffer | undefined;
  const panel = registerPanel(
    context,
    root,
    workspaceCache,
    activationAt,
    (diagnostics) => {
      sessionDiagnostics = sessionComponentsDiagnostics(diagnostics);
      const sink: WindowTransportSink = (event, record) => diagnostics.warn(event, record);
      channel?.setDiagnostics(sink);
      if (channelConstructionError)
        reportWindowTransport(sink, 'channelConstructionRejected', { errorCode: channelConstructionError });
    },
    usageMetrics,
    activationHeapBytes,
  );
  panelProvider = panel;
  const questionEvidence = new QuestionEvidenceReader();
  channel?.setRequestHandler((request) => panel.handleSessionRequest(request));
  let sharedUsageWindow: SharedUsageWindow | undefined;
  let usagePanelVisible = false;
  panel.setWindowStateHandler((state) => {
    usagePanelVisible = state.panelVisible;
    sharedUsageWindow?.visibility(usagePanelVisible);
    void channel?.update(state).catch(() => {
      void channel?.dispose();
    });
  });
  if (process.env[MEASUREMENT_ENVIRONMENT.blockAgents] === '1' && process.env[MEASUREMENT_ENVIRONMENT.state])
    panel.openInEditor();

  // Defer snapshot cleanup until activation returns. It stats every session folder on the event loop shared by the host's extensions.
  const firstSweep = setTimeout(() => sweepSnapshots(root, panel), 0);
  context.subscriptions.push({ dispose: () => clearTimeout(firstSweep) });

  // Trigger changes request a refresh. Polling also discovers completed turns when a trigger event is missed.
  const onTrigger = () => {
    panel.refreshFrom('trigger');
  };
  context.subscriptions.push(watcher.onDidChange(onTrigger), watcher.onDidCreate(onTrigger));

  const reg = (id: string, fn: (...a: unknown[]) => void) => {
    context.subscriptions.push(registerCommand(id, fn));
  };

  // Path commands accept the context object attached to a file row or summary link.
  reg('arc.copyPath', (arg) => void copyPath(arg, false));
  reg('arc.copyLink', (arg) => void copyLink(arg));
  reg('arc.openLinkIntegrated', (arg) => void panel.openLinkFromMenu(arg, 'integrated'));
  reg('arc.openLinkExternal', (arg) => void panel.openLinkFromMenu(arg, 'external'));
  reg('arc.openLinkDefault', (arg) => void panel.openLinkFromMenu(arg, 'default'));
  void vscode.commands
    .getCommands(true)
    .then((commands) =>
      vscode.commands.executeCommand(
        'setContext',
        'arc.integratedBrowserAvailable',
        commands.includes('workbench.action.browser.open'),
      ),
    );
  const refreshLocalLinkBrowser = () =>
    void vscode.commands.executeCommand('setContext', 'arc.localLinkBrowserAvailable', localDesktopWindow());
  refreshLocalLinkBrowser();
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(refreshLocalLinkBrowser));
  // Explorer and editor tab menus pass the clicked resource, then the Explorer's multi-selection.
  reg('arc.addToArc', (resource, selection) => panel.addToComposer(uriStringsFromCommand(resource, selection)));
  reg('arc.sendResponseLinkWithLabels', (arg) => sendResponseLink(panel, arg, true));
  reg('arc.sendResponseLink', (arg) => sendResponseLink(panel, arg, false));
  reg('arc.sendSelectedTextWithLabels', (arg) => sendSelectedText(panel, arg, true));
  reg('arc.sendSelectedText', (arg) => sendSelectedText(panel, arg, false));
  reg('arc.newSessionWithLabels', (arg) => newSessionWithLabels(panel, arg));
  reg('arc.copyRelativePath', (arg) => void copyPath(arg, true));
  // The manifest shows one of these per platform, under the label VS Code's Explorer uses there.
  reg('arc.revealInFileExplorer', (arg) => void revealPath(arg));
  reg('arc.revealInFinder', (arg) => void revealPath(arg));
  reg('arc.openContainingFolder', (arg) => void revealPath(arg));
  // Forward turn read-state changes to the webview, which owns that state.
  reg('arc.markTurnRead', (arg) => setTurnRead(panel, arg, true));
  reg('arc.markTurnUnread', (arg) => setTurnRead(panel, arg, false));
  // Forward session read-state changes to the webview, which owns each session's read position.
  reg('arc.markSessionRead', (arg) => setSessionRead(panel, arg, true));
  reg('arc.markSessionUnread', (arg) => setSessionRead(panel, arg, false));
  // The host saves archive changes from the session heading menu. The session list also provides an archive control.
  reg('arc.archiveSession', (arg) => setSessionArchived(panel, arg, true));
  reg('arc.unarchiveSession', (arg) => setSessionArchived(panel, arg, false));
  // Forward pin changes from the session heading menu. This menu remains available when the session list is hidden.
  reg('arc.pinSession', (arg) => setSessionPinned(panel, arg, true));
  reg('arc.unpinSession', (arg) => setSessionPinned(panel, arg, false));
  // Forward the session heading menu's bulk turn entries to the webview, which owns open turns.
  reg('arc.expandShownTurns', (arg) => setSessionTurnsOpen(panel, arg, true));
  reg('arc.collapseShownTurns', (arg) => setSessionTurnsOpen(panel, arg, false));
  reg('arc.copySessionId', (arg) => copySessionId(panel, arg));
  reg('arc.copyResumeCommand', (arg) => copyResumeCommand(panel, arg));
  reg('arc.exportSession', (arg) => {
    const session = sessionIdFrom(arg);
    if (session) void panel.exportSession(session);
  });
  reg('arc.hideComposer', () => panel.setComposerHidden(true));
  reg('arc.showComposer', () => panel.setComposerHidden(false));
  // Copy the turn's rendered Markdown through the panel, without reading screen text.
  reg('arc.copyTurnSummary', (arg) => copyTurnSummary(panel, arg));
  reg('arc.copyCompactionSummary', (arg) => copyTurnSummary(panel, arg));
  reg('arc.copyTurnLink', (arg) => copyTurnLink(panel, arg));
  reg('arc.commentOnTurn', (arg) => commentOnTurn(panel, arg));
  // Open the panel's label editor for the session named by the context menu.
  reg('arc.labelSession', (arg) => labelSession(panel, arg));
  // Open the panel's rename editor for the session named by the context menu.
  reg('arc.renameSession', (arg) => renameSession(panel, arg));
  // Open the panel's saved-view editor with the view ID and requested action.
  reg('arc.renameView', (arg) => editView(panel, arg, 'rename'));
  reg('arc.deleteView', (arg) => editView(panel, arg, 'delete'));
  // Copy the reader's turn comments as Markdown from the turn card menu.
  reg('arc.copyTurnComments', (arg) => copyTurnComments(panel, arg));
  // Use the panel's session history before the editor's Go Back history.
  reg('arc.goBack', () => panel.goBack());
  reg('arc.goForward', () => panel.goForward());
  // `composerview.ts` decides prompt routing, reader choices, and delivery results. This host starts children and displays errors.
  // Usage arrives through live events, end-of-turn requests, and idle children. These control reads consume no model tokens.
  const USAGE_KEY = STORED_STATE_KEYS.usage;
  const savedContext = new SavedClaudeContext(path.join(arcHome(), 'claude-context'));
  const recorder = new UsageRecorder(path.join(arcHome(), 'usage', USAGE_STORE_DIRECTORY));
  usageRecorder = recorder;
  context.subscriptions.push({
    dispose: () => {
      void recorder.dispose();
    },
  });
  const usageCwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const usageConfigs = {
    claude: usageConfig('claude', usageCwd, process.env),
    codex: usageConfig('codex', usageCwd, process.env),
  };
  const usageLogin = new UsageLoginChecks();
  const usage = new UsageBook(
    context.workspaceState.get<SavedAgentUsage[]>(USAGE_KEY) ?? [],
    (agent, reading) => recorder.record(agent, reading),
    { claude: usageConfigs.claude.folder, codex: usageConfigs.codex.folder },
    (figures, account) => sharedUsageWindow?.write(figures, account),
    context.workspaceState.get<number>(STORED_STATE_KEYS.usageResetAt),
  );
  const usageReads = new UsageReadQueue(
    (state) => panel.setUsageRefresh(state),
    (agent) => usage.excluded(agent),
  );
  context.subscriptions.push(usageReads);
  // Retain each agent's reported model catalog. Its freshness window controls when another catalog is requested.
  // The catalog saved by an earlier run for the same CLI path draws the fields until this run's first read answers.
  const cliPath = (agent: string): string => readSetting(agent === 'claude' ? 'claudePath' : 'codexPath');
  // Each answer is saved under the CLI path that started its read, and only while that path is still configured.
  const models = new ModelBook(
    savedCatalogs(context.globalState, cliPath, USAGE_AGENT_ORDER),
    (agent, list, readPath) => {
      void saveCatalog(context.globalState, agent, readPath, cliPath(agent), list);
    },
    (agent, file) => void forgetCatalog(context.globalState, agent, file),
  );
  // Codex's own saved model list names the Codex models that no catalog holds.
  const codexModelsCache = new CodexModelsCacheFile(path.join(codexHome(), 'models_cache.json'));
  // Retain the latest MCP server list for each draft or recorded session, without a freshness clock.
  const mcp = new McpBook();
  const mcpRefreshes = new McpPendingRefreshes();
  const draftMcpKeys = new Map<string, string>();
  let mcpSurfaceGeneration = 0;
  const usageResetTimer = new UsageResetTimer();
  let claudeTier = '';
  let showClaudeHeading = false;
  let sawClaudeLogin = false;
  let claudeUsageEvents = Promise.resolve();
  const usageGate = gateUsageOnClaudeTier(
    new ClaudeProfileReader(),
    usageConfigs.claude.file,
    (profile) => {
      const changed = usage.setAccount('claude', profile.key);
      if (changed) showClaudeHeading = sawClaudeLogin;
      sawClaudeLogin ||= profile.key !== null || Boolean(profile.tier);
      const tier = profile.tier;
      const tierChanged = claudeTier !== tier;
      claudeTier = tier;
      if (changed) {
        usagePublication.schedule();
        usagePublication.save();
        sharedUsageWindow?.panelFocus();
      }
      return changed || tierChanged;
    },
    () => panel.setUsage(withClaudeProfile(usage.usages(), claudeTier, showClaudeHeading)),
  );
  context.subscriptions.push(usageGate);
  const usagePublication = new UsagePublication(
    usage,
    usageResetTimer,
    () => usageGate.publish(),
    (snapshot) => {
      void usageWrites.write(() => context.workspaceState.update(USAGE_KEY, snapshot));
    },
  );
  const publishUsage = () => usagePublication.publish();
  usagePublication.schedule();
  context.subscriptions.push(usageResetTimer);
  reg(
    'arc.resetPanelState',
    () =>
      void usagePublication.reset(
        () => panel.forgetState(),
        (resetAt) => {
          showClaudeHeading = false;
          panel.setUsage([]);
          return usageWrites.write(async () => {
            await context.workspaceState.update(STORED_STATE_KEYS.usageResetAt, resetAt);
            await context.workspaceState.update(USAGE_KEY, undefined);
          });
        },
      ),
  );
  const publishMcp = () => panel.setMcpServers(mcp.lists());
  const noteMcp = (owner: string, servers: McpServer[], revision: number, generation: number): boolean =>
    generation === mcpSurfaceGeneration && mcp.note(owner, servers, revision);

  // The commands event publishes the complete catalog. Skip the following state callback's redundant panel update.
  const commandStateChanges = new Set<string>();
  const dispatch = new HostedDispatch(
    new DispatchReceipts(),
    (provider, session, turn) => savedDispatchResponse(panel.dispatchSource(provider, session), turn),
    (provider, session) => savedDispatchRevision(panel.dispatchSource(provider, session)),
  );
  panel.onReserveDispatch = (request, draft) => dispatch.reserve(channel!.hostId, request, draft);
  channel?.setDispatchHandler((request) =>
    dispatch.request(channel.hostId, request.params, request.filterContext!.signal),
  );
  // Publishes busy children by session id and saves a stop for each busy child that closes with the window.
  const hostedLink = hostedPanelLink(panel);
  const publishHostedSessions = () => hostedLink.publish(host);
  // One deferred self-compaction owner per window activation. It never opens a missing child.
  let compaction: CompactHost<AgentSession> | null = null;
  let keepalive: KeepaliveLoops | null = null;
  let idleCompaction: IdleCompaction | null = null;
  const recoveryPrompts = new WeakMap<AgentPrompt, GuardedAttempt>();
  const recoveryFailure = () => {
    void vscode.window.showWarningMessage(
      'Arc: this question or its answer status cannot be saved. You can still answer the current question. Check the session before answering a saved question again.',
    );
  };
  const recoveryFor = (origin: string): QuestionRecovery | undefined => {
    try {
      return new QuestionRecovery({
        root: path.join(workspaceCache.root, 'question-recovery'),
        origin,
        activation: channel?.hostId ?? randomUUID(),
      });
    } catch {
      recoveryFailure();
      return undefined;
    }
  };
  const initialRecovery = recoveryFor(panel.recoveryOrigin);
  panel.recoveryOriginInstalled = initialRecovery !== undefined;
  const host = new AgentHost({
    recovery: initialRecovery,
    recoverySource: (agent, session) => panel.questionSource(agent, session),
    onRecoveryFailure: recoveryFailure,
    spawner: arcCliSpawner(cliEnvironment, cliSpawner({ recorder: panel, caller: 'agentChild' })),
    idleDurationMs: readSetting('agentIdleMinutes') * 60_000,
    onNativeObservation: (key, event) => {
      const child = host.get(key);
      if (child) compaction?.observeNative(child, event);
    },
    onEvent: ({ key, event, turnId, dispatchTurnId, usageSource }) => {
      panel.onDispatchEvent?.(key, event, dispatchTurnId ?? turnId);
      if (event.kind === 'sessionInitialized') {
        const draftOwner = [...draftMcpKeys].find(([, childKey]) => childKey === key)?.[0];
        if (draftOwner) panel.noteDraftSession(draftOwner, event.sessionId);
      }
      if (event.kind === 'activity') {
        const where = host.get(key)?.state().sessionId;
        if (where) {
          panel.noteActivity(where, event.activity);
        }
        return;
      }
      // Stream reply fragments to the live card for the child's session. They do not change recorded turns or start a refresh.
      if (event.kind === 'delta') {
        const where = host.get(key)?.state().sessionId;
        if (where) {
          panel.noteReply(where, event.text, turnId);
        }
        return;
      }
      if (event.kind === 'turnEnd' && event.readerCompaction) {
        return;
      }
      if (event.kind === 'turnEnd') {
        const where = host.get(key)?.state().sessionId;
        if (where) panel.noteResponseEnded(where, event.outcome, turnId);
      }
      if (routeCompactionEvent(compaction, panel, host.get(key) ?? null, event, turnId)) return;
      const agent = host.get(key)?.agent;
      if (event.kind === 'commands') {
        commandStateChanges.add(key);
        if (agent) {
          publishCommands({
            agent,
            key,
            usageSource,
            commands: event.commands,
            commandScope: host.get(key)!.commandScope,
            commandOutcome: event.commandOutcome ?? 'success',
            complete: true,
            optionalOnly: event.optionalOnly,
          });
        }
        return;
      }
      // Request servers when the child reports readiness, before the reader opens Servers. Exclude provisional draft children from this automatic request.
      if (event.kind === 'ready' && ![...draftMcpKeys.values()].includes(key)) {
        void readMcpFrom(key, undefined, true);
      }
      if (agent && event.kind === 'rateLimit') {
        const { usageAccount, usageReadAt } = event;
        const reading = limitReading(event.limit, usageReadAt, event.creditResetsAtSeconds);
        const admit = () => {
          if (!usage.admit(agent, usageAccount, reading, usageSource)) return;
          if (event.limit && !event.limit.scope) usageReads.admitted(agent);
          publishUsage();
        };
        if (agent === 'claude') {
          claudeUsageEvents = Promise.allSettled([claudeUsageEvents, usageGate.refresh()])
            .then(([, check]) => {
              if (check.status === 'fulfilled') admit();
            })
            .catch(() => undefined);
        } else admit();
      }
      // Invalidate context readings when a child ends a turn, acquires a session, or reports readiness.
      if (['turnEnd', 'session', 'ready'].includes(event.kind)) {
        const affected = host.get(key)?.state().sessionId;
        if (affected) panel.invalidateContext(affected);
        if (event.kind === 'session' && event.previous && event.previous !== affected)
          panel.invalidateContext(event.previous);
        // A `/clear` moves the child to a new id, and the reply saved for the old one no longer describes it.
        if (agent === 'claude' && event.kind === 'session' && event.previous && event.previous !== event.sessionId)
          savedContext.forget(event.previous);
        // A `/clear` keeps a Remote Control connection, so its prompt box item follows the new id.
        if (event.kind === 'session' && event.previous && event.previous !== event.sessionId)
          panel.moveRemoteControl(event.previous, event.sessionId);
      }
      routeRemoteControlEvent(panel, host.get(key), event);
      if (event.kind === 'turnEnd') {
        const housekeeping = host.beginHousekeeping(key);
        const usageRead = agent
          ? (usageReads.resumeDeferred(agent, (attempt, operation) => readFrom(key, true, attempt, operation)) ??
            usageReads.run(agent, false, (_force, operation) => readFrom(key, false, undefined, operation)))
          : Promise.resolve();
        void Promise.allSettled([usageRead, readMcpFrom(key)]).then(() => host.settled(housekeeping));
      }
      // Ordinary catalogs retain provider fallback. Supplied commands belong to this child generation.
      if (agent && event.kind === 'ready') {
        publishCommands({
          agent,
          key,
          usageSource,
          commands: event.commands,
          commandScope: host.get(key)!.commandScope,
          commandOutcome: event.commandOutcome ?? 'success',
          complete: false,
        });
      }
      // Persist Claude's reported skills under its working directory. Sessions in that directory share the list, and identical lists cause no state write. A child under a launch policy reports a narrowed list, so it never changes the saved list.
      if (event.kind === 'skills' && !host.get(key)?.policy) {
        const cwd = host.get(key)?.cwd;
        const directory = cwd ? normalizeWorkspace(cwd) : null;
        if (directory && !sameSkillList(skillLists[directory], event.skills)) {
          skillLists = withDirectorySkills(skillLists, directory, event.skills);
          void context.workspaceState.update(SKILLS_KEY, skillLists);
          panel.setSkills(skillLists);
        }
      }
      if (event.kind === 'session') {
        const policy = host.get(key)?.policy ?? (event.previous ? policies.readSaved(event.previous) : undefined);
        const moved = policyMoves.get(key);
        if (moved?.successor === event.previous) policyMoves.set(key, { ...moved, successor: event.sessionId });
        if (policy) {
          try {
            policies.write(event.sessionId, policy);
            const child = host.get(key);
            if (agent === 'codex' && child && !child.state().exited) policies.confirmClear(key, event.sessionId, child);
          } catch (error) {
            if (agent !== 'claude') throw error;
            if (event.previous)
              policyMoves.set(key, {
                source: moved?.successor === event.previous ? moved.source : event.previous,
                successor: event.sessionId,
              });
            void vscode.window.showErrorMessage(
              `Arc: Session ${event.sessionId} did not save its read-only permissions. ${(error as Error).message}`,
            );
            return;
          }
        }
      }
      if (event.kind === 'sessionInitialized') {
        const policy = host.get(key)?.policy;
        if (policy) {
          try {
            if (!event.changed) policies.write(event.sessionId, policy);
            const child = host.get(key);
            if (child && !child.state().exited && policies.confirmClear(key, event.sessionId, child)) {
              const moved = policyMoves.get(key);
              policyMoves.delete(key);
              if (moved?.successor === event.sessionId) {
                compaction?.sessionMoved(moved.source);
                panel.noteSessionMoved(
                  moved.source,
                  event.sessionId,
                  agent ?? 'claude',
                  host.get(key)?.state().cwd ?? null,
                );
              }
            }
          } catch (error) {
            void vscode.window.showErrorMessage(
              `Arc: Session ${event.sessionId} did not save its read-only permissions. ${(error as Error).message}`,
            );
            return;
          }
        }
      }
      // Publish busy children by session ID. Exclude unnamed children so Stop never targets an unidentified session.
      publishHostedSessions();
      // Move panel ownership when the child reports a successor session. `/clear` leaves the previous transcript on disk.
      // Use the session event's ID. The earlier reset message names a different ID from the successor transcript.
      if (event.kind === 'session' && event.previous && event.previous !== event.sessionId && !policyMoves.has(key)) {
        compaction?.sessionMoved(event.previous);
        panel.noteSessionMoved(event.previous, event.sessionId, agent ?? 'claude', host.get(key)?.state().cwd ?? null);
      }
      if (event.kind === 'session' && event.effectiveMode) {
        panel.setCodexEffectiveMode(event.sessionId, event.effectiveMode);
      }
      if (event.kind === 'permissionMode') {
        panel.setClaudeEffectiveMode(event.sessionId, event.mode);
      }
      if (event.kind === 'turnEnd') {
        const state = host.get(key)?.state();
        const ended = state?.sessionId;
        if (ended) {
          // A zero-turn outcome is a locally answered command. Remove its pending card.
          if (event.outcome.turns === 0) {
            const clearFailure =
              event.outcome.status === 'ok'
                ? null
                : failedClearDelivery(agent ?? '', new Error(event.outcome.text)).reason;
            panel.noteLocalAnswer(ended, clearFailure, turnId);
          }
          panel.releaseDeliveredPromptAssets(ended, turnEndCompletesEveryPrompt(agent ?? ''), turnId);
          panel.flushQueue(ended, !state.exited && !state.busy);
          void compaction?.drain(ended);
          const child = host.get(key);
          if (child && agent === 'claude') contextSource.turnEnded(child);
        }
      }
      // Claude's idle report ends the prompts that joined a running turn.
      // An idle child releases the hold on reader prompts queued before an exit.
      if (event.kind === 'sessionState') {
        const state = host.get(key)?.state();
        if (state?.sessionId && !state.exited && event.state === 'idle') {
          for (const { turnId: settled, status } of event.settledOutcomes ?? [])
            panel.noteResponseEnded(
              state.sessionId,
              { status, text: '', costUsd: null, turns: null, deniedTools: [] },
              settled,
            );
          panel.releaseDeliveredPromptAssets(state.sessionId, false, event.settledTurnIds);
          panel.flushQueue(state.sessionId, !state.busy);
          void compaction?.drain(state.sessionId);
          const child = host.get(key);
          if (child) contextSource.idle(child);
        }
        return;
      }
      panel.refreshFromChild(event.kind, host.get(key)?.state().sessionId ?? null);
    },
    onBusyStop: hostedLink.onBusyStop,
    onStateChange: (state) => {
      if (state.exited && state.sessionId) void panel.recoverUnavailableAgentMessages(state.sessionId, true);
      if (state.sessionId) keepalive?.onStateChange(state.sessionId);
      idleCompaction?.onStateChange(state);
      // A pending command change returns early below, and an exit must end these cards either way.
      if (state.sessionId)
        for (const turnId of state.unansweredTurnIds ?? [])
          panel.noteResponseEnded(
            state.sessionId,
            { status: 'interrupted', text: '', costUsd: null, turns: null, deniedTools: [] },
            turnId,
          );
      panel.initialNamesChanged();
      if (state.exited) panel.onDispatchExit?.(state.key);
      if (state.exited) {
        policyMoves.delete(state.key);
        policies.forgetClear(state.key);
      }
      // Exit, retirement, archive retirement, and shutdown all end the child and its Remote Control.
      if (state.exited && state.sessionId) panel.noteRemoteControlOff(state.sessionId);
      if (state.exited) compaction?.childGone(state.key);
      else if (!state.busy && state.sessionId) void compaction?.drain(state.sessionId);
      if (commandStateChanges.delete(state.key)) {
        return;
      }
      const draftOwner = [...draftMcpKeys].find(([, key]) => key === state.key)?.[0];
      if (draftOwner && state.exited) panel.noteRemoteControlOff(draftOwner);
      if (draftOwner && state.busy && state.sessionId) panel.noteDraftSession(draftOwner, state.sessionId);
      updateAgentAffordance();
      if (!state.busy && !state.exited) {
        void usageReads
          .resumeDeferred(state.agent, (attempt, operation) => readFrom(state.key, true, attempt, operation))
          ?.catch(() => {});
      }
      publishHostedSessions();
      if (state.exited || state.sessionId) publishCommands();
      if (state.exited) {
        if (state.sessionId) panel.invalidateContext(state.sessionId);
        if (state.sessionId) {
          panel.releaseDeliveredPromptAssets(state.sessionId, true);
        }
        usageReads.failDeferred(
          state.agent,
          new Error(`${state.agent} usage refresh failed: the agent stopped before it could read usage`),
        );
      }
      if (!state.busy && !state.exited && state.sessionId) panel.flushAgentQueue(state.sessionId);
    },
  });
  const contextSource = new ClaudeContextSource<AgentSession>(
    new ClaudeContextReads(savedContext),
    host,
    (sessionId) => panel.contextGeneration(sessionId),
    (sessionId) => panel.readerWork(sessionId, true) === 'pending',
  );
  panel.onDispatchEvent = (key, event, submission) => {
    const child = host.get(key);
    if (child) dispatch.observe(child, event, submission);
  };
  panel.onDispatchExit = (key) => {
    const child = host.get(key);
    if (child) dispatch.exited(child);
  };
  panel.onDispatchEvidence = () => dispatch.reconcileAll();
  const activation = channel?.windowId;
  if (channel && activation) {
    const children = {
      find: (provider: 'claude' | 'codex', sessionId: string) => host.find(provider, sessionId),
      findToken: (token: string) => host.findByToken(token),
    };
    channel.setUnreadHandler((request) =>
      panel.readSessionRequest(request, (token) => currentTokenChild(children, token)),
    );
    const owner = new CompactHost<AgentSession>(
      activation,
      {
        ...children,
        withActivity: (child, work) => host.withActivity(child.key, work),
        readerWork: (sessionId) => panel.readerWork(sessionId, true),
        continuationWork: (sessionId) => panel.continuationWork(sessionId, true),
        authority: (provider, sessionId) => panel.continuationAuthority(provider, sessionId),
        source: (provider, sessionId) => panel.continuationSource(provider, sessionId),
        compacting: (provider, sessionId) => panel.noteAgentCompaction(provider, sessionId),
        automaticCompaction: (provider, sessionId, edge, itemId) =>
          panel.noteAutomaticCompaction(provider, sessionId, edge, itemId),
      },
      Date.now,
      context.storageUri
        ? new CompactStore(path.join(context.storageUri.fsPath, 'continuations'), activation)
        : undefined,
    );
    compaction = owner;
    panel.onReaderAction = (session, answer, carry) => owner.readerAction(session, answer, carry);
    panel.onReaderUnsent = (session) => owner.unsent(session);
    panel.onSessionRowsRefreshed = () => owner.sessionsRefreshed();
    channel.setCompactRequestHandler((request) => owner.handle(request));
    context.subscriptions.push({ dispose: () => owner.dispose() });
  }
  panel.onBackgroundWorkDetected = (session, commands, children) =>
    host.retainBackgroundWork(session.agent, session.sessionId, commands, children);
  panel.hostedBackground = (sessionId) => hostedBackgroundOf(host.states(), sessionId);
  panel.onArchivedSessionsChange = (sessions) => {
    compaction?.archived(sessions);
    const archived = new Set(sessions);
    for (const [draft, key] of draftMcpKeys) {
      const session = host.get(key)?.state().sessionId;
      if (sessions.has(draft) && session) archived.add(session);
    }
    host.setArchived(archived);
  };

  host.setArchived(panel.archivedSessions());
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (!change.affectsConfiguration('arc.agentIdleMinutes')) {
        return;
      }
      host.setIdleDuration(readSetting('agentIdleMinutes') * 60_000);
    }),
  );
  closeAgentChildren = () => {
    host.dispose();
    return host.closeCodexService();
  };
  context.subscriptions.push({ dispose: () => host.dispose() });
  context.subscriptions.push({
    dispose: () => {
      mcpSurfaceGeneration++;
      mcpRefreshes.dispose();
    },
  });

  const updateAgentAffordance = () => {
    const sources = new Map<string, string | null>();
    const sourceFor = (agent: string, session: string): string | null => {
      const key = JSON.stringify([agent, session]);
      if (!sources.has(key)) sources.set(key, panel.questionSource(agent, session));
      return sources.get(key)!;
    };
    const recovery = host.questionRecovery();
    for (const entry of recovery?.entries() ?? []) {
      const source = sourceFor(entry.agent, entry.session);
      if (source && !entry.source) {
        try {
          recovery?.bindSource(entry.identity, source);
        } catch {
          /* The source is bound once this window owns the question. */
        }
      }
    }
    if (recovery) questionEvidence.reconcile(recovery, sourceFor);
    const held = new Set<string>();
    const waiting = host.waiting(sourceFor, held);
    panel.setAsks(
      waiting.flatMap((entry) => {
        const session = entry.session;
        return session ? [{ session, ask: entry.ask }] : [];
      }),
      held,
    );
  };
  panel.onRecoveryOrigin = (origin) => {
    const recovery = recoveryFor(origin);
    if (recovery) host.setRecovery(recovery);
    updateAgentAffordance();
    return recovery !== undefined;
  };
  const apiErrorResumer = new ApiErrorResumer({
    // A dispatch in this window excludes its session when discovery lists no dispatching parent for it.
    candidates: () => panel.apiErrorCandidates().filter((candidate) => !dispatch.hasSession(candidate.session)),
    // The resumer shows the one notice for a refused resume, so the prompt path reports its failure text instead of showing it.
    deliver: async (candidate, text) => {
      let failure = '';
      const report = (message: string) => {
        failure = message;
      };
      const result = await panel.onSendPrompt?.(
        'claude',
        candidate.session,
        candidate.cwd,
        { text, assets: [] },
        undefined,
        undefined,
        report,
      );
      return { delivered: result?.delivered === true, reason: failure || 'Arc could not open the session.' };
    },
    notify: (_candidate, message) => void vscode.window.showWarningMessage(`Arc: ${message}`),
    now: () => Date.now(),
    schedule: (callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      return { dispose: () => clearTimeout(timer) };
    },
  });
  context.subscriptions.push({ dispose: () => apiErrorResumer.dispose() });
  const rowsRefreshed = panel.onSessionRowsRefreshed;
  panel.onSessionRowsRefreshed = () => {
    rowsRefreshed?.();
    updateAgentAffordance();
    void apiErrorResumer.check();
  };

  const workspaceCwd = (): string | null => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;

  // Describe the machine used by launch rules. `spawnCli` sets `ELECTRON_RUN_AS_NODE` so the editor binary runs the child as Node.
  const thisMachine = (): Machine => ({
    homeDir: os.homedir(),
    appData: process.env.APPDATA ?? '',
    pathEnv: process.env.PATH ?? process.env.Path ?? '',
    claudeExtensionDir: vscode.extensions.getExtension('anthropic.claude-code')?.extensionPath ?? '',
    codexExtensionDir: vscode.extensions.getExtension('openai.chatgpt')?.extensionPath ?? '',
    platform: process.platform,
    arch: process.arch,
    node: process.execPath,
    exists: (p: string) => fs.existsSync(p),
    // Keep this regular-file and POSIX permission check aligned with cli/src/run.ts and bundledsetup.ts.
    canExecute: (p: string) => {
      try {
        if (!fs.statSync(p).isFile()) {
          return false;
        }
        if (process.platform !== 'win32') {
          fs.accessSync(p, fs.constants.X_OK);
        }
        return true;
      } catch {
        return false;
      }
    },
    realPath: (p: string) => {
      try {
        return fs.realpathSync.native(p);
      } catch {
        return p;
      }
    },
  });

  let bundledTools: BundledTools | undefined;
  let toolProblem = '';
  try {
    if (vscode.env.remoteName)
      throw new Error(
        'Arc tool setup is unavailable in remote windows. Run setup in a local window on the execution host.',
      );
    bundledTools = new BundledTools(readToolPackage(path.join(context.extensionPath, 'dist')), toolRoot());
  } catch (error) {
    toolProblem = error instanceof Error ? error.message : String(error);
  }
  const snapshotStarts: ProcessStartSite = { recorder: panel, caller: 'snapshotSetup' };
  const snapshotRuntime = (runtime: string, environment?: NodeJS.ProcessEnv) =>
    probeToolRuntime(runtime, environment, snapshotStarts);
  snapshotOffer = new ClaudePluginOffer(
    {
      target: () => {
        if (
          !bundledTools ||
          vscode.env.remoteName ||
          !vscode.workspace.isTrusted ||
          process.env[MEASUREMENT_ENVIRONMENT.blockAgents] === '1'
        )
          return null;
        const cwd = workspaceCwd();
        if (!cwd) return null;
        const launch = claudeLaunch(readSetting('claudePath'), thisMachine());
        if (launch.problem) return null;
        try {
          return pluginTarget(cwd, claudeConfigHome(), launch, `${vscode.env.remoteName ?? 'local'}:${os.hostname()}`);
        } catch {
          return null;
        }
      },
      dismissed: (key) => context.globalState.get<boolean>(key) === true,
      dismiss: async (key) => {
        await context.globalState.update(key, true);
      },
      offer: async () =>
        vscode.window.showInformationMessage(
          'Install Claude hooks globally to capture file diffs for sessions started outside Arc?',
          'Install',
          'Not now',
        ),
      report: (message, error) => {
        if (error) void vscode.window.showErrorMessage(`Arc: ${message}`);
        else void vscode.window.showInformationMessage(`Arc: ${message}`);
      },
    },
    new ClaudePluginSetup(pluginRunner(pluginSpawn(snapshotStarts)), undefined, undefined, bundledTools, (env, cwd) =>
      resolveToolRuntime(env, cwd, process.platform, false, snapshotRuntime),
    ),
  );
  snapshotSetup = snapshotOffer;
  const refreshSnapshots = () => {
    const preparation = (privatePreparation = privateTools.refresh());
    void preparation.then(() => {
      if (preparation === privatePreparation) invalidatePreparedDefaults?.();
      releaseCollection.collect();
    });
    snapshotOffer?.invalidate();
  };
  context.subscriptions.push(
    registerCommand('arc.setupClaudeSnapshots', () => {
      if (toolProblem) return vscode.window.showErrorMessage(`Arc: ${toolProblem}`);
      return snapshotOffer?.check(true);
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(refreshSnapshots),
    vscode.workspace.onDidChangeWorkspaceFolders(refreshSnapshots),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(settingName('claudePath'))) refreshSnapshots();
    }),
    {
      dispose: () => {
        void snapshotOffer?.dispose();
      },
    },
  );

  // Permission mode keeps an agent-wide launch default and an accepted value per session.
  // Model and effort choices name one session and must not alter a sibling.
  const ASK_MODE_KEY = STORED_STATE_KEYS.askModes;
  // The palette command uses these agent-wide defaults. Session controls store their choices in the session settings book.
  const MODEL_KEY = STORED_STATE_KEYS.models;
  const EFFORT_KEY = STORED_STATE_KEYS.efforts;
  const SESSION_SETTINGS_KEY = STORED_STATE_KEYS.sessionSettings;
  const SKILLS_KEY = STORED_STATE_KEYS.claudeSkills;
  const stored = (key: string): Record<string, string> => context.workspaceState.get<Record<string, string>>(key) ?? {};
  const settingStore = sessionSettingStore(
    { ...(context.workspaceState.get<SessionSettingBook>(SESSION_SETTINGS_KEY) ?? {}) },
    (book) => context.workspaceState.update(SESSION_SETTINGS_KEY, book),
    sessionSettingsWrites,
  );
  const settingBook = settingStore.read;
  const persistSettingBook = settingStore.persist;
  const commitSessionSetting = settingStore.commit;
  const persistSessionSettings = (session: string, settings: ReturnType<typeof sessionSettings>): Promise<void> =>
    persistSettingBook(withSessionSettings(settingBook(), session, settings));
  function askModeFor(agent: string, session?: string): AskMode | undefined {
    const selected = session ? sessionSettings(settingBook(), session).permissionMode : undefined;
    return savedAskMode(agent, selected, stored(ASK_MODE_KEY)[agent]);
  }
  // An empty stored permission selects the agent default. Undefined means no stored permission names this session.
  function askValueFor(agent: string, session: string): string | undefined {
    const selected = sessionSettings(settingBook(), session).permissionMode;
    return storedAskValue(agent, selected, stored(ASK_MODE_KEY)[agent]);
  }
  // The fresh list checks a session's effort except on resume for an unlisted full Claude model ID. It checks any model
  // pick other than a full Claude model ID. For Claude it adds a name that a reading of the session's folder resolved.
  // Null keeps the choice without a check. That is the answer while no fresh list exists, and for an unlisted alias
  // until Claude has said what it resolves to.
  const sessionModelList = (agent: string, cwd: string | null, model: string): ModelList | null => {
    const list = models.get(agent);
    if (!list || agent !== 'claude') return list;
    if (panel.unresolvedName(cwd, model, list.models)) return null;
    return { ...list, models: [...panel.modelsFor(agent, cwd, [model], list.models)] };
  };
  const modelFor = (agent: string, session?: string, cwd: string | null = null): string => {
    if (session) {
      const { selectedModel } = sessionSettings(settingBook(), session);
      return sessionLaunchModel(agent, settingBook(), session, sessionModelList(agent, cwd, selectedModel));
    }
    return pickedModel(stored(MODEL_KEY)[agent] ?? '', models.get(agent));
  };
  const effortFor = (agent: string, session?: string, cwd: string | null = null, launch?: 'resume'): string => {
    if (!session) {
      return pickedEffort(stored(EFFORT_KEY)[agent] ?? '', models.get(agent), modelFor(agent));
    }
    const { selectedModel, selectedEffort, effortModel } = sessionSettings(settingBook(), session);
    const model = effortModel || selectedModel;
    const list = sessionModelList(agent, cwd, model);
    if (launch === 'resume' && agent === 'claude') {
      const selectedList = model === selectedModel ? list : sessionModelList(agent, cwd, selectedModel);
      if (selectedList && unlistedClaudeId(selectedList.models, selectedModel)) return selectedEffort;
    }
    return pickedEffort(selectedEffort, list, model);
  };

  // Publish next-turn session settings separately from the per-agent model catalogs.
  const publishPicks = () => {
    panel.setAskLevels(stored(ASK_MODE_KEY));
    panel.setModels(
      models.lists(),
      USAGE_AGENT_ORDER.filter((agent) => models.pending(agent)),
      codexModelsCache.read(),
    );
    panel.setPicks(settingBook());
  };
  panel.onSessionSettingsAdopted = async (session, settings) => {
    await persistSessionSettings(session, settings);
    publishPicks();
  };
  // A carried catalog belongs to the CLI path that answered it.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      const changed = USAGE_AGENT_ORDER.filter((agent) =>
        event.affectsConfiguration(settingName(agent === 'claude' ? 'claudePath' : 'codexPath')),
      );
      for (const agent of changed) models.dropCarried(agent);
      if (changed.length) publishPicks();
    }),
  );
  const setupProjects = new SetupProjects(
    nodeGitRunner(undefined, undefined, { recorder: panel, caller: 'setupProjects' }),
  );
  const setupStore = new ProjectSetupStore(context.globalState);
  panel.onDraftRemoteInput = (draft) => {
    reportFailures(async () => {
      const project = await setupProjects.resolve(draft.cwd);
      const entry = await setupStore.accept(project, draft.profile);
      if (project === panel.setupProject) panel.setRecentProfiles(entry.recents);
    });
  };
  let setupGeneration = 0;
  let setupRefresh: { folder: string | null; pending: Promise<void> } | null = null;
  const refreshSetups = (): Promise<void> => {
    const folder = workspaceCwd();
    if (setupRefresh?.folder === folder) return setupRefresh.pending;
    const generation = ++setupGeneration;
    panel.setSetupProject(null, `loading:${generation}`);
    const pending = (async () => {
      const project = await setupProjects.resolve(folder);
      try {
        const entry = await setupStore.read(project);
        if (generation !== setupGeneration) return;
        panel.setSetupProject(project, `project:${generation}`, entry);
      } catch (error) {
        if (generation !== setupGeneration) return;
        void vscode.window.showErrorMessage(
          `Arc: saved setups are unavailable. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
    setupRefresh = { folder, pending };
    void pending.then(() => {
      if (setupRefresh?.pending === pending) setupRefresh = null;
    });
    return pending;
  };
  panel.readPinnedSetups = async (project) => (await setupStore.read(project ?? null)).pins;
  panel.onSetupRefresh = () => void refreshSetups();
  panel.persistPinnedSetups = (setups, project) => setupStore.pins(project ?? null, setups);
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => void refreshSetups()));
  void refreshSetups();

  // Ordinary command catalogs survive child retirement within their executable configuration and working directory.
  //
  // Merged rather than rebuilt, and never emptied. A child that has stopped is dropped from
  // `host.states()`, and a menu that emptied with it would go quiet exactly when the reader
  // wants it: the command they are about to type is what starts the next child.
  const commandLists = new CommandCatalogs();
  // Restore each directory's persisted Claude skills at activation. An ordinary session's `init` message replaces the list for its directory.
  let skillLists: Record<string, readonly string[]> =
    context.workspaceState.get<Record<string, readonly string[]>>(SKILLS_KEY) ?? {};
  panel.setSkills(skillLists);
  const childPolicy = (key: string) => host.get(key)?.policy;
  const commandDiscovery = new CommandDiscovery();
  context.subscriptions.push(commandDiscovery);
  const commandConfigurations: Record<string, string> = {};
  let publishedCommandConfigurations = '';
  const publishCommands = (said?: CommandCatalogUpdate, expectedRevision?: number) => {
    const next = commandLists.publish(commandSources(host.states(), childPolicy), said, expectedRevision);
    const configurationKey = JSON.stringify(commandConfigurations);
    if (next || configurationKey !== publishedCommandConfigurations) {
      publishedCommandConfigurations = configurationKey;
      panel.setCommands(
        next ?? { ...commandLists.current() },
        commandLists.childCommands(host.states(), draftMcpKeys),
        { ...commandConfigurations },
      );
    }
  };

  // An explicit permission pick reaches every live child because it changes the agent configuration.
  // Removing Arc's override retires those children before the stored default becomes visible.
  // Store each accepted value so a retired session resumes with the same configuration.
  const setAskModeFor = async (agent: AgentName, mode: AskMode, session?: string): Promise<void> => {
    const liveTargets = host.states().filter((state) => state.agent === agent && !state.exited);
    const checkPolicies = () => {
      if (session && policies.readSaved(session)) refusePolicyChange(session);
      for (const state of host.states().filter((state) => state.agent === agent && !state.exited))
        if (host.get(state.key)?.policy || (state.sessionId && policies.readSaved(state.sessionId)))
          refusePolicyChange(state.sessionId ?? state.key);
    };
    checkPolicies();
    const invalidateTargets = () => {
      for (const state of liveTargets)
        if (state.sessionId) {
          compaction?.readerAction(state.sessionId);
          guardedSends.invalidate(state.sessionId);
        }
    };
    const applyMode = async (sessions: ReadonlyMap<string, AgentSession>): Promise<boolean> => {
      const targets = liveTargets.map((state) => ({
        session: state.sessionId,
        accept: async () => {
          const session = sessions.get(state.key);
          if (!session) {
            throw new Error('the agent session closed before the permission changed');
          }
          await session.setAskMode(mode);
        },
      }));
      if (session && !targets.some((target) => target.session === session)) {
        targets.push({ session, accept: async () => undefined });
      }
      await acceptedPermissionMode(
        settingBook,
        async (book) => {
          await persistSettingBook(book);
          publishPicks();
        },
        targets,
        mode.value,
      );
      return true;
    };
    const removingOverride = !mode.claude && !mode.codex;
    let accepted: boolean | null;
    if (removingOverride) {
      accepted = await host.withRetiringActivities(
        liveTargets.map((state) => state.key),
        async () => {
          checkPolicies();
          invalidateTargets();
          const sessionIds = new Set(liveTargets.map((state) => state.sessionId).filter((id) => id !== null));
          if (session) {
            sessionIds.add(session);
          }
          panel.clearEffectiveModes(agent, [...sessionIds]);
          let book = settingBook();
          for (const sessionId of sessionIds) {
            book = withSessionSettings(book, sessionId, {
              ...sessionSettings(book, sessionId),
              permissionMode: mode.value,
            });
          }
          await persistSettingBook(book);
          await context.workspaceState.update(ASK_MODE_KEY, { ...stored(ASK_MODE_KEY), [agent]: mode.value });
          publishPicks();
          return true;
        },
      );
    } else {
      accepted = await host.withActivities(
        liveTargets.map((state) => state.key),
        async (sessions) => {
          checkPolicies();
          invalidateTargets();
          await context.workspaceState.update(ASK_MODE_KEY, { ...stored(ASK_MODE_KEY), [agent]: mode.value });
          return await applyMode(sessions);
        },
      );
    }
    if (accepted === null) {
      throw new Error('an agent session closed before the permission changed');
    }
  };

  // The speed facts come from the saved settings, because the panel's copy can lag behind them.
  const claudeSpeedState = (session: string, cwd: string | null) =>
    panel.claudeSpeedState(session, sessionSettings(settingBook(), session), cwd);

  const heldModelPicks = new WeakMap<AgentSession, { previous: SessionSettingSelection }>();

  const setModelFor = async (agent: AgentName, session: string, model: string): Promise<void> => {
    panel.invalidateContext(session);
    const value = pickedModel(model, models.get(agent));
    const list = () => models.get(agent);
    const current = () => sessionSettings(settingBook(), session);
    const speed = () => claudeSpeedState(session, null);
    const leavingFast = () => agent === 'claude' && pickLeavesFast(speed(), value);
    const change = (live: boolean) => modelChange(agent, value, current().selectedEffort, list(), live);
    const save = async (fields: Partial<SessionSettingSelection>) => {
      const book = settingBook();
      await persistSettingBook(withSessionSettings(book, session, { ...sessionSettings(book, session), ...fields }));
      publishPicks();
    };
    const retire = (child: AgentSession) => host.retireSession(child.key);
    const applyLeavingFast = (
      child: AgentSession,
      restoreFast: boolean,
      send: () => Promise<void>,
      effort: () => Promise<void>,
    ) =>
      changeModelLeavingFast(
        (on) => child.setFastMode(on),
        () => retire(child),
        restoreFast,
        send,
        effort,
      );

    const hold = (child: AgentSession): Promise<void> | null => {
      const previous = heldModelPicks.get(child)?.previous ?? current();
      const pick = { previous };
      if (
        !child.holdModelChange((send) =>
          inSettingTurn(session, async () => {
            if (heldModelPicks.get(child) !== pick) return;
            heldModelPicks.delete(child);
            const state = child.state();
            if (state.exited || (state.sessionId && state.sessionId !== session)) return;

            let applied = false;
            try {
              const sendModel = () => send(value);
              const next = launchSpeed(speed(), value);
              if (state.fastMode && !next.fastMode) await applyLeavingFast(child, false, sendModel, async () => {});
              else await sendModel();
              applied = true;
              const decided = change(true);
              if (!decided.effort) await child.setEffort('');
              await save(decided.settings);
            } catch (error) {
              if (!applied && !child.state().exited) {
                const now = current();
                const next = speed();
                const catalog = list() ?? (next.models.length ? { models: [...next.models], readAt: 0 } : null);
                const model = panel.effortModelFor(session, previous) ?? previous.selectedModel;
                const allowed = model && catalog && pickedEffort(now.selectedEffort, catalog, model);
                const effort = allowed ? now : previous;
                const savedSpeed = { ...next, settings: { ...next.settings, childFast: undefined } };
                const speedChoice =
                  now.fastPickedAt === previous.fastPickedAt || pickLeavesFast(savedSpeed, previous.selectedModel)
                    ? previous
                    : now;
                await child.setEffort(effort.pendingEffort ?? '');
                const restoredFast = speedChoice.fastMode === true;
                const childFast = child.state().fastMode;
                if (error instanceof ControlRefused && childFast !== undefined && childFast !== restoredFast) {
                  await child.setFastMode(restoredFast).catch(() => void retire(child).catch(() => {}));
                }
                await save({
                  selectedModel: previous.selectedModel,
                  pendingModel: previous.pendingModel,
                  modelPickedAt: previous.modelPickedAt,
                  selectedEffort: effort.selectedEffort,
                  effortModel: allowed ? model : previous.effortModel,
                  pendingEffort: effort.pendingEffort,
                  fastMode: speedChoice.fastMode,
                  fastModel: speedChoice.fastModel,
                  fastPickedAt: speedChoice.fastPickedAt,
                });
              }
              reportFailures(async () => {
                throw error;
              });
              throw error;
            }
          }),
        )
      )
        return null;
      heldModelPicks.set(child, pick);
      // A held pick is also the next launch's settings. Keep the timestamp of the last explicit speed choice.
      return save({ ...change(false).settings, ...(leavingFast() ? { fastMode: false } : {}) }).catch((error) => {
        heldModelPicks.delete(child);
        throw error;
      });
    };

    const live = host.find(agent, session);
    if (live) {
      const held = hold(live);
      if (held) return await held;
      const handled = await host.withActivity(
        live.key,
        async (child) => {
          const held = hold(child);
          if (held) {
            await held;
            return true;
          }
          const leave = leavingFast();
          let deferred = false;
          let fields: Partial<SessionSettingSelection> = {};
          const send = async () => {
            // A prompt can start while the process leaves Fast.
            const held = hold(child);
            if (held) {
              deferred = true;
              await held;
            } else await child.setModel(value);
          };
          const effort = async () => {
            if (deferred) return;
            const decided = change(true);
            if (decided.tellChild) await child.setEffort(decided.effort);
            fields = decided.settings;
          };
          if (leave) {
            const fast = current().fastMode === true && child.state().fastMode === true;
            await applyLeavingFast(child, fast, send, effort);
          } else {
            await send();
            await effort();
          }
          if (!deferred) await save({ ...fields, ...(leave ? { fastMode: false, fastPickedAt: Date.now() } : {}) });
          return true;
        },
        { waitForRetirement: false },
      );
      if (handled) return;
    }
    await save({ ...change(false).settings, ...(leavingFast() ? { fastMode: false, fastPickedAt: Date.now() } : {}) });
  };

  const setEffortFor = async (
    agent: AgentName,
    session: string,
    effort: string,
    settledModel: string,
    cwd: string | null,
  ): Promise<void> => {
    // An earlier press can have changed the model, or failed to, after the reader pressed this effort.
    const held = sessionSettings(settingBook(), session);
    const live = host.find(agent, session);
    // Empty when the panel knows no catalog row for the model in use, which then takes no effort.
    const known = live && heldModelPicks.has(live) ? held.selectedModel : panel.effortModelFor(session, held);
    const model = known ?? settledModel;
    // The menu can show a list that Arc saved earlier, so the check reads the list that the menu shows.
    const rows = [...panel.modelsFor(agent, cwd, [held.selectedModel, model], models.lists()[agent] ?? [])];
    const value = known === '' ? '' : pickedEffort(effort, rows.length ? { models: rows, readAt: 0 } : null, model);
    if (effort && !value) throw new Error(effortRefusal(rows, model, effort));
    const update = {
      selectedEffort: value,
      // The next launch runs the picked model, which can differ from the running child's.
      effortModel: held.selectedModel || model,
      pendingEffort: value || null,
    };
    await acceptedSessionSettings(settingBook, persistSettingBook, session, update, async () => {
      if (live) {
        await host.withActivity(live.key, (session) => session.setEffort(value), { waitForRetirement: false });
      }
    });
    publishPicks();
  };

  // Apply MCP changes to every live child of the agent. The CLI owns persisted server settings.
  // Read status after each change. Toggle and reconnect acknowledgments do not establish whether a server connected.
  const setMcpFor = async (agent: AgentName, owner: string, cwd: string | null, value: string): Promise<void> => {
    // Resolve changes from the host's newest retained server list before starting a child.
    // Toggle direction follows retained status even if the displayed list awaits repaint.
    // Ignore a toggle for a server absent from the retained list.
    // `mcpview.ts` defines toggle direction and the failed servers eligible for reconnect.
    const changes: McpChange[] = [];
    if (value === MCP_RECONNECT) {
      for (const server of failedServers(mcp.get(owner) ?? [])) {
        changes.push({ serverName: server.name, enabled: null });
      }
    } else {
      const wanted = mcpToggleWanted(mcp.get(owner) ?? [], value);
      if (wanted === null) {
        return;
      }
      changes.push({ serverName: value, enabled: wanted });
    }
    if (!changes.length) {
      return;
    }
    const revision = mcp.change(owner);

    // Collect per-server failures while continuing the other changes.
    const failures: string[] = [];
    const live = host.states().filter((state) => state.agent === agent && !state.exited);
    const target = liveMcpTarget(live, owner, draftMcpKeys);
    if (target) {
      const keys = [target.state.key, ...live.filter((state) => state !== target.state).map((state) => state.key)];
      const generation = mcpSurfaceGeneration;
      const result = await host.changeMcp(keys, changes);
      if (!result) {
        throw new Error('an agent session closed before its servers changed');
      }
      failures.push(...result.failures);
      if (result.servers && noteMcp(owner, result.servers, revision, generation)) {
        publishMcp();
      }
    } else {
      // Use a separate child when no live MCP target exists. Its shutdown persists the CLI's server settings.
      const plan = cwd ? idlePlanFor(agent, cwd) : null;
      if (!plan) {
        const named = agentChoices().find((choice) => choice.agent === agent)?.label ?? agent;
        throw new Error(`${named} cannot be started in this folder, so its servers cannot be changed.`);
      }
      const generation = mcpSurfaceGeneration;
      const done = await askIdleMcpChange(plan, spawner, changes);
      if (done.servers && noteMcp(owner, done.servers, revision, generation)) {
        publishMcp();
      }
      failures.push(...done.failures);
      // Report a child-start refusal separately from individual server failures.
      if (done.refusal) {
        const named = agentChoices().find((choice) => choice.agent === agent)?.label ?? agent;
        throw new Error(`${named} could not be started, so its servers were not changed. ${done.refusal}`);
      }
    }
    // Deduplicate failure descriptions reported by multiple children.
    const said = [...new Set(failures)];
    if (said.length) {
      throw new Error(`these servers did not answer: ${said.join(', ')}`);
    }
  };

  // A model list and a running child both name the CLI file they came from.
  const launchNow = (agent: AgentName) => {
    const machine = thisMachine();
    const launch =
      agent === 'claude'
        ? claudeLaunch(readSetting('claudePath'), machine)
        : codexLaunch(readSetting('codexPath'), machine);
    return { ...launch, sessionSkills: sessionSkillSelection, cliFile: cliFile(machine, launch, workspaceCwd()) };
  };
  const modelReads = new ModelListReads(models, {
    file: (agent) => launchNow(agent as AgentName).cliFile,
    plan: (agent) => idlePlanFor(agent as AgentName, workspaceCwd() ?? usageCwd),
    ask: (plan) => askIdleModels(plan, spawner),
    readPath: cliPath,
    changed: () => invalidatePreparedDefaults?.(),
    // Activation checks each saved list before it publishes the first one.
    publish: () => {
      if (invalidatePreparedDefaults) publishPicks();
    },
  });
  // Every new agent child starts here, so a changed CLI file drops the older model list first.
  const launchFor = (agent: AgentName) => {
    const launch = launchNow(agent);
    modelReads.see(agent, launch.cliFile);
    return launch;
  };

  // Control-only plans use the same executable selection as live children.
  // Codex command discovery runs separately from account and model reads.
  const idlePlanFor = (agent: AgentName, cwd: string, discoverCommands = false): AgentPlan | null => {
    const launch = launchFor(agent);
    if (launch.problem) {
      return null;
    }
    const plan =
      agent === 'claude'
        ? claudeIdlePlan(launch, cwd)
        : codexIdlePlan(launch, { cwd, clientInfo: CLIENT_INFO, discoverCommands });
    commandConfigurations[agent] = plan.commandConfiguration;
    return plan;
  };

  for (const agent of USAGE_AGENT_ORDER) idlePlanFor(agent as AgentName, workspaceCwd() ?? '.');

  let defaultsRevision = 0;
  const defaultRequests = new Map<string, Promise<AppliedDefaults>>();
  // Applied defaults readings saved across runs. The panel draws a saved reading until the fresh read answers.
  const savedDefaults = new SavedDefaults(context.globalState, path);
  panel.savedDefaults = savedDefaults;
  let defaultsDisposed = false;
  const configWatches = new ConfigWatches({
    watch: (base, pattern, listener) => {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, pattern));
      const disposables = [
        watcher,
        watcher.onDidCreate((uri) => listener('create', uri.fsPath)),
        watcher.onDidChange((uri) => listener('change', uri.fsPath)),
        watcher.onDidDelete((uri) => listener('delete', uri.fsPath)),
      ];
      return {
        dispose() {
          for (const disposable of disposables) disposable.dispose();
        },
      };
    },
    isDirectory: (target) => fs.promises.stat(target).then((stats) => stats.isDirectory()),
    invalidate: () => invalidateDefaults(),
    path,
    ignoreCase: process.platform === 'win32' || process.platform === 'darwin',
  });
  panel.onWatchDefaults = (cwds) => {
    if (defaultsDisposed) return;
    const roots = new Set(cwds.map((cwd) => comparableFolder(cwd, path)));
    for (const key of defaultRequests.keys()) {
      const [defaults] = JSON.parse(key) as string[];
      if (!roots.has(defaultsKeyParts(defaults).folder)) defaultRequests.delete(key);
    }
    configWatches.update(cwds);
  };
  context.subscriptions.push({
    dispose() {
      defaultsDisposed = true;
      defaultsRevision++;
      defaultRequests.clear();
      configWatches.dispose();
      panel.onWatchDefaults = null;
    },
  });
  panel.onReadDefaults = (agent, cwd, model) => {
    if (defaultsDisposed) return;
    const revision = defaultsRevision;
    const key = JSON.stringify([defaultsKey(agent, cwd, model, path), revision]);
    let request = defaultRequests.get(key);
    if (!request) {
      request = (async () => {
        let preparation: Promise<void>;
        do {
          preparation = privatePreparation;
          await preparation;
        } while (preparation !== privatePreparation);
        const superseded = () =>
          defaultsDisposed || revision !== defaultsRevision || defaultRequests.get(key) !== request;
        if (superseded()) return unavailableDefaults('The agent could not report its settings.');
        const launch = launchFor(agent);
        // A changed CLI file starts a newer request.
        if (superseded()) return unavailableDefaults('The agent could not report its settings.');
        const plan =
          agent === 'claude'
            ? // A settings read needs no session plugins, and a refusal of them would end it.
              claudeIdlePlan({ ...launch, sessionSkills: undefined }, cwd, model)
            : codexIdlePlan(launch, { cwd, model, clientInfo: CLIENT_INFO, discoverCommands: false });
        return launch.problem
          ? Promise.resolve(unavailableDefaults('The agent could not report its settings.'))
          : askIdleDefaults(plan, spawner);
      })().catch(() => unavailableDefaults('The agent could not report its settings.'));
      defaultRequests.set(key, request);
    }
    void request.then((defaults) => {
      if (!defaultsDisposed && revision === defaultsRevision && defaultRequests.get(key) === request) {
        void savedDefaults.save(agent, cwd, model, defaults);
        panel.setAppliedDefaults(agent, cwd, model, defaults);
      }
    });
  };
  const invalidateDefaults = () => {
    defaultsRevision++;
    defaultRequests.clear();
    panel.clearAppliedDefaults();
  };
  invalidatePreparedDefaults = () => {
    if (!defaultsDisposed) invalidateDefaults();
  };
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      let changed = false;
      for (const agent of USAGE_AGENT_ORDER) {
        if (!event.affectsConfiguration(settingName(agent === 'claude' ? 'claudePath' : 'codexPath'))) continue;
        commandDiscovery.cancelAll((scope) => JSON.parse(scope)[0] === agent);
        delete commandConfigurations[agent];
        idlePlanFor(agent as AgentName, workspaceCwd() ?? '.');
        changed = true;
      }
      if (changed) {
        publishCommands();
        invalidateDefaults();
      }
    }),
  );
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(invalidateDefaults));
  const patterns = [
    new vscode.RelativePattern(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings*.json'),
    new vscode.RelativePattern(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'),
  ];
  for (const pattern of patterns) {
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    context.subscriptions.push(
      watcher,
      watcher.onDidChange(invalidateDefaults),
      watcher.onDidCreate(invalidateDefaults),
      watcher.onDidDelete(invalidateDefaults),
    );
  }

  // Read account usage and the model catalog after a live child ends a turn. These controls consume no model tokens.
  //
  // Automatic failures retain readings without adding explicit refresh feedback.
  const finishUsageRead = async (
    agent: AgentName,
    answer: AccountUsageRead,
    source: number,
    attempt?: number,
    operation?: number,
    failure = '',
    emptyIsSilent = true,
  ) => {
    if (agent === 'claude') await usageGate.refresh();
    const result = usage.finishRead(agent, answer, source, failure, emptyIsSilent);
    if (result.phase === 'success') {
      usageReads.admitted(agent);
      publishUsage();
    }
    usageReads.result(agent, attempt, result.phase, result.detail, operation);
    return result;
  };
  const canReadUsage = (agent: AgentName, account: UsageAccount): boolean =>
    usage.matchesAccount(agent, account) ||
    (agent === 'codex' &&
      account.key === null &&
      usage.matchesFolder(agent, account) &&
      (!usage.accountKey(agent) || usage.excluded(agent)));
  // `checked` tells that the caller already checked the agent's CLI file for this request.
  const readFrom = async (
    key: string,
    force: boolean,
    attempt?: number,
    operation?: number,
    checked = false,
  ): Promise<void> => {
    await host.withActivity(key, async (session) => {
      if (!checked) modelReads.check(session.agent);
      if (force && session.state().busy) {
        await usageReads.waitUntilIdle(session.agent, true, attempt, operation);
        return;
      }
      if (!usageReads.current(session.agent, attempt)) return;
      const { agent, usageSource: source } = session;
      const revisionAtStart = usageLogin.revision('codex');
      const currentLogin = () => agent !== 'codex' || revisionAtStart === usageLogin.revision('codex');
      let usageFailure = '';
      // The check of the newest login change reads again, so this reading's attempt goes to it. Without one, it ends here.
      const passToCheck = (failure = '') => {
        if (usageLogin.hasReader('codex')) usageReads.handOver(agent, operation);
        else usageReads.result(agent, attempt, failure ? 'failed' : 'empty', failure, operation);
      };
      const readAccount = async () => {
        if (agent === 'claude') await usageGate.refresh();
        const account = await session.usageIdentity();
        if (!currentLogin()) {
          passToCheck();
          return;
        }
        if (!canReadUsage(agent, account)) {
          const phase = usage.excluded(agent) ? 'excluded' : 'empty';
          usageReads.result(agent, attempt, phase, phase === 'empty' ? USAGE_OTHER_LOGIN : '', operation);
          return;
        }
        const liveSources = host
          .states()
          .filter((state) => state.agent === agent && !state.exited)
          .flatMap((state) => {
            const child = host.get(state.key)!;
            return child.usageAccount && canReadUsage(agent, child.usageAccount) ? [child.usageSource] : [];
          });
        const revision = usage.beginDiscovery(agent, source, liveSources);
        if (!revision) {
          if (force && operation !== undefined) await askAgent(agent, true, undefined, session.cwd, attempt, operation);
          else usageReads.result(agent, attempt, usage.excluded(agent) ? 'excluded' : 'empty', '', operation);
          return;
        }
        let discovered = false;
        try {
          const supported = await session.usageSupported(force);
          if (!currentLogin()) {
            passToCheck();
            return;
          }
          discovered = true;
          if (!usage.resolveDiscovery(agent, source, revision, supported)) {
            usageReads.result(agent, attempt, usage.excluded(agent) ? 'excluded' : 'empty', '', operation);
          } else if (!supported) {
            publishUsage();
            usageReads.result(agent, attempt, 'excluded', '', operation);
          } else if (agent === 'codex' && !usage.matchesAccount(agent, account) && force && operation !== undefined) {
            await askAgent(agent, true, undefined, session.cwd, attempt, operation);
          } else if (usageReads.reading(agent, attempt, operation)) {
            const answer = await session.rateLimits(force);
            if (!currentLogin()) {
              passToCheck();
              return;
            }
            await finishUsageRead(agent, answer, source, attempt, operation, '', false);
          } else {
            usageReads.result(agent, attempt, 'empty', '', operation);
          }
        } catch (error) {
          if (!currentLogin()) {
            passToCheck((error as Error).message);
            return;
          }
          if (!discovered) usage.resolveDiscovery(agent, source, revision, true);
          const failure = (error as Error).message;
          const result = await finishUsageRead(
            agent,
            { account, reading: null },
            source,
            attempt,
            operation,
            failure,
            false,
          );
          if (result.phase === 'failed') usageFailure = failure;
        }
      };
      await readAccount();
      // Pass the explicit refresh flag to the model catalog. It clears a previous silent failure so the reader can retry.
      // A child that started from an older CLI file cannot answer for the installed one.
      if (modelReads.wants(session.agent, Date.now(), force)) {
        if (modelReads.serves(session.agent, session.cliFile)) {
          const readPath = cliPath(session.agent);
          const list = await session.models().catch(() => null);
          modelReads.answer(session.agent, list, readPath, session.cliFile);
        } else void modelReads.read(session.agent);
      }
      if (force && usageFailure && attempt === undefined) {
        throw new Error(`${session.agent} usage refresh failed: ${usageFailure}`);
      }
    });
  };

  // Request MCP status afresh, including while startup is still settling its fields.
  // Turn-end requests refresh server status because server failures emit no unsolicited status event.
  // A null answer leaves the retained list unchanged. Claude can answer an empty array until its claude.ai
  // connectors load, so a settling request asks a newly started child again while its list is empty.
  // A turn-end request joins a settling read in flight, so it neither ends that read nor keeps its empty
  // answer, and otherwise asks once. Keep automatic failures silent and retain the previous server list.
  const readMcpFrom = async (
    key: string,
    owner?: string,
    settle = false,
    initialRevision?: number,
  ): Promise<boolean> => {
    const generation = mcpSurfaceGeneration;
    const state = host.get(key)?.state();
    const identity = owner ?? state?.sessionId;
    if (!identity || !state) {
      return false;
    }
    const revision = initialRevision ?? mcp.change(identity);
    const current = () => generation === mcpSurfaceGeneration && revision === mcp.revision(identity);
    const accepted = await host.withActivity(key, async (session) => {
      const codex = session.agent === 'codex';
      // A Codex child can open a different session while an earlier status request is pending.
      if (codex && (!current() || session.state().sessionId !== identity)) return false;
      // A returning selection needs a new request after leaving canceled its previous read.
      const fresh = codex && initialRevision !== undefined;
      try {
        const servers = await (codex || settle || session.mcpSettlingInFlight()
          ? host.settledMcpStatus(session, current, fresh)
          : session.mcpStatus());
        if (!servers || !noteMcp(identity, servers, revision, generation)) return false;
        publishMcp();
        return true;
      } catch {
        // Retain the previous server list on failure.
        return false;
      }
    });
    return accepted ?? false;
  };

  // Read idle MCP status in a separate child so slow servers cannot delay usage, model catalogs, or commands.
  // A missing answer leaves retained server state unchanged.
  const readIdleMcp = async (
    agent: AgentName,
    cwd: string,
    owner: string,
    revision: number,
    generation: number,
  ): Promise<boolean> => {
    if (generation !== mcpSurfaceGeneration || revision !== mcp.revision(owner)) {
      return false;
    }
    const plan = idlePlanFor(agent, cwd);
    if (!plan) {
      return false;
    }
    const servers = await askIdleMcp(plan, spawner, undefined, {
      current: () => generation === mcpSurfaceGeneration && revision === mcp.revision(owner),
    });
    if (!servers) {
      return false;
    }
    const accepted = noteMcp(owner, servers, revision, generation);
    if (accepted) {
      publishMcp();
    }
    return accepted;
  };

  // Command discovery does not wait for account admission or unrelated control replies.
  const discoverCommands = (agent: AgentName, cwd: string, force: boolean, owner: string): Promise<void> => {
    const plan = idlePlanFor(agent, cwd, true);
    if (!plan) return Promise.resolve();
    const scope = commandScope(agent, cwd, plan.commandConfiguration);
    return commandDiscovery.request(
      scope,
      async (signal) => {
        if (
          !force &&
          (scope in commandLists.current() ||
            host
              .states()
              .some(
                (state) =>
                  state.commandScope === scope &&
                  state.commandOutcome === 'success' &&
                  childPolicy(state.key) === undefined,
              ))
        ) {
          publishCommands();
          return 'success';
        }
        const revision = commandLists.revision(scope);
        const answers = await askIdle(plan, spawner, undefined, undefined, () => !signal.aborted, undefined, false, {
          controls: false,
          signal,
          onCommands: (commands, commandOutcome) => {
            if (!signal.aborted)
              publishCommands({ agent, commandScope: scope, commands, commandOutcome, complete: true }, revision);
          },
        });
        return answers.commandOutcome;
      },
      force,
      owner,
    );
  };

  // Refresh usage and models through a live or idle child. Explicit requests override freshness and silent failures.
  const askAgent = (
    agent: AgentName,
    force: boolean,
    mcpOwner?: string,
    mcpCwd?: string,
    attempt?: number,
    ownedOperation?: number,
    loginRead?: number,
  ): Promise<void> => {
    const commandCwd = mcpCwd ?? workspaceCwd();
    if (!force && commandCwd && loginRead === undefined)
      void discoverCommands(agent, commandCwd, false, mcpOwner ?? `workspace:${agent}`);
    const requestedMcpRevision = mcpOwner ? mcp.revision(mcpOwner) : 0;
    const requestedMcpGeneration = mcpSurfaceGeneration;
    if (loginRead !== undefined) usageLogin.noteReader('codex', loginRead);
    if (agent === 'codex' && (loginRead === undefined || loginRead === usageLogin.revision('codex'))) {
      // An attached Codex child can answer during a turn or while an account read waits.
      const live = host.states().filter((state) => state.agent === 'codex' && !state.exited);
      const target = liveMcpTarget(live, mcpOwner, draftMcpKeys);
      if (target) {
        const revision = mcp.beginInitialRead(target.owner, mcpOwner ? requestedMcpRevision : undefined, true);
        if (revision !== null) {
          void readMcpFrom(target.state.key, target.owner, true, revision).then((answered) =>
            mcp.finishInitialRead(target.owner, revision, answered),
          );
        }
      }
    }
    const requestOwner =
      loginRead === undefined ? (mcpOwner ? `${mcpOwner}:${requestedMcpRevision}` : '') : `login:${loginRead}`;
    return usageReads.run(
      agent,
      force,
      async (force, operation) => {
        const revisionAtStart = usageLogin.revision('codex');
        const loginMoved = () => agent === 'codex' && revisionAtStart !== usageLogin.revision('codex');
        const passToCheck = (failure = '') => {
          if (usageLogin.hasReader('codex')) usageReads.handOver(agent, operation);
          else usageReads.result(agent, attempt, failure ? 'failed' : 'empty', failure, operation);
        };
        if (loginRead !== undefined) usageReads.takeOver(agent, operation);
        // An outdated check holds the attempts passed to it, so it passes them on before it returns.
        if (loginRead !== undefined && loginRead !== usageLogin.revision('codex')) return passToCheck();
        const identifyCodex =
          agent === 'codex' && (loginRead !== undefined || (!usage.accountKey(agent) && !usage.excluded(agent)));
        const cwd = identifyCodex ? (workspaceCwd() ?? usageCwd) : (mcpCwd ?? workspaceCwd());
        if (!cwd) {
          usageReads.result(agent, attempt, 'failed', 'Open a workspace folder before reading usage.', operation);
          return;
        }
        const now = Date.now();
        // Evaluate both freshness checks. Each clears its silent mark on an explicit refresh, so short-circuiting would leave one marked silent.
        const wantUsage = usage.toAsk([agent], now, force).length > 0;
        // The CLI file is checked before any wait for a busy session, so a list from an older file is not shown meanwhile.
        modelReads.check(agent);
        const wantModels = modelReads.wants(agent, now, force);
        // Request initial server status independently of usage and catalogs. Missing answers remain eligible for retry. The initial-read gate prevents duplicate requests.
        const live = host.states().filter((s) => s.agent === agent && !s.exited);
        const mcpTarget = liveMcpTarget(live, mcpOwner, draftMcpKeys);
        const mcpLive = mcpTarget?.state;
        const resolvedMcpOwner = mcpOwner ?? mcpTarget?.owner;
        const attachedCodex = agent === 'codex' && Boolean(mcpLive);
        const wantMcp = Boolean(resolvedMcpOwner && !attachedCodex && mcp.needsInitialRead(resolvedMcpOwner));
        if (loginRead === undefined && !wantUsage && !wantModels && !wantMcp) {
          return;
        }
        if (agent === 'claude') await usageGate.refresh();
        const claudeKeyAtStart = usage.accountKey('claude');
        const eligibleLive = identifyCodex
          ? []
          : live.filter((state) => {
              const account = host.get(state.key)!.usageAccount;
              return account && canReadUsage(agent, account);
            });
        const liveSources = eligibleLive.map((state) => host.get(state.key)!.usageSource);
        const idleCandidates = eligibleLive.filter(
          (state) => !state.busy && usage.canDiscover(agent, host.get(state.key)!.usageSource, liveSources),
        );
        const eligibleIdle = idleCandidates.sort((left, right) =>
          agent === 'codex' ? host.get(right.key)!.usageSource - host.get(left.key)!.usageSource : 0,
        );
        const idleLive = mcpOwner
          ? mcpLive?.busy
            ? undefined
            : mcpLive && eligibleIdle.includes(mcpLive)
              ? mcpLive
              : eligibleIdle[0]
          : eligibleIdle[0];
        // Account reads use an idle child. All-busy requests wait without changing active authentication.
        if (
          !identifyCodex &&
          eligibleLive.length &&
          !idleLive &&
          (eligibleLive.every((state) => state.busy) || (mcpOwner && mcpLive?.busy))
        ) {
          const waiting = usageReads.waitUntilIdle(agent, force, attempt, operation);
          if (waiting) {
            await waiting;
          }
          return;
        }
        let refreshFailure: Error | null = null;
        let initialMcpRevision: number | null = null;
        // The file of the child that a failed read used.
        let readFile = idleLive ? host.get(idleLive.key)?.cliFile : null;
        const readPath = cliPath(agent);
        // A child that this request did not ask for models can still return a list. A missing list is then no failed read.
        const answerModels = (list: ModelList | null, file: CliFile | null | undefined) => {
          if (list || wantModels) modelReads.answer(agent, list, readPath, file);
        };
        try {
          if (idleLive) {
            // Reuse a live child's command catalog. MCP status still requires a request, and a missing answer keeps the initial-read gate open.
            publishCommands();
            if (wantMcp && resolvedMcpOwner) {
              // An idle child runs without the session's launch policy. Claude's policy restricts MCP configuration and skills.
              // Codex's policy changes only the approval policy, the approvals reviewer, and the sandbox.
              if (mcpLive) {
                void readMcpFrom(mcpLive.key, resolvedMcpOwner, true);
              } else {
                const revision = mcp.beginInitialRead(resolvedMcpOwner, requestedMcpRevision);
                if (revision !== null) {
                  void readIdleMcp(agent, mcpCwd ?? cwd, resolvedMcpOwner, revision, requestedMcpGeneration).then(
                    (answered) => mcp.finishInitialRead(resolvedMcpOwner, revision, answered),
                  );
                }
              }
            }
            if (idleLive) {
              await readFrom(idleLive.key, force, attempt, operation, true);
            }
            return;
          }
          if (loginRead === undefined && !wantUsage && !wantModels && wantMcp && resolvedMcpOwner) {
            const revision = mcp.beginInitialRead(resolvedMcpOwner, requestedMcpRevision);
            if (revision !== null) {
              void readIdleMcp(agent, mcpCwd ?? cwd, resolvedMcpOwner, revision, requestedMcpGeneration).then(
                (answered) => mcp.finishInitialRead(resolvedMcpOwner, revision, answered),
              );
            }
            return;
          }
          const accountCwd =
            usageConfig(agent, cwd, process.env).folder === usageConfigs[agent].folder ? cwd : usageCwd;
          const plan = idlePlanFor(agent, wantUsage || loginRead !== undefined ? accountCwd : cwd);
          if (!plan) {
            usageReads.result(
              agent,
              attempt,
              'failed',
              'The agent could not start to read usage. Check its executable setting.',
              operation,
            );
            if (resolvedMcpOwner && !attachedCodex) {
              const revision = mcp.beginInitialRead(resolvedMcpOwner, requestedMcpRevision);
              if (revision !== null) {
                mcp.noteSilent(resolvedMcpOwner, revision);
              }
            }
            usage.noteSilent(agent);
            answerModels(null, null);
            return;
          }
          readFile = plan.cliFile;
          initialMcpRevision =
            wantMcp && resolvedMcpOwner ? mcp.beginInitialRead(resolvedMcpOwner, requestedMcpRevision) : null;
          if (!usageReads.current(agent, attempt)) return;
          let source = 0;
          let revision = 0;
          const answers = await askIdle(
            plan,
            spawner,
            undefined,
            async (reading, failure, account) => {
              if (loginMoved()) {
                passToCheck(failure);
                return;
              }
              // A check reports why it failed. Figures without a login are not those of another login.
              if (
                loginRead !== undefined &&
                usage.accountKey(agent) &&
                (account.key === null || (failure && !usage.matchesAccount(agent, account)))
              ) {
                const phase = failure ? 'failed' : 'empty';
                const empty = account.refusal === 'other' ? USAGE_OTHER_LOGIN : USAGE_NOT_RETURNED;
                usageReads.result(agent, attempt, phase, failure || empty, operation);
                return;
              }
              await finishUsageRead(agent, { account, reading }, source, attempt, operation, failure);
            },
            () => usageReads.current(agent, attempt),
            (supported, discoveredSource, account, confirmed = true) => {
              source = discoveredSource;
              if (loginMoved()) {
                passToCheck();
                return false;
              }
              if (agent === 'codex' && !usage.matchesFolder(agent, account) && !usage.matchesAccount(agent, account)) {
                usageReads.result(agent, attempt, 'empty', USAGE_OTHER_LOGIN, operation);
                return false;
              }
              if (supported === null) {
                revision = usage.beginDiscovery(agent, source);
                if (!revision) usageReads.result(agent, attempt, 'excluded', '', operation);
                return revision !== 0;
              }
              if (!usage.resolveDiscovery(agent, source, revision, supported)) {
                usageReads.result(agent, attempt, 'excluded', '', operation);
                return false;
              }
              const accountChanged =
                agent === 'codex' &&
                confirmed &&
                usage.matchesFolder(agent, account) &&
                usage.setAccount(agent, supported ? account.key : null);
              if (accountChanged) {
                sharedUsageWindow?.panelFocus();
                revision = usage.beginDiscovery(agent, source);
                usage.resolveDiscovery(agent, source, revision, supported);
              }
              if (!supported) {
                publishUsage();
                usageReads.result(agent, attempt, 'excluded', '', operation);
                return false;
              }
              if (accountChanged) publishUsage();
              const reading = usageReads.reading(agent, attempt, operation);
              if (!reading) usageReads.result(agent, attempt, 'empty', '', operation);
              return reading;
            },
            force,
          );
          answerModels(answers.models, plan.cliFile);
          if (force && answers.usageFailure && attempt === undefined) {
            refreshFailure = new Error(`${agent} usage refresh failed: ${answers.usageFailure}`);
          }
          // Start MCP status separately without delaying publication of the other control answers.
          if (resolvedMcpOwner && initialMcpRevision !== null) {
            const revision = initialMcpRevision;
            void readIdleMcp(agent, mcpCwd ?? cwd, resolvedMcpOwner, revision, requestedMcpGeneration).then(
              (answered) => mcp.finishInitialRead(resolvedMcpOwner, revision, answered),
            );
          }
        } catch (error) {
          if (loginMoved()) passToCheck((error as Error).message);
          else usageReads.result(agent, attempt, 'failed', (error as Error).message, operation);
          // Mark failed control reads silent to avoid repeated automatic process starts. Explicit refresh requests clear usage and model silent marks.
          if (resolvedMcpOwner && initialMcpRevision !== null) {
            mcp.noteSilent(resolvedMcpOwner, initialMcpRevision);
          }
          if (agent === 'claude') await usageGate.refresh();
          if (
            agent === 'claude'
              ? usage.accountKey(agent) === claudeKeyAtStart
              : revisionAtStart === usageLogin.revision('codex')
          )
            usage.noteSilent(agent);
          answerModels(null, readFile);
          if (force && attempt === undefined) {
            refreshFailure = error as Error;
          }
        }
        if (refreshFailure) {
          throw refreshFailure;
        }
      },
      requestOwner,
      attempt,
      ownedOperation,
    );
  };

  const sharedWindow = new SharedUsageWindow(new SharedUsageFile(arcHome()), usage, {
    configs: {
      claude: usageConfigs.claude.override ?? usageConfigs.claude.folder,
      codex: usageConfigs.codex.override ?? usageConfigs.codex.folder,
    },
    login: usageLogin,
    publication: usagePublication,
    queue: usageReads,
    codex: { plan: () => idlePlanFor('codex', usageCwd), spawner },
  });
  sharedUsageWindow = sharedWindow;
  stopSharedUsage = () => sharedWindow.closed();
  panel.onUsagePanelFocus = () => sharedWindow.panelFocus();
  context.subscriptions.push(
    sharedWindow,
    vscode.window.onDidChangeWindowState(({ focused }) => sharedWindow.focus(focused)),
  );
  sharedWindow.focus(vscode.window.state.focused);
  sharedWindow.visibility(usagePanelVisible);

  const claudeLoginChanged = () => void usageLogin.run('claude', () => usageGate.refresh(true));
  const codexLoginChanged = () => {
    usage.resetDiscovery('codex');
    void usageLogin.run('codex', async (revision) => {
      if (usage.accountKey('codex') || usage.currentUsage('codex')) {
        await askAgent('codex', false, undefined, undefined, undefined, undefined, revision);
      }
    });
  };
  for (const [file, changed] of [
    [usageConfigs.claude.file, claudeLoginChanged],
    [usageConfigs.codex.file, codexLoginChanged],
  ] as const) {
    const observed = (current: fs.Stats, previous: fs.Stats) => {
      if (current.nlink || previous.nlink) changed();
    };
    fs.watchFile(file, { persistent: false, interval: 1000 }, observed);
    context.subscriptions.push({ dispose: () => fs.unwatchFile(file, observed) });
  }

  const refreshUsage = (
    only: string | null,
    force: boolean,
    mcpOwner?: string,
    mcpAgent?: string,
    mcpCwd?: string,
  ): void => {
    const agents = only ? [only] : USAGE_AGENT_ORDER;
    if (force) {
      for (const agent of agents) {
        const selected = only === agent || (!only && mcpAgent === agent);
        const cwd = (selected ? mcpCwd : undefined) ?? workspaceCwd();
        if (cwd)
          void discoverCommands(
            agent as AgentName,
            cwd,
            true,
            (selected ? mcpOwner : undefined) ?? `workspace:${agent}`,
          );
      }
    }
    const attempt = force ? usageReads.begin(agents) : undefined;
    if (attempt === null) return;
    for (const agent of agents) {
      const ownsMcp = !force && (only === agent || (!only && mcpAgent === agent));
      const read = () =>
        askAgent(agent as AgentName, force, ownsMcp ? mcpOwner : undefined, ownsMcp ? mcpCwd : undefined, attempt);
      if (force) {
        void read().catch((error: Error) => usageReads.result(agent, attempt, 'failed', error.message));
      } else {
        void read();
      }
    }
  };

  // Guarded follow-up ownership for this activation. The panel host reaches the same policy through its
  // read facts and reader intervention ports, which are assigned beside its other callbacks.
  const guardedSends = new GuardedSends<AgentSession>(channel?.hostId ?? '', (owner) =>
    host.find(owner.child.agent, owner.worker),
  );
  Object.assign(panel, guardedPanelPorts(guardedSends));
  panel.installGuardedFacts?.(
    guardedFactsWithCompaction(
      (sessionId) => panel.guardedTargetFacts(sessionId),
      (sessionId) => compaction?.requests.waitingSessions().includes(sessionId) ?? false,
    ),
  );
  // A guarded write registers its submission like ordinary delivery, so a deferred compaction its turn requests binds.
  const guardedPort = guardedDeliveryPort(guardedSends, host, activeWriterFailure, randomUUID, (child, turnId) =>
    compaction?.submitted(child, turnId, 'followup'),
  );
  // Read Codex context from the panel's source. Read Claude context only through the current live child for this session.
  panel.savedClaudeContext = savedContext;
  panel.contextSource = (agent, sessionId) => {
    if (agent === 'codex') return panel.codexContextSource(sessionId);
    if (agent !== 'claude') return null;
    const child = host.find(agent, sessionId);
    if (!child) return null;
    return {
      id: child.key,
      current: () => host.find(agent, sessionId) === child && !child.state().exited,
      read: () => contextSource.read(child, sessionId),
    };
  };
  panel.onSendPrompt = async (
    agent,
    sessionId,
    cwd,
    prompt,
    onSubmitted,
    guarded?: GuardedDelivery,
    report?: (message: string) => void,
  ): Promise<PromptDelivery & { guarded?: GuardedSendResult }> => {
    if (guarded) {
      // Guarded delivery mode. It requires the recorded child and never reopens, resumes, forks, or shows a dialog.
      // It writes only the requested text, with no attachments, comments, or prompt history.
      // Structured results replace failure classification and recovery dialogs after attempted input.
      const result = await runGuardedSend(guardedSends, { ...guarded, prompt: prompt.text }, guardedPort).finally(() =>
        panel.refreshFrom('guarded-send'),
      );
      return { delivered: result.status === 'accepted', reason: result.reason, guarded: result };
    }
    let unopened = 'no agent session could be opened';
    try {
      const turnId = await withExistingSessionActivity(
        agent as AgentName,
        sessionId,
        cwd,
        async (session) => {
          validateResolvedPromptAssets(prompt.assets);
          // Retain prompt text until the child accepts the turn. The returned promise reports protocol refusals to the retained card.
          return await promptAsReader(
            compaction,
            session,
            async (submitted, received) => {
              if (panel.promptStopped(prompt)) throw new Error(PROMPT_STOPPED);
              return session.prompt(
                readerPrompt(compaction, sessionId, prompt),
                submitted,
                recoveryPrompts.get(prompt),
                (turnId) => {
                  received(turnId);
                  panel.notePromptRead(turnId);
                },
              );
            },
            (turnId) => onSubmitted?.(session.state().sessionId ?? sessionId, turnId),
          );
        },
        report,
        (reason) => {
          unopened = reason;
        },
      );
      if (turnId === null) {
        return failedPromptDelivery(agent, new Error(unopened));
      }
      panel.refreshFrom('prompt-sent');
      return { delivered: true, reason: '', turnId };
    } catch (error) {
      if (activeWriterFailure(error)) guardedSends.noteWriterConflict(sessionId);
      if (agent === 'codex' && activeWriterFailure(error)) {
        const action = 'Fork and continue in Arc';
        const picked = await vscode.window.showWarningMessage(
          'Codex is still open in another client. Arc cannot write to the same ' +
            'session while that client owns it. Fork its saved history into a new ' +
            'Arc session and send this prompt there?',
          action,
        );
        if (picked === action) {
          try {
            let unforked = 'no continuation session could be opened';
            const forkedSession = await forkCodexSession(sessionId, cwd, (reason) => {
              unforked = reason;
            });
            if (!forkedSession) {
              return failedPromptDelivery(agent, new Error(unforked));
            }
            validateResolvedPromptAssets(prompt.assets);
            const continued = forkedSession.state().sessionId;
            if (!continued) {
              return failedPromptDelivery(agent, new Error('Codex did not name the continuation session'));
            }
            const turnId = await withStartedSessionActivity(
              forkedSession,
              (live) =>
                promptAsReader(
                  compaction,
                  live,
                  async (submitted, received) => {
                    if (panel.promptStopped(prompt)) throw new Error(PROMPT_STOPPED);
                    return live.prompt(prompt, submitted, recoveryPrompts.get(prompt), received);
                  },
                  (turnId) => onSubmitted?.(continued, turnId),
                ),
              existingSessionPlan('codex', continued, cwd!),
            );
            panel.refreshFrom('fork-sent');
            return { delivered: true, reason: '', session: continued, turnId };
          } catch (forkError) {
            const failed = failedPromptDelivery(agent, forkError);
            if (!failed.stopped)
              void vscode.window.showErrorMessage(
                `Arc: ${failed.uncertain ? failed.reason : (forkError as Error).message}`,
              );
            return failed;
          }
        }
      }
      const failed = failedPromptDelivery(agent, error);
      const message = failed.uncertain ? failed.reason : (error as Error).message;
      if (report) report(message);
      else if (!failed.stopped) void vscode.window.showErrorMessage(`Arc: ${message}`);
      return failed;
    }
  };
  // Claude sends its compact command through the prompt transport. Codex uses a native control request.
  // Claude's command carries its instructions. Both providers keep comments and files separate.
  panel.onCompact = async (agent, session, cwd, reader, text) => {
    try {
      const outcome = await withExistingSessionActivity(agent as AgentName, session, cwd, (child) =>
        child.compactForReader(reader, text),
      );
      if (outcome === null) {
        if (reader.signal.aborted) return { delivered: false, reason: '', outcome: 'canceled' };
        return { delivered: false, reason: 'No agent session could be opened for compaction.' };
      }
      return { delivered: outcome === 'completed', reason: '', outcome };
    } catch (error) {
      if (reader.signal.aborted && !(error instanceof CompactionFailed))
        return { delivered: false, reason: '', outcome: 'unknown' };
      // Use the same delivery reason in the retained card and the editor error notice.
      const delivery = failedCompactionDelivery(agent, error);
      void vscode.window.showErrorMessage(`Arc: ${delivery.reason}`);
      return delivery;
    }
  };
  panel.onClear = async (agent, session, cwd, name) => {
    const stops = panel.stopCount(session);
    try {
      host.questionRecovery()?.closeSession(session);
      const result = await withExistingSessionActivity(agent as AgentName, session, cwd, async (live) => {
        // Stop came while the process opened.
        if (panel.stopCount(session) !== stops) throw new Error(PROMPT_STOPPED);
        const policy = live.policy ?? policies.readSaved(session);
        let token: string | undefined;
        let attempted = false;
        try {
          const turnId = await live.clear(
            name,
            policy
              ? () => {
                  if (host.get(live.key) !== live || live.state().exited)
                    throw new Error('The session is no longer running.');
                  token = policies.prepareClear(live.key, session, live);
                }
              : undefined,
            () => {
              attempted = true;
            },
          );
          return { turnId, session: live.state().sessionId, policy };
        } catch (error) {
          if (token && !attempted && host.get(live.key) === live && !live.state().exited)
            policies.cancelClear(live.key, token, live);
          throw error;
        }
      });
      if (!result || !result.session) {
        return { delivered: false, reason: 'No agent session could be opened for clearing.' };
      }
      await savePolicy(result.session, result.policy);
      panel.refreshFrom('clear');
      return { delivered: true, reason: '', turnId: result.turnId, session: result.session };
    } catch (error) {
      if (promptWasStopped(error)) return { delivered: false, reason: '', stopped: true };
      const delivery = failedClearDelivery(agent, error);
      void vscode.window.showErrorMessage(`Arc: ${delivery.reason}`);
      return delivery;
    }
  };
  const acceptedDrafts = new Set<string>();
  panel.onSendDraftPrompt = async (draft, prompt, onSubmitted, start?: GuardedStartContext) => {
    const acceptedProject = setupProjects.resolve(draft.cwd);
    let accepted: { session: string; turnId: number } | null = null;
    try {
      // Only a start that carries a requester echoes user messages, because guarded follow-ups use the echo as a receipt.
      const liveSession = await startFreshSession(draft, !!start?.requester);
      if (start?.launchId) dispatch.register(start.launchId, liveSession, prompt.text);
      validateResolvedPromptAssets(prompt.assets);
      let prompted: AgentSession | null = null;
      const turnId = await withStartedSessionActivity(
        liveSession,
        async (live) => {
          prompted = live;
          const knownId = live.state().sessionId;
          if (knownId) await savePolicy(knownId, draft.policy);
          const turnId = await promptAsReader(
            compaction,
            live,
            async (submitted, received) => {
              if (panel.promptStopped(prompt)) throw new Error(PROMPT_STOPPED);
              return live.prompt(prompt, submitted, undefined, (turnId) => {
                received(turnId);
                if (!start) panel.notePromptRead(turnId);
              });
            },
            (turnId) => {
              if (start?.launchId) dispatch.submitted(start.launchId, turnId);
              const session = live.state().sessionId;
              onSubmitted?.(session ?? '', turnId);
            },
          );
          const session = live.state().sessionId;
          if (session) accepted = { session, turnId };
          if (start?.launchId) dispatch.accepted(start.launchId, live.nativeTurnIdentity(turnId));
          acceptedDrafts.add(live.key);
          return turnId;
        },
        resumePlanForDraft(draft, () => liveSession.state().sessionId),
      );
      host.cancelSessionRetirement(liveSession.key);
      // The association is recorded with the actual child before any asynchronous metadata save.
      if (start) recordGuardedStart(guardedSends, start, liveSession, prompted);
      draftMcpKeys.delete(draft.draftId);
      mcpRefreshes.cancel(draft.draftId);
      const sessionId = liveSession.state().sessionId;
      if (!sessionId) {
        return failedPromptDelivery(draft.profile.agent, new Error('the agent did not name its new session'));
      }
      await savePolicy(sessionId, draft.policy);
      accepted = { session: sessionId, turnId };
      const project = await acceptedProject;
      const entry = await setupStore.accept(project, draft.profile);
      if (project === panel.setupProject) panel.setRecentProfiles(entry.recents);
      panel.refreshFrom('session-started');
      return { delivered: true, reason: '', session: sessionId, turnId };
    } catch (error) {
      if (accepted)
        return {
          delivered: true,
          reason: `The session accepted its prompt, but its setup was not saved. ${(error as Error).message}`,
          ...accepted,
        };
      if (start?.launchId) dispatch.unavailable(start.launchId);
      // `arc start` sets `start`, and its caller reads the reason alone.
      const failed = failedPromptDelivery(draft.profile.agent, error, start ? START_CAUSE_LIMIT : undefined);
      if (!failed.stopped)
        void vscode.window.showErrorMessage(`Arc: ${failed.uncertain ? failed.reason : (error as Error).message}`);
      return failed;
    }
  };
  // The turn in the session the composer is aimed at, or its background subagents, and no other. Stopping every
  // busy child would stop work the reader was not looking at and did not ask to stop.
  panel.onStopTurn = (agent, sessionId) =>
    reportFailures(async () => {
      const mine = busyInSession(host.states(), agent, sessionId);
      for (const state of mine) {
        const liveSession = host.get(state.key);
        if (!liveSession) {
          continue;
        }
        const canceled = new Set<number>();
        const stopped = await liveSession.interrupt((turnId) => {
          canceled.add(turnId);
          panel.notePromptCanceled(sessionId, turnId);
        });
        // Prompts sent after this Stop keep their files and stay open to the next one.
        const ended = stopped.filter((turnId) => !canceled.has(turnId));
        for (const turnId of ended)
          panel.noteResponseEnded(
            sessionId,
            { status: 'interrupted', text: '', costUsd: null, turns: null, deniedTools: [] },
            turnId,
          );
        panel.releaseDeliveredPromptAssets(sessionId, false, ended);
      }
    });
  panel.setRefreshUsageHandler((agent, force, owner, ownerAgent, ownerCwd) =>
    refreshUsage(agent, force, owner, ownerAgent, ownerCwd),
  );
  panel.onTurnsFinished = (agents) => {
    for (const agent of agents) {
      refreshUsage(agent, false);
    }
  };

  // Track the owner of the open Servers control. The callback requests status for that owner without waiting for unrelated usage reads.
  let activeMcpOwner: string | null = null;
  panel.onPanelCommand = (owner, agent, control, draft, cwd) =>
    reportFailures(async () => {
      if (control !== 'mcp') {
        return;
      }
      const which = agent as AgentName;
      if (draft && which === 'claude') {
        const key = freshHostKey('claude', draft.draftId);
        draftMcpKeys.set(draft.draftId, key);
        const revision = mcp.change(owner);
        const generation = mcpSurfaceGeneration;
        const plan = freshPlanForDraft(draft);
        await openDraftMcp(
          host,
          key,
          plan,
          mcpRefreshes,
          owner,
          (servers) => {
            const accepted = noteMcp(owner, servers, revision, generation);
            if (accepted) {
              publishMcp();
            }
            return accepted;
          },
          () => generation === mcpSurfaceGeneration && revision === mcp.revision(owner),
        );
        return;
      }
      if (draft) {
        return;
      }
      const candidates = host
        .states()
        .filter((state) => state.agent === which && !state.exited && (which === 'codex' || !state.busy));
      const live = liveMcpTarget(candidates, owner, draftMcpKeys)?.state;
      if (live) {
        await readMcpFrom(live.key, owner, true);
        return;
      }
      const directory = cwd ?? workspaceCwd();
      if (directory) {
        const revision = mcp.change(owner);
        await readIdleMcp(which, directory, owner, revision, mcpSurfaceGeneration);
      }
    });
  // Remote Control starts the session without submitting a prompt. Provisional children keep their draft owner until input starts.
  // A Codex draft never reaches this callback.
  panel.onRemoteControl = async (
    session,
    observer,
    cwd,
    draft,
    current,
    archived,
    reuseOnly,
    agent = 'claude',
    aim,
  ) => {
    const existing = draft ? null : host.find(agent, session);
    // The child that a Codex command was sent to has ended. The command never starts another process.
    if (agent === 'codex' && aim && aim !== 'start' && !existing)
      return { result: { outcome: 'closed' }, session: null };
    if (draft?.policy?.readOnly || (!draft && (existing ? existing.policy : policies.read(session))?.readOnly))
      return { result: { outcome: 'policy' }, session: null };
    if (archived) throw new Error('Unarchive this session before starting Remote Control.');
    let live: AgentSession | null = null;
    const holder = (): string | null => {
      if (!live || host.get(live.key) !== live || live.state().exited) return null;
      return draft && draftMcpKeys.get(draft.draftId) === live.key ? draft.draftId : live.state().sessionId;
    };
    const toggle = async (child: AgentSession) => {
      const exact = reuseOnly || agent === 'codex';
      const confirm = () => {
        if (!current() || (exact && child.state().sessionId !== session))
          throw new Error(REMOTE_CONTROL_TARGET_CHANGED);
      };
      confirm();
      live = child;
      return await host.remoteControl(child.key, (result) => observer(result, holder()), confirm, aim);
    };
    let result;
    if (draft) {
      const key = freshHostKey('claude', draft.draftId);
      const plan = freshPlanForDraft(draft);
      result = await host.withSessionActivity(
        key,
        () => {
          if (!current()) throw new Error('The draft setup changed or its panel closed. Send the command again.');
          draftMcpKeys.set(draft.draftId, key);
          return plan();
        },
        async (child) => {
          if (!current()) throw new Error('The draft setup changed or its panel closed. Send the command again.');
          return await toggle(child);
        },
      );
    } else {
      result = existing ? await host.withActivity(existing.key, toggle) : null;
      // A Codex command that was sent to a running child ends with that child. It never starts another process.
      if (result === null && existing && agent === 'codex') result = { outcome: 'closed' as const };
      if (result === null && !reuseOnly) {
        if (!cwd)
          throw new Error("This session's recorded working directory is unavailable. Reopen its folder and try again.");
        result = await withExistingSessionActivity(agent, session, cwd, toggle, (reason) => {
          throw new Error(reason);
        });
      }
    }
    return { result: result ?? { outcome: 'stopped' }, session: holder() };
  };
  panel.remoteControlNeedsTurn = (session) => host.remoteControlNeedsTurn(session);
  panel.remoteControlAim = (session) => host.remoteControlAim(session);
  const openPanelControl = panel.onPanelCommand;
  panel.onPanelCommand = (owner, agent, control, draft, cwd) => {
    if (control === 'mcp') {
      if (activeMcpOwner && activeMcpOwner !== owner) {
        mcpRefreshes.cancel(activeMcpOwner);
      }
      activeMcpOwner = owner;
    }
    openPanelControl?.(owner, agent, control, draft, cwd);
  };
  panel.onSelectionChanged = (session, agent, cwd) => {
    // An automatic initial server read for a session the reader left stops asking, and a revisit reads again.
    mcp.leaveInitialReads(session);
    if (activeMcpOwner && activeMcpOwner !== session) {
      mcp.change(activeMcpOwner);
      mcpRefreshes.cancel(activeMcpOwner);
      activeMcpOwner = null;
    }
    if (session && agent) {
      refreshUsage(agent, false, session, agent, cwd ?? undefined);
    }
  };
  panel.onDraftRemoved = (draft) => {
    commandDiscovery.cancel(draft.draftId);
    for (const agent of USAGE_AGENT_ORDER) {
      acceptedDrafts.delete(freshHostKey(agent as AgentName, draft.draftId));
    }
    mcp.forget(draft.draftId);
    mcpRefreshes.cancel(draft.draftId);
    const key = draftMcpKeys.get(draft.draftId);
    draftMcpKeys.delete(draft.draftId);
    if (key) {
      void host.retireSession(key);
    }
  };
  panel.onDraftProfileChanged = (draft) => {
    retireDraftProfile(host, draft, mcp, mcpRefreshes, draftMcpKeys, acceptedDrafts);
    publishMcp();
  };
  panel.onDraftAdopted = (provisional, actual) => {
    for (const agent of USAGE_AGENT_ORDER) {
      acceptedDrafts.delete(freshHostKey(agent as AgentName, provisional));
    }
    const key = draftMcpKeys.get(provisional);
    if (key) host.cancelSessionRetirement(key);
    draftMcpKeys.delete(provisional);
    mcpRefreshes.cancel(provisional);
    mcp.adopt(provisional, actual);
    if (activeMcpOwner === provisional) {
      activeMcpOwner = actual;
    }
    publishMcp();
  };
  panel.onPanelsClosed = () => {
    panel.noteDraftRemoteControlsOff();
    commandDiscovery.cancelAll();
    mcpSurfaceGeneration++;
    mcp.invalidateInitialReads();
    mcpRefreshes.dispose();
    for (const [owner, key] of draftMcpKeys) {
      panel.noteRemoteControlOff(owner);
      void host.retireSession(key);
    }
    draftMcpKeys.clear();
    activeMcpOwner = null;
  };

  // Reads a Codex speed setting for a session without a running child. The child starts no thread or turn.
  const readIdleFastEvidence = async (cwd: string | null, model: string): Promise<ServiceTierEvidence | null> => {
    if (!cwd) return null;
    const launch = launchFor('codex');
    if (launch.problem) return null;
    const plan = codexIdlePlan(launch, { cwd, model, clientInfo: CLIENT_INFO, discoverCommands: false });
    return (await askIdleDefaults(plan, spawner)).serviceTier ?? null;
  };

  const inSettingTurn = settingTurns();

  const checkClaudeFast = async (cwd: string | null, model: string): Promise<string | null> => {
    const launch = launchFor('claude');
    if (!cwd || launch.problem) return FAST_UNCHECKED;
    // The check needs no session plugins, and a refusal of them would end it.
    return await claudeFastAvailability(claudeIdlePlan({ ...launch, sessionSkills: undefined }, cwd, model), spawner);
  };

  panel.onReadFastEvidence = readIdleFastEvidence;
  panel.onCheckClaudeFast = checkClaudeFast;
  // Remote Control and the Servers control can start a draft's process before its first prompt.
  const draftProcessKey = (draftId: string) => draftMcpKeys.get(draftId) ?? freshHostKey('claude', draftId);
  panel.onReadChildFast = (session) => {
    const state = (host.find('claude', session) ?? host.get(draftProcessKey(session)))?.state();
    return state?.exited ? undefined : state?.fastMode;
  };
  panel.onDraftFastChanged = async (draft, fastMode) => {
    const key = draftProcessKey(draft.draftId);
    try {
      await host.withActivity(key, (child) => child.setFastMode(fastMode), { waitForRetirement: false });
    } catch {
      // Retirement waits for a running turn. The command does not.
      void host.retireSession(key).catch(() => {});
    }
  };
  panel.onFastToggle = sessionFastToggle({
    claude: { state: claudeSpeedState, commit: commitSessionSetting, check: checkClaudeFast },
    turns: inSettingTurn,
    models,
    read: settingBook,
    commit: (session, serviceTier) => commitSessionSetting(session, { serviceTier }),
    idleEvidence: readIdleFastEvidence,
    host,
    published: publishPicks,
  });

  // The returned promise settles with the pick, also when the agent refuses it.
  panel.onPicked = (agent, session, control, value, settledModel, cwd) =>
    new Promise((settled) =>
      reportFailures(async () => {
        const which = agent as AgentName;
        try {
          if (control === 'askmode') {
            await acceptedAskModePick(which, value, (mode) => setAskModeFor(which, mode, session));
          } else if (control === 'model') {
            await inSettingTurn(session, () => setModelFor(which, session, value));
          } else if (control === 'effort') {
            await inSettingTurn(session, () => setEffortFor(which, session, value, settledModel, cwd));
          } else if (control === 'mcp') {
            await setMcpFor(which, session, cwd, value);
          }
        } finally {
          settled();
        }
      }),
    );

  // Drawn from the start, before any agent has been driven.
  publishPicks();
  // Publish the initially empty server lists. The prompt box shows Servers only after a request reports configured servers.
  publishMcp();

  // Display rejected command work as an editor error. Async callbacks also convert synchronous child-start exceptions into rejected promises.
  const reportFailures = (work: () => Promise<void>) =>
    void work().catch((error: Error) => {
      void vscode.window.showErrorMessage(`Arc: ${error.message}`);
    });

  // Keep resume, fork, and fresh launch paths separate because each carries different session identity.
  let forkSequence = 0;
  const ensureSession = async (key: string, plan: AgentPlanSource) => {
    const session = await host.session(key, plan);
    const failure = session.state().lastError;
    if (failure && session.state().exited) {
      throw new Error(failure);
    }
    return session;
  };
  // Rename through a live child when available. Otherwise start a control-only child. Claude needs the original working directory to locate its transcript.
  panel.onRenameSession = (agent, session, cwd, title, file, beforeRename) =>
    renameAgentSession(host, {
      agent,
      sessionId: session,
      title,
      file,
      // Supersede the initial name only on the route that sends this rename.
      current:
        beforeRename &&
        (() => {
          if (host.find(agent, session)) beforeRename(true);
          return true;
        }),
      idlePlan: () => {
        beforeRename?.(false);
        const launch = launchFor(agent);
        if (launch.problem) {
          throw new Error(launch.problem);
        }
        if (agent === 'claude') {
          if (!cwd) {
            throw new Error('Arc cannot tell which folder this session ran in.');
          }
          const mode = askModeFor(agent, session);
          return claudeRenamePlan(launch, {
            cwd,
            resume: session,
            policy: policies.read(session),
            title,
            agentRun: panel.isAgentRunLaunch?.(session) ?? false,
            ...(mode ? { permissionMode: claudeAskMode(mode) } : {}),
            model: modelFor(agent, session, cwd),
            effort: effortFor(agent, session, cwd),
          });
        }
        // The Codex child sends one request after its handshake, so any existing folder serves.
        return codexRenamePlan(launch, {
          cwd: cwd ?? path.dirname(file),
          clientInfo: CLIENT_INFO,
          threadId: session,
          title,
        });
      },
    });
  panel.onRenameStartedSession = async (agent, sessionId, cwd, rawTitle, current) => {
    const title = sessionRenameTitle(rawTitle);
    if (!title) throw new Error('Enter a session name.');
    await renameAgentSession(host, {
      agent,
      sessionId,
      title,
      file: '',
      initial: true,
      current,
      // Claude names the project folder after the physical path of the working directory.
      sourceFile: () => sessionFileFor(projectsRoot(), panel.folderSpellings(cwd), sessionId) ?? '',
      idlePlan: () => {
        throw new Error('The new session is no longer connected.');
      },
    });
  };
  panel.onInitialNameReadiness = (session, cwd, wake) => {
    const child = host.find('codex', session);
    const subscription = watchInitialCodexName(
      session,
      () => panel.folderSpellings(cwd),
      wake,
      (name, run) => panel.hostStep(name, run),
    );
    return {
      current: () => {
        const ready = subscription.current();
        return { ...ready, current: ready.current && child !== null && host.find('codex', session) === child };
      },
      dispose: () => subscription.dispose(),
    };
  };
  const withStartedSessionActivity = async <T>(
    session: AgentSession,
    work: (session: AgentSession) => Promise<T>,
    replacementPlan: AgentPlanSource,
  ): Promise<T> => {
    const result = await host.withActivity(session.key, work);
    return result ?? (await host.withSessionActivity(session.key, replacementPlan, work));
  };
  const existingSessionPlan =
    (which: AgentName, session: string, cwd: string): AgentPlanSource =>
    () => {
      const launch = launchFor(which);
      if (launch.problem) {
        throw new Error(launch.problem);
      }
      const mode = askModeFor(which, session);
      const model = modelFor(which, session, cwd);
      const effort = effortFor(which, session, cwd, 'resume');
      return which === 'claude'
        ? claudePlan(launch, {
            cwd,
            resume: session,
            replayUserMessages: true,
            policy: policies.read(session),
            ...(mode ? { permissionMode: claudeAskMode(mode) } : {}),
            agentRun: panel.isAgentRunLaunch?.(session) ?? false,
            ...launchSpeed(claudeSpeedState(session, cwd), model, 'resume'),
            effort,
          })
        : codexPlan(launch, {
            cwd,
            resume: session,
            serviceTier: sessionSettings(settingBook(), session).serviceTier,
            policy: policies.read(session),
            clientInfo: CLIENT_INFO,
            ...(mode ? codexAskMode(mode) : {}),
            model,
            effort,
          });
    };
  const withExistingSessionActivity = async <T>(
    which: AgentName,
    session: string,
    cwd: string | null,
    work: (session: AgentSession) => Promise<T>,
    report?: (message: string) => void,
    // Receives the reason no session opened, beside the report or notification of it.
    unopened?: (reason: string) => void,
  ): Promise<T | null> => {
    if (!cwd) {
      unopened?.('Open a folder first. The agent runs in it.');
      if (report) report('Open a folder first. The agent runs in it.');
      else void vscode.window.showWarningMessage('Arc: open a folder first. The agent runs in it.');
      return null;
    }
    const existing = host.find(which, session);
    if (existing) {
      const result = await host.withActivity(existing.key, work);
      if (result !== null) {
        return result;
      }
    }
    const launch = launchFor(which);
    if (launch.problem) {
      unopened?.(launch.problem);
      if (report) report(launch.problem);
      else void vscode.window.showErrorMessage(`Arc: ${launch.problem}`);
      return null;
    }
    return await host.withSessionActivity(
      existingHostKey(which, session),
      () => {
        const mode = askModeFor(which, session);
        const model = modelFor(which, session, cwd);
        const effort = effortFor(which, session, cwd, 'resume');
        return which === 'claude'
          ? claudePlan(launch, {
              cwd,
              resume: session,
              policy: policies.read(session),
              ...(mode ? { permissionMode: claudeAskMode(mode) } : {}),
              agentRun: panel.isAgentRunLaunch?.(session) ?? false,
              ...launchSpeed(claudeSpeedState(session, cwd), model, 'resume'),
              effort,
            })
          : codexPlan(launch, {
              cwd,
              resume: session,
              serviceTier: sessionSettings(settingBook(), session).serviceTier,
              policy: policies.read(session),
              clientInfo: CLIENT_INFO,
              ...(mode ? codexAskMode(mode) : {}),
              model,
              effort,
            });
      },
      work,
    );
  };
  const forkCodexSession = async (sessionId: string, cwd: string | null, unopened?: (reason: string) => void) => {
    if (!cwd) {
      return null;
    }
    const launch = launchFor('codex');
    if (launch.problem) {
      unopened?.(launch.problem);
      void vscode.window.showErrorMessage(`Arc: ${launch.problem}`);
      return null;
    }
    const mode = askModeFor('codex', sessionId);
    const picked = askValueFor('codex', sessionId);
    const model = modelFor('codex', sessionId);
    const effort = effortFor('codex', sessionId);
    const settings = sessionSettingsForProfile({
      agent: 'codex',
      model,
      effort,
      permissionMode: picked ?? '',
      source: 'custom',
    });
    const { serviceTier: tier, compactWhenIdle } = sessionSettings(settingBook(), sessionId);
    if (tier !== undefined) settings.serviceTier = tier;
    if (compactWhenIdle !== undefined) settings.compactWhenIdle = compactWhenIdle;
    // Leave a fork's permission unset when its source has no stored permission. An empty string explicitly selects the Codex default.
    if (picked === undefined) {
      delete settings.permissionMode;
    }
    const key = `codex:fork:${sessionId}:${++forkSequence}`;
    const policy = policies.read(sessionId);
    let token: string | undefined;
    let owner: AgentSession | undefined;
    let attempted = false;
    let session: AgentSession;
    try {
      session = await ensureSession(
        key,
        codexPlan(launch, {
          cwd,
          fork: sessionId,
          serviceTier: sessionSettings(settingBook(), sessionId).serviceTier,
          policy,
          beforeForkWrite: policy
            ? () => {
                owner = host.get(key) ?? undefined;
                if (!owner || owner.state().exited) throw new Error('The session is no longer running.');
                token = policies.prepareClear(key, sessionId, owner);
              }
            : undefined,
          forkWriteAttempted: () => {
            attempted = true;
          },
          clientInfo: CLIENT_INFO,
          ...(mode ? codexAskMode(mode) : {}),
          model,
          effort,
        }),
      );
    } catch (error) {
      if (token && !attempted && owner && host.get(key) === owner && !owner.state().exited)
        policies.cancelClear(key, token, owner);
      throw error;
    }
    const continued = session.state().sessionId;
    if (!continued) {
      throw new Error('Codex did not name the continuation session');
    }
    await savePolicy(continued, session.policy ?? policies.readSaved(sessionId));
    await persistSessionSettings(continued, settings);
    publishPicks();
    return session;
  };
  const freshPlanForDraft = (draft: NewSessionDraft, replayUserMessages = false): (() => AgentPlan) => {
    const launch = launchFor(draft.profile.agent);
    if (launch.problem) {
      throw new Error(launch.problem);
    }
    const mode = draft.profile.permissionMode ? askMode(draft.profile.agent, draft.profile.permissionMode) : undefined;
    if (!mode && draft.profile.permissionMode) {
      throw new Error('The selected permission is no longer available.');
    }
    const sessionId = draft.profile.agent === 'claude' ? randomUUID() : null;
    return () =>
      draft.profile.agent === 'claude'
        ? claudePlan(launch, {
            cwd: draft.cwd,
            policy: draft.policy,
            agentRun: draft.agentRun,
            cacheLifetime: draft.cacheLifetime,
            sessionId: sessionId!,
            ...launchSpeed(panel.draftSpeedState(draft), draft.profile.model),
            ...(mode ? { permissionMode: claudeAskMode(mode) } : {}),
            effort: draft.profile.effort,
            ...(replayUserMessages ? { replayUserMessages } : {}),
          })
        : codexPlan(launch, {
            cwd: draft.cwd,
            policy: draft.policy,
            clientInfo: CLIENT_INFO,
            serviceTier: draft.serviceTier,
            ...(mode ? codexAskMode(mode) : {}),
            model: draft.profile.model,
            effort: draft.profile.effort,
          });
  };
  const resumePlanForDraft =
    (draft: NewSessionDraft, readSessionId: () => string | null): AgentPlanSource =>
    () => {
      const sessionId = readSessionId();
      if (!sessionId) {
        throw new Error('the agent did not name its new session');
      }
      const launch = launchFor(draft.profile.agent);
      if (launch.problem) {
        throw new Error(launch.problem);
      }
      const mode = askModeFor(draft.profile.agent, sessionId);
      return draft.profile.agent === 'claude'
        ? claudePlan(launch, {
            cwd: draft.cwd,
            resume: sessionId,
            policy: draft.policy ?? policies.read(sessionId),
            ...(mode ? { permissionMode: claudeAskMode(mode) } : {}),
            agentRun: draft.agentRun ?? panel.isAgentRunLaunch?.(sessionId) ?? false,
            cacheLifetime: draft.cacheLifetime,
            ...launchSpeed(panel.draftSpeedState(draft, settingBook()[sessionId]), draft.profile.model),
            effort: draft.profile.effort,
          })
        : codexPlan(launch, {
            cwd: draft.cwd,
            resume: sessionId,
            policy: draft.policy ?? policies.read(sessionId),
            clientInfo: CLIENT_INFO,
            serviceTier: draft.serviceTier,
            ...(mode ? codexAskMode(mode) : {}),
            model: draft.profile.model,
            effort: draft.profile.effort,
          });
    };
  const startFreshSession = async (draft: NewSessionDraft, replayUserMessages = false) => {
    return await ensureSession(
      freshHostKey(draft.profile.agent, draft.draftId),
      freshPlanForDraft(draft, replayUserMessages),
    );
  };

  // Warn when the child stops waiting before the reader sends an answer.
  const reportAnswer = (answered: boolean) => {
    if (!answered) {
      void vscode.window.showWarningMessage(
        'Arc: the agent had already stopped waiting for that answer, so it was not sent.',
      );
    }
  };

  panel.onAnswerAsk = async (session, id, candidate) => {
    const waiting = host.waiting().find((entry) => {
      return entry.session === session && entry.ask.id === id;
    });
    if (!waiting) {
      reportAnswer(false);
      updateAgentAffordance();
      return false;
    }
    const answer = acceptedAskAnswer(waiting.ask, candidate);
    if (!answer) {
      void vscode.window.showWarningMessage('Arc: that answer no longer matches what the agent asked.');
      updateAgentAffordance();
      return false;
    }
    if (waiting.recovered) {
      const entry = waiting.recovered;
      const recovery = host.questionRecovery();
      try {
        if (!recovery?.owns()) throw new Error('Another window owns this saved question.');
        if (answer.decision === 'deny') {
          recovery.settle(entry.identity, 'declined');
          updateAgentAffordance();
          return true;
        }
        const eligible = () => {
          if (!recovery.owns() || panel.questionSource(entry.agent, entry.session) !== entry.source || !entry.source)
            throw new Error('The saved question cannot continue in this window.');
          if (host.waiting().some((open) => open.session === entry.session && !open.recovered))
            throw new Error('Answer the current agent request before continuing this saved question.');
        };
        eligible();
        const text = questionContinuation(entry, answer);
        if (!text || entry.disposition === 'unknown')
          throw new Error(
            (waiting.ask.kind === 'question' && waiting.ask.recovery?.detail) || 'This question cannot be answered.',
          );
        const prompt: AgentPrompt = { text, assets: [] };
        try {
          const answeredNative = await withExistingSessionActivity(
            entry.agent,
            entry.session,
            entry.cwd,
            async (live) => {
              const state = live.state();
              const fresh = state.asks.find(
                (ask) =>
                  ask.kind === 'question' &&
                  questionIdentity(state.agent, state.sessionId ?? '', state.cwd, ask) === entry.identity,
              );
              if (!fresh) return false;
              if (!recovery.owns()) throw new Error('Another window owns this saved question.');
              if (!host.answer(live.key, fresh.id, answer, true))
                throw new Error('The agent is no longer waiting for this answer.');
              return true;
            },
          );
          if (answeredNative) {
            updateAgentAffordance();
            return true;
          }
        } catch (error) {
          if (!activeWriterFailure(error)) throw error;
        }
        let began = false;
        const guard = new GuardedAttempt(randomUUID(), () => {
          eligible();
          recovery.begin(entry.identity, text, guard.clientUuid);
          began = true;
        });
        recoveryPrompts.set(prompt, guard);
        const delivered = await panel.onSendPrompt?.(entry.agent, entry.session, entry.cwd, prompt);
        recoveryPrompts.delete(prompt);
        if (began) {
          const receipt = guard.settled ?? (delivered?.delivered ? await guard.receipt : null);
          recovery.settle(
            entry.identity,
            receipt?.outcome === 'accepted' ? 'answered' : receipt?.outcome === 'refused' ? 'unresolved' : 'unknown',
            delivered?.session ?? entry.session,
          );
        }
        updateAgentAffordance();
        return Boolean(delivered?.delivered);
      } catch (error) {
        void vscode.window.showWarningMessage(`Arc: ${(error as Error).message}`);
        updateAgentAffordance();
        return false;
      }
    }
    const answered = host.answer(waiting.key, id, answer);
    reportAnswer(answered);
    return answered;
  };
  const hostedChild = (sessionId: string, facts = panel.guardedTargetFacts(sessionId)) =>
    soleLiveChild(sessionId, !!facts?.current, (agent, id) => host.find(agent, id));
  const messageBinding = (child: AgentSession) =>
    agentMessageBinding(guardedSends, child, host, activeWriterFailure, randomUUID, (live, turnId) =>
      compaction?.submitted(live, turnId, 'followup'),
    );
  const claudeWriters: Parameters<typeof createMessageOpening>[2]['writers'] = (target, limitMs, signal) => {
    const launch = launchFor('claude');
    if (launch.problem) throw new Error(launch.problem);
    return readClaudeWriters(launch, target.cwd, target.session, limitMs, undefined, processStarts, signal);
  };
  const messageOpening = (panel.messageOpening = createMessageOpening(guardedSends, host, {
    key: existingHostKey,
    plan: existingSessionPlan,
    binding: messageBinding,
    writers: claudeWriters,
  }));
  const soleChild = (session: string) => {
    const target = hostedChild(session);
    return target.live === 'one' ? target.child : null;
  };
  const keepalivePorts = keepaliveHostPorts(
    {
      child: soleChild,
      binding: messageBinding,
      dispatched: (session) => dispatch.hasSession(session),
      reserved: (session) => guardedSends.reserved(session),
      panel,
      idleLimitMs: () => readSetting('agentIdleMinutes') * 60_000,
    },
    {
      now: () => Date.now(),
      schedule: (delayMs, run) => {
        const timer = setTimeout(run, delayMs);
        return () => clearTimeout(timer);
      },
    },
  );
  const loops = new KeepaliveLoops(keepalivePorts);
  keepalive = loops;
  context.subscriptions.push({ dispose: () => loops.dispose() });
  const idleSetting = () => readSetting('autoCompact.whenIdle');
  const idle = new IdleCompaction(
    idleCompactHostPorts(
      {
        on: (session) => idleChoice(sessionSettings(settingBook(), session), idleSetting()).on,
        minimum: () => idleCompactMinimum(readSetting('autoCompact.idleMinimum')),
        child: soleChild,
        waiting: (session, child) => panel.idleCompactWaiting(session, messageBinding(child)),
        keeping: (session) => ['running', 'waiting'].includes(loops.status(session).status),
        skipped: (reason) => usageMetrics?.count(`idle-compact:skip=${reason}`),
        reserve: (session) => guardedSends.reserve(session),
        withActivity: (key, work) => host.withActivity(key, work),
        sole: async (child) => {
          const { cwd, pid, sessionId } = child.state();
          if (child.agent !== 'claude' || !sessionId) return true;
          return soleClaudeWriter({ agent: 'claude', session: sessionId, cwd }, pid, claudeWriters);
        },
        panel,
      },
      keepalivePorts,
    ),
  );
  idleCompaction = idle;
  context.subscriptions.push({ dispose: () => idle.dispose() });
  panel.dispatchedHere = (session) => dispatch.hasSession(session);
  panel.onUnsentEdit = (session) => idle.onReaderInput(session);
  const applyIdleChoice = (session?: string) => {
    panel.setPicks(settingBook());
    idle.onChoice(session);
  };
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (
        change.affectsConfiguration(settingName('autoCompact.whenIdle')) ||
        change.affectsConfiguration(settingName('autoCompact.idleMinimum'))
      )
        applyIdleChoice();
    }),
  );
  if (usageMetrics) {
    usageMetrics.readSetting = readSetting;
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((change) => {
        if (vscode.window.state.focused)
          usageMetrics.settingsChanged((key) => change.affectsConfiguration(settingName(key)));
      }),
    );
  }
  panel.onCompactWhenIdle = (session, on) => {
    const settings = sessionSettings(settingBook(), session);
    void persistSessionSettings(session, { ...settings, ...requestedIdleChoice(on, idleSetting()) }).catch(() => {});
    applyIdleChoice(session);
  };
  // A loop that waits for a finished turn's cache facts checks again when the panel publishes them.
  const keepaliveRowsRefreshed = panel.onSessionRowsRefreshed;
  panel.onSessionRowsRefreshed = () => {
    keepaliveRowsRefreshed?.();
    loops.onFactsPublished();
  };
  const keepaliveTurnsFinished = panel.onTurnsFinished;
  panel.onTurnsFinished = (agents) => {
    keepaliveTurnsFinished?.(agents);
    loops.onFactsPublished();
  };
  // Reader input makes observations of the session it directs stale before the provider sees it, and ends its keepalive
  // loop and its idle compaction. The wrapper never clears the block an unknown delivery left. The panel host's
  // `onReaderDirected` port does.
  endKeepaliveOnReaderInput(panel, guardedSends, {
    onReaderInput: (session) => {
      loops.onReaderInput(session);
      idle.onReaderInput(session);
    },
  });
  channel?.setKeepaliveHandler((params) => keepaliveRequest(loops, params));
  channel?.setIdleCompactHandler((params) =>
    idleCompactRequest(
      {
        terms: (session) => panel.idleCompactTermsOf(session),
        setting: idleSetting,
        saved: (session) => sessionSettings(settingBook(), session),
        save: commitSessionSetting,
        apply: applyIdleChoice,
      },
      params,
    ),
  );
  channel?.setRemoteControlHandler(({ sessionId }) =>
    panel.toggleRemoteControlForChannel(sessionId, {
      child: () => hostedChild(sessionId),
      readOnly: () => policies.read(sessionId)?.readOnly === true,
      opening: messageOpening,
    }),
  );
  // The channel's send reaches the guarded mode of the wrapped `onSendPrompt`, which skips reader intervention.
  channel?.setGuardedReadHandler((request) => panel.guardedReadRequest(request));
  panel.onSessionQuestions = (agent, session) => {
    if (agent !== 'claude' && agent !== 'codex') return null;
    const child = host.find(agent, session);
    return child && !child.state().exited ? child.state().asks : null;
  };
  channel?.setPerformanceCaptureHandler(() => panel.capturePerformanceForChannel());
  channel?.setGuardedSendHandler((request) =>
    Object.prototype.hasOwnProperty.call(request.params, 'observation')
      ? guardedChannelSend(
          guardedSends,
          request,
          (...args) => panel.onSendPrompt?.(...args) ?? Promise.resolve({}),
        ).finally(() => panel.flushAgentQueue(request.params.sessionId ?? ''))
      : (() => {
          const session = request.params.sessionId ?? '';
          const facts = panel.guardedTargetFacts(session);
          const target = hostedChild(session, facts);
          return panel.sendAgentMessage(
            request,
            target.live === 'one' ? messageBinding(target.child) : null,
            target.live,
            false,
            facts,
          );
        })(),
  );
  updateAgentAffordance();
}

// Run the snapshot sweep that activation defers. A sweep that returns passes its end and its duration to the panel. A sweep
// that throws passes nothing.
function sweepSnapshots(root: string, panel: Pick<PanelProvider, 'noteSweep'>): void {
  const sweepStarted = performance.now();
  try {
    sweepOldSessions(root);
    const sweepEnded = performance.now();
    panel.noteSweep(sweepEnded - sweepStarted, sweepEnded);
  } catch {
    /* best-effort */
  }
}

// Extract a nonempty turn key from the command's context object.
function turnKeyFrom(arg: unknown): string | null {
  const key = (arg as { key?: string } | undefined)?.key;
  return typeof key === 'string' && key ? key : null;
}

function setTurnRead(panel: PanelProvider, arg: unknown, read: boolean): void {
  const key = turnKeyFrom(arg);
  if (!key) {
    return;
  }
  panel.setRead(key, read);
}

// Extract a nonempty session ID from the command's context object.
function sessionIdFrom(arg: unknown): string | null {
  const session = (arg as { session?: string } | undefined)?.session;
  return typeof session === 'string' && session ? session : null;
}

function setSessionRead(panel: PanelProvider, arg: unknown, read: boolean): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  panel.setSessionRead(session, read);
}

function setSessionArchived(panel: PanelProvider, arg: unknown, archived: boolean): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  panel.setSessionArchived(session, archived);
}

function setSessionPinned(panel: PanelProvider, arg: unknown, pinned: boolean): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  panel.setSessionPinned(session, pinned);
}

function setSessionTurnsOpen(panel: PanelProvider, arg: unknown, open: boolean): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  panel.setSessionTurnsOpen(session, open);
}

function copySessionId(panel: PanelProvider, arg: unknown): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  void panel.copySessionId(session);
}

function copyResumeCommand(panel: PanelProvider, arg: unknown): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  void panel.copyResumeCommand(session);
}

function copyTurnSummary(panel: PanelProvider, arg: unknown): void {
  const key = turnKeyFrom(arg);
  if (!key) {
    return;
  }
  void panel.copySummary(key);
}

function copyTurnLink(panel: PanelProvider, arg: unknown): void {
  const key = turnKeyFrom(arg);
  const promptId = (arg as { arcTurnLink?: unknown } | undefined)?.arcTurnLink;
  if (!key || typeof promptId !== 'string' || !promptId) {
    return;
  }
  void panel.copyTurnLink(key, promptId);
}

// Open the comment editor for the named turn. The webview reads the selection and menu location.
function commentOnTurn(panel: PanelProvider, arg: unknown): void {
  const key = turnKeyFrom(arg);
  if (!key) {
    return;
  }
  panel.openComment(key);
}

// Read the turn key and session ID separately from the context object, without decoding the turn key.
function copyTurnComments(panel: PanelProvider, arg: unknown): void {
  const key = turnKeyFrom(arg);
  const session = sessionIdFrom(arg);
  if (!key || !session) {
    return;
  }
  void panel.copyComments(key, session);
}

function responseLinkContextFrom(arg: unknown): { link: string; session: string; key: string } | null {
  const context = arg as { link?: unknown; session?: unknown; key?: unknown } | undefined;
  return typeof context?.link === 'string' &&
    context.link &&
    typeof context.session === 'string' &&
    context.session &&
    typeof context.key === 'string' &&
    context.key
    ? { link: context.link, session: context.session, key: context.key }
    : null;
}

function sendResponseLink(panel: PanelProvider, arg: unknown, copyLabels: boolean): void {
  const context = responseLinkContextFrom(arg);
  if (!context) {
    void vscode.window.showInformationMessage('Arc: this link can no longer be sent.');
    return;
  }
  panel.handoffResponseLink(context.link, context.session, context.key, copyLabels);
}

function sendSelectedText(panel: PanelProvider, arg: unknown, copyLabels: boolean): void {
  const key = turnKeyFrom(arg);
  const session = sessionIdFrom(arg);
  if (!key || !session) {
    return;
  }
  panel.requestSelectedTextHandoff(session, key, copyLabels);
}

// Open a new draft with the named session's setup, folder, and labels.
function newSessionWithLabels(panel: PanelProvider, arg: unknown): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  panel.newSessionWithLabels(session);
}

// Open the webview's label editor for the named session.
function labelSession(panel: PanelProvider, arg: unknown): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  panel.openLabelEditor(session);
}

// Open the webview's rename editor for the named session.
function renameSession(panel: PanelProvider, arg: unknown): void {
  const session = sessionIdFrom(arg);
  if (!session) {
    return;
  }
  panel.openSessionRename(session);
}

// Extract a nonempty saved-view ID from the context object. All sessions has an empty ID and is not an editable saved view.
function viewIdFrom(arg: unknown): string | null {
  const view = (arg as { view?: string } | undefined)?.view;
  return typeof view === 'string' && view ? view : null;
}

// Open the saved-view editor with its ID and the requested rename or delete action.
function editView(panel: PanelProvider, arg: unknown, mode: 'rename' | 'delete'): void {
  const view = viewIdFrom(arg);
  if (!view) {
    return;
  }
  panel.openViewEditor(view, mode);
}

async function copyPath(arg: unknown, relative: boolean): Promise<void> {
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const target = menuPathTarget(arg, folders, fs.existsSync, process.platform);
  if (!target) {
    return;
  }
  // Convert either path form to native spelling. A file outside all workspace folders retains its absolute path when relative copying is requested.
  const text = nativePath(relative ? relativePath(target, folders) : target);
  await vscode.env.clipboard.writeText(text);
  void vscode.window.setStatusBarMessage(`Copied ${text}`, 2000);
}

// Remote windows and virtual workspace folders name targets that are not on this machine's disk.
// The arc.localLinkBrowserAvailable menu context and the reveal entry both read this.
function localDesktopWindow(): boolean {
  return (
    vscode.env.remoteName === undefined &&
    (vscode.workspace.workspaceFolders ?? []).every((folder) => folder.uri.scheme === 'file')
  );
}

// Reveal the Copy Path target in the operating system's file manager, which runs on this machine.
async function revealPath(arg: unknown): Promise<void> {
  const target = menuPathTarget(
    arg,
    (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    fs.existsSync,
    process.platform,
  );
  if (!target) {
    // A relative link in a window without workspace folders resolves to nothing. A left click names it the same way.
    const named = menuLinkTarget(arg);
    if (named) {
      void vscode.window.showInformationMessage(`Arc: no file at ${named}.`);
    }
    return;
  }
  const uri = vscode.Uri.file(target);
  if (!localDesktopWindow()) {
    void vscode.window.showInformationMessage(`Arc: ${uri.fsPath} needs a local desktop window.`);
    return;
  }
  try {
    await vscode.workspace.fs.stat(uri);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void vscode.window.showInformationMessage(
      (error as { code?: string } | null)?.code === 'FileNotFound'
        ? `Arc: no file at ${uri.fsPath}.`
        : `Arc: cannot access ${uri.fsPath}. ${detail}`,
    );
    return;
  }
  try {
    await vscode.commands.executeCommand('revealFileInOS', uri);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void vscode.window.showInformationMessage(`Arc: did not reveal ${uri.fsPath}. ${detail}`);
  }
}

async function copyLink(arg: unknown): Promise<void> {
  const link = (arg as { link?: unknown } | undefined)?.link;
  if (typeof link !== 'string' || !link) {
    return;
  }
  await vscode.env.clipboard.writeText(link);
}

export function deactivate(): Thenable<void> {
  // The panel saves a stop record for each busy child that closes here. VS Code disposes the panel after this call.
  const serviceReturned = closeAgentChildren?.();
  const recording = usageRecorder?.dispose();
  return Promise.all([
    serviceReturned,
    recording,
    stopSharedUsage?.(),
    snapshotSetup?.dispose(),
    windowChannel?.dispose(),
    usageWrites.drain(),
    sessionSettingsWrites.drain(),
    // The panel stops waiting for the save of the shared Codex opening records at a bound.
    panelProvider?.closed(),
  ]).then(() => undefined);
}
