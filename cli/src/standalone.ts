import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn, execFile, ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual, promisify } from 'node:util';
import {
  CaptureOrderPending,
  CaptureOrderUnknown,
  CapturePublicationPending,
  DispatchLaunchClosed,
  DispatchReceipts,
  DISPATCH_ID,
  safeDispatchPath,
  type DispatchEvent,
  type DispatchOutcome,
  type StandaloneOptions,
  type StandaloneObservation,
  type StandaloneStartup,
} from '../../extension/src/dispatchreceipts.ts';
import { linuxProcessStart } from '../../extension/src/store.ts';
import { payloadSha256 } from '../../extension/src/sessionwrites.ts';
import {
  claudeLocalAnswer,
  cleanPrompt,
  isSlashPrompt,
  launchPromptMatches,
  projectSlug,
  readQualifiedOpening,
  revisionOf,
  type SessionFile,
} from '../../extension/src/transcript.ts';
import { savedDispatchResponse } from '../../extension/src/sessionreads.ts';
import { LAUNCH_ENV_NAMES, childEnv, editorExecutableValue } from '../../extension/src/agenthost.ts';
import { shortenTo } from '../../extension/src/domain/text.ts';
import {
  claudeBlockedCalls,
  claudeDenialFields,
  claudeDenialReason,
  type ClaudeBlockedCalls,
} from '../../extension/src/claudedenials.ts';
import { enumerateRolloutFilesAsync, openingRecordOf, CODEX_OPENING_BYTES } from '../../extension/src/codex.ts';

const execute = promisify(execFile);
const REPORT_BYTES = 8 * 1024 * 1024;
const REGISTRY_IDLE_MS = 45_000;
const FRAME_BYTES = 49 * 1024 * 1024;
const READ_BYTES = 64 * 1024;
// After the worker ends, a requested log that cannot be opened, written or trimmed this long ends the print drain.
const LOG_STALL_MS = 60_000;
// The wait for the print producer to deliver the requested log before the run clears its raw output.
const PRODUCER_END_MS = 30_000;
// The retries of a close that finds the launch's write lock busy, for example while an agent claims the result.
const CLOSE_RETRY_MS = 5_000;
// The longest read of the reasons for blocked calls, which runs before the outcome publishes.
const DENIAL_READ_MS = 1_000;
// The longest transcript line that the read parses. A denial record holds its text twice, the lead and advice once
// more, and a short envelope. Without the reason these take about 4 KiB.
const DENIAL_LINE_BYTES = 64 * 1024;
type ReadBounds = { frameBytes: number; readBytes: number; workBytes?: number };
interface ObservationRuntime {
  wait?: (milliseconds: number) => Promise<void>;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
  now: () => number;
  identity: typeof standaloneProcessIdentity;
  yield: () => Promise<void>;
}
const OBSERVATION_RUNTIME: ObservationRuntime = {
  now: () => Date.now(),
  identity: (pid, timeout) => standaloneProcessIdentity(pid, timeout),
  yield: () => new Promise((resolve) => setImmediate(resolve)),
};
const READ_BOUNDS: ReadBounds = { frameBytes: FRAME_BYTES, readBytes: READ_BYTES };
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Only non-secret launch selectors belong in a receipt. Null retains an absent selector.
const CONTEXT_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'ARC_HOME',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'ARC_PROJECTS_ROOT',
  'ARC_CODEX_ROOT',
  'DISPATCH_CLI_BASH',
  'CODEX_MANAGED_PACKAGE_ROOT',
  'CODEX_MANAGED_BY_NPM',
  'ELECTRON_RUN_AS_NODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_ATTRIBUTION_HEADER',
  'CLAUDE_CODE_PROMPT_CACHE_TTL',
];

export function standaloneContext(
  env: NodeJS.ProcessEnv,
  cwd: string,
  platform = process.platform,
): Record<string, string | null> {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const context = Object.fromEntries(
    CONTEXT_KEYS.map((key) => [key, env[Object.keys(env).find((name) => name.toUpperCase() === key) ?? key] ?? null]),
  );
  const home = context[platform === 'win32' ? 'USERPROFILE' : 'HOME'] || os.homedir();
  if (context.CLAUDE_CONFIG_DIR) context.CLAUDE_CONFIG_DIR = paths.resolve(cwd, context.CLAUDE_CONFIG_DIR);
  context.CODEX_HOME = paths.resolve(cwd, context.CODEX_HOME || paths.join(home, '.codex'));
  context.ARC_PROJECTS_ROOT = paths.resolve(
    cwd,
    context.ARC_PROJECTS_ROOT || paths.join(context.CLAUDE_CONFIG_DIR || paths.join(home, '.claude'), 'projects'),
  );
  context.ARC_CODEX_ROOT = paths.resolve(cwd, context.ARC_CODEX_ROOT || paths.join(context.CODEX_HOME, 'sessions'));
  return context;
}

export function standaloneEnvironment(
  options: StandaloneOptions,
  inherited = process.env,
  executable = process.execPath,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env = childEnv(inherited, {}, options.provider, options.cwd);
  for (const key of Object.keys(env)) {
    if (LAUNCH_ENV_NAMES.includes(key.toUpperCase()) || (options.env && CONTEXT_KEYS.includes(key.toUpperCase())))
      delete env[key];
  }
  for (const [key, value] of Object.entries(options.env ?? {}))
    if (CONTEXT_KEYS.includes(key) && value !== null) env[key] = value;
  // The launch PATH can hold the editor's arc launcher, which runs ARC_EDITOR_EXECUTABLE.
  // Children receive the executable of this process for it, never the caller's value.
  env.ARC_EDITOR_EXECUTABLE = editorExecutableValue(executable, platform);
  return env;
}

export interface FinalObservation {
  sessionId: string | null;
  outcome: DispatchOutcome;
  availability: DispatchEvent['availability'];
  text: string | null;
  evidence: unknown;
  // A slash launch that ended with no model work. It may leave no transcript to witness.
  commandOnly?: true;
  // The calls that Claude's result lists as blocked. They never change the other fields.
  blocked?: ClaudeBlockedCalls;
}

// Exec frames identify one invocation. They do not create a hosted submission identity.
export class StandaloneFrames {
  sessionId: string | null = null;
  private conflict = false;
  private text: string | null = null;
  private oversized = false;
  private ending: unknown = null;
  private outcome: DispatchOutcome = 'unknown';
  private messageId: string | null = null;
  private started = false;
  private invalid = false;
  private count = 0;
  private blocked: ClaudeBlockedCalls | null = null;
  constructor(
    private readonly provider: 'claude' | 'codex',
    private readonly expected: string | null,
    private readonly frameBytes = FRAME_BYTES,
    private readonly slashLaunch = false,
  ) {}
  snapshot() {
    return {
      oversized: this.oversized,
      sessionId: this.sessionId,
      conflict: this.conflict,
      text: this.text,
      ending: this.ending,
      outcome: this.outcome,
      messageId: this.messageId,
      started: this.started,
      invalid: this.invalid,
      count: this.count,
      blocked: this.blocked,
    };
  }
  restore(state: ReturnType<StandaloneFrames['snapshot']>): void {
    Object.assign(this, state);
  }
  line(line: string): void {
    if (Buffer.byteLength(line) > this.frameBytes) {
      this.invalid = true;
      return;
    }
    let row: any;
    try {
      row = JSON.parse(line);
    } catch {
      this.invalid = true;
      return;
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      this.invalid = true;
      return;
    }
    if (this.provider === 'claude') {
      if (row.type !== 'result') return;
      this.count++;
      // `/clear` moves the child to a new session and runs no model turn. The launch keeps the session it started with.
      const movedByCommand =
        this.slashLaunch &&
        row.num_turns === 0 &&
        row.subtype === 'success' &&
        this.expected !== null &&
        typeof row.session_id === 'string' &&
        DISPATCH_ID.test(row.session_id);
      this.identity(movedByCommand ? this.expected : row.session_id);
      if (this.count > 1 || typeof row.is_error !== 'boolean' || typeof row.subtype !== 'string') {
        this.invalid = true;
        return;
      }
      this.outcome = row.is_error || row.subtype !== 'success' ? 'failed' : 'succeeded';
      this.oversized = typeof row.result === 'string' && Buffer.byteLength(row.result) > REPORT_BYTES;
      this.text =
        typeof row.result === 'string' && row.result.trim() && Buffer.byteLength(row.result) <= REPORT_BYTES
          ? row.result
          : null;
      this.ending = { type: row.type, subtype: row.subtype, is_error: row.is_error, sessionId: this.sessionId };
      this.blocked = claudeBlockedCalls(row.permission_denials);
    } else {
      if (row.type === 'thread.started') this.identity(row.thread_id);
      else if (row.type === 'turn.started') {
        if (this.started || this.ending) this.invalid = true;
        this.started = true;
      } else if (row.type === 'item.completed' && row.item?.type === 'agent_message') {
        if (!this.started || this.ending || typeof row.item.id !== 'string' || !row.item.id) this.invalid = true;
        this.oversized = typeof row.item.text === 'string' && Buffer.byteLength(row.item.text) > REPORT_BYTES;
        this.text =
          typeof row.item.text === 'string' && row.item.text.trim() && Buffer.byteLength(row.item.text) <= REPORT_BYTES
            ? row.item.text
            : null;
        this.messageId = row.item.id;
      } else if (row.type === 'turn.completed' || row.type === 'turn.failed') {
        if (!this.started || this.ending) this.invalid = true;
        this.outcome = row.type === 'turn.completed' ? 'succeeded' : 'failed';
        this.ending = { type: row.type, sessionId: this.sessionId, messageId: this.messageId };
      }
    }
  }
  private identity(value: unknown): void {
    if (typeof value !== 'string' || !DISPATCH_ID.test(value) || (this.expected !== null && value !== this.expected)) {
      this.conflict = true;
      return;
    }
    if (this.sessionId && this.sessionId !== value) this.conflict = true;
    this.sessionId = value;
  }
  finish(exitCode: number | null, signal: string | null, nativeReport?: string | null): FinalObservation {
    if (this.invalid || this.conflict || !this.sessionId || !this.ending)
      return {
        sessionId: this.conflict ? null : this.sessionId,
        outcome: 'unknown',
        availability: 'pending',
        text: null,
        evidence: null,
      };
    const outcome = signal
      ? 'interrupted'
      : exitCode === null || (exitCode !== 0 && this.outcome === 'succeeded')
        ? 'unknown'
        : this.outcome;
    if (this.provider === 'codex' && nativeReport !== undefined && (this.oversized || nativeReport !== this.text))
      return {
        sessionId: this.sessionId,
        outcome: outcome === 'failed' || outcome === 'interrupted' ? outcome : 'unknown',
        availability: 'unavailable',
        text: null,
        evidence: this.ending,
      };
    const available = this.text !== null && Buffer.byteLength(this.text) <= REPORT_BYTES;
    return {
      sessionId: this.sessionId,
      outcome,
      availability: available ? 'available' : 'unavailable',
      text: available ? this.text : null,
      evidence: this.ending,
      ...(this.blocked ? { blocked: this.blocked } : {}),
    };
  }
}

// Keep one incomplete frame and one read chunk, independently of the log's total size.
class FrameStream {
  readonly frames: StandaloneFrames;
  private pending: Buffer[] = [];
  private bytes = 0;
  private discarded = false;
  constructor(
    options: StandaloneOptions,
    private readonly bounds: ReadBounds,
    slashLaunch = false,
  ) {
    this.frames = new StandaloneFrames(options.provider, options.sessionHint, bounds.frameBytes, slashLaunch);
  }
  restore(state: ReturnType<StandaloneFrames['snapshot']>, pending?: { data: string; discarded: boolean }): void {
    this.frames.restore(state);
    if (pending) {
      const bytes = Buffer.from(pending.data, 'base64');
      if (bytes.length > this.bounds.frameBytes) throw new Error('The saved output frame exceeds its allowance.');
      this.pending = bytes.length ? [bytes] : [];
      this.bytes = bytes.length;
      this.discarded = pending.discarded;
    }
  }
  checkpoint() {
    return this.frames.snapshot();
  }
  partial() {
    return { data: Buffer.concat(this.pending, this.bytes).toString('base64'), discarded: this.discarded };
  }
  push(chunk: Buffer): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline + 1;
      const part = chunk.subarray(start, end);
      if (!this.discarded && this.bytes + part.length > this.bounds.frameBytes) {
        this.discarded = true;
        this.pending = [];
        this.bytes = 0;
        this.frames.line('invalid');
      }
      if (!this.discarded) {
        this.pending.push(Buffer.from(part));
        this.bytes += part.length;
      }
      if (newline >= 0) this.finish(true);
      start = end;
    }
  }
  finish(terminated = false): void {
    try {
      if (this.discarded) this.frames.line('invalid');
      else {
        const text = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(this.pending, this.bytes));
        if (terminated || text.trim()) this.frames.line(text.trimEnd());
      }
    } catch {
      this.frames.line('invalid');
    }
    this.pending = [];
    this.bytes = 0;
    this.discarded = false;
  }
}

function* logChunks(
  file: string,
  readBytes: number,
  cursor = { offset: 0, identity: '' },
  workBytes = Infinity,
  observationWork?: ObservationWork,
): Generator<Buffer, boolean> {
  safeDispatchPath(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    const identity = `${stat.dev}:${stat.ino}`;
    if (!stat.isFile() || (cursor.identity && cursor.identity !== identity) || stat.size < BigInt(cursor.offset))
      throw new Error('The provider output was replaced.');
    cursor.identity = identity;
    const end = Math.min(Number(stat.size), cursor.offset + workBytes);
    const buffer = Buffer.alloc(readBytes);
    while (cursor.offset < end) {
      const length = Math.min(buffer.length, end - cursor.offset, observationWork?.remaining ?? Infinity);
      if (length <= 0 || (observationWork && !observationWork.reserve(length))) return false;
      const count = fs.readSync(fd, buffer, 0, length, cursor.offset);
      if (!count) throw new Error('The provider output changed during the read.');
      cursor.offset += count;
      yield buffer.subarray(0, count);
    }
    const current = fs.lstatSync(file, { bigint: true });
    if (
      current.isSymbolicLink() ||
      `${current.dev}:${current.ino}` !== identity ||
      current.size < BigInt(cursor.offset)
    )
      throw new Error('The provider output was replaced.');
    return cursor.offset >= Number(stat.size);
  } finally {
    fs.closeSync(fd);
  }
}

