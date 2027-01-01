// The jump of the page to one turn: the request to the host, its stop, and the move to the card once it is drawn.

import { turnKey } from '../domain/read.ts';
import type { TurnBookmark, TurnRevealOutcome } from '../view/bookmarks.ts';
import type { PanelCard, PanelToHost } from './protocol.ts';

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
  // Goes to a drawn card at once and returns null. For another turn it asks the host and returns the running jump.
  // A page has one running jump, so the caller starts one only while none runs.
  start(turn: JumpTarget, owner: JumpOwner): TurnJump | null;
  // The timeline drew its cards.
  drawn(): void;
  answered(answer: { session: string; request: string; outcome: TurnRevealOutcome }): void;
}

export interface TurnJumpOptions {
  sendToHost(message: PanelToHost): void;
  goTo(key: string): void;
  // The card as the page shows it, which a waiting draw can keep older than the cards that the host sent.
  drawnCard(key: string): Pick<PanelCard, 'promptId'> | undefined;
}

// Another prompt at the same start is another turn.
export const samePrompt = (turn: Pick<JumpTarget, 'promptId'>, card: Pick<PanelCard, 'promptId'>): boolean =>
  !(turn.promptId && card.promptId && turn.promptId !== card.promptId);

export function createTurnJumps(options: TurnJumpOptions): TurnJumps {
  // Each page counts its own requests, and the host serves every page.
  const page = Math.random().toString(36).slice(2);
  let requests = 0;
  let running: { turn: JumpTarget; owner: JumpOwner; request: string; loaded: boolean } | null = null;

  const land = ({ turn, owner }: { turn: JumpTarget; owner: JumpOwner }): boolean => {
    const key = turnKey(turn);
    const card = options.drawnCard(key);
    if (!card || !samePrompt(turn, card)) return false;
    running = null;
    owner.ended('landed');
    options.goTo(key);
    return true;
  };

  return {
    start(turn, owner) {
      if (land({ turn, owner })) return null;
      const jump = { turn, owner, request: `${page}:${++requests}`, loaded: false };
      running = jump;
      options.sendToHost({
        type: 'revealTurn',
        session: turn.sessionId,
        startedAt: turn.startedAt,
        ...(turn.promptId ? { promptId: turn.promptId } : {}),
        request: jump.request,
      });
      return {
        turn,
        end(how) {
          if (running !== jump) return;
          running = null;
          if (!jump.loaded) options.sendToHost({ type: 'stopReveal', request: jump.request });
          owner.ended(how);
        },
      };
    },
    drawn() {
      // The caller restores the place of the reader after this call, so the jump moves the page after that.
      queueMicrotask(() => {
        if (running) land(running);
      });
    },
    answered({ request, outcome }) {
      const jump = running;
      if (jump?.request !== request || jump.loaded) return;
      if (outcome !== 'loaded') {
        running = null;
        jump.owner.ended(outcome);
      } else if (!land(jump)) {
        jump.loaded = true;
        jump.owner.loaded();
      }
    },
  };
}
