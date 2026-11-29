import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// Claude Code keeps the signed-in account profile in `.claude.json`. Arc reads only its rate limit tier.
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
    const handle = await fs.promises.open(file, 'r');
    try {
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
      return Buffer.concat(chunks);
    } finally {
      await handle.close().catch(() => undefined);
    }
  },
};

type Environment = Record<string, string | undefined>;

// Windows matches the variable name without regard to case. A value that is not fully rooted names no profile,
// because each Claude child resolves it against its own launch folder or drive.
export function claudeProfilePath(platform: NodeJS.Platform, inherited: Environment, home: string): string | null {
  const windows = platform === 'win32';
  const key = Object.keys(inherited)
    .filter((name) => (windows ? name.toUpperCase() === 'CLAUDE_CONFIG_DIR' : name === 'CLAUDE_CONFIG_DIR'))
    .sort()[0];
  const value = key ? inherited[key] : undefined;
  const paths = windows ? path.win32 : path.posix;
  if (!value) {
    return paths.join(home, '.claude.json');
  }
  const rooted = windows ? WINDOWS_ROOTED.test(value) : paths.isAbsolute(value);
  return rooted ? paths.join(value, '.claude.json') : null;
}

// A drive letter with a separator, or a UNC prefix. A value rooted on the current drive, such as `\Claude`, and a
// drive-relative value, such as `C:Claude`, name different folders for each Claude child.
const WINDOWS_ROOTED = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/])/i;

// The user tier wins over the organization tier. Anything else reads as no tier.
export function claudeProfileTier(text: string): string {
  try {
    const account = JSON.parse(text)?.oauthAccount;
    for (const tier of [account?.userRateLimitTier, account?.organizationRateLimitTier]) {
      if (typeof tier === 'string' && tier) {
        return tier;
      }
    }
  } catch {
    // A malformed profile names no tier.
  }
  return '';
}

export interface ClaudeProfileOptions {
  platform?: NodeJS.Platform;
  home?: string;
  files?: ClaudeProfileFiles;
}

type Revision = { file: string; mtimeMs: number; size: number };

const sameRevision = (a: Revision | null, b: Revision): boolean =>
  !!a && a.file === b.file && a.mtimeMs === b.mtimeMs && a.size === b.size;

const revisionKey = (revision: Revision): string => JSON.stringify([revision.file, revision.mtimeMs, revision.size]);

// Reads the rate limit tier of the current local Claude login. A missing, unreadable, oversized, or malformed profile,
// and a path that is not a regular file, read as ''. A repeated read of an unchanged file costs one `stat`, and
// overlapping reads of one revision share one file read.
export class ClaudeProfileReader {
  private readonly platform: NodeJS.Platform;
  private readonly home: string;
  private readonly files: ClaudeProfileFiles;
  private cached: (Revision & { tier: string }) | null = null;
  // Each read in flight, by revision. A read leaves the map when it settles.
  private readonly pending = new Map<string, Promise<string>>();
  private generation = 0;
  // The generation of the newest call that has published its tier.
  private published = 0;
  // Orders reads by when each starts its stat, so a read that settles late never replaces the entry of a read whose stat started later.
  private statSeq = 0;
  private cachedSeq = 0;

  constructor(options: ClaudeProfileOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.home = options.home ?? os.homedir();
    this.files = options.files ?? NODE_PROFILE_FILES;
  }

  public async read(inherited: Environment): Promise<string> {
    const file = claudeProfilePath(this.platform, inherited, this.home);
    if (!file) {
      return '';
    }
    const seq = ++this.statSeq;
    try {
      const stat = await this.files.stat(file);
      const revision = { file, mtimeMs: stat.mtimeMs, size: stat.size };
      if (this.cached && sameRevision(this.cached, revision)) {
        return this.cached.tier;
      }
      if (!stat.isFile() || stat.size > CLAUDE_PROFILE_BYTES) {
        this.remember(seq, revision, '');
        return '';
      }
      const key = revisionKey(revision);
      let pending = this.pending.get(key);
      if (!pending) {
        const started = this.readTier(file);
        this.pending.set(key, started);
        pending = started;
        const settle = () => this.pending.delete(key);
        void started.then(settle, settle);
      }
      const tier = await pending;
      this.remember(seq, revision, tier);
      return tier;
    } catch {
      if (seq > this.cachedSeq) {
        this.cached = null;
        this.cachedSeq = seq;
      }
      return '';
    }
  }

  private remember(seq: number, revision: Revision, tier: string): void {
    if (seq > this.cachedSeq) {
      this.cached = { ...revision, tier };
      this.cachedSeq = seq;
    }
  }

  // A call that settles publishes its tier and then runs `settled`, unless a call that started later has already
  // published. That call has already run `settled`, so a slow earlier read never replaces a later answer.
  public async refresh(inherited: Environment, publish: (tier: string) => void, settled?: () => void): Promise<void> {
    const generation = ++this.generation;
    const tier = await this.read(inherited);
    if (generation > this.published) {
      this.published = generation;
      publish(tier);
      settled?.();
    }
  }

  // The byte bound covers a file that grows after its `stat`.
  private async readTier(file: string): Promise<string> {
    const bytes = await this.files.read(file, CLAUDE_PROFILE_BYTES + 1);
    return bytes.length > CLAUDE_PROFILE_BYTES ? '' : claudeProfileTier(Buffer.from(bytes).toString('utf8'));
  }
}

export interface TierGatedPanel<Usage> {
  setClaudeTier(tier: string): void;
  setUsage(usage: Usage[]): void;
}

export const CLAUDE_TIER_GATE_MS = 2000;

export interface ClaudeTierGate {
  // Posts the latest usage once the gate is open, and nothing before.
  publish(): void;
  // Reads the profile again. Its tier posts unless a read that started later has posted one. Any read to settle opens
  // the gate.
  refresh(): void;
  dispose(): void;
}

// Starts the first profile read and returns the gate for account usage. Until a profile read settles, or
// CLAUDE_TIER_GATE_MS passes, `publish` posts nothing, so no heading is drawn from the fallback plan name while the
// read runs and a reading that arrives meanwhile is not lost. When the gate opens, the latest usage posts once.
// The gate opens after the tier of the settled read posts. A tier never replaces one from a read that started later.
export function gateUsageOnClaudeTier<Usage>(
  reader: ClaudeProfileReader,
  inherited: Environment,
  panel: TierGatedPanel<Usage>,
  latest: () => Usage[],
): ClaudeTierGate {
  let ready = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    if (ready) {
      return;
    }
    ready = true;
    clearTimeout(timer);
    panel.setUsage(latest());
  };
  const refresh = () => void reader.refresh(inherited, (tier) => panel.setClaudeTier(tier), open);
  timer = setTimeout(open, CLAUDE_TIER_GATE_MS);
  timer.unref?.();
  refresh();
  return {
    publish: () => {
      if (ready) {
        panel.setUsage(latest());
      }
    },
    refresh,
    dispose: () => clearTimeout(timer),
  };
}
