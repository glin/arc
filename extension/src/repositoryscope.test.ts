import { test, vi } from 'vitest';
import assert from 'node:assert';
import type { GitRunner } from './gitcommits.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tempDir } from './temproot';
import { codexSessionFiles } from './codex.ts';
import { projectSlug, readSessionCwd, sessionFilesFor } from './transcript.ts';
import { heldSessionScope, sessionScopeMatcher } from './sessionscope.ts';
import { assertOwnedReads, simulatedRepositoryFs } from './turnfixtures.ts';
import {
  parseWorktreeRoots,
  physicalFolder,
  scopedLaunchCwd,
  startingWorktree,
  RepositoryScope,
  REPOSITORY_SCOPE_CONFIRM_MS,
  REPOSITORY_SCOPE_FAILED_RECHECKS,
  REPOSITORY_SCOPE_REFRESH_MS,
  REPOSITORY_SCOPE_RESOLVE_LIMIT,
  REPOSITORY_SCOPE_RESOLVE_MS,
  type RepositoryScopeChange,
  type RepositoryScopeDecision,
} from './repositoryscope.ts';

test('launch folders admit an open project and registered worktree but refuse outsiders and redirected paths', () => {
  const root = tempDir('arc-launch-scope-');
  try {
    const project = path.join(root, 'Project');
    const worktree = path.join(root, 'Worktree');
    const foreign = path.join(root, 'Project-other');
    for (const dir of [project, worktree, foreign]) fs.mkdirSync(dir);
    const nested = path.join(worktree, 'Nested');
    fs.mkdirSync(nested);
    const roots = [project, worktree];
    assert.equal(scopedLaunchCwd(undefined, [project], roots), project);
    assert.equal(scopedLaunchCwd(nested, [project], roots), fs.realpathSync(nested));
    assert.equal(
      scopedLaunchCwd(project, [project], [path.join(root, 'removed-worktree'), ...roots]),
      fs.realpathSync(project),
    );
    assert.throws(() => scopedLaunchCwd(foreign, [project], roots), /outside/);
    const redirect = path.join(project, 'redirect');
    fs.symlinkSync(foreign, redirect, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => scopedLaunchCwd(redirect, [project], roots), /outside/);
    fs.unlinkSync(redirect);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const platform of ['win32', 'darwin', 'linux'] as const) {
  test(`explicit launch containment follows mixed-case platform rules on ${platform}`, () => {
    vi.stubGlobal('process', { ...process, platform });
    try {
      for (const [cwd, root, accepted] of [
        ['/Work/Repo/Child', '/Work/Repo', true],
        ['/Work/Repo/Child', '/work/repo', platform === 'win32'],
        ['C:/Work/Repo/Child', 'c:/work/repo', true],
        ['/Work/Repo-other', '/Work/Repo', false],
      ] as const) {
        const filesystem = { realpath: (file: string) => (file === 'root' ? root : cwd), directory: () => true };
        if (accepted) assert.equal(scopedLaunchCwd('requested', [], ['root'], filesystem), cwd);
        else assert.throws(() => scopedLaunchCwd('requested', [], ['root'], filesystem), /outside/);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

for (const platform of ['win32', 'darwin', 'linux'] as const) {
  test(`starting worktree uses opening checkout identity on ${platform}`, () => {
    vi.stubGlobal('process', { ...process, platform });
    try {
      const home = platform === 'win32' ? 'C:/Work/Repo' : '/Work/Repo';
      const nested = `${home}/.claude/worktrees/other #L10`;
      const external = platform === 'win32' ? 'D:/Trees/other #L10' : '/Trees/other #L10';
      const checkouts = [home, nested, external];
      const sessions = [
        { cwd: `${home}/extension`, commands: [nested, external], expected: undefined },
        { cwd: `${nested}/src`, commands: [home, external], expected: { name: 'other #L10', path: nested } },
        { cwd: external, commands: [home, nested], expected: { name: 'other #L10', path: external } },
      ];
      for (const session of sessions)
        assert.deepEqual(startingWorktree(session.cwd, home, checkouts), session.expected);
      assert.equal(startingWorktree(home, home, checkouts), undefined);
      assert.equal(startingWorktree(`${home}/extension`, `${home}/extension`, checkouts), undefined);
      assert.equal(startingWorktree(`${nested}/src`, `${nested}/other`, checkouts), undefined);
      assert.equal(startingWorktree('/Unknown', home, checkouts), undefined);
      assert.equal(startingWorktree(nested, '/Unknown', checkouts), undefined);
      assert.equal(startingWorktree(undefined, home, checkouts), undefined);
      assert.equal(startingWorktree(nested, home, []), undefined);
      assert.deepEqual(startingWorktree(`${nested}/`, `${home}/`, checkouts), { name: 'other #L10', path: nested });
      assert.deepEqual(
        startingWorktree(nested.toUpperCase(), home, checkouts),
        platform === 'win32' ? { name: 'other #L10', path: nested } : undefined,
      );
      assert.deepEqual(
        startingWorktree('c:/WORK/repo/tree/src', 'C:/Work/Repo', ['C:/Work/Repo', 'C:/Work/Repo/tree']),
        { name: 'tree', path: 'C:/Work/Repo/tree' },
      );
      if (platform === 'win32') {
        assert.deepEqual(startingWorktree('C:\\Trees\\topic\\src', home, [home, 'C:\\Trees\\topic\\']), {
          name: 'topic',
          path: 'C:\\Trees\\topic\\',
        });
        assert.deepEqual(startingWorktree('\\\\SERVER\\Share\\tree\\src', 'C:/', ['C:/', '\\\\Server\\Share\\tree']), {
          name: 'tree',
          path: '\\\\Server\\Share\\tree',
        });
      } else {
        const literal = '/Trees/topic\\detail\\';
        assert.deepEqual(startingWorktree(`${literal}/src`, home, [home, literal]), {
          name: 'topic\\detail\\',
          path: literal,
        });
        assert.deepEqual(startingWorktree('/tree/src', '/', ['/', '/tree']), { name: 'tree', path: '/tree' });
        assert.deepEqual(startingWorktree('/other é:42/src', home, [home, '/other é:42']), {
          name: 'other é:42',
          path: '/other é:42',
        });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
}

test('nested checkout identity publishes without moving discovery and retains failed or held removals', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  let output: string | null = 'worktree /repo\0';
  let reads = 0;
  let discovery = 0;
  let identities = 0;
  const scope = new RepositoryScope(
    {
      run: async () => {
        reads++;
        return output;
      },
    },
    () => discovery++,
    Date.now,
    () => {},
    () => identities++,
  );
  try {
    scope.snapshot(['/repo']);
    await settle();
    const baseline = scope.snapshot(['/repo']);
    output += 'worktree /repo/.claude/worktrees/topic\0';
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_REFRESH_MS);
    scope.snapshot(['/repo']);
    await settle();
    assert.deepEqual(scope.snapshot(['/repo']), baseline);
    assert.equal(discovery, 1);
    assert.equal(identities, 1);
    const selected = startingWorktree('/repo/.claude/worktrees/topic/src', '/repo/extension', scope.checkoutSnapshot());
    assert.deepEqual(selected, { name: 'topic', path: '/repo/.claude/worktrees/topic' });
    for (let i = 0; i < 1000; i++)
      startingWorktree(
        i % 2 ? '/repo/extension' : '/repo/.claude/worktrees/topic/src',
        '/repo',
        scope.checkoutSnapshot(),
      );
    assert.equal(reads, 2);
    output = 'worktree /repo\0';
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_REFRESH_MS);
    scope.snapshot(['/repo']);
    await settle();
    assert.equal(identities, 1);
    output = null;
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_CONFIRM_MS);
    await settle();
    assert.equal(identities, 1);
    assert.equal(scope.checkoutSnapshot().length, 2);
    output = 'worktree /repo\0';
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_CONFIRM_MS);
    await settle();
    assert.equal(identities, 2);
    assert.deepEqual(scope.checkoutSnapshot(), ['/repo']);
    assert.deepEqual(scope.snapshot(['/repo']), baseline);
    assert.equal(discovery, 1);
  } finally {
    scope.dispose();
    vi.useRealTimers();
  }
});

test('cancelled scope reads publish no checkout identities', async () => {
  const answer = deferred<string | null>();
  let changed = 0;
  const scope = new RepositoryScope(
    { run: () => answer.promise },
    () => changed++,
    Date.now,
    () => {},
    () => changed++,
  );
  scope.snapshot(['/repo']);
  scope.dispose();
  answer.resolve('worktree /repo\0worktree /repo/child\0');
  await settle();
  assert.deepEqual(scope.checkoutSnapshot(), []);
  assert.equal(changed, 0);
});

test('worktree porcelain keeps paths verbatim across platforms', () => {
  const output = [
    'worktree C:/Users/dev/work/main',
    'HEAD abc',
    'branch refs/heads/main',
    '',
    'worktree /home/dev/a tree',
    'HEAD def',
    'detached',
    '',
  ].join('\0');
  assert.deepEqual(parseWorktreeRoots(output), ['C:/Users/dev/work/main', '/home/dev/a tree']);
  assert.deepEqual(parseWorktreeRoots(null), []);
});

test('an empty workspace is immediately ready', () => {
  let calls = 0;
  const scope = new RepositoryScope(
    {
      run: async () => {
        calls++;
        return null;
      },
    },
    () => {},
  );
  assert.deepEqual(scope.snapshot([]), { ready: true, revision: 0, roots: [], openFolders: [] });
  assert.equal(calls, 0);
});

test('the POSIX filesystem root remains a scope root', async () => {
  const scope = new RepositoryScope({ run: async () => 'worktree /\0\0' }, () => {});
  assert.deepEqual(scope.snapshot(['/']), { ready: false, revision: 0, roots: ['/'], openFolders: ['/'] });
  await settle();
  assert.deepEqual(scope.snapshot(['/']), { ready: true, revision: 0, roots: ['/'], openFolders: ['/'] });
});

test('repository scope coalesces reads and publishes registered worktrees', async () => {
  const answer = deferred<string | null>();
  const calls: { dir: string; args: string[] }[] = [];
  const runner: GitRunner = {
    run: (dir, args) => {
      calls.push({ dir, args });
      return answer.promise;
    },
  };
  let changed = 0;
  const scope = new RepositoryScope(
    runner,
    () => {
      changed++;
    },
    () => 10,
  );

  assert.deepEqual(scope.snapshot(['C:\\repo']), {
    ready: false,
    revision: 0,
    roots: ['C:\\repo'],
    openFolders: ['C:\\repo'],
  });
  scope.snapshot(['C:\\repo']);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    dir: 'C:\\repo',
    args: ['worktree', 'list', '--porcelain', '-z'],
  });

  answer.resolve('worktree C:/repo\0HEAD a\0\0worktree D:/trees/topic name\0HEAD b\0\0');
  await settle();
  assert.deepEqual(scope.snapshot(['C:\\repo']), {
    ready: true,
    revision: 1,
    roots: ['C:\\repo', 'D:/trees/topic name'],
    openFolders: ['C:\\repo'],
  });
  assert.equal(changed, 1);
});

test('a stale answer cannot replace the scope for new workspace folders', async () => {
  const first = deferred<string | null>();
  const second = deferred<string | null>();
  const runner: GitRunner = {
    run: (dir) => (dir === '/one' ? first.promise : second.promise),
  };
  let changed = 0;
  const scope = new RepositoryScope(
    runner,
    () => {
      changed++;
    },
    () => 10,
  );
  scope.snapshot(['/one']);
  assert.equal(scope.snapshot(['/two']).ready, false);

  first.resolve('worktree /one\0\0worktree /one-linked\0\0');
  await settle();
  assert.equal(scope.snapshot(['/two']).ready, false);

  second.resolve('worktree /two\0\0worktree /two-linked\0\0');
  await settle();
  assert.deepEqual(scope.snapshot(['/two']), {
    ready: true,
    revision: 1,
    roots: ['/two', '/two-linked'],
    openFolders: ['/two'],
  });
  assert.equal(changed, 1);
});

test('a failed topology refresh retains the last complete roots', async () => {
  let now = 0;
  const answers = [
    Promise.resolve<string | null>('worktree /repo\0\0worktree /linked\0\0'),
    Promise.resolve<string | null>(null),
  ];
  const runner: GitRunner = { run: () => answers.shift()! };
  let changed = 0;
  const scope = new RepositoryScope(
    runner,
    () => {
      changed++;
    },
    () => now,
  );
  scope.snapshot(['/repo']);
  await settle();
  assert.deepEqual(scope.snapshot(['/repo']).roots, ['/linked', '/repo']);

  now += REPOSITORY_SCOPE_REFRESH_MS;
  scope.snapshot(['/repo']);
  await settle();
  assert.deepEqual(scope.snapshot(['/repo']).roots, ['/linked', '/repo']);
  assert.equal(changed, 1);
});

test('one failed folder does not freeze another folder topology', async () => {
  let now = 0;
  let phase = 0;
  const runner: GitRunner = {
    run: async (folder) => {
      if (phase === 0) {
        return folder === '/a' ? 'worktree /a\0\0worktree /a-old\0\0' : 'worktree /b\0\0worktree /b-old\0\0';
      }
      return folder === '/a' ? null : 'worktree /b\0\0worktree /b-new\0\0';
    },
  };
  const scope = new RepositoryScope(
    runner,
    () => {},
    () => now,
  );
  scope.snapshot(['/a', '/b']);
  await settle();
  assert.deepEqual(scope.snapshot(['/a', '/b']).roots, ['/a', '/a-old', '/b', '/b-old']);

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    phase = 1;
    now += REPOSITORY_SCOPE_REFRESH_MS;
    scope.snapshot(['/a', '/b']);
    await settle();
    // The removal of /b-old waits for a second answer, while the new root applies at once.
    assert.deepEqual(scope.snapshot(['/a', '/b']).roots, ['/a', '/a-old', '/b', '/b-new', '/b-old']);
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_CONFIRM_MS);
    await settle();
    assert.deepEqual(scope.snapshot(['/a', '/b']).roots, ['/a', '/a-old', '/b', '/b-new']);
  } finally {
    vi.useRealTimers();
  }
});

test('changing open folders retains successful roots only for folders still open', async () => {
  let phase = 0;
  const runner: GitRunner = {
    run: async (folder) => {
      if (phase === 0) {
        return `worktree ${folder}\0\0worktree ${folder}-linked\0\0`;
      }
      return folder === '/a' ? null : `worktree ${folder}\0\0worktree ${folder}-linked\0\0`;
    },
  };
  const scope = new RepositoryScope(runner, () => {});
  scope.snapshot(['/a']);
  await settle();
  assert.deepEqual(scope.snapshot(['/a']).roots, ['/a', '/a-linked']);

  phase = 1;
  assert.equal(scope.snapshot(['/a', '/b']).ready, false);
  await settle();
  assert.deepEqual(scope.snapshot(['/a', '/b']).roots, ['/a', '/a-linked', '/b', '/b-linked']);

  assert.equal(scope.snapshot(['/b']).ready, false);
  await settle();
  assert.deepEqual(scope.snapshot(['/b']).roots, ['/b', '/b-linked']);
});

test('a failed initial lookup settles on the literal workspace folder', async () => {
  const runner: GitRunner = { run: async () => null };
  let changed = 0;
  const scope = new RepositoryScope(runner, () => {
    changed++;
  });
  assert.equal(scope.snapshot(['/plain-folder']).ready, false);
  await settle();
  assert.deepEqual(scope.snapshot(['/plain-folder']), {
    ready: true,
    revision: 0,
    roots: ['/plain-folder'],
    openFolders: ['/plain-folder'],
  });
  assert.equal(changed, 1);
});

test('a later topology change advances the catalog revision', async () => {
  let now = 0;
  const outputs = [
    'worktree /repo\0\0worktree /old\0\0',
    'worktree /repo\0\0worktree /new\0\0',
    'worktree /repo\0\0worktree /new\0\0',
  ];
  const runner: GitRunner = { run: async () => outputs.shift() ?? null };
  let changed = 0;
  const scope = new RepositoryScope(
    runner,
    () => {
      changed++;
    },
    () => now,
  );
  scope.snapshot(['/repo']);
  await settle();
  assert.equal(scope.snapshot(['/repo']).revision, 1);

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    now += REPOSITORY_SCOPE_REFRESH_MS;
    scope.snapshot(['/repo']);
    await settle();
    assert.deepEqual(scope.snapshot(['/repo']), {
      ready: true,
      revision: 2,
      roots: ['/new', '/old', '/repo'],
      openFolders: ['/repo'],
    });
    assert.equal(changed, 2);
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_CONFIRM_MS);
    await settle();
    assert.deepEqual(scope.snapshot(['/repo']), {
      ready: true,
      revision: 3,
      roots: ['/new', '/repo'],
      openFolders: ['/repo'],
    });
    assert.equal(changed, 3);
  } finally {
    vi.useRealTimers();
  }
});