const DIAGNOSTIC_BYTES = 64 * 1024;
const DIAGNOSTIC_LINE = 300;
// Each provider prints these refusals before it starts a worker.
const PROVIDER_REFUSALS = { claude: /^Workspace not trusted\./, codex: /^Not inside a trusted directory/ } as const;
const FOREGROUND_UNREFUSED = 'The provider ended without a final response.';
const PROVIDER_MESSAGE = 'Provider message: ';
const REFUSED_REASON = /^(Claude|Codex) refused the launch\. No worker was started\. Provider message: /;

function leadingLog(receipts: DispatchReceipts, id: string, name: 'stdout.log' | 'stderr.log', readBytes: number) {
  const file = receipts.artifact(id, name);
  const parts: Buffer[] = [];
  let read = 0;
  let complete = false;
  try {
    const chunks = logChunks(file, readBytes, { offset: 0, identity: '' }, DIAGNOSTIC_BYTES);
    for (let step = chunks.next(); ; step = chunks.next()) {
      if (step.done) {
        // Bytes appended during the read were not read, so the read is incomplete.
        // oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- The conversion holds if the stat call asks for bigint values.
        complete = step.value && Number(fs.lstatSync(file).size) === read;
        break;
      }
      read += step.value.length;
      parts.push(Buffer.from(step.value));
    }
  } catch {
    complete = false;
  }
  return { text: Buffer.concat(parts).toString('utf8'), complete };
}

// Explains a launch that ended without an acknowledgment or a native turn from the first nonblank stderr line.
// A recognized refusal proves that no worker started only with a nonzero exit, no standard output, and the whole stderr read.
function providerEnding(
  receipts: DispatchReceipts,
  id: string,
  options: StandaloneOptions,
  readBytes: number,
  exitCode: number | null,
  signal: string | null,
  unrefused: string,
): { reason: string; refused: boolean } | null {
  const stderr = leadingLog(receipts, id, 'stderr.log', readBytes);
  const found = stderr.text
    .split('\n')
    .map((line) => line.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())
    .find(Boolean);
  if (!found) return null;
  const message = `${PROVIDER_MESSAGE}${shortenTo(found, DIAGNOSTIC_LINE, '...')}`;
  const stdout = leadingLog(receipts, id, 'stdout.log', readBytes);
  const refused =
    PROVIDER_REFUSALS[options.provider].test(found) &&
    exitCode !== null &&
    exitCode !== 0 &&
    signal === null &&
    stderr.complete &&
    stdout.complete &&
    !stdout.text.trim();
  const provider = options.provider === 'claude' ? 'Claude' : 'Codex';
  return {
    reason: refused ? `${provider} refused the launch. No worker was started. ${message}` : `${unrefused} ${message}`,
    refused,
  };
}

export async function standaloneProcessIdentity(
  pid: number,
  timeoutMs = 5000,
): Promise<{ command: string; commandLine: string; startedAt: string } | null> {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  const deadline = Date.now() + timeoutMs;
  try {
    if (process.platform === 'linux') {
      const before = linuxProcessStart(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
      const command = fs.readlinkSync(`/proc/${pid}/exe`);
      const commandLine = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      const after = linuxProcessStart(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
      if (!before || !after || before.start !== after.start || ['Z', 'X'].includes(after.state)) return null;
      return { command, commandLine, startedAt: `${boot}:${after.start}` };
    }
    if (process.platform === 'win32') {
      const script = `$p=Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; if($p -and $p.CreationDate -and $p.ExecutablePath -and $p.CommandLine){@{command=$p.ExecutablePath;commandLine=$p.CommandLine;startedAt=$p.CreationDate.ToUniversalTime().ToString('o')}|ConvertTo-Json -Compress}`;
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        timeout: Math.max(1, Math.min(5000, deadline - Date.now())),
        maxBuffer: 48 * 1024,
      });
      const row = JSON.parse(stdout);
      return typeof row.command === 'string' && typeof row.commandLine === 'string' && typeof row.startedAt === 'string'
        ? row
        : null;
    }
    if (process.platform === 'darwin') {
      // lstart follows the locale, and macOS ps cuts comm to 16 characters unless it is the last column.
      const read = async (...columns: string[]) => {
        const { stdout } = await execute(
          'ps',
          ['-ww', '-p', String(pid), ...['lstart=', ...columns].flatMap((column) => ['-o', column])],
          {
            env: { ...process.env, LC_ALL: 'C' },
            timeout: Math.max(1, Math.min(5000, deadline - Date.now())),
            maxBuffer: 48 * 1024,
          },
        );
        return /^(.{24})\s+(\S.*)$/.exec(stdout.trim());
      };
      const name = await read('comm=');
      const line = await read('comm=', 'args=');
      if (!name || !line || name[1] !== line[1]) return null;
      const [, startedAt, command] = name;
      // The second read repeats the cut name, so a process that started another program between the reads gives null.
      const cut = `${command.slice(0, 16)} `;
      const commandLine = line[2].slice(cut.length).trim();
      return line[2].startsWith(cut) && commandLine ? { startedAt, command, commandLine } : null;
    }
  } catch {
    /* Missing native identity supplies no process ownership. */
  }
  return null;
}

export interface RegistryClock {
  started: number;
  seen: boolean;
  blockedAt: number | null;
  errors: number;
}
export function registryStep(
  state: RegistryClock,
  snapshot: string | null | { error: string },
  session: string,
  now: number,
): { done: boolean; outcome: DispatchOutcome; reason: string; entry?: any } {
  let rows: any;
  let failure = snapshot && typeof snapshot === 'object' ? snapshot.error : undefined;
  try {
    rows = JSON.parse(typeof snapshot === 'string' ? snapshot : '');
  } catch {
    rows = null;
    failure ??= 'Claude session list contains invalid JSON.';
  }
  const invalidRow = Array.isArray(rows)
    ? rows.findIndex(
        (entry) =>
          !entry ||
          typeof entry !== 'object' ||
          Array.isArray(entry) ||
          ('id' in entry && typeof entry.id !== 'string'),
      )
    : -1;
  if (!Array.isArray(rows) || invalidRow >= 0) {
    const value = invalidRow >= 0 ? rows[invalidRow] : rows;
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    const keys =
      value && typeof value === 'object'
        ? Object.keys(value)
            .slice(0, 6)
            .map((key) => `${JSON.stringify(key.slice(0, 24))}:${typeof value[key]}`)
            .join(', ')
        : '';
    failure ??=
      `Claude returned an invalid session list (top-level ${Array.isArray(rows) ? 'array' : type}${invalidRow >= 0 ? `, row ${invalidRow}: ${type}` : ''}${keys ? `, keys ${keys}` : ''}).`.slice(
        0,
        320,
      );
    state.errors++;
    return {
      done: state.errors >= 3,
      outcome: 'unknown',
      reason: `Claude registry is unavailable. ${failure}`,
    };
  }
  const matches = rows.filter(
    (entry) =>
      typeof entry.id === 'string' &&
      (entry.id === session ||
        (/^[a-f0-9]{8}$/i.test(session) && entry.id.toLowerCase().startsWith(session.toLowerCase()))),
  );
  if (matches.length > 1) return { done: true, outcome: 'unknown', reason: 'Claude session identity is ambiguous.' };
  state.errors = 0;
  if (!matches.length)
    return {
      done: state.seen || now - state.started >= 60_000,
      outcome: 'unknown',
      reason: state.seen
        ? 'Claude left its registry. Worker exit remains unknown.'
        : 'Claude has not appeared in its registry.',
    };
  state.seen = true;
  const entry = matches[0];
  const status = entry.state ?? entry.status;
  if (['working', 'busy', 'starting'].includes(status)) {
    state.blockedAt = null;
    return { done: false, outcome: 'running', reason: 'Claude is working.', entry };
  }
  if (['blocked', 'idle'].includes(status)) {
    state.blockedAt ??= now;
    return {
      done: now - state.blockedAt >= REGISTRY_IDLE_MS,
      outcome: 'needs-input',
      reason: `Claude requires attention (${status}).`,
      entry,
    };
  }
  if (['failed', 'stopped', 'killed', 'error'].includes(status))
    return {
      done: true,
      outcome: status === 'stopped' || status === 'killed' ? 'interrupted' : 'failed',
      reason: `Claude ended with state ${status}.`,
      entry,
    };
  if (status === 'done')
    return {
      done: true,
      outcome: 'unknown',
      reason: 'Claude reports done. Final response evidence is unavailable.',
      entry,
    };
  return { done: true, outcome: 'unknown', reason: 'Claude registry state is unavailable.', entry };
}

export function backgroundIdentity(output: string, name: string): string | null {
  const rows = output
    .split(/\r?\n/)
    .map((line) =>
      /^backgrounded · ([a-f0-9]{8}(?:-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?) · (.*)$/i.exec(line),
    );
  const matches = rows.filter((row) => row && row[2] === name);
  return matches.length === 1 ? matches[0]![1].toLowerCase() : null;
}

export function bindBackgroundLaunch(
  receipts: DispatchReceipts,
  id: string,
  ending: { exitCode: number | null; signal: string | null; backgroundOutput: string; timedOut?: boolean },
): string | null {
  const options = receipts.launch(id).standalone;
  if (!options || options.provider !== 'claude' || !options.background) return null;
  const backgroundId =
    ending.exitCode === 0 && ending.signal === null && !ending.timedOut
      ? backgroundIdentity(ending.backgroundOutput, options.name)
      : null;
  if (backgroundId) receipts.background(id, backgroundId);
  return backgroundId;
}

export function backgroundCommand(receipts: DispatchReceipts, id: string, action: 'logs' | 'attach' | 'stop' | 'rm') {
  const launch = receipts.launch(id);
  requireBackgroundContext(launch.standalone);
  const backgroundId = receipts.background(id);
  if (!backgroundId) throw new Error('The Claude background launch identity is unavailable.');
  const options = launch.standalone!;
  const offset = options.args.indexOf('--bg');
  if (offset < 0) throw new Error('The Claude background launch command is unavailable.');
  if (action === 'rm')
    throw new Error(
      'Claude record removal is unavailable until conversation and directory preservation is established.',
    );
  return { command: options.command, args: [...options.args.slice(0, offset), action, backgroundId], cwd: options.cwd };
}

function requireBackgroundContext(options: StandaloneOptions | undefined): void {
  if (
    !options?.env ||
    !Object.hasOwn(options.env, 'CLAUDE_CONFIG_DIR') ||
    !options.env.ARC_PROJECTS_ROOT ||
    !path.isAbsolute(options.env.ARC_PROJECTS_ROOT)
  )
    throw new Error('The original Claude configuration is unavailable. Saved reports remain readable.');
}

// The input for a provider that draws in this terminal, or undefined without a terminal. On Windows, the editor executable that
// runs this CLI as Node keeps its terminal output and loses its terminal input, so the console supplies the input.
export function terminalInput(
  platform = process.platform,
  terminal = { input: process.stdin.isTTY, output: process.stdout.isTTY },
  open: (file: string, flags: string) => number = fs.openSync,
): 'inherit' | number | undefined {
  if (!terminal.output) return undefined;
  if (terminal.input) return 'inherit';
  if (platform !== 'win32') return undefined;
  try {
    return open('\\\\.\\CONIN$', 'r+');
  } catch {
    return undefined;
  }
}

// Without a terminal, Claude ends an attach at once with exit code 0.
function attachInput(): 'inherit' | number {
  const input = terminalInput();
  if (input === undefined) throw new Error('Attach needs a terminal. Run this command in a terminal window.');
  return input;
}

export async function runBackgroundManagement(
  action: 'logs' | 'attach' | 'stop' | 'rm',
  args: string[],
  receipts = new DispatchReceipts(),
  input: () => 'inherit' | number = attachInput,
): Promise<string> {
  if (args.length !== 1) throw new Error(`Usage: arc dispatch ${action} LAUNCH_ID`);
  const id = args[0];
  const plan = backgroundCommand(receipts, id, action);
  const stdin = action === 'attach' ? input() : 'inherit';
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(plan.command, plan.args, {
        cwd: plan.cwd,
        env: standaloneEnvironment(receipts.launch(id).standalone!),
        windowsHide: true,
        stdio: [stdin, 'inherit', 'inherit'],
      });
      child.once('error', reject);
      child.once('close', (code, signal) =>
        code === 0 && !signal ? resolve() : reject(new Error(`Claude ${action} did not complete successfully.`)),
      );
    });
  } finally {
    if (typeof stdin === 'number') fs.closeSync(stdin);
  }
  return JSON.stringify({ launchId: id, provider: 'claude', action, status: 'completed' });
}

export function readNativeReport(file: string): string | null {
  try {
    safeDispatchPath(file);
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(descriptor, { bigint: true });
      if (!stat.isFile() || stat.size > BigInt(REPORT_BYTES)) return null;
      const bytes = Buffer.alloc(REPORT_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = fs.readSync(descriptor, bytes, length, bytes.length - length, null);
        if (!count) break;
        length += count;
      }
      const current = fs.lstatSync(file, { bigint: true });
      if (length > REPORT_BYTES || current.dev !== stat.dev || current.ino !== stat.ino || current.isSymbolicLink())
        return null;
      const text = new TextDecoder('utf8', { fatal: true }).decode(bytes.subarray(0, length));
      return text.trim() ? text : null;
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    return null;
  }
}

