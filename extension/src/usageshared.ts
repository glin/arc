import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { comparableFolder } from './configwatch';
import { USAGE_KEY_PATTERN, usageIdentityHash, type UsageAccount } from './usageaccount';
import {
  boundedUsageBytes,
  checkUsageAncestors,
  retryUsageFileRefusal,
  sameUsageFile,
  usageDirectory,
  usageRegularFile,
} from './usagerecord';
import { foldSharedUsage, latestUsageRead, usageWithin, validUsageTime, type AgentUsage } from './usageview';

export const SHARED_CODEX_REFRESH_MS = 30 * 60_000;
const MAX_FILES = 16;
const MAX_BYTES = 64 * 1024;
const SHARED_FILE = /^(claude|codex)-[a-f0-9]{24}\.json$/;
const OWNER_NAME = /^(\d+)-(\d+)-[a-f0-9-]{36}$/;

function sharedName(agent: string, folder: string, defaultFolder: boolean): string {
  return `${agent}-${usageIdentityHash([folder, defaultFolder ? 'default' : 'explicit'])}.json`;
}

export function sharedUsageLocation(agent: string, config: string, platform = process.platform, home = homedir()) {
  const rules = platform === 'win32' ? path.win32 : path.posix;
  const defaultFolder = config === 'default';
  const folder = defaultFolder ? rules.join(home, `.${agent}`) : config;
  return { name: sharedName(agent, comparableFolder(folder, rules), defaultFolder), folder, defaultFolder };
}