const porcelain = (roots: string[]) =>
  roots.map((root) => `worktree ${root}\0${root === '/bare.git' ? 'bare' : 'HEAD a'}\0`).join('\0') + '\0';

// A scope over one repository whose Git answers come from a script. Each answer lists the main checkout and the named worktrees,
// and null stands for a failed Git read. The scope asks Git again only through its own timers. With a second script, the workspace
// also opens the folder /z, whose answers list /z and the named worktrees, and whose Git read fails once its script runs out.
function scriptedScope(answers: (string[] | null)[], other?: (string[] | null)[]) {
  let now = 0;
  const calls: number[] = [];
  const folders = other ? ['/repo', '/z'] : ['/repo'];
  const runner: GitRunner = {
    run: async (folder) => {
      if (folder === '/z') {
        const next = other?.shift();
        return next ? porcelain(['/z', ...next]) : null;
      }
      calls.push(now);
      const next = answers.shift();
      if (next === undefined) throw new Error('Git was asked more often than the script allows');
      return next === null ? null : porcelain(['/repo', ...next]);
    },
  };
  const decisions: RepositoryScopeDecision[] = [];
  let changed = 0;
  const scope = new RepositoryScope(
    runner,
    () => {
      changed++;
    },
    () => now,
    (decision) => decisions.push(decision),
  );
  return {
    scope,
    calls,
    decisions,
    changed: () => changed,
    roots: () => scope.snapshot(folders).roots,
    // Lets the regular refresh interval pass, then lets the answer it asks for arrive.
    interval: async () => {
      now += REPOSITORY_SCOPE_REFRESH_MS;
      scope.snapshot(folders);
      await settle();
    },
    // Lets the confirmation delay pass without any snapshot, then lets the answer it asks for arrive.
    confirmation: async () => {
      now += REPOSITORY_SCOPE_CONFIRM_MS;
      await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_CONFIRM_MS);
      await settle();
    },
  };
}

