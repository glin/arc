import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import {
  readCodexSession,
  readSessionCodexOpening,
  CODEX_OPENING_BYTES,
  OPENING_PAST_BOUND,
  createCodexSessionReducer,
  openingRecordOf,
} from './codex.ts';
import {
  readSession,
  readQualifiedOpening,
  readFromCwdRecords,
  CWD_FIRST_READ,
  normalizeFsPath,
  sameSessionRevision,
  revisionOf,
  supportedFileIdentity,
  createClaudeSessionReducer,
  type SessionFile,
  type Turn,
  type TurnOutcome,
  type FileRevision,
  type SessionRead,
  type ClaudeChildSessionFile,
  type ClaudeChildSessionReference,
} from './transcript.ts';
import { compactionReplaces, contextTurnOf, currentContextOf, turnConfirmsPick, type LastReply } from './turncard.ts';
import type { RailStatus, SessionParentEdge } from './turnrail.ts';
import { liveBackgroundCommands, sessionStatusOf } from './turnrail.ts';
import type { SessionStatus } from './domain/session-query.ts';
import { railStatusRuns } from './domain/session-query.ts';
import { onlyGrew } from './derivedcache.ts';
import { READ_OBSERVATION_BYTES, type ReadObservationFacts } from './sessionwrites.ts';
import type { Ask, EffortCacheRebuild } from './agentwire';
import { READ_LIMIT, type AgentReadSource } from './domain/read.ts';
import { createClaudeRepeatedFilter, ClaudeRepeatedPrefix } from './clauderepeated.ts';
import { meterRead } from './readmeter.ts';
import {
  beginForwardSessionRecovery,
  readStableRange,
  ForwardRecoveryLimit,
  type IncrementalSessionResult,
  type ForwardRecoveryControl,
} from './history';
import { isCompressedRollout } from './compressedrollouts.ts';

export function savedLinkSizes(
  children: readonly ClaudeChildSessionFile[],
  references: readonly ClaudeChildSessionReference[],
) {
  let dispatches = 0;
  for (const reference of references) if (reference.kind === 'dispatch') dispatches++;
  return {
    'savedLinks:size:child': children.length,
    'savedLinks:size:dispatch': dispatches,
    'savedLinks:size:subagent': references.length - dispatches,
  };
}

export function refusedLinkCounts(
  children: readonly ClaudeChildSessionFile[],
  references: readonly ClaudeChildSessionReference[],
  parents: readonly SessionFile[],
  census: readonly SessionFile[],
  inScope: (cwd: string) => boolean,
): Record<string, number> {
  const parentPaths = new Map(parents.map((source) => [normalizeFsPath(source.file), source]));
  const childSources = new Map(census.map((source) => [normalizeFsPath(source.file), source]));
  const sessionIds = new Set<string>();
  for (const source of parentPaths.values()) sessionIds.add(source.sessionId);
  for (const source of childSources.values()) sessionIds.add(source.sessionId);
  const causes = {
    'savedLinks:child:gone': 0,
    'savedLinks:child:unread': 0,
    'savedLinks:child:identity': 0,
    'savedLinks:child:smaller': 0,
    'savedLinks:child:folder': 0,
    'savedLinks:child:scope': 0,
    'savedLinks:child:parent': 0,
    'savedLinks:dispatch:file': 0,
    'savedLinks:dispatch:parent': 0,
    'savedLinks:subagent:file': 0,
    'savedLinks:subagent:parent': 0,
  };
  for (const child of children) {
    const source = childSources.get(normalizeFsPath(child.file));
    if (!source) causes['savedLinks:child:gone']++;
    else if (!source.cwd) causes['savedLinks:child:unread']++;
    else if (
      source.sessionId !== child.sessionId ||
      String(source.dev) !== String(child.dev) ||
      String(source.ino) !== String(child.ino)
    )
      causes['savedLinks:child:identity']++;
    else if (source.size < child.size) causes['savedLinks:child:smaller']++;
    else if (source.cwd !== child.cwd) causes['savedLinks:child:folder']++;
    else if (!inScope(source.cwd)) causes['savedLinks:child:scope']++;
    if (!sessionIds.has(child.parentSessionId)) causes['savedLinks:child:parent']++;
  }
  for (const reference of references) {
    const kind = reference.kind === 'dispatch' ? 'dispatch' : 'subagent';
    if (reference.file !== null) {
      const file = normalizeFsPath(reference.file);
      if (!parentPaths.has(file) && !childSources.has(file)) causes[`savedLinks:${kind}:file`]++;
    }
    if (!sessionIds.has(reference.parentSessionId)) causes[`savedLinks:${kind}:parent`]++;
  }
  return {
    ...savedLinkSizes(children, references),
    ...Object.fromEntries(Object.entries(causes).filter(([, count]) => count > 0)),
  };
}

export const SESSION_READ_LIMITS = {
  turns: 20,
  bytes: 512 * 1024,
  // The largest file that a read takes whole for an opening past the first 64 KiB.
  wholeBytes: 8 * 1024 * 1024,
  outputBytes: 48 * 1024,
  qualificationMs: 1000,
} as const;

const dispatchEvidence = new Map<
  string,
  {
    revision: string;
    scan: Generator<void, IncrementalSessionResult<unknown>>;
    control: ForwardRecoveryControl;
    result?: IncrementalSessionResult<unknown>;
  }
>();

export function savedDispatchResponse(
  source: SessionFile | null,
  nativeTurn: string | null,
): import('./dispatchhost').SavedDispatchResponse | null {
  if (!source) return null;
  const before = guardedSourceRevision(source.file);
  if (!before) return null;
  const stat = revisionOf(fs.statSync(source.file, { bigint: true }));
  if (
    !sameSessionRevision(source, stat) ||
    !supportedFileIdentity(stat) ||
    source.dev !== stat.dev ||
    source.ino !== stat.ino
  )
    return null;
  const key = JSON.stringify([source.agent, source.sessionId, source.file]);
  let held = dispatchEvidence.get(key);
  if (!held || held.revision !== before) {
    const control: ForwardRecoveryControl = {
      through: 0,
      readBytes: 0,
      retainedCharge: 0,
      // JSON escaping charges up to six source bytes per report byte. Recovery charges raw records separately.
      retainedLimit: 512 * 1024 * 1024,
      recordLimit: 49 * 1024 * 1024,
      reduceAbove: 49 * 1024 * 1024,
      accepts: () => true,
      fragments: [],
      fragmentBytes: 0,
    };
    const options = {
      maxTurns: 20,
      turnsOnly: true,
      dispatchResponse: true,
      childTranscript: source.childTranscript === true,
    };
    held = {
      revision: before,
      control,
      scan: beginForwardSessionRecovery<unknown>(
        source.file,
        source.agent,
        source.sessionId,
        () =>
          source.agent === 'codex'
            ? createCodexSessionReducer(source.sessionId, options)
            : createClaudeSessionReducer(source.sessionId, options),
        { chunkBytes: 64 * 1024, recovery: control },
      ),
    };
    dispatchEvidence.delete(key);
    dispatchEvidence.set(key, held);
    while (dispatchEvidence.size > 32) dispatchEvidence.delete(dispatchEvidence.keys().next().value!);
  }
  if (!held.result) {
    const through = held.control.through;
    for (let steps = 0; steps < 512 && held.control.through - through < SESSION_READ_LIMITS.bytes; steps++) {
      const next = held.scan.next();
      if (next.done) {
        held.result = next.value;
        break;
      }
    }
  }
  const read = held.result?.read;
  if (!read) return null;
  if (before !== guardedSourceRevision(source.file)) return null;
  const turn = source.agent === 'codex' ? read.turns.find((one) => one.promptId === nativeTurn) : read.turns[0];
  if (!turn || (source.agent === 'claude' && nativeTurn !== '1')) return null;
  return {
    text: source.agent === 'claude' ? (turn.finalResponse?.text ?? '') : turn.summary,
    prompt: turn.prompt,
    promptId: turn.promptId,
    responseIds:
      source.agent === 'claude'
        ? turn.finalResponse?.sourceId
          ? [turn.finalResponse.sourceId]
          : []
        : (turn.responseIds ?? []),
    finished: turn.finished,
    failed: !!turn.error,
    interrupted: turn.interrupted,
  };
}

// Names the exact file revision when it matches the catalog row.
export function savedDispatchRevision(source: SessionFile | null): string | null {
  if (!source) return null;
  try {
    const entry = fs.statSync(source.file, { bigint: true });
    const snapshot = revisionOf(entry);
    if (!supportedFileIdentity(snapshot) || !sameFileRevision(source, snapshot)) return null;
    return JSON.stringify([source.file, exactFileRevision(entry, snapshot)]);
  } catch {
    return null;
  }
}

