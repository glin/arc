import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'vitest';
import { tempDir } from './temproot';
import {
  canonicalFolderKey,
  folderKeys,
  GIT_METADATA_BYTES,
  relatesToScope,
  repositoryKeyRoot,
  repositoryScopeKeys,
  validKeyPath,
  type RepositoryKeyFs,
} from './repositorykey';

type Platform = 'win32' | 'darwin' | 'linux';
// A filesystem of one platform in memory. A string is a file and null is a folder. Each ancestor of an entry is a folder.
// Each path of `others` is an entry that is neither, such as a FIFO. A link maps a path and everything under it to its
// target. Windows lookups ignore letter case and answer with the stored case. Other platforms match case exactly. Every path
// that a read reaches is recorded, and so is each path that a real path or a text read takes.
function simulated(
  platform: Platform,
  entries: Record<string, string | null>,
  links: Record<string, string> = {},
  others: string[] = [],
): RepositoryKeyFs & { reached: string[]; realpaths: string[]; texts: string[] } {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const fold = (file: string) => (platform === 'win32' ? file.toLowerCase() : file);
  const nodes = new Map<string, { stored: string; text: string | null }>();
  for (const [file, text] of Object.entries(entries)) {
    nodes.set(fold(file), { stored: file, text });
    for (let parent = paths.dirname(file); !nodes.has(fold(parent)); parent = paths.dirname(parent)) {
      nodes.set(fold(parent), { stored: parent, text: null });
      if (paths.dirname(parent) === parent) break;
    }
  }
  for (const file of others) nodes.set(fold(file), { stored: file, text: '' });
  const other = new Set(others.map(fold));
  const reached: string[] = [];
  const realpaths: string[] = [];
  const texts: string[] = [];
  const resolve = (file: string) => {
    reached.push(file);
    let current = paths.resolve(file);
    for (const [from, to] of Object.entries(links)) {
      const prefix = fold(from);
      const folded = fold(current);
      if (folded === prefix || folded.startsWith(prefix + paths.sep)) current = to + current.slice(from.length);
    }
    return nodes.get(fold(current));
  };
  return {
    reached,
    realpaths,
    texts,
    realpath: (file) => {
      realpaths.push(file);
      return resolve(file)?.stored ?? null;
    },
    kind: (file) => {
      const node = resolve(file);
      return !node ? null : other.has(fold(node.stored)) ? 'other' : node.text === null ? 'directory' : 'file';
    },
    read: (file) => {
      texts.push(file);
      return resolve(file)?.text ?? null;
    },
  };
}