async function withScopeTimers(run: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await run();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
}

const ALL = ['/trees/a', '/trees/b', '/trees/c'];

test('a short worktree list that the next answer restores changes nothing', () =>
  withScopeTimers(async () => {
    const git = scriptedScope([ALL, [], ALL]);
    git.scope.snapshot(['/repo']);
    await settle();
    assert.deepEqual(git.roots(), ['/repo', ...ALL]);
    assert.equal(git.changed(), 1);

    await git.interval();
    assert.deepEqual(git.roots(), ['/repo', ...ALL], 'one short answer removed worktrees');
    assert.equal(git.changed(), 1, 'one short answer announced a scope change');

    await git.confirmation();
    assert.equal(git.calls.length, 3, 'the scope did not ask Git again within the confirmation delay');
    assert.deepEqual(git.roots(), ['/repo', ...ALL]);
    assert.equal(git.changed(), 1, 'the restoring answer announced a scope change');
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted', 'held for confirmation', 'discarded'],
    );
    const held = git.decisions[1];
    assert.deepEqual([held.previous.length, held.answered, held.applied.length], [4, ['/repo'], 4]);
    assert.ok(held.stdoutLength > 0);
    assert.deepEqual(git.decisions[2].restored, ALL);
  }));

test('a second answer confirms only the held worktrees it also removes, and holds the ones it newly removes', () =>
  withScopeTimers(async () => {
    // A real worktree removal holds /trees/b and /trees/c, then a short answer lists only the main checkout.
    const git = scriptedScope([ALL, ['/trees/a'], [], []]);
    git.scope.snapshot(['/repo']);
    await settle();
    await git.interval();
    assert.deepEqual(git.roots(), ['/repo', ...ALL]);
    await git.confirmation();
    assert.deepEqual(
      git.roots(),
      ['/repo', '/trees/a'],
      'one answer removed a worktree that no earlier answer removed',
    );
    assert.equal(git.changed(), 2);
    await git.confirmation();
    assert.deepEqual(git.roots(), ['/repo']);
    assert.equal(git.changed(), 3);
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted', 'held for confirmation', 'confirmed', 'confirmed'],
    );
    // Confirmation leaves no timer behind, so the next Git read waits for the regular interval.
    await git.confirmation();
    assert.equal(git.calls.length, 4);
  }));

