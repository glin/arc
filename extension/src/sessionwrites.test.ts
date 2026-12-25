import { activeWriterFailure } from './composerview';
import { GuardedAttempt } from './agentwire.ts';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as crypto from 'node:crypto';
import { Duplex } from 'node:stream';
import { WindowsPipeServer } from './windowpipe.ts';
import * as path from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { sessionAttention, type SessionListingRow } from './sessionreads.ts';
import { requestWindow, requesterIdentity } from './sessionrequests.ts';
import {
  ARCHIVE_COMPLETION_UNAVAILABLE,
  ARCHIVE_HOSTED_WORK_UNKNOWN,
  GUARDED_SEND_REASONS,
  slashSendRefusal,
  SessionReadObservations,
  runSessionRead,
  SessionWriteRequests,
  validSessionWrite,
  sessionWriteBinding,
  archiveRefusal,
  hostedBackgroundOf,
  guardedChannelSend,
  guardedDeliveryPort,
  guardedRefusal,
  guardedPanelPorts,
  guardedStartContext,
  interveneOnReaderInput,
  recordGuardedStart,
  runGuardedSend,
  agentMessageBinding,
  deliverReserved,
  soleLiveChild,
  runRemoteControlToggle,
  type RemoteControlReply,
  type RemoteControlTogglePorts,
} from './sessionwrites.ts';
import { keepaliveHostPorts } from './keepalive.ts';
import { OrderedReadOperations, type AgentReadRecord, type AgentReadSource } from './domain/read.ts';
import { CodexWire } from './codexwire.ts';
import { parseSessionRequest, WindowChannel } from './sessionrequests.ts';

import { reply, request, createWindowFixtures } from '../test/window-channel';

import { GuardChild, guardFixture, guardedRequest } from '../test/guarded-send';
import { claudeBackgroundReports } from '../test/claude-background';
import { AgentSession, claudePlan } from './agenthost';

const HOSTED_BACKGROUND = ['none', 'live', 'pending'] as const;

const sockets: Duplex[] = [];

const channels: WindowChannel[] = [];

const { fixture, connect } = createWindowFixtures(channels, sockets);

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(channels.splice(0).map((channel) => channel.dispose()));
});

test('read receipts refuse changed or foreign work and dry run preserves later admission', async () => {
  const record: AgentReadRecord = {
    provider: 'codex',
    sessionId: 'worker',
    source: 'source',
    scope: 'scope',
    sourceRevision: 'revision',
    promptId: 'prompt',
    startedAt: 10,
  };
  const facts = (): AgentReadSource => ({
    ...record,
    identitiesComplete: true,
    turns: [{ promptId: 'prompt', startedAt: 10, finished: true }],
  });
  const requester = { provider: 'claude' as const, id: 'reader' };
  const secret = Buffer.alloc(32, 7);
  const policy = new SessionReadObservations('activation', secret);
  const observation = policy.observe(requester, { records: [record], projection: 'bounded-projection' })!;
  assert.ok(observation);
  assert.deepEqual(policy.admit(observation, requester, 'worker', facts), [record]);
  for (const changed of [
    { sourceRevision: 'append' },
    { sourceRevision: 'truncated' },
    { source: 'replacement' },
    { scope: 'moved' },
    { provider: 'claude' as const },
    { identitiesComplete: false },
  ])
    assert.equal(
      policy.admit(observation, requester, 'worker', () => ({ ...facts(), ...changed })),
      null,
    );
  assert.equal(policy.admit(observation, { ...requester, id: 'foreign' }, 'worker', facts), null);
  assert.equal(policy.admit(observation, { ...requester, provider: 'codex' }, 'worker', facts), null);
  assert.equal(policy.admit(observation, requester, 'other', facts), null);
  assert.equal(new SessionReadObservations('other', secret).admit(observation, requester, 'worker', facts), null);
  assert.equal(policy.admit('x' + observation.slice(1), requester, 'worker', facts), null);
  assert.equal(
    policy.admit(observation, requester, 'worker', () => ({
      ...facts(),
      turns: [...facts().turns, { promptId: 'collision', startedAt: 10, finished: true }],
    })),
    null,
  );
  const operations = new OrderedReadOperations({ revision: 0, read: [], readTo: {}, since: 0, agentRead: [] });
  let writes = 0;
  const request = { requestId: 'dry', sessionId: 'worker', observation, requester, dryRun: true };
  const persist = async () => {
    writes++;
  };
  const dry = await runSessionRead(request, policy, operations, facts, persist, () => {});
  assert.equal(dry.status, 'dry-run');
  assert.equal(writes, 0);
  assert.equal(operations.snapshot().revision, 0);
  const applied = await runSessionRead(
    { ...request, requestId: 'apply', dryRun: false },
    policy,
    operations,
    facts,
    persist,
    () => {},
  );
  assert.equal(applied.status, 'applied');
  assert.equal(writes, 1);
  assert.deepEqual(operations.snapshot().read, []);
  assert.deepEqual(operations.snapshot().readTo, {});
  const refused = await runSessionRead(
    { ...request, requestId: 'fail', dryRun: false },
    policy,
    operations,
    facts,
    async () => {
      throw new Error('save failed');
    },
    () => {
      assert.fail('failed read published');
    },
  );
  assert.equal(refused.status, 'refused');
  assert.equal(operations.snapshot().revision, 1);
  let savedRevision = 0;
  const uncertain = await runSessionRead(
    { ...request, requestId: 'publication-failure', dryRun: false },
    policy,
    operations,
    facts,
    async (state) => {
      savedRevision = state.revision;
    },
    () => {
      throw new Error('publication failed');
    },
  );
  assert.equal(uncertain.status, 'unknown');
  assert.equal(savedRevision, 2);
  assert.equal(operations.snapshot().revision, 2);
  assert.deepEqual(operations.snapshot().agentRead, [record]);
});

test('read write retries retain settled outcomes after source changes and refuse conflicting payloads', async () => {
  const record: AgentReadRecord = {
    provider: 'codex',
    sessionId: 'worker',
    source: 'source',
    scope: 'scope',
    sourceRevision: 'revision',
    promptId: 'prompt',
    startedAt: 10,
  };
  const facts = (): AgentReadSource => ({
    ...record,
    identitiesComplete: true,
    turns: [{ promptId: 'prompt', startedAt: 10, finished: true }],
  });
  const policy = new SessionReadObservations('activation');
  const requester = { provider: 'claude' as const, id: 'reader' };
  const observation = policy.observe(requester, { records: [record], projection: 'bounded' })!;
  const owner = new OrderedReadOperations({ revision: 0, read: [], readTo: {}, since: 0, agentRead: [] });
  const request = { requestId: 'retained', sessionId: 'worker', observation, requester, dryRun: false };
  let writes = 0;
  const result = await runSessionRead(
    request,
    policy,
    owner,
    facts,
    async () => {
      writes++;
    },
    () => {},
  );
  assert.equal(result.status, 'applied');
  await owner.run(
    { id: 'reader-removal', action: 'reset', observedRevision: 0, since: 0 },
    facts,
    async () => {},
    () => {},
  );
  const retried = await runSessionRead(
    request,
    policy,
    owner,
    () => null,
    async () => assert.fail('retry persisted'),
    () => {},
  );
  assert.deepEqual(retried, result);
  assert.equal(writes, 1);
  assert.deepEqual(owner.snapshot().agentRead, []);
  const conflict = await runSessionRead(
    { ...request, dryRun: true },
    policy,
    owner,
    facts,
    async () => {},
    () => {},
  );
  assert.equal(conflict.status, 'refused');
});

test('read writes retain unknown storage settlement and prevent later applied outcomes', async () => {
  const record: AgentReadRecord = {
    provider: 'codex',
    sessionId: 'worker',
    source: 'source',
    scope: 'scope',
    sourceRevision: 'revision',
    promptId: 'prompt',
    startedAt: 10,
  };
  const facts = (): AgentReadSource => ({
    ...record,
    identitiesComplete: true,
    turns: [{ promptId: 'prompt', startedAt: 10, finished: true }],
  });
  const policy = new SessionReadObservations('activation');
  const requester = { provider: 'claude' as const, id: 'reader' };
  const observation = policy.observe(requester, { records: [record], projection: 'bounded' })!;
  const owner = new OrderedReadOperations({ revision: 0, read: [], readTo: {}, since: 0, agentRead: [] });
  const request = { requestId: 'unknown', sessionId: 'worker', observation, requester, dryRun: false };
  let writes = 0;
  const persist = async () => {
    writes++;
    return { status: 'unknown' as const };
  };
  const publish = () => assert.fail('unknown storage published');
  assert.equal((await runSessionRead(request, policy, owner, facts, persist, publish)).status, 'unknown');
  assert.equal((await runSessionRead(request, policy, owner, facts, persist, publish)).status, 'unknown');
  assert.equal(
    (await runSessionRead({ ...request, requestId: 'later' }, policy, owner, facts, persist, publish)).status,
    'unknown',
  );
  assert.equal(owner.snapshot().revision, 0);
  assert.equal(writes, 1);
});

