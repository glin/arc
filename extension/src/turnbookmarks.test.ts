import { test, vi } from 'vitest';
import assert from 'node:assert';
import { applyBookmark, normalizeBookmarks } from './turnbookmarks.ts';
import { createBookmarks } from './webview/bookmarks.ts';
import { createTurnJumps } from './webview/turnjump.ts';
import { parsePanelToHost, type PanelToHost } from './webview/protocol.ts';
import { normalizePanelState } from './turnview.ts';
import { BOOKMARK_HEADLINE_LIMIT, type TurnBookmark } from './view/bookmarks.ts';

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

test('a session takes bookmarks past 100, the list takes them past 1,000, and a saved list keeps them all', () => {
  const session = (sessionId: string, count: number): TurnBookmark[] =>
    Array.from({ length: count }, (_, startedAt) => ({ sessionId, startedAt, headline: '', at: startedAt }));
  assert.equal(applyBookmark(session('s1', 100), change('set', 5000), undefined, 1).length, 101);
  const all = Array.from({ length: 10 }, (_, at) => session(`other-${at}`, 100)).flat();
  assert.equal(applyBookmark(all, change('set'), undefined, 1).length, 1001);
  assert.equal(normalizeBookmarks([...all, ...session('s1', 101)]).length, 1101);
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
  // The prompt of the change counts before the prompt that the host holds.
  assert.deepEqual(applyBookmark(saved, { ...change('remove'), promptId: 'p2' }, 'p3', 10), []);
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
      querySelector: () => null,
      contains: () => false,
      addEventListener() {},
      ownerDocument: { createElement: () => status, body: { append() {} }, activeElement: null },
    } as unknown as HTMLElement;
    const went: string[] = [];
    let drawn: { promptId?: string } | undefined = { promptId: 'p1' };
    let waiting = true;
    let request = '';
    const sendToHost = (message: PanelToHost) => {
      if (message.type === 'revealTurn') request = message.request;
    };
    const jumps = createTurnJumps({
      sendToHost,
      goTo: (key) => went.push(key),
      drawnCard: () => drawn,
      showing: () => 's1',
    });
    const bookmarks = createBookmarks({
      sendToHost,
      jumps,
      list: { element, dismiss: () => true },
      cards: () => [],
      waiting: () => waiting,
      redrawFigure() {},
      focusHeading() {},
    });
    bookmarks.adopt([{ sessionId: 's1', startedAt: 5, promptId: 'p2', headline: 'Done', at: 1 }]);
    let jump = () => {
      bookmarks.figure('s1')!.detailList!.entries![0].nameAction!.run({} as MouseEvent);
      jumps.answered({ session: 's1', request, outcome: 'loaded' });
    };
    jump();
    vi.advanceTimersByTime(25_000);
    assert.deepEqual([went, status.textContent], [[], 'Finding this turn.']);
    waiting = false;
    drawn = { promptId: 'p2' };
    jumps.drawn();
    await Promise.resolve();
    assert.deepEqual([went.length, status.textContent], [1, '']);
    drawn = undefined;
    jump();
    vi.advanceTimersByTime(10_000);
    assert.deepEqual([went.length, status.textContent], [1, 'This turn did not load. Try again.']);
    // A removed row ends its jump at once, so a reply that comes before the new list moves nothing.
    jump = () => {
      const entry = bookmarks.figure('s1')!.detailList!.entries![0];
      entry.nameAction!.run({} as MouseEvent);
      drawn = { promptId: 'p2' };
      entry.removeAction!.run();
      jumps.answered({ session: 's1', request, outcome: 'loaded' });
    };
    jump();
    assert.deepEqual([went.length, status.textContent], [1, '']);
    // A card that is drawn before the answer takes the jump.
    drawn = undefined;
    const row = () => bookmarks.figure('s1')!.detailList!.entries![0].nameAction!.run({} as MouseEvent);
    row();
    drawn = { promptId: 'p2' };
    jumps.drawn();
    await Promise.resolve();
    assert.deepEqual([went.length, status.textContent], [2, '']);
    // Another panel puts the other turn of this start time in the place of the bookmark during its jump.
    drawn = undefined;
    row();
    bookmarks.adopt([{ sessionId: 's1', startedAt: 5, promptId: 'p3', headline: 'Done', at: 2 }]);
    drawn = { promptId: 'p2' };
    jumps.answered({ session: 's1', request, outcome: 'loaded' });
    jumps.drawn();
    await Promise.resolve();
    assert.deepEqual([went.length, status.textContent], [2, '']);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

// The page of a press on a link to the turn at 5 of `s2`, while it shows `showing`.
function linkFixture(showing = 's1') {
  const went: string[] = [];
  const stopped: string[] = [];
  const state: { showing: string; drawn?: { promptId?: string } } = { showing };
  let asked = '';
  const jumps = createTurnJumps({
    sendToHost: (message) => {
      if (message.type === 'stopReveal') stopped.push(message.request);
      if (message.type === 'revealTurn') asked = message.request;
    },
    goTo: (key) => went.push(key),
    drawnCard: (key) => (key === `${state.showing}:5` ? state.drawn : undefined),
    showing: () => state.showing,
  });
  const press = (request: string) =>
    jumps.follow({ type: 'showSession', session: 's2', turn: { startedAt: 5, promptId: 'p', request } });
  const answer = (request: string, outcome: 'loaded' | 'failed' = 'loaded', session = 's2') =>
    jumps.answered({ session, request, outcome });
  const draw = async (showing: string, drawn?: { promptId?: string }) => {
    Object.assign(state, { showing, drawn });
    jumps.drawn();
    await Promise.resolve();
  };
  return { jumps, went, stopped, press, answer, draw, asked: () => asked };
}

test('a turn link lands once the host answered and the card with its prompt is drawn, in either order', async () => {
  const { went, stopped, press, answer, draw } = linkFixture();
  press('a');
  await draw('s1');
  await draw('s2', { promptId: 'p' });
  assert.deepEqual(went, [], 'a card of an unchecked file opened');
  answer('a', 'failed');
  await draw('s2', { promptId: 'p' });
  assert.deepEqual(went, [], 'a failed read opened a card');
  press('b');
  answer('b');
  assert.deepEqual(went, ['s2:5']);
  await draw('s1');
  press('c');
  answer('c');
  for (const card of [undefined, {}, { promptId: 'other' }]) await draw('s2', card);
  assert.equal(went.length, 1, 'a card without the prompt of the link took the jump');
  await draw('s2', { promptId: 'p' });
  await draw('s2', { promptId: 'p' });
  assert.equal(went.length, 2);
  // The host opens the session under the ID that it has now.
  press('d');
  answer('d', 'loaded', 's3');
  await draw('s3', { promptId: 'p' });
  assert.deepEqual([went.at(-1), stopped], ['s3:5', []]);
});

test('a draft that began from a turn without a known prompt goes to the card with its start time', async () => {
  const { jumps, went, stopped, answer, draw } = linkFixture('draft');
  const press = (request: string) =>
    jumps.follow({ type: 'showSession', session: 's2', turn: { startedAt: 5, request } });
  press('a');
  await draw('s2', { promptId: 'p' });
  assert.deepEqual(went, [], 'a card of an unchecked file opened');
  answer('a');
  assert.deepEqual(went, ['s2:5']);
  await draw('draft');
  press('b');
  answer('b');
  await draw('s2', {});
  assert.deepEqual([went, stopped], [['s2:5', 's2:5'], []]);
});

test('an act of the reader, another session or a later jump ends a turn link before and after its answer', async () => {
  type Fixture = ReturnType<typeof linkFixture>;
  const ends: [string, (fixture: Fixture) => unknown, string?][] = [
    ['act', ({ jumps }) => jumps.acted()],
    ['key', ({ jumps }) => jumps.typed('a')],
    ['wheel', ({ jumps }) => jumps.wheeled(1000)],
    [
      'session',
      async ({ draw }) => {
        await draw('s2');
        await draw('s1');
      },
    ],
    // The page shows the session at the press, and leaves it before it draws it again.
    ['leave', ({ draw }) => draw('s1'), 's2'],
    ['link', ({ press }) => press('later')],
    [
      'row',
      ({ jumps }) => jumps.start({ sessionId: 's2', startedAt: 6 }, { loaded() {}, ended: () => assert.fail('row') }),
    ],
  ];
  for (const [name, end, showing] of ends) {
    for (const answered of [false, true]) {
      const fixture = linkFixture(showing);
      const { went, stopped, press, answer, draw } = fixture;
      press('a');
      if (answered) answer('a');
      await end(fixture);
      answer('a');
      await draw('s2', { promptId: 'p' });
      assert.deepEqual([went, stopped], [[], answered ? [] : ['a']], `${name}, ${answered}`);
    }
  }
});

test('wheel events that go on from before the press leave a turn link alone until the wheel rests', async () => {
  const { jumps, stopped, press } = linkFixture();
  jumps.wheeled(1000);
  press('a');
  for (const at of [1100, 1290, 1480]) jumps.wheeled(at);
  assert.deepEqual(stopped, []);
  jumps.wheeled(1680);
  assert.deepEqual(stopped, ['a']);
});

test('a turn link takes the place of a bookmark jump, and an act of the reader leaves a bookmark jump alone', () => {
  const { jumps, went, stopped, press, answer, asked } = linkFixture();
  const heard: string[] = [];
  jumps.start({ sessionId: 's1', startedAt: 5 }, { loaded() {}, ended: (how) => heard.push(how) });
  jumps.acted();
  jumps.wheeled(1000);
  assert.deepEqual([heard, stopped], [[], []]);
  press('link');
  assert.deepEqual([heard, stopped], [['stopped'], [asked()]]);
  answer(asked());
  assert.deepEqual(went, []);
});
