// Tracks read state and unread counts, and fingerprints retained transcript ranges.
// `turnview.ts` re-exports these helpers for existing callers.

import * as fs from 'node:fs';
import { meterRead } from './readmeter';
import * as crypto from 'node:crypto';
import { TurnStarts } from './transcript';
import type { Compaction, Turn } from './transcript';
import { isTurnRead, newBySession, turnKey, type ReadableTurn } from './domain/read.ts';

export { canMarkRead, isTurnRead, newBySession, READ_LIMIT, turnKey } from './domain/read.ts';

// Keys parsed transcript windows by file revision, parser bounds, and workspace folders.
// Selection is excluded because it affects backward discovery only for an empty window.
export function transcriptReadCacheKey(
  revision: { size: number; mtimeMs: number },
  maxTurns: number,
  tailBytes: number,
  folders: readonly string[],
): string {
  return `${revision.size}:${revision.mtimeMs}:${maxTurns}:${tailBytes}:${folders.join('\n')}`;
}

// Finds the latest turn start per session.
// A global latest turn would incorrectly stop other sessions' running durations.
export function newestPerSession(turns: readonly { sessionId: string; startedAt: number }[]): Map<string, number> {
  const newest = new Map<string, number>();
  for (const t of turns) {
    const best = newest.get(t.sessionId);
    if (best === undefined || t.startedAt > best) {
      newest.set(t.sessionId, t.startedAt);
    }
  }
  return newest;
}

export interface CurrentSessionRecords {
  newestTurns: Map<string, Turn>;
  newestCompactions: Map<string, Compaction>;
}

// Selects each session's newest turn and compaction for prompt box context and next-turn cost.
// Worker source order does not determine the newest clock.
export function currentRecordsBySession(
  turns: readonly Turn[],
  compactions: readonly Compaction[],
): CurrentSessionRecords {
  const newestTurns = new Map<string, Turn>();
  const newestCompactions = new Map<string, Compaction>();
  const newestTurnAt = newestPerSession(turns);
  for (const turn of turns) {
    if (!newestTurns.has(turn.sessionId) && newestTurnAt.get(turn.sessionId) === turn.startedAt) {
      newestTurns.set(turn.sessionId, turn);
    }
  }
  for (const compaction of compactions) {
    const held = newestCompactions.get(compaction.sessionId);
    if (!held || compaction.at > held.at) {
      newestCompactions.set(compaction.sessionId, compaction);
    }
  }
  return { newestTurns, newestCompactions };
}

// A session's unread count. `atLeast` marks a known minimum rather than a complete count.
export interface NewCount {
  count: number;
  atLeast: boolean;
}

