import { test } from 'vitest';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import {
  RETAINED_REQUESTS,
  cloneParserState,
  retainedRequestEvents,
  withRetainedRequestEvents,
} from './parserstate.ts';

const keys = (count: number) => Array.from({ length: count }, (unused, at) => `claude:m${at}`);
const events = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, { output: name }]));

test('the retained window keeps the newest request keys and drops the rest', () => {
  const queue = keys(20);
  const kept = retainedRequestEvents(queue, events(queue));
  assert.deepEqual(Object.keys(kept), queue.slice(-RETAINED_REQUESTS));
});

test('a window already inside the limit is returned as it stands', () => {
  const queue = keys(RETAINED_REQUESTS);
  const held = events(queue);
  assert.equal(retainedRequestEvents(queue, held), held);
});

test('a chosen limit bounds the window instead of the shared one', () => {
  const queue = keys(20);
  assert.deepEqual(Object.keys(retainedRequestEvents(queue, events(queue), 3)), queue.slice(-3));
});

test('an empty queue names nothing to keep, so the window is left alone', () => {
  const held = events(keys(20));
  assert.equal(
    retainedRequestEvents([], held),
    held,
    'dropping every event would turn the next revision into a second request',
  );
});

test('a state without a window is returned unchanged', () => {
  const plain = { seenRequestKeys: keys(20), closedTurns: 2 };
  assert.equal(withRetainedRequestEvents(plain), plain);
  assert.equal(withRetainedRequestEvents(undefined), undefined);
  assert.equal(withRetainedRequestEvents('state'), 'state');
  const listed = { seenRequestKeys: keys(20), requestEvents: [1, 2] };
  assert.equal(withRetainedRequestEvents(listed), listed);
});

test('trimming a saved state bounds its window and leaves its queue alone', () => {
  const queue = keys(20);
  const state = { seenRequestKeys: queue, closedTurns: 2, requestEvents: events(queue) };
  const trimmed = withRetainedRequestEvents(state);

  assert.deepEqual(Object.keys(trimmed.requestEvents), queue.slice(-RETAINED_REQUESTS));
  assert.deepEqual(trimmed.seenRequestKeys, queue, 'the queue of counted requests is not the window');
  assert.equal(trimmed.closedTurns, 2);
  assert.equal(Object.keys(state.requestEvents).length, 20, 'the state handed over is not edited');
});

test('a cloned parser state answers size and membership on every set it holds', () => {
  // A Claude session state holds the commits it has seen as a set, and a nested usage state
  // holds the requests it has counted. A copy that is not a set throws on the first read.
  const state = { committed: new Set(['abc123']), usageState: { seenRequests: new Set(['claude:msg_1']) } };
  const copy = cloneParserState(state);

  assert.equal(copy.committed.size, 1);
  assert.equal(copy.committed.has('abc123'), true);
  assert.equal(copy.usageState.seenRequests.has('claude:msg_1'), true);
  copy.committed.add('def456');
  copy.usageState.seenRequests.add('claude:msg_2');
  assert.equal(state.committed.size, 1, 'the state handed over is not edited');
  assert.equal(state.usageState.seenRequests.size, 1, 'the state handed over is not edited');
});