// These cases catch duplicate acceptance and unsafe archive admission with no provider or browser startup.
test('session writes retain one acceptance across equal concurrent retries and refuse conflicts, capacity and old activations', async () => {
  const book = new SessionWriteRequests('window', 1);
  let finish!: (value: unknown) => void;
  let calls = 0;
  const apply = () => {
    calls++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const first = book.run('window:1', { prompt: 'work', setup: { model: 'a', effort: 'high' } }, apply);
  const second = book.run('window:1', { setup: { effort: 'high', model: 'a' }, prompt: 'work' }, apply);
  await vi.waitFor(() => assert.equal(calls, 1));
  await assert.rejects(book.run('window:1', { prompt: 'different' }, apply), /different request/);
  await assert.rejects(book.run('window:2', {}, apply), /limit/);
  await assert.rejects(new SessionWriteRequests('reloaded').run('window:1', {}, apply), /unknown/);
  finish({ sessionId: 'accepted' });
  assert.deepEqual(await first, await second);
  assert.deepEqual(await book.run('window:1', { prompt: 'work', setup: { model: 'a', effort: 'high' } }, apply), {
    sessionId: 'accepted',
  });
  assert.equal(calls, 1);
});

// Catches a shared budget too small for an agent day of starts, curation and sends.
test('the shared write budget admits 4,096 distinct IDs and names the reload at the next', async () => {
  const book = new SessionWriteRequests('window');
  for (let n = 0; n < 4096; n++) await book.run(`window:${n}`, { n }, () => ({ status: 'applied' }));
  await assert.rejects(
    book.run('window:4096', {}, () => ({ status: 'applied' })),
    { message: 'This Arc window has reached its session-write request limit. Reload the window to reset it.' },
  );
});

// Catches a send budget that rises with the shared budget, so a runaway send loop no longer stops early.
test('the 257th guarded send refuses while a start still admits', async () => {
  const book = new SessionWriteRequests('window');
  const accept = (id: string) => () => ({ ...guardedRefusal(id, 'Next.', ''), status: 'accepted' as const });
  for (let n = 0; n < 256; n++) await book.runGuarded(`window:send-${n}`, { n }, accept(`window:send-${n}`));
  await assert.rejects(book.runGuarded('window:send-256', {}, accept('window:send-256')), /limit/);
  assert.deepEqual(await book.run('window:start', { method: 'start' }, () => ({ status: 'accepted' })), {
    status: 'accepted',
  });
});

test('archive without force refuses by status, attention, facts and the hosted child, and force admits every one', () => {
  const RUNNING =
    'The session is running or needs input. Use --force only when the reader asked to archive this session.';
  const UNREAD =
    'The completed session is unread. Use --force only when the reader asked to archive this session or its finished set.';
  const HIDDEN =
    'The Arc panel is hidden, so Arc cannot see whether the session needs input. Show Arc and retry. Use --force only when the reader asked to archive this session or its finished set.';
  // The unavailable text grants force for a named session only, so it never offers a finished set.
  const UNAVAILABLE =
    'Arc cannot tell whether the session finished. Use --force when the reader asked to archive this session.';
  const HOSTED =
    'Arc still runs this session and cannot tell whether background work in it ended. Archiving can end that work. Use --force only when the reader confirmed that the work can end.';
  assert.deepEqual([ARCHIVE_COMPLETION_UNAVAILABLE, ARCHIVE_HOSTED_WORK_UNKNOWN], [UNAVAILABLE, HOSTED]);
  const attentions = ['idle', 'unread', 'unknown', 'running', 'input'] as const;
  const finished = [null, UNREAD, HIDDEN, RUNNING, RUNNING];
  const unavailable = [UNAVAILABLE, UNAVAILABLE, UNAVAILABLE, RUNNING, RUNNING];
  const active = [RUNNING, RUNNING, RUNNING, RUNNING, RUNNING];
  // Each row holds the refusals without a hosted child, in the order of `attentions`.
  const table = [
    ...(['done', 'none', 'failed', 'interrupted', 'stopped'] as const).flatMap((runStatus) => [
      { runStatus, facts: 'current' as const, refusals: finished },
      { runStatus, facts: 'stale' as const, refusals: unavailable },
      { runStatus, facts: 'unparsed' as const, refusals: unavailable },
    ]),
    ...(['current', 'stale', 'unparsed'] as const).flatMap((facts) => [
      { runStatus: 'unknown' as const, facts, refusals: unavailable },
      { runStatus: 'running' as const, facts, refusals: active },
      { runStatus: 'waiting' as const, facts, refusals: active },
    ]),
  ];
  for (const { runStatus, facts, refusals } of table)
    for (const [index, attention] of attentions.entries()) {
      const row = { facts, runStatus, attention } as SessionListingRow;
      const none = refusals[index];
      const label = JSON.stringify(row);
      assert.equal(archiveRefusal(row, false, 'none'), none, label);
      assert.equal(archiveRefusal(row, false, 'live'), none === UNAVAILABLE ? HOSTED : none, label);
      assert.equal(archiveRefusal(row, false, 'pending'), HOSTED, label);
      for (const hosted of HOSTED_BACKGROUND) assert.equal(archiveRefusal(row, true, hosted), null, label + hosted);
    }
});

test('hosted background work reads the live children of the exact session, and pending work wins', () => {
  const child = (sessionId: string | null, state: { exited?: boolean; backgroundPending?: boolean } = {}) => ({
    sessionId,
    exited: false,
    ...state,
  });
  const claude = { agent: 'claude', ...child('one') };
  const codex = { agent: 'codex', ...child('one') };
  const pending = { agent: 'claude', ...child('one', { backgroundPending: true }) };
  for (const [states, expected] of [
    [[], 'none'],
    [[pending], 'pending'],
    [[claude], 'live'],
    [[codex], 'live'],
    [[codex, pending], 'pending'],
    [[pending, codex], 'pending'],
    [[child('one', { exited: true, backgroundPending: true })], 'none'],
    [[child('one', { exited: true, backgroundPending: true }), codex], 'live'],
    [[child('two', { backgroundPending: true }), child(null, { backgroundPending: true })], 'none'],
  ] as const)
    assert.equal(hostedBackgroundOf(states, 'one'), expected, JSON.stringify(states));
});

// A Claude session whose first turn is running.
async function workingClaudeSession() {
  const written: { type?: string; request_id?: string }[] = [];
  let environment: Record<string, string> = {};
  let out: (chunk: string) => void = () => undefined;
  const say = (record: object) => out(JSON.stringify({ session_id: 'worker', ...record }) + '\n');
  const session = new AgentSession(
    'worker',
    claudePlan({ command: 'claude', leadingArgs: [], env: {} }, { cwd: '/ws', resume: 'worker' }),
    (_command, _args, _cwd, env) => {
      environment = env;
      return {
        stdin: { write: (line: string) => void written.push(JSON.parse(line)), end: () => undefined },
        stdout: { setEncoding: () => undefined, on: (_event, listener) => void (out = listener) },
        stderr: { setEncoding: () => undefined, on: () => undefined },
        kill: () => undefined,
        on: () => undefined,
      };
    },
    () => undefined,
    () => undefined,
  );
  const opening = session.start();
  say({ type: 'control_response', response: { subtype: 'success', request_id: written[0].request_id, response: {} } });
  await opening;
  const reports = claudeBackgroundReports(say, () => environment);
  await session.prompt('start the work');
  reports.running();
  return { session, say, reports };
}

test('a task list that names a resumed subagent refuses an observed follow-up and an unforced archive', async () => {
  const { session, reports } = await workingClaudeSession();
  reports.list('local_agent');
  reports.endTurn();
  assert.equal(session.guardedIdle(), null);
  assert.equal(hostedBackgroundOf([session.state()], 'worker'), 'pending');
  const row = { facts: 'current', runStatus: 'done', attention: 'idle' } as SessionListingRow;
  assert.equal(
    archiveRefusal(row, false, hostedBackgroundOf([session.state()], 'worker')),
    ARCHIVE_HOSTED_WORK_UNKNOWN,
  );

  const { child, writes, send } = guardFixture();
  const { backgroundPending, backgroundAgents } = session.state();
  child.background = { backgroundPending, backgroundAgents };
  assert.equal((await send()).reason, GUARDED_SEND_REASONS.busy);
  assert.equal(writes.length, 0);
  void session.dispose();
});

test('an open background launch record alone does not refuse an observed follow-up', async () => {
  const { session, say, reports } = await workingClaudeSession();
  say({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch', input: { run_in_background: true } }] },
  });
  reports.endTurn();
  const { backgroundPending, backgroundAgents } = session.state();
  assert.deepEqual([backgroundPending, backgroundAgents], [true, undefined]);
  const { child, writes, send } = guardFixture();
  child.background = { backgroundPending, backgroundAgents };
  const sending = send();
  await vi.waitFor(() => assert.equal(writes.length, 1));
  writes[0].settle({ outcome: 'accepted', nativeTurnId: null, reason: '' });
  assert.equal((await sending).status, 'accepted');
  void session.dispose();
});

test('archive refuses background subagents and background commands with and without force, and never suggests force', () => {
  for (const runStatus of ['subagents', 'background'] as const)
    for (const visible of [true, false])
      for (const facts of ['current', 'stale', 'unparsed'] as const)
        for (const force of [false, true])
          for (const hosted of HOSTED_BACKGROUND) {
            const attention = sessionAttention(visible, runStatus, false);
            const reason = archiveRefusal({ facts, runStatus, attention } as SessionListingRow, force, hosted);
            const label = JSON.stringify({ runStatus, attention, facts, force, hosted });
            assert.match(
              reason ?? '',
              /^Arc cannot tell whether background work in the session ended, and archive can end it\. Once the reader confirms the work ended, archive the session from Arc's session list\.$/,
              label,
            );
            assert.doesNotMatch(reason ?? '', /--force/, label);
          }
});

test(
  'the authenticated window channel retains write acceptance across a disconnected caller and rejects conflicting retries',
  { tags: ['subprocess'] },
  async () => {
    const { channel, home, entry } = await fixture();
    let calls = 0;
    let release!: () => void;
    channel.setRequestHandler(async () => {
      calls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { status: 'accepted', sessionId: 'only-launch' };
    });
    const params = {
      prompt: 'work',
      agentRun: false,
      setup: { kind: 'custom' as const, agent: 'codex', model: '', effort: '', permissionMode: '' },
    };
    const id = channel.hostId + ':one';
    // The binding includes the requester, so the retry runs with the same absent requester as the raw request.
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
    vi.stubEnv('CODEX_THREAD_ID', '');
    const socket =
      process.platform === 'win32'
        ? await WindowsPipeServer.connect(
            entry.address,
            entry.pid,
            entry.transportPid!,
            path.join(home, 'hosts', `${channel.hostId}.json`),
          )
        : net.createConnection(entry.address);
    sockets.push(socket);
    socket.on('error', () => {});
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    socket.write(JSON.stringify(request(entry, { id, method: 'start', params })) + '\n');
    await vi.waitFor(() => assert.equal(calls, 1));
    socket.destroy();
    const retried = requestWindow('start', params, channel.hostId, home, id);
    release();
    assert.equal(((await retried) as { sessionId: string }).sessionId, 'only-launch');
    assert.equal(calls, 1);
    await assert.rejects(
      requestWindow('start', { ...params, prompt: 'other' }, channel.hostId, home, id),
      /different request/,
    );
  },
);

test('guarded sends refuse other coordinators, old activations, ambiguous requesters, and empty prompts with no write', async () => {
  const { policy, coordinator, facts, writes, send } = guardFixture();
  assert.equal(policy.observe('worker', { provider: 'codex', id: 'coordinator' }, facts), null);
  assert.equal(policy.observe('worker', { provider: 'claude', id: 'other' }, facts), null);
  for (const requester of [
    { provider: 'claude' as const, id: 'other' },
    { provider: 'codex' as const, id: 'coordinator' },
  ])
    assert.equal((await send({ requester })).reason, GUARDED_SEND_REASONS.unrelated);
  assert.equal((await send({ activation: 'reloaded' })).reason, GUARDED_SEND_REASONS.unrelated);
  assert.equal((await send({ sessionId: 'unrecorded' })).reason, GUARDED_SEND_REASONS.unrelated);
  assert.equal((await send({ requester: null })).reason, GUARDED_SEND_REASONS.requester);
  for (const prompt of ['', '  \n']) assert.equal((await send({ prompt })).reason, GUARDED_SEND_REASONS.prompt);
  assert.deepEqual(requesterIdentity({ CLAUDE_CODE_SESSION_ID: 'a', CODEX_THREAD_ID: 'b' }), {
    requester: 'a',
    provider: null,
    ambiguous: true,
  });
  assert.deepEqual(requesterIdentity({ CODEX_THREAD_ID: 'b' }), {
    requester: 'b',
    provider: 'codex',
    ambiguous: false,
  });
  assert.equal(
    policy.recordStart({
      requester: coordinator,
      activation: 'old',
      worker: 'w2',
      child: new GuardChild(),
    }),
    false,
  );
  assert.equal(writes.length, 0);
  const wire = { id: 'w:1', version: 1, token: 'b'.repeat(64), requester: 'coordinator', method: 'send' };
  const sendParams = { sessionId: 'worker', prompt: 'next', observation: 'a.' + 'b'.repeat(43) };
  assert.ok(parseSessionRequest({ ...wire, requesterProvider: 'claude', params: sendParams }));
  assert.ok(parseSessionRequest({ ...wire, params: sendParams }));
  for (const invalid of [
    { ...wire, requesterProvider: 'other', params: sendParams },
    { ...wire, requester: null, requesterProvider: 'codex', params: sendParams },
    { ...wire, method: 'curate', requesterProvider: 'claude', params: sendParams },
    { ...wire, params: { ...sendParams, observation: 'no-signature' } },
    { ...wire, params: { ...sendParams, path: '/tmp/prompt' } },
  ])
    assert.equal(parseSessionRequest(invalid), null);
});

const PUBLISHED = {
  agent: 'claude',
  commands: [{ name: 'clear', builtin: true }, { name: 'code-review', builtin: true }, { name: 'ship' }],
  skills: ['review', 'arc-session-tools:arc-sessions', 'code-review'],
};

test('a slash send to a Claude session passes only for a command the session publishes as its own', () => {
  for (const outcome of ['No prompt was sent.', 'No message was sent.', 'No message was queued.'])
    assert.ok(slashSendRefusal('/clear', PUBLISHED, outcome)?.endsWith(` ${outcome}`), outcome);
  for (const text of [
    '/ship plan.md',
    '  /ship',
    '/review\n',
    '/arc-session-tools:arc-sessions',
    '/code-review',
    'Run the ship skill.',
    '/tmp/notes.txt holds the plan',
  ])
    assert.equal(slashSendRefusal(text, PUBLISHED, 'No prompt was sent.'), null, text);
  const unclassifiable = { agent: 'claude', commands: [{ name: 'ship' }], skills: ['review'] };
  const nothingPublished = { agent: 'claude', commands: [], skills: ['review'] };
  for (const [text, target, command] of [
    ['/clear', PUBLISHED, '/clear'],
    ['  /clear now', PUBLISHED, '/clear'],
    ['/Ship', PUBLISHED, '/Ship'],
    ['/arc-sessions', PUBLISHED, '/arc-sessions'],
    ['/missing', PUBLISHED, '/missing'],
    ['/ship', unclassifiable, '/ship'],
    ['/review', unclassifiable, '/review'],
    ['/review', nothingPublished, '/review'],
  ] as const)
    assert.ok(slashSendRefusal(text, target, 'No prompt was sent.')?.includes(command), `${text} passed`);
  // Before the first init message only the command list holds names, so a skill that only init names refuses.
  const noSkillsYet = { ...PUBLISHED, skills: [] };
  assert.equal(slashSendRefusal('/ship', noSkillsYet, 'No prompt was sent.'), null);
  assert.ok(slashSendRefusal('/code-review', noSkillsYet, 'No prompt was sent.')?.includes('/code-review'));
  assert.ok(slashSendRefusal('/review', noSkillsYet, 'No prompt was sent.')?.includes('/review'));
  for (const text of ['/clear', '/anything at all'])
    assert.equal(
      slashSendRefusal(text, { agent: 'codex', commands: [], skills: [] }, 'No prompt was sent.'),
      null,
      text,
    );
});

test('a guarded slash send reaches a published skill, and a built-in refuses with the worker record usable', async () => {
  const { policy, child, coordinator, facts, writes, send } = guardFixture();
  child.commands = PUBLISHED.commands;
  child.skills = PUBLISHED.skills;
  const observation = policy.observe('worker', coordinator, facts)!;
  const refused = await send({ prompt: '/clear', observation });
  assert.equal(refused.status, 'refused');
  assert.match(refused.reason, /\/clear.* No prompt was sent\.$/);
  assert.equal(writes.length, 0);
  const sending = send({ prompt: '/ship plan.md', observation });
  await vi.waitFor(() => assert.equal(writes.length, 1));
  writes[0].settle({ outcome: 'accepted', nativeTurnId: null, reason: '' });
  assert.equal((await sending).status, 'accepted');
});

test('a guarded slash send to Codex passes without a command list', async () => {
  const { child, writes, send } = guardFixture();
  child.agent = 'codex';
  const sending = send({ prompt: '/ship plan.md' });
  await vi.waitFor(() => assert.equal(writes.length, 1));
  writes[0].settle({ outcome: 'accepted', nativeTurnId: null, reason: '' });
  assert.equal((await sending).status, 'accepted');
});

test('guarded sends consume observations, bind source, scope, turn and assignment, and refuse unexplained changes before input', async () => {
  const { policy, child, coordinator, facts, writes, send } = guardFixture();
  const observation = policy.observe('worker', coordinator, facts)!;
  const first = send({ observation });
  await vi.waitFor(() => assert.equal(writes.length, 1));
  assert.equal((await send()).reason, GUARDED_SEND_REASONS.unsettled);
  writes[0].settle({ outcome: 'accepted', nativeTurnId: 'turn-2', reason: '' });
  const accepted = await first;
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.nativeTurnId, 'turn-2');
  assert.equal(
    accepted.payloadSha256,
    crypto.createHash('sha256').update('Apply the accepted corrections.').digest('hex'),
  );
  assert.equal((await send({ observation })).reason, GUARDED_SEND_REASONS.stale);
  const tampered = observation.slice(0, -2) + (observation.endsWith('AA') ? 'BB' : 'AA');
  assert.equal((await send({ observation: tampered })).reason, GUARDED_SEND_REASONS.stale);
  for (const [field, value, reason] of [
    ['sourceRevision', 'revision-grown', GUARDED_SEND_REASONS.changed],
    ['sourceRevision', 'revision-after-turn', GUARDED_SEND_REASONS.stale],
    ['latestTurn', 'turn-after-turn', GUARDED_SEND_REASONS.stale],
    ['latestTurn', 'turn-9', GUARDED_SEND_REASONS.changed],
    ['scope', 'other-scope', GUARDED_SEND_REASONS.changed],
    ['sourceRevision', null, GUARDED_SEND_REASONS.unavailable],
    ['current', false, GUARDED_SEND_REASONS.unavailable],
    ['archived', true, GUARDED_SEND_REASONS.unavailable],
    ['queued', 1, GUARDED_SEND_REASONS.busy],
    ['pendingSubmissions', 1, GUARDED_SEND_REASONS.busy],
    ['pendingControls', 1, GUARDED_SEND_REASONS.busy],
    ['background', true, GUARDED_SEND_REASONS.busy],
    ['background', null, GUARDED_SEND_REASONS.unavailable],
  ] as const) {
    const observed = policy.observe('worker', coordinator, facts)!;
    const saved = (facts as any)[field];
    (facts as any)[field] = value;
    // A tracked turn end explains the change, so the observation is stale rather than changed outside Arc.
    if (String(value).endsWith('after-turn')) child.turnEnds += 1;
    assert.equal((await send({ observation: observed })).reason, reason, `${field} ${value}`);
    (facts as any)[field] = saved;
  }
  // An observation from before an accepted delivery sees the delivery's growth as tracked work.
  const beforeDelivery = policy.observe('worker', coordinator, facts)!;
  const delivery = send();
  await vi.waitFor(() => assert.equal(writes.length, 2));
  writes[1].settle({ outcome: 'accepted', nativeTurnId: 'turn-3', reason: '' });
  assert.equal((await delivery).status, 'accepted');
  facts.sourceRevision = 'revision-after-delivery';
  assert.equal((await send({ observation: beforeDelivery })).reason, GUARDED_SEND_REASONS.stale);
  facts.sourceRevision = 'revision-1';
  for (const [idle, reason] of [
    ['busy', GUARDED_SEND_REASONS.busy],
    ['unconfirmed', GUARDED_SEND_REASONS.unavailable],
    ['unavailable', GUARDED_SEND_REASONS.ownership],
  ] as const) {
    child.idle = idle;
    assert.equal((await send()).reason, reason);
  }
  child.idle = null;
  const beforeClear = policy.observe('worker', coordinator, facts)!;
  child.sessionId = 'cleared-successor';
  assert.equal((await send({ observation: beforeClear })).reason, GUARDED_SEND_REASONS.ownership);
  child.sessionId = 'worker';
  assert.equal(writes.length, 2);
});

