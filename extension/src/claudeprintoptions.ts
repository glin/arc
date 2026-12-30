// The `--name`, `--model` and `--effort` of one `claude -p` run, read only from a plain command. Any other
// command gives nothing, because a missing value is better than a wrong one. A quoted variable or substitution in a
// prompt keeps the values, so a prompt whose expanded text is itself an option is not covered.

import { cleanName } from './domain/text';
import { SESSION_NAME_LIMIT } from './sessionrename';

export interface ClaudePrintOptions {
  name: string | null;
  model: string | null;
  effort: string | null;
}

export const NO_CLAUDE_PRINT_OPTIONS: ClaudePrintOptions = {
  name: null,
  model: null,
  effort: null,
};

// Compressed history shortens a string only above 64 KiB, so this limit also keeps a shortened command out.
const COMMAND_LIMIT = 16 * 1024;

// `claude` as a word of its own or at the end of a path.
const CLAUDE_WORD = /(?<![\w.-])claude(?:\.exe|\.cmd)?(?![\w./\\-])/gi;

// From `claude --help`: the options without a value, those with exactly one required value, and those that take
// several (`<name...>`). The last kind takes its first word and then every word up to the next one that starts
// with `-`, so an option after it is still read as an option. Written with `=`, it takes only its own word. An
// option with an optional value is left out. So is a newer option, which then hides the values instead of letting
// the reader misread them.
const OPTIONS = new Map<string, 'flag' | 'value' | 'several'>([
  ...`-p --print -c --continue --allow-account-switch --allow-dangerously-skip-permissions --ax-screen-reader
  --bg --background --bare --brief --chrome --dangerously-skip-permissions --desktop --disable-slash-commands
  --exclude-dynamic-system-prompt-sections --fork-session --forward-subagent-text --ide --include-hook-events
  --include-partial-messages --no-chrome --no-session-persistence --replay-user-messages --restricted --safe-mode
  --strict-mcp-config --verbose`
    .split(/\s+/)
    .map((option) => [option, 'flag'] as const),
  ...`--agent --agents --append-system-prompt --autocompact --debug-file --effort --environment --fallback-model
  --input-format --json-schema --max-budget-usd --model -n --name --output-format --permission-mode
  --permission-prompts --plugin-dir --plugin-url --remote-control-session-name-prefix --session-id
  --setting-sources --settings --system-prompt --system-prompt-snapshot`
    .split(/\s+/)
    .map((option) => [option, 'value'] as const),
  ...`--add-dir --allowedTools --allowed-tools --betas --disallowedTools --disallowed-tools --file --mcp-config
  --tools`
    .split(/\s+/)
    .map((option) => [option, 'several'] as const),
]);

