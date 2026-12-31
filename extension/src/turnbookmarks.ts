// The saved bookmarks of every session, and the changes that a panel sends.

import { shortenTo } from './domain/text';
import { turnKey } from './turnread';
import { BOOKMARK_HEADLINE_LIMIT, type BookmarkChange, type TurnBookmark } from './view/bookmarks';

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

// Keep one valid bookmark for each turn.
export function normalizeBookmarks(raw: unknown): TurnBookmark[] {
  if (!Array.isArray(raw)) return [];
  const kept = new Map<string, TurnBookmark>();
  for (const item of raw) {
    const bookmark = normalizeBookmark(item);
    if (bookmark) kept.set(turnKey(bookmark), bookmark);
  }
  return [...kept.values()];
}

// A set for a turn with another prompt replaces the bookmark of its start time. A headline or a removal for such a turn
// changes nothing. The prompt of the card that sent the change counts before `current`, the prompt of the turn as the
// host holds it now.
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
  if (change.op === 'headline') return [...held];
  return normalizeBookmarks([...held, { ...change, promptId, at }]);
}
