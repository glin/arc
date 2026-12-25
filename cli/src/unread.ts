import { open } from 'node:fs/promises';
import { createCodexSessionReducer, openingRecordOf } from '../../extension/src/codex.ts';
import {
  COMPRESSED_BODY_BYTES,
  COMPRESSED_RECORD_BYTES,
  COMPRESSED_REDUCE_ABOVE,
  COMPRESSED_ROLLOUT_NAME,
  isCompressedRollout,
  streamCompressedRollout,
} from '../../extension/src/compressedrollouts.ts';
import { isTurnCardRead, turnKey } from '../../extension/src/domain/read.ts';
import { statusOf, turnDelegationText } from '../../extension/src/domain/turn-status.ts';
import {
  ForwardRecoveryLimit,
  frameRecovery,
  type ForwardRecoveryControl,
  type ForwardSessionReducer,
} from '../../extension/src/history.ts';
import type { ParserLine } from '../../extension/src/parserstate.ts';
import type { SessionUnreadSnapshot } from '../../extension/src/sessionrequests.ts';
import {
  claudeSessionReadOpening,
  exactFileRevision,
  sessionReadOpeningError,
} from '../../extension/src/sessionreads.ts';
import {
  createClaudeSessionReducer,
  folderMatcher,
  responseAnswerIndex,
  revisionOf,
  type Turn,
} from '../../extension/src/transcript.ts';
import { newestPerSession } from '../../extension/src/turnread.ts';

interface UnreadTurn {
  startedAt: number;
  status: Exclude<ReturnType<typeof statusOf>, 'running'>;
  prompt: string;
  responses: string[];
}

function responsesOf(turn: Turn): string[] {
  const final = responseAnswerIndex(turn);
  const responses = turn.answers.flatMap((answer, index) =>
    index === final || answer.notResponse || !answer.text ? [] : [answer.text],
  );
  if (turn.summary) responses.push(turn.summary);
  return responses;
}