export type SessionAttention = Extract<SessionStatus, 'input' | 'unread' | 'running'> | 'idle' | 'unknown';

// A paged row names each field that its cap shortened or emptied.
export type SessionTruncatedField = 'id' | 'path' | 'name' | 'setup.model' | 'setup.effort' | 'labels' | 'parent.id';

// The host projection omits source, path, ambiguous, and truncated. The page builder fills them.
export interface SessionListingRow {
  source?: string;
  id: string | null;
  provider: SessionFile['agent'];
  path?: string | null;
  ambiguous?: boolean;
  name: string | null;
  setup: { model: string | null; effort: string | null; source: 'recorded' | 'unavailable' };
  labels: { name: string; source: 'reader' }[] | null;
  pinned: boolean;
  archived: boolean;
  runStatus: RailStatus | 'none' | 'unknown';
  attention: SessionAttention;
  lastActivity: number | null;
  parent: { id: string | null; relation: SessionParentEdge['relation'] | 'reader' } | null;
  agentRun: boolean | null;
  facts: 'current' | 'stale' | 'unparsed';
  truncated?: SessionTruncatedField[];
}

export interface HostedSessionObservation {
  key: string;
  token: number;
  busy: boolean;
  exited: boolean;
  effortCacheRebuild?: EffortCacheRebuild;
  modelChangeWaiting?: true;
  // Claude's list of open background tasks names a subagent or a workflow.
  backgroundAgents?: boolean;
}

export interface SessionRunWitness {
  token: number;
  startedAt?: number;
  source?: { file: string; revision: FileRevision };
  exit?: { at: number; revision: FileRevision };
  exitObserved?: boolean;
}

// Accepted physical identity permits growth before the first busy publication.
export function sessionSourceAdmitted(source: SessionFile, revision: FileRevision): boolean {
  if (
    !Number.isSafeInteger(source.size) ||
    source.size < 0 ||
    !Number.isFinite(source.mtimeMs) ||
    source.mtimeMs < 0 ||
    [source.dev, source.ino, revision.dev, revision.ino].some(
      (id) => typeof id === 'string' && !/^(0|[1-9][0-9]*)$/.test(id),
    ) ||
    !Number.isSafeInteger(revision.size) ||
    revision.size < 0 ||
    !Number.isFinite(revision.mtimeMs) ||
    revision.mtimeMs < 0 ||
    (source.dev !== undefined && source.dev !== revision.dev) ||
    (source.ino !== undefined && source.ino !== revision.ino)
  )
    return false;
  const supported = supportedFileIdentity(source) && supportedFileIdentity(revision);
  return supported
    ? onlyGrew({ ...source, dev: source.dev!, ino: source.ino! }, revision)
    : sameSessionRevision(source, revision);
}

// Busy periods share one process lifetime. Only a different instance token replaces ownership.
export function observeSessionRun(
  previous: SessionRunWitness | undefined,
  observation: HostedSessionObservation,
  source: { file: string; revision: FileRevision } | undefined,
  now: number,
): SessionRunWitness {
  const witness = previous?.token === observation.token ? previous : { token: observation.token };
  if (!observation.busy || observation.exited || witness.exitObserved || !Number.isFinite(now) || now <= 0)
    return witness;
  return { ...witness, startedAt: witness.startedAt ?? now, source: witness.source ?? source };
}

// The first exit keeps its revision even when a later catalog accepts changed bytes.
export function observeSessionExit(
  witness: SessionRunWitness,
  revision: FileRevision | undefined,
  now: number,
): SessionRunWitness {
  if (witness.exitObserved) return witness;
  const owned = witness.source?.revision;
  const valid =
    witness.startedAt !== undefined &&
    witness.startedAt > 0 &&
    Number.isFinite(now) &&
    now >= witness.startedAt &&
    owned !== undefined &&
    revision !== undefined &&
    Number.isSafeInteger(revision.size) &&
    revision.size >= 0 &&
    Number.isFinite(revision.mtimeMs) &&
    revision.mtimeMs >= 0 &&
    revision.mtimeMs <= now &&
    owned.dev === revision.dev &&
    owned.ino === revision.ino;
  return { ...witness, exitObserved: true, exit: valid ? { at: now, revision } : undefined };
}

// Whether the child that owns the session now recorded this reply, with no model pick after the reply's turn began.
// An idle child still owns its session.
export function runningChildRecorded(
  reply: LastReply,
  observation: HostedSessionObservation | undefined,
  witness: SessionRunWitness | undefined,
  modelPickedAt: number | undefined,
): boolean {
  return (
    observation !== undefined &&
    !observation.exited &&
    witness?.token === observation.token &&
    witness.startedAt !== undefined &&
    reply.at >= witness.startedAt &&
    (modelPickedAt === undefined || turnConfirmsPick(reply.turnStartedAt, modelPickedAt))
  );
}

export function sessionExitMatches(
  witness: SessionRunWitness | undefined,
  file: string,
  revision: FileRevision,
  held?: FileRevision,
): boolean {
  const exit = witness?.exit;
  return (
    witness?.source?.file === file &&
    exit !== undefined &&
    sameFileRevision(exit.revision, revision) &&
    (!held || (held.dev === revision.dev && held.ino === revision.ino))
  );
}

// The same file identity, size and modification time.
export function sameFileRevision(a: FileRevision | SessionFile, b: FileRevision): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.dev === b.dev && a.ino === b.ino;
}

// Programmatic status uses held outcomes and native facts without reopening child transcripts.
// A finished turn reads subagents while a background subagent it launched has no close record. The panel also
// requires a fresh child transcript, which this read never opens. It reads background while a background command
// has no end record and is younger than the panel's command cap. Subagents take precedence over background, as in
// the panel. A closed child reopens only on later work in its own transcript, so a finished turn whose remaining
// records are only closed children or commands past the cap reads unknown.
export function sessionReadStatus(
  id: string,
  outcome: TurnOutcome | null | undefined,
  running: boolean,
  waiting: boolean,
  since: number | undefined,
  exited: number | undefined,
  source: { unchanged: boolean; mtimeMs: number },
  backgroundCommands?: readonly import('./transcript').BackgroundCommand[],
): RailStatus | undefined {
  const boundary =
    since ??
    outcome?.startedAt ??
    backgroundCommands?.reduce<number | undefined>(
      (earliest, command) => (earliest === undefined ? command.startedAt : Math.min(earliest, command.startedAt)),
      undefined,
    );
  const ended =
    exited !== undefined &&
    boundary !== undefined &&
    boundary > 0 &&
    exited >= boundary &&
    (outcome?.startedAt === undefined || exited >= outcome.startedAt) &&
    source.unchanged &&
    source.mtimeMs >= 0 &&
    source.mtimeMs <= exited;
  const active = running && !ended;
  const observedOutcome = outcome && ended ? { ...outcome, processEndedAt: exited } : outcome;
  const closed = new Set(
    (observedOutcome?.closedChildren ?? []).map((child) => (typeof child === 'string' ? child : child.id)),
  );
  const openChildren =
    observedOutcome && observedOutcome.processEndedAt === undefined
      ? new Set((observedOutcome.openChildren ?? []).filter((child) => !closed.has(child))).size
      : 0;
  const now = Date.now();
  const statuses = sessionStatusOf(
    !outcome && ended
      ? [{ sessionId: id, kind: 'turn', startedAt: boundary, processEndedAt: exited, status: 'stopped' }]
      : [],
    active ? new Set([id]) : new Set(),
    observedOutcome ? new Map([[id, observedOutcome]]) : new Map(),
    now,
    waiting ? new Set([id]) : new Set(),
    since !== undefined ? new Map([[id, since]]) : new Map(),
    new Map([[id, openChildren]]),
    liveBackgroundCommands(new Map([[id, observedOutcome ?? null]]), new Map(), now),
  );
  const status = statuses.get(id);
  if (!outcome && !ended && !running && !waiting && backgroundCommands?.length) return 'background';
  if (status === 'running' && !active) return undefined;
  if (
    (status === 'done' || status === 'stopped') &&
    observedOutcome?.processEndedAt === undefined &&
    outcome?.taskCompletions?.some((completion) => completion.kind === 'unknown')
  )
    return undefined;
  if (
    status === 'done' &&
    observedOutcome?.processEndedAt === undefined &&
    (outcome?.openChildren?.length ||
      outcome?.closedChildren?.length ||
      outcome?.backgroundCommands?.length ||
      outcome?.taskCompletions?.some((completion) => completion.kind !== 'command'))
  )
    return undefined;
  return status;
}