// A quoted `claude`, alone or at the end of a path, can start a run that the unquoted text does not show.
const QUOTED_CLAUDE = /(["'])(?:[^"'\r\n]*[\\/])?claude(?:\.exe|\.cmd)?\1/i;

const isPositional = (text: string): boolean => text === '-' || !text.startsWith('-');

const READ = new Map<string, keyof ClaudePrintOptions>([
  ['-n', 'name'],
  ['--name', 'name'],
  ['--model', 'model'],
  ['--effort', 'effort'],
]);

const MODEL_VALUE = /^[a-z0-9][a-z0-9._:/@[\]-]{0,199}$/i;
const EFFORT_VALUE = /^(?:low|medium|high|xhigh|max)$/;

interface Word {
  text: string;
  // A double-quoted part holds a variable or a substitution, so the text is not what Claude receives.
  expands: boolean;
}

// The words of the run that starts at `at`, without its redirects, or null when the run is not plain. `code` is the
// command with its quoted text masked.
function runWords(command: string, code: string, at: number, powershell: boolean): Word[] | null {
  const words: Word[] = [];
  let word: Word | null = null;
  // A redirect has started, and `target` says that its target is still to come.
  let redirected = false;
  let target = false;
  let plain = true;
  const finish = (): void => {
    if (!word) return;
    // Windows PowerShell can pass an empty word or a double quote differently from how it is written.
    if (powershell ? !word.text || word.text.includes('"') : word.expands && word.text.includes('@')) plain = false;
    if (target) target = false;
    else if (redirected) plain = false;
    else words.push(word);
    word = null;
  };
  const add = (text: string, expands = false): void => {
    word ??= { text: '', expands: false };
    word.text += text;
    word.expands ||= expands;
  };
  for (let i = at; i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];
    if (c === ' ' || c === '\t') finish();
    else if (c === "'" || c === '"') {
      let end = i + 1;
      let inner = '';
      let expands = false;
      if (powershell) {
        for (; end < command.length; end++) {
          if (c === '"' && command[end] === '`') {
            expands = true;
            end++;
          } else if (command[end] === c) {
            if (command[end + 1] !== c) break;
            end++;
          }
          inner += command[end] ?? '';
        }
        // A subexpression can hold quotes of its own, so the end of the string is not certain.
        if (c === '"' && inner.includes('$(')) return null;
        expands ||= c === '"' && inner.includes('$');
      } else {
        // The mask keeps the quotes that open and close a word, past the substitutions inside it.
        while (end < command.length && !(command[end] === c && code[end] === c)) end++;
        inner = command.slice(i + 1, end);
        if (c === '"') {
          expands = /(?<!\\)(?:\\\\)*[$`]/.test(inner);
          inner = inner.replace(/\\\n/g, '').replace(/\\([\\"$`])/g, '$1');
        }
      }
      if (end >= command.length) return null;
      add(inner, expands);
      i = end;
    } else if (c === '<' || c === '>' || (!powershell && c === '&' && next === '>')) {
      // A number, or `*` in PowerShell, directly before the operator names a stream.
      if (word && /^\d+$/.test((word as Word).text)) word = null;
      finish();
      while (/[<>&|-]/.test(command[i + 1] ?? '')) i++;
      redirected = true;
      target = true;
    } else if (powershell && c === '*' && next === '>' && !word) continue;
    else if (powershell && target && !word && /^\$null(?![\w:])/i.test(command.slice(i))) {
      add('$null');
      i += 4;
    } else if (c === '\n' || c === ';' || c === '&' || c === '|' || (powershell && c === '\r')) break;
    else if (c === '#' && !word) break;
    else if (/[$`*?[{~\\()\r]/.test(c) || (powershell && (c === '@' || c === ','))) return null;
    else add(c);
  }
  finish();
  return plain ? words : null;
}

// Reads the options of the only run in the command, which starts at `at`. `code` is the command text outside quotes,
// heredoc bodies and comments. In Bash it keeps the command's offsets.
export function claudePrintOptions(command: string, code: string, at: number, powershell: boolean): ClaudePrintOptions {
  const none = NO_CLAUDE_PRINT_OPTIONS;
  if (Buffer.byteLength(command) > COMMAND_LIMIT || code.match(CLAUDE_WORD)?.length !== 1) return none;
  if (QUOTED_CLAUDE.test(command)) return none;
  // PowerShell's block comments and typographic quotes and spaces are not read.
  if (powershell && /<#|[\u2018-\u201f]|[^\S \t\r\n]/.test(command)) return none;
  const words = runWords(command, code, at, powershell);
  if (!words || words.some((word) => word.text === '--')) return none;
  const found: Record<keyof ClaudePrintOptions, string[]> = { name: [], model: [], effort: [] };
  let prompted = false;
  for (let i = 1; i < words.length; i++) {
    const { text, expands } = words[i];
    if (isPositional(text)) {
      if (prompted) return none;
      prompted = true;
      continue;
    }
    const equals = text.startsWith('--') ? text.indexOf('=') : -1;
    const option = equals < 0 ? text : text.slice(0, equals);
    const kind = OPTIONS.get(option);
    if (equals < 0 && kind === 'flag') continue;
    if (kind !== 'value' && kind !== 'several') return none;
    const value = equals < 0 ? words[++i] : { text: text.slice(equals + 1), expands };
    if (!value) return none;
    if (kind === 'several' && equals < 0) while (words[i + 1] && isPositional(words[i + 1].text)) i++;
    const key = READ.get(option);
    if (!key) continue;
    if (value.expands) return none;
    found[key].push(value.text);
  }
  const only = (key: keyof ClaudePrintOptions): string => (found[key].length === 1 ? found[key][0] : '');
  const model = only('model');
  const effort = only('effort');
  return {
    name: cleanName(only('name'), SESSION_NAME_LIMIT) || null,
    // An alias such as `opus` is shown as written. `default` names no model.
    model: model !== 'default' && MODEL_VALUE.test(model) ? model : null,
    effort: EFFORT_VALUE.test(effort) ? effort : null,
  };
}
