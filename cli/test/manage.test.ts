// @module-tag subprocess
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { WindowChannel, type SessionRequest } from '../../extension/src/sessionrequests.ts';
import { COMPACT_CANCELLED, CompactHost, type CompactChild } from '../../extension/src/compactrequest.ts';
import type { NativeEvent } from '../../extension/src/agentwire.ts';
import * as sessionRequests from '../../extension/src/sessionrequests.ts';
import { exactFileRevision } from '../../extension/src/sessionreads.ts';
import { revisionOf } from '../../extension/src/transcript.ts';
import { remoteControlArgument, runManagement } from '../src/manage.ts';
import { runCompact } from '../src/compact.ts';
import { runDiagnostics } from '../src/diagnostics.ts';
import { runSessions } from '../src/sessions.ts';
import { collectRow, collectPage, collectTurns, smokeEnv } from './smoke-fixture.ts';

// An agent that Arc launched inherits its launch token. These cases choose the token themselves.
beforeEach(() => {
  vi.stubEnv('ARC_SESSION_NONCE', undefined);
  vi.stubEnv('CODEX_THREAD_ID', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const compactWindow = 'b'.repeat(24);
const compactArgs = [
  'request',
  '--self',
  '--after-turn',
  '--request-id',
  compactWindow + ':aaaaaaaa-1111-2222-3333-444444444444',
  '--window',
  compactWindow,
  '--json',
];

test('compact readiness spaces thirty negative reads one second apart and preserves their reason without admission', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const times: number[] = [];
  const request = vi.spyOn(sessionRequests, 'requestWindow').mockImplementation(async (method) => {
    assert.equal(method, 'compact-ready');
    times.push(Date.now());
    return { ready: false, code: 'not-observed', reason: 'Not seen yet.' };
  });
  const pending = runCompact(compactArgs);
  await vi.advanceTimersByTimeAsync(999);
  assert.deepEqual(times, [0]);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(times, [0, 1000]);
  await vi.advanceTimersByTimeAsync(28_000);
  const result = JSON.parse(await pending);
  assert.deepEqual(
    times,
    Array.from({ length: 30 }, (_, index) => index * 1000),
  );
  assert.equal(request.mock.calls.length, 30);
  assert.deepEqual([result.state, result.reason], ['refused', 'Not seen yet.']);
});

test('compact readiness stops new reads after a delayed negative exchange exhausts the deadline', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  let release!: () => void;
  const reply = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = vi.spyOn(sessionRequests, 'requestWindow').mockImplementation(async (method) => {
    assert.equal(method, 'compact-ready');
    await reply;
    return { ready: false, reason: 'Still waiting.' };
  });
  const pending = runCompact(compactArgs);
  await vi.advanceTimersByTimeAsync(29_600);
  release();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(1000);
  const result = JSON.parse(await pending);
  assert.equal(request.mock.calls.length, 1);
  assert.deepEqual([result.state, result.reason], ['refused', 'Still waiting.']);
});

test('compact readiness terminal reasons end polling without admission', async () => {
  vi.useFakeTimers();
  const request = vi.spyOn(sessionRequests, 'requestWindow');
  for (const code of ['reader-acted', 'request-used', 'withdrawn']) {
    request.mockResolvedValue({ ready: false, code, reason: `Reason for ${code}.` });
    const pending = runCompact(compactArgs);
    await vi.runAllTimersAsync();
    const result = JSON.parse(await pending);
    assert.deepEqual([result.state, result.reason], ['refused', `Reason for ${code}.`]);
    assert.deepEqual(
      request.mock.calls.map(([method]) => method),
      ['compact-ready'],
    );
    request.mockClear();
  }
});

test('compact readiness admits once when an unseen command becomes ready', async () => {
  vi.useFakeTimers();
  const request = vi
    .spyOn(sessionRequests, 'requestWindow')
    .mockResolvedValueOnce({ ready: false, code: 'not-observed' })
    .mockResolvedValueOnce({ ready: true })
    .mockResolvedValueOnce({ state: 'queued' });
  const pending = runCompact(compactArgs);
  await vi.advanceTimersByTimeAsync(1000);
  assert.equal(JSON.parse(await pending).state, 'queued');
  assert.deepEqual(
    request.mock.calls.map(([method]) => method),
    ['compact-ready', 'compact-ready', 'compact-request'],
  );
});

test('compact readiness accepts a positive in-flight reply after the read-start deadline', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  let release!: () => void;
  const reply = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = vi.spyOn(sessionRequests, 'requestWindow').mockImplementation(async (method) => {
    if (method === 'compact-ready') {
      await reply;
      return { ready: true };
    }
    return { state: 'queued' };
  });
  const pending = runCompact(compactArgs);
  await vi.advanceTimersByTimeAsync(30_100);
  release();
  assert.equal(JSON.parse(await pending).state, 'queued');
  assert.deepEqual(
    request.mock.calls.map(([method]) => method),
    ['compact-ready', 'compact-request'],
  );
});

// Catches a session's own request that waits for the window to see its command although its launch token names it.
test('compact request with a launch token goes straight to admission and sends the token', async () => {
  vi.useFakeTimers();
  const token = 'd'.repeat(32);
  vi.stubEnv('ARC_SESSION_NONCE', token);
  const request = vi.spyOn(sessionRequests, 'requestWindow').mockResolvedValue({ state: 'queued' });
  assert.equal(JSON.parse(await runCompact(compactArgs)).state, 'queued');
  assert.deepEqual(
    request.mock.calls.map(([method, params]) => [method, params]),
    [['compact-request', { requestId: compactArgs[4], window: compactWindow, self: true, afterTurn: true, token }]],
  );
  vi.stubEnv('CODEX_THREAD_ID', 'thread-1');
  await runCompact(compactArgs);
  assert.equal((request.mock.calls.at(-1)![1] as { threadId?: string }).threadId, 'thread-1');
  request.mockReset();
  request.mockResolvedValueOnce({ ready: true }).mockResolvedValueOnce({ state: 'queued' });
  vi.stubEnv('ARC_SESSION_NONCE', 'D'.repeat(32));
  assert.equal(JSON.parse(await runCompact(compactArgs)).state, 'queued');
  assert.deepEqual(
    request.mock.calls.map(([method, params]) => [method, 'token' in (params as object)]),
    [
      ['compact-ready', false],
      ['compact-request', false],
    ],
  );
});

