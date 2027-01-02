import * as fs from 'node:fs';
import { meterRead } from './readmeter';

import {
  AgentKind,
  BackwardLineCursor,
  BackwardRangeReader,
  Compaction,
  FileRevision,
  SessionRead,
  Turn,
  readPreviousLines,
  revisionOf,
} from './transcript';
import { cloneParserState, ParserLine, BACKGROUND_SCAN_BYTES, BACKGROUND_SCAN_MILLISECONDS } from './parserstate';
import { OversizedRecordReducer } from './oversizedrecord';
import { ExportLimitError, type ExportReadLimits } from './exportlimits';

export interface FileIdentity {
  dev: number | string;
  ino: number | string;
}

export interface ContentAnchor {
  start: number;
  bytes: Buffer;
}

export interface ForwardParserCheckpoint<State> {
  source: AgentKind;
  sessionId: string;
  parserKey: string;
  fileIdentity: FileIdentity;
  revision: FileRevision;
  coveredFrom: number;
  skippedFragment?: Buffer;
  reducedFrom?: number;
  appliedThrough: number;
  lineFragment: Buffer;
  discardUntilNewline: boolean;
  contentAnchor: ContentAnchor;
  parserState: State;
  // The SHA-256 of the compressed rollout that the checkpoint read. Absent for a plain file.
  bodyHash?: string;
}

export interface ForwardSessionReducer<State> {
  retainedBytes?(): number;
  retainedPayloadScan?(): Generator<void, number>;
  pushLine(line: string | ParserLine): void;
  trimBefore?(offset: number): boolean | void;
  // Invalidate state affected by bytes omitted before the resumed read. The argument is the service tier that
  // `beforeStart` found.
  skipped?(serviceTier?: string | null): void;
  snapshot(): State;
  read(readBytes?: number): SessionRead;
  finish(readBytes?: number): SessionRead;
}

export type IncrementalSessionResult<State> =
  | {
      kind: 'reset' | 'appended' | 'reused';
      read: SessionRead;
      checkpoint: ForwardParserCheckpoint<State>;
      readBytes: number;
      appendFrom: FileRevision | null;
    }
  | { kind: 'missing' | 'stale' | 'cancelled'; read: null; checkpoint: null; readBytes: number };

export type PriorServiceTier =
  | { kind: 'searched'; serviceTier: string | null }
  | { kind: 'stale' }
  | { kind: 'cancelled' };

export interface ForwardReadOptions {
  chunkBytes?: number;
  // Finds the last service tier recorded before a read that starts at `start`, past byte zero. It runs when no
  // checkpoint serves the read, and when an append jumps over bytes. Then the checkpoint knows every record that starts
  // before `appliedThrough`, and the search needs no earlier one.
  beforeStart?: (
    file: string,
    start: number,
    revision: FileRevision,
    readRange: BackwardRangeReader,
    signal?: AbortSignal,
    appliedThrough?: number,
  ) => Generator<void, PriorServiceTier>;
  // The revision of the source for each revision read. Absent reads `fstat` of the file.
  revision?: (file: string) => FileRevision | null;
  signal?: AbortSignal;
  pause?: () => Promise<void>;
  recovery?: ForwardRecoveryControl;
}

export interface ForwardRecoveryControl {
  // Finish this finite extent before considering later appends.
  targetRevision?: FileRevision;
  through: number;
  readBytes: number;
  retainedCharge: number;
  retainedLimit: number;
  recordLimit: number;
  // An unfinished record larger than this is reduced while it is read, and the record limit applies to the reduced bytes.
  reduceAbove: number;
  accepts(text: string): boolean;
  // The text kept for an accepted record. Absent keeps the whole record.
  retain?(text: string): string;
  fragments: Buffer[];
  // Source bytes of the unfinished record, whether held whole or reduced.
  fragmentBytes: number;
  oversized?: OversizedRecordReducer | null;
}

export class ForwardRecoveryLimit extends Error {}

export function* frameRecovery<State>(
  reducer: Pick<ForwardSessionReducer<State>, 'pushLine' | 'retainedBytes' | 'retainedPayloadScan'>,
  body: Buffer,
  baseOffset: number,
  control: ForwardRecoveryControl,
): Generator<void, ReturnType<typeof frame>> {
  let start = 0;
  let appliedThrough = baseOffset - control.fragmentBytes;
  function* reconcile(): Generator<void> {
    control.retainedCharge = reducer.retainedPayloadScan
      ? yield* reducer.retainedPayloadScan()
      : (reducer.retainedBytes?.() ?? control.retainedCharge);
  }
  function* reserve(bytes: number): Generator<void> {
    if (control.retainedCharge + bytes > control.retainedLimit) yield* reconcile();
    if (control.retainedCharge + bytes > control.retainedLimit) {
      throw new ForwardRecoveryLimit('Metadata recovery payload limit');
    }
  }
  const consume = function* (end: number, complete: boolean): Generator<void> {
    const length = end - start;
    const total = control.fragmentBytes + length;
    if (!control.oversized && total > control.reduceAbove) {
      control.oversized = new OversizedRecordReducer();
      for (const fragment of control.fragments) control.oversized.push(fragment);
      control.fragments = [];
    }
    const oversized = control.oversized;
    if (oversized && length) oversized.push(body.subarray(start, end));
    const held = oversized ? oversized.bytes : total;
    if (held > control.recordLimit) {
      throw new ForwardRecoveryLimit('Metadata recovery payload limit');
    }
    yield* reserve(held);
    if (!complete) {
      if (length && !oversized) control.fragments.push(Buffer.from(body.subarray(start, end)));
      control.fragmentBytes = total;
      return;
    }
    let bytes: Buffer;
    const reduced = oversized !== null && oversized !== undefined;
    if (oversized) {
      control.oversized = null;
      // A record that reduces to incomplete JSON passes on, and the parser drops it as it drops any unparseable line.
      bytes = oversized.finish().bytes;
      yield* reserve(bytes.length * 4);
    } else {
      yield* reserve(total * 4);
      bytes = control.fragments.length
        ? Buffer.concat([...control.fragments, body.subarray(start, end)], total)
        : body.subarray(start, end);
    }
    const text = bytes.toString('utf8');
    if (control.accepts(text)) {
      // Charge retained source text conservatively for strings and reducer associations.
      const charge = bytes.length * 8 + 256;
      yield* reserve(charge);
      control.retainedCharge += charge;
      const line = {
        text: control.retain ? control.retain(text) : text,
        start: appliedThrough,
        end: baseOffset + end,
        ...(reduced ? { reduced: true } : {}),
      };
      reducer.pushLine(line);
    }
    control.fragments = [];
    control.fragmentBytes = 0;
    appliedThrough = baseOffset + end + 1;
    start = end + 1;
  };
  for (let newline = body.indexOf(0x0a); newline >= 0; newline = body.indexOf(0x0a, start)) {
    yield* consume(newline, true);
  }
  yield* consume(body.length, false);
  return { appliedThrough, lineFragment: Buffer.alloc(0), discardUntilNewline: false };
}

export interface BufferedHistoryRecord extends ParserLine {
  start: number;
  end: number;
}

export interface SourceHistoryCursor<State = unknown> {
  exportLimits?: ExportReadLimits;
  source: AgentKind;
  sessionId: string;
  revision: FileRevision;
  end: number;
  fragment: Buffer;
  // For a plain cursor whose fragment is empty: the first bytes of the file at byte zero. For a read that starts at a
  // chosen position: the bytes from `end`, or the last bytes of the file when fewer follow `end`.
  firstBytes?: ContentAnchor | null;
  pageEnd: number;
  heldRecords: BufferedHistoryRecord[];
  // Where the turns and compactions in the held records start, for an adapter that reads a lead.
  heldStarts?: { turns: number[]; compactions: number[] };
  adapterState: State;
  exportRanges?: Array<{ start: number; bytes: Buffer }>;
  // The compressed rollout that the cursor read, and the SHA-256 of its bytes. Absent for a plain file.
  bodyFile?: string;
  bodyHash?: string;
}

export interface SemanticHistoryPage<State = unknown> {
  source: AgentKind;
  sessionId: string;
  revision: FileRevision;
  ownedRange: { start: number; end: number };
  turns: Turn[];
  compactions: Compaction[];
  // Recorded unfinished body, supplied only on the first explicit capture page.
  unfinished?: { turn: Turn; start: number; end: number } | null;
  firstRequestCachedTokens?: number | null;
  recoveryBytes?: number;
  nextOlderCursor: SourceHistoryCursor<State> | null;
}

