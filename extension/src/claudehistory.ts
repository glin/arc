import * as fs from 'node:fs';
import { revisionOf } from './transcript';
import {
  COMPACT_META_WINDOW_MS,
  ClaudeSessionParserState,
  ReadOptions,
  claudeLineOpensTurn,
  claudeSessionReadAccepts,
  claudeRetainedLine,
  RecordedTitleSource,
  createClaudeSessionReducer,
  normalizeFullSessionTitle,
  readSessionRecordedTitlePair,
  taskNotificationText,
  claudeTaskNotification,
  claudeProcessEndedAt,
  applyClaudeSessionTaskEvidence,
  discoverClaudeNewestTurn,
  withClaudeFirstRequest,
  claudeModelEvidence,
  readPreviousLines,
  withClaudeRepeated,
  sessionTurnStartsIn,
  type BackwardLineCursor,
  type FileRevision,
} from './transcript';
import { BACKGROUND_SCAN_BYTES, BACKGROUND_SCAN_MILLISECONDS } from './parserstate';
import { sameModelIdentity } from './domain/model-identity';
import { insideClaudeRepeated } from './clauderepeated';
import {
  CLAUDE_TARGET_NEAR_BYTES,
  ForwardParserCheckpoint,
  IncrementalSessionResult,
  SemanticHistoryOptions,
  SemanticHistoryResult,
  SemanticSourceAdapter,
  SourceHistoryCursor,
  readForwardSession,
  readForwardSessionAsync,
  ForwardReadOptions,
  readSemanticHistoryPage,
  readSemanticHistoryPageAsync,
  readSemanticHistoryTargetAsync,
  recordTimestamp,
  revisionFor,
  type HistoryTarget,
  type HistoryTargetSource,
  type SemanticHistoryTargetOptions,
  type SemanticHistoryTargetResult,
} from './history';

export type ClaudeForwardCheckpoint = ForwardParserCheckpoint<ClaudeSessionParserState> & {
  attachmentRecovery?: ClaudeAttachmentRecovery;
};
export interface ClaudeAttachmentRecovery {
  boundary: number;
  cursor: BackwardLineCursor;
  status: 'pending' | 'complete';
  identity: string | null;
  // The model id of the attachment, whatever model answered after it. Only an attachment names a profile.
  profile: string | null;
  model: string | null;
  incompatible: boolean;
}
export interface AttachmentRecoveryBudget {
  maxBytes?: number;
  maxMilliseconds?: number;
  clock?: () => number;
  signal?: AbortSignal;
}

function inspectAttachmentEvidence(state: ClaudeAttachmentRecovery, text: string, childTranscript: boolean): void {
  if (
    !text.includes('"modelId"') &&
    !text.includes('"assistant"') &&
    !(text.includes('"attachment"') && text.includes('"model"'))
  )
    return;
  try {
    const evidence = claudeModelEvidence(JSON.parse(text), childTranscript);
    if (!evidence) return;
    if (evidence.kind === 'assistant') {
      if (state.model && !sameModelIdentity(state.model, evidence.identity)) state.incompatible = true;
      state.model ??= evidence.identity;
    } else {
      state.profile = evidence.identity;
      state.identity =
        !state.incompatible && (!state.model || sameModelIdentity(evidence.identity, state.model))
          ? evidence.identity
          : null;
      state.status = 'complete';
    }
  } catch {
    /* malformed source records provide no identity */
  }
}