test('a guarded send read while an accepted follow-up still runs refuses as busy, not as changed outside Arc', async () => {
  const { policy, child, coordinator, facts, writes, send } = guardFixture();
  const delivery = send();
  await vi.waitFor(() => assert.equal(writes.length, 1));
  writes[0].settle({ outcome: 'accepted', nativeTurnId: 'turn-2', reason: '' });
  assert.equal((await delivery).status, 'accepted');
  // The coordinator reads the worker while the accepted turn runs, and that turn then grows the source.
  child.idle = 'busy';
  const running = policy.observe('worker', coordinator, facts)!;
  facts.sourceRevision = 'revision-running-growth';
  facts.latestTurn = 'turn-2';
  assert.equal((await send({ observation: running })).reason, GUARDED_SEND_REASONS.busy);
  child.idle = null;
  facts.pendingControls = 1;
  assert.equal((await send({ observation: running })).reason, GUARDED_SEND_REASONS.busy);
  facts.pendingControls = 0;
  // With idle evidence and no tracked turn end, the same growth stays unexplained.
  assert.equal((await send({ observation: running })).reason, GUARDED_SEND_REASONS.changed);
  assert.equal(writes.length, 1);
});

// A removed child can still report unexited while its disposal finishes.
test('guarded observations require the exact retained child and keep retirement before the lease unwritten', async () => {
  const { policy, child, coordinator, facts, writes, port, send } = guardFixture();
  const ports = guardedPanelPorts(policy);
  const request = {
    id: 'window:read',
    requester: 'coordinator',
    requesterProvider: 'claude' as const,
    params: { sessionId: 'worker' },
  };
  const live = ports.guardedObservation(request, facts)!;
  assert.equal(typeof live, 'string');
  assert.equal(policy.precheck(guardedRequest(live, coordinator)), null);
  port.retained = null;
  assert.equal(child.state().exited, false);
  assert.equal(ports.guardedObservation(request, facts), null, 'retirement signed a read before disposal finished');
  assert.equal((await send({ observation: live })).reason, GUARDED_SEND_REASONS.ownership);
  const replacement = new GuardChild();
  port.retained = replacement;
  assert.equal(ports.guardedObservation(request, facts), null, 'a same-ID replacement signed the original child read');
  assert.equal((await send({ observation: live })).reason, GUARDED_SEND_REASONS.ownership);
  port.retained = child;
  child.exited = true;
  assert.equal(ports.guardedObservation(request, facts), null);
  child.exited = false;
  child.sessionId = 'another-session';
  assert.equal(ports.guardedObservation(request, facts), null);
  child.sessionId = 'worker';
  const beforeLease = ports.guardedObservation(request, facts)!;
  assert.equal(typeof beforeLease, 'string');
  port.withLease = async () => {
    port.retained = null;
    return null;
  };
  assert.equal((await send({ observation: beforeLease })).reason, GUARDED_SEND_REASONS.ownership);
  assert.deepEqual(writes, []);
  assert.deepEqual(child.attempts, []);
  assert.deepEqual(replacement.attempts, []);
});

