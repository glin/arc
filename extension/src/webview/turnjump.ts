// The jump of the page to one turn: the request to the host, its stop, and the move to the card once it is drawn.
// A row of the bookmark list or a link to a turn starts one.

import { turnKey } from '../domain/read.ts';
import type { TurnBookmark, TurnRevealOutcome } from '../view/bookmarks.ts';
import type { PanelCard, PanelToHost } from './protocol.ts';

// How long the wheel rests before its next event is a new turn of it.
const WHEEL_REST_MS = 200;

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta']);

// Each page counts its own requests, and the host serves every page.
const page = Math.random().toString(36).slice(2);
let requests = 0;
export const jumpRequest = (): string => `${page}:${++requests}`;

type JumpTarget = Pick<TurnBookmark, 'sessionId' | 'startedAt' | 'promptId'>;

export type JumpEnd = 'landed' | 'stopped' | Exclude<TurnRevealOutcome, 'loaded'>;

// The caller that started a jump hears how it goes.
interface JumpOwner {
  // The host loaded the turn, and the page has not drawn its card.
  loaded(): void;
  // The jump is over. After `landed`, the page moves to the card when this call returns.
  ended(how: JumpEnd): void;
}

export interface TurnJump {
  readonly turn: JumpTarget;
  // Ends the jump if it still runs, and the read of the host with it.
  end(how: 'stopped' | 'failed'): void;
}

export interface TurnJumps {
  // Ends the running jump. Then goes to a drawn card at once and returns null, after the owner heard `landed`. For
  // another turn it asks the host and returns the jump that now runs.
  start(turn: JumpTarget, owner: JumpOwner): TurnJump | null;
  // Ends the running jump and follows the press on a link, whose message the caller sends after this call. The jump lands
  // only on a card with the prompt ID of the link, after the host answered that the file holds the turn. The next act of
  // the reader ends it. The host shows each failure, so nobody else hears of it.
  follow(link: Extract<PanelToHost, { type: 'showSession' }>): void;
  // The reader pressed something, typed, or left the panel.
  acted(): void;
  // The reader pressed this `KeyboardEvent.key`. A modifier key alone is no act.
  typed(key: string): void;
  // The wheel turned at this event time. Events that go on from before a press are no new act.
  wheeled(at: number): void;
  // The timeline drew its cards.
  drawn(): void;
  answered(answer: { session: string; request: string; outcome: TurnRevealOutcome }): void;
}

export interface TurnJumpOptions {
  sendToHost(message: PanelToHost): void;
  goTo(key: string): void;
  // The session that the page shows.
  showing(): string | null | undefined;
  // The card as the page shows it, which a waiting draw can keep older than the cards that the host sent.
  drawnCard(key: string): Pick<PanelCard, 'promptId'> | undefined;
}

// Another prompt at the same start is another turn.
export const samePrompt = (turn: Pick<JumpTarget, 'promptId'>, card: Pick<PanelCard, 'promptId'>): boolean =>
  !(turn.promptId && card.promptId && turn.promptId !== card.promptId);

export function createTurnJumps(options: TurnJumpOptions): TurnJumps {
  interface Jump {
    turn: JumpTarget;
    request: string;
    // Absent for a link.
    owner?: JumpOwner;
    loaded: boolean;
    // The page showed the session of the turn at the press, or drew it since.
    reached?: boolean;
  }
  let running: Jump | null = null;
  let lastWheel = -Infinity;

  const end = (jump: Jump, how: 'stopped' | 'failed') => {
    if (running !== jump) return;
    running = null;
    if (!jump.loaded) options.sendToHost({ type: 'stopReveal', request: jump.request });
    jump.owner?.ended(how);
  };
  const acted = () => {
    if (running && !running.owner) end(running, 'stopped');
  };
  const land = ({ turn, owner, loaded }: Pick<Jump, 'turn' | 'owner' | 'loaded'>): boolean => {
    const key = turnKey(turn);
    const card = options.drawnCard(key);
    if (!card || !(owner ? samePrompt(turn, card) : loaded && card.promptId === turn.promptId)) return false;
    running = null;
    owner?.ended('landed');
    options.goTo(key);
    return true;
  };

  return {
    start(turn, owner) {
      if (running) end(running, 'stopped');
      if (land({ turn, owner, loaded: false })) return null;
      const jump: Jump = { turn, owner, request: jumpRequest(), loaded: false };
      running = jump;
      options.sendToHost({
        type: 'revealTurn',
        session: turn.sessionId,
        startedAt: turn.startedAt,
        ...(turn.promptId ? { promptId: turn.promptId } : {}),
        request: jump.request,
      });
      return { turn, end: (how) => end(jump, how) };
    },
    follow({ session, turn }) {
      if (running) end(running, 'stopped');
      if (!turn) return;
      const { startedAt, promptId, request } = turn;
      const reached = options.showing() === session;
      running = { turn: { sessionId: session, startedAt, promptId }, request, loaded: false, reached };
    },
    acted,
    typed(key) {
      if (!MODIFIER_KEYS.has(key)) acted();
    },
    wheeled(at) {
      if (at - lastWheel >= WHEEL_REST_MS) acted();
      lastWheel = at;
    },
    drawn() {
      // The caller restores the place of the reader after this call, so the jump moves the page after that.
      queueMicrotask(() => {
        if (!running) return;
        if (options.showing() === running.turn.sessionId) running.reached = true;
        // The reader left the session of a link without an act in the page.
        else if (running.reached) return acted();
        land(running);
      });
    },
    answered({ session, request, outcome }) {
      const jump = running;
      if (jump?.request !== request || jump.loaded) return;
      if (outcome !== 'loaded') {
        running = null;
        jump.owner?.ended(outcome);
        return;
      }
      jump.loaded = true;
      // A link can hold an earlier ID of its session, and the cards have the one of the host.
      if (!jump.owner) jump.turn = { ...jump.turn, sessionId: session };
      if (!land(jump)) jump.owner?.loaded();
    },
  };
}