function layout(platform: Platform) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const root = platform === 'win32' ? 'C:\\Work' : '/Work';
  const at = (...parts: string[]) => paths.join(root, ...parts);
  const files = simulated(
    platform,
    {
      [at('Main', '.git', 'HEAD')]: 'ref: refs/heads/main\n',
      [at('Main', '.git', 'worktrees', 'Side', 'commondir')]: '../..\n',
      [at('Main', '.git', 'worktrees', 'Abs', 'commondir')]: `${at('Main', '.git')}\n`,
      [at('Main', '.git', 'worktrees', 'Wt', 'commondir')]: '../..\n',
      [at('Main', '.git', 'modules', 'Sub', 'HEAD')]: 'ref: refs/heads/main\n',
      [at('Main', 'Src', 'index.ts')]: '',
      [at('Main', 'Sub', '.git')]: 'gitdir: ../.git/modules/Sub\n',
      [at('Main', 'Nested', '.git', 'HEAD')]: 'ref: refs/heads/main\n',
      [at('Side', '.git')]: 'gitdir: ../Main/.git/worktrees/Side\n',
      [at('Side', 'Deep', 'file.ts')]: '',
      [at('Abs', '.git')]: `gitdir: ${at('Main', '.git', 'worktrees', 'Abs')}\n`,
      [at('Bare.git', 'HEAD')]: 'ref: refs/heads/main\n',
      [at('Bare.git', 'objects', 'info')]: null,
      [at('Bare.git', 'refs', 'heads')]: null,
      [at('Bare.git', 'worktrees', 'Tree', 'commondir')]: '../..\n',
      [at('Tree', '.git')]: 'gitdir: ../Bare.git/worktrees/Tree\n',
      [at('Orphan', '.git')]: 'gitdir: ../Gone/.git/worktrees/Orphan\n',
      [at('Orphan', 'Lib')]: null,
      [at('Broken', '.git')]: 'not a git directory line\n',
      [at('Broken', 'Part')]: null,
      [at('Plain', 'Docs')]: null,
      [at('Main', 'Foreign', '.git')]: 'gitdir: ../../Bare.git/worktrees/Foreign\n',
      [at('Bare.git', 'worktrees', 'Foreign', 'commondir')]: '../..\n',
      [at('Holder', 'Wt', '.git')]: `gitdir: ${at('Main', '.git', 'worktrees', 'Wt')}\n`,
      // A linked worktree whose gitdir passes a link to the Git directory of the main checkout.
      [at('Main', '.git', 'worktrees', 'Lnk', 'commondir')]: '../..\n',
      [at('Lnk', '.git')]: 'gitdir: ../GitLink/worktrees/Lnk\n',
      // A `.git` entry that is not a regular file, and a linked worktree whose `commondir` is a folder.
      [at('Fifo', 'Part')]: null,
      [at('Main', '.git', 'worktrees', 'Dc', 'commondir', 'inner')]: '../..\n',
      [at('Dc', '.git')]: 'gitdir: ../Main/.git/worktrees/Dc\n',
    },
    { [at('Alias')]: at('Main'), [at('GitLink')]: at('Main', '.git') },
    [at('Fifo', '.git')],
  );
  return { root, at, files };
}
// The key form of a path under the root on each platform: Windows folds case and uses forward slashes, other platforms keep
// the path as it is.
const expected = (platform: Platform, relative: string) =>
  platform === 'win32' ? `c:/work/${relative.toLowerCase()}` : `/Work/${relative}`;

test.each(['win32', 'darwin', 'linux'] as const)('repository keys on %s follow the nearest repository', (platform) => {
  const { root, at, files } = layout(platform);
  const key = (...parts: string[]) => repositoryKeyRoot(at(...parts), platform, files);
  const cases: Array<[string, string | null, string]> = [
    ['a folder of a main checkout', key('Main', 'Src'), expected(platform, 'Main')],
    ['a linked worktree with a relative gitdir', key('Side', 'Deep'), expected(platform, 'Main')],
    ['a linked worktree with an absolute gitdir and commondir', key('Abs'), expected(platform, 'Main')],
    ['a submodule', key('Main', 'Sub'), expected(platform, 'Main/Sub')],
    ['a nested repository', key('Main', 'Nested', 'Missing'), expected(platform, 'Main/Nested')],
    ['a bare repository', key('Bare.git', 'refs'), expected(platform, 'Bare.git')],
    ['a worktree of a bare repository', key('Tree'), expected(platform, 'Bare.git')],
    ['a worktree whose main checkout is gone', key('Orphan', 'Lib'), expected(platform, 'Orphan/Lib')],
    ['a malformed .git file', key('Broken', 'Part'), expected(platform, 'Broken')],
    ['no repository', key('Plain', 'Docs'), expected(platform, 'Plain/Docs')],
    ['a folder through a link', key('Alias', 'Src'), expected(platform, 'Main')],
    ['a removed folder of a repository behind a link', key('Alias', 'Gone', 'Deep'), expected(platform, 'Main')],
    ['a linked worktree whose gitdir passes a link', key('Lnk'), expected(platform, 'Main')],
    ['a .git entry that is not a regular file', key('Fifo', 'Part'), expected(platform, 'Fifo')],
    ['a commondir that is not a regular file', key('Dc'), expected(platform, 'Dc')],
  ];
  for (const [name, actual, want] of cases) assert.equal(actual, want, name);
  // A path in other letter case names the same folder on Windows only.
  assert.equal(
    key('MAIN', 'src'),
    platform === 'win32' ? 'c:/work/main' : '/Work/MAIN/src',
    'a path in other letter case',
  );
  assert.equal(
    canonicalFolderKey(at('alias', 'SRC'), platform, files),
    platform === 'win32' ? 'c:/work/main/src' : '/Work/alias/SRC',
  );
  // A removed folder takes the real path of the nearest folder above it that resolves.
  assert.equal(canonicalFolderKey(at('Alias', 'Gone', 'Deep'), platform, files), expected(platform, 'Main/Gone/Deep'));
  // Only a regular file is read.
  const folded = (file: string) => (platform === 'win32' ? file.toLowerCase() : file);
  for (const file of [at('Fifo', '.git'), at('Main', '.git', 'worktrees', 'Dc', 'commondir')])
    assert.ok(!files.texts.map(folded).includes(folded(file)), `the key read ${file}, which is not a regular file`);
  assertOwnedReads(platform, files, [root]);
});

