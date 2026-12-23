import * as fs from 'node:fs';
import * as path from 'node:path';

// The largest `.git` file or `commondir` file that a key resolution reads. A larger one is malformed.
export const GIT_METADATA_BYTES = 4096;

// The filesystem reads of a key resolution. Each read follows links, as a stat does.
export interface RepositoryKeyFs {
  // The native real path, or null when the path is missing or cannot be resolved.
  realpath(file: string): string | null;
  // The kind of entry at a path, or null when the path is missing or cannot be read. Only a regular file is a `file`.
  kind(file: string): 'file' | 'directory' | 'other' | null;
  // The text of a regular file of at most `GIT_METADATA_BYTES`, or null when the path is not a regular file, is larger or
  // cannot be read.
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
    let fd: number | undefined;
    try {
      // A FIFO opened without a writer never blocks the open, and the stat of the descriptor refuses it.
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > GIT_METADATA_BYTES) return null;
      // One byte past the bound shows a file that grew after the stat.
      const buffer = Buffer.alloc(GIT_METADATA_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
        if (!count) break;
        length += count;
      }
      return length > GIT_METADATA_BYTES ? null : buffer.subarray(0, length).toString('utf8');
    } catch {
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  },
};

// The form in which keys compare: a resolved path with forward slashes. Windows folds letter case. Other platforms keep
// it. A Windows share keeps its `//server/share` prefix as one component.
export function comparableKeyPath(file: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? path.win32.resolve(file).replaceAll('\\', '/').toLowerCase() : path.posix.resolve(file);
}
// A folder as written, in the form in which `normalizeFsPath` in `transcript.ts` spells it on `platform` and `isInside`
// compares it: forward slashes, letter case folded for a drive path or on Windows, and no trailing slash after a name.
export function writtenKeyPath(file: string, platform: NodeJS.Platform): string {
  const unified = file.replace(/\\/g, '/');
  const drive = /^([a-zA-Z]):\//.exec(unified);
  const cased = drive || platform === 'win32' ? unified.toLowerCase() : unified;
  return /^(?:[a-z]:)?\/+$/.test(cased) ? cased : cased.replace(/\/+$/, '');
}
// True when a path of the key index is absolute and in the form that `form` gives it.
export function validKeyPath(file: string, form: 'key' | 'written', platform: NodeJS.Platform): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (!paths.isAbsolute(file)) return false;
  return file === (form === 'key' ? comparableKeyPath(file, platform) : writtenKeyPath(file, platform));
}
// The native real path of a folder. A folder that is gone gives the real path of the nearest folder above it that resolves,
// with the rest of its path appended. Null when no folder below the volume root resolves, as for an offline drive or share.
// Null also when the nearest path above that resolves is not a directory, such as a regular file or a link to one.
function canonicalOf(folder: string, platform: NodeJS.Platform, files: RepositoryKeyFs): string | null {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const rest: string[] = [];
  for (let current = paths.resolve(folder); paths.dirname(current) !== current; current = paths.dirname(current)) {
    const real = files.realpath(current);
    if (real !== null) return rest.length && files.kind(real) !== 'directory' ? null : paths.join(real, ...rest);
    rest.unshift(paths.basename(current));
  }
  return null;
}
// What the `.git` entry of a folder names. `none` means that the folder holds no `.git` entry. `malformed` is an entry that is
// neither a directory nor a readable file with a `gitdir` line. `missing` names a path that is not a directory, and `gitdir`
// is that path. `linked` names a Git directory by its real path, and `common` is the path that its `commondir` file names, or
// null when that file is missing, empty or unreadable.
export type GitMarker =
  | { kind: 'none' | 'directory' | 'malformed' }
  | { kind: 'missing'; gitdir: string }
  | { kind: 'linked'; gitdir: string; common: string | null };