// Catches a request for a stale window that reports uncertain admission although Arc sends nothing.
test('compact request refuses a window whose registration lookup fails and sends nothing', async () => {
  const fixture = await host();
  try {
    const current = fixture.channel.hostId;
    const stale = 'c'.repeat(24);
    const invalid = 'e'.repeat(24);
    writeFileSync(join(fixture.home, 'hosts', `${invalid}.json`), '{}');
    const send = async (window: string) => {
      const requestId = `${window}:aaaaaaaa-1111-2222-3333-444444444444`;
      const output = await runCompact([
        'request',
        '--self',
        '--after-turn',
        '--request-id',
        requestId,
        '--window',
        window,
        '--json',
      ]);
      return { requestId, answer: JSON.parse(output) };
    };
    const missing = `Arc window ${stale} is not registered. ARC_WINDOW is ${current} for this command. Run arc windows --json and select the intended folders.`;
    vi.stubEnv('ARC_SESSION_NONCE', 'd'.repeat(32));
    const unregistered = await send(stale);
    assert.deepEqual(unregistered.answer, {
      version: 1,
      state: 'refused',
      requestId: unregistered.requestId,
      window: stale,
      reason: missing,
    });
    const malformed = (await send(invalid)).answer;
    assert.deepEqual([malformed.state, malformed.reason], ['refused', 'The selected Arc window is unavailable.']);
    vi.stubEnv('ARC_SESSION_NONCE', undefined);
    const tokenless = (await send(stale)).answer;
    assert.deepEqual([tokenless.state, tokenless.reason], ['refused', missing]);
    assert.deepEqual(fixture.requests, []);
  } finally {
    await fixture.close();
  }
});

// Catches a refusal for a request that the window can already hold, which would invite a retry.
test('compact request keeps an error from the final exchange uncertain', async () => {
  vi.stubEnv('ARC_SESSION_NONCE', 'd'.repeat(32));
  vi.spyOn(sessionRequests, 'requestWindow').mockRejectedValueOnce(new Error('The window reported an error.'));
  const answer = JSON.parse(await runCompact(compactArgs));
  assert.deepEqual(
    [answer.state, answer.reason],
    ['uncertain', 'Admission is uncertain. Observe this request without retrying or switching transports.'],
  );
});

const cancelArgs = [
  'cancel',
  '--self',
  '--request-id',
  compactWindow + ':aaaaaaaa-1111-2222-3333-444444444444',
  '--window',
  compactWindow,
  '--json',
];

// Catches a cancel that gives up before the window sees its tool call, or that retries after a final answer.
test('compact cancel repeats only while the window has not seen the command and prints its answer', async () => {
  vi.useFakeTimers();
  const request = vi
    .spyOn(sessionRequests, 'requestWindow')
    .mockResolvedValueOnce({ state: 'refused', code: 'not-observed', reason: 'Not seen yet.' })
    .mockResolvedValueOnce({ state: 'cancelled', reason: 'Cancelled.' });
  const pending = runCompact(cancelArgs);
  await vi.advanceTimersByTimeAsync(1000);
  assert.deepEqual(JSON.parse(await pending), { state: 'cancelled', reason: 'Cancelled.' });
  assert.deepEqual(
    request.mock.calls.map(([method, params]) => [method, params]),
    [
      ['compact-cancel', { requestId: cancelArgs[3], window: compactWindow, self: true }],
      ['compact-cancel', { requestId: cancelArgs[3], window: compactWindow, self: true }],
    ],
  );
  request.mockReset();
  request.mockResolvedValue({ state: 'refused', code: 'other-session', reason: 'Another session.' });
  const refused = runCompact(cancelArgs);
  await vi.runAllTimersAsync();
  assert.equal(JSON.parse(await refused).code, 'other-session');
  assert.equal(request.mock.calls.length, 1);
});

// Catches a routing or parse mismatch between the CLI cancel and the window's compaction host.
test('compact cancel crosses a real window channel and cancels the request in the compaction host', async () => {
  const fixture = await host();
  try {
    const window = fixture.channel.hostId;
    const requestId = `${window}:aaaaaaaa-1111-2222-3333-444444444444`;
    const state = { sessionId: 'self', busy: true, asks: [], ready: true, exited: false };
    const child: CompactChild = {
      key: 'child',
      admitsThread: () => true,
      agent: 'codex',
      state: () => state,
      compactionUnresolved: () => false,
      compact: async () => {},
    };
    const compaction = new CompactHost<CompactChild>(window, {
      find: () => child,
      withActivity: async () => undefined,
      readerWork: () => 'none',
    });
    fixture.channel.setCompactRequestHandler((request) => compaction.handle(request));
    const toolStart = (toolId: string, command: string) =>
      ({
        kind: 'toolStart',
        provider: 'codex',
        sessionId: 'self',
        turnId: 'root',
        generation: null,
        evidence: {},
        toolId,
        command,
        initiating: true,
        success: true,
      }) as NativeEvent;
    compaction.submitted(child, 7);
    compaction.native(
      child,
      toolStart(
        'request',
        `arc compact request --self --after-turn --request-id ${requestId} --window ${window} --json`,
      ),
      7,
    );
    const admitted = compaction.handle({
      method: 'compact-request',
      params: { requestId, window, self: true, afterTurn: true },
    });
    assert.equal((admitted as { state: string }).state, 'queued');
    compaction.native(
      child,
      toolStart('cancel', `arc compact cancel --self --request-id ${requestId} --window ${window} --json`),
      7,
    );
    const answer = JSON.parse(
      await runCompact(['cancel', '--self', '--request-id', requestId, '--window', window, '--json']),
    );
    assert.deepEqual([answer.requestId, answer.state, answer.reason], [requestId, 'cancelled', COMPACT_CANCELLED]);
  } finally {
    await fixture.close();
  }
});

// Catches a routing or parse mismatch between the CLI capture command and the window channel.
test('diagnostics performance crosses a real window channel and prints the saved file', async () => {
  const fixture = await host();
  try {
    const window = fixture.channel.hostId;
    // ARC_WINDOW names a live window, and the capture still requires --window.
    vi.stubEnv('ARC_WINDOW', window);
    await assert.rejects(runDiagnostics('performance', ['--json']), /--window is required/);
    await assert.rejects(runDiagnostics('performance', ['--window', window, '--file', 'x']), /Usage: arc diagnostics/);
    await assert.rejects(runDiagnostics('performance', ['--window', window]), /must reload after an update/);
    const file = join(fixture.home, 'arc-performance.json');
    let calls = 0;
    fixture.channel.setPerformanceCaptureHandler(() => {
      calls++;
      return { version: 1, file, bytes: 2048, capturedAt: Date.UTC(2026, 10, 13) };
    });
    assert.equal(
      await runDiagnostics('performance', ['--window', window]),
      `Saved performance diagnostics to ${file} (2048 bytes).`,
    );
    assert.deepEqual(JSON.parse(await runDiagnostics('performance', ['--window', window, '--json'])), {
      version: 1,
      file,
      bytes: 2048,
      capturedAt: Date.UTC(2026, 10, 13),
    });
    assert.equal(calls, 2);
  } finally {
    await fixture.close();
  }
});

