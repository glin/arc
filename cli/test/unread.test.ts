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

async function turnAt(time: string | number, ...args: string[]) {
  return JSON.parse(await runSessions('session', ['--at', String(time), '--json', ...args])) as Awaited<
    ReturnType<typeof import('../src/unread.ts').readTurnAt>
  >;
}

const linkTo = (label: string, seconds: number, promptId: string) =>
  `[${label}](arc-session:${sessionId}#${clock + seconds * 1000}.${promptId})`;

const processEnd = (seconds: number) => ({ type: 'cost-state', startTime: clock, totalDuration: seconds * 1000 });

const queuedPrompt = (seconds: number, prompt: string) => ({
  type: 'attachment',
  timestamp: at(seconds),
  attachment: { type: 'queued_command', prompt, commandMode: 'prompt' },
});

test.each(['claude', 'codex'] as const)('%s --at returns the turn that holds a time', async (agent) => {
  const { snapshot } = fixture(agent, (cwd) =>
    agent === 'claude'
      ? [
          ...claudeTurn(cwd, 1, 3),
          claudePrompt(cwd, 2, 10),
          queuedPrompt(11, 'and this'),
          claudeAnswer(2, 'so far', 12, ''),
        ]
      : [
          codexOpening(cwd),
          ...codexTurn(1, 3),
          ...codexPrompt(2, 10),
          event('user_message', 11, { message: 'and this' }),
          codexAnswer('so far', 12),
        ],
  );
  snapshot.since = clock + 60_000;
  const request = vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  const first = {
    sessionId,
    turn: {
      startedAt: clock + 3000,
      promptId: 'prompt-1',
      status: 'done',
      prompt: 'prompt 1',
      responses: ['answer 1'],
      link: linkTo('answer 1', 3, 'prompt-1'),
      laterPrompts: [],
    },
  };
  // The start, the time between two turns in both forms, and the millisecond before the next start.
  for (const time of [at(3), at(7), clock + 7000, '2026-09-04T14:00:07+02:00', clock + 9999])
    assert.deepEqual(await turnAt(time), first, String(time));
  for (const time of [at(10), clock + 3_600_000])
    assert.deepEqual(await turnAt(time, sessionId), {
      sessionId,
      turn: {
        startedAt: clock + 10_000,
        promptId: 'prompt-2',
        status: 'running',
        prompt: 'prompt 2',
        responses: ['so far'],
        link: linkTo('so far', 10, 'prompt-2'),
        laterPrompts: ['and this'],
      },
    });
  const text = await runSessions('session', ['--at', at(11)]);
  for (const fact of [
    sessionId,
    'Turn prompt-2 (running)',
    at(10),
    linkTo('so far', 10, 'prompt-2'),
    'Prompt\nprompt 2',
    'Later prompt 1\nand this',
    'Response 1\nso far',
  ])
    assert.ok(text.includes(fact), fact);
  assert.deepEqual(request.mock.calls[0], ['session-unread', { sessionId: undefined, token }, windowId]);
  assert.deepEqual(request.mock.calls[5][1], { sessionId, token });

  assert.deepEqual(await turnAt(at(2)), {
    sessionId,
    turn: null,
    reason: 'This time is before the first recorded turn.',
  });
  snapshot.stoppedAt = clock + 15_000;
  const stopped = await turnAt(at(15));
  assert.equal(stopped.turn?.status, 'stopped');
  const ended = 'The process of the turn before this time ended earlier, so no turn holds this time.';
  assert.deepEqual(await turnAt(clock + 15_001), { sessionId, turn: null, reason: ended });
  assert.equal(await runSessions('session', ['--at', at(20)]), `Session ${sessionId}\nNo turn. ${ended}`);
});

