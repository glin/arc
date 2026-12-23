import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'vitest';
import type { RepositoryKeyFs } from './repositorykey';
import { heldSessionScope, sessionScopeMatcher } from './sessionscope';
import { assertOwnedReads, simulatedRepositoryFs } from './turnfixtures';

const PLATFORMS = ['win32', 'darwin', 'linux'] as const;

// A home folder that holds repositories, their worktrees and plain folders.
function homeFolder(platform: (typeof PLATFORMS)[number]) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const home = platform === 'win32' ? 'C:\\Users\\Me' : platform === 'darwin' ? '/Users/Me' : '/home/Me';
  const at = (relative = '') => paths.join(home, ...relative.split('/'));
  const head = 'ref: refs/heads/main\n';
  const files = simulatedRepositoryFs(platform, {
    [at('Notes/Deep')]: null,
    [at('App/.git/HEAD')]: head,
    [at('App/.git/objects')]: null,
    [at('App/.git/refs')]: null,
    [at('App/Src')]: null,
    [at('App/.git/worktrees/Beside/commondir')]: '../..\n',
    [at('App-Beside/.git')]: `gitdir: ${at('App/.git/worktrees/Beside')}\n`,
    [at('App/.git/worktrees/Within/commondir')]: '../..\n',
    [at('App/.claude/worktrees/Within/.git')]: `gitdir: ${at('App/.git/worktrees/Within')}\n`,
    [at('App/.claude/worktrees/Pruned/.git')]: `gitdir: ${at('App/.git/worktrees/Pruned')}\n`,
    [at('App/.claude/Vendor/.git/HEAD')]: head,
    [at('App/Nested/.git/HEAD')]: head,
    [at('App/Nested/Lib')]: null,
    [at('App/Bare.git/HEAD')]: head,
    [at('App/Bare.git/objects')]: null,
    [at('App/Bare.git/refs')]: null,
    [at('App/.git/modules/Sub/HEAD')]: head,
    [at('App/.git/modules/Sub/worktrees/Tree/commondir')]: '../..\n',
    [at('App/Sub/.git')]: 'gitdir: ../.git/modules/Sub\n',
    [at('App/Sub/Tree/.git')]: `gitdir: ${at('App/.git/modules/Sub/worktrees/Tree')}\n`,
    [at('App/Empty/.git')]: null,
    [at('App/Broken/.git')]: 'not a Git directory\n',
    [at('Other/.git/HEAD')]: head,
    [at('Other/.git/worktrees/Guest/commondir')]: '../..\n',
    [at('App/Guest/.git')]: `gitdir: ${at('Other/.git/worktrees/Guest')}\n`,
    [at('App/GuestPruned/.git')]: `gitdir: ${at('Other/.git/worktrees/GuestPruned')}\n`,
    // A checkout whose Git directory lies elsewhere, and its linked worktree. Each holds the other in one of two windows.
    [at('Store/Split/HEAD')]: head,
    [at('Store/Split/objects')]: null,
    [at('Store/Split/refs')]: null,
    [at('Store/Split/worktrees/Inner/commondir')]: '../..\n',
    [at('Store/Split/worktrees/Outer/commondir')]: '../..\n',
    [at('Split/.git')]: 'gitdir: ../Store/Split\n',
    [at('Split/Inner/.git')]: `gitdir: ${at('Store/Split/worktrees/Inner')}\n`,
    [at('Outer/.git')]: `gitdir: ${at('Store/Split/worktrees/Outer')}\n`,
    [at('Outer/Checkout/.git')]: `gitdir: ${at('Store/Split')}\n`,
    // The same with a Git directory named `.git`.
    [at('Vault/.git/HEAD')]: head,
    [at('Vault/.git/objects')]: null,
    [at('Vault/.git/refs')]: null,
    [at('Vault/.git/worktrees/Tree/commondir')]: '../..\n',
    [at('Tool/.git')]: 'gitdir: ../Vault/.git\n',
    [at('Tool/Tree/.git')]: `gitdir: ${at('Vault/.git/worktrees/Tree')}\n`,
  });
  return { at, files };
}