test('an answer that lists part of a held removal again names the restored worktrees', () =>
  withScopeTimers(async () => {
    const git = scriptedScope([ALL, [], ['/trees/a']]);
    git.scope.snapshot(['/repo']);
    await settle();
    await git.interval();
    await git.confirmation();
    assert.deepEqual(git.roots(), ['/repo', '/trees/a']);
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted', 'held for confirmation', 'confirmed'],
    );
    assert.deepEqual(git.decisions[2].restored, ['/trees/a'], 'a partial restore named no restored worktree');
    await git.confirmation();
    assert.equal(git.calls.length, 3);
  }));

test('failed Git reads during a held removal ask again soon only a few times', () =>
  withScopeTimers(async () => {
    const git = scriptedScope([ALL, [], null, null, null, null, []]);
    git.scope.snapshot(['/repo']);
    await settle();
    await git.interval();
    for (let index = 0; index < REPOSITORY_SCOPE_FAILED_RECHECKS + 2; index++) await git.confirmation();
    assert.equal(
      git.calls.length,
      3 + REPOSITORY_SCOPE_FAILED_RECHECKS,
      'failed reads kept asking Git at the confirmation delay',
    );
    assert.deepEqual(git.roots(), ['/repo', ...ALL]);
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted', 'held for confirmation', 'held after failed reads'],
      'the end of the quick rechecks wrote no record',
    );
    // The regular interval still asks, and its answer confirms the removal.
    await git.interval();
    assert.deepEqual(git.roots(), ['/repo']);
  }));

test('a folder whose Git read always fails does not keep a held removal for another folder', () =>
  withScopeTimers(async () => {
    // /z is not a Git repository, so every read of it fails.
    const git = scriptedScope([ALL, [], ALL, []], []);
    git.scope.snapshot(['/repo', '/z']);
    await settle();
    const everything = ['/repo', ...ALL, '/z'];
    assert.deepEqual(git.roots(), everything);
    await git.interval();
    assert.deepEqual(git.roots(), everything);
    await git.confirmation();
    assert.equal(git.decisions.at(-1)?.decision, 'discarded', 'the full answer left the removal held');
    assert.deepEqual(git.decisions.at(-1)?.restored, ALL);
    await git.interval();
    assert.deepEqual(git.roots(), everything, 'one short answer removed worktrees');
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted', 'held for confirmation', 'discarded', 'held for confirmation'],
    );
  }));

test('a failed read keeps the held roots of its folder and names none of them restored', () =>
  withScopeTimers(async () => {
    // /z's answer removes /zt, then /z's read fails while /repo's answer newly removes /trees/c.
    const git = scriptedScope([ALL, ALL, ['/trees/a', '/trees/b'], ['/trees/a', '/trees/b']], [['/zt'], [], null, []]);
    git.scope.snapshot(['/repo', '/z']);
    await settle();
    await git.interval();
    await git.confirmation();
    const third = git.decisions[2];
    assert.equal(third.decision, 'held for confirmation');
    assert.deepEqual(third.restored, [], 'a root of a failed folder was named restored');
    assert.deepEqual(git.roots(), ['/repo', ...ALL, '/z', '/zt']);
    await git.confirmation();
    assert.deepEqual(
      git.roots(),
      ['/repo', '/trees/a', '/trees/b', '/z'],
      'the root held for the failed folder stayed after two answers',
    );
  }));

test('closing the scope or changing folders during a held removal stops its recheck', () =>
  withScopeTimers(async () => {
    const closed = scriptedScope([ALL, []]);
    closed.scope.snapshot(['/repo']);
    await settle();
    await closed.interval();
    assert.equal(vi.getTimerCount(), 1);
    closed.scope.dispose();
    assert.equal(vi.getTimerCount(), 0, 'closing the scope left its recheck');
    await closed.confirmation();
    assert.equal(closed.calls.length, 2);

    const moved = scriptedScope([ALL, [], ['/trees/a']]);
    moved.scope.snapshot(['/repo']);
    await settle();
    await moved.interval();
    moved.scope.snapshot(['/other']);
    await settle();
    assert.equal(vi.getTimerCount(), 0, 'a folder change left the recheck');
    await moved.confirmation();
    assert.equal(moved.calls.length, 3);
    assert.equal(moved.decisions.at(-1)?.decision, 'accepted');
  }));

test('a failed Git read neither confirms nor discards a held removal', () =>
  withScopeTimers(async () => {
    const git = scriptedScope([ALL, [], null, []]);
    git.scope.snapshot(['/repo']);
    await settle();
    await git.interval();
    await git.confirmation();
    assert.deepEqual(git.roots(), ['/repo', ...ALL], 'a failed read confirmed the removal');
    assert.equal(git.decisions.length, 2, 'a failed read decided the held removal');
    await git.confirmation();
    assert.deepEqual(git.roots(), ['/repo']);
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted', 'held for confirmation', 'confirmed'],
    );
  }));

test('an answer that adds worktrees applies at once', () =>
  withScopeTimers(async () => {
    const git = scriptedScope([['/trees/a'], ['/trees/a', '/trees/b']]);
    git.scope.snapshot(['/repo']);
    await settle();
    await git.interval();
    assert.deepEqual(git.roots(), ['/repo', '/trees/a', '/trees/b']);
    assert.equal(git.changed(), 2);
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted', 'accepted'],
    );
  }));

