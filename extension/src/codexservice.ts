// Turns the Remote Control of the Codex background service off and on again, through short exchanges with that service.
// The Codex terminal keeps its sessions in the service. Codex gives one app-server of an account the connection, so the
// service must let go before a session of Arc can connect.

import { createHash, randomBytes } from 'node:crypto';
import { readFile, readlink, realpath } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import type { ChildLike, Spawner } from './agenthost';
import { codexRemoteControlQualified, REMOTE_EPHEMERAL, type ClientInfo } from './codexwire';

// How the connecting Codex child was started. Each service command starts the same way, so it reads the same Codex home.
export interface CodexServiceLaunch {
  command: string;
  leadingArgs: readonly string[];
  cwd: string;
  env: Record<string, string>;
  inheritedEnvironment?: NodeJS.ProcessEnv;
  clientInfo: ClientInfo;
}

// The file reads of the service check. Tests inject them.
export interface CodexServiceFiles {
  realpath(path: string): Promise<string>;
  readlink(path: string): Promise<string>;
  readText(path: string): Promise<string>;
}

const FILES: CodexServiceFiles = {
  realpath: (path) => realpath(path),
  readlink: (path) => readlink(path),
  readText: (path) => readFile(path, 'utf8'),
};

// Covers the service check and the requests of one exchange.
const EXCHANGE_DEADLINE_MS = 5_000;

type Json = Record<string, unknown>;
type Ask = (method: string, params: Json) => Promise<Json>;

// The service answered a request with an error.
class Refused extends Error {}

function object(value: unknown): Json | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}

function bytes(chunk: string | Buffer): Buffer {
  return typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
}

export class CodexService {
  // Each service that Arc turned off and has not turned on again, by socket path. `launch` started the exchange, and
  // `saved` is the Remote Control setting that the Codex terminal had saved then.
  private readonly taken = new Map<string, { launch: CodexServiceLaunch; saved: boolean | null }>();
  private running: Promise<void> = Promise.resolve();
  private readonly platform: NodeJS.Platform;
  private readonly files: CodexServiceFiles;

  constructor(
    private readonly spawner: Spawner,
    options: { platform?: NodeJS.Platform; files?: CodexServiceFiles } = {},
  ) {
    this.platform = options.platform ?? process.platform;
    this.files = options.files ?? FILES;
  }

  // Whether Arc turned a service off and has not turned it on again.
  holds(): boolean {
    return this.taken.size > 0;
  }

  // Turns the service's Remote Control off, when it runs and is not off already.
  take(launch: CodexServiceLaunch): Promise<void> {
    return this.queue(() =>
      this.exchange(launch, async (ask, socketPath) => {
        const record = this.taken.get(socketPath) ?? { launch, saved: await this.savedSetting(socketPath) };
        const { status } = await ask('remoteControl/status/read', {});
        if (typeof status !== 'string' || status === 'disabled') return;
        // The record comes before the request, so that a window that closes now gives the service back. Nothing waits
        // between the two, so a record never stands for a request that Arc did not send.
        this.taken.set(socketPath, record);
        try {
          await ask('remoteControl/disable', REMOTE_EPHEMERAL);
        } catch (error) {
          // Without an answer, the service can be off.
          if (error instanceof Refused) this.taken.delete(socketPath);
        }
      }),
    );
  }

  // Turns on each service that `take` turned off, once. A failure is dropped.
  giveBack(): Promise<void> {
    return this.queue(async () => {
      const taken = [...this.taken];
      this.taken.clear();
      for (const [socketPath, { launch, saved }] of taken) {
        await this.exchange(launch, async (ask, current) => {
          // Another service can answer by now. Arc did not turn that one off.
          if (current !== socketPath) return;
          // The reader turned the setting off in the terminal after Arc took the service. The read comes directly before
          // the request, so that it also sees a change during this exchange.
          if (saved === true && (await this.savedSetting(socketPath)) === false) return;
          await ask('remoteControl/enable', REMOTE_EPHEMERAL);
        });
      }
    });
  }