export type HistoryPageStaleReason = 'cursor' | 'content';

export type SemanticHistoryResult<State = unknown> =
  | { kind: 'page'; page: SemanticHistoryPage<State>; openRange: { start: number; end: number } | null }
  | { kind: 'stale'; page: null; openRange: null; reason?: HistoryPageStaleReason }
  | { kind: 'missing' | 'cancelled'; page: null; openRange: null };

export interface SemanticParse<State> {
  // `settledAt` is the end of the last record past the turn that an older page needs to read the turn as complete.
  turns: Array<{ turn: Turn; start: number; end: number; settledAt?: number }>;
  compactions: Array<{ compaction: Compaction; start: number; end: number }>;
  openRange: { start: number; end: number } | null;
  unfinished?: { turn: Turn; start: number; end: number } | null;
  firstRequestCachedTokens?: number | null;
  adapterState: State;
  olderEvidence?: SemanticEvidenceClaim[];
  deferOlderEvidence?: boolean;
}

export interface SemanticEvidenceClaim {
  key: string;
  value: string;
  // The claim is searched again after an earlier search of the page reached byte zero.
  rescans?: true;
}

export interface SemanticEvidenceScan<State> {
  adapterState: State;
  remaining: SemanticEvidenceClaim[];
}

export interface SemanticSourceAdapter<State> {
  source: AgentKind;
  initialState(file: string, revision: FileRevision): State;
  accepts(record: BufferedHistoryRecord): boolean;
  // The scan skips parsing when too few held records can open turns, so this check must identify every turn opener.
  // Export pages ignore the check, and the scan never skips on this basis when the check is absent.
  opensTurn?(record: BufferedHistoryRecord): boolean;
  // The records that `scanOlderEvidence` receives. Absent uses `accepts`. When it is set, a read without export limits
  // cuts a record above 256 KiB and marks it reduced.
  acceptsEvidence?(record: BufferedHistoryRecord): boolean;
  // The text a filtered page holds for an accepted record, at the record's own offsets. Absent holds the whole record.
  retain?(text: string): string;
  // How far before its first turn a page starts to read, in file bytes. The read can stop before that start, once it
  // holds the turn of the newest compaction before the page. When this is set, the search for older evidence waits for
  // the turns of the page and for this start, because its result serves one boundary.
  leadBytes?: number;
  // The records can go on past `pageEnd`, the end of the page. Those records serve only to complete its last turn.
  parse(records: readonly BufferedHistoryRecord[], state: State, pageEnd: number): SemanticParse<State>;
  scanOlderEvidence?(
    records: readonly BufferedHistoryRecord[],
    claims: readonly SemanticEvidenceClaim[],
    state: State,
    atBeginning: boolean,
  ): SemanticEvidenceScan<State>;
  stateForOlder?(parsed: SemanticParse<State>, pageStart: number, pageEnd: number): State;
}

export interface SemanticHistoryOptions {
  exportLimits?: ExportReadLimits;
  chunkBytes?: number;
  targetTurns?: number;
  readRange?: BackwardRangeReader;
  evidenceReadRange?: BackwardRangeReader;
  // The revision of the source for each revision read. Absent reads `fstat` of the file.
  revision?: (file: string) => FileRevision | null;
  signal?: AbortSignal;
  // `long` tells that the next step parses more held records or bytes than `longParse`. Without it no pause tells so.
  pause?: (long?: boolean) => Promise<void>;
  longParse?: { records: number; bytes: number };
  // Hears the revision that the reader of a plain page holds when the read returns its page.
  heldRevision?: (revision: FileRevision) => void;
}

// Which turn a page starts with. It gets the newest turns that the scan can return, where the oldest of them starts, the
// parse that they come from, and the older complete turns of that parse. The answer is an index into the newest turns.
type PageStartChoice<State> = (
  newest: SemanticParse<State>['turns'],
  start: number,
  parsed: SemanticParse<State>,
  older: SemanticParse<State>['turns'],
) => number;

export const CONTENT_ANCHOR_BYTES = 4096;
const DEFAULT_FORWARD_BYTES = 4 * 1024 * 1024;
export const EVIDENCE_RECORD_BYTES = 256 * 1024;

export function sameRevision(a: FileRevision, b: FileRevision): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.dev === b.dev && a.ino === b.ino;
}

export function sameIdentity(identity: FileIdentity, revision: FileRevision): boolean {
  return identity.dev === revision.dev && identity.ino === revision.ino;
}