export function sessionAttention(
  visible: boolean,
  status: RailStatus | 'none' | undefined,
  unread: boolean | null,
): SessionAttention {
  if (!visible) return 'unknown';
  if (status === 'waiting') return 'input';
  if (status !== 'none' && railStatusRuns(status)) return 'running';
  if (unread === true) return 'unread';
  return status !== undefined && unread !== null ? 'idle' : 'unknown';
}

// A page holds at most rows sessions. The default request limit is the same value.
export const SESSION_PAGE_LIMITS = { rows: 128, fieldBytes: 4 * 1024, cursorLength: 512 } as const;

export const SESSION_PAGE_ERRORS = {
  cursor: 'The session cursor is invalid or expired. Restart the listing without --cursor.',
  scope: 'The repository scope changed. Restart the listing without --cursor.',
  catalog: 'The session catalog is unavailable for this repository scope. Open Arc and retry.',
  window: 'The window metadata leaves no room for one session row. Open fewer or shorter workspace folders and retry.',
  limit: 'Limit must be between 1 and 128.',
} as const;

const SESSION_PAGE_NOTES = {
  unavailable: 'The session catalog is unavailable for this repository scope.',
  incomplete:
    'The session listing is incomplete. Discovery was incomplete, or Arc could not confirm that sessions before the cursor stayed unchanged.',
  stale: 'Some pages of this listing were read while session facts were not current.',
  facts: 'Some session facts are stale or unparsed. Unknown values remain unavailable.',
  attention: 'Live attention is unknown when the panel is hidden or its facts are unavailable.',
  ambiguous: 'Some session IDs belong to more than one transcript. Use source or path to tell those rows apart.',
  truncated: 'Some fields exceed the field limit. Each row lists its shortened or omitted fields in truncated.',
} as const;

const TRUNCATED_ORDER: readonly SessionTruncatedField[] = [
  'id',
  'path',
  'name',
  'setup.model',
  'setup.effort',
  'labels',
  'parent.id',
];
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
const CURSOR = /^[A-Za-z0-9_-]+$/;
const TAG_BYTES = 32;

export type SessionPageRow = SessionListingRow & {
  source: string;
  path: string | null;
  ambiguous: boolean;
  truncated: SessionTruncatedField[];
};

export interface SessionPageSource<T extends SessionFile = SessionFile> {
  source: string;
  session: T;
  dev: string | null;
  ino: string | null;
  // The serialized [source, dev, ino] prefix tuple, so a cached source list serializes each tuple once.
  tuple: string;
  ambiguous: boolean;
}

export interface SessionCursorBody {
  version: 1;
  scope: string;
  last: string;
  prefix: string;
  coverage: boolean;
  fresh: boolean;
}

export type SessionCursorCheck = { status: 'valid'; body: SessionCursorBody } | { status: 'refused' | 'scope' };

export interface SessionPage {
  version: 1;
  requester: string | null;
  sessions: SessionPageRow[];
  complete: boolean;
  notes: string[];
  next: string | null;
  coverage: 'complete' | 'incomplete' | 'unavailable';
  freshness: 'current' | 'stale';
}

export interface SessionPageRequest<T extends SessionFile> {
  // Sorted by source key, as sessionPageSources returns them.
  sources: readonly SessionPageSource<T>[];
  cursor: SessionCursorBody | null;
  limit: number;
  replyBytes?: number;
  catalog: 'complete' | 'incomplete' | 'unavailable';
  // True when the panel is visible and the host's fresh expression holds for this page.
  fresh: boolean;
  scope: string;
  secret: Buffer;
  requester: string | null;
  // Runs for each served source and for at most one source that did not fit.
  project: (source: SessionPageSource<T>) => { row: SessionListingRow; current: boolean };
}

const digest = (text: string) => crypto.createHash('sha256').update(text).digest('base64url');

export function sessionSourceKey(provider: SessionFile['agent'], sessionId: string, file: string): string {
  return digest(`${provider}\0${sessionId}\0${file}`);
}

export function sessionScopeDigest(scopeKey: string): string {
  return digest(scopeKey);
}

const identityText = (value: number | string | undefined) => (value === undefined ? null : String(value));

// Catalog membership under one scope: each accepted file with its device and inode. Size, modification time, and catalog order
// stay out, so an append or an activity reorder keeps the same membership. An added, removed, or replaced file changes it.
export function sessionCatalogMembership(
  scope: string,
  sessions: readonly Pick<SessionFile, 'file' | 'dev' | 'ino'>[],
): string {
  const members = sessions.map(({ file, dev, ino }) => JSON.stringify([file, identityText(dev), identityText(ino)]));
  return JSON.stringify([scope, members.sort()]);
}

// The membership a complete discovery reply proves for a published catalog, or undefined when the reply did not answer each file
// at its current device and inode, or when the reply also answered a removed file. Growth keeps the answered identity.
export function sessionDiscoveryMembership(
  scope: string,
  catalog: readonly SessionFile[],
  answered: ReadonlyMap<string, SessionFile>,
): string | undefined {
  return sessionDiscoveryMismatch(catalog, answered) ? undefined : sessionCatalogMembership(scope, catalog);
}

// The listed rows that a discovery request sends as parents: every row except a Claude child transcript and a compressed
// rollout. A walk sends its parents by this rule. A refresh that names files uses it when no walk listed the current roots.
// The worker receives compressed rollouts by name in the compressed rollout list.
export function discoveryParentsOf(rows: readonly SessionFile[]): SessionFile[] {
  return rows.filter((row) => row.childTranscript !== true && !isCompressedRollout(row.file));
}

// A source's revision as a walk lists it or as a scan read it.
interface SourceRevision {
  size: number;
  mtimeMs: number;
  dev?: number | string;
  ino?: number | string;
}

// The revision of each source by normalized file. A source with a scan entry holds the revision that the scan read, so a later
// listing that differs from the scan's cut counts as a change. Any other source holds its listed revision.
export function discoveryMemberRevisions(
  sources: readonly (SourceRevision & { file: string })[],
  entries: ReadonlyArray<readonly [string, SourceRevision]> = [],
): Map<string, string> {
  const scanned = new Map(entries.map(([file, entry]) => [normalizeFsPath(file), entry]));
  const revisions = new Map<string, string>();
  for (const source of sources) {
    const key = normalizeFsPath(source.file);
    const { size, mtimeMs, dev, ino } = scanned.get(key) ?? source;
    revisions.set(key, JSON.stringify([size, mtimeMs, identityText(dev), identityText(ino)]));
  }
  return revisions;
}

// The exact state of a source: its size, both exact times, and its device and inode where the volume reports an inode.
interface SourceStamp {
  size: number | string;
  mtimeNs: string;
  ctimeNs: string;
  dev?: number | string;
  ino?: number | string;
}

export function sourceStampText({ size, mtimeNs, ctimeNs, dev, ino }: SourceStamp): string {
  const identified = ino !== undefined && String(ino) !== '0';
  return JSON.stringify([
    String(size),
    mtimeNs,
    ctimeNs,
    identified ? identityText(dev) : null,
    identified ? String(ino) : null,
  ]);
}

// One walk checks files in groups of this many stats, so other file work keeps its turn in the thread pool.
const SOURCE_STAT_GROUP = 64;

// The exact stamp of each file by normalized path. A file that a stat cannot reach holds null.
export async function discoverySourceStamps(
  files: readonly string[],
  observe?: (file: string, revision: FileRevision | null) => void,
): Promise<Map<string, string | null>> {
  const stamps = new Map<string, string | null>();
  for (let start = 0; start < files.length; start += SOURCE_STAT_GROUP) {
    await Promise.all(
      files.slice(start, start + SOURCE_STAT_GROUP).map(async (file) => {
        let stamp: string | null = null;
        let revision: FileRevision | null = null;
        try {
          const stat = await fs.promises.stat(file, { bigint: true });
          stamp = sourceStampText({
            size: stat.size.toString(),
            mtimeNs: stat.mtimeNs.toString(),
            ctimeNs: stat.ctimeNs.toString(),
            dev: stat.dev.toString(),
            ino: stat.ino.toString(),
          });
          if (observe) revision = revisionOf(stat);
        } catch {
          // A missing or unreadable file holds no stamp.
        }
        observe?.(file, revision);
        stamps.set(normalizeFsPath(file), stamp);
      }),
    );
  }
  return stamps;
}

