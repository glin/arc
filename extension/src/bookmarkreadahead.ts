// The read of the turn that a reader points at, before the press that jumps to it. A row of the bookmark list or a link
// names the turn.

import { CLAUDE_TARGET_NEAR_BYTES, type HistoryTargetMiss, type HistoryTargetPlace } from './history';
import type { HistoryPageOutcome } from './historypages';
import type { ProgressiveRequest, ProgressiveResult, ProgressiveWorker } from './progressiveworker';
import type { PointedBookmark } from './view/bookmarks';

export type TargetAnswer<Cursor> =
  | { kind: 'page'; page: Extract<HistoryPageOutcome<Cursor>, { kind: 'page' }>; settled: boolean }
  | { kind: 'miss'; reason: HistoryTargetMiss; place?: HistoryTargetPlace }
  // `stopped` says that the request ended without a reply or an error, because its signal aborted or the worker ended.
  | { kind: 'failed'; stopped?: boolean };

interface ReadPlan<Cursor> {
  // The target request of a jump to the turn, or the request for its place when the session has no window.
  request: ProgressiveRequest;
  // The byte where the loaded turns start. For a session without a window, its size, the least bytes of its window, and the
  // target request of a jump once its loaded turns start at a byte.
  loaded: number | undefined | { size: number; windowBytes: number; far(loadedFrom: number): ProgressiveRequest };
  // The request of a jump for the first page in order, which follows a `near` answer. Absent when only the jump reads it.
  page?: ProgressiveRequest;
  // What the answers depend on, except the clock and the tool call that the metadata file of a Claude subagent names.
  state: string;
  // Judges a result of the target request against the file as it is now, as an ordinary jump does.
  accept(result: ProgressiveResult | null): TargetAnswer<Cursor>;
  // Whether the file is at the revision of `state`.
  unchanged(): boolean;
}

interface ReadAheadPorts<Panel, Cursor> {
  worker: Pick<ProgressiveWorker, 'free' | 'whenFree' | 'runSpare' | 'keepSpare' | 'pressSpare'>;
  // True while `panel` shows the session of `turn` and the turn is bookmarked. For a link, true while `panel` shows the
  // session `from` and the list holds the session of `turn`.
  wanted(panel: Panel, turn: PointedBookmark, from?: string | null): boolean;
  // True while a history request runs.
  busy(): boolean;
  // Null for a turn that only the jump reads.
  plan(turn: PointedBookmark, link: boolean): ReadPlan<Cursor> | null;
}

export interface EarlyRead<Cursor> {
  turn: PointedBookmark;
  plan: ReadPlan<Cursor>;
  // Ends the read as the stop of an ordinary request does.
  controller: AbortController;
  // Ends the read and leaves the worker running.
  end(): void;
  // Lets the worker do a long parse that it holds back. The jump calls it once the window is there, so the window is first.
  press(): void;
  // The answer to the target request, judged at the time of the call or of the later reply.
  answer(): Promise<TargetAnswer<Cursor>>;
  // The byte of the first record at the start time of a near turn, or of any turn in a session without a window, once the
  // worker named it.
  start?: number;
  // The first page in order, once its request was sent. The jump judges it.
  page?: Promise<ProgressiveResult | null>;
  // The answer to the target request that follows the place of a far turn, once that request was sent.
  far?(): Promise<TargetAnswer<Cursor>>;
  // The read ended before the press with an answer that a jump can use.
  finished?: true;
}

// The answer of an early read for a jump whose loaded turns start at `loadedFrom`. Null when the read cannot give it, or
// does not know yet whether it can. A near turn needs no answer of the worker, and its page can still run.
export function earlyAnswer<Cursor>(
  read: EarlyRead<Cursor>,
  loadedFrom: number | undefined,
): Promise<TargetAnswer<Cursor>> | null {
  if (read.plan.loaded === loadedFrom) return read.answer();
  if (read.start === undefined || loadedFrom === undefined) return null;
  if (loadedFrom - read.start >= CLAUDE_TARGET_NEAR_BYTES) return read.far?.() ?? null;
  if (read.far) read.end();
  return Promise.resolve({ kind: 'miss', reason: 'near' });
}

// The request that follows a `near` answer. A session without a window gets one that starts where the newest turn needs
// it, or as late as its least size lets it. Nothing follows when the turn starts after the first of them, or when it is
// near for one of these starts and far for the other. The jump reads a turn that the window lacks all the same.
function afterNear(
  { loaded, page }: ReadPlan<unknown>,
  { start, windowFrom }: Partial<HistoryTargetPlace> = {},
): { page?: ProgressiveRequest; far?: ProgressiveRequest } {
  if (typeof loaded !== 'object') return { page };
  if (start === undefined || windowFrom === undefined) return {};
  const latest = Math.max(0, loaded.size - loaded.windowBytes);
  const earliest = Math.min(latest, windowFrom);
  if (start >= earliest) return {};
  if (latest - start < CLAUDE_TARGET_NEAR_BYTES) return { page };
  return earliest - start >= CLAUDE_TARGET_NEAR_BYTES ? { far: loaded.far(earliest) } : {};
}

// Each stay on a turn starts at most this many reads, with the ones that other requests end. A target request and the
// request after it are one read.
const READS_PER_STAY = 3;