// Each path that a key resolution reached lies in a fixture under one of `roots`, or is an entry of a folder above one that
// the walk checks while it looks for a repository.
function assertOwnedReads(platform: Platform, files: { reached: string[] }, roots: string[]) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const folded = (file: string) => (platform === 'win32' ? file.toLowerCase() : file);
  for (const file of files.reached) {
    const reached = folded(paths.resolve(file));
    const owned = roots.some((root) => {
      const base = folded(root);
      const folder = paths.dirname(reached);
      return (
        reached === base ||
        reached.startsWith(base + paths.sep) ||
        base.startsWith(folder.endsWith(paths.sep) ? folder : folder + paths.sep)
      );
    });
    assert.ok(owned, `the key read ${file}, outside the fixture`);
  }
}

test.each(['win32', 'darwin', 'linux'] as const)(
  'a removed working folder on %s resolves through the nearest folder that exists, and an offline volume resolves to nothing',
  (platform) => {
    // A temporary folder behind a link, as macOS links /tmp to /private/tmp and Windows reaches a folder through a junction.
    const [link, real, offline] =
      platform === 'win32'
        ? ['C:\\Temp', 'C:\\Volumes\\Real Temp', 'E:\\Offline\\Job']
        : platform === 'darwin'
          ? ['/tmp', '/private/tmp', '/Volumes/Offline/Job']
          : ['/Tmp', '/Real/Tmp', '/Offline/Job'];
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const fileLink = paths.join(real, 'NotesLink');
    const files = simulated(
      platform,
      {
        [paths.join(real, 'Project', '.git', 'HEAD')]: 'ref: refs/heads/main\n',
        [paths.join(real, 'Notes.txt')]: 'notes\n',
      },
      { [link]: real, [fileLink]: paths.join(real, 'Notes.txt') },
    );
    const removed = paths.join(link, 'Project', 'Job');
    const form = (file: string) => (platform === 'win32' ? file.replaceAll('\\', '/').toLowerCase() : file);
    assert.deepEqual(folderKeys(removed, platform, files), {
      repository: form(paths.join(real, 'Project')),
      folder: form(paths.join(real, 'Project', 'Job')),
      written: form(removed),
    });
    // A window that opened the project by its real path holds the removed folder.
    const scope = repositoryScopeKeys([paths.join(real, 'Project')], platform, files);
    const keys = folderKeys(removed, platform, files)!;
    assert.ok(relatesToScope([keys.repository, keys.folder, keys.written], scope));
    // A gone folder below a regular file, or below a link to one, has no folder to resolve through.
    for (const file of [paths.join(real, 'Notes.txt', 'Job'), paths.join(fileLink, 'Job')]) {
      assert.equal(folderKeys(file, platform, files), null, file);
      assert.equal(repositoryKeyRoot(file, platform, files), null, file);
      assert.equal(canonicalFolderKey(file, platform, files), null, file);
    }
    assertOwnedReads(platform, files, [link, real]);
    for (const file of [offline, '\\\\Offline\\Share\\Job'].slice(0, platform === 'win32' ? 2 : 1)) {
      const before = files.reached.length;
      assert.equal(folderKeys(file, platform, files), null, file);
      assert.equal(repositoryKeyRoot(file, platform, files), null, file);
      assert.equal(canonicalFolderKey(file, platform, files), null, file);
      // The resolution reaches only the folder and the folders above it.
      for (const reached of files.reached.slice(before))
        assert.ok(
          paths
            .relative(file, paths.resolve(reached))
            .split(paths.sep)
            .every((part) => part === '..' || part === ''),
          reached,
        );
    }
  },
);

