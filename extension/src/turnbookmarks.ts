// The saved bookmarks of every session, and the changes that a panel sends.

import { shortenTo } from './domain/text';
import { turnKey } from './turnread';
import {
  BOOKMARK_HEADLINE_LIMIT,
  BOOKMARK_LIMIT,
  BOOKMARKS_PER_SESSION,
  type BookmarkChange,
  type TurnBookmark,
} from './view/bookmarks';

const ID_LIMIT = 200;

const headlineOf = (value: unknown): string =>
  typeof value === 'string'
    ? shortenTo(
        value
          .slice(0, BOOKMARK_HEADLINE_LIMIT * 4)
          .replace(/\s+/g, ' ')
          .trim(),
        BOOKMARK_HEADLINE_LIMIT,
        '…',
      )
    : '';
const idOf = (value: unknown): string =>
  typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT ? value : '';

function normalizeBookmark(raw: unknown): TurnBookmark | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  const sessionId = idOf(source.sessionId);
  const promptId = idOf(source.promptId);
  const { startedAt, at } = source;
  if (!sessionId || typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return null;
  return {
    sessionId,
    startedAt,
    ...(promptId ? { promptId } : {}),
    headline: headlineOf(source.headline),
    at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
  };
}

// Keep one valid bookmark for each turn, and the ones set last where a limit cuts the list.
export function normalizeBookmarks(raw: unknown): TurnBookmark[] {
  if (!Array.isArray(raw)) return [];
  const kept = new Map<string, TurnBookmark>();
  for (const item of raw) {
    const bookmark = normalizeBookmark(item);
    if (bookmark) kept.set(turnKey(bookmark), bookmark);
  }
  const counts = new Map<string, number>();
  return [...kept.values()]
    .reverse()
    .filter(({ sessionId }) => {
      const count = (counts.get(sessionId) ?? 0) + 1;
      counts.set(sessionId, count);
      return count <= BOOKMARKS_PER_SESSION;
    })
    .slice(0, BOOKMARK_LIMIT)
    .reverse();
}

// A set at the limit of the session or of the whole list changes nothing. A set for a turn with another prompt replaces
// the bookmark of its start time. A headline or a removal for such a turn changes nothing. The prompt of the card that
// sent the change counts before `current`, the prompt of the turn as the host holds it now.
export function applyBookmark(
  held: readonly TurnBookmark[],
  change: BookmarkChange,
  current: string | undefined,
  at: number,
): TurnBookmark[] {
  const promptId = idOf(change.promptId) || current;
  const key = turnKey(change);
  const index = held.findIndex((bookmark) => turnKey(bookmark) === key);
  const saved = held[index];
  if (saved?.promptId && promptId && saved.promptId !== promptId) {
    if (change.op !== 'set') return [...held];
    return normalizeBookmarks([...held.filter((other) => other !== saved), { ...change, promptId, at }]);
  }
  if (change.op === 'remove') return held.filter((_, place) => place !== index);
  if (index >= 0) {
    return held.map((bookmark, place) =>
      place === index ? { ...bookmark, headline: headlineOf(change.headline) } : bookmark,
    );
  }
  const full =
    held.length >= BOOKMARK_LIMIT ||
    held.filter(({ sessionId }) => sessionId === change.sessionId).length >= BOOKMARKS_PER_SESSION;
  if (change.op === 'headline' || full) return [...held];
  return normalizeBookmarks([...held, { ...change, promptId, at }]);
}
