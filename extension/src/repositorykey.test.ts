import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'vitest';
import { tempDir } from './temproot';
import {
  canonicalFolderKey,
  relatesToScope,
  repositoryKeyRoot,
  repositoryScopeKeys,
  type RepositoryKeyFs,
} from './repositorykey';

type Platform = 'win32' | 'darwin' | 'linux';
// A filesystem of one platform in memory. A string is a file and null is a folder. Each ancestor of an entry is a folder.
// A link maps a path and everything under it to its target. Windows lookups ignore letter case and answer with the stored
// case. Other platforms match case exactly. Every path that a read reaches is recorded.
function simulated(
  platform: Platform,
  entries: Record<string, string | null>,
  links: Record<string, string> = {},
): RepositoryKeyFs & { reached: string[] } {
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
  const reached: string[] = [];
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
    realpath: (file) => resolve(file)?.stored ?? null,
    kind: (file) => {
      const node = resolve(file);
      return !node ? null : node.text === null ? 'directory' : 'file';
    },
    read: (file) => resolve(file)?.text ?? null,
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
    },
    { [at('Alias')]: at('Main') },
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
  const cases: Array<[string, string, string]> = [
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
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const folded = (file: string) => (platform === 'win32' ? file.toLowerCase() : file);
  // A read reaches the fixture, or an entry of a folder above it while the walk looks for a repository.
  const base = folded(root);
  const above = (folder: string) => base.startsWith(folder.endsWith(paths.sep) ? folder : folder + paths.sep);
  for (const file of files.reached) {
    const reached = folded(paths.resolve(file));
    assert.ok(
      reached === base || reached.startsWith(base + paths.sep) || above(paths.dirname(reached)),
      `the key read ${file}, outside the fixture`,
    );
  }
});

test.each(['win32', 'darwin', 'linux'] as const)(
  'a window scope on %s holds the launches of its repositories and folders',
  (platform) => {
    const { at, files } = layout(platform);
    const launch = (...parts: string[]) => [
      repositoryKeyRoot(at(...parts), platform, files),
      canonicalFolderKey(at(...parts), platform, files),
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
    assert.ok(!relatesToScope([repositoryKeyRoot(at('Holder', 'Wt'), platform, files)], holder));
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
});