// The transcripts that a walk compares exactly: each parent, each Claude child transcript, and each unlisted Codex child. A
// direct stat of each one catches a change that the Codex stat cache still holds.
export function walkStampFiles(
  parents: readonly { file: string }[],
  children: readonly { file: string }[] | undefined,
  unlisted: readonly { file: string }[],
): string[] {
  return [...parents, ...(children ?? []), ...unlisted].map(({ file }) => file);
}

interface AcceptedSource {
  claudeCursor?: { evidence?: { accepted: SourceStamp | null } };
  cursor?: { evidence?: { accepted: SourceStamp | null } };
  evidence?: { accepted: SourceStamp | null };
}

// The stamp that discovery holds for each source: the stamp the worker accepted for a scanned source, or the stat at this call
// for a source with no accepted stamp.
export async function discoveryHeldStamps(
  files: readonly string[],
  entries: ReadonlyArray<readonly [string, AcceptedSource]>,
): Promise<Map<string, string | null>> {
  const accepted = new Map<string, string>();
  for (const [file, entry] of entries) {
    const stamp = (entry.claudeCursor?.evidence ?? entry.cursor?.evidence ?? entry.evidence)?.accepted;
    if (stamp) accepted.set(normalizeFsPath(file), sourceStampText(stamp));
  }
  const stats = await discoverySourceStamps(files.filter((file) => !accepted.has(normalizeFsPath(file))));
  return new Map(
    files.map((file) => {
      const key = normalizeFsPath(file);
      return [key, accepted.get(key) ?? stats.get(key) ?? null];
    }),
  );
}

// The launch sidecar beside each Claude child transcript. The dispatched spend tree reads these files through its folder.
export function subagentSidecars(children: readonly { file: string }[]): string[] {
  return children.flatMap(({ file }) =>
    file.endsWith('.jsonl') ? [`${file.slice(0, -'.jsonl'.length)}.meta.json`] : [],
  );
}

// Why a complete reply proves no membership for a catalog: `size` when it answered another number of files than the catalog
// lists, or `identity` when it answered a file at another device or inode.
export function sessionDiscoveryMismatch(
  catalog: readonly SessionFile[],
  answered: ReadonlyMap<string, SessionFile>,
): 'size' | 'identity' | undefined {
  if (answered.size !== new Set(catalog.map((source) => source.file)).size) return 'size';
  const same = catalog.every((source) => {
    const reply = answered.get(source.file);
    return (
      !!reply &&
      identityText(reply.dev) === identityText(source.dev) &&
      identityText(reply.ino) === identityText(source.ino)
    );
  });
  return same ? undefined : 'identity';
}

// The query context digests the membership discovery proved, the catalog membership, and the panel's classification input.
// That input includes unarchived pinned or labelled sessions and the panel classification revision. Equal inputs give an
// equal revision. The memberships name every file, so the panel receives the digest.
export function sessionQueryRevision(discovery: string | undefined, catalog: string | undefined, kept = ''): string {
  return digest(JSON.stringify([discovery, catalog, kept]));
}

// Keys order the sources by ordinal comparison. A repeated provider, ID, and file is one source.
// A source has physical identity only when supportedFileIdentity holds, which requires a positive inode.
export function sessionPageSources<T extends SessionFile>(sessions: readonly T[]): SessionPageSource<T>[] {
  const keyed = new Map<string, SessionPageSource<T>>();
  for (const session of sessions) {
    const source = sessionSourceKey(session.agent, session.sessionId, session.file);
    if (keyed.has(source)) continue;
    const identified = supportedFileIdentity(session);
    const dev = identified ? String(session.dev) : null;
    const ino = identified ? String(session.ino) : null;
    keyed.set(source, {
      source,
      session,
      dev,
      ino,
      tuple: JSON.stringify([source, dev, ino]) + '\n',
      ambiguous: false,
    });
  }
  const sorted = [...keyed.values()].sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
  const ids = new Map<string, number>();
  for (const entry of sorted) ids.set(entry.session.sessionId, (ids.get(entry.session.sessionId) ?? 0) + 1);
  for (const entry of sorted) entry.ambiguous = ids.get(entry.session.sessionId)! > 1;
  return sorted;
}

const cursorTag = (secret: Buffer, body: Buffer) => crypto.createHmac('sha256', secret).update(body).digest();

export function encodeSessionCursor(body: SessionCursorBody, secret: Buffer): string {
  if (![body.scope, body.last, body.prefix].every((value) => DIGEST.test(value)))
    throw new Error('Invalid session cursor body.');
  const { version, scope, last, prefix, coverage, fresh } = body;
  const bytes = Buffer.from(JSON.stringify({ version, scope, last, prefix, coverage, fresh }));
  const cursor = Buffer.concat([cursorTag(secret, bytes), bytes]).toString('base64url');
  if (cursor.length > SESSION_PAGE_LIMITS.cursorLength) throw new Error('Invalid session cursor body.');
  return cursor;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Every failure before the scope comparison has one outcome, so a caller cannot tell which step refused.
export function readSessionCursor(cursor: unknown, secret: Buffer, scope: string): SessionCursorCheck {
  const refused = { status: 'refused' } as const;
  if (typeof cursor !== 'string' || cursor.length > SESSION_PAGE_LIMITS.cursorLength || !CURSOR.test(cursor))
    return refused;
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.length <= TAG_BYTES || bytes.toString('base64url') !== cursor) return refused;
  const body = bytes.subarray(TAG_BYTES);
  if (!crypto.timingSafeEqual(bytes.subarray(0, TAG_BYTES), cursorTag(secret, body))) return refused;
  let value: unknown;
  try {
    value = JSON.parse(body.toString('utf8'));
  } catch {
    return refused;
  }
  if (
    !record(value) ||
    Object.keys(value).sort().join(',') !== 'coverage,fresh,last,prefix,scope,version' ||
    value.version !== 1 ||
    ![value.scope, value.last, value.prefix].every((field) => typeof field === 'string' && DIGEST.test(field)) ||
    typeof value.coverage !== 'boolean' ||
    typeof value.fresh !== 'boolean'
  )
    return refused;
  if (value.scope !== scope) return { status: 'scope' };
  return { status: 'valid', body: value as unknown as SessionCursorBody };
}

const fieldBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

// The cut falls on a code-point boundary and keeps the serialized name within its cap.
function capName(name: string): string {
  let bytes = 2;
  let end = 0;
  for (const point of name) {
    const size = fieldBytes(point) - 2;
    if (bytes + size > SESSION_PAGE_LIMITS.fieldBytes) break;
    bytes += size;
    end += point.length;
  }
  return name.slice(0, end);
}

// Identity comes from the source. Facts come from the projected row.
function cappedRow(entry: SessionPageSource, row: SessionListingRow): SessionPageRow {
  const truncated = new Set<SessionTruncatedField>();
  const cap = <V>(field: SessionTruncatedField, value: V | null): V | null => {
    if (value === null || fieldBytes(value) <= SESSION_PAGE_LIMITS.fieldBytes) return value;
    truncated.add(field);
    return null;
  };
  let name = row.name;
  if (name !== null && fieldBytes(name) > SESSION_PAGE_LIMITS.fieldBytes) {
    name = capName(name);
    truncated.add('name');
  }
  const { session } = entry;
  return {
    source: entry.source,
    id: cap('id', session.sessionId),
    provider: session.agent,
    path: cap('path', session.file),
    ambiguous: entry.ambiguous,
    name,
    setup: {
      model: cap('setup.model', row.setup.model),
      effort: cap('setup.effort', row.setup.effort),
      source: row.setup.source,
    },
    labels: cap('labels', row.labels),
    pinned: row.pinned,
    archived: row.archived,
    runStatus: row.runStatus,
    attention: row.attention,
    lastActivity: row.lastActivity,
    parent: row.parent && { id: cap('parent.id', row.parent.id), relation: row.parent.relation },
    agentRun: row.agentRun,
    facts: row.facts,
    truncated: TRUNCATED_ORDER.filter((field) => truncated.has(field)),
  };
}

