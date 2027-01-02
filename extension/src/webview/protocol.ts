import { parseLinkDestination, type LinkDestination } from '../domain/link-path';
import type { LinkedTurn } from '../domain/session-link.ts';
import { RAIL_FILTER_QUERY_LIMIT } from '../domain/rail-filters.ts';
import { sessionQueryError, type PostedQueryContext } from '../domain/session-query.ts';
import type { FileCitationDestination } from '../domain/file-citation.ts';
import {
  contextIdentity,
  contextNumber,
  contextString,
  unavailableContext,
  validContextDetail,
  type ContextDetail,
} from '../domain/context-detail.ts';
// Host and panel messages use discriminated unions. Each parser returns a message variant or null.
// Parsers reject malformed fields and normalize supported omissions before dispatch.
import type {
  AnsweredPicks,
  ComposerAnnotations,
  ComposerDraftTag,
  ComposerFile,
  ComposerLive,
  ComposerNextTurn,
  ComposerOrigin,
  ComposerView,
  Menu,
  ModelMenuControl,
  NextTurnFace,
  NextTurnWords,
  PathEntry,
  PromptEntryView,
  QueuedPrompt,
} from '../composerview.ts';
import { mergeSubmittedPrompts, type SubmittedPrompt } from './state.ts';
import type { LauncherRequest } from '../view/launcher.ts';
import type { PinSetupRequest } from '../view/launcher.ts';
import type { SessionLauncherView } from '../view/launcher.ts';
import { normalizeSetupValues, SETUP_ID_LIMIT, type CompleteSetupValues } from '../domain/session-setups.ts';
import type { SavedView } from '../domain/views.ts';
import { isStoredRailLens, type SavedRailFilter } from '../domain/rail-filters.ts';
import type { TurnComment } from '../view/comments.ts';
import {
  TURN_REVEAL_OUTCOMES,
  type BookmarkChange,
  type PointedBookmark,
  type TurnBookmark,
  type TurnRevealOutcome,
} from '../view/bookmarks.ts';
import { rowDeltaHeaderValid, type RowDeltaHeader } from './row-deltas.ts';
import type { UsageBar } from '../view/usage.ts';
import type { ProjectSpend } from '../view/projectspend.ts';
import { RAIL_SORTS, type RailSort } from '../domain/rail-sort.ts';
import {
  USAGE_IDLE_MS,
  USAGE_SETTING_NAMES,
  usageCategoryAccepted,
  usageSettingAccepted,
  type UsageFocusReport,
  type UsageSettings,
} from '../view/panel-usage-keys.ts';
import {
  isCardLayout,
  isPromptPosition,
  isResponseTexts,
  type CardLayout,
  type TimelineLayout,
  type PromptPosition,
  type ResponseTexts,
} from '../view/timeline-layout.ts';
import { isIdleMinimum, type AutoCompactChange, type AutoCompactSettings } from '../view/idle-compaction.ts';
import type { CardIcon, CardView, RailCardView } from './payload-contracts.ts';
import { READ_LIMIT, type ReaderReadEvent } from '../domain/read.ts';

export interface ReadSynchronization {
  revision: number;
  read: string[];
  readTo: Record<string, number>;
  since: number;
  agentRead: [string, string][];
}

export function parseReadSynchronization(value: unknown): ReadSynchronization | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as ReadSynchronization;
  if (!Number.isSafeInteger(state.revision) || state.revision < 0 || !Number.isFinite(state.since) || state.since < 0)
    return null;
  if (!Array.isArray(state.read) || state.read.length > READ_LIMIT || state.read.some((key) => typeof key !== 'string'))
    return null;
  if (
    !state.readTo ||
    typeof state.readTo !== 'object' ||
    Array.isArray(state.readTo) ||
    Object.values(state.readTo).some((at) => !Number.isFinite(at) || at < 0)
  )
    return null;
  if (
    !Array.isArray(state.agentRead) ||
    state.agentRead.length > READ_LIMIT ||
    state.agentRead.some(
      (pair) => !Array.isArray(pair) || pair.length !== 2 || pair.some((text) => typeof text !== 'string' || !text),
    )
  )
    return null;
  return {
    revision: state.revision,
    read: [...state.read],
    readTo: { ...state.readTo },
    since: state.since,
    agentRead: state.agentRead.map(([key, promptId]) => [key, promptId]),
  };
}

// Browser operations exclude agent acknowledgments and source invalidation.
export function parseReaderOperation(value: unknown): ReaderReadEvent | null {
  if (!value || typeof value !== 'object') return null;
  const operation = value as ReaderReadEvent;
  if (
    typeof operation.id !== 'string' ||
    !operation.id ||
    operation.id.length > 128 ||
    !Number.isSafeInteger(operation.observedRevision) ||
    operation.observedRevision < 0
  )
    return null;
  if (operation.action === 'reset')
    return Number.isFinite(operation.since) && operation.since >= 0
      ? { id: operation.id, observedRevision: operation.observedRevision, action: 'reset', since: operation.since }
      : null;
  if (operation.action !== 'turn' && operation.action !== 'session') return null;
  const target = operation.target;
  if (
    !target ||
    typeof target.sessionId !== 'string' ||
    !target.sessionId ||
    !Number.isFinite(target.startedAt) ||
    target.startedAt < 0 ||
    (target.promptId !== undefined && (typeof target.promptId !== 'string' || !target.promptId)) ||
    typeof operation.read !== 'boolean'
  )
    return null;
  if (
    operation.action === 'session' &&
    (!Number.isFinite(operation.newestAt) || operation.newestAt < operation.target.startedAt)
  )
    return null;
  return structuredClone(operation);
}

export interface AskQuestionAnswer {
  labels: string[];
  written: string;
}

export type AskAnswer =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }
  | { decision: 'answer'; answers: Record<string, AskQuestionAnswer> };

export type {
  AnsweredPicks,
  ComposerAnnotations,
  ComposerDraftTag,
  ComposerFile,
  ComposerLive,
  ComposerNextTurn,
  ComposerOrigin,
  ComposerView,
  Menu,
  ModelMenuControl,
  NextTurnFace,
  NextTurnWords,
  PathEntry,
  PromptEntryView,
  QueuedPrompt,
};

export interface PanelUsage {
  bar: UsageBar | null;
  composer: ComposerView | null;
  menus: Record<string, Menu>;
  launcher: SessionLauncherView | null;
}

export interface PanelHistoryControl {
  kind: 'load' | 'busy' | 'retry' | 'beginning' | 'failed';
  label: string;
  name?: string;
  auto?: boolean;
  token?: string;
  session?: string;
  // The key of the card that follows turns that are not loaded.
  gap?: string;
  // The state of the newest turn, which stays at the end of the list while the control stands at a gap.
  newest?: PanelHistoryControl;
  // The control of the turns before the far page, at the end of the list while this control stands at a gap.
  end?: PanelHistoryControl;
  // The far page whose older turns the control loads. Absent for the turns that load in order.
  part?: number;
}

export type PanelOlderHistory = PanelHistoryControl | null;

// Turn cards and session list rows share their renderers' complete payload contracts.
export type PanelCard = CardView;

export interface PanelSessionRow {
  id: string;
  label: string;
  fullLabel?: string;
  startWorktree?: { name: string; path: string };
  persisted?: boolean;
  agent: string;
  // The agent key and session id determine the resume command wording.
  agentKey: string;
  at: number;
  relative: string;
  when: string;
  // The reader-started or delegated parent. Present only on the shown session's row,
  // and only when the host has a row for the parent.
  parent?: { id: string; label: string; relation: 'dispatched' | 'subagent' | 'reader' };
}

export type PanelRailCard = RailCardView;

export interface PanelStat extends Record<string, unknown> {
  kind: string;
  label: string;
}

export interface PanelDiagnosis {
  message: string;
}

export interface SearchHit {
  key: string;
  sessionId: string;
  sessionTitle: string;
  agent: string;
  when: string;
  where: 'prompt' | 'scheduled' | 'summary';
  snippet: string;
  ranges?: readonly (readonly [number, number])[];
}

interface LabelRow {
  name: string;
  count: number;
  countName: string;
}

type LabelEditorRow = LabelRow & { applied: boolean };

// The parser preserves this complete payload, including fields owned by card, session list, and prompt box modules.
// The panel retains and updates the same object.
// The query context arrives in its own message, and the panel applies the last one to every render.
export interface RenderMessage extends Record<string, unknown> {
  type: 'render';
  cards: PanelCard[];
  sessions: PanelSessionRow[];
  rail: PanelRailCard[];
  stats: Record<string, PanelStat[]>;
  hidden: string[];
  pinnedTop: string[];
  comments: TurnComment[];
  bookmarks: TurnBookmark[];
  labels: LabelRow[];
  views: SavedView[];
  railFilters: SavedRailFilter[];
  iconFonts: string[];
  showing: string | null;
  sessionAdoptions: PanelSessionAdoption[];
  maxSessions: number;
  olderHistory: PanelOlderHistory;
  projectSpend: ProjectSpend | null;
  diagnosis: PanelDiagnosis | null;
  usage: PanelUsage | null;
  startup: PanelStartup | null;
  selectionTiming?: { id: number; sessionId: string };
  // The initial render carries Timeline layout settings. Configuration changes arrive as layout messages.
  timelineLayout: TimelineLayout;
  // Idle compaction settings. Configuration changes arrive as autoCompact messages.
  autoCompact: AutoCompactSettings;
  // The row delta header. A message without it carries complete `sessions`, `rail` and `stats`.
  rows?: RowDeltaHeader;
}

// Session loading status. A pending status repeats the last relationship source count when the host holds one. A held status
// is pending work after the session list completed, which keeps the loading line hidden.
export interface PanelStartup {
  generation: number;
  complete: boolean;
  firstProject?: number;
  failed?: boolean;
  held?: boolean;
  completed?: number;
  known?: number;
}