interface SharedUsage {
  version: 1;
  accountKey: string;
  folder: string;
  defaultFolder: boolean;
  usage: AgentUsage;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function number(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function time(value: unknown): value is number {
  return number(value) && value >= 0;
}

function parseUsage(value: unknown, agent: string): AgentUsage | null {
  const { plan, windows, spend, checkedAt, limitsCheckedAt, creditResetsAtSeconds, creditReadAt } = object(value);
  if (
    object(value).agent !== agent ||
    typeof plan !== 'string' ||
    !Array.isArray(windows) ||
    (checkedAt !== null && !time(checkedAt)) ||
    (limitsCheckedAt !== undefined && !time(limitsCheckedAt)) ||
    (creditResetsAtSeconds != null && !time(creditResetsAtSeconds)) ||
    (creditReadAt !== undefined && !time(creditReadAt))
  )
    return null;
  const limits: AgentUsage['windows'] = [];
  for (const entry of windows) {
    const { window, utilization, resetsAtSeconds, status, group, scope, readAt, source } = object(entry);
    if (
      typeof window !== 'string' ||
      !time(utilization) ||
      (resetsAtSeconds !== null && !time(resetsAtSeconds)) ||
      typeof status !== 'string' ||
      typeof group !== 'string' ||
      typeof scope !== 'string' ||
      !time(readAt) ||
      (source !== undefined && source !== 'account' && source !== 'event')
    )
      return null;
    limits.push({ window, utilization, resetsAtSeconds, status, group, scope, readAt, ...(source && { source }) });
  }
  let cap = null;
  if (spend !== null) {
    const { usedMinor, limitMinor, exponent, currency, utilization, readAt } = object(spend);
    if (
      !number(usedMinor) ||
      !time(limitMinor) ||
      !time(exponent) ||
      typeof currency !== 'string' ||
      !number(utilization) ||
      !time(readAt)
    )
      return null;
    cap = { usedMinor, limitMinor, exponent, currency, utilization, readAt };
  }
  return { agent, plan, windows: limits, spend: cap, checkedAt, limitsCheckedAt, creditResetsAtSeconds, creditReadAt };
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

// A populated owner directory prevents a competing rename. Removing an owner's
// unique marker cannot release a successor, and rmdir refuses a populated successor.
async function release(directory: string, owner: string, filesystem: typeof fs): Promise<void> {
  await retryUsageFileRefusal(() => filesystem.unlink(path.join(directory, owner))).catch(() => undefined);
  await retryUsageFileRefusal(() => filesystem.rmdir(directory)).catch(() => undefined);
}

async function acquire(
  directory: string,
  filesystem: typeof fs,
  now: () => number,
  expires: (at: number) => boolean,
  current: () => boolean,
): Promise<(() => Promise<void>) | null> {
  if (await usageDirectory(filesystem, directory)) {
    const entries = await filesystem.readdir(directory).catch((error: unknown) => {
      if (!missing(error)) throw error;
      return [];
    });
    if (entries.length > 1) return null;
    if (entries.length) {
      const match = OWNER_NAME.exec(entries[0]);
      if (!match || !expires(Number(match[1]))) return null;
      if (!(await usageRegularFile(filesystem, path.join(directory, entries[0])))) return null;
      await release(directory, entries[0], filesystem);
    } else await filesystem.rmdir(directory).catch(() => undefined);
  }
  if (!current()) return null;
  const owner = `${now()}-${process.pid}-${randomUUID()}`;
  const temporary = await filesystem.mkdtemp(`${directory}.tmp-`);
  try {
    await filesystem.writeFile(path.join(temporary, owner), '', { flag: 'wx', mode: 0o600 });
    if (!current()) return null;
    await filesystem.rename(temporary, directory);
    return () => release(directory, owner, filesystem);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'EPERM' || code === 'EACCES') return null;
    throw error;
  } finally {
    await release(temporary, owner, filesystem);
  }
}

interface UsageFileRead {
  row: SharedUsage | null;
  stat: Stats | null;
}

interface PendingWrite {
  usage: AgentUsage;
  key: string;
  folder: string;
  defaultFolder: boolean;
  current: () => boolean;
  settled?: () => void;
}

interface Writes {
  running: Promise<void>;
  next?: PendingWrite;
}

export function sharedUsageIsBehind(
  row: SharedUsage | null | undefined,
  usage: AgentUsage,
  key: string,
  now: number,
): boolean {
  if (!row) return true;
  const previous = usageWithin(row.usage, now);
  return row.accountKey === key
    ? foldSharedUsage(previous, usage) !== previous
    : latestUsageRead(previous) < latestUsageRead(usage);
}

export class SharedUsageFile {
  readonly directory: string;
  private readonly writes = new Map<string, Writes>();

  constructor(
    home: string,
    private readonly filesystem = fs,
    private readonly now = Date.now,
  ) {
    this.directory = path.join(home, 'usage', 'latest');
  }

  async stamp(): Promise<string> {
    const stat = await usageDirectory(this.filesystem, this.directory);
    return stat ? `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}` : '';
  }

  private async prepare(): Promise<void> {
    await checkUsageAncestors(this.filesystem, this.directory);
    await this.filesystem.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await usageDirectory(this.filesystem, this.directory);
  }

  private async read(name: string): Promise<UsageFileRead> {
    const file = path.join(this.directory, name);
    const stat = await usageRegularFile(this.filesystem, file);
    const empty = { row: null, stat };
    if (!stat || stat.size > MAX_BYTES) return empty;
    const bytes = await boundedUsageBytes(this.filesystem, file, MAX_BYTES, stat);
    if (bytes === null) {
      if (!(await usageRegularFile(this.filesystem, file))) return { row: null, stat: null };
      throw new Error('Shared usage file changed during the read');
    }
    let value: Record<string, unknown>;
    try {
      value = object(JSON.parse(bytes.toString('utf8')));
    } catch (error) {
      if (error instanceof SyntaxError) return empty;
      throw error;
    }
    const { version, accountKey, folder, defaultFolder } = value;
    if (number(version) && version > 1) throw new Error('Unsupported shared usage version');
    const agent = SHARED_FILE.exec(name)?.[1];
    if (
      version !== 1 ||
      !agent ||
      typeof accountKey !== 'string' ||
      !USAGE_KEY_PATTERN.test(accountKey) ||
      typeof folder !== 'string' ||
      !path.isAbsolute(folder) ||
      typeof defaultFolder !== 'boolean' ||
      sharedName(agent, comparableFolder(folder, path), defaultFolder) !== name
    )
      return empty;
    const usage = parseUsage(value.usage, agent);
    return { row: usage ? { version, accountKey, folder, defaultFolder, usage } : null, stat };
  }

  async readAll(preferred: readonly string[] = []): Promise<SharedUsage[]> {
    await checkUsageAncestors(this.filesystem, this.directory);
    if (!(await usageDirectory(this.filesystem, this.directory))) return [];
    const names = (await this.filesystem.readdir(this.directory)).filter((name) => SHARED_FILE.test(name)).sort();
    const nameSet = new Set(names);
    const selected = [...new Set([...preferred.filter((name) => nameSet.has(name)), ...names])].slice(0, MAX_FILES);
    const rows: SharedUsage[] = [];
    for (const name of selected) {
      const file = await this.read(name).catch(() => null);
      if (!file?.row || !file.stat) continue;
      if (await this.configGone(file.row)) await this.remove(name, file.stat).catch(() => undefined);
      else rows.push(file.row);
    }
    return rows;
  }

  private async configGone({ defaultFolder, folder }: Pick<SharedUsage, 'defaultFolder' | 'folder'>): Promise<boolean> {
    if (defaultFolder) return false;
    try {
      await this.filesystem.stat(folder);
      return false;
    } catch (error) {
      return missing(error);
    }
  }

  private async remove(name: string, stat: Stats): Promise<void> {
    const file = path.join(this.directory, name);
    await retryUsageFileRefusal(async () => {
      const current = await usageRegularFile(this.filesystem, file);
      if (current && sameUsageFile(current, stat)) await this.filesystem.unlink(file);
    });
  }

  write(usage: AgentUsage, account: UsageAccount, current: () => boolean, settled?: () => void): void {
    const { key } = account;
    if (!key || !USAGE_KEY_PATTERN.test(key) || (usage.agent !== 'claude' && usage.agent !== 'codex')) return;
    const normalized = parseUsage(usage, usage.agent);
    if (!normalized || !current()) {
      settled?.();
      return;
    }
    const { name, folder, defaultFolder } = sharedUsageLocation(usage.agent, account.configPath ?? account.folder);
    const writes = this.writes.get(name);
    const next = { usage: normalized, key, folder, defaultFolder, current, settled };
    if (writes) {
      const waiting = writes.next;
      if (waiting?.key === key && waiting.current()) {
        const now = this.now();
        next.usage = foldSharedUsage(usageWithin(waiting.usage, now), usageWithin(normalized, now), true);
      }
      writes.next = next;
      return;
    }
    const entry: Writes = { running: Promise.resolve(), next };
    entry.running = Promise.resolve().then(async () => {
      while (entry.next) {
        const pending = entry.next;
        entry.next = undefined;
        await this.writeLatest(name, pending).catch(() => undefined);
        pending.settled?.();
      }
      this.writes.delete(name);
    });
    this.writes.set(name, entry);
  }

  private async writeLatest(name: string, { usage, key, folder, defaultFolder, current }: PendingWrite): Promise<void> {
    if (!current() || (await this.configGone({ folder, defaultFolder })) || !current()) return;
    await this.prepare();
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      const previous = await this.read(name);
      const now = this.now();
      usage = usageWithin(usage, now);
      if (!Number.isFinite(latestUsageRead(usage)) || !sharedUsageIsBehind(previous.row, usage, key, now)) return;
      const earlier = previous.row?.accountKey === key ? usageWithin(previous.row.usage, now) : undefined;
      usage = foldSharedUsage(earlier, usage);
      const row: SharedUsage = { version: 1, accountKey: key, folder, defaultFolder, usage };
      await this.replace(name, row, previous.stat, current);
    }
  }

  private async replace(name: string, row: SharedUsage, expected: Stats | null, current: () => boolean): Promise<void> {
    const text = JSON.stringify(row);
    if (Buffer.byteLength(text) > MAX_BYTES || !current()) return;
    const file = path.join(this.directory, name);
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await this.filesystem.open(temporary, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(text);
      } finally {
        await handle.close();
      }
      await retryUsageFileRefusal(async () => {
        if (!current()) return;
        const existing = await usageRegularFile(this.filesystem, file);
        const unchanged = existing && expected ? sameUsageFile(existing, expected) : existing === expected;
        if (unchanged && current()) await this.filesystem.rename(temporary, file);
      });
    } finally {
      await this.filesystem.unlink(temporary).catch(() => undefined);
    }
  }

  async drain(): Promise<void> {
    await Promise.all([...this.writes.values()].map(({ running }) => running));
  }

  async claim(
    key: string,
    now: () => number,
    current: () => boolean,
  ): Promise<{ release: (() => Promise<void>) | null; retryAt?: number }> {
    if (!USAGE_KEY_PATTERN.test(key) || !current()) return { release: null };
    await this.prepare();
    let observedUntil: number | undefined;
    let claimedUntil: number | undefined;
    const release = await acquire(
      path.join(this.directory, `codex-${key}.claim`),
      this.filesystem,
      () => {
        const at = now();
        claimedUntil = at + SHARED_CODEX_REFRESH_MS;
        return at;
      },
      (at) => {
        if (!validUsageTime(at, now())) return true;
        observedUntil = at + SHARED_CODEX_REFRESH_MS;
        return now() >= observedUntil;
      },
      current,
    );
    return { release, retryAt: release ? claimedUntil : observedUntil };
  }
}