test('reader intervention, retirement, writer conflicts, and unknown or shared-turn outcomes block guarded sends without a resend', async () => {
  const { policy, coordinator, facts, writes, port, send } = guardFixture();
  for (const reader of ['worker', 'coordinator']) {
    const observation = policy.observe('worker', coordinator, facts)!;
    policy.intervene(reader);
    assert.equal((await send({ observation })).reason, GUARDED_SEND_REASONS.stale, reader);
  }
  policy.intervene('unrelated-session');
  const beforeRetirement = policy.observe('worker', coordinator, facts)!;
  port.alive = false;
  assert.equal((await send({ observation: beforeRetirement })).reason, GUARDED_SEND_REASONS.ownership);
  port.alive = true;
  port.leased = false;
  assert.equal((await send()).reason, GUARDED_SEND_REASONS.ownership);
  port.leased = true;
  assert.equal(writes.length, 0);
  const unknown = send();
  await vi.waitFor(() => assert.equal(writes.length, 1));
  writes[0].settle({ outcome: 'unknown', nativeTurnId: null, reason: 'the agent did not answer' });
  assert.equal((await unknown).status, 'unknown');
  const later = policy.observe('worker', coordinator, facts)!;
  assert.equal((await send({ observation: later, prompt: 'Different text.' })).reason, GUARDED_SEND_REASONS.blocked);
  policy.intervene('coordinator');
  assert.equal((await send()).reason, GUARDED_SEND_REASONS.blocked);
  policy.intervene('worker');
  const shared = send();
  await vi.waitFor(() => assert.equal(writes.length, 2));
  const pending = policy.observe('worker', coordinator, facts)!;
  writes[1].settle({ outcome: 'unknown', nativeTurnId: 'turn-1', reason: 'joined', sharedTurn: true });
  assert.deepEqual([(await shared).status, (await shared).nativeTurnId], ['unknown', 'turn-1']);
  assert.equal((await send({ observation: pending })).reason, GUARDED_SEND_REASONS.stale);
  policy.intervene('worker');
  facts.writerConflict = true;
  assert.equal((await send()).reason, GUARDED_SEND_REASONS.ownership);
  facts.writerConflict = false;
  assert.equal((await send()).reason, GUARDED_SEND_REASONS.ownership);
  assert.equal(writes.length, 2);
});

