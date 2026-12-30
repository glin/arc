// Reads the text that a Codex script prints or throws when Codex rejects one of its commands before launch. Codex writes
// no CommandExecution item for such a command. The text is undocumented. An error with an unknown envelope gives no
// rejection. A complete envelope with an unknown inner text gives one without a command or a reason.
import { codexShellArray } from './domain/tool-kinds';
import { shortenTo } from './domain/text';

export interface CodexRejection {
  // The command that the text quotes. A review rejection quotes none.
  command: string | null;
  reason: string | null;
}

const REJECTED_LAUNCH = 'exec_command failed: CreateProcess';
const REJECTED_FORM = `${REJECTED_LAUNCH} { message: "Rejected(`;
const SCRIPT_FAILED = 'Script failed';
const SCRIPT_ERROR = 'Script error:';
const REJECTED_END = ' }';
const RULE_VERDICT = '` rejected: ';
const REVIEW_FORM = /^This action was rejected[^\n]*\nReason: ([^\n]*)/;

// A longer error is not parsed, so its script keeps the row it has without a rejection.
const RESULT_CHARS = 256 * 1024;
const REJECTION_REASON_CHARS = 1000;
export const SCRIPT_REJECTION_LIMIT = 20;

const ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
  '0': '\0',
  '\\': '\\',
  '"': '"',
  "'": "'",
};

// Decodes the quoted Rust debug string that starts at `start`. An unterminated string or an unknown escape gives null.
function debugString(text: string, start: number): { value: string; end: number } | null {
  if (text[start] !== '"') return null;
  const parts: string[] = [];
  let from = start + 1;
  for (let at = from; at < text.length; at++) {
    if (text[at] === '"') {
      parts.push(text.slice(from, at));
      return { value: parts.join(''), end: at + 1 };
    }
    if (text[at] !== '\\') continue;
    parts.push(text.slice(from, at));
    const escape = text[++at];
    if (escape === 'u') {
      const code = /^\{([0-9a-f]{1,6})\}/i.exec(text.slice(at + 1, at + 9));
      const point = code ? parseInt(code[1], 16) : Infinity;
      if (!code || point > 0x10ffff) return null;
      parts.push(String.fromCodePoint(point));
      at += code[0].length;
    } else {
      const value = ESCAPES[escape];
      if (value === undefined) return null;
      parts.push(value);
    }
    from = at + 1;
  }
  return null;
}

