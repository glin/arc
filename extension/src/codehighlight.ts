// Colors fenced code for the timeline.
//
// The extension host tokenizes each fence and wraps the colored text in class-only spans. The panel stylesheet maps each
// class to an editor theme color. A fence without a supported language, or over a limit, stays plain.
// This module is the only importer of the tokenizer. richtext.ts holds the registered highlighter instead of importing
// this module, because the worker and CLI bundles include richtext.ts.

import { escapeHtml, registerFenceHighlighter, type FenceHighlighter } from './richtext';

// Sizes count UTF-16 code units.
export const CODE_LIMITS = {
  fenceSource: 32_768,
  // The time of the Markdown grammar can grow much faster than its source.
  markdownSource: 8_192,
  fenceSpans: 2_048,
  messageSource: 65_536,
  messageSpans: 4_096,
  cacheEntries: 2_048,
  cacheCharacters: 16_000_000,
} as const;

type CodeClass = 'keyword' | 'string' | 'number' | 'name' | 'comment' | 'add' | 'del';

// `diff` uses the line classifier in this module. Every other grammar is a language name of the tokenizer.
const GRAMMAR_FENCES = {
  diff: 'diff patch',
  bash: 'bash sh zsh shell',
  powershell: 'powershell ps1 pwsh',
  bat: 'bat batch cmd',
  typescript: 'ts typescript mts cts',
  tsx: 'tsx',
  javascript: 'js javascript mjs cjs',
  jsx: 'jsx',
  json: 'json jsonc jsonl',
  yaml: 'yaml yml',
  toml: 'toml',
  ini: 'ini properties',
  markdown: 'markdown md',
  html: 'html htm',
  xml: 'xml svg',
  css: 'css',
  scss: 'scss',
  less: 'less',
  python: 'python py',
  sql: 'sql',
  graphql: 'graphql gql',
  go: 'go golang',
  rust: 'rust rs',
  java: 'java',
  kotlin: 'kotlin kt kts',
  swift: 'swift',
  dart: 'dart',
  c: 'c h',
  cpp: 'cpp c++ cc cxx hpp hh hxx',
  csharp: 'csharp cs c#',
  hlsl: 'hlsl',
  ruby: 'ruby rb',
  php: 'php',
  lua: 'lua',
  r: 'r',
  docker: 'docker dockerfile containerfile',
  make: 'make makefile mk',
} as const;

type Grammar = keyof typeof GRAMMAR_FENCES;

const FENCE_GRAMMARS: ReadonlyMap<string, Grammar> = new Map(
  (Object.keys(GRAMMAR_FENCES) as Grammar[]).flatMap((grammar) =>
    GRAMMAR_FENCES[grammar].split(' ').map((name) => [name, grammar] as const),
  ),
);

interface CodeToken {
  offset: number;
  content: string;
  color?: string;
}

export type CodeTokenizer = (source: string, language: string) => readonly (readonly CodeToken[])[];

// A run of source with one class. Runs are in source order and do not overlap.
interface CodeRun {
  start: number;
  end: number;
  name: CodeClass;
}

type TokenClasses = readonly (readonly [RegExp, CodeClass])[];