  private queue(work: () => Promise<void>): Promise<void> {
    const done = this.running.then(work);
    this.running = done.catch(() => undefined);
    return this.running;
  }

  // The setting that the Codex terminal reads. Null when the file cannot be read.
  private async savedSetting(socketPath: string): Promise<boolean | null> {
    const { dirname, join } = this.platform === 'win32' ? win32 : posix;
    try {
      const file = join(dirname(dirname(socketPath)), 'app-server-daemon', 'settings.json');
      const settings = object(JSON.parse(await this.files.readText(file)));
      return settings && settings.remoteControlEnabled === true;
    } catch {
      return null;
    }
  }

  // Checks the service, then runs `talk` on one connection to it. Every failure ends the exchange without a result.
  private async exchange(
    launch: CodexServiceLaunch,
    talk: (ask: Ask, socketPath: string) => Promise<void>,
  ): Promise<void> {
    let child: ChildLike | undefined;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error('the deadline passed')), EXCHANGE_DEADLINE_MS);
    timer.unref?.();
    const start = (...args: string[]): ChildLike => {
      stop.signal.throwIfAborted();
      child = this.spawner(
        launch.command,
        [...launch.leadingArgs, 'app-server', ...args],
        launch.cwd,
        launch.env,
        'codex',
        undefined,
        launch.inheritedEnvironment,
      );
      // A write to a child that has ended reports here. Its exit ends the exchange.
      child.stdin.on?.('error', () => undefined);
      child.stderr.on('data', () => undefined);
      return child;
    };
    // Closing the input also ends a child behind a wrapper, which a signal does not reach.
    const end = () => {
      try {
        child?.stdin.end();
        child?.kill();
      } catch {
        // The child has ended already.
      }
    };
    const aborted = new Promise<never>((_resolve, reject) =>
      stop.signal.addEventListener('abort', () => reject(stop.signal.reason as Error), { once: true }),
    );
    const work = async () => {
      const socketPath = await this.socketPath(start('daemon', 'version'));
      if (!socketPath) return;
      const { ask, notify } = await connect(start('proxy', '--sock', socketPath), stop.signal);
      const opened = await ask('initialize', {
        clientInfo: launch.clientInfo,
        // Codex refuses every Remote Control request without it.
        capabilities: { experimentalApi: true },
      });
      notify('initialized');
      // An older service can ignore `ephemeral` and save the setting.
      if (!codexRemoteControlQualified(opened.userAgent)) return;
      await talk(ask, socketPath);
    };
    try {
      await Promise.race([work(), aborted]);
    } catch {
      // No answer.
    } finally {
      clearTimeout(timer);
      stop.abort(new Error('the exchange ended'));
      end();
    }
  }

  // The socket of the service that Codex manages, from `daemon version`. Null for any other answer.
  private async socketPath(child: ChildLike): Promise<string | null> {
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk) => output.push(bytes(chunk)));
    child.stdin.end();
    await new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    const version = object(JSON.parse(Buffer.concat(output).toString('utf8')));
    const socketPath = version?.socketPath;
    if (!version?.backend || typeof socketPath !== 'string' || !socketPath) return null;
    if (this.platform === 'win32') return socketPath;
    // Codex links the path to a socket named after the path itself. A socket that SSH forwards to the path is no such link.
    const folder = await this.files.realpath(posix.dirname(socketPath));
    const name = createHash('sha256')
      .update(posix.join(folder, posix.basename(socketPath)))
      .digest('hex');
    return posix.basename(await this.files.readlink(socketPath)) === name ? socketPath : null;
  }
}