export function revisionFor(file: string): FileRevision | null {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    return revisionOf(fs.fstatSync(fd, { bigint: true }));
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export function readStableRange(file: string, start: number, length: number, revision: FileRevision): Buffer | null {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    if (!sameRevision(revisionOf(fs.fstatSync(fd, { bigint: true })), revision)) {
      return null;
    }
    const buffer = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const count = meterRead(file, fs.readSync(fd, buffer, read, length - read, start + read), start + read);
      if (count <= 0) {
        return null;
      }
      read += count;
    }
    if (!sameRevision(revisionOf(fs.fstatSync(fd, { bigint: true })), revision)) {
      return null;
    }
    return buffer;
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

const GROWING_READ_ATTEMPTS = 4;

// A backward read of a file that grows while it reads. The reader holds one revision and the bytes it read
// next to the read position. `grown` moves the held revision to `current` when the file keeps its device and inode,
// grows, and those bytes read the same at `current`. It compares no other byte of the file.
// A null anchor holds no bytes, so the file must keep the held revision. An empty anchor belongs to a read that
// has read no bytes yet, so growth needs no compare. `held` gives the last revision that the reader moved to.
export function growingRangeReader(
  file: string,
  revision: FileRevision,
  anchor: ContentAnchor | null,
  revisionOfFile: (file: string) => FileRevision | null,
): {
  read: BackwardRangeReader;
  grown: (current: FileRevision) => 'grown' | 'cursor' | 'content' | 'unstable';
  contentChanged: () => boolean;
  held: () => FileRevision;
  anchor: () => ContentAnchor | null;
} {
  let held = revision;
  let heldAnchor = anchor;
  let contentChanged = false;
  const grown = (current: FileRevision) => {
    if (!heldAnchor || !sameIdentity(held, current) || current.size <= held.size) return 'cursor';
    if (heldAnchor.bytes.length) {
      const again = readStableRange(file, heldAnchor.start, heldAnchor.bytes.length, current);
      if (again === null) return 'unstable';
      if (!again.equals(heldAnchor.bytes)) return 'content';
    }
    held = current;
    return 'grown';
  };
  const read: BackwardRangeReader = (source, start, length) => {
    for (let attempt = 1; ; attempt++) {
      const bytes = readStableRange(source, start, length, held);
      if (bytes) {
        heldAnchor = { start, bytes: Buffer.from(bytes.subarray(0, CONTENT_ANCHOR_BYTES)) };
        return bytes;
      }
      if (attempt >= GROWING_READ_ATTEMPTS) return null;
      const current = revisionOfFile(source);
      const outcome = current && grown(current);
      if (outcome !== 'grown') {
        contentChanged = outcome === 'content';
        return null;
      }
    }
  };
  return { read, grown, contentChanged: () => contentChanged, held: () => held, anchor: () => heldAnchor };
}

function anchorFor(
  file: string,
  revision: FileRevision,
  appliedThrough: number,
  readRange: BackwardRangeReader,
): ContentAnchor | null {
  const start = Math.max(0, appliedThrough - CONTENT_ANCHOR_BYTES);
  const bytes = readRange(file, start, appliedThrough - start, revision);
  return bytes ? { start, bytes } : null;
}

function frame<State>(
  reducer: ForwardSessionReducer<State>,
  body: Buffer,
  baseOffset: number,
  discardUntilNewline = false,
): { appliedThrough: number; lineFragment: Buffer; discardUntilNewline: boolean } {
  let lineStart = 0;
  if (discardUntilNewline) {
    const firstNewline = body.indexOf(0x0a);
    if (firstNewline < 0) {
      return {
        appliedThrough: baseOffset + body.length,
        lineFragment: Buffer.alloc(0),
        discardUntilNewline: true,
      };
    }
    lineStart = firstNewline + 1;
    discardUntilNewline = false;
  }
  let newline = body.indexOf(0x0a);
  if (newline >= 0 && newline < lineStart) {
    newline = body.indexOf(0x0a, lineStart);
  }
  while (newline >= 0) {
    reducer.pushLine({
      text: body.subarray(lineStart, newline).toString('utf8'),
      start: baseOffset + lineStart,
      end: baseOffset + newline,
    });
    lineStart = newline + 1;
    newline = body.indexOf(0x0a, lineStart);
  }
  return {
    appliedThrough: baseOffset + lineStart,
    lineFragment: Buffer.from(body.subarray(lineStart)),
    discardUntilNewline,
  };
}

function materialize<State>(
  reducer: ForwardSessionReducer<State>,
  checkpoint: ForwardParserCheckpoint<State>,
  coveredBytes: number,
): SessionRead {
  if (checkpoint.lineFragment.length) {
    reducer.pushLine({
      text: checkpoint.lineFragment.toString('utf8'),
      start: checkpoint.appliedThrough,
      end: checkpoint.appliedThrough + checkpoint.lineFragment.length,
    });
  }
  return reducer.finish(coveredBytes);
}

function firstRetainedRecordOffset(coveredFrom: number): number {
  // A tail beginning inside a file discards its first line even when the requested byte is
  // exactly that line's start. Byte zero is different because a whole-file read keeps it.
  return coveredFrom > 0 ? coveredFrom + 1 : 0;
}

function* scanForwardSession<State>(
  file: string,
  source: AgentKind,
  sessionId: string,
  factory: (restored?: State, serviceTier?: string | null) => ForwardSessionReducer<State>,
  checkpoint?: ForwardParserCheckpoint<State>,
  readRange: BackwardRangeReader = readStableRange,
  parserKey = '',
  maxReadBytes = DEFAULT_FORWARD_BYTES,
  work: ForwardReadOptions = {},
): Generator<void, IncrementalSessionResult<State>> {
  const sourceRevision = work.revision ?? revisionFor;
  let revision = sourceRevision(file);
  if (!revision) {
    return { kind: 'missing', read: null, checkpoint: null, readBytes: 0 };
  }
  const target = work.recovery?.targetRevision?.size ?? Number.POSITIVE_INFINITY;
  if (
    work.recovery?.targetRevision &&
    (!sameIdentity(work.recovery.targetRevision, revision) || revision.size < target)
  ) {
    return { kind: 'stale', read: null, checkpoint: null, readBytes: 0 };
  }
  const compatible =
    checkpoint &&
    checkpoint.source === source &&
    checkpoint.sessionId === sessionId &&
    checkpoint.parserKey === parserKey &&
    sameIdentity(checkpoint.fileIdentity, revision) &&
    checkpoint.revision.size <= revision.size &&
    checkpoint.appliedThrough <= checkpoint.revision.size;
  let dormantAppend = false;
  if (compatible && checkpoint && revision.size - checkpoint.appliedThrough > maxReadBytes) {
    try {
      dormantAppend = factory(checkpoint.parserState)
        .read()
        .turns.every((turn) => turn.finished);
    } catch {
      dormantAppend = false;
    }
  }
  if (compatible && checkpoint && sameRevision(checkpoint.revision, revision)) {
    try {
      const reducer = factory(checkpoint.parserState);
      return {
        kind: 'reused',
        read: materialize(reducer, checkpoint, checkpoint.revision.size - checkpoint.coveredFrom),
        checkpoint,
        readBytes: 0,
        appendFrom: null,
      };
    } catch {
      return yield* scanForwardSession(
        file,
        source,
        sessionId,
        factory,
        undefined,
        readRange,
        parserKey,
        maxReadBytes,
        work,
      );
    }
  }

  const savedAnchor =
    compatible && checkpoint
      ? readRange(file, checkpoint.contentAnchor.start, checkpoint.contentAnchor.bytes.length, revision)
      : null;
  const anchorMatches = checkpoint && savedAnchor?.equals(checkpoint.contentAnchor.bytes) === true;
  let kind: 'reset' | 'appended' = 'reset';
  let start = Math.max(0, revision.size - Math.max(0, Math.floor(maxReadBytes)));
  let coveredFrom = start;
  let discardUntilNewline = start > 0;
  let resumed: ForwardSessionReducer<State> | null = null;
  if (compatible && checkpoint && revision.size > checkpoint.revision.size && anchorMatches) {
    try {
      resumed = factory(checkpoint.parserState);
      kind = 'appended';
      start = checkpoint.appliedThrough;
      coveredFrom = checkpoint.coveredFrom;
      discardUntilNewline = checkpoint.discardUntilNewline;
      if (dormantAppend) {
        start = Math.max(checkpoint.appliedThrough, revision.size - maxReadBytes);
        coveredFrom = start;
        discardUntilNewline = start > 0;
      }
    } catch {
      // A checkpoint that the reducer refuses leaves the read at the start of its tail.
    }
  }
  let serviceTier: string | null = null;
  if (work.beforeStart && start > 0 && (!resumed || dormantAppend)) {
    // A checkpoint that still waits for a newline dropped the record there, so it does not bound the search.
    const appliedThrough = resumed && !checkpoint?.discardUntilNewline ? checkpoint?.appliedThrough : undefined;
    const prior = yield* work.beforeStart(file, start, revision, readRange, work.signal, appliedThrough);
    if (prior.kind !== 'searched') {
      return { kind: prior.kind, read: null, checkpoint: null, readBytes: 0 };
    }
    serviceTier = prior.serviceTier;
  }
  if (resumed && dormantAppend) resumed.skipped?.(serviceTier);
  const reducer = resumed ?? factory(undefined, serviceTier);

  if (kind === 'appended' && checkpoint && start === checkpoint.appliedThrough && checkpoint.lineFragment.length) {
    const held = readRange(file, start, checkpoint.lineFragment.length, revision);
    if (!held?.equals(checkpoint.lineFragment)) {
      return yield* scanForwardSession(
        file,
        source,
        sessionId,
        factory,
        undefined,
        readRange,
        parserKey,
        maxReadBytes,
        work,
      );
    }
  }
  const chunkBytes = Math.max(1, Math.floor(work.chunkBytes ?? Number.MAX_SAFE_INTEGER));
  let framed: ReturnType<typeof frame> = { appliedThrough: start, lineFragment: Buffer.alloc(0), discardUntilNewline };
  let readBytes = 0;
  let skippedFragment =
    kind === 'appended' && start === checkpoint?.appliedThrough ? checkpoint.skippedFragment : Buffer.alloc(0);
  let collectingSkipped = discardUntilNewline;
  let recoveryAnchor: ContentAnchor = { start: 0, bytes: Buffer.alloc(0) };
  for (let offset = start; ;) {
    if (work.recovery && offset > 0) {
      const current = sourceRevision(file);
      if (!current || !sameRevision(current, revision)) {
        const anchorStart = Math.max(0, offset - CONTENT_ANCHOR_BYTES);
        const prior = readRange(file, anchorStart, offset - anchorStart, current ?? revision);
        if (
          !current ||
          !sameIdentity(revision, current) ||
          current.size <= revision.size ||
          !prior?.equals(recoveryAnchor.bytes)
        ) {
          return { kind: 'stale', read: null, checkpoint: null, readBytes };
        }
        revision = current;
      }
    }
    if (offset >= Math.min(revision.size, target)) break;
    if (work.signal?.aborted) {
      return { kind: 'cancelled', read: null, checkpoint: null, readBytes };
    }
    const length = Math.min(
      work.recovery ? (work.chunkBytes ?? chunkBytes) : chunkBytes,
      revision.size - offset,
      target - offset,
    );
    const body = readRange(file, offset, length, revision);
    if (!body) {
      return { kind: 'stale', read: null, checkpoint: null, readBytes };
    }
    if (collectingSkipped) {
      const newline = body.indexOf(0x0a);
      skippedFragment = Buffer.concat([
        skippedFragment ?? Buffer.alloc(0),
        newline < 0 ? body : body.subarray(0, newline),
      ]);
      collectingSkipped = newline < 0;
    }
    if (work.recovery) {
      framed = yield* frameRecovery(reducer, body, offset, work.recovery);
    } else {
      const input = framed.lineFragment.length ? Buffer.concat([framed.lineFragment, body]) : body;
      framed = frame(reducer, input, framed.appliedThrough, framed.discardUntilNewline);
    }
    offset += length;
    readBytes += length;
    if (work.recovery) {
      work.recovery.through = offset;
      work.recovery.readBytes = readBytes;
      recoveryAnchor = {
        start: Math.max(0, offset - CONTENT_ANCHOR_BYTES),
        bytes:
          body.length >= CONTENT_ANCHOR_BYTES
            ? Buffer.from(body.subarray(body.length - CONTENT_ANCHOR_BYTES))
            : Buffer.concat([recoveryAnchor.bytes, body]).subarray(-CONTENT_ANCHOR_BYTES),
      };
    }
    yield;
  }
  if (work.signal?.aborted) {
    return { kind: 'cancelled', read: null, checkpoint: null, readBytes };
  }
  if (work.recovery?.fragmentBytes) {
    const control = work.recovery;
    const end = Math.min(revision.size, target);
    yield* frameRecovery(reducer, Buffer.from('\n'), end, control);
    framed.appliedThrough = end;
  }
  if (kind === 'appended') {
    coveredFrom = Math.max(coveredFrom, revision.size - Math.max(0, Math.floor(maxReadBytes)));
  }
  const resetForWindow = reducer.trimBefore?.(firstRetainedRecordOffset(coveredFrom)) === true;
  if (kind === 'appended' && resetForWindow) {
    const reset = yield* scanForwardSession(
      file,
      source,
      sessionId,
      factory,
      undefined,
      readRange,
      parserKey,
      maxReadBytes,
      work,
    );
    return reset.read && reset.checkpoint && checkpoint && sameRevision(reset.checkpoint.revision, revision)
      ? { ...reset, appendFrom: checkpoint.revision }
      : reset;
  }
  const anchor = anchorFor(file, revision, framed.appliedThrough, readRange);
  if (!anchor) {
    return { kind: 'stale', read: null, checkpoint: null, readBytes };
  }
  const next: ForwardParserCheckpoint<State> = {
    source,
    sessionId,
    parserKey,
    fileIdentity: { dev: revision.dev, ino: revision.ino },
    revision: work.recovery?.targetRevision ?? revision,
    coveredFrom,
    skippedFragment,
    reducedFrom:
      kind === 'appended' && start === checkpoint?.appliedThrough
        ? (checkpoint.reducedFrom ?? checkpoint.coveredFrom)
        : start,
    appliedThrough: framed.appliedThrough,
    lineFragment: framed.lineFragment,
    discardUntilNewline: framed.discardUntilNewline,
    contentAnchor: anchor,
    parserState: reducer.snapshot(),
  };
  return {
    kind,
    read: materialize(reducer, next, Math.min(revision.size, target) - coveredFrom),
    checkpoint: next,
    readBytes,
    appendFrom: kind === 'appended' && checkpoint ? checkpoint.revision : null,
  };
}

export function readForwardSession<State>(
  file: string,
  source: AgentKind,
  sessionId: string,
  factory: (restored?: State, serviceTier?: string | null) => ForwardSessionReducer<State>,
  checkpoint?: ForwardParserCheckpoint<State>,
  readRange?: BackwardRangeReader,
  parserKey = '',
  maxReadBytes = DEFAULT_FORWARD_BYTES,
  work: ForwardReadOptions = {},
): IncrementalSessionResult<State> {
  const scan = scanForwardSession(
    file,
    source,
    sessionId,
    factory,
    checkpoint,
    readRange,
    parserKey,
    maxReadBytes,
    work,
  );
  let next = scan.next();
  while (!next.done) {
    next = scan.next();
  }
  return next.value;
}

export function beginForwardSessionRecovery<State>(
  file: string,
  source: AgentKind,
  sessionId: string,
  factory: () => ForwardSessionReducer<State>,
  work: ForwardReadOptions & { recovery: ForwardRecoveryControl },
): Generator<void, IncrementalSessionResult<State>> {
  return scanForwardSession(file, source, sessionId, factory, undefined, undefined, '', Number.MAX_SAFE_INTEGER, work);
}

export async function readForwardSessionAsync<State>(
  file: string,
  source: AgentKind,
  sessionId: string,
  factory: (restored?: State, serviceTier?: string | null) => ForwardSessionReducer<State>,
  checkpoint?: ForwardParserCheckpoint<State>,
  readRange?: BackwardRangeReader,
  parserKey = '',
  maxReadBytes = DEFAULT_FORWARD_BYTES,
  work: ForwardReadOptions = {},
): Promise<IncrementalSessionResult<State>> {
  const scan = scanForwardSession(file, source, sessionId, factory, checkpoint, readRange, parserKey, maxReadBytes, {
    ...work,
    chunkBytes: work.chunkBytes ?? 256 * 1024,
  });
  let next = scan.next();
  while (!next.done) {
    if (work.pause) {
      await work.pause();
    } else {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    next = scan.next();
  }
  return next.value;
}

function startHistoryCursor<State>(
  revision: FileRevision,
  source: AgentKind,
  sessionId: string,
  adapterState: State,
  exportLimits?: ExportReadLimits,
): SourceHistoryCursor<State> {
  return {
    source,
    ...(exportLimits ? { exportLimits: { ...exportLimits } } : {}),
    sessionId,
    revision,
    end: revision.size,
    fragment: Buffer.alloc(0),
    pageEnd: revision.size,
    heldRecords: [],
    adapterState: cloneParserState(adapterState),
  };
}

function initialHistoryCursor<State>(
  file: string,
  sessionId: string,
  adapter: SemanticSourceAdapter<State>,
  exportLimits?: ExportReadLimits,
  revisionOfFile: (file: string) => FileRevision | null = revisionFor,
): { kind: 'ready'; cursor: SourceHistoryCursor<State> } | { kind: 'missing' | 'stale' } {
  const revision = revisionOfFile(file);
  if (!revision) {
    return { kind: 'missing' };
  }
  const state = adapter.initialState(file, revision);
  const confirmed = revisionOfFile(file);
  if (!confirmed) {
    return { kind: 'missing' };
  }
  if (!sameRevision(revision, confirmed)) {
    return { kind: 'stale' };
  }
  return { kind: 'ready', cursor: startHistoryCursor(revision, adapter.source, sessionId, state, exportLimits) };
}

function* scanSemanticHistoryPage<State>(
  file: string,
  sessionId: string,
  adapter: SemanticSourceAdapter<State>,
  initial: SourceHistoryCursor<State> | null,
  options: SemanticHistoryOptions = {},
  choosePageStart?: PageStartChoice<State>,
): Generator<true | void, SemanticHistoryResult<State>, void> {
  if (options.signal?.aborted) return { kind: 'cancelled', page: null, openRange: null };
  if (JSON.stringify(initial?.exportLimits) !== JSON.stringify(options.exportLimits)) initial = null;
  const revisionOfFile = options.revision ?? revisionFor;
  const started = initial ? null : initialHistoryCursor(file, sessionId, adapter, options.exportLimits, revisionOfFile);
  if (started && started.kind !== 'ready') {
    return { kind: started.kind, page: null, openRange: null };
  }
  let cursor = initial ?? (started as { kind: 'ready'; cursor: SourceHistoryCursor<State> }).cursor;
  if (cursor.source !== adapter.source || cursor.sessionId !== sessionId) {
    const reset = initialHistoryCursor(file, sessionId, adapter, options.exportLimits, revisionOfFile);
    if (reset.kind !== 'ready') {
      return { kind: reset.kind, page: null, openRange: null };
    }
    cursor = reset.cursor;
  }
  // A plain source page goes on when the file only grew. A supplied cursor proves its growth by the bytes of its
  // fragment, or by its `firstBytes` when the fragment is empty. A cursor that this read made holds no bytes yet.
  // An export and a supplied reader or revision keep the exact revision.
  const continued = cursor === initial;
  const growth =
    !options.exportLimits && !options.readRange && !options.evidenceReadRange && !options.revision
      ? growingRangeReader(
          file,
          cursor.revision,
          !continued
            ? { start: cursor.end, bytes: Buffer.alloc(0) }
            : cursor.fragment.length
              ? { start: cursor.end, bytes: Buffer.from(cursor.fragment.subarray(0, CONTENT_ANCHOR_BYTES)) }
              : (cursor.firstBytes ?? null),
          revisionOfFile,
        )
      : null;
  const current = revisionOfFile(file);
  if (!current) {
    return { kind: 'missing', page: null, openRange: null };
  }
  const stale = { kind: 'stale', page: null, openRange: null } as const;
  if (!sameRevision(current, cursor.revision)) {
    const outcome = growth?.grown(current) ?? 'cursor';
    if (outcome !== 'grown') {
      return continued && outcome !== 'unstable' ? { ...stale, reason: outcome } : stale;
    }
  }

  const limits = options.exportLimits;
  const opensTurn = limits ? undefined : adapter.opensTurn;
  const targetTurns = limits ? 1 : Math.max(1, options.targetTurns ?? 20);
  const chunkBytes = Math.max(1, Math.min(options.chunkBytes ?? 1024 * 1024, limits?.sliceBytes ?? Infinity));
  const charge = (record: BufferedHistoryRecord) =>
    Math.max(1, record.end - record.start + (record.end < cursor.revision.size ? 1 : 0));
  let heldBytes = cursor.heldRecords.reduce((total, record) => total + charge(record), 0);
  if (limits && heldBytes + cursor.fragment.length > limits.pageBytes)
    throw new ExportLimitError('page', limits.pageBytes);
  if (limits && cursor.heldRecords.some((record) => Buffer.byteLength(record.text) > limits.recordBytes))
    throw new ExportLimitError('record', limits.recordBytes);
  let held = cloneParserState(cursor.heldRecords);
  let turnStarts = 0;
  const countTurnStarts = (records: readonly BufferedHistoryRecord[]) => {
    if (!opensTurn) return;
    for (const record of records) {
      if (turnStarts >= targetTurns + 1) break;
      if (opensTurn(record)) turnStarts++;
    }
  };
  countTurnStarts(held);
  let parsedBytes = 0;
  let parseState = cloneParserState(cursor.adapterState);
  let byteCursor: BackwardLineCursor = {
    revision: cursor.revision,
    end: cursor.end,
    fragment: Buffer.from(cursor.fragment),
  };
  let parsed: SemanticParse<State> | null = null;
  let olderEvidenceExhausted = false;
  const openEvidence = (parse: SemanticParse<State>) =>
    (parse.olderEvidence ?? []).filter((claim) => !olderEvidenceExhausted || claim.rescans);
  let leadStart = -1;
  let leadStopped = false;
  const completeTurns = (parse: SemanticParse<State>) => {
    const semanticEnd = Math.min(cursor.pageEnd, parse.openRange?.start ?? cursor.pageEnd);
    return { semanticEnd, complete: parse.turns.filter((entry) => entry.end <= semanticEnd) };
  };
  // Where the lead of a page starts, and whether the read holds the turn of the newest compaction before the page.
  const leadOf = (turns: readonly number[], compactions: readonly number[]) => {
    if (adapter.leadBytes === undefined || turns.length <= targetTurns) return null;
    const pageStart = turns[turns.length - targetTurns];
    const compaction = compactions.filter((start) => start < pageStart).at(-1);
    return {
      start: pageStart - adapter.leadBytes,
      holdsCompactedTurn: compaction !== undefined && turns[0] <= compaction,
    };
  };
  // A page whose turns and lead are in the held records needs no read.
  const heldLead = cursor.heldStarts ? leadOf(cursor.heldStarts.turns, cursor.heldStarts.compactions) : null;
  let heldPage = heldLead !== null && (cursor.end <= heldLead.start || heldLead.holdsCompactedTurn);
  let recoveryBytes = 0;
  const ranges = limits ? [...(cursor.exportRanges ?? [])] : [];
  let rangeBytes = ranges.reduce((total, range) => total + range.bytes.length, 0);
  const trimRanges = (budget: number) => {
    while (ranges.length && rangeBytes > budget) rangeBytes -= ranges.shift()!.bytes.length;
  };
  if (limits) trimRanges(Math.max(0, limits.pageBytes - heldBytes - byteCursor.fragment.length));
  const captureRange: BackwardRangeReader = (source, start, length, revision) => {
    const current = revisionOfFile(source);
    if (!current || !sameRevision(current, revision)) return null;
    const pieces: Buffer[] = [];
    const end = start + length;
    for (let at = start; at < end;) {
      const cached = ranges.find((range) => range.start <= at && range.start + range.bytes.length > at);
      if (cached) {
        const stop = Math.min(end, cached.start + cached.bytes.length);
        pieces.push(cached.bytes.subarray(at - cached.start, stop - cached.start));
        at = stop;
        continue;
      }
      const stop = ranges.reduce((next, range) => (range.start > at ? Math.min(next, range.start) : next), end);
      const bytes = (options.readRange ?? readStableRange)(source, at, stop - at, revision);
      if (!bytes || bytes.length !== stop - at) return null;
      pieces.push(bytes);
      if (limits) {
        const budget = Math.max(0, limits.pageBytes - heldBytes - byteCursor.fragment.length);
        if (bytes.length <= budget) {
          trimRanges(budget - bytes.length);
          ranges.push({ start: at, bytes });
          rangeBytes += bytes.length;
        }
      }
      at = stop;
    }
    return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces, length);
  };
  const readRange = limits && !options.evidenceReadRange ? captureRange : (options.readRange ?? growth?.read);
  while (true) {
    if (options.signal?.aborted) {
      return { kind: 'cancelled', page: null, openRange: null };
    }
    let sliceBytes = chunkBytes;
    if (limits && held.length && byteCursor.end > 0 && !heldPage) {
      const used = Math.max(cursor.pageEnd - byteCursor.end, heldBytes + byteCursor.fragment.length);
      if (used + Math.min(chunkBytes, byteCursor.end) > limits.pageBytes) {
        // A page that holds its turns ends its lead before the lead passes the page limit.
        if (adapter.leadBytes !== undefined) {
          parsed ??= adapter.parse(held, parseState, cursor.pageEnd);
          leadStopped = completeTurns(parsed).complete.length > targetTurns;
        }
        // Another page reads no more than the limit has left.
        sliceBytes = limits.pageBytes - used;
        if (!leadStopped && sliceBytes <= 0) throw new ExportLimitError('page', limits.pageBytes);
      }
    }
    if (heldPage) {
      heldPage = false;
      yield;
    } else if (byteCursor.end > 0 && !leadStopped) {
      const batch = readPreviousLines(file, byteCursor, sliceBytes, readRange, limits?.recordBytes);
      if (!batch) {
        return continued && growth?.contentChanged() ? { ...stale, reason: 'content' } : stale;
      }
      if (limits && (batch.lines.some((line) => line.oversized) || batch.cursor.discardedFragment)) {
        throw new ExportLimitError('record', limits.recordBytes);
      }
      if (limits && cursor.pageEnd - batch.cursor.end > limits.pageBytes) {
        throw new ExportLimitError('page', limits.pageBytes);
      }
      const older = [...batch.lines]
        .reverse()
        .map((line): BufferedHistoryRecord => ({
          text: line.text,
          start: line.offset,
          end: line.offset + Buffer.byteLength(line.text),
        }))
        .filter((record) => limits || adapter.accepts(record))
        .map((record) => (!limits && adapter.retain ? { ...record, text: adapter.retain(record.text) } : record));
      if (older.length) {
        const olderBytes = older.reduce((total, record) => total + charge(record), 0);
        if (limits && heldBytes + olderBytes + batch.cursor.fragment.length > limits.pageBytes)
          throw new ExportLimitError('page', limits.pageBytes);
        held = [...older, ...held];
        heldBytes += olderBytes;
        parsed = null;
      }
      if (limits) trimRanges(Math.max(0, limits.pageBytes - heldBytes - batch.cursor.fragment.length));
      byteCursor = batch.cursor;
      yield;
      countTurnStarts(older);
    }

    // The scan considers a parse when relevant records first arrive, held bytes double, or it reaches the lead start
    // or byte zero.
    // Doubling limits repeated parsing while allowing an early stop at a nearby page boundary.
    const atBeginning = byteCursor.end === 0;
    if (
      parsed === null &&
      !atBeginning &&
      parsedBytes > 0 &&
      heldBytes < parsedBytes * 2 &&
      byteCursor.end > leadStart
    ) {
      continue;
    }
    // Before byte zero, a parse cannot end the scan if it finds fewer turns than the page and its guard need.
    if (parsed === null && !atBeginning && opensTurn && turnStarts < targetTurns + 1) {
      parsedBytes = heldBytes;
      continue;
    }
    const { longParse } = options;
    if (parsed === null && longParse && (held.length > longParse.records || heldBytes > longParse.bytes)) yield true;
    parsed ??= adapter.parse(held, parseState, cursor.pageEnd);
    parsedBytes = heldBytes;
    if (parsed.deferOlderEvidence && !atBeginning) {
      continue;
    }
    if (adapter.leadBytes !== undefined && !atBeginning) {
      const lead = leadOf(
        completeTurns(parsed).complete.map((entry) => entry.start),
        parsed.compactions.map((entry) => entry.start),
      );
      if (!lead) continue;
      leadStart = lead.start;
      if (byteCursor.end > leadStart && !lead.holdsCompactedTurn && !leadStopped) continue;
    }
    let remaining = openEvidence(parsed);
    if (remaining.length && adapter.scanOlderEvidence) {
      let evidenceCursor: BackwardLineCursor = {
        revision: byteCursor.revision,
        end: byteCursor.end,
        fragment: Buffer.from(byteCursor.fragment),
      };
      let evidenceState = parsed.adapterState;
      let evidenceSliceBytes = 0;
      let evidenceDeadline = performance.now() + BACKGROUND_SCAN_MILLISECONDS;
      while (remaining.length) {
        if (options.signal?.aborted) {
          return { kind: 'cancelled', page: null, openRange: null };
        }
        const exhaustible = remaining.some((claim) => !claim.rescans);
        if (evidenceCursor.end === 0) {
          const scanned = adapter.scanOlderEvidence([], remaining, evidenceState, true);
          evidenceState = scanned.adapterState;
          remaining = scanned.remaining;
          olderEvidenceExhausted ||= exhaustible;
          break;
        }
        const batch = readPreviousLines(
          file,
          evidenceCursor,
          Math.min(chunkBytes, BACKGROUND_SCAN_BYTES - evidenceSliceBytes),
          options.evidenceReadRange ?? (limits ? readRange : growth?.read),
          limits?.recordBytes ?? (adapter.acceptsEvidence ? EVIDENCE_RECORD_BYTES : undefined),
        );
        if (!batch) {
          return continued && growth?.contentChanged() ? { ...stale, reason: 'content' } : stale;
        }
        if (limits && (batch.lines.some((line) => line.oversized) || batch.cursor.discardedFragment)) {
          throw new ExportLimitError('record', limits.recordBytes);
        }
        const evidenceBytes = evidenceCursor.end - batch.cursor.end;
        recoveryBytes += evidenceBytes;
        evidenceSliceBytes += evidenceBytes;
        const records = [...batch.lines]
          .reverse()
          .map((line): BufferedHistoryRecord => ({
            text: line.text,
            start: line.offset,
            end: line.offset + Buffer.byteLength(line.text),
            ...(line.oversized ? { reduced: true } : {}),
          }))
          .filter((record) => (adapter.acceptsEvidence ?? adapter.accepts)(record))
          .map((record) => (adapter.retain ? { ...record, text: adapter.retain(record.text) } : record));
        evidenceCursor = batch.cursor;
        const scanned = adapter.scanOlderEvidence(records, remaining, evidenceState, evidenceCursor.end === 0);
        evidenceState = scanned.adapterState;
        remaining = scanned.remaining;
        if (evidenceCursor.end === 0) {
          olderEvidenceExhausted ||= exhaustible;
        }
        if (
          remaining.length === 0 ||
          evidenceSliceBytes >= BACKGROUND_SCAN_BYTES ||
          performance.now() >= evidenceDeadline
        ) {
          yield;
          evidenceSliceBytes = 0;
          evidenceDeadline = performance.now() + BACKGROUND_SCAN_MILLISECONDS;
        }
      }
      parseState = evidenceState;
      parsed = adapter.parse(held, parseState, cursor.pageEnd);
      parsedBytes = heldBytes;
      if (openEvidence(parsed).length) {
        continue;
      }
    }
    const { semanticEnd, complete } = completeTurns(parsed);
    // Read one additional complete turn before publishing a page.
    // Its records establish the older boundary, including preceding turn_context and queued associations.
    if (complete.length < targetTurns + 1 && !atBeginning) {
      continue;
    }

    const newest = complete.slice(-targetTurns);
    if (limits) {
      const ranges = [...parsed.turns, ...(parsed.unfinished ? [parsed.unfinished] : [])].sort(
        (a, b) => a.start - b.start,
      );
      for (let index = 0; index < ranges.length; index++) {
        const end = ranges[index + 1]?.start ?? cursor.pageEnd;
        if (end - ranges[index].start > limits.turnBytes) throw new ExportLimitError('turn', limits.turnBytes);
      }
    }
    const startOf = (entries: typeof complete) =>
      atBeginning && entries.length === complete.length ? 0 : (entries[0]?.start ?? semanticEnd);
    const selected = choosePageStart
      ? newest.slice(choosePageStart(newest, startOf(newest), parsed, complete.slice(0, -targetTurns)))
      : newest;
    const pageStart = startOf(selected);
    const selectedRanges = new Set(selected.map(({ start, end }) => `${start}:${end}`));
    const turns = selected.map(({ turn }) => turn);
    const compactions = parsed.compactions
      .filter((entry) => entry.start >= pageStart && entry.end <= semanticEnd)
      .map(({ compaction }) => compaction);
    // The older page also parses the records that settled its last turn.
    const settledAt = complete.filter((entry) => entry.start < pageStart).at(-1)?.settledAt ?? pageStart;
    const nextHeld = held.filter(
      (record) =>
        record.end <= pageStart ||
        record.start === pageStart ||
        (record.end <= settledAt && (!limits || adapter.accepts(record))),
    );
    const nextAdapterState = adapter.stateForOlder
      ? adapter.stateForOlder(parsed, pageStart, cursor.pageEnd)
      : parsed.adapterState;
    const hasOlder = pageStart > 0 && (byteCursor.end > 0 || nextHeld.length > 0);
    const nextOlderCursor: SourceHistoryCursor<State> | null = hasOlder
      ? {
          source: adapter.source,
          sessionId,
          revision: cursor.revision,
          end: byteCursor.end,
          fragment: Buffer.from(byteCursor.fragment),
          pageEnd: pageStart,
          heldRecords: nextHeld,
          ...(adapter.leadBytes === undefined
            ? {}
            : {
                heldStarts: {
                  turns: complete.map((entry) => entry.start).filter((start) => start < pageStart),
                  compactions: parsed.compactions.map((entry) => entry.start).filter((start) => start < pageStart),
                },
              }),
          adapterState: cloneParserState(nextAdapterState),
          ...(growth && atBeginning ? { firstBytes: growth.anchor() } : {}),
          ...(limits
            ? { exportLimits: { ...limits }, exportRanges: ranges.filter((range) => range.start < pageStart) }
            : {}),
        }
      : null;
    // Reject duplicate source ranges within the selected page.
    if (selectedRanges.size !== turns.length) {
      throw new Error('A semantic page contained a duplicate source range');
    }
    if (growth) options.heldRevision?.(growth.held());
    return {
      kind: 'page',
      page: {
        source: adapter.source,
        sessionId,
        revision: cursor.revision,
        ownedRange: { start: pageStart, end: semanticEnd },
        turns,
        compactions,
        ...(limits ? { unfinished: cursor.pageEnd === cursor.revision.size ? (parsed.unfinished ?? null) : null } : {}),
        ...(limits && atBeginning ? { firstRequestCachedTokens: parsed.firstRequestCachedTokens } : {}),
        recoveryBytes,
        nextOlderCursor,
      },
      openRange: parsed.openRange,
    };
  }
}

export function readSemanticHistoryPage<State>(
  file: string,
  sessionId: string,
  adapter: SemanticSourceAdapter<State>,
  initial: SourceHistoryCursor<State> | null,
  options: SemanticHistoryOptions = {},
): SemanticHistoryResult<State> {
  const scan = scanSemanticHistoryPage(file, sessionId, adapter, initial, options);
  let next = scan.next();
  while (!next.done) {
    next = scan.next();
  }
  return next.value;
}

export async function readSemanticHistoryPageAsync<State>(
  file: string,
  sessionId: string,
  adapter: SemanticSourceAdapter<State>,
  initial: SourceHistoryCursor<State> | null,
  options: SemanticHistoryOptions = {},
): Promise<SemanticHistoryResult<State>> {
  const scan = scanSemanticHistoryPage(file, sessionId, adapter, initial, options);
  let next = scan.next();
  while (!next.done) {
    if (options.signal?.aborted) {
      return { kind: 'cancelled', page: null, openRange: null };
    }
    if (options.pause) {
      await options.pause(next.value === true);
    } else {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    // The scan can finish its page without another check, so a cancellation during the pause ends it here.
    if (options.signal?.aborted) {
      return { kind: 'cancelled', page: null, openRange: null };
    }
    next = scan.next();
  }
  return next.value;
}

// The most older turns that a target read returns, and the complete later turns that it needs.
const TARGET_OLDER_TURNS = 10;
const TARGET_LATER_TURNS = 10;
// A target of a Claude session less than this far before the loaded turns is left to pages in order.
export const CLAUDE_TARGET_NEAR_BYTES = 32 * 1024 * 1024;

// One turn by its start time. `promptId` selects among turns that share the start. `loadedFrom` is the byte where the
// loaded turns of the caller start, in the text that the page reader reads. With `windowBytes`, the least size of a window
// read, the answer names the place of the target and no page is read.
export interface HistoryTarget {
  startedAt: number;
  promptId?: string;
  loadedFrom?: number;
  windowBytes?: number;
}

// Where a `near` target is in the file. `start` is the byte of the first record at or after its start time, and no turn is
// matched. `windowFrom` answers `windowBytes`: an estimate by bytes of where a window that grows to the newest turn starts.
// Such a window keeps a limited number of turns, so it can lack a turn after that byte. Absent when the search failed.
export interface HistoryTargetPlace {
  start: number;
  windowFrom?: number;
}

// Why a target read returns no page. `near`: the target lies close before the loaded turns, or inside them. `limit`: the
// byte limit holds too few complete turns after the target, or too few counted starts for them. `ambiguous`: several
// turns share the start. `absent`: the page holds no turn with that start, or the one turn with that start has another
// prompt.
export type HistoryTargetMiss = 'near' | 'limit' | 'ambiguous' | 'absent';

// What settles a target. `turns`: the parsed page holds at least 11 complete later turns, because the end of the window
// can cut the newest one. `end`: the read reached the end of the file at the revision that the search started from. A
// later revision can hold more records that change the target.
export type HistoryTargetSettledBy = 'turns' | 'end';

export type SemanticHistoryTargetResult<State = unknown> =
  | Exclude<SemanticHistoryResult<State>, { kind: 'page' }>
  | (Extract<SemanticHistoryResult<State>, { kind: 'page' }> & { settledBy: HistoryTargetSettledBy | null })
  | {
      kind: 'miss';
      reason: HistoryTargetMiss;
      // Present for `near` alone.
      place?: HistoryTargetPlace;
      recoveryBytes: number;
      page: null;
      openRange: null;
    };

export interface HistoryTargetLimits {
  // The time search halves its range down to `rangeBytes`. Its slices grow from `searchFirstBytes` to `searchSliceBytes`.
  rangeBytes: number;
  searchFirstBytes: number;
  searchSliceBytes: number;
  // The window after the target grows in slices of `windowSliceBytes`, up to `windowBytes`.
  windowSliceBytes: number;
  windowBytes: number;
  // The page holds as many older turns as fit in this size, at the mean turn size of the window.
  pageBytes: number;
  // A target less than this many bytes before `loadedFrom` is `near`.
  nearBytes: number;
}

export type SemanticHistoryTargetOptions = Omit<SemanticHistoryOptions, 'exportLimits' | 'targetTurns'> & {
  limits?: Partial<HistoryTargetLimits>;
};

const TARGET_LIMITS: Omit<HistoryTargetLimits, 'nearBytes'> = {
  rangeBytes: 64 * 1024,
  searchFirstBytes: 16 * 1024,
  searchSliceBytes: 256 * 1024,
  windowSliceBytes: 256 * 1024,
  windowBytes: 128 * 1024 * 1024,
  pageBytes: 16 * 1024 * 1024,
};

// The most older turns that a page returns after a window of this size with this count of turn starts.
const olderTurnsWanted = (windowBytes: number, starts: number, limits: HistoryTargetLimits) =>
  Math.min(TARGET_OLDER_TURNS, Math.floor((limits.pageBytes * Math.max(1, starts)) / Math.max(1, windowBytes)));

export interface HistoryTargetSource {
  // The time of one record, or null when the record has none or its time does not order the file.
  recordTime(record: BufferedHistoryRecord): number | null;
  // How much these records add to the count of about how many turns start in the window. The calls go through the window
  // in order, so a source can take back a start that it counted before.
  countStarts(records: readonly BufferedHistoryRecord[]): number;
  nearBytes: number;
}

// The `timestamp` of the record itself, or null for a line without one or a record of the omitted type.
export function recordTimestamp(text: string, omittedType?: string): number | null {
  if (!text.includes('"timestamp"')) return null;
  try {
    const record = JSON.parse(text) as { type?: unknown; timestamp?: unknown } | null;
    if (typeof record?.timestamp !== 'string') return null;
    if (omittedType !== undefined && record.type === omittedType) return null;
    const time = Date.parse(record.timestamp);
    return Number.isFinite(time) ? time : null;
  } catch {
    return null;
  }
}

interface ForwardRecordReader {
  // The records that the next slice completes, or null when the file changed.
  next(sliceBytes: number): BufferedHistoryRecord[] | null;
  done(): boolean;
  // Where the next record starts, or the earliest place for it while the reader skips a partial line.
  recordStart(): number;
  // Drops the bytes of an unfinished record. The reader reads no further.
  release(): void;
}

// Records that start at or after `from`, in file order. The last line can lack its newline.
function forwardRecordReader(
  from: number,
  size: number,
  read: (start: number, length: number) => Buffer | null,
): ForwardRecordReader {
  // The byte before `from` tells whether a record starts there.
  let position = Math.max(0, from - 1);
  let skipping = from > 0;
  let start = from;
  let pieces: Buffer[] = [];
  return {
    next: (sliceBytes) => {
      const length = Math.min(sliceBytes, size - position);
      const bytes = read(position, length);
      if (!bytes || bytes.length !== length) return null;
      const records: BufferedHistoryRecord[] = [];
      const finish = (piece: Buffer, end: number) => {
        if (!skipping && end > start) {
          records.push({ text: Buffer.concat([...pieces, piece]).toString('utf8'), start, end });
        }
        skipping = false;
        pieces = [];
        start = end + 1;
      };
      let at = 0;
      for (let newline = bytes.indexOf(0x0a); newline >= 0; newline = bytes.indexOf(0x0a, at)) {
        finish(bytes.subarray(at, newline), position + newline);
        at = newline + 1;
      }
      position += length;
      if (position >= size) finish(bytes.subarray(at), size);
      else if (!skipping) pieces.push(bytes.subarray(at));
      return records;
    },
    done: () => position >= size,
    recordStart: () => (skipping ? position + 1 : start),
    release: () => {
      pieces = [];
    },
  };
}

type SearchEnd = 'stale' | 'cancelled';

interface TargetSearch {
  size: number;
  time: number;
  source: HistoryTargetSource;
  limits: HistoryTargetLimits;
  read: (start: number, length: number) => Buffer | null;
  signal?: AbortSignal;
}

// The first record with a time of at least `least` that starts in the range, or null.
function* firstTimedRecord(
  search: TargetSearch,
  from: number,
  until: number,
  least: number,
): Generator<void, { start: number; end: number; time: number } | null | SearchEnd> {
  const reader = forwardRecordReader(from, search.size, search.read);
  const { searchFirstBytes, searchSliceBytes } = search.limits;
  for (let slice = searchFirstBytes; !reader.done() && reader.recordStart() < until; slice *= 2) {
    if (slice > searchFirstBytes) yield;
    if (search.signal?.aborted) return 'cancelled';
    const records = reader.next(Math.min(slice, searchSliceBytes));
    if (!records) return 'stale';
    for (const record of records) {
      if (record.start >= until) return null;
      const time = search.source.recordTime(record);
      if (time !== null && time >= least) return { start: record.start, end: record.end, time };
    }
  }
  return null;
}

// The offset of the first record at or after a time, or the end of the file when no record is that late.
// Records before `low` are earlier than the time. The first timed record at or after `high` is not.
function* findRecordAtTime(search: TargetSearch): Generator<void, number | SearchEnd> {
  let low = 0;
  let high = search.size;
  while (high - low > search.limits.rangeBytes) {
    const middle = Math.floor((low + high) / 2);
    const record = yield* firstTimedRecord(search, middle, high, -Infinity);
    if (typeof record === 'string') return record;
    if (record && record.time < search.time) low = Math.min(search.size, record.end + 1);
    else high = middle;
    yield;
  }
  const found = yield* firstTimedRecord(search, low, search.size, search.time);
  return typeof found === 'string' ? found : (found?.start ?? search.size);
}

interface TargetWindow {
  // The end of the last whole record, or of the file.
  end: number;
  // About how many turns start in the window.
  starts: number;
  // The window reached the end of the file or its byte limit.
  full: boolean;
}

// Windows of whole records from `from` on. A window grows until the count makes a page read worth its cost, to at least
// twice the bytes of the window before it, and past the end of that window. Only the byte limit leaves the end where it
// was. A window keeps no counted record. The bytes of an unfinished record stay for the next window, which counts the
// record without a second read of them.
function targetWindows(search: TargetSearch, from: number): () => Generator<void, TargetWindow | SearchEnd> {
  const { size, source, limits } = search;
  const reader = forwardRecordReader(from, size, search.read);
  let requested = 0;
  let starts = 0;
  let previousEnd = -1;
  return function* () {
    const least = requested * 2;
    // The target, its complete later turns, the closed turn that the end of the window can cut, and the open turn.
    const short = () => requested < least || starts < TARGET_LATER_TURNS + 3 || reader.recordStart() === previousEnd;
    while (!reader.done() && requested < limits.windowBytes && short()) {
      if (search.signal?.aborted) return 'cancelled';
      const length = Math.min(limits.windowSliceBytes, limits.windowBytes - requested);
      const records = reader.next(length);
      if (!records) return 'stale';
      requested += length;
      starts += source.countStarts(records);
      yield;
    }
    const full = reader.done() || requested >= limits.windowBytes;
    if (full) reader.release();
    previousEnd = reader.done() ? size : reader.recordStart();
    return { end: previousEnd, starts, full };
  };
}

function* scanSemanticHistoryTarget<State>(
  file: string,
  sessionId: string,
  adapterFor: (targetTurns: number) => SemanticSourceAdapter<State>,
  source: HistoryTargetSource,
  target: HistoryTarget,
  options: SemanticHistoryTargetOptions,
): Generator<true | void, SemanticHistoryTargetResult<State>, void> {
  const ended = (kind: 'missing' | SearchEnd) => ({ kind, page: null, openRange: null });
  if (options.signal?.aborted) return ended('cancelled');
  const revisionOfFile = options.revision ?? revisionFor;
  const revision = revisionOfFile(file);
  if (!revision) return ended('missing');
  const growth =
    !options.readRange && !options.evidenceReadRange && !options.revision
      ? growingRangeReader(file, revision, { start: 0, bytes: Buffer.alloc(0) }, revisionOfFile)
      : null;
  const readRange = growth?.read ?? options.readRange ?? readStableRange;
  let recoveryBytes = 0;
  const read = (start: number, length: number) => {
    recoveryBytes += length;
    return readRange(file, start, length, revision);
  };
  // A held revision only grows, so the largest one is the newest that the search or a page read held.
  let newest = revision;
  const hold = (held: FileRevision) => {
    if (held.size > newest.size) newest = held;
  };
  const reportHeld = () => {
    if (!growth) return;
    hold(growth.held());
    options.heldRevision?.(newest);
  };
  const miss = (reason: HistoryTargetMiss) => {
    reportHeld();
    return { kind: 'miss' as const, reason, recoveryBytes, page: null, openRange: null };
  };
  const { size } = revision;
  const limits = { ...TARGET_LIMITS, nearBytes: source.nearBytes, ...options.limits };
  const search: TargetSearch = { size, time: target.startedAt, source, limits, read, signal: options.signal };
  const offset = yield* findRecordAtTime(search);
  if (typeof offset === 'string') return ended(offset);
  if (
    target.windowBytes !== undefined ||
    (target.loadedFrom !== undefined && target.loadedFrom - offset < limits.nearBytes)
  )
    return { ...miss('near'), place: { start: offset } };
  const nextWindow = targetWindows(search, offset);
  let window = yield* nextWindow();
  let leastTurns = 1;
  while (true) {
    if (typeof window === 'string') return ended(window);
    const { end, starts, full } = window;
    // The target and the turn that the end of the window can cut make two more starts than this. A Claude count can miss
    // a start, because it reads each slice alone, so a window one start short still gets its page read.
    if (full && end < size && starts <= TARGET_LATER_TURNS) return miss('limit');
    // The anchor starts at the read position, or earlier when fewer bytes follow it.
    const anchorStart = Math.min(end, Math.max(0, size - CONTENT_ANCHOR_BYTES));
    if (!read(anchorStart, Math.min(CONTENT_ANCHOR_BYTES, size - anchorStart))) return ended('stale');
    const olderTurns = olderTurnsWanted(end - offset, starts, limits);
    const targetTurns = Math.max(leastTurns, starts + olderTurns);
    const adapter = adapterFor(targetTurns);
    const held = growth?.held() ?? revision;
    const cursor: SourceHistoryCursor<State> = {
      ...startHistoryCursor(held, adapter.source, sessionId, adapter.initialState(file, held)),
      end,
      pageEnd: end,
      ...(growth ? { firstBytes: growth.anchor() } : {}),
    };
    // The page holds its turns without their ranges, so keep the ranges of the parse that the page comes from.
    let parsed!: SemanticParse<State>;
    let short = false;
    let shared!: SemanticParse<State>['turns'];
    let matches!: SemanticParse<State>['turns'];
    // The scan can hold more older turns than the page returns, because an open turn counts as a start and a repeated read
    // asks for twice the turns. The scan itself starts the page at the oldest turn that this read returns, so that its
    // cursor starts at the older edge of the page.
    const choosePageStart: PageStartChoice<State> = (newest, start, parse, older) => {
      const atTarget = ({ turn }: (typeof newest)[number]) => turn.startedAt === target.startedAt;
      parsed = parse;
      // The early range of a later Codex turn can start before a target that only the older turns hold.
      short = start > offset || older.some(atTarget);
      shared = newest.filter(atTarget);
      // An empty prompt ID, in the target or in a turn, means that there is none.
      matches =
        target.promptId && shared.some(({ turn }) => turn.promptId)
          ? shared.filter(({ turn }) => turn.promptId === target.promptId)
          : shared;
      return matches.length === 1 ? Math.max(0, newest.indexOf(matches[0]) - olderTurns) : 0;
    };
    const result = yield* scanSemanticHistoryPage(
      file,
      sessionId,
      adapter,
      cursor,
      { ...options, targetTurns, heldRevision: hold },
      choosePageStart,
    );
    // The caller sent no cursor that a stale answer could refuse.
    if (result.kind === 'stale' && result.reason === 'cursor') return ended('stale');
    if (result.kind !== 'page') return result;
    recoveryBytes += result.page.recoveryBytes ?? 0;
    const { page } = result;
    // The count was too low, so the page can lack the target.
    if (short) {
      leastTurns = targetTurns * 2;
      continue;
    }
    const { turns, compactions, openRange } = parsed;
    const reached = matches.length === 1 ? matches[0] : shared.at(-1);
    // The parse orders the turns. The range of a later Codex turn can start before the target, at its `turn_context`.
    // Without a turn at the time, the turn that starts at `offset` is a later one.
    const later = reached ? turns.slice(turns.indexOf(reached) + 1) : turns.filter(({ start }) => start >= offset);
    // The end of the window can cut the newest turn, and an open turn can still be withdrawn.
    if (later.length <= TARGET_LATER_TURNS && end < size) {
      if (full) return miss('limit');
      window = yield* nextWindow();
      // The same end gives the same page.
      if (typeof window !== 'string' && window.end === end) return miss('limit');
      continue;
    }
    if (!shared.length) return miss('absent');
    if (matches.length !== 1) return miss(shared.length === 1 ? 'absent' : 'ambiguous');
    const [match] = matches;
    // The page ends where the next turn starts, as a page that is read in order does, and never before the target ends.
    const pageEnd = Math.max(
      match.end,
      Math.min(page.ownedRange.end, ...[...later, ...(openRange ? [openRange] : [])].map(({ start }) => start)),
    );
    const pageStart = page.ownedRange.start;
    reportHeld();
    const settledBy = later.length > TARGET_LATER_TURNS ? 'turns' : end === size && newest.size === size ? 'end' : null;
    return {
      kind: 'page',
      settledBy,
      page: {
        ...page,
        ownedRange: { start: pageStart, end: pageEnd },
        turns: page.turns.slice(0, page.turns.indexOf(match.turn) + 1),
        compactions: compactions
          .filter((entry) => entry.start >= pageStart && entry.end <= pageEnd)
          .map(({ compaction }) => compaction),
        recoveryBytes,
      },
      openRange: null,
    };
  }
}

// Reads the page whose newest turn is the target, without the turns between the target and the end of the file.
export async function readSemanticHistoryTargetAsync<State>(
  file: string,
  sessionId: string,
  // The adapter of a page read that asks for this number of turns.
  adapterFor: (targetTurns: number) => SemanticSourceAdapter<State>,
  source: HistoryTargetSource,
  target: HistoryTarget,
  options: SemanticHistoryTargetOptions = {},
): Promise<SemanticHistoryTargetResult<State>> {
  const scan = scanSemanticHistoryTarget(file, sessionId, adapterFor, source, target, options);
  const pause = options.pause ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  let next = scan.next();
  while (!next.done) {
    if (!options.signal?.aborted) await pause(next.value === true);
    if (options.signal?.aborted) return { kind: 'cancelled', page: null, openRange: null };
    next = scan.next();
  }
  return next.value;
}
