// A Codex background service for Node tests, behind fake `daemon version` and `proxy` processes. It starts nothing.

import { createHash } from 'node:crypto';
import type { ChildLike } from '../src/agenthost';
import type { CodexServiceFiles } from '../src/codexservice';

const SOCKET = '/home/.codex/app-server-control/app-server-control.sock';
// The parent folder of the socket is itself a link, so a check that skips `realpath` fails.
const REAL_SOCKET = '/real/.codex/app-server-control/app-server-control.sock';

export class FakeCodexService {
  status = 'connected';
  userAgent = 'arc/0.180.0 (test)';
  // The `daemon version` output. Null stands for no service.
  version: string | null = JSON.stringify({ status: 'running', backend: 'pid', socketPath: SOCKET });
  link: string | null = `/tmp/codex-daemon/${createHash('sha256').update(REAL_SOCKET).digest('hex')}`;
  settings: string | null = '{"remoteControlEnabled":true}';
  upgrade = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n';
  // Turns one reply into the frames that carry it.
  frames = (text: string): Buffer[] => [serverFrame(1, Buffer.from(text))];
  // The size of each output chunk.
  chunk = Infinity;
  readonly silent = new Set<string>();
  readonly refused = new Set<string>();
  // Runs after the request is recorded and before its answer.
  onRequest: (method: string) => void = () => undefined;
  readonly launches: {
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    inherited: unknown;
  }[] = [];
  readonly messages: { id?: number; method: string; params?: Record<string, unknown> }[] = [];
  readonly pongs: string[] = [];
  readonly running = new Set<ChildLike>();

  readonly files: CodexServiceFiles = {
    realpath: async (path) => path.replace(/^\/home\//, '/real/'),
    readlink: async () => {
      if (this.link === null) throw new Error('EINVAL');
      return this.link;
    },
    readText: async (path) => {
      if (this.settings === null || path.replace(/\\/g, '/') !== '/home/.codex/app-server-daemon/settings.json')
        throw new Error(`ENOENT ${path}`);
      return this.settings;
    },
  };

  // The `disable` and `enable` requests, which must all be ephemeral.
  changes(): string[] {
    return this.messages
      .filter(({ method }) => /^remoteControl\/(?:en|dis)able$/.test(method))
      .map(({ method, params }) => {
        if (params?.ephemeral !== true) throw new Error(`${method} saves the setting`);
        return method.slice('remoteControl/'.length);
      });
  }

  // The child for a service command, or null for any other launch.
  spawn(
    command: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    inherited?: unknown,
  ): ChildLike | null {
    const proxy = args.includes('proxy');
    if (!proxy && !args.includes('daemon')) return null;
    this.launches.push({ command, args, cwd, env, inherited });
    const out: ((chunk: Buffer) => void)[] = [];
    const closed: (() => void)[] = [];
    const close = () => {
      if (this.running.delete(child)) for (const listener of closed) listener();
    };
    const say = (data: Buffer) => {
      for (let at = 0; at < data.length && this.running.has(child); at += this.chunk)
        for (const listener of out) listener(data.subarray(at, at + this.chunk));
    };
    let received: Buffer = Buffer.alloc(0);
    let open = false;
    const read = () => {
      if (!open) {
        const head = received.indexOf('\r\n\r\n');
        if (head < 0) return;
        received = received.subarray(head + 4);
        open = true;
        if (this.upgrade) say(Buffer.from(this.upgrade));
      }
      for (let frame = clientFrame(received); frame; frame = clientFrame(received)) {
        received = received.subarray(frame.size);
        if (frame.opcode === 10) this.pongs.push(frame.payload.toString());
        else this.answer(frame.payload.toString('utf8'), (text) => this.frames(text).forEach(say));
      }
    };
    const child: ChildLike = {
      stdin: {
        write: (chunk) => {
          received = Buffer.concat([received, Buffer.from(chunk as Uint8Array)]);
          queueMicrotask(read);
        },
        end: () => undefined,
      },
      stdout: { setEncoding: () => undefined, on: (_event, listener) => void out.push(listener) },
      stderr: { setEncoding: () => undefined, on: () => undefined },
      kill: close,
      on: (event: string, listener: unknown) => {
        if (event === 'close') closed.push(listener as () => void);
      },
    };
    this.running.add(child);
    if (!proxy)
      queueMicrotask(() => {
        if (this.version !== null) say(Buffer.from(this.version));
        close();
      });
    return child;
  }

  private answer(text: string, say: (text: string) => void): void {
    const message = JSON.parse(text) as FakeCodexService['messages'][number];
    this.messages.push(message);
    this.onRequest(message.method);
    if (message.id === undefined || this.silent.has(message.method)) return;
    if (this.refused.has(message.method)) {
      say(JSON.stringify({ id: message.id, error: { code: -32600, message: 'refused' } }));
      return;
    }
    if (message.method === 'remoteControl/disable') this.status = 'disabled';
    if (message.method === 'remoteControl/enable') this.status = 'connecting';
    const result = message.method === 'initialize' ? { userAgent: this.userAgent } : { status: this.status };
    say(JSON.stringify({ id: message.id, result }));
  }
}

export function serverFrame(opcode: number, payload: Buffer, final = true): Buffer {
  const first = (final ? 0x80 : 0) | opcode;
  if (payload.length < 126) return Buffer.concat([Buffer.from([first, payload.length]), payload]);
  const head = Buffer.from([first, 126, 0, 0]);
  head.writeUInt16BE(payload.length, 2);
  return Buffer.concat([head, payload]);
}

function clientFrame(data: Buffer): { opcode: number; payload: Buffer; size: number } | null {
  if (data.length < 2) return null;
  if (!(data[1] & 0x80)) throw new Error('the client sent an unmasked frame');
  const long = (data[1] & 0x7f) === 126;
  const length = long ? data.readUInt16BE(2) : data[1] & 0x7f;
  const start = long ? 8 : 6;
  if (data.length < start + length) return null;
  const mask = data.subarray(start - 4, start);
  const payload = Buffer.from(data.subarray(start, start + length).map((byte, index) => byte ^ mask[index % 4]));
  return { opcode: data[0] & 0x0f, payload, size: start + length };
}
