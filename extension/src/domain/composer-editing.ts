import { editingModifier, isMac, keyText, primaryModifier, type KeyPress } from './keys.ts';

// Shared wording for sending and inserting a new line.
export const SEND_HINT = 'Enter sends, Shift and Enter for a new line';

export interface HistoryPress {
  at: number;
  take: boolean;
}

export interface PromptToken {
  prefix: '/' | '$';
  typed: string;
  start: number;
  end: number;
}

export interface PathToken {
  typed: string;
  start: number;
  end: number;
}

export const UNDO_GAP = 500;
export const UNDO_DEPTH = 200;
export const PATH_COMPLETION_DEBOUNCE_MS = 150;

export interface TextEdit {
  kind: string;
  at: number;
  tip: number;
  removed: string;
  added: string;
  solo: boolean;
  ends: boolean;
}

export interface UndoStep {
  text: string;
  start: number;
  end: number;
  edit: TextEdit;
}

export interface UndoStack {
  done: UndoStep[];
  undone: UndoStep[];
  at: number;
}

export function textEdit(before: string, after: string, caret: number): TextEdit {
  const max = Math.min(before.length, after.length);
  let head = 0;
  while (head < max && before.charCodeAt(head) === after.charCodeAt(head)) {
    head += 1;
  }
  let tail = 0;
  while (
    tail < max - head &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  ) {
    tail += 1;
  }
  const removed = before.slice(head, before.length - tail);
  const added = after.slice(head, after.length - tail);
  let kind = 'other';
  if (added && !removed) {
    kind = 'insert';
  } else if (removed && !added) {
    kind = 'delete';
  }
  const from = kind === 'insert' ? caret - added.length : kind === 'delete' ? caret : -1;
  const at =
    from >= 0 &&
    from <= before.length &&
    from !== head &&
    before.slice(0, from) + added + before.slice(from + removed.length) === after
      ? from
      : head;
  const one = kind === 'insert' ? added : removed;
  const single = Array.from(one).length === 1;
  return {
    kind,
    at,
    tip: kind === 'insert' ? at + added.length : at,
    removed,
    added,
    solo: !single,
    ends: !single || /\s/.test(one),
  };
}

export function undoJoins(last: TextEdit | null | undefined, edit: TextEdit, gap: number): boolean {
  if (!last || gap > UNDO_GAP || edit.kind === 'other' || last.kind !== edit.kind) {
    return false;
  }
  if (last.ends || edit.solo) {
    return false;
  }
  if (edit.kind === 'insert') {
    return edit.at === last.tip;
  }
  return edit.at === last.tip || edit.at + edit.removed.length === last.tip;
}

export function undoStart(text: string, start: number, end: number): UndoStack {
  const edit = { kind: 'other', at: 0, tip: 0, removed: '', added: '', solo: true, ends: true };
  return { done: [{ text, start, end, edit }], undone: [], at: 0 };
}

export function undoRecord(stack: UndoStack, text: string, start: number, end: number, now: number): void {
  const last = stack.done[stack.done.length - 1];
  if (last?.text === text) {
    return;
  }
  const edit = textEdit(last?.text ?? '', text, start);
  const step = { text, start, end, edit };
  stack.undone.length = 0;
  if (undoJoins(last?.edit, edit, now - stack.at)) {
    stack.done[stack.done.length - 1] = step;
  } else {
    stack.done.push(step);
    if (stack.done.length > UNDO_DEPTH) {
      stack.done.shift();
    }
  }
  stack.at = now;
}

export function undoBreak(stack: UndoStack): void {
  stack.at = 0;
}

export function undoTake(stack: UndoStack, back: boolean): UndoStep | null {
  if (back) {
    if (stack.done.length < 2) {
      return null;
    }
    stack.undone.push(stack.done.pop()!);
  } else {
    const step = stack.undone.pop();
    if (!step) {
      return null;
    }
    stack.done.push(step);
  }
  stack.at = 0;
  return stack.done[stack.done.length - 1] ?? null;
}

