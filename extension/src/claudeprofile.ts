import * as fs from 'node:fs';
import { usageAccountKey } from './usageaccount';

// Claude Code keeps the signed-in account profile in `.claude.json`.
// A longer file reads as unreadable, so a file that grows while it is read stays bounded.
export const CLAUDE_PROFILE_BYTES = 4 * 1024 * 1024;

const READ_CHUNK = 64 * 1024;

export interface ClaudeProfileFiles {
  stat(file: string): Promise<{ mtimeMs: number; size: number; isFile(): boolean }>;
  // Resolves with at most `limit` bytes from the start of the file.
  read(file: string, limit: number): Promise<Uint8Array>;
}

export const NODE_PROFILE_FILES: ClaudeProfileFiles = {
  stat: (file) => fs.promises.stat(file),
  read: async (file, limit) => {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw new Error('Claude profile is not a file.');
      const chunks: Buffer[] = [];
      let have = 0;
      while (have < limit) {
        const chunk = Buffer.alloc(Math.min(READ_CHUNK, limit - have));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, have);
        if (!bytesRead) {
          break;
        }
        chunks.push(chunk.subarray(0, bytesRead));
        have += bytesRead;
      }
      const after = await handle.stat();
      if (before.mtimeMs !== after.mtimeMs || before.size !== after.size)
        throw new Error('Claude profile changed during the read.');
      return Buffer.concat(chunks);
    } finally {
      await handle.close().catch(() => undefined);
    }
  },
};

export interface ClaudeProfile {
  key: string | null;
  tier: string;
}

function parseProfile(bytes: Uint8Array): ClaudeProfile | null {
  try {
    const profile = JSON.parse(Buffer.from(bytes).toString('utf8'));
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
    const account = profile.oauthAccount;
    const key = usageAccountKey(account?.accountUuid, account?.organizationUuid);
    for (const tier of [account?.userRateLimitTier, account?.organizationRateLimitTier]) {
      if (typeof tier === 'string' && tier) {
        return { key, tier };
      }
    }
    return { key, tier: '' };
  } catch {
    return null;
  }
}

type Revision = { file: string; mtimeMs: number; size: number };

const sameRevision = (a: Revision | null, b: Revision): boolean =>
  !!a && a.file === b.file && a.mtimeMs === b.mtimeMs && a.size === b.size;

const revisionKey = (revision: Revision): string => JSON.stringify([revision.file, revision.mtimeMs, revision.size]);

// Reads the account key and tier together. Overlapping reads of one revision share one file read.
export class ClaudeProfileReader {
  private cached: (Revision & { profile: ClaudeProfile }) | null = null;
  // Each read in flight, by revision. A read leaves the map when it settles.
  private readonly pending = new Map<string, Promise<ClaudeProfile | null>>();
  // Orders reads by when each starts its stat, so a read that settles late never replaces the entry of a read whose stat started later.
  private statSeq = 0;
  private cachedSeq = 0;

  constructor(private readonly files = NODE_PROFILE_FILES) {}

  public async read(file: string, fresh = false): Promise<ClaudeProfile | null> {
    const seq = ++this.statSeq;
    try {
      const stat = await this.files.stat(file);
      const revision = { file, mtimeMs: stat.mtimeMs, size: stat.size };
      if (!fresh && this.cached && sameRevision(this.cached, revision)) {
        return this.cached.profile;
      }
      if (!stat.isFile() || stat.size > CLAUDE_PROFILE_BYTES) {
        return null;
      }
      const key = revisionKey(revision);
      let pending = fresh ? undefined : this.pending.get(key);
      if (!pending) {
        const started = this.files
          .read(file, CLAUDE_PROFILE_BYTES + 1)
          .then((bytes) => (bytes.length === revision.size ? parseProfile(bytes) : null));
        pending = started;
        if (!fresh) {
          this.pending.set(key, started);
          const settle = () => this.pending.delete(key);
          void started.then(settle, settle);
        }
      }
      const profile = await pending;
      if (profile) this.remember(seq, revision, profile);
      return profile;
    } catch {
      if (seq > this.cachedSeq) {
        this.cached = null;
        this.cachedSeq = seq;
      }
      return null;
    }
  }

  private remember(seq: number, revision: Revision, profile: ClaudeProfile): void {
    if (seq > this.cachedSeq) {
      this.cached = { ...revision, profile };
      this.cachedSeq = seq;
    }
  }
}

export type ClaudeAccountReader = (file: string) => string | null | Promise<string | null>;

export async function readClaudeAccountKey(file: string): Promise<string | null> {
  return (await new ClaudeProfileReader().read(file))?.key ?? null;
}

export const CLAUDE_TIER_GATE_MS = 2000;

export interface ClaudeTierGate {
  // Posts the latest usage once the gate is open, and nothing before.
  publish(): void;
  initial: Promise<void>;
  refresh(fresh?: boolean): Promise<void>;
  dispose(): void;
}

// Publishes account figures and the Claude heading together after a profile read settles or the deadline passes.
export function gateUsageOnClaudeTier(
  reader: ClaudeProfileReader,
  file: string,
  apply: (profile: ClaudeProfile) => boolean,
  publish: () => void,
): ClaudeTierGate {
  let ready = false;
  let disposed = false;
  let generation = 0;
  let published = 0;
  const open = () => {
    if (ready || disposed) return;
    ready = true;
    clearTimeout(timer);
    publish();
  };
  const refresh = async (fresh = false) => {
    const current = ++generation;
    const profile = await reader.read(file, fresh);
    if (disposed || current < published) return;
    published = current;
    const changed = profile !== null && apply(profile);
    if (!ready) open();
    else if (changed) publish();
  };
  const timer = setTimeout(open, CLAUDE_TIER_GATE_MS);
  timer.unref?.();
  return {
    initial: refresh(),
    publish: () => {
      if (ready && !disposed) publish();
    },
    refresh,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