test.each(['win32', 'darwin', 'linux'] as const)(
  'the keys of a folder on %s take one real path and hold the folder as written',
  (platform) => {
    const { at, files } = layout(platform);
    const keys = folderKeys(at('Alias', 'Src'), platform, files);
    assert.deepEqual(files.realpaths, [at('Alias', 'Src')]);
    assert.deepEqual(keys, {
      repository: expected(platform, 'Main'),
      folder: expected(platform, 'Main/Src'),
      written: expected(platform, 'Alias/Src'),
    });
  },
);

test.each(['win32', 'darwin', 'linux'] as const)(
  'a window scope on %s holds the launches of its repositories and folders',
  (platform) => {
    const { root, at, files } = layout(platform);
    const launch = (...parts: string[]) => [
      repositoryKeyRoot(at(...parts), platform, files)!,
      canonicalFolderKey(at(...parts), platform, files)!,
    ];
    // A window that opened only a linked worktree reaches the main checkout and a sibling worktree.
    const worktree = repositoryScopeKeys([at('Side')], platform, files);
    assert.ok(relatesToScope(launch('Main', 'Src'), worktree));
    assert.ok(relatesToScope(launch('Abs'), worktree));
    assert.ok(!relatesToScope(launch('Plain', 'Docs'), worktree));
    // An open folder that is not a repository holds a linked worktree of a repository elsewhere. The working folder lies
    // inside the open folder, while the repository key does not.
    const holder = repositoryScopeKeys([at('Holder')], platform, files);
    assert.ok(relatesToScope(launch('Holder', 'Wt'), holder));
    assert.ok(!relatesToScope([repositoryKeyRoot(at('Holder', 'Wt'), platform, files)!], holder));
    // A worktree of another repository inside the open folder of a repository.
    assert.equal(repositoryKeyRoot(at('Main', 'Foreign'), platform, files), expected(platform, 'Bare.git'));
    assert.ok(relatesToScope(launch('Main', 'Foreign'), repositoryScopeKeys([at('Main')], platform, files)));
    // An open folder inside a repository reaches the rest of that repository, and an open folder that holds repositories
    // reaches each of them.
    assert.ok(relatesToScope(launch('Main', 'Sub'), repositoryScopeKeys([at('Main', 'Src')], platform, files)));
    assert.ok(relatesToScope(launch('Main', 'Nested'), repositoryScopeKeys([at('Main')], platform, files)));
    // Containment needs a whole path component.
    assert.ok(!relatesToScope([expected(platform, 'Main2')], [expected(platform, 'Main')]));
    assert.ok(relatesToScope([expected(platform, 'Main/Src')], [expected(platform, 'Main')]));
    // A launch path that contains a scope path, and neither equals nor lies inside it.
    assert.ok(relatesToScope([expected(platform, 'Main')], [expected(platform, 'Main/Src')]));
    assertOwnedReads(platform, files, [root]);
  },
);

test('a Windows share keeps its server and share as one component', () => {
  const files = simulated('win32', {
    '\\\\Server\\Share\\Repo\\.git\\HEAD': 'ref: refs/heads/main\n',
    '\\\\Server\\Share\\Repo\\Src': null,
    '\\\\Server\\Share\\Loose': null,
  });
  assert.equal(repositoryKeyRoot('\\\\server\\share\\repo\\src', 'win32', files), '//server/share/repo');
  assert.equal(repositoryKeyRoot('\\\\Server\\Share\\Loose', 'win32', files), '//server/share/loose');
  assert.ok(relatesToScope(['//server/share/repo'], ['//server/share']));
  assert.ok(!relatesToScope(['//server/sharex/repo'], ['//server/share']));
  assertOwnedReads('win32', files, ['\\\\Server\\Share']);
});