export interface SelectionMessage {
  type: 'selection';
  // Session identities affected by this replacement. An absent row removes an abandoned draft from the retained lists.
  replaces: string[];
  cards: PanelCard[];
  sessions: PanelSessionRow[];
  rail: PanelRailCard[];
  stats: Record<string, PanelStat[]>;
  showing: string | null;
  olderHistory: PanelOlderHistory;
  diagnosis: PanelDiagnosis | null;
  usage: PanelUsage | null;
  startup: PanelStartup | null;
  selectionTiming?: { id: number; sessionId: string };
}

export interface PanelSessionAdoption {
  provisional: string;
  durable: string;
}

export type LinkIconAnswer = Pick<CardIcon, 'glyph' | 'image'>;

// The longest file path that a panel can ask an icon for.
export const MAX_LINK_ICON_PATH = 4096;

export type HostToPanel =
  | { type: 'readerDocument'; readerPageId: string; documentId: string; challenge: string }
  | { type: 'readerReadAdmission'; id: string; admitted: boolean }
  | { type: 'readState'; state: ReadSynchronization }
  | { type: 'applySessionFilter'; request: string; query: string; deadline: number }
  | { type: 'health'; sequence: number }
  | { type: 'visibility'; visible: boolean; revision: number }
  // The query context supplies the scoped identities or names them by their base.
  | { type: 'queryContext'; queryContext: PostedQueryContext; identityBase?: number }
  | {
      type: 'startupProgress';
      generation: number;
      epoch: string;
      sequence: number;
      completed: number;
      known: number;
      complete?: boolean;
      firstProject?: number;
      failed?: boolean;
      held?: boolean;
    }
  | { type: 'firstProjectInvalidated'; epoch: number }
  | { type: 'contextDetail'; detail: ContextDetail }
  | { type: 'focusProjectSpend' }
  | { type: 'openLauncher'; custom: boolean; firstProject?: number }
  | { type: 'savePinnedSetupResult'; attempt: string; saved: boolean }
  | { type: 'labelEditor'; session: string; heading: string; rows: LabelEditorRow[] }
  | { type: 'labelsChanged'; session: string }
  | { type: 'openLabelEditor'; session: string }
  | { type: 'openViewEditor'; view: string; mode: 'rename' | 'delete' }
  | { type: 'openSessionRename'; session: string; title: string }
  // `request` is the id the panel sent with the rename it answers.
  | { type: 'sessionRenameResult'; session: string; request: number; title: string; error: string }
  | { type: 'focusComposer'; session: string; firstProject?: number }
  | { type: 'pathCompletion'; session: string; request: number; token: string; caret: number; rows: PathEntry[] }
  | { type: 'insertPrompt'; session: string; text: string }
  | { type: 'fileStaging'; session: string; token: string; pending: boolean; count?: number }
  | { type: 'fileStagingRejected'; session: string; token: string }
  | { type: 'usage'; usage: PanelUsage | null }
  | { type: 'askRejected'; session: string; id: string }
  | { type: 'projectSpend'; projectSpend: ProjectSpend | null }
  | { type: 'layout'; layout: TimelineLayout }
  | { type: 'autoCompact'; autoCompact: AutoCompactSettings }
  // The file icon theme's answer for one linked file. Null means that the theme has none.
  | { type: 'linkIcon'; path: string; icon: LinkIconAnswer | null }
  // The file icon theme or the color theme changed, so earlier answers no longer hold.
  | { type: 'linkIconsChanged' }
  | { type: 'live'; session: string; live: ComposerLive[] }
  | ({ type: 'activity' } & ({ session: string; card: PanelCard } | { cards: PanelCard[] }))
  | SelectionMessage
  | {
      type: 'rail';
      rail: PanelRailCard[];
      stats: Record<string, PanelStat[]>;
      labels: LabelRow[];
      views: SavedView[];
      railFilters: SavedRailFilter[];
      sessionAdoptions: PanelSessionAdoption[];
      hidden: string[];
      pinnedTop: string[];
      rows?: RowDeltaHeader;
    }
  | { type: 'openPick'; control: string }
  | { type: 'takeDraft'; session: string; text: string }
  | {
      type: 'takeQueuedDraft';
      session: string;
      text: string;
      revision: number;
      value: string;
      whenEmpty?: 'ask' | 'take';
    }
  | { type: 'promptRecovery'; submittedPrompts: SubmittedPrompt[] }
  | { type: 'requestPromptRecovery'; request: string }
  | { type: 'restoreDraft'; session: string; text: string; revision: number; notice?: string }
  | { type: 'notes'; comments: TurnComment[] }
  | { type: 'bookmarks'; bookmarks: TurnBookmark[] }
  // The answer to one `revealTurn`, or to one `showSession` with a turn.
  | { type: 'turnReveal'; session: string; request: string; outcome: TurnRevealOutcome }
  | { type: 'openComment'; key: string }
  | { type: 'sendSelectedText'; key: string; copyLabels: boolean }
  | { type: 'setRead'; key: string; read: boolean }
  | { type: 'forgetState'; since: number }
  | { type: 'setSessionRead'; session: string; read: boolean }
  | { type: 'setSessionArchived'; session: string; archived: boolean }
  | { type: 'setSessionPinned'; session: string; pinned: boolean }
  | { type: 'setSessionTurnsOpen'; session: string; open: boolean }
  | { type: 'setComposerHidden'; hidden: boolean }
  | { type: 'results'; query: string; hits: SearchHit[]; scope: string }
  | RenderMessage;

const HOST_TO_PANEL_KINDS: Record<HostToPanel['type'], true> = {
  readerDocument: true,
  readerReadAdmission: true,
  readState: true,
  applySessionFilter: true,
  health: true,
  visibility: true,
  queryContext: true,
  startupProgress: true,
  firstProjectInvalidated: true,
  contextDetail: true,
  focusProjectSpend: true,
  openLauncher: true,
  savePinnedSetupResult: true,
  labelEditor: true,
  labelsChanged: true,
  openLabelEditor: true,
  openViewEditor: true,
  openSessionRename: true,
  sessionRenameResult: true,
  focusComposer: true,
  pathCompletion: true,
  insertPrompt: true,
  fileStaging: true,
  fileStagingRejected: true,
  usage: true,
  askRejected: true,
  projectSpend: true,
  layout: true,
  autoCompact: true,
  linkIcon: true,
  linkIconsChanged: true,
  live: true,
  activity: true,
  selection: true,
  rail: true,
  openPick: true,
  takeDraft: true,
  takeQueuedDraft: true,
  promptRecovery: true,
  requestPromptRecovery: true,
  restoreDraft: true,
  bookmarks: true,
  turnReveal: true,
  notes: true,
  openComment: true,
  sendSelectedText: true,
  setRead: true,
  forgetState: true,
  setSessionRead: true,
  setSessionArchived: true,
  setSessionPinned: true,
  setSessionTurnsOpen: true,
  setComposerHidden: true,
  results: true,
  render: true,
};