// A Mac redoes with Shift and Z alone. Elsewhere Y redoes too.
export function undoIntent(event: KeyPress | null, platform: string): '' | 'undo' | 'redo' {
  if (!event || !editingModifier(event, platform) || event.altKey) {
    return '';
  }
  const key = event.key.toLowerCase();
  if (key === 'z') {
    return event.shiftKey ? 'redo' : 'undo';
  }
  if (key === 'y' && !event.shiftKey && !isMac(platform)) {
    return 'redo';
  }
  return '';
}

export function lineRange(text: string, caret: number, cut: boolean): { start: number; end: number } {
  const start = caret === 0 ? 0 : text.lastIndexOf('\n', caret - 1) + 1;
  const stop = text.indexOf('\n', caret);
  if (stop !== -1) {
    return { start, end: stop + 1 };
  }
  return { start: cut && start !== 0 ? start - 1 : start, end: text.length };
}

export function lineIntent(event: KeyPress | null, platform: string): '' | 'cut' | 'copy' {
  if (!event || !editingModifier(event, platform) || event.altKey || event.shiftKey) {
    return '';
  }
  const key = event.key.toLowerCase();
  if (key === 'x') {
    return 'cut';
  }
  if (key === 'c') {
    return 'copy';
  }
  return '';
}

export function historyPress(
  count: number,
  at: number,
  back: boolean,
  caret: number,
  selecting: boolean,
): HistoryPress {
  if (selecting) {
    return { at, take: false };
  }
  if (at > 0) {
    if (back) {
      return { at: Math.min(at + 1, count), take: true };
    }
    return { at: at - 1, take: true };
  }
  if (!back || count < 1 || caret > 0) {
    return { at, take: false };
  }
  return { at: 1, take: true };
}

// Every character that ends a line for `.` in a pattern. Refusing all of them before the
// match leaves `.*` nothing to stop on, so a long run of spaces cannot make the match slow.
// `clearRequest` in composerview.ts applies the same gate to Codex `/new` and imports this
// constant rather than keeping a second copy.
export const LINE_BREAK = /[\r\n\u2028\u2029]/;

// Codex app-server runs no slash commands, so a typed `/rename` renames the session through
// the same request as the rail's rename control. The name is the trimmed rest of the line, as
// for `/new`. A bare `/rename` answers an empty name, which the rename refuses with a message.
// Claude answers null, because the Claude CLI runs `/rename` itself.
//
// The host and the webview Composer both call this one function, so a typed `/rename` reaches
// the model as a prompt only when neither side recognizes it as the native control.
export function renameRequest(agent: string, text: string): string | null {
  const trimmed = text.trim();
  if (agent !== 'codex' || LINE_BREAK.test(trimmed)) {
    return null;
  }
  const matched = /^\/rename(?:[ \t]+(.*))?$/i.exec(trimmed);
  return matched ? (matched[1] ?? '').trim() : null;
}

// `/remote-control` and its `/rc` alias toggle Remote Control. The host sends the toggle as a request to the agent's
// process, so neither form reaches the model. `toggle` is the bare command, ignoring case and surrounding whitespace.
// `arguments` is any other text after the name, including a line break, and the host refuses it.
// Qualified names such as `/plugin:rc` and paths such as `/rc/file` stay prompt text.
//
// The host and the webview Composer both call this one function, as for `renameRequest`.
export function remoteControlRequest(agent: string, text: string): 'toggle' | 'arguments' | null {
  const trimmed = text.trim();
  if (agent !== 'claude' && agent !== 'codex') return null;
  const matched = /^\/(?:remote-control|rc)(?=\s|$)/i.exec(trimmed);
  if (!matched) return null;
  return matched[0].length === trimmed.length ? 'toggle' : 'arguments';
}