export function readGitMarker(folder: string, platform: NodeJS.Platform, files: RepositoryKeyFs): GitMarker {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const marker = paths.join(folder, '.git');
  const kind = files.kind(marker);
  if (kind === null) return { kind: 'none' };
  if (kind === 'directory') return { kind: 'directory' };
  const text = kind === 'file' ? files.read(marker) : null;
  const named = /^gitdir:[ \t]*(\S(?:.*\S)?)[ \t]*$/m.exec(text ?? '')?.[1];
  if (!named) return { kind: 'malformed' };
  const gitdir = paths.resolve(folder, named);
  // The relative `commondir` text applies to the real Git directory, not to a link that names it.
  const real = files.realpath(gitdir);
  if (real === null || files.kind(real) !== 'directory') return { kind: 'missing', gitdir };
  const commondir = paths.join(real, 'commondir');
  const common = files.kind(commondir) === 'file' ? files.read(commondir)?.trim() : undefined;
  return { kind: 'linked', gitdir: real, common: common ? paths.resolve(real, common) : null };
}
// True when a folder holds the entries of a Git directory with its own objects, as a bare repository does.
export function holdsBareRepository(folder: string, platform: NodeJS.Platform, files: RepositoryKeyFs): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  return (
    files.kind(paths.join(folder, 'HEAD')) === 'file' &&
    files.kind(paths.join(folder, 'objects')) === 'directory' &&
    files.kind(paths.join(folder, 'refs')) === 'directory'
  );
}
// The repository of a canonical folder, in key form. See `repositoryKeyRoot`.
function repositoryOf(canonical: string, platform: NodeJS.Platform, files: RepositoryKeyFs): string {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const key = (file: string) => comparableKeyPath(file, platform);
  for (let current = canonical; ; current = paths.dirname(current)) {
    const marker = readGitMarker(current, platform, files);
    if (marker.kind === 'missing') return key(canonical);
    if (marker.kind === 'linked' && marker.common !== null) {
      const common = marker.common;
      const root = files.realpath(paths.basename(common) === '.git' ? paths.dirname(common) : common);
      return key(root ?? canonical);
    }
    if (marker.kind !== 'none' || holdsBareRepository(current, platform, files)) return key(current);
    if (paths.dirname(current) === current) return key(canonical);
  }
}

// The paths that compare a working folder with a window's scope: the repository key root and the real path of the
// folder in key form, and the folder as written in the form of `writtenKeyPath`.
export interface FolderKeys {
  repository: string;
  folder: string;
  written: string;
}
// The keys of a working folder, with one real path of the folder. Null when the folder and every folder above it below the
// volume root fail to resolve, or when the nearest path above a gone folder that resolves is not a directory.
export function folderKeys(
  folder: string,
  platform: NodeJS.Platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
): FolderKeys | null {
  const canonical = canonicalOf(folder, platform, files);
  if (canonical === null) return null;
  return {
    repository: repositoryOf(canonical, platform, files),
    folder: comparableKeyPath(canonical, platform),
    written: writtenKeyPath(folder, platform),
  };
}
// The working folder of a launch in key form, or null when it does not resolve.
export function canonicalFolderKey(
  folder: string,
  platform: NodeJS.Platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
): string | null {
  const canonical = canonicalOf(folder, platform, files);
  return canonical === null ? null : comparableKeyPath(canonical, platform);
}

// The repository that a folder belongs to, in key form, or null when the folder does not resolve. The walk starts at the
// folder itself, or at the nearest directory above it that resolves with the rest of the path appended. The nearest folder
// that holds `.git`, or that is a bare repository, decides it. A linked worktree gives its main checkout, and a bare
// common directory gives itself. A submodule or a separate Git directory without `commondir` gives the folder that holds
// `.git`, and so does a malformed `.git` entry or `commondir` file. A gone main checkout, or a folder outside any repository, gives the folder
// itself.
export function repositoryKeyRoot(
  folder: string,
  platform: NodeJS.Platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
): string | null {
  const canonical = canonicalOf(folder, platform, files);
  return canonical === null ? null : repositoryOf(canonical, platform, files);
}

// True when `inner` is `outer` or lies inside it, by whole path components. Both are in one form.
function within(inner: string, outer: string): boolean {
  return inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);
}
// The paths that a window's scope compares: the repository key root, the real path and the written form of each repository
// root. A root that does not resolve gives its written form and its resolved path in key form.
export function repositoryScopeKeys(
  roots: readonly string[],
  platform: NodeJS.Platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
): string[] {
  return [
    ...new Set(
      roots.flatMap((root) => {
        const keys = folderKeys(root, platform, files);
        return keys
          ? [keys.repository, keys.folder, keys.written]
          : [comparableKeyPath(root, platform), writtenKeyPath(root, platform)];
      }),
    ),
  ];
}
// True when one of the paths of a launch equals, lies inside or contains a path of the scope.
export function relatesToScope(launch: readonly string[], scope: readonly string[]): boolean {
  return launch.some((file) => scope.some((root) => within(file, root) || within(root, file)));
}
