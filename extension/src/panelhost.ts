import { publicPricingValidUntil } from './pricing';
import { parseLinkDestination, linkBrowserKind, type LinkDestination, type LinkOpening } from './domain/link-path';
import { commandScope } from './commandcatalog';
import { RESUME_WINDOW_MS, type ResumeCandidate } from './apierrorresume';
import { compatibleDiscovery, discoveryCompatibility } from './progressiveworker';
import { DispatchReceipts, type DispatchStoreRevision } from './dispatchreceipts';
import {
  sessionCoverageMember,
  reconcileSessionCollisions,
  sessionPresence,
  type SessionCollisionEvidence,
  type SessionCollisionObservation,
  type SessionCoverage,
  type SourceEnumeration,
} from './sessioncoverage';
import { compressedRolloutsReadable, isCompressedRollout } from './compressedrollouts';
import {
  COMPRESSED_FACTS_STORE,
  COMPRESSED_OPENINGS_STORE,
  compressedEntrySame,
  compressedEntrySeed,
  compressedPairKey,
  compressedTitleCurrent,
  withKeptUndercount,
  type CompressedFactDisplay,
  type CompressedStorePaths,
} from './compressedstore';
import {
  canonicalServiceTier,
  serviceTierRefusal,
  cacheLifetimeRefusal,
  launchPolicy,
  type ServiceTier,
} from './launchpolicy';
import { scopedLaunchCwd, startingWorktree } from './repositoryscope';
import { SessionFilterRequests, FILTER_LIMITS, type FilterOperation } from './sessionfilter';
import {
  listingQueryError,
  listingTermHolds,
  resolveSessionQuery,
  sameSessionQueryContext,
  sessionQueryResolutionError,
  sessionQueryError,
  panelAgentRun,
  type SessionQueryContext,
} from './domain/session-query';
import { MEASUREMENT_ENVIRONMENT, STORED_STATE_KEYS } from './identity';
import { savedResponseRates, retainResponseRate, responseRateForTurn } from './outputrate';
import { ContextDemand, unavailableContext, validContextDetail, type ContextIdentity } from './domain/context-detail';
import { createPanelVisibility } from './panelvisibility';
import type { WindowState } from './sessionrequests';
import {
  archiveRefusal,
  guardedPromptRefusal,
  slashSendRefusal,
  guardedRefusal,
  payloadSha256,
  type AgentMessageBinding,
  guardedStartContext,
  type AttributedRequest,
  type GuardedDelivery,
  type GuardedFactsPort,
  type GuardedObservationFacts,
  type GuardedSendResult,
  type GuardedStartContext,
  type GuardedTargetFacts,
} from './sessionwrites';
import { resolveResponseSession, pendingResponseSessionAdmitted, parseSessionLink } from './domain/session-link';
import { nativeCitationPath } from './domain/file-citation';
import { externalOpenEligible, externalOpenPath } from './externalopen';
import {
  boundedSessionRead,
  sessionQuestions,
  AgentReadSources,
  guardedSourceRevision,
  guardedSourceIdentity,
  readSessionCursor,
  sessionCatalogMembership,
  sessionDiscoveryMembership,
  discoveryMemberRevisions,
  discoveryHeldStamps,
  walkStampFiles,
  discoverySourceStamps,
  discoveryParentsOf,
  subagentSidecars,
  sessionDiscoveryMismatch,
  sessionListingPage,
  sessionPageSources,
  sessionQueryRevision,
  sessionScopeDigest,
  sessionSourceKey,
  sessionAttention,
  sessionReadStatus,
  observeSessionRun,
  observeSessionExit,
  sessionExitMatches,
  sessionSourceAdmitted,
  type HostedSessionObservation,
  type SessionRunWitness,
  SESSION_PAGE_ERRORS,
  SESSION_PAGE_LIMITS,
  RecordedReplies,
  type SessionCursorBody,
  type SessionListingRow,
  type SessionPageSource,
} from './sessionreads';
import { claudeRelationshipKey, selectedDependencies } from './selectedsource';
import {
  LOADING_DEFAULTS,
  type AppliedDefaults,
  type DefaultContext,
  type ServiceTierEvidence,
} from './view/model-picks';
import type { ClaudeForwardCheckpoint } from './claudehistory';
import * as vscode from 'vscode';
import {
  costStateDependency,
  costStateIdentity,
  forkClaudeCostProgress,
  reconcileClaudeCostState,
} from './claudecoststate';
import { ClaudeCostStateDependencyIndex, invalidateClaudeCostSupplements } from './projectspend';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PlatformPath } from 'node:path';
import { comparableFolder, defaultsKey, defaultsKeyParts } from './configwatch';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { performance } from 'node:perf_hooks';
import {
  readManifest,
  Manifest,
  ManifestEntry,
  fileDiffersOnDisk,
  projectSpendDirectory,
  arcHome,
  cacheRoot,
  WorkspaceCachePartition,
} from './store';
import { timeTemporaryLists } from './atomicfile';
import {
  CODEX_OPENINGS_SHUTDOWN_MS,
  codexOpeningsAtStartup,
  CodexOpeningsWriter,
  type CodexOpeningsSaveRequest,
  type CodexOpeningsSaveStatus,
} from './codexopenings';
import { baselineUri, turnFileUri, PATCH_SCHEME } from './uris';
import { readSetting, writeSetting } from './config';
import { saveTimelineLayout } from './view/timeline-layout';
import { relativeChangeAt } from './view/time';
import { exportSavedSession, savedExportSource, writeSavedSession } from './sessionexport';
import type { ExportIdentity, ExportReaderState } from './domain/export-model';
import { RAIL_FOLDS } from './view/rail';
import { settingName } from './settings';
import { ARC_IDENTITY, MULTI_ROOT_SPEND_WORKSPACE_PREFIX } from './identity';
import { contributedFileSides, type FileContribution, type FileSides } from './patchview';
import {
  Turn,
  Compaction,
  SessionRead,
  SessionFile,
  HumanPromptScan,
  AgentKind,
  FileRevision,
  projectsRoot,
  enumerateSessionFilesFor,
  enumerateSessionFilesForSteps,
  savedParentOpeningCurrent,
  type SavedClaudeOpening,
  enumerateClaudeChildSources,
  enumerateClaudeChildSourceSteps,
  walkInSlices,
  type WalkSteps,
  type ListingPart,
  type ListingTimer,
  readSession,
  scanSessionCwd,
  readQualifiedSessionCwd,
  TurnOutcome,
  TurnStarts,
  normalizeFsPath,
  watchDirs,
  TRANSCRIPT_WAKE_MS,
  sameSessionRevision,
  revisionOf as fileRevisionOf,
  supportedFileIdentity,
  revalidatedCatalog,
  replacedCatalogFiles,
  trustedListedRevisions,
  revalidatedCatalogPaths,
  scanForHumanPrompt,
  humanPromptScanSteps,
  promptScanLists,
  createClaudeUsageLineReducer,
  type ClaudeUsageReducerState,
  isInside,
  folderMatcher,
  linkLocation,
  linkTargetIsHtml,
  linkTargetIsMarkdown,
  linkTargetIsVideo,
  linkCandidates,
  agentSpendDependencyKey,
  childSpendVersion,
  claudeChildFile,
  claudeChildFileFor,
  claudeSubagentMetaReader,
  type ClaudeChildSessionFile,
  type ClaudeChildSessionReference,
  type ClaudeSubagentMetaReader,
  type SessionStatCompactionFacts,
  type SessionStatTurnFacts,
  normalizeSessionTitle,
  changedClaudeChildReferences,
  sameCommitSha,
  sessionOutcomeOf,
  sessionStatFactsOf,
  shortenTo,
  isSlashPrompt,
} from './transcript';
import { onClaudeRepeatedCoverage } from './clauderepeated';
import {
  CodexMetaCache,
  readQualifiedCodexOpening,
  CodexStatCache,
  CodexSubagentFile,
  ThreadNames,
  codexSessionFiles,
  isAgentRun,
  isHiddenThread,
  coldOpeningPass,
  enumerateRolloutFilesAsync,
  type ColdOpeningPass,
  codexSessionIndexPath,
  codexSessionsRoot,
  codexSubagentFor,
  codexAgentSpendVersion,
  codexSpendIndex,
  codexTitleFor,
  readCodexSession,
  readRolloutStat,
  readThreadNames,
  staleMetas,
  createCodexUsageLineReducer,
} from './codex';
import { AgentSpendRef, spendFileVersion, type AgentSpend } from './agentspend';
import { RepositoryCommits, nodeGitRunner, sameRepositoryRoot, type CommitTarget, type GitRunner } from './gitcommits';
import { CommitRepositories } from './commitrepositories';
import {
  CommitRepositoryReservations,
  commitRepositorySourceKey,
  type ChildEditSource,
  type ChildFileEdits,
} from './progressiveworker';
import {
  COMMIT_REPOSITORY_PARSER_VERSION,
  commitRepositoryOccurrence,
  type CommitRepositoryReply,
  type CommitRepositoryRequest,
  type CommitRepositorySource,
} from './codexhistory';
import { RepositoryScope } from './repositoryscope';
import {
  CARD_ACTIONS,
  TurnCard,
  CompactionCard,
  RowIcon,
  PanelState,
  normalizePanelState,
  normalizeQueuedSubmissions,
  normalizeDraftCommentIds,
  queuedSubmissionBookFits,
  QueuedSubmission,
  SESSION_LIMIT,
  normalizeDrafts,
  normalizeSentPrompts,
  restoredSentPrompts,
  toCard,
  commitRowsOf,
  toCompactionCard,
  orderTimelineEntries,
  groupBySession,
  newestPerSession,
  currentRecordsBySession,
  turnBudget,
  pickShowing,
  orderSessionCatalog,
  placeInSessionCatalog,
  turnKey,
  turnFileContributors,
  type TurnFileContributors,
  formatWhen,
  formatRelative,
  diffTitle,
  emptyTimeline,
  newestTurnLoading,
  AGENT_NAMES,
  statsBySession,
  editorColumn,
  besideColumn,
  searchTurns,
  isSearch,
  SearchEntry,
  searchScope,
  searchScopeName,
  newCounts,
  NewCount,
  newestTurnStarts,
  listingSignature,
  spendSourceSignature,
  ListingFacts,
  refreshWanted,
  sessionStatusOf,
  searchablePrompt,
  searchableSummary,
  emitTurnComments,
  applyComment,
  TurnComment,
  hasUnsentPrompt,
  unsentBySession,
  webviewPanelState,
  withSweptDraftLabels,
  remapReaderParents,
  abandonReaderParents,
  modelLabels,
  sameModelLabels,
  type ModelLabels,
} from './turnview';
import type { ListedModel } from './domain/model-catalog';
import {
  DRAFT_SESSION_PREFIX,
  adoptLabelSession,
  labelEditorReply,
  labelsOf,
  setSessionLabels,
  labelKey,
  labelName,
} from './turnlabels';
import { normalizeSavedViews } from './domain/views.ts';
import { normalizeSavedRailFilters } from './domain/rail-filters.ts';
import {
  Trail,
  emptyTrail,
  prunePlaces,
  renamePlace,
  stepBack,
  stepForward,
  trailPlace,
  visitPlace,
} from './turnplaces';
import type { DraftOrigin } from './composerview';
import { claudeBackgroundHint, claudeBackgroundTranscript } from './agenthost';
import { ClaudeChildWorkCache, liveTimelineChildren, outcomesFor, timelineRailState } from './timelinestate';
import { ChildCacheExpiryAttribution, type ChildExpiryCost } from './childcacheexpiry';
import {
  agentRunAnswer,
  inRailRunningGroup,
  sessionParentEdgeSet,
  sessionParentIndex,
  type SessionParent,
  type SessionParentEdge,
  type SessionParentEdgeSet,
  liveBackgroundCommands,
  openChildrenKey,
  outcomeWithWiderChildren,
  railCacheMarkOf,
  recordExits,
  writeTimeOfVersion,
  railCachesOf,
  sessionRunningSince,
  stableRailOrder,
  syntheticDraftRows,
  type RailCacheRevision,
  type RevisionedRailCacheMark,
} from './turnrail';
import {
  SessionStatChip,
  cacheExpiryReturnCount,
  composerRuntimeBySession,
  countedDispatchedCosts,
  dispatchedCostPrint,
  movedDispatchedCards,
  dispatchedAgentCard,
  dispatchedChip,
  dispatchedState,
  priceDispatchedParts,
  pendingAskPosition,
  sessionCacheExpiryStats,
  sessionCompactionContextDetail,
  sessionCostProjection,
  turnCacheExpiryWarning,
  cacheExpiryWarningPrint,
  type CacheExpiryWarning,
  sessionCostUsageOf,
  sessionStatsFromFacts,
  sessionTurnStats,
  statusMoved,
  TimedWireActivity,
  withLiveActivity,
  type CacheExpiryCountFact,
  type ComposerRuntimeFacts,
  type DispatchedCostUsage,
  type DispatchedSessionCost,
  type SessionContextDetail,
  type SessionCostTotal,
} from './turncard';
import { transcriptReadCacheKey } from './turnread';
import { AgentUsage, usageBar, agentsWithNewTurns, TurnMark } from './usageview';
import type { UsageRefresh } from './view/usage';
import {
  ANSWERED_IN_PROMPT,
  asksAnsweredBySend,
  PressMeaning,
  composerView,
  pathEntries,
  pickMenu,
  panelCommand,
  fastRequest,
  FAST_ARGUMENTS,
  FAST_SAVE_FAILED,
  FAST_DRAFT_CHANGED,
  FAST_UNRESOLVED,
  fastTierRefusal,
  fastUnresolved,
  toggleFastSelection,
  type FastToggleResult,
  renameRequest,
  REMOTE_CONTROL_ARGUMENTS,
  remoteControlLink,
  remoteControlNotice,
  remoteControlRequest,
  type RemoteControlOutcome,
  sendAction,
  agentPromptToSend,
  commentsForActiveSubmission,
  commentsAfterSend,
  clearAction,
  clearRequest,
  clearSubmission,
  compactCommand,
  compactSubmission,
  compactAction,
  queueAfter,
  queueSubmissionAfter,
  queuedSubmission,
  promptHistory,
  sentAfter,
  recallPromptsOf,
  sentPromptsToSave,
  commentsForQueuedSubmission,
  queueWithout,
  queueAfterClearRecovery,
  queueAfterAcceptedRecovery,
  queueCanDrain,
  queueEdit,
  queueRecoverySubmission,
  queueResetInFlight,
  queueResetSucceeded,
  queueResetFailed,
  queueSourceDelivery,
  queueSourceFailed,
  queueSuccessorDelivery,
  queueSuccessorFailed,
  sessionRunning,
  failedCompactionDelivery,
  runningKey,
  runningSessions,
  runningSessionsSince,
  livePressOver,
  selectedWindowContainsRecordedTurn,
  pressIsMidTurn,
  pressesAfter,
  pressesAfterRunning,
  pressesAfterLocalAnswer,
  succeedSession,
  pressesAfterSessionHandoff,
  pressesAfterHandoff,
  pressForReply,
  pressOfKind,
  appendReply,
  replyAfterCommentary,
  LIVE_REPLY_POST_MS,
  LIVE_PRESS_LIMIT_MS,
  ComposerState,
  SessionSettingBook,
  SessionSettingSelection,
  sessionSettings,
  withSessionSettings,
  LiveKind,
  LivePress,
  PromptDelivery,
  NewSessionDraft,
  SessionProfile,
  newSessionDraft,
  handoffDraftText,
  responseLinkDraftText,
  sessionSettingsForProfile,
  draftProfileAfterPick,
  draftStarted,
  adoptSessionIdentity,
  abandonSessionDraft,
  sessionLauncherView,
  handoffRefusalMessage,
  type HandoffRefusal,
  launcherProfile,
  LauncherRequest,
  attachmentRefusal,
  sendRefusal,
  type SendRefusal,
  attachmentFailureNotice,
  rememberSessionAlias,
  resolveSessionAlias,
  sessionAdoptions,
  storedAskValue,
  type SessionAlias,
} from './composerview';
import { completePath } from './pathcompletion';
import { resolveDroppedUris, urisFromTransfer, type DroppedImage, type DropPlatform } from './droppeduris';
import {
  normalizePinnedSetups,
  normalizeSetupValues,
  pinValues,
  sameValues,
  unpinId,
  type CompleteSetupValues,
  type PinnedSetup,
} from './domain/session-setups';
import { setupListing, type PinSetupRequest } from './view/launcher';
import { claudeSkillPath } from './claudeskillpath';
import {
  AgentPrompt,
  Ask,
  AskAnswer,
  CodexEffectiveMode,
  McpServer,
  ModelChoice,
  PromptEntry,
  WireActivity,
} from './agentwire';
import { readerCarry } from './compactrequest';
import {
  PromptAssetCompletionBook,
  StoredPromptAsset,
  PromptAssetInput,
  PromptAssetStagingOperation,
  adoptPromptAssetOperationTarget,
  agentTakesAsset,
  assetBatchRefusal,
  claudePdfOverBudget,
  stagedAssetMime,
  deleteStagedPromptAssets,
  mergePromptAssets,
  normalizePromptAssetBook,
  pastedAssetName,
  promptAssetReleaseIndexes,
  promptAssetsFromStored,
  promptAssetsSafeToDelete,
  resolvePromptAssets,
  stagePromptAssets,
  storedAssetsForPrompt,
  unsupportedPromptAsset,
  validatePromptAssetBatch,
} from './promptassets';
import { fillPanelText, panelValues } from './paneltext';
import { dispatchPanelToHost, parsePanelToHost } from './webview/protocol.ts';
import type { PanelUsageMetrics } from './panelusage.ts';
import {
  HostReadPersistence,
  ReadPersistenceUnknownError,
  ReadPublicationError,
  preserveHostRead,
  readMovedOnlyFor,
  projectAgentRead,
  currentAgentRead,
  reduceReadOperation,
  type AgentReadRecord,
  type AgentReadSource,
  type ReaderReadEvent,
} from './domain/read.ts';
import { SessionReadObservations, runSessionRead, requesterOf } from './sessionwrites.ts';
import { RowDeltaSender, type RowLists } from './webview/row-deltas.ts';
import { withRecoveredCommits } from './childartifacts.ts';
import {
  hasImageReference,
  imageFileFor,
  imagePathFor,
  ImageResolver,
  linkTargetIsImage,
  renderRichMarkdown,
  VISUALIZATION_SCHEME,
  visualizationPath,
} from './richtext';
import {
  SessionSpendSource,
  SessionSpendSourceIndex,
  SpendFileIndex,
  type SpendRecordView,
  type SpendPendingAnswers,
  type SpendSourcePending,
  SessionFiguresCache,
  SpendCoverage,
  type SessionRailFacts,
  SubagentDirectoryCache,
  discoverClaudeSessionSpendSources,
  claudeSessionSpendSourceSteps,
  spendFileIsClaudeChild,
  spendRecordAgent,
  discoverCodexSpendSources,
  indexSpendFile,
  invalidateSpendFileNormalization,
  loadSpendLedger,
  normalizeSpendFile,
  normalizeWorkspace,
  prepareProjectSpendViewSteps,
  type ProjectSpendView,
  compressedSpendDisplayFiles,
  projectSpendDisplayFiles,
  truncateProjectSpendView,
  pruneSpendFilesWithResult,
  projectSpendHistoryCutoff,
  projectSpendOfferDecision,
  projectSpendWindows,
  type SpendSourceRevision,
  publicProjectSpendPrice,
  saveSpendLedger,
  sessionSpendPartsBySession,
  type SessionSpendCoverage,
  dispatchedSpendPartsBySession,
  spendSourceHeld,
  sessionLifetimeDisplayFiles,
  sessionTurnStatsBySession,
  spendRecordChangesRail,
  sessionCacheFactsBySession,
  sessionRailFactsBySession,
  projectSpendWorkspace,
  PROJECT_SPEND_SAVE_MAX_MS,
  spendRecordHoldsLongLine,
  releaseSpendHeldLine,
  PROJECT_SPEND_SAVE_MS,
  projectSpendSaveRetryDelay,
  type CacheExpiryFacts,
  saveSpendLedgerAsync,
  snapshotSpendLedger,
  spendLedgerFile,
  SpendLedgerSaveQueue,
  SPEND_LEDGER_SHUTDOWN_MS,
  type SpendLedgerSaveEntry,
  type SpendLedgerSaveOutcome,
} from './projectspend';
import {
  IconTheme,
  LanguageTable,
  LanguageContribution,
  buildLanguageTable,
  parseIconTheme,
  resolveIcon,
  fontFor,
  usableFonts,
  familyFor,
  fontFaceRules,
} from './icontheme';
import { SessionNames, sessionLabelOf, storedSessionName, transcriptIdentity, type SessionName } from './sessionnames';
import {
  answerSessionRename,
  InitialNameOperation,
  NAME_STATES_WITHOUT_NAME,
  restoreInitialSessionNames,
  sessionRenameTitle,
  type InitialSessionName,
  type InitialNameSubscription,
  requestSessionRename,
  sessionRenameOpening,
  type SessionRenameResult,
} from './sessionrename';
import {
  CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
  METADATA_GENERATIONS,
  DerivedCacheCheckpointState,
  DerivedTitleEntry,
  agentRunScanPending,
  agentRunScanUnread,
  carryDerivedTitleFacts,
  derivedTitleCacheRevision,
  derivedTitleCacheStats,
  derivedTitleStats,
  loadDerivedCache,
  type DerivedCacheSources,
  METADATA_EXHAUSTED_RULE,
  onlyGrew,
  railEnrichmentNeeds,
  withMetadataCoverage,
  saveDerivedCache,
  scanForRailEnrichment,
  SessionFactFigures,
  shownTitleFacts,
  shownTurnStarts,
  withAgentRunScanProgress,
  withoutHeldStarts,
  withRailEnrichment,
  withSessionName,
  type CarriedName,
  type ClaudeChildReferenceCacheEntry,
  type SavedDiscoveryLinks,
  savedLinksRefusal,
  type SavedSpendSources,
  admittedSpendSources,
  savedSpendSourcesOf,
  savedSpendFilesOf,
  sameSavedSpendFiles,
  savedSpendSourcesRefusal,
  loadSavedSpendSources,
  saveSavedSpendSources,
  SAVED_SPEND_SOURCES_FILE,
} from './derivedcache';
import { drawnSessionCards } from './sessiondetails';
import {
  SessionHistory,
  HistoryPageOutcome,
  afterHistoryPage,
  afterHistoryRequest,
  historyBudgetBytes,
  historyBytes,
  historyEvictions,
  historyOfOtherPath,
  historyPageReads,
  historyRecordsOutside,
  historyRequestContinues,
  retainDisplacedWindow,
  olderHistoryControl,
  olderHistoryPossible,
  historyStateAfterRevision,
  staleCursorIsStuck,
  startSessionHistory,
} from './historypages';
import { ClaudeHistoryCursor } from './claudehistory';
import { CodexHistoryCursor, type CodexForwardCheckpoint } from './codexhistory';
import {
  BoundedTrailingScheduler,
  IntegrityScheduler,
  CATALOG_REFRESH_DEADLINE_MS,
  CATALOG_WALK_DEADLINE_MS,
  DISPATCH_FIGURES_REFRESH_MS,
  QUIET_POLL_PROMPT_FILE_LIMIT,
  mergeRefreshRequests,
  settleWalkFold,
  COLD_PASS_PAINT_LIMIT_MS,
  listedFilesFor,
  PendingWatcherWake,
  PollDirectoryGate,
  RefreshRequest,
  ScheduledRun,
  childEventNamesFiles,
  childEventRefreshes,
  sessionDirectoryOwners,
  unknownPathExtension,
  unknownPathShapes,
  watcherRefreshDecision,
  backstopListingReady,
  foreignRolloutPaths,
  type BackstopOnlyEvidence,
  type UnknownPathShape,
  POLL_BACKSTOP_WALK_MS,
  type CatalogWalkTimes,
  type PollDirectories,
} from './scheduler';
import {
  PanelPerformanceCounters,
  createPerformanceCaptureFile,
  messageByteBudget,
  projectPerformanceDiagnostics,
  savePerformanceDiagnosticsSnapshot,
  serializedMessageBytes,
  timedHostStep,
  type LedgerSaveOperation,
  type PerformanceEventSink,
  type StartupMilestone,
} from './performancediagnostics';
import {
  DIAGNOSTICS_LOG_DIRECTORY,
  DiagnosticsLog,
  StartupThresholdWatch,
  StartupHistory,
  HostHealth,
  type HostHealthOutcome,
  createDiagnosticsLog,
  readStartupArtifact,
  silentDiagnosticsLog,
} from './diagnosticslog';
import { SessionLoadingLine, type SessionLoadingBlocker, type SessionLoadingPath } from './sessionloadingline';
import {
  RailPayloadInput,
  PayloadRows,
  RailPayloadRows,
  advanceRailClock,
  messageFieldBytes,
  railClockDue,
  railClockOf,
  type RailClock,
  railInputKey,
  railInputChanges,
  railMessage,
  railPayload,
  railWordingDay,
  renderPayload,
  sameRailInputs,
  selectionPayload,
  type RailInputKey,
} from './payload';
import {
  ProgressiveWorker,
  acceptsProgressiveResult,
  metadataReadBudget,
  preservesLoadedHistory,
  repositoryScopeRunner,
  sameProgressiveRevision,
  unreadHeadBytes,
  INITIAL_RAIL_READ_BYTES,
  RAIL_ENRICHMENT_READ_BYTES,
  type DispatchSessionFacts,
  type ProgressiveCheckpoint,
  type ProgressiveInput,
  type ProgressiveResult,
} from './progressiveworker';
import { panelShell } from './paneldevelopment';

// The panel presents the session list and timeline. File views read recorded edits
// and first-touch snapshots. The webview supports variable-height turn cards.

// The members of the built-in Git extension's API, version 1, that Arc reads.
// The wall time of each part of one catalog enumeration that the counters time on their own, in milliseconds.
// `time` adds the duration of one call to its part. A call inside another timed call adds nothing.
interface CatalogEnumerationParts {
  ms: Record<ListingPart | 'prompts', number>;
  time: ListingTimer;
}

// The prompt admission work of a discovery request. `discoveryWaitMs` adds the time that the request waited for the worker.
interface DiscoveryWork {
  bytes: number;
  sources: number;
  reads: number;
  unknown: Set<string>;
  discoveryWaitMs?: number;
}

// A session file whose complete scan found no prompt, and the revision of the file check that found the scan current.
interface PromptlessFile {
  readonly file: string;
  readonly revision: ReturnType<typeof fileRevisionOf>;
}

// What the opening reads of a Claude listing found, apart from the working directories.
interface ClaudeOpenings {
  observations: Pick<SessionCollisionObservation, 'source' | 'excluded'>[];
  // The transcripts whose opening could not be read.
  unavailable: Set<string>;
}

// The Claude half of a catalog walk, read in slices ahead of the commit. It holds no host state.
interface ClaudeWalk {
  folderPrint: string;
  listing: SourceEnumeration & { sessions: SessionFile[] };
  census: SourceEnumeration & { sessions: SessionFile[] };
  spendSources: ReturnType<typeof discoverClaudeSessionSpendSources>;
  openings: ClaudeOpenings;
  // The walk lists the saved openings of a cold pass. The pass can end during the slices, so the walk reads this at its start.
  seeded: boolean;
  // Whether watcher events reached the walk when it started. A stat held from a later turn can miss an earlier event.
  watching: boolean;
  // The time that the poll compares directory times with. A synchronous commit during the slices clears the pending clock.
  startedAt: number;
}

interface GitExtensionExports {
  getAPI?(version: 1): { readonly repositories: ReadonlyArray<{ readonly rootUri: vscode.Uri }> };
}

interface CacheEntry {
  key: string;
  agentKey: string;
  structuralKey: string;
  // The agent rows the Codex reader attached from a child's own opening record. A structured
  // clone drops the mark those rows carry, so a later refresh needs them named.
  structuralAgentIds?: readonly string[];
  revision: FileRevision;
  read: SessionRead;
  checkpoint?: ProgressiveCheckpoint;
  usedAt?: number;
  bytes?: number;
  checkpointBytes?: number;
}

interface AwaitingSessionRecord {
  sessionId: string;
  createdAt: number;
  agent: AgentKind;
  cwd: string | null;
}
interface WindowRead {
  read: SessionRead;
  maxTurns: number;
  revision: Pick<RevisionedRailCacheMark, 'mtimeMs' | 'size'>;
}
const TRANSCRIPT_TURN_LIMIT = 40;
const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;
// The delays before a partial compressed window reads again.
const COMPRESSED_RETRY_MS = [10_000, 60_000, 600_000];
const SEARCH_TAIL_BYTES = 16 * 1024 * 1024;
const POLL_INTERVAL_MILLISECONDS = 5 * 1000;
// A hidden panel does not poll, so a final response the transcript records late gets its own reads.
const RECORDED_REPLY_RETRY_MS = 1_000;

// Each source adapter owns the cursor for its next older page. The provider passes
// it back to that adapter and drops it when the source revision changes.
type HistoryCursor = ClaudeHistoryCursor | CodexHistoryCursor;

// A copy of `value` with the session's current speed selection. No selection leaves the field absent.
function carryServiceTier<T extends { serviceTier?: ServiceTier }>(value: T, tier: ServiceTier | undefined): T {
  const copy = { ...value };
  if (tier === undefined) delete copy.serviceTier;
  else copy.serviceTier = tier;
  return copy;
}

// Turns and compactions share the timeline. Both render their summary as Markdown.
type RenderCard = (TurnCard | CompactionCard) & { summaryHtml: string };

// The host code that asked to publish dispatched turn card costs, named in the performance counters.
type DispatchedCostsCaller =
  | 'refreshDiscovery'
  | 'spendOffer'
  | 'integrityCheck'
  | 'indexIdle'
  | 'hydrate'
  | 'checkpoint'
  | 'offerNoLedger'
  | 'indexFinished'
  | 'spendSources'
  | 'childrenProgress'
  | 'childrenComplete'
  | 'spendRefined'
  | 'historyCutoff';

// The writer that last set members pending, named in the performance counters of a grown member miss.
type DiscoveryPendingWriter =
  | 'none'
  | 'partialReply'
  | 'unsettledReply'
  | 'acceptedUnsettled'
  | 'catalogMismatch'
  | 'cachedLinks'
  | 'spendUnheld';

// The scope text and source roots that physical membership checks share within one synchronous run.
type PhysicalMembershipHeld = { scope?: string; claude?: string[]; codex?: string[] };

// Why an accepted catalog holds no session read revision, named in the performance counters.
type AcceptedUnsettledCause =
  | 'pendingSet'
  | 'enumeration'
  | 'admission'
  | 'unknownChild'
  | 'sizeMismatch'
  | 'identityMismatch'
  | 'heldRowUnanswered'
  | 'listedRowUnanswered';

// The gate that kept a targeted watcher wake off the grown member route, named in the performance counters.
type GrownMemberMiss =
  | 'undiscovered'
  | 'membersUnsettled'
  | 'ownedPath'
  | 'walkListed'
  | 'noPaths'
  | 'notMember'
  | 'noHeldFacts'
  | 'statFailed'
  | 'identityChanged'
  | 'shrunk';

// Escape less-than signs in JSON embedded in a script element. An unescaped
// closing script tag ends the element even when it occurs inside a JSON string.
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

// The reply to a launch that started no worker. The reason names why. A refusal before the dispatch receipt is reserved carries no launch ID. A dispatch that delivery refuses carries its launch ID.
function launchRefusal(request: import('./sessionrequests').SessionRequest, reason: string, launchId?: string) {
  return {
    version: 1,
    status: 'refused',
    reason,
    requester: request.requester,
    ...(launchId ? { launchId } : {}),
  };
}

function messageBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

// Retained diff text budget across the window. keepSides preserves every side of
// the current diff, so a single diff can exceed this budget.
const PATCH_BUDGET_BYTES = 8 * 1024 * 1024;
// How long a panel action waits for a worker read before it gives up.
const ACTION_READ_DEADLINE_MS = 5_000;
const TRANSCRIPT_WAKE_MAX_MS = 1_000;
const DERIVED_CACHE_CHECKPOINT_MS = 5 * 60 * 1000;

// Read the editor's mouse-navigation setting for the webview. The workbench's
// mouse listener does not receive events inside this frame.
function mouseNavigates(): boolean {
  return vscode.workspace.getConfiguration('workbench.editor').get<boolean>('mouseBackForwardToNavigate', true);
}

// Batch direct activity updates received within this interval into one post.
const LIVE_ACTIVITY_POST_MS = 150;
const LIVE_ACTIVITY_LIMIT = 60;
const LIVE_ACTIVITY_STALE_MS = 30 * 60 * 1000;

// Bound the session list's displayed name because every row travels in each
// render and session list post. Other surfaces retain their separate labels.
const RAIL_NAME_LIMIT = 200;
// Compressed backfill batches that arrive within this time apply as one.
const COMPRESSED_ROWS_APPLY_MS = 2_000;

interface HeldActivity extends TimedWireActivity {
  seenAt: number;
}

// The store entry for one file, out of a manifest already read. Path shapes differ between
// the transcript and the store, so both sides are normalized. Kept apart from the read so a
// diff of many files parses the manifest once rather than once per file.
function pendingIn(manifest: Manifest | null, filePath: string): ManifestEntry | null {
  if (!manifest) {
    return null;
  }
  const wanted = normalizeFsPath(filePath);
  const entry = manifest.files.find((f) => normalizeFsPath(f.path) === wanted);
  if (!entry || !fileDiffersOnDisk(entry)) {
    return null;
  }
  return entry;
}

// Ordinary response links open local paths with optional line ranges.
// Explicit file citations retain literal absolute paths and open only after a press.
async function openLink(
  href: string,
  column: vscode.ViewColumn,
  literal: boolean | 'directory' = false,
  opening?: LinkOpening,
): Promise<void> {
  if (
    literal &&
    !nativeCitationPath(href, process.platform) &&
    !(
      literal === 'directory' &&
      process.platform === 'win32' &&
      !/[\u0000-\u001f\u007f]/.test(href) &&
      /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(href)
    )
  )
    return;
  if (opening) {
    const destination: LinkDestination =
      literal === true
        ? { kind: 'fileCitation', path: href }
        : /^https?:/i.test(href)
          ? { kind: 'url', url: href }
          : { kind: 'path', path: href };
    const kind = linkBrowserKind(destination);
    if (!kind || (kind === 'web' ? opening === 'default' : opening === 'external')) return;
    if (
      kind === 'html' &&
      (vscode.env.remoteName !== undefined ||
        (vscode.workspace.workspaceFolders ?? []).some((folder) => folder.uri.scheme !== 'file'))
    ) {
      void vscode.window.showInformationMessage(`Arc: ${href} needs a local desktop window.`);
      return;
    }
    if (
      opening === 'integrated' &&
      !(await vscode.commands.getCommands(true)).includes('workbench.action.browser.open')
    ) {
      void vscode.window.showInformationMessage('Arc: the integrated browser is unavailable in this window.');
      return;
    }
    if (kind === 'web') {
      try {
        if (opening === 'integrated') await vscode.commands.executeCommand('workbench.action.browser.open', href);
        else if (!(await vscode.env.openExternal(vscode.Uri.parse(href))))
          throw new Error('The external browser did not open the link.');
      } catch (error) {
        void vscode.window.showInformationMessage(
          `Arc: did not open ${href}. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }
  }
  if (!literal && /^https?:\/\//i.test(href)) {
    await vscode.env.openExternal(vscode.Uri.parse(href));
    return;
  }
  const { target, from, to, fragment } = literal
    ? { target: href, from: -1, to: -1, fragment: null }
    : linkLocation(href);
  if (!target) {
    return;
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  const candidates = (
    literal
      ? [target]
      : linkCandidates(
          target,
          folders.map((f) => f.uri.fsPath),
        )
  ).map((file) => vscode.Uri.file(file));
  let failure: string | undefined;
  for (const uri of candidates) {
    let stat: vscode.FileStat;
    try {
      stat = await vscode.workspace.fs.stat(uri);
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== 'FileNotFound') {
        const detail = error instanceof Error ? error.message : String(error);
        failure ??= `Arc: cannot access ${uri.fsPath}. ${detail}`;
      }
      continue;
    }
    try {
      if (
        opening &&
        (!(stat.type & vscode.FileType.File) || stat.type & vscode.FileType.Directory || !linkTargetIsHtml(uri.fsPath))
      ) {
        failure ??= `Arc: ${uri.fsPath} is not an HTML file.`;
        continue;
      }
      if (opening) {
        if (opening === 'integrated')
          await vscode.commands.executeCommand('workbench.action.browser.open', uri.toString());
        else if (!(await vscode.env.openExternal(uri)))
          throw new Error('The default application did not open the file.');
        return;
      }
      if (stat.type & vscode.FileType.Directory) {
        if (literal === true) {
          void vscode.window.showInformationMessage(`Arc: ${target} is a folder.`);
          return;
        }
        // The Explorer view selects only folders inside a workspace folder and ignores any other folder.
        if (
          isInside(
            uri.fsPath,
            folders.map((f) => f.uri.fsPath),
          )
        ) {
          await vscode.commands.executeCommand('revealInExplorer', uri);
          return;
        }
        // A remote window's file manager runs on the local machine, not on the machine that holds the folder.
        if (vscode.env.remoteName !== undefined) {
          failure ??= `Arc: ${uri.fsPath} is outside the workspace and needs a local desktop window.`;
          continue;
        }
        // Finder launches a bundle folder that it opens, and a symbolic link can name a bundle under any name.
        // On macOS a folder with a listed launcher suffix or a final symbolic link is selected in its parent.
        if (
          process.platform === 'darwin' &&
          (stat.type & vscode.FileType.SymbolicLink || !externalOpenPath(uri.fsPath))
        ) {
          await vscode.commands.executeCommand('revealFileInOS', uri);
          return;
        }
        if (!(await vscode.env.openExternal(uri))) throw new Error('The file manager did not open the folder.');
        return;
      }
      if (literal === 'directory') {
        void vscode.window.showInformationMessage(`Arc: ${target} is not a folder.`);
        return;
      }
      if (literal && !(stat.type & vscode.FileType.File)) {
        void vscode.window.showInformationMessage(`Arc: ${target} is not a file.`);
        return;
      }
      // Open images in the editor's image viewer because showTextDocument rejects them.
      if (uri.scheme === 'file' && linkTargetIsImage(uri.fsPath)) {
        await vscode.commands.executeCommand('vscode.open', uri, { viewColumn: column });
        return;
      }
      if (uri.scheme === 'file' && linkTargetIsHtml(uri.fsPath)) {
        try {
          await vscode.commands.executeCommand('workbench.action.browser.open', uri.toString(true));
        } catch {
          void vscode.window.showInformationMessage(
            `Arc: VS Code did not open ${uri.fsPath} in the integrated browser.`,
          );
        }
        return;
      }
      if (uri.scheme === 'file' && linkTargetIsVideo(uri.fsPath)) {
        if (!(await vscode.env.openExternal(uri))) {
          throw new Error('The default application did not open the video.');
        }
        return;
      }
      if (uri.scheme === 'file' && linkTargetIsMarkdown(uri.fsPath)) {
        const previewUri = fragment ? uri.with({ fragment }) : uri;
        try {
          await vscode.commands.executeCommand('vscode.openWith', previewUri, 'vscode.markdown.preview.editor', column);
        } catch {
          void vscode.window.showInformationMessage(`Arc: VS Code did not open ${uri.fsPath} in Markdown Preview.`);
        }
        return;
      }
      const selection = from >= 0 ? new vscode.Range(from, 0, to, 0) : undefined;
      try {
        await vscode.window.showTextDocument(uri, { selection, preview: true, viewColumn: column });
      } catch (error) {
        if (vscode.env.remoteName !== undefined || !(await externalOpenEligible(uri.fsPath))) throw error;
        if (!(await vscode.env.openExternal(uri))) {
          throw new Error('The default application did not open the file.', { cause: error });
        }
      }
      return;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      failure ??= `Arc: did not open ${uri.fsPath}. ${detail}`;
    }
  }
  void vscode.window.showInformationMessage(
    failure ?? (literal === 'directory' ? `Arc: no folder at ${target}.` : `Arc: no file at ${target}.`),
  );
}

// Open a response image in the editor's viewer. imagePathFor checks the path
// against open folders again and preserves literal percent signs in filenames.
async function openImage(target: string, column: vscode.ViewColumn): Promise<void> {
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const file = imagePathFor(target, folders);
  if (!file) {
    void vscode.window.showInformationMessage(`Arc: ${target} is outside this workspace.`);
    return;
  }
  try {
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), { viewColumn: column });
  } catch {
    void vscode.window.showInformationMessage(`Arc: no image at ${file}.`);
  }
}

// A visualization reference is local HTML produced for an interactive response. It is
// opened only after the reader presses its named button, and never injected into the panel.
async function openVisualization(target: string): Promise<void> {
  const file = visualizationPath(`${VISUALIZATION_SCHEME}${encodeURIComponent(target)}`);
  if (!file) {
    void vscode.window.showInformationMessage('Arc: This visualization reference is invalid.');
    return;
  }
  const uri = vscode.Uri.file(file);
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type === vscode.FileType.Directory) {
      throw new Error('not a file');
    }
    await vscode.env.openExternal(uri);
  } catch {
    void vscode.window.showInformationMessage('Arc: This visualization is no longer available.');
  }
}

// The icon theme a reader who has never chosen one is looking at.
const DEFAULT_ICON_THEME = 'vs-seti';

// A finished `@font-face` rule for the panel, and the family name a glyph asks for it by.
// The rule is built here because only the extension knows where the font file is and can
// turn it into a URI the webview may fetch.
type FontFaceRule = string;

// The theme's icon for one file, in the shape the card carries it.
type ThemedIcon = Pick<RowIcon, 'glyph' | 'image'>;

// The reader's colour theme, which decides whether the icon theme's `light` block applies.
// The same file resolves to two different icons across that switch, which is why the panel
// listens for it.
function isLightColourTheme(): boolean {
  const kind = vscode.window.activeColorTheme?.kind;
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
}

// Every language every installed extension declares. `packageJSON` is already parsed and in
// memory, so this costs no disk reads.
function languageContributions(): LanguageContribution[] {
  const contributions: LanguageContribution[] = [];
  for (const extension of vscode.extensions.all) {
    try {
      const languages = extension.packageJSON?.contributes?.languages;
      if (Array.isArray(languages)) {
        contributions.push(...languages);
      }
    } catch {
      /* Skip extensions whose manifests cannot be read. */
    }
  }
  return contributions;
}

// Resolve the configured icon theme through its installed extension contribution.
function locateIconTheme(): { file: vscode.Uri; dir: vscode.Uri; root: vscode.Uri } | null {
  const configured = vscode.workspace.getConfiguration().get<string | null>('workbench.iconTheme');
  // Unset means the default. Set to nothing means the reader turned file icons off, and the
  // panel follows the explorer rather than drawing icons it has stopped showing.
  const wanted = configured === undefined ? DEFAULT_ICON_THEME : configured;
  if (!wanted) {
    return null;
  }
  for (const extension of vscode.extensions.all) {
    let themes: unknown;
    try {
      themes = extension.packageJSON?.contributes?.iconThemes;
    } catch {
      continue;
    }
    if (!Array.isArray(themes)) {
      continue;
    }
    for (const theme of themes) {
      if (!theme || theme.id !== wanted || typeof theme.path !== 'string') {
        continue;
      }
      const file = vscode.Uri.joinPath(extension.extensionUri, theme.path);
      return { file, dir: vscode.Uri.joinPath(file, '..'), root: extension.extensionUri };
    }
  }
  return null;
}

// Cache the configured icon theme until it changes. Unavailable themes, invalid
// JSON, and missing fonts leave files with their lettered badges.
class IconThemeSource {
  private read = false;
  private theme: IconTheme | null = null;
  private themeDir: vscode.Uri | null = null;
  private themeRoot: vscode.Uri | null = null;
  // Cache installed language contributions separately from the selected icon theme.
  private languages: LanguageTable | null = null;

  // Called when the reader picks a different icon theme. The language table is left alone.
  forget(): void {
    this.read = false;
    this.theme = null;
    this.themeDir = null;
    this.themeRoot = null;
  }

  private load(): void {
    if (this.read) {
      return;
    }
    this.read = true;
    try {
      if (!this.languages) {
        this.languages = buildLanguageTable(languageContributions());
      }
      const found = locateIconTheme();
      if (!found) {
        return;
      }
      // Remove a byte-order mark before parsing the theme JSON.
      const text = fs.readFileSync(found.file.fsPath, 'utf8').replace(/^\uFEFF/, '');
      const theme = parseIconTheme(JSON.parse(text));
      if (!theme) {
        return;
      }
      // Exclude missing font sources so unresolved glyphs retain the lettered badge.
      const dir = found.dir.fsPath;
      this.theme = {
        ...theme,
        fonts: usableFonts(theme.fonts, (p) => fs.existsSync(path.join(dir, p))),
      };
      this.themeDir = found.dir;
      this.themeRoot = found.root;
    } catch {
      /* a theme that cannot be read leaves every row on its lettered badge */
    }
  }

  // The folders the panel may load a font or an image out of. The theme lives in someone
  // else's extension, so the webview has to be told where that is by name.
  roots(): vscode.Uri[] {
    this.load();
    return this.themeRoot ? [this.themeRoot] : [];
  }

  // Build font-face rules with webview URIs after resolving the theme's font files.
  fontFaces(webview: vscode.Webview): FontFaceRule[] {
    this.load();
    const dir = this.themeDir;
    if (!this.theme || !dir) {
      return [];
    }
    return fontFaceRules(this.theme, (p) => webview.asWebviewUri(vscode.Uri.joinPath(dir, p)).toString());
  }

  // The theme's answer for one file, or nothing when it has none.
  iconFor(filePath: string, webview: vscode.Webview, light: boolean): ThemedIcon | null {
    this.load();
    if (!this.theme) {
      return null;
    }
    const icon = resolveIcon(this.theme, this.languages, filePath, light);
    if (!icon) {
      return null;
    }
    if (icon.kind === 'image') {
      if (!this.themeDir) {
        return null;
      }
      try {
        return { image: webview.asWebviewUri(vscode.Uri.joinPath(this.themeDir, icon.path)).toString() };
      } catch {
        return null;
      }
    }
    const font = fontFor(this.theme, icon);
    // A glyph with no font behind it draws as an empty box, which is worse than the badge.
    if (!font) {
      return null;
    }
    return {
      glyph: {
        character: icon.character,
        font: familyFor(this.theme, font),
        size: font.size,
        colour: icon.colour,
      },
    };
  }
}

// Focus commands for the editor's first eight groups. vscode.changes has no
// column option, so the target group must receive focus before it opens.
const FOCUS_GROUP = [
  'workbench.action.focusFirstEditorGroup',
  'workbench.action.focusSecondEditorGroup',
  'workbench.action.focusThirdEditorGroup',
  'workbench.action.focusFourthEditorGroup',
  'workbench.action.focusFifthEditorGroup',
  'workbench.action.focusSixthEditorGroup',
  'workbench.action.focusSeventhEditorGroup',
  'workbench.action.focusEighthEditorGroup',
];

const PANEL_TYPE = ARC_IDENTITY.panelType;
// Where the panel's remembered state is kept. Workspace scope, not global: session ids, turn
// keys and folds all name things in this workspace, and a global copy would carry one
// project's folded sessions into another's list.
const STATE_KEY = ARC_IDENTITY.panelStateKey;
// Delay before an unsent prompt is saved to workspace storage.
const DRAFT_SAVE_MS = 1000;
const PANEL_TITLE = ARC_IDENTITY.productName;
const PANEL_OPTIONS = {
  retainContextWhenHidden: true,
  enableFindWidget: true,
} satisfies vscode.WebviewPanelOptions;

// Identify a newly created tab, a restored tab, or a replacement for a restored
// tab with stale panel options. Startup diagnostics retain this origin.
type PanelOrigin = 'created' | 'serializer' | 'serializer-replaced';

// The provider accesses its webview tab through this interface. WebviewPanel
// supports tabs in the editor area and the editor's side and bottom panes.
interface PanelHost {
  readonly webview: vscode.Webview;
  active(): boolean;
  visible(): boolean;
  onDidChangeVisibility(listener: () => void): vscode.Disposable;
  onDidDispose(listener: () => void): vscode.Disposable;
}

type PanelRowSender = RowDeltaSender & {
  acceptedCards?: Map<string, unknown>;
  acceptedWindow?: SessionRead;
  cardPost?: number;
  acceptedCardPost?: number;
};

interface QueuedEditOffer {
  id: string;
  session: string;
  browserSession: string;
  revision: number;
}

function panelHost(panel: vscode.WebviewPanel): PanelHost {
  // Focus changes also emit view-state events. Only visibility transitions notify the page.
  let was = panel.visible;
  return {
    webview: panel.webview,
    active: () => panel.active,
    visible: () => panel.visible,
    onDidChangeVisibility: (l) =>
      panel.onDidChangeViewState(() => {
        if (panel.visible === was) {
          return;
        }
        was = panel.visible;
        l();
      }),
    onDidDispose: (l) => panel.onDidDispose(l),
  };
}

// The lifetime figures a rail post holds by identity. Read-only, so a figure is replaced and
// never edited in place.
type LifetimeFigures = Readonly<{
  stats: Readonly<Record<string, readonly Readonly<SessionStatChip>[]>>;
  costs: Readonly<Record<string, Readonly<SessionCostTotal>>>;
  contextDetails: Readonly<Record<string, Readonly<SessionContextDetail>>>;
  cacheExpiryCounts: Readonly<Record<string, Readonly<CacheExpiryCountFact> | null>>;
  // Main returns and source-tagged native child facts, by session.
  cacheExpiryFacts: Readonly<Record<string, Readonly<CacheExpiryFacts>>>;
  // What each dispatched session adds to each session above it, by receiving session and then by
  // dispatched session. Only turn cards read it. The rail and the heading never do.
  dispatched: Readonly<Record<string, Readonly<Record<string, HeldDispatchedCost>>>>;
}>;

// A dispatched session's contribution as the figures cache holds it: priced parts, whether it
// is short, and its own transcript with the record that the ledger queue is asked about when a
// card draws.
interface HeldDispatchedCost {
  costs: DispatchedSessionCost['costs'];
  short: boolean;
  own?: { file: string; record: SpendRecordView | undefined };
}

// A session's stat facts as the metadata figure caches hold them. Read-only, so the facts are
// replaced and never edited in place.
type HeldStatFacts = {
  readonly turns: readonly Readonly<SessionStatTurnFacts>[];
  readonly compactions: readonly Readonly<SessionStatCompactionFacts>[];
} | null;

// Hold lifetime figures for the session list and heading separately from dispatched
// contributions used by turn cards. Either set can be absent independently.
interface SessionHeldFigures {
  lifetime?: SessionLifetimeFigures;
  dispatched?: Record<string, HeldDispatchedCost>;
}

// A session's held figures before the model display names. `lifetime` draws the lifetime figures
// with the names from inputs it already holds. New names read no file, run no spend-part function, and price no dispatched cost.
interface SessionPricedFigures {
  lifetime?: (labels: ModelLabels | undefined) => SessionLifetimeFigures;
  dispatched?: Record<string, HeldDispatchedCost>;
}

interface SessionLifetimeFigures {
  stats: SessionStatChip[];
  cost: SessionCostTotal;
  contextDetail: SessionContextDetail | null;
  // The exact cache-expiry return count `cache-expiry:` matches on, and whether it is a floor.
  // Null where the session's primary source is not yet a complete, fully scanned single source.
  cacheExpiryCount: CacheExpiryCountFact | null;
  // The heading's aggregate facts and the sources used for turn attribution.
  cacheExpiryFacts: CacheExpiryFacts | null;
}

interface ClearSettlement {
  source: string;
  session: string;
  // The sessions that this clear moved to, oldest first. `session` holds the newest.
  successors: string[];
  state: ComposerState;
  queued: QueuedSubmission | null;
  request: 'clear' | 'new';
  resetId: string;
  preservePayload: boolean;
  recoveryId?: string;
  delivery: PromptDelivery | null;
}

interface ClearRoute {
  successor: string;
  hosts: Map<PanelHost, number | null>;
}

import { mergeSubmittedPrompts, type SubmittedPrompt } from './webview/state';

interface SelectionWork {
  sessionId: string;
  generation: number;
  controller: AbortController;
  host?: PanelHost;
  scope?: string;
}

// Rail statuses that report work still running in a session, including background children and commands.
const ACTIVE_RAIL_STATUSES: ReadonlySet<string> = new Set(['running', 'waiting', 'subagents', 'background']);

// Reader messages that carry an instruction or setting for a session. Draft text is not one.
// An `answerAsk` message is reported separately because it can approve the requesting command.
const READER_INSTRUCTIONS: ReadonlySet<string> = new Set([
  'sendPrompt',
  'compact',
  'stopTurn',
  'pick',
  'dequeue',
  'acceptQueuedEdit',
]);

// An applied defaults reading the panel holds, with the request that produced it.
interface HeldDefaults {
  agent: 'claude' | 'codex';
  cwd: string;
  model: string;
  defaults: AppliedDefaults;
  // The invalidation revision whose read this value started or answered. An older revision marks a carried value.
  revision: number;
}

// A first catalog that the saved links of the previous activation can publish.
interface CachedLinksCatalog {
  readonly references: readonly ClaudeChildSessionReference[];
  readonly children: readonly ClaudeChildSessionFile[];
  readonly sessions: SessionFile[];
}

// Host state that a computation of every listed session reads, by identity or by value. `basisInputMoved` compares it with the
// state that the host holds now.
interface BasisInputs {
  readonly catalog: readonly SessionFile[];
  readonly scope: string;
  readonly rows: readonly { id: string }[];
  readonly names: string;
  readonly parents: ReadonlyMap<string, SessionParentEdge>;
  readonly spend: string;
  readonly drafts: string;
  readonly titles: ReadonlyMap<string, DerivedTitleEntry>;
  readonly compressed: number;
  readonly running: ReadonlySet<string>;
  readonly asks: readonly unknown[];
  readonly exits: ReadonlySet<string>;
  readonly children: readonly ClaudeChildSessionFile[];
  readonly references: readonly ClaudeChildSessionReference[];
  readonly saved: PanelState;
  readonly prompted: readonly string[] | undefined;
  readonly agentRuns: readonly string[] | undefined;
  // The clock of the computation. A selection or a poll at an earlier time finds the state moved.
  readonly at: number;
  readonly dispatchPending: boolean;
  readonly figures: number;
  // The count of sessions that this window started, which the agent-run answer of every row reads.
  readonly ownSessions: number;
}

// What the last computation of every listed session read, by identity or by value. A selection that finds the same state
// computes only the sessions in its scope. Every other session keeps the rows, figures and order of that computation.
interface SelectionBasis extends BasisInputs {
  readonly day: string;
  // The lifetime rail facts that the computation read for its outcomes.
  readonly lifetime: Readonly<Record<string, SessionRailFacts>> | undefined;
  // The sessions whose rows the computation drew as shown.
  readonly shown: ReadonlySet<string>;
}

// What a refresh of the held catalog, or a walk that kept the settled discovery, read when it named no path, read no file
// and asked for no follow-up. A poll that finds the same state and a clock before `until` would take the exit that renders
// nothing, so it runs no refresh.
interface QuietBasis {
  readonly inputs: BasisInputs;
  // The held catalog, and its row that the poll's refresh checks, which is the first row of the shown session.
  readonly listing: { folders: string; sessions: SessionFile[] };
  readonly shownSource: SessionFile | undefined;
  readonly showing: string | null;
  readonly hostSessions: string;
  readonly changed: number;
  readonly metadata: number;
  readonly facts: number;
  readonly dispatchFacts: ReadonlyMap<string, DispatchSessionFacts>;
  // The inputs of the lifetime rail facts that outcomes read.
  readonly spend: readonly unknown[];
  // The version of each child file that the live child check read.
  readonly childVersions: ReadonlyMap<string, string>;
  // The shown rows and the agent stamp of the listing signature. The stamp reads child spend bands from the clock and the
  // files of nested and Codex children. A poll computes it again for these rows.
  readonly agentRows: readonly SessionFile[];
  readonly agents: string;
  // The session files whose complete scan found no prompt, with the revision that the refresh's prompt check read.
  readonly promptFiles: readonly PromptlessFile[];
  // The earliest time at which a running turn, a live child, a counted background command or a held dispatch fact changes
  // with no file change.
  readonly until: number;
}

// The last refresh walk that started while a walk was owed. `through` counts the owed batches before its start. `next`
// holds the monotonic time of the first later batch, and `controller` names the refresh. `complete` is true when both
// enumerations of the refresh's last walk were complete as that walk ended. `undelivered` counts the render posts to
// visible, ready panels that have not resolved as accepted.
interface OwedWalkServe {
  through: number;
  next: number | null;
  controller: AbortController;
  complete: boolean;
  undelivered: number;
}

export class PanelProvider implements vscode.Disposable {
  private submissionWrites: Promise<void> = Promise.resolve();
  private submissionsInFlight = new Set<string>();
  private readerDeliveries = new Map<string, number>();
  private submittingDrafts = new Map<
    string,
    { revision: number; commentIds: readonly string[]; assets: readonly StoredPromptAsset[] }
  >();
  private draftRevisions = new Map<string, number>();
  // Connected Remote Control by session id, with the link that passed `remoteControlLink` or null.
  // Memory only: the link never enters saved drafts or workspace state.
  private remoteControl = new Map<string, { url: string | null }>();
  // Pending and late results follow adoption even after navigation aliases expire. Retirement invalidates their displayed identity.
  private remoteControlDrafts = new Map<string, { draft: NewSessionDraft; session: string | null }>();
  private clearingDraftRevision: { session: string; revision: number } | null = null;
  private panelRecoveryWaiters = new Map<string, { resolve(): void; reject(error: unknown): void }>();
  private disposed = false;
  // Panel usage metrics, present only while their folder existed at activation.
  usageMetrics: PanelUsageMetrics | undefined;
  private attachmentHandoffs = new Set<AbortController>();
  // Attached panel hosts, including tabs restored while another panel is open.
  private hosts: PanelHost[] = [];
  private readonly hostSessions = new Map<PanelHost, string>();
  private readonly hostPreviousSessions = new Map<PanelHost, string>();
  // Set only while a panel message runs. `send` captures it before delivery becomes async,
  // so a continuation can move the panel that submitted the prompt and no peer.
  private promptOriginHost: PanelHost | null = null;
  private readonly livePressHosts = new Map<string, PanelHost>();
  private readonly readyHosts = new Set<PanelHost>();
  private readonly pendingAdds: string[] = [];
  private readonly noticeSurvivesDraft = new Set<string>();
  private uriStagingSerial = 0;
  private readonly panelVisibility = createPanelVisibility<PanelHost>();
  private readonly progressiveWorker = new ProgressiveWorker(
    undefined,
    () => this.diagnostics.enabled(),
    (file) => this.repeatedCoverage(file, 'worker'),
    (failure) => {
      this.diagnostics.warn('workerFailure', { ...failure });
      this.health?.sample('unknown', false);
    },
    (sample) => this.performanceCounters?.recordDiscoveryTransport?.(sample),
    () => this.performanceCounters?.recordWork('compressedDecodes'),
    (bytes) => this.performanceCounters?.recordWork('compressedStoreWriteBytes', bytes),
    (batch) => timedHostStep(this.performanceCounters, 'applyCompressedBatch', () => this.applyCompressedBatch(batch)),
    <T>(name: string, run: () => T): T => timedHostStep(this.performanceCounters, name, run),
  );
  private readonly commitRepositoryReservations = new CommitRepositoryReservations();
  private readonly commitRepositoryReplies = new Map<string, { key: string; reply: CommitRepositoryReply }>();
  private readonly lifetimeRail = new SessionFiguresCache<
    SessionRailFacts,
    Readonly<Record<string, SessionRailFacts>>
  >();
  private refreshGeneration = 0;
  private refreshController: AbortController | null = null;
  // The controller of the discovery continuation that holds the refresh slot.
  private discoveryContinuation: AbortController | null = null;
  // Continuations that a repository scope change left running after they lost the refresh slot.
  private keptContinuations?: Set<AbortController>;
  // The call that ends the diagnostic entry of each refresh and continuation, by its controller.
  private refreshEntryEnds?: WeakMap<AbortController, () => void>;
  private pendingRefresh: RefreshRequest | null = null;
  private refreshDeadline: ReturnType<typeof setTimeout> | null = null;
  private refreshOverdue = false;
  private selectionGeneration = 0;
  private metadataReadIntent: { sessionId: string; generation: number } | null = null;
  private previousSelection: string | null = null;
  private selectionWork: SelectionWork | null = null;
  private selectionWorks = new Map<string, SelectionWork>();
  // The read failure of each session file, with the selection generation in which a panel draws it.
  private selectionFailures = new Map<string, { sessionId: string; generation: number; revision: FileRevision }>();
  // The selection generation in which each session file spent its one reread of an interrupted window, and whether a
  // second interruption then failed the window.
  private interruptedRereads = new Map<string, { generation: number; failed: boolean }>();
  // The selection generation whose compressed rollout still needs its hash check, or null when no check is owed.
  private compressedCheck: number | null = null;
  // The compressed rollout whose decoded body the worker holds: the path of the latest window or page request that
  // opened one.
  private compressedBodyFile: string | null = null;
  // Retries of a partial compressed window, by selection generation, and the timer of the next one.
  private compressedRetry: { generation: number; count: number; timer: ReturnType<typeof setTimeout> | null } | null =
    null;
  // Compressed rollouts already named in the output channel for skipped records, and whether the missing decoder was.
  private readonly compressedSkipsNamed = new Set<string>();
  private compressedDecoderNamed = false;
  // The newest session menu's host. Native commands carry no webview identity.
  private detailsMenuArm: { host: PanelHost; session: string; browserSession: string; at: number } | null = null;
  private linkMenuArm: { host: PanelHost; token: string; destination: LinkDestination; at: number } | null = null;
  private composerMenuArm: { host: PanelHost; at: number } | null = null;
  // Native selected-text commands carry no host identity. The armed host supplies the selected text.
  private selectedTextMenuArm: {
    host: PanelHost;
    session: string;
    key: string;
    at: number;
    copyLabels?: boolean;
  } | null = null;
  // The editor tab that the open command reveals on subsequent presses.
  private editorPanel: vscode.WebviewPanel | null = null;
  private readonly editorIconPaths: { light: vscode.Uri; dark: vscode.Uri };
  // The tab's adoption origin. Revealing the tab preserves this value.
  private editorPanelOrigin: PanelOrigin | null = null;
  // The column used by the last beside-opened diff. `besideColumn` checks whether it remains usable.
  private lastBeside: number | null = null;
  // Cache commit-viewer command availability on the first commit-opening request.
  private canOpenCommit: boolean | null = null;
  private cache = new Map<string, CacheEntry>();
  // Background commit reads refresh affected turns without delaying the initial render.
  private repositoryCommits = new RepositoryCommits(
    nodeGitRunner(undefined, undefined, { recorder: this, caller: 'repositoryCommits' }),
    () => this.refreshFrom('repository-commits', true, true),
  );
  // The end of a round of checks requests a `commit-repositories` refresh. An unmerged refresh of that reason skips the
  // validation of proofs that went out of date. Capture and rebind still run. A request merged with another reason runs
  // as `coalesced` and validates them. `CommitRepositories` spaces redraw requests at least 5 s apart.
  // Each saved row only marks the derived cache changed. The spaced redraw requests the checkpoint, so a busy cache lock
  // costs one write attempt for each redraw. The shutdown write saves a marked cache.
  private commitRepositories = new CommitRepositories(
    nodeGitRunner(undefined, undefined, { recorder: this, caller: 'commitRepositories' }),
    () => {
      this.checkpointDerivedCache();
      this.refreshFrom('commit-repositories', true, true);
    },
    () => this.derivedCacheCheckpointState.markChanged(),
  );
  // Set when a `commit-repositories` refresh held a check that `heldChecks` counts. It keeps the quiet basis from
  // standing, and the next refresh for another reason collects the rows and queues that check.
  private commitChecksSkipped = false;
  private readonly repositoryScope: RepositoryScope;
  private repositoryScopeReady = false;
  private repositoryScopeRoots: string[] = [];
  // Codex child links from discovery. Cached child usage survives parent transcript growth.
  private codexSubagents: CodexSubagentFile[] = [];
  // The Files or Open the changes press that has not opened its editor yet. A newer press cancels it.
  private fileAction: AbortController | null = null;
  private claudeSpendSources: SessionSpendSource[] = [];
  private codexSpendSources: { file: string }[] = [];
  private sessionSpendSources: readonly SessionSpendSource[] = [];
  // The sources that the derived cache saved at the last settled reply of an earlier activation, or why it refused them.
  private savedSpendSources?: SavedSpendSources;
  private savedSpendSourcesRefused?: 'malformed' | 'incompatible';
  // The saved sources that draw the session figures until the first complete discovery reply. Undefined until the walk and
  // the spend index load let `admitSavedSpendSources` run, and null after a refusal or that reply.
  private savedRowSources: readonly SessionSpendSource[] | null | undefined = undefined;
  // The sources and the scope of the last settled reply in this activation, with the rows that the host held for it, which
  // hold the stats of its files. `saved` turns true when a derived cache write took it.
  private settledSpendSources?: {
    scope: string;
    sources: readonly SessionSpendSource[];
    rows: readonly (readonly SessionFile[])[];
    saved: boolean;
  };
  // The record that this activation last wrote to `SAVED_SPEND_SOURCES_FILE`, with the source list it came from.
  private writtenSpendSources?: { sources: readonly SessionSpendSource[]; record: SavedSpendSources };
  private readonly sessionSpendSourceIndex = new SessionSpendSourceIndex();
  private readonly subagentDirectories = new SubagentDirectoryCache();
  private readonly codexStats = new CodexStatCache();
  // Compressed Codex rollouts that the walk listed or a wake batch named. A name gives a row only through a stored entry.
  private readonly compressedRollouts = new Set<string>();
  private compressedRolloutsRevision = 0;
  // The revision and worker thread of the last `compressed` list that discovery sent.
  private compressedRolloutsSent: { worker: number | null; revision: number } | null = null;
  // The entries of the stores, by twin path. Compressed facts never enter `titles`, which the checkpoint saves.
  // The display form of each compressed rollout's entry. The worker's stores keep the full entries.
  private compressedFacts = new Map<string, CompressedFactDisplay>();
  private compressedFactsRevision = 0;
  // Plain rollouts whose adoption of their twin has not settled, and the row each held.
  private adoptionsUnsettled = new Map<string, { twin: string; row: SessionFile | null; running: boolean }>();
  // True from the start of a panel with a store until the load of the stores ends.
  private compressedLoadPending = false;
  private compressedLoadStarted = false;
  private compressedFollowTimer: ReturnType<typeof setTimeout> | null = null;
  private compressedRenderSeen = false;
  // True once a store request carried the backfill start.
  private compressedBackfillSent = false;
  // Twins whose saved revision differs from the file before the first complete render. Their rows join at that render.
  private compressedRowsAtRender: Set<string> | null = null;
  // Whether the startup record holds the `completeRender` stage.
  private completeRenderRecorded = false;
  // Row-file names whose entry changed since the last list merged them, and the last walk that the rows join.
  private compressedRowsDirty: Set<string> | null = null;
  // The row of each compressed entry that the last list gave. A discovery reply keeps them without a stat per entry.
  private readonly compressedRowsHeld = new Map<string, SessionFile>();
  private compressedWalk: {
    walked: ReadonlySet<string>;
    listed: ReadonlySet<string>;
    complete: boolean;
    inFolders: (cwd: string) => boolean;
  } | null = null;
  // Set by a compressed-facts refresh, so the next list that it builds sets the `compressedRows` gauge.
  private compressedFactsRefreshDue = false;
  // The window after a batch applies. A batch that arrives in it waits, and the window's end applies them as one.
  private compressedRowsTimer: ReturnType<typeof setTimeout> | null = null;
  private compressedRowsOwed = false;
  // The first row of an empty list still owes its redraw of an empty selection. A merge that throws keeps this set.
  private compressedFirstRowRedrawOwed = false;
  // Rows that wait for a running refresh to end, because the refresh replaces the catalogs from its own copy.
  private compressedRowsWaiting = false;
  // The running selected-only refreshes. Each rebuilds the session rows from the catalog it read at its start.
  private selectedRefreshes = 0;
  // The last store offsets of the load, so a new worker reads only the bytes after them.
  private compressedLoadCursor: { worker: number | null; consumed: [string, number][] } | null = null;
  // Names in the store with no facts. The host keeps only the paths, for a worker that replaces the current one.
  private readonly compressedNameOnly = new Set<string>();
  private readonly compressedLaunch = crypto.randomUUID();
  private lifetimeDisplayPick: {
    files: readonly SpendFileIndex[];
    visible: readonly SpendFileIndex[];
    busy: boolean;
    revision: number;
    metas: number;
    facts: number;
    pricedAt: number;
    pricingUntil: number;
    picked: readonly SpendRecordView[];
  } | null = null;
  private readonly compressedSpendPicks = new WeakMap<
    readonly SpendFileIndex[],
    {
      revision: number;
      spend: number;
      metas: number;
      pricedAt: number;
      pricingUntil: number;
      picked: readonly SpendRecordView[];
    }
  >();
  // Recorded working directories, keyed by transcript path. Missing values retry after the file revision changes.
  // `saved` marks a row from an earlier launch that no listing of this launch has compared with its file yet.
  private cwds = new Map<
    string,
    {
      cwd: string | null;
      mtimeMs: number;
      size: number;
      dev?: number | string;
      ino?: number | string;
      unavailable?: boolean;
      saved?: boolean;
    }
  >();
  // A reader answered a working directory that the saved openings do not hold yet.
  private claudeOpeningsMoved = false;
  // Cached Codex opening metadata, including each rollout's working directory.
  private codexMetas = new CodexMetaCache();
  // Saves `codexMetas` into the machine's shared opening records.
  private codexOpenings: CodexOpeningsWriter | null = null;
  // The first catalog refresh primes opening metadata before listing sessions. Refresh and search requests wait for this pass.
  private codexColdReads: ((signal: AbortSignal) => Promise<ColdOpeningPass>) | null = (signal) =>
    coldOpeningPass(this.codexMetas, codexSessionsRoot(), signal, (stage) =>
      this.performanceCounters.recordStartup(stage, performance.now()),
    );
  private codexPriming: Promise<ColdOpeningPass> | null = null;
  // The cold pass in flight. Abandoning the catalog refresh aborts it and returns `reads` to `codexColdReads`.
  // On a warm start `listing` holds the saved openings, which list the catalog while the pass runs behind it.
  private codexColdPass: {
    controller: AbortController;
    reads: (signal: AbortSignal) => Promise<ColdOpeningPass>;
    listing?: SourceEnumeration;
    // Rollouts that a refresh named while the pass ran. Its walk can predate them.
    namedPaths?: Set<string>;
    // The catalog walk count when the pass started.
    walkGeneration: number;
  } | null = null;
  // The walk of a warm start's finished pass, held until the first list has painted.
  private finishedColdPass: {
    enumeration: SourceEnumeration;
    root: string;
    startedAt: number;
    reads: (signal: AbortSignal) => Promise<ColdOpeningPass>;
    // True once the first paint or the paint limit lets a refresh take this walk.
    released?: boolean;
    namedPaths?: Set<string>;
    // The catalog walk count when the pass started. A complete walk that finished after that replaces this walk.
    walkGeneration: number;
  } | null = null;
  private coldPassPaintWait: ReturnType<typeof setTimeout> | null = null;
  private coldPassPaintLimitReached = false;
  // The generation whose draw answered first while the cold pass was outstanding. The relist moves the generation before the
  // rest of that draw answers, and those answers still time the first draw.
  private coldPassDrawGeneration: number | null = null;
  // The rollouts whose openings the saved records supplied when this activation started.
  private savedCodexOpeningFiles: readonly string[] = [];
  private railPaintArrived = false;
  // The Claude transcripts whose opening the last walk that listed the Claude sources could not read.
  private claudeWalkOpeningUnavailable: ReadonlySet<string> = new Set();
  // True while the catalog's Codex rows came from the saved openings, which name only part of the rollout tree.
  private codexListingSeeded = false;
  private sourceEnumerations?: { claude: SourceEnumeration; codex: SourceEnumeration };
  // True when the Codex enumeration of the last listing came from a traversal of the rollout tree. Saved names and the
  // listing of a cold pass, which can carry watcher names, are not traversals.
  private codexListingPhysical = false;
  // The enumerations that a catalog walk read from the rollout tree.
  private physicalCodexEnumerations?: WeakSet<SourceEnumeration>;
  private membershipCoverage?: SessionCoverage;
  private physicalCoverage?: { claude: SessionCoverage; codex: SessionCoverage };
  private coverageRevision = 0;
  private enumeratedMembers?: Set<string>;
  private enumeratedAmbiguousIds?: Set<string>;
  private enumeratedCollisions?: SessionCollisionEvidence;
  private enumeratedAdmissionComplete = false;
  // The latest search query that arrived during the cold pass. Only it is answered after.
  private waitingSearch: string | null = null;
  // Titles and activity times share a revisioned read. Size or mtime changes invalidate the entry.
  private titles = new Map<string, DerivedTitleEntry>();
  private metadataRevision = 0;
  private drawnMetadataRevision = 0;
  // Counts metadata reads that stored an entry whose drawn facts differ from the entry before the read.
  private metadataFactsRevision = 0;
  // The turn starts that the metadata reads of each refresh carried, by the signal of that refresh and the file.
  private carriedStarts = new WeakMap<AbortSignal, Map<string, TurnStarts>>();
  // Names retained after cache invalidation until metadata supplies replacements. Only `sessionLabel` reads these fallback names.
  private carriedNames = new Map<string, CarriedName>();
  // Retain short and full Claude names from parsed tails, including titles outside the metadata window.
  private sessionNames = new SessionNames();
  // Defer the first metadata checkpoint until after rendering. Later checkpoints use a bounded rate, with a final write during disposal.
  private derivedCacheCheckpointTick: ReturnType<typeof setTimeout> | null = null;
  private derivedCacheCheckpointState = new DerivedCacheCheckpointState(Date.now());
  private derivedMigrationPending = false;
  private derivedMigrationRetries = 0;
  private derivedMigrationNeedsOpenings = false;
  private metadataRecoverySession: string | null = null;
  private metadataRecoveryQueue: string[] = [];
  // Codex session names have a separate index. Renaming a quiet session does not change its rollout revision.
  private threadNames: ThreadNames = { stamp: '', names: new Map(), fullNames: new Map() };
  // Incremental human-prompt scan cursors for peer-wake filtering. A found prompt remains cached.
  private humanScans = new Map<string, HumanPromptScan>();
  // Complete prompt scans that the derived cache saved and no refresh has checked yet in this activation.
  private savedPromptScans = new Map<string, HumanPromptScan>();
  // All listed Claude transcripts before peer-wake filtering. Cache trimming uses this list to retain filtered sessions' scan state.
  private walkedClaude: string[] = [];
  private claudeParents: SessionFile[] = [];
  // True while catalog members or their relationships wait for another discovery pass.
  private dispatchDiscoveryPending = false;
  // The last writer that set `dispatchDiscoveryPending`, which the grown member miss counter names.
  private dispatchDiscoveryPendingWriter: DiscoveryPendingWriter = 'none';
  // True while members are settled and only dispatched spend or person facts wait for another pass. The catalog publishes
  // meanwhile, and spend-only requests refine the dispatched facts.
  private dispatchSpendPending = false;
  // True when a spend-only reply moved a dispatched figure that no catalog refresh has drawn yet, and the time of the last
  // figure refresh during the current spend-only tail.
  private dispatchFiguresHeld = false;
  private dispatchFiguresRefreshedAt?: number;
  // The sub-condition that left the last accepted coverage incomplete.
  private membershipCoverageGap?: AcceptedUnsettledCause;
  // The repository scope of a complete discovery reply whose catalog is not yet published, and the session files of the catalog it
  // answered. An incomplete reply or a scope change clears it. The next catalog publication under that scope turns it into the
  // completion stamp only when the reply answered every published session.
  private discoveryComplete?: {
    scope: string;
    files: Set<string>;
    revisions?: Map<string, SessionFile>;
    // True when the reply ends discovery or reports settled membership.
    settled?: boolean;
  };
  // What the last settled complete reply covered, which a later walk compares with what it lists. A partial or unsettled reply
  // clears it, and a reply that carries no receipt revision leaves nothing to compare.
  private epochCodexChildren?: Array<{
    file: string;
    size: number;
    mtimeMs: number;
    dev?: number | string;
    ino?: number | string;
  }>;
  // The sidecar stamps from the start of the epoch. The stats start before the request, and acceptance waits for them.
  private epochSidecars?: Promise<Map<string, string | null>>;
  private settledDiscovery?: {
    settledAt: number;
    scope: string;
    folders: string | undefined;
    // The thread of the worker that answered the settled reply.
    worker: number | null;
    members: Map<string, string>;
    stamps: Map<string, string | null>;
    sidecars: Map<string, string | null>;
    receipts: DispatchStoreRevision;
  };
  // A digest of the catalog membership of the last pass that an accepted identity mismatch requested. The same membership requests no second one.
  private identityRearmMembership?: string;
  private discoveryRequestSequence = 0;
  private discoveryObservation?: {
    hostRequest: number;
    generation: number;
    sequence: number;
    receivedAt: number;
    charges: import('./progressiveworker').DiscoveryCharges;
  };
  private discoveryAcknowledgment?: {
    scope: string;
    epoch?: string;
    sequence: number;
    generation: number;
    request: number;
  };
  private enumeratedSpendSources?: {
    claude: SessionSpendSource[];
    codex: { file: string }[];
    children: CodexSubagentFile[];
  };
  private discoveryCheckpoint?: import('./progressiveworker').DiscoveryCheckpoint;
  private relationshipRejections?: string[];
  private discoveryCompleted?: Set<string>;
  private claudeChildReferences: ClaudeChildSessionReference[] = [];
  // Parent relationships rebuilt when dispatch references or Claude or Codex children change. Selection reuses the index.
  private sessionParents: {
    references: readonly ClaudeChildSessionReference[];
    children: readonly ClaudeChildSessionFile[];
    codex: readonly CodexSubagentFile[];
    parents: ReadonlyMap<string, SessionParentEdge>;
  } | null = null;
  // Parent edges whose endpoints have catalog rows. Rebuilt when the parent index or catalog IDs change.
  private sessionParentEdgeSet: SessionParentEdgeSet | null = null;
  private dispatchFacts = new Map<string, DispatchSessionFacts>();
  private dispatchFiguresRevision = 0;
  private drawnDispatchFiguresRevision = 0;
  private claudeChildReferenceEntries = new Map<string, ClaudeChildReferenceCacheEntry>();
  private claudeChildren: ClaudeChildSessionFile[] = [];
  // Defer child-sensitive cache pruning until the first Claude child discovery completes.
  private claudeChildrenDiscovered = false;
  // The links of the last settled discovery reply, saved with the derived cache. The first catalog of an activation can publish
  // from the set that the previous activation saved.
  private savedLinks?: SavedDiscoveryLinks;
  private savedLinksMalformed = false;
  // True once the first catalog of this activation published from the saved links or refused them.
  private cachedLinksOffered = false;
  // A usable saved set that a catalog refresh found, which the acceptance of that refresh's generation publishes.
  private cachedLinksCandidate?: { readonly generation: number; readonly catalog: CachedLinksCatalog };
  // The saved links and child rows that the first catalog published, under the roots of that catalog. Until the first complete
  // reply, the session list's parent edges and agent run classification use them. Export, the channel's session page, reads,
  // the worker's input and file actions use `claudeChildReferences` and `claudeChildren`, which stay empty until that reply.
  // `settled` marks a settled reply under any roots. The next acceptance under the same roots drops each published child row
  // that the reply does not list. The first acceptance after that reply clears the field under any roots.
  private cachedLinks?: {
    readonly scope: string;
    readonly references: readonly ClaudeChildSessionReference[];
    readonly children: readonly ClaudeChildSessionFile[];
    settled?: boolean;
  };
  // Every child transcript that the last walk's census listed, with its working directory when its opening named one.
  private walkedChildSources: SessionFile[] = [];
  // The child openings that an earlier launch saved, until the first census of this launch commits.
  private savedChildOpenings: ReadonlyMap<string, SavedClaudeOpening> | null = null;
  // The selected session ID, restored from panel state and reconciled by `pickShowing`.
  private showing: string | null = null;
  // Archived session IDs filter host reads. Panel state persists the set without deleting session data.
  private hidden = new Set<string>();
  // Pinned session ids control rail placement independently from selected turn reads.
  private pinnedTop = new Set<string>();
  // Retained older pages and their next cursors. Only the selected session reads pages, within the `historypages.ts` budget.
  private history = new Map<string, SessionHistory<HistoryCursor>>();
  // Child-only changes leave the parent transcript revision untouched. This stamp decides
  // when retained Codex pages need their child rows and spend projected again.
  private historyStructuralKeys = new Map<string, string>();
  // The one page read allowed to be in flight, and the generation that discards a result
  // whose session, transcript or provider moved while it ran.
  private historyRequest: { sessionId: string; controller: AbortController; generation: number } | null = null;
  private historyGeneration = 0;
  // The navigation trail shared by this provider's hosts. A window reload starts a new trail.
  private trail: Trail = emptyTrail();
  // Account usage and permission readings supplied by `extension.ts`. Rendering computes each reading's age.
  private usage: AgentUsage[] = [];
  private usageRefresh: UsageRefresh | null = null;
  // The local Claude profile's rate limit tier, which names the Claude plan only where the bar is drawn.
  private claudeTier = '';
  private askLevels: Record<string, string> = {};
  private codexEffectiveModes: Record<string, CodexEffectiveMode> = {};
  private claudeEffectiveModes: Record<string, string> = {};
  // Live agent requests by session. Composer payloads retain them until the host accepts an answer.
  private asks: { session: string; ask: Ask }[] = [];
  // Model catalogs by agent and prompt settings by session.
  private models: Record<string, ModelChoice[]> = {};
  // Display names from every model list, built once per change of the lists. A card draw only looks them up.
  private modelLabels: ModelLabels = new Map();
  // The record behind each drawn compaction card, so a model name change redraws its cost names without a read.
  private compactionsByCard = new Map<string, Compaction>();
  // The lists `modelLabels` holds the names of. The same list objects keep the names without a read.
  private modelLabelLists: readonly (readonly ListedModel[])[] = [];
  private pendingModels: readonly string[] = [];
  // Held applied defaults by `defaultsKey`. A held value stays drawn until a fresh answer for its key replaces it.
  private appliedDefaults = new Map<string, HeldDefaults>();
  private appliedDefaultsRevision = 0;
  // Path rules that decide when two working directories name one folder.
  private defaultsPath: PlatformPath = path;
  public onReadDefaults: ((agent: 'claude' | 'codex', cwd: string, model: string) => void) | null = null;
  public onWatchDefaults: ((cwds: readonly string[]) => void) | null = null;
  // The last applied defaults reading saved for a key, from this run or an earlier one.
  public savedDefaults: { get(agent: string, cwd: string, model: string): AppliedDefaults | undefined } | null = null;

  public setAppliedDefaults(agent: 'claude' | 'codex', cwd: string, model: string, defaults: AppliedDefaults): void {
    this.appliedDefaults.set(defaultsKey(agent, cwd, model, this.defaultsPath ?? path), {
      agent,
      cwd,
      model,
      defaults,
      revision: this.appliedDefaultsRevision,
    });
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Keep every held value drawn as a carried value. The next lookup of each key starts its fresh read.
  public clearAppliedDefaults(): void {
    this.appliedDefaultsRevision++;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private defaultContext(agent: string, cwd: string | null, model = ''): DefaultContext {
    const rules = this.defaultsPath ?? path;
    if (cwd && this.onWatchDefaults) {
      const folders = new Set<string | undefined>([
        cwd,
        this.folders()[0],
        ...Object.values(this.newDrafts ?? {}).map((draft) => draft.cwd),
      ]);
      for (const session of new Set([this.showing, ...(this.hostSessions?.values() ?? [])])) {
        const row = session ? this.rowForSession(session) : null;
        if (row) folders.add(this.cwdForSession(row.agentKey, row.id) ?? undefined);
      }
      const cwds = [...folders].filter((folder): folder is string => Boolean(folder));
      const active = new Set(cwds.map((folder) => comparableFolder(folder, rules)));
      for (const key of this.appliedDefaults?.keys() ?? []) {
        if (!active.has(defaultsKeyParts(key).folder)) this.appliedDefaults.delete(key);
      }
      this.onWatchDefaults(cwds);
    }
    if (!cwd || !this.onReadDefaults || (agent !== 'claude' && agent !== 'codex')) return {};
    this.appliedDefaults ??= new Map();
    for (const value of new Set(['', model])) {
      const key = defaultsKey(agent, cwd, value, rules);
      const held = this.appliedDefaults.get(key);
      if (held?.revision !== this.appliedDefaultsRevision) {
        // A held or saved reading draws at once as a carried value. The fresh read below replaces it.
        const defaults = held?.defaults ?? this.savedDefaults?.get(agent, cwd, value) ?? LOADING_DEFAULTS;
        this.appliedDefaults.set(key, { agent, cwd, model: value, defaults, revision: this.appliedDefaultsRevision });
        this.onReadDefaults?.(agent, cwd, value);
      }
    }
    const folder = comparableFolder(cwd, rules);
    const rows: Record<string, AppliedDefaults> = {};
    for (const [key, held] of this.appliedDefaults) {
      const parts = defaultsKeyParts(key);
      if (parts.agent === agent && parts.folder === folder && parts.model) rows[parts.model] = held.defaults;
    }
    return {
      revision: this.appliedDefaultsRevision,
      base: this.appliedDefaults.get(defaultsKey(agent, cwd, '', rules))?.defaults,
      models: rows,
    };
  }

  private launcherDefaults(): Record<string, DefaultContext> {
    const cwd = this.folders()[0] ?? null;
    const primary = sessionLauncherView(null, this.recentProfiles ?? [], this.models ?? {}, [], {}, this.pendingModels)
      .primary?.profile;
    return {
      claude: this.defaultContext('claude', cwd, primary?.agent === 'claude' ? primary.model : ''),
      codex: this.defaultContext('codex', cwd, primary?.agent === 'codex' ? primary.model : ''),
    };
  }
  private picks: SessionSettingBook = {};
  // Ordinary prompt commands share one catalog for each agent, executable configuration, and working directory.
  private commandLists: Readonly<Record<string, readonly PromptEntry[]>> = {};
  private commandConfigurations: Record<string, string> = {};
  private sessionCommandLists: Record<string, PromptEntry[]> = {};
  // The last-seen Claude skill list for each working directory, as a normalized path key.
  // `extension.ts` owns loading, persisting, and replacing it.
  private skillLists: Record<string, readonly string[]> = {};
  // Claude skill paths by working directory and command name. The first lookup, including a missing path, remains cached for this provider.
  private claudeSkillPaths = new Map<string, string | null>();
  // MCP server readings by draft or session. `extension.ts` owns their agent processes.
  private mcpServers: Record<string, McpServer[]> = {};
  // Requests account usage through `extension.ts`. An explicit refresh carries `force` to retry an agent marked silent.
  private refreshUsageHandler:
    | ((agent: string | null, force: boolean, owner?: string, ownerAgent?: string, ownerCwd?: string) => void)
    | null = null;
  private initialCatalogRefreshPending = false;
  private initialCatalogRefreshRequested = false;
  // Requests data for a control the panel command already opened.
  public onPanelCommand:
    | ((owner: string, agent: string, control: string, draft: NewSessionDraft | null, cwd: string | null) => void)
    | null = null;
  public onDraftRemoved: ((draft: NewSessionDraft) => void) | null = null;
  // Runs a typed Codex /fast for a session outside a draft. The extension owns the settings book and the running child.
  public onFastToggle:
    | ((session: string, cwd: string | null, recordedModel: () => string) => Promise<FastToggleResult>)
    | undefined;
  // Reads a Codex speed setting without a session or turn.
  public onReadFastEvidence: ((cwd: string | null, model: string) => Promise<ServiceTierEvidence | null>) | undefined;
  // Starts or reuses the session's Claude process, then toggles Remote Control. `observer` receives later results.
  // Results name the displayed draft until adoption, then the process's session. Claude `/clear` changes that session.
  // An exited or retired process names no session.
  public onRemoteControl:
    | ((
        session: string,
        observer: (result: RemoteControlOutcome, session: string | null) => void,
        cwd: string | null,
        draft: NewSessionDraft | null,
        current: () => boolean,
        archived: boolean,
      ) => Promise<{ result: RemoteControlOutcome; session: string | null }>)
    | null = null;
  public onDraftProfileChanged: ((draft: NewSessionDraft) => void) | null = null;
  public onDraftAdopted: ((provisional: string, actual: string) => void) | null = null;
  public onDraftRemoteInput: ((draft: NewSessionDraft) => void) | null = null;
  public onSelectionChanged: ((session: string | null, agent?: AgentKind | null, cwd?: string | null) => void) | null =
    null;
  public onPanelsClosed: (() => void) | null = null;
  // Delivers a prompt-settings menu choice with its agent, session, control, and selected value.
  public onPicked:
    | ((agent: string, session: string, control: string, value: string, model: string, cwd: string | null) => void)
    | null = null;
  // Sends to the named session and returns delivery status. Successful delivery removes submitted comments, while failure retains them for retry.
  // The guarded mode delivers a coordinator's follow-up to the session's retained child and returns its structured result.
  // A `report` callback receives each failure message in place of an editor notification.
  public onSendPrompt:
    | ((
        agent: string,
        session: string,
        cwd: string | null,
        prompt: AgentPrompt,
        onSubmitted?: (session: string, turnId: number) => void,
        guarded?: GuardedDelivery,
        report?: (message: string) => void,
      ) => Promise<PromptDelivery & { guarded?: GuardedSendResult }>)
    | null = null;
  private contextGenerations = new Map<string, number>();
  private contextDemands = new WeakMap<PanelHost, ContextDemand>();
  private contextRequests = new WeakMap<PanelHost, number>();
  private contextReadControllers = new Map<string, Set<AbortController>>();
  public contextSource:
    | ((agent: AgentKind, session: string) => { id: string; read(): Promise<unknown>; current(): boolean } | null)
    | null = null;
  public codexContextSource(sessionId: string): { id: string; read(): Promise<unknown>; current(): boolean } | null {
    const listed = this.catalog?.sessions.find(
      (session) => session.agent === 'codex' && session.sessionId === sessionId,
    );
    if (!listed) return null;
    const revision = () => {
      try {
        return fileRevisionOf(fs.statSync(listed.file, { bigint: true }));
      } catch {
        return null;
      }
    };
    const captured = revision();
    if (!captured) return null;
    const key = JSON.stringify(captured);
    return {
      id: crypto.createHash('sha256').update(listed.file).update(key).digest('hex'),
      current: () => JSON.stringify(revision()) === key,
      read: async () => {
        this.contextReadControllers ??= new Map();
        const controller = new AbortController();
        let controllers = this.contextReadControllers.get(sessionId);
        if (!controllers) {
          controllers = new Set();
          this.contextReadControllers.set(sessionId, controllers);
        }
        controllers.add(controller);
        const deadline = setTimeout(() => controller.abort(), ACTION_READ_DEADLINE_MS);
        try {
          const result = await this.progressiveWorker.run(
            { kind: 'codex-context', session: { ...listed, ...captured } },
            0,
            controller.signal,
          );
          return result?.value.kind === 'codex-context' ? result.value.estimate : null;
        } finally {
          clearTimeout(deadline);
          controllers.delete(controller);
          if (!controllers.size && this.contextReadControllers.get(sessionId) === controllers)
            this.contextReadControllers.delete(sessionId);
        }
      },
    };
  }
  public invalidateContext(session: string): void {
    for (const controller of this.contextReadControllers?.get(session) ?? []) controller.abort();
    this.contextGenerations ??= new Map();
    this.contextGenerations.set(session, (this.contextGenerations.get(session) ?? 0) + 1);
  }
  private async requestContext(host: PanelHost, session: string, request: number, generation: number): Promise<void> {
    if (
      (this.hostSessions.get(host) ?? this.showing) !== session ||
      generation !== (this.contextGenerations?.get(session) ?? 0)
    )
      return;
    const state = this.stateFor(session);
    if (!state) return;
    this.contextRequests.set(host, request);
    const aggregate = JSON.stringify(state.context);
    const model = state.settings.selectedModel || state.settings.confirmedModel || '';
    const source = this.contextSource?.(state.agent, session) ?? null;
    const identity: ContextIdentity = {
      session,
      request,
      generation,
      model,
      provider: state.agent,
      source: source?.id ?? '',
    };
    let demand = this.contextDemands.get(host);
    if (!demand) {
      demand = new ContextDemand();
      this.contextDemands.set(host, demand);
    }
    const current = () => {
      const now = this.stateFor(session);
      return (
        generation === (this.contextGenerations?.get(session) ?? 0) &&
        (this.hostSessions.get(host) ?? this.showing) === session &&
        !!now &&
        JSON.stringify(now.context) === aggregate &&
        (now.settings.selectedModel || now.settings.confirmedModel || '') === model &&
        (!source || source.current())
      );
    };
    const detail = source
      ? await demand.read(
          identity,
          JSON.stringify({ ...identity, request: 0, aggregate }),
          () => source.read(),
          current,
        )
      : {
          ...unavailableContext(identity),
          ...(state.agent === 'claude' ? { reason: 'claude-no-live-session' as const } : {}),
        };
    if (!current() || detail.status === 'stale' || this.contextRequests.get(host) !== request) return;
    const reply = { ...detail, request };
    await this.sendToHost(host, {
      type: 'contextDetail',
      detail: validContextDetail(reply) ? reply : unavailableContext({ ...identity, model: '', source: '' }),
    });
  }
  public onCompact: ((agent: string, session: string, cwd: string | null) => Promise<PromptDelivery>) | null = null;
  // Renames through the session's agent. Resolution confirms the saved name, while rejection supplies the failure reason.
  public onRenameSession:
    | ((agent: AgentKind, session: string, cwd: string | null, title: string, file: string) => Promise<void>)
    | null = null;
  public onRenameStartedSession:
    | ((agent: AgentKind, session: string, cwd: string, title: string, current?: () => boolean) => Promise<void>)
    | null = null;
  public onInitialNameReadiness: ((session: string, cwd: string, wake: () => void) => InitialNameSubscription) | null =
    null;
  private initialNameOperations?: Map<string, InitialNameOperation>;
  private initialNameActivation?: string;

  private cancelInitialName(session: string): void {
    this.initialNameOperations?.get(session)?.cancel();
    this.initialNameOperations?.delete(session);
  }

  public initialNamesChanged(): void {
    for (const operation of this.initialNameOperations?.values() ?? []) operation.changed();
  }

  private startInitialName(item: InitialSessionName): void {
    const revision = item.revision;
    const read = () =>
      this.saved.initialNames?.[item.session]?.revision === revision ? this.saved.initialNames[item.session] : item;
    const valid = () => {
      const scope = this.repositoryScope.snapshot(this.folders());
      return (
        !this.disposed &&
        scope.ready &&
        isInside(item.cwd, scope.roots) &&
        !this.hidden?.has(item.session) &&
        this.saved.initialNames?.[item.session]?.revision === revision
      );
    };
    const operation = new InitialNameOperation(
      read,
      async () => {
        await this.writeDrafts();
        if (read().state !== 'pending' && this.saved.initialNames?.[item.session]?.revision === revision)
          this.initialNameOperations?.delete(item.session);
      },
      valid,
      (current) => this.onRenameStartedSession!('codex', item.session, item.cwd, item.requested, current),
    );
    (this.initialNameOperations ??= new Map()).set(item.session, operation);
    operation.start((wake) =>
      this.onInitialNameReadiness
        ? this.onInitialNameReadiness(item.session, item.cwd, wake)
        : { current: () => ({ current: true, evidence: '', source: '' }), dispose() {} },
    );
  }
  public onClear:
    | ((agent: string, session: string, cwd: string | null, name: string) => Promise<PromptDelivery>)
    | null = null;
  public onSendDraftPrompt:
    | ((
        draft: NewSessionDraft,
        prompt: AgentPrompt,
        onSubmitted?: (session: string, turnId: number) => void,
        start?: GuardedStartContext,
      ) => Promise<PromptDelivery>)
    | null = null;
  public onReserveDispatch:
    | ((request: import('./sessionrequests').SessionRequest, draft: NewSessionDraft) => string)
    | null = null;
  public onDispatchEvent:
    | ((key: string, event: import('./agentwire').WireEvent, submission: number | undefined) => void)
    | null = null;
  public onDispatchExit: ((key: string) => void) | null = null;
  public onDispatchEvidence: (() => void) | null = null;
  public setupProject: string | null = null;
  public onSetupRefresh: (() => void) | null = null;
  private setupOwner?: string;
  public readPinnedSetups: ((project?: string | null) => unknown | Promise<unknown>) | null = null;
  public persistPinnedSetups: ((setups: readonly PinnedSetup[], project?: string | null) => Promise<void>) | null =
    null;
  public onSessionSettingsAdopted:
    | ((session: string, settings: SessionSettingSelection) => void | Promise<void>)
    | null = null;
  public onStopTurn: ((agent: string, session: string) => void) | null = null;
  // Runs synchronously when the reader sends, queues, edits a queued prompt, stops, compacts, answers or picks a setting,
  // and when the panel delivers a queued prompt. `answer` marks an answer to an ask.
  public onReaderAction: ((session: string, answer: boolean, carry?: 'send' | 'queue' | null) => void) | null = null;
  // Recheck held compaction after reader retention, delivery or queue removal settles.
  public onReaderUnsent: ((session: string) => void) | null = null;
  // Guarded follow-up ports, which `extension.ts` assigns from the window's follow-up policy.
  // Signs the facts of a current session read for the requester that started the session.
  public guardedObservation: ((request: AttributedRequest, facts: GuardedObservationFacts) => string | null) | null =
    null;
  // Installs the target facts the policy reads when it admits a follow-up.
  public installGuardedFacts: ((port: GuardedFactsPort | null) => void) | null = null;
  // Runs synchronously when directing reader input for a session arrives, before the panel knows whether it accepts it.
  // It makes earlier follow-up observations stale and leaves the unknown-delivery block in place.
  public onReaderInput: ((session: string) => void) | null = null;
  // Runs synchronously after the panel accepts directing reader input for a session, before it queues or delivers it.
  // It also clears the unknown-delivery block, so a rejected input never reaches it.
  public onReaderDirected: ((session: string) => void) | null = null;
  // The latest observed session read. Filesystem revision equality cannot detect metadata-preserving rewrites.
  private guardedReads?: Map<string, GuardedObservationFacts>;
  // Runs after a full refresh rebuilds the session rows under a ready repository scope.
  public onSessionRowsRefreshed: (() => void) | null = null;
  public recoveryOrigin = crypto.randomBytes(16).toString('hex');
  public onRecoveryOrigin: ((origin: string) => void) | null = null;
  public onAnswerAsk: ((session: string, id: string, answer: AskAnswer) => boolean | Promise<boolean>) | null = null;
  public onSessionQuestions: ((agent: string, session: string) => readonly Ask[] | null) | null = null;
  public onArchivedSessionsChange: ((sessions: ReadonlySet<string>) => void) | null = null;
  public onBackgroundWorkDetected:
    | ((
        session: SessionFile,
        commands: readonly import('./transcript').BackgroundCommand[],
        children: readonly string[],
      ) => void)
    | null = null;
  public archivedSessions(): ReadonlySet<string> {
    return new Set(this.hidden);
  }
  // Unsent text by session, persisted in panel state. Host composer decisions read this copy.
  private drafts: Record<string, string> = {};
  private assets: Record<string, StoredPromptAsset[]> = {};
  private attachmentNotices: Record<string, string> = {};
  private staging = new Set<string>();
  private stagingTokens = new Map<string, string>();
  private stagingOperations = new Map<string, PromptAssetStagingOperation>();
  private browserStagingOwners = new Map<string, PanelHost>();
  private assetHandoffs = new Set<string>();
  private assetIdsInHandoff = new Set<string>();
  private assetCompletions = new PromptAssetCompletionBook();
  private sessionAliases = new Map<string, SessionAlias>();
  private queuedEditOffers = new Map<PanelHost, QueuedEditOffer>();
  private queuedEditReservations = new Set<string>();
  private deferredAssetDeletes: Record<string, { turnId: number | null; assets: StoredPromptAsset[] }[]> = {};
  private completedAssetTurns = new Set<number>();
  // A draft exists only in this window until its first accepted prompt gives it an actual id.
  // Opening Servers can start its provisional Claude child without creating a transcript.
  private newDrafts: Record<string, NewSessionDraft> = {};
  // Started sessions without discoverable records retain a row under their actual ID. Later sends resume the existing child.
  private awaitingSessionRecords: Record<string, AwaitingSessionRecord> = {};
  // Persisted IDs of sessions the reader started here. `agentRunFor` uses them to distinguish reader-started sessions from agent runs.
  private startedHere = new Set<string>();
  private draftProfiles: Record<string, SessionProfile> = {};
  private sessionOrigins: Record<string, DraftOrigin> = {};
  private recentProfiles: SessionProfile[] = [];
  private pinnedSetups: PinnedSetup[] = [];
  private pinnedSetupWrites: Promise<unknown> = Promise.resolve();
  // Draft saves begin on the first keystroke of a burst. Later keystrokes do not reset the timer.
  private draftSave: ReturnType<typeof setTimeout> | null = null;
  private queues: Record<string, QueuedSubmission[]> = {};
  private draftCommentIds: Record<string, string[]> = {};
  private queueHandoffs = new Set<string>();
  private agentMessages = new Map<string, AgentMessageBinding>();
  private hostSaveGeneration = 0;
  // Queues restored from storage or paused while their session is outside repository
  // scope. Each gets one drain attempt after its row and handoff callback are available.
  private pendingQueueDrains = new Set<string>();
  // Recently submitted prompts not yet available in the parsed record. This temporary history is not persisted.
  private sentPrompts: Record<string, string[]> = {};
  // Current prompt text by session. History navigation changes this copy without replacing the saved draft.
  private boxText: Record<string, string> = {};
  // Pending typed rename revisions. A failed rename restores text only while that revision still owns the draft.
  private typedRenames = new Map<string, number>();
  // Typed Fast toggles in progress, by session. Prompt admission waits for the count to reach zero.
  private fastToggles = new Map<string, number>();
  // Pending prompt and compaction activity by session, ordered oldest first. `pressesAfter` reconciles it with recorded turns.
  private live: Record<string, LivePress[]> = {};
  // Compactions a live child runs on its own, by session, with their start time and active items. A Claude
  // compaction holds one empty item. This display state stays outside `live`, so no press rule reads it.
  private automaticCompactions?: Map<string, { agent: AgentKind; at: number; items: Set<string> }>;
  private responseRates: import('./outputrate').ResponseRate[] = [];
  // A clear is complete only after the agent accepts it and names its successor. Claude
  // reports those in separate events. Codex names the successor before its request resolves.
  // Keeping this outside `live` prevents a command-only operation from drawing a turn card.
  private clearSettlements = new Map<string, ClearSettlement>();
  // A browser can submit with the source id until it paints the successor. Route only that
  // browser during the gap, then release the source so the reader can reopen it normally.
  private clearRoutes = new Map<string, ClearRoute>();
  // Activity received directly from children, held until the transcript records the same
  // source ids. This is separate from `live`, which holds the reader's outgoing prompts and
  // streamed final response.
  private liveActivity: Record<string, HeldActivity[]> = {};
  private activityPost: ReturnType<typeof setTimeout> | null = null;
  private activitySessions = new Set<string>();
  // Batches streamed reply chunks before posting them to the panel.
  private replyPost: ReturnType<typeof setTimeout> | null = null;
  // Bounded directory watches wake the panel on appends. Integrity passes check unwatched sources.
  private watchers = new Map<string, fs.FSWatcher>();
  private readonly pendingWatch = new PendingWatcherWake();
  private readonly watchScheduler: BoundedTrailingScheduler;
  private refreshReason = 'direct';
  private targetedRefreshPaths: string[] | null = null;
  // The reasons of the merged requesters that asked a `coalesced` refresh to list the catalog again.
  private refreshWalkReasons: string[] | null = null;
  private watching = false;
  // Sessions running in children owned by `extension.ts`, keyed by `runningKey`.
  private running = new Set<string>();
  // Running start times bound live status claims against recorded completion. See `sessionStatusOf`.
  private runningSinceKeys = new Map<string, number>();
  // Latest child exit times by running key. Status checks apply each exit only to turns that began before it.
  private exitedSinceKeys = new Map<string, number>();
  private exitedNow = new Set<string>();
  private sessionRunWitnesses = new Map<string, SessionRunWitness>();
  // Claude child transcript write times used to determine live child status. Discovery trims unreferenced files.
  private claudeChildStatWrites = new Map<string, number>();
  // Child transcript versions read in the current synchronous run. A microtask clears it when the run ends.
  private claudeChildVersionsThisRun: Map<string, string> | null = null;
  private claudeChildWork = new ClaudeChildWorkCache();
  // Live child state used by the last card render. Clock-driven expiry can change it without a file revision.
  private drawnOpenChildren = '';
  // Reports agents whose parsed turns finished, including sessions started outside this window.
  public onTurnsFinished: ((agents: string[]) => void) | null = null;
  // Parsed turn completion markers and IDs already reported. Unfinished turns remain eligible for later completion.
  private turnMarks: TurnMark[] = [];
  private seenTurns: ReadonlySet<string> = new Set<string>();
  // The newest turn owns timeline outcome even when it has no usable composer figures.
  private newestBySession = new Map<string, Turn>();
  // The latest usable runtime fact for each Composer field. These are projected from the
  // accepted window without replacing the newest turn used by every timeline consumer.
  private composerRuntime = new Map<string, ComposerRuntimeFacts>();
  // Bounded recorded prompt history by session. `promptsAcross` includes prompts submitted outside the panel.
  private promptsBySession = new Map<string, string[]>();
  // The clock the cards were last built against. A turn's status can move on the clock alone,
  // so the refresh compares that reading with this one; see `statusMoved` below.
  private collectedAt = 0;
  // The newest compaction in each session, by session id. Its timestamp takes a live
  // card down, while its resulting context decides whether the composer has a current level.
  private newestCompactionBySession = new Map<string, Compaction>();
  private cards: RenderCard[] = [];
  // Selected-window byte coverage and turn limits. The history sentinel counts the tail and retained older pages together.
  private readWindows = new Map<
    string,
    {
      readBytes: number;
      turnLimitReached: boolean;
      loadedTurns: number;
    }
  >();
  // Turn references from the selected window, before the card budget limits its payload.
  // Performance diagnostics use these references. Rail unread counts use independent turn starts.
  private parsedRefs: { key: string; sessionId: string; startedAt: number; kind: string }[] = [];
  // Cached turn references by card key. Diff views use their recorded patches.
  private turnsByKey = new Map<string, Turn>();
  // Session figures computed from parsed turns by `turnview.ts`.
  private statsBySession: Record<string, SessionStatChip[]> = {};
  // Immutable figures from bounded metadata reads supply session-list rows without selected-window reads.
  private metadataStatsBySession: Readonly<Record<string, readonly Readonly<SessionStatChip>[]>> = {};
  // Cache figures and cache marks against immutable session metadata facts.
  private readonly metadataStatFigures = new SessionFactFigures<HeldStatFacts, readonly Readonly<SessionStatChip>[]>();
  private readonly metadataCacheFigures = new SessionFactFigures<HeldStatFacts, ReturnType<typeof railCacheMarkOf>>();
  private parsedRailCaches: Record<string, RevisionedRailCacheMark> = {};
  private metadataRailCaches: Readonly<Record<string, ReturnType<typeof railCacheMarkOf>>> = {};
  // The revision whose read found each session list cache mark, for sessions with a timeline mark.
  private metadataRailRevisions: Record<string, RailCacheRevision | null> = {};
  // Immutable rows from the last catalog render. Replace the list to update an identity-cached session-list payload.
  private sessionRows: readonly Readonly<{
    id: string;
    persisted: boolean;
    label: string;
    railName?: string;
    agent: string;
    agentKey: AgentKind;
    when: string;
    shown: boolean;
    at: number;
    relative: string;
    agentRun: boolean | null;
  }>[] = [];
  // The session rows each panel holds from its last render and session list messages. Created on first use.
  private rowSenders: WeakMap<PanelHost, PanelRowSender> | undefined;
  // Session-list placement order, separate from activity-sorted catalog rows. Reconciliation preserves placement and appends newly discovered sessions.
  private railOrder: string[] = [];
  // The latest delivery that carried the rail, and its largest serialized message across
  // ready hosts. Complete renders can differ by host, while rail-only updates reuse one string.
  private lastRailMessageType: 'render' | 'rail' | null = null;
  private lastRailMessageSerializedBytes: number | null = null;
  private lastRailAdoptionsJson = '';
  // Session-list state increments this revision. An unchanged settled revision skips payload collection.
  private railRevision = 0;
  private lastRailRevision = -1;
  private lastRailDay = '';
  private lastRailCountsJson = '';
  // Inputs for the last session-list payload, including the local day. Matching inputs skip rebuilding it.
  private lastRailKey: RailInputKey | null = null;
  // Complete row projections by selected session.
  private heldRailPayloads: Map<string | null, RailPayloadRows> | undefined;
  private heldSessionRows: PayloadRows<(typeof this.sessionRows)[number]> | undefined;
  private heldHostRows: WeakMap<PanelHost, PayloadRows<(typeof this.sessionRows)[number]>> | undefined;
  private selectionSources:
    | { catalog: readonly SessionFile[]; byId: Map<string, SessionFile[]>; byFile: Map<string, SessionFile> }
    | undefined;
  // The state that the last computation of every listed session read. `selectionScope` compares a selection with it.
  private selectionBasis: SelectionBasis | undefined;
  // Files whose metadata or read window changed, and sessions whose stored name changed, after that computation read them.
  private changedSessionFiles: Set<string> | undefined;
  private changedSessionIds: Set<string> | undefined;
  // Moves at each note of a changed file or session, so a poll compares the notes since its quiet basis in one step.
  private changedSessionsRevision = 0;
  // What the last refresh of the held catalog read, when a poll can stand in for the next one. Every refresh drops it.
  private quietBasis: QuietBasis | undefined;
  // Moves at each metadata, turn start, enrichment and recovery read of a session.
  private sessionReads = 0;
  // The sessions in the running group of the session list order, with the order that `railRows` built.
  private railOrderGroups: { order: readonly string[]; running: number } | undefined;
  // When each listed row changes its age wording or cache mark. A row that a computation builds adds its next instant, from
  // the first build on. Null means that the host dropped the instants, until a selection of every listed session builds them.
  private railClock: RailClock | null | undefined;
  // The lifetime rail facts that the last outcomes read.
  private lifetimeRead: Readonly<Record<string, SessionRailFacts>> | undefined;
  private selectionRows: typeof this.sessionRows | undefined;
  private selectionStatusRows: readonly { id: string; agentKey: string }[] | undefined;
  private selectionOutcomes: Map<string, TurnOutcome | null> | undefined;
  private selectionWindows: Map<string, TurnStarts> | undefined;
  private sessionRowIndex: { rows: PanelProvider['sessionRows']; byId: Map<string, number> } | undefined;
  private sessionParentCatalog: readonly SessionFile[] | undefined;
  private childSources:
    | {
        children: readonly ClaudeChildSessionFile[];
        references: readonly ClaudeChildSessionReference[];
        byParent: Map<string, { children: ClaudeChildSessionFile[]; references: ClaudeChildSessionReference[] }>;
      }
    | undefined;
  // The Codex children of each parent thread, in list order, for the list that `codexSubagents` held when it was built.
  private codexChildIndex:
    | { children: readonly CodexSubagentFile[]; byParent: Map<string | null, CodexSubagentFile[]> }
    | undefined;
  // Pending-source state used by the last session-list payload. A selection render can advance the figure cache independently.
  private railPendingAnswers: SpendPendingAnswers | null = null;
  // Selection render that owes a session-list update. A skipped save update is posted when that render settles without supplying it.
  private railSeedOwedFor: number | null = null;
  private railSeedSkipped = false;
  private sessionOutcomes = new Map<string, TurnOutcome | null>();
  // Selection-independent turn starts, projected from accepted metadata and lifetime facts.
  private windows = new Map<string, TurnStarts>();
  // Search entries by session file revision. Entries contain prompts and summaries without tool-result bodies.
  private corpus = new Map<string, { mtimeMs: number; size: number; entries: SearchEntry[] }>();
  private disposables: vscode.Disposable[] = [];
  // Removes the step recorder of the leftover scans of atomic writes on the host thread.
  private untimeTemporaryLists?: () => void;

  // Times one synchronous call on the host thread under a name.
  hostStep<T>(name: string, run: () => T): T {
    return timedHostStep(this.performanceCounters, name, run);
  }

  // Times a process start on the host thread. Both calls read the counters when they run, so a field initializer can
  // pass the provider as the recorder of a start site.
  processStartBegan(): number {
    return this.performanceCounters?.processStartBegan?.() ?? 0;
  }

  processStartEnded(caller: string, began: number): void {
    this.performanceCounters?.processStartEnded?.(caller, began);
  }

  private poll: ReturnType<typeof setInterval> | null = null;
  private pollGate: PollDirectoryGate | null = null;
  // When the poll in flight started its directory stats, or null.
  private pollInFlight: number | null = null;
  private catalogWalk: CatalogWalkTimes | null = null;
  private catalogWalkPendingAt: number | null = null;
  // The catalog walk that runs now, with the signal of its refresh. `overdue` is true when the refresh deadline passed
  // during the walk. `ended` resolves when the walk ends, and a walk that lists commits before any waiter runs.
  private catalogWalkRunning: { signal: AbortSignal; overdue: boolean; ended: Promise<void> } | null = null;
  private lastSignature = '';
  private lastSpendSourceSignature = '';
  // The rows lastSpendSourceSignature signed, so a targeted offer can name every row that moved since.
  private spendSourceRows: readonly SessionFile[] = [];
  // Catalog and folder identity retained for selection refreshes. Filesystem refreshes replace this snapshot.
  private catalog: { folders: string; sessions: SessionFile[] } | null = null;
  // The rows, roots and discovery parents of the last filesystem walk. Discovery progress can put accepted rows back
  // into `catalog`. The parents include Claude sessions that prompt admission left out of the rows.
  private walkedCatalog: { scope: string; sessions: SessionFile[]; parents: SessionFile[] } | null = null;
  private unknownPathClassifier: { inputs: readonly unknown[]; shapeOf: (file: string) => UnknownPathShape } | null =
    null;
  // The check for rollouts of other folders, with the inputs that its index read.
  private foreignRolloutIndex: {
    inputs: readonly unknown[];
    foreign: (file: string, spellings: readonly string[]) => boolean;
  } | null = null;
  // The broad walk that watcher batches of rollouts of other folders left owed. `since` is the monotonic time of the oldest
  // batch that no walk served, and `batches` counts the owed batches. `attempted` is the monotonic start of the last refresh
  // walk that could serve them.
  private owedWalk: {
    since: number;
    batches: number;
    attempted: number | null;
    serving: OwedWalkServe | null;
  } | null = null;
  // The existing-session list from the last payload that completed discovery and required
  // metadata. A working catalog can move while that work is still in flight. Local drafts
  // compose with this accepted list, or with no existing rows before the first publication.
  private authoritativeCatalog: SessionFile[] | null = null;
  // Working directories survive catalog invalidation until the replacement scope is ready.
  private scopeSessionDirectories = new Map<string, string>();
  // The repository scope roots the authoritative catalog was listed under. Only a list complete under these roots holds the loading line.
  private authoritativeCatalogScope?: string;
  // The repository scope roots under which the published catalog was built from a complete discovery reply. A catalog reused after an
  // incomplete pass keeps the stamp it had, and a scope change clears it. The session list is complete when it equals the current roots.
  private completeCatalogScope?: string;
  // Programmatic completeness belongs to the catalog membership accepted from complete discovery: each file with its device and
  // inode. Transcript appends leave it unchanged.
  private sessionReadDiscoveryRevision?: string;
  // The accepted list that a merge advanced the listing proof to. `sessionReadProofFor` gives the proof the digest of this list.
  private sessionReadProofCatalog?: readonly SessionFile[];
  // Rows that merged since the last poll, for the spend sources and for the project spend post.
  private compressedSourcesOwed = false;
  private compressedSourcesFailureWarned = false;
  private compressedSpendPostOwed = false;
  // Backfill batches that changed the facts since the last poll, for the project spend snapshot.
  private compressedSnapshotOwed = false;
  // The longest single merge of this activation, for the `compressedMergeMaxMs` gauge.
  private compressedMergeLongestMs?: number;
  // The longest host time of one load or follow message, and the largest worker heap of the load, for their gauges.
  private compressedLoadApplyLongestMs?: number;
  private compressedLoadWorkerHeapLargestMB?: number;
  // Each provider instance signs its own session cursors, so a reload invalidates every cursor it issued.
  private sessionCursorSecret?: Buffer;
  // Session pages over one accepted catalog and scope filter, sort, and serialize that catalog once.
  private sessionPageIndex?: {
    catalog: readonly SessionFile[];
    // Each catalog row by file, or undefined when two rows share a file.
    rows: Map<string, SessionFile> | undefined;
    roots: string;
    scoped: SessionFile[];
    ids: Set<string>;
    identities: SessionQueryContext['identities'];
    sources: SessionPageSource[];
    discovery: string;
  };
  // Scope membership of each recorded working directory under one scope roots string. It outlives each catalog, because a refresh
  // publishes a new catalog array while sources share few working directories. The key is the exact recorded string, so platform
  // case rules stay inside `folderMatcher`.
  private sessionScopeMembers?: { roots: string; inScope: (cwd: string) => boolean; members: Map<string, boolean> };
  // The file and kind of each failed session read that is logged. A failed metadata, turn start, enrichment, or recovery read is logged
  // once per file and kind until that kind of read succeeds, and it never keeps the session list loading.
  private sessionReadFailures = new Set<string>();
  // Whether the latest catalog refresh read filesystem revisions. Project cost reuses those revisions only after a filesystem walk.
  private catalogWalked = true;
  // The generation of the last catalog walk whose Codex and child rows a held-file sweep checked.
  private sweptWalkGeneration = 0;
  // Diff sides by URI, in insertion order. The byte budget evicts the oldest entries.
  readonly patches = new Map<string, string>();
  private patchBytes = 0;
  // File icon theme cached until the editor reports a theme change.
  private icons = new IconThemeSource();
  private projectSpendWorkspace: string | null = null;
  // The workspace identity is available for the first render. Its persisted ledger is not
  // restored until that render has reached every ready host.
  private projectSpendHydrated = false;
  private projectSpendHydrationReady = false;
  private projectSpendHydrationTick: ReturnType<typeof setTimeout> | null = null;
  // The workspace epoch whose hydration waits for the ledger save queue to run empty.
  private projectSpendHydrationWait: number | null = null;
  // Integrity queues supplement targeted source events with independent periodic checks.
  private spendIntegrity?: IntegrityScheduler;
  private spendSourcesByFile = new Map<string, { file: string; agent: AgentKind; primary?: boolean }>();
  private spendFilesBySession = new Map<string, string[]>();
  private spendNativeChildren = new Set<string>();
  private spendRecordsByFile = new Map<string, number>();
  private spendChecks = new SpendCoverage();
  private spendCoverageAt: number | null = null;
  private projectSpendRevision = 0;
  private projectSpendEpoch = 0;
  private projectSpendSnapshot: ProjectSpendView | null = null;
  private projectSpendSnapshotDate: string | null = null;
  private projectSpendSnapshotPrice = publicProjectSpendPrice;
  private projectSpendSnapshotPricingUntil = publicPricingValidUntil();
  private projectSpendTomorrow: { date: string; view: ProjectSpendView } | null = null;
  private projectSpendRebuild: ReturnType<typeof setTimeout> | null = null;
  private projectSpendBuild: Generator<void, ProjectSpendView> | null = null;
  private lifetimeFigures = new SessionFiguresCache<SessionPricedFigures, LifetimeFigures, SessionHeldFigures>();
  private dispatchedCardPrints = new Map<string, string>();
  // The cache-expiry warning each drawn turn card shows, by card key.
  private cacheExpiryCardPrints = new Map<string, string>();
  private childCacheExpiryAttribution = new ChildCacheExpiryAttribution();
  private projectSpendFiles: SpendFileIndex[] = [];
  private projectSpendVisibleFiles: SpendFileIndex[] = [];
  private projectSpendQueue: { file: string; agent: AgentKind; primary?: boolean }[] = [];
  private projectSpendQueued = new Set<string>();
  private projectSpendTick: ReturnType<typeof setTimeout> | null = null;
  private readonly projectSpendOffers = new Set<ReturnType<typeof setTimeout>>();
  private projectSpendMidnight: ReturnType<typeof setTimeout> | null = null;
  private readonly projectSpendSaveScheduler: BoundedTrailingScheduler;
  private projectSpendSaveOwed = false;
  // When the oldest change the saved ledger lacks was made, kept across failed saves.
  private projectSpendSaveOwedSince: number | null = null;
  private projectSpendSaveRetry: ReturnType<typeof setTimeout> | null = null;
  private projectSpendSaveRetries = 0;
  // Runs the ledger saves of every workspace of this window, one at a time. Created at the first save.
  private spendLedgerSaves?: SpendLedgerSaveQueue;
  // The final ledger writes of the shutdown, in the order they run.
  private shutdownLedgerEntries?: SpendLedgerSaveEntry[];
  // True when a ledger save whose rename has started holds the final ledger writes at the shutdown.
  private shutdownLedgerWaits?: boolean;
  // The ledger that the shutdown writes no more, because its bound passed while a rename of it was pending.
  private shutdownLedgerDropped?: string | null;
  private projectSpendRailOwed = false;
  private projectSpendIndexing = false;
  private projectSpendCostQueue: string[] | null = null;
  private projectSpendCostOwners = new Map<
    string,
    { owner: SessionSpendSource; length: number; files: ReadonlySet<string> }
  >();
  // Performance counters share measurements with diagnostics. Disabled logging skips record construction.
  private readonly performanceCounters = new PanelPerformanceCounters(Date.now(), this.performanceSink());
  private readonly startupThresholds = new StartupThresholdWatch();
  // Panel loading's start time on the `performance.now()` clock. Startup thresholds measure elapsed time from this value.
  private panelStartedAt: number | null = null;
  private startupHistory?: StartupHistory;
  private startupCache: Record<string, unknown> = {};
  private startupArtifact: unknown = { unavailable: true };
  private startupProgressAt = 0;
  private startupProgressSequence = 0;
  private startupFailureGeneration = -1;
  private startupLoadingSent = '';
  // What the session-list loading line publishes. It holds the line hidden for the scope roots that completed the list, and it writes
  // each change of the line and each repository scope decision to the diagnostics log. The first use creates it.
  private loadingLineState?: SessionLoadingLine;
  private get loadingLine(): SessionLoadingLine {
    return (this.loadingLineState ??= new SessionLoadingLine((event, record) => this.diagnostics?.warn(event, record)));
  }
  // The latest accepted discovery checkpoint and the scope roots it belongs to. Pending loading statuses repeat its source count, so
  // a render or loading post that has no count of its own never replaces the counter the panel is showing. A scope change makes it stale.
  private startupSourceCheckpoint: {
    scope: string;
    checkpoint: import('./progressiveworker').DiscoveryCheckpoint;
  } | null = null;
  // The count last derived from a checkpoint, so a status post does not walk the catalog again while the checkpoint is unchanged.
  private startupSourceCounted: {
    checkpoint: object;
    key: string;
    count: { completed: number; known: number };
    // The normalized paths of the parent and catalog files, with the arrays they came from.
    sources: {
      parents: readonly SessionFile[];
      catalog: readonly SessionFile[];
      parentCount: number;
      catalogCount: number;
      known: ReadonlySet<string>;
    };
  } | null = null;
  private readonly warnedMessageBudgets = new Set<string>();
  // The render posts whose bytes the host measured. Every sixteenth one, from the first, measures its complete fields.
  private renderPostsMeasured = 0;
  private performanceOutput: vscode.OutputChannel | null = null;

  // Live panel state shared by attached hosts and persisted through the memento.
  private saved: PanelState = normalizePanelState(null);
  private windowStateHandler: ((state: WindowState) => void) | null = null;
  private sessionWriteQueue: Promise<unknown> = Promise.resolve();
  private filterRequests?: SessionFilterRequests;
  private filterReady?: Set<{
    webview: vscode.Webview | undefined;
    operation: FilterOperation;
    resolve(): void;
    reject(error: Error): void;
  }>;
  private filterApplications?: Map<
    string,
    {
      host: PanelHost;
      saving: boolean;
      query: string;
      operation: FilterOperation;
      resolve(): void;
      reject(error: Error): void;
    }
  >;
  private readPersistence?: HostReadPersistence<PanelState>;
  private readObservations = new SessionReadObservations(crypto.randomUUID());
  private agentReadSources = new AgentReadSources();
  private admittedReadSources = new Map<string, AgentReadSource>();
  private readSequence = 0;
  private readerPages?: WeakMap<
    PanelHost,
    { id: string; sequence: number; documentId?: string; pending?: { documentId: string; challenge: string } }
  >;
  private restoringReadSources = false;
  private restoredReadSources?: string;

  private readOwner(): HostReadPersistence<PanelState> {
    if (this.readPersistence) return this.readPersistence;
    let previousState = normalizePanelState(this.saved);
    let previous = JSON.stringify([
      previousState.read,
      previousState.readTo,
      previousState.since,
      previousState.readRevision ?? 0,
      [...projectAgentRead(previousState.agentRead ?? [], this.readFacts(false))],
    ]);
    return (this.readPersistence ??= new HostReadPersistence(
      normalizePanelState(this.saved),
      async (state) => {
        if (!this.memento) throw new Error('Panel preferences are unavailable.');
        await this.memento.update(STATE_KEY, state);
      },
      async (state) => {
        Object.assign(this.saved, {
          read: state.read,
          readTo: state.readTo,
          since: state.since,
          agentRead: state.agentRead,
          readRevision: state.readRevision,
        });
        const synchronization = this.readSynchronization();
        const signature = JSON.stringify([
          state.read,
          state.readTo,
          state.since,
          state.readRevision ?? 0,
          synchronization.agentRead,
        ]);
        if (signature === previous) return;
        for (const host of this.hosts) {
          if (
            this.readyHosts.has(host) &&
            !(await this.sendToHost(host, { type: 'readState', state: synchronization }))
          )
            throw new Error('The saved read state could not reach the panel.');
        }
        const counts = this.unreadCounts();
        const countsChanged = JSON.stringify([...counts]) !== this.lastRailCountsJson;
        const otherAgentMarks = (one: PanelState) =>
          JSON.stringify((one.agentRead ?? []).filter((record) => record.sessionId !== this.showing));
        if (
          this.railSeedOwedFor === this.selectionGeneration &&
          readMovedOnlyFor(this.showing, previousState, state) &&
          otherAgentMarks(previousState) === otherAgentMarks(state)
        ) {
          if (countsChanged) this.railRevision++;
          this.railSeedSkipped = true;
        } else this.postRail(countsChanged, 'readOwner', counts);
        previousState = state;
        previous = signature;
      },
    ));
  }

  private persistHostState(): Promise<void> {
    this.hostSaveGeneration = (this.hostSaveGeneration ?? 0) + 1;
    return this.saveHostState((stored) => {
      const snapshot = structuredClone(this.saved);
      return this.readOwner().saveHost((current) => stored(preserveHostRead(current, snapshot)));
    });
  }

  // Every save of the whole panel state runs through here. `save` passes the state it stores through `stored`, so the stored sent
  // book follows each save that reaches storage. Host health times each save from this call to its settlement and counts unsettled saves.
  private saveHostState<T>(save: (stored: (state: PanelState) => PanelState) => Promise<T>): Promise<T> {
    const started = performance.now();
    const key = (this.hostSaveSequence = (this.hostSaveSequence ?? 0) + 1);
    const pending = (this.pendingHostSaves ??= new Map());
    pending.set(key, started);
    let sentPrompts: string | undefined;
    let saving: Promise<T>;
    try {
      saving = save((state) => {
        sentPrompts = JSON.stringify(state.sentPrompts ?? {});
        return state;
      });
    } catch (error) {
      pending.delete(key);
      throw error;
    }
    // These handlers run before the caller's, so a caller that compares with the stored sent book reads this save's book.
    void saving.then(
      () => {
        pending.delete(key);
        if (sentPrompts !== undefined) this.storedSentPrompts = sentPrompts;
        this.health?.observe('hostSave', performance.now() - started);
      },
      (error: unknown) => {
        pending.delete(key);
        // A publication failure follows a successful store, so storage holds this save's book.
        if (error instanceof ReadPublicationError && sentPrompts !== undefined) this.storedSentPrompts = sentPrompts;
        const refused = error instanceof Error && error.message === 'The read save limit was reached.';
        this.health?.observe('hostSave', performance.now() - started, refused ? 'rejected' : 'failed');
      },
    );
    return saving;
  }

  private hostSaveSequence?: number;
  // Start times of host saves that have not settled.
  private pendingHostSaves?: Map<number, number>;
  // The sent book that storage holds from the last host save, as JSON.
  private storedSentPrompts?: string;
  // The pruned sent book of the pruning save in flight, as JSON.
  private savingSentPrompts?: string;

  private currentReadSource(record: AgentReadRecord): AgentReadSource | null {
    const held = this.projectedReadFacts(record);
    if (held) return held;
    const scope = this.readScopeKey();
    if (scope === null) return null;
    const roots = this.repositoryScope.snapshot(this.folders()).roots;
    const accepted = this.authoritativeCatalogScope === JSON.stringify(roots) ? this.authoritativeCatalog : null;
    const matches = accepted
      ? this.sessionPageIndexFor(accepted, JSON.stringify(roots), roots).scoped.filter(
          (one) => one.sessionId === record.sessionId,
        )
      : [];
    if (matches.length !== 1 || matches[0].agent !== record.provider || !this.sessionReadAdmitted(matches[0]))
      return null;
    const facts = this.agentReadSources.resolve(this.readSource(matches[0]), () => this.readScopeKey(), roots);
    if (facts) {
      this.admittedReadSources.delete(record.sessionId);
      this.admittedReadSources.set(record.sessionId, facts);
      while (
        this.admittedReadSources.size > 32 ||
        [...this.admittedReadSources.values()].reduce((count, source) => count + source.turns.length, 0) > 2000
      )
        this.admittedReadSources.delete(this.admittedReadSources.keys().next().value!);
    }
    return facts;
  }

  private readFacts(open = true): (record: AgentReadRecord) => AgentReadSource | null {
    const held = new Map<string, AgentReadSource | null>();
    return (record) => {
      const key = `${record.provider}:${record.sessionId}`;
      if (!held.has(key)) held.set(key, open ? this.currentReadSource(record) : this.projectedReadFacts(record));
      return held.get(key)!;
    };
  }

  private projectedReadFacts(record: AgentReadRecord): AgentReadSource | null {
    const facts = this.admittedReadSources.get(record.sessionId);
    if (!facts || facts.scope !== this.readScopeKey()) return null;
    const roots = this.repositoryScope.snapshot(this.folders()).roots;
    const matches =
      this.authoritativeCatalogScope === JSON.stringify(roots)
        ? ((this.selectionSources?.catalog === this.authoritativeCatalog
            ? this.selectionSources.byId.get(record.sessionId)
            : this.authoritativeCatalog?.filter((one) => one.sessionId === record.sessionId)) ?? [])
        : [];
    return matches.length === 1 &&
      matches[0].agent === facts.provider &&
      this.sessionReadAdmitted(matches[0]) &&
      guardedSourceIdentity(matches[0]) === facts.source &&
      guardedSourceRevision(matches[0].file) === facts.sourceRevision
      ? facts
      : null;
  }

  private readSynchronization() {
    return {
      revision: this.saved.readRevision ?? 0,
      read: [...this.saved.read],
      readTo: { ...this.saved.readTo },
      since: this.saved.since,
      agentRead: [...projectAgentRead(this.saved.agentRead ?? [], this.readFacts(false))],
    };
  }

  private restoreAgentReads(): void {
    if (this.restoringReadSources || !this.saved.agentRead?.length) return;
    const sessions = new Set(this.saved.agentRead.map((record) => record.sessionId));
    // The index of the authoritative catalog by session finds the sources of the acknowledged sessions. The first lookup in
    // a catalog builds that index over every listed session. Later lookups in that catalog make no such pass.
    const catalog = this.authoritativeCatalog;
    const signature = JSON.stringify([
      this.saved.agentRead,
      this.readScopeKey(),
      this.authoritativeCatalogScope,
      catalog &&
        this.sourcesForSelection(catalog, sessions).map((source) => [
          source.agent,
          source.sessionId,
          source.file,
          source.size,
          source.mtimeMs,
          source.dev,
          source.ino,
          guardedSourceRevision(source.file),
          guardedSourceIdentity(source),
        ]),
    ]);
    if (signature === this.restoredReadSources) return;
    this.restoringReadSources = true;
    const records = [
      ...new Map(this.saved.agentRead.map((record) => [`${record.provider}:${record.sessionId}`, record])).values(),
    ];
    const next = () => {
      if (this.disposed) {
        this.restoringReadSources = false;
        return;
      }
      const record = records.shift();
      if (record) {
        this.currentReadSource(record);
        setImmediate(next);
        return;
      }
      this.restoringReadSources = false;
      const facts = this.readFacts(false);
      const retained = this.saved.agentRead ?? [];
      const nextState = reduceReadOperation(
        {
          revision: this.saved.readRevision ?? 0,
          read: this.saved.read,
          readTo: this.saved.readTo,
          since: this.saved.since,
          agentRead: retained,
        },
        { id: 'restoration-check', observedRevision: this.saved.readRevision ?? 0, action: 'invalidate' },
        facts,
      );
      if (nextState?.agentRead.length === retained.length) {
        this.restoredReadSources = signature;
        void Promise.resolve(this.readOwner().publishAccepted()).catch(() => {});
        return;
      }
      void this.readOwner()
        .readerEvent(
          {
            id: `invalidate:${++this.readSequence}`,
            namespace: 'host',
            observedRevision: this.saved.readRevision ?? 0,
            action: 'invalidate',
          },
          this.readFacts(false),
        )
        .then(() => {
          this.restoredReadSources = undefined;
        })
        .catch(() => {});
    };
    setImmediate(next);
  }

  public guardedReadRequest(request: import('./sessionrequests').SessionRequest) {
    const owner = this.readOwner();
    return runSessionRead(
      {
        requestId: request.id,
        sessionId: request.params.sessionId!,
        observation: request.params.observation!,
        requester: requesterOf(request),
        dryRun: request.params.dryRun === true,
      },
      this.readObservations,
      owner.operations,
      this.readFacts(),
      (state) => owner.persistRead(state),
      () => owner.publishAccepted(),
      this.readFacts(),
    );
  }

  private readerRead(operation: ReaderReadEvent, host: PanelHost): Promise<void> {
    const page = this.readerPages?.get(host);
    if (this.disposed || !this.hosts.includes(host) || !this.readyHosts.has(host) || !page?.documentId)
      return Promise.resolve();
    const prefix = `${page.documentId}:`;
    const suffix = operation.id.slice(prefix.length);
    const sequence = Number(suffix);
    if (!operation.id.startsWith(prefix) || !/^[1-9][0-9]*$/.test(suffix) || !Number.isSafeInteger(sequence))
      return Promise.resolve();
    const reply = async (admitted: boolean) => {
      await this.sendToHost(host, { type: 'readerReadAdmission', id: operation.id, admitted });
    };
    if (sequence <= page.sequence) return reply(true);
    // The page posts in sequence order. A gap refuses without consuming either event.
    if (sequence !== page.sequence + 1) return reply(false);
    let admitted = false;
    const result = this.readOwner()
      .readerEvent(
        operation,
        this.readFacts(),
        (one) => {
          const target = one.target;
          if (one.action === 'session')
            return this.windows.has(target.sessionId) && this.newestTurns().get(target.sessionId) === one.newestAt;
          return this.cards.some(
            (card) =>
              card.kind === 'turn' &&
              card.sessionId === target.sessionId &&
              card.startedAt === target.startedAt &&
              card.promptId === target.promptId,
          );
        },
        undefined,
        () => {
          page.sequence = sequence;
          admitted = true;
        },
      )
      .then(() => undefined);
    void reply(admitted).catch(() => {});
    return result;
  }
  private hostPinnedFoldRevision = 0;
  private preferenceResetRevision = 0;
  private membershipWrites?: Map<string, { persisted: Promise<void> }>;

  public async handleSessionRequest(request: import('./sessionrequests').SessionRequest): Promise<unknown> {
    if (request.method === 'filter') return this.applySessionFilter(request);
    if (!['start', 'setups', 'curate'].includes(request.method)) return this.readSessionRequest(request);
    if (request.method === 'curate') {
      const run = () => this.curateSessionRequest(request);
      const pending = (this.sessionWriteQueue ?? Promise.resolve()).then(run, run);
      this.sessionWriteQueue = pending;
      return pending;
    }
    const folders = this.folders();
    const scope = this.repositoryScope.snapshot(folders);
    // A start that fails a check before delivery answers with the refused reply. A listing keeps the thrown error.
    const refuse = (reason: string): unknown => {
      if (request.method !== 'start') throw new Error(reason);
      return launchRefusal(request, reason);
    };
    if (this.disposed) return refuse('This Arc window is closed. Run arc windows and select a live window.');
    if (!folders[0])
      return refuse('This Arc window has no folder open. Open a project folder in it, or select another window.');
    if (!scope.ready) return refuse("Arc is still loading this window's folders. Wait for it to finish and retry.");
    if (!this.readyHosts.size) return refuse('The Arc panel is not open in this window. Open the Arc panel and retry.');
    if (!this.setupProject)
      return refuse("Arc has not loaded this window's setups yet. Wait for it to finish and retry.");
    const { view } = this.launcherFor();
    if (request.method === 'setups') return setupListing(view, this.setupProject);
    const params = request.params;
    const text = params.prompt!;
    if (!text.trim()) return refuse('Supply a nonempty prompt.');
    const profile = launcherProfile(view, params.setup!);
    if (!profile)
      return refuse(
        'This window does not offer that setup. Run arc setups and choose a returned key or offered value.',
      );
    if (this.pendingModels.includes(profile.agent))
      return refuse("Arc is still loading that provider's models. Run arc setups until it lists them, then retry.");
    if (!this.onSendDraftPrompt || !this.memento) return refuse('Session delivery or saving is unavailable.');
    let policy: ReturnType<typeof launchPolicy>;
    try {
      policy = launchPolicy(profile.agent, params.readOnly === true, params.readTools, profile.permissionMode);
    } catch (error) {
      return refuse(error instanceof Error ? error.message : String(error));
    }
    const tierRefusal = params.serviceTier === undefined ? null : serviceTierRefusal(params.serviceTier, profile.agent);
    if (tierRefusal) return refuse(tierRefusal);
    const lifetimeRefusal = params.cacheLifetime ? cacheLifetimeRefusal(params.cacheLifetime, profile.agent) : null;
    if (lifetimeRefusal) return refuse(lifetimeRefusal);
    let cwd: string;
    try {
      cwd = scopedLaunchCwd(params.cwd, folders, scope.roots);
    } catch (error) {
      return refuse(error instanceof Error ? error.message : String(error));
    }
    const draft = {
      ...newSessionDraft(`${DRAFT_SESSION_PREFIX}${crypto.randomUUID()}`, cwd, null, Date.now(), profile),
      policy,
      agentRun: params.agentRun,
      ...(params.cacheLifetime ? { cacheLifetime: params.cacheLifetime } : {}),
      ...(params.serviceTier === undefined ? {} : { serviceTier: canonicalServiceTier(params.serviceTier) }),
    };
    const start = guardedStartContext(request);
    if (params.dispatch) {
      if (!this.onReserveDispatch) return refuse('Dispatch receipt storage is unavailable.');
      start.launchId = this.onReserveDispatch(request, draft);
    }
    const delivery = await this.onSendDraftPrompt(draft, { text, assets: [] }, undefined, start);
    if (!delivery.delivered || !delivery.session) return launchRefusal(request, delivery.reason, start.launchId);
    const session = delivery.session;
    const errors: string[] = delivery.reason ? [delivery.reason] : [];
    const metadata: {
      labels: { state: 'saved' | 'uncertain'; values: string[] };
      pinned: { state: 'saved' | 'uncertain'; value: boolean };
      name?: { requested: string; state: InitialSessionName['state']; error?: string };
    } = {
      labels: { state: 'uncertain', values: [] },
      pinned: { state: 'uncertain', value: params.pinned === true },
      ...(params.name ? { name: { requested: params.name, state: 'uncertain' as const } } : {}),
    };
    let initialName: InitialSessionName | undefined;
    try {
      this.adoptDraft(draft.draftId, session, draft, undefined, true);
      this.picks = withSessionSettings(this.picks, session, {
        ...sessionSettingsForProfile(profile, this.models[profile.agent]),
        ...(draft.serviceTier === undefined ? {} : { serviceTier: draft.serviceTier }),
      });
      if (params.agentRun) {
        this.startedHere.delete(session);
        this.saved.started = [...this.startedHere].slice(-SESSION_LIMIT);
        this.saved.agentRuns = [...(this.saved.agentRuns ?? []), session].slice(-SESSION_LIMIT);
      }
      await this.onSessionSettingsAdopted?.(session, { ...this.picks[session] });
      this.saved.labels = setSessionLabels(this.saved.labels, session, params.labels ?? []);
      metadata.labels.values = labelsOf(this.saved.labels, session);
      if (params.name && profile.agent === 'codex') {
        this.cancelInitialName(session);
        initialName = {
          provider: 'codex',
          session,
          cwd: draft.cwd,
          requested: sessionRenameTitle(params.name)!,
          activation: (this.initialNameActivation ??= crypto.randomUUID()),
          revision: crypto.randomUUID(),
          state: 'pending',
          attempts: 0,
          possibleWrite: false,
        };
        this.saved.initialNames = Object.fromEntries(
          Object.entries({ ...this.saved.initialNames, [session]: initialName }).slice(-SESSION_LIMIT),
        );
        for (const retained of this.initialNameOperations?.keys() ?? []) {
          if (!this.saved.initialNames[retained]) this.cancelInitialName(retained);
        }
      }
      const initialPinWrite = params.pinned ? { persisted: Promise.resolve() } : undefined;
      if (params.pinned) {
        (this.membershipWrites ??= new Map()).set(session, initialPinWrite!);
        this.pinnedTop.add(session);
      }
      this.saved.pinnedTop = [...this.pinnedTop];
      const persisted = Promise.resolve().then(() => this.writeDrafts());
      if (initialPinWrite) {
        initialPinWrite.persisted = persisted.finally(() => {
          if (this.membershipWrites?.get(session) === initialPinWrite) this.membershipWrites.delete(session);
        });
        await initialPinWrite.persisted;
      } else {
        await persisted;
      }
      metadata.labels.state = 'saved';
      metadata.pinned.state = 'saved';
      if (params.name) {
        if (!this.onRenameStartedSession) throw new Error('The new session cannot be named.');
        if (initialName) this.startInitialName(initialName);
        else {
          await this.onRenameStartedSession(profile.agent, session, draft.cwd, params.name);
          metadata.name = { requested: params.name, state: 'saved' };
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      errors.push(reason);
      if (metadata.name) metadata.name.error = reason;
      if (initialName) {
        initialName.state = metadata.labels.state === 'saved' ? 'failed' : 'uncertain';
        initialName.error = reason;
        await this.writeDrafts().catch(() => {});
      }
    }
    if (initialName) {
      const stored = this.saved.initialNames?.[session] ?? initialName;
      metadata.name = {
        requested: stored.requested,
        state: stored.state,
        ...(stored.error ? { error: stored.error } : {}),
      };
      if (NAME_STATES_WITHOUT_NAME.includes(stored.state) && !errors.length)
        errors.push(stored.error ?? 'The initial session name was not saved.');
    }
    void this.post({ type: 'labelsChanged', session });
    this.postRail(true, 'handleSessionRequest');
    this.refreshFrom('session-request', true);
    return {
      version: 1,
      status: errors.length ? 'accepted-with-errors' : 'accepted',
      sessionId: session,
      provider: profile.agent,
      requestedSetup: profile,
      agentRun: params.agentRun,
      requester: request.requester,
      errors,
      metadata,
      ...(start.launchId ? { launchId: start.launchId } : {}),
    };
  }

  public isAgentRunLaunch(session: string): boolean {
    return this.saved.agentRuns?.includes(session) === true;
  }

  // Claude sessions that `ApiErrorResumer` may resume after an API error. A session qualifies when all of these hold.
  // It is a Claude main transcript with a recorded working directory, not a native subagent.
  // It has no dispatching parent, which already received the failed result and can redo the work.
  // Its transcript changed inside the resume window, and its newest turn failed.
  // This workspace started it, launched it as an agent run, or recorded a reader prompt to it.
  // It is not archived, running in this window, or waiting on a question.
  // It has no queued prompt, prompt in flight, unresolved delivery, or pending control.
  // No check before the recency check touches a file, so a large catalog costs one pass of field and set reads.
  public apiErrorCandidates(now = Date.now()): ResumeCandidate[] {
    if (this.disposed || !this.repositoryScopeReady || !this.catalog) return [];
    const keys = [...this.running];
    const edges = this.sessionParentEdgeSet?.edges;
    const out: ResumeCandidate[] = [];
    for (const session of this.catalog.sessions) {
      const id = session.sessionId;
      if (session.agent !== 'claude' || session.childTranscript || !session.cwd) continue;
      if (now - session.mtimeMs > RESUME_WINDOW_MS) continue;
      if (this.sessionOutcomes.get(id)?.error !== true) continue;
      const relation = edges?.get(id)?.relation;
      if (relation === 'subagent' || relation === 'dispatched') continue;
      const owned =
        this.startedHere.has(id) ||
        this.saved.agentRuns?.includes(id) === true ||
        this.saved.prompted?.includes(id) === true;
      if (!owned || this.hidden.has(id) || sessionRunning(keys, 'claude', id)) continue;
      if (this.asks.some((entry) => entry.session === id)) continue;
      if (this.continuationWork(id) === 'pending') continue;
      out.push({ session: id, cwd: session.cwd, file: session.file, name: this.titleFor(session) ?? id });
    }
    return out;
  }

  private async curateSessionRequest(request: import('./sessionrequests').SessionRequest): Promise<unknown> {
    const { sessionId: session, action, labels, dryRun, force } = request.params;
    const scope = this.repositoryScope.snapshot(this.folders());
    if (this.disposed || !scope.ready || !this.readyHosts.size || !this.memento)
      throw new Error('This Arc window is not ready to change sessions.');
    const sources = this.authoritativeCatalogScope === JSON.stringify(scope.roots) ? this.authoritativeCatalog : null;
    if (!sources) throw new Error("Arc has not finished listing this window's sessions. Run arc sessions and retry.");
    const matches = sources.filter(
      (source) => source.sessionId === session && (!source.cwd || isInside(source.cwd, scope.roots)),
    );
    if (matches.length !== 1)
      throw new Error(
        'This window lists no single session with that ID. Copy a complete ID from arc sessions and retry.',
      );
    let reason: string | null = null;
    let evaluatedRunStatus: SessionListingRow['runStatus'] | undefined;
    if (action === 'archive') {
      // The ID filter applies before paging, so the row is on the first page wherever it sorts.
      const listing = this.readSessionRequest({
        ...request,
        method: 'sessions',
        params: { sessionId: session },
        replyBytes: undefined,
      }) as { sessions: SessionListingRow[] };
      const key = sessionSourceKey(matches[0].agent, matches[0].sessionId, matches[0].file);
      const row = listing.sessions.find((row) => row.source === key);
      if (force) evaluatedRunStatus = row?.runStatus;
      reason = row
        ? archiveRefusal(row, force!)
        : 'Arc has no listing for that session. List the session again and retry.';
    }
    if (action === 'pin' && this.hidden.has(session!)) reason = 'Unarchive the session before pinning it.';
    const result = {
      version: 1,
      sessionId: session,
      action,
      requester: request.requester,
      ...(action === 'archive' && force ? { evaluatedRunStatus: evaluatedRunStatus ?? null } : {}),
    };
    if (reason) return { ...result, status: 'refused', reason };
    if (dryRun) return { ...result, status: 'dry-run' };
    if (action === 'label-add' || action === 'label-remove') {
      const held = labelsOf(this.saved.labels, session!);
      const keys = new Set((labels ?? []).map((name) => labelKey(labelName(name))));
      await this.changeSessionLabels(
        session!,
        action === 'label-add' ? [...held, ...labels!] : held.filter((name) => !keys.has(labelKey(name))),
      );
    } else {
      await this.updateSessionMembership(action!, session!);
    }
    return {
      ...result,
      status: 'applied',
      labels: labelsOf(this.saved.labels, session!),
      pinned: this.pinnedTop.has(session!),
      archived: this.hidden.has(session!),
    };
  }

  private async changeSessionLabels(
    session: string,
    names: readonly string[],
    browserSession = session,
  ): Promise<void> {
    const previous = this.saved.labels;
    const next = setSessionLabels(previous, session, names);
    this.saved.labels = next;
    try {
      await this.persistHostState();
    } catch (error) {
      if (this.saved.labels === next) this.saved.labels = previous;
      this.postRail(true, 'changeSessionLabels');
      await this.post(this.labelEditorReply(session, browserSession));
      await this.post({ type: 'labelsChanged', session: browserSession });
      throw error;
    }
    this.postRail(true, 'changeSessionLabels');
    await this.post(this.labelEditorReply(session, browserSession));
    await this.post({ type: 'labelsChanged', session: browserSession });
  }

  // The repository scope a session read binds. Null while the scope loads or after disposal.
  private readScopeKey(): string | null {
    if (this.disposed) return null;
    const folders = this.folders();
    const scope = this.repositoryScope.snapshot(folders);
    return scope.ready ? JSON.stringify([folders, scope.roots, scope.revision]) : null;
  }

  private sessionReadAdmitted(source: SessionFile): boolean {
    return !this.enumeratedAmbiguousIds?.has(source.sessionId) && this.membershipOf(source.sessionId) === 'present';
  }

  // Keeps the facts of a current session read and returns the observation the policy signs for them, if any.
  private observeGuardedRead(request: AttributedRequest, facts: GuardedObservationFacts): string | null {
    if (request.params.sessionId) (this.guardedReads ??= new Map()).set(request.params.sessionId, facts);
    return this.guardedObservation?.(request, facts) ?? null;
  }

  // Read facts port. Reports one session's facts when the policy admits a follow-up. A session without exactly one
  // catalog entry in the current scope, or without a panel row, is not current. Unknown rail status reports null.
  public guardedTargetFacts(session: string): GuardedTargetFacts | null {
    const scope = this.readScopeKey();
    if (scope === null) return null;
    const roots = this.repositoryScope.snapshot(this.folders()).roots;
    const key = JSON.stringify(roots);
    const accepted = this.authoritativeCatalogScope === key ? this.authoritativeCatalog : null;
    const matches = accepted
      ? this.sessionPageIndexFor(accepted, key, roots).scoped.filter((source) => source.sessionId === session)
      : [];
    const sourceRevision = matches.length === 1 ? guardedSourceRevision(matches[0].file) : null;
    const read = this.guardedReads?.get(session);
    const state = this.stateFor(session);
    const presses = (this.live[session] ?? []).filter((press) => !press.completed && !press.failed);
    const prompts = presses.filter((press) => press.kind === 'prompt').length;
    // An agent-requested compaction must not hold the work that the same request continues with.
    const controls = presses.filter((press) => press.kind !== 'prompt' && !press.byAgent).length;
    const status = this.railStatuses(Date.now(), session).statuses.get(session);
    return {
      current: matches.length === 1 && state !== null,
      archived: this.hidden.has(session),
      scope,
      sourceRevision,
      latestTurn: read && sourceRevision !== null && read.sourceRevision === sourceRevision ? read.latestTurn : null,
      queued: (this.queues[session] ?? []).length,
      pendingSubmissions:
        prompts +
        Number(this.submissionsInFlight?.has(session) ?? false) +
        Number(this.assetHandoffs.has(session)) +
        Number(this.staging.has(session)),
      pendingControls:
        controls +
        Number(Boolean(state?.clearing) || this.clearSettlements.has(session)) +
        Number(this.pendingQueueDrains.has(session)),
      background: status === undefined ? null : ACTIVE_RAIL_STATUSES.has(status),
      writerConflict: false,
    };
  }

  public questionSource(agent: string, session: string): string | null {
    const roots = this.repositoryScope.snapshot(this.folders()).roots;
    const key = JSON.stringify(roots);
    if (this.authoritativeCatalogScope !== key || !this.authoritativeCatalog) return null;
    const matches = this.sessionPageIndexFor(this.authoritativeCatalog, key, roots).scoped.filter(
      (source) => source.agent === agent && source.sessionId === session,
    );
    return matches.length === 1 ? matches[0].file : null;
  }

  public continuationSource(agent: 'claude' | 'codex', session: string): string | null {
    const scope = this.readScopeKey();
    const source = this.questionSource(agent, session);
    const state = this.stateFor(session);
    if (!scope || !source || !state || state.agent !== agent || this.hidden.has(session)) return null;
    const cwd = this.cwdForSession(agent, session);
    if (!cwd) return null;
    try {
      const stat = fs.lstatSync(source, { bigint: true });
      const identity = fileRevisionOf(stat);
      if (!stat.isFile() || stat.isSymbolicLink() || !supportedFileIdentity(identity)) return null;
      return JSON.stringify([fs.realpathSync.native(source), identity.dev, identity.ino, fs.realpathSync.native(cwd)]);
    } catch {
      return null;
    }
  }

  public continuationAuthority(agent: 'claude' | 'codex', session: string): string | null {
    const source = this.continuationSource(agent, session);
    const state = this.stateFor(session);
    if (!source || !state) return null;
    return JSON.stringify([
      source,
      JSON.stringify([this.folders(), this.repositoryScope.snapshot(this.folders()).roots]),
      state.settings.selectedModel,
      state.settings.confirmedModel,
      state.settings.selectedEffort,
      state.settings.confirmedEffort,
      state.askMode,
      state.effectiveMode,
      state.effectivePermissionMode,
    ]);
  }

  // Guarded facts that show pending work hold a continuation even while the session rows cannot confirm membership.
  public continuationWork(session: string): 'none' | 'pending' | 'absent' | 'unknown' {
    const work = this.readerWork(session);
    if (work === 'pending' || work === 'absent') return work;
    const facts = this.guardedTargetFacts(session);
    if (
      (facts && (facts.archived || facts.queued > 0 || facts.pendingSubmissions > 0 || facts.pendingControls > 0)) ||
      (this.stateFor(session)?.asks?.length ?? 0) > 0
    )
      return 'pending';
    return work === 'unknown' || !facts?.current ? 'unknown' : 'none';
  }

  private applySessionFilter(request: import('./sessionrequests').SessionRequest): Promise<unknown> {
    const query = request.params.query!;
    const error = sessionQueryError(query) ?? sessionQueryResolutionError(query, this.sessionQueryContext());
    if (error) throw new Error(error);
    const context = request.filterContext ?? {
      deadline: Date.now() + FILTER_LIMITS.operationMs,
      signal: new AbortController().signal,
    };
    this.filterRequests ??= new SessionFilterRequests();
    return this.filterRequests.run(
      context,
      async (operation) => {
        if (this.disposed || !operation.current()) throw new Error('The filter was not applied.');
        const resolutionError = sessionQueryResolutionError(query, this.sessionQueryContext());
        if (resolutionError) throw new Error(resolutionError);
        this.openInEditor();
        const ready = () =>
          this.hosts.find((host) => host.webview === this.editorPanel?.webview && this.readyHosts.has(host));
        if (ready()) return;
        await new Promise<void>((resolve, reject) => {
          this.filterReady ??= new Set();
          const waiter = { webview: this.editorPanel?.webview, operation, resolve, reject };
          this.filterReady.add(waiter);
          const cancelled = () => {
            this.filterReady?.delete(waiter);
            reject(new Error('The filter was not applied.'));
          };
          const timer = setTimeout(
            cancelled,
            Math.max(0, Math.min(FILTER_LIMITS.readyMs, context.deadline - Date.now())),
          );
          context.signal.addEventListener('abort', cancelled, { once: true });
          waiter.resolve = () => {
            clearTimeout(timer);
            context.signal.removeEventListener('abort', cancelled);
            this.filterReady?.delete(waiter);
            resolve();
          };
          waiter.reject = (error) => {
            clearTimeout(timer);
            context.signal.removeEventListener('abort', cancelled);
            this.filterReady?.delete(waiter);
            reject(error);
          };
        });
      },
      (operation) => {
        const host = this.hosts.find((host) => host.webview === this.editorPanel?.webview && this.readyHosts.has(host));
        if (!host || this.disposed || !operation.current()) throw new Error('The filter was not applied.');
        const resolutionError = sessionQueryResolutionError(query, this.sessionQueryContext());
        if (resolutionError) throw new Error(resolutionError);
        return new Promise<void>((resolve, reject) => {
          this.filterApplications ??= new Map();
          this.filterApplications.set(request.id, { host, saving: false, query, operation, resolve, reject });
          const remove = () => {
            const held = this.filterApplications?.get(request.id);
            if (held && held.operation === operation && !held.saving) {
              this.filterApplications!.delete(request.id);
              reject(new Error('The filter outcome is unknown.'));
            }
          };
          const timer = setTimeout(remove, Math.max(0, context.deadline - Date.now()));
          const entry = this.filterApplications.get(request.id)!;
          entry.resolve = () => {
            clearTimeout(timer);
            resolve();
          };
          entry.reject = (error) => {
            clearTimeout(timer);
            reject(error);
          };
          void Promise.resolve(
            this.sendToHost(host, {
              type: 'applySessionFilter',
              request: request.id,
              query,
              deadline: context.deadline,
            }),
          ).then((posted) => {
            if (!posted) remove();
          }, remove);
        });
      },
    );
  }

  private receiveSessionFilter(
    msg: Extract<import('./webview/protocol').PanelToHost, { type: 'sessionFilterApplied' }>,
    host: PanelHost,
  ): void {
    const pending = this.filterApplications?.get(msg.request);
    if (!pending || pending.host !== host || pending.saving) return;
    const state = msg.state as { railFilter?: unknown } | null;
    if (!state || state.railFilter !== pending.query || !pending.operation.panelApplied()) {
      this.filterApplications!.delete(msg.request);
      pending.reject(new Error('The filter outcome is unknown.'));
      return;
    }
    pending.saving = true;
    void this.saveState(msg.state, pending.operation.current)
      .then(pending.resolve, () => pending.reject(new Error('The filter was not saved.')))
      .finally(() => {
        if (this.filterApplications?.get(msg.request) === pending) this.filterApplications.delete(msg.request);
      });
  }

  public dispatchSource(provider: string, sessionId: string): SessionFile | null {
    const scope = this.repositoryScope.snapshot(this.folders());
    if (!scope.ready || this.authoritativeCatalogScope !== JSON.stringify(scope.roots)) return null;
    const matches = this.authoritativeCatalog
      ? this.sessionPageIndexFor(this.authoritativeCatalog, JSON.stringify(scope.roots), scope.roots).scoped.filter(
          (one) => one.sessionId === sessionId && one.agent === provider,
        )
      : [];
    return matches.length === 1 ? matches[0] : null;
  }

  public readSessionRequest(request: import('./sessionrequests').SessionRequest): unknown {
    const scopeKey = (): string | null => this.readScopeKey();
    const before = scopeKey();
    if (before === null) throw new Error('The repository scope is still loading. Retry the command.');
    const scope = this.repositoryScope.snapshot(this.folders());
    const roots = JSON.stringify(scope.roots);
    const accepted = this.authoritativeCatalogScope === roots ? this.authoritativeCatalog : null;
    const index = accepted ? this.sessionPageIndexFor(accepted, roots, scope.roots) : null;
    if (before !== scopeKey()) throw new Error('The repository scope changed. Retry the command.');
    if (request.method === 'session') {
      if (!index) throw new Error(SESSION_PAGE_ERRORS.catalog);
      const matches = index.scoped.filter((source) => source.sessionId === request.params.sessionId);
      if (matches.length !== 1) throw new Error('The session ID is unknown or ambiguous in this window.');
      if (!this.sessionReadAdmitted(matches[0]))
        throw new Error('The session membership is unavailable or ambiguous. Retry after session discovery.');
      const read = boundedSessionRead(
        this.readSource(matches[0]),
        request.params.turns!,
        scopeKey,
        request.requester,
        scope.roots,
        (facts) => this.observeGuardedRead(request, facts),
        (facts) => {
          const current = this.readFacts();
          return facts.records.every((record) => currentAgentRead(record, current(record)))
            ? this.readObservations.observe(requesterOf(request), facts)
            : null;
        },
      );
      const result = sessionQuestions(
        read,
        read.state === 'stale' ? null : (this.onSessionQuestions?.(matches[0].agent, matches[0].sessionId) ?? null),
      );
      const name = this.saved.initialNames?.[matches[0].sessionId];
      return name && matches[0].agent === name.provider
        ? {
            ...result,
            metadata: {
              name: { requested: name.requested, state: name.state, ...(name.error ? { error: name.error } : {}) },
            },
          }
        : result;
    }
    // Only the internal archive read sets sessionId. It filters before paging.
    const target = request.params.sessionId;
    let sources = !index
      ? []
      : target === undefined
        ? index.sources
        : sessionPageSources(index.scoped.filter((source) => source.sessionId === target));
    const secret = (this.sessionCursorSecret ??= crypto.randomBytes(32));
    const query = request.params.query;
    if (query !== undefined) {
      const error = listingQueryError(query);
      if (error) throw new Error(error);
    }
    const scopeDigest = sessionScopeDigest(query ? JSON.stringify([before, query]) : before);
    let cursor: SessionCursorBody | null = null;
    if (request.params.cursor !== undefined) {
      const check = readSessionCursor(request.params.cursor, secret, scopeDigest);
      if (check.status !== 'valid') throw new Error(SESSION_PAGE_ERRORS[check.status === 'scope' ? 'scope' : 'cursor']);
      cursor = check.body;
    }
    const limit = request.params.limit ?? SESSION_PAGE_LIMITS.rows;
    const edges = this.savedLinksDrawn()
      ? this.verifiedParentEdges(index?.sources.map(({ session }) => session) ?? [])
      : (this.sessionParentEdgeSet?.edges ?? new Map<string, SessionParentEdge>());
    const ids = index?.ids ?? new Set<string>();
    const visible = this.anyVisible();
    const pending = this.pendingWatch.snapshot();
    const fresh = visible && this.watching && !this.refreshController && !pending.eventCount && !pending.broadRequired;
    let counts: Map<string, NewCount> | null | undefined;
    const project = (entry: SessionPageSource) => {
      const source = entry.session;
      // The page serves a prefix of the limit sources after its first projection, so counts read only their metadata.
      if (counts === undefined) {
        const at = sources.indexOf(entry);
        counts = visible ? this.unreadCounts(sources.slice(at, at + limit).map(({ session }) => session)) : null;
      }
      const meta = this.titleEntryOf(source.file);
      const revision = this.revisionOf(source);
      const sourceCurrent = sameProgressiveRevision(revision, source);
      const current = sourceCurrent && meta !== undefined && sameSessionRevision(meta, source);
      const outcome = sourceCurrent && meta && sameSessionRevision(meta, source) ? meta.outcome : undefined;
      const held = this.cache.get(source.file);
      const key = runningKey(source.agent, source.sessionId);
      const witness = this.sessionRunWitnesses?.get(key);
      const running = sessionRunning([...(this.running ?? [])], source.agent, source.sessionId);
      const waiting = this.asks?.some((ask) => ask.session === source.sessionId) ?? false;
      let status: SessionListingRow['runStatus'] | undefined = sessionReadStatus(
        source.sessionId,
        outcome,
        running,
        waiting,
        this.runningSinceKeys?.get(key) ?? witness?.startedAt,
        witness?.exit?.at,
        {
          unchanged:
            sourceCurrent &&
            (!meta || sameSessionRevision(meta, source)) &&
            sessionExitMatches(witness, source.file, revision, held?.revision),
          mtimeMs: revision.mtimeMs,
        },
        sourceCurrent && meta && sameSessionRevision(meta, source) ? meta.backgroundCommands : undefined,
      );
      const latest = current ? meta.stats?.turns.at(-1) : undefined;
      const recorded =
        current && held && sameSessionRevision(held.revision, source) ? held.read.turns.at(-1) : undefined;
      const parentId = this.saved.readerParents?.[source.sessionId];
      const parent = parentId && ids.has(parentId) ? parentId : undefined;
      const heldEdge = edges.get(source.sessionId);
      const edge = heldEdge && ids.has(heldEdge.parent) ? heldEdge : undefined;
      const count = counts?.get(source.sessionId);
      if (
        source.agent === 'claude' &&
        status === undefined &&
        current &&
        meta.metadataWindow?.whole === true &&
        meta.starts?.whole === true &&
        meta.starts.starts.length === 0 &&
        outcome === null &&
        !running &&
        !waiting &&
        !meta.backgroundCommands?.length
      )
        status = 'none';
      const row: SessionListingRow = {
        id: source.sessionId,
        provider: source.agent,
        name: this.sessionLabel(source).fullLabel,
        setup: {
          model: recorded?.model ?? latest?.model ?? null,
          effort: recorded?.effort ?? latest?.effort ?? null,
          source: recorded || latest ? 'recorded' : 'unavailable',
        },
        labels: labelsOf(this.saved.labels, source.sessionId).map((name) => ({ name, source: 'reader' })),
        pinned: this.pinnedTop.has(source.sessionId),
        archived: this.hidden.has(source.sessionId),
        runStatus: status ?? 'unknown',
        attention: sessionAttention(
          visible,
          status,
          current && count && !(count.atLeast && count.count === 0)
            ? count.count > 0
            : status === 'none'
              ? false
              : null,
        ),
        lastActivity: current ? meta.activityMs : null,
        parent: parent
          ? { id: parent, relation: 'reader' }
          : edge
            ? { id: edge.parent, relation: edge.relation }
            : null,
        agentRun: current ? this.agentRunFor(source, edges) : source.childTranscript === true ? true : null,
        facts: current ? 'current' : meta ? 'stale' : 'unparsed',
      };
      return { row, current: sourceCurrent };
    };
    let unavailableMetadata = false;
    if (query) {
      const context = this.sessionQueryContext();
      const error = sessionQueryResolutionError(query, context);
      if (error) throw new Error(error);
      const terms = resolveSessionQuery(query, context).terms;
      const agentRunTerms = terms.filter((term) => term.field === 'status' && term.needle === 'agentrun');
      const identityTerms = terms.filter((term) => term.field !== 'status' || term.needle !== 'agentrun');
      sources = sources.filter((entry) => {
        const source = entry.session;
        const metadata = {
          sessionId: source.sessionId,
          agent: source.agent,
          title: this.sessionLabel(source).fullLabel,
          labels: labelsOf(this.saved.labels, source.sessionId),
          archived: this.hidden.has(source.sessionId),
          agentRun: null as boolean | null,
        };
        if (!identityTerms.every((term) => listingTermHolds(term, metadata))) return false;
        if (!agentRunTerms.length) return true;
        const meta = this.titleEntryOf(source.file);
        const current =
          meta !== undefined &&
          sameSessionRevision(meta, source) &&
          sameProgressiveRevision(this.revisionOf(source), source);
        metadata.agentRun = current ? this.agentRunFor(source, edges) : source.childTranscript === true ? true : null;
        if (metadata.agentRun === null) unavailableMetadata = true;
        return agentRunTerms.every((term) => listingTermHolds(term, metadata));
      });
    }
    return sessionListingPage({
      sources,
      cursor,
      limit,
      replyBytes: request.replyBytes,
      catalog:
        !accepted || !index
          ? 'unavailable'
          : unavailableMetadata
            ? 'incomplete'
            : this.membershipCoverage?.status === 'complete' &&
                !this.dispatchDiscoveryPending &&
                index.scoped.length === accepted.length &&
                this.sessionReadProofFor(index) === index.discovery
              ? 'complete'
              : 'incomplete',
      fresh,
      scope: scopeDigest,
      secret,
      requester: request.requester,
      project,
    });
  }

  // Keyed by catalog array identity and scope roots. A refresh publishes a new catalog array. When each row of the new array
  // keeps the file, session ID, agent, working directory, device, and inode of a held row, the index keeps its membership
  // digest, its scope IDs, and its sorted sources, and points each source at the new row. Size, time, and order can differ.
  private sessionPageIndexFor(accepted: SessionFile[], roots: string, scopeRoots: string[]) {
    const held = this.sessionPageIndex;
    if (held?.catalog === accepted && held.roots === roots) return held;
    const started = performance.now();
    if (this.sessionScopeMembers?.roots !== roots)
      this.sessionScopeMembers = { roots, inScope: folderMatcher(scopeRoots), members: new Map() };
    const { inScope, members } = this.sessionScopeMembers;
    const scoped = accepted.filter((source) => {
      if (!source.cwd) return true;
      let member = members.get(source.cwd);
      if (member === undefined) members.set(source.cwd, (member = inScope(source.cwd)));
      return member;
    });
    let rows: Map<string, SessionFile> | undefined = new Map();
    let same = held?.roots === roots && held.rows !== undefined && held.rows.size === accepted.length;
    for (const source of accepted) {
      const prior = same ? held!.rows!.get(source.file) : undefined;
      same &&=
        prior !== undefined &&
        !rows.has(source.file) &&
        prior.sessionId === source.sessionId &&
        prior.agent === source.agent &&
        prior.cwd === source.cwd &&
        prior.dev === source.dev &&
        prior.ino === source.ino;
      rows.set(source.file, source);
    }
    if (rows.size !== accepted.length) rows = undefined;
    this.sessionPageIndex =
      same && held
        ? {
            catalog: accepted,
            rows,
            roots,
            scoped,
            ids: held.ids,
            identities: scoped.map(({ sessionId, agent }) => ({ sessionId, agent })),
            sources: held.sources.map((entry) => ({ ...entry, session: rows!.get(entry.session.file)! })),
            discovery: held.discovery,
          }
        : {
            catalog: accepted,
            rows,
            roots,
            scoped,
            ids: new Set(scoped.map((source) => source.sessionId)),
            identities: scoped.map(({ sessionId, agent }) => ({ sessionId, agent })),
            sources: sessionPageSources(scoped),
            discovery: sessionCatalogMembership(roots, accepted),
          };
    this.health?.observe('sessionIndex', performance.now() - started);
    return this.sessionPageIndex;
  }

  // Post the query context to each ready panel whose last received context differs. The panel applies the last context it
  // received to later session list and render messages, so those messages leave it out.
  private publishSessionQueryContext(): void {
    if (!this.hosts?.length) return;
    const context = this.sessionQueryContext();
    const sent = (this.queryContextSent ??= new WeakMap());
    for (const host of this.hosts) {
      if (!this.readyHosts?.has(host)) continue;
      const held = sent.get(host);
      if (held && sameSessionQueryContext(held, context)) continue;
      sent.set(host, context);
      const forget = () => {
        if (sent.get(host) === context) sent.delete(host);
      };
      void Promise.resolve(this.sendToHost(host, { type: 'queryContext', queryContext: context })).then((accepted) => {
        if (!accepted) forget();
      }, forget);
    }
  }

  // The query context each panel last accepted. A loaded page holds none.
  private queryContextSent?: WeakMap<PanelHost, SessionQueryContext>;

  private resolvedQueryContext?: { catalog: SessionFile[] | null; context: SessionQueryContext };

  private sessionQueryDiscoveryPending = false;

  private sessionQueryRevisionHeld?: { discovery?: string; catalog?: string; kept: string; revision: string };

  // Digests the memberships only when one of them changed since the last context.
  private sessionQueryRevisionFor(discovery: string | undefined, catalog: string | undefined, kept: string): string {
    const held = this.sessionQueryRevisionHeld;
    if (held && held.discovery === discovery && held.catalog === catalog && held.kept === kept) return held.revision;
    const revision = sessionQueryRevision(discovery, catalog, kept);
    this.sessionQueryRevisionHeld = { discovery, catalog, kept, revision };
    return revision;
  }

  // The unarchived sessions that carry a pin or a label, in order. `panelAgentRun` turns the panel's `is:agentrun` off for them.
  // A pin or label change that alters the set changes the query context, and the panel then refreshes an open content search.
  private sessionsKeptByReader(): string {
    const kept = new Set<string>();
    const archived = this.hidden ?? new Set<string>();
    for (const session of this.pinnedTop ?? []) if (!archived.has(session)) kept.add(session);
    for (const [session, names] of Object.entries(this.saved?.labels ?? {}))
      if (names.length > 0 && !archived.has(session)) kept.add(session);
    return JSON.stringify([...kept].sort());
  }

  private sessionQueryContext(): SessionQueryContext {
    const scope = this.repositoryScope?.snapshot(this.folders());
    const roots = JSON.stringify(scope?.roots ?? []);
    const accepted = scope?.ready && this.authoritativeCatalogScope === roots ? this.authoritativeCatalog : null;
    const index = accepted ? this.sessionPageIndexFor(accepted, roots, scope?.roots ?? []) : null;
    const proof = index ? this.sessionReadProofFor(index) : this.sessionReadDiscoveryRevision;
    const coverage = !index
      ? 'unavailable'
      : this.membershipCoverage?.status === 'complete' &&
          !this.sessionQueryDiscoveryPending &&
          !this.dispatchDiscoveryPending &&
          index.scoped.length === accepted!.length &&
          proof === index.discovery
        ? 'complete'
        : 'incomplete';
    const revision = this.sessionQueryRevisionFor(proof, index?.discovery, this.sessionsKeptByReader());
    const held = this.resolvedQueryContext;
    if (
      held?.catalog === accepted &&
      held.context.scope === roots &&
      held.context.coverage === coverage &&
      held.context.revision === revision
    )
      return held.context;
    const nextIdentities = index?.identities ?? [];
    const identities =
      held?.context.scope === roots &&
      held.context.identities.length === nextIdentities.length &&
      nextIdentities.every(
        (identity, position) =>
          identity.sessionId === held.context.identities[position].sessionId &&
          identity.agent === held.context.identities[position].agent,
      )
        ? held.context.identities
        : nextIdentities;
    const context: SessionQueryContext = { identities, coverage, scope: roots, revision };
    this.resolvedQueryContext = { catalog: accepted, context };
    return context;
  }

  public setWindowStateHandler(handler: (state: WindowState) => void): void {
    this.windowStateHandler = handler;
    const scope = this.repositoryScope.snapshot(this.folders());
    this.repositoryScopeReady = scope.ready;
    this.repositoryScopeRoots = scope.ready ? scope.roots : [];
    this.publishWindowState();
  }

  private publishWindowState(): void {
    const handler = this.windowStateHandler;
    if (!handler || this.disposed) return;
    this.hostStep('windowState:publish', () =>
      handler({
        folders: this.folders(),
        scopeReady: this.repositoryScopeReady,
        panelReady: this.readyHosts.size > 0,
        panelVisible: this.anyVisible(),
      }),
    );
  }

  // Earlier cache files that the current derived cache file imports when it is absent.
  private get derivedCacheImports(): DerivedCacheSources {
    return { previous: this.previousDerivedCacheFile, legacy: this.legacyDerivedCacheFile };
  }

  constructor(
    private storeRootDir: string,
    private extensionUri: vscode.Uri,
    private memento?: vscode.Memento,
    private projectSpendStorageDir?: string,
    private derivedCacheFile?: string,
    private codexOpeningsFile?: string,
    private attachmentStorageDir?: string,
    performanceOutput?: vscode.OutputChannel,
    private readonly diagnostics: DiagnosticsLog = silentDiagnosticsLog(),
    private readonly workspaceCache?: WorkspaceCachePartition,
    activationAt = performance.now(),
    startupDirectory?: string,
    private readonly health?: HostHealth,
    private readonly legacyDerivedCacheFile?: string,
    private readonly previousDerivedCacheFile?: string,
    // The used heap of the host thread at `activationAt`, in bytes. Without it the startup block has no activation heap.
    activationHeapBytes?: number,
  ) {
    // The counters start their loop delay histogram before this body runs, and the body starts their loop delay timer as
    // its last step. A constructor that throws disposes them, because no owner registers a provider that failed to
    // construct.
    try {
      // The constructor's atomic writes follow, so each leftover scan of an atomic write on the host thread is a step.
      this.untimeTemporaryLists = timeTemporaryLists((name, run) => this.hostStep(name, run));
      this.editorIconPaths = {
        light: vscode.Uri.joinPath(this.extensionUri, 'icons', 'agent-light.svg'),
        dark: vscode.Uri.joinPath(this.extensionUri, 'icons', 'agent-dark.svg'),
      };
      this.performanceOutput = performanceOutput ?? null;
      this.responseRates = savedResponseRates(this.memento?.get(STORED_STATE_KEYS.responseRates));
      this.repositoryScope = this.createRepositoryScope(this.scopeGitRunner());
      // A transcript append can record a final response that a turn Claude started by itself waits for.
      this.watchScheduler = new BoundedTrailingScheduler(TRANSCRIPT_WAKE_MS, TRANSCRIPT_WAKE_MAX_MS, (event) => {
        this.runPendingWatch(event);
        this.settleRecordedReplies();
      });
      this.projectSpendSaveScheduler = this.newProjectSpendSaveScheduler();
      this.compressedLoadPending = !!this.derivedCacheFile;
      const cached = this.derivedCacheFile ? loadDerivedCache(this.derivedCacheFile, this.derivedCacheImports) : null;
      if (cached) {
        this.adoptionsUnsettled = new Map(
          [...(cached.unsettledAdoptions ?? [])].map(([plain, twin]) => [plain, { twin, row: null, running: false }]),
        );
        this.titles = cached.titles;
        // Cached negative answers require current classifier evidence after restart.
        for (const [file, entry] of this.titles) {
          if (entry.agentRun === false) this.titles.set(file, { ...entry, agentRun: null, foldedLabel: undefined });
        }
        this.claudeChildReferenceEntries = cached.claudeChildReferences;
        this.discoveryCheckpoint = cached.discovery;
        this.relationshipRejections = [...(cached.relationshipRejections?.keys() ?? [])];
        for (const [reason, count] of Object.entries(cached.reuse?.relationshipRejected ?? {}))
          this.performanceCounters?.recordWork?.(`relationshipLoadRejected:${reason}`, count);
        this.savedLinks = cached.links;
        this.savedLinksMalformed = cached.linksMalformed === true;
        this.savedPromptScans = cached.promptScans ?? new Map();
        for (const [file, opening] of cached.claudeOpenings?.parents ?? [])
          this.cwds.set(file, { ...opening, saved: true });
        this.savedChildOpenings = cached.claudeOpenings?.children ?? null;
        this.carriedNames = cached.carriedNames;
        this.commitRepositories.load(cached.commitRepositories ?? []);
        this.derivedMigrationPending = cached.migrationPending === true;
        this.derivedMigrationNeedsOpenings = this.derivedMigrationPending && cached.codexMetas.size > 0;
        if (this.derivedMigrationPending) this.derivedCacheCheckpointState.markChanged(true);
      }
      if (this.derivedCacheFile) {
        const loaded = loadSavedSpendSources(this.spendSourcesFile(this.derivedCacheFile));
        this.savedSpendSources = loaded.sources;
        this.savedSpendSourcesRefused = loaded.refused;
      }
      this.startupCache = {
        file: this.derivedCacheFile ?? null,
        generation: METADATA_GENERATIONS,
        relationshipGeneration: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
        reuse: cached?.reuse ?? { reason: 'unconfigured' },
        loadedTitles: cached?.titles.size ?? 0,
        loadedRelationships: cached?.claudeChildReferences.size ?? 0,
        migration: this.derivedMigrationPending ? 'unsaved' : 'unneeded',
      };
      if (startupDirectory)
        this.startupHistory = new StartupHistory(
          startupDirectory,
          () => ({
            workspaceRoots: this.repositoryScopeRoots,
            selectedSession: this.showing,
            cache: this.startupCache,
            artifact: this.startupArtifact,
            counters: this.performanceCounters.snapshot(),
            worker: this.progressiveWorker.snapshot(),
            workerTransport: {
              ...this.progressiveWorker.transport,
              byteScope: this.diagnostics.enabled() ? 'JSON content proxy, not native transport bytes' : 'not measured',
            },
            knownSources: this.claudeParents?.length ?? 0,
            representedSourceBytes: this.claudeParents?.reduce((sum, row) => sum + row.size, 0) ?? 0,
          }),
          undefined,
          activationAt,
          // The counters read the heap at each first stage, except activation, which happened before this provider.
          (stage, at) =>
            this.performanceCounters.adoptStartupStage(
              stage,
              at,
              stage === 'activation' ? (activationHeapBytes ?? null) : undefined,
            ),
        );
      if (startupDirectory && this.extensionUri.fsPath)
        void readStartupArtifact(path.join(this.extensionUri.fsPath, 'dist')).then((identity) => {
          this.startupArtifact = identity;
        });
      if (this.codexOpeningsFile) {
        const openings = codexOpeningsAtStartup(this.codexOpeningsFile, cached?.codexMetas);
        this.codexMetas.load(openings.rows);
        this.savedCodexOpeningFiles = [...this.codexMetas.keys()];
        this.codexOpenings = new CodexOpeningsWriter(
          this.codexOpeningsFile,
          this.codexMetas,
          openings.seeded,
          () => {
            if (this.derivedMigrationPending) this.checkpointDerivedCache();
          },
          {
            save: (request) => this.saveCodexOpenings(request),
            hostStep: (name, run) => timedHostStep(this.performanceCounters, name, run),
            // A failed save keeps the checkpoint owed, so the next checkpoint saves the rows again.
            onUnsaved: () => this.derivedCacheCheckpointState.markChanged(),
            thread: () => this.progressiveWorker.currentThreadId,
          },
        );
        // Save seeded opening records even when the first walk finds no new entries.
        if (openings.seeded) {
          this.derivedCacheCheckpointState.markChanged(true);
        }
      }
      const stored =
        process.env[MEASUREMENT_ENVIRONMENT.blockAgents] === '1' && process.env[MEASUREMENT_ENVIRONMENT.state]
          ? JSON.parse(fs.readFileSync(process.env[MEASUREMENT_ENVIRONMENT.state]!, 'utf8'))
          : this.memento?.get(STATE_KEY);
      // Remove abandoned provisional-session labels before normalization.
      // Normalization also runs during writes, when active drafts must retain their labels.
      this.saved = normalizePanelState(withSweptDraftLabels(stored));
      restoreInitialSessionNames(this.saved.initialNames ?? {});
      // Initialize the unread floor only when the workspace has no saved state. Existing work then starts as read.
      // Save the floor immediately so reopening the window does not mark intervening turns as read.
      if (stored === undefined) {
        this.saved.since = Date.now();
        void this.persistHostState().catch(() => {});
      }
      this.readOwner();
      // Restore rail visibility before the first payload. The panel also posts its saved state on load.
      this.hidden = new Set(this.saved.hidden);
      this.pinnedTop = new Set(this.saved.pinnedTop);
      // Restore the selected session before a ready host requests its first window.
      this.showing = this.saved.showing || null;
      // Copy restored drafts so typing does not mutate saved state before rememberDrafts runs.
      this.drafts = { ...this.saved.drafts };
      // Restore submitted prompts that the transcript has not recorded yet.
      this.sentPrompts = restoredSentPrompts(this.saved);
      this.storedSentPrompts = JSON.stringify(this.saved.sentPrompts ?? {});
      // Restore sessions started here before metadata classifies their agent runs.
      this.startedHere = new Set(this.saved.started);
      this.assets = normalizePromptAssetBook(this.saved.assets);
      this.queues = normalizeQueuedSubmissions(this.saved.queues);
      this.draftCommentIds = normalizeDraftCommentIds(this.saved.draftCommentIds);
      this.pendingQueueDrains = new Set(Object.keys(this.queues));
      this.wireEditorListeners();
      if (this.derivedMigrationPending) this.checkpointDerivedCache();
      this.startupHistory?.stage('providerConstructed');
      this.performanceCounters.startLoopDelayTimer();
    } catch (error) {
      this.untimeTemporaryLists?.();
      this.performanceCounters.dispose();
      throw error;
    }
  }

  // The snapshot sweep of activation returned. Its end and its duration reach the startup history and the counters. The
  // counters take the duration first, so the startup record that the end writes carries it.
  noteSweep(durationMs: number, at = performance.now()): void {
    this.performanceCounters.recordSweep(durationMs);
    this.startupHistory?.stage('sweepEnded', at);
  }

  dispose(): void {
    this.fileAction?.abort();
    this.owedWalk = null;
    this.recordedReplies?.clear();
    this.heldRailPayloads?.clear();
    this.heldSessionRows?.clear();
    this.heldHostRows = undefined;
    this.selectionSources = undefined;
    this.selectionBasis = undefined;
    this.changedSessionFiles = undefined;
    this.changedSessionIds = undefined;
    this.railOrderGroups = undefined;
    this.sessionRowIndex = undefined;
    this.railClock = undefined;
    this.sessionParentCatalog = undefined;
    this.childSources = undefined;
    this.rowSenders = undefined;
    if (this.disposed) return;
    if (this.coldPassPaintWait) clearTimeout(this.coldPassPaintWait);
    this.coldPassPaintWait = null;
    this.readerPages = undefined;
    this.filterRequests?.dispose();
    for (const waiter of this.filterReady ?? [])
      waiter.reject(new Error('The panel closed before the filter was applied.'));
    for (const [request, pending] of this.filterApplications ?? []) {
      pending.operation.cancel();
      if (!pending.saving) {
        this.filterApplications!.delete(request);
        pending.reject(new Error('The panel closed before the filter was confirmed.'));
      }
    }
    const shutdown = this.health?.begin('shutdown');
    this.sessionRunWitnesses?.clear();
    const finish = () => {
      this.cacheShutdownFlushing = true;
      try {
        this.disposeOwned();
      } finally {
        this.cacheShutdownFlushing = false;
      }
    };
    // A migration that waits for its opening seed publishes after the shutdown save of the opening records, so the cache
    // partition closes after that save.
    const seedPending = this.derivedMigrationNeedsOpenings && this.codexOpenings?.seedPersisted === false;
    // A ledger save whose rename has started holds the final ledger writes until that rename settles or the bound of the
    // final ledger write passes, so the cache partition closes after that too. A bound that `closed` armed can pass
    // before a rename starts. A rename that is pending here then gets a bound of its own from the shutdown.
    const queue = this.spendLedgerSaves;
    const ledgerHeld = queue?.submitted === true && queue.runningTarget !== this.shutdownLedgerDropped;
    if (ledgerHeld && this.shutdownLedgerState?.over) this.shutdownLedgerState = undefined;
    const ledger = this.shutdownLedger();
    const cache = this.workspaceCache;
    let holds = (seedPending ? 1 : 0) + (ledgerHeld ? 1 : 0);
    // The partition closes once, when the last of the two waits ends.
    const release = () => {
      if (--holds > 0) return;
      const flush = () => {
        this.writeShutdownLedger();
        if (seedPending) this.publishShutdownMigration();
      };
      if (cache) cache.close(flush);
      else flush();
    };
    if (seedPending) this.afterShutdownSave = release;
    if (ledgerHeld) {
      this.shutdownLedgerWaits = true;
      this.afterShutdownLedger = release;
      ledger.arm();
      const end = () => ledger.end();
      void queue?.runningEnded().then(end, end);
    }
    // When only the opening seed holds the partition, the final ledger writes run in `finish`. Ordinary writes stop
    // before them, and the final writes still pass until the partition closes.
    if (cache && holds && !ledgerHeld) cache.seal();
    if (cache && !holds) cache.close(finish);
    else finish();
    if (shutdown) this.health?.settle(shutdown);
    this.health?.dispose();
  }

  private cacheShutdownFlushing = false;

  // The shutdown save of the opening records. `over` turns true when it ends or when its bound passes.
  private shutdownSaveState?: { promise: Promise<void>; over: boolean; arm(): void; end(): void };
  // Runs once when the shutdown save ends or its bound passes, before `closed` settles.
  private afterShutdownSave?: () => void;

  private shutdownSave(): NonNullable<typeof this.shutdownSaveState> {
    if (this.shutdownSaveState) return this.shutdownSaveState;
    let resolve!: () => void;
    let bound: ReturnType<typeof setTimeout> | null = null;
    const state = {
      promise: new Promise<void>((done) => (resolve = done)),
      over: false,
      arm: () => {
        if (bound || state.over) return;
        bound = setTimeout(state.end, CODEX_OPENINGS_SHUTDOWN_MS);
      },
      end: () => {
        if (state.over) return;
        state.over = true;
        if (bound) clearTimeout(bound);
        // The provider stops waiting and stops the worker, which cancels the other requests. A save that still runs at the
        // bound keeps its thread until it answers or until CODEX_OPENINGS_LOCK_STALE_MS passes, and then the thread ends.
        // The next start reads again the rows that no save wrote.
        this.progressiveWorker.stop();
        const after = this.afterShutdownSave;
        this.afterShutdownSave = undefined;
        try {
          after?.();
        } finally {
          resolve();
        }
      },
    };
    return (this.shutdownSaveState = state);
  }

  // The final ledger write of the shutdown. `over` turns true when it ends or when its bound passes.
  private shutdownLedgerState?: { promise: Promise<void>; over: boolean; arm(): void; end(bound?: boolean): void };
  // Runs once when the final ledger write ends or its bound passes, before `closed` settles.
  private afterShutdownLedger?: () => void;

  private shutdownLedger(): NonNullable<typeof this.shutdownLedgerState> {
    if (this.shutdownLedgerState) return this.shutdownLedgerState;
    let resolve!: () => void;
    let bound: ReturnType<typeof setTimeout> | null = null;
    const state = {
      promise: new Promise<void>((done) => (resolve = done)),
      over: false,
      arm: () => {
        if (bound || state.over) return;
        bound = setTimeout(() => state.end(true), SPEND_LEDGER_SHUTDOWN_MS);
      },
      end: (passed = false) => {
        if (state.over) return;
        state.over = true;
        if (bound) clearTimeout(bound);
        // A write after the bound can land before the pending rename and lose to its older bytes, so the shutdown writes
        // nothing more to that ledger. The next start indexes the difference again from the transcripts.
        const queue = this.spendLedgerSaves;
        if (passed && queue?.submitted) {
          this.shutdownLedgerDropped = queue.runningTarget;
          this.diagnostics.warn('projectSpendShutdownSaveDropped', { boundMs: SPEND_LEDGER_SHUTDOWN_MS });
        }
        const after = this.afterShutdownLedger;
        this.afterShutdownLedger = undefined;
        try {
          after?.();
        } finally {
          resolve();
        }
      },
    };
    return (this.shutdownLedgerState = state);
  }

  // Settles when three waits end. The first is the shutdown save of the opening records, which ends at the latest
  // CODEX_OPENINGS_SHUTDOWN_MS after the shutdown or after this call. The second is the final ledger write, which ends at
  // the latest SPEND_LEDGER_SHUTDOWN_MS after the shutdown or after this call. The third is the publication of the clean
  // health snapshot, which ends at the latest HOST_HEALTH_CLOSE_MS after this call.
  closed(): Promise<void> {
    const shutdown = this.shutdownSave();
    shutdown.arm();
    const ledger = this.shutdownLedger();
    ledger.arm();
    return Promise.all([shutdown.promise, ledger.promise, this.health?.closed()]).then(() => undefined);
  }

  // Runs each opening save in the worker. A save that ends while no panel is visible stops the worker when no other request
  // waits for it. Past the shutdown bound a save gets no answer.
  private async saveCodexOpenings(request: CodexOpeningsSaveRequest): Promise<CodexOpeningsSaveStatus | null> {
    if (this.shutdownSaveState?.over) return null;
    try {
      return await this.progressiveWorker.saveCodexOpenings(request);
    } finally {
      if (!this.disposed && !this.anyVisible() && this.progressiveWorker.idle) this.progressiveWorker.stop();
    }
  }

  // Publishes a migration whose opening seed the shutdown save made durable.
  private publishShutdownMigration(): void {
    if (!this.derivedMigrationPending || this.codexOpenings?.seedPersisted !== true) return;
    this.cacheShutdownFlushing = true;
    try {
      this.writeDerivedCache();
    } finally {
      this.cacheShutdownFlushing = false;
    }
  }

  private disposeOwned(): void {
    this.startupHistory?.dispose();
    this.disposed = true;
    for (const operation of this.initialNameOperations?.values() ?? []) operation.cancel();
    this.initialNameOperations?.clear();
    this.windowStateHandler = null;
    for (const controller of this.attachmentHandoffs) controller.abort();
    this.attachmentHandoffs.clear();
    this.onPanelsClosed?.();
    this.abandonCatalogRefresh();
    this.selectionWork?.controller.abort();
    this.selectionWork = null;
    this.metadataRecoverySession = null;
    for (const work of this.selectionWorks?.values() ?? []) work.controller.abort();
    this.selectionWorks?.clear();
    this.responseSnapshots?.clear();
    this.pendingResponsePosts?.clear();
    for (const turnId of this.pendingResponseOwners?.keys() ?? []) this.forgetPendingResponses(turnId);
    this.metadataRecoveryQueue = [];
    this.progressiveWorker.stop();
    this.performanceCounters.dispose();
    this.readyHosts.clear();
    this.panelVisibility?.clear();
    this.initialCatalogRefreshPending = false;
    this.stopPolling();
    this.repositoryScope.dispose();
    // Abort the page read before its result updates a disposed provider.
    this.historyRequest?.controller.abort();
    this.historyRequest = null;
    this.history.clear();
    if (this.replyPost) {
      clearTimeout(this.replyPost);
      this.replyPost = null;
    }
    if (this.activityPost) {
      clearTimeout(this.activityPost);
      this.activityPost = null;
    }
    this.activitySessions.clear();
    if (this.projectSpendTick) {
      clearTimeout(this.projectSpendTick);
      this.projectSpendTick = null;
    }
    if (this.projectSpendMidnight) {
      clearTimeout(this.projectSpendMidnight);
      this.projectSpendMidnight = null;
    }
    if (this.compressedRowsTimer) {
      clearTimeout(this.compressedRowsTimer);
      this.compressedRowsTimer = null;
    }
    if (this.compressedFollowTimer) {
      clearTimeout(this.compressedFollowTimer);
      this.compressedFollowTimer = null;
    }
    this.cancelProjectSpendHydration();
    this.cancelProjectSpendOffers();
    this.cancelProjectSpendRebuild();
    // The shutdown stops each queued ledger save that has not started its rename. A stopped save of this workspace stays
    // owed, so the current lists cover it. A stopped save of another workspace writes from its snapshot, before them.
    const stopped = this.spendLedgerSaves?.drain() ?? [];
    if (stopped.some((entry) => entry.epoch === this.projectSpendEpoch)) this.projectSpendSaveOwed = true;
    this.shutdownLedgerEntries = stopped.filter((entry) => entry.epoch !== this.projectSpendEpoch);
    this.flushProjectSpendSave();
    this.cancelProjectSpendSaveRetry();
    // Without a pending rename the final ledger writes run here, inside the partition close.
    if (!this.shutdownLedgerWaits) {
      this.writeShutdownLedger();
      this.shutdownLedger().end();
    }
    // Save pending draft text when disposal cancels its timer.
    if (this.draftSave) {
      clearTimeout(this.draftSave);
      this.draftSave = null;
      void this.writeDrafts();
    }
    if (this.derivedCacheCheckpointTick) {
      clearTimeout(this.derivedCacheCheckpointTick);
      this.derivedCacheCheckpointTick = null;
    }
    if (this.recordedReplyRetry) {
      clearTimeout(this.recordedReplyRetry);
      this.recordedReplyRetry = null;
    }
    this.commitRepositories.dispose();
    if (this.derivedCacheCheckpointState.dirty && this.writeDerivedCache()) {
      this.derivedCacheCheckpointState.markSaved(Date.now());
    }
    // The opening records end their running save and save their newest rows. The provider stops the worker after that or
    // at the shutdown bound, as `end` describes. With no save to run the shutdown ends here.
    const shutdown = this.shutdownSave();
    if (this.codexOpenings?.saving) {
      shutdown.arm();
      void this.codexOpenings.close().finally(shutdown.end);
    } else {
      this.codexOpenings?.dispose();
      shutdown.end();
    }
    this.untimeTemporaryLists?.();
    this.performanceOutput?.dispose();
    this.performanceOutput = null;
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }

  // Poll while the panel is visible to detect transcript changes without a watcher event.
  private startPolling(): void {
    this.watching = true;
    this.spendIntegrity?.start();
    if (this.projectSpendQueue?.length && !this.projectSpendTick) this.scheduleNextProjectSpendFile();
    if (this.poll) {
      return;
    }
    this.poll = setInterval(() => void this.pollCatalog(), POLL_INTERVAL_MILLISECONDS);
  }

  // A poll walks the catalog only when no walk runs, and a directory the last walk enumerated moved or the backstop is due.
  // A moved `subagents` directory revalidates the session that owns it, and that refresh sends child discovery. A poll that
  // finds the quiet basis standing runs no refresh. A poll whose gate decides `reuse` requests nothing while a catalog
  // refresh holds the slot. A discovery continuation and a holder overdue outside a walk still give way to that poll. Any
  // other poll refreshes from the held catalog, which revalidates the selected session and redraws.
  private async pollCatalog(): Promise<void> {
    // Each synchronous half of the poll, before and after its directory stats, is a host step.
    const poll = this.hostStep('pollCatalog:before', () => {
      if (this.settleCompressedSpend()) this.postRail(true, 'compressedSpend', undefined, false);
      if (this.pollInFlight) {
        // Stats that never answer, such as on a lost network share, still leave the backstop walk.
        const since = (time: number | null | undefined) => Date.now() - (time ?? 0) >= POLL_BACKSTOP_WALK_MS;
        // The owed walk follows its own clocks, so a stat that has not answered yet does not delay it.
        if (!this.catalogWalkRunning && !this.codexPriming) {
          if (since(this.pollInFlight) && since(this.catalogWalk?.startedAt) && since(this.catalogWalkPendingAt))
            this.refreshFrom('poll:backstop');
          else if (this.owedWalkDue()) {
            this.performanceCounters.recordWork('poll:owedWalk');
            this.refreshFrom('poll:backstop');
          }
        }
        return null;
      }
      const started = (this.pollInFlight = Date.now());
      try {
        const gate = (this.pollGate ??= new PollDirectoryGate(async (directory) => {
          const stat = await fs.promises.stat(directory, { bigint: true });
          return { mtimeMs: Number(stat.mtimeNs / 1_000_000n), print: `${stat.mtimeNs}:${stat.ino}` };
        }));
        const decision = gate.decide(
          this.pollDirectories(),
          () => this.catalogWalk && { ...this.catalogWalk, pendingSince: this.catalogWalkPendingAt },
          () => Date.now(),
        );
        return { started, gate, decision };
      } catch (error) {
        if (this.pollInFlight === started) this.pollInFlight = null;
        throw error;
      }
    });
    if (!poll) return;
    const { started, gate } = poll;
    try {
      const decision = await poll.decision;
      this.hostStep('pollCatalog:after', () => {
        this.performanceCounters.recordWork('pollDirectoryStats', gate.stats);
        if (!this.watching) return;
        // A walk or the cold pass lists every directory again, so a poll during either asks for no walk.
        if (decision.kind === 'walk' && !this.catalogWalkRunning && !this.codexPriming) {
          this.refreshFrom(`poll:${decision.cause}`);
          return;
        }
        // Watcher batches of rollouts of other folders left a walk owed. A walk decision above can serve it first. Otherwise
        // the poll makes the additional request for it here, as the backstop walk, and counts `poll:owedWalk`.
        if (this.owedWalkDue() && !this.catalogWalkRunning && !this.codexPriming) {
          this.performanceCounters.recordWork('poll:owedWalk');
          this.refreshFrom('poll:backstop');
          return;
        }
        // A child directory of a session the catalog does not list holds no child that discovery reads.
        const owners = sessionDirectoryOwners(this.catalog?.sessions ?? [], normalizeFsPath);
        const files =
          decision.kind === 'children'
            ? decision.directories.flatMap((directory) => owners(path.join(directory, 'agent.jsonl')) ?? [])
            : [];
        if (files.length) this.refreshFrom('poll:children', false, false, files);
        else if (
          decision.kind === 'reuse' &&
          this.refreshController &&
          this.refreshController !== this.discoveryContinuation &&
          !this.refreshOverdue
        ) {
          // A request queued behind the holder would keep it from recording its quiet basis, and would run one more
          // refresh when it ends. The next poll that finds the slot idle checks that basis or refreshes. A holder overdue
          // outside a walk still gives way to the poll, and a discovery continuation yields to it.
          this.performanceCounters.recordWork('poll:refreshRunning');
        } else if (!this.quietPoll()) this.refreshFrom('poll', false, true);
      });
    } finally {
      if (this.pollInFlight === started) this.pollInFlight = null;
    }
  }

  // True when the oldest owed batch waited `POLL_BACKSTOP_WALK_MS`, a target for the poll and not a deadline. The last
  // refresh walk that could serve it must also have started that long before. A running refresh whose walk started after
  // the last owed batch can serve it when it ends. A waiting walk request suppresses a duplicate request.
  private owedWalkDue(): boolean {
    const owed = this.owedWalk;
    const now = performance.now();
    if (!owed || now - owed.since < POLL_BACKSTOP_WALK_MS) return false;
    if (owed.attempted !== null && now - owed.attempted < POLL_BACKSTOP_WALK_MS) return false;
    if (owed.serving?.through === owed.batches && owed.serving.controller === this.refreshController) return false;
    const pending = this.pendingRefresh;
    return !(pending && !pending.reuseCatalog && !pending.changedPaths?.length);
  }

  // A batch that left its walk to the poll. A batch after the start of a serving walk also notes its own time.
  private noteOwedWalk(): void {
    const now = performance.now();
    const owed = this.owedWalk;
    if (!owed) {
      this.owedWalk = { since: now, batches: 1, attempted: null, serving: null };
      return;
    }
    owed.batches++;
    if (owed.serving && owed.serving.next === null) owed.serving.next = now;
  }

  // A refresh serves the owed batches that came before the start of its own walk of the rollout tree when four conditions
  // hold. Both enumerations of its last walk were complete as that walk ended. The refresh ran its discovery checks and ended
  // unchanged, or each visible, ready panel accepted its render. It still holds the slot, its generation and an unaborted
  // signal. The refresh calls this once, after its work and before it requests a follow-up of its own. A later batch stays
  // owed from its own time.
  private serveOwedWalk(serving: OwedWalkServe, generation: number): void {
    const owed = this.owedWalk;
    if (owed?.serving !== serving || !serving.complete || serving.undelivered > 0) return;
    const { controller } = serving;
    if (this.refreshController !== controller || generation !== this.refreshGeneration || controller.signal.aborted)
      return;
    this.owedWalk =
      owed.batches > serving.through
        ? { since: serving.next ?? performance.now(), batches: owed.batches, attempted: owed.attempted, serving: null }
        : null;
  }

  // The directories the last walk read. Claude project directories, rollout date directories and both roots list
  // sessions. A `subagents` directory holds one session's child transcripts.
  private pollDirectories(): PollDirectories | null {
    const enumerations = this.sourceEnumerations;
    if (!enumerations) return null;
    const listing: string[] = [];
    const children: string[] = [];
    for (const enumeration of [enumerations.claude, enumerations.codex]) {
      if (enumeration.root) listing.push(enumeration.root);
      for (const directory of enumeration.directories ?? []) {
        (path.basename(directory) === 'subagents' ? children : listing).push(directory);
      }
    }
    return { listing: [...new Set(listing)], children: [...new Set(children)] };
  }

  // Clear held rollout stats when polling stops. The next read must obtain fresh file revisions.
  private stopPolling(): void {
    this.spendIntegrity?.pause();
    if (this.projectSpendTick) clearTimeout(this.projectSpendTick);
    this.projectSpendTick = null;
    if (this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
    this.watching = false;
    this.codexStats.clear();
    this.watchDirectories([]);
    this.watchScheduler.cancel();
    this.pendingWatch.clear();
    this.pollGate?.clear();
    this.pollInFlight = null;
  }

  // Watch the listed transcript directories and close watchers outside that list.
  // Polling also detects writes without watcher events, including network and synchronized files.
  // Idle Codex rollouts retain cached stats until CODEX_STAT_REVALIDATE_MS.
  // Clear held rollout stats when closing a watcher because it will report no further writes.
  // Returns the number of directories whose watcher failed to open.
  private watchDirectories(dirs: string[]): number {
    let failed = 0;
    for (const [dir, watcher] of this.watchers) {
      if (dirs.includes(dir)) {
        continue;
      }
      try {
        watcher.close();
      } catch {
        /* already gone with its directory */
      }
      this.watchers.delete(dir);
      this.codexStats.clear();
    }
    for (const dir of dirs) {
      if (this.watchers.has(dir)) {
        continue;
      }
      try {
        const watcher = fs.watch(dir, { persistent: false }, (kind, name) => {
          this.wakeFromWatch(dir, kind, name);
        });
        // Remove a failed watcher and request a broad refresh. Windows can report an error when its directory disappears.
        watcher.on('error', () => {
          try {
            watcher.close();
          } catch {
            /* nothing left to close */
          }
          this.watchers.delete(dir);
          this.codexStats.clear();
          if (this.watching) {
            this.pendingWatch.requireBroad('transcript');
            this.watchScheduler.offer();
          }
        });
        this.watchers.set(dir, watcher);
      } catch {
        // The directory went between the listing and here, or the system refused another watcher.
        failed++;
      }
    }
    return failed;
  }

  // Schedule watcher refreshes in batches to avoid parsing the same file for each append.
  private wakeFromWatch(directory: string, kind: string, filename: unknown): void {
    if (!this.watching) {
      return;
    }
    this.codexStats.markChanged(directory, filename);
    if (typeof filename === 'string') this.spendIntegrity?.promote([normalizeFsPath(path.join(directory, filename))]);
    if (!this.pendingWatch.noteFileEvent(directory, filename, kind, normalizeFsPath)) {
      return;
    }
    this.watchScheduler.offer();
  }

  // Live activity for sessions with no drawn card revalidates their listed transcripts by name.
  // A shown session draws even when no file moved, because that draw carries its first live card.
  private wakeFromActivityFallback(sessions: readonly string[]): void {
    const shown = new Set([this.showing, ...(this.hostSessions?.values() ?? [])]);
    this.pendingWatch.noteActivityFallback(
      listedFilesFor(sessions, this.catalog?.sessions ?? []),
      sessions.some((session) => shown.has(session)),
      normalizeFsPath,
    );
    this.watchScheduler.offer();
  }

  // The classifier for paths outside the held catalog. It keeps its indexes until the catalog or the last walk changes.
  private unknownPathShapeOf(catalog: readonly SessionFile[]): (file: string) => UnknownPathShape {
    const inputs = [catalog, this.sourceEnumerations, this.walkedCatalog];
    const held = this.unknownPathClassifier;
    if (held && held.inputs.every((input, index) => input === inputs[index])) return held.shapeOf;
    const enumerations = this.sourceEnumerations;
    const shapeOf = unknownPathShapes(
      catalog,
      enumerations ? { listed: this.walkedCatalog?.sessions ?? [], ...enumerations } : null,
      normalizeFsPath,
    );
    this.unknownPathClassifier = { inputs, shapeOf };
    return shapeOf;
  }

  private runPendingWatch(event: ScheduledRun): void {
    const batch = this.pendingWatch.take();
    const compressedRevision = this.compressedRolloutsRevision;
    this.noteCompressedRollouts(batch.compressedPaths);
    const compressedAdded = this.compressedRolloutsRevision !== compressedRevision;
    const catalog = this.catalog?.sessions ?? [];
    const known = new Set(catalog.map((session) => normalizeFsPath(session.file)));
    const formChangeRows = new Map<string, SessionFile>();
    // The decision asks only about paths outside the held catalog, so most wakes build no walked index.
    let walkListed: Set<string> | null = null;
    const decision = watcherRefreshDecision(
      batch,
      (file) => known.has(normalizeFsPath(file)),
      sessionDirectoryOwners(catalog, normalizeFsPath),
      (file) =>
        (walkListed ??= new Set(
          this.currentWalkedCatalog()?.sessions.map((session) => normalizeFsPath(session.file)),
        )).has(normalizeFsPath(file)),
      (file) => {
        const row = this.compressedFormChange(file, batch.compressedPaths, catalog);
        if (row) formChangeRows.set(normalizeFsPath(file), row);
        return row !== null;
      },
      this.backstopOnlyEvidence(compressedAdded),
    );
    for (const row of formChangeRows.values()) this.beginCompressedAdoption(row.file, `${row.file}.zst`, row);
    const reason = batch.reasons.length ? batch.reasons.join('+') : 'watcher';
    const started = performance.now();
    const unknownPaths = decision.unknownPaths.length
      ? decision.unknownPaths.map((file) => ({
          shape: this.unknownPathShapeOf(catalog)(file),
          extension: unknownPathExtension(file),
        }))
      : [];
    if (decision.ownedPaths) this.performanceCounters.recordWork('watcher:sessionDirectory', decision.ownedPaths);
    const miss = decision.kind === 'targeted' ? this.grownMemberMiss(decision) : null;
    const grown = decision.kind === 'targeted' && miss === null;
    if (grown) this.performanceCounters.recordWork('watcher:grownMembers');
    if (miss) this.performanceCounters.recordWork(`watcher:grownMemberMiss:${miss}`);
    if (miss === 'membersUnsettled')
      this.performanceCounters.recordWork(
        `watcher:grownMemberMiss:membersUnsettled:${this.dispatchDiscoveryPendingWriter}`,
      );
    // A batch of form changes alone starts no refresh. Each settled adoption refreshes the list itself. A batch of rollouts
    // of other folders leaves its walk to the poll.
    if (decision.kind === 'backstopOnly') this.noteOwedWalk();
    else if (decision.kind !== 'targeted' || decision.changedPaths.length || !decision.formChanges?.length)
      this.refreshFrom(reason, batch.drawRequired, grown, decision.kind === 'targeted' ? decision.changedPaths : null);
    this.performanceCounters.recordWatcherOperation(
      {
        reason,
        eventCount: batch.eventCount,
        distinctPathCount: batch.changedPaths.length,
        waitMs: Math.max(0, event.firedAt - event.firstAt),
        maximumWaitFired: event.cause === 'maximum',
        decision: decision.kind,
        broadReasons: decision.broadReasons,
        durationMs: performance.now() - started,
      },
      unknownPaths,
      decision.walkListedPaths,
      decision.backstopOnlyPaths?.length ?? 0,
    );
  }

  // The evidence that lets a watcher batch of rollouts of other folders leave its walk to the poll. It reads held fields
  // and maps, and no file. The path check keeps its index while the roots keep their values. The Codex enumeration, the
  // collisions and the dispatch references must also stay the same objects.
  private backstopOnlyEvidence(compressedAdded: boolean): BackstopOnlyEvidence {
    const enumerations = this.sourceEnumerations;
    const roots = this.repositoryScopeRoots ?? [];
    const listingReady = backstopListingReady({
      walkedCatalogCurrent: this.currentWalkedCatalog() !== null,
      scopeReady: this.repositoryScopeReady,
      roots,
      claudeComplete: enumerations?.claude.status === 'complete',
      codexComplete: enumerations?.codex.status === 'complete',
      codexSeeded: this.codexListingSeeded,
      codexPhysical: this.codexListingPhysical,
      walkRunning: !!this.catalogWalkRunning,
      priming: !!this.codexPriming,
      coldPass: !!this.codexColdPass || !!this.finishedColdPass,
      refreshPending: !!this.pendingRefresh,
    });
    if (!listingReady || !enumerations) return { compressedAdded, listingReady: false, foreign: () => false };
    // Each catalog listing installs a new roots array, so the index compares the roots by value.
    const inputs = [enumerations.codex, JSON.stringify(roots), this.enumeratedCollisions, this.claudeChildReferences];
    const held = this.foreignRolloutIndex;
    if (held && held.inputs.every((input, index) => input === inputs[index])) {
      return { compressedAdded, listingReady, foreign: held.foreign };
    }
    // A source of a known collision and the file of a dispatch reference keep the walk of their batch.
    let kept: Set<string> | null = null;
    const foreign = foreignRolloutPaths(
      enumerations.codex.files,
      normalizeFsPath,
      process.platform !== 'win32',
      (file) => this.codexMetas.savedOpening(file)?.cwd,
      folderMatcher(roots),
      (file) =>
        (kept ??= new Set([
          ...(this.enumeratedCollisions?.sources ?? []).map((source) => normalizeFsPath(source.file)),
          ...(this.claudeChildReferences ?? []).flatMap((reference) =>
            reference.file ? [normalizeFsPath(reference.file)] : [],
          ),
        ])).has(normalizeFsPath(file)),
    );
    this.foreignRolloutIndex = { inputs, foreign };
    return { compressedAdded, listingReady, foreign };
  }

  // Null when members are settled and every path of a targeted wake is a dispatched member's file that keeps the device,
  // inode and no smaller size than its held facts. Its refresh reuses the held catalog, so the spend-only pass reads the
  // grown files with no discovery epoch. A spawn record appended inside a grown file waits for the next full pass. The
  // decision walks for a created path that no listed session owns, and `ownedPaths` counts one that a session owns.
  // Otherwise the first gate that fails, checked in order and for the first path that fails one.
  private grownMemberMiss(decision: {
    changedPaths: string[];
    ownedPaths: number;
    walkListedPaths: number;
  }): GrownMemberMiss | null {
    if (!this.claudeChildrenDiscovered) return 'undiscovered';
    if (this.dispatchDiscoveryPending) return 'membersUnsettled';
    if (decision.ownedPaths) return 'ownedPath';
    if (decision.walkListedPaths) return 'walkListed';
    if (!decision.changedPaths.length) return 'noPaths';
    const members = new Map(
      this.claudeChildReferences.flatMap((reference) =>
        reference.kind === 'dispatch' && reference.file
          ? [[normalizeFsPath(reference.file), reference.sessionId] as const]
          : [],
      ),
    );
    for (const file of decision.changedPaths) {
      const sessionId = members.get(normalizeFsPath(file));
      if (sessionId === undefined) return 'notMember';
      const held = this.dispatchFacts.get(sessionId)?.revision;
      if (!held) return 'noHeldFacts';
      let now: FileRevision;
      try {
        now = fileRevisionOf(fs.statSync(file, { bigint: true }));
      } catch {
        return 'statFailed';
      }
      if (String(now.dev) !== String(held.dev) || String(now.ino) !== String(held.ino)) return 'identityChanged';
      if (now.size < held.size) return 'shrunk';
    }
    return null;
  }

  // The last walk, when it listed the current repository roots.
  private currentWalkedCatalog(): { scope: string; sessions: SessionFile[]; parents: SessionFile[] } | null {
    const walk = this.walkedCatalog;
    return walk?.scope === JSON.stringify(this.repositoryScopeRoots ?? []) ? walk : null;
  }

  // Reveal the existing editor tab, or create and adopt one when none is held.
  openInEditor(column: vscode.ViewColumn = vscode.ViewColumn.Active, origin: PanelOrigin = 'created'): void {
    if (this.editorPanel) {
      // Log the revealed panel's original adoption source. This call does not adopt a panel.
      this.diagnostics.log('panelRevealed', { origin: this.editorPanelOrigin });
      this.editorPanel.reveal(column);
      return;
    }
    // A restored tab can arrive after this call creates a panel. adoptPanel handles the competing tabs.
    const panel = vscode.window.createWebviewPanel(
      // Enable the editor's find widget through PANEL_OPTIONS. Session filters and transcript search do not search the displayed text.
      PANEL_TYPE,
      PANEL_TITLE,
      column,
      PANEL_OPTIONS,
    );
    this.adoptPanel(panel, origin);
  }

  showProjectSpend(): void {
    if (!this.anyVisible()) {
      this.openInEditor();
    }
    void this.post({ type: 'focusProjectSpend' });
  }

  // Retain the first panel-open time for this provider's startup milestones.
  private notePanelStart(): void {
    this.panelStartedAt ??= performance.now();
    this.startupHistory?.stage('panelOpened', this.panelStartedAt);
  }

  // Supply the diagnostics setting and event handler to the performance counters.
  private performanceSink(): PerformanceEventSink {
    return {
      enabled: () => this.diagnostics.enabled(),
      emit: (event, record) => this.routePerformanceEvent(event, record),
    };
  }

  // Route counted operations to diagnostics and startup history.
  // Report startup threshold breaches even when diagnostic logging is disabled.
  private routePerformanceEvent(event: string, record: Record<string, unknown>): void {
    if (event === 'startup' && typeof record.milestone === 'string' && typeof record.elapsedMs === 'number') {
      this.startupHistory?.stage(record.milestone, record.elapsedMs);
      if (record.milestone === 'railPaintArrived')
        record = { ...record, hiddenCatalogToPaintMs: this.startupHistory?.catalogToPaintMs ?? null };
    }
    if (event !== 'startup' || typeof record.elapsedMs !== 'number') {
      this.diagnostics.log(event, record);
      return;
    }
    // Convert the host-relative milestone time to time since the panel opened.
    // Preserve elapsedMs for saved diagnostics and include panelElapsedMs when logging is enabled.
    const startedAt = this.panelStartedAt;
    if (startedAt === null) {
      // Skip thresholds without a panel-open time. The host-relative clock does not measure the panel's wait.
      if (this.diagnostics.enabled()) {
        this.diagnostics.log(event, record);
      }
      return;
    }
    const panelElapsedMs = Math.round(record.elapsedMs - startedAt);
    if (this.diagnostics.enabled()) {
      this.diagnostics.log(event, { ...record, panelElapsedMs });
    }
    // Ignore milestones without a configured startup threshold.
    const breach = this.startupThresholds.check(record.milestone as StartupMilestone, panelElapsedMs);
    if (!breach) {
      return;
    }
    this.diagnostics.warn('startupThreshold', {
      milestone: breach.milestone,
      elapsedMs: Math.round(breach.elapsedMs),
      hostElapsedMs: Math.round(record.elapsedMs),
      thresholdMs: breach.thresholdMs,
    });
    this.performanceOutput ??= vscode.window.createOutputChannel('Arc');
    this.performanceOutput.appendLine(breach.notice);
  }

  async openDiagnosticsLog(): Promise<void> {
    const healthFile = this.health?.file;
    const file = this.diagnostics.file() ?? (healthFile && fs.existsSync(healthFile) ? healthFile : undefined);
    if (!file) {
      void vscode.window.showInformationMessage(
        `Arc has written no diagnostics log in this window. Turn on ${settingName('diagnostics.log')} and reload the window.`,
      );
      return;
    }
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), {
      preview: false,
      viewColumn: vscode.ViewColumn.Active,
    });
  }

  // Return the saved snapshot path so callers can read the capture without watching its directory.
  async savePerformanceDiagnostics(target?: string): Promise<string | null> {
    this.performanceCounters.recordCapture();
    const capturedAt = Date.now();
    const snapshot = this.performanceDiagnostics(capturedAt);
    const written = await savePerformanceDiagnosticsSnapshot({
      snapshot,
      target,
      environment: process.env,
      workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null,
      capturedAt,
      ask: async (suggested) => {
        const picked = await vscode.window.showSaveDialog({
          title: 'Save Arc Performance Diagnostics',
          defaultUri: suggested ? vscode.Uri.file(suggested) : undefined,
          filters: { JSON: ['json'] },
          saveLabel: 'Save diagnostics',
        });
        return picked ? picked.fsPath : null;
      },
      write: (file, contents) =>
        Promise.resolve(vscode.workspace.fs.writeFile(vscode.Uri.file(file), Buffer.from(contents, 'utf8'))),
      // Log capture failures regardless of the diagnostics setting so unattended callers can identify a failed write.
      report: (failure) => {
        this.diagnostics.warn('performanceCaptureFailed', { file: failure.file, reason: failure.reason });
        void vscode.window.showErrorMessage(failure.message);
      },
      announce: (file) => {
        void vscode.window.showInformationMessage(`Arc saved performance diagnostics to ${file}.`);
      },
    });
    return written;
  }

  // Save a capture for a window channel request. The host alone chooses a new file in its capture directory or first
  // folder. Failures log `performanceCaptureFailed` and reject with the reason. Nothing appears in the window.
  async capturePerformanceForChannel(): Promise<{ version: 1; file: string; bytes: number; capturedAt: number }> {
    if (this.disposed) throw new Error('This Arc window is closed. Run arc windows and select a live window.');
    this.performanceCounters.recordCapture();
    const capturedAt = Date.now();
    const snapshot = this.performanceDiagnostics(capturedAt);
    const { file, bytes } = await createPerformanceCaptureFile({
      snapshot,
      environment: process.env,
      workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null,
      capturedAt,
      report: (failure) =>
        this.diagnostics.warn('performanceCaptureFailed', { file: failure.file, reason: failure.reason }),
    });
    return { version: 1, file, bytes, capturedAt };
  }

  private performanceDiagnostics(capturedAt: number): unknown {
    const pendingWatch = this.pendingWatch.snapshot();
    let visibleHostCount = 0;
    let visibleHostCountAvailable = true;
    for (const host of this.hosts) {
      try {
        if (host.visible()) {
          visibleHostCount++;
        }
      } catch {
        visibleHostCountAvailable = false;
      }
    }
    const snapshot = projectPerformanceDiagnostics(
      {
        panel: {
          hostCount: this.hosts.length,
          visibleHostCount: visibleHostCountAvailable
            ? visibleHostCount
            : { unavailable: 'A panel host could not report its visibility.' },
          editorPanelOpen: this.editorPanel !== null,
          polling: this.poll !== null,
          watching: this.watching,
          hasSelection: this.showing !== null,
          activeChildCount: this.running.size,
        },
        rail: {
          listedSessionCount: this.catalog
            ? this.catalog.sessions.length
            : { unavailable: 'No session catalog has been built.' },
          parsedSessionCount: new Set(this.parsedRefs.map((turn) => turn.sessionId)).size,
          rowCount: this.sessionRows.length,
          pinCount: this.pinnedTop.size,
          archiveCount: this.hidden.size,
          messageType: this.lastRailMessageType,
          messageSerializedBytes: this.lastRailMessageSerializedBytes,
        },
        cacheBytes: {
          parsedTails: [...this.cache.values()].reduce((sum, entry) => sum + entry.read.readBytes, 0),
          retainedTails: [...this.cache.values()].reduce((sum, entry) => sum + (entry.checkpointBytes ?? 0), 0),
          olderHistory: [...this.history.values()].reduce((sum, history) => sum + historyBytes(history.pages), 0),
          patches: this.patchBytes,
        },
        watcher: {
          pending: this.watchScheduler.pending,
          queuedEventCount: pendingWatch.eventCount,
          distinctPathCount: pendingWatch.changedPaths.length,
          broadRequired: pendingWatch.broadRequired,
          oldestPendingWakeAgeMs: this.watchScheduler.pendingAge(capturedAt),
        },
        ledger: {
          revision: this.projectSpendRevision,
          rebuilding: this.projectSpendIndexing,
          sourceCount: this.projectSpendFiles.length,
          completeDisplaySourceCount: this.projectSpendVisibleFiles.length,
          queuedSourceCount: this.projectSpendQueue.length,
          savePending:
            this.projectSpendSaveScheduler.pending || this.projectSpendSaveOwed || this.spendLedgerSaves?.busy === true,
          oldestPendingCheckpointAgeMs:
            this.projectSpendSaveOwedSince === null ? null : Math.max(0, capturedAt - this.projectSpendSaveOwedSince),
        },
        counters: this.performanceCounters.snapshot(),
      },
      capturedAt,
    );
    const health = this.health?.status();
    return {
      ...(snapshot as object),
      hostHealth: health ? { provider: health.provider, failed: health.failed } : null,
    };
  }

  // Restore tabs whose saved options match PANEL_OPTIONS. Replace other tabs to apply the current options.
  // Retain submitted prompts in workspace storage before disposing the restored browser.
  async revivePanel(panel: vscode.WebviewPanel, state?: unknown): Promise<void> {
    const restored = state && typeof state === 'object' && 'recoveryOrigin' in state ? state.recoveryOrigin : null;
    if (typeof restored === 'string' && /^[a-f0-9]{32}$/.test(restored)) {
      this.recoveryOrigin = restored;
      this.onRecoveryOrigin?.(restored);
    }
    // Separates the editor's call to restore a tab from the panel's opening, which can wait for saved prompts.
    this.startupHistory?.stage('panelRevived');
    const request = this.health?.begin('serializer');
    let outcome: 'returned' | 'failed' = 'returned';
    try {
      if (state && typeof state === 'object' && 'submittedPrompts' in state) {
        try {
          await this.importPromptRecovery(state.submittedPrompts);
        } catch {
          outcome = 'failed';
          void vscode.window.showInformationMessage(
            'Arc: the saved prompts could not be retained. Keep this tab open and copy them before closing it.',
          );
          this.adoptPanel(panel, 'serializer');
          return;
        }
      }
      const matches = (Object.keys(PANEL_OPTIONS) as (keyof typeof PANEL_OPTIONS)[]).every(
        (key) => panel.options[key] === PANEL_OPTIONS[key],
      );
      if (matches) {
        this.adoptPanel(panel, 'serializer');
        return;
      }
      const column = panel.viewColumn ?? vscode.ViewColumn.Active;
      panel.dispose();
      // Identify the new tab as a serializer replacement in diagnostics.
      this.openInEditor(column, 'serializer-replaced');
    } catch (error) {
      outcome = 'failed';
      throw error;
    } finally {
      if (request) this.health?.settle(request, outcome);
    }
  }

  // Adopt a created or restored editor tab and log its source for startup diagnostics.
  adoptPanel(panel: vscode.WebviewPanel, origin: PanelOrigin): void {
    panel.iconPath = this.editorIconPaths;
    if (this.editorPanel && this.editorPanel !== panel) {
      const previous = this.editorPanel;
      const previousHost = this.hosts?.find((host) => host.webview === previous.webview);
      if (previousHost) {
        void this.capturePanelRecovery(previousHost)
          .then(() => {
            if (this.editorPanel !== previous) return;
            previous.dispose();
            if (this.editorPanel === previous) this.editorPanel = null;
            this.adoptPanel(panel, origin);
          })
          .catch(() => {
            this.attach(panelHost(panel));
            panel.reveal();
            void vscode.window.showInformationMessage(
              'Arc: the recent prompts could not be saved. Keep this tab open and copy them before closing it.',
            );
          });
        return;
      }
    }
    this.diagnostics.log('panelAdopted', { origin });
    this.health?.event('adopted');
    if (this.editorPanel && this.editorPanel !== panel) {
      this.editorPanel.dispose();
    }
    this.editorPanel = panel;
    this.editorPanelOrigin = origin;
    // Clear the editor-tab reference only when the disposed panel still owns it.
    panel.onDidDispose(() => {
      if (this.editorPanel === panel) {
        this.editorPanel = null;
        this.editorPanelOrigin = null;
      }
    });
    this.attach(panelHost(panel));
  }

  // Register editor listeners once per provider. Each listener operates on the current hosts.
  private wireEditorListeners(): void {
    // Apply configuration changes to the current hosts. Icon-theme changes also replace their allowed theme files.
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((change) => {
        if (change.affectsConfiguration(settingName('projectCost.historyDays'))) {
          this.restartProjectSpendOffer();
        }
        const catalog = this.authoritativeCatalog;
        if (change.affectsConfiguration(settingName('sessionCacheMiB')) && catalog) {
          this.evictCache(catalog, catalog);
          this.evictOlderHistoryByBudget();
        }
        if (
          change.affectsConfiguration(settingName('timeline.cardLayout')) ||
          change.affectsConfiguration(settingName('timeline.promptPosition'))
        ) {
          void this.post({
            type: 'layout',
            layout: {
              cardLayout: readSetting('timeline.cardLayout'),
              promptPosition: readSetting('timeline.promptPosition'),
            },
          });
        }
        if (!change.affectsConfiguration('workbench.iconTheme')) {
          return;
        }
        this.icons.forget();
        for (const open of this.hosts) {
          this.allowThemeFiles(open.webview);
        }
        this.refreshFrom('icon-theme', true);
      }),
    );
    // Refresh icon variants when the editor switches between light and dark themes.
    this.disposables.push(vscode.window.onDidChangeActiveColorTheme(() => this.refreshFrom('color-theme', true)));
    const stopCoverage = onClaudeRepeatedCoverage((file) => this.repeatedCoverage(file, 'host'));
    this.disposables.push({ dispose: stopCoverage });
    // Update permitted webview resource roots when workspace folders change.
    this.disposables.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.workspaceFoldersChanged()));
  }

  // A bounded read skips records the repeated-record map does not reach yet. When the map of the extension
  // host or of the progressive worker reaches the end of a file, drop the search entries and session-list
  // facts read from that file, and draw once. The held facts stay on screen until the new read replaces them.
  // Coverage changes no membership, so the refresh reuses the held catalog and sends no discovery request of its own. When
  // the worker's map covers a dispatched member, the worker reads its activity again in its next spend pass. The member's
  // held facts expire, and the refresh sends that pass while members stay settled. The host's own map changes no worker fact.
  private repeatedCoverage(file: string, source: 'worker' | 'host'): void {
    this.corpus.delete(file);
    const held = this.titles.get(file);
    if (held) {
      this.titles.set(file, { ...held, size: -1 });
      this.noteChangedSession(file);
    }
    const covered = normalizeFsPath(file);
    for (const reference of source === 'worker' ? (this.claudeChildReferences ?? []) : []) {
      if (reference.kind !== 'dispatch' || !reference.file || normalizeFsPath(reference.file) !== covered) continue;
      const facts = this.dispatchFacts.get(reference.sessionId);
      if (facts) this.dispatchFacts.set(reference.sessionId, { ...facts, refreshAt: 0 });
    }
    this.refreshFrom('repeated-record-coverage', true, true, [file]);
  }

  // The Git runner of the repository scope. A running session reader worker starts the Git process of each scope read, so the
  // start does not hold the host thread. The gauge holds the longest synchronous start that the worker reported.
  private scopeGitRunner(): GitRunner {
    let longestWorkerStart = 0;
    return repositoryScopeRunner(() => this.progressiveWorker, nodeGitRunner(), {
      work: (name) => this.performanceCounters?.recordWork(name),
      step: (name, run) => this.hostStep(name, run),
      workerStart: (ms) => {
        if (ms <= longestWorkerStart) return;
        longestWorkerStart = ms;
        this.performanceCounters?.recordGauge?.('repositoryScopeWorkerGitStartMs', ms);
      },
    });
  }

  // Builds the repository scope over a Git runner. A change of its roots runs repositoryScopeChanged, and each decision it makes about a
  // Git answer reaches the diagnostics log beside the loading line's records.
  private createRepositoryScope(runner: GitRunner): RepositoryScope {
    return new RepositoryScope(
      runner,
      () => this.repositoryScopeChanged(),
      Date.now,
      (decision) => this.loadingLine.scopeDecision(decision),
      () => {
        this.refreshFrom('checkouts', true, true, null, false, true);
      },
    );
  }

  // Runs on first scope readiness and whenever the repository scope roots change.
  private repositoryScopeChanged(): void {
    for (const host of this.hosts) this.performanceCounters?.abandonSelection?.(host, 'scope-changed');
    this.initialNamesChanged();
    // A catalog listed under the previous roots cannot render the current scope.
    for (const work of this.selectionWorks.values()) work.controller.abort();
    this.selectionWorks.clear();
    this.selectionWork?.controller.abort();
    this.selectionWork = null;
    // Admitted saved sources and the sources of a settled reply belong to the previous roots.
    if (this.savedRowSources) this.savedRowSources = null;
    this.settledSpendSources = undefined;
    // A catalog completed under the previous roots never completes the new ones, even when the roots later return to it.
    this.discoveryComplete = undefined;
    this.settledDiscovery = undefined;
    this.completeCatalogScope = undefined;
    this.sessionReadDiscoveryRevision = undefined;
    this.sessionReadProofCatalog = undefined;
    this.publishSessionQueryContext();
    // Removing roots needs no new loading, so the hold stays unless the new roots add one outside the held scope.
    const scope = this.repositoryScope.snapshot(this.folders());
    if (this.windowStateHandler) {
      this.repositoryScopeReady = scope.ready;
      this.repositoryScopeRoots = scope.ready ? scope.roots : [];
      this.publishWindowState();
    }
    if (scope.ready) {
      const inScope = folderMatcher(scope.roots);
      const removed = new Set(
        [
          ...(this.authoritativeCatalog ?? []),
          ...[...(this.scopeSessionDirectories ?? [])].map(([sessionId, cwd]) => ({ sessionId, cwd })),
          ...Object.values(this.newDrafts ?? {}),
          ...Object.values(this.awaitingSessionRecords ?? {}),
        ]
          .filter((source) => source.cwd && !inScope(source.cwd))
          .map((source) => ('sessionId' in source ? source.sessionId : source.draftId)),
      );
      for (const sessionId of removed) this.scopeSessionDirectories?.delete(sessionId);
    }
    this.loadingLine.rescope(scope.ready ? JSON.stringify(scope.roots) : null, 'repository scope');
    // A discovery continuation in flight finishes its request. Unless that request completes the epoch, the next request
    // continues the epoch under the new roots.
    this.abandonCatalogRefresh(true);
    this.refreshFrom('repository-scope', true);
  }

  private workspaceFoldersChanged(): void {
    for (const host of this.hosts) this.performanceCounters?.abandonSelection?.(host, 'workspace-changed');
    this.cancelProjectSpendHydration();
    this.projectSpendHydrationReady = false;
    this.repositoryScopeReady = false;
    this.repositoryScopeRoots = [];
    for (const work of this.selectionWorks?.values() ?? []) work.controller.abort();
    this.selectionWorks?.clear();
    this.selectionWork?.controller.abort();
    this.selectionWork = null;
    this.scopeSessionDirectories ??= new Map();
    for (const source of this.authoritativeCatalog ?? []) {
      if (source.cwd) this.scopeSessionDirectories.set(source.sessionId, source.cwd);
    }
    this.authoritativeCatalog = null;
    this.sessionPageIndex = undefined;
    this.sessionScopeMembers = undefined;
    this.authoritativeCatalogScope = undefined;
    this.completeCatalogScope = undefined;
    this.sessionReadDiscoveryRevision = undefined;
    this.sessionReadProofCatalog = undefined;
    this.publishSessionQueryContext();
    this.sessionReadFailures?.clear();
    this.startupSourceCheckpoint = null;
    this.loadingLine.release('workspace folders');
    this.discoveryCheckpoint = undefined;
    this.discoveryCompleted = undefined;
    this.discoveryAcknowledgment = undefined;
    this.discoveryComplete = undefined;
    this.settledDiscovery = undefined;
    this.claudeChildReferenceEntries = new Map();
    this.enumeratedSpendSources = undefined;
    // The saved sources belong to the folders that the host admitted them for.
    this.savedRowSources = null;
    this.settledSpendSources = undefined;
    // Cancel catalog work started for different workspace folders.
    this.abandonCatalogRefresh();
    const scope = this.repositoryScope.snapshot(this.folders());
    if (this.windowStateHandler) {
      this.repositoryScopeReady = scope.ready;
      this.repositoryScopeRoots = scope.ready ? scope.roots : [];
    }
    this.publishWindowState();
    for (const open of this.hosts) {
      this.allowThemeFiles(open.webview);
    }
    this.refreshFrom('workspace-folders', true);
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private healthPanels?: WeakMap<PanelHost, { id: number; sent: number; ack: number; posting?: boolean }>;
  private healthPanelId = 0;

  private healthPanel(host: PanelHost): { id: number; sent: number; ack: number; posting?: boolean } {
    this.healthPanels ??= new WeakMap();
    let panel = this.healthPanels.get(host);
    if (!panel) {
      panel = { id: (this.healthPanelId = (this.healthPanelId ?? 0) + 1), sent: 0, ack: 0 };
      this.healthPanels.set(host, panel);
    }
    return panel;
  }

  healthCounts(): {
    attached: number;
    ready: number;
    retainedTabs: number | null;
    panels: { id: number; ready: boolean; sent: number; ack: number }[];
  } {
    let retainedTabs: number | null = null;
    try {
      retainedTabs = vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter(
          (tab) =>
            tab.input instanceof vscode.TabInputWebview &&
            (tab.input.viewType === PANEL_TYPE || tab.input.viewType === `mainThreadWebview-${PANEL_TYPE}`),
        ).length;
    } catch {
      /* Tab ownership remains unavailable in hosts without this API. */
    }
    return {
      attached: this.hosts.length,
      ready: this.readyHosts.size,
      retainedTabs,
      panels: this.hosts.slice(0, 16).map((host) => ({ ...this.healthPanel(host), ready: this.readyHosts.has(host) })),
    };
  }

  healthPulse(sequence: number): void {
    for (const host of this.hosts.slice(0, 16)) {
      const panel = this.healthPanel(host);
      if (panel.posting) continue;
      panel.posting = true;
      panel.sent = sequence;
      try {
        // The browser reply releases admission. Transport callbacks retain no panel or provider.
        void this.sendToHost(host, { type: 'health', sequence }).then(healthPostSettled, healthPostSettled);
      } catch {
        panel.posting = false;
        this.health?.event('postFailed', panel.id, undefined, sequence);
      }
    }
  }

  healthWork(): NonNullable<ReturnType<NonNullable<import('./diagnosticslog').HostHealthOptions['work']>>> {
    return {
      worker: this.progressiveWorker.snapshot(),
      discovery: this.performanceCounters.discoverySnapshot(),
      discoveryObservation: this.discoveryObservation
        ? {
            hostRequest: this.discoveryObservation.hostRequest,
            generation: this.discoveryObservation.generation,
            sequence: this.discoveryObservation.sequence,
            ageSinceReceiptMs: Math.max(0, performance.now() - this.discoveryObservation.receivedAt),
            charges: { ...this.discoveryObservation.charges },
          }
        : null,
      generation: this.refreshGeneration,
      discoveryPending: this.dispatchDiscoveryPending,
      discoverySpendPending: this.dispatchSpendPending,
      loadingFailed: this.startupFailureGeneration === this.refreshGeneration,
      checkpoint: this.discoveryCheckpoint
        ? {
            position: this.discoveryCheckpoint.position,
            sequence: this.discoveryCheckpoint.sequence,
            sources: this.discoveryCheckpoint.parents.length,
            completed: this.discoveryCheckpoint.completed.length,
          }
        : null,
      hostSaves: {
        pending: this.pendingHostSaves?.size ?? 0,
        oldestAgeMs: this.pendingHostSaves?.size
          ? Math.max(0, performance.now() - Math.min(...this.pendingHostSaves.values()))
          : null,
      },
    };
  }

  // Register a panel host, its listeners, and its initial document.
  private attach(host: PanelHost): void {
    this.notePanelStart();
    this.hosts.push(host);
    this.health?.event('attached', this.healthPanel(host).id);
    if (this.showing) {
      this.hostSessions?.set(host, this.showing);
      this.hostPreviousSessions?.set(host, this.showing);
    }
    this.performanceCounters.registerPanel(host);
    this.allowThemeFiles(host.webview);
    // Dispose these listeners with their host instead of retaining them until provider shutdown.
    const mine: vscode.Disposable[] = [
      // The step times the handler up to its first wait.
      host.webview.onDidReceiveMessage((msg) =>
        this.hostStep(
          `webviewMessage:${typeof msg?.type === 'string' ? msg.type : 'unknown'}`,
          () => void this.onMessage(msg, host),
        ),
      ),
      host.onDidChangeVisibility(() => {
        if (!this.readyHosts.has(host)) {
          return;
        }
        this.startupHistory?.visibility(this.anyVisible());
        this.publishWindowState();
        if (!host.visible()) this.performanceCounters?.abandonSelection?.(host, 'panel-hidden');
        void this.sendToHost(host, this.panelVisibility.current(host, host.visible()));
        // Keep polling while any ready host remains visible. Stop polling when no ready host is visible.
        if (this.anyVisible()) {
          this.refreshFrom('visible', true);
          this.startPolling();
          // Request account and catalog updates when a ready host becomes visible.
          if (!this.requestInitialCatalogRefresh()) {
            this.refreshSelectedCatalogs();
          }
        } else {
          this.stopPolling();
        }
      }),
    ];
    mine.push(
      host.onDidDispose(() => {
        this.health?.event('disposed', this.healthPanel(host).id);
        this.healthPanels?.delete(host);
        this.readyHosts.delete(host);
        this.startupHistory?.visibility(this.anyVisible());
        this.readerPages?.delete(host);
        for (const waiter of this.filterReady ?? []) {
          if (waiter.webview === host.webview)
            waiter.reject(new Error('The panel closed before the filter was applied.'));
        }
        for (const [request, pending] of this.filterApplications ?? []) {
          if (pending.host === host) {
            pending.operation.cancel();
            if (!pending.saving) {
              this.filterApplications!.delete(request);
              pending.reject(new Error('The panel closed before the filter was confirmed.'));
            }
          }
        }
        this.publishWindowState();
        this.panelVisibility?.release(host);
        this.performanceCounters.releasePanel(host);
        this.hostSessions?.delete(host);
        this.hostPreviousSessions?.delete(host);
        this.heldHostRows?.delete(host);
        this.rowSenders?.get(host)?.reset('unready');
        this.rowSenders?.delete(host);
        this.hosts = this.hosts.filter((open) => open !== host);
        if (!this.hosts.length) {
          this.heldRailPayloads?.clear();
          this.heldSessionRows?.clear();
          this.heldHostRows = undefined;
          this.selectionSources = undefined;
          this.selectionBasis = undefined;
          this.changedSessionFiles = undefined;
          this.changedSessionIds = undefined;
          this.railOrderGroups = undefined;
          this.sessionRowIndex = undefined;
          this.railClock = undefined;
          this.sessionParentCatalog = undefined;
          this.childSources = undefined;
        } else {
          const showing = new Set(this.hosts.map((open) => this.hostSessions?.get(open) ?? this.showing));
          for (const session of this.heldRailPayloads?.keys() ?? []) {
            if (!showing.has(session)) this.heldRailPayloads!.delete(session);
          }
        }
        for (const [source, route] of this.clearRoutes ?? []) {
          route.hosts.delete(host);
          if (!route.hosts.size) {
            this.clearRoutes.delete(source);
          }
        }
        this.releaseQueuedEditOffer(host);
        if (this.detailsMenuArm?.host === host) {
          this.detailsMenuArm = null;
        }
        if (this.linkMenuArm?.host === host) this.linkMenuArm = null;
        if (this.composerMenuArm?.host === host) {
          this.composerMenuArm = null;
        }
        if (this.selectedTextMenuArm?.host === host) {
          this.selectedTextMenuArm = null;
        }
        this.closeBrowserStagingForHost(host);
        for (const gone of mine) {
          gone.dispose();
        }
        // Discard temporary prompt history selections when the last host closes. Stored drafts remain available.
        if (!this.hosts.length) {
          this.railOrder = [];
          this.boxText = {};
        }
        if (!this.hosts.length) {
          this.initialCatalogRefreshPending = false;
          this.initialCatalogRefreshRequested = false;
        }
        if (!this.hosts.length) {
          this.onPanelsClosed?.();
        }
        if (!this.anyVisible()) {
          this.stopPolling();
          this.abandonCatalogRefresh();
          this.metadataRecoverySession = null;
          this.metadataRecoveryQueue = [];
          this.progressiveWorker.stop();
        }
      }),
    );
    host.webview.html = this.shell(host.webview);
  }

  private browserReady(host: PanelHost): void {
    if (!this.hosts.includes(host)) {
      return;
    }
    const panel = this.healthPanel(host);
    panel.posting = false;
    this.health?.event('ready', panel.id);
    if (this.readyHosts.has(host)) return;
    this.readyHosts.add(host);
    void this.sendToHost(host, this.panelVisibility.current(host, host.visible()));
    this.startupHistory?.visibility(this.anyVisible());
    if (this.saved) {
      void this.sendToHost(host, { type: 'readState', state: this.readSynchronization() });
      this.restoreAgentReads();
    }
    if (host.webview === this.editorPanel?.webview) {
      for (const waiter of this.filterReady ?? []) {
        if (waiter.operation.current()) waiter.resolve();
        else waiter.reject(new Error('The filter was not applied.'));
      }
    }

    if (this.pendingAdds?.length && host.visible()) {
      this.flushPendingAdds(host);
    }
    this.publishWindowState();
    this.onSetupRefresh?.();
    if (!host.visible()) {
      return;
    }
    this.performanceCounters.recordStartup('shellReady', performance.now());
    this.refreshFrom('shell-ready', true);
    this.startPolling();
    this.requestInitialCatalogRefresh();
  }

  public setRefreshUsageHandler(
    handler: (agent: string | null, force: boolean, owner?: string, ownerAgent?: string, ownerCwd?: string) => void,
  ): void {
    this.refreshUsageHandler = handler;
    this.drainInitialCatalogRefresh();
  }

  private requestInitialCatalogRefresh(): boolean {
    if (this.initialCatalogRefreshRequested) {
      return false;
    }
    this.initialCatalogRefreshPending = true;
    return this.drainInitialCatalogRefresh();
  }

  private drainInitialCatalogRefresh(): boolean {
    if (!this.initialCatalogRefreshPending || !this.anyVisible() || !this.refreshUsageHandler) {
      return false;
    }
    const selected = this.showing ? (this.sessionRows.find((row) => row.id === this.showing) ?? null) : null;
    if (this.showing && !selected) {
      if (this.initialCatalogRefreshRequested) {
        return false;
      }
      this.initialCatalogRefreshRequested = true;
      this.refreshUsageHandler(null, false);
      return true;
    }
    this.initialCatalogRefreshPending = false;
    this.initialCatalogRefreshRequested = true;
    this.refreshSelectedCatalogs(selected);
    return true;
  }

  private refreshSelectedCatalogs(
    selected = this.showing ? (this.sessionRows.find((row) => row.id === this.showing) ?? null) : null,
  ): void {
    this.refreshUsageHandler?.(
      null,
      false,
      selected?.id,
      selected?.agentKey,
      selected ? (this.ownCwdForSession(selected.agentKey, selected.id) ?? undefined) : undefined,
    );
  }

  private browserPainted(
    host: PanelHost,
    generation: number,
    stage: 'railReady' | 'firstCard' | 'completeRender',
    usableRows = false,
  ): void {
    if (!this.readyHosts.has(host)) {
      return;
    }
    if (stage === 'railReady') {
      this.performanceCounters.recordStartup('railPaintArrived', performance.now());
      this.railPaintArrived = true;
    }
    if (generation === this.refreshGeneration || generation === this.coldPassDrawGeneration) {
      if (stage === 'railReady' && usableRows) this.startupHistory?.stage('firstUsableRow');
      if (stage === 'firstCard') this.startupHistory?.stage('selectedText');
      this.performanceCounters.recordStartup(stage, performance.now());
      if (stage === 'completeRender') this.completeRenderRecorded = true;
      if (stage === 'railReady') {
        if (this.codexColdPass?.listing || this.finishedColdPass) this.coldPassDrawGeneration = generation;
        for (const [source, route] of this.clearRoutes ?? []) {
          if (route.hosts.get(host) !== generation) {
            continue;
          }
          route.hosts.delete(host);
          if (!route.hosts.size) {
            this.clearRoutes.delete(source);
          }
        }
      }
    } else if (stage === 'completeRender' && !this.completeRenderRecorded) {
      // A refresh moved the generation after the post, so the host drops this acknowledgment of the startup stage.
      this.performanceCounters.recordWork('completeRenderDropped:staleGeneration');
    }
    // The paint is recorded first, because the listing that this starts moves the refresh generation.
    if (stage === 'railReady' && this.finishedColdPass) this.listFinishedColdPass();
    if (stage === 'railReady') this.maybeStartCompressedLoad();
    if (stage === 'completeRender' && !this.compressedRenderSeen) {
      this.compressedRenderSeen = true;
      this.maybeStartCompressedLoad();
      // A load that ended before this render sent no backfill start. The store poll that waits for its timer runs at once.
      if (this.compressedFollowTimer) {
        clearTimeout(this.compressedFollowTimer);
        this.compressedFollowTimer = null;
        this.armCompressedFollow();
      }
      this.resumeCompressedAdoptions();
      const waiting = this.compressedRowsAtRender;
      this.compressedRowsAtRender = null;
      if (waiting?.size) {
        for (const twin of waiting)
          if (this.compressedFacts.has(twin)) (this.compressedRowsDirty ??= new Set()).add(twin);
        this.offerCompressedRows();
      }
    }
  }

  // The stores of this panel's workspace and of the machine, or null when the panel has no cache directory.
  private compressedStorePaths(): CompressedStorePaths | null {
    return this.derivedCacheFile
      ? {
          facts: path.join(path.dirname(this.derivedCacheFile), COMPRESSED_FACTS_STORE),
          openings: path.join(arcHome(), 'cache', COMPRESSED_OPENINGS_STORE),
        }
      : null;
  }

  // The load starts after the first list paint and after the priming of the first pass ends, so it adds no work before
  // that paint. The refresh that publishes the pass can still wait behind a busy refresh. The load can overlap discovery,
  // and its rows can join the list while discovery runs. The backfill and the adoptions wait for the first complete render.
  private maybeStartCompressedLoad(): void {
    if (this.compressedLoadStarted || !(this.railPaintArrived || this.compressedRenderSeen) || this.codexPriming)
      return;
    this.compressedLoadStarted = true;
    const stores = this.compressedStorePaths();
    if (!stores) {
      this.compressedLoadPending = false;
      return;
    }
    void this.loadCompressedFacts(stores);
  }

  // True when an entry changed the facts. A backfill batch moves the project spend at the next poll. Each post counts the
  // bytes of its entries as the worker holds them and as it posted them.
  private applyCompressedEntries(
    entries: readonly CompressedFactDisplay[],
    afterPoll = false,
    posted?: { fullBytes: number; postedBytes: number },
  ): boolean {
    if (posted?.fullBytes) this.performanceCounters?.recordWork('compressedFactsFullBytes', posted.fullBytes);
    if (posted?.postedBytes) this.performanceCounters?.recordWork('compressedFactsPostedBytes', posted.postedBytes);
    let changed = false;
    for (const entry of entries) {
      const held = this.compressedFacts.get(entry.file);
      const next = withKeptUndercount(held, entry);
      if (held && compressedEntrySame(held, next)) continue;
      this.compressedFacts.set(entry.file, next);
      (this.compressedRowsDirty ??= new Set()).add(entry.file);
      changed = true;
    }
    if (changed) {
      this.performanceCounters?.recordGauge?.('compressedFactsEntries', this.compressedFacts.size);
      this.compressedFactsChanged(afterPoll);
    }
    return changed;
  }

  // One batch of the backfill. It names each file with skipped records once. Its changed rows join the lists through
  // `applyCompressedRows`.
  private applyCompressedBatch(batch: import('./progressiveworker').CompressedFactsBatch): void {
    if (batch.backfillMs) this.performanceCounters?.recordWork('backfillMs', batch.backfillMs);
    for (const entry of batch.entries)
      if (entry.skippedRecords) this.nameCompressedSkips(entry.file, entry.skippedRecords);
    if (this.applyCompressedEntries(batch.entries, true, batch)) this.offerCompressedRows();
  }

  // The first batch applies at once. A batch that arrives within the next COMPRESSED_ROWS_APPLY_MS waits for the window to
  // end, so close batches apply as one.
  private offerCompressedRows(): void {
    if (this.compressedRowsTimer) {
      this.compressedRowsOwed = true;
      return;
    }
    this.applyCompressedRows();
  }

  private armCompressedRowsTimer(): void {
    if (this.compressedRowsTimer) return;
    this.compressedRowsTimer = setTimeout(() => {
      this.compressedRowsTimer = null;
      if (!this.compressedRowsOwed) return;
      this.compressedRowsOwed = false;
      this.applyCompressedRows();
    }, COMPRESSED_ROWS_APPLY_MS);
    this.compressedRowsTimer.unref?.();
  }

  // A failed merge keeps its files in the dirty set, so the next merge or catalog refresh lists them. It arms the window,
  // so a row that fails at every merge costs one merge per window.
  private applyCompressedRows(): void {
    const dirty = this.compressedRowsDirty;
    try {
      timedHostStep(this.performanceCounters, 'mergeCompressedRows', () => this.mergeCompressedRows());
    } catch (error) {
      this.compressedRowsDirty = dirty;
      this.armCompressedRowsTimer();
      console.warn('Arc: session reading failed.', error);
    }
  }

  // Merges the rows whose entries changed since the last list into the held and accepted catalogs, and posts the session
  // list. Its work follows the changed rows: a row keeps its spend source, discovery state, statistics and order, and
  // every other row keeps the facts of the refresh that listed it. The next poll rebuilds the spend sources and posts the
  // project spend, unless a row of the batch is shown. A catalog refresh merges the same rows through
  // `withCompressedFactRows`. A catalog that cannot take the rows runs that refresh.
  private mergeCompressedRows(): void {
    const dirty = this.compressedRowsDirty;
    if (this.disposed || !dirty?.size || !this.anyVisible()) return;
    if (this.refreshController || this.selectedRefreshes) {
      this.compressedRowsWaiting = true;
      return;
    }
    const started = performance.now();
    const held = this.catalog;
    const accepted = this.authoritativeCatalog;
    const scope = JSON.stringify(this.repositoryScopeRoots);
    const workspaceFolders = this.folders();
    if (
      !held ||
      !accepted ||
      !this.compressedWalk ||
      !this.repositoryScopeReady ||
      this.authoritativeCatalogScope !== scope ||
      held.folders !== `${workspaceFolders.join('\n')}\0${this.repositoryScope.snapshot(workspaceFolders).revision}`
    ) {
      this.armCompressedRowsTimer();
      this.refreshCompressedFacts();
      return;
    }
    const replaced = held.sessions.filter((session) => dirty.has(session.file));
    const { rows, added } = this.takeCompressedRows(dirty, this.compressedWalk);
    this.compressedSourcesOwed ||= added;
    const activity = (session: SessionFile) => this.activityFor(session);
    const sessions = placeInSessionCatalog(
      held.sessions.filter((session) => !dirty.has(session.file)),
      rows,
      activity,
    );
    const admitted = placeInSessionCatalog(
      accepted.filter((session) => !dirty.has(session.file)),
      rows,
      activity,
    );
    this.compressedFirstRowRedrawOwed ||= accepted.length === 0 && rows.length > 0;
    this.catalog = { ...held, sessions };
    this.authoritativeCatalog = admitted;
    this.noteCompressedMembership(accepted, admitted, replaced, rows, scope);
    this.noteCompressedCoverage(admitted, replaced, rows);
    this.noteCompressedRowFacts(admitted, replaced, rows);
    this.compressedFactsRefreshDue = true;
    this.noteCompressedRowsGauge(sessions);
    this.armCompressedRowsTimer();
    const changed = new Set([...rows, ...replaced].map((row) => row.sessionId));
    const shown = new Set([this.showing, ...(this.hostSessions?.values() ?? [])].filter((id) => id !== null));
    const parents = this.sessionParentsOf();
    // The spend of a row under the open session joins the total of that session.
    const showsChanged = [...changed].some((id) => {
      const parent = parents.get(id)?.parent;
      return shown.has(id) || (parent !== undefined && shown.has(parent));
    });
    this.compressedSpendPostOwed = true;
    if (showsChanged) this.settleCompressedSpend();
    this.postRail(true, 'compressedBatch', undefined, false);
    // A row that a panel shows redraws through the selected-window path. So does the first row of an empty list when no
    // session is shown.
    const firstRow = this.compressedFirstRowRedrawOwed;
    this.compressedFirstRowRedrawOwed = false;
    if (this.showing === null ? firstRow : showsChanged)
      this.refreshFrom('selected-window', true, true, null, true, true);
    this.performanceCounters?.recordWork('compressedMerge');
    const mergeMs = performance.now() - started;
    this.compressedMergeLongestMs = Math.max(this.compressedMergeLongestMs ?? 0, mergeMs);
    this.performanceCounters?.recordWork('compressedMergeMs', mergeMs);
    this.performanceCounters?.recordGauge('compressedMergeMaxMs', this.compressedMergeLongestMs);
  }

  // Brings the spend sources and the project spend up to the merged rows. Returns whether the spend sources were rebuilt,
  // so a poll can post the session list that carries the new spend. A rebuild that fails stays owed to the next poll, and
  // the project spend still follows the rows. A run of failures logs one warning, and a success starts a new run.
  private settleCompressedSpend(): boolean {
    const sessions = this.catalog?.sessions;
    let rebuilt = false;
    if (this.compressedSourcesOwed && sessions && this.claudeChildrenDiscovered) {
      try {
        this.updateSessionSpendSources(
          sessions.filter((session) => session.agent === 'codex'),
          sessions,
        );
        rebuilt = true;
        this.compressedSourcesOwed = false;
        this.compressedSourcesFailureWarned = false;
      } catch (error) {
        if (!this.compressedSourcesFailureWarned) console.warn('Arc: session cost update failed.', error);
        this.compressedSourcesFailureWarned = true;
      }
    }
    if (this.compressedSnapshotOwed) {
      this.compressedSnapshotOwed = false;
      this.projectSpendRevision++;
      this.invalidateProjectSpendSnapshot();
    }
    // A snapshot rebuild posts the project spend when it ends.
    const rebuilding = this.projectSpendRebuild || this.projectSpendBuild;
    if (this.compressedSpendPostOwed && !rebuilding && !this.projectSpendBusy()) this.postProjectSpend();
    this.compressedSpendPostOwed = false;
    return rebuilt;
  }

  // The listing proof for a session index. A merge advances the proof by list identity, so the proof takes the digest of
  // the merged list when a reader first holds its index.
  private sessionReadProofFor(index: { catalog: readonly SessionFile[]; discovery: string }): string | undefined {
    if (this.sessionReadProofCatalog === index.catalog) this.sessionReadDiscoveryRevision = index.discovery;
    return this.sessionReadDiscoveryRevision;
  }

  // The discovery proof follows a merge when it named the old list and the last walk listed each changed row. A row that
  // leaves the list, or that no walk listed, leaves the proof on the earlier membership. The check digests the old list
  // only when no merge advanced the proof to it and no held index names it.
  private noteCompressedMembership(
    accepted: SessionFile[],
    admitted: SessionFile[],
    replaced: readonly SessionFile[],
    rows: readonly SessionFile[],
    scope: string,
  ): void {
    const proof = this.sessionReadDiscoveryRevision;
    const walk = this.compressedWalk;
    if (!proof || !walk) return;
    const merged = new Set(rows.map((row) => row.file));
    if (!replaced.every((row) => merged.has(row.file)) || !rows.every((row) => walk.listed.has(row.file))) return;
    if (this.sessionReadProofCatalog !== accepted) {
      const index = this.sessionPageIndex;
      const named =
        index?.catalog === accepted && index.roots === scope
          ? index.discovery
          : sessionCatalogMembership(scope, accepted);
      if (proof !== named) return;
    }
    this.sessionReadProofCatalog = admitted;
  }

  // A joined row counts as a member when the walk listed it, as `acceptSessionCoverage` counts it. A row that leaves the
  // list leaves the set.
  private noteCompressedCoverage(
    admitted: readonly SessionFile[],
    replaced: readonly SessionFile[],
    rows: readonly SessionFile[],
  ): void {
    const coverage = this.membershipCoverage;
    if (!coverage) return;
    coverage.files = admitted.map((source) => source.file);
    const members = (coverage.members ??= new Set<string>()) as Set<string>;
    for (const session of replaced) members.delete(sessionCoverageMember(session));
    for (const row of rows) if (this.coveredMember(row)) members.add(sessionCoverageMember(row));
  }

  // The session rows, statistics, cache marks and outcomes of the changed rows. Every other row keeps its own.
  private noteCompressedRowFacts(
    admitted: readonly SessionFile[],
    replaced: readonly SessionFile[],
    rows: readonly SessionFile[],
  ): void {
    const now = Date.now();
    const wordingDay = railWordingDay(now);
    for (const session of replaced) {
      this.metadataStatsBySession = this.metadataStatFigures.patch(session.sessionId, null);
      this.metadataRailCaches = this.metadataCacheFigures.patch(session.sessionId, null);
      this.windows.delete(session.sessionId);
    }
    for (const [sessionId, starts] of this.glanceAt(rows, [])) this.windows.set(sessionId, starts);
    for (const row of rows) {
      const meta = this.metaFor(row);
      const statFacts = derivedTitleStats(meta);
      this.metadataStatsBySession = this.metadataStatFigures.patch(row.sessionId, {
        facts: statFacts,
        derive: (quotedAt) => sessionStatsFromFacts(statFacts, undefined, quotedAt),
      });
      const cacheFacts = derivedTitleCacheStats(meta);
      this.metadataRailCaches = this.metadataCacheFigures.patch(row.sessionId, {
        facts: cacheFacts,
        derive: () => this.noteRailMark(row.sessionId, railCacheMarkOf(cacheFacts, now)),
      });
      if (Object.hasOwn(this.parsedRailCaches, row.sessionId))
        this.metadataRailRevisions[row.sessionId] = derivedTitleCacheRevision(meta);
    }
    for (const [sessionId, outcome] of this.outcomesFor(rows)) this.sessionOutcomes.set(sessionId, outcome);
    const shown = new Set([this.showing, ...(this.hostSessions?.values() ?? [])]);
    const edges = this.sessionParentEdges(admitted).edges;
    const listed = new Map(this.sessionRows.map((row) => [row.id, row]));
    for (const row of rows)
      listed.set(row.sessionId, this.sessionRowOf(row, edges, shown.has(row.sessionId), undefined, wordingDay));
    this.sessionRows = [
      ...this.sessionRows.filter((row) => !row.persisted),
      ...admitted.map(
        (source) =>
          listed.get(source.sessionId) ??
          this.sessionRowOf(source, edges, shown.has(source.sessionId), undefined, wordingDay),
      ),
    ];
  }

  // Applies rows that waited for a refresh or selection to end. A waiting refresh merges them itself.
  private drainCompressedRows(): void {
    if (!this.compressedRowsWaiting) return;
    this.compressedRowsWaiting = false;
    if (this.pendingRefresh) return;
    this.applyCompressedRows();
  }

  // A compressed-facts refresh reuses the held catalog, and sets the `compressedRows` gauge at its end.
  private refreshCompressedFacts(): void {
    this.compressedFactsRefreshDue = true;
    this.refreshFrom('compressed-facts', true, true);
  }

  private noteCompressedRowsGauge(sessions: readonly SessionFile[]): void {
    if (!this.compressedFactsRefreshDue) return;
    this.compressedFactsRefreshDue = false;
    const rows = new Set(sessions.filter((session) => isCompressedRollout(session.file)).map((row) => row.sessionId));
    this.performanceCounters?.recordGauge('compressedRows', rows.size);
  }

  // The worker takes these offsets and entries in place of reading the whole store.
  private compressedResume(): { resume?: import('./compressedstore').CompressedLoadResume } {
    const cursor = this.compressedLoadCursor;
    if (!cursor || cursor.worker === (this.progressiveWorker.currentThreadId ?? null)) return {};
    return {
      resume: {
        consumed: cursor.consumed,
        entries: [...this.compressedFacts.values()].map(compressedEntrySeed),
        nameOnly: [...this.compressedNameOnly].filter((file) => !this.compressedFacts.has(file)),
      },
    };
  }

  // A request starts the backfill in the worker only after the first complete render.
  private compressedLoadRequest(stores: CompressedStorePaths) {
    if (this.compressedRenderSeen) this.compressedBackfillSent = true;
    return {
      kind: 'compressed-load' as const,
      stores,
      ...(this.compressedRenderSeen
        ? {
            backfill: {
              workspace: projectSpendWorkspace(this.folders(), MULTI_ROOT_SPEND_WORKSPACE_PREFIX),
              roots: [...this.repositoryScopeRoots],
              launch: this.compressedLaunch,
            },
          }
        : {}),
      ...this.compressedResume(),
    };
  }

  private noteCompressedLoad(value: import('./progressiveworker').ProgressiveValue | undefined): void {
    if (value?.kind !== 'compressed-load') return;
    for (const file of value.nameOnly ?? []) this.compressedNameOnly.add(file);
    if (value.heldNamesRecorded)
      this.performanceCounters?.recordWork?.('compressedNames:recorded', value.heldNamesRecorded);
    if (value.consumed)
      this.compressedLoadCursor = { worker: this.progressiveWorker.currentThreadId ?? null, consumed: value.consumed };
  }

  // One load or follow message, progress or final. It applies its entries to the map and runs no merge and no list post.
  // A message that carries an entry adds one to `compressedLoadPosts` and its posted bytes to
  // `compressedLoadPostedBytes`. The time of its apply raises `compressedLoadApplyMaxMs`.
  // A message of the load raises `compressedLoadWorkerHeapMB`. True when an entry changed the facts.
  private takeCompressedLoadMessage(
    value: import('./progressiveworker').ProgressiveValue | undefined,
    load: boolean,
  ): boolean {
    if (value?.kind !== 'compressed-load') return false;
    const counters = this.performanceCounters;
    const received = counters?.clockMs?.();
    const changed = this.applyCompressedEntries(value.entries, false, value);
    const applied = counters?.clockMs?.();
    if (value.entries.length) {
      counters?.recordWork('compressedLoadPosts');
      counters?.recordWork('compressedLoadPostedBytes', value.postedBytes);
    }
    if (received !== undefined && applied !== undefined) {
      this.compressedLoadApplyLongestMs = Math.max(this.compressedLoadApplyLongestMs ?? 0, applied - received);
      counters.recordGauge?.('compressedLoadApplyMaxMs', this.compressedLoadApplyLongestMs);
    }
    if (load && typeof value.workerHeapMB === 'number') {
      this.compressedLoadWorkerHeapLargestMB = Math.max(
        this.compressedLoadWorkerHeapLargestMB ?? 0,
        value.workerHeapMB,
      );
      counters?.recordGauge?.('compressedLoadWorkerHeapMB', this.compressedLoadWorkerHeapLargestMB);
    }
    return changed;
  }

  private compressedFactsChanged(afterPoll = false): void {
    this.compressedFactsRevision++;
    if (afterPoll) {
      this.compressedSnapshotOwed = true;
      return;
    }
    this.projectSpendRevision++;
    this.invalidateProjectSpendSnapshot();
  }

  private async loadCompressedFacts(stores: CompressedStorePaths): Promise<void> {
    const started = performance.now();
    this.noteCompressedDecoderMissing();
    let applied = false;
    const take = (value: import('./progressiveworker').ProgressiveValue | undefined) => {
      if (this.takeCompressedLoadMessage(value, true)) applied = true;
    };
    let cutOff = false;
    try {
      const result = await this.progressiveWorker.run(
        this.compressedLoadRequest(stores),
        this.refreshGeneration,
        new AbortController().signal,
        (progress) => take(progress.value),
      );
      cutOff = !result;
      take(result?.value);
      this.noteCompressedLoad(result?.value);
      if (!cutOff) this.performanceCounters?.recordHeap?.('compressedLoaded');
    } catch {
      // A failed load leaves the rows of this activation without stored facts.
      this.performanceCounters?.recordHeap?.('compressedLoadFailed');
    }
    if (cutOff) {
      // A worker stop cut the load off. The panel loads again at the next poll while it is visible.
      this.compressedLoadStarted = false;
      this.armCompressedFollow();
      return;
    }
    this.compressedLoadPending = false;
    this.performanceCounters?.recordWork('compressedLoadMs', Math.round(performance.now() - started));
    this.armCompressedFollow();
    this.resumeCompressedAdoptions();
    if (applied) this.refreshCompressedFacts();
    else if (!this.projectSpendBusy()) this.postProjectSpend();
  }

  // Every 10 s a visible panel lists the store and takes only the bytes appended since, so another window's adoption
  // reaches this host without a restart. A hidden panel keeps no worker and reads nothing. A visible panel polls at once
  // when the first complete render follows the load and no request has started the backfill yet.
  private armCompressedFollow(): void {
    if (this.compressedFollowTimer || this.disposed || !this.compressedStorePaths()) return;
    const backfillOwed =
      this.compressedRenderSeen && !this.compressedBackfillSent && !this.compressedLoadPending && this.anyVisible();
    this.compressedFollowTimer = setTimeout(
      () => {
        this.compressedFollowTimer = null;
        void this.followCompressedFacts();
      },
      backfillOwed ? 0 : 10_000,
    );
    this.compressedFollowTimer.unref?.();
  }

  private async followCompressedFacts(): Promise<void> {
    const stores = this.compressedStorePaths();
    if (!stores || this.disposed) return;
    if (this.compressedLoadPending && !this.compressedLoadStarted) {
      if (this.anyVisible()) this.maybeStartCompressedLoad();
      this.armCompressedFollow();
      return;
    }
    if (this.anyVisible()) {
      let applied = false;
      const take = (value: import('./progressiveworker').ProgressiveValue | undefined) => {
        if (this.takeCompressedLoadMessage(value, false)) applied = true;
      };
      try {
        const result = await this.progressiveWorker.run(
          this.compressedLoadRequest(stores),
          this.refreshGeneration,
          new AbortController().signal,
          (progress) => take(progress.value),
        );
        take(result?.value);
        this.noteCompressedLoad(result?.value);
        // A follow after a failed load can be the first final reply.
        if (result) this.performanceCounters?.recordHeap?.('compressedLoaded');
      } catch {
        // A later poll reads the same bytes again.
      }
      if (applied) this.refreshCompressedFacts();
    }
    this.armCompressedFollow();
  }

  // A delete or rename of a listed rollout is a form change when its compressed twin exists. The wake batch, the host
  // set or one stat shows the twin. The plain file must be gone, because a rename event also names a created file.
  private compressedFormChange(
    file: string,
    batched: readonly string[],
    catalog: readonly SessionFile[],
  ): SessionFile | null {
    const target = normalizeFsPath(file);
    const row = catalog.find((session) => session.agent === 'codex' && normalizeFsPath(session.file) === target);
    if (!row || !row.file.endsWith('.jsonl') || readRolloutStat(row.file)) return null;
    const twin = `${row.file}.zst`;
    const named =
      this.compressedRollouts.has(twin) || batched.some((name) => normalizeFsPath(name) === normalizeFsPath(twin));
    return named || readRolloutStat(twin) ? row : null;
  }

  // Adoptions wait for the load, the ledger and the first complete render.
  private resumeCompressedAdoptions(): void {
    if (this.compressedLoadPending || !this.compressedRenderSeen || !this.projectSpendHydrated) return;
    for (const [plain, held] of this.adoptionsUnsettled ?? [])
      if (!held.running) this.beginCompressedAdoption(plain, held.twin, held.row);
  }

  private beginCompressedAdoption(plain: string, twin: string, row: SessionFile | null): void {
    const held = this.adoptionsUnsettled.get(plain);
    if (held?.running) return;
    this.adoptionsUnsettled.set(plain, { twin, row: row ?? held?.row ?? null, running: true });
    this.derivedCacheCheckpointState.markChanged(true);
    void this.adoptCompressedTwin(plain, twin);
  }

  // Worker adoption of a twin. A settled adoption ends the retention of the plain path and lists the session again.
  private async adoptCompressedTwin(plain: string, twin: string): Promise<void> {
    const stores = this.compressedStorePaths();
    const held = this.adoptionsUnsettled.get(plain);
    if (!stores || !held) return;
    // A plain rollout that exists again keeps its facts, so its adoption has nothing to settle.
    if (readRolloutStat(plain)) {
      this.adoptionsUnsettled.delete(plain);
      this.derivedCacheCheckpointState.markChanged(true);
      return;
    }
    // The load and the ledger supply the entry and the spend record. An adoption waits for both and for the first
    // complete render, as the backfill does.
    if (this.compressedLoadPending || !this.compressedRenderSeen || !this.projectSpendHydrated) {
      held.running = false;
      return;
    }
    // A current adopted entry already holds these facts. Another adoption can only fail it.
    const stored = this.compressedFacts.get(twin);
    const twinStat = readRolloutStat(twin);
    if (stored?.adopted && twinStat && stored.size === twinStat.size && stored.mtimeMs === twinStat.mtimeMs) {
      this.adoptionsUnsettled.delete(plain);
      this.derivedCacheCheckpointState.markChanged(true);
      this.compressedFactsRefreshDue = true;
      this.refreshFrom('compressed-facts', true);
      return;
    }
    const title = this.titles.get(plain);
    // The plain file can be gone, so the twin's directory supplies the physical path of the ledger's key.
    const plainKey = compressedPairKey(twin);
    const spend = [...this.projectSpendVisibleFiles, ...this.projectSpendFiles].find(
      (record) => normalizeSpendFile(record.file) === plainKey && record.complete !== false,
    );
    const result = await this.progressiveWorker
      .run(
        {
          kind: 'compressed-adopt',
          adoption: {
            twin,
            plain,
            plainMtimeMs: held.row?.mtimeMs ?? spend?.mtimeMs ?? title?.mtimeMs ?? -1,
            title,
            opening: this.codexMetas.peek(plain),
            spend,
          },
          stores,
        },
        this.refreshGeneration,
        new AbortController().signal,
      )
      .catch(() => null);
    const value = result?.value;
    if (value?.kind === 'compressed-adopt') {
      if (value.writeBytes) this.performanceCounters?.recordWork('compressedStoreWriteBytes', value.writeBytes);
      if (value.fullBytes) this.performanceCounters?.recordWork('compressedFactsFullBytes', value.fullBytes);
      if (value.postedBytes) this.performanceCounters?.recordWork('compressedFactsPostedBytes', value.postedBytes);
    }
    // An adoption settles only with its entry on disk. Until then the plain path stays retained and a later walk retries.
    if (value?.kind !== 'compressed-adopt' || !value.durable) {
      held.running = false;
      return;
    }
    this.applyCompressedEntries([value.entry]);
    if (!value.adopted) {
      this.titles.delete(plain);
      this.noteChangedSession(plain);
      this.carriedNames.delete(plain);
    }
    // The walk of the refresh below trims the opening of a failed adoption, because the path is no longer retained.
    this.adoptionsUnsettled.delete(plain);
    this.derivedCacheCheckpointState.markChanged(true);
    this.compressedFactsRefreshDue = true;
    this.refreshFrom('compressed-facts', true);
  }

  // The session rows a walk gives for compressed rollouts: the row of an unsettled adoption, and each entry with facts
  // whose plain twin the walk does not list. A complete walk drops an entry whose paths are both absent or out of scope.
  private compressedRowsOf(
    listing: ReturnType<typeof codexSessionFiles>,
    inFolders: (cwd: string) => boolean,
  ): SessionFile[] {
    const out: SessionFile[] = [];
    const walked = new Set(listing.walked);
    const listed = new Set(listing.enumeration.compressed ?? []);
    const complete = listing.enumeration.status === 'complete';
    this.compressedWalk = { walked, listed, complete, inFolders };
    this.compressedRowsDirty = null;
    this.compressedRowsHeld?.clear();
    if (complete) {
      for (const row of this.catalog?.sessions ?? []) {
        if (row.agent !== 'codex' || !row.file.endsWith('.jsonl') || walked.has(row.file)) continue;
        const twin = `${row.file}.zst`;
        if (!listed.has(twin)) continue;
        // A new compression of a resumed rollout replaces the twin, so an entry of another revision adopts again.
        const entry = this.compressedFacts.get(twin);
        const stat = entry ? readRolloutStat(twin) : null;
        if (!entry || (stat && (entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs)))
          this.beginCompressedAdoption(row.file, twin, row);
      }
      for (const [plain, held] of this.adoptionsUnsettled)
        if (!held.running) this.beginCompressedAdoption(plain, held.twin, held.row);
    }
    for (const [plain, held] of this.adoptionsUnsettled) {
      if (!walked.has(plain) && held.row) out.push(held.row);
    }
    for (const [twin, entry] of this.compressedFacts) {
      const plain = twin.replace(/\.zst$/, '');
      if (!walked.has(plain) && complete && !listed.has(twin)) {
        this.compressedFacts.delete(twin);
        this.performanceCounters?.recordGauge?.('compressedFactsEntries', this.compressedFacts.size);
        this.compressedFactsChanged();
        continue;
      }
      const opening = entry.opening;
      if (opening?.cwd && !inFolders(opening.cwd)) {
        this.compressedFacts.delete(twin);
        this.performanceCounters?.recordGauge?.('compressedFactsEntries', this.compressedFacts.size);
        this.compressedFactsChanged();
        continue;
      }
      const row = this.compressedRowOf(twin, entry, walked);
      if (!row) continue;
      out.push(row);
      this.compressedRowsHeld?.set(twin, row);
    }
    return out;
  }

  // The row of one compressed entry, or null when the entry gives none.
  private compressedRowOf(twin: string, entry: CompressedFactDisplay, walked: ReadonlySet<string>): SessionFile | null {
    const plain = twin.replace(/\.zst$/, '');
    const opening = entry.opening;
    if (entry.adoptionFailed || entry.nameOnly || walked.has(plain) || !opening?.cwd || isHiddenThread(opening))
      return null;
    if (this.adoptionsUnsettled.has(plain)) return null;
    const stat = readRolloutStat(twin);
    if (!stat?.isFile || !entry.threadId) return null;
    // Before the first complete render, an entry lists only at the saved revision of its file. A file replaced at the
    // same path waits for that render, as the backfill does. An unreadable mark carries the stat of the file that failed
    // to decode. Its entry waits too.
    if (
      !this.compressedRenderSeen &&
      (entry.unreadable || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs)
    ) {
      (this.compressedRowsAtRender ??= new Set()).add(twin);
      return null;
    }
    return {
      agent: 'codex',
      file: twin,
      sessionId: entry.threadId,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      cwd: opening.cwd,
      ...(stat.dev === undefined ? {} : { dev: stat.dev }),
      ...(stat.ino === undefined ? {} : { ino: stat.ino }),
      agentRun: isAgentRun(opening),
    };
  }

  // A batch joins the held catalog without a walk.
  private withCompressedFactRows(held: SessionFile[]): SessionFile[] {
    const dirty = this.compressedRowsDirty;
    const walk = this.compressedWalk;
    if (!dirty?.size || !walk) return held;
    const { rows, added } = this.takeCompressedRows(dirty, walk);
    const out = [...held.filter((session) => !(isCompressedRollout(session.file) && dirty.has(session.file))), ...rows];
    // A row that joins between discovery replies needs its source now, or its cost waits for the next complete reply.
    if (added && this.claudeChildrenDiscovered)
      this.updateSessionSpendSources(
        out.filter((session) => session.agent === 'codex'),
        out,
      );
    return out;
  }

  // The rows of the entries that changed since the last list. Only these entries stat their file. `added` says whether
  // the host held no row for one of the entries.
  private takeCompressedRows(
    dirty: ReadonlySet<string>,
    walk: NonNullable<typeof this.compressedWalk>,
  ): { rows: SessionFile[]; added: boolean } {
    this.compressedRowsDirty = null;
    const rows: SessionFile[] = [];
    let added = false;
    for (const twin of dirty) {
      added ||= !this.compressedRowsHeld.has(twin);
      this.compressedRowsHeld.delete(twin);
      const entry = this.compressedFacts.get(twin);
      if (!entry || (entry.opening?.cwd && !walk.inFolders(entry.opening.cwd))) continue;
      const row = this.compressedRowOf(twin, entry, walk.walked);
      if (!row) continue;
      rows.push(row);
      this.compressedRowsHeld.set(twin, row);
      // A row that joins while a complete reply waits counts as answered, so accepting that reply records no mismatch.
      this.discoveryComplete?.files.add(row.file);
      this.discoveryComplete?.revisions?.set(row.file, { ...row });
      if (!this.enumeratedAmbiguousIds?.has(row.sessionId)) this.enumeratedMembers?.add(sessionCoverageMember(row));
    }
    return { rows, added };
  }

  // Each discovery reply holds only the parents it was sent, and no compressed rollout is sent. The compressed rows
  // of the last list join it. A plain row of the same rollout wins.
  private withHeldCompressedRows(sessions: SessionFile[]): SessionFile[] {
    if (!this.compressedRowsHeld?.size) return sessions;
    const listed = new Set(sessions.map((session) => session.file));
    return [
      ...sessions,
      ...[...this.compressedRowsHeld.values()].filter(
        (row) => !listed.has(row.file) && !listed.has(row.file.replace(/\.zst$/, '')),
      ),
    ];
  }

  private compressedTitleOf(file: string): DerivedTitleEntry | undefined {
    if (!isCompressedRollout(file)) return undefined;
    const entry = this.compressedFacts?.get(file);
    return entry?.title && compressedTitleCurrent(entry) ? entry.title : undefined;
  }

  // A row whose stored title is out of version, or dropped for size, shows the name it carries.
  private compressedCarriedNameOf(file: string): CarriedName | undefined {
    if (!isCompressedRollout(file)) return undefined;
    const entry = this.compressedFacts?.get(file);
    if (!entry) return undefined;
    if (entry.title && !compressedTitleCurrent(entry))
      return { label: entry.title.label, fullLabel: entry.title.fullLabel };
    return entry.carriedName;
  }

  private titleEntryOf(file: string): DerivedTitleEntry | undefined {
    return this.titles.get(file) ?? this.compressedTitleOf(file);
  }

  // For a thread with a compressed entry, the shown record is the largest complete total. The ledger itself holds no
  // compressed record.
  private compressedSpendPick(files: readonly SpendFileIndex[], now = Date.now()): readonly SpendRecordView[] {
    if (!this.compressedFacts?.size) return files;
    const metasRevision = this.codexMetas.revision;
    const held = this.compressedSpendPicks.get(files);
    if (
      held?.revision === this.compressedFactsRevision &&
      held.spend === this.projectSpendRevision &&
      held.metas === metasRevision &&
      now >= held.pricedAt &&
      now < held.pricingUntil
    )
      return held.picked;
    const candidates = [...this.compressedFacts.values()].flatMap((entry) =>
      entry.spend
        ? [
            {
              pairKey: entry.pairKey,
              threadId: entry.threadId ?? null,
              spend: entry.spend,
              complete: entry.complete === true,
            },
          ]
        : [],
    );
    // The cache keys openings by the walk's raw path, and a spend record names its file by the canonical path. Both sides
    // go through the physical directory, so a directory alias reaches the same key.
    const sessionIds = new Map<string, string>();
    const directories = new Map<string, string>();
    for (const file of this.codexMetas.keys()) {
      const sessionId = this.codexMetas.peek(file)?.sessionId;
      if (sessionId) sessionIds.set(compressedPairKey(file, directories), sessionId);
    }
    const picked = compressedSpendDisplayFiles(
      files,
      candidates,
      (file) => sessionIds.get(compressedPairKey(file, directories)) ?? null,
      now,
    );
    this.compressedSpendPicks.set(files, {
      revision: this.compressedFactsRevision,
      spend: this.projectSpendRevision,
      metas: metasRevision,
      pricedAt: now,
      pricingUntil: publicPricingValidUntil(now),
      picked,
    });
    return picked;
  }

  // Start delivery to every host before awaiting completion to preserve message call order.
  private async post(message: unknown, measured?: (serializedBytes: number | null) => void): Promise<void> {
    await Promise.all(
      this.hosts.map((host) => {
        const item = message as { type?: unknown };
        return item.type === 'usage'
          ? this.sendToHost(
              host,
              {
                ...item,
                usage: this.usagePayloadForSession(this.hostSessions?.get(host) ?? this.showing, host.webview),
              },
              measured,
            )
          : this.sendToHost(host, message, measured);
      }),
    );
  }

  private sendToHost(
    host: PanelHost,
    message: unknown,
    measured?: (serializedBytes: number | null) => void,
  ): Thenable<boolean> {
    const type = (message as { type?: unknown })?.type;
    let readerDocument = false;
    if (type === 'readerDocument') {
      const page = this.readerPages?.get(host);
      const challenge = message as { readerPageId?: unknown; documentId?: unknown; challenge?: unknown };
      readerDocument =
        !this.disposed &&
        this.hosts.includes(host) &&
        page?.pending !== undefined &&
        page.id === challenge.readerPageId &&
        page.pending.documentId === challenge.documentId &&
        page.pending.challenge === challenge.challenge;
      if (!readerDocument) return Promise.resolve(false);
    }
    if (!this.readyHosts.has(host) && type !== 'requestPromptRecovery' && type !== 'health' && !readerDocument) {
      return Promise.resolve(false);
    }
    const kind = typeof type === 'string' ? type : 'unknown';
    // Post before measuring the message. Serialize only message kinds with a byte budget.
    // Count other message kinds without byte measurements.
    const post = () => host.webview.postMessage(message);
    const posted = timedHostStep(this.performanceCounters, `webviewPost:${kind}`, post);
    const budget = messageByteBudget(kind);
    const measuring = budget === null ? 0 : this.health?.begin('serialize');
    const serializedBytes = budget === null ? null : serializedMessageBytes(message);
    if (measuring) this.health?.settle(measuring);
    this.performanceCounters.recordMessage(kind, serializedBytes, host);
    measured?.(serializedBytes);
    if (kind === 'render' && serializedBytes !== null) {
      this.renderPostsMeasured = (this.renderPostsMeasured ?? 0) + 1;
      // Each field serializes again, so only a sample of the posts measures them.
      if (this.renderPostsMeasured % 16 === 1) {
        this.performanceCounters.recordWork('renderPostBytes:sampled');
        for (const field of ['cards', 'hidden', 'comments', 'usage']) {
          const value = (message as Record<string, unknown>)[field];
          const bytes = value === undefined ? null : serializedMessageBytes(value);
          if (bytes !== null) this.performanceCounters.recordWork(`renderPostBytes:${field}`, bytes);
        }
      }
    }
    if (serializedBytes !== null && budget !== null && serializedBytes > budget) {
      // Log each budget breach when diagnostics are enabled. Warn once per message kind with its largest field sizes.
      if (this.diagnostics.enabled()) {
        this.diagnostics.log('budgetBreach', { kind, bytes: serializedBytes, budgetBytes: budget });
      }
      if (!this.warnedMessageBudgets.has(kind)) {
        this.warnedMessageBudgets.add(kind);
        this.performanceOutput ??= vscode.window.createOutputChannel('Arc');
        // Exclude session list fields because render and session list measurements already serialize them.
        const excludesRail = kind === 'render' || kind === 'rail';
        const excludes = excludesRail ? new Set(['rail']) : undefined;
        const fields = messageFieldBytes(message, excludes)
          .slice(0, 3)
          .map((field) => `${field.field} ${field.bytes} bytes`)
          .join(', ');
        const fieldLabel = excludesRail ? 'Largest non-rail fields' : 'Largest fields';
        this.performanceOutput.appendLine(
          `${kind} message is ${serializedBytes} bytes, above its ${budget}-byte budget. ${fieldLabel}: ${fields}.`,
        );
      }
    }
    return posted;
  }

  // Build the usage status bar with the current clock so reading ages and reset times stay current.
  private usagePayload(webview?: vscode.Webview): unknown {
    const state = this.composerState(webview);
    return this.usagePayloadFromState(state);
  }

  private usagePayloadForSession(session: string | null, webview?: vscode.Webview): unknown {
    const state = this.composerStateFor(session, webview);
    return this.usagePayloadFromState(state);
  }

  private usagePayloadFromState(state: ComposerState | null): unknown {
    // Build menus from the same prompt box state as their controls and include them in the payload.
    // Only provisional drafts receive an agent menu.
    const menus: Record<string, unknown> = {};
    if (state) {
      for (const control of ['agent', 'model', 'effort', 'askmode', 'mcp']) {
        const menu = pickMenu(control, state);
        if (menu) {
          menus[control] = menu;
        }
      }
    }
    return {
      bar: usageBar(this.usage, Date.now(), this.usageRefresh, this.claudeTier),
      composer: composerView(state),
      menus,
      launcher: sessionLauncherView(
        state,
        this.recentProfiles,
        this.models,
        this.pinnedSetups,
        this.launcherDefaults?.(),
        this.pendingModels,
        this.setupOwner,
      ),
    };
  }

  // Build prompt box state for the selected session, or the first shown row when no session is selected.
  private composerState(webview?: vscode.Webview): ComposerState | null {
    if (!this.repositoryScopeReady) {
      return null;
    }
    const row = this.showing ? this.rowForSession(this.showing) : this.sessionRows.find((s) => s.shown);
    return row ? this.stateForRow(row, webview) : null;
  }

  private composerStateFor(session: string | null, webview?: vscode.Webview): ComposerState | null {
    if (!this.repositoryScopeReady) {
      return null;
    }
    const row = session ? this.rowForSession(session) : this.sessionRows.find((s) => s.shown);
    return row ? this.stateForRow(row, webview) : null;
  }

  // Build prompt box state for a specified session, including sessions outside the current view.
  // `acrossScopeMove` also admits a session that `admittedAcrossScopeMove` keeps through a repository scope change.
  private stateFor(session: string, acrossScopeMove = false): ComposerState | null {
    if (!this.newDrafts[session] && this.enumeratedAmbiguousIds?.has(session)) return null;
    if (
      this.membershipCoverage &&
      !this.newDrafts[session] &&
      (!this.awaitingSessionRecords[session] ||
        this.authoritativeCatalog?.some((source) => source.sessionId === session)) &&
      this.membershipOf(session) !== 'present' &&
      !(acrossScopeMove && this.admittedAcrossScopeMove(session))
    )
      return null;
    if (!this.repositoryScopeReady) {
      return null;
    }
    const row = this.rowForSession(session);
    return row ? this.stateForRow(row) : null;
  }

  // A repository scope change keeps the accepted catalog under the previous roots until a walk under the new roots is
  // accepted, and a busy host can take tens of seconds to finish that walk. A prompt box send still reaches a session that
  // the previous catalog admitted, when its recorded working directory is inside the current roots.
  private admittedAcrossScopeMove(sessionId: string): boolean {
    const accepted = this.authoritativeCatalogScope;
    if (
      !this.repositoryScopeReady ||
      accepted === undefined ||
      accepted === JSON.stringify(this.repositoryScopeRoots ?? [])
    )
      return false;
    const catalog = this.authoritativeCatalog ?? [];
    const matches = catalog.filter((source) => source.sessionId === sessionId);
    if (matches.length !== 1 || !matches[0].cwd || !isInside(matches[0].cwd, this.repositoryScopeRoots)) return false;
    // Delivery reads its working directory from the latest walk, so a walk under the current roots must hold the same
    // source. Before that walk, a same-ID source under an added root is still unread.
    const walk = this.walkedCatalog;
    if (walk?.scope !== JSON.stringify(this.repositoryScopeRoots ?? [])) return false;
    const walked = walk.sessions.filter((source) => source.sessionId === sessionId);
    if (walked.length !== 1 || sessionCoverageMember(walked[0]) !== sessionCoverageMember(matches[0])) return false;
    return (
      sessionPresence(
        this.membershipCoverage,
        { domain: 'admitted', scope: accepted, revision: String(this.coverageRevision) },
        { sessionId },
        catalog,
      ) === 'present'
    );
  }

  // Name why `stateFor` refused a send. Membership that discovery has not settled asks the reader to send again.
  private sendRefusalFor(session: string): SendRefusal {
    if (!this.repositoryScopeReady) return 'loading';
    if (this.enumeratedAmbiguousIds?.has(session)) return 'unavailable';
    return this.membershipOf(session) === 'unknown' ? 'loading' : 'unavailable';
  }

  private rowForSession(session: string): { id: string; label: string; agentKey: AgentKind } | null {
    const recorded = this.sessionRows.find((row) => row.id === session);
    if (recorded) {
      return recorded;
    }
    const draft = Object.prototype.hasOwnProperty.call(this.newDrafts, session) ? this.newDrafts[session] : undefined;
    if (draft && isInside(draft.cwd, this.repositoryScopeRoots)) {
      return (
        syntheticDraftRows([
          {
            draftId: draft.draftId,
            createdAt: draft.createdAt,
            agent: AGENT_NAMES[draft.profile.agent],
            agentKey: draft.profile.agent,
          },
        ])[0] ?? null
      );
    }
    const awaiting = Object.prototype.hasOwnProperty.call(this.awaitingSessionRecords, session)
      ? this.awaitingSessionRecords[session]
      : undefined;
    if (!awaiting || awaiting.cwd === null || !isInside(awaiting.cwd, this.repositoryScopeRoots)) {
      return null;
    }
    return (
      syntheticDraftRows([
        {
          draftId: awaiting.sessionId,
          createdAt: awaiting.createdAt,
          agent: AGENT_NAMES[awaiting.agent],
          agentKey: awaiting.agent,
        },
      ])[0] ?? null
    );
  }

  private panelSession(session: string, host?: PanelHost): string {
    const resolved = resolveSessionAlias(this.sessionAliases, session);
    const route = host ? this.clearRoutes?.get(resolved) : null;
    return route && host && route.hosts.has(host) ? route.successor : resolved;
  }

  private cwdForSession(agent: string, sessionId: string): string | null {
    return this.ownCwdForSession(agent, sessionId) ?? this.folders()[0] ?? null;
  }

  // Resolve the session's working directory without a workspace-folder fallback.
  // Claude skill lists use this directory to avoid displaying another project's skills.
  private ownCwdForSession(agent: string, sessionId: string): string | null {
    const session = this.catalog?.sessions.find(
      (candidate) => candidate.agent === agent && candidate.sessionId === sessionId,
    );
    return session?.cwd ?? this.newDrafts[sessionId]?.cwd ?? this.awaitingSessionRecords[sessionId]?.cwd ?? null;
  }

  private recordedCwdForSession(agent: string, sessionId: string): string | null {
    const session = this.catalog?.sessions.find(
      (candidate) => candidate.agent === agent && candidate.sessionId === sessionId,
    );
    return session?.cwd ?? null;
  }

  // Preserve published command paths and add available Claude skill definition paths.
  // Search project skills before Claude's configured home when a command has no published path.
  // Cache lookup results by session directory and command name, including missing definitions.
  private claudeCommandsFor(cwd: string | null, session?: string): PromptEntry[] {
    const commands = [
      ...this.commandsFor('claude', cwd),
      ...(session ? (this.sessionCommandLists?.[session] ?? []) : []),
    ];
    if (commands.length === 0) {
      return commands;
    }
    return commands.map((command) => {
      if (command.path) {
        return command;
      }
      const key = JSON.stringify([cwd, command.name]);
      let found = this.claudeSkillPaths.get(key);
      if (found === undefined) {
        found = claudeSkillPath(command.name, cwd);
        this.claudeSkillPaths.set(key, found);
      }
      return found ? { ...command, path: found } : command;
    });
  }

  private stateForRow(
    row: { id: string; label: string; agentKey: AgentKind },
    webview?: vscode.Webview,
  ): ComposerState {
    const runtime = this.composerRuntime?.get(row.id) ?? null;
    const pick = sessionSettings(this.picks, row.id);
    const newDraft = this.newDrafts[row.id] ?? null;
    // Render the frozen draft profile that `send` supplies to the child-launch callback.
    const profile = newDraft?.profile ?? null;
    const permissionMode = storedAskValue(
      row.agentKey,
      profile?.permissionMode ?? pick.permissionMode,
      this.askLevels[row.agentKey],
    );
    const claudeCwd = row.agentKey === 'claude' ? this.ownCwdForSession(row.agentKey, row.id) : null;
    return {
      agent: row.agentKey,
      profile,
      sessionId: row.id,
      origin: this.sessionOrigins[row.id] ?? null,
      draft: this.drafts[row.id] ?? '',
      onScreen: this.boxText[row.id] ?? this.drafts[row.id] ?? '',
      assets: this.promptAssets(row.id),
      assetPreviews: webview ? this.assetPreviews(row.id, webview) : {},
      notice: this.attachmentNotices[row.id] ?? null,
      queued: this.queues[row.id] ?? [],
      draftCommentIds: this.draftCommentIds[row.id] ?? [],
      queueHandoffs: this.queueHandoffs,
      history: promptHistory(this.promptsBySession.get(row.id) ?? [], this.sentPrompts[row.id] ?? []),
      running: sessionRunning([...this.running], row.agentKey, row.id),
      clearing: this.clearSettlements?.has(row.id) ?? false,
      comments: this.saved.comments,
      session: row.label,
      models: this.models[row.agentKey] ?? [],
      modelLabels: this.modelLabels,
      defaults: this.defaultContext?.(
        row.agentKey,
        this.cwdForSession(row.agentKey, row.id),
        profile?.model ?? pick.selectedModel,
      ),
      // Claude commands include skill paths resolved for this working directory. Codex supplies paths in its catalog.
      commands:
        row.agentKey === 'claude'
          ? this.claudeCommandsFor(claudeCwd, row.id)
          : [
              ...this.commandsFor(row.agentKey, this.ownCwdForSession(row.agentKey, row.id)),
              ...(this.sessionCommandLists?.[row.id] ?? []),
            ],
      // Null means no Claude skill list has arrived. A reported empty list remains distinct from that fallback.
      claudeSkills:
        row.agentKey === 'claude'
          ? claudeCwd
            ? (this.skillLists[normalizeWorkspace(claudeCwd)]?.concat(
                (this.sessionCommandLists?.[row.id] ?? []).map((command) => command.name),
              ) ?? null)
            : null
          : null,
      mcpServers: this.mcpServers[row.id] ?? [],
      settings: {
        ...pick,
        confirmedModel: runtime?.confirmedModel ?? null,
        confirmedModelAttachment: runtime?.confirmedModelAttachment ?? null,
        confirmedEffort: runtime?.confirmedEffort ?? null,
        confirmedServiceTier: runtime?.confirmedServiceTier ?? null,
        confirmedProvider: runtime?.confirmedProvider ?? null,
        confirmedSpeed: runtime?.confirmedSpeed ?? null,
      },
      askMode: permissionMode,
      effectiveMode: this.codexEffectiveModes?.[row.id] ?? null,
      effectivePermissionMode: this.claudeEffectiveModes?.[row.id] ?? null,
      // Draw context only when the accepted runtime includes a model window size.
      contextGeneration: this.contextGenerations?.get(row.id) ?? 0,
      context: runtime?.context?.window ? { used: runtime.context.tokens, max: runtime.context.window } : null,
      remoteControl: this.remoteControl?.get(row.id) ?? null,
      // The accepted runtime supplies estimated next-turn cost, retaining compaction precedence.
      nextTurn: runtime?.nextTurn ?? null,
      // Pending live activity for this session, projected into cards by `composerview.ts`.
      live: this.live[row.id] ?? [],
      // A held compaction press already has its card, and a failed one keeps its notice, so it hides the automatic card.
      automaticCompaction: (this.live[row.id] ?? []).some((press) => press.kind === 'compact')
        ? null
        : (this.automaticCompactions?.get(row.id) ?? null),
      asks: this.asks.filter((entry) => entry.session === row.id).map((entry) => entry.ask),
    };
  }

  // Update account figures without reading transcripts.
  public setUsage(usage: AgentUsage[]): void {
    this.usage = usage;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Update the Claude plan name without changing saved usage. An unchanged tier posts nothing.
  public setClaudeTier(tier: string): void {
    if (tier === this.claudeTier) {
      return;
    }
    this.claudeTier = tier;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public setUsageRefresh(refresh: UsageRefresh): void {
    this.usageRefresh = refresh;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Update permission levels through the account and composer payload.
  public setAskLevels(levels: Record<string, string>): void {
    this.askLevels = levels;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public setCodexEffectiveMode(session: string, mode: CodexEffectiveMode): void {
    this.codexEffectiveModes[session] = mode;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public setClaudeEffectiveMode(session: string, mode: string): void {
    this.claudeEffectiveModes[session] = mode;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public clearEffectiveModes(agent: AgentKind, sessions: readonly string[]): void {
    const modes = agent === 'codex' ? this.codexEffectiveModes : this.claudeEffectiveModes;
    for (const session of sessions) {
      delete modes[session];
    }
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Update request forms and affected session-list statuses without reading transcripts.
  public setAsks(asks: readonly { session: string; ask: Ask }[]): void {
    const next = asks.map((entry) => ({ session: entry.session, ask: entry.ask }));
    if (JSON.stringify(next) === JSON.stringify(this.asks)) {
      return;
    }
    this.asks = next;
    void this.post({ type: 'usage', usage: this.usagePayload() });
    this.postRail(true, 'setAsks');
  }

  // Replace model catalogs and their pending state, then refresh the panel. Each agent's catalog
  // is this run's answer, or the saved one until the answer arrives. Codex's own saved list names
  // the Codex models neither holds. New display names redraw the drawn cards and the session list
  // once, from held turns and held figures.
  public setModels(
    models: Record<string, ModelChoice[]>,
    pending: readonly string[] = [],
    codexCached: readonly ListedModel[] = [],
  ): void {
    this.models = models;
    this.pendingModels = pending;
    const lists = [...Object.values(models), codexCached];
    const held = this.modelLabelLists ?? [];
    let renamed = false;
    if (lists.length !== held.length || lists.some((list, at) => list !== held[at])) {
      this.modelLabelLists = lists;
      const labels = modelLabels(lists);
      renamed = !sameModelLabels(labels, this.modelLabels ?? new Map());
      if (renamed) this.modelLabels = labels;
    }
    this.refreshFrom('models', false, true);
    if (renamed) this.redrawModelNames();
  }

  // Redraw the drawn turn cards and the session list with new model display names. Both draw
  // from held turns and held figures, so the redraw reads no file and lists no session.
  private redrawModelNames(): void {
    this.postRail(true, 'redrawModelNames', undefined, false);
    if (!this.cards?.length) return;
    this.redrawCompactionNames();
    const turns = new Map<string, Turn>();
    for (const card of this.cards) {
      if (card.kind !== 'turn') continue;
      const newest = this.newestBySession.get(card.sessionId);
      const recorded = newest && turnKey(newest) === card.key ? newest : this.turnsByKey.get(card.key);
      if (recorded) turns.set(card.key, recorded);
    }
    if (!turns.size) return;
    let held: ReturnType<typeof this.dispatchedTurnCosts> | undefined;
    const expiryFacts = this.cardLifetimeFigures().cacheExpiryFacts;
    const now = Date.now();
    const childCosts = this.childExpiryCosts(
      [...this.turnsByKey.values(), ...this.newestBySession.values()],
      expiryFacts,
      now,
    );
    this.postRedrawnCards(turns, () => (held ??= this.dispatchedTurnCosts()), expiryFacts, childCosts, now);
  }

  private redrawCompactionNames(): void {
    const now = Date.now();
    const changed: RenderCard[] = [];
    this.cards.forEach((previous, index) => {
      const compaction = previous.kind === 'compaction' ? this.compactionsByCard?.get(previous.key) : undefined;
      if (!compaction) return;
      const card = { ...previous, ...this.renderCompactionCard(compaction, previous.sessionTitle ?? '', now) };
      this.cards[index] = card;
      changed.push(card);
    });
    if (!changed.length) return;
    const light = isLightColourTheme();
    for (const host of this.hosts) {
      void this.sendToHost(host, { type: 'activity', cards: this.themedFor(changed, host.webview, light) });
    }
  }

  // Compaction cards carry the session title used by grouping.
  private renderCompactionCard(
    c: Compaction,
    title: string,
    now: number,
  ): RenderCard & { at: number; preparesTurnId?: string } {
    const card = toCompactionCard(c, now, this.modelLabels);
    card.sessionTitle = title;
    return { ...card, summaryHtml: renderRichMarkdown(c.summary), at: c.at, preparesTurnId: c.preparesTurnId };
  }

  // Update MCP server readings for each draft or session.
  public setMcpServers(servers: Record<string, McpServer[]>): void {
    this.mcpServers = servers;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Which model and effort the reader picked for each session.
  public setPicks(picks: SessionSettingBook): void {
    const drafts = Object.fromEntries(
      Object.keys(this.newDrafts).flatMap((session) => (this.picks[session] ? [[session, this.picks[session]]] : [])),
    );
    this.picks = { ...picks, ...drafts };
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public setRecentProfiles(profiles: readonly SessionProfile[]): void {
    this.recentProfiles = profiles.map((profile) => ({ ...profile }));
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public setSetupProject(
    project: string | null,
    owner: string,
    entry?: { pins: PinnedSetup[]; recents: SessionProfile[] },
  ): void {
    this.setupProject = project;
    this.setupOwner = owner;
    this.pinnedSetups = entry?.pins ?? [];
    this.recentProfiles = entry?.recents ?? [];
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public setPinnedSetups(stored: unknown): void {
    this.pinnedSetups = normalizePinnedSetups(stored);
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  public pinSetup(request: PinSetupRequest, host?: PanelHost): Promise<boolean> {
    return this.changePinnedSetups({ kind: 'pin', request, host });
  }

  public unpinSetup(id: string): Promise<boolean> {
    return this.changePinnedSetups({ kind: 'unpin', id });
  }

  private changePinnedSetups(
    change: { kind: 'pin'; request: PinSetupRequest; host?: PanelHost } | { kind: 'unpin'; id: string },
  ): Promise<boolean> {
    const project = this.setupProject;
    const owner = this.setupOwner;
    const run = async (): Promise<boolean> => {
      if (owner !== this.setupOwner) return false;
      let latest: PinnedSetup[];
      try {
        latest = this.readPinnedSetups
          ? normalizePinnedSetups(await this.readPinnedSetups(project))
          : this.pinnedSetups;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`Arc: pinned setups did not change. ${reason}`);
        return false;
      }
      if (owner !== this.setupOwner) return false;
      let values: CompleteSetupValues | null = null;
      if (change.kind === 'pin') {
        const { view } = this.launcherFor(change.host, undefined, latest);
        const profile = launcherProfile(view, change.request);
        const normalized = normalizeSetupValues(profile);
        if (!normalized || (change.request.kind === 'row' && !sameValues(normalized, change.request.values))) {
          this.pinnedSetups = latest;
          void this.post({ type: 'usage', usage: this.usagePayload() });
          return false;
        }
        values = normalized;
      }
      const next = change.kind === 'pin' ? pinValues(latest, values!, crypto.randomUUID()) : unpinId(latest, change.id);
      if (!this.persistPinnedSetups) {
        this.pinnedSetups = latest;
        void this.post({ type: 'usage', usage: this.usagePayload() });
        void vscode.window.showErrorMessage('Arc: pinned setups did not change. Saving is unavailable.');
        return false;
      }
      try {
        await this.persistPinnedSetups(next, project);
      } catch (error) {
        if (owner === this.setupOwner) {
          this.pinnedSetups = latest;
          void this.post({ type: 'usage', usage: this.usagePayload() });
        }
        const reason = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`Arc: pinned setups did not change. ${reason}`);
        return false;
      }
      if (owner === this.setupOwner) {
        this.pinnedSetups = next;
        void this.post({ type: 'usage', usage: this.usagePayload() });
      }
      return true;
    };
    const next = this.pinnedSetupWrites.then(run, run);
    this.pinnedSetupWrites = next;
    return next;
  }

  private launcherFor(host?: PanelHost): {
    owner: PanelHost | undefined;
    state: ComposerState | null;
    view: ReturnType<typeof sessionLauncherView>;
  };
  private launcherFor(
    host: PanelHost | undefined,
    sourceSession: undefined,
    pinnedSetups: readonly PinnedSetup[],
  ): { owner: PanelHost | undefined; state: ComposerState | null; view: ReturnType<typeof sessionLauncherView> };
  private launcherFor(
    host: PanelHost | undefined,
    sourceSession: string,
  ): { owner: PanelHost | undefined; state: ComposerState | null; view: ReturnType<typeof sessionLauncherView> | null };
  private launcherFor(
    host?: PanelHost,
    sourceSession?: string,
    pinnedSetups: readonly PinnedSetup[] = this.pinnedSetups,
  ) {
    const owner = host ?? this.hosts.find((open) => open.active());
    const session = owner ? (this.hostSessions.get(owner) ?? this.showing) : this.showing;
    const state =
      sourceSession === undefined
        ? owner
          ? this.composerStateFor(session, owner.webview)
          : this.composerState()
        : this.stateFor(sourceSession);
    const view =
      sourceSession !== undefined && !state
        ? null
        : sessionLauncherView(
            state,
            this.recentProfiles,
            this.models,
            pinnedSetups,
            this.launcherDefaults?.(),
            this.pendingModels,
            this.setupOwner,
          );
    return { owner, state, view };
  }

  // A chosen setup creates a local draft and focuses the prompt box. Without a usable setup, open the setup menu.
  public newSession(
    request?: LauncherRequest,
    host?: PanelHost,
    ownership?: { owner?: string },
    observation?: { request: number; pending: boolean },
  ): boolean {
    if (ownership && ownership.owner !== this.setupOwner) return false;
    const { owner, state, view } = this.launcherFor(host);
    const primary = view.primary;
    const inheritsCurrent = request ? request.kind === 'row' && request.key === 'current' : primary?.key === 'current';
    if (
      inheritsCurrent &&
      state &&
      !state.settings?.selectedModel &&
      this.attachmentRecoveryPending?.(state.sessionId)
    ) {
      if (observation) observation.pending = true;
      void this.finishHandoffRecovery(
        state.sessionId,
        null,
        '',
        false,
        owner,
        { request, owner: this.setupOwner },
        false,
        observation?.request,
      );
      return true;
    }
    const profile = request
      ? launcherProfile(view, request)
      : primary
        ? launcherProfile(view, { kind: 'row', key: primary.key })
        : null;
    if (!profile) {
      const message = { type: 'openLauncher', custom: true };
      void (owner ? this.sendToHost(owner, message) : this.post(message));
      return false;
    }
    const cwd = this.folders()[0];
    if (!cwd) {
      void vscode.window.showInformationMessage('Arc: open a folder before starting a session.');
      return false;
    }
    const source = state?.sessionId ?? null;
    if (source) {
      this.abandonDraft(source, false);
    }
    const id = `${DRAFT_SESSION_PREFIX}${crypto.randomUUID()}`;
    if (owner) {
      this.hostPreviousSessions?.set(owner, this.hostSessions.get(owner) ?? this.showing ?? id);
      this.hostSessions.set(owner, id);
    }
    this.createDraft(id, cwd, source, Date.now(), profile);
    const message = { type: 'focusComposer', session: id };
    void (owner ? this.sendToHost(owner, message) : this.post(message));
    return true;
  }

  // A null key starts an empty draft from the session alone, with no source turn to return to.
  private createHandoffDraft(
    session: string,
    key: string | null,
    text: string,
    copyLabels: boolean,
    host?: PanelHost,
    readerParent: boolean = false,
  ): HandoffRefusal | null {
    const turn = key === null ? null : this.turnsByKey.get(key);
    if (key !== null && (!turn || turn.sessionId !== session)) {
      return 'turn';
    }
    const { owner, state: source, view } = this.launcherFor(host, session);
    if (!source || !view) {
      return 'source';
    }
    if (!source.settings?.selectedModel && this.attachmentRecoveryPending?.(session)) {
      void this.finishHandoffRecovery(session, key, text, copyLabels, owner, undefined, readerParent);
      return null;
    }
    const profile = launcherProfile(view, { kind: 'row', key: 'current' });
    if (!profile) {
      return 'setup';
    }
    // A draft has no recorded folder, so an empty draft started from one takes the draft's own.
    const cwd =
      this.recordedCwdForSession(source.agent, source.sessionId) ??
      (key === null ? this.ownCwdForSession(source.agent, source.sessionId) : null);
    if (!cwd) {
      return 'folder';
    }
    const id = `${DRAFT_SESSION_PREFIX}${crypto.randomUUID()}`;
    const labels = copyLabels ? labelsOf(this.saved.labels, session) : [];
    if (labels.length) {
      this.saved.labels = setSessionLabels(this.saved.labels, session, labels);
      this.saved.labels = setSessionLabels(this.saved.labels, id, labels);
    }
    if (owner) {
      this.hostPreviousSessions?.set(owner, this.hostSessions.get(owner) ?? this.showing ?? id);
      this.hostSessions.set(owner, id);
    }
    const origin = key === null ? null : { sessionId: session, turnKey: key };
    this.createDraft(id, cwd, source.sessionId, Date.now(), profile, origin, text, readerParent);
    void this.writeDrafts();
    if (labels.length) {
      void this.post({ type: 'labelsChanged', session: id });
    }
    const message = { type: 'focusComposer', session: id };
    void (owner ? this.sendToHost(owner, message) : this.post(message));
    return null;
  }

  private attachmentRecoveryPending(session: string): boolean {
    const file = this.authoritativeCatalog?.find((entry) => entry.sessionId === session)?.file;
    const checkpoint = file ? (this.cache.get(file)?.checkpoint as ClaudeForwardCheckpoint | undefined) : undefined;
    return checkpoint?.attachmentRecovery?.status === 'pending';
  }

  private async finishHandoffRecovery(
    sessionId: string,
    key: string | null,
    text: string,
    copyLabels: boolean,
    owner?: PanelHost,
    launch?: { request?: LauncherRequest; owner?: string },
    readerParent: boolean = false,
    healthRequest = 0,
  ): Promise<void> {
    const generation = this.selectionGeneration;
    const initiatingSession = owner ? this.hostSessions.get(owner) : this.showing;
    const controller = new AbortController();
    this.attachmentHandoffs.add(controller);
    let healthOutcome: HostHealthOutcome = 'rejected';
    const current = () =>
      !this.disposed &&
      !controller.signal.aborted &&
      this.selectionGeneration === generation &&
      (owner
        ? this.hosts.includes(owner) && this.hostSessions.get(owner) === initiatingSession
        : this.showing === initiatingSession);
    try {
      while (current()) {
        const source = this.authoritativeCatalog?.find((entry) => entry.sessionId === sessionId);
        if (!source) {
          void vscode.window.showInformationMessage(handoffRefusalMessage('source', key !== null));
          return;
        }
        const session = { ...source, ...this.revisionOf(source) };
        const held = this.cache.get(session.file);
        if (isCompressedRollout(session.file)) this.compressedBodyFile = session.file;
        this.dropHistoryOfOtherPath(session);
        const result = await this.progressiveWorker.run(
          { kind: 'window', input: this.progressiveInput(session), checkpoint: this.windowCheckpoint(session, held) },
          generation,
          controller.signal,
        );
        if (!current()) return;
        if (!result) {
          void vscode.window.showInformationMessage(handoffRefusalMessage('source', key !== null));
          return;
        }
        const revision = this.revisionOf(session);
        if (result.value.kind !== 'window' || !acceptsProgressiveResult(result, generation, revision)) {
          if (revision.size > session.size && onlyGrew(session, revision)) continue;
          void vscode.window.showInformationMessage(handoffRefusalMessage('source', key !== null));
          return;
        }
        const value = result.value;
        this.updateHistoryAfterAcceptedWindow(sessionId, held, result, sessionId === this.showing, session.file);
        this.carryCommitRepositories(session, held?.read.turns, value.read.turns);
        this.cache.set(session.file, {
          key: transcriptReadCacheKey(session, TRANSCRIPT_TURN_LIMIT, TRANSCRIPT_TAIL_BYTES, this.folders()),
          agentKey: value.agentKey,
          structuralKey: value.structuralKey,
          structuralAgentIds: value.structuralAgentIds,
          revision: result.revision!,
          read: value.read,
          checkpoint: value.checkpoint,
          usedAt: Date.now(),
          bytes: value.retainedBytes,
          checkpointBytes: value.checkpointBytes,
        });
        this.noteChangedSession(session.file);
        const runtime = composerRuntimeBySession(
          value.read.turns,
          currentRecordsBySession(value.read.turns, value.read.compactions).newestCompactions,
          new Map([[sessionId, value.read.lastReportedModel ?? null]]),
        ).get(sessionId);
        if (runtime) this.composerRuntime.set(sessionId, runtime);
        if (session.agent === 'codex' || !value.recoveryPending) {
          if (launch) {
            healthOutcome = this.newSession(launch.request, owner, launch) ? 'returned' : 'rejected';
            return;
          }
          const refusal = this.createHandoffDraft(sessionId, key, text, copyLabels, owner, readerParent);
          if (refusal) void vscode.window.showInformationMessage(handoffRefusalMessage(refusal, key !== null));
          return;
        }
      }
    } catch {
      healthOutcome = 'failed';
      if (current()) void vscode.window.showInformationMessage(handoffRefusalMessage('source', key !== null));
    } finally {
      controller.abort();
      this.attachmentHandoffs.delete(controller);
      if (healthRequest) this.health?.settle(healthRequest, healthOutcome);
    }
  }

  public handoffResponseLink(link: string, session: string, key: string, copyLabels: boolean): void {
    const text = responseLinkDraftText(link);
    if (!text) {
      void vscode.window.showInformationMessage('Arc: this link can no longer be sent.');
      return;
    }
    const refusal = this.createHandoffDraft(session, key, text, copyLabels);
    if (refusal) {
      void vscode.window.showInformationMessage(handoffRefusalMessage(refusal, true));
    }
  }

  // Open a labelled draft in the host that armed the native session menu.
  public newSessionWithLabels(session: string): void {
    const arm = this.detailsMenuArm;
    this.detailsMenuArm = null;
    session = this.panelSession(session, arm?.host);
    if (!arm || arm.session !== session || Date.now() - arm.at > 30_000 || !this.hosts.includes(arm.host)) {
      return;
    }
    const refusal = this.createHandoffDraft(session, null, '', true, arm.host, true);
    if (refusal) {
      void vscode.window.showInformationMessage(handoffRefusalMessage(refusal, false));
    }
  }

  private handoffSelectedText(text: string, session: string, key: string, copyLabels: boolean, host?: PanelHost): void {
    const draft = handoffDraftText(text);
    if (!draft) {
      void vscode.window.showInformationMessage('Arc: this selected text can no longer be sent.');
      return;
    }
    const refusal = this.createHandoffDraft(session, key, draft, copyLabels, host);
    if (refusal) {
      void vscode.window.showInformationMessage(handoffRefusalMessage(refusal, true));
    }
  }

  // Create local draft state from the launcher's ID and captured profile.
  public createDraft(
    draftId: string,
    cwd: string,
    sourceSession: string | null,
    createdAt: number,
    profile: SessionProfile,
    origin: DraftOrigin | null = null,
    draftText: string = '',
    readerParent: boolean = false,
  ): NewSessionDraft {
    const draft = newSessionDraft(draftId, cwd, sourceSession, createdAt, profile, origin);
    this.newDrafts[draftId] = draft;
    if (readerParent && sourceSession) {
      this.saved.readerParents = { ...this.saved.readerParents, [draftId]: sourceSession };
    }
    this.draftProfiles[draftId] = { ...profile };
    if (origin) {
      this.sessionOrigins[draftId] = { ...origin };
    }
    if (draftText) {
      this.drafts[draftId] = draftText;
    }
    this.picks = withSessionSettings(
      this.picks,
      draftId,
      sessionSettingsForProfile(
        profile,
        this.models?.[profile.agent],
        this.defaultContext?.(profile.agent, cwd, profile.model),
      ),
    );
    this.selectionGeneration++;
    this.selectionWork?.controller.abort();
    this.selectionWork = null;
    this.carrySelectionFailures(draftId);
    this.previousSelection = this.showing;
    this.showing = draftId;
    this.onSelectionChanged?.(draftId, profile.agent, draft.cwd);
    // Retry eligible account and server reads for the draft's agent.
    this.refreshUsageHandler?.(profile.agent, false, draftId, profile.agent, draft.cwd);
    this.refreshFrom('draft-created', true, true, null, true, true);
    return draft;
  }

  public abandonDraft(draftId: string, repaint: boolean = true): boolean {
    const removed = this.newDrafts[draftId];
    if (!removed) {
      return false;
    }
    // `handChanged` records reader changes. A custom launch profile alone does not retain an untouched draft.
    const next = abandonSessionDraft(
      {
        drafts: this.drafts,
        assets: this.assets,
        queues: this.queues,
        live: this.live,
        settings: this.picks,
        profiles: this.draftProfiles,
        origins: this.sessionOrigins,
        sent: this.sentPrompts,
        boxText: this.boxText,
        railOrder: this.railOrder,
        showing: this.showing,
      },
      draftId,
      this.newDrafts[draftId]?.handChanged,
      this.staging.has(draftId) || (this.fastToggles?.has(draftId) ?? false),
    );
    if (!next) {
      return false;
    }
    this.drafts = next.drafts;
    this.assets = next.assets ?? {};
    this.queues = next.queues;
    this.live = next.live;
    this.picks = next.settings;
    this.draftProfiles = next.profiles;
    this.sessionOrigins = next.origins ?? {};
    this.sentPrompts = next.sent ?? {};
    this.boxText = next.boxText ?? {};
    this.railOrder = next.railOrder;
    this.showing = next.showing;
    delete this.draftCommentIds[draftId];
    delete this.newDrafts[draftId];
    this.saved.readerParents = abandonReaderParents(this.saved.readerParents ?? {}, draftId);
    delete this.mcpServers[draftId];
    if (this.remoteControl.has(draftId) || this.remoteControlDrafts.has(draftId)) this.noteRemoteControlOff(draftId);
    this.onDraftRemoved?.(removed);
    // Remove labels for the abandoned draft so they occupy no stored session slot.
    if (labelsOf(this.saved.labels, draftId).length) {
      this.saved.labels = setSessionLabels(this.saved.labels, draftId, []);
      void this.post({ type: 'labelsChanged', session: draftId });
    }
    void this.writeDrafts();
    if (repaint) {
      this.refreshFrom('draft-removed', true);
    }
    return true;
  }

  // Remote input adopts the same draft state as the first local prompt. Local delivery retains its own acceptance boundary.
  public noteDraftSession(provisional: string, actual: string): void {
    const draft = this.newDrafts[provisional];
    if (!draft || draftStarted(this.live[provisional] ?? [])) return;
    this.adoptDraft(provisional, actual);
    this.onDraftRemoteInput?.(draft);
    this.refreshFrom('draft-started', true);
  }

  private adoptDraft(
    provisional: string,
    actual: string,
    submitted?: NewSessionDraft,
    submittedSettings?: ComposerState['settings'],
    deferredPersistence = false,
  ): void {
    const draft = submitted ?? this.newDrafts[provisional];
    if (!draft) {
      throw new Error(`session ${provisional} is not a fresh draft`);
    }
    if (this.awaitingSessionRecords[actual]) {
      throw new Error(`session ${actual} is already waiting for its record`);
    }
    const archivedIdentityMoved = this.hidden.has(provisional);
    this.saved.readerParents = remapReaderParents(this.saved.readerParents ?? {}, provisional, actual);
    const next = adoptSessionIdentity(
      {
        drafts: this.drafts,
        assets: this.assets,
        queues: this.queues,
        live: this.live,
        settings: submittedSettings ? { ...this.picks, [provisional]: submittedSettings } : this.picks,
        profiles: submitted ? { ...this.draftProfiles, [provisional]: submitted.profile } : this.draftProfiles,
        origins: this.sessionOrigins,
        sent: this.sentPrompts,
        boxText: this.boxText,
        railOrder: this.railOrder,
        showing: this.showing,
        pinned: [...this.pinnedTop],
        archived: [...this.hidden],
      },
      provisional,
      actual,
    );
    this.drafts = next.drafts;
    this.assets = next.assets ?? {};
    this.queues = next.queues;
    this.live = next.live;
    this.picks = next.settings;
    this.draftProfiles = next.profiles;
    this.sessionOrigins = next.origins ?? {};
    this.sentPrompts = next.sent ?? {};
    this.boxText = next.boxText ?? {};
    this.railOrder = next.railOrder;
    this.showing = next.showing;
    for (const [host, session] of this.hostSessions ?? []) {
      if (session === provisional) {
        this.hostSessions.set(host, actual);
      }
    }
    for (const [host, session] of this.hostPreviousSessions ?? []) {
      if (session === provisional) {
        this.hostPreviousSessions.set(host, actual);
      }
    }
    this.sessionRows = this.sessionRows.map((row) =>
      row.id === provisional
        ? { ...row, id: actual, agentKey: draft.profile.agent, agent: AGENT_NAMES[draft.profile.agent] }
        : row,
    );
    this.pinnedTop = new Set(next.pinned ?? []);
    this.hidden = new Set(next.archived ?? []);
    this.saved.pinnedTop = [...this.pinnedTop];
    this.saved.hidden = [...this.hidden];
    const draftMcp = this.mcpServers[provisional];
    if (draftMcp) {
      this.mcpServers[actual] = draftMcp;
    }
    delete this.mcpServers[provisional];
    const remoteDraft = this.remoteControlDrafts.get(provisional);
    if (remoteDraft) remoteDraft.session = actual;
    this.remoteControlDrafts.delete(provisional);
    if (this.remoteControl.has(provisional)) this.moveRemoteControl(provisional, actual);
    this.onDraftAdopted?.(provisional, actual);
    if (this.detailsMenuArm?.session === provisional) {
      this.detailsMenuArm = { ...this.detailsMenuArm, session: actual };
    }
    if (this.selectedTextMenuArm?.session === provisional) {
      this.selectedTextMenuArm = { ...this.selectedTextMenuArm, session: actual };
    }
    if (archivedIdentityMoved) {
      this.onArchivedSessionsChange?.(this.hidden);
    }
    const draftCommentIds = this.draftCommentIds[provisional];
    if (draftCommentIds?.length) {
      this.draftCommentIds[actual] = draftCommentIds;
    }
    delete this.draftCommentIds[provisional];
    // Replace the provisional ID in navigation before catalog reconciliation removes it.
    this.trail = renamePlace(this.trail, provisional, actual);
    this.awaitingSessionRecords[actual] = {
      sessionId: actual,
      createdAt: draft.createdAt,
      agent: draft.profile.agent,
      cwd: draft.cwd,
    };
    // Persist reader-started ownership after the temporary awaiting-record row disappears.
    if (!deferredPersistence) this.rememberStarted(actual);
    else {
      this.startedHere.add(actual);
      this.saved.started = [...this.startedHere].slice(-SESSION_LIMIT);
    }
    rememberSessionAlias(this.sessionAliases, provisional, actual);
    const membershipWrites = this.membershipWrites;
    const membershipWrite = membershipWrites?.get(provisional);
    if (membershipWrites && membershipWrite) {
      membershipWrites.delete(provisional);
      if (!membershipWrites.has(actual)) membershipWrites.set(actual, membershipWrite);
    }
    const notice = this.attachmentNotices[provisional];
    if (notice !== undefined) {
      delete this.attachmentNotices[provisional];
      this.attachmentNotices[actual] = notice;
    }
    if (this.staging.delete(provisional)) {
      const token = this.stagingTokens.get(provisional) ?? '';
      this.stagingTokens.delete(provisional);
      this.staging.add(actual);
      this.stagingTokens.set(actual, token);
      const operation = this.stagingOperations.get(token);
      if (operation) {
        adoptPromptAssetOperationTarget(operation, provisional, actual);
      }
      void this.post({ type: 'fileStaging', session: actual, pending: true, token });
      void this.post({ type: 'fileStaging', session: provisional, pending: false, token });
    }
    if (this.draftRevisions?.has(provisional)) {
      this.draftRevisions.set(actual, this.draftRevisions.get(provisional) ?? 0);
      this.draftRevisions.delete(provisional);
    }
    delete this.newDrafts[provisional];
    // Move labels to the actual session ID before persisting draft adoption.
    if (labelsOf(this.saved.labels, provisional).length) {
      this.saved.labels = adoptLabelSession(this.saved.labels, provisional, actual);
      void this.post({ type: 'labelsChanged', session: actual });
    }
    if (!deferredPersistence) void this.writeDrafts();
    const settings = this.picks[actual];
    if (settings && !deferredPersistence) {
      void this.onSessionSettingsAdopted?.(actual, { ...settings });
    }
  }

  // Rebuild the frozen draft with its changed profile. Child launch reads this same profile.
  private pickOnDraft(session: string, control: string, value: string): void {
    const profile = this.draftProfiles[session];
    const draft = this.newDrafts[session];
    if (!profile || !draft) {
      return;
    }
    // Reject setup changes after the first prompt starts delivery. The launch callback already holds its profile.
    if (draftStarted(this.live[session] ?? [])) {
      return;
    }
    // `draftProfileAfterPick` validates values against the available prompt settings.
    const next = draftProfileAfterPick(
      profile,
      control,
      value,
      this.models,
      this.defaultContext?.(profile.agent, draft.cwd, profile.model),
    );
    if (!next) {
      return;
    }
    const unsupported =
      next.agent !== profile.agent ? unsupportedPromptAsset(next.agent, this.assets[session] ?? []) : null;
    if (unsupported) {
      this.setAttachmentNotice(session, attachmentRefusal('unsupported', unsupported.name));
      return;
    }
    if (next.agent !== profile.agent && claudePdfOverBudget(next.agent, this.assets[session] ?? []) !== null) {
      this.setAttachmentNotice(session, attachmentRefusal('pdf-total'));
      return;
    }
    this.draftProfiles[session] = next;
    // Retain a draft after an actual setup change. Selecting the current value leaves `handChanged` unchanged.
    const changed =
      profile.agent !== next.agent ||
      profile.model !== next.model ||
      profile.effort !== next.effort ||
      profile.permissionMode !== next.permissionMode;
    // Speed belongs to Codex. A draft that moves to Claude has no speed to carry.
    const tier = next.agent === 'codex' && draft.serviceTier !== undefined ? { serviceTier: draft.serviceTier } : {};
    if (changed)
      this.newDrafts[session] = {
        ...newSessionDraft(
          draft.draftId,
          draft.cwd,
          draft.sourceSession,
          draft.createdAt,
          next,
          draft.origin,
          draft.handChanged || changed,
        ),
        ...tier,
      };
    this.picks = withSessionSettings(this.picks, session, {
      ...sessionSettingsForProfile(
        next,
        this.models[next.agent],
        this.defaultContext?.(next.agent, draft.cwd, next.model),
      ),
      ...tier,
    });
    if (changed) {
      if (this.remoteControl.has(session) || this.remoteControlDrafts.has(session)) this.noteRemoteControlOff(session);
      this.onDraftProfileChanged?.(draft);
      delete this.mcpServers[session];
      this.refreshUsageHandler?.(next.agent, false, session, next.agent, draft.cwd);
    }
    // Agent changes require a new session-list row. Other setup changes update only the composer payload.
    // Publish the composer from held state first, so the new agent's fields do not wait behind session discovery.
    if (next.agent !== profile.agent) {
      this.sessionRows = this.sessionRows.map((row) =>
        row.id === session ? { ...row, agentKey: next.agent, agent: AGENT_NAMES[next.agent] } : row,
      );
      void this.post({ type: 'usage', usage: this.usagePayload() });
      this.refreshFrom('draft-agent', true);
      return;
    }
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Replace published prompt commands for the slash menu.
  public setCommands(
    commands: Readonly<Record<string, readonly PromptEntry[]>>,
    sessions: Record<string, PromptEntry[]>,
    configurations: Record<string, string>,
  ): void {
    this.commandLists = commands;
    this.commandConfigurations = configurations;
    this.sessionCommandLists = sessions;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private commandsFor(agent: string, cwd: string | null): readonly PromptEntry[] {
    return cwd ? (this.commandLists[commandScope(agent, cwd, this.commandConfigurations[agent])] ?? []) : [];
  }

  // Replace per-directory Claude skill lists used by prompt highlighting.
  public setSkills(skills: Record<string, readonly string[]>): void {
    this.skillLists = skills;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Update running sessions by `runningKey`. An agent can run several sessions simultaneously.
  public setRunning(keys: readonly string[], hosted: readonly HostedSessionObservation[] = []): void {
    if (hosted.length) this.observeHostedSessions(hosted);
    for (const session of this.catalog?.sessions ?? []) {
      if (keys.includes(runningKey(session.agent, session.sessionId)))
        this.spendIntegrity?.promote(this.spendFilesBySession?.get(session.sessionId) ?? []);
    }
    const next = new Set(keys);
    const moved = next.size !== this.running.size || [...next].some((key) => !this.running.has(key));
    // New running keys receive a start time. Removed keys discard it before a later run.
    const now = Date.now();
    for (const key of next) {
      if (!this.runningSinceKeys.has(key)) {
        this.runningSinceKeys.set(key, now);
      }
    }
    for (const key of [...this.runningSinceKeys.keys()]) {
      if (!next.has(key)) {
        this.runningSinceKeys.delete(key);
      }
    }
    // An equal set keeps its identity, so the quiet basis of the poll stands.
    if (moved) this.running = next;
    // Running status does not confirm prompt delivery. Reconcile live activity before removing completed entries.
    this.markStartedPresses();
    this.dropSpentPresses();
    void this.post({ type: 'usage', usage: this.usagePayload() });
    // Refresh cards and the session list only when running membership changes.
    if (moved) {
      this.refreshFrom('running', true);
    }
  }

  private observeHostedSessions(hosted: readonly HostedSessionObservation[]): void {
    if (!hosted.length) return;
    this.sessionRunWitnesses ??= new Map();
    const scope = this.repositoryScope.snapshot(this.folders());
    const catalog =
      scope.ready && this.authoritativeCatalogScope === JSON.stringify(scope.roots) ? this.authoritativeCatalog : null;
    for (const observation of hosted) {
      const previous = this.sessionRunWitnesses.get(observation.key);
      let source: SessionRunWitness['source'];
      if (observation.busy && !observation.exited && (previous?.token !== observation.token || !previous.source)) {
        const matches = (catalog ?? []).filter(
          (row) =>
            runningKey(row.agent, row.sessionId) === observation.key && (!row.cwd || isInside(row.cwd, scope.roots)),
        );
        if (matches.length === 1) {
          const row = matches[0];
          const revision = this.revisionOf(row);
          if (sessionSourceAdmitted(row, revision)) source = { file: row.file, revision };
        }
      }
      this.sessionRunWitnesses.set(observation.key, observeSessionRun(previous, observation, source, Date.now()));
    }
  }

  // Record exited hosted sessions by `runningKey` and refresh their status.
  public setExited(keys: readonly string[], hosted: readonly HostedSessionObservation[] = []): void {
    if (hosted.length) this.observeHostedSessions(hosted);
    let observedExit = false;
    for (const observation of hosted) {
      if (!observation.exited || !keys.includes(observation.key)) continue;
      const witness = this.sessionRunWitnesses.get(observation.key);
      if (!witness || witness.token !== observation.token || witness.exitObserved) continue;
      const source = witness.source;
      const ended = observeSessionExit(
        witness,
        source ? this.revisionOf({ file: source.file } as SessionFile) : undefined,
        Date.now(),
      );
      this.sessionRunWitnesses.set(observation.key, ended);
      if (ended.exit) this.exitedSinceKeys.set(observation.key, ended.exit.at);
      observedExit = true;
    }
    const { exited, moved } = recordExits(this.exitedSinceKeys, this.exitedNow, keys, Date.now());
    // An equal set keeps its identity, so the quiet basis of the poll stands.
    if (exited.size !== this.exitedNow.size || [...exited].some((key) => !this.exitedNow.has(key)))
      this.exitedNow = exited;
    for (const settlement of [...(this.clearSettlements?.values() ?? [])]) {
      const agent = settlement.state.agent;
      if (keys.includes(runningKey(agent, settlement.source)) || keys.includes(runningKey(agent, settlement.session))) {
        this.cancelClearSettlement(settlement.session, 'The agent session closed before a new session opened.');
      }
    }
    if (moved || observedExit) {
      this.refreshFrom('exited', true);
    }
  }

  // Resume locally accepted work after an extension-host reload. The queue is restored in
  // the constructor, while its transcript row and the send callback arrive later. A failed
  // first attempt stays visible with its reason and is not retried on every refresh.
  private drainPendingQueues(): void {
    if (!this.onSendPrompt) {
      return;
    }
    for (const session of [...this.pendingQueueDrains]) {
      const state = this.stateFor(session);
      if (!state) {
        continue;
      }
      this.pendingQueueDrains.delete(session);
      if (!state.running) {
        this.flushQueue(session);
      }
    }
  }

  // Apply `pressesAfterRunning` to live activity using each session's current running state.
  private markStartedPresses(): void {
    const keys = [...this.running];
    for (const [session, held] of Object.entries(this.live)) {
      const agent = held[0]?.agent;
      if (!agent) {
        continue;
      }
      this.live[session] = pressesAfterRunning(held, sessionRunning(keys, agent, session));
    }
  }

  // Remove live activity completed by recorded turns, compactions, or running-state changes.
  private dropSpentPresses(): boolean {
    const now = Date.now();
    const keys = [...this.running];
    let swept = false;
    // An automatic compaction ends with its record or with the running state, like a reader compaction.
    for (const [session, automatic] of this.automaticCompactions ?? []) {
      const seen = this.newestCompactionBySession.get(session)?.at ?? null;
      if ((seen !== null && seen >= automatic.at) || !sessionRunning(keys, automatic.agent, session)) {
        this.automaticCompactions!.delete(session);
        swept = true;
      }
    }
    for (const [session, held] of Object.entries(this.live)) {
      const left = held.filter((press) => {
        // A compaction is not a turn, so the two are matched against different records.
        const seen =
          press.kind === 'compact'
            ? (this.newestCompactionBySession.get(session)?.at ?? null)
            : (this.newestBySession.get(session)?.startedAt ?? null);
        const running = sessionRunning(keys, press.agent, session);
        const acceptedRecordedTurn = selectedWindowContainsRecordedTurn(
          this.showing,
          press,
          this.newestBySession.get(session) ?? null,
        );
        const over = livePressOver(press, seen, running, now, acceptedRecordedTurn);
        if (
          over &&
          acceptedRecordedTurn &&
          press.kind === 'prompt' &&
          press.ran &&
          !press.failed &&
          !press.completed &&
          press.turnId !== undefined
        ) {
          this.reconciledResponseOwners ??= new Map();
          this.reconciledResponseOwners.set(press.turnId, session);
          if (this.reconciledResponseOwners.size > 512)
            this.reconciledResponseOwners.delete(this.reconciledResponseOwners.keys().next().value!);
        }
        return !over;
      });
      if (left.length === held.length) {
        continue;
      }
      swept = true;
      if (left.length) {
        this.live[session] = left;
      } else {
        delete this.live[session];
        this.responseSnapshots?.delete(session);
      }
    }
    return swept;
  }

  // Remove the locally answered command of turn `turnId` through `pressesAfterLocalAnswer`. Its reply shows no Composer message, because the title, the pickers and the usage figures already show what it reports.
  public noteLocalAnswer(session: string, clearFailure: string | null = null, turnId?: number): void {
    if (clearFailure) {
      this.cancelClearSettlement(session, clearFailure);
    }
    const held = this.live[session];
    if (!held?.length) {
      return;
    }
    const left = pressesAfterLocalAnswer(held, turnId);
    if (left.length === held.length) {
      return;
    }
    if (left.length) {
      this.live[session] = left;
    } else {
      delete this.live[session];
    }
    this.refreshFrom('local-answer', true);
  }

  // Transfer unfinished state to the session created by `/clear`. Completed responses remain with the source, while the successor receives an awaiting-record row.
  public noteSessionMoved(source: string, successor: string, agent: AgentKind, cwd: string | null): void {
    if (!source || !successor || source === successor) {
      return;
    }
    for (const entry of this.queues[source] ?? [])
      if (entry.origin === 'agent')
        this.recoverAgentMessage(source, entry.id, 'The session was reset before this message was delivered.');
    const snapshot = this.responseSnapshots?.get(source);
    if (snapshot) {
      const retained = new Set((this.live[source] ?? []).filter((press) => press.completed).map((press) => press.at));
      const staying = new Map([...snapshot.owners].filter(([, at]) => retained.has(at)));
      const moving = new Map([...snapshot.owners].filter(([, at]) => !retained.has(at)));
      const blocksStay = retained.has(snapshot.at);
      if (staying.size || blocksStay)
        this.responseSnapshots.set(source, {
          ...snapshot,
          owners: staying,
          blocks: blocksStay ? snapshot.blocks : new Map(),
        });
      else this.responseSnapshots.delete(source);
      if (moving.size || !blocksStay)
        this.responseSnapshots.set(successor, {
          ...snapshot,
          owners: moving,
          blocks: blocksStay ? new Map() : snapshot.blocks,
        });
    }
    const clearing = this.clearSettlements.get(source) ?? null;
    if (clearing) {
      this.clearSettlements.delete(source);
      clearing.session = successor;
      clearing.successors.push(successor);
      this.clearSettlements.set(successor, clearing);
      const hosts = new Map([...(this.readyHosts ?? [])].map((host) => [host, null]));
      if (hosts.size) {
        this.clearRoutes ??= new Map();
        this.clearRoutes.set(source, { successor, hosts });
      }
    }
    if (this.awaitingSessionRecords[successor] || this.newDrafts[successor]) {
      if (clearing?.delivery?.delivered) {
        this.finishClearSettlement(clearing);
      }
      if (clearing) {
        this.refreshFrom('session-moved', true);
      }
      return;
    }
    const next = succeedSession(
      {
        drafts: this.drafts,
        assets: this.assets,
        queues: this.queues,
        live: this.live,
        settings: this.picks,
        profiles: this.draftProfiles,
        origins: this.sessionOrigins,
        sent: this.sentPrompts,
        boxText: this.boxText,
        railOrder: this.railOrder,
        showing: this.showing,
      },
      source,
      successor,
    );
    this.drafts = next.drafts;
    this.assets = next.assets ?? {};
    this.queues = next.queues;
    if (clearing?.preservePayload && clearing.queued) {
      this.queues[successor] = queueResetSucceeded(
        this.queues[successor] ?? [],
        clearing.queued.id,
        source,
        successor,
        clearing.resetId,
      );
    }
    this.live = next.live;
    this.picks = next.settings;
    this.draftProfiles = next.profiles;
    this.sessionOrigins = next.origins ?? {};
    this.sentPrompts = next.sent ?? {};
    this.boxText = next.boxText ?? {};
    this.railOrder = next.railOrder;
    this.showing = next.showing;
    for (const [host, session] of this.hostSessions ?? []) {
      if (session === source) {
        this.hostSessions.set(host, successor);
      }
    }
    for (const [host, session] of this.hostPreviousSessions ?? []) {
      if (session === source) {
        this.hostPreviousSessions.set(host, successor);
      }
    }
    for (const entry of this.queues[successor] ?? [])
      if (entry.recoveryId) this.confirmPromptOwner(entry.recoveryId, successor);
    this.awaitingSessionRecords[successor] = {
      sessionId: successor,
      createdAt: Date.now(),
      agent,
      cwd,
    };
    this.rememberStarted(successor);
    if (this.isAgentRunLaunch?.(source)) {
      this.startedHere.delete(successor);
      this.saved.started = [...this.startedHere].slice(-SESSION_LIMIT);
      this.saved.agentRuns = [...new Set([...(this.saved.agentRuns ?? []), successor])].slice(-SESSION_LIMIT);
    }
    if (this.saved.prompted?.includes(source))
      this.saved.prompted = [...new Set([...this.saved.prompted, successor])].slice(-SESSION_LIMIT);
    // Copy labels to the successor. Refresh the source's insertion order first so capacity eviction does not remove it.
    const labels = labelsOf(this.saved.labels, source);
    if (labels.length) {
      this.saved.labels = setSessionLabels(this.saved.labels, source, labels);
      this.saved.labels = setSessionLabels(this.saved.labels, successor, labels);
    }
    void this.writeDrafts();
    if (labels.length) {
      void this.post({ type: 'labelsChanged', session: successor });
    }
    const settings = this.picks[successor];
    if (settings) {
      void this.onSessionSettingsAdopted?.(successor, { ...settings });
    }
    if (clearing?.delivery?.delivered) {
      this.finishClearSettlement(clearing);
    }
    // Refresh the filesystem catalog so the new successor can be discovered.
    this.refreshFrom('session-moved', true);
  }

  // Create live activity before delivery. Its timestamp identifies the submission when asynchronous answers arrive.
  private noteLive(
    state: Pick<ComposerState, 'sessionId' | 'agent' | 'running'>,
    kind: LiveKind,
    text: string,
    assets: StoredPromptAsset[] = [],
    byAgent?: true,
  ): number {
    // Classify the new prompt against existing activity before replacing it.
    const inFlight = this.live[state.sessionId] ?? [];
    const at = Math.max(Date.now(), ...inFlight.map((press) => press.at + 1));
    const recorded = this.newestBySession.get(state.sessionId);
    const activity = (this.liveActivity[state.sessionId] ?? []).filter(
      (one) => at - one.seenAt < LIVE_ACTIVITY_STALE_MS,
    );
    let next = {
      sessionId: state.sessionId,
      agent: state.agent,
      kind,
      text,
      assets,
      reply: '',
      at,
      midTurn: pressIsMidTurn(kind, state.running, inFlight),
      ...pendingAskPosition(recorded, activity, this.runningSince().get(state.sessionId)),
      ran: false,
      started: false,
      failed: false,
      reason: '',
      ...(byAgent && { byAgent }),
    };
    const replaced = inFlight.find((press) => press.kind === kind);
    if (
      next.kind === 'prompt' &&
      next.midTurn &&
      replaced &&
      !livePressOver(
        replaced,
        null,
        state.running,
        at,
        selectedWindowContainsRecordedTurn(this.showing, replaced, recorded ?? null),
      )
    ) {
      next = { ...next, midTurn: false };
    }
    this.live[state.sessionId] = pressesAfter(inFlight, next);
    return at;
  }

  // Append reply text to the submitting session's live prompt. Delivery ownership retains early responses and rejects unowned events.
  public noteReply(session: string, chunk: string, turnId?: number): void {
    const held = this.live[session];
    const press = this.responsePress(session, turnId, () => this.noteReply(session, chunk, turnId));
    if (!press) {
      return;
    }
    this.live[session] = held.map((one) => (one === press ? { ...one, reply: appendReply(one.reply, chunk) } : one));
    if (this.replyPost) {
      return;
    }
    this.replyPost = setTimeout(() => {
      this.replyPost = null;
      this.postReply();
    }, LIVE_REPLY_POST_MS);
  }

  private responseSnapshots = new Map<
    string,
    { at: number; blocks: Map<string, string>; owners: Map<string, number> }
  >();
  private pendingResponsePosts = new Map<number, Array<() => void>>();
  private reconciledResponseOwners = new Map<number, string>();
  // Final responses of turns Claude started by itself, waiting for a recorded turn to hold them.
  private recordedReplies = new RecordedReplies();
  private recordedReplyRetry: ReturnType<typeof setTimeout> | null = null;
  private pendingResponseOwners = new Map<
    number,
    { session: string; source: string; at: number; timer: ReturnType<typeof setTimeout> }
  >();

  private forgetPendingResponses(turnId: number): void {
    const owner = this.pendingResponseOwners.get(turnId);
    if (owner) clearTimeout(owner.timer);
    this.pendingResponseOwners.delete(turnId);
    this.pendingResponsePosts.delete(turnId);
  }

  private responsePress(session: string, turnId: number | undefined, retry: () => void): LivePress | null {
    if (this.disposed || turnId === undefined) return null;
    const held = this.live[session] ?? [];
    const press = held.find((one) => one.turnId === turnId && !one.failed && !one.completed);
    if (press) return press;
    const owner = this.pendingResponseOwners.get(turnId);
    if (
      owner &&
      !(this.live[owner.source] ?? []).some((one) => one.at === owner.at && !one.ran && !one.failed && !one.completed)
    ) {
      this.forgetPendingResponses(turnId);
      return null;
    }
    if (owner?.session === session) {
      const pending = this.pendingResponsePosts.get(turnId) ?? [];
      pending.push(retry);
      this.pendingResponsePosts.set(turnId, pending);
    }
    return null;
  }

  private postAcceptedResponses(delivery: PromptDelivery): void {
    if (delivery.turnId === undefined) return;
    const pending = this.pendingResponsePosts.get(delivery.turnId) ?? [];
    this.forgetPendingResponses(delivery.turnId);
    if (delivery.delivered) for (const post of pending) post();
  }

  // `saved` runs once the reply is held for reader review: on the response card, or in the
  // recorded turn that the selected window shows after the card's press reconciled to it.
  public noteCompletedReply(
    session: string,
    text: string,
    sourceId?: string,
    turnId?: number,
    saved?: () => void,
  ): void {
    if (!this.disposed && turnId !== undefined && this.reconciledResponseOwners?.get(turnId) === session) {
      saved?.();
      if (this.showing === session) void this.completeSelectedWindow(session, this.selectionGeneration);
      return;
    }
    const held = this.live[session];
    const press = this.responsePress(session, turnId, () =>
      this.noteCompletedReply(session, text, sourceId, turnId, saved),
    );
    if (!press) return;
    let snapshot = this.responseSnapshots.get(session);
    const owner = sourceId ? snapshot?.owners.get(sourceId) : undefined;
    if (owner !== undefined && owner !== press.at) return;
    if (!snapshot || snapshot.at !== press.at) {
      snapshot = { at: press.at, blocks: new Map(), owners: snapshot?.owners ?? new Map() };
      this.responseSnapshots.set(session, snapshot);
    }
    if (sourceId) snapshot.owners.set(sourceId, press.at);
    snapshot.blocks.set(sourceId ?? 'response', text);
    const reply = [...snapshot.blocks.values()].join('\n\n');
    this.live[session] = held.map((one) => (one === press ? { ...one, reply } : one));
    saved?.();
    this.postReply();
    if (this.showing === session || [...this.hostSessions.values()].includes(session))
      void this.completeSelectedWindow(session, this.selectionGeneration);
  }

  // A provider-originated turn has no response card. Its final response is held for reader
  // review once a recorded turn of the session carries the same assistant message.
  public noteRecordedReply(
    session: string,
    sourceId: string,
    text: string,
    saved: () => void,
    wanted: () => boolean,
    identity?: { provider: 'claude' | 'codex'; nativeTurnId?: string; ownerTurnId?: number },
  ): void {
    if (this.disposed) return;
    if (this.recordedReplies.note(session, { sourceId, text, saved, wanted, ...identity }))
      this.settleRecordedReplies();
  }

  // The panel's own reads omit final responses. Recovery shares one bounded source job
  // across waiting sessions, whether or not a panel shows them.
  public settleRecordedReplies(): void {
    if (this.disposed) return;
    const sessions = this.catalog?.sessions ?? this.authoritativeCatalog ?? [];
    this.recordedReplies.poll(sessions);
    // Repeat bounded reads while a live request still waits for its recorded response.
    if (this.recordedReplyRetry) clearTimeout(this.recordedReplyRetry);
    this.recordedReplyRetry = this.recordedReplies.sessions().length
      ? setTimeout(() => {
          this.recordedReplyRetry = null;
          this.settleRecordedReplies();
        }, RECORDED_REPLY_RETRY_MS)
      : null;
  }

  public noteResponseRate(session: string, rate: import('./outputrate').ResponseRate, turnId?: number): void {
    if (this.disposed || turnId === undefined || session !== rate.sessionId) return;
    const reconciled = this.reconciledResponseOwners?.get(turnId) === session;
    const press = reconciled
      ? null
      : this.responsePress(session, turnId, () => this.noteResponseRate(session, rate, turnId));
    if (!reconciled && !press) return;
    this.responseRates = retainResponseRate(this.responseRates, rate);
    void this.memento?.update(STORED_STATE_KEYS.responseRates, this.responseRates);
    if (this.showing === session) void this.completeSelectedWindow(session, this.selectionGeneration);
  }

  public noteResponseEnded(session: string, outcome: import('./agentwire').TurnOutcome, turnId?: number): void {
    if (turnId !== undefined && this.reconciledResponseOwners?.get(turnId) === session)
      this.reconciledResponseOwners.delete(turnId);
    if (outcome.turns === 0) return;
    const held = this.live[session];
    const press = this.responsePress(session, turnId, () => this.noteResponseEnded(session, outcome, turnId));
    if (press?.kind === 'prompt') {
      this.live[session] = held.map((one) =>
        one === press ? { ...one, completed: true, outcome: outcome.status } : one,
      );
      this.postReply();
    }
  }

  // Visible work reported by a child before the transcript catches up. Starts and finishes
  // replace one another by source id, while preserving the first arrival time so their order
  // does not jump when a call completes.
  public noteActivity(session: string, activity: WireActivity): void {
    const now = Date.now();
    if (activity.kind === 'commentary') {
      const presses = this.live[session];
      const press = presses ? pressForReply(presses) : null;
      if (press) {
        const reply = replyAfterCommentary(press.reply, activity.detail);
        if (reply !== press.reply) {
          this.live[session] = presses.map((one) => (one === press ? { ...one, reply } : one));
        }
      }
    }
    const held = this.liveActivity[session] ?? [];
    const index = held.findIndex((one) => one.sourceId === activity.sourceId);
    if (index >= 0) {
      held[index] = { ...activity, at: held[index].at, seenAt: now };
    } else {
      held.push({ ...activity, at: now, seenAt: now });
      if (held.length > LIVE_ACTIVITY_LIMIT) {
        held.splice(0, held.length - LIVE_ACTIVITY_LIMIT);
      }
    }
    this.liveActivity[session] = held;
    this.activitySessions.add(session);
    if (this.activityPost) {
      return;
    }
    this.activityPost = setTimeout(() => {
      this.activityPost = null;
      const sessions = [...this.activitySessions];
      this.activitySessions.clear();
      const drawn = sessions.some((heldSession) => {
        const turn = this.newestBySession?.get(heldSession);
        return turn && this.cards.some((card) => card.kind === 'turn' && card.key === turnKey(turn));
      });
      const expiryFacts = drawn ? this.cardLifetimeFigures().cacheExpiryFacts : undefined;
      const childCosts = expiryFacts
        ? this.childExpiryCosts(
            [...(this.turnsByKey?.values() ?? []), ...(this.newestBySession?.values() ?? [])],
            expiryFacts,
            Date.now(),
          )
        : new Map<string, ChildExpiryCost>();
      const missing = sessions.filter((heldSession) => !this.postActivity(heldSession, childCosts, expiryFacts));
      if (missing.length) {
        this.wakeFromActivityFallback(missing);
      }
    }, LIVE_ACTIVITY_POST_MS);
  }

  // The direct stream belongs only to the newest turn in its session. Recorded rows
  // replace their live copies, and activity from an earlier turn is discarded when the next
  // turn appears.
  private withActivity(turn: Turn): Turn {
    const held = this.liveActivity[turn.sessionId];
    if (!held?.length) {
      return turn;
    }
    const recorded = new Set<string>();
    for (const step of turn.steps) {
      if (step.sourceId) {
        recorded.add(step.sourceId);
      }
    }
    for (const update of turn.updates ?? []) {
      recorded.add(update.sourceId);
    }
    const now = Date.now();
    const remaining = held.filter(
      (one) => one.at >= turn.startedAt && now - one.seenAt < LIVE_ACTIVITY_STALE_MS && !recorded.has(one.sourceId),
    );
    if (remaining.length) {
      this.liveActivity[turn.sessionId] = remaining;
    } else {
      delete this.liveActivity[turn.sessionId];
    }
    return withLiveActivity(turn, remaining);
  }

  // Post live cards without redrawing the prompt box or its controls.
  private postReply(): void {
    for (const host of this.hosts) {
      const state = this.composerStateFor(this.hostSessions?.get(host) ?? this.showing, host.webview);
      if (!state) {
        continue;
      }
      // Each host receives live cards for its selected session.
      const view = composerView(state);
      if (!view?.live.length) {
        continue;
      }
      void this.sendToHost(host, { type: 'live', session: state.sessionId, live: view.live });
    }
  }

  // Update an existing card with live activity. A missing recorded card wakes the watcher refresh.
  private postActivity(
    session: string,
    childCosts?: ReadonlyMap<string, ChildExpiryCost>,
    expiryFacts?: LifetimeFigures['cacheExpiryFacts'],
  ): boolean {
    const recorded = this.newestBySession.get(session);
    const index = recorded
      ? this.cards.findIndex((card) => card.kind === 'turn' && card.key === turnKey(recorded))
      : -1;
    if (!recorded || index < 0) {
      return false;
    }
    const previous = this.cards[index];
    const title =
      (recorded.agent === 'claude' ? this.sessionNames.get(session)?.label : null) ||
      previous.sessionTitle ||
      'Session';
    // The newest card draws its live open children as running, and counts its carried
    // subagents on its agents figure.
    const now = Date.now();
    const card = this.renderTurnCard(
      recorded,
      true,
      title,
      now,
      this.folders(),
      this.runningSessions(),
      this.liveOpenChildren(now),
      undefined,
      undefined,
      expiryFacts ? () => expiryFacts : undefined,
      childCosts,
    );
    this.cards[index] = card;
    const light = isLightColourTheme();
    for (const host of this.hosts) {
      void this.sendToHost(host, {
        type: 'activity',
        session: session,
        card: this.themedFor([card], host.webview, light)[0],
      });
    }
    return true;
  }

  // Record whether the child accepted one press. A rejection stays for the reader to clear.
  // An accepted prompt stays until its record arrives.
  private livePressAnswered(session: string, at: number, delivery: PromptDelivery): void {
    const held = this.live[session];
    const originKey = session + '\0' + at;
    const host = this.livePressHosts.get(originKey);
    // Delivery can finish after the submitting panel closes. Only an attached host still owns
    // a selection that delivery can move.
    const attachedHost = host && this.hosts.includes(host) ? host : undefined;
    this.livePressHosts.delete(originKey);
    const destination = delivery.delivered && delivery.session !== session ? delivery.session : undefined;
    // Ignore answers for a submission that no longer has a matching live timestamp.
    if (!held?.some((press) => press.at === at)) {
      if (delivery.turnId !== undefined) this.forgetPendingResponses(delivery.turnId);
      // Confirmed delivery still selects its destination after the temporary card disappears.
      if (destination) {
        this.showing = destination;
        if (attachedHost) {
          this.hostSessions.set(attachedHost, destination);
        }
        this.refreshFrom('press-answered', true);
      }
      return;
    }
    if (destination) {
      const moved = pressesAfterSessionHandoff(held, this.live[destination] ?? [], at, delivery);
      if (moved.source.length) {
        this.live[session] = moved.source;
      } else {
        delete this.live[session];
      }
      this.live[destination] = moved.target;
      this.postAcceptedResponses(delivery);
      this.markStartedPresses();
      this.showing = destination;
      if (attachedHost) {
        this.hostSessions.set(attachedHost, destination);
      }
      this.refreshFrom('press-answered', true);
      return;
    }
    this.live[session] = pressesAfterHandoff(held, at, delivery);
    this.postAcceptedResponses(delivery);
    this.markStartedPresses();
    this.dropSpentPresses();
    void this.post({ type: 'usage', usage: this.usagePayload() });
    this.flushAgentQueue(session);
  }

  private forgetLivePress(session: string, at: number): void {
    const held = this.live[session] ?? [];
    const left = held.filter((press) => press.at !== at);
    if (left.length) {
      this.live[session] = left;
    } else {
      delete this.live[session];
    }
    this.flushAgentQueue(session);
  }

  // Dismiss only failed live activity of the requested kind. Pending deliveries remain visible.
  private dismissLive(session: string, kind: string): void {
    const held = this.live[session];
    if (!held?.some((press) => press.kind === kind && press.failed)) {
      return;
    }
    const left = held.filter((press) => !(press.kind === kind && press.failed));
    if (left.length) {
      this.live[session] = left;
    } else {
      delete this.live[session];
    }
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Restore a failed prompt to its saved draft and focus the prompt box. Compactions have no prompt text to restore.
  private restoreLive(session: string, kind: string): void {
    const held = this.live[session];
    const press = held?.find((one) => one.kind === kind && one.kind === 'prompt' && one.failed);
    if (!press) {
      return;
    }
    // Persist recovered text before removing the failed card.
    const revision =
      Math.max(this.draftRevisions?.get(session) ?? 0, this.submittingDrafts?.get(session)?.revision ?? 0) + 1;
    this.holdDraft(session, press.text, true, revision);
    void this.post({ type: 'takeDraft', session: session, text: press.text });
    const left = held.filter((one) => one !== press);
    if (left.length) {
      this.live[session] = left;
    } else {
      delete this.live[session];
    }
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // A queued record remains in this book while its agent handoff is opening and awaiting
  // acceptance. The child has not necessarily reported a running turn during that interval,
  // but a control request must still wait behind the record already crossing the boundary.
  private queueHandoffInProgress(state: ComposerState): boolean {
    return state.queued.some((entry) => this.queueHandoffs.has(entry.id));
  }

  // Unknown membership does not hold compaction. Reader retention, delivery, queued prompts and a clear remain pending.
  public readerWork(session: string): 'none' | 'pending' | 'absent' | 'unknown' {
    // Queued input and a clear in progress stay pending while the session rows cannot confirm membership.
    if (
      (this.queues[session]?.length ?? 0) > 0 ||
      this.clearSettlements?.has(session) ||
      this.pendingQueueDrains.has(session) ||
      this.submissionsInFlight?.has(session) ||
      this.readerDeliveries?.has(session)
    )
      return 'pending';
    const membership =
      this.newDrafts[session] || this.awaitingSessionRecords[session] ? 'present' : this.membershipOf(session);
    if (membership === 'unknown') return 'unknown';
    const state = this.stateFor(session);
    if (!state) return membership === 'absent' ? 'absent' : 'unknown';
    return state.clearing ||
      state.queued.length > 0 ||
      this.pendingQueueDrains.has(session) ||
      this.submissionsInFlight?.has(session) ||
      this.readerDeliveries?.has(session)
      ? 'pending'
      : 'none';
  }

  // Admit literal text without acquiring reader ownership or consuming prompt-box state.
  public async sendAgentMessage(
    request: AttributedRequest,
    binding: AgentMessageBinding | null,
  ): Promise<GuardedSendResult> {
    const questionId = request.params.answerQuestion;
    if (request.params.delivery !== 'auto' && !questionId) return this.queueAgentMessage(request, binding);
    const session = request.params.sessionId ?? '';
    const text = request.params.prompt ?? '';
    const refuse = (reason: string) => guardedRefusal(request.id, text, reason);
    const requester = requesterOf(request);
    if (!requester || requester.id === session || guardedPromptRefusal(text))
      return refuse('Supply a message from another native session.');
    if (!binding?.current())
      return refuse(
        this.backgroundRefusal(session, 'No message was sent.') ??
          'The destination session is unavailable. No message was sent.',
      );
    const release = binding.reserve?.();
    if (binding.reserve && !release) return refuse('Another message is still being delivered. No message was sent.');
    const original = questionId ? this.guardedTargetFacts(session) : null;
    const question = questionId ? binding.question?.(questionId) : null;
    const check = () => {
      const state = this.stateFor(session);
      const facts = this.guardedTargetFacts(session);
      if (
        !this.repositoryScopeReady ||
        !facts?.current ||
        facts.archived ||
        this.membershipOf(session) !== 'present' ||
        this.enumeratedAmbiguousIds?.has(session) ||
        !state ||
        state.clearing ||
        this.fastToggles?.has(session) ||
        this.clearSettlements.has(session) ||
        !binding.current() ||
        binding.agent !== state.agent ||
        binding.sessionId !== session
      )
        return 'The destination session is unavailable. No message was sent.';
      if (questionId) {
        if (
          !question ||
          !binding.deliverAnswer ||
          !original?.scope ||
          !original.sourceRevision ||
          facts.scope !== original.scope ||
          facts.sourceRevision !== original.sourceRevision ||
          JSON.stringify(binding.question?.(questionId)) !== JSON.stringify(question)
        )
          return 'The pending question is unavailable or changed. No answer was sent.';
        return binding.refusal();
      }
      return binding.refusal() ?? slashSendRefusal(text, binding.sendTarget(), 'No message was sent.');
    };
    const waiting = () => {
      const state = this.stateFor(session)!;
      const facts = this.guardedTargetFacts(session)!;
      if (!questionId && state.queued.length) return 'Earlier messages are waiting.';
      if (!questionId && state.asks?.length) return 'The session is waiting for an answer.';
      // Accepted running prompts remain visible until completion. They do not represent preparation.
      const activePrompts = (this.live[session] ?? []).filter(
        (press) => press.kind === 'prompt' && press.ran && press.started && !press.completed && !press.failed,
      ).length;
      const queueDrain = questionId ? Number(this.pendingQueueDrains.has(session)) : 0;
      if (
        facts.pendingSubmissions > (questionId ? 0 : activePrompts) ||
        facts.pendingControls > queueDrain ||
        binding.pendingControl?.(queueDrain) ||
        (questionId &&
          (this.queueHandoffInProgress(state) || state.queued.some((entry) => entry.delivery?.phase === 'recovery')))
      )
        return 'The session has pending work.';
      return null;
    };
    try {
      const blocked = check();
      if (blocked) return refuse(blocked);
      if (questionId) {
        const reason = waiting() ?? binding.questionIdle?.(questionId) ?? null;
        if (reason || !binding.questionIdle)
          return refuse('The session cannot receive this answer while work is pending.');
        const beforeWrite = () => {
          const blocked = check() ?? waiting();
          if (blocked) throw new Error(blocked);
        };
        beforeWrite();
        binding.invalidate();
        const receipt = await binding.deliverAnswer!(questionId, text, beforeWrite);
        return {
          version: 1,
          status: receipt.outcome,
          requestId: request.id,
          payloadSha256: payloadSha256(text),
          nativeTurnId: receipt.nativeTurnId,
          delivery: 'turn',
          reason:
            receipt.outcome === 'accepted'
              ? 'The session received the answer. This confirms receipt, not completed work.'
              : receipt.outcome === 'unknown'
                ? 'Answer delivery is unknown. Arc will not resend it.'
                : 'The answer was not sent. ' + receipt.reason,
        };
      }
      const idle = binding.idle();
      // A slash command, and a Codex skill mention, keeps its native form only as a new turn, never as live input.
      const waitsForTurn =
        idle !== 'busy'
          ? null
          : isSlashPrompt(text)
            ? 'A slash command waits for the current turn.'
            : binding.agent === 'codex' && text.trimStart().startsWith('$')
              ? 'A skill waits for the current turn.'
              : null;
      const queueReason =
        waiting() ??
        (idle === null
          ? null
          : (waitsForTurn ?? (binding.liveReason ? binding.liveReason() : 'The session cannot receive live input.')));
      if (queueReason) {
        const queued = await this.queueAgentMessage(request, binding, true);
        return queued.status === 'queued' ? { ...queued, reason: `${queueReason} ${queued.reason}` } : queued;
      }
      const live = idle !== null;
      const beforeWrite = () => {
        const reason = check() ?? waiting();
        if (reason) throw new Error(reason);
      };
      beforeWrite();
      binding.invalidate();
      const receipt = await (live ? binding.deliverLive!(text, beforeWrite) : binding.deliver(text, beforeWrite));
      if (receipt.outcome === 'refused' && receipt.unwritten) {
        const blocked = check();
        if (blocked) return refuse(blocked);
        const queued = await this.queueAgentMessage(request, binding, true);
        return queued.status === 'queued'
          ? { ...queued, reason: `The destination changed before delivery. ${queued.reason}` }
          : queued;
      }
      return {
        version: 1,
        status: receipt.outcome,
        requestId: request.id,
        payloadSha256: payloadSha256(text),
        nativeTurnId: receipt.nativeTurnId,
        delivery: live ? (binding.agent === 'codex' ? 'steer' : 'live') : 'turn',
        reason:
          receipt.outcome === 'accepted'
            ? 'The session received the message. This confirms receipt, not completed work.'
            : receipt.outcome === 'unknown'
              ? 'Message delivery is unknown. Arc will not resend it.'
              : 'The message was not sent. ' + receipt.reason,
      };
    } finally {
      release?.();
      this.flushAgentQueue(session);
    }
  }

  // The refusal for a session without an Arc child whose Claude transcript records background
  // mode. Arc cannot open a child for a session while Claude Code's background host runs it.
  // Arc holds no current fact about that host here, so the recovery stays conditional.
  private backgroundRefusal(session: string, outcome: string): string | null {
    return claudeBackgroundTranscript(this.questionSource('claude', session))
      ? `The destination session is unavailable. ${claudeBackgroundHint(session)} ${outcome}`
      : null;
  }

  public async queueAgentMessage(
    request: AttributedRequest,
    binding: AgentMessageBinding | null,
    reserved = false,
  ): Promise<GuardedSendResult> {
    const session = request.params.sessionId ?? '';
    const text = request.params.prompt ?? '';
    const refuse = (reason: string) => ({ ...guardedRefusal(request.id, text, reason), queuedSubmissionId: null });
    if (!reserved && binding?.reserve) {
      const release = binding.reserve();
      if (!release) return refuse('Another message is still being delivered. No message was queued.');
      try {
        return await this.queueAgentMessage(request, binding, true);
      } finally {
        release();
        this.flushAgentQueue(session);
      }
    }
    const requester = requesterOf(request);
    if (!requester || requester.id === session || guardedPromptRefusal(text))
      return refuse('Supply a message from another native session.');
    const facts = this.guardedTargetFacts(session);
    const state = this.stateFor(session);
    if (
      !this.repositoryScopeReady ||
      !facts?.current ||
      this.membershipOf(session) !== 'present' ||
      this.enumeratedAmbiguousIds?.has(session) ||
      facts.archived ||
      !state ||
      state.clearing ||
      this.clearSettlements.has(session) ||
      !binding?.current() ||
      binding.agent !== state.agent ||
      binding.sessionId !== session
    )
      return refuse(
        (!binding?.current() && this.backgroundRefusal(session, 'No message was queued.')) ||
          'The destination session is unavailable. No message was queued.',
      );
    const blocked = binding.refusal() ?? slashSendRefusal(text, binding.sendTarget(), 'No message was queued.');
    if (blocked) return refuse(blocked);
    const id = crypto.randomUUID();
    const queued = queueSubmissionAfter(state.queued, id, text, [], [], Date.now(), false, {
      agent: state.agent,
      owner: session,
      origin: 'agent',
    });
    if (queued.length !== state.queued.length + 1 || !queuedSubmissionBookFits(this.queues, session, queued))
      return refuse('The waiting queue is full. No message was queued.');
    this.queues[session] = queued;
    this.agentMessages.set(id, binding);
    this.queueHandoffs.add(id);
    binding.invalidate();
    const saveGeneration = this.hostSaveGeneration;
    try {
      await this.writeDrafts();
    } catch (error) {
      let failure = error;
      if (!(error instanceof ReadPersistenceUnknownError) && !(error instanceof ReadPublicationError)) {
        this.agentMessages.delete(id);
        this.queues[session] = (this.queues[session] ?? []).filter((entry) => entry.id !== id);
        this.saved.queues = normalizeQueuedSubmissions(this.queues);
        try {
          if (this.hostSaveGeneration > saveGeneration + 1) {
            // Earlier snapshots can still contain this admission. Remove only its entry after those saves settle.
            await this.saveHostState((stored) =>
              this.readOwner().saveHost((current) => {
                const queues = { ...current.queues };
                const remaining = (queues[session] ?? []).filter((entry) => entry.id !== id);
                if (remaining.length) queues[session] = remaining;
                else delete queues[session];
                return stored({ ...current, queues });
              }),
            );
          }
          return refuse('The message could not be saved. No message was queued.');
        } catch (cleanupError) {
          const remaining = this.queues[session] ?? [];
          remaining.splice(Math.min(state.queued.length, remaining.length), 0, queued.at(-1)!);
          this.queues[session] = remaining;
          failure = cleanupError;
        }
      }
      this.recoverAgentMessage(
        session,
        id,
        failure instanceof Error ? failure.message : 'The message save outcome is unknown.',
      );
      this.saved.queues = normalizeQueuedSubmissions(this.queues);
      return {
        ...refuse('The message save outcome is unknown. Arc will not send it automatically.'),
        status: 'unknown',
        queuedSubmissionId: id,
      };
    } finally {
      this.queueHandoffs.delete(id);
    }
    this.pendingQueueDrains.add(session);
    this.flushQueue(session);
    void this.post({ type: 'usage', usage: this.usagePayload() });
    return {
      version: 1,
      status: 'queued',
      requestId: request.id,
      payloadSha256: payloadSha256(text),
      queuedSubmissionId: id,
      nativeTurnId: null,
      reason: 'The message is queued. This confirms admission, not delivery.',
    };
  }

  private recoverAgentMessage(session: string, id: string, reason: string): void {
    this.agentMessages.delete(id);
    this.queueHandoffs.delete(id);
    this.queues[session] = (this.queues[session] ?? []).map((entry) =>
      entry.id === id
        ? {
            ...entry,
            reason,
            delivery: { phase: 'recovery', owner: session, reason },
          }
        : entry,
    );
    if (!(this.queues[session] ?? []).some(queueCanDrain)) this.pendingQueueDrains.delete(session);
  }

  public flushAgentQueue(session: string): void {
    if (this.queues[session]?.[0]?.origin === 'agent') this.flushQueue(session);
  }

  private async flushAgentMessage(session: string, next: QueuedSubmission): Promise<void> {
    const binding = this.agentMessages.get(next.id);
    if (!binding?.current()) {
      this.recoverAgentMessage(session, next.id, 'The original agent is no longer available.');
      await this.writeDrafts();
      return;
    }
    const blocked = binding.refusal();
    if (blocked) {
      this.recoverAgentMessage(session, next.id, blocked);
      await this.writeDrafts();
      return;
    }
    const facts = this.guardedTargetFacts(session);
    if (
      binding.idle() !== null ||
      (this.stateFor(session)?.asks?.length ?? 0) > 0 ||
      (facts?.pendingSubmissions ?? 0) > 0 ||
      (facts?.pendingControls ?? 0) > Number(this.pendingQueueDrains.has(session))
    ) {
      this.pendingQueueDrains.add(session);
      return;
    }
    const release = binding.reserve?.();
    if (binding.reserve && !release) {
      this.pendingQueueDrains.add(session);
      return;
    }
    this.queueHandoffs.add(next.id);
    this.queues[session] = (this.queues[session] ?? []).map((entry) =>
      entry.id === next.id
        ? {
            ...entry,
            delivery: { phase: 'delivery', owner: session },
          }
        : entry,
    );
    const beforeWrite = () => {
      const state = this.stateFor(session);
      const facts = this.guardedTargetFacts(session);
      if (
        !this.repositoryScopeReady ||
        !binding.current() ||
        binding.refusal() ||
        !facts?.current ||
        this.membershipOf(session) !== 'present' ||
        this.enumeratedAmbiguousIds?.has(session) ||
        facts.archived ||
        !state ||
        state.agent !== binding.agent ||
        state.clearing ||
        (state.asks?.length ?? 0) > 0 ||
        this.clearSettlements.has(session) ||
        state.queued[0]?.id !== next.id ||
        !this.queueHandoffs.has(next.id) ||
        this.queuedEditReservations.has(next.id) ||
        facts.pendingSubmissions > 0 ||
        facts.pendingControls > Number(this.pendingQueueDrains.has(session))
      )
        throw new Error('The destination changed before this message was sent.');
      const withdrawn = slashSendRefusal(next.text, binding.sendTarget(), 'No message was sent.');
      if (withdrawn) throw new Error(withdrawn);
    };
    try {
      await this.writeDrafts();
      beforeWrite();
      binding.invalidate();
      const receipt = await binding.deliver(next.text, beforeWrite);
      if (receipt.outcome === 'accepted') {
        this.queues[session] = queueAfterAcceptedRecovery(
          (this.queues[session] ?? []).filter((entry) => entry.id !== next.id),
          next,
        );
        this.agentMessages.delete(next.id);
        if (!this.queues[session].length) this.pendingQueueDrains.delete(session);
      } else this.recoverAgentMessage(session, next.id, receipt.reason || 'Message delivery needs recovery.');
      await this.writeDrafts();
    } catch (error) {
      this.recoverAgentMessage(
        session,
        next.id,
        error instanceof Error ? error.message : 'Message delivery needs recovery.',
      );
      await this.writeDrafts().catch(() => {});
    } finally {
      release?.();
      this.queueHandoffs.delete(next.id);
      void this.post({ type: 'usage', usage: this.usagePayload() });
    }
    this.flushQueue(session);
  }

  public flushQueue(session: string): void {
    // Drain the caller's session, independent of the session displayed in the prompt box.
    if (!this.repositoryScopeReady) {
      if (this.queues[session]?.length) {
        this.pendingQueueDrains.add(session);
      }
      return;
    }
    const state = this.stateFor(session);
    if (!state) {
      if (this.queues[session]?.length) {
        this.pendingQueueDrains.add(session);
      }
      return;
    }
    if (state.running || state.clearing || !state.queued.length || this.fastToggles?.has(session)) {
      return;
    }
    const [next, ...rest] = state.queued;
    if (!queueCanDrain(next) || this.queueHandoffs.has(next.id) || this.queuedEditReservations.has(next.id)) {
      return;
    }
    if (next.origin === 'agent') {
      void this.flushAgentMessage(session, next).catch(() => {});
      return;
    }
    const carried = commentsForQueuedSubmission(state, next, rest);
    let assets = [];
    try {
      assets = this.attachmentStorageDir ? promptAssetsFromStored(this.attachmentStorageDir, next.assets) : [];
    } catch (error) {
      this.queues[state.sessionId] = state.queued.map((entry) =>
        entry.id === next.id
          ? { ...entry, reason: error instanceof Error ? error.message : attachmentRefusal('read') }
          : entry,
      );
      void this.writeDrafts();
      void this.post({ type: 'usage', usage: this.usagePayload() });
      return;
    }
    const ready = { ...state, queued: [], assets, comments: carried };
    const text = next.text;
    // A queued or restored Remote Control command runs as the toggle and never as a prompt. Its comments stay
    // with the draft for the next submission, and its files return to the prompt box. A command with arguments
    // stays in the queue with its reason and holds later entries until the reader edits or drops it.
    const remote = remoteControlRequest(state.agent, text);
    if (remote === 'arguments') {
      if (next.reason !== REMOTE_CONTROL_ARGUMENTS) {
        this.queues[state.sessionId] = state.queued.map((entry) =>
          entry.id === next.id ? { ...entry, reason: REMOTE_CONTROL_ARGUMENTS } : entry,
        );
        void this.writeDrafts();
        void this.post({ type: 'usage', usage: this.usagePayload() });
      }
      return;
    }
    if (remote === 'toggle') {
      if (this.drainRemoteControl(state.sessionId, next, rest)) this.flushQueue(session);
      return;
    }
    // The agent can change after the prompt was queued, so the drain checks the files against the agent it sends to.
    // A Remote Control command never reaches this check, because its files return to the prompt box.
    const unsupported = unsupportedPromptAsset(state.agent, next.assets);
    const refusal = unsupported
      ? attachmentRefusal('unsupported', unsupported.name)
      : claudePdfOverBudget(state.agent, next.assets) !== null
        ? attachmentRefusal('pdf-total')
        : '';
    if (refusal) {
      this.queues[state.sessionId] = state.queued.map((entry) =>
        entry.id === next.id ? { ...entry, reason: refusal } : entry,
      );
      void this.writeDrafts();
      void this.post({ type: 'usage', usage: this.usagePayload() });
      return;
    }
    if (!text.trim() && !carried.length && !assets.length) {
      // The reader removed the comments while they waited. Do not turn that cancellation
      // into an empty prompt, and continue to the next real submission if there is one.
      this.queues[state.sessionId] = queueAfterAcceptedRecovery(rest, next);
      this.onReaderUnsent?.(state.sessionId);
      void this.writeDrafts();
      this.flushQueue(session);
      return;
    }
    // Delivering queued input is a reader action, and it happens before the prompt is submitted.
    this.onReaderAction?.(state.sessionId, false, readerCarry('sendPrompt', text));
    this.onReaderDirected?.(state.sessionId);
    // Record the attempt before crossing the protocol boundary. If this process stops after
    // the agent accepts but before its answer is stored, the next process must not submit the
    // same prompt again. The waiting card then asks the reader to decide whether to retry.
    if (this.contextSource) this.invalidateContext(state.sessionId);
    const request = clearRequest(state.agent, text);
    if (request && (request.command === 'new' || carried.length > 0 || assets.length > 0)) {
      const resetId =
        'resetId' in next.delivery
          ? next.delivery.resetId
          : request.command === 'new'
            ? next.id
            : `clear:${state.sessionId}`;
      this.queues[state.sessionId] = queueResetInFlight(
        state.queued,
        next.id,
        state.sessionId,
        carried.map((comment) => comment.id),
        resetId,
      );
    } else if (next.delivery?.phase === 'source-owned') {
      this.queues[state.sessionId] = queueSourceDelivery(state.queued, next.id);
    } else if (next.delivery?.phase === 'successor-owned') {
      this.queues[state.sessionId] = queueSuccessorDelivery(state.queued, next.id);
    } else {
      this.queues[state.sessionId] = state.queued.map((entry) =>
        entry.id === next.id ? { ...entry, delivery: { phase: 'delivery', owner: state.sessionId } } : entry,
      );
    }
    const attempted = this.queues[state.sessionId].find((entry) => entry.id === next.id) ?? next;
    this.queueHandoffs.add(next.id);
    void this.writeDrafts()
      .then(() => {
        if (!this.stateFor(state.sessionId)) {
          this.queueHandoffs.delete(next.id);
          this.pendingQueueDrains.add(state.sessionId);
          this.queues[state.sessionId] = (this.queues[state.sessionId] ?? []).map((entry) =>
            entry.id === next.id ? { ...entry, delivery: { phase: 'queued', owner: state.sessionId } } : entry,
          );
          return this.writeDrafts().then(() => this.flushQueue(state.sessionId));
        }
        if (compactSubmission(state.agent, text) && !carried.length && !assets.length) {
          this.startCompaction(ready, attempted);
        } else if (clearSubmission(state.agent, text)) {
          this.startClear(ready, attempted, text);
        } else {
          this.send(ready, text, attempted);
        }
        return undefined;
      })
      .catch((error) => {
        this.queueHandoffs.delete(next.id);
        this.queues[state.sessionId] = (this.queues[state.sessionId] ?? []).map((entry) =>
          entry.id === next.id
            ? {
                ...entry,
                reason:
                  error instanceof Error ? error.message : 'The waiting prompt could not be saved before delivery.',
                delivery: {
                  phase: 'recovery',
                  owner: state.sessionId,
                  reason:
                    error instanceof Error ? error.message : 'The waiting prompt could not be saved before delivery.',
                },
              }
            : entry,
        );
        void this.post({ type: 'usage', usage: this.usagePayload() });
      });
  }

  private promptAssets(session: string) {
    if (!this.attachmentStorageDir) {
      return [];
    }
    try {
      return promptAssetsFromStored(this.attachmentStorageDir, this.assets[session] ?? []);
    } catch {
      return [];
    }
  }

  private assetPreviews(session: string, webview: vscode.Webview): Record<string, string> {
    if (!this.attachmentStorageDir) {
      return {};
    }
    const previews: Record<string, string> = {};
    const stored = [
      ...(this.assets[session] ?? []),
      ...(this.queues[session] ?? []).flatMap((submission) => submission.assets),
      ...(this.live[session] ?? []).flatMap((press) => press.assets ?? []),
    ];
    for (const asset of stored) {
      if (!asset.mime.startsWith('image/')) {
        continue;
      }
      try {
        const staged = promptAssetsFromStored(this.attachmentStorageDir, [asset])[0];
        previews[asset.id] = webview.asWebviewUri(vscode.Uri.file(staged.path)).toString();
      } catch {
        /* The descriptor remains visible without a preview. */
      }
    }
    return previews;
  }

  private promptAssetReferences(): Record<string, StoredPromptAsset[]> {
    const references: Record<string, StoredPromptAsset[]> = {};
    for (const [session, assets] of Object.entries(this.assets)) {
      references[session] = [...assets];
    }
    for (const [session, submissions] of Object.entries(this.queues)) {
      references[session] = [...(references[session] ?? []), ...submissions.flatMap((submission) => submission.assets)];
    }
    return references;
  }

  private setAttachmentNotice(session: string, notice: string): void {
    const target = this.attachmentTarget(session) ?? session;
    this.attachmentNotices[target] = notice;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private clearAttachmentNotice(session: string): void {
    const target = this.attachmentTarget(session) ?? session;
    if (!(target in this.attachmentNotices)) {
      return;
    }
    delete this.attachmentNotices[target];
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private writeAssets(): void {
    this.saved.assets = normalizePromptAssetBook(this.assets);
    this.saved.queues = normalizeQueuedSubmissions(this.queues);
    this.saved.draftCommentIds = normalizeDraftCommentIds(this.draftCommentIds);
    void this.persistHostState().catch(() => {});
    void this.post({ type: 'usage', usage: this.usagePayload() });
    this.postRail(true, 'writeAssets');
  }

  private attachmentTarget(session: string): string | null {
    const target = this.panelSession(session);
    return this.stateFor(target) ? target : null;
  }

  private claimStaging(session: string, token: string): boolean {
    if (this.staging.has(session)) {
      return false;
    }
    this.staging.add(session);
    this.stagingTokens.set(session, token);
    return true;
  }

  private releaseStaging(session: string, token: string): void {
    if (this.stagingTokens.get(session) !== token) {
      return;
    }
    this.stagingTokens.delete(session);
    this.staging.delete(session);
    this.flushAgentQueue(session);
  }

  private openStagingOperation(
    browserSession: string,
    token: string,
    owner: PanelHost | null,
    count?: number,
  ): PromptAssetStagingOperation {
    if (!token) {
      throw new Error('The attachment operation has no identity.');
    }
    const existing = this.stagingOperations.get(token);
    if (existing) {
      if (existing.browserSession !== browserSession) {
        throw new Error('The attachment operation does not match this session.');
      }
      if (owner ? this.browserStagingOwners.get(token) !== owner : this.browserStagingOwners.has(token)) {
        throw new Error('The attachment operation belongs to another panel.');
      }
      return existing;
    }
    const target = this.attachmentTarget(browserSession);
    if (!target) {
      throw new Error('The prompt is no longer available for attachments.');
    }
    if (!this.claimStaging(target, token)) {
      throw new Error('Wait for the attached files to finish staging.');
    }
    const operation = { browserSession, target };
    this.stagingOperations.set(token, operation);
    if (owner) {
      this.browserStagingOwners.set(token, owner);
    }
    void this.post({ type: 'fileStaging', session: browserSession, pending: true, token, count });
    if (target !== browserSession) {
      void this.post({ type: 'fileStaging', session: target, pending: true, token, count });
    }
    return operation;
  }

  private closeStagingOperation(token: string, owner: PanelHost | null): boolean {
    const operation = this.stagingOperations.get(token);
    if (!operation) {
      return false;
    }
    if (owner ? this.browserStagingOwners.get(token) !== owner : this.browserStagingOwners.has(token)) {
      return false;
    }
    this.stagingOperations.delete(token);
    this.browserStagingOwners.delete(token);
    this.releaseStaging(operation.target, token);
    void this.post({
      type: 'fileStaging',
      session: operation.browserSession,
      pending: false,
      token,
    });
    if (operation.target !== operation.browserSession) {
      void this.post({ type: 'fileStaging', session: operation.target, pending: false, token });
    }
    return true;
  }

  private closeBrowserStagingForHost(host: PanelHost): void {
    const tokens = [...this.browserStagingOwners].filter(([, owner]) => owner === host).map(([token]) => token);
    for (const token of tokens) {
      this.closeStagingOperation(token, host);
    }
  }

  private settleBrowserStagingOperation(browserSession: string, token: string, host: PanelHost): void {
    const operation = this.stagingOperations.get(token);
    if (!operation || operation.browserSession !== browserSession || !this.closeStagingOperation(token, host)) {
      void this.post({ type: 'fileStaging', session: browserSession, pending: false, token });
    }
  }

  private acceptedBrowserStagingOperation(
    browserSession: string,
    token: string,
    host: PanelHost,
  ): PromptAssetStagingOperation {
    const operation = this.stagingOperations.get(token);
    if (!operation || this.browserStagingOwners.get(token) !== host || operation.browserSession !== browserSession) {
      throw new Error('The attachment operation is no longer active.');
    }
    return operation;
  }

  // Show the refusal notice and return true when a batch of this size does not fit beside the target's files.
  private refuseAssetBatch(target: string, incoming: readonly { name: string; mime: string; size: number }[]): boolean {
    const refusal = assetBatchRefusal(this.assets[target] ?? [], incoming);
    if (!refusal) {
      return false;
    }
    this.setAttachmentNotice(target, attachmentRefusal(refusal.code, refusal.name, refusal.size, refusal.rejected));
    return true;
  }

  private async stageFiles(
    browserSession: string,
    inputs: readonly PromptAssetInput[],
    token: string,
    host: PanelHost,
  ): Promise<void> {
    let operation: PromptAssetStagingOperation | null = null;
    try {
      operation = this.acceptedBrowserStagingOperation(browserSession, token, host);
      if (!inputs.length) {
        this.setAttachmentNotice(operation.target, attachmentRefusal('read'));
        return;
      }
      if (!this.attachmentStorageDir) {
        throw new Error('Attachment storage is unavailable.');
      }
      const state = this.stateFor(operation.target);
      if (!state) {
        throw new Error('The prompt is no longer available for attachments.');
      }
      if (
        this.refuseAssetBatch(
          operation.target,
          inputs.map((input) => ({ name: input.name, mime: input.mime, size: input.bytes.byteLength })),
        )
      ) {
        return;
      }
      const unsupported = inputs.find((input) => !agentTakesAsset(state.agent, input.mime));
      if (unsupported) {
        this.setAttachmentNotice(operation.target, attachmentRefusal('unsupported', unsupported.name));
        return;
      }
      const incoming = inputs.map((input) => ({ mime: input.mime, size: input.bytes.byteLength }));
      if (claudePdfOverBudget(state.agent, [...(this.assets[operation.target] ?? []), ...incoming]) !== null) {
        this.setAttachmentNotice(operation.target, attachmentRefusal('pdf-total'));
        return;
      }
      validatePromptAssetBatch(
        this.assets[operation.target] ?? [],
        inputs.map((input) => ({
          name: input.name,
          mime: input.mime,
          size: input.bytes.byteLength,
        })),
      );
      const written = await stagePromptAssets(this.attachmentStorageDir, inputs);
      try {
        operation = this.acceptedBrowserStagingOperation(browserSession, token, host);
        const target = operation.target;
        const settled = this.stateFor(target);
        if (!settled) {
          throw new Error('The prompt is no longer available for attachments.');
        }
        const unsupportedNow = unsupportedPromptAsset(settled.agent, written);
        if (unsupportedNow) {
          await deleteStagedPromptAssets(this.attachmentStorageDir, written);
          this.setAttachmentNotice(target, attachmentRefusal('unsupported', unsupportedNow.name));
          return;
        }
        const current = this.assets[target] ?? [];
        if (claudePdfOverBudget(settled.agent, [...current, ...written]) !== null) {
          await deleteStagedPromptAssets(this.attachmentStorageDir, written);
          this.setAttachmentNotice(target, attachmentRefusal('pdf-total'));
          return;
        }
        this.assets[target] = mergePromptAssets(current, written);
      } catch (error) {
        await deleteStagedPromptAssets(this.attachmentStorageDir, written);
        throw error;
      }
      this.writeAssets();
      this.clearAttachmentNotice(operation.target);
    } catch {
      this.setAttachmentNotice(operation?.target ?? browserSession, attachmentRefusal('read', inputs[0]?.name));
    } finally {
      if (operation) {
        this.closeStagingOperation(token, host);
      } else {
        void this.post({ type: 'fileStaging', session: browserSession, pending: false, token });
      }
    }
  }

  private async removeFile(session: string, id: string): Promise<void> {
    const held = this.assets[session] ?? [];
    const removed = held.find((asset) => asset.id === id);
    if (!removed) {
      return;
    }
    const left = held.filter((asset) => asset.id !== id);
    if (left.length) {
      this.assets[session] = left;
    } else {
      delete this.assets[session];
    }
    this.writeAssets();
    this.clearAttachmentNotice(session);
    if (!this.assetIdsInHandoff.has(id) && this.attachmentStorageDir) {
      await deleteStagedPromptAssets(this.attachmentStorageDir, [removed]).catch((_error) => {
        this.setAttachmentNotice(session, attachmentRefusal('read', removed.name));
      });
    }
  }

  // Turn dropped or chosen URIs into path text in the draft and image attachments. `types` is the drag's reported type list.
  private async addUris(
    host: PanelHost,
    browserSession: string,
    uris: string[],
    types?: readonly string[],
  ): Promise<void> {
    const target = this.attachmentTarget(browserSession) ?? browserSession;
    const state = this.stateFor(target);
    const workingDirectory = state ? this.cwdForSession(state.agent, target) : null;
    if (this.diagnostics.enabled()) {
      this.diagnostics.log('uriDrop', { types: types ? [...types] : 'menu', entries: uris.length });
    }
    if (!state || !workingDirectory || !uris.length) {
      return;
    }
    const platform: DropPlatform =
      process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
    const result = await resolveDroppedUris(uris, {
      workingDirectory,
      platform,
      isDirectory: async (file) =>
        ((await vscode.workspace.fs.stat(vscode.Uri.file(file))).type & vscode.FileType.Directory) !== 0,
    });
    if (result.images.length) {
      await this.stageImagePaths(host, browserSession, result.images);
    }
    if (result.text) {
      if (result.skipped) {
        this.noticeSurvivesDraft.add(target);
      }
      await this.sendToHost(host, { type: 'insertPrompt', session: browserSession, text: result.text });
    }
    if (result.skipped) {
      this.setAttachmentNotice(target, attachmentRefusal('uri', '', 0, result.skipped));
    }
  }

  // Read image files from disk and stage them as pasted images are, so each becomes an attachment.
  private async stageImagePaths(
    host: PanelHost,
    browserSession: string,
    images: readonly DroppedImage[],
  ): Promise<void> {
    const token = `uri:${Date.now()}:${++this.uriStagingSerial}`;
    let operation: PromptAssetStagingOperation;
    try {
      operation = this.openStagingOperation(browserSession, token, host, images.length);
    } catch (error) {
      this.setAttachmentNotice(browserSession, attachmentFailureNotice(error));
      return;
    }
    // Every size is read before any bytes, so a refused selection never loads into memory.
    const sizes: { name: string; mime: string; size: number }[] = [];
    try {
      for (const image of images) {
        sizes.push({
          name: image.name,
          mime: image.mime,
          size: (await vscode.workspace.fs.stat(vscode.Uri.file(image.path))).size,
        });
      }
    } catch {
      this.setAttachmentNotice(browserSession, attachmentRefusal('read', images[sizes.length]?.name));
      this.settleBrowserStagingOperation(browserSession, token, host);
      return;
    }
    if (this.refuseAssetBatch(operation.target, sizes)) {
      this.settleBrowserStagingOperation(browserSession, token, host);
      return;
    }
    const inputs: PromptAssetInput[] = [];
    try {
      for (const image of images) {
        inputs.push({
          name: image.name,
          mime: image.mime,
          bytes: await vscode.workspace.fs.readFile(vscode.Uri.file(image.path)),
        });
      }
    } catch {
      this.setAttachmentNotice(browserSession, attachmentRefusal('read', images[inputs.length]?.name));
      this.settleBrowserStagingOperation(browserSession, token, host);
      return;
    }
    await this.stageFiles(browserSession, inputs, token, host);
  }

  // Add to Arc: put the chosen files and folders into the draft of the session the panel shows.
  public addToComposer(uris: readonly string[]): void {
    if (this.disposed || !uris.length) {
      return;
    }
    this.pendingAdds.push(...uris);
    if (!this.anyVisible()) {
      this.openInEditor();
    }
    const host = this.hosts.find((open) => this.readyHosts.has(open) && open.visible());
    if (host) {
      this.flushPendingAdds(host);
    }
  }

  // Hand the held Add to Arc entries to a ready panel. A panel that is still opening takes them when it reports ready.
  private flushPendingAdds(host: PanelHost): void {
    const session = this.hostSessions.get(host) ?? this.showing;
    const uris = this.pendingAdds.splice(0);
    if (session && uris.length) {
      void this.addUris(host, session, uris);
    }
  }

  // Use the session named by the typing message. `keep` is the saved draft, while `text` includes prompt-history navigation.
  private setDraft(text: string, keep: string, session: string): void {
    // Check row membership without assembling the complete composer state on each keystroke.
    if (!this.rowForSession(session)) {
      return;
    }
    this.typedRenames.delete(session);
    const shown = hasUnsentPrompt(this.boxText[session] ?? '') !== hasUnsentPrompt(text);
    // Set displayed text after `holdDraft`, which initially writes both text copies.
    const railMoved = this.holdDraft(session, keep);
    this.boxText[session] = text;
    if (!this.noticeSurvivesDraft?.delete(this.attachmentTarget(session) ?? session)) {
      this.clearAttachmentNotice(session);
    }
    if (shown || railMoved) {
      void this.post({ type: 'usage', usage: this.usagePayload() });
    }
  }

  // Persist ordinary typing later and recovered text immediately. Session-list updates follow changes in meaningful draft content.
  private holdDraft(session: string, text: string, immediate: boolean = false, revision?: number): boolean {
    if (revision !== undefined) {
      this.draftRevisions ??= new Map();
      this.draftRevisions.set(session, Math.max(this.draftRevisions.get(session) ?? 0, revision));
      this.typedRenames?.delete(session);
    }
    const clearing = this.clearingDraftRevision;
    if (text === '' && clearing?.session === session && (this.draftRevisions?.get(session) ?? 0) > clearing.revision)
      return false;
    const moved = hasUnsentPrompt(this.drafts[session]) !== hasUnsentPrompt(text);
    delete this.drafts[session];
    this.drafts[session] = text;
    // Reset displayed text with the saved draft. `setDraft` overrides this copy during history navigation.
    this.boxText[session] = text;
    if (immediate) {
      void this.writeDrafts();
    } else {
      this.rememberDrafts();
    }
    if (moved) {
      this.postRail(true, 'holdDraft');
    }
    return moved;
  }

  // Batch ordinary draft persistence. Provider disposal writes remaining text.
  private rememberDrafts(): void {
    if (this.draftSave) {
      return;
    }
    this.draftSave = setTimeout(() => {
      this.draftSave = null;
      void this.writeDrafts();
    }, DRAFT_SAVE_MS);
  }

  // Persist reader-started ownership immediately, bounded by `SESSION_LIMIT`.
  private rememberStarted(session: string): void {
    this.startedHere.add(session);
    this.saved.started = [...this.startedHere].slice(-SESSION_LIMIT);
    void this.persistHostState().catch(() => {});
  }

  // Record that the reader sent input from the Prompt box to a session filed as an agent run or not yet classified,
  // or connected Remote Control to it. `sendPrompt` records a queued submission when it enters the queue.
  // An immediate send, `/compact`, or `/clear` records only after the agent accepts it.
  // An Arc agent-run launch is recorded even while its pending row files it as the reader's own.
  // Another session is recorded when its published row files it as an agent run or leaves it unclassified.
  // A reader session whose classification is still unknown can therefore enter the list and push an older entry out of the bound.
  // `successors` lists the sessions that a typed `/clear` or Codex `/new` moved to before the agent accepted it.
  // They inherit the record whatever their own rows say. `noteSessionMoved` passes a record to the successor of a later move.
  // `agentRuns` keeps the session, so `isAgentRunLaunch` and the prompt-cache request of its resumes do not change.
  private notePrompted(session: string, successors: readonly string[] = []): void {
    if (this.saved.prompted?.includes(session)) return;
    const row = this.sessionRows.find((entry) => entry.id === session);
    if (!this.isAgentRunLaunch(session) && (!row || row.agentRun === false)) return;
    const recorded = [session, ...successors];
    this.saved.prompted = [...new Set([...(this.saved.prompted ?? []), ...recorded])].slice(-SESSION_LIMIT);
    void this.persistHostState().catch(() => {});
    // Patch the published rows and post the session list, so the cards change before the next catalog refresh.
    const edges = this.sessionParentEdgeSet?.edges ?? new Map();
    const answers = new Map(
      recorded.map((id) => {
        const source = this.catalog?.sessions.find((entry) => entry.sessionId === id);
        return [id, source ? this.agentRunFor(source, edges) : false] as const;
      }),
    );
    this.sessionRows = this.sessionRows.map((entry) =>
      answers.has(entry.id) ? { ...entry, agentRun: answers.get(entry.id) ?? false } : entry,
    );
    this.postRail(true, 'notePrompted');
  }

  private importPromptRecovery(snapshot: unknown): Promise<void> {
    const merged = mergeSubmittedPrompts(this.saved.submittedPrompts, snapshot);
    this.saved.submittedPrompts = merged;
    void this.post({ type: 'promptRecovery', submittedPrompts: merged });
    const write = (this.submissionWrites ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        await this.persistHostState();
        await this.post({ type: 'promptRecovery', submittedPrompts: this.saved.submittedPrompts ?? [] });
      });
    this.submissionWrites = write;
    return write;
  }

  private capturePanelRecovery(host: PanelHost): Promise<void> {
    const request = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.panelRecoveryWaiters.delete(request);
        reject(new Error('The panel did not return its saved prompts.'));
      }, 10_000);
      this.panelRecoveryWaiters.set(request, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      void Promise.resolve(this.sendToHost(host, { type: 'requestPromptRecovery', request })).catch(reject);
    });
  }

  private confirmPromptOwner(id: string | undefined, owner: string, accepted = false): void {
    const attempt = this.saved.submittedPrompts?.find((entry) => entry.id === id);
    if (!attempt) return;
    void this.importPromptRecovery([
      { ...attempt, owner, accepted: attempt.accepted || accepted, ownerRevision: (attempt.ownerRevision ?? 0) + 1 },
    ]).catch(() => {
      void vscode.window.showInformationMessage(
        'Arc: the prompt remains available, but its destination could not be saved.',
      );
    });
  }

  private async acceptSubmission(
    text: string,
    session: string,
    revision: number,
    source: string,
    host: PanelHost,
    supplied?: SubmittedPrompt,
  ): Promise<void> {
    const sending = this.health?.begin('send', this.healthPanel(host).id);
    let result: 'rejected' | 'failed' | 'pending' = 'rejected';
    try {
      const state = this.stateFor(session, true);
      const draft = this.newDrafts[session];
      const cwd = state ? this.cwdForSession(state.agent, session) : null;
      const captured = state
        ? {
            ...state,
            comments: state.comments.slice(),
            submittedComments: commentsForActiveSubmission(state),
            submittedDraftRevision: revision,
            assets: state.assets?.slice(),
            draftCommentIds: state.draftCommentIds?.slice(),
            queued: state.queued.slice(),
            settings: { ...state.settings },
          }
        : null;
      const assets = (this.assets[session] ?? []).slice();
      const attempt = supplied ?? {
        id: crypto.randomUUID(),
        source,
        revision,
        text,
        order: (this.saved.submittedPrompts?.at(-1)?.order ?? 0) + 1,
      };
      const restore = (reason: SendRefusal) => {
        void this.post({ type: 'restoreDraft', session: source, text, revision, notice: sendRefusal(reason) });
      };
      this.submissionsInFlight ??= new Set();
      if (this.submissionsInFlight.has(session)) {
        restore('sending');
        return;
      }
      this.submissionsInFlight.add(session);
      // The submission is directing input from here on. Prompt retention can wait, so earlier observations of this
      // session, and of the workers it coordinates, go stale before it does.
      this.onReaderInput?.(session);
      this.submittingDrafts ??= new Map();
      if (captured)
        this.submittingDrafts.set(session, {
          revision,
          commentIds: captured.submittedComments.map((comment) => comment.id),
          assets,
        });
      for (const asset of assets) this.assetIdsInHandoff.add(asset.id);
      let retained = false;
      try {
        const validated = mergeSubmittedPrompts([attempt]);
        if (
          validated.length !== 1 ||
          attempt.text !== text ||
          attempt.source !== source ||
          attempt.revision !== revision
        )
          throw new Error('The prompt could not be retained.');
        const retention = this.health?.begin('retention', this.healthPanel(host).id);
        try {
          await this.importPromptRecovery(validated);
          retained = true;
        } finally {
          if (retention) this.health?.settle(retention, retained ? 'returned' : 'failed');
        }
        if (!captured || !this.stateFor(session, true)) {
          // A session that became available while the prompt was saved asks the reader to send again.
          restore(this.stateFor(session, true) ? 'changed' : this.sendRefusalFor(session));
          return;
        }
        if (
          !this.hosts.includes(host) ||
          this.panelSession(source, host) !== session ||
          this.cwdForSession(captured.agent, session) !== cwd
        ) {
          restore('changed');
          return;
        }
        const previous = this.promptOriginHost;
        this.promptOriginHost = host;
        this.clearingDraftRevision = { session, revision };
        try {
          const current = this.stateFor(session, true);
          if (!current) {
            restore(this.sendRefusalFor(session));
            return;
          }
          // A /fast that finished while the prompt was saved decides the speed of this launch.
          const ready = {
            ...captured,
            settings: carryServiceTier(captured.settings, current.settings.serviceTier),
            submittedRecoveryId: attempt.id,
            running: current.running,
            live: current.live,
            clearing: current.clearing,
            queued: current.queued,
            queueHandoffs: current.queueHandoffs,
            asks: current.asks,
          };
          const held = draft && this.newDrafts[session];
          const launchDraft = draft && held ? carryServiceTier(draft, held.serviceTier) : draft;
          this.sendPrompt(text, session, revision, source, ready, assets, launchDraft, attempt.id);
          result = 'pending';
        } finally {
          this.promptOriginHost = previous;
          this.clearingDraftRevision = null;
        }
      } catch {
        result = 'failed';
        restore(retained ? 'failed' : 'unsaved');
      } finally {
        this.submissionsInFlight.delete(session);
        this.submittingDrafts.delete(session);
        for (const asset of assets) if (!this.assetHandoffs.has(session)) this.assetIdsInHandoff.delete(asset.id);
        this.flushAgentQueue(session);
      }
    } finally {
      this.onReaderUnsent?.(session);
      if (sending) this.health?.settle(sending, result);
    }
  }

  // A caller that already pruned the sent book against the current recorded prompts passes that book, so it is not pruned again.
  private writeDrafts(sentPrompts?: Record<string, string[]>): Promise<void> {
    this.saved.drafts = normalizeDrafts(this.drafts);
    this.saved.sentPrompts = sentPrompts ?? sentPromptsToSave(this.sentPrompts, this.promptsBySession);
    this.saved.assets = normalizePromptAssetBook(this.assets);
    this.saved.queues = normalizeQueuedSubmissions(this.queues);
    this.saved.draftCommentIds = normalizeDraftCommentIds(this.draftCommentIds);
    return this.persistHostState();
  }

  // Route Send through the send-or-queue rules in `composerview.ts`.
  private sendPrompt(
    text: string,
    session: string,
    revision: number,
    browserSession: string = session,
    captured?: ComposerState,
    capturedAssets?: StoredPromptAsset[],
    capturedDraft?: NewSessionDraft,
    recoveryId?: string,
  ): void {
    const state = captured ?? this.stateFor(session, true);
    if (!state) {
      void this.post({
        type: 'restoreDraft',
        session: browserSession,
        text,
        revision,
        notice: sendRefusal(this.sendRefusalFor(session)),
      });
      return;
    }
    // Handle typed Codex `/rename` outside prompt delivery. Leave attachments, comments, and queued recovery available for the next prompt.
    const renamed = renameRequest(state.agent, text);
    if (renamed !== null) {
      this.holdDraft(state.sessionId, '');
      void this.renameFromComposer(state.sessionId, renamed, text, browserSession, revision);
      return;
    }
    // Run a Claude Remote Control toggle outside prompt delivery, before staging, attachments, and queueing.
    // Comments and files stay with the draft. The submitted record is settled, so it is never recovered as a prompt.
    const remote = remoteControlRequest(state.agent, text);
    if (remote === 'arguments') {
      this.showRemoteControlNotice({ outcome: 'arguments' });
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
      return;
    }
    if (remote === 'toggle') {
      this.holdDraft(state.sessionId, '');
      if (recoveryId) this.confirmPromptOwner(recoveryId, state.sessionId, true);
      void this.remoteControlFromComposer(state.sessionId);
      return;
    }
    // Run a Codex Fast toggle outside prompt delivery, before staging, comments, questions, and queueing.
    const fast = fastRequest(state.agent, text);
    if (fast === 'arguments') {
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision, notice: FAST_ARGUMENTS });
      return;
    }
    if (fast === 'toggle') {
      this.holdDraft(state.sessionId, '');
      if (recoveryId) this.confirmPromptOwner(recoveryId, state.sessionId, true);
      void this.fastFromComposer(state, text, browserSession, revision);
      return;
    }
    if (this.fastToggles?.has(state.sessionId)) {
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision, notice: sendRefusal('sending') });
      return;
    }
    if (this.assetHandoffs.has(state.sessionId)) {
      void vscode.window.showInformationMessage('Arc: wait for the attached prompt to be accepted.');
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
      return;
    }
    if (this.staging.has(state.sessionId)) {
      void vscode.window.showInformationMessage('Arc: wait for the attached files to finish staging.');
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
      return;
    }
    const heldAssets = capturedAssets ?? this.assets[state.sessionId] ?? [];
    const unsupported = unsupportedPromptAsset(state.agent, heldAssets);
    if (unsupported) {
      this.setAttachmentNotice(state.sessionId, attachmentRefusal('unsupported', unsupported.name));
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
      return;
    }
    if (claudePdfOverBudget(state.agent, heldAssets) !== null) {
      this.setAttachmentNotice(state.sessionId, attachmentRefusal('pdf-total'));
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
      return;
    }
    if (this.attachmentStorageDir && heldAssets.length > 0) {
      try {
        resolvePromptAssets(this.attachmentStorageDir, heldAssets);
      } catch (error) {
        this.setAttachmentNotice(
          state.sessionId,
          error instanceof Error && error.message ? error.message : attachmentRefusal('read'),
        );
        void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
        return;
      }
    }
    // Open panel-owned commands locally and clear their typed text.
    const opens = panelCommand(text);
    if (opens) {
      this.holdDraft(state.sessionId, '');
      void this.post({ type: 'openPick', control: opens });
      void this.post({ type: 'usage', usage: this.usagePayload() });
      // Open the control before asking its agent process for the contents.
      this.onPanelCommand?.(
        state.sessionId,
        state.agent,
        opens,
        this.newDrafts[state.sessionId] ?? null,
        this.cwdForSession(state.agent, state.sessionId),
      );
      return;
    }
    const recovery = state.queued.find((entry) => entry.delivery.phase === 'draft-recovery');
    if (
      recovery?.delivery.phase === 'draft-recovery' &&
      (text.trim() || commentsForActiveSubmission(state).length || heldAssets.length)
    ) {
      const restored = queueRecoverySubmission(
        recovery,
        text,
        commentsForActiveSubmission(state).map((comment) => comment.id),
        heldAssets,
        Date.now(),
        state.agent,
      );
      if (!restored) {
        return;
      }
      if (recoveryId) restored.recoveryId = recoveryId;
      const queued = state.queued.map((entry) => (entry === recovery ? restored : entry));
      if (!queuedSubmissionBookFits(this.queues, state.sessionId, queued)) {
        void vscode.window.showInformationMessage(
          'Arc: the waiting queue cannot retain this prompt. Drop a waiting prompt or shorten this one.',
        );
        void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
        return;
      }
      this.notePrompted(state.sessionId);
      this.onReaderDirected?.(state.sessionId);
      this.queues[state.sessionId] = queued;
      this.holdDraft(state.sessionId, '');
      this.releaseSubmittedCommentClaims(state);
      if (heldAssets.length) {
        const carriedIds = new Set(heldAssets.map((asset) => asset.id));
        const remaining = (this.assets[state.sessionId] ?? []).filter((asset) => !carriedIds.has(asset.id));
        if (remaining.length) this.assets[state.sessionId] = remaining;
        else delete this.assets[state.sessionId];
      }
      this.answerOpenAsks(state.sessionId, 'queue');
      void this.writeDrafts().then(() => this.flushQueue(state.sessionId));
      void this.post({ type: 'usage', usage: this.usagePayload() });
      return;
    }
    // A control turn cannot overlap the session's active turn. Classify it before the
    // ordinary send decision because both supported agents accept a prompt while running.
    const compaction = compactAction(
      state.agent,
      text,
      state.running || state.clearing || this.queueHandoffInProgress(state),
    );
    if (compaction) {
      if (compaction === 'queue') {
        const queuedCommentIds = commentsForActiveSubmission(state).map((comment) => comment.id);
        const queuedAssets = heldAssets;
        const queued =
          queuedCommentIds.length || queuedAssets.length
            ? queueSubmissionAfter(
                state.queued,
                crypto.randomUUID(),
                text,
                queuedCommentIds,
                queuedAssets,
                Date.now(),
                state.clearing,
                { agent: state.agent, owner: state.sessionId },
              )
            : queueAfter(state.queued, crypto.randomUUID(), text, Date.now(), state.clearing, {
                agent: state.agent,
                owner: state.sessionId,
              });
        if (queued.length === state.queued.length || !queuedSubmissionBookFits(this.queues, state.sessionId, queued)) {
          void vscode.window.showInformationMessage(
            'Arc: the waiting queue cannot retain this prompt. Drop a waiting prompt or shorten this one.',
          );
          void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
          return;
        }
        this.notePrompted(state.sessionId);
        this.onReaderDirected?.(state.sessionId);
        this.holdDraft(state.sessionId, '');
        this.queues[state.sessionId] = recoveryId
          ? queued.map((entry, index) => (index === queued.length - 1 ? { ...entry, recoveryId } : entry))
          : queued;
        this.releaseSubmittedCommentClaims(state);
        if (queuedAssets.length) {
          const carriedIds = new Set(heldAssets.map((asset) => asset.id));
          const remaining = (this.assets[state.sessionId] ?? []).filter((asset) => !carriedIds.has(asset.id));
          if (remaining.length) this.assets[state.sessionId] = remaining;
          else delete this.assets[state.sessionId];
        }
        void this.writeDrafts();
        this.answerOpenAsks(state.sessionId, compaction);
        void this.post({ type: 'usage', usage: this.usagePayload() });
      } else {
        this.holdDraft(state.sessionId, '');
        this.answerOpenAsks(state.sessionId, compaction);
        this.startCompaction(state, null, true);
      }
      return;
    }
    const clear = clearAction(state.agent, text, state.running || state.clearing || this.queueHandoffInProgress(state));
    if (clear) {
      if (this.contextSource) this.invalidateContext(state.sessionId);
      const request = clearRequest(state.agent, text);
      if (clear === 'queue' || request?.command === 'new') {
        const queuedCommentIds = commentsForActiveSubmission(state).map((comment) => comment.id);
        const queuedAssets = heldAssets;
        const queued =
          queuedCommentIds.length || queuedAssets.length
            ? queueSubmissionAfter(
                state.queued,
                crypto.randomUUID(),
                text,
                queuedCommentIds,
                queuedAssets,
                Date.now(),
                state.clearing,
                { agent: state.agent, owner: state.sessionId },
              )
            : queueAfter(state.queued, crypto.randomUUID(), text, Date.now(), state.clearing, {
                agent: state.agent,
                owner: state.sessionId,
              });
        if (queued.length === state.queued.length || !queuedSubmissionBookFits(this.queues, state.sessionId, queued)) {
          void vscode.window.showInformationMessage(
            'Arc: the waiting queue cannot retain this prompt. Drop a waiting prompt or shorten this one.',
          );
          void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
          return;
        }
        this.notePrompted(state.sessionId);
        this.onReaderDirected?.(state.sessionId);
        this.holdDraft(state.sessionId, '');
        this.queues[state.sessionId] = recoveryId
          ? queued.map((entry, index) => (index === queued.length - 1 ? { ...entry, recoveryId } : entry))
          : queued;
        this.releaseSubmittedCommentClaims(state);
        if (queuedAssets.length) {
          const carriedIds = new Set(heldAssets.map((asset) => asset.id));
          const remaining = (this.assets[state.sessionId] ?? []).filter((asset) => !carriedIds.has(asset.id));
          if (remaining.length) this.assets[state.sessionId] = remaining;
          else delete this.assets[state.sessionId];
        }
        void this.writeDrafts();
        this.answerOpenAsks(state.sessionId, clear);
        void this.post({ type: 'usage', usage: this.usagePayload() });
        if (!state.running && !state.clearing) {
          this.flushQueue(state.sessionId);
        }
      } else {
        this.holdDraft(state.sessionId, '');
        this.answerOpenAsks(state.sessionId, clear);
        this.startClear(state, null, text, true);
      }
      return;
    }
    const meant = sendAction({ ...state, onScreen: text });
    if (meant === 'nothing') {
      // Restore the browser's cleared text with its exact submission revision when host state refuses Send.
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision, notice: sendRefusal('empty') });
      return;
    }
    if (meant === 'queue') {
      const queuedAssets = heldAssets;
      const queued = queueSubmissionAfter(
        state.queued,
        crypto.randomUUID(),
        text,
        commentsForActiveSubmission(state).map((comment) => comment.id),
        queuedAssets,
        Date.now(),
        state.clearing,
        { agent: state.agent, owner: state.sessionId },
      );
      if (queued.length === state.queued.length || !queuedSubmissionBookFits(this.queues, state.sessionId, queued)) {
        void vscode.window.showInformationMessage(
          'Arc: the waiting queue cannot retain this prompt. Drop a waiting prompt or shorten this one.',
        );
        void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
        return;
      }
      this.notePrompted(state.sessionId);
      this.onReaderDirected?.(state.sessionId);
      this.holdDraft(state.sessionId, '');
      this.queues[state.sessionId] = recoveryId
        ? queued.map((entry, index) => (index === queued.length - 1 ? { ...entry, recoveryId } : entry))
        : queued;
      this.releaseSubmittedCommentClaims(state);
      if (queuedAssets.length) {
        const carriedIds = new Set(heldAssets.map((asset) => asset.id));
        const remaining = (this.assets[state.sessionId] ?? []).filter((asset) => !carriedIds.has(asset.id));
        if (remaining.length) this.assets[state.sessionId] = remaining;
        else delete this.assets[state.sessionId];
      }
      void this.writeDrafts();
      this.answerOpenAsks(state.sessionId, meant);
      void this.post({ type: 'usage', usage: this.usagePayload() });
      return;
    }
    this.onReaderDirected?.(state.sessionId);
    this.holdDraft(state.sessionId, '');
    this.answerOpenAsks(state.sessionId, meant);
    this.send(state, text, null, capturedDraft, capturedAssets, recoveryId);
  }

  // Answer this session's blocking requests when `asksAnsweredBySend` permits it. The prompt that follows carries the reader's answer.
  private answerOpenAsks(session: string, meant: PressMeaning): void {
    const waiting = this.asks.filter(
      (entry) => entry.session === session && !(entry.ask.kind === 'question' && entry.ask.recovery),
    );
    for (const open of asksAnsweredBySend(meant, waiting)) {
      void this.onAnswerAsk?.(session, open.ask.id, ANSWERED_IN_PROMPT);
    }
  }

  // The one place a prompt leaves for an agent. The reader's text goes with the comments
  // they left on this session's turns, assembled in `composerview.ts`, and those
  // comments then go.
  private send(
    state: ComposerState,
    text: string,
    queued: QueuedSubmission | null = null,
    capturedDraft?: NewSessionDraft,
    capturedAssets?: StoredPromptAsset[],
    recoveryId?: string,
  ): void {
    if (this.contextSource) this.invalidateContext(state.sessionId);
    // Recognize control commands before assembling ordinary prompt text and comments.
    if (compactSubmission(state.agent, text) && !queued) {
      this.startCompaction(state, queued, true);
      return;
    }
    if (clearSubmission(state.agent, text) && !queued) {
      this.startClear(state, queued, undefined, true);
      return;
    }
    // Add ordinary outgoing prompts to recall history after local-command and queue handling.
    this.sentPrompts[state.sessionId] = sentAfter(this.sentPrompts[state.sessionId] ?? [], text);
    // Capture submitted comments before delivery. Later comments remain available for another prompt.
    const carried = commentsForActiveSubmission(state);
    const going = agentPromptToSend({ ...state, draft: text });
    const carriedAssets = storedAssetsForPrompt(
      queued?.assets ?? capturedAssets ?? this.assets[state.sessionId] ?? [],
      going.assets,
    );
    const assetHandoff = carriedAssets.length ? this.assetCompletions.begin() : null;
    if (carriedAssets.length) {
      this.assetHandoffs.add(state.sessionId);
    }
    for (const asset of carriedAssets) {
      this.assetIdsInHandoff.add(asset.id);
    }
    // Live cards use the assembled prompt, including comment-only and attachment-only submissions.
    const display = going.text || `Attached: ${going.assets.map((asset) => asset.name).join(', ')}`;
    const pressed = this.noteLive(state, 'prompt', display, carriedAssets);
    if (this.promptOriginHost) {
      this.livePressHosts.set(state.sessionId + '\0' + pressed, this.promptOriginHost);
    }
    this.clearAttachmentNotice(state.sessionId);
    const draft = capturedDraft ?? this.newDrafts[state.sessionId];
    let pendingTurnId: number | undefined;
    const onSubmitted = (session: string, turnId: number) => {
      if (this.disposed || !session || !(this.live[state.sessionId] ?? []).some((one) => one.at === pressed)) return;
      if (pendingTurnId !== undefined) this.forgetPendingResponses(pendingTurnId);
      pendingTurnId = turnId;
      const timer = setTimeout(() => this.forgetPendingResponses(turnId), LIVE_PRESS_LIMIT_MS);
      timer.unref?.();
      this.pendingResponseOwners.set(turnId, { session, source: state.sessionId, at: pressed, timer });
    };
    const went = draft
      ? this.onSendDraftPrompt?.(draft, going, onSubmitted)
      : this.onSendPrompt?.(
          state.agent,
          state.sessionId,
          this.cwdForSession(state.agent, state.sessionId),
          going,
          onSubmitted,
        );
    this.readerDeliveries ??= new Map();
    this.readerDeliveries.set(state.sessionId, (this.readerDeliveries.get(state.sessionId) ?? 0) + 1);
    // Delivery status controls live-card settlement and removal of submitted comments.
    void Promise.resolve(went)
      .then((answer) => {
        if (this.disposed) return;
        const delivery = answer ?? {
          delivered: false,
          reason: 'No agent handoff is available. Restore this prompt and try again.',
        };
        if (delivery.delivered && (recoveryId ?? queued?.recoveryId))
          this.confirmPromptOwner(recoveryId ?? queued?.recoveryId, delivery.session || state.sessionId, true);
        let adopted = false;
        let assetSession = state.sessionId;
        if (draft && delivery.delivered && delivery.session) {
          try {
            this.adoptDraft(draft.draftId, delivery.session, draft, state.settings);
          } catch (error) {
            delivery.delivered = false;
            delivery.reason = error instanceof Error ? error.message : 'The new session could not be adopted.';
          }
          adopted = delivery.delivered;
          if (adopted) {
            assetSession = delivery.session;
            const sourceHostKey = state.sessionId + '\0' + pressed;
            const originHost = this.livePressHosts.get(sourceHostKey);
            if (originHost) {
              this.livePressHosts.delete(sourceHostKey);
              this.livePressHosts.set(delivery.session + '\0' + pressed, originHost);
            }
          }
        }
        if (queued) {
          const held = this.queues[state.sessionId] ?? [];
          const reason = delivery.reason || 'The agent did not accept this prompt.';
          this.queues[state.sessionId] = delivery.delivered
            ? queueAfterAcceptedRecovery(queueWithout(held, queued.id), queued)
            : queued.delivery.phase === 'source-delivery'
              ? queueSourceFailed(held, queued.id, reason)
              : queued.delivery.phase === 'successor-delivery'
                ? queueSuccessorFailed(held, queued.id, reason)
                : held.map((entry) =>
                    entry.id === queued.id
                      ? { ...entry, reason, delivery: { phase: 'recovery', owner: state.sessionId, reason } }
                      : entry,
                  );
          if (!this.queues[state.sessionId].length) {
            delete this.queues[state.sessionId];
          }
          void this.writeDrafts();
        }
        if (!queued && delivery.delivered) {
          // A queued submission was recorded when it entered the queue. An immediate send is recorded once the agent accepts it.
          this.notePrompted(state.sessionId);
          if (this.draftCommentIds[assetSession]?.length) this.releaseSubmittedCommentClaims(state, assetSession);
          this.queues[state.sessionId] = queueAfterAcceptedRecovery(this.queues[state.sessionId] ?? []);
          if (!this.queues[state.sessionId].length) {
            delete this.queues[state.sessionId];
          }
          void this.writeDrafts().then(() => this.flushQueue(state.sessionId));
        }
        this.dropCarriedComments(carried, delivery.delivered);
        this.dropCarriedAssets(
          assetSession,
          delivery.session || assetSession,
          carriedAssets,
          delivery.delivered,
          assetHandoff,
          delivery.turnId,
        );
        if (queued && !delivery.delivered) {
          this.forgetLivePress(state.sessionId, pressed);
          this.queueHandoffs.delete(queued.id);
          void this.post({ type: 'usage', usage: this.usagePayload() });
        } else {
          this.livePressAnswered(
            draft && delivery.delivered && delivery.session ? delivery.session : state.sessionId,
            pressed,
            delivery,
          );
        }
        if (adopted) {
          this.refreshFrom('open-asks', true);
        }
      })
      .finally(() => {
        if (pendingTurnId !== undefined) this.forgetPendingResponses(pendingTurnId);
        this.assetHandoffs.delete(state.sessionId);
        if (queued) {
          this.queueHandoffs.delete(queued.id);
        }
        const remaining = (this.readerDeliveries.get(state.sessionId) ?? 1) - 1;
        if (remaining) this.readerDeliveries.set(state.sessionId, remaining);
        else this.readerDeliveries.delete(state.sessionId);
        this.onReaderUnsent?.(state.sessionId);
        this.flushAgentQueue(state.sessionId);
      });
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private releaseSubmittedCommentClaims(state: ComposerState, session = state.sessionId): void {
    if (
      state.submittedDraftRevision !== undefined &&
      (this.draftRevisions?.get(session) ?? 0) > state.submittedDraftRevision
    )
      return;
    const submitted = new Set(state.draftCommentIds ?? []);
    const left = (this.draftCommentIds[session] ?? []).filter((id) => !submitted.has(id));
    if (left.length) this.draftCommentIds[session] = left;
    else delete this.draftCommentIds[session];
  }

  // Remove only the comments carried by a delivered prompt.
  private dropCarriedComments(carried: readonly TurnComment[], delivered: boolean): void {
    const left = commentsAfterSend(this.saved.comments, carried, delivered);
    if (left.length === this.saved.comments.length) {
      return;
    }
    this.saved.comments = left;
    void this.persistHostState().catch(() => {});
    // Update every attached host's comment copy.
    void this.post({ type: 'notes', comments: this.saved.comments });
    this.postRail(true, 'dropCarriedComments');
  }

  private dropCarriedAssets(
    descriptorSession: string,
    deliverySession: string,
    carried: readonly StoredPromptAsset[],
    delivered: boolean,
    handoff: number | null,
    turnId?: number,
  ): void {
    const completedDuringHandoff = handoff !== null && this.assetCompletions.finish(handoff, deliverySession);
    for (const asset of carried) {
      this.assetIdsInHandoff.delete(asset.id);
    }
    const carriedIds = new Set(carried.map((asset) => asset.id));
    if (delivered) {
      const left = (this.assets[descriptorSession] ?? []).filter((asset) => !carriedIds.has(asset.id));
      if (left.length) {
        this.assets[descriptorSession] = left;
      } else {
        delete this.assets[descriptorSession];
      }
      this.writeAssets();
    }
    if (!this.attachmentStorageDir) {
      return;
    }
    if (!delivered) {
      const disposable = promptAssetsSafeToDelete(this.promptAssetReferences(), this.assetIdsInHandoff, carried);
      if (disposable.length) {
        void deleteStagedPromptAssets(this.attachmentStorageDir, disposable).catch((error) => {
          void vscode.window.showErrorMessage(`Arc: ${(error as Error).message}`);
        });
      }
      return;
    }
    if (completedDuringHandoff || (turnId !== undefined && this.completedAssetTurns.delete(turnId))) {
      void deleteStagedPromptAssets(this.attachmentStorageDir, carried).catch((error) => {
        void vscode.window.showErrorMessage(`Arc: ${(error as Error).message}`);
      });
      return;
    }
    this.deferredAssetDeletes[deliverySession] = [
      ...(this.deferredAssetDeletes[deliverySession] ?? []),
      { turnId: turnId ?? null, assets: [...carried] },
    ];
  }

  public recordDeliveredPromptTurn(session: string, turnId: number): void {
    if (!this.attachmentStorageDir) {
      return;
    }
    if (this.completedAssetTurns.delete(turnId)) {
      return;
    }
    this.deferredAssetDeletes[session] = [...(this.deferredAssetDeletes[session] ?? []), { turnId, assets: [] }];
  }

  // `ended` names one turn a result closed, or every turn an idle report settled.
  public releaseDeliveredPromptAssets(session: string, all: boolean = false, ended?: number | readonly number[]): void {
    if (all) {
      this.assetCompletions.complete(session);
    }
    const batches = this.deferredAssetDeletes[session] ?? [];
    const batchTurnIds = batches.map((batch) => batch.turnId);
    const release = promptAssetReleaseIndexes(batchTurnIds, all, ended);
    // A turn whose batch is not booked yet releases that batch when it arrives.
    const endedTurnIds = ended === undefined ? [] : typeof ended === 'number' ? [ended] : ended;
    if (!release.length || !all) {
      for (const id of endedTurnIds) {
        if (!batchTurnIds.includes(id)) this.completedAssetTurns.add(id);
      }
    }
    if (!release.length) {
      return;
    }
    if (!this.attachmentStorageDir) {
      return;
    }
    const selected = new Set(release);
    const heldBatches = batches.filter((_, index) => selected.has(index));
    const held = heldBatches.flatMap((batch) => batch.assets);
    const left = batches.filter((_, index) => !selected.has(index));
    if (left.length) {
      this.deferredAssetDeletes[session] = left;
    } else {
      delete this.deferredAssetDeletes[session];
    }
    if (!held.length) {
      return;
    }
    void deleteStagedPromptAssets(this.attachmentStorageDir, held).catch((error) => {
      this.deferredAssetDeletes[session] = [...heldBatches, ...(this.deferredAssetDeletes[session] ?? [])];
      void vscode.window.showErrorMessage(`Arc: ${(error as Error).message}`);
    });
  }

  // Request compaction without submitting or clearing the draft, attachments, or comments.
  private compact(session: string): void {
    const state = this.stateFor(session);
    const command = state ? compactCommand(state.agent) : '';
    if (!state || !command) {
      return;
    }
    if (compactAction(state.agent, command, state.running || this.queueHandoffInProgress(state)) === 'queue') {
      // The context figure is separate from the box, so queuing its command leaves the
      // reader's draft exactly where it was.
      const queued = queueAfter(state.queued, crypto.randomUUID(), command, Date.now(), false, {
        agent: state.agent,
        owner: state.sessionId,
      });
      if (queued.length === state.queued.length || !queuedSubmissionBookFits(this.queues, state.sessionId, queued)) {
        void vscode.window.showInformationMessage(
          'Arc: the waiting queue cannot retain this compaction request. Drop a waiting prompt and try again.',
        );
        return;
      }
      this.onReaderDirected?.(state.sessionId);
      this.queues[state.sessionId] = queued;
      void this.writeDrafts();
      void this.post({ type: 'usage', usage: this.usagePayload() });
      return;
    }
    this.startCompaction(state);
  }

  // Show a compaction the agent requested for its own session with the live card a reader-started compaction shows.
  // The card does not count as a pending control. The returned callback settles it the way a reader-started compaction settles.
  public noteAgentCompaction(
    agent: AgentKind,
    session: string,
  ): (outcome: { turnId: unknown } | { error: unknown }) => void {
    const running = sessionRunning([...this.running], agent, session);
    const pressed = this.noteLive({ sessionId: session, agent, running }, 'compact', '', [], true);
    void this.post({ type: 'usage', usage: this.usagePayload() });
    return (outcome) =>
      this.livePressAnswered(
        session,
        pressed,
        'error' in outcome
          ? failedCompactionDelivery(agent, outcome.error)
          : typeof outcome.turnId === 'number'
            ? { delivered: true, reason: '', turnId: outcome.turnId }
            : { delivered: true, reason: '' },
      );
  }

  // Show or end a compaction the agent runs on its own inside a running turn. Codex can run more than one
  // compaction item at once, so the card stays until the last one ends.
  public noteAutomaticCompaction(
    agent: AgentKind,
    session: string,
    edge: 'start' | 'end',
    itemId: string | null,
  ): void {
    const item = itemId ?? '';
    const held = this.automaticCompactions?.get(session);
    if (edge === 'start') {
      if (held?.items.has(item)) return;
      if (held) held.items.add(item);
      else (this.automaticCompactions ??= new Map()).set(session, { agent, at: Date.now(), items: new Set([item]) });
    } else {
      if (!held?.items.delete(item)) return;
      if (!held.items.size) this.automaticCompactions!.delete(session);
    }
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // `prompted` marks a compaction the reader typed in the Prompt box. It is recorded once the agent accepts it.
  private startCompaction(state: ComposerState, queued: QueuedSubmission | null = null, prompted = false): void {
    this.onReaderDirected?.(state.sessionId);
    if (this.contextSource) this.invalidateContext(state.sessionId);
    // Create an empty live compaction card before agent delivery.
    const pressed = this.noteLive(state, 'compact', '');
    // Settle the compaction card from delivery status, retaining failures for the reader.
    const settle = (delivery: PromptDelivery): void => {
      if (queued) {
        const held = this.queues[state.sessionId] ?? [];
        this.queues[state.sessionId] = delivery.delivered
          ? queueWithout(held, queued.id)
          : held.map((entry) =>
              entry.id === queued.id
                ? { ...entry, reason: delivery.reason || 'The agent did not accept this compaction request.' }
                : entry,
            );
        if (!this.queues[state.sessionId].length) {
          delete this.queues[state.sessionId];
        }
        void this.writeDrafts();
      }
      if (delivery.delivered && delivery.turnId !== undefined) {
        this.recordDeliveredPromptTurn(state.sessionId, delivery.turnId);
      }
      if (prompted && delivery.delivered) this.notePrompted(state.sessionId);
      if (queued && !delivery.delivered) {
        this.forgetLivePress(state.sessionId, pressed);
        this.queueHandoffs.delete(queued.id);
        void this.post({ type: 'usage', usage: this.usagePayload() });
      } else {
        this.livePressAnswered(state.sessionId, pressed, delivery);
      }
    };
    void Promise.resolve()
      .then(() => this.onCompact?.(state.agent, state.sessionId, this.cwdForSession(state.agent, state.sessionId)))
      .then(
        (answer) =>
          settle(
            answer ?? {
              delivered: false,
              reason: 'No agent handoff is available.',
            },
          ),
        (error) =>
          settle({
            delivered: false,
            reason: error instanceof Error ? error.message : 'The compaction request failed.',
          }),
      )
      .finally(() => {
        if (queued) {
          this.queueHandoffs.delete(queued.id);
        }
      });
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private finishClearSettlement(settlement: ClearSettlement): void {
    const delivery = settlement.delivery;
    if (!delivery || this.clearSettlements.get(settlement.session) !== settlement) {
      return;
    }
    if (delivery.delivered && settlement.session === settlement.source) {
      return;
    }
    if (delivery.delivered && settlement.recoveryId)
      this.confirmPromptOwner(settlement.recoveryId, settlement.session, true);
    this.clearSettlements.delete(settlement.session);
    const session = settlement.session;
    const held = this.queues[session] ?? [];
    if (settlement.preservePayload && settlement.queued) {
      if (!delivery.delivered) {
        const reason = delivery.reason || 'The agent did not open the new session.';
        this.queues[session] = queueResetFailed(
          held,
          settlement.queued.id,
          settlement.source,
          reason,
          settlement.resetId,
        );
      }
    } else {
      const withoutClear = settlement.queued ? queueWithout(held, settlement.queued.id) : held;
      this.queues[session] = withoutClear.map((entry) => {
        if (entry.delivery?.phase === 'queued' && entry.delivery.barrier === settlement.resetId) {
          return { ...entry, delivery: { phase: 'queued' as const, owner: session } };
        }
        const legacy = entry as QueuedSubmission & { heldForClear?: boolean };
        return legacy.heldForClear ? { ...legacy, heldForClear: undefined } : entry;
      });
    }
    if (!this.queues[session].length) {
      delete this.queues[session];
    }
    if (settlement.queued) {
      this.queueHandoffs.delete(settlement.queued.id);
    }
    if (!delivery.delivered) {
      const failedState = this.stateFor(session) ?? { ...settlement.state, sessionId: session };
      const pressed = this.noteLive(failedState, 'clear', '');
      this.livePressAnswered(session, pressed, delivery);
    }
    void this.writeDrafts().then(() => this.flushQueue(session));
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private cancelClearSettlement(session: string, reason: string): void {
    const settlement =
      this.clearSettlements.get(session) ??
      [...this.clearSettlements.values()].find((entry) => entry.source === session);
    if (!settlement) {
      return;
    }
    settlement.delivery = { delivered: false, reason };
    this.finishClearSettlement(settlement);
  }

  // `prompted` marks a clear the reader typed in the Prompt box. It is recorded once the agent accepts it.
  private startClear(
    state: ComposerState,
    queued: QueuedSubmission | null = null,
    text: string = '/clear',
    prompted = false,
  ): void {
    if (this.contextSource) this.invalidateContext(state.sessionId);
    const request = clearRequest(state.agent, text);
    if (!request) {
      return;
    }
    this.onReaderDirected?.(state.sessionId);
    const queuedResetId = queued?.delivery && 'resetId' in queued.delivery ? queued.delivery.resetId : undefined;
    const settlement: ClearSettlement = {
      source: state.sessionId,
      session: state.sessionId,
      state,
      queued,
      request: request.command,
      resetId: queuedResetId ?? (request.command === 'new' && queued ? queued.id : `clear:${state.sessionId}`),
      preservePayload:
        request.command === 'new' || Boolean(queued && (queued.commentIds.length || queued.assets.length)),
      successors: [],
      delivery: null,
      ...((state.submittedRecoveryId ?? queued?.recoveryId)
        ? { recoveryId: state.submittedRecoveryId ?? queued?.recoveryId }
        : {}),
    };
    this.clearSettlements.set(state.sessionId, settlement);
    const settle = (delivery: PromptDelivery): void => {
      settlement.delivery = delivery;
      // Record the session where the reader typed `/clear` or Codex `/new`, and the successors that its moves named so far.
      // A move in the call below passes the record to its successor.
      if (prompted && delivery.delivered) this.notePrompted(settlement.source, settlement.successors);
      if (delivery.delivered && delivery.session && delivery.session !== settlement.session) {
        this.noteSessionMoved(
          settlement.session,
          delivery.session,
          state.agent,
          this.cwdForSession(state.agent, settlement.session),
        );
      }
      this.finishClearSettlement(settlement);
    };
    void Promise.resolve()
      .then(() =>
        this.onClear?.(state.agent, state.sessionId, this.cwdForSession(state.agent, state.sessionId), request.name),
      )
      .then(
        (answer) =>
          settle(
            answer ?? {
              delivered: false,
              reason: 'No agent handoff is available.',
            },
          ),
        (error) =>
          settle({
            delivered: false,
            reason: error instanceof Error ? error.message : 'The clear request failed.',
          }),
      )
      .finally(() => {
        if (queued) {
          this.queueHandoffs.delete(queued.id);
        }
      });
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private dequeue(id: string, session: string): void {
    const state = this.composerStateFor(session);
    if (!state) {
      return;
    }
    const removed = queuedSubmission(state.queued, id);
    if (!removed || this.queueHandoffs.has(id) || this.queuedEditReservations.has(id)) {
      return;
    }
    this.onReaderDirected?.(state.sessionId);
    if (removed.origin === 'agent') this.agentMessages.delete(id);
    this.queues[state.sessionId] = queueAfterClearRecovery(state.agent, queueWithout(state.queued, id), removed);
    if (!this.queues[state.sessionId].length) {
      delete this.queues[state.sessionId];
    }
    if (!(this.queues[state.sessionId] ?? []).some(queueCanDrain)) this.pendingQueueDrains.delete(state.sessionId);
    this.onReaderUnsent?.(state.sessionId);
    void this.writeDrafts().then(() => {
      this.flushQueue(state.sessionId);
      if (!this.attachmentStorageDir || !removed.assets.length) {
        return;
      }
      const disposable = promptAssetsSafeToDelete(this.promptAssetReferences(), this.assetIdsInHandoff, removed.assets);
      if (!disposable.length) {
        return;
      }
      void deleteStagedPromptAssets(this.attachmentStorageDir, disposable).catch(() => {
        this.setAttachmentNotice(state.sessionId, attachmentRefusal('read', disposable[0]?.name));
      });
    });
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Reserve a queued submission for editing in the prompt box. Transfer it only after the browser accepts the offer.
  private requestQueuedEdit(
    id: string,
    session: string,
    revision: number,
    host: PanelHost,
    browserSession: string = session,
  ): void {
    const state = this.composerStateFor(session);
    if (
      !state ||
      this.queueHandoffs.has(id) ||
      this.queuedEditReservations.has(id) ||
      this.queuedEditOffers.has(host)
    ) {
      return;
    }
    const wanted = state.queued.find((queued) => queued.id === id);
    if (!wanted) {
      return;
    }
    const submitting = this.submittingDrafts?.get(state.sessionId);
    const activeText =
      submitting && (this.draftRevisions?.get(state.sessionId) ?? 0) <= submitting.revision ? '' : state.draft;
    const activeCommentIds = commentsForActiveSubmission(state)
      .map((comment) => comment.id)
      .filter((id) => !submitting?.commentIds.includes(id));
    const activeAssets = (this.assets[state.sessionId] ?? []).filter(
      (asset) => !submitting?.assets?.some((reserved) => reserved.id === asset.id),
    );
    const [replacement] = queueSubmissionAfter(
      [],
      crypto.randomUUID(),
      activeText,
      activeCommentIds,
      activeAssets,
      Date.now(),
      false,
      { agent: state.agent, owner: state.sessionId },
    );
    const activeHasContent = activeText.trim().length > 0 || activeCommentIds.length > 0 || activeAssets.length > 0;
    if (activeHasContent && !replacement) {
      void vscode.window.showInformationMessage(
        'Arc: the active draft cannot be retained while editing this waiting prompt. Shorten it and try again.',
      );
      return;
    }
    this.onReaderDirected?.(state.sessionId);
    this.queuedEditReservations.add(id);
    this.queuedEditOffers.set(host, {
      id,
      session: state.sessionId,
      browserSession,
      revision,
    });
    void this.sendToHost(host, {
      type: 'takeQueuedDraft',
      session: browserSession,
      text: wanted.text,
      revision,
      value: id,
    }).then((posted) => {
      if (!posted) {
        this.releaseQueuedEditOffer(host);
      }
    });
  }

  private releaseQueuedEditOffer(host: PanelHost, resumeQueue = true): void {
    const offered = this.queuedEditOffers.get(host);
    if (!offered) {
      return;
    }
    this.queuedEditOffers.delete(host);
    this.queuedEditReservations.delete(offered.id);
    if (resumeQueue) {
      this.flushQueue(this.panelSession(offered.session));
    }
  }

  private acceptQueuedEdit(
    id: string,
    session: string,
    revision: number,
    currentRevision: number,
    accepted: boolean,
    host: PanelHost,
  ): void {
    const offered = this.queuedEditOffers.get(host);
    if (
      !offered ||
      offered.id !== id ||
      offered.revision !== revision ||
      this.panelSession(offered.session) !== this.panelSession(session)
    ) {
      return;
    }
    const queueSession = this.panelSession(offered.session);
    this.releaseQueuedEditOffer(host, false);
    if (!accepted) {
      this.flushQueue(queueSession);
      return;
    }
    const state = this.composerStateFor(queueSession);
    if (!state) {
      this.flushQueue(queueSession);
      return;
    }
    // Exchange the queued submission with active draft content so neither prompt is overwritten.
    const submitting = this.submittingDrafts?.get(state.sessionId);
    const activeText =
      submitting && (this.draftRevisions?.get(state.sessionId) ?? 0) <= submitting.revision ? '' : state.draft;
    const activeCommentIds = commentsForActiveSubmission(state)
      .map((comment) => comment.id)
      .filter((id) => !submitting?.commentIds.includes(id));
    const activeAssets = (this.assets[state.sessionId] ?? []).filter(
      (asset) => !submitting?.assets?.some((reserved) => reserved.id === asset.id),
    );
    const [replacement] = queueSubmissionAfter(
      [],
      crypto.randomUUID(),
      activeText,
      activeCommentIds,
      activeAssets,
      Date.now(),
      false,
      { agent: state.agent, owner: state.sessionId },
    );
    const activeHasContent = activeText.trim().length > 0 || activeCommentIds.length > 0 || activeAssets.length > 0;
    if (activeHasContent && !replacement) {
      void this.sendToHost(host, {
        type: 'restoreDraft',
        session: offered.browserSession,
        text: state.draft,
        revision: currentRevision,
      });
      this.flushQueue(queueSession);
      return;
    }
    const swap = queueEdit(state.queued, id, replacement ?? null);
    if (!swap) {
      this.flushQueue(queueSession);
      return;
    }
    if (!queuedSubmissionBookFits(this.queues, state.sessionId, swap.queued)) {
      void this.sendToHost(host, {
        type: 'restoreDraft',
        session: offered.browserSession,
        text: state.draft,
        revision: currentRevision,
      });
      this.flushQueue(queueSession);
      return;
    }
    const wanted = swap.submission;
    if (wanted.origin === 'agent') this.agentMessages.delete(id);
    this.onReaderDirected?.(state.sessionId);
    this.queues[state.sessionId] = swap.queued;
    if (!swap.queued.length) {
      delete this.queues[state.sessionId];
    }
    if (!swap.queued.some(queueCanDrain)) this.pendingQueueDrains.delete(state.sessionId);
    this.onReaderUnsent?.(state.sessionId);
    if (wanted.assets.length) {
      this.assets[state.sessionId] = wanted.assets.map((asset) => ({ ...asset }));
    } else {
      delete this.assets[state.sessionId];
    }
    if (wanted.commentIds.length) {
      this.draftCommentIds[state.sessionId] = [...wanted.commentIds];
    } else {
      delete this.draftCommentIds[state.sessionId];
    }
    this.holdDraft(state.sessionId, wanted.text, false, currentRevision);
    void this.writeDrafts().then(() => this.flushQueue(state.sessionId));
    // The browser accepted the prompt text before this composer update.
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Broadcast turn read-state changes to all attached hosts.
  public setRead(key: string, read: boolean): void {
    void this.post({ type: 'setRead', key, read });
  }

  // Broadcast the comment-editor request. Only the host with a matching context-menu selection opens it.
  public openComment(key: string): void {
    void this.post({ type: 'openComment', key });
  }

  public async openLinkFromMenu(raw: unknown, opening: LinkOpening): Promise<void> {
    if (!raw || typeof raw !== 'object') return;
    const context = raw as Record<string, unknown>;
    const destination = parseLinkDestination(context.linkDestination);
    const arm = this.linkMenuArm;
    if (!arm || !destination || context.linkMenuToken !== arm.token || !isDeepStrictEqual(destination, arm.destination))
      return;
    this.linkMenuArm = null;
    if (Date.now() - arm.at > 30_000 || !this.hosts.includes(arm.host)) return;
    await openLink(
      destination.kind === 'url' ? destination.url : destination.path,
      this.column(),
      destination.kind === 'fileCitation',
      opening,
    );
  }

  public requestSelectedTextHandoff(session: string, key: string, copyLabels: boolean): void {
    session = this.panelSession(session);
    const arm = this.selectedTextMenuArm;
    if (!arm || arm.copyLabels !== undefined) {
      return;
    }
    if (arm.session !== session || arm.key !== key || Date.now() - arm.at > 30_000 || !this.hosts.includes(arm.host)) {
      this.selectedTextMenuArm = null;
      return;
    }
    this.selectedTextMenuArm = { ...arm, at: Date.now(), copyLabels };
    void this.sendToHost(arm.host, { type: 'sendSelectedText', key, copyLabels });
  }

  private acceptSelectedTextHandoff(
    host: PanelHost,
    text: string,
    session: string,
    key: string,
    copyLabels: boolean,
  ): void {
    const arm = this.selectedTextMenuArm;
    if (!arm) {
      return;
    }
    if (Date.now() - arm.at > 30_000 || !this.hosts.includes(arm.host)) {
      this.selectedTextMenuArm = null;
      return;
    }
    if (
      arm.copyLabels === undefined ||
      arm.host !== host ||
      arm.session !== session ||
      arm.key !== key ||
      arm.copyLabels !== copyLabels
    ) {
      return;
    }
    this.selectedTextMenuArm = null;
    this.handoffSelectedText(text, session, key, copyLabels, host);
  }

  // Broadcast the label-editor request to the host with the matching context-menu selection.
  public openLabelEditor(session: string): void {
    void this.post({ type: 'openLabelEditor', session });
  }

  // Broadcast the view-editor request and mode. The host with the matching context-menu selection opens it.
  public openViewEditor(view: string, mode: 'rename' | 'delete'): void {
    void this.post({ type: 'openViewEditor', view, mode });
  }

  // Open renaming for a catalog session using its full name.
  public openSessionRename(sessionId: string): void {
    const session = this.catalog?.sessions.find((candidate) => candidate.sessionId === sessionId);
    if (!session) {
      return;
    }
    void this.post(sessionRenameOpening(sessionId, this.sessionLabel(session)));
  }

  // Publish a renamed session only after the agent confirms success. Its ID remains unchanged.
  private async renameSession(sessionId: string, rawTitle: string): Promise<SessionRenameResult> {
    this.cancelInitialName(sessionId);
    const session = this.catalog?.sessions.find((candidate) => candidate.sessionId === sessionId) ?? null;
    const result = await requestSessionRename(rawTitle, session !== null, async (title) => {
      if (!session || !this.onRenameSession) {
        throw new Error('Arc cannot rename this session.');
      }
      await this.onRenameSession(
        session.agent,
        session.sessionId,
        this.ownCwdForSession(session.agent, session.sessionId),
        title,
        session.file,
      );
    });
    if (!result.error && session) {
      this.sessionRenamed(session, result.title);
    }
    return result;
  }

  // Removes a queued Remote Control command and runs it. Its comments and files return to the prompt box.
  // When its files do not fit beside the prompt box's files, it stays in the queue with the reason and holds
  // later entries. Answers whether the command ran.
  private drainRemoteControl(sessionId: string, entry: QueuedSubmission, rest: QueuedSubmission[]): boolean {
    let assets: StoredPromptAsset[];
    try {
      assets = mergePromptAssets(this.assets[sessionId] ?? [], entry.assets);
    } catch (error) {
      const reason = `This prompt's files do not fit in the prompt box. ${(error as Error).message} Edit or drop this prompt.`;
      if (entry.reason !== reason) {
        this.queues[sessionId] = (this.queues[sessionId] ?? []).map((one) =>
          one.id === entry.id ? { ...one, reason } : one,
        );
        void this.writeDrafts();
        void this.post({ type: 'usage', usage: this.usagePayload() });
      }
      return false;
    }
    if (assets.length) this.assets[sessionId] = assets;
    if (entry.commentIds.length)
      this.draftCommentIds[sessionId] = [...new Set([...(this.draftCommentIds[sessionId] ?? []), ...entry.commentIds])];
    this.queues[sessionId] = queueAfterAcceptedRecovery(rest, entry);
    void this.writeDrafts();
    void this.remoteControlFromComposer(sessionId);
    return true;
  }

  // Remote Control starts or reuses a Claude process in this window, including an agent run.
  // A connection counts as the reader taking the session over, so the session that holds it leaves Run by agents.
  // The takeover leaves `agentRuns` unchanged, so the prompt-cache request of the session's resumes does not change.
  private async remoteControlFromComposer(sessionId: string): Promise<void> {
    let draft = this.newDrafts[sessionId] ?? null;
    let owner = draft ? this.remoteControlDrafts.get(sessionId) : undefined;
    if (draft && owner?.draft !== draft) {
      if (owner) owner.session = null;
      owner = { draft, session: sessionId };
      this.remoteControlDrafts.set(sessionId, owner);
    }
    const settle = (result: RemoteControlOutcome, session: string | null) => {
      if (owner?.session === null) session = null;
      else if (owner && session === sessionId) session = owner.session;
      if (
        session !== null &&
        draft &&
        !draft.handChanged &&
        this.newDrafts[sessionId] === draft &&
        ['connected', 'uncertain', 'busy'].includes(result.outcome)
      ) {
        draft = { ...draft, handChanged: true };
        this.newDrafts[sessionId] = draft;
        if (owner) owner.draft = draft;
      }
      this.noteRemoteControl(session, result);
      if (session !== null && result.outcome === 'connected') this.notePrompted(session);
      this.showRemoteControlNotice(result);
    };
    let result: RemoteControlOutcome;
    let holder: string | null = sessionId;
    if (!this.onRemoteControl) result = { outcome: 'stopped' };
    else
      try {
        ({ result, session: holder } = await this.onRemoteControl(
          sessionId,
          settle,
          draft?.cwd ?? this.ownCwdForSession('claude', sessionId),
          draft,
          () =>
            !draft ||
            (owner?.session !== null && this.newDrafts[sessionId] === owner?.draft && !this.hidden.has(sessionId)),
          this.hidden.has(sessionId),
        ));
      } catch (error) {
        result = { outcome: 'refused', reason: (error as Error).message || 'unknown error', late: false };
      }
    settle(result, holder);
  }

  // Keep the session's Remote Control state for the prompt box item. Only `connected` draws the item.
  // `disconnected`, `ended`, and `closed` remove it. Every other result, including a `refused`
  // disconnect, leaves the connection as it was. A result from a process that has exited or retired
  // names no session and changes nothing, because `noteRemoteControlOff` already removed its item.
  private noteRemoteControl(session: string | null, result: RemoteControlOutcome): void {
    if (session === null) return;
    if (result.outcome === 'connected') this.remoteControl.set(session, { url: remoteControlLink(result.url) });
    else if (['disconnected', 'ended', 'closed'].includes(result.outcome)) {
      if (!this.remoteControl.delete(session)) return;
    } else return;
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // A Claude process that exits, retires, or shuts down takes its Remote Control connection with it.
  public noteRemoteControlOff(session: string): void {
    const owner = this.remoteControlDrafts.get(session);
    if (owner) owner.session = null;
    this.remoteControlDrafts.delete(session);
    if (this.remoteControl.delete(session)) void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  // Panel closure cancels draft requests even while they wait for a previous child to exit.
  public noteDraftRemoteControlsOff(): void {
    for (const session of this.remoteControlDrafts.keys()) this.noteRemoteControlOff(session);
  }

  // A Claude `/clear` gives the connected process a new session id and keeps the connection.
  public moveRemoteControl(previous: string, next: string): void {
    const held = this.remoteControl.get(previous);
    if (!held || previous === next) return;
    this.remoteControl.delete(previous);
    this.remoteControl.set(next, held);
    void this.post({ type: 'usage', usage: this.usagePayload() });
  }

  private showRemoteControlNotice(result: RemoteControlOutcome): void {
    const notice = remoteControlNotice(result);
    if (notice.level === 'info') void vscode.window.showInformationMessage(notice.text);
    else void vscode.window.showWarningMessage(notice.text);
  }

  // Restore a failed typed rename only while its submission revision still owns the draft.
  private async renameFromComposer(
    sessionId: string,
    name: string,
    text: string,
    browserSession: string,
    revision: number,
  ): Promise<void> {
    if ((this.draftRevisions?.get(sessionId) ?? 0) <= revision) this.typedRenames.set(sessionId, revision);
    let result: SessionRenameResult;
    try {
      result = await this.renameSession(sessionId, name);
    } catch (error) {
      result = { title: name, error: (error as Error).message || 'The session was not renamed.' };
    }
    const untouched = this.typedRenames.get(sessionId) === revision;
    if (untouched) {
      this.typedRenames.delete(sessionId);
    }
    if (!result.error) {
      return;
    }
    if (untouched) {
      this.holdDraft(sessionId, text);
      void this.post({ type: 'restoreDraft', session: browserSession, text, revision });
    }
    void vscode.window.showErrorMessage(`Arc: ${result.error}`);
  }

  // Runs a typed /fast. The browser cleared the line at Send, so only a refusal restores it, and only while the reader
  // has not typed since.
  private async fastFromComposer(state: ComposerState, text: string, source: string, revision: number): Promise<void> {
    const session = state.sessionId;
    const draft = this.newDrafts[session];
    if ((this.draftRevisions?.get(session) ?? 0) <= revision) this.typedRenames.set(session, revision);
    this.fastToggles ??= new Map();
    this.fastToggles.set(session, (this.fastToggles.get(session) ?? 0) + 1);
    let result: FastToggleResult;
    try {
      result = await this.runFastToggle(state);
    } catch {
      result = { outcome: 'refused', notice: FAST_SAVE_FAILED };
    } finally {
      const remaining = (this.fastToggles.get(session) ?? 1) - 1;
      if (remaining > 0) this.fastToggles.set(session, remaining);
      else this.fastToggles.delete(session);
    }
    const untouched = this.typedRenames.get(session) === revision;
    if (untouched) this.typedRenames.delete(session);
    if (result.outcome === 'refused') {
      // A removed draft has no prompt box to restore the command into.
      if (untouched && (!draft || this.newDrafts[session])) {
        this.holdDraft(session, text);
        void this.post({ type: 'restoreDraft', session: source, text, revision, notice: result.notice });
      } else {
        void vscode.window.showInformationMessage(`Arc: ${result.notice}`);
      }
    }
    this.flushQueue(session);
  }

  private async runFastToggle(state: ComposerState): Promise<FastToggleResult> {
    const session = state.sessionId;
    const delivering = this.readerDeliveries?.has(session) || this.assetHandoffs.has(session);
    if (fastUnresolved(state) || delivering || this.queueHandoffInProgress(state))
      return { outcome: 'refused', notice: FAST_UNRESOLVED };
    const cwd = this.cwdForSession(state.agent, session);
    const draft = this.newDrafts[session];
    if (!draft) {
      if (!this.onFastToggle) return { outcome: 'refused', notice: FAST_UNRESOLVED };
      // The callback reads this after earlier settings changes for the session finish.
      return await this.onFastToggle(session, cwd, () => {
        const now = this.composerStateFor(session) ?? state;
        return now.settings.confirmedModel || now.defaults?.base?.model || '';
      });
    }
    const model =
      state.settings.selectedModel ||
      state.settings.confirmedModel ||
      draft.profile.model ||
      state.defaults?.base?.model ||
      '';
    // Two commands would read the same starting speed and both select Fast, so a draft runs one at a time.
    if ((this.fastToggles?.get(session) ?? 0) > 1) return { outcome: 'refused', notice: FAST_UNRESOLVED };
    // A draft has no child and no durable session. Its speed reaches the launch through the draft itself.
    return await toggleFastSelection({
      session,
      read: () => this.picks,
      commit: async (serviceTier) => {
        // An accepted speed is a setup change, so leaving the draft retains it.
        this.newDrafts[session] = { ...draft, handChanged: true, serviceTier };
        this.picks = withSessionSettings(this.picks, session, { ...sessionSettings(this.picks, session), serviceTier });
        void this.post({ type: 'usage', usage: this.usagePayload() });
      },
      evidence: async () => (await this.onReadFastEvidence?.(cwd, model)) ?? null,
      stage: async (tier) => {
        // Setup changes and adoption replace the draft object while the speed reading runs. The commit follows this check without a reading between them.
        if (this.newDrafts[session] !== draft) throw new Error(FAST_DRAFT_CHANGED);
        const refusal = fastTierRefusal(this.models[state.agent] ?? [], model, tier);
        if (refusal) throw new Error(refusal);
        return null;
      },
      retire: async () => {},
    });
  }

  // Observe confirmed Claude names at the final byte so later rename records supersede them. Codex names reload from the session index.
  private sessionRenamed(session: SessionFile, title: string): void {
    if (session.agent === 'claude') {
      const size = Math.max(this.revisionOf(session).size, session.size);
      this.sessionNames.observe(
        session.sessionId,
        {
          label: normalizeSessionTitle(title) ?? title,
          fullLabel: title,
          source: 'custom',
          at: Math.max(0, size - 1),
        },
        { size },
      );
      this.storeSessionNames([session.sessionId], () => session);
    } else {
      this.threadNames = readThreadNames(codexSessionIndexPath(), this.threadNames, (name, run) =>
        this.hostStep(name, run),
      );
    }
    this.refreshFrom('session-rename', true, false, [session.file]);
  }

  // Build label-editor rows from provider-owned labels and catalog sessions.
  private labelEditorReply(session: string, browserSession: string = session): unknown {
    return labelEditorReply(this.saved.labels, this.sessionRows, session, CARD_ACTIONS.labelHeading, browserSession);
  }

  // Copy one turn's comments through `emitTurnComments`. An empty result leaves the clipboard unchanged.
  public async copyComments(turnKey: string, session: string): Promise<void> {
    const notes = emitTurnComments(this.saved.comments, turnKey, session);
    if (!notes) {
      return;
    }
    await vscode.env.clipboard.writeText(notes);
    void vscode.window.setStatusBarMessage('Arc: copied.', 1500);
  }

  // Broadcast session read-state changes to all attached hosts.
  public setSessionRead(session: string, read: boolean): void {
    void this.post({ type: 'setSessionRead', session: this.panelSession(session), read });
  }

  // Open or close every shown turn only in the panel that opened the native menu. Open turns are that panel's own view, and opening one marks it read.
  public setSessionTurnsOpen(session: string, open: boolean): void {
    session = this.panelSession(session);
    const arm = this.detailsMenuArm;
    this.detailsMenuArm = null;
    if (!arm || arm.session !== session || Date.now() - arm.at > 30_000 || !this.hosts.includes(arm.host)) {
      return;
    }
    void this.sendToHost(arm.host, { type: 'setSessionTurnsOpen', session: arm.browserSession, open });
  }

  // Update durable archive membership through the provider, including actions targeting a provisional session ID.
  public setSessionArchived(session: string, archived: boolean): void {
    void Promise.resolve(this.updateSessionMembership(archived ? 'archive' : 'unarchive', session)).catch((error) => {
      void vscode.window.showErrorMessage(`Arc: ${(error as Error).message}`);
    });
  }

  // Update durable pin membership through the provider.
  public setSessionPinned(session: string, pinned: boolean): void {
    void Promise.resolve(this.updateSessionMembership(pinned ? 'pin' : 'unpin', session)).catch((error) => {
      void vscode.window.showErrorMessage(`Arc: ${(error as Error).message}`);
    });
  }

  private updateSessionMembership(
    action: 'archive' | 'unarchive' | 'pin' | 'unpin',
    session: string,
    openPinned = false,
  ): Promise<void> | void {
    const hidden = new Set(this.hidden);
    const pinnedTop = new Set(this.pinnedTop);
    const target = this.panelSession(session);
    if (action === 'archive') {
      this.cancelInitialName(target);
      hidden.add(target);
      pinnedTop.delete(target);
    } else if (action === 'unarchive') {
      hidden.delete(target);
      this.spendIntegrity?.promote(this.spendFilesBySession?.get(target) ?? []);
    } else if (action === 'pin' && !hidden.has(target)) {
      pinnedTop.add(target);
    } else if (action === 'unpin') {
      pinnedTop.delete(target);
    }
    const same = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
      left.size === right.size && [...left].every((session) => right.has(session));
    const hiddenChanged = !same(this.hidden, hidden);
    const pinnedChanged = !same(this.pinnedTop, pinnedTop);
    const pinnedFoldChanged = openPinned && !this.saved.railFolds[RAIL_FOLDS.top];
    const writes = (this.membershipWrites ??= new Map());
    if (!hiddenChanged && !pinnedChanged && !pinnedFoldChanged && writes.has(target)) {
      return writes.get(target)?.persisted;
    }
    const previousHidden = this.hidden;
    const previousPinned = this.pinnedTop;
    const write = { persisted: Promise.resolve() };
    writes.set(target, write);
    this.hidden = hidden;
    this.pinnedTop = pinnedTop;
    this.saved.hidden = [...hidden];
    this.saved.pinnedTop = [...this.pinnedTop];
    if (pinnedFoldChanged) {
      this.saved.railFolds = { ...this.saved.railFolds, [RAIL_FOLDS.top]: true };
      this.hostPinnedFoldRevision = (this.hostPinnedFoldRevision ?? 0) + 1;
    }
    const persisted = this.persistHostState();
    if (hiddenChanged) {
      this.onArchivedSessionsChange?.(this.hidden);
    }
    if (hiddenChanged || pinnedChanged) {
      this.postRail(true, 'updateSessionMembership');
    }
    return (write.persisted = persisted
      .catch((error) => {
        const current = this.panelSession(target);
        if (writes.get(current) === write) {
          if (previousHidden.has(target)) this.hidden.add(current);
          else this.hidden.delete(current);
          if (previousPinned.has(target)) this.pinnedTop.add(current);
          else this.pinnedTop.delete(current);
          this.saved.hidden = [...this.hidden];
          this.saved.pinnedTop = [...this.pinnedTop];
          if (hiddenChanged) this.onArchivedSessionsChange?.(this.hidden);
          this.postRail(true, 'updateSessionMembership');
        }
        throw error;
      })
      .finally(() => {
        const current = this.panelSession(target);
        if (writes.get(current) === write) writes.delete(current);
      }));
  }

  public setComposerHidden(hidden: boolean): void {
    const arm = this.composerMenuArm;
    this.composerMenuArm = null;
    if (!arm || Date.now() - arm.at > 30_000 || !this.hosts.includes(arm.host)) {
      return;
    }
    void this.sendToHost(arm.host, { type: 'setComposerHidden', hidden });
  }

  public showSessionDetails(session: string): void {
    session = this.panelSession(session);
    const arm = this.detailsMenuArm;
    this.detailsMenuArm = null;
    if (!arm || arm.session !== session || Date.now() - arm.at > 30_000 || !this.hosts.includes(arm.host)) {
      return;
    }
    void this.sendToHost(arm.host, { type: 'showSessionDetails', session: arm.browserSession });
  }

  public exportSession(session: string): Promise<void> {
    session = this.panelSession(session);
    const sources = this.catalog?.sessions ?? [];
    const source = savedExportSource(session, sources);
    const title = source ? this.sessionLabel(source).fullLabel : session;
    // The page names models with the display names the window holds when the export starts.
    const labels = this.modelLabels;
    const { root, readerState } = this.exportSelection(source, sources);
    return exportSavedSession(
      root,
      title,
      {
        roots: { claude: projectsRoot(), codex: codexSessionsRoot() },
        modelLabels: Object.fromEntries(this.modelLabels),
        readerParents: { ...this.saved.readerParents },
        readerState,
        capturedAt: Date.now(),
        ...(this.diagnostics.enabled()
          ? {
              diagnostics: (metrics: import('./readmeter').ReadMetrics) =>
                this.diagnostics.log('exportReadMetrics', metrics),
            }
          : {}),
      },
      {
        confirm: async (title, detail) =>
          (await vscode.window.showWarningMessage(title, { modal: true, detail }, 'Export')) === 'Export',
        chooseFolder: async () =>
          (
            await vscode.window.showOpenDialog({
              canSelectFiles: false,
              canSelectFolders: true,
              canSelectMany: false,
              openLabel: 'Export here',
              title: 'Choose an export folder',
            })
          )?.[0]?.fsPath,
        progress: (title, operation) =>
          vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title, cancellable: true },
            async (progress, token) => {
              const controller = new AbortController();
              const subscription = token.onCancellationRequested(() => controller.abort());
              if (token.isCancellationRequested) controller.abort();
              try {
                return await operation(controller.signal, (message) => progress.report({ message }));
              } finally {
                subscription.dispose();
              }
            },
          ),
        write: (destination, options) => writeSavedSession(destination, this.extensionUri.fsPath, options, labels),
        completed: async (title, index) => {
          if (
            (await vscode.window.showInformationMessage(
              `Arc: ${title} was exported. Inspect it before sharing.`,
              'Open',
            )) === 'Open'
          )
            await vscode.env.openExternal(vscode.Uri.file(index));
        },
        failed: (message) => {
          void vscode.window.showErrorMessage(message);
        },
      },
    );
  }

  // The exported root and the reader state of `sources`, each child qualified by the parent that a discovery reply verified.
  private exportSelection(
    source: SessionFile | null,
    sources: readonly SessionFile[],
  ): { root: SessionFile | null; readerState: ExportReaderState } {
    const parents = this.verifiedParentEdges(sources);
    const identity = (source: SessionFile): ExportIdentity => ({
      agent: source.agent,
      sessionId: source.sessionId,
      ...(source.childTranscript && parents.get(source.sessionId)
        ? { parentSessionId: parents.get(source.sessionId)!.parent }
        : {}),
    });
    return {
      root: source && {
        ...source,
        ...(source.childTranscript ? { parentSessionId: identity(source).parentSessionId } : {}),
      },
      readerState: {
        archived: sources.filter((source) => this.hidden.has(source.sessionId)).map(identity),
        startedHere: sources.filter((source) => this.startedHere.has(source.sessionId)).map(identity),
        agentRuns: sources.filter((source) => this.saved.agentRuns?.includes(source.sessionId)).map(identity),
        prompted: sources.filter((source) => this.saved.prompted?.includes(source.sessionId)).map(identity),
      },
    };
  }

  public async copySessionId(session: string): Promise<void> {
    await this.copyText(session);
  }

  private async copyText(text: string): Promise<void> {
    if (!text) {
      return;
    }
    await vscode.env.clipboard.writeText(text);
    void vscode.window.setStatusBarMessage('Arc: copied.', 1500);
  }

  // Copy the card summary when its key and summary are available.
  public async copySummary(key: string): Promise<void> {
    const card = this.cards.find((c) => c.key === key);
    if (!card || !card.summary) {
      return;
    }
    await this.copyText(card.summary);
  }

  // Reset panel preferences after confirmation. Clear host state before instructing browsers to save their reset copies.
  public async forgetState(): Promise<void> {
    const answer = await vscode.window.showWarningMessage(
      'Reset everything Arc remembers about this workspace?',
      {
        modal: true,
        detail:
          'This clears which sessions are pinned to the top, which are hidden,' +
          ' and the labels you have put on them,' +
          ' which turns you have read, which sessions are folded and which cards are open,' +
          ' the width of the list, the text in its filter box,' +
          ' and which session is on screen.' +
          ' There is no way back.',
      },
      'Reset',
    );
    if (answer !== 'Reset') {
      return;
    }
    const acceptedCommentIds = new Set([
      ...Object.values(this.queues).flatMap((queued) => queued.flatMap((entry) => entry.commentIds)),
      ...Object.values(this.draftCommentIds).flat(),
    ]);
    const acceptedComments = this.saved.comments.filter((comment) => acceptedCommentIds.has(comment.id));
    const readerParents = this.saved.readerParents;
    const submittedPrompts = this.saved.submittedPrompts;
    const agentRuns = this.saved.agentRuns;
    const prompted = this.saved.prompted;
    const initialNames = this.saved.initialNames;
    this.preferenceResetRevision = (this.preferenceResetRevision ?? 0) + 1;
    for (const waiter of this.filterReady ?? []) {
      waiter.operation.cancel();
      waiter.reject(new Error('The filter was not applied.'));
    }
    for (const [request, pending] of this.filterApplications ?? []) {
      pending.operation.cancel();
      if (!pending.saving) {
        this.filterApplications!.delete(request);
        pending.reject(new Error('The filter outcome is unknown.'));
      }
    }
    this.saved = normalizePanelState(null);
    this.saved.readerParents = readerParents;
    this.saved.submittedPrompts = submittedPrompts;
    // Existing activity predates the reset unread baseline.
    this.saved.since = Date.now();
    // Preserve unsent prompt text across preference resets.
    this.saved.drafts = normalizeDrafts(this.drafts);
    // Preserve submitted prompt recall until the record contains it.
    this.saved.sentPrompts = normalizeSentPrompts(this.sentPrompts);
    // Preserve reader-started session ownership across preference resets.
    this.saved.started = [...this.startedHere].slice(-SESSION_LIMIT);
    this.saved.agentRuns = agentRuns;
    this.saved.prompted = prompted;
    this.saved.initialNames = initialNames;
    this.saved.assets = normalizePromptAssetBook(this.assets);
    // Waiting submissions are user-authored content, like the draft and its files above.
    // Forgetting panel preferences must not cancel work the reader already submitted.
    this.saved.queues = normalizeQueuedSubmissions(this.queues);
    this.saved.draftCommentIds = normalizeDraftCommentIds(this.draftCommentIds);
    this.saved.comments = acceptedComments;
    this.hidden.clear();
    this.onArchivedSessionsChange?.(this.hidden);
    this.pinnedTop.clear();
    // Let the next refresh select the newest available session.
    this.showing = null;
    this.hostSessions.clear();
    this.hostPreviousSessions.clear();
    // Clear navigation history with the selection.
    this.trail = emptyTrail();
    const resetState = structuredClone(this.saved);
    const owner = this.readOwner();
    const resetSaved = this.saveHostState((stored) =>
      owner.readerEvent(
        {
          id: `reset:${++this.readSequence}`,
          namespace: 'host',
          observedRevision: owner.operations.snapshot().revision,
          action: 'reset',
          since: resetState.since,
        },
        this.readFacts(),
        undefined,
        (current) =>
          stored(
            preserveHostRead(current, {
              ...resetState,
              hidden: [...this.hidden],
              pinnedTop: [...this.pinnedTop],
              railFolds: this.saved.railFolds,
              initialNames: this.saved.initialNames,
            }),
          ),
      ),
    );
    this.filterRequests ??= new SessionFilterRequests();
    await this.filterRequests.reset(async () => {
      await resetSaved;
      // Invalidate the previous session-list payload before reset state is posted.
      this.lastRailMessageType = null;
      this.lastRailMessageSerializedBytes = null;
      this.lastRailAdoptionsJson = '';
      this.lastRailKey = null;
      this.railPendingAnswers = null;
      this.lastRailRevision = -1;
      this.lastRailDay = '';
      this.lastRailCountsJson = '';
      await this.post({ type: 'forgetState', since: this.saved.since });
      this.refreshFrom('forget-state', true);
    });
  }

  // Walk the panel's navigation trail first. At its boundary, delegate to the editor's navigation command.
  public goBack(host?: PanelHost): void {
    this.walk(stepBack(this.trail), 'workbench.action.navigateBack', host);
  }

  public goForward(host?: PanelHost): void {
    this.walk(stepForward(this.trail), 'workbench.action.navigateForward', host);
  }

  private walk(next: Trail | null, handOver: string, host?: PanelHost): void {
    if (!next) {
      void vscode.commands.executeCommand(handOver);
      return;
    }
    this.trail = next;
    this.show(trailPlace(next), host ?? this.hosts.find((open) => open.active()));
  }

  // Select a reader-chosen session after abandoning any untouched draft being left.
  private show(session: string | null, host?: PanelHost, arrivedAt = performance.timeOrigin + performance.now()): void {
    const selectedSource = session
      ? this.authoritativeCatalog?.find((candidate) => candidate.sessionId === session)
      : undefined;
    if (host) {
      if (session) {
        // The listed row at the file's current size and time, the revision that a selection refresh revalidates.
        // A partial catalog is held before the session list accepts it.
        const listed = selectedSource ?? this.catalog?.sessions.find((one) => one.sessionId === session);
        const revision = listed && this.revisionOf(listed);
        const windowSource =
          listed && revision && revision.size >= 0
            ? { ...listed, mtimeMs: revision.mtimeMs, size: revision.size }
            : listed;
        this.performanceCounters?.startSelection?.(
          host,
          session,
          windowSource && !isCompressedRollout(windowSource.file) && this.progressiveCurrent(windowSource)
            ? 'held'
            : 'read',
          arrivedAt,
        );
      } else this.performanceCounters?.abandonSelection?.(host, 'selection-cleared');
    }
    const previousSelection = host ? (this.hostSessions.get(host) ?? this.showing) : this.showing;
    if (previousSelection && previousSelection !== session) {
      this.abandonDraft(previousSelection, false);
    }
    if (this.contextSource && previousSelection) this.invalidateContext(previousSelection);
    if (host && session) {
      this.hostPreviousSessions?.set(host, previousSelection ?? session);
      this.hostSessions.set(host, session);
    }
    this.previousSelection = previousSelection;
    this.showing = session;
    if (session) this.spendIntegrity?.promote(this.spendFilesBySession?.get(session) ?? []);
    const selectedAgent = session
      ? (this.newDrafts?.[session]?.profile.agent ??
        this.sessionRows?.find((row) => row.id === session)?.agentKey ??
        null)
      : null;
    this.onSelectionChanged?.(
      session,
      selectedAgent,
      session && selectedAgent ? this.ownCwdForSession(selectedAgent, session) : null,
    );
    this.selectionGeneration++;
    this.metadataReadIntent = session ? { sessionId: session, generation: this.selectionGeneration } : null;
    const selectedFile = selectedSource?.file;
    this.compressedCheck = selectedFile && isCompressedRollout(selectedFile) ? this.selectionGeneration : null;
    if (this.compressedRetry?.timer) clearTimeout(this.compressedRetry.timer);
    this.compressedRetry = null;
    this.releaseUnselectedCompressedBody();
    for (const [id, work] of this.selectionWorks ?? []) {
      if (work.host && this.hostSessions.get(work.host) === id) continue;
      work.controller.abort();
      this.selectionWorks.delete(id);
    }
    if (!this.selectionWork?.host || this.hostSessions.get(this.selectionWork.host) !== this.selectionWork.sessionId) {
      this.selectionWork?.controller.abort();
      this.selectionWork = null;
    }
    this.carrySelectionFailures(session);
    // Selection reuses the catalog and promotes its sources for integrity checks.
    const seeded = this.selectionGeneration;
    this.railSeedOwedFor = seeded;
    this.railSeedSkipped = false;
    void this.refreshAs('selection', true, true, null, true, true).then(
      () => this.settleRailSeed(seeded),
      () => this.settleRailSeed(seeded),
    );
    if (session) {
      void this.completeSelectedWindow(session, this.selectionGeneration);
    }
  }

  // Post any session-list update deferred for a selection render that did not settle it.
  private settleRailSeed(generation: number): void {
    if (this.railSeedOwedFor !== generation) {
      return;
    }
    this.railSeedOwedFor = null;
    if (!this.railSeedSkipped) {
      return;
    }
    this.railSeedSkipped = false;
    this.postRail(false, 'settleRailSeed');
  }

  private anyVisible(): boolean {
    return this.hosts.some((host) => this.readyHosts.has(host) && host.visible());
  }

  // Choose the editor column through `editorColumn` using current editor and panel locations.
  private column(): vscode.ViewColumn {
    return editorColumn({
      active: vscode.window.activeTextEditor?.viewColumn ?? null,
      visible: vscode.window.visibleTextEditors
        .map((e) => e.viewColumn)
        .filter((c): c is vscode.ViewColumn => c !== undefined),
      panel: this.editorPanel?.viewColumn ?? null,
    });
  }

  // Permit extension, icon-theme, workspace, and staged-attachment resources. Assign webview options without replacing the page.
  private allowThemeFiles(webview: vscode.Webview): void {
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        this.extensionUri,
        ...this.icons.roots(),
        ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri),
        ...(this.attachmentStorageDir ? [vscode.Uri.file(this.attachmentStorageDir)] : []),
      ],
    };
  }

  // Forced refreshes repaint unchanged content. Catalog reuse skips discovery for selection and accepted worker updates.
  refreshFrom(
    reason: string,
    force = false,
    reuseCatalog = false,
    changedPaths: string[] | null = null,
    metadataAfterRender = false,
    selectedOnly = false,
  ): void {
    void this.refreshAs(reason, force, reuseCatalog, changedPaths, metadataAfterRender, selectedOnly);
  }

  // An event from a live agent child refreshes from the held catalog. An event that records into the session's
  // transcript names the session's listed files. A new transcript arrives through its directory watcher or the poll.
  // An event that starts no refresh still refreshes a session with a listed file in a directory that no watcher covers.
  refreshFromChild(kind: string, sessionId: string | null): void {
    const files =
      sessionId && childEventNamesFiles(kind) ? listedFilesFor([sessionId], this.catalog?.sessions ?? []) : null;
    if (!childEventRefreshes(kind)) {
      if (!files?.some((file) => !this.watchers.has(path.dirname(file)))) {
        this.performanceCounters.recordWork(`childEventNoRefresh:${kind}`);
        return;
      }
      this.performanceCounters.recordWork(`childEventRefresh:${kind}:unwatched`);
    }
    this.refreshFrom(`child:${kind}`, false, true, files);
  }

  // Every refresh starts here under its requester's name, which the refresh and walk counters report.
  // `refresh` reads the name before its first wait, so `refreshAs` can restore the name when the call returns.
  private refreshAs(
    reason: string,
    force: boolean,
    reuseCatalog: boolean,
    changedPaths: string[] | null,
    metadataAfterRender: boolean,
    selectedOnly: boolean,
    walkReasons: string[] | null = null,
  ): Promise<void> {
    const previousReason = this.refreshReason;
    const previousPaths = this.targetedRefreshPaths;
    const previousWalkReasons = this.refreshWalkReasons;
    this.refreshReason = reason;
    this.targetedRefreshPaths = changedPaths;
    this.refreshWalkReasons = walkReasons;
    try {
      return this.refresh(force, reuseCatalog, metadataAfterRender, selectedOnly);
    } finally {
      this.refreshReason = previousReason;
      this.targetedRefreshPaths = previousPaths;
      this.refreshWalkReasons = previousWalkReasons;
    }
  }

  async refresh(force = false, reuseCatalog = false, metadataAfterRender = false, selectedOnly = false): Promise<void> {
    // Merge concurrent catalog refresh triggers into one pending request so active reads can finish.
    if (!selectedOnly && (this.refreshController || (this.codexPriming && !this.codexColdPass?.listing))) {
      this.pendingRefresh = mergeRefreshRequests(
        this.pendingRefresh,
        {
          reason: this.refreshReason,
          force,
          reuseCatalog,
          metadataAfterRender,
          changedPaths: this.targetedRefreshPaths,
          ...(this.refreshWalkReasons ? { walkReasons: this.refreshWalkReasons } : {}),
        },
        this.catalogWalkRunning ?? this.codexPriming,
      );
      this.performanceCounters.recordRefreshStage('coalesced');
      if (this.refreshController && this.refreshController === this.discoveryContinuation)
        this.progressiveWorker.yieldDiscovery();
      // A merge of different requesters runs as `coalesced`, so each waiting request also counts under its own name.
      this.performanceCounters.recordWork(`coalesced:${this.refreshReason}`);
      if (this.refreshOverdue && !this.catalogWalkRunning) {
        this.runPendingRefresh();
      }
      return;
    }
    const refreshStarted = performance.now();
    const previousSelection = this.previousSelection;
    const refreshReason = this.refreshReason;
    const checkCommits = refreshReason !== 'commit-repositories';
    const targetedRefreshPaths = this.targetedRefreshPaths;
    // A poll stands in for a refresh only while nothing ran since the refresh that recorded the quiet basis.
    this.quietBasis = undefined;
    const readsBefore = this.sessionReads ?? 0;
    // The requesters that a walked discovery request names. A refresh that asked to reuse the held catalog names
    // `replacedFiles` when a held file went missing or changed identity, and its own reason when the held catalog missed.
    let walkReasons = reuseCatalog ? ['replacedFiles'] : (this.refreshWalkReasons ?? [refreshReason]);
    let controller: AbortController | null = null;
    let primed = false;
    if (selectedOnly) this.selectedRefreshes = (this.selectedRefreshes ?? 0) + 1;
    let primedEnumeration: SourceEnumeration | undefined;
    let codexRelist: SourceEnumeration | undefined;
    let owedServing: OwedWalkServe | null = null;
    let generation = this.refreshGeneration;
    // The first fact that keeps this refresh from recording a quiet basis, or an empty string when it records one. A poll's
    // refresh counts it as `poll:noBasis:`.
    let noBasis = 'exit';
    // The refresh checks the owed walk once, after its work and before it requests a follow-up of its own.
    const serveOwed = () => {
      if (owedServing) this.serveOwedWalk(owedServing, generation);
      owedServing = null;
    };
    // The entry of the refresh ends first in the `finally`, or when the host abandons the refresh and aborts its controller.
    const refreshEnded = this.performanceCounters.refreshBegan(refreshReason);
    try {
      if (!this.anyVisible()) {
        return;
      }
      if (!selectedOnly) {
        // The step holds each window request up to its first wait.
        this.hostStep('selectedWindow:beforeAwait', () => {
          for (const session of new Set([this.showing, ...(this.hostSessions?.values() ?? [])])) {
            if (session) void this.completeSelectedWindow(session, this.selectionGeneration);
          }
        });
      }
      if (!selectedOnly) {
        this.performanceCounters.recordRefreshStage('started');
      }
      const coldReads = selectedOnly ? null : this.codexColdReads;
      if (coldReads) {
        this.codexColdReads = null;
        primed = true;
        const coldGeneration = this.refreshGeneration;
        const coldRoot = codexSessionsRoot();
        // The pass owns its cancellation before it walks, because the refresh controller exists only after the pass.
        const controller = new AbortController();
        // Saved openings list the first catalog of a warm start. A cold start has none and waits for the pass.
        const seeded =
          this.authoritativeCatalog === null && !this.claudeChildrenDiscovered
            ? (this.savedCodexOpeningFiles?.filter((file) => isInside(file, [coldRoot])) ?? [])
            : [];
        const cold: NonNullable<typeof this.codexColdPass> = {
          controller,
          reads: coldReads,
          walkGeneration: this.catalogWalk?.generation ?? 0,
          ...(seeded.length
            ? { listing: { status: 'incomplete' as const, files: seeded, uncertain: [coldRoot] } }
            : {}),
        };
        this.codexColdPass = cold;
        // The poll compares directory times with the start of the pass, which walks the rollout tree.
        this.catalogWalkPendingAt ??= Date.now();
        const coldStartedAt = this.catalogWalkPendingAt;
        const priming = coldReads(controller.signal);
        if (this.codexColdPass === cold) {
          this.codexPriming = priming;
        }
        if (cold.listing) {
          void this.settleBackgroundColdPass(cold, priming, coldRoot, coldStartedAt);
        } else {
          let listed = false;
          // The refresh waits on the pass before it owns a controller, so an abandon that aborts the pass also ends the
          // entry of the refresh.
          controller.signal.addEventListener('abort', refreshEnded, { once: true });
          try {
            const pass = await priming;
            // Mark cold-pass metadata for persistence because its reads precede the catalog's revision comparison.
            if (pass.read) {
              this.derivedCacheCheckpointState.markChanged(true);
            }
            if (pass.enumeration === null) {
              return;
            }
            primedEnumeration = pass.enumeration;
            listed = coldRoot === codexSessionsRoot() && this.anyVisible();
          } finally {
            // A canceled pass already handed both fields to the refresh that replaces it.
            if (this.codexColdPass === cold) {
              this.codexColdPass = null;
              this.codexPriming = null;
              // A pass that lists no catalog hands back the broad walk it folded, so the waiting request walks.
              this.pendingRefresh = settleWalkFold(this.pendingRefresh, priming, listed);
            }
          }
          if (!this.anyVisible()) {
            return;
          }
          // An abandoned refresh, a closed last panel or a moved rollout root makes the pass's walk obsolete.
          // Its opening reads stay cached, and the pending refresh walks the tree again.
          if (this.refreshGeneration !== coldGeneration || coldRoot !== codexSessionsRoot()) {
            return;
          }
        }
      }
      if (!selectedOnly && !primedEnumeration) {
        const finished = this.finishedColdPass;
        if (finished?.released) {
          // The finished walk replaces the saved openings. A refresh that reuses the held catalog lists only the Codex rollouts.
          this.finishedColdPass = null;
          const superseded =
            (this.catalogWalk?.generation ?? 0) > finished.walkGeneration &&
            this.sourceEnumerations?.codex.status === 'complete';
          if (finished.root === codexSessionsRoot() && !superseded) {
            this.noteColdPassNamedPaths(finished);
            const walked = new Set(finished.enumeration.files.map(normalizeFsPath));
            const named = [...(finished.namedPaths ?? [])].filter((file) => !walked.has(normalizeFsPath(file)));
            const enumeration = named.length
              ? { ...finished.enumeration, files: [...finished.enumeration.files, ...named] }
              : finished.enumeration;
            this.catalogWalkPendingAt = finished.startedAt;
            if (reuseCatalog) {
              codexRelist = enumeration;
              const others = this.targetedRefreshPaths?.filter((file) => !isInside(file, [finished.root]));
              this.targetedRefreshPaths = others?.length ? others : null;
            } else {
              primedEnumeration = enumeration;
              walkReasons = [refreshReason];
            }
          }
        } else if (this.codexColdPass?.listing) {
          this.noteColdPassNamedPaths(this.codexColdPass);
          // A broad request reuses the catalog that the first listing built, as a request folded into the pass does.
          // Only that first listing reads the Claude sources before the pass lists the rollouts.
          if (this.catalog && !reuseCatalog && !this.targetedRefreshPaths?.length) reuseCatalog = true;
          primedEnumeration = this.codexColdPass.listing;
          this.performanceCounters.recordWork('seededListing');
        } else if (finished) {
          this.noteColdPassNamedPaths(finished);
        }
      }
      generation = selectedOnly ? this.refreshGeneration : ++this.refreshGeneration;
      controller = new AbortController();
      controller.signal.addEventListener('abort', refreshEnded, { once: true });
      (this.refreshEntryEnds ??= new WeakMap()).set(controller, refreshEnded);
      if (!selectedOnly) {
        this.claimCatalogRefresh(controller);
      }
      const catalogStarted = performance.now();
      // The counters time the directory reads, file stats, opening reads and prompt checks of the enumeration.
      // The catalog build is the rest of it.
      let timing = false;
      const enumerationParts: CatalogEnumerationParts = {
        ms: {
          listing: 0,
          stats: 0,
          'openings:parents': 0,
          'openings:codex': 0,
          'openings:collisions': 0,
          'openings:children': 0,
          prompts: 0,
        },
        time: (part, run) => {
          if (timing) return run();
          timing = true;
          const started = performance.now();
          try {
            return run();
          } finally {
            enumerationParts.ms[part] += performance.now() - started;
            timing = false;
          }
        },
      };
      const deferredWalk = { needed: false };
      const codexRelisted = codexRelist ? this.relistHeldCodex(codexRelist, enumerationParts) : null;
      if (codexRelist && !codexRelisted) {
        primedEnumeration = codexRelist;
        reuseCatalog = false;
        walkReasons = [refreshReason];
      }
      // A request merged into the relist still revalidates the paths that it names.
      const codexOnly = codexRelisted !== null && !this.targetedRefreshPaths?.length;
      // No discovery reply answers a first catalog, so a refresh that lists it from a primed enumeration sends the
      // discovery request that a walk sends.
      if (reuseCatalog && primedEnumeration && !this.catalog) {
        reuseCatalog = false;
        walkReasons = [refreshReason];
      }
      const switched = selectedOnly ? this.switchedSessions(previousSelection) : null;
      let all = selectedOnly
        ? this.sourcesForSelection(this.authoritativeCatalog ?? [], switched!)
        : codexOnly
          ? codexRelisted
          : this.allSessions(
              reuseCatalog,
              true,
              primedEnumeration,
              deferredWalk,
              `requested:${refreshReason}`,
              enumerationParts,
            );
      // A held catalog listed above without an await. Every other listing runs the walk in slices.
      if (!selectedOnly && deferredWalk.needed) {
        // A walk of the rollout tree serves the owed batches that came before its start.
        if (!primedEnumeration && this.owedWalk) {
          owedServing = this.owedWalk.serving = {
            through: this.owedWalk.batches,
            next: null,
            controller,
            complete: false,
            undelivered: 0,
          };
          this.owedWalk.attempted = performance.now();
        }
        const walked = await this.walkCatalog(
          controller.signal,
          generation,
          enumerationParts,
          primedEnumeration,
          owedServing,
        );
        if (!walked) return;
        all = walked;
        // A walk restarts the poll's backstop clock, so a refresh that the held catalog could not serve sends the discovery
        // request that a walk sends. A supplied enumeration keeps the request of the refresh that supplied it.
        if (reuseCatalog && !primedEnumeration) {
          reuseCatalog = false;
          walkReasons = [refreshReason];
        }
      }
      // Whether this refresh listed the catalog from a walk, read before prompt admission yields to other catalog readers.
      // A walk outside a refresh, such as a content search, runs no sweep, so the next catalog refresh sweeps for it.
      const walkGeneration = this.catalogWalk?.generation ?? 0;
      const listingWalked = this.catalogWalked || codexRelisted !== null || walkGeneration > this.sweptWalkGeneration;
      // A discovery request of this refresh also returns the time that it waited for the worker in `discoveryWaitMs`.
      const humanPromptWork: DiscoveryWork & { checks: number; promptless: PromptlessFile[] } = {
        bytes: 0,
        sources: 0,
        reads: 0,
        checks: 0,
        promptless: [],
        unknown: new Set<string>(),
      };
      if (
        selectedOnly &&
        this.authoritativeCatalog &&
        this.showing &&
        !this.newDrafts[this.showing] &&
        !this.awaitingSessionRecords[this.showing]
      ) {
        all =
          revalidatedCatalog(all, this.showing, (file) =>
            enumerationParts.time('stats', () => {
              try {
                const stat = fileRevisionOf(fs.statSync(file, { bigint: true }));
                return { mtimeMs: stat.mtimeMs, size: stat.size };
              } catch {
                return null;
              }
            }),
          ) ?? all;
      }
      const admissionCandidates = all;
      const admissionSelection = selectedOnly ? this.selectionGeneration : undefined;
      // A selection changes only the rows of each panel's current and previous session, so it rechecks only their sources.
      // Every other row keeps the admission of the catalog refresh that listed it.
      // Without repository scope, a catalog refresh keeps the held catalog and reaches the scope check without yielding.
      // A Codex-only relist keeps the admission of its held Claude rows, and a Codex row needs no prompt check.
      if (!codexOnly && (selectedOnly || this.repositoryScopeReady)) {
        const promptsStarted = performance.now();
        const candidates = all;
        const signal = controller.signal;
        // The step holds the admission pass up to its first wait.
        const prepared = await this.hostStep('promptAdmission:beforeAwait', () =>
          this.prepareHumanPrompts(
            switched ? candidates.filter((session) => switched.has(session.sessionId)) : candidates,
            false,
            signal,
            humanPromptWork,
            generation,
            admissionSelection,
            selectedOnly ? 'recheck' : 'skip',
          ),
        );
        enumerationParts.ms.prompts += performance.now() - promptsStarted;
        if (
          controller.signal.aborted ||
          generation !== this.refreshGeneration ||
          (selectedOnly && admissionSelection !== this.selectionGeneration)
        )
          return;
        if (switched) {
          const rechecked = new Set(prepared);
          all = all.filter((session) => !switched.has(session.sessionId) || rechecked.has(session));
        } else {
          all = prepared;
        }
        if (this.catalog && !selectedOnly) this.catalog = { ...this.catalog, sessions: all };
      }
      if (selectedOnly) {
        const admission = new Set(all.map((session) => session.file));
        const admits = (session: SessionFile): boolean =>
          admission.has(session.file) || humanPromptWork.unknown.has(session.file);
        all = admissionCandidates.filter(admits);
        if (this.authoritativeCatalog) {
          const refused = new Set(
            admissionCandidates.filter((session) => !admits(session)).map((session) => session.file),
          );
          if (refused.size)
            this.authoritativeCatalog = this.authoritativeCatalog.filter((session) => !refused.has(session.file));
        }
      }
      const enumerationEnded = performance.now();
      const enumerationMs = enumerationEnded - catalogStarted;
      this.performanceCounters.recordRefresh('catalog-enumeration', enumerationMs);
      let timedMs = 0;
      let openingsMs = 0;
      for (const [part, ms] of Object.entries(enumerationParts.ms)) {
        timedMs += ms;
        if (part.startsWith('openings:')) {
          openingsMs += ms;
          // A source with no reads holds 0, so the comparison can tell it from a build that does not count reads.
          this.performanceCounters.recordWork(`openingsRead:${part.slice('openings:'.length)}`, 0);
        }
        this.performanceCounters.recordRefresh(`catalog-enumeration:${part}`, ms);
      }
      this.performanceCounters.recordRefresh('catalog-enumeration:openings', openingsMs);
      this.performanceCounters.recordRefresh('catalog-enumeration:build', Math.max(0, enumerationMs - timedMs));
      // The stage rows of a catalog refresh. With `catalog-enumeration` they sum to the time from the start of the listing to
      // the end of enrichment. `build` holds the time before enrichment that no other stage holds.
      let stagedMs = 0;
      const recordStage = (stage: string, ms: number): void => {
        stagedMs += ms;
        this.performanceCounters.recordRefresh(`refresh-stage:${stage}`, ms);
      };
      if (this.repositoryScopeReady) {
        this.startupHistory?.stage('openingsEnumerated');
      }
      // Wait for repository scope before changing selection or creating a draft from an incomplete catalog.
      if (!this.repositoryScopeReady) {
        return;
      }
      // The first row of the shown session, which the held listing of the next poll's refresh checks again.
      const shownSource =
        selectedOnly || targetedRefreshPaths?.length
          ? undefined
          : all.find((session) => session.sessionId === this.showing);
      // After a walk, a refresh checks the identities that the walk did not read again. These are the Codex rows, whose stat
      // the walk can reuse. Outside a Codex-only relist, they are also the child rows, which discovery lists. Any other
      // refresh of the held catalog checks only the files that its listing revalidates.
      if (!selectedOnly && listingWalked) {
        const heldSources = all.filter(
          (session) => session.agent === 'codex' || (!codexOnly && session.childTranscript === true),
        );
        const sweep = { checks: 0 };
        const sweepStarted = performance.now();
        const changed = await replacedCatalogFiles(heldSources, controller.signal, undefined, sweep);
        this.performanceCounters.recordRefresh('refresh-stage:held-sweep', performance.now() - sweepStarted);
        this.performanceCounters.recordWork('heldIdentityStat', sweep.checks);
        if (controller.signal.aborted || generation !== this.refreshGeneration) return;
        this.sweptWalkGeneration = Math.max(this.sweptWalkGeneration, walkGeneration);
        if (changed.length) {
          for (const file of changed) this.codexStats.markChanged(path.dirname(file), path.basename(file));
          const deferred = { needed: false };
          let relisted: SessionFile[] | null = this.allSessions(false, true, undefined, deferred, 'replacedFiles');
          // The walk that lists the catalog again is the last walk of the refresh, so its listing decides completeness.
          if (deferred.needed)
            relisted = await this.walkCatalog(controller.signal, generation, undefined, undefined, owedServing);
          if (!relisted) return;
          all = await this.prepareHumanPrompts(relisted, true, controller.signal, humanPromptWork, generation);
          if (controller.signal.aborted || generation !== this.refreshGeneration) return;
          if (this.catalog) this.catalog = { ...this.catalog, sessions: all };
          reuseCatalog = false;
        }
      }
      const promptFiles = [...humanPromptWork.promptless];
      // The listing that admission and the sweep left, taken before the discovery check yields. A walk of another reader,
      // such as a content search, can install a newer listing during that check.
      const admittedListing = this.catalog;
      // A walk keeps recent settled discovery when every compared input matches.
      let walkKept = false;
      if (!selectedOnly && !reuseCatalog && this.catalogWalked) {
        const unchanged = await this.walkKeepsDiscovery(this.settledDiscovery);
        if (controller.signal.aborted || generation !== this.refreshGeneration) return;
        if (unchanged) {
          reuseCatalog = true;
          walkKept = true;
          this.performanceCounters.recordWork('discoveryRequest:unchangedWalk');
        }
      }
      // A refresh records a quiet basis only from the held catalog or from a walk that kept the settled discovery. Either
      // listing revalidated what the refresh of the held catalog that a poll runs would. The refresh also needs no primed
      // enumeration, no relist, no named path, no prompt file check and no more than the limit of files without a prompt.
      // The basis takes the files of this admission pass. A later discovery pass adds none.
      const listingMiss = !reuseCatalog
        ? 'walk'
        : targetedRefreshPaths?.length
          ? 'paths'
          : deferredWalk.needed && !walkKept
            ? 'deferredWalk'
            : primed || primedEnumeration
              ? 'primed'
              : codexRelist
                ? 'relist'
                : humanPromptWork.checks
                  ? 'promptChecks'
                  : promptFiles.length > QUIET_POLL_PROMPT_FILE_LIMIT
                    ? 'promptFiles'
                    : '';
      if (listingMiss) noBasis = listingMiss;
      const quietListing = !selectedOnly && !listingMiss ? admittedListing : null;
      const dispatchCatalog =
        !selectedOnly && this.claudeChildReferences?.length
          ? new Map(all.map((session) => [session.sessionId, session]))
          : new Map<string, SessionFile>();
      // The earliest refresh time of a held dispatch fact that has not expired.
      let dispatchDue = Infinity;
      const dispatchChanged =
        !selectedOnly &&
        this.claudeChildReferences?.some((reference) => {
          if (reference.kind !== 'dispatch' || !reference.file) {
            return false;
          }
          const session = dispatchCatalog.get(reference.sessionId);
          const held = this.dispatchFacts?.get(reference.sessionId);
          const expired = !!held && held.refreshAt !== null && held.refreshAt <= Date.now();
          if (held && held.refreshAt !== null && !expired) dispatchDue = Math.min(dispatchDue, held.refreshAt);
          // A member whose row prompt admission excludes has no listed revision to compare. Its expired facts still ask for
          // a spend read.
          if (!session) return expired;
          return !held || !sameSessionRevision(held.revision, session) || expired;
        });
      // A held complete reply, such as one a discovery continuation applied, waits for a refresh to accept it. A refresh that
      // reuses the catalog accepts it before it sends another request.
      const replyHeld = reuseCatalog && this.discoveryComplete?.scope === JSON.stringify(this.repositoryScopeRoots);
      // While members stay settled, a dispatched file that moved needs only its spend read again. The spend-only pass that
      // follows this refresh reads it with no discovery epoch and no receipt scan. A reply held over the saved openings waits
      // for the refresh that lists the walk of the pass, so it holds back no spend read.
      const spendOnly =
        dispatchChanged &&
        reuseCatalog &&
        (!replyHeld || this.codexListingSeeded) &&
        !this.dispatchDiscoveryPending &&
        this.claudeChildrenDiscovered;
      if (spendOnly) {
        this.dispatchSpendPending = true;
        this.performanceCounters.recordWork('discoveryRequest:dispatchSpend');
      }
      if (
        !selectedOnly &&
        (!reuseCatalog || (!replyHeld && ((dispatchChanged && !spendOnly) || this.dispatchDiscoveryPending)))
      ) {
        this.startupHistory?.stage('relationshipsStarted');
        const listed = new Map(all.map((session) => [session.file, session]));
        // The first catalog of an activation can publish from the links the previous activation saved, before the worker's first
        // reply. Discovery stays pending, and the continuation after this refresh sends the request that verifies the links.
        const cachedFirst =
          !metadataAfterRender &&
          this.authoritativeCatalog === null &&
          !this.claudeChildrenDiscovered &&
          this.walkedCatalog?.scope === JSON.stringify(this.repositoryScopeRoots)
            ? this.publishCachedLinks(all)
            : null;
        this.cachedLinksCandidate = cachedFirst ? { generation, catalog: cachedFirst } : undefined;
        if (cachedFirst) {
          all = cachedFirst.sessions;
        } else {
          this.performanceCounters.recordWork(
            `discoveryRequest:${!reuseCatalog ? 'walked' : this.dispatchDiscoveryPending ? 'membersPending' : 'dispatchChanged'}`,
          );
          if (!reuseCatalog)
            for (const reason of walkReasons) this.performanceCounters.recordWork(`discoveryRequest:walked:${reason}`);
          const discoveryStarted = performance.now();
          const discovered = await this.prepareClaudeChildren(generation, controller.signal, humanPromptWork);
          const discoveryMs = performance.now() - discoveryStarted;
          const waitMs = humanPromptWork.discoveryWaitMs;
          if (waitMs !== undefined) recordStage('discovery-wait', waitMs);
          recordStage('discovery-host', discoveryMs - (waitMs ?? 0));
          if (!discovered || controller.signal.aborted || generation !== this.refreshGeneration) {
            return;
          }
          all = this.catalog?.sessions ?? all;
        }
        // While discovery continues, the list keeps the accepted sessions. An accepted source that this refresh lists with the
        // same device and inode and no smaller size takes the listed revision, so its metadata read follows the file before
        // discovery completes.
        if (this.discoveryComplete === undefined) {
          all = all.map((session) => {
            const current = listed.get(session.file);
            return current &&
              String(current.dev) === String(session.dev) &&
              String(current.ino) === String(session.ino) &&
              current.size >= session.size
              ? current
              : session;
          });
        }
      }
      if (!selectedOnly) {
        this.performanceCounters.recordStartup('catalogReady', performance.now());
      }
      // A metadata read of this refresh that moves a drawn fact asks for its render.
      const factsBefore = this.metadataFactsRevision ?? 0;
      // A selection that reads metadata before its render reads it for every listed session, as a catalog refresh does.
      const metadataSources = selectedOnly && !metadataAfterRender ? this.selectionSourcesOf(null, all) : all;
      if (!metadataAfterRender) {
        const metadataStarted = selectedOnly ? 0 : performance.now();
        const prepared = await this.prepareMetadata(metadataSources, generation, controller.signal);
        if (!selectedOnly) recordStage('metadata', performance.now() - metadataStarted);
        if (!prepared) return;
      }
      if (!selectedOnly && !metadataAfterRender)
        this.performanceCounters?.recordStartup('metadataPrepared', performance.now());
      if (controller.signal.aborted || generation !== this.refreshGeneration) {
        return;
      }
      all = orderSessionCatalog(all, (session) => this.activityFor(session));
      if (!selectedOnly && !metadataAfterRender) {
        const catalogScope = JSON.stringify(this.repositoryScopeRoots);
        const cachedFirst = this.cachedLinksCandidate;
        this.cachedLinksCandidate = undefined;
        if (cachedFirst && cachedFirst.generation === this.refreshGeneration)
          this.installCachedLinks(cachedFirst.catalog, catalogScope);
        const listedRows = new Set(all.map((session) => session.file));
        all = this.acceptSessionCoverage(all, catalogScope);
        this.authoritativeCatalog = all;
        this.scopeSessionDirectories?.clear();
        this.authoritativeCatalogScope = catalogScope;
        // A reply over the saved openings cannot complete the list. It waits for the refresh that lists the walk of the pass.
        const reply = this.discoveryComplete;
        const answered = !this.codexListingSeeded && reply?.scope === catalogScope ? reply.files : undefined;
        if (answered && all.every((session) => answered.has(session.file))) {
          this.completeCatalogScope = catalogScope;
          const revisions = this.discoveryComplete?.revisions;
          this.sessionReadProofCatalog = undefined;
          this.sessionReadDiscoveryRevision =
            !this.dispatchDiscoveryPending && this.membershipCoverage?.status === 'complete' && revisions
              ? sessionDiscoveryMembership(catalogScope, all, revisions)
              : undefined;
          this.sessionQueryDiscoveryPending = !this.sessionReadDiscoveryRevision;
          if (this.sessionReadDiscoveryRevision) this.identityRearmMembership = undefined;
          if (revisions && !this.sessionReadDiscoveryRevision) {
            const cause = this.acceptedUnsettledCause(all, revisions);
            if (this.acceptedUnsettledRequestsPass(cause, reply?.settled === true, all, catalogScope)) {
              this.performanceCounters.recordWork(`acceptedUnsettled:${cause}`);
              this.dispatchDiscoveryPending = true;
              this.dispatchDiscoveryPendingWriter = 'acceptedUnsettled';
            } else this.performanceCounters.recordWork(`acceptedUnsettledStopped:${cause}`);
          }
        } else if (answered) {
          // The catalog was listed again with a session the complete reply never answered. Discovery runs again before the list
          // completes, and the follow-up refresh this schedules lets the line clear.
          const cause = all.some((session) => !answered.has(session.file) && listedRows.has(session.file))
            ? 'listedRowUnanswered'
            : 'heldRowUnanswered';
          // A held row reached this acceptance from the previous one, so no pass answers it. A settled reply leaves it for the next walk.
          if (reply?.settled === true && cause === 'heldRowUnanswered') {
            this.performanceCounters.recordWork(`acceptedUnsettledStopped:${cause}`);
          } else {
            this.performanceCounters.recordWork(`acceptedUnsettled:${cause}`);
            const discoveryWaiting = this.dispatchedDiscoveryWaiting();
            this.dispatchDiscoveryPending = true;
            this.dispatchDiscoveryPendingWriter = 'catalogMismatch';
            this.publishSessionQueryContext();
            if (this.dispatchedDiscoveryWaiting() !== discoveryWaiting)
              this.postDispatchedCostsIfMoved('refreshDiscovery');
          }
        }
        if (!this.codexListingSeeded) this.discoveryComplete = undefined;
        this.publishSessionQueryContext();
      }
      for (const session of Object.keys(this.awaitingSessionRecords)) {
        if (
          this.authoritativeCatalogScope === JSON.stringify(this.repositoryScopeRoots) &&
          this.membershipOf(session, this.awaitingSessionRecords[session].agent) === 'present' &&
          pendingResponseSessionAdmitted(this.awaitingSessionRecords[session], this.authoritativeCatalog ?? [])
        ) {
          delete this.awaitingSessionRecords[session];
        }
      }
      const scopedDrafts = Object.values(this.newDrafts).filter((draft) =>
        isInside(draft.cwd, this.repositoryScopeRoots),
      );
      // A selection computes the sessions of its scope while the state that the last computation of every listed session read
      // stands. Any other selection computes every listed session, with the sources that it revalidated and admitted. When
      // another change of the shown sessions lands during admission, the selection also computes the sessions now shown.
      // Renames do not change rollout revisions, so a selection reads the Codex name index before it compares the state.
      if (selectedOnly)
        this.threadNames = readThreadNames(codexSessionIndexPath(), this.threadNames, (name, run) =>
          this.hostStep(name, run),
        );
      const now = Date.now();
      const selectionScope = selectedOnly
        ? this.selectionScope(new Set([...switched!, ...this.switchedSessions(previousSelection)]), now)
        : null;
      if (selectedOnly)
        all = orderSessionCatalog(this.selectionSourcesOf(selectionScope, all), (session) => this.activityFor(session));
      const scopedPendingRecords = Object.values(this.awaitingSessionRecords).filter(
        (pending) =>
          pending.cwd !== null &&
          isInside(pending.cwd, this.repositoryScopeRoots) &&
          !(selectionScope
            ? this.selectionSources!.byId.has(pending.sessionId)
            : all.some((source) => source.sessionId === pending.sessionId)),
      );
      this.ensureProjectSpendWorkspace();
      // Settle selection before requesting a window or building cards. The rail and payload use
      // the same selection. Newest activity selects the default session.
      const reachable = [
        ...scopedDrafts.map((draft) => draft.draftId),
        ...scopedPendingRecords.map((pending) => pending.sessionId),
        ...all.map((f) => f.sessionId),
      ];
      for (const session of [this.showing, ...(this.hostSessions?.values() ?? []), ...(this.trail?.places ?? [])]) {
        if (
          session &&
          ((selectionScope && this.selectionSources!.byId.has(session)) || this.membershipOf(session) === 'unknown')
        )
          reachable.push(session);
      }
      // A selected-only refresh can settle before the catalog includes a newly discovered
      // child. Keep its selection until the next catalog refresh answers whether it remains.
      if (selectedOnly) {
        reachable.unshift(...(this.hostSessions?.values() ?? []));
        if (this.showing) {
          reachable.unshift(this.showing);
        }
      }
      this.showing = pickShowing(reachable, this.showing);
      for (const host of this.hosts) {
        const previous = this.hostSessions?.get(host) ?? this.showing;
        const settled = pickShowing(reachable, previous);
        if (settled) {
          this.hostSessions?.set(host, settled);
          if (!selectedOnly || !this.hostPreviousSessions?.has(host)) {
            this.hostPreviousSessions?.set(host, settled);
          }
        } else {
          this.hostSessions?.delete(host);
          this.hostPreviousSessions?.delete(host);
        }
      }
      // Reconcile navigation with reachable sessions and record the settled selection.
      this.trail = visitPlace(prunePlaces(this.trail, new Set(reachable)), this.showing ?? '');
      this.releaseUnselectedCompressedBody();
      this.dropRemovedSelectionFailures(all, selectionScope ? this.selectionSources!.byFile : null);
      const sessions = this.shownSessions(all);
      if (
        this.showing &&
        sessions[0] &&
        (!this.progressiveCurrent(sessions[0]) || !this.agentFactsCurrent(sessions[0]))
      ) {
        void this.completeSelectedWindow(this.showing, this.selectionGeneration);
      }
      // The facts that change from here on reach the next selection, which computes their sessions.
      const basisBefore = this.selectionBasis;
      const changedBefore = this.settleChangedSessions(selectionScope, all);
      const outcomes = this.outcomesFor(all);
      if (selectionScope) {
        this.selectionOutcomes = outcomes;
        this.sessionOutcomes ??= new Map();
        for (const [id, outcome] of outcomes) this.sessionOutcomes.set(id, outcome);
      } else this.sessionOutcomes = outcomes;
      // Read the Codex name index before computing the listing signature. Renames do not change rollout revisions.
      if (!selectedOnly)
        this.threadNames = readThreadNames(codexSessionIndexPath(), this.threadNames, (name, run) =>
          this.hostStep(name, run),
        );
      const children = this.agentListingStamp(sessions);
      // Selection reuses the catalog spend signature and promotes only its session sources for checking.
      const parentEdges = this.sessionParentEdges(selectedOnly ? (this.authoritativeCatalog ?? all) : all);
      const listed: ListingFacts = {
        showing: this.showing,
        files: all,
        threadNames: this.threadNames.stamp,
        children,
        sessionParents: parentEdges.key,
      };
      const sourceSignature = selectedOnly ? this.lastSpendSourceSignature : spendSourceSignature(listed);
      listed.sourceSignature = sourceSignature;
      const signature = listingSignature(listed);
      const sourcesMoved = sourceSignature !== this.lastSpendSourceSignature;
      this.lastSpendSourceSignature = sourceSignature;
      const signedRows = this.spendSourceRows ?? [];
      if (!selectedOnly) this.spendSourceRows = all;
      // The directories whose watcher failed to open in this refresh. A refresh of the held catalog opens them again, and a
      // quiet poll does not.
      let unwatched = 0;
      if (!selectedOnly) {
        const targeted = new Set((targetedRefreshPaths ?? []).map(normalizeFsPath));
        if (sourcesMoved) {
          // Child discovery can advance rows the refresh did not name. The signature now includes
          // them, so no later offer sees them move. This offer names every row that moved.
          const signed = new Map(signedRows.map((session) => [session.file, session]));
          for (const session of all) {
            const held = signed.get(session.file);
            if (!held || !sameSessionRevision(held, session)) {
              targeted.add(normalizeFsPath(session.file));
            }
          }
        }
        const listedRevisions = targeted.size
          ? new Map(
              all
                .filter((session) => targeted.has(normalizeFsPath(session.file)))
                .map((session) => [session.file, { mtimeMs: session.mtimeMs, size: session.size }]),
            )
          : trustedListedRevisions(all, this.catalogWalked, this.showing);
        this.updateProjectSpendIntegrity?.(all);
        if (this.watching) {
          unwatched = this.watchDirectories(watchDirs(all, this.spendIntegrity?.warmFiles()));
        }
        if (this.projectSpendHydrated && sourcesMoved) {
          this.scheduleProjectSpendIndex(listedRevisions, targeted);
        }
      }
      // A walk that kept the settled discovery records no basis while a watcher failed to open, so the next poll refreshes and
      // opens it. A refresh of the held catalog keeps its basis, so a watcher that never opens adds no refresh to each poll.
      const keptUnwatched = walkKept ? unwatched : 0;
      // Newly enriched metadata can change unread answers without changing transcript revisions.
      const glanced = this.windows.size;
      const heldWindows = this.windows;
      const windows = this.glanceAt(all, sessions);
      if (selectionScope) {
        this.selectionWindows = windows;
        for (const source of all) {
          const window = windows.get(source.sessionId);
          if (window) this.windows.set(source.sessionId, window);
          else this.windows.delete(source.sessionId);
        }
      } else {
        this.windows = windows;
        for (const [session, window] of heldWindows) {
          if (!this.windows.has(session) && this.membershipOf(session) === 'unknown') this.windows.set(session, window);
        }
      }
      const statusFacts = [
        ...(selectionScope
          ? sessions.flatMap((session) => this.newestBySession.get(session.sessionId) ?? [])
          : this.newestBySession.values()),
        ...[...outcomes]
          .filter(([id, outcome]) => !this.newestBySession.has(id) && outcome)
          .map(([, outcome]) => outcome as TurnOutcome),
      ];
      // Reconcile expired compaction activity before deciding whether to render. Removed activity requires an update.
      const swept = this.dropSpentPresses();
      // Exit evidence and row identities settle first, so a newly listed session answers from the rows of this refresh.
      this.pruneExits(all);
      const refreshRows = [
        ...scopedDrafts.map((draft) => ({ id: draft.draftId, agentKey: draft.profile.agent })),
        ...scopedPendingRecords.map((pending) => ({ id: pending.sessionId, agentKey: pending.agent })),
        ...all.map((session) => ({ id: session.sessionId, agentKey: session.agent })),
      ];
      if (selectionScope) this.selectionStatusRows = refreshRows;
      let childExpiry = Infinity;
      const liveChildren = this.liveOpenChildren(now, outcomes, refreshRows, (at) => {
        childExpiry = Math.min(childExpiry, at);
      });
      // The child files that this synchronous run checked, with the versions that the live child check read.
      const childVersions = this.claudeChildVersionsThisRun;
      // The earliest time at which a live child, a held dispatch fact, a running turn or a counted background command changes
      // with no file change.
      let quietUntil = Math.min(childExpiry, dispatchDue);
      const noteQuietUntil = (at: number) => {
        quietUntil = Math.min(quietUntil, at);
      };
      const collectedBefore = this.collectedAt;
      // The comparison stops at the first turn whose status moved, so its limits cover every turn only when nothing moved.
      const statusChanged =
        !swept && statusMoved(statusFacts, this.collectedAt, now, quietListing ? noteQuietUntil : undefined);
      if (
        !swept &&
        !refreshWanted({
          force:
            force ||
            (checkCommits && this.commitChecksSkipped) ||
            (this.metadataRevision ?? 0) !== (this.drawnMetadataRevision ?? 0) ||
            (this.metadataFactsRevision ?? 0) !== factsBefore,
          signature,
          lastSignature: this.lastSignature,
          glancedBefore: glanced,
          glancedNow: this.windows.size,
          statusMoved: statusChanged,
          dispatchFiguresMoved: this.dispatchFiguresRevision !== this.drawnDispatchFiguresRevision,
          openChildren: {
            drawn: this.drawnOpenChildren,
            now: openChildrenKey(
              liveChildren,
              this.liveBackgroundCommands(now, undefined, undefined, quietListing ? noteQuietUntil : undefined),
            ),
          },
        })
      ) {
        // The listing signature still names the files that the held rows describe, so the last computation stands for the
        // accepted catalog. The facts that changed wait for the next computation.
        this.restoreChangedSessions(changedBefore);
        if (basisBefore && this.authoritativeCatalog) {
          if (this.selectionSources?.catalog === basisBefore.catalog)
            this.selectionSources = { ...this.selectionSources, catalog: this.authoritativeCatalog };
          this.selectionBasis = { ...basisBefore, catalog: this.authoritativeCatalog };
        }
        const exitMiss = dispatchChanged ? 'dispatchChanged' : replyHeld ? 'replyHeld' : '';
        const quiet =
          quietListing && !exitMiss
            ? this.quietSnapshot(
                quietListing,
                shownSource,
                childVersions,
                { rows: sessions, stamp: children },
                promptFiles,
                quietUntil,
                now,
              )
            : undefined;
        if (!listingMiss) noBasis = exitMiss || (quiet ? 'exit' : 'snapshot');
        if (!selectedOnly) this.performanceCounters.recordRefreshStage('unchanged');
        if (!selectedOnly && this.repositoryScopeReady) this.onSessionRowsRefreshed?.();
        if (!selectedOnly && this.repositoryScopeReady) this.onDispatchEvidence?.();
        if (!selectedOnly && this.repositoryScopeReady && this.saved.agentRead?.length) this.restoreAgentReads();
        if (!selectedOnly) {
          this.scheduleProjectSpendHydration(generation);
          const enrichmentStarted = performance.now();
          recordStage('build', enrichmentStarted - enumerationEnded - stagedMs);
          const enrichment = await this.prepareRailEnrichment(all, generation, controller.signal);
          this.postSessionLoading(generation, controller.signal);
          serveOwed();
          if (
            (enrichment.changed || enrichment.progress) &&
            !controller.signal.aborted &&
            generation === this.refreshGeneration
          ) {
            this.refreshFrom('enrichment', enrichment.changed, true, enrichment.stale.length ? enrichment.stale : null);
            if (quiet) noBasis = 'followUp';
          } else if (quiet)
            noBasis = this.commitQuietBasis(
              quiet,
              readsBefore,
              generation,
              controller.signal,
              walkGeneration,
              keptUnwatched,
            );
          recordStage('enrichment', performance.now() - enrichmentStarted);
        }
        return;
      }
      this.lastSignature = signature;
      const metadataRevision = this.metadataRevision ?? 0;
      const figuresRevision = this.dispatchFiguresRevision;
      if (selectionScope) {
        const index = this.selectionSources!;
        this.evictOverBudget(
          (file) => index.byFile.get(file)?.sessionId ?? '',
          (sessionId) => index.byId.get(sessionId)?.[0],
        );
      } else this.evictCache(sessions, all);
      const newestBefore = this.newestBySession;
      const heldChecks = this.commitRepositories.heldChecks;
      this.cards = this.collect(
        sessions.filter((session) => this.cache.has(session.file)),
        now,
        liveChildren,
        checkCommits,
      );
      // A full collection with checks enabled queues every expired check of the shown rows, also when it collects no cached
      // row. A selection collects only its scope, so it leaves the flag as it was. A refresh that exits before this point
      // leaves the flag armed: the skipped check is still unqueued, and the flag forces the next refresh to collect.
      if (checkCommits && !selectionScope) this.commitChecksSkipped = false;
      else if (!checkCommits && this.commitRepositories.heldChecks !== heldChecks) this.commitChecksSkipped = true;
      // An accepted selected window can replace a live prompt with its recorded turn here.
      this.dropSpentPresses();
      const gained = agentsWithNewTurns(this.seenTurns, this.turnMarks);
      this.seenTurns = gained.seen;
      if (gained.agents.length) {
        this.onTurnsFinished?.(gained.agents);
      }
      // Build the rows of the computed sessions, independent of selected transcript reads. A selection with a scope builds the
      // rows of its scope, and every other refresh builds the rows of every listed session.
      const counts = this.unreadCounts();
      const fullLabels = new Map<string, string>();
      const wordingDay = railWordingDay(now);
      this.heldSessionRows ??= new PayloadRows();
      let sessionRows = all.map((f) =>
        this.sessionRowOf(
          f,
          parentEdges.edges,
          sessions.some((s) => s.sessionId === f.sessionId),
          fullLabels,
          wordingDay,
        ),
      );
      sessionRows = [
        ...scopedDrafts.map((draft) =>
          this.heldSessionRows!.read(
            draft.draftId,
            [false, draft.createdAt, draft.profile.agent, wordingDay],
            () =>
              syntheticDraftRows([
                {
                  draftId: draft.draftId,
                  createdAt: draft.createdAt,
                  agent: AGENT_NAMES[draft.profile.agent],
                  agentKey: draft.profile.agent,
                },
              ])[0],
          ),
        ),
        ...scopedPendingRecords.map((pending) =>
          this.heldSessionRows!.read(
            pending.sessionId,
            [false, pending.createdAt, pending.agent, wordingDay],
            () =>
              syntheticDraftRows([
                {
                  draftId: pending.sessionId,
                  createdAt: pending.createdAt,
                  agent: AGENT_NAMES[pending.agent],
                  agentKey: pending.agent,
                },
              ])[0],
          ),
        ),
        ...sessionRows,
      ];
      if (selectionScope) {
        // Every row of the scope holds a place in the held rows, which `selectionScope` checked.
        this.selectionRows = sessionRows;
        this.indexSessionRows();
        for (const row of sessionRows)
          (this.sessionRows as (typeof row)[])[this.sessionRowIndex!.byId.get(row.id)!] = row;
      } else {
        this.sessionRows = sessionRows;
        this.heldSessionRows?.retain(new Set(this.sessionRows.map((row) => row.id)));
      }
      if (!selectedOnly && this.repositoryScopeReady) this.onSessionRowsRefreshed?.();
      if (!selectedOnly && this.repositoryScopeReady) this.onDispatchEvidence?.();
      if (!selectedOnly && this.repositoryScopeReady && this.saved.agentRead?.length) this.restoreAgentReads();
      if (!selectedOnly && this.authoritativeCatalog !== null) {
        this.drainInitialCatalogRefresh();
        this.drainPendingQueues();
      }
      const metadata = all.map((session) => [session.sessionId, this.metaFor(session)] as const);
      if (selectionScope) {
        // The shared figures keep their identity, and the session list keys compare each entry.
        const markNow = Date.now();
        for (const [sessionId, meta] of metadata) {
          this.metadataStatsBySession = this.metadataStatFigures.readOne(
            sessionId,
            derivedTitleStats(meta),
            (facts, _sessionId, quotedAt) => sessionStatsFromFacts(facts, undefined, quotedAt),
          );
          this.metadataRailCaches = this.metadataCacheFigures.readOne(
            sessionId,
            derivedTitleCacheStats(meta),
            (facts) => this.noteRailMark(sessionId, railCacheMarkOf(facts, markNow)),
            (mark) => mark === null || mark.expiresAt > markNow,
          );
        }
        // Only the shown sessions hold a timeline mark, so their revisions are computed again.
        const railRevisions: Record<string, RailCacheRevision | null> = {};
        for (const sessionId of Object.keys(this.parsedRailCaches))
          for (const source of this.selectionSources!.byId.get(sessionId) ?? [])
            railRevisions[sessionId] = derivedTitleCacheRevision(this.metaFor(source));
        this.metadataRailRevisions = railRevisions;
      } else {
        this.metadataStatsBySession = this.metadataStatFigures.read(
          metadata.map(([sessionId, meta]) => [sessionId, derivedTitleStats(meta)] as const),
          (facts, _sessionId, quotedAt) => sessionStatsFromFacts(facts, undefined, quotedAt),
        );
        // Recompute expired cache marks so the cached value becomes null.
        const markNow = Date.now();
        this.metadataRailCaches = this.metadataCacheFigures.read(
          metadata.map(([sessionId, meta]) => [sessionId, derivedTitleCacheStats(meta)] as const),
          (facts, sessionId) => this.noteRailMark(sessionId, railCacheMarkOf(facts, markNow)),
          (mark) => mark === null || mark.expiresAt > markNow,
        );
        // Only a session with a timeline mark compares revisions. The other sessions keep their list mark.
        const railRevisions: Record<string, RailCacheRevision | null> = {};
        for (const [sessionId, meta] of metadata) {
          if (Object.hasOwn(this.parsedRailCaches, sessionId)) {
            railRevisions[sessionId] = derivedTitleCacheRevision(meta);
          }
        }
        this.metadataRailRevisions = railRevisions;
      }
      // The first reading holds unless a listed child reaches its quiet limit during this refresh.
      const statusClock = Date.now();
      const childExpired = statusClock > childExpiry;
      const railNow = childExpired ? statusClock : now;
      const { statuses, openChildren } = this.railStatuses(
        railNow,
        undefined,
        childExpired ? this.liveOpenChildren(railNow, outcomes, refreshRows) : liveChildren,
      );
      if (selectionScope) this.moveRailGroups(selectionScope, statuses);
      const railInput = this.railInputFor(counts, statuses, openChildren, railNow);
      const railKey = selectedOnly ? null : railInputKey(railInput, wordingDay);
      const railPending = this.lifetimeFigures.answers();
      const railAdoptions = sessionAdoptions(this.sessionAliases);
      // A selection settles no adoptions and reads no serialized form, so only a catalog render serializes them.
      const railAdoptionsJson = selectedOnly ? '' : JSON.stringify(railAdoptions);
      // Resource URIs and icon fonts are resolved separately for each host.
      const light = isLightColourTheme();
      if (!selectedOnly) {
        this.performanceCounters.recordRefreshStage('rendered');
        // A render post counts its caller, the refresh reason, and each session list input that differs from the last render
        // or session list post, in the style of `railPost:`.
        if (this.hosts.length) {
          this.performanceCounters.recordWork(`renderPost:${refreshReason}`);
          const changes = this.lastRailKey ? railInputChanges(this.lastRailKey, railKey!) : ['first'];
          if (this.lastRailKey && railAdoptionsJson !== this.lastRailAdoptionsJson) changes.push('sessionAdoptions');
          for (const change of changes)
            this.performanceCounters.recordWork(`renderPostInput:${refreshReason}:${change}`);
        }
      }
      let largestRenderBytes: number | null = null;
      // The session list decides when the source count ends and when the loading line starts its hold, once for every panel.
      // The walk that names the list's first blocker also decides its state, so a withheld render reads its reason without a second walk.
      const listBlocker = this.sessionLoadingBlocker(generation);
      const listLoading = this.sessionLoadingState(generation, listBlocker);
      const loadingScope = JSON.stringify(this.repositoryScopeRoots);
      this.settleSourceCount(listLoading);
      if (listLoading.complete && this.authoritativeCatalogScope === loadingScope)
        this.loadingLine.hold(loadingScope, generation, selectedOnly ? 'selection' : 'render');
      const metadataAcceptedHosts = new Set<PanelHost>();
      // The time inside the render post of every panel.
      let postMs = 0;
      this.heldRailPayloads ??= new Map();
      this.heldHostRows ??= new WeakMap();
      for (const host of this.hosts) {
        const hostSession = this.hostSessions?.get(host) ?? this.showing;
        const hostPreviousSession = this.hostPreviousSessions?.get(host) ?? previousSelection;
        const hostDrawn = drawnSessionCards(this.cards, hostSession);
        // Only the selected row carries its full name, parent relationship, and starting worktree.
        const hostParent = this.parentOfShown(hostSession);
        const startWorktree = startingWorktree(
          sessions.find((session) => session.sessionId === hostSession)?.cwd,
          this.folders()[0],
          this.repositoryScope?.checkoutSnapshot?.() ?? [],
        );
        // A selection posts only the rows it changes in this panel, so it builds those rows alone.
        const changedRows = selectedOnly ? new Set([hostSession, hostPreviousSession]) : null;
        // Omit `railName` from general session rows. Session-list cards read it through the separate session-list payload.
        let heldHostRows = this.heldHostRows.get(host);
        if (!heldHostRows) {
          heldHostRows = new PayloadRows();
          this.heldHostRows.set(host, heldHostRows);
        }
        if (!selectionScope) heldHostRows.retain(new Set(this.sessionRows.map((row) => row.id)));
        const hostRows = (
          changedRows
            ? (this.selectionRows ?? this.sessionRows).filter((row) => changedRows.has(row.id))
            : this.sessionRows
        ).map((source) => {
          const selected = source.id === hostSession;
          const full = selected ? (fullLabels.get(source.id) ?? source.label) : source.label;
          return heldHostRows.read(
            source.id,
            [
              source,
              selected,
              full,
              selected ? JSON.stringify(hostParent) : null,
              selected ? JSON.stringify(startWorktree) : null,
            ],
            () => {
              const { railName: _railName, ...row } = source;
              return {
                ...row,
                ...(full === row.label ? {} : { fullLabel: full }),
                ...(selected && hostParent ? { parent: hostParent } : {}),
                ...(selected && startWorktree ? { startWorktree } : {}),
                shown: selected,
              };
            },
          );
        });
        const hostInput = this.railInputFor(counts, statuses, openChildren, railNow, hostSession);
        // A selection hands the payload of a session that no panel shows any more to the session it shows, so the next
        // render compares its rows with the rows that panel holds.
        if (selectedOnly && !this.heldRailPayloads.has(hostSession)) {
          const shownNow = new Set(this.hosts.map((open) => this.hostSessions?.get(open) ?? this.showing));
          const spare = [...this.heldRailPayloads.keys()].find((session) => !shownNow.has(session));
          const held =
            spare === undefined
              ? new RailPayloadRows(this.heldRailPayloads.values().next().value)
              : this.heldRailPayloads.get(spare)!;
          if (spare !== undefined) this.heldRailPayloads.delete(spare);
          this.heldRailPayloads.set(hostSession, held);
        }
        const hostRail = selectedOnly
          ? railPayload(hostInput, changedRows!)
          : (() => {
              let heldRail = this.heldRailPayloads.get(hostSession);
              if (!heldRail) {
                heldRail = new RailPayloadRows(this.heldRailPayloads.values().next().value);
                this.heldRailPayloads.set(hostSession, heldRail);
              }
              return heldRail.read(hostInput, railPayload, wordingDay);
            })();
        const selectedSession = sessions.find((session) => session.sessionId === hostSession);
        const loadingNewest = selectedSession ? !this.progressiveCurrent(selectedSession) : false;
        const loadingLabel = loadingNewest
          ? (hostRows.find((row) => row.id === hostSession)?.label ?? hostSession)
          : null;
        const selectedFailure = selectedSession && this.drawnSelectionFailure(selectedSession);
        if (selectedFailure) this.performanceCounters?.abandonSelection?.(host, 'read-failed');
        else if (!selectedSession && (this.authoritativeCatalog !== null || this.newDrafts[hostSession ?? '']))
          this.performanceCounters?.abandonSelection?.(
            host,
            this.newDrafts[hostSession ?? ''] ? 'draft' : 'session-unavailable',
          );
        const discoveryLoading = selectedFailure
          ? hostDrawn.length
            ? {
                diagnosis: null,
                history: { kind: 'failed' as const, label: 'Could not read this session. Select it to try again.' },
              }
            : { diagnosis: { message: 'Could not read this session. Select it to try again.' }, history: null }
          : newestTurnLoading(loadingLabel, hostDrawn.length > 0);
        const olderHistory = (() => {
          const window = selectedSession ? this.readWindows.get(selectedSession.sessionId) : undefined;
          if (!selectedSession || !window) {
            return null;
          }
          if (discoveryLoading.history) {
            return discoveryLoading.history;
          }
          const held = this.history.get(selectedSession.sessionId);
          const control = olderHistoryControl({
            sessionId: selectedSession.sessionId,
            possible: olderHistoryPossible({
              size: selectedSession.size,
              readBytes: window.readBytes,
              turnLimitReached: window.turnLimitReached,
            }),
            paged: held !== undefined && held.requests > 0,
            atBeginning: held?.atBeginning ?? false,
            busy: this.historyRequest?.sessionId === selectedSession.sessionId,
            failed: held?.failed ?? false,
            emptyRuns: held?.emptyRuns ?? 0,
            requests: held?.requests ?? 0,
            loadedTurns: window.loadedTurns,
          });
          return control ? { ...control, session: selectedSession.sessionId } : null;
        })();
        const diagnosis =
          discoveryLoading.diagnosis ??
          (hostDrawn.length
            ? null
            : emptyTimeline({
                folders: this.folders().length,
                session: hostSession !== null,
                draft: Boolean(hostSession && this.newDrafts[hostSession]),
              }));
        const payloadInput = {
          rail: hostRail,
          hidden: this.hidden,
          pinnedTop: this.pinnedTop,
          comments: this.saved.comments,
          sessions: hostRows,
          showing: hostSession,
          sessionAdoptions: railAdoptions,
          maxSessions: Math.max(1, readSetting('maxSessions')),
          timelineLayout: {
            cardLayout: readSetting('timeline.cardLayout'),
            promptPosition: readSetting('timeline.promptPosition'),
          },
          olderHistory,
          diagnosis,
        };
        const payload = selectedOnly
          ? selectionPayload({ ...payloadInput, previousShowing: hostPreviousSession })
          : renderPayload({ ...payloadInput, projectSpend: this.projectSpendPayload() });
        if (!selectedOnly) {
          for (const route of this.clearRoutes?.values() ?? []) {
            if (route.hosts.has(host)) {
              route.hosts.set(host, generation);
            }
          }
        }
        this.startupLoadingSent = JSON.stringify(
          this.loadingLine.held(loadingScope) && !listLoading.complete ? { ...listLoading, held: true } : listLoading,
        );
        this.publishSessionQueryContext();
        const message = {
          ...payload,
          // A held line marks a pending stamp held. A newest-turn read then keeps the stamp incomplete, so the panel's completion
          // acknowledgement waits for it, but the line stays hidden and the read reaches only the log.
          startup:
            selectedOnly && this.authoritativeCatalog === null
              ? undefined
              : this.loadingLine.present(
                  selectedOnly ? 'selection' : 'render',
                  this.withSourceCount({ ...listLoading, complete: !loadingNewest && listLoading.complete }),
                  loadingScope,
                  () => listBlocker ?? { reason: 'newest turn loading' },
                ),
          usage:
            typeof this.usagePayloadForSession === 'function'
              ? this.usagePayloadForSession(hostSession, host.webview)
              : this.usagePayload(host.webview),
          cards: this.themedFor(hostDrawn, host.webview, light),
          // Heading figures are keyed by session. Cost and turn count cover its lifetime, while context describes the current window.
          ...(selectedOnly ? {} : { stats: hostRail.stats }),
          // Resolve icon-font rules for this webview. Image-only themes supply no font rules.
          ...(selectedOnly ? {} : { iconFonts: this.icons.fontFaces(host.webview) }),
        };
        const postStarted = selectedOnly ? 0 : performance.now();
        // The owed walk waits for this post when the panel is visible and ready.
        const serving = owedServing && this.readyHosts.has(host) && host.visible() ? owedServing : null;
        if (serving) serving.undelivered++;
        void this.postRows(
          host,
          message,
          (serializedBytes) => {
            if (serializedBytes !== null) {
              largestRenderBytes = Math.max(largestRenderBytes ?? 0, serializedBytes);
            }
          },
          selectedSession ? this.cache.get(selectedSession.file)?.read : undefined,
          Boolean(selectedSession) && (hostDrawn.length > 0 || !loadingNewest) && !selectedFailure,
          wordingDay,
        ).then(
          (accepted) => {
            if (serving && accepted) serving.undelivered--;
            if (accepted && !controller?.signal.aborted && generation === this.refreshGeneration) {
              this.drawnDispatchFiguresRevision = Math.max(
                this.drawnDispatchFiguresRevision ?? 0,
                figuresRevision ?? 0,
              );
              if (!selectedOnly) {
                metadataAcceptedHosts.add(host);
                // Hidden hosts receive a forced refresh when they become visible.
                if (
                  this.hosts.every(
                    (open) => !this.readyHosts.has(open) || !open.visible() || metadataAcceptedHosts.has(open),
                  )
                ) {
                  this.drawnMetadataRevision = Math.max(this.drawnMetadataRevision ?? 0, metadataRevision);
                }
              }
            }
          },
          () => {},
        );
        if (!selectedOnly) {
          const postEnded = performance.now();
          postMs += postEnded - postStarted;
          this.performanceCounters.recordStartup('firstRenderPosted', postEnded);
          // The panel's row sender encoded this post synchronously, so its record describes this post.
          const changed = this.rowSender(host).lastRailChanges;
          if (changed)
            for (const [field, rows] of Object.entries(changed.fields))
              this.performanceCounters.recordWork(`renderPostField:${refreshReason}:${field}`, rows);
        }
        if (!selectedOnly && (this.codexColdPass?.listing || this.finishedColdPass)) this.armColdPassPaintLimit();
        if (hostSession) {
          this.hostPreviousSessions?.set(host, hostSession);
        }
      }
      if (!selectedOnly) {
        if (this.hosts.length) recordStage('post', postMs);
        this.projectSpendHydrationReady = true;
        this.scheduleProjectSpendHydration(generation);
      }
      // The payload just posted words the rail from the read state as it stands, which settles
      // the rail a save skipped. Marked here rather than where the rail was worded, because a
      // render that aborts before this point posts nothing.
      this.railSeedSkipped = false;
      const shownSessions = new Set(this.hosts.map((host) => this.hostSessions?.get(host) ?? this.showing));
      for (const showing of this.heldRailPayloads.keys()) {
        if (!shownSessions.has(showing)) this.heldRailPayloads.delete(showing);
      }
      const shownIds = new Set(sessions.map((session) => session.sessionId));
      // A computation of every listed session builds each row whose wording moved, so the instants that passed have their
      // successors.
      if (!selectionScope && this.railClock) advanceRailClock(this.railClock, now, []);
      if (selectionScope) this.advanceSelectionBasis(now, shownIds);
      else if (!selectedOnly && all !== this.authoritativeCatalog) this.selectionBasis = undefined;
      else this.recordSelectionBasis(now, wordingDay, shownIds, selectedOnly);
      if (!this.hosts.length) this.heldSessionRows?.clear();
      if (!selectedOnly) {
        // A selection omits peer rows, labels and adoptions, so it cannot settle their keys.
        this.lastRailMessageType = largestRenderBytes === null ? null : 'render';
        this.lastRailMessageSerializedBytes = largestRenderBytes;
        this.lastRailAdoptionsJson = railAdoptionsJson;
        this.lastRailKey = railKey;
        this.railPendingAnswers = railPending;
        this.lastRailRevision = this.railRevision;
        this.lastRailDay = wordingDay;
        this.lastRailCountsJson = JSON.stringify([...counts]);
      }
      this.checkpointDerivedCache();
      if (selectedOnly) {
        return;
      }
      let quiet: QuietBasis | undefined;
      const exitMiss = dispatchChanged
        ? 'dispatchChanged'
        : replyHeld
          ? 'replyHeld'
          : swept
            ? 'swept'
            : statusChanged
              ? 'statusChanged'
              : collectedBefore > 0
                ? ''
                : 'noCollection';
      if (quietListing && !exitMiss) {
        // The next refresh compares the newest drawn turns and the outcomes of every other session at the render clock. The
        // comparison before the render noted the outcomes of the sessions that no render drew. It noted the sessions that this
        // render stopped drawing by their drawn turns, so their outcomes join the drawn turns here. After a status that
        // moved, the comparison noted only some turns, so the next poll refreshes.
        const undrawn = [...newestBefore.keys()].flatMap((id) => {
          const outcome = this.newestBySession.has(id) ? null : outcomes.get(id);
          return outcome ? [outcome] : [];
        });
        statusMoved([...this.newestBySession.values(), ...undrawn], this.collectedAt, this.collectedAt, noteQuietUntil);
        quiet = this.quietSnapshot(
          quietListing,
          shownSource,
          childVersions,
          { rows: sessions, stamp: children },
          promptFiles,
          quietUntil,
          now,
        );
      }
      if (!listingMiss) noBasis = exitMiss || (quiet ? 'exit' : 'snapshot');
      // Post an accepted selected window before the next bounded metadata batch.
      const factsRevision = this.metadataFactsRevision ?? 0;
      if (metadataAfterRender) {
        const metadataStarted = performance.now();
        const prepared = await this.prepareMetadata(all, generation, controller.signal);
        recordStage('metadata', performance.now() - metadataStarted);
        if (!prepared) return;
      }
      // The render drew each entry from before these reads, so a read that moved a drawn fact needs a follow-up render.
      const factsMoved = metadataAfterRender && (this.metadataFactsRevision ?? 0) > factsRevision;
      if (metadataAfterRender) this.performanceCounters?.recordStartup('metadataPrepared', performance.now());
      if (controller.signal.aborted || generation !== this.refreshGeneration) {
        return;
      }
      if (metadataAfterRender && this.metadataRevision > metadataRevision) {
        serveOwed();
        this.refreshFrom('metadata', false, true);
      }
      const enrichmentStarted = performance.now();
      recordStage('build', enrichmentStarted - enumerationEnded - stagedMs);
      if (
        (await this.prepareProgressive(sessions, generation, controller.signal)) &&
        !controller.signal.aborted &&
        generation === this.refreshGeneration
      ) {
        serveOwed();
        this.refreshFrom('progressive', true, true, null, true);
        if (quiet) noBasis = 'followUp';
      } else {
        const enrichment = await this.prepareRailEnrichment(all, generation, controller.signal);
        this.postSessionLoading(generation, controller.signal);
        serveOwed();
        const changed = enrichment.changed || factsMoved;
        if ((changed || enrichment.progress) && !controller.signal.aborted && generation === this.refreshGeneration) {
          this.refreshFrom('enrichment', changed, true, enrichment.stale.length ? enrichment.stale : null);
          if (quiet) noBasis = 'followUp';
        } else if (quiet)
          noBasis = this.commitQuietBasis(
            quiet,
            readsBefore,
            generation,
            controller.signal,
            walkGeneration,
            keptUnwatched,
          );
      }
      recordStage('enrichment', performance.now() - enrichmentStarted);
    } catch (error) {
      // A computation that stopped part way leaves no state that a selection can extend.
      this.selectionBasis = undefined;
      if (!selectedOnly && controller && this.refreshController === controller && !controller.signal.aborted) {
        this.failSessionLoading(generation, controller.signal);
      }
      console.warn('Arc: session reading failed.', error);
    } finally {
      refreshEnded();
      if (!selectedOnly && noBasis && (refreshReason === 'poll' || refreshReason?.startsWith('poll:')))
        this.performanceCounters.recordWork(`poll:noBasis:${noBasis}`);
      // A refresh that ends before its enrichment pass leaves no turn starts that it carried. An entry that holds the turn
      // starts of a newer refresh keeps them.
      const carried = controller && this.carriedStarts?.get(controller.signal);
      if (carried) {
        this.carriedStarts.delete(controller!.signal);
        for (const [file, held] of carried) {
          const current = this.titles.get(file);
          if (current?.heldStarts !== held) continue;
          this.storeTitleEntry(file, withoutHeldStarts(current));
          this.derivedCacheCheckpointState.markChanged();
        }
      }
      this.selectionRows = undefined;
      this.selectionStatusRows = undefined;
      this.selectionOutcomes = undefined;
      this.selectionWindows = undefined;
      if (selectedOnly && --this.selectedRefreshes === 0) this.drainCompressedRows();
      const owned = !selectedOnly && controller !== null && this.releaseCatalogRefresh(controller);
      this.performanceCounters.recordRefresh(refreshReason, performance.now() - refreshStarted);
      this.health?.observe('refresh', performance.now() - refreshStarted);
      // Run triggers retained during opening reads even when refresh ended before acquiring its controller.
      if (owned || (primed && !this.refreshController)) {
        this.runPendingRefresh();
        if (owned) this.scheduleDiscoveryContinuation();
      }
    }
  }

  // The sources of `sessions` in `catalog`, in catalog order for each session. The index follows the catalog's identity.
  private sourcesForSelection(catalog: readonly SessionFile[], sessions: ReadonlySet<string>): SessionFile[] {
    if (this.selectionSources?.catalog !== catalog) {
      const byId = new Map<string, SessionFile[]>();
      const byFile = new Map<string, SessionFile>();
      for (const source of catalog) {
        const rows = byId.get(source.sessionId);
        if (rows) rows.push(source);
        else byId.set(source.sessionId, [source]);
        if (!byFile.has(source.file)) byFile.set(source.file, source);
      }
      this.selectionSources = { catalog, byId, byFile };
    }
    return [...sessions].flatMap((id) => this.selectionSources!.byId.get(id) ?? []);
  }

  // Each panel's current and previous session, with the session that the selection leaves.
  private switchedSessions(previousSelection: string | null): Set<string> {
    return new Set(
      [
        this.showing,
        previousSelection,
        ...this.hosts.flatMap((host) => [this.hostSessions?.get(host), this.hostPreviousSessions?.get(host)]),
      ].filter((session): session is string => typeof session === 'string'),
    );
  }

  // The sessions that a selection computes, or null when the selection computes every listed session. A selection extends the
  // last computation of every listed session while the state that the computation read stands. The scope holds the switched
  // sessions, the sessions drawn as shown, the running group, the sessions whose facts changed, and the rows whose age wording
  // or cache mark moved.
  private selectionScope(switched: ReadonlySet<string>, now: number): Set<string> | null {
    const basis = this.selectionBasis;
    const catalog = this.authoritativeCatalog;
    const groups = this.railOrderGroups;
    const clock = this.railClock;
    if (!basis || !catalog || !groups || !clock || this.showing === null) return null;
    this.indexSessionRows();
    const rows = this.sessionRowIndex!.byId;
    if (
      rows.size !== this.sessionRows.length ||
      groups.order !== this.railOrder ||
      this.basisInputMoved(basis, catalog, now) ||
      basis.day !== railWordingDay(now)
    )
      return null;
    this.sourcesForSelection(catalog, new Set());
    const index = this.selectionSources!;
    const scope = new Set<string>();
    for (const id of switched) {
      if (!rows.has(id)) return null;
      if (!this.newDrafts[id] && !this.awaitingSessionRecords[id] && !index.byId.has(id)) return null;
      scope.add(id);
    }
    for (const id of [...(this.railOrder ?? []).slice(0, groups.running), ...basis.shown])
      if (rows.has(id)) scope.add(id);
    // A write to a child can make its parent live again with no change of the parent's own facts.
    for (const id of this.childParents().keys()) {
      const outcome = this.sessionOutcomes.get(id);
      if (
        rows.has(id) &&
        outcome &&
        outcome.processEndedAt === undefined &&
        (outcome.openChildren?.length || outcome.closedChildren?.some((child) => typeof child !== 'string'))
      )
        scope.add(id);
    }
    // Lifetime facts keep the identity of each session's entry until its records move.
    const lifetime = basis.lifetime && this.lifetimeRailFacts();
    if (lifetime && basis.lifetime && lifetime !== basis.lifetime) {
      for (const id of new Set([...Object.keys(lifetime), ...Object.keys(basis.lifetime)]))
        if (lifetime[id] !== basis.lifetime[id] && rows.has(id)) scope.add(id);
    }
    for (const file of this.changedSessionFiles ?? []) {
      const source = index.byFile.get(file);
      if (source) scope.add(source.sessionId);
    }
    for (const id of this.changedSessionIds ?? []) if (index.byId.has(id)) scope.add(id);
    for (const id of railClockDue(clock, now)) if (rows.has(id)) scope.add(id);
    return scope;
  }

  // The drafts and pending records that a computation lists, by the fields of their rows.
  private selectionDraftsKey(): string {
    return JSON.stringify([
      this.repositoryScopeRoots,
      Object.values(this.newDrafts ?? {}).map((draft) => [
        draft.draftId,
        draft.cwd,
        draft.createdAt,
        draft.profile.agent,
      ]),
      Object.values(this.awaitingSessionRecords ?? {}).map((pending) => [
        pending.sessionId,
        pending.cwd,
        pending.createdAt,
        pending.agent,
      ]),
    ]);
  }

  // The sources that a selection computes: the sources of its scope, or every listed source. The sources that the selection
  // revalidated and admitted replace their catalog rows.
  private selectionSourcesOf(scope: ReadonlySet<string> | null, admitted: readonly SessionFile[]): SessionFile[] {
    const replaced = new Map(admitted.map((source) => [source.file, source]));
    const catalog = this.authoritativeCatalog ?? [];
    return (scope ? this.sourcesForSelection(catalog, scope) : catalog).map(
      (source) => replaced.get(source.file) ?? source,
    );
  }

  // A computation of every listed session takes every changed fact and sets aside the state that a selection extends, until
  // it records that state again. A selection takes the changed facts of its scope. A refresh that builds no rows gives the
  // taken facts back.
  private settleChangedSessions(
    scope: ReadonlySet<string> | null,
    sources: readonly SessionFile[],
  ): { files: Set<string>; ids: Set<string> } {
    const files = this.changedSessionFiles ?? new Set<string>();
    const ids = this.changedSessionIds ?? new Set<string>();
    if (!scope) {
      this.changedSessionFiles = new Set();
      this.changedSessionIds = new Set();
      this.selectionBasis = undefined;
      return { files, ids };
    }
    const taken = { files: new Set<string>(), ids: new Set<string>() };
    for (const source of sources) if (files.delete(source.file)) taken.files.add(source.file);
    for (const id of scope) if (ids.delete(id)) taken.ids.add(id);
    return taken;
  }

  private restoreChangedSessions(taken: { files: Set<string>; ids: Set<string> }): void {
    for (const file of taken.files) this.noteChangedSession(file);
    for (const id of taken.ids) (this.changedSessionIds ??= new Set()).add(id);
    if (taken.ids.size) this.changedSessionsRevision = (this.changedSessionsRevision ?? 0) + 1;
  }

  // A changed metadata entry or read window of `file`, which the next selection computes.
  private noteChangedSession(file: string): void {
    (this.changedSessionFiles ??= new Set()).add(file);
    this.changedSessionsRevision = (this.changedSessionsRevision ?? 0) + 1;
  }

  // Records what this computation of every listed session read. A selection that computes every listed session builds the
  // instants of every listed row when the host holds none.
  private recordSelectionBasis(now: number, day: string, shown: ReadonlySet<string>, selection: boolean): void {
    const catalog = this.authoritativeCatalog;
    if (!catalog) {
      this.selectionBasis = undefined;
      return;
    }
    if (selection && !this.railClock) {
      const instants: [string, number][] = this.sessionRows.map((row) => [row.id, relativeChangeAt(row.at, now)]);
      for (const [id, mark] of Object.entries(this.metadataRailCaches)) if (mark) instants.push([id, mark.expiresAt]);
      this.railClock = railClockOf(instants);
    }
    this.selectionBasis = { ...this.basisInputs(catalog, now), day, lifetime: this.lifetimeRead, shown };
  }

  // The host state that a computation of every listed session at `at` reads.
  private basisInputs(catalog: readonly SessionFile[], at: number): BasisInputs {
    return {
      catalog,
      scope: this.authoritativeCatalogScope ?? '',
      rows: this.sessionRows,
      names: this.threadNames.stamp,
      parents: this.sessionParentsOf(),
      spend: this.lastSpendSourceSignature,
      drafts: this.selectionDraftsKey(),
      titles: this.titles,
      compressed: this.compressedFactsRevision,
      running: this.running,
      asks: this.asks,
      exits: this.exitedNow,
      children: this.claudeChildren,
      references: this.claudeChildReferences,
      saved: this.saved,
      prompted: this.saved.prompted,
      agentRuns: this.saved.agentRuns,
      at,
      dispatchPending: this.dispatchDiscoveryPending,
      figures: this.dispatchFiguresRevision,
      ownSessions: this.startedHere?.size ?? 0,
    };
  }

  // The first input of `basis` that the host state no longer holds, or an empty string when every input stands. A clock
  // before the computation moves the input `clock`.
  private basisInputMoved(basis: BasisInputs, catalog: readonly SessionFile[] | null, now: number): string {
    if (basis.catalog !== catalog) return 'catalog';
    if (basis.scope !== this.authoritativeCatalogScope || basis.scope !== JSON.stringify(this.repositoryScopeRoots))
      return 'scope';
    if (basis.rows !== this.sessionRows) return 'rows';
    if (basis.names !== this.threadNames.stamp) return 'names';
    if (basis.parents !== this.sessionParentsOf()) return 'parents';
    if (basis.spend !== this.lastSpendSourceSignature) return 'spend';
    if (basis.drafts !== this.selectionDraftsKey()) return 'drafts';
    if (basis.titles !== this.titles) return 'titles';
    if (basis.compressed !== this.compressedFactsRevision) return 'compressed';
    if (basis.running !== this.running) return 'running';
    if (basis.asks !== this.asks) return 'asks';
    if (basis.exits !== this.exitedNow) return 'exits';
    if (basis.children !== this.claudeChildren) return 'children';
    if (basis.references !== this.claudeChildReferences) return 'references';
    if (basis.saved !== this.saved) return 'saved';
    if (basis.prompted !== this.saved.prompted) return 'prompted';
    if (basis.agentRuns !== this.saved.agentRuns) return 'agentRuns';
    if (basis.dispatchPending !== this.dispatchDiscoveryPending) return 'dispatchPending';
    if (basis.figures !== this.dispatchFiguresRevision) return 'figures';
    if (basis.ownSessions !== (this.startedHere?.size ?? 0)) return 'ownSessions';
    if (now < basis.at) return 'clock';
    return '';
  }

  // Drops the instants that passed by `now`, and records the sessions now shown. The rows and marks that the selection built
  // added their next instants.
  private advanceSelectionBasis(now: number, shown: ReadonlySet<string>): void {
    const basis = this.selectionBasis;
    if (basis)
      this.selectionBasis = {
        ...basis,
        shown,
        at: now,
        lifetime: this.lifetimeRead,
      };
    const clock = this.railClock;
    if (!clock) return;
    advanceRailClock(clock, now, []);
    // An instant of a row built again stays until it passes. Past this size the host drops the instants, and the next
    // selection computes every listed session and builds them.
    if (clock.at.length > this.sessionRows.length + 256) this.railClock = null;
  }

  // What a refresh read, taken where it decides whether to render. It returns nothing when the shown row
  // that its listing checked no longer belongs to the shown session.
  private quietSnapshot(
    listing: { folders: string; sessions: SessionFile[] },
    shownSource: SessionFile | undefined,
    childVersions: ReadonlyMap<string, string> | null,
    agents: { rows: readonly SessionFile[]; stamp: string },
    promptFiles: readonly PromptlessFile[],
    until: number,
    now: number,
  ): QuietBasis | undefined {
    const catalog = this.authoritativeCatalog;
    const showing = this.showing;
    if (!catalog || (shownSource ? shownSource.sessionId !== showing : showing && !this.newDrafts?.[showing]))
      return undefined;
    return {
      inputs: this.basisInputs(catalog, now),
      listing,
      shownSource,
      showing,
      hostSessions: this.hostSessionsKey(),
      changed: this.changedSessionsRevision ?? 0,
      metadata: this.metadataRevision ?? 0,
      facts: this.metadataFactsRevision ?? 0,
      dispatchFacts: this.dispatchFacts,
      spend: this.quietSpendInputs(),
      childVersions: new Map(childVersions ?? []),
      agentRows: agents.rows,
      agents: agents.stamp,
      promptFiles,
      until,
    };
  }

  // Keeps the snapshot as the quiet basis when the refresh read no session file and asked for no follow-up. A writer that
  // moved the state after the snapshot makes the next poll refresh. Returns an empty string when it keeps the snapshot, and
  // otherwise the `commit:` name of the first state that refused it. `walkGeneration` is the walk generation of the refresh's
  // listing. Four more states refuse it: a replaced listing, a newer walk, a walk that no sweep checked and a directory whose
  // watcher failed to open. The refresh of the held catalog that the next poll runs lists the current rows, sweeps the walk
  // and opens the watcher, and a quiet poll does none of these.
  private commitQuietBasis(
    snapshot: QuietBasis,
    readsBefore: number,
    generation: number,
    signal: AbortSignal,
    walkGeneration: number,
    unwatched: number,
  ): string {
    const walk = this.catalogWalk?.generation ?? 0;
    const refused = signal.aborted
      ? 'aborted'
      : generation !== this.refreshGeneration
        ? 'generation'
        : this.pendingRefresh
          ? 'pendingRefresh'
          : this.selectedRefreshes
            ? 'selectedRefreshes'
            : this.commitChecksSkipped
              ? 'commitChecks'
              : (this.sessionReads ?? 0) !== readsBefore
                ? 'sessionReads'
                : this.catalog !== snapshot.listing
                  ? 'listing'
                  : walk !== walkGeneration
                    ? 'walk'
                    : walk > this.sweptWalkGeneration
                      ? 'unswept'
                      : unwatched > 0
                        ? 'unwatched'
                        : '';
    if (refused) return `commit:${refused}`;
    this.quietBasis = snapshot;
    return '';
  }

  // The sessions that each panel shows, in panel order.
  private hostSessionsKey(): string {
    return JSON.stringify([...(this.hostSessions?.values() ?? [])]);
  }

  // The inputs of `lifetimeRailFacts`, which outcomes read, by identity or by value.
  private quietSpendInputs(): unknown[] {
    return [
      this.projectSpendFiles,
      this.projectSpendVisibleFiles,
      this.projectSpendRevision,
      this.projectSpendBusy(),
      this.sessionSpendSources,
      this.compressedFactsRevision,
      this.codexMetas?.revision ?? 0,
    ];
  }

  // The first input that differs from the quiet basis, or an empty string when a refresh would find the state that the basis
  // holds and take the exit that renders nothing. The checks read no listed session. File checks run last: the child files
  // that the live child check read, the agent stamp of the shown rows, the shown session's file, and the session files
  // whose complete scan found no prompt.
  private quietPollMiss(now: number): string {
    const basis = this.quietBasis;
    if (!basis) return 'basis';
    if (
      this.refreshController ||
      this.pendingRefresh ||
      this.selectedRefreshes ||
      this.codexPriming ||
      this.codexColdReads ||
      this.codexColdPass ||
      this.finishedColdPass
    )
      return 'refresh';
    if (this.dispatchDiscoveryPending || this.dispatchSpendPending || this.discoveryComplete !== undefined)
      return 'discovery';
    if (this.compressedRowsDirty?.size || this.compressedRowsWaiting) return 'compressedRows';
    // The gauges count the sessions whose presses keep a poll from standing in for its refresh.
    const held = Object.entries(this.live ?? {});
    let failed = 0;
    let notShown = 0;
    if (held.length) {
      // Each attached panel shows the session that the render of that panel draws.
      const shown = new Set(this.hosts.map((host) => this.hostSessions?.get(host) ?? this.showing));
      for (const [session, presses] of held) {
        if (presses.some((press) => press.failed)) failed++;
        if (!shown.has(session)) notShown++;
      }
    }
    this.performanceCounters.recordGauge?.('heldPresses', held.length);
    this.performanceCounters.recordGauge?.('heldPressesFailed', failed);
    this.performanceCounters.recordGauge?.('heldPressesNotShown', notShown);
    if (this.automaticCompactions?.size || held.length) return 'presses';
    if (now >= basis.until) return 'deadline';
    // The listing of a poll's refresh starts the same way, and the snapshot keeps the periodic check of repository roots.
    const folders = this.folders();
    const scope = this.hostStep('repositoryScope:snapshot', () => this.repositoryScope.snapshot(folders));
    if (
      scope.ready !== this.repositoryScopeReady ||
      JSON.stringify(scope.ready ? scope.roots : []) !== JSON.stringify(this.repositoryScopeRoots) ||
      `${folders.join('\n')}\0${scope.revision}` !== this.catalog?.folders
    )
      return 'folders';
    this.publishWindowState();
    this.threadNames = readThreadNames(codexSessionIndexPath(), this.threadNames, (name, run) =>
      this.hostStep(name, run),
    );
    if (this.catalog !== basis.listing) return 'listing';
    const moved = this.basisInputMoved(basis.inputs, this.authoritativeCatalog, now);
    if (moved) return moved;
    if (this.showing !== basis.showing || this.hostSessionsKey() !== basis.hostSessions) return 'shown';
    if ((this.changedSessionsRevision ?? 0) !== basis.changed) return 'changedSessions';
    if ((this.metadataRevision ?? 0) !== basis.metadata || (this.metadataFactsRevision ?? 0) !== basis.facts)
      return 'metadata';
    if (this.dispatchFacts !== basis.dispatchFacts) return 'dispatchFacts';
    const spend = this.quietSpendInputs();
    if (spend.some((input, at) => input !== basis.spend[at])) return 'spendFacts';
    if ((this.metadataRevision ?? 0) !== (this.drawnMetadataRevision ?? 0)) return 'drawnMetadata';
    if (this.dispatchFiguresRevision !== this.drawnDispatchFiguresRevision) return 'drawnFigures';
    for (const [file, version] of basis.childVersions)
      if (this.claudeChildVersion(file) !== version) return 'childFiles';
    if (this.agentListingStamp(basis.agentRows) !== basis.agents) return 'shownAgents';
    const shown = basis.shownSource;
    if (shown) {
      let revision: ReturnType<typeof fileRevisionOf> | null = null;
      try {
        revision = fileRevisionOf(fs.statSync(shown.file, { bigint: true }));
      } catch {
        // A missing file walks in the refresh.
      }
      if (
        !revision ||
        String(revision.dev) !== String(shown.dev) ||
        String(revision.ino) !== String(shown.ino) ||
        !sameSessionRevision(shown, revision)
      )
        return 'shownFile';
    }
    // The shown file changes most often, so its single stat runs before the stats of the files without a prompt.
    let promptStats = 0;
    try {
      for (const { file, revision } of basis.promptFiles) {
        promptStats++;
        let current: ReturnType<typeof fileRevisionOf> | null = null;
        try {
          current = fileRevisionOf(fs.statSync(file, { bigint: true }));
        } catch {
          // A missing file refreshes.
        }
        if (
          !current ||
          String(current.dev) !== String(revision.dev) ||
          String(current.ino) !== String(revision.ino) ||
          !sameSessionRevision(revision, current)
        )
          return 'promptFiles';
      }
    } finally {
      if (promptStats) this.performanceCounters.recordWork('pollPromptFileStats', promptStats);
    }
    return '';
  }

  // A poll that finds the quiet basis standing runs no refresh. It asks for each shown session's window, runs the session row
  // hooks and posts the loading line, as the refresh that it replaces does.
  private quietPoll(): boolean {
    const miss = this.quietPollMiss(Date.now());
    if (miss) {
      this.performanceCounters.recordWork(`poll:quietMiss:${miss}`);
      return false;
    }
    this.performanceCounters.recordWork('poll:quiet');
    this.hostStep('selectedWindow:beforeAwait', () => {
      for (const session of new Set([this.showing, ...(this.hostSessions?.values() ?? [])])) {
        if (session) void this.completeSelectedWindow(session, this.selectionGeneration);
      }
    });
    if (this.repositoryScopeReady) this.onSessionRowsRefreshed?.();
    if (this.repositoryScopeReady) this.onDispatchEvidence?.();
    if (this.repositoryScopeReady && this.saved.agentRead?.length) this.restoreAgentReads();
    this.scheduleProjectSpendHydration(this.refreshGeneration);
    this.postSessionLoading(this.refreshGeneration, new AbortController().signal);
    return true;
  }

  // Adds the instant at which a built row changes its age wording.
  private noteRailInstant(sessionId: string, at: number): void {
    if (this.railClock === null) return;
    advanceRailClock((this.railClock ??= railClockOf([])), -Infinity, [[sessionId, at]]);
  }

  // Adds the instant at which a derived cache mark ends.
  private noteRailMark(
    sessionId: string,
    mark: ReturnType<typeof railCacheMarkOf>,
  ): ReturnType<typeof railCacheMarkOf> {
    if (mark) this.noteRailInstant(sessionId, mark.expiresAt);
    return mark;
  }

  // Moves the sessions of a selection scope between the running group and the other sessions of the held order, as
  // `stableRailOrder` orders the held order with statuses that differ only in the scope.
  private moveRailGroups(scope: ReadonlySet<string>, statuses: ReturnType<typeof sessionStatusOf>): void {
    const order = this.railOrder ?? [];
    const group = new Set(order.slice(0, this.railOrderGroups!.running));
    const joined = new Set([...scope].filter((id) => !group.has(id) && inRailRunningGroup(statuses.get(id))));
    const left = new Set([...scope].filter((id) => group.has(id) && !inRailRunningGroup(statuses.get(id))));
    if (!joined.size && !left.size) return;
    const running = order.filter((id) => group.has(id) && !left.has(id));
    this.railOrder = [
      ...running,
      ...order.filter((id) => joined.has(id)),
      ...order.filter((id) => left.has(id)),
      ...order.filter((id) => !group.has(id) && !joined.has(id)),
    ];
    this.railOrderGroups = { order: this.railOrder, running: running.length + joined.size };
  }

  private indexSessionRows(): void {
    if (this.sessionRowIndex?.rows !== this.sessionRows || this.sessionRowIndex.byId.size !== this.sessionRows.length)
      this.sessionRowIndex = {
        rows: this.sessionRows,
        byId: new Map(this.sessionRows.map((row, at) => [row.id, at] as const).reverse()),
      };
  }

  // The session list row of one catalog entry.
  private sessionRowOf(
    f: SessionFile,
    edges: ReadonlyMap<string, SessionParentEdge>,
    shown: boolean,
    fullLabels?: Map<string, string>,
    wordingDay = railWordingDay(Date.now()),
  ): (typeof this.sessionRows)[number] {
    // Use recorded activity time, with mtime only when metadata has no timestamp.
    const at = this.activityFor(f);
    const named = this.sessionLabel(f);
    const label = named.label;
    fullLabels?.set(f.sessionId, named.fullLabel);
    const relative = formatRelative(at);
    const agentRun = this.agentRunFor(f, edges);
    this.heldSessionRows ??= new PayloadRows();
    return this.heldSessionRows.read(
      f.sessionId,
      [at, label, named.fullLabel, f.agent, shown, relative, agentRun, wordingDay],
      () => {
        this.noteRailInstant(f.sessionId, relativeChangeAt(at));
        // Bound session-list names by `RAIL_NAME_LIMIT`. Other session surfaces retain the short label.
        const railName = shortenTo(named.fullLabel, RAIL_NAME_LIMIT, '...');
        return {
          id: f.sessionId,
          persisted: true,
          label,
          ...(railName === label ? {} : { railName }),
          // Use the shared calendar formatter for session activity.
          when: formatWhen(at),
          // `agent` is the displayed name. `agentKey` identifies catalogs, prompt settings, and agent callbacks.
          agent: AGENT_NAMES[f.agent],
          agentKey: f.agent,
          shown,
          // The browser's age ticker reads `at`. Unread counts remain independent session-list facts.
          at,
          relative,
          // Classify agent runs from accepted metadata and parent ownership.
          agentRun,
        };
      },
    );
  }

  // The catalog refresh slot. A catalog refresh requested while the slot is held waits behind its holder, and a holder
  // past the deadline is abandoned for the waiting request. A holder whose catalog walk runs at the deadline is not
  // abandoned, and `walkCatalog` claims the slot again when the walk ends. A holder that another controller replaces keeps
  // running, and its diagnostic entry ends.
  private claimCatalogRefresh(controller: AbortController): void {
    const replaced = this.refreshController;
    if (replaced && replaced !== controller) this.refreshEntryEnds?.get(replaced)?.();
    this.refreshController = controller;
    this.refreshOverdue = false;
    if (this.refreshDeadline) {
      clearTimeout(this.refreshDeadline);
    }
    this.refreshDeadline = setTimeout(() => {
      this.refreshDeadline = null;
      if (this.refreshController !== controller) {
        return;
      }
      if (this.catalogWalkRunning?.signal === controller.signal) {
        this.catalogWalkRunning.overdue = true;
        return;
      }
      this.refreshOverdue = true;
      this.runPendingRefresh();
    }, CATALOG_REFRESH_DEADLINE_MS);
  }

  // True when the controller still held the slot, which an abandoned holder no longer does.
  private releaseCatalogRefresh(controller: AbortController): boolean {
    if (this.refreshController !== controller) return false;
    this.refreshController = null;
    if (this.refreshDeadline) {
      clearTimeout(this.refreshDeadline);
      this.refreshDeadline = null;
    }
    this.drainCompressedRows();
    return true;
  }

  // A continuation that waits, such as for a visible panel, ends the reply gap that the worker counts.
  private scheduleDiscoveryContinuation(): void {
    if (
      (this.dispatchDiscoveryPending || this.dispatchSpendPending) &&
      this.startupFailureGeneration !== this.refreshGeneration &&
      this.anyVisible()
    ) {
      setTimeout(() => void this.continueDiscovery(), 0);
    } else this.progressiveWorker.endDiscoveryReplyGap?.();
  }

  // Sends the next discovery request from the held catalog and the previous reply's cursor, without a catalog refresh. The
  // continuation holds the catalog refresh slot, so a refresh requested meanwhile waits behind it. A catalog refresh follows only
  // when the reply completed discovery or changed the listed sessions, and it keeps the `dispatch-discovery` reason.
  private async continueDiscovery(): Promise<void> {
    if (
      !(this.dispatchDiscoveryPending || this.dispatchSpendPending) ||
      this.startupFailureGeneration === this.refreshGeneration ||
      !this.anyVisible()
    ) {
      this.progressiveWorker.endDiscoveryReplyGap?.();
      return;
    }
    // The holder of the slot sends discovery itself or schedules the next continuation when it ends. A request queued
    // behind it would run as one more catalog refresh after every continuation.
    if (this.refreshController) return;
    if ((this.codexPriming && !this.codexColdPass?.listing) || !this.catalog || !this.repositoryScopeReady) {
      this.refreshFrom('dispatch-discovery', false, true);
      return;
    }
    const started = performance.now();
    // The continuation keeps the refresh generation, so a selection refresh in flight stays current. A catalog refresh that
    // replaces the continuation moves the generation. A reply then still saves its checkpoint, but it changes no catalog.
    const generation = this.refreshGeneration;
    const controller = new AbortController();
    this.claimCatalogRefresh(controller);
    this.discoveryContinuation = controller;
    let refresh = false;
    // The entry of the continuation ends first in the `finally`, or when the host abandons the continuation and aborts its
    // controller.
    const continuationEnded = this.performanceCounters.refreshBegan('discovery-continuation');
    controller.signal.addEventListener('abort', continuationEnded, { once: true });
    (this.refreshEntryEnds ??= new WeakMap()).set(controller, continuationEnded);
    try {
      if (!this.dispatchDiscoveryPending) {
        // Settled members publish meanwhile. A catalog refresh draws a moved dispatched figure. While replies ask for more,
        // it runs at most once every DISPATCH_FIGURES_REFRESH_MS. The reply that ends the tail runs it when any figure moved
        // after the last refresh.
        const moved = await this.refineDispatchedSpend(generation, controller.signal);
        if (controller.signal.aborted || generation !== this.refreshGeneration) return;
        this.dispatchFiguresHeld ||= moved;
        const due =
          this.dispatchFiguresRefreshedAt === undefined ||
          performance.now() - this.dispatchFiguresRefreshedAt >= DISPATCH_FIGURES_REFRESH_MS;
        // A reply that sends discovery back to a full pass leaves the held figures to the refresh after that pass.
        refresh = this.dispatchFiguresHeld && !this.dispatchDiscoveryPending && (!this.dispatchSpendPending || due);
        if (moved && !refresh) this.performanceCounters.recordWork('dispatchFiguresHeld');
        return;
      }
      const discovered = await this.prepareClaudeChildren(generation, controller.signal, undefined, true);
      // An incomplete reply lists the accepted sessions, and adds a session this panel started once its source qualifies.
      const accepted = new Set((this.authoritativeCatalog ?? []).map((session) => session.file));
      const listed = this.catalog?.sessions ?? [];
      refresh =
        discovered &&
        !controller.signal.aborted &&
        generation === this.refreshGeneration &&
        (this.discoveryComplete !== undefined ||
          listed.length !== accepted.size ||
          listed.some((session) => !accepted.has(session.file)));
    } catch (error) {
      // A cancelled continuation's controller is aborted. A continuation kept across a scope change runs under an older
      // generation, so failSessionLoading ignores its failure.
      if (!controller.signal.aborted) {
        this.failSessionLoading(generation, controller.signal);
      }
      console.warn('Arc: session reading failed.', error);
    } finally {
      continuationEnded();
      const owned = this.releaseCatalogRefresh(controller);
      if (this.discoveryContinuation === controller) this.discoveryContinuation = null;
      this.keptContinuations?.delete(controller);
      this.performanceCounters.recordRefresh('discovery-continuation', performance.now() - started);
      if (owned && refresh) {
        // The follow-up refresh runs before a waiting request. It accepts a complete reply before any further request, and it
        // sends the next request itself after a reply that added a started session.
        this.dispatchFiguresHeld = false;
        this.dispatchFiguresRefreshedAt = this.dispatchSpendPending ? performance.now() : undefined;
        this.refreshFrom('dispatch-discovery', false, true);
      } else if (owned) {
        this.runPendingRefresh();
        this.scheduleDiscoveryContinuation();
      }
    }
  }

  // Ends the cold pass of a warm start, which runs behind the list that the saved openings supplied.
  // A pass that an abandoned refresh canceled has already handed its reads to the next refresh.
  private async settleBackgroundColdPass(
    cold: NonNullable<typeof this.codexColdPass>,
    priming: Promise<ColdOpeningPass>,
    root: string,
    startedAt: number,
  ): Promise<void> {
    let pass: ColdOpeningPass | null = null;
    try {
      pass = await priming;
    } catch (error) {
      console.warn('Arc: session reading failed.', error);
    }
    if (pass?.read) this.derivedCacheCheckpointState.markChanged(true);
    if (this.codexColdPass !== cold) return;
    this.codexColdPass = null;
    this.codexPriming = null;
    const sameRoot = root === codexSessionsRoot();
    const listed = pass?.enumeration != null && sameRoot && this.anyVisible();
    this.pendingRefresh = settleWalkFold(this.pendingRefresh, priming, listed);
    if (pass?.enumeration && listed) {
      this.finishedColdPass = {
        enumeration: pass.enumeration,
        root,
        startedAt,
        reads: cold.reads,
        ...(cold.namedPaths ? { namedPaths: cold.namedPaths } : {}),
        walkGeneration: cold.walkGeneration,
      };
      this.listFinishedColdPass();
      return;
    }
    // A hidden panel runs the pass again when it next refreshes. A moved root or a failed pass walks.
    if (pass && sameRoot) this.codexColdReads = cold.reads;
    this.refreshFrom('cold-pass');
  }

  // The listing that follows the pass moves the refresh generation, and a paint of an older generation records nothing.
  // So the walk waits for the first list to paint, or for the limit that counts from the first render post.
  // A host that reports visible at the limit lists the walk. With no host visible the walk is dropped and the pass runs again.
  private listFinishedColdPass(): void {
    const finished = this.finishedColdPass;
    if (!finished || (!this.railPaintArrived && !this.coldPassPaintLimitReached)) return;
    if (this.coldPassPaintWait) clearTimeout(this.coldPassPaintWait);
    this.coldPassPaintWait = null;
    if (!this.anyVisible()) {
      this.finishedColdPass = null;
      this.codexColdReads = finished.reads;
      return;
    }
    finished.released = true;
    this.refreshFrom('cold-pass', false, true);
    this.maybeStartCompressedLoad();
  }

  private noteColdPassNamedPaths(pass: { namedPaths?: Set<string> }): void {
    const root = codexSessionsRoot();
    for (const file of this.targetedRefreshPaths ?? [])
      if (isInside(file, [root])) (pass.namedPaths ??= new Set()).add(file);
  }

  private armColdPassPaintLimit(): void {
    if (this.coldPassPaintWait || this.coldPassPaintLimitReached) return;
    this.coldPassPaintWait = setTimeout(() => {
      this.coldPassPaintWait = null;
      this.coldPassPaintLimitReached = true;
      this.listFinishedColdPass();
    }, COLD_PASS_PAINT_LIMIT_MS);
  }

  // Runs the merged request that waits behind the catalog refresh. A refresh still in flight here
  // is past its deadline, and it is abandoned first.
  private runPendingRefresh(): void {
    const pending = this.pendingRefresh;
    if (!pending) {
      return;
    }
    if (this.refreshController) {
      this.abandonCatalogRefresh();
      this.performanceCounters.recordRefreshStage('abandoned');
    }
    this.pendingRefresh = null;
    // Requests with one reason keep it when they merge, so a merged request of only one requester kind runs under that kind.
    this.performanceCounters?.recordWork(`pendingRun:${pending.reason}`);
    void this.refreshAs(
      pending.reason,
      pending.force,
      pending.reuseCatalog,
      pending.changedPaths,
      pending.metadataAfterRender,
      false,
      pending.walkReasons ?? null,
    );
  }

  // Cancel catalog refresh and pending triggers. Hiding a host stops polling without calling this cancellation path. A
  // repository scope change keeps a running discovery continuation. It still loses the refresh slot and generation, so its
  // reply changes no catalog. Every later cancellation except another scope change aborts it.
  private abandonCatalogRefresh(keepContinuation = false): void {
    this.refreshGeneration++;
    const holder = this.refreshController;
    if (keepContinuation && holder && holder === this.discoveryContinuation)
      (this.keptContinuations ??= new Set()).add(holder);
    else holder?.abort();
    if (!keepContinuation) {
      for (const kept of this.keptContinuations ?? []) kept.abort();
      this.keptContinuations?.clear();
    }
    this.refreshController = null;
    // A canceled cold pass stops walking and reading openings. The next refresh starts the pass again instead of waiting.
    const cold = this.codexColdPass;
    if (cold) {
      this.codexColdPass = null;
      this.codexPriming = null;
      this.codexColdReads = cold.reads;
      cold.controller.abort();
    }
    const finished = this.finishedColdPass;
    if (finished) {
      this.finishedColdPass = null;
      this.codexColdReads ??= finished.reads;
      if (this.coldPassPaintWait) clearTimeout(this.coldPassPaintWait);
      this.coldPassPaintWait = null;
      this.coldPassPaintLimitReached = false;
    }
    this.pendingRefresh = null;
    this.refreshOverdue = false;
    if (this.refreshDeadline) {
      clearTimeout(this.refreshDeadline);
      this.refreshDeadline = null;
    }
  }

  private checkpointDerivedCache(migrationRetry = false): void {
    if (this.disposed) return;
    if (!this.derivedCacheFile && !this.codexOpeningsFile) {
      return;
    }
    const delay = migrationRetry
      ? DERIVED_CACHE_CHECKPOINT_MS
      : this.derivedCacheCheckpointState.nextDelay(Date.now(), DERIVED_CACHE_CHECKPOINT_MS);
    if (delay === null) {
      return;
    }
    if (this.derivedCacheCheckpointTick) {
      if (delay !== 0) {
        return;
      }
      clearTimeout(this.derivedCacheCheckpointTick);
    }
    this.derivedCacheCheckpointTick = setTimeout(() => {
      this.derivedCacheCheckpointTick = null;
      if (this.writeDerivedCache()) {
        this.derivedCacheCheckpointState.markSaved(Date.now());
      } else if (this.derivedMigrationPending && this.derivedMigrationRetries < 2) {
        this.derivedMigrationRetries++;
        this.checkpointDerivedCache(true);
      }
    }, delay);
  }

  // Return false when the derived cache needs another save. The opening records save in the worker, and their writer
  // retries a busy lock and marks the checkpoint changed after a failed save.
  private writeDerivedCache(): boolean {
    if (this.disposed && !this.cacheShutdownFlushing) return true;
    this.codexOpenings?.write();
    if (this.derivedMigrationNeedsOpenings && this.codexOpenings?.seedPersisted !== true) return false;
    if (!this.derivedCacheFile) {
      return true;
    }
    try {
      const file = this.derivedCacheFile;
      const parentOpenings = new Map<string, SavedClaudeOpening>();
      for (const [source, held] of this.cwds ?? [])
        if (held.cwd)
          parentOpenings.set(source, {
            cwd: held.cwd,
            size: held.size,
            mtimeMs: held.mtimeMs,
            dev: held.dev,
            ino: held.ino,
          });
      const childOpenings: ReadonlyMap<string, SavedClaudeOpening> =
        this.savedChildOpenings ??
        new Map(
          (this.walkedChildSources ?? []).flatMap((row): [string, SavedClaudeOpening][] =>
            row.cwd
              ? [[row.file, { cwd: row.cwd, size: row.size, mtimeMs: row.mtimeMs, dev: row.dev, ino: row.ino }]]
              : [],
          ),
        );
      const settled = this.settledSpendSources;
      const write = () =>
        timedHostStep(this.performanceCounters, 'derivedCacheWrite', () => {
          saveDerivedCache(
            file,
            this.titles,
            this.claudeChildReferenceEntries,
            this.carriedNames,
            undefined,
            this.discoveryCheckpoint,
            this.commitRepositories.snapshot(),
            undefined,
            this.savedLinks,
            [...(this.savedPromptScans ?? []), ...(this.humanScans ?? [])],
            [...(this.adoptionsUnsettled ?? [])].map(([plain, held]): [string, string] => [plain, held.twin]),
            { parents: parentOpenings, children: childOpenings },
            (dropped) => {
              for (const agent of ['claude', 'codex'] as const)
                this.performanceCounters?.recordGauge?.(`relationshipSaveCapDropped:${agent}`, dropped[agent]);
            },
          );
          // The source set changes only at a settled reply, so a write for another reason leaves its file alone.
          if (settled && !settled.saved) {
            this.writeSettledSpendSources(this.spendSourcesFile(file), settled);
            settled.saved = true;
          }
        });
      const published = this.workspaceCache
        ? this.workspaceCache.write(write, this.cacheShutdownFlushing, file)
        : (write(), true);
      if (published && this.derivedMigrationPending) {
        this.derivedMigrationPending = false;
        this.startupCache.migration = 'saved';
      }
      return published;
    } catch {
      /* an optional cache must not affect the panel */
    }
    return false;
  }

  // Writes the record of a settled reply, unless the record that this activation last wrote holds the same sources, scope and
  // file stats. The comparison reads the stats by value and serializes nothing.
  private writeSettledSpendSources(file: string, settled: NonNullable<typeof this.settledSpendSources>): void {
    const compatibility = discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION);
    const files = savedSpendFilesOf(settled.sources, settled.rows.flat(), normalizeFsPath);
    const written = this.writtenSpendSources;
    if (
      written?.sources === settled.sources &&
      written.record.scope === settled.scope &&
      written.record.compatibility === compatibility &&
      sameSavedSpendFiles(written.record.files, files)
    )
      return;
    const record = savedSpendSourcesOf(settled.scope, compatibility, settled.sources, files);
    saveSavedSpendSources(file, record);
    this.writtenSpendSources = { sources: settled.sources, record };
  }

  private spendSourcesFile(derivedCacheFile: string): string {
    return path.join(path.dirname(derivedCacheFile), SAVED_SPEND_SOURCES_FILE);
  }

  // A bounded metadata answer wins. Complete lifetime facts fill a missing newest start.
  private glanceAt(all: readonly SessionFile[], _parsed: SessionFile[]): Map<string, TurnStarts> {
    const out = new Map<string, TurnStarts>();
    const lifetime = this.lifetimeRailFacts();
    for (const session of all) {
      // The starts that `shownTurnStarts` draws, read inline because this loop visits every listed session.
      const meta = this.metaFor(session);
      const starts = meta.starts ?? meta.heldStarts;
      const newest = lifetime[session.sessionId]?.newestTurnStartedAt;
      if (starts?.starts.length || starts?.whole) {
        out.set(session.sessionId, starts);
      } else if (newest !== null && newest !== undefined) {
        out.set(session.sessionId, { starts: [newest], whole: false });
      }
    }
    return out;
  }

  // Missing metadata stays unknown. Agent acknowledgments never establish complete turn-start coverage.
  // A session listing uses accepted starts because enrichment can update metadata before the retained windows.
  private unreadCounts(sessions?: readonly SessionFile[]): Map<string, NewCount> {
    const windows = sessions
      ? new Map(
          sessions.flatMap((session) => {
            const meta = this.titleEntryOf(session.file);
            const starts = meta && shownTurnStarts(meta);
            return starts && sameSessionRevision(meta, session) ? [[session.sessionId, starts] as const] : [];
          }),
        )
      : (this.selectionWindows ?? this.windows);
    const facts = new Map<string, AgentReadSource>();
    const currentFacts = this.readFacts(false);
    const records = (this.saved.agentRead ?? []).filter(
      (record) => !this.selectionWindows || windows.has(record.sessionId),
    );
    for (const record of records) {
      const current = currentFacts(record);
      if (current?.identitiesComplete) facts.set(record.sessionId, current);
    }
    const mapped = new Map(
      [...facts].map(([sessionId, source]) => [
        sessionId,
        source.turns.map((turn) => ({
          ...turn,
          key: turnKey({ sessionId, startedAt: turn.startedAt }),
          sessionId,
          kind: 'turn',
        })),
      ]),
    );
    return newCounts(
      [],
      windows,
      this.saved.read,
      new Map(
        this.selectionWindows
          ? [...windows.keys()]
              .filter((id) => Object.hasOwn(this.saved.readTo, id))
              .map((id) => [id, this.saved.readTo[id]] as const)
          : Object.entries(this.saved.readTo),
      ),
      this.saved.since,
      projectAgentRead(records, (record) => facts.get(record.sessionId) ?? null),
      mapped,
    );
  }

  // Rail read watermarks use the same selection-independent starts as unread counts.
  private newestTurns(): Map<string, number> {
    return newestTurnStarts([], this.selectionWindows ?? this.windows);
  }

  // Project running session IDs from catalog rows and native running keys.
  private runningSessions(): Set<string> {
    return runningSessions(this.selectionStatusRows ?? this.sessionRows, [...this.running]);
  }

  // Project running start times used to bound session status claims.
  private runningSince(): Map<string, number> {
    return runningSessionsSince(this.selectionStatusRows ?? this.sessionRows, this.runningSinceKeys);
  }

  private activeSessionIds(
    sessions: readonly SessionFile[],
    outcomes = this.sessionOutcomes,
    now = Date.now(),
  ): Set<string> {
    const running = [...this.running];
    const child = new Set(
      sessions
        .filter((session) => sessionRunning(running, session.agent, session.sessionId))
        .map((session) => session.sessionId),
    );
    const statuses = sessionStatusOf([], child, outcomes, now);
    return new Set(
      sessions.filter((session) => statuses.get(session.sessionId) === 'running').map((session) => session.sessionId),
    );
  }

  // Each session's rail status and live open child count, from one clock reading, so a card in
  // the `subagents` state always draws its count.
  private railStatuses(
    now: number,
    session?: string,
    children?: ReadonlyMap<string, readonly string[]>,
  ): {
    statuses: ReturnType<typeof sessionStatusOf>;
    openChildren: Map<string, number>;
  } {
    const current = this.selectionOutcomes ?? this.sessionOutcomes;
    const listed = this.selectionStatusRows ?? this.sessionRows;
    const outcomes = session === undefined ? current : new Map([[session, current.get(session) ?? null]]);
    const rows = session === undefined ? listed : listed.filter((row) => row.id === session);
    return timelineRailState(
      outcomes,
      children ?? this.liveOpenChildren(now, outcomes, rows),
      session === undefined ? this.runningSessions() : runningSessions(rows, [...this.running]),
      session === undefined
        ? this.waitingSessions()
        : new Set(this.asks.filter((entry) => entry.session === session).map((entry) => entry.session)),
      session === undefined ? this.runningSince() : runningSessionsSince(rows, this.runningSinceKeys),
      this.liveBackgroundCommands(now, outcomes, rows),
      now,
    );
  }

  // Derive background command counts from held outcomes, exit times, and the supplied clock.
  private liveBackgroundCommands(
    now: number,
    outcomes = this.selectionOutcomes ?? this.sessionOutcomes,
    rows: readonly { id: string; agentKey: string }[] = this.selectionStatusRows ?? this.sessionRows,
    noteCap?: (at: number) => void,
  ): Map<string, number> {
    return liveBackgroundCommands(outcomes, runningSessionsSince(rows, this.exitedSinceKeys), now, noteCap);
  }

  // Closed children read work timestamps once per changed file version. Open children use held write times. An open
  // child with no held write time is checked at its expected transcript path.
  private liveOpenChildren(
    now: number,
    outcomes = this.selectionOutcomes ?? this.sessionOutcomes,
    rows: readonly { id: string; agentKey: string }[] = this.selectionStatusRows ?? this.sessionRows,
    noteExpiry?: (at: number) => void,
  ): Map<string, string[]> {
    this.performanceCounters?.recordWork('liveOpenChildren');
    // A session ID that two Claude transcripts share names no single parent, so its children get no path check.
    let parents: Map<string, SessionFile | null> | null = null;
    const parentOf = (session: string): SessionFile | null | undefined => {
      if (!parents) {
        parents = new Map();
        for (const source of this.selectionOutcomes && this.selectionSources
          ? [...outcomes.keys()].flatMap((id) => this.selectionSources!.byId.get(id) ?? [])
          : (this.catalog?.sessions ?? [])) {
          if (source.agent === 'claude') parents.set(source.sessionId, parents.has(source.sessionId) ? null : source);
        }
      }
      return parents.get(session);
    };
    const sources = this.childSourcesFor(outcomes === this.sessionOutcomes ? null : outcomes);
    return liveTimelineChildren(
      outcomes,
      sources.children,
      sources.references,
      this.claudeChildStatWrites,
      runningSessionsSince(rows, this.exitedSinceKeys),
      now,
      (file) => (this.claudeChildWork ??= new ClaudeChildWorkCache()).read(file, this.claudeChildVersion(file)),
      (session, child) => {
        const parent = parentOf(session);
        return parent
          ? (writeTimeOfVersion(this.claudeChildVersion(claudeChildFile(parent, child))) ?? undefined)
          : undefined;
      },
      noteExpiry,
    );
  }

  // The child files and references of the sessions in `outcomes`, or every child with null.
  private childSourcesFor(outcomes: ReadonlyMap<string, unknown> | null): {
    children: readonly ClaudeChildSessionFile[];
    references: readonly ClaudeChildSessionReference[];
  } {
    if (!outcomes) return { children: this.claudeChildren ?? [], references: this.claudeChildReferences ?? [] };
    const byParent = this.childParents();
    const parents = [...outcomes.keys()].flatMap((id) => byParent.get(id) ?? []);
    return { children: parents.flatMap((row) => row.children), references: parents.flatMap((row) => row.references) };
  }

  // Child files and references by parent session. The index follows the identities of both collections.
  private childParents(): ReadonlyMap<
    string,
    { children: ClaudeChildSessionFile[]; references: ClaudeChildSessionReference[] }
  > {
    const children = this.claudeChildren ?? [];
    const references = this.claudeChildReferences ?? [];
    if (this.childSources?.children !== children || this.childSources.references !== references) {
      const byParent = new Map<
        string,
        { children: ClaudeChildSessionFile[]; references: ClaudeChildSessionReference[] }
      >();
      const parent = (id: string) => {
        let row = byParent.get(id);
        if (!row) byParent.set(id, (row = { children: [], references: [] }));
        return row;
      };
      for (const child of children) parent(child.parentSessionId).children.push(child);
      for (const reference of references) parent(reference.parentSessionId).references.push(reference);
      this.childSources = { children, references, byParent };
    }
    return this.childSources.byParent;
  }

  // Retain exit evidence until membership proves removal.
  private pruneExits(_listed: readonly SessionFile[]): void {
    for (const [key, witness] of this.sessionRunWitnesses ?? []) {
      const separator = key.indexOf(':');
      const session = key.slice(separator + 1);
      const agent = key.slice(0, separator) as SessionFile['agent'];
      const presence = this.membershipOf(session, agent, witness.source?.file);
      const current = (
        this.selectionSources?.catalog === this.authoritativeCatalog
          ? this.selectionSources.byId.get(session)
          : this.authoritativeCatalog
      )?.find(
        (source) => source.agent === agent && source.sessionId === session && source.file === witness.source?.file,
      );
      const replaced =
        presence === 'present' &&
        current &&
        witness.source &&
        (String(current.dev) !== String(witness.source.revision.dev) ||
          String(current.ino) !== String(witness.source.revision.ino));
      if (presence === 'absent' || replaced) {
        this.sessionRunWitnesses.delete(key);
        this.exitedSinceKeys.delete(key);
      }
    }
    for (const key of this.exitedSinceKeys.keys()) {
      const separator = key.indexOf(':');
      if (this.membershipOf(key.slice(separator + 1), key.slice(0, separator) as SessionFile['agent']) === 'absent')
        this.exitedSinceKeys.delete(key);
    }
  }

  private waitingSessions(): Set<string> {
    return new Set(this.asks.map((entry) => entry.session));
  }

  // Preserve session-list placement within running and inactive groups. Catalog consumers retain newest-activity order.
  private railRows(statuses: ReturnType<typeof sessionStatusOf>): typeof this.sessionRows {
    if (this.selectionRows) {
      const order = this.railOrder ?? [];
      const place = (id: string) => {
        const at = order.indexOf(id);
        return at < 0 ? Infinity : at;
      };
      return stableRailOrder(
        [...this.selectionRows].sort((a, b) => place(a.id) - place(b.id)),
        [],
        statuses,
      );
    }
    const ordered = stableRailOrder(this.sessionRows, this.railOrder, statuses);
    this.railOrder = ordered.map((row) => row.id);
    // The order puts the running group first, so the place of the first other session is the size of the group.
    const others = ordered.findIndex((row) => !inRailRunningGroup(statuses.get(row.id)));
    this.railOrderGroups = { order: this.railOrder, running: others < 0 ? ordered.length : others };
    return ordered;
  }

  // Compare both explicit read markers and session watermarks.
  private readPrint(): string {
    return JSON.stringify([this.saved.read, this.saved.readTo]);
  }

  // Retain the last complete lifetime figures until a replacement read completes.
  private lifetimeDisplayFiles(now = Date.now()): readonly SpendRecordView[] {
    const held = this.lifetimeDisplayPick;
    if (
      held?.files === this.projectSpendFiles &&
      held.visible === this.projectSpendVisibleFiles &&
      held.busy === this.projectSpendBusy() &&
      held.revision === this.projectSpendRevision &&
      held.facts === this.compressedFactsRevision &&
      held.metas === (this.codexMetas?.revision ?? 0) &&
      now >= held.pricedAt &&
      now < held.pricingUntil
    )
      return held.picked;
    const picked = this.compressedSpendPick(
      sessionLifetimeDisplayFiles(this.projectSpendBusy(), this.projectSpendFiles, this.projectSpendVisibleFiles),
      now,
    );
    this.lifetimeDisplayPick = {
      files: this.projectSpendFiles,
      visible: this.projectSpendVisibleFiles,
      busy: this.projectSpendBusy(),
      revision: this.projectSpendRevision,
      facts: this.compressedFactsRevision,
      metas: this.codexMetas?.revision ?? 0,
      pricedAt: now,
      pricingUntil: publicPricingValidUntil(now),
      picked,
    };
    return picked;
  }

  // The sources of the session figures. Before the first complete discovery reply, they are the admitted saved sources.
  // Project cost, its index order, cost-state indexing and dispatch ownership read `sessionSpendSources` alone.
  private rowSpendSources(): readonly SessionSpendSource[] {
    if (this.savedRowSources === undefined) this.savedRowSources = this.admitSavedSpendSources();
    return this.savedRowSources ?? this.sessionSpendSources;
  }

  // The saved sources of each session whose files kept their identity, once the walk of the current scope and the spend index
  // load have run. Undefined while either is missing, and null when the reply came first or the saved set is refused.
  private admitSavedSpendSources(): readonly SessionSpendSource[] | null | undefined {
    if (this.claudeChildrenDiscovered) return null;
    const scope = JSON.stringify(this.repositoryScopeRoots);
    const walk = this.walkedCatalog;
    if (!this.projectSpendHydrated || !walk || walk.scope !== scope) return undefined;
    const refusal = savedSpendSourcesRefusal(
      this.savedSpendSources,
      this.savedSpendSourcesRefused,
      scope,
      discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
    );
    if (refusal) {
      this.performanceCounters.recordWork(`savedSpendSources:refused:${refusal}`);
      return null;
    }
    const listed = new Map(
      [...(this.walkedChildSources ?? []), ...walk.parents].map((row) => [normalizeFsPath(row.file), row]),
    );
    const records = new Map(this.lifetimeDisplayFiles().map((record) => [normalizeWorkspace(record.file), record]));
    // Each child file that the census or the Codex walk lists, with the file of its parent. The census lists the children of
    // a Claude parent in `<session id>/subagents` beside its transcript, and nested children beside their own parent.
    const subagentParents = new Map(
      walk.parents
        .filter((row) => row.agent === 'claude' && row.childTranscript !== true)
        .map((row) => [normalizeFsPath(path.join(path.dirname(row.file), row.sessionId, 'subagents')), row.file]),
    );
    const codexChildren = this.enumeratedSpendSources?.children ?? [];
    // A saved primary source names the file of its thread when the walk lists no row of that thread. A listed row wins.
    const threads = new Map([
      ...this.savedSpendSources!.sources.filter((source) => source.primary === true).map((source): [string, string] => [
        source.sessionId,
        source.file,
      ]),
      ...walk.parents.filter((row) => row.agent === 'codex').map((row): [string, string] => [row.sessionId, row.file]),
      ...codexChildren.map((child): [string, string] => [child.threadId, child.file]),
    ]);
    const children: [string, string | undefined, string?][] = [
      ...(this.walkedChildSources ?? []).flatMap((row): [string, string, string][] => {
        const parent = subagentParents.get(normalizeFsPath(path.dirname(row.file)));
        return parent === undefined ? [] : [[row.file, parent, path.dirname(row.file)]];
      }),
      ...codexChildren.map((child): [string, string | undefined] => [
        child.file,
        child.parentThreadId === null ? undefined : threads.get(child.parentThreadId),
      ]),
    ];
    const admitted = admittedSpendSources(
      this.savedSpendSources!,
      normalizeFsPath,
      listed,
      (file) => records.get(normalizeWorkspace(file)) ?? records.get(normalizeSpendFile(file)),
      children,
    );
    if (admitted.changed) this.performanceCounters.recordWork('savedSpendSources:changed', admitted.changed);
    this.performanceCounters.recordWork('savedSpendSources:admitted');
    return admitted.sources;
  }

  // The lifetime figures that turn cards read. While the saved sources draw the rows, cards read none, as they read none
  // before the first complete discovery reply.
  private cardLifetimeFigures(): LifetimeFigures {
    const figures = this.lifetimeFiguresBySession();
    if (!this.savedRowSources) return figures;
    return { stats: {}, costs: {}, contextDetails: {}, cacheExpiryCounts: {}, cacheExpiryFacts: {}, dispatched: {} };
  }

  private lifetimeFiguresBySession(): LifetimeFigures {
    const labels: ModelLabels | undefined = this.modelLabels;
    const quotedAt = Date.now();
    // Cache lifetime figures by session sources, displayed records, pending-source state, and model display names.
    return this.lifetimeFigures.read(
      this.lifetimeDisplayFiles(quotedAt),
      this.rowSpendSources(),
      (sessionId, files, sources, pending, quotedAt): SessionPricedFigures | undefined => {
        // The contributions are priced here, once per change, so a card draw only looks them up.
        const contributions = sources.some((source) => source.dispatchedVia !== undefined)
          ? dispatchedSpendPartsBySession(files, sources, pending)[sessionId]
          : undefined;
        const dispatched = contributions
          ? Object.fromEntries(
              Object.entries(contributions).map(([via, contribution]): [string, HeldDispatchedCost] => [
                via,
                {
                  costs: priceDispatchedParts(
                    Object.values(contribution.parts).flatMap((parts) =>
                      parts.map((part): DispatchedCostUsage => {
                        const usage = sessionCostUsageOf(part);
                        return contribution.own?.parts.includes(part) ? { ...usage, own: true } : usage;
                      }),
                    ),
                    quotedAt,
                  ),
                  short: contribution.short,
                  ...(contribution.own
                    ? { own: { file: contribution.own.file, record: contribution.own.record } }
                    : {}),
                },
              ]),
            )
          : undefined;
        const coverage = new Map<string, SessionSpendCoverage>();
        const indexed = sessionSpendPartsBySession(files, sources, undefined, pending, coverage)[sessionId];
        const turns = sessionTurnStatsBySession(files, sources)[sessionId];
        const cache = sessionCacheFactsBySession(files, sources)[sessionId];
        if (!indexed && !turns && !cache) {
          return dispatched ? { dispatched } : undefined;
        }
        const parts = (indexed ?? []).map(sessionCostUsageOf);
        const covered = coverage.get(sessionId);
        const later: SessionStatChip[] = [
          ...sessionTurnStats(turns),
          ...sessionCacheExpiryStats(
            cache?.expiry ?? {
              counts: { '5m': 0, '30m': 0, '1h': 0 },
              longestGapMs: null,
              returns: [],
              excluded: 0,
              unavailable: 0,
              truncated: false,
            },
          ),
        ];
        const contextDetail = sessionCompactionContextDetail(cache?.compactions ?? []);
        // The cost projection is the step that reads the model display names.
        const lifetime = (labels: ModelLabels | undefined): SessionLifetimeFigures => {
          const cost = sessionCostProjection(parts, covered, {
            compactionCount: turns?.compactionCount ?? null,
            expiry: cache?.expiry ?? null,
            labels,
            quotedAt,
          });
          return {
            stats: [...cost.stats, ...later],
            cost: cost.total,
            contextDetail,
            // Cache-expiry counts remain unknown without available complete primary-source cache facts.
            cacheExpiryCount: cache ? cacheExpiryReturnCount(cache.expiry) : null,
            cacheExpiryFacts: cache?.expiry ?? null,
          };
        };
        return { lifetime, ...(dispatched ? { dispatched } : {}) };
      },
      (held) => {
        const stats: Record<string, SessionStatChip[]> = {};
        const costs: Record<string, SessionCostTotal> = {};
        const contextDetails: Record<string, SessionContextDetail> = {};
        const cacheExpiryCounts: Record<string, CacheExpiryCountFact | null> = {};
        const cacheExpiryFacts: Record<string, CacheExpiryFacts> = {};
        const dispatched: Record<string, Record<string, HeldDispatchedCost>> = {};
        for (const [sessionId, { lifetime: figure, dispatched: contributions }] of held) {
          if (contributions) {
            dispatched[sessionId] = contributions;
          }
          if (!figure) {
            continue;
          }
          stats[sessionId] = figure.stats;
          costs[sessionId] = figure.cost;
          cacheExpiryCounts[sessionId] = figure.cacheExpiryCount;
          if (figure.cacheExpiryFacts) {
            cacheExpiryFacts[sessionId] = figure.cacheExpiryFacts;
          }
          if (figure.contextDetail) {
            contextDetails[sessionId] = figure.contextDetail;
          }
        }
        return { stats, costs, contextDetails, cacheExpiryCounts, cacheExpiryFacts, dispatched };
      },
      (file, record) => this.projectSpendHolds(file, record),
      // New display names draw the held figures again. They read no file, run no spend-part function, and price no dispatched cost.
      {
        input: labels,
        project: ({ lifetime, dispatched }) => ({
          ...(lifetime ? { lifetime: lifetime(labels) } : {}),
          ...(dispatched ? { dispatched } : {}),
        }),
      },
      quotedAt,
    );
  }

  // Project dispatched costs from cached lifetime contributions. Pending source reads withhold the settled-turn timestamp.
  private dispatchedTurnCosts(): Record<string, Record<string, DispatchedSessionCost>> {
    const out: Record<string, Record<string, DispatchedSessionCost>> = {};
    for (const [sessionId, contributions] of Object.entries(this.cardLifetimeFigures().dispatched)) {
      out[sessionId] = Object.fromEntries(
        Object.entries(contributions).map(([via, { costs, short, own }]) => {
          const spend = this.dispatchFacts?.get(via)?.spend;
          return [
            via,
            {
              ownModel: spend?.ownModel ?? null,
              ownModelTiers: spend?.ownModelTiers,
              costs,
              short,
              ownSettledAt:
                own?.record && !this.projectSpendHolds(own.file, own.record)
                  ? (own.record.newestTurnStartedAt ?? null)
                  : null,
            },
          ];
        }),
      );
    }
    return out;
  }

  // Redraws turn cards whose dispatched cost or cache-expiry warning moved since they were drawn. The caller names the
  // publication in the counters, so a capture says which caller publishes and how often a publication moved nothing.
  private postDispatchedCostsIfMoved(caller: DispatchedCostsCaller): void {
    this.performanceCounters?.recordWork('dispatchedCostsPost');
    this.performanceCounters?.recordWork(`dispatchedCostsPost:${caller}`);
    if (!this.cards?.length) return;
    const drawnKeys = new Set(this.cards.map((card) => card.key));
    const dispatchedPrints = (this.dispatchedCardPrints ??= new Map());
    const expiryPrints = (this.cacheExpiryCardPrints ??= new Map());
    for (const prints of [dispatchedPrints, expiryPrints]) {
      for (const key of prints.keys()) {
        if (!drawnKeys.has(key)) prints.delete(key);
      }
    }
    // A card whose warning alone moved can still count a dispatched session, so it reads the
    // costs when it redraws.
    let held: ReturnType<typeof this.dispatchedTurnCosts> | undefined;
    const costs = () => (held ??= this.dispatchedTurnCosts());
    const expiryFacts = this.cardLifetimeFigures().cacheExpiryFacts;
    const now = Date.now();
    const childCosts = this.childExpiryCosts(
      [...this.turnsByKey.values(), ...this.newestBySession.values()],
      expiryFacts,
      now,
    );
    const current = new Map<string, string>();
    const currentExpiry = new Map<string, string>();
    const turns = new Map<string, Turn>();
    for (const card of this.cards) {
      if (card.kind !== 'turn') continue;
      const newest = this.newestBySession.get(card.sessionId);
      const recorded = newest && turnKey(newest) === card.key ? newest : this.turnsByKey.get(card.key);
      if (!recorded) continue;
      const turn = newest === recorded ? this.withActivity(recorded) : recorded;
      currentExpiry.set(
        card.key,
        cacheExpiryWarningPrint(turnCacheExpiryWarning(turn, expiryFacts[turn.sessionId], childCosts.get(card.key))),
      );
      turns.set(card.key, recorded);
      if (!dispatchedPrints.has(card.key)) continue;
      const counted = this.dispatchedCostsForTurn(turn, costs);
      current.set(card.key, dispatchedCostPrint(counted, this.projectSpendHydrated, this.dispatchedDiscoveryWaiting()));
    }
    const moved = new Set([
      ...movedDispatchedCards(dispatchedPrints, current),
      ...movedDispatchedCards(expiryPrints, currentExpiry),
    ]);
    if (!moved.size) return;
    this.performanceCounters?.recordWork('dispatchedCostsPostMoved');
    this.postRedrawnCards(new Map([...turns].filter(([key]) => moved.has(key))), costs, expiryFacts, childCosts, now);
  }

  // Draw again each drawn card whose key `turns` holds, from its recorded turn, and post the new cards.
  private postRedrawnCards(
    turns: ReadonlyMap<string, Turn>,
    costs: () => ReturnType<typeof this.dispatchedTurnCosts>,
    expiryFacts: LifetimeFigures['cacheExpiryFacts'],
    childCosts: ReadonlyMap<string, ChildExpiryCost>,
    now: number,
  ): void {
    const folders = this.folders();
    const running = this.runningSessions();
    const children = this.liveOpenChildren(now);
    const statuses = this.railStatuses(now).statuses;
    const changed: RenderCard[] = [];
    for (let index = 0; index < this.cards.length; index++) {
      const previous = this.cards[index];
      const turn = turns.get(previous.key);
      if (!turn) continue;
      const latest = this.newestBySession.get(turn.sessionId) === turn;
      const title =
        (turn.agent === 'claude' ? this.sessionNames.get(turn.sessionId)?.label : null) ||
        previous.sessionTitle ||
        'Session';
      const card = this.renderTurnCard(
        turn,
        latest,
        title,
        now,
        folders,
        running,
        children,
        statuses,
        costs,
        () => expiryFacts,
        childCosts,
      );
      this.cards[index] = card;
      changed.push(card);
    }
    const light = isLightColourTheme();
    for (const host of this.hosts) {
      void this.sendToHost(host, { type: 'activity', cards: this.themedFor(changed, host.webview, light) });
    }
  }

  // The cache-expiry warning a turn card shows, recorded so a later ledger change redraws the card.
  private cardCacheExpiryWarning(
    recordedTurn: Turn,
    turn: Turn,
    facts: () => Readonly<Record<string, Readonly<CacheExpiryFacts>>>,
    children?: ReadonlyMap<string, ChildExpiryCost>,
    now = Date.now(),
  ): CacheExpiryWarning | null {
    const allFacts = facts();
    const childCosts =
      children ??
      this.childExpiryCosts(
        [...(this.turnsByKey?.values() ?? []), ...(this.newestBySession?.values() ?? []), recordedTurn],
        allFacts,
        now,
      );
    const expiry = turnCacheExpiryWarning(turn, allFacts[turn.sessionId], childCosts.get(turnKey(recordedTurn)));
    (this.cacheExpiryCardPrints ??= new Map()).set(turnKey(recordedTurn), cacheExpiryWarningPrint(expiry));
    return expiry;
  }

  private childExpiryCosts(
    turns: readonly Turn[],
    facts: LifetimeFigures['cacheExpiryFacts'],
    now: number,
    liveChildren?: ReadonlyMap<string, readonly string[]>,
  ): Map<string, ChildExpiryCost> {
    this.performanceCounters?.recordWork('childExpiryCosts');
    if (!Object.values(facts).some((fact) => fact.childSources?.length)) return new Map();
    const unique = new Map(turns.map((turn) => [turnKey(turn), turn]));
    const ongoing = new Set(this.runningSessions());
    for (const [sessionId, children] of liveChildren ?? this.liveOpenChildren(now))
      if (children.length) ongoing.add(sessionId);
    return (this.childCacheExpiryAttribution ??= new ChildCacheExpiryAttribution()).read(
      [...unique.values()],
      facts,
      now,
      this.sessionOutcomes,
      ongoing,
    );
  }

  // Dispatched spend that is still being read keeps a missing contribution marked as a lower bound.
  private dispatchedDiscoveryWaiting(): boolean {
    return this.dispatchDiscoveryPending || this.dispatchSpendPending || this.authoritativeCatalog === null;
  }

  private dispatchedCostsForTurn(
    turn: Turn,
    costs: () => Readonly<Record<string, Readonly<Record<string, DispatchedSessionCost>>>>,
  ) {
    return countedDispatchedCosts(
      turn,
      this.claudeChildReferences ?? [],
      new Set([
        ...(turn.dispatchToolUseIds ?? []),
        ...turn.steps.map((step) => step.sourceId).filter((id): id is string => !!id),
      ]),
      () => costs()[turn.sessionId],
      !this.projectSpendHydrated || this.dispatchedDiscoveryWaiting(),
      this.codexSubagents ?? [],
    );
  }

  // Incomplete replacements keep dispatched completion pending, including after a failed read drains the queue.
  // Complete records also follow queued, unfinished-line, open-turn, and history-limit rules.
  private projectSpendHolds(
    file: string,
    record: SpendRecordView | undefined,
    cutoff = this.projectSpendHistoryCutoff(),
  ): boolean {
    const at = this.spendRecordsByFile?.get(file);
    const current = at === undefined ? record : this.projectSpendFiles[at];
    return (
      (current?.complete === false && current.missingAt === undefined) ||
      spendSourceHeld(record, this.projectSpendQueued.has(file), cutoff)
    );
  }

  // Refresh session-list figures when dispatched-source pending state changes, including changes since the last list payload.
  private postRailIfSpendPendingMoved(
    caller: 'spendOffer' | 'integrityCheck' | 'indexIdle',
    costInputsMoved = true,
  ): void {
    // One setting read serves every source the check asks about.
    const cutoff = this.projectSpendHistoryCutoff();
    const holds: SpendSourcePending = (file, record) => this.projectSpendHolds(file, record, cutoff);
    const pendingMoved =
      this.lifetimeFigures.pendingMoved(holds) ||
      (this.railPendingAnswers !== null && this.lifetimeFigures.pendingMoved(holds, this.railPendingAnswers));
    if (pendingMoved) this.postRail(true, 'postRailIfSpendPendingMoved');
    if (costInputsMoved || pendingMoved) this.postDispatchedCostsIfMoved(caller);
  }

  // Supply statuses and child counts from one clock reading so their displayed states agree.
  private railInputFor(
    counts: ReadonlyMap<string, NewCount>,
    statuses: ReturnType<typeof sessionStatusOf>,
    openChildren: ReadonlyMap<string, number>,
    now: number,
    showing = this.showing,
  ): RailPayloadInput {
    const lifetime = this.lifetimeFiguresBySession();
    const rows = this.selectionRows;
    const only = <T>(record: Readonly<Record<string, T>> = {}): Readonly<Record<string, T>> =>
      rows
        ? Object.fromEntries(rows.filter((row) => Object.hasOwn(record, row.id)).map((row) => [row.id, record[row.id]]))
        : record;
    return {
      sessions: this.railRows(statuses),
      counts,
      newest: this.newestTurns(),
      statuses,
      runningSince: sessionRunningSince(
        [],
        this.runningSessions(),
        this.selectionOutcomes ?? this.sessionOutcomes,
        now,
        this.waitingSessions(),
        this.runningSince(),
      ),
      openChildren,
      backgroundCommands: this.liveBackgroundCommands(now),
      hidden: this.hidden,
      showing,
      pinnedTop: this.pinnedTop,
      unsent: unsentBySession(only(this.drafts), this.saved.comments),
      parsedStats: {},
      metadataStats: only(this.metadataStatsBySession),
      lifetimeStats: only(lifetime.stats),
      lifetimeContextDetails: only(lifetime.contextDetails),
      lifetimeCosts: only(lifetime.costs),
      lifetimeCacheExpiry: only(lifetime.cacheExpiryCounts),
      labels: only(this.saved.labels),
      caches: railCachesOf(
        only(this.parsedRailCaches),
        only(this.metadataRailCaches),
        only(this.metadataRailRevisions),
      ),
      views: this.saved.views,
      railFilters: this.saved.railFilters,
      now,
    };
  }

  // Update session-list content from retained facts without parsing transcripts. Unchanged revisions and payload inputs skip the update.
  // `caller` names the requester in the counters of a post.
  private postRail(
    inputsChanged: boolean,
    caller = 'unnamed',
    knownCounts?: ReadonlyMap<string, NewCount>,
    refreshCatalogFacts = true,
  ): void {
    // Stop before deriving order when no host remains. The next host initializes order from its own catalog.
    if (!this.hosts.length) {
      return;
    }
    if (inputsChanged) {
      this.railRevision++;
    }
    this.publishSessionQueryContext();
    const day = railWordingDay(Date.now());
    if (this.lastRailRevision === this.railRevision && this.lastRailDay === day) {
      this.performanceCounters?.recordWork('railSkippedRevision');
      return;
    }
    if (this.catalog && refreshCatalogFacts) {
      this.windows = this.glanceAt(this.catalog.sessions, []);
      this.sessionOutcomes = this.outcomesFor(this.catalog.sessions);
    }
    const counts = knownCounts ?? this.unreadCounts();
    const countsJson = JSON.stringify([...counts]);
    const railNow = Date.now();
    const { statuses, openChildren } = this.railStatuses(railNow);
    const input = this.railInputFor(counts, statuses, openChildren, railNow);
    const key = railInputKey(input, day);
    const pendingAnswers = this.lifetimeFigures.answers();
    const railAdoptions = sessionAdoptions(this.sessionAliases);
    const adoptionsJson = JSON.stringify(railAdoptions);
    if (sameRailInputs(this.lastRailKey, key) && adoptionsJson === this.lastRailAdoptionsJson) {
      this.railPendingAnswers = pendingAnswers;
      this.lastRailRevision = this.railRevision;
      this.lastRailDay = day;
      this.lastRailCountsJson = countsJson;
      this.performanceCounters?.recordWork('railSkippedInputs');
      return;
    }
    this.performanceCounters?.recordWork('railPayloadBuilt');
    this.performanceCounters?.recordWork(`railPost:${caller}`);
    const changes = this.lastRailKey ? railInputChanges(this.lastRailKey, key) : ['first'];
    if (this.lastRailKey && adoptionsJson !== this.lastRailAdoptionsJson) changes.push('sessionAdoptions');
    for (const change of changes) this.performanceCounters?.recordWork(`railPostInput:${caller}:${change}`);
    const heldPayloads = this.heldRailPayloads;
    this.heldRailPayloads = new Map();
    const buildRail = (hostInput: RailPayloadInput) => {
      const held = heldPayloads?.get(hostInput.showing) ?? new RailPayloadRows(heldPayloads?.values().next().value);
      this.heldRailPayloads!.set(hostInput.showing, held);
      return held.read(hostInput, railPayload, day);
    };
    const sharedRail = buildRail(input);
    let largestRailBytes: number | null = null;
    for (const host of this.hosts) {
      const message = railMessage(
        (this.hostSessions?.get(host) ?? this.showing) === this.showing
          ? sharedRail
          : buildRail(
              this.railInputFor(counts, statuses, openChildren, railNow, this.hostSessions?.get(host) ?? this.showing),
            ),
        {
          sessionAdoptions: railAdoptions,
          hidden: [...this.hidden],
          pinnedTop: [...this.pinnedTop],
        },
      );
      void this.postRows(
        host,
        message,
        (serializedBytes) => {
          if (serializedBytes !== null) {
            largestRailBytes = Math.max(largestRailBytes ?? 0, serializedBytes);
          }
        },
        undefined,
        false,
        day,
      );
      // The panel's row sender encoded this post without an await, so its record describes this post.
      const changed = this.rowSender(host).lastRailChanges;
      if (changed) {
        this.performanceCounters?.recordWork(`railPostRows:${caller}`, changed.rows);
        for (const [field, rows] of Object.entries(changed.fields))
          this.performanceCounters?.recordWork(`railPostField:${caller}:${field}`, rows);
      }
    }
    this.lastRailKey = key;
    this.railPendingAnswers = pendingAnswers;
    this.lastRailMessageType = largestRailBytes === null ? null : 'rail';
    this.lastRailMessageSerializedBytes = largestRailBytes;
    this.lastRailAdoptionsJson = adoptionsJson;
    this.lastRailRevision = this.railRevision;
    this.lastRailDay = day;
    this.lastRailCountsJson = countsJson;
  }

  private folders(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  }

  private rowSender(host: PanelHost): PanelRowSender {
    this.rowSenders ??= new WeakMap();
    let sender = this.rowSenders.get(host);
    if (!sender) {
      sender = new RowDeltaSender(true);
      this.rowSenders.set(host, sender);
    }
    return sender;
  }

  // Post a render or session list message with only the session rows the panel does not already hold.
  // A selection message posts unchanged, because the panel applies it to its drawn rows and not to its held rows.
  // A message the panel did not accept leaves its rows unknown, so the next message is a snapshot.
  private postRows(
    host: PanelHost,
    message: Record<string, unknown>,
    measured?: (serializedBytes: number | null) => void,
    selectedWindow?: SessionRead,
    selectionReady = false,
    wordingDay = railWordingDay(Date.now()),
  ): Thenable<boolean> {
    if (message.type !== 'render' && message.type !== 'rail' && message.type !== 'selection') {
      return this.sendToHost(host, message, measured);
    }
    const sender = this.rowSender(host);
    // Accepted card facts share the panel's transport owner. Failed posts retain the last accepted facts.
    const cards = Array.isArray(message.cards)
      ? new Map(message.cards.filter((card) => 'commits' in card).map((card) => [card.key, card.commits]))
      : undefined;
    const cardPost = cards ? (sender.cardPost = (sender.cardPost ?? 0) + 1) : 0;
    // An unready panel drops the post, so it prints no rows. The panel may hold other rows when it becomes ready.
    if (!this.readyHosts.has(host)) {
      sender.reset('unready');
      return this.sendToHost(host, message, measured);
    }
    // A change in one of these inputs touches most rows, so it sends a snapshot. Prints cover every other input.
    // Fields outside `sessions`, `rail` and `stats`, such as `hidden`, `pinnedTop` and `labels`, travel complete in every message.
    const globals: Record<string, unknown> = {
      day: wordingDay,
      scope: this.repositoryScopeRoots ?? null,
      folders: this.catalog?.folders ?? null,
    };
    const kind = message.type;
    const outgoing =
      kind === 'selection' ? message : sender.encode(message as Record<string, unknown> & RowLists, globals);
    // The sender described what it encoded. Record it beside the bytes the post measured.
    const encoding = kind === 'selection' ? null : sender.lastEncoding;
    const selectionTiming = selectionReady
      ? this.performanceCounters?.selectionRender?.(host, message.showing as string | null)
      : undefined;
    if (selectionTiming) outgoing.selectionTiming = selectionTiming;
    let posted: Thenable<boolean>;
    try {
      posted = this.sendToHost(host, outgoing, (serializedBytes) => {
        if (encoding) this.performanceCounters?.recordRowPost(kind, encoding, serializedBytes);
        measured?.(serializedBytes);
      });
    } catch (error) {
      if (selectionTiming) this.performanceCounters?.abandonSelection?.(host, 'post-failed', selectionTiming.id);
      throw error;
    }
    void Promise.resolve(posted).then(
      (accepted) => {
        if (!accepted) {
          sender.reset('unaccepted');
          if (selectionTiming) this.performanceCounters?.abandonSelection?.(host, 'post-rejected', selectionTiming.id);
        }
        if (accepted && cards && cardPost > (sender.acceptedCardPost ?? 0)) {
          sender.acceptedCards = cards;
          sender.acceptedWindow = selectedWindow;
          sender.acceptedCardPost = cardPost;
        }
      },
      () => {
        sender.reset('failed');
        if (selectionTiming) this.performanceCounters?.abandonSelection?.(host, 'post-failed', selectionTiming.id);
      },
    );
    return posted;
  }

  private ensureProjectSpendWorkspace(): void {
    const workspace = projectSpendWorkspace(this.folders(), MULTI_ROOT_SPEND_WORKSPACE_PREFIX);
    if (this.projectSpendWorkspace === workspace) {
      return;
    }
    // Flush the previous workspace before replacing its lists. Do not retry its failed save with the new workspace's state.
    // The flush holds newer lists than a running save of that workspace that has not started its rename, so that save
    // stops and its lists stay owed to the flush.
    if (this.spendLedgerSaves?.abortEpoch(this.projectSpendEpoch)) this.projectSpendSaveOwed = true;
    this.flushProjectSpendSave();
    this.projectSpendSaveOwed = false;
    this.projectSpendSaveOwedSince = null;
    this.cancelProjectSpendSaveRetry();
    this.cancelProjectSpendOffers();
    this.cancelProjectSpendHydration();
    if (this.projectSpendTick) {
      clearTimeout(this.projectSpendTick);
      this.projectSpendTick = null;
    }
    if (this.projectSpendMidnight) {
      clearTimeout(this.projectSpendMidnight);
      this.projectSpendMidnight = null;
    }
    this.cancelProjectSpendRebuild();
    this.spendIntegrity?.pause();
    this.spendIntegrity = undefined;
    this.spendSourcesByFile = new Map();
    this.spendFilesBySession = new Map();
    this.spendNativeChildren = new Set();
    this.spendRecordsByFile = new Map();
    this.spendChecks = new SpendCoverage();
    this.spendCoverageAt = null;
    this.projectSpendEpoch++;
    this.projectSpendWorkspace = workspace;
    this.projectSpendSnapshot = workspace ? this.unknownProjectSpendSnapshot() : null;
    this.projectSpendSnapshotDate = projectSpendWindows(Date.now())[0].start;
    this.projectSpendTomorrow = null;
    this.projectSpendHydrated = !workspace || !this.projectSpendStorageDir;
    this.projectSpendHydrationReady = false;
    this.projectSpendRevision++;
    this.projectSpendQueue = [];
    this.projectSpendQueued.clear();
    this.projectSpendCostQueue = null;
    this.projectSpendIndexing = false;
    this.projectSpendFiles = [];
    this.projectSpendVisibleFiles = [];
    this.invalidateProjectSpendSnapshot();
    if (this.projectSpendHydrated) {
      this.scheduleProjectSpendMidnight();
    }
  }

  private cancelProjectSpendHydration(): void {
    if (!this.projectSpendHydrationTick) {
      return;
    }
    clearTimeout(this.projectSpendHydrationTick);
    this.projectSpendHydrationTick = null;
  }

  private scheduleProjectSpendHydration(generation: number): void {
    const workspace = this.projectSpendWorkspace;
    if (!this.projectSpendHydrationReady || this.projectSpendHydrated || !workspace || !this.projectSpendStorageDir) {
      return;
    }
    this.cancelProjectSpendHydration();
    const epoch = this.projectSpendEpoch;
    const revision = this.projectSpendRevision;
    const tick = setTimeout(() => {
      if (epoch !== this.projectSpendEpoch) return;
      // A load waits for every queued ledger save, so it reads the flush of a workspace the window left and returned to,
      // and the ledgers of two workspaces are never in the heap at once.
      const saves = this.spendLedgerSaves;
      if (saves?.busy) {
        if (this.projectSpendHydrationTick === tick) this.projectSpendHydrationTick = null;
        // One wait for each workspace epoch, however often a refresh asks.
        if (this.projectSpendHydrationWait === epoch) return;
        this.projectSpendHydrationWait = epoch;
        void saves.idle().then(() => {
          if (this.projectSpendHydrationWait === epoch) this.projectSpendHydrationWait = null;
          if (epoch === this.projectSpendEpoch) this.scheduleProjectSpendHydration(this.refreshGeneration);
        });
        return;
      }
      if (revision !== this.projectSpendRevision) {
        this.scheduleProjectSpendHydration(this.refreshGeneration);
        return;
      }
      this.hydrateProjectSpend(workspace, generation, tick);
    }, 0);
    this.projectSpendHydrationTick = tick;
  }

  private hydrateProjectSpend(workspace: string, generation: number, tick: ReturnType<typeof setTimeout>): void {
    timedHostStep(this.performanceCounters, 'spendHydrate', () => {
      if (this.projectSpendHydrationTick === tick) {
        this.projectSpendHydrationTick = null;
      }
      if (
        this.disposed ||
        generation !== this.refreshGeneration ||
        workspace !== this.projectSpendWorkspace ||
        this.projectSpendHydrated ||
        !this.projectSpendStorageDir
      ) {
        return;
      }
      const epoch = this.projectSpendEpoch;
      const revision = this.projectSpendRevision;
      const storageDir = this.projectSpendStorageDir;
      const ledger = timedHostStep(this.performanceCounters, 'spendLedgerLoad', () =>
        loadSpendLedger(storageDir, workspace),
      );
      if (epoch !== this.projectSpendEpoch || revision !== this.projectSpendRevision) {
        this.scheduleProjectSpendHydration(this.refreshGeneration);
        return;
      }
      const resumable = pruneSpendFilesWithResult(ledger.files);
      const visible = pruneSpendFilesWithResult(ledger.completeFiles);
      this.projectSpendFiles = resumable.files;
      this.projectSpendVisibleFiles = visible.files;
      this.spendRecordsByFile = new Map(this.projectSpendFiles.map((record, index) => [record.file, index]));
      this.projectSpendHydrated = true;
      this.resumeCompressedAdoptions();
      if (this.watching) this.spendIntegrity?.start();
      this.projectSpendRevision++;
      this.invalidateProjectSpendSnapshot();
      if (resumable.pruned || visible.pruned) {
        this.scheduleProjectSpendSave();
      } else if (this.projectSpendSaveOwed && !this.projectSpendSaveScheduler.pending) {
        // A save timer that fired before hydration left the save owed with no timer, so hydration offers it again.
        this.projectSpendSaveScheduler.offer();
      }
      this.scheduleProjectSpendMidnight();
      const catalog = this.authoritativeCatalog ?? [];
      this.scheduleProjectSpendIndex(trustedListedRevisions(catalog, this.catalogWalked, this.showing), null);
      this.postProjectSpend();
      // Hydration adds lifetime figures without replacing catalog-derived order or status.
      this.postRail(true, 'hydrateProjectSpend', undefined, false);
      this.postDispatchedCostsIfMoved('hydrate');
    });
  }

  private displayedProjectSpendFiles(): readonly SpendRecordView[] {
    return this.compressedSpendPick(
      projectSpendDisplayFiles(this.projectSpendBusy(), this.projectSpendFiles, this.projectSpendVisibleFiles),
    );
  }

  private unknownProjectSpendSnapshot(): ProjectSpendView {
    return {
      name: 'Project cost',
      windows: projectSpendWindows(Date.now()).map((window) => ({
        id: window.id,
        label: window.label,
        dollars: null,
        display: 'Unknown',
        status: 'unknown',
        partial: false,
        pricedRequests: 0,
        unpricedRequests: 0,
      })),
      categories: [],
      earliestRecord: null,
      lastIndexedAt: null,
      rateSources: [],
      indexing: false,
    };
  }

  private projectSpendPayload(): unknown {
    const view = this.projectSpendSnapshot;
    if (!view) return null;
    const busy = this.projectSpendBusy() || this.projectSpendBuild !== null || this.projectSpendRebuild !== null;
    return {
      ...view,
      lastIndexedAt: this.spendChecks ? this.spendCoverageAt : view.lastIndexedAt,
      indexing: busy,
      calculating: busy && view.lastIndexedAt === null,
      indexingStatus: busy ? 'Updating…' : null,
    };
  }

  private cancelProjectSpendRebuild(): void {
    if (this.projectSpendRebuild) clearTimeout(this.projectSpendRebuild);
    this.projectSpendRebuild = null;
    this.projectSpendBuild = null;
  }

  // Each slice checks its four-millisecond deadline between steps and advances at most 128 steps.
  private invalidateProjectSpendSnapshot(): void {
    if (this.disposed || !this.projectSpendWorkspace || !this.projectSpendHydrated) return;
    if (this.projectSpendRebuild) return;
    const epoch = this.projectSpendEpoch;
    const start = (): void => {
      if (this.disposed || epoch !== this.projectSpendEpoch) return;
      this.projectSpendRebuild = null;
      const revision = this.projectSpendRevision;
      const now = Date.now();
      const historyDays = readSetting('projectCost.historyDays');
      const price = publicProjectSpendPrice;
      const pricingUntil = publicPricingValidUntil(now);
      const date = projectSpendWindows(now)[0].start;
      const truncation = (at: number): string => {
        const cutoff = projectSpendHistoryCutoff(historyDays, at);
        return projectSpendWindows(at)
          .map((window) => cutoff !== null && new Date(`${window.start}T00:00:00`).getTime() < cutoff)
          .join(',');
      };
      const periodKey = truncation(now);
      const tomorrow = new Date(now);
      tomorrow.setHours(0, 0, 0, 0);
      tomorrow.setDate(tomorrow.getDate() + 1);
      // Complete display arrays remain stable while resumable indexing replaces its records.
      const files = this.projectSpendVisibleFiles;
      // A thread with a compressed entry shows its largest complete total. The pick never enters the ledger.
      const build = prepareProjectSpendViewSteps(this.compressedSpendPick(files, now), price, {
        now,
        quotedAt: now,
        historyCutoff: projectSpendHistoryCutoff(historyDays, now),
      });
      this.projectSpendBuild = build;
      let current: ProjectSpendView | null = null;
      let projection: Generator<void, ProjectSpendView> = build;
      const slice = (): void => {
        if (this.disposed || epoch !== this.projectSpendEpoch || this.projectSpendBuild !== build) return;
        this.projectSpendRebuild = null;
        if (
          files !== this.projectSpendVisibleFiles ||
          historyDays !== readSetting('projectCost.historyDays') ||
          price !== publicProjectSpendPrice ||
          pricingUntil !== publicPricingValidUntil() ||
          date !== projectSpendWindows(Date.now())[0].start ||
          periodKey !== truncation(Date.now())
        ) {
          this.projectSpendBuild = null;
          this.invalidateProjectSpendSnapshot();
          return;
        }
        const deadline = performance.now() + 4;
        for (let work = 0; work < 128; work++) {
          const result = projection.next();
          if (result.done) {
            if (!current) {
              current = result.value;
              const checks = this.spendChecks;
              projection = (function* () {
                const next = yield* prepareProjectSpendViewSteps(files, price, {
                  now: tomorrow.getTime(),
                  quotedAt: now,
                  historyCutoff: projectSpendHistoryCutoff(historyDays, tomorrow.getTime()),
                });
                if (checks) yield* checks.prepare(files);
                return next;
              })();
            } else {
              this.projectSpendSnapshot = Object.freeze(current);
              this.publishProjectSpendCoverage?.(false);
              this.projectSpendSnapshotDate = date;
              this.projectSpendSnapshotPrice = price;
              this.projectSpendSnapshotPricingUntil = pricingUntil;
              this.projectSpendTomorrow = {
                date: projectSpendWindows(tomorrow.getTime())[0].start,
                view: Object.freeze(result.value),
              };
              this.projectSpendBuild = null;
              this.postProjectSpend();
              if (revision !== this.projectSpendRevision) this.invalidateProjectSpendSnapshot();
              return;
            }
          }
          if (performance.now() >= deadline) break;
        }
        this.projectSpendRebuild = setTimeout(slice, 0);
      };
      slice();
    };
    this.projectSpendRebuild = setTimeout(start, 100);
  }

  private postProjectSpend(): void {
    if (
      this.projectSpendSnapshotPrice !== publicProjectSpendPrice ||
      this.projectSpendSnapshotPricingUntil !== publicPricingValidUntil()
    )
      this.invalidateProjectSpendSnapshot();
    void this.post({ type: 'projectSpend', projectSpend: this.projectSpendPayload() });
  }

  private newProjectSpendSaveScheduler(): BoundedTrailingScheduler {
    return new BoundedTrailingScheduler(PROJECT_SPEND_SAVE_MS, PROJECT_SPEND_SAVE_MAX_MS, (event) =>
      this.commitProjectSpendCheckpoint(event.cause),
    );
  }

  private scheduleProjectSpendSave(): void {
    if (this.disposed) return;
    // A change hands the owed save back to the scheduler with a fresh retry budget.
    this.cancelProjectSpendSaveRetry();
    this.projectSpendSaveOwedSince ??= Date.now();
    this.projectSpendSaveOwed = true;
    this.projectSpendSaveScheduler.offer();
  }

  // Retry failed saves within a bounded budget. A new change restarts scheduling, while exhausted retries wait for another change or flush.
  private retryProjectSpendSave(): void {
    if (this.disposed) return;
    if (this.projectSpendSaveRetry || this.projectSpendSaveScheduler.pending) {
      return;
    }
    const delay = projectSpendSaveRetryDelay(this.projectSpendSaveRetries);
    if (delay === null) {
      return;
    }
    this.projectSpendSaveRetries++;
    this.projectSpendSaveRetry = setTimeout(() => {
      this.projectSpendSaveRetry = null;
      this.commitProjectSpendCheckpoint('retry');
    }, delay);
  }

  private cancelProjectSpendSaveRetry(): void {
    if (this.projectSpendSaveRetry) {
      clearTimeout(this.projectSpendSaveRetry);
      this.projectSpendSaveRetry = null;
    }
    this.projectSpendSaveRetries = 0;
  }

  private flushProjectSpendSave(): void {
    if (!this.projectSpendSaveScheduler.flush() && this.projectSpendSaveOwed) {
      this.commitProjectSpendCheckpoint('flush');
    }
  }

  // The queue of ledger saves, created at the first save.
  private projectSpendSaveQueue(): SpendLedgerSaveQueue {
    return (this.spendLedgerSaves ??= new SpendLedgerSaveQueue({
      save: (entry, signal, submitted, meter) => {
        entry.health = this.health?.begin('ledgerSave');
        return saveSpendLedgerAsync(entry.directory, entry.workspace, entry.snapshot, {
          signal,
          submitted,
          meter,
          check: entry.check,
          step: (run) => timedHostStep(this.performanceCounters, 'spendLedgerSaveSlice', run),
        });
      },
      settled: (entry, outcome) => this.projectSpendSaveSettled(entry, outcome),
      marked: (reason) => this.commitProjectSpendCheckpoint(reason),
      failed: (error) =>
        this.diagnostics.warn('projectSpendSaveCallbackFailed', {
          message: error instanceof Error ? error.message : String(error),
        }),
    }));
  }

  // A save of the lists of `snapshot`, by default the current lists. The partition check runs before the save opens its
  // temporary and right before its rename.
  private projectSpendSaveEntry(
    reason: LedgerSaveOperation['reason'],
    directory: string,
    workspace: string,
    snapshot = snapshotSpendLedger(this.projectSpendFiles, this.projectSpendVisibleFiles, true),
  ): SpendLedgerSaveEntry {
    return {
      target: spendLedgerFile(directory, workspace),
      directory,
      workspace,
      snapshot,
      epoch: this.projectSpendEpoch,
      reason,
      check: () => (this.workspaceCache ? this.workspaceCache.admits(this.cacheShutdownFlushing, directory) : true),
      owedSince: this.projectSpendSaveOwedSince,
    };
  }

  // A failed save of the current workspace stays owed and retries. A failed flush of a workspace that the window left
  // does not retry. A stopped or refused save is not a failure.
  private projectSpendSaveSettled(entry: SpendLedgerSaveEntry, outcome: SpendLedgerSaveOutcome): void {
    if (entry.health)
      this.health?.settle(
        entry.health,
        outcome.status === 'saved' ? 'returned' : outcome.status === 'failed' ? 'failed' : 'rejected',
      );
    this.performanceCounters.recordLedgerSave({
      reason: entry.reason,
      durationMs: outcome.durationMs,
      succeeded: outcome.status === 'saved',
      bytes: outcome.meter.bytes,
      hostMs: outcome.meter.hostMs,
      sliceMaxMs: outcome.meter.sliceMaxMs,
      aborted: outcome.status === 'aborted' || outcome.status === 'refused',
    });
    const current = !this.disposed && entry.epoch === this.projectSpendEpoch;
    if (outcome.status === 'failed') {
      const failure = outcome.error as NodeJS.ErrnoException;
      this.diagnostics.warn('projectSpendSaveFailed', {
        reason: entry.reason,
        retries: current ? this.projectSpendSaveRetries : 0,
        code: failure?.code ?? null,
        message: failure instanceof Error ? failure.message : String(outcome.error),
      });
      if (current) {
        this.projectSpendSaveOwed = true;
        // The failed lists stay owed from the time of their oldest change.
        const since = entry.owedSince ?? Date.now();
        this.projectSpendSaveOwedSince = Math.min(since, this.projectSpendSaveOwedSince ?? since);
        this.retryProjectSpendSave();
      } else if (this.disposed && this.shutdownLedgerWaits && this.shutdownLedgerState?.over === false) {
        // A rename that fails while the shutdown waits for it leaves its lists to the final writes, unless a newer final
        // write of its ledger follows.
        const entries = (this.shutdownLedgerEntries ??= []);
        if (!entries.some((other) => other.target === entry.target)) entries.unshift(entry);
      }
    } else if (outcome.status === 'saved' && current && !this.projectSpendSaveOwed) {
      this.projectSpendSaveOwedSince = null;
      this.cancelProjectSpendSaveRetry();
    }
  }

  // Writes the final ledger saves of the shutdown in order, in one synchronous run inside the partition close. The entries
  // come in the order of their lists, so only the last entry of each ledger writes.
  private writeShutdownLedger(): void {
    const entries = this.shutdownLedgerEntries ?? [];
    this.shutdownLedgerEntries = undefined;
    const newest = new Map(entries.map((entry) => [entry.target, entry]));
    const flushing = this.cacheShutdownFlushing;
    this.cacheShutdownFlushing = true;
    try {
      for (const entry of entries)
        if (newest.get(entry.target) === entry && entry.target !== this.shutdownLedgerDropped)
          this.writeProjectSpendLedger(entry);
    } finally {
      this.cacheShutdownFlushing = flushing;
    }
  }

  // Writes one ledger save synchronously. Only the shutdown writes this way.
  private writeProjectSpendLedger(entry: SpendLedgerSaveEntry): void {
    const started = performance.now();
    let status: 'saved' | 'failed' | 'refused' = 'failed';
    let bytes = 0;
    try {
      const write = () => {
        const saving = this.health?.begin('ledgerSave');
        let saved = false;
        try {
          const written = timedHostStep(this.performanceCounters, 'spendLedgerSave', () =>
            saveSpendLedger(entry.directory, entry.workspace, entry.snapshot.present, entry.snapshot.shown),
          );
          if (typeof written === 'number') bytes = written;
          saved = true;
        } finally {
          if (saving) this.health?.settle(saving, saved ? 'returned' : 'failed');
        }
      };
      if (this.workspaceCache)
        status = this.workspaceCache.write(write, this.cacheShutdownFlushing, entry.directory) ? 'saved' : 'refused';
      else {
        write();
        status = 'saved';
      }
    } catch (error) {
      if (entry.epoch === this.projectSpendEpoch) this.projectSpendSaveOwed = true;
      const failure = error as NodeJS.ErrnoException;
      this.diagnostics.warn('projectSpendSaveFailed', {
        reason: entry.reason,
        retries: this.projectSpendSaveRetries,
        code: failure?.code ?? null,
        message: failure instanceof Error ? failure.message : String(error),
      });
    } finally {
      const durationMs = performance.now() - started;
      this.performanceCounters.recordLedgerSave({
        reason: entry.reason,
        durationMs,
        succeeded: status === 'saved',
        bytes,
        hostMs: durationMs,
        sliceMaxMs: 0,
        aborted: status === 'refused',
      });
    }
  }

  private commitProjectSpendCheckpoint(reason: LedgerSaveOperation['reason']): void {
    if (this.disposed && !this.cacheShutdownFlushing) return;
    // A save before hydration writes lists that lack the saved ledger, so the save stays owed until hydration.
    if (this.projectSpendSaveOwed && this.projectSpendHydrated) {
      const directory = this.projectSpendStorageDir;
      const workspace = this.projectSpendWorkspace;
      if (!directory || !workspace) {
        this.projectSpendSaveOwed = false;
        this.projectSpendSaveOwedSince = null;
        this.cancelProjectSpendSaveRetry();
      } else if (this.disposed) {
        // The shutdown writes the current lists synchronously, after the saves that the queue stopped.
        this.projectSpendSaveOwed = false;
        (this.shutdownLedgerEntries ??= []).push(
          this.projectSpendSaveEntry(
            reason,
            directory,
            workspace,
            snapshotSpendLedger(this.projectSpendFiles, this.projectSpendVisibleFiles),
          ),
        );
      } else if (reason !== 'flush' && this.spendLedgerSaves?.holdsEpoch(this.projectSpendEpoch)) {
        // A save of this workspace runs, so one more save takes a fresh snapshot when the queue runs empty.
        this.spendLedgerSaves.ask(reason);
      } else {
        const entry = this.projectSpendSaveEntry(reason, directory, workspace);
        this.projectSpendSaveOwed = false;
        this.projectSpendSaveOwedSince = null;
        this.projectSpendSaveQueue().enqueue(entry);
      }
    }
    // Defer the owed session-list update until indexing completes so it publishes settled lifetime figures.
    if (this.projectSpendRailOwed && !this.projectSpendIndexing) {
      this.projectSpendRailOwed = false;
      this.postRail(true, 'commitProjectSpendCheckpoint');
      this.postDispatchedCostsIfMoved('checkpoint');
    }
  }

  private scheduleProjectSpendMidnight(): void {
    if (this.projectSpendMidnight) {
      clearTimeout(this.projectSpendMidnight);
    }
    if (!this.projectSpendWorkspace) {
      this.projectSpendMidnight = null;
      return;
    }
    const now = Date.now();
    const next = new Date(now);
    next.setHours(0, 0, 0, 0);
    next.setDate(next.getDate() + 1);
    const pricingUntil = publicPricingValidUntil(now);
    if (pricingUntil < next.getTime()) next.setTime(pricingUntil);
    const cutoff = this.projectSpendHistoryCutoff(now);
    if (cutoff !== null) {
      for (const window of projectSpendWindows(now)) {
        const boundary = now + new Date(`${window.start}T00:00:00`).getTime() - cutoff + 1;
        if (boundary > now && boundary < next.getTime()) next.setTime(boundary);
      }
    }
    this.projectSpendMidnight = setTimeout(
      () => {
        this.projectSpendMidnight = null;
        const date = projectSpendWindows(Date.now())[0].start;
        if (this.projectSpendSnapshotDate !== date) {
          this.projectSpendSnapshot =
            this.projectSpendTomorrow?.date === date
              ? this.projectSpendTomorrow.view
              : this.unknownProjectSpendSnapshot();
          this.projectSpendSnapshotDate = date;
          this.projectSpendTomorrow = null;
        }
        if (this.projectSpendSnapshot) {
          this.projectSpendSnapshot = truncateProjectSpendView(
            this.projectSpendSnapshot,
            Date.now(),
            this.projectSpendHistoryCutoff(),
          );
        }
        this.invalidateProjectSpendSnapshot();
        this.postProjectSpend();
        // The moved cutoff can settle or hold a dispatched source without queueing it.
        this.postDispatchedCostsIfMoved('historyCutoff');
        if (pricingUntil !== publicPricingValidUntil()) this.refreshFrom('models', true, true, null, true, true);
        this.scheduleProjectSpendMidnight();
      },
      Math.max(1, next.getTime() - Date.now()),
    );
  }

  // Cache catalog work outside selection. Archive membership does not change integrity priority.
  private updateProjectSpendIntegrity(sessions: readonly SessionFile[]): void {
    if (!this.projectSpendStorageDir) return;
    const sources = this.projectSpendSources();
    this.spendSourcesByFile = new Map(sources.map((source) => [normalizeFsPath(source.file), source]));
    for (const record of this.projectSpendFiles) {
      const key = normalizeFsPath(record.file);
      if (!this.spendSourcesByFile.has(key))
        this.spendSourcesByFile.set(key, { file: record.file, agent: spendRecordAgent(record) });
    }
    this.spendRecordsByFile = new Map(this.projectSpendFiles.map((record, index) => [record.file, index]));
    this.spendNativeChildren = new Set(
      this.sessionSpendSources
        .filter((source) => source.nativeParentFile !== undefined)
        .map((source) => normalizeSpendFile(source.file)),
    );
    this.spendFilesBySession = new Map();
    for (const source of this.sessionSpendSources) {
      const files = this.spendFilesBySession.get(source.sessionId) ?? [];
      files.push(normalizeFsPath(source.file));
      this.spendFilesBySession.set(source.sessionId, files);
    }
    const opened = new Set([this.showing, ...this.hostSessions.values()]);
    const active = new Set(
      sessions
        .filter(
          (session) => opened.has(session.sessionId) || this.running.has(runningKey(session.agent, session.sessionId)),
        )
        .map((session) => normalizeFsPath(session.file)),
    );
    const records = new Map(this.projectSpendFiles.map((record) => [normalizeFsPath(record.file), record]));
    this.spendIntegrity ??= new IntegrityScheduler(
      (files, current) => this.checkProjectSpendSources(files, current),
      () => this.refreshFrom('project-spend-discovery'),
    );
    this.spendIntegrity.update(
      [...this.spendSourcesByFile.keys()].map((file) => {
        const record = records.get(file);
        return {
          file,
          warm:
            active.has(file) ||
            !record ||
            record.complete === false ||
            spendSourceHeld(record, false, null) ||
            record.mtimeMs >= Date.now() - 7 * 86_400_000,
        };
      }),
    );
    if (
      this.catalogWalked &&
      this.sourceEnumerations?.claude.status === 'complete' &&
      this.sourceEnumerations.codex.status === 'complete' &&
      this.membershipCoverage?.status === 'complete' &&
      !this.dispatchDiscoveryPending
    ) {
      this.spendChecks.discover(
        sources.map((source) => normalizeSpendFile(source.file)),
        Date.now(),
      );
      this.publishProjectSpendCoverage();
    }
    if (this.watching && this.projectSpendHydrated) this.spendIntegrity.start();
  }

  private async checkProjectSpendSources(files: readonly string[], current: () => boolean): Promise<void> {
    const epoch = this.projectSpendEpoch;
    const sources = files.map((file) => this.spendSourcesByFile.get(file)).filter((source) => source !== undefined);
    const accepted = await Promise.all(
      sources.map(async (source) => {
        // The spend reader cannot read a compressed rollout, so the check treats it as an unreadable source.
        if (isCompressedRollout(source.file)) return null;
        try {
          const physical = await fs.promises.stat(source.file, { bigint: true });
          return physical.isFile() ? { source, stat: fileRevisionOf(physical) } : null;
        } catch (error) {
          return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
            ? { source, stat: null }
            : null;
        }
      }),
    );
    if (!current() || this.disposed || epoch !== this.projectSpendEpoch) return;
    const revisions = new Map<string, SpendSourceRevision | null>();
    const ready: typeof sources = [];
    for (const checked of accepted) {
      if (!checked) continue;
      const { source, stat } = checked;
      const at = this.spendRecordsByFile.get(normalizeSpendFile(source.file));
      const record = at === undefined ? undefined : this.projectSpendFiles[at];
      if (!stat && record?.missingAt !== undefined) this.spendChecks.set(record, Date.now());
      if (stat && source.agent === 'codex') this.codexStats.accept(source.file, { ...stat, isFile: true });
      if (
        stat &&
        record &&
        record.complete !== false &&
        record.missingAt === undefined &&
        record.size === stat.size &&
        record.mtimeMs === stat.mtimeMs &&
        record.sourceIdentity === `${stat.dev}:${stat.ino}`
      ) {
        this.spendChecks.set(record, Date.now());
      }
      revisions.set(
        source.file,
        stat ? { size: stat.size, mtimeMs: stat.mtimeMs, sourceIdentity: `${stat.dev}:${stat.ino}` } : null,
      );
      ready.push(source);
    }
    this.queueProjectSpendIndex(
      revisions,
      new Set(ready.map((source) => normalizeFsPath(source.file))),
      ready,
      'integrityCheck',
    );
    this.publishProjectSpendCoverage();
  }

  private publishProjectSpendCoverage(post = true): void {
    if (!this.spendChecks) return;
    const oldest = this.spendChecks.oldest(this.spendCoverageAt);
    if (oldest !== this.spendCoverageAt) {
      this.spendCoverageAt = oldest;
      if (post) this.postProjectSpend();
    }
  }

  // Defer targeted source offers until the current render has posted.
  private scheduleProjectSpendIndex(
    listedRevisions: ReadonlyMap<string, { size: number; mtimeMs: number }>,
    onlyFiles: ReadonlySet<string> | null,
  ): void {
    // Capture workspace, sources, and revisions before deferral so later workspace changes cannot mix ledger inputs.
    const workspace = this.projectSpendWorkspace;
    const epoch = this.projectSpendEpoch;
    const revision = this.projectSpendRevision;
    const sources = this.projectSpendSources();
    const run = async () => {
      this.projectSpendOffers.delete(tick);
      if (this.projectSpendEpoch !== epoch || this.projectSpendWorkspace !== workspace) return;
      if (this.spendIntegrity) {
        const files = onlyFiles ?? new Set(listedRevisions.keys());
        this.spendIntegrity.promote([...files].map(normalizeFsPath));
        return;
      }
      if (revision !== this.projectSpendRevision) {
        this.scheduleProjectSpendIndex(new Map(), onlyFiles);
        return;
      }
      const revisions = new Map<string, SpendSourceRevision | null>(listedRevisions);
      for (let offset = 0; offset < sources.length; offset += 16) {
        await Promise.all(
          sources.slice(offset, offset + 16).map(async (source) => {
            if (revisions.has(source.file) || (onlyFiles && !onlyFiles.has(normalizeFsPath(source.file)))) return;
            try {
              const stat = fileRevisionOf(await fs.promises.stat(source.file, { bigint: true }));
              revisions.set(source.file, {
                size: stat.size,
                mtimeMs: stat.mtimeMs,
                sourceIdentity: `${stat.dev}:${stat.ino}`,
              });
            } catch (error) {
              if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
                revisions.set(source.file, null);
            }
          }),
        );
        if (this.disposed || this.projectSpendEpoch !== epoch || this.projectSpendWorkspace !== workspace) return;
      }
      this.queueProjectSpendIndex(
        revisions,
        onlyFiles,
        sources.filter((source) => revisions.has(source.file)),
      );
      // Publish settled Project cost when an offer queues no work. The offer already published turn card costs
      // unless it had no ledger to offer to.
      if (!this.projectSpendBusy()) {
        this.postProjectSpend();
        if (!this.projectSpendWorkspace || !this.projectSpendStorageDir)
          this.postDispatchedCostsIfMoved('offerNoLedger');
      }
    };
    const tick = setTimeout(() => {
      void run();
    }, 0);
    this.projectSpendOffers.add(tick);
  }

  // Hydration, active indexing, and deferred offers each keep Project cost unsettled.
  private projectSpendBusy(): boolean {
    return (
      !this.projectSpendHydrated ||
      this.projectSpendIndexing ||
      this.projectSpendOffers.size > 0 ||
      this.compressedLoadPending
    );
  }

  // Every source a spend offer would read, taken from the lists the last listing wrote.
  private projectSpendSources(): { file: string; agent: AgentKind; primary?: boolean }[] {
    return [
      ...this.claudeSpendSources.map((source) => ({
        file: source.file,
        agent: 'claude' as const,
        primary: source.primary,
      })),
      ...discoverCodexSpendSources(this.codexSpendSources, this.codexSubagents).map((file) => ({
        file,
        agent: 'codex' as const,
        primary: undefined,
      })),
    ];
  }

  // Cancel deferred source offers when their workspace or panel lifetime ends.
  private cancelProjectSpendOffers(): void {
    for (const tick of this.projectSpendOffers) {
      clearTimeout(tick);
    }
    this.projectSpendOffers.clear();
  }

  private queueProjectSpendIndex(
    listedRevisions: ReadonlyMap<string, SpendSourceRevision | null> = new Map(),
    onlyFiles: ReadonlySet<string> | null = null,
    listedSources: readonly { file: string; agent: AgentKind; primary?: boolean }[] = this.projectSpendSources(),
    caller: 'spendOffer' | 'integrityCheck' = 'spendOffer',
  ): void {
    const workspace = this.projectSpendWorkspace;
    if (!workspace || !this.projectSpendStorageDir) {
      return;
    }
    const sources = listedSources.filter((source) => !onlyFiles || onlyFiles.has(normalizeFsPath(source.file)));
    const queued = this.projectSpendQueue.length;
    const found = new Set<string>();
    this.spendRecordsByFile ??= new Map(this.projectSpendFiles.map((file, index) => [file.file, index]));
    const cutoff = this.projectSpendHistoryCutoff();
    const offer = (file: string, agent: AgentKind, primary?: boolean): void => {
      const key = normalizeSpendFile(file);
      if (this.projectSpendQueued.has(key)) {
        return;
      }
      found.add(key);
      const at = this.spendRecordsByFile.get(key);
      const previous = at === undefined ? undefined : this.projectSpendFiles[at];
      // Offers reuse revisions from asynchronous integrity checks or accepted catalog reads.
      const revision: SpendSourceRevision | null | undefined = listedRevisions.get(file);
      const childPolicy =
        agent === 'claude' &&
        (primary === false ||
          (this.spendNativeChildren ??= new Set(
            this.sessionSpendSources
              .filter((source) => source.nativeParentFile !== undefined)
              .map((source) => normalizeSpendFile(source.file)),
          )).has(key));
      let decision = projectSpendOfferDecision(previous, revision, cutoff);
      if (decision !== 'skip' && revision?.sourceIdentity && previous?.sourceIdentity !== revision.sourceIdentity)
        decision = 'queue';
      if (
        decision === 'skip' ||
        (decision !== 'queue' && (agent !== 'claude' || (previous?.cacheExpiryChildPolicy ?? false) === childPolicy))
      ) {
        this.spendChecks?.account(key, true);
        return;
      }
      this.projectSpendQueued.add(key);
      this.projectSpendQueue.push({ file, agent, primary });
    };
    for (const source of sources) {
      offer(source.file, source.agent, source.primary);
    }
    if (this.projectSpendQueue.length) this.projectSpendCostQueue = null;
    if (!onlyFiles) {
      for (const record of this.projectSpendFiles) {
        if (found.has(record.file)) {
          continue;
        }
        offer(record.file, spendRecordAgent(record), !spendFileIsClaudeChild(record.file));
      }
    }
    // This also publishes moved turn card costs, so a drain that queued nothing ends here. An integrity check that
    // queued no source changed no ledger record, so it publishes costs only when the pending state moved.
    this.postRailIfSpendPendingMoved(caller, caller !== 'integrityCheck' || this.projectSpendQueue.length > queued);
    if (!this.projectSpendQueue.length && !this.projectSpendIndexing) {
      return;
    }
    if (this.projectSpendTick) {
      return;
    }
    this.projectSpendIndexing = true;
    this.postProjectSpend();
    this.scheduleNextProjectSpendFile();
  }

  private projectSpendHistoryCutoff(now = Date.now()): number | null {
    return projectSpendHistoryCutoff(readSetting('projectCost.historyDays'), now);
  }

  // Re-offer queued sources under the changed history cutoff.
  private restartProjectSpendOffer(): void {
    this.scheduleProjectSpendMidnight();
    this.invalidateProjectSpendSnapshot();
    this.projectSpendQueue = [];
    this.projectSpendQueued.clear();
    if (this.spendIntegrity) this.spendIntegrity.promote(this.spendSourcesByFile.keys());
    else this.scheduleProjectSpendIndex(new Map(), null);
    this.postProjectSpend();
    this.postDispatchedCostsIfMoved('historyCutoff');
  }

  private scheduleNextProjectSpendFile(): void {
    const epoch = this.projectSpendEpoch;
    this.projectSpendTick = setTimeout(() => {
      if (!this.disposed && epoch === this.projectSpendEpoch) this.indexNextProjectSpendFile();
    }, 0);
  }

  private indexNextProjectSpendFile(): void {
    this.projectSpendTick = null;
    const next = this.projectSpendQueue.shift();
    const workspace = this.projectSpendWorkspace;
    if (!workspace || !this.projectSpendStorageDir) {
      this.finishProjectSpendIndex();
      return;
    }
    if (!next) {
      if (this.indexNextClaudeCostState()) {
        this.scheduleNextProjectSpendFile();
      } else this.finishProjectSpendIndex();
      return;
    }
    const key = normalizeSpendFile(next.file);
    // The spend reader reads plain transcripts only. A compressed rollout leaves the queue as a failed index does.
    if (isCompressedRollout(next.file)) {
      this.projectSpendQueued.delete(key);
      this.scheduleNextProjectSpendFile();
      return;
    }
    this.spendRecordsByFile ??= new Map(this.projectSpendFiles.map((record, index) => [record.file, index]));
    const at = this.spendRecordsByFile.get(key) ?? -1;
    const previous = at >= 0 ? this.projectSpendFiles[at] : undefined;
    const makeReducer =
      next.agent === 'claude'
        ? (state: unknown) =>
            createClaudeUsageLineReducer(state as Parameters<typeof createClaudeUsageLineReducer>[0], {
              childTranscript: next.primary === false,
              nativeChildRequests: (this.spendNativeChildren ??= new Set(
                this.sessionSpendSources
                  .filter((source) => source.nativeParentFile !== undefined)
                  .map((source) => normalizeSpendFile(source.file)),
              )).has(key),
            })
        : // The Codex reducer changes arrays of the state it resumes, so a state that a ledger save holds resumes as a copy.
          (state: unknown) =>
            createCodexUsageLineReducer(
              (this.spendLedgerSaves?.holds(state) ? structuredClone(state) : state) as Parameters<
                typeof createCodexUsageLineReducer
              >[0],
            );
    let result: ReturnType<typeof indexSpendFile>;
    try {
      result = indexSpendFile(previous, next.file, workspace, makeReducer);
    } catch {
      this.projectSpendQueued.delete(key);
      this.scheduleNextProjectSpendFile();
      return;
    }
    if (at >= 0) {
      this.projectSpendFiles[at] = result.record;
    } else {
      this.spendRecordsByFile.set(key, this.projectSpendFiles.length);
      this.projectSpendFiles.push(result.record);
    }
    if (result.record !== previous) {
      this.projectSpendRevision++;
      this.invalidateProjectSpendSnapshot();
    }
    if (result.stateChanged) {
      this.scheduleProjectSpendSave();
    }
    if (spendRecordChangesRail(previous, result.record)) {
      this.projectSpendRailOwed = true;
    }
    if (result.complete) {
      if (result.record.complete !== false || result.record.missingAt !== undefined) this.spendChecks?.account(key);
      this.projectSpendQueued.delete(key);
      // Requeue this file if it grew during indexing instead of waiting for the next integrity pass.
      try {
        const stat = fileRevisionOf(fs.statSync(next.file, { bigint: true }));
        if (
          stat.size !== result.record.size ||
          stat.mtimeMs !== result.record.mtimeMs ||
          (result.record.sourceIdentity !== undefined && result.record.sourceIdentity !== `${stat.dev}:${stat.ino}`)
        ) {
          this.projectSpendQueued.add(key);
          this.projectSpendQueue.push(next);
        } else if (result.found && this.spendChecks) {
          this.spendChecks.set(result.record, Date.now());
        }
      } catch (error) {
        invalidateSpendFileNormalization(next.file);
        if (
          result.record.missingAt !== undefined &&
          ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
        )
          this.spendChecks?.set(result.record, Date.now());
        // The integrity pass marks the disappeared source in the ledger.
      }
    } else if (spendRecordHoldsLongLine(result.record)) {
      // The file reads next, and the slice that ends the held line stops there. A re-offer can queue
      // another source first, so any other record that holds a long line lets it go.
      this.projectSpendQueue.unshift(next);
      this.projectSpendFiles.forEach((record, index) => {
        if (record !== result.record && spendRecordHoldsLongLine(record)) {
          this.projectSpendFiles[index] = releaseSpendHeldLine(record);
        }
      });
    } else {
      this.projectSpendQueue.push(next);
    }
    this.scheduleNextProjectSpendFile();
  }

  private indexNextClaudeCostState(): boolean {
    if (!this.claudeChildrenDiscovered || this.dispatchDiscoveryPending) return false;
    const sources = this.sessionSpendSources ?? this.claudeSpendSources;
    const dependencyIndex = new ClaudeCostStateDependencyIndex(sources, this.projectSpendFiles);
    // Each key keeps the first owner with that key, its dependency count, which orders the queue, and its dependency files.
    const owners = this.projectSpendCostOwners;
    const offer = (owner: SessionSpendSource, queue: string[]) => {
      const key = normalizeSpendFile(owner.file);
      const at = dependencyIndex.firstRecordIndex(key);
      const record = this.projectSpendFiles[at];
      const capture = (record?.parserState as ClaudeUsageReducerState | undefined)?.costState;
      if (!record || !capture?.snapshots.length) return;
      const dependencies = dependencyIndex.dependencies(owner);
      if (!owners.has(key))
        owners.set(key, {
          owner,
          length: dependencies?.length ?? 0,
          files: new Set(dependencies?.map((file) => file.file)),
        });
      const identity = dependencies ? costStateIdentity(dependencies.map(costStateDependency)) : null;
      if (record.costStateSupplement?.identity !== identity && record.costStateSupplement) {
        const { costStateSupplement: _supplement, ...baseline } = record;
        this.projectSpendFiles[at] = baseline;
        const checked = this.spendChecks?.get(record);
        if (checked !== undefined) this.spendChecks.set(baseline, checked);
        this.projectSpendRevision++;
        this.invalidateProjectSpendSnapshot();
        this.scheduleProjectSpendSave();
      }
      if (
        dependencies &&
        record.costStateSupplement?.identity !== identity &&
        !(record.costStateProgress?.identity === identity && record.costStateProgress.reason)
      )
        queue.push(key);
    };
    const sort = (queue: string[]) =>
      queue.sort((left, right) => (owners.get(left)?.length ?? 0) - (owners.get(right)?.length ?? 0));
    if (this.projectSpendCostQueue === null) {
      this.projectSpendCostQueue = [];
      owners.clear();
      for (const owner of sources.filter((source) => !source.dispatchedFrom && !source.dispatchedVia))
        offer(owner, this.projectSpendCostQueue);
      sort(this.projectSpendCostQueue);
    }
    const key = this.projectSpendCostQueue.shift();
    if (!key) return false;
    const owner = dependencyIndex.owners.get(key);
    const at = dependencyIndex.firstRecordIndex(key);
    const record = this.projectSpendFiles[at];
    const dependencies = owner && dependencyIndex.dependencies(owner);
    const capture = (record?.parserState as ClaudeUsageReducerState | undefined)?.costState;
    if (!dependencies || !capture) return this.projectSpendCostQueue.length > 0;
    const result = reconcileClaudeCostState(
      capture,
      dependencies,
      (state) =>
        createClaudeUsageLineReducer(state as ClaudeUsageReducerState | undefined, {
          childTranscript: true,
          retainAllRequests: true,
        }),
      // Reconciliation changes the progress it resumes, so progress that a ledger save holds resumes as a copy.
      record.costStateProgress && this.spendLedgerSaves?.holds(record.costStateProgress)
        ? forkClaudeCostProgress(record.costStateProgress)
        : record.costStateProgress,
    );
    if (result.invalidated) {
      this.projectSpendCostQueue = null;
      if (this.spendIntegrity)
        this.spendIntegrity.promote(dependencies.map((dependency) => normalizeFsPath(dependency.file)));
      else this.scheduleProjectSpendIndex(new Map(), null);
      return true;
    }
    this.projectSpendFiles[at] = {
      ...record,
      costStateProgress: result.progress,
      ...(result.supplement ? { costStateSupplement: result.supplement } : {}),
    };
    const checked = this.spendChecks?.get(record);
    if (checked !== undefined) this.spendChecks.set(this.projectSpendFiles[at], checked);
    this.projectSpendRevision++;
    this.invalidateProjectSpendSnapshot();
    this.scheduleProjectSpendSave();
    if (result.progress.reason)
      this.diagnostics.warn('claudeCostStateWithheld', { file: key, reason: result.progress.reason });
    if (!result.complete) this.projectSpendCostQueue.unshift(key);
    if (result.supplement) {
      // A finished supplement changes the dependency identity of each owner whose dependencies hold it.
      const queue = this.projectSpendCostQueue;
      for (const [other, entry] of owners) if (other !== key && entry.files.has(key)) offer(entry.owner, queue);
      this.projectSpendCostQueue = sort([...new Set(queue)]);
    }
    return true;
  }

  private finishProjectSpendIndex(): void {
    this.projectSpendCostQueue = null;
    const pruned = pruneSpendFilesWithResult(this.projectSpendFiles);
    this.projectSpendFiles = pruned.files;
    this.spendRecordsByFile = new Map(this.projectSpendFiles.map((record, index) => [record.file, index]));
    this.spendChecks?.publish();
    const previousDisplay = new Map(this.projectSpendVisibleFiles.map((record) => [record.file, record]));
    const displayFiles = this.projectSpendFiles.flatMap((record) =>
      record.complete === false
        ? previousDisplay.has(record.file)
          ? [previousDisplay.get(record.file)!]
          : []
        : [record],
    );
    const displayMoved =
      pruned.pruned ||
      this.projectSpendVisibleFiles.length !== displayFiles.length ||
      this.projectSpendVisibleFiles.some((file, at) => file !== displayFiles[at]);
    // Advance the ledger revision when displayed files change. Schedule persistence so repeated appends still share bounded saves.
    if (displayMoved) {
      this.projectSpendVisibleFiles = displayFiles;
      this.projectSpendRevision++;
      this.invalidateProjectSpendSnapshot();
      this.scheduleProjectSpendSave();
    }
    if (this.projectSpendIndexing) {
      this.projectSpendIndexing = false;
      this.invalidateProjectSpendSnapshot();
      this.postProjectSpend();
      const railOwed = this.projectSpendRailOwed || displayMoved;
      this.projectSpendRailOwed = false;
      if (railOwed) {
        this.postRail(true, 'finishProjectSpendIndex');
        this.postDispatchedCostsIfMoved('indexFinished');
      } else {
        this.postRailIfSpendPendingMoved('indexIdle');
      }
      this.publishProjectSpendCoverage?.();
      // Publish Project cost, session-list, and card updates without a catalog refresh that would offer sources again.
    }
  }

  // List the catalog from a walk of the Codex rollout tree and the Claude sources, after held and targeted reuse missed.
  // A cold pass or a saved opening list supplies `supplied`, which replaces the rollout walk. Selection and other messages
  // run during the walk, and the listing commits in one synchronous block after it. The answer is null when the refresh
  // became obsolete during the walk: canceled, superseded, hidden, or moved to another rollout root. It is also null when
  // the walk reached `CATALOG_WALK_DEADLINE_MS`. The refresh deadline does not abandon a refresh while its walk runs.
  private async walkCatalog(
    signal: AbortSignal,
    generation: number,
    parts?: CatalogEnumerationParts,
    supplied?: SourceEnumeration,
    serving?: OwedWalkServe | null,
  ): Promise<SessionFile[] | null> {
    const root = codexSessionsRoot();
    // The walk serves every waiting request that walks and names no file, so none of them walks again after it.
    let walkEnded = () => {};
    const running = {
      signal,
      overdue: false,
      ended: new Promise<void>((resolve) => {
        walkEnded = resolve;
      }),
    };
    if (this.pendingRefresh) this.pendingRefresh = mergeRefreshRequests(null, this.pendingRefresh, running);
    // The backstop clock starts when the walk starts, also after an earlier walk that never completed.
    // A supplied enumeration keeps the clock of the pass that walked the tree.
    if (!supplied) this.catalogWalkPendingAt = Date.now();
    this.catalogWalkRunning = running;
    const walk = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    let collected: Awaited<ReturnType<typeof this.collectCatalogWalk>> | 'deadline';
    try {
      collected = await Promise.race([
        this.collectCatalogWalk(root, walk.signal, supplied, parts),
        new Promise<null | 'deadline'>((resolve) => {
          stop = () => resolve(null);
          if (signal.aborted) stop();
          signal.addEventListener('abort', stop);
          deadline = setTimeout(() => resolve('deadline'), CATALOG_WALK_DEADLINE_MS);
        }),
      ]);
    } finally {
      walk.abort();
      clearTimeout(deadline);
      signal.removeEventListener('abort', stop);
      if (this.catalogWalkRunning === running) this.catalogWalkRunning = null;
      walkEnded();
      // A refresh whose deadline passed during its walk gets a full deadline for the work after the walk.
      const holder = this.refreshController;
      if (holder?.signal === signal && (running.overdue || this.refreshOverdue)) this.claimCatalogRefresh(holder);
    }
    if (collected === 'deadline') this.performanceCounters?.recordRefreshStage('walkDeadline');
    const walked = collected === 'deadline' ? null : collected;
    const listed =
      !!walked &&
      !signal.aborted &&
      generation === this.refreshGeneration &&
      this.anyVisible() &&
      codexSessionsRoot() === root;
    // A walk that ends without a catalog hands back the broad walk it folded, so the waiting request walks.
    this.pendingRefresh = settleWalkFold(this.pendingRefresh, running, listed);
    if (!listed) return null;
    // Scope resolves again after the walk. A scope that became unresolved lists nothing and discards the walk.
    const listedBefore = this.sourceEnumerations;
    const sessions = this.allSessions(false, true, walked.enumeration, undefined, undefined, parts, walked.claudeWalk);
    // A refresh that serves the owed walk reads the completeness of this listing now. A later listing, such as the walk of
    // a content search, can replace the enumerations before the refresh ends.
    const own = this.sourceEnumerations;
    if (serving)
      serving.complete = own !== listedBefore && own?.claude.status === 'complete' && own.codex.status === 'complete';
    return sessions;
  }

  // Waits for the cold opening pass and for a running catalog walk. Answers true when a walk ran, so the caller can read
  // the catalog that the walk committed.
  private async catalogSettled(): Promise<boolean> {
    // A canceled pass hands over to the pass that replaces it.
    let current = this.codexPriming;
    while (current) {
      await current.catch(() => undefined);
      current = this.codexPriming === current ? null : this.codexPriming;
    }
    let walked = false;
    for (let running = this.catalogWalkRunning; running; running = this.catalogWalkRunning) {
      walked = true;
      await running.ended;
    }
    return walked;
  }

  // Reads what the commit of a walk lists, and yields to the event loop between filesystem calls.
  private async collectCatalogWalk(
    root: string,
    signal: AbortSignal,
    supplied: SourceEnumeration | undefined,
    parts: CatalogEnumerationParts | undefined,
  ): Promise<{ enumeration: SourceEnumeration; claudeWalk?: ClaudeWalk } | null> {
    const started = {
      seeded: supplied !== undefined && supplied === this.codexColdPass?.listing,
      watching: this.watching,
      startedAt: this.catalogWalkPendingAt ?? Date.now(),
    };
    const listingStarted = performance.now();
    const enumeration =
      supplied ??
      (await enumerateRolloutFilesAsync(root, signal, (dir) =>
        this.hostStep('codexWalk:readDirectory', () => fs.readdirSync(dir, { withFileTypes: true })),
      ));
    if (enumeration && !supplied) (this.physicalCodexEnumerations ??= new WeakSet()).add(enumeration);
    if (parts && !supplied) parts.ms.listing += performance.now() - listingStarted;
    if (!enumeration || signal.aborted) return null;
    const workspaceFolders = this.folders();
    const scope = this.hostStep('repositoryScope:snapshot', () => this.repositoryScope.snapshot(workspaceFolders));
    if (!scope.ready) return { enumeration };
    const time: ListingTimer = parts?.time ?? ((_part, run) => run());
    const folderPrint = `${workspaceFolders.join('\n')}\0${scope.revision}`;
    const claudeWalk = await walkInSlices(
      this.claudeWalkSteps(scope.roots, workspaceFolders, folderPrint, started, time),
      signal,
      parts ? { paused: (ms) => (parts.ms.listing += ms) } : {},
    );
    return claudeWalk && { enumeration, claudeWalk };
  }

  // The Claude reads of a walk as steps. It writes no host state that the commit owns. An abandoned walk leaves the
  // working directories it read in `cwds` and the entries it read in the subagent directory cache.
  private *claudeWalkSteps(
    roots: string[],
    workspaceFolders: string[],
    folderPrint: string,
    started: Pick<ClaudeWalk, 'seeded' | 'watching' | 'startedAt'>,
    time: ListingTimer,
  ): WalkSteps<ClaudeWalk> {
    const openings: ClaudeOpenings = { observations: [], unavailable: new Set() };
    const listing = yield* enumerateSessionFilesForSteps(
      projectsRoot(),
      roots,
      this.claudeOpeningReader(folderMatcher(roots), openings, time),
      workspaceFolders,
      time,
    );
    const census = yield* enumerateClaudeChildSourceSteps(
      [...listing.sessions, ...this.claudeChildren],
      time,
      () => this.performanceCounters?.recordWork('openingsRead:children'),
      this.walkedChildSources,
      this.savedChildOpenings,
    );
    const spendSources = yield* claudeSessionSpendSourceSteps(listing.sessions, this.subagentDirectories);
    return { folderPrint, listing, census, spendSources, openings, ...started };
  }

  // Answers whether the held same-ID evidence names a source, so that a listing reads that source's qualified opening.
  private collidingSources(): (agent: 'claude' | 'codex', file: string) => boolean {
    const collisionFiles = new Set(
      this.enumeratedCollisions?.sources.map((source) => source.agent + '\0' + normalizeFsPath(source.file)),
    );
    // Without a collision, no file needs its path normalized to find that out.
    return (agent, file) => collisionFiles.size > 0 && collisionFiles.has(agent + '\0' + normalizeFsPath(file));
  }

  // Reads the working directory of one Claude parent for a listing, from the held row or from its transcript.
  private claudeOpeningReader(
    inRoots: (cwd: string) => boolean,
    openings: ClaudeOpenings,
    time: ListingTimer,
  ): (file: string, session: SessionFile) => string | null {
    const collides = this.collidingSources();
    const countCollisionRead = () => this.performanceCounters?.recordWork('openingsRead:collisions');
    const countParentRead = () => this.performanceCounters?.recordWork('openingsRead:parents');
    return (file, session) => {
      if (collides('claude', file)) {
        const qualified = time('openings:collisions', () => {
          const opening = readQualifiedSessionCwd(file, countCollisionRead);
          if (
            opening &&
            sameSessionRevision(session, opening.revision) &&
            sessionCoverageMember(session) === sessionCoverageMember({ ...session, ...opening.revision })
          ) {
            if (this.cwds.get(file)?.cwd !== opening.value) this.claudeOpeningsMoved = true;
            this.cwds.set(file, {
              cwd: opening.value,
              mtimeMs: opening.revision.mtimeMs,
              size: opening.revision.size,
              dev: opening.revision.dev,
              ino: opening.revision.ino,
              unavailable: false,
            });
            openings.observations.push({
              source: { ...session, cwd: opening.value },
              excluded: !inRoots(opening.value),
            });
            return opening.value;
          }
          openings.unavailable.add(file);
          return null;
        });
        if (qualified !== null) return qualified;
      }
      return time('openings:parents', () => {
        let hit = this.cwds.get(file);
        const listedStat = { mtimeMs: session.mtimeMs, size: session.size, dev: session.dev, ino: session.ino };
        if (hit?.saved) {
          if (savedParentOpeningCurrent(hit, session)) {
            this.cwds.set(file, { cwd: hit.cwd, ...listedStat });
            return hit.cwd;
          }
          this.cwds.delete(file);
          hit = undefined;
        }
        if (hit?.cwd) {
          // An append moves only the stat. A held row that the stat refuses keeps its old stat, so a later launch reads the file.
          if (!sameSessionRevision(hit, session) && savedParentOpeningCurrent(hit, session))
            Object.assign(hit, listedStat);
          return hit.cwd;
        }
        if (hit && sameSessionRevision(hit, session)) {
          if (hit.unavailable === true) openings.unavailable.add(file);
          return hit.cwd;
        }
        let unavailable = false;
        const cwd = scanSessionCwd(
          file,
          () => {
            unavailable = true;
            openings.unavailable.add(file);
          },
          countParentRead,
        );
        this.cwds.set(file, { cwd, ...listedStat, unavailable });
        if (cwd) this.claudeOpeningsMoved = true;
        return cwd;
      });
    };
  }

  // Add the compressed rollouts that a walk listed or a wake batch named. A complete walk also removes every name it no
  // longer lists. An incomplete walk removes nothing, because its unread directories can still hold a listed name.
  private noteCompressedRollouts(names: readonly string[], walk?: SourceEnumeration): void {
    let changed = false;
    if (walk?.status === 'complete') {
      const listed = new Set(walk.compressed);
      for (const name of this.compressedRollouts) {
        if (!listed.has(name)) {
          this.compressedRollouts.delete(name);
          changed = true;
        }
      }
    }
    for (const name of names) {
      if (!this.compressedRollouts.has(name)) {
        this.compressedRollouts.add(name);
        changed = true;
      }
    }
    if (changed) this.compressedRolloutsRevision++;
  }

  // Enumerate Claude and Codex sessions in repository scope. Accepted metadata supplies the catalog's recorded-activity order.
  // With `deferWalk`, a missed reuse sets `deferWalk.needed` and lists nothing, so the caller can run the walk in slices.
  // `walkCause` names a walk that runs because the caller did not ask for reuse. A caller that may walk must name it.
  // `parts` times the filesystem calls of a walk and the file stats that check the held catalog again.
  // While a walk reads the sources in slices, a missed reuse from outside the walk answers from the rows the catalog holds.
  // A caller that waited for a walk to end passes 'settled'. A missed reuse then answers the same way and starts no walk.
  private allSessions(
    reuseCatalog: boolean | 'settled' = false,
    deferHumanPrompts = false,
    codexEnumeration?: SourceEnumeration,
    deferWalk?: { needed: boolean },
    walkCause = 'unnamed',
    parts?: CatalogEnumerationParts,
    claudeWalk?: ClaudeWalk,
  ): SessionFile[] {
    const workspaceFolders = this.folders();
    const scope = this.hostStep('repositoryScope:snapshot', () => this.repositoryScope.snapshot(workspaceFolders));
    this.repositoryScopeReady = scope.ready;
    this.repositoryScopeRoots = scope.ready ? scope.roots : [];
    this.publishWindowState();
    if (!scope.ready) {
      return [];
    }
    this.startupHistory?.stage('scopeResolved');
    const time: ListingTimer = parts?.time ?? ((_part, run) => run());
    const folderPrint = `${workspaceFolders.join('\n')}\0${scope.revision}`;
    let namedFileChanged = false;
    // A read that follows a walk's commit keeps `catalogWalked`, so the refresh that continues does not stat every Claude row again.
    const settled = reuseCatalog === 'settled';
    if (this.targetedRefreshPaths?.length && this.catalog && this.catalog.folders === folderPrint) {
      // A request that reuses the held catalog also revalidates the selected session, as one that names no file does.
      const selected = reuseCatalog
        ? this.catalog.sessions.filter((session) => session.sessionId === this.showing).map((session) => session.file)
        : [];
      const named = [...new Set([...this.targetedRefreshPaths, ...selected])];
      const statOf = (file: string) =>
        time('stats', () => {
          try {
            return fileRevisionOf(fs.statSync(file, { bigint: true }));
          } catch {
            return null;
          }
        });
      // A named file that the last walk listed and the held catalog lacks revalidates its walked row, and the row joins
      // the listing as it does after a walk. Prompt admission then decides it as in a walk, and discovery progress keeps
      // only accepted rows. Each walked parent stays in the next discovery request.
      const walk = this.currentWalkedCatalog();
      const heldFiles = new Set(this.catalog.sessions.map((session) => normalizeFsPath(session.file)));
      const unheld = named.filter((file) => !heldFiles.has(normalizeFsPath(file)));
      const walkedFiles = unheld.length
        ? new Set(walk?.sessions.map((session) => normalizeFsPath(session.file)))
        : null;
      const walkNamed = new Set(unheld.filter((file) => walkedFiles?.has(normalizeFsPath(file))));
      const heldNamed = named.filter((file) => !walkNamed.has(file));
      const held = heldNamed.length
        ? revalidatedCatalogPaths(this.catalog.sessions, heldNamed, statOf)
        : [...this.catalog.sessions];
      const walked =
        walk && walkNamed.size ? revalidatedCatalogPaths(walk.sessions, [...walkNamed], statOf) : walk?.sessions;
      if (held && walked !== null) {
        let parents = walk?.parents ?? [];
        if (walk && walked && walked !== walk.sessions) {
          const revised = new Map(walked.map((session) => [session.file, session]));
          parents = parents.map((session) => revised.get(session.file) ?? session);
          this.walkedCatalog = { ...walk, sessions: walked, parents };
        }
        const joining = new Set([...walkNamed].map(normalizeFsPath));
        const listing = [...held, ...(walked ?? []).filter((session) => joining.has(normalizeFsPath(session.file)))];
        const admitted = deferHumanPrompts
          ? listing
          : listing.filter(
              (session) =>
                session.agent !== 'claude' || session.childTranscript === true || this.hasHumanPrompt(session),
            );
        const sorted = orderSessionCatalog(admitted, (session) => this.activityFor(session));
        // The parents are the parents of the last walk. A listed parent comes first, at the revision of its listed row.
        // With no walk of these roots, they are the listed rows without child transcripts and compressed rollouts.
        if (walk) {
          const unlisted = new Set(parents.map((session) => session.file));
          const listed = sorted.filter((session) => unlisted.delete(session.file));
          this.claudeParents = unlisted.size
            ? [...listed, ...parents.filter((session) => unlisted.has(session.file))]
            : listed;
        } else this.claudeParents = discoveryParentsOf(sorted);
        this.catalog = { folders: folderPrint, sessions: sorted };
        if (!settled) this.catalogWalked = false;
        return sorted;
      }
      // A named file went missing, changed identity or was never listed, so only a walk can say what replaced it.
      namedFileChanged = true;
    }
    let selectedFileGone = false;
    const outsideWalk = reuseCatalog && (settled || !!this.catalogWalkRunning) && !deferWalk && !codexEnumeration;
    if (reuseCatalog && this.catalog && this.catalog.folders === folderPrint && (!namedFileChanged || outsideWalk)) {
      const heldCatalog = this.catalog;
      const reused = this.hostStep('catalog:reuse', () => {
        // With no selection, or a draft selected, the held catalog has no row to revalidate. A draft has no file to list.
        const revalidated =
          !this.showing || this.newDrafts?.[this.showing]
            ? [...heldCatalog.sessions]
            : revalidatedCatalog(heldCatalog.sessions, this.showing, (file) =>
                time('stats', () => {
                  try {
                    return fileRevisionOf(fs.statSync(file, { bigint: true }));
                  } catch {
                    selectedFileGone = true;
                    return null;
                  }
                }),
              );
        const held = revalidated ?? (outsideWalk ? [...heldCatalog.sessions] : null);
        if (!held) return null;
        // Reorder reused catalog rows after updating file revisions.
        const joined = this.withCompressedFactRows(held);
        const admitted = deferHumanPrompts
          ? joined
          : joined.filter(
              (session) =>
                session.agent !== 'claude' || session.childTranscript === true || this.hasHumanPrompt(session),
            );
        const sorted = orderSessionCatalog(admitted, (session) => this.activityFor(session));
        // Retain the updated rows so later selections reuse their current revisions.
        this.catalog = { folders: folderPrint, sessions: sorted };
        if (!settled) this.catalogWalked = false;
        this.noteCompressedRowsGauge(sorted);
        return sorted;
      });
      if (reused) return reused;
    }
    if (outsideWalk) return [];
    // The held catalog does not serve this refresh. Name the cause, so a capture says which cause walks.
    // The walk itself lists again with its enumeration and no deferral, and that re-entry is the same walk.
    if (deferWalk || !codexEnumeration) {
      this.performanceCounters?.recordWork(
        `walk:${
          !reuseCatalog
            ? walkCause
            : namedFileChanged
              ? 'namedFileChanged'
              : !this.catalog
                ? 'noCatalog'
                : this.catalog.folders !== folderPrint
                  ? 'scopeMoved'
                  : !this.catalog.sessions.some((session) => session.sessionId === this.showing)
                    ? 'selectionMissing'
                    : selectedFileGone
                      ? 'selectionFileMissing'
                      : 'selectionReplaced'
        }`,
      );
    }
    // The poll compares directory times with the start of the walk that listed them.
    this.catalogWalkPendingAt ??= Date.now();
    if (deferWalk) {
      deferWalk.needed = true;
      return [];
    }
    const listWalk = () =>
      this.walkedSessions(
        scope.roots,
        workspaceFolders,
        folderPrint,
        deferHumanPrompts,
        codexEnumeration,
        parts,
        undefined,
        claudeWalk,
      );
    // Without an enumeration, the listing reads the source directories here, in one synchronous call.
    return codexEnumeration ? listWalk() : this.hostStep('catalog:inlineWalk', listWalk);
  }

  // Lists the Codex rollouts of a finished cold pass beside the Claude rows the catalog holds, and reads no Claude source.
  // Answers null when the held catalog does not cover the current folders, so the caller lists every source.
  private relistHeldCodex(enumeration: SourceEnumeration, parts?: CatalogEnumerationParts): SessionFile[] | null {
    const workspaceFolders = this.folders();
    const scope = this.repositoryScope.snapshot(workspaceFolders);
    const folderPrint = `${workspaceFolders.join('\n')}\0${scope.revision}`;
    const walk = this.currentWalkedCatalog();
    if (!scope.ready || this.catalog?.folders !== folderPrint || !walk || !this.sourceEnumerations) return null;
    const heldClaude = {
      ...this.sourceEnumerations.claude,
      sessions: walk.parents.filter((session) => session.agent === 'claude'),
    };
    return this.walkedSessions(scope.roots, workspaceFolders, folderPrint, true, enumeration, parts, heldClaude);
  }

  private walkedSessions(
    roots: string[],
    workspaceFolders: string[],
    folderPrint: string,
    deferHumanPrompts: boolean,
    codexEnumeration?: SourceEnumeration,
    parts?: CatalogEnumerationParts,
    // The last walk's Claude listing. With it, this call reads no Claude source and keeps the held Claude rows and their admission.
    heldClaude?: SourceEnumeration & { sessions: SessionFile[] },
    // The Claude half of this walk, read in slices. A walk that scope moved under reads the Claude sources here instead.
    slicedClaude?: ClaudeWalk,
  ): SessionFile[] {
    const time: ListingTimer = parts?.time ?? ((_part, run) => run());
    const codexRevision = this.codexMetas.revision;
    const inRoots = folderMatcher(roots);
    const collides = this.collidingSources();
    const countCollisionRead = () => this.performanceCounters?.recordWork('openingsRead:collisions');
    const claudeWalk = slicedClaude?.folderPrint === folderPrint ? slicedClaude : undefined;
    const watching = slicedClaude?.watching ?? this.watching;
    const physicalContext = {
      domain: 'physical' as const,
      scope: JSON.stringify(roots),
      revision: String(this.coverageRevision),
    };
    const qualifiedCodexStats = new Map<string, ReturnType<typeof readRolloutStat>>();
    const openings: ClaudeOpenings = claudeWalk?.openings ?? {
      observations: [],
      unavailable: new Set(heldClaude ? this.claudeWalkOpeningUnavailable : []),
    };
    const claudeListing =
      heldClaude ??
      claudeWalk?.listing ??
      enumerateSessionFilesFor(
        projectsRoot(),
        roots,
        this.claudeOpeningReader(inRoots, openings, time),
        workspaceFolders,
        time,
      );
    const sourceObservations: SessionCollisionObservation[] = openings.observations.map((observation) => ({
      ...physicalContext,
      ...observation,
    }));
    const claudeOpeningUnavailable = openings.unavailable.size > 0;
    this.claudeWalkOpeningUnavailable = openings.unavailable;
    const claude = claudeListing.sessions;
    const countCodexOpeningRead = () => this.performanceCounters?.recordWork('openingsRead:codex');
    // A hidden panel ignores watcher events, so a walk then stats every rollout and holds none.
    const listing = codexSessionFiles(
      codexSessionsRoot(),
      roots,
      (file, stat, inFolders) => {
        if (isCompressedRollout(file)) return null;
        if (collides('codex', file)) {
          const qualified = time('openings:collisions', () => {
            const opening = readQualifiedCodexOpening(file, countCollisionRead);
            if (!opening) return null;
            const source: SessionFile = {
              agent: 'codex',
              file,
              sessionId: opening.value.sessionId!,
              cwd: opening.value.cwd!,
              ...opening.revision,
            };
            this.codexMetas.install(file, opening.value);
            this.codexStats.delete(file);
            sourceObservations.push({
              ...physicalContext,
              source,
              excluded: !inRoots(source.cwd!),
              hidden: isHiddenThread(opening.value),
            });
            qualifiedCodexStats.set(file, { ...opening.revision, isFile: true });
            return opening.value;
          });
          if (qualified) return qualified;
        }
        return this.codexMetas.listingOpening(file, stat, inFolders, countCodexOpeningRead, (lookup) =>
          time('openings:codex', lookup),
        );
      },
      (file) =>
        time(
          'stats',
          () =>
            qualifiedCodexStats.get(file) ??
            (watching ? this.codexStats.get(file, this.codexMetas.savedOpening(file)) : readRolloutStat(file)),
        ),
      undefined,
      codexEnumeration,
      (file) => this.codexMetas.openingGap(file),
    );
    if (!heldClaude) {
      const census =
        claudeWalk?.census ??
        enumerateClaudeChildSources(
          [...claude, ...this.claudeChildren],
          time,
          () => this.performanceCounters?.recordWork('openingsRead:children'),
          this.walkedChildSources,
          this.savedChildOpenings,
        );
      // A new working directory is the change to save. An append moves only the stat and waits for another save.
      const heldOpenings =
        this.savedChildOpenings ?? new Map((this.walkedChildSources ?? []).map((row) => [row.file, row]));
      if (census.sessions.some((row) => row.cwd && heldOpenings.get(row.file)?.cwd !== row.cwd))
        this.claudeOpeningsMoved = true;
      this.savedChildOpenings = null;
      this.walkedChildSources = census.sessions;
      claudeListing.files = [...claudeListing.files, ...census.files];
      claudeListing.directories = [...(claudeListing.directories ?? []), ...(census.directories ?? [])];
      claudeListing.uncertain = [...claudeListing.uncertain, ...census.uncertain];
      if (census.status !== 'complete') claudeListing.status = 'incomplete';
      for (const source of census.sessions)
        if (source.cwd)
          sourceObservations.push({
            ...physicalContext,
            source,
            excluded: !inRoots(source.cwd),
          });
    }
    if (this.claudeOpeningsMoved) {
      this.claudeOpeningsMoved = false;
      this.derivedCacheCheckpointState.markChanged();
    }
    const childSources = (this.walkedChildSources ?? []).filter((source) => !source.cwd || inRoots(source.cwd));
    this.sourceEnumerations = { claude: claudeListing, codex: listing.enumeration };
    this.codexListingPhysical =
      codexEnumeration === undefined || !!this.physicalCodexEnumerations?.has(codexEnumeration);
    this.codexListingSeeded =
      slicedClaude?.seeded ?? (codexEnumeration !== undefined && codexEnumeration === this.codexColdPass?.listing);
    this.noteCompressedRollouts(listing.enumeration.compressed ?? [], listing.enumeration);
    // Only a cached file that the walk missed needs this, so a refresh with none builds no path sets.
    let physical: SessionCoverage | undefined;
    const absent = (file: string) => {
      if (!isInside(file, [codexSessionsRoot()])) return false;
      physical ??= {
        ...listing.enumeration,
        ...physicalContext,
        paths: new Set(listing.enumeration.files.map(normalizeFsPath)),
        directoryPaths: listing.enumeration.directories
          ? new Set(listing.enumeration.directories.map((directory) => normalizeFsPath(directory).replace(/\/$/, '')))
          : undefined,
      };
      return sessionPresence(physical, physicalContext, { file }) === 'absent';
    };
    for (const file of staleMetas(this.codexStats.keys(), listing.walked, listing.enumeration, absent)) {
      this.codexStats.delete(file);
    }
    // Trim opening metadata against every walked rollout, including files excluded from the session list.
    for (const file of staleMetas(this.codexMetas.keys(), listing.walked, listing.enumeration, absent)) {
      if (this.adoptionsUnsettled.has(file)) continue;
      this.codexMetas.delete(file);
    }
    // Opening reads can finish before an incomplete walk visits their paths.
    this.codexOpenings?.setWalk(
      listing.enumeration.status === 'complete'
        ? [...listing.walked, ...this.adoptionsUnsettled.keys()]
        : [...new Set([...listing.walked, ...this.codexMetas.keys()])],
    );
    if (this.codexMetas.revision !== codexRevision) {
      this.derivedCacheCheckpointState.markChanged(true);
    }
    this.enumeratedSpendSources =
      heldClaude && this.enumeratedSpendSources
        ? { ...this.enumeratedSpendSources, codex: listing.sources, children: listing.subagents }
        : {
            claude: claudeWalk?.spendSources ?? discoverClaudeSessionSpendSources(claude, this.subagentDirectories),
            codex: listing.sources,
            children: listing.subagents,
          };
    const compressedRows = this.compressedRowsOf(listing, inRoots);
    const codex = compressedRows.length
      ? [...listing.sessions, ...compressedRows].sort((a, b) => b.mtimeMs - a.mtimeMs)
      : listing.sessions;
    this.claudeParents = discoveryParentsOf([...claude, ...codex]);
    this.walkedClaude = claude.map((s) => s.file);
    // Exclude Claude peer wakes and commands answered by the CLI before catalog publication.
    const listed = deferHumanPrompts ? claude : claude.filter((s) => this.hasHumanPrompt(s, true));
    // Each arm that lowers admission counts once for this walk, with the number of its sources.
    const admissionGaps: [string, number][] = [
      [
        'codexEnumeration',
        listing.enumeration.status === 'complete' ? 0 : Math.max(1, listing.enumeration.uncertain.length),
      ],
      ['codexRefused', listing.admissionGaps.refused ?? 0],
      ['codexPastBound', listing.admissionGaps.pastBound ?? 0],
      ['codexStat', listing.admissionGaps.stat ?? 0],
      ['claudeOpeningUnavailable', openings.unavailable.size],
    ];
    for (const [arm, sources] of admissionGaps)
      if (sources > 0) this.performanceCounters?.recordWork(`admissionGap:${arm}`, sources);
    this.enumeratedAdmissionComplete =
      !claudeOpeningUnavailable &&
      listing.admission === 'complete' &&
      (deferHumanPrompts ||
        claude.every((source) => {
          const scan = this.humanScans.get(source.file);
          return scan?.found || scan?.complete === true;
        }));
    if (!heldClaude) this.subagentDirectories.sweep();
    // Order the catalog by recorded activity before initializing stable session-list placement.
    const walked = new Set([
      ...listing.walked,
      ...claude.map((session) => session.file),
      ...this.claudeChildren.map((session) => session.file),
    ]);
    // Defer title pruning until discovery supplies Claude child transcripts. Earlier walks cannot establish their absence.
    if (this.claudeChildrenDiscovered && this.pruneDerivedTitles(walked)) {
      this.derivedCacheCheckpointState.markChanged();
    }
    const walkedSessions = orderSessionCatalog([...listed, ...this.claudeChildren, ...codex], (session) =>
      this.activityFor(session),
    );
    this.enumeratedMembers = new Set();
    const enumeratedSources = sessionPageSources([...claude, ...childSources, ...codex]);
    this.enumeratedCollisions = reconcileSessionCollisions(
      enumeratedSources,
      this.enumeratedCollisions,
      physicalContext,
      this.sourceEnumerations,
      sourceObservations,
    );
    this.enumeratedAmbiguousIds = new Set(this.enumeratedCollisions.sources.map((source) => source.sessionId));
    for (const entry of enumeratedSources) {
      if (!this.enumeratedAmbiguousIds.has(entry.session.sessionId))
        this.enumeratedMembers.add(sessionCoverageMember(entry.session));
    }
    const acceptedCoverage = this.membershipCoverage;
    if (acceptedCoverage?.scope === JSON.stringify(roots)) {
      const unchanged =
        acceptedCoverage.status === 'complete' &&
        this.sourceEnumerations.claude.status === 'complete' &&
        this.sourceEnumerations.codex.status === 'complete' &&
        this.enumeratedAdmissionComplete &&
        this.enumeratedAmbiguousIds.size === 0 &&
        sessionCatalogMembership(acceptedCoverage.scope, walkedSessions) ===
          sessionCatalogMembership(acceptedCoverage.scope, this.authoritativeCatalog ?? []);
      this.membershipCoverage = {
        ...acceptedCoverage,
        status: unchanged ? 'complete' : 'incomplete',
        members: unchanged
          ? acceptedCoverage.members
          : new Set([...(acceptedCoverage.members ?? [])].filter((member) => this.enumeratedMembers!.has(member))),
      };
    }
    this.catalogWalk = {
      generation: (this.catalogWalk?.generation ?? 0) + 1,
      startedAt: slicedClaude?.startedAt ?? this.catalogWalkPendingAt ?? Date.now(),
      pendingSince: null,
    };
    this.catalogWalkPendingAt = null;
    this.walkedCatalog = { scope: JSON.stringify(roots), sessions: walkedSessions, parents: this.claudeParents };
    if (heldClaude) {
      // The walked rows list every Claude parent, and the held catalog lists only the parents that prompt admission kept.
      const held = orderSessionCatalog(
        [...(this.catalog?.sessions ?? []).filter((session) => session.agent !== 'codex'), ...codex],
        (session) => this.activityFor(session),
      );
      this.catalog = { folders: folderPrint, sessions: held };
      this.catalogWalked = true;
      this.performanceCounters?.recordWork('catalogWalk');
      this.performanceCounters?.recordWork('codexRelist');
      this.noteCompressedRowsGauge(held);
      return held;
    }
    this.noteCompressedRowsGauge(walkedSessions);
    this.catalog = { folders: folderPrint, sessions: walkedSessions };
    this.catalogWalked = true;
    this.performanceCounters?.recordWork('catalogWalk');
    return walkedSessions;
  }

  // Catalog membership selects dispatch edges consistently for headings, spend sources, and refresh keys.
  private updateSessionSpendSources(codex: SessionFile[], sessions: readonly SessionFile[]): void {
    this.savedRowSources = null;
    const revision = this.sessionSpendSourceIndex.revision;
    this.sessionSpendSources = this.sessionSpendSourceIndex.update(
      this.claudeSpendSources,
      this.claudeChildren,
      // The spend sources hold plain names only, so a compressed row reads the spend record of its plain path.
      codex.map((session) =>
        isCompressedRollout(session.file) ? { ...session, file: session.file.replace(/\.zst$/, '') } : session,
      ),
      this.codexSubagents,
      this.subagentDirectories,
      this.dispatchEdges(sessions),
    );
    const invalidated = invalidateClaudeCostSupplements(this.projectSpendFiles, this.sessionSpendSources);
    const invalidatedVisible = invalidateClaudeCostSupplements(this.projectSpendVisibleFiles, this.sessionSpendSources);
    if (
      invalidated.some((file, at) => file !== this.projectSpendFiles[at]) ||
      invalidatedVisible.some((file, at) => file !== this.projectSpendVisibleFiles[at])
    ) {
      this.spendIntegrity?.promote(
        invalidated.filter((file, at) => file !== this.projectSpendFiles[at]).map((file) => normalizeFsPath(file.file)),
      );
      for (const [before, after] of [
        [this.projectSpendFiles, invalidated],
        [this.projectSpendVisibleFiles, invalidatedVisible],
      ]) {
        after.forEach((record, at) => {
          const checked = this.spendChecks?.get(before[at]);
          if (checked !== undefined) this.spendChecks.set(record, checked);
        });
      }
      this.projectSpendFiles = invalidated;
      this.projectSpendVisibleFiles = invalidatedVisible;
      this.projectSpendCostQueue = null;
      this.projectSpendRevision++;
      this.invalidateProjectSpendSnapshot();
      this.scheduleProjectSpendSave();
    }
    if (this.sessionSpendSourceIndex.revision !== revision) {
      this.projectSpendRevision++;
      this.invalidateProjectSpendSnapshot();
      this.postDispatchedCostsIfMoved('spendSources');
    }
  }

  // The host set of compressed rollouts, when the current worker has not answered a request that carried this revision.
  private compressedRolloutsToSend(): { compressed?: string[]; compressedStores?: CompressedStorePaths } {
    const stores = this.compressedStorePaths();
    if (!stores) return {};
    const worker = this.progressiveWorker.currentThreadId ?? null;
    const sent = this.compressedRolloutsSent;
    if (sent && sent.worker === worker && sent.revision === this.compressedRolloutsRevision) return {};
    return { compressed: [...this.compressedRollouts], compressedStores: stores };
  }

  // The worker answered the request that carried the list. A superseded or cancelled request keeps the list unsent.
  private markCompressedRolloutsSent(revision: number): void {
    this.compressedRolloutsSent = { worker: this.progressiveWorker.currentThreadId ?? null, revision };
  }

  private async prepareClaudeChildren(
    generation: number,
    signal: AbortSignal,
    humanPromptWork: DiscoveryWork = { bytes: 0, sources: 0, reads: 0, unknown: new Set<string>() },
    continuation = false,
  ): Promise<boolean> {
    if (!signal.aborted && generation === this.refreshGeneration) {
      this.sessionQueryDiscoveryPending = true;
      this.publishSessionQueryContext();
    }
    const requestOrder = (this.discoveryRequestSequence = (this.discoveryRequestSequence ?? 0) + 1);
    if (
      !compatibleDiscovery(this.discoveryCheckpoint, CLAUDE_CHILD_REFERENCE_PARSER_VERSION, this.repositoryScopeRoots)
    ) {
      this.discoveryCheckpoint = undefined;
      this.discoveryCompleted = undefined;
    }
    const spendSources = this.discoveryCheckpoint?.spendSources ?? this.enumeratedSpendSources;
    const acknowledge = (result: import('./progressiveworker').ProgressiveResult): boolean => {
      const progress = result.value;
      if (progress.kind === 'discovery-status') {
        if (signal.aborted || result.generation !== this.refreshGeneration) return false;
        const scope = JSON.stringify(this.repositoryScopeRoots);
        if (this.loadingLine.held(scope)) return true;
        const { completed, known } = progress;
        this.loadingLine.present(
          'discovery progress',
          { generation: result.generation, complete: false, completed, known },
          scope,
          () => ({ reason: 'discovery pending' }),
        );
        void this.post({
          type: 'startupProgress',
          generation: result.generation,
          epoch: String(generation),
          sequence: (this.startupProgressSequence = (this.startupProgressSequence ?? 0) + 1),
          completed,
          known,
        }).catch(() => {});
        return true;
      }
      if (
        progress.kind !== 'claude-children' &&
        progress.kind !== 'claude-children-progress' &&
        progress.kind !== 'claude-children-delta'
      )
        return false;
      const delta = progress.kind === 'claude-children-delta' ? progress : undefined;
      const heldCheckpoint = this.discoveryCheckpoint;
      const checkpoint = progress.checkpoint ?? (delta?.epoch === heldCheckpoint?.epoch ? heldCheckpoint : undefined);
      if (
        delta &&
        (!checkpoint ||
          checkpoint.epoch !== delta.epoch ||
          delta.parserVersion !== CLAUDE_CHILD_REFERENCE_PARSER_VERSION)
      )
        return false;
      const sequence = delta?.sequence ?? checkpoint?.sequence ?? 0;
      const scope = JSON.stringify(
        checkpoint?.repositoryRoots ??
          (progress.kind === 'claude-children' ? (progress.scope ?? this.repositoryScopeRoots) : []),
      );
      if (scope !== JSON.stringify(this.repositoryScopeRoots)) return false;
      if (
        checkpoint
          ? !compatibleDiscovery(checkpoint, CLAUDE_CHILD_REFERENCE_PARSER_VERSION, this.repositoryScopeRoots)
          : progress.kind !== 'claude-children' ||
            progress.compatibility !== discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION)
      )
        return false;
      const previous = this.discoveryAcknowledgment;
      if (
        checkpoint &&
        heldCheckpoint &&
        JSON.stringify(heldCheckpoint.repositoryRoots) === scope &&
        checkpoint?.epoch === heldCheckpoint.epoch &&
        sequence < heldCheckpoint.sequence
      )
        return false;
      if (previous?.scope === scope) {
        if (checkpoint?.epoch === previous.epoch) {
          if (sequence < previous.sequence) return false;
        } else if (result.generation < previous.generation || requestOrder < previous.request) return false;
      }
      if (!checkpoint && (signal.aborted || result.generation !== this.refreshGeneration)) return false;
      const sameScope =
        (!previous || previous.scope === scope) &&
        (!heldCheckpoint || JSON.stringify(heldCheckpoint.repositoryRoots) === scope);
      const acknowledged = sameScope
        ? this.claudeChildReferenceEntries
        : new Map<string, ClaudeChildReferenceCacheEntry>();
      for (const [file, entry] of progress.referenceEntries) {
        if (entry.parserVersion !== CLAUDE_CHILD_REFERENCE_PARSER_VERSION) return false;
        const held = acknowledged.get(file);
        const sameSource =
          held?.parserVersion === entry.parserVersion &&
          held.sessionId === entry.sessionId &&
          held.source === entry.source &&
          held.childTranscript === entry.childTranscript;
        if (
          sameSource &&
          ((entry.sourceGeneration ?? 0) < (held.sourceGeneration ?? 0) ||
            ((entry.sourceGeneration ?? 0) === (held.sourceGeneration ?? 0) &&
              (entry.sequence ?? entry.claudeCursor?.sequence ?? 0) <
                (held.sequence ?? held.claudeCursor?.sequence ?? 0)))
        )
          return false;
      }
      for (const [file, entry] of progress.referenceEntries) acknowledged.set(file, entry);
      this.claudeChildReferenceEntries = acknowledged;
      this.relationshipRejections = this.relationshipRejections?.filter((file) => !acknowledged.has(file));
      this.discoveryAcknowledgment = {
        scope,
        request: requestOrder,
        epoch: checkpoint?.epoch,
        sequence,
        generation: Math.max(result.generation, previous?.scope === scope ? previous.generation : 0),
      };
      if (progress.charges) {
        this.discoveryObservation = {
          hostRequest: requestOrder,
          generation: result.generation,
          sequence,
          receivedAt: performance.now(),
          charges: { ...progress.charges },
        };
      }
      if (checkpoint && spendSources) checkpoint.spendSources = spendSources;
      if (delta && checkpoint) {
        const completed =
          checkpoint === heldCheckpoint && this.discoveryCompleted
            ? this.discoveryCompleted
            : new Set(checkpoint.completed);
        for (const [file, complete] of delta.completed) {
          if (complete && !completed.has(file)) {
            completed.add(file);
            checkpoint.completed.push(file);
          } else if (!complete && completed.delete(file)) {
            checkpoint.completed.splice(checkpoint.completed.indexOf(file), 1);
          }
        }
        checkpoint.sequence = sequence;
        checkpoint.position = delta.position;
        checkpoint.protectedFile = delta.protectedFile;
        this.discoveryCompleted = completed;
      } else this.discoveryCompleted = undefined;
      this.discoveryCheckpoint = progress.kind !== 'claude-children' ? checkpoint : undefined;
      this.derivedCacheCheckpointState.markChanged();
      if (!signal.aborted && result.generation === this.refreshGeneration && checkpoint) {
        // Every accepted checkpoint is kept, so a post the throttle skips cannot leave an older count on screen.
        this.startupSourceCheckpoint = { scope: JSON.stringify(this.repositoryScopeRoots), checkpoint };
      }
      if (
        !signal.aborted &&
        result.generation === this.refreshGeneration &&
        Date.now() - (this.startupProgressAt ?? 0) >= 250 &&
        checkpoint
      ) {
        this.startupProgressAt = Date.now();
        const scope = JSON.stringify(this.repositoryScopeRoots);
        const failed = this.unresolvedLoadingFailure(result.generation);
        // A complete reply that asks for no further pass leaves the list to the render, so its post names the reply, not a pending pass.
        const settled =
          progress.kind === 'claude-children' && (!progress.continuation || progress.membershipSettled === true);
        const blocker = (): SessionLoadingBlocker => ({
          reason: failed ? 'failure' : settled ? 'discovery complete' : 'discovery pending',
        });
        if (this.loadingLine.held(scope)) {
          // A held line posts no discovery progress. The source count is read only for a log line.
          this.loadingLine.withhold(
            'discovery progress',
            () => ({ generation: result.generation, complete: false, ...this.sourceCountOf(checkpoint) }),
            scope,
            blocker,
          );
        } else {
          const { completed, known } = this.sourceCountOf(checkpoint);
          this.loadingLine.present(
            'discovery progress',
            { generation: result.generation, complete: false, completed, known, ...(failed ? { failed: true } : {}) },
            scope,
            blocker,
          );
          this.publishSessionQueryContext();
          void this.post({
            type: 'startupProgress',
            generation: result.generation,
            epoch: String(generation),
            sequence: (this.startupProgressSequence = (this.startupProgressSequence ?? 0) + 1),
            completed,
            known,
            ...(failed ? { failed: true } : {}),
          }).catch(() => {});
        }
      }
      return true;
    };
    const parents = this.claudeParents;
    const childSources = this.walkedChildSources;
    const codexChildren = spendSources?.children ?? this.codexSubagents;
    // The revisions that a new epoch starts from. A later epoch of the same chain keeps its own.
    if (!this.discoveryCheckpoint) {
      this.epochCodexChildren = codexChildren?.length ? await this.unlistedCodexChildren(parents, codexChildren) : [];
      this.epochSidecars = discoverySourceStamps(subagentSidecars(childSources ?? []));
    }
    const compressedList = this.compressedRolloutsToSend();
    const compressedRevision = this.compressedRolloutsRevision;
    // The host keeps the spend sources of its checkpoint, and the worker reads none of them.
    let discovery: import('./progressiveworker').DiscoveryCheckpoint | undefined;
    if (this.discoveryCheckpoint) {
      const { spendSources: _spendSources, ...sent } = this.discoveryCheckpoint;
      discovery = sent;
    }
    const waitStarted = performance.now();
    const result = await this.progressiveWorker
      .run(
        {
          kind: 'claude-children',
          codexChildren,
          parents,
          repositoryRoots: this.repositoryScopeRoots,
          referenceEntries: [...this.claudeChildReferenceEntries],
          relationshipRejections: this.relationshipRejections,
          discovery,
          // A refresh waits on its own request before it renders. A continuation keeps its receipt slices in one request until
          // the host accepts its first catalog.
          ...(!continuation || !this.authoritativeCatalog ? { sliceReply: true as const } : {}),
          ...compressedList,
        },
        generation,
        signal,
        acknowledge,
      )
      .catch(() => null);
    humanPromptWork.discoveryWaitMs = (humanPromptWork.discoveryWaitMs ?? 0) + performance.now() - waitStarted;
    const answeringWorker = this.progressiveWorker.currentThreadId ?? null;
    if (result && compressedList.compressed) {
      this.markCompressedRolloutsSent(compressedRevision);
      // Any reply that carries the list says how the worker took it. A request that ends another way keeps the list unsent.
      const taken =
        result.value.kind === 'claude-children' ||
        result.value.kind === 'claude-children-progress' ||
        result.value.kind === 'claude-children-delta'
          ? result.value.compressedNames
          : undefined;
      if (taken) this.performanceCounters?.recordWork?.(`compressedNames:${taken}`, compressedList.compressed.length);
    }
    if (!result) {
      if (signal.aborted) this.performanceCounters?.recordDiscoveryAbort?.();
      this.failSessionLoading(generation, signal);
      return false;
    }
    if (!acknowledge(result)) return false;
    const progress = result.value;
    if (
      progress.kind !== 'claude-children' &&
      progress.kind !== 'claude-children-progress' &&
      progress.kind !== 'claude-children-delta'
    )
      return false;
    this.performanceCounters?.recordDiscovery?.(
      progress.charges,
      {
        complete: progress.kind === 'claude-children',
        continuation: progress.continuation,
        membershipSettled: progress.kind === 'claude-children' && progress.membershipSettled === true,
      },
      progress.kind === 'claude-children' ? progress.dispatchRoots : undefined,
    );
    if (signal.aborted || result.generation !== this.refreshGeneration) return false;
    const discoveryWaiting = this.dispatchedDiscoveryWaiting();
    if (progress.kind !== 'claude-children' || !progress.complete) {
      this.dispatchDiscoveryPending = true;
      this.dispatchDiscoveryPendingWriter = 'partialReply';
      this.settledDiscovery = undefined;
      this.publishSessionQueryContext();
      this.discoveryComplete = undefined;
      this.checkpointDerivedCache();
      // Published rows stay the accepted ones while discovery continues. Before a first accepted catalog, the
      // walked rows stay held, so the refresh that sends the next continuation reuses them instead of walking again.
      if (this.catalog) {
        const accepted = this.authoritativeCatalog;
        // A session this panel started joins the accepted rows once its own source qualifies, so its name and recorded
        // responses replace the temporary ones without waiting for unrelated discovery.
        const started = accepted ? this.startedSources(this.catalog.sessions, accepted) : [];
        this.catalog = {
          ...this.catalog,
          sessions: this.withHeldCompressedRows(
            started.length ? [...accepted!, ...started] : (accepted ?? this.catalog.sessions),
          ),
        };
      }
      if (this.dispatchedDiscoveryWaiting() !== discoveryWaiting) this.postDispatchedCostsIfMoved('childrenProgress');
      return this.authoritativeCatalog !== null || this.publishesWalkedRows();
    }
    this.claudeChildReferences = progress.references;
    this.startupHistory?.stage('relationshipsComplete');
    this.dispatchDiscoveryPending = progress.continuation && progress.membershipSettled !== true;
    const membersSettled = !this.dispatchDiscoveryPending;
    if (this.dispatchDiscoveryPending) this.dispatchDiscoveryPendingWriter = 'unsettledReply';
    this.dispatchSpendPending = progress.continuation && progress.membershipSettled === true;
    this.applyDispatchFacts(progress.dispatchFacts ?? []);
    this.claudeChildren = progress.children;
    this.claudeChildrenDiscovered = true;
    if (!this.dispatchDiscoveryPending) {
      // A settled reply verifies the links that the first catalog published from the saved set, and replaces the saved set. A
      // reply under other roots verifies nothing that the catalog published and counts nothing. The published child rows keep
      // their saved parents in the catalog until the next acceptance, so reads keep qualifying them without those parents.
      const cached = this.cachedLinks;
      if (cached && !cached.settled) {
        if (cached.scope === JSON.stringify(this.repositoryScopeRoots)) {
          const stale = changedClaudeChildReferences(cached.references, progress.references);
          if (stale) this.performanceCounters?.recordWork?.('cachedLinks:changed', stale);
        }
        cached.settled = true;
      }
      if (progress.receiptStore !== undefined)
        this.savedLinks = {
          savedAt: Date.now(),
          scope: JSON.stringify(this.repositoryScopeRoots),
          compatibility: discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
          receiptStore: progress.receiptStore,
          references: progress.references,
          children: progress.children,
        };
    }
    const currentFiles = new Set(progress.referenceEntries.map(([file]) => file));
    for (const file of this.claudeChildReferenceEntries.keys())
      if (!currentFiles.has(file)) this.claudeChildReferenceEntries.delete(file);
    const referenced = new Set(
      this.claudeChildReferences
        .filter((reference) => reference.kind !== 'dispatch')
        .map((reference) => reference.file),
    );
    for (const file of this.claudeChildStatWrites.keys()) {
      if (!referenced.has(file)) {
        this.claudeChildStatWrites.delete(file);
      }
    }
    this.claudeChildWork?.retain(referenced);
    const held = this.catalog?.sessions ?? [];
    const discoveryRoots =
      progress.roots ?? held.filter((session) => session.agent !== 'claude' || session.childTranscript !== true);
    // A complete reply returns the parents of its epoch, which an earlier request or a saved checkpoint can have sent.
    // A root that matches a row this request sent at the same size, time, device and inode settles on its complete
    // scan, as that row does in the refresh. Every other root is rechecked.
    const sent = new Map(parents.map((row) => [row.file, row]));
    const listed = (root: SessionFile): boolean => {
      const row = sent.get(root.file);
      return (
        !!row &&
        sameSessionRevision(row, root) &&
        String(row.dev) === String(root.dev) &&
        String(row.ino) === String(root.ino)
      );
    };
    const sizeCurrent = !!progress.roots;
    const admittedRoots = new Set([
      ...(await this.prepareHumanPrompts(
        discoveryRoots.filter(listed),
        sizeCurrent,
        signal,
        humanPromptWork,
        generation,
        undefined,
        'skip',
      )),
      ...(await this.prepareHumanPrompts(
        discoveryRoots.filter((root) => !listed(root)),
        sizeCurrent,
        signal,
        humanPromptWork,
        generation,
      )),
    ]);
    if (signal.aborted || generation !== this.refreshGeneration) {
      // The rows stop reading the saved sources at the first complete reply, even when the host drops the reply.
      this.savedRowSources = null;
      return false;
    }
    const roots = this.withHeldCompressedRows(discoveryRoots.filter((root) => admittedRoots.has(root)));
    if (spendSources) {
      this.claudeSpendSources = spendSources.claude;
      this.codexSpendSources = spendSources.codex;
      this.codexSubagents = spendSources.children;
    }
    const codex = roots.filter((session) => session.agent === 'codex');
    const sessions = orderSessionCatalog([...roots, ...this.claudeChildren], (session) => this.activityFor(session));
    this.discoveryComplete = {
      scope: JSON.stringify(this.repositoryScopeRoots),
      files: new Set(sessions.map((session) => session.file)),
      revisions: new Map(sessions.map((session) => [session.file, { ...session }])),
      settled: membersSettled,
    };
    this.settledDiscovery = undefined;
    this.updateSessionSpendSources(codex, sessions);
    if (membersSettled) {
      // The stats of the files come from the rows that the host held for this reply: the census and walk rows of its request,
      // and the rows that it settled. The derived cache write builds the record from them.
      this.settledSpendSources = {
        scope: JSON.stringify(this.repositoryScopeRoots),
        sources: this.sessionSpendSources,
        rows: [childSources ?? [], parents ?? [], sessions],
        saved: false,
      };
      this.savedSpendSources = undefined;
      this.derivedCacheCheckpointState.markChanged();
    }
    if (this.catalog) {
      this.catalog = { ...this.catalog, sessions };
    }
    if (this.dispatchedDiscoveryWaiting() !== discoveryWaiting) this.postDispatchedCostsIfMoved('childrenComplete');
    const walked = new Set(sessions.map((session) => session.file));
    if (this.pruneDerivedTitles(walked)) {
      this.derivedCacheCheckpointState.markChanged();
    }
    // What later walks compare. The stamps come from stats, so this runs after the rest of the reply applies. The acceptance values
    // are read before the stats.
    const epochCodexChildren = this.epochCodexChildren;
    if (membersSettled && progress.roots && progress.receiptRevision && epochCodexChildren) {
      const receipts = progress.receiptRevision;
      const scope = JSON.stringify(this.repositoryScopeRoots);
      const folders = this.catalog?.folders;
      const worker = answeringWorker;
      const members = discoveryMemberRevisions(
        [...progress.roots, ...(childSources ?? []), ...epochCodexChildren],
        progress.referenceEntries,
      );
      const [sidecars, stamps] = await Promise.all([
        this.epochSidecars,
        discoveryHeldStamps(
          walkStampFiles(progress.roots, childSources, epochCodexChildren),
          progress.referenceEntries,
        ),
      ]);
      if (sidecars && !signal.aborted && generation === this.refreshGeneration)
        this.settledDiscovery = { scope, folders, worker, members, stamps, sidecars, receipts, settledAt: Date.now() };
    }
    return true;
  }

  // The revision of each Codex child that the walk read no row for, such as a background review, because a dispatched spend tree
  // still reads its rollout. A child that a stat cannot reach holds no revision.
  private async unlistedCodexChildren(
    parents: readonly SessionFile[],
    children: readonly CodexSubagentFile[] | undefined,
  ): Promise<Array<{ file: string; size: number; mtimeMs: number; dev?: number | string; ino?: number | string }>> {
    const listed = new Set(parents.map((parent) => normalizeFsPath(parent.file)));
    const unlisted = (children ?? []).filter((child) => !listed.has(normalizeFsPath(child.file)));
    if (!unlisted.length) return [];
    return Promise.all(
      unlisted.map(async ({ file }) => {
        try {
          return { file, ...fileRevisionOf(await fs.promises.stat(file, { bigint: true })) };
        } catch {
          return { file, size: -1, mtimeMs: -1 };
        }
      }),
    );
  }

  // True when this walk matches the compared inputs of the last settled reply: the roots and folders, the worker, each listed
  // source and its exact stamp, each subagent sidecar and the receipt store revision, with nothing outstanding.
  private async walkKeepsDiscovery(held: PanelProvider['settledDiscovery']): Promise<boolean> {
    const DISCOVERY_FULL_PASS_MAX_AGE_MS = 10 * 60_000;
    const refuse = (gate: string): false => {
      this.performanceCounters?.recordWork?.(`discoveryRequest:walkKept:${gate}`);
      return false;
    };
    if (!held) return refuse('noBaseline');
    // A reply can reuse a receipt scan that read the store before the reply settled, so the interval starts at the earlier
    // time. A clock that reads earlier than that start proves no age.
    const age = Date.now() - Math.min(held.settledAt, held.receipts.observedAt);
    if (age < 0 || age > DISCOVERY_FULL_PASS_MAX_AGE_MS) return refuse('age');
    const enumeration = this.sourceEnumerations;
    if (held.scope !== JSON.stringify(this.repositoryScopeRoots)) return refuse('scope');
    if (held.folders !== this.catalog?.folders) return refuse('folders');
    if (held.worker !== (this.progressiveWorker.currentThreadId ?? null)) return refuse('worker');
    if (this.dispatchDiscoveryPending) return refuse('membersPending');
    if (this.dispatchSpendPending) return refuse('spendPending');
    if (this.sessionQueryDiscoveryPending) return refuse('queryPending');
    if (this.discoveryCheckpoint !== undefined) return refuse('checkpoint');
    if (this.codexListingSeeded) return refuse('seededListing');
    if (enumeration?.claude.status !== 'complete' || enumeration.codex.status !== 'complete')
      return refuse('enumeration');
    if (!this.enumeratedAdmissionComplete) return refuse('admission');
    if (this.enumeratedAmbiguousIds?.size) return refuse('ambiguousIds');
    if (this.compressedRolloutsToSend().compressed !== undefined) return refuse('compressedList');
    const unlistedChildren = await this.unlistedCodexChildren(
      this.claudeParents,
      this.enumeratedSpendSources?.children ?? this.codexSubagents,
    );
    const listed = discoveryMemberRevisions([
      ...this.claudeParents,
      ...(this.walkedChildSources ?? []),
      ...unlistedChildren,
    ]);
    if (listed.size !== held.members.size) return refuse('members');
    for (const [file, revision] of listed) if (held.members.get(file) !== revision) return refuse('members');
    const stamps = await discoverySourceStamps(
      walkStampFiles(this.claudeParents, this.walkedChildSources, unlistedChildren),
    );
    for (const [file, stamp] of stamps) if (held.stamps.get(file) !== stamp) return refuse('stamps');
    const sidecars = await discoverySourceStamps(subagentSidecars(this.walkedChildSources ?? []));
    if (sidecars.size !== held.sidecars.size) return refuse('sidecars');
    for (const [file, stamp] of sidecars) if (held.sidecars.get(file) !== stamp) return refuse('sidecars');
    return new DispatchReceipts().storeRevision() === held.receipts.store || refuse('receipts');
  }

  // Whether a partial reply publishes the first catalog from the walked rows, because the activation has no saved links to
  // publish. Child transcripts join when the complete reply arrives. Discovery stays pending, as it does after saved links.
  private publishesWalkedRows(): boolean {
    if (!this.catalog || !this.cachedLinksOffered || this.cachedLinks) return false;
    const rows = this.catalog.sessions.filter((session) => session.childTranscript !== true);
    if (!rows.length) return false;
    this.catalog = { ...this.catalog, sessions: rows };
    return true;
  }

  // The catalog of a first acceptance built from the walked rows and the links that the previous activation saved, or null when
  // the saved set is unusable. A refusal is counted and ends the offer for this activation. `installCachedLinks` takes a usable
  // set at the acceptance, so a refresh that stops before it offers the set again.
  private publishCachedLinks(walked: readonly SessionFile[]): CachedLinksCatalog | null {
    if (this.cachedLinksOffered) return null;
    const refuse = (reason: string): null => {
      this.cachedLinksOffered = true;
      this.performanceCounters.recordWork(`cachedLinks:refused:${reason}`);
      return null;
    };
    const refusal = savedLinksRefusal(
      this.savedLinks,
      this.savedLinksMalformed,
      JSON.stringify(this.repositoryScopeRoots),
      discoveryCompatibility(CLAUDE_CHILD_REFERENCE_PARSER_VERSION),
    );
    if (refusal) return refuse(refusal);
    const saved = this.savedLinks!;
    const parents = new Map((this.claudeParents ?? []).map((source) => [normalizeFsPath(source.file), source]));
    const childSources = new Map(this.walkedChildSources.map((source) => [normalizeFsPath(source.file), source]));
    const sessionIds = new Set([...parents.values(), ...childSources.values()].map((source) => source.sessionId));
    const children: ClaudeChildSessionFile[] = [];
    for (const child of saved.children) {
      const source = childSources.get(normalizeFsPath(child.file));
      if (
        !source?.cwd ||
        source.sessionId !== child.sessionId ||
        String(source.dev) !== String(child.dev) ||
        String(source.ino) !== String(child.ino) ||
        source.size < child.size ||
        source.cwd !== child.cwd ||
        !isInside(source.cwd, this.repositoryScopeRoots)
      )
        return refuse('child');
      if (!sessionIds.has(child.parentSessionId)) return refuse('parent');
      // The row takes the walked revision, so its metadata follows the file.
      children.push({ ...child, size: source.size, mtimeMs: source.mtimeMs });
    }
    for (const reference of saved.references) {
      if (!sessionIds.has(reference.parentSessionId)) return refuse('parent');
      const file = reference.file === null ? null : normalizeFsPath(reference.file);
      if (file !== null && !parents.has(file) && !childSources.has(file)) return refuse('child');
    }
    if (this.receiptStoreIdentity() !== saved.receiptStore) return refuse('store');
    return {
      references: saved.references,
      children,
      sessions: orderSessionCatalog(
        [...walked.filter((session) => session.childTranscript !== true), ...children],
        (session) => this.activityFor(session),
      ),
    };
  }

  // Accepts a first catalog from saved links with discovery pending, so the links supply no absence proof, no read revision and
  // no delivery authority. The verified collections stay empty until the first complete reply.
  private installCachedLinks(published: CachedLinksCatalog, scope: string): void {
    this.cachedLinksOffered = true;
    this.cachedLinks = { scope, references: published.references, children: published.children };
    if (this.catalog) this.catalog = { ...this.catalog, sessions: published.sessions };
    this.dispatchDiscoveryPending = true;
    this.dispatchDiscoveryPendingWriter = 'cachedLinks';
    this.sessionQueryDiscoveryPending = true;
    this.discoveryComplete = undefined;
    this.publishSessionQueryContext();
    this.performanceCounters.recordWork('cachedLinks:published');
  }

  private receiptStoreIdentity(): string {
    return new DispatchReceipts().storeIdentity();
  }

  // Replaces the dispatched facts, and moves the figures revision when a drawn figure changed.
  private applyDispatchFacts(list: readonly DispatchSessionFacts[]): void {
    const facts = new Map(list.map((facts) => [facts.sessionId, facts]));
    const figures = (entries: Map<string, DispatchSessionFacts> | undefined) =>
      [...(entries?.values() ?? [])]
        .map(({ revision: _revision, refreshAt: _refreshAt, spend, ...rendered }) => {
          if (!spend.artifacts) return { ...rendered, spend };
          const { revision: _artifactRevision, ...artifacts } = spend.artifacts;
          return { ...rendered, spend: { ...spend, artifacts } };
        })
        .sort((left, right) => left.sessionId.localeCompare(right.sessionId));
    if (!isDeepStrictEqual(figures(this.dispatchFacts), figures(facts))) {
      this.dispatchFiguresRevision = (this.dispatchFiguresRevision ?? 0) + 1;
    }
    this.dispatchFacts = facts;
  }

  // Reads the dispatched facts of the accepted catalog again while its members are settled. The reply changes no member or
  // relationship, so it starts no discovery epoch. True when a drawn figure moved. A failed request, or a worker that holds
  // no complete reply for the current roots, sends discovery back to a full pass, which reports its own failure.
  private async refineDispatchedSpend(generation: number, signal: AbortSignal): Promise<boolean> {
    const result = await this.progressiveWorker
      .run(
        {
          kind: 'claude-children',
          spendOnly: true,
          codexChildren: this.codexSubagents,
          parents: [],
          repositoryRoots: this.repositoryScopeRoots,
        },
        generation,
        signal,
      )
      .catch(() => 'failed' as const);
    // A cancelled request answers null.
    if (!result) {
      if (signal.aborted) this.performanceCounters?.recordDiscoveryAbort?.();
      return false;
    }
    // A spend-only request always answers with a spend reply.
    const reply =
      result === 'failed'
        ? ({ kind: 'dispatch-spend', held: false } as const)
        : (result.value as Extract<import('./progressiveworker').ProgressiveValue, { kind: 'dispatch-spend' }>);
    if (reply.held)
      this.performanceCounters?.recordDiscovery?.(
        reply.charges,
        { complete: !reply.continuation, continuation: reply.continuation },
        reply.dispatchRoots,
      );
    if (signal.aborted || (result !== 'failed' && result.generation !== this.refreshGeneration)) return false;
    const waiting = this.dispatchedDiscoveryWaiting();
    if (!reply.held) {
      this.dispatchSpendPending = false;
      this.dispatchDiscoveryPending = true;
      this.dispatchDiscoveryPendingWriter = 'spendUnheld';
      this.publishSessionQueryContext();
      return false;
    }
    const revision = this.dispatchFiguresRevision;
    this.dispatchSpendPending = reply.continuation;
    this.applyDispatchFacts(reply.dispatchFacts);
    // Settled facts join the reference rows that the derived cache saves, so a reload reuses them.
    if (reply.savedDispatch.length) {
      const entries = new Map(this.claudeChildReferenceEntries);
      let saved = false;
      for (const [file, dispatch] of reply.savedDispatch) {
        const row = entries.get(file);
        if (!row) continue;
        if (dispatch) entries.set(file, { ...row, dispatch });
        else {
          const { dispatch: _dispatch, ...rest } = row;
          entries.set(file, rest);
        }
        saved = true;
      }
      if (saved) {
        this.claudeChildReferenceEntries = entries;
        this.derivedCacheCheckpointState.markChanged();
        this.checkpointDerivedCache();
      }
    }
    if (this.dispatchedDiscoveryWaiting() !== waiting) this.postDispatchedCostsIfMoved('spendRefined');
    return this.dispatchFiguresRevision !== revision;
  }

  // Walked sources of sessions this panel started and still awaits. Each is the only walked source of its session ID, a member
  // of the walk without a collision, with a supported file identity, and inside repository scope. A later complete discovery
  // reply either lists such a source among its roots or asks for another pass.
  private startedSources(walked: readonly SessionFile[], accepted: readonly SessionFile[]): SessionFile[] {
    const started: SessionFile[] = [];
    for (const pending of Object.values(this.awaitingSessionRecords)) {
      const source = walked.find((one) => one.sessionId === pending.sessionId);
      if (
        source &&
        source.childTranscript !== true &&
        supportedFileIdentity(source) &&
        (!source.cwd || isInside(source.cwd, this.repositoryScopeRoots)) &&
        !this.enumeratedAmbiguousIds?.has(source.sessionId) &&
        this.enumeratedMembers?.has(sessionCoverageMember(source)) &&
        pendingResponseSessionAdmitted(pending, walked) &&
        !accepted.some((one) => one.sessionId === source.sessionId)
      )
        started.push(source);
    }
    return started;
  }

  // The sub-condition that left this acceptance without a session read revision, checked in the order the revision rule reads them.
  private acceptedUnsettledCause(
    catalog: readonly SessionFile[],
    answered: ReadonlyMap<string, SessionFile>,
  ): AcceptedUnsettledCause {
    if (this.dispatchDiscoveryPending) return 'pendingSet';
    if (this.membershipCoverage?.status !== 'complete') return this.membershipCoverageGap ?? 'enumeration';
    return sessionDiscoveryMismatch(catalog, answered) === 'identity' ? 'identityMismatch' : 'sizeMismatch';
  }

  // True when this acceptance asks for another full pass. A settled reply leaves coverage gaps for the next walk, and a spend
  // tail for its spend-only passes. An identity mismatch asks for one pass: the reply and the catalog named different files,
  // and a further reply cannot answer a membership that stays the same.
  private acceptedUnsettledRequestsPass(
    cause: AcceptedUnsettledCause,
    settled: boolean,
    catalog: readonly SessionFile[],
    scope: string,
  ): boolean {
    if (!settled || cause === 'pendingSet') return true;
    if (cause !== 'identityMismatch') return false;
    const membership = crypto.createHash('sha256').update(sessionCatalogMembership(scope, catalog)).digest('hex');
    if (membership === this.identityRearmMembership) return false;
    this.identityRearmMembership = membership;
    return true;
  }

  // Whether membership coverage lists this source as a member of the catalog. A caller that holds the source's member key passes it.
  private coveredMember(source: SessionFile, member?: string): boolean {
    return (
      !this.enumeratedAmbiguousIds?.has(source.sessionId) &&
      (this.enumeratedMembers?.has(member ?? sessionCoverageMember(source)) ||
        (source.childTranscript === true && !this.dispatchDiscoveryPending))
    );
  }

  private acceptSessionCoverage(current: SessionFile[], scope: string): SessionFile[] {
    const revision = String((this.coverageRevision = (this.coverageRevision ?? 0) + 1));
    const enumeration = this.sourceEnumerations;
    const enumerated =
      !!enumeration && enumeration.claude.status === 'complete' && enumeration.codex.status === 'complete';
    let complete = enumerated && this.enumeratedAdmissionComplete && !this.dispatchDiscoveryPending;
    this.membershipCoverageGap = !enumerated
      ? 'enumeration'
      : !this.enumeratedAdmissionComplete
        ? 'admission'
        : this.dispatchDiscoveryPending
          ? 'pendingSet'
          : undefined;
    // The member key of each source, computed once in this call. A source that both lists hold is the same object.
    const memberKeys = new Map<SessionFile, string>();
    const memberOf = (source: SessionFile): string => {
      let member = memberKeys.get(source);
      if (member === undefined) memberKeys.set(source, (member = sessionCoverageMember(source)));
      return member;
    };
    const members = new Set(current.filter((source) => this.coveredMember(source, memberOf(source))).map(memberOf));
    this.membershipCoverage = {
      domain: 'admitted',
      scope,
      revision,
      status: complete ? 'complete' : 'incomplete',
      files: current.map((source) => source.file),
      uncertain: [],
      members,
    };
    if (enumeration) {
      this.physicalCoverage = {
        claude: {
          ...enumeration.claude,
          domain: 'physical',
          scope,
          revision,
          files: [...enumeration.claude.files, ...(this.claudeChildren ?? []).map((source) => source.file)],
          uncertain: [
            ...enumeration.claude.uncertain,
            ...(!this.claudeChildrenDiscovered || this.dispatchDiscoveryPending ? [projectsRoot()] : []),
          ],
        },
        codex: { ...enumeration.codex, domain: 'physical', scope, revision },
      };
    }
    if (this.physicalCoverage) {
      for (const fact of Object.values(this.physicalCoverage)) {
        fact.paths = new Set(fact.files.map(normalizeFsPath));
        if (fact.directories)
          fact.directoryPaths = new Set(
            fact.directories.map((directory) => normalizeFsPath(directory).replace(/\/$/, '')),
          );
      }
    }
    const currentMembers = new Set(current.map(memberOf));
    const physical: PhysicalMembershipHeld = {};
    if (
      complete &&
      this.authoritativeCatalogScope === scope &&
      (this.authoritativeCatalog ?? []).some(
        (source) =>
          source.childTranscript === true &&
          !currentMembers.has(memberOf(source)) &&
          this.physicalMembershipOf(source.file, physical) === 'unknown',
      )
    ) {
      complete = false;
      this.membershipCoverage.status = 'incomplete';
      this.membershipCoverageGap = 'unknownChild';
    }
    // The acceptance after a settled reply drops each child row that only the saved links published.
    const unverified =
      this.cachedLinks?.settled && this.cachedLinks.scope === scope
        ? new Set(this.cachedLinks.children.map((child) => normalizeFsPath(child.file)))
        : undefined;
    if (this.cachedLinks?.settled) this.cachedLinks = undefined;
    if (complete || this.authoritativeCatalogScope !== scope) return current;
    return [
      ...current,
      ...(this.authoritativeCatalog ?? []).filter(
        (source) =>
          !currentMembers.has(memberOf(source)) &&
          !unverified?.has(normalizeFsPath(source.file)) &&
          this.physicalMembershipOf(source.file, physical) !== 'absent',
      ),
    ];
  }

  // The source that a read qualifies. Until a complete reply lists a child row with the same parent, a child row that the saved
  // links published reads without that parent, so its own opening must name its identity.
  private readSource(source: SessionFile): SessionFile {
    const cached = this.cachedLinks;
    if (!cached || source.childTranscript !== true || !('parentSessionId' in source)) return source;
    const file = normalizeFsPath(source.file);
    if (!cached.children.some((child) => normalizeFsPath(child.file) === file)) return source;
    const parent = (source as ClaudeChildSessionFile).parentSessionId;
    if (this.claudeChildren.some((child) => child.parentSessionId === parent && normalizeFsPath(child.file) === file))
      return source;
    const { parentSessionId: _parent, ...own } = source as ClaudeChildSessionFile;
    return own;
  }

  private membershipOf(
    sessionId: string,
    agent?: SessionFile['agent'],
    file?: string,
  ): import('./sessioncoverage').SessionPresence {
    const scope = JSON.stringify(this.repositoryScopeRoots ?? []);
    if (!this.repositoryScopeReady || this.enumeratedAmbiguousIds?.has(sessionId)) return 'unknown';
    const matches = (this.authoritativeCatalog ?? []).filter(
      (source) =>
        source.sessionId === sessionId && (!agent || source.agent === agent) && (!file || source.file === file),
    );
    if (matches.length === 1 && matches[0].cwd && !isInside(matches[0].cwd, this.repositoryScopeRoots)) return 'absent';
    if (this.authoritativeCatalogScope !== scope) return 'unknown';
    return sessionPresence(
      this.membershipCoverage,
      { domain: 'admitted', scope, revision: String(this.coverageRevision) },
      { sessionId, agent, file },
      this.authoritativeCatalog ?? [],
    );
  }

  // A caller that checks many files in one synchronous run passes one `held` object to every call. The scope text and each
  // source root are then computed once for that run. Coverage, readiness and the coverage revision are read on every call.
  private physicalMembershipOf(
    file: string,
    held: PhysicalMembershipHeld = {},
  ): import('./sessioncoverage').SessionPresence {
    const scope = (held.scope ??= JSON.stringify(this.repositoryScopeRoots ?? []));
    const context = { domain: 'physical' as const, scope, revision: String(this.coverageRevision) };
    const facts = this.physicalCoverage;
    if (!this.repositoryScopeReady || !facts) return 'unknown';
    if (isInside(file, (held.claude ??= [projectsRoot()]))) return sessionPresence(facts.claude, context, { file });
    if (isInside(file, (held.codex ??= [codexSessionsRoot()]))) return sessionPresence(facts.codex, context, { file });
    return 'unknown';
  }

  // Drop cached source facts only when physical coverage proves the source absent.
  // True when saved rows were dropped, so the caller marks the cache for its next save.
  private pruneDerivedTitles(listed: ReadonlySet<string>, physical: PhysicalMembershipHeld = {}): boolean {
    let dropped = this.commitRepositories.prune(
      (file) => !listed.has(file) && this.physicalMembershipOf(file, physical) === 'absent',
    );
    for (const held of [this.titles, this.carriedNames]) {
      for (const file of held.keys()) {
        // A plain path stays while the adoption of its twin is unsettled.
        if (
          !listed.has(file) &&
          !this.adoptionsUnsettled?.has(file) &&
          this.physicalMembershipOf(file, physical) === 'absent'
        ) {
          held.delete(file);
          dropped = true;
        }
      }
    }
    return dropped;
  }

  // Admission finishes before publication. Read and source allowances span the entire refresh.
  // `settled` says what to do with a session whose complete scan found a prompt at the revision the catalog
  // holds now. A catalog refresh skips the sessions whose listed revision did not move, after a walk or with
  // the held catalog. A walked row carries the size, time, device and inode of the stat that listed it.
  // Discovery roots skip the same way when the discovery request sent the same row. A selected-only refresh, the
  // relist after a replaced file, and every other discovery root recheck every file. In `skip` mode, a file whose complete
  // scan found no prompt gets one file check while the file is at the revision of that scan and the scan reached its end.
  // Such a file counts in no `work.checks` and joins `work.promptless`. Any other such file gets the full check.
  private async prepareHumanPrompts(
    sessions: SessionFile[],
    sizeCurrent: boolean,
    signal: AbortSignal,
    work: {
      bytes: number;
      sources: number;
      reads: number;
      checks?: number;
      promptless?: PromptlessFile[];
      unknown: Set<string>;
    } = {
      bytes: 0,
      sources: 0,
      reads: 0,
      unknown: new Set<string>(),
    },
    generation = this.refreshGeneration,
    selectionGeneration?: number,
    settled: 'recheck' | 'skip' = 'recheck',
  ): Promise<SessionFile[]> {
    const currentRefresh = () =>
      !signal.aborted &&
      generation === this.refreshGeneration &&
      (selectionGeneration === undefined || selectionGeneration === this.selectionGeneration);
    // Each arm that lowers admission counts once for this pass, with the number of its sources.
    let gaps: Map<string, number> | undefined;
    const lower = (arm: string, file: string) => {
      this.enumeratedAdmissionComplete = false;
      work.unknown.add(file);
      gaps ??= new Map();
      gaps.set(arm, (gaps.get(arm) ?? 0) + 1);
    };
    const finish = (admitted: SessionFile[]): SessionFile[] => {
      for (const [arm, sources] of gaps ?? []) this.performanceCounters?.recordWork(`admissionGap:${arm}`, sources);
      return admitted;
    };
    const admitted: SessionFile[] = [];
    for (const session of sessions) {
      if (!currentRefresh()) return finish([]);
      if (session.agent !== 'claude' || session.childTranscript === true) {
        admitted.push(session);
        continue;
      }
      // The prompt check reads plain transcripts only, so it skips a compressed file without a read.
      if (isCompressedRollout(session.file)) continue;
      // A saved scan serves a row with the same size, modification time, device and inode as the file it read.
      // A saved scan of another revision is dropped, so the file is scanned again from its start.
      const saved = this.humanScans.has(session.file) ? undefined : this.savedPromptScans?.get(session.file);
      if (saved) {
        this.savedPromptScans.delete(session.file);
        if (
          saved.source &&
          sameSessionRevision(saved.source, session) &&
          session.dev !== undefined &&
          session.ino !== undefined &&
          String(saved.source.dev) === String(session.dev) &&
          String(saved.source.ino) === String(session.ino)
        )
          this.humanScans.set(session.file, saved);
      }
      // The file check's cause: a recheck checks every candidate, and a catalog refresh checks a file whose listed revision
      // moved, whose complete scan found no prompt, or that has no complete scan of the listed revision.
      let cause: 'walk' | 'moved' | 'noPrompt' | 'unscanned' = 'walk';
      if (settled === 'skip') {
        const scan = this.humanScans.get(session.file);
        const held =
          !!scan?.source &&
          sameSessionRevision(scan.source, session) &&
          (scan.source.dev === undefined ||
            session.dev === undefined ||
            String(scan.source.dev) === String(session.dev)) &&
          (scan.source.ino === undefined ||
            session.ino === undefined ||
            String(scan.source.ino) === String(session.ino));
        if (held && scan?.found && scan.complete) {
          this.performanceCounters?.recordWork('humanPromptSettled');
          admitted.push(session);
          continue;
        }
        cause = !held ? (scan?.source ? 'moved' : 'unscanned') : scan?.complete ? 'noPrompt' : 'unscanned';
      }
      if (work.sources >= 32 || work.reads >= 32 || work.bytes >= 256 * 1024) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        work.sources = 0;
        work.reads = 0;
        work.bytes = 0;
        if (!currentRefresh()) return finish([]);
      }
      work.sources++;
      let previous = this.humanScans.get(session.file);
      let revision;
      this.performanceCounters?.recordWork(`humanPromptStat:${cause}`);
      try {
        revision = fileRevisionOf(fs.statSync(session.file, { bigint: true }));
      } catch {
        if (work.checks !== undefined) work.checks++;
        lower('promptStat', session.file);
        continue;
      }
      // A file at the revision of its complete scan without a prompt holds the bytes that the scan read, so a scan of it
      // finds the same answer. A quiet poll compares the file with this revision. A discovery scan that read to a smaller
      // listed size takes the larger revision of its stat, so the bytes after its end still need a scan.
      if (
        cause === 'noPrompt' &&
        previous?.source &&
        previous.bytes === revision.size &&
        String(previous.source.dev) === String(revision.dev) &&
        String(previous.source.ino) === String(revision.ino) &&
        sameSessionRevision(previous.source, revision)
      ) {
        work.promptless?.push({ file: session.file, revision });
        if (promptScanLists(previous)) admitted.push(session);
        continue;
      }
      if (work.checks !== undefined) work.checks++;
      if (
        previous?.source &&
        (previous.source.dev !== revision.dev ||
          previous.source.ino !== revision.ino ||
          previous.source.size > revision.size ||
          (previous.source.size === revision.size && !sameSessionRevision(previous.source, revision)))
      )
        previous = undefined;
      const size = sizeCurrent ? Math.min(session.size, revision.size) : revision.size;
      const steps = humanPromptScanSteps(
        session.file,
        size,
        previous,
        () => 256 * 1024 - work.bytes,
        (scan) => {
          if (currentRefresh()) this.humanScans.set(session.file, { ...scan, source: revision });
        },
      );
      try {
        let step = steps.next();
        while (!step.done) {
          work.bytes += step.value;
          work.reads++;
          if (work.bytes >= 256 * 1024 || work.reads >= 32) {
            await new Promise<void>((resolve) => setImmediate(resolve));
            work.bytes = 0;
            work.sources = 0;
            work.reads = 0;
            if (!currentRefresh()) return finish([]);
          }
          step = steps.next();
        }
        if (work.sources >= 32) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          work.sources = 0;
          work.reads = 0;
          work.bytes = 0;
          if (!currentRefresh()) return finish([]);
        }
        work.sources++;
        this.performanceCounters?.recordWork(`humanPromptStat:${cause}`);
        const current = fileRevisionOf(fs.statSync(session.file, { bigint: true }));
        if (!currentRefresh()) return finish([]);
        if (
          revision.dev !== current.dev ||
          revision.ino !== current.ino ||
          current.size < revision.size ||
          (current.size === revision.size && !sameSessionRevision(revision, current))
        ) {
          this.humanScans.delete(session.file);
          lower('promptChanged', session.file);
          continue;
        }
        const scan = {
          ...step.value,
          source: current,
          complete: step.value.complete && (step.value.found || current.size === revision.size),
        };
        const held = this.humanScans.get(session.file);
        this.humanScans.set(session.file, scan);
        // The derived cache saves complete scans, so a complete scan with another answer or revision changes it.
        if (
          scan.complete &&
          !(
            held?.complete === true &&
            held.found === scan.found &&
            held.source &&
            sameSessionRevision(held.source, current) &&
            String(held.source.dev) === String(current.dev) &&
            String(held.source.ino) === String(current.ino)
          )
        )
          this.derivedCacheCheckpointState?.markChanged();
        if (!scan.found && scan.complete !== true) {
          lower('promptUnfinished', session.file);
          if (current.size > revision.size) continue;
        }
        if (promptScanLists(scan)) admitted.push(session);
      } catch {
        lower('promptRefused', session.file);
      } finally {
        steps.return({ bytes: 0, found: false });
      }
    }
    if (gaps) finish(admitted);
    return admitted;
  }

  // Reuse confirmed admission. Pending and withdrawn commands resume from the retained cursor.
  private hasHumanPrompt(session: SessionFile, sizeCurrent = false): boolean {
    const prev = this.humanScans.get(session.file);
    if (prev?.found && (!sizeCurrent || prev.bytes <= session.size)) {
      return true;
    }
    // Reused catalogs update selected or watcher-named rows alone. Pending evidence needs the current file end.
    let size = session.size;
    if (!sizeCurrent) {
      try {
        size = fs.statSync(session.file).size;
      } catch {
        return false;
      }
    }
    const next = scanForHumanPrompt(session.file, size, prev);
    this.humanScans.set(session.file, next);
    return promptScanLists(next);
  }

  // Selected sessions supply turn cards. Session-list facts come from metadata.
  private shownSessions(all: SessionFile[]): SessionFile[] {
    const showing = new Set(
      [this.showing, ...(this.hostSessions?.values() ?? [])].filter((session): session is string => session !== null),
    );
    return all.filter((session) => showing.has(session.sessionId));
  }

  // Return accepted rail metadata without reading the transcript. Unread files use neutral facts.
  private metaFor(session: SessionFile): DerivedTitleEntry {
    const accepted = this.titleEntryOf(session.file);
    if (session.agent === 'claude' && accepted && sameSessionRevision(accepted, session))
      this.onBackgroundWorkDetected?.(
        session,
        accepted.backgroundCommands ?? accepted.outcome?.backgroundCommands ?? [],
        accepted.outcome?.openChildren ?? [],
      );
    return (
      this.titleEntryOf(session.file) ?? {
        size: -1,
        mtimeMs: -1,
        label: '',
        fullLabel: '',
        activityMs: null,
        agentRun: session.agentRun === true,
        outcome: null,
        stats: null,
      }
    );
  }

  private storeTitleEntry(file: string, entry: DerivedTitleEntry): void {
    const previous = this.titles.get(file);
    this.titles.set(file, entry);
    this.noteChangedSession(file);
    if ((previous?.label ?? '') !== entry.label || (previous?.fullLabel ?? '') !== entry.fullLabel) {
      this.metadataRevision = (this.metadataRevision ?? 0) + 1;
    }
  }

  private async prepareMetadata(sessions: SessionFile[], generation: number, signal: AbortSignal): Promise<boolean> {
    let remaining = INITIAL_RAIL_READ_BYTES;
    for (const session of sessions) {
      if (isCompressedRollout(session.file)) continue;
      const previous = this.titles.get(session.file);
      if (previous && sameSessionRevision(previous, session) && previous.foldedLabel !== undefined) {
        this.observeStoredEntry(session, previous);
        continue;
      }
      const bytes = metadataReadBudget(session);
      if (bytes > remaining) {
        break;
      }
      remaining -= bytes;
      const result = await this.progressiveWorker
        .run(
          {
            kind: 'metadata',
            session,
            opening: session.agent === 'codex' ? this.codexMetas.savedOpening(session.file) : undefined,
          },
          generation,
          signal,
        )
        .catch(() => null);
      const currentRevision = this.revisionOf(session);
      this.noteSessionRead(session, 'metadata', result !== null, generation, signal);
      const grewAfterRead = Boolean(
        result?.revision &&
        result.value.kind === 'metadata' &&
        currentRevision.size > result.revision.size &&
        onlyGrew(result.revision, currentRevision),
      );
      if (
        !result ||
        signal.aborted ||
        generation !== this.refreshGeneration ||
        (!acceptsProgressiveResult(result, this.refreshGeneration, currentRevision) && !grewAfterRead)
      ) {
        if (signal.aborted || generation !== this.refreshGeneration) return false;
        continue;
      }
      if (result.value.kind !== 'metadata' || !result.value.coverage) {
        continue;
      }
      const entry = result.value.entry;
      // Return unused title-head budget after a metadata read so the next session can use it.
      remaining += unreadHeadBytes(session, entry);
      const carried = carryDerivedTitleFacts(previous, entry, session);
      this.storeTitleEntry(session.file, carried);
      if (!previous || shownTitleFacts(previous, session) !== shownTitleFacts(carried, session))
        this.metadataFactsRevision = (this.metadataFactsRevision ?? 0) + 1;
      if (carried.heldStarts) {
        const refreshes = (this.carriedStarts ??= new WeakMap());
        refreshes.set(signal, (refreshes.get(signal) ?? new Map()).set(session.file, carried.heldStarts));
      }
      // The read's own name replaces the one a version bump carried.
      this.carriedNames.delete(session.file);
      this.observeStoredEntry(session, carried);
      this.derivedCacheCheckpointState.markChanged(previous === undefined);
    }
    return true;
  }

  private async prepareRailEnrichment(
    sessions: SessionFile[],
    generation: number,
    signal: AbortSignal,
  ): Promise<{ changed: boolean; stale: string[]; progress: boolean }> {
    let remaining = INITIAL_RAIL_READ_BYTES;
    let changed = false;
    // Whether a stored entry changes a fact that the session list draws, and whether the pass stores any entry.
    let drawn = false;
    let stored = false;
    // Whether the pass stops at its allowance before a session that needs a read.
    let deferred = false;
    // The files whose read the host refused because they moved after the catalog listed them. The follow-up refresh names
    // them, so the held catalog lists their current revisions without a walk or a discovery request.
    const stale: string[] = [];
    let progress = false;
    const store = (session: SessionFile, before: DerivedTitleEntry, after: DerivedTitleEntry) => {
      this.storeTitleEntry(session.file, after);
      this.derivedCacheCheckpointState.markChanged();
      stored = true;
      if (shownTitleFacts(before, session) !== shownTitleFacts(after, session)) drawn = true;
    };
    for (const session of sessions) {
      if (signal.aborted) {
        break;
      }
      const previous = this.titles.get(session.file);
      const needs = previous ? railEnrichmentNeeds(previous, session) : null;
      if (!previous || !needs) {
        continue;
      }
      const needsStarts = needs.starts;
      const needsMetadata = needs.metadata;
      const bytes =
        (needsStarts ? Math.min(session.size, RAIL_ENRICHMENT_READ_BYTES) : 0) +
        (needsStarts ? agentRunScanUnread(session, previous.agentRunScan) : 0);
      if (bytes > remaining && remaining < INITIAL_RAIL_READ_BYTES) {
        deferred = true;
        break;
      }
      remaining -= bytes;
      let next = previous;
      if (needsStarts) {
        const result = await this.progressiveWorker
          .run({ kind: 'starts', session, agentRunScan: previous.agentRunScan }, generation, signal)
          .catch(() => null);
        this.noteSessionRead(session, 'starts', result !== null, generation, signal);
        // A failed or rejected read of one source moves on to the next session.
        // A session that grows during every pass then never holds back the sessions after it.
        if (!result || signal.aborted) {
          if (signal.aborted || generation !== this.refreshGeneration) break;
          continue;
        }
        // A read the worker refused before opening the source spent nothing, so its charge returns to the pass.
        if (result.value.kind === 'stale' && result.value.unread) remaining += bytes;
        if (!acceptsProgressiveResult(result, this.refreshGeneration, this.revisionOf(session))) {
          stale.push(session.file);
          const current = this.titles.get(session.file);
          const kept =
            current &&
            result.value.kind === 'stale' &&
            result.value.agentRunScan &&
            onlyGrew(result.revision, this.revisionOf(session))
              ? withAgentRunScanProgress(current, result.value.agentRunScan)
              : null;
          if (kept) {
            this.storeTitleEntry(session.file, kept);
            this.derivedCacheCheckpointState.markChanged();
          }
          if (generation !== this.refreshGeneration) break;
          continue;
        }
        if (result.value.kind !== 'starts') {
          continue;
        }
        next = withRailEnrichment(next, result.value.starts, result.value.agentRunScan);
        store(session, previous, next);
      }
      if (needsMetadata) {
        const metadataBytes = metadataReadBudget(session, RAIL_ENRICHMENT_READ_BYTES);
        if (metadataBytes > remaining) {
          deferred = true;
          continue;
        }
        remaining -= metadataBytes;
        const result = await this.progressiveWorker
          .run(
            {
              kind: 'metadata',
              session,
              tailBytes: RAIL_ENRICHMENT_READ_BYTES,
              opening: session.agent === 'codex' ? this.codexMetas.savedOpening(session.file) : undefined,
            },
            generation,
            signal,
          )
          .catch(() => null);
        this.noteSessionRead(session, 'enrichment', result !== null, generation, signal);
        if (!result || signal.aborted) {
          if (signal.aborted || generation !== this.refreshGeneration) break;
          continue;
        }
        if (!acceptsProgressiveResult(result, this.refreshGeneration, this.revisionOf(session))) {
          stale.push(session.file);
          if (generation !== this.refreshGeneration) break;
          continue;
        }
        if (result.value.kind !== 'metadata' || !result.value.coverage) {
          continue;
        }
        const found = withRailEnrichment(
          result.value.entry,
          next.starts!,
          scanForRailEnrichment(session, next.agentRunScan),
        );
        next = carryDerivedTitleFacts(next, withMetadataCoverage(found, result.value.coverage), session);
        next = this.observeStoredName(session, next);
      }
      if (JSON.stringify(previous) !== JSON.stringify(next)) store(session, previous, next);
    }
    // The turn starts that this refresh carried end with its pass, whether the pass read the session, deferred it, failed to
    // read it or stopped. The session list then draws what it draws for an entry without turn starts. An entry that holds the
    // turn starts of a newer refresh keeps them.
    const carried = this.carriedStarts?.get(signal);
    this.carriedStarts?.delete(signal);
    for (const [file, held] of carried ?? []) {
      const current = this.titles.get(file);
      if (current?.heldStarts !== held) continue;
      const session = sessions.find((listed) => listed.file === file);
      if (session) store(session, current, withoutHeldStarts(current));
      else {
        this.storeTitleEntry(file, withoutHeldStarts(current));
        this.derivedCacheCheckpointState.markChanged();
      }
    }
    // A follow-up refresh draws a changed fact. It also reads the files that this pass refused and the sessions behind its
    // allowance when the pass stored an entry, so a chain of passes reaches every session.
    changed = drawn || (stored && (stale.length > 0 || deferred));
    const eligible = sessions.filter((session) => {
      const entry = this.titles.get(session.file);
      return entry && railEnrichmentNeeds(entry, session)?.recovery;
    });
    const eligibleIds = new Set(eligible.map((session) => session.sessionId));
    this.progressiveWorker.retainMetadataRecovery?.([...eligibleIds]);
    this.metadataRecoveryQueue = (this.metadataRecoveryQueue ?? []).filter((id) => eligibleIds.has(id));
    for (const session of eligible) {
      if (
        session.sessionId !== this.metadataRecoverySession &&
        !this.metadataRecoveryQueue.includes(session.sessionId)
      ) {
        this.metadataRecoveryQueue.push(session.sessionId);
      }
    }
    const protectedSession = eligible.find((session) => session.sessionId === this.metadataRecoverySession);
    const waitingId = protectedSession ? null : this.metadataRecoveryQueue.shift();
    const active = protectedSession ?? eligible.find((session) => session.sessionId === waitingId);
    this.metadataRecoverySession = active?.sessionId ?? null;
    if (active && remaining > 0 && !signal.aborted && generation === this.refreshGeneration) {
      const sliceBytes = Math.min(remaining, RAIL_ENRICHMENT_READ_BYTES);
      remaining -= sliceBytes;
      const result = await this.progressiveWorker
        .run(
          {
            kind: 'metadata-recovery',
            session: active,
            sliceBytes,
            eligible: eligible.map((session) => session.sessionId),
            opening: active.agent === 'codex' ? this.codexMetas.savedOpening(active.file) : undefined,
          },
          generation,
          signal,
        )
        .catch(() => null);
      this.noteSessionRead(active, 'recovery', result !== null, generation, signal);
      if (
        result &&
        acceptsProgressiveResult(result, this.refreshGeneration, this.revisionOf(active)) &&
        result.value.kind === 'metadata-recovery' &&
        !signal.aborted
      ) {
        const value = result.value;
        progress = value.status === 'pending' && value.readBytes > 0;
        const previous = this.titles.get(active.file);
        if (previous && value.status !== 'pending') {
          this.metadataRecoverySession = null;
          const recovered = value.read ? sessionOutcomeOf(value.read) : null;
          const sameTurn = previous.outcome && recovered && previous.outcome.startedAt === recovered.startedAt;
          let next =
            value.status === 'complete' && value.read
              ? carryDerivedTitleFacts(
                  previous,
                  {
                    ...previous,
                    stats: sessionStatFactsOf(value.read),
                    outcome: outcomeWithWiderChildren(
                      sameTurn ? previous.outcome : recovered,
                      null,
                      recovered,
                      sameTurn ? previous.backgroundCommands : undefined,
                    ),
                    expandedStatsRead: true,
                    metadataWindow: {
                      whole: true,
                      windowBytes: previous.metadataWindow?.windowBytes ?? RAIL_ENRICHMENT_READ_BYTES,
                    },
                    sourceIdentity: result.revision
                      ? { dev: result.revision.dev, ino: result.revision.ino }
                      : previous.sourceIdentity,
                  },
                  active,
                )
              : {
                  ...previous,
                  metadataWindow: {
                    whole: false,
                    windowBytes: previous.metadataWindow?.windowBytes ?? RAIL_ENRICHMENT_READ_BYTES,
                    exhausted: true,
                    exhaustedRule: METADATA_EXHAUSTED_RULE,
                  },
                };
          next = this.observeStoredName(active, next);
          if (JSON.stringify(previous) !== JSON.stringify(next)) {
            this.storeTitleEntry(active.file, next);
            this.derivedCacheCheckpointState.markChanged();
            changed = true;
          }
        }
      } else {
        this.metadataRecoverySession = null;
        this.metadataRecoveryQueue.push(active.sessionId);
        if (result && result.generation === generation && result.value.kind === 'stale' && !stale.includes(active.file))
          stale.push(active.file);
      }
    }
    return { changed, stale, progress };
  }

  // Only a discovery or catalog refresh failure marks the generation failed. A caller that already holds the list's blocker passes it.
  private sessionLoadingState(
    generation: number,
    blocker: SessionLoadingBlocker | null = this.sessionLoadingBlocker(generation),
  ) {
    const failed = this.startupFailureGeneration === generation;
    return {
      generation,
      complete: !failed && blocker === null,
      ...(failed ? { failed: true } : {}),
    };
  }

  // Names the check that keeps the session list loading, or returns null when the list is complete. The list is complete once the
  // published catalog was built from a complete discovery reply under the current roots. Names, metadata, turn starts, and recovery
  // reads keep running after that and never keep the list loading, so a session an agent keeps writing cannot hold the line up.
  private sessionLoadingBlocker(generation: number): SessionLoadingBlocker | null {
    if (this.startupFailureGeneration === generation) return { reason: 'failure' };
    if (this.authoritativeCatalog === null) return { reason: 'catalog missing' };
    if (this.completeCatalogScope !== JSON.stringify(this.repositoryScopeRoots)) return { reason: 'discovery pending' };
    return null;
  }

  // Logs a failed session read once per file and kind, and forgets the failure when that kind of read succeeds. The session keeps its
  // prior facts. A cancelled read resolves without a result too, so a read of an aborted or replaced refresh logs nothing.
  private noteSessionRead(
    session: SessionFile,
    read: 'metadata' | 'starts' | 'enrichment' | 'recovery',
    succeeded: boolean,
    generation: number,
    signal: AbortSignal,
  ): void {
    this.sessionReads = (this.sessionReads ?? 0) + 1;
    this.sessionReadFailures ??= new Set();
    const key = `${session.file}\0${read}`;
    if (succeeded) {
      this.sessionReadFailures.delete(key);
      return;
    }
    if (signal.aborted || generation !== this.refreshGeneration || this.sessionReadFailures.has(key)) return;
    this.sessionReadFailures.add(key);
    this.diagnostics?.warn('sessionReadFailed', { read, file: session.file });
  }

  private postSessionLoading(generation: number, signal: AbortSignal): void {
    if (signal.aborted || generation !== this.refreshGeneration) return;
    const found = this.sessionLoadingBlocker(generation);
    this.sendSessionLoading(
      this.sessionLoadingState(generation, found),
      'session loading',
      () => found ?? { reason: 'failure' },
    );
  }

  // Posts the session-list state to every panel. A held line marks a pending state held, and a post equal to the last one is skipped.
  // Only a list complete under the roots its catalog was built for starts the hold, so an earlier scope's catalog cannot complete new roots.
  private sendSessionLoading(
    state: { generation: number; complete: boolean; failed?: boolean },
    path: SessionLoadingPath,
    blocker: () => SessionLoadingBlocker,
  ): void {
    this.settleSourceCount(state);
    const scope = JSON.stringify(this.repositoryScopeRoots);
    if (state.complete && this.authoritativeCatalogScope === scope)
      this.loadingLine.hold(scope, state.generation, path);
    const held = this.loadingLine.held(scope);
    const key = JSON.stringify(held && !state.complete ? { ...state, held: true } : state);
    if (key === this.startupLoadingSent) {
      if (held && !state.complete) this.loadingLine.withhold(path, state, scope, blocker);
      return;
    }
    this.startupLoadingSent = key;
    const published = this.loadingLine.present(path, state, scope, blocker);
    this.publishSessionQueryContext();
    void this.post({
      type: 'startupProgress',
      ...published,
      epoch: String(state.generation),
      sequence: (this.startupProgressSequence = (this.startupProgressSequence ?? 0) + 1),
      completed: 0,
      known: 0,
      ...this.withSourceCount(published),
    }).catch(() => {});
  }

  // Drops the retained checkpoint and its normalized known sources once the session list completes. Panel statuses never call it,
  // because one panel can be complete while another still reads its newest turns.
  private settleSourceCount(list: { complete: boolean }): void {
    if (!list.complete) return;
    this.startupSourceCheckpoint = null;
    this.startupSourceCounted = null;
  }

  // Counts the known and checked sources of a checkpoint. The result is reused until the checkpoint changes. The normalized
  // known sources are reused while the parents and catalog arrays and their lengths stay the same, so a delta that only checks
  // more sources counts its checked sources against them.
  private sourceCountOf(checkpoint: import('./progressiveworker').DiscoveryCheckpoint): {
    completed: number;
    known: number;
  } {
    const key = [
      checkpoint.sequence,
      checkpoint.parents.length,
      checkpoint.catalog.length,
      checkpoint.completed.length,
    ].join(':');
    const held = this.startupSourceCounted;
    if (held && held.checkpoint === checkpoint && held.key === key) return held.count;
    let sources = held?.sources;
    if (
      !sources ||
      sources.parents !== checkpoint.parents ||
      sources.catalog !== checkpoint.catalog ||
      sources.parentCount !== checkpoint.parents.length ||
      sources.catalogCount !== checkpoint.catalog.length
    ) {
      sources = {
        parents: checkpoint.parents,
        catalog: checkpoint.catalog,
        parentCount: checkpoint.parents.length,
        catalogCount: checkpoint.catalog.length,
        known: new Set([...checkpoint.parents, ...checkpoint.catalog].map((row) => normalizeFsPath(row.file))),
      };
    }
    // A known path is already normalized, and normalizing it again returns it unchanged.
    const completed = new Set<string>();
    for (const file of checkpoint.completed) {
      if (sources.known.has(file)) completed.add(file);
      else {
        const normal = normalizeFsPath(file);
        if (sources.known.has(normal)) completed.add(normal);
      }
    }
    const count = { completed: completed.size, known: sources.known.size };
    this.startupSourceCounted = { checkpoint, key, count, sources };
    return count;
  }

  // Adds the retained source count to a pending, unfailed status. It adds nothing for a count kept under another scope, and a failure
  // shows its own message. It never changes the retained count.
  private withSourceCount<T extends { complete: boolean; failed?: boolean }>(
    state: T,
  ): T | (T & { completed: number; known: number }) {
    const held = this.startupSourceCheckpoint;
    if (!held || state.complete || state.failed || held.scope !== JSON.stringify(this.repositoryScopeRoots))
      return state;
    return { ...state, ...this.sourceCountOf(held.checkpoint) };
  }

  // Reports the current generation's work failure.
  private unresolvedLoadingFailure(generation: number): boolean {
    return this.startupFailureGeneration === generation;
  }

  private failSessionLoading(generation: number, signal: AbortSignal): void {
    if (signal.aborted || generation !== this.refreshGeneration) return;
    this.startupFailureGeneration = generation;
    // A work failure decides the state alone, so this walks no sessions.
    this.sendSessionLoading({ generation, complete: false, failed: true }, 'failure', () => ({ reason: 'failure' }));
  }

  // Use accepted agent-specific names, then carried cache names, then an ID placeholder.
  private sessionLabel(session: SessionFile): { label: string; fullLabel: string } {
    const carried = this.carriedNames.get(session.file) ?? this.compressedCarriedNameOf(session.file);
    if (session.agent === 'claude') {
      const name = this.claudeName(session);
      return !name?.label && carried
        ? { label: carried.label, fullLabel: carried.fullLabel || carried.label }
        : sessionLabelOf(name, session.sessionId);
    }
    const title = this.titleFor(session);
    if (!title && carried) {
      return { label: carried.label, fullLabel: carried.fullLabel || carried.label };
    }
    const label = title || `Session ${session.sessionId.slice(0, 8)}`;
    return { label, fullLabel: this.fullTitleFor(session) || label };
  }

  // Cache parent relationships until reference or child collections change. Before the first complete reply, a catalog published
  // from saved links draws its parent edges from them.
  private sessionParentsOf(): ReadonlyMap<string, SessionParentEdge> {
    const published = this.savedLinksDrawn() ? this.cachedLinks : undefined;
    const references = published?.references ?? this.claudeChildReferences;
    const children = published?.children ?? this.claudeChildren;
    const codex = this.codexSubagents;
    const held = this.sessionParents;
    if (held && held.references === references && held.children === children && held.codex === codex) {
      return held.parents;
    }
    const parents = sessionParentIndex(references ?? [], children ?? [], codex ?? []);
    this.sessionParents = { references, children, codex, parents };
    return parents;
  }

  // True while the session list draws its parent edges from saved links that no complete reply verified.
  private savedLinksDrawn(): boolean {
    return !this.claudeChildrenDiscovered && this.cachedLinks !== undefined;
  }

  // The parent edges among `sessions` that a discovery reply verified. Export and the channel's session page use them, so
  // neither records a parent that only saved links supply.
  private verifiedParentEdges(sessions: readonly SessionFile[]): ReadonlyMap<string, SessionParentEdge> {
    if (!this.savedLinksDrawn()) return this.sessionParentEdges(sessions).edges;
    return sessionParentEdgeSet(
      null,
      sessionParentIndex(this.claudeChildReferences ?? [], this.claudeChildren ?? [], this.codexSubagents ?? []),
      sessions,
    ).edges;
  }

  // Retain parent edges whose endpoints have catalog rows. Dispatched edges supply separate ownership and spend relationships.
  private sessionParentEdges(sessions: readonly SessionFile[]): SessionParentEdgeSet {
    if (this.sessionParentCatalog === sessions && this.sessionParentEdgeSet?.parents === this.sessionParentsOf())
      return this.sessionParentEdgeSet;
    this.sessionParentEdgeSet = sessionParentEdgeSet(this.sessionParentEdgeSet, this.sessionParentsOf(), sessions);
    this.sessionParentCatalog = sessions;
    return this.sessionParentEdgeSet;
  }

  // The reader-started or delegated parent of `session`, from current catalog titles.
  private parentOfShown(session: string | null): SessionParent | undefined {
    this.indexSessionRows();
    const rowOf = (id: string) => {
      const sources = this.selectionOutcomes && this.selectionSources?.byId.get(id);
      if (sources?.length === 1) return { id, label: this.sessionLabel(sources[0]).label };
      const at = this.sessionRowIndex!.byId.get(id);
      return at === undefined ? undefined : this.sessionRows[at];
    };
    const parentId = session ? this.saved.readerParents?.[session] : undefined;
    if (parentId) {
      const parent = rowOf(parentId);
      return parent ? { id: parent.id, label: parent.label, relation: 'reader' } : undefined;
    }
    const held = this.sessionParentEdgeSet;
    const edge = session ? held?.edges.get(session) : undefined;
    const parent = edge && rowOf(edge.parent);
    return parent && edge ? { id: parent.id, label: parent.label, relation: edge.relation } : undefined;
  }

  // The dispatched edges among `sessions`, as child id to parent id.
  private dispatchEdges(sessions: readonly SessionFile[]): ReadonlyMap<string, string> {
    return this.sessionParentEdges(sessions).dispatched;
  }

  private claudeName(session: SessionFile): SessionName | null {
    return this.sessionNames.get(session.sessionId) ?? storedSessionName(this.metaFor(session));
  }

  // Observe stored Claude names and write any higher-priority held name back into the entry.
  private observeStoredName(session: SessionFile, entry: DerivedTitleEntry): DerivedTitleEntry {
    if (session.agent !== 'claude') {
      return entry;
    }
    // Use the worker-measured entry size and catalog inode without another file read.
    if (
      this.sessionNames.observe(
        session.sessionId,
        storedSessionName(entry),
        transcriptIdentity(
          { size: entry.size, ...(entry.sourceIdentity ?? { dev: session.dev, ino: session.ino }) },
          entry.headKey,
        ),
        entry.withdrawnPrompt,
      )
    ) {
      (this.changedSessionIds ??= new Set()).add(session.sessionId);
      this.changedSessionsRevision = (this.changedSessionsRevision ?? 0) + 1;
    }
    const held = this.sessionNames.get(session.sessionId);
    return held ? withSessionName(entry, held) : entry;
  }

  // Observe the stored name and retain any entry updated by held naming state.
  private observeStoredEntry(session: SessionFile, entry: DerivedTitleEntry): void {
    const next = this.observeStoredName(session, entry);
    if (next === entry) {
      return;
    }
    this.storeTitleEntry(session.file, next);
    this.derivedCacheCheckpointState.markChanged();
  }

  // Observe parsed Claude names with catalog inode identity. Omit catalog size because an older listing can misrepresent transcript shrinkage.
  private observeParsedNames(turns: readonly Turn[], byId: ReadonlyMap<string, SessionFile>): void {
    this.storeSessionNames(
      this.sessionNames.observeTurns(
        turns.filter((turn) => turn.agent === 'claude'),
        (sessionId) => {
          const file = byId.get(sessionId);
          return file ? transcriptIdentity({ dev: file.dev, ino: file.ino }) : undefined;
        },
      ),
      (sessionId) => byId.get(sessionId),
    );
  }

  // Prefer Codex index names over names found in parsed turns when naming card and session headings.
  private headingTitle(
    sessionId: string,
    byId: ReadonlyMap<string, SessionFile>,
    codexTitles: ReadonlyMap<string, string>,
  ): string {
    const session = byId.get(sessionId);
    if (session?.agent === 'claude') {
      return this.sessionLabel(session).label;
    }
    return (
      this.threadNames.names.get(sessionId) ||
      codexTitles.get(sessionId) ||
      (session ? this.sessionLabel(session) : sessionLabelOf(this.sessionNames.get(sessionId), sessionId)).label
    );
  }

  // Persist changed held names in existing derived entries for subsequent startup.
  private storeSessionNames(changed: Iterable<string>, fileOf: (sessionId: string) => SessionFile | undefined): void {
    for (const sessionId of changed) {
      (this.changedSessionIds ??= new Set()).add(sessionId);
      this.changedSessionsRevision = (this.changedSessionsRevision ?? 0) + 1;
      const session = fileOf(sessionId);
      const name = this.sessionNames.get(sessionId);
      const entry = session && this.titles.get(session.file);
      if (!session || !name || !entry) {
        continue;
      }
      const next = withSessionName(entry, name);
      if (next === entry) {
        continue;
      }
      this.storeTitleEntry(session.file, next);
      this.derivedCacheCheckpointState.markChanged();
    }
  }

  private titleFor(session: SessionFile | undefined): string | null {
    if (!session) {
      return null;
    }
    const fromFile = this.metaFor(session).label || null;
    if (session.agent !== 'codex') {
      return fromFile;
    }
    return codexTitleFor(this.threadNames.names, session.sessionId, fromFile);
  }

  private fullTitleFor(session: SessionFile | undefined): string | null {
    if (!session) {
      return null;
    }
    const fromFile = this.metaFor(session).fullLabel || null;
    if (session.agent !== 'codex') {
      return fromFile;
    }
    return this.threadNames.fullNames.get(session.sessionId) || fromFile;
  }

  // Use recorded activity time, falling back to mtime when metadata has no timestamp. Each row keeps the value with the title
  // entry that gave it, so each comparison of a sort reads it again only after the entry changes.
  private activityFor(session: SessionFile): number {
    const entry = this.titleEntryOf(session.file);
    const memo = (this.activityHeld ??= new WeakMap());
    const held = memo.get(session);
    if (held && held.entry === entry) return held.value;
    const value = this.metaFor(session).activityMs ?? session.mtimeMs;
    memo.set(session, { entry, value });
    return value;
  }

  private activityHeld?: WeakMap<SessionFile, { entry: DerivedTitleEntry | undefined; value: number }>;

  // Apply reader-started and parent ownership to cached agent-run classification without changing the shared metadata fact.
  // A child transcript stays an agent run. A session the reader prompted from the Prompt box is the reader's own.
  private agentRunFor(session: SessionFile, edges: ReadonlyMap<string, SessionParentEdge>): boolean | null {
    if (session.childTranscript !== true && this.saved.prompted?.includes(session.sessionId)) return false;
    if (this.saved.agentRuns?.includes(session.sessionId)) return true;
    const edge = edges.get(session.sessionId);
    const dispatched = edge?.relation === 'dispatched';
    const meta = this.metaFor(session);
    const guessed =
      meta.size < 0 ||
      (meta.size >= 0 && !sameSessionRevision(meta, session)) ||
      (meta.sourceIdentity !== undefined &&
        (String(meta.sourceIdentity.dev) !== String(session.dev) ||
          String(meta.sourceIdentity.ino) !== String(session.ino))) ||
      agentRunScanPending(session, meta.agentRunScan)
        ? null
        : meta.agentRun;
    const facts = dispatched ? this.dispatchFacts.get(session.sessionId) : undefined;
    // An unowned dispatch whose person scan has not reached the end of its file can still turn out reader-owned.
    const readerOwned = edge?.owned === true || facts?.person === true ? true : facts?.personPending ? null : false;
    return agentRunAnswer(
      guessed,
      session.sessionId,
      this.startedHere,
      session.childTranscript === true,
      dispatched ? true : this.dispatchDiscoveryPending ? null : false,
      dispatched && readerOwned,
    );
  }

  // The tail outcome with the open children the lifetime facts and the parsed window hold.
  // The parsed window is the read already in memory, so this reads no file.
  private outcomesFor(sessions: readonly SessionFile[]): Map<string, TurnOutcome | null> {
    this.lifetimeRead = this.lifetimeRailFacts();
    return outcomesFor(
      sessions,
      this.lifetimeRead,
      (file) => this.cache.get(file)?.read,
      (session) => this.metaFor(session),
    );
  }

  // Held per session against the same key as the lifetime figures. A session's rail facts read
  // only its own primary record.
  private lifetimeRailFacts(): Readonly<Record<string, SessionRailFacts>> {
    return this.lifetimeRail.read(
      this.lifetimeDisplayFiles(),
      this.sessionSpendSources,
      (sessionId, files, sources) =>
        sessionRailFactsBySession(Object.fromEntries(files.map((record) => [record.file, record])), sources)[sessionId],
      (facts) => Object.fromEntries(facts),
    );
  }

  // With `checkCommits` false, a commit row whose proof went out of date draws its held result and queues no validation.
  // Capture and rebind still run.
  private readFor(session: SessionFile, maxTurns: number, _tailBytes: number, checkCommits = true): WindowRead {
    const hit = this.cache.get(session.file);
    if (!hit) {
      throw new Error('Session data is not ready.');
    }
    const turns = this.commitRepositoryTurns(session, hit.read.turns);
    this.applyCommitRepositoryEvidence(session, turns);
    this.applyCommitRepositories(session, turns, checkCommits);
    return { read: hit.read, maxTurns: Math.max(maxTurns, hit.read.turns.length), revision: hit.revision };
  }

  private commitRepositoryTurns(session: SessionFile, turns: Turn[]): Turn[] {
    return [
      ...turns,
      ...historyRecordsOutside(this.history?.get(session.sessionId)?.pages ?? [], { turns, compactions: [] }).turns,
    ];
  }

  private applyCommitRepositories(session: SessionFile, turns: Turn[], check = true): void {
    const metas = claudeSubagentMetaReader();
    const fileOf = (agent?: import('./transcript').TurnAgent) =>
      agent
        ? this.agentFile(
            session,
            {
              id: agent.id,
              toolUseId: agent.toolUseId,
              name: agent.description,
              path: agent.agentType,
              status: agent.status,
            },
            metas,
          )
        : session.file;
    this.repositoryCommits.apply(
      turns,
      this.folders(),
      (commit, identities, _turn, agent) => this.commitRepositories.apply(commit, fileOf(agent), identities, check),
      (intent, identities, _turn, agent) => this.commitRepositories.restore(intent, fileOf(agent), identities, check),
    );
  }

  private commitRepositoryContexts(
    session: SessionFile,
    turns: Turn[],
  ): Array<{
    parent: CommitRepositorySource;
    child: CommitRepositorySource;
    commits: import('./transcript').TurnCommit[];
    key: string;
    wanted: CommitRepositoryRequest['commits'];
  }> {
    turns = this.commitRepositoryTurns(session, turns);
    if (
      session.agent !== 'codex' ||
      !turns.some((turn) =>
        [...(turn.commits ?? []), ...(turn.agents ?? []).flatMap((agent) => agent.commits ?? [])].some(
          (commit) => commit.repositoryEvidence,
        ),
      )
    )
      return [];
    const owners: Array<{
      parent: SessionFile;
      child: CodexSubagentFile;
      commits: import('./transcript').TurnCommit[];
    }> = [];
    const own = this.codexSubagents.find((child) => child.threadId === session.sessionId);
    if (own?.parentThreadId) {
      const parent = this.allSessions(true).find((one) => one.sessionId === own.parentThreadId);
      if (parent) owners.push({ parent, child: own, commits: turns.flatMap((turn) => turn.commits) });
    }
    for (const turn of turns)
      for (const agent of turn.agents ?? []) {
        const child = codexSubagentFor(this.codexSubagents, session.sessionId, {
          id: agent.id,
          name: agent.description,
          path: agent.agentType,
          status: agent.status,
        });
        if (child?.parentThreadId === session.sessionId && agent.commits?.length)
          owners.push({ parent: session, child, commits: agent.commits });
      }
    const grouped = new Map<string, (typeof owners)[number]>();
    for (const owner of owners) {
      const held = grouped.get(owner.child.file);
      if (held) held.commits.push(...owner.commits);
      else grouped.set(owner.child.file, { ...owner, commits: [...owner.commits] });
    }
    const index = codexSpendIndex(this.codexSubagents);
    return [...grouped.values()].flatMap((owner) => {
      if (!index.verified(owner.child)) return [];
      const commits = owner.commits.filter((commit) => commit.repositoryEvidence?.complete && commit.printedSha);
      if (!commits.length) return [];
      const parent = {
        file: owner.parent.file,
        sessionId: owner.parent.sessionId,
        revision: this.revisionOf(owner.parent),
      };
      const child = {
        file: owner.child.file,
        sessionId: owner.child.threadId,
        revision: this.revisionOf({ ...session, file: owner.child.file }),
      };
      const wanted = commits.map((commit) => ({
        sha: commit.printedSha!,
        at: commit.at,
        evidenceAt: commit.repositoryEvidence!.at,
        dirs: commit.repositoryEvidence!.dirs,
        turnId: commit.repositoryEvidence!.turnId,
      }));
      const key = JSON.stringify([
        commitRepositorySourceKey(parent),
        commitRepositorySourceKey(child),
        owner.child.parentThreadId,
        COMMIT_REPOSITORY_PARSER_VERSION,
        wanted,
      ]);
      return [{ parent, child, commits, key, wanted }];
    });
  }

  // The repository a card's commit or landing opens in right now, or null. The view's directory names the recorded commit, and the repository opened can differ from it.
  // A commit with a repository proof waits for a passing check and never falls back. Other commits and landings take the target `RepositoryCommits` verifies now.
  private async commitTarget(cardKey: string, sha: string, requested: string | null): Promise<CommitTarget | null> {
    const turn = this.turnsByKey.get(cardKey);
    if (!turn || !requested) return null;
    const asked = normalizeFsPath(requested);
    const commits = [...(turn.commits ?? []), ...(turn.agents ?? []).flatMap((agent) => agent.commits ?? [])];
    for (const commit of commits) {
      if (!sameCommitSha(commit.printedSha ?? commit.sha, sha) && !sameCommitSha(commit.sha, sha)) continue;
      const full = [commit.printedSha, commit.sha, commit.fullSha].find(
        (one) => one?.length === 40 && sameCommitSha(one, sha),
      );
      const proven = await this.commitRepositories.openable(commit);
      if (proven === null) continue;
      if (proven !== undefined) {
        if (normalizeFsPath(proven) === asked) return { dir: proven, sha: full ?? sha };
        continue;
      }
      if (commit.dir && normalizeFsPath(commit.dir) === asked)
        return this.repositoryCommits.navigable(commit.dir, full ?? sha);
    }
    for (const landing of turn.landings ?? []) {
      if (sameCommitSha(landing.sha, sha) && landing.dir && normalizeFsPath(landing.dir) === asked)
        return this.repositoryCommits.navigable(landing.dir, sha);
    }
    return null;
  }

  // The root the built-in Git extension registered for the directory `folder` names, or null.
  // `git.viewCommit` picks another open repository when the folder it receives is not registered, so a missing or different root refuses the commit.
  private async registeredRepository(folder: string): Promise<vscode.Uri | null> {
    try {
      const extension = vscode.extensions.getExtension<GitExtensionExports>('vscode.git');
      if (!extension) return null;
      const exports = await extension.activate();
      const api = exports?.getAPI?.(1);
      return (
        api?.repositories.find((repository) => sameRepositoryRoot(repository.rootUri.fsPath, folder))?.rootUri ?? null
      );
    } catch {
      return null;
    }
  }

  // Opens a commit in the repository the host holds for it now. The message can predate a repository check, so the host waits for the check.
  private async openCommit(cardKey: string | null, sha: string, requested: string | null): Promise<void> {
    if (!cardKey || !sha) return;
    if (this.canOpenCommit === null) {
      try {
        this.canOpenCommit = (await vscode.commands.getCommands(true)).includes('git.viewCommit');
      } catch {
        this.canOpenCommit = false;
      }
    }
    if (!this.canOpenCommit) {
      void vscode.window.showInformationMessage('Arc: This version of VS Code cannot open commits.');
      return;
    }
    const unidentified = () =>
      void vscode.window.showInformationMessage('Arc: The repository for this commit could not be identified.');
    const target = await this.commitTarget(cardKey, sha, requested);
    if (!target) {
      unidentified();
      return;
    }
    try {
      // Register the resolved repository, then confirm the registration before `git.viewCommit`, which uses repositories known to the built-in Git extension.
      await vscode.commands.executeCommand('git.openRepository', target.dir);
      const root = await this.registeredRepository(target.dir);
      if (!root) {
        unidentified();
        return;
      }
      await vscode.commands.executeCommand('git.viewCommit', root, target.sha);
    } catch {
      void vscode.window.showInformationMessage('Arc: This commit is no longer in the repository.');
    }
  }

  // A window read returns new commit objects. A child evidence commit takes the group of the commit it replaces, matched by its occurrence in the child's history, so the group holds until its reply returns.
  private carryCommitRepositories(session: SessionFile, from: Turn[] | undefined, to: Turn[]): void {
    if (!from || !this.repositoryCommits) return;
    const earlier = new Map<string, import('./transcript').TurnCommit>();
    for (const context of this.commitRepositoryContexts(session, from))
      for (const [index, commit] of context.commits.entries())
        earlier.set(context.child.file + commitRepositoryOccurrence(context.wanted[index]), commit);
    for (const context of this.commitRepositoryContexts(session, to))
      for (const [index, commit] of context.commits.entries()) {
        const before = earlier.get(context.child.file + commitRepositoryOccurrence(context.wanted[index]));
        if (!before || before === commit || !this.repositoryCommits.inherit(before, commit)) continue;
        commit.place = before.place;
        commit.repository = before.repository;
      }
  }

  private applyCommitRepositoryEvidence(session: SessionFile, turns: Turn[]): void {
    turns = this.commitRepositoryTurns(session, turns);
    // A commit keeps its group while its evidence reply is awaited or complete. A failed or changed reply drops it.
    const grouped = new Map<
      import('./transcript').TurnCommit,
      Pick<import('./transcript').TurnCommit, 'place' | 'repository'>
    >();
    for (const turn of turns)
      for (const commit of [...(turn.commits ?? []), ...(turn.agents ?? []).flatMap((agent) => agent.commits ?? [])]) {
        if (!commit.repositoryEvidence) continue;
        grouped.set(commit, { place: commit.place, repository: commit.repository });
        commit.candidates = { dirs: commit.repositoryEvidence.dirs, complete: false };
        commit.dir = null;
        commit.place = null;
        commit.repository = null;
      }
    for (const context of this.commitRepositoryContexts(session, turns)) {
      const held = this.commitRepositoryReplies.get(context.child.file);
      if (held?.key !== context.key || held.reply.status === 'pending') {
        // The reply for the current revision is still to come. Navigation waits for it.
        for (const commit of context.commits) {
          if (!this.repositoryCommits?.resolved(commit)) continue;
          commit.candidates = { dirs: commit.repositoryEvidence!.dirs, complete: false, awaiting: true };
          Object.assign(commit, grouped.get(commit));
        }
        continue;
      }
      if (held.reply.status !== 'complete') continue;
      for (const [index, commit] of context.commits.entries()) {
        const target = held.reply.targets.find(
          (target) =>
            target.sha === commit.printedSha && target.occurrence === commitRepositoryOccurrence(context.wanted[index]),
        );
        if (target) {
          commit.candidates = { dirs: target.dirs, complete: true };
          Object.assign(commit, grouped.get(commit));
        }
      }
    }
  }

  private async hydrateCommitRepositories(
    session: SessionFile,
    turns: Turn[],
    generation: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    for (const context of this.commitRepositoryContexts(session, turns)) {
      const waiting = this.commitRepositoryReplies.get(context.child.file);
      if (waiting?.key === context.key && waiting.reply.status !== 'pending') continue;
      // Requests on a shared parent or child reserve one at a time, so no admission counts the outstanding admission of another request.
      const release = await this.commitRepositoryReservations.hold(context.parent, context.child, signal);
      if (!release) return false;
      try {
        // Read the reply again, because an earlier request on this child can finish while this one waits.
        const held = this.commitRepositoryReplies.get(context.child.file);
        if (held?.key === context.key && held.reply.status !== 'pending') continue;
        // The signal can abort while hold resolves, and a reservation without a request would keep its full charge.
        if (signal.aborted) return false;
        const allowance = this.commitRepositoryReservations.reserve(context.parent, context.child);
        const request = {
          kind: 'commit-repositories' as const,
          parent: context.parent,
          child: context.child,
          commits: context.wanted,
          ...allowance,
          token: held?.key === context.key ? held.reply.token : null,
          parserVersion: COMMIT_REPOSITORY_PARSER_VERSION,
        };
        const result = await this.progressiveWorker.run(request, generation, signal);
        if (signal.aborted) return false;
        if (!result) return allowance.parentBytes > 0 && allowance.childBytes > 0;
        if (result.generation !== generation || result.value.kind !== 'commit-repositories') return false;
        const reply = result.value;
        const current = this.commitRepositoryContexts(session, turns).find(
          (one) => one.child.file === context.child.file,
        );
        if (
          current?.key !== context.key ||
          commitRepositorySourceKey(reply.parent) !== commitRepositorySourceKey(context.parent) ||
          commitRepositorySourceKey(reply.child) !== commitRepositorySourceKey(context.child) ||
          reply.parserVersion !== COMMIT_REPOSITORY_PARSER_VERSION ||
          reply.status === 'cancelled'
        )
          return false;
        if (
          reply.readBytes.parent < 0 ||
          reply.readBytes.parent > allowance.parentBytes ||
          reply.readBytes.child < 0 ||
          reply.readBytes.child > allowance.childBytes
        )
          return false;
        if (
          reply.status === 'complete' &&
          (reply.covered.parent[0] !== 0 ||
            reply.covered.parent[1] !== context.parent.revision.size ||
            reply.covered.child[0] !== 0 ||
            reply.covered.child[1] !== context.child.revision.size)
        )
          return false;
        // Only an accepted reply returns its unread admission. Other outcomes keep the full charge.
        if (reply.status === 'pending' || reply.status === 'complete' || reply.status === 'exhausted')
          this.commitRepositoryReservations.settle(context.parent, context.child, allowance, reply.readBytes);
        this.commitRepositoryReplies.set(context.child.file, { key: context.key, reply });
        if (reply.status === 'pending') return true;
      } finally {
        release();
      }
    }
    this.applyCommitRepositoryEvidence(session, turns);
    return false;
  }

  // `spendNow` binds worker child-spend classification to the clock used by the host's dependency key.
  private progressiveInput(session: SessionFile, spendNow?: number): ProgressiveInput {
    return {
      session,
      folders: this.folders(),
      ...selectedDependencies(
        session.sessionId,
        this.codexSubagents ?? [],
        this.claudeChildren ?? [],
        this.claudeChildReferences ?? [],
      ),
      maxTurns: TRANSCRIPT_TURN_LIMIT,
      tailBytes: TRANSCRIPT_TAIL_BYTES,
      ...(spendNow === undefined ? {} : { spendNow }),
    };
  }

  private progressiveCurrent(session: SessionFile): boolean {
    const entry = this.cache.get(session.file);
    return Boolean(
      entry &&
      entry.key === transcriptReadCacheKey(session, TRANSCRIPT_TURN_LIMIT, TRANSCRIPT_TAIL_BYTES, this.folders()) &&
      entry.structuralKey === this.structuralKey(session),
    );
  }

  // Check child-spend keys independently of parent revisions. Stale child figures refresh without the selected-window loading row.
  private agentFactsCurrent(session: SessionFile): boolean {
    const structuralKey = this.structuralKey(session);
    const entry = this.cache.get(session.file);
    if (entry && entry.agentKey !== this.agentSpendKey(session, entry.read, structuralKey)) {
      return false;
    }
    const pages = this.history.get(session.sessionId)?.pages;
    return (
      !pages?.length ||
      this.historyStructuralKeys.get(session.sessionId) === this.historyAgentKey(session, pages, structuralKey)
    );
  }

  private historyAgentKey(
    session: SessionFile,
    pages: readonly { turns: readonly Turn[] }[],
    structuralKey = this.structuralKey(session),
    versions?: Map<string, string>,
    now = Date.now(),
  ): string {
    return this.agentSpendKey(session, { turns: pages.flatMap((page) => page.turns) }, structuralKey, versions, now);
  }

  // Refresh cached child spend without rereading the parent. Store the attempted dependency key even when the worker returns no accepted answer.
  private async refreshAgentFacts(
    session: SessionFile,
    entry: CacheEntry,
    generation: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    // Capture child revisions and one clock before the worker request. Changes during the request leave the answer eligible for another refresh.
    const versions = new Map<string, string>();
    const now = Date.now();
    const agentKey = this.agentSpendKey(session, entry.read, undefined, versions, now);
    // A Claude window refreshes after its retained pages, so the subagent split reads every turn the cards show.
    const history = session.agent === 'claude' ? this.history.get(session.sessionId) : undefined;
    const pages = history?.pages ?? [];
    const historyVersions = new Map<string, string>();
    if (pages.length) this.historyAgentKey(session, pages, undefined, historyVersions, now);
    const updated = await this.progressiveWorker.run(
      {
        kind: 'retained',
        input: this.progressiveInput(session, now),
        pages: [...pages, { turns: entry.read.turns, compactions: [], bytes: 0 }],
        structuralAgentIds: entry.structuralAgentIds,
        endsAtNewest: true,
      },
      generation,
      signal,
    );
    if (signal.aborted || this.cache.get(session.file) !== entry) {
      return false;
    }
    entry.agentKey = agentKey;
    const window = updated?.value.kind === 'retained' ? updated.value.pages[pages.length] : undefined;
    if (!updated || !window || !acceptsProgressiveResult(updated, generation, this.revisionOf(session))) {
      return false;
    }
    entry.read = { ...entry.read, turns: window.turns };
    // Recompute the key over stored turns using the same captured child revisions and clock.
    entry.agentKey = this.agentSpendKey(session, entry.read, undefined, versions, now);
    if (history && updated.value.kind === 'retained' && this.history.get(session.sessionId) === history) {
      const kept = updated.value.pages.slice(0, pages.length);
      this.history.set(session.sessionId, { ...history, pages: kept });
      this.historyStructuralKeys.set(
        session.sessionId,
        this.historyAgentKey(session, kept, undefined, historyVersions, now),
      );
    }
    return true;
  }

  // The current Claude window that a retained refresh reads after the pages, so the subagent split reads every turn
  // the cards show. The window's child revisions go into `versions` before the request.
  private jointSplitWindow(session: SessionFile, versions: Map<string, string>, now: number): CacheEntry | undefined {
    const entry =
      session.agent === 'claude' && this.progressiveCurrent(session) ? this.cache.get(session.file) : undefined;
    if (entry) this.agentSpendKey(session, entry.read, undefined, versions, now);
    return entry;
  }

  // Stores the window turns that a joint retained refresh returned, keyed by the revisions captured before the request.
  private acceptJointSplitWindow(
    session: SessionFile,
    entry: CacheEntry | undefined,
    page: { turns: Turn[] } | undefined,
    versions: Map<string, string>,
    now: number,
  ): void {
    if (!entry || !page || this.cache.get(session.file) !== entry) return;
    entry.read = { ...entry.read, turns: page.turns };
    entry.agentKey = this.agentSpendKey(session, entry.read, undefined, versions, now);
  }

  private currentSelectedSession(work: {
    sessionId: string;
    generation: number;
    controller: AbortController;
    host?: PanelHost;
    scope?: string;
  }): SessionFile | null {
    if (
      work.controller.signal.aborted ||
      (this.selectionWorks?.get(work.sessionId) ?? this.selectionWork) !== work ||
      (!work.host && (this.selectionGeneration !== work.generation || this.showing !== work.sessionId)) ||
      (work.host !== undefined &&
        (!this.hosts.includes(work.host) || (this.hostSessions?.get(work.host) ?? this.showing) !== work.sessionId)) ||
      (work.scope !== undefined && work.scope !== JSON.stringify([this.folders(), this.repositoryScopeRoots])) ||
      !this.anyVisible()
    ) {
      return null;
    }
    const session = this.authoritativeCatalog?.find((candidate) => candidate.sessionId === work.sessionId);
    if (!session) return null;
    let revision: FileRevision;
    try {
      revision = this.revisionOf(session);
    } catch {
      return null;
    }
    if (revision.size < 0) return null;
    return { ...session, ...revision };
  }

  private async completeSelectedWindow(sessionId: string, generation: number): Promise<void> {
    const held = this.selectionWorks?.get(sessionId) ?? this.selectionWork;
    if (held && held.sessionId === sessionId && held.generation === generation && !held.controller.signal.aborted) {
      return;
    }
    if (held?.sessionId === sessionId || !held?.host) held?.controller.abort();
    const controller = new AbortController();
    const host = this.hosts?.find((host) => (this.hostSessions?.get(host) ?? this.showing) === sessionId);
    const work: SelectionWork = {
      sessionId,
      generation,
      controller,
      host,
      scope: this.repositoryScopeRoots ? JSON.stringify([this.folders(), this.repositoryScopeRoots]) : undefined,
    };
    this.selectionWork = work;
    this.selectionWorks?.set(sessionId, work);
    let retryLatestRevision = false;
    // Track work that can change the drawn window, so an unchanged cached result does not trigger another render.
    let roundTrip = false;
    try {
      let session = this.currentSelectedSession(work);
      if (!session) return;
      const history = this.history.get(sessionId);
      const historyVersions = new Map<string, string>();
      const historyNow = Date.now();
      const historyKey = history?.pages.length
        ? this.historyAgentKey(session, history.pages, undefined, historyVersions, historyNow)
        : '';
      if (history?.pages.length && this.historyStructuralKeys.get(sessionId) !== historyKey) {
        const retainedRevision = this.revisionOf(session);
        roundTrip = true;
        const windowVersions = new Map<string, string>();
        const window = this.jointSplitWindow(session, windowVersions, historyNow);
        const updated = await this.progressiveWorker.run(
          {
            kind: 'retained',
            input: this.progressiveInput(session, historyNow),
            pages: window ? [...history.pages, { turns: window.read.turns, compactions: [], bytes: 0 }] : history.pages,
            ...(window ? { endsAtNewest: true } : {}),
          },
          generation,
          controller.signal,
        );
        const current = this.currentSelectedSession(work);
        if (!current) {
          return;
        }
        const currentRevision = this.revisionOf(current);
        const grewDuringRetainedRead = Boolean(
          updated &&
          updated.generation === generation &&
          updated.value.kind === 'stale' &&
          currentRevision.size > retainedRevision.size &&
          onlyGrew(retainedRevision, currentRevision),
        );
        if (grewDuringRetainedRead) {
          retryLatestRevision = true;
        }
        if (
          !updated ||
          updated.value.kind !== 'retained' ||
          !acceptsProgressiveResult(updated, generation, currentRevision)
        ) {
          if (!grewDuringRetainedRead) {
            this.dropOlderHistory(sessionId);
          }
        } else if (this.history.get(sessionId) === history) {
          const pages = updated.value.pages.slice(0, history.pages.length);
          // A reply that returns the drawn pages and the drawn window changes no card.
          roundTrip =
            !isDeepStrictEqual(pages, history.pages) ||
            (window !== undefined &&
              !isDeepStrictEqual(updated.value.pages[history.pages.length]?.turns, window.read.turns));
          this.history.set(sessionId, { ...history, pages });
          // Key the accepted pages with the captured child revisions, rather than the pages sent to the worker.
          this.historyStructuralKeys.set(
            sessionId,
            this.historyAgentKey(current, pages, undefined, historyVersions, historyNow),
          );
          this.acceptJointSplitWindow(
            current,
            window,
            updated.value.pages[history.pages.length],
            windowVersions,
            historyNow,
          );
        }
        session = current;
      }
      const cached = this.cache.get(session.file);
      if (cached && this.progressiveCurrent(session)) {
        cached.usedAt = Date.now();
        if (cached.agentKey !== this.agentSpendKey(session, cached.read)) {
          const drawnTurns = cached.read.turns;
          const drawnPages = this.history.get(sessionId)?.pages;
          await this.refreshAgentFacts(session, cached, generation, controller.signal);
          // Refreshed facts that leave the turns as drawn change no card, so the selection needs no second post.
          roundTrip ||=
            !isDeepStrictEqual(cached.read.turns, drawnTurns) ||
            !isDeepStrictEqual(this.history.get(sessionId)?.pages, drawnPages);
          // Recheck the parent after child-spend refresh. A parent append requires a new selected window.
          const refreshed = this.currentSelectedSession(work);
          if (!refreshed) {
            return;
          }
          session = refreshed;
        }
      }
      const previous = this.cache.get(session.file);
      if (previous && this.progressiveCurrent(session)) {
        // Commit rows read only complete replies, so a pending reply that keeps its status and key changes nothing drawn.
        const contexts = this.commitRepositoryContexts(session, previous.read.turns);
        const stored = contexts.map((context) => this.commitRepositoryReplies.get(context.child.file));
        retryLatestRevision ||= await this.hydrateCommitRepositories(
          session,
          previous.read.turns,
          generation,
          controller.signal,
        );
        const refreshed = this.currentSelectedSession(work);
        if (!refreshed) return;
        session = refreshed;
        // Sources can change while hydration waits, and a rejected reply stores nothing, so read the current keys again.
        let currentKeys: Map<string, string> | undefined;
        const currentKey = (file: string) =>
          (currentKeys ??= new Map(
            this.commitRepositoryContexts(refreshed, previous.read.turns).map((one) => [one.child.file, one.key]),
          )).get(file);
        roundTrip ||= contexts.some((context, index) => {
          const before = stored[index];
          const after = this.commitRepositoryReplies.get(context.child.file);
          return (
            before?.key !== after?.key ||
            before?.reply.status !== after?.reply.status ||
            // A complete reply for an earlier key no longer proves its rows, so the drawn rows lose navigation.
            (before?.reply.status === 'complete' &&
              (before.key !== context.key || before.key !== currentKey(context.child.file)))
          );
        });
      }
      const requestedRevision = this.revisionOf(session);
      const compressed = isCompressedRollout(session.file);
      if (!compressed) this.releaseUnselectedCompressedBody();
      if (
        this.progressiveCurrent(session) &&
        !(compressed && this.compressedCheck === generation) &&
        (previous?.checkpoint as ClaudeForwardCheckpoint | undefined)?.attachmentRecovery?.status !== 'pending' &&
        (previous?.checkpoint as CodexForwardCheckpoint | undefined)?.modelRecovery?.status !== 'pending'
      ) {
        this.acceptSelectedMetadataRead(session, generation);
        // Refresh a current retained window only when worker work or a displayed failure changed its presentation.
        const failureDrawn = !!this.selectionFailureOf(session);
        if (failureDrawn) this.selectionFailures.delete(session.file);
        if (roundTrip || failureDrawn) {
          this.refreshFrom('selected-window', true, true, null, true, true);
        }
        return;
      }
      // A compressed rollout never grows, so its checkpoint passes only for an equal physical revision.
      const checkpointCompatible =
        previous &&
        (sameProgressiveRevision(previous.revision, requestedRevision) ||
          (!compressed &&
            requestedRevision.size > previous.revision.size &&
            onlyGrew(previous.revision, requestedRevision)));
      // A window that a second interruption failed stays failed for its selection and revision, so a later refresh
      // does not stop the other decode again. The owner selects the session to read it again.
      const interruptedReread = this.interruptedRereads.get(session.file);
      const failure = this.selectionFailureOf(session);
      if (
        interruptedReread?.failed &&
        interruptedReread.generation === generation &&
        failure?.generation === generation &&
        sameProgressiveRevision(failure.revision, requestedRevision)
      ) {
        return;
      }
      // The window request opens the body, so the worker holds this path from here.
      if (compressed) this.compressedBodyFile = session.file;
      this.dropHistoryOfOtherPath(session);
      const result = await this.progressiveWorker.run(
        {
          kind: 'window',
          input: this.progressiveInput(session),
          checkpoint: checkpointCompatible ? previous.checkpoint : undefined,
        },
        generation,
        controller.signal,
      );
      const current = this.currentSelectedSession(work);
      if (!current) {
        return;
      }
      const currentRevision = this.revisionOf(current);
      if (result?.value.kind === 'failed' && result.value.unsupported) this.noteCompressedDecoderMissing();
      if (
        !result ||
        result.value.kind !== 'window' ||
        !result.revision ||
        !acceptsProgressiveResult(result, generation, currentRevision)
      ) {
        // Another decode stopped this one. The window reads again once in its selection, and a second stop fails it.
        const interrupted = result?.value.kind === 'stale' && result.value.interrupted === true;
        const rereadInterrupted = interrupted && this.interruptedRereads.get(current.file)?.generation !== generation;
        retryLatestRevision = Boolean(
          result &&
          result.revision &&
          (result.value.kind === 'stale' || result.value.kind === 'window') &&
          result.generation === generation &&
          !controller.signal.aborted &&
          (rereadInterrupted ||
            (!interrupted &&
              (!sameProgressiveRevision(result.revision, requestedRevision) ||
                !sameProgressiveRevision(result.revision, currentRevision)))),
        );
        if (retryLatestRevision) {
          if (rereadInterrupted) this.interruptedRereads.set(current.file, { generation, failed: false });
          return;
        }
        if (interrupted) this.interruptedRereads.set(current.file, { generation, failed: true });
        this.selectionFailures.set(current.file, { sessionId, generation, revision: currentRevision });
        this.refreshFrom('selected-failure', true, true, null, true, true);
        return;
      }
      this.interruptedRereads.delete(current.file);
      this.updateHistoryAfterAcceptedWindow(sessionId, previous, result, true, current.file);
      this.acceptCompressedWindow(current, result.value, sessionId, generation);
      this.acceptSelectedMetadataRead(current, generation);
      this.carryCommitRepositories(current, previous?.read.turns, result.value.read.turns);
      this.cache.set(current.file, {
        key: transcriptReadCacheKey(current, TRANSCRIPT_TURN_LIMIT, TRANSCRIPT_TAIL_BYTES, this.folders()),
        agentKey: result.value.agentKey,
        structuralKey: result.value.structuralKey,
        structuralAgentIds: result.value.structuralAgentIds,
        revision: { ...result.revision },
        read: result.value.read,
        checkpoint: result.value.checkpoint,
        usedAt: Date.now(),
        bytes: result.value.retainedBytes,
        checkpointBytes: result.value.checkpointBytes,
      });
      this.noteChangedSession(current.file);
      // Another panel's failure stays drawn when this panel's window arrives.
      if (this.selectionFailureOf(current)) this.selectionFailures.delete(current.file);
      retryLatestRevision ||= result.value.recoveryPending === true;
      // A new Claude window changes the turns the subagent split reads, so the next pass refreshes the retained
      // pages with it.
      retryLatestRevision ||= current.agent === 'claude' && Boolean(this.history.get(sessionId)?.pages.length);
      // Publish accepted turns with incomplete repository navigation cleared before commit discovery waits.
      this.applyCommitRepositoryEvidence(current, result.value.read.turns);
      this.refreshFrom('selected-window', true, true, null, true, true);
      if (retryLatestRevision || !this.commitRepositoryContexts(current, result.value.read.turns).length) return;
      retryLatestRevision ||= await this.hydrateCommitRepositories(
        current,
        result.value.read.turns,
        generation,
        controller.signal,
      );
      const enriched = this.currentSelectedSession(work);
      if (!enriched) return;
      if (!sameProgressiveRevision(result.revision, this.revisionOf(enriched))) {
        retryLatestRevision = true;
        return;
      }
      if (this.cache.get(current.file)?.read !== result.value.read) return;
      const turns = this.commitRepositoryTurns(enriched, result.value.read.turns);
      this.applyCommitRepositoryEvidence(enriched, turns);
      this.applyCommitRepositories(enriched, turns);
      // Completion requires the owning panel to accept this window and its enriched commit rows.
      const visible = new Set(this.cards.filter((card) => 'commits' in card).map((card) => card.key));
      const sender = work.host ? this.rowSenders?.get(work.host) : undefined;
      const accepted = sender?.acceptedCards;
      const folders = this.folders();
      const changed =
        sender?.acceptedWindow !== result.value.read ||
        turns.some((turn) => {
          const key = turnKey(turn);
          return (
            visible.has(key) &&
            !isDeepStrictEqual(accepted?.get(key), commitRowsOf(turn, this.collectedAt, folders).rows)
          );
        });
      if (changed) this.refreshFrom('selected-commits', true, true, null, true, true);
    } catch {
      const current = this.currentSelectedSession(work);
      if (current) {
        this.selectionFailures.set(current.file, { sessionId, generation, revision: this.revisionOf(current) });
        this.refreshFrom('selected-failure', true, true, null, true, true);
      }
    } finally {
      if (this.selectionWorks?.get(sessionId) === work) this.selectionWorks.delete(sessionId);
      if (this.selectionWork === work) {
        this.selectionWork = null;
      }
      if (
        retryLatestRevision &&
        !controller.signal.aborted &&
        (work.host
          ? this.hostSessions?.get(work.host) === sessionId
          : this.selectionGeneration === generation && this.showing === sessionId) &&
        this.anyVisible()
      ) {
        queueMicrotask(() => {
          if (
            (work.host
              ? this.hostSessions?.get(work.host) === sessionId
              : this.selectionGeneration === generation && this.showing === sessionId) &&
            this.anyVisible()
          ) {
            void this.completeSelectedWindow(sessionId, generation);
          }
        });
      }
    }
  }

  private async prepareProgressive(sessions: SessionFile[], generation: number, signal: AbortSignal): Promise<boolean> {
    let changed = false;
    const ordered = [...sessions].sort(
      (a, b) => Number(b.sessionId === this.showing) - Number(a.sessionId === this.showing),
    );
    for (const session of ordered) {
      if (signal.aborted) {
        return false;
      }
      const selectedFailure = this.drawnSelectionFailure(session);
      if (this.selectionFailureOf(session) && !selectedFailure) this.selectionFailures.delete(session.file);
      if (session.sessionId === this.showing) {
        continue;
      }
      const history = this.history.get(session.sessionId);
      const historyNow = Date.now();
      const historyKey = history?.pages.length
        ? this.historyAgentKey(session, history.pages, undefined, undefined, historyNow)
        : '';
      if (history?.pages.length && this.historyStructuralKeys.get(session.sessionId) !== historyKey) {
        const windowVersions = new Map<string, string>();
        const window = this.jointSplitWindow(session, windowVersions, historyNow);
        const updated = await this.progressiveWorker.run(
          {
            kind: 'retained',
            input: this.progressiveInput(session, historyNow),
            pages: window ? [...history.pages, { turns: window.read.turns, compactions: [], bytes: 0 }] : history.pages,
            ...(window ? { endsAtNewest: true } : {}),
          },
          generation,
          signal,
        );
        if (
          !updated ||
          signal.aborted ||
          !acceptsProgressiveResult(updated, this.refreshGeneration, this.revisionOf(session))
        ) {
          return false;
        }
        if (updated.value.kind === 'retained' && this.history.get(session.sessionId) === history) {
          this.history.set(session.sessionId, {
            ...history,
            pages: updated.value.pages.slice(0, history.pages.length),
          });
          this.historyStructuralKeys.set(session.sessionId, historyKey);
          this.acceptJointSplitWindow(
            session,
            window,
            updated.value.pages[history.pages.length],
            windowVersions,
            historyNow,
          );
          changed = true;
        }
      }
      if (this.progressiveCurrent(session)) {
        const held = this.cache.get(session.file);
        if (held && session.sessionId === this.showing) {
          held.usedAt = Date.now();
        }
        if (
          held &&
          held.agentKey !== this.agentSpendKey(session, held.read) &&
          (await this.refreshAgentFacts(session, held, generation, signal))
        ) {
          changed = true;
        }
        if (signal.aborted) {
          return false;
        }
        continue;
      }
      // Only the selected session decodes a compressed body, so a background window skips a compressed rollout.
      if (isCompressedRollout(session.file)) continue;
      const previous = this.cache.get(session.file);
      this.dropHistoryOfOtherPath(session);
      const result = await this.progressiveWorker.run(
        {
          kind: 'window',
          input: this.progressiveInput(session),
          checkpoint: this.windowCheckpoint(session, previous),
        },
        generation,
        signal,
      );
      if (
        !result ||
        signal.aborted ||
        !acceptsProgressiveResult(result, this.refreshGeneration, this.revisionOf(session))
      ) {
        return false;
      }
      if (result.value.kind !== 'window') {
        continue;
      }
      const revision = result.revision;
      if (!revision) {
        return false;
      }
      this.updateHistoryAfterAcceptedWindow(session.sessionId, previous, result, false, session.file);
      this.carryCommitRepositories(session, previous?.read.turns, result.value.read.turns);
      this.cache.set(session.file, {
        key: transcriptReadCacheKey(session, TRANSCRIPT_TURN_LIMIT, TRANSCRIPT_TAIL_BYTES, this.folders()),
        agentKey: result.value.agentKey,
        structuralKey: result.value.structuralKey,
        structuralAgentIds: result.value.structuralAgentIds,
        revision: { ...revision },
        read: result.value.read,
        checkpoint: result.value.checkpoint,
        usedAt: Date.now(),
        bytes: result.value.retainedBytes,
        checkpointBytes: result.value.checkpointBytes,
      });
      this.noteChangedSession(session.file);
      changed = true;
      // A new Claude window changes the turns the subagent split reads, so the retained pages refresh with it.
      const accepted = this.cache.get(session.file);
      if (accepted && session.agent === 'claude' && this.history.get(session.sessionId)?.pages.length) {
        await this.refreshAgentFacts(session, accepted, generation, signal);
        if (signal.aborted) return false;
      }
      if (session.sessionId === this.showing) {
        break;
      }
    }
    return changed;
  }

  // Load one older history page at a time. Bounded repeated reads skip initial pages containing only turns already present in the tail.
  private async loadOlderHistory(sessionId: string): Promise<void> {
    if (this.historyRequest) {
      return;
    }
    const selected = () =>
      new Set([this.showing, ...this.hostSessions.values()].filter((held): held is string => held !== null));
    // Hold the request while cold opening reads finish, or while a walk runs and the catalog holds no row for the session.
    // Publish loading through a selected-only refresh without starting a competing catalog walk.
    const waited =
      this.codexPriming ||
      (this.catalogWalkRunning && !this.catalog?.sessions.some((held) => held.sessionId === sessionId));
    let walked = false;
    if (waited) {
      if (!selected().has(sessionId) || !this.readWindows.has(sessionId) || this.history.get(sessionId)?.atBeginning) {
        return;
      }
      const waiting = { sessionId, controller: new AbortController(), generation: ++this.historyGeneration };
      this.historyRequest = waiting;
      this.refreshFrom('history', true, true, null, true, true);
      walked = await this.catalogSettled();
      if (this.historyRequest !== waiting) {
        return;
      }
      this.historyRequest = null;
    }
    const session = this.allSessions(walked ? 'settled' : true).find((candidate) => candidate.sessionId === sessionId);
    const visible = selected();
    const window = this.readWindows.get(sessionId);
    if (
      !session ||
      !visible.has(sessionId) ||
      !window ||
      (this.history.get(sessionId) ?? startSessionHistory(session, 0)).atBeginning
    ) {
      // A press that waited takes back the loading status it sent.
      if (waited) {
        this.refreshFrom('history', true, true, null, true, true);
      }
      return;
    }
    const controller = new AbortController();
    const generation = ++this.historyGeneration;
    this.historyRequest = { sessionId, controller, generation };
    // Publish loading before the page read, reusing the catalog.
    this.refreshFrom('history', true, true, null, true, true);
    const before = this.history.get(sessionId) ?? startSessionHistory<HistoryCursor>(session, Date.now());
    let metadataReadAccepted = false;
    try {
      const reads = historyPageReads(window.loadedTurns);
      for (let attempt = 0; attempt < reads; attempt++) {
        if (this.historyRequest?.generation !== generation) {
          return;
        }
        // Read retained history anew after each await because a refresh can replace its pages or cursor.
        const held = this.history.get(sessionId) ?? startSessionHistory<HistoryCursor>(session, Date.now());
        if (held.atBeginning) {
          break;
        }
        const tail = this.cache.get(session.file)?.read ?? { turns: [], compactions: [] };
        const outcome = await this.readOlderHistoryPage(session, held.cursor, controller.signal);
        if (this.historyRequest?.generation !== generation) {
          return;
        }
        const current = this.history.get(sessionId) ?? held;
        const applied = afterHistoryPage(current, outcome, tail, Date.now());
        this.history.set(sessionId, { ...applied.history, file: applied.history.file ?? session.file });
        // A child listing can move while the page reader is yielding. Reproject every
        // page after admission so a page parsed against the earlier listing cannot stay stale.
        if (outcome.kind === 'page') {
          this.historyStructuralKeys.delete(sessionId);
          if (!metadataReadAccepted) {
            this.acceptExplicitMetadataRead(session);
            metadataReadAccepted = true;
          }
        }
        if (outcome.kind === 'stale' && staleCursorIsStuck(applied.history, this.revisionOf(session))) {
          this.dropOlderHistory(sessionId);
          break;
        }
        if (!historyRequestContinues(outcome, applied)) {
          break;
        }
      }
      // Convert read failures to settled history state so loading does not remain active.
    } catch {
      const held = this.history.get(sessionId) ?? before;
      this.history.set(
        sessionId,
        afterHistoryPage(held, { kind: 'failed' }, { turns: [], compactions: [] }, Date.now()).history,
      );
    } finally {
      if (this.historyRequest?.generation === generation) {
        this.historyRequest = null;
      }
    }
    const settled = this.history.get(sessionId);
    if (settled) {
      this.history.set(sessionId, afterHistoryRequest(settled, before));
    }
    void this.completeSelectedWindow(sessionId, this.selectionGeneration);
    this.refreshFrom('history', true, true, null, true, true);
  }

  // Read current file identity and revision for stale-result and cursor checks.
  private revisionOf(session: SessionFile): FileRevision {
    try {
      return fileRevisionOf(fs.statSync(session.file, { bigint: true }));
    } catch {
      return { size: -1, mtimeMs: -1, dev: -1, ino: -1 };
    }
  }

  private acceptSelectedMetadataRead(session: SessionFile, generation: number): void {
    const intent = this.metadataReadIntent;
    if (intent?.sessionId !== session.sessionId || intent.generation !== generation) return;
    this.metadataReadIntent = null;
    this.acceptExplicitMetadataRead(session);
  }

  private acceptExplicitMetadataRead(session: SessionFile): void {
    const previous = this.titles.get(session.file);
    if (!previous?.metadataWindow?.exhausted) return;
    this.storeTitleEntry(
      session.file,
      withMetadataCoverage(previous, {
        whole: previous.metadataWindow.whole,
        windowBytes: previous.metadataWindow.windowBytes,
      }),
    );
    this.derivedCacheCheckpointState.markChanged();
  }

  // Request one page through the worker, retaining the source adapter's opaque cursor.
  private async readOlderHistoryPage(
    session: SessionFile,
    cursor: HistoryCursor | null,
    signal: AbortSignal,
  ): Promise<HistoryPageOutcome<HistoryCursor>> {
    const generation = this.historyGeneration;
    // A page of a compressed rollout opens its body in the worker.
    if (isCompressedRollout(session.file)) this.compressedBodyFile = session.file;
    const result = await this.progressiveWorker.run(
      {
        kind: 'page',
        input: this.progressiveInput(session),
        cursor,
      },
      generation,
      signal,
    );
    if (
      !result ||
      signal.aborted ||
      !acceptsProgressiveResult(result, this.historyGeneration, this.revisionOf(session))
    ) {
      return { kind: 'stale' };
    }
    return result.value.kind === 'page' ? result.value.page : { kind: 'stale' };
  }

  private agentFile(session: SessionFile, agent: AgentSpendRef, metas: ClaudeSubagentMetaReader): string | null {
    if (session.agent === 'claude') {
      // Only the references of this parent can match its agent.
      return claudeChildFileFor(this.childParents().get(session.sessionId)?.references ?? [], session, agent, metas);
    }
    return codexSubagentFor(this.codexSubagents, session.sessionId, agent)?.file ?? null;
  }

  private codexStructuralChildren(session: SessionFile): readonly CodexSubagentFile[] {
    if (session.agent !== 'codex') return [];
    const children = this.codexSubagents;
    if (this.codexChildIndex?.children !== children) {
      const byParent = new Map<string | null, CodexSubagentFile[]>();
      for (const child of children) {
        const rows = byParent.get(child.parentThreadId);
        if (rows) rows.push(child);
        else byParent.set(child.parentThreadId, [child]);
      }
      this.codexChildIndex = { children, byParent };
    }
    return this.codexChildIndex.byParent.get(session.sessionId) ?? [];
  }

  // Key Codex child relationships without file revisions. `agentSpendKey` refreshes changed child figures without rereading the parent.
  private codexStructuralKey(session: SessionFile): string {
    return this.codexStructuralChildren(session)
      .map(
        (child) =>
          `${child.threadId}:${child.openedAt ?? ''}:${child.threadSource ?? ''}:${child.backgroundReview}:${child.file}`,
      )
      .sort()
      .join('\n');
  }

  // Cache child spend versions in the supplied map so related comparisons use one revision per file.
  private spendVersion(
    session: SessionFile,
    file: string,
    versions?: Map<string, string>,
    metas?: ClaudeSubagentMetaReader,
  ): string {
    const held = versions?.get(file);
    if (held !== undefined) {
      return held;
    }
    const version =
      session.agent === 'codex'
        ? codexAgentSpendVersion(file, codexSpendIndex(this.codexSubagents), undefined, undefined, session.file)
        : childSpendVersion(session.agent, file, metas);
    versions?.set(file, version);
    return version;
  }

  // Key Claude child relationships without file revisions. Separate spend keys track completed children and active spend bands.
  private claudeStructuralKey(session: SessionFile): string {
    if (session.agent !== 'claude') return '';
    const own = this.childParents().get(session.sessionId);
    return own ? claudeRelationshipKey(session.sessionId, own.references, own.children) : '';
  }

  private structuralKey(session: SessionFile): string {
    return session.agent === 'codex' ? this.codexStructuralKey(session) : this.claudeStructuralKey(session);
  }

  private agentSpendKey(
    session: SessionFile,
    read: { turns: readonly Turn[] },
    structuralKey = this.structuralKey(session),
    versions?: Map<string, string>,
    now = Date.now(),
  ): string {
    // The worker records each window's dependency key. The host recomputes it from current child revisions and the supplied clock.
    const metas = claudeSubagentMetaReader();
    return agentSpendDependencyKey(
      read.turns,
      (ref) => this.agentFile(session, ref, metas),
      (file) => this.spendVersion(session, file, versions, metas),
      structuralKey,
      this.codexStructuralChildren(session).map((child) => child.file),
      now,
    );
  }

  private agentListingStamp(sessions: readonly SessionFile[]): string {
    return sessions
      .map((session) => {
        const hit = this.cache.get(session.file);
        return hit
          ? `${session.file}:${this.agentSpendKey(session, hit.read)}${this.claudeChildRevisions(session)}`
          : '';
      })
      .join('|');
  }

  private claudeChildRevisions(session: SessionFile): string {
    return session.agent === 'claude'
      ? (this.childParents().get(session.sessionId)?.references ?? [])
          .flatMap((child) => (child.kind === 'dispatch' ? [] : [child]))
          .map((child) => `\n${child.file}:${this.claudeChildVersion(child.file)}`)
          .sort()
          .join('')
      : '';
  }

  // One child's revision, keeping its write time for `liveOpenChildren`. Readers in one synchronous run share one
  // file check, and the next run checks the file again, so replacements and expiry follow the file.
  private claudeChildVersion(file: string): string {
    const held = this.claudeChildVersionsThisRun?.get(file);
    if (held !== undefined) return held;
    if (!this.claudeChildVersionsThisRun) {
      const run = new Map<string, string>();
      this.claudeChildVersionsThisRun = run;
      queueMicrotask(() => {
        if (this.claudeChildVersionsThisRun === run) this.claudeChildVersionsThisRun = null;
      });
    }
    this.performanceCounters?.recordWork('childVersionStat');
    const version = spendFileVersion(file);
    this.claudeChildVersionsThisRun.set(file, version);
    const at = writeTimeOfVersion(version);
    if (at === null) {
      this.claudeChildStatWrites.delete(file);
    } else {
      this.claudeChildStatWrites.set(file, at);
    }
    return version;
  }

  // Bytes the `sessionCacheMiB` setting allows retained history to use.
  private sessionCacheBudgetBytes(): number {
    return historyBudgetBytes(readSetting('sessionCacheMiB'));
  }

  private protectedHistorySessions(): ReadonlySet<string> {
    return new Set(this.hostSessions.values());
  }

  // Apply the retained-history budget to the parsed windows and retained pages, least recently used first. `sessionIdOf` names
  // the session of a cached file, and `sourceOf` the source whose window an evicted session gives up.
  private evictOverBudget(
    sessionIdOf: (file: string) => string,
    sourceOf: (sessionId: string) => SessionFile | undefined,
  ): void {
    const retained = [...this.cache].map(([file, entry]) => {
      const sessionId = sessionIdOf(file);
      return {
        sessionId,
        bytes: (entry.bytes ?? 0) + historyBytes(this.history.get(sessionId)?.pages ?? []),
        usedAt: entry.usedAt ?? 0,
      };
    });
    for (const sessionId of historyEvictions(
      retained,
      this.protectedHistorySessions(),
      this.sessionCacheBudgetBytes(),
    )) {
      const session = sourceOf(sessionId);
      if (session) {
        this.cache.delete(session.file);
        this.noteChangedSession(session.file);
      }
      this.dropOlderHistory(sessionId);
    }
  }

  // Evict absent parsed windows and apply the retained-history budget. Trim small discovery caches against all present files.
  private evictCache(keep: SessionFile[], known: SessionFile[]): void {
    const live = new Set(known.map((s) => s.file));
    const historySources = [...(this.authoritativeCatalog ?? []), ...known];
    // Every membership check in this call shares one scope text and one set of source roots.
    const physical: PhysicalMembershipHeld = {};
    for (const file of [...this.cache.keys()]) {
      if (!live.has(file) && this.physicalMembershipOf(file, physical) === 'absent') {
        this.cache.delete(file);
        this.noteChangedSession(file);
      }
    }
    this.evictOverBudget(
      (file) => historySources.find((session) => session.file === file)?.sessionId ?? '',
      (sessionId) => historySources.find((candidate) => candidate.sessionId === sessionId),
    );
    // Per-source facts are pruned only while the catalog is authoritative. Before the first one, or after a workspace folder
    // change clears it, a selected-only refresh lists at most the selected sessions. A refresh that renders before metadata
    // lists a catalog that is not yet authoritative. Neither list shows that any other source is gone.
    if (this.authoritativeCatalog !== null) {
      // Include filtered Claude peer-wake files when retaining working-directory and human-prompt scan caches.
      const present = new Set([...known.map((s) => s.file), ...this.walkedClaude]);
      if (this.pruneDerivedTitles(present, physical)) {
        this.derivedCacheCheckpointState.markChanged();
      }
      for (const file of [...this.cwds.keys()]) {
        if (!present.has(file) && this.physicalMembershipOf(file, physical) === 'absent') {
          this.cwds.delete(file);
        }
      }
      for (const file of [...this.humanScans.keys()]) {
        if (!present.has(file) && this.physicalMembershipOf(file, physical) === 'absent') {
          this.humanScans.delete(file);
        }
      }
      for (const file of [...(this.savedPromptScans?.keys() ?? [])]) {
        if (!present.has(file) && this.physicalMembershipOf(file, physical) === 'absent') {
          this.savedPromptScans.delete(file);
        }
      }
    }
    const presentIds = new Set(known.map((session) => session.sessionId));
    for (const sessionId of [...this.history.keys()]) {
      if (!presentIds.has(sessionId) && this.membershipOf(sessionId) === 'absent') {
        this.dropOlderHistory(sessionId);
      }
    }
  }

  // Rendering never changes the source revision retained pages describe. Catalog metadata
  // can arrive behind or ahead of the accepted window, so only worker admission moves that
  // revision. This pass updates recency and applies the shared budget.
  private trimOlderHistory(sessions: readonly SessionFile[]): void {
    const now = Date.now();
    const selectedSessions = new Set(sessions.map((session) => session.sessionId));
    // Cancel an older-page request when its session is no longer selected in any host.
    if (this.historyRequest && !selectedSessions.has(this.historyRequest.sessionId)) {
      this.historyRequest.controller.abort();
      this.historyRequest = null;
    }
    for (const sessionId of selectedSessions) {
      const held = this.history.get(sessionId);
      if (held) {
        held.usedAt = now;
      }
    }
    const entries = [...this.history.values()].map((held) => ({
      sessionId: held.sessionId,
      bytes: historyBytes(held.pages),
      usedAt: held.usedAt,
    }));
    for (const sessionId of historyEvictions(
      entries,
      this.protectedHistorySessions(),
      this.sessionCacheBudgetBytes(),
    )) {
      this.dropOlderHistory(sessionId);
    }
  }

  // Admit the tail and retained pages as one revision. Metadata alone cannot prove an
  // append, and a proof for the cached tail cannot preserve pages from another revision.
  private updateHistoryAfterAcceptedWindow(
    sessionId: string,
    previous: CacheEntry | undefined,
    result: ProgressiveResult,
    selected: boolean,
    file: string,
  ): void {
    const held = this.history.get(sessionId);
    if (
      !previous ||
      result.revision === null ||
      result.value.kind !== 'window' ||
      (held && (held.size !== previous.revision.size || held.mtimeMs !== previous.revision.mtimeMs)) ||
      (held?.file !== undefined && held.file !== file) ||
      !preservesLoadedHistory(previous.revision, result, previous.checkpoint?.bodyHash)
    ) {
      if (held) {
        this.dropOlderHistory(sessionId);
      }
      return;
    }
    const now = Date.now();
    const current = { sessionId, size: result.revision.size, mtimeMs: result.revision.mtimeMs };
    let updated = historyStateAfterRevision(
      held ?? startSessionHistory<HistoryCursor>(current, now),
      current,
      true,
      result.value.read,
      selected ? now : (held?.usedAt ?? now),
    );
    if (!updated) {
      this.dropOlderHistory(sessionId);
      return;
    }
    if (selected && result.revision.size > previous.revision.size) {
      updated = retainDisplacedWindow(
        updated,
        previous.read,
        result.value.read,
        TRANSCRIPT_TURN_LIMIT,
        this.sessionCacheBudgetBytes(),
        now,
      );
    }
    if (held || updated.pages.length) {
      this.history.set(sessionId, { ...updated, file });
      // A new Claude window changes the turns the subagent split reads with the retained pages.
      if (updated.pages !== held?.pages || (updated.pages.length && result.value.read.turns[0]?.agent === 'claude')) {
        this.historyStructuralKeys.delete(sessionId);
      }
    }
  }

  // A budget change alone cannot move the revision retained pages describe. This runs only
  // the budget pass, so a setting change can never reset or trim pages by source revision.
  private evictOlderHistoryByBudget(): void {
    const entries = [...this.history.values()].map((held) => ({
      sessionId: held.sessionId,
      bytes: historyBytes(held.pages),
      usedAt: held.usedAt,
    }));
    for (const sessionId of historyEvictions(
      entries,
      this.protectedHistorySessions(),
      this.sessionCacheBudgetBytes(),
    )) {
      this.dropOlderHistory(sessionId);
    }
  }

  // The read failure of the session, when its file holds one for that session.
  private selectionFailureOf(session: { file: string; sessionId: string }) {
    const failure = this.selectionFailures?.get(session.file);
    return failure?.sessionId === session.sessionId ? failure : undefined;
  }

  // A panel draws the read failure of its session in the selection generation of the failure, at an unchanged revision.
  private drawnSelectionFailure(session: SessionFile): boolean {
    const failure = this.selectionFailureOf(session);
    return (
      !!failure &&
      failure.generation === this.selectionGeneration &&
      sameProgressiveRevision(failure.revision, this.revisionOf(session))
    );
  }

  // A selection clears the read failure of its own session. The failure of a session that another panel shows stays
  // drawn in the new selection generation with its reread record, and that panel does not read the failed window again.
  private carrySelectionFailures(selected: string | null): void {
    const shown = new Set(this.hostSessions?.values() ?? []);
    for (const [file, failure] of this.selectionFailures ?? []) {
      if (failure.sessionId === selected) {
        this.selectionFailures.delete(file);
      } else if (shown.has(failure.sessionId) && failure.generation === this.selectionGeneration - 1) {
        this.selectionFailures.set(file, { ...failure, generation: this.selectionGeneration });
        const reread = this.interruptedRereads?.get(file);
        if (reread?.generation === failure.generation)
          this.interruptedRereads.set(file, { ...reread, generation: this.selectionGeneration });
      }
    }
  }

  // A removed source takes its read failure and its reread record with it.
  // `listed` names every listed file by itself, so the check builds no set of `sources`.
  private dropRemovedSelectionFailures(
    sources: SessionFile[],
    listed: ReadonlyMap<string, SessionFile> | null = null,
  ): void {
    if (!this.selectionFailures?.size && !this.interruptedRereads?.size) return;
    const files = listed ?? new Set(sources.map((source) => source.file));
    for (const file of this.selectionFailures?.keys() ?? []) if (!files.has(file)) this.selectionFailures.delete(file);
    for (const file of this.interruptedRereads?.keys() ?? [])
      if (!files.has(file)) this.interruptedRereads.delete(file);
  }

  // Before a window request for another path, drop the pages that the previous path read.
  private dropHistoryOfOtherPath(session: SessionFile): void {
    if (historyOfOtherPath(this.history.get(session.sessionId), session.file)) this.dropOlderHistory(session.sessionId);
  }

  // Release the decoded body in the worker when no selected session reads its compressed rollout. The selection, a
  // reconciled selection, a removed source and a window of another path all reach this check.
  private releaseUnselectedCompressedBody(): void {
    if (!this.compressedBodyFile) return;
    const selected = new Set([this.showing, ...(this.hostSessions?.values() ?? [])]);
    if (
      this.authoritativeCatalog?.some(
        (source) => source.file === this.compressedBodyFile && selected.has(source.sessionId),
      )
    )
      return;
    const file = this.compressedBodyFile;
    this.compressedBodyFile = null;
    this.progressiveWorker.releaseCompressedBody(file);
  }

  // A compressed checkpoint passes only for an equal physical revision.
  private windowCheckpoint(session: SessionFile, held: CacheEntry | undefined): ProgressiveCheckpoint | undefined {
    if (!held) return undefined;
    return !isCompressedRollout(session.file) || sameProgressiveRevision(held.revision, this.revisionOf(session))
      ? held.checkpoint
      : undefined;
  }

  // A complete compressed window clears the hash check of its selection. A partial one keeps it and reads the window
  // again after 10 s, 60 s and 600 s. Skipped records are named once for each path.
  private acceptCompressedWindow(
    session: SessionFile,
    value: Extract<import('./progressiveworker').ProgressiveValue, { kind: 'window' }>,
    sessionId: string,
    generation: number,
  ): void {
    if (!isCompressedRollout(session.file)) return;
    if (value.skippedRecords) this.nameCompressedSkips(session.file, value.skippedRecords);
    if (value.partial === undefined) {
      if (this.compressedCheck === generation) this.compressedCheck = null;
      return;
    }
    if (this.compressedCheck !== generation) return;
    const retry =
      this.compressedRetry?.generation === generation ? this.compressedRetry : { generation, count: 0, timer: null };
    const delay = COMPRESSED_RETRY_MS[retry.count];
    if (delay === undefined || retry.timer) return;
    retry.count++;
    retry.timer = setTimeout(() => {
      retry.timer = null;
      if (this.disposed || this.selectionGeneration !== generation || this.showing !== sessionId) return;
      void this.completeSelectedWindow(sessionId, generation);
    }, delay);
    this.compressedRetry = retry;
  }

  // The output channel names each compressed rollout with a dropped record once.
  private nameCompressedSkips(file: string, skippedRecords: number): void {
    if (this.compressedSkipsNamed.has(file)) return;
    this.compressedSkipsNamed.add(file);
    this.performanceOutput ??= vscode.window.createOutputChannel('Arc');
    this.performanceOutput.appendLine(
      `Arc left out ${skippedRecords} oversized ${skippedRecords === 1 ? 'record' : 'records'} of the compressed Codex session ${file}.`,
    );
  }

  private noteCompressedDecoderMissing(): void {
    if (this.compressedDecoderNamed || compressedRolloutsReadable()) return;
    this.compressedDecoderNamed = true;
    this.performanceOutput ??= vscode.window.createOutputChannel('Arc');
    this.performanceOutput.appendLine(
      `Arc cannot open compressed Codex sessions, because this editor runs Node.js ${process.versions.node}. They open with Node.js 22.15 or later.`,
    );
  }

  private dropOlderHistory(sessionId: string): void {
    this.history.delete(sessionId);
    this.historyStructuralKeys.delete(sessionId);
    if (this.historyRequest?.sessionId === sessionId) {
      this.historyRequest.controller.abort();
      this.historyRequest = null;
    }
  }

  private collect(
    sessions: SessionFile[],
    clock?: number,
    liveChildren?: ReadonlyMap<string, readonly string[]>,
    checkCommits = true,
  ): RenderCard[] {
    // Rebuild card-to-turn references from the current selected windows.
    this.turnsByKey.clear();
    const ordinary = { maxTurns: TRANSCRIPT_TURN_LIMIT, tailBytes: TRANSCRIPT_TAIL_BYTES };
    const turns: Turn[] = [];
    const compactions: Compaction[] = [];
    const parsedCacheRevisions = new Map<string, Pick<RevisionedRailCacheMark, 'mtimeMs' | 'size'>>();
    const lastReportedModels = new Map<string, string | null>();
    let listedMaxTurns = 0;
    for (const session of this.readWindows.keys()) {
      if (this.membershipOf(session) !== 'unknown') this.readWindows.delete(session);
    }
    // Update retained-page recency and apply the shared budget before collecting selected windows.
    this.trimOlderHistory(sessions);
    for (const session of sessions) {
      const window = this.readFor(session, ordinary.maxTurns, ordinary.tailBytes, checkCommits);
      const read = window.read;
      lastReportedModels.set(session.sessionId, read.lastReportedModel ?? null);
      parsedCacheRevisions.set(session.sessionId, window.revision);
      // Include retained pages for each selected session. Unselected sessions retain pages without drawing them.
      const older = historyRecordsOutside(this.history.get(session.sessionId)?.pages ?? [], read);
      // The budget admits the tail and retained pages for every session visible in a host.
      // Without their combined size, navigating one panel would cut a peer panel to one card.
      listedMaxTurns += Math.max(window.maxTurns, read.turns.length + older.turns.length);
      this.readWindows.set(session.sessionId, {
        readBytes: read.readBytes,
        turnLimitReached: read.turnLimitReached,
        // Count the tail and retained pages together for the history sentinel.
        loadedTurns: read.turns.length + older.turns.length,
      });
      turns.push(...read.turns, ...older.turns);
      compactions.push(...read.compactions, ...older.compactions);
    }
    turns.sort((a, b) => b.startedAt - a.startedAt);
    // Keep selected-window references for diagnostics before the card budget limits the payload.
    this.parsedRefs = turns.map((t) => ({
      key: turnKey(t),
      sessionId: t.sessionId,
      startedAt: t.startedAt,
      kind: 'turn',
    }));
    // Derive completion markers and each session's newest records from the accepted turns.
    this.turnMarks = turns.map((t) => ({ id: turnKey(t), agent: t.agent, finished: t.finished }));
    const currentRecords = currentRecordsBySession(turns, compactions);
    const heldNewest = this.newestBySession;
    this.newestBySession = currentRecords.newestTurns;
    for (const [session, newest] of heldNewest) {
      if (!this.newestBySession.has(session) && this.membershipOf(session) === 'unknown')
        this.newestBySession.set(session, newest);
    }
    this.composerRuntime = composerRuntimeBySession(turns, currentRecords.newestCompactions, lastReportedModels);
    // Build recorded prompt recall in newest-first order, including messages submitted during a turn.
    this.promptsBySession.clear();
    for (const t of turns) {
      if (!this.newestBySession.has(t.sessionId)) {
        this.newestBySession.set(t.sessionId, t);
      }
      this.promptsBySession.set(t.sessionId, recallPromptsOf(this.promptsBySession.get(t.sessionId) ?? [], t));
    }
    // Prune recorded submissions from persisted recall. Keep the in-memory submitted text for this provider's remaining lifetime.
    // The in-memory book keeps recorded prompts, so compare the pruned book with the stored book. A book whose save is in flight
    // is not saved again, and a failed save is retried on the next refresh.
    if (Object.keys(this.sentPrompts).length) {
      // This method only serializes the pruned book, and writeDrafts stores it without a copy.
      const prunedSent = sentPromptsToSave(this.sentPrompts, this.promptsBySession);
      const pruned = JSON.stringify(prunedSent);
      if (pruned !== this.storedSentPrompts && pruned !== this.savingSentPrompts) {
        this.savingSentPrompts = pruned;
        const settled = () => {
          if (this.savingSentPrompts === pruned) this.savingSentPrompts = undefined;
        };
        void this.writeDrafts(prunedSent).then(settled, settled);
      }
    }
    this.newestCompactionBySession = currentRecords.newestCompactions;
    // Apply the display budget while preserving selected-session priority and each session's newest turn.
    const listed = turnBudget(turns, listedMaxTurns, this.showing);
    const byId = new Map(sessions.map((s) => [s.sessionId, s]));
    // Resolve session names consistently for turn and compaction cards.
    this.observeParsedNames(listed, byId);
    const codexTitles = new Map<string, string>();
    for (const turn of listed) {
      if (turn.agent !== 'claude' && turn.sessionTitle) {
        codexTitles.set(turn.sessionId, turn.sessionTitle);
      }
    }
    const titleOf = (sessionId: string): string => this.headingTitle(sessionId, byId, codexTitles);

    // Derive current-window figures from budgeted turns and compactions. The heading receives lifetime cost and turn count separately.
    this.statsBySession = statsBySession(listed, compactions);
    const parsedCacheFacts = new Map<string, { turns: Turn[]; compactions: Compaction[] }>();
    for (const turn of listed) {
      const held = parsedCacheFacts.get(turn.sessionId);
      if (held) {
        held.turns.push(turn);
      } else {
        parsedCacheFacts.set(turn.sessionId, { turns: [turn], compactions: [] });
      }
    }
    for (const compaction of compactions) {
      const held = parsedCacheFacts.get(compaction.sessionId);
      if (held) {
        held.compactions.push(compaction);
      }
    }
    this.parsedRailCaches = Object.fromEntries(
      [...parsedCacheFacts].flatMap(([sessionId, facts]) => {
        const revision = parsedCacheRevisions.get(sessionId);
        return revision
          ? [
              [
                sessionId,
                {
                  mark: railCacheMarkOf(facts),
                  ...revision,
                },
              ],
            ]
          : [];
      }),
    );

    const now = clock ?? Date.now();
    // Retain the rendering clock for later status-change comparisons.
    this.collectedAt = now;
    // Use filenames for workspace files and full paths for files outside the open folders.
    const folders = this.folders();
    const cards = this.drawTurnCards(listed, titleOf, now, folders, liveChildren);
    this.compactionsByCard = new Map();
    // Omit compactions older than every displayed turn. Find the minimum timestamp because the budgeted list is not globally sorted.
    const oldest = listed.length ? listed.reduce((low, t) => Math.min(low, t.startedAt), Infinity) : 0;
    for (const c of compactions) {
      if (c.at < oldest) {
        continue;
      }
      const card = this.renderCompactionCard(c, titleOf(c.sessionId), now);
      this.compactionsByCard.set(card.key, c);
      cards.push(card);
    }
    return groupBySession(orderTimelineEntries(cards));
  }

  // The turn cards of the listed turns. The newest turn of each session is its latest card.
  private drawTurnCards(
    listed: readonly Turn[],
    titleOf: (sessionId: string) => string,
    now: number,
    folders: string[],
    liveChildren: ReadonlyMap<string, readonly string[]> = this.liveOpenChildren(now),
  ): (RenderCard & { at: number; turnId?: string; preparesTurnId?: string })[] {
    const newestOf = newestPerSession(listed);
    // Include live background children on launching cards and carried children on each session's newest card.
    const runningSessions = this.runningSessions();
    // Dispatched rows share session-list status, including work still running in subagents or background commands.
    const dispatchStatuses = this.railStatuses(now, undefined, liveChildren).statuses;
    // Read at most once for the batch, and only when a card counts a dispatched session. Each
    // card looks up only its own session's contributions.
    let batchCosts: ReturnType<typeof this.dispatchedTurnCosts> | undefined;
    const dispatchedCosts = () => (batchCosts ??= this.dispatchedTurnCosts());
    // The session cache-expiry facts are also read once for the batch.
    let batchExpiry: ReturnType<typeof this.lifetimeFiguresBySession>['cacheExpiryFacts'] | undefined;
    const cacheExpiryFacts = () => (batchExpiry ??= this.cardLifetimeFigures().cacheExpiryFacts);
    const childCosts = this.childExpiryCosts(listed, cacheExpiryFacts(), now, liveChildren);
    this.drawnOpenChildren = openChildrenKey(liveChildren, this.liveBackgroundCommands(now));
    return listed.map((recordedTurn) => {
      const latest = newestOf.get(recordedTurn.sessionId) === recordedTurn.startedAt;
      const card = this.renderTurnCard(
        recordedTurn,
        latest,
        titleOf(recordedTurn.sessionId),
        now,
        folders,
        runningSessions,
        liveChildren,
        dispatchStatuses,
        dispatchedCosts,
        cacheExpiryFacts,
        childCosts,
      );
      return { ...card, at: recordedTurn.startedAt, turnId: recordedTurn.promptId };
    });
  }

  private renderTurnCard(
    recordedTurn: Turn,
    latest: boolean,
    title: string,
    now: number,
    folders: string[] = this.folders(),
    runningSessions: ReadonlySet<string> = this.runningSessions(),
    liveChildren: ReadonlyMap<string, readonly string[]> = new Map(),
    dispatchStatuses: ReturnType<typeof sessionStatusOf> = this.railStatuses(now).statuses,
    // Activity redraws retain dispatched costs through the same contribution lookup as complete card renders.
    dispatchedCosts: () => Readonly<Record<string, Readonly<Record<string, DispatchedSessionCost>>>> = () =>
      this.dispatchedTurnCosts(),
    cacheExpiryFacts: () => Readonly<Record<string, Readonly<CacheExpiryFacts>>> = () =>
      this.cardLifetimeFigures().cacheExpiryFacts,
    childCosts?: ReadonlyMap<string, ChildExpiryCost>,
  ): RenderCard {
    const activeTurn = latest ? this.withActivity(recordedTurn) : recordedTurn;
    const rate =
      activeTurn.agent === 'claude' && this.responseRates?.length
        ? responseRateForTurn(activeTurn, this.responseRates)
        : activeTurn.outputRate;
    // A rate from the live join replaces the transcript's request-timed rate and names its own interval.
    const turn: Turn = rate
      ? {
          ...activeTurn,
          outputRate: rate,
          ...(rate !== activeTurn.outputRate ? { outputRateBasis: 'stream' as const } : {}),
        }
      : activeTurn;
    const callIds = new Set([
      ...(turn.dispatchToolUseIds ?? []),
      ...turn.steps.map((step) => step.sourceId).filter((id): id is string => !!id),
    ]);
    // The cost figure counts every dispatched session the turn started, directly or through one
    // of its subagents, on the card of its first receipt. A session with no contribution yet
    // marks the figure as a lower bound while the ledger or dispatch discovery catches up.
    const counted = this.dispatchedCostsForTurn(turn, dispatchedCosts);
    if (counted.length || this.dispatchedCardPrints?.has(turnKey(recordedTurn))) {
      (this.dispatchedCardPrints ??= new Map()).set(
        turnKey(recordedTurn),
        dispatchedCostPrint(counted, this.projectSpendHydrated, this.dispatchedDiscoveryWaiting()),
      );
    }
    const expiry = this.cardCacheExpiryWarning(recordedTurn, turn, cacheExpiryFacts, childCosts, now);
    // Only prompt activity supplies text under You asked. Compaction activity carries no prompt text.
    const card = toCard(
      turn,
      latest,
      now,
      folders,
      pressOfKind(this.live[turn.sessionId] ?? [], 'prompt'),
      runningSessions.has(turn.sessionId),
      new Set(liveChildren.get(turn.sessionId)),
      counted,
      expiry,
      this.modelLabels,
    );
    const matches = (this.claudeChildReferences ?? []).filter(
      (reference) =>
        reference.kind === 'dispatch' &&
        reference.parentSessionId === turn.sessionId &&
        reference.toolUseIds.some((id) => callIds.has(id)),
    );
    const dispatched = [...new Map(matches.map((reference) => [reference.sessionId, reference])).values()].map(
      (reference) => {
        const facts = this.dispatchFacts?.get(reference.sessionId);
        let spend: AgentSpend = facts?.spend ?? { models: [], effort: null, found: false, partial: false };
        const state = dispatchedState(dispatchStatuses.get(reference.sessionId));
        if (state !== 'running' && (spend.commitIntents?.length || spend.commits?.length)) {
          const owner: Turn = {
            ...turn,
            commits: [...(spend.commits ?? [])],
            commitIntents: spend.commitIntents,
            agents: [],
            landingIntents: [],
            landings: [],
          };
          this.repositoryCommits.apply([owner], folders);
          spend = {
            ...spend,
            commits: owner.commits,
            artifacts: spend.artifacts
              ? withRecoveredCommits(spend.artifacts, owner.commits, sameCommitSha)
              : undefined,
          };
        }
        return dispatchedAgentCard(
          reference.sessionId,
          (reference.kind === 'dispatch' ? reference.name : null) || reference.sessionId,
          spend,
          state,
          facts?.startedAt ?? null,
          facts?.endedAt ?? null,
          facts?.toolUses ?? 0,
          folders,
          now,
          reference.kind === 'dispatch' ? reference.agent : turn.agent,
          undefined,
          this.modelLabels,
        );
      },
    );
    if (dispatched.length) {
      card.dispatched = dispatched;
      card.chips.push(dispatchedChip(dispatched));
    }
    card.sessionTitle = title;
    this.turnsByKey.set(card.key, turn);
    return {
      ...card,
      // Render earlier answers as markdown before sending their HTML to the panel.
      earlierAnswers: card.earlierAnswers.map((answer) => ({
        ...answer,
        summaryHtml: renderRichMarkdown(answer.summary),
      })),
      // Every mid-turn message is markdown too, and the section draws only rendered html.
      saidMessages: card.saidMessages.map((said) => ({
        ...said,
        summaryHtml: renderRichMarkdown(said.text),
      })),
      activity: card.activity.map((row) =>
        row.kind === 'message' ? { ...row, summaryHtml: renderRichMarkdown(row.text!) } : row,
      ),
      summaryHtml: renderRichMarkdown(turn.summary),
    };
  }

  // Resolve response image URIs for each webview's resource access.
  private imagesFor(webview: vscode.Webview): ImageResolver {
    const folders = this.folders();
    return (target) => {
      const file = imageFileFor(target, folders);
      return file ? { src: webview.asWebviewUri(vscode.Uri.file(file)).toString(), path: file } : null;
    };
  }

  // Resolve response images and file icons per host. Preserve existing badges and rerender markdown only when it contains image references.
  private themedFor(cards: RenderCard[], webview: vscode.Webview, light: boolean): RenderCard[] {
    const resolveImage = this.imagesFor(webview);
    return cards.map((card) => {
      const drawn = this.picturedFor(card, resolveImage);
      if (drawn.kind !== 'turn' || !drawn.files.length) {
        return drawn;
      }
      const files = drawn.files.map((file) => {
        const themed = this.icons.iconFor(file.path, webview, light);
        // Apply theme values to a copy because file-type icons are shared table entries.
        return themed ? { ...file, icon: { ...file.icon, ...themed } } : file;
      });
      return { ...drawn, files };
    });
  }

  // Resolve images in summaries, earlier answers, and mid-turn messages for this host. Other text retains its host-independent rendered HTML.
  private picturedFor(card: RenderCard, resolveImage: ImageResolver): RenderCard {
    if (card.kind !== 'turn') {
      return hasImageReference(card.summary)
        ? { ...card, summaryHtml: renderRichMarkdown(card.summary, resolveImage) }
        : card;
    }
    const inSummary = hasImageReference(card.summary);
    const inAnswers = card.earlierAnswers.some((answer) => hasImageReference(answer.summary));
    const inSaid = card.saidMessages.some((said) => hasImageReference(said.text));
    if (!inSummary && !inAnswers && !inSaid) {
      return card;
    }
    return {
      ...card,
      summaryHtml: inSummary ? renderRichMarkdown(card.summary, resolveImage) : card.summaryHtml,
      earlierAnswers: inAnswers
        ? card.earlierAnswers.map((answer) =>
            hasImageReference(answer.summary)
              ? { ...answer, summaryHtml: renderRichMarkdown(answer.summary, resolveImage) }
              : answer,
          )
        : card.earlierAnswers,
      saidMessages: inSaid
        ? card.saidMessages.map((said) =>
            hasImageReference(said.text) ? { ...said, summaryHtml: renderRichMarkdown(said.text, resolveImage) } : said,
          )
        : card.saidMessages,
      activity: (card.activity ?? []).map((row) =>
        row.kind === 'message' && hasImageReference(row.text!)
          ? { ...row, summaryHtml: renderRichMarkdown(row.text!, resolveImage) }
          : row,
      ),
    };
  }

  // Focus the target editor group before opening a multi-file diff.
  private async focusColumn(beside = false): Promise<void> {
    // Reuse a valid previous beside column. Otherwise split once and remember the new active group.
    if (beside) {
      const reuse = besideColumn({
        last: this.lastBeside,
        groups: vscode.window.tabGroups.all.map((g) => g.viewColumn),
        panel: this.editorPanel?.viewColumn ?? null,
      });
      const focus = reuse === null ? undefined : FOCUS_GROUP[reuse - 1];
      if (focus) {
        await vscode.commands.executeCommand(focus);
        return;
      }
      await vscode.commands.executeCommand('workbench.action.splitEditorRight');
      // The split makes the new group active, which is the only record of where it went.
      this.lastBeside = vscode.window.tabGroups.activeTabGroup.viewColumn;
      return;
    }
    const group = FOCUS_GROUP[this.column() - 1];
    if (group) {
      await vscode.commands.executeCommand(group);
    }
  }

  // The results of one search query, posted to the panel.
  private answerSearch(query: string, retained = false, walked = false): void {
    // Retained matching admits cached files from the accepted scoped catalog without revalidating files.
    const repository = retained ? this.repositoryScope.snapshot(this.folders()) : null;
    const roots = JSON.stringify(repository?.roots ?? []);
    const accepted = repository?.ready && this.authoritativeCatalogScope === roots ? this.authoritativeCatalog : null;
    const retainedSessions = retained
      ? accepted
        ? this.sessionPageIndexFor(accepted, roots, repository?.roots ?? []).scoped
        : []
      : null;
    const admitted = retainedSessions ? new Set(retainedSessions.map((source) => source.file)) : null;
    const entries = retained
      ? [...this.corpus.entries()].filter(([file]) => admitted?.has(file)).flatMap(([, source]) => source.entries)
      : this.searchCorpus(this.showing, walked);
    const scope = searchScope(entries, this.showing);
    // Apply current labels, pins, archive state, and agent-run classification at search time. Transcript revisions do not track reader state.
    // `panelAgentRun` gives `is:agentrun` the answer the session list gives for the same session.
    const archived = this.archivedSessions();
    const sessions = retainedSessions ?? this.allSessions(walked ? 'settled' : true);
    const parentEdges = this.sessionParentEdges(sessions).edges;
    const runs = new Map(sessions.map((session) => [session.sessionId, this.agentRunFor(session, parentEdges)]));
    const labelled = scope.entries.map((e) => {
      const labels = labelsOf(this.saved.labels, e.sessionId);
      const away = archived.has(e.sessionId);
      return {
        ...e,
        labels,
        archived: away,
        runByAgent: panelAgentRun(
          runs.get(e.sessionId) ?? null,
          away,
          this.pinnedTop.has(e.sessionId),
          labels.length > 0,
        ),
      };
    });
    const hits = searchTurns(labelled, query, Date.now(), this.sessionQueryContext());
    void this.post({ type: 'results', query, hits, scope: searchScopeName(scope) });
    if (!retained && this.membershipCoverage?.status !== 'complete') this.refreshFrom('search');
  }

  // Populate the bounded search corpus only for an explicit content search, outside polling and rendering.
  // After a walk ended, `walked` reads the catalog that the walk committed instead of reading the sources again.
  private searchCorpus(only: string | null = null, walked = false): SearchEntry[] {
    const all = this.allSessions(walked ? 'settled' : false, false, undefined, undefined, 'requested:search');
    // Refresh Codex names before filing search results.
    this.threadNames = readThreadNames(codexSessionIndexPath(), this.threadNames, (name, run) =>
      this.hostStep(name, run),
    );
    const live = new Set(all.map((f) => f.file));
    for (const file of [...this.corpus.keys()]) {
      if (!live.has(file) && this.physicalMembershipOf(file) === 'absent') {
        this.corpus.delete(file);
      }
    }
    const out: SearchEntry[] = [];
    for (const session of all) {
      // Skip unselected files before reading their text. Cache trimming still uses the whole catalog.
      if (only && session.sessionId !== only) {
        continue;
      }
      // Content search reads plain transcripts only, so it skips a compressed rollout.
      if (isCompressedRollout(session.file)) continue;
      const held = this.corpus.get(session.file);
      // Compare size and mtime so appends within one timestamp tick invalidate cached entries.
      if (held && held.mtimeMs === session.mtimeMs && held.size === session.size) {
        // Refresh cached entries' names without rereading unchanged transcript text.
        const named = this.sessionLabel(session).label;
        for (const entry of held.entries) {
          entry.sessionTitle = named;
        }
        out.push(...held.entries);
        continue;
      }
      // Search has a separate read window and cache so it does not replace selected-session reads.
      const read =
        session.agent === 'codex'
          ? readCodexSession(session.file, session.sessionId, {
              maxTurns: Number.MAX_SAFE_INTEGER,
              tailBytes: SEARCH_TAIL_BYTES,
            })
          : readSession(session.file, session.sessionId, {
              maxTurns: Number.MAX_SAFE_INTEGER,
              tailBytes: SEARCH_TAIL_BYTES,
              childTranscript: session.childTranscript === true,
              turnsOnly: true,
              boundedRepeated: true,
            });
      if (session.agent === 'claude') {
        this.observeParsedNames(read.turns, new Map([[session.sessionId, session]]));
      }
      const title = this.sessionLabel(session).label;
      const entries: SearchEntry[] = read.turns.map((turn) => ({
        key: turnKey(turn),
        sessionId: turn.sessionId,
        sessionTitle: title,
        agent: AGENT_NAMES[turn.agent],
        startedAt: turn.startedAt,
        // Include initial and later prompts, plus earlier and final responses, in searchable text.
        prompt: searchablePrompt(turn),
        ...(turn.origin === 'scheduled' ? { scheduledPrompt: turn.prompt } : {}),
        summary: searchableSummary(turn),
        // Report whether this search read reached the transcript's beginning, independently of retained timeline pages.
        whole: read.readBytes >= session.size,
      }));
      this.corpus.set(session.file, { mtimeMs: session.mtimeMs, size: session.size, entries });
      out.push(...entries);
    }
    return out;
  }

  private manifestFor(sessionId: string): Manifest | null {
    return readManifest(path.join(this.storeRootDir, sessionId, 'manifest.json'));
  }

  // The snapshot-store entry for a file, when that file is still awaiting review.
  private pendingEntry(sessionId: string, filePath: string): ManifestEntry | null {
    return pendingIn(this.manifestFor(sessionId), filePath);
  }

  // Include a content digest in diff-side URIs so VS Code caches distinct text as distinct virtual documents.
  private sideUri(filePath: string, side: 'before' | 'after', text: string): vscode.Uri {
    const version = crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
    return turnFileUri(filePath, side, version);
  }

  // Retain all sides of this diff before trimming older entries. The current diff can exceed the byte budget without evicting itself.
  private keepSides(sides: { key: string; text: string }[]): void {
    const fresh = new Set<string>();
    for (const { key, text } of sides) {
      const already = this.patches.get(key);
      if (already !== undefined) {
        this.patchBytes -= Buffer.byteLength(already);
        this.patches.delete(key);
      }
      this.patches.set(key, text);
      this.patchBytes += Buffer.byteLength(text);
      fresh.add(key);
    }
    for (const key of [...this.patches.keys()]) {
      if (this.patchBytes <= PATCH_BUDGET_BYTES) {
        break;
      }
      if (fresh.has(key)) {
        continue;
      }
      const stale = this.patches.get(key);
      if (stale === undefined) {
        continue;
      }
      this.patchBytes -= Buffer.byteLength(stale);
      this.patches.delete(key);
    }
  }

  // The verified child transcript behind a child's summary, or null when Arc cannot prove the child belongs to this session.
  private childEditSource(
    session: SessionFile,
    agent: import('./transcript').TurnAgent,
    metas: ClaudeSubagentMetaReader,
  ): ChildEditSource | null {
    if (!agent.artifacts) return null;
    const ref = {
      id: agent.id,
      toolUseId: agent.toolUseId,
      name: agent.description,
      path: agent.agentType,
      status: agent.status,
    };
    if (session.agent === 'claude') {
      const file = this.agentFile(session, ref, metas);
      return file ? { agent: 'claude', file, revision: agent.artifacts.revision } : null;
    }
    // The resolver that attributes child spend proves ownership, including a child whose launch ID the parent recorded but whose own record names no parent.
    const child = codexSubagentFor(this.codexSubagents, session.sessionId, ref);
    return child
      ? {
          agent: 'codex',
          file: child.file,
          revision: agent.artifacts.revision,
          threadId: child.threadId,
          parentThreadId: child.parentThreadId,
        }
      : null;
  }

  // Start a Files or Open the changes press. A newer press cancels this one until its editor opens.
  private beginFileAction(): AbortController {
    this.fileAction?.abort();
    const action = new AbortController();
    this.fileAction = action;
    return action;
  }

  private endFileAction(action: AbortController): void {
    if (this.fileAction === action) this.fileAction = null;
  }

  // Build the recorded sides of a card's file rows from every verified contributor behind each row: the parent turn and its children.
  // Rows that `wanted` rejects get no sides and cause no read. A row lacks sides when a contributor is unverified or its record is too large.
  // Returns null when the press is cancelled, a read misses its deadline, or a child record, the turn, or its contributors change before publishing.
  private async contributedSides(
    sessionId: string,
    cardKey: string,
    wanted: (row: TurnFileContributors) => boolean,
    controller: AbortController,
  ): Promise<Array<{ row: TurnFileContributors; sides?: FileSides | null }> | null> {
    const deadline = setTimeout(() => controller.abort(), ACTION_READ_DEADLINE_MS);
    // One signature covers the turn's identity, each row with a digest of its parent edits, and each wanted contributor's verified source and revision.
    // The digest holds the edit content, because a refresh can replace a parent's edits without changing their paths or count.
    const select = () => {
      const turn = this.turnsByKey.get(cardKey);
      const session = this.allSessions(true).find((one) => one.sessionId === sessionId);
      if (!turn || !session) return null;
      const metas = claudeSubagentMetaReader();
      const rows = turnFileContributors(turn).map((row) => {
        const asked = wanted(row);
        return {
          row,
          asked,
          sources: asked ? row.agents.map((agent) => this.childEditSource(session, agent, metas)) : [],
        };
      });
      const parentEdits = (row: TurnFileContributors) =>
        row.parent ? crypto.createHash('sha1').update(JSON.stringify(row.parent.edits)).digest('hex') : null;
      const signature = JSON.stringify([
        session.file,
        turn.sessionId,
        turn.promptId,
        turn.startedAt,
        turn.endedAt,
        rows.map(({ row, asked, sources }) => [row.key, asked, parentEdits(row), sources]),
      ]);
      return { turn, rows, signature };
    };
    try {
      const selected = select();
      if (!selected) return null;
      const requests = new Map<string, { source: ChildEditSource; keys: Set<string> }>();
      for (const { row, sources } of selected.rows) {
        for (const source of sources) {
          if (!source) continue;
          const held = requests.get(source.file) ?? { source, keys: new Set<string>() };
          held.keys.add(row.key);
          requests.set(source.file, held);
        }
      }
      const replies = new Map<string, Map<string, ChildFileEdits> | null>();
      for (const [file, { source, keys }] of requests) {
        const result = await this.progressiveWorker.run(
          { kind: 'child-file-edits', source, keys: [...keys], folders: this.folders() },
          0,
          controller.signal,
        );
        if (controller.signal.aborted || result?.value.kind !== 'child-file-edits') return null;
        const reply = result.value;
        if (reply.source.file !== file || reply.source.revision !== source.revision) return null;
        if (reply.status === 'stale' || reply.status === 'cancelled') return null;
        replies.set(file, reply.status === 'complete' ? new Map(reply.files.map((one) => [one.key, one])) : null);
      }
      // Publish only for the same turn, contributors, and child revisions the reads used.
      if (controller.signal.aborted || select()?.signature !== selected.signature) return null;
      const turn = selected.turn;
      return selected.rows.map(({ row, asked, sources }) => {
        if (!asked) return { row };
        const contributions: FileContribution[] = [];
        if (row.parent?.edits.length) {
          contributions.push({ edits: row.parent.edits, startedAt: turn.startedAt, endedAt: turn.endedAt });
        }
        for (const source of sources) {
          const edits = source ? replies.get(source.file) : null;
          if (!edits) return { row, sides: null };
          const found = edits.get(row.key);
          if (found) contributions.push(found);
        }
        return { row, sides: contributedFileSides(contributions) };
      });
    } finally {
      clearTimeout(deadline);
    }
  }

  // Open a multi-file diff of the card's Files rows using pending snapshots, recorded whole-file content, or recorded edit regions.
  // The title identifies less exact sources and counts rows without saved changes.
  private async openTurnDiff(sessionId: string, cardKey: string, headline: string, beside = false): Promise<void> {
    const action = this.beginFileAction();
    try {
      await this.openContributedDiff(sessionId, cardKey, headline, beside, action);
    } finally {
      this.endFileAction(action);
    }
  }

  private async openContributedDiff(
    sessionId: string,
    cardKey: string,
    headline: string,
    beside: boolean,
    action: AbortController,
  ): Promise<void> {
    // Read the manifest once for the complete multi-file diff.
    const manifest = this.manifestFor(sessionId);
    const rows = await this.contributedSides(sessionId, cardKey, (row) => !pendingIn(manifest, row.path), action);
    if (!rows?.length) {
      return;
    }
    const resources: [vscode.Uri, vscode.Uri, vscode.Uri][] = [];
    const sidesToKeep: { key: string; text: string }[] = [];
    let againstBaseline = 0;
    let asHunks = 0;
    let unsaved = 0;
    for (const { row, sides } of rows) {
      const pending = pendingIn(manifest, row.path);
      if (pending) {
        againstBaseline++;
        // Use the snapshot entry's canonical file path for resource labels and both diff sides.
        const live = vscode.Uri.file(pending.path);
        resources.push([live, baselineUri(pending.snapshot, pending.path), live]);
        continue;
      }
      // A row with no recorded change, such as a file the shell named without hunks, would open as an empty pair.
      if (!sides) {
        unsaved++;
        continue;
      }
      if (sides.source === 'hunks') {
        asHunks++;
      }
      const before = this.sideUri(row.path, 'before', sides.before);
      const after = this.sideUri(row.path, 'after', sides.after);
      sidesToKeep.push({ key: before.toString(), text: sides.before });
      sidesToKeep.push({ key: after.toString(), text: sides.after });
      // The resource is the live file, so the entry is labelled with the real filename.
      resources.push([vscode.Uri.file(row.path), before, after]);
    }
    if (!resources.length) {
      void vscode.window.showInformationMessage(
        'Arc: The files of this turn are no longer available, and this turn has no saved diff for them.',
      );
      return;
    }
    this.keepSides(sidesToKeep);
    const title = diffTitle(headline, againstBaseline, asHunks, unsaved);
    // `vscode.changes` opens in the focused group and accepts no column option. Focus the destination first.
    await this.focusColumn(beside);
    if (action.signal.aborted) return;
    // Each multi-file diff opens a new editor because its document identity is generated by VS Code.
    await vscode.commands.executeCommand('vscode.changes', title, resources);
  }

  // Parse messages before dispatch. Exhaustive variant handlers keep the host aligned with the panel protocol.
  private async onMessage(raw: unknown, host: PanelHost): Promise<void> {
    const selectionArrivedAt =
      raw && typeof raw === 'object' && 'type' in raw && (raw.type === 'showSession' || raw.type === 'showReaderParent')
        ? performance.timeOrigin + performance.now()
        : undefined;
    const parsed = parsePanelToHost(raw);
    const browserSession = parsed && 'session' in parsed ? parsed.session : null;
    const message =
      parsed && 'session' in parsed
        ? {
            ...parsed,
            session:
              parsed.type === 'showReaderParent' || (parsed.type === 'showSession' && parsed.responseLink === true)
                ? resolveSessionAlias(this.sessionAliases, parsed.session)
                : this.panelSession(parsed.session, host),
          }
        : parsed;
    if (!message) {
      this.health?.event('parseRejected');
      const named = raw !== null && typeof raw === 'object' ? (raw as { type?: unknown }).type : raw;
      console.warn('Arc: a message from the panel was not understood, so nothing was done.', named);
      return;
    }
    this.usageMetrics?.message(message);
    if (message.type === 'health') {
      const panel = this.healthPanel(host);
      if (message.sequence > panel.ack && message.sequence <= panel.sent) {
        panel.ack = message.sequence;
        if (panel.ack === panel.sent) panel.posting = false;
        this.health?.event('ack', panel.id, undefined, message.sequence);
      }
      return;
    }
    if (message.type === 'ready' && (this.disposed || !this.hosts.includes(host))) return;
    if (message.type === 'ready' && this.readerPages?.has(host)) {
      const page = this.readerPages.get(host)!;
      if (page.id !== message.readerPageId || !message.readerDocumentId) return;
      if (page.documentId === message.readerDocumentId) return;
      if (
        !message.readerChallenge ||
        page.pending?.documentId !== message.readerDocumentId ||
        page.pending.challenge !== message.readerChallenge
      ) {
        const pending =
          page.pending?.documentId === message.readerDocumentId
            ? page.pending
            : { documentId: message.readerDocumentId, challenge: crypto.randomBytes(16).toString('hex') };
        page.pending = pending;
        await this.sendToHost(host, {
          type: 'readerDocument',
          readerPageId: page.id,
          documentId: pending.documentId,
          challenge: pending.challenge,
        });
        return;
      }
      page.documentId = message.readerDocumentId;
      page.pending = undefined;
      page.sequence = 0;
      this.readyHosts.delete(host);
    }
    if (message.type !== 'ready' && message.type !== 'importPromptRecovery' && !this.readyHosts.has(host)) {
      this.health?.event('unready', this.healthPanel(host).id);
      return;
    }
    // A reader instruction carries or cancels deferred compaction before any await in its own handler.
    if ('session' in message && (READER_INSTRUCTIONS.has(message.type) || message.type === 'answerAsk'))
      this.onReaderAction?.(
        message.session,
        message.type === 'answerAsk',
        readerCarry(message.type, message.type === 'sendPrompt' ? message.text : undefined),
      );
    // Resolve current cards by key. Missing cards cannot supply action targets.
    const cardFor = (key: string): { card: RenderCard; sessionId: string } | null => {
      const card = this.cards.find((c) => c.key === key);
      return card ? { card, sessionId: card.key.slice(0, card.key.indexOf(':')) } : null;
    };
    const phase = message.type === 'showSession' ? 'select' : message.type === 'newSession' ? 'new' : null;
    const action = phase ? this.health?.begin(phase, this.healthPanel(host).id) : 0;
    const newObservation = { request: action ?? 0, pending: false };
    let outcome: 'returned' | 'failed' | 'pending' | 'rejected' = phase === 'select' ? 'pending' : 'returned';
    try {
      await dispatchPanelToHost<void | Promise<void>>(message, {
        health: () => {},
        readerRead: (msg) => this.readerRead({ ...msg.operation, namespace: 'browser' }, host),
        ready: () => {
          this.performanceCounters?.abandonSelection?.(host, 'document-replaced');
          // A loaded page holds no session rows and no query context.
          this.queryContextSent?.delete(host);
          const sender = this.rowSenders?.get(host);
          if (sender) {
            sender.reset('ready');
            sender.acceptedCards = undefined;
            sender.acceptedWindow = undefined;
            sender.acceptedCardPost = sender.cardPost = (sender.cardPost ?? 0) + 1;
          }
          this.browserReady(host);
        },
        // The panel lost a delta. Post its rows again from the catalog the host holds, without a new catalog walk.
        rowsGap: () => {
          this.performanceCounters?.recordRowsGap();
          this.rowSenders?.get(host)?.reset('gap');
          this.refreshFrom('rows-gap', true, true);
        },
        painted: (msg) => {
          this.browserPainted(host, msg.generation, msg.stage, msg.usableRows);
        },
        selectionPainted: (msg) => {
          this.performanceCounters?.selectionPaint?.(host, msg);
        },
        initialize: () => {
          this.onSetupRefresh?.();
          this.refreshFrom('initialize', true);
        },
        developmentReload: () => {
          if (PANEL_DEV_SERVER_URL) {
            this.readyHosts.delete(host);
            this.readerPages?.delete(host);
            this.publishWindowState();
            this.releaseQueuedEditOffer(host);
            if (!this.anyVisible()) {
              this.stopPolling();
            }
            host.webview.html = this.shell(host.webview);
          }
        },
        refresh: () => {
          this.onSetupRefresh?.();
          this.refreshFrom('panel-refresh');
        },
        perf: (msg) => {
          this.performanceCounters.recordPanelMessage(msg.kind, msg.ms, host);
        },
        // Honor the editor's mouse-navigation setting because workbench listeners do not receive webview button events.
        goBack: () => {
          if (mouseNavigates()) {
            this.goBack(host);
          }
        },
        goForward: () => {
          if (mouseNavigates()) {
            this.goForward(host);
          }
        },
        newSession: (msg) => {
          outcome = this.newSession(msg.request, host, msg, newObservation) ? 'returned' : 'rejected';
        },
        pinSetup: (msg) => {
          if (msg.owner !== this.setupOwner) return;
          void this.pinSetup(msg.request, host);
        },
        unpinSetup: (msg) => {
          if (msg.owner !== this.setupOwner) return;
          void this.unpinSetup(msg.id);
        },
        // Forward account-refresh requests to the callback that owns agent processes.
        refreshUsage: (msg) => {
          const selected = this.showing ? this.sessionRows.find((row) => row.id === this.showing) : undefined;
          this.refreshUsageHandler?.(
            msg.agent,
            msg.force,
            selected?.id,
            selected?.agentKey,
            selected ? (this.ownCwdForSession(selected.agentKey, selected.id) ?? undefined) : undefined,
          );
        },
        requestDefaults: (msg) => {
          this.defaultContext(msg.agent, this.folders()[0] ?? null, msg.model);
        },
        openControl: (msg) => {
          const state = this.stateFor(msg.session);
          if (!state) {
            return;
          }
          this.onPanelCommand?.(
            state.sessionId,
            state.agent,
            msg.control,
            this.newDrafts[state.sessionId] ?? null,
            this.cwdForSession(state.agent, state.sessionId),
          );
        },
        // Apply the choice already made by the panel menu.
        pick: (msg) => {
          if (msg.control === 'model') this.invalidateContext(msg.session);
          // Resolve the target through current session state. Reject missing rows and inherited object keys before applying settings.
          const aimed = this.stateFor(msg.session);
          if (!aimed) {
            return;
          }
          // Apply draft setup choices locally. MCP choices reach the agent-process callback.
          if (aimed.profile && msg.control !== 'mcp') {
            this.pickOnDraft(msg.session, msg.control, msg.value);
            return;
          }
          // The panel cannot tell whether the agent applies the setting, so a pick leaves the unknown-delivery block.
          this.onReaderInput?.(msg.session);
          this.onPicked?.(
            aimed.agent,
            msg.session,
            msg.control,
            msg.value,
            msg.model,
            this.ownCwdForSession(aimed.agent, msg.session),
          );
        },
        // Update draft text for the session named by the typing message.
        draft: (msg) => {
          this.draftRevisions ??= new Map();
          if (msg.revision !== undefined) this.draftRevisions.set(msg.session, msg.revision);
          this.setDraft(msg.text, msg.keep, msg.session);
        },
        contextDetail: (msg) => this.requestContext(host, msg.session, msg.request, msg.generation),
        pathCompletion: async (msg) => {
          const state = this.stateFor(msg.session);
          const workingDirectory = state ? this.cwdForSession(state.agent, msg.session) : null;
          if (!state || !workingDirectory) {
            return;
          }
          const platform = process.platform === 'win32' ? 'win32' : 'posix';
          const completed = await completePath({
            token: msg.token,
            workingDirectory,
            homeDirectory: os.homedir(),
            platform,
            reader: {
              readDirectory: async (directory) =>
                (await vscode.workspace.fs.readDirectory(vscode.Uri.file(directory))).map(([name, type]) => ({
                  name,
                  directory: (type & vscode.FileType.Directory) !== 0,
                  symbolicLink: (type & vscode.FileType.SymbolicLink) !== 0,
                })),
              stat: async (file) => ({
                directory:
                  ((await vscode.workspace.fs.stat(vscode.Uri.file(file))).type & vscode.FileType.Directory) !== 0,
              }),
            },
          });
          await this.sendToHost(host, {
            type: 'pathCompletion',
            session: browserSession ?? msg.session,
            request: msg.request,
            token: msg.token,
            caret: msg.caret,
            rows: pathEntries(completed.entries, completed.prefix, completed.separator),
          });
        },
        answerAsk: (msg) => {
          const result = this.onAnswerAsk?.(msg.session, msg.id, msg.answer) ?? false;
          const complete = (answered = false) => {
            if (answered) this.onReaderDirected?.(msg.session);
            else void this.post({ type: 'askRejected', session: browserSession ?? msg.session, id: msg.id });
          };
          if (typeof result === 'boolean') complete(result);
          else void result.then(complete).catch(() => complete(false));
        },
        dropUris: async (msg) => {
          await this.addUris(host, browserSession ?? msg.session, urisFromTransfer(msg.values), msg.types);
        },
        beginFileStaging: (msg) => {
          try {
            this.openStagingOperation(browserSession ?? msg.session, msg.token, host);
          } catch (error) {
            this.setAttachmentNotice(msg.session, attachmentFailureNotice(error));
            this.settleBrowserStagingOperation(browserSession ?? msg.session, msg.token, host);
            void this.sendToHost(host, {
              type: 'fileStagingRejected',
              session: browserSession ?? msg.session,
              token: msg.token,
            });
          }
        },
        fileReadError: (msg) => {
          this.setAttachmentNotice(msg.session, attachmentRefusal('read', msg.name));
          this.settleBrowserStagingOperation(browserSession ?? msg.session, msg.token, host);
        },
        fileRejected: (msg) => {
          this.setAttachmentNotice(msg.session, attachmentRefusal(msg.code, msg.name, msg.size, msg.rejected));
        },
        attachFiles: async (msg) => {
          if (!Array.isArray(msg.files)) {
            this.setAttachmentNotice(msg.session, attachmentRefusal('read'));
            this.settleBrowserStagingOperation(browserSession ?? msg.session, msg.token, host);
            return;
          }
          const inputs: PromptAssetInput[] = [];
          for (const value of msg.files) {
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
              continue;
            }
            const file = value as Record<string, unknown>;
            const bytes = messageBytes(file.data);
            if (typeof file.name !== 'string' || typeof file.mime !== 'string' || !bytes) {
              continue;
            }
            inputs.push({
              name: msg.clipboard ? pastedAssetName(file.name) : file.name,
              mime: stagedAssetMime(file.name, file.mime, bytes),
              bytes,
            });
          }
          await this.stageFiles(browserSession ?? msg.session, inputs, msg.token, host);
        },
        removeFile: async (msg) => {
          await this.removeFile(msg.session, msg.value);
        },
        importPromptRecovery: async (msg) => {
          try {
            await this.importPromptRecovery(msg.submittedPrompts);
            if (msg.request) {
              this.panelRecoveryWaiters.get(msg.request)?.resolve();
              this.panelRecoveryWaiters.delete(msg.request);
            }
          } catch (error) {
            if (msg.request) {
              this.panelRecoveryWaiters.get(msg.request)?.reject(error);
              this.panelRecoveryWaiters.delete(msg.request);
            }
          }
        },
        sendPrompt: (msg) =>
          this.acceptSubmission(msg.text, msg.session, msg.revision, browserSession ?? msg.session, host, msg.attempt),
        compact: (msg) => {
          this.compact(msg.session);
        },
        dismissLive: (msg) => {
          this.dismissLive(msg.session, msg.kind);
        },
        restoreLive: (msg) => {
          this.restoreLive(msg.session, msg.kind);
        },
        stopTurn: (msg) => {
          // Stop the session named by the message, independent of the current panel selection.
          const aimed = this.stateFor(msg.session) ?? this.composerStateFor(msg.session, host.webview);
          if (aimed) {
            this.onReaderDirected?.(aimed.sessionId);
            this.cancelClearSettlement(aimed.sessionId, 'The clear request stopped before a new session opened.');
            this.onStopTurn?.(aimed.agent, aimed.sessionId);
          }
        },
        dequeue: (msg) => {
          this.dequeue(msg.value, msg.session);
        },
        editQueued: (msg) => {
          this.requestQueuedEdit(msg.value, msg.session, msg.revision, host, browserSession ?? msg.session);
        },
        acceptQueuedEdit: (msg) => {
          this.acceptQueuedEdit(msg.value, msg.session, msg.revision, msg.currentRevision, msg.accepted, host);
        },
        copy: async (msg) => {
          await this.copyText(msg.text);
        },
        // Apply one comment change to provider state and broadcast the resulting list, preserving peer-host edits.
        note: (msg) => {
          this.saved.comments = applyComment(this.saved.comments, msg.note);
          void this.persistHostState().catch(() => {});
          void this.post({ type: 'notes', comments: this.saved.comments });
          // The composer derives its annotation chip and empty-prompt send state from the same
          // comments. They travel in the usage payload, so publish that view with the card marks.
          void this.post({ type: 'usage', usage: this.usagePayload() });
          this.postRail(true, 'onMessage');
        },
        armSelectedText: (msg) => {
          this.selectedTextMenuArm = {
            host,
            session: msg.session,
            key: msg.key,
            at: Date.now(),
          };
        },
        selectedTextHandoff: (msg) => {
          this.acceptSelectedTextHandoff(host, msg.text, msg.session, msg.key, msg.copyLabels);
        },
        armLinkMenu: (msg) => {
          this.linkMenuArm = { host, token: msg.token, destination: msg.destination, at: Date.now() };
        },
        armSessionDetails: (msg) => {
          this.detailsMenuArm = {
            host,
            session: msg.session,
            browserSession: browserSession ?? msg.session,
            at: Date.now(),
          };
        },
        armComposer: () => {
          this.composerMenuArm = { host, at: Date.now() };
        },
        // Select the named session. Refresh reconciles unavailable IDs with the newest reachable session.
        showReaderParent: (msg) => {
          this.show(msg.session || null, host, selectionArrivedAt);
        },
        showSession: (msg) => {
          if (msg.responseLink === true) {
            const scope = this.repositoryScope.snapshot(this.folders());
            const catalog =
              scope.ready && this.authoritativeCatalogScope === JSON.stringify(scope.roots)
                ? this.authoritativeCatalog
                : null;
            const target = resolveResponseSession(
              msg.session,
              catalog,
              scope.ready ? Object.values(this.awaitingSessionRecords) : [],
              (cwd) => isInside(cwd, scope.roots),
            );
            if (target.kind !== 'resolved') {
              outcome = 'rejected';
              const status =
                target.kind === 'loading'
                  ? 'Sessions are loading. Try the session link again.'
                  : target.kind === 'ambiguous'
                    ? 'This session link matches more than one session.'
                    : 'This session link is unavailable in this project.';
              void vscode.window.setStatusBarMessage(`Arc: ${status}`, 1500);
              return;
            }
            const route = this.clearRoutes?.get(msg.session);
            if (route) {
              route.hosts.delete(host);
              if (!route.hosts.size) this.clearRoutes.delete(msg.session);
            }
          }
          this.show(msg.session || null, host, selectionArrivedAt);
        },
        // Build label-editor rows from current provider state on each opening.
        labelEditor: (msg) => {
          void this.post(this.labelEditorReply(msg.session, browserSession ?? msg.session));
        },
        // Return rename success or failure to the host that opened the editor.
        renameSession: async (msg) => {
          await answerSessionRename(
            msg,
            () => this.renameSession(msg.session, msg.title),
            (answer) => this.sendToHost(host, answer),
          );
        },
        // Normalize and replace one session's labels, then publish the stored result.
        setLabels: (msg) => {
          return this.changeSessionLabels(msg.session, msg.names, browserSession ?? msg.session).catch((error) => {
            void vscode.window.showErrorMessage(`Arc: ${(error as Error).message}`);
          });
        },
        // Normalize and persist the complete saved-view list. The session-list update publishes it to every host.
        setViews: (msg) => {
          this.saved.views = normalizeSavedViews(msg.views);
          void this.persistHostState().catch(() => {});
          this.postRail(true, 'onMessage');
        },
        setRailFilters: (msg) => {
          this.saved.railFilters = normalizeSavedRailFilters(msg.railFilters);
          void this.persistHostState().catch(() => {});
          this.postRail(true, 'onMessage');
        },
        // Apply one operation to the provider-owned sets. A panel can act before it receives a
        // peer's update without replacing that peer's membership state with an older snapshot.
        sessionMembership: (msg) => {
          return Promise.resolve(
            this.updateSessionMembership(msg.action, msg.session, 'openPinned' in msg && msg.openPinned === true),
          ).catch((error) => {
            void vscode.window.showErrorMessage(`Arc: ${(error as Error).message}`);
          });
        },
        // The Timeline layout dialog writes the reader's setting. The configuration listener
        // sends its new value to every host. A refused write reaches the reader as an error message.
        setLayout: (msg) => {
          void saveTimelineLayout(msg.key, msg.value, writeSetting, (message) => {
            void vscode.window.showErrorMessage(message);
          });
        },
        exportSession: (msg) => {
          return this.exportSession(msg.session);
        },
        sessionFilterApplied: (msg) => this.receiveSessionFilter(msg, host),
        saveState: (msg) => this.saveState(msg.state).catch(() => {}),
        panelUsageMetrics: (msg) => this.usageMetrics?.merge(msg.counts, msg.queries),
        // Classify typed queries through `isSearch` before reading session content.
        search: (msg) => {
          const query = msg.text;
          this.waitingSearch = null;
          if (!isSearch(query)) {
            void this.post({ type: 'results', query, hits: null, scope: 'workspace' });
            return;
          }
          // Wait for cold opening reads and a running walk before building the corpus. Answer only the latest waiting query.
          if (this.codexPriming || (this.catalogWalkRunning && !msg.retained)) {
            this.waitingSearch = query;
            void this.catalogSettled().then((walked) => {
              if (this.waitingSearch === query) {
                this.waitingSearch = null;
                this.answerSearch(query, msg.retained, walked);
              }
            });
            return;
          }
          this.answerSearch(query, msg.retained);
        },
        loadOlder: (msg) => {
          // Reject older-history requests that no longer match this host's selected session.
          const showing = this.hostSessions.get(host) ?? this.showing;
          if (!showing || msg.session !== showing) {
            return;
          }
          void this.loadOlderHistory(showing);
        },
        openDirectory: async (msg) => {
          await openLink(msg.path, this.column(), 'directory');
        },
        openLink: async (msg) => {
          if ('destination' in msg) {
            await openLink(msg.destination.path, msg.beside ? vscode.ViewColumn.Beside : this.column(), true);
            return;
          }
          if (!msg.href || parseSessionLink(msg.href).kind !== 'other') {
            return;
          }
          // Ctrl, or Cmd on a Mac, asks for a group of its own, the same press a file row takes.
          await openLink(msg.href, msg.beside ? vscode.ViewColumn.Beside : this.column());
        },
        openVisualization: async (msg) => {
          if (!msg.path) {
            return;
          }
          await openVisualization(msg.path);
        },
        openImage: async (msg) => {
          if (!msg.path) {
            return;
          }
          // Ctrl, or Cmd on a Mac, asks for a group of its own, the same press a file link takes.
          await openImage(msg.path, msg.beside ? vscode.ViewColumn.Beside : this.column());
        },
        openTurnDiff: async (msg) => {
          const found = cardFor(msg.key);
          if (!found) {
            return;
          }
          await this.openTurnDiff(found.sessionId, found.card.key, found.card.headline, msg.beside);
        },
        openCommit: async (msg) => {
          const found = cardFor(msg.key);
          if (found) await this.openCommit(found.card.key, msg.sha, msg.dir);
        },
        openFile: async (msg) => {
          const found = cardFor(msg.key);
          if (!found || !msg.path) {
            return;
          }
          const sourceSessionId = msg.sourceSessionId;
          if (
            sourceSessionId &&
            (found.card.kind !== 'turn' ||
              !found.card.dispatched?.some(
                (child) => child.sessionId === sourceSessionId && child.files?.some((file) => file.path === msg.path),
              ))
          ) {
            return;
          }
          // Every accepted press cancels an older one that is still reading, whichever route either takes.
          const action = this.beginFileAction();
          try {
            const pending = this.pendingEntry(sourceSessionId ?? found.sessionId, msg.path);
            // Open in the chosen editor column. The beside modifier requests a separate group.
            const column = msg.beside ? vscode.ViewColumn.Beside : this.column();
            let live = false;
            try {
              live = fs.statSync(pending?.path ?? msg.path).isFile();
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (code !== 'ENOENT' && code !== 'ENOTDIR') {
                void vscode.window.showInformationMessage(
                  `Arc: This file cannot be opened: ${msg.path}. ${String(error)}`,
                );
                return;
              }
            }
            if (!live) {
              // A dispatched row names a session, not a specific turn in that session.
              const rows = sourceSessionId
                ? []
                : await this.contributedSides(
                    found.sessionId,
                    found.card.key,
                    (row) => normalizeFsPath(row.path) === normalizeFsPath(msg.path),
                    action,
                  );
              // A cancelled press, or one whose record changed while it was read, opens nothing.
              if (!rows || action.signal.aborted) {
                return;
              }
              const matches = rows.filter((one) => one.sides !== undefined);
              const sides = matches.length === 1 ? matches[0].sides : null;
              if (!sides) {
                void vscode.window.showInformationMessage(
                  `Arc: This file is no longer available, and this turn has no saved diff for it: ${msg.path}`,
                );
                return;
              }
              const before = this.sideUri(msg.path, 'before', sides.before);
              const after = this.sideUri(msg.path, 'after', sides.after);
              this.keepSides([
                { key: before.toString(), text: sides.before },
                { key: after.toString(), text: sides.after },
              ]);
              await vscode.commands.executeCommand(
                'vscode.diff',
                before,
                after,
                `${path.basename(msg.path)} - recorded turn changes${sides.source === 'hunks' ? ' (hunks only)' : ''}`,
                { viewColumn: column, preserveFocus: false },
              );
              return;
            }
            if (pending) {
              await vscode.commands.executeCommand(
                'vscode.diff',
                baselineUri(pending.snapshot, pending.path),
                vscode.Uri.file(pending.path),
                path.basename(pending.path),
                { viewColumn: column, preserveFocus: false },
              );
            } else {
              await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(msg.path), { viewColumn: column });
            }
          } finally {
            this.endFileAction(action);
          }
        },
        openSkill: async (msg) => {
          const found = cardFor(msg.key);
          if (!found || found.card.kind !== 'turn' || !msg.path) {
            return;
          }
          // Accept only skill paths published by this card.
          if (!found.card.activitySkills.some((skill) => skill.path === msg.path)) {
            return;
          }
          // Silently ignore missing or non-file skill targets.
          let stat: fs.Stats | undefined;
          try {
            stat = fs.statSync(msg.path, { throwIfNoEntry: false });
          } catch {
            return;
          }
          if (!stat?.isFile()) {
            return;
          }
          // Use the same editor-column rule as file rows.
          const column = msg.beside ? vscode.ViewColumn.Beside : this.column();
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(msg.path), { viewColumn: column });
        },
      });
    } catch (error) {
      outcome = 'failed';
      throw error;
    } finally {
      if (action && !newObservation.pending) this.health?.settle(action, outcome);
    }
  }

  // Persist normalized panel preferences beyond the lifetime of an individual webview.
  private saveState(state: unknown, canPersist: () => boolean = () => true): Promise<void> {
    const preferences = normalizePanelState(state, this.saved.railFilters);
    const owner = this.readOwner();
    const current = this.saved;
    this.saved = preserveHostRead(owner.snapshot(), {
      ...current,
      ...preferences,
      hidden: current.hidden,
      pinnedTop: current.pinnedTop,
      comments: current.comments,
      drafts: current.drafts,
      sentPrompts: current.sentPrompts,
      submittedPrompts: current.submittedPrompts,
      draftCommentIds: current.draftCommentIds,
      started: current.started,
      agentRuns: current.agentRuns,
      prompted: current.prompted,
      initialNames: current.initialNames,
      labels: current.labels,
      readerParents: current.readerParents,
      views: current.views,
      railFilters: current.railFilters,
      showing: this.showing ?? '',
      assets: current.assets,
      queues: current.queues,
    });
    const pinnedFoldRevision = this.hostPinnedFoldRevision ?? 0;
    const resetRevision = this.preferenceResetRevision ?? 0;
    return this.saveHostState((stored) =>
      owner.saveHost((accepted) => {
        if (!canPersist()) throw new Error('The filter outcome is unknown.');
        const current = this.saved;
        const snapshot = resetRevision === (this.preferenceResetRevision ?? 0) ? preferences : current;
        const saved = preserveHostRead(
          accepted,
          normalizePanelState(
            {
              ...current,
              ...snapshot,
              hidden: [...this.hidden],
              pinnedTop: [...this.pinnedTop],
              comments: current.comments,
              drafts: current.drafts,
              sentPrompts: current.sentPrompts,
              submittedPrompts: current.submittedPrompts,
              draftCommentIds: current.draftCommentIds,
              started: current.started,
              agentRuns: current.agentRuns,
              prompted: current.prompted,
              initialNames: current.initialNames,
              labels: current.labels,
              readerParents: current.readerParents,
              views: current.views,
              railFilters: current.railFilters,
              showing: this.showing ?? '',
              assets: current.assets,
              queues: current.queues,
              railFolds:
                pinnedFoldRevision === (this.hostPinnedFoldRevision ?? 0)
                  ? snapshot.railFolds
                  : { ...snapshot.railFolds, [RAIL_FOLDS.top]: current.railFolds[RAIL_FOLDS.top] },
            },
            current.railFilters,
          ),
        );
        this.saved = saved;
        return stored(saved);
      }),
    );
  }

  private shell(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const readerPageId = crypto.randomBytes(16).toString('hex');
    const host = this.hosts.find((open) => open.webview === webview);
    if (host) {
      (this.readerPages ??= new WeakMap()).set(host, { id: readerPageId, sequence: 0 });
      this.readyHosts.delete(host);
    }
    return panelShell({
      cspSource: webview.cspSource,
      nonce,
      savedStateJson: scriptJson({
        ...webviewPanelState(this.saved),
        readerPageId,
        recoveryOrigin: this.recoveryOrigin,
        ...(this.usageMetrics ? { usageMetrics: true } : {}),
      }),
      style: STYLE,
      script: SCRIPT,
      developmentServerUrl: PANEL_DEV_SERVER_URL,
    });
  }
}

function healthPostSettled(): void {}

// Every Arc command registers through the function this returns, so panel usage metrics count `cmd:<id>` for each run.
// `identity.test.ts` fails when a source file registers a command another way.
export function commandRegistrar(
  usageMetrics: PanelUsageMetrics | undefined,
): (id: string, run: (...args: unknown[]) => unknown) => vscode.Disposable {
  return (id, run) => {
    const key = `cmd:${id}`;
    return vscode.commands.registerCommand(id, (...args: unknown[]) => {
      usageMetrics?.count(key);
      return run(...args);
    });
  };
}

export function registerPanel(
  context: vscode.ExtensionContext,
  storeRootDir: string,
  workspaceCache: WorkspaceCachePartition,
  activationAt = performance.now(),
  observeDiagnostics?: (diagnostics: DiagnosticsLog) => void,
  usageMetrics?: PanelUsageMetrics,
  activationHeapBytes?: number,
): PanelProvider {
  const registerCommand = commandRegistrar(usageMetrics);
  const output = vscode.window.createOutputChannel('Arc');
  output.appendLine(
    `Arc reads Claude sessions from ${projectsRoot()}. Arc reads Codex sessions from ${codexSessionsRoot()}.`,
  );
  // Supply diagnostics settings, storage location, workspace, and process identity from the editor host.
  const diagnostics = createDiagnosticsLog({
    enabled: readSetting('diagnostics.log'),
    directory: path.join(arcHome(), DIAGNOSTICS_LOG_DIRECTORY),
    workspace: vscode.workspace.name ?? 'no folder',
    pid: process.pid,
    // Name diagnostics with process start time, independent of later extension activation.
    startedAt: Math.round(performance.timeOrigin),
    measurementRun: process.env[MEASUREMENT_ENVIRONMENT.run],
  });
  observeDiagnostics?.(diagnostics);
  let provider: PanelProvider | undefined;
  const health = new HostHealth({
    directory: path.join(arcHome(), DIAGNOSTICS_LOG_DIRECTORY),
    workspace: JSON.stringify((vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath)),
    build:
      typeof HOST_BUILD_IDENTITY === 'undefined'
        ? { sourceCommit: null, dirty: null, builtAt: 0, unavailable: 'missing' }
        : JSON.parse(HOST_BUILD_IDENTITY),
    bundle: path.join(context.extensionUri.fsPath, 'dist', 'extension.js'),
    counts: () => provider?.healthCounts() ?? { attached: 0, ready: 0, retainedTabs: null, panels: [] },
    pulse: (sequence) => provider?.healthPulse(sequence),
    hostStep: (name, run) => (provider ? provider.hostStep(name, run) : run()),
    work: () => provider?.healthWork(),
  });
  provider = new PanelProvider(
    storeRootDir,
    context.extensionUri,
    context.workspaceState,
    projectSpendDirectory(workspaceCache.root),
    path.join(workspaceCache.root, 'derived-session-cache-v2.json'),
    path.join(cacheRoot(), 'codex-openings.json'),
    path.join(context.globalStorageUri.fsPath, 'prompt-assets'),
    output,
    diagnostics,
    workspaceCache,
    activationAt,
    path.join(arcHome(), 'startup'),
    health,
    path.join(workspaceCache.root, 'derived-session-cache.json'),
    path.join(workspaceCache.root, 'derived-session-cache-v1.json'),
    activationHeapBytes,
  );
  provider.usageMetrics = usageMetrics;
  const subscriptions: vscode.Disposable[] = [provider];
  try {
    subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(PATCH_SCHEME, {
        provideTextDocumentContent: (uri) => provider.patches.get(uri.toString()) ?? '',
      }),
    );
    // Accept an optional output path. Non-string command arguments use the default destination.
    subscriptions.push(
      registerCommand('arc.savePerformanceDiagnostics', (target?: unknown) =>
        provider.savePerformanceDiagnostics(typeof target === 'string' ? target : undefined),
      ),
    );
    subscriptions.push(registerCommand('arc.openDiagnosticsLog', () => provider.openDiagnosticsLog()));
    subscriptions.push(registerCommand('arc.showProjectSpend', () => provider.showProjectSpend()));
    subscriptions.push(registerCommand('arc.newSession', () => provider.newSession()));
    // Register commands that create the editor panel and its beside variant.
    subscriptions.push(registerCommand('arc.openInEditor', () => provider.openInEditor()));
    subscriptions.push(registerCommand('arc.openBeside', () => provider.openInEditor(vscode.ViewColumn.Beside)));
    // Reattach editor-restored webview tabs after a window reload.
    subscriptions.push(
      vscode.window.registerWebviewPanelSerializer(PANEL_TYPE, {
        deserializeWebviewPanel: async (panel, state) => {
          await provider.revivePanel(panel, state);
        },
      }),
    );
  } catch (error) {
    // The editor disposes subscriptions only after activation returns.
    for (const subscription of subscriptions.reverse()) {
      try {
        subscription.dispose();
      } catch {
        // Keep disposing after a cleanup error.
      }
    }
    throw error;
  }
  context.subscriptions.push(...subscriptions);
  return provider;
}

// The build embeds the panel stylesheet and browser bundle. Rebuild after changing their source files.
declare const PANEL_CSS: string;
declare const PANEL_JS: string;
declare const PANEL_DEV_SERVER_URL: string | null;
declare const HOST_BUILD_IDENTITY: string;

// `paneltext.ts` expands named tokens using the shared value table for production and browser fixtures.
const STYLE = fillPanelText(PANEL_CSS, panelValues());
const SCRIPT = fillPanelText(PANEL_JS, panelValues());
