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
// The session digest and the token of a record file, and the confirmation mark of its exit file.
const NAME = /^[0-9a-f]{64}\.[0-9a-f-]{36}(\.exit)?\.json$/;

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

// The stops that Arc saved for its own children, shared by every window on the machine. Each record is a file named by
// its session and its token, and a confirmation is a second file under the same token. A window writes only the files
// of a token it created, and removes only the files of a token it read or wrote. Another window's record for the same
// session is another file, so no write or removal ever reaches it. A reader takes the newest record of each session.
// Reads and writes are synchronous and small. A failed read or write leaves the session to its transcript.
export class StoppedTurnStore {
  // The newest record of each session, with its confirmation when one exists.
  readonly records = new Map<string, StoppedTurn>();
  // Every record and confirmation file of the last listing, with the size, modification time and inode it was read at.
  private loaded = new Map<string, { print: string; record: StoppedTurn }>();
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

  private file(record: StoppedTurn, exit = false): string {
    const digest = createHash('sha256')
      .update(JSON.stringify([record.agent, record.session]))
      .digest('hex');
    return path.join(this.root, `${digest}.${record.token}${exit ? '.exit' : ''}.json`);
  }

  // Saves a stop under a new token. The record of the session that this window held before is removed.
  save(facts: StoppedTurnFacts): StoppedTurn | undefined {
    const record: StoppedTurn = { version: 1, token: randomUUID(), ...facts };
    if (!admissible(record, this.paths) || !this.write(this.file(record), record)) return undefined;
    const key = runningKey(record.agent, record.session);
    const before = this.records.get(key);
    if (before) this.remove(before);
    this.records.set(key, record);
    this.nextExpiry = Math.min(this.nextExpiry, record.stoppedAt + STOPPED_TURN_LIFETIME_MS);
    return record;
  }

  // Confirms the stop with the revision at the child's exit, in a confirmation file of the saved token. The record file
  // stays as it was saved. A record that another window removed stays removed, because a confirmation without its
  // record names no stop. A newer record of the session is another file and stays.
  confirm(saved: StoppedTurn, revision: FileRevision): boolean {
    const record: StoppedTurn = { ...saved, revision, exitConfirmed: true };
    if (!admissible(record, this.paths) || !fs.existsSync(this.file(saved))) return false;
    if (!this.write(this.file(record, true), record)) return false;
    const key = runningKey(record.agent, record.session);
    if (this.records.get(key)?.token === saved.token) this.records.set(key, record);
    return true;
  }

  private write(file: string, record: StoppedTurn): boolean {
    try {
      // The first write of a window removes leftover temporaries. Later writes skip that directory scan.
      writeFileAtomically(file, JSON.stringify(record), undefined, 0o600, !this.cleaned, undefined, false);
      this.cleaned = true;
      return true;
    } catch {
      return false;
    }
  }

  // Removes the files of this token. A newer save from another window has its own token and stays.
  clear(record: StoppedTurn): void {
    const key = runningKey(record.agent, record.session);
    if (this.records.get(key)?.token === record.token) this.records.delete(key);
    this.remove(record);
  }

  private remove(record: StoppedTurn): void {
    for (const file of [this.file(record), this.file(record, true)]) {
      try {
        fs.unlinkSync(file);
      } catch {
        // A record that cannot be removed fails its revision check again on the next read.
      }
    }
  }

  private read(file: string, exit: boolean): StoppedTurn | undefined {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > STOPPED_TURN_BYTES) return undefined;
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed(value) &&
      admissible(value, this.paths) &&
      (!exit || value.exitConfirmed) &&
      this.file(value, exit) === file
      ? value
      : undefined;
  }

  // Lists the directory again only when its identity or modification time moved, or when the last listing failed. A
  // listing rereads only files whose size, modification time or inode changed. It removes records past their lifetime,
  // the oldest records past the limit, and confirmations whose record is gone. An unchanged directory drops the held
  // records that expired. Reports whether the held records changed.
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
    const loaded = new Map<string, { print: string; record: StoppedTurn }>();
    const saved = new Map<string, StoppedTurn>();
    const confirmed = new Map<string, StoppedTurn>();
    for (const name of names) {
      const file = path.join(this.root, name);
      const exit = name.endsWith('.exit.json');
      try {
        const stat = fs.statSync(file, { bigint: true });
        const print = `${stat.size}:${stat.mtimeNs}:${stat.ino}`;
        const held = this.loaded.get(file);
        const record = held?.print === print ? held.record : this.read(file, exit);
        if (!record) continue;
        loaded.set(file, { print, record });
        (exit ? confirmed : saved).set(file, record);
      } catch {
        // A file that vanished or cannot be parsed names no stop.
      }
    }
    const now = this.now();
    const live: StoppedTurn[] = [];
    for (const record of saved.values()) {
      if (now - record.stoppedAt > STOPPED_TURN_LIFETIME_MS) this.remove(record);
      else live.push(confirmed.get(this.file(record, true)) ?? record);
    }
    // A confirmation is written after its record, so a listed confirmation without a listed record lost its record.
    for (const [file, record] of confirmed)
      if (!saved.has(this.file(record))) {
        try {
          fs.unlinkSync(file);
        } catch {
          // The next listing tries again.
        }
      }
    live.sort((a, b) => a.stoppedAt - b.stoppedAt || (a.token < b.token ? -1 : a.token > b.token ? 1 : 0));
    for (const record of live.splice(0, Math.max(0, live.length - STOPPED_TURN_LIMIT))) this.remove(record);
    // The newest record of a session is the last one in stop order.
    const records = new Map<string, StoppedTurn>();
    for (const record of live) records.set(runningKey(record.agent, record.session), record);
    // A confirmation keeps the token of the stop and sets `exitConfirmed`.
    const changed =
      records.size !== this.records.size ||
      [...records].some(([key, record]) => {
        const before = this.records.get(key);
        return before?.token !== record.token || before.exitConfirmed !== record.exitConfirmed;
      });
    this.records.clear();
    for (const [key, record] of records) this.records.set(key, record);
    this.loaded = loaded;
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