// The minimal row keeps the source key, the provider, and the fixed-size facts.
function minimalRow(row: SessionPageRow): SessionPageRow {
  const truncated = new Set(row.truncated);
  const drop = (field: SessionTruncatedField, value: unknown): null => {
    if (value !== null) truncated.add(field);
    return null;
  };
  return {
    ...row,
    id: drop('id', row.id),
    path: drop('path', row.path),
    name: drop('name', row.name),
    setup: {
      model: drop('setup.model', row.setup.model),
      effort: drop('setup.effort', row.setup.effort),
      source: row.setup.source,
    },
    labels: drop('labels', row.labels),
    parent: row.parent && { id: drop('parent.id', row.parent.id), relation: row.parent.relation },
    truncated: TRUNCATED_ORDER.filter((field) => truncated.has(field)),
  };
}

function pageNotes(rows: readonly SessionPageRow[], coverage: SessionPage['coverage'], fresh: boolean): string[] {
  const notes: string[] = [];
  if (coverage !== 'complete') notes.push(SESSION_PAGE_NOTES[coverage]);
  if (!fresh) notes.push(SESSION_PAGE_NOTES.stale);
  if (rows.some((row) => row.facts !== 'current')) notes.push(SESSION_PAGE_NOTES.facts);
  if (rows.some((row) => row.attention === 'unknown')) notes.push(SESSION_PAGE_NOTES.attention);
  if (rows.some((row) => row.ambiguous)) notes.push(SESSION_PAGE_NOTES.ambiguous);
  if (rows.some((row) => row.truncated.length)) notes.push(SESSION_PAGE_NOTES.truncated);
  return notes;
}

interface PageState {
  hash: crypto.Hash;
  identified: boolean;
  fresh: boolean;
}

// The prefix digest covers [source, dev, ino] for each source through the cursor's last key.
// Size and modification time stay out of the tuple, so appends keep the digest.
function extendPrefix(state: PageState, entry: SessionPageSource): PageState {
  state.hash.update(entry.tuple);
  state.identified &&= entry.dev !== null && entry.ino !== null;
  return state;
}

// A page serves the sources after the cursor in key order. The builder measures each candidate reply with its own next cursor and notes.
export function sessionListingPage<T extends SessionFile>(request: SessionPageRequest<T>): SessionPage {
  const { sources, cursor, limit, catalog, scope, secret, requester } = request;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > SESSION_PAGE_LIMITS.rows)
    throw new Error(SESSION_PAGE_ERRORS.limit);
  if (cursor && catalog === 'unavailable') throw new Error(SESSION_PAGE_ERRORS.catalog);
  const budget = Math.min(SESSION_READ_LIMITS.outputBytes, request.replyBytes ?? Infinity);
  let start = 0;
  if (cursor) {
    let high = sources.length;
    while (start < high) {
      const middle = (start + high) >>> 1;
      if (sources[middle].source > cursor.last) high = middle;
      else start = middle + 1;
    }
  }
  let state: PageState = { hash: crypto.createHash('sha256'), identified: true, fresh: request.fresh };
  for (let index = 0; index < start; index++) extendPrefix(state, sources[index]);
  const covered =
    catalog === 'complete' &&
    (!cursor || (cursor.coverage && state.identified && state.hash.copy().digest('base64url') === cursor.prefix));
  if (cursor) state.fresh &&= cursor.fresh;
  const page: SessionPageRow[] = [];
  const assemble = (end: number, at: PageState): SessionPage => {
    const more = end < sources.length;
    const kept = covered && (!more || at.identified);
    const next = more
      ? encodeSessionCursor(
          {
            version: 1,
            scope,
            last: sources[end - 1].source,
            prefix: at.hash.copy().digest('base64url'),
            coverage: kept,
            fresh: at.fresh,
          },
          secret,
        )
      : null;
    const coverage = catalog === 'unavailable' ? 'unavailable' : kept ? 'complete' : 'incomplete';
    return {
      version: 1,
      requester,
      sessions: page,
      complete: next === null && coverage === 'complete' && at.fresh,
      notes: pageNotes(page, coverage, at.fresh),
      next,
      coverage,
      freshness: at.fresh ? 'current' : 'stale',
    };
  };
  let rowBytes = 0;
  const measure = (row: SessionPageRow, end: number, at: PageState) => {
    page.push(row);
    const bytes = fieldBytes(row);
    const reply = assemble(end, at);
    if (fieldBytes({ ...reply, sessions: [] }) + rowBytes + bytes + page.length - 1 <= budget) return { reply, bytes };
    page.pop();
    return null;
  };
  let result: SessionPage | null = null;
  for (let index = start; index < sources.length && page.length < limit; index++) {
    const entry = sources[index];
    const projected = request.project(entry);
    const candidate = extendPrefix(
      { hash: state.hash.copy(), identified: state.identified, fresh: state.fresh && projected.current },
      entry,
    );
    const row = cappedRow(entry, projected.row);
    let accepted = measure(row, index + 1, candidate);
    if (!accepted && page.length) break;
    accepted ??= measure(minimalRow(row), index + 1, candidate);
    if (!accepted) throw new Error(SESSION_PAGE_ERRORS.window);
    result = accepted.reply;
    rowBytes += accepted.bytes;
    state = candidate;
  }
  if (result) return result;
  const empty = assemble(start, state);
  if (fieldBytes(empty) > budget) throw new Error(SESSION_PAGE_ERRORS.window);
  return empty;
}

export type SessionTurn = Pick<
  Turn,
  | 'promptId'
  | 'startedAt'
  | 'endedAt'
  | 'prompt'
  | 'summary'
  | 'model'
  | 'effort'
  | 'finished'
  | 'interrupted'
  | 'error'
>;

export interface SessionQuestions {
  state: 'current' | 'partial' | 'unavailable';
  items: { id: string; question: string; options: { label: string; description: string }[] }[];
}

export function sessionQuestions<T extends object>(
  reply: T,
  asks: readonly Ask[] | null,
): T & { questions: SessionQuestions } {
  const questions: SessionQuestions = { state: asks === null ? 'unavailable' : 'current', items: [] };
  const result = { ...reply, questions };
  for (const ask of asks ?? []) {
    if (ask.kind !== 'question') continue;
    for (const question of ask.questions) {
      if (question.secret) continue;
      questions.items.push({ id: question.id, question: question.question, options: question.options });
      if (Buffer.byteLength(JSON.stringify(result)) > SESSION_READ_LIMITS.outputBytes - 512) {
        questions.items.pop();
        questions.state = 'partial';
        return result;
      }
    }
  }
  return result;
}

export function exactFileRevision(stat: fs.BigIntStats, snapshot = revisionOf(stat)): string {
  return JSON.stringify([snapshot.dev, snapshot.ino, snapshot.size, snapshot.mtimeMs, stat.ctimeNs.toString()]);
}

function revision(file: string): string | null {
  try {
    return exactFileRevision(fs.statSync(file, { bigint: true }));
  } catch {
    return null;
  }
}

// The exact physical revision a guarded follow-up binds: device, inode, size, write time, and change time.
// Unlike `sessionSourceAdmitted`, it gives append growth no allowance. Null means the source is unreadable.
export function guardedSourceRevision(file: string): string | null {
  return revision(file);
}

// Canonical physical path and file identity remain stable across appends, but change on replacement.
export function guardedSourceIdentity(
  source: Pick<SessionFile, 'file' | 'agent' | 'sessionId'>,
  accepted?: SessionFile,
): string | null {
  try {
    const entry = fs.statSync(source.file, { bigint: true });
    const stat = revisionOf(entry);
    if (
      !entry.isFile() ||
      !supportedFileIdentity(stat) ||
      (accepted && (!supportedFileIdentity(accepted) || !sessionSourceAdmitted(accepted, stat)))
    )
      return null;
    return digest(
      JSON.stringify([source.agent, source.sessionId, fs.realpathSync.native(source.file), stat.dev, stat.ino]),
    );
  } catch {
    return null;
  }
}

export function claudeSessionReadOpening(line: string, source: Pick<SessionFile, 'sessionId' | 'childTranscript'>) {
  try {
    const record = JSON.parse(line);
    if (typeof record.cwd !== 'string' || !record.cwd) return null;
    return {
      cwd: record.cwd as string,
      sessionId: source.childTranscript
        ? (record.agentId ??
          ('parentSessionId' in source && record.sessionId === source.parentSessionId ? source.sessionId : null))
        : record.sessionId,
    };
  } catch {
    return null;
  }
}