export function recoverClaudeAttachmentSlice(
  file: string,
  state: ClaudeAttachmentRecovery,
  childTranscript = false,
  budget: AttachmentRecoveryBudget = {},
  // Returns true for a repeated record, which holds no evidence.
  repeatedRecord?: (start: number, text: string) => boolean,
): { kind: 'pending' | 'complete' | 'stale' | 'cancelled'; readBytes: number } {
  if (budget.signal?.aborted) return { kind: 'cancelled', readBytes: 0 };
  try {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const revision = state.cursor.revision;
    if (
      stat.size !== revision.size ||
      stat.mtimeMs !== revision.mtimeMs ||
      stat.dev !== revision.dev ||
      stat.ino !== revision.ino
    )
      return { kind: 'stale', readBytes: 0 };
  } catch {
    return { kind: 'stale', readBytes: 0 };
  }
  const clock = budget.clock ?? (() => performance.now());
  const deadline = clock() + (budget.maxMilliseconds ?? BACKGROUND_SCAN_MILLISECONDS);
  const maxBytes = Math.max(1, budget.maxBytes ?? BACKGROUND_SCAN_BYTES);
  let readBytes = 0;
  while (state.status === 'pending' && state.cursor.end > 0 && readBytes < maxBytes && clock() < deadline) {
    if (budget.signal?.aborted) return { kind: 'cancelled', readBytes };
    const before = state.cursor.end;
    const batch = readPreviousLines(file, state.cursor, Math.min(256 * 1024, maxBytes - readBytes));
    if (!batch) return { kind: 'stale', readBytes };
    readBytes += before - batch.cursor.end;
    state.cursor = batch.cursor;
    for (const line of batch.lines) {
      if (repeatedRecord?.(line.offset, line.text)) continue;
      inspectAttachmentEvidence(state, line.text, childTranscript);
      if ((state.status as string) === 'complete') break;
    }
  }
  if (budget.signal?.aborted) return { kind: 'cancelled', readBytes };
  if (state.cursor.end === 0) state.status = 'complete';
  return { kind: state.status, readBytes };
}

function attachmentRecovery(
  boundary: number,
  revision: FileRevision,
  fragment: Buffer = Buffer.alloc(0),
): ClaudeAttachmentRecovery {
  return {
    boundary,
    cursor: { revision, end: boundary, fragment: Buffer.from(fragment) },
    status: boundary === 0 ? 'complete' : 'pending',
    identity: null,
    profile: null,
    model: null,
    incompatible: false,
  };
}

export interface ClaudeBackwardState {
  revision: FileRevision;
  titleRecord: ClaudeSessionParserState['titleRecord'];
  compactMeta: ClaudeSessionParserState['compactMeta'];
  terminalChildren: ClaudeTerminalChildEvidence[];
  taskIdentities?: ClaudeLaterTaskIdentity[];
  taskIdentityGapStart?: number;
  attachmentEvidence?: ClaudeAttachmentRecovery;
}

interface ClaudeLaterTaskIdentity {
  start: number;
  end: number;
  record: Record<string, unknown>;
  turnsRemaining: number;
}

