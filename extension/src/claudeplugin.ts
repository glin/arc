import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { childEnv, unstartable } from './agenthost';
import type { Launch } from './composerview';
import { ARC_IDENTITY } from './identity';
import type { ProcessStartSite } from './performancediagnostics';
import { BundledTools, resolveToolRuntime } from './bundledtools';
import { acquireToolLock, admitToolPath, canonicalToolPath, retainedToolOwnership } from './toolownership';
import { compareVersion, parseVersion } from './domain/version';

const PLUGIN = 'arc-hooks@arc';
const CLAUDE_SNAPSHOT_FLOOR = parseVersion('2.1.268')!;
export const PLUGIN_OUTPUT_BYTES = 64 * 1024;
export const PLUGIN_READ_MS = 15_000;
export const PLUGIN_WRITE_MS = 120_000;

export interface PluginTarget {
  key: string;
  dismissalKey: string;
  cwd: string;
  home: string;
  launch: Launch;
  env: NodeJS.ProcessEnv;
  runtime?: string;
  checkout?: string;
}

export function canonicalPluginPath(value: string, platform = process.platform): string {
  return canonicalToolPath(platform === 'win32' ? value.replace(/^\/([a-z])\//i, '$1:/') : value, platform);
}

export function pluginTarget(cwd: string, home: string, launch: Launch, host: string): PluginTarget {
  const folder = canonicalPluginPath(cwd);
  const config = canonicalPluginPath(home);
  const env = childEnv(process.env, launch.env);
  // Freeze the resolved configuration home even when its environment value was relative.
  env.CLAUDE_CONFIG_DIR = config;
  const identity = JSON.stringify([host, config, folder]);
  return {
    key: JSON.stringify([identity, launch.command, launch.leadingArgs, Object.entries(env).sort()]),
    dismissalKey: `${ARC_IDENTITY.commandPrefix}.claudeSnapshots.dismissed:${createHash('sha256').update(identity).digest('hex')}`,
    cwd: folder,
    home: config,
    launch: { ...launch, leadingArgs: [...launch.leadingArgs], env: { ...launch.env } },
    env,
  };
}

export interface PluginCommand {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeout: number;
  mutation: boolean;
}
export interface PluginOutput {
  stdout: string;
  stderr: string;
}
export type PluginRunner = (command: PluginCommand, signal: AbortSignal) => Promise<PluginOutput>;
export type PluginSpawn = (command: PluginCommand) => ChildProcessWithoutNullStreams;

export class PluginProcessError extends Error {
  constructor(
    message: string,
    readonly retainOwnership = false,
  ) {
    super(message);
  }
}

// Starts setup commands. `starts` times the synchronous part of each `spawn` call under the caller that it names.
export function pluginSpawn(starts?: ProcessStartSite): PluginSpawn {
  return (command) => {
    const refusal = unstartable(command.command, process.platform);
    if (refusal) throw new Error(refusal);
    const began = starts ? starts.recorder.processStartBegan() : 0;
    try {
      return spawn(command.command, command.args, {
        cwd: command.cwd,
        env: command.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } finally {
      starts?.recorder.processStartEnded(starts.caller, began);
    }
  };
}
const setupSpawn = pluginSpawn();

// The session spawner rereads the host environment and exposes only default-signal termination.
// Setup uses the captured launch environment and configuration directory. Each command has a time limit.
export function pluginRunner(start: PluginSpawn = setupSpawn): PluginRunner {
  return (command, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new PluginProcessError('Setup of Claude hooks was canceled.'));
        return;
      }
      let child: ChildProcessWithoutNullStreams;
      try {
        child = start(command);
      } catch (error) {
        reject(error);
        return;
      }
      const chunks: Buffer[][] = [[], []];
      const bytes = [0, 0];
      let failure: string | null = null;
      let code: number | null = null;
      let exited = false;
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        const stdout = Buffer.concat(chunks[0]).toString('utf8');
        const stderr = Buffer.concat(chunks[1]).toString('utf8');
        if (failure || code !== 0 || signal.aborted) {
          reject(
            new PluginProcessError(
              failure ?? (stderr.trim() || stdout.trim() || 'Setup of Claude hooks failed.'),
              command.mutation && !!failure,
            ),
          );
        } else resolve({ stdout, stderr });
      };
      const settleFailure = () => {
        if (!exited || !failure) return;
        settle();
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      };
      const stop = (message: string) => {
        if (failure) return;
        failure = message;
        // A canceled mutation retains its lock. Direct-child termination does not establish descendant settlement.
        if (!exited) child.kill('SIGKILL');
        settleFailure();
      };
      const cancel = () => stop('Setup of Claude hooks was canceled.');
      const timer = setTimeout(() => stop('Setup of Claude hooks exceeded its time limit.'), command.timeout);
      signal.addEventListener('abort', cancel, { once: true });
      [child.stdout, child.stderr].forEach((stream, index) =>
        stream.on('data', (value: Buffer | string) => {
          if (failure) return;
          const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
          bytes[index] += chunk.length;
          if (bytes[index] > PLUGIN_OUTPUT_BYTES) {
            stop('Setup of Claude hooks returned too much output.');
            return;
          }
          chunks[index].push(chunk);
        }),
      );
      child.on('error', (error) => {
        failure ??= error.message;
        settleFailure();
      });
      child.on('exit', (exit) => {
        code = exit;
        exited = true;
        settleFailure();
      });
      child.on('close', settle);
      child.stdin.end();
      if (signal.aborted) cancel();
    });
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function json(text: string): unknown {
  return JSON.parse(text);
}

function readJson(file: string): unknown | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size > PLUGIN_OUTPUT_BYTES) throw new Error(`${file} is too large to read for setup of Claude hooks.`);
    const buffer = Buffer.alloc(PLUGIN_OUTPUT_BYTES + 1);
    const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (count > PLUGIN_OUTPUT_BYTES) throw new Error(`${file} is too large to read for setup of Claude hooks.`);
    return json(buffer.subarray(0, count).toString('utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export interface PluginEntry {
  scope: string;
  path: string;
  version: string;
  enabled: boolean;
}
export type PluginState = {
  state: 'missing' | 'enabled' | 'disabled' | 'unknown';
  message: string;
  entries?: PluginEntry[];
};
const unknown = (message: string): PluginState => ({ state: 'unknown', message });

function applicable(entry: Record<string, unknown>, cwd: string): boolean {
  if (entry.scope === 'user' || entry.scope === 'managed') return true;
  if (entry.scope !== 'project' && entry.scope !== 'local')
    throw new Error('Claude returned an unsupported plugin scope.');
  if (typeof entry.projectPath !== 'string' || !path.isAbsolute(entry.projectPath))
    throw new Error('Claude returned no plugin project folder.');
  const project = canonicalPluginPath(entry.projectPath);
  const relative = path.relative(project, cwd);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

export function listedPlugin(value: unknown, cwd: string): PluginState {
  if (
    !Array.isArray(value) ||
    !value.every(
      (entry) =>
        object(entry) &&
        typeof entry.id === 'string' &&
        typeof entry.enabled === 'boolean' &&
        typeof entry.scope === 'string' &&
        typeof entry.version === 'string' &&
        (typeof entry.installPath === 'string' || typeof entry.readFromFolder === 'string'),
    )
  )
    return unknown('Claude returned an unreadable plugin list.');
  try {
    const entries = value.filter((entry) => entry.id === PLUGIN && applicable(entry, cwd));
    if (!entries.length) return { state: 'missing', message: 'Claude hooks are not installed for this folder.' };
    const scopes = entries.map((entry) => entry.scope);
    if (new Set(scopes).size !== scopes.length || entries.some((entry) => entry.enabled !== entries[0].enabled))
      return unknown('Claude returned conflicting installations of Claude hooks.');
    if (entries.some((entry) => entry.errors !== undefined && (!Array.isArray(entry.errors) || entry.errors.length)))
      return unknown('Claude could not load Claude hooks.');
    if (entries.some((entry) => !fs.statSync(entry.readFromFolder || entry.installPath).isDirectory()))
      return unknown('The folder for Claude hooks is unavailable.');
    return entries[0].enabled
      ? {
          state: 'enabled',
          message: 'Claude hooks are installed and enabled for this folder.',
          entries: entries.map((entry) => ({
            scope: entry.scope,
            path: canonicalPluginPath(entry.readFromFolder || entry.installPath),
            version: entry.version,
            enabled: entry.enabled,
          })),
        }
      : {
          state: 'disabled',
          message: 'Claude hooks are disabled for this folder. Enable arc-hooks@arc in Claude to use them.',
        };
  } catch (error) {
    return unknown(errorMessage(error));
  }
}

export type PluginReadJson = (file: string) => unknown | undefined;

function healthyRegistry(target: PluginTarget, read: PluginReadJson): boolean {
  const registry = read(path.join(target.home, 'plugins', 'installed_plugins.json'));
  if (registry === undefined) return true;
  if (!object(registry) || registry.version !== 2 || !object(registry.plugins)) return false;
  for (const [id, installs] of Object.entries(registry.plugins)) {
    if (
      !Array.isArray(installs) ||
      !installs.every(
        (entry) =>
          object(entry) &&
          typeof entry.scope === 'string' &&
          typeof entry.installPath === 'string' &&
          typeof entry.version === 'string',
      )
    )
      return false;
    for (const entry of installs) applicable(entry, target.cwd);
    if (id === PLUGIN && installs.some((entry) => applicable(entry, target.cwd))) return false;
  }
  return true;
}

function snapshotSettings(target: PluginTarget, read: PluginReadJson): boolean {
  if (Object.entries(target.env).some(([key, value]) => key.toUpperCase() === 'CLAUDE_CODE_PLUGIN_CACHE_DIR' && value))
    throw new Error(
      'Claude uses a redirected plugins folder. Set up Claude hooks through Claude for this configuration.',
    );
  const files = [path.join(target.home, 'settings.json')];
  for (let folder = target.cwd; ; folder = path.dirname(folder)) {
    files.push(path.join(folder, '.claude', 'settings.json'), path.join(folder, '.claude', 'settings.local.json'));
    if (path.dirname(folder) === folder) break;
  }
  let disabled = false;
  for (const file of new Set(files)) {
    const settings = read(file);
    if (settings === undefined) continue;
    if (!object(settings) || (settings.enabledPlugins !== undefined && !object(settings.enabledPlugins)))
      throw new Error('Claude settings for Claude hooks are unreadable.');
    if (settings.env !== undefined) {
      if (!object(settings.env)) throw new Error('Claude settings for Claude hooks are unreadable.');
      // Setup does not resolve settings-derived runtime or storage overrides.
      if (
        Object.keys(settings.env).some((key) =>
          [
            'PATH',
            'PATHEXT',
            'NODE_OPTIONS',
            'NODE_PATH',
            'CLAUDE_CONFIG_DIR',
            'CLAUDE_CODE_PLUGIN_CACHE_DIR',
          ].includes(key.toUpperCase()),
        )
      )
        throw new Error(
          'Claude settings change the runtime or plugins folder for Claude hooks. Set up Claude hooks through Claude for this configuration.',
        );
    }
    if (object(settings.enabledPlugins) && PLUGIN in settings.enabledPlugins) {
      const enabled = settings.enabledPlugins[PLUGIN];
      if (typeof enabled !== 'boolean') throw new Error('Claude settings for Claude hooks are unreadable.');
      if (!enabled) disabled = true;
    }
  }
  return disabled;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ClaudePluginSetup {
  constructor(
    private readonly run: PluginRunner = pluginRunner(),
    private readonly expectedDirectory?: string,
    private readonly read: PluginReadJson = readJson,
    private readonly tools?: BundledTools,
    private readonly resolveNode = resolveToolRuntime,
    // The command line installer keeps its own recovery advice for a marketplace conflict.
    private readonly commandLine = false,
  ) {}

  private command(
    target: PluginTarget,
    args: string[],
    signal: AbortSignal,
    mutation = false,
    node = false,
  ): Promise<PluginOutput> {
    if (signal.aborted) return Promise.reject(new PluginProcessError('Setup of Claude hooks was canceled.'));
    return this.run(
      {
        command: node ? (target.runtime ?? 'node') : target.launch.command,
        args: node ? args : [...target.launch.leadingArgs, ...args],
        cwd: target.cwd,
        env: node
          ? { ...target.env, ELECTRON_RUN_AS_NODE: undefined, NODE_OPTIONS: undefined, NODE_PATH: undefined }
          : target.env,
        timeout: mutation ? PLUGIN_WRITE_MS : PLUGIN_READ_MS,
        mutation,
      },
      signal,
    );
  }

  async detect(target: PluginTarget, signal: AbortSignal): Promise<PluginState> {
    try {
      const disabled = snapshotSettings(target, this.read);
      const result = await this.command(target, ['plugin', 'list', '--json'], signal);
      const state = listedPlugin(json(result.stdout), target.cwd);
      if (state.state !== 'missing') return state;
      if (!healthyRegistry(target, this.read))
        return unknown('Installation data for Claude hooks is unreadable or disagrees with the Claude plugin list.');
      if (disabled)
        return {
          state: 'disabled',
          message: 'Claude hooks are disabled for this folder. Enable arc-hooks@arc in Claude to use them.',
        };
      return state;
    } catch (error) {
      return unknown(errorMessage(error));
    }
  }

  private async node(target: PluginTarget, signal: AbortSignal): Promise<void> {
    try {
      const output = await this.command(target, ['--version'], signal, false, true);
      if (!/^v(1[89]|[2-9]\d|[1-9]\d{2,})\.\d+\.\d+\s*$/.test(output.stdout))
        throw new Error('Unrecognized Node version.');
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(
        "Claude hooks need Node.js in the editor's launch environment. Install Node.js, restart the editor, then run Arc: Set Up Claude Hooks.",
        { cause: error },
      );
    }
  }

  private async marketplace(target: PluginTarget, signal: AbortSignal): Promise<boolean> {
    const output = await this.command(target, ['plugin', 'marketplace', 'list', '--json'], signal);
    const entries = json(output.stdout);
    if (
      !Array.isArray(entries) ||
      !entries.every(
        (entry) =>
          object(entry) && typeof entry.name === 'string' && (typeof entry.source === 'string' || object(entry.source)),
      )
    )
      throw new Error('Claude returned an unreadable marketplace list.');
    const selected = entries.filter((entry) => entry.name === 'arc');
    if (!selected.length) return false;
    if (selected.length !== 1) throw new Error('Claude returned conflicting arc marketplaces.');
    const source = object(selected[0].source) ? selected[0].source : selected[0];
    const type = source.source;
    const owned =
      (!this.tools && type === 'github' && source.repo === 'glin/arc' && !source.ref) ||
      (!this.tools &&
        type === 'git' &&
        typeof source.url === 'string' &&
        /^https:\/\/github\.com\/glin\/arc(?:\.git)?\/?$/.test(source.url) &&
        !source.ref) ||
      ((this.tools !== undefined || this.expectedDirectory !== undefined) &&
        type === 'directory' &&
        typeof source.path === 'string' &&
        canonicalPluginPath(source.path) ===
          canonicalPluginPath(this.tools?.configuration(target.home).source ?? this.expectedDirectory!));
    if (!owned) {
      const actual = `${String(type)} (${String(source.path ?? source.url ?? source.repo ?? 'location unavailable')})`;
      const expected = this.tools?.configuration(target.home).source ?? this.expectedDirectory ?? 'glin/arc';
      const sameCheckout =
        this.tools &&
        target.checkout &&
        type === 'directory' &&
        typeof source.path === 'string' &&
        canonicalPluginPath(source.path) === canonicalPluginPath(target.checkout);
      if (!this.commandLine) {
        const at = String(source.path ?? source.url ?? source.repo ?? 'an unreported location');
        throw new Error(
          `Claude Code already has an arc marketplace at ${at}. Arc needs ${expected} to set up its hooks.`,
        );
      }
      throw new Error(
        `${sameCheckout ? 'The arc marketplace uses this checkout. Local installation requires managed plugin storage.' : 'The arc marketplace uses another source.'} ` +
          `Actual source: ${actual}. Expected source: ${expected}. Claude home: ${target.home}. ` +
          'Existing hooks are preserved. Use --no-hooks to update the extension without refreshing or checking hook compatibility. ' +
          'For one-time migration choices, see docs/installation.md#legacy-checkout-plugin-recovery.',
      );
    }
    return true;
  }

  // Errors shared with other Arc setup name Claude hooks when this setup reports them.
  async install(target: PluginTarget, signal: AbortSignal): Promise<string> {
    try {
      return await this.installAdmitted(target, signal);
    } catch (error) {
      const message = errorMessage(error);
      if (!message.startsWith('Arc setup ')) throw error;
      throw new Error(message.replace('Arc setup', 'Setup of Claude hooks'), { cause: error });
    }
  }

  private async installAdmitted(target: PluginTarget, signal: AbortSignal): Promise<string> {
    if (signal.aborted) throw new PluginProcessError('Setup of Claude hooks was canceled.');
    snapshotSettings(target, this.read);
    if (this.tools) {
      const frozen = { ...target, runtime: this.resolveNode(target.env, target.cwd) };
      return this.tools.owned((token) => this.installOwned(frozen, signal, token), signal);
    }
    return this.installOwned(target, signal);
  }

  private async installOwned(target: PluginTarget, signal: AbortSignal, token = ''): Promise<string> {
    const lock = acquirePluginLock(target.home);
    let retain = false;
    try {
      const state = await this.detect(target, signal);
      if (signal.aborted) throw new PluginProcessError('Setup of Claude hooks was canceled.');
      let updating = false;
      if (state.state === 'enabled') {
        if (!this.tools) return state.message;
        await this.marketplace(target, signal);
        const previous = this.tools.registration(target.home);
        const entries = state.entries ?? [];
        const recovering =
          previous &&
          !previous.complete &&
          previous.contentId === this.tools.bundle.payload.contentId &&
          typeof previous.operation === 'string' &&
          previous.operation.length > 0 &&
          entries.length === 1 &&
          entries[0].scope === 'user' &&
          canonicalPluginPath(entries[0].path) === this.tools.configuration(target.home).plugin &&
          this.tools.matchesPlugin(entries[0].path);
        if (
          !previous ||
          entries.length !== 1 ||
          entries[0].scope !== 'user' ||
          (!recovering && (!previous.observedPath || canonicalPluginPath(entries[0].path) !== previous.observedPath))
        )
          throw new Error(
            'Claude hooks are already installed another way, so Arc did not change them. Check the arc-hooks plugin with /plugin in Claude.',
          );
        if (
          previous.complete &&
          previous.contentId === this.tools.bundle.payload.contentId &&
          this.tools.matchesPlugin(entries[0].path)
        )
          return state.message;
        updating = true;
      }
      if (state.state !== 'missing' && !updating) throw new Error(state.message);
      const version = await this.command(target, ['--version'], signal);
      const match = /^(\d+\.\d+\.\d+)(?:\s+\(Claude Code\))?\s*$/.exec(version.stdout.trim());
      const reported = match ? parseVersion(match[1]) : null;
      if (!reported || compareVersion(reported, CLAUDE_SNAPSHOT_FLOOR) < 0)
        throw new Error('Claude hooks need Claude Code 2.1.268 or later. Upgrade Claude, then retry.');
      await this.node(target, signal);
      await this.marketplace(target, signal);
      this.tools?.publish(target.home, token);
      if (!(await this.marketplace(target, signal))) {
        await this.command(
          target,
          [
            'plugin',
            'marketplace',
            'add',
            this.tools?.configuration(target.home).source ?? this.expectedDirectory ?? 'glin/arc',
          ],
          signal,
          true,
        );
        if (!(await this.marketplace(target, signal))) throw new Error('Claude did not register the arc marketplace.');
      }
      if (this.tools) await this.command(target, ['plugin', 'marketplace', 'update', 'arc'], signal, true);
      const action = updating ? 'update' : 'install';
      const output = await this.command(target, ['plugin', action, PLUGIN, '--scope', 'user', '--json'], signal, true);
      const result = json(output.stdout.trim().split(/\r?\n/).at(-1) ?? '');
      if (
        !object(result) ||
        result.command !== action ||
        result.outcome !== 'ok' ||
        (result.pluginId !== undefined && result.pluginId !== PLUGIN) ||
        (result.scope !== undefined && result.scope !== 'user')
      )
        throw new Error(
          object(result) && typeof result.message === 'string'
            ? result.message
            : 'Claude did not confirm installation of Claude hooks.',
        );
      const installed = await this.detect(target, signal);
      if (installed.state !== 'enabled') throw new Error(installed.message);
      if (this.tools) {
        const entries = installed.entries ?? [];
        if (entries.length !== 1 || entries[0].scope !== 'user')
          throw new Error('Claude selected a different scope for Claude hooks. Arc setup remains incomplete.');
        if (!this.tools.matchesPlugin(entries[0].path))
          throw new Error('Claude selected different files for Claude hooks. Arc setup remains incomplete.');
      }
      try {
        await this.node(target, signal);
      } catch (error) {
        throw new Error(`${installed.message} ${errorMessage(error)} File capture has not been checked.`, {
          cause: error,
        });
      }
      if (signal.aborted) throw new PluginProcessError('Setup of Claude hooks was canceled.');
      if (this.tools) this.tools.complete(target.home, installed.entries![0].path, token);
      return `${installed.message} Start a new Claude session, or restart a running one, to load them. Arc has not checked that file changes are recorded. Earlier changes may have no diffs.`;
    } catch (error) {
      retain = retainedToolOwnership(error);
      if (retain)
        throw new Error(
          `${errorMessage(error)} Setup ownership remains at ${lock.file}. Close related Claude processes before resolving it manually.`,
          { cause: error },
        );
      if (!retain) this.tools?.rollback(target.home, token);
      throw error;
    } finally {
      if (!retain) lock.release();
    }
  }
}

export function acquirePluginLock(home: string): { file: string; release(): void } {
  return acquireToolLock(path.join(admitToolPath(home), '.arc-snapshot-setup.lock'));
}

export interface PluginOfferPorts {
  target(): PluginTarget | null;
  dismissed(key: string): boolean;
  dismiss(key: string): Promise<void>;
  offer(): Promise<string | undefined>;
  report(message: string, error: boolean): void;
}

export class ClaudePluginOffer {
  private disposed = false;
  private controller: AbortController | null = null;
  private pending: Promise<void> | null = null;
  private cached: string | null = null;
  private offered = false;
  constructor(
    private readonly ports: PluginOfferPorts,
    private readonly setup = new ClaudePluginSetup(),
  ) {}

  invalidate(): void {
    this.cached = null;
    this.controller?.abort();
  }
  dispose(): Promise<void> {
    this.disposed = true;
    this.invalidate();
    return this.pending ?? Promise.resolve();
  }

  check(explicit = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.pending) return this.pending.then(() => this.check(explicit));
    const target = this.ports.target();
    if (!target) {
      if (explicit)
        this.ports.report('Open a trusted project folder with Claude Code available to set up Claude hooks.', true);
      return Promise.resolve();
    }
    if (!explicit && (this.cached === target.key || this.offered || this.ports.dismissed(target.dismissalKey)))
      return Promise.resolve();
    const controller = new AbortController();
    this.controller = controller;
    const current = () => !this.disposed && !controller.signal.aborted && this.ports.target()?.key === target.key;
    const pending = (async () => {
      const state = await this.setup.detect(target, controller.signal);
      if (!current()) return;
      this.cached = target.key;
      if (state.state !== 'missing' && !(explicit && state.state === 'enabled')) {
        if (explicit) this.ports.report(state.message, state.state !== 'enabled');
        return;
      }
      this.offered = true;
      const answer = await new Promise<string | undefined>((resolve, reject) => {
        const cancel = () => resolve(undefined);
        controller.signal.addEventListener('abort', cancel, { once: true });
        void this.ports
          .offer()
          .then((choice) => {
            if (choice === 'Install' && !current() && !this.disposed) {
              this.cached = null;
              this.offered = false;
              void this.check(true);
            }
            resolve(choice);
          }, reject)
          .finally(() => controller.signal.removeEventListener('abort', cancel));
        if (controller.signal.aborted) cancel();
      });
      if (!current()) {
        return;
      }
      if (answer === 'Not now') await this.ports.dismiss(target.dismissalKey);
      if (answer !== 'Install' || !current()) return;
      try {
        const message = await this.setup.install(target, controller.signal);
        this.cached = null;
        if (current()) this.ports.report(message, false);
      } catch (error) {
        this.cached = null;
        if (current()) this.ports.report(errorMessage(error), true);
      }
    })().catch((error) => {
      if (current()) this.ports.report(errorMessage(error), true);
    });
    this.pending = pending;
    void pending.finally(() => {
      if (this.pending === pending) {
        this.pending = null;
        this.controller = null;
      }
    });
    return pending;
  }
}
