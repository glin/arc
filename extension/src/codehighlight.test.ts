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

// One sample for each grammar, under every fence name that selects it.
const SAMPLES: Record<string, string> = {
  'diff patch': '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n',
  'bash sh zsh shell': 'for f in *.ts; do\n  echo "$f" # name\ndone\n',
  'powershell ps1 pwsh': 'if ($true) { Get-Item "a" 12 } # note\n',
  'bat batch cmd': '@echo off\nREM note\nset A=1\nif "%A%"=="1" goto end\n:end\n',
  'ts typescript mts cts': 'const a: Foo<string> = go(`b ${c.d}`, 1); // note\n',
  tsx: 'const a: Foo = <Bar b="c">{d}</Bar>;\n',
  'js javascript mjs cjs': 'export const a = go(/b/, 1); // note\n',
  jsx: 'const a = <Bar b="c">{d}</Bar>;\n',
  'json jsonc jsonl': '{\n  "a": [1, true, "b"]\n}\n',
  'yaml yml': '# note\non:\n  push: true\n  name: "x"\n  text: |\n    a: b\n  list: [1, two]\n',
  toml: '[a.b]\nname = "c" # note\nsize = 1\n',
  'ini properties': '; note\n[section]\nkey = value\nsize = 1\n',
  'markdown md': '# Title\n\nSome **bold** `code` and a [link](http://x.y).\n\n- item\n1. one\n\n> quote\n',
  'html htm':
    '<!DOCTYPE html>\n<div class="a" hidden>b &amp; c</div><!-- note -->\n<style>.a { color: red }</style>\n<script>const a = 1;</script>\n',
  'xml svg': '<?xml version="1.0"?>\n<svg:g id="a"><![CDATA[b]]><path d="M0 0"/></svg:g>\n',
  css: '@media (min-width: 40em) {\n  .a > #b:hover, p[data-x="y"] { color: var(--x, #fff); margin: 0 4px !important } /* note */\n}\n',
  scss: '$a: 4px; // note\n@mixin m($x) { &:hover { width: $x; } }\n.b { @include m($a); }\n',
  less: '@a: 4px; // note\n.m(@x) { width: @x; }\n.b { .m(@a); color: darken(red, 10%); }\n',
  'python py': 'def go(a):\n  return f"{a}", 1, None # note\n',
  sql: "SELECT a, count(*) FROM t WHERE x = 'y' LIMIT 1; -- note\n",
  'graphql gql': 'query Q($a: ID!) { user(id: $a) { name @include(if: true) } } # note\n',
  'go golang': 'package main\n\nfunc main() {\n\tx := "a" // note\n\tfmt.Println(x, 1)\n}\n',
  'rust rs': '#[derive(Debug)]\nstruct A<\'a> { b: &\'a str }\nfn main() { println!("{}", 1); } // note\n',
  java: '@Override\npublic int size(String a) { return this.b + 1; } // note\n',
  'kotlin kt kts': 'fun size(a: String): Int { val b = "a $a"; return 1 } // note\n',
  swift: 'func size(a: String) -> Int { let b = "a \\(a)"; return 1 } // note\n',
  dart: "class A { final int b = 1; void f() { print('a $b'); } } // note\n",
  'c h': '#include <stdio.h>\nint main(void) { printf("a\\n"); return 0; } // note\n',
  'cpp c++ cc cxx hpp hh hxx': 'std::vector<int> v{1};\nclass A : public B {}; // note\nauto s = "a";\n',
  'csharp cs c#': 'using System;\npublic class A { string B => $"a {C}"; } // note\n',
  hlsl: 'float4 main(float2 uv : TEXCOORD0) : SV_Target { return tex.Sample(s, uv) * 1.0; } // note\n',
  'ruby rb': 'class A < B\n  def go(x)\n    puts "a #{x}", :b, 1 # note\n  end\nend\n',
  php: '<?php\nfunction go(int $a) { echo "b $a"; return $this->c; } // note\n',
  lua: 'local function go(a) return "x" .. a.b, 1, nil end -- note\n',
  r: 'go <- function(a) { print("b", 1, TRUE) } # note\n',
  'docker dockerfile containerfile': 'FROM node:22 AS build\n# note\nRUN npm ci && echo "a"\nCMD ["node", "x"]\n',
  'make makefile mk': '# note\nCC := gcc\nall: a.o $(CC)\n\t@echo "x" $@\nifeq ($(A),1)\nendif\n',
};
const GRAMMARS = Object.keys(SAMPLES).map((names) => names.split(' ')[0]);
const sourceLimit = (name: string) => (name === 'markdown' ? CODE_LIMITS.markdownSource : CODE_LIMITS.fenceSource);