const sameTurn = (a: PointedBookmark, b: PointedBookmark): boolean =>
  a.session === b.session && a.startedAt === b.startedAt && a.promptId === b.promptId;

// Holds the turn that a reader points at, at most one running read and at most one finished page, which is for that turn.
// Each stay on a turn finishes at most one read. A read that gave way to another request can start again once the worker
// is free and no history request runs, within the `READS_PER_STAY` reads of a stay.
export class BookmarkReadAhead<Panel, Cursor> {
  private pointed: { panel: Panel; turn: PointedBookmark; from?: string | null; reads: number } | null = null;
  private running: EarlyRead<Cursor> | null = null;
  private held: EarlyRead<Cursor> | null = null;

  constructor(private readonly ports: ReadAheadPorts<Panel, Cursor>) {}

  // Take the turn that `panel` points at. `from` is the session that the panel shows, and only a link has it. Null says
  // that the list closed, or that no link has the pointer or the focus. The newest panel replaces the one before it. The
  // move to or from a link drops all of the stay before it. On the move to another row of the same session, a running
  // target request ends before the read of that row starts, and a running page request is stopped.
  point(panel: Panel, turn: PointedBookmark | null, from?: string | null): void {
    const link = from !== undefined;
    if ((!turn || link) && this.pointed?.panel === panel && (this.pointed.from !== undefined) === link) this.drop();
    if (!turn || !this.ports.wanted(panel, turn, from)) return;
    const { pointed, running } = this;
    if (
      link ||
      (pointed && (pointed.from !== undefined || pointed.panel !== panel || pointed.turn.session !== turn.session))
    )
      this.drop();
    else if (running?.page && !sameTurn(running.turn, turn)) {
      running.controller.abort();
      this.running = null;
    }
    this.held = null;
    this.pointed = { panel, turn, from, reads: READS_PER_STAY };
    this.start();
  }

  // Drop what a change of the panels, the bookmarks, the session list or the file leaves without a use.
  check(): void {
    if (!this.pointed) return;
    const { panel, turn, from } = this.pointed;
    if (!this.ports.wanted(panel, turn, from)) this.drop();
    else if (this.held && !this.held.plan.unchanged()) this.held = null;
  }

  drop(): void {
    this.running?.controller.abort();
    this.pointed = this.running = this.held = null;
  }

  // Give a jump to `turn` its read, or null when the jump has to read. `state` names what an answer depends on now, and a
  // read of another state ends. The jump owns the read from here on, and other requests no longer end it. A read whose
  // target request still runs asks for no page.
  take(turn: PointedBookmark, state: () => string): EarlyRead<Cursor> | null {
    const { running } = this;
    const read = [running, this.held].find((candidate) => candidate && sameTurn(candidate.turn, turn));
    if (!read) return null;
    if (read === running) this.running = null;
    else this.held = null;
    if (read.controller.signal.aborted || read.plan.state !== state()) {
      read.controller.abort();
      return null;
    }
    if (read === running) this.ports.worker.keepSpare();
    if (this.pointed && sameTurn(this.pointed.turn, turn)) this.pointed.reads = 0;
    return read;
  }

  private start(): void {
    this.check();
    const pointed = this.pointed;
    if (!pointed?.reads || this.running) return;
    const { worker } = this.ports;
    if (!worker.free || this.ports.busy()) {
      worker.whenFree(() => this.start());
      return;
    }
    const { turn } = pointed;
    const plan = this.ports.plan(turn, pointed.from !== undefined);
    if (!plan) {
      pointed.reads = 0;
      return;
    }
    pointed.reads--;
    const controller = new AbortController();
    const result = worker.runSpare(plan.request, 0, controller);
    const read: EarlyRead<Cursor> = {
      turn,
      plan,
      controller,
      end: () => controller.abort('spare'),
      press: () => worker.pressSpare(controller.signal),
      answer: () => result.then(plan.accept, (): TargetAnswer<Cursor> => ({ kind: 'failed' })),
    };
    this.running = read;
    void this.finish(read);
  }

  private async finish(read: EarlyRead<Cursor>): Promise<void> {
    const { worker, busy } = this.ports;
    const { plan, controller } = read;
    const pointedAt = () => (this.pointed && sameTurn(this.pointed.turn, read.turn) ? this.pointed : null);
    const found = await read.answer();
    let useful = found.kind === 'page' && found.settled;
    const near = found.kind === 'miss' && found.reason === 'near' ? found : null;
    read.start = near?.place?.start;
    const { page, far } = near ? afterNear(plan, near.place) : {};
    const request = page ?? far;
    if (request && this.running === read && pointedAt() && worker.free && !busy()) {
      const result = worker.runSpare(request, 0, controller).catch(() => null);
      if (page) read.page = result;
      else read.far = () => result.then(plan.accept);
      const value = (await result)?.value;
      useful = value?.kind === 'page' && value.page.kind === 'page';
    }
    // The place of a turn in a session without a window saves the jump its target request.
    useful ||= typeof plan.loaded === 'object' && read.start !== undefined;
    if (this.running !== read) return;
    this.running = null;
    const pointed = pointedAt();
    if (pointed && !controller.signal.aborted) {
      pointed.reads = 0;
      if (useful) {
        read.finished = true;
        this.held = read;
      }
    }
    this.start();
  }
}
