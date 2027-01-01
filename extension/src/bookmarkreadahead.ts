// The read of the bookmarked turn that a reader points at, before the press that jumps to it.

import type { HistoryTargetMiss } from './history';
import type { HistoryPageOutcome } from './historypages';
import type { ProgressiveRequest, ProgressiveResult, ProgressiveWorker } from './progressiveworker';
import type { PointedBookmark } from './view/bookmarks';

export type TargetAnswer<Cursor> =
  | { kind: 'page'; page: Extract<HistoryPageOutcome<Cursor>, { kind: 'page' }>; settled: boolean }
  | { kind: 'miss'; reason: HistoryTargetMiss }
  // `stopped` says that the request ended without a reply or an error, because its signal aborted or the worker ended.
  | { kind: 'failed'; stopped?: boolean };

interface ReadAheadPorts<Panel, Cursor> {
  worker: Pick<ProgressiveWorker, 'free' | 'whenFree' | 'runSpare' | 'keepSpare'>;
  // True while `panel` shows the session of `turn` and the turn is bookmarked.
  wanted(panel: Panel, turn: PointedBookmark): boolean;
  // True while a history request runs.
  busy(): boolean;
  // The target request of a jump to `turn`, or null for a turn that only the jump reads. `state` names what the
  // answer depends on, except the clock and the tool call that the metadata file of a Claude subagent names. `accept`
  // judges a result as an ordinary jump does. `unchanged` says that the file is at the revision of `state`.
  plan(turn: PointedBookmark): {
    request: ProgressiveRequest;
    state: string;
    accept(result: ProgressiveResult | null): TargetAnswer<Cursor>;
    unchanged(): boolean;
  } | null;
}

interface Read<Cursor> {
  turn: PointedBookmark;
  state: string;
  unchanged(): boolean;
  controller: AbortController;
  answer: Promise<TargetAnswer<Cursor>>;
}

// Each stay on a row starts at most this many reads, with the ones that other requests end.
const READS_PER_STAY = 3;

const sameTurn = (a: PointedBookmark, b: PointedBookmark): boolean =>
  a.session === b.session && a.startedAt === b.startedAt && a.promptId === b.promptId;

// Holds the row that a reader points at, at most one running read and at most one finished page, which is of that row.
// Each stay on a row finishes at most one read. A read that gave way to another request can start again once the worker
// is free and no history request runs, within the `READS_PER_STAY` reads of a stay.
export class BookmarkReadAhead<Panel, Cursor> {
  private pointed: { panel: Panel; turn: PointedBookmark; reads: number } | null = null;
  private running: Read<Cursor> | null = null;
  private held: Read<Cursor> | null = null;

  constructor(private readonly ports: ReadAheadPorts<Panel, Cursor>) {}

  // Take the row that `panel` points at. Null says that its list closed. The newest panel replaces the one before it. A
  // running read of the same session ends before the read of another row starts.
  point(panel: Panel, turn: PointedBookmark | null): void {
    if (!turn) {
      if (this.pointed?.panel === panel) this.drop();
      return;
    }
    if (!this.ports.wanted(panel, turn)) return;
    if (this.pointed && (this.pointed.panel !== panel || this.pointed.turn.session !== turn.session)) this.drop();
    this.held = null;
    this.pointed = { panel, turn, reads: READS_PER_STAY };
    this.start();
  }

  // Drop what a change of the panels, the bookmarks or the file leaves without a use.
  check(): void {
    if (!this.pointed) return;
    if (!this.ports.wanted(this.pointed.panel, this.pointed.turn)) this.drop();
    else if (this.held && !this.held.unchanged()) this.held = null;
  }

  drop(): void {
    this.running?.controller.abort();
    this.pointed = this.running = this.held = null;
  }

  // Give a jump to `turn` the answer that was read ahead, or null when the jump has to read. `state` names what an
  // answer depends on now, and a read of another state never counts. A running read becomes the read of the jump, which
  // `signal` ends.
  take(turn: PointedBookmark, state: () => string, signal: AbortSignal): Read<Cursor>['answer'] | null {
    const { running } = this;
    const read = [running, this.held].find((candidate) => candidate && sameTurn(candidate.turn, turn));
    if (!read) return null;
    if (read !== running) this.held = null;
    if (read.controller.signal.aborted || read.state !== state()) return null;
    if (read === running) {
      this.running = null;
      this.ports.worker.keepSpare();
      signal.addEventListener('abort', () => read.controller.abort(), { once: true });
    }
    if (this.pointed && sameTurn(this.pointed.turn, turn)) this.pointed.reads = 0;
    return read.answer;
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
    const plan = this.ports.plan(turn);
    if (!plan) {
      pointed.reads = 0;
      return;
    }
    pointed.reads--;
    const controller = new AbortController();
    const answer = worker
      .runSpare(plan.request, 0, controller)
      .then(plan.accept, (): TargetAnswer<Cursor> => ({ kind: 'failed' }));
    const read: Read<Cursor> = { turn, state: plan.state, unchanged: plan.unchanged, controller, answer };
    this.running = read;
    void answer.then((found) => {
      if (this.running !== read) return;
      this.running = null;
      if (!controller.signal.aborted && this.pointed && sameTurn(this.pointed.turn, turn)) {
        this.pointed.reads = 0;
        if (found.kind === 'page' && found.settled) this.held = read;
      }
      this.start();
    });
  }
}