export class ObservationWork {
  remaining: number;
  exhausted = false;
  cancelled = false;
  constructor(
    readonly deadline: number,
    readonly runtime: ObservationRuntime,
    bytes: number,
  ) {
    this.remaining = bytes;
    runtime.signal?.addEventListener(
      'abort',
      () => {
        this.cancelled = true;
      },
      { once: true },
    );
    this.cancelled = runtime.signal?.aborted ?? false;
  }
  reserve(bytes: number): boolean {
    if (this.cancelled || this.exhausted || this.runtime.now() >= this.deadline || bytes > this.remaining) {
      this.exhausted = true;
      return false;
    }
    this.remaining -= bytes;
    return true;
  }
}
type WitnessState = 'pending' | 'ready' | 'refused' | 'exhausted';
export function sourceDigest(file: string, platform = process.platform): Buffer {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const resolved = paths.resolve(file);
  return createHash('sha256')
    .update(platform === 'win32' ? resolved.toLowerCase() : resolved)
    .digest();
}

export async function nativeSourceWitness(
  receipts: DispatchReceipts,
  id: string,
  options: StandaloneOptions,
  prompt: string,
  bounds: ReadBounds,
  runtime: ObservationRuntime,
  deadline: number,
  recovery: boolean,
  work: ObservationWork,
) {
  const foreground = options.provider === 'claude' && !options.background;
  if (foreground && !recovery) return async (_sessionId: string): Promise<WitnessState> => 'ready';
  const paths = (runtime.platform ?? process.platform) === 'win32' ? path.win32 : path.posix;
  const context = standaloneContext(standaloneEnvironment(options), options.cwd, runtime.platform);
  const root =
    options.provider === 'claude'
      ? paths.join(context.ARC_PROJECTS_ROOT!, projectSlug(options.cwd))
      : context.ARC_CODEX_ROOT!;
  const spend = (bytes: number) => {
    if (!work.reserve(bytes)) throw new Error('Session source observation reached its limit.');
  };
  const catalog = async () => {
    const readDirectory = async (dir: string) => {
      const entries: fs.Dirent[] = [];
      const handle = await fs.promises.opendir(dir);
      try {
        for await (const entry of handle) {
          spend(128 + Buffer.byteLength(paths.join(dir, entry.name)));
          entries.push(entry);
        }
      } finally {
        await handle.close().catch(() => {});
      }
      return entries;
    };
    if (options.provider === 'codex') {
      const found = await enumerateRolloutFilesAsync(root, undefined, readDirectory);
      if (!found || found.status !== 'complete' || work.exhausted || runtime.now() >= deadline)
        throw new Error('Session sources are unavailable.');
      return [...found.files];
    }
    try {
      return (await readDirectory(root))
        .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
        .map((entry) => paths.join(root, entry.name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  };
  let baseline: ReturnType<DispatchReceipts['sourceBaseline']> = null;
  try {
    baseline = receipts.sourceBaseline(id);
    if (!baseline && !recovery && !foreground) {
      const preparation = { root, ancestor: root, directory: '0:0', cwd: options.cwd };
      try {
        let ancestor = root;
        while (!fs.existsSync(ancestor)) {
          const parent = paths.dirname(ancestor);
          if (parent === ancestor) throw new Error('Session source root is unavailable.');
          ancestor = parent;
        }
        safeDispatchPath(ancestor, runtime.platform);
        const stat = fs.statSync(ancestor, { bigint: true });
        preparation.ancestor = ancestor;
        preparation.directory = `${stat.dev}:${stat.ino}`;
        preparation.cwd = fs.realpathSync.native(options.cwd);
        safeDispatchPath(root, runtime.platform);
        const files = await catalog();
        const file = receipts.artifact(id, 'source-paths.bin');
        const fd = fs.openSync(file, 'wx', 0o600);
        const digest = createHash('sha256');
        try {
          for (let index = 0; index < files.length; index++) {
            spend(Buffer.byteLength(files[index]) + 32);
            const bytes = sourceDigest(files[index], runtime.platform);
            fs.writeSync(fd, bytes);
            digest.update(bytes);
            if (index % 256 === 0) await runtime.yield();
          }
          const binary = fs.fstatSync(fd, { bigint: true });
          baseline = {
            ...preparation,
            state: 'ready',
            binary: {
              file,
              identity: `${binary.dev}:${binary.ino}`,
              bytes: files.length * 32,
              count: files.length,
              sha256: digest.digest('hex'),
            },
          };
        } finally {
          fs.closeSync(fd);
        }
        receipts.sourceBaseline(id, baseline);
      } catch {
        baseline = { ...preparation, state: 'unavailable' };
        receipts.sourceBaseline(id, baseline);
      }
    }
  } catch {
    // A missing retained witness supplies no historical exclusion evidence.
    baseline = null;
  }
  if (foreground) {
    try {
      if (receipts.startup(id)) return async (_sessionId: string): Promise<WitnessState> => 'ready';
      const held = receipts.sourceCandidate(id);
      if (held) baseline = { root, ancestor: held.ancestor, directory: held.directory, cwd: held.cwd, state: 'ready' };
    } catch {
      baseline = null;
    }
  }
  const excluded = async (file: string) => {
    const held = baseline?.binary;
    if (!held) throw new Error('The original session source is unavailable.');
    safeDispatchPath(held.file);
    const fd = fs.openSync(held.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const before = fs.fstatSync(fd, { bigint: true });
      if (`${before.dev}:${before.ino}` !== held.identity || Number(before.size) !== held.bytes)
        throw new Error('The original session source was replaced.');
      const digest = createHash('sha256');
      const needle = sourceDigest(file, runtime.platform);
      const buffer = Buffer.alloc(READ_BYTES);
      let found = false;
      for (let offset = 0; offset < held.bytes;) {
        const length = Math.min(buffer.length, held.bytes - offset);
        spend(length);
        const count = fs.readSync(fd, buffer, 0, length, offset);
        if (count !== length) throw new Error('The original session source changed.');
        digest.update(buffer.subarray(0, count));
        for (let at = 0; at < count; at += 32) if (buffer.subarray(at, at + 32).equals(needle)) found = true;
        offset += count;
        await runtime.yield();
      }
      const after = fs.lstatSync(held.file, { bigint: true });
      if (!isDeepStrictEqual(revisionOf(before), revisionOf(after)) || digest.digest('hex') !== held.sha256)
        throw new Error('The original session source changed.');
      return found;
    } finally {
      fs.closeSync(fd);
    }
  };
  let pending = Promise.resolve();
  let validated = false;
  return (sessionId: string): Promise<WitnessState> => {
    const check = async () => {
      validated = false;
      if (!baseline || baseline.state !== 'ready' || work.exhausted || receipts.startupRefused(id)) return;
      try {
        if (!foreground) receipts.sourceBaseline(id);
        const parent = fs.statSync(baseline.ancestor, { bigint: true });
        safeDispatchPath(root, runtime.platform);
        if (
          baseline.root !== root ||
          `${parent.dev}:${parent.ino}` !== baseline.directory ||
          fs.realpathSync.native(options.cwd) !== baseline.cwd
        ) {
          receipts.startupRefused(id, true);
          return;
        }
        const accepted = receipts.startup(id);
        if (accepted) {
          receipts.sourceCandidate(id);
          if (!foreground && (await excluded(accepted.file))) return;
          validated = true;
          return;
        }
        const files = (foreground ? [paths.join(root, `${sessionId}.jsonl`)] : await catalog()).filter((file) =>
          options.provider === 'claude'
            ? paths.basename(file) === `${sessionId}.jsonl`
            : file.toLowerCase().endsWith(`-${sessionId.toLowerCase()}.jsonl`),
        );
        if (files.length > 1) {
          receipts.startupRefused(id, true);
          return;
        }
        const file = files[0];
        if (!file) return;
        if (!foreground && (await excluded(file))) {
          receipts.startupRefused(id, true);
          return;
        }
        safeDispatchPath(file, runtime.platform);
        const ancestor = paths.dirname(file);
        const directory = fs.statSync(ancestor, { bigint: true });
        const candidate = receipts.sourceCandidate(id);
        if (candidate && !(await startupContinuous(receipts, id, options, bounds, runtime, deadline, candidate, work)))
          return;
        const limit = options.provider === 'codex' ? CODEX_OPENING_BYTES : bounds.frameBytes;
        let bytes = Buffer.alloc(0);
        let identity = '';
        let revision: ReturnType<typeof revisionOf> | null = null;
        let matches = false;
        while (bytes.length < limit) {
          const qualified = readQualifiedOpening(file, (fd) => {
            const stat = fs.fstatSync(fd, { bigint: true });
            const length = Math.min(
              bounds.readBytes,
              READ_BYTES,
              limit - bytes.length,
              Math.max(0, Number(stat.size) - bytes.length),
            );
            spend(length);
            const buffer = Buffer.alloc(length);
            const count = fs.readSync(fd, buffer, 0, length, bytes.length);
            return { identity: `${stat.dev}:${stat.ino}`, bytes: buffer.subarray(0, count), size: Number(stat.size) };
          });
          if (!qualified) return;
          if (revision && !isDeepStrictEqual(revision, qualified.revision)) return;
          revision = qualified.revision;
          identity = qualified.value.identity;
          bytes = Buffer.concat([bytes, qualified.value.bytes]);
          if (!candidate && bytes.length && !receipts.sourceCandidate(id))
            receipts.sourceCandidate(id, {
              file,
              identity,
              ancestor,
              directory: `${directory.dev}:${directory.ino}`,
              cwd: baseline.cwd,
              bytes: bytes.length,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            });
          if (!qualified.value.bytes.length) return;
          const end = bytes.indexOf(10);
          if (options.provider === 'codex') {
            if (end >= 0 || (bytes.length === qualified.value.size && bytes.length < CODEX_OPENING_BYTES)) {
              try {
                const meta = openingRecordOf(
                  new TextDecoder('utf8', { fatal: true }).decode(end >= 0 ? bytes.subarray(0, end) : bytes),
                );
                matches =
                  meta?.sessionId === sessionId && !!meta.cwd && fs.realpathSync.native(meta.cwd) === baseline.cwd;
              } catch {
                return;
              }
              break;
            }
          } else if (end >= 0) {
            for (const line of bytes.subarray(0, bytes.lastIndexOf(10)).toString('utf8').split('\n')) {
              const row = JSON.parse(line);
              if (row.type !== 'user' || (row.isMeta && isSlashPrompt(prompt))) continue;
              const content = row.message?.content;
              const text =
                typeof content === 'string'
                  ? content
                  : Array.isArray(content) &&
                      content.every((part) => part?.type === 'text' && typeof part.text === 'string')
                    ? content.map((part) => part.text).join('\n')
                    : null;
              matches =
                row.sessionId === sessionId &&
                row.message?.role === 'user' &&
                !row.isSidechain &&
                !row.isMeta &&
                !!row.uuid &&
                typeof row.cwd === 'string' &&
                fs.realpathSync.native(row.cwd) === baseline.cwd &&
                text !== null &&
                launchPromptMatches(text, prompt);
              if (!matches) receipts.startupRefused(id, true);
              break;
            }
            if (matches) break;
          }
          if (bytes.length >= qualified.value.size) return;
          await runtime.yield();
        }
        if (!matches) return;
        const first = candidate ?? receipts.sourceCandidate(id);
        if (
          first &&
          (identity !== first.identity ||
            bytes.length < first.bytes ||
            createHash('sha256').update(bytes.subarray(0, first.bytes)).digest('hex') !== first.sha256)
        ) {
          receipts.startupRefused(id, true);
          return;
        }
        const complete = {
          file,
          identity,
          ancestor,
          directory: `${directory.dev}:${directory.ino}`,
          cwd: baseline.cwd,
          bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        };
        if (await startupContinuous(receipts, id, options, bounds, runtime, deadline, complete, work)) {
          receipts.startup(id, complete);
          validated = true;
        }
      } catch {
        /* Missing or incomplete sources retain pending evidence. */
      }
    };
    pending = pending
      .then(async () => {
        await check();
        if (receipts.startup(id))
          validated =
            (await startupContinuous(receipts, id, options, bounds, runtime, deadline, undefined, work)) && validated;
      })
      .catch(() => {});
    return pending.then(() => {
      try {
        return receipts.startupRefused(id)
          ? 'refused'
          : work.exhausted || work.remaining <= 0 || runtime.now() >= deadline
            ? 'exhausted'
            : receipts.startup(id) && validated
              ? 'ready'
              : baseline?.state === 'ready'
                ? 'pending'
                : 'exhausted';
      } catch {
        return 'exhausted';
      }
    });
  };
}

// A new native user record binds the print launch before its final stdout arrives.
function claudeStartup(
  options: StandaloneOptions,
  prompt: string,
  bounds: ReadBounds,
  retain: (evidence: StandaloneStartup) => void,
  work?: ObservationWork,
  retainCandidate?: (evidence: StandaloneStartup) => void,
) {
  if (options.provider !== 'claude' || options.background || !options.sessionHint || !options.env?.ARC_PROJECTS_ROOT)
    return null;
  const file = path.join(options.env.ARC_PROJECTS_ROOT, projectSlug(options.cwd), `${options.sessionHint}.jsonl`);
  let ancestor = path.dirname(file);
  let directory: string;
  let cwd: string;
  try {
    try {
      fs.lstatSync(file);
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    while (true) {
      try {
        fs.lstatSync(ancestor);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
        ancestor = path.dirname(ancestor);
      }
    }
    safeDispatchPath(ancestor);
    const stat = fs.statSync(ancestor, { bigint: true });
    directory = `${stat.dev}:${stat.ino}`;
    cwd = fs.realpathSync.native(options.cwd);
  } catch {
    return null;
  }
  let identity: string | null = null;
  let opening = Buffer.alloc(0);
  let parsed = 0;
  let accepted = false;
  let refused = false;
  return (): string | null => {
    if (refused) return null;
    try {
      safeDispatchPath(file);
      const parent = fs.statSync(ancestor, { bigint: true });
      if (`${parent.dev}:${parent.ino}` !== directory || fs.realpathSync.native(options.cwd) !== cwd) {
        refused = true;
        return null;
      }
      const qualified = readQualifiedOpening(file, (fd) => {
        const stat = fs.fstatSync(fd, { bigint: true });
        const current = `${stat.dev}:${stat.ino}`;
        if ((identity && current !== identity) || stat.size < BigInt(opening.length)) return { refused: true };
        const buffer = Buffer.alloc(Math.min(bounds.readBytes, READ_BYTES));
        let offset = 0;
        while (offset < opening.length) {
          const length = Math.min(buffer.length, opening.length - offset);
          if (work && !work.reserve(length)) return { refused: false };
          const count = fs.readSync(fd, buffer, 0, length, offset);
          if (!count || !buffer.subarray(0, count).equals(opening.subarray(offset, offset + count)))
            return { refused: true };
          offset += count;
        }
        const length = Math.min(buffer.length, Number(stat.size) - offset);
        if (!accepted && work && !work.reserve(length)) return { refused: false };
        const count = accepted ? 0 : fs.readSync(fd, buffer, 0, length, offset);
        return { refused: false, identity: current, bytes: Buffer.from(buffer.subarray(0, count)) };
      });
      safeDispatchPath(file);
      if (!qualified) return null;
      if (qualified.value.refused) {
        refused = true;
        return null;
      }
      if (!qualified.value.identity || !qualified.value.bytes) return null;
      identity = qualified.value.identity;
      if (accepted) return options.sessionHint;
      opening = Buffer.concat([opening, qualified.value.bytes]);
      if (opening.length && retainCandidate) {
        retainCandidate({
          file,
          identity,
          ancestor,
          directory,
          cwd,
          bytes: opening.length,
          sha256: createHash('sha256').update(opening).digest('hex'),
        });
        retainCandidate = undefined;
      }
      if (opening.length > bounds.frameBytes) {
        refused = true;
        return null;
      }
      while (true) {
        const end = opening.indexOf(10, parsed);
        if (end < 0) return null;
        const row = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(opening.subarray(parsed, end)));
        parsed = end + 1;
        if (row.type !== 'user' || (row.isMeta && isSlashPrompt(prompt))) continue;
        const content = row.message?.content;
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content) && content.every((part) => part?.type === 'text' && typeof part.text === 'string')
              ? content.map((part) => part.text).join('\n')
              : null;
        accepted =
          row.sessionId === options.sessionHint &&
          row.message?.role === 'user' &&
          !row.isSidechain &&
          !row.isMeta &&
          typeof row.uuid === 'string' &&
          !!row.uuid &&
          typeof row.cwd === 'string' &&
          fs.realpathSync.native(row.cwd) === cwd &&
          text !== null &&
          launchPromptMatches(text, prompt);
        refused = !accepted;
        if (accepted)
          retain({
            file,
            identity,
            ancestor,
            directory,
            cwd,
            bytes: opening.length,
            sha256: createHash('sha256').update(opening).digest('hex'),
          });
        return accepted ? options.sessionHint : null;
      }
    } catch (error) {
      if (identity || (error as NodeJS.ErrnoException).code !== 'ENOENT') refused = true;
      return null;
    }
  };
}

// The path of the accepted transcript still leads through the folders that the launch recorded.
function startupInPlace(held: StandaloneStartup, options: StandaloneOptions, runtime: ObservationRuntime): boolean {
  safeDispatchPath(held.file, runtime.platform);
  const parent = fs.statSync(held.ancestor, { bigint: true });
  return `${parent.dev}:${parent.ino}` === held.directory && fs.realpathSync.native(options.cwd) === held.cwd;
}

// Reads the recorded reasons of blocked calls in one pass of the transcript that the launch accepted. The pass checks
// the folders before and after it, the file identity and an unchanged revision at each slice, and the digest of the
// opening. It does not compare the revision again after the last slice. Any failure gives no reason and refuses
// nothing. It runs after the last source check, never exhausts the shared work, and stops at the first check after its
// deadline, which is at most half of the time left.
async function denialReasons(
  receipts: DispatchReceipts,
  id: string,
  final: FinalObservation,
  options: StandaloneOptions,
  bounds: ReadBounds,
  runtime: ObservationRuntime,
  work: ObservationWork,
): Promise<Map<string, string | null>> {
  const none = new Map<string, string | null>();
  const wanted = new Set(final.blocked?.calls.flatMap((call) => call.id ?? []));
  if (!wanted.size) return none;
  try {
    const held = receipts.startup(id);
    if (!held || receipts.startupRefused(id) || !startupInPlace(held, options, runtime)) return none;
    const started = runtime.now();
    const deadline = started + Math.min(DENIAL_READ_MS, (work.deadline - started) / 2);
    const found = new Map<string, string | null>();
    const stopped = () => work.cancelled || runtime.now() >= deadline;
    const inspect = (line: Buffer) => {
      if (!line.includes('"toolDenialKind"')) return;
      const named = [...wanted].filter((call) => !found.has(call) && line.includes(call));
      if (!named.length) return;
      let row;
      try {
        row = JSON.parse(line.toString('utf8'));
      } catch {
        return;
      }
      if (row?.sessionId !== final.sessionId) return;
      for (const call of named) {
        const reason = claudeDenialReason(row, call);
        if (reason) found.set(call, reason);
      }
    };
    const buffer = Buffer.alloc(Math.min(bounds.readBytes, READ_BYTES));
    const opening = createHash('sha256');
    let partial: Buffer[] = [];
    let partialBytes = 0;
    let offset = 0;
    let revision: ReturnType<typeof revisionOf> | null = null;
    while (true) {
      if (stopped()) return none;
      const qualified = readQualifiedOpening(held.file, (fd) => {
        const stat = fs.fstatSync(fd, { bigint: true });
        const left = Number(stat.size) - offset;
        if (`${stat.dev}:${stat.ino}` !== held.identity || stat.size < BigInt(held.bytes) || left > work.remaining)
          return null;
        const length = Math.min(buffer.length, left);
        if (length && !work.reserve(length)) return null;
        return { count: length && fs.readSync(fd, buffer, 0, length, offset), left };
      });
      if (!qualified || (revision && !isDeepStrictEqual(revision, qualified.revision))) return none;
      revision = qualified.revision;
      const { count, left } = qualified.value;
      if (left && !count) return none;
      const chunk = buffer.subarray(0, count);
      if (offset < held.bytes) opening.update(chunk.subarray(0, held.bytes - offset));
      offset += count;
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        if (partialBytes + end - start <= DENIAL_LINE_BYTES)
          inspect(Buffer.concat([...partial, chunk.subarray(start, end)]));
        partial = [];
        partialBytes = 0;
        start = end + 1;
      }
      partialBytes += count - start;
      if (partialBytes > DENIAL_LINE_BYTES) partial = [];
      else if (start < count) partial.push(Buffer.from(chunk.subarray(start)));
      if (count === left || (found.size === wanted.size && offset >= held.bytes)) break;
      await runtime.yield();
    }
    return opening.digest('hex') === held.sha256 &&
      startupInPlace(held, options, runtime) &&
      !receipts.startupRefused(id) &&
      !stopped()
      ? found
      : none;
  } catch {
    return none;
  }
}

async function startupContinuous(
  receipts: DispatchReceipts,
  id: string,
  options: StandaloneOptions,
  bounds: ReadBounds,
  runtime: ObservationRuntime,
  deadline: number,
  candidate?: StandaloneStartup,
  sharedWork?: ObservationWork,
): Promise<boolean> {
  const refuse = () => {
    receipts.startupRefused(id, true);
    return false;
  };
  try {
    if (receipts.startupRefused(id)) return false;
    const held = candidate ?? receipts.startup(id) ?? receipts.sourceCandidate(id);
    if (!held) return true;
    const checkPaths = () => startupInPlace(held, options, runtime);
    if (!checkPaths()) return refuse();
    const buffer = Buffer.alloc(Math.min(bounds.readBytes, READ_BYTES));
    const work = sharedWork ?? new ObservationWork(deadline, runtime, bounds.workBytes ?? 64 * 1024 * 1024);
    while (runtime.now() < deadline) {
      if (work.exhausted || work.remaining <= 0) return false;
      const digest = createHash('sha256');
      let offset = 0;
      let refused = false;
      let revision: ReturnType<typeof revisionOf> | null = null;
      let retry = false;
      do {
        let count = 0;
        const qualified = readQualifiedOpening(held.file, (fd) => {
          const stat = fs.fstatSync(fd, { bigint: true });
          if (`${stat.dev}:${stat.ino}` !== held.identity || stat.size < BigInt(held.bytes)) {
            refused = true;
            return false;
          }
          if (runtime.now() >= deadline) return false;
          const length = Math.min(buffer.length, held.bytes - offset, work.remaining);
          if (length <= 0) return false;
          // Reserve every requested byte, including reads whose source qualification fails.
          if (!work.reserve(length)) return false;
          count = fs.readSync(fd, buffer, 0, length, offset);
          if (!count) return false;
          digest.update(buffer.subarray(0, count));
          offset += count;
          return true;
        });
        if (refused) return refuse();
        if (runtime.now() >= deadline || !count) return false;
        if (!qualified?.value || (revision && !isDeepStrictEqual(revision, qualified.revision))) {
          retry = true;
          break;
        }
        revision = qualified.revision;
        if (offset < held.bytes) {
          await runtime.yield();
          if (runtime.now() >= deadline) return false;
        }
      } while (offset < held.bytes);
      if (!retry) {
        if (runtime.now() >= deadline) return false;
        const final = readQualifiedOpening(held.file, (fd) => {
          const stat = fs.fstatSync(fd, { bigint: true });
          if (`${stat.dev}:${stat.ino}` !== held.identity || stat.size < BigInt(held.bytes)) refused = true;
          return true;
        });
        if (refused) return refuse();
        if (runtime.now() >= deadline) return false;
        if (final && isDeepStrictEqual(revision, final.revision)) {
          if (!checkPaths()) return refuse();
          if (runtime.now() >= deadline) return false;
          return digest.digest('hex') === held.sha256 || refuse();
        }
      }
      if (work.exhausted || work.remaining <= 0) return false;
      await runtime.yield();
    }
    return false;
  } catch (error) {
    if (String(error).includes('The dispatch path is redirected.')) return refuse();
    return false;
  }
}

export async function observeProcess(
  child: ChildProcess,
  options: StandaloneOptions,
  onIdentity: (id: string) => void,
  stdout: number,
  stderr: number,
  readLogs?: (cursor?: { offset: number; identity: string }) => Iterable<Buffer>,
  bounds = READ_BOUNDS,
  runtime = OBSERVATION_RUNTIME,
  startupIdentity?: (() => string | null) | null,
  sharedWork?: ObservationWork,
  originalDeadline?: number,
  slashLaunch = false,
): Promise<{
  exitCode: number | null;
  signal: string | null;
  frames: StandaloneFrames;
  backgroundOutput: string;
  timedOut?: boolean;
}> {
  const stream = new FrameStream(options, bounds, slashLaunch);
  const frames = stream.frames;
  let backgroundOutput = '';
  const feed = (chunk: Buffer) => {
    if (!readLogs) fs.writeSync(stdout, chunk);
    if (options.background) {
      if (Buffer.byteLength(backgroundOutput) + chunk.length <= 48 * 1024) backgroundOutput += chunk.toString('utf8');
      return;
    }
    stream.push(chunk);
    const state = frames.snapshot();
    if (!state.invalid && !state.conflict && state.sessionId) onIdentity(state.sessionId);
  };
  child.stdout?.on('data', feed);
  child.stderr?.on('data', (chunk: Buffer) => {
    fs.writeSync(stderr, chunk);
    if (options.background && Buffer.byteLength(backgroundOutput) + chunk.length <= 48 * 1024)
      backgroundOutput += chunk.toString('utf8');
  });
  // The supervisor publishes startup identity. The launching command only reads it.
  const startup = new FrameStream(options, bounds, slashLaunch);
  const startupCursor = { offset: 0, identity: '' };
  const identityTimer: ReturnType<typeof setInterval> | null =
    (readLogs && options.provider === 'codex' && !options.background) || startupIdentity
      ? setInterval(() => {
          try {
            if (startupIdentity) {
              const sessionId = startupIdentity();
              if (sessionId) {
                onIdentity(sessionId);
                clearInterval(identityTimer!);
              }
              return;
            }
            for (const bytes of readLogs!(startupCursor)) startup.push(bytes);
            const state = startup.checkpoint();
            if (state.invalid || state.conflict) clearInterval(identityTimer!);
            else if (state.sessionId) {
              onIdentity(state.sessionId);
              clearInterval(identityTimer!);
            }
          } catch {
            clearInterval(identityTimer!);
          }
        }, 100)
      : null;
  const deadline = originalDeadline ?? sharedWork?.deadline ?? runtime.now() + options.deadlineMs;
  return new Promise((resolve, reject) => {
    let settled = false;
    let ending: { exitCode: number | null; signal: string | null } | null = null;
    const timeout = () => {
      if (settled) return;
      settled = true;
      child.unref();
      if (identityTimer) clearInterval(identityTimer);
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: ending?.exitCode ?? null,
        signal: ending?.signal ?? null,
        frames,
        backgroundOutput,
        timedOut: true,
      });
    };
    const timer = readLogs ? setTimeout(timeout, Math.max(0, deadline - runtime.now())) : null;
    child.once('error', (error) => {
      if (identityTimer) clearInterval(identityTimer);
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(error);
    });
    // oxlint-disable-next-line typescript/no-misused-promises -- The handler cannot reject: its reads sit in a try block and `finish` catches its own errors.
    child.once('close', async (exitCode, signal) => {
      if (identityTimer) clearInterval(identityTimer);
      if (settled) return;
      ending = { exitCode, signal };
      if (readLogs) {
        let work = 0;
        try {
          const chunks = readLogs()[Symbol.iterator]();
          for (let step = chunks.next(); ; step = chunks.next()) {
            if (step.done) {
              if (step.value === false) timeout();
              break;
            }
            const bytes = step.value;
            if (settled || runtime.now() >= deadline || work + bytes.length > (bounds.workBytes ?? 64 * 1024 * 1024)) {
              timeout();
              chunks.return?.();
              break;
            }
            feed(bytes);
            work += bytes.length;
            await runtime.yield();
          }
        } catch {
          frames.line('invalid');
        }
      }
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (!options.background) stream.finish();
      resolve({ exitCode, signal, frames, backgroundOutput });
    });
  });
}

