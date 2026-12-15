import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { childEnv, unstartable, type Launch } from './agenthost';
import { obj } from './agentwire';
import { MEASUREMENT_ENVIRONMENT } from './identity';
import type { ProcessStartRecorder } from './performancediagnostics';

export type ClaudeWriters = { kind: 'read'; pids: number[] } | { kind: 'unknown' };

type ExecFile = (
  command: string,
  args: string[],
  options: ExecFileOptionsWithStringEncoding,
  done: (error: Error | null, stdout: string) => void,
) => void;

async function directoryIdentity(path: string): Promise<string | null> {
  if (!isAbsolute(path) || (process.platform === 'win32' && !/^(?:[A-Za-z]:[/\\]|[/\\]{2})/.test(path))) return null;
  try {
    const info = await stat(path, { bigint: true });
    return info.isDirectory() && info.ino > 0n && info.dev >= 0n ? [info.dev, info.ino].join(':') : null;
  } catch {
    return null;
  }
}

export async function parseClaudeWriters(
  stdout: string,
  session: string,
  cwd: string,
  identify = directoryIdentity,
  signal?: AbortSignal,
): Promise<ClaudeWriters> {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    return { kind: 'unknown' };
  }
  if (!Array.isArray(rows)) return { kind: 'unknown' };
  const pids: number[] = [];
  let folder: string | undefined;
  for (const value of rows) {
    if (signal?.aborted) return { kind: 'unknown' };
    const row = obj(value);
    if (!row) return { kind: 'unknown' };
    if (row.kind === 'background') continue;
    if (row.sessionId === session || row.id === session) {
      if (
        row.kind !== 'interactive' ||
        row.sessionId !== session ||
        typeof row.pid !== 'number' ||
        !Number.isSafeInteger(row.pid) ||
        row.pid <= 0
      )
        return { kind: 'unknown' };
      pids.push(row.pid);
    } else if (row.kind === 'interactive' && (typeof row.sessionId !== 'string' || !row.sessionId)) {
      if (typeof row.cwd !== 'string') return { kind: 'unknown' };
      const targetFolder = folder ?? (await identify(cwd));
      if (!targetFolder || signal?.aborted) return { kind: 'unknown' };
      const writerFolder = await identify(row.cwd);
      if (signal?.aborted || !writerFolder || writerFolder === targetFolder) return { kind: 'unknown' };
      folder = targetFolder;
    }
  }
  return { kind: 'read', pids };
}

export async function readClaudeWriters(
  launch: Launch,
  cwd: string,
  session: string,
  limitMs: number,
  run: ExecFile = execFile,
  starts?: ProcessStartRecorder,
  signal?: AbortSignal,
): Promise<ClaudeWriters> {
  if (
    signal?.aborted ||
    process.env[MEASUREMENT_ENVIRONMENT.blockAgents] === '1' ||
    unstartable(launch.command, process.platform) ||
    !Number.isFinite(limitMs) ||
    limitMs <= 0
  )
    return { kind: 'unknown' };
  try {
    const env = childEnv(process.env, launch.env, 'claude', cwd);
    return await new Promise<ClaudeWriters>((resolve) => {
      const began = starts?.processStartBegan() ?? 0;
      try {
        run(
          launch.command,
          [...launch.leadingArgs, 'agents', '--json'],
          {
            cwd,
            env,
            windowsHide: true,
            timeout: Math.max(1, Math.min(10_000, Math.floor(limitMs))),
            killSignal: 'SIGKILL',
            signal,
            maxBuffer: 4 * 1024 * 1024,
            encoding: 'utf8',
          },
          (error, stdout) => {
            if (error) resolve({ kind: 'unknown' });
            else resolve(parseClaudeWriters(stdout, session, cwd, undefined, signal));
          },
        );
      } finally {
        starts?.processStartEnded('claudeWriters', began);
      }
    });
  } catch {
    return { kind: 'unknown' };
  }
}