async function host() {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'arc-management-unit-'));
  const channel = new WindowChannel(home);
  const requests: SessionRequest[] = [];
  channel.setRequestHandler((request) => {
    requests.push(request);
    return request.method === 'start'
      ? {
          status: 'accepted',
          provider: request.params.setup?.kind === 'custom' ? request.params.setup.agent : 'claude',
          sessionId: 'accepted',
          metadata: {
            labels: { state: 'saved', values: request.params.labels ?? [] },
            pinned: { state: 'saved', value: request.params.pinned === true },
            name: { state: 'pending', requested: request.params.name },
          },
        }
      : { method: request.method, params: request.params };
  });
  channel.setDispatchHandler(() => null);
  channel.setGuardedSendHandler(async (request) => {
    requests.push(request);
    return {
      version: 1,
      status: 'accepted',
      requestId: request.id,
      payloadSha256: 'host',
      nativeTurnId: 'turn-1',
      reason: 'Received.',
    };
  });
  channel.setGuardedReadHandler(async (request) => {
    requests.push(request);
    return {
      version: 1,
      status: 'applied',
      requestId: request.id,
      sessionId: 'worker',
      requester: { provider: request.requesterProvider!, id: request.requester! },
      marked: [],
      reason: 'Saved.',
    };
  });
  channel.setCompactRequestHandler(async (request) => {
    requests.push(request);
    return { ready: true };
  });
  await channel.update({ folders: [home], scopeReady: true, panelReady: true, panelVisible: true });
  for (const [name, value] of Object.entries({
    ARC_HOME: home,
    ARC_WINDOW: channel.hostId,
    CLAUDE_CODE_SESSION_ID: 'coordinator',
    CODEX_THREAD_ID: '',
    TERM_PROGRAM: '',
    VSCODE_PID: '',
    VSCODE_IPC_HOOK_CLI: '',
  }))
    vi.stubEnv(name, value);
  const prompt = join(home, 'prompt.txt');
  writeFileSync(prompt, 'Review this project.');
  return {
    home,
    channel,
    requests,
    prompt,
    close: async () => {
      await channel.dispose();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test('start preserves classification and dispatch ownership for both providers', async () => {
  const fixture = await host();
  const { prompt, requests } = fixture;
  try {
    for (const provider of ['claude', 'codex']) {
      for (const [classification, agentRun] of [
        [[], false],
        [['--agent-run'], true],
        [['--agent-run=true'], true],
        [['--agent-run=false'], false],
      ] as const) {
        const args = [
          provider,
          '--model',
          'runtime-model',
          '--effort',
          'runtime-effort',
          '--prompt-file',
          prompt,
          ...classification,
          '--name',
          'Review',
          '--label',
          'Initial',
          '--pinned',
        ];
        const output = await runManagement('start', args);
        assert.deepEqual(JSON.parse(output).metadata, {
          labels: { state: 'saved', values: ['Initial'] },
          pinned: { state: 'saved', value: true },
          name: { state: 'pending', requested: 'Review' },
        });
        assert.equal(output.includes('ARC_DISPATCH_SESSION='), false);
        assert.equal(requests.at(-1)!.params.agentRun, agentRun);
        assert.equal(requests.at(-1)!.params.prompt, 'Review this project.');
        const tagged = await runManagement('start', [...args, '--arc-dispatch']);
        const receipt = JSON.parse(tagged.trim().split('\n')[1].slice('ARC_DISPATCH_SESSION='.length));
        assert.equal(receipt.agent, provider);
        assert.equal(receipt.owned === true, !agentRun);
      }
    }
  } finally {
    await fixture.close();
  }
});

test('start returns a session link only for the invoking window with a usable name', async () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'arc-start-link-'));
  const prompt = join(home, 'prompt.txt');
  writeFileSync(prompt, 'Review this project.');
  const invoking = 'a'.repeat(24);
  const other = 'c'.repeat(24);
  const accepted = (name: object | undefined, sessionId = 'saved-id', status = 'accepted') => ({
    status,
    provider: 'claude',
    sessionId,
    metadata: { name },
  });
  const saved = { state: 'saved', requested: 'Review' };
  const pending = { state: 'pending', requested: 'Review' };
  const link = '[Review](arc-session:saved-id)';
  const cases: Array<{
    title: string;
    reply: object;
    link: string | null | undefined;
    args?: string[];
    env?: string | null;
    name?: string | null;
  }> = [
    { title: 'ARC_WINDOW without --window', reply: accepted(saved), link },
    {
      title: '--window equal to ARC_WINDOW',
      reply: accepted(saved),
      args: ['--window', invoking],
      link,
    },
    {
      title: 'accepted-with-errors',
      reply: accepted(saved, 'saved-id', 'accepted-with-errors'),
      link,
    },
    { title: 'pending name', reply: accepted(pending), link },
    {
      title: '--window naming another window',
      reply: accepted(saved),
      args: ['--window', other],
      link: null,
    },
    {
      title: 'an empty --window',
      reply: accepted(saved),
      args: ['--window', ''],
      link: null,
    },
    {
      title: 'an empty ARC_WINDOW',
      reply: accepted(saved),
      env: '',
      link: null,
    },
    {
      title: 'no ARC_WINDOW',
      reply: accepted(saved),
      env: null,
      link: null,
    },
    {
      title: '--window with no ARC_WINDOW',
      reply: accepted(saved),
      env: null,
      args: ['--window', invoking],
      link: null,
    },
    { title: 'no --name', reply: accepted(undefined), name: null, link: null },
    {
      title: 'failed name',
      reply: accepted({ ...saved, state: 'failed' }),
      link: null,
    },
    {
      title: 'uncertain name',
      reply: accepted({ ...saved, state: 'uncertain' }),
      link: null,
    },
    {
      title: 'cancelled name',
      reply: accepted({ ...saved, state: 'cancelled' }),
      link: null,
    },
    {
      title: 'naming error',
      reply: accepted({ ...saved, error: 'The name was refused.' }),
      link: null,
    },
    {
      title: 'name with a line break',
      reply: accepted(saved),
      name: 'Two\nlines',
      link: null,
    },
    {
      title: 'name with a control character',
      reply: accepted(saved),
      name: 'Bell\u0007',
      link: null,
    },
    { title: 'empty name', reply: accepted(saved), name: '', link: null },
    { title: 'whitespace-only name', reply: accepted(pending), name: ' ', link: null },
    { title: 'zero-width-space name', reply: accepted(pending), name: '\u200b', link: null },
    {
      title: 'punctuation and Unicode',
      reply: accepted(saved),
      name: 'Plan **[draft](notes)** é 日本',
      link: String.raw`[Plan \*\*\[draft\]\(notes\)\*\* é 日本](arc-session:saved-id)`,
    },
    {
      title: 'an ID with a percent sign',
      reply: accepted(saved, 'literal%2f'),
      link: '[Review](arc-session:literal%252f)',
    },
    {
      title: 'an ID with !' + "'" + '()*',
      reply: accepted(saved, "a!b'c(d)e*f"),
      link: '[Review](arc-session:a%21b%27c%28d%29e%2Af)',
    },
    {
      title: 'an ID the parser rejects',
      reply: accepted(saved, 'bad/id'),
      link: null,
    },
    {
      title: 'a refused start',
      reply: { status: 'refused', reason: 'No.' },
      link: undefined,
    },
    {
      title: 'an unknown delivery',
      reply: { status: 'unknown', requestId: 'r', window: invoking },
      link: undefined,
    },
    {
      title: 'an accepted start without a session ID',
      reply: { status: 'accepted' },
      link: undefined,
    },
  ];
  try {
    for (const entry of cases) {
      vi.stubEnv('ARC_WINDOW', entry.env === null ? undefined : (entry.env ?? invoking));
      vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'coordinator');
      vi.stubEnv('CODEX_THREAD_ID', '');
      vi.spyOn(sessionRequests, 'requestWindow').mockResolvedValue(entry.reply);
      const name = entry.name === undefined ? 'Review' : entry.name;
      const args = [
        'claude',
        '--prompt-file',
        prompt,
        ...(name === null ? [] : ['--name', name]),
        ...(entry.args ?? []),
      ];
      const output = await runManagement('start', args);
      const result = JSON.parse(output);
      assert.equal('link' in result, entry.link !== undefined, entry.title);
      if (entry.link !== undefined) assert.equal(result.link, entry.link, entry.title);
      assert.equal(output.includes('\n'), false, entry.title);
      const tagged = (await runManagement('start', [...args, '--arc-dispatch'])).trim().split('\n');
      const receiptAt = tagged.findIndex((line) => line.startsWith('ARC_DISPATCH_SESSION='));
      assert.equal(receiptAt, entry.link === undefined ? -1 : tagged.length - 1, entry.title);
      assert.equal(JSON.parse(tagged[0]).link, entry.link, entry.title);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('start refuses invalid classification and launch flags before the host receives a request', async () => {
  const fixture = await host();
  try {
    for (const flags of [
      ['--agent-run', '--agent-run'],
      ['--agent-run', '--agent-run=false'],
      ['--agent-run=true', '--agent-run'],
      ['--agent-run=true', '--agent-run=false'],
      ['--agent-run=yes'],
      ['--agent-run='],
      ['--agent-run=True'],
      ['--agent-run', 'false'],
      ['--untagged'],
      ['--read-only', '--permissions', 'danger-full-access'],
      ['--read-only', '--read-tool', 'mcp__server__read'],
      ['--read-tool', 'mcp__server__read'],
    ]) {
      await assert.rejects(runManagement('start', ['codex', '--prompt-file', fixture.prompt, ...flags]));
      assert.equal(fixture.requests.length, 0, flags.join(' '));
    }
    writeFileSync(fixture.prompt, ' \n');
    await assert.rejects(
      runManagement('start', ['codex', '--prompt-file', fixture.prompt]),
      /Supply a nonempty prompt\./,
    );
    assert.equal(fixture.requests.length, 0);
    for (const prompt of ['/clear', '/model opus', '/ship plan.md\n']) {
      writeFileSync(fixture.prompt, prompt);
      await runManagement('start', ['codex', '--prompt-file', fixture.prompt]).catch(() => undefined);
      assert.equal((fixture.requests.at(-1) as { params: { prompt: string } }).params.prompt, prompt);
    }
  } finally {
    await fixture.close();
  }
});

test('send refuses invalid flags, identities and prompt content before the host receives a request', async () => {
  const fixture = await host();
  const observation = 'a'.repeat(40) + '.' + 'b'.repeat(43);
  const args = [
    'worker',
    '--prompt-file',
    fixture.prompt,
    '--observation',
    observation,
    '--request-id',
    `${fixture.channel.hostId}:one`,
  ];
  try {
    for (const [refused, identity, pattern] of [
      [args.map((arg) => (arg === observation ? '' : arg)), {}, /observation is invalid/],
      [args.slice(0, -2), {}, /Usage: arc send/],
      [args.map((arg) => (arg === observation ? 'stale' : arg)), {}, /observation is invalid/],
      [[...args, '--agent-run=false'], {}, /unavailable for send/],
      [args, { CODEX_THREAD_ID: 'codex-thread' }, /Both CLAUDE_CODE_SESSION_ID and CODEX_THREAD_ID/],
      [args, { CLAUDE_CODE_SESSION_ID: '' }, /Run send from/],
    ] as const) {
      vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'coordinator');
      vi.stubEnv('CODEX_THREAD_ID', '');
      for (const [name, value] of Object.entries(identity)) vi.stubEnv(name, value);
      await assert.rejects(runManagement('send', [...refused]), pattern);
      assert.equal(fixture.requests.length, 0);
    }
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'coordinator');
    for (const [content, pattern] of [
      [' \n', /nonempty prompt/],
      ['x'.repeat(48 * 1024 + 1), /exceeds 48 KiB/],
      ['"'.repeat(40_000), /channel limit/],
    ] as const) {
      writeFileSync(fixture.prompt, content);
      await assert.rejects(runManagement('send', args), pattern);
      assert.equal(fixture.requests.length, 0);
    }
    // The window decides a slash command, because only it can read the target's list.
    writeFileSync(fixture.prompt, '/ship plan.md\n');
    await runManagement('send', args);
    assert.equal((fixture.requests.at(-1) as { params: { prompt: string } }).params.prompt, '/ship plan.md\n');
  } finally {
    await fixture.close();
  }
});