// A scope whose open folders answer from their own scripts. Each answer lists the folder itself and the named worktrees, null stands
// for a failed Git read, and a folder whose script runs out fails.
function foldersScope(scripts: Record<string, (string[] | null)[]>) {
  let now = 0;
  const folders = Object.keys(scripts);
  const runner: GitRunner = {
    run: async (folder) => {
      const next = scripts[folder].shift();
      return next ? porcelain([folder, ...next]) : null;
    },
  };
  let changed = 0;
  const decisions: RepositoryScopeDecision[] = [];
  const scope = new RepositoryScope(
    runner,
    () => {
      changed++;
    },
    () => now,
    (decision) => decisions.push(decision),
  );
  return {
    changed: () => changed,
    decisions,
    snapshot: () => scope.snapshot(folders),
    start: async () => {
      scope.snapshot(folders);
      await settle();
    },
    interval: async () => {
      now += REPOSITORY_SCOPE_REFRESH_MS;
      scope.snapshot(folders);
      await settle();
    },
    confirmation: async () => {
      now += REPOSITORY_SCOPE_CONFIRM_MS;
      await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_CONFIRM_MS);
      await settle();
    },
  };
}

for (const platform of ['win32', 'darwin', 'linux'] as const) {
  test(`a registered worktree nested inside a kept root leaves the published scope unchanged on ${platform}`, () =>
    withScopeTimers(async () => {
      vi.stubGlobal('process', { ...process, platform });
      try {
        // A drive path compares without case on every platform. A POSIX path compares without case only on Windows.
        const drive = foldersScope({
          'C:\\Work\\Repo': [[], ['c:/work/repo/.claude/worktrees/Fix', 'C:\\Work\\Repo\\wt']],
        });
        await drive.start();
        const before = drive.snapshot();
        await drive.interval();
        assert.deepEqual(drive.snapshot(), { ...before, ready: true }, 'a nested drive worktree moved the scope');
        assert.equal(drive.changed(), 1, 'a nested drive worktree changed the scope');
        assert.equal(drive.decisions.length, 1, 'a nested drive worktree reported a decision');

        const posix = foldersScope({
          '/Work/Repo': [[], ['/Work/Repo/.claude/worktrees/Same', '/work/repo/.claude/worktrees/Cased']],
        });
        await posix.start();
        const revision = posix.snapshot().revision;
        await posix.interval();
        const cased = platform === 'win32' ? [] : ['/work/repo/.claude/worktrees/Cased'];
        assert.deepEqual(
          posix.snapshot().roots,
          ['/Work/Repo', ...cased].sort((a, b) => a.localeCompare(b)),
        );
        assert.equal(posix.snapshot().revision, platform === 'win32' ? revision : revision + 1);
        assert.equal(posix.changed(), platform === 'win32' ? 1 : 2);

        // An open subfolder keeps its enclosing repository root, and a worktree inside that root stays out.
        const sub = foldersScope({
          '/Work/Repo/extension': [['/Work/Repo'], ['/Work/Repo', '/Work/Repo/.claude/worktrees/Fix']],
        });
        await sub.start();
        assert.deepEqual(sub.snapshot().roots, ['/Work/Repo', '/Work/Repo/extension']);
        const subRevision = sub.snapshot().revision;
        await sub.interval();
        assert.deepEqual(sub.snapshot().roots, ['/Work/Repo', '/Work/Repo/extension']);
        assert.equal(sub.snapshot().revision, subRevision, 'a nested worktree under an open subfolder moved the scope');
        assert.equal(sub.changed(), 1);

        // A worktree outside every root, including one whose path only shares a prefix, still changes the scope.
        const external = foldersScope({ '/Work/Repo': [[], ['/Work/Repo-wt']] });
        await external.start();
        await external.interval();
        assert.deepEqual(external.snapshot().roots, ['/Work/Repo', '/Work/Repo-wt']);
        assert.equal(external.changed(), 2, 'an external worktree left the scope unchanged');
      } finally {
        vi.unstubAllGlobals();
      }
    }));
}

test('removal confirmation and failed-read retention read each folder raw answer, so a nested root appears once its ancestor goes', () =>
  withScopeTimers(async () => {
    // /repo lists the external worktree /r, and /z lists /r/n inside it. Then /repo stops listing /r while /z's reads fail.
    const git = foldersScope({ '/repo': [['/r'], [], []], '/z': [['/r/n'], null, null] });
    await git.start();
    assert.deepEqual(git.snapshot().roots, ['/r', '/repo', '/z']);
    await git.interval();
    assert.equal(git.decisions.at(-1)?.decision, 'held for confirmation');
    assert.deepEqual(git.snapshot().roots, ['/r', '/repo', '/z'], 'one answer removed the ancestor');
    await git.confirmation();
    assert.equal(git.decisions.at(-1)?.decision, 'confirmed');
    assert.deepEqual(git.snapshot().roots, ['/r/n', '/repo', '/z'], 'the failed folder lost its nested root');
  }));

test('removing a worktree nested inside the open folder holds and confirms it without a scope decision', () =>
  withScopeTimers(async () => {
    const answers: (string[] | null)[] = [['/repo/w'], [], []];
    const git = foldersScope({ '/repo': answers });
    await git.start();
    assert.deepEqual(git.snapshot().roots, ['/repo']);
    await git.interval();
    await git.confirmation();
    assert.equal(answers.length, 0, 'the removal of a nested worktree was not checked again');
    assert.deepEqual(git.snapshot().roots, ['/repo']);
    assert.deepEqual(
      git.decisions.map(({ decision }) => decision),
      ['accepted'],
      'the removal of a nested worktree reported a scope decision',
    );
  }));

test('a nested root keeps its removal confirmation after its ancestor leaves the scope', () =>
  withScopeTimers(async () => {
    // /repo lists /r and /r/n inside it, then only /r/n, then neither. /r/n leaves only after two answers omit it.
    const git = foldersScope({ '/repo': [['/r', '/r/n'], ['/r/n'], [], []] });
    await git.start();
    assert.deepEqual(git.snapshot().roots, ['/r', '/repo']);
    await git.interval();
    assert.equal(git.decisions.at(-1)?.decision, 'held for confirmation');
    assert.deepEqual(git.snapshot().roots, ['/r', '/repo'], 'one answer removed the ancestor');
    await git.confirmation();
    assert.equal(git.decisions.at(-1)?.decision, 'confirmed');
    assert.deepEqual(git.snapshot().roots, ['/r/n', '/repo'], 'the first answer that omits the nested root removed it');
    await git.confirmation();
    assert.equal(git.decisions.at(-1)?.decision, 'confirmed');
    assert.deepEqual(git.snapshot().roots, ['/repo']);
  }));

// A scope over folders outside Git. `disk` maps each written folder to the physical path that the injected resolver answers, and a
// folder that it leaves out does not resolve.
function writtenScope(disk: Record<string, string>, git: (folder: string) => string | null = () => null) {
  let changed = 0;
  const scope = new RepositoryScope(
    { run: async (folder) => git(folder) },
    () => {
      changed++;
    },
    Date.now,
    () => {},
    () => {},
    async (folder) => {
      if (!(folder in disk)) throw new Error(`ENOENT: ${folder}`);
      return disk[folder];
    },
  );
  return { scope, changed: () => changed };
}

