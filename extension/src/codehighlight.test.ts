import { beforeAll, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { CODE_LIMITS, createCodeHighlighter, loadCodeTokenizer, type CodeTokenizer } from './codehighlight';
import { visibleTextOf } from './richtext';

let tokenize: CodeTokenizer;
beforeAll(async () => {
  tokenize = await loadCodeTokenizer();
});

const TAGS = /<span class="tok-(?:keyword|string|number|name|comment|add|del)">|<\/span>/g;

function draw(source: string, name: string, highlighter = createCodeHighlighter(tokenize)): string | undefined {
  const html = highlighter.message()(source, name);
  if (html === undefined) return undefined;
  assert.equal(visibleTextOf(html, true), source, 'the text changed');
  assert.doesNotMatch(html.replace(TAGS, ''), /[<>]/, 'the HTML holds other markup');
  return html;
}

// Lists each colored run as `class:text`.
function runs(source: string, name: string): string[] {
  const html = draw(source, name);
  assert.ok(html, `${name} is plain`);
  return [...html.matchAll(/<span class="tok-(\w+)">([^<]*)<\/span>/g)].map(
    ([, kind, text]) => `${kind}:${visibleTextOf(text, true).trim()}`,
  );
}

// Each call makes one keyword run of every `k` and leaves other text plain.
const letters: CodeTokenizer = (source) => [
  source.split('').map((content, offset) => ({
    offset,
    content,
    color: content === 'k' ? 'var(--hls-keyword)' : undefined,
  })),
];

test('each supported fence name is highlighted without case, and every other name is plain', () => {
  const samples: Record<string, string> = {
    'diff patch': '+a',
    'bash sh zsh shell': 'echo "a"',
    'powershell ps1 pwsh': 'Get-Item "a"',
    'ts typescript tsx js javascript jsx': 'const a = 1;',
    'json jsonc': '[1]',
    'python py': 'def f(): pass',
  };
  for (const [names, source] of Object.entries(samples)) {
    for (const name of names.split(' ')) {
      assert.ok(draw(source, name), name);
      assert.equal(draw(source, name.toUpperCase()), draw(source, name));
    }
  }
  for (const name of ['', 'cmd', 'console', 'bat', 'text', 'mjs', 'constructor', '__proto__'])
    assert.equal(draw('const a = 1; # "b"', name), undefined, name);
});

test('each grammar gives its main roles their class', () => {
  const cases: [string, string, string[]][] = [
    ['bash', 'if true; then echo "a" 1; fi # note', ['keyword:if', 'name:echo', 'string:"a"', 'comment:# note']],
    [
      'powershell',
      'if ($true) { Get-Item "a" 12 } # note',
      ['keyword:if', 'name:Get-Item', 'string:"a"', 'number:12', 'comment:# note'],
    ],
    ['json', '{"a": [1, true, "b"]}', ['number:1', 'keyword:true', 'string:"b"']],
    [
      'python',
      'def go():\n  return "a", 1, None # note',
      ['keyword:def', 'name:go', 'string:"a"', 'number:1', 'keyword:None', 'comment:# note'],
    ],
    ...['ts', 'js', 'tsx', 'jsx'].map((name): [string, string, string[]] => [
      name,
      "const a = go('b', 1, true, /c/); // note",
      ['keyword:const', 'name:go', "string:'b'", 'number:1', 'keyword:true', 'string:/c/', 'comment:// note'],
    ]),
    ['tsx', 'const a: Foo = <Bar />;', ['name:Foo', 'name:Bar']],
  ];
  for (const [name, source, wanted] of cases) {
    const drawn = runs(source, name);
    for (const role of wanted) assert.ok(drawn.includes(role), `${name} has no ${role} in ${drawn.join(' | ')}`);
  }
  assert.doesNotMatch(draw('const total = other;', 'ts')!, /<span[^>]*>(?:total|other)/);
});

test('a diff is colored by line, and only a real file header is a header', () => {
  assert.deepEqual(
    runs('diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new <b>\n same', 'diff'),
    ['comment:diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1 +1 @@', 'del:-old', 'add:+new <b>'],
  );
  assert.deepEqual(runs('--- removed SQL comment\n+-- added\n', 'patch'), [
    'del:--- removed SQL comment',
    'add:+-- added',
  ]);
  assert.deepEqual(runs('+++ alone\n---', 'diff'), ['add:+++ alone', 'del:---']);
});

test('text survives markup, Unicode, line endings and hostile input, and the final newline stays outside spans', () => {
  const sources = [
    '</code><img src=x onerror=alert(1)> "&amp;" // <b>',
    '"\u{1F600} \u00e9 \uD800" // \u{1F600}',
    '\uFEFFconst a = "b";\r\nreturn "c";\r\n',
    'a\0 "b" # c',
    '\n\n  "a"  \n\n',
    '# comment\n',
    ...['<T,', '`${', '<<A\n', 'a<', '\n', '(>', '"""', '"$('].map((part) =>
      part.repeat(CODE_LIMITS.fenceSource).slice(0, CODE_LIMITS.fenceSource),
    ),
  ];
  for (const name of ['diff', 'bash', 'powershell', 'ts', 'tsx', 'js', 'jsx', 'json', 'python'])
    for (const source of sources) {
      const html = draw(source, name);
      if (html && source.endsWith('\n')) assert.ok(html.endsWith('\n'), `${name} ends inside a span`);
    }
  assert.equal(draw('+a\n', 'diff'), '<span class="tok-add">+a</span>\n');
});

test('a fence at each limit is highlighted, and one past it is plain', () => {
  const fresh = () => createCodeHighlighter(letters).message();
  const { fenceSource, fenceSpans, messageSource, messageSpans } = CODE_LIMITS;
  assert.ok(fresh()('k'.padEnd(fenceSource, 'x'), 'ts'));
  assert.equal(fresh()('k'.padEnd(fenceSource + 1, 'x'), 'ts'), undefined);
  assert.ok(fresh()('kx'.repeat(fenceSpans), 'ts'));
  assert.equal(fresh()('kx'.repeat(fenceSpans + 1), 'ts'), undefined);

  const bySource = fresh();
  assert.ok(bySource('k'.padEnd(fenceSource, 'x'), 'ts'));
  assert.ok(bySource('k'.padEnd(messageSource - fenceSource - 1, 'y'), 'ts'));
  assert.equal(bySource('kk', 'ts'), undefined);
  assert.ok(bySource('k', 'ts'));

  const bySpans = fresh();
  assert.ok(bySpans('kx'.repeat(fenceSpans), 'ts'));
  assert.ok(bySpans('kx'.repeat(messageSpans - fenceSpans - 1), 'ts'));
  assert.equal(bySpans('kxk', 'ts'), undefined);
  assert.ok(bySpans('k', 'ts'));
});

test('a fence that fails is plain and still spends the message source', () => {
  const message = createCodeHighlighter((source, language) => {
    if (source[0] === '!') throw new Error('tokenizer');
    return letters(source, language);
  }).message();
  for (const digit of ['1', '2'])
    assert.equal(message(`!${digit}`.padEnd(CODE_LIMITS.messageSource / 2, 'k'), 'ts'), undefined);
  assert.equal(message('k', 'ts'), undefined);
  const backward = createCodeHighlighter(() => [
    [
      { offset: 1, content: 'b' },
      { offset: 0, content: 'a' },
    ],
  ]);
  assert.equal(backward.message()('ab', 'ts'), undefined);
  const outside = createCodeHighlighter(() => [[{ offset: 0, content: 'abc', color: 'var(--hls-string)' }]]);
  assert.equal(outside.message()('ab', 'ts'), undefined);
});

test('a cached fence equals a fresh one, and never keeps a result that a message budget caused', () => {
  const counted = vi.fn<CodeTokenizer>(letters);
  const highlighter = createCodeHighlighter(counted);
  const source = 'kx'.repeat(CODE_LIMITS.fenceSpans);
  const first = draw(source, 'ts', highlighter);
  assert.equal(draw(source, 'typescript', highlighter), first);
  assert.equal(counted.mock.calls.length, 1);

  const message = highlighter.message();
  assert.ok(message(source, 'ts') && message(source, 'ts'));
  assert.equal(message('late k', 'ts'), undefined, 'the message has no spans left');
  assert.equal(draw('late k', 'ts', highlighter), 'late <span class="tok-keyword">k</span>');
});

test('the cache drops its least recently used fence at each limit', () => {
  const counted = vi.fn<CodeTokenizer>(letters);
  const highlighter = createCodeHighlighter(counted);
  for (let index = 0; index < CODE_LIMITS.cacheEntries; index++) draw(`k${index}`, 'ts', highlighter);
  draw('k0', 'ts', highlighter);
  draw('new k', 'ts', highlighter);
  assert.equal(highlighter.cacheSize().entries, CODE_LIMITS.cacheEntries);
  counted.mockClear();
  draw('k0', 'ts', highlighter);
  assert.equal(counted.mock.calls.length, 0, 'a used fence was dropped');
  draw('k1', 'ts', highlighter);
  assert.equal(counted.mock.calls.length, 1, 'the oldest fence was kept');

  const large = createCodeHighlighter(letters);
  const { cacheCharacters, fenceSource } = CODE_LIMITS;
  // Each entry holds a full fence and its HTML, so half of these fences already pass the limit.
  for (let index = 0; index * fenceSource < cacheCharacters; index++)
    draw(`k${index}`.padEnd(fenceSource, 'x'), 'ts', large);
  const { entries, characters } = large.cacheSize();
  assert.ok(characters <= cacheCharacters && characters > cacheCharacters - 3 * fenceSource);
  assert.ok(entries < CODE_LIMITS.cacheEntries, 'the entry limit applied first');
});

test('setup runs once, and a failed setup resolves, warns once and leaves code plain', async () => {
  vi.resetModules();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const module = await import('./codehighlight.ts');
  const { renderRichMarkdown } = await import('./richtext.ts');
  const load = vi.fn<() => Promise<CodeTokenizer>>(async () => {
    throw new Error('no WebAssembly');
  });
  await Promise.all([module.startCodeHighlighting(load), module.startCodeHighlighting(load)]);
  assert.equal(load.mock.calls.length, 1);
  assert.equal(warn.mock.calls.length, 1);
  assert.doesNotMatch(renderRichMarkdown('```ts\nconst a = 1;\n```', undefined, false, 'highlighted'), /<span/);
});