export function sessionReadOpeningError(
  source: Pick<SessionFile, 'sessionId' | 'cwd'>,
  opening: { sessionId?: unknown; cwd?: string | null },
  inScope: (cwd: string) => boolean,
): string | null {
  if (typeof opening.sessionId !== 'string' || !opening.sessionId)
    return 'The session opening identity is unavailable. Retry the command.';
  if (opening.sessionId !== source.sessionId)
    return 'The session opening identifies a different session. Retry after session discovery.';
  if (!opening.cwd) return 'The session working directory is unavailable. Retry the command.';
  if (!inScope(opening.cwd)) return 'The session source no longer matches this repository scope. Retry the command.';
  if (source.cwd && normalizeFsPath(source.cwd) !== normalizeFsPath(opening.cwd))
    return 'The session working directory changed. Retry after session discovery.';
  return null;
}

// Qualify one accepted candidate without changing catalog membership or its retained revision.
// `openingEnd` is the byte offset after a Claude record that names the directory, and 0 for Codex. A caller that reads
// the whole source next passes `totalBytes`, and a Claude opening past the first read then gets what the source leaves.
function qualifySessionReadSource(
  source: SessionFile,
  inScope: (cwd: string) => boolean,
  totalBytes?: number,
): (SessionFile & { openingEnd: number }) | string {
  const deadline = performance.now() + SESSION_READ_LIMITS.qualificationMs;
  let openingEnd = 0;
  const opening =
    source.agent === 'codex'
      ? readSessionCodexOpening(source.file)
      : readQualifiedOpening(source.file, (fd) =>
          readFromCwdRecords(
            source.file,
            fd,
            (line, end) => {
              openingEnd = end;
              return claudeSessionReadOpening(line, source);
            },
            totalBytes === undefined ? undefined : totalBytes - fs.fstatSync(fd).size,
          ),
        );
  if (!opening) return 'The session opening is unavailable or changed while Arc checked it. Retry the command.';
  if (performance.now() > deadline) return 'The session opening exceeded the read time limit. Retry the command.';
  if (
    (source.dev !== undefined && source.dev !== opening.revision.dev) ||
    (source.ino !== undefined && source.ino !== opening.revision.ino)
  )
    return 'The session source was replaced. Retry after session discovery.';
  if (!sessionSourceAdmitted(source, opening.revision))
    return 'Arc cannot confirm that the session file matches the last discovery. Retry after session discovery.';
  if (opening.value === OPENING_PAST_BOUND)
    return `The session opening exceeds the ${CODEX_OPENING_BYTES / 1024} KiB read limit. This command cannot read this session.`;
  return (
    sessionReadOpeningError(source, opening.value, inScope) ?? {
      ...source,
      ...opening.revision,
      cwd: opening.value.cwd!,
      openingEnd,
    }
  );
}

export const AGENT_SOURCE_LIMITS = {
  bytes: 8 * 1024 * 1024,
  chunkBytes: 256 * 1024,
  sources: 32,
  identities: READ_LIMIT,
} as const;

// Restored acknowledgments resolve through an independent exact read, never a selected-session cache.
// Large sources and discarded identities retain uncertain coverage and admit no agent keys.
export class AgentReadSources {
  private readonly held = new Map<string, AgentReadSource>();

  resolve(
    source: SessionFile,
    scope: () => string | null,
    inScope: (cwd: string) => boolean,
    expectedRevision?: string,
  ): AgentReadSource | null {
    const beforeScope = scope();
    const before = guardedSourceRevision(source.file);
    const identity = guardedSourceIdentity(source);
    if (beforeScope === null || before === null || identity === null) return null;
    const key = sessionSourceKey(source.agent, source.sessionId, source.file);
    const cached = this.held.get(key);
    if (cached && (cached.sourceRevision !== before || cached.source !== identity || cached.scope !== beforeScope))
      this.held.delete(key);
    if (expectedRevision !== undefined && expectedRevision !== before) return null;
    const qualified = qualifySessionReadSource(source, inScope, AGENT_SOURCE_LIMITS.bytes);
    if (typeof qualified === 'string' || guardedSourceRevision(source.file) !== before) return null;
    source = qualified;
    const size = source.size;
    const current = () =>
      scope() === beforeScope &&
      guardedSourceRevision(source.file) === before &&
      guardedSourceIdentity(source) === identity;
    if (this.held.has(key)) {
      if (!current()) return null;
      this.held.delete(key);
      this.held.set(key, cached!);
      return cached!;
    }
    const facts: AgentReadSource = {
      provider: source.agent,
      sessionId: source.sessionId,
      source: identity,
      scope: beforeScope,
      sourceRevision: before,
      identitiesComplete: false,
      historyComplete: false,
      turns: [],
    };
    if (size <= AGENT_SOURCE_LIMITS.bytes - CODEX_OPENING_BYTES) {
      let fd = -1;
      try {
        fd = fs.openSync(source.file, 'r');
        const body = Buffer.allocUnsafe(size);
        let offset = 0;
        while (offset < size) {
          const length = Math.min(AGENT_SOURCE_LIMITS.chunkBytes, size - offset);
          const count = meterRead(source.file, fs.readSync(fd, body, offset, length, offset), offset);
          if (!count) return null;
          offset += count;
        }
        const lines = body.toString('utf8').split('\n');
        const reducer =
          source.agent === 'codex'
            ? createCodexSessionReducer(
                source.sessionId,
                { maxTurns: AGENT_SOURCE_LIMITS.identities, turnsOnly: true },
                openingRecordOf(lines[0]),
              )
            : createClaudeSessionReducer(source.sessionId, {
                maxTurns: AGENT_SOURCE_LIMITS.identities,
                turnsOnly: true,
                childTranscript: source.childTranscript === true,
              });
        const repeated = source.agent === 'claude' ? createClaudeRepeatedFilter() : () => false;
        for (const line of lines) if (!repeated(line)) reducer.pushLine(line);
        const read = reducer.finish(offset);
        facts.identitiesComplete = !read.turnLimitReached;
        facts.historyComplete = !read.turnLimitReached;
        facts.turns = read.turns.map(({ promptId, startedAt, finished, endedAt }) => ({
          promptId,
          startedAt,
          finished: finished && Number.isFinite(endedAt) && endedAt > 0,
        }));
        if (
          facts.turns.some(
            (turn) =>
              typeof turn.promptId !== 'string' || turn.promptId.length > 4096 || !Number.isFinite(turn.startedAt),
          )
        ) {
          facts.identitiesComplete = false;
          facts.historyComplete = false;
          facts.turns = [];
        }
      } catch {
        return null;
      } finally {
        if (fd >= 0) fs.closeSync(fd);
      }
    }
    if (!current()) return null;
    facts.turns = Object.freeze(facts.turns.map((turn) => Object.freeze(turn)));
    Object.freeze(facts);
    this.held.set(key, facts);
    while (
      this.held.size > AGENT_SOURCE_LIMITS.sources ||
      [...this.held.values()].reduce((count, one) => count + one.turns.length, 0) > AGENT_SOURCE_LIMITS.identities
    )
      this.held.delete(this.held.keys().next().value!);
    return facts;
  }

  clear(): void {
    this.held.clear();
  }
}