const TOKEN_CLASSES: TokenClasses = [
  [/^var\(--hls-(?:keyword|boolean|constant)/, 'keyword'],
  [/^var\(--hls-string/, 'string'],
  [/^var\(--hls-number/, 'number'],
  [/^var\(--hls-(?:function|type|tag)/, 'name'],
  [/^var\(--hls-comment/, 'comment'],
];

// Keys, selectors and attributes carry the structure of data, style and markup. Other grammars leave them plain.
const STRUCTURE_CLASSES: TokenClasses = [...TOKEN_CLASSES, [/^var\(--hls-(?:property|selector|attribute)/, 'name']];

// `text-literal` is inline code, and a nested fence without a grammar.
const MARKDOWN_CLASSES: TokenClasses = [
  ...TOKEN_CLASSES,
  [/^var\(--hls-(?:title|punctuation-list-marker)/, 'keyword'],
  [/^var\(--hls-(?:text-literal|link-uri)/, 'string'],
  [/^var\(--hls-link-text/, 'name'],
];

const GRAMMAR_CLASSES: Partial<Record<Grammar, TokenClasses>> = {
  json: STRUCTURE_CLASSES,
  yaml: STRUCTURE_CLASSES,
  toml: STRUCTURE_CLASSES,
  ini: STRUCTURE_CLASSES,
  html: STRUCTURE_CLASSES,
  xml: STRUCTURE_CLASSES,
  css: STRUCTURE_CLASSES,
  scss: STRUCTURE_CLASSES,
  less: STRUCTURE_CLASSES,
  markdown: MARKDOWN_CLASSES,
};

function tokenClass(color: string | undefined, classes: TokenClasses): CodeClass | null {
  return (color && classes.find(([pattern]) => pattern.test(color))?.[1]) || null;
}

// Returns null when the token offsets do not run forward inside the source.
function tokenRuns(source: string, lines: readonly (readonly CodeToken[])[], classes: TokenClasses): CodeRun[] | null {
  const runs: CodeRun[] = [];
  let reached = 0;
  for (const line of lines) {
    for (const token of line) {
      const end = token.offset + token.content.length;
      if (!Number.isInteger(token.offset) || token.offset < reached || end > source.length) return null;
      reached = end;
      const name = tokenClass(token.color, classes);
      if (name && end > token.offset) runs.push({ start: token.offset, end, name });
    }
  }
  return runs;
}

// A `--- ` line directly followed by a `+++ ` line is a file header. Any other `--- ` line is a removed line, such as a
// removed SQL comment.
function diffRuns(source: string): CodeRun[] {
  const runs: CodeRun[] = [];
  let start = 0;
  let headerPair = false;
  while (start < source.length) {
    const newline = source.indexOf('\n', start);
    const end = newline < 0 ? source.length : newline;
    const opensPair = source.startsWith('--- ', start) && newline >= 0 && source.startsWith('+++ ', newline + 1);
    let name: CodeClass | null = null;
    if (
      headerPair ||
      opensPair ||
      source.startsWith('diff --git ', start) ||
      source.startsWith('index ', start) ||
      source.startsWith('@@', start)
    ) {
      name = 'comment';
    } else if (source[start] === '+') name = 'add';
    else if (source[start] === '-') name = 'del';
    if (name) runs.push({ start, end, name });
    headerPair = opensPair;
    start = end + 1;
  }
  return runs;
}

// Joins neighbors with the same class across white space, which has no visible color.
function mergedRuns(source: string, runs: readonly CodeRun[]): CodeRun[] {
  const merged: CodeRun[] = [];
  for (const run of runs) {
    const last = merged.at(-1);
    if (last?.name === run.name && !source.slice(last.end, run.start).trim()) last.end = run.end;
    else merged.push({ ...run });
  }
  return merged;
}

interface CodeResult {
  // Undefined when the fence is plain.
  html: string | undefined;
  spans: number;
}

const PLAIN: CodeResult = { html: undefined, spans: 0 };

// Marked removes one final newline from the returned HTML, so that newline stays outside every span.
function drawCode(source: string, grammar: Grammar, tokenize: CodeTokenizer): CodeResult {
  const body = source.endsWith('\n') ? source.slice(0, -1) : source;
  const found =
    grammar === 'diff'
      ? diffRuns(body)
      : tokenRuns(body, tokenize(body, grammar), GRAMMAR_CLASSES[grammar] ?? TOKEN_CLASSES);
  if (!found) return PLAIN;
  const runs = mergedRuns(body, found);
  if (!runs.length || runs.length > CODE_LIMITS.fenceSpans) return PLAIN;
  let html = '';
  let reached = 0;
  for (const run of runs) {
    html += `${escapeHtml(source.slice(reached, run.start))}<span class="tok-${run.name}">${escapeHtml(source.slice(run.start, run.end))}</span>`;
    reached = run.end;
  }
  return { html: html + escapeHtml(source.slice(reached)), spans: runs.length };
}

export interface CodeHighlighter {
  // Starts one message with its own counts. Pass every fence of the message in document order.
  message(): FenceHighlighter;
  cacheSize(): { entries: number; characters: number };
}

// The cache holds what a fence draws on its own. A fence that is plain because its message has no budget left is not a
// cached fact, so a later message still highlights it.
export function createCodeHighlighter(tokenize: CodeTokenizer): CodeHighlighter {
  const cache = new Map<string, CodeResult>();
  let characters = 0;
  const sizeOf = (key: string, result: CodeResult) => key.length + (result.html?.length ?? 0);
  const drop = (key: string, result: CodeResult) => {
    cache.delete(key);
    characters -= sizeOf(key, result);
  };
  const resultOf = (source: string, grammar: Grammar): CodeResult => {
    const key = `${grammar}\n${source}`;
    const held = cache.get(key);
    if (held) {
      cache.delete(key);
      cache.set(key, held);
      return held;
    }
    let result = PLAIN;
    try {
      result = drawCode(source, grammar, tokenize);
    } catch {
      // The fence stays plain. An error that left this function would remove the formatting of the whole message.
    }
    cache.set(key, result);
    characters += sizeOf(key, result);
    for (const [oldest, value] of cache) {
      if (cache.size <= CODE_LIMITS.cacheEntries && characters <= CODE_LIMITS.cacheCharacters) break;
      drop(oldest, value);
    }
    return result;
  };
  return {
    message() {
      let sourceLeft: number = CODE_LIMITS.messageSource;
      let spansLeft: number = CODE_LIMITS.messageSpans;
      return (source, fenceName) => {
        const grammar = FENCE_GRAMMARS.get(fenceName.toLowerCase());
        if (!grammar) return undefined;
        const limit = grammar === 'markdown' ? CODE_LIMITS.markdownSource : CODE_LIMITS.fenceSource;
        if (source.length > limit || source.length > sourceLeft) return undefined;
        // The charge comes before the work, so repeated fences that fail cannot add unlimited work.
        sourceLeft -= source.length;
        const { html, spans } = resultOf(source, grammar);
        if (html === undefined || spans > spansLeft) return undefined;
        spansLeft -= spans;
        return html;
      };
    },
    cacheSize: () => ({ entries: cache.size, characters }),
  };
}

// The package ships only ES modules, and TypeScript rejects a static import of one from this CommonJS package.
// The build bundles these dynamic imports into the extension host file.
export async function loadCodeTokenizer(): Promise<CodeTokenizer> {
  const { createHighlighter } = await import('@pierre/highlights/core');
  const languages = await Promise.all([
    import('@pierre/highlights/langs/shellscript'),
    import('@pierre/highlights/langs/powershell'),
    import('@pierre/highlights/langs/bat'),
    import('@pierre/highlights/langs/typescript'),
    import('@pierre/highlights/langs/json'),
    import('@pierre/highlights/langs/yaml'),
    import('@pierre/highlights/langs/toml'),
    import('@pierre/highlights/langs/ini'),
    import('@pierre/highlights/langs/markdown'),
    import('@pierre/highlights/langs/html'),
    import('@pierre/highlights/langs/xml'),
    import('@pierre/highlights/langs/css'),
    import('@pierre/highlights/langs/scss'),
    import('@pierre/highlights/langs/less'),
    import('@pierre/highlights/langs/python'),
    import('@pierre/highlights/langs/sql'),
    import('@pierre/highlights/langs/graphql'),
    import('@pierre/highlights/langs/go'),
    import('@pierre/highlights/langs/rust'),
    import('@pierre/highlights/langs/java'),
    import('@pierre/highlights/langs/kotlin'),
    import('@pierre/highlights/langs/swift'),
    import('@pierre/highlights/langs/dart'),
    import('@pierre/highlights/langs/c'),
    import('@pierre/highlights/langs/cpp'),
    import('@pierre/highlights/langs/csharp'),
    import('@pierre/highlights/langs/hlsl'),
    import('@pierre/highlights/langs/ruby'),
    import('@pierre/highlights/langs/php'),
    import('@pierre/highlights/langs/lua'),
    import('@pierre/highlights/langs/r'),
    import('@pierre/highlights/langs/docker'),
    import('@pierre/highlights/langs/make'),
  ]);
  // A theme of CSS variables makes each token color carry the token name.
  const theme = { name: 'arc', appearance: 'dark', style: {}, cssVariables: true as const };
  const highlighter = await createHighlighter({ langs: languages.map((module) => module.default), themes: [theme] });
  return (source, language) => highlighter.codeToTokens(source, { lang: language, theme: 'arc' }).tokens;
}

let setup: Promise<void> | undefined;

// Starts setup once and registers the highlighter when it ends. The promise always resolves. A failed setup is logged
// once and leaves every fence plain.
export function startCodeHighlighting(load: () => Promise<CodeTokenizer> = loadCodeTokenizer): Promise<void> {
  return (setup ??= load().then(
    (tokenize) => registerFenceHighlighter(createCodeHighlighter(tokenize).message),
    (error) => console.warn('Arc: code highlighting is unavailable.', error),
  ));
}