test('each supported fence name is highlighted without case, and every other name is plain', () => {
  for (const [names, source] of Object.entries(SAMPLES)) {
    for (const name of names.split(' ')) {
      assert.ok(draw(source, name), name);
      assert.equal(draw(source, name.toUpperCase()), draw(source, name));
    }
  }
  for (const name of ['', 'console', 'text', 'mermaid', 'vue', 'constructor', '__proto__'])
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
    ['json', '{"a": [1, true, "b"]}', ['name:"a"', 'number:1', 'keyword:true', 'string:"b"']],
    ['yaml', SAMPLES['yaml yml'], ['comment:# note', 'name:on', 'keyword:true', 'string:"x"', 'number:1']],
    ['toml', SAMPLES.toml, ['name:name', 'string:"c"', 'comment:# note', 'number:1']],
    ['ini', SAMPLES['ini properties'], ['comment:; note', 'name:section', 'name:key', 'number:1']],
    ['css', SAMPLES.css, ['keyword:@media', 'name:.a', 'name:#b:hover', 'name:data-x', 'name:color', 'number:0 4px']],
    ['scss', SAMPLES.scss, ['name:.b', 'name:width', 'keyword:@include']],
    ['less', SAMPLES.less, ['name:.b', 'name:width', 'number:10%']],
    ['html', SAMPLES['html htm'], ['name:div class', 'string:"a"', 'name:hidden', 'comment:<!-- note -->']],
    ['xml', SAMPLES['xml svg'], ['name:svg:g id', 'string:"a"']],
    [
      'markdown',
      SAMPLES['markdown md'],
      ['keyword:# Title', 'string:`code`', 'name:link', 'string:http://x.y', 'keyword:-', 'keyword:1.'],
    ],
    ['sql', SAMPLES.sql, ['keyword:SELECT', 'name:count', "string:'y'", 'number:1', 'comment:-- note']],
    ['go', SAMPLES['go golang'], ['keyword:package', 'name:main', 'string:"a"', 'comment:// note']],
    ['rust', SAMPLES['rust rs'], ['keyword:fn', 'name:main', 'number:1', 'comment:// note']],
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
  assert.doesNotMatch(draw('const total = other.size;', 'ts')!, /<span[^>]*>(?:total|other|size)/);
  assert.doesNotMatch(draw(SAMPLES['markdown md'], 'md')!, /<span[^>]*>(?:\*\*|&gt;|quote)/);
});

test('a fence inside a Markdown fence keeps its text and takes the colors of its own grammar', () => {
  const nested =
    '# Title\n\n```ts\nconst a = b.c; // <note>\n```\n\n~~~\nplain <b>\n~~~\n\n```yaml\non: "x"\n```\n\n```diff\n-old\n+new\n```\n';
  const drawn = runs(nested, 'md');
  for (const role of ['keyword:# Title', 'keyword:const', 'comment:// <note>', 'string:"x"', 'string:-old\n+new'])
    assert.ok(drawn.includes(role), `no ${role} in ${drawn.join(' | ')}`);
  assert.doesNotMatch(draw(nested, 'md')!, /<span[^>]*>on\b/, 'a key of a nested fence has color');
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
  ];
  const repeated = ['<T,', '`${', '<<A\n', 'a<', '\n', '(>', '"""', '"$(', '`$(_A<<A '];
  for (const name of GRAMMARS)
    for (const source of [
      ...sources,
      ...repeated.map((part) => part.repeat(sourceLimit(name)).slice(0, sourceLimit(name))),
    ]) {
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
  for (const name of ['markdown', 'yaml']) {
    assert.ok(fresh()('k'.padEnd(sourceLimit(name), 'x'), name), name);
    assert.equal(fresh()('k'.padEnd(sourceLimit(name) + 1, 'x'), name), undefined, name);
  }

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