async function registry(options: StandaloneOptions, remaining = 20_000): Promise<string | { error: string }> {
  requireBackgroundContext(options);
  // The launch's leading package script remains part of registry commands.
  const offset = options.args.findIndex((arg) => arg === '--bg');
  try {
    return (
      await execute(options.command, [...options.args.slice(0, offset), 'agents', '--json'], {
        cwd: options.cwd,
        env: standaloneEnvironment(options),
        windowsHide: true,
        timeout: Math.max(1, Math.min(20_000, remaining)),
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
      })
    ).stdout;
  } catch (error) {
    const failed = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
    /* oxlint-disable typescript/no-unnecessary-type-conversion -- The conversion holds if the error code type widens. */
    const detail = failed.killed
      ? 'Claude session list timed out.'
      : typeof failed.code === 'number'
        ? `Claude session list exited with code ${failed.code}.`
        : `Claude session list could not start (${String(failed.code ?? 'unknown').slice(0, 64)}).`;
    /* oxlint-enable typescript/no-unnecessary-type-conversion */
    const stderr = typeof failed.stderr === 'string' ? failed.stderr.slice(0, 320).replace(/\s+/g, ' ').trim() : '';
    return { error: detail + (stderr ? ` ${stderr}` : '') };
  }
}

function savedBackground(
  options: StandaloneOptions,
  sessionId: string | null,
  prompt: string,
): FinalObservation | null {
  if (!sessionId || !DISPATCH_ID.test(sessionId) || !options.env?.ARC_PROJECTS_ROOT) return null;
  const file = path.join(options.env.ARC_PROJECTS_ROOT, projectSlug(options.cwd), `${sessionId}.jsonl`);
  try {
    const revision = revisionOf(fs.statSync(file, { bigint: true }));
    const source = { ...revision, file, sessionId, agent: 'claude' } as SessionFile;
    const response = savedDispatchResponse(source, '1');
    if (
      !response?.finished ||
      !response.prompt ||
      !launchPromptMatches(response.prompt, cleanPrompt(prompt)) ||
      !response.responseIds.length
    )
      return null;
    const text = response.text.trim() && Buffer.byteLength(response.text) <= REPORT_BYTES ? response.text : null;
    return {
      sessionId,
      outcome: response.interrupted ? 'interrupted' : response.failed ? 'failed' : 'succeeded',
      availability: text ? 'available' : 'unavailable',
      text,
      evidence: {
        provider: 'claude',
        sessionId,
        source: file,
        responseIds: response.responseIds,
        promptSha256: payloadSha256(response.prompt),
        finished: true,
      },
    };
  } catch {
    return null;
  }
}