test(
  'the window channel retains guarded sends by requester, provider, target, observation and exact text, and refuses without an owner record',
  { tags: ['subprocess'] },
  async () => {
    const { channel, home } = await fixture();
    const observation = 'b'.repeat(40) + '.' + 'c'.repeat(43);
    const params = { sessionId: 'worker', prompt: 'Line one\nLínea dos ✓', observation };
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'coordinator');
    vi.stubEnv('CODEX_THREAD_ID', '');
    try {
      const refused = (await requestWindow('send', params, channel.hostId, home, channel.hostId + ':none')) as any;
      assert.equal(refused.status, 'refused');
      assert.equal(refused.reason, GUARDED_SEND_REASONS.unrelated);
      const seen: any[] = [];
      let release!: () => void;
      channel.setGuardedSendHandler(async (request) => {
        seen.push(request);
        await new Promise<void>((resolve) => (release = resolve));
        return {
          version: 1,
          status: 'accepted',
          requestId: request.id,
          payloadSha256: 'x',
          nativeTurnId: 't',
          reason: '',
        };
      });
      const id = channel.hostId + ':one';
      const first = requestWindow('send', params, channel.hostId, home, id);
      await vi.waitFor(() => assert.equal(seen.length, 1));
      assert.equal(seen[0].requesterProvider, 'claude');
      assert.equal(seen[0].params.prompt, params.prompt);
      const retry = requestWindow('send', params, channel.hostId, home, id);
      release();
      assert.deepEqual(await first, await retry);
      assert.equal(seen.length, 1);
      await assert.rejects(
        requestWindow('send', { ...params, prompt: 'Other text' }, channel.hostId, home, id),
        /different request/,
      );
      await assert.rejects(
        requestWindow('send', { ...params, observation: 'd' + observation.slice(1) }, channel.hostId, home, id),
        /different request/,
      );
      vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
      vi.stubEnv('CODEX_THREAD_ID', 'coordinator');
      await assert.rejects(requestWindow('send', params, channel.hostId, home, id), /different request/);
      await assert.rejects(
        requestWindow('send', { ...params, prompt: '"'.repeat(40_000) }, channel.hostId, home, channel.hostId + ':big'),
        /channel limit/,
      );
      assert.equal(seen.length, 1);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test('guarded sends keep an observation that a wire refusal before the write left unused, and compose full-sentence reasons', async () => {
  const { policy, coordinator, facts, writes, port, send } = guardFixture();
  const observation = policy.observe('worker', coordinator, facts)!;
  const write = port.write;
  const unwritten = (reason: string) => (_child: GuardChild, _text: string) => {
    const attempt = new GuardedAttempt('unwritten');
    attempt.settle({ outcome: 'unknown', nativeTurnId: null, reason });
    return attempt;
  };
  port.write = unwritten('the session identity is unknown');
  const refused = await send({ observation });
  assert.deepEqual(
    [refused.status, refused.reason],
    ['refused', 'The session identity is unknown. No prompt was sent.'],
  );
  port.write = unwritten(GUARDED_SEND_REASONS.unsettled);
  assert.equal((await send({ observation })).reason, GUARDED_SEND_REASONS.unsettled);
  port.write = unwritten('the agent is no longer running, so the prompt was not sent');
  assert.equal((await send({ observation })).reason, 'The agent is no longer running, so the prompt was not sent.');
  port.write = write;
  const pending = send({ observation });
  await vi.waitFor(() => assert.equal(writes.length, 1));
  writes[0].settle({ outcome: 'unknown', nativeTurnId: null, reason: 'the agent did not answer' });
  const unknown = await pending;
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.reason, 'The agent did not answer. Delivery is unknown. Arc will not resend this prompt.');
});

// Catches a second place that clears the unknown-delivery block, such as a callback wrapper or the port for input
// the panel has not accepted yet. Only the accepted-input port clears it.
test('reader callbacks and unaccepted input make observations stale, and only accepted reader input clears an unknown block', async () => {
  const { policy, coordinator, facts, writes, send } = guardFixture();
  const unknown = send();
  await vi.waitFor(() => assert.equal(writes.length, 1));
  writes[0].settle({ outcome: 'unknown', nativeTurnId: null, reason: 'the agent did not answer' });
  assert.equal((await unknown).status, 'unknown');
  const panel = {
    onSendPrompt: async (..._args: unknown[]) => ({ delivered: true, reason: '', turnId: 4 }),
    onCompact: async (..._args: unknown[]) => ({ delivered: true, reason: '' }),
    onClear: async (..._args: unknown[]) => ({ delivered: false, reason: 'no' }),
    onStopTurn: (..._args: unknown[]) => undefined,
    onAnswerAsk: (..._args: unknown[]) => true,
  };
  interveneOnReaderInput(panel, policy);
  const ports = guardedPanelPorts(policy);
  const unaccepted: [string, () => unknown][] = [
    ['delivered prompt', () => panel.onSendPrompt('claude', 'worker', null, { text: 'x', assets: [] })],
    ['delivered compaction', () => panel.onCompact('claude', 'worker', null)],
    ['rejected clear', () => panel.onClear('claude', 'worker', null, 'name')],
    ['stop', () => panel.onStopTurn('claude', 'worker')],
    ['accepted answer', () => panel.onAnswerAsk('worker', 'ask', 'yes')],
    ['input the panel has not accepted yet', () => ports.onReaderInput('worker')],
  ];
  for (const [name, call] of unaccepted) {
    const before = policy.observe('worker', coordinator, facts)!;
    await call();
    assert.equal(policy.precheck(guardedRequest(before, coordinator)), GUARDED_SEND_REASONS.stale, name);
    const after = policy.observe('worker', coordinator, facts)!;
    assert.equal(policy.precheck(guardedRequest(after, coordinator)), GUARDED_SEND_REASONS.blocked, name);
  }
  assert.equal(panel.onAnswerAsk('worker', 'ask', 'yes'), true, 'the wrapper returns the callback result unchanged');
  ports.onReaderDirected('coordinator');
  assert.equal(
    policy.precheck(guardedRequest(policy.observe('worker', coordinator, facts)!, coordinator)),
    GUARDED_SEND_REASONS.blocked,
    'accepted input to the coordinator cleared its worker block',
  );
  const before = policy.observe('worker', coordinator, facts)!;
  ports.onReaderDirected('worker');
  assert.equal(policy.precheck(guardedRequest(before, coordinator)), GUARDED_SEND_REASONS.stale);
  assert.equal(policy.precheck(guardedRequest(policy.observe('worker', coordinator, facts)!, coordinator)), null);
  assert.equal(writes.length, 1);
});

test('guarded wiring intervenes on each directing reader callback, records only fresh starts, and delivers through the guarded prompt mode', async () => {
  const { policy, child, coordinator, facts } = guardFixture();
  const calls: unknown[][] = [];
  const callback =
    (name: string) =>
    (...args: unknown[]) =>
      calls.push([name, ...args]);
  const panel = {
    onSendPrompt: callback('send'),
    onCompact: callback('compact'),
    onClear: callback('clear'),
    onStopTurn: callback('stop'),
    onAnswerAsk: callback('answer'),
  };
  interveneOnReaderInput(panel, policy);
  const directing: [() => unknown, string][] = [
    [() => panel.onSendPrompt('claude', 'worker', null, { text: 'x', assets: [] }), 'onSendPrompt'],
    [() => panel.onCompact('claude', 'worker', null), 'onCompact'],
    [() => panel.onClear('claude', 'worker', null, 'name'), 'onClear'],
    [() => panel.onStopTurn('claude', 'worker'), 'onStopTurn'],
    [() => panel.onAnswerAsk('worker', 'ask', 'yes'), 'onAnswerAsk'],
  ];
  for (const [call, name] of directing) {
    const observation = policy.observe('worker', coordinator, facts)!;
    call();
    assert.equal(policy.precheck(guardedRequest(observation, coordinator)), GUARDED_SEND_REASONS.stale, name);
  }
  assert.equal(calls.length, directing.length);
  const kept = policy.observe('worker', coordinator, facts)!;
  panel.onSendPrompt('claude', 'worker', null, { text: 'x', assets: [] }, undefined, { requestId: 'window:g' });
  assert.equal(policy.precheck(guardedRequest(kept, coordinator)), null, 'guarded delivery is not reader input');

  const ports = guardedPanelPorts(policy);
  const read = { id: 'window:read', requester: 'coordinator', params: { sessionId: 'worker' } };
  assert.equal(ports.guardedObservation(read, facts), null, 'a read without the provider gets no observation');
  const signed = ports.guardedObservation({ ...read, requesterProvider: 'claude' }, facts)!;
  assert.equal(policy.precheck(guardedRequest(signed, coordinator)), null);
  ports.onReaderDirected('worker');
  assert.equal(policy.precheck(guardedRequest(signed, coordinator)), GUARDED_SEND_REASONS.stale);
  const installed = policy.facts;
  ports.installGuardedFacts(null);
  assert.equal(policy.facts, null);
  policy.facts = installed;

  const fresh = new GuardChild();
  fresh.sessionId = 'fresh';
  const start = guardedStartContext({
    id: 'window:start',
    requester: 'coordinator',
    requesterProvider: 'codex',
    params: {},
  });
  assert.deepEqual(start, { requestId: 'window:start', requester: { provider: 'codex', id: 'coordinator' } });
  const unattributed = guardedStartContext({ id: 'window:plain', requester: 'coordinator', params: {} });
  assert.equal(recordGuardedStart(policy, unattributed, fresh, fresh), false);
  assert.equal(
    recordGuardedStart(policy, start, fresh, new GuardChild()),
    false,
    'a replacement took the first prompt',
  );
  assert.equal(policy.owner('fresh'), null);
  assert.equal(recordGuardedStart(policy, start, fresh, fresh), true);
  assert.equal(policy.owner('fresh')?.child, fresh);

  let found: GuardChild | null = child;
  const delivery = guardedDeliveryPort(
    policy,
    {
      find: (_agent, _session) => found,
      withActivity: async (_key, work) => work(found!),
    },
    (error) => error === 'writer lock',
    () => 'uuid-1',
  );
  const owner = policy.owner('worker')!;
  assert.equal(delivery.live(owner), child);
  found = new GuardChild();
  found.lastError = 'writer lock';
  assert.equal(delivery.live(owner), null, 'a different live child is not the recorded writer');
  assert.equal(policy.precheck(guardedRequest(policy.observe('worker', coordinator, facts)!, coordinator)), null);
  assert.equal(await delivery.withLease(child, async () => 'leased'), null);
  found = child;
  assert.equal(await delivery.withLease(child, async () => 'leased'), 'leased');
  assert.equal(delivery.write(child, 'text').clientUuid, 'uuid-1');
  assert.deepEqual(child.attempts, ['text']);

  const sent: unknown[][] = [];
  const result = await guardedChannelSend(
    policy,
    {
      id: 'window:send',
      requester: 'coordinator',
      requesterProvider: 'claude',
      params: { sessionId: 'worker', prompt: 'Follow up.', observation: 'o.b' },
    },
    async (...args) => {
      sent.push(args);
      return {};
    },
  );
  assert.deepEqual(sent, [
    [
      'claude',
      'worker',
      null,
      { text: 'Follow up.', assets: [] },
      undefined,
      {
        requestId: 'window:send',
        activation: 'window',
        sessionId: 'worker',
        observation: 'o.b',
        requester: { provider: 'claude', id: 'coordinator' },
      },
    ],
  ]);
  assert.equal(result.status, 'refused');

  child.lastError = 'writer lock';
  delivery.live(owner);
  assert.equal(
    policy.precheck(guardedRequest(policy.observe('worker', coordinator, facts)!, coordinator)),
    GUARDED_SEND_REASONS.ownership,
  );
});

// Catches unbounded refused bindings and eviction that permits an old request ID to run again.
test('guarded admission exhaustion stops distinct refusals and retains the oldest equal and conflicting retries', async () => {
  const book = new SessionWriteRequests('window', 2);
  let applied = 0;
  const refuse = (id: string) => () => {
    applied += 1;
    return guardedRefusal(id, 'Next.', GUARDED_SEND_REASONS.busy);
  };
  for (const n of [0, 1]) await book.runGuarded(`window:${n}`, { prompt: `p${n}` }, refuse(`window:${n}`));
  for (const n of [2, 3])
    await assert.rejects(book.runGuarded(`window:${n}`, { prompt: `p${n}` }, refuse(`window:${n}`)), /limit/);
  await assert.rejects(book.runGuarded('window:2', { prompt: 'changed' }, refuse('window:2')), /limit/);
  const again = (await book.runGuarded('window:0', { prompt: 'p0' }, refuse('window:0'))) as { requestId: string };
  assert.equal(again.requestId, 'window:0');
  await assert.rejects(book.runGuarded('window:0', { prompt: 'changed' }, refuse('window:0')), /different request/);
  await assert.rejects(new SessionWriteRequests('reloaded').runGuarded('window:0', {}, refuse('window:0')), /unknown/);
  assert.equal(applied, 2, 'exhausted or retained request IDs invoked a handler');
});

// Catches asynchronous reservations that let concurrent requests exceed the lifetime allowance.
test('guarded admissions reserve capacity before concurrent handlers run and equal retries share the pending outcome', async () => {
  const book = new SessionWriteRequests('window', 2);
  const finish: (() => void)[] = [];
  let applied = 0;
  const refuse = (id: string) => () => {
    applied++;
    return new Promise<ReturnType<typeof guardedRefusal>>((resolve) => {
      finish.push(() => resolve(guardedRefusal(id, 'Next.', GUARDED_SEND_REASONS.busy)));
    });
  };
  const first = book.runGuarded('window:1', { prompt: 'Next.' }, refuse('window:1'));
  const equal = book.runGuarded('window:1', { prompt: 'Next.' }, refuse('window:1'));
  const second = book.runGuarded('window:2', { prompt: 'Next.' }, refuse('window:2'));
  await assert.rejects(book.runGuarded('window:3', {}, refuse('window:3')), /limit/);
  await assert.rejects(book.runGuarded('window:1', { prompt: 'Other.' }, refuse('window:1')), /different request/);
  assert.equal(applied, 2);
  assert.equal(finish.length, 2);
  for (const settle of finish) settle();
  assert.deepEqual(await first, await equal);
  await second;
  await assert.rejects(book.runGuarded('window:3', {}, refuse('window:3')), /limit/);
  assert.equal(applied, 2, 'settled refusals returned lifetime capacity');
});

// Catches accepted or unknown outcomes returning lifetime capacity or being delivered again at exhaustion.
test('accepted and unknown guarded admissions consume lifetime capacity and preserve duplicates without another delivery', async () => {
  const book = new SessionWriteRequests('window', 4, 3);
  let applied = 0;
  const outcomes = ['refused', 'accepted', 'unknown'] as const;
  const deliver = (status: (typeof outcomes)[number]) => () => {
    applied++;
    return { ...guardedRefusal(`window:${status}`, 'Next.', ''), status };
  };
  for (const status of outcomes) await book.runGuarded(`window:${status}`, { prompt: status }, deliver(status));
  await assert.rejects(book.runGuarded('window:overflow', {}, deliver('accepted')), /limit/);
  for (const status of outcomes) {
    const again = await book.runGuarded(`window:${status}`, { prompt: status }, deliver(status));
    assert.equal((again as { status: string }).status, status);
    await assert.rejects(
      book.runGuarded(`window:${status}`, { prompt: 'Other.' }, deliver(status)),
      /different request/,
    );
  }
  assert.equal(applied, 3);
});

// Catches starts and curation consuming the independent guarded lifetime allowance.
test('ordinary writes before a guarded send leave its lifetime allowance available', async () => {
  const book = new SessionWriteRequests('window', 4, 1);
  await book.run('window:start', { method: 'start' }, () => ({ status: 'accepted' }));
  await book.run('window:curate', { method: 'curate' }, () => ({ status: 'accepted' }));
  let applied = 0;
  const result = await book.runGuarded('window:send', { prompt: 'Next.' }, () => {
    applied++;
    return guardedRefusal('window:send', 'Next.', GUARDED_SEND_REASONS.busy);
  });
  assert.equal((result as { status: string }).status, 'refused');
  assert.equal(applied, 1);
});

// Catches loss of the production writer diagnostic or a conflict that clears with the transient child error.
test('the guarded delivery port recognizes Codex writer conflicts persistently and keeps attempted input unknown', async () => {
  const message = 'thread thread-7 already has an active writer';
  for (const race of ['before-input', 'receipt', 'retired', 'reader'] as const) {
    const attempted = race !== 'before-input';
    const { policy, child, coordinator, facts } = guardFixture();
    child.agent = 'codex';
    let found: GuardChild | null = child;
    const delivery = guardedDeliveryPort(
      policy,
      { find: () => found, withActivity: async (_key, work) => work(child) },
      activeWriterFailure,
      () => 'uuid-conflict',
    );
    const send = () =>
      runGuardedSend(policy, guardedRequest(policy.observe('worker', coordinator, facts)!, coordinator), delivery);
    if (attempted) {
      const sent: { id: number; method: string }[] = [];
      const wire = new CodexWire({
        send: (line) => sent.push(JSON.parse(line)),
        emit: () => {},
        clientInfo: { name: 'arc', title: 'Arc', version: '0.1.0' },
        cwd: 'C:\\ws',
      });
      const opening = wire.startThread({ cwd: 'C:\\ws' });
      wire.receive(JSON.stringify({ id: sent.at(-1)!.id, result: { thread: { id: 'worker' } } }));
      await opening;
      let providerFinished: Promise<void> | undefined;
      vi.spyOn(child, 'guardedPrompt').mockImplementation((text, uuid) => {
        child.attempts.push(text);
        const attempt = new GuardedAttempt(uuid);
        // AgentSession stores its transient error after the wire settles the receipt.
        providerFinished = wire.prompt(text, attempt).then(
          () => {},
          (error: Error) => {
            child.lastError = `the agent would not take the prompt: ${error.message}`;
          },
        );
        if (race === 'reader') {
          // This observer runs before the delivery port's observer and clears mutable child evidence.
          void attempt.receipt.then(() => {
            policy.intervene('worker');
            child.lastError = null;
          });
        }
        assert.equal(sent.at(-1)!.method, 'turn/start');
        wire.receive(JSON.stringify({ id: sent.at(-1)!.id, error: { code: -32000, message } }));
        if (race === 'retired') found = null;
        return attempt;
      });
      const result = await send();
      assert.equal(result.status, 'unknown', race);
      assert.equal(
        result.reason,
        `Thread thread-7 already has an active writer. ${GUARDED_SEND_REASONS.unknown}`,
        race,
      );
      await providerFinished;
      wire.close('finished');
      vi.spyOn(child, 'guardedPrompt').mockImplementation((text, uuid) => {
        child.attempts.push(text);
        const attempt = new GuardedAttempt(uuid);
        attempt.markWritten();
        attempt.settle({ outcome: 'accepted', nativeTurnId: 'unexpected-turn', reason: '' });
        return attempt;
      });
    } else {
      child.lastError = message;
      assert.equal((await send()).reason, GUARDED_SEND_REASONS.ownership);
    }
    child.lastError = null;
    policy.intervene('worker');
    found = child;
    const refused = await send();
    assert.equal(refused.status, 'refused');
    assert.equal(refused.reason, GUARDED_SEND_REASONS.ownership);
    assert.equal(
      child.attempts.length,
      attempted ? 1 : 0,
      `a persistent writer conflict allowed further input: ${race}`,
    );
  }
});

test(
  'guarded exhaustion retains same-ID refusals and leaves the independent start and curation allowance usable',
  { tags: ['subprocess'] },
  async () => {
    const { channel, home } = await fixture();
    (channel as any).writes = new SessionWriteRequests(channel.hostId, 2);
    let handled = 0;
    channel.setGuardedSendHandler(async (request) => {
      handled += 1;
      return {
        version: 1,
        status: 'refused',
        requestId: request.id,
        payloadSha256: 'x',
        nativeTurnId: null,
        reason: GUARDED_SEND_REASONS.busy,
      };
    });
    const starts: unknown[] = [];
    channel.setRequestHandler((request) => {
      starts.push(request);
      return { status: 'accepted' };
    });
    const params = { sessionId: 'worker', prompt: 'Next.', observation: 'b'.repeat(40) + '.' + 'c'.repeat(43) };
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'coordinator');
    vi.stubEnv('CODEX_THREAD_ID', '');
    try {
      for (const n of [1, 2])
        assert.equal(
          ((await requestWindow('send', params, channel.hostId, home, `${channel.hostId}:busy-${n}`)) as any).reason,
          GUARDED_SEND_REASONS.busy,
        );
      await assert.rejects(requestWindow('send', params, channel.hostId, home, `${channel.hostId}:busy-3`), /limit/);
      const again = (await requestWindow('send', params, channel.hostId, home, `${channel.hostId}:busy-1`)) as any;
      assert.equal(again.reason, GUARDED_SEND_REASONS.busy);
      assert.equal(handled, 2, 'a same-ID duplicate observes the retained refusal');
      await assert.rejects(
        requestWindow('send', { ...params, prompt: 'Other.' }, channel.hostId, home, `${channel.hostId}:busy-1`),
        /different request/,
      );
      const start = {
        setup: { kind: 'custom' as const, agent: 'claude', model: '', effort: '', permissionMode: '' },
        prompt: 'Start.',
        agentRun: true,
        pinned: false,
        labels: [] as string[],
      };
      assert.equal(
        ((await requestWindow('start', start, channel.hostId, home, `${channel.hostId}:start-1`)) as any).status,
        'accepted',
      );
      assert.equal(
        (
          (await requestWindow(
            'curate',
            { sessionId: 'worker', action: 'pin', dryRun: false, force: false },
            channel.hostId,
            home,
            `${channel.hostId}:curate-1`,
          )) as any
        ).status,
        'accepted',
      );
      assert.equal(starts.length, 2);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

const curateParams = (dryRun: boolean, action: 'pin' | 'archive' = 'archive') => ({
  sessionId: 'worker',
  action,
  dryRun,
  force: false,
});

// A curation handler that answers each evaluation with a fresh count.
function curationHandler(channel: WindowChannel) {
  const calls: { method: string; dryRun?: boolean }[] = [];
  channel.setRequestHandler((request) => {
    calls.push({ method: request.method, dryRun: request.params.dryRun });
    return {
      status: request.params.dryRun ? 'dry-run' : request.method === 'curate' ? 'applied' : 'accepted',
      n: calls.length,
    };
  });
  return calls;
}

// Catches curation dry runs that fill the shared table and lock out every later write in the window.
test(
  'curation dry runs leave the shared write budget to a start, a real archive and a send',
  { tags: ['subprocess'] },
  async () => {
    for (const write of ['start', 'archive', 'send'] as const) {
      const { channel, home } = await fixture();
      (channel as any).writes = new SessionWriteRequests(channel.hostId, 2);
      const calls = curationHandler(channel);
      channel.setGuardedSendHandler(async (request) => ({
        ...guardedRefusal(request.id, 'Next.', ''),
        status: 'accepted',
      }));
      for (const n of [1, 2, 3])
        assert.equal(
          (
            (await requestWindow(
              'curate',
              curateParams(true),
              channel.hostId,
              home,
              `${channel.hostId}:dry-${n}`,
            )) as any
          ).status,
          'dry-run',
          write,
        );
      const id = `${channel.hostId}:${write}`;
      vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'coordinator');
      vi.stubEnv('CODEX_THREAD_ID', '');
      try {
        const reply = (await (write === 'start'
          ? requestWindow(
              'start',
              {
                setup: { kind: 'custom', agent: 'claude', model: '', effort: '', permissionMode: '' },
                prompt: 'Start.',
                agentRun: true,
              },
              channel.hostId,
              home,
              id,
            )
          : write === 'archive'
            ? requestWindow('curate', curateParams(false), channel.hostId, home, id)
            : requestWindow(
                'send',
                { sessionId: 'worker', prompt: 'Next.', observation: 'b'.repeat(40) + '.' + 'c'.repeat(43) },
                channel.hostId,
                home,
                id,
              ))) as any;
        assert.equal(reply.status, write === 'archive' ? 'applied' : 'accepted', write);
        assert.equal(reply.requestId, id, write);
      } finally {
        vi.unstubAllEnvs();
      }
      assert.equal(calls.filter((call) => call.dryRun).length, 3, write);
    }
  },
);

// Catches a dry run that skips the activation or conflict checks, drops its request ID, or reserves the ID.
test(
  'a curation dry run re-evaluates each retry, keeps the activation and conflict checks, and carries its request ID',
  { tags: ['subprocess'] },
  async () => {
    const { channel, home, entry } = await fixture();
    const calls = curationHandler(channel);
    const dry = (id: string, action: 'pin' | 'archive' = 'archive') =>
      requestWindow('curate', curateParams(true, action), channel.hostId, home, id) as Promise<any>;
    const id = `${channel.hostId}:dry`;
    const first = await dry(id);
    const again = await dry(id);
    assert.deepEqual([first.status, first.n, first.requestId], ['dry-run', 1, id]);
    assert.deepEqual([again.status, again.n, again.requestId], ['dry-run', 2, id], 'a retry returned the first answer');
    const archived = (await requestWindow('curate', curateParams(false), channel.hostId, home, id)) as any;
    assert.equal(archived.status, 'applied', 'a dry run reserved its ID against the later write');
    await assert.rejects(dry(id), /different request/);
    await assert.rejects(dry(id, 'pin'), /different request/);
    const socket = await connect(entry.address);
    const received = reply(socket);
    socket.write(
      JSON.stringify(request(entry, { id: 'reloaded:dry', method: 'curate', params: curateParams(true) })) + '\n',
    );
    assert.match((await received).error, /another Arc activation and is unknown/);
    assert.equal(calls.length, 3, 'a refused dry run reached the handler');
  },
);

// Catches an exemption that spreads from curation to read acknowledgments, whose dry runs keep their retention.
test('read acknowledgment dry runs still consume the shared write budget', { tags: ['subprocess'] }, async () => {
  const { channel, home } = await fixture();
  (channel as any).writes = new SessionWriteRequests(channel.hostId, 2);
  curationHandler(channel);
  let reads = 0;
  channel.setGuardedReadHandler(async (request) => {
    reads++;
    return {
      version: 1,
      status: 'dry-run',
      requestId: request.id,
      sessionId: 'worker',
      requester: null,
      marked: [],
      reason: '',
    };
  });
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'coordinator');
  vi.stubEnv('CODEX_THREAD_ID', '');
  const read = { sessionId: 'worker', dryRun: true, observation: 'b'.repeat(40) + '.' + 'c'.repeat(43) };
  for (const n of [1, 2, 1]) await requestWindow('read', read, channel.hostId, home, `${channel.hostId}:read-${n}`);
  assert.equal(reads, 2, 'a read dry run retry was evaluated again');
  await assert.rejects(
    requestWindow('curate', curateParams(false), channel.hostId, home, `${channel.hostId}:archive`),
    /limit/,
  );
});

test(
  'session reads and guarded starts carry the requester provider only to a window that lists it',
  { tags: ['subprocess'] },
  async () => {
    const { channel, home } = await fixture();
    const seen: any[] = [];
    channel.setRequestHandler((request) => {
      seen.push(request);
      return request.method === 'start' ? { status: 'accepted' } : { state: 'current', turns: [] };
    });
    const start = {
      setup: { kind: 'custom' as const, agent: 'codex', model: '', effort: '', permissionMode: '' },
      prompt: 'Start.',
      agentRun: false,
      pinned: false,
      labels: [] as string[],
    };
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
    vi.stubEnv('CODEX_THREAD_ID', 'coordinator');
    try {
      await requestWindow('session', { sessionId: 'worker', turns: 5 }, channel.hostId, home);
      await requestWindow('start', start, channel.hostId, home, `${channel.hostId}:plain`);
      await requestWindow('start', start, channel.hostId, home, `${channel.hostId}:guarded`, true);
      assert.deepEqual(
        seen.map((request) => [request.method, request.requester, request.requesterProvider]),
        [
          ['session', 'coordinator', 'codex'],
          ['start', 'coordinator', undefined],
          ['start', 'coordinator', 'codex'],
        ],
      );
      // A window that predates the field refuses it, so the CLI omits it there and refuses send before connecting.
      const registration = path.join(home, 'hosts', `${channel.hostId}.json`);
      const listed = JSON.parse(fs.readFileSync(registration, 'utf8'));
      assert.deepEqual(listed.capabilities, [
        'requesterProvider',
        'requesterThread',
        'sessionQuery',
        'sessionQueryShorthandV1',
        'launchPolicy',
        'sessionRename',
      ]);
      delete listed.capabilities;
      fs.writeFileSync(registration, JSON.stringify(listed));
      for (const extra of [{ readOnly: true }, { cwd: home }, { readOnly: true, readTools: ['mcp__server__read'] }]) {
        const before = seen.length;
        await assert.rejects(
          requestWindow('start', { ...start, ...extra }, channel.hostId, home),
          /does not support read-only starts/,
        );
        assert.equal(seen.length, before, 'unsupported launch permissions reached an older window');
      }
      await requestWindow('start', start, channel.hostId, home, `${channel.hostId}:old`, true);
      assert.equal('requesterProvider' in seen.at(-1), false);
      await assert.rejects(
        requestWindow(
          'send',
          { sessionId: 'worker', prompt: 'Next.', observation: 'b.' + 'c'.repeat(43) },
          channel.hostId,
          home,
          `${channel.hostId}:send`,
        ),
        /must reload/,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test(
  'queue sends negotiate capability before transport and retain the observation-free shape',
  { tags: ['subprocess'] },
  async () => {
    const { channel, home, entry } = await fixture();
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'unrelated');
    vi.stubEnv('CODEX_THREAD_ID', '');
    const params = { sessionId: 'target', prompt: '  exact\nmessage  ' };
    const id = channel.hostId + ':queue';
    await assert.rejects(requestWindow('send', params, channel.hostId, home, id), /reload.*queue messages/);
    await assert.rejects(
      requestWindow('send', { ...params, delivery: 'auto' }, channel.hostId, home, id),
      /reload.*deliver messages/,
    );
    let calls = 0;
    channel.setGuardedSendHandler(async (request) => {
      calls++;
      return {
        version: 1,
        status: 'queued',
        requestId: request.id,
        payloadSha256: 'digest',
        nativeTurnId: null,
        queuedSubmissionId: 'entry',
        reason: '',
      };
    });
    const admitted: any = await requestWindow('send', params, channel.hostId, home, id);
    assert.equal(admitted.status, 'queued');
    assert.deepEqual(await requestWindow('send', params, channel.hostId, home, id), admitted);
    assert.equal(calls, 1);
    const auto: any = await requestWindow(
      'send',
      { ...params, delivery: 'auto' },
      channel.hostId,
      home,
      channel.hostId + ':auto',
    );
    assert.equal(auto.status, 'queued');
    await assert.rejects(
      requestWindow('send', params, channel.hostId, home, channel.hostId + ':auto'),
      /different request/,
    );
    const observation = 'a'.repeat(40) + '.' + 'b'.repeat(43);
    for (const invalid of [
      { ...params, delivery: 'queue' },
      { ...params, delivery: undefined },
      { ...params, delivery: 'auto', observation },
    ])
      assert.equal(
        parseSessionRequest({
          id: channel.hostId + ':bad',
          version: 1,
          token: entry.token,
          method: 'send',
          requester: 'unrelated',
          requesterProvider: 'claude',
          params: invalid,
        }),
        null,
      );
    await assert.rejects(
      requestWindow('send', { ...params, observation }, channel.hostId, home, id),
      /different request/,
    );
    for (const observation of ['', 'malformed', undefined])
      assert.equal(
        parseSessionRequest({
          id: channel.hostId + ':bad',
          version: 1,
          token: entry.token,
          method: 'send',
          requester: 'unrelated',
          requesterProvider: 'claude',
          params: { ...params, observation },
        }),
        null,
      );
  },
);

test('service tier schema and request binding reject changed speed while accepting aliases', () => {
  const params = {
    prompt: 'Work',
    agentRun: false,
    setup: { kind: 'custom' as const, agent: 'codex' as const, model: '', effort: '', permissionMode: '' },
  };
  for (const tier of ['default', 'fast', 'priority', 'ultrafast'])
    assert.equal(validSessionWrite('start', { ...params, serviceTier: tier }), true);
  for (const tier of ['', 'auto', null, 1])
    assert.equal(validSessionWrite('start', { ...params, serviceTier: tier }), false);
  const bind = (serviceTier?: 'fast' | 'priority' | 'default') =>
    sessionWriteBinding('window', 'start', { ...params, ...(serviceTier ? { serviceTier } : {}) }, null, null);
  assert.deepEqual(bind('fast'), bind('priority'));
  assert.notDeepEqual(bind('priority'), bind('default'));
  assert.notDeepEqual(bind('default'), bind());
});

test('curation requires a name only for rename and refuses rename with other write options', () => {
  const base = { sessionId: 'worker', dryRun: false, force: false };
  const rename = { ...base, action: 'rename', name: 'Review' };
  assert.equal(validSessionWrite('curate', rename), true);
  for (const params of [
    { ...base, action: 'rename' },
    { ...rename, name: '' },
    { ...rename, name: 'a'.repeat(201) },
    { ...rename, labels: [] },
    { ...rename, force: true },
    { ...rename, dryRun: true },
    { ...rename, action: 'pin' },
  ])
    assert.equal(validSessionWrite('curate', params), false, JSON.stringify(params));
});

test('named question writes require a sole explicit answer mode and bind retries to the named identity', async () => {
  const params = {
    sessionId: 'worker',
    prompt: 'reader answer',
    answerQuestion: '["request_user_input_async","item",0]',
  };
  assert.equal(validSessionWrite('send', params), true);
  for (const extra of [
    { delivery: 'auto' },
    { observation: 'a.' + 'b'.repeat(43) },
    { answerQuestion: '' },
    { answerQuestion: 'x'.repeat(4097) },
  ])
    assert.equal(validSessionWrite('send', { ...params, ...extra }), false);
  const writes = new SessionWriteRequests('window');
  let sent = 0;
  const apply = () => {
    sent++;
    return guardedRefusal('window:answer', params.prompt, 'declined');
  };
  const first = await writes.runGuarded('window:answer', params, apply);
  assert.deepEqual(await writes.runGuarded('window:answer', params, apply), first);
  assert.equal(sent, 1);
  await assert.rejects(async () =>
    writes.runGuarded('window:answer', { ...params, answerQuestion: 'different' }, apply),
  );
});

// A tick binds the child the way an agent message does, so both settle the receipt through one policy path.
function tickFixture(outcome?: 'accepted' | 'unknown' | 'refused') {
  const fixture = guardFixture();
  const { child, policy } = fixture;
  if (outcome)
    vi.spyOn(child, 'guardedPrompt').mockImplementation((text, uuid) => {
      child.attempts.push(text);
      const attempt = new GuardedAttempt(uuid);
      attempt.markWritten();
      attempt.settle({ outcome, nativeTurnId: outcome === 'accepted' ? 'turn' : null, reason: 'provider reply' });
      return attempt;
    });
  const host = {
    find: () => child,
    withActivity: async <T>(_key: string, work: (live: GuardChild) => Promise<T>) => work(child),
    guardedQuestion: () => null,
    guardedAnswer: (): GuardedAttempt => {
      throw new Error('A tick answers no question.');
    },
  };
  const binding = agentMessageBinding(policy, child, host, activeWriterFailure, () => 'uuid');
  return { ...fixture, binding };
}

test('the shared guarded delivery settles accepted, unknown, and refused receipts alike for a send and a tick', async () => {
  for (const outcome of ['accepted', 'unknown', 'refused'] as const) {
    const settled: unknown[] = [];
    for (const route of ['send', 'tick'] as const) {
      const { binding, policy, child } = tickFixture(outcome);
      const receipt =
        route === 'send'
          ? await binding.deliver('Next.', () => {})
          : await deliverReserved(binding, 'Next.', () => null);
      settled.push([receipt?.outcome, policy.messageRefusal('worker'), child.attempts]);
    }
    assert.deepEqual(settled[0], settled[1], outcome);
  }
  const { binding, policy } = tickFixture('unknown');
  await deliverReserved(binding, 'Next.', () => null);
  assert.equal(policy.messageRefusal('worker'), GUARDED_SEND_REASONS.blocked, 'an unknown tick blocks later sends');
});

test('first input rechecks the child at the native boundary and preserves uncertainty after input', async () => {
  const { binding, child, policy } = tickFixture();
  child.fresh = true;
  let writes = 0;
  vi.spyOn(child, 'guardedPrompt').mockImplementation((_text, uuid, _submitted, beforeWrite?: () => void) => {
    const attempt = new GuardedAttempt(uuid, beforeWrite);
    try {
      attempt.prepareWrite();
      writes++;
      attempt.markWritten();
      attempt.settle({ outcome: 'unknown', nativeTurnId: null, reason: 'Receipt unavailable.' });
    } catch (error) {
      attempt.settle({ outcome: 'refused', nativeTurnId: null, reason: (error as Error).message });
    }
    return attempt;
  });
  const rejected = await binding.deliverFirst('Next.', () => {
    child.fresh = false;
  });
  assert.equal(rejected.outcome, 'refused');
  assert.equal(rejected.unwritten, true);
  assert.equal(writes, 0);
  assert.equal(policy.messageRefusal('worker'), null);
  child.fresh = true;
  assert.equal((await binding.deliverFirst('Next.', () => {})).outcome, 'unknown');
  assert.equal(writes, 1);
  assert.equal(policy.messageRefusal('worker'), GUARDED_SEND_REASONS.blocked);
});

test('a tick waits while another delivery holds the reservation, and the write-time check refuses queued input', async () => {
  const { binding, policy, child } = tickFixture('accepted');
  const release = policy.reserve('worker')!;
  assert.equal(await deliverReserved(binding, 'Next.', () => null), null);
  assert.deepEqual(child.attempts, []);
  release();
  let checks = 0;
  const receipt = await deliverReserved(binding, 'Next.', () =>
    ++checks > 1 ? 'Earlier messages are waiting.' : null,
  );
  assert.equal(receipt?.outcome, 'refused');
  assert.equal(receipt?.unwritten, true);
  assert.match(receipt.reason, /Earlier messages are waiting/);
  assert.deepEqual(child.attempts, []);
  assert.equal(policy.reserved('worker'), false, 'the tick releases the reservation');
});

// Catches stops that fill the shared allowance, so that unrelated starts, sends, and curation refuse.
test('keepalive stops bind their request IDs in their own table and leave an ordinary write slot', async () => {
  const book = new SessionWriteRequests('window', 1, 1, 2);
  let stops = 0;
  const stop = () => ({ status: 'stopped', stop: ++stops });
  for (const n of [1, 2, 3]) await book.runStop(`window:stop-${n}`, { stop: n }, stop);
  assert.deepEqual(
    await book.run('window:start', { start: 1 }, () => ({ status: 'running' })),
    { status: 'running' },
    'stops took the ordinary write slot',
  );
  await assert.rejects(
    book.run('window:start-2', { start: 2 }, () => ({ status: 'running' })),
    /request limit/,
  );
  // A full shared table never prevents a stop, and a retry returns the first receipt.
  assert.deepEqual(await book.runStop('window:stop-4', { stop: 4 }, stop), { status: 'stopped', stop: 4 });
  assert.deepEqual(await book.runStop('window:stop-4', { stop: 4 }, stop), { status: 'stopped', stop: 4 });
  await assert.rejects(book.runStop('window:stop-4', { stop: 5 }, stop), /different request/);
  await assert.rejects(book.runStop('window:start', { stop: 6 }, stop), /different request/);
  // The stop table keeps its size by dropping its oldest binding.
  assert.deepEqual(await book.runStop('window:stop-3', { stop: 3 }, stop), { status: 'stopped', stop: 3 });
  assert.equal(stops, 4);
});

// Catches loop ports that stop a healthy loop while another agent's send waits for its receipt, write past the loop's
// own check, lose the terminal unknown-delivery block, or reach a child that the bare session ID does not name.
test('the window keepalive ports read real admission and reservation state for a child of either provider', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const { binding, policy, child, writes, send } = tickFixture('accepted');
    child.agent = agent;
    let live: 'one' | 'both' = 'one';
    const ports = keepaliveHostPorts(
      {
        child: (session) => {
          const target = soleLiveChild(session, true, (provider, id) =>
            id === 'worker' && (provider === agent || live === 'both') ? child : null,
          );
          return target.live === 'one' ? target.child : null;
        },
        binding: () => binding,
        dispatched: () => false,
        reserved: (session) => policy.reserved(session),
        panel: {
          keepaliveEligibility: (_session, bound) => bound.refusal(),
          agentMessageWaiting: () => null,
          keepaliveFacts: () => null,
          flushAgentQueue: () => {},
        },
        idleLimitMs: () => 60 * 60_000,
      },
      { now: () => 0, schedule: () => () => {} },
    );
    assert.equal(ports.admit('worker'), null, agent);
    assert.equal(ports.busy('worker'), false, agent);
    assert.match(ports.admit('other') ?? '', /no single live agent/, agent);
    // Another agent's send that waits for its receipt makes the session busy, not ineligible.
    const pending = send();
    await vi.waitFor(() => assert.equal(writes.length, 1));
    assert.equal(policy.messageRefusal('worker'), GUARDED_SEND_REASONS.unsettled);
    assert.equal(ports.admit('worker'), null, `${agent}: an unsettled send stopped the loop`);
    assert.equal(ports.busy('worker'), true, agent);
    assert.equal(await ports.deliver('worker', 'Tick.', () => null), 'busy', agent);
    writes[0].settle({ outcome: 'accepted', nativeTurnId: 'turn-2', reason: '' });
    await pending;
    assert.equal(ports.busy('worker'), false, agent);
    // The loop's own check refuses at the input write.
    assert.equal(await ports.deliver('worker', 'Tick.', () => 'The keepalive loop ended.'), 'busy', agent);
    assert.deepEqual(child.attempts, [], agent);
    assert.equal(await ports.deliver('worker', 'Tick.', () => null), 'accepted', agent);
    assert.deepEqual(child.attempts, ['Tick.'], agent);
    // An unknown delivery blocks the session, and the block ends a loop.
    policy.settle('worker', { outcome: 'unknown', nativeTurnId: null, reason: 'no answer' });
    assert.equal(ports.admit('worker'), GUARDED_SEND_REASONS.blocked, agent);
    live = 'both';
    assert.match(ports.admit('worker') ?? '', /no single live agent/, `${agent}: an ambiguous session resolved`);
  }
  assert.equal(
    soleLiveChild('worker', false, () => ({})).live,
    'none',
    'a session without current source facts resolved',
  );
});

// Plain ports for one closed session whose opening starts a process. `during` runs while the opening waits.
function remoteControlFixture(during: () => void = () => {}) {
  const calls: string[] = [];
  const facts = {
    live: 'none' as 'none' | 'one' | 'both',
    ready: false,
    blocked: null as string | null,
    inFolder: true,
    source: { cwd: '/work', identity: 'file-1' } as { cwd: string | null; identity: string } | null,
    connected: false,
    policy: null as string | null,
    pending: false,
    reserved: false,
    bound: true,
    opened: true,
    closes: true,
    refused: null as string | null,
    asked: true,
    state: 'on' as RemoteControlReply['state'],
  };
  const ports: RemoteControlTogglePorts = {
    live: () => facts.live,
    refusal: (live) => facts.blocked ?? (live === 'none' && !facts.inFolder ? 'Out of scope.' : null),
    source: () => facts.source,
    needsOpening: () => !facts.ready,
    connected: () => facts.connected,
    policyRefusal: () => facts.policy,
    opening: {
      refusal: () => null,
      pending: () => facts.pending,
      reserve: () => {
        if (facts.reserved) return null;
        calls.push('reserve');
        return () => calls.push('release');
      },
      open: async (target) => {
        calls.push(`open ${target.cwd}`);
        facts.live = 'one';
        during();
        if (target.current?.() === false) return { refused: 'The folder left.' };
        if (facts.refused) return { refused: facts.refused };
        return {
          binding: { current: () => facts.bound } as never,
          opened: facts.opened,
          abandon: () => {
            calls.push('abandon');
            return facts.closes;
          },
        };
      },
    },
    run: async (current) => {
      if (!current()) facts.asked = false;
      calls.push('run');
      return {
        asked: facts.asked,
        reply: {
          version: 1,
          session: 'worker',
          status: facts.state === 'on' ? 'connected' : 'disconnected',
          state: facts.state,
          reason: 'Settled.',
        },
      };
    },
    flush: () => calls.push('flush'),
  };
  return { calls, facts, ports, toggle: () => runRemoteControlToggle('worker', ports) };
}

const OPENED = ['reserve', 'open /work'];
const CLOSED = ['release', 'flush'];

test('a Remote Control toggle opens a closed session once and runs a ready one without a reservation', async () => {
  const closed = remoteControlFixture();
  const reply = await closed.toggle();
  assert.deepEqual(reply, {
    version: 1,
    session: 'worker',
    status: 'connected',
    state: 'on',
    reason: 'Settled.',
    opened: true,
  });
  assert.deepEqual(closed.calls, [...OPENED, 'run', ...CLOSED]);

  const ready = remoteControlFixture();
  Object.assign(ready.facts, { live: 'one', ready: true, reserved: true });
  assert.equal((await ready.toggle()).opened, undefined);
  assert.deepEqual(ready.calls, ['run']);
});

test('a Remote Control toggle refuses before it opens or asks anything', async () => {
  for (const [change, reason, state] of [
    [{ blocked: 'The session is archived.' }, /archived/, 'unknown'],
    [{ blocked: 'The session is archived.', connected: true }, /archived/, 'on'],
    [{ source: null }, /cannot confirm the session's file/, 'unknown'],
    [{ policy: 'Fixed permissions.' }, /Fixed permissions/, 'unknown'],
    [{ reserved: true }, /Another request is opening this session/, 'unknown'],
    // The child of a pending opening is live and ready, also when the reader gave it input.
    [{ pending: true, live: 'one', ready: true }, /Another request is opening this session/, 'unknown'],
  ] as const) {
    const f = remoteControlFixture();
    Object.assign(f.facts, change);
    const reply = await f.toggle();
    assert.equal(reply.status, 'refused');
    assert.equal(reply.state, state);
    assert.match(reply.reason, reason);
    assert.deepEqual(f.calls, []);
  }
  const unreadable = remoteControlFixture();
  unreadable.ports.policyRefusal = () => {
    throw new Error('The launch policy is unreadable');
  };
  const reply = await unreadable.toggle();
  assert.deepEqual([reply.status, reply.reason], ['refused', 'The launch policy is unreadable.']);
  assert.deepEqual(unreadable.calls, []);
});

test('a Remote Control toggle asks nothing when the session changes while it opens', async () => {
  const refusal = remoteControlFixture(() => {
    refusal.facts.refused = 'Another terminal runs it';
    refusal.facts.connected = true;
  });
  const refused = await refusal.toggle();
  assert.deepEqual([refused.state, refused.reason], ['on', 'Another terminal runs it.']);
  assert.deepEqual(refusal.calls, [...OPENED, ...CLOSED]);

  const departed = remoteControlFixture(() => {
    departed.facts.inFolder = false;
  });
  assert.match((await departed.toggle()).reason, /The folder left/);
  assert.deepEqual(departed.calls, [...OPENED, ...CLOSED]);

  const connected = remoteControlFixture(() => {
    connected.facts.connected = true;
  });
  const kept = await connected.toggle();
  assert.deepEqual([kept.status, kept.state, kept.opened], ['refused', 'on', true]);
  assert.match(kept.reason, /turned on while Arc opened the session/);
  assert.deepEqual(connected.calls, [...OPENED, ...CLOSED]);

  // These changes land after the opening made its own checks. A process that something else uses stays open.
  for (const closes of [true, false])
    for (const change of [
      (f: ReturnType<typeof remoteControlFixture>) => (f.facts.bound = false),
      (f: ReturnType<typeof remoteControlFixture>) => (f.facts.inFolder = false),
      (f: ReturnType<typeof remoteControlFixture>) => (f.facts.source = { cwd: '/moved', identity: 'file-1' }),
      (f: ReturnType<typeof remoteControlFixture>) => (f.facts.source = { cwd: '/work', identity: 'file-2' }),
      (f: ReturnType<typeof remoteControlFixture>) => {
        f.ports.source = () => {
          throw new Error('The session file is unreadable.');
        };
      },
    ]) {
      const f = remoteControlFixture();
      f.facts.closes = closes;
      const { open } = f.ports.opening;
      f.ports.opening.open = async (target) => {
        const result = await open(target);
        change(f);
        return result;
      };
      const reply = await f.toggle();
      assert.deepEqual([reply.status, reply.state, reply.opened], ['refused', 'unknown', closes ? undefined : true]);
      assert.deepEqual(f.calls, [...OPENED, 'abandon', ...CLOSED]);
    }
});

test('a Remote Control toggle closes only the process it opened, and reports no state for a request never sent', async () => {
  for (const [change, state, abandoned] of [
    [{ state: 'off' }, 'off', true],
    [{ state: 'off', opened: false }, 'off', false],
    [{ state: 'unknown' }, 'unknown', false],
    [{ state: 'off', asked: false }, 'unknown', true],
    [{ state: 'on', asked: false }, 'unknown', true],
  ] as const) {
    const f = remoteControlFixture();
    Object.assign(f.facts, change);
    const reply = await f.toggle();
    assert.equal(reply.state, state);
    assert.equal(reply.opened, f.facts.opened && !abandoned ? true : undefined);
    assert.deepEqual(f.calls, [...OPENED, 'run', ...(abandoned ? ['abandon'] : []), ...CLOSED]);
  }
  // The write itself reads the target again on both paths.
  for (const ready of [true, false]) {
    const f = remoteControlFixture();
    Object.assign(f.facts, { live: ready ? 'one' : 'none', ready });
    const { run } = f.ports;
    f.ports.run = (current) => {
      f.facts.blocked = 'The session is archived.';
      return run(current);
    };
    assert.equal((await f.toggle()).state, 'unknown');
    assert.deepEqual(f.calls, ready ? ['run'] : [...OPENED, 'run', 'abandon', ...CLOSED]);
  }
});