test.each(PLATFORMS)('a window on %s holds its own folders and repositories and no other repository', (platform) => {
  const { at, files } = homeFolder(platform);
  const cases: Array<[string, string[], string, boolean]> = [
    ['the open folder', [''], '', true],
    ['a plain subfolder', [''], 'Notes/Deep', true],
    ['a removed subfolder', [''], 'Notes/Gone', true],
    ['a folder beside the open folder', ['Notes'], 'Notes2', false],
    ['a repository below a plain folder', [''], 'App', false],
    ['a subfolder of a repository below a plain folder', [''], 'App/Src', false],
    ['a worktree of a repository below a plain folder', [''], 'App-Beside', false],
    ['a removed worktree of a repository below a plain folder', [''], 'App/.claude/worktrees/Gone', false],
    ['a subfolder of an open repository', ['App'], 'App/Src', true],
    ['a nested repository', ['App'], 'App/Nested/Lib', false],
    ['a nested bare repository', ['App'], 'App/Bare.git/refs', false],
    ['a submodule', ['App'], 'App/Sub', false],
    ['an open submodule', ['App/Sub'], 'App/Sub/Src', true],
    ['a worktree of an open submodule', ['App/Sub'], 'App/Sub/Tree', true],
    ['a nested worktree that no root names', ['App'], 'App/.claude/worktrees/Within', true],
    ['a removed worktree', ['App'], 'App/.claude/worktrees/Gone', true],
    ['a pruned worktree', ['App'], 'App/.claude/worktrees/Pruned', true],
    ['a nested worktree of another repository', ['App'], 'App/Guest', false],
    ['a pruned worktree of another repository', ['App'], 'App/GuestPruned', false],
    ['a folder inside the Git directory', ['App'], 'App/.git/worktrees/Within', true],
    ['an empty .git folder', ['App'], 'App/Empty', true],
    ['a .git file that names nothing', ['App'], 'App/Broken', true],
    ['an open subfolder with a worktree of its repository', ['App/.claude'], 'App/.claude/worktrees/Within', true],
    ['an open subfolder with another repository', ['App/.claude'], 'App/.claude/Vendor/Src', false],
    ['a worktree beside its open repository, inside another open folder', ['', 'App'], 'App-Beside', true],
    ['a repository beside an open repository, inside another open folder', ['', 'App'], 'Other', false],
    ['a worktree inside a checkout with a separate Git directory', ['Split'], 'Split/Inner', true],
    ['a checkout with a separate Git directory inside its worktree', ['Outer'], 'Outer/Checkout', true],
    ['a worktree of a separate Git directory named .git', ['Tool'], 'Tool/Tree', true],
  ];
  for (const [name, roots, cwd, expected] of cases)
    assert.equal(sessionScopeMatcher(roots.map(at), platform, files)(at(cwd)), expected, name);
  assertOwnedReads(platform, files, [at()]);
});

