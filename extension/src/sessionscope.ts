import * as path from 'node:path';
import {
  comparableKeyPath,
  holdsBareRepository,
  nodeRepositoryKeyFs,
  readGitMarker,
  writtenKeyPath,
  type RepositoryKeyFs,
} from './repositorykey';

// Answers whether a session that started in a folder belongs to a window. A folder belongs when it is a scope root or lies
// inside one as written, and no other Git repository lies between the folder and that root.
export interface SessionScope {
  (cwd: string): boolean;
  // Takes the answer of another process that holds the same roots: this exact folder belongs.
  accept(cwd: string): void;
}

interface SessionScopeMeasure {
  step<T>(part: 'folder' | 'roots', run: () => T): T;
  recordRoots(reads: number, ms: number): void;
}

// The common Git directory of the repository whose top folder is `folder`, in key form, or null when `folder` is not the top
// of a repository. A failed read of a linked worktree's own Git directory still gives the common directory, from its path.
function commonGitDirectory(folder: string, platform: NodeJS.Platform, files: RepositoryKeyFs): string | null {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const key = (file: string) => comparableKeyPath(files.realpath(file) ?? file, platform);
  const holdsHead = (directory: string) => files.kind(paths.join(directory, 'HEAD')) === 'file';
  const marker = readGitMarker(folder, platform, files);
  if (marker.kind === 'directory' && holdsHead(paths.join(folder, '.git'))) return key(paths.join(folder, '.git'));
  if (marker.kind === 'linked' && marker.common !== null) return key(marker.common);
  if (marker.kind === 'linked' || marker.kind === 'missing') {
    const holder = paths.dirname(marker.gitdir);
    const common = paths.dirname(holder);
    if (paths.basename(holder) === 'worktrees' && holdsHead(common)) return key(common);
    if (marker.kind === 'linked' && holdsHead(marker.gitdir)) return key(marker.gitdir);
  }
  // A `.git` folder that holds its own objects names the same directory as the folder around it does.
  return holdsBareRepository(folder, platform, files) ? key(folder) : null;
}

// The common Git directories that a scope root owns. Git finds the repository of a folder from its real path. The `.git` path
// of the root counts without a read, so a failed read of it excludes no worktree of the root's repository.
function rootGitDirectories(root: string, platform: NodeJS.Platform, files: RepositoryKeyFs): string[] {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const real = files.realpath(root) ?? root;
  const owned = [root, real].map((folder) => comparableKeyPath(paths.join(folder, '.git'), platform));
  for (let current = paths.resolve(real); ; current = paths.dirname(current)) {
    const common = commonGitDirectory(current, platform, files);
    if (common !== null) return [...owned, common];
    if (paths.dirname(current) === current) return owned;
  }
}

// Builds the membership test for one list of scope roots. It keeps the answer of every folder that it visits, so a repository
// that appears or goes later changes no answer. A new matcher reads the disk again.
export function sessionScopeMatcher(
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform,
  files: RepositoryKeyFs = nodeRepositoryKeyFs,
  measure?: SessionScopeMeasure,
): SessionScope {
  // A folder as `isInside` compares it, without a trailing slash. A volume root keeps its drive and loses its slash.
  const written = (folder: string) => writtenKeyPath(`${folder}/`, platform).replace(/\/+$/, '');
  const slashed = (folder: string) => folder.replace(/\\/g, '/').replace(/\/+$/, '');
  const bases = new Set(roots.map((root) => written(slashed(root))));
  const prefixes = [...bases].map((base) => `${base}/`);
  const contained = (folder: string) => bases.has(folder) || prefixes.some((prefix) => folder.startsWith(prefix));
  // One answer for each folder, by its written form. `forms` holds both forms of each text that a caller passed, so a repeated
  // text needs no normalization.
  const answers = new Map<string, boolean>();
  const forms = new Map<string, { folder: string; key: string }>();
  const formsOf = (cwd: string) => {
    let held = forms.get(cwd);
    if (!held) {
      const folder = slashed(cwd);
      forms.set(cwd, (held = { folder, key: written(folder) }));
    }
    return held;
  };
  const paths = platform === 'win32' ? path.win32 : path.posix;
  let owned: Set<string> | undefined;
  let nextRoot = 0;
  const owns = (common: string): boolean => {
    const directories = (owned ??= new Set(roots.map((root) => comparableKeyPath(paths.join(root, '.git'), platform))));
    if (!directories.has(common) && nextRoot < roots.length) {
      const read = () => {
        while (nextRoot < roots.length && !directories.has(common)) {
          for (const directory of rootGitDirectories(roots[nextRoot], platform, files)) directories.add(directory);
          nextRoot++;
        }
      };
      if (measure) {
        const before = nextRoot;
        measure.step('roots', () => {
          const started = performance.now();
          read();
          measure.recordRoots(nextRoot - before, Math.round(performance.now() - started));
        });
      } else read();
    } else measure?.recordRoots(0, 0);
    return directories.has(common);
  };
  // The walk keeps the letter case of the text for its reads. A contained folder reaches its root before the volume root.
  const walk = (folder: string): boolean => {
    const visited: string[] = [];
    let answer: boolean | undefined;
    while (answer === undefined) {
      const key = written(folder);
      answer = bases.has(key) ? true : answers.get(key);
      if (answer !== undefined) break;
      visited.push(key);
      const common = commonGitDirectory(folder, platform, files);
      if (common !== null) answer = owns(common);
      folder = slashed(folder.slice(0, folder.lastIndexOf('/')));
    }
    for (const key of visited) answers.set(key, answer);
    return answer;
  };
  // The texts that got a yes. A yes holds while the matcher lives. A no can turn into a yes through `accept`, so none is here.
  const belongs = new Set<string>();
  const decide = (cwd: string) => {
    const { folder, key } = formsOf(cwd);
    let answer = answers.get(key);
    if (answer === undefined) {
      answer =
        bases.has(key) || (contained(key) && (measure ? measure.step('folder', () => walk(folder)) : walk(folder)));
      answers.set(key, answer);
    }
    if (answer) belongs.add(cwd);
    return answer;
  };
  return Object.assign((cwd: string) => belongs.has(cwd) || decide(cwd), {
    accept(cwd: string) {
      const { key } = formsOf(cwd);
      if (answers.get(key) !== true && contained(key)) answers.set(key, true);
    },
  });
}

// Holds the matcher of one root list. Only a changed list replaces it, so each folder keeps one answer while the roots stand.
// An empty list, as while the roots load, replaces nothing.
export function heldSessionScope(
  build: (roots: readonly string[]) => SessionScope = sessionScopeMatcher,
): (roots: readonly string[]) => SessionScope {
  let held: { key: string; scope: SessionScope } | undefined;
  return (roots) => {
    if (!roots.length) return build(roots);
    const key = JSON.stringify(roots);
    if (held?.key !== key) held = { key, scope: build(roots) };
    return held.scope;
  };
}
