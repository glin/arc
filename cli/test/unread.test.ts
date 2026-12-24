import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as files from 'node:fs/promises';
import * as path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { readCodexSession } from '../../extension/src/codex.ts';
import * as requests from '../../extension/src/sessionrequests.ts';
import { exactFileRevision } from '../../extension/src/sessionreads.ts';
import { tempDir } from '../../extension/src/temproot.ts';
import { revisionOf } from '../../extension/src/transcript.ts';
import { toCard, TURN_QUIET_MS } from '../../extension/src/turncard.ts';
import { claudeLoopWake } from '../../extension/src/turnfixtures.ts';
import { runSessions } from '../src/sessions.ts';

vi.mock('node:fs/promises', { spy: true });
const runtime = vi.hoisted(() => ({ decoder: true }));
vi.mock('node:zlib', async (original) => {
  const zlib = await original<typeof import('node:zlib')>();
  return {
    ...zlib,
    get createZstdDecompress() {
      return runtime.decoder ? Reflect.get(zlib, 'createZstdDecompress') : undefined;
    },
  };
});

const sessionId = 'a2e632f7-2520-4d6d-ad0b-870a6f44ace1';
const token = 'a'.repeat(32);
const windowId = 'b'.repeat(24);
const clock = Date.parse('2026-09-04T12:00:00Z');
const at = (seconds: number) => new Date(clock + seconds * 1000).toISOString();
const jsonl = (rows: unknown[]) => Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
const encode: ((input: Buffer) => Buffer) | undefined = Reflect.get(zlib, 'zstdCompressSync');

