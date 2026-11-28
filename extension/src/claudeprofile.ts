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

// Windows matches the variable name without regard to case. A relative value names no profile, because each Claude
// child resolves it against its own launch folder.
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
  return paths.isAbsolute(value) ? paths.join(value, '.claude.json') : null;
}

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

// Reads the rate limit tier of the current local Claude login. A missing, unreadable, oversized, or malformed profile,
// and a path that is not a regular file, read as ''. A repeated read of an unchanged file costs one `stat`, and
// overlapping reads of one revision share one file read.
export class ClaudeProfileReader {
  private readonly platform: NodeJS.Platform;
  private readonly home: string;
  private readonly files: ClaudeProfileFiles;
  private cached: (Revision & { tier: string }) | null = null;
  private pending: (Revision & { tier: Promise<string> }) | null = null;
  private generation = 0;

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
    try {
      const stat = await this.files.stat(file);
      const revision = { file, mtimeMs: stat.mtimeMs, size: stat.size };
      if (this.cached && sameRevision(this.cached, revision)) {
        return this.cached.tier;
      }
      if (!stat.isFile() || stat.size > CLAUDE_PROFILE_BYTES) {
        this.cached = { ...revision, tier: '' };
        return '';
      }
      let pending = this.pending;
      if (!pending || !sameRevision(pending, revision)) {
        const started = { ...revision, tier: this.readTier(file) };
        this.pending = pending = started;
        void started.tier.then(
          () => this.settle(started),
          () => this.settle(started),
        );
      }
      const tier = await pending.tier;
      this.cached = { ...revision, tier };
      return tier;
    } catch {
      this.cached = null;
      return '';
    }
  }

  // Publishes the tier of the newest call only, so a slow earlier read never replaces a later answer.
  public async refresh(inherited: Environment, publish: (tier: string) => void): Promise<void> {
    const generation = ++this.generation;
    const tier = await this.read(inherited);
    if (generation === this.generation) {
      publish(tier);
    }
  }

  // The byte bound covers a file that grows after its `stat`.
  private async readTier(file: string): Promise<string> {
    const bytes = await this.files.read(file, CLAUDE_PROFILE_BYTES + 1);
    return bytes.length > CLAUDE_PROFILE_BYTES ? '' : claudeProfileTier(Buffer.from(bytes).toString('utf8'));
  }

  private settle(pending: Revision & { tier: Promise<string> }): void {
    if (this.pending === pending) {
      this.pending = null;
    }
  }
}
