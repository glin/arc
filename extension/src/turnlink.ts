// The Markdown link to a turn.
// Copy Turn Link and the command line both make it here, with one destination and one label rule.
import { formatNamedTurnLink } from './domain/session-link.ts';
import { cleanName } from './domain/text.ts';
import { turnDelegationText } from './domain/turn-status.ts';
import type { Turn } from './transcript.ts';
import { replyHeadline } from './turncard.ts';

const LABEL_LIMIT = 80;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function cutLabel(line: string): string {
  if (line.length <= LABEL_LIMIT) return line;
  const space = line.lastIndexOf(' ', LABEL_LIMIT);
  if (space > 0) return line.slice(0, space);
  let end = 0;
  for (const { index, segment } of graphemes.segment(line)) {
    if (index + segment.length > LABEL_LIMIT) break;
    end = index + segment.length;
  }
  return line.slice(0, end);
}

// A label is one visible line, so control and invisible characters leave it and each run of white space becomes a space.
const labelOf = (line: string) => cutLabel(cleanName(line, Infinity));

// The Markdown link to a turn, or null when the turn has no prompt ID or no recorded start.
export function turnLink(
  sessionId: string,
  turn: { startedAt: number; promptId: string | null; prompt: string; summary: string },
): string | null {
  if (!turn.promptId) return null;
  const label =
    labelOf(replyHeadline(turn.summary)) ||
    turn.prompt
      .split(/\r\n|[\r\n]/)
      .map(labelOf)
      .find(Boolean) ||
    'Turn';
  return formatNamedTurnLink(label, sessionId, { startedAt: turn.startedAt, promptId: turn.promptId });
}

// The link to a turn read from its session file. A running Codex turn can hold an answer before it has a summary.
export function recordedTurnLink(
  turn: Pick<Turn, 'sessionId' | 'startedAt' | 'promptId' | 'prompt' | 'delegation' | 'summary' | 'answers'>,
): string | null {
  const answer = turn.answers.filter((one) => !one.notResponse && one.text).at(-1);
  return turnLink(turn.sessionId, {
    startedAt: turn.startedAt,
    promptId: turn.promptId,
    prompt: turn.prompt || turnDelegationText(turn),
    summary: turn.summary || answer?.text || '',
  });
}