beforeEach(() => {
  vi.stubEnv('ARC_SESSION_NONCE', token);
  vi.stubEnv('CODEX_THREAD_ID', undefined);
  vi.stubEnv('ARC_WINDOW', windowId);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(clock + 5 * 60_000);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const claudePrompt = (cwd: string, number: number, seconds = number * 3) => ({
  type: 'user',
  timestamp: at(seconds),
  uuid: `prompt-${number}`,
  promptId: `prompt-${number}`,
  sessionId,
  cwd,
  message: { role: 'user', content: `prompt ${number}` },
});

const claudeAnswer = (number: number, text: string, seconds = number * 3 + 1, stop = 'end_turn') => ({
  type: 'assistant',
  timestamp: at(seconds),
  uuid: `reply-${number}-${seconds}`,
  message: {
    id: `reply-${number}-${seconds}`,
    role: 'assistant',
    content: [{ type: 'text', text }],
    stop_reason: stop,
  },
});

const claudeTurn = (cwd: string, number: number, seconds = number * 3) => [
  claudePrompt(cwd, number, seconds),
  claudeAnswer(number, `answer ${number}`, seconds + 1),
];

const event = (type: string, seconds: number, fields = {}) => ({
  type: 'event_msg',
  timestamp: at(seconds),
  payload: { type, ...fields },
});

const codexOpening = (cwd: string, fields = {}, seconds = 0) => ({
  type: 'session_meta',
  timestamp: at(seconds),
  payload: { id: sessionId, cwd, source: 'cli', ...fields },
});

const codexAnswer = (text: string, seconds: number) => ({
  type: 'response_item',
  timestamp: at(seconds),
  payload: {
    type: 'message',
    id: `reply-${seconds}`,
    role: 'assistant',
    phase: 'final_answer',
    content: [{ type: 'output_text', text }],
  },
});

const codexPrompt = (number: number, seconds = number * 3) => [
  event('task_started', seconds, { turn_id: `prompt-${number}` }),
  event('user_message', seconds, { message: `prompt ${number}` }),
];

const codexTurn = (number: number, seconds = number * 3) => [
  ...codexPrompt(number, seconds),
  event('task_complete', seconds + 1, { turn_id: `prompt-${number}`, last_agent_message: `answer ${number}` }),
];

function fixture(agent: 'claude' | 'codex', records: (cwd: string) => unknown[], compress?: (body: Buffer) => Buffer) {
  const cwd = tempDir('arc-unread-');
  const file = path.join(cwd, `rollout-fixture-${sessionId}.jsonl${compress ? '.zst' : ''}`);
  const body = jsonl(records(cwd));
  fs.writeFileSync(file, compress ? compress(body) : body);
  const stat = fs.statSync(file, { bigint: true });
  const { dev, ino, size } = revisionOf(stat);
  const snapshot: requests.SessionUnreadSnapshot = {
    source: { file, agent, sessionId, cwd, dev, ino, size },
    roots: [cwd],
    revision: exactFileRevision(stat),
    since: 0,
    read: [],
    agentRead: [],
  };
  return { file, cwd, snapshot };
}

async function output(): Promise<Awaited<ReturnType<typeof import('../src/unread.ts').readUnread>>> {
  return JSON.parse(await runSessions('session', ['--unread', '--json']));
}

test.each(['claude', 'codex'] as const)(
  '%s unread reads all 60 turns beyond a large newest tool result',
  async (agent) => {
    const { snapshot } = fixture(agent, (cwd) => {
      if (agent === 'claude') {
        const turns: unknown[] = Array.from({ length: 60 }, (_, index) => claudeTurn(cwd, index + 1)).flat();
        const big = {
          type: 'user',
          timestamp: at(179),
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'large', content: 'x'.repeat(768 * 1024) }],
          },
        };
        turns.splice(turns.length - 1, 0, big);
        return turns;
      }
      const turns: unknown[] = Array.from({ length: 60 }, (_, index) => codexTurn(index + 1)).flat();
      turns.splice(turns.length - 1, 0, {
        type: 'response_item',
        timestamp: at(181),
        payload: { type: 'function_call_output', call_id: 'large', output: 'x'.repeat(768 * 1024) },
      });
      return [codexOpening(cwd), ...turns];
    });
    const request = vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
    const json = await output();
    const text = await runSessions('session', [sessionId, '--unread', '--window', windowId]);
    assert.deepEqual([json.turnCount, json.responseCount], [60, 60]);
    assert.deepEqual(
      json.turns.map((turn) => turn.responses),
      Array.from({ length: 60 }, (_, index) => [`answer ${index + 1}`]),
    );
    assert.match(text, /^Unread turns: 60\. Responses: 60\./);
    assert.deepEqual(
      [...text.matchAll(/^prompt (\d+)$/gm)].map((match) => match[0]),
      json.turns.map((turn) => turn.prompt),
    );
    assert.deepEqual(
      [...text.matchAll(/^answer (\d+)$/gm)].map((match) => match[0]),
      json.turns.flatMap((turn) => turn.responses),
    );
    assert.deepEqual(request.mock.calls, [
      ['session-unread', { sessionId: undefined, token }, windowId],
      ['session-unread', { sessionId, token }, windowId],
    ]);
  },
);

test('an unread request names the Codex thread that runs the command', async () => {
  vi.stubEnv('CODEX_THREAD_ID', 'thread-1');
  const request = vi.spyOn(requests, 'requestWindow').mockRejectedValue(new Error('stop here'));
  await assert.rejects(runSessions('session', ['--unread']), /stop here/);
  assert.deepEqual(request.mock.calls[0][1], { sessionId: undefined, token, threadId: 'thread-1' });
});