// Opens a WebSocket through the proxy, which copies its input and output to the service's socket, and returns the
// functions that send one JSON-RPC message. A proxy that ends, a refused upgrade and an abort reject every request.
async function connect(proxy: ChildLike, signal: AbortSignal): Promise<{ ask: Ask; notify: (method: string) => void }> {
  const waiting = new Map<number, { resolve: (result: Json) => void; reject: (error: Error) => void }>();
  let failure: Error | null = null;
  let received: Buffer = Buffer.alloc(0);
  let message: Buffer[] = [];
  let upgraded: (() => void) | null = null;
  let refused: (error: Error) => void = () => undefined;

  const fail = (error: Error) => {
    failure ??= error;
    refused(failure);
    for (const { reject } of waiting.values()) reject(failure);
    waiting.clear();
  };
  const send = (opcode: number, payload: Buffer) => proxy.stdin.write(clientFrame(opcode, payload));
  const deliver = (text: string) => {
    const reply = object(JSON.parse(text));
    if (!reply || typeof reply.id !== 'number' || reply.method !== undefined) return;
    const request = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.error !== undefined) request?.reject(new Refused(JSON.stringify(reply.error)));
    else request?.resolve(object(reply.result) ?? {});
  };
  const read = () => {
    if (upgraded) {
      const head = received.indexOf('\r\n\r\n');
      if (head < 0) return;
      if (!/^HTTP\/1\.1 101 /.test(received.toString('latin1', 0, head + 2)))
        throw new Error('the service refused the upgrade');
      received = received.subarray(head + 4);
      upgraded();
      upgraded = null;
    }
    for (let frame = serverFrame(received); frame; frame = serverFrame(received)) {
      received = received.subarray(frame.size);
      if (frame.opcode === 8) throw new Error('the service closed the connection');
      if (frame.opcode === 9) send(10, frame.payload);
      if (frame.opcode > 2) continue;
      message.push(frame.payload);
      if (!frame.final) continue;
      const text = Buffer.concat(message).toString('utf8');
      message = [];
      deliver(text);
    }
  };

  proxy.on('error', fail);
  // `exit` can come before the last output of the proxy.
  proxy.on('close', () => fail(new Error('the proxy ended')));
  signal.addEventListener('abort', () => fail(signal.reason as Error), { once: true });
  const open = new Promise<void>((resolve, reject) => {
    upgraded = resolve;
    refused = reject;
  });
  proxy.stdout.on('data', (chunk) => {
    if (failure) return;
    received = Buffer.concat([received, bytes(chunk)]);
    try {
      read();
    } catch (error) {
      fail(error as Error);
    }
  });
  proxy.stdin.write(
    'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  await open;

  let lastId = 0;
  const notify = (method: string) => send(1, Buffer.from(JSON.stringify({ method })));
  const ask: Ask = (method, params) =>
    new Promise((resolve, reject) => {
      if (failure) {
        reject(failure);
        return;
      }
      const id = ++lastId;
      waiting.set(id, { resolve, reject });
      send(1, Buffer.from(JSON.stringify({ id, method, params })));
    });
  return { ask, notify };
}

// One whole frame to the service. A client masks every frame. The requests of Arc and the answer to a ping stay below
// 64 KiB, so the frame does not use the 64-bit length.
function clientFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const long = payload.length >= 126;
  const head = Buffer.alloc(long ? 4 : 2);
  head[0] = 0x80 | opcode;
  head[1] = 0x80 | (long ? 126 : payload.length);
  if (long) head.writeUInt16BE(payload.length, 2);
  return Buffer.concat([head, mask, payload.map((byte, index) => byte ^ mask[index % 4])]);
}

// The first frame of `data`, or null while it is incomplete. The service sends unmasked frames.
function serverFrame(data: Buffer): { opcode: number; final: boolean; payload: Buffer; size: number } | null {
  if (data.length < 2) return null;
  if (data[1] & 0x80) throw new Error('the service sent a masked frame');
  let length = data[1] & 0x7f;
  let start = 2;
  if (length === 126) {
    if (data.length < 4) return null;
    length = data.readUInt16BE(2);
    start = 4;
  } else if (length === 127) {
    if (data.length < 10) return null;
    length = Number(data.readBigUInt64BE(2));
    start = 10;
  }
  const size = start + length;
  if (data.length < size) return null;
  return { opcode: data[0] & 0x0f, final: Boolean(data[0] & 0x80), payload: data.subarray(start, size), size };
}