// Splits the quoted argument list, which Codex joins with POSIX shell quoting on every platform.
function quotedArguments(text: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  let quote = '';
  for (let at = 0; at < text.length; at++) {
    const character = text[at];
    if (quote === "'") {
      if (character === quote) quote = '';
      else word = (word ?? '') + character;
    } else if (character === '\\' && (!quote || /["\\$`\n]/.test(text[at + 1] ?? ''))) {
      if (at + 1 >= text.length) return null;
      word = (word ?? '') + text[++at];
    } else if (quote) {
      if (character === quote) quote = '';
      else word = (word ?? '') + character;
    } else if (character === '"' || character === "'") {
      quote = character;
      word ??= '';
    } else if (/\s/.test(character)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      word = (word ?? '') + character;
    }
  }
  if (quote) return null;
  if (word !== null) words.push(word);
  return words;
}

// The script that a shell runs, or the text as it is when no known shell runs it.
function launchedCommand(quoted: string): string | null {
  const words = quotedArguments(quoted);
  const unwrapped = words && codexShellArray(words);
  const command = words && unwrapped !== null && unwrapped !== words.join(' ') ? unwrapped : quoted;
  return command.trim() ? command : null;
}

function boundedReason(text: string): string | null {
  return shortenTo(text.trim(), REJECTION_REASON_CHARS, '...') || null;
}

// Returns null unless the whole text is one complete rejection. A rejection whose inner text has an unknown form keeps
// neither a command nor a reason.
function rejectionOf(text: string): CodexRejection | null {
  if (text.length > RESULT_CHARS || !text.startsWith(REJECTED_FORM)) return null;
  const message = debugString(text, REJECTED_FORM.indexOf('"'));
  if (!message || text.slice(message.end) !== REJECTED_END) return null;
  const inner = debugString(message.value, 'Rejected('.length);
  if (!inner || message.value.slice(inner.end) !== ')') return null;
  const unread: CodexRejection = { command: null, reason: null };
  if (inner.value.startsWith('`')) {
    const verdict = inner.value.indexOf(RULE_VERDICT);
    // The command or the reason can hold the same words, and then nothing tells where the command ends.
    if (verdict < 0 || inner.value.indexOf(RULE_VERDICT, verdict + 1) >= 0) return unread;
    return {
      command: launchedCommand(inner.value.slice(1, verdict)),
      reason: boundedReason(inner.value.slice(verdict + RULE_VERDICT.length)),
    };
  }
  const review = REVIEW_FORM.exec(inner.value);
  return review ? { command: null, reason: boundedReason(review[1]) } : unread;
}

function jsonObject(text: string): Record<string, unknown> | null {
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Reads one result of `Promise.allSettled` that a script printed as JSON with exactly the fields `status` and `reason`.
function rejectedResult(result: Record<string, unknown> | null): CodexRejection | null {
  return result && Object.keys(result).length === 2 && result.status === 'rejected' && typeof result.reason === 'string'
    ? rejectionOf(result.reason)
    : null;
}

// The rejection that ended the script. Its error is the last block, after everything that the script printed.
export function thrownRejection(blocks: readonly string[]): CodexRejection | null {
  const last = blocks.at(-1) ?? '';
  return blocks.length > 1 && blocks[0].startsWith(SCRIPT_FAILED) && last.startsWith(SCRIPT_ERROR)
    ? rejectionOf(last.slice(SCRIPT_ERROR.length).trim())
    : null;
}

// Whether a block of several lines starts and ends like one JSON object. An object whose first line ends with `}` or
// whose last line starts with `{` does not match.
function spansLines(block: string): boolean {
  const first = block.slice(0, block.indexOf('\n')).trimEnd();
  const last = block.slice(block.lastIndexOf('\n') + 1).trimStart();
  return first.startsWith('{') && !first.endsWith('}') && last.endsWith('}') && !last.startsWith('{');
}

// The rejections that the script caught and printed, each as a whole block or as one whole line of a block, up to `limit`.
export function caughtRejections(blocks: readonly string[], limit: number): CodexRejection[] {
  const found: CodexRejection[] = [];
  for (const text of blocks) {
    if (found.length >= limit) break;
    let at = text.indexOf(REJECTED_LAUNCH);
    if (at < 0) continue;
    const block = text.trim();
    if (block.includes('\n') && spansLines(block)) {
      const object = jsonObject(block);
      // No line of such an object counts on its own. Every other block is read line by line, also when a line belongs to
      // a larger object.
      if (object) {
        const whole = rejectedResult(object);
        if (whole) found.push(whole);
        continue;
      }
    }
    while (at >= 0 && found.length < limit) {
      const newline = text.indexOf('\n', at);
      const end = newline < 0 ? text.length : newline;
      const line = text.slice(text.lastIndexOf('\n', at) + 1, end).trim();
      const result = line.length > RESULT_CHARS ? null : rejectedResult(jsonObject(line));
      if (result) found.push(result);
      at = text.indexOf(REJECTED_LAUNCH, end);
    }
  }
  return found;
}

// Whether a finished command recorded text that a script could print as a rejection of its own.
export function printsRejection(item: Record<string, unknown>): boolean {
  return [item.stdout, item.stderr, item.aggregated_output].some(
    (output) => typeof output === 'string' && output.includes(REJECTED_LAUNCH),
  );
}

// The text of each block. Codex records a single block as a string.
export function outputBlocks(output: unknown): string[] {
  if (typeof output === 'string') return [output];
  if (!Array.isArray(output)) return [];
  return output
    .map((block) => (block as { text?: unknown } | null)?.text)
    .filter((text): text is string => typeof text === 'string' && text !== '');
}

// The offsets of the first two `exec_command` calls in a script's own code. Strings, template text and comments are left
// out, because a command can hold the same words. The code inside `${}` of a template counts.
function commandCalls(script: string): number[] {
  const token = /["'`{}]|\/\/|\/\*|\bexec_command\s*\(/g;
  const calls: number[] = [];
  // One entry for each open `${}`: how many braces are open inside it.
  const substitutions: number[] = [];
  const skipText = (quote: string) => {
    let at = token.lastIndex;
    for (; at < script.length && script[at] !== quote; at++) {
      if (script[at] === '\\') at++;
      else if (quote !== '`' && script[at] === '\n') break;
      else if (quote === '`' && script.startsWith('${', at)) {
        substitutions.push(0);
        at++;
        break;
      }
    }
    token.lastIndex = at + 1;
  };
  for (let match = token.exec(script); match && calls.length < 2; match = token.exec(script)) {
    const found = match[0];
    const last = substitutions.length - 1;
    if (found === '//' || found === '/*') {
      const close = script.indexOf(found === '//' ? '\n' : '*/', token.lastIndex);
      if (close < 0) break;
      token.lastIndex = close + (found === '//' ? 1 : 2);
    } else if (found === '{') {
      if (last >= 0) substitutions[last]++;
    } else if (found === '}') {
      if (last >= 0 && substitutions[last]-- === 0) {
        substitutions.pop();
        skipText('`');
      }
    } else if (found.length === 1) {
      skipText(found);
    } else {
      calls.push(match.index);
    }
  }
  return calls;
}

const LITERAL_ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', '\n': '' };

// The literal command of the call at `offset`. A command that the script computes gives null.
function literalCommand(script: string, offset: number): string | null {
  const form =
    /exec_command\s*\(\s*\{\s*(?:(?:[^{}"'`/]|\/(?![/*])|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*')*?,\s*)?(?:"cmd"|'cmd'|cmd)\s*:\s*(?:"((?:\\[^]|[^"\\])*)"|'((?:\\[^]|[^'\\])*)'|`((?:\\[^]|[^`\\])*)`)\s*[,}]/y;
  form.lastIndex = offset;
  const call = form.exec(script);
  if (!call) return null;
  // An even number of backslashes before `${` leaves it a substitution.
  if (call[3] !== undefined && /(?:^|[^\\])(?:\\\\)*\$\{/.test(call[3])) return null;
  const body = call[1] ?? call[2] ?? call[3];
  if (/\\[0-9bfvux]/.test(body)) {
    if (call[1] === undefined) return null;
    try {
      return JSON.parse(`"${body}"`) as string;
    } catch {
      return null;
    }
  }
  const command = body.replace(/\\([^])/g, (_all, escaped: string) => LITERAL_ESCAPES[escaped] ?? escaped);
  return command.trim() ? command : null;
}

// Whether a script calls `exec_command`, and the literal command of a script that holds exactly one call.
export function scriptCommands(script: unknown): { calls: boolean; command: string | null } {
  if (typeof script !== 'string' || !script.includes('exec_command')) return { calls: false, command: null };
  const calls = commandCalls(script);
  return { calls: calls.length > 0, command: calls.length === 1 ? literalCommand(script, calls[0]) : null };
}

// Whether a script's input contains the text of a command, as it is or escaped in a quoted string. The text must not
// continue a longer word, because `tools` contains `ls`.
export function scriptContains(script: string, command: string): boolean {
  const word = /\w/;
  for (const text of new Set([command, JSON.stringify(command).slice(1, -1)])) {
    for (let at = script.indexOf(text); at >= 0; at = script.indexOf(text, at + 1)) {
      const before = script[at - 1] ?? '';
      const after = script[at + text.length] ?? '';
      if (!(word.test(before) && word.test(text[0])) && !(word.test(after) && word.test(text[text.length - 1])))
        return true;
    }
  }
  return false;
}
