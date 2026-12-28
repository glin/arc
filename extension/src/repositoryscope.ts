import type { GitRunner } from './gitcommits';
import { realpathSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isInside, normalizeFsPath } from './transcript';

const WORKTREE_LIST_ARGS = ['worktree', 'list', '--porcelain', '-z'];

export const REPOSITORY_SCOPE_REFRESH_MS = 15 * 1000;

// How long a Git answer that removes roots waits for a second answer to confirm the removal.
export const REPOSITORY_SCOPE_CONFIRM_MS = 5 * 1000;

// How many times in a row a held removal asks Git again soon after a failed read. After that it waits for the regular interval.
export const REPOSITORY_SCOPE_FAILED_RECHECKS = 3;

// How long a scope read waits for the physical path of one open folder. The time runs from the request for that path, including its
// wait for a free place. A path that arrives later enters the scope at the next read.
export const REPOSITORY_SCOPE_RESOLVE_MS = 2 * 1000;

// How many physical paths one scope reads at once. Each running read holds a thread of the pool that the extension host shares, which
// has four threads by default, so folders that never answer hold at most two of them. While they do, the other folders wait.
export const REPOSITORY_SCOPE_RESOLVE_LIMIT = 2;

export type FolderResolver = (folder: string) => Promise<string>;

// The physical path of a folder: links, junctions and substituted drives followed, in the letter case that the disk stores. The
// asynchronous form is native, and it keeps a slow drive off the calling thread.
export const physicalFolder: FolderResolver = (folder) => realpath(folder);

// Waits for work at most REPOSITORY_SCOPE_RESOLVE_MS, and answers whether it ended in that time. The work continues after that.
async function endsInTime(work: Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), REPOSITORY_SCOPE_RESOLVE_MS);
  });
  return Promise.race([work.then(() => true), deadline]).finally(() => clearTimeout(timer));
}

// A folder as written, and its physical path when the two compare as different folders.
function spellings(folder: string, physical: string | undefined): string[] {
  return physical && rootKey(physical) !== rootKey(folder) ? [folder, physical] : [folder];
}

// What the scope did with one Git answer. An answer that removes roots is held for confirmation. A later answer confirms the held
// roots that it also removes, and holds the roots that it newly removes. A later answer that lists held roots again discards their
// removal. The answer that ends the quick rechecks after failed reads records that the removal stays held.
export type RepositoryScopeDecisionKind =
  | 'accepted'
  | 'held for confirmation'
  | 'confirmed'
  | 'discarded'
  | 'held after failed reads';

export interface RepositoryScopeDecision {
  decision: RepositoryScopeDecisionKind;
  // The roots the scope published before the answer.
  previous: string[];
  // The roots the answer lists, including each open folder as written and its physical path. Both stay. A registered root
  // nested inside another root is left out.
  answered: string[];
  // The roots the scope publishes after the answer.
  applied: string[];
  // The roots of a held removal that a folder whose Git read succeeded lists again, including those of an answer that confirms only
  // part of it.
  restored: string[];
  // The combined length of the Git output for every open folder, and the number of folders whose Git read failed.
  stdoutLength: number;
  failed: number;
}

export function scopedLaunchCwd(
  requested: string | undefined,
  folders: string[],
  roots: string[],
  filesystem = {
    realpath: (file: string) => realpathSync(file),
    directory: (file: string) => statSync(file).isDirectory(),
  },
): string {
  if (requested === undefined) return folders[0];
  const cwd = filesystem.realpath(resolve(requested));
  const inScope = roots.some((root) => {
    try {
      return isInside(cwd, [filesystem.realpath(root)]);
    } catch {
      return false;
    }
  });
  if (!filesystem.directory(cwd) || !inScope)
    throw new Error('The requested folder is outside this window’s open project and registered worktrees.');
  return cwd;
}

// What a change of the scope is. `linked worktrees` means that the change only adds registered worktrees of a
// repository that an open folder already listed. Every other change, and each change that Git does not prove to be one,
// is `other`.
export type RepositoryScopeChange = 'linked worktrees' | 'other';

export interface RepositoryScopeSnapshot {
  ready: boolean;
  revision: number;
  roots: string[];
  // The open folders as VS Code spells them, and the physical path of each one that differs. Registered worktrees stay out.
  openFolders: string[];
}

