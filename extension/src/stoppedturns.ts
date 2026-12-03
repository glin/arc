import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AgentName } from './agenthost';
import { writeFileAtomically } from './atomicfile';
import { dead } from './compactstore';
import { runningKey } from './composerview';
import { fileIdentityValue, supportedFileIdentity } from './filerevision';
import type { FileRevision } from './transcript';

// A record lives for thirty days unless its transcript changes first.
export const STOPPED_TURN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const STOPPED_TURN_LIMIT = 1000;
const STOPPED_TURN_BYTES = 8192;
// A directory modification time this recent can still move within its clock tick, so the next reload lists it again.
const SETTLE_MS = 2000;
const NAME = /^[0-9a-f]{64}\.json$/;

// Arc stopped this busy child. `revision` is the transcript at the stop, or at the observed exit when
// `exitConfirmed` is true.
export interface StoppedTurn {
  version: 1;
  token: string;
  agent: AgentName;
  session: string;
  file: string;
  revision: FileRevision;
  stoppedAt: number;
  pid?: number;
  exitConfirmed: boolean;
}

export type StoppedTurnFacts = Omit<StoppedTurn, 'version' | 'token'>;

// A record needs an absolute transcript path and a supported file identity, so another file never matches it.
function admissible(record: StoppedTurn, paths: path.PlatformPath): boolean {
  return (
    record.token.length > 0 &&
    record.session.length > 0 &&
    paths.isAbsolute(record.file) &&
    Number.isSafeInteger(record.revision.size) &&
    record.revision.size >= 0 &&
    Number.isFinite(record.revision.mtimeMs) &&
    record.revision.mtimeMs >= 0 &&
    supportedFileIdentity(record.revision) &&
    Number.isFinite(record.stoppedAt) &&
    record.stoppedAt > 0 &&
    (record.pid === undefined || (Number.isSafeInteger(record.pid) && record.pid > 0))
  );
}

// The provider and field types of a record file.
function parsed(value: unknown): value is StoppedTurn {
  const record = value as StoppedTurn;
  return (
    typeof record === 'object' &&
    record !== null &&
    record.version === 1 &&
    typeof record.token === 'string' &&
    (record.agent === 'claude' || record.agent === 'codex') &&
    typeof record.session === 'string' &&
    typeof record.file === 'string' &&
    typeof record.revision === 'object' &&
    record.revision !== null &&
    fileIdentityValue(record.revision.dev) &&
    typeof record.exitConfirmed === 'boolean'
  );
}