test('--at keeps an answer after the end of the process in its turn', async () => {
  const { snapshot } = fixture('claude', (cwd) => [
    claudePrompt(cwd, 1, 1),
    claudeAnswer(1, 'first answer', 3),
    processEnd(20),
    {
      type: 'user',
      timestamp: at(100),
      uuid: 'notice',
      sessionId,
      cwd,
      origin: { kind: 'task-notification' },
      message: { role: 'user', content: '<task-notification>done</task-notification>' },
    },
    claudeAnswer(2, 'second answer', 101),
    claudePrompt(cwd, 3, 150),
    claudeAnswer(3, 'third answer', 151),
    processEnd(170),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  for (const seconds of [3, 101]) {
    const { turn } = await turnAt(at(seconds));
    assert.equal(turn?.promptId, 'prompt-1', String(seconds));
    assert.deepEqual(turn?.responses, ['first answer', 'second answer']);
  }
  assert.equal((await turnAt(at(170))).turn?.promptId, 'prompt-3');
  for (const seconds of [120, 171]) {
    const reply = await turnAt(at(seconds));
    assert.equal(reply.turn, null, String(seconds));
    assert.match(reply.reason!, /^The process of the turn before this time ended earlier/);
  }
});

test('--at finds the turn that took in a prompt at the time of that prompt', async () => {
  const { snapshot } = fixture('claude', (cwd) => [
    ...claudeTurn(cwd, 1, 3),
    claudePrompt(cwd, 2, 10),
    queuedPrompt(12, 'and this'),
    { ...queuedPrompt(13, 'without a time'), timestamp: undefined },
    claudePrompt(cwd, 3, 20),
    claudeAnswer(3, 'so far', 21, ''),
    processEnd(30),
    queuedPrompt(40, 'after the end'),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  for (const seconds of [10, 12, 20, 40]) {
    const { turn } = await turnAt(at(seconds));
    assert.equal(turn?.startedAt, clock + 20_000, String(seconds));
    assert.equal(turn?.prompt, 'prompt 2\n\nprompt 3');
    assert.deepEqual(turn?.laterPrompts, ['and this', 'without a time', 'after the end']);
  }
  // Any other time follows the starts of the turns and the end of the process.
  assert.equal((await turnAt(at(11))).turn?.promptId, 'prompt-1');
  assert.equal((await turnAt(0)).turn, null);
  for (const seconds of [39, 41]) assert.equal((await turnAt(at(seconds))).turn, null, String(seconds));
});

test('--at never chooses between two turns with one start time', async () => {
  const { snapshot } = fixture('claude', (cwd) => [
    ...claudeTurn(cwd, 1, 3),
    ...claudeTurn(cwd, 2, 9),
    ...claudeTurn(cwd, 3, 9),
    ...claudeTurn(cwd, 4, 15),
  ]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  for (const seconds of [9, 10]) {
    const reply = await turnAt(at(seconds));
    assert.equal(reply.turn, null, String(seconds));
    assert.match(reply.reason!, /^Two or more turns started at the same time/);
  }
  assert.equal((await turnAt(at(8))).turn?.promptId, 'prompt-1');
  assert.equal((await turnAt(at(15))).turn?.promptId, 'prompt-4');
});

test('--at reports a session without turns', async () => {
  const { snapshot } = fixture('codex', (cwd) => [codexOpening(cwd)]);
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  assert.deepEqual(await turnAt(at(10)), { sessionId, turn: null, reason: 'The session has no recorded turns.' });
});

test('--at refuses a bad time, other reads, and callers outside the launch window before connecting', async () => {
  const request = vi.spyOn(requests, 'requestWindow').mockRejectedValue(new Error('connected'));
  for (const time of ['yesterday', '-5', '1.5', '2026-09-04T12:00:00', '2026-02-30T12:00:00Z'])
    await assert.rejects(runSessions('session', ['--at', time]), /Invalid --at time/, time);
  for (const args of [['--at'], ['--at', '--json']])
    await assert.rejects(runSessions('session', args), /--at requires epoch milliseconds/);
  for (const other of [['--unread'], ['--turns', '1']])
    await assert.rejects(runSessions('session', ['--at', at(1), ...other]), /Use --at without --turns or --unread/);
  await assert.rejects(runSessions('session', ['--at', at(1), '--at', at(2)]), /repeated argument: --at/);
  await assert.rejects(
    runSessions('session', ['--at', at(1), '--window', 'other-window']),
    /^Error: --at .*Omit --window/,
  );
  vi.stubEnv('ARC_SESSION_NONCE', undefined);
  await assert.rejects(runSessions('session', ['--at', at(1)]), /--at is available only to an agent running in Arc/);
  assert.equal(request.mock.calls.length, 0);
});

test.each(['claude', 'codex'] as const)(
  'a pasted turn link returns exactly the %s turn that it names',
  async (agent) => {
    const { snapshot } = fixture(agent, (cwd) =>
      agent === 'claude'
        ? [...claudeTurn(cwd, 1, 3), ...claudeTurn(cwd, 2, 9), ...claudeTurn(cwd, 3, 9)]
        : [codexOpening(cwd), ...codexTurn(1, 3), ...codexTurn(2, 9)],
    );
    snapshot.since = clock + 60_000;
    const request = vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
    const destination = (seconds: number, promptId: string) => linkTo('', seconds, promptId).slice(3, -1);
    const label = String.raw`Use a\[0\]\(b\) \\ \]\(x\) ✅`;
    const first = { sessionId, turn: (await turnAt(at(3))).turn };
    for (const pasted of [
      destination(3, 'prompt-1'),
      linkTo(label, 3, 'prompt-1'),
      ` ${linkTo('', 3, 'prompt-1')}\n`,
    ]) {
      assert.deepEqual(JSON.parse(await runSessions('session', [pasted, '--json'])), first, pasted);
      assert.deepEqual(request.mock.lastCall, ['session-unread', { sessionId, token }, windowId]);
    }
    // Two Claude turns share this start, and the prompt ID tells them apart.
    for (const number of agent === 'claude' ? [2, 3] : [2]) {
      const text = await runSessions('session', [destination(9, `prompt-${number}`)]);
      assert.ok(text.includes(`Turn prompt-${number} (done)`), text);
      assert.ok(text.includes(`Response 1\nanswer ${number}`), text);
    }
    const reason = 'No recorded turn has the start time and the prompt ID of this link.';
    for (const [seconds, promptId] of [
      [3, 'prompt-2'],
      [4, 'prompt-1'],
      [3, 'PROMPT-1'],
    ] as const)
      assert.deepEqual(JSON.parse(await runSessions('session', ['--json', destination(seconds, promptId)])), {
        sessionId,
        turn: null,
        reason,
      });
  },
);

test('a turn link refuses other reads, a link without a turn, and callers outside the launch window', async () => {
  const request = vi.spyOn(requests, 'requestWindow').mockRejectedValue(new Error('connected'));
  const link = linkTo('Plan', 3, 'prompt-1');
  for (const other of [['--unread'], ['--turns', '1'], ['--at', at(3)]])
    await assert.rejects(
      runSessions('session', [link, ...other]),
      /^Error: Use a turn link without --at, --unread, or --turns\.$/,
    );
  for (const target of [sessionId, `${sessionId}#0.prompt-1`, `${sessionId}#3`])
    for (const pasted of [`arc-session:${target}`, `[Plan](arc-session:${target})`])
      await assert.rejects(runSessions('session', [pasted]), /^Error: This link does not name a turn\./, pasted);
  await assert.rejects(runSessions('session', [link, '--window', 'other-window']), /turn link .*Omit --window/);
  vi.stubEnv('ARC_SESSION_NONCE', undefined);
  await assert.rejects(runSessions('session', [link]), /turn link is available only to an agent running in Arc/);
  assert.equal(request.mock.calls.length, 0);
  // Any other text stays a session ID.
  for (const other of ['[Plan](https://example.com)', `${link} and ${linkTo('Review', 9, 'prompt-2')}`]) {
    await assert.rejects(runSessions('session', [other]), /connected/, other);
    assert.deepEqual(request.mock.lastCall, ['session', { sessionId: other, turns: 5 }, undefined]);
  }
});

test('unread turns carry a prompt ID and a link labeled with the first line of the response or prompt', async () => {
  const words = 'word '.repeat(30).trim();
  const family = '👨‍👩‍👧‍👦';
  const cases = [
    ['## Plan *ready*\n\nMore text.', 'prompt', 'Plan ready'],
    ['\u200b', '\n  First **line**\nsecond', String.raw`First \*\*line\*\*`],
    ['\u200b', '\u200b', 'Turn'],
    ['tab\there', 'prompt', 'tab here'],
    [words, 'prompt', 'word '.repeat(16).trim()],
    [`${'x'.repeat(80)} tail`, 'prompt', 'x'.repeat(80)],
    ['x'.repeat(81), 'prompt', 'x'.repeat(80)],
    ['x'.repeat(75) + family + 'y', 'prompt', 'x'.repeat(75)],
  ];
  const { snapshot } = fixture('claude', (cwd) =>
    cases.flatMap(([answer, prompt], index) => [
      { ...claudePrompt(cwd, index + 1), message: { role: 'user', content: prompt } },
      claudeAnswer(index + 1, answer),
    ]),
  );
  vi.spyOn(requests, 'requestWindow').mockResolvedValue(snapshot);
  assert.deepEqual(
    (await output()).turns.map(({ promptId, link }) => [promptId, link]),
    cases.map(([, , label], index) => [`prompt-${index + 1}`, linkTo(label, (index + 1) * 3, `prompt-${index + 1}`)]),
  );
});
