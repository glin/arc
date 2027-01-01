// The bookmarks of the reader: the state of each card's button, the figure of the session heading with its list, and
// the jump to a bookmarked turn.

import { turnKey } from '../domain/read.ts';
import { BOOKMARK_WORDS, bookmarkCount, type TurnBookmark, type TurnRevealOutcome } from '../view/bookmarks.ts';
import { formatClock, formatDay, formatWhen } from '../view/time.ts';
import type { PanelCard, PanelToHost } from './protocol.ts';
import type { StatDetailRenderer } from './stat-detail.ts';
import type { SessionStat } from './timeline-renderer.ts';

type TurnCard = Pick<PanelCard, 'key' | 'sessionId' | 'startedAt' | 'promptId' | 'headline' | 'prompt'>;

export interface CardBookmarks {
  has(card: Pick<TurnCard, 'key' | 'promptId'>): boolean;
  toggle(card: TurnCard): void;
  subscribe(changed: () => void): () => void;
}

export interface Bookmarks extends CardBookmarks {
  adopt(held: readonly TurnBookmark[]): void;
  figure(sessionId: string): SessionStat | null;
  // The timeline drew its cards.
  drawn(): void;
  answered(answer: { session: string; request: string; outcome: TurnRevealOutcome }): void;
}

interface BookmarkOptions {
  sendToHost(message: PanelToHost): void;
  // The popover that shows the list. A jump stops when it closes.
  list: Pick<StatDetailRenderer, 'element' | 'dismiss'>;
  cards(): readonly PanelCard[];
  goTo(key: string): void;
  // The card as the page shows it, which a waiting draw can keep older than `cards`.
  drawnCard(key: string): Pick<TurnCard, 'promptId'> | undefined;
  // A draw waits for the reader to finish a comment or a selection.
  waiting(): boolean;
  redrawFigure(): void;
  // Focus a control of the session heading that stays after its bookmark figure left.
  focusHeading(sessionId: string): void;
}

// How long a loaded turn can take to be drawn, apart from a draw that waits for the reader, before the row says that it did not load.
const DRAW_DEADLINE_MS = 10_000;

// The response headline, or the first line of the prompt before a response exists.
const headlineOf = (card: TurnCard): string =>
  (card.headline || card.prompt?.trim().split('\n', 1)[0] || '').replace(/\s+/g, ' ').trim();

const cutOf = (saved: string, whole: string): boolean => saved.endsWith('…') && whole.startsWith(saved.slice(0, -1));

const dateOf = (at: number): string => {
  const day = formatDay(at);
  if (!day) return formatClock(at);
  const year = new Date(at).getFullYear();
  return year === new Date().getFullYear() ? day : `${day} ${year}`;
};

