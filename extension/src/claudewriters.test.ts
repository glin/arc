import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { parseClaudeWriters, readClaudeWriters } from './claudewriters';
import { MEASUREMENT_ENVIRONMENT } from './identity';
import { tempDir } from './temproot';

test('Claude writer admission checks all matching rows and fails closed on ambiguous identity', async () => {
  for (const [cwd, same, elsewhere] of [
    ['C:/Project/Worktree', 'c:\\project\\WORKTREE', 'C:/Project/Elsewhere'],
    ['/Users/greg/Worktree', '/Users/greg/Worktree/', '/Users/greg/Elsewhere'],
    ['/home/greg/Worktree', '/home/greg/Worktree/', '/home/greg/Elsewhere'],
  ]) {
    const folders = new Map([
      [cwd, 'worktree'],
      [same, 'worktree'],
      [elsewhere, 'other'],
    ]);
    const unidentified: string[] = [];
    const read = (value: unknown) =>
      parseClaudeWriters(JSON.stringify(value), 'target', cwd, async (path) => {
        const known = folders.get(path);
        if (!known) unidentified.push(path);
        return known ?? null;
      });
    const writer = { kind: 'interactive', sessionId: 'target', cwd, pid: 101 };
    assert.deepEqual(await read([]), { kind: 'read', pids: [] });
    assert.deepEqual(await read([writer]), { kind: 'read', pids: [101] });
    assert.deepEqual(await read([writer, { ...writer, pid: 102 }]), { kind: 'read', pids: [101, 102] });
    assert.deepEqual(await read([{ ...writer, kind: 'background' }]), { kind: 'read', pids: [] });
    assert.deepEqual(await read([{ ...writer, sessionId: 'other' }]), { kind: 'read', pids: [] });
    assert.deepEqual(await read([{ ...writer, sessionId: undefined, cwd: elsewhere }]), { kind: 'read', pids: [] });
    for (const row of [
      { ...writer, kind: 'unclassified' },
      { kind: 'unclassified', id: 'target' },
      { ...writer, pid: undefined },
      { ...writer, pid: 0 },
      { ...writer, pid: 0.5 },
      { ...writer, sessionId: undefined, cwd: same },
      { ...writer, sessionId: undefined, cwd: undefined },
      { ...writer, sessionId: undefined, cwd: 'unavailable' },
    ])
      assert.deepEqual(await read([writer, row]), { kind: 'unknown' });
    assert.deepEqual(await read({ rows: [writer] }), { kind: 'unknown' });
    assert.deepEqual(await parseClaudeWriters('[', 'target', cwd), { kind: 'unknown' });
    assert.deepEqual(unidentified, ['unavailable']);
  }
});

test('an interactive writer without a session ID holds its physical directory through a filesystem alias', async () => {
  const root = tempDir('arc-writer-folders-');
  const target = join(root, 'Worktree');
  const alias = join(root, 'Alias');
  const separate = join(root, 'Other');
  mkdirSync(target);
  mkdirSync(separate);
  symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const read = (cwd: string) => parseClaudeWriters(JSON.stringify([{ kind: 'interactive', cwd }]), 'target', target);
  try {
    assert.deepEqual(await read(alias), { kind: 'unknown' });
    assert.deepEqual(await read(separate), { kind: 'read', pids: [] });
    assert.deepEqual(await read(join(root, 'Missing')), { kind: 'unknown' });
    assert.deepEqual(await read('relative'), { kind: 'unknown' });
  } finally {
    unlinkSync(alias);
  }
});

test('Claude writer reads reuse the selected executable and environment and bound output and elapsed time', async () => {
  const stop = new AbortController();
  const recorder = { processStartBegan: () => 71, processStartEnded: vi.fn<(caller: string, began: number) => void>() };
  for (const [command, leadingArgs, cwd] of [
    ['C:/Tools/claude.exe', [], 'C:/Project/Worktree'],
    ['/usr/local/bin/claude', [], '/Users/greg/Worktree'],
    ['/usr/bin/node', ['/opt/claude/cli.js'], '/home/greg/Worktree'],
  ] as const) {
    const launch = { command, leadingArgs: [...leadingArgs], env: { ARC_WRITER_FIXTURE: 'selected' } };
    const answer = await readClaudeWriters(
      launch,
      cwd,
      'target',
      30_000,
      (exe, args, options, done) => {
        assert.equal(exe, command);
        assert.deepEqual(args, [...leadingArgs, 'agents', '--json']);
        assert.equal(options.cwd, cwd);
        assert.equal(options.env?.ARC_WRITER_FIXTURE, 'selected');
        assert.equal(options.windowsHide, true);
        assert.equal(options.maxBuffer, 4 * 1024 * 1024);
        assert.equal(options.timeout, 10_000);
        assert.equal(options.killSignal, 'SIGKILL');
        assert.equal(options.signal, stop.signal);
        done(null, '[{"kind":"interactive","sessionId":"target","pid":101}]');
      },
      recorder,
      stop.signal,
    );
    assert.deepEqual(answer, { kind: 'read', pids: [101] });
  }
  assert.deepEqual(
    recorder.processStartEnded.mock.calls,
    Array.from({ length: 3 }, () => ['claudeWriters', 71]),
  );
  const launch = { command: 'claude', leadingArgs: [], env: {} };
  for (const error of [
    Object.assign(new Error('timeout'), { killed: true }),
    Object.assign(new Error('exit'), { code: 1 }),
  ]) {
    assert.deepEqual(
      await readClaudeWriters(launch, process.cwd(), 'target', 51, (_exe, _args, options, done) => {
        assert.equal(options.timeout, 51);
        done(error, '[]');
      }),
      { kind: 'unknown' },
    );
  }
  const blocked = vi.fn<() => void>();
  vi.stubEnv(MEASUREMENT_ENVIRONMENT.blockAgents, '1');
  try {
    assert.deepEqual(await readClaudeWriters(launch, process.cwd(), 'target', 10_000, blocked), { kind: 'unknown' });
    assert.equal(blocked.mock.calls.length, 0);
  } finally {
    vi.unstubAllEnvs();
  }
});
