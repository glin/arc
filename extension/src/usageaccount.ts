import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import * as path from 'node:path';
import type { UsageReadResult } from './agentwire';
import { comparableFolder } from './configwatch';

type Agent = 'claude' | 'codex';

export function usageHomeVariable(agent: Agent): string {
  return agent === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME';
}

export function usageHomeValue(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== 'win32') return env[name];
  const key = Object.keys(env)
    .filter((key) => key.toUpperCase() === name)
    .sort()[0];
  return key === undefined ? undefined : env[key];
}

export function usageConfig(
  agent: Agent,
  cwd: string,
  env: NodeJS.ProcessEnv,
  platform = process.platform,
  home = homedir(),
): { folder: string; file: string; override?: string } {
  const rules = platform === 'win32' ? path.win32 : path.posix;
  const value = usageHomeValue(env, usageHomeVariable(agent), platform);
  const override = value ? rules.resolve(cwd, value) : undefined;
  const directory = override ?? (agent === 'claude' ? home : rules.join(home, '.codex'));
  return {
    folder: override ? comparableFolder(override, rules) : 'default',
    file: rules.join(directory, agent === 'claude' ? '.claude.json' : 'auth.json'),
    override,
  };
}

export function usageAccountKey(account: unknown, person: unknown): string | null {
  return typeof account === 'string' && account && typeof person === 'string' && person
    ? usageIdentityHash([account, person])
    : null;
}

const USAGE_KEY_LENGTH = 24;
export const USAGE_KEY_PATTERN = new RegExp('^[a-f0-9]{' + USAGE_KEY_LENGTH + '}$');

export function usageIdentityHash(value: string | string[]): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, USAGE_KEY_LENGTH);
}

export interface UsageAccount {
  folder: string;
  key: string | null;
  configPath?: string;
  // Why a Codex read refused the figures: the answer named no account, or another login.
  refusal?: 'missing' | 'other';
}

export interface AccountUsageRead {
  account: UsageAccount;
  reading: UsageReadResult;
}