// What the saved transcript of a slash launch shows. A file Arc cannot read counts as model work, so the launch keeps
// its normal path. A missing file counts as none, because a command that the harness rejects writes no transcript.
function commandEvidence(
  options: StandaloneOptions,
  sessionId: string | null,
): 'model work' | 'no model work' | 'local output' {
  const root = options.env?.ARC_PROJECTS_ROOT;
  if (!root) return 'model work';
  if (!sessionId || !DISPATCH_ID.test(sessionId)) return 'no model work';
  const file = path.join(root, projectSlug(options.cwd), `${sessionId}.jsonl`);
  try {
    if (fs.statSync(file).size > REPORT_BYTES) return 'model work';
    const rows = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    if (rows.some((row) => row.type === 'assistant')) return 'model work';
    return rows.some((row) => claudeLocalAnswer(row)) ? 'local output' : 'no model work';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no model work' : 'model work';
  }
}

async function observeBackground(
  receipts: DispatchReceipts,
  id: string,
  observation: StandaloneObservation,
  options: StandaloneOptions,
  prompt: string,
  publishObservation: () => Promise<boolean>,
  capture: ReturnType<typeof liveLogCapture> | undefined,
  witness: ((sessionId: string) => Promise<WitnessState>) | undefined,
  runtime: ObservationRuntime,
  deadline: number,
  work: ObservationWork,
): Promise<FinalObservation> {
  const backgroundId = receipts.background(id);
  if (!backgroundId) throw new Error('The Claude background launch identity is unavailable.');
  const started = runtime.now();
  const state: RegistryClock = { started, seen: false, blockedAt: null, errors: 0 };
  const slash = isSlashPrompt(prompt);
  let idleSince: number | null = null;
  let delay = 2_000;
  while (runtime.now() < deadline && !work.cancelled) {
    const step = registryStep(state, await registry(options, deadline - runtime.now()), backgroundId, runtime.now());
    if (runtime.now() >= deadline || work.cancelled) break;
    if (capture) {
      const plan = backgroundCommand(receipts, id, 'logs');
      try {
        const logs = await execute(plan.command, plan.args, {
          cwd: plan.cwd,
          env: standaloneEnvironment(options),
          windowsHide: true,
          timeout: Math.max(1, Math.min(20_000, deadline - runtime.now())),
          maxBuffer: 64 * 1024 * 1024,
          encoding: 'buffer',
        });
        capture.native(logs.stdout);
      } catch {
        /* Native diagnostics establish no final response or worker exit. */
      }
    }
    if (runtime.now() >= deadline || work.cancelled) break;
    let moved = false;
    if (step.entry && typeof step.entry.sessionId === 'string' && DISPATCH_ID.test(step.entry.sessionId)) {
      // `/clear` moves the row to a new session, and the row's short ID stays the starting session's prefix.
      // The launch keeps the session it started with. A move before the first read leaves only the moved ID to bind.
      const current = step.entry.sessionId;
      moved =
        slash &&
        (!current.toLowerCase().startsWith(step.entry.id.toLowerCase().slice(0, 8)) ||
          (observation.sessionId !== null && observation.sessionId !== current));
      if (!moved || observation.sessionId === null) {
        await witness?.(current);
        observation.sessionId = receipts.standaloneSession(id, current);
      }
    }
    // Registry PIDs alone establish no process ownership. No registry process is terminated.
    if (runtime.now() >= deadline || work.cancelled) break;
    const saved = savedBackground(options, observation.sessionId, prompt);
    if (saved) {
      observation.monitor = 'finished';
      observation.reason = undefined;
      return saved;
    }
    const idle = step.entry?.status === 'idle' || step.entry?.state === 'idle';
    idleSince = idle ? (idleSince ?? runtime.now()) : null;
    // registryStep reads state before status, so a terminal state with status idle keeps its failure.
    if (slash && idleSince !== null && (step.outcome === 'running' || step.outcome === 'needs-input')) {
      const evidence = commandEvidence(options, observation.sessionId);
      if (
        evidence !== 'model work' &&
        (moved || evidence === 'local output' || runtime.now() - idleSince >= REGISTRY_IDLE_MS)
      ) {
        observation.monitor = 'finished';
        observation.reason = undefined;
        return {
          sessionId: observation.sessionId,
          outcome: 'succeeded',
          availability: 'unavailable',
          text: null,
          evidence: { provider: 'claude', sessionId: observation.sessionId, commandOnly: true },
          commandOnly: true,
        };
      }
    }
    if (!(await publishObservation())) break;
    if (step.done) {
      observation.monitor = step.outcome === 'needs-input' ? 'finished' : 'unavailable';
      observation.reason = step.reason;
      return {
        sessionId: observation.sessionId,
        outcome: step.outcome,
        availability: 'pending',
        text: null,
        evidence: null,
      };
    }
    await (runtime.wait ?? pause)(Math.min(delay, deadline - runtime.now()));
    delay = Math.min(delay * 2, 30_000);
  }
  observation.monitor = 'timed-out';
  observation.reason = 'Observation timed out. Worker exit remains unknown.';
  return { sessionId: observation.sessionId, outcome: 'unknown', availability: 'pending', text: null, evidence: null };
}

function captureWriteBusy(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return (
    code === 'EEXIST' ||
    code === 'EPERM' ||
    /Another process holds this dispatch write|dispatch write changed during recovery/.test(String(error))
  );
}

async function retryBusyWrite<T>(construct: () => T, deadline: number, runtime = OBSERVATION_RUNTIME): Promise<T> {
  let waits = Math.ceil(Math.max(0, deadline - runtime.now()) / 50);
  while (true) {
    try {
      return construct();
    } catch (error) {
      if (!captureWriteBusy(error) || runtime.now() >= deadline || waits-- <= 0) throw error;
      await pause(Math.min(50, deadline - runtime.now()));
    }
  }
}

function logCapture(receipts: DispatchReceipts, id: string, bounds: ReadBounds) {
  const capture = receipts.capture(id, bounds.readBytes, true);
  const sources = (() => {
    try {
      return (['stdout.log', 'stderr.log'] as const).map((name) => ({
        name,
        file: receipts.artifact(id, name),
        cursor: capture.cursor(name),
      }));
    } catch (error) {
      capture.close();
      throw error;
    }
  })();
  const sourceComplete = () =>
    sources.every((source) => capture.cursor(source.name).offset === fs.statSync(source.file).size);
  const progress = () =>
    sources.reduce((total, source) => total + capture.cursor(source.name).offset, capture.delivered());
  const sourceAllowance = (bytes: number) => sources.map(() => bytes);
  // True when the last flush stopped only because the requested log could not be opened, written or trimmed, and its
  // deferral returned. A busy lock, a receipt fault, a held boundary or a combined checkpoint leaves it false.
  let logStalled = false;
  const flush = (bytes: number, allowance?: number[]) => {
    logStalled = false;
    const remaining = sources.map((_, index) => Math.min(bytes, allowance ? allowance[index] : bytes));
    const queue = (from: number, failedEnd = Infinity) =>
      capture.defer(
        sources.flatMap((source, index) =>
          index < from || !fs.existsSync(source.file)
            ? []
            : [[source.name, remaining[index], index === from ? failedEnd : Infinity] as const],
        ),
      );
    // Publishes one channel up to `end`. False means that publication stays pending.
    const publish = (index: number, end: number) => {
      const source = sources[index];
      if (!fs.existsSync(source.file)) return true;
      const size = fs.statSync(source.file).size;
      try {
        source.cursor = capture.cursor(source.name);
        const limit = Math.min(remaining[index], Math.max(0, end - source.cursor.offset));
        for (const chunk of logChunks(source.file, bounds.readBytes, source.cursor, limit)) {
          remaining[index] -= chunk.length;
          if (allowance) allowance[index] -= chunk.length;
          capture.write(chunk, source.name, source.cursor);
        }
      } catch (error) {
        source.cursor = capture.cursor(source.name);
        if (!(error instanceof CapturePublicationPending)) throw error;
        // The output this flush read joins the queue ahead of later channels, as a healthy flush would publish it.
        queue(index, size);
        // A cause names the failed alias open or write. Without one, the slice waits behind an earlier slice or a
        // held boundary. A deferral that returns has saved the boundaries that it placed. With `capture-write.lost`
        // present, it skips later boundaries, and that output never publishes. Held boundaries come from a failed
        // queue file write or marker lookup. The deferral above either saves them or throws, so a stall without a
        // cause lasts one turn unless another capture changes the saved queue.
        logStalled = error.cause !== undefined;
        return false;
      }
      return true;
    };
    const finish = () => {
      // On a source checkpoint, true means that the alias tail could not be opened or trimmed. A combined checkpoint
      // reports a failed read of the private `worker.log` as a pending alias tail too, so only the source route that
      // the capture selected ties that result to the requested log.
      const tail = capture.flushAlias();
      logStalled = tail && capture.sourceFiles;
      return !tail && sourceComplete();
    };
    // A failed marker lookup holds the new output, and the saved queue still publishes in its known order.
    if (capture.pendingSources().length)
      try {
        queue(0);
      } catch (error) {
        if (!(error instanceof CaptureOrderPending || error instanceof CaptureOrderUnknown)) throw error;
      }
    // The checkpoint lists a bounded window of the queue. A finished window lists the next one.
    for (let window = capture.pendingSources(); window.length; window = capture.pendingSources())
      for (const slice of window) {
        const index = sources.findIndex((source) => source.name === slice.name);
        if (!publish(index, slice.offset)) return false;
        // Later output stays behind a queued slice that this flush could not finish.
        if (sources[index].cursor.offset < slice.offset) return finish();
      }
    for (const index of sources.keys()) if (!publish(index, Infinity)) return false;
    return finish();
  };
  const queued = () => capture.pendingSources().length > 0;
  // A channel with output left past its allowance cannot finish this drain.
  const exhausted = (allowance: number[]) =>
    sources.some(
      (source, index) => allowance[index] <= 0 && capture.cursor(source.name).offset < fs.statSync(source.file).size,
    );
  return {
    native: capture.native,
    flush,
    sourceComplete,
    sourceAllowance,
    progress,
    queued,
    exhausted,
    logStalled: () => logStalled,
    close: capture.close,
  };
}

function liveLogCapture(receipts: DispatchReceipts, id: string, bounds: ReadBounds) {
  const capture = logCapture(receipts, id, bounds);
  const timer = setInterval(() => {
    try {
      capture.flush(bounds.readBytes);
    } catch {
      /* Original channel files remain available. */
    }
  }, 50);
  return {
    native: capture.native,
    close: async (deadline: number, runtime: ObservationRuntime) => {
      clearInterval(timer);
      try {
        if (runtime.now() >= deadline) return false;
        const bytes = bounds.workBytes ?? 64 * 1024 * 1024;
        const allowance = capture.sourceAllowance(bytes);
        let waits = Math.ceil((deadline - runtime.now()) / 50);
        while (runtime.now() < deadline) {
          let stalled = true;
          try {
            const before = capture.progress();
            if (capture.flush(capture.sourceComplete() ? 0 : bytes, allowance)) return true;
            if (!capture.sourceComplete() && (!capture.queued() || capture.exhausted(allowance))) return false;
            stalled = capture.progress() <= before;
          } catch (error) {
            if (!captureWriteBusy(error)) return false;
          }
          if (stalled && waits-- <= 0) return false;
          if (stalled) await pause(Math.min(50, deadline - runtime.now()));
          await runtime.yield();
        }
        return false;
      } catch {
        return false;
      } finally {
        capture.close();
      }
    },
  };
}

