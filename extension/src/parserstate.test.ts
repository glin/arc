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

test(
  'the Claude usage reducer keeps tool result ids without retaining their lines',
  { tags: ['subprocess'], timeout: 60_000 },
  () => {
    const script = buildSync({
      stdin: {
        contents: `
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
      `,
        resolveDir: __dirname,
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    }).outputFiles[0].text;
    const result = execFileSync(process.execPath, ['--expose-gc', '--input-type=commonjs', '-'], {
      input: script,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const { smallGrowth, largeGrowth } = JSON.parse(result) as { smallGrowth: number; largeGrowth: number };
    assert.ok(
      largeGrowth - smallGrowth <= 4 * 1024 ** 2,
      `Heap grew by ${smallGrowth} bytes with small lines and ${largeGrowth} bytes with large lines`,
    );
  },
);
