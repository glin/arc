import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFileAtomically } from './atomicfile';
import { CONTEXT_REPLY_BYTES, normalizeContext, validContextDetail, type ContextDetail } from './domain/context-detail';

// The number of sessions whose last Claude context reply stays saved. A save past it drops the oldest.
export const SAVED_CONTEXT_LIMIT = 200;

// The last Claude context reply of each session, one file per session, so two windows never overwrite each other's
// sessions. `capturedAt` is the time of the request, so a later compaction outdates the reply.
export class SavedClaudeContext {
  // Sessions whose outdated reply can still be on disk after a failed deletion. Their file is not read until a later save.
  private readonly forgotten = new Set<string>();

  constructor(
    private readonly root: string,
    private readonly limit = SAVED_CONTEXT_LIMIT,
  ) {}

  private file(session: string): string {
    return path.join(this.root, `${createHash('sha256').update(session).digest('hex')}.json`);
  }

  read(session: string): ContextDetail | null {
    if (this.forgotten.has(session)) return null;
    const file = this.file(session);
    try {
      if (fs.statSync(file).size > CONTEXT_REPLY_BYTES) return null;
      const detail: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      return validContextDetail(detail) && detail.session === session && detail.lastKnown ? detail : null;
    } catch {
      return null;
    }
  }

  // Saves a measured reply. A failed save leaves the popover without saved figures and never rejects the read.
  save(session: string, reply: unknown, askedAt: number): void {
    const detail = normalizeContext(
      reply,
      { session, provider: 'claude', model: '', source: '', generation: 0, request: 0 },
      askedAt,
    );
    const saved: ContextDetail = { ...detail, lastKnown: true };
    if (!validContextDetail(saved)) return;
    try {
      writeFileAtomically(this.file(session), JSON.stringify(saved), undefined, 0o600);
      this.forgotten.delete(session);
      this.prune();
    } catch (error) {
      console.warn('Arc: the last context figures were not saved.', error);
    }
  }

  // Drops the saved reply. A failed deletion never throws, because the caller is moving a live session to its successor.
  forget(session: string): void {
    try {
      fs.rmSync(this.file(session), { force: true });
    } catch (error) {
      this.forgotten.add(session);
      console.warn('Arc: the outdated context figures were not deleted.', error);
    }
  }

  private prune(): void {
    const names = fs.readdirSync(this.root).filter((name) => name.endsWith('.json'));
    if (names.length <= this.limit) return;
    const files = names
      .map((name) => path.join(this.root, name))
      .map((file) => ({ file, at: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
      .sort((a, b) => b.at - a.at);
    for (const { file } of files.slice(this.limit)) fs.rmSync(file, { force: true });
  }
}

export interface ClaudeContextRequest {
  session: string;
  // Changes when an earlier reply no longer describes the session.
  generation: number;
  ask(): Promise<unknown>;
  // Whether the process that `ask` reads still holds the session.
  current(): boolean;
  // Whether `generation` is still the session's present one.
  latest(): boolean;
}

interface OpenRead {
  generation: number;
  // Whether a popover waits for the answer. Such a read asks even while another turn runs.
  wanted: boolean;
  // Set when the read ended without a request, so its empty answer is never shared.
  skipped: boolean;
  reply: Promise<unknown>;
}

// Reads Claude context with at most one request open for a session, and saves each reply. A read of the same generation
// shares the open request. A read of a later generation waits for it, then asks again.
export class ClaudeContextReads {
  private readonly open = new Map<string, OpenRead>();

  constructor(
    private readonly saved: Pick<SavedClaudeContext, 'save'>,
    private readonly now: () => number = Date.now,
  ) {}

  read(request: ClaudeContextRequest): Promise<unknown> {
    return this.start(request, null);
  }

  // Asks once after a turn, so a reader who never opened the popover has figures after a restart. A process that already
  // runs another turn is not asked, and a failure changes nothing.
  async afterTurn(request: ClaudeContextRequest, idle: () => boolean): Promise<void> {
    if (idle()) await this.start(request, idle).catch(() => {});
  }

  private start(request: ClaudeContextRequest, idle: (() => boolean) | null): Promise<unknown> {
    const { session, generation } = request;
    const held = this.open.get(session);
    if (held?.generation === generation && !held.skipped) {
      if (!idle) held.wanted = true;
      return held.reply;
    }
    const entry: OpenRead = { generation, wanted: !idle, skipped: false, reply: Promise.resolve(null) };
    const ask = async () => {
      // An open request for an earlier generation can outlast the process, the generation and the idle time.
      if (!request.current() || !request.latest() || !(entry.wanted || idle?.())) {
        entry.skipped = true;
        return null;
      }
      const askedAt = this.now();
      const reply = await request.ask();
      if (reply && request.current()) this.saved.save(session, reply, askedAt);
      return reply;
    };
    entry.reply = held ? held.reply.then(ask, ask) : ask();
    this.open.set(session, entry);
    const finished = () => {
      if (this.open.get(session) === entry) this.open.delete(session);
    };
    entry.reply.then(finished, finished);
    return entry.reply;
  }
}

interface ClaudeContextProcess {
  readonly key: string;
  state(): { busy: boolean; exited: boolean; sessionId: string | null };
  contextUsage(): Promise<unknown>;
}

interface ClaudeContextProcesses<P extends ClaudeContextProcess> {
  find(agent: 'claude', session: string): P | null;
  // Holds the process open while `work` runs.
  withActivity(key: string, work: (process: P) => Promise<unknown>): Promise<unknown>;
}

// Reads context from live Claude processes for the popover and at the end of a turn. Each read holds its process open
// until the reply is saved.
export class ClaudeContextSource<P extends ClaudeContextProcess> {
  // The processes whose turn ended before Claude reported idle.
  private readonly pending = new WeakSet<P>();

  constructor(
    private readonly reads: ClaudeContextReads,
    private readonly processes: ClaudeContextProcesses<P>,
    private readonly generation: (session: string) => number,
    // Whether a prompt for the session waits to be sent.
    private readonly promptWaits: (session: string) => boolean,
  ) {}

  read(process: P, session: string): Promise<unknown> {
    return this.processes.withActivity(process.key, (live) =>
      live === process ? this.reads.read(this.request(process, session)) : Promise.resolve(null),
    );
  }

  // Call after a turn's end has started the session's next prompt, if one waits. Claude reports `running` until a later
  // idle report, so the reading then waits for that report.
  turnEnded(process: P): void {
    this.pending.add(process);
    const { busy, exited } = process.state();
    if (!busy && !exited) this.idle(process);
  }

  // Call after an idle report has started the session's next prompt, if one waits. The report uses up the pending
  // reading either way, because the next prompt's own end brings another.
  idle(process: P): void {
    const { sessionId } = process.state();
    if (!this.pending.delete(process) || !sessionId) return;
    const idle = () => {
      const { busy, exited } = process.state();
      return !busy && !exited && !this.promptWaits(sessionId);
    };
    void this.processes
      .withActivity(process.key, (live) =>
        live === process ? this.reads.afterTurn(this.request(process, sessionId), idle) : Promise.resolve(null),
      )
      .catch(() => {});
  }

  private request(process: P, session: string): ClaudeContextRequest {
    const generation = this.generation(session);
    return {
      session,
      generation,
      ask: () => process.contextUsage(),
      current: () => this.processes.find('claude', session) === process,
      latest: () => this.generation(session) === generation,
    };
  }
}