function outputProducer(receipts: DispatchReceipts, id: string, entry: string, stdout: number, stderr: number) {
  const adapter = spawn(process.execPath, [entry, '__standalone-produce', id], {
    cwd: receipts.launch(id).standalone!.cwd,
    env: {
      ...standaloneEnvironment(receipts.launch(id).standalone!),
      ARC_HOME: path.resolve(path.dirname(receipts.root)),
    },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', stdout, stderr, 'ipc'],
  });
  // This handle forwards only the native child's identity and ending, never the adapter's PID or exit.
  const worker = new ChildProcess();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => (started = resolve));
  const exited = new Promise<true>((resolve) => adapter.once('exit', () => resolve(true)));
  let ended = false;
  const fail = () => {
    started();
    if (!ended) {
      ended = true;
      worker.emit('error', new Error('The worker output connection closed. Worker exit remains unknown.'));
    }
  };
  adapter.on('message', (message: any) => {
    if (message?.type === 'started' && Number.isSafeInteger(message.pid) && message.pid > 0) {
      Object.defineProperty(worker, 'pid', { value: message.pid });
      started();
    } else if (message?.type === 'ended' && !ended) {
      ended = true;
      worker.emit('close', message.code, message.signal);
    } else if (message?.type === 'failed') fail();
  });
  adapter.once('error', fail);
  adapter.once('close', fail);
  worker.unref = () => {
    if (adapter.connected) adapter.disconnect();
    adapter.unref();
    return worker;
  };
  return { worker, ready, exited, pid: adapter.pid };
}

interface RawOutput {
  // A second handle of `stdout.log`. The first one appends only, and Windows cannot empty a file through it.
  fd: number;
  // The position where the supervisor stopped reading.
  read: { offset: number };
  producer: ReturnType<typeof outputProducer> | null;
}

function openRawOutput(file: string, stdout: number): number | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r+');
    const [appended, opened] = [stdout, fd].map((one) => fs.fstatSync(one, { bigint: true }));
    if (appended.dev === opened.dev && appended.ino === opened.ino) return fd;
  } catch {
    /* The run starts without the handle and keeps its output. */
  }
  if (fd !== undefined) fs.closeSync(fd);
  return undefined;
}

// Closes a successful launch and empties its raw output when the report, the session link and the requested log are
// saved. False means that the caller still holds the monitor and the output stays.
async function closeRawOutput(
  receipts: DispatchReceipts,
  id: string,
  lease: ReturnType<DispatchReceipts['monitor']>,
  { fd, read, producer }: RawOutput,
): Promise<boolean> {
  try {
    const event = receipts.latest(id);
    if (event?.outcome !== 'succeeded' || !event.report || !receipts.startup(id)) return false;
    if (receipts.launch(id).standalone!.logAlias) {
      if (!producer) return false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), PRODUCER_END_MS)));
      const ended = await Promise.race([producer.exited, late]);
      clearTimeout(timer);
      const owner = JSON.parse(fs.readFileSync(receipts.artifact(id, 'output-owner.json'), 'utf8'));
      if (!ended || owner.pid !== producer.pid || owner.state !== 'finished' || !receipts.logDelivered(id))
        return false;
    }
    // Each try checks the saved report and the size again, because both can change during a pause.
    const close = () => {
      receipts.result(id, event.eventId);
      if (fs.fstatSync(fd).size !== read.offset) return false;
      lease.close(event.eventId);
      return true;
    };
    if (!(await retryBusyWrite(close, Date.now() + CLOSE_RETRY_MS))) return false;
  } catch {
    return false;
  }
  try {
    fs.ftruncateSync(fd, 0);
  } catch {
    /* The output stays when the system refuses. */
  }
  return true;
}

// The private reason in `output-owner.json` names the error and up to four of its causes.
function producerFailure(error: unknown): string {
  let reason = String(error);
  let cause = (error as Error)?.cause;
  for (let depth = 0; cause && depth < 4 && reason.length < 512; depth++) {
    reason += `: ${String(cause)}`;
    cause = (cause as Error).cause;
  }
  return reason.slice(0, 512);
}

export async function produceStandaloneOutput(receipts: DispatchReceipts, id: string): Promise<void> {
  const options = receipts.launch(id).standalone;
  if (!options?.logAlias) throw new Error('This launch has no independent log.');
  if (options.background) return produceBackgroundOutput(receipts, id, options);
  const ownerFile = receipts.artifact(id, 'output-owner.json');
  let producerPid: number | null = null;
  const save = (state: string, reason?: string) =>
    fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, producerPid, state, reason }), { mode: 0o600 });
  fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, producerPid, state: 'starting' }), {
    flag: 'wx',
    mode: 0o600,
  });
  let capture: ReturnType<typeof logCapture>;
  try {
    capture = await retryBusyWrite(() => logCapture(receipts, id, READ_BOUNDS), Date.now() + options.deadlineMs);
  } catch (error) {
    save('unavailable', producerFailure(error));
    throw error;
  }
  const send = (message: object) => {
    if (process.connected) process.send?.(message, () => {});
  };
  const args = [
    ...options.args,
    ...(options.provider === 'codex' ? ['-o', receipts.artifact(id, 'native.md'), '-'] : []),
  ];
  const worker = spawn(options.command, args, {
    cwd: options.cwd,
    env: standaloneEnvironment(options),
    windowsHide: true,
    detached: true,
    stdio: ['pipe', 1, 2],
  });
  let ended = false;
  worker.once('spawn', () => {
    producerPid = worker.pid!;
    save('capturing');
    send({ type: 'started', pid: producerPid });
  });
  worker.once('error', () => {
    ended = true;
    send({ type: 'failed' });
  });
  worker.once('close', (code, signal) => {
    ended = true;
    send({ type: 'ended', code, signal });
  });
  worker.stdin!.on('error', () => {});
  worker.stdin!.end(receipts.input(id));
  let progressAt = Date.now();
  let drainDeadline: number | undefined;
  let waits = Math.ceil(options.deadlineMs / 50);
  // After the worker ends, each stalled or busy turn doubles the pause up to 30 s, and committed progress resets it.
  let delay = 50;
  // The first turn of a run of requested log stalls after the worker ended. Busy turns inside the run keep it.
  let logStalledAt: number | undefined;
  // The committed positions that the last readable checkpoint showed. Output that another capture commits between two
  // turns advances them.
  let seen: number | undefined;
  const rest = (busy: boolean) => {
    if (drainDeadline === undefined) return pause(50);
    const now = Date.now();
    // A busy turn past the end of the minute keeps its pause, and the next turn that finds the log fault ends the
    // drain. If the minute expires before a log-stall pause starts, the producer retries without a pause.
    const stallEnd = logStalledAt === undefined ? Infinity : logStalledAt + LOG_STALL_MS;
    const wait = Math.min(delay, drainDeadline - now, busy && stallEnd <= now ? Infinity : stallEnd - now);
    delay = Math.min(delay * 2, 30_000);
    return wait > 0 ? pause(wait) : OBSERVATION_RUNTIME.yield();
  };
  const incomplete = () => new Error('The requested log is incomplete. Private output remains available.');
  try {
    while (true) {
      if (ended && drainDeadline === undefined) {
        drainDeadline = Date.now() + options.deadlineMs;
        waits = Math.ceil(options.deadlineMs / 50);
      }
      let complete: boolean;
      let stalled = false;
      let advanced = false;
      // Committed progress resets the pause and ends a run of log stalls.
      const observe = (committed: number) => {
        if (seen !== undefined && committed > seen) advanced = true;
        seen = committed;
      };
      try {
        const before = capture.progress();
        observe(before);
        complete = capture.flush(capture.sourceComplete() ? 0 : READ_BYTES);
        if (!complete) {
          const after = capture.progress();
          observe(after);
          stalled = after <= before;
        }
        if (ended && stalled && !capture.sourceComplete() && !capture.queued()) throw incomplete();
        progressAt = Date.now();
        if (!ended) waits = Math.ceil(options.deadlineMs / 50);
      } catch (error) {
        if (
          !captureWriteBusy(error) ||
          (drainDeadline === undefined ? Date.now() - progressAt >= options.deadlineMs : Date.now() >= drainDeadline) ||
          waits-- <= 0
        )
          throw error;
        // After the worker ended, a busy turn keeps a run of log stalls, and output that its flush committed before it
        // failed resets the pause.
        if (ended) {
          try {
            observe(capture.progress());
          } catch {
            /* The next readable checkpoint shows the same positions. */
          }
          if (advanced) {
            delay = 50;
            logStalledAt = undefined;
          }
        }
        await rest(true);
        continue;
      }
      if (ended && complete) break;
      if (ended) {
        if (!stalled || advanced) delay = 50;
        if (!stalled || !capture.logStalled()) logStalledAt = undefined;
        else if (advanced || logStalledAt === undefined) logStalledAt = Date.now();
        // The turn that reaches the end of the allowance is the last attempt.
        else if (Date.now() - logStalledAt >= LOG_STALL_MS) throw incomplete();
        if (Date.now() >= drainDeadline! || (stalled && waits-- <= 0)) throw incomplete();
      }
      if (stalled) await rest(false);
      else if (!ended && complete) await pause(50);
      else await OBSERVATION_RUNTIME.yield();
    }
    save('finished');
  } catch (error) {
    save('unavailable', producerFailure(error));
    // The native child retains its output files after capture failure.
    worker.unref();
  } finally {
    capture.close();
    if (process.connected) process.disconnect();
  }
}

function startBackgroundOutput(receipts: DispatchReceipts, id: string, entry?: string) {
  if (!entry || !receipts.launch(id).standalone?.logAlias) return;
  requireBackgroundContext(receipts.launch(id).standalone);
  const diagnostic = fs.openSync(receipts.artifact(id, 'stderr.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, [entry, '__standalone-produce', id], {
      cwd: receipts.launch(id).standalone!.cwd,
      env: {
        ...standaloneEnvironment(receipts.launch(id).standalone!),
        ARC_HOME: path.resolve(path.dirname(receipts.root)),
      },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', diagnostic],
    });
    child.on('error', () => {});
    child.unref();
  } finally {
    fs.closeSync(diagnostic);
  }
}

async function produceBackgroundOutput(receipts: DispatchReceipts, id: string, options: StandaloneOptions) {
  const plan = backgroundCommand(receipts, id, 'logs');
  const backgroundId = receipts.background(id)!;
  let lease: ReturnType<DispatchReceipts['monitor']>;
  try {
    lease = receipts.monitor(id, 'output-monitor');
  } catch (error) {
    if (error instanceof Error && error.message === 'Another process is observing this dispatch launch.') return;
    throw error;
  }
  const ownerFile = receipts.artifact(id, 'output-owner.json');
  const save = (state: string, reason?: string) =>
    fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, backgroundId, state, reason }), { mode: 0o600 });
  let capture: ReturnType<typeof logCapture> | undefined;
  let nativeCapture: ReturnType<DispatchReceipts['capture']> | undefined;
  try {
    save('capturing');
    const deadline = Date.now() + options.deadlineMs;
    capture = await retryBusyWrite(() => logCapture(receipts, id, READ_BOUNDS), deadline);
    nativeCapture = await retryBusyWrite(() => receipts.capture(id), deadline);
    const source = receipts.artifact(id, 'native-source.log');
    if (fs.existsSync(source)) safeDispatchPath(source);
    else fs.writeFileSync(source, '', { flag: 'wx', mode: 0o600 });
    const state: RegistryClock = { started: Date.now(), seen: false, blockedAt: null, errors: 0 };
    while (true) {
      // Only a native terminal state for this job ends capture. Missing registry rows retain unknown exit.
      const step = registryStep(state, await registry(options), backgroundId, Date.now());
      const descriptor = fs.openSync(source, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        fs.ftruncateSync(descriptor, 0);
        await new Promise<void>((resolve, reject) => {
          const child = spawn(plan.command, plan.args, {
            cwd: plan.cwd,
            env: standaloneEnvironment(options),
            windowsHide: true,
            timeout: 20_000,
            stdio: ['ignore', descriptor, 'ignore'],
          });
          child.once('error', reject);
          child.once('close', (code, signal) =>
            code === 0 && signal === null ? resolve() : reject(new Error('The native log is unavailable.')),
          );
        });
      } finally {
        fs.closeSync(descriptor);
      }
      const drainDeadline = Date.now() + options.deadlineMs;
      let waits = Math.ceil(options.deadlineMs / 50);
      while (true) {
        try {
          const cursor = nativeCapture.cursor('native-source.log');
          const before = cursor.offset + capture.progress();
          for (const bytes of logChunks(source, READ_BYTES, cursor, READ_BYTES)) nativeCapture.native(bytes, cursor);
          const complete = capture.flush(capture.sourceComplete() ? 0 : READ_BYTES);
          if (complete && cursor.offset === fs.statSync(source).size) break;
          const stalled = cursor.offset + capture.progress() <= before;
          const pendingAlias = capture.sourceComplete() && cursor.offset === fs.statSync(source).size;
          if ((stalled && !pendingAlias) || Date.now() >= drainDeadline || (stalled && waits-- <= 0))
            throw new Error('The requested log is incomplete. Private output remains available.');
          if (stalled) await pause(50);
          else await OBSERVATION_RUNTIME.yield();
        } catch (error) {
          if (!captureWriteBusy(error) || Date.now() >= drainDeadline || waits-- <= 0) throw error;
          await pause(50);
        }
      }
      const status = step.entry?.state ?? step.entry?.status;
      if (['done', 'failed', 'stopped', 'killed', 'error'].includes(status)) break;
      await pause(2_000);
    }
    save('finished');
  } catch (error) {
    save('unavailable', String(error).slice(0, 512));
  } finally {
    nativeCapture?.close();
    capture?.close();
    lease.release();
  }
}

