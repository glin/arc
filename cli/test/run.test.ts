import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { ChildProcess, spawn } from 'node:child_process';
import * as childProcess from 'node:child_process';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeEach, test, vi } from 'vitest';
import { parseRun, runStandalone, runSupervisor } from '../src/run.ts';
import { claudeInstructions } from '../src/instructions.ts';
import {
  backgroundIdentity,
  bindBackgroundLaunch,
  backgroundCommand,
  runBackgroundManagement,
  terminalInput,
  StandaloneFrames,
  registryStep,
  observeProcess,
  terminalPlan,
  waitStandalone,
  waitStandaloneIdentity,
  readNativeReport,
  superviseStandalone,
  standaloneProcessIdentity,
  produceStandaloneOutput,
  standaloneEnvironment,
  nativeSourceWitness,
  ObservationWork,
  sourceDigest,
} from '../src/standalone.ts';
import {
  CapturePublicationPending,
  DispatchLaunchClosed,
  DispatchReceipts,
  type DispatchLaunch,
  type DispatchOutcome,
  type StandaloneObservation,
  type StandaloneOptions,
} from '../../extension/src/dispatchreceipts.ts';
import { findCommand } from '../src/commands.ts';
import { readPromptFile } from '../src/manage.ts';
import { payloadSha256 } from '../../extension/src/sessionwrites.ts';
import { revisionOf } from '../../extension/src/filerevision.ts';
import { projectSlug, type SessionFile } from '../../extension/src/transcript.ts';
import { claudeDenialRecord } from '../../extension/src/turnfixtures.ts';
import { build } from 'esbuild';

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>();
  return { ...original, statSync: vi.fn<typeof original.statSync>(original.statSync) };
});
vi.mock('node:os', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:os')>();
  return { ...original, homedir: vi.fn<typeof original.homedir>(original.homedir) };
});
vi.mock('node:path', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:path')>();
  return { ...original, isAbsolute: vi.fn<typeof original.isAbsolute>(original.isAbsolute) };
});
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const execute = promisify(original.execFile);
  return {
    ...original,
    spawn: vi.fn<typeof original.spawn>(original.spawn),
    execFile: Object.assign(vi.fn<typeof original.execFile>(original.execFile), {
      [promisify.custom]: vi.fn<typeof execute>(execute),
    }),
  };
});

const session = 'aaaaaaaa-1111-2222-3333-444444444444';
const homes: string[] = [];
function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-standalone-'));
  homes.push(home);
  const prompt = path.join(home, 'prompt.txt');
  fs.writeFileSync(prompt, 'Review this folder.');
  const args = ['codex', '--cwd', home, '--model', 'gpt-6.1-sol', '--effort', 'high', '--prompt-file', prompt];
  return { home, prompt, args };
}
// A Codex launch reads the configuration and saved model list of its Codex home. Every case starts with an
// owned, empty one, so a launch that names no CODEX_HOME never reads the machine's own.
beforeEach(() => {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-codex-home-'));
  homes.push(codexHome);
  vi.stubEnv('CODEX_HOME', codexHome);
  vi.mocked(os.homedir).mockReturnValue(codexHome);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});
// Cases that start real child processes wait for the state they read and fail on this deadline.
// One process start costs seconds on a machine that runs several test suites, so a shorter guess fails under load.
const PROCESS_WAIT = { timeout: 60_000 };
const PROCESS_CASE = 120_000;
const bundleDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-run-bundles-'));
const bundles = new Map<string, Promise<string>>();
afterAll(() => fs.rmSync(bundleDirectory, { recursive: true, force: true }));
// Each entry is bundled once per file, so a case starts neither a bundler nor a TypeScript loader.
function bundled(name: string, contents: string): Promise<string> {
  let outfile = bundles.get(name);
  if (!outfile) {
    const file = path.join(bundleDirectory, name);
    outfile = build({
      stdin: { contents, resolveDir: path.resolve('..') },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: file,
      logLevel: 'silent',
    }).then(() => file);
    bundles.set(name, outfile);
  }
  return outfile;
}
const outputEntry = () =>
  bundled(
    'output-entry.cjs',
    `import {produceStandaloneOutput} from './cli/src/standalone.ts';import {DispatchReceipts} from './extension/src/dispatchreceipts.ts';produceStandaloneOutput(new DispatchReceipts(),process.argv[3]).catch(e=>{console.error(e);process.exitCode=1});`,
  );
const supervisorEntry = () =>
  bundled(
    'supervisor-entry.cjs',
    `import {DispatchReceipts} from './extension/src/dispatchreceipts.ts';import {superviseStandalone} from './cli/src/standalone.ts';superviseStandalone(new DispatchReceipts(process.argv[2]),process.argv[3],false).catch(e=>{console.error(e);process.exitCode=1});`,
  );
const processAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
};
function frames() {
  const frame = new StandaloneFrames('codex', null);
  frame.line(JSON.stringify({ type: 'thread.started', thread_id: session }));
  frame.line('{"type":"turn.started"}');
  frame.line('{"type":"item.completed","item":{"type":"agent_message","id":"item_1","text":"Report"}}');
  return frame;
}
const transcriptTime = '2026-01-01T00:00:00Z';
function withProvider(args: string[], provider: string) {
  return args.map((value, index) => (index === 0 ? provider : value));
}

test.each(['darwin', 'linux', 'win32'] as const)(
  'agent executable discovery uses regular files and platform permissions on %s',
  async (platform) => {
    const original = await vi.importActual<typeof import('node:fs')>('node:fs');
    const { home, args } = fixture();
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const root = platform === 'win32' ? 'Z:\\MiXeD' : '/MiXeD';
    const virtualHome = paths.join(root, 'Home');
    const first = paths.join(root, 'First');
    const second = paths.join(root, 'Second');
    const namespace = path.join(home, 'filesystem');
    const unmapped: string[] = [];
    const denied = new Set<string>();
    const links = new Map<string, string>();
    const key = (value: string) =>
      platform === 'win32' ? paths.normalize(value).toLowerCase() : paths.normalize(value);
    const mapped = (value: fs.PathLike) => {
      const text = String(value);
      const target = links.get(key(text));
      if (target) return target;
      const relative = paths.relative(paths.parse(root).root, text);
      if (
        key(text) === key(paths.parse(root).root) ||
        key(text)
          .toLowerCase()
          .startsWith(key(root).toLowerCase() + paths.sep) ||
        key(text) === key(root) ||
        (platform !== 'win32' && (text.startsWith('/usr/') || text.startsWith('/bin/')))
      ) {
        return path.join(
          namespace,
          ...key(relative)
            .split(paths.sep)
            .filter(Boolean)
            .map((part) => Buffer.from(part).toString('hex')),
        );
      }
      const owned = path.relative(home, text);
      if (owned === '' || (!path.isAbsolute(owned) && owned !== '..' && !owned.startsWith('..' + path.sep)))
        return text;
      unmapped.push(text);
      throw new Error(`Unmapped fixture path: ${text}`);
    };
    const command = (directory: string, agent: string) =>
      paths.join(directory, agent + (platform === 'win32' ? '.exe' : ''));
    const file = (candidate: string) => {
      const physical = mapped(candidate);
      original.mkdirSync(path.dirname(physical), { recursive: true });
      original.writeFileSync(physical, 'agent command');
      original.chmodSync(physical, 0o755);
      return physical;
    };
    for (const agent of ['claude', 'codex']) {
      file(command(first, agent));
      file(command(second, agent));
      file(command(paths.join(virtualHome, '.local', 'bin'), agent));
    }
    vi.mocked(os.homedir).mockReturnValue(virtualHome);
    vi.spyOn(fs, 'existsSync').mockImplementation((target) => original.existsSync(mapped(target)));
    vi.mocked(fs.statSync).mockImplementation((target, ...rest) =>
      Reflect.apply(original.statSync, original, [mapped(target), ...rest]),
    );
    vi.spyOn(fs, 'accessSync').mockImplementation((target, mode) => {
      if (denied.has(key(String(target))) && mode === fs.constants.X_OK)
        throw Object.assign(new Error('Not executable'), { code: 'EACCES' });
      original.accessSync(mapped(target), mode);
    });
    vi.spyOn(fs, 'readFileSync').mockImplementation((target, ...rest) =>
      Reflect.apply(original.readFileSync, original, [typeof target === 'number' ? target : mapped(target), ...rest]),
    );
    const env = {
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: home,
      CLAUDE_CONFIG_DIR: home,
      ARC_PROJECTS_ROOT: home,
      ARC_CODEX_ROOT: home,
      ARC_CLAUDE_BILLING_LABEL: 'omit',
      APPDATA: paths.join(virtualHome, 'Roaming'),
      PATH: [first, second].join(platform === 'win32' ? ';' : ':'),
    };
    try {
      for (const agent of ['claude', 'codex']) {
        const parse = (extra: NodeJS.ProcessEnv = {}) =>
          parseRun(withProvider(args, agent), { ...env, ...extra }, platform).options.command;
        const firstCommand = command(first, agent);
        const secondCommand = command(second, agent);
        assert.equal(parse(), firstCommand);
        const local = command(paths.join(virtualHome, '.local', 'bin'), agent);
        const lowerFirst = first.toLowerCase();
        assert.equal(parse({ PATH: lowerFirst }), platform === 'win32' ? command(lowerFirst, agent) : local);
        assert.equal(
          parse({ [agent === 'claude' ? 'CLAUDE_BIN' : 'CODEX_BIN']: '/explicit/agent' }),
          '/explicit/agent',
        );
        denied.add(key(firstCommand));
        assert.equal(parse(), platform === 'win32' ? firstCommand : secondCommand);
        denied.clear();
        original.unlinkSync(mapped(firstCommand));
        original.mkdirSync(mapped(firstCommand));
        assert.equal(parse(), secondCommand, 'An executable directory must not hide the next command.');
        assert.equal(parse({ PATH: '' }), agent === 'codex' && platform === 'win32' ? agent : local);
        denied.add(key(local));
        assert.equal(parse({ PATH: '' }), platform === 'win32' && agent === 'claude' ? local : agent);
        denied.clear();
        original.unlinkSync(mapped(local));
        assert.equal(parse({ PATH: '' }), agent);
        original.mkdirSync(mapped(local));
        assert.equal(parse({ PATH: '' }), agent);
      }
      if (platform !== 'win32') {
        const local = command(paths.join(virtualHome, '.local', 'bin'), 'codex');
        original.rmdirSync(mapped(local));
        const target = file(paths.join(virtualHome, 'packages', 'current', 'bin', 'codex'));
        if (process.platform === 'win32') {
          // Windows file symlinks require extra privileges. Resolve the fixture's POSIX link before the real filesystem read.
          links.set(key(local), target);
        } else {
          original.symlinkSync(target, mapped(local), 'file');
        }
        assert.equal(parseRun(args, { ...env, PATH: '/usr/bin:/bin' }, platform).options.command, local);
        original.unlinkSync(target);
        assert.equal(parseRun(args, { ...env, PATH: '/usr/bin:/bin' }, platform).options.command, 'codex');
      }
    } finally {
      assert.deepEqual(unmapped, [], 'Every filesystem read must stay in the owned fixture.');
    }
  },
);

function admit(
  receipts: DispatchReceipts,
  standalone: StandaloneOptions,
  {
    prompt = 'Review this folder.',
    policy = null,
    completion = 'wait',
    alias = null,
    input = true,
    requester = null,
  }: {
    prompt?: string;
    policy?: DispatchLaunch['policy'];
    completion?: DispatchLaunch['completion'];
    alias?: string | null;
    input?: boolean;
    requester?: DispatchLaunch['requester'];
  } = {},
) {
  const launch = receipts.reserve({
    origin: 'a'.repeat(24),
    requester,
    policy,
    completion,
    promptSha256: payloadSha256(prompt),
    alias,
    transport: 'standalone',
    standalone,
  });
  if (input) receipts.input(launch.launchId, prompt);
  return launch;
}
function admitParsed(receipts: DispatchReceipts, parsed: ReturnType<typeof parseRun>, alias: string | null = null) {
  return admit(receipts, parsed.options, { prompt: parsed.prompt, policy: parsed.policy, completion: 'manual', alias });
}
function observe(receipts: DispatchReceipts, id: string, fields: Partial<StandaloneObservation> = {}) {
  receipts.observation(id, {
    supervisor: { pid: process.pid, token: id },
    worker: null,
    sessionId: null,
    exitCode: null,
    signal: null,
    monitor: 'observing',
    ...fields,
  });
}
function stoppedOutput(
  receipts: DispatchReceipts,
  id: string,
  stdout: string | Buffer,
  stderr: string | Buffer,
  owner: object | null = { pid: 2147483647, state: 'unavailable' },
) {
  fs.writeFileSync(receipts.artifact(id, 'stdout.log'), stdout);
  fs.writeFileSync(receipts.artifact(id, 'stderr.log'), stderr);
  fs.writeFileSync(receipts.artifact(id, 'native.md'), 'Report');
  observe(receipts, id, { exitCode: 0, monitor: 'timed-out' });
  if (owner) fs.writeFileSync(receipts.artifact(id, 'output-owner.json'), JSON.stringify(owner));
}
function artifactJson(receipts: DispatchReceipts, id: string, name: 'capture.json' | 'output-owner.json') {
  return JSON.parse(fs.readFileSync(receipts.artifact(id, name), 'utf8'));
}
function publishAvailable(receipts: DispatchReceipts, id: string, outcome: DispatchOutcome, text: string) {
  return receipts.publish(id, { outcome, availability: 'available', nativeEnding: null, askId: null }, text);
}
function denyOpen(target: string, when: () => boolean = () => true, code = 'EPERM', message = 'Alias unavailable') {
  const open = fs.openSync;
  return vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
    if (String(file) === target && when()) throw Object.assign(new Error(message), { code });
    return Reflect.apply(open, fs, [file, ...args]);
  });
}
// Refuses the handle that empties `stdout.log`, so a successful run keeps its raw output.
function keepRawOutput() {
  const open = fs.openSync;
  return vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
    if (path.basename(String(file)) === 'stdout.log' && args[0] === 'r+')
      throw Object.assign(new Error('Handle refused'), { code: 'EACCES' });
    return Reflect.apply(open, fs, [file, ...args]);
  });
}
// Fails a metadata lookup of `target` with `code` when `when()` is true.
function failLookup(target: string, when: () => boolean, code = 'EBUSY') {
  const lstat = fs.lstatSync;
  return vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) => {
    if (String(file) === target && when()) throw Object.assign(new Error('Marker unreadable'), { code });
    return lstat(file, options);
  }) as typeof fs.lstatSync);
}
function interceptCaptures(
  receipts: DispatchReceipts,
  edit: (capture: ReturnType<DispatchReceipts['capture']>) => void,
) {
  const construct = receipts.capture.bind(receipts);
  return vi.spyOn(receipts, 'capture').mockImplementation((...args) => {
    const capture = construct(...args);
    edit(capture);
    return capture;
  });
}
function providerChild(fields: { pid?: number } = {}) {
  return Object.assign(new ChildProcess(), { stdin: new PassThrough(), ...fields });
}
function nativeRegistry() {
  return vi.mocked(promisify(childProcess.execFile));
}
function registryReply(reply: string | Promise<{ stdout: string; stderr: string }>) {
  return Object.assign(typeof reply === 'string' ? Promise.resolve({ stdout: reply, stderr: '' }) : reply, {
    child: new ChildProcess(),
  });
}
function jsonLines(rows: object[]) {
  return rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
}
function readJsonLines(file: string) {
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}
function claudeUser(content: string) {
  return { type: 'user', uuid: 'prompt', timestamp: transcriptTime, message: { role: 'user', content } };
}
function claudeAnswer(text: string) {
  return {
    type: 'assistant',
    timestamp: transcriptTime,
    message: {
      id: 'response',
      role: 'assistant',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text }],
      usage: { input_tokens: 1, output_tokens: 2 },
    },
  };
}
function claudeResult(sessionId: string | null, result = 'Report') {
  return JSON.stringify({ type: 'result', subtype: 'success', session_id: sessionId, result, is_error: false }) + '\n';
}
function transcript(options: StandaloneOptions, rows: object[], root = options.env!.ARC_PROJECTS_ROOT!) {
  const file = path.join(root, projectSlug(options.cwd), `${session}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, jsonLines(rows));
  return file;
}
function smallBounds() {
  return { frameBytes: 256, readBytes: 17, workBytes: 512 };
}
function frozenRuntime() {
  return { now: () => 0, identity: async () => null, yield: () => Promise.resolve() };
}
function withoutSourceWitness(receipts: DispatchReceipts, id: string, home: string) {
  const stat = fs.statSync(home, { bigint: true });
  receipts.sourceBaseline(id, {
    root: path.join(home, 'sessions'),
    ancestor: home,
    directory: `${stat.dev}:${stat.ino}`,
    cwd: fs.realpathSync.native(home),
    state: 'unavailable',
  });
}
function claudePrintFixture(ownedConfig = false, prompt?: string) {
  const { home, args } = fixture();
  if (prompt) fs.writeFileSync(path.join(home, 'prompt.txt'), prompt);
  if (ownedConfig) fs.mkdirSync(path.join(home, '.git'));
  const parsed = parseRun([...withProvider(args, 'claude'), '--read-only'], {
    CLAUDE_BIN: process.execPath,
    ARC_PROJECTS_ROOT: path.join(home, 'projects'),
    ...(ownedConfig ? { CLAUDE_CONFIG_DIR: path.join(home, 'claude') } : {}),
  });
  const options = parsed.options;
  const file = path.join(options.env!.ARC_PROJECTS_ROOT!, projectSlug(home), `${options.sessionHint}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const receipts = new DispatchReceipts(home);
  const launch = admitParsed(receipts, parsed);
  return { home, parsed, options, file, receipts, launch, child: providerChild() };
}
test.each(['missing', 'different', 'oversized'] as const)(
  'qualified Codex disagreement retains failure for %s reports',
  (kind) => {
    for (const [type, code, signal, expected] of [
      ['turn.failed', 1, null, 'failed'],
      ['turn.completed', null, 'SIGTERM', 'interrupted'],
      ['turn.completed', 0, null, 'unknown'],
    ] as const) {
      const frame = frames();
      if (kind === 'oversized')
        frame.line(
          JSON.stringify({
            type: 'item.completed',
            item: { type: 'agent_message', id: 'large', text: 'x'.repeat(8 * 1024 * 1024 + 1) },
          }),
        );
      frame.line(JSON.stringify({ type }));
      const report = kind === 'different' ? 'Other' : null;
      const result = frame.finish(code, signal, report);
      assert.equal(result.outcome, expected);
      assert.equal(result.availability, 'unavailable');
      assert.equal(result.text, null);
      assert.ok(result.evidence);
      frame.line(JSON.stringify({ type }));
      const invalid = frame.finish(code, signal, report);
      assert.equal(invalid.outcome, 'unknown');
      assert.equal(invalid.evidence, null);
    }
    assert.equal(frames().finish(1, 'SIGTERM', null).outcome, 'unknown');
  },
);

test.each(['complete', 'budget', 'denied', 'transient', 'busy', 'busy-budget', 'busy-denied'] as const)(
  'frozen-clock capture close stops or drains %s output',
  { tags: ['subprocess'] },
  async (kind) => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const stdout = Buffer.from(outputFrames());
    const stderr = Buffer.alloc(kind === 'complete' ? 200_000 : 700, 255);
    stoppedOutput(receipts, id, stdout, stderr);
    const alias = launch.standalone!.logAlias!;
    let blocked = kind === 'denied' || kind === 'transient';
    denyOpen(alias, () => blocked);
    let writes = 0;
    interceptCaptures(receipts, (result) => {
      const write = result.write;
      result.write = (...values) => {
        if (values[1] === 'stderr.log' && kind.startsWith('busy')) {
          writes++;
          if (kind === 'busy-denied' || writes === 2) throw new Error('Another process holds this dispatch write');
        }
        return write(...values);
      };
    });
    let yields = 0;
    let aliasYields = 0;
    const budget = kind === 'budget' || kind === 'busy-budget';
    const bounds = {
      frameBytes: 1024,
      readBytes: kind.startsWith('busy') ? 64 : 64 * 1024,
      workBytes: budget ? 512 : 1024 * 1024,
    };
    const status = (await superviseStandalone(receipts, id, true, bounds, {
      now: () => 0,
      identity: async () => null,
      yield: async () => {
        assert.ok(++yields <= 32, 'Capture exceeded finite yields.');
        if (kind === 'transient' && fs.existsSync(receipts.artifact(id, 'capture.json'))) {
          if (++aliasYields >= 2) blocked = false;
        }
      },
    })) as any;
    const cursor = artifactJson(receipts, id, 'capture.json');
    assert.equal(cursor.sources['stdout.log']?.offset ?? 0, kind === 'denied' ? 0 : stdout.length);
    assert.equal(
      cursor.sources['stderr.log']?.offset ?? 0,
      kind === 'busy-denied' || kind === 'denied'
        ? 0
        : kind === 'busy-budget'
          ? bounds.workBytes - bounds.readBytes
          : Math.min(stderr.length, bounds.workBytes),
    );
    const complete = ['complete', 'transient', 'busy'].includes(kind);
    assert.equal(status.observation.monitor, complete ? 'finished' : 'timed-out');
    assert.equal(fs.readFileSync(receipts.artifact(id, 'stderr.log')).equals(stderr), true);
    if (complete) assert.equal(fs.readFileSync(alias).equals(Buffer.concat([stdout, stderr])), true);
    else assert.ok(fs.statSync(alias).size < stdout.length + stderr.length);
    assert.equal(status.observation.exitCode, 0);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  },
);

test(
  'frozen-clock capture close reports incomplete output when a queued slice exceeds its allowance',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch } = workerFixture('', 24 * 60 * 60 * 1000, false, true);
    const id = launch.launchId;
    const stdout = Buffer.from(outputFrames());
    const stderr = Buffer.alloc(700, 255);
    stoppedOutput(receipts, id, stdout, stderr);
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    denyOpen(alias, () => blocked);
    // An earlier alias outage queued all of stderr behind stdout.
    const seed = receipts.capture(id, 64 * 1024, true);
    try {
      const stat = fs.statSync(receipts.artifact(id, 'stdout.log'), { bigint: true });
      const cursor = { offset: stdout.length, identity: `${stat.dev}:${stat.ino}` };
      assert.throws(() => seed.write(stdout, 'stdout.log', cursor), /temporarily unavailable/);
      seed.defer([['stderr.log', stderr.length]]);
    } finally {
      seed.close();
    }
    blocked = false;
    let yields = 0;
    const bounds = { frameBytes: 1024, readBytes: 64 * 1024, workBytes: 512 };
    const status = (await superviseStandalone(receipts, id, true, bounds, {
      now: () => 0,
      identity: async () => null,
      yield: async () => {
        // A close that keeps waiting ends here and fails the yield count below.
        if (++yields > 32) throw new Error('Capture exceeded finite yields.');
      },
    })) as any;
    assert.ok(yields <= 32, 'Capture exceeded finite yields.');
    assert.equal(status.observation.monitor, 'timed-out');
    const cursor = artifactJson(receipts, id, 'capture.json');
    assert.equal(cursor.sources['stdout.log'].offset, stdout.length);
    assert.equal(cursor.sources['stderr.log'].offset, bounds.workBytes);
    assert.equal(fs.readFileSync(alias).equals(Buffer.concat([stdout, stderr.subarray(0, bounds.workBytes)])), true);
  },
);

test('source capture retries the pending slice before standard channel order after an alias failure', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
  vi.spyOn(Date, 'now').mockReturnValue(0);
  if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
  vi.spyOn(process, 'disconnect').mockImplementation(() => {});
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockReturnValue(child);
  const { receipts, launch } = workerFixture('', 100, false, true);
  const id = launch.launchId;
  const stdout = Buffer.from('A\n');
  const stderr = Buffer.from('e\n');
  const stderrTail = Buffer.from('f\n');
  const tail = Buffer.from('B\n');
  fs.writeFileSync(receipts.artifact(id, 'stdout.log'), stdout);
  fs.writeFileSync(receipts.artifact(id, 'stderr.log'), stderr);
  const alias = launch.standalone!.logAlias!;
  let stderrAttempt = false;
  let failed = false;
  interceptCaptures(receipts, (capture) => {
    const write = capture.write;
    capture.write = (...args) => {
      stderrAttempt = args[1] === 'stderr.log';
      return write(...args);
    };
  });
  denyOpen(alias, () => {
    if (!stderrAttempt || failed) return false;
    failed = true;
    fs.appendFileSync(receipts.artifact(id, 'stderr.log'), stderrTail);
    fs.appendFileSync(receipts.artifact(id, 'stdout.log'), tail);
    queueMicrotask(() => child.emit('close', 0, null));
    return true;
  });
  const pending = produceStandaloneOutput(receipts, id);
  await vi.runAllTimersAsync();
  await pending;
  assert.equal(failed, true);
  assert.equal(fs.readFileSync(alias, 'utf8'), 'A\ne\nB\nf\n');
  assert.deepEqual(fs.readFileSync(receipts.artifact(id, 'stdout.log')), Buffer.concat([stdout, tail]));
  assert.deepEqual(fs.readFileSync(receipts.artifact(id, 'stderr.log')), Buffer.concat([stderr, stderrTail]));
  assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
  assert.equal(
    artifactJson(receipts, id, 'capture.json').sources['stderr.log'].offset,
    stderr.length + stderrTail.length,
  );
  assert.equal(fs.statSync(receipts.artifact(id, 'worker.log')).size, 0);
  assert.equal(artifactJson(receipts, id, 'capture.json').sourceFiles, true);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
});

test('source capture keeps the arrival order of both channels across a longer alias outage', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
  vi.spyOn(Date, 'now').mockReturnValue(0);
  if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
  vi.spyOn(process, 'disconnect').mockImplementation(() => {});
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockReturnValue(child);
  const { receipts, launch } = workerFixture('', 100, false, true);
  const id = launch.launchId;
  const stdout = receipts.artifact(id, 'stdout.log');
  const stderr = receipts.artifact(id, 'stderr.log');
  fs.writeFileSync(stdout, 'A\n');
  fs.writeFileSync(stderr, 'e\n');
  const alias = launch.standalone!.logAlias!;
  let stderrAttempt = false;
  let failures = 0;
  interceptCaptures(receipts, (capture) => {
    const write = capture.write;
    capture.write = (...args) => {
      stderrAttempt = args[1] === 'stderr.log';
      return write(...args);
    };
  });
  denyOpen(alias, () => {
    if (!stderrAttempt || failures === 2) return false;
    failures++;
    fs.appendFileSync(stdout, failures === 1 ? 'B\n' : 'C\n');
    fs.appendFileSync(stderr, failures === 1 ? 'f\n' : 'g\n');
    if (failures === 2) queueMicrotask(() => child.emit('close', 0, null));
    return true;
  });
  const pending = produceStandaloneOutput(receipts, id);
  await vi.runAllTimersAsync();
  await pending;
  assert.equal(failures, 2);
  assert.equal(fs.readFileSync(alias, 'utf8'), 'A\ne\nB\nf\nC\ng\n');
  assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
  const state = artifactJson(receipts, id, 'capture.json');
  assert.equal(state.pending, undefined);
  assert.equal(state.sources['stdout.log'].offset, 6);
  assert.equal(state.sources['stderr.log'].offset, 6);
  assert.equal(fs.readFileSync(stdout, 'utf8'), 'A\nB\nC\n');
  assert.equal(fs.readFileSync(stderr, 'utf8'), 'e\nf\ng\n');
});

test('source producer ends without the lost order marker when a marker lookup fails outside the transient faults', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
  vi.spyOn(Date, 'now').mockReturnValue(0);
  if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
  vi.spyOn(process, 'disconnect').mockImplementation(() => {});
  vi.mocked(childProcess.spawn).mockReturnValue(providerChild());
  const { receipts, launch } = workerFixture('', 100, false, true);
  const id = launch.launchId;
  fs.writeFileSync(receipts.artifact(id, 'stdout.log'), 'A\n');
  fs.writeFileSync(receipts.artifact(id, 'stderr.log'), 'e\n');
  const marker = path.join(path.dirname(receipts.artifact(id, 'capture-queue.log')), 'capture-write.lost');
  failLookup(marker, () => true, 'EIO');
  const pending = produceStandaloneOutput(receipts, id);
  await vi.runAllTimersAsync();
  await pending;
  const owner = artifactJson(receipts, id, 'output-owner.json');
  assert.equal(owner.state, 'unavailable');
  assert.equal(fs.existsSync(marker), false);
  // The private reason keeps the lookup fault.
  assert.match(owner.reason, /^Error: The requested log order cannot be checked\.: Error: Marker unreadable/);
  assert.equal(fs.readFileSync(launch.standalone!.logAlias!, 'utf8'), '');
});

test.each([1, 2, 6])(
  'source producer keeps capture and arrival order through %i failed flushes that start on stdout',
  async (failures) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    fs.writeFileSync(stdout, 'A\n');
    fs.writeFileSync(stderr, 'e\n');
    const alias = launch.standalone!.logAlias!;
    let denied = 0;
    denyOpen(alias, () => denied < failures && ++denied > 0);
    let expected = 'A\ne\n';
    const running = produceStandaloneOutput(receipts, id);
    await vi.advanceTimersByTimeAsync(0);
    child.emit('spawn');
    for (let flush = 1; flush <= failures; flush++) {
      assert.equal(denied, flush);
      assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'capturing');
      fs.appendFileSync(stdout, `${flush}\n`);
      fs.appendFileSync(stderr, `e${flush}\n`);
      expected += `${flush}\ne${flush}\n`;
      await vi.advanceTimersByTimeAsync(50);
    }
    child.emit('close', 0, null);
    await vi.runAllTimersAsync();
    await running;
    assert.equal(fs.readFileSync(alias, 'utf8'), expected);
    assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
    assert.equal(artifactJson(receipts, id, 'capture.json').pending, undefined);
  },
);

test('source producer retries a transient checkpoint failure while it queues output behind an alias outage', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
  vi.spyOn(Date, 'now').mockReturnValue(0);
  if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
  vi.spyOn(process, 'disconnect').mockImplementation(() => {});
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockReturnValue(child);
  const { receipts, launch } = workerFixture('', 100, false, true);
  const id = launch.launchId;
  const stdout = receipts.artifact(id, 'stdout.log');
  const stderr = receipts.artifact(id, 'stderr.log');
  fs.writeFileSync(stdout, 'A\n');
  fs.writeFileSync(stderr, 'e\n');
  const alias = launch.standalone!.logAlias!;
  let blocked = true;
  denyOpen(alias, () => blocked);
  const checkpoint = receipts.artifact(id, 'capture.json');
  // Checkpoint saves reach the file system through the module's default export.
  const shared: typeof fs = createRequire(import.meta.url)('node:fs');
  const write = shared.writeFileSync;
  let failCheckpoint = false;
  vi.spyOn(shared, 'writeFileSync').mockImplementation((file, ...args) => {
    if (failCheckpoint && String(file).startsWith(`${checkpoint}.`)) {
      failCheckpoint = false;
      throw Object.assign(new Error('Checkpoint unavailable'), { code: 'EACCES' });
    }
    return Reflect.apply(write, shared, [file, ...args]);
  });
  const running = produceStandaloneOutput(receipts, id);
  await vi.advanceTimersByTimeAsync(0);
  child.emit('spawn');
  fs.appendFileSync(stdout, 'B\n');
  fs.appendFileSync(stderr, 'f\n');
  failCheckpoint = true;
  await vi.advanceTimersByTimeAsync(50);
  assert.equal(failCheckpoint, false);
  const owner = artifactJson(receipts, id, 'output-owner.json');
  assert.equal(owner.state, 'capturing', owner.reason);
  blocked = false;
  child.emit('close', 0, null);
  await vi.runAllTimersAsync();
  await running;
  assert.equal(fs.readFileSync(alias, 'utf8'), 'A\ne\nB\nf\n');
  assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
});

test.each(['queued output', 'failed publication'] as const)(
  'source producer keeps channel boundaries when a checkpoint save fails after %s',
  async (mode) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    fs.writeFileSync(stdout, '');
    fs.writeFileSync(stderr, '');
    const alias = launch.standalone!.logAlias!;
    let blocked = false;
    denyOpen(alias, () => blocked);
    const checkpoint = receipts.artifact(id, 'capture.json');
    // Checkpoint saves reach the file system through the module's default export.
    const shared: typeof fs = createRequire(import.meta.url)('node:fs');
    const write = shared.writeFileSync;
    let saves = 0;
    let failAt = 0;
    vi.spyOn(shared, 'writeFileSync').mockImplementation((file, ...args) => {
      if (failAt && String(file).startsWith(`${checkpoint}.`) && ++saves === failAt)
        throw Object.assign(new Error('Checkpoint unavailable'), { code: 'EACCES' });
      return Reflect.apply(write, shared, [file, ...args]);
    });
    const running = produceStandaloneOutput(receipts, id);
    await vi.advanceTimersByTimeAsync(0);
    child.emit('spawn');
    fs.appendFileSync(stdout, 'A\n');
    fs.appendFileSync(stderr, 'e\n');
    blocked = true;
    // The first save keeps the stdout slice. The second queues stderr behind it after the alias open fails.
    if (mode === 'failed publication') failAt = 2;
    await vi.advanceTimersByTimeAsync(50);
    fs.appendFileSync(stdout, 'B\n');
    fs.appendFileSync(stderr, 'f\n');
    let expected = 'A\ne\nB\nf\n';
    if (mode === 'queued output') {
      failAt = 1;
      await vi.advanceTimersByTimeAsync(50);
      fs.appendFileSync(stdout, 'C\n');
      fs.appendFileSync(stderr, 'g\n');
      expected += 'C\ng\n';
    }
    assert.equal(saves, failAt);
    const owner = artifactJson(receipts, id, 'output-owner.json');
    assert.equal(owner.state, 'capturing', owner.reason);
    blocked = false;
    child.emit('close', 0, null);
    await vi.runAllTimersAsync();
    await running;
    assert.equal(fs.readFileSync(alias, 'utf8'), expected);
    assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
  },
);

function channelIdentity(file: string) {
  const stat = fs.statSync(file, { bigint: true });
  return `${stat.dev}:${stat.ino}`;
}
// An earlier part of an alias outage queued the existing stdout, then alternating slices of both channels until `full`.
function queueOutage(receipts: DispatchReceipts, id: string, interval: () => void, full: (state: any) => boolean) {
  const stdout = receipts.artifact(id, 'stdout.log');
  const seed = receipts.capture(id, 64 * 1024, true);
  try {
    const cursor = { offset: fs.statSync(stdout).size, identity: channelIdentity(stdout) };
    assert.throws(() => seed.write(fs.readFileSync(stdout), 'stdout.log', cursor), /temporarily unavailable/);
  } finally {
    seed.close();
  }
  const state = artifactJson(receipts, id, 'capture.json');
  const slice = (name: 'stdout.log' | 'stderr.log') => ({
    name,
    offset: fs.statSync(receipts.artifact(id, name)).size,
    identity: channelIdentity(receipts.artifact(id, name)),
  });
  state.pending.push(slice('stderr.log'));
  while (!full(state)) {
    interval();
    state.pending.push(slice('stdout.log'), slice('stderr.log'));
  }
  fs.writeFileSync(receipts.artifact(id, 'capture.json'), JSON.stringify(state));
}
// Fails the next checkpoint save with `code` when `failing()` is true.
function failCheckpointSave(receipts: DispatchReceipts, id: string, failing: () => boolean, code: string) {
  const checkpoint = receipts.artifact(id, 'capture.json');
  // Checkpoint saves reach the file system through the module's default export.
  const shared: typeof fs = createRequire(import.meta.url)('node:fs');
  const write = shared.writeFileSync;
  vi.spyOn(shared, 'writeFileSync').mockImplementation((file, ...args) => {
    if (String(file).startsWith(`${checkpoint}.`) && failing())
      throw Object.assign(new Error('Checkpoint unavailable'), { code });
    return Reflect.apply(write, shared, [file, ...args]);
  });
}

test.each([
  { filled: 'the checkpoint queue', kept: 'arrival order' },
  { filled: 'the checkpoint read allowance', kept: 'a readable checkpoint' },
] as const)('source producer keeps $kept through an alias outage that fills $filled', async ({ filled }) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
  vi.spyOn(Date, 'now').mockReturnValue(0);
  if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
  vi.spyOn(process, 'disconnect').mockImplementation(() => {});
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockReturnValue(child);
  const { receipts, launch } = workerFixture('', 100, false, true);
  const id = launch.launchId;
  const stdout = receipts.artifact(id, 'stdout.log');
  const stderr = receipts.artifact(id, 'stderr.log');
  fs.writeFileSync(stdout, 'A\n');
  fs.writeFileSync(stderr, 'e\n');
  const alias = launch.standalone!.logAlias!;
  let blocked = true;
  denyOpen(alias, () => blocked);
  const checkpoint = receipts.artifact(id, 'capture.json');
  let expected = 'A\ne\n';
  let count = 0;
  const interval = () => {
    count++;
    fs.appendFileSync(stdout, `${count}\n`);
    fs.appendFileSync(stderr, `e${count}\n`);
    expected += `${count}\ne${count}\n`;
  };
  const size = JSON.stringify({ name: 'stdout.log', offset: 99_999, identity: channelIdentity(stdout) }).length + 1;
  queueOutage(receipts, id, interval, (state) =>
    filled === 'the checkpoint queue'
      ? state.pending.length >= 256
      : JSON.stringify(state).length >= 48 * 1024 - 4 * size,
  );
  const running = produceStandaloneOutput(receipts, id);
  await vi.advanceTimersByTimeAsync(0);
  child.emit('spawn');
  for (let live = 0; live < 4; live++) {
    interval();
    await vi.advanceTimersByTimeAsync(50);
  }
  const owner = artifactJson(receipts, id, 'output-owner.json');
  assert.equal(owner.state, 'capturing', owner.reason);
  assert.ok(fs.statSync(checkpoint).size < 48 * 1024);
  // The checkpoint queue case covers arrival order, so this case ends during the outage.
  if (filled === 'the checkpoint read allowance') {
    child.emit('close', 0, null);
    await vi.runAllTimersAsync();
    await running;
    assert.equal(fs.statSync(alias).size, 0);
    assert.equal(
      artifactJson(receipts, id, 'output-owner.json').reason,
      'Error: The requested log is incomplete. Private output remains available.',
    );
    return;
  }
  blocked = false;
  child.emit('close', 0, null);
  await vi.runAllTimersAsync();
  await running;
  assert.equal(fs.readFileSync(alias, 'utf8'), expected);
  assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
  assert.equal(artifactJson(receipts, id, 'capture.json').pending, undefined);
  assert.equal(fs.existsSync(receipts.artifact(id, 'capture-queue.log')), false);
});

test.each(['an append', 'a refill'] as const)(
  'source producer keeps arrival order through a transient queue file failure during %s',
  async (failure) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    fs.writeFileSync(stdout, 'A\n');
    fs.writeFileSync(stderr, 'e\n');
    const alias = launch.standalone!.logAlias!;
    const queueFile = receipts.artifact(id, 'capture-queue.log');
    let blocked = true;
    let denyQueue = false;
    let denied = 0;
    const open = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
      if (String(file) === alias && blocked) throw Object.assign(new Error('Alias unavailable'), { code: 'EPERM' });
      if (String(file) === queueFile && denyQueue) {
        denyQueue = false;
        denied++;
        throw Object.assign(new Error('Queue unavailable'), { code: 'EACCES' });
      }
      return Reflect.apply(open, fs, [file, ...args]);
    });
    let expected = 'A\ne\n';
    let count = 0;
    const interval = () => {
      count++;
      fs.appendFileSync(stdout, `${count}\n`);
      fs.appendFileSync(stderr, `e${count}\n`);
      expected += `${count}\ne${count}\n`;
    };
    queueOutage(receipts, id, interval, (state) => state.pending.length >= 256);
    const running = produceStandaloneOutput(receipts, id);
    await vi.advanceTimersByTimeAsync(0);
    child.emit('spawn');
    for (let live = 0; live < 4; live++) {
      if (failure === 'an append' && live === 1) denyQueue = true;
      interval();
      await vi.advanceTimersByTimeAsync(50);
    }
    let owner = artifactJson(receipts, id, 'output-owner.json');
    assert.equal(owner.state, 'capturing', owner.reason);
    blocked = false;
    if (failure === 'a refill') {
      denyQueue = true;
      await vi.advanceTimersByTimeAsync(50);
      owner = artifactJson(receipts, id, 'output-owner.json');
      assert.equal(owner.state, 'capturing', owner.reason);
    }
    assert.equal(denied, 1);
    child.emit('close', 0, null);
    await vi.runAllTimersAsync();
    await running;
    assert.equal(fs.readFileSync(alias, 'utf8'), expected);
    assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
  },
);

test.each(['the checkpoint', 'the queue file'] as const)(
  'capture recovery keeps arrival order after a producer ends before its checkpoint save, with boundaries in %s',
  { tags: ['subprocess'] },
  async (queued) => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    denyOpen(alias, () => blocked);
    let expected = `${frames[0]}e\n`;
    const interval = (out: string, err: string) => {
      fs.appendFileSync(stdout, out);
      fs.appendFileSync(stderr, err);
      expected += out + err;
    };
    let count = 0;
    queueOutage(
      receipts,
      id,
      () => interval(frames[1], `e${++count}\n`),
      (state) => state.pending.length >= (queued === 'the queue file' ? 256 : 2),
    );
    // The producer observes B and f, then ends before its checkpoint names them.
    let ending = false;
    failCheckpointSave(receipts, id, () => ending, 'EIO');
    const producer = receipts.capture(id, 64 * 1024, true);
    try {
      interval(frames[1], 'f\n');
      ending = true;
      assert.throws(
        () =>
          producer.defer([
            ['stdout.log', 64 * 1024],
            ['stderr.log', 64 * 1024],
          ]),
        /Checkpoint/,
      );
      ending = false;
    } finally {
      producer.close();
    }
    interval(frames[2] + frames[3], 'g\n');
    blocked = false;
    await superviseStandalone(receipts, id, true, undefined, {
      now: () => 0,
      identity: async () => null,
      yield: async () => {},
    });
    // The combined log of the same input keeps each interval's stdout ahead of its stderr.
    assert.equal(fs.readFileSync(alias, 'utf8'), expected);
  },
);

test(
  'capture recovery keeps the boundaries that another capture failed to save',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    denyOpen(alias, () => blocked);
    queueOutage(
      receipts,
      id,
      () => {},
      (state) => state.pending.length >= 2,
    );
    let failing = false;
    failCheckpointSave(receipts, id, () => failing, 'EACCES');
    const producer = receipts.capture(id, 64 * 1024, true);
    const limits = [
      ['stdout.log', 64 * 1024],
      ['stderr.log', 64 * 1024],
    ] as const;
    try {
      fs.appendFileSync(stdout, frames[1]);
      fs.appendFileSync(stderr, 'f\n');
      failing = true;
      assert.throws(() => producer.defer(limits), /temporarily unavailable/);
      failing = false;
      fs.appendFileSync(stdout, frames[2] + frames[3]);
      fs.appendFileSync(stderr, 'g\n');
      // Recovery drains the checkpoint before the producer retries.
      blocked = false;
      await superviseStandalone(receipts, id, true, undefined, {
        now: () => 0,
        identity: async () => null,
        yield: async () => {},
      });
      producer.defer(limits);
    } finally {
      producer.close();
    }
    assert.equal(fs.readFileSync(alias, 'utf8'), `${frames[0]}e\n${frames[1]}f\n${frames[2]}${frames[3]}g\n`);
  },
);

const recoveryRuntime = { now: () => 0, identity: async () => null, yield: async () => {} };
const captureLimits = [
  ['stdout.log', 64 * 1024],
  ['stderr.log', 64 * 1024],
] as const;
function sameFile(fd: number, file: string) {
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return Boolean(stat && fs.fstatSync(fd, { bigint: true }).ino === stat.ino);
}

// Behind pending A and e, the producer observes stdout B and then stderr f, and fails to write their queue records.
// `budget` is the number of queue file bytes it writes, and `denied` the number of queue file opens that fail.
// With `save`, it writes both records and its checkpoint save fails instead.
// After the producer ends, stdout C arrives and a recovery runs.
// `marker` fails the creation or the metadata lookup of `capture-write.lost`. `corrupt` breaks the checksum of the last
// queue record before recovery, and `probe` runs just before recovery.
async function heldBoundaryRecovery(
  failure: { budget?: number; denied?: number; save?: true },
  ending: 'dies' | 'closes' | 'closes and dies',
  fault: { marker?: 'write' | 'lookup'; corrupt?: true; probe?: (receipts: DispatchReceipts, id: string) => void } = {},
) {
  const { receipts, launch } = workerFixture('', 100, false, true);
  const id = launch.launchId;
  const frames = outputFrames().split(/(?<=\n)/);
  stoppedOutput(receipts, id, frames[0], 'e\n');
  const stdout = receipts.artifact(id, 'stdout.log');
  const stderr = receipts.artifact(id, 'stderr.log');
  const queueFile = receipts.artifact(id, 'capture-queue.log');
  const alias = launch.standalone!.logAlias!;
  let blocked = true;
  let denied = 0;
  const open = fs.openSync;
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
    if (String(file) === alias && blocked) throw Object.assign(new Error('Alias unavailable'), { code: 'EPERM' });
    if (String(file) === queueFile && denied > 0) {
      denied--;
      throw Object.assign(new Error('Queue unavailable'), { code: 'EACCES' });
    }
    return Reflect.apply(open, fs, [file, ...args]);
  });
  let budget = Infinity;
  const write = fs.writeSync;
  vi.spyOn(fs, 'writeSync').mockImplementation(((
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
    at: number,
  ) => {
    if (budget === Infinity || !sameFile(fd, queueFile))
      return Reflect.apply(write, fs, [fd, buffer, offset, length, at]);
    if (budget <= 0) throw Object.assign(new Error('Producer ended'), { code: 'EIO' });
    const count = Reflect.apply(write, fs, [fd, buffer, offset, Math.min(length, budget), at]) as number;
    budget -= count;
    return count;
  }) as typeof fs.writeSync);
  const marker = path.join(path.dirname(queueFile), 'capture-write.lost');
  if (fault.marker === 'write') {
    const writeFile = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      if (String(file) === marker) throw Object.assign(new Error('Marker unavailable'), { code: 'EACCES' });
      return Reflect.apply(writeFile, fs, [file, ...args]);
    });
  }
  queueOutage(
    receipts,
    id,
    () => {},
    (state) => state.pending.length >= 2,
  );
  let saving = false;
  if (failure.save) failCheckpointSave(receipts, id, () => saving, 'EACCES');
  const producer = receipts.capture(id, 64 * 1024, true);
  fs.appendFileSync(stdout, frames[1]);
  fs.appendFileSync(stderr, 'f\n');
  budget = failure.budget ?? Infinity;
  denied = failure.denied ?? 0;
  saving = Boolean(failure.save);
  assert.throws(() => producer.defer(captureLimits));
  budget = Infinity;
  saving = false;
  if (ending !== 'dies') producer.close();
  denied = 0;
  if (fault.corrupt) {
    const queue = fs.readFileSync(queueFile);
    queue[queue.length - 2] = queue[queue.length - 2] === 0x30 ? 0x31 : 0x30;
    fs.writeFileSync(queueFile, queue);
  }
  // The test process stands in for the producer, so an ended producer is a process that no longer exists.
  if (ending !== 'closes') {
    const kill = process.kill;
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === process.pid && signal === 0) throw Object.assign(new Error('Producer ended'), { code: 'ESRCH' });
      return Reflect.apply(kill, process, [pid, signal]);
    });
  }
  fs.appendFileSync(stdout, frames[2]);
  blocked = false;
  fault.probe?.(receipts, id);
  // The marker lookup fails after recovery takes the lock and writes the marker.
  if (fault.marker === 'lookup') {
    // A metadata lookup that fails reads as an absent file through `existsSync`.
    const exists = fs.existsSync;
    vi.spyOn(fs, 'existsSync').mockImplementation((file) => String(file) !== marker && exists(file));
    const lstat = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options: any) => {
      if (String(file) === marker && fs.statSync(marker, { throwIfNoEntry: false }))
        throw Object.assign(new Error('Marker unreadable'), { code: 'EBUSY' });
      return lstat(file, options);
    }) as typeof fs.lstatSync);
  }
  const status = (await superviseStandalone(receipts, id, true, undefined, recoveryRuntime)) as any;
  return {
    published: fs.readFileSync(alias, 'utf8'),
    reason: status.observation.reason,
    expected: `${frames[0]}e\n${frames[1]}f\n${frames[2]}`,
    known: frames[0],
    // A, e, and B, whose queue record a budget of 128 bytes completes.
    recorded: `${frames[0]}e\n${frames[1]}`,
  };
}
// Recovery publishes the combined order, or a strict prefix of it that keeps A with the incomplete report.
function orderedOrIncomplete({ published, reason, expected, known }: Awaited<ReturnType<typeof heldBoundaryRecovery>>) {
  return (
    published === expected ||
    (published.startsWith(known) &&
      expected.startsWith(published) &&
      reason === 'The requested log is incomplete. Private output remains available.')
  );
}

test(
  'capture recovery keeps arrival order or reports the log incomplete after a producer ends inside a queue record',
  { tags: ['subprocess'] },
  async () => {
    const recovery = await heldBoundaryRecovery({ budget: 128 + 50 }, 'dies');
    assert.ok(orderedOrIncomplete(recovery), recovery.published);
  },
);

test(
  'capture recovery keeps arrival order or reports the log incomplete after a producer ends between queue records',
  { tags: ['subprocess'] },
  async () => {
    const recovery = await heldBoundaryRecovery({ budget: 128 }, 'dies');
    assert.ok(orderedOrIncomplete(recovery), recovery.published);
  },
);

test(
  'capture recovery keeps arrival order or reports the log incomplete after a producer ends with no queue record written',
  { tags: ['subprocess'] },
  async () => {
    const recovery = await heldBoundaryRecovery({ denied: 1 }, 'dies');
    assert.ok(orderedOrIncomplete(recovery), recovery.published);
  },
);

test(
  'capture recovery keeps arrival order or reports the log incomplete after a producer closes with boundaries it cannot write',
  { tags: ['subprocess'] },
  async () => {
    const recovery = await heldBoundaryRecovery({ denied: 2 }, 'closes and dies');
    assert.ok(orderedOrIncomplete(recovery), recovery.published);
  },
);

test(
  'capture recovery reports the log incomplete when the lost order marker cannot be read',
  { tags: ['subprocess'] },
  async () => {
    // A lookup that keeps failing holds the new output, and recovery publishes the saved queue and the complete record.
    const { published, reason, recorded } = await heldBoundaryRecovery({ budget: 128 }, 'dies', { marker: 'lookup' });
    assert.equal(published, recorded);
    assert.equal(reason, 'The requested log is incomplete. Private output remains available.');
  },
);

// Pending A and e reach the end of both channels, with no lost order marker, and every marker lookup fails with `code`.
// With `later`, stdout B arrives past the saved queue. Without it, the marker cannot be written either.
test.each([
  { code: 'EBUSY', later: false },
  { code: 'EIO', later: false },
  { code: 'EIO', later: true },
])(
  'capture recovery publishes a saved queue while the marker lookup fails with $code and later output $later',
  { tags: ['subprocess'] },
  async ({ code, later }) => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const marker = path.join(path.dirname(receipts.artifact(id, 'capture-queue.log')), 'capture-write.lost');
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    denyOpen(alias, () => blocked);
    queueOutage(
      receipts,
      id,
      () => {},
      (state) => state.pending.length >= 2,
    );
    blocked = false;
    if (later) fs.appendFileSync(receipts.artifact(id, 'stdout.log'), frames[1]);
    failLookup(marker, () => true, code);
    const writeFile = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      if (String(file) === marker && !later) throw Object.assign(new Error('Marker unavailable'), { code: 'EACCES' });
      return Reflect.apply(writeFile, fs, [file, ...args]);
    });
    const status = (await superviseStandalone(receipts, id, true, undefined, recoveryRuntime)) as any;
    // Nothing publishes past the saved queue while the lookup fails.
    assert.equal(fs.readFileSync(alias, 'utf8'), `${frames[0]}e\n`);
    const reason = status.observation.reason;
    assert.equal(reason === 'The requested log is incomplete. Private output remains available.', later, reason);
    // B stays held when capture closes, so the order past the saved queue is lost for good.
    assert.equal(fs.existsSync(marker), later);
  },
);

// Behind pending A and e with no lost order marker, the marker lookup fails during the flush of stdout B and stderr f.
// Stdout C arrives after the lookup recovers. With `opens`, the alias accepts A and e during the failed lookup, and the
// producer tries to publish stdout past them before and after the lookup recovers, as later flushes do.
test.each([
  { alias: 'stays unavailable', opens: false },
  { alias: 'accepts the saved queue', opens: true },
])(
  'capture keeps arrival order after a marker lookup fails once while the alias $alias',
  { tags: ['subprocess'] },
  async ({ opens }) => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    const marker = path.join(path.dirname(receipts.artifact(id, 'capture-queue.log')), 'capture-write.lost');
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    denyOpen(alias, () => blocked);
    let failing = false;
    failLookup(marker, () => failing);
    queueOutage(
      receipts,
      id,
      () => {},
      (state) => state.pending.length >= 2,
    );
    const producer = receipts.capture(id, 64 * 1024, true);
    try {
      fs.appendFileSync(stdout, frames[1]);
      fs.appendFileSync(stderr, 'f\n');
      failing = true;
      try {
        producer.defer(captureLimits);
      } catch {
        /* The next flush settles the boundaries of this one. */
      }
      const later = () => {
        const bytes = fs.readFileSync(stdout);
        const cursor = { offset: bytes.length, identity: channelIdentity(stdout) };
        try {
          producer.write(bytes.subarray(producer.cursor('stdout.log').offset), 'stdout.log', cursor);
        } catch {
          /* A flush retries the slice. */
        }
      };
      if (opens) {
        blocked = false;
        const identity = channelIdentity(stdout);
        producer.write(Buffer.from(frames[0]), 'stdout.log', { offset: frames[0].length, identity });
        producer.write(Buffer.from('e\n'), 'stderr.log', { offset: 2, identity: channelIdentity(stderr) });
        later();
        try {
          producer.defer(captureLimits);
        } catch {
          /* The lookup still fails. */
        }
      }
      failing = false;
      fs.appendFileSync(stdout, frames[2]);
      if (opens) later();
      producer.defer(captureLimits);
    } finally {
      producer.close();
    }
    blocked = false;
    const status = (await superviseStandalone(receipts, id, true, undefined, recoveryRuntime)) as any;
    assert.equal(fs.readFileSync(alias, 'utf8'), `${frames[0]}e\n${frames[1]}f\n${frames[2]}`);
    assert.notEqual(status.observation.reason, 'The requested log is incomplete. Private output remains available.');
  },
);

// With no queue and no lost order marker, the marker lookup fails with `code` when the producer starts a slice. The
// fault clears before recovery, or persists through it.
test.each([
  { code: 'EBUSY', clears: true },
  { code: 'ENOTDIR', clears: true },
  { code: 'ENOTDIR', clears: false },
])(
  'capture after a marker lookup fails with $code at a new slice and clears $clears',
  { tags: ['subprocess'] },
  async ({ code, clears }) => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const stdout = receipts.artifact(id, 'stdout.log');
    const marker = path.join(path.dirname(receipts.artifact(id, 'capture-queue.log')), 'capture-write.lost');
    const alias = launch.standalone!.logAlias!;
    let failing = true;
    failLookup(marker, () => failing, code);
    const producer = receipts.capture(id, 64 * 1024, true);
    let fault: unknown;
    try {
      const cursor = { offset: fs.statSync(stdout).size, identity: channelIdentity(stdout) };
      producer.write(fs.readFileSync(stdout), 'stdout.log', cursor);
    } catch (error) {
      fault = error;
    } finally {
      producer.close();
    }
    failing = !clears;
    fs.appendFileSync(stdout, frames[1]);
    const status = (await superviseStandalone(receipts, id, true, undefined, recoveryRuntime)) as any;
    if (clears) {
      assert.equal(fs.readFileSync(alias, 'utf8'), `${frames[0]}${frames[1]}e\n`);
      assert.notEqual(status.observation.reason, 'The requested log is incomplete. Private output remains available.');
    } else {
      // Recovery ends as after a failed save and leaves no marker. The next recovery after the fault clears completes
      // the log.
      assert.equal(fs.readFileSync(alias, 'utf8'), '');
      assert.equal(status.observation.reason, 'The requested log is incomplete. Private output remains available.');
      failing = false;
      const second = (await superviseStandalone(receipts, id, true, undefined, recoveryRuntime)) as any;
      assert.equal(fs.readFileSync(alias, 'utf8'), `${frames[0]}${frames[1]}e\n`);
      assert.notEqual(second.observation.reason, 'The requested log is incomplete. Private output remains available.');
    }
    // No boundary is held, so the order of all output stays known.
    assert.equal(fs.existsSync(marker), false);
    if (code === 'EBUSY') {
      // The producer retries the slice.
      assert.equal((fault as NodeJS.ErrnoException)?.code, 'EPERM');
    } else {
      // The producer ends capture at once.
      assert.equal(String(fault), 'Error: The requested log order cannot be checked.');
      assert.equal((fault as NodeJS.ErrnoException).code, undefined);
      assert.equal(((fault as Error).cause as NodeJS.ErrnoException).code, code);
    }
  },
);

test(
  'capture recovery publishes no output after a producer ends when the lost order marker cannot be written',
  { tags: ['subprocess'] },
  async () => {
    const { published, reason, expected } = await heldBoundaryRecovery({ budget: 128 }, 'dies', { marker: 'write' });
    assert.ok(expected.startsWith(published), published);
    assert.equal(reason, 'The requested log is incomplete. Private output remains available.');
  },
);

test(
  'capture recovery reports the log incomplete after a released producer leaves a queue record that fails its checksum',
  { tags: ['subprocess'] },
  async () => {
    const { published, reason, expected, known } = await heldBoundaryRecovery({ save: true }, 'closes', {
      corrupt: true,
    });
    assert.ok(published.startsWith(known) && published !== expected && expected.startsWith(published), published);
    assert.equal(reason, 'The requested log is incomplete. Private output remains available.');
  },
);

test(
  'capture that closes with boundaries it cannot write admits the next capture while its process runs',
  { tags: ['subprocess'] },
  async () => {
    const recovery = await heldBoundaryRecovery({ denied: 2 }, 'closes', {
      probe: (receipts, id) => receipts.capture(id, 64 * 1024, true).defer([]),
    });
    assert.ok(orderedOrIncomplete(recovery), recovery.published);
  },
);

test(
  'capture recovery keeps arrival order after a producer writes its held boundaries as it closes',
  { tags: ['subprocess'] },
  async () => {
    const { published, expected } = await heldBoundaryRecovery({ denied: 1 }, 'closes');
    assert.equal(published, expected);
  },
);

test(
  'capture recovery keeps the boundaries that a live producer holds after a queue file failure',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    const queueFile = receipts.artifact(id, 'capture-queue.log');
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    let denyQueue = false;
    const open = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
      if (String(file) === alias && blocked) throw Object.assign(new Error('Alias unavailable'), { code: 'EPERM' });
      if (String(file) === queueFile && denyQueue) {
        denyQueue = false;
        throw Object.assign(new Error('Queue unavailable'), { code: 'EACCES' });
      }
      return Reflect.apply(open, fs, [file, ...args]);
    });
    queueOutage(
      receipts,
      id,
      () => {},
      (state) => state.pending.length >= 2,
    );
    const producer = receipts.capture(id, 64 * 1024, true);
    const recovery = receipts.capture(id, 64 * 1024, true);
    try {
      fs.appendFileSync(stdout, frames[1]);
      fs.appendFileSync(stderr, 'f\n');
      denyQueue = true;
      assert.throws(() => producer.defer(captureLimits), /temporarily unavailable/);
      fs.appendFileSync(stdout, frames[2] + frames[3]);
      fs.appendFileSync(stderr, 'g\n');
      // Another capture starts its drain while the producer still holds B and f, and retries later as its drain does.
      try {
        recovery.defer(captureLimits);
      } catch (error) {
        assert.match(String(error), /Another process holds this dispatch write/);
      }
      producer.defer(captureLimits);
    } finally {
      producer.close();
      recovery.close();
    }
    blocked = false;
    await superviseStandalone(receipts, id, true, undefined, recoveryRuntime);
    assert.equal(fs.readFileSync(alias, 'utf8'), `${frames[0]}e\n${frames[1]}f\n${frames[2]}${frames[3]}g\n`);
  },
);

test(
  'capture recovery publishes no slice past its checkpoint when a saved queue record is truncated',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    denyOpen(alias, () => blocked);
    let expected = `${frames[0]}e\n`;
    const interval = (out: string, err: string) => {
      fs.appendFileSync(stdout, out);
      fs.appendFileSync(stderr, err);
      expected += out + err;
    };
    let count = 0;
    queueOutage(
      receipts,
      id,
      () => interval(frames[1], `e${++count}\n`),
      (state) => state.pending.length >= 256,
    );
    const producer = receipts.capture(id, 64 * 1024, true);
    try {
      interval(frames[1], 'f\n');
      producer.defer(captureLimits);
    } finally {
      producer.close();
    }
    const { records } = artifactJson(receipts, id, 'capture.json');
    assert.ok(records.read < records.end);
    fs.truncateSync(receipts.artifact(id, 'capture-queue.log'), records.read + 64);
    blocked = false;
    await superviseStandalone(receipts, id, true, undefined, recoveryRuntime);
    const published = fs.readFileSync(alias, 'utf8');
    assert.ok(expected.startsWith(published));
    assert.equal(Buffer.byteLength(published), artifactJson(receipts, id, 'capture.json').aliasBytes ?? 0);
  },
);

test(
  'capture deferral reads one record of a queue file left from a drained queue',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const frames = outputFrames().split(/(?<=\n)/);
    stoppedOutput(receipts, id, frames[0], 'e\n');
    const stdout = receipts.artifact(id, 'stdout.log');
    const stderr = receipts.artifact(id, 'stderr.log');
    const queueFile = receipts.artifact(id, 'capture-queue.log');
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    denyOpen(alias, () => blocked);
    let count = 0;
    queueOutage(
      receipts,
      id,
      () => {
        fs.appendFileSync(stdout, frames[1]);
        fs.appendFileSync(stderr, `e${++count}\n`);
      },
      (state) => state.pending.length >= 256,
    );
    const producer = receipts.capture(id, 64 * 1024, true);
    try {
      for (let interval = 0; interval < 8; interval++) {
        fs.appendFileSync(stdout, frames[1]);
        fs.appendFileSync(stderr, `f${interval}\n`);
        producer.defer(captureLimits);
      }
    } finally {
      producer.close();
    }
    // The drain cannot delete the queue file.
    const remove = fs.rmSync;
    vi.spyOn(fs, 'rmSync').mockImplementation((file, ...args) => {
      if (String(file) === queueFile) throw Object.assign(new Error('Queue busy'), { code: 'EBUSY' });
      return Reflect.apply(remove, fs, [file, ...args]);
    });
    blocked = false;
    await superviseStandalone(receipts, id, true, undefined, recoveryRuntime);
    assert.equal(artifactJson(receipts, id, 'capture.json').pending, undefined);
    assert.ok(fs.statSync(queueFile).size >= 16 * 128);
    // A second outage queues new output behind the file's old records.
    blocked = true;
    fs.appendFileSync(stdout, frames[2]);
    const capture = receipts.capture(id, 64 * 1024, true);
    try {
      const committed = artifactJson(receipts, id, 'capture.json').sources['stdout.log'].offset;
      const cursor = { offset: fs.statSync(stdout).size, identity: channelIdentity(stdout) };
      const unpublished = fs.readFileSync(stdout).subarray(committed);
      assert.throws(() => capture.write(unpublished, 'stdout.log', cursor), /temporarily unavailable/);
      fs.appendFileSync(stdout, frames[3]);
      fs.appendFileSync(stderr, 'g\n');
      let bytes = 0;
      const read = fs.readSync;
      vi.spyOn(fs, 'readSync').mockImplementation(((
        fd: number,
        buffer: Buffer,
        offset: number,
        length: number,
        at: number,
      ) => {
        const result = Reflect.apply(read, fs, [fd, buffer, offset, length, at]) as number;
        if (sameFile(fd, queueFile)) bytes += result;
        return result;
      }) as typeof fs.readSync);
      capture.defer(captureLimits);
      assert.equal(bytes, 128);
    } finally {
      capture.close();
    }
  },
);

test.each(['truncated', 'redirected'] as const)(
  'source producer retains capture and worker exit after a %s alias',
  async (change) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    const send = vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    for (const pendingBytes of [false, true]) {
      send.mockClear();
      const { receipts, launch } = workerFixture('', 100, false, true);
      const id = launch.launchId;
      const stdout = receipts.artifact(id, 'stdout.log');
      const stderr = receipts.artifact(id, 'stderr.log');
      fs.writeFileSync(stdout, 'prefix');
      fs.writeFileSync(stderr, '');
      const child = providerChild();
      vi.mocked(childProcess.spawn).mockReturnValue(child);
      const running = produceStandaloneOutput(receipts, id);
      await vi.advanceTimersByTimeAsync(0);
      child.emit('spawn');
      const alias = launch.standalone!.logAlias!;
      assert.equal(fs.readFileSync(alias, 'utf8'), 'prefix');
      if (change === 'truncated') fs.truncateSync(alias, 1);
      else {
        fs.unlinkSync(alias);
        fs.symlinkSync(launch.standalone!.cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
      }
      try {
        if (pendingBytes) fs.appendFileSync(stdout, ' final');
        await vi.advanceTimersByTimeAsync(50);
        assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'capturing');
        if (!pendingBytes) fs.appendFileSync(stdout, ' final');
        fs.appendFileSync(stderr, 'diagnostic');
        child.emit('close', 7, null);
        await vi.runAllTimersAsync();
        await running;
        assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
        assert.ok(
          send.mock.calls.some(
            ([message]) => JSON.stringify(message) === JSON.stringify({ type: 'ended', code: 7, signal: null }),
          ),
        );
        const state = artifactJson(receipts, id, 'capture.json');
        assert.equal(state.sourceFiles, true);
        assert.equal(state.alias, null);
        if (change === 'truncated') assert.equal(fs.readFileSync(alias, 'utf8'), 'p');
        else assert.equal(fs.lstatSync(alias).isSymbolicLink(), true);
        assert.equal(state.sources['stdout.log'].offset, 12);
        assert.equal(state.sources['stderr.log'].offset, 10);
        assert.equal(fs.readFileSync(stdout, 'utf8'), 'prefix final');
        assert.equal(fs.readFileSync(stderr, 'utf8'), 'diagnostic');
        assert.equal(fs.statSync(receipts.artifact(id, 'worker.log')).size, 0);
      } finally {
        child.emit('close', 7, null);
        await vi.runAllTimersAsync();
        await running;
        if (change === 'redirected') fs.unlinkSync(alias);
      }
    }
  },
);

test.each(['denied', 'linked', 'hidden folder'] as const)(
  'source producer retries a %s alias open over an uncommitted tail while the child runs',
  async (failure) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const stdout = receipts.artifact(id, 'stdout.log');
    fs.writeFileSync(stdout, 'output');
    fs.writeFileSync(receipts.artifact(id, 'stderr.log'), '');
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    const running = produceStandaloneOutput(receipts, id);
    await vi.advanceTimersByTimeAsync(0);
    child.emit('spawn');
    const alias = launch.standalone!.logAlias!;
    assert.equal(fs.readFileSync(alias, 'utf8'), 'output');
    fs.appendFileSync(alias, ' tail');
    let blocked = true;
    if (failure === 'hidden folder') {
      const real = fs.realpathSync.native;
      vi.spyOn(fs.realpathSync, 'native').mockImplementation(((file: fs.PathLike, ...rest: never[]) => {
        if (blocked && String(file) === path.dirname(alias))
          throw Object.assign(new Error('Folder unavailable'), { code: 'EACCES' });
        return Reflect.apply(real, fs.realpathSync, [file, ...rest]);
      }) as typeof real);
    } else denyOpen(alias, () => blocked, failure === 'denied' ? 'EACCES' : 'ELOOP');
    await vi.advanceTimersByTimeAsync(200);
    const owner = artifactJson(receipts, id, 'output-owner.json');
    assert.equal(owner.state, 'capturing', owner.reason);
    blocked = false;
    fs.appendFileSync(stdout, ' final');
    child.emit('close', 0, null);
    await vi.runAllTimersAsync();
    await running;
    assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
    assert.equal(fs.readFileSync(alias, 'utf8'), 'output final');
    assert.notEqual(artifactJson(receipts, id, 'capture.json').alias, null);
  },
);

test.each(['win32', 'darwin', 'linux'] as const)('native pathname exclusion preserves %s path rules', (platform) => {
  const root = platform === 'win32' ? 'C:/MiXeD/Native' : '/MiXeD/Native';
  const first = `${root}/rollout-AbCd.jsonl`;
  const variant = `${root.toLowerCase()}/rollout-abcd.jsonl`;
  assert.equal(sourceDigest(first, platform).equals(sourceDigest(variant, platform)), platform === 'win32');
  if (platform === 'win32')
    assert.deepEqual(
      sourceDigest(first, platform),
      sourceDigest(first.replaceAll('/', String.fromCharCode(92)), platform),
    );
  assert.notDeepEqual(sourceDigest(first, platform), sourceDigest(`${root}/other.jsonl`, platform));
});

test.each(['win32', 'darwin', 'linux'] as const)(
  'native source qualification preserves %s filesystem rules',
  async (platform) => {
    const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs');
    const actualPath = await vi.importActual<typeof import('node:path')>('node:path');
    for (const state of ['relative selector', 'different cwd', 'redirected ancestor', 'case exclusion'] as const) {
      const { home, args } = fixture();
      const paths = platform === 'win32' ? path.win32 : path.posix;
      const nativeCwd = platform === 'win32' ? 'Z:\\WoRk' : '/WoRk';
      const parsed = parseRun(args, { CODEX_BIN: process.execPath });
      const receipts = new DispatchReceipts(home);
      const { launchId: id } = admitParsed(receipts, parsed);
      const nativeId = session.replace('aaaaaaaa', 'AbCdEfAb');
      const selector = platform === 'win32' ? '.\\MiXeD-Native' : './MiXeD-Native';
      const nativeRoot = paths.join(nativeCwd, 'MiXeD-Native', projectSlug(nativeCwd));
      const namespace = path.join(home, 'native-filesystem');
      const physicalCwd = path.join(namespace, 'WoRk');
      const physicalRoot = path.join(physicalCwd, 'MiXeD-Native', projectSlug(nativeCwd));
      const other = path.join(physicalCwd, 'Other-Cwd');
      fs.mkdirSync(physicalRoot, { recursive: true });
      fs.mkdirSync(other);
      const options: StandaloneOptions = {
        ...parsed.options,
        provider: 'claude',
        background: true,
        cwd: nativeCwd,
        env: { ...parsed.options.env, ARC_PROJECTS_ROOT: selector },
      };
      const file = paths.join(nativeRoot, `${nativeId}.jsonl`);
      const physicalFile = path.join(physicalRoot, `${nativeId}.jsonl`);
      const nativePath = (value: unknown) => {
        const text = String(value);
        return platform === 'win32'
          ? text.toLowerCase().startsWith('z:')
          : text === '/WoRk' || text.startsWith('/WoRk/');
      };
      const key = (value: string) =>
        platform === 'win32' ? paths.normalize(value).toLowerCase() : paths.normalize(value);
      const virtualFiles = new Map<string, string>();
      for (let ancestor = nativeRoot; ; ancestor = paths.dirname(ancestor)) {
        const relative = paths.relative(paths.parse(nativeCwd).root, ancestor);
        virtualFiles.set(key(ancestor), path.join(namespace, ...relative.split(paths.sep)));
        if (paths.dirname(ancestor) === ancestor) break;
      }
      virtualFiles.set(key(file), physicalFile);
      virtualFiles.set(
        key(paths.join(nativeRoot, `${nativeId.toLowerCase()}.jsonl`)),
        platform === 'win32' ? physicalFile : path.join(physicalRoot, `${nativeId.toLowerCase()}.jsonl`),
      );
      virtualFiles.set(key(paths.join(nativeCwd, 'Other-Cwd')), other);
      const unmapped: string[] = [];
      const physicalTargets: string[] = [];
      const directories: string[] = [];
      const mapped = (value: fs.PathLike) => {
        const text = String(value);
        const virtual = virtualFiles.get(key(text));
        const relative = actualPath.relative(receipts.root, text);
        const owned =
          text === home ||
          relative === '' ||
          (!relative.startsWith('..' + path.sep) && relative !== '..' && !absolute(relative));
        if (!virtual && !owned) {
          unmapped.push(text);
          throw new Error(`Unmapped fixture path: ${text}`);
        }
        const target = virtual ?? text;
        physicalTargets.push(target);
        const physicalRelative = actualPath.relative(home, target);
        assert.ok(
          physicalRelative === '' ||
            (physicalRelative !== '..' && !physicalRelative.startsWith('..' + path.sep) && !absolute(physicalRelative)),
          target,
        );
        return target;
      };
      const exists = actualFs.existsSync;
      const stat = actualFs.statSync;
      const lstat = actualFs.lstatSync;
      const open = actualFs.openSync;
      const realpath = actualFs.realpathSync.native;
      const absolute = actualPath.isAbsolute;
      let before = true;
      const substitutions = [
        vi.spyOn(fs, 'existsSync').mockImplementation((target) => exists(mapped(target))),
        vi
          .spyOn(fs, 'statSync')
          .mockImplementation((target, ...rest) => Reflect.apply(stat, fs, [mapped(target), ...rest])),
        vi.spyOn(fs, 'lstatSync').mockImplementation((target, ...rest) => {
          const actual = Reflect.apply(lstat, fs, [mapped(target), ...rest]);
          if (actual && !before && state === 'redirected ancestor' && String(target) === nativeRoot) {
            const redirected = Object.create(actual);
            redirected.isSymbolicLink = () => true;
            return redirected;
          }
          return actual;
        }),
        vi
          .spyOn(fs, 'openSync')
          .mockImplementation((target, ...rest) => Reflect.apply(open, fs, [mapped(target), ...rest])),
        vi
          .spyOn(fs.realpathSync, 'native')
          .mockImplementation((target, ...rest) => Reflect.apply(realpath, fs.realpathSync, [mapped(target), ...rest])),
        vi
          .spyOn(path, 'isAbsolute')
          .mockImplementation((target) => (nativePath(target) ? paths.isAbsolute(target) : absolute(target))),
        vi.spyOn(fs.promises, 'opendir').mockImplementation(async (target) => {
          directories.push(String(target));
          mapped(target);
          if (key(String(target)) !== key(nativeRoot)) throw new Error(`Unexpected fixture directory: ${target}`);
          return {
            async *[Symbol.asyncIterator]() {
              if (!before || state === 'case exclusion')
                yield {
                  name: before ? `${nativeId.toLowerCase()}.jsonl` : `${nativeId}.jsonl`,
                  isFile: () => true,
                  isDirectory: () => false,
                  isSymbolicLink: () => false,
                };
            },
            close: async () => {},
          } as unknown as fs.Dir;
        }),
      ];
      const bounds = { frameBytes: 128 * 1024, readBytes: 8192, workBytes: 1024 * 1024 };
      const runtime = { ...frozenRuntime(), platform };
      try {
        const work = new ObservationWork(1000, runtime, bounds.workBytes);
        const observe = await nativeSourceWitness(
          receipts,
          id,
          options,
          parsed.prompt,
          bounds,
          runtime,
          1000,
          false,
          work,
        );
        const baseline = receipts.sourceBaseline(id);
        assert.ok(baseline, 'Source preparation must retain its native root.');
        assert.equal(baseline.root, nativeRoot);
        before = false;
        fs.writeFileSync(
          physicalFile,
          jsonLines([
            {
              ...claudeUser(parsed.prompt),
              sessionId: nativeId,
              cwd: state === 'different cwd' ? paths.join(nativeCwd, 'Other-Cwd') : nativeCwd,
            },
          ]),
        );
        const expected =
          state === 'relative selector' || (state === 'case exclusion' && platform !== 'win32')
            ? 'ready'
            : state === 'case exclusion' || state === 'different cwd'
              ? 'refused'
              : 'pending';
        assert.equal(await observe(nativeId), expected, `${platform}: ${state}`);
        assert.equal(!!receipts.startup(id), expected === 'ready');
        if (expected === 'ready') assert.equal(receipts.startup(id)!.file, file);
        assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
      } finally {
        for (const substitution of substitutions.reverse()) substitution.mockRestore();
        assert.deepEqual(unmapped, [], `${platform}: ${state}`);
        assert.ok(directories.length > 0);
        assert.deepEqual([...new Set(directories.map(key))], [key(nativeRoot)]);
        for (const target of physicalTargets) {
          const relative = actualPath.relative(home, target);
          assert.ok(
            relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !absolute(relative)),
            target,
          );
        }
      }
    }
  },
);

test.each(['large', 'partial append', 'partial replaced', 'partial digest'] as const)(
  'foreground Claude opening preserves %s evidence through recovery',
  async (state) => {
    vi.useFakeTimers();
    const { home, options, file, receipts, child } = claudePrintFixture();
    options.deadlineMs = 1000;
    const prompt = 'x'.repeat(32 * 1024);
    const opening =
      JSON.stringify({
        ...claudeUser(prompt),
        sessionId: options.sessionHint,
        cwd: home,
        padding: ' '.repeat(40 * 1024),
      }) + '\n';
    const launch = admit(receipts, options, { prompt });
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, _settings) => {
      fs.writeFileSync(file, state === 'large' ? opening : opening.slice(0, 10));
      return child;
    });
    const bounds = { frameBytes: 128 * 1024, readBytes: 8192, workBytes: 8 * 1024 * 1024 };
    const active = superviseStandalone(receipts, launch.launchId, false, bounds, frozenRuntime());
    await vi.waitFor(() => assert.ok(receipts.sourceCandidate(launch.launchId)));
    if (state === 'large') {
      for (
        let elapsed = 0;
        elapsed < options.deadlineMs && receipts.standaloneSession(launch.launchId) !== options.sessionHint;
        elapsed += 100
      )
        await vi.advanceTimersByTimeAsync(100);
      assert.equal(receipts.standaloneSession(launch.launchId), options.sessionHint);
      assert.ok(receipts.startup(launch.launchId)!.bytes > 65536);
    }
    await vi.advanceTimersByTimeAsync(options.deadlineMs);
    await active;
    if (state === 'partial replaced') {
      fs.renameSync(file, file + '.old');
      fs.writeFileSync(file, opening);
    } else fs.writeFileSync(file, state === 'partial digest' ? opening.replace('{', '{ ') : opening);
    fs.appendFileSync(receipts.artifact(launch.launchId, 'stdout.log'), claudeResult(options.sessionHint));
    child.emit('close', 0, null);
    await superviseStandalone(new DispatchReceipts(home), launch.launchId, true, bounds, frozenRuntime());
    const valid = state === 'large' || state === 'partial append';
    assert.equal(receipts.latest(launch.launchId)?.availability, valid ? 'available' : 'pending');
    assert.equal(!!receipts.startup(launch.launchId), valid);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
    if (!valid) assert.equal(receipts.latest(launch.launchId)?.report, null);
    assert.equal(fs.existsSync(receipts.artifact(launch.launchId, 'source-paths.bin')), false);
  },
);

test.each([
  'large opening',
  'partial replacement',
  'partial digest',
  'manifest missing',
  'manifest replaced',
  'binary missing',
  'binary replaced',
  'binary digest',
  'candidate missing',
  'candidate replaced',
  'root witness missing',
  'root witness replaced',
  'root witness content',
  'accepted missing',
  'accepted exhausted',
  'exhaustion',
] as const)('native source observer qualifies %s under one allowance', async (mode) => {
  const { home, args } = fixture();
  const root = path.join(home, 'native');
  fs.mkdirSync(root);
  const parsed = parseRun(args, { CODEX_BIN: process.execPath, ARC_CODEX_ROOT: root });
  const receipts = new DispatchReceipts(home);
  const launch = admitParsed(receipts, parsed);
  const id = launch.launchId;
  const file = path.join(root, `rollout-${session}.jsonl`);
  const opening =
    JSON.stringify({ type: 'session_meta', payload: { id: session, cwd: home, instructions: 'x'.repeat(70 * 1024) } }) +
    '\n';
  if (mode === 'binary digest') fs.writeFileSync(path.join(root, 'prior.jsonl'), '');
  const bounds = { frameBytes: 128 * 1024, readBytes: 8192, workBytes: mode === 'exhaustion' ? 1024 : 1024 * 1024 };
  const runtime = frozenRuntime();
  const work = new ObservationWork(1000, runtime, bounds.workBytes);
  const observe = await nativeSourceWitness(
    receipts,
    id,
    parsed.options,
    parsed.prompt,
    bounds,
    runtime,
    1000,
    false,
    work,
  );
  fs.writeFileSync(
    file,
    mode === 'large opening' || mode === 'exhaustion' || mode.startsWith('accepted ') ? opening : opening.slice(0, 10),
  );
  const first = await observe(session);
  if (mode === 'accepted missing' || mode === 'accepted exhausted') {
    assert.equal(first, 'ready');
    const accepted = receipts.startup(id);
    if (mode === 'accepted missing') fs.unlinkSync(file);
    else work.remaining = 0;
    assert.equal(await observe(session), mode === 'accepted missing' ? 'pending' : 'exhausted');
    assert.deepEqual(receipts.startup(id), accepted);
    assert.equal(receipts.startupRefused(id), false);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
    return;
  }
  if (mode === 'large opening') {
    assert.equal(first, 'ready');
    assert.ok(receipts.startup(id)!.bytes > 65536);
    assert.ok(work.remaining < bounds.workBytes - opening.length * 2);
    assert.ok(fs.statSync(path.join(receipts.root, id, 'startup.json')).size < 48 * 1024);
    return;
  }
  if (mode === 'exhaustion') {
    assert.equal(first, 'exhausted');
    assert.equal(receipts.startup(id), null);
    return;
  }
  assert.equal(first, 'pending');
  if (mode === 'partial replacement') {
    fs.renameSync(file, file + '.old');
    fs.writeFileSync(file, opening);
  } else if (mode === 'partial digest') fs.writeFileSync(file, opening.replace('{', '{ '));
  else {
    const target = mode.startsWith('manifest')
      ? path.join(receipts.root, id, 'source-baseline.json')
      : mode.startsWith('binary')
        ? path.join(receipts.root, id, 'source-paths.bin')
        : mode.startsWith('candidate')
          ? path.join(receipts.root, id, 'source-candidate.json')
          : path.join(receipts.root, `${id}.source-baseline.json`);
    const bytes = fs.readFileSync(target);
    fs.renameSync(target, target + '.old');
    if (mode.endsWith('replaced')) fs.writeFileSync(target, bytes);
    if (mode === 'root witness content') {
      fs.renameSync(target + '.old', target);
      const witness = JSON.parse(bytes.toString('utf8'));
      witness.sha256 = '0'.repeat(64);
      fs.writeFileSync(target, JSON.stringify(witness));
    }
    if (mode === 'binary digest') {
      fs.renameSync(target + '.old', target);
      const fd = fs.openSync(target, 'r+');
      fs.writeSync(fd, Buffer.from([bytes[0] ^ 255]), 0, 1, 0);
      fs.closeSync(fd);
    }
    fs.writeFileSync(file, opening);
  }
  const recovered = await nativeSourceWitness(
    receipts,
    id,
    parsed.options,
    parsed.prompt,
    bounds,
    runtime,
    1000,
    true,
    work,
  );
  assert.notEqual(await recovered(session), 'ready');
  assert.equal(receipts.startup(id), null);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test.each(['fresh', 'preexisting', 'exhausted'] as const)(
  'exact exclusion admits a 100,000-entry %s source',
  async (mode) => {
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    fs.mkdirSync(root);
    const parsed = parseRun(args, { CODEX_BIN: process.execPath, ARC_CODEX_ROOT: root });
    const receipts = new DispatchReceipts(home);
    const { launchId: id } = admitParsed(receipts, parsed);
    const file = path.join(root, `rollout-${session}.jsonl`);
    const names = Array.from({ length: 100000 }, (_, n) => `rollout-${String(n).padStart(36, '0')}.jsonl`);
    names[71681] = path.basename(file);
    const catalog = vi.spyOn(fs.promises, 'opendir').mockImplementation(
      async () =>
        ({
          async *[Symbol.asyncIterator]() {
            for (const name of names)
              yield { name, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
          },
          close: async () => {},
        }) as unknown as fs.Dir,
    );
    if (mode !== 'preexisting') names[71681] = 'rollout-independently-selected-preexisting.jsonl';
    const bound =
      3 * names.reduce((total, name) => total + 128 + Buffer.byteLength(path.join(root, name)), 0) +
      3 * 32 * names.length +
      1024 * 1024;
    if (mode === 'exhausted') {
      const entryBytes = 128 + Buffer.byteLength(path.join(root, names[0]));
      for (let n = names.length; n <= Math.ceil(bound / entryBytes) + 1; n++)
        names.push(`rollout-${String(n).padStart(36, '0')}.jsonl`);
    }
    const bounds = { frameBytes: 128 * 1024, readBytes: 65536, workBytes: bound };
    const runtime = frozenRuntime();
    const work = new ObservationWork(1000, runtime, bound);
    const observe = await nativeSourceWitness(
      receipts,
      id,
      parsed.options,
      parsed.prompt,
      bounds,
      runtime,
      1000,
      false,
      work,
    );
    fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id: session, cwd: home } }) + '\n');
    if (mode === 'exhausted') {
      assert.equal(receipts.sourceBaseline(id)!.state, 'unavailable');
      assert.equal(await observe(session), 'exhausted');
      assert.equal(receipts.startupRefused(id), false);
      assert.equal(receipts.startup(id), null);
      assert.ok(work.remaining >= 0);
      const recovered = await nativeSourceWitness(
        receipts,
        id,
        parsed.options,
        parsed.prompt,
        bounds,
        runtime,
        1000,
        true,
        new ObservationWork(1000, runtime, bound),
      );
      assert.equal(await recovered(session), 'exhausted');
      assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
      catalog.mockRestore();
      return;
    }
    if (mode === 'fresh') names.push(path.basename(file));
    assert.equal(await observe(session), mode === 'fresh' ? 'ready' : 'refused');
    assert.equal(receipts.sourceBaseline(id)!.binary!.bytes, 3200000);
    assert.ok(work.remaining >= 0);
    catalog.mockRestore();
  },
);

test.each(
  (['claude', 'codex'] as const).flatMap((provider) =>
    [
      'valid',
      'preexisting',
      'delayed',
      'partial replaced',
      'partial digest',
      'replaced',
      'digest',
      'ambiguous',
      'early replaced',
      'exhausted',
      'many chunks',
    ].map((state) => ({ provider, state })),
  ),
)(
  'native $provider $state sources retain original evidence across observation recovery',
  async ({ provider, state }) => {
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    const parsed = parseRun(withProvider(args, provider), {
      CLAUDE_BIN: process.execPath,
      CODEX_BIN: process.execPath,
      ARC_PROJECTS_ROOT: root,
      ARC_CODEX_ROOT: root,
    });
    const options = parsed.options;
    const dir = provider === 'claude' ? path.join(root, projectSlug(home)) : root;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, provider === 'claude' ? `${session}.jsonl` : `rollout-${session}.jsonl`);
    const opening =
      JSON.stringify(
        provider === 'claude'
          ? { ...claudeUser(parsed.prompt), sessionId: session, cwd: home }
          : { type: 'session_meta', payload: { id: session, cwd: home } },
      ) + '\n';
    if (state === 'preexisting') fs.writeFileSync(file, opening);
    if (state === 'exhausted' || state === 'many chunks')
      for (let n = 0; n < 20; n++) fs.writeFileSync(path.join(dir, `prior-${n}.jsonl`), '');
    const receipts = new DispatchReceipts(home);
    const launch = admitParsed(receipts, parsed);
    const child = providerChild();
    vi.spyOn(child, 'unref').mockImplementation(() => {});
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
      if (state !== 'delayed') fs.writeFileSync(file, state.startsWith('partial ') ? opening.slice(0, 10) : opening);
      if (state === 'ambiguous' && provider === 'codex')
        fs.writeFileSync(path.join(dir, `other-${session}.jsonl`), opening);
      const stdout = (settings.stdio as number[])[1];
      fs.writeSync(
        stdout,
        provider === 'claude'
          ? `backgrounded · deadbeef · ${options.name}\n`
          : jsonLines([
              { type: 'thread.started', thread_id: session },
              { type: 'turn.started' },
              { type: 'item.completed', item: { type: 'agent_message', id: 'item_1', text: 'Report' } },
              { type: 'turn.completed' },
            ]),
      );
      if (provider === 'codex') fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    nativeRegistry().mockImplementation(() =>
      registryReply(JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'stopped' }])),
    );
    const bounds = {
      frameBytes: 65536,
      readBytes: state === 'early replaced' || state === 'many chunks' ? 64 : 65536,
      workBytes: state === 'exhausted' ? 1024 : state === 'many chunks' ? 65536 : 16 * 1024,
    };
    let ticks = 0;
    let replacedEarly = false;
    const runtime = {
      ...frozenRuntime(),
      now: () => ticks,
      yield: async () => {
        ticks++;
        if (state === 'early replaced' && !replacedEarly && receipts.sourceCandidate(launch.launchId)) {
          replacedEarly = true;
          fs.renameSync(file, file + '.original');
          fs.writeFileSync(file, opening);
        }
        if (state === 'delayed' && receipts.sourceBaseline(launch.launchId) && ticks > 2)
          fs.writeFileSync(file, opening);
      },
    };
    const launchCalls = vi.mocked(childProcess.spawn).mock.calls.length;
    if (state === 'exhausted') {
      await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
      assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, launchCalls);
      assert.equal(receipts.sourceBaseline(launch.launchId), null);
    }
    Object.assign(runtime, { wait: runtime.yield });
    // A run that keeps its raw output still checks its source again.
    const kept = provider === 'codex' && ['replaced', 'digest'].includes(state) ? keepRawOutput() : undefined;
    await superviseStandalone(receipts, launch.launchId, false, bounds, runtime);
    if (kept) {
      assert.equal(receipts.latest(launch.launchId)?.outcome, 'succeeded');
      assert.ok(fs.statSync(receipts.artifact(launch.launchId, 'stdout.log')).size);
      kept.mockRestore();
    }
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, launchCalls + 1);
    if (state === 'exhausted') assert.equal(receipts.sourceBaseline(launch.launchId)?.state, 'unavailable');
    const accepted =
      !state.startsWith('partial ') &&
      !['preexisting', 'exhausted', 'early replaced'].includes(state) &&
      !(state === 'ambiguous' && provider === 'codex');
    assert.equal(!!receipts.startup(launch.launchId), accepted, `${provider} ${state}`);
    assert.equal(receipts.standaloneSession(launch.launchId), session);
    if (state === 'exhausted') {
      assert.equal(receipts.latest(launch.launchId)?.outcome, provider === 'codex' ? 'succeeded' : 'interrupted');
      if (provider === 'codex') assert.equal(receipts.latest(launch.launchId)?.availability, 'available');
    }
    if (state === 'many chunks' && provider === 'codex') {
      assert.equal(receipts.latest(launch.launchId)?.availability, 'available');
      assert.equal(receipts.latest(launch.launchId)?.outcome, 'succeeded');
    }
    if (state === 'early replaced') {
      assert.equal(replacedEarly, true);
      assert.equal(receipts.startupRefused(launch.launchId), true);
    }
    if (state === 'delayed') fs.writeFileSync(file, opening);
    if (state === 'partial replaced') {
      fs.renameSync(file, file + '.original');
      fs.writeFileSync(file, opening);
    }
    if (state === 'partial digest') fs.writeFileSync(file, opening.replace('{', '{ '));
    if (state === 'replaced') {
      fs.renameSync(file, file + '.original');
      fs.writeFileSync(file, opening);
    }
    if (state === 'digest') {
      fs.writeFileSync(file, opening.replace('session', 'sessioN'));
      fs.utimesSync(file, 1000, 1000);
    }
    await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, launchCalls + 1);
    if (state === 'delayed') assert.ok(receipts.startup(launch.launchId));
    if (state === 'replaced' || state === 'digest' || state.startsWith('partial '))
      assert.equal(receipts.startupRefused(launch.launchId), true);
    nativeRegistry().mockReset();
  },
);

test.each([
  { form: 'without its last newline', saved: 'Review this folder.\n\nThen stop.', linked: true },
  { form: 'with other text inside', saved: 'Review this folder.\nThen stop.', linked: false },
])('a background Claude worker whose prompt is saved $form has a parent link: $linked', async ({ saved, linked }) => {
  const { home, prompt, args } = fixture();
  fs.writeFileSync(prompt, 'Review this folder.\n\nThen stop.\n');
  const root = path.join(home, 'native');
  const parsed = parseRun(withProvider(args, 'claude'), { CLAUDE_BIN: process.execPath, ARC_PROJECTS_ROOT: root });
  const file = path.join(root, projectSlug(home), `${session}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const parent = 'bbbbbbbb-1111-2222-3333-444444444444';
  const receipts = new DispatchReceipts(home);
  const { launchId } = admit(receipts, parsed.options, {
    prompt: parsed.prompt,
    completion: 'manual',
    requester: { provider: 'claude', id: parent },
  });
  const child = providerChild();
  vi.spyOn(child, 'unref').mockImplementation(() => {});
  vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
    fs.writeFileSync(file, jsonLines([{ ...claudeUser(saved), sessionId: session, cwd: home }]));
    fs.writeSync((settings.stdio as number[])[1], `backgrounded · deadbeef · ${parsed.options.name}\n`);
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  nativeRegistry().mockImplementation(() =>
    registryReply(JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'stopped' }])),
  );
  try {
    const bounds = { frameBytes: 65536, readBytes: 65536, workBytes: 65536 };
    await superviseStandalone(receipts, launchId, false, bounds, frozenRuntime());
    assert.equal(receipts.standaloneSession(launchId), session);
    assert.equal(!!receipts.startup(launchId), linked);
    assert.equal(receipts.startupRefused(launchId), !linked);
    const catalog: SessionFile[] = [
      { agent: 'claude', sessionId: parent, file: path.join(home, 'parent.jsonl'), size: 0, mtimeMs: 0 },
      { agent: 'claude', sessionId: session, file, ...revisionOf(fs.statSync(file, { bigint: true })) },
    ];
    const scan = receipts.relationship(launchId, catalog);
    const allowance = { bytes: 65536, entries: 64, checks: 64 };
    let step = scan.next(allowance);
    while (!step.done) step = scan.next(allowance);
    assert.equal(step.value?.parentSessionId ?? null, linked ? parent : null);
    if (linked) assert.equal(step.value?.sessionId, session);
  } finally {
    nativeRegistry().mockReset();
  }
});

test.each(['arrives', 'qualification fails', 'deadline', 'cancelled'] as const)(
  'foreground native ending publishes before a missing source settles: %s',
  async (state) => {
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    fs.mkdirSync(root, { recursive: true });
    const parsed = parseRun(withProvider(args, 'codex'), { CODEX_BIN: process.execPath, ARC_CODEX_ROOT: root });
    const file = path.join(root, `rollout-${session}.jsonl`);
    const opening = JSON.stringify({ type: 'session_meta', payload: { id: session, cwd: home } }) + '\n';
    const receipts = new DispatchReceipts(home);
    const launch = admitParsed(receipts, parsed);
    const child = providerChild();
    vi.spyOn(child, 'unref').mockImplementation(() => {});
    let closed = false;
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
      fs.writeSync(
        (settings.stdio as number[])[1],
        jsonLines([
          { type: 'thread.started', thread_id: session },
          { type: 'turn.started' },
          { type: 'item.completed', item: { type: 'agent_message', id: 'item_1', text: 'Report' } },
          { type: 'turn.completed' },
        ]),
      );
      fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
      queueMicrotask(() => {
        closed = true;
        child.emit('close', 0, null);
      });
      return child;
    });
    const controller = new AbortController();
    const waits: unknown[] = [];
    let markPaused!: () => void;
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      markPaused = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const bounds = { frameBytes: 65536, readBytes: 65536, workBytes: 65536 };
    const workValues = new Set<ObservationWork>();
    const reserve = ObservationWork.prototype.reserve;
    let remaining = bounds.workBytes;
    let lastRequested = 0;
    let initialDeadline: number | undefined;
    vi.spyOn(ObservationWork.prototype, 'reserve').mockImplementation(function (this: ObservationWork, bytes) {
      workValues.add(this);
      initialDeadline ??= this.deadline;
      assert.equal(this.deadline, initialDeadline, 'Native release must retain the original deadline.');
      assert.equal(this.remaining, remaining, 'Native release must not replenish the work allowance.');
      lastRequested = bytes;
      const accepted = reserve.call(this, bytes);
      if (accepted) remaining -= bytes;
      return accepted;
    });
    const read = fs.readSync;
    let stdoutBytes = 0;
    let failedBytes = 0;
    vi.spyOn(fs, 'readSync').mockImplementation((...values) => {
      const actual = fs.fstatSync(values[0], { bigint: true });
      const matches = (target: string) => {
        if (!fs.existsSync(target)) return false;
        const expected = fs.statSync(target, { bigint: true });
        return actual.dev === expected.dev && actual.ino === expected.ino;
      };
      const requested = (values as unknown as number[])[3];
      if (matches(path.join(receipts.root, launch.launchId, 'stdout.log'))) {
        assert.equal(lastRequested, requested, 'Stdout must charge requested bytes before reading.');
        stdoutBytes += requested;
      }
      if (state === 'qualification fails' && !failedBytes && matches(file)) {
        assert.equal(lastRequested, requested, 'Failed qualification must charge requested bytes before reading.');
        failedBytes += requested;
        throw Object.assign(new Error('Source read denied.'), { code: 'EACCES' });
      }
      return Reflect.apply(read, fs, values);
    });
    let ticks = 0;
    const runtime = {
      ...frozenRuntime(),
      signal: controller.signal,
      now: () => ticks,
      yield: async () => {
        ticks++;
      },
      wait: async () => {
        ticks++;
        if (!closed) return;
        const observed = receipts.observation(launch.launchId);
        waits.push({
          event: receipts.latest(launch.launchId)?.outcome,
          exitCode: observed?.exitCode,
          monitor: observed?.monitor,
          ...JSON.parse(fs.readFileSync(path.join(receipts.root, launch.launchId, 'monitor.json'), 'utf8')),
        });
        if (waits.length === 1) {
          markPaused();
          await resumed;
        }
        if (waits.length < 3) return;
        if (state === 'arrives' || state === 'qualification fails') fs.writeFileSync(file, opening);
        if (state === 'deadline') ticks = Number.MAX_SAFE_INTEGER;
        if (state === 'cancelled') controller.abort();
      },
    };
    const launchCalls = vi.mocked(childProcess.spawn).mock.calls.length;
    const argv = process.argv;
    const dedicated = state === 'qualification fails';
    process.argv =
      state === 'deadline'
        ? [process.execPath, argv[1], 'dispatch', 'monitor', launch.launchId]
        : dedicated || state === 'cancelled'
          ? [
              process.execPath,
              argv[1],
              '__standalone-supervise',
              launch.launchId,
              ...(state === 'cancelled' ? ['--attended'] : []),
            ]
          : argv;
    const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {});
    const pending = superviseStandalone(receipts, launch.launchId, false, bounds, runtime);
    try {
      await Promise.race([
        paused,
        pending.then(() => assert.fail('The original source observation must remain pending.')),
      ]);
      const catalogs = vi.spyOn(fs.promises, 'opendir');
      const reservations = vi.mocked(ObservationWork.prototype.reserve).mock.calls.length;
      const owner = JSON.parse(fs.readFileSync(path.join(receipts.root, launch.launchId, 'monitor.json'), 'utf8'));
      assert.equal(owner.released, true, 'Native completion must precede pending source settlement.');
      assert.equal(owner.phase, 'witness-pending');
      assert.deepEqual(
        chdir.mock.calls,
        dedicated ? [[fs.realpathSync.native(path.parse(process.execPath).root)]] : [],
      );
      await assert.rejects(superviseStandalone(receipts, launch.launchId, true, bounds, runtime), /Another process/);
      assert.equal(catalogs.mock.calls.length, 0, 'Concurrent recovery must refuse before reading a source.');
      assert.equal(vi.mocked(ObservationWork.prototype.reserve).mock.calls.length, reservations);
    } finally {
      resume();
      try {
        await pending;
      } finally {
        process.argv = argv;
      }
    }
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, launchCalls + 1);
    assert.ok(waits.length >= 3);
    for (const wait of waits)
      assert.deepEqual(wait, {
        event: 'succeeded',
        exitCode: 0,
        monitor: 'finished',
        pid: process.pid,
        token: receipts.observation(launch.launchId)!.supervisor.token,
        released: true,
        phase: 'witness-pending',
      });
    assert.equal(workValues.size, 1, 'Source settlement must retain the original work object.');
    assert.ok(stdoutBytes > 0, 'The combined allowance must include stdout reads.');
    if (state === 'qualification fails') assert.equal(failedBytes, Buffer.byteLength(opening));
    assert.equal(receipts.latest(launch.launchId)?.availability, 'available');
    assert.equal(receipts.standaloneSession(launch.launchId), session);
    assert.equal(!!receipts.startup(launch.launchId), state === 'arrives' || state === 'qualification fails');
    assert.equal(receipts.startupRefused(launch.launchId), false);
    const ready = state === 'arrives' || state === 'qualification fails';
    const owner = JSON.parse(fs.readFileSync(path.join(receipts.root, launch.launchId, 'monitor.json'), 'utf8'));
    assert.equal(owner.phase, ready ? 'closed' : undefined);
    assert.equal(fs.statSync(receipts.artifact(launch.launchId, 'stdout.log')).size === 0, ready);
    if (ready) assert.throws(() => receipts.monitor(launch.launchId), DispatchLaunchClosed);
    else {
      fs.writeFileSync(file, opening);
      vi.mocked(ObservationWork.prototype.reserve).mockRestore();
      vi.mocked(fs.readSync).mockRestore();
      await superviseStandalone(receipts, launch.launchId, true, bounds, frozenRuntime());
      assert.ok(receipts.startup(launch.launchId), 'A later monitor must save the startup record.');
    }
  },
);

test.each([
  'construct',
  'cursor',
  'persistent',
  'invalid',
  'init-alias',
  'init-checkpoint',
  'init-cleanup',
  'producer-init',
] as const)(
  'legacy capture construction handles %s without losing output or capture ownership',
  { tags: ['subprocess'] },
  async (phase) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { receipts: originalReceipts, launch } = workerFixture('', 100, false, true);
    let replacementNow = 0;
    const receipts = new DispatchReceipts(path.dirname(originalReceipts.root), process.platform, {
      now: () => replacementNow,
      pause: (milliseconds) => {
        replacementNow += milliseconds;
      },
    });
    const id = launch.launchId;
    const stdout = Buffer.from(outputFrames());
    const stderr = Buffer.alloc(700, 255);
    stoppedOutput(receipts, id, stdout, stderr, phase === 'producer-init' ? null : undefined);
    const construct = receipts.capture.bind(receipts);
    const originalFs = (await vi.importActual<{ default: typeof import('node:fs') }>('node:fs')).default;
    const rename = originalFs.renameSync;
    let injected = false;
    const initialization = phase.startsWith('init-') || phase === 'producer-init';
    const publication =
      phase === 'init-checkpoint' ? receipts.artifact(id, 'capture.json') : launch.standalone!.logAlias!;
    const publicationError = Object.assign(new Error(`EPERM: publication is busy, rename '${publication}'`), {
      code: 'EPERM',
      path: publication,
    });
    const cleanupError = Object.assign(new Error('EPERM: lock cleanup is busy.'), { code: 'EPERM' });
    let cleanupInjected = false;
    if (initialization) {
      const renameWithFailure: typeof rename = (from, to) => {
        if ((phase === 'init-checkpoint' || !injected) && String(to) === publication) {
          injected = true;
          throw publicationError;
        }
        rename(from, to);
      };
      vi.spyOn(fs, 'renameSync').mockImplementation(renameWithFailure);
      vi.spyOn(originalFs, 'renameSync').mockImplementation(renameWithFailure);
    }
    if (phase === 'init-cleanup') {
      const unlink = originalFs.unlinkSync;
      const unlinkWithFailure: typeof unlink = (file) => {
        if (injected && !cleanupInjected && path.basename(String(file)).startsWith(`capture-write.${process.pid}.`)) {
          cleanupInjected = true;
          throw cleanupError;
        }
        unlink(file);
      };
      vi.spyOn(fs, 'unlinkSync').mockImplementation(unlinkWithFailure);
      vi.spyOn(originalFs, 'unlinkSync').mockImplementation(unlinkWithFailure);
    }
    let attempts = 0;
    let opened = 0;
    let closed = 0;
    vi.spyOn(receipts, 'capture').mockImplementation((...args) => {
      attempts++;
      if (phase === 'invalid') throw new Error('The captured worker output was replaced.');
      if (phase === 'persistent' || (phase === 'construct' && attempts === 1))
        throw new Error('The dispatch write changed during recovery. Try again.');
      const capture = construct(args[0], args[1]);
      opened++;
      const close = capture.close;
      capture.close = () => {
        closed++;
        close();
      };
      if (phase === 'cursor' && attempts === 1)
        capture.cursor = () => {
          throw new Error('The dispatch write changed during recovery. Try again.');
        };
      return capture;
    });
    let settled = false;
    let failure: unknown;
    const operation =
      phase === 'producer-init'
        ? produceStandaloneOutput(receipts, id)
        : superviseStandalone(
            receipts,
            id,
            true,
            { frameBytes: 1024, readBytes: 64, workBytes: 1024 * 1024 },
            frozenRuntime(),
          );
    const pending = operation.then(
      () => {
        settled = true;
      },
      (error) => {
        failure = error;
        settled = true;
      },
    );
    await vi.waitFor(() => assert.ok(settled), { timeout: 5000 });
    await pending;
    if (initialization) {
      assert.equal(injected, true);
      assert.notEqual(receipts.observation(id)?.monitor, 'finished');
      assert.match(String(failure), /The requested log is unavailable/);
      const primary = phase === 'init-cleanup' ? (failure as AggregateError).errors[0] : failure;
      assert.equal((primary as Error).cause, publicationError);
      if (phase === 'init-cleanup') {
        assert.equal(cleanupInjected, true);
        assert.equal((failure as Error).cause, primary);
        assert.equal((failure as AggregateError).errors[1], cleanupError);
      }
      if (phase === 'producer-init') {
        const owner = artifactJson(receipts, id, 'output-owner.json');
        assert.equal(owner.state, 'unavailable');
        assert.ok(owner.reason.includes('EPERM'));
        assert.ok(owner.reason.includes(publication));
        assert.ok(owner.reason.length <= 512);
      }
      assert.equal(attempts, 1);
      assert.deepEqual(fs.readFileSync(receipts.artifact(id, 'stdout.log')), stdout);
      assert.deepEqual(fs.readFileSync(receipts.artifact(id, 'stderr.log')), stderr);
      assert.equal(fs.statSync(receipts.artifact(id, 'worker.log')).size, 0);
      assert.equal(fs.existsSync(receipts.artifact(id, 'capture.json')), false);
    } else if (phase === 'persistent' || phase === 'invalid') {
      assert.match(
        String(failure),
        phase === 'invalid' ? /output was replaced/ : /dispatch write changed during recovery/,
      );
      assert.equal(attempts, phase === 'invalid' ? 1 : 3);
    } else {
      assert.equal(failure, undefined);
      assert.equal(attempts, 2);
      assert.equal(fs.readFileSync(launch.standalone!.logAlias!).equals(Buffer.concat([stdout, stderr])), true);
      assert.equal(receipts.observation(id)?.monitor, 'finished');
    }
    assert.equal(closed, opened);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  },
);

test.each(['legacy', 'source'] as const)(
  'pending final %s capture waits between alias attempts with a frozen clock',
  { tags: ['subprocess'] },
  async (mode) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    const stdout = outputFrames();
    stoppedOutput(receipts, id, stdout, 'diagnostic');
    receipts.capture(id, 1024, mode === 'source').close();
    let attempts = 0;
    denyOpen(launch.standalone!.logAlias!, () => {
      assert.ok(++attempts <= 8, 'Alias attempts exceeded the tiny retry budget.');
      return true;
    });
    let yields = 0;
    let settled = false;
    const pending = superviseStandalone(
      receipts,
      id,
      true,
      { frameBytes: 1024, readBytes: 1024, workBytes: 1024 },
      {
        now: () => 0,
        identity: async () => null,
        yield: async () => {
          assert.ok(++yields <= 12, 'Capture exceeded the tiny yield budget.');
        },
      },
    ).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(settled, false, 'Final capture retried without waiting.');
    const before = attempts;
    assert.ok(before > 0);
    await vi.advanceTimersByTimeAsync(49);
    assert.equal(attempts, before, 'Alias retried before the bounded pause elapsed.');
    await vi.advanceTimersByTimeAsync(1);
    assert.ok(attempts > before);
    await vi.runAllTimersAsync();
    const status = (await pending) as any;
    assert.equal(status.observation.monitor, 'timed-out');
    const cursor = artifactJson(receipts, id, 'capture.json');
    assert.equal(cursor.sources['stdout.log']?.offset ?? 0, mode === 'source' ? 0 : Buffer.byteLength(stdout));
    assert.equal(cursor.sources['stderr.log']?.offset ?? 0, mode === 'source' ? 0 : 10);
    assert.equal(
      fs.readFileSync(receipts.artifact(id, 'worker.log'), 'utf8'),
      mode === 'source' ? '' : stdout + 'diagnostic',
    );
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  },
);

test('source producer pauses between trim retries while a running child leaves a mapped alias tail', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
  vi.spyOn(Date, 'now').mockReturnValue(0);
  if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
  vi.spyOn(process, 'disconnect').mockImplementation(() => {});
  const { receipts, launch } = workerFixture('', 100, false, true);
  const id = launch.launchId;
  fs.writeFileSync(receipts.artifact(id, 'stdout.log'), 'output');
  fs.writeFileSync(receipts.artifact(id, 'stderr.log'), '');
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockReturnValue(child);
  const alias = launch.standalone!.logAlias!;
  let flushes = 0;
  interceptCaptures(receipts, (capture) => {
    const flush = capture.flushAlias;
    capture.flushAlias = () => {
      if (++flushes > 40) throw new Error('The producer retried the alias without a pause.');
      return flush();
    };
  });
  const running = produceStandaloneOutput(receipts, id);
  await vi.advanceTimersByTimeAsync(0);
  child.emit('spawn');
  assert.equal(fs.readFileSync(alias, 'utf8'), 'output');
  fs.appendFileSync(alias, ' tail');
  const truncate = vi.spyOn(fs, 'ftruncateSync').mockImplementation(() => {
    throw Object.assign(new Error('mapped view'), { code: 'UNKNOWN', errno: -4094 });
  });
  const before = flushes;
  await vi.advanceTimersByTimeAsync(500);
  const owner = artifactJson(receipts, id, 'output-owner.json');
  assert.equal(owner.state, 'capturing', owner.reason);
  assert.ok(truncate.mock.calls.length >= 2);
  assert.ok(flushes - before <= 12, `The producer retried the alias ${flushes - before} times in 500 ms.`);
  truncate.mockRestore();
  child.emit('close', 0, null);
  await vi.runAllTimersAsync();
  await running;
  assert.equal(artifactJson(receipts, id, 'output-owner.json').state, 'finished');
  assert.equal(fs.readFileSync(alias, 'utf8'), 'output');
});

test.each(['progress', 'exit'] as const)(
  'print retry allowance renews after %s before the ended drain',
  { tags: ['subprocess'] },
  async (kind) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    vi.spyOn(Date, 'now').mockReturnValue(0);
    const { receipts, launch } = workerFixture('', 100, false, true);
    const id = launch.launchId;
    fs.writeFileSync(receipts.artifact(id, 'stdout.log'), 'output');
    fs.writeFileSync(receipts.artifact(id, 'stderr.log'), 'diagnostic');
    receipts.capture(id).close();
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    let blocked = true;
    denyOpen(launch.standalone!.logAlias!, () => blocked);
    let flushes = 0;
    interceptCaptures(receipts, (result) => {
      const flush = result.flushAlias;
      result.flushAlias = () => {
        assert.ok(++flushes <= 8, 'Producer exceeded the tiny retry budget.');
        const busy = kind === 'progress' ? [1, 3, 5].includes(flushes) : flushes <= 3;
        blocked = kind === 'progress' ? flushes >= 5 && flushes <= 7 : flushes <= 4;
        if (kind === 'progress' && flushes === 5) fs.appendFileSync(receipts.artifact(id, 'stderr.log'), 'tail');
        if (flushes === (kind === 'progress' ? 6 : 2)) queueMicrotask(() => child.emit('close', 0, null));
        if (busy) throw new Error('Another process holds this dispatch write');
        return flush();
      };
    });
    const pending = produceStandaloneOutput(receipts, id);
    await vi.runAllTimersAsync();
    await pending;
    const owner = artifactJson(receipts, id, 'output-owner.json');
    assert.equal(owner.state, 'finished');
    assert.equal(flushes, kind === 'progress' ? 8 : 5);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
    const expected = 'outputdiagnostic' + (kind === 'progress' ? 'tail' : '');
    assert.equal(fs.readFileSync(launch.standalone!.logAlias!, 'utf8'), expected);
    assert.equal(fs.readFileSync(receipts.artifact(id, 'worker.log'), 'utf8'), expected);
  },
);

test.each(
  ['print', 'background'].flatMap((kind) =>
    ['denied', 'transient', 'busy', 'permanent-busy'].map((failure) => ({ kind, failure })),
  ),
)(
  'ended $kind producer bounds $failure delivery without advancing time',
  { tags: ['subprocess'] },
  async ({ kind, failure }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    const { receipts, launch } = kind === 'background' ? backgroundFixture(true) : workerFixture('', 100, false, true);
    launch.standalone!.deadlineMs = 100;
    vi.spyOn(receipts, 'launch').mockReturnValue(launch);
    const id = launch.launchId;
    fs.writeFileSync(receipts.artifact(id, 'stdout.log'), 'output');
    fs.writeFileSync(receipts.artifact(id, 'stderr.log'), 'diagnostic');
    if (kind === 'background') receipts.background(id, 'deadbeef');
    nativeRegistry().mockImplementation(() =>
      registryReply(JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'done' }])),
    );
    vi.mocked(childProcess.spawn).mockImplementation((_command, _args, settings) => {
      assert.ok(vi.mocked(childProcess.spawn).mock.calls.length <= 2);
      if (kind === 'background') fs.writeSync((settings!.stdio as number[])[1], Buffer.from('native'));
      const child = providerChild();
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    let blocked = failure === 'denied' || failure === 'transient';
    let aliasAttempts = 0;
    denyOpen(launch.standalone!.logAlias!, () => {
      if (failure === 'transient' && ++aliasAttempts > 2) blocked = false;
      return blocked;
    });
    let flushes = 0;
    interceptCaptures(receipts, (result) => {
      const flush = result.flushAlias;
      result.flushAlias = () => {
        if (++flushes > 12) throw new Error('Finite alias invocation bound.');
        if (failure === 'permanent-busy' || (failure === 'busy' && flushes === 2))
          throw new Error('Another process holds this dispatch write');
        return flush();
      };
    });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    const pending = produceStandaloneOutput(receipts, id);
    await vi.runAllTimersAsync();
    await pending;
    const owner = artifactJson(receipts, id, 'output-owner.json');
    const complete = failure === 'transient' || failure === 'busy';
    assert.equal(owner.state, complete ? 'finished' : 'unavailable');
    assert.ok(flushes <= 5, 'Delivery exceeded its finite retry allowance.');
    if (complete)
      assert.equal(
        fs.readFileSync(launch.standalone!.logAlias!, 'utf8'),
        kind === 'background' ? 'native' : 'outputdiagnostic',
      );
    assert.equal(fs.readFileSync(receipts.artifact(id, 'stdout.log'), 'utf8'), 'output');
    assert.equal(receipts.latest(id), null);
  },
);

test(
  'background interrupted completion publishes unavailable saved evidence after pending',
  { tags: ['subprocess'] },
  async () => {
    const { home } = fixture();
    const { receipts, launch, options } = backgroundFixture(false, {
      ...process.env,
      ARC_PROJECTS_ROOT: path.join(home, 'projects'),
    });
    const id = launch.launchId;
    receipts.background(id, 'deadbeef');
    observe(receipts, id, { sessionId: session });
    nativeRegistry().mockImplementation(() =>
      registryReply(JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'stopped' }])),
    );
    await superviseStandalone(receipts, id, true);
    const pending = receipts.latest(id)!;
    assert.equal(pending.outcome, 'interrupted');
    assert.equal(pending.availability, 'pending');
    transcript(options, [
      claudeUser('Review this folder.'),
      claudeAnswer('x'.repeat(8 * 1024 * 1024 + 1)),
      { type: 'user', timestamp: transcriptTime, message: { role: 'user', content: '[Request interrupted by user]' } },
    ]);
    for (let pass = 0; pass < 20 && receipts.latest(id)?.availability === 'pending'; pass++)
      await superviseStandalone(receipts, id, true);
    const final = receipts.latest(id)!;
    assert.equal(final.outcome, 'interrupted');
    assert.equal(final.availability, 'unavailable');
    assert.notEqual(final.eventId, pending.eventId);
    assert.equal(final.report, null);
    assert.ok(final.nativeEnding);
    await superviseStandalone(receipts, id, true);
    assert.equal(receipts.latest(id)?.eventId, final.eventId);
  },
);

function receiptsFixture() {
  const { home, args } = fixture();
  const options = parseRun(args).options;
  const receipts = new DispatchReceipts(home);
  const launch = admit(receipts, options);
  return { receipts, launch, options };
}
function workerFixture(
  extra = '',
  deadlineMs = 10_000,
  delayedMarker = false,
  explicitLog = false,
  { ownedCodexRoot = false }: { ownedCodexRoot?: boolean } = {},
) {
  const { receipts, options } = receiptsFixture();
  const script = path.join(options.cwd, 'fake-worker.cjs');
  const started = path.join(options.cwd, 'started');
  const release = path.join(options.cwd, 'release');
  const markerRelease = path.join(options.cwd, 'marker-release');
  if (!delayedMarker) fs.writeFileSync(markerRelease, 'ready');
  fs.writeFileSync(
    script,
    `const fs=require('node:fs');const path=require('node:path');
const marker=()=>{if(!fs.existsSync(${JSON.stringify(markerRelease)}))return;markerWatcher.close();if(!fs.existsSync(${JSON.stringify(started)}))fs.appendFileSync(${JSON.stringify(started)},String(process.pid)+'\\n');};
const markerWatcher=fs.watch(${JSON.stringify(options.cwd)},marker);marker();
process.stdin.resume();process.stdin.on('end',()=>{
const release=${JSON.stringify(release)};
const finish=()=>{if(!fs.existsSync(release))return;watcher?.close();${extra}
fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],'Report');
for(const row of [{type:'thread.started',thread_id:'${session}'},{type:'turn.started'},{type:'item.completed',item:{type:'agent_message',id:'item_1',text:'Report'}},{type:'turn.completed'}])console.log(JSON.stringify(row));
console.error('Final stderr');};
const watcher=fs.watch(path.dirname(release),finish);finish();});`,
  );
  const launch = admit(receipts, {
    ...options,
    command: process.execPath,
    args: [script],
    deadlineMs,
    ...(ownedCodexRoot ? { env: { ...options.env, ARC_CODEX_ROOT: path.join(options.cwd, 'sessions') } } : {}),
    ...(explicitLog ? { logAlias: path.join(options.cwd, 'worker-output.log') } : {}),
  });
  return { receipts, launch, options, script, started, release, markerRelease };
}
test('standalone policy and literal argv preserve directories across platforms', () => {
  const { home, args } = fixture();
  const extra = path.join(home, 'extra $() ` quoted');
  fs.mkdirSync(extra);
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    const parsed = parseRun(
      [...args, '--read-only', '--add-dir', extra, '--add-dir', home],
      { CODEX_BIN: 'owned-codex' },
      platform,
    );
    assert.equal(parsed.options.command, 'owned-codex');
    assert.deepEqual(parsed.options.args.slice(0, 5), ['exec', '-C', home, '-s', 'read-only']);
    assert.deepEqual(parsed.options.args.slice(-4), ['--add-dir', extra, '--add-dir', home]);
    assert.equal(parsed.policy?.readOnly, true);
  }
  const claude = parseRun([...withProvider(args, 'claude'), '--read-only']);
  assert.ok(claude.options.args.includes('-p'));
  assert.ok(claude.options.args.includes('--strict-mcp-config'));
});
test('standalone model selection resolves shorthands and preserves explicit IDs and provider boundaries', () => {
  const { home, args } = fixture();
  const env = { CODEX_BIN: 'owned-codex', CODEX_HOME: home };
  const aliases = {
    sol: 'gpt-6.2-sol',
    sol6: 'gpt-6-sol',
    terra: 'gpt-6.1-terra',
    luna: 'gpt-6-luna',
    luna6: 'gpt-6-luna',
    astra: 'gpt-6.3-astra',
  };
  const check = (input: string, expected: string) => {
    const parsed = parseRun(
      args.map((value, i) => (i === args.indexOf('--model') + 1 ? input : value)),
      env,
    );
    assert.equal(parsed.options.model, expected);
    assert.equal(parsed.options.args[parsed.options.args.indexOf('-m') + 1], expected);
    assert.equal(
      parsed.options.args[parsed.options.args.indexOf('-c', parsed.options.args.indexOf('-m')) + 1],
      'model_reasoning_effort=high',
    );
  };
  for (const [alias, model] of Object.entries(aliases)) check(alias, model);
  for (const model of [
    'gpt-6.3-astra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-sol',
    'gpt-6-sol',
    'gpt-6-astra',
    'gpt-6.1-terra',
    'gpt-5.6-terra',
    'gpt-5.6-sol-2026-09-01',
    'openai.gpt-6-astra',
    'custom.model',
    'constructor',
  ])
    check(model, model);
  fs.writeFileSync(
    path.join(home, 'config.toml'),
    '# model_provider = "amazon-bedrock"\nmodel_provider = "openai"\n[model_providers.custom]\nmodel_provider = "amazon-bedrock"\n',
  );
  check('sol', 'gpt-6.2-sol');
  fs.writeFileSync(
    path.join(home, 'config.toml'),
    "model_provider = 'amazon-bedrock' # selected\n[profiles.other]\nmodel_provider = 'openai'\n",
  );
  for (const [alias, model] of Object.entries(aliases)) check(alias, `openai.${model}`);
  check('gpt-5.6-sol-2026-09-01', 'openai.gpt-5.6-sol-2026-09-01');
  check('gpt-6.2-astra', 'openai.gpt-6.2-astra');
  check('gpt-6.1-sol', 'openai.gpt-6.1-sol');
  check('gpt-6-sol', 'openai.gpt-6-sol');
  check('gpt-6-astra', 'openai.gpt-6-astra');
  check('gpt-6.1-terra', 'openai.gpt-6.1-terra');
  check('gpt-5.6-terra', 'openai.gpt-5.6-terra');
  check('openai.gpt-6-astra', 'openai.gpt-6-astra');
  check('custom.model', 'custom.model');
  fs.writeFileSync(path.join(home, 'config.toml'), '[profiles.other]\nmodel_provider = "amazon-bedrock"\n');
  check('sol', 'gpt-6.2-sol');
  const claudeArgs = args.map((value, i) => (i === 0 ? 'claude' : i === args.indexOf('--model') + 1 ? 'haiku' : value));
  const claude = parseRun([...claudeArgs, '--read-only'], env);
  assert.equal(claude.options.model, 'claude-haiku-5-5');
  assert.equal(claude.options.args[claude.options.args.indexOf('--model') + 1], 'claude-haiku-5-5');
  assert.equal(claude.options.args[claude.options.args.indexOf('--permission-mode') + 1], 'auto');
});

test('arc run and its help accept every effort that the demo catalogs list', () => {
  const read = (file: string) =>
    JSON.parse(fs.readFileSync(new URL(`../../extension/scripts/demo-catalog/${file}`, import.meta.url), 'utf8'));
  const codex = read('codex-models.json').data as {
    hidden: boolean;
    id: string;
    supportedReasoningEfforts: { reasoningEffort: string }[];
  }[];
  const claude = read('claude-models.json').models as { value: string; supportedEffortLevels?: string[] }[];
  const listed = {
    codex: codex
      .filter((model) => !model.hidden)
      .flatMap((model) =>
        model.supportedReasoningEfforts.map(({ reasoningEffort }): [string, string] => [reasoningEffort, model.id]),
      ),
    claude: claude.flatMap((model) =>
      (model.supportedEffortLevels ?? []).map((effort): [string, string] => [effort, model.value]),
    ),
  };
  const { args } = fixture();
  for (const [provider, efforts] of Object.entries(listed)) {
    assert.ok(efforts.length, provider);
    const help = findCommand(['run', provider])!.help.flags.find(([flag]) => flag.startsWith('--effort'))![1];
    for (const [effort, model] of new Map(efforts)) {
      const failure = `${model} effort ${effort}. See docs/development.md, Adding or advancing a model.`;
      const request = withProvider(args, provider).map((value, i) =>
        i === args.indexOf('--effort') + 1 ? effort : value,
      );
      assert.doesNotThrow(() => parseRun(request, { CODEX_BIN: process.execPath }), `arc run refuses ${failure}`);
      assert.match(help, new RegExp(`(?<![a-z])${effort}(?![a-z])`), `--effort help lacks ${failure}`);
    }
  }
});

test('relative launch selectors use the launch roots for admission and retained execution', () => {
  const { home, args } = fixture();
  const caller = fs.mkdtempSync(path.join(process.cwd(), '.arc-selector-'));
  homes.push(caller);
  const selector = path.relative(process.cwd(), caller);
  const selected = path.resolve(home, selector);
  fs.mkdirSync(selected, { recursive: true });
  for (const [callerProvider, launchProvider, expected] of [
    ['openai', 'amazon-bedrock', 'openai.gpt-6.1-sol'],
    ['amazon-bedrock', 'openai', 'gpt-6.1-sol'],
  ]) {
    fs.writeFileSync(path.join(caller, 'config.toml'), `model_provider = "${callerProvider}"`);
    fs.writeFileSync(path.join(selected, 'config.toml'), `model_provider = "${launchProvider}"`);
    const parsed = parseRun(args, { CODEX_BIN: process.execPath, CODEX_HOME: selector });
    assert.equal(parsed.options.model, expected);
    assert.equal(parsed.options.env!.CODEX_HOME, selected);
    assert.equal(standaloneEnvironment(parsed.options).CODEX_HOME, selected);
  }
  fs.writeFileSync(path.join(caller, '.claude.json'), JSON.stringify({ mcpServers: { owned: { command: 'caller' } } }));
  fs.writeFileSync(
    path.join(selected, '.claude.json'),
    JSON.stringify({ mcpServers: { owned: { command: 'launch' } } }),
  );
  const parsed = parseRun([...withProvider(args, 'claude'), '--read-only', '--read-tool', 'mcp__owned__read'], {
    CLAUDE_BIN: process.execPath,
    CLAUDE_CONFIG_DIR: selector,
  });
  assert.equal(parsed.options.env!.CLAUDE_CONFIG_DIR, selected);
  assert.equal(standaloneEnvironment(parsed.options).CLAUDE_CONFIG_DIR, selected);
  assert.deepEqual(JSON.parse(parsed.options.args[parsed.options.args.indexOf('--mcp-config') + 1]), {
    mcpServers: { owned: { command: 'launch' } },
  });
});

test('absent Claude selection preserves default configuration and original transcript roots', () => {
  const { home, args } = fixture();
  vi.mocked(os.homedir).mockReturnValue(home);
  const custom = path.join(home, 'custom');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(custom);
  const config = (command: string) => JSON.stringify({ mcpServers: { owned: { command } } });
  fs.writeFileSync(path.join(home, '.claude.json'), config('default'));
  fs.writeFileSync(path.join(home, '.claude', '.claude.json'), config('transcript-directory'));
  fs.writeFileSync(path.join(custom, '.claude.json'), config('custom'));
  const claudeArgs = [...withProvider(args, 'claude'), '--read-only', '--read-tool', 'mcp__owned__read'];
  for (const explicit of [false, true]) {
    const parsed = parseRun(claudeArgs, {
      CLAUDE_BIN: process.execPath,
      HOME: home,
      USERPROFILE: home,
      ...(explicit ? { CLAUDE_CONFIG_DIR: custom } : {}),
    });
    const original = explicit ? custom : path.join(home, '.claude');
    const later = standaloneEnvironment(parsed.options, {
      HOME: 'foreign-home',
      USERPROFILE: 'foreign-profile',
      CLAUDE_CONFIG_DIR: 'foreign-claude',
      ARC_PROJECTS_ROOT: 'foreign-projects',
      ARC_SESSION_NONCE: 'a'.repeat(32),
      arc_session_nonce: 'b'.repeat(32),
    });
    assert.deepEqual(
      Object.keys(later).filter((key) => key.toUpperCase() === 'ARC_SESSION_NONCE'),
      [],
      'a standalone start cannot compact the session that started it',
    );
    assert.equal(later.CLAUDE_CONFIG_DIR, explicit ? custom : undefined);
    assert.equal(later.HOME, home);
    assert.equal(later.USERPROFILE, home);
    assert.equal(later.ARC_PROJECTS_ROOT, path.join(original, 'projects'));
    assert.deepEqual(JSON.parse(parsed.options.args[parsed.options.args.indexOf('--mcp-config') + 1]), {
      mcpServers: { owned: { command: explicit ? 'custom' : 'default' } },
    });
  }
});

test('oversized selected MCP settings refuse before launch reservation and provider execution', async () => {
  const { home, args } = fixture();
  const receipts = new DispatchReceipts(home);
  const report = path.join(home, 'report.md');
  const log = path.join(home, 'output.log');
  fs.writeFileSync(
    path.join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: { owned: { command: 'synthetic', args: ['x'.repeat(60 * 1024)] } },
    }),
  );
  await assert.rejects(
    runStandalone(
      [
        ...withProvider(args, 'claude'),
        '--read-only',
        '--read-tool',
        'mcp__owned__read',
        '--report-file',
        report,
        '--log',
        log,
      ],
      'unused-entry',
      {
        env: { CLAUDE_BIN: process.execPath, CLAUDE_CONFIG_DIR: home },
        receipts,
      },
    ),
    /launch settings are too large for one dispatch receipt/,
  );
  assert.deepEqual(fs.readdirSync(receipts.root), []);
  assert.equal(fs.existsSync(report), false);
  assert.equal(fs.existsSync(log), false);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test('complete serialized launch receipts enforce the byte boundary including selectors and escaping', () => {
  const { receipts, launch } = receiptsFixture();
  const limit = 48 * 1024;
  const input = {
    ...launch,
    alias: path.join(launch.standalone!.cwd, 'report.md'),
    standalone: {
      ...launch.standalone!,
      logAlias: path.join(launch.standalone!.cwd, 'output.log'),
      env: { ...launch.standalone!.env, HOME: 'quoted " home \\ newline\n' },
      args: [''],
    },
  };
  const measured = receipts.reserve(input);
  const base = Buffer.byteLength(JSON.stringify(measured));
  input.standalone.args = ['x'.repeat(limit - base)];
  const under = receipts.reserve(input);
  assert.equal(Buffer.byteLength(JSON.stringify(under)), limit);
  assert.deepEqual(receipts.launch(under.launchId), under);
  const before = fs.readdirSync(receipts.root).sort();
  input.standalone.args[0] += '\n';
  assert.throws(() => receipts.reserve(input), /launch settings are too large for one dispatch receipt/);
  assert.deepEqual(fs.readdirSync(receipts.root).sort(), before);
  assert.equal(fs.existsSync(input.alias), false);
  assert.equal(fs.existsSync(input.standalone.logAlias), false);
});

test.each(['claude', '/bin/sh'])(
  'large MCP observation retains %s identity and recovers original output',
  async (command) => {
    vi.useFakeTimers();
    const { home, args } = fixture();
    fs.writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { owned: { command: 'synthetic', args: ['x'.repeat(30 * 1024)] } },
      }),
    );
    const parsed = parseRun(
      [...withProvider(args, 'claude'), '--read-only', '--read-tool', 'mcp__owned__read'],
      { CLAUDE_BIN: command, CLAUDE_CONFIG_DIR: home },
      'linux',
    );
    const receipts = new DispatchReceipts(home);
    const launch = admit(
      receipts,
      { ...parsed.options, deadlineMs: 10 },
      { prompt: parsed.prompt, policy: parsed.policy, completion: 'manual' },
    );
    const child = providerChild({ pid: process.pid });
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    const native = {
      command,
      startedAt: 'original-linux-lifetime',
      commandLine: [command, ...parsed.options.args].join('\0') + '\0',
    };
    const pending = superviseStandalone(receipts, launch.launchId, false, undefined, {
      now: Date.now,
      identity: async () => native,
      yield: async () => {},
    }).then(
      () => null,
      (error) => error,
    );
    await vi.advanceTimersByTimeAsync(10);
    assert.equal(await pending, null, 'admitted MCP output must publish a readable native observation');
    const observed = receipts.observation(launch.launchId)!;
    const original = command === 'claude' ? observed.worker : observed.launcher;
    assert.ok(original);
    assert.equal(observed.worker === null, command !== 'claude');
    assert.equal(original.pid, process.pid);
    assert.equal(original.command, command);
    assert.equal(original.startedAt, native.startedAt);
    assert.equal(original.argsSha256, payloadSha256(JSON.stringify(parsed.options.args)));
    assert.equal(original.commandLineSha256, payloadSha256(native.commandLine));
    assert.ok(Buffer.byteLength(JSON.stringify(observed)) <= 48 * 1024);
    assert.deepEqual(receipts.launch(launch.launchId).standalone!.args, parsed.options.args);
    await superviseStandalone(receipts, launch.launchId, true, undefined, {
      now: Date.now,
      identity: async () => ({ ...native, startedAt: 'different-lifetime' }),
      yield: async () => {},
    });
    assert.equal(receipts.latest(launch.launchId)!.availability, 'pending');
    assert.equal(receipts.observation(launch.launchId)!.monitor, 'unavailable');
    fs.writeFileSync(
      receipts.artifact(launch.launchId, 'stdout.log'),
      claudeResult(parsed.options.sessionHint, 'Original report'),
    );
    await superviseStandalone(receipts, launch.launchId, true, undefined, {
      now: Date.now,
      identity: async () => ({ ...native, commandLine: 'same lifetime changed command' }),
      yield: async () => {},
    });
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.availability, 'available');
    assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Original report');
    assert.deepEqual(receipts.observation(launch.launchId)![command === 'claude' ? 'worker' : 'launcher'], original);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  },
);

test('unsupported process scalar refuses before reservation, aliases, and provider start', async () => {
  const { home, args } = fixture();
  const receipts = new DispatchReceipts(home);
  const report = path.join(home, 'report.md');
  const log = path.join(home, 'output.log');
  vi.mocked(childProcess.spawn).mockImplementation(() => {
    throw new Error('The unsupported launch reached supervisor start.');
  });
  await assert.rejects(
    runStandalone([...args, '--report-file', report, '--log', log], 'unused-entry', {
      env: { CODEX_BIN: 'x'.repeat(20 * 1024), CODEX_HOME: home },
      receipts,
    }),
    /launch identity or worker observation exceeds the dispatch status allowance/,
  );
  assert.deepEqual(fs.readdirSync(receipts.root), []);
  assert.equal(fs.existsSync(report), false);
  assert.equal(fs.existsSync(log), false);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test('standalone configured Windows shims retain their own package beside unrelated global installs', () => {
  const { home, args } = fixture();
  const appData = 'C:\\Unrelated Global';
  const bin = 'D:\\MiXeD Tools\\安装';
  for (const provider of ['claude', 'codex'] as const) {
    const parts = provider === 'claude' ? '@anthropic-ai\\claude-code\\cli.js' : '@openai\\codex\\bin\\codex.js';
    const selected = `${bin}\\node_modules\\${parts}`;
    const global = `${appData}\\npm\\node_modules\\${parts}`;
    const files = new Set([selected, global]);
    vi.spyOn(fs, 'existsSync').mockImplementation((file) => files.has(String(file)));
    const env = { APPDATA: appData, CODEX_HOME: home, [`${provider.toUpperCase()}_BIN`]: `${bin}\\${provider}.CmD` };
    const input = withProvider(args, provider);
    const parsed = parseRun(input, env, 'win32');
    assert.equal(parsed.options.command, process.execPath);
    assert.equal(parsed.options.args[0], selected);
    files.delete(selected);
    assert.throws(() => parseRun(input, env, 'win32'), /batch shim/);
    vi.restoreAllMocks();
  }
});

test('standalone launch argv preserves platform executables and explicit permission and effort choices', () => {
  const { home, args } = fixture();
  const cases = [
    { platform: 'win32', command: 'D:\\MiXeD Tools\\代理 $()` &.EXE' },
    { platform: 'darwin', command: '/Applications/MiXeD Tools/代理 $()` &' },
    { platform: 'linux', command: '/opt/MiXeD Tools/代理 $()` &' },
  ] as const;
  for (const { platform, command } of cases) {
    for (const permission of ['workspace-write', 'danger-full-access']) {
      const parsed = parseRun(
        [...args.map((v, i) => (i === args.indexOf('--effort') + 1 ? 'xhigh' : v)), '--permissions', permission],
        { CODEX_BIN: command, CODEX_HOME: home },
        platform,
      );
      assert.equal(parsed.options.command, command);
      assert.deepEqual(parsed.options.args, [
        'exec',
        '-C',
        home,
        '-s',
        permission,
        '--json',
        '-c',
        'approval_policy="never"',
        '-c',
        'approvals_reviewer="user"',
        '-m',
        'gpt-6.1-sol',
        '-c',
        'model_reasoning_effort=xhigh',
      ]);
    }
    const readonly = parseRun([...args, '--read-only'], { CODEX_BIN: command, CODEX_HOME: home }, platform);
    assert.deepEqual(readonly.options.args.slice(0, 10), [
      'exec',
      '-C',
      home,
      '-s',
      'read-only',
      '--json',
      '-c',
      'approval_policy="never"',
      '-c',
      'approvals_reviewer="user"',
    ]);
    const claudeArgs = args.map((v, i) =>
      i === 0 ? 'claude' : i === args.indexOf('--model') + 1 ? 'claude-opus-4-5-20251101' : v,
    );
    for (const permission of ['auto', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions', 'plan']) {
      const parsed = parseRun(
        [...claudeArgs, '--permissions', permission, '--cache-lifetime', '1h', '--add-dir', home],
        { CLAUDE_BIN: command },
        platform,
      );
      assert.equal(parsed.options.command, command);
      assert.equal(parsed.options.args[parsed.options.args.indexOf('--permission-mode') + 1], permission);
      assert.equal(parsed.options.args[parsed.options.args.indexOf('--model') + 1], 'claude-opus-4-5-20251101');
      assert.deepEqual(valuesAfter(parsed.options.args, '--add-dir'), [home]);
      assert.deepEqual(valuesAfter(parsed.options.args, '--settings'), [
        '{"env":{"CLAUDE_CODE_PROMPT_CACHE_TTL":"1h"}}',
      ]);
    }
    const readonlyClaude = parseRun([...claudeArgs, '--read-only'], { CLAUDE_BIN: command }, platform);
    assert.equal(readonlyClaude.options.args[readonlyClaude.options.args.indexOf('--permission-mode') + 1], 'dontAsk');
    assert.ok(readonlyClaude.options.args.includes('Bash(git -C * commit *)'));
    assert.ok(readonlyClaude.options.args.includes('Bash(git * --output*)'));
    assert.ok(readonlyClaude.options.args.includes('{"disableAllHooks":true}'));
    assert.equal(readonlyClaude.options.args[readonlyClaude.options.args.indexOf('--setting-sources') + 1], '');
  }
});

function instructionFixture() {
  const { home: created, args: input } = fixture();
  const home = fs.realpathSync.native(created);
  const args = input.map((value) => value.replace(created, home));
  const repo = path.join(home, 'RePo (old)');
  const cwd = path.join(repo, 'Sub');
  const extra = path.join(home, 'Extra [1]');
  const config = path.join(home, 'claude');
  for (const dir of [cwd, extra, config]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(repo, '.git'), 'gitdir: elsewhere\n');
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'Root rule.');
  const user = path.join(config, 'CLAUDE.md');
  fs.writeFileSync(user, 'User rule ✓.');
  const env = {
    CLAUDE_BIN: process.execPath,
    CODEX_BIN: process.execPath,
    CLAUDE_CONFIG_DIR: config,
    ARC_PROJECTS_ROOT: path.join(home, 'projects'),
    CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: 'inherited',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  };
  const base = args.map((value, index) => (index === args.indexOf('--cwd') + 1 ? cwd : value));
  const claude = [...withProvider(base, 'claude'), '--add-dir', extra, '--read-only'];
  return { home, repo, cwd, extra, user, env, claude, codex: [...base, '--read-only'] };
}
const valuesAfter = (args: string[], flag: string) =>
  args.flatMap((value, index) => (args[index - 1] === flag ? [value] : []));

test('instruction selection keeps Claude settings isolated in every mode', () => {
  const { repo, cwd, extra, user, env, claude } = instructionFixture();
  const loader = 'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD';
  for (const mode of ['none', 'project', 'user,project']) {
    const { options, env: launched } = parseRun([...claude, '--instructions', mode], env);
    assert.deepEqual(valuesAfter(options.args, '--setting-sources'), ['']);
    assert.ok(options.args.includes('--strict-mcp-config'));
    const settings = JSON.parse(valuesAfter(options.args, '--settings')[0]);
    assert.equal(settings.disableAllHooks, true);
    const none = mode === 'none';
    assert.deepEqual(valuesAfter(options.args, '--add-dir'), none ? [extra] : [repo, cwd, extra]);
    assert.deepEqual(valuesAfter(options.args, '--append-system-prompt-file'), mode === 'user,project' ? [user] : []);
    assert.equal(launched[loader], none ? undefined : '1');
    assert.equal(launched.CLAUDE_CODE_DISABLE_CLAUDE_MDS, none ? '1' : undefined);
    if (none) assert.equal(settings.claudeMdExcludes, undefined);
    else {
      const slashed = extra.replaceAll('\\', '/').replace('[1]', '?1?');
      assert.ok(settings.claudeMdExcludes.includes(user.replaceAll('\\', '/')), 'the user file is no project file');
      for (const file of ['CLAUDE.md', '.claude/CLAUDE.md', '.claude/rules/**'])
        assert.ok(settings.claudeMdExcludes.includes(`${slashed}/${file}`), file);
      assert.ok(!settings.claudeMdExcludes.some((file: string) => file.includes('RePo')));
    }
  }
});

test('a linked launch directory selects the repository of its target', () => {
  const { home, repo, cwd, env, claude } = instructionFixture();
  const link = path.join(home, 'linked');
  fs.symlinkSync(cwd, link, 'junction');
  const args = claude.map((value) => (value === cwd ? link : value));
  const { options } = parseRun([...args, '--instructions', 'project'], env);
  assert.equal(options.cwd, link);
  assert.deepEqual(valuesAfter(options.args, '--add-dir').slice(0, 2), [repo, cwd]);
});

test('an empty Claude configuration directory selects the user file of the home directory', () => {
  const { home, cwd, env, claude } = instructionFixture();
  fs.mkdirSync(path.join(home, '.claude'));
  const user = path.join(home, '.claude', 'CLAUDE.md');
  fs.writeFileSync(user, 'Home rule.');
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), 'Folder rule.');
  const { options } = parseRun([...claude, '--instructions', 'user,project'], {
    ...env,
    CLAUDE_CONFIG_DIR: '',
    HOME: home,
    USERPROFILE: home,
  });
  assert.deepEqual(valuesAfter(options.args, '--append-system-prompt-file'), [user]);
});

test('an omitted instruction selection leaves read-only launches unchanged', () => {
  const { extra, env, claude, codex } = instructionFixture();
  const parsed = parseRun(claude, env);
  assert.equal(parsed.instructions, null);
  assert.deepEqual(valuesAfter(parsed.options.args, '--settings'), ['{"disableAllHooks":true}']);
  assert.deepEqual(valuesAfter(parsed.options.args, '--add-dir'), [extra]);
  assert.equal(parsed.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, 'inherited');
  assert.equal(parsed.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
  assert.deepEqual(
    parseRun([...codex, '--name', 'seat', '--instructions', 'user,project'], env).options,
    parseRun([...codex, '--name', 'seat'], env).options,
  );
});

test('instruction selection refuses unsupported launches', () => {
  const { env, claude, codex } = instructionFixture();
  const writable = claude.filter((value) => value !== '--read-only');
  for (const [args, mode, message] of [
    [claude, 'user', 'Choose --instructions none, project, or user,project.'],
    [writable, 'project', '--instructions requires --read-only.'],
    [codex, 'none', 'Codex launches support only --instructions user,project.'],
    [codex, 'project', 'Codex launches support only --instructions user,project.'],
  ] as const)
    assert.throws(() => parseRun([...args, '--instructions', mode], env), { message });
});

test.each(['recorded', 'empty', 'unrecorded', 'ended', 'ended early', 'malformed', 'malformed none'] as const)(
  'launch JSON reports the instruction files Claude loaded with a %s list',
  async (state) => {
    const { home, repo, user, env, claude } = instructionFixture();
    const receipts = new DispatchReceipts(home);
    const reserved = vi.spyOn(receipts, 'reserve');
    const child = new ChildProcess();
    vi.spyOn(child, 'unref').mockImplementation(() => {});
    const loaded = path.join(repo, 'CLAUDE.md');
    const memory = path.join(home, 'MEMORY.md');
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      const launch = reserved.mock.results.at(-1)!.value;
      const { cwd, sessionHint } = launch.standalone;
      const file = path.join(env.ARC_PROJECTS_ROOT, projectSlug(cwd), `${sessionHint}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const files = [
        { type: 'Project', path: loaded, content: 'Root rule ✓.' },
        { type: 'AutoMem', path: memory, content: 'Memory.' },
      ];
      const rows = [
        { type: 'user' },
        ...(state === 'recorded' || state === 'ended' ? [{ attachment: { type: 'instructions', files } }] : []),
        ...(state.startsWith('malformed') ? [{ attachment: { type: 'instructions' } }] : []),
        ...(state.startsWith('ended') ? [] : [{ attachment: { type: 'prompt_snapshot' } }]),
      ];
      fs.writeFileSync(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
      if (state.startsWith('ended')) publishAvailable(receipts, launch.launchId, 'failed', 'Stopped.');
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
    const mode = state === 'empty' || state === 'malformed none' ? 'none' : 'user,project';
    const result = JSON.parse(await runStandalone([...claude, '--instructions', mode], 'arc.cjs', { receipts, env }));
    assert.equal(result.state, 'starting');
    assert.deepEqual(result.instructions, {
      mode,
      files:
        state === 'recorded' || state === 'ended'
          ? [
              { scope: 'user', path: user, bytes: Buffer.byteLength('User rule ✓.') },
              { scope: 'project', path: loaded, bytes: Buffer.byteLength('Root rule ✓.') },
              { scope: 'memory', path: memory, bytes: 7 },
            ]
          : state === 'empty'
            ? []
            : null,
    });
  },
);

// A Claude launch whose transcript records no instruction list, so the reported files come from Arc's selection.
async function unlistedLaunch(args: string[], env: NodeJS.ProcessEnv, home: string) {
  const receipts = new DispatchReceipts(home);
  const reserved = vi.spyOn(receipts, 'reserve');
  const child = new ChildProcess();
  vi.spyOn(child, 'unref').mockImplementation(() => {});
  vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
    const { cwd, sessionHint } = reserved.mock.results.at(-1)!.value.standalone!;
    const file = path.join(env.ARC_PROJECTS_ROOT as string, projectSlug(cwd), `${sessionHint}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ attachment: { type: 'prompt_snapshot' } })}\n`);
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  const result = JSON.parse(await runStandalone(args, 'arc.cjs', { receipts, env }));
  const launch: DispatchLaunch = reserved.mock.results.at(-1)!.value;
  return { result, launch, receipts, args: launch.standalone!.args };
}
function agentsFixture() {
  const fixture = instructionFixture();
  fs.rmSync(path.join(fixture.repo, 'CLAUDE.md'));
  const rootAgents = path.join(fixture.repo, 'AGENTS.md');
  const folderAgents = path.join(fixture.cwd, 'AGENTS.md');
  return { ...fixture, rootAgents, folderAgents };
}
const agentsPart = (file: string, text: string) => `Contents of ${file}:\n\n${text}`;
const withoutSessionId = (args: string[]) => args.filter((_, index) => args[index - 1] !== '--session-id');

test('a read-only Claude launch receives the AGENTS.md of each directory from the repository root to the launch directory', async () => {
  const { home, rootAgents, folderAgents, env, claude } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents ✓.');
  fs.writeFileSync(folderAgents, 'Folder agents.');
  const { result, launch, receipts, args } = await unlistedLaunch([...claude, '--instructions', 'project'], env, home);
  const joined = receipts.artifact(launch.launchId, 'instructions.md');
  assert.deepEqual(valuesAfter(args, '--append-system-prompt-file'), [joined]);
  assert.equal(
    fs.readFileSync(joined, 'utf8'),
    `${agentsPart(rootAgents, 'Root agents ✓.')}\n\n${agentsPart(folderAgents, 'Folder agents.')}`,
  );
  assert.ok(!fs.readFileSync(path.join(path.dirname(joined), 'receipt.json'), 'utf8').includes('Root agents'));
  assert.deepEqual(result.instructions, {
    mode: 'project',
    files: [
      { scope: 'project', path: rootAgents, bytes: Buffer.byteLength('Root agents ✓.') },
      { scope: 'project', path: folderAgents, bytes: Buffer.byteLength('Folder agents.') },
    ],
  });
});

test('a single AGENTS.md passes by its own path without a joined file', async () => {
  const { home, rootAgents, env, claude } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents.');
  const { result, launch, receipts, args } = await unlistedLaunch([...claude, '--instructions', 'project'], env, home);
  assert.deepEqual(valuesAfter(args, '--append-system-prompt-file'), [rootAgents]);
  assert.equal(fs.existsSync(receipts.artifact(launch.launchId, 'instructions.md')), false);
  assert.deepEqual(result.instructions.files, [{ scope: 'project', path: rootAgents, bytes: 12 }]);
});

test('user and project instructions join the user file first and then each AGENTS.md', async () => {
  const { home, user, rootAgents, folderAgents, env, claude } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents.');
  fs.writeFileSync(folderAgents, 'Folder agents.');
  const { result, launch, receipts, args } = await unlistedLaunch(
    [...claude, '--instructions', 'user,project'],
    env,
    home,
  );
  const joined = receipts.artifact(launch.launchId, 'instructions.md');
  assert.deepEqual(valuesAfter(args, '--append-system-prompt-file'), [joined]);
  assert.equal(
    fs.readFileSync(joined, 'utf8'),
    [
      agentsPart(user, 'User rule ✓.'),
      agentsPart(rootAgents, 'Root agents.'),
      agentsPart(folderAgents, 'Folder agents.'),
    ].join('\n\n'),
  );
  assert.deepEqual(
    result.instructions.files.map((file: { scope: string; path: string }) => [file.scope, file.path]),
    [
      ['user', user],
      ['project', rootAgents],
      ['project', folderAgents],
    ],
  );
});

test.each(['Sub/CLAUDE.md', '.claude/CLAUDE.md'] as const)(
  'a project %s leaves the launch arguments as they are without AGENTS.md',
  async (layout) => {
    const { home, repo, cwd, rootAgents, folderAgents, env, claude } = agentsFixture();
    if (layout === 'Sub/CLAUDE.md') fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), 'Folder rule.');
    else {
      fs.mkdirSync(path.join(repo, '.claude'));
      fs.writeFileSync(path.join(repo, '.claude', 'CLAUDE.md'), 'Root rule.');
    }
    for (const mode of ['project', 'user,project']) {
      fs.writeFileSync(rootAgents, 'Root agents.');
      fs.writeFileSync(folderAgents, 'Folder agents.');
      const withAgents = await unlistedLaunch([...claude, '--instructions', mode], env, home);
      fs.rmSync(rootAgents);
      fs.rmSync(folderAgents);
      const without = await unlistedLaunch([...claude, '--instructions', mode], env, home);
      assert.deepEqual(withoutSessionId(withAgents.args), withoutSessionId(without.args), mode);
      // A missing list with a project CLAUDE.md leaves the loaded files unknown.
      assert.equal(without.result.instructions.files, null, mode);
    }
  },
);

function homeRepositoryFixture() {
  const fixture = agentsFixture();
  fs.rmSync(path.join(fixture.repo, '.git'));
  fs.writeFileSync(path.join(fixture.home, '.git'), 'gitdir: elsewhere\n');
  fs.mkdirSync(path.join(fixture.home, '.claude'));
  const user = path.join(fixture.home, '.claude', 'CLAUDE.md');
  fs.writeFileSync(user, 'Home rule.');
  const env = { ...fixture.env, CLAUDE_CONFIG_DIR: '', HOME: fixture.home, USERPROFILE: fixture.home };
  return { ...fixture, user, env };
}

test('a repository rooted at the home directory receives AGENTS.md beside the user file', () => {
  const { user, folderAgents, env, claude } = homeRepositoryFixture();
  fs.writeFileSync(folderAgents, 'Folder agents.');
  const project = parseRun([...claude, '--instructions', 'project'], env);
  assert.deepEqual(valuesAfter(project.options.args, '--append-system-prompt-file'), [folderAgents]);
  assert.equal(project.joinedInstructions, null);
  const both = parseRun([...claude, '--instructions', 'user,project'], env);
  assert.deepEqual(valuesAfter(both.options.args, '--append-system-prompt-file'), []);
  assert.equal(
    both.joinedInstructions,
    `${agentsPart(user, 'Home rule.')}\n\n${agentsPart(folderAgents, 'Folder agents.')}`,
  );
});

test('an AGENTS.md that is a hard link to the user file is not read', () => {
  const { home, user, env, claude } = homeRepositoryFixture();
  fs.linkSync(user, path.join(home, 'AGENTS.md'));
  for (const mode of ['project', 'user,project']) {
    const parsed = parseRun([...claude, '--instructions', mode], env);
    assert.deepEqual(parsed.instructions!.claude!.agents, [], mode);
    assert.deepEqual(valuesAfter(parsed.options.args, '--append-system-prompt-file'), mode === 'project' ? [] : [user]);
    assert.equal(parsed.joinedInstructions, null, mode);
  }
});
// Gives each named path an inode on device 7, so the files compare by these numbers alone.
async function injectInodes(inodes: Map<string, bigint>) {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(fs.statSync).mockImplementation(((file: fs.PathLike, options?: fs.StatSyncOptions) => {
    const stat = actual.statSync(file, options);
    const ino = inodes.get(String(file));
    if (ino === undefined || !stat) return stat;
    return Object.assign(stat, options?.bigint ? { dev: 7n, ino } : { dev: 7, ino: Number(ino) });
  }) as typeof fs.statSync);
}

test('an AGENTS.md whose inode differs from the user file only past number precision loads', async () => {
  const { user, cwd, rootAgents, env } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents.');
  const [userInode, agentsInode] = [2n ** 60n, 2n ** 60n + 1n];
  assert.equal(Number(userInode), Number(agentsInode));
  await injectInodes(
    new Map([
      [user, userInode],
      [rootAgents, agentsInode],
    ]),
  );
  const selected = claudeInstructions('user,project', cwd, [], env.CLAUDE_CONFIG_DIR);
  assert.deepEqual(
    selected.agents.map((file) => file.path),
    [rootAgents],
  );
});

test('a hard-linked AGENTS.md stays out when a later lookup of the user file fails', async () => {
  const { home, user, cwd } = homeRepositoryFixture();
  fs.linkSync(user, path.join(home, 'AGENTS.md'));
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  let lookups = 0;
  vi.mocked(fs.statSync).mockImplementation(((file: fs.PathLike, options?: fs.StatSyncOptions) => {
    if (String(file) === user && lookups++ > 0) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    return actual.statSync(file, options);
  }) as typeof fs.statSync);
  const selected = claudeInstructions('user,project', cwd, [], path.dirname(user));
  assert.equal(selected.userFile?.path, user);
  assert.deepEqual(selected.agents, []);
});

test.each(['plain', 'linked'] as const)(
  'a repository rooted at the home directory keeps AGENTS.md when a second real-path lookup of the user file fails, with a %s config folder',
  (spelling) => {
    const { home, user, cwd, folderAgents } = homeRepositoryFixture();
    fs.writeFileSync(folderAgents, 'Folder agents.');
    let configDir = path.dirname(user);
    if (spelling === 'linked') {
      configDir = path.join(home, 'linked config');
      fs.symlinkSync(path.dirname(user), configDir, 'junction');
    }
    const spellings = new Set([user, path.join(configDir, 'CLAUDE.md')]);
    const real = fs.realpathSync.native;
    let lookups = 0;
    vi.spyOn(fs.realpathSync, 'native').mockImplementation(((file: fs.PathLike, ...rest: never[]) => {
      if (spellings.has(String(file)) && lookups++ === 1)
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return Reflect.apply(real, fs.realpathSync, [file, ...rest]);
    }) as typeof fs.realpathSync.native);
    for (const mode of ['project', 'user,project'] as const) {
      lookups = 0;
      const selected = claudeInstructions(mode, cwd, [], configDir);
      assert.deepEqual(
        selected.agents.map((file) => file.path),
        [folderAgents],
        mode,
      );
    }
  },
);

test.each(['CLAUDE.md', '.claude/CLAUDE.md'] as const)(
  'a directory named %s in the launch directory leaves AGENTS.md loading',
  (name) => {
    const { cwd, rootAgents, env, claude } = agentsFixture();
    fs.writeFileSync(rootAgents, 'Root agents.');
    fs.mkdirSync(path.join(cwd, name), { recursive: true });
    const parsed = parseRun([...claude, '--instructions', 'project'], env);
    assert.deepEqual(valuesAfter(parsed.options.args, '--append-system-prompt-file'), [rootAgents]);
  },
);

test('a user file that fails to read after selection refuses the launch before its reservation', async () => {
  const { home, user, rootAgents, env, claude } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents.');
  const receipts = new DispatchReceipts(home);
  const reserved = vi.spyOn(receipts, 'reserve');
  const read = fs.readFileSync;
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: never[]) => {
    if (file === user) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return read(file, ...rest);
  }) as typeof fs.readFileSync);
  await assert.rejects(runStandalone([...claude, '--instructions', 'user,project'], 'arc.cjs', { receipts, env }), {
    message: `The user instruction file is unreadable: ${user}`,
  });
  assert.equal(reserved.mock.calls.length, 0);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test('an AGENTS.md that fails to read is skipped and the others load', () => {
  const { rootAgents, folderAgents, env, claude } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents.');
  fs.writeFileSync(folderAgents, 'Folder agents.');
  const read = fs.readFileSync;
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: never[]) => {
    if (file === rootAgents) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    return read(file, ...rest);
  }) as typeof fs.readFileSync);
  const parsed = parseRun([...claude, '--instructions', 'project'], env);
  assert.deepEqual(valuesAfter(parsed.options.args, '--append-system-prompt-file'), [folderAgents]);
  assert.deepEqual(
    parsed.instructions!.claude!.agents.map((file) => file.path),
    [folderAgents],
  );
});

test('a directory, an empty file and added directories give no AGENTS.md, and the launch proceeds', () => {
  const { repo, extra, rootAgents, folderAgents, env, claude } = agentsFixture();
  const inside = path.join(repo, 'Other');
  fs.mkdirSync(inside);
  fs.mkdirSync(folderAgents);
  fs.writeFileSync(rootAgents, '');
  fs.writeFileSync(path.join(extra, 'AGENTS.md'), 'Extra agents.');
  fs.writeFileSync(path.join(inside, 'AGENTS.md'), 'Other agents.');
  const read = fs.readFileSync;
  const reads: string[] = [];
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: never[]) => {
    reads.push(String(file));
    return read(file, ...rest);
  }) as typeof fs.readFileSync);
  for (const mode of ['none', 'project']) {
    const parsed = parseRun([...claude, '--add-dir', inside, '--instructions', mode], env);
    assert.deepEqual(parsed.instructions!.claude!.agents, [], mode);
    assert.deepEqual(valuesAfter(parsed.options.args, '--append-system-prompt-file'), [], mode);
    assert.equal(parsed.joinedInstructions, null, mode);
  }
  assert.ok(!reads.includes(folderAgents), 'Arc never reads the directory named AGENTS.md');
});

test('instructions none passes no AGENTS.md', () => {
  const { rootAgents, folderAgents, env, claude } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents.');
  fs.writeFileSync(folderAgents, 'Folder agents.');
  const parsed = parseRun([...claude, '--instructions', 'none'], env);
  assert.deepEqual(valuesAfter(parsed.options.args, '--append-system-prompt-file'), []);
  assert.equal(parsed.joinedInstructions, null);
});

test('an AGENTS.md linked to a file outside the repository is not read', () => {
  const { extra, rootAgents, env, claude } = agentsFixture();
  const outside = path.join(extra, 'outside.md');
  fs.writeFileSync(outside, 'Outside agents.');
  try {
    fs.symlinkSync(outside, rootAgents, 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    // A host that refuses file links gets a file whose real path resolves outside the repository.
    fs.writeFileSync(rootAgents, 'Outside agents.');
    const real = fs.realpathSync.native;
    vi.spyOn(fs.realpathSync, 'native').mockImplementation(((file: fs.PathLike) =>
      file === rootAgents ? outside : real(file)) as typeof fs.realpathSync.native);
  }
  const parsed = parseRun([...claude, '--instructions', 'project'], env);
  assert.deepEqual(parsed.instructions!.claude!.agents, []);
  assert.deepEqual(valuesAfter(parsed.options.args, '--append-system-prompt-file'), []);
});

// Resolves each path under the fixture by the case rule of the simulated platform, so every host gives one result.
async function caseMapped(root: string, platform: NodeJS.Platform) {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  const insensitive = platform !== 'linux';
  const unmapped: string[] = [];
  const map = (file: fs.PathLike | fs.PathOrFileDescriptor) => {
    const relative = path.relative(root, String(file));
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      unmapped.push(String(file));
      return String(file);
    }
    let current = root;
    for (const part of relative.split(path.sep).filter(Boolean)) {
      const name = actual
        .readdirSync(current)
        .find((entry) => (insensitive ? entry.toLowerCase() === part.toLowerCase() : entry === part));
      if (name === undefined) throw Object.assign(new Error(`ENOENT: ${String(file)}`), { code: 'ENOENT' });
      current = path.join(current, name);
    }
    return current;
  };
  vi.mocked(fs.statSync).mockImplementation(((file: fs.PathLike, options?: fs.StatSyncOptions) =>
    actual.statSync(map(file), options)) as typeof fs.statSync);
  const real = actual.realpathSync.native;
  vi.spyOn(fs.realpathSync, 'native').mockImplementation(((file: fs.PathLike) =>
    real(map(file))) as typeof fs.realpathSync.native);
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) =>
    actual.readFileSync(map(file), options)) as typeof fs.readFileSync);
  return unmapped;
}

test.each([
  ['win32', true],
  ['darwin', true],
  ['linux', false],
] as const)('a lowercase agents.md on %s loads: %s', async (platform, loads) => {
  const { home, cwd, env } = agentsFixture();
  fs.writeFileSync(path.join(cwd, 'agents.md'), 'Folder agents.');
  const unmapped = await caseMapped(home, platform);
  const selected = claudeInstructions('project', cwd, [], env.CLAUDE_CONFIG_DIR);
  assert.deepEqual(
    selected.agents,
    loads ? [{ scope: 'project', path: path.join(cwd, 'agents.md'), bytes: 14, text: 'Folder agents.' }] : [],
  );
  assert.deepEqual(unmapped, []);
});

test('a joined instruction file that fails to write refuses the launch and leaves no launch record', async () => {
  const { home, rootAgents, folderAgents, env, claude } = agentsFixture();
  fs.writeFileSync(rootAgents, 'Root agents.');
  fs.writeFileSync(folderAgents, 'Folder agents.');
  const receipts = new DispatchReceipts(home);
  const open = fs.openSync;
  const write = fs.writeFileSync;
  const opened = new Set<number>();
  vi.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    const fd = open(file, flags, mode);
    if (String(file).endsWith('instructions.md')) opened.add(fd);
    return fd;
  }) as typeof fs.openSync);
  vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string, options: never) => {
    if (typeof file !== 'number' || !opened.has(file)) return write(file, data, options);
    write(file, data.slice(0, 5), options);
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  }) as typeof fs.writeFileSync);
  await assert.rejects(runStandalone([...claude, '--instructions', 'project'], 'arc.cjs', { receipts, env }), {
    code: 'ENOSPC',
  });
  const [folder, ...others] = fs.readdirSync(receipts.root);
  assert.deepEqual(others, [], 'no anchor or receipt names the launch');
  assert.deepEqual(fs.readdirSync(path.join(receipts.root, folder)), []);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test('standalone configured Codex npm shims retain native package environment', () => {
  const { home, args } = fixture();
  const bin = 'D:\\MiXeD Tools\\npm';
  const root = `${bin}\\node_modules\\@openai\\codex`;
  const script = `${root}\\bin\\codex.js`;
  const binary = `${root}\\node_modules\\@openai\\codex-win32-${process.arch}\\vendor\\${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc\\bin\\codex.exe`;
  vi.spyOn(fs, 'existsSync').mockImplementation((file) => [script, binary].includes(String(file)));
  const parsed = parseRun(args, { CODEX_BIN: `${bin}\\codex.BaT`, CODEX_HOME: home }, 'win32');
  if (process.arch === 'arm64' || process.arch === 'x64') {
    assert.equal(parsed.options.command, binary);
    assert.equal(parsed.env.CODEX_MANAGED_PACKAGE_ROOT, root);
    assert.equal(parsed.env.CODEX_MANAGED_BY_NPM, '1');
    assert.equal(parsed.options.args[0], 'exec');
  } else {
    assert.equal(parsed.options.command, process.execPath);
    assert.equal(parsed.options.args[0], script);
  }
});

test('standalone Windows configured shell scripts use explicit Bash with literal argv', () => {
  const { home, args } = fixture();
  const script = path.join(home, 'MiXeD shell 代理 $()`');
  fs.writeFileSync(script, '#!/usr/bin/env bash\n');
  const parsed = parseRun(
    args,
    { CODEX_BIN: script, CODEX_HOME: home, DISPATCH_CLI_BASH: 'D:\\Git Tools\\bin\\bash.exe' },
    'win32',
  );
  assert.equal(parsed.options.command, 'D:\\Git Tools\\bin\\bash.exe');
  assert.equal(parsed.options.args[0], path.resolve(script).replaceAll('\\', '/'));
  assert.equal(parsed.options.args[1], 'exec');
  assert.equal(parseRun(args, { CODEX_BIN: script, CODEX_HOME: home }, 'linux').options.command, script);
  assert.equal(parseRun(args, { CODEX_BIN: script, CODEX_HOME: home }, 'darwin').options.command, script);
});

test('standalone delegated Claude cache defaults preserve caller overrides and reader defaults', () => {
  const { args } = fixture();
  const input = withProvider(args, 'claude');
  const inherited = {
    CLAUDE_BIN: 'owned-claude',
    CODEX_THREAD_ID: session,
    ARC_WINDOW: 'old-window',
    ARC_EDITOR_EXECUTABLE: 'old-editor',
    ARC_SESSION_NONCE: 'a'.repeat(32),
    Arc_Session_Nonce: 'b'.repeat(32),
  };
  const cases = [
    [['--agent-run'], {}, '5m'],
    [[], {}, null],
    [['--agent-run=false'], {}, null],
    [[], { CLAUDE_CODE_PROMPT_CACHE_TTL: '1h' }, '1h'],
    [['--agent-run'], { CLAUDE_CODE_PROMPT_CACHE_TTL: '1h' }, '1h'],
    [['--agent-run'], { claude_code_prompt_cache_ttl: '1h' }, '1h'],
    [['--agent-run'], { claude_code_prompt_cache_ttl: '10m' }, '10m'],
  ] as const;
  for (const readOnly of [false, true]) {
    const selected = readOnly ? [...input, '--read-only'] : input;
    assert.deepEqual(
      Object.keys(parseRun(selected, inherited).env).filter((key) => key.toUpperCase() === 'ARC_SESSION_NONCE'),
      [],
      'a standalone worker cannot compact the session that started it',
    );
    for (const [flags, cacheEnv, lifetime] of cases) {
      const { env, options } = parseRun([...selected, ...flags], { ...inherited, ...cacheEnv });
      const cacheKey = Object.keys(cacheEnv)[0] ?? 'CLAUDE_CODE_PROMPT_CACHE_TTL';
      assert.equal(env[cacheKey], lifetime ?? undefined);
      assert.equal(env.CODEX_THREAD_ID, undefined);
      assert.equal(env.ARC_WINDOW, undefined);
      assert.equal(env.ARC_EDITOR_EXECUTABLE, undefined);
      assert.equal(options.env!.CLAUDE_CODE_PROMPT_CACHE_TTL, lifetime);
      const settings = valuesAfter(options.args, '--settings').map((value) => JSON.parse(value));
      if (readOnly) {
        assert.deepEqual(settings, [{ disableAllHooks: true }]);
      } else if (lifetime === '5m' || lifetime === '1h') {
        const background = options.args.indexOf('--bg');
        assert.ok(background >= 0 && options.args.indexOf('--settings') > background);
        assert.deepEqual(settings, [{ env: { CLAUDE_CODE_PROMPT_CACHE_TTL: lifetime } }]);
      } else {
        assert.ok(!options.args.includes('--settings'));
      }
    }
  }
});

test('standalone cache lifetime sets 5m or 1h for any Claude ownership and refuses other values and Codex', () => {
  const { args } = fixture();
  const input = withProvider(args, 'claude');
  const inherited = { CLAUDE_BIN: 'owned-claude' };
  for (const lifetime of ['5m', '1h'])
    for (const ownership of [[], ['--agent-run'], ['--agent-run=false']]) {
      const parsed = parseRun([...input, ...ownership, '--cache-lifetime', lifetime], {
        ...inherited,
        claude_code_prompt_cache_ttl: lifetime === '5m' ? '1h' : '5m',
      });
      assert.equal(parsed.env.CLAUDE_CODE_PROMPT_CACHE_TTL, lifetime);
      assert.equal(parsed.env.claude_code_prompt_cache_ttl, undefined);
      assert.equal(parsed.options.env!.CLAUDE_CODE_PROMPT_CACHE_TTL, lifetime);
      const argv = parsed.options.args;
      const background = argv.indexOf('--bg');
      assert.ok(background >= 0 && argv.indexOf('--settings') > background);
      assert.deepEqual(
        valuesAfter(argv, '--settings').map((value) => JSON.parse(value)),
        [{ env: { CLAUDE_CODE_PROMPT_CACHE_TTL: lifetime } }],
      );
    }
  for (const value of ['30m', '1H', ''])
    assert.throws(
      () => parseRun([...input, '--cache-lifetime', value], inherited),
      /^Error: Choose --cache-lifetime 5m or 1h\.$/,
    );
  assert.throws(
    () => parseRun([...input, '--cache-lifetime', '1h', '--cache-lifetime', '5m'], inherited),
    /Repeated argument: --cache-lifetime/,
  );
  assert.throws(
    () => parseRun([...withProvider(args, 'codex'), '--cache-lifetime', '1h'], inherited),
    /--cache-lifetime applies only to Claude launches\./,
  );
});

test('unsupported completion, widened policy, worktree flags and malformed UTF-8 refuse admission', () => {
  const { args, prompt } = fixture();
  for (const tail of [
    ['--completion', 'callback'],
    ['--notify-thread', session],
    ['--worktree'],
    ['--read-only', '--permissions', 'danger-full-access'],
    ['--agent-run', '--agent-run=false'],
  ])
    assert.throws(() => parseRun([...args, ...tail]));
  fs.writeFileSync(prompt, Buffer.from([0xc3, 0x28]));
  assert.throws(() => parseRun(args));
  fs.writeFileSync(prompt, ' \n');
  assert.throws(() => parseRun(args));
});
test('process exit never substitutes for final native evidence and reports must agree', () => {
  assert.equal(frames().finish(0, null, 'Report').outcome, 'unknown');
  const frame = frames();
  frame.line('{"type":"turn.completed"}');
  assert.equal(frame.finish(0, null, 'Report').outcome, 'succeeded');
  assert.equal(frame.finish(1, null, 'Report').outcome, 'unknown');
  assert.equal(frame.finish(0, null, 'Other').availability, 'unavailable');
  assert.equal(frame.finish(0, null, null).availability, 'unavailable');
  frame.line('{"type":"thread.started","thread_id":"bbbbbbbb-1111-2222-3333-444444444444"}');
  assert.equal(frame.finish(0, null).outcome, 'unknown');
});
test('Claude print requires the launched identity and preserves provider failure', () => {
  const final = { type: 'result', subtype: 'success', is_error: false, session_id: session, result: 'Final' };
  const frame = new StandaloneFrames('claude', session);
  frame.line(JSON.stringify(final));
  assert.equal(frame.finish(0, null).text, 'Final');
  const stale = new StandaloneFrames('claude', 'bbbbbbbb-1111-2222-3333-444444444444');
  stale.line(JSON.stringify(final));
  assert.equal(stale.finish(0, null).availability, 'pending');
  const failure = new StandaloneFrames('claude', session);
  failure.line(JSON.stringify({ ...final, subtype: 'error_during_execution', is_error: true }));
  assert.equal(failure.finish(1, null).outcome, 'failed');
});
test('the list of blocked calls changes no other part of a Claude ending, in any form', () => {
  const ended = (permission_denials?: unknown, over: object = {}, code = 0) => {
    const frame = new StandaloneFrames('claude', session);
    frame.line(JSON.stringify({ ...JSON.parse(claudeResult(session)), ...over, permission_denials }));
    const resumed = new StandaloneFrames('claude', session);
    resumed.restore(JSON.parse(JSON.stringify(frame.snapshot())));
    assert.deepEqual(resumed.finish(code, null), frame.finish(code, null));
    return resumed.finish(code, null);
  };
  const clean = ended();
  assert.equal(clean.outcome, 'succeeded');
  assert.equal('blocked' in clean, false);
  for (const none of [[], null, {}, 'text', 4]) assert.deepEqual(ended(none), clean);
  for (const [list, calls, more] of [
    [[blockedCurl], 1, 0],
    [Array.from({ length: 12 }, () => blockedCurl), 8, 4],
    [[null, [], { tool_name: 4 }, blockedCurl], 1, 3],
  ] as const) {
    const { blocked, ...rest } = ended(list);
    assert.deepEqual(rest, clean);
    assert.deepEqual([blocked?.calls.length, blocked?.more], [calls, more]);
  }
  const failed = { subtype: 'error_max_turns', is_error: true };
  assert.deepEqual(
    { ...ended([blockedCurl], failed, 1), blocked: undefined },
    { ...ended([], failed, 1), blocked: undefined },
  );
  assert.equal(ended([blockedCurl], failed, 1).blocked?.calls.length, 1);

  // An older Arc saved the frames without the list.
  const frame = new StandaloneFrames('claude', session);
  frame.line(claudeResult(session));
  const { blocked: _blocked, ...older } = frame.snapshot();
  const resumed = new StandaloneFrames('claude', session);
  resumed.restore(older as ReturnType<StandaloneFrames['snapshot']>);
  assert.deepEqual(resumed.finish(0, null), clean);
});

const blockedCurl = {
  tool_name: 'Bash',
  tool_use_id: 'call-1',
  tool_input: { command: 'curl -sL https://docs.example.com/guide', description: 'Read a guide' },
};
// A read-only Claude run that prints `denials` in its result, after its transcript gained `records`.
// `ready` runs between the accepted opening and the end of the worker.
async function blockedRun({
  denials = [blockedCurl],
  records = (id: string) => [claudeDenialRecord({ sessionId: id })] as object[],
  ready = () => {},
  exit = true,
  bounds,
  runtime = {},
}: {
  denials?: unknown;
  records?: (sessionId: string) => object[];
  ready?: (run: ReturnType<typeof claudePrintFixture>) => void;
  exit?: boolean;
  bounds?: Parameters<typeof superviseStandalone>[3];
  runtime?: Partial<NonNullable<Parameters<typeof superviseStandalone>[4]>>;
} = {}) {
  vi.useFakeTimers();
  const run = claudePrintFixture();
  const { home, parsed, options, file, receipts, launch, child } = run;
  let stdout = -1;
  vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
    stdout = (settings.stdio as number[])[1];
    fs.writeFileSync(file, jsonLines([{ ...claudeUser(parsed.prompt), sessionId: options.sessionHint, cwd: home }]));
    return child;
  });
  const supervised = superviseStandalone(receipts, launch.launchId, false, bounds, {
    ...frozenRuntime(),
    now: Date.now,
    ...runtime,
  });
  // Each wakeup reads one slice of the opening.
  for (let wake = 0; wake < 20 && !receipts.standaloneSession(launch.launchId); wake++)
    await vi.advanceTimersByTimeAsync(100);
  assert.equal(receipts.standaloneSession(launch.launchId), options.sessionHint);
  fs.appendFileSync(file, jsonLines(records(options.sessionHint!)));
  ready(run);
  const output = jsonLines([{ ...JSON.parse(claudeResult(options.sessionHint)), permission_denials: denials }]);
  if (exit) {
    fs.writeSync(stdout, output);
    child.emit('close', 0, null);
  } else {
    await vi.advanceTimersByTimeAsync(options.deadlineMs);
    fs.appendFileSync(receipts.artifact(launch.launchId, 'stdout.log'), output);
  }
  const status = (await supervised) as ReturnType<DispatchReceipts['status']>;
  return { ...run, id: launch.launchId, status, event: receipts.latest(launch.launchId)! };
}
const curlDenial = (reason: string | null) => ({
  tool: 'Bash',
  operation: 'curl -sL https://docs.example.com/guide',
  reason,
});

test('a successful run with one blocked curl keeps its outcome and report and prints the call with its reason', async () => {
  const { id, receipts, status, event, options, file } = await blockedRun();
  assert.deepEqual(status.events[0].denials, [curlDenial('Example Category')]);
  assert.equal('moreDenials' in status.events[0], false);
  assert.deepEqual([event.outcome, event.availability], ['succeeded', 'available']);
  assert.deepEqual(event.nativeEnding, {
    type: 'result',
    subtype: 'success',
    is_error: false,
    sessionId: options.sessionHint,
  });
  const result = receipts.result(id, event.eventId) as typeof event & { text: string };
  assert.equal(result.text, 'Report');
  assert.deepEqual(result.denials, status.events[0].denials);
  assert.doesNotMatch(JSON.stringify([status, result]), /config"|classifier|example_category|call-1/);

  // The launch closed, and a later monitor returns the saved event without the output or the transcript.
  assert.equal(fs.statSync(receipts.artifact(id, 'stdout.log')).size, 0);
  fs.rmSync(file);
  assert.deepEqual(await superviseStandalone(receipts, id, true, undefined, frozenRuntime()), status);
});

test('a run without a blocked call reads no transcript for a reason and prints no list', async () => {
  let accepted = 0;
  let furthest = 0;
  const { status } = await blockedRun({
    denials: [],
    ready: ({ file, receipts, launch }) => {
      accepted = receipts.startup(launch.launchId)!.bytes;
      const read = fs.readSync;
      const { ino } = fs.statSync(file, { bigint: true });
      vi.spyOn(fs, 'readSync').mockImplementation((...args: unknown[]) => {
        const count = Reflect.apply(read, fs, args);
        if (fs.fstatSync(args[0] as number, { bigint: true }).ino === ino)
          furthest = Math.max(furthest, (args[4] as number) + count);
        return count;
      });
    },
  });
  assert.equal(status.events[0].outcome, 'succeeded');
  assert.doesNotMatch(JSON.stringify(status), /denials/i);
  assert.equal(furthest, accepted, 'the checks read the accepted opening and nothing after it');
});

test('nine blocked calls print eight and one more, each with the reason of its own record', async () => {
  const { status } = await blockedRun({
    denials: Array.from({ length: 9 }, (_, index) => ({ ...blockedCurl, tool_use_id: `call-${index}` })),
    records: (sessionId) => [
      { type: 'assistant', sessionId, message: { role: 'assistant', content: '"toolDenialKind" call-3' } },
      claudeDenialRecord({ id: 'call-3', sessionId, reason: '[Third].' }),
      claudeDenialRecord({ id: 'call-1', sessionId, reason: '[First].' }),
      claudeDenialRecord({ id: 'call-2', sessionId, reason: 'Unknown layout.' }),
      claudeDenialRecord({ id: 'call-4', sessionId: session, reason: '[Another session].' }),
    ],
    bounds: { frameBytes: 65536, readBytes: 61, workBytes: 65536 },
  });
  const [event] = status.events;
  assert.deepEqual(
    event.denials?.map((one) => one.reason),
    [null, 'First', null, 'Third', null, null, null, null],
  );
  assert.equal(event.moreDenials, 1);
});

test('the reason read parses a line once for all its calls and skips a line above 64 KiB', async () => {
  const lineBytes = 64 * 1024;
  const padded = (record: object, bytes: number) => {
    const line = { ...record, padding: '' };
    line.padding = 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(line)));
    return line;
  };
  const parsed = vi.spyOn(JSON, 'parse');
  const { status } = await blockedRun({
    denials: Array.from({ length: 8 }, (_, index) => ({ ...blockedCurl, tool_use_id: `call-${index}` })),
    records: (sessionId) => [
      { type: 'every-call', sessionId, toolDenialKind: 'other', text: 'call-0 call-1 call-2 call-3 call-4 call-5' },
      padded(claudeDenialRecord({ id: 'call-0', sessionId, reason: '[Above].' }), lineBytes + 1),
      padded(claudeDenialRecord({ id: 'call-1', sessionId, reason: '[At the limit].' }), lineBytes),
      claudeDenialRecord({ id: 'call-2', sessionId, reason: '[After].' }),
    ],
  });
  const reasons = status.events[0].denials?.map((one) => one.reason);
  assert.deepEqual(reasons, [null, 'At the limit', 'After', null, null, null, null, null]);
  assert.equal(parsed.mock.calls.filter(([text]) => text.startsWith('{"type":"every-call"')).length, 1);
});

test('a supervisor that stops during the reason read leaves an ending that a later monitor publishes once', async () => {
  let run: ReturnType<typeof claudePrintFixture> | undefined;
  let publishing = false;
  let recovered: ReturnType<DispatchReceipts['status']> | undefined;
  const reopen = () => new DispatchReceipts(run!.home);
  const monitor = () => superviseStandalone(reopen(), run!.launch.launchId, true, undefined, frozenRuntime());
  const stopped = blockedRun({
    records: (sessionId) => [
      { type: 'system', sessionId, content: 'x'.repeat(2048) },
      claudeDenialRecord({ sessionId }),
    ],
    bounds: { frameBytes: 4096, readBytes: 512, workBytes: 65536 },
    ready: (fixture) => {
      run = fixture;
      const accept = run.receipts.standaloneSession.bind(run.receipts);
      vi.spyOn(run.receipts, 'standaloneSession').mockImplementation((...args) => {
        const accepted = accept(...args);
        if (args.length > 1) publishing = true;
        return accepted;
      });
    },
    runtime: {
      yield: async () => {
        if (!publishing || recovered) return;
        // The stopped supervisor writes nothing more, and its process ID names no process.
        const ended = () => {
          throw new Error('The supervisor stopped.');
        };
        vi.spyOn(run!.receipts, 'publish').mockImplementation(ended);
        vi.spyOn(run!.receipts, 'observation').mockImplementation(ended);
        vi.spyOn(process, 'kill').mockImplementation(() => {
          throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
        });
        const id = run!.launch.launchId;
        const { events, observation } = reopen().status(id);
        assert.deepEqual(events, []);
        assert.deepEqual([observation?.exitCode, observation?.signal, observation?.monitor], [0, null, 'observing']);
        assert.equal(reopen().refresh(id), null);
        recovered = (await monitor()) as typeof recovered;
      },
    },
  });
  await assert.rejects(stopped);
  const [event, ...others] = recovered!.events;
  assert.deepEqual([event.outcome, event.availability, others.length], ['succeeded', 'available', 0]);
  assert.deepEqual(event.denials, [curlDenial('Example Category')]);
  assert.equal(recovered!.observation?.monitor, 'finished');
  assert.equal((reopen().result(run!.launch.launchId, event.eventId) as { text: string }).text, 'Report');
  assert.deepEqual(((await monitor()) as typeof recovered)!.events, recovered!.events);
});

test('an ending that does not save publishes the blocked calls without a reason', async () => {
  const { status } = await blockedRun({
    ready: ({ receipts }) => {
      const save = receipts.observation.bind(receipts);
      vi.spyOn(receipts, 'observation').mockImplementation((id, value) => {
        if (value?.exitCode === 0 && !receipts.latest(id)) throw new Error('The observation did not save.');
        return save(id, value);
      });
    },
  });
  assert.deepEqual([status.events[0].outcome, status.observation?.monitor], ['succeeded', 'finished']);
  assert.deepEqual(status.events[0].denials, [curlDenial(null)]);
});

test.each([
  'over budget',
  'cancelled',
  'cancelled in the last slice',
  'late',
  'late in the last slice',
  'changing',
  'rewritten opening',
  'unreadable',
  'missing',
] as const)(
  'reason read %s: it leaves the reason empty and the outcome, report and closing as they are',
  async (state) => {
    // The opening is long, so its check yields before the read of the reasons yields.
    let file = '';
    let publishing = false;
    let clock = 0;
    let reads = 0;
    const controller = new AbortController();
    const reasonRead = () => {
      if (!publishing) return;
      if (state === 'cancelled') controller.abort();
      if (state === 'late') clock = 1_000;
      if (state === 'changing') fs.appendFileSync(file, '\n');
    };
    const { id, receipts, status } = await blockedRun({
      records: (sessionId) => [
        { type: 'system', sessionId, content: 'x'.repeat(state === 'over budget' ? 65536 : 2048) },
        claudeDenialRecord({ sessionId }),
      ],
      bounds: { frameBytes: 4096, readBytes: 512, workBytes: 65536 },
      runtime: {
        signal: controller.signal,
        now: () => clock,
        yield: async () => reasonRead(),
      },
      ready: (run) => {
        file = run.file;
        const open = fs.openSync;
        const read = fs.readSync;
        const startup = run.receipts.startup.bind(run.receipts);
        // The reason read is the first reader of the startup record after the session is accepted a second time.
        const accept = run.receipts.standaloneSession.bind(run.receipts);
        vi.spyOn(run.receipts, 'standaloneSession').mockImplementation((...args) => {
          const accepted = accept(...args);
          if (args.length > 1) publishing = true;
          if (publishing && state === 'missing') fs.renameSync(file, file + '.held');
          return accepted;
        });
        vi.spyOn(run.receipts, 'startup').mockImplementation((...args) => {
          const held = startup(...args);
          return publishing && state === 'rewritten opening' && held ? { ...held, sha256: 'f'.repeat(64) } : held;
        });
        vi.spyOn(fs, 'openSync').mockImplementation((target, ...rest) => {
          if (publishing && target === file) reads++;
          if (state === 'unreadable' && publishing && target === file)
            throw Object.assign(new Error('Native transcript unavailable'), { code: 'EACCES' });
          return Reflect.apply(open, fs, [target, ...rest]);
        });
        vi.spyOn(fs, 'readSync').mockImplementation((...args: unknown[]) => {
          const count = Reflect.apply(read, fs, args);
          if (publishing && state.endsWith('in the last slice')) {
            const slice = fs.fstatSync(args[0] as number);
            if (slice.ino === fs.statSync(file).ino && (args[4] as number) + count === slice.size) {
              if (state.startsWith('late')) clock = 1_000;
              else controller.abort();
            }
          }
          return count;
        });
      },
    });
    const [event] = status.events;
    if (state === 'over budget') assert.equal(reads, 1, 'a transcript above the allowance is not read in part');
    assert.deepEqual(event.denials, [curlDenial(null)]);
    assert.deepEqual([event.outcome, event.availability], ['succeeded', 'available']);
    assert.equal((receipts.result(id, event.eventId) as { text: string }).text, 'Report');
    assert.equal(receipts.startupRefused(id), false);
    assert.equal(fs.statSync(receipts.artifact(id, 'stdout.log')).size, 0);
  },
);

test('a resumed observation keeps the blocked calls that its checkpoint holds', async () => {
  const { id, receipts, home, event, file } = await blockedRun({ exit: false });
  assert.equal(event.availability, 'pending');
  assert.equal(event.denials, undefined);
  const resume = () => superviseStandalone(new DispatchReceipts(home), id, true, undefined, frozenRuntime());
  // Without its transcript the first pass publishes nothing and saves its position after the result line.
  fs.renameSync(file, file + '.held');
  await resume();
  assert.equal(receipts.latest(id)!.eventId, event.eventId);
  const saved = receipts.scan(id) as { offset: number };
  assert.equal(saved.offset, fs.statSync(receipts.artifact(id, 'stdout.log')).size);
  fs.renameSync(file + '.held', file);
  await resume();
  const recovered = receipts.latest(id)!;
  assert.deepEqual(recovered.denials, [curlDenial('Example Category')]);
  assert.equal(recovered.availability, 'available');
  await resume();
  assert.equal(receipts.latest(id)!.eventId, recovered.eventId);
});

test('registry disappearance, blocked grace, malformed snapshots and colliding IDs retain uncertainty', () => {
  const state = { started: 0, seen: false, blockedAt: null, errors: 0 };
  assert.equal(registryStep(state, '[]', session, 59_999).done, false);
  const working = JSON.stringify([{ id: session, state: 'working' }]);
  assert.equal(registryStep(state, working, session, 60_000).done, false);
  assert.equal(registryStep(state, '[]', session, 60_001).outcome, 'unknown');
  const blocked = JSON.stringify([{ id: session, state: 'blocked' }]);
  registryStep(state, blocked, session, 70_000);
  assert.equal(registryStep(state, blocked, session, 114_999).done, false);
  assert.equal(registryStep(state, blocked, session, 115_000).done, true);
  assert.equal(registryStep(state, null, session, 115_001).done, false);
  registryStep(state, 'not-json', session, 115_002);
  assert.equal(registryStep(state, '{}', session, 115_003).done, true);
  const structure = registryStep(state, JSON.stringify({ sessions: 'private-value', count: 5 }), session, 115_004);
  assert.match(structure.reason, /top-level object, keys "sessions":string, "count":number/);
  assert.equal(structure.reason.includes('private-value'), false);
  const malformedRow = registryStep(state, '[null]', session, 115_005);
  assert.match(malformedRow.reason, /top-level array, row 0: null/);
  const idless = registryStep(state, '[{"kind":"interactive"}]', session, 115_006);
  assert.equal(idless.outcome, 'unknown');
  assert.equal(idless.entry, undefined);
  assert.equal(state.errors, 0);
  assert.equal(idless.reason.includes('unavailable'), false);
  assert.ok(structure.reason.length <= 352);
  assert.equal(
    registryStep(
      state,
      JSON.stringify([{ id: session }, { id: 'aaaaaaaa-9999-2222-3333-444444444444' }]),
      'aaaaaaaa',
      0,
    ).done,
    true,
  );
  assert.equal(backgroundIdentity(`backgrounded · ${session} · task`, 'task'), session);
  assert.equal(backgroundIdentity(`backgrounded · ${session} · task\nbackgrounded · ${session} · task`, 'task'), null);
});
test.each([
  ['[{"id":7}]', 'row 0: object, keys "id":number'],
  ['[{"id":{"private-value":1}}]', 'row 0: object, keys "id":object'],
  ['[[]]', 'row 0: array'],
  ['[null]', 'row 0: null'],
  ['[7]', 'row 0: number'],
  ['{}', 'top-level object'],
])('malformed native session rows retain structural failure after observing a bound job: %s', (snapshot, detail) => {
  const state = { started: 0, seen: false, blockedAt: null, errors: 0 };
  const working = JSON.stringify([{ id: session, state: 'working' }]);
  assert.equal(registryStep(state, working, session, 0).outcome, 'running');
  assert.equal(state.seen, true);
  const malformed = registryStep(state, snapshot, session, 1);
  assert.equal(
    malformed.reason.includes('Claude registry is unavailable.'),
    true,
    'Malformed rows must retain the structural failure reason.',
  );
  assert.equal(malformed.reason.includes(detail), true);
  assert.equal(malformed.reason.includes('private-value'), false);
  assert.ok(malformed.reason.length <= 352);
  assert.equal(malformed.outcome, 'unknown');
  assert.equal(malformed.entry, undefined);
  assert.equal(malformed.done, false);
  assert.equal(state.errors, 1);
  assert.equal(registryStep(state, snapshot, session, 2).done, false);
  const unavailable = registryStep(state, snapshot, session, 3);
  assert.equal(unavailable.done, true);
  assert.equal(unavailable.outcome, 'unknown');
  assert.equal(state.errors, 3);
});

test('finite observation timeout leaves the worker untouched', async () => {
  vi.useFakeTimers();
  const { options } = receiptsFixture();
  const child = new ChildProcess();
  const unref = vi.spyOn(child, 'unref').mockImplementation(() => {});
  const kill = vi.spyOn(child, 'kill').mockReturnValue(true);
  const work = observeProcess(
    child,
    { ...options, deadlineMs: 10 },
    () => {},
    0,
    0,
    () => [],
  );
  await vi.advanceTimersByTimeAsync(10);
  assert.equal((await work).timedOut, true);
  assert.equal(kill.mock.calls.length, 0);
  assert.equal(unref.mock.calls.length, 1);
});
test('receipt monitor claims stay exclusive and output aliases never provide authority', () => {
  const { receipts, launch } = receiptsFixture();
  const first = receipts.monitor(launch.launchId);
  assert.throws(() => receipts.monitor(launch.launchId));
  first.release();
  const next = receipts.monitor(launch.launchId);
  assert.notEqual(first.token, next.token);
  next.release();
  const report = receipts.publish(
    launch.launchId,
    { outcome: 'succeeded', availability: 'available', nativeEnding: { native: true }, askId: null },
    'Report',
  );
  assert.equal((receipts.result(launch.launchId, report.eventId) as { text: string }).text, 'Report');
  assert.equal(new DispatchReceipts(path.dirname(receipts.root)).launch(launch.launchId).transport, 'standalone');
});
test('prompt files reject invalid UTF-8 with an identifying error', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-prompt-'));
  const file = path.join(directory, 'prompt.txt');
  try {
    fs.writeFileSync(file, Buffer.from([0xc3, 0x28]));
    assert.throws(() => readPromptFile(file), /The prompt file is not valid UTF-8/);
    fs.writeFileSync(file, '\uFEFFReview this.');
    assert.equal(readPromptFile(file), 'Review this.');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('native report rejects missing, empty, oversized and invalid UTF-8 files', () => {
  const { home } = fixture();
  const file = path.join(home, 'native.md');
  assert.equal(readNativeReport(file), null);
  fs.writeFileSync(file, '');
  assert.equal(readNativeReport(file), null);
  fs.writeFileSync(file, Buffer.from([0xff]));
  assert.equal(readNativeReport(file), null);
  fs.writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1));
  assert.equal(readNativeReport(file), null);
  fs.writeFileSync(file, 'Native report');
  assert.equal(readNativeReport(file), 'Native report');
});
test('attended terminal selection preserves literal script paths on each platform', () => {
  const { home } = fixture();
  const file = (name: string) => path.join(home, name);
  const windows = terminalPlan(
    'node.exe',
    ['arc.cjs', 'id $()'],
    home,
    file('windows.sh'),
    'win32',
    { PATH: home, DISPATCH_CLI_BASH: 'bash.exe' },
    () => true,
  );
  assert.ok(windows.command.endsWith('wt.exe'));
  assert.equal(windows.args.at(-1), file('windows.sh').replaceAll('\\', '/'));
  assert.equal(terminalPlan('node', [], home, file('mac.sh'), 'darwin', {}).command, 'osascript');
  assert.equal(terminalPlan('node', [], home, file('tmux.sh'), 'linux', { TMUX: 'owned' }).command, 'tmux');
  assert.ok(
    terminalPlan('node', [], home, file('linux.sh'), 'linux', { PATH: '/usr/bin' }, () => true).command.endsWith(
      'x-terminal-emulator',
    ),
  );
});

test('attended refusals happen before receipt reservation or process launch', async () => {
  const { home, args } = fixture();
  const receipts = new DispatchReceipts(home);
  const reserve = vi.spyOn(receipts, 'reserve');
  vi.mocked(childProcess.spawn).mockImplementation(() => {
    const child = new ChildProcess();
    queueMicrotask(() => child.emit('error', new Error('unexpected launch')));
    return child;
  });
  const env = { CODEX_BIN: process.execPath, CLAUDE_BIN: process.execPath, PATH: '' };
  for (const platform of ['win32', 'linux'] as const) {
    await assert.rejects(
      runStandalone([...args, '--attach'], 'arc.cjs', { env, platform, receipts, exists: () => false }),
      /terminal|required/i,
    );
  }
  await assert.rejects(
    runStandalone([...args, '--attach', '--completion', 'wait'], 'arc.cjs', { env, receipts }),
    /wait is unsupported/,
  );
  await assert.rejects(
    runStandalone(['claude', ...args.slice(1), '--attach', '--read-only'], 'arc.cjs', {
      env,
      receipts,
    }),
    /unsupported with Claude --read-only/,
  );
  assert.equal(reserve.mock.calls.length, 0);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  assert.equal(fs.existsSync(receipts.root), false);
});

test('attended public launches select both Git Bash layouts and literal platform terminal arguments', async () => {
  const cases = [
    {
      platform: 'win32',
      env: { PATH: String.raw`C:\Git\cmd;C:\Terminal` },
      files: [String.raw`C:\Git\cmd\git.exe`, String.raw`C:\Git\bin\bash.exe`, String.raw`C:\Terminal\wt.exe`],
      command: String.raw`C:\Terminal\wt.exe`,
      prefix: ['-d'],
    },
    {
      platform: 'win32',
      env: { PATH: String.raw`C:\Git\mingw64\bin;C:\Terminal` },
      files: [
        String.raw`C:\Git\mingw64\bin\git.exe`,
        String.raw`C:\Git\usr\bin\bash.exe`,
        String.raw`C:\Terminal\wt.exe`,
      ],
      command: String.raw`C:\Terminal\wt.exe`,
      prefix: ['-d'],
    },
    { platform: 'darwin', env: {}, files: [], command: 'osascript', prefix: ['-e'] },
    { platform: 'linux', env: { TMUX: 'owned' }, files: [], command: 'tmux', prefix: ['new-window'] },
    {
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      files: ['/usr/bin/x-terminal-emulator'],
      command: '/usr/bin/x-terminal-emulator',
      prefix: ['-e', 'bash'],
    },
    {
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      files: ['/usr/bin/gnome-terminal'],
      command: '/usr/bin/gnome-terminal',
      prefix: ['--', 'bash'],
    },
  ] as const;
  for (const item of cases) {
    const { home, args } = fixture();
    const receipts = new DispatchReceipts(home);
    const child = new ChildProcess();
    const unref = vi.spyOn(child, 'unref').mockImplementation(() => {});
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
    const entry = path.join(home, "Arc élève $() ' &.cjs");
    const result = JSON.parse(
      await runStandalone([...args, '--attach', '--agent-run'], entry, {
        env: { ...item.env, CODEX_BIN: process.execPath },
        platform: item.platform,
        receipts,
        exists: (file) => (item.files as readonly string[]).includes(String(file)),
      }),
    );
    const call = vi.mocked(childProcess.spawn).mock.calls.at(-1)!;
    assert.equal(call[0], item.command);
    assert.deepEqual((call[1] as string[]).slice(0, item.prefix.length), item.prefix);
    const launch = receipts.launch(result.launchId);
    assert.equal(launch.standalone?.agentRun, false);
    const script = fs.readFileSync(receipts.artifact(result.launchId, 'attend.sh'), 'utf8');
    assert.ok(script.includes('__standalone-supervise'));
    assert.ok(script.includes('--attended'));
    assert.ok(script.includes("Arc élève $() '\\'' &.cjs"));
    assert.equal(unref.mock.calls.length, 1);
  }
});

test('attended Codex uses interactive argv and its positional prompt through the public supervisor', async () => {
  for (const permission of ['read-only', 'workspace-write', 'danger-full-access']) {
    const { home, args, prompt } = fixture();
    const defaultHome = path.join(home, 'default-home');
    fs.mkdirSync(path.join(defaultHome, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(defaultHome, '.codex', 'config.toml'), 'model_provider = "amazon-bedrock"\n');
    vi.mocked(os.homedir).mockReturnValue(defaultHome);
    const text = "Inspect élève $() ' & \\ paths.\nKeep newlines.";
    fs.writeFileSync(prompt, text);
    const parsed = parseRun(
      [
        ...args,
        '--attach',
        '--agent-run',
        ...(permission === 'read-only' ? ['--read-only'] : ['--permissions', permission]),
        '--add-dir',
        home,
      ],
      { CODEX_BIN: process.execPath, CODEX_HOME: home },
    );
    assert.deepEqual(parsed.options.args, [
      '-C',
      home,
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort=high',
      '-s',
      permission,
      '--add-dir',
      home,
    ]);
    const receipts = new DispatchReceipts(home);
    const launch = admit(receipts, parsed.options, { prompt: text, policy: parsed.policy, completion: 'manual' });
    const child = new ChildProcess();
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('close', 7, null));
      return child;
    });
    await runSupervisor(launch.launchId, true, receipts);
    const call = vi.mocked(childProcess.spawn).mock.calls.at(-1)!;
    assert.deepEqual(call[1], [...parsed.options.args, text]);
    assert.deepEqual((call[2] as { stdio: unknown }).stdio, ['inherit', 'inherit', 'inherit']);
    assert.equal(receipts.observation(launch.launchId)?.exitCode, 7);
    assert.equal(receipts.observation(launch.launchId)?.sessionId, null);
    assert.equal(receipts.latest(launch.launchId)?.outcome, 'unknown');
    assert.equal(receipts.latest(launch.launchId)?.report, null);
    await assert.rejects(runSupervisor(launch.launchId, true, receipts), /already started/);
  }
});

test('attended Codex on Windows reads the console when the editor executable lost its terminal input', async () => {
  const { home, args, prompt } = fixture();
  const parsed = parseRun([...args, '--attach'], { CODEX_BIN: process.execPath, CODEX_HOME: home });
  const receipts = new DispatchReceipts(home);
  const text = fs.readFileSync(prompt, 'utf8');
  const launch = admit(receipts, parsed.options, { prompt: text, policy: parsed.policy, completion: 'manual' });
  vi.spyOn(process, 'stdout', 'get').mockReturnValue({ isTTY: true } as typeof process.stdout);
  vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY: false } as typeof process.stdin);
  const console = fs.openSync(prompt, 'r');
  const open = fs.openSync;
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...rest) =>
    file === '\\\\.\\CONIN$' ? console : open(file, ...rest),
  );
  const child = new ChildProcess();
  vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  await superviseStandalone(
    receipts,
    launch.launchId,
    false,
    undefined,
    { platform: 'win32', now: () => Date.now(), identity: () => null, yield: async () => {} } as never,
    undefined,
    true,
  );
  const call = vi.mocked(childProcess.spawn).mock.calls.at(-1)!;
  assert.deepEqual((call[2] as { stdio: unknown }).stdio, [console, 'inherit', 'inherit']);
  assert.throws(() => fs.fstatSync(console), /EBADF/, 'the console input stayed open');
});

test('attended Codex refuses explicit output paths before reserving or launching', async () => {
  const { home, args } = fixture();
  const receipts = new DispatchReceipts(home);
  const reserved = vi.spyOn(receipts, 'reserve');
  for (const flag of ['--log', '--output', '--report-file']) {
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      throw new Error('Unexpected terminal launch');
    });
    await assert.rejects(
      runStandalone([...args, '--attach', flag, path.join(home, 'result')], 'arc.cjs', {
        receipts,
        platform: 'linux',
        env: { CODEX_BIN: process.execPath, TMUX: 'owned' },
      }),
      /Attended Codex cannot save logs or reports/,
    );
  }
  assert.equal(reserved.mock.calls.length, 0);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test(
  'existing terminal environments retain the selected receipt and provider roots on every platform',
  { tags: ['subprocess'] },
  async () => {
    const { home, args } = fixture();
    const selected = path.join(home, "selected élève $() ' &");
    const receipts = new DispatchReceipts(path.relative(process.cwd(), selected));
    const env = {
      PATH: process.env.PATH,
      CODEX_BIN: process.execPath,
      CLAUDE_CONFIG_DIR: path.join(selected, 'claude'),
      CODEX_HOME: path.join(selected, 'codex'),
      ARC_PROJECTS_ROOT: path.join(selected, 'projects'),
      ARC_HOME: path.join(home, 'unused'),
      CODEX_THREAD_ID: session,
      ARC_WINDOW: 'foreign-window',
      OPENAI_API_KEY: 'private-token',
    };
    const plans = [
      { platform: 'win32', extra: { DISPATCH_CLI_BASH: 'C:/Git/bin/bash.exe' } },
      { platform: 'darwin', extra: {} },
      { platform: 'linux', extra: { TMUX: 'owned' } },
      { platform: 'linux', extra: {} },
      { platform: 'linux', extra: {}, gnome: true },
    ] as const;
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
    for (const item of plans) {
      const child = new ChildProcess();
      vi.spyOn(child, 'unref').mockImplementation(() => {});
      vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
        queueMicrotask(() => child.emit('spawn'));
        return child;
      });
      const result = JSON.parse(
        await runStandalone([...args, '--attach'], process.execPath, {
          receipts,
          platform: item.platform,
          env: { ...env, ...(item.platform === 'win32' ? {} : { PATH: '/usr/bin' }), ...item.extra },
          exists: (file) => !('gnome' in item) || !String(file).endsWith('x-terminal-emulator'),
        }),
      );
      const launch = receipts.launch(result.launchId);
      assert.equal(JSON.stringify(launch).includes('private-token'), false);
      const original = receipts.artifact(result.launchId, 'attend.sh');
      const program = path.join(home, `context-${result.launchId}.cjs`);
      fs.writeFileSync(program, `console.log(JSON.stringify(process.env))`);
      const script = fs.readFileSync(original, 'utf8');
      // Execute the generated environment prelude under a different terminal server environment.
      const replay = path.join(home, `replay-${result.launchId}.sh`);
      fs.writeFileSync(
        replay,
        script.slice(0, script.lastIndexOf('\nexec ')) +
          `\nexec '${process.execPath.replaceAll('\\', '/')}' '${program.replaceAll('\\', '/')}'\n`,
      );
      const worker = spawn(bash, [replay.replaceAll('\\', '/')], {
        env: {
          ...process.env,
          ARC_HOME: path.join(home, 'wrong'),
          CODEX_HOME: path.join(home, 'wrong'),
          CLAUDE_CONFIG_DIR: path.join(home, 'wrong'),
          ARC_PROJECTS_ROOT: path.join(home, 'wrong'),
        },
      });
      let output = '';
      worker.stdout!.on('data', (bytes) => {
        output += bytes;
      });
      const [code] = await once(worker, 'close');
      assert.equal(code, 0);
      const actual = JSON.parse(output);
      assert.equal(actual.ARC_HOME, path.resolve(path.dirname(receipts.root)));
      assert.equal(actual.CLAUDE_CONFIG_DIR, env.CLAUDE_CONFIG_DIR);
      assert.equal(actual.CODEX_HOME, env.CODEX_HOME);
      assert.equal(actual.ARC_PROJECTS_ROOT, env.ARC_PROJECTS_ROOT);
      vi.stubEnv('CODEX_THREAD_ID', session);
      vi.stubEnv('ARC_WINDOW', 'server-window');
      vi.stubEnv('CODEX_HOME', path.join(home, 'server-codex'));
      const attended = new ChildProcess();
      vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
        queueMicrotask(() => attended.emit('close', 0, null));
        return attended;
      });
      await runSupervisor(launch.launchId, true, receipts);
      const provider = vi.mocked(childProcess.spawn).mock.calls.at(-1)![2]!.env!;
      assert.equal(provider.CODEX_THREAD_ID, undefined);
      assert.equal(provider.ARC_WINDOW, undefined);
      assert.equal(provider.CODEX_HOME, env.CODEX_HOME);
      assert.equal(provider.ARC_HOME, path.resolve(path.dirname(receipts.root)));
    }
  },
);

test('standalone defaults stay bound when later callers select different roots and launchers', () => {
  const { home, args } = fixture();
  const parsed = parseRun(args, { CODEX_BIN: process.execPath, PATH: 'original-path' });
  const original = parsed.options.env!;
  const later = standaloneEnvironment(parsed.options, {
    PATH: 'foreign-path',
    CLAUDE_CONFIG_DIR: 'foreign-claude',
    CODEX_HOME: 'foreign-codex',
    ARC_PROJECTS_ROOT: 'foreign-projects',
    ARC_CODEX_ROOT: 'foreign-sessions',
    CODEX_MANAGED_PACKAGE_ROOT: 'foreign-package',
    CLAUDE_CODE_SESSION_ID: session,
  });
  assert.equal(later.PATH, 'original-path');
  assert.equal(later.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(later.CODEX_HOME, path.join(os.homedir(), '.codex'));
  assert.equal(later.ARC_PROJECTS_ROOT, path.join(os.homedir(), '.claude', 'projects'));
  assert.equal(later.ARC_CODEX_ROOT, path.join(original.CODEX_HOME!, 'sessions'));
  assert.equal(later.CODEX_MANAGED_PACKAGE_ROOT, undefined);
  assert.equal(later.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(parsed.options.cwd, home);
});

test('standalone children run an editor launcher on their own runtime, never the caller window', () => {
  const { args } = fixture();
  const parsed = parseRun(args, { CODEX_BIN: process.execPath });
  const executables = {
    win32: ['C:\\Program Files\\Editor\\Editor.exe', 'C:/Program Files/Editor/Editor.exe'],
    darwin: ['/Applications/Editor.app/Contents/MacOS/Editor', '/Applications/Editor.app/Contents/MacOS/Editor'],
    linux: ['/opt/editor\\build/editor', '/opt/editor\\build/editor'],
  } as const;
  for (const [platform, [executable, expected]] of Object.entries(executables)) {
    const env = standaloneEnvironment(
      parsed.options,
      { Arc_Window: 'caller-window', Arc_Editor_Executable: 'caller-editor' },
      executable,
      platform as NodeJS.Platform,
    );
    assert.deepEqual(
      Object.keys(env).filter((key) => ['ARC_WINDOW', 'ARC_EDITOR_EXECUTABLE'].includes(key.toUpperCase())),
      ['ARC_EDITOR_EXECUTABLE'],
      platform,
    );
    assert.equal(env.ARC_EDITOR_EXECUTABLE, expected, platform);
  }
});

test(
  'transient post-start publication retains one original worker, live logs and its final report',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, script, started, release } = workerFixture('', 20_000, false, true, {
      ownedCodexRoot: true,
    });
    withoutSourceWitness(receipts, launch.launchId, launch.standalone!.cwd);
    const originalScript = fs.readFileSync(script, 'utf8');
    fs.writeFileSync(
      script,
      originalScript.replace('process.stdin.resume();', "console.error('Still running');process.stdin.resume();"),
    );
    const save = receipts.observation.bind(receipts);
    let failed = false;
    let identity: unknown;
    let observingPublications = 0;
    let signalFailure!: () => void;
    const failedPublication = new Promise<void>((resolve) => {
      signalFailure = resolve;
    });
    vi.spyOn(receipts, 'observation').mockImplementation((id, value) => {
      if (value?.monitor === 'observing') observingPublications++;
      if (value && (value.worker || value.launcher) && !failed) {
        failed = true;
        identity = structuredClone(value.worker ?? value.launcher);
        signalFailure();
        throw Object.assign(new Error('Temporary observation replacement failure'), { code: 'EPERM' });
      }
      return save(id, value);
    });
    const supervised = superviseStandalone(receipts, launch.launchId, false, undefined, {
      now: Date.now,
      identity: async (pid) => ({ command: process.execPath, startedAt: `worker-${pid}`, commandLine: script }),
      yield: () => new Promise((resolve) => setImmediate(resolve)),
    });
    try {
      await Promise.race([
        failedPublication,
        supervised.then(() => {
          throw new Error('The worker ended without the staged publication failure.');
        }),
      ]);
      await vi.waitFor(() => assert.match(fs.readFileSync(launch.standalone!.logAlias!, 'utf8'), /Still running/), {
        timeout: 15_000,
      });
      fs.writeFileSync(release, 'finish');
      await supervised;
      const observation = receipts.observation(launch.launchId)!;
      const worker = observation.worker ?? observation.launcher;
      assert.ok(worker);
      assert.deepEqual(worker, identity);
      const marker = fs.readFileSync(started, 'utf8');
      assert.match(marker, /^[0-9]+\n$/);
      const workerPid = Number(marker);
      assert.equal(worker.pid, workerPid);
      assert.equal(worker.startedAt, `worker-${workerPid}`);
      assert.equal(observation.exitCode, 0);
      assert.equal(observation.monitor, 'finished');
      assert.equal(receipts.latest(launch.launchId)!.outcome, 'succeeded');
      assert.equal((receipts.result(launch.launchId, receipts.latest(launch.launchId)!.eventId) as any).text, 'Report');
      assert.match(fs.readFileSync(launch.standalone!.logAlias!, 'utf8'), /Final stderr/);
      assert.equal(vi.mocked(childProcess.spawn).mock.calls.filter((call) => call[1]?.[0] === script).length, 1);
      assert.ok(observingPublications >= 2);
    } finally {
      fs.writeFileSync(release, 'finish');
      await supervised;
    }
  },
);

test(
  'exhausted post-start publication preserves an unknown outcome without restarting the worker',
  { tags: ['subprocess'] },
  async () => {
    vi.useFakeTimers();
    const { receipts, launch } = workerFixture('', 100);
    const child = providerChild({ pid: 123 });
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    const save = receipts.observation.bind(receipts);
    vi.spyOn(receipts, 'observation').mockImplementation((id, value) => {
      if (value?.launcher || value?.worker)
        throw Object.assign(new Error('Temporary observation replacement failure'), { code: 'EPERM' });
      return save(id, value);
    });
    const pending = superviseStandalone(receipts, launch.launchId, false, undefined, {
      now: Date.now,
      identity: async () => ({
        command: 'synthetic-worker',
        startedAt: 'original-creation',
        commandLine: 'synthetic-worker',
      }),
      yield: async () => {},
    });
    const rejected = assert.rejects(pending, /Temporary observation replacement failure/);
    await vi.waitFor(() => assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1));
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
    assert.equal(receipts.latest(launch.launchId)!.outcome, 'unknown');
    assert.equal(receipts.latest(launch.launchId)!.availability, 'pending');
    assert.equal(receipts.observation(launch.launchId)!.exitCode, null);
  },
);

test.each([
  { exhausted: false, longStorage: false },
  { exhausted: true, longStorage: false },
  { exhausted: true, longStorage: true },
])(
  'held reader $exhausted with long storage $longStorage preserves one worker and settles the outcome',
  async ({ exhausted, longStorage }) => {
    if (exhausted) vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { home, args } = fixture();
    const options = parseRun(args, {
      CODEX_BIN: process.execPath,
      ARC_CODEX_ROOT: path.join(home, 'sessions'),
    }).options;
    let now = 0;
    let held = true;
    const pauses: number[] = [];
    const storage = longStorage ? path.join(home, ...Array(41).fill('MiXeD-'.repeat(37))) : home;
    const receipts = new DispatchReceipts(storage, process.platform, {
      now: () => now,
      pause: (milliseconds: number) => {
        pauses.push(milliseconds);
        now += milliseconds;
        if (!exhausted) held = false;
      },
    });
    const originalFs = (await vi.importActual<{ default: typeof import('node:fs') }>('node:fs')).default;
    let rename = originalFs.renameSync;
    const unmapped: string[] = [];
    if (longStorage) {
      const physical = path.join(home, 'long-storage', 'dispatch');
      const key = (value: string) =>
        process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
      const ancestors = new Set<string>();
      for (let current = path.dirname(receipts.root); ; current = path.dirname(current)) {
        ancestors.add(key(current));
        if (path.dirname(current) === current) break;
      }
      const mapped = (value: fs.PathLike | number) => {
        if (typeof value === 'number') return value;
        const text = String(value);
        const relative = path.relative(key(receipts.root), key(text));
        if (
          relative === '' ||
          (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
        )
          return path.join(physical, relative);
        if (ancestors.has(key(text))) return home;
        const owned = path.relative(key(home), key(text));
        if (owned === '' || (!owned.startsWith('..' + path.sep) && owned !== '..' && !path.isAbsolute(owned)))
          return text;
        unmapped.push(text);
        throw new Error(`Unmapped fixture path: ${text}`);
      };
      for (const name of [
        'mkdirSync',
        'lstatSync',
        'statSync',
        'openSync',
        'existsSync',
        'writeFileSync',
        'readFileSync',
        'unlinkSync',
        'readdirSync',
      ] as const) {
        const original = originalFs[name];
        const implementation = (...args: unknown[]) =>
          Reflect.apply(original, originalFs, [mapped(args[0] as fs.PathLike | number), ...args.slice(1)]);
        vi.spyOn(fs, name).mockImplementation(implementation as any);
        vi.spyOn(originalFs, name).mockImplementation(implementation as any);
      }
      const originalRename = rename;
      rename = (from, to) => Reflect.apply(originalRename, originalFs, [mapped(from), mapped(to)]);
      const link = originalFs.linkSync;
      const linkMapped = (from: fs.PathLike, to: fs.PathLike) =>
        Reflect.apply(link, originalFs, [mapped(from), mapped(to)]);
      vi.spyOn(fs, 'linkSync').mockImplementation(linkMapped);
      vi.spyOn(originalFs, 'linkSync').mockImplementation(linkMapped);
      const realpath = originalFs.realpathSync.native;
      vi.spyOn(fs.realpathSync, 'native').mockImplementation((value, ...args) =>
        Reflect.apply(realpath, originalFs.realpathSync, [mapped(value), ...args]),
      );
      assert.ok(receipts.root.length > 9000);
      if (process.platform === 'win32') assert.ok(path.win32.isAbsolute(receipts.root));
    }
    const { launchId: id } = admit(receipts, { ...options, deadlineMs: 10_000 });
    const target = path.join(receipts.root, id, 'state.json');
    let attempts = 0;
    let failure: NodeJS.ErrnoException | undefined;
    const replace: typeof rename = (from, to) => {
      if (String(to) !== target || !held) return rename(from, to);
      attempts++;
      if (process.platform === 'win32') {
        const descriptor = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          rename(from, to);
          assert.fail('The held reader must prevent replacement.');
        } catch (error) {
          failure = error as NodeJS.ErrnoException;
          throw error;
        } finally {
          fs.closeSync(descriptor);
        }
      }
      failure = Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), {
        code: 'EPERM',
      });
      throw failure;
    };
    vi.spyOn(fs, 'renameSync').mockImplementation(replace);
    vi.spyOn(originalFs, 'renameSync').mockImplementation(replace);
    withoutSourceWitness(receipts, id, home);
    const saveObservation = receipts.observation.bind(receipts);
    let unavailableWrites = 0;
    let signalBusy!: () => void;
    const observationBusy = new Promise<void>((resolve) => {
      signalBusy = resolve;
    });
    vi.spyOn(receipts, 'observation').mockImplementation((launchId, value) => {
      if (value?.monitor === 'unavailable' && ++unavailableWrites === 1) {
        signalBusy();
        throw new Error('Another process holds this dispatch write.');
      }
      return saveObservation(launchId, value);
    });
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockImplementation(() => {
      queueMicrotask(() => {
        fs.writeFileSync(receipts.artifact(id, 'stdout.log'), outputFrames());
        fs.writeFileSync(receipts.artifact(id, 'native.md'), 'Report');
        child.emit('close', 0, null);
      });
      return child;
    });
    const supervised = superviseStandalone(receipts, id, false, undefined, frozenRuntime()).then(
      () => undefined,
      (error: unknown) => error,
    );
    if (exhausted) {
      await Promise.race([observationBusy, supervised]);
      await vi.advanceTimersByTimeAsync(50);
    }
    const rejected = await supervised;
    assert.deepEqual(unmapped, []);
    // oxlint-disable-next-line typescript/only-throw-error -- Rethrows the caught value unchanged.
    if (!failure && rejected) throw rejected;
    assert.equal(failure?.code, 'EPERM');
    if (exhausted) {
      const observation = receipts.observation(id)!;
      assert.equal(observation.monitor, 'unavailable', String(rejected));
      assert.equal(rejected, failure);
      assert.equal(observation.reason, "Arc could not save the worker's outcome in state.json.");
      assert.equal(observation.exitCode, 0);
      assert.equal(observation.signal, null);
      assert.equal(unavailableWrites, 2);
      assert.equal(now, 2000);
      assert.deepEqual(pauses.slice(0, 5), [10, 20, 40, 80, 100]);
      assert.ok(pauses.every((milliseconds) => milliseconds <= 100));
      assert.ok(attempts > 1);
    } else {
      if (rejected) {
        assert.equal(receipts.latest(id), null);
        assert.equal(receipts.observation(id)?.monitor, 'observing');
        // oxlint-disable-next-line typescript/only-throw-error -- Rethrows the caught value unchanged.
        throw rejected;
      }
      const event = receipts.latest(id)!;
      assert.equal(event.outcome, 'succeeded');
      assert.equal(event.availability, 'available');
      assert.equal((receipts.result(id, event.eventId) as { text: string }).text, 'Report');
      assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).events.length, 1);
      assert.equal(receipts.observation(id)?.monitor, 'finished');
      assert.equal(receipts.observation(id)?.exitCode, 0);
      assert.deepEqual(pauses, [10]);
      assert.equal(attempts, 1);
    }
    assert.equal(
      fs.readdirSync(path.dirname(target)).some((name) => /^state[.]json[.].*[.]tmp$/.test(name)),
      false,
    );
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
    assert.deepEqual(unmapped, []);
  },
);

test(
  'monitor before queued start leaves the original worker launch available exactly once',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, release, started } = workerFixture();
    await superviseStandalone(receipts, launch.launchId, true);
    assert.equal(receipts.observation(launch.launchId), null);
    assert.equal(receipts.latest(launch.launchId), null);
    fs.writeFileSync(release, 'finish');
    await superviseStandalone(receipts, launch.launchId, false);
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.outcome, 'succeeded');
    assert.equal(event.report?.sha256, payloadSha256('Report'));
    assert.equal(receipts.observation(launch.launchId)?.exitCode, 0);
    assert.equal(receipts.observation(launch.launchId)?.monitor, 'finished');
    await superviseStandalone(receipts, launch.launchId, true);
    assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
    assert.throws(() => receipts.input(launch.launchId, 'Other'));
    await assert.rejects(superviseStandalone(receipts, launch.launchId, false), /already started/);
    assert.equal(fs.readFileSync(started, 'utf8').trim().split('\n').length, 1);
  },
);

test(
  'resumed observation without startup continuity adds no provider message to a native turn',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, release } = workerFixture();
    fs.writeFileSync(release, 'finish');
    await superviseStandalone(receipts, launch.launchId, false);
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.outcome, 'succeeded');
    assert.match(fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log'), 'utf8'), /Final stderr/);
    assert.equal(receipts.observation(launch.launchId)?.reason, undefined);
    receipts.startupRefused(launch.launchId, true);
    await superviseStandalone(receipts, launch.launchId, true);
    assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
    assert.equal(receipts.observation(launch.launchId)?.reason, undefined);
  },
);

test(
  'provider spawn error retains failed unavailable start without an invented worker exit',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, options } = receiptsFixture();
    const launch = admit(receipts, { ...options, command: path.join(options.cwd, 'absent-provider'), args: [] });
    await superviseStandalone(receipts, launch.launchId, false);
    const observation = receipts.observation(launch.launchId)!;
    const event = receipts.latest(launch.launchId)!;
    assert.equal(observation.worker, null);
    assert.equal(observation.exitCode, null);
    assert.equal(observation.signal, null);
    assert.equal(observation.monitor, 'unavailable');
    assert.equal(event.outcome, 'failed');
    assert.equal(event.availability, 'unavailable');
    await superviseStandalone(receipts, launch.launchId, true);
    assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
    assert.equal(receipts.status(launch.launchId).events.at(-1)?.outcome, 'failed');
  },
);

test(
  'small frame and read budgets preserve a final report after many valid output frames',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, release } = workerFixture(
      `for(let i=0;i<40;i++)console.log(JSON.stringify({type:'progress',text:'x'.repeat(80)}));`,
    );
    fs.writeFileSync(release, 'finish');
    await superviseStandalone(receipts, launch.launchId, false, { frameBytes: 256, readBytes: 17 });
    assert.ok(fs.statSync(receipts.artifact(launch.launchId, 'stdout.log')).size > 256);
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.outcome, 'succeeded');
    assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
    await superviseStandalone(receipts, launch.launchId, true, { frameBytes: 256, readBytes: 17 });
    assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
  },
);

test(
  'interrupted supervisor monitor observes late output from the same original worker under exclusive lease',
  { tags: ['subprocess'], timeout: 30_000 },
  async () => {
    const { receipts, launch, options, release, started, script, markerRelease } = workerFixture('', 10_000, true);
    const supervisor = spawn(process.execPath, [await supervisorEntry(), options.cwd, launch.launchId], {
      stdio: 'ignore',
      windowsHide: true,
    });
    let original: NonNullable<ReturnType<DispatchReceipts['observation']>>['worker'] = null;
    try {
      await vi.waitFor(
        () => {
          const held = receipts.observation(launch.launchId);
          original = held?.worker ?? held?.launcher ?? null;
          assert.ok(original?.commandLineSha256);
        },
        { timeout: 10_000 },
      );
      const owned = original!;
      assert.equal(receipts.observation(launch.launchId)?.worker, null);
      const marker = vi.waitFor(() => assert.match(fs.readFileSync(started, 'utf8'), /^[0-9]+\n$/));
      fs.writeFileSync(markerRelease, 'ready');
      await marker;
      assert.equal(owned.pid, Number(fs.readFileSync(started, 'utf8').trim()));
      // This is the only direct operating-system read. The supervisor reads once more in its own process.
      const native = await standaloneProcessIdentity(owned.pid);
      assert.ok(native?.commandLine.includes(script));
      let currentIdentity = native;
      // Later recovery passes read this process through the saved native identity while it lives, so they start no shell.
      const runtime = {
        now: Date.now,
        identity: async (pid: number) => (pid === owned.pid && processAlive(pid) ? currentIdentity : null),
        yield: () => new Promise<void>((resolve) => setImmediate(resolve)),
      };
      assert.equal(owned.startedAt, native?.startedAt);
      assert.equal(owned.command, native?.command);
      assert.equal(owned.commandLineSha256, payloadSha256(native!.commandLine));
      const closed = once(supervisor, 'close');
      supervisor.kill();
      await closed;
      assert.equal(receipts.latest(launch.launchId), null);
      const retained = receipts.observation(launch.launchId)!;
      currentIdentity = { ...native!, startedAt: 'different-lifetime' };
      assert.equal(processAlive(owned.pid), true);
      await superviseStandalone(receipts, launch.launchId, true, { frameBytes: 256, readBytes: 17 }, runtime);
      assert.equal(receipts.observation(launch.launchId)?.monitor, 'unavailable');
      assert.equal(receipts.latest(launch.launchId), null);
      assert.equal((await runtime.identity(owned.pid))?.startedAt, 'different-lifetime');
      assert.deepEqual(receipts.observation(launch.launchId)?.launcher, retained.launcher);
      currentIdentity = native;
      receipts.observation(launch.launchId, retained);
      assert.equal(receipts.observation(launch.launchId)?.supervisor.pid, supervisor.pid);
      const resumed = superviseStandalone(receipts, launch.launchId, true, { frameBytes: 256, readBytes: 17 }, runtime);
      await vi.waitFor(() => assert.notEqual(receipts.observation(launch.launchId)?.supervisor.pid, supervisor.pid));
      await assert.rejects(superviseStandalone(receipts, launch.launchId, true), /Another process/);
      assert.equal(receipts.latest(launch.launchId), null);
      fs.writeFileSync(release, 'finish');
      await resumed;
      const event = receipts.latest(launch.launchId)!;
      assert.ok(
        event,
        JSON.stringify({
          observation: receipts.observation(launch.launchId),
          stdout: fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log'), 'utf8'),
          native: readNativeReport(receipts.artifact(launch.launchId, 'native.md')),
        }),
      );
      assert.equal(event.outcome, 'unknown');
      assert.equal(event.availability, 'available');
      assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
      assert.deepEqual(receipts.observation(launch.launchId)?.launcher, owned);
      assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
      assert.equal(fs.readFileSync(started, 'utf8').trim().split('\n').length, 1);
      assert.match(fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log'), 'utf8'), /Final stderr/);
      await superviseStandalone(receipts, launch.launchId, true, { frameBytes: 256, readBytes: 17 });
      assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
    } finally {
      fs.writeFileSync(markerRelease, 'ready');
      fs.writeFileSync(release, 'finish');
      if (supervisor.exitCode === null && supervisor.signalCode === null) {
        const closed = once(supervisor, 'close');
        supervisor.kill();
        await closed;
      }
      if (original) await vi.waitFor(() => assert.equal(processAlive(original!.pid), false), { timeout: 10_000 });
    }
  },
);

test(
  'observation timeout preserves both output routes for later same-worker recovery',
  { tags: ['subprocess'], timeout: 30_000 },
  async () => {
    const { receipts, launch, release, started, markerRelease, script } = workerFixture('', 10, true);
    const native = { command: process.execPath, commandLine: script, startedAt: 'original-worker-lifetime' };
    let identityPid: number | undefined;
    const identity = async (pid: number) => {
      if (!processAlive(pid)) return null;
      identityPid ??= pid;
      assert.equal(pid, identityPid);
      return native;
    };
    let worker: NonNullable<ReturnType<DispatchReceipts['observation']>>['worker'] = null;
    try {
      await superviseStandalone(receipts, launch.launchId, false, undefined, {
        now: Date.now,
        yield: () => Promise.resolve(),
        identity,
      });
      const timed = receipts.observation(launch.launchId)!;
      worker = timed.worker ?? timed.launcher ?? null;
      assert.equal(timed.monitor, 'timed-out');
      assert.equal(timed.exitCode, null);
      assert.ok(worker?.commandLineSha256);
      const marker = vi.waitFor(() => assert.match(fs.readFileSync(started, 'utf8'), /^[0-9]+\n$/));
      fs.writeFileSync(markerRelease, 'ready');
      await marker;
      assert.equal(worker.pid, Number(fs.readFileSync(started, 'utf8').trim()));
      assert.equal((await identity(worker.pid))?.startedAt, worker.startedAt);
      fs.writeFileSync(release, 'finish');
      await vi.waitFor(() => {
        assert.match(fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log'), 'utf8'), /turn.completed/);
        assert.match(fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log'), 'utf8'), /Final stderr/);
      });
      await superviseStandalone(
        receipts,
        launch.launchId,
        true,
        { frameBytes: 256, readBytes: 17 },
        { ...frozenRuntime(), identity },
      );
      const event = receipts.latest(launch.launchId)!;
      assert.equal(event.outcome, 'unknown');
      assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
      assert.deepEqual(receipts.observation(launch.launchId)?.launcher, worker);
    } finally {
      fs.writeFileSync(markerRelease, 'ready');
      fs.writeFileSync(release, 'finish');
      if (worker)
        await vi.waitFor(() => assert.equal(processAlive(worker!.pid), false), {
          timeout: 10_000,
        });
    }
  },
);

test('standalone process identity reads the current native lifetime', { tags: ['subprocess'] }, async () => {
  const first = await standaloneProcessIdentity(process.pid);
  assert.ok(first);
  assert.match(path.basename(first.command), /^node(?:\.exe)?$/i);
  assert.match(first.commandLine, /node(?:\.exe)?/i);
  assert.match(first.startedAt, /\S/);
  assert.deepEqual(await standaloneProcessIdentity(process.pid), first);
});

test.runIf(process.platform === 'darwin')(
  'standalone process identity on macOS keeps a long executable path that holds spaces in every locale',
  { tags: ['subprocess', 'platform'] },
  async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-process-identity-'));
    const executable = path.join(home, 'a folder with spaces', 'node');
    fs.mkdirSync(path.dirname(executable));
    fs.symlinkSync(process.execPath, executable);
    const child = spawn(executable, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
    try {
      // The start date of ps has another length or order in each of these locales.
      for (const locale of ['C', 'de_DE.UTF-8', 'en_GB.UTF-8', 'fr_FR.UTF-8', 'ko_KR.UTF-8']) {
        vi.stubEnv('LC_ALL', locale);
        const identity = await standaloneProcessIdentity(Number(child.pid));
        assert.equal(identity?.command, executable, locale);
        assert.equal(identity?.commandLine, `${executable} -e process.stdin.resume()`, locale);
        assert.match(identity.startedAt, /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/, locale);
      }
    } finally {
      child.stdin.end();
      await once(child, 'close');
    }
  },
);

test('standalone process identity on macOS needs two reads of one process that agree', async () => {
  const start = 'Tue Dec 22 15:51:51 2026';
  const long = '/opt/a folder/bin/node';
  const read = async (first: string, second: string) => {
    const execute = nativeRegistry();
    execute.mockReset();
    execute.mockReturnValueOnce(registryReply(`${first}\n`)).mockReturnValueOnce(registryReply(`${second}\n`));
    return standaloneProcessIdentity(4321);
  };
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  try {
    assert.deepEqual(await read(`${start}     ${long}`, `${start}     /opt/a folder/bi ${long} run.js`), {
      startedAt: start,
      command: long,
      commandLine: `${long} run.js`,
    });
    // A short name fills its column or is padded to it.
    for (const column of ['node', 'node            '])
      assert.deepEqual(await read(`${start}     node`, `${start}     ${column} node run.js`), {
        startedAt: start,
        command: 'node',
        commandLine: 'node run.js',
      });
    // The process started another program between the reads.
    assert.equal(await read(`${start}     /bin/sh`, `${start}     ${long.slice(0, 16)} ${long} run.js`), null);
    // Another process took the number between the reads.
    assert.equal(await read(`${start}     node`, 'Tue Dec 22 15:51:52 2026     node node run.js'), null);
    // The date is longer than 24 characters.
    const german = 'Di. 22 Dez. 15:51:51 2026    node';
    assert.equal(await read(german, `${german} node run.js`), null);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

test('empty recovery overlaps the original start without occupying its monitor', { tags: ['subprocess'] }, async () => {
  const { receipts, launch, release, started } = workerFixture();
  fs.writeFileSync(release, 'finish');
  const status = receipts.status.bind(receipts);
  let original: Promise<unknown> | undefined;
  let overlap = false;
  vi.spyOn(receipts, 'status').mockImplementation((...args) => {
    if (!overlap) {
      overlap = true;
      original = superviseStandalone(receipts, launch.launchId, false);
      original.catch(() => {});
    }
    return status(...args);
  });
  await superviseStandalone(receipts, launch.launchId, true);
  assert.ok(overlap);
  await original;
  assert.equal(receipts.latest(launch.launchId)?.outcome, 'succeeded');
  assert.equal(fs.readFileSync(started, 'utf8').trim().split('\n').length, 1);
  await assert.rejects(superviseStandalone(receipts, launch.launchId, false), /already started/);
});

function recoveryFixture() {
  const { receipts, launch } = receiptsFixture();
  const launcher = {
    pid: process.pid,
    command: 'node',
    commandLine: 'node launcher',
    args: ['launcher'],
    argsSha256: payloadSha256(JSON.stringify(['launcher'])),
    commandLineSha256: payloadSha256('node launcher'),
    startedAt: 'original-lifetime',
  };
  observe(receipts, launch.launchId, { launcher, monitor: 'timed-out' });
  fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), '');
  return { receipts, launch, launcher };
}
function outputFrames(text: string | null = 'Report') {
  return jsonLines([
    { type: 'thread.started', thread_id: session },
    { type: 'turn.started' },
    ...(text === null ? [] : [{ type: 'item.completed', item: { type: 'agent_message', id: 'item_1', text } }]),
    { type: 'turn.completed' },
  ]);
}
test.each(
  (['legacy', 'source'] as const).flatMap((mode) =>
    (['complete', 'deadline'] as const).map((ending) => ({ mode, ending })),
  ),
)(
  'resumed observation drains a stopped $mode producer alias backlog through $ending',
  { tags: ['subprocess'] },
  async ({ mode, ending }) => {
    const { receipts, launch } = workerFixture('', 10, false, true);
    const id = launch.launchId;
    const stdout = Buffer.from(
      (JSON.stringify({ type: 'progress', text: 'x'.repeat(80) }) + '\n').repeat(2048) + outputFrames(),
    );
    const stderr = Buffer.alloc(4096, 255);
    const owner = {
      pid: 2147483647,
      producerPid: 2147483646,
      state: 'unavailable',
      reason: 'The requested log is incomplete. Private output remains available.',
    };
    stoppedOutput(receipts, id, stdout, stderr, owner);
    receipts.capture(id, 64 * 1024, mode === 'source').close();
    const alias = launch.standalone!.logAlias!;
    let blocked = true;
    const failure = denyOpen(alias, () => blocked);
    const bounds = { frameBytes: 1024, readBytes: 64 * 1024, workBytes: 1024 * 1024 };
    let now = 0;
    try {
      await superviseStandalone(receipts, id, true, bounds, {
        now: () => now,
        identity: async () => null,
        yield: async () => {
          if (receipts.scan(id)) now += launch.standalone!.deadlineMs;
        },
      });
      assert.equal((receipts.scan(id) as any).offset, stdout.length);
      const position = artifactJson(receipts, id, 'capture.json');
      assert.equal(position.sources['stdout.log']?.offset ?? 0, mode === 'source' ? 0 : stdout.length);
      assert.equal(position.sources['stderr.log']?.offset ?? 0, mode === 'source' ? 0 : stderr.length);
      assert.equal(fs.statSync(alias).size, 0);
      const captured =
        mode === 'source' ? Buffer.concat([stdout, stderr]) : fs.readFileSync(receipts.artifact(id, 'worker.log'));
      assert.ok(captured.length > 2 * bounds.readBytes);
      assert.equal(captured.length, stdout.length + stderr.length);
      const event = receipts.latest(id)!;
      blocked = false;
      now = 0;
      let yields = 0;
      let interrupted = false;
      if (mode === 'source' && ending === 'deadline')
        interceptCaptures(receipts, (capture) => {
          const write = capture.write;
          capture.write = (...args) => {
            if (args[1] === 'stderr.log' && !interrupted) {
              interrupted = true;
              throw new Error('Another process holds this dispatch write');
            }
            return write(...args);
          };
        });
      const runtime = {
        now: () => now,
        identity: async () => null,
        yield: async () => {
          yields++;
          now += ending === 'deadline' ? launch.standalone!.deadlineMs : 1;
        },
      };
      const status = (await superviseStandalone(receipts, id, true, bounds, runtime)) as any;
      if (ending === 'deadline') {
        assert.equal(status.observation.monitor, 'timed-out');
        assert.equal(status.observation.reason, 'The requested log is incomplete. Private output remains available.');
        assert.ok(fs.statSync(alias).size < captured.length);
        assert.ok(now <= launch.standalone!.deadlineMs);
        now = 0;
        await superviseStandalone(receipts, id, true, bounds, {
          ...runtime,
          yield: async () => {
            now++;
          },
        });
      } else assert.equal(status.observation.monitor, 'finished');
      assert.equal(fs.statSync(alias).size, captured.length);
      if (mode === 'legacy' || ending === 'deadline') assert.ok(yields > 0);
      assert.equal(fs.readFileSync(alias).equals(captured), true);
      assert.equal(Buffer.from([...captured].filter((byte) => byte !== 255)).equals(stdout), true);
      assert.equal([...captured].filter((byte) => byte === 255).length, stderr.length);
      assert.equal(
        fs.readFileSync(receipts.artifact(id, 'worker.log')).equals(mode === 'source' ? Buffer.alloc(0) : captured),
        true,
      );
      assert.equal(receipts.latest(id)?.eventId, event.eventId);
      assert.equal((receipts.result(id, event.eventId) as any).text, 'Report');
      assert.equal(receipts.observation(id)?.monitor, 'finished');
      assert.equal(receipts.observation(id)?.worker, null);
      assert.deepEqual(artifactJson(receipts, id, 'output-owner.json'), owner);
      assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
    } finally {
      failure.mockRestore();
    }
  },
);
test(
  'resumed observation retains timeout while stopped producer stderr exceeds its close allowance',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch } = workerFixture('', 20, false, true);
    const id = launch.launchId;
    const bounds = { frameBytes: 1024, readBytes: 64, workBytes: 512 };
    const stdout = Buffer.from(outputFrames());
    const stderr = Buffer.from(Array.from({ length: 3 * bounds.workBytes + 31 }, (_, index) => 128 + (index % 128)));
    assert.ok(stdout.length < bounds.workBytes);
    const owner = { pid: 2147483647, producerPid: 2147483646, state: 'unavailable' };
    stoppedOutput(receipts, id, stdout, stderr, owner);
    const alias = launch.standalone!.logAlias!;
    let previousStderr = 0;
    let previous = Buffer.alloc(0);
    let eventId: string | undefined;
    for (let pass = 0; pass < Math.ceil(stderr.length / bounds.workBytes); pass++) {
      let now = 0;
      const status = (await superviseStandalone(receipts, id, true, bounds, {
        now: () => now,
        identity: async () => null,
        yield: async () => {
          now++;
        },
      })) as any;
      const position = artifactJson(receipts, id, 'capture.json');
      const captured = fs.readFileSync(alias);
      const expectedStderr = Math.min(stderr.length, previousStderr + bounds.workBytes);
      assert.equal(position.sources['stdout.log'].offset, stdout.length);
      assert.equal(position.sources['stderr.log'].offset, expectedStderr);
      assert.equal(captured.length, stdout.length + expectedStderr);
      assert.deepEqual(captured.subarray(0, previous.length), previous);
      assert.deepEqual(Buffer.from([...captured].filter((byte) => byte < 128)), stdout);
      assert.deepEqual(Buffer.from([...captured].filter((byte) => byte >= 128)), stderr.subarray(0, expectedStderr));
      assert.deepEqual(fs.readFileSync(alias), captured);
      const event = receipts.latest(id)!;
      eventId ??= event.eventId;
      assert.equal(event.eventId, eventId);
      assert.equal(event.outcome, 'succeeded');
      assert.equal((receipts.result(id, event.eventId) as any).text, 'Report');
      if (expectedStderr < stderr.length) {
        assert.equal(status.observation.monitor, 'timed-out');
        assert.equal(status.observation.reason, 'The requested log is incomplete. Private output remains available.');
        assert.ok(now < launch.standalone!.deadlineMs);
      } else assert.equal(status.observation.monitor, 'finished');
      assert.equal(status.observation.exitCode, 0);
      assert.equal(status.observation.worker, null);
      previousStderr = expectedStderr;
      previous = captured;
    }
    assert.equal(previousStderr, stderr.length);
    assert.deepEqual(artifactJson(receipts, id, 'output-owner.json'), owner);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  },
);

test.each([
  ['turn.failed', 1, null, 'failed'],
  ['turn.completed', null, 'SIGTERM', 'interrupted'],
] as const)(
  'native report denial preserves the established %s %s %s outcome %s',
  async (type, exitCode, signal, outcome) => {
    const { receipts, launch } = recoveryFixture();
    const id = launch.launchId;
    fs.writeFileSync(receipts.artifact(id, 'stdout.log'), outputFrames().replace('turn.completed', type));
    const report = receipts.artifact(id, 'native.md');
    fs.writeFileSync(report, 'Report');
    receipts.observation(id, { ...receipts.observation(id)!, exitCode, signal });
    const runtime = frozenRuntime();
    await superviseStandalone(receipts, id, true, undefined, runtime);
    const event = receipts.latest(id)!;
    assert.equal(event.outcome, outcome);
    assert.equal(event.availability, 'available');
    const frozen = receipts.result(id, event.eventId);
    let denied = false;
    const failure = denyOpen(
      report,
      () => {
        denied = true;
        return true;
      },
      'EACCES',
      'Report unavailable',
    );
    try {
      await superviseStandalone(receipts, id, true, undefined, runtime);
      assert.equal(denied, true);
      assert.deepEqual(receipts.latest(id), event);
      assert.deepEqual(receipts.result(id, event.eventId), frozen);
    } finally {
      failure.mockRestore();
    }
    await superviseStandalone(receipts, id, true, undefined, runtime);
    assert.equal(receipts.latest(id)?.eventId, event.eventId);
    assert.equal(receipts.status(id).events.length, 1);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  },
);
test.each([
  ['turn.failed', 1, null, 'failed'],
  ['turn.completed', 0, null, 'succeeded'],
  ['turn.completed', null, 'SIGTERM', 'interrupted'],
] as const)(
  'reportless %s recovery publishes changed outcome %s %s %s once',
  { tags: ['subprocess'] },
  async (type, exitCode, signal, outcome) => {
    const { receipts, launch } = workerFixture('', 3);
    const child = providerChild();
    const log = receipts.artifact(launch.launchId, 'stdout.log');
    vi.mocked(childProcess.spawn).mockImplementation(() => {
      queueMicrotask(() => {
        fs.writeFileSync(
          log,
          jsonLines([{ type: 'thread.started', thread_id: session }, { type: 'turn.started' }, { type }]),
        );
        child.emit('close', exitCode, signal);
      });
      return child;
    });
    let now = 0;
    const bounds = smallBounds();
    const initial = superviseStandalone(receipts, launch.launchId, false, bounds, {
      now: () => now,
      identity: async () => null,
      yield: async () => {
        now += launch.standalone!.deadlineMs;
      },
    });
    await initial;
    assert.equal(receipts.observation(launch.launchId)?.monitor, 'timed-out');
    assert.equal(receipts.latest(launch.launchId)?.outcome, 'unknown');
    assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
    const runtime = frozenRuntime();
    await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.outcome, outcome);
    assert.equal(event.availability, 'unavailable');
    assert.equal(event.report, null);
    assert.deepEqual(event.nativeEnding, { type, sessionId: session, messageId: null });
    assert.equal(receipts.status(launch.launchId).events.length, 2);
    await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
    assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
    assert.equal(receipts.status(launch.launchId).events.length, 2);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  },
);
test('recovery retries unavailable identity and keeps same-lifetime launcher provenance through command changes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { receipts, launch, launcher } = recoveryFixture();
  let lookups = 0;
  const pending = superviseStandalone(
    receipts,
    launch.launchId,
    true,
    { frameBytes: 256, readBytes: 17, workBytes: 1024 },
    {
      now: Date.now,
      yield: () => Promise.resolve(),
      identity: async () => {
        lookups++;
        if (lookups === 1) return null;
        if (lookups === 2)
          return { command: 'codex.exe', commandLine: 'codex native transition', startedAt: launcher.startedAt };
        fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), outputFrames());
        fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
        return { command: 'codex.exe', commandLine: 'codex renamed title', startedAt: launcher.startedAt };
      },
    },
  );
  await vi.runAllTimersAsync();
  await pending;
  assert.equal(lookups, 3);
  assert.equal(receipts.observation(launch.launchId)?.monitor, 'finished');
  assert.equal(receipts.observation(launch.launchId)?.worker, null);
  assert.deepEqual(receipts.observation(launch.launchId)?.launcher, launcher);
  const event = receipts.latest(launch.launchId)!;
  assert.equal(event.outcome, 'unknown');
  assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
});

test('failed source pass retains its admitted checkpoint for original-output recovery', async () => {
  const { receipts, launch, launcher } = recoveryFixture();
  const file = receipts.artifact(launch.launchId, 'stdout.log');
  const output = outputFrames();
  const opening = output.indexOf('\n') + 1;
  const prefix = opening + 12;
  const bounds = smallBounds();
  const deadline = receipts.launch(launch.launchId).standalone!.deadlineMs;
  let now = 0;
  const runtime = {
    now: () => now,
    identity: async () => ({ ...launcher, startedAt: 'different-lifetime' }),
    yield: () => Promise.resolve(),
  };
  fs.writeFileSync(file, output.slice(0, opening));
  await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
  const admitted = receipts.scan(launch.launchId);
  assert.equal((admitted as any).offset, opening);
  fs.appendFileSync(file, output.slice(opening, prefix));
  const stat = fs.statSync;
  let failures = 0;
  const failing = vi.spyOn(fs, 'statSync').mockImplementation((...args) => {
    if (args[0] === file) {
      failures++;
      now = deadline;
      throw new Error('Source stat unavailable');
    }
    return Reflect.apply(stat, fs, args);
  });
  await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
  failing.mockRestore();
  assert.equal(failures, 1);
  assert.equal(receipts.latest(launch.launchId), null);
  assert.equal(receipts.observation(launch.launchId)?.monitor, 'unavailable');
  const lease = receipts.monitor(launch.launchId);
  lease.release();
  const retained = receipts.scan(launch.launchId);
  fs.appendFileSync(file, output.slice(prefix));
  fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
  now = 0;
  await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
  const event = receipts.latest(launch.launchId)!;
  assert.ok(event?.report);
  assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
  assert.deepEqual(retained, admitted);
  assert.deepEqual(receipts.observation(launch.launchId)?.launcher, launcher);
  assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
  assert.equal(fs.readFileSync(file, 'utf8'), output);
});

test('absent launcher retains a valid JSON prefix for continuing original output', async () => {
  const { receipts, launch, launcher } = recoveryFixture();
  const absent = { ...launcher, pid: 2147483647 };
  receipts.observation(launch.launchId, { ...receipts.observation(launch.launchId)!, launcher: absent });
  const spawn = vi.spyOn(childProcess, 'spawn');
  const kill = process.kill;
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === absent.pid) throw Object.assign(new Error('Launcher absent'), { code: 'ESRCH' });
    return kill(pid, signal);
  });
  const file = receipts.artifact(launch.launchId, 'stdout.log');
  const output = outputFrames();
  const prefix = output.indexOf('Report') + 2;
  fs.writeFileSync(file, output.slice(0, prefix));
  const bounds = smallBounds();
  const runtime = frozenRuntime();
  await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
  assert.equal(receipts.latest(launch.launchId), null);
  const saved = receipts.scan(launch.launchId) as any;
  const lease = receipts.monitor(launch.launchId);
  lease.release();
  fs.appendFileSync(file, output.slice(prefix));
  fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
  await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
  const event = receipts.latest(launch.launchId)!;
  assert.ok(event?.report);
  assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
  assert.equal(event.outcome, 'unknown');
  assert.equal(saved.offset, prefix);
  assert.equal(saved.frames.invalid, false);
  assert.equal(
    Buffer.from(saved.pending.data, 'base64').toString(),
    output.slice(output.lastIndexOf('\n', prefix) + 1, prefix),
  );
  assert.equal(saved.pending.discarded, false);
  assert.deepEqual(receipts.observation(launch.launchId)?.launcher, absent);
  assert.equal(receipts.observation(launch.launchId)?.worker, null);
  assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
  assert.equal(receipts.observation(launch.launchId)?.signal, null);
  assert.equal(fs.readFileSync(file, 'utf8'), output);
  assert.equal(spawn.mock.calls.length, 0);
});

test('supervisor timeout retains captured signal and output-read reason', { tags: ['subprocess'] }, async () => {
  const { receipts, launch } = workerFixture('', 3);
  const child = providerChild();
  vi.spyOn(childProcess, 'spawn').mockImplementation(() => {
    queueMicrotask(() => {
      fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), '{"type":"progress"}\n'.repeat(40));
      child.emit('close', null, 'SIGTERM');
    });
    return child;
  });
  let now = 0;
  const supervised = superviseStandalone(receipts, launch.launchId, false, smallBounds(), {
    now: () => now,
    identity: standaloneProcessIdentity,
    yield: async () => {
      now++;
    },
  });
  await supervised;
  const observation = receipts.observation(launch.launchId)!;
  assert.equal(observation.monitor, 'timed-out');
  assert.equal(observation.signal, 'SIGTERM');
  assert.equal(observation.exitCode, null);
  assert.equal(observation.reason, 'Observation timed out before all worker output was read.');
  assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
});

test(
  'fresh close retains real exit and bounds output work before later complete recovery',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, release } = workerFixture(
      `for(let i=0;i<40;i++)console.log(JSON.stringify({type:'progress',text:'x'.repeat(80)}));`,
      10_000,
      false,
      true,
    );
    fs.writeFileSync(release, 'finish');
    const bounds = smallBounds();
    await superviseStandalone(receipts, launch.launchId, false, bounds);
    assert.equal(receipts.observation(launch.launchId)?.monitor, 'timed-out');
    assert.equal(receipts.observation(launch.launchId)?.exitCode, 0);
    assert.equal(
      receipts.observation(launch.launchId)?.reason,
      'The requested log is incomplete. Private output remains available.',
    );
    const pending = receipts.latest(launch.launchId)!;
    assert.equal(pending.availability, 'pending');
    const worker = receipts.observation(launch.launchId)?.worker;
    const launcher = receipts.observation(launch.launchId)?.launcher;
    const spawns = vi.mocked(childProcess.spawn).mock.calls.length;
    const stdout = fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log'));
    const stderr = fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log'));
    const log = launch.standalone!.logAlias!;
    const capturePosition = () => {
      const capture = receipts.capture(launch.launchId);
      try {
        return { stdout: capture.cursor('stdout.log').offset, stderr: capture.cursor('stderr.log').offset };
      } finally {
        capture.close();
      }
    };
    let captured = capturePosition();
    let expected = fs.readFileSync(log);
    assert.equal(captured.stderr, stderr.length);
    const diagnostic = expected.indexOf(stderr);
    assert.ok(diagnostic >= 0);
    assert.deepEqual(
      Buffer.concat([expected.subarray(0, diagnostic), expected.subarray(diagnostic + stderr.length)]),
      stdout.subarray(0, captured.stdout),
    );
    assert.deepEqual(fs.readFileSync(log), expected);
    let position = 0;
    for (let attempt = 0; attempt < 20 && receipts.latest(launch.launchId)?.availability !== 'available'; attempt++) {
      let now = 0;
      await superviseStandalone(receipts, launch.launchId, true, bounds, {
        now: () => now,
        identity: async () => null,
        yield: async () => {
          if (((receipts.scan(launch.launchId) as any)?.offset ?? 0) > position) now += launch.standalone!.deadlineMs;
        },
      });
      const saved = receipts.scan(launch.launchId) as any;
      assert.ok(saved.offset > position);
      assert.ok(saved.offset - position <= bounds.workBytes);
      position = saved.offset;
      const next = capturePosition();
      assert.ok(next.stdout >= captured.stdout && next.stderr >= captured.stderr);
      if (captured.stdout < stdout.length || captured.stderr < stderr.length)
        assert.ok(next.stdout > captured.stdout || next.stderr > captured.stderr);
      assert.ok(next.stdout - captured.stdout <= bounds.workBytes);
      assert.ok(next.stderr - captured.stderr <= bounds.workBytes);
      expected = Buffer.concat([
        expected,
        stdout.subarray(captured.stdout, next.stdout),
        stderr.subarray(captured.stderr, next.stderr),
      ]);
      assert.deepEqual(fs.readFileSync(log), expected);
      captured = next;
    }
    assert.deepEqual(captured, { stdout: stdout.length, stderr: stderr.length });
    assert.equal(expected.length, stdout.length + stderr.length);
    assert.equal(fs.statSync(receipts.artifact(launch.launchId, 'worker.log')).size, 0);
    assert.deepEqual(receipts.observation(launch.launchId)?.worker, worker);
    assert.deepEqual(receipts.observation(launch.launchId)?.launcher, launcher);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, spawns);
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.outcome, 'succeeded');
    assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
    const before = receipts.result(launch.launchId, event.eventId);
    fs.unlinkSync(receipts.artifact(launch.launchId, 'stdout.log'));
    await superviseStandalone(receipts, launch.launchId, true, bounds);
    assert.deepEqual(receipts.result(launch.launchId, event.eventId), before);
    assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
    assert.equal(receipts.observation(launch.launchId)?.monitor, 'unavailable');
  },
);

test.each(['unavailable', 'absent'] as const)(
  'bounded %s-worker recovery yields at the deadline and resumes past an incomplete frame',
  async (lookup) => {
    const { receipts, launch, launcher } = recoveryFixture();
    if (lookup === 'absent')
      receipts.observation(launch.launchId, {
        ...receipts.observation(launch.launchId)!,
        launcher: { ...launcher, pid: 2147483647 },
      });
    const log = receipts.artifact(launch.launchId, 'stdout.log');
    const output =
      Array.from({ length: 4 }, () => JSON.stringify({ type: 'progress', text: 'x'.repeat(180) }) + '\n').join('') +
      outputFrames();
    const bounds = smallBounds();
    assert.ok(Buffer.byteLength(output) > 2 * bounds.workBytes);
    fs.writeFileSync(log, output);
    fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
    let now = 0;
    const runtime = {
      now: () => now,
      identity: async () => {
        now += launch.standalone!.deadlineMs;
        return null;
      },
      yield: async () => {
        now += 8_640_000;
      },
    };
    await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
    assert.equal(receipts.observation(launch.launchId)?.monitor, 'timed-out');
    assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
    assert.equal(receipts.latest(launch.launchId), null);
    const first = receipts.scan(launch.launchId) as any;
    let position = first.offset;
    assert.ok(position > 0 && position <= 170);
    assert.ok(position < Buffer.byteLength(output.slice(0, output.indexOf('\n') + 1)));
    assert.equal(Buffer.from(first.pending.data, 'base64').length, position);
    let observations = 1;
    for (let attempt = 0; attempt < 100 && !receipts.latest(launch.launchId)?.report; attempt++) {
      await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
      observations++;
      const saved = receipts.scan(launch.launchId) as any;
      assert.ok(saved.offset > position);
      assert.ok(saved.offset - position <= bounds.workBytes);
      position = saved.offset;
    }
    assert.ok(observations > 2);
    const event = receipts.latest(launch.launchId)!;
    assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
    const claim = receipts.claim(launch.launchId, event.eventId, 'a'.repeat(24), 'fixture') as any;
    receipts.ack(launch.launchId, event.eventId, 'a'.repeat(24), 'fixture', claim.token, 'Read');
    const frozen = receipts.result(launch.launchId, event.eventId);
    await superviseStandalone(receipts, launch.launchId, true, bounds);
    assert.deepEqual(receipts.result(launch.launchId, event.eventId), frozen);
    assert.equal(receipts.latest(launch.launchId)?.eventId, event.eventId);
  },
);

test.each([null, 'SIGTERM'] as const)(
  'fresh close yields within its finite deadline while retaining captured ending %s',
  async (signal) => {
    const { options } = receiptsFixture();
    const home = options.cwd;
    const descriptor = fs.openSync(path.join(home, 'output.log'), 'w');
    let now = 0;
    let reads = 0;
    const child = new ChildProcess();
    try {
      const observed = observeProcess(
        child,
        { ...options, deadlineMs: 3 },
        () => {},
        descriptor,
        descriptor,
        function* () {
          for (let i = 0; i < 40; i++) {
            reads++;
            yield Buffer.from('{"type":"progress"}\n');
          }
        },
        { frameBytes: 256, readBytes: 64, workBytes: 512 },
        {
          now: () => now,
          identity: standaloneProcessIdentity,
          yield: async () => {
            now++;
          },
        },
      );
      child.emit('close', signal ? null : 0, signal);
      const ending = await observed;
      assert.equal(ending.timedOut, true);
      assert.equal(ending.exitCode, signal ? null : 0);
      assert.equal(ending.signal, signal);
      assert.ok(reads <= 4);
    } finally {
      fs.closeSync(descriptor);
    }
  },
);

test.each(['replacement', 'truncation', 'missing'] as const)(
  'saved output position rejects log %s without publishing cached final evidence',
  async (change) => {
    const { receipts, launch } = recoveryFixture();
    const file = receipts.artifact(launch.launchId, 'stdout.log');
    fs.writeFileSync(file, outputFrames());
    const bounds = smallBounds();
    const runtime = {
      now: () => 0,
      identity: async () => ({ command: 'node', commandLine: 'node', startedAt: 'different-lifetime' }),
      yield: () => Promise.resolve(),
    };
    await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
    assert.equal((receipts.scan(launch.launchId) as any).offset, fs.statSync(file).size);
    const initial = receipts.latest(launch.launchId)!;
    assert.equal(initial.outcome, 'unknown');
    assert.equal(initial.availability, 'unavailable');
    assert.equal(initial.report, null);
    if (change === 'replacement') {
      fs.renameSync(file, file + '.original');
      fs.writeFileSync(file, outputFrames());
    } else if (change === 'truncation') fs.truncateSync(file, 0);
    else fs.unlinkSync(file);
    fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
    await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
    assert.deepEqual(receipts.latest(launch.launchId), initial);
    assert.equal(receipts.observation(launch.launchId)?.monitor, 'unavailable');
    const lease = receipts.monitor(launch.launchId);
    lease.release();
  },
);

test('snapshot EOF growth continues within the same work allowance', async () => {
  const { receipts, launch, launcher } = recoveryFixture();
  const file = receipts.artifact(launch.launchId, 'stdout.log');
  const progress = '{"type":"progress"}\n';
  fs.writeFileSync(file, progress);
  let yields = 0;
  await superviseStandalone(
    receipts,
    launch.launchId,
    true,
    { frameBytes: 256, readBytes: 512, workBytes: 1024 },
    {
      now: () => 0,
      identity: async () => launcher,
      yield: async () => {
        yields++;
        if (yields === 1) fs.appendFileSync(file, progress);
        if (yields === 2) {
          fs.appendFileSync(file, outputFrames());
          fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
        }
      },
    },
  );
  assert.equal(receipts.observation(launch.launchId)?.monitor, 'finished');
  assert.equal(yields, 3);
  assert.deepEqual(receipts.observation(launch.launchId)?.launcher, launcher);
  const event = receipts.latest(launch.launchId)!;
  assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
});

test.each(['malformed', 'oversized'] as const)('bounded partial %s output never publishes a report', async (kind) => {
  const { receipts, launch, launcher } = recoveryFixture();
  receipts.observation(launch.launchId, {
    ...receipts.observation(launch.launchId)!,
    launcher: { ...launcher, pid: 2147483647 },
  });
  fs.writeFileSync(
    receipts.artifact(launch.launchId, 'stdout.log'),
    (kind === 'malformed' ? '{bad}\n' : 'x'.repeat(400) + '\n') + outputFrames(),
  );
  fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
  let now = 0;
  const bounds = smallBounds();
  const runtime = {
    now: () => now,
    identity: async () => null,
    yield: async () => {
      now += 8_640_000;
    },
  };
  const file = receipts.artifact(launch.launchId, 'stdout.log');
  for (
    let attempt = 0;
    attempt < 20 && (receipts.scan(launch.launchId) as any)?.offset !== fs.statSync(file).size;
    attempt++
  )
    await superviseStandalone(receipts, launch.launchId, true, bounds, runtime);
  assert.equal((receipts.scan(launch.launchId) as any).offset, fs.statSync(file).size);
  assert.equal(receipts.latest(launch.launchId), null);
  assert.ok(fs.readFileSync(file, 'utf8').endsWith(outputFrames()));
});

test.each([1, 999] as const)('checkpoint version %s remains compatible', async (version) => {
  const { receipts, launch } = recoveryFixture();
  fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), outputFrames());
  fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
  receipts.scan(launch.launchId, {
    version,
    offset: 0,
    identity: '',
    frames: new StandaloneFrames('codex', null).snapshot(),
  });
  await superviseStandalone(
    receipts,
    launch.launchId,
    true,
    { frameBytes: 256, readBytes: 17, workBytes: 1024 },
    {
      now: () => 0,
      identity: async () => ({ command: 'node', commandLine: 'node', startedAt: 'different' }),
      yield: () => Promise.resolve(),
    },
  );
  const event = receipts.latest(launch.launchId)!;
  assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
});

test.each([null, 'SIGTERM'] as const)('exact-budget EOF retains captured ending %s', async (signal) => {
  const { receipts, launch } = recoveryFixture();
  const output = outputFrames();
  fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), output);
  fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
  receipts.observation(launch.launchId, {
    ...receipts.observation(launch.launchId)!,
    exitCode: signal ? null : 0,
    signal,
  });
  await superviseStandalone(receipts, launch.launchId, true, {
    frameBytes: 256,
    readBytes: 17,
    workBytes: Buffer.byteLength(output),
  });
  assert.equal(receipts.observation(launch.launchId)?.monitor, 'finished');
  assert.equal(receipts.observation(launch.launchId)?.reason, undefined);
  assert.equal(receipts.observation(launch.launchId)?.signal, signal);
  const event = receipts.latest(launch.launchId)!;
  assert.equal(event.outcome, signal ? 'interrupted' : 'succeeded');
});

test('fresh close at exact-budget EOF completes its original report', async () => {
  const { options } = receiptsFixture();
  const descriptor = fs.openSync(path.join(options.cwd, 'output.log'), 'w');
  const child = new ChildProcess();
  const output = Buffer.from(outputFrames());
  try {
    const observed = observeProcess(
      child,
      options,
      () => {},
      descriptor,
      descriptor,
      function* () {
        yield output;
        return true;
      },
      { frameBytes: 256, readBytes: output.length, workBytes: output.length },
      {
        now: () => 0,
        identity: standaloneProcessIdentity,
        yield: () => Promise.resolve(),
      },
    );
    child.emit('close', 0, null);
    const ending = await observed;
    assert.equal(ending.timedOut, undefined);
    assert.equal(ending.frames.finish(ending.exitCode, ending.signal, 'Report').text, 'Report');
  } finally {
    fs.closeSync(descriptor);
  }
});

function backgroundFixture(
  logged = false,
  env = process.env,
  prompt = 'Review this folder.',
  launchArgs: string[] = [],
) {
  const { home, args } = fixture();
  fs.writeFileSync(path.join(home, 'prompt.txt'), prompt);
  const options = parseRun(
    [...withProvider(args, 'claude'), ...(logged ? ['--log', path.join(home, 'native.log')] : []), ...launchArgs],
    env,
  ).options;
  const script = path.join(home, 'native claude.cjs');
  const calls = path.join(home, 'calls.jsonl');
  fs.writeFileSync(
    script,
    `const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({args,cwd:process.cwd()})+'\\n');if(args.includes('--bg')){process.stdin.resume();process.stdin.on('end',()=>console.log('backgrounded \u00b7 deadbeef \u00b7 ${options.name}'));}else if(args[0]==='agents')console.log(JSON.stringify([{id:'deadbeef',sessionId:'${session}',state:'stopped',pid:123}]));else if(args[0]==='logs')process.stdout.write(Buffer.from([110,97,116,105,118,101,0,255]));`,
  );
  const receipts = new DispatchReceipts(home);
  const launch = admit(
    receipts,
    { ...options, command: process.execPath, args: [script, ...options.args] },
    { prompt, completion: 'manual' },
  );
  return { receipts, launch, options, script, calls };
}

test.each(['matching', 'different'] as const)(
  'CRLF prompt-file background response accepts only %s content',
  { tags: ['subprocess'] },
  async (kind) => {
    const { home } = fixture();
    const prompt = 'Review this folder.\r\n';
    const { receipts, launch, options, script } = backgroundFixture(
      false,
      {
        ...process.env,
        ARC_PROJECTS_ROOT: path.join(home, 'projects'),
      },
      prompt,
    );
    receipts.background(launch.launchId, 'deadbeef');
    observe(receipts, launch.launchId);
    const source = transcript(options, [
      claudeUser(kind === 'matching' ? prompt : 'Review another folder.\r\n'),
      claudeAnswer('Completed report'),
    ]);
    const registry = nativeRegistry();
    registry.mockImplementation((_command, args) => {
      assert.equal(registry.mock.calls.length, 1, 'Registry invocation bound exceeded.');
      assert.deepEqual(args, [script, 'agents', '--json']);
      return registryReply(JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'done', pid: 123 }]));
    });
    await superviseStandalone(receipts, launch.launchId, true, {
      frameBytes: 256,
      readBytes: 17,
      workBytes: 1024,
    });
    assert.equal(receipts.input(launch.launchId), prompt);
    assert.equal(launch.promptSha256, payloadSha256(prompt));
    assert.equal(Buffer.byteLength(receipts.input(launch.launchId)), Buffer.byteLength(prompt));
    assert.equal(receipts.observation(launch.launchId)?.sessionId, session);
    const event = receipts.latest(launch.launchId)!;
    if (kind === 'different') {
      assert.equal(event.report, null, 'Different prompt content must not publish a report.');
      assert.equal(event.availability, 'pending');
      return;
    }
    assert.equal(event.availability, 'available', 'The CRLF prompt must publish its completed report.');
    assert.equal(event.outcome, 'succeeded');
    assert.equal((receipts.result(launch.launchId, event.eventId) as { text: string }).text, 'Completed report');
    fs.writeFileSync(source, 'Changed transcript');
    assert.equal((receipts.result(launch.launchId, event.eventId) as { text: string }).text, 'Completed report');
  },
);

test(
  'mixed native session lists retain the launch-bound job and completed report',
  { tags: ['subprocess'] },
  async () => {
    const { home } = fixture();
    const { receipts, launch, options, script } = backgroundFixture(false, {
      ...process.env,
      ARC_PROJECTS_ROOT: path.join(home, 'projects'),
    });
    receipts.background(launch.launchId, 'deadbeef');
    observe(receipts, launch.launchId);
    const source = transcript(options, [claudeUser('Review this folder.')]);
    const registry = nativeRegistry();
    registry.mockImplementation((_command, args, settings) => {
      const call = registry.mock.calls.length;
      assert.ok(call <= 3, 'Registry invocation bound exceeded.');
      assert.deepEqual(args, [script, 'agents', '--json']);
      assert.equal(settings?.timeout, 20_000);
      assert.equal(settings?.maxBuffer, 4 * 1024 * 1024);
      if (call === 2) fs.appendFileSync(source, jsonLines([claudeAnswer('Completed report')]));
      const stdout = JSON.stringify([
        { pid: 456, cwd: options.cwd, kind: 'interactive', startedAt: transcriptTime, status: 'busy' },
        { id: 'deadbeef', sessionId: session, state: call === 1 ? 'working' : 'done', pid: 123 },
      ]);
      return registryReply(stdout);
    });
    vi.useFakeTimers();
    const pending = superviseStandalone(receipts, launch.launchId, true, {
      frameBytes: 256,
      readBytes: 17,
      workBytes: 1024,
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await pending;
    const observation = receipts.observation(launch.launchId)!;
    assert.equal(
      observation.sessionId === session,
      true,
      'Launch-bound job must remain observable beside interactive sessions.',
    );
    assert.equal(registry.mock.calls.length, 2);
    assert.equal(observation.monitor, 'finished');
    assert.equal(observation.worker, null);
    assert.equal(observation.exitCode, null);
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.outcome, 'succeeded');
    assert.equal(event.availability, 'available');
    assert.equal((receipts.result(launch.launchId, event.eventId) as { text: string }).text, 'Completed report');
  },
);

test.each(['exit', 'timeout', 'parse', 'shape', 'spawn'] as const)(
  'background observation retains registry failure causes for %s',
  { tags: ['subprocess'] },
  async (kind) => {
    const { receipts, launch, script } = backgroundFixture();
    receipts.background(launch.launchId, 'deadbeef');
    observe(receipts, launch.launchId);
    const registry = nativeRegistry();
    registry.mockImplementation((_command, args, settings) => {
      assert.ok(registry.mock.calls.length <= 3, 'Registry invocation bound exceeded.');
      assert.deepEqual(args, [script, 'agents', '--json']);
      assert.equal(settings?.timeout, 20_000);
      assert.equal(settings?.maxBuffer, 4 * 1024 * 1024);
      const error = Object.assign(new Error('Native command failed'), {
        code: kind === 'exit' ? 7 : 'ENOENT',
        killed: kind === 'timeout',
        stderr: 'native diagnostic ' + 'x'.repeat(700),
      });
      const response =
        kind === 'parse' || kind === 'shape'
          ? Promise.resolve({ stdout: kind === 'parse' ? '{broken' : '{}', stderr: '' })
          : Promise.reject(error);
      return registryReply(response);
    });
    vi.useFakeTimers();
    const pending = superviseStandalone(receipts, launch.launchId, true);
    await vi.advanceTimersByTimeAsync(6_000);
    await pending;
    const observation = receipts.observation(launch.launchId)!;
    const expected = {
      exit: 'exited with code 7',
      timeout: 'timed out',
      parse: 'invalid JSON',
      shape: 'invalid session list',
      spawn: 'could not start (ENOENT)',
    }[kind];
    assert.equal(observation.reason?.includes(expected), true, 'Registry failure cause must survive observation.');
    assert.ok(observation.reason!.length < 512);
    if (kind === 'exit' || kind === 'timeout' || kind === 'spawn')
      assert.equal(observation.reason!.includes('native diagnostic'), true);
    assert.equal(registry.mock.calls.length, 3);
    assert.equal(observation.monitor, 'unavailable');
    assert.equal(observation.worker, null);
    assert.equal(observation.sessionId, null);
    assert.equal(observation.exitCode, null);
    assert.equal(receipts.latest(launch.launchId)?.outcome, 'unknown');
    assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
  },
);

test(
  'legacy background receipts refuse colliding native roots while saved reports remain readable',
  { tags: ['subprocess'] },
  async () => {
    const { home } = fixture();
    const roots = [path.join(home, 'original'), path.join(home, 'later')];
    const { receipts, launch: template, options, script } = backgroundFixture(true, { CLAUDE_BIN: process.execPath });
    const calls = roots.map((root) => path.join(root, 'actions.jsonl'));
    for (const root of roots) {
      fs.mkdirSync(root);
      fs.writeFileSync(
        path.join(root, 'agents.json'),
        JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'stopped' }]),
      );
    }
    fs.writeFileSync(
      script,
      `const fs=require('node:fs');const path=require('node:path');const root=process.env.CLAUDE_CONFIG_DIR;fs.appendFileSync(path.join(root,'actions.jsonl'),JSON.stringify(process.argv.slice(2))+'\\n');console.log(fs.readFileSync(path.join(root,'agents.json'),'utf8'));`,
    );
    const legacy = () => {
      const launch = receipts.reserve({
        ...template,
        standalone: { ...template.standalone!, env: undefined },
      });
      receipts.input(launch.launchId, 'Review this folder.');
      receipts.background(launch.launchId, 'deadbeef');
      observe(receipts, launch.launchId);
      return launch;
    };
    const pending = legacy();
    const saved = legacy();
    const event = publishAvailable(receipts, saved.launchId, 'succeeded', 'Retained saved report');
    const opened: string[] = [];
    const open = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation((file, ...rest) => {
      if (roots.some((root) => String(file).startsWith(root))) opened.push(String(file));
      return open(file, ...rest);
    });
    for (const root of roots) {
      vi.stubEnv('CLAUDE_CONFIG_DIR', root);
      vi.stubEnv('ARC_PROJECTS_ROOT', root);
      for (const action of ['logs', 'attach', 'stop'] as const) {
        await assert.rejects(
          runBackgroundManagement(action, [pending.launchId], receipts),
          /original Claude configuration is unavailable/,
        );
        await assert.rejects(
          runBackgroundManagement(action, [saved.launchId], receipts),
          /original Claude configuration is unavailable/,
        );
      }
      await assert.rejects(
        superviseStandalone(receipts, pending.launchId, true),
        /original Claude configuration is unavailable/,
      );
      await assert.rejects(
        produceStandaloneOutput(receipts, pending.launchId),
        /original Claude configuration is unavailable/,
      );
      await superviseStandalone(receipts, saved.launchId, true);
      assert.equal((receipts.result(saved.launchId, event.eventId) as any).text, 'Retained saved report');
      assert.equal(receipts.status(saved.launchId).events.length, 1);
    }
    assert.deepEqual(opened, []);
    assert.equal(
      calls.some((file) => fs.existsSync(file)),
      false,
    );
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
    assert.equal(fs.existsSync(options.logAlias!), false);
  },
);

test(
  'background management and recovery retain the launch context across different callers',
  { tags: ['subprocess'] },
  async () => {
    const { home } = fixture();
    const selected = {
      ...process.env,
      CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
      CODEX_HOME: path.join(home, 'codex'),
      ARC_PROJECTS_ROOT: path.join(home, 'projects'),
      CODEX_MANAGED_PACKAGE_ROOT: path.join(home, 'package'),
    };
    const { receipts, launch, options, script, calls } = backgroundFixture(true, selected, undefined, [
      '--cache-lifetime',
      '1h',
    ]);
    const keys = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'ARC_PROJECTS_ROOT', 'CODEX_MANAGED_PACKAGE_ROOT'];
    fs.writeFileSync(
      script,
      `const fs=require('node:fs');const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({args,env:Object.fromEntries(${JSON.stringify(keys)}.map(k=>[k,process.env[k]]))})+'\\n');
if(args.includes('--bg')){process.stdin.resume();process.stdin.on('end',()=>console.log('backgrounded · deadbeef · ${options.name}'));}
else if(args[0]==='agents')console.log(JSON.stringify([{id:'deadbeef',sessionId:'${session}',state:'stopped',pid:123}]));
else if(args[0]==='logs')console.log('Native output');`,
    );
    for (const key of keys) vi.stubEnv(key, path.join(home, 'foreign'));
    await superviseStandalone(receipts, launch.launchId, false);
    for (const action of ['logs', 'attach', 'stop'] as const)
      await runBackgroundManagement(action, [launch.launchId], receipts, () => 'inherit');
    await produceStandaloneOutput(receipts, launch.launchId);
    assert.match(fs.readFileSync(options.logAlias!, 'utf8'), /Native output/);
    transcript(
      options,
      [claudeUser('Review this folder.'), claudeAnswer('Original context report')],
      selected.ARC_PROJECTS_ROOT,
    );
    await superviseStandalone(receipts, launch.launchId, true);
    const event = receipts.latest(launch.launchId)!;
    assert.equal(event.availability, 'available');
    assert.equal((receipts.result(launch.launchId, event.eventId) as { text: string }).text, 'Original context report');
    const nativeCalls = readJsonLines(calls);
    assert.deepEqual(
      nativeCalls.map((call) => (call.args.includes('--bg') ? '--bg' : call.args[0])),
      ['--bg', 'agents', 'logs', 'logs', 'attach', 'stop', 'agents', 'logs', 'agents', 'logs'],
    );
    assert.deepEqual(valuesAfter(nativeCalls[0].args, '--settings'), ['{"env":{"CLAUDE_CODE_PROMPT_CACHE_TTL":"1h"}}']);
    for (const call of nativeCalls) {
      assert.deepEqual(call.env, Object.fromEntries(keys.map((key) => [key, selected[key as keyof typeof selected]])));
      if (call.args.includes('--bg')) continue;
      assert.ok(!call.args.includes('--settings'));
      if (call.args[0] !== 'agents') assert.equal(call.args[1], 'deadbeef');
    }
  },
);

test(
  'attended Claude opens only its bound launch and preserves results when terminal attach fails',
  { tags: ['subprocess'] },
  async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    for (const fails of [false, true]) {
      const { home } = fixture();
      for (const file of ['git.exe', 'wt.exe', 'bash.exe']) fs.writeFileSync(path.join(home, file), '');
      vi.stubEnv('PATH', home);
      vi.stubEnv('DISPATCH_CLI_BASH', path.join(home, 'bash.exe'));
      vi.stubEnv('TMUX', 'owned');
      const { receipts, launch, options, script, calls } = backgroundFixture();
      const terminal = new ChildProcess();
      vi.spyOn(terminal, 'unref').mockImplementation(() => {});
      const terminalCalls: string[][] = [];
      vi.mocked(childProcess.spawn).mockImplementation((command, args, spawnOptions) => {
        if (command === process.execPath) return actual.spawn(command, args as string[], spawnOptions);
        assert.equal(receipts.background(launch.launchId), 'deadbeef');
        terminalCalls.push(args as string[]);
        queueMicrotask(() =>
          fails ? terminal.emit('error', new Error('terminal unavailable')) : terminal.emit('spawn'),
        );
        return terminal;
      });
      await runSupervisor(launch.launchId, true, receipts, path.join(options.cwd, 'arc.cjs'));
      assert.equal(terminalCalls.length, 1);
      const attend = fs.readFileSync(receipts.artifact(launch.launchId, 'attend.sh'), 'utf8');
      assert.ok(attend.includes(`'dispatch' 'attach' '${launch.launchId}'`));
      assert.equal(receipts.background(launch.launchId), 'deadbeef');
      assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
      assert.equal(receipts.observation(launch.launchId)?.worker, null);
      assert.equal(receipts.latest(launch.launchId)?.outcome, 'interrupted');
      const nativeCalls = readJsonLines(calls);
      assert.equal(nativeCalls.filter((call) => call.args.includes('--bg')).length, 1);
      assert.equal(nativeCalls[0].args[0], '--bg');
      assert.equal(script, path.join(options.cwd, 'native claude.cjs'));
      if (fails)
        assert.match(
          fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log'), 'utf8'),
          /terminal did not open/,
        );
    }
  },
);

test('an attended terminal spawn failure returns its reserved identity without a replacement', async () => {
  const { home, args } = fixture();
  const receipts = new DispatchReceipts(home);
  vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
    const child = new ChildProcess();
    queueMicrotask(() => child.emit('error', new Error('terminal unavailable')));
    return child;
  });
  const result = JSON.parse(
    await runStandalone([...args, '--attach'], 'arc.cjs', {
      receipts,
      platform: 'linux',
      env: { CODEX_BIN: process.execPath, TMUX: 'owned' },
    }),
  );
  assert.equal(result.state, 'accepted-with-errors');
  assert.equal(receipts.launch(result.launchId).transport, 'standalone');
  assert.equal(receipts.latest(result.launchId)?.outcome, 'unknown');
  assert.equal(receipts.observation(result.launchId), null);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
});

test(
  'successful background launch binds native management without treating a job ID or registry PID as a session',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, script, options, calls } = backgroundFixture();
    await superviseStandalone(receipts, launch.launchId, false);
    assert.equal(receipts.background(launch.launchId), 'deadbeef');
    assert.equal(receipts.observation(launch.launchId)?.sessionId, session);
    assert.equal(receipts.standaloneSession(launch.launchId), session);
    assert.equal(receipts.observation(launch.launchId)?.worker, null);
    assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
    for (const action of ['logs', 'attach', 'stop'] as const) {
      assert.equal(findCommand(['dispatch', action])?.action, `standalone-${action}`);
      assert.deepEqual(backgroundCommand(receipts, launch.launchId, action), {
        command: process.execPath,
        args: [script, action, 'deadbeef'],
        cwd: options.cwd,
      });
      const result = JSON.parse(await runBackgroundManagement(action, [launch.launchId], receipts, () => 'inherit'));
      assert.equal(result.status, 'completed');
    }
    const nativeCalls = readJsonLines(calls);
    assert.deepEqual(
      nativeCalls.slice(-3),
      ['logs', 'attach', 'stop'].map((action) => ({ args: [action, 'deadbeef'], cwd: options.cwd })),
    );
    assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
    assert.throws(() => receipts.background(launch.launchId, 'badc0ffe'), /cannot change/);
    await assert.rejects(runBackgroundManagement('stop', ['deadbeef'], receipts));
    await assert.rejects(runBackgroundManagement('stop', [launch.launchId, 'badc0ffe'], receipts));
    assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 5);
  },
);

test('the Windows console supplies the terminal input that the editor executable lost', () => {
  const opened: string[][] = [];
  const open = (...args: string[]) => {
    opened.push(args);
    return 7;
  };
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    assert.equal(terminalInput(platform, { input: true, output: true }, open), 'inherit');
    assert.equal(terminalInput(platform, { input: false, output: false }, open), undefined);
  }
  for (const platform of ['darwin', 'linux'] as const)
    assert.equal(terminalInput(platform, { input: false, output: true }, open), undefined);
  assert.deepEqual(opened, []);
  assert.equal(terminalInput('win32', { input: false, output: true }, open), 7);
  assert.deepEqual(opened, [['\\\\.\\CONIN$', 'r+']]);
  const missing = () => {
    throw new Error('ENOENT');
  };
  assert.equal(terminalInput('win32', { input: false, output: true }, missing), undefined);
});

test('attach refuses without a terminal and starts no Claude process', { tags: ['subprocess'] }, async () => {
  const { receipts, launch, calls } = backgroundFixture();
  await superviseStandalone(receipts, launch.launchId, false);
  const before = readJsonLines(calls).length;
  vi.spyOn(process, 'stdout', 'get').mockReturnValue({ isTTY: false } as typeof process.stdout);
  await assert.rejects(runBackgroundManagement('attach', [launch.launchId], receipts), /Attach needs a terminal/);
  assert.equal(readJsonLines(calls).length, before);
});

test.each(['missing', 'ambiguous', 'nonzero', 'signal', 'deadline'] as const)(
  'background %s acknowledgment grants no management ownership',
  { tags: ['subprocess'] },
  (kind) => {
    const { receipts, launch, options } = backgroundFixture();
    const output = `backgrounded \u00b7 deadbeef \u00b7 ${options.name}`;
    const backgroundId = bindBackgroundLaunch(receipts, launch.launchId, {
      exitCode: kind === 'nonzero' ? 1 : 0,
      signal: kind === 'signal' ? 'SIGTERM' : null,
      timedOut: kind === 'deadline',
      backgroundOutput: kind === 'missing' ? '' : kind === 'ambiguous' ? output + '\n' + output : output,
    });
    assert.equal(backgroundId, null);
    for (const action of ['logs', 'attach', 'stop', 'rm'] as const)
      assert.throws(() => backgroundCommand(receipts, launch.launchId, action), /identity is unavailable/);
    assert.equal(receipts.background(launch.launchId), null);
  },
);

const claudeRefusal =
  'Workspace not trusted. Run `claude` in C:\\work\\new once and accept the trust prompt, then retry.';
const codexRefusal = 'Not inside a trusted directory and --skip-git-repo-check was not specified.';
test.each([
  { name: 'Claude refusal', provider: 'claude', stderr: claudeRefusal, outcome: 'failed' },
  { name: 'native Codex refusal', provider: 'codex', identity: 'native', stderr: codexRefusal, outcome: 'failed' },
  { name: 'launcher Codex refusal', provider: 'codex', identity: 'launcher', stderr: codexRefusal, outcome: 'failed' },
  { name: 'native Codex message', provider: 'codex', identity: 'native', stderr: 'Error: model unavailable' },
  { name: 'launcher Codex message', provider: 'codex', identity: 'launcher', stderr: 'Error: model unavailable' },
  { name: 'Claude message', provider: 'claude', stderr: 'Error: login required' },
  { name: 'acknowledged Claude refusal', provider: 'claude', stderr: claudeRefusal, stdout: 'acknowledged' },
  { name: 'incomplete Claude refusal', provider: 'claude', stderr: claudeRefusal, tail: 'x'.repeat(65 * 1024) },
  {
    name: 'acknowledged native Codex refusal',
    provider: 'codex',
    identity: 'native',
    stderr: codexRefusal,
    stdout: 'acknowledged',
  },
  { name: 'Claude print refusal', provider: 'claude', print: true, stderr: claudeRefusal, outcome: 'failed' },
  { name: 'signalled Claude refusal', provider: 'claude', stderr: claudeRefusal, signal: 'SIGTERM' },
  {
    name: 'Claude refusal acknowledged during the read',
    provider: 'claude',
    stderr: claudeRefusal,
    grow: 'stdout.log',
  },
  {
    name: 'Claude refusal with stderr growing during the read',
    provider: 'claude',
    stderr: claudeRefusal,
    grow: 'stderr.log',
  },
] as const)(
  'provider stderr explains the $name without a worker restart',
  { tags: ['subprocess'], timeout: PROCESS_CASE },
  async (fields) => {
    const { provider, stderr } = fields;
    const identity = 'identity' in fields ? fields.identity : null;
    const outcome = 'outcome' in fields ? fields.outcome : 'unknown';
    const tail = 'tail' in fields ? fields.tail : '';
    const { receipts, launch, options, script, calls } = backgroundFixture();
    const acknowledgment = `backgrounded \u00b7 deadbeef \u00b7 ${options.name}\n`;
    const stdout = 'stdout' in fields ? acknowledgment : '';
    const written = `\n  ${stderr}\r\n${tail}`;
    fs.writeFileSync(
      script,
      `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(calls)},'started\\n');process.stdin.resume();process.stdin.on('end',()=>{fs.writeSync(1,${JSON.stringify(stdout)});fs.writeSync(2,${JSON.stringify(written)});process.exit(1);});`,
    );
    let id = launch.launchId;
    if (provider === 'codex') {
      const codex = parseRun(fixture().args).options;
      id = admit(receipts, { ...codex, command: process.execPath, args: [script, ...codex.args] }).launchId;
    }
    if ('print' in fields) {
      const print = parseRun([...withProvider(fixture().args, 'claude'), '--read-only']).options;
      id = admit(receipts, { ...print, command: process.execPath, args: [script, ...print.args] }).launchId;
    }
    if ('signal' in fields) {
      // A process cannot end itself by signal on Windows, so a fake child carries the signal ending.
      const child = providerChild();
      vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
        fs.appendFileSync(calls, 'started\n');
        fs.appendFileSync(receipts.artifact(id, 'stderr.log'), written);
        queueMicrotask(() => child.emit('close', null, fields.signal));
        return child;
      });
    }
    const growth: { mockRestore(): void }[] = [];
    const grow = 'grow' in fields ? fields.grow : null;
    if (grow) {
      // More bytes reach the log after its diagnostic read takes the opening size.
      // The diagnostic read opens stderr.log first, and no other reader opens it.
      const target = receipts.artifact(id, grow);
      const stderrLog = receipts.artifact(id, 'stderr.log');
      const open = fs.openSync;
      const fstat = fs.fstatSync;
      const reading = new Set<number>();
      let diagnostic = false;
      let grown = false;
      growth.push(
        vi.spyOn(fs, 'openSync').mockImplementation((file, flags, ...rest) => {
          const descriptor = Reflect.apply(open, fs, [file, flags, ...rest]) as number;
          if (typeof flags === 'number' && (flags & 3) === 0) {
            if (String(file) === stderrLog) diagnostic = true;
            if (diagnostic && String(file) === target) reading.add(descriptor);
          }
          return descriptor;
        }),
        vi.spyOn(fs, 'fstatSync').mockImplementation(((descriptor: number, ...rest: unknown[]) => {
          const stat = Reflect.apply(fstat, fs, [descriptor, ...rest]);
          if (reading.has(descriptor) && !grown) {
            grown = true;
            fs.appendFileSync(target, grow === 'stdout.log' ? acknowledgment : 'later line\n');
          }
          return stat;
        }) as typeof fs.fstatSync),
      );
      growth.push({ mockRestore: () => assert.ok(grown, 'the log grew during its diagnostic read') });
    }
    const runtime = {
      now: Date.now,
      identity: async () => ({
        command: identity === 'native' ? path.join(options.cwd, 'codex.exe') : process.execPath,
        startedAt: 'refusing-lifetime',
        commandLine: 'refusing provider',
      }),
      yield: async () => {},
    };
    await superviseStandalone(receipts, id, false, undefined, runtime);
    for (const spy of growth) spy.mockRestore();
    const observation = receipts.observation(id)!;
    const event = receipts.latest(id)!;
    assert.equal(event.outcome, outcome);
    assert.equal(event.availability, outcome === 'failed' ? 'unavailable' : 'pending');
    assert.ok(observation.reason?.endsWith(`Provider message: ${stderr}`), observation.reason);
    if (provider === 'codex') {
      assert.ok(observation[identity === 'native' ? 'worker' : 'launcher']);
      assert.equal(observation[identity === 'native' ? 'launcher' : 'worker'], null);
    }
    const spawned = vi.mocked(childProcess.spawn).mock.calls.length;
    // Two passes read the logs again, and two more passes find each log unreadable.
    for (const unreadable of [null, null, 'stderr.log', 'stdout.log'] as const) {
      const denied = unreadable ? denyOpen(receipts.artifact(id, unreadable)) : null;
      const resumed = superviseStandalone(receipts, id, true, undefined, runtime);
      // An unbound Claude background launch has no session to resume, so its recovery refuses.
      if (provider === 'claude' && outcome !== 'failed' && !('print' in fields))
        await assert.rejects(resumed, /identity is unavailable/);
      else await resumed;
      denied?.mockRestore();
      assert.equal(receipts.latest(id)?.eventId, event.eventId);
      assert.equal(receipts.observation(id)?.reason, observation.reason);
    }
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, spawned);
    assert.equal(fs.readFileSync(calls, 'utf8'), 'started\n');
  },
);

test('background binding refuses foreign providers and replaced accepted identity', { tags: ['subprocess'] }, () => {
  const { receipts, launch } = receiptsFixture();
  assert.throws(() => receipts.background(launch.launchId, 'deadbeef'));
  const owned = backgroundFixture();
  owned.receipts.background(owned.launch.launchId, 'deadbeef');
  const file = path.join(owned.receipts.root, owned.launch.launchId, 'background.json');
  const bytes = fs.readFileSync(file);
  fs.renameSync(file, file + '.original');
  fs.writeFileSync(file, bytes);
  assert.throws(() => backgroundCommand(owned.receipts, owned.launch.launchId, 'stop'), /cannot change|replaced/);
});

test(
  'record removal refuses before native execution and preserves supplied files and receipts',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, options } = backgroundFixture();
    receipts.background(launch.launchId, 'deadbeef');
    assert.equal(findCommand(['dispatch', 'rm'])?.action, 'standalone-rm');
    const files = [
      path.join(options.cwd, 'original.jsonl'),
      path.join(options.cwd, '.git', 'refs', 'heads', 'supplied'),
    ];
    for (const file of files) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'retained');
    }
    const before = JSON.stringify(receipts.launch(launch.launchId));
    for (const args of [[launch.launchId], ['deadbeef'], [launch.launchId, '--force'], [launch.launchId, 'other']])
      await assert.rejects(runBackgroundManagement('rm', args, receipts));
    assert.throws(() => backgroundCommand(receipts, launch.launchId, 'rm'), /preservation is established/);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), 'retained');
    assert.equal(JSON.stringify(receipts.launch(launch.launchId)), before);
    assert.equal(receipts.background(launch.launchId), 'deadbeef');
  },
);

test.each(['claude', 'codex'] as const)(
  'native %s launch receipts follow JSON and retain classification',
  async (provider) => {
    for (const classification of [
      [],
      ['--agent-run'],
      ['--agent-run=true'],
      ['--agent-run=false'],
      ['--attach', '--agent-run'],
    ]) {
      const { home, args } = fixture();
      const receipts = new DispatchReceipts(home);
      const reserved = vi.spyOn(receipts, 'reserve');
      const spoof = 'ARC_DISPATCH_SESSION={"agent":"codex","session_id":"bbbbbbbb-1111-2222-3333-444444444444"}';
      const child = new ChildProcess();
      vi.spyOn(child, 'unref').mockImplementation(() => {});
      vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
        const launch = reserved.mock.results.at(-1)!.value;
        if (!(provider === 'codex' && classification.includes('--attach'))) {
          receipts.standaloneSession(launch.launchId, launch.standalone.sessionHint ?? session);
          publishAvailable(receipts, launch.launchId, 'succeeded', spoof);
        }
        queueMicrotask(() => child.emit('spawn'));
        return child;
      });
      const result = await runStandalone(
        [...withProvider(args, provider), '--arc-dispatch', ...classification],
        'arc.cjs',
        {
          receipts,
          platform: 'linux',
          env: { CODEX_BIN: process.execPath, CLAUDE_BIN: process.execPath, TMUX: 'owned' },
        },
      );
      const lines = result.split('\n');
      const launch = receipts.launch(JSON.parse(lines[0]).launchId);
      assert.equal(lines.length, provider === 'codex' && classification.includes('--attach') ? 1 : 2);
      if (lines.length === 2) {
        const marker = JSON.parse(lines[1].slice('ARC_DISPATCH_SESSION='.length));
        assert.equal(marker.agent, provider);
        assert.equal(marker.session_id, receipts.standaloneSession(launch.launchId));
        assert.equal(marker.name, launch.standalone!.name);
        assert.equal(marker.owned === true, !launch.standalone!.agentRun);
      }
      assert.equal(result.includes(spoof), false);
      assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
      vi.mocked(childProcess.spawn).mockClear();
    }
  },
);

test.each([
  'valid',
  'missing',
  'preexisting',
  'wrong ID',
  'wrong cwd',
  'wrong prompt',
  'partial',
  'replaced',
  'unreadable',
  'redirected',
  'replaced after acceptance',
  'timeout unchanged',
  'timeout replacement',
  'timeout rewritten',
  'timeout unreadable',
  'timeout missing evidence',
  'timeout missing all evidence',
  'conflicting final',
  'malformed final',
  'duplicate final',
] as const)('Claude print startup admits only the original submitted turn with %s evidence', async (state) => {
  vi.useFakeTimers();
  const { home, parsed, options, file, receipts, launch, child } = claudePrintFixture();
  const record = JSON.stringify({
    type: 'user',
    uuid: 'native-user',
    sessionId: state === 'wrong ID' ? session : options.sessionHint,
    cwd: state === 'wrong cwd' ? os.tmpdir() : home,
    message: { role: 'user', content: state === 'wrong prompt' ? 'Another prompt.' : parsed.prompt },
  });
  if (state === 'preexisting') fs.writeFileSync(file, record + '\n');
  let stdout = -1;
  vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
    stdout = (settings.stdio as number[])[1];
    if (state !== 'missing' && state !== 'preexisting')
      fs.writeFileSync(file, record + (state === 'partial' || state === 'replaced' ? '' : '\n'));
    return child;
  });
  if (state === 'unreadable') {
    const original = vi.mocked(fs.statSync).getMockImplementation()!;
    vi.mocked(fs.statSync).mockImplementation(((target, ...rest) => {
      if (target === file) throw Object.assign(new Error('Native transcript unavailable'), { code: 'EACCES' });
      return original(target, ...rest);
    }) as typeof fs.statSync);
  }
  if (state === 'redirected') {
    const original = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation(((target, ...rest) => {
      const stat = original(target, ...rest);
      if (target !== file || !stat) return stat;
      const redirected = Object.create(stat);
      redirected.isSymbolicLink = () => true;
      return redirected;
    }) as typeof fs.lstatSync);
  }
  const supervised = superviseStandalone(receipts, launch.launchId, false, undefined, {
    now: Date.now,
    identity: async () => null,
    yield: async () => {},
  });
  try {
    await vi.advanceTimersByTimeAsync(100);
    const early =
      ['valid', 'replaced after acceptance', 'conflicting final', 'malformed final', 'duplicate final'].includes(
        state,
      ) || state.startsWith('timeout ');
    assert.equal(receipts.standaloneSession(launch.launchId), early ? options.sessionHint : null);
    assert.equal(receipts.latest(launch.launchId), null);
    assert.equal(fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log'), 'utf8'), '');
    const timedOut = state.startsWith('timeout ');
    if (timedOut) {
      await vi.advanceTimersByTimeAsync(options.deadlineMs);
      await supervised;
      assert.equal(receipts.observation(launch.launchId)?.monitor, 'timed-out');
      assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
    }
    if (state === 'partial') {
      fs.appendFileSync(file, '\n');
      await vi.advanceTimersByTimeAsync(100);
      assert.equal(receipts.standaloneSession(launch.launchId), options.sessionHint);
    }
    if (state === 'replaced' || state === 'replaced after acceptance' || state === 'timeout replacement') {
      fs.renameSync(file, file + '.original');
      fs.writeFileSync(file, record + '\n');
      await vi.advanceTimersByTimeAsync(100);
      if (state === 'replaced') assert.equal(receipts.standaloneSession(launch.launchId), null);
    }
    if (state === 'timeout rewritten') fs.writeFileSync(file, record.replace('native-user', 'changed-user') + '\n');
    const final = claudeResult(state === 'conflicting final' ? session : options.sessionHint);
    const output = state === 'malformed final' ? 'malformed\n' : final + (state === 'duplicate final' ? final : '');
    if (timedOut) fs.appendFileSync(receipts.artifact(launch.launchId, 'stdout.log'), output);
    else fs.writeSync(stdout, output);
    child.emit('close', 0, null);
    await supervised;
    const unknown =
      timedOut ||
      ['replaced', 'replaced after acceptance', 'conflicting final', 'malformed final', 'duplicate final'].includes(
        state,
      );
    assert.equal(receipts.latest(launch.launchId)?.outcome, unknown ? 'unknown' : 'succeeded');
    assert.equal(receipts.latest(launch.launchId)?.report === null, unknown);
    if (timedOut || state === 'replaced after acceptance') {
      const pending = receipts.latest(launch.launchId)!;
      const startupFile = path.join(receipts.root, launch.launchId, 'startup.json');
      const missing = state === 'timeout missing evidence' || state === 'timeout missing all evidence';
      const retained = [
        startupFile,
        ...(state === 'timeout missing all evidence'
          ? [
              path.join(receipts.root, `${launch.launchId}.startup.json`),
              path.join(receipts.root, `${launch.launchId}.startup.accepting.json`),
            ]
          : []),
      ].filter((target) => fs.existsSync(target));
      if (missing) for (const target of retained) fs.renameSync(target, target + '.held');
      const open = fs.openSync;
      const close = fs.closeSync;
      const read = fs.readSync;
      const nativeDescriptors = new Set<number>();
      const nativeReadSizes: number[] = [];
      let nativeYields = 0;
      const denied = vi.spyOn(fs, 'openSync').mockImplementation((target, ...rest) => {
        if (state === 'timeout unreadable' && String(target) === file)
          throw Object.assign(new Error('Native transcript unavailable'), { code: 'EACCES' });
        const fd = Reflect.apply(open, fs, [target, ...rest]);
        if (String(target) === file) nativeDescriptors.add(fd);
        return fd;
      });
      const closed = vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
        nativeDescriptors.delete(fd);
        return close(fd);
      });
      const reads = vi.spyOn(fs, 'readSync').mockImplementation((...args) => {
        const values: readonly unknown[] = args;
        if (nativeDescriptors.has(args[0])) nativeReadSizes.push(Number(values[3]));
        return Reflect.apply(read, fs, args);
      });
      const recover = () =>
        superviseStandalone(
          new DispatchReceipts(home),
          launch.launchId,
          true,
          { frameBytes: 1024, readBytes: 17, workBytes: 2048 },
          {
            now: () => 0,
            identity: async () => null,
            yield: async () => {
              if (nativeReadSizes.length) nativeYields++;
            },
          },
        );
      await recover();
      denied.mockRestore();
      closed.mockRestore();
      reads.mockRestore();
      if (state === 'timeout unchanged') {
        const recovered = receipts.latest(launch.launchId)!;
        assert.equal(recovered.outcome, 'unknown');
        assert.equal(recovered.availability, 'available');
        assert.equal((receipts.result(launch.launchId, recovered.eventId) as any).text, 'Report');
        assert.ok(nativeReadSizes.length > 1);
        assert.ok(nativeReadSizes.every((bytes) => bytes <= 17));
        assert.ok(nativeYields > 0);
      } else {
        assert.deepEqual(receipts.latest(launch.launchId), pending);
        assert.equal(pending.outcome, 'unknown');
        assert.equal(pending.availability, 'pending');
        assert.equal(pending.report, null);
        if (state === 'timeout unreadable' || missing) {
          if (missing) for (const target of retained) fs.renameSync(target + '.held', target);
          await recover();
          assert.equal(receipts.latest(launch.launchId)?.availability, 'available');
        } else {
          if (state === 'timeout rewritten') fs.writeFileSync(file, record + '\n');
          else {
            fs.unlinkSync(file);
            fs.renameSync(file + '.original', file);
          }
          await recover();
          assert.deepEqual(receipts.latest(launch.launchId), pending);
        }
      }
      const recovered = receipts.latest(launch.launchId)!;
      await recover();
      assert.equal(receipts.latest(launch.launchId)?.eventId, recovered.eventId);
    }
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  } finally {
    child.emit('close', 0, null);
    await supervised;
  }
});

test.each([
  'initial rewrite',
  'initial append',
  'recovered rewrite',
  'recovered final rewrite',
  'recovered append',
  'recovered final append',
  'recovered cumulative exhaustion',
  'recovered unqualified exhaustion',
  'recovered deadline exhaustion',
  'recovered final deadline exhaustion',
  'recovered zero progress',
  'all acceptance unavailable',
  'binding unavailable',
] as const)('Claude print continuity validates reports with %s', async (state) => {
  vi.useFakeTimers();
  const { home, parsed, options, file, receipts, launch, child } = claudePrintFixture(true);
  const original =
    JSON.stringify({
      type: 'user',
      uuid: 'native-user',
      padding: ' '.repeat(256),
      sessionId: options.sessionHint,
      cwd: home,
      message: { role: 'user', content: parsed.prompt },
    }) + '\n';
  let stdout = -1;
  let started!: () => void;
  const starting = new Promise<void>((resolve) => {
    started = resolve;
  });
  vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
    stdout = (settings.stdio as number[])[1];
    fs.writeFileSync(file, original);
    fs.utimesSync(file, 1_000_000_000, 1_000_000_000);
    started();
    return child;
  });
  const append = state.includes('append');
  const exhausted = state.includes('exhaustion');
  const bounds = {
    frameBytes: 2048,
    readBytes: state === 'recovered final append' ? 2048 : 128,
    workBytes: 4096,
  };
  let duringYield = () => {};
  let clock = Date.now();
  const runtime = { now: () => clock, identity: async () => null, yield: async () => duringYield() };
  const supervised = superviseStandalone(receipts, launch.launchId, false, bounds, runtime);
  await starting;
  // Startup reads one bounded slice on each 100 ms identity tick.
  await vi.advanceTimersByTimeAsync(Math.ceil(Buffer.byteLength(original) / bounds.readBytes) * 100);
  assert.equal(receipts.standaloneSession(launch.launchId), options.sessionHint);
  const initial = state.startsWith('initial');
  if (!initial) {
    await vi.advanceTimersByTimeAsync(options.deadlineMs);
    await supervised;
    assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
  }
  const pending = receipts.latest(launch.launchId);
  if (state.includes('cumulative') || state.includes('unqualified'))
    bounds.workBytes = Buffer.byteLength(original) * 2 + 31;
  const held =
    state === 'all acceptance unavailable'
      ? [
          path.join(receipts.root, launch.launchId, 'startup.json'),
          path.join(receipts.root, `${launch.launchId}.startup.json`),
          path.join(receipts.root, `${launch.launchId}.startup.accepting.json`),
          path.join(receipts.root, launch.launchId, 'accepted.json'),
        ]
      : state === 'binding unavailable'
        ? [path.join(receipts.root, launch.launchId, 'accepted.json')]
        : [];
  for (const target of held) fs.renameSync(target, target + '.held');
  const before = fs.statSync(file, { bigint: true });
  const nativeDescriptors = new Set<number>();
  const open = fs.openSync;
  const close = fs.closeSync;
  const read = fs.readSync;
  let nativeBytes = 0;
  const nativeReads: number[] = [];
  let yields = 0;
  let changes = 0;
  let expiredAtBytes: number | null = null;
  let lateReads = 0;
  let changed = false;
  const change = () => {
    if (changed && !exhausted) return;
    changed = true;
    changes++;
    if (append || exhausted) fs.appendFileSync(file, '\n');
    else {
      const fd = open(file, 'r+');
      fs.writeSync(fd, Buffer.from('x'), 0, 1, 0);
      close(fd);
    }
    fs.utimesSync(file, 1_000_000_000 + changes, 1_000_000_000 + changes);
    const after = fs.statSync(file, { bigint: true });
    assert.equal(after.ino, before.ino);
    assert.equal(after.size, before.size + (append || exhausted ? BigInt(changes) : 0n));
    assert.notEqual(after.mtimeNs, before.mtimeNs);
  };
  const opened = vi.spyOn(fs, 'openSync').mockImplementation((target, ...rest) => {
    const fd = Reflect.apply(open, fs, [target, ...rest]);
    if (String(target) === file) nativeDescriptors.add(fd);
    return fd;
  });
  const closed = vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
    const native = nativeDescriptors.delete(fd);
    close(fd);
    if (native && state === 'recovered final rewrite' && nativeBytes >= Buffer.byteLength(original)) change();
    if (native && state === 'recovered final append' && nativeBytes >= Buffer.byteLength(original)) change();
    if (
      native &&
      state === 'recovered final deadline exhaustion' &&
      nativeBytes >= Buffer.byteLength(original) &&
      expiredAtBytes === null
    ) {
      clock += options.deadlineMs;
      expiredAtBytes = nativeBytes;
    }
  });
  const reads = vi.spyOn(fs, 'readSync').mockImplementation((...values) => {
    const request: readonly unknown[] = values;
    const native = nativeDescriptors.has(values[0]);
    if (native) {
      if (expiredAtBytes !== null) lateReads++;
      nativeReads.push(Number(request[3]));
      if (state === 'recovered zero progress') return 0;
    }
    const count = Reflect.apply(read, fs, values);
    if (native) {
      nativeBytes += count;
      if (state === 'recovered unqualified exhaustion') change();
      if ((state.includes('cumulative') || state.includes('unqualified')) && nativeBytes > bounds.workBytes)
        clock += options.deadlineMs;
    }
    return count;
  });
  duringYield = () => {
    if (!nativeReads.length) return;
    yields++;
    if (state === 'recovered deadline exhaustion' && changes) {
      clock += options.deadlineMs;
      expiredAtBytes = nativeBytes;
    } else if (
      [
        'initial rewrite',
        'initial append',
        'recovered rewrite',
        'recovered append',
        'recovered cumulative exhaustion',
        'recovered deadline exhaustion',
      ].includes(state)
    )
      change();
  };
  let recoveries = 0;
  const recover = () => {
    recoveries++;
    return superviseStandalone(new DispatchReceipts(home), launch.launchId, true, bounds, runtime);
  };
  try {
    const output = claudeResult(options.sessionHint);
    if (initial) fs.writeSync(stdout, output);
    else fs.appendFileSync(receipts.artifact(launch.launchId, 'stdout.log'), output);
    child.emit('close', 0, null);
    let recoveryError: unknown;
    if (initial) await supervised;
    else
      await recover().catch((error) => {
        recoveryError = error;
      });
    if (!held.length && !['recovered zero progress', 'recovered final deadline exhaustion'].includes(state))
      assert.equal(changed, true);
    const refused = receipts.latest(launch.launchId)!;
    assert.equal(recoveries, initial ? 0 : 1);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
    if (append) {
      assert.equal(refused.availability, 'available');
      assert.equal((receipts.result(launch.launchId, refused.eventId) as any).text, 'Report');
      assert.equal(receipts.startupRefused(launch.launchId), false);
      assert.ok(nativeBytes > Buffer.byteLength(original));
      assert.ok(yields > 0);
      return;
    }
    if (pending) assert.deepEqual(refused, pending);
    assert.equal(refused.availability, 'pending');
    assert.equal(refused.report, null);
    assert.equal(receipts.status(launch.launchId).reportSource, null);
    assert.ok(receipts.status(launch.launchId).events.every((event) => event.report === null));
    assert.equal((receipts.result(launch.launchId, refused.eventId) as any).text, null);
    assert.equal(recoveryError, undefined);
    if (exhausted || state === 'recovered zero progress') {
      assert.equal(receipts.startupRefused(launch.launchId), false);
      if (state.includes('cumulative') || state.includes('unqualified')) {
        const frameBytes = Buffer.byteLength(claudeResult(options.sessionHint));
        assert.equal(nativeBytes + frameBytes, bounds.workBytes);
        assert.equal(
          nativeReads.reduce((sum, bytes) => sum + bytes, frameBytes),
          bounds.workBytes,
        );
        assert.ok(changes > 1);
      } else if (state.includes('deadline')) {
        assert.equal(expiredAtBytes, nativeBytes);
        assert.equal(nativeBytes, state.includes('final') ? Buffer.byteLength(original) : 256);
        assert.equal(lateReads, 0);
      } else assert.equal(nativeReads.length, 1);
      return;
    }
    if (!held.length) assert.equal(receipts.startupRefused(launch.launchId), true);
    if (state === 'all acceptance unavailable') {
      for (const target of [
        path.join(receipts.root, `${launch.launchId}.accepted.json`),
        path.join(receipts.root, `${launch.launchId}.accepting.json`),
      ]) {
        fs.renameSync(target, target + '.held');
        try {
          assert.throws(() => receipts.startup(launch.launchId));
        } finally {
          fs.renameSync(target + '.held', target);
        }
      }
    }
    opened.mockRestore();
    closed.mockRestore();
    reads.mockRestore();
    duringYield = () => {};
    if (held.length) {
      for (const target of held) fs.renameSync(target + '.held', target);
      await recover();
      const recovered = receipts.latest(launch.launchId)!;
      assert.equal(recovered.availability, 'available');
      assert.equal((receipts.result(launch.launchId, recovered.eventId) as any).text, 'Report');
      await recover();
      assert.equal(receipts.latest(launch.launchId)?.eventId, recovered.eventId);
    } else {
      fs.writeFileSync(file, original);
      fs.utimesSync(file, 1_000_000_002, 1_000_000_002);
      await recover();
      assert.deepEqual(receipts.latest(launch.launchId), refused);
    }
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  } finally {
    child.emit('close', 0, null);
    await supervised;
    assert.ok(
      vi
        .mocked(fs.statSync)
        .mock.calls.every(([target]) => String(target) === home || String(target).startsWith(home + path.sep)),
      'Claude source stat escaped the fixture.',
    );
  }
});

test('standalone manual wait observes retained events and controlled deadlines without starting a worker', async () => {
  vi.useFakeTimers();
  const { receipts, options } = receiptsFixture();
  const launch = admit(receipts, options, { completion: 'manual', input: false });
  const expired = waitStandalone(receipts, launch.launchId, 25);
  void expired.catch(() => {});
  await vi.advanceTimersByTimeAsync(25);
  assert.deepEqual(await expired, { launchId: launch.launchId, state: 'deadline' });
  const pending = waitStandalone(receipts, launch.launchId, 1000);
  const event = publishAvailable(receipts, launch.launchId, 'succeeded', 'Original report');
  await vi.advanceTimersByTimeAsync(100);
  assert.deepEqual(await pending, {
    launchId: launch.launchId,
    state: 'observed',
    eventId: event.eventId,
    outcome: 'succeeded',
    availability: 'available',
  });
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test('delayed native identity is admitted once without accepting report text or restarting a worker', async () => {
  vi.useFakeTimers();
  const { receipts, launch, options } = receiptsFixture();
  const fileOutput = receipts.artifact(launch.launchId, 'stdout.log');
  fs.writeFileSync(fileOutput, '');
  const descriptor = fs.openSync(fileOutput, 'a+');
  const child = new ChildProcess();
  const observed = observeProcess(
    child,
    options,
    (id) => {
      receipts.standaloneSession(launch.launchId, id);
    },
    descriptor,
    descriptor,
    function* (cursor) {
      const bytes = fs.readFileSync(fileOutput);
      yield bytes.subarray(cursor?.offset ?? 0);
      if (cursor) cursor.offset = bytes.length;
    },
    undefined,
    { now: Date.now, identity: standaloneProcessIdentity, yield: () => Promise.resolve() },
  );
  const pending = waitStandaloneIdentity(receipts, launch.launchId, 1000);
  await vi.advanceTimersByTimeAsync(100);
  assert.equal(receipts.standaloneSession(launch.launchId), null);
  fs.writeFileSync(
    receipts.artifact(launch.launchId, 'stdout.log'),
    JSON.stringify({ type: 'thread.started', thread_id: session }) + '\n',
  );
  await vi.advanceTimersByTimeAsync(100);
  assert.equal(await pending, session);
  child.emit('close', 0, null);
  await observed;
  fs.closeSync(descriptor);
  assert.equal(receipts.standaloneSession(launch.launchId), session);
  assert.throws(
    () => receipts.standaloneSession(launch.launchId, 'bbbbbbbb-1111-2222-3333-444444444444'),
    /cannot change/,
  );
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  const file = path.join(receipts.root, launch.launchId, 'accepted.json');
  const bytes = fs.readFileSync(file);
  fs.renameSync(file, file + '.original');
  fs.writeFileSync(file, bytes);
  assert.throws(() => receipts.standaloneSession(launch.launchId), /cannot change|replaced/);
});

test('replaced provider output supplies no native launch identity', async () => {
  const { receipts, launch } = receiptsFixture();
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
    const file = receipts.artifact(launch.launchId, 'stdout.log');
    fs.renameSync(file, file + '.original');
    fs.writeFileSync(file, outputFrames());
    fs.writeFileSync(receipts.artifact(launch.launchId, 'native.md'), 'Report');
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  await superviseStandalone(receipts, launch.launchId, false, undefined, {
    now: Date.now,
    identity: async () => null,
    yield: () => Promise.resolve(),
  });
  assert.equal(receipts.standaloneSession(launch.launchId), null);
  assert.equal(receipts.latest(launch.launchId)?.outcome, 'unknown');
});

test('missing, conflicting and worker-produced identities publish no native receipt', async () => {
  vi.useFakeTimers();
  for (const output of [
    '',
    'ARC_DISPATCH_SESSION={"agent":"codex","session_id":"' + session + '"}\n',
    JSON.stringify({ type: 'thread.started', thread_id: session }) +
      '\n' +
      JSON.stringify({ type: 'thread.started', thread_id: 'bbbbbbbb-1111-2222-3333-444444444444' }) +
      '\n',
  ]) {
    const { receipts, launch, options } = receiptsFixture();
    fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), output);
    const descriptor = fs.openSync(receipts.artifact(launch.launchId, 'stderr.log'), 'a');
    const child = new ChildProcess();
    const observed = observeProcess(
      child,
      options,
      (id) => {
        receipts.standaloneSession(launch.launchId, id);
      },
      descriptor,
      descriptor,
      function* () {
        yield Buffer.from(output);
      },
      undefined,
      { now: Date.now, identity: standaloneProcessIdentity, yield: () => Promise.resolve() },
    );
    const pending = waitStandaloneIdentity(receipts, launch.launchId, 100);
    await vi.advanceTimersByTimeAsync(100);
    child.emit('close', 0, null);
    await observed;
    fs.closeSync(descriptor);
    assert.equal(await pending, null);
    assert.equal(receipts.standaloneSession(launch.launchId), null);
  }
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
});

test.each([
  ['codex', 'valid'],
  ['claude', 'valid'],
  ['codex', 'missing'],
  ['codex', 'empty'],
  ['codex', 'oversized'],
  ['codex', 'malformed'],
] as const)('explicit %s log is live before completion with %s final evidence', async (provider, nativeState) => {
  const { home, args } = fixture();
  const log = path.join(home, 'output.log');
  const parsed = parseRun([...withProvider(args, provider), '--read-only', '--log', log], {
    CODEX_BIN: process.execPath,
    CLAUDE_BIN: process.execPath,
    ARC_CODEX_ROOT: path.join(home, 'codex'),
    ARC_PROJECTS_ROOT: path.join(home, 'projects'),
  });
  const openDirectory = fs.promises.opendir;
  const liveLogSourceDirectories = vi.spyOn(fs.promises, 'opendir').mockImplementation((directory, ...args) => {
    assert.ok(String(directory).startsWith(home + path.sep), `Session source escaped the fixture: ${directory}`);
    return Reflect.apply(openDirectory, fs.promises, [directory, ...args]);
  });
  const receipts = new DispatchReceipts(home);
  const launch = admitParsed(receipts, parsed, parsed.alias);
  const child = providerChild();
  let descriptors: number[] = [];
  vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
    descriptors = settings.stdio as number[];
    return child;
  });
  const pending = superviseStandalone(
    receipts,
    launch.launchId,
    false,
    { frameBytes: 1024, readBytes: 1024 },
    { now: Date.now, identity: async () => null, yield: async () => {} },
  );
  const opening = Buffer.from(
    provider === 'codex' ? JSON.stringify({ type: 'thread.started', thread_id: session }) + '\n' : '',
  );
  const diagnostic = Buffer.from([100, 105, 97, 103, 0, 255, 10]);
  try {
    await vi.waitFor(() => {
      assert.equal(descriptors.length, 3);
      assert.ok(child.listenerCount('close') > 0);
    });
    fs.writeSync(descriptors[1], opening);
    fs.writeSync(descriptors[2], diagnostic);
    await vi.waitFor(() => assert.deepEqual(fs.readFileSync(log), Buffer.concat([opening, diagnostic])));
    assert.equal(receipts.latest(launch.launchId), null);
    const ending = Buffer.from(
      provider === 'codex'
        ? jsonLines([
            { type: 'turn.started' },
            { type: 'item.completed', item: { type: 'agent_message', id: 'i', text: 'Report' } },
            { type: 'turn.completed' },
          ])
        : claudeResult(parsed.options.sessionHint),
    );
    fs.writeSync(descriptors[1], ending);
    if (provider === 'codex' && nativeState !== 'missing')
      fs.writeFileSync(
        receipts.artifact(launch.launchId, 'native.md'),
        nativeState === 'empty' ? '' : nativeState === 'oversized' ? Buffer.alloc(8 * 1024 * 1024 + 1) : 'Report',
      );
    if (nativeState === 'malformed') fs.writeSync(descriptors[1], Buffer.from('malformed source\n'));
    child.emit('close', 0, null);
    await pending;
    assert.ok(
      liveLogSourceDirectories.mock.calls.every(([directory]) => String(directory).startsWith(home + path.sep)),
      'Session source escaped the fixture.',
    );
    assert.deepEqual(
      fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log')),
      Buffer.concat([opening, ending, ...(nativeState === 'malformed' ? [Buffer.from('malformed source\n')] : [])]),
    );
    assert.deepEqual(fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log')), diagnostic);
    const event = receipts.latest(launch.launchId)!;
    if (nativeState !== 'valid') {
      assert.equal(event.availability, nativeState === 'malformed' ? 'pending' : 'unavailable');
      assert.equal(event.report, null);
      assert.equal(fs.existsSync(path.join(home, 'output.last.md')), false);
      return;
    }
    assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
    if (provider === 'codex') assert.equal(fs.readFileSync(path.join(home, 'output.last.md'), 'utf8'), 'Report');
  } finally {
    if (receipts.observation(launch.launchId)?.monitor === 'observing') child.emit('close', 1, null);
    await pending;
  }
});

test('an existing print output owner refuses another native producer', { tags: ['subprocess'] }, async () => {
  const { receipts, launch } = workerFixture('', 10_000, false, true);
  fs.writeFileSync(receipts.artifact(launch.launchId, 'output-owner.json'), '{}');
  const spawn = vi.mocked(childProcess.spawn);
  const child = providerChild();
  spawn.mockReturnValue(child);
  await assert.rejects(produceStandaloneOutput(receipts, launch.launchId), { code: 'EEXIST' });
  assert.equal(spawn.mock.calls.length, 0);
});

test(
  'print capture retains final bytes for alias recovery after denied delivery',
  { tags: ['subprocess'] },
  async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.spyOn(process, 'send').mockImplementation(() => true);
    vi.spyOn(process, 'disconnect').mockImplementation(() => {});
    const { receipts, launch } = workerFixture('', 100, false, true);
    const stdout = receipts.artifact(launch.launchId, 'stdout.log');
    const stderr = receipts.artifact(launch.launchId, 'stderr.log');
    fs.writeFileSync(stdout, 'prefix');
    fs.writeFileSync(stderr, '');
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockReturnValue(child);
    const alias = launch.standalone!.logAlias!;
    let failed = false;
    let blocked = false;
    const failure = denyOpen(alias, () => {
      if (blocked) failed = true;
      return blocked;
    });
    const owner = () => artifactJson(receipts, launch.launchId, 'output-owner.json');
    const pending = produceStandaloneOutput(receipts, launch.launchId);
    try {
      await vi.waitFor(() => {
        assert.ok(child.listenerCount('close') > 0);
        assert.equal(fs.readFileSync(alias, 'utf8'), 'prefix');
      });
      blocked = true;
      fs.appendFileSync(stdout, ' final');
      child.emit('close', 0, null);
      await vi.advanceTimersByTimeAsync(50);
      assert.equal(failed, true);
      assert.notEqual(owner().state, 'finished');
      assert.equal(fs.readFileSync(alias, 'utf8'), 'prefix');
      await vi.runAllTimersAsync();
      await pending;
      assert.equal(owner().state, 'unavailable');
      assert.equal(fs.readFileSync(stdout, 'utf8'), 'prefix final');
      assert.equal(fs.statSync(receipts.artifact(launch.launchId, 'worker.log')).size, 0);
      blocked = false;
      observe(receipts, launch.launchId, { exitCode: 0, monitor: 'timed-out' });
      await superviseStandalone(receipts, launch.launchId, true, undefined, frozenRuntime());
      assert.equal(artifactJson(receipts, launch.launchId, 'capture.json').sources['stdout.log'].offset, 12);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'prefix final');
      assert.equal(owner().state, 'unavailable');
    } finally {
      blocked = false;
      child.emit('close', 0, null);
      await vi.runAllTimersAsync();
      await pending;
      failure.mockRestore();
    }
  },
);

// Publishes `prefix` to the requested log of a print producer, then denies the log and ends the worker with
// ` final` left to copy. The fake clock advances with the timers. `denied` lists the times of denied alias opens, and
// `gate.denial` runs after each one.
// After the denial starts, `fault` also denies the queue file, makes every write find the lock busy, or makes every
// write after the first denial wait without a cause. `gate.busy` makes that many writes find the lock busy.
// `combined` starts from a combined checkpoint. `running` leaves the worker running until `end` runs.
async function deniedPrintDrain(
  deadlineMs: number,
  fault?: 'busy' | 'queue' | 'causeless',
  { combined = false, running = false } = {},
) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate', 'Date'] });
  if (process.send) vi.spyOn(process, 'send').mockImplementation(() => true);
  vi.spyOn(process, 'disconnect').mockImplementation(() => {});
  const { receipts, launch } = workerFixture('', deadlineMs, false, true);
  const id = launch.launchId;
  const stdout = receipts.artifact(id, 'stdout.log');
  fs.writeFileSync(stdout, 'prefix');
  fs.writeFileSync(receipts.artifact(id, 'stderr.log'), '');
  if (combined) receipts.capture(id, 64 * 1024, false).close();
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockReturnValue(child);
  const alias = launch.standalone!.logAlias!;
  const gate = {
    blocked: false,
    busy: 0,
    denied: [] as number[],
    denial: undefined as (() => void) | undefined,
    open: undefined as (() => void) | undefined,
  };
  const queue = receipts.artifact(id, 'capture-queue.log');
  const open = fs.openSync;
  vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
    if (gate.blocked && String(file) === alias) {
      if (gate.open) {
        const opened = gate.open;
        gate.open = undefined;
        opened();
      } else {
        gate.denied.push(Date.now());
        gate.denial?.();
        throw Object.assign(new Error('Alias unavailable'), { code: 'EPERM' });
      }
    } else if (gate.blocked && fault === 'queue' && String(file) === queue)
      throw Object.assign(new Error('Queue unavailable'), { code: 'EPERM' });
    return Reflect.apply(open, fs, [file, ...args]);
  });
  // `writes` counts write attempts, and `reads` counts reads of the delivered log bytes.
  const counts = { writes: 0, reads: 0 };
  interceptCaptures(receipts, (capture) => {
    const write = capture.write;
    capture.write = (...args) => {
      counts.writes++;
      if (gate.busy > 0 || (gate.blocked && fault === 'busy')) {
        gate.busy = Math.max(0, gate.busy - 1);
        throw new Error('Another process holds this dispatch write.');
      }
      if (gate.blocked && fault === 'causeless' && gate.denied.length) throw new CapturePublicationPending();
      return write(...args);
    };
    const delivered = capture.delivered;
    capture.delivered = () => {
      counts.reads++;
      return delivered();
    };
  });
  const owner = () => artifactJson(receipts, id, 'output-owner.json');
  const directory = path.dirname(receipts.artifact(id, 'capture.json'));
  const released = () =>
    fs.readdirSync(directory).filter((name) => name.startsWith('capture-write.') && name.endsWith('.released')).length;
  const pending = produceStandaloneOutput(receipts, id);
  await vi.waitFor(() => {
    assert.ok(child.listenerCount('close') > 0);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'prefix');
  });
  child.emit('spawn');
  gate.blocked = true;
  fs.appendFileSync(stdout, ' final');
  let endedAt = NaN;
  const end = () => {
    endedAt = Date.now();
    child.emit('close', 0, null);
  };
  if (!running) end();
  return {
    receipts,
    id,
    stdout,
    alias,
    gate,
    counts,
    owner,
    released,
    pending,
    end,
    get endedAt() {
      return endedAt;
    },
  };
}

test('ended print producer backs off a denied log and resets the pause after committed progress', async () => {
  const drain = await deniedPrintDrain(86_400_000);
  await vi.advanceTimersByTimeAsync(800);
  const first = drain.gate.denied[0];
  assert.deepEqual(
    drain.gate.denied.map((time) => time - first),
    [0, 50, 150, 350, 750],
  );
  // The next attempt copies ` final` and stalls on ` more`, so the pause starts again at 50 ms.
  drain.gate.open = () => fs.appendFileSync(drain.stdout, ' more');
  await vi.advanceTimersByTimeAsync(1_600);
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix final');
  // The turn with progress denies ` more` at 1,550 ms, and the next turn follows at once.
  const [progress, restart] = drain.gate.denied.slice(5, 7);
  assert.equal(progress - first, 1_550);
  assert.ok(restart - progress <= 1);
  assert.deepEqual(
    drain.gate.denied.slice(6, 9).map((time) => time - restart),
    [0, 50, 150],
  );
  drain.gate.blocked = false;
  await vi.runAllTimersAsync();
  await drain.pending;
  assert.equal(drain.owner().state, 'finished');
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix final more');
});

test.each([
  { name: 'stays denied', lift: undefined, end: 60_000 },
  { name: 'takes one copy at 60 s', lift: 55_000, end: 120_000 },
])(
  'ended print producer ends a denied log copy 60 s after its last progress when the log $name',
  async ({ lift, end }) => {
    const drain = await deniedPrintDrain(86_400_000);
    await vi.advanceTimersByTimeAsync(100);
    const first = drain.gate.denied[0];
    const before = drain.released();
    const acquired = () => drain.released() - before;
    // A stalled turn takes the write lock three times. The turns from 150 ms to 6.35 s take it 18 times, where a
    // pause of 50 ms would take it about 600 times.
    await vi.advanceTimersByTimeAsync(first + 10_000 - Date.now());
    assert.ok(acquired() <= 18, `The drain took the write lock ${acquired()} times in 10 s.`);
    let opened: { at: number; denials: number } | undefined;
    if (lift !== undefined) {
      await vi.advanceTimersByTimeAsync(first + lift - Date.now());
      // The attempt at 60 s copies ` final` and finds ` more` denied. The next turn is the first stalled one.
      drain.gate.open = () => {
        fs.appendFileSync(drain.stdout, ' more');
        opened = { at: Date.now(), denials: drain.gate.denied.length };
      };
    }
    await vi.advanceTimersByTimeAsync(first + end - 1_000 - Date.now());
    assert.equal(drain.owner().state, 'capturing');
    await vi.advanceTimersByTimeAsync(2_000);
    const owner = drain.owner();
    assert.equal(owner.state, 'unavailable');
    await drain.pending;
    assert.match(owner.reason, /The requested log is incomplete/);
    // The stall starts at the first stalled turn after the last progress, which follows without a pause.
    assert.equal(opened === undefined, lift === undefined);
    const restart = opened === undefined ? first : drain.gate.denied[opened.denials + 1];
    if (opened) {
      assert.equal(opened.at - first, 60_000);
      assert.ok(restart >= opened.at && restart - opened.at < 50, `The stall started ${restart - opened.at} ms late.`);
    }
    assert.equal(drain.gate.denied.at(-1)! - restart, 60_000);
    assert.equal(fs.readFileSync(drain.alias, 'utf8'), lift === undefined ? 'prefix' : 'prefix final');
    assert.equal(fs.readFileSync(drain.stdout, 'utf8'), lift === undefined ? 'prefix final' : 'prefix final more');
    // A minute of stalled turns takes the write lock at most 36 times.
    assert.ok(acquired() <= (end / 60_000) * 36, `The drain took the write lock ${acquired()} times.`);
  },
);

test('ended print producer starts the minute again after another capture commits output between two turns', async () => {
  const drain = await deniedPrintDrain(86_400_000);
  await vi.advanceTimersByTimeAsync(100);
  const first = drain.gate.denied[0];
  await vi.advanceTimersByTimeAsync(first + 55_000 - Date.now());
  // Another capture copies ` final` while the producer pauses, and ` more` stays for the producer.
  fs.appendFileSync(drain.stdout, ' more');
  const other = drain.receipts.capture(drain.id, 64 * 1024, true);
  try {
    const cursor = other.cursor('stdout.log');
    drain.gate.open = () => {};
    other.write(Buffer.from(' final'), 'stdout.log', { ...cursor, offset: cursor.offset + ' final'.length });
  } finally {
    other.close();
  }
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix final');
  const denials = drain.gate.denied.length;
  // The turn at 60 s finds the committed output, so the minute starts again and the pause returns to 50 ms.
  await vi.advanceTimersByTimeAsync(first + 61_000 - Date.now());
  const restart = drain.gate.denied[denials];
  assert.equal(restart - first, 60_000);
  assert.deepEqual(
    drain.gate.denied.slice(denials, denials + 4).map((time) => time - restart),
    [0, 50, 150, 350],
  );
  await vi.advanceTimersByTimeAsync(restart + 59_000 - Date.now());
  assert.equal(drain.owner().state, 'capturing');
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(drain.owner().state, 'unavailable');
  await drain.pending;
  assert.equal(drain.gate.denied.at(-1)! - restart, 60_000);
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix final');
});

test('ended print producer ends a denied log copy 60 s after its start with a busy turn inside the minute', async () => {
  const drain = await deniedPrintDrain(86_400_000);
  await vi.advanceTimersByTimeAsync(100);
  const first = drain.gate.denied[0];
  await vi.advanceTimersByTimeAsync(first + 30_000 - Date.now());
  // The turn at 51.15 s finds the write lock busy.
  drain.gate.busy = 1;
  await vi.advanceTimersByTimeAsync(first + 59_000 - Date.now());
  assert.equal(drain.gate.busy, 0);
  assert.equal(drain.owner().state, 'capturing');
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(drain.owner().state, 'unavailable');
  await drain.pending;
  assert.equal(drain.gate.denied.at(-1)! - first, 60_000);
});

test('ended print producer ends a denied log copy at once when its minute ends between the expiry check and the pause', async () => {
  const drain = await deniedPrintDrain(86_400_000);
  await vi.advanceTimersByTimeAsync(100);
  const first = drain.gate.denied[0];
  // The turn at 60 s reads the delivered bytes after its denial. From then, the clock reads 2 ms slow and catches up
  // 1 ms on each reading, so the expiry check of that turn finds 59,999 ms and its pause finds the minute gone.
  const clock = Date.now.bind(Date);
  let lag = 0;
  let reads: number | undefined;
  vi.spyOn(Date, 'now').mockImplementation(() => {
    if (reads !== undefined && drain.counts.reads > reads) {
      reads = undefined;
      lag = -2;
    }
    const time = clock() + lag;
    lag = Math.min(0, lag + 1);
    return time;
  });
  drain.gate.denial = () => {
    if (drain.gate.denied.at(-1)! - first < 60_000) return;
    drain.gate.denial = undefined;
    reads = drain.counts.reads;
  };
  await vi.advanceTimersByTimeAsync(first + 59_000 - Date.now());
  assert.equal(drain.owner().state, 'capturing');
  await vi.advanceTimersByTimeAsync(1_010);
  assert.equal(drain.owner().state, 'unavailable');
  await drain.pending;
  // The turn at 60 s continues past the expiry check, and the next turn follows without a pause.
  const [check, last, ...rest] = drain.gate.denied.filter((time) => time - first >= 59_000);
  assert.equal(check - first, 60_000);
  assert.ok(last - check < 50, `The last attempt came ${last - check} ms after the turn at 60 s.`);
  assert.equal(rest.length, 0);
});

test('ended print producer keeps pausing on busy turns past the end of the minute', async () => {
  const drain = await deniedPrintDrain(86_400_000);
  await vi.advanceTimersByTimeAsync(100);
  const first = drain.gate.denied[0];
  await vi.advanceTimersByTimeAsync(first + 30_000 - Date.now());
  // From the turn at 51.15 s, every write finds the write lock busy.
  drain.gate.busy = Infinity;
  await vi.advanceTimersByTimeAsync(first + 60_000 - Date.now());
  const writes = drain.counts.writes;
  // The busy turns at 90, 120, 150 and 180 s each try one write. A pause of 0 would try thousands.
  await vi.advanceTimersByTimeAsync(120_000);
  const tried = drain.counts.writes - writes;
  assert.ok(tried >= 3 && tried <= 4, `The producer tried ${tried} writes in 120 s.`);
  assert.equal(drain.owner().state, 'capturing');
  // The next turn that finds the log fault ends the drain.
  drain.gate.busy = 0;
  await vi.advanceTimersByTimeAsync(30_000);
  const owner = drain.owner();
  assert.equal(owner.state, 'unavailable');
  await drain.pending;
  assert.match(owner.reason, /The requested log is incomplete/);
});

test.each(['busy', 'queue', 'causeless'] as const)(
  'ended print producer keeps a %s fault on the outer deadline past 60 s',
  async (fault) => {
    const deadlineMs = 300_000;
    const drain = await deniedPrintDrain(deadlineMs, fault);
    // Output on the other channel needs a queue record behind the pending stdout slice.
    if (fault === 'queue') fs.appendFileSync(drain.receipts.artifact(drain.id, 'stderr.log'), 'tail');
    await vi.advanceTimersByTimeAsync(deadlineMs - 10_000);
    assert.equal(drain.owner().state, 'capturing');
    await vi.advanceTimersByTimeAsync(20_000);
    assert.equal(drain.owner().state, 'unavailable');
    await drain.pending;
    assert.ok(Date.now() - drain.endedAt >= deadlineMs);
    assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix');
  },
);

test('ended print producer keeps a denied log of a combined checkpoint on the outer deadline past 60 s', async () => {
  const deadlineMs = 300_000;
  const drain = await deniedPrintDrain(deadlineMs, undefined, { combined: true });
  await vi.advanceTimersByTimeAsync(deadlineMs - 10_000);
  assert.ok(drain.gate.denied.length > 0);
  assert.equal(drain.owner().state, 'capturing');
  await vi.advanceTimersByTimeAsync(20_000);
  assert.equal(drain.owner().state, 'unavailable');
  await drain.pending;
  assert.ok(Date.now() - drain.endedAt >= deadlineMs);
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix');
  assert.equal(fs.readFileSync(drain.receipts.artifact(drain.id, 'worker.log'), 'utf8'), 'prefix final');
});

test('running print producer reads the checkpoint once for each busy turn', async () => {
  const drain = await deniedPrintDrain(86_400_000, 'busy', { running: true });
  const start = { ...drain.counts };
  await vi.advanceTimersByTimeAsync(1_000);
  const writes = drain.counts.writes - start.writes;
  assert.ok(writes >= 10, `The producer tried ${writes} writes in 1 s.`);
  // Each busy turn tries one write and reads the committed positions once, at its start.
  assert.equal(drain.counts.reads - start.reads, writes);
  drain.gate.blocked = false;
  drain.end();
  await vi.runAllTimersAsync();
  await drain.pending;
  assert.equal(drain.owner().state, 'finished');
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix final');
});

test('running print producer reads no checkpoint file to place a denied log tail', async () => {
  const drain = await deniedPrintDrain(86_400_000, undefined, { running: true });
  drain.gate.blocked = false;
  await vi.advanceTimersByTimeAsync(100);
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix final');
  // A tail past the delivered bytes waits for a trim that the denied log blocks.
  fs.appendFileSync(drain.alias, ' tail');
  drain.gate.blocked = true;
  const checkpoint = drain.receipts.artifact(drain.id, 'capture.json');
  const readFile = vi.spyOn(fs, 'readFileSync');
  const denials = drain.gate.denied.length;
  await vi.advanceTimersByTimeAsync(1_000);
  assert.ok(drain.gate.denied.length - denials >= 10, 'The producer stopped trying to trim the log.');
  assert.equal(readFile.mock.calls.filter(([file]) => String(file) === checkpoint).length, 0);
  drain.gate.blocked = false;
  drain.end();
  await vi.runAllTimersAsync();
  await drain.pending;
  assert.equal(drain.owner().state, 'finished');
  assert.equal(fs.readFileSync(drain.alias, 'utf8'), 'prefix final');
});

test.each([false, true])(
  'print log continues after observation without recovery, stderr ending %s',
  { tags: ['subprocess'] },
  async (stderrEnding) => {
    const finalSignalName = 'late-final';
    const stdoutPrefix = JSON.stringify({ type: 'progress', text: 'x'.repeat(280_000) }) + '\n';
    const terminal = outputFrames();
    const diagnostic = Buffer.alloc(270_000, 255);
    const extra = `fs.writeSync(1,${JSON.stringify(stdoutPrefix)});fs.writeSync(2,Buffer.alloc(${diagnostic.length},255));
const lateFinish=()=>{if(!fs.existsSync(path.join(process.cwd(),'${finalSignalName}')))return;lateWatcher.close();fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],'Report');fs.writeSync(${stderrEnding ? 2 : 1},${JSON.stringify(terminal)});};
const lateWatcher=fs.watch(process.cwd(),lateFinish);lateFinish();return;`;
    const { receipts, launch, options, started, release, script } = workerFixture(extra, 10_000, false, true);
    const native = { command: process.execPath, commandLine: script, startedAt: 'original-worker-lifetime' };
    let identityPid: number | undefined;
    const runtime = {
      ...frozenRuntime(),
      now: Date.now,
      identity: async (pid: number) => {
        if (!processAlive(pid)) return null;
        identityPid ??= pid;
        assert.equal(pid, identityPid);
        return native;
      },
    };
    const entry = await outputEntry();
    const owner = () => artifactJson(receipts, launch.launchId, 'output-owner.json');
    const alias = launch.standalone!.logAlias!;
    const bounds = { frameBytes: 512_000, readBytes: 17, workBytes: 512 };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = superviseStandalone(receipts, launch.launchId, false, bounds, runtime, undefined, false, entry);
    let secondCapture: ReturnType<DispatchReceipts['capture']> | undefined;
    try {
      await vi.waitFor(
        () => {
          assert.ok(fs.existsSync(started));
          const nativePid = Number(fs.readFileSync(started, 'utf8').trim());
          const observed = receipts.observation(launch.launchId);
          assert.equal((observed?.worker ?? observed?.launcher)?.pid, nativePid);
        },
        { timeout: 5000 },
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;
      assert.equal(receipts.observation(launch.launchId)?.monitor, 'timed-out');
      const nativePid = Number(fs.readFileSync(started, 'utf8').trim());
      assert.equal(owner().producerPid, nativePid);
      assert.notEqual(owner().pid, nativePid);
      const observed = receipts.observation(launch.launchId)!;
      assert.equal((observed.worker ?? observed.launcher)?.pid, nativePid);
      assert.equal(observed.worker, null);
      assert.equal(observed.launcher?.startedAt, native.startedAt);
      let frozen: ReturnType<DispatchReceipts['publish']> | undefined;
      await vi.waitFor(() => {
        frozen ??= publishAvailable(receipts, launch.launchId, 'unknown', 'Frozen report');
      });
      fs.writeFileSync(release, 'emit late output');
      await vi.waitFor(
        () => assert.ok(fs.statSync(receipts.artifact(launch.launchId, 'stdout.log')).size > bounds.workBytes),
        { timeout: 5000 },
      );
      let recovered = false;
      const recovery = superviseStandalone(receipts, launch.launchId, true, bounds, frozenRuntime()).finally(() => {
        recovered = true;
      });
      await vi.waitFor(() => assert.ok(recovered), { timeout: 5000 });
      await recovery;
      await vi.waitFor(
        () => assert.equal(fs.statSync(alias).size, Buffer.byteLength(stdoutPrefix) + diagnostic.length),
        { timeout: 5000 },
      );
      const second = receipts.reserve({ ...launch, origin: 'f'.repeat(24) });
      secondCapture = receipts.capture(second.launchId);
      secondCapture.write(Buffer.from('Second launch'));
      assert.equal(owner().state, 'capturing');
      fs.writeFileSync(path.join(options.cwd, finalSignalName), 'finish native child');
      await vi.waitFor(() => assert.equal(owner().state, 'finished'), { timeout: 5000 });
      const stdout = fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log'));
      const stderr = fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log'));
      assert.equal(stdout.equals(Buffer.from(stdoutPrefix + (stderrEnding ? '' : terminal))), true);
      assert.equal(stderr.equals(Buffer.concat([diagnostic, ...(stderrEnding ? [Buffer.from(terminal)] : [])])), true);
      assert.equal(fs.statSync(receipts.artifact(launch.launchId, 'worker.log')).size, 0);
      assert.equal(fs.readFileSync(alias, 'utf8'), 'Second launch');
      assert.equal((receipts.result(launch.launchId, frozen!.eventId) as any).text, 'Frozen report');
      await superviseStandalone(
        receipts,
        launch.launchId,
        true,
        { ...bounds, readBytes: 64 * 1024, workBytes: 1024 * 1024 },
        frozenRuntime(),
      );
      const event = receipts.latest(launch.launchId)!;
      if (stderrEnding) assert.notEqual(event.report?.sha256, payloadSha256('Report'));
      else {
        assert.equal(event.availability, 'available');
        assert.equal((receipts.result(launch.launchId, event.eventId) as any).text, 'Report');
      }
      assert.equal(fs.readFileSync(alias, 'utf8'), 'Second launch');
    } finally {
      fs.writeFileSync(release, 'release owned child');
      fs.writeFileSync(path.join(options.cwd, finalSignalName), 'finish owned child');
      await pending.catch(() => {});
      await vi.waitFor(() => assert.ok(['finished', 'unavailable'].includes(owner().state)), { timeout: 5000 });
      await vi.waitFor(() => assert.throws(() => process.kill(owner().pid, 0), { code: 'ESRCH' }), { timeout: 5000 });
      await vi.waitFor(() => assert.throws(() => process.kill(owner().producerPid, 0), { code: 'ESRCH' }), {
        timeout: 5000,
      });
      secondCapture?.close();
    }
  },
);

test('reused explicit log and report aliases keep each launch capture and frozen report separate', async () => {
  const { home, args } = fixture();
  const log = path.join(home, 'reused.log');
  const parsed = parseRun([...args, '--log', log]);
  assert.ok(parsed.alias);
  const receipts = new DispatchReceipts(home);
  const reserve = () =>
    admit(receipts, parsed.options, { prompt: parsed.prompt, completion: 'manual', alias: parsed.alias, input: false });
  const first = reserve();
  const capture1 = receipts.capture(first.launchId);
  const second = reserve();
  const capture2 = receipts.capture(second.launchId);
  try {
    capture1.write(Buffer.from('First raw'));
    capture2.write(Buffer.from('Second raw'));
    const event1 = publishAvailable(receipts, first.launchId, 'succeeded', 'First report');
    const event2 = publishAvailable(receipts, second.launchId, 'succeeded', 'Second report');
    capture1.write(Buffer.from(' late'));
    assert.equal(fs.readFileSync(log, 'utf8'), 'Second raw');
    assert.equal(fs.readFileSync(receipts.artifact(first.launchId, 'worker.log'), 'utf8'), 'First raw late');
    assert.equal(fs.readFileSync(parsed.alias, 'utf8'), 'Second report');
    fs.writeFileSync(log, 'Caller changed alias');
    fs.writeFileSync(parsed.alias, 'Caller changed report');
    assert.equal((receipts.result(first.launchId, event1.eventId) as any).text, 'First report');
    assert.equal((receipts.result(second.launchId, event2.eventId) as any).text, 'Second report');
    assert.throws(() => receipts.reserve({ ...first, alias: log }), /separate paths/);
  } finally {
    capture1.close();
    capture2.close();
  }
  fs.writeFileSync(log, 'Second raw');
  receipts.input(first.launchId, parsed.prompt);
  const output = Buffer.from(outputFrames());
  fs.writeFileSync(receipts.artifact(first.launchId, 'stdout.log'), output);
  fs.writeFileSync(receipts.artifact(first.launchId, 'stderr.log'), 'Recovered stderr');
  fs.writeFileSync(receipts.artifact(first.launchId, 'native.md'), 'Report');
  observe(receipts, first.launchId, { sessionId: session, exitCode: 0, monitor: 'timed-out' });
  const privateBefore = fs.readFileSync(receipts.artifact(first.launchId, 'worker.log'));
  const aliasBefore = fs.readFileSync(log);
  const secondBefore = fs.readFileSync(receipts.artifact(second.launchId, 'worker.log'));
  const spawns = vi.mocked(childProcess.spawn).mock.calls.length;
  let now = 0;
  await superviseStandalone(
    receipts,
    first.launchId,
    true,
    { frameBytes: 1024, readBytes: 17, workBytes: 64 },
    {
      now: () => now,
      identity: async () => null,
      yield: async () => {
        if (receipts.scan(first.launchId)) now += first.standalone!.deadlineMs;
      },
    },
  );
  assert.deepEqual(
    fs.readFileSync(receipts.artifact(first.launchId, 'worker.log')),
    Buffer.concat([privateBefore, output.subarray(0, 64), Buffer.from('Recovered stderr')]),
  );
  assert.deepEqual(fs.readFileSync(log), aliasBefore);
  assert.deepEqual(fs.readFileSync(receipts.artifact(second.launchId, 'worker.log')), secondBefore);
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, spawns);
  fs.appendFileSync(receipts.artifact(second.launchId, 'worker.log'), 'Uncommitted suffix');
  fs.appendFileSync(log, 'Uncommitted suffix');
  const resumed = receipts.capture(second.launchId);
  resumed.close();
  assert.deepEqual(fs.readFileSync(receipts.artifact(second.launchId, 'worker.log')), secondBefore);
  assert.deepEqual(fs.readFileSync(log), aliasBefore);
});

test(
  'background log continues after observation and recovers without taking a reused alias',
  { tags: ['subprocess'], timeout: PROCESS_CASE },
  async () => {
    const { receipts, launch, options, script, calls } = backgroundFixture(true);
    const registry = path.join(options.cwd, 'registry.json');
    const native = path.join(options.cwd, 'native-output');
    const registryEntry = { id: 'deadbeef', sessionId: session, state: 'working', pid: process.pid };
    fs.writeFileSync(registry, JSON.stringify([registryEntry]));
    const first = Buffer.concat([Buffer.from('Native prefix\n'), Buffer.alloc(270_000, 255)]);
    fs.writeFileSync(native, first);
    fs.writeFileSync(
      script,
      `const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({args})+'\\n');if(args.includes('--bg')){process.stdin.resume();process.stdin.on('end',()=>console.log('backgrounded · deadbeef · ${options.name}'));}else if(args[0]==='agents')process.stdout.write(fs.readFileSync(${JSON.stringify(registry)}));else if(args[0]==='logs'){if(args[1]!=='deadbeef')process.exitCode=1;else fs.writeSync(1,fs.readFileSync(${JSON.stringify(native)}));}`,
    );
    const entry = await outputEntry();
    const owner = () => artifactJson(receipts, launch.launchId, 'output-owner.json');
    const capturedNative = receipts.artifact(launch.launchId, 'native.log');
    const bounds = { frameBytes: 512_000, readBytes: 17, workBytes: 512 };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const pending = superviseStandalone(receipts, launch.launchId, false, bounds, undefined, undefined, false, entry);
    const pids = new Set<number>();
    let secondCapture: ReturnType<DispatchReceipts['capture']> | undefined;
    try {
      await vi.waitFor(() => assert.ok(fs.readFileSync(options.logAlias!).equals(first)), PROCESS_WAIT);
      pids.add(owner().pid);
      now = options.deadlineMs;
      await vi.advanceTimersByTimeAsync(options.deadlineMs);
      await pending;
      assert.equal(receipts.observation(launch.launchId)?.monitor, 'timed-out');
      assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
      assert.equal(receipts.observation(launch.launchId)?.worker, null);
      assert.equal(owner().backgroundId, 'deadbeef');
      assert.equal(owner().state, 'capturing');
      const frozen = publishAvailable(receipts, launch.launchId, 'unknown', 'Frozen response');
      fs.writeFileSync(registry, '[]');
      const late = Buffer.concat([Buffer.from('Late bytes\n'), Buffer.alloc(280_000, 254)]);
      fs.appendFileSync(native, late);
      const combined = Buffer.concat([first, late]);
      await vi.waitFor(() => assert.ok(fs.readFileSync(options.logAlias!).equals(combined)), PROCESS_WAIT);
      assert.equal(owner().state, 'capturing');
      let recovered1 = false;
      const recovery1 = superviseStandalone(
        receipts,
        launch.launchId,
        true,
        bounds,
        undefined,
        undefined,
        false,
        entry,
      ).finally(() => {
        recovered1 = true;
      });
      await vi.waitFor(() => assert.ok(recovered1), PROCESS_WAIT);
      await recovery1;
      const spawned = vi.mocked(childProcess.spawn);
      const duplicateIndex = spawned.mock.calls.map((args) => args[1]?.[0] === entry).lastIndexOf(true);
      const duplicate = spawned.mock.results[duplicateIndex].value as ChildProcess;
      await vi.waitFor(() => assert.ok(duplicate.exitCode !== null || duplicate.signalCode !== null), PROCESS_WAIT);
      assert.equal(owner().pid, [...pids][0]);
      const second = receipts.reserve({ ...launch, origin: 'e'.repeat(24) });
      secondCapture = receipts.capture(second.launchId);
      secondCapture.native(Buffer.from('Second launch'));
      assert.equal(fs.readFileSync(options.logAlias!, 'utf8'), 'Second launch');
      fs.renameSync(capturedNative, capturedNative + '.saved');
      fs.mkdirSync(capturedNative);
      fs.appendFileSync(native, 'Survives capture failure\n');
      await vi.waitFor(() => assert.equal(owner().state, 'unavailable'), PROCESS_WAIT);
      await vi.waitFor(() => assert.throws(() => process.kill(owner().pid, 0), { code: 'ESRCH' }), PROCESS_WAIT);
      assert.equal(
        fs.readFileSync(native).equals(Buffer.concat([combined, Buffer.from('Survives capture failure\n')])),
        true,
      );
      fs.rmdirSync(capturedNative);
      fs.renameSync(capturedNative + '.saved', capturedNative);
      fs.writeFileSync(registry, JSON.stringify([{ ...registryEntry, state: 'stopped' }]));
      let recovered2 = false;
      const recovery2 = superviseStandalone(
        receipts,
        launch.launchId,
        true,
        bounds,
        undefined,
        undefined,
        false,
        entry,
      ).finally(() => {
        recovered2 = true;
      });
      await vi.waitFor(() => assert.ok(recovered2), PROCESS_WAIT);
      await recovery2;
      await vi.waitFor(() => {
        assert.notEqual(owner().pid, [...pids][0]);
        pids.add(owner().pid);
        assert.equal(owner().state, 'finished');
      }, PROCESS_WAIT);
      assert.equal(fs.readFileSync(capturedNative).equals(fs.readFileSync(native)), true);
      assert.equal(fs.readFileSync(options.logAlias!, 'utf8'), 'Second launch');
      assert.equal((receipts.result(launch.launchId, frozen.eventId) as any).text, 'Frozen response');
      const position = artifactJson(receipts, launch.launchId, 'capture.json');
      assert.equal(position.sources['native-source.log'].offset, fs.statSync(native).size);
      const invoked = readJsonLines(calls);
      assert.equal(invoked.filter((row) => row.args.includes('--bg')).length, 1);
      assert.ok(invoked.filter((row) => row.args[0] === 'logs').every((row) => row.args[1] === 'deadbeef'));
      assert.equal(receipts.latest(launch.launchId)?.eventId, frozen.eventId);
    } finally {
      fs.writeFileSync(registry, JSON.stringify([{ ...registryEntry, state: 'stopped' }]));
      if (fs.existsSync(capturedNative) && fs.statSync(capturedNative).isDirectory()) {
        fs.rmdirSync(capturedNative);
        fs.renameSync(capturedNative + '.saved', capturedNative);
      }
      now += options.deadlineMs;
      await vi.advanceTimersByTimeAsync(options.deadlineMs);
      await pending.catch(() => {});
      if (fs.existsSync(receipts.artifact(launch.launchId, 'output-owner.json'))) pids.add(owner().pid);
      for (const pid of pids)
        await vi.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }), PROCESS_WAIT);
      for (const [index, args] of vi.mocked(childProcess.spawn).mock.calls.entries()) {
        if (args[1]?.[0] !== entry) continue;
        const child = vi.mocked(childProcess.spawn).mock.results[index].value as ChildProcess;
        await vi.waitFor(() => assert.ok(child.exitCode !== null || child.signalCode !== null), PROCESS_WAIT);
      }
      secondCapture?.close();
    }
  },
);

test.each(['done', 'missing'] as const)(
  'background log producer drains final bytes and handles %s without changing results',
  { tags: ['subprocess'] },
  async (ending) => {
    const { receipts, launch, options, script } = backgroundFixture(true);
    const row = { id: 'deadbeef', sessionId: session, state: 'working' };
    let rows = [row];
    const stdout = Buffer.from('Launcher stdout\n');
    const stderr = Buffer.from([100, 105, 97, 103, 0, 255, 10]);
    fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), stdout);
    fs.writeFileSync(receipts.artifact(launch.launchId, 'stderr.log'), stderr);
    receipts.background(launch.launchId, 'deadbeef');
    observe(receipts, launch.launchId, { sessionId: session, monitor: 'timed-out' });
    const observation = receipts.observation(launch.launchId);
    const frozen = publishAvailable(receipts, launch.launchId, 'unknown', 'Frozen response');
    const first = Buffer.concat([Buffer.from('Native prefix\n'), Buffer.alloc(270_000, 255)]);
    const final = Buffer.concat([first, Buffer.from('Final bytes\n'), Buffer.alloc(280_000, 254)]);
    const snapshots: string[] = [];
    const logArgs: string[][] = [];
    const registry = nativeRegistry();
    registry.mockImplementation((_command, args) => {
      assert.ok(registry.mock.calls.length <= 6, 'Registry invocation bound exceeded.');
      assert.deepEqual(args, [script, 'agents', '--json']);
      const snapshot = JSON.stringify(rows);
      snapshots.push(snapshot);
      return registryReply(snapshot);
    });
    const owner = () => artifactJson(receipts, launch.launchId, 'output-owner.json');
    vi.mocked(childProcess.spawn).mockImplementation((_command, args, settings) => {
      assert.ok(vi.mocked(childProcess.spawn).mock.calls.length <= 6, 'Log invocation bound exceeded.');
      logArgs.push([...(args as string[])].slice(1));
      assert.equal(owner().state, 'capturing');
      fs.writeSync((settings!.stdio as number[])[1], snapshots.length === 1 ? first : final);
      const child = new ChildProcess();
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timeout = globalThis.setTimeout;
    let paused!: () => void;
    const nextPause = () =>
      new Promise<void>((resolve) => {
        paused = resolve;
      });
    let polling = nextPause();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: () => void,
      milliseconds?: number,
      ...args: unknown[]
    ) => {
      const timer = timeout(callback, milliseconds, ...args);
      // The producer arms its registry poll only after draining the current log snapshot.
      if (milliseconds === 2_000) paused();
      return timer;
    }) as typeof setTimeout);
    let finished = false;
    const pending = produceStandaloneOutput(receipts, launch.launchId).then(() => {
      finished = true;
    });
    try {
      await Promise.race([polling, pending]);
      assert.equal(fs.readFileSync(options.logAlias!).equals(first), true);
      assert.equal(owner().state, 'capturing');
      rows = ending === 'done' ? [{ ...row, state: 'done' }] : [];
      polling = nextPause();
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.race([polling, pending]);
      assert.equal(fs.readFileSync(options.logAlias!).equals(final), true);
      if (ending === 'done') {
        assert.equal(owner().state, 'finished', 'Capture must finish after the done snapshot and final drain.');
        await pending;
        assert.equal(snapshots.length, 2);
        assert.equal(JSON.parse(snapshots[1])[0].state, 'done');
      } else {
        assert.equal(owner().state, 'capturing', 'Missing registry rows must retain capture.');
        for (let iteration = 0; iteration < 2; iteration++) {
          polling = nextPause();
          await vi.advanceTimersByTimeAsync(2_000);
          await Promise.race([polling, pending]);
          assert.equal(snapshots.length, iteration + 3);
          assert.equal(owner().state, 'capturing', 'Missing registry rows must retain capture.');
          assert.equal(finished, false);
        }
        assert.ok(snapshots.slice(1).every((snapshot) => snapshot === '[]'));
      }
      assert.ok(logArgs.every((args) => JSON.stringify(args) === JSON.stringify(['logs', 'deadbeef'])));
      assert.equal(fs.readFileSync(receipts.artifact(launch.launchId, 'native.log')).equals(final), true);
      assert.equal(fs.readFileSync(receipts.artifact(launch.launchId, 'native-source.log')).equals(final), true);
      assert.equal(
        fs.readFileSync(receipts.artifact(launch.launchId, 'worker.log')).equals(Buffer.concat([stdout, stderr])),
        true,
      );
      assert.equal(fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log')).equals(stdout), true);
      assert.equal(fs.readFileSync(receipts.artifact(launch.launchId, 'stderr.log')).equals(stderr), true);
      assert.deepEqual(receipts.observation(launch.launchId), observation);
      assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
      assert.equal(receipts.latest(launch.launchId)?.eventId, frozen.eventId);
      assert.equal(receipts.latest(launch.launchId)?.outcome, 'unknown');
      assert.equal((receipts.result(launch.launchId, frozen.eventId) as any).text, 'Frozen response');
    } finally {
      rows = [{ ...row, state: 'stopped' }];
      await Promise.race([polling, pending]);
      if (!finished) {
        await vi.advanceTimersByTimeAsync(2_000);
      }
      await pending;
    }
  },
);

test(
  'explicit writable Claude log retains native bytes through the exact accepted background ID',
  { tags: ['subprocess'] },
  async () => {
    const { receipts, launch, options, calls } = backgroundFixture(true);
    await superviseStandalone(receipts, launch.launchId, false);
    const native = Buffer.from([110, 97, 116, 105, 118, 101, 0, 255]);
    assert.deepEqual(fs.readFileSync(options.logAlias!), native);
    assert.deepEqual(fs.readFileSync(receipts.artifact(launch.launchId, 'native.log')), native);
    assert.match(fs.readFileSync(receipts.artifact(launch.launchId, 'stdout.log'), 'utf8'), /backgrounded/);
    const invoked = readJsonLines(calls);
    assert.deepEqual(invoked.find((row) => row.args[0] === 'logs').args, ['logs', 'deadbeef']);
    assert.equal(receipts.observation(launch.launchId)?.exitCode, null);
    assert.equal(receipts.latest(launch.launchId)?.availability, 'pending');
  },
);

test('source observation cancellation stops further reservations', () => {
  const controller = new AbortController();
  const work = new ObservationWork(1000, { ...frozenRuntime(), signal: controller.signal }, 100);
  assert.equal(work.reserve(1), true);
  controller.abort();
  assert.equal(work.reserve(1), false);
  assert.equal(work.remaining, 99);
});

test.each(['replacement', 'rewrite'] as const)(
  'completed background %s refuses report publication after source binding',
  async (change) => {
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    const parsed = parseRun(withProvider(args, 'claude'), { CLAUDE_BIN: process.execPath, ARC_PROJECTS_ROOT: root });
    const receipts = new DispatchReceipts(home);
    const { launchId: id } = admitParsed(receipts, parsed);
    const dir = path.join(root, projectSlug(home));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${session}.jsonl`);
    const text = jsonLines([{ ...claudeUser(parsed.prompt), sessionId: session, cwd: home }, claudeAnswer('Report')]);
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
      fs.writeFileSync(file, text);
      fs.writeSync((settings.stdio as number[])[1], `backgrounded · deadbeef · ${parsed.options.name}\n`);
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    nativeRegistry().mockImplementation(() =>
      registryReply(JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'stopped' }])),
    );
    const bind = receipts.standaloneSession.bind(receipts);
    let changed = false;
    vi.spyOn(receipts, 'standaloneSession').mockImplementation((launchId, nativeId) => {
      const accepted = bind(launchId, nativeId);
      if (nativeId && receipts.startup(id) && !changed) {
        changed = true;
        if (change === 'replacement') fs.renameSync(file, file + '.original');
        fs.writeFileSync(file, change === 'rewrite' ? text.replace('{', '{ ') : text);
      }
      return accepted;
    });
    const bounds = { frameBytes: 65536, readBytes: 1024, workBytes: 128 * 1024 };
    await superviseStandalone(receipts, id, false, bounds, frozenRuntime());
    assert.equal(changed, true, 'The completed source changed after binding.');
    assert.equal(receipts.startupRefused(id), true);
    assert.equal(receipts.latest(id)?.availability, 'pending');
    assert.equal(receipts.latest(id)?.report, null);
    assert.equal(receipts.standaloneSession(id), session);
    const accepted = JSON.parse(fs.readFileSync(path.join(receipts.root, id, 'accepted.json'), 'utf8'));
    assert.equal(accepted.startupRequired, true);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  },
);

test.each(['replacement', 'rewrite', 'append'] as const)(
  'candidate completion preserves the first prefix across boundary %s',
  async (change) => {
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    fs.mkdirSync(root);
    const parsed = parseRun(args, { CODEX_BIN: process.execPath, ARC_CODEX_ROOT: root });
    const receipts = new DispatchReceipts(home);
    const { launchId: id } = admitParsed(receipts, parsed);
    const file = path.join(root, `rollout-${session}.jsonl`);
    const opening = JSON.stringify({ type: 'session_meta', payload: { id: session, cwd: home } }) + '\n';
    const bounds = { frameBytes: 65536, readBytes: 1024, workBytes: 128 * 1024 };
    const runtime = frozenRuntime();
    const work = new ObservationWork(1000, runtime, bounds.workBytes);
    const initial = await nativeSourceWitness(
      receipts,
      id,
      parsed.options,
      parsed.prompt,
      bounds,
      runtime,
      1000,
      false,
      work,
    );
    fs.writeFileSync(file, opening.slice(0, 10));
    assert.equal(await initial(session), 'pending');
    const first = receipts.sourceCandidate(id);
    assert.ok(first);
    fs.appendFileSync(file, opening.slice(10));
    const open = fs.openSync;
    let sourceOpens = 0;
    let changed = false;
    vi.spyOn(fs, 'openSync').mockImplementation((target, ...rest) => {
      if (String(target) === file && ++sourceOpens === 3) {
        changed = true;
        if (change === 'replacement') fs.renameSync(file, file + '.original');
        if (change === 'append') fs.appendFileSync(file, '\n');
        else fs.writeFileSync(file, change === 'rewrite' ? opening.replace('{', '{ ') : opening);
      }
      return Reflect.apply(open, fs, [target, ...rest]);
    });
    const recovered = await nativeSourceWitness(
      receipts,
      id,
      parsed.options,
      parsed.prompt,
      bounds,
      runtime,
      1000,
      true,
      work,
    );
    const result = await recovered(session);
    assert.equal(changed, true, 'The source changed on the opening after two validation opens.');
    assert.equal(result, change === 'append' ? 'ready' : 'refused');
    assert.equal(!!receipts.startup(id), change === 'append');
    assert.deepEqual(receipts.sourceCandidate(id), first);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 0);
  },
);

test.each(['live', 'recovery'] as const)(
  'multi-chunk %s observation bounds witness reads and delivers the native report',
  async (mode) => {
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    fs.mkdirSync(root);
    for (let index = 0; index < 100; index++) fs.writeFileSync(path.join(root, `prior-${index}.jsonl`), '');
    const parsed = parseRun(args, { CODEX_BIN: process.execPath, ARC_CODEX_ROOT: root });
    const receipts = new DispatchReceipts(home);
    const { launchId: id } = admitParsed(receipts, parsed);
    const file = path.join(root, `rollout-${session}.jsonl`);
    const opening = JSON.stringify({ type: 'session_meta', payload: { id: session, cwd: home } }) + '\n';
    const output = jsonLines([
      { type: 'thread.started', thread_id: session },
      { type: 'turn.started' },
      ...Array.from({ length: 100 }, (_, index) => ({
        type: 'item.started',
        item: { id: String(index), type: 'reasoning', text: 'x'.repeat(80) },
      })),
      { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Report' } },
      { type: 'turn.completed' },
    ]);
    const bounds = { frameBytes: 1024, readBytes: 128, workBytes: 256 * 1024 };
    const runtime = frozenRuntime();
    if (mode === 'recovery') {
      await nativeSourceWitness(
        receipts,
        id,
        parsed.options,
        parsed.prompt,
        bounds,
        runtime,
        1000,
        false,
        new ObservationWork(1000, runtime, bounds.workBytes),
      );
      receipts.observation(id, {
        supervisor: { pid: process.pid, token: 'test' },
        worker: null,
        sessionId: null,
        exitCode: 0,
        signal: null,
        monitor: 'observing',
      });
      fs.writeFileSync(receipts.artifact(id, 'stdout.log'), output);
      fs.writeFileSync(receipts.artifact(id, 'stderr.log'), '');
      fs.writeFileSync(file, opening);
      fs.writeFileSync(receipts.artifact(id, 'native.md'), 'Report');
    } else {
      const child = providerChild();
      vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
        fs.writeFileSync(file, opening);
        fs.writeFileSync(receipts.artifact(id, 'native.md'), 'Report');
        fs.writeSync((settings.stdio as number[])[1], output);
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      });
    }
    const binary = path.join(receipts.root, id, 'source-paths.bin');
    const read = fs.readSync;
    let binaryBytes = 0;
    vi.spyOn(fs, 'readSync').mockImplementation((...values) => {
      if (fs.existsSync(binary)) {
        const expected = fs.statSync(binary, { bigint: true });
        const actual = fs.fstatSync(values[0], { bigint: true });
        if (actual.dev === expected.dev && actual.ino === expected.ino)
          binaryBytes += (values as unknown as number[])[3];
      }
      return Reflect.apply(read, fs, values);
    });
    const reserve = ObservationWork.prototype.reserve;
    let requested = 0;
    vi.spyOn(ObservationWork.prototype, 'reserve').mockImplementation(function (this: ObservationWork, bytes) {
      requested += bytes;
      return reserve.call(this, bytes);
    });
    await superviseStandalone(receipts, id, mode === 'recovery', bounds, runtime);
    assert.ok(binaryBytes <= 2 * 100 * 32, `Repeated frames charged ${binaryBytes} binary bytes.`);
    assert.ok(requested <= bounds.workBytes, `The observation requested ${requested} bytes.`);
    assert.equal(receipts.latest(id)?.availability, 'available');
    assert.equal(receipts.latest(id)?.outcome, 'succeeded');
    assert.ok(receipts.startup(id));
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, mode === 'live' ? 1 : 0);
  },
);

test.each(
  (['claude', 'codex'] as const).flatMap((provider) =>
    (['ready', 'unavailable'] as const).flatMap((preparation) =>
      [60, 100].map((consumed) => ({ provider, preparation, consumed })),
    ),
  ),
)(
  'native $provider $preparation worker timer retains the deadline consumed by preparation at $consumed ms',
  async ({ provider, preparation, consumed }) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    const parsed = parseRun(withProvider(args, provider), {
      CLAUDE_BIN: process.execPath,
      CODEX_BIN: process.execPath,
      ARC_PROJECTS_ROOT: root,
      ARC_CODEX_ROOT: root,
    });
    parsed.options.deadlineMs = 100;
    const dir = provider === 'claude' ? path.join(root, projectSlug(home)) : root;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'prior.jsonl'), '');
    const receipts = new DispatchReceipts(home);
    const { launchId: id } = admitParsed(receipts, parsed);
    const child = providerChild();
    vi.spyOn(child, 'unref').mockImplementation(() => {});
    let started!: () => void;
    const spawnReady = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      started();
      return child;
    });
    let prepared = false;
    if (preparation === 'unavailable')
      vi.spyOn(fs.promises, 'opendir').mockImplementationOnce(async () => {
        prepared = true;
        await vi.advanceTimersByTimeAsync(consumed);
        throw Object.assign(new Error('Session source directory is unavailable.'), { code: 'EACCES' });
      });
    const runtime = {
      ...frozenRuntime(),
      now: () => Date.now(),
      yield: async () => {
        if (!prepared) {
          prepared = true;
          await vi.advanceTimersByTimeAsync(consumed);
        }
      },
    };
    let finished = false;
    const pending = superviseStandalone(
      receipts,
      id,
      false,
      { frameBytes: 1024, readBytes: 128, workBytes: 65536 },
      runtime,
    ).then((status) => {
      finished = true;
      return status;
    });
    await spawnReady;
    assert.equal(Date.now(), consumed);
    assert.equal(receipts.sourceBaseline(id)?.state, preparation);
    if (consumed < 100) await vi.advanceTimersByTimeAsync(100 - consumed - 1);
    assert.equal(finished, false);
    await vi.advanceTimersByTimeAsync(consumed < 100 ? 1 : 0);
    assert.equal(finished, true, 'The open worker must stop observation at the original deadline.');
    await pending;
    assert.equal(receipts.observation(id)?.monitor, 'timed-out');
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  },
);

test.each([
  'source arrives',
  'cancelled',
  'receipt removed',
  'receipt removed at release',
  'anchor removed',
  'receipt replaced',
  'receipt redirected',
] as const)('pending source observation handles %s through bounded wakeups after provider exit', async (mode) => {
  const { home, args } = fixture();
  const root = path.join(home, 'native');
  fs.mkdirSync(root);
  const parsed = parseRun(args, { CODEX_BIN: process.execPath, ARC_CODEX_ROOT: root });
  parsed.options.deadlineMs = 500;
  const receipts = new DispatchReceipts(home);
  const { launchId: id } = admitParsed(receipts, parsed);
  const file = path.join(root, `rollout-${session}.jsonl`);
  const child = providerChild();
  vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
    fs.writeFileSync(receipts.artifact(id, 'native.md'), 'Report');
    fs.writeSync(
      (settings.stdio as number[])[1],
      jsonLines([
        { type: 'thread.started', thread_id: session },
        { type: 'turn.started' },
        { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Report' } },
        { type: 'turn.completed' },
      ]),
    );
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  const controller = new AbortController();
  let clock = 0;
  let wakes = 0;
  let settled = false;
  const directory = path.join(receipts.root, id);
  const monitor = path.join(directory, 'monitor.json');
  let retainedMonitor: Buffer | undefined;
  let retainedFiles: string[] | undefined;
  const lstat = fs.lstatSync;
  if (mode === 'receipt removed at release') {
    const monitorClaim = receipts.monitor.bind(receipts);
    vi.spyOn(receipts, 'monitor').mockImplementation((...values) => {
      const owner = monitorClaim(...values);
      return {
        ...owner,
        close: (eventId) => {
          fs.unlinkSync(path.join(directory, 'receipt.json'));
          settled = true;
          retainedMonitor = fs.readFileSync(monitor);
          retainedFiles = fs.readdirSync(directory).sort();
          owner.close(eventId);
        },
      };
    });
  }
  if (mode === 'receipt redirected')
    vi.spyOn(fs, 'lstatSync').mockImplementation((target, ...rest) => {
      const result = Reflect.apply(lstat, fs, [target, ...rest]);
      return settled && String(target) === directory
        ? Object.assign(Object.create(result!), { isSymbolicLink: () => true })
        : result;
    });
  const opendir = fs.promises.opendir;
  let catalogReadsAfterCancel = 0;
  vi.spyOn(fs.promises, 'opendir').mockImplementation(async (...values) => {
    if (controller.signal.aborted || settled) catalogReadsAfterCancel++;
    return Reflect.apply(opendir, fs.promises, values);
  });
  const runtime = {
    ...frozenRuntime(),
    signal: controller.signal,
    now: () => clock,
    yield: async () => {
      clock += 10;
    },
    wait: async (duration: number) => {
      wakes++;
      clock += duration;
      assert.ok(duration > 0 && duration <= 100);
      if (mode === 'source arrives' || mode === 'receipt removed at release')
        fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id: session, cwd: home } }) + '\n');
      else if (mode === 'cancelled') {
        controller.abort();
        if (wakes > 1) clock = 500;
      } else {
        const receipt = path.join(directory, 'receipt.json');
        if (mode === 'receipt removed') fs.unlinkSync(receipt);
        if (mode === 'anchor removed') fs.unlinkSync(path.join(receipts.root, `${id}.json`));
        if (mode === 'receipt replaced') {
          const bytes = fs.readFileSync(receipt);
          fs.renameSync(receipt, receipt + '.original');
          fs.writeFileSync(receipt, bytes);
        }
        settled = true;
        retainedMonitor = fs.readFileSync(monitor);
        retainedFiles = fs.readdirSync(directory).sort();
      }
    },
  };
  const pending = superviseStandalone(
    receipts,
    id,
    false,
    { frameBytes: 1024, readBytes: 128, workBytes: 65536 },
    runtime,
  );
  if (mode === 'receipt replaced') await assert.rejects(pending, /authoritative dispatch receipt was replaced/);
  else if (mode === 'receipt redirected') await assert.rejects(pending, /dispatch path is redirected/);
  else await pending;
  if (settled) {
    assert.deepEqual(
      fs.readFileSync(monitor),
      retainedMonitor,
      'Missing or replaced receipt evidence grants no ownership writes.',
    );
    assert.deepEqual(
      fs.readdirSync(directory).sort(),
      retainedFiles,
      'The private witness tail must not recreate receipt artifacts.',
    );
  } else assert.equal(!!receipts.startup(id), mode === 'source arrives');
  assert.equal(catalogReadsAfterCancel, 0, 'Cancellation must stop source enumeration.');
  assert.equal(wakes, 1, 'Pending source observation must use one runtime wakeup.');
  if (mode === 'source arrives') assert.equal(receipts.latest(id)?.availability, 'available');
  assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
});

// A Codex or Claude run whose worker writes its complete output at once. With `log`, the producer is a child that this
// process plays: it delivers both channels, saves its state and exits at `exit()`. Without `producer`, the supervisor
// gets no producer entry and starts the worker itself.
function rawOutputRun({
  log = false,
  producer = log,
  provider = 'codex',
  code = 0,
  frames: output = outputFrames(),
  report = 'Report',
  transcript: saved = true,
}: {
  log?: boolean;
  producer?: boolean;
  provider?: 'claude' | 'codex';
  code?: number;
  frames?: string;
  report?: string | null;
  transcript?: boolean;
} = {}) {
  const { home, args } = fixture();
  const root = path.join(home, 'native');
  fs.mkdirSync(root);
  const parsed = parseRun(
    [...withProvider(args, provider), ...(provider === 'claude' ? ['--read-only'] : [])].concat(
      log ? ['--log', path.join(home, 'output.log')] : [],
    ),
    { CODEX_BIN: process.execPath, CLAUDE_BIN: process.execPath, ARC_CODEX_ROOT: root, ARC_PROJECTS_ROOT: root },
  );
  const receipts = new DispatchReceipts(home);
  const { launchId: id } = admitParsed(receipts, parsed);
  const source = path.join(root, `rollout-${session}.jsonl`);
  const child = providerChild({ pid: 4242 });
  const raw = path.join(receipts.root, id, 'stdout.log');
  const stderr = path.join(receipts.root, id, 'stderr.log');
  const text = provider === 'codex' ? output : claudeResult(parsed.options.sessionHint);
  vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
    const [, out, diagnostic] = settings.stdio as number[];
    if (saved) fs.writeFileSync(source, jsonLines([{ type: 'session_meta', payload: { id: session, cwd: home } }]));
    fs.writeSync(out, text);
    fs.writeSync(diagnostic, 'Diagnostic\n');
    if (report !== null) fs.writeFileSync(receipts.artifact(id, 'native.md'), report);
    queueMicrotask(() => {
      if (!producer) return child.emit('close', code, null);
      const capture = receipts.capture(id, 65536, true);
      for (const name of ['stdout.log', 'stderr.log'] as const) {
        const bytes = fs.readFileSync(receipts.artifact(id, name));
        const stat = fs.statSync(receipts.artifact(id, name), { bigint: true });
        capture.write(bytes, name, { offset: bytes.length, identity: `${stat.dev}:${stat.ino}` });
      }
      capture.close();
      fs.writeFileSync(receipts.artifact(id, 'output-owner.json'), JSON.stringify({ pid: 4242, state: 'finished' }));
      child.emit('message', { type: 'started', pid: 2147483646 });
      return child.emit('message', { type: 'ended', code, signal: null });
    });
    return child;
  });
  return {
    receipts,
    id,
    raw,
    text,
    stderr,
    source,
    logFile: parsed.options.logAlias!,
    exit: () => child.emit('exit', 0, null),
    monitor: () => JSON.parse(fs.readFileSync(path.join(receipts.root, id, 'monitor.json'), 'utf8')),
    supervise: (recovery = false, runtime: Parameters<typeof superviseStandalone>[4] = frozenRuntime()) =>
      superviseStandalone(
        receipts,
        id,
        recovery,
        undefined,
        runtime,
        undefined,
        false,
        producer && !recovery ? 'producer-entry' : undefined,
      ),
  };
}
// Counts the descriptors of this process that still hold `file`.
function openHandles(file: string) {
  const { dev, ino } = fs.statSync(file, { bigint: true });
  return Array.from({ length: 1024 }, (_, fd) => fd).filter((fd) => {
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      return stat.dev === dev && stat.ino === ino;
    } catch {
      return false;
    }
  }).length;
}
// Runs `change` once, just after the run publishes its result.
function afterPublish(receipts: DispatchReceipts, change: () => void) {
  const publish = receipts.publish.bind(receipts);
  vi.spyOn(receipts, 'publish').mockImplementationOnce((...values) => {
    const event = publish(...values);
    change();
    return event;
  });
}
function assertKept(run: ReturnType<typeof rawOutputRun>, bytes: string | Buffer = run.text) {
  assert.deepEqual(fs.readFileSync(run.raw), Buffer.from(bytes));
  assert.equal(openHandles(run.raw), 0);
  assert.equal(run.monitor().phase, undefined);
  assert.equal(run.monitor().released, true);
  run.receipts.monitor(run.id).release();
}

test.each([false, true])(
  'a successful run clears its raw output and answers from its saved status, log %s',
  async (log) => {
    const run = rawOutputRun({ log });
    const { receipts, id } = run;
    afterPublish(receipts, run.exit);
    const status = await run.supervise();
    assert.equal(fs.readFileSync(run.raw, 'utf8'), '');
    assert.equal(openHandles(run.raw), 0);
    assert.equal(fs.readFileSync(run.stderr, 'utf8'), 'Diagnostic\n');
    assert.deepEqual(run.monitor(), {
      token: receipts.observation(id)!.supervisor.token,
      released: true,
      phase: 'closed',
    });
    fs.rmSync(run.source);
    const files = () =>
      fs.readdirSync(path.dirname(run.raw)).filter((name) => !name.endsWith('.lock') && !name.endsWith('.released'));
    const before = files();
    assert.deepEqual(await run.supervise(true), status);
    assert.deepEqual(files(), before);
    assert.equal(receipts.observation(id)?.monitor, 'finished');
    assert.equal((receipts.result(id, receipts.latest(id)!.eventId) as { text: string }).text, 'Report');
    if (log) assert.equal(fs.readFileSync(run.logFile, 'utf8'), run.text + 'Diagnostic\n');
  },
);

test('a successful run closes after a claim held its write lock', async () => {
  const run = rawOutputRun();
  const { receipts, id } = run;
  const claim = receipts.monitor.bind(receipts);
  const tries: string[] = [];
  vi.spyOn(receipts, 'monitor').mockImplementationOnce((...values) => {
    const lease = claim(...values);
    const close = (eventId: string) => {
      try {
        lease.close(eventId);
        tries.push('closed');
      } catch (error) {
        tries.push(String(error));
        throw error;
      }
    };
    return {
      ...lease,
      close: (eventId) => {
        if (tries.length) return close(eventId);
        // The claim reads the event while it holds the lock, and the first try of the close runs there.
        const event = receipts.event.bind(receipts);
        let refused: unknown;
        vi.spyOn(receipts, 'event').mockImplementationOnce((...one) => {
          try {
            close(eventId);
          } catch (error) {
            refused = error;
          }
          return event(...one);
        });
        receipts.claim(id, eventId, receipts.launch(id).origin, 'reader');
        // oxlint-disable-next-line typescript/only-throw-error -- Rethrows the caught value unchanged.
        if (refused) throw refused;
      },
    };
  });
  await run.supervise();
  assert.deepEqual(tries, ['Error: Another process holds this dispatch write.', 'closed']);
  assert.equal(run.monitor().phase, 'closed');
  assert.equal(fs.readFileSync(run.raw, 'utf8'), '');
});

test('a closing run flushes its records, saves the closed record and only then empties its output', async () => {
  const run = rawOutputRun({ log: true });
  const { receipts, id } = run;
  afterPublish(receipts, run.exit);
  const originalFs = (await vi.importActual<{ default: typeof import('node:fs') }>('node:fs')).default;
  const names = new Map<number, string>();
  const order: string[] = [];
  for (const target of [fs, originalFs]) {
    const { openSync, fsyncSync } = target;
    vi.spyOn(target, 'openSync').mockImplementation((file, ...args) => {
      const fd = Reflect.apply(openSync, target, [file, ...args]);
      names.set(fd, path.basename(String(file)).replace(/\.\d+\.\d+\.tmp$/, ''));
      return fd;
    });
    vi.spyOn(target, 'fsyncSync').mockImplementation((fd) => {
      const name = names.get(fd)!;
      if (name === id) return;
      order.push(name);
      assert.equal(fs.readFileSync(run.raw, 'utf8'), run.text);
      assert.equal(run.monitor().phase, undefined);
      assert.throws(() => receipts.monitor(id), /Another process/);
      fsyncSync(fd);
    });
  }
  const truncate = fs.ftruncateSync;
  let recovery: Promise<unknown> | undefined;
  vi.spyOn(fs, 'ftruncateSync').mockImplementation((fd, length) => {
    if (names.get(fd) === 'stdout.log') {
      order.push('empty');
      assert.equal(run.monitor().phase, 'closed');
      recovery = run.supervise(true);
    }
    truncate(fd, length);
  });
  const status = await run.supervise();
  const { eventId } = receipts.latest(id)!;
  const flushed = [
    `${id}.json`,
    'receipt.json',
    `${eventId}.md`,
    `${eventId}.json`,
    `${eventId}.anchor.json`,
    'state.json',
    'observation.json',
    'output.log',
    'monitor.json',
  ];
  assert.deepEqual(order, [...flushed, 'empty']);
  assert.deepEqual(await recovery, status, 'A monitor during the close must start no recovery.');
  assert.equal(receipts.scan(id), null);
  assert.equal(fs.statSync(run.raw).size, 0);
});

test.each(['the anchor', 'the report', 'the requested log', 'the closed record'] as const)(
  'a run that cannot flush %s keeps its raw output',
  async (target) => {
    const run = rawOutputRun({ log: true });
    const { receipts, id } = run;
    afterPublish(receipts, run.exit);
    const originalFs = (await vi.importActual<{ default: typeof import('node:fs') }>('node:fs')).default;
    const fails = (fd: number) => {
      const name = {
        'the anchor': () => path.join(receipts.root, `${id}.json`),
        'the report': () => receipts.latest(id)!.report!.path,
        'the requested log': () => run.logFile,
        'the closed record': () => null,
      }[target]();
      if (!name) return true;
      const [one, two] = [fs.fstatSync(fd, { bigint: true }), fs.statSync(name, { bigint: true })];
      return one.dev === two.dev && one.ino === two.ino;
    };
    const flushed = target === 'the closed record' ? originalFs : fs;
    const flush = flushed.fsyncSync;
    let refused = 0;
    vi.spyOn(flushed, 'fsyncSync').mockImplementation((fd) => {
      if (fails(fd)) {
        refused++;
        throw Object.assign(new Error('Flush refused'), { code: 'EIO' });
      }
      flush(fd);
    });
    await run.supervise();
    assert.equal(refused, 1);
    assertKept(run);
  },
);

test.each([
  'shortened',
  'removed',
  'replaced',
  'unfinished producer',
  'another producer',
  'undelivered channel',
  'late output',
] as const)('a run with a requested log keeps its raw output: %s', async (mode) => {
  const run = rawOutputRun({ log: true });
  const { receipts, id, logFile } = run;
  const owner = (value: object) =>
    fs.writeFileSync(
      receipts.artifact(id, 'output-owner.json'),
      JSON.stringify({ pid: 4242, state: 'finished', ...value }),
    );
  afterPublish(receipts, () => {
    if (mode === 'shortened') fs.truncateSync(logFile, 5);
    if (mode === 'removed') fs.rmSync(logFile);
    if (mode === 'replaced') {
      fs.renameSync(logFile, logFile + '.original');
      fs.copyFileSync(logFile + '.original', logFile);
    }
    if (mode === 'unfinished producer') owner({ state: 'unavailable' });
    if (mode === 'another producer') owner({ pid: 4243 });
    if (mode === 'undelivered channel') fs.appendFileSync(run.stderr, 'Late');
    if (mode === 'late output') fs.appendFileSync(run.raw, 'Late');
    run.exit();
  });
  await run.supervise();
  assert.equal(receipts.latest(id)?.outcome, 'succeeded');
  assertKept(run, run.text + (mode === 'late output' ? 'Late' : ''));
  if (mode === 'unfinished producer') {
    const status = (await run.supervise(true)) as { observation: StandaloneObservation };
    assert.equal(status.observation.monitor, 'finished');
    assert.ok(receipts.scan(id), 'A later monitor must read the kept output.');
  }
});

test('a run waits for its producer outside its folder, admits a claim, and keeps its output after 30 seconds', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const run = rawOutputRun({ log: true });
  const { receipts, id } = run;
  const argv = process.argv;
  process.argv = [process.execPath, argv[1], '__standalone-supervise', id];
  const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {});
  let settled = false;
  const pending = run.supervise().finally(() => (settled = true));
  try {
    const limit = Date.now() + 10_000;
    while (!chdir.mock.calls.length) {
      assert.ok(!settled && Date.now() < limit, 'The supervisor must leave its folder before it ends.');
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(chdir.mock.calls, [[fs.realpathSync.native(path.parse(process.execPath).root)]]);
    const { eventId } = receipts.latest(id)!;
    const claim = receipts.claim(id, eventId, receipts.launch(id).origin, 'reader') as { status: string };
    assert.equal(claim.status, 'claimed');
    await vi.advanceTimersByTimeAsync(29_999);
    assert.equal(settled, false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
  } finally {
    process.argv = argv;
  }
  assertKept(run);
});

const failedFrames = outputFrames().replace('"turn.completed"', '"turn.failed","error":{"message":"Refused"}');
test.each([
  { mode: 'failed with a report', options: { frames: failedFrames, code: 1 } },
  { mode: 'failed without a report', options: { frames: failedFrames, code: 1, report: null } },
  { mode: 'late output', options: {} },
  { mode: 'changed report', options: { log: true } },
  { mode: 'succeeded without a report', options: { frames: outputFrames(null), report: null } },
  { mode: 'no startup record', options: { provider: 'claude' as const, transcript: false } },
  { mode: 'pending source check', options: {} },
  { mode: 'another file at the second open', options: {} },
  { mode: 'log without a producer process', options: { log: true, producer: false } },
])('a foreground run keeps its raw output: $mode', async ({ mode, options }) => {
  const run = rawOutputRun(options);
  const { receipts, id } = run;
  let clock = 0;
  const runtime = { ...frozenRuntime(), now: () => clock, wait: async () => void (clock = Number.MAX_SAFE_INTEGER) };
  if (mode === 'late output') afterPublish(receipts, () => fs.appendFileSync(run.raw, 'Late'));
  if (mode === 'changed report') {
    afterPublish(receipts, run.exit);
    // The report changes after the producer ended.
    const delivered = receipts.logDelivered.bind(receipts);
    vi.spyOn(receipts, 'logDelivered').mockImplementationOnce((one) => {
      fs.writeFileSync(receipts.latest(id)!.report!.path, 'Edited');
      return delivered(one);
    });
  }
  if (mode === 'pending source check') {
    const list = receipts.artifact(id, 'source-paths.bin');
    denyOpen(list, () => !!receipts.startup(id));
  }
  // The other file ends with the same bytes, so only its identity differs.
  const other = path.join(path.dirname(run.raw), 'other.log');
  if (mode === 'another file at the second open') {
    fs.writeFileSync(other, run.text);
    const open = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation((file, ...args) => {
      const second = String(file) === run.raw && args[0] === 'r+';
      return Reflect.apply(open, fs, [second ? other : file, ...args]);
    });
  }
  await run.supervise(false, runtime);
  const event = receipts.latest(id)!;
  assert.equal(event.outcome, mode.startsWith('failed') ? 'failed' : 'succeeded');
  assert.equal(!!event.report, !mode.endsWith('without a report'));
  if (mode === 'pending source check') assert.ok(receipts.startup(id));
  if (mode === 'another file at the second open') assert.equal(fs.readFileSync(other, 'utf8'), run.text);
  assertKept(run, run.text + (mode === 'late output' ? 'Late' : ''));
});

test.each(['swapped', 'refused'] as const)('a closed run never empties another file: %s', async (mode) => {
  const run = rawOutputRun();
  // Windows refuses to rename a folder while a file inside it is open.
  const target = process.platform === 'win32' ? run.raw : path.dirname(run.raw);
  const claim = run.receipts.monitor.bind(run.receipts);
  vi.spyOn(run.receipts, 'monitor').mockImplementationOnce((...values) => {
    const lease = claim(...values);
    return {
      ...lease,
      close: (eventId) => {
        lease.close(eventId);
        if (mode === 'refused')
          vi.spyOn(fs, 'ftruncateSync').mockImplementationOnce(() => {
            throw Object.assign(new Error('Truncation refused'), { code: 'EPERM' });
          });
        else {
          fs.renameSync(target, target + '.original');
          fs.cpSync(target + '.original', target, { recursive: true });
        }
      },
    };
  });
  await run.supervise();
  assert.equal(fs.readFileSync(run.raw, 'utf8'), run.text);
  assert.equal(run.monitor().phase, 'closed');
  if (mode === 'swapped')
    assert.equal(
      fs.statSync(target === run.raw ? target + '.original' : path.join(target + '.original', 'stdout.log')).size,
      0,
    );
});

test(
  'a process that outlives a closed run leaves only its own bytes in the raw output',
  { tags: ['subprocess', 'platform'], timeout: PROCESS_CASE },
  async () => {
    const extra = `
fs.writeFileSync('sessions/rollout-${session}.jsonl',JSON.stringify({type:'session_meta',payload:{id:'${session}',cwd:process.cwd()}})+'\\n');
const late=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(
      "const fs=require('node:fs');const write=()=>{if(!fs.existsSync('late-release'))return;watcher.close();fs.writeSync(1,'late\\n');};const watcher=fs.watch('.',write);fs.writeFileSync('late-started',String(process.pid));write();",
    )}],{detached:true,windowsHide:true,stdio:['ignore',1,'ignore']});late.unref();`;
    const { receipts, launch, options, release } = workerFixture(extra, 60_000, false, false, { ownedCodexRoot: true });
    const id = launch.launchId;
    const started = path.join(options.cwd, 'late-started');
    fs.mkdirSync(path.join(options.cwd, 'sessions'));
    fs.writeFileSync(release, 'finish');
    try {
      await superviseStandalone(receipts, id, false);
      assert.equal(receipts.latest(id)?.outcome, 'succeeded');
      const raw = receipts.artifact(id, 'stdout.log');
      assert.equal(fs.readFileSync(raw, 'utf8'), '');
      await vi.waitFor(() => assert.ok(fs.existsSync(started)), PROCESS_WAIT);
      fs.writeFileSync(path.join(options.cwd, 'late-release'), 'write');
      await vi.waitFor(() => assert.equal(fs.readFileSync(raw, 'utf8'), 'late\n'), PROCESS_WAIT);
    } finally {
      fs.writeFileSync(path.join(options.cwd, 'late-release'), 'write');
      if (fs.existsSync(started))
        await vi.waitFor(
          () => assert.equal(processAlive(Number(fs.readFileSync(started, 'utf8'))), false),
          PROCESS_WAIT,
        );
    }
  },
);

test.each(['source arrives', 'receipt removed'] as const)(
  'dedicated supervisor releases its working folder during pending readiness: %s',
  { tags: ['subprocess'], timeout: PROCESS_CASE },
  async (mode) => {
    const { home, args } = fixture();
    const directory = path.join(home, 'working');
    const root = path.join(home, 'native');
    fs.mkdirSync(directory);
    fs.mkdirSync(root);
    const parsed = parseRun(
      args.map((value) => (value === home ? directory : value)),
      {
        CODEX_BIN: process.execPath,
        ARC_CODEX_ROOT: root,
      },
    );
    const receipts = new DispatchReceipts(directory);
    const output = jsonLines([
      { type: 'thread.started', thread_id: session },
      { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Report' } },
      { type: 'turn.completed' },
    ]);
    parsed.options.args = [
      '-e',
      `const fs=require('fs'),path=require('path');const [receipt]=fs.readdirSync('dispatch',{withFileTypes:true}).filter(entry=>entry.isDirectory());fs.writeFileSync(path.join('dispatch',receipt.name,'native.md'),'Report');process.stdout.write(${JSON.stringify(output)})`,
      '--',
    ];
    const admitted = admitParsed(receipts, parsed);
    const entry = await bundled(
      'pending-supervisor.cjs',
      `
      import fs from 'node:fs';
      import {DispatchReceipts} from './extension/src/dispatchreceipts.ts';
      import {superviseStandalone,standaloneProcessIdentity} from './cli/src/standalone.ts';
      const receipts=new DispatchReceipts();
      const id=process.argv[3];
      const runtime={now:()=>Date.now(),identity:standaloneProcessIdentity,yield:()=>new Promise(r=>setImmediate(r)),
        wait:()=>new Promise(resolve=>{
          const descriptor=fs.fstatSync(2,{bigint:true});
          process.stderr.write('pending diagnostic\\n');
          process.send({kind:'pending',cwd:process.cwd(),pid:process.pid,descriptor:descriptor.dev+':'+descriptor.ino});
          process.once('message',()=>resolve());
        })};
      superviseStandalone(receipts,id,false,undefined,runtime).then(()=>{
        process.stderr.write('tail diagnostic\\n');
        process.send({kind:'settled',ready:fs.existsSync(receipts.root)?!!receipts.startup(id):null});
        process.disconnect();
      }).catch(error=>{console.error(error);process.exitCode=1;process.disconnect()});
    `,
    );
    const diagnostic = receipts.artifact(admitted.launchId, 'stderr.log');
    const inherited = fs.openSync(diagnostic, 'a', 0o600);
    const observed = fs.openSync(diagnostic, 'r');
    const identity = fs.fstatSync(inherited, { bigint: true });
    const messages: any[] = [];
    const child = spawn(process.execPath, [entry, '__standalone-supervise', admitted.launchId], {
      cwd: directory,
      env: { ...process.env, ARC_HOME: directory },
      windowsHide: true,
      detached: true,
      stdio: ['ignore', 'ignore', inherited, 'ipc'],
    });
    fs.closeSync(inherited);
    child.on('message', (message) => messages.push(message));
    const closed = once(child, 'close');
    try {
      await vi.waitFor(
        () => assert.ok(messages.some((message) => message.kind === 'pending') || child.exitCode !== null),
        PROCESS_WAIT,
      );
      const pending = messages.find((message) => message.kind === 'pending');
      assert.ok(pending, fs.readFileSync(diagnostic, 'utf8'));
      const pid = child.pid;
      assert.ok(pid);
      assert.equal(processAlive(pid), true);
      assert.equal(pending.pid, pid);
      assert.equal(pending.descriptor, `${identity.dev}:${identity.ino}`);
      const owner = JSON.parse(fs.readFileSync(path.join(receipts.root, admitted.launchId, 'monitor.json'), 'utf8'));
      assert.equal(owner.released, true);
      assert.equal(owner.phase, 'witness-pending');
      assert.equal(receipts.latest(admitted.launchId)?.outcome, 'succeeded');
      if (mode === 'receipt removed') {
        assert.equal(path.dirname(directory), home);
        fs.rmSync(directory, { recursive: true });
        assert.equal(processAlive(pid), true, 'The pending supervisor must stay alive while its folder is removed.');
      } else {
        fs.writeFileSync(
          path.join(root, `rollout-${session}.jsonl`),
          JSON.stringify({
            type: 'session_meta',
            payload: { id: session, cwd: directory },
          }) + '\n',
        );
      }
      assert.equal(pending.cwd, fs.realpathSync.native(path.parse(process.execPath).root));
      child.send('resume');
      await vi.waitFor(() => assert.ok(messages.some((message) => message.kind === 'settled')), PROCESS_WAIT);
      const result = messages.find((message) => message.kind === 'settled');
      assert.equal(result.ready, mode === 'source arrives' ? true : null);
      assert.deepEqual(await closed, [0, null]);
      const bytes = Buffer.alloc(fs.fstatSync(observed).size);
      fs.readSync(observed, bytes, 0, bytes.length, 0);
      assert.equal(bytes.toString(), 'pending diagnostic\ntail diagnostic\n');
      if (mode === 'receipt removed') assert.equal(fs.existsSync(directory), false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        if (child.connected) child.send('resume');
        child.kill();
        await closed;
      }
      fs.closeSync(observed);
    }
  },
);

test.each(['missing root', 'redirected ancestor', 'unavailable cwd'] as const)(
  'preparation retains unavailable evidence for %s and launches one ordinary worker',
  async (mode) => {
    const { home, args } = fixture();
    const missingRoot = process.platform === 'win32' ? 'Z:\\ArcUnavailable' : '/ArcUnavailable';
    const root = mode === 'missing root' ? missingRoot : path.join(home, 'native');
    if (mode !== 'missing root') fs.mkdirSync(root);
    const parsed = parseRun(args, { CODEX_BIN: process.execPath, ARC_CODEX_ROOT: root });
    const receipts = new DispatchReceipts(home);
    const { launchId: id } = admitParsed(receipts, parsed);
    let missingChecks = 0;
    let failureReached = false;
    if (mode === 'missing root') {
      const exists = fs.existsSync;
      vi.spyOn(fs, 'existsSync').mockImplementation((target) => {
        if (String(target) === root || String(target) === path.parse(root).root) {
          failureReached = true;
          return ++missingChecks > 3;
        }
        return exists(target);
      });
    } else if (mode === 'redirected ancestor') {
      const lstat = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation((target, ...rest) => {
        const result = Reflect.apply(lstat, fs, [target, ...rest]);
        if (String(target) === root) {
          failureReached = true;
          return Object.assign(Object.create(result!), { isSymbolicLink: () => true });
        }
        return result;
      });
    } else {
      const realpath = fs.realpathSync.native;
      let unavailable = true;
      vi.spyOn(fs.realpathSync, 'native').mockImplementation((target, ...rest) => {
        if (String(target) === home && unavailable) {
          failureReached = true;
          unavailable = false;
          throw Object.assign(new Error('Working directory is unavailable.'), { code: 'ENOENT' });
        }
        return Reflect.apply(realpath, fs.realpathSync, [target, ...rest]);
      });
    }
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
      fs.writeFileSync(receipts.artifact(id, 'native.md'), 'Report');
      fs.writeSync(
        (settings.stdio as number[])[1],
        jsonLines([
          { type: 'thread.started', thread_id: session },
          { type: 'turn.started' },
          { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Report' } },
          { type: 'turn.completed' },
        ]),
      );
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    await superviseStandalone(
      receipts,
      id,
      false,
      { frameBytes: 1024, readBytes: 128, workBytes: 65536 },
      frozenRuntime(),
    );
    assert.equal(receipts.sourceBaseline(id)?.state, 'unavailable');
    assert.equal(failureReached, true, 'Preparation must reach the filesystem failure selected by this case.');
    if (mode === 'missing root')
      assert.equal(missingChecks, 2, 'The missing filesystem root must stop at its fixed point.');
    assert.equal(receipts.latest(id)?.availability, 'available');
    assert.equal(receipts.latest(id)?.outcome, 'succeeded');
    assert.equal(receipts.startup(id), null);
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
    await superviseStandalone(
      receipts,
      id,
      true,
      { frameBytes: 1024, readBytes: 128, workBytes: 65536 },
      frozenRuntime(),
    );
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  },
);

test.each(['ready', 'unavailable'] as const)(
  'background requests and wakeups retain the deadline consumed by preparation with %s evidence',
  async (preparation) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { home, args } = fixture();
    const root = path.join(home, 'native');
    const parsed = parseRun(withProvider(args, 'claude'), { CLAUDE_BIN: process.execPath, ARC_PROJECTS_ROOT: root });
    parsed.options.deadlineMs = 100;
    const dir = path.join(root, projectSlug(home));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'prior.jsonl'), '');
    const receipts = new DispatchReceipts(home);
    const { launchId: id } = admitParsed(receipts, parsed);
    const child = providerChild();
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
      fs.writeFileSync(
        path.join(dir, `${session}.jsonl`),
        jsonLines([{ ...claudeUser(parsed.prompt), sessionId: session, cwd: home }]),
      );
      fs.writeSync((settings.stdio as number[])[1], `backgrounded · deadbeef · ${parsed.options.name}\n`);
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    const timeouts: number[] = [];
    nativeRegistry().mockImplementation((_command, _args, settings) => {
      timeouts.push(Number((settings as childProcess.ExecFileOptions).timeout));
      return registryReply(JSON.stringify([{ id: 'deadbeef', sessionId: session, state: 'working' }]));
    });
    let prepared = false;
    if (preparation === 'unavailable')
      vi.spyOn(fs.promises, 'opendir').mockImplementationOnce(async () => {
        prepared = true;
        await vi.advanceTimersByTimeAsync(60);
        throw Object.assign(new Error('Session source directory is unavailable.'), { code: 'EACCES' });
      });
    const wakes: number[] = [];
    const runtime = {
      ...frozenRuntime(),
      now: () => Date.now(),
      yield: async () => {
        if (!prepared) {
          prepared = true;
          await vi.advanceTimersByTimeAsync(60);
        }
      },
      wait: async (duration: number) => {
        wakes.push(duration);
        await vi.advanceTimersByTimeAsync(duration);
      },
    };
    await superviseStandalone(receipts, id, false, { frameBytes: 1024, readBytes: 128, workBytes: 65536 }, runtime);
    assert.deepEqual(timeouts, [40], 'Registry requests must use only the original remaining duration.');
    assert.deepEqual(wakes, [40], 'Background waiting must end at the original deadline.');
    assert.equal(Date.now(), 100);
    assert.equal(receipts.sourceBaseline(id)?.state, preparation);
    assert.equal(receipts.observation(id)?.monitor, 'timed-out');
    assert.equal(vi.mocked(childProcess.spawn).mock.calls.length, 1);
  },
);

test.each(['win32', 'darwin', 'linux'] as const)('standalone service tier argv and omission on %s', (platform) => {
  const f = fixture();
  for (const attach of [false, true])
    for (const tier of [undefined, 'default', 'fast', 'priority', 'ultrafast']) {
      const parsed = parseRun(
        [...f.args, ...(attach ? ['--attach'] : []), ...(tier ? ['--service-tier', tier] : [])],
        { CODEX_BIN: process.execPath },
        platform,
      );
      const overrides = parsed.options.args.filter((arg) => arg.startsWith('service_tier='));
      assert.deepEqual(overrides, tier ? [`service_tier="${tier === 'fast' ? 'priority' : tier}"`] : []);
      assert.equal(parsed.tierCheck?.serviceTier, tier === 'fast' ? 'priority' : tier);
      assert.equal(parsed.tierCheck?.launch.command ?? parsed.options.command, parsed.options.command);
    }
  for (const flags of [
    ['--service-tier', ''],
    ['--service-tier', 'auto'],
    ['--service-tier', 'fast', '--service-tier', 'fast'],
  ])
    assert.throws(() => parseRun([...f.args, ...flags]));
  assert.throws(
    () => parseRun([...f.args.map((x) => (x === 'codex' ? 'claude' : x)), '--service-tier', 'fast']),
    /only to Codex/,
  );
});

test('refused standalone service tier reserves no receipt and starts no worker', async () => {
  const f = fixture();
  const receipts = new DispatchReceipts(f.home);
  const reserve = vi.spyOn(receipts, 'reserve');
  const spawn = vi.mocked(childProcess.spawn);
  const check = vi.fn<() => Promise<void>>(async () => {
    throw new Error('Tier unavailable');
  });
  await assert.rejects(
    runStandalone([...f.args, '--service-tier', 'fast'], 'arc.cjs', {
      env: { CODEX_BIN: process.execPath, CODEX_HOME: path.join(f.home, 'codex') },
      receipts,
      tierCheck: check,
    }),
    /Tier unavailable/,
  );
  assert.equal(reserve.mock.calls.length, 0);
  assert.equal(spawn.mock.calls.length, 0);
  assert.equal(check.mock.calls.length, 1);
});

test('standalone provider commands refuse missing, misplaced, extra, and legacy provider selections', () => {
  const { args } = fixture();
  for (const input of [
    args.slice(1),
    ['', ...args.slice(1)],
    ['other', ...args.slice(1)],
    ['--provider', ...args],
    [...args, '--provider', 'codex'],
    [...args, 'claude'],
    ['codex', ...args],
    ['--json', ...args],
    [...args, '--native-option'],
  ])
    assert.throws(() => parseRun(input, { CODEX_BIN: process.execPath }));
  for (const provider of ['claude', 'codex']) {
    const parsed = parseRun(withProvider(args, provider), {
      CODEX_BIN: process.execPath,
      CLAUDE_BIN: process.execPath,
    });
    assert.equal(parsed.options.provider, provider);
  }
});

test.each(['/clear', '/model opus', '/ship plan.md\n'])('arc run admits the slash prompt %j', (prompt) => {
  const { home, args } = fixture();
  fs.writeFileSync(path.join(home, 'prompt.txt'), prompt);
  assert.ok(parseRun(withProvider(args, 'claude')).options);
});

test('arc run refuses an empty prompt', () => {
  const { home, args } = fixture();
  fs.writeFileSync(path.join(home, 'prompt.txt'), ' \n');
  assert.throws(() => parseRun(withProvider(args, 'claude')), /Supply a nonempty prompt\./);
});

const movedSession = 'bbbbbbbb-1111-2222-3333-444444444444';
const commandRow = (name: string) =>
  `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args></command-args>`;
const caveatRow = {
  type: 'user',
  isMeta: true,
  uuid: 'caveat',
  message: { role: 'user', content: '<local-command-caveat>Caveat: run by the reader.</local-command-caveat>' },
};
const localOutputRow = (text: string) => ({
  type: 'user',
  uuid: 'output',
  parentUuid: 'prompt',
  message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` },
});
const unfinishedAnswer = () => {
  const answer = claudeAnswer('Working on it');
  return { ...answer, message: { ...answer.message, stop_reason: 'tool_use' } };
};

function commandEnding(sessionId: string, fields: object = {}) {
  return (
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 0,
      session_id: sessionId,
      result: '',
      ...fields,
    }) + '\n'
  );
}

async function printEnding(prompt: string, output: (hint: string) => string) {
  const { home, args } = fixture();
  fs.writeFileSync(path.join(home, 'prompt.txt'), prompt);
  const { options } = parseRun([...withProvider(args, 'claude'), '--read-only'], {
    ...process.env,
    ARC_PROJECTS_ROOT: path.join(home, 'projects'),
  });
  const receipts = new DispatchReceipts(home);
  const launch = admit(receipts, options, { prompt, completion: 'manual' });
  observe(receipts, launch.launchId, { exitCode: 0, monitor: 'timed-out' });
  fs.writeFileSync(receipts.artifact(launch.launchId, 'stdout.log'), output(options.sessionHint!));
  await superviseStandalone(new DispatchReceipts(home), launch.launchId, true, undefined, frozenRuntime());
  return { receipts, id: launch.launchId, event: receipts.latest(launch.launchId)!, hint: options.sessionHint! };
}

test('a print launch whose /clear moves the session ends succeeded and keeps its starting session', async () => {
  const { receipts, id, event, hint } = await printEnding('/clear\n', () => commandEnding(movedSession));
  assert.equal(event.outcome, 'succeeded');
  assert.equal(event.availability, 'unavailable');
  assert.equal(event.report, null);
  assert.equal(receipts.observation(id)?.sessionId, hint);
  assert.equal((event.nativeEnding as { sessionId: string }).sessionId, hint);
});

test('a print launch of a command the harness rejects keeps the harness text', async () => {
  const { event, receipts, id } = await printEnding('/help\n', (hint) =>
    commandEnding(hint, { result: "/help isn't available in this environment." }),
  );
  assert.equal(event.outcome, 'succeeded');
  assert.equal(
    (receipts.result(id, event.eventId) as { text: string }).text,
    "/help isn't available in this environment.",
  );
});

test('a zero-turn result of a launch without a slash prompt keeps its identity conflict', async () => {
  const { event } = await printEnding('Review this folder.\n', () => commandEnding(movedSession));
  assert.equal(event, null);
});

test('a print launch of a local command starts past the caveat row before its command row', async () => {
  const { home, options, file, receipts, launch, child } = claudePrintFixture(false, '/cost\n');
  const fields = { sessionId: options.sessionHint, cwd: home };
  vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
    fs.writeFileSync(
      file,
      jsonLines([
        { ...caveatRow, ...fields },
        { ...claudeUser(commandRow('cost')), ...fields },
      ]),
    );
    return child;
  });
  const supervised = superviseStandalone(receipts, launch.launchId, false, undefined, {
    now: Date.now,
    identity: async () => null,
    yield: async () => {},
  });
  await vi.waitFor(() => assert.equal(receipts.standaloneSession(launch.launchId), options.sessionHint));
  child.emit('close', 0, null);
  await supervised;
});

test('a provider error with zero turns keeps its failure on the print route', async () => {
  const { event } = await printEnding('/clear\n', (hint) =>
    commandEnding(hint, { subtype: 'error_during_execution', is_error: true }),
  );
  assert.equal(event.outcome, 'failed');
});

const registryRow = (fields: object = {}) => ({
  id: session.slice(0, 8),
  sessionId: session,
  state: 'working',
  status: 'idle',
  ...fields,
});

async function backgroundEnding(
  prompt: string,
  rows: object[] | null,
  polls: object[][],
  recovery = true,
  late?: { poll: number; rows: object[] },
) {
  let waits = 0;
  let clock = 0;
  const { home } = fixture();
  const { receipts, launch, options } = backgroundFixture(
    false,
    { ...process.env, ARC_PROJECTS_ROOT: path.join(home, 'projects') },
    prompt,
  );
  const owned = rows?.map((row) => ({ sessionId: session, cwd: options.cwd, ...row }));
  if (recovery) {
    receipts.background(launch.launchId, session.slice(0, 8));
    observe(receipts, launch.launchId);
    if (owned) transcript(options, owned);
  } else {
    fs.mkdirSync(path.join(options.env!.ARC_PROJECTS_ROOT!, projectSlug(options.cwd)), { recursive: true });
    const child = providerChild();
    vi.spyOn(child, 'unref').mockImplementation(() => {});
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, _args, settings) => {
      if (owned) transcript(options, owned);
      fs.writeSync((settings.stdio as number[])[1], `backgrounded · ${session.slice(0, 8)} · ${options.name}\n`);
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
  }
  const registry = nativeRegistry();
  registry.mockImplementation(() => {
    if (late && registry.mock.calls.length === late.poll)
      transcript(
        options,
        late.rows.map((row) => ({ sessionId: session, cwd: options.cwd, ...row })),
      );
    const reply = polls[Math.min(registry.mock.calls.length - 1, polls.length - 1)];
    return registryReply(JSON.stringify(reply));
  });
  await superviseStandalone(receipts, launch.launchId, recovery, undefined, {
    ...frozenRuntime(),
    now: () => clock,
    // Fails on an observation that never ends instead of spinning on a held clock.
    wait: async (ms: number) => {
      clock += ms;
      if (++waits > 8) throw new Error('The background observation did not end.');
    },
  });
  const event = receipts.latest(launch.launchId)!;
  return { receipts, id: launch.launchId, event, calls: registry.mock.calls.length, clock, waits };
}

test('a background launch whose /clear moves the registry session ends succeeded and keeps its starting session', async () => {
  const { receipts, id, event } = await backgroundEnding('/clear\n', null, [
    [registryRow({ status: 'busy' })],
    [registryRow({ sessionId: movedSession })],
  ]);
  assert.equal(event.outcome, 'succeeded');
  assert.equal(event.availability, 'unavailable');
  assert.equal(event.report, null);
  assert.equal(receipts.observation(id)?.sessionId, session);
});

test('a /clear that moves the registry row before the first read ends at once with the moved session', async () => {
  const { receipts, id, event, calls } = await backgroundEnding('/clear\n', null, [
    [registryRow({ sessionId: movedSession })],
  ]);
  assert.equal(event.outcome, 'succeeded');
  assert.equal(event.report, null);
  assert.equal(calls, 1);
  assert.equal(receipts.observation(id)?.sessionId, movedSession);
});

test('a launched /clear with a ready source baseline ends without waiting for a transcript', async () => {
  const { receipts, id, event, waits } = await backgroundEnding(
    '/clear\n',
    null,
    [[registryRow({ status: 'busy' })], [registryRow({ sessionId: movedSession })]],
    false,
  );
  assert.equal(receipts.sourceBaseline(id)?.state, 'ready');
  assert.equal(event.outcome, 'succeeded');
  assert.equal(waits, 1);
});

test('a launched local command qualifies its transcript past the caveat row', async () => {
  const { receipts, id, event, calls } = await backgroundEnding(
    '/cost\n',
    [caveatRow, claudeUser(commandRow('cost')), localOutputRow('Total cost: $0.00')],
    [[registryRow()]],
    false,
  );
  assert.ok(receipts.startup(id));
  assert.equal(event.outcome, 'succeeded');
  assert.equal(event.report, null);
  assert.equal(calls, 1);
});

test.each([{ state: 'working' }, { state: undefined }])(
  'a command with no saved output ends succeeded after the idle window with %j',
  async (shape) => {
    const { event, clock } = await backgroundEnding(
      '/mcp\n',
      [caveatRow, claudeUser(commandRow('mcp'))],
      [[registryRow(shape)]],
    );
    assert.equal(event.outcome, 'succeeded');
    assert.equal(event.report, null);
    assert.ok(clock >= 45_000);
  },
);

test('a command the harness rejects with no saved row ends succeeded after the idle window', async () => {
  const { event, clock } = await backgroundEnding('/help\n', null, [[registryRow()]]);
  assert.equal(event.outcome, 'succeeded');
  assert.equal(event.availability, 'unavailable');
  assert.equal(event.report, null);
  assert.ok(clock >= 45_000);
});

const terminalStates = [
  ['failed', 'failed'],
  ['error', 'failed'],
  ['stopped', 'interrupted'],
  ['killed', 'interrupted'],
];
// Readings at 0, 2, 6, 14 and 30 seconds stay inside the idle window, and the terminal reading arrives at 60 seconds.
const idleThenTerminal = (fields: object) => [
  ...Array.from({ length: 5 }, () => [registryRow()]),
  [registryRow(fields)],
];

test.each(terminalStates)(
  'a slash launch whose row ends %s with status idle after the idle window ends %s',
  async (state, outcome) => {
    const { event, clock } = await backgroundEnding('/help\n', null, idleThenTerminal({ state }));
    assert.equal(event.outcome, outcome);
    assert.ok(clock >= 45_000);
  },
);

test.each(terminalStates)(
  'a slash launch with local output whose row ends %s with status idle ends %s',
  async (state, outcome) => {
    const { event, clock } = await backgroundEnding('/cost\n', null, idleThenTerminal({ state }), true, {
      poll: 6,
      rows: [caveatRow, claudeUser(commandRow('cost')), localOutputRow('Total cost: $0.00')],
    });
    assert.equal(event.outcome, outcome);
    assert.ok(clock >= 45_000);
  },
);

test.each(terminalStates)(
  'a slash launch whose moved row ends %s with status idle ends %s and keeps its starting session',
  async (state, outcome) => {
    const { receipts, id, event, clock } = await backgroundEnding(
      '/clear\n',
      null,
      idleThenTerminal({ state, sessionId: movedSession }),
    );
    assert.equal(event.outcome, outcome);
    assert.ok(clock >= 45_000);
    assert.equal(receipts.observation(id)?.sessionId, session);
  },
);

test('a busy reading restarts the idle window of a slash launch', async () => {
  const idle = [registryRow()];
  const { event } = await backgroundEnding('/help\n', null, [
    idle,
    idle,
    idle,
    [registryRow({ status: 'busy' })],
    idle,
    [registryRow({ state: 'failed' })],
  ]);
  assert.equal(event.outcome, 'failed');
});

test('a slash launch that waits for its model is not ended by an idle registry row', async () => {
  const skill =
    '<command-message>probe-skill</command-message>\n<command-name>/probe-skill</command-name>\n<command-args>second</command-args>';
  const { event } = await backgroundEnding(
    '/probe-skill second\n',
    [claudeUser(skill)],
    [[registryRow()], [registryRow({ state: 'failed' })]],
  );
  assert.equal(event.outcome, 'failed');
});

test.each([
  ['in place', session],
  ['moved', movedSession],
])(
  'a running skill %s is not ended by an idle window while its transcript shows the model',
  async (_name, sessionId) => {
    const skill = '<command-message>probe-skill</command-message>\n<command-name>/probe-skill</command-name>';
    const idle = [registryRow({ sessionId })];
    const { event, clock } = await backgroundEnding(
      '/probe-skill\n',
      [claudeUser(skill), unfinishedAnswer()],
      [[registryRow()], idle, idle, idle, idle, idle, idle, [registryRow({ state: 'failed' })]],
    );
    assert.ok(clock >= 45_000);
    assert.equal(event.outcome, 'failed');
  },
);

const ordinaryPolls = (sessionId: string) => [
  [registryRow()],
  [registryRow({ sessionId })],
  [registryRow({ sessionId, state: 'failed' })],
];

test('an idle background row without a slash launch keeps its current path', async () => {
  const { receipts, id, event } = await backgroundEnding(
    'Review this folder.',
    [claudeUser('Review this folder.')],
    ordinaryPolls(session),
  );
  assert.equal(event.outcome, 'failed');
  assert.equal(receipts.observation(id)?.sessionId, session);
});

test('a reader /clear after attaching does not end a launch without a slash prompt', async () => {
  await assert.rejects(
    backgroundEnding('Review this folder.', [claudeUser('Review this folder.')], ordinaryPolls(movedSession)),
    /accepted dispatch turn cannot change/,
  );
});

test('GPT-6.2 and GPT-6.3 standalone launches preserve the exact model and each offered effort', () => {
  const { home, args } = fixture();
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  for (const [model, offered] of [
    ['gpt-6.2-sol', efforts],
    ['gpt-6.2-astra', efforts],
    ['gpt-6.3-astra', [...efforts, 'persistent']],
  ] as const) {
    for (const effort of offered) {
      const input = args.map((value, i) =>
        i === args.indexOf('--model') + 1 ? model : i === args.indexOf('--effort') + 1 ? effort : value,
      );
      const parsed = parseRun(input, { CODEX_BIN: 'owned-codex', CODEX_HOME: home });
      assert.equal(parsed.options.model, model);
      assert.equal(parsed.options.args[parsed.options.args.indexOf('-m') + 1], model);
      assert.ok(parsed.options.args.includes(`model_reasoning_effort=${effort}`));
    }
  }
});

const cachedList = (models: Record<string, string[]>) =>
  JSON.stringify({
    models: Object.entries(models).map(([slug, efforts]) => ({
      slug,
      display_name: slug,
      supported_reasoning_levels: efforts.map((effort) => ({ effort })),
    })),
  });
const listedEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const withModelAndEffort = (args: string[], model: string, effort: string) =>
  args.map((value, i) =>
    i === args.indexOf('--model') + 1 ? model : i === args.indexOf('--effort') + 1 ? effort : value,
  );

test('a Codex launch refuses an effort that the saved model list does not offer for the model', () => {
  const { home, args } = fixture();
  const env = { CODEX_BIN: 'owned-codex', CODEX_HOME: home };
  fs.writeFileSync(
    path.join(home, 'models_cache.json'),
    cachedList({
      'gpt-6.2-astra': [...listedEfforts, 'ultra'],
      'gpt-6-luna': listedEfforts,
      'gpt-6.3-astra': [...listedEfforts, 'ultra', 'persistent'],
    }),
  );
  assert.throws(
    () => parseRun(withModelAndEffort(args, 'gpt-6.2-astra', 'persistent'), env),
    /^Error: Effort persistent is unavailable for gpt-6\.2-astra\. Run Codex once to refresh its model list\.$/,
  );
  assert.throws(
    () => parseRun(withModelAndEffort(args, 'gpt-6-luna', 'ultra'), env),
    /Effort ultra is unavailable for gpt-6-luna\./,
  );
  assert.throws(
    () => parseRun(withModelAndEffort(args, 'luna', 'ultra'), env),
    /Effort ultra is unavailable for gpt-6-luna\./,
  );
  for (const [model, effort] of [
    ['gpt-6.3-astra', 'persistent'],
    ['gpt-6.2-astra', 'ultra'],
    ['custom-model', 'persistent'],
  ])
    assert.equal(parseRun(withModelAndEffort(args, model, effort), env).options.model, model);
});

test('a Codex launch without a saved model list launches as asked', () => {
  const { home, args } = fixture();
  const parsed = parseRun(withModelAndEffort(args, 'gpt-6.2-astra', 'persistent'), {
    CODEX_BIN: 'owned-codex',
    CODEX_HOME: home,
  });
  assert.ok(parsed.options.args.includes('model_reasoning_effort=persistent'));
});

test('persistent is refused under both Amazon Bedrock providers and the saved list is not read there', () => {
  const { home, args } = fixture();
  const env = { CODEX_BIN: 'owned-codex', CODEX_HOME: home };
  // The list offers persistent and omits high. Reading it under Bedrock would reverse both outcomes below.
  fs.writeFileSync(
    path.join(home, 'models_cache.json'),
    cachedList({ 'gpt-6.3-astra': ['low', 'persistent'], 'openai.gpt-6.3-astra': ['low', 'persistent'] }),
  );
  // A quoted model_provider key selects the provider like a bare key.
  for (const [key, provider, named] of [
    ['model_provider', 'amazon-bedrock', 'openai.gpt-6.3-astra'],
    ['model_provider', 'amazon-bedrock-runtime', 'gpt-6.3-astra'],
    ['"model_provider"', 'amazon-bedrock-runtime', 'gpt-6.3-astra'],
    ["'model_provider'", 'amazon-bedrock-runtime', 'gpt-6.3-astra'],
  ])
    for (const catalog of [false, true]) {
      fs.writeFileSync(
        path.join(home, 'config.toml'),
        `${catalog ? 'model_catalog_json = "catalog.json"\n' : ''}${key} = "${provider}"`,
      );
      assert.throws(() => parseRun(withModelAndEffort(args, 'gpt-6.3-astra', 'persistent'), env), {
        message: `Effort persistent is unavailable for ${named}.`,
      });
      assert.ok(
        parseRun(withModelAndEffort(args, 'gpt-6.3-astra', 'high'), env).options.model.endsWith('gpt-6.3-astra'),
      );
    }
});

test('a Codex launch ignores the saved model list when the launch does not use it', () => {
  const { home, args } = fixture();
  const env = { CODEX_BIN: 'owned-codex', CODEX_HOME: home };
  fs.writeFileSync(path.join(home, 'models_cache.json'), cachedList({ 'gpt-6.2-astra': listedEfforts }));
  const launch = () => parseRun(withModelAndEffort(args, 'gpt-6.2-astra', 'persistent'), env).options.model;
  for (const config of [
    'model_catalog_json = "catalog.json"',
    '"model_catalog_json" = "catalog.json"',
    'model_provider = "azure"',
    'model_catalog_json = "catalog.json"\nmodel_provider = "openai"',
  ]) {
    fs.writeFileSync(path.join(home, 'config.toml'), config);
    assert.equal(launch(), 'gpt-6.2-astra', config);
  }
  for (const config of ['model_provider = "openai"', '[profiles.x]\nmodel_catalog_json = "catalog.json"']) {
    fs.writeFileSync(path.join(home, 'config.toml'), config);
    assert.throws(launch, /Effort persistent is unavailable for gpt-6\.2-astra/, config);
  }
});

test('a refused Codex effort reserves no receipt and starts no worker', async () => {
  const f = fixture();
  const receipts = new DispatchReceipts(f.home);
  const reserve = vi.spyOn(receipts, 'reserve');
  const spawn = vi.mocked(childProcess.spawn);
  fs.writeFileSync(path.join(f.home, 'models_cache.json'), cachedList({ 'gpt-6.2-astra': listedEfforts }));
  await assert.rejects(
    runStandalone(withModelAndEffort(f.args, 'gpt-6.2-astra', 'persistent'), 'arc.cjs', {
      env: { CODEX_BIN: process.execPath, CODEX_HOME: f.home },
      receipts,
    }),
    /Effort persistent is unavailable for gpt-6\.2-astra/,
  );
  assert.equal(reserve.mock.calls.length, 0);
  assert.equal(spawn.mock.calls.length, 0);
});

test('a relative CODEX_HOME reads the saved model list of the launch folder', () => {
  const { home, args } = fixture();
  const caller = fs.mkdtempSync(path.join(process.cwd(), '.arc-selector-'));
  homes.push(caller);
  const selector = path.relative(process.cwd(), caller);
  const selected = path.resolve(home, selector);
  fs.mkdirSync(selected, { recursive: true });
  fs.writeFileSync(
    path.join(caller, 'models_cache.json'),
    cachedList({ 'gpt-6.2-astra': [...listedEfforts, 'persistent'] }),
  );
  fs.writeFileSync(path.join(selected, 'models_cache.json'), cachedList({ 'gpt-6.2-astra': listedEfforts }));
  assert.throws(
    () =>
      parseRun(withModelAndEffort(args, 'gpt-6.2-astra', 'persistent'), {
        CODEX_BIN: process.execPath,
        CODEX_HOME: selector,
      }),
    /Effort persistent is unavailable for gpt-6\.2-astra/,
  );
});

test('a Claude standalone launch refuses the Codex persistent effort', () => {
  const { args } = fixture();
  const input = withProvider(
    args.map((value, i) => (i === args.indexOf('--effort') + 1 ? 'persistent' : value)),
    'claude',
  );
  assert.throws(() => parseRun(input), /--effort persistent applies only to Codex launches/);
});