export function parseWorktreeRoots(stdout: string | null): string[] {
  if (stdout === null) {
    return [];
  }
  return stdout
    .split('\0')
    .filter((field) => field.startsWith('worktree '))
    .map((field) => field.slice('worktree '.length))
    .filter(Boolean);
}

function uniqueRoots(roots: Iterable<string>): string[] {
  const found = new Map<string, string>();
  for (const root of roots) {
    const key = rootKey(root);
    if (key && !found.has(key)) {
      found.set(key, root);
    }
  }
  return [...found.values()].sort((a, b) => normalizeFsPath(a).localeCompare(normalizeFsPath(b)));
}

function rootKey(root: string): string {
  const normalized = normalizeFsPath(root);
  return normalized.length > 1 ? normalized.replace(/\/$/, '') : normalized;
}

// Drops each registered root that lies strictly inside another root of the list. The session scope admits a nested worktree of a
// root's repository without a root of its own, so such a worktree adds no session and must not move the scope. The open folders
// always stay in both spellings. A link can lead to another target inside the same enclosing root, and each holder of a session
// scope reads the disk again only for a changed root list. Containment runs only from a root toward its ancestors, so an open
// subfolder keeps its enclosing repository root.
function withoutNestedRoots(roots: string[], openFolders: string[]): string[] {
  const open = new Set(openFolders.map(rootKey));
  return roots.filter(
    (root) =>
      open.has(rootKey(root)) || !roots.some((other) => rootKey(other) !== rootKey(root) && isInside(root, [other])),
  );
}

function rootsEqual(left: string[], right: string[]): boolean {
  return (
    left.length === right.length && left.every((root, index) => normalizeFsPath(root) === normalizeFsPath(right[index]))
  );
}

// Opening folders identify checkouts independently of later shell destinations.
export function startingWorktree(
  cwd: string | undefined,
  defaultFolder: string | undefined,
  checkouts: readonly string[],
): { name: string; path: string } | undefined {
  const owner = (folder: string | undefined) =>
    folder
      ? checkouts.reduce<string | undefined>(
          (best, root) =>
            isInside(folder, [root]) && (!best || rootKey(root).length > rootKey(best).length) ? root : best,
          undefined,
        )
      : undefined;
  const opening = owner(cwd);
  const home = owner(defaultFolder);
  if (!opening || !home || rootKey(opening) === rootKey(home)) return undefined;
  const separators = process.platform === 'win32' ? /[\\/]+/ : /\/+/;
  const name = opening.split(separators).filter(Boolean).pop() || opening;
  return { name, path: opening };
}

// Resolves the registered worktrees of the repositories containing the open folders.
// Listing stays synchronous: it uses the last successful answer for each folder while Git
// refreshes in the background. Each folder keeps its raw Git answer, and the published roots leave out a registered worktree nested
// inside another root. A failed read retains that folder's prior roots, because a
// temporary Git failure must not remove sessions or reader state from the panel. After the first
// answer, an answer that removes a root keeps it until a second answer also removes it, because Git
// can briefly list fewer worktrees than the repository has. An answer that adds roots applies at once.
// The physical path of each open folder joins the roots beside the folder as VS Code spells it, because agents record the physical
// path. A failed resolution retains the prior physical path.
export class RepositoryScope {
  private folderKey: string | null = null;
  private folders: string[] = [];
  // The open folders in both spellings, as the last answer applied them.
  private open: string[] = [];
  private physicalByFolder = new Map<string, string>();
  // The wait for each folder whose physical path is requested and not yet answered. A folder has one request at a time.
  private resolutions = new Map<string, Promise<void>>();
  // The folders whose last request passed its deadline. A read does not wait for them until one of their requests ends in time.
  private late = new Set<string>();
  // The number of running resolver calls, and the requests that wait for one of them to end.
  private resolving = 0;
  private queued: (() => void)[] = [];
  private roots: string[] = [];
  // The roots before nested ones are left out. Removal confirmation compares each answer with these, so a nested root that a removed
  // ancestor hid still needs two answers that omit it.
  private retained: string[] = [];
  private rootsByFolder = new Map<string, string[]>();
  private checkoutsByFolder = new Map<string, string[]>();
  private checkouts: string[] = [];
  private ready = false;
  private revision = 0;
  private generation = 0;
  private checking = false;
  private checkedAt = Number.NEGATIVE_INFINITY;
  private disposed = false;
  // The root keys of a removal that waits for a second answer, and the timer that asks for it.
  private pendingRemoval: Set<string> | null = null;
  private recheck: ReturnType<typeof setTimeout> | null = null;
  // The rechecks in a row that followed a failed read while a removal was held.
  private failedRechecks = 0;