export async function superviseStandalone(
  receipts: DispatchReceipts,
  id: string,
  recovery: boolean,
  bounds = READ_BOUNDS,
  runtime = OBSERVATION_RUNTIME,
  onBackground?: () => Promise<void>,
  attended = false,
  outputEntry?: string,
): Promise<unknown> {
  const launch = receipts.launch(id);
  const options = launch.standalone;
  if (launch.transport !== 'standalone' || !options) throw new Error('This launch has no standalone adapter.');
  if (options.background) {
    try {
      requireBackgroundContext(options);
    } catch (error) {
      if (recovery && receipts.latest(id)?.availability === 'available') return receipts.status(id);
      throw error;
    }
  }
  if (recovery && !receipts.observation(id)) return receipts.status(id);
  const dedicatedDirectory =
    !recovery &&
    !attended &&
    !onBackground &&
    process.argv.length === 4 &&
    process.argv[2] === '__standalone-supervise' &&
    process.argv[3] === id
      ? fs.realpathSync.native(path.parse(process.execPath).root)
      : null;
  let lease: ReturnType<DispatchReceipts['monitor']>;
  try {
    lease = receipts.monitor(id);
  } catch (error) {
    if (recovery && error instanceof DispatchLaunchClosed) return receipts.status(id);
    throw error;
  }
  const retained = receipts.observation(id);
  const observation: StandaloneObservation = retained ?? {
    supervisor: { pid: process.pid, token: lease.token },
    worker: null,
    sessionId: null,
    exitCode: null,
    signal: null,
    monitor: 'starting',
  };
  observation.supervisor = { pid: process.pid, token: lease.token };
  const observationDeadline = runtime.now() + options.deadlineMs;
  const observationWork = new ObservationWork(observationDeadline, runtime, bounds.workBytes ?? 64 * 1024 * 1024);
  let publicationError: unknown;
  const publishObservation = async () => {
    while (true) {
      try {
        receipts.observation(id, observation);
        publicationError = undefined;
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          !['EPERM', 'EACCES', 'EBUSY', 'EEXIST'].includes(code ?? '') &&
          !/Another process holds this dispatch write|dispatch write changed during recovery/.test(String(error))
        )
          throw error;
        publicationError = error;
        if (runtime.now() >= observationDeadline) return false;
        await pause(Math.min(50, observationDeadline - runtime.now()));
      }
    }
  };
  const publishOutcome = async (input: Parameters<DispatchReceipts['publish']>[1], text: string | null) => {
    try {
      return receipts.publish(id, input, text);
    } catch (error) {
      observation.monitor = 'unavailable';
      observation.reason = "Arc could not save the worker's outcome in state.json.";
      await publishObservation();
      throw error;
    }
  };
  // Saves how the worker ended, so a later monitor can publish the outcome if this process stops before it does.
  // The monitor state stays as the running worker left it until the event exists.
  const saveEnding = () => {
    try {
      receipts.observation(id, { ...observation, monitor: 'observing' });
      return true;
    } catch {
      return false;
    }
  };
  // A pending source check still needs the shared work, so its launch publishes without reasons. So does a launch whose
  // ending does not save. A recovery starts from the saved ending.
  const denialFields = async (observed: FinalObservation) =>
    claudeDenialFields(
      observed.blocked,
      observed.blocked && sourceState === 'ready' && (recovery || saveEnding())
        ? await denialReasons(receipts, id, observed, options, bounds, runtime, observationWork)
        : undefined,
    );
  let capture: ReturnType<typeof liveLogCapture> | undefined;
  let pendingWitness: (() => Promise<WitnessState>) | undefined;
  let sourceState: WitnessState | undefined;
  let rawOutput: RawOutput | undefined;
  let closed = false;
  let witnessTail = false;
  let receiptMissing = false;
  const retainReceipt = () => {
    if (receiptMissing) return false;
    try {
      receipts.launch(id);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      receiptMissing = true;
      observationWork.cancelled = true;
      return false;
    }
  };
  const releaseMonitor = () => {
    if (witnessTail && !retainReceipt()) return;
    try {
      lease.release();
    } catch (error) {
      if (!witnessTail || (error as NodeJS.ErrnoException).code !== 'ENOENT' || retainReceipt()) throw error;
    }
  };
  const finishObservation = async () => {
    const current = capture;
    capture = undefined;
    if (current && !(await current.close(observationDeadline, runtime))) {
      observation.monitor = 'timed-out';
      observation.reason = 'The requested log is incomplete. Private output remains available.';
    }
    await publishObservation();
    // oxlint-disable-next-line typescript/only-throw-error -- Rethrows the caught value unchanged.
    if (publicationError) throw publicationError;
    // Pending source readiness continues after the native ending publishes, within the same work and deadline.
    const settle = pendingWitness;
    pendingWitness = undefined;
    const status = receipts.status(id);
    if (settle) {
      if (dedicatedDirectory) process.chdir(dedicatedDirectory);
      lease.releaseNative();
      witnessTail = true;
      sourceState = await settle();
    }
    return witnessTail && !retainReceipt() ? status : receipts.status(id);
  };
  try {
    if (recovery && !retained) return receipts.status(id);
    // A recognized refusal stays final for any worker identity, without another log read.
    if (
      recovery &&
      (!observation.worker || REFUSED_REASON.test(observation.reason ?? '')) &&
      observation.monitor === 'unavailable' &&
      receipts.latest(id)?.outcome === 'failed'
    )
      return receipts.status(id);
    const prompt = receipts.input(id);
    const witness = await nativeSourceWitness(
      receipts,
      id,
      options,
      prompt,
      bounds,
      runtime,
      observationDeadline,
      recovery,
      observationWork,
    );
    const witnessed = new Map<string, Promise<WitnessState>>();
    const witnessOnce = (sessionId: string) => {
      let held = witnessed.get(sessionId);
      if (!held) {
        held = witness(sessionId);
        witnessed.set(sessionId, held);
      }
      return held;
    };
    const settleWitness = async (sessionId: string): Promise<WitnessState> => {
      if (!retainReceipt()) return 'exhausted';
      let state = await witness(sessionId);
      while (state === 'pending' && observationWork.reserve(1)) {
        await (runtime.wait ?? pause)(Math.min(100, observationDeadline - runtime.now()));
        if (!retainReceipt() || !observationWork.reserve(0)) break;
        state = await witness(sessionId);
      }
      return state;
    };
    // Foreground delivery takes one witness attempt and leaves a pending source to finishObservation.
    const attemptWitness = async (sessionId: string) => {
      sourceState = await witness(sessionId);
      pendingWitness = sourceState === 'pending' ? () => settleWitness(sessionId) : undefined;
    };
    if (options.logAlias && !outputEntry && (!recovery || options.background))
      capture = await retryBusyWrite(() => liveLogCapture(receipts, id, bounds), observationDeadline, runtime);
    if (recovery && !options.background) {
      // A saved provider message survives a later pass that cannot read the logs again.
      const savedEnding = observation.reason?.startsWith(`${FOREGROUND_UNREFUSED} ${PROVIDER_MESSAGE}`)
        ? observation.reason
        : undefined;
      const stream = new FrameStream(options, bounds, isSlashPrompt(prompt));
      const log = receipts.artifact(id, 'stdout.log');
      const deadline = observationDeadline;
      const saved = receipts.scan(id) as {
        version: number;
        offset: number;
        identity: string;
        frames: ReturnType<StandaloneFrames['snapshot']>;
        pending?: { data: string; discarded: boolean };
      } | null;
      const compatible = saved?.version === 1 || saved?.version === 2;
      const cursor = compatible ? { offset: saved.offset, identity: saved.identity } : { offset: 0, identity: '' };
      // Admit cached frames only while the original output still supplies their source.
      try {
        for (const _bytes of logChunks(log, bounds.readBytes, cursor, 0)) {
          /* A zero-byte pass checks the source without consuming it. */
        }
        if (compatible) stream.restore(saved.frames, saved.version === 2 ? saved.pending : undefined);
      } catch {
        observation.monitor = 'unavailable';
        observation.reason = savedEnding ?? 'The original worker output is unavailable. No worker was restarted.';
        receipts.observation(id, observation);
        return receipts.status(id);
      }
      if (options.logAlias)
        capture = await retryBusyWrite(() => liveLogCapture(receipts, id, bounds), observationDeadline, runtime);
      observation.monitor = 'observing';
      receipts.observation(id, observation);
      let work = 0;
      let incomplete = false;
      let sourceFailed = false;
      let ended = observation.exitCode !== null || observation.signal !== null;
      let unflushed: {
        frames: ReturnType<FrameStream['checkpoint']>;
        pending: ReturnType<FrameStream['partial']>;
      } | null = null;
      let recovered: FinalObservation;
      while (true) {
        let complete = true;
        try {
          for (const bytes of logChunks(
            log,
            bounds.readBytes,
            cursor,
            Math.max(0, (bounds.workBytes ?? 64 * 1024 * 1024) - work),
            observationWork,
          )) {
            if (runtime.now() >= deadline || work + bytes.length > (bounds.workBytes ?? 64 * 1024 * 1024)) {
              cursor.offset -= bytes.length;
              complete = false;
              incomplete = true;
              break;
            }
            stream.push(bytes);
            const early = stream.checkpoint();
            if (!early.invalid && !early.conflict && early.sessionId) await witnessOnce(early.sessionId);
            work += bytes.length;
            await runtime.yield();
          }
          if (cursor.offset < fs.statSync(log).size) {
            if (
              !observationWork.exhausted &&
              observationWork.remaining > 0 &&
              work < (bounds.workBytes ?? 64 * 1024 * 1024) &&
              runtime.now() < deadline
            )
              continue;
            complete = false;
            incomplete = true;
          }
        } catch {
          stream.frames.line('invalid');
          sourceFailed = true;
        }
        recovered = stream.frames.finish(
          observation.exitCode,
          observation.signal,
          options.provider === 'codex' ? readNativeReport(receipts.artifact(id, 'native.md')) : undefined,
        );
        if (sourceFailed) break;
        if (!complete || runtime.now() >= deadline) {
          incomplete = true;
          break;
        }
        if (recovered.text) break;
        if (ended) {
          unflushed = { frames: stream.checkpoint(), pending: stream.partial() };
          stream.finish();
          recovered = stream.frames.finish(
            observation.exitCode,
            observation.signal,
            options.provider === 'codex' ? readNativeReport(receipts.artifact(id, 'native.md')) : undefined,
          );
          break;
        }
        const worker = observation.worker ?? observation.launcher;
        let current = null;
        try {
          current = worker ? await runtime.identity(worker.pid, deadline - runtime.now()) : null;
        } catch {
          /* Unavailable identity is retried within this observation. */
        }
        let absent = false;
        if (worker && !current) {
          try {
            process.kill(worker.pid, 0);
          } catch (error) {
            absent = (error as NodeJS.ErrnoException).code === 'ESRCH';
          }
        }
        if (current && current.startedAt !== worker?.startedAt) break;
        if (absent) {
          ended = true;
          continue;
        }
        if (runtime.now() >= deadline) {
          incomplete = true;
          break;
        }
        await pause(Math.min(100, deadline - runtime.now()));
      }
      if (!sourceFailed)
        receipts.scan(id, {
          version: 2,
          offset: cursor.offset,
          identity: cursor.identity,
          frames: unflushed?.frames ?? stream.checkpoint(),
          pending: unflushed?.pending ?? stream.partial(),
        });
      const last = receipts.latest(id);
      if (recovered.sessionId) await attemptWitness(recovered.sessionId);
      let continuous = await startupContinuous(
        receipts,
        id,
        options,
        bounds,
        runtime,
        deadline,
        undefined,
        observationWork,
      );
      if (continuous && !sourceFailed && !incomplete && recovered.sessionId && recovered.evidence) {
        try {
          receipts.standaloneSession(id, recovered.sessionId);
        } catch {
          continuous = false;
        }
      }
      const nativeTurn = Boolean(recovered.evidence || last?.nativeEnding);

      if (
        continuous &&
        !sourceFailed &&
        !incomplete &&
        (last || recovered.evidence || recovered.text) &&
        (!last || last.outcome === 'unknown' || recovered.outcome !== 'unknown') &&
        !(
          last?.availability === 'available' &&
          recovered.availability !== 'available' &&
          (last.outcome === 'failed' || last.outcome === 'interrupted')
        ) &&
        (last?.outcome !== recovered.outcome ||
          last?.availability !== recovered.availability ||
          !isDeepStrictEqual(last?.nativeEnding, recovered.evidence) ||
          last?.askId !== null ||
          (last?.report?.sha256 ?? null) !== (recovered.text === null ? null : payloadSha256(recovered.text)))
      )
        await publishOutcome(
          {
            outcome: recovered.outcome,
            availability: recovered.availability,
            nativeEnding: recovered.evidence,
            askId: null,
            ...(await denialFields(recovered)),
          },
          recovered.text,
        );
      observation.sessionId = recovered.sessionId;
      observation.monitor = incomplete ? 'timed-out' : recovered.text ? 'finished' : 'unavailable';
      // A launch that ended without a native turn reads its provider message again. Its published outcome stays.
      observation.reason = sourceFailed
        ? (savedEnding ?? 'The original worker output is unavailable. No worker was restarted.')
        : observation.exitCode === null && observation.signal === null
          ? 'Original worker exit remains unknown. No worker was restarted.'
          : nativeTurn
            ? undefined
            : incomplete
              ? savedEnding
              : (providerEnding(
                  receipts,
                  id,
                  options,
                  bounds.readBytes,
                  observation.exitCode,
                  observation.signal,
                  FOREGROUND_UNREFUSED,
                )?.reason ?? savedEnding);
      return await finishObservation();
    }
    let final: FinalObservation;
    if (recovery) {
      if (!receipts.background(id))
        throw new Error('The background session identity is unavailable. No worker was restarted.');
      startBackgroundOutput(receipts, id, outputEntry);
      if (receipts.latest(id)?.availability === 'available') {
        if (observation.sessionId) await witness(observation.sessionId);
        return await finishObservation();
      }
      observation.monitor = 'observing';
      final = await observeBackground(
        receipts,
        id,
        observation,
        options,
        prompt,
        publishObservation,
        capture,
        witnessOnce,
        runtime,
        observationDeadline,
        observationWork,
      );
    } else {
      if (retained) throw new Error('This standalone launch already started. No worker was restarted.');
      receipts.observation(id, observation);
      if (attended && options.provider === 'codex') {
        // Without a terminal, Codex reports the missing terminal itself.
        const stdin = terminalInput(runtime.platform) ?? 'inherit';
        try {
          const worker = spawn(options.command, [...options.args, prompt], {
            cwd: options.cwd,
            env: standaloneEnvironment(options),
            windowsHide: true,
            stdio: [stdin, 'inherit', 'inherit'],
          });
          observation.monitor = 'observing';
          receipts.observation(id, observation);
          const ending = await new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
            worker.once('error', reject);
            worker.once('close', (code, signal) => resolve({ code, signal }));
          });
          observation.exitCode = ending.code;
          observation.signal = ending.signal;
          observation.monitor = 'finished';
          observation.reason = 'The attended session closed. Its final response is unavailable.';
        } catch {
          observation.monitor = 'unavailable';
          observation.reason = 'The attended provider did not start.';
        } finally {
          if (typeof stdin === 'number') fs.closeSync(stdin);
        }
        receipts.observation(id, observation);
        await publishOutcome(
          { outcome: 'unknown', availability: 'unavailable', nativeEnding: null, askId: null },
          null,
        );
        return receipts.status(id);
      }
      // In append mode, a process that outlives the run writes after the current end of an emptied file.
      const stdout = fs.openSync(receipts.artifact(id, 'stdout.log'), 'ax', 0o600);
      const stderr = fs.openSync(receipts.artifact(id, 'stderr.log'), 'a', 0o600);
      try {
        const args = [
          ...options.args,
          ...(options.provider === 'codex' ? ['-o', receipts.artifact(id, 'native.md'), '-'] : []),
        ];
        // Worker output uses inherited files, so an observation deadline does not close its output pipes.
        const observerDeadline = observationDeadline;
        const startup = claudeStartup(
          options,
          prompt,
          bounds,
          (evidence) => receipts.startup(id, evidence),
          observationWork,
          (evidence) => receipts.sourceCandidate(id, evidence),
        );
        const rawHandle = options.background ? undefined : openRawOutput(receipts.artifact(id, 'stdout.log'), stdout);
        const read = { offset: 0, identity: '' };
        if (rawHandle !== undefined) rawOutput = { fd: rawHandle, read, producer: null };
        const producer =
          outputEntry && options.logAlias && !options.background
            ? outputProducer(receipts, id, outputEntry, stdout, stderr)
            : null;
        if (rawOutput) rawOutput.producer = producer;
        const worker =
          producer?.worker ??
          spawn(options.command, args, {
            cwd: options.cwd,
            env: standaloneEnvironment(options),
            windowsHide: true,
            detached: true,
            stdio: ['pipe', stdout, stderr],
          });
        const outputStat = fs.fstatSync(stdout, { bigint: true });
        const outputIdentity = `${outputStat.dev}:${outputStat.ino}`;
        const seen = observeProcess(
          worker,
          options,
          (sessionId) => {
            void witnessOnce(sessionId);
            if (observation.sessionId === sessionId) return;
            observation.sessionId = receipts.standaloneSession(id, sessionId);
          },
          stdout,
          stderr,
          (cursor = read) => {
            if (!cursor.identity) cursor.identity = outputIdentity;
            return logChunks(
              receipts.artifact(id, 'stdout.log'),
              bounds.readBytes,
              cursor,
              Math.max(0, (bounds.workBytes ?? 64 * 1024 * 1024) - (cursor?.offset ?? 0)),
              receipts.sourceBaseline(id)?.state === 'unavailable' ? undefined : observationWork,
            );
          },
          bounds,
          runtime,
          startup,
          receipts.sourceBaseline(id)?.state === 'unavailable' ? undefined : observationWork,
          observationDeadline,
          isSlashPrompt(prompt),
        );
        worker.stdin?.on('error', () => {
          /* Exit and final evidence determine the observation. */
        });
        worker.stdin?.end(prompt);
        // Attach rejection handling before native identity lookup awaits another process.
        const result = seen.then(
          (ending) => ({ ending, error: null }),
          (error: Error) => ({ ending: null, error }),
        );
        if (producer) await Promise.race([producer.ready, result]);
        const identity =
          worker.pid && !options.background
            ? await runtime.identity(worker.pid, observerDeadline - runtime.now())
            : null;
        const originalProcess =
          worker.pid && identity
            ? {
                pid: worker.pid,
                command: identity.command,
                startedAt: identity.startedAt,
                argsSha256: payloadSha256(JSON.stringify(args)),
                commandLineSha256: payloadSha256(identity.commandLine),
              }
            : null;
        const executable = identity ? path.basename(identity.command).toLowerCase() : '';
        const launcher =
          /^(?:env|cmd|powershell|pwsh|bash|sh|zsh)(?:\.exe)?$/.test(executable) ||
          (options.provider === 'codex' && /^(?:node|bun|deno)(?:\.exe)?$/.test(executable));
        // Interpreter launchers provide observation identity, without proving a native worker handoff.
        observation.launcher = launcher ? originalProcess : null;
        observation.worker = launcher ? null : originalProcess;
        observation.monitor = 'observing';
        await publishObservation();
        const observed = await result;
        if (producer) worker.unref();
        if (observed.error || !observed.ending) {
          const started = !!producer && !!worker.pid;
          if (!started) observation.worker = null;
          observation.monitor = 'unavailable';
          observation.reason = started
            ? 'The worker output connection closed. Worker exit remains unknown.'
            : 'The provider did not start.';
          await publishObservation();
          await publishOutcome(
            {
              outcome: started ? 'unknown' : 'failed',
              availability: started ? 'pending' : 'unavailable',
              nativeEnding: null,
              askId: null,
            },
            null,
          );
          // oxlint-disable-next-line typescript/only-throw-error -- Rethrows the caught value unchanged.
          if (publicationError) throw publicationError;
          return receipts.status(id);
        }
        const ending = observed.ending;
        observation.exitCode = ending.exitCode;
        observation.signal = ending.signal;
        if (ending.timedOut) {
          observation.monitor = 'timed-out';
          observation.reason =
            ending.exitCode === null && ending.signal === null
              ? 'Observation timed out. Worker exit remains unknown.'
              : 'Observation timed out before all worker output was read.';
          final = { sessionId: null, outcome: 'unknown', availability: 'pending', text: null, evidence: null };
        } else if (options.background) {
          const backgroundId = bindBackgroundLaunch(receipts, id, ending);
          observation.sessionId = null;
          // The background launcher exit does not establish the background worker exit.
          observation.worker = null;
          observation.exitCode = null;
          if (!backgroundId) {
            const unrefused = 'Claude background launch identity is unavailable. No replacement was started.';
            const ended = providerEnding(
              receipts,
              id,
              options,
              bounds.readBytes,
              ending.exitCode,
              ending.signal,
              unrefused,
            );
            observation.monitor = 'unavailable';
            observation.reason = ended?.reason ?? unrefused;
            final = ended?.refused
              ? { sessionId: null, outcome: 'failed', availability: 'unavailable', text: null, evidence: null }
              : { sessionId: null, outcome: 'unknown', availability: 'pending', text: null, evidence: null };
          } else {
            startBackgroundOutput(receipts, id, outputEntry);
            if (onBackground) {
              try {
                await onBackground();
              } catch {
                fs.writeSync(stderr, 'The terminal did not open. Use arc dispatch attach with this launch ID.\n');
              }
            }
            final = await observeBackground(
              receipts,
              id,
              observation,
              options,
              prompt,
              publishObservation,
              capture,
              witnessOnce,
              runtime,
              observationDeadline,
              observationWork,
            );
          }
        } else {
          final = ending.frames.finish(
            ending.exitCode,
            ending.signal,
            options.provider === 'codex' ? readNativeReport(receipts.artifact(id, 'native.md')) : undefined,
          );
          if (final.sessionId) await attemptWitness(final.sessionId);
          observation.monitor = 'finished';
          const ended = final.evidence
            ? null
            : providerEnding(
                receipts,
                id,
                options,
                bounds.readBytes,
                ending.exitCode,
                ending.signal,
                FOREGROUND_UNREFUSED,
              );
          if (ended) observation.reason = ended.reason;
          if (ended?.refused) {
            observation.monitor = 'unavailable';
            final = { sessionId: null, outcome: 'failed', availability: 'unavailable', text: null, evidence: null };
          }
        }
      } finally {
        fs.closeSync(stdout);
        fs.closeSync(stderr);
      }
    }
    const backgroundWitness =
      options.background && final.sessionId && !final.commandOnly ? await settleWitness(final.sessionId) : null;
    {
      if (
        (options.background &&
          !final.commandOnly &&
          receipts.sourceBaseline(id)?.state === 'ready' &&
          backgroundWitness !== 'ready') ||
        !(await startupContinuous(
          receipts,
          id,
          options,
          bounds,
          runtime,
          observationDeadline,
          undefined,
          observationWork,
        ))
      )
        final = { sessionId: null, outcome: 'unknown', availability: 'pending', text: null, evidence: null };
      if (!options.background && final.sessionId && final.evidence) receipts.standaloneSession(id, final.sessionId);
      if (observation.monitor === 'finished' && final.sessionId) observation.sessionId = final.sessionId;
    }
    const last = receipts.latest(id);
    if (
      !last ||
      last.outcome !== final.outcome ||
      last.availability !== final.availability ||
      !isDeepStrictEqual(last.nativeEnding, final.evidence) ||
      last.askId !== null ||
      last.report?.sha256 !== (final.text === null ? undefined : payloadSha256(final.text))
    )
      await publishOutcome(
        {
          outcome: final.outcome,
          availability: final.availability,
          nativeEnding: final.evidence,
          askId: null,
          ...(await denialFields(final)),
        },
        final.text,
      );
    const status = await finishObservation();
    if (rawOutput && sourceState === 'ready') {
      // The wait for the producer never holds the working folder.
      if (dedicatedDirectory) process.chdir(dedicatedDirectory);
      closed = await closeRawOutput(receipts, id, lease, rawOutput);
    }
    return status;
  } finally {
    try {
      await capture?.close(observationDeadline, runtime);
    } finally {
      try {
        if (!closed) releaseMonitor();
      } finally {
        if (rawOutput) fs.closeSync(rawOutput.fd);
      }
    }
  }
}

