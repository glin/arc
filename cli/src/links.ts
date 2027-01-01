import { ARC_IDENTITY } from '../../extension/src/domain/identity.ts';
import { formatNamedTurnLink } from '../../extension/src/domain/session-link.ts';
import { cleanName } from '../../extension/src/domain/text.ts';
import { replyHeadline } from '../../extension/src/turncard.ts';

const LABEL_LIMIT = 80;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// A link opens only in the window that holds the calling session. ARC_WINDOW names that window.
export function selectsInvokingWindow(window: string | undefined): boolean {
  const invoking = process.env[`${ARC_IDENTITY.environmentPrefix}WINDOW`];
  return !!invoking && (window === undefined || window === invoking);
}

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
