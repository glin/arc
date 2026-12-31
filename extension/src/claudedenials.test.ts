import { test } from 'vitest';
import assert from 'node:assert';
import {
  claudeBlockedCalls,
  claudeDenialFields,
  claudeDenialLines,
  claudeDenialReason,
  recordsClaudeBlock,
} from './claudedenials';
import { claudeDenialRecord } from './turnfixtures';

const denied = (tool_name: unknown, tool_input: unknown, tool_use_id: unknown = 'call-1') => ({
  tool_name,
  tool_use_id,
  tool_input,
});

test('a blocked call keeps its tool and the operation that an activity row shows, on one line', () => {
  assert.deepEqual(
    claudeBlockedCalls([
      denied('Bash', { command: 'curl -sL \\\n\t https://docs.example.com/guide\u0007', description: 'Read a guide' }),
      denied('WebFetch', { url: 'https://docs.example.com', prompt: 'Summarize' }, 'call-2'),
      denied('mcp__notes__save', { body: 'private body' }, 7),
      denied('Bash', 'not an object', 'x'.repeat(201)),
      denied('constructor', { command: 'unused' }, 'call-5'),
    ]),
    {
      calls: [
        { id: 'call-1', tool: 'Bash', operation: 'curl -sL \\ https://docs.example.com/guide' },
        { id: 'call-2', tool: 'WebFetch', operation: 'https://docs.example.com' },
        { id: null, tool: 'mcp__notes__save', operation: '' },
        { id: null, tool: 'Bash', operation: '' },
        { id: 'call-5', tool: 'constructor', operation: '' },
      ],
      more: 0,
    },
  );
  for (const absent of [undefined, null, [], {}, 'Bash', 3]) assert.equal(claudeBlockedCalls(absent), null);
});

test('the list keeps eight calls and counts every other entry, also one that names no tool', () => {
  const list = Array.from({ length: 11 }, (_, index) => denied('Bash', { command: `step ${index}` }, `call-${index}`));
  const read = claudeBlockedCalls([null, 5, { tool_input: {} }, denied(' ', {}), ...list])!;
  assert.deepEqual(
    read.calls.map((call) => call.operation),
    Array.from({ length: 8 }, (_, index) => `step ${index}`),
  );
  assert.equal(read.more, 7);
  assert.deepEqual(claudeDenialFields(claudeBlockedCalls([null])), { denials: [], moreDenials: 1 });
  assert.deepEqual(Object.keys(claudeDenialFields(claudeBlockedCalls(list.slice(0, 8)))), ['denials']);
  assert.deepEqual(claudeDenialFields(null), {});
});

test('a long tool name and operation are cut between characters', () => {
  const [call] = claudeBlockedCalls([denied('T'.repeat(101), { command: 'a'.repeat(298) + '😀😀' })])!.calls;
  assert.equal(call.tool, 'T'.repeat(99) + '…');
  assert.equal(call.operation, 'a'.repeat(298) + '…');
  const [exact] = claudeBlockedCalls([denied('T'.repeat(100), { command: 'a'.repeat(298) + '😀' })])!.calls;
  assert.equal(exact.tool, 'T'.repeat(100));
  assert.equal(exact.operation, 'a'.repeat(298) + '😀');
  assert.equal(claudeBlockedCalls([denied('Bash', { command: 'a\ud800b' })])!.calls[0].operation, 'a\ufffdb');
});

test.each(['a', '"', '漢', '😀', '\ud800'])(
  'a full list of %j stays inside 6 KiB and keeps its short texts',
  (char) => {
    const list = Array.from({ length: 8 }, (_, index) =>
      denied(char.repeat(100), { file_path: char.repeat(400), command: char.repeat(400) }, `call-${index}`),
    );
    const blocked = claudeBlockedCalls([...list.slice(1), denied('Read', { file_path: 'notes.md' }, 'short')])!;
    for (const read of [claudeBlockedCalls(list)!, blocked]) {
      const long = claudeDenialReason(claudeDenialRecord({ reason: `[${char.repeat(400)}].` }), 'call-1')!;
      const reasons = new Map(read.calls.map(({ id }) => [id!, id === 'short' ? 'Short' : long]));
      // Unknown tools take `command`, so each long call has a long operation.
      const fields = claudeDenialFields({ ...read, more: 2 ** 32 - 1 }, reasons);
      const { denials } = fields;
      assert.ok(Buffer.byteLength(JSON.stringify(fields)) <= 6 * 1024);
      assert.equal(denials!.length, 8);
      assert.ok(denials!.every((one) => one.operation.length >= 69 || one.operation === 'notes.md'));
      assert.ok(denials!.every((one) => !/\p{Cs}/u.test(one.operation + one.reason)));
    }
    assert.deepEqual(claudeDenialFields(blocked, new Map([['short', 'Short']])).denials!.at(-1), {
      tool: 'Read',
      operation: 'notes.md',
      reason: 'Short',
    });
  },
);