export type PanelToHost =
  | { type: 'readerRead'; operation: ReaderReadEvent }
  | { type: 'sessionFilterApplied'; request: string; state: unknown }
  // `heapBytes` is the approximate JavaScript heap of the page process, absent where the browser reports none.
  | { type: 'health'; sequence: number; heapBytes?: number }
  | { type: 'contextDetail'; session: string; request: number; generation: number }
  | { type: 'ready'; readerPageId?: string; readerDocumentId?: string; readerChallenge?: string }
  // The panel needs a session row snapshot and a full query context.
  | { type: 'rowsGap' }
  | {
      type: 'painted';
      generation: number;
      stage: 'railReady' | 'firstCard' | 'completeRender';
      usableRows?: true;
      paintedAt?: number;
    }
  | {
      type: 'selectionPainted';
      id: number;
      sessionId: string;
      receivedAt: number;
      paintedAt?: number;
      reason?: 'replaced' | 'disposed' | 'hidden' | 'unsettled' | 'rows-gap';
    }
  | { type: 'initialize' }
  | { type: 'developmentReload' }
  | { type: 'refresh' }
  | { type: 'perf'; kind: string; ms: number }
  | { type: 'goBack' }
  | { type: 'goForward' }
  | { type: 'newSession'; request?: LauncherRequest; owner?: string; firstProject?: number }
  | { type: 'pinSetup'; request: PinSetupRequest; owner?: string }
  | { type: 'unpinSetup'; id: string; values: CompleteSetupValues; owner?: string }
  | {
      type: 'savePinnedSetup';
      id: string;
      original: CompleteSetupValues;
      values: CompleteSetupValues;
      attempt: string;
      owner?: string;
    }
  | { type: 'refreshUsage'; agent: string | null; force: boolean }
  | { type: 'openControl'; control: string; session: string }
  | { type: 'requestDefaults'; agent: 'claude' | 'codex'; model: string }
  // `press` numbers a press in the Model menu. The host returns it in `answeredPicks` once the press applied or failed.
  | { type: 'pick'; control: string; agent: string; session: string; model: string; value: string; press?: number }
  | { type: 'draft'; text: string; keep: string; session: string; revision?: number }
  | { type: 'pathCompletion'; session: string; request: number; token: string; caret: number }
  | { type: 'answerAsk'; session: string; id: string; answer: AskAnswer }
  | { type: 'dropUris'; session: string; types: string[]; values: Array<{ type: string; data: string }> }
  | { type: 'beginFileStaging'; session: string; token: string }
  | { type: 'attachFiles'; session: string; token: string; clipboard: boolean; files: unknown }
  | { type: 'fileReadError'; session: string; token: string; name: string }
  | { type: 'fileRejected'; session: string; code: string; name: string; size: number; rejected: number }
  | { type: 'removeFile'; session: string; value: string }
  | { type: 'sendPrompt'; text: string; session: string; revision: number; attempt?: SubmittedPrompt }
  | { type: 'importPromptRecovery'; submittedPrompts: unknown; request?: string }
  | { type: 'compact'; session: string }
  | { type: 'compactWhenIdle'; session: string; on: boolean; press: number }
  | { type: 'cancelCompaction'; session: string; at: number }
  | { type: 'dismissLive'; session: string; kind: string }
  | { type: 'restoreLive'; session: string; kind: string }
  | { type: 'stopTurn'; session: string }
  | { type: 'dequeue'; value: string; session: string }
  | { type: 'editQueued'; value: string; session: string; revision: number }
  | {
      type: 'acceptQueuedEdit';
      value: string;
      session: string;
      revision: number;
      currentRevision: number;
      accepted: boolean;
    }
  | { type: 'copy'; text: string }
  | { type: 'note'; note: unknown }
  // The first input of one comment edit. The panel saves the comment later, with `note`.
  | { type: 'noteEdit'; session: string }
  | { type: 'armSelectedText'; session: string; key: string }
  | { type: 'selectedTextHandoff'; session: string; key: string; text: string; copyLabels: boolean }
  | { type: 'armLinkMenu'; token: string; destination: LinkDestination }
  | { type: 'linkIcon'; path: string }
  | { type: 'armSessionMenu'; session: string }
  | { type: 'armComposer' }
  | { type: 'showReaderParent'; session: string }
  // `turn` is the turn that a link names or that a draft began from. A link always has the prompt ID. The host answers
  // the turn with one `turnReveal`, and `stopReveal` ends it.
  | {
      type: 'showSession';
      session: string;
      parent?: true;
      responseLink?: true;
      turn?: Pick<LinkedTurn, 'startedAt'> & Partial<LinkedTurn> & { request: string };
    }
  // `refresh` marks a post that follows a host change to the labels, not a reader opening the editor.
  | { type: 'labelEditor'; session: string; refresh?: true }
  | { type: 'setLabels'; session: string; names: string[] }
  | { type: 'setViews'; views: SavedView[] }
  // `request` names this rename, so the panel can tell its answer from an earlier one's.
  | { type: 'renameSession'; session: string; request: number; title: string }
  | { type: 'setRailFilters'; railFilters: SavedRailFilter[] }
  | { type: 'sessionMembership'; action: 'archive' | 'unarchive' | 'unpin'; session: string }
  | { type: 'sessionMembership'; action: 'pin'; session: string; openPinned?: boolean }
  | { type: 'setLayout'; key: 'cardLayout'; value: CardLayout }
  | { type: 'setLayout'; key: 'promptPosition'; value: PromptPosition }
  | { type: 'setLayout'; key: 'response'; value: ResponseTexts }
  | ({ type: 'setAutoCompact' } & AutoCompactChange)
  // Opens the Settings editor on Arc's settings.
  | { type: 'openSettings' }
  | { type: 'exportSession'; session: string }
  | { type: 'saveState'; state: unknown }
  // Panel usage metrics: the counts since the page last posted, and its committed queries in commit order.
  | { type: 'panelUsageMetrics'; counts: Record<string, number>; queries: string[]; focus?: UsageFocusReport }
  | { type: 'search'; text: string; retained?: boolean }
  // `part` names the far page whose older turns load. Absent loads the turns in order. `auto` marks a request that no
  // press sent.
  | { type: 'loadOlder'; session: string; token: string; part?: number; auto?: true }
  // Load the bookmarked turn. `stopReveal` ends the same request.
  | { type: 'revealTurn'; session: string; startedAt: number; promptId?: string; request: string }
  | { type: 'stopReveal'; request: string }
  // The row of the bookmark list that the pointer or the focus reached last, or null once the list closed.
  | { type: 'pointBookmark'; turn: PointedBookmark | null }
  // The turn of the link that has the pointer, or else the keyboard focus, or null once neither is on one.
  | { type: 'pointTurnLink'; turn: (LinkedTurn & { session: string }) | null }
  | { type: 'bookmark'; change: BookmarkChange }
  | { type: 'openLink'; href: string; beside: boolean }
  | { type: 'openDirectory'; path: string }
  | { type: 'openLink'; destination: FileCitationDestination; beside: boolean }
  | { type: 'openVisualization'; path: string }
  | { type: 'openImage'; path: string; beside: boolean }
  | { type: 'openTurnDiff'; key: string; beside: boolean }
  | { type: 'openCommit'; key: string; sha: string; dir: string | null; beside: boolean }
  | { type: 'openFile'; key: string; path: string; beside: boolean; sourceSessionId?: string }
  | { type: 'openSkill'; key: string; path: string; beside: boolean };

