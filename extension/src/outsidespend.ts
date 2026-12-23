import { compressedPairKey } from './compressedstore';
import { normalizeWorkspace, subagentOwner } from './projectspend';

// The session that a spend record belongs to, by the canonical path of its transcript. A Claude subagent names the
// session that holds its transcript.
const sessionOf = (file: string): string => subagentOwner(file) ?? file;

// The recorded folder of a transcript. The file is a path as a walk lists it, and it can name a compressed rollout.
export type SpendOpening = readonly [file: string, cwd: string | null | undefined];

// Holds the sessions with saved spend that belong to another repository inside the window's folders. Project cost leaves
// them out, and their records stay in the ledger while they hold a daily figure. A session is out only while a recorded
// folder shows it, so a session with an unknown folder counts. The folder of each such session stays here after its transcript and its opening are gone. The
// ledger saves the folders and not the answer, because a repository that goes returns its sessions to the folder above it.
export class OutsideSpend {
  private held = new Map<string, string>();
  private out: ReadonlySet<string> = new Set();
  private readonly leaving = new Map<string, string>();
  // A walk repeats every listed path, so each path resolves its directory and builds its key once.
  private readonly directories = new Map<string, string>();
  private keys = new Map<string, string>();
  private selected?: { files: readonly { file: string }[]; revision: number; kept: readonly { file: string }[] };

  // The folder of each session, for the saved ledger.
  get folders(): ReadonlyMap<string, string> {
    return this.held;
  }

  // Takes the folders of a saved ledger. Each session is out until an update tests its folder.
  restore(folders: ReadonlyMap<string, string>): void {
    this.held = new Map(folders);
    this.out = new Set(folders.keys());
    this.selected = undefined;
  }

  // Keeps the folder of an opening that the host drops. The next update takes it when the session has a record.
  keep(file: string, cwd: string): void {
    this.leaving.set(this.keyOf(file), cwd);
  }

  // Tests each session that has a record in `records` against `outside`, which answers whether a folder belongs to another
  // repository. A held opening replaces the kept folder of its session. A later opening of one session wins. `folders` is
  // true when the saved list is out of date, and `sessions` is true when the figures are.
  update(
    records: Iterable<{ file: string }>,
    openings: Iterable<SpendOpening>,
    outside: (cwd: string) => boolean,
  ): { folders: boolean; sessions: boolean } {
    const answers = new Map<string, boolean>();
    const isOut = (cwd: string) => {
      let answer = answers.get(cwd);
      if (answer === undefined) answers.set(cwd, (answer = outside(cwd)));
      return answer;
    };
    const recorded = new Set<string>();
    for (const { file } of records) recorded.add(sessionOf(file));
    const held = new Map<string, string>();
    for (const folders of [this.held, this.leaving])
      for (const [key, cwd] of folders) if (recorded.has(key)) held.set(key, cwd);
    this.leaving.clear();
    const keys = new Map<string, string>();
    for (const [file, cwd] of openings) {
      if (!cwd) continue;
      const answer = isOut(cwd);
      // An opening inside the scope matters only to a session that has a kept folder.
      if (!answer && !held.size) continue;
      let key = this.keys.get(file);
      if (key === undefined) {
        // A path that names a record as written needs no resolve.
        const written = normalizeWorkspace(file.replace(/\.zst$/, ''));
        key = recorded.has(written) ? written : this.keyOf(file);
      }
      keys.set(file, key);
      if (!answer) held.delete(key);
      else if (recorded.has(key)) held.set(key, cwd);
    }
    this.keys = keys;
    const out = new Set<string>();
    for (const [key, cwd] of held) if (isOut(cwd)) out.add(key);
    const folders = held.size !== this.held.size || [...held].some(([key, cwd]) => this.held.get(key) !== cwd);
    const sessions = out.size !== this.out.size || [...out].some((key) => !this.out.has(key));
    this.held = held;
    this.out = out;
    if (sessions) this.selected = undefined;
    return { folders, sessions };
  }

  // Whether the session of a record is out. `file` is the canonical path of the record or the pair key of a rollout.
  has(file: string): boolean {
    return this.out.size > 0 && this.out.has(sessionOf(file));
  }

  // The records that Project cost counts. `revision` moves with each change of a record in `files`.
  select<Item extends { file: string }>(files: readonly Item[], revision: number): readonly Item[] {
    if (!this.out.size) return files;
    if (this.selected?.files !== files || this.selected.revision !== revision)
      this.selected = { files, revision, kept: files.filter(({ file }) => !this.has(file)) };
    return this.selected.kept as readonly Item[];
  }

  private keyOf(file: string): string {
    return compressedPairKey(file, this.directories);
  }
}