function runHeapScript(contents: string): string {
  const script = buildSync({
    stdin: { contents, resolveDir: __dirname },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  }).outputFiles[0].text;
  return execFileSync(process.execPath, ['--expose-gc', '--input-type=commonjs', '-'], {
    input: script,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

test(
  'the Claude usage reducer keeps tool result ids without retaining their lines',
  { tags: ['subprocess'], timeout: 60_000 },
  () => {
    const result = runHeapScript(`
        const assert = require('node:assert/strict');
        const { createClaudeUsageLineReducer } = require('./transcript.ts');
        const ids = Array.from({ length: 128 }, (_, index) => 'toolu_' + String(index).padStart(26, '0'));

        function resultLine(id, size) {
          const start = '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"' + id + '","content":"';
          const end = '"}]}}';
          const bytes = Buffer.alloc(size, 'x');
          bytes.write(start);
          bytes.write(end, size - end.length);
          return bytes.toString();
        }

        function fill(reducer, size) {
          for (const id of ids) reducer.pushLine(resultLine(id, size));
        }

        function heapUsed() {
          // V8 keeps the subject of the last regular expression match.
          /x/.test('x');
          global.gc();
          global.gc();
          return process.memoryUsage().heapUsed;
        }

        function measure(size) {
          const reducer = createClaudeUsageLineReducer();
          const before = heapUsed();
          fill(reducer, size);
          const snapshot = reducer.snapshot();
          return { reducer, snapshot, growth: heapUsed() - before };
        }

        fill(createClaudeUsageLineReducer(), 256);
        const small = measure(256);
        const large = measure(128 * 1024);
        assert.deepEqual(small.snapshot.seenToolResults, ids);
        assert.deepEqual(large.snapshot.seenToolResults, ids);
        console.log(JSON.stringify({ smallGrowth: small.growth, largeGrowth: large.growth }));
      `);
    const { smallGrowth, largeGrowth } = JSON.parse(result) as HeapGrowth;
    assert.ok(
      largeGrowth - smallGrowth <= 4 * 1024 ** 2,
      `Heap grew by ${smallGrowth} bytes with small lines and ${largeGrowth} bytes with large lines`,
    );
  },
);

const measureHeapScript = String.raw`
const assert = require('node:assert/strict');
const { StringDecoder } = require('node:string_decoder');

// Join short decoded chunks to keep the flat source on the JavaScript heap.
function decode(bytes) {
  const decoder = new StringDecoder('utf8');
  const parts = [];
  for (let start = 0; start < bytes.length; start += 16 * 1024) {
    parts.push(decoder.write(bytes.subarray(start, start + 16 * 1024)));
  }
  parts.push(decoder.end());
  return parts.join('');
}

function flat(prefix, size, suffix = '', fill = 'x') {
  const start = Buffer.from(prefix);
  const end = Buffer.from(suffix);
  const bytes = Buffer.alloc(Math.max(size, start.length + end.length), fill);
  start.copy(bytes);
  end.copy(bytes, bytes.length - end.length);
  return decode(bytes);
}

function json(record) {
  return decode(Buffer.from(JSON.stringify(record)));
}

function heapUsed() {
  // V8 keeps the subject of the last regular expression match.
  /x/.test('x');
  global.gc();
  global.gc();
  return process.memoryUsage().heapUsed;
}

// A shape that keeps one stored field names the field that holds its source.
// A Git shape keeps the whole reader, so it names the Git output.
async function measure(make, count = 128) {
  async function fill(size) {
    const kept = [];
    const expected = [];
    for (let index = 0; index < count; index++) {
      const [value, want] = await make(index, size);
      kept.push(value);
      expected.push(want);
    }
    return { kept, expected };
  }
  await fill(256);
  async function read(size) {
    const before = heapUsed();
    const state = await fill(size);
    return { ...state, growth: heapUsed() - before };
  }
  const small = await read(256);
  const large = await read(16 * 1024 ** 2 / count);
  const valueOf = (value) => typeof value === 'function' ? value() : value;
  assert.deepEqual(small.kept.map(valueOf), small.expected);
  assert.deepEqual(large.kept.map(valueOf), small.expected);
  return { smallGrowth: small.growth, largeGrowth: large.growth };
}

async function run(shapes) {
  const results = {};
  for (const [shape, make, count] of shapes) {
    try {
      results[shape] = await measure(make, count);
    } catch (error) {
      throw new Error(shape, { cause: error });
    }
  }
  console.log(JSON.stringify(results));
}
`;

const claudeHeapScript = String.raw`
const { createClaudeRelationshipReducer, createClaudeSessionReducer } = require('./transcript.ts');
const timestamp = '2026-09-02T04:08:19.000Z';
const parent = { file: '/repo/parent.jsonl', sessionId: 'parent' };
const toolId = (n) => 'toolu_' + String(n).padStart(26, '0');
const agentId = (n) => 'a' + n.toString(16).padStart(16, '0');
const user = (content, fields = {}) => ({
  type: 'user', timestamp, message: { role: 'user', content }, ...fields,
});
const launch = (id, name = 'Agent') => ({
  type: 'assistant', timestamp, message: { role: 'assistant', model: 'claude-sonnet-4-6',
    content: [{ type: 'tool_use', id, name, input: name === 'Agent'
      ? { description: 'Review', prompt: 'Review', run_in_background: true }
      : { command: 'claude --bg review' } }] },
});
const result = (id, content, fields) => user([{ type: 'tool_result', tool_use_id: id, content }], fields);
const taskNotice = (id, task, status, size) => user(
  flat('<task-notification><task-id>' + task + '</task-id><tool-use-id>' + id + '</tool-use-id><status>' +
    status + '</status><summary>', size, '</summary></task-notification>'),
  { origin: { kind: 'task-notification' } },
);
const agentResult = (id, child, background, size) => result(id, background
  ? flat('Async agent launched successfully.\nagentId: ' + child + '\n', size)
  : flat('', size, '\nagentId: ' + child + '\n<usage>\nsubagent_tokens: 100\ntool_uses: 1\nduration_ms: 50\n</usage>'),
);

function dispatchName(n, size) {
  const reducer = createClaudeRelationshipReducer(parent);
  const id = toolId(n);
  const sessionId = n.toString(16).padStart(8, '0');
  const name = 'Réviser la branche ' + n;
  reducer.apply(json(launch(id, 'Bash')));
  reducer.apply(json(result(id, '', {
    toolUseResult: { stdout: flat('backgrounded · ' + sessionId + ' · ' + name + '\n', size) },
  })));
  return [reducer.state().dispatches[0]?.[1][0].name, name];
}

function timeline() {
  const reducer = createClaudeSessionReducer('session', { childTranscript: true });
  reducer.pushLine(json(user('Review the branch')));
  return reducer;
}

function completionId(field) {
  return (n, size) => {
    const reducer = timeline();
    const tool = n === 0 ? 'toolu_雪' : toolId(n);
    const task = n === 0 ? 'agent-雪' : agentId(n);
    reducer.pushLine(json(taskNotice(tool, task, 'completed', size)));
    const completion = reducer.snapshot().taskEvidence?.completions[0];
    return [completion?.[field], field === 'toolId' ? tool : task];
  };
}

function timelineResult(background) {
  return (n, size) => {
    const reducer = timeline();
    const tool = toolId(n);
    const child = agentId(n);
    reducer.pushLine(json(launch(tool)));
    reducer.pushLine(json({ ...agentResult(tool, child, background, size), isSidechain: true, agentId: 'session' }));
    const state = reducer.snapshot();
    return [state.cur?.agents[0]?.id, child];
  };
}

function related(kind, field) {
  return (n, size) => {
    const reducer = createClaudeRelationshipReducer(parent);
    const tool = toolId(n);
    const child = agentId(n);
    reducer.apply(json(launch(tool)));
    reducer.apply(json(kind === 'notice'
      ? taskNotice(tool, child, 'completed', size)
      : agentResult(tool, child, kind === 'background', size)));
    const row = reducer.state().children[0];
    return field === 'tool' ? [row?.[1][0], tool] : [row?.[0], child];
  };
}

function notified(field) {
  return (n, size) => {
    const reducer = timeline();
    const tool = n === 0 ? 'toolu_雪' : toolId(n);
    const child = n === 0 ? 'agent-雪' : agentId(n);
    reducer.pushLine(json({ ...launch(tool), isSidechain: true, agentId: 'session' }));
    reducer.pushLine(json(taskNotice(tool, child, 'completed', size)));
    const state = reducer.snapshot();
    if (field === 'agent') return [state.cur?.agents[0]?.id, child];
    if (field === 'pending') return [state.subagents?.pending[0]?.key, child];
    return [state.subagents?.agents[0]?.[0], child];
  };
}

// Older V8 retains the source of a map or set key, so some shapes fail only there.
const relationships = [
  ['dispatch name', dispatchName],
  ['relationship background agent id', related('background'), 4],
  ['relationship foreground agent id', related('foreground'), 4],
  ['relationship notice task id', related('notice'), 4],
  ['relationship notice tool id', related('notice', 'tool'), 4],
];
const claudeTimeline = [
  ['completion tool id', completionId('toolId')],
  ['completion task id', completionId('taskId')],
  ['background agent result id', timelineResult(true)],
  ['foreground agent result id', timelineResult(false)],
  ['timeline notice agent id', notified('agent'), 4],
  ['timeline notice result key', notified('result'), 4],
  ['timeline notice pending key', notified('pending'), 4],
];
`;

const gitHeapScript = String.raw`
const { RepositoryCommits } = require('./gitcommits.ts');

function gitAnswer(shape) {
  return async (n, size) => {
    const dir = '/repo';
    const from = Date.parse('2026-09-02T04:08:18.000Z');
    const to = from + 2000;
    const when = '2026-09-02T04:08:19.000Z';
    const sha = n.toString(16).padStart(40, 'a');
    const source = 'topic/réviser-la-branche-' + n;
    const branch = 'work/réviser-la-branche-' + n;
    const subject = 'Réviser la branche ' + n;
    const shortSha = sha.slice(0, 8);
    const merge = shape.startsWith('landing');
    const candidate = shape === 'candidate log';
    const exact = shape === 'exact log';
    const point = shape === 'landing pointing refs';
    const branchRead = shape === 'window branch' || shape === 'landing current branch';
    const checkoutRead = shape === 'landing reflog';
    const head = branchRead || checkoutRead ? branch : 'main';
    const log = (long) => flat('\x1e' + sha + '\x00' + when + '\x00' + subject + '\n', long ? size : 256);
    const selector = 'HEAD@{' + when + '}\n';
    const landing = 'merge ' + (point ? sha : source) + ': Fast-forward\x00' + sha + '\x00' + selector;
    const checkout = 'checkout: moving from ' + branch + ' to main\x00' + sha + '\x00' + selector;
    const intent = { dir: exact ? '/outside' : dir, from, to, expected: 1, ...(exact ? { witnessedSha: shortSha } : {}) };
    const commits = candidate ? [{
      sha: shortSha, subject: 'Printed subject', at: from, dir: null,
      candidates: { complete: true, dirs: [dir] },
      headers: [{ subject, head: { kind: 'branch', name: head }, files: null, added: null, removed: null }],
    }] : [];
    const turn = { commits, agents: [], ...(merge ? { landingIntents: [intent] } : { commitIntents: candidate ? [] : [intent] }) };
    let notify;
    const reader = new RepositoryCommits({
      async run(path, args) {
        if (args.includes('--git-common-dir')) return path === dir ? '/repo/.git\n/repo/.git\n/repo\n' : '';
        if (args.includes('--abbrev-ref')) return branchRead ? flat(branch, size, '\n', ' ') : 'main\n';
        if (args[1]?.startsWith('--disambiguate=')) return sha + '\n';
        if (args.includes('--no-walk')) return log(exact || candidate);
        if (args.includes('--points-at')) return flat(source + '\n', size);
        if (args.includes('--format=%s')) {
          return flat(subject + '\n', shape === 'landing subject' ? size : 256);
        }
        if (args[1] === '-g') {
          if (path !== dir) return '';
          if (!merge) return 'commit: created\x00' + sha + '\x00' + selector;
          return flat((checkoutRead ? checkout : '') + landing, checkoutRead ? size : 256);
        }
        return log(shape === 'window log');
      },
    }, () => notify());
    async function apply() {
      await new Promise((resolve) => {
        notify = resolve;
        reader.apply([turn], [dir]);
      });
    }
    await apply();
    if (exact) await apply();
    const shown = () => {
      reader.apply([turn], [dir]);
      const row = merge ? turn.landings[0] : turn.commits[0];
      return {
        sha: row.sha, subject: row.subject, branch: row.head?.name, dir: row.dir,
        ...(merge ? { from: row.from, mergedBranch: row.mergedBranch } : {}),
      };
    };
    return [shown, {
      sha: shortSha, subject, branch: exact ? undefined : head, dir,
      ...(merge ? { from: point ? sha : source, mergedBranch: source } : {}),
    }];
  };
}

const git = [
  'window log',
  'window branch',
  'exact log',
  'candidate log',
  'landing reflog',
  'landing current branch',
  'landing subject',
  'landing pointing refs',
].map((shape) => [shape, gitAnswer(shape), 4]);
`;

const codexHeapScript = String.raw`
const { createCodexSessionReducer } = require('./codex.ts');
const timestamp = '2026-09-02T04:08:19.000Z';
const item = (type, rest) => json({ type: 'response_item', timestamp, payload: { type, ...rest } });
const event = (type, rest) => json({ type: 'event_msg', timestamp, payload: { type, ...rest } });

function openTurn(reducer) {
  reducer.pushLine(event('task_started', { turn_id: 'turn' }));
  reducer.pushLine(event('user_message', { message: 'Review the branch' }));
}

function catalog(field, kind) {
  return (n, size) => {
    const reducer = createCodexSessionReducer('session');
    const name = 'réviser-la-branche-' + n;
    const description = 'Réviser le contenu de la branche ' + n;
    const path = '/repo/skills/' + name + '/SKILL.md';
    const published = flat('<skills_instructions>\n- ' + name + ': ' + description +
      ' (file: ' + path + ')\n', size, '\n</skills_instructions>');
    reducer.pushLine(item('message', { role: 'developer', content: [{ type: 'input_text', text: published }] }));
    const expected = { name, description, fullDescription: description, path };
    if (kind === 'turn') {
      openTurn(reducer);
      reducer.pushLine(event('item_completed', { item: {
        type: 'CommandExecution', id: 'exec', command: ['cat', path], parsed_cmd: [{ type: 'unknown', cmd: 'cat ' + path }], cwd: '/repo', status: 'completed', exit_code: 0,
      } }));
      const use = reducer.snapshot().open?.skillUses[0];
      return [use?.[field], expected[field]];
    }
    const skills = reducer.snapshot().skillCatalog;
    if (field === 'key') return [skills.keys().next().value, name];
    return [[...skills.values()][0]?.[field], expected[field]];
  };
}

const codex = [
  ['catalog key', catalog('key', 'absolute'), 4],
  ['catalog name', catalog('name', 'absolute'), 4],
  ['catalog description', catalog('description', 'absolute'), 4],
  ['catalog full description', catalog('fullDescription', 'absolute'), 4],
  ['catalog absolute path', catalog('path', 'absolute'), 4],
  ['turn skill name', catalog('name', 'turn'), 4],
  ['turn skill description', catalog('description', 'turn'), 4],
  ['turn skill full description', catalog('fullDescription', 'turn'), 4],
  ['turn skill path', catalog('path', 'turn'), 4],
];
`;

interface HeapGrowth {
  smallGrowth: number;
  largeGrowth: number;
}

function heapFailures(script: string, group: string): string[] {
  const results = JSON.parse(
    runHeapScript(
      measureHeapScript +
        script +
        '\nrun(' +
        group +
        ').catch((error) => { console.error(error); process.exitCode = 1; });',
    ),
  ) as Record<string, HeapGrowth>;
  return Object.entries(results)
    .filter(([, { smallGrowth, largeGrowth }]) => largeGrowth - smallGrowth > 4 * 1024 ** 2)
    .map(
      ([shape, { smallGrowth, largeGrowth }]) =>
        `${shape} grew by ${smallGrowth} bytes with small inputs and ${largeGrowth} bytes with large inputs`,
    );
}

test(
  'Claude relationships keep parsed fields without retaining their sources',
  { tags: ['subprocess'], timeout: 60_000 },
  () => {
    assert.deepEqual(heapFailures(claudeHeapScript, 'relationships'), []);
  },
);

test(
  'the Claude timeline keeps parsed fields without retaining their sources',
  { tags: ['subprocess'], timeout: 60_000 },
  () => {
    assert.deepEqual(heapFailures(claudeHeapScript, 'claudeTimeline'), []);
  },
);

test(
  'Git answers keep parsed fields without retaining their sources',
  { tags: ['subprocess'], timeout: 60_000 },
  () => {
    assert.deepEqual(heapFailures(gitHeapScript, 'git'), []);
  },
);

test('Codex keeps parsed fields without retaining their sources', { tags: ['subprocess'], timeout: 60_000 }, () => {
  assert.deepEqual(heapFailures(codexHeapScript, 'codex'), []);
});