// The roots and the fallback folders that each written folder gives on one platform.
const SPELLINGS: Record<
  'win32' | 'darwin' | 'linux',
  { name: string; folder: string; physical?: string; roots: string[] }[]
> = {
  win32: [
    // Windows compares without letter case, so the stored case adds no root.
    { name: 'letter case', folder: 'C:\\ws\\work', physical: 'C:\\ws\\Work', roots: ['C:\\ws\\work'] },
    { name: 'a junction', folder: 'C:\\link', physical: 'D:\\Real', roots: ['C:\\link', 'D:\\Real'] },
    { name: 'a subst drive', folder: 'S:\\', physical: 'C:\\ws\\Work', roots: ['S:\\', 'C:\\ws\\Work'] },
    {
      name: 'a mapped drive',
      folder: 'Z:\\Work',
      physical: '\\\\server\\share\\Work',
      roots: ['Z:\\Work', '\\\\server\\share\\Work'],
    },
    { name: 'an offline drive', folder: 'Y:\\Work', roots: ['Y:\\Work'] },
  ],
  darwin: [
    {
      name: 'letter case',
      folder: '/private/tmp/ws/work',
      physical: '/private/tmp/ws/Work',
      roots: ['/private/tmp/ws/work', '/private/tmp/ws/Work'],
    },
    {
      name: 'a symbolic link',
      folder: '/tmp/ws/Work',
      physical: '/private/tmp/ws/Work',
      roots: ['/tmp/ws/Work', '/private/tmp/ws/Work'],
    },
    {
      name: 'the physical path',
      folder: '/private/tmp/ws/Work',
      physical: '/private/tmp/ws/Work',
      roots: ['/private/tmp/ws/Work'],
    },
    { name: 'a missing volume', folder: '/Volumes/Gone/Work', roots: ['/Volumes/Gone/Work'] },
  ],
  linux: [
    // A disk that respects letter case holds no folder under the other case.
    { name: 'letter case', folder: '/home/dev/work', roots: ['/home/dev/work'] },
    {
      name: 'a symbolic link',
      folder: '/home/dev/link',
      physical: '/srv/Work',
      roots: ['/home/dev/link', '/srv/Work'],
    },
  ],
};