test('repository keys read the real filesystem of the host', () => {
  const root = fs.realpathSync.native(tempDir('repository-key-'));
  const main = path.join(root, 'main');
  const linked = path.join(root, 'linked');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'linked'), { recursive: true });
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'linked', 'commondir'), '../..\n');
  fs.mkdirSync(path.join(linked, 'src'), { recursive: true });
  fs.writeFileSync(path.join(linked, '.git'), 'gitdir: ../main/.git/worktrees/linked\n');
  const form = (file: string) =>
    process.platform === 'win32' ? file.replaceAll('\\', '/').toLowerCase() : path.resolve(file);
  assert.equal(repositoryKeyRoot(path.join(linked, 'src'), process.platform), form(main));
  assert.equal(canonicalFolderKey(path.join(linked, 'src'), process.platform), form(path.join(linked, 'src')));
  assert.equal(repositoryKeyRoot(path.join(main, 'gone'), process.platform), form(main));
  assert.equal(canonicalFolderKey(path.join(main, 'gone'), process.platform), form(path.join(main, 'gone')));
  // A removed folder below a link to the main checkout resolves through the real path of the link.
  const alias = path.join(root, 'alias');
  fs.symlinkSync(main, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(repositoryKeyRoot(path.join(alias, 'gone'), process.platform), form(main));
  assert.equal(canonicalFolderKey(path.join(alias, 'gone'), process.platform), form(path.join(main, 'gone')));
  // A `.git` file larger than the read limit is malformed, also when its first bytes end in a gitdir line that names a
  // linked worktree.
  const padded = path.join(root, 'padded');
  fs.mkdirSync(padded);
  const line = 'gitdir: ../main/.git/worktrees/linked';
  fs.writeFileSync(path.join(padded, '.git'), `${'\n'.repeat(GIT_METADATA_BYTES - line.length)}${line}2\n`);
  assert.equal(repositoryKeyRoot(padded, process.platform), form(padded));
  // So is a `commondir` file larger than the limit.
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'long'), { recursive: true });
  fs.writeFileSync(
    path.join(main, '.git', 'worktrees', 'long', 'commondir'),
    `../..${' '.repeat(GIT_METADATA_BYTES)}\n`,
  );
  const long = path.join(root, 'long');
  fs.mkdirSync(long);
  fs.writeFileSync(path.join(long, '.git'), 'gitdir: ../main/.git/worktrees/long\n');
  assert.equal(repositoryKeyRoot(long, process.platform), form(long));
  // A `commondir` that is a folder is malformed.
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'folder', 'commondir'), { recursive: true });
  const folder = path.join(root, 'folder');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '.git'), 'gitdir: ../main/.git/worktrees/folder\n');
  assert.equal(repositoryKeyRoot(folder, process.platform), form(folder));
});

// Each platform has its own expectation for each path, so the result is the same on every host. A Windows path without a
// drive resolves against the drive of the host, so it appears only where its key form differs on every host.
test.each(['win32', 'darwin', 'linux'] as const)(
  'a key index path on %s is valid only in the form of its slot',
  (platform) => {
    // The path, its slot, and whether it is valid on Windows and on the other platforms.
    const cases: Array<[string, 'key' | 'written', boolean, boolean]> = [
      ['c:/work/main', 'key', true, false],
      ['C:/Work/Main', 'key', false, false],
      ['c:\\work\\main', 'key', false, false],
      ['//server/share/repo', 'key', true, false],
      ['/Work/Main', 'key', false, true],
      ['/Work/Main/', 'key', false, false],
      ['/Work/./Main', 'key', false, false],
      ['/Work\\Main', 'key', false, true],
      ['work/main', 'key', false, false],
      ['c:/work/main', 'written', true, false],
      ['c:/', 'written', true, false],
      ['C:/Work/Main', 'written', false, false],
      ['/work/main', 'written', true, true],
      ['/Work/Main', 'written', false, true],
      ['/Work/Main/', 'written', false, false],
      ['/Work\\Main', 'written', false, false],
      ['work/main', 'written', false, false],
    ];
    for (const [file, form, windows, other] of cases)
      assert.equal(validKeyPath(file, form, platform), platform === 'win32' ? windows : other, `${form} ${file}`);
  },
);