// The source comes from the window's catalog. A requester never supplies a file path.
// `observe` receives the checked revision of a current read. Its observation joins the reply only when it returns one
// and the reply still holds the latest turn the observation names.
export function boundedSessionRead(
  source: SessionFile,
  turns: number,
  scope: () => string | null,
  requester: string | null,
  inScope: (cwd: string) => boolean,
  observe?: (facts: { scope: string; sourceRevision: string; latestTurn: string | null }) => string | null,
  observeRead?: (facts: ReadObservationFacts) => string | null,
) {
  if (!Number.isSafeInteger(turns) || turns < 1 || turns > SESSION_READ_LIMITS.turns)
    throw new Error('Turns must be between 1 and 20.');
  const beforeScope = scope();
  const before = revision(source.file);
  const result = {
    version: 1,
    requester,
    id: source.sessionId,
    provider: source.agent,
    state: 'unparsed' as 'current' | 'stale' | 'unparsed',
    turns: [] as SessionTurn[],
    subagentContext: null as SessionSubagentContext | null,
    partial: false,
    readByteLimit: SESSION_READ_LIMITS.bytes,
    notes: [] as string[],
  };
  if (beforeScope === null || before === null) {
    result.state = 'stale';
    result.notes.push('The session source or repository scope is unavailable.');
    return result;
  }
  const qualified = qualifySessionReadSource(source, inScope);
  if (typeof qualified === 'string') {
    result.state = 'stale';
    result.notes.push(qualified);
    return result;
  }
  source = qualified;
  const tailBytes = SESSION_READ_LIMITS.bytes - CWD_FIRST_READ;
  // A first prompt with a screenshot can be larger than the tail. When the tail holds everything after that record, the
  // read takes the whole file, so the turn keeps its prompt.
  const wholeFile =
    qualified.size <= tailBytes ||
    (qualified.openingEnd > CWD_FIRST_READ &&
      qualified.size - qualified.openingEnd <= tailBytes &&
      qualified.size <= SESSION_READ_LIMITS.wholeBytes);
  if (beforeScope !== scope() || before !== revision(source.file)) {
    result.state = 'stale';
    result.notes.push('The session or repository scope changed while Arc checked it. Retry the command.');
    return result;
  }
  const read =
    source.agent === 'codex'
      ? readCodexSession(source.file, source.sessionId, {
          tailBytes: SESSION_READ_LIMITS.bytes - 2 * CODEX_OPENING_BYTES,
          maxTurns: turns,
          turnsOnly: true,
        })
      : readSession(source.file, source.sessionId, {
          tailBytes: wholeFile ? source.size : tailBytes,
          maxTurns: turns,
          childTranscript: source.childTranscript === true,
          turnsOnly: true,
          boundedRepeated: true,
          wholeFile,
        });
  if (beforeScope !== scope() || before !== revision(source.file)) {
    result.state = 'stale';
    result.notes.push('The session or repository scope changed during the read. Retry the command.');
    return result;
  }
  result.state = read.turns.length ? 'current' : 'unparsed';
  result.partial = read.readBytes < source.size || read.turnLimitReached;
  const latest = read.turns.at(-1);
  result.subagentContext = sessionSubagentContext(read, read.readBytes < source.size);
  const observation =
    observe && result.state === 'current' && latest
      ? observe({ scope: beforeScope, sourceRevision: before, latestTurn: latest.promptId ?? null })
      : null;
  // The response limit below reserves room for the observation.
  const reserved =
    (observation ? Buffer.byteLength(JSON.stringify({ observation })) : 0) + (observeRead ? READ_OBSERVATION_BYTES : 0);
  for (const turn of [...read.turns].reverse()) {
    const { promptId, startedAt, endedAt, prompt, summary, model, effort, finished, interrupted, error } = turn;
    result.turns.push({ promptId, startedAt, endedAt, prompt, summary, model, effort, finished, interrupted, error });
    if (Buffer.byteLength(JSON.stringify(result)) + reserved > SESSION_READ_LIMITS.outputBytes - 512) {
      result.turns.pop();
      result.partial = true;
      result.notes.push('The response limit excluded this turn and older turns.');
      break;
    }
  }
  // An observation authorizes a continuation only from facts the reply delivers, so it needs the latest turn.
  if (observation && result.turns.length && result.turns[0].promptId === latest!.promptId)
    Object.assign(result, { observation });
  if (observeRead && result.state === 'current') {
    const identity = guardedSourceIdentity(source);
    const records = (identity === null ? [] : result.turns)
      .filter((turn) => turn.finished && Number.isFinite(turn.endedAt) && turn.promptId)
      .map((turn) => ({
        provider: source.agent,
        sessionId: source.sessionId,
        source: identity!,
        scope: beforeScope,
        sourceRevision: before,
        promptId: turn.promptId,
        startedAt: turn.startedAt,
      }));
    const readObservation = records.length
      ? observeRead({ records, projection: digest(JSON.stringify(result.turns)) })
      : null;
    if (readObservation && Buffer.byteLength(JSON.stringify({ readObservation })) <= READ_OBSERVATION_BYTES)
      Object.assign(result, { readObservation });
    else result.notes.push('Acknowledgment is unavailable for this bounded reply.');
  }
  if (result.partial) result.notes.push('The bounded read does not establish complete session history.');

  if (result.state === 'unparsed')
    result.notes.push('No turns were parsed in the bounded window. This does not establish an empty session.');
  return result;
}

export interface SessionSubagentContext {
  tokens: number;
  share: number | null;
  partial: boolean;
}

// The estimated text that subagents returned into the current context. A read that saw no
// subagent result reports zero, partial when the read started after the start of the record.
function sessionSubagentContext(
  read: Pick<SessionRead, 'turns' | 'compactions'>,
  tailRead: boolean,
): SessionSubagentContext | null {
  const measured = contextTurnOf(read.turns) ?? read.turns.at(-1);
  if (!measured) {
    return null;
  }
  const compaction = read.compactions.reduce<SessionRead['compactions'][number] | null>(
    (latest, one) => (!latest || one.at > latest.at ? one : latest),
    null,
  );
  const current = currentContextOf({ ...measured, error: measured.error !== null }, compaction);
  // After a compaction, the results in context are the ones the compaction kept.
  const afterCompaction = compaction !== null && compactionReplaces(measured, compaction);
  const figure = afterCompaction ? compaction.subagentContext : measured.subagentContext;
  const tokens = figure?.tokens ?? 0;
  return {
    tokens,
    share: current ? tokens / current.tokens : null,
    partial: figure ? figure.partial : !afterCompaction && tailRead,
  };
}

export const RECORDED_REPLY_LIMITS = { sessions: 32, turns: 4, tailBytes: 1024 * 1024, sources: 1 } as const;

export interface RecordedReply {
  provider?: 'claude' | 'codex';
  nativeTurnId?: string;
  ownerTurnId?: number;
  // The assistant message id of the final response.
  sourceId: string;
  text: string;
  // Called once, when a recorded turn holds this final response.
  saved: () => void;
  // False once nothing waits for this response. The entry is then dropped.
  wanted: () => boolean;
}

// Final responses of provider-originated turns. Such a turn has no response card, so its
// response counts as held once a recorded turn of the session carries the same assistant message.
export class RecordedReplies {
  private waiting = new Map<string, RecordedReply[]>();
  private sourceCursor = 0;
  private cycleSources = 0;
  private cycleRevision: string | null = null;
  private completedRevision: string | null = null;
  private wantedGeneration = 0;
  private cycleGeneration = 0;
  private cycleHadFailure = false;
  private sourceFinished = false;
  private scans = new Map<
    string,
    {
      session: string;
      source: SessionFile;
      generation: number;
      revision: string | null;
      scan: Generator<void, IncrementalSessionResult<unknown>>;
      control: ForwardRecoveryControl;
      matches: Map<string, Pick<Turn, 'finalResponse' | 'promptId'>>;
    }
  >();

  // Holds a response until a recorded turn carries it. Returns false for an empty id or text,
  // or for a response nothing waits for.
  note(session: string, reply: RecordedReply): boolean {
    if (!reply.sourceId || !reply.text.trim() || !reply.wanted()) return false;
    const held = (this.waiting.get(session) ?? []).filter(
      (one) =>
        (one.provider !== reply.provider ||
          (reply.ownerTurnId !== undefined
            ? one.ownerTurnId !== reply.ownerTurnId
            : one.sourceId !== reply.sourceId || one.nativeTurnId !== reply.nativeTurnId)) &&
        one.wanted(),
    );
    this.waiting.delete(session);
    this.waiting.set(session, [...held, reply]);
    this.wantedGeneration++;
    this.completedRevision = null;
    this.cycleRevision = null;
    this.cycleSources = 0;
    this.cycleHadFailure = false;
    return true;
  }

  // The sessions with a response still wanted. Entries nothing waits for are dropped first.
  sessions(): string[] {
    for (const [session, held] of [...this.waiting]) {
      const wanted = held.filter((one) => one.wanted());
      if (wanted.length) this.waiting.set(session, wanted);
      else this.waiting.delete(session);
    }
    for (const [key, scan] of this.scans) if (!this.waiting.has(scan.session)) this.scans.delete(key);
    return [...this.waiting.keys()];
  }

  // Rotates the bounded polling budget without deleting wanted responses.
  pollingSessions(): string[] {
    const sessions = this.sessions().slice(0, RECORDED_REPLY_LIMITS.sessions);
    for (const session of sessions) {
      const held = this.waiting.get(session)!;
      this.waiting.delete(session);
      this.waiting.set(session, held);
    }
    return sessions;
  }