test('scope paths compare by the case and separator rules of their platform', () => {
  const windows = homeFolder('win32').files;
  const drive = sessionScopeMatcher(['c:/users/ME/'], 'win32', windows);
  assert.equal(drive('C:\\USERS\\me\\notes\\'), true);
  assert.equal(drive('C:\\USERS\\me\\APP\\src'), false);
  assert.equal(sessionScopeMatcher(['C:\\'], 'win32', windows)('c:\\Users\\Me\\Notes'), true);
  assert.equal(
    sessionScopeMatcher(['C:\\Users\\Me\\App'], 'win32', windows)('c:/users/me/app/.CLAUDE/worktrees/within'),
    true,
  );
  // A folder that another process lists belongs in every spelling, also after a refusal under one of them.
  assert.equal(drive('C:\\Users\\Me\\Other'), false);
  drive.accept('c:/users/me/OTHER/');
  assert.equal(drive('C:\\Users\\Me\\Other'), true);
  assertOwnedReads('win32', windows, ['C:\\Users\\Me']);
  const share = simulatedRepositoryFs('win32', {
    '\\\\Server\\Share\\Repo\\.git\\HEAD': 'ref: refs/heads/main\n',
    '\\\\Server\\Share\\Loose': null,
  });
  const shared = sessionScopeMatcher(['\\\\server\\share'], 'win32', share);
  assert.equal(shared('\\\\Server\\Share\\Loose'), true);
  assert.equal(shared('//Server/Share/Repo/Src'), false);
  assert.equal(shared('\\\\Server\\ShareTwo'), false);
  assertOwnedReads('win32', share, ['\\\\Server\\Share']);
  for (const [platform, home] of [
    ['darwin', '/Users/Me'],
    ['linux', '/home/Me'],
  ] as const) {
    const { files } = homeFolder(platform);
    assert.equal(sessionScopeMatcher(['/'], platform, files)(`${home}/Notes`), true);
    assert.equal(sessionScopeMatcher([home], platform, files)(`${home.toLowerCase()}/notes`), false);
    assert.equal(sessionScopeMatcher([home], platform, files)(`${home}/App/Src/`), false);
    // The second root names another folder here, because these platforms keep letter case.
    assertOwnedReads(platform, files, [home, home.toLowerCase()]);
  }
});

test('a failed read of Git metadata excludes no worktree of the open repository', () => {
  const { at, files } = homeFolder('linux');
  const failing = (failed: string): RepositoryKeyFs => ({
    realpath: files.realpath,
    kind: (file) => (file.startsWith(failed) ? null : files.kind(file)),
    read: (file) => (file.startsWith(failed) ? null : files.read(file)),
  });
  const worktree = at('App/.claude/worktrees/Within');
  for (const failed of ['App/.git/worktrees/Within/commondir', 'App/.git/HEAD'])
    assert.equal(sessionScopeMatcher([at('App')], 'linux', failing(at(failed)))(worktree), true, failed);
  // Only the root's own entry fails here, and the folder above the root is a repository of its own.
  let rootReads = 0;
  const rootFails: RepositoryKeyFs = {
    ...files,
    kind: (file) => {
      if (file === at('.git')) return 'directory';
      if (file === at('.git/HEAD')) return 'file';
      return file === at('App/.git') && ++rootReads ? null : files.kind(file);
    },
  };
  assert.equal(sessionScopeMatcher([at('App')], 'linux', rootFails)(worktree), true);
  assert.ok(rootReads, 'the matcher never read the entry of the root');
});

test('a folder keeps its answer while the roots stand, and a changed root list reads it again', () => {
  const { at, files } = homeFolder('linux');
  const repositories = new Set<string>();
  const changing: RepositoryKeyFs = {
    ...files,
    kind: (file) =>
      repositories.has(file) ? 'directory' : repositories.has(path.posix.dirname(file)) ? 'file' : files.kind(file),
  };
  const scopeFor = heldSessionScope((roots) => sessionScopeMatcher(roots, 'linux', changing));
  const home = at();
  assert.equal(scopeFor([home])(at('Notes/Deep')), true);
  repositories.add(at('Notes/.git'));
  // An equal list in another array holds the answers, also after a list that is still loading.
  assert.equal(scopeFor([])(at('Notes/Deep')), false);
  assert.equal(scopeFor([home])(at('Notes/Deep')), true);
  assert.equal(scopeFor([home])(at('Notes')), true);
  // A folder that another process lists belongs, and so does a new folder inside it.
  repositories.add(at('Late/.git'));
  scopeFor([home]).accept(at('Late'));
  assert.equal(scopeFor([home])(at('Late/Src')), true);
  scopeFor([home]).accept('/elsewhere');
  assert.equal(scopeFor([home])('/elsewhere'), false);
  assert.equal(scopeFor([home, at('App')])(at('Notes/Deep')), false);
});