function laterTaskIdentity(
  source: { text: string; start: number; end: number },
  turnsRemaining: number,
  childTranscript: boolean,
): ClaudeLaterTaskIdentity | null {
  if (!source.text.includes('tool_use') && !source.text.includes('cost-state')) return null;
  try {
    const parsed = JSON.parse(source.text) as Record<string, unknown>;
    if (parsed.isSidechain && !childTranscript) return null;
    if (claudeProcessEndedAt(parsed) !== null)
      return {
        start: source.start,
        end: source.end,
        record: { type: 'cost-state', startTime: parsed.startTime, totalDuration: parsed.totalDuration },
        turnsRemaining,
      };
    const content = (parsed.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return null;
    const blocks = content
      .filter((block) =>
        parsed.type === 'assistant'
          ? block?.type === 'tool_use' && ['Agent', 'Task', 'Bash'].includes(block.name)
          : parsed.type === 'user' && block?.type === 'tool_result',
      )
      .map((block) => ({
        type: block.type,
        ...(block.type === 'tool_use'
          ? { id: block.id, name: block.name }
          : { tool_use_id: block.tool_use_id, is_error: block.is_error }),
      }));
    if (!blocks.length) return null;
    const result = (parsed.toolUseResult ?? parsed.tool_use_result) as Record<string, unknown> | undefined;
    if (parsed.type === 'user' && !result?.agentId && !result?.backgroundTaskId) return null;
    return {
      start: source.start,
      end: source.end,
      turnsRemaining,
      record: {
        type: parsed.type,
        // Distinct unlabelled launches remain distinct across overlapping page guards.
        uuid: typeof parsed.uuid === 'string' ? parsed.uuid : `source:${source.start}`,
        timestamp: parsed.timestamp,
        message: { content: blocks },
        ...(result
          ? {
              toolUseResult: {
                status: result.status,
                agentId: result.agentId,
                backgroundTaskId: result.backgroundTaskId,
              },
            }
          : {}),
      },
    };
  } catch {
    return null;
  }
}

interface ClaudeTerminalChildEvidence {
  toolUseId: string;
  agentId: string | null;
  status: string;
  tokens: number | null;
  toolUses: number | null;
  durationMs: number | null;
  closedAt: number;
  start: number;
  end: number;
  ownerStart: number | null;
  turnsRemaining: number;
  laterTaskIdentities?: ClaudeLaterTaskIdentity[];
}
export type ClaudeHistoryCursor = SourceHistoryCursor<ClaudeBackwardState>;
export type ClaudeHistoryPageResult = SemanticHistoryResult<ClaudeBackwardState>;

const DEFAULT_TAIL_BYTES = 4 * 1024 * 1024;
// A page's turns depend on earlier records: a cache lifetime, a subagent handback, a charged response, and the subagent
// results in context.
const PAGE_LEAD_BYTES = 8 * 1024 * 1024;
// The older turns that a subagent's completion notice waits for the turn that launched the subagent.
const CHILD_OWNER_TURNS = 400;
// The record type whose time does not follow the order of the file.
const UNORDERED_RECORD_TYPE = 'queue-operation';

function terminalChildEvidence(
  record: { text: string; start: number; end: number },
  turnsRemaining: number,
): ClaudeTerminalChildEvidence | null {
  if (record.text.indexOf('task-notification') < 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(record.text) as Record<string, unknown>;
    const content = taskNotificationText(parsed);
    if (content === null) {
      return null;
    }
    const notice = claudeTaskNotification(parsed, false);
    if (!notice) {
      return null;
    }
    const figure = (name: string): number | null => {
      const value = new RegExp(`<${name}>(\\d+)</${name}>`).exec(content)?.[1];
      return value === undefined ? null : Number(value);
    };
    const attachment = parsed.attachment as { timestamp?: unknown } | undefined;
    const recordedAt = parsed.type === 'attachment' && attachment?.timestamp ? attachment.timestamp : parsed.timestamp;
    const closedAt = Date.parse(String(recordedAt ?? ''));
    return {
      toolUseId: notice.toolId,
      agentId: notice.taskId,
      status: notice.status,
      tokens: figure('subagent_tokens'),
      toolUses: figure('tool_uses'),
      durationMs: figure('duration_ms'),
      closedAt: Number.isNaN(closedAt) ? 0 : closedAt,
      start: record.start,
      end: record.end,
      ownerStart: null,
      turnsRemaining,
    };
  } catch {
    return null;
  }
}

function titleRank(source: RecordedTitleSource | undefined): number {
  return source === 'custom' ? 2 : source === 'generated' ? 1 : 0;
}

function claudeParserKey(opts: ReadOptions): string {
  return JSON.stringify({
    version: 16,
    recoveredModelAttachment: opts.recoveredModelAttachment ?? null,
    tailBytes: opts.tailBytes ?? DEFAULT_TAIL_BYTES,
    maxTurns: opts.maxTurns ?? 40,
    sessionTitle: normalizeFullSessionTitle(opts.sessionTitle),
    folders: opts.folders ?? [],
    childTranscript: opts.childTranscript === true,
  });
}

export function readClaudeSessionIncremental(
  file: string,
  sessionId: string,
  checkpoint?: ClaudeForwardCheckpoint,
  opts: ReadOptions = {},
): IncrementalSessionResult<ClaudeSessionParserState> {
  const repeated = withClaudeRepeated(file, opts);
  const result = readForwardSession(
    file,
    'claude',
    sessionId,
    (restored) => createClaudeSessionReducer(sessionId, repeated, restored),
    checkpoint,
    undefined,
    claudeParserKey(opts),
    opts.tailBytes ?? DEFAULT_TAIL_BYTES,
  );
  if (result.read) {
    withClaudeFirstRequest(file, result.read.compactions, opts.childTranscript === true);
  }
  return result;
}

export async function readClaudeSessionIncrementalAsync(
  file: string,
  sessionId: string,
  checkpoint?: ClaudeForwardCheckpoint,
  opts: ReadOptions = {},
  work: ForwardReadOptions & { attachmentBudget?: AttachmentRecoveryBudget } = {},
): Promise<IncrementalSessionResult<ClaudeSessionParserState> & { recoveryBytes?: number; recoveryPending?: boolean }> {
  const repeated = { ...withClaudeRepeated(file, opts), modelProfileBefore: () => null };
  const result = await readForwardSessionAsync(
    file,
    'claude',
    sessionId,
    (restored) => createClaudeSessionReducer(sessionId, repeated, restored),
    checkpoint,
    undefined,
    claudeParserKey(opts),
    opts.tailBytes ?? DEFAULT_TAIL_BYTES,
    work,
  );
  if (!result.read) return result;
  const next = result.checkpoint as ClaudeForwardCheckpoint;
  const previous = checkpoint?.attachmentRecovery;
  const recovery =
    previous &&
    result.kind !== 'reset' &&
    previous.cursor.revision.size === next.revision.size &&
    previous.cursor.revision.mtimeMs === next.revision.mtimeMs &&
    previous.cursor.revision.dev === next.revision.dev &&
    previous.cursor.revision.ino === next.revision.ino
      ? { ...previous, cursor: { ...previous.cursor, fragment: Buffer.from(previous.cursor.fragment) } }
      : previous &&
          result.kind === 'appended' &&
          next.reducedFrom === previous.boundary &&
          result.appendFrom?.size === previous.cursor.revision.size &&
          result.appendFrom?.mtimeMs === previous.cursor.revision.mtimeMs &&
          next.revision.dev === previous.cursor.revision.dev &&
          next.revision.ino === previous.cursor.revision.ino
        ? {
            ...previous,
            cursor: { ...previous.cursor, revision: next.revision, fragment: Buffer.from(previous.cursor.fragment) },
          }
        : attachmentRecovery(next.reducedFrom ?? next.coveredFrom, next.revision, next.skippedFragment);
  const slice = recoverClaudeAttachmentSlice(
    file,
    recovery,
    opts.childTranscript === true,
    { ...work.attachmentBudget, signal: work.signal },
    repeated.repeatedRecord,
  );
  if (slice.kind === 'stale' || slice.kind === 'cancelled')
    return {
      kind: slice.kind,
      read: null,
      checkpoint: null,
      readBytes: result.readBytes,
      recoveryBytes: slice.readBytes,
    };
  next.attachmentRecovery = recovery;
  if (slice.kind === 'complete') {
    recovery.cursor.fragment = Buffer.alloc(0);
    next.skippedFragment = Buffer.alloc(0);
    const reducer = createClaudeSessionReducer(sessionId, repeated, next.parserState);
    reducer.recoverAttachment(recovery.identity, recovery.profile);
    next.parserState = reducer.snapshot();
    if (next.lineFragment.length)
      reducer.pushLine({
        text: next.lineFragment.toString('utf8'),
        start: next.appliedThrough,
        end: next.revision.size,
      });
    result.read = reducer.finish(next.revision.size - next.coveredFrom);
  }
  withClaudeFirstRequest(file, result.read.compactions, opts.childTranscript === true);
  return { ...result, recoveryBytes: slice.readBytes, recoveryPending: slice.kind === 'pending' };
}

export function claudeAdapter(sessionId: string, opts: ReadOptions): SemanticSourceAdapter<ClaudeBackwardState> {
  return {
    source: 'claude',
    leadBytes: PAGE_LEAD_BYTES,
    initialState: (file, revision) => {
      const title = opts.captureSessionText
        ? { short: null, full: null, source: null, at: null }
        : readSessionRecordedTitlePair(file, opts.tailBytes ?? DEFAULT_TAIL_BYTES);
      return {
        revision,
        titleRecord:
          title.short && title.source
            ? {
                title: title.short,
                fullTitle: title.full,
                start: title.at ?? revision.size,
                end: revision.size,
                source: title.source,
              }
            : null,
        compactMeta: [],
        terminalChildren: [],
      };
    },
    accepts: (record) => claudeSessionReadAccepts(record.text),
    opensTurn: (record) => claudeLineOpensTurn(record.text, opts.childTranscript === true),
    retain: claudeRetainedLine,
    parse: (input, backward, pageEnd) => {
      const captured = opts.captureRepeated
        ? input.filter((record) => !insideClaudeRepeated(opts.captureRepeated, record.start))
        : input;
      const boundary = captured[0]?.start ?? 0;
      // Every loop below reads only genuine records, so the reducer classifies nothing again.
      const classify = opts.repeatedRecord;
      const records = classify ? captured.filter((record) => !classify(record.start, record.text)) : captured;
      const evidence = backward.attachmentEvidence?.boundary === boundary ? backward.attachmentEvidence : undefined;
      const reducer = createClaudeSessionReducer(sessionId, {
        ...opts,
        ...(classify ? { repeatedRecord: () => false } : {}),
        maxTurns: Number.MAX_SAFE_INTEGER,
        compactMetadataEnd: pageEnd,
        recoveredModelAttachment: evidence?.status === 'complete' ? evidence.identity : null,
        recoveredModelProfile: evidence?.status === 'complete' ? evidence.profile : null,
      });
      for (const record of records) {
        reducer.pushLine(record);
      }
      const snapshot = reducer.snapshot();
      const taskIdentities = new Map((backward.taskIdentities ?? []).map((item) => [item.start, item]));
      for (const record of records) {
        const identity = laterTaskIdentity(record, CHILD_OWNER_TURNS, opts.childTranscript === true);
        if (identity) taskIdentities.set(identity.start, identity);
      }
      const retainedTaskIdentities = new Map(taskIdentities);
      for (const notice of backward.terminalChildren) {
        for (const identity of notice.laterTaskIdentities ?? []) retainedTaskIdentities.set(identity.start, identity);
      }
      const laterIdentities = [...retainedTaskIdentities.values()]
        .filter((item) => item.start >= (records.at(-1)?.end ?? 0))
        .sort((a, b) => a.start - b.start);
      const processBoundary = laterIdentities.find((item) => claudeProcessEndedAt(item.record) !== null)?.start;
      for (const identity of laterIdentities) {
        if (identity.start === processBoundary) break;
        applyClaudeSessionTaskEvidence(snapshot, identity.record);
      }
      const terminalChildren = new Map<string, ClaudeTerminalChildEvidence>();
      for (const evidence of backward.terminalChildren) {
        terminalChildren.set(`${evidence.start}:${evidence.end}`, { ...evidence, ownerStart: null });
      }
      for (const record of records) {
        const evidence = terminalChildEvidence(record, CHILD_OWNER_TURNS);
        if (evidence) {
          const key = `${evidence.start}:${evidence.end}`;
          terminalChildren.set(key, { ...terminalChildren.get(key), ...evidence });
        }
      }
      for (const evidence of terminalChildren.values()) {
        // A notice retains its later identity checks until the notice itself expires.
        const noticeIdentities = new Map((evidence.laterTaskIdentities ?? []).map((item) => [item.start, item]));
        for (const identity of taskIdentities.values()) {
          if (identity.start < evidence.end) continue;
          const record = identity.record;
          const content = (record.message as { content?: Array<Record<string, unknown>> } | undefined)?.content;
          const result = record.toolUseResult as { agentId?: unknown; backgroundTaskId?: unknown } | undefined;
          if (
            claudeProcessEndedAt(record) !== null ||
            content?.some((block) => block.id === evidence.toolUseId || block.tool_use_id === evidence.toolUseId) ||
            (evidence.agentId !== null &&
              (result?.agentId === evidence.agentId || result?.backgroundTaskId === evidence.agentId))
          )
            noticeIdentities.set(identity.start, identity);
        }
        if (noticeIdentities.size) evidence.laterTaskIdentities = [...noticeIdentities.values()];
        let owner: { start: number; agent: ClaudeSessionParserState['turns'][number]['agents'][number] } | null = null;
        for (let index = 0; index < snapshot.turns.length; index += 1) {
          const range = snapshot.turnRanges[index];
          if (!range || range.start >= evidence.start) {
            continue;
          }
          const agent = snapshot.turns[index].agents.find((candidate) => candidate.toolUseId === evidence.toolUseId);
          if (agent && (!owner || range.start > owner.start)) {
            owner = { start: range.start, agent };
          }
        }
        const task = evidence.agentId === null ? null : '@' + evidence.agentId;
        const tool = '@' + evidence.toolUseId;
        const tasks = snapshot.taskEvidence;
        const gap = backward.taskIdentityGapStart;
        if (
          owner &&
          gap !== undefined &&
          ![...retainedTaskIdentities.values()].some(
            (identity) =>
              identity.start >= evidence.end && identity.start < gap && claudeProcessEndedAt(identity.record) !== null,
          )
        ) {
          if (owner.agent.closedAt === evidence.closedAt) {
            owner.agent.status = 'running';
            delete owner.agent.closedAt;
          }
          continue;
        }
        if (
          !owner ||
          !task ||
          (processBoundary !== undefined && evidence.start > processBoundary) ||
          tasks?.tools[tool] !== 'child' ||
          (tasks.tasks[task] !== undefined && tasks.tasks[task] !== tool) ||
          (tasks.toolTasks[tool] !== undefined && tasks.toolTasks[tool] !== task)
        ) {
          continue;
        }
        evidence.ownerStart = owner.start;
        owner.agent.id = evidence.agentId ?? owner.agent.id;
        owner.agent.status = evidence.status;
        owner.agent.tokens = evidence.tokens ?? owner.agent.tokens;
        if (evidence.toolUses !== null) {
          owner.agent.toolUses = evidence.toolUses;
          delete owner.agent.toolUsesFromArtifacts;
        }
        owner.agent.durationMs = evidence.durationMs ?? owner.agent.durationMs;
        owner.agent.closedAt = evidence.closedAt;
        if (snapshot.launched.get(evidence.toolUseId) === owner.agent) {
          snapshot.launched.delete(evidence.toolUseId);
        }
      }
      const compactMeta = new Map<string, ClaudeSessionParserState['compactMeta'][number]>();
      const pageMeta: ClaudeSessionParserState['compactMeta'] = [];
      for (const record of records) {
        if (record.start >= pageEnd || record.text.indexOf('"compactMetadata"') < 0) {
          continue;
        }
        try {
          const parsed = JSON.parse(record.text) as {
            timestamp?: unknown;
            compactMetadata?: ClaudeSessionParserState['compactMeta'][number]['data'];
          };
          if (!parsed.compactMetadata) {
            continue;
          }
          const at = Date.parse(String(parsed.timestamp ?? ''));
          pageMeta.push({
            at: Number.isNaN(at) ? 0 : at,
            data: parsed.compactMetadata,
            start: record.start,
            end: record.end,
          });
        } catch {
          /* malformed source records do not carry metadata */
        }
      }
      for (const item of [...pageMeta, ...snapshot.compactMeta, ...backward.compactMeta]) {
        compactMeta.set(`${item.start}:${item.end}`, item);
      }
      snapshot.compactMeta = [...compactMeta.values()];
      // A custom name outranks a generated title wherever each was found. Within one rank
      // the record further into the file is the newer one.
      const titleRecord =
        [snapshot.titleRecord, backward.titleRecord]
          .filter((item): item is NonNullable<typeof item> => item !== null)
          .sort((a, b) => titleRank(b.source) - titleRank(a.source) || b.start - a.start)[0] ?? null;
      if (titleRecord) {
        snapshot.title = titleRecord.title;
        snapshot.fullTitle = titleRecord.fullTitle;
        snapshot.titleSource = titleRecord.source ?? null;
        snapshot.titleAt = titleRecord.source ? titleRecord.start : null;
        snapshot.titleRecord = titleRecord;
      }
      const merged = createClaudeSessionReducer(sessionId, { ...opts, maxTurns: Number.MAX_SAFE_INTEGER }, snapshot);
      const openRange = merged.openRange();
      const unfinishedRange = opts.captureSessionText ? merged.unfinishedRange() : null;
      const unfinished = unfinishedRange ? (merged.read().turns.at(-1) ?? null) : null;
      return {
        turns: merged.completedTurns(),
        compactions: merged.completedCompactions(),
        openRange,
        ...(opts.captureSessionText
          ? { firstRequestCachedTokens: snapshot.usageState.firstRequestCachedTokens ?? null }
          : {}),
        ...(opts.captureSessionText
          ? { unfinished: unfinished && unfinishedRange ? { turn: unfinished, ...unfinishedRange } : null }
          : {}),
        adapterState: {
          revision: backward.revision,
          titleRecord,
          compactMeta: snapshot.compactMeta,
          terminalChildren: [...terminalChildren.values()],
          taskIdentities: [...taskIdentities.values()],
          taskIdentityGapStart: backward.taskIdentityGapStart,
          attachmentEvidence: evidence,
        },
        olderEvidence:
          boundary > 0 && evidence?.status !== 'complete' ? [{ key: 'model-attachment', value: String(boundary) }] : [],
      };
    },
    scanOlderEvidence: (records, claims, backward, atBeginning) => {
      const boundary = Number(claims[0]?.value ?? 0);
      const evidence =
        backward.attachmentEvidence?.boundary === boundary
          ? backward.attachmentEvidence
          : attachmentRecovery(boundary, backward.revision);
      evidence.status = 'pending';
      for (const record of [...records].reverse()) {
        if (insideClaudeRepeated(opts.captureRepeated, record.start)) continue;
        if (opts.repeatedRecord?.(record.start, record.text)) continue;
        inspectAttachmentEvidence(evidence, record.text, opts.childTranscript === true);
        if ((evidence.status as string) === 'complete') break;
      }
      if (atBeginning) evidence.status = 'complete';
      return {
        adapterState: { ...backward, attachmentEvidence: evidence },
        remaining: evidence.status === 'complete' ? [] : [...claims],
      };
    },
    stateForOlder: (parsed, pageStart, pageEnd) => {
      // The turns of the page that are older than a record.
      const crossedTurns = (record: { start: number }) =>
        parsed.turns.filter((entry) => entry.start >= pageStart && entry.start < pageEnd && entry.end <= record.start)
          .length;
      const taskIdentities = parsed.adapterState.taskIdentities ?? [];
      const processBoundary = taskIdentities
        .filter((identity) => identity.start >= pageStart && claudeProcessEndedAt(identity.record) !== null)
        .sort((a, b) => a.start - b.start)[0]?.start;
      let taskIdentityGapStart = parsed.adapterState.taskIdentityGapStart;
      const retainedTaskIdentities = taskIdentities.flatMap((identity) => {
        if (identity.start < pageStart || (processBoundary !== undefined && identity.start >= processBoundary))
          return [];
        const turnsRemaining = identity.turnsRemaining - crossedTurns(identity);
        if (turnsRemaining > 0) return [{ ...identity, turnsRemaining }];
        taskIdentityGapStart = Math.min(taskIdentityGapStart ?? identity.start, identity.start);
        return [];
      });
      if (processBoundary !== undefined && (taskIdentityGapStart ?? Infinity) > processBoundary)
        taskIdentityGapStart = undefined;
      const terminalChildren: ClaudeTerminalChildEvidence[] = [];
      for (const evidence of parsed.adapterState.terminalChildren) {
        if (evidence.start < pageStart || (processBoundary !== undefined && evidence.start >= processBoundary)) {
          continue;
        }
        if (evidence.ownerStart !== null) {
          if (evidence.ownerStart >= pageStart) {
            continue;
          }
          terminalChildren.push({
            ...evidence,
            ownerStart: null,
            turnsRemaining: Math.max(1, evidence.turnsRemaining),
          });
          continue;
        }
        const turnsRemaining = evidence.turnsRemaining - crossedTurns(evidence);
        if (turnsRemaining > 0) {
          terminalChildren.push({ ...evidence, turnsRemaining });
        }
      }
      return {
        revision: parsed.adapterState.revision,
        titleRecord: parsed.adapterState.titleRecord,
        compactMeta: parsed.adapterState.compactMeta.filter((meta) => {
          if (meta.start < pageStart) {
            return false;
          }
          let closest: (typeof parsed.compactions)[number] | null = null;
          let closestGap = COMPACT_META_WINDOW_MS;
          for (const compaction of parsed.compactions) {
            const gap = Math.abs(compaction.compaction.at - meta.at);
            if (gap <= closestGap) {
              closest = compaction;
              closestGap = gap;
            }
          }
          return !closest || closest.start < pageStart;
        }),
        terminalChildren,
        taskIdentities: retainedTaskIdentities,
        taskIdentityGapStart,
      };
    },
  };
}

export function readClaudeHistoryPage(
  file: string,
  sessionId: string,
  cursor: ClaudeHistoryCursor | null = null,
  options: SemanticHistoryOptions = {},
  readOptions: ReadOptions = {},
): ClaudeHistoryPageResult {
  const capture = options.exportLimits
    ? { ...readOptions, captureSessionText: true, exportTurnBytes: options.exportLimits.turnBytes }
    : readOptions;
  const result = readSemanticHistoryPage(
    file,
    sessionId,
    claudeAdapter(sessionId, withClaudeRepeated(file, capture)),
    cursor,
    options,
  );
  if (result.page && !options.exportLimits) {
    withClaudeFirstRequest(file, result.page.compactions, readOptions.childTranscript === true);
  }
  return result;
}

export function readClaudeHistoryPageAsync(
  file: string,
  sessionId: string,
  cursor: ClaudeHistoryCursor | null = null,
  options: SemanticHistoryOptions = {},
  readOptions: ReadOptions = {},
): Promise<ClaudeHistoryPageResult> {
  const capture = options.exportLimits
    ? { ...readOptions, captureSessionText: true, exportTurnBytes: options.exportLimits.turnBytes }
    : readOptions;
  return readSemanticHistoryPageAsync(
    file,
    sessionId,
    claudeAdapter(sessionId, withClaudeRepeated(file, capture)),
    cursor,
    options,
  ).then((result) => {
    if (result.page && !options.exportLimits) {
      withClaudeFirstRequest(file, result.page.compactions, readOptions.childTranscript === true);
    }
    return result;
  });
}

// The window requests of Claude sessions that run now.
const claudeWindows = new Set<Promise<void>>();

// Notes the start of such a request. The caller calls the answer at its end.
export function startClaudeWindow(): () => void {
  let settle!: () => void;
  const ended = new Promise<void>((resolve) => (settle = resolve));
  claudeWindows.add(ended);
  return () => {
    claudeWindows.delete(ended);
    settle();
  };
}

// An early read does a longer parse than this only after the press. One parse is one step without a pause, and a press or
// another session waits for its end. It takes about 0.05 ms for each record and 3.5 ms for each MiB.
const EARLY_PARSE = { records: 1000, bytes: 8 * 1024 * 1024 };

// The options of an early read, which the host sends before a press. At each pause it waits for the window requests that
// run then, and it does one step after them. `pressed` waits for the press or for the cancellation of the read.
export function earlyReadOptions(pressed: () => Promise<void>): Pick<SemanticHistoryOptions, 'longParse' | 'pause'> {
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    longParse: EARLY_PARSE,
    pause: async (long) => {
      await turn();
      if (long) await pressed();
      if (!claudeWindows.size) return;
      await Promise.all(claudeWindows);
      await turn();
    },
  };
}