export async function waitStandaloneIdentity(
  receipts: DispatchReceipts,
  id: string,
  deadlineMs: number,
): Promise<string | null> {
  const options = receipts.launch(id).standalone;
  if (!options) throw new Error('This launch has no standalone session.');
  const deadline = Date.now() + deadlineMs;
  while (true) {
    const accepted = receipts.standaloneSession(id);
    if (accepted) return accepted;
    if (receipts.latest(id) || Date.now() >= deadline) return null;
    await pause(Math.min(100, deadline - Date.now()));
  }
}

export async function waitStandalone(receipts: DispatchReceipts, id: string, deadlineMs: number): Promise<object> {
  const launch = receipts.launch(id);
  if (launch.transport !== 'standalone' && launch.completion !== 'wait')
    throw new Error('This dispatch launch did not select waited completion.');
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const event = receipts.latest(id);
    if (event)
      return {
        launchId: id,
        state: 'observed',
        eventId: event.eventId,
        outcome: event.outcome,
        availability: event.availability,
      };
    await pause(Math.min(100, deadline - Date.now()));
  }
  return { launchId: id, state: 'deadline' };
}

export const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export function terminalPlan(
  command: string,
  args: string[],
  cwd: string,
  file: string,
  platform = process.platform,
  env = process.env,
  exists = fs.existsSync,
  launcher = terminalLauncher(cwd, platform, env, exists),
): { command: string; args: string[] } {
  file = path.resolve(file);
  const shellPath = (value: string) => (platform === 'win32' ? value.replaceAll('\\', '/') : value);
  const context = standaloneContext(env, cwd);
  const exports = Object.entries(context)
    .map(([key, value]) => (value === null ? `unset ${key}` : `export ${key}=${shellQuote(value)}`))
    .join('\n');
  fs.writeFileSync(
    file,
    `#!/usr/bin/env bash\n${exports}\ncd ${shellQuote(shellPath(cwd))} || exit 1\nexec ${[shellPath(command), ...args].map(shellQuote).join(' ')}\n`,
    { flag: 'wx', mode: 0o700 },
  );
  return launcher(file);
}

export function terminalLauncher(
  cwd: string,
  platform = process.platform,
  env = process.env,
  exists = fs.existsSync,
): (file: string) => { command: string; args: string[] } {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const search = (name: string) =>
    (env.PATH ?? env.Path ?? '')
      .split(platform === 'win32' ? ';' : ':')
      .filter((dir) => paths.isAbsolute(dir))
      .map((dir) => paths.join(dir, name))
      .find(exists);
  if (platform === 'win32') {
    const git = search('git.exe');
    let bash = env.DISPATCH_CLI_BASH;
    if (!bash && git) {
      let ancestor = paths.dirname(git);
      for (let depth = 0; depth < 5 && !bash; depth++) {
        bash = [paths.join(ancestor, 'bin', 'bash.exe'), paths.join(ancestor, 'usr', 'bin', 'bash.exe')].find(exists);
        ancestor = paths.dirname(ancestor);
      }
    }
    const terminal = search('wt.exe');
    if (!terminal || !bash || !exists(bash))
      throw new Error('Windows Terminal and Git Bash are required for --attach.');
    const selectedBash = bash;
    return (file) => ({ command: terminal, args: ['-d', cwd, selectedBash, file.replaceAll('\\', '/')] });
  }
  if (platform === 'darwin')
    return (file) => ({
      command: 'osascript',
      args: ['-e', `tell application "Terminal" to do script ${JSON.stringify(`bash ${shellQuote(file)}`)}`],
    });
  if (env.TMUX) return (file) => ({ command: 'tmux', args: ['new-window', `bash ${shellQuote(file)}`] });
  const terminal = search('x-terminal-emulator');
  if (terminal) return (file) => ({ command: terminal, args: ['-e', 'bash', file] });
  const gnome = search('gnome-terminal');
  if (gnome) return (file) => ({ command: gnome, args: ['--', 'bash', file] });
  throw new Error('A supported terminal is required for --attach.');
}