test('plain unread keeps the middle of an answer larger than 1 MiB', async () => {
  const middle = 'Middle of the recorded answer';
  const answer = 'x'.repeat(768 * 1024) + middle + 'y'.repeat(768 * 1024);
  const { snapshot } = fixture('claude', (cwd) => [claudePrompt(cwd, 1), claudeAnswer(1, answer)]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  const [response] = (await output()).turns[0].responses;
  assert.ok(response.includes(middle));
  assert.equal(response.length, answer.length);
});

test.skipIf(!encode)('compressed unread reads 60 turns when the file name supplies the session ID', async () => {
  const { snapshot } = fixture(
    'codex',
    (cwd) => [
      codexOpening(cwd, { id: undefined }),
      ...Array.from({ length: 60 }, (_, index) => codexTurn(index + 1)).flat(),
    ],
    encode,
  );
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  const result = await output();
  assert.deepEqual([result.sessionId, result.turnCount, result.responseCount], [sessionId, 60, 60]);
  assert.deepEqual(
    result.turns.map((turn) => turn.responses[0]),
    Array.from({ length: 60 }, (_, index) => `answer ${index + 1}`),
  );
});

test('opening only the newest card leaves both older turns unread', async () => {
  const { snapshot } = fixture('claude', (cwd) => [1, 2, 3].flatMap((n) => claudeTurn(cwd, n)));
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  snapshot.read = [Date.parse(at(9))];
  assert.deepEqual(
    (await output()).turns.map((turn) => turn.prompt),
    ['prompt 1', 'prompt 2'],
  );
  snapshot.read = [];
  assert.equal((await output()).turnCount, 3);
  snapshot.since = Date.parse(at(10));
  assert.equal((await output()).turnCount, 0);
  snapshot.readTo = 0;
  assert.equal((await output()).turnCount, 3);
});

test('unread sorts backward clocks and preserves file order for ties', async () => {
  const { snapshot } = fixture('claude', (cwd) => [
    ...claudeTurn(cwd, 1, 21),
    ...claudeTurn(cwd, 2, 18),
    ...claudeTurn(cwd, 3, 21),
    claudePrompt(cwd, 4, 19),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  assert.deepEqual(
    (await output()).turns.map((turn) => turn.prompt),
    ['prompt 2', 'prompt 4', 'prompt 1', 'prompt 3'],
  );
  assert.equal((await output()).turns[1].status, 'stopped');
});

test('unread returns every response once, including a distinct completion summary', async () => {
  const { snapshot } = fixture('codex', (cwd) => [
    codexOpening(cwd),
    ...codexPrompt(1, 1),
    codexAnswer('first', 2),
    codexAnswer('second', 3),
    event('task_complete', 4, { turn_id: 'prompt-1', last_agent_message: 'final' }),
    ...codexPrompt(2, 5),
    codexAnswer('initial', 6),
    codexAnswer('matching', 7),
    event('task_complete', 8, { turn_id: 'prompt-2', last_agent_message: 'matching' }),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  assert.deepEqual(
    (await output()).turns.map((turn) => turn.responses),
    [
      ['first', 'second', 'final'],
      ['initial', 'matching'],
    ],
  );
});

test('Claude unread drops scheduled wakes and answers marked as no response', async () => {
  const { snapshot } = fixture('claude', (cwd) => [
    claudePrompt(cwd, 1, 1),
    claudeAnswer(1, 'first', 2),
    claudeAnswer(1, 'second', 3),
    claudeAnswer(1, 'No response requested.', 4),
    claudeLoopWake('automatic prompt', at(5), 'wake-1'),
    claudeAnswer(2, 'automatic reply', 6),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  assert.deepEqual(
    (await output()).turns.map((turn) => turn.responses),
    [['first', 'second']],
  );
});

test.each(['claude', 'codex'] as const)(
  '%s unread excludes running turns and retains terminal outcomes',
  async (agent) => {
    const { snapshot, file } = fixture(agent, (cwd) =>
      agent === 'claude'
        ? [claudePrompt(cwd, 1), claudeAnswer(1, 'unfinished', 4, '')]
        : [codexOpening(cwd), ...codexPrompt(1), codexAnswer('unfinished', 4)],
    );
    const request = vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
    const statuses = async () => (await output()).turns.map((turn) => turn.status);
    assert.deepEqual(await statuses(), []);
    snapshot.stoppedAt = Date.parse(at(5));
    assert.deepEqual(await statuses(), ['stopped']);
    const initial = fs.readFileSync(file);
    request.mockImplementationOnce(async () => {
      const next = agent === 'claude' ? claudeAnswer(1, 'still running', 6, '') : codexAnswer('still running', 6);
      fs.appendFileSync(file, jsonl([next]));
      return snapshot;
    });
    assert.deepEqual(await statuses(), []);
    fs.writeFileSync(file, initial);
    delete snapshot.stoppedAt;
    vi.setSystemTime(Date.parse(at(4)) + TURN_QUIET_MS + 1);
    assert.deepEqual(await statuses(), ['stopped']);
    vi.setSystemTime(clock + 5 * 60_000);
    const interrupted =
      agent === 'claude'
        ? {
            ...claudePrompt(snapshot.source.cwd!, 2, 6),
            message: { role: 'user', content: '[Request interrupted by user]' },
          }
        : event('turn_aborted', 6, { turn_id: 'prompt-1', reason: 'interrupted' });
    fs.appendFileSync(file, jsonl([interrupted]));
    assert.deepEqual(await statuses(), ['interrupted']);
    const failure =
      agent === 'claude'
        ? { ...claudeAnswer(1, 'API error', 6), isApiErrorMessage: true }
        : event('task_complete', 6, { turn_id: 'prompt-1', error: { message: 'API error' } });
    fs.writeFileSync(file, Buffer.concat([initial, jsonl([failure])]));
    assert.deepEqual(await statuses(), ['failed']);
  },
);

test('an append between the window reply and file open reopens an acknowledged turn', async () => {
  const { file, snapshot } = fixture('claude', (cwd) => claudeTurn(cwd, 1));
  snapshot.agentRead = [[Date.parse(at(3)), 'prompt-1']];
  const request = vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  assert.equal((await output()).turnCount, 0);
  request.mockImplementationOnce(async () => {
    fs.appendFileSync(file, jsonl([{ type: 'system', timestamp: at(6), subtype: 'informational' }]));
    return snapshot;
  });
  assert.deepEqual(
    (await output()).turns.map((turn) => turn.responses),
    [['answer 1']],
  );
});

async function afterOpen(change: () => void) {
  const { open } = await vi.importActual<typeof files>('node:fs/promises');
  vi.mocked(files.open).mockImplementationOnce(async (...args) => {
    const handle = await open(...args);
    const stat = handle.stat.bind(handle);
    handle.stat = (async (options) => {
      handle.stat = stat;
      const opened = await stat(options);
      change();
      return opened;
    }) as typeof handle.stat;
    return handle;
  });
}

test('plain unread stops at the size at open and refuses truncation or replacement before open', async () => {
  const { file, cwd, snapshot } = fixture('claude', (root) => claudeTurn(root, 1));
  const request = vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  await afterOpen(() => fs.appendFileSync(file, jsonl(claudeTurn(cwd, 2))));
  assert.equal((await output()).turnCount, 1);
  assert.equal((await output()).turnCount, 2);
  request.mockImplementationOnce(async () => {
    fs.truncateSync(file, jsonl([claudePrompt(cwd, 1)]).length);
    return snapshot;
  });
  await assert.rejects(output(), /session file was truncated/);
  fs.renameSync(file, file + '.previous');
  fs.writeFileSync(file, jsonl(claudeTurn(cwd, 3)));
  await assert.rejects(output(), /session file was replaced/);
});

test.skipIf(!encode)(
  'compressed unread refuses a changed extent, an incomplete frame, or a missing decoder',
  async () => {
    const { file, snapshot } = fixture('codex', (cwd) => [codexOpening(cwd), ...codexTurn(1)], encode);
    vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
    const initial = fs.readFileSync(file);
    await afterOpen(() => fs.appendFileSync(file, encode!(jsonl(codexTurn(2)))));
    await assert.rejects(output(), /compressed session file changed/);
    fs.writeFileSync(file, initial.subarray(0, initial.length - 1));
    snapshot.source.size = initial.length - 1;
    await assert.rejects(output(), /compressed session file is incomplete or damaged/);
    fs.writeFileSync(file, initial);
    runtime.decoder = false;
    try {
      await assert.rejects(output(), /runtime cannot decode compressed sessions/);
    } finally {
      runtime.decoder = true;
    }
  },
);

test('Claude unread qualifies the child opening after unrelated records and rejects a foreign scope', async () => {
  const parentSessionId = 'parent-session';
  const { file, cwd, snapshot } = fixture('claude', (root) => [
    { type: 'file-history-snapshot', timestamp: at(0) },
    ...claudeTurn(root, 1).map((row) => ({ ...row, sessionId: parentSessionId, isSidechain: true })),
  ]);
  Object.assign(snapshot.source, { childTranscript: true, parentSessionId });
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  assert.deepEqual(
    (await output()).turns.map((turn) => turn.responses),
    [['answer 1']],
  );
  fs.writeFileSync(
    file,
    jsonl([
      { type: 'file-history-snapshot', timestamp: at(0) },
      ...claudeTurn(cwd + '-foreign-repository', 1).map((row) => ({
        ...row,
        sessionId: parentSessionId,
        isSidechain: true,
      })),
    ]),
  );
  await assert.rejects(output(), /no longer matches this repository scope/);
});

test('unread Codex fork history matches the cards after delayed copied-turn classification', async () => {
  const { file, cwd, snapshot } = fixture('codex', (root) => [
    codexOpening(root, { forked_from_id: 'parent' }, 10),
    event('task_started', 1, { turn_id: 'prompt-0', started_at: clock + 1000 }),
    ...codexTurn(0, 1).slice(1),
    ...codexTurn(1, 11),
    ...Array.from({ length: 50 }, (_, n) => codexTurn(n + 2, 15 + n * 3)).flat(),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  const cards = () =>
    readCodexSession(file, sessionId, {
      tailBytes: fs.statSync(file).size,
      maxTurns: Number.MAX_SAFE_INTEGER,
    }).turns.map((turn) => ({ prompt: turn.prompt, responses: [turn.summary] }));
  assert.equal(cards()[0].prompt, 'prompt 1');
  fs.appendFileSync(
    file,
    jsonl([
      {
        type: 'turn_context',
        timestamp: at(165),
        payload: { turn_id: 'prompt-1', cwd, model: 'gpt-6.2-sol', current_date: '2026-09-03' },
      },
    ]),
  );
  const panelTurns = cards();
  assert.equal(panelTurns.length, 50);
  assert.equal(panelTurns[0].prompt, 'prompt 2');
  assert.deepEqual(
    (await output()).turns.map(({ prompt, responses }) => ({ prompt, responses })),
    panelTurns,
  );
});

test('unread Codex returns the assignment shown on a delegated turn card', async () => {
  const task = '/root/review';
  const assignment = 'Read the change and report the result.';
  const { file, snapshot } = fixture('codex', (cwd) => [
    codexOpening(cwd, { parent_thread_id: 'parent', thread_source: 'subagent', agent_path: task }),
    event('task_started', 1, { turn_id: 'delegated' }),
    {
      type: 'response_item',
      timestamp: at(2),
      payload: {
        type: 'agent_message',
        author: '/root',
        recipient: task,
        content: [
          {
            type: 'input_text',
            text: `Message Type: NEW_TASK\nTask name: ${task}\nSender: /root\nPayload:\n${assignment}`,
          },
        ],
      },
    },
    event('task_complete', 3, { turn_id: 'delegated', last_agent_message: 'Review complete.' }),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  const [turn] = readCodexSession(file, sessionId).turns;
  const card = toCard(turn, true);
  assert.equal(card.prompt, '');
  assert.equal(card.delegation, assignment);
  assert.deepEqual(
    (await output()).turns.map((turn) => turn.prompt),
    [card.delegation],
  );
});

test('unread reports access denial and refuses requests outside the launch window before connecting', async () => {
  const { snapshot } = fixture('claude', (cwd) => claudeTurn(cwd, 1));
  const request = vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  await assert.rejects(runSessions('session', ['--unread', '--turns', '1']), /Use --unread without --turns/);
  vi.stubEnv('ARC_SESSION_NONCE', undefined);
  await assert.rejects(output(), /only to an agent running in Arc/);
  vi.stubEnv('ARC_SESSION_NONCE', token);
  vi.stubEnv('ARC_WINDOW', undefined);
  await assert.rejects(runSessions('session', ['--unread', '--window', windowId]), /only to an agent running in Arc/);
  vi.stubEnv('ARC_WINDOW', windowId);
  await assert.rejects(runSessions('session', ['--unread', '--window', 'other-window']), /Omit --window/);
  assert.equal(request.mock.calls.length, 0);
  vi.mocked(files.open).mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
  await assert.rejects(output(), /Cannot open the session file \(EACCES\)/);
});