export function createBookmarks(options: BookmarkOptions): Bookmarks {
  let print = '[]';
  let byTurn = new Map<string, TurnBookmark>();
  let bySession = new Map<string, TurnBookmark[]>();
  // Another prompt at the same start is another turn.
  const names = (bookmark: TurnBookmark | undefined, card: Pick<TurnCard, 'promptId'>): bookmark is TurnBookmark =>
    !!bookmark && !(bookmark.promptId && card.promptId && bookmark.promptId !== card.promptId);
  const listeners = new Set<() => void>();
  // Each page counts its own requests, and the host serves every page.
  const page = Math.random().toString(36).slice(2);
  let requests = 0;
  // The running jump. `loaded` runs from the answer of the host to the draw that brings the card.
  let jump: { bookmark: TurnBookmark; key: string; request: string; loaded?: ReturnType<typeof setTimeout> } | null =
    null;
  // The headline last sent for a card, so a refused change is not sent on every draw.
  const renamed = new Map<string, string>();
  let failure: { key: string; words: string } | null = null;

  // One node says how the jump goes, so that a screen reader hears each change of its text.
  const status = options.list.element.ownerDocument.createElement('div');
  status.className = 'sr-only bookmarkstatus';
  status.setAttribute('role', 'status');
  options.list.element.ownerDocument.body.append(status);
  const redraw = () => {
    status.textContent = jump ? BOOKMARK_WORDS.finding : (failure?.words ?? '');
    options.redrawFigure();
  };
  const listOpen = () => {
    const { element } = options.list;
    return !element.hidden && element.classList.contains('chippop-bookmarks');
  };
  const end = (words?: string) => {
    if (!jump) return;
    clearTimeout(jump.loaded);
    failure = words ? { key: jump.key, words } : null;
    jump = null;
    redraw();
  };
  const stop = () => {
    if (jump && !jump.loaded) options.sendToHost({ type: 'stopReveal', request: jump.request });
    end();
  };
  // The host hears each change of the row that the pointer or the focus reached last, once. The Remove bookmark button
  // belongs to its row.
  let pointed: string | null = null;
  const point = ({ target }: Event) => {
    if (!listOpen()) return;
    const row = (target as Element).closest('.chippopitem')?.querySelector<HTMLElement>('[data-row]')?.dataset.row;
    const bookmark = byTurn.get(row ?? '');
    if (!row || !bookmark || row === pointed) return;
    pointed = row;
    const { sessionId, startedAt, promptId } = bookmark;
    options.sendToHost({
      type: 'pointBookmark',
      turn: { session: sessionId, startedAt, ...(promptId ? { promptId } : {}) },
    });
  };
  options.list.element.addEventListener('pointerover', point);
  options.list.element.addEventListener('focusin', point);
  // The list closes when the session of its figure leaves the page. A closed list ends its jump and forgets the last
  // failure.
  new MutationObserver(() => {
    if (listOpen()) return;
    stop();
    if (pointed) {
      pointed = null;
      options.sendToHost({ type: 'pointBookmark', turn: null });
    }
    if (failure) {
      failure = null;
      redraw();
    }
  }).observe(options.list.element, { attributes: true, attributeFilter: ['hidden', 'class'] });

  const land = (bookmark: TurnBookmark): boolean => {
    const key = turnKey(bookmark);
    const card = options.drawnCard(key);
    if (!card || !names(bookmark, card)) return false;
    end();
    // The list returns focus to the figure as it closes, and the card takes the focus after that.
    options.list.dismiss();
    options.goTo(key);
    return true;
  };
  const awaitDraw = () => {
    if (!jump) return;
    jump.loaded = setTimeout(() => (options.waiting() ? awaitDraw() : end(BOOKMARK_WORDS.failed)), DRAW_DEADLINE_MS);
  };
  // The bookmark as saved names its turn, so a turn that Arc cannot find or load can still lose it.
  const remove = (bookmark: TurnBookmark) => {
    const { sessionId, startedAt, promptId, headline } = bookmark;
    options.sendToHost({
      type: 'bookmark',
      change: { op: 'remove', sessionId, startedAt, ...(promptId ? { promptId } : {}), headline },
    });
    // The reply of the running jump can come before the list without this bookmark.
    if (jump?.key === turnKey(bookmark)) stop();
  };
  // The session of the open list, and the session whose list or figure holds the focus.
  const viewed = (): { listed?: string; focused?: string } => {
    const { element } = options.list;
    const listed = listOpen()
      ? byTurn.get(element.querySelector<HTMLElement>('[data-row]')?.dataset.row ?? '')?.sessionId
      : undefined;
    const active = element.ownerDocument.activeElement as HTMLElement | null;
    const focused =
      listed && element.contains(active)
        ? listed
        : active?.dataset.metric === 'bookmarks'
          ? active.closest<HTMLElement>('.sessionrow')?.dataset.session
          : undefined;
    return { listed, focused };
  };
  const press = (key: string) => {
    const bookmark = byTurn.get(key);
    if (!bookmark || jump || land(bookmark)) return;
    failure = null;
    jump = { bookmark, key, request: `${page}:${++requests}` };
    options.sendToHost({
      type: 'revealTurn',
      session: bookmark.sessionId,
      startedAt: bookmark.startedAt,
      ...(bookmark.promptId ? { promptId: bookmark.promptId } : {}),
      request: jump.request,
    });
    redraw();
  };

  return {
    has: (card) => names(byTurn.get(card.key), card),
    toggle(card) {
      options.sendToHost({
        type: 'bookmark',
        change: {
          op: names(byTurn.get(card.key), card) ? 'remove' : 'set',
          sessionId: card.sessionId,
          startedAt: card.startedAt,
          ...(card.promptId ? { promptId: card.promptId } : {}),
          headline: headlineOf(card),
        },
      });
    },
    subscribe(changed) {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    adopt(next) {
      const nextPrint = JSON.stringify(next);
      if (nextPrint === print) return;
      print = nextPrint;
      const { listed, focused } = viewed();
      byTurn = new Map(next.map((bookmark) => [turnKey(bookmark), bookmark]));
      bySession = new Map();
      for (const bookmark of next) {
        const own = bySession.get(bookmark.sessionId);
        if (own) own.push(bookmark);
        else bySession.set(bookmark.sessionId, [bookmark]);
      }
      for (const own of bySession.values()) own.sort((a, b) => b.startedAt - a.startedAt);
      for (const changed of listeners) changed();
      if (jump && !names(byTurn.get(jump.key), jump.bookmark)) stop();
      if (failure && !byTurn.has(failure.key)) failure = null;
      redraw();
      // The figure leaves with the last bookmark of its session, and takes the list with it.
      if (listed && !bySession.has(listed)) options.list.dismiss();
      if (focused && !bySession.has(focused)) options.focusHeading(focused);
    },
    figure(session) {
      const own = bySession.get(session);
      if (!own) return null;
      const label = bookmarkCount(own.length);
      return {
        kind: 'bookmarks',
        metric: 'bookmarks',
        label,
        detail: label,
        detailList: {
          layout: 'bookmarks',
          actions: true,
          heading: { label: BOOKMARK_WORDS.heading, value: String(own.length), mutedValue: true },
          entries: own.map((bookmark) => {
            const key = turnKey(bookmark);
            const headline = bookmark.headline || BOOKMARK_WORDS.untitled;
            const when = formatWhen(bookmark.startedAt);
            const status =
              jump?.key === key ? BOOKMARK_WORDS.finding : failure?.key === key ? failure.words : undefined;
            return {
              when: dateOf(bookmark.startedAt),
              label: headline,
              ...(status ? { status } : {}),
              nameAction: {
                key,
                name: `${headline}, ${when}, ${BOOKMARK_WORDS.go}`,
                hint: headline,
                detail: `${when}\n${BOOKMARK_WORDS.go}`,
                ...(jump ? { disabled: true } : {}),
                run: () => press(key),
              },
              removeAction: {
                key,
                ...(bookmark.promptId ? { prompt: bookmark.promptId } : {}),
                name: `${BOOKMARK_WORDS.remove}: ${headline}, ${when}`,
                hint: BOOKMARK_WORDS.remove,
                run: () => remove(bookmark),
              },
            };
          }),
        },
      };
    },
    drawn() {
      // The caller restores the place of the reader after this call, so the jump moves the page after that.
      queueMicrotask(() => {
        if (jump) land(jump.bookmark);
        for (const card of options.cards()) {
          const saved = byTurn.get(card.key);
          if (!names(saved, card) || card.live || card.unsettled) continue;
          const headline = headlineOf(card);
          // The host cuts a long headline, so only the part that it keeps can differ.
          if (!headline || saved.headline === headline || cutOf(saved.headline, headline)) continue;
          if (renamed.get(card.key) === headline) continue;
          renamed.set(card.key, headline);
          options.sendToHost({
            type: 'bookmark',
            change: {
              op: 'headline',
              sessionId: card.sessionId,
              startedAt: card.startedAt,
              ...(card.promptId ? { promptId: card.promptId } : {}),
              headline,
            },
          });
        }
      });
    },
    answered({ request, outcome }) {
      if (jump?.request !== request || jump.loaded) return;
      if (outcome !== 'loaded') end(BOOKMARK_WORDS[outcome]);
      else if (!land(jump.bookmark)) awaitDraw();
    },
  };
}