  // Reconcile the current catalog before one finite source job advances.
  poll(sources: readonly SessionFile[]): void {
    const sessions = new Set(this.pollingSessions());
    const active = this.scans.entries().next().value;
    const hash = crypto.createHash('sha256');
    let count = 0;
    let selected: { key: string; source: SessionFile } | null = null;
    let currentActive: SessionFile | null = null;
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index];
      if (!this.waiting.get(source.sessionId)?.some((reply) => !reply.provider || reply.provider === source.agent))
        continue;
      if (
        sources.findIndex(
          (one) =>
            one.agent === source.agent &&
            one.sessionId === source.sessionId &&
            normalizeFsPath(one.file) === normalizeFsPath(source.file),
        ) !== index
      )
        continue;
      const key = guardedSourceIdentity(source);
      if (!key) continue;
      try {
        const revision = revisionOf(fs.statSync(source.file, { bigint: true }));
        if (source.size !== undefined && !sessionSourceAdmitted(source, revision)) continue;
        hash.update(JSON.stringify([key, revision.size, revision.mtimeMs]));
      } catch {
        continue;
      }
      if (active?.[0] === key) currentActive = source;
      if (count === this.sourceCursor) selected = { key, source };
      count++;
    }
    const revision = hash.digest('hex');
    if (active && !currentActive) {
      active[1].scan.return?.(undefined as never);
      this.scans.delete(active[0]);
    }
    if (this.cycleRevision !== revision || this.cycleGeneration !== this.wantedGeneration) {
      this.cycleRevision = revision;
      this.cycleGeneration = this.wantedGeneration;
      this.cycleSources = 0;
      this.cycleHadFailure = false;
    }
    if (!count) return;
    if (!selected) {
      this.sourceCursor = 0;
      this.completedRevision = null;
      return;
    }
    if (this.scans.size) {
      selected = { key: active![0], source: currentActive! };
    } else if (this.completedRevision === revision || !sessions.has(selected.source.sessionId)) return;
    const coverage = this.scans.get(selected.key);
    const generation = coverage?.generation ?? this.wantedGeneration;
    const coveredRevision = coverage?.revision ?? revision;
    this.sourceFinished = false;
    try {
      this.read(selected.source, selected.key);
    } catch {
      this.scans.delete(selected.key);
    }
    if (!this.scans.has(selected.key)) {
      this.sourceCursor = (this.sourceCursor + 1) % count;
      if (generation !== this.wantedGeneration || coveredRevision !== revision) return;
      if (!this.sourceFinished) this.cycleHadFailure = true;
      if (++this.cycleSources >= count) {
        if (!this.cycleHadFailure) this.completedRevision = revision;
        this.cycleSources = 0;
        this.cycleHadFailure = false;
      }
    }
  }

  clear(): void {
    for (const held of this.scans.values()) held.scan.return?.(undefined as never);
    this.scans.clear();
    this.waiting.clear();
  }

  // One resumable source read reaches both recent and older wanted replies.
  read(source: SessionFile, sourceKey?: string): void {
    const session = source.sessionId;
    if (!this.waiting.get(session)?.some((reply) => !reply.provider || reply.provider === source.agent)) return;
    const key = sourceKey ?? guardedSourceIdentity(source);
    if (!key) return;
    let held = this.scans.get(key);
    if (!held) {
      if (this.scans.size >= RECORDED_REPLY_LIMITS.sources) return;
      const matches = new Map<string, Pick<Turn, 'finalResponse' | 'promptId'>>();
      const control: ForwardRecoveryControl = {
        targetRevision: revisionOf(fs.statSync(source.file, { bigint: true })),
        through: 0,
        readBytes: 0,
        retainedCharge: 0,
        retainedLimit: 8 * RECORDED_REPLY_LIMITS.tailBytes,
        recordLimit: RECORDED_REPLY_LIMITS.tailBytes,
        reduceAbove: RECORDED_REPLY_LIMITS.tailBytes,
        accepts: () => true,
        fragments: [],
        fragmentBytes: 0,
      };
      const options = {
        maxTurns: RECORDED_REPLY_LIMITS.turns,
        turnsOnly: true,
        dispatchResponse: true,
        childTranscript: source.childTranscript === true,
        repeatedRecord: () => false,
      };
      const repeated =
        source.agent === 'claude'
          ? new ClaudeRepeatedPrefix((start, length) => {
              if (guardedSourceIdentity(source) !== key) return null;
              const bytes = readStableRange(
                source.file,
                start,
                length,
                revisionOf(fs.statSync(source.file, { bigint: true })),
              );
              control.actualReadBytes = (control.actualReadBytes ?? 0) + (bytes?.length ?? 0);
              return bytes;
            })
          : null;
      const scan = beginForwardSessionRecovery<unknown>(
        source.file,
        source.agent,
        session,
        () => {
          const reducer =
            source.agent === 'codex'
              ? createCodexSessionReducer(session, options)
              : createClaudeSessionReducer(session, options);
          return {
            ...reducer,
            acceptsLine: repeated
              ? function* (line) {
                  return !(yield* repeated.repeated(line.text, line.start ?? 0));
                }
              : undefined,
            pushLine: (line) => {
              reducer.pushLine(line);
              const text = typeof line === 'string' ? line : line.text;
              const wanted = this.waiting.get(session) ?? [];
              if (
                !wanted.some(
                  (one) => (!one.provider || one.provider === source.agent) && text.includes(one.sourceId),
                ) &&
                !text.includes('task_complete') &&
                !/"type"\s*:\s*"user"/.test(text)
              )
                return;
              for (const turn of reducer.read().turns) {
                if (
                  wanted.some(
                    (one) =>
                      turn.finalResponse?.sourceId === one.sourceId &&
                      (!one.nativeTurnId || one.nativeTurnId === turn.promptId),
                  )
                )
                  matches.set(JSON.stringify([turn.promptId, turn.finalResponse!.sourceId]), {
                    promptId: turn.promptId,
                    finalResponse: {
                      sourceId: turn.finalResponse!.sourceId,
                      text: turn.finalResponse!.text.trim() ? '.' : '',
                    },
                  });
              }
            },
          };
        },
        { chunkBytes: 64 * 1024, recovery: control },
      );
      held = {
        session,
        source,
        generation: this.wantedGeneration,
        revision: this.cycleRevision,
        scan,
        control,
        matches,
      };
      this.scans.set(key, held);
    }
    const before = held.control.actualReadBytes ?? 0;
    try {
      for (
        let steps = 0;
        steps < 512 && (held.control.actualReadBytes ?? 0) - before < RECORDED_REPLY_LIMITS.tailBytes;
        steps++
      ) {
        const next = held.scan.next();
        if (guardedSourceIdentity(source) !== key) {
          held.scan.return?.(undefined as never);
          this.scans.delete(key);
          return;
        }
        this.settle(session, [...held.matches.values()], source.agent);
        held.matches.clear();
        if (!this.waiting.has(session)) {
          this.sourceFinished = true;
          this.scans.delete(key);
          return;
        }
        if (!next.done) continue;
        this.sourceFinished =
          next.value.kind !== 'missing' && next.value.kind !== 'stale' && next.value.kind !== 'cancelled';
        this.scans.delete(key);
        if (next.value.read) this.settle(session, next.value.read.turns, source.agent);
        break;
      }
    } catch (error) {
      this.sourceFinished = error instanceof ForwardRecoveryLimit;
      this.scans.delete(key);
    }
  }

  // Settles each waiting response that one of the session's recorded turns holds as its final
  // response, with nonempty text. Any turn counts, so a newer turn recorded first does not hide it.
  settle(
    session: string,
    turns: readonly (Pick<Turn, 'finalResponse'> & Partial<Pick<Turn, 'promptId'>>)[],
    provider?: 'claude' | 'codex',
  ): void {
    const held = this.waiting.get(session);
    if (!held) return;
    const recorded = turns.filter((turn) => turn.finalResponse?.sourceId && turn.finalResponse.text.trim());
    const left: RecordedReply[] = [];
    const settled: RecordedReply[] = [];
    for (const one of held) {
      if (!one.wanted()) continue;
      (recorded.some(
        (turn) =>
          turn.finalResponse!.sourceId === one.sourceId &&
          (!one.provider || !provider || one.provider === provider) &&
          (!one.nativeTurnId || turn.promptId === one.nativeTurnId),
      )
        ? settled
        : left
      ).push(one);
    }
    if (left.length) this.waiting.set(session, left);
    else this.waiting.delete(session);
    for (const one of settled) one.saved();
  }
}

// The newest recorded turns with their final responses. The read is bounded and
// does not depend on a panel showing the session.
export function recordedReplyTurns(source: SessionFile): Turn[] {
  return (source.agent === 'codex' ? readCodexSession : readSession)(source.file, source.sessionId, {
    maxTurns: RECORDED_REPLY_LIMITS.turns,
    tailBytes: RECORDED_REPLY_LIMITS.tailBytes,
    turnsOnly: true,
    dispatchResponse: true,
    boundedRepeated: true,
    childTranscript: source.childTranscript === true,
  }).turns;
}