test('the limit of 6 KiB covers the field names and the count', () => {
  // Each longer tool name moves the list by eight bytes, so the names cross every distance from the limit.
  for (let length = 1; length <= 100; length++) {
    const calls = Array.from({ length: 8 }, (_, index) => ({
      id: `call-${index}`,
      tool: 'T'.repeat(length),
      operation: '"'.repeat(300),
    }));
    const fields = claudeDenialFields({ calls, more: 12 }, new Map(calls.map(({ id }) => [id, 'r'.repeat(300)])));
    assert.equal(fields.moreDenials, 12);
    assert.ok(Buffer.byteLength(JSON.stringify(fields)) <= 6 * 1024, `tool names of ${length} characters`);
  }
});

test('a denial record gives the reason between its lead and its advice, and any other layout gives none', () => {
  const read = (over: Parameters<typeof claudeDenialRecord>[0] = {}, change?: (row: any) => void) => {
    const row: any = claudeDenialRecord(over);
    change?.(row);
    return claudeDenialReason(row, 'call-1');
  };
  assert.equal(read(), 'Example Category');
  assert.equal(read({ after: ' One more sentence.' }), 'Example Category');
  assert.equal(read({ reason: '[Two\nlines].' }), 'Two lines');
  assert.equal(read({ reason: `[${'r'.repeat(301)}].` }), 'r'.repeat(299) + '…');
  for (const reason of ['', 'Example Category.', '[Example Category]', '[].', '[ ].', '[One]. [Two].', '[One]. More.'])
    assert.equal(read({ reason }), null, reason);
  const changes: Record<string, (row: any) => void> = {
    'another call': (row) => (row.message.content[0].tool_use_id = 'call-2'),
    'no error': (row) => (row.message.content[0].is_error = false),
    'block content': (row) => (row.message.content[0].content = [{ type: 'text', text: 'x' }]),
    'text before the lead': (row) => (row.message.content[0].content = ` ${row.message.content[0].content}`),
    'no advice': (row) => delete row.toolRefusal.advice,
    'empty advice': (row) => (row.toolRefusal.advice = ''),
    'empty lead': (row) => (row.toolRefusal.lead = ''),
    'no refusal': (row) => delete row.toolRefusal,
    'another kind': (row) => (row.toolDenialKind = 'user-rejected'),
    'no kind': (row) => delete row.toolDenialKind,
    'an assistant record': (row) => (row.type = 'assistant'),
    'no content': (row) => delete row.message,
  };
  for (const [name, change] of Object.entries(changes)) assert.equal(read({}, change), null, name);
  for (const value of [null, 3, 'text', []]) assert.equal(claudeDenialReason(value, 'call-1'), null);
});

test('only a call that Claude itself denied counts as blocked', () => {
  for (const toolDenialKind of ['automode-blocked', 'permission-rule'])
    assert.ok(recordsClaudeBlock({ toolDenialKind }));
  for (const toolDenialKind of [
    'cancelled',
    'interrupted',
    'user-rejected',
    'automode-unavailable',
    'later-kind',
    undefined,
  ])
    assert.equal(recordsClaudeBlock({ toolDenialKind }), false, String(toolDenialKind));
});

test('the lines of one row name eight blocked calls and count every other one', () => {
  const calls = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `call-${from + index}`,
      tool: 'Bash',
      operation: `curl ${from + index}`,
      reason: index ? null : 'Example Category',
    }));
  const lines = (...workers: { calls: ReturnType<typeof calls>; more: number }[]) =>
    claudeDenialLines(workers, new Set()).split('\n');
  assert.deepEqual(lines({ calls: calls(0, 2), more: 0 }), [
    'Claude blocked Bash: curl 0. Reason: Example Category',
    'Claude blocked Bash: curl 1. The result gives no reason.',
  ]);
  const many = lines({ calls: calls(0, 6), more: 3 }, { calls: calls(6, 5), more: 0 });
  assert.equal(many.length, 9);
  assert.equal(many[7], 'Claude blocked Bash: curl 7. The result gives no reason.');
  assert.equal(many[8], '6 more blocked calls.');
  assert.deepEqual(
    lines({ calls: calls(0, 9), more: 0 }, { calls: calls(0, 9), more: 0 }).at(-1),
    '1 more blocked calls.',
  );
  assert.equal(
    claudeDenialLines(
      [{ calls: [{ id: null, tool: 'mcp__notes__save', operation: '', reason: null }], more: 0 }],
      new Set(),
    ),
    'Claude blocked mcp__notes__save. The result gives no reason.',
  );
  assert.equal(claudeDenialLines([], new Set()), '');
});