test('read refuses invalid flags, observations and identities before the host receives a request', async () => {
  const fixture = await host();
  const observation = 'a'.repeat(40) + '.' + 'b'.repeat(43);
  const args = ['worker', '--observation', observation, '--request-id', `${fixture.channel.hostId}:read`, '--json'];
  try {
    for (const [invalid, identity, pattern] of [
      [args.slice(0, -3), {}, /Usage: arc read/],
      [args.map((arg) => (arg === observation ? 'bad' : arg)), {}, /read observation is invalid/],
      [[...args, '--force'], {}, /unavailable for read/],
      [args, { CODEX_THREAD_ID: 'other' }, /Run read from one/],
      [args, { CLAUDE_CODE_SESSION_ID: '' }, /Run read from one/],
    ] as const) {
      vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'reader');
      vi.stubEnv('CODEX_THREAD_ID', '');
      for (const [name, value] of Object.entries(identity)) vi.stubEnv(name, value);
      await assert.rejects(runManagement('read', [...invalid]), pattern);
      assert.equal(fixture.requests.length, 0);
    }
  } finally {
    await fixture.close();
  }
});

test('compact refuses invalid flags before the host receives a request', async () => {
  const fixture = await host();
  try {
    const args = [
      'request',
      '--self',
      '--after-turn',
      '--request-id',
      `${fixture.channel.hostId}:aaaaaaaa-1111-2222-3333-444444444444`,
      '--window',
      fixture.channel.hostId,
      '--json',
    ];
    for (const extra of ['--session', '--background', '--self']) {
      await assert.rejects(runCompact([...args, extra]), /Unknown or repeated argument/);
      assert.equal(fixture.requests.length, 0);
    }
    const cancel = ['cancel', ...args.filter((arg) => arg !== 'request' && arg !== '--after-turn')];
    await assert.rejects(runCompact([...cancel, '--after-turn']), /Unknown or repeated argument/);
    await assert.rejects(runCompact(cancel.filter((arg) => arg !== '--self')), /Cancel also requires --self/);
    assert.equal(fixture.requests.length, 0);
  } finally {
    await fixture.close();
  }
});