  constructor(
    private readonly runner: GitRunner,
    private readonly onChanged: (change: RepositoryScopeChange) => void,
    private readonly now: () => number = Date.now,
    private readonly report: (decision: RepositoryScopeDecision) => void = () => {},
    private readonly onCheckoutsChanged: () => void = () => {},
    private readonly resolver: FolderResolver = async (folder) => folder,
  ) {}

  // A folder as written, and the physical path that the scope holds for it when it is an open folder. This reads no files.
  folderSpellings(folder: string): string[] {
    return spellings(folder, this.physicalByFolder.get(rootKey(folder)));
  }

  checkoutSnapshot(): readonly string[] {
    return this.checkouts;
  }

  snapshot(folders: string[]): RepositoryScopeSnapshot {
    const nextFolders = uniqueRoots(folders);
    const nextFolderKeys = new Set(nextFolders.map(rootKey));
    const nextKey = [...nextFolderKeys].join('\0');
    if (nextKey !== this.folderKey) {
      this.folderKey = nextKey;
      this.folders = nextFolders;
      this.open = nextFolders;
      this.roots = nextFolders;
      this.retained = nextFolders;
      this.checkouts = [];
      for (const key of this.checkoutsByFolder.keys()) {
        if (!nextFolderKeys.has(key)) this.checkoutsByFolder.delete(key);
      }
      for (const key of this.physicalByFolder.keys()) {
        if (!nextFolderKeys.has(key)) this.physicalByFolder.delete(key);
      }
      for (const key of this.late) {
        if (!nextFolderKeys.has(key)) this.late.delete(key);
      }
      for (const key of this.rootsByFolder.keys()) {
        if (!nextFolderKeys.has(key)) {
          this.rootsByFolder.delete(key);
        }
      }
      this.ready = nextFolders.length === 0;
      this.checking = false;
      this.checkedAt = Number.NEGATIVE_INFINITY;
      this.generation++;
      this.clearPendingRemoval();
    }
    if (
      !this.disposed &&
      !this.checking &&
      (!this.ready || this.now() - this.checkedAt >= REPOSITORY_SCOPE_REFRESH_MS)
    ) {
      this.startRefresh();
    }
    return { ready: this.ready, revision: this.revision, roots: [...this.roots], openFolders: [...this.open] };
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.clearPendingRemoval();
  }

  private clearPendingRemoval(): void {
    this.pendingRemoval = null;
    this.failedRechecks = 0;
    if (this.recheck !== null) clearTimeout(this.recheck);
    this.recheck = null;
  }

  // Asks Git again soon, so a held removal waits seconds rather than the full refresh interval.
  private scheduleRecheck(): void {
    if (this.recheck !== null) clearTimeout(this.recheck);
    const generation = this.generation;
    this.recheck = setTimeout(() => {
      this.recheck = null;
      if (!this.disposed && generation === this.generation && !this.checking) this.startRefresh();
    }, REPOSITORY_SCOPE_CONFIRM_MS);
  }

  // Requests the physical path of each folder that has no request running. Waits for the folders that are not late, each until its
  // deadline.
  private async resolveFolders(folders: string[]): Promise<void> {
    await Promise.all(
      folders.flatMap((folder) => {
        const key = rootKey(folder);
        let wait = this.resolutions.get(key);
        if (!wait) {
          const request = this.resolveFolder(folder, key).finally(() => this.resolutions.delete(key));
          wait = endsInTime(request).then((inTime) => {
            if (inTime) this.late.delete(key);
            else this.late.add(key);
          });
          this.resolutions.set(key, wait);
        }
        return this.late.has(key) ? [] : [wait];
      }),
    );
  }

