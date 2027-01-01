import assert from 'node:assert/strict';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FakeCodexService, serverFrame } from '../test/codexservice';
import { CodexService, type CodexServiceLaunch } from './codexservice';

const LAUNCH: CodexServiceLaunch = {
  command: '/bin/codex',
  leadingArgs: ['--lead'],
  cwd: '/work',
  env: { CODEX_HOME: '.codex' },
  inheritedEnvironment: { PATH: '/bin' },
  clientInfo: { name: 'arc', title: 'Arc ünï', version: '1' },
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(platform: NodeJS.Platform = 'darwin') {
  const fake = new FakeCodexService();
  const service = new CodexService(
    (command, args, cwd, env, _agent, _cli, inherited) => fake.spawn(command, args, cwd, env, inherited)!,
    { platform, files: fake.files },
  );
  return { fake, service };
}

const requests = (fake: FakeCodexService) => fake.messages.map(({ method }) => method);
const TAKE = ['initialize', 'initialized', 'remoteControl/status/read', 'remoteControl/disable'];

test('a take turns the service off and a give-back turns it on, each started like the Codex child', async () => {
  const { fake, service } = setup();
  await service.take(LAUNCH);
  assert.equal(service.holds(), true);
  assert.deepEqual(requests(fake), TAKE);
  assert.deepEqual(fake.messages[0].params, {
    clientInfo: LAUNCH.clientInfo,
    capabilities: { experimentalApi: true },
  });
  await service.giveBack();
  await service.giveBack();
  assert.equal(service.holds(), false);
  assert.deepEqual(fake.changes(), ['disable', 'enable']);
  const socket = '/home/.codex/app-server-control/app-server-control.sock';
  const version = ['--lead', 'app-server', 'daemon', 'version'];
  const proxy = ['--lead', 'app-server', 'proxy', '--sock', socket];
  assert.deepEqual(
    fake.launches,
    [version, proxy, version, proxy].map((args) => ({
      command: '/bin/codex',
      args,
      cwd: '/work',
      env: LAUNCH.env,
      inherited: LAUNCH.inheritedEnvironment,
    })),
  );
  assert.equal(fake.running.size, 0, 'a proxy outlived its exchange');
});

const socketPath = '/home/.codex/app-server-control/app-server-control.sock';
const refusals: [string, NodeJS.Platform, Partial<FakeCodexService>][] = [
  ['no service', 'darwin', { version: null }],
  ['no backend', 'darwin', { version: JSON.stringify({ socketPath }) }],
  ['no socket path', 'darwin', { version: JSON.stringify({ backend: 'pid' }) }],
  ['output that is not JSON', 'darwin', { version: 'codex 1' }],
  ['no link on macOS', 'darwin', { link: null }],
  ['no link on Linux', 'linux', { link: null }],
  ['a wrong target on macOS', 'darwin', { link: '/tmp/ssh.sock' }],
  ['a wrong target on Linux', 'linux', { link: '/tmp/ssh.sock' }],
];
test.each(refusals)('%s starts no proxy (%s)', async (_name, platform, change) => {
  const { fake, service } = setup(platform);
  Object.assign(fake, change);
  await service.take(LAUNCH);
  assert.equal(service.holds(), false);
  assert.equal(fake.launches.length, 1);
});

test('Windows reads no link', async () => {
  const { fake, service } = setup('win32');
  fake.link = null;
  await service.take(LAUNCH);
  assert.deepEqual(fake.changes(), ['disable']);
});

test.each(['arc/0.178.9 (test)', 'arc/next'])('a service with the version %s gets no change', async (userAgent) => {
  const { fake, service } = setup();
  fake.userAgent = userAgent;
  await service.take(LAUNCH);
  assert.equal(service.holds(), false);
  fake.userAgent = 'arc/0.180.0';
  await service.take(LAUNCH);
  fake.userAgent = userAgent;
  await service.giveBack();
  assert.deepEqual(fake.changes(), ['disable']);
  assert.equal(service.holds(), false, 'a failed give-back stayed pending');
});

test('the client joins split and fragmented output, reads long frames and answers a ping', async () => {
  const { fake, service } = setup();
  fake.chunk = 1;
  fake.userAgent = `arc/0.180.0 (${'ü'.repeat(100)})`;
  fake.frames = (text) => {
    const data = Buffer.from(text);
    return [
      serverFrame(1, data.subarray(0, 5), false),
      serverFrame(9, Buffer.from('beat')),
      serverFrame(0, data.subarray(5)),
    ];
  };
  await service.take(LAUNCH);
  assert.deepEqual(fake.changes(), ['disable']);
  assert.deepEqual(fake.pongs.slice(0, 2), ['beat', 'beat']);
});

test('a refused upgrade, an early end and an unanswered check each end the exchange', async () => {
  const { fake, service } = setup();
  fake.upgrade = 'HTTP/1.1 403 Forbidden\r\n\r\n';
  await service.take(LAUNCH);
  fake.upgrade = 'HTTP/1.1 101 Switching Protocols\r\n\r\n';
  fake.onRequest = () => [...fake.running].forEach((child) => child.kill());
  await service.take(LAUNCH);
  fake.onRequest = () => undefined;
  fake.silent.add('remoteControl/status/read');
  const unanswered = service.take(LAUNCH);
  await vi.advanceTimersByTimeAsync(4_999);
  assert.equal(fake.running.size, 1);
  await vi.advanceTimersByTimeAsync(1);
  await unanswered;
  assert.equal(service.holds(), false);
  assert.deepEqual(fake.changes(), []);
  assert.equal(fake.running.size, 0, 'a proxy outlived its exchange');
  expect(vi.getTimerCount()).toBe(0);
});

test('a take changes nothing when the service is off, and turns off one that only tries to connect', async () => {
  const { fake, service } = setup();
  fake.status = 'disabled';
  await service.take(LAUNCH);
  assert.equal(service.holds(), false);
  fake.status = 'errored';
  await service.take(LAUNCH);
  assert.deepEqual(fake.changes(), ['disable']);
});

test('a refused disable forgets the service, and an unanswered one keeps it for a give-back', async () => {
  const { fake, service } = setup();
  fake.refused.add('remoteControl/disable');
  await service.take(LAUNCH);
  assert.equal(service.holds(), false);
  fake.refused.clear();
  fake.silent.add('remoteControl/disable');
  const unanswered = service.take(LAUNCH);
  await vi.advanceTimersByTimeAsync(5_000);
  await unanswered;
  assert.equal(service.holds(), true);
  await service.giveBack();
  assert.deepEqual(fake.changes(), ['disable', 'disable', 'enable']);
});

const on = '{"remoteControlEnabled":true}';
const off = '{"remoteControlEnabled":false}';
test.each([
  ['the reader turned it off', on, off, false],
  ['it stayed on', on, on, true],
  ['it was never on', off, off, true],
  ['it cannot be read', null, null, true],
])('a give-back after a move reads the saved setting: %s', async (_name, before, after, enables) => {
  const { fake, service } = setup();
  fake.settings = before;
  await service.take(LAUNCH);
  fake.settings = after;
  // The second session of a move takes the service again. The first value counts.
  fake.status = 'connected';
  await service.take(LAUNCH);
  await service.giveBack();
  assert.deepEqual(fake.changes(), ['disable', 'disable', ...(enables ? ['enable'] : [])]);
  assert.equal(service.holds(), false);
});

test('a give-back sees a setting that changes while it opens the connection', async () => {
  const { fake, service } = setup();
  await service.take(LAUNCH);
  fake.onRequest = (method) => {
    if (method === 'initialize') fake.settings = off;
  };
  await service.giveBack();
  assert.deepEqual(fake.changes(), ['disable']);
  assert.equal(service.holds(), false);
});

test('a give-back whose setting read never ends stops at the deadline, and a later take runs', async () => {
  const { fake, service } = setup();
  await service.take(LAUNCH);
  const { readText } = fake.files;
  fake.files.readText = () => new Promise(() => {});
  let done = false;
  const back = service.giveBack().then(() => (done = true));
  await vi.advanceTimersByTimeAsync(4_999);
  assert.equal(done, false);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(done, true, 'the give-back outlived its deadline');
  await back;
  assert.equal(fake.running.size, 0, 'a proxy outlived its exchange');
  fake.files.readText = readText;
  fake.status = 'connected';
  await service.take(LAUNCH);
  assert.deepEqual(fake.changes(), ['disable', 'disable']);
});

test('a give-back sends nothing to another service than the one that Arc turned off', async () => {
  const { fake, service } = setup('win32');
  await service.take(LAUNCH);
  fake.version = JSON.stringify({ backend: 'pid', socketPath: '/other/app-server-control/app-server-control.sock' });
  await service.giveBack();
  assert.equal(fake.launches.at(-1)!.args.at(-1), '/other/app-server-control/app-server-control.sock');
  assert.deepEqual(fake.changes(), ['disable']);
  assert.equal(service.holds(), false);
});

test('a give-back during a running take waits for it', async () => {
  const { fake, service } = setup();
  let back: Promise<void> | undefined;
  fake.onRequest = (method) => {
    if (method === 'remoteControl/status/read') back = service.giveBack();
  };
  await service.take(LAUNCH);
  await back;
  assert.deepEqual(fake.changes(), ['disable', 'enable']);
});