test('session reads refuse invalid arguments, limits and cursors before the host receives a request', async () => {
  const fixture = await host();
  try {
    for (const [command, ...args] of [
      ['session', 'known', '--turns', '21'],
      ['session', 'known', '--turns', '0'],
      ['session', 'known', '--turns', '1.5'],
      ['sessions', '--turns', '1'],
      ['sessions', '--limit', '1', '--limit', '2'],
      ['sessions', '--cursor', 'a', '--cursor', 'b'],
      ['session', 'known', '--limit', '1'],
      ['session'],
    ] as const) {
      await assert.rejects(runSessions(command, [...args]));
      assert.equal(fixture.requests.length, 0);
    }
    for (const [args, message] of [
      [['--limit', '0'], /Limit must be between 1 and 128/],
      [['--limit', '129'], /Limit must be between 1 and 128/],
      [['--limit', '1.5'], /Limit must be between 1 and 128/],
      [['--limit'], /Limit must be between 1 and 128/],
      [['--cursor'], /Restart the listing without --cursor/],
      [['--cursor', 'abc='], /Restart the listing without --cursor/],
      [['--cursor', 'a'.repeat(513)], /Restart the listing without --cursor/],
    ] as const) {
      await assert.rejects(runSessions('sessions', [...args]), message);
      assert.equal(fixture.requests.length, 0);
    }
    const paged = JSON.parse(await runSessions('sessions', ['--limit', '5', '--cursor', 'Page-2_x', '--json']));
    assert.deepEqual(paged.params, { cursor: 'Page-2_x', limit: 5 });
  } finally {
    await fixture.close();
  }
});

test('the command reads through the window channel with the panel hidden', async () => {
  const { home, channel, close } = await host();
  try {
    await channel.update({ folders: [home], scopeReady: true, panelReady: false, panelVisible: false });
    const file = join(home, 'worker.jsonl');
    const token = 'a'.repeat(32);
    const sessionId = 'worker';
    vi.stubEnv('ARC_SESSION_NONCE', token);
    const clock = Date.parse('2026-09-04T12:00:00Z');
    const prompt = (n: number) => ({
      type: 'user',
      timestamp: new Date(clock + n * 1000).toISOString(),
      sessionId,
      cwd: home,
      promptId: `prompt-${n}`,
      message: { role: 'user', content: `prompt ${n}` },
    });
    const answer = (n: number) => ({
      type: 'assistant',
      timestamp: prompt(n).timestamp,
      message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: `reply ${n}` }] },
    });
    const lines = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
    writeFileSync(file, lines(prompt(1), answer(1), prompt(2), answer(2)));
    const stat = statSync(file, { bigint: true });
    const { dev, ino, size } = revisionOf(stat);
    const snapshot = {
      source: { file, agent: 'claude', sessionId, cwd: home, dev, ino, size },
      roots: [home],
      revision: exactFileRevision(stat),
      since: 0,
      read: [],
      agentRead: [],
    };
    channel.setUnreadHandler((request) => {
      assert.equal(request.params.token, token);
      return snapshot;
    });
    const reply = JSON.parse(await runSessions('session', ['--unread', '--json']));
    assert.deepEqual(
      reply.turns.map((turn: { prompt: string }) => turn.prompt),
      ['prompt 1', 'prompt 2'],
    );
  } finally {
    await close();
  }
});

test('filter routes queries and refuses invalid queries before the host receives a request', async () => {
  const fixture = await host();
  const query = 'session:claude:one OR session:codex:two';
  try {
    for (const [command, ...args] of [
      ['sessions', '--query', query],
      ['filter', query],
      ['filter', '--query', query],
    ] as const) {
      assert.equal(JSON.parse(await runSessions(command, [...args, '--json'])).params.query, query);
    }
    const before = fixture.requests.length;
    for (const [command, ...args] of [
      ['filter'],
      ['filter', ''],
      ['filter', '--clear', '--clear'],
      ['filter', query, '--clear'],
      ['filter', 'session:one OR'],
      ['filter', 'x'.repeat(201)],
      ['sessions', '--query'],
      ['sessions', '--query', query, '--query', query],
      ['sessions', '--query', 'find:needle'],
      ['filter', '--unknown'],
      ['filter', '--query'],
      ['filter', '--query', ''],
      ['filter', '--query', query, query],
      ['filter', '--query', query, '--clear'],
      ['filter', '--query', query, '--query', query],
    ] as const) {
      await assert.rejects(runSessions(command, [...args]));
      assert.equal(fixture.requests.length, before, [command, ...args].join(' '));
    }
  } finally {
    await fixture.close();
  }
});