  private async resolveFolder(folder: string, key: string): Promise<void> {
    if (this.resolving < REPOSITORY_SCOPE_RESOLVE_LIMIT) this.resolving++;
    else await new Promise<void>((start) => this.queued.push(start));
    const isOpen = () => !this.disposed && this.folders.some((open) => rootKey(open) === key);
    if (isOpen()) {
      const physical = await this.resolver(folder).catch(() => null);
      if (physical && isOpen()) this.physicalByFolder.set(key, physical);
    }
    // The next request takes over the place of this one.
    const next = this.queued.shift();
    if (next) next();
    else this.resolving--;
  }

  private startRefresh(): void {
    const generation = this.generation;
    const folders = [...this.folders];
    if (folders.length === 0) {
      return;
    }
    this.checking = true;
    this.checkedAt = this.now();
    const resolved = this.resolveFolders(folders);
    void Promise.all(
      folders.map(async (folder) => {
        const stdout = await this.runner.run(folder, [...WORKTREE_LIST_ARGS]).catch(() => null);
        await resolved;
        return { folder, stdout };
      }),
    ).then(
      (answers) => {
        if (this.disposed || generation !== this.generation) {
          return;
        }
        const priorReady = this.ready;
        const candidate = new Map(this.rootsByFolder);
        for (const answer of answers) {
          if (answer.stdout === null) {
            continue;
          }
          candidate.set(rootKey(answer.folder), uniqueRoots([answer.folder, ...parseWorktreeRoots(answer.stdout)]));
        }
        const failedKeys = new Set(
          answers.filter((answer) => answer.stdout === null).map((answer) => rootKey(answer.folder)),
        );
        const failed = failedKeys.size;
        const previous = this.retained;
        const previousPublished = this.roots;
        // The written folders come first, so a physical path never replaces the spelling of another open folder.
        const open = uniqueRoots([
          ...folders,
          ...folders.flatMap((folder) => spellings(folder, this.physicalByFolder.get(rootKey(folder)))),
        ]);
        const answered = uniqueRoots([...open, ...[...candidate.values()].flat()]);
        const published = withoutNestedRoots(answered, open);
        const answeredKeys = new Set(answered.map(rootKey));
        // The roots that a folder whose Git read succeeded lists in this answer. A failed folder contributes only its stored roots.
        const listedKeys = new Set(
          [...open, ...[...candidate].flatMap(([key, roots]) => (failedKeys.has(key) ? [] : roots))].map(rootKey),
        );
        const removed = previous.filter((root) => !answeredKeys.has(rootKey(root)));
        const pending = this.pendingRemoval;
        const isHeld = (root: string) => pending?.has(rootKey(root)) ?? false;
        let decision: RepositoryScopeDecisionKind | null = null;
        // The held roots that an answering folder lists again, and the held roots that only a failed folder still stores. A failed
        // read can neither confirm nor discard the held roots of its own folder, so those stay held.
        const restored = priorReady ? previous.filter((root) => isHeld(root) && listedKeys.has(rootKey(root))) : [];
        const unverified = priorReady
          ? previous.filter((root) => isHeld(root) && !listedKeys.has(rootKey(root)) && answeredKeys.has(rootKey(root)))
          : [];
        let next = answered;
        if (!priorReady) {
          decision = 'accepted';
        } else {
          // Two answers must agree on each removed root. The answer confirms the held roots it also removes, and holds the roots it
          // newly removes until the next answer.
          const fresh = removed.filter((root) => !isHeld(root));
          if (removed.length > 0) {
            decision = fresh.length < removed.length ? 'confirmed' : 'held for confirmation';
          } else if (restored.length > 0) {
            decision = 'discarded';
          } else if (!rootsEqual(published, previousPublished)) {
            decision = 'accepted';
          }
          if (fresh.length > 0 || unverified.length === 0) {
            this.clearPendingRemoval();
          }
          if (fresh.length > 0 || unverified.length > 0) {
            this.pendingRemoval = new Set([...fresh, ...unverified].map(rootKey));
            next = uniqueRoots([...answered, ...fresh]);
            if (fresh.length > 0) {
              this.scheduleRecheck();
            } else if (this.failedRechecks < REPOSITORY_SCOPE_FAILED_RECHECKS) {
              // A failed read keeps part of the removal held. The scope asks again soon a few times, then waits for the regular
              // interval.
              this.failedRechecks++;
              this.scheduleRecheck();
            } else {
              if (this.recheck !== null) clearTimeout(this.recheck);
              this.recheck = null;
              if (this.failedRechecks === REPOSITORY_SCOPE_FAILED_RECHECKS) {
                this.failedRechecks++;
                decision ??= 'held after failed reads';
              }
            }
          }
        }
        // Only the published roots leave out nested ones.
        const publishedNext = withoutNestedRoots(next, open);
        // This reads the stored answer of each folder and the open folders, so it runs before the new answer replaces
        // them.
        const change: RepositoryScopeChange =
          priorReady &&
          rootsEqual(open, this.open) &&
          removed.length === 0 &&
          this.pendingRemoval === null &&
          this.addsLinkedWorktrees(previousPublished, publishedNext, answers)
            ? 'linked worktrees'
            : 'other';
        // A held removal keeps each folder's prior held roots beside its new answer, so a later failed read cannot confirm it.
        const held = this.pendingRemoval;
        for (const [key, roots] of candidate) {
          const prior = this.rootsByFolder.get(key) ?? [];
          this.rootsByFolder.set(
            key,
            held ? uniqueRoots([...roots, ...prior.filter((root) => held.has(rootKey(root)))]) : roots,
          );
        }
        for (const answer of answers) {
          if (answer.stdout === null) continue;
          const key = rootKey(answer.folder);
          const prior = this.checkoutsByFolder.get(key) ?? [];
          this.checkoutsByFolder.set(
            key,
            uniqueRoots([...parseWorktreeRoots(answer.stdout), ...prior.filter((root) => held?.has(rootKey(root)))]),
          );
        }
        const checkouts = uniqueRoots([...this.checkoutsByFolder.values()].flat());
        const identitiesMoved = !rootsEqual(checkouts, this.checkouts);
        this.checkouts = checkouts;
        // Removal confirmation and failed-read retention above read the raw answers and the retained roots.
        this.retained = next;
        const moved = !rootsEqual(publishedNext, previousPublished) || !rootsEqual(open, this.open);
        this.open = open;
        this.ready = true;
        this.checking = false;
        if (moved) {
          this.roots = publishedNext;
          this.revision++;
        }
        // A removal that names only nested roots keeps its hold and recheck, but it records no decision unless the published roots move.
        const publishedKeys = new Set(previousPublished.map(rootKey));
        const nestedRemovalOnly =
          (decision === 'held for confirmation' || decision === 'confirmed') &&
          !moved &&
          !removed.some((root) => publishedKeys.has(rootKey(root)));
        if (decision && !nestedRemovalOnly) {
          this.report({
            decision,
            previous: [...previousPublished],
            answered: published,
            applied: [...this.roots],
            restored,
            stdoutLength: answers.reduce((length, answer) => length + (answer.stdout?.length ?? 0), 0),
            failed,
          });
        }
        if (!priorReady || moved) {
          this.onChanged(change);
        } else if (identitiesMoved) {
          this.onCheckoutsChanged();
        }
      },
      () => {
        if (this.disposed || generation !== this.generation) {
          return;
        }
        this.ready = true;
        this.checking = false;
        this.onChanged('other');
      },
    );
  }

  // Whether the next roots keep every previous root and add only linked worktrees. Git lists the main checkout first.
  // Each new root must follow the first entry of an answer. The stored list of the same folder must hold that first
  // entry.
  private addsLinkedWorktrees(
    previous: readonly string[],
    next: readonly string[],
    answers: readonly { folder: string; stdout: string | null }[],
  ): boolean {
    const before = new Set(previous.map(rootKey));
    const after = new Set(next.map(rootKey));
    if (after.size === before.size || [...before].some((root) => !after.has(root))) return false;
    const linked = new Set<string>();
    for (const { folder, stdout } of answers) {
      const [main, ...others] = parseWorktreeRoots(stdout).map(rootKey);
      const stored = this.checkoutsByFolder.get(rootKey(folder));
      if (main !== undefined && stored?.some((root) => rootKey(root) === main))
        for (const root of others) linked.add(root);
    }
    return [...after].every((root) => before.has(root) || linked.has(root));
  }
}