for (const platform of ['win32', 'darwin', 'linux'] as const) {
  test(`an open folder keeps its written path and adds its physical path on ${platform}`, async () => {
    vi.stubGlobal('process', { ...process, platform });
    try {
      for (const { name, folder, physical, roots } of SPELLINGS[platform]) {
        const { scope, changed } = writtenScope(physical ? { [folder]: physical } : {});
        scope.snapshot([folder]);
        await settle();
        const snapshot = scope.snapshot([folder]);
        assert.equal(snapshot.ready, true, name);
        assert.deepEqual([...snapshot.roots].sort(), [...roots].sort(), name);
        assert.deepEqual([...snapshot.openFolders].sort(), [...roots].sort(), name);
        assert.deepEqual(scope.checkoutSnapshot(), [], name);
        assert.equal(changed(), 1, `${name} published the scope more than once`);
        assert.deepEqual(scope.folderSpellings(folder), roots, name);
        scope.dispose();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
}

test('a physical path keeps the spelling of another open folder on win32', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  try {
    const folders = ['C:\\link', 'D:\\real'];
    const { scope } = writtenScope({ 'C:\\link': 'D:\\Real', 'D:\\real': 'D:\\Real' });
    scope.snapshot(folders);
    await settle();
    assert.deepEqual(scope.snapshot(folders).roots, folders);
    assert.deepEqual(scope.snapshot(folders).openFolders, folders);
    scope.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('one repository open under two spellings gives one checkout, and a physical path inside its root stays a root', async () => {
  const disk = { '/link': '/srv/Repo', '/srv/Repo': '/srv/Repo', '/link/sub': '/srv/Repo/sub' };
  const { scope } = writtenScope(disk, () => 'worktree /srv/Repo\0HEAD a\0\0');
  scope.snapshot(['/link', '/srv/Repo']);
  await settle();
  assert.deepEqual(scope.snapshot(['/link', '/srv/Repo']).roots, ['/link', '/srv/Repo']);
  assert.deepEqual(scope.snapshot(['/link', '/srv/Repo']).openFolders, ['/link', '/srv/Repo']);
  assert.deepEqual(scope.checkoutSnapshot(), ['/srv/Repo']);

  scope.snapshot(['/link/sub']);
  await settle();
  assert.deepEqual(scope.snapshot(['/link/sub']).roots, ['/link/sub', '/srv/Repo', '/srv/Repo/sub']);
  assert.deepEqual(scope.snapshot(['/link/sub']).openFolders, ['/link/sub', '/srv/Repo/sub']);
  scope.dispose();
});

test('a failed resolution keeps the prior physical path, and a moved link replaces it after two reads', () =>
  withScopeTimers(async () => {
    let now = 0;
    let target: string | null = '/srv/old';
    const scope = new RepositoryScope(
      { run: async () => null },
      () => {},
      () => now,
      () => {},
      () => {},
      async () => {
        if (!target) throw new Error('EIO');
        return target;
      },
    );
    const read = async () => {
      now += REPOSITORY_SCOPE_REFRESH_MS;
      scope.snapshot(['/link']);
      await settle();
      return scope.snapshot(['/link']).roots;
    };
    assert.deepEqual(await read(), ['/link', '/srv/old']);
    target = null;
    assert.deepEqual(await read(), ['/link', '/srv/old']);
    target = '/srv/new';
    assert.deepEqual(await read(), ['/link', '/srv/new', '/srv/old']);
    assert.deepEqual(scope.snapshot(['/link']).openFolders, ['/link', '/srv/new'], 'the fallback kept the old target');
    assert.deepEqual(await read(), ['/link', '/srv/new']);
    scope.dispose();
  }));

// A scope whose resolver answers each folder when the test releases it. `asked` holds each call in order.
function heldScope() {
  const asked: string[] = [];
  const held = new Map<string, ReturnType<typeof deferred<string>>>();
  const answers: Record<string, string> = {};
  let now = 0;
  const scope = new RepositoryScope(
    { run: async () => null },
    () => {},
    () => now,
    () => {},
    () => {},
    (folder) => {
      asked.push(folder);
      if (folder in answers) return Promise.resolve(answers[folder]);
      const answer = deferred<string>();
      held.set(folder, answer);
      return answer.promise;
    },
  );
  return {
    scope,
    asked,
    answers,
    release: (folder: string, physical: string) => held.get(folder)!.resolve(physical),
    // Starts the next due read. It ends without any timer when nothing in it waits for a deadline.
    read: async (folders: string[]) => {
      now += REPOSITORY_SCOPE_REFRESH_MS;
      scope.snapshot(folders);
      await settle();
    },
  };
}

// The first folder never answers. It sorts before the healthy link in one order and after it in the other.
test.each([
  ['before', '/anas/Work', '/srv/nas'],
  ['after', 'Z:\\Work', '\\\\server\\share\\Work'],
])(
  'a folder that never resolves and sorts %s a linked folder holds back neither it nor later reads',
  (_order, slow, late) =>
    withScopeTimers(async () => {
      const { scope, asked, answers, release, read } = heldScope();
      const folders = [slow, '/link'];
      const roots = () => [...scope.snapshot(folders).roots].sort();
      answers['/link'] = '/srv/Work';
      await read(folders);
      assert.equal(scope.snapshot(folders).ready, false);
      await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_RESOLVE_MS);
      await settle();
      assert.equal(scope.snapshot(folders).ready, true);
      assert.deepEqual(roots(), ['/link', '/srv/Work', slow].sort());

      // No timer moves here, so a read that waited for the late folder would publish nothing.
      answers['/link'] = '/srv/Work2';
      await read(folders);
      assert.deepEqual(scope.snapshot(folders).openFolders.sort(), ['/link', '/srv/Work2', slow].sort());
      assert.equal(asked.filter((folder) => folder === slow).length, 1);

      release(slow, late);
      await settle();
      await read(folders);
      assert.deepEqual(scope.snapshot(folders).openFolders.sort(), ['/link', '/srv/Work2', slow, late].sort());
      scope.dispose();
    }),
);

test('folders that never resolve hold a bounded number of resolver calls, and a folder behind them resolves once one ends', () =>
  withScopeTimers(async () => {
    const { scope, asked, answers, release, read } = heldScope();
    const folders = ['/a', '/b', '/c', '/link'];
    answers['/c'] = '/c';
    answers['/link'] = '/srv/Work';
    await read(folders);
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_RESOLVE_MS);
    await settle();
    assert.deepEqual(scope.snapshot(folders).roots, folders);
    assert.equal(scope.snapshot(folders).ready, true);
    await read(folders);
    assert.equal(REPOSITORY_SCOPE_RESOLVE_LIMIT, 2);
    assert.deepEqual(asked, ['/a', '/b']);

    release('/a', '/srv/a');
    await settle();
    assert.deepEqual(asked, ['/a', '/b', '/c', '/link']);
    await read(folders);
    assert.deepEqual(scope.snapshot(folders).openFolders, ['/a', '/b', '/c', '/link', '/srv/a', '/srv/Work']);
    scope.dispose();
  }));

test('a late physical path of a folder that left the window or of a disposed scope is dropped, and no queued call starts', () =>
  withScopeTimers(async () => {
    const { scope, asked, answers, release, read } = heldScope();
    await read(['/a', '/b', '/c']);
    assert.deepEqual(asked, ['/a', '/b']);
    answers['/d'] = '/srv/d';
    await read(['/b', '/d']);
    release('/a', '/srv/a');
    await settle();
    assert.deepEqual(scope.folderSpellings('/a'), ['/a']);
    assert.deepEqual(asked, ['/a', '/b', '/d'], 'a folder that left the window was resolved');
    await vi.advanceTimersByTimeAsync(REPOSITORY_SCOPE_RESOLVE_MS);
    await settle();
    assert.deepEqual(scope.snapshot(['/b', '/d']).openFolders, ['/b', '/d', '/srv/d']);
    scope.dispose();
    release('/b', '/srv/b');
    await settle();
    assert.deepEqual(scope.folderSpellings('/b'), ['/b']);
  }));

test('sessions recorded under the physical path of a linked or differently cased folder are listed once', async () => {
  const root = fs.realpathSync.native(tempDir('arc-spelled-scope-'));
  const work = path.join(root, 'Work');
  const link = path.join(root, 'link');
  fs.mkdirSync(work);
  fs.symlinkSync(work, link, process.platform === 'win32' ? 'junction' : 'dir');
  const projects = path.join(root, 'projects');
  const write = (cwd: string, id: string, recorded: boolean) => {
    const dir = path.join(projects, projectSlug(cwd));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${id}.jsonl`),
      JSON.stringify({ type: 'user', ...(recorded ? { cwd } : {}) }) + '\n',
    );
  };
  write(work, 'physical', true);
  write(work, 'nameless', false);
  write(link, 'written', true);
  const day = path.join(root, 'sessions', '2026', '12', '22');
  fs.mkdirSync(day, { recursive: true });
  const codexId = '01900000-0000-7000-8000-000000000001';
  fs.writeFileSync(
    path.join(day, `rollout-2026-12-22T00-00-00-${codexId}.jsonl`),
    JSON.stringify({
      timestamp: '2026-12-22T00:00:00.000Z',
      type: 'session_meta',
      payload: { id: codexId, cwd: work, timestamp: '2026-12-22T00:00:00.000Z', source: 'cli' },
    }) + '\n',
  );
  const listed = async (folder: string) => {
    const scope = new RepositoryScope(
      { run: async () => null },
      () => {},
      Date.now,
      () => {},
      () => {},
      physicalFolder,
    );
    scope.snapshot([folder]);
    await vi.waitFor(() => assert.equal(scope.snapshot([folder]).ready, true));
    const { roots, openFolders } = scope.snapshot([folder]);
    const claude = sessionFilesFor(projects, roots, readSessionCwd, openFolders);
    const codex = codexSessionFiles(path.join(root, 'sessions'), roots).sessions;
    scope.dispose();
    return [...claude, ...codex].map((session) => session.sessionId).sort();
  };
  assert.deepEqual(await listed(work), [codexId, 'nameless', 'physical']);
  assert.deepEqual(await listed(link), [codexId, 'nameless', 'physical', 'written']);
  // A disk that respects letter case holds no folder under the other case, so the recorded sessions stay out. Claude project folder
  // names compare without case on every disk, so the session without a recorded working directory is listed on both kinds.
  const cased = path.join(root, 'work');
  assert.deepEqual(await listed(cased), fs.existsSync(cased) ? [codexId, 'nameless', 'physical'] : ['nameless']);
});

// The home folder is open beside a link into it. Every target of the link lies inside the home folder.
test.each([
  ['win32', 'C:\\Home', 'D:\\Link'],
  ['win32', '\\\\Server\\Share\\Home', 'Z:\\'],
  ['darwin', '/Users/Me', '/Volumes/Link'],
  ['linux', '/home/me', '/srv/link'],
] as const)('a link that moves to another repository on %s under %s changes the session scope', (...row) =>
  withScopeTimers(async () => {
    const [platform, home, link] = row;
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const at = (...names: string[]) => paths.join(home, ...names);
    const [first, second, beside] = [at('First'), at('Second'), at('Second-Topic')];
    const head = 'ref: refs/heads/main\n';
    const links: Record<string, string> = { [link]: first };
    const files = simulatedRepositoryFs(
      platform,
      {
        [at('First', '.git', 'HEAD')]: head,
        [at('Second', '.git', 'HEAD')]: head,
        [at('Second', '.git', 'worktrees', 'Topic', 'commondir')]: '../..\n',
        [at('Second-Topic', '.git')]: `gitdir: ${at('Second', '.git', 'worktrees', 'Topic')}\n`,
      },
      links,
    );
    vi.stubGlobal('process', { ...process, platform });
    let now = 0;
    const scope = new RepositoryScope(
      {
        run: async (folder) =>
          folder === home
            ? null
            : [links[link], ...(links[link] === second ? [beside] : [])].map((root) => `worktree ${root}\0\0`).join(''),
      },
      () => {},
      () => now,
      () => {},
      () => {},
      async (folder) => links[folder] ?? folder,
    );
    const scopeOf = heldSessionScope((roots) => sessionScopeMatcher(roots, platform, files));
    const listed = async () => {
      now += REPOSITORY_SCOPE_REFRESH_MS;
      scope.snapshot([home, link]);
      await settle();
      const inScope = scopeOf(scope.snapshot([home, link]).roots);
      return [home, link, first, second, beside].filter((folder) => inScope(folder));
    };
    try {
      assert.equal(files.realpath(link), first);
      assert.deepEqual(await listed(), [home, link, first]);
      links[link] = second;
      assert.deepEqual(await listed(), [home, link, second, beside]);
      assertOwnedReads(platform, files, [home, link]);
    } finally {
      scope.dispose();
      vi.unstubAllGlobals();
    }
  }),
);

// The changes that a scope reports over a script of Git answers. Each step holds the worktree list of every open
// folder, main checkout first, or null for a failed read. A folder resolves to its path in `physical`, or to itself.
async function reportedChanges(
  steps: Record<string, string[] | null>[],
  physical: Record<string, string>[] = [],
): Promise<RepositoryScopeChange[]> {
  let now = 0;
  let at = 0;
  const changes: RepositoryScopeChange[] = [];
  const scope = new RepositoryScope(
    {
      run: async (folder) => {
        const roots = steps[at][folder];
        return roots ? porcelain(roots) : null;
      },
    },
    (change) => changes.push(change),
    () => now,
    () => {},
    () => {},
    async (folder) => physical[at]?.[folder] ?? folder,
  );
  for (; at < steps.length; at++) {
    scope.snapshot(Object.keys(steps[at]));
    await settle();
    now += REPOSITORY_SCOPE_REFRESH_MS;
  }
  scope.dispose();
  return changes;
}

test.each<[string, RepositoryScopeChange[], Parameters<typeof reportedChanges>]>([
  [
    'an added linked worktree',
    ['other', 'linked worktrees'],
    [[{ '/repo': ['/repo'] }, { '/repo': ['/repo', '/trees/a'] }]],
  ],
  [
    'an added worktree beside a linked checkout that sorts before the main one',
    ['other', 'linked worktrees'],
    [[{ '/repo': ['/repo', '/a'] }, { '/repo': ['/repo', '/a', '/trees/b'] }]],
  ],
  [
    'an added worktree of a bare repository',
    ['other', 'linked worktrees'],
    // The first linked checkout changes. Only the bare record identifies the same repository in both answers.
    [[{ '/repo': ['/bare.git', '/repo'] }, { '/repo': ['/bare.git', '/a', '/repo'] }]],
  ],
  [
    'an added worktree while the read of another folder fails',
    ['other', 'linked worktrees'],
    [
      [
        { '/repo': ['/repo'], '/z': ['/z'] },
        { '/repo': ['/repo', '/trees/a'], '/z': null },
      ],
    ],
  ],
  [
    'the first answer after another folder opens',
    ['other', 'other'],
    [[{ '/repo': ['/repo', '/trees/a'] }, { '/repo': ['/repo', '/trees/a'], '/z': ['/z'] }]],
  ],
  [
    'a first list after a failed first read',
    ['other', 'other'],
    [[{ '/repo': null }, { '/repo': ['/repo', '/trees/a'] }]],
  ],
  [
    'an added worktree beside a new removal',
    ['other', 'other'],
    [[{ '/repo': ['/repo', '/trees/a'] }, { '/repo': ['/repo', '/trees/b'] }]],
  ],
  [
    'an added worktree while the removal of a failed folder waits',
    ['other', 'other'],
    [
      [
        { '/repo': ['/repo'], '/z': ['/z', '/trees/z'] },
        { '/repo': ['/repo'], '/z': ['/z'] },
        { '/repo': ['/repo', '/trees/a'], '/z': null },
      ],
    ],
  ],
  [
    'an added worktree beside a confirmed removal',
    ['other', 'other'],
    [[{ '/repo': ['/repo', '/repo/nested'] }, { '/repo': ['/repo'] }, { '/repo': ['/repo', '/trees/a'] }]],
  ],
  [
    'an added worktree that encloses a listed one',
    ['other', 'other'],
    [[{ '/repo': ['/repo', '/trees/a'] }, { '/repo': ['/repo', '/trees/a', '/trees', '/b'] }]],
  ],
  [
    'a folder whose physical path moves to an added worktree',
    ['other', 'other'],
    [
      [{ '/link': ['/repo'] }, { '/link': ['/repo', '/trees/a'] }],
      [{ '/link': '/repo' }, { '/link': '/trees/a' }],
    ],
  ],
  [
    'an added worktree of another main checkout',
    ['other', 'other'],
    [[{ '/repo': ['/repo'] }, { '/repo': ['/repo/other', '/repo', '/trees/a'] }]],
  ],
])('the scope names the change for %s', (_name, expected, script) =>
  withScopeTimers(async () => {
    assert.deepEqual(await reportedChanges(...script), expected);
  }),
);

for (const platform of ['win32', 'darwin', 'linux'] as const) {
  test(`the scope compares the main checkout by the letter case rules of ${platform}`, () =>
    withScopeTimers(async () => {
      vi.stubGlobal('process', { ...process, platform });
      try {
        assert.deepEqual(
          await reportedChanges([{ '/Repo': ['/Repo', '/Trees/A'] }, { '/Repo': ['/Repo', '/Trees/A', '/Trees/B'] }]),
          ['other', 'linked worktrees'],
        );
        assert.deepEqual(
          await reportedChanges([
            { '/Repo': ['/Repo/Main', '/Repo'] },
            { '/Repo': ['/Repo/main', '/Repo/Main', '/Repo', '/Trees/A'] },
          ]),
          ['other', platform === 'win32' ? 'linked worktrees' : 'other'],
        );
      } finally {
        vi.unstubAllGlobals();
      }
    }));
}