function record(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

function linkIconAnswer(value: unknown): LinkIconAnswer | null {
  if (!value || typeof value !== 'object') return null;
  const { glyph, image } = value as Record<string, unknown>;
  if (isString(image)) return { image };
  if (!glyph || typeof glyph !== 'object') return null;
  const { character, font, size, colour } = glyph as Record<string, unknown>;
  return isString(character) && isString(font) && isString(size) && isString(colour)
    ? { glyph: { character, font, size, colour } }
    : null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hostToPanelKind(value: unknown): value is HostToPanel['type'] {
  return isString(value) && Object.prototype.hasOwnProperty.call(HOST_TO_PANEL_KINDS, value);
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || isString(value);
}

function records(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every((entry) => record(entry) !== null);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function labelCount(value: unknown): value is LabelRow {
  const row = record(value);
  return !!row && isString(row.name) && isFiniteNumber(row.count) && isString(row.countName);
}

function labelEditorRow(value: unknown): value is LabelEditorRow {
  const row = record(value);
  return labelCount(value) && typeof row?.applied === 'boolean';
}

// Check saved-view fields here. The extension normalizes the accepted list.
function savedViewRow(value: unknown): value is SavedView {
  const row = record(value);
  return (
    !!row &&
    isString(row.id) &&
    row.id !== '' &&
    isString(row.name) &&
    isString(row.query) &&
    typeof row.archived === 'boolean'
  );
}

function savedViews(value: unknown): value is SavedView[] {
  return Array.isArray(value) && value.every(savedViewRow);
}

function savedRailFilterRow(value: unknown): value is SavedRailFilter {
  const row = record(value);
  return (
    !!row &&
    isString(row.id) &&
    row.id !== '' &&
    isString(row.name) &&
    isString(row.query) &&
    RAIL_SORTS.includes(row.sort as RailSort) &&
    (row.lens === undefined || row.lens === null || isStoredRailLens(row.lens))
  );
}

function savedRailFilters(value: unknown): value is SavedRailFilter[] {
  return Array.isArray(value) && value.every(savedRailFilterRow);
}

function sessionAdoption(value: unknown): value is PanelSessionAdoption {
  const adoption = record(value);
  return !!adoption && isString(adoption.provisional) && isString(adoption.durable);
}

function composerFile(value: unknown): value is ComposerFile {
  const file = record(value);
  return (
    !!file &&
    isString(file.id) &&
    isString(file.label) &&
    isString(file.name) &&
    isFiniteNumber(file.size) &&
    (file.preview === null || isString(file.preview)) &&
    isString(file.kind) &&
    isString(file.stem) &&
    isString(file.ext) &&
    isString(file.sizeLabel) &&
    isOptionalString(file.removeLabel) &&
    isOptionalString(file.removeName) &&
    isOptionalString(file.removeControl)
  );
}

function pathEntry(value: unknown): value is PathEntry {
  const entry = record(value);
  return (
    !!entry &&
    isString(entry.name) &&
    typeof entry.directory === 'boolean' &&
    isString(entry.label) &&
    isString(entry.accessibleName) &&
    isString(entry.completion)
  );
}

function composerLive(value: unknown): value is ComposerLive {
  const live = record(value);
  return (
    !!live &&
    (live.kind === 'prompt' || live.kind === 'compact') &&
    (live.state === 'sent' ||
      live.state === 'running' ||
      live.state === 'failed' ||
      live.state === 'done' ||
      live.state === 'interrupted' ||
      live.state === 'unknown') &&
    (live.tone === 'running' ||
      live.tone === 'failed' ||
      live.tone === 'done' ||
      live.tone === 'interrupted' ||
      live.tone === 'unknown') &&
    isString(live.relative) &&
    isString(live.absolute) &&
    isString(live.agent) &&
    isString(live.model) &&
    (live.effort === undefined || isString(live.effort)) &&
    (live.speed === undefined || live.speed === null || isString(live.speed)) &&
    isString(live.label) &&
    isString(live.headline) &&
    isString(live.status) &&
    isString(live.reply) &&
    isFiniteNumber(live.at) &&
    (live.since === null || isFiniteNumber(live.since)) &&
    isString(live.dismissLabel) &&
    isString(live.dismissName) &&
    isString(live.dismissControl) &&
    isString(live.restoreLabel) &&
    isString(live.restoreName) &&
    isString(live.restoreControl) &&
    (live.cancelCompaction === undefined || (live.kind === 'compact' && live.cancelCompaction === true)) &&
    (live.cancelStopsTurn === undefined || (live.cancelCompaction === true && isString(live.cancelStopsTurn))) &&
    isString(live.reason) &&
    Array.isArray(live.files) &&
    live.files.every(composerFile)
  );
}

/** Return the string value, or the fallback for a missing or non-string field. */
function textOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

// A drop carries a few short type names and URI text. The host bounds both before it reads them.
const DROP_TYPES_LIMIT = 24;
const DROP_VALUES_LIMIT = 8;
const DROP_DATA_LIMIT = 1_000_000;

function dropPayload(m: Record<string, unknown>): {
  types: string[];
  values: Array<{ type: string; data: string }>;
} {
  const types = Array.isArray(m.types)
    ? m.types
        .filter(isString)
        .slice(0, DROP_TYPES_LIMIT)
        .map((type) => type.slice(0, 120))
    : [];
  const values = Array.isArray(m.values)
    ? m.values
        .flatMap((value) => {
          const held = record(value);
          return held && isString(held.type) && isString(held.data) && held.data.length <= DROP_DATA_LIMIT
            ? [{ type: held.type.slice(0, 120), data: held.data }]
            : [];
        })
        .slice(0, DROP_VALUES_LIMIT)
    : [];
  return { types, values };
}

function setupId(value: unknown): value is string {
  return isString(value) && value.trim().length > 0 && value.length <= SETUP_ID_LIMIT;
}

function savePinAttempt(value: unknown): value is string {
  return isString(value) && /^[a-f0-9]{32}$/.test(value);
}

// The launcher request names a row the host offered or a setup made of values the host
// offered. The host checks the choice against its current view.
function launcherRequest(raw: unknown): LauncherRequest | null {
  const m = record(raw);
  if (!m) {
    return null;
  }
  if (m.kind === 'row' && isString(m.key)) {
    return { kind: 'row', key: m.key };
  }
  if (
    m.kind === 'custom' &&
    isString(m.agent) &&
    isString(m.model) &&
    isString(m.effort) &&
    isString(m.permissionMode)
  ) {
    return {
      kind: 'custom',
      agent: m.agent,
      model: m.model,
      effort: m.effort,
      permissionMode: m.permissionMode,
    };
  }
  return null;
}

// Question answers contain chosen labels and written text. Check both parts of every value.
function askAnswer(raw: unknown): AskAnswer | null {
  const m = record(raw);
  if (!m) {
    return null;
  }
  if (m.decision === 'allow') {
    return { decision: 'allow' };
  }
  if (m.decision === 'deny' && isString(m.reason)) {
    return { decision: 'deny', reason: m.reason };
  }
  if (m.decision === 'answer') {
    const answers = record(m.answers);
    if (!answers) {
      return null;
    }
    const picked: Record<string, AskQuestionAnswer> = {};
    for (const [id, value] of Object.entries(answers)) {
      const given = record(value);
      if (!given || !Array.isArray(given.labels) || !given.labels.every(isString)) {
        return null;
      }
      if (!isString(given.written)) {
        return null;
      }
      picked[id] = { labels: [...given.labels], written: given.written };
    }
    return { decision: 'answer', answers: picked };
  }
  return null;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function parseHostToPanel(raw: unknown): HostToPanel | null {
  const m = record(raw);
  if (!m) {
    return null;
  }
  switch (m.type) {
    case 'applySessionFilter':
      return Object.keys(m).sort().join(',') === 'deadline,query,request,type' &&
        isString(m.request) &&
        m.request.length > 0 &&
        m.request.length <= 128 &&
        isString(m.query) &&
        m.query.length <= RAIL_FILTER_QUERY_LIMIT &&
        !sessionQueryError(m.query) &&
        isFiniteNumber(m.deadline)
        ? { type: 'applySessionFilter', request: m.request, query: m.query, deadline: m.deadline }
        : null;
    case 'health':
      return Number.isSafeInteger(m.sequence) && (m.sequence as number) > 0
        ? { type: 'health', sequence: m.sequence as number }
        : null;
    case 'visibility':
      return typeof m.visible === 'boolean' && Number.isSafeInteger(m.revision) && (m.revision as number) >= 0
        ? { type: 'visibility', visible: m.visible, revision: m.revision as number }
        : null;
    case 'queryContext': {
      if (!validQueryContext(m.queryContext)) return null;
      if (positiveInteger(m.identityBase))
        return { type: 'queryContext', queryContext: m.queryContext, identityBase: m.identityBase };
      return m.identityBase === undefined && m.queryContext.identities !== undefined
        ? { type: 'queryContext', queryContext: m.queryContext }
        : null;
    }
    case 'startupProgress':
      return (m.complete === undefined || typeof m.complete === 'boolean') &&
        (m.failed === undefined || typeof m.failed === 'boolean') &&
        (m.held === undefined || typeof m.held === 'boolean') &&
        (m.firstProject === undefined || positiveInteger(m.firstProject)) &&
        Number.isSafeInteger(m.generation) &&
        Number.isSafeInteger(m.sequence) &&
        isString(m.epoch) &&
        Number.isSafeInteger(m.completed) &&
        Number.isSafeInteger(m.known) &&
        (m.generation as number) >= 0 &&
        (m.sequence as number) >= 0 &&
        (m.completed as number) >= 0 &&
        (m.known as number) >= (m.completed as number)
        ? (m as Extract<HostToPanel, { type: 'startupProgress' }>)
        : null;
    case 'firstProjectInvalidated':
      return positiveInteger(m.epoch) ? { type: 'firstProjectInvalidated', epoch: m.epoch } : null;
    case 'focusProjectSpend':
      return { type: 'focusProjectSpend' };
    case 'openLauncher':
      if (m.firstProject !== undefined && !positiveInteger(m.firstProject)) return null;
      return {
        type: 'openLauncher',
        custom: m.custom === true,
        ...(m.firstProject === undefined ? {} : { firstProject: m.firstProject }),
      };
    case 'savePinnedSetupResult':
      return savePinAttempt(m.attempt) && typeof m.saved === 'boolean'
        ? { type: 'savePinnedSetupResult', attempt: m.attempt, saved: m.saved }
        : null;
    case 'labelEditor':
      return isString(m.session) && isString(m.heading) && Array.isArray(m.rows) && m.rows.every(labelEditorRow)
        ? {
            type: 'labelEditor',
            session: m.session,
            heading: m.heading,
            rows: m.rows,
          }
        : null;
    case 'labelsChanged':
      return isString(m.session) ? { type: 'labelsChanged', session: m.session } : null;
    case 'openLabelEditor':
      return isString(m.session) ? { type: 'openLabelEditor', session: m.session } : null;
    case 'openViewEditor':
      return isString(m.view) && (m.mode === 'rename' || m.mode === 'delete')
        ? { type: 'openViewEditor', view: m.view, mode: m.mode }
        : null;
    case 'openSessionRename':
      return isString(m.session) && m.session.length > 0 && isString(m.title)
        ? { type: 'openSessionRename', session: m.session, title: m.title }
        : null;
    case 'sessionRenameResult':
      return isString(m.session) &&
        m.session.length > 0 &&
        Number.isSafeInteger(m.request) &&
        isString(m.title) &&
        isString(m.error)
        ? {
            type: 'sessionRenameResult',
            session: m.session,
            request: m.request as number,
            title: m.title,
            error: m.error,
          }
        : null;
    case 'focusComposer':
      return isString(m.session) && (m.firstProject === undefined || positiveInteger(m.firstProject))
        ? {
            type: 'focusComposer',
            session: m.session,
            ...(m.firstProject === undefined ? {} : { firstProject: m.firstProject }),
          }
        : null;
    case 'contextDetail':
      if (m.detail && typeof m.detail === 'object' && 'messageBreakdown' in m.detail && !validContextDetail(m.detail)) {
        const { messageBreakdown: _messageBreakdown, ...categories } = m.detail;
        if (validContextDetail(categories)) return { type: 'contextDetail', detail: categories };
      }
      return validContextDetail(m.detail)
        ? { type: 'contextDetail', detail: m.detail }
        : contextIdentity(m.detail)
          ? {
              type: 'contextDetail',
              detail: unavailableContext({
                session: m.detail.session,
                provider: m.detail.provider,
                model: m.detail.model,
                source: m.detail.source,
                generation: m.detail.generation,
                request: m.detail.request,
              }),
            }
          : null;
    case 'pathCompletion':
      return isString(m.session) &&
        isFiniteNumber(m.request) &&
        isString(m.token) &&
        isFiniteNumber(m.caret) &&
        Array.isArray(m.rows) &&
        m.rows.every(pathEntry)
        ? {
            type: 'pathCompletion',
            session: m.session,
            request: m.request,
            token: m.token,
            caret: m.caret,
            rows: m.rows,
          }
        : null;
    case 'insertPrompt':
      return isString(m.session) && isString(m.text)
        ? { type: 'insertPrompt', session: m.session, text: m.text }
        : null;
    case 'fileStaging':
      return isString(m.session)
        ? {
            type: 'fileStaging',
            session: m.session,
            token: textOr(m.token, ''),
            pending: m.pending === true,
            ...(typeof m.count === 'number' && Number.isInteger(m.count) && m.count > 0 ? { count: m.count } : {}),
          }
        : null;
    case 'fileStagingRejected':
      return isString(m.session) && isString(m.token)
        ? { type: 'fileStagingRejected', session: m.session, token: m.token }
        : null;
    case 'usage':
      return { type: 'usage', usage: m.usage as PanelUsage | null };
    case 'askRejected':
      return isString(m.session) && isString(m.id) ? { type: 'askRejected', session: m.session, id: m.id } : null;
    case 'projectSpend':
      return { type: 'projectSpend', projectSpend: m.projectSpend as ProjectSpend | null };
    case 'linkIcon':
      return isString(m.path) ? { type: 'linkIcon', path: m.path, icon: linkIconAnswer(m.icon) } : null;
    case 'linkIconsChanged':
      return { type: 'linkIconsChanged' };
    case 'layout': {
      const layout = record(m.layout);
      if (!layout) return null;
      const { cardLayout, promptPosition, response } = layout;
      return isCardLayout(cardLayout) && isPromptPosition(promptPosition) && isResponseTexts(response)
        ? { type: 'layout', layout: { cardLayout, promptPosition, response } }
        : null;
    }
    case 'autoCompact': {
      const { whenIdle, idleMinimum } = record(m.autoCompact) ?? {};
      return typeof whenIdle === 'boolean' && isIdleMinimum(idleMinimum)
        ? { type: 'autoCompact', autoCompact: { whenIdle, idleMinimum } }
        : null;
    }
    case 'live':
      return isString(m.session) && Array.isArray(m.live) && m.live.every(composerLive)
        ? { type: 'live', session: m.session, live: m.live }
        : null;
    case 'activity':
      return records(m.cards)
        ? { type: 'activity', cards: m.cards as unknown as PanelCard[] }
        : isString(m.session)
          ? { type: 'activity', session: m.session, card: m.card as PanelCard }
          : null;
    case 'selection':
      return records(m.cards) &&
        records(m.sessions) &&
        records(m.rail) &&
        record(m.stats) !== null &&
        strings(m.replaces)
        ? (m as unknown as SelectionMessage)
        : null;
    case 'rail': {
      const stats = record(m.stats);
      const sessionAdoptions = m.sessionAdoptions === undefined ? [] : m.sessionAdoptions;
      return records(m.rail) &&
        stats !== null &&
        Array.isArray(m.labels) &&
        m.labels.every(labelCount) &&
        savedViews(m.views) &&
        savedRailFilters(m.railFilters) &&
        Array.isArray(sessionAdoptions) &&
        sessionAdoptions.every(sessionAdoption) &&
        strings(m.hidden) &&
        strings(m.pinnedTop) &&
        rowDeltaHeaderValid(m.rows)
        ? {
            type: 'rail',
            rail: m.rail as PanelRailCard[],
            stats: stats as Record<string, PanelStat[]>,
            labels: m.labels,
            views: m.views,
            railFilters: m.railFilters,
            sessionAdoptions,
            hidden: m.hidden,
            pinnedTop: m.pinnedTop,
            ...(m.rows === undefined ? {} : { rows: m.rows as RowDeltaHeader }),
          }
        : null;
    }
    case 'openPick':
      return isString(m.control) ? { type: 'openPick', control: m.control } : null;
    case 'takeDraft':
      return isString(m.session) && isString(m.text) ? { type: 'takeDraft', session: m.session, text: m.text } : null;
    case 'takeQueuedDraft':
      return isString(m.session) &&
        isString(m.text) &&
        Number.isSafeInteger(m.revision) &&
        (m.revision as number) >= 0 &&
        isString(m.value)
        ? {
            type: 'takeQueuedDraft',
            session: m.session,
            text: m.text,
            revision: m.revision as number,
            value: m.value,
            ...(m.whenEmpty === 'ask' || m.whenEmpty === 'take' ? { whenEmpty: m.whenEmpty } : {}),
          }
        : null;
    case 'promptRecovery':
      try {
        return { type: 'promptRecovery', submittedPrompts: mergeSubmittedPrompts(m.submittedPrompts) };
      } catch {
        return null;
      }
    case 'requestPromptRecovery':
      return isString(m.request) ? { type: 'requestPromptRecovery', request: m.request } : null;
    case 'restoreDraft':
      return isString(m.session) && isString(m.text) && typeof m.revision === 'number'
        ? {
            type: 'restoreDraft',
            session: m.session,
            text: m.text,
            revision: m.revision,
            ...(isString(m.notice) && m.notice ? { notice: m.notice } : {}),
          }
        : null;
    case 'notes':
      return { type: 'notes', comments: m.comments as TurnComment[] };
    case 'bookmarks':
      return records(m.bookmarks) ? { type: 'bookmarks', bookmarks: m.bookmarks as unknown as TurnBookmark[] } : null;
    case 'turnReveal': {
      const outcome = TURN_REVEAL_OUTCOMES.find((candidate) => candidate === m.outcome);
      return isString(m.session) && isString(m.request) && outcome
        ? { type: 'turnReveal', session: m.session, request: m.request, outcome }
        : null;
    }
    case 'openComment':
      return isString(m.key) ? { type: 'openComment', key: m.key } : null;
    case 'sendSelectedText':
      return isString(m.key) && m.key.length > 0 && typeof m.copyLabels === 'boolean'
        ? { type: 'sendSelectedText', key: m.key, copyLabels: m.copyLabels }
        : null;
    case 'readerDocument':
      return [m.readerPageId, m.documentId, m.challenge].every(
        (value) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value),
      )
        ? (m as Extract<HostToPanel, { type: 'readerDocument' }>)
        : null;
    case 'readerReadAdmission':
      return isString(m.id) && m.id.length <= 128 && typeof m.admitted === 'boolean'
        ? { type: 'readerReadAdmission', id: m.id, admitted: m.admitted }
        : null;
    case 'readState': {
      const state = parseReadSynchronization(m.state);
      return state ? { type: 'readState', state } : null;
    }
    case 'setRead':
      return isString(m.key) ? { type: 'setRead', key: m.key, read: m.read === true } : null;
    case 'forgetState':
      return typeof m.since === 'number' ? { type: 'forgetState', since: m.since } : null;
    case 'setSessionRead':
      return isString(m.session) ? { type: 'setSessionRead', session: m.session, read: m.read === true } : null;
    case 'setSessionArchived':
      return isString(m.session)
        ? { type: 'setSessionArchived', session: m.session, archived: m.archived === true }
        : null;
    case 'setSessionPinned':
      return isString(m.session) ? { type: 'setSessionPinned', session: m.session, pinned: m.pinned === true } : null;
    case 'setSessionTurnsOpen':
      return isString(m.session) ? { type: 'setSessionTurnsOpen', session: m.session, open: m.open === true } : null;
    case 'setComposerHidden':
      return { type: 'setComposerHidden', hidden: m.hidden === true };
    case 'results':
      return isString(m.query) && isString(m.scope)
        ? { type: 'results', query: m.query, hits: m.hits as SearchHit[], scope: m.scope }
        : null;
    case 'render': {
      // Preserve the complete render object described by RenderMessage.
      const adoptions = m.sessionAdoptions;
      return records(m.cards) &&
        records(m.sessions) &&
        records(m.rail) &&
        record(m.stats) !== null &&
        strings(m.hidden) &&
        strings(m.pinnedTop) &&
        records(m.comments) &&
        records(m.bookmarks) &&
        Array.isArray(m.labels) &&
        m.labels.every(labelCount) &&
        savedViews(m.views) &&
        savedRailFilters(m.railFilters) &&
        Array.isArray(m.iconFonts) &&
        m.iconFonts.every(isString) &&
        Array.isArray(adoptions) &&
        adoptions.every(sessionAdoption) &&
        rowDeltaHeaderValid(m.rows)
        ? (m as RenderMessage)
        : null;
    }
    default:
      return null;
  }
}

function validQueryContext(value: unknown): value is PostedQueryContext {
  const context = record(value);
  return (
    !!context &&
    ['complete', 'incomplete', 'unavailable'].includes(String(context.coverage)) &&
    isString(context.scope) &&
    isString(context.revision) &&
    (context.identities === undefined ||
      (Array.isArray(context.identities) &&
        context.identities.every((value) => {
          const identity = record(value);
          return !!identity && isString(identity.sessionId) && isString(identity.agent);
        })))
  );
}

// One panel usage metrics message holds at most this many counts and queries.
// USAGE_NAME_LIMIT bounds the length of each name, and USAGE_COUNT_LIMIT bounds each count.
export const USAGE_MESSAGE_ENTRIES = 200;
export const USAGE_NAME_LIMIT = 256;
export const USAGE_COUNT_LIMIT = 1_000_000;

// Count names start with `key:` or `view:`. A category name holds a value from its closed list. Every count is a positive integer.
function usageCountEntries(raw: unknown): Record<string, number> | null {
  const entries = record(raw);
  if (!entries) return null;
  const pairs = Object.entries(entries);
  if (pairs.length > USAGE_MESSAGE_ENTRIES) return null;
  for (const [name, count] of pairs) {
    if (name.length > USAGE_NAME_LIMIT || !/^(?:key|view):./.test(name) || !usageCategoryAccepted(name)) return null;
    if (!Number.isSafeInteger(count) || (count as number) < 1 || (count as number) > USAGE_COUNT_LIMIT) return null;
  }
  return Object.fromEntries(pairs) as Record<string, number>;
}

function exactKeys(value: Record<string, unknown>, names: readonly string[]): boolean {
  const held = Object.keys(value).sort();
  return held.length === names.length && [...names].sort().every((name, at) => name === held[at]);
}

function usageSettings(raw: unknown): UsageSettings | null {
  const settings = record(raw);
  if (!settings || !exactKeys(settings, USAGE_SETTING_NAMES)) return null;
  return USAGE_SETTING_NAMES.every((name) => usageSettingAccepted(name, settings[name]))
    ? (settings as unknown as UsageSettings)
    : null;
}

// Focused session list use. Every field is a fixed shape, and the document identifier is bounded text.
function usageFocus(raw: unknown): UsageFocusReport | null {
  const focus = record(raw);
  if (!focus) return null;
  const names = ['active', 'document', 'filter', 'idle'];
  if (!exactKeys(focus, focus.settings === undefined ? names : [...names, 'settings'])) return null;
  const { active, document, filter, idle } = focus;
  if (typeof active !== 'boolean' || typeof document !== 'string' || !document || document.length > USAGE_NAME_LIMIT)
    return null;
  if (!usageSettingAccepted('filter', filter)) return null;
  if (!Number.isSafeInteger(idle) || (idle as number) < 0 || (idle as number) > USAGE_IDLE_MS) return null;
  const settings = focus.settings === undefined ? undefined : usageSettings(focus.settings);
  if (settings === null) return null;
  return {
    active,
    document,
    filter: filter as UsageFocusReport['filter'],
    idle: idle as number,
    ...(settings ? { settings } : {}),
  };
}

// Committed queries, in commit order. Query text is free, but never empty.
function usageQueries(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > USAGE_MESSAGE_ENTRIES) return null;
  return raw.every((query) => typeof query === 'string' && query.length > 0 && query.length <= USAGE_NAME_LIMIT)
    ? (raw as string[])
    : null;
}

export function parsePanelToHost(raw: unknown): PanelToHost | null {
  const m = record(raw);
  if (!m) {
    return null;
  }
  switch (m.type) {
    case 'readerRead': {
      const operation = parseReaderOperation(m.operation);
      return operation ? { type: 'readerRead', operation } : null;
    }
    case 'sessionFilterApplied':
      return Object.keys(m).sort().join(',') === 'request,state,type' &&
        isString(m.request) &&
        m.request.length > 0 &&
        m.request.length <= 128 &&
        record(m.state)
        ? { type: 'sessionFilterApplied', request: m.request, state: m.state }
        : null;
    case 'health':
      return Number.isSafeInteger(m.sequence) && (m.sequence as number) > 0
        ? {
            type: 'health',
            sequence: m.sequence as number,
            // The host counts a rejected answer as silence, so an unusable heap value only drops itself.
            ...(Number.isSafeInteger(m.heapBytes) && (m.heapBytes as number) >= 0
              ? { heapBytes: m.heapBytes as number }
              : {}),
          }
        : null;
    case 'ready': {
      const names = ['readerPageId', 'readerDocumentId', 'readerChallenge'] as const;
      if (names.some((key) => m[key] !== undefined && (typeof m[key] !== 'string' || !/^[a-f0-9]{32}$/.test(m[key]))))
        return null;
      if (m.readerChallenge !== undefined && (m.readerPageId === undefined || m.readerDocumentId === undefined))
        return null;
      return {
        type: 'ready',
        ...Object.fromEntries(names.filter((key) => m[key] !== undefined).map((key) => [key, m[key]])),
      };
    }
    case 'selectionPainted':
      return Number.isSafeInteger(m.id) &&
        (m.id as number) > 0 &&
        isString(m.sessionId) &&
        isFiniteNumber(m.receivedAt) &&
        m.receivedAt >= 0 &&
        ((isFiniteNumber(m.paintedAt) && m.paintedAt >= m.receivedAt && m.reason === undefined) ||
          (m.paintedAt === undefined &&
            (m.reason === 'replaced' ||
              m.reason === 'disposed' ||
              m.reason === 'hidden' ||
              m.reason === 'unsettled' ||
              m.reason === 'rows-gap')))
        ? (m as unknown as Extract<PanelToHost, { type: 'selectionPainted' }>)
        : null;
    case 'painted':
      return Number.isSafeInteger(m.generation) &&
        (m.generation as number) >= 0 &&
        (m.stage === 'railReady' || m.stage === 'firstCard' || m.stage === 'completeRender')
        ? {
            type: 'painted',
            generation: m.generation as number,
            stage: m.stage,
            ...(m.usableRows === true ? { usableRows: true as const } : {}),
            ...(isFiniteNumber(m.paintedAt) ? { paintedAt: m.paintedAt } : {}),
          }
        : null;
    case 'rowsGap':
      return { type: 'rowsGap' };
    case 'initialize':
      return { type: 'initialize' };
    case 'developmentReload':
      return { type: 'developmentReload' };
    case 'refresh':
      return { type: 'refresh' };
    case 'perf':
      return hostToPanelKind(m.kind) && isFiniteNumber(m.ms) && m.ms >= 0
        ? { type: 'perf', kind: m.kind, ms: m.ms }
        : null;
    case 'goBack':
      return { type: 'goBack' };
    case 'goForward':
      return { type: 'goForward' };
    case 'newSession': {
      if (m.owner !== undefined && !isString(m.owner)) return null;
      if (m.firstProject !== undefined && (!positiveInteger(m.firstProject) || !m.owner)) return null;
      const ownership = {
        ...(m.owner === undefined ? {} : { owner: m.owner }),
        ...(m.firstProject === undefined ? {} : { firstProject: m.firstProject }),
      };
      // An omitted request starts the default setup. Reject a malformed request rather than starting a setup the reader did not choose.
      if (m.request === undefined) {
        return { type: 'newSession', ...ownership };
      }
      const request = launcherRequest(m.request);
      if (!request) return null;
      if (request.kind === 'row' && request.key.startsWith('pin:')) {
        const values = normalizeSetupValues(record(m.request)?.values);
        if (!values || !setupId(request.key.slice(4))) return null;
        return { type: 'newSession', request: { ...request, values }, ...ownership };
      }
      return { type: 'newSession', request, ...ownership };
    }
    case 'pinSetup': {
      if (m.owner !== undefined && !isString(m.owner)) return null;
      const ownership = m.owner === undefined ? {} : { owner: m.owner };
      const request = launcherRequest(m.request);
      if (!request) return null;
      if (request.kind === 'custom') return { type: 'pinSetup', request, ...ownership };
      const values = normalizeSetupValues(record(m.request)?.values);
      return values ? { type: 'pinSetup', request: { ...request, values }, ...ownership } : null;
    }
    case 'unpinSetup':
    case 'savePinnedSetup': {
      if ((m.owner !== undefined && !isString(m.owner)) || !setupId(m.id)) return null;
      const values = normalizeSetupValues(m.values);
      if (!values) return null;
      const ownership = m.owner === undefined ? {} : { owner: m.owner };
      if (m.type === 'unpinSetup') return { type: 'unpinSetup', id: m.id, values, ...ownership };
      const original = normalizeSetupValues(m.original);
      return original && savePinAttempt(m.attempt)
        ? { type: 'savePinnedSetup', id: m.id, original, values, attempt: m.attempt, ...ownership }
        : null;
    }
    case 'refreshUsage':
      return {
        type: 'refreshUsage',
        agent: isString(m.agent) ? m.agent : null,
        force: m.force === true,
      };
    case 'requestDefaults':
      return (m.agent === 'claude' || m.agent === 'codex') && isString(m.model) && m.model.length <= 200
        ? { type: 'requestDefaults', agent: m.agent, model: m.model }
        : null;
    case 'openControl':
      return isString(m.control) && isString(m.session)
        ? { type: 'openControl', control: m.control, session: m.session }
        : null;
    case 'pick':
      return isString(m.agent) && isString(m.value) && isString(m.session)
        ? {
            type: 'pick',
            control: String(m.control),
            agent: m.agent,
            session: m.session,
            model: textOr(m.model, ''),
            value: m.value,
            ...(isFiniteNumber(m.press) && { press: m.press }),
          }
        : null;
    case 'draft':
      return isString(m.text) && isString(m.session)
        ? {
            type: 'draft',
            text: m.text,
            keep: textOr(m.keep, m.text),
            session: m.session,
            ...(Number.isSafeInteger(m.revision) ? { revision: m.revision as number } : {}),
          }
        : null;
    case 'contextDetail':
      return contextString(m.session) && !!m.session && contextNumber(m.request) && contextNumber(m.generation)
        ? { type: 'contextDetail', session: m.session, request: m.request, generation: m.generation }
        : null;
    case 'pathCompletion':
      return isString(m.session) && isFiniteNumber(m.request) && isString(m.token) && isFiniteNumber(m.caret)
        ? { type: 'pathCompletion', session: m.session, request: m.request, token: m.token, caret: m.caret }
        : null;
    case 'answerAsk': {
      if (!isString(m.session) || !isString(m.id)) {
        return null;
      }
      const answer = askAnswer(m.answer);
      return answer ? { type: 'answerAsk', session: m.session, id: m.id, answer } : null;
    }
    case 'dropUris':
      return isString(m.session) ? { type: 'dropUris', session: m.session, ...dropPayload(m) } : null;
    case 'beginFileStaging':
      return isString(m.session) ? { type: 'beginFileStaging', session: m.session, token: textOr(m.token, '') } : null;
    case 'attachFiles':
      // Pass files through for host validation. The host reports malformed batches to the reader.
      return isString(m.session)
        ? {
            type: 'attachFiles',
            session: m.session,
            token: textOr(m.token, ''),
            clipboard: m.clipboard === true,
            files: m.files,
          }
        : null;
    case 'fileReadError':
      return isString(m.session)
        ? {
            type: 'fileReadError',
            session: m.session,
            token: textOr(m.token, ''),
            name: textOr(m.name, ''),
          }
        : null;
    case 'fileRejected':
      return isString(m.session)
        ? {
            type: 'fileRejected',
            session: m.session,
            code: textOr(m.code, 'read'),
            name: textOr(m.name, ''),
            size: numberOr(m.size, 0),
            rejected: numberOr(m.rejected, 0),
          }
        : null;
    case 'removeFile':
      return isString(m.session) && isString(m.value)
        ? { type: 'removeFile', session: m.session, value: m.value }
        : null;
    case 'importPromptRecovery':
      return {
        type: 'importPromptRecovery',
        submittedPrompts: m.submittedPrompts,
        ...(isString(m.request) ? { request: m.request } : {}),
      };
    case 'sendPrompt':
      // Invalid or missing revisions normalize to zero.
      return isString(m.text) && isString(m.session)
        ? {
            type: 'sendPrompt',
            text: m.text,
            session: m.session,
            ...(m.attempt && typeof m.attempt === 'object' ? { attempt: m.attempt as SubmittedPrompt } : {}),
            revision:
              typeof m.revision === 'number' && Number.isSafeInteger(m.revision) && m.revision >= 0 ? m.revision : 0,
          }
        : null;
    case 'compact':
      return isString(m.session) ? { type: 'compact', session: m.session } : null;
    case 'compactWhenIdle':
      return isString(m.session) && typeof m.on === 'boolean' && isFiniteNumber(m.press)
        ? { type: 'compactWhenIdle', session: m.session, on: m.on, press: m.press }
        : null;
    case 'cancelCompaction':
      return isString(m.session) && isFiniteNumber(m.at)
        ? { type: 'cancelCompaction', session: m.session, at: m.at }
        : null;
    case 'dismissLive':
      return isString(m.session) ? { type: 'dismissLive', session: m.session, kind: textOr(m.kind, '') } : null;
    case 'restoreLive':
      return isString(m.session) ? { type: 'restoreLive', session: m.session, kind: textOr(m.kind, '') } : null;
    case 'stopTurn':
      return isString(m.session) ? { type: 'stopTurn', session: m.session } : null;
    case 'dequeue':
      return isString(m.value) && isString(m.session) ? { type: 'dequeue', value: m.value, session: m.session } : null;
    case 'editQueued':
      return isString(m.value) && isString(m.session) && Number.isSafeInteger(m.revision) && (m.revision as number) >= 0
        ? { type: 'editQueued', value: m.value, session: m.session, revision: m.revision as number }
        : null;
    case 'acceptQueuedEdit':
      return isString(m.value) &&
        isString(m.session) &&
        Number.isSafeInteger(m.revision) &&
        (m.revision as number) >= 0 &&
        Number.isSafeInteger(m.currentRevision) &&
        (m.currentRevision as number) >= 0 &&
        typeof m.accepted === 'boolean'
        ? {
            type: 'acceptQueuedEdit',
            value: m.value,
            session: m.session,
            revision: m.revision as number,
            currentRevision: m.currentRevision as number,
            accepted: m.accepted,
          }
        : null;
    case 'copy':
      return isString(m.text) ? { type: 'copy', text: m.text } : null;
    case 'note':
      return { type: 'note', note: m.note };
    case 'noteEdit':
      return isString(m.session) ? { type: 'noteEdit', session: m.session } : null;
    case 'armSelectedText':
      return isString(m.session) && m.session.length > 0 && isString(m.key) && m.key.length > 0
        ? { type: 'armSelectedText', session: m.session, key: m.key }
        : null;
    case 'selectedTextHandoff':
      return isString(m.session) &&
        m.session.length > 0 &&
        isString(m.key) &&
        m.key.length > 0 &&
        isString(m.text) &&
        m.text.trim().length > 0 &&
        typeof m.copyLabels === 'boolean'
        ? {
            type: 'selectedTextHandoff',
            session: m.session,
            key: m.key,
            text: m.text,
            copyLabels: m.copyLabels,
          }
        : null;
    case 'armLinkMenu': {
      const destination = parseLinkDestination(m.destination);
      return isString(m.token) && m.token.length > 0 && m.token.length <= 128 && destination
        ? { type: 'armLinkMenu', token: m.token, destination }
        : null;
    }
    case 'linkIcon':
      return isString(m.path) && m.path.length > 0 && m.path.length <= MAX_LINK_ICON_PATH
        ? { type: 'linkIcon', path: m.path }
        : null;
    case 'armSessionMenu':
      return isString(m.session) && m.session.length > 0 ? { type: 'armSessionMenu', session: m.session } : null;
    case 'armComposer':
      return { type: 'armComposer' };
    case 'showReaderParent':
      return isString(m.session) && m.session.length > 0 ? { type: 'showReaderParent', session: m.session } : null;
    case 'showSession': {
      const turn = m.turn && typeof m.turn === 'object' ? (m.turn as Record<string, unknown>) : null;
      const named =
        turn &&
        Number.isFinite(turn.startedAt) &&
        (isString(turn.promptId) || (turn.promptId === undefined && m.responseLink !== true)) &&
        isString(turn.request)
          ? {
              startedAt: turn.startedAt as number,
              ...(isString(turn.promptId) ? { promptId: turn.promptId } : {}),
              request: turn.request,
            }
          : null;
      return isString(m.session) &&
        (m.responseLink === undefined || m.responseLink === true) &&
        (m.turn === undefined || named)
        ? {
            type: 'showSession',
            session: m.session,
            ...(m.parent === true ? { parent: true as const } : {}),
            ...(m.responseLink === true ? { responseLink: true as const } : {}),
            ...(named ? { turn: named } : {}),
          }
        : null;
    }
    case 'labelEditor':
      return isString(m.session)
        ? { type: 'labelEditor', session: m.session, ...(m.refresh === true ? { refresh: true } : {}) }
        : null;
    case 'setLabels':
      // Drop non-string names and pass the remaining complete label list to the host.
      return isString(m.session) && Array.isArray(m.names)
        ? { type: 'setLabels', session: m.session, names: m.names.filter(isString) }
        : null;
    case 'setViews':
      // Reject the whole list if any view is malformed. Dropping an entry would delete a view still visible in the panel.
      return savedViews(m.views) ? { type: 'setViews', views: m.views } : null;
    case 'renameSession':
      return isString(m.session) && m.session.length > 0 && Number.isSafeInteger(m.request) && isString(m.title)
        ? { type: 'renameSession', session: m.session, request: m.request as number, title: m.title }
        : null;
    case 'setRailFilters':
      return savedRailFilters(m.railFilters) ? { type: 'setRailFilters', railFilters: m.railFilters } : null;
    case 'sessionMembership':
      if (!isString(m.session)) {
        return null;
      }
      if (m.action === 'pin') {
        if (m.openPinned !== undefined && typeof m.openPinned !== 'boolean') {
          return null;
        }
        return {
          type: 'sessionMembership',
          action: m.action,
          session: m.session,
          ...(m.openPinned === true ? { openPinned: true } : {}),
        };
      }
      return m.action === 'archive' || m.action === 'unarchive' || m.action === 'unpin'
        ? { type: 'sessionMembership', action: m.action, session: m.session }
        : null;
    case 'setLayout':
      if (m.key === 'cardLayout' && isCardLayout(m.value)) {
        return { type: 'setLayout', key: 'cardLayout', value: m.value };
      }
      if (m.key === 'promptPosition' && isPromptPosition(m.value)) {
        return { type: 'setLayout', key: 'promptPosition', value: m.value };
      }
      if (m.key === 'response' && isResponseTexts(m.value)) {
        return { type: 'setLayout', key: 'response', value: m.value };
      }
      return null;
    case 'setAutoCompact':
      if (m.key === 'whenIdle' && typeof m.value === 'boolean') {
        return { type: 'setAutoCompact', key: 'whenIdle', value: m.value };
      }
      return m.key === 'idleMinimum' && isIdleMinimum(m.value)
        ? { type: 'setAutoCompact', key: 'idleMinimum', value: m.value }
        : null;
    case 'openSettings':
      return { type: 'openSettings' };
    case 'exportSession':
      return isString(m.session) && m.session.length > 0 ? { type: 'exportSession', session: m.session } : null;
    case 'saveState':
      // normalizePanelState accepts unknown state values.
      return { type: 'saveState', state: m.state };
    case 'panelUsageMetrics': {
      if (!exactKeys(m, m.focus === undefined ? ['counts', 'queries', 'type'] : ['counts', 'focus', 'queries', 'type']))
        return null;
      const counts = usageCountEntries(m.counts);
      const queries = usageQueries(m.queries);
      const focus = m.focus === undefined ? undefined : usageFocus(m.focus);
      if (!counts || !queries || focus === null) return null;
      return { type: 'panelUsageMetrics', counts, queries, ...(focus ? { focus } : {}) };
    }
    case 'search':
      return { type: 'search', text: textOr(m.text, ''), ...(m.retained === true ? { retained: true } : {}) };
    case 'loadOlder':
      if (!isString(m.session) || (m.part !== undefined && !isFiniteNumber(m.part))) return null;
      return {
        type: 'loadOlder',
        session: m.session,
        token: textOr(m.token, ''),
        ...(m.part === undefined ? {} : { part: m.part }),
        ...(m.auto === true ? { auto: true } : {}),
      };
    case 'revealTurn':
      return isString(m.session) && Number.isFinite(m.startedAt) && isString(m.request)
        ? {
            type: 'revealTurn',
            session: m.session,
            startedAt: m.startedAt as number,
            ...(isString(m.promptId) ? { promptId: m.promptId } : {}),
            request: m.request,
          }
        : null;
    case 'stopReveal':
      return isString(m.request) ? { type: 'stopReveal', request: m.request } : null;
    case 'pointBookmark': {
      if (m.turn === null) return { type: 'pointBookmark', turn: null };
      const turn = record(m.turn);
      return turn && isString(turn.session) && Number.isFinite(turn.startedAt)
        ? {
            type: 'pointBookmark',
            turn: {
              session: turn.session,
              startedAt: turn.startedAt as number,
              ...(isString(turn.promptId) ? { promptId: turn.promptId } : {}),
            },
          }
        : null;
    }
    case 'pointTurnLink': {
      if (m.turn === null) return { type: 'pointTurnLink', turn: null };
      const turn = record(m.turn);
      return turn && isString(turn.session) && Number.isFinite(turn.startedAt) && isString(turn.promptId)
        ? {
            type: 'pointTurnLink',
            turn: { session: turn.session, startedAt: turn.startedAt as number, promptId: turn.promptId },
          }
        : null;
    }
    case 'bookmark': {
      const change = record(m.change);
      return change &&
        (change.op === 'set' || change.op === 'remove' || change.op === 'headline') &&
        isString(change.sessionId) &&
        Number.isFinite(change.startedAt)
        ? {
            type: 'bookmark',
            change: {
              op: change.op,
              sessionId: change.sessionId,
              startedAt: change.startedAt as number,
              ...(isString(change.promptId) ? { promptId: change.promptId } : {}),
              headline: textOr(change.headline, ''),
            },
          }
        : null;
    }
    case 'openDirectory':
      return isString(m.path) ? { type: 'openDirectory', path: m.path } : null;
    case 'openLink':
      if (m.destination !== undefined) {
        const destination = record(m.destination);
        return destination && destination.kind === 'fileCitation' && isString(destination.path) && m.href === undefined
          ? {
              type: 'openLink',
              destination: { kind: 'fileCitation', path: destination.path },
              beside: m.beside === true,
            }
          : null;
      }
      return isString(m.href) ? { type: 'openLink', href: m.href, beside: m.beside === true } : null;
    case 'openVisualization':
      return isString(m.path) ? { type: 'openVisualization', path: m.path } : null;
    case 'openImage':
      return isString(m.path) ? { type: 'openImage', path: m.path, beside: m.beside === true } : null;
    case 'openTurnDiff':
      return isString(m.key) ? { type: 'openTurnDiff', key: m.key, beside: m.beside === true } : null;
    case 'openCommit':
      // Preserve a missing directory as null. The host reports commits whose directory is unavailable.
      return isString(m.key) && isString(m.sha)
        ? {
            type: 'openCommit',
            key: m.key,
            sha: m.sha,
            dir: isString(m.dir) ? m.dir : null,
            beside: m.beside === true,
          }
        : null;
    case 'openFile':
      return isString(m.key) && isString(m.path)
        ? {
            type: 'openFile',
            key: m.key,
            path: m.path,
            beside: m.beside === true,
            ...(isString(m.sourceSessionId) ? { sourceSessionId: m.sourceSessionId } : {}),
          }
        : null;
    case 'openSkill':
      return isString(m.key) && isString(m.path)
        ? { type: 'openSkill', key: m.key, path: m.path, beside: m.beside === true }
        : null;
    default:
      return null;
  }
}

// Every message variant requires a named handler. Missing handlers fail the typecheck.
type Handlers<M extends { type: string }, R> = {
  [K in M['type']]: (message: Extract<M, { type: K }>) => R;
};

export type HostToPanelHandlers = Handlers<HostToPanel, void>;
export type PanelToHostHandlers<R> = Handlers<PanelToHost, R>;

// The default branch assigns to never, so unhandled variants fail the typecheck.
export function dispatchHostToPanel(message: HostToPanel, handlers: HostToPanelHandlers): void {
  switch (message.type) {
    case 'readerDocument':
      return handlers.readerDocument(message);
    case 'readerReadAdmission':
      return handlers.readerReadAdmission(message);
    case 'readState':
      return handlers.readState(message);
    case 'applySessionFilter':
      return handlers.applySessionFilter(message);
    case 'health':
      return handlers.health(message);
    case 'visibility':
      return handlers.visibility(message);
    case 'queryContext':
      return handlers.queryContext(message);
    case 'startupProgress':
      return handlers.startupProgress(message);
    case 'firstProjectInvalidated':
      return handlers.firstProjectInvalidated(message);
    case 'focusProjectSpend':
      return handlers.focusProjectSpend(message);
    case 'openLauncher':
      return handlers.openLauncher(message);
    case 'savePinnedSetupResult':
      return handlers.savePinnedSetupResult(message);
    case 'labelEditor':
      return handlers.labelEditor(message);
    case 'labelsChanged':
      return handlers.labelsChanged(message);
    case 'openLabelEditor':
      return handlers.openLabelEditor(message);
    case 'openViewEditor':
      return handlers.openViewEditor(message);
    case 'openSessionRename':
      return handlers.openSessionRename(message);
    case 'sessionRenameResult':
      return handlers.sessionRenameResult(message);
    case 'focusComposer':
      return handlers.focusComposer(message);
    case 'contextDetail':
      return handlers.contextDetail(message);
    case 'pathCompletion':
      return handlers.pathCompletion(message);
    case 'insertPrompt':
      return handlers.insertPrompt(message);
    case 'fileStaging':
      return handlers.fileStaging(message);
    case 'fileStagingRejected':
      return handlers.fileStagingRejected(message);
    case 'usage':
      return handlers.usage(message);
    case 'askRejected':
      return handlers.askRejected(message);
    case 'projectSpend':
      return handlers.projectSpend(message);
    case 'layout':
      return handlers.layout(message);
    case 'autoCompact':
      return handlers.autoCompact(message);
    case 'linkIcon':
      return handlers.linkIcon(message);
    case 'linkIconsChanged':
      return handlers.linkIconsChanged(message);
    case 'live':
      return handlers.live(message);
    case 'activity':
      return handlers.activity(message);
    case 'rail':
      return handlers.rail(message);
    case 'openPick':
      return handlers.openPick(message);
    case 'takeDraft':
      return handlers.takeDraft(message);
    case 'takeQueuedDraft':
      return handlers.takeQueuedDraft(message);
    case 'promptRecovery':
      return handlers.promptRecovery(message);
    case 'requestPromptRecovery':
      return handlers.requestPromptRecovery(message);
    case 'restoreDraft':
      return handlers.restoreDraft(message);
    case 'notes':
      return handlers.notes(message);
    case 'bookmarks':
      return handlers.bookmarks(message);
    case 'turnReveal':
      return handlers.turnReveal(message);
    case 'openComment':
      return handlers.openComment(message);
    case 'sendSelectedText':
      return handlers.sendSelectedText(message);
    case 'setRead':
      return handlers.setRead(message);
    case 'forgetState':
      return handlers.forgetState(message);
    case 'setSessionRead':
      return handlers.setSessionRead(message);
    case 'setSessionArchived':
      return handlers.setSessionArchived(message);
    case 'setSessionPinned':
      return handlers.setSessionPinned(message);
    case 'setSessionTurnsOpen':
      return handlers.setSessionTurnsOpen(message);
    case 'setComposerHidden':
      return handlers.setComposerHidden(message);
    case 'results':
      return handlers.results(message);
    case 'selection':
      return handlers.selection(message);
    case 'render':
      return handlers.render(message);
    default: {
      const missing: never = message;
      return missing;
    }
  }
}

export function dispatchPanelToHost<R>(message: PanelToHost, handlers: PanelToHostHandlers<R>): R {
  switch (message.type) {
    case 'readerRead':
      return handlers.readerRead(message);
    case 'sessionFilterApplied':
      return handlers.sessionFilterApplied(message);
    case 'health':
      return handlers.health(message);
    case 'ready':
      return handlers.ready(message);
    case 'painted':
      return handlers.painted(message);
    case 'selectionPainted':
      return handlers.selectionPainted(message);
    case 'rowsGap':
      return handlers.rowsGap(message);
    case 'initialize':
      return handlers.initialize(message);
    case 'developmentReload':
      return handlers.developmentReload(message);
    case 'refresh':
      return handlers.refresh(message);
    case 'perf':
      return handlers.perf(message);
    case 'goBack':
      return handlers.goBack(message);
    case 'goForward':
      return handlers.goForward(message);
    case 'newSession':
      return handlers.newSession(message);
    case 'pinSetup':
      return handlers.pinSetup(message);
    case 'unpinSetup':
      return handlers.unpinSetup(message);
    case 'savePinnedSetup':
      return handlers.savePinnedSetup(message);
    case 'refreshUsage':
      return handlers.refreshUsage(message);
    case 'requestDefaults':
      return handlers.requestDefaults(message);
    case 'openControl':
      return handlers.openControl(message);
    case 'pick':
      return handlers.pick(message);
    case 'draft':
      return handlers.draft(message);
    case 'contextDetail':
      return handlers.contextDetail(message);
    case 'pathCompletion':
      return handlers.pathCompletion(message);
    case 'answerAsk':
      return handlers.answerAsk(message);
    case 'dropUris':
      return handlers.dropUris(message);
    case 'beginFileStaging':
      return handlers.beginFileStaging(message);
    case 'attachFiles':
      return handlers.attachFiles(message);
    case 'fileReadError':
      return handlers.fileReadError(message);
    case 'fileRejected':
      return handlers.fileRejected(message);
    case 'removeFile':
      return handlers.removeFile(message);
    case 'importPromptRecovery':
      return handlers.importPromptRecovery(message);
    case 'sendPrompt':
      return handlers.sendPrompt(message);
    case 'compact':
      return handlers.compact(message);
    case 'compactWhenIdle':
      return handlers.compactWhenIdle(message);
    case 'cancelCompaction':
      return handlers.cancelCompaction(message);
    case 'dismissLive':
      return handlers.dismissLive(message);
    case 'restoreLive':
      return handlers.restoreLive(message);
    case 'stopTurn':
      return handlers.stopTurn(message);
    case 'dequeue':
      return handlers.dequeue(message);
    case 'editQueued':
      return handlers.editQueued(message);
    case 'acceptQueuedEdit':
      return handlers.acceptQueuedEdit(message);
    case 'copy':
      return handlers.copy(message);
    case 'note':
      return handlers.note(message);
    case 'noteEdit':
      return handlers.noteEdit(message);
    case 'armSelectedText':
      return handlers.armSelectedText(message);
    case 'selectedTextHandoff':
      return handlers.selectedTextHandoff(message);
    case 'armLinkMenu':
      return handlers.armLinkMenu(message);
    case 'linkIcon':
      return handlers.linkIcon(message);
    case 'armSessionMenu':
      return handlers.armSessionMenu(message);
    case 'armComposer':
      return handlers.armComposer(message);
    case 'showReaderParent':
      return handlers.showReaderParent(message);
    case 'showSession':
      return handlers.showSession(message);
    case 'labelEditor':
      return handlers.labelEditor(message);
    case 'setLabels':
      return handlers.setLabels(message);
    case 'setViews':
      return handlers.setViews(message);
    case 'renameSession':
      return handlers.renameSession(message);
    case 'setRailFilters':
      return handlers.setRailFilters(message);
    case 'sessionMembership':
      return handlers.sessionMembership(message);
    case 'setLayout':
      return handlers.setLayout(message);
    case 'setAutoCompact':
      return handlers.setAutoCompact(message);
    case 'openSettings':
      return handlers.openSettings(message);
    case 'exportSession':
      return handlers.exportSession(message);
    case 'saveState':
      return handlers.saveState(message);
    case 'panelUsageMetrics':
      return handlers.panelUsageMetrics(message);
    case 'search':
      return handlers.search(message);
    case 'loadOlder':
      return handlers.loadOlder(message);
    case 'revealTurn':
      return handlers.revealTurn(message);
    case 'stopReveal':
      return handlers.stopReveal(message);
    case 'pointBookmark':
      return handlers.pointBookmark(message);
    case 'pointTurnLink':
      return handlers.pointTurnLink(message);
    case 'bookmark':
      return handlers.bookmark(message);
    case 'openDirectory':
      return handlers.openDirectory(message);
    case 'openLink':
      return handlers.openLink(message);
    case 'openVisualization':
      return handlers.openVisualization(message);
    case 'openImage':
      return handlers.openImage(message);
    case 'openTurnDiff':
      return handlers.openTurnDiff(message);
    case 'openCommit':
      return handlers.openCommit(message);
    case 'openFile':
      return handlers.openFile(message);
    case 'openSkill':
      return handlers.openSkill(message);
    default: {
      const missing: never = message;
      return missing;
    }
  }
}
