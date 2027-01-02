import { shortenTo } from '../domain/text.ts';

export const COMMENT_ACTIONS = {
  write: 'Comment',
  writeKey: 'c',
  writeName: 'Comment. The keyboard shortcut is c',
  editor: 'Your comment',
  editorHint: 'What to send back about this',
  save: 'Save',
  cancel: 'Cancel',
  editorKeys: 'Enter saves, Shift and Enter for a new line',
  cancelKey: 'Escape gives up',
  editWord: 'Edit',
  edit: 'Edit this comment',
  deleteWord: 'Delete',
  delete: 'Delete this comment',
  moveBox: 'Move comment box',
  moveList: 'Move comment list',
  moveKeys:
    'Drag, or press the arrow keys. Shift and the left or right arrow key change the width. Shift and the up or down arrow key change the height of the text field. Home resets the place, the width, and the height.',
  markOne: 'comment on this line',
  markMany: 'comments on this line',
  offLineOne: 'comment not on any line',
  offLineMany: 'comments not on any line',
} as const;

export type CommentPart = 'prompt' | 'summary' | `answer:${number}` | `prompt:${number}` | `said:${string}`;

export interface TurnComment {
  id: string;
  sessionId: string;
  turnKey: string;
  part: CommentPart;
  quote: string;
  matchQuote?: string;
  offset?: number;
  note: string;
  headline: string;
  sessionTitle: string;
  turnAt: number;
  at: number;
}

export const COMMENT_CUT = '…';
export const COMMENT_TEXT_LIMIT = 6000;
export const NOTE_NAME_LIMIT = 60;

export function answerPart(index: number): CommentPart {
  return `answer:${Math.max(0, Math.trunc(index))}`;
}

// Commentable message ids contain one to 200 non-whitespace characters.
export function commentableMessageId(id: string | undefined): id is string {
  return !!id && /^\S{1,200}$/.test(id);
}

// Use the message id as the comment part. Activity filtering changes row positions without changing message identity.
export function saidPart(id: string): CommentPart {
  return `said:${id}`;
}

export function commentsOn(comments: readonly TurnComment[], turnKey: string, sessionId: string): TurnComment[] {
  return comments.filter((comment) => comment.turnKey === turnKey && comment.sessionId === sessionId);
}

export function commentsFor(comments: readonly TurnComment[], sessionId: string): TurnComment[] {
  return comments.filter((comment) => comment.sessionId === sessionId);
}

export function noteName(comment: { note?: string }): string {
  const words = (comment.note || '').replace(/\s+/g, ' ').trim();
  return shortenTo(words, NOTE_NAME_LIMIT, COMMENT_CUT);
}

// The heading of a comment list, which also starts the accessible name of its mark.
export function markHeading(count: number, onLine: boolean): string {
  const [one, many] = onLine
    ? [COMMENT_ACTIONS.markOne, COMMENT_ACTIONS.markMany]
    : [COMMENT_ACTIONS.offLineOne, COMMENT_ACTIONS.offLineMany];
  return `${count} ${count === 1 ? one : many}`;
}

export function markName(count: number, line: string): string {
  const words = shortenTo((line || '').replace(/\s+/g, ' ').trim(), NOTE_NAME_LIMIT, COMMENT_CUT);
  return words ? `${markHeading(count, true)}: ${words}` : markHeading(count, false);
}

