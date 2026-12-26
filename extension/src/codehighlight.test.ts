import { beforeAll, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import {
  CODE_LIMITS,
  colorActivityCommands,
  createCodeHighlighter,
  createCommandColorer,
  loadCodeTokenizer,
  type CodeTokenizer,
} from './codehighlight';
import { CODE_CLASSES, type CommandShell } from './domain/code-classes';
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
      const highlighted = draw(source, name);
      assert.ok(highlighted, name);
      assert.equal(draw(source, name.toUpperCase()), highlighted, name);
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

// Short inputs reach the entry limit first. Long inputs reach the character limit first.
// A quoted string needs just one token even at the source limit.
function checkCacheLimits(
  limits: { entries: number; characters: number; source: number; grammar: string },
  create: (tokenize: CodeTokenizer) => {
    read: (source: string) => string | number[];
    cacheSize: () => { entries: number; characters: number };
  },
) {
  for (const length of [8, limits.source]) {
    let calls = 0;
    const cache = create((content) => {
      calls++;
      return [[{ offset: 0, content, color: 'var(--hls-string)' }]];
    });
    const read = (index: number) => cache.read(`'${index}`.padEnd(length - 1, 'x') + "'");
    const first = read(0);
    // Each key holds the grammar, a newline and the source.
    const charge = limits.grammar.length + 1 + length + first.length;
    assert.equal(cache.cacheSize().characters, charge, 'the cache must count both the key and its result');
    const bySize = Math.floor(limits.characters / charge);
    assert.equal(bySize < limits.entries, length === limits.source, 'the fixture reached the wrong limit');
    const capacity = Math.min(limits.entries, bySize);
    assert.ok(capacity >= 2);
    for (let index = 1; index < capacity; index++) read(index);

    read(0);
    read(capacity);
    assert.deepEqual(cache.cacheSize(), { entries: capacity, characters: capacity * charge });
    if (length === limits.source) assert.ok(cache.cacheSize().characters > limits.characters - 3 * length);
    const before = calls;
    read(0);
    assert.equal(calls, before, 'a recently used entry was dropped');
    read(capacity);
    assert.equal(calls, before, 'the new entry was dropped');
    read(1);
    assert.equal(calls, before + 1, 'the oldest entry was kept');
  }
}

test('the cache drops its least recently used fence at each limit', () => {
  const { cacheEntries: entries, cacheCharacters: characters, fenceSource: source } = CODE_LIMITS;
  const grammar = 'typescript';
  checkCacheLimits({ entries, characters, source, grammar }, (tokenize) => {
    const fences = createCodeHighlighter(tokenize);
    const read = (text: string) => {
      const html = draw(text, grammar, fences);
      assert.ok(html);
      return html;
    };
    return { read, cacheSize: fences.cacheSize };
  });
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

// Lists each colored piece of a command as `class:text`.
function pieces(command: string, colors: number[] | undefined): string[] {
  assert.ok(colors, `plain: ${command}`);
  const found: string[] = [];
  let reached = 0;
  for (let i = 0; i < colors.length; i += 3) {
    const start = reached + colors[i];
    reached = start + colors[i + 1];
    found.push(`${CODE_CLASSES[colors[i + 2]]}:${command.slice(start, reached).trim()}`);
  }
  return found;
}

const commandPiecesOf = (command: string, grammar: 'bash' | 'powershell' = 'bash') =>
  pieces(command, createCommandColorer(tokenize).turn()(command, grammar));

test('a command colors its names, keywords, strings, numbers and comments', () => {
  const found = commandPiecesOf('if true; then\n  grep -m 5 "x" file # why\nfi');
  for (const piece of ['keyword:if', 'name:grep', 'string:"x"', 'comment:# why']) {
    assert.ok(found.includes(piece), `${piece} in ${found}`);
  }
  assert.ok(commandPiecesOf('$n = 42').includes('number:42'));
});

test('heredoc and here-string text is plain, and color starts again after it', () => {
  const body = 'echo "it\'s $x" # 1';
  for (const [opener, word] of [
    ["<<'EOF'", "'EOF'"],
    ['<<EOF', 'EOF'],
    ['<<-EOF', 'EOF'],
    ['<<\\EOF', '\\EOF'],
    ['<<E"OF"', 'E"OF"'],
  ]) {
    const found = commandPiecesOf(`cat ${opener}\n${body}\nEOF\ngrep "z" f`);
    assert.deepEqual(found, ['name:cat', `string:${word}`, 'name:grep', 'string:"z"'], opener);
  }
  assert.deepEqual(commandPiecesOf('cat <<A <<B\nif\nA\n"b"\nB\nls'), ['name:cat', 'string:A', 'string:B', 'name:ls']);
  assert.deepEqual(commandPiecesOf('cat <<EOF\nif "x"'), ['name:cat', 'string:EOF']);
  const rest = commandPiecesOf('cat <<EOF | grep x && echo "y"\nif\nEOF');
  for (const piece of ['name:grep', 'name:echo', 'string:"y"']) assert.ok(rest.includes(piece), `${piece} in ${rest}`);
  const commit = commandPiecesOf("git commit -m \"$(cat <<'EOF'\nit's done\nEOF\n)\" && ls");
  assert.ok(commit.includes('name:ls') && !commit.some((piece) => /done|EOF\n/.test(piece)), String(commit));
  const here = commandPiecesOf('$a = @"\nif "x" 1\n"@\nWrite-Host "z"', 'powershell');
  assert.ok(here.includes('string:"z"') && !here.some((piece) => /if|"x"|@/.test(piece)), String(here));
});

test('a command at each limit gets color, one past it is plain, and a later smaller one still gets color', () => {
  const { commandSource, commandSpans, turnSource, turnSpans } = CODE_LIMITS;
  const color = () => createCommandColorer(letters).turn();
  assert.ok(color()('k'.padEnd(commandSource, 'x'), 'bash'));
  assert.equal(color()('k'.padEnd(commandSource + 1, 'x'), 'bash'), undefined);
  assert.equal(color()('kx'.repeat(commandSpans), 'bash')?.length, commandSpans * 3);
  assert.equal(color()('kx'.repeat(commandSpans + 1), 'bash'), undefined);

  const bySource = color();
  const full = 'k'.padEnd(commandSource, 'x');
  for (let index = 0; index < turnSource / commandSource - 1; index++) assert.ok(bySource(full, 'bash'));
  assert.equal(bySource(full + 'x', 'bash'), undefined);
  assert.ok(bySource(full.slice(0, -1), 'bash'));
  assert.equal(bySource('kk', 'bash'), undefined);
  assert.ok(bySource('k', 'bash'));
  assert.equal(bySource('k', 'bash'), undefined);

  const bySpans = color();
  assert.ok(bySpans('kx'.repeat(commandSpans), 'bash'));
  assert.ok(bySpans('kx'.repeat(turnSpans - commandSpans - 1), 'bash'));
  assert.equal(bySpans('kxk', 'bash'), undefined);
  assert.ok(bySpans('k', 'bash'));
});

test('a command that fails to tokenize is plain and still spends the turn source', () => {
  const failing = vi.fn<CodeTokenizer>(() => {
    throw new Error('no grammar');
  });
  const color = createCommandColorer(failing).turn();
  const { commandSource, turnSource } = CODE_LIMITS;
  for (let index = 0; index <= turnSource / commandSource; index++) {
    assert.equal(color(`${index}`.padEnd(commandSource, 'x'), 'bash'), undefined);
  }
  assert.equal(failing.mock.calls.length, turnSource / commandSource);
});

test('Activity commands get color on direct rows and run steps, and a host shell follows the platform', () => {
  const counted = vi.fn<CodeTokenizer>(letters);
  type Row = { title: string; shell?: CommandShell; commandColors?: number[]; steps?: Row[] };
  const rows: Row[] = [
    { title: 'k one', shell: 'host' },
    { title: '', steps: [{ title: 'two k', shell: 'bash' }, { title: 'k' }] },
  ];
  for (const [platform, grammar] of [
    ['win32', 'powershell'],
    ['darwin', 'bash'],
    ['linux', 'bash'],
  ] as const) {
    counted.mockClear();
    const [direct, run] = colorActivityCommands(rows, platform, createCommandColorer(counted));
    assert.equal(counted.mock.calls[0][1], grammar, platform);
    assert.deepEqual(direct.commandColors, [0, 1, 0]);
    assert.deepEqual(run.steps![0].commandColors, [4, 1, 0]);
    assert.equal(run.steps![1].commandColors, undefined);
  }
  assert.equal(rows[0].commandColors, undefined);
  assert.equal(colorActivityCommands(rows, 'linux', undefined), rows);
});

test('the command cache drops its least recently used command and leaves the fence cache alone', () => {
  const fences = createCodeHighlighter(letters);
  draw('k', 'bash', fences);
  const held = fences.cacheSize();
  const { commandCacheEntries: entries, commandCacheCharacters: characters, commandSource: source } = CODE_LIMITS;
  const grammar = 'bash';
  checkCacheLimits({ entries, characters, source, grammar }, (tokenize) => {
    const commands = createCommandColorer(tokenize);
    const read = (text: string) => {
      const colors = commands.turn()(text, grammar);
      assert.ok(colors?.length);
      return colors;
    };
    return { read, cacheSize: commands.cacheSize };
  });
  assert.deepEqual(fences.cacheSize(), held);
});

test('a fence with a heredoc keeps the string color on its body', () => {
  assert.equal(
    draw("cat <<'EOF'\nif x\nEOF\nls", 'bash'),
    '<span class="tok-name">cat </span>&lt;&lt;<span class="tok-string">&#39;EOF&#39;\nif x\nEOF</span>\n<span class="tok-name">ls</span>',
  );
});