// The stops that Arc saved for its own children, shared by every window on the machine. Reads and writes are
// synchronous and small. A failed read or write leaves the session to its transcript.
export class StoppedTurnStore {
  readonly records = new Map<string, StoppedTurn>();
  private prints = new Map<string, string>();
  // The directory identity and modification time of the last successful listing. Every save and removal changes a
  // directory entry.
  private listed: string | undefined;
  // The earliest time past which a held record expires. An unchanged directory still drops a record at that time.
  private nextExpiry = Infinity;
  private cleaned = false;

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
    readonly ended: (pid: number) => boolean = dead,
    private readonly paths: path.PlatformPath = path,
  ) {}

  private file(agent: string, session: string): string {
    const digest = createHash('sha256')
      .update(JSON.stringify([agent, session]))
      .digest('hex');
    return path.join(this.root, `${digest}.json`);
  }

  save(facts: StoppedTurnFacts): StoppedTurn | undefined {
    const record: StoppedTurn = { version: 1, token: randomUUID(), ...facts };
    return admissible(record, this.paths) && this.write(record) ? record : undefined;
  }

  // Saves the stop again with the revision at the child's exit. The write happens only while the file holds the saved
  // token immediately before the replacement, so it never brings back a record that another window removed and never
  // replaces a newer one.
  confirm(saved: StoppedTurn, revision: FileRevision): boolean {
    const record: StoppedTurn = { ...saved, revision, exitConfirmed: true };
    const file = this.file(record.agent, record.session);
    return admissible(record, this.paths) && this.write(record, () => this.tokenAt(file) === saved.token);
  }

  private write(record: StoppedTurn, check?: () => boolean): boolean {
    try {
      // The first write of a window removes leftover temporaries. Later writes skip that directory scan.
      const file = this.file(record.agent, record.session);
      writeFileAtomically(file, JSON.stringify(record), undefined, 0o600, !this.cleaned, undefined, false, check);
      this.cleaned = true;
    } catch {
      return false;
    }
    this.records.set(runningKey(record.agent, record.session), record);
    this.nextExpiry = Math.min(this.nextExpiry, record.stoppedAt + STOPPED_TURN_LIFETIME_MS);
    return true;
  }

  // Deletes the saved record only while it still holds this token, so a newer save from another window stays.
  clear(record: StoppedTurn): void {
    const key = runningKey(record.agent, record.session);
    if (this.records.get(key)?.token === record.token) this.records.delete(key);
    this.remove(record);
  }

  private remove(record: StoppedTurn): void {
    const file = this.file(record.agent, record.session);
    try {
      if (this.tokenAt(file) === record.token) fs.unlinkSync(file);
    } catch {
      // A record that cannot be removed fails its revision check again on the next read.
    }
  }

  private tokenAt(file: string): string | undefined {
    try {
      return this.read(file)?.token;
    } catch {
      return undefined;
    }
  }

  private read(file: string): StoppedTurn | undefined {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > STOPPED_TURN_BYTES) return undefined;
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed(value) && admissible(value, this.paths) && this.file(value.agent, value.session) === file
      ? value
      : undefined;
  }

  // Removes records past their lifetime and the oldest records past the limit. Each removal reads the file again, so
  // a record that another window saved since the scan stays.
  prune(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.root).filter((name) => NAME.test(name));
    } catch {
      return;
    }
    const now = this.now();
    const live: StoppedTurn[] = [];
    for (const name of names) {
      try {
        const record = this.read(path.join(this.root, name));
        if (!record) continue;
        if (now - record.stoppedAt > STOPPED_TURN_LIFETIME_MS) this.remove(record);
        else live.push(record);
      } catch {
        // A file that vanished or cannot be parsed names no stop.
      }
    }
    live.sort((a, b) => a.stoppedAt - b.stoppedAt);
    for (const record of live.slice(0, Math.max(0, live.length - STOPPED_TURN_LIMIT))) this.remove(record);
  }

  // Lists the directory again only when its identity or modification time moved, or when the last listing failed. A
  // listing rereads only files whose size, modification time or inode changed and skips records past their lifetime.
  // An unchanged directory drops the held records that expired. Reports whether the held records changed.
  reload(): boolean {
    let listed: string | undefined;
    let settled = false;
    try {
      const stat = fs.statSync(this.root, { bigint: true });
      listed = `${stat.ino}:${stat.mtimeNs}`;
      settled = this.now() - Number(stat.mtimeMs) >= SETTLE_MS;
    } catch {
      listed = undefined;
    }
    if (listed !== undefined && listed === this.listed) return this.expire();
    let names: string[];
    try {
      names = fs.readdirSync(this.root).filter((name) => NAME.test(name));
      this.listed = settled ? listed : undefined;
    } catch {
      this.listed = undefined;
      names = [];
    }
    const prints = new Map<string, string>();
    const records = new Map<string, StoppedTurn>();
    const held = new Map([...this.records.values()].map((record) => [this.file(record.agent, record.session), record]));
    const now = this.now();
    for (const name of names) {
      const file = path.join(this.root, name);
      try {
        const stat = fs.statSync(file, { bigint: true });
        const print = `${stat.size}:${stat.mtimeNs}:${stat.ino}`;
        const record = this.prints.get(file) === print ? held.get(file) : this.read(file);
        if (!record || now - record.stoppedAt > STOPPED_TURN_LIFETIME_MS) continue;
        prints.set(file, print);
        records.set(runningKey(record.agent, record.session), record);
      } catch {
        // A file that vanished or cannot be parsed names no stop.
      }
    }
    // A confirmation keeps the token of the stop and sets `exitConfirmed`.
    const changed =
      records.size !== this.records.size ||
      [...records].some(([key, record]) => {
        const before = this.records.get(key);
        return before?.token !== record.token || before.exitConfirmed !== record.exitConfirmed;
      });
    this.records.clear();
    for (const [key, record] of records) this.records.set(key, record);
    this.prints = prints;
    this.nextExpiry = this.earliestExpiry();
    return changed;
  }

  private expire(): boolean {
    const now = this.now();
    if (now <= this.nextExpiry) return false;
    let dropped = false;
    for (const [key, record] of this.records) {
      if (now - record.stoppedAt <= STOPPED_TURN_LIFETIME_MS) continue;
      this.records.delete(key);
      this.prints.delete(this.file(record.agent, record.session));
      dropped = true;
    }
    this.nextExpiry = this.earliestExpiry();
    return dropped;
  }

  private earliestExpiry(): number {
    let earliest = Infinity;
    for (const record of this.records.values())
      earliest = Math.min(earliest, record.stoppedAt + STOPPED_TURN_LIFETIME_MS);
    return earliest;
  }
}
