import { test, vi } from 'vitest';
import assert from 'node:assert';
import { applyBookmark, normalizeBookmarks } from './turnbookmarks.ts';
import { createBookmarks } from './webview/bookmarks.ts';
import { parsePanelToHost } from './webview/protocol.ts';
import { normalizePanelState } from './turnview.ts';
import { BOOKMARK_HEADLINE_LIMIT, BOOKMARK_LIMIT, BOOKMARKS_PER_SESSION, type TurnBookmark } from './view/bookmarks.ts';

const change = (op: 'set' | 'remove' | 'headline', startedAt = 5, headline = 'Done') => ({
  op,
  sessionId: 's1',
  startedAt,
  headline,
});

test('a bookmark is set once, renamed and removed', () => {
  const set = applyBookmark([], change('set'), 'p1', 9);
  assert.deepEqual(set, [{ sessionId: 's1', startedAt: 5, promptId: 'p1', headline: 'Done', at: 9 }]);
  assert.equal(applyBookmark(set, change('set'), 'p1', 10).length, 1);
  const renamed = applyBookmark(set, change('headline', 5, ' New\n words '), undefined, 11);
  assert.deepEqual(renamed, [{ ...set[0], headline: 'New words' }]);
  assert.deepEqual(applyBookmark(renamed, change('remove'), undefined, 12), []);
  assert.deepEqual(applyBookmark([], change('headline'), undefined, 12), [], 'a late rename set a removed bookmark');
});

test('a full session takes no other bookmark, and neither does a full list', () => {
  const session = (sessionId: string, count: number): TurnBookmark[] =>
    Array.from({ length: count }, (_, startedAt) => ({ sessionId, startedAt, headline: '', at: startedAt }));
  const full = session('s1', BOOKMARKS_PER_SESSION);
  assert.deepEqual(applyBookmark(full, change('set', 5000), undefined, 1), full);
  const sessions = Array.from({ length: BOOKMARK_LIMIT / BOOKMARKS_PER_SESSION }, (_, at) => `other-${at}`);
  const all = sessions.flatMap((sessionId) => session(sessionId, BOOKMARKS_PER_SESSION));
  assert.deepEqual(applyBookmark(all, change('set'), undefined, 1), all);
});

test('a turn with another prompt at the same start replaces the bookmark and does not rename it', () => {
  const set = applyBookmark([], change('set'), 'p1', 9);
  assert.deepEqual(applyBookmark(set, change('headline', 5, 'Other'), 'p2', 10), set);
  const [next, ...others] = applyBookmark(set, change('set', 5, 'Other'), 'p2', 10);
  assert.deepEqual([next.promptId, next.headline, next.at, others.length], ['p2', 'Other', 10, 0]);
});

test('saved state without bookmarks loads, and a broken record is left out', () => {
  assert.deepEqual(normalizePanelState({ comments: [] }).bookmarks, []);
  assert.deepEqual(normalizeBookmarks('no'), []);
  const [kept, ...others] = normalizePanelState({
    bookmarks: [
      null,
      { sessionId: 's1' },
      { sessionId: '', startedAt: 1 },
      { ...change('set'), headline: 'x'.repeat(5000) },
    ],
  }).bookmarks;
  assert.deepEqual(others, []);
  assert.deepEqual([kept.sessionId, kept.startedAt, kept.at], ['s1', 5, 0]);
  assert.ok(kept.headline.length <= BOOKMARK_HEADLINE_LIMIT);
});

test('a late removal or rename from a card with another prompt leaves the bookmark', () => {
  const saved = applyBookmark([], { ...change('set'), promptId: 'p2' }, 'p2', 9);
  const late = (op: 'set' | 'remove' | 'headline', promptId?: string) => {
    const message = parsePanelToHost({ type: 'bookmark', change: { ...change(op, 5, 'Old'), promptId } });
    assert.ok(message?.type === 'bookmark');
    return applyBookmark(saved, message.change, 'p2', 10);
  };
  assert.deepEqual(late('remove', 'p1'), saved);
  assert.deepEqual(late('headline', 'p1'), saved);
  assert.deepEqual(late('remove', 'p2'), []);
  assert.equal(late('set', 'p1')[0].promptId, 'p1');
});

test('a jump waits past its deadline while the reader holds the draw, and says so when no draw comes', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
    },
  );
  try {
    const status = { className: '', textContent: '', setAttribute() {} };
    const element = {
      hidden: false,
      classList: { contains: () => true },
      ownerDocument: { createElement: () => status, body: { append() {} } },
    } as unknown as HTMLElement;
    const went: string[] = [];
    let drawn: { promptId?: string } | undefined = { promptId: 'p1' };
    let waiting = true;
    let request = '';
    const bookmarks = createBookmarks({
      sendToHost: (message) => {
        if (message.type === 'revealTurn') request = message.request;
      },
      list: { element, dismiss: () => true },
      cards: () => [],
      goTo: (key) => went.push(key),
      drawnCard: () => drawn,
      waiting: () => waiting,
      redrawFigure() {},
    });
    bookmarks.adopt([{ sessionId: 's1', startedAt: 5, promptId: 'p2', headline: 'Done', at: 1 }]);
    const jump = () => {
      bookmarks.figure('s1')!.detailList!.entries![0].nameAction!.run({} as MouseEvent);
      bookmarks.answered({ session: 's1', request, outcome: 'loaded' });
    };
    jump();
    vi.advanceTimersByTime(25_000);
    assert.deepEqual([went, status.textContent], [[], 'Finding this turn.']);
    waiting = false;
    drawn = { promptId: 'p2' };
    bookmarks.drawn();
    await Promise.resolve();
    assert.deepEqual([went.length, status.textContent], [1, '']);
    drawn = undefined;
    jump();
    vi.advanceTimersByTime(10_000);
    assert.deepEqual([went.length, status.textContent], [1, 'This turn did not load. Try again.']);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