export function withoutMarker(line: string): string {
  return line.replace(/^(?:[-*+] |\d+\. |#{1,6} |> )+/, '');
}

export function withoutMarkers(quote: string): string {
  return quote
    .split('\n')
    .map((line) => withoutMarker(line.replace(/^\s+/, '')))
    .join('\n');
}

export function firstCellOf(line: string): string {
  if (!line.startsWith('| ') || !line.endsWith(' |')) {
    return '';
  }
  const cells = line.slice(2, -2).split(' | ');
  return cells.length > 1 ? cells[0] : '';
}

// A saved quote past the length limit ends with the cut mark, often inside a word. A reader can also select a real one,
// so the length counts too. A cut that drops half of a surrogate pair is one character short of the limit.
export function isCutQuote(quote: string): boolean {
  return quote.endsWith(COMMENT_CUT) && quote.length >= COMMENT_TEXT_LIMIT - 1;
}

function flattened(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// The words inside the outer fence of a quote or block. A saved quote that is cut loses its closing fence.
export function fencedWords(quote: string): string | null {
  const cut = quote.endsWith(COMMENT_CUT) ? quote.slice(0, -COMMENT_CUT.length) : quote;
  const code = FENCED.exec(cut)?.[1];
  return code === undefined ? null : flattened(code);
}

// The code of a quote that is one fenced block, with its lines kept and without the fence lines and language word.
// A cut quote keeps its cut mark. A quote whose block closes before its end is not one block.
export function fencedCode(quote: string): string | null {
  const cut = quote.endsWith(COMMENT_CUT);
  const code = FENCED.exec(cut ? quote.slice(0, -COMMENT_CUT.length) : quote)?.[1];
  // Only a closing fence line, with nothing but blanks after its backticks, ends the block early.
  if (code === undefined || /^ {0,3}`{3,}[ \t]*$/m.test(code)) return null;
  return cut ? `${code}${COMMENT_CUT}` : code;
}

const FENCED = /^```[^`\n]*\n([\s\S]*?)(?:\n`{1,3})?$/;

// The comments of one turn as the popover of the comments figure lists them.
export interface CommentTurnView {
  turnKey: string;
  // The words of the turn's head: its headline, or the words for a turn without one.
  name: string;
  // The whole headline, for the hover on a name that the head cuts. Empty when the turn has none.
  headline: string;
  when: string;
  comments: { id: string; quote: string; code: boolean; text: string }[];
}

function startsIn(block: string, next: string, quote: string): boolean {
  if (!next) {
    return false;
  }
  for (let take = Math.min(block.length, quote.length); take > 0; take -= 1) {
    if (quote[take] !== ' ') {
      continue;
    }
    const from = block.length - take;
    if (from > 0 && block[from - 1] !== ' ') {
      continue;
    }
    if (!quote.startsWith(block.slice(from))) {
      continue;
    }
    const rest = quote.slice(take + 1);
    if (rest && (next.startsWith(rest) || rest.startsWith(next))) {
      return true;
    }
  }
  return false;
}

function wordCharacter(value: string | undefined): boolean {
  return !!value && /\w/.test(value);
}

// openEnd allows the match to end inside a word.
function matchingOffsets(text: string, wanted: string, openEnd = false): number[] {
  const matches: number[] = [];
  // indexOf finds an empty string at every start, so the loop would not end.
  if (!wanted) {
    return matches;
  }
  for (let from = text.indexOf(wanted); from >= 0; from = text.indexOf(wanted, from + 1)) {
    const before = text[from - 1];
    const after = text[from + wanted.length];
    if (
      (!wordCharacter(wanted[0]) || !wordCharacter(before)) &&
      (openEnd || !wordCharacter(wanted[wanted.length - 1]) || !wordCharacter(after))
    ) {
      matches.push(from);
    }
  }
  return matches;
}

// Saved offsets count a code block without its fence, after earlier blocks with theirs.
function matchInCode(blocks: readonly string[], want: string, offset: number | undefined, openEnd: boolean): number {
  const codes = blocks.map(fencedWords);
  if (offset === undefined) {
    const equal = codes.indexOf(want);
    return equal >= 0
      ? equal
      : codes.findIndex((code) => code !== null && matchingOffsets(code, want, openEnd).length > 0);
  }
  let closest = { index: -1, distance: Infinity };
  let beginning = 0;
  for (const [index, code] of codes.entries()) {
    for (const at of code === null ? [] : matchingOffsets(code, want, openEnd)) {
      const distance = Math.abs(beginning + at - offset);
      if (distance < closest.distance) {
        closest = { index, distance };
      }
    }
    beginning += flattened(blocks[index]).length + 1;
  }
  return closest.index;
}

function matchIn(
  flat: readonly string[],
  want: string,
  contains: boolean,
  offset: number | undefined,
  openEnd: boolean,
): number {
  const beginnings: number[] = [];
  let beginning = 0;
  for (const line of flat) {
    beginnings.push(beginning);
    beginning += line.length + 1;
  }
  let closest: { index: number; distance: number } | null = null;
  for (let index = 0; index < flat.length; index += 1) {
    if (flat[index] !== want) {
      continue;
    }
    if (offset === undefined) {
      return index;
    }
    const distance = Math.abs(beginnings[index] - offset);
    if (!closest || distance < closest.distance) {
      closest = { index, distance };
    }
  }
  if (closest) {
    return closest.index;
  }
  if (contains) {
    for (let index = 0; index < flat.length; index += 1) {
      for (const at of matchingOffsets(flat[index], want, openEnd)) {
        if (offset === undefined) {
          return index;
        }
        const distance = Math.abs(beginnings[index] + at - offset);
        if (!closest || distance < closest.distance) {
          closest = { index, distance };
        }
      }
    }
  }
  if (closest) {
    return closest.index;
  }
  for (let index = 0; index < flat.length; index += 1) {
    if (startsIn(flat[index], flat[index + 1] || '', want)) {
      return index;
    }
  }
  return -1;
}

// The headings over opening input. After the response one is drawn text, and a comment on it
// is stored under `summary`.
export const PROMPT_HEADINGS = ['You asked', 'Scheduled wake', 'Assigned task'] as const;

// Whether a stored quote reads as words of the prompt heading.
export function quotesPromptHeading(quote: string): boolean {
  return blockOfQuote(PROMPT_HEADINGS, quote) >= 0;
}

export function blockOfQuote(blocks: readonly string[], quote: string, offset?: number): number {
  const cut = quote.endsWith(COMMENT_CUT) ? quote.slice(0, -COMMENT_CUT.length) : quote;
  const want = flattened(cut);
  if (!want) {
    return -1;
  }
  const openEnd = isCutQuote(quote);
  const code = fencedWords(quote);
  const inCode = code ? matchInCode(blocks, code, offset, openEnd) : -1;
  if (inCode >= 0) {
    return inCode;
  }
  const flat = blocks.map(flattened);
  const found = matchIn(flat, want, true, offset, openEnd);
  if (found >= 0) {
    return found;
  }
  const bare = flattened(withoutMarkers(cut));
  if (bare !== want) {
    const stripped = matchIn(flat, bare, false, offset, openEnd);
    if (stripped >= 0) {
      return stripped;
    }
  }
  // The cut removes the closing bar of a table row.
  const cell = firstCellOf(openEnd ? `${want} |` : want);
  return cell ? flat.indexOf(cell) : -1;
}

export function quoteSpan(
  text: string,
  quote: string,
  offset?: number,
  openEnd = false,
): { from: number; to: number } | null {
  const matches = matchingOffsets(text, quote, openEnd);
  if (matches.length) {
    const from =
      offset === undefined
        ? matches[0]
        : matches.reduce((best, candidate) =>
            Math.abs(candidate - offset) < Math.abs(best - offset) ? candidate : best,
          );
    return { from, to: from + quote.length };
  }
  for (let take = Math.min(text.length, quote.length); take > 0; take -= 1) {
    if (quote[take] !== ' ') {
      continue;
    }
    const from = text.length - take;
    if (from > 0 && text[from - 1] !== ' ') {
      continue;
    }
    if (quote.startsWith(text.slice(from))) {
      return { from, to: text.length };
    }
  }
  return null;
}