test('human session reads preserve delivered text, identity, and uncertainty without exposing receipts', async () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'arc-human-reads-'));
  const channel = new WindowChannel(home);
  const row = {
    ...collectRow('physical-source', 'complete-session-id'),
    path: '/private/transcript',
    name: 'Review\nforged row\u0085\u2028',
    setup: { model: null, effort: null, source: 'unavailable' },
    labels: [{ name: 'cli', source: 'reader' }],
    pinned: true,
    archived: true,
    runStatus: 'stopped',
    lastActivity: null,
    parent: null,
    agentRun: null,
    facts: 'unparsed',
  };
  let reply: unknown = collectPage(
    [row, { ...row, id: null, name: null, ambiguous: true, truncated: ['id', 'name'], facts: 'stale' }],
    {
      coverage: 'incomplete',
      freshness: 'stale',
      complete: false,
      next: 'Exact_cursor-2',
      notes: ['Discovery unfinished.'],
    },
  );
  channel.setRequestHandler(() => reply);
  const env = { ...smokeEnv, ARC_HOME: home, ARC_WINDOW: channel.hostId };
  const call = async (command: 'sessions' | 'session', json = false) => ({
    stdout: await runSessions(command, [
      ...(command === 'session' ? ['complete-session-id'] : []),
      ...(json ? ['--json'] : []),
    ]),
  });
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  try {
    await channel.update({ folders: [home], scopeReady: true, panelReady: true, panelVisible: true });
    const listing = (await call('sessions')).stdout;
    for (const fact of [
      'complete-session-id',
      'physical-source',
      'classification unknown',
      'ambiguous ID',
      'truncated: id, name',
      '(ID truncated)',
      'facts stale',
      'facts unparsed',
      'pinned',
      'archived',
      'labels: cli',
      'Discovery unfinished.',
      'Exact_cursor-2',
    ])
      assert.ok(listing.includes(fact), fact);
    assert.ok(listing.includes('Review\\nforged row'));
    assert.ok(!listing.includes('\nforged row'));
    assert.doesNotMatch(listing, /[\x7f-\x9f\u2028\u2029]/);
    assert.ok(!listing.includes('/private/transcript'));
    assert.deepEqual(JSON.parse((await call('sessions', true)).stdout), reply);
    reply = collectPage([], { coverage: 'unavailable', next: null, notes: ['Catalog unavailable.'] });
    assert.match((await call('sessions')).stdout, /Discovery remains unavailable/);
    const prompt = '  Привет 🐈\n\tretain whitespace  \n';
    const response = '\n回答\r\n  trailing spaces  ';
    reply = collectTurns('complete-session-id', {
      turns: [
        {
          promptId: 'turn-1',
          startedAt: 0,
          endedAt: 1,
          prompt,
          summary: response,
          model: 'model',
          effort: 'high',
          finished: false,
          interrupted: true,
          error: 'recorded failure',
        },
      ],
      observation: 'SECRET_SEND',
      readObservation: 'SECRET_READ',
      questions: {
        state: 'current',
        items: [
          {
            id: '["request_user_input_async","item",0]',
            question: 'Which result?',
            options: [{ label: 'Yes', description: 'Keep it' }],
          },
        ],
      },
      notes: ['Older turn excluded.'],
    });
    const detail = (await call('session')).stdout;
    for (const value of [
      prompt,
      response,
      'turn-1',
      'error',
      'model',
      'high',
      'Which result?',
      'Question ID:',
      'Option: Yes: Keep it',
      'Older turn excluded.',
      'partial',
      '--json',
    ])
      assert.ok(detail.includes(value), value);
    assert.ok(!detail.includes('SECRET_'));
    const sent = reply as { turns: object[] };
    const linked = async (link: string | null) =>
      assert.deepEqual(JSON.parse((await call('session', true)).stdout), {
        ...sent,
        turns: sent.turns.map((turn) => ({ ...turn, link })),
      });
    // A turn without a recorded start has no link.
    await linked(null);
    Object.assign(sent.turns[0], { startedAt: 7 });
    await linked('[回答](arc-session:complete-session-id#7.turn-1)');
    Object.assign(sent.turns[0], { promptId: null });
    await linked(null);
    Object.assign(sent.turns[0], { promptId: 'turn-1' });
    // The selected window is not the one that holds the calling session.
    vi.stubEnv('ARC_WINDOW', 'f'.repeat(24));
    const other = await runSessions('session', ['complete-session-id', '--window', channel.hostId, '--json']);
    assert.equal(JSON.parse(other).turns[0].link, null);
    vi.stubEnv('ARC_WINDOW', undefined);
    const outside = await runSessions('session', ['complete-session-id', '--window', channel.hostId, '--json']);
    assert.equal(JSON.parse(outside).turns[0].link, null);
    vi.stubEnv('ARC_WINDOW', channel.hostId);
    for (const state of ['stale', 'unparsed']) {
      reply = collectTurns('complete-session-id', { state });
      assert.match((await call('session')).stdout, new RegExp(`History is ${state}`));
    }
    for (const command of ['sessions', 'session'] as const) {
      const valid = command === 'sessions' ? collectPage([row]) : collectTurns('complete-session-id');
      for (const malformed of [
        { ...valid, version: 99 },
        { ...valid, notes: null },
        command === 'sessions'
          ? { ...valid, sessions: [{ ...row, labels: [{}] }] }
          : { ...valid, turns: [{ prompt: null }] },
      ]) {
        reply = malformed;
        await assert.rejects(call(command), /cannot be displayed as text.*--json/);
        assert.deepEqual(JSON.parse((await call(command, true)).stdout), malformed);
      }
    }
  } finally {
    await channel.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test('ordinary send and both explicit queue spellings retain their distinct delivery intent', async () => {
  const fixture = await host();
  try {
    const text = '  literal message\n\tend  \n';
    writeFileSync(fixture.prompt, text);
    for (const [index, mode] of [[], ['--queue'], ['-q']].entries()) {
      await runManagement('send', [
        'worker',
        '--prompt-file',
        fixture.prompt,
        '--request-id',
        `${fixture.channel.hostId}:send-${index}`,
        ...mode,
        '--json',
      ]);
      assert.deepEqual(fixture.requests[index].params, {
        sessionId: 'worker',
        prompt: text,
        ...(index === 0 ? { delivery: 'auto' } : {}),
      });
    }
    for (const flag of ['--queue', '-q'])
      await assert.rejects(
        runManagement('send', [
          'worker',
          '--prompt-file',
          fixture.prompt,
          '--request-id',
          `${fixture.channel.hostId}:conflict`,
          flag,
          '--observation',
          'a.' + 'b'.repeat(43),
        ]),
        /cannot combine/,
      );
  } finally {
    await fixture.close();
  }
});

test('hosted service tier preserves setup keys, canonicalizes Fast, and rejects invalid selections', async () => {
  const f = await host();
  try {
    for (const setup of [['codex'], ['--setup', 'saved']]) {
      for (const tier of [undefined, 'default', 'fast', 'priority', 'ultrafast']) {
        await runManagement('start', [...setup, '--prompt-file', f.prompt, ...(tier ? ['--service-tier', tier] : [])]);
        assert.equal(f.requests.at(-1)?.params.serviceTier, tier === 'fast' ? 'priority' : tier);
      }
    }
    const count = f.requests.length;
    for (const flags of [
      ['--service-tier', ''],
      ['--service-tier', 'auto'],
      ['--service-tier', 'fast', '--service-tier', 'fast'],
    ])
      await assert.rejects(runManagement('start', ['codex', '--prompt-file', f.prompt, ...flags]));
    await assert.rejects(
      runManagement('start', ['claude', '--prompt-file', f.prompt, '--service-tier', 'fast']),
      /only to Codex/,
    );
    assert.equal(f.requests.length, count);
  } finally {
    await f.close();
  }
});

test('hosted provider commands reject ambiguous grammar before requesting a window', async () => {
  const home = mkdtempSync(join(tmpdir(), 'arc-provider-grammar-'));
  const prompt = join(home, 'prompt.txt');
  writeFileSync(prompt, 'Review this project.');
  const request = vi.spyOn(sessionRequests, 'requestWindow').mockResolvedValue({ status: 'refused' });
  try {
    for (const selection of [
      [],
      [''],
      ['other'],
      ['claude', 'codex'],
      ['codex', 'codex'],
      ['--json', 'codex'],
      ['--provider', 'codex'],
      ['codex', '--provider', 'codex'],
      ['--setup', ''],
      ['codex', '--setup', 'saved'],
      ['--setup', 'saved', '--model', 'model'],
      ['--setup', 'saved', '--effort', 'high'],
      ['--setup', 'saved', '--permissions', 'never'],
      ['codex', '--native-option'],
    ])
      await assert.rejects(runManagement('start', [...selection, '--prompt-file', prompt]));
    await assert.rejects(
      runManagement('start', ['--window', 'W', 'codex', '--prompt-file', prompt]),
      /Choose arc start claude, arc start codex, or arc start --setup KEY/,
    );
    assert.equal(request.mock.calls.length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('named question sends preserve reader text and identity and refuse conflicting modes', async () => {
  const fixture = await host();
  try {
    const text = '  reader answer\n\tunchanged  ';
    writeFileSync(fixture.prompt, text);
    const id = '["request_user_input_async","item",1]';
    const args = [
      'worker',
      '--prompt-file',
      fixture.prompt,
      '--answer-question',
      id,
      '--request-id',
      `${fixture.channel.hostId}:answer`,
      '--json',
    ];
    await runManagement('send', args);
    assert.deepEqual(fixture.requests[0].params, { sessionId: 'worker', prompt: text, answerQuestion: id });
    for (const conflicting of [['--queue'], ['-q'], ['--observation', 'a.' + 'b'.repeat(43)]])
      await assert.rejects(runManagement('send', [...args, ...conflicting]), /cannot combine/);
    for (const invalid of ['', 'x'.repeat(4097)])
      await assert.rejects(
        runManagement(
          'send',
          args.map((one) => (one === id ? invalid : one)),
        ),
        /complete question ID/,
      );
    assert.equal(fixture.requests.length, 1);
  } finally {
    await fixture.close();
  }
});

test('rename sends a cleaned name and prints each result as text and JSON', async () => {
  const window = 'c'.repeat(24);
  const id = `${window}:rename`;
  const args = ['session-1', '--name', '  Re\u0301view \u0001\n branch ', '--window', window, '--request-id', id];
  const send = vi.spyOn(sessionRequests, 'requestWindow');
  const refusal =
    'This session runs outside this Arc window, and Claude Code can restore its earlier name. In that session, type: /rename Réview branch';
  for (const [result, line] of [
    [{ status: 'applied', name: 'Réview branch' }, 'Réview branch'],
    [{ status: 'refused', reason: refusal }, refusal],
    [{ status: 'failed', reason: 'The agent stopped.\nNo name confirmed.' }, 'The agent stopped. No name confirmed.'],
    [{ status: 'unknown', reason: 'Delivery is unknown.' }, `Delivery is unknown. Request ID ${id}.`],
  ] as const) {
    const reply = { version: 1, requestId: id, ...result };
    send.mockResolvedValue(reply);
    assert.equal(await runManagement('rename', args), line);
    assert.deepEqual(JSON.parse(await runManagement('rename', [...args, '--json'])), reply);
  }
  assert.deepEqual(
    send.mock.calls,
    Array.from({ length: 8 }, () => [
      'curate',
      { sessionId: 'session-1', action: 'rename', name: 'Réview branch', dryRun: false, force: false },
      window,
      undefined,
      id,
    ]),
  );
  const prefix = 'x'.repeat(198);
  const name = prefix + ' y';
  send.mockResolvedValue({ status: 'applied', name });
  assert.equal(await runManagement('rename', ['session-1', '--name', prefix + ' \u0001 y', '--window', window]), name);
  assert.equal(send.mock.calls.at(-1)?.[1].name, name);
});

test('rename rejects invalid names, a missing ID, and other curation flags before selecting a window', async () => {
  const send = vi.spyOn(sessionRequests, 'requestWindow').mockRejectedValue(new Error('Contacted the window'));
  for (const [args, reason] of [
    [['session-1'], /visible session name/],
    [['session-1', '--name', '\u200b \uFEFF'], /visible session name/],
    [['session-1', '--name', 'a'.repeat(199) + '🎵'], /within 200/],
    [['--name', 'Review'], /requires one session ID/],
    [['session-1', '--name', 'Review', '--label', 'Review'], /--label is unavailable/],
    [['session-1', '--name', 'Review', '--force'], /--force is unavailable/],
    [['session-1', '--name', 'Review', '--dry-run'], /--dry-run is unavailable/],
  ] as const) {
    await assert.rejects(runManagement('rename', [...args]), reason);
  }
  assert.equal(send.mock.calls.length, 0);
});

test('send toggles Remote Control for one session without a session variable', async () => {
  const fixture = await host();
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', undefined);
  vi.stubEnv('CODEX_THREAD_ID', undefined);
  try {
    const seen: unknown[] = [];
    fixture.channel.setRemoteControlHandler(async (params) => {
      seen.push(params);
      return { version: 1, session: 'session-1', status: 'connected', state: 'on', reason: 'Remote Control is on.' };
    });
    const { hostId } = fixture.channel;
    for (const command of ['/rc', '/RC', '/remote-control'])
      assert.equal(await runManagement('send', ['session-1', command, '--window', hostId]), 'Remote Control is on.');
    assert.deepEqual(seen, Array(3).fill({ sessionId: 'session-1' }));
    const id = `${hostId}:toggle`;
    assert.deepEqual(
      JSON.parse(await runManagement('send', ['session-1', '/rc', '--window', hostId, '--request-id', id, '--json'])),
      {
        version: 1,
        session: 'session-1',
        status: 'connected',
        state: 'on',
        reason: 'Remote Control is on.',
        requestId: id,
      },
    );
    assert.deepEqual(fixture.requests, []);
  } finally {
    await fixture.close();
  }
});

test('a Remote Control argument includes the path that Git Bash makes from it on Windows only', () => {
  const toggles = ['C:/Program Files/Git/rc', 'd:/git/RC', 'C:/Program Files/Git/remote-control'];
  const extended = ['C:/Program Files/Git/rc now', 'C:/Program Files/Git/remote-control on please'];
  for (const [args, expected] of [
    [toggles, 'toggle'],
    [extended, 'arguments'],
  ] as const)
    for (const arg of args) {
      assert.equal(remoteControlArgument(arg, 'win32', 'MINGW64'), expected, arg);
      assert.equal(remoteControlArgument(arg, 'win32', ''), null, arg);
      assert.equal(remoteControlArgument(arg, 'linux', 'MINGW64'), null, arg);
      assert.equal(remoteControlArgument(arg, 'darwin', 'MINGW64'), null, arg);
    }
  for (const arg of ['C:/Program Files/Git/src', 'C:/Program Files/Git/rc/file', 'session-2', '/usr/bin/rc'])
    assert.equal(remoteControlArgument(arg, 'win32', 'MINGW64'), null, arg);
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    assert.equal(remoteControlArgument('/rc', platform, ''), 'toggle', platform);
    assert.equal(remoteControlArgument('/rc now', platform, ''), 'arguments', platform);
  }
});

test('send refuses Remote Control with other text, another session, or a delivery flag', async () => {
  const send = vi.spyOn(sessionRequests, 'requestWindow').mockRejectedValue(new Error('Contacted the window'));
  for (const args of [
    ['session-1', '/rc now'],
    ['session-1', '/rc', 'session-2'],
    ['', '/rc'],
    ['session-1', '/rc', '--prompt-file', 'prompt.txt'],
    ['session-1', '/rc', '--observation', 'token'],
    ['session-1', '/rc', '--answer-question', 'question'],
    ['session-1', '/rc', '--queue'],
  ])
    await assert.rejects(runManagement('send', args), /^Error: Send \/rc by itself: arc send ID \/rc/, args.join(' '));
  await assert.rejects(runManagement('send', ['session-1', 'session-2']), /^Error: Usage: arc send ID --prompt-file/);
  assert.equal(send.mock.calls.length, 0);
});

test('a Remote Control result names its state as text and JSON, also when the reply is lost', async () => {
  const window = 'c'.repeat(24);
  const id = `${window}:generated`;
  const send = vi.spyOn(sessionRequests, 'requestWindow');
  const lost = { version: 1, status: 'unknown', requestId: id, window, reason: 'Delivery is unknown.' };
  const settled = { version: 1, session: 'session-2', requestId: id };
  for (const [reply, line] of [
    [lost, `Delivery is unknown. Request ID: ${id}.`],
    [{ ...settled, status: 'refused', state: 'on', reason: 'No\nchange.' }, 'No change. Remote Control is on.'],
    [{ ...settled, status: 'refused', state: 'off', reason: 'No change.' }, 'No change. Remote Control is off.'],
    [{ ...settled, status: 'refused', state: 'unknown', reason: 'No change.' }, 'No change.'],
    [{ ...settled, status: 'disconnected', state: 'off', reason: 'It is off.' }, 'It is off.'],
  ] as const) {
    send.mockResolvedValue(reply);
    assert.equal(await runManagement('send', ['session-1', '/rc', '--window', window]), line);
    assert.deepEqual(
      JSON.parse(await runManagement('send', ['session-1', '/rc', '--window', window, '--json'])),
      reply === lost ? { ...lost, session: 'session-1', state: 'unknown' } : reply,
    );
  }
});

test('keepalive starts, stops, and reports a loop as text and JSON, and refuses a duration past 24 hours', async () => {
  const fixture = await host();
  try {
    const seen: SessionRequest['params'][] = [];
    fixture.channel.setKeepaliveHandler((params) => {
      seen.push(params);
      const stopped = params.keepaliveAction === 'stop';
      return {
        version: 1,
        status: stopped ? 'stopped' : 'running',
        reason: stopped
          ? 'A stop request ended the loop.'
          : 'Arc sends a tick five minutes before the cache goes cold.',
        session: params.sessionId,
        endsAt: '2026-12-02T15:00:00.000Z',
        nextAt: stopped ? null : '2026-12-02T12:48:30.000Z',
        ticks: 2,
        unconfirmedTicks: 0,
        spent: 0.12345,
        coldPrice: 0.75,
        ...(stopped ? { stoppedAt: '2026-12-02T13:00:00.000Z', stopReason: 'stopped' } : {}),
      };
    });
    const id = `${fixture.channel.hostId}:keepalive`;
    assert.equal(
      await runManagement('keepalive', ['session-1', '--until', '3h', '--request-id', id]),
      [
        'Arc sends a tick five minutes before the cache goes cold.',
        'Ends: 2026-12-02T15:00:00.000Z.',
        'Next check: 2026-12-02T12:48:30.000Z.',
        'Ticks: 2. Estimated spend: $0.1235.',
      ].join('\n'),
    );
    assert.deepEqual(seen[0], { sessionId: 'session-1', keepaliveAction: 'start', durationMs: 3 * 60 * 60_000 });
    const stopped = JSON.parse(await runManagement('keepalive', ['session-1', '--stop', '--json']));
    assert.equal(stopped.stopReason, 'stopped');
    assert.match(stopped.requestId, new RegExp(`^${fixture.channel.hostId}:`));
    assert.equal(
      await runManagement('keepalive', ['session-1', '--stop']),
      'Stopped (stopped). A stop request ended the loop.\nTicks: 2. Estimated spend: $0.1235.',
    );
    const status = JSON.parse(await runManagement('keepalive', ['session-1', '--status', '--json']));
    assert.equal(status.status, 'running');
    assert.equal(status.requestId, undefined);
    assert.deepEqual(seen.at(-1), { sessionId: 'session-1', keepaliveAction: 'status' });
    assert.deepEqual(seen[1], { sessionId: 'session-1', keepaliveAction: 'stop' });
    await assert.rejects(runManagement('keepalive', ['session-1', '--until', '25h']), /from 1m to 24h/);
    await assert.rejects(runManagement('keepalive', ['session-1', '--until', '0m']), /from 1m to 24h/);
    await assert.rejects(runManagement('keepalive', ['session-1', '--until', '3h', '--stop']), /Usage: arc keepalive/);
    await assert.rejects(runManagement('keepalive', ['session-1', '--status', '--request-id', id]), /--status/);
    assert.equal(seen.length, 4);
  } finally {
    await fixture.close();
  }
});

test('compact idle sends one choice and prints it as text and JSON', async () => {
  const fixture = await host();
  try {
    const seen: unknown[] = [];
    fixture.channel.setIdleCompactHandler((params) => {
      seen.push(params);
      const status = params.idleCompact === 'off' ? 'off' : 'on';
      const reason = `Compact when idle is ${status}.`;
      return { version: 1, session: params.sessionId, status, followsSetting: status === 'off', reason };
    });
    assert.equal(await runManagement('compact-idle', ['session-1', '--on']), 'Compact when idle is on.');
    const off = JSON.parse(await runManagement('compact-idle', ['session-1', '--off', '--json']));
    assert.deepEqual([off.status, off.followsSetting], ['off', true]);
    assert.match(off.requestId, new RegExp(`^${fixture.channel.hostId}:`));
    assert.equal(await runManagement('compact-idle', ['session-1', '--status']), 'Compact when idle is on.');
    assert.deepEqual(
      seen,
      ['on', 'off', 'status'].map((idleCompact) => ({ sessionId: 'session-1', idleCompact })),
    );
    for (const args of [['session-1'], ['--on'], ['session-1', '--on', '--off']])
      await assert.rejects(runManagement('compact-idle', args), /Usage: arc compact idle/);
    await assert.rejects(runManagement('compact-idle', ['session-1', '--status', '--request-id', 'x:y']), /--status/);
    assert.equal(seen.length, 3);
  } finally {
    await fixture.close();
  }
});