// `/fast` turns Fast on or off for the session's next turns. `toggle` is the bare command, ignoring case and
// surrounding whitespace. `arguments` is any other text after the name, including a line break, and the host refuses it.
// Paths such as `/fast/file` and longer names such as `/faster` stay prompt text. Codex's native `$fast`
// skill form never matches.
export function fastRequest(agent: string, text: string): 'toggle' | 'arguments' | null {
  const trimmed = text.trim();
  if (agent !== 'codex' && agent !== 'claude') return null;
  const matched = /^\/fast(?=\s|$)/i.exec(trimmed);
  if (!matched) return null;
  return matched[0].length === trimmed.length ? 'toggle' : 'arguments';
}

export function promptToken(agent: string, text: string, caret: number): PromptToken | null {
  const at = Math.max(0, Math.min(caret, text.length));
  let start = at;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
  }
  let end = at;
  while (end < text.length && !/\s/.test(text[end])) {
    end += 1;
  }
  const prefix = text[start];
  if (prefix !== '/' && (prefix !== '$' || agent !== 'codex')) {
    return null;
  }
  return { prefix, typed: text.slice(start + 1, end), start, end };
}

// A path is completed only at the end of the word the reader is writing. Quotes keep a
// path with spaces together, but are deliberately left outside the replacement range.
export function pathToken(text: string, caret: number): PathToken | null {
  const at = Math.max(0, Math.min(caret, text.length));
  for (const quote of ['"', "'", '`']) {
    const closing = text[at - 1] === quote ? at - 1 : at;
    const opening = text.lastIndexOf(quote, closing - 1);
    if (opening >= 0 && (opening === 0 || /\s/.test(text[opening - 1]))) {
      const paired = text.indexOf(quote, opening + 1);
      const end = paired === -1 ? at : paired;
      if ((paired === -1 || at === paired || at === paired + 1) && end >= opening + 1) {
        const typed = text.slice(opening + 1, end);
        const rooted = /^(~[\\/]|\.[\\/]|\.\.[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(typed);
        if (typed && (rooted || /[\\/]/.test(typed))) {
          return { typed, start: opening + 1, end };
        }
      }
    }
  }
  let start = at;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
  }
  let end = at;
  while (end < text.length && !/\s/.test(text[end])) {
    end += 1;
  }
  if (at !== end) {
    return null;
  }
  const typed = text.slice(start, end);
  if (!typed) {
    return null;
  }
  const rooted = /^(~[\\/]|\.[\\/]|\.\.[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(typed);
  return rooted || /[\\/]/.test(typed) ? { typed, start, end } : null;
}

export function matchCommandNames(names: readonly string[], typed: string): string[] {
  const needle = typed.trim().toLowerCase();
  if (!needle) {
    return [...names];
  }
  const starts: string[] = [];
  const contains: string[] = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    if (lower.startsWith(needle)) {
      starts.push(name);
    } else if (lower.includes(needle)) {
      contains.push(name);
    }
  }
  return [...starts, ...contains];
}

// The entries whose name, or second name, matches. Each entry appears once, at its best match.
export function matchPromptEntries<T>(
  entries: readonly T[],
  typed: string,
  names: (entry: T) => readonly (string | undefined)[],
): T[] {
  const byName = new Map<string, T>();
  for (const entry of entries) {
    for (const name of names(entry)) if (name !== undefined) byName.set(name, entry);
  }
  return [...new Set(matchCommandNames([...byName.keys()], typed).map((name) => byName.get(name)!))];
}

export function sendChordLabel(platform: string): string {
  return keyText('Ctrl and Enter', platform);
}

export function sendChordKeyshortcut(platform: string): string {
  return isMac(platform) ? 'Meta+Enter' : 'Control+Enter';
}

// What the send control adds to its spoken name. The host view words the rest of that name,
// but it has no browser to ask for a platform, so this one sentence is worded here.
export function sendChordSentence(platform: string): string {
  return `${sendChordLabel(platform)} sends from anywhere in the panel.`;
}

export function isSendChord(event: KeyPress | null, platform: string): boolean {
  if (!event || event.key !== 'Enter' || event.altKey || event.shiftKey) {
    return false;
  }
  return primaryModifier(event, platform);
}
