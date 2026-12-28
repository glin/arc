import {
  readSessionWork,
  sessionOutcomeOf,
  type SessionFile,
  type SessionMeta,
  type SessionRead,
  type TurnOutcome,
} from './transcript';
import {
  childWriteKey,
  claudeChildWriteIndex,
  liveOpenChildren,
  openChildCounts,
  outcomeWithWiderChildren,
  sessionStatusOf,
} from './turnrail';
import { TURN_QUIET_MS } from './domain/turn-status';
import type { SessionRailFacts } from './projectspend';
import type { ClaudeChildSessionFile, ClaudeChildSessionReference } from './transcript';

export { carriedSubagentCount } from './turncard';

// Cache positive and absent work timestamps at the child's exact file version.
export class ClaudeChildWorkCache {
  private entries = new Map<string, { version: string; at: number | undefined }>();

  read(file: string, version: string, reader = readSessionWork): number | undefined {
    const held = this.entries.get(file);
    if (held?.version === version) return held.at;
    const at = reader(file) ?? undefined;
    this.entries.set(file, { version, at });
    return at;
  }

  forgetOther(file: string, version: string): void {
    const held = this.entries.get(file);
    if (held && held.version !== version) this.entries.delete(file);
  }

  retain(files: ReadonlySet<string>): void {
    for (const file of this.entries.keys()) {
      if (!files.has(file)) this.entries.delete(file);
    }
  }
}

// Combine accepted tail, lifetime, and parsed reads without reopening their files.
export function outcomesFor(
  sessions: readonly SessionFile[],
  lifetime: Readonly<Record<string, SessionRailFacts>>,
  parsedFor: (file: string) => SessionRead | undefined,
  metaFor: (session: SessionFile) => Pick<SessionMeta, 'outcome' | 'backgroundCommands'>,
): Map<string, TurnOutcome | null> {
  return new Map(
    sessions.map((session) => {
      const parsed = parsedFor(session.file);
      const meta = metaFor(session);
      return [
        session.sessionId,
        outcomeWithWiderChildren(
          meta.outcome ?? null,
          lifetime[session.sessionId]?.outcome ?? null,
          parsed ? sessionOutcomeOf(parsed) : null,
          meta.backgroundCommands,
        ),
      ];
    }),
  );
}

// Resolve child writes only when an outcome needs them. Dispatched sessions use separate status evidence.
// A child with no write time in the discovery index takes its write time from `unlistedAt`.
// `checkFile` records the current write time.
// `skipFile` receives the file of each closed child whose indexed write is past the quiet limit.
export function liveTimelineChildren(
  outcomes: ReadonlyMap<string, TurnOutcome | null>,
  children: readonly ClaudeChildSessionFile[],
  references: readonly ClaudeChildSessionReference[],
  statWrites: ReadonlyMap<string, number>,
  hostExitedAt: ReadonlyMap<string, number>,
  now: number,
  workAt: (file: string) => number | undefined = () => undefined,
  unlistedAt: (session: string, child: string) => number | undefined = () => undefined,
  noteExpiry?: (at: number) => void,
  checkFile: (file: string) => void = () => {},
  skipFile: (file: string) => void = () => {},
): Map<string, string[]> {
  let index: Map<string, number> | null = null;
  const writtenAt = (session: string, child: string): number | undefined => {
    index ??= claudeChildWriteIndex(
      children,
      references.flatMap((reference) => (reference.kind === 'dispatch' ? [] : [reference])),
      statWrites,
    );
    return index.get(childWriteKey(session, child)) ?? unlistedAt(session, child);
  };
  let files: Map<string, string> | null = null;
  let checkedIndex: Map<string, number> | null = null;
  const childWorkAt = (session: string, child: string): number | undefined => {
    files ??= new Map([
      ...children.map((child) => [childWriteKey(child.parentSessionId, child.sessionId), child.file] as const),
      ...references
        .filter((reference) => reference.kind !== 'dispatch')
        .map((reference) => [childWriteKey(reference.parentSessionId, reference.sessionId), reference.file] as const),
    ]);
    const key = childWriteKey(session, child);
    const file = files.get(key);
    if (file === undefined) return undefined;
    if (!checkedIndex) {
      const childFiles = files;
      liveOpenChildren(
        outcomes,
        () => undefined,
        hostExitedAt,
        now,
        (session, child) => {
          const file = childFiles.get(childWriteKey(session, child));
          if (file !== undefined) checkFile(file);
          return undefined;
        },
      );
      checkedIndex = index = claudeChildWriteIndex(
        children,
        references.flatMap((reference) => (reference.kind === 'dispatch' ? [] : [reference])),
        statWrites,
      );
    }
    const at = checkedIndex.get(key);
    if (at !== undefined && now - at > TURN_QUIET_MS) {
      skipFile(file);
      return undefined;
    }
    return workAt(file);
  };
  return liveOpenChildren(outcomes, writtenAt, hostExitedAt, now, childWorkAt, noteExpiry);
}

// Session-list status and child counts share the supplied observation clock and live child IDs.
export function timelineRailState(
  outcomes: ReadonlyMap<string, TurnOutcome | null>,
  children: ReadonlyMap<string, readonly string[]>,
  running: ReadonlySet<string>,
  waiting: ReadonlySet<string>,
  runningSince: ReadonlyMap<string, number>,
  backgroundCommands: ReadonlyMap<string, number>,
  now: number,
): { statuses: ReturnType<typeof sessionStatusOf>; openChildren: Map<string, number> } {
  const openChildren = openChildCounts(children);
  const statuses = sessionStatusOf([], running, outcomes, now, waiting, runningSince, openChildren, backgroundCommands);
  return { statuses, openChildren };
}
