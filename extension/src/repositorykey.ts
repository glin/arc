import * as fs from 'node:fs';
import * as path from 'node:path';

// The filesystem reads of a key resolution. Each read follows links, as a stat does.
export interface RepositoryKeyFs {
  // The native real path, or null when the path is missing or cannot be resolved.
  realpath(file: string): string | null;
  // The kind of entry at a path, or null when the path is missing or cannot be read.
  kind(file: string): 'file' | 'directory' | 'other' | null;
  // The text of a file, or null when it cannot be read.
  read(file: string): string | null;
}
export const nodeRepositoryKeyFs: RepositoryKeyFs = {
  realpath(file) {
    try {
      return fs.realpathSync.native(file);
    } catch {
      return null;
    }
  },
  kind(file) {
    const stat = (() => {
      try {
        return fs.statSync(file, { throwIfNoEntry: false });
      } catch {
        return undefined;
      }
    })();
    return !stat ? null : stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other';
  },
  read(file) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
};

// The form in which keys compare: a resolved path with forward slashes. Windows folds letter case. Other platforms keep
// it. A Windows share keeps its `//server/share` prefix as one component.
export function comparableKeyPath(file: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? path.win32.resolve(file).replaceAll('\\', '/').toLowerCase() : path.posix.resolve(file);
}
// The native real path of a folder, or its lexical resolved path when the folder is gone.
function canonicalOf(folder: string, platform: NodeJS.Platform, files: RepositoryKeyFs): string {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const input = paths.resolve(folder);
  return files.realpath(input) ?? input;
}
// The working folder of a launch in key form.
export function canonicalFolderKey(
  folder: string,
  platform: NodeJS.Platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
): string {
  return comparableKeyPath(canonicalOf(folder, platform, files), platform);
}

// The repository that a folder belongs to, in key form. The nearest folder that holds `.git`, or that is a bare
// repository, decides it. A linked worktree gives its main checkout, and a bare common directory gives itself. A submodule
// or a separate Git directory without `commondir` gives the folder that holds `.git`. A gone main checkout, or a folder
// outside any repository, gives the folder itself.
export function repositoryKeyRoot(
  folder: string,
  platform: NodeJS.Platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
): string {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const canonical = canonicalOf(folder, platform, files);
  const key = (file: string) => comparableKeyPath(file, platform);
  for (let current = canonical; ; current = paths.dirname(current)) {
    const marker = paths.join(current, '.git');
    const kind = files.kind(marker);
    if (kind === 'directory') return key(current);
    if (kind === 'file') {
      const gitdir = /^gitdir:[ \t]*(\S(?:.*\S)?)[ \t]*$/m.exec(files.read(marker) ?? '')?.[1];
      if (!gitdir) return key(current);
      const linked = paths.resolve(current, gitdir);
      if (files.kind(linked) !== 'directory') return key(canonical);
      const common = files.read(paths.join(linked, 'commondir'))?.trim();
      if (!common) return key(current);
      const resolved = paths.resolve(linked, common);
      const root = files.realpath(paths.basename(resolved) === '.git' ? paths.dirname(resolved) : resolved);
      return key(root ?? canonical);
    }
    if (
      files.kind(paths.join(current, 'HEAD')) === 'file' &&
      files.kind(paths.join(current, 'objects')) === 'directory' &&
      files.kind(paths.join(current, 'refs')) === 'directory'
    )
      return key(current);
    if (paths.dirname(current) === current) return key(canonical);
  }
}

// True when `inner` is `outer` or lies inside it, by whole path components. Both are in key form.
function within(inner: string, outer: string): boolean {
  return inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);
}
// The paths that a window's scope compares: the repository key and the folder of each repository root, in key form.
export function repositoryScopeKeys(
  roots: readonly string[],
  platform: NodeJS.Platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
): string[] {
  return [
    ...new Set(
      roots.flatMap((root) => [repositoryKeyRoot(root, platform, files), canonicalFolderKey(root, platform, files)]),
    ),
  ];
}
// True when one of the paths of a launch equals, lies inside or contains a path of the scope.
export function relatesToScope(launch: readonly string[], scope: readonly string[]): boolean {
  return launch.some((file) => scope.some((root) => within(file, root) || within(root, file)));
}