// Each way to open a folder under a path that differs from its physical path. `folder` is a plain folder that holds the
// repositories. A link of the simulated disk also stands for a disk that ignores letter case, and for a drive that names a folder.
const LINKED = [
  { platform: 'win32', name: 'a junction', folder: 'C:\\Link', physical: 'D:\\Real', beside: 'E:\\Trees' },
  { platform: 'win32', name: 'a subst drive', folder: 'S:\\', physical: 'C:\\Ws\\Work', beside: 'E:\\Trees' },
  {
    platform: 'win32',
    name: 'a mapped drive',
    folder: 'Z:\\Work',
    physical: '\\\\Server\\Share\\Work',
    beside: '\\\\Server\\Share\\Trees',
  },
  { platform: 'darwin', name: 'a symbolic link', folder: '/tmp/Work', physical: '/private/tmp/Work', beside: '/Trees' },
  { platform: 'darwin', name: 'letter case', folder: '/Ws/work', physical: '/Ws/Work', beside: '/Trees' },
  { platform: 'linux', name: 'a symbolic link', folder: '/home/me/link', physical: '/srv/Work', beside: '/Trees' },
] as const;

function linkedFolder({ platform, folder, physical, beside }: (typeof LINKED)[number]) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const at = (base: string, relative: string) => paths.join(base, ...relative.split('/'));
  const real = (relative: string) => at(physical, relative);
  const head = 'ref: refs/heads/main\n';
  const files = simulatedRepositoryFs(
    platform,
    {
      [real('Notes/Deep')]: null,
      [real('App/.git/HEAD')]: head,
      [real('App/Src')]: null,
      [real('App/.git/worktrees/Within/commondir')]: '../..\n',
      [real('App/.git/worktrees/Beside/commondir')]: '../..\n',
      [real('App/Trees/Within/.git')]: `gitdir: ${real('App/.git/worktrees/Within')}\n`,
      [at(beside, 'Beside/.git')]: `gitdir: ${real('App/.git/worktrees/Beside')}\n`,
      [real('App/Vendor/.git/HEAD')]: head,
      [real('App/Vendor/.git/worktrees/Guest/commondir')]: '../..\n',
      [real('App/Guest/.git')]: `gitdir: ${real('App/Vendor/.git/worktrees/Guest')}\n`,
    },
    { [folder]: physical },
  );
  return { at, files };
}

test.each(LINKED)('$name on $platform leaves out another repository under both paths of the open folder', (one) => {
  const { at, files } = linkedFolder(one);
  assert.equal(files.realpath(one.folder), one.physical);
  const scope = sessionScopeMatcher([one.folder, one.physical], one.platform, files);
  for (const spelled of [one.folder, one.physical]) {
    for (const own of ['', 'Notes', 'Notes/Deep']) assert.equal(scope(at(spelled, own)), true, at(spelled, own));
    for (const other of ['App', 'App/Src', 'App/Trees/Within', 'App/Vendor', 'App/Guest'])
      assert.equal(scope(at(spelled, other)), false, at(spelled, other));
  }
  assertOwnedReads(one.platform, files, [one.folder, one.physical, one.beside]);
});

test.each(LINKED)('$name on $platform keeps the worktrees of an open repository under both of its paths', (one) => {
  const { at, files } = linkedFolder(one);
  assert.equal(files.realpath(one.folder), one.physical);
  const [written, physical] = [at(one.folder, 'App'), at(one.physical, 'App')];
  const beside = at(one.beside, 'Beside');
  // The second list is the scope before Git and the physical path answer. The nested worktree belongs under it already.
  for (const roots of [[written, physical, beside], [written]]) {
    const scope = sessionScopeMatcher(roots, one.platform, files);
    for (const spelled of roots.filter((root) => root !== beside)) {
      for (const own of ['', 'Src', 'Trees/Within']) assert.equal(scope(at(spelled, own)), true, at(spelled, own));
      for (const other of ['Vendor', 'Guest']) assert.equal(scope(at(spelled, other)), false, at(spelled, other));
    }
    assert.equal(scope(beside), roots.includes(beside));
  }
  assertOwnedReads(one.platform, files, [one.folder, one.physical, one.beside]);
});
