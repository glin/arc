// The jump of the page to one turn: the request to the host, its stop, and the move to the card once it is drawn.
// A row of the bookmark list, a link to a turn, or the button of a draft that began from a turn starts one.

import { turnKey } from '../domain/read.ts';
import { parseSessionLink } from '../domain/session-link.ts';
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
  // Ends the running jump and follows the press on a link or on the button of a draft, whose message the caller sends
  // after this call. The jump lands only after the host answered that the file holds the turn, and only on a card with
  // the prompt ID of the message. A message without one takes the card with the start time. The next act of the reader
  // ends the jump. The host decides whether to tell the reader of a failure.
  follow(link: Extract<PanelToHost, { type: 'showSession' }>): void;
  // Whether a jump from a link or a draft runs whose session the page has not shown. The ID of that session can differ
  // from the one in the link.
  leaving(): boolean;
  // The reader pressed something, typed, or left the panel.
  acted(): void;
  // The reader pressed this `KeyboardEvent.key`. Returns whether it is an act, which a modifier key alone is not.
  typed(key: string): boolean;
  // The wheel turned at this event time. Returns whether it is a new act, which events that go on from before a press
  // are not.
  wheeled(at: number): boolean;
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

// Tells the host which link to a turn has the pointer, or else the keyboard focus, once for each change. The host reads
// that turn before the press. The browser also reports a link that a scroll or a draw brings or takes away.
export function reportPointedLink(options: {
  sendToHost(message: PanelToHost): void;
  document: Document;
  onDocument(type: string, listener: (event: Event) => void, options?: AddEventListenerOptions): void;
}): void {
  const turnOf = (node: Element | null) => {
    const link = parseSessionLink(node?.closest<HTMLElement>('a[data-link]')?.dataset.link ?? '');
    return link.kind === 'session' && link.turn ? { session: link.session, ...link.turn } : null;
  };
  let hovered: Element | null = null;
  let sent = 'null';
  const check = () => {
    const turn = turnOf(hovered) ?? turnOf(options.document.activeElement);
    const next = JSON.stringify(turn);
    if (next === sent) return;
    sent = next;
    options.sendToHost({ type: 'pointTurnLink', turn });
  };
  options.onDocument('pointerover', ({ target }) => {
    hovered = target as Element;
    check();
  });
  // Without a related target, the pointer left the page or the focus left every control.
  options.onDocument('pointerout', (event) => {
    if ((event as PointerEvent).relatedTarget) return;
    hovered = null;
    check();
  });
  options.onDocument('focusin', check);
  options.onDocument('focusout', (event) => {
    if (!(event as FocusEvent).relatedTarget) check();
  });
}

// Another prompt at the same start is another turn.
export const samePrompt = (turn: Pick<JumpTarget, 'promptId'>, card: Pick<PanelCard, 'promptId'>): boolean =>
  !(turn.promptId && card.promptId && turn.promptId !== card.promptId);

export function createTurnJumps(options: TurnJumpOptions): TurnJumps {
  interface Jump {
    turn: JumpTarget;
    request: string;
    // Absent for a jump that `follow` started.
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
    if (!card || !(owner || loaded) || !samePrompt(turn, card)) return false;
    // A card without a prompt ID can be another turn than the one that the message names.
    if (!owner && turn.promptId && !card.promptId) return false;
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
    leaving: () => !!running && !running.owner && !running.reached,
    acted,
    typed(key) {
      const act = !MODIFIER_KEYS.has(key);
      if (act) acted();
      return act;
    },
    wheeled(at) {
      const act = at - lastWheel >= WHEEL_REST_MS;
      if (act) acted();
      lastWheel = at;
      return act;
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