export async function readUnread(snapshot: SessionUnreadSnapshot) {
  const { source, roots } = snapshot;
  const { file, sessionId } = source;
  // The window admitted this session. The command checks that its recorded folder still lies in the window's roots.
  const inFolders = folderMatcher(roots);
  const compressed = source.agent === 'codex' && isCompressedRollout(file);
  const handle = await open(file, 'r').catch((error: NodeJS.ErrnoException) => {
    throw new Error(`Cannot open the session file (${error.code ?? 'read failed'}). Check file access and retry.`);
  });
  const readError = 'Cannot read the session file. Check file access and retry.';
  try {
    const opened = await handle.stat({ bigint: true }).catch(() => {
      throw new Error(readError);
    });
    const stat = revisionOf(opened);
    if (!opened.isFile() || stat.dev !== source.dev || stat.ino !== source.ino)
      throw new Error('The session file was replaced. Retry after session discovery.');
    if (stat.size < 0) throw new Error('The session file is too large to read.');
    if (stat.size < source.size) throw new Error('The session file was truncated. Retry the command.');

    const options = { maxTurns: Number.MAX_SAFE_INTEGER };
    let reducer: ForwardSessionReducer<unknown> | null =
      source.agent === 'claude'
        ? createClaudeSessionReducer(sessionId, { ...options, childTranscript: source.childTranscript === true })
        : null;
    let qualified = false;
    const control: ForwardRecoveryControl = {
      through: 0,
      readBytes: 0,
      retainedCharge: 0,
      retainedLimit: Infinity,
      recordLimit: COMPRESSED_RECORD_BYTES,
      reduceAbove: compressed ? COMPRESSED_REDUCE_ABOVE : COMPRESSED_RECORD_BYTES,
      fragments: [],
      fragmentBytes: 0,
      accepts(line) {
        if (!qualified) {
          if (source.agent === 'codex') {
            const opening = openingRecordOf(line);
            if (!opening) throw new Error('The session opening is unavailable. Retry the command.');
            if (compressed) opening.sessionId ??= COMPRESSED_ROLLOUT_NAME.exec(file)?.[1] ?? null;
            const error = sessionReadOpeningError(source, opening, inFolders);
            if (error) throw new Error(error);
            reducer = createCodexSessionReducer(sessionId, options, opening);
            qualified = true;
          } else {
            const opening = claudeSessionReadOpening(line, source);
            if (opening) {
              const error = sessionReadOpeningError(source, opening, inFolders);
              if (error) throw new Error(error);
              qualified = true;
            }
          }
        }
        return true;
      },
    };
    const framed = {
      pushLine: (line: string | ParserLine) => reducer!.pushLine(line),
    };
    let offset = 0;
    const consume = (chunk: Buffer) => {
      try {
        for (const _ of frameRecovery(framed, chunk, offset, control)) {
          /* Finish the current record. */
        }
      } catch (error) {
        if (error instanceof ForwardRecoveryLimit)
          throw new Error('A session record exceeds the 16 MiB limit after reduction.', { cause: error });
        throw error;
      }
      offset += chunk.length;
    };

    if (compressed) {
      if (stat.size === 0) throw new Error('The compressed session file is incomplete. Retry the command.');
      let parseFailure: unknown;
      const result = await streamCompressedRollout(
        file,
        (chunk) => {
          try {
            if (offset + chunk.length > COMPRESSED_BODY_BYTES)
              throw new Error('The compressed session exceeds the 512 MiB decoded size limit.');
            consume(chunk);
          } catch (error) {
            parseFailure = error;
            throw error;
          }
        },
        { opened: { handle, stat } },
      );
      // oxlint-disable-next-line typescript/only-throw-error -- Rethrows the caught value unchanged.
      if (parseFailure) throw parseFailure;
      if (result.kind === 'unsupported')
        throw new Error('This runtime cannot decode compressed sessions. Run the Arc launcher from an updated editor.');
      if (result.kind === 'stale') throw new Error('The compressed session file changed. Retry the command.');
      if (result.kind === 'missing') throw new Error(readError);
      if (result.kind !== 'decoded' || !result.complete)
        throw new Error('The compressed session file is incomplete or damaged. Retry the command.');
    } else {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      while (offset < stat.size) {
        const length = Math.min(buffer.length, stat.size - offset);
        const { bytesRead } = await handle.read(buffer, 0, length, offset).catch(() => {
          throw new Error(readError);
        });
        if (!bytesRead) throw new Error('The session file was truncated. Retry the command.');
        consume(buffer.subarray(0, bytesRead));
      }
    }

    if (control.fragmentBytes) consume(Buffer.from('\n'));
    if (!qualified || !reducer) throw new Error('The session opening is unavailable. Retry the command.');
    const parsed = reducer.finish(offset).turns;
    const key = (startedAt: number) => turnKey({ sessionId, startedAt });
    const read = new Set(snapshot.read.map(key));
    const readTo = new Map<string, number>();
    if (snapshot.readTo !== undefined) readTo.set(sessionId, snapshot.readTo);
    const agentRead = new Map<string, string>();
    const sameRevision = exactFileRevision(opened, stat) === snapshot.revision;
    if (sameRevision) for (const [startedAt, promptId] of snapshot.agentRead) agentRead.set(key(startedAt), promptId);
    const turns: UnreadTurn[] = [];
    const now = Date.now();
    const newest = newestPerSession(parsed).get(sessionId);
    const stoppedAt = sameRevision ? snapshot.stoppedAt : undefined;
    for (const turn of parsed) {
      const latest = turn.startedAt === newest;
      const status = statusOf(
        latest && stoppedAt !== undefined && stoppedAt >= turn.startedAt
          ? { ...turn, processEndedAt: turn.processEndedAt ?? stoppedAt }
          : turn,
        latest,
        now,
      );
      const { startedAt, promptId, origin } = turn;
      if (
        status === 'running' ||
        isTurnCardRead(
          { sessionId, startedAt, promptId, origin, key: key(startedAt) },
          read,
          readTo,
          snapshot.since,
          agentRead,
        )
      )
        continue;
      turns.push({
        startedAt,
        status,
        prompt: turn.prompt || turnDelegationText(turn),
        responses: responsesOf(turn),
      });
    }
    turns.sort((a, b) => a.startedAt - b.startedAt);
    return {
      turnCount: turns.length,
      responseCount: turns.reduce((count, turn) => count + turn.responses.length, 0),
      sessionId,
      turns,
    };
  } finally {
    await handle.close();
  }
}