// The page whose newest turn starts at the time of `target`. With `windowBytes`, the byte of the first record at that time,
// and an estimate of where the window starts when that byte lies before the last `windowBytes`.
export function readClaudeHistoryTargetAsync(
  file: string,
  sessionId: string,
  target: HistoryTarget,
  options: SemanticHistoryTargetOptions = {},
  readOptions: ReadOptions = {},
): Promise<SemanticHistoryTargetResult<ClaudeBackwardState>> {
  const classified = withClaudeRepeated(file, readOptions);
  const repeated = (record: { start: number; text: string }) =>
    classified.repeatedRecord?.(record.start, record.text) === true;
  const source: HistoryTargetSource = {
    recordTime: (record) => (repeated(record) ? null : recordTimestamp(record.text, UNORDERED_RECORD_TYPE)),
    countStarts: (records) =>
      sessionTurnStartsIn(
        records.map((record) => (repeated(record) ? '' : record.text)),
        readOptions.childTranscript === true,
      ).starts.length,
    nearBytes: CLAUDE_TARGET_NEAR_BYTES,
  };
  return readSemanticHistoryTargetAsync(
    file,
    sessionId,
    () => claudeAdapter(sessionId, classified),
    source,
    target,
    options,
  ).then(async (result) => {
    if (result.page) withClaudeFirstRequest(file, result.page.compactions, readOptions.childTranscript === true);
    if (result.kind !== 'miss' || !result.place || target.windowBytes === undefined) return result;
    const revision = revisionFor(file);
    if (!revision) return result;
    const { start } = result.place;
    const windowFrom = Math.max(0, revision.size - target.windowBytes);
    if (start >= windowFrom) return { ...result, place: { start, windowFrom } };
    const cursor = { revision, end: revision.size, fragment: Buffer.alloc(0) };
    const newest = await discoverClaudeNewestTurn(file, cursor, {
      signal: options.signal,
      pause: options.pause,
      chunkBytes: 256 * 1024,
    });
    return newest.kind === 'found'
      ? { ...result, place: { start, windowFrom: revision.size - newest.readBytes } }
      : result;
  });
}