// Combines parsed unread counts with bounded turn-start windows and complete mapped identities.
// Window starts use the same read keys as parsed turns.
// A whole-file window gives a complete count.
// A partial window with a read turn also gives a complete count if file order follows turn timestamps.
// A partial window without a read turn gives a known minimum.
// Claude replayed turns can break timestamp order and undercount a resumed session.
// The window alone cannot detect a replay block outside its bounds.
export function newCounts(
  parsed: (ReadableTurn & { kind: string })[],
  windows: ReadonlyMap<string, TurnStarts>,
  read: Iterable<string>,
  readTo: ReadonlyMap<string, number>,
  since = 0,
  agentRead: ReadonlyMap<string, string> = new Map(),
  mappedWindows: ReadonlyMap<string, readonly (ReadableTurn & { kind: string; finished?: boolean })[]> = new Map(),
): Map<string, NewCount> {
  const readSet: ReadonlySet<string> = read instanceof Set ? read : new Set(read);
  const out = new Map<string, NewCount>();
  for (const [id, count] of newBySession(parsed, readSet, readTo, since, agentRead)) {
    const session = readerTurns(parsed, id);
    const acknowledged = session.some(
      (turn) => turn.promptId !== undefined && agentRead.get(turn.key) === turn.promptId,
    );
    const readerBoundary = session.some((turn) => isTurnRead(turn, readSet, readTo, since));
    out.set(id, { count, atLeast: acknowledged && windows.get(id)?.whole === false && !readerBoundary });
  }
  for (const [id, window] of windows) {
    // No turn starts provide no count. Do not treat an unreadable boundary as zero.
    if (!window.starts.length) {
      continue;
    }
    // Scheduled starts are removed before counting. A read turn hides older unread ones, and these are never read.
    const scheduled = new Set(window.scheduled);
    const starts = window.starts
      .filter((startedAt) => !scheduled.has(startedAt))
      .map((startedAt) => ({
        key: turnKey({ sessionId: id, startedAt }),
        sessionId: id,
        startedAt,
        kind: 'turn',
      }));
    const mapped = mappedWindows.get(id)?.filter((turn) => !scheduled.has(turn.startedAt));
    const mappedByKey = new Map(mapped?.map((turn) => [turn.key, turn]));
    const promptIds = new Set(mapped?.map((turn) => turn.promptId));
    const mappedComplete =
      mapped &&
      mapped.length === starts.length &&
      mappedByKey.size === starts.length &&
      promptIds.size === starts.length &&
      starts.every((one) => {
        const other = mappedByKey.get(one.key);
        return (
          other?.sessionId === id &&
          other.startedAt === one.startedAt &&
          other.kind === 'turn' &&
          typeof other.finished === 'boolean' &&
          typeof other.promptId === 'string' &&
          other.promptId.length > 0
        );
      });
    const session = readerTurns(parsed, id);
    if (
      out.has(id) &&
      !session.some((turn) => turn.promptId !== undefined && agentRead.get(turn.key) === turn.promptId)
    )
      continue;
    const refs: (ReadableTurn & { kind: string })[] = mappedComplete
      ? mapped.map((turn) => ({ ...turn, promptId: turn.finished ? turn.promptId : undefined }))
      : starts;
    if (out.has(id)) {
      const positions = new Map(refs.map((turn, index) => [turn.key, index]));
      for (const turn of session) {
        const held = positions.get(turn.key);
        if (held === undefined) {
          positions.set(turn.key, refs.length);
          refs.push(turn);
        } else if (refs[held].promptId !== turn.promptId) refs[held] = { ...turn, promptId: undefined };
      }
    }
    // Incomplete mappings keep timestamp evidence but cannot subtract an agent acknowledgment.
    const count = newBySession(refs, readSet, readTo, since, mappedComplete ? agentRead : new Map()).get(id) ?? 0;
    const anyRead = refs.some((r) => isTurnRead(r, readSet, readTo, since));
    out.set(id, { count, atLeast: !window.whole && !anyRead });
  }
  return out;
}

function readerTurns<T extends ReadableTurn & { kind: string }>(parsed: readonly T[], sessionId: string): T[] {
  return parsed.filter((turn) => turn.sessionId === sessionId && turn.kind === 'turn' && turn.origin !== 'scheduled');
}

// Returns newest known turn starts from parsed sessions and fallback windows.
// Session read actions use these timestamps as watermarks.
// A fallback window contributes only its newest contained start.
export function newestTurnStarts(
  parsed: { sessionId: string; startedAt: number }[],
  windows: ReadonlyMap<string, TurnStarts>,
): Map<string, number> {
  const out = newestPerSession(parsed);
  for (const [id, window] of windows) {
    if (out.has(id) || !window.starts.length) {
      continue;
    }
    out.set(id, Math.max(...window.starts));
  }
  return out;
}

const RETAINED_FINGERPRINT_CHUNK_BYTES = 64 * 1024;

// Hashes the complete retained byte range in bounded chunks.
// Changed bytes alter the digest even when path, session id, and size stay unchanged.
export function retainedRangeFingerprint(file: string, start: number, end: number): string | null {
  if (start < 0 || end < start) {
    return null;
  }
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const hash = crypto.createHash('sha256');
    hash.update(`${start}:${end}:`);
    const buffer = Buffer.allocUnsafe(Math.min(RETAINED_FINGERPRINT_CHUNK_BYTES, Math.max(1, end - start)));
    for (let position = start; position < end; position += buffer.length) {
      const length = Math.min(buffer.length, end - position);
      const read = meterRead(file, fs.readSync(fd, buffer, 0, length, position));
      if (read !== length) {
        return null;
      }
      hash.update(buffer.subarray(0, read));
    }
    return hash.digest('hex');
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
