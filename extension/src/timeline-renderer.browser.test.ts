import { test } from 'vitest';
import assert from 'node:assert';
import type { Locator, Page } from 'playwright-core';
import { browserOrNone, SETTLED } from '../test/browser.ts';
import { railMessage, type RailPayload } from '../test/rail.ts';
import { CONSERVATIVE_CACHE_BOUNDARY_MS } from './pricing.ts';
import {
  sessionCompactionContextDetail,
  sessionStats,
  sessionTurnStats,
  toCard,
  withLiveActivity,
  withSessionContextDetail,
} from './turncard.ts';
import { createCodexSessionReducer } from './codex.ts';
import { renderRichMarkdown } from './richtext.ts';
import { formatSessionLink } from './domain/session-link.ts';
import { MARKDOWN_LINK_RESPONSE, SESSION_LINK_RESPONSE, turn } from './turnfixtures.ts';

test('timeline copy retains selected text after prompt focus through native copy routing', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    payload.cards = [payload.cards[0]];
    payload.cards[0].summaryHtml = '<p>Selected response text for copying.</p>';
    await post(page, payload);
    await page.locator('.turn .head').click();
    await page.evaluate(() => {
      let lastFocused: HTMLElement | null = null;
      document.addEventListener('focusin', () => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement) {
          lastFocused = active;
        }
      });
      // VS Code restores its last focused control before delivering a native editing command.
      window.addEventListener('keydown', (event) => {
        if (event.key !== 'c' || !(event.ctrlKey || event.metaKey)) return;
        document.body.dataset.hostCopies = String(Number(document.body.dataset.hostCopies ?? 0) + 1);
        if (document.activeElement === document.body && lastFocused?.isConnected) {
          lastFocused.focus({ preventScroll: true });
        }
        document.execCommand('copy');
        event.preventDefault();
      });
      document.addEventListener('copy', (event) => {
        const active = document.activeElement;
        const text =
          active instanceof HTMLTextAreaElement
            ? active.value.slice(active.selectionStart, active.selectionEnd)
            : getSelection()?.toString();
        document.body.dataset.copied = text ?? '';
        event.preventDefault();
      });
    });
    for (const [platform, modifier] of [
      ['Win32', 'Control'],
      ['Linux x86_64', 'Control'],
      ['MacIntel', 'Meta'],
    ]) {
      await page.evaluate(
        (platform) => Object.defineProperty(navigator, 'platform', { configurable: true, value: platform }),
        platform,
      );
      await page.locator('#prompt').fill('Editable prompt text');
      await page.locator('#prompt').click();
      await page.locator('.turn .summary p').evaluate((node) => {
        (document.activeElement as HTMLElement).blur();
        const range = document.createRange();
        range.selectNodeContents(node);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        delete document.body.dataset.copied;
        delete document.body.dataset.hostCopies;
      });
      await page.keyboard.press(`${modifier}+c`);
      assert.equal(await page.locator('body').getAttribute('data-copied'), 'Selected response text for copying.');
      assert.equal(await page.evaluate(() => getSelection()?.toString()), 'Selected response text for copying.');
      assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
      assert.equal(await page.locator('body').getAttribute('data-host-copies'), null);
      await page.locator('#prompt').focus();
      await page.locator('#prompt').evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 8));
      await page.keyboard.press(`${modifier}+c`);
      assert.equal(await page.locator('body').getAttribute('data-copied'), 'Editable');
    }
    const excluded = [
      { name: 'Windows Command', platform: 'Win32', metaKey: true },
      { name: 'Linux Command', platform: 'Linux x86_64', metaKey: true },
      { name: 'macOS Control', platform: 'MacIntel', ctrlKey: true },
      { name: 'both modifiers', ctrlKey: true, metaKey: true },
      { name: 'Shift', shiftKey: true },
      { name: 'Alt', altKey: true },
      { name: 'composition', isComposing: true },
      { name: 'composition key code', keyCode: 229 },
      { name: 'handled', handled: true },
      { name: 'empty', selection: 'empty' },
      { name: 'collapsed', selection: 'collapsed' },
      { name: 'textless', selection: 'textless' },
      { name: 'outside anchor', selection: 'outside-anchor' },
      { name: 'outside focus', selection: 'outside-focus' },
      { name: 'editable focus', editableFocus: true },
      { name: 'editable target', editableTarget: true },
    ];
    for (const row of excluded) {
      const result = await page.evaluate((row) => {
        Object.defineProperty(navigator, 'platform', { configurable: true, value: row.platform ?? 'Win32' });
        const prompt = document.querySelector<HTMLTextAreaElement>('#prompt')!;
        prompt.focus();
        if (!row.editableFocus) prompt.blur();
        const text = document.querySelector('.turn .summary p')!;
        const selection = getSelection()!;
        selection.removeAllRanges();
        const range = document.createRange();
        range.selectNodeContents(text);
        if (row.selection === 'collapsed') range.collapse(true);
        if (row.selection === 'textless') {
          const empty = document.createElement('span');
          text.append(empty);
          range.selectNode(empty);
        }
        if (row.selection !== 'empty') selection.addRange(range);
        if (row.selection === 'outside-focus') selection.extend(document.querySelector('#rail')!, 0);
        if (row.selection === 'outside-anchor') {
          selection.setBaseAndExtent(document.querySelector('#rail')!, 0, text, 1);
        }
        delete document.body.dataset.hostCopies;
        let copies = 0;
        const original = document.execCommand;
        document.execCommand = () => {
          copies++;
          return true;
        };
        try {
          const event = new KeyboardEvent('keydown', {
            key: 'c',
            ctrlKey: !row.metaKey,
            bubbles: true,
            cancelable: true,
            ...row,
          });
          if (row.handled) event.preventDefault();
          (row.editableTarget ? prompt : text).dispatchEvent(event);
          return { copies, hostCopies: document.body.dataset.hostCopies };
        } finally {
          document.execCommand = original;
        }
      }, row);
      assert.deepEqual(result, { copies: 1, hostCopies: '1' }, row.name);
    }
    await page.evaluate(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
    await page.locator('.turn .summary p').evaluate((node) => {
      (document.activeElement as HTMLElement).blur();
      const range = document.createRange();
      range.selectNodeContents(node);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      delete document.body.dataset.hostCopies;
      const copy = document.execCommand.bind(document);
      let refused = false;
      document.execCommand = (...args) => {
        if (!refused) {
          refused = true;
          return false;
        }
        return copy(...args);
      };
    });
    await page.keyboard.press('Meta+c');
    assert.equal(await page.locator('body').getAttribute('data-host-copies'), '1');
    await page.locator('.turn .summary p').evaluate((node) => {
      (document.activeElement as HTMLElement).blur();
      const range = document.createRange();
      range.selectNodeContents(node);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      delete document.body.dataset.hostCopies;
      const copy = document.execCommand.bind(document);
      let failed = false;
      document.execCommand = (...args) => {
        if (!failed) {
          failed = true;
          throw new Error('Copy unavailable');
        }
        return copy(...args);
      };
    });
    await page.keyboard.press('Meta+c');
    assert.equal(await page.locator('body').getAttribute('data-host-copies'), '1');
  } finally {
    await browser.close();
  }
});

test('response citations retain literal destinations through mouse, keyboard and streamed card updates', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const card = payload.cards.find((card) => card.kind !== 'compaction')!;
    const file = process.platform === 'win32' ? 'C:/Downloads/file%20.csv#L10' : '/Downloads/file%20.csv#L10';
    const source = `:codex-file-citation{path='${file}' purpose=source}`;
    card.summaryHtml = renderRichMarkdown(source.slice(0, -1));
    payload.cards = [card];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    assert.equal(await page.locator('a[data-link-kind="file-citation"]').count(), 0);
    await post(page, {
      type: 'activity',
      session: card.sessionId,
      card: { ...card, summaryHtml: renderRichMarkdown(source) },
    });
    const link = page.locator('a[data-link-kind="file-citation"]');
    const context = JSON.parse((await link.getAttribute('data-vscode-context')) || '{}');
    assert.deepEqual(context.destination, { kind: 'fileCitation', path: file });
    await page.evaluate('window.__posted.length=0');
    await link.click({ modifiers: ['ControlOrMeta'] });
    await link.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => (window as any).__posted.filter((message: any) => message.type === 'openLink').length === 2,
    );
    assert.deepEqual(await page.evaluate("window.__posted.filter((m) => m.type !== 'linkIcon')"), [
      { type: 'openLink', destination: { kind: 'fileCitation', path: file }, beside: true },
      { type: 'openLink', destination: { kind: 'fileCitation', path: file }, beside: false },
    ]);
    await post(page, payload);
    await post(page, {
      type: 'activity',
      session: card.sessionId,
      card: { ...card, summaryHtml: renderRichMarkdown(source) },
    });
    await page.evaluate('window.__posted.length=0');
    await link.click();
    assert.deepEqual(await page.evaluate('window.__posted'), [
      { type: 'openLink', destination: { kind: 'fileCitation', path: file }, beside: false },
    ]);
  } finally {
    await browser.close();
  }
});
import type { CompactionFact } from './projectspend.ts';
import { RAIL_FOLDS, RAIL_MIN_WIDTH, RAIL_WIDTH_MIN } from './view/rail.ts';
import { keyText } from './domain/keys.ts';
import { CARD_ACTIONS } from './view/card-words.ts';
import { ROVING_SELECTOR } from './webview/navigation.ts';
import {
  cacheWriteWarningPayload,
  waitWarningPayload,
  compactionSummaryPayload,
  FIXTURE_CLOCK,
  LONG_TURN_INDEX,
  nextTurnPayload,
  NOW,
  pageHtml,
  renderPayload,
  statPopoverPayload,
  themed,
} from './panelfixture.ts';
import { HOVER_GRACE_MS } from './webview/stat-detail.ts';
import { contextAt, manifestMenu, menuGroups } from '../scripts/web-demo-menu.ts';
import { readFileSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import * as path from 'node:path';

// The words the panel draws depend on the platform of the browser, which is this machine's.
const HOST = process.platform === 'darwin' ? 'MacIntel' : 'Linux x86_64';

type Payload = RailPayload & {
  cards: Array<
    Record<string, unknown> & {
      key: string;
      sessionId: string;
      sessionTitle?: string | null;
      headline: string;
      startedAt?: number;
    }
  >;
  sessions: Array<Record<string, unknown> & { id: string }>;
  stats: Record<string, Array<Record<string, unknown> & { metric?: string; detail?: string }>>;
  comments: unknown[];
  usage: {
    composer: null | {
      sessionId: string;
      targetName: string;
      live: Array<Record<string, unknown>>;
      queue: unknown[];
    };
  };
};

async function post(page: Page, payload: unknown): Promise<void> {
  await page.evaluate(`window.postMessage(${JSON.stringify(payload)}, '*')`);
  await page.evaluate(SETTLED);
}

function twoSessionPayload(): Payload {
  const payload = renderPayload() as Payload;
  const first = payload.cards.slice(0, 4).map((card) => ({ ...card }));
  const second = {
    ...first[0],
    key: first[0].key.replace(/^s1:/, 's2:'),
    sessionId: 's2',
    sessionTitle: 'Codex parity sweep',
    headline: 'The second session keeps its own keyed parent.',
  };
  payload.cards = [...first, second];
  payload.sessions = payload.sessions.filter((session) => session.id === 's1' || session.id === 's2');
  payload.showing = null;
  return payload;
}

function bodylessCard(card: Payload['cards'][number], key: string): Payload['cards'][number] {
  return {
    ...card,
    key,
    errorText: '',
    summaryHtml: '',
    saidMessages: [],
    activity: [],
    files: [],
    agents: [],
    commits: [],
    prompt: '',
    laterPrompts: [],
  };
}

function interruptedActivityPayload() {
  const payload = renderPayload() as Payload;
  const peer = payload.cards[0];
  const reducer = createCodexSessionReducer(peer.sessionId);
  const records = [
    { type: 'session_meta', payload: { id: peer.sessionId } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'interrupted-body' } },
    { type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted' } },
  ];
  records.forEach((record, index) =>
    reducer.pushLine(JSON.stringify({ ...record, timestamp: new Date(NOW + index).toISOString() })),
  );
  const turn = reducer.read().turns[0];
  assert.equal(turn.interrupted, true);
  const original = { ...toCard(turn, true, NOW), summaryHtml: renderRichMarkdown(turn.summary) };
  assert.deepEqual(
    [
      original.errorText,
      original.summaryHtml,
      original.saidMessages,
      original.activity,
      original.prompt,
      original.delegation,
      original.laterPrompts,
    ],
    [null, '', [], [], '', '', []],
  );
  const active = withLiveActivity(turn, [
    {
      kind: 'tool',
      name: 'exec_command',
      sourceId: 'first-command',
      headline: 'Running',
      detail: 'echo first-body',
      status: 'running',
      at: NOW + 3,
    },
  ]);
  const changed = { ...toCard(active, true, NOW), summaryHtml: renderRichMarkdown(active.summary) };
  assert.ok(changed.activity.length);
  payload.cards = [original, peer];
  return { payload, original, changed, peer };
}

test('a file link names its path and a web link its address in the panel hint', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 800, height: 400 });
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const card = payload.cards.find((card) => card.kind !== 'compaction')!;
    const root = process.platform === 'win32' ? 'C:/' : '/';
    const cited = `${root}work/cited.csv`;
    const same = [`${root}one/same.csv`, `${root}two/same.csv`];
    const padding = `github.com%2F${'a'.repeat(300)}`;
    card.summaryHtml = renderRichMarkdown(
      [
        '[worded](src/two%20words.ts:42)',
        '[titled](src/titled.tsx "Retry rules")',
        `:codex-file-citation{path='${cited}'}`,
        ...same.map((file) => `:codex-file-citation{path='${file}' purpose=source}`),
        '[src/plain.ts](src/plain.ts)',
        `[session](${formatSessionLink('11111111-1111-4111-8111-111111111111')})`,
        '[web](https://example.com/a.ts)',
        '[docs](https://Example.com/docs "Read this")',
        '[https://example.com/b](https://example.com/b)',
        '[turned](https://evil.example/\u202egpj.exe)',
        `[padded](https://${padding}@evil.example/)`,
        ...Array.from({ length: 40 }, (_, index) => `Filler ${index}.`),
        '[below](src/below.ts)',
      ].join('\n\n'),
    );
    payload.cards = [card];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    const link = (words: string) => page.locator('.summary a[data-link]', { hasText: words });
    const hint = () =>
      page.evaluate(() => {
        const box = document.querySelector<HTMLElement>('#hintpop')!;
        return box.hidden
          ? null
          : [...box.querySelectorAll<HTMLElement>('.hinttitle, .hintdetail')]
              .filter((part) => !part.hidden)
              .map((part) => part.textContent);
      });
    const spoken = (words: string) =>
      link(words).evaluate((node) => {
        const id = node.getAttribute('aria-describedby');
        return id ? document.getElementById(id)!.textContent : null;
      });
    const hover = async (words: string, expected: string[]) => {
      await page.mouse.move(0, 0);
      await page.locator('#hintpop').waitFor({ state: 'hidden' });
      // A scroll closes a pending hint, so the link is in view before the pointer reaches it.
      await link(words).evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await page.evaluate(SETTLED);
      await link(words).hover();
      await page.locator('#hintpop').waitFor();
      assert.deepEqual(await hint(), expected, words);
    };

    await hover('worded', ['src/two words.ts:42']);
    assert.equal(await spoken('worded'), 'src/two words.ts:42');
    await hover('titled', ['src/titled.tsx', 'Retry rules']);
    assert.equal(await spoken('titled'), 'src/titled.tsx Retry rules');
    assert.equal(await link('titled').getAttribute('title'), null);
    // The host answers while the box is open. The theme icon is narrower than the badge, and the path stays in place.
    const drawn = () =>
      page.evaluate(() => {
        const text = document.querySelector('#hintpop .hinttitle')!.getBoundingClientRect();
        const icon = document.querySelector('#hintpop .ficon')!;
        const box = icon.getBoundingClientRect();
        return { themed: !!icon.querySelector('img'), left: text.left, top: text.top, clear: box.right <= text.left };
      });
    const badge = await drawn();
    assert.equal(badge.themed, false);
    const image = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"/%3E';
    await post(page, { type: 'linkIcon', path: 'src/titled.tsx', icon: { image } });
    const answered = await drawn();
    // Layout rounds the column's width to a fraction of a pixel.
    assert.ok(Math.abs(answered.left - badge.left) < 0.1, `the path moved from ${badge.left} to ${answered.left}`);
    assert.deepEqual(answered, { left: answered.left, top: badge.top, themed: true, clear: true });
    assert.equal(
      await page.evaluate(`window.__posted.filter((m) => m.type === 'linkIcon' && m.path === 'src/titled.tsx').length`),
      1,
    );
    await post(page, { type: 'linkIconsChanged' });
    assert.equal(await hint(), null, 'the box of a file link kept an icon of the earlier theme');

    await hover('cited.csv', [cited]);
    assert.equal(await spoken('cited.csv'), null);
    assert.equal(await link('cited.csv').getAttribute('title'), null);
    await hover('web', ['https://example.com/a.ts']);
    assert.equal(await spoken('web'), 'https://example.com/a.ts');
    await hover('docs', ['https://example.com/docs', 'Read this']);
    assert.equal(await spoken('docs'), 'https://example.com/docs Read this');
    assert.equal(await link('docs').getAttribute('title'), null);
    await post(page, { type: 'linkIconsChanged' });
    assert.deepEqual(await hint(), ['https://example.com/docs', 'Read this'], 'a theme change closed a web link hint');
    await hover('turned', ['https://evil.example/%E2%80%AEgpj.exe']);
    assert.equal(await spoken('turned'), 'https://evil.example/%E2%80%AEgpj.exe');
    await hover('padded', [`https://${padding.slice(0, 24)}\u2026@evil.example/`]);
    assert.equal(await spoken('padded'), `https://${padding}@evil.example/`);
    for (const words of [...same, 'src/plain.ts', 'session', 'https://example.com/b']) {
      assert.equal(await link(words).getAttribute('data-hint'), null, words);
    }

    await page.mouse.move(0, 0);
    // Focus scrolls the link into view, and the hint is read after that scroll event arrives.
    await link('below').evaluate((node) => {
      (window as any).__scrolled = new Promise<void>((resolve) => {
        document.addEventListener(
          'scroll',
          (event) => {
            if ((event.target as Node).contains(node)) resolve();
          },
          { capture: true },
        );
      });
    });
    await link('below').focus();
    await page.evaluate('window.__scrolled');
    assert.deepEqual(await hint(), ['src/below.ts']);

    await page.evaluate('window.__posted.length=0');
    await link('worded').click();
    assert.deepEqual(await page.evaluate("window.__posted.filter((m) => m.type !== 'linkIcon')"), [
      { type: 'openLink', href: 'src/two%20words.ts:42', beside: false },
    ]);
  } finally {
    await browser.close();
  }
});

test('a failed activity run separates its failure from the tool mix', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = payload.cards[0];
    card.status = 'running';
    card.activity = [
      {
        kind: 'run',
        id: 'run:1',
        count: 5,
        earlier: 5,
        failed: 1,
        line: '5 tool calls',
        figure: '1 failed',
        mix: '5 run',
        status: 'done',
        inFlight: false,
        steps: [],
        label: '5 tool calls, 1 failed, 5 run',
        hintDetail: '',
      },
    ];
    await post(page, payload);
    const turn = page.locator(`[data-key=${JSON.stringify(card.key)}]`);
    await turn.locator('button.head').click();
    const run = turn.locator('.actrow.run');
    assert.equal(await run.locator('.actverb').textContent(), '5 tool calls, 1 failed');
    assert.equal(await run.locator('.actmix').evaluate((node) => node.previousSibling?.textContent), ' ');
  } finally {
    await browser.close();
  }
});

test('the production page exposes the semantic Timeline hierarchy and accessible names', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = twoSessionPayload();
    payload.cards.splice(2, 0, {
      ...payload.cards[0],
      key: 's1:compaction-boundary',
      kind: 'compaction',
      headline: 'Compacted session context',
      label: 'Compaction, 10 minutes ago',
    });
    payload.cards.splice(3, 0, bodylessCard(payload.cards[0], 's1:bodyless-turn'));
    await post(page, payload);

    assert.equal(await page.title(), 'Arc');
    await page.getByRole('heading', { level: 1, name: 'Arc' }).waitFor();
    await page.getByRole('main', { name: 'Timeline' }).waitFor();
    assert.equal(await page.locator('body > h1.sr-only').count(), 1);
    assert.equal(await page.locator('body > main#list[aria-label="Timeline"]').count(), 1);

    const sessions = page.locator('main#list section.sessionsection');
    assert.equal(await sessions.count(), 2);
    assert.equal(await sessions.count(), await page.locator('main#list button.session').count());
    for (const session of await sessions.all()) {
      const labelledBy = await session.getAttribute('aria-labelledby');
      assert.ok(labelledBy);
      // The session row names its session so context-menu updates can find it after pin or archive changes.

      const row = session.locator(':scope > .sessionrow');
      const named = await row.getAttribute('data-session');
      assert.ok(named, 'a session row names no session, so nothing finds it again');
      const rowContext = await row.getAttribute('data-vscode-context');
      assert.ok(rowContext, 'a session row carries no context, so a right-click over it offers nothing');
      assert.equal(
        JSON.parse(rowContext).session,
        named,
        'a session row names one session to the panel and another to the menu',
      );
      const heading = session.locator(':scope > .sessionrow > h2');
      assert.equal(await heading.count(), 1);
      assert.equal(await heading.getAttribute('id'), labelledBy);
      // The name button names the session and folds nothing, so it claims no turn list.
      const name = heading.locator(':scope > button.session:not([aria-expanded]):not([aria-controls])');
      assert.equal(await name.count(), 1);
      // The menu button sits beside the name button and opens the row's context menu.

      const menu = heading.locator(':scope > button.sessionmenu:not(.sessionlayout):not(.sessionpin)');
      assert.equal(await menu.count(), 1);
      assert.equal(await menu.getAttribute('aria-haspopup'), 'menu');
      const sessionTitle = await heading.locator('.session .name').textContent();
      const menuName = await menu.getAttribute('aria-label');
      assert.ok(sessionTitle, 'the session title is empty, so this measures nothing');
      assert.ok(
        menuName && menuName.endsWith(sessionTitle),
        `the menu button is named "${menuName}", which does not end with the session title "${sessionTitle}"`,
      );
    }

    assert.equal(
      await page.getByRole('article').count(),
      payload.cards.filter((card) => card.kind !== 'compaction').length,
    );
    assert.equal(
      await page.locator('article.turn > h3 > button.head').count(),
      await page.locator('article.turn button.head').count(),
    );
    assert.equal(await page.locator('article.turn > h3 > span.head.statichead').count(), 1);
    assert.equal(await page.locator('article.turn > h3 > div').count(), 0);
    const compaction = page.locator('section.compaction[aria-labelledby]');
    assert.equal(await compaction.count(), 1);
    assert.equal(await compaction.locator(':scope > h3 > button.head').count(), 1);

    const firstTurn = page.locator('article.turn.has-body').first();
    const firstHead = firstTurn.locator('button.head');
    const firstHeadline = firstTurn.locator('.headline');
    assert.equal(await firstHead.getAttribute('aria-expanded'), 'false');
    assert.equal(await firstHeadline.evaluate((node) => getComputedStyle(node).cursor), 'default');
    await firstHeadline.click();
    await page.evaluate(SETTLED);
    assert.equal(await firstHead.getAttribute('aria-expanded'), 'false');
    await firstHead.click();
    await page.evaluate(SETTLED);
    const sectionTitles = page.locator('article.turn .sec-title');
    assert.ok((await sectionTitles.count()) > 0);
    assert.equal(await sectionTitles.evaluateAll((nodes) => nodes.every((node) => node.closest('h4') !== null)), true);
    // Activity and You asked disclosures expose expanded state and controlled body IDs.

    assert.equal(
      await page
        .locator(
          'article.turn h4 > button[aria-expanded][aria-controls], ' +
            'article.turn h4 > .acthead > button.actword[aria-expanded][aria-controls]',
        )
        .count(),
      3,
    );
    assert.equal(await page.locator('button h1, button h2, button h3, button h4').count(), 0);
    assert.equal(
      await page.locator('[id]').evaluateAll((nodes) => {
        const ids = nodes.map((node) => node.id);
        return new Set(ids).size === ids.length;
      }),
      true,
    );
    assert.deepEqual(
      await page.locator('[aria-controls]').evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          const ids = (node.getAttribute('aria-controls') || '').trim().split(/\s+/).filter(Boolean);
          const missing = ids.filter((id) => document.querySelectorAll(`[id="${CSS.escape(id)}"]`).length !== 1);
          return ids.length > 0 && missing.length === 0
            ? []
            : [{ control: node.getAttribute('data-control'), missing }];
        }),
      ),
      [],
    );
    assert.equal(
      await page.locator('main#list').evaluate((list) => {
        const controls = Array.from(
          list.querySelectorAll(
            '.session, .sessionlabelact, .head:not(.livehead):not(.statichead), .statdetail, .result, .cliveoff, .cwaitingact',
          ),
        ).filter((node) => !node.closest('[hidden]')) as HTMLElement[];
        return controls.filter((node) => node.tabIndex === 0).length;
      }),
      1,
    );

    // Shift on a turn head opens every shown card, the compaction among them.
    await page
      .locator('section.sessionsection[data-session="s1"] article.turn button.head')
      .first()
      .click({ modifiers: ['Shift'] });
    await page.evaluate(SETTLED);
    assert.equal(await compaction.locator('button.head').getAttribute('aria-expanded'), 'true');
    assert.equal(await compaction.locator('.body').isHidden(), false);
  } finally {
    await browser.close();
  }
});

test('compaction summaries stay closed until the reader opens their source Markdown', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = compactionSummaryPayload() as Payload;
    await post(page, payload);

    const boundaries = page.locator('section.compaction');
    const manual = boundaries.nth(0);
    const automatic = boundaries.nth(1);
    const unreadable = boundaries.nth(2);
    for (const boundary of [manual, automatic]) {
      const head = boundary.locator(':scope > h3 > button.head');
      const controls = await head.getAttribute('aria-controls');
      assert.equal(await head.getAttribute('aria-expanded'), 'false');
      assert.ok(controls, 'a readable compaction has no controlled body');
      assert.equal(await page.locator(`[id=${JSON.stringify(controls)}]`).isHidden(), true);
    }
    assert.equal(await unreadable.locator(':scope > h3 > span.head.statichead').count(), 1);
    assert.equal(await unreadable.locator(':scope > h3 > [aria-expanded], :scope > h3 > [aria-controls]').count(), 0);

    const manualHead = manual.locator(':scope > h3 > button.head');
    await manualHead.click();
    await page.evaluate(SETTLED);
    assert.equal(await manualHead.getAttribute('aria-expanded'), 'true');
    assert.equal(await manual.locator('.body').isHidden(), false);
    assert.equal(await manual.getByRole('heading', { level: 4, name: 'What carried over' }).count(), 1);
    assert.equal(await manual.getByRole('heading', { level: 1, name: 'Delivery state' }).count(), 1);
    assert.equal(await manual.getByRole('link', { name: 'Read the turn card guide' }).count(), 1);
    assert.equal(await manual.locator('table').count(), 1);
    const commands = (await manual.locator('pre code').filter({ hasText: 'npm --prefix' }).textContent()) ?? '';
    assert.match(commands, /npm --prefix extension run build/);
    assert.match(commands, /npm test/);
    assert.match(
      await manual.locator('.summary').innerText(),
      /The next reader must retain these constraints while reviewing the full Markdown summary\./,
    );

    await post(page, structuredClone(payload));
    assert.equal(await manualHead.getAttribute('aria-expanded'), 'true', 'a render refresh closed the reader choice');
    await manualHead.click();
    await page.evaluate(SETTLED);
    await post(page, structuredClone(payload));
    assert.equal(
      await manualHead.getAttribute('aria-expanded'),
      'false',
      'a render refresh reopened the reader choice',
    );

    await page.setViewportSize({ width: 340, height: 900 });
    await manualHead.click();
    await page.evaluate(SETTLED);
    const narrow = await manual.evaluate((card) => {
      const body = card.querySelector('.body') as HTMLElement;
      const box = card.getBoundingClientRect();
      const bodyBox = body.getBoundingClientRect();
      return {
        cardRight: box.right,
        bodyLeft: bodyBox.left,
        bodyRight: bodyBox.right,
        documentWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      };
    });
    assert.ok(narrow.cardRight <= narrow.viewport + 1, 'the narrow compaction boundary leaves the panel');
    assert.ok(
      narrow.bodyLeft >= -1 && narrow.bodyRight <= narrow.viewport + 1,
      'the narrow summary body is offset outside the panel',
    );
    assert.ok(narrow.documentWidth <= narrow.viewport + 1, 'the narrow summary widens the page outside its code block');
  } finally {
    await browser.close();
  }
});

test('named stat and label surfaces keep semantic text separators', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.stats = structuredClone(payload.stats);
    // Session list figures come from stats keyed by session ID.

    const stats = [
      { kind: 'plain', metric: 'turns', label: '0 turns', compactLabel: '0 turns', detail: '' },
      { kind: 'plain', metric: 'context', label: 'next stat', compactLabel: 'next stat', detail: '' },
    ];
    payload.stats.s1 = stats;
    payload.cards[0].chips = stats;
    const row = payload.rail.find((candidate) => candidate.id === 's1')!;
    row.labelChips = ['first label', 'second label'];
    row.labelsMore = null;
    await post(page, payload);

    const surfaces = await page.evaluate(`(() => {
      const directText = (selector) => {
        const node = document.querySelector(selector);
        return node ? [...node.childNodes].map((child) => child.textContent).join('') : null;
      };
      return {
        turnStats: directText('#list .turn .chips'),
        sessionStats: directText('#list .sessionstats'),
        railStats: directText('[data-control="rail:s1"] .railstats'),
        railLabels: directText('[data-control="rail:s1"] .raillabels'),
        sessionLabels: directText('#list .sessionlabels'),
      };
    })()`);
    assert.deepEqual(surfaces, {
      turnStats: '0 turns next stat',
      sessionStats: '0 turns next stat',
      railStats: '0 turns next stat',
      railLabels: 'first label second label',
      sessionLabels: 'composer release 0.4 perf Labels',
    });
  } finally {
    await browser.close();
  }
});

test('a files figure that is a known floor draws no partial word on the turn card or the session heading', async (t) => {
  // StatChip reads detail through a mounted ref in a layout effect.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.stats = structuredClone(payload.stats);
    // The figure has no partial wording or detailList. The supplied filesFloor field must not add a visible partial mark.

    const floor = {
      kind: 'diff',
      metric: 'files',
      label: '2 files',
      name: '2 files, 4 lines added',
      added: 4,
      removed: 0,
      filesFloor: true,
      detail: '2 files: +4',
    };
    payload.stats.s1 = [floor];
    payload.cards[0].chips = [floor];
    const cardKey = payload.cards[0].key;
    await post(page, payload);

    // Read rendered partial marks rather than the fixture's supplied accessible name.

    const turnChip = `[data-key=${JSON.stringify(cardKey)}] .chips [data-metric="files"]`;
    const headingChip = 'section.sessionsection[data-session="s1"] .sessionstats [data-metric="files"]';
    const marks = (await page.evaluate(`(() => {
      const text = (selector) => {
        const node = document.querySelector(selector);
        return node ? node.textContent : null;
      };
      return {
        turnFigure: text(${JSON.stringify(turnChip)}),
        headingFigure: text(${JSON.stringify(headingChip)}),
        turnMark: text(${JSON.stringify(`${turnChip} .statpartial`)}),
        headingMark: text(${JSON.stringify(`${headingChip} .statpartial`)}),
      };
    })()`)) as {
      turnFigure: string | null;
      headingFigure: string | null;
      turnMark: string | null;
      headingMark: string | null;
    };
    // Both files figures must render before checking that their partial marks are absent.

    assert.ok(marks.turnFigure?.includes('2 files'), 'the turn card drew no files figure to check for the mark');
    assert.ok(
      marks.headingFigure?.includes('2 files'),
      'the session heading drew no files figure to check for the mark',
    );
    assert.deepEqual(
      [marks.turnMark, marks.headingMark],
      [null, null],
      'a floor figure drew the partial mark on the turn card or the session heading',
    );
  } finally {
    await browser.close();
  }
});

test('session heading labels filter the visible rail and keep the reader on a stable control', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.setContent(
      themed(
        pageHtml()
          .replace(
            'window.__posted = [];',
            'window.__posted = []; window.__timelineDraws = 0; window.__cardPrints = 0; window.__arcOnDraw = (owner) => { if (owner === "timeline") window.__timelineDraws++; };',
          )
          .replace(/([A-Za-z_$][\w$]*)\.cardPrint\(([^)]*)\)/g, '(window.__cardPrints++, $&)'),
      ),
    );
    const payload = twoSessionPayload();
    await post(page, payload);

    const line = page.locator('section.sessionsection[data-session="s1"] .sessionlabels');
    const chips = line.locator('button.sessionlabel');
    assert.deepEqual(await chips.allTextContents(), ['composer', 'release 0.4', 'perf']);
    assert.deepEqual(
      await chips.evaluateAll((nodes) =>
        nodes.map((node) => ({
          tabIndex: (node as HTMLElement).tabIndex,
          title: node.getAttribute('title'),
          hint: (node as HTMLElement).dataset.hint,
          detail: (node as HTMLElement).dataset.hintDetail,
          name: node.getAttribute('aria-label'),
        })),
      ),
      [
        {
          tabIndex: -1,
          title: null,
          hint: 'composer',
          detail: 'Show only the sessions with this label',
          name: 'Filter by label composer',
        },
        {
          tabIndex: -1,
          title: null,
          hint: 'release 0.4',
          detail: 'Show only the sessions with this label',
          name: 'Filter by label release 0.4',
        },
        {
          tabIndex: -1,
          title: null,
          hint: 'perf',
          detail: 'Show only the sessions with this label',
          name: 'Filter by label perf',
        },
      ],
    );

    const perf = chips.filter({ hasText: 'perf' });
    await perf.focus();
    await perf.evaluate((node) => {
      (window as Window & { __labelChip?: Element }).__labelChip = node;
    });
    const updated = structuredClone(payload);
    const s1 = updated.rail.find((row) => row.id === 's1')!;
    s1.labels = ['release 0.4', 'perf'];
    await post(page, railMessage(updated));
    assert.deepEqual(
      await page.evaluate(`(() => ({
      same: document.activeElement === window.__labelChip,
      text: document.activeElement?.textContent,
      tabIndex: document.activeElement?.tabIndex,
    }))()`),
      { same: true, text: 'perf', tabIndex: 0 },
    );

    s1.labels = ['release 0.4'];
    await post(page, railMessage(updated));
    assert.equal(await page.evaluate(`document.activeElement?.dataset.control`), 'sessionlabels:s1');

    await line.locator('button.sessionlabel').focus();
    await page.locator('#prompt').focus();
    const beforeRemoval = await page.evaluate('({ draws: window.__timelineDraws, prints: window.__cardPrints })');
    s1.labels = [];
    await post(page, railMessage(updated));
    assert.equal(await page.locator('#prompt').evaluate((node) => document.activeElement === node), true);
    assert.deepEqual(
      await page
        .locator('[data-roving][tabindex="0"]:not([hidden])')
        .evaluateAll((nodes) =>
          nodes.filter((node) => !node.closest('[hidden]')).map((node) => (node as HTMLElement).dataset.control),
        ),
      ['sessionlabels:s1'],
      'removing an unfocused label lost its heading keyboard stop',
    );
    assert.deepEqual(
      await page.evaluate('({ draws: window.__timelineDraws, prints: window.__cardPrints })'),
      beforeRemoval,
      'removing a heading label drew the timeline or traversed card fingerprints',
    );
    assert.equal(
      await page
        .locator('article.turn[data-session="s1"]')
        .first()
        .evaluate((node) => JSON.parse((node as HTMLElement).dataset.vscodeContext!).sessionLabeled),
      undefined,
    );
    s1.labels = ['release 0.4'];
    await post(page, railMessage(updated));
    assert.equal(
      await page
        .locator('article.turn[data-session="s1"]')
        .first()
        .evaluate((node) => JSON.parse((node as HTMLElement).dataset.vscodeContext!).sessionLabeled),
      true,
    );
    await line.locator('button.sessionlabel').focus();

    await page.setViewportSize({ width: 600, height: 700 });
    await page.waitForFunction(
      () => document.querySelector('section.sessionsection[data-session="s1"] .sessionlabel')?.tagName === 'SPAN',
    );
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await line.locator('.sessionlabel').evaluateAll((nodes) =>
        nodes.map((node) => ({
          tag: node.tagName,
          title: node.getAttribute('title'),
        })),
      ),
      [{ tag: 'SPAN', title: 'release 0.4' }],
    );
    assert.equal(await page.evaluate(`document.activeElement?.dataset.control`), 'sessionlabels:s1');

    await page.setViewportSize({ width: 1000, height: 700 });
    await page.evaluate(SETTLED);
    await line.locator('button.sessionlabel').focus();
    await page.locator('#prompt').focus();
    await page.setViewportSize({ width: 600, height: 700 });
    await page.waitForFunction(
      () => document.querySelector('section.sessionsection[data-session="s1"] .sessionlabel')?.tagName === 'SPAN',
    );
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('#prompt').evaluate((node) => document.activeElement === node), true);
    assert.deepEqual(
      await page
        .locator('[data-roving][tabindex="0"]')
        .evaluateAll((nodes) =>
          nodes.filter((node) => !node.closest('[hidden]')).map((node) => (node as HTMLElement).dataset.control),
        ),
      ['sessionlabels:s1'],
      'a responsive label removed the background heading keyboard stop',
    );
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.evaluate(SETTLED);
    await line.locator('button.sessionlabel').click();
    assert.deepEqual(
      await page.locator('.railfilter').evaluate((node: HTMLInputElement) => ({
        value: node.value,
        focused: document.activeElement === node,
        caret: node.selectionStart,
      })),
      { value: 'label:"release 0.4"', focused: true, caret: 19 },
    );
  } finally {
    await browser.close();
  }
});

test('keyed sessions and cards survive insertions, reorder, selection, and disclosure state', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 700, height: 260 });
    await page.setContent(pageHtml());
    const payload = twoSessionPayload();
    await post(page, payload);
    const firstKey = payload.cards[0].key;
    const secondSessionKey = payload.cards[payload.cards.length - 1].key;
    await page.evaluate(`
      window.__identity = {
        session: document.querySelector('section.sessionsection[data-session="s1"]'),
        card: [...document.querySelectorAll('[data-key]')].find((node) => node.dataset.key === ${JSON.stringify(firstKey)}),
        control: [...document.querySelectorAll('[data-control]')].find((node) => node.dataset.control === ${JSON.stringify(`card:${firstKey}`)}),
      };
    `);
    await page.locator(`[data-control=${JSON.stringify(`card:${firstKey}`)}]`).focus();
    await page
      .locator(`[data-control=${JSON.stringify(`card:${firstKey}`)}]`)
      .evaluate((node: HTMLElement) => node.click());
    const selectedText = await page.evaluate(`(() => {
      const text = window.__identity.card.querySelector('.summary');
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);

    const inserted = {
      ...payload.cards[0],
      key: 's1:background-insert',
      headline: 'A background insertion arrives ahead of the selected card.',
    };
    const readingKey = payload.cards[3].key;
    await page.locator(`[data-key=${JSON.stringify(readingKey)}]`).scrollIntoViewIfNeeded();
    const readingTop = await page
      .locator(`[data-key=${JSON.stringify(readingKey)}]`)
      .evaluate((node) => node.getBoundingClientRect().top);
    const reordered = {
      ...payload,
      cards: [payload.cards[payload.cards.length - 1], inserted, ...payload.cards.slice(0, -1)],
    } as Payload;
    await post(page, reordered);

    const state = await page.evaluate<{
      sameSession: boolean;
      sameCard: boolean;
      sameControl: boolean;
      firstSession?: string;
      expanded: string | null;
      selection?: string;
      keys: string[];
      activeControl?: string;
      tabStops: string[];
    }>(`(() => {
      const held = window.__identity;
      return {
        sameSession: held.session === document.querySelector('section.sessionsection[data-session="s1"]'),
        sameCard: held.card === [...document.querySelectorAll('[data-key]')].find((node) => node.dataset.key === ${JSON.stringify(firstKey)}),
        sameControl: held.control === [...document.querySelectorAll('[data-control]')].find((node) => node.dataset.control === ${JSON.stringify(`card:${firstKey}`)}),
        firstSession: document.querySelector('section.sessionsection')?.dataset.session,
        expanded: held.control.getAttribute('aria-expanded'),
        selection: window.getSelection()?.toString(),
        keys: [...document.querySelectorAll('.turn:not(.clive), .compaction')].map((node) => node.dataset.key),
        activeControl: document.activeElement?.dataset.control,
        tabStops: [...document.querySelectorAll('main#list .session, main#list .sessionlabelact, main#list .head:not(.livehead):not(.statichead), main#list .statdetail')]
          .filter((node) => !node.closest('[hidden]') && node.tabIndex === 0)
          .map((node) => node.dataset.control),
      };
    })()`);
    assert.deepEqual(state, {
      sameSession: true,
      sameCard: true,
      sameControl: true,
      firstSession: 's2',
      expanded: 'true',
      selection: selectedText,
      keys: reordered.cards.map((card) => card.key),
      activeControl: `card:${firstKey}`,
      tabStops: [`card:${firstKey}`],
    });
    const afterReadingTop = await page
      .locator(`[data-key=${JSON.stringify(readingKey)}]`)
      .evaluate((node) => node.getBoundingClientRect().top);
    assert.ok(Math.abs(afterReadingTop - readingTop) < 1);
    assert.equal(state.keys[0], secondSessionKey);
  } finally {
    await browser.close();
  }
});

test('a selected range across cards waits for a reorder to release it', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.cards = payload.cards.slice(0, 3);
    await post(page, payload);
    for (const card of payload.cards.slice(0, 2)) {
      await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    }
    const selected = await page.evaluate(`(() => {
      const cards = [...document.querySelectorAll('article.turn')];
      const start = cards[0].querySelector('.summary p').firstChild;
      const end = cards[1].querySelector('.summary p').firstChild;
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.textContent.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);
    const reordered = { ...payload, cards: [payload.cards[1], payload.cards[0], payload.cards[2]] } as Payload;
    await post(page, reordered);
    assert.equal(await page.evaluate(`getSelection().toString()`), selected);
    assert.deepEqual(
      await page.locator('article.turn').evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.key)),
      payload.cards.map((card) => card.key),
    );

    await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await page.locator('article.turn').evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.key)),
      reordered.cards.map((card) => card.key),
    );
  } finally {
    await browser.close();
  }
});

for (const gainsBody of [true, false]) {
  for (const held of [false, true]) {
    test(`the bulk turn press follows ${held ? 'deferred' : 'local'} Activity body ${gainsBody ? 'arrival' : 'removal'}`, async (t) => {
      const browser = await browserOrNone();
      if (!browser) {
        t.skip('Edge or Chrome is required');
        return;
      }
      const page = await browser.newPage();
      try {
        await page.setContent(themed(pageHtml()));
        const { payload, original, changed, peer } = interruptedActivityPayload();
        if (!gainsBody) payload.cards[0] = changed;
        await post(page, payload);
        const row = page.locator(`.sessionrow[data-session=${JSON.stringify(peer.sessionId)}]`);
        // Whether the session menu offers Expand every shown turn, which it does while some turn is shut.
        const offersExpand = async () =>
          (JSON.parse((await row.getAttribute('data-vscode-context')) ?? '{}') as { sessionTurnsShut?: boolean })
            .sessionTurnsShut === true;
        const newest = page.locator(`[data-key=${JSON.stringify(original.key)}]`);
        const older = page.locator(`[data-key=${JSON.stringify(peer.key)}]`);
        const shiftPress = () => older.locator('button.head').click({ modifiers: ['Shift'] });
        if (!gainsBody) await older.locator('button.head').click();
        assert.equal(await offersExpand(), true);
        if (held) {
          await newest.locator('.headline').evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            getSelection()!.removeAllRanges();
            getSelection()!.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
          });
        }
        await post(page, { type: 'activity', session: original.sessionId, card: gainsBody ? changed : original });
        if (held) {
          assert.equal(await offersExpand(), true, 'held Activity changed the session menu before publication');
          await page.evaluate(() => {
            getSelection()!.removeAllRanges();
            document.dispatchEvent(new Event('selectionchange'));
          });
          await page.evaluate(SETTLED);
        }
        assert.equal(
          await offersExpand(),
          gainsBody,
          'published Activity left stale body availability in the session menu',
        );
        const line = gainsBody
          ? keyText(CARD_ACTIONS.expandShownDetail, HOST)
          : keyText(CARD_ACTIONS.collapseShownDetail, HOST);
        assert.ok((await older.locator('button.head').getAttribute('data-hint-detail'))!.endsWith(line));
        if (gainsBody) {
          await shiftPress();
          assert.equal(
            await newest.locator('button.head').getAttribute('aria-expanded'),
            'true',
            'Shift on a turn head omitted the first Activity body',
          );
          assert.equal(await older.locator('button.head').getAttribute('aria-expanded'), 'true');
          assert.equal(await newest.locator('.body').isVisible(), true);
          assert.equal(await older.locator('.body').isVisible(), true);
          assert.equal(await offersExpand(), false);
          assert.ok(
            (await older.locator('button.head').getAttribute('data-hint-detail'))!.endsWith(
              keyText(CARD_ACTIONS.collapseShownDetail, HOST),
            ),
          );
        }
        await shiftPress();
        assert.equal(await older.locator('button.head').getAttribute('aria-expanded'), 'false');
        if (gainsBody) assert.equal(await newest.locator('button.head').getAttribute('aria-expanded'), 'false');
        assert.equal(await offersExpand(), true);
        assert.ok(
          (await older.locator('button.head').getAttribute('data-hint-detail'))!.endsWith(
            keyText(CARD_ACTIONS.expandShownDetail, HOST),
          ),
        );
      } finally {
        await browser.close();
      }
    });
  }
}

test('a full render removes locally published Activity when the original card returns', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    payload.cards = [payload.cards[0]];
    const original = structuredClone(payload);
    const card = payload.cards[0];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    await post(page, original);
    const changed = {
      ...card,
      headline: 'Locally published response.',
      summaryHtml: '<p>Locally published response.</p>',
    };
    await post(page, { type: 'activity', session: card.sessionId, card: changed });
    assert.equal(await page.locator('article.turn .summary').first().textContent(), 'Locally published response.');
    await post(page, original);
    assert.equal(
      await page.locator('article.turn .headline').textContent(),
      card.headline,
      'full render retained the local Activity headline',
    );
    assert.equal(
      await page.locator('article.turn .summary').first().innerHTML(),
      card.summaryHtml,
      'full render retained the local Activity response',
    );
  } finally {
    await browser.close();
  }
});

for (const hold of ['selection', 'comment press', 'comment edit']) {
  test(`a full render preserves locally published content during ${hold}`, async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('Edge or Chrome is required');
      return;
    }
    const page = await browser.newPage();
    try {
      await page.setContent(
        themed(pageHtml())
          .replace('window.__posted = [];', 'window.__posted = []; window.__localCardDraws = 0;')
          .replace(/([A-Za-z_$][\w$]*)\.beforeCardDraw\(([^)]*)\)/g, '(window.__localCardDraws++, $&)'),
      );
      const payload = renderPayload() as Payload;
      payload.cards = [payload.cards[0]];
      const card = payload.cards[0];
      payload.comments = [
        {
          id: 'local-comment',
          sessionId: card.sessionId,
          turnKey: card.key,
          part: 'summary',
          quote: 'Missing quoted words.',
          note: 'Keep this comment open.',
          headline: card.headline,
          sessionTitle: card.sessionTitle || '',
          turnAt: card.startedAt || 1,
          at: 2,
        },
      ];
      await post(page, payload);
      await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
      const changed = {
        ...card,
        headline: 'Locally published response.',
        summaryHtml: '<p>Locally published response.</p>',
      };
      await post(page, { type: 'activity', session: card.sessionId, card: changed });
      const draws = await page.evaluate('window.__localCardDraws');
      await page.evaluate(`window.__localSummary = document.querySelector('article.turn .summary')`);
      if (hold === 'selection') {
        await page.evaluate(
          `(() => { const range = document.createRange(); range.selectNodeContents(window.__localSummary.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(range); document.dispatchEvent(new Event('selectionchange')); })()`,
        );
      } else {
        await page.locator('.offlinemark').click();
        if (hold === 'comment edit') {
          await page.locator('.markfloat [data-control="noteedit:local-comment"]').click();
          await page.locator('.markfloat .notearea').fill('Unsaved comment words.');
        } else {
          await page.locator('.markfloat .noteact').first().dispatchEvent('mousedown', { button: 0, buttons: 1 });
        }
        await page.evaluate(
          `window.__localList = document.querySelector('.markfloat'); window.__localEditor = document.querySelector('.markfloat .notearea')`,
        );
      }
      await post(page, { ...payload, cards: [changed] });
      assert.equal(
        await page.evaluate('window.__localCardDraws'),
        draws,
        'same-content full render redrew held locally published content',
      );
      assert.equal(
        await page.evaluate(`document.querySelector('article.turn .summary') === window.__localSummary`),
        true,
        'same-content full render rewrote held locally published content',
      );
      if (hold === 'selection') {
        assert.equal(await page.evaluate('getSelection().toString()'), 'Locally published response.');
      } else {
        assert.equal(
          await page.locator('.markfloat').isVisible(),
          true,
          'same-content full render closed the held comment list',
        );
        if (hold === 'comment edit') {
          assert.equal(
            await page.evaluate(`document.querySelector('.markfloat .notearea') === window.__localEditor`),
            true,
          );
          assert.equal(await page.locator('.markfloat .notearea').inputValue(), 'Unsaved comment words.');
        }
      }
    } finally {
      await browser.close();
    }
  });
}

test('one Activity list updates two sessions while preserving focus and selected text', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(
      themed(
        pageHtml().replace(
          'window.__posted = [];',
          'window.__posted = []; window.__timelineDraws = 0; window.__arcOnDraw = (owner) => { if (owner === "timeline") window.__timelineDraws++; };',
        ),
      ),
    );
    const payload = twoSessionPayload();
    await post(page, payload);
    const first = payload.cards[0];
    const second = payload.cards.at(-1)!;
    const control = page.locator(`[data-control=${JSON.stringify(`card:${payload.cards[1].key}`)}]`);
    await control.click();
    const selected = await page.evaluate(`(() => {
      window.__batchFocus = document.activeElement;
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('[data-key="${payload.cards[1].key}"] .summary p'));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return getSelection().toString();
    })()`);
    const before = await page.evaluate<number>('window.__timelineDraws');
    const cards = [
      { ...first, headline: 'The first dispatched cost settled.' },
      { ...second, headline: 'The second dispatched cost settled.' },
    ];
    await post(page, { type: 'activity', cards });
    for (const card of cards) {
      assert.equal(await page.locator(`[data-key=${JSON.stringify(card.key)}] .headline`).textContent(), card.headline);
    }
    assert.equal(await page.evaluate('window.__timelineDraws'), before + 1);
    assert.equal(await page.evaluate('document.activeElement === window.__batchFocus'), true);
    assert.equal(await page.evaluate('getSelection().toString()'), selected);
  } finally {
    await browser.close();
  }
});

test('a settled Activity batch survives release of an older single-card update', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  try {
    for (const theme of ['dark', 'light'] as const) {
      const page = await browser.newPage();
      await page.setContent(themed(pageHtml(), theme));
      const payload = renderPayload() as Payload;
      const card = payload.cards[0];
      payload.cards = [card];
      await post(page, payload);
      await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
      await page.evaluate(`(() => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector('article.turn .summary p'));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      })()`);
      const withCost = (label: string) => {
        const updated = structuredClone(card);
        const cost = (updated.chips as Array<Record<string, unknown>>).find((chip) => chip.metric === 'cost')!;
        cost.label = label;
        return updated;
      };
      await post(page, { type: 'activity', session: card.sessionId, card: withCost('$12.34+') });
      await page.evaluate(`(() => {
        window.__blockSelectionChange = (event) => event.stopImmediatePropagation();
        document.addEventListener('selectionchange', window.__blockSelectionChange, true);
        getSelection().removeAllRanges();
      })()`);
      await post(page, { type: 'activity', cards: [withCost('$56.78')] });
      const cost = page.locator('article.turn button.statchip[data-metric="cost"]');
      assert.equal(await cost.textContent(), '$56.78');
      await page.evaluate(`(() => {
        document.removeEventListener('selectionchange', window.__blockSelectionChange, true);
        document.dispatchEvent(new Event('selectionchange'));
      })()`);
      await page.waitForFunction(() => getSelection()?.isCollapsed);
      assert.equal(await cost.textContent(), '$56.78', `${theme}: release restored an older cost`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('Activity updates an unheld running card while another card waits for a full render', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    payload.cards = [payload.cards[0]];
    const first = payload.cards[0];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${first.key}`)}]`).click();
    const selected = await page.evaluate(
      `(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('article.turn .summary p')); getSelection().removeAllRanges(); getSelection().addRange(range); document.dispatchEvent(new Event('selectionchange')); return getSelection().toString(); })()`,
    );
    const second = { ...first, key: 's1:unheld-running', status: 'running', headline: 'New running card.' };
    const newest = { ...payload, cards: [{ ...first, headline: 'First card after release.' }, second] };
    await post(page, newest);
    const updated = { ...second, headline: 'Running Activity during another card hold.' };
    await post(page, { type: 'activity', session: second.sessionId, card: updated });
    assert.equal(
      await page.locator('[data-key="s1:unheld-running"] .headline').textContent(),
      updated.headline,
      'another card retry blocked running Activity',
    );
    assert.equal(await page.locator(`[data-key=${JSON.stringify(first.key)}] .headline`).textContent(), first.headline);
    assert.equal(await page.evaluate('getSelection().toString()'), selected);
    await page.evaluate(`getSelection().removeAllRanges(); document.dispatchEvent(new Event('selectionchange'))`);
    await page.evaluate(SETTLED);
    assert.equal(
      await page.locator(`[data-key=${JSON.stringify(first.key)}] .headline`).textContent(),
      newest.cards[0].headline,
    );
    assert.equal(await page.locator('[data-key="s1:unheld-running"] .headline').textContent(), updated.headline);
  } finally {
    await browser.close();
  }
});

for (const laterActivity of [false, true]) {
  test(`a deferred full render preserves Activity order ${laterActivity ? 'after' : 'before'} replacement`, async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('Edge or Chrome is required');
      return;
    }
    const page = await browser.newPage();
    try {
      await page.setContent(pageHtml());
      const payload = renderPayload() as Payload;
      payload.cards = payload.cards.slice(0, 3);
      await post(page, payload);
      for (const card of payload.cards.slice(0, 2)) {
        await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
      }
      const selected = await page.evaluate(`(() => {
      const cards = [...document.querySelectorAll('article.turn')];
      const start = cards[0].querySelector('.summary p').firstChild;
      const end = cards[1].querySelector('.summary p').firstChild;
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.textContent.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return selection.toString();
    })()`);

      const queuedActivity = {
        ...payload.cards[1],
        headline: 'Queued activity headline.',
      };
      await post(page, {
        type: 'activity',
        session: queuedActivity.sessionId,
        card: queuedActivity,
      });
      const newest = {
        ...payload,
        cards: [payload.cards[0], { ...payload.cards[1], headline: 'Newest full-render headline.' }],
      } as Payload;
      await post(page, newest);
      if (laterActivity) {
        await post(page, {
          type: 'activity',
          session: queuedActivity.sessionId,
          card: { ...newest.cards[1], headline: 'Newest Activity headline.' },
        });
      }
      assert.deepEqual(
        await page
          .locator('article.turn')
          .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.key)),
        payload.cards.map((card) => card.key),
      );
      assert.equal(await page.evaluate(`getSelection().toString()`), selected);

      await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page
          .locator('article.turn')
          .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.key)),
        newest.cards.map((card) => card.key),
      );
      assert.equal(
        await page.locator(`[data-key=${JSON.stringify(payload.cards[1].key)}] .headline`).textContent(),
        laterActivity ? 'Newest Activity headline.' : 'Newest full-render headline.',
      );
    } finally {
      await browser.close();
    }
  });
}

test('a range from a session heading waits for its session to move', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = twoSessionPayload();
    await post(page, payload);
    const first = payload.cards[0];
    await page.locator(`[data-control=${JSON.stringify(`card:${first.key}`)}]`).click();
    const selected = await page.evaluate(`(() => {
      const session = document.querySelector('section.sessionsection[data-session="s1"]');
      const start = session.querySelector('.session .name').firstChild;
      const end = session.querySelector('.summary p').firstChild;
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.textContent.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);
    const reordered = {
      ...payload,
      cards: [payload.cards[payload.cards.length - 1], ...payload.cards.slice(0, -1)],
    } as Payload;
    await post(page, reordered);
    assert.equal(await page.evaluate(`getSelection().toString()`), selected);
    assert.equal(await page.locator('section.sessionsection').first().getAttribute('data-session'), 's1');

    await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('section.sessionsection').first().getAttribute('data-session'), 's2');
  } finally {
    await browser.close();
  }
});

test('a visible reading anchor and the active-item fallback survive list changes', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 700, height: 500 });
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.cards = payload.cards.slice(0, 12);
    await post(page, payload);
    const anchorKey = payload.cards[6].key;
    await page.locator(`[data-key=${JSON.stringify(anchorKey)}]`).scrollIntoViewIfNeeded();
    const beforeTop = await page
      .locator(`[data-key=${JSON.stringify(anchorKey)}]`)
      .evaluate((node) => node.getBoundingClientRect().top);
    const inserted = {
      ...payload.cards[0],
      key: 's1:reading-anchor-insert',
      headline: 'Inserted above the visible reading anchor.',
    };
    await post(page, { ...payload, cards: [inserted, ...payload.cards] });
    const afterTop = await page
      .locator(`[data-key=${JSON.stringify(anchorKey)}]`)
      .evaluate((node) => node.getBoundingClientRect().top);
    assert.ok(Math.abs(afterTop - beforeTop) < 1);

    // The reader is far down an open run when a draw closes it, which leaves the whole card above the view.
    const steps = Array.from({ length: 40 }, (_, n) => ({
      kind: 'step',
      id: `step:${n}`,
      line: `Step ${n}`,
      since: null,
    }));
    const withRun = (inFlight: boolean) => {
      const run = {
        kind: 'run',
        id: 'run:1',
        count: 40,
        line: '40 tool calls',
        label: '40 tool calls',
        inFlight,
        steps,
      };
      const cards = payload.cards.map((card, n) => (n === 6 ? { ...card, status: 'running', activity: [run] } : card));
      return { ...payload, cards };
    };
    await page.evaluate(() => (document.body.style.paddingBottom = '100vh'));
    await post(page, withRun(true));
    await openCard(page, anchorKey);
    await readLine(page, 'Step 35');
    const readAt = await pageOffset(page);
    await post(page, withRun(false));
    assert.equal(await page.getByText('Step 35', { exact: true }).isVisible(), false);
    const closedAt = await pageOffset(page);
    assert.ok(Math.abs(closedAt - readAt) < 1, `the closed run moved the page from ${readAt} to ${closedAt}`);
    await page.evaluate(() => (document.body.style.paddingBottom = ''));

    const removed = payload.cards[4];
    const expected = payload.cards[5];
    const compaction = {
      ...removed,
      key: 's1:removal-compaction',
      kind: 'compaction',
      headline: 'A compaction between the removed turn and its next surviving turn.',
    };
    const removalCards = [...payload.cards.slice(0, 5), compaction, ...payload.cards.slice(5)];
    await post(page, { ...payload, cards: removalCards });
    await page.locator(`[data-control=${JSON.stringify(`card:${removed.key}`)}]`).focus();
    let surviving = removalCards.filter((card) => card.key !== removed.key);
    await post(page, { ...payload, cards: surviving });
    assert.deepEqual(
      await page.evaluate(`({
      control: document.activeElement?.dataset.control,
      tabIndex: document.activeElement?.tabIndex,
    })`),
      { control: `card:${expected.key}`, tabIndex: 0 },
    );

    const last = [...surviving].reverse().find((card) => card.kind !== 'compaction')!;
    const previous = surviving
      .slice(0, surviving.indexOf(last))
      .reverse()
      .find((card) => card.kind !== 'compaction')!;
    await page.locator(`[data-control=${JSON.stringify(`card:${last.key}`)}]`).focus();
    surviving = surviving.filter((card) => card.key !== last.key);
    await post(page, { ...payload, cards: surviving });
    assert.deepEqual(
      await page.evaluate(`({
      control: document.activeElement?.dataset.control,
      tabIndex: document.activeElement?.tabIndex,
    })`),
      { control: `card:${previous.key}`, tabIndex: 0 },
    );

    await page.locator(`[data-control=${JSON.stringify(`card:${previous.key}`)}]`).focus();
    await post(page, {
      ...payload,
      cards: [],
      sessions: [],
      stats: {},
      showing: null,
      usage: { ...payload.usage, composer: null },
    });
    assert.deepEqual(
      await page.evaluate(`(() => {
      const active = document.activeElement;
      const controls = [...document.querySelector('#list').querySelectorAll('.session, .sessionlabelact, .head:not(.livehead):not(.statichead), .statdetail, .result, .cliveoff, .cwaitingact')]
        .filter((node) => !node.closest('[hidden]'));
      return {
        connected: active?.isConnected,
        body: active === document.body,
        tabIndex: active?.tabIndex,
        tabStops: controls.filter((node) => node.tabIndex === 0).length,
      };
    })()`),
      { connected: true, body: false, tabIndex: 0, tabStops: 0 },
    );
  } finally {
    await browser.close();
  }
});

test('removing the last turn never hands focus to a compaction', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const turn = payload.cards[0];
    const compaction = { ...turn, key: 's1:only-compaction', kind: 'compaction' };
    await post(page, { ...payload, cards: [turn, compaction] });
    await page.locator(`[data-control=${JSON.stringify(`card:${turn.key}`)}]`).focus();
    await post(page, { ...payload, cards: [compaction] });
    assert.equal(await page.evaluate(`document.activeElement?.closest('.compaction') !== null`), false);
  } finally {
    await browser.close();
  }
});

test('a bodyless survivor does not block focus from reaching the next disclosure', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const removed = payload.cards[0];
    const bodyless = bodylessCard(payload.cards[1], 's1:bodyless-survivor');
    const expected = payload.cards[2];
    await post(page, { ...payload, cards: [removed, bodyless, expected] });
    await page.locator(`[data-control=${JSON.stringify(`card:${removed.key}`)}]`).focus();
    await post(page, { ...payload, cards: [bodyless, expected] });
    assert.equal(await page.evaluate(`document.activeElement?.dataset.control`), `card:${expected.key}`);
  } finally {
    await browser.close();
  }
});

test('an unchanged background render keeps focus on the older-history control', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.olderHistory = {
      kind: 'load',
      label: 'Load older turns',
      name: 'Load older turns. 40 turns loaded now.',
      token: 'older-test',
      session: 's1',
      auto: false,
    };
    await post(page, payload);
    await page.locator('[data-control="olderHistory"]').focus();
    await page.evaluate(`window.__olderNode = document.querySelector('[data-control="olderHistory"]')`);
    await post(page, structuredClone(payload));
    assert.deepEqual(
      await page.evaluate(`({
      control: document.activeElement?.dataset.control,
      text: document.activeElement?.textContent,
    })`),
      { control: 'olderHistory', text: 'Load older turns' },
    );
    assert.equal(
      await page.evaluate(`window.__olderNode === document.querySelector('[data-control="olderHistory"]')`),
      true,
    );
    for (const width of [600, 1000]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(SETTLED);
      assert.equal(
        await page.evaluate(`window.__olderNode === document.querySelector('[data-control="olderHistory"]')`),
        true,
        'a visibility change replaced unchanged history controls',
      );
      assert.equal(await page.evaluate(`document.activeElement === window.__olderNode`), true);
    }
    const changed = structuredClone(payload);
    changed.olderHistory = {
      ...payload.olderHistory!,
      name: 'Load another session history',
      token: 'changed-token',
      session: 's2',
    };
    await post(page, changed);
    const older = page.locator('[data-control="olderHistory"]');
    assert.equal(await older.getAttribute('aria-label'), 'Load another session history');
    await older.click();
    assert.deepEqual(await page.evaluate(`window.__posted.filter(message => message.type === 'loadOlder')`), [
      { type: 'loadOlder', session: 's2', token: 'changed-token' },
    ]);
    await older.focus();
    await post(page, { ...changed, olderHistory: null });
    assert.equal(
      await page.evaluate(
        `document.activeElement.isConnected && document.activeElement !== document.body && !document.activeElement.closest('[hidden]')`,
      ),
      true,
    );
    await post(page, payload);
    await page.locator('[data-control="olderHistory"]').focus();
    const updated = structuredClone(payload.cards[0]);
    updated.headline = 'Activity refreshed this keyed card.';
    await post(page, { type: 'activity', session: updated.sessionId, card: updated });
    assert.deepEqual(
      await page.evaluate(`(() => ({
      focused: document.activeElement?.dataset.control,
      rovingStops: [...document.querySelector('#list').querySelectorAll('.session, .sessionlabelact, .head:not(.livehead):not(.statichead), .statdetail, .result, .cliveoff, .cwaitingact')]
        .filter((node) => !node.closest('[hidden]') && node.tabIndex === 0).length,
    }))()`),
      { focused: 'olderHistory', rovingStops: 1 },
    );
  } finally {
    await browser.close();
  }
});

test('a folded card draws inline markdown in its headline, and a plain update drops it', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    await post(page, payload);
    const key = payload.cards[0].key;
    const headline = page.locator(`[data-key=${JSON.stringify(key)}] .headline`);

    const withMarkup = {
      ...structuredClone(payload.cards[0]),
      headline: 'Ran npm test and all pass.',
      headlineHtml: 'Ran <code>npm test</code> and <strong>all</strong> pass.',
    };
    await post(page, { type: 'activity', session: withMarkup.sessionId, card: withMarkup });
    assert.equal(await headline.locator('code').count(), 1);
    assert.doesNotMatch((await headline.textContent()) ?? '', /`/);
    assert.equal((await headline.textContent())?.trim(), 'Ran npm test and all pass.');

    const plain = { ...withMarkup, headline: 'Ran npm test, no markup this time.', headlineHtml: undefined };
    await post(page, { type: 'activity', session: plain.sessionId, card: plain });
    assert.equal(await headline.locator('code').count(), 0);
    assert.equal((await headline.textContent())?.trim(), 'Ran npm test, no markup this time.');

    await post(page, { type: 'activity', session: withMarkup.sessionId, card: withMarkup });
    assert.equal(await headline.locator('code').count(), 1);
    assert.equal((await headline.textContent())?.trim(), 'Ran npm test and all pass.');
  } finally {
    await browser.close();
  }
});

test('the session menu entries open and close every shown turn and follow each read change', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    await post(page, payload);
    const session = page.locator('section.sessionsection').first();
    const id = (await session.getAttribute('data-session'))!;
    const row = session.locator('.sessionrow');
    const offers = async () => {
      const context = JSON.parse((await row.getAttribute('data-vscode-context')) ?? '{}') as Record<string, unknown>;
      return { expand: context.sessionTurnsShut === true, collapse: context.sessionTurnsOpen === true };
    };
    const lastHead = session.locator('article.turn button.head').last();
    assert.deepEqual(
      await offers(),
      { expand: true, collapse: false },
      'the menu offers a collapse with every turn shut',
    );

    // Expand every shown turn arrives from the native menu as a host message.
    await post(page, { type: 'setSessionTurnsOpen', session: id, open: true });
    await page.evaluate(SETTLED);
    const bodies = await session.locator('article.turn.has-body').count();
    assert.ok(bodies > 1, `the session drew ${bodies} turns with a body, so this measures nothing`);
    assert.equal(await session.locator('article.turn.has-body.is-open').count(), bodies, 'Expand left a turn shut');
    assert.equal(
      await session.locator('article.turn.has-body.is-open:not(.running)').count(),
      await session.locator('article.turn.has-body.is-open.is-read:not(.running)').count(),
      'Expand opened turns without marking them read',
    );
    assert.deepEqual(
      await offers(),
      { expand: false, collapse: true },
      'the menu still offers Expand with every turn open',
    );
    assert.ok(
      (await lastHead.getAttribute('data-hint-detail'))!.endsWith(keyText(CARD_ACTIONS.collapseShownDetail, HOST)),
    );

    // Marking one open turn unread closes it, so the menu offers Expand again and the Shift line says so.
    const key = await session.locator('article.turn.is-open.is-read').first().getAttribute('data-key');
    assert.ok(key);
    await post(page, { type: 'setRead', key, read: false });
    await page.evaluate(SETTLED);
    assert.deepEqual(await offers(), { expand: true, collapse: true });
    assert.ok(
      (await lastHead.getAttribute('data-hint-detail'))!.endsWith(keyText(CARD_ACTIONS.expandShownDetail, HOST)),
      'a turn head still offers to collapse every turn after one of them closed',
    );

    // Collapse every shown turn closes the rest.
    await post(page, { type: 'setSessionTurnsOpen', session: id, open: false });
    await page.evaluate(SETTLED);
    assert.equal(await session.locator('article.turn.is-open').count(), 0, 'Collapse left a turn open');
    assert.deepEqual(
      await offers(),
      { expand: true, collapse: false },
      'the menu offers Collapse with every turn shut',
    );
  } finally {
    await browser.close();
  }
});

// A session named by a long first prompt, with a path, slash commands and a closing parenthesis.
const LONG_NAME =
  'C:/Work/Example/Workspace/guide/site/manual/tests/keyboard/session-list.md /review the keyboard navigation examples, ' +
  'check the examples for Windows and Linux before running /test. Use sample session 12345678-1234-4abc-8abc-123456789abc ' +
  '/summarize the completed checks and list the cases that need another pass (urgent)';

test('starting worktree links stay passive in hints and activate exact pinned destinations through updates', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const path = 'C:/Trees/é space#L10';
    payload.sessions[0].fullLabel = 'Name '.repeat(820);
    payload.sessions[0].startWorktree = { name: 'é space#L10', path };
    await post(page, payload);
    const heading = page.locator('#list button.session').first();
    const pop = page.locator('#chippop');
    await heading.focus();
    await page.locator('#hintpop').waitFor({ state: 'visible' });
    assert.match((await page.locator('#hintpop .hintdetail').textContent())!, /Started in é space#L10/);
    assert.equal(await page.locator('#hintpop a').count(), 0);
    await page.keyboard.press('Enter');
    await pop.waitFor({ state: 'visible' });
    const link = pop.locator('a.sessionworktreelink');
    assert.equal(await pop.getAttribute('role'), 'dialog');
    assert.equal(await pop.locator('.sessionworktreedestination').textContent(), path);
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.classList.contains('sessionworktreelink'));
    await page.waitForFunction(() => document.querySelector<HTMLElement>('#chippop')!.scrollTop > 0);
    await page.evaluate('window.__posted.length = 0');
    await page.keyboard.press('Enter');
    await link.click();
    // Keep the pointer clear of controls exposed when the popover shrinks.
    await page.mouse.move(0, 0);
    assert.deepEqual(await page.evaluate('window.__posted.filter(m => m.type === "openDirectory")'), [
      { type: 'openDirectory', path },
      { type: 'openDirectory', path },
    ]);
    payload.sessions[0].fullLabel = 'Renamed session';
    await post(page, payload);
    assert.equal(await link.evaluate((node) => node === document.activeElement), true);
    assert.equal(await pop.locator('.chippopname').textContent(), 'Renamed session');
    await page.evaluate(() => {
      const node = document.querySelector('.sessionworktreedestination')!;
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    assert.equal(await page.evaluate(() => getSelection()!.toString()), path);
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await link.focus();
    delete payload.sessions[0].startWorktree;
    await post(page, payload);
    assert.equal(await pop.locator('.sessionworktree').count(), 0);
    assert.equal(await pop.evaluate((node) => node.contains(document.activeElement)), true);
    await page.locator('#hintpop').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'hidden' });
    assert.equal(await heading.evaluate((node) => node === document.activeElement), true);
    await post(page, payload);
    await heading.click();
    await pop.waitFor({ state: 'visible' });
    assert.equal(await pop.locator('.sessionworktree').count(), 0);
    await page.locator('#prompt').click();
    await pop.waitFor({ state: 'hidden' });
  } finally {
    await browser.close();
  }
});

test('a press on the session heading pins its whole name open, and the chip close rules shut it', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.sessions[0].fullLabel = LONG_NAME;
    await post(page, payload);
    const heading = page.locator('#list button.session').first();
    const pop = page.locator('#chippop');
    const hint = page.locator('#hintpop');

    // Focus shows the name hint, drawn as prose: the parenthesis stays in the name and the path breaks at its slashes.
    await heading.focus();
    await page.waitForFunction(() => !document.querySelector<HTMLElement>('#hintpop')!.hidden);
    assert.equal(await hint.getAttribute('class').then((name) => /\bhintprose\b/.test(name ?? '')), true);
    assert.equal(await hint.locator('.hintkey').count(), 0, 'the hint drew "(urgent)" as a shortcut key');
    assert.ok(((await hint.locator('.hinttitle').textContent()) ?? '').endsWith('(urgent)'));
    assert.ok(
      (await hint.locator('.hinttitle wbr').count()) > 5,
      'the hint gave the path no break between its folders',
    );
    assert.equal(await pop.isHidden(), true, 'focus opened the figure popover on the heading');

    // Enter pins the whole name. The hint closes so it does not cover the pinned box.
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#chippop')?.classList.contains('pinned') === true);
    assert.equal(await pop.isHidden(), false);
    assert.ok(((await pop.textContent()) ?? '').includes(LONG_NAME), 'the pinned box does not hold the whole name');
    assert.ok(
      (await pop.locator('.chippopname wbr').count()) > 5,
      'the pinned name gave the path no break between its folders',
    );
    assert.equal(await heading.getAttribute('aria-pressed'), 'true');
    assert.equal(await hint.isHidden(), true, 'the name hint stays open over the pinned box');
    assert.equal(await page.locator('#list article.turn.is-open').count(), 0, 'the heading press opened turns');

    // Escape closes it and focus returns to the heading.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('#chippop')!.hidden);
    assert.equal(await heading.getAttribute('aria-pressed'), 'false');
    assert.equal(await heading.evaluate((node) => node === document.activeElement), true, 'focus left the heading');

    // A second press closes it, and a press elsewhere closes it too.
    await heading.click();
    await page.waitForFunction(() => document.querySelector('#chippop')?.classList.contains('pinned') === true);
    await heading.click();
    await page.waitForFunction(() => document.querySelector<HTMLElement>('#chippop')!.hidden);
    await heading.click();
    await page.waitForFunction(() => document.querySelector('#chippop')?.classList.contains('pinned') === true);
    await page.locator('#list article.turn .headline').first().click();
    await page.waitForFunction(() => document.querySelector<HTMLElement>('#chippop')!.hidden);
    assert.equal(await heading.getAttribute('aria-pressed'), 'false');
  } finally {
    await browser.close();
  }
});

test('the keyboard reaches the end of a pinned 4,094-character name after the shared box drew Context detail', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const name = LONG_NAME.repeat(Math.ceil(4094 / LONG_NAME.length)).slice(0, 4094);
    payload.sessions[0].fullLabel = name;
    await post(page, payload);
    const heading = page.locator('#list button.session').first();
    const pop = page.locator('#chippop');
    // The Context detail leaves the shared box focusable only by script, outside the Tab order.
    await pop.evaluate((node) => {
      node.tabIndex = -1;
    });
    // The prompt box follows the timeline in the panel, so the box at the end of the body is never the next Tab stop.
    await page.evaluate(() => {
      const after = document.createElement('button');
      after.textContent = 'After the timeline';
      document.querySelector('#list')!.after(after);
    });

    await heading.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#chippop')?.classList.contains('pinned') === true);
    assert.equal(await pop.locator('.chippopname').textContent(), name, 'the pinned box does not hold the whole name');
    assert.ok(
      await pop.evaluate((node) => node.scrollHeight > node.clientHeight),
      'the pinned name fits in the box, so this measures no scrolling',
    );

    // Tab enters the box. Down scrolls it a step, and End scrolls it to the end of the name.
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.id === 'chippop');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('#chippop')!.scrollTop > 0);
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const node = document.querySelector<HTMLElement>('#chippop')!;
      return node.scrollTop > 0 && node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
    });

    // Tab leaves the box for the next control, and the box closes.
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('#chippop')!.hidden);
    assert.equal(
      await page.evaluate(() => document.activeElement !== document.body),
      true,
      'Tab from the pinned name dropped focus',
    );
  } finally {
    await browser.close();
  }
});

test('Shift with Space or Enter on a turn head opens or closes every shown turn, whichever key lifts first', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    await post(page, renderPayload());
    const session = page.locator('section.sessionsection').first();
    const bodies = await session.locator('article.turn.has-body').count();
    assert.ok(bodies > 1, `the session drew ${bodies} turns with a body, so this measures nothing`);
    const open = () => session.locator('article.turn.has-body.is-open').count();
    const head = session.locator('article.turn.has-body button.head').last();
    await head.focus();

    await page.keyboard.down('Shift');
    await page.keyboard.press('Space');
    await page.keyboard.up('Shift');
    await page.waitForFunction(
      (count) => document.querySelectorAll('article.turn.has-body.is-open').length === count,
      bodies,
    );

    await page.keyboard.press('Shift+Enter');
    await page.waitForFunction(() => document.querySelectorAll('article.turn.has-body.is-open').length === 0);

    // Shift lifts before Space. The Space keyup still belongs to the Shift press and toggles no single turn.
    await page.keyboard.down('Shift');
    await page.keyboard.down('Space');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Space');
    await page.evaluate(SETTLED);
    assert.equal(await open(), bodies, 'the Space keyup after Shift lifted toggled the focused turn again');

    // A plain Space still toggles the focused turn alone.
    await page.keyboard.press('Space');
    await page.waitForFunction(
      (count) => document.querySelectorAll('article.turn.has-body.is-open').length === count - 1,
      bodies,
    );
    assert.equal(await head.getAttribute('aria-expanded'), 'false');
  } finally {
    await browser.close();
  }
});

test('a session with no last activity time gives its name hint and its pinned name no detail line', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.sessions[0].fullLabel = 'Greeting and location inquiry';
    payload.sessions[0].when = '';
    await post(page, payload);
    const heading = page.locator('#list button.session').first();
    assert.equal(await heading.getAttribute('data-hint-detail'), null);
    await heading.focus();
    await page.waitForFunction(() => !document.querySelector<HTMLElement>('#hintpop')!.hidden);
    assert.equal(
      await page.locator('#hintpop .hintdetail').isHidden(),
      true,
      'the name hint drew an empty detail line',
    );
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#chippop')?.classList.contains('pinned') === true);
    assert.deepEqual(
      await page.locator('#chippop .chippopline').allTextContents(),
      ['Greeting and location inquiry'],
      'the pinned name drew a detail line with no time in it',
    );
  } finally {
    await browser.close();
  }
});

test('the session heading puts cost before turns and names how many turns are drawn', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    // The fixture counts eight turns while this render draws three.

    payload.cards = payload.cards.slice(0, 3);
    await post(page, payload);

    assert.equal(await page.locator('.sessionrow .session .count').count(), 0, 'the heading still draws a count span');
    const heading = page.locator('section.sessionsection .sessionrow h2 button.session').first();
    const label = await heading.getAttribute('aria-label');
    assert.ok(label);
    assert.doesNotMatch(label, /\d+\s+turns?\b/i, `the heading name still says a turn count: "${label}"`);

    const metrics = await page
      .locator('section.sessionsection .sessionstats .statchip')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-metric')));
    assert.deepEqual(
      metrics.slice(0, 2),
      ['cost', 'turns'],
      `the session heading does not match the rail's cost-then-turns order: ${JSON.stringify(metrics)}`,
    );

    const turnsChip = page.locator('section.sessionsection .sessionstats [data-metric="turns"]');
    await turnsChip.click();
    assert.deepEqual(await page.locator('#chippop .chippopline').allTextContents(), [
      '8 turns in the main session. Delegated work does not add to this count.',
      '3 turns shown.',
    ]);
    await turnsChip.click();

    await turnsChip.evaluate((node) => (node as HTMLElement).blur());
    const structured = sessionTurnStats({ turnCount: 8, compactionCount: 2, firstTurnAt: 0, lastTurnAt: 600_000 })[0];
    payload.stats = {
      ...payload.stats,
      s1: payload.stats.s1.map((chip) => (chip.metric === 'turns' ? { ...structured } : chip)),
    };
    await post(page, payload);
    await turnsChip.focus();
    assert.match(await page.locator('#chippop').innerText(), /Turns shown\W*3/);
    assert.match(await page.locator('#chippop').innerText(), /Compactions\W*2/);
    await turnsChip.press('Enter');
    assert.equal(await turnsChip.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#chippop').isHidden(), true);
    assert.equal(await turnsChip.evaluate((node) => document.activeElement === node), true);

    // All eight counted turns are drawn.
    await turnsChip.evaluate((node) => (node as HTMLElement).blur());
    const wholePayload = renderPayload() as Payload;
    wholePayload.cards = wholePayload.cards.slice(0, 8);
    await post(page, wholePayload);
    await turnsChip.click();
    assert.deepEqual(await page.locator('#chippop .chippopline').allTextContents(), [
      '8 turns in the main session. Delegated work does not add to this count.',
    ]);
  } finally {
    await browser.close();
  }
});

test('latest compaction stays with context and uses turns only as its fallback', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    page.setDefaultTimeout(5_000);
    await page.setContent(pageHtml());
    const removed =
      /Compaction request cost|Context reduction|First request input cost|Later requests|Future savings|Break-even|pricing scenarios/;
    for (const width of [1350, 340]) {
      await page.setViewportSize({ width, height: 900 });
      const payload = statPopoverPayload() as unknown as Payload;
      await post(page, payload);
      const context = page.locator('section.sessionsection .sessionstats [data-metric="context"]');
      await context.click();
      const contextPop = page.locator('#chippop');
      assert.equal(await context.getAttribute('aria-describedby'), 'chippop');
      assert.deepEqual(await contextPop.locator('.chippoplabel').allTextContents(), ['Context', 'Latest compaction']);
      assert.deepEqual(await contextPop.locator('.chippopvalue').allTextContents(), ['118k', 'Manual']);
      assert.doesNotMatch(await contextPop.innerText(), removed);
      assert.equal(
        await contextPop.evaluate((node) => node.scrollWidth > node.clientWidth),
        false,
        `context detail overflows at ${width}px`,
      );
      await page.keyboard.press('Escape');

      const fact: CompactionFact = {
        ordinal: 2,
        at: null,
        trigger: 'auto',
        contextBefore: null,
        contextAfter: null,
        requestsAfter: 0,
        firstRequestAfter: null,
        requestUsage: null,
        requestModel: null,
        requestProvider: null,
        requestServiceTier: null,
        requestContextWindow: null,
      };
      const turns = sessionTurnStats({ turnCount: 22, compactionCount: 3, firstTurnAt: 1, lastTurnAt: 600_001 });
      const fallback = withSessionContextDetail(turns, sessionCompactionContextDetail([fact]));
      payload.stats.s1 = fallback as unknown as Payload['stats']['s1'];
      await post(page, payload);
      const turnsChip = page.locator('section.sessionsection .sessionstats [data-metric="turns"]');
      await turnsChip.click();
      const turnsText = await contextPop.innerText();
      const turnValues = await contextPop.locator('.chippopitem .chippopvalue').allInnerTexts();
      for (const value of ['22', '10m', '3']) assert.ok(turnValues.includes(value), `${value} in ${turnValues}`);
      assert.match(turnsText, /About these figures/);
      assert.match(turnsText, /Latest compaction\s+Automatic/);
      assert.doesNotMatch(turnsText, removed);
      assert.equal(
        await contextPop.evaluate((node) => node.scrollWidth > node.clientWidth),
        false,
        `turns fallback detail overflows at ${width}px`,
      );
      await page.keyboard.press('Escape');
    }

    // A hover opens the Context popover, and the pointer can move onto the head's hovers.
    const hovering = await browser.newPage();
    hovering.setDefaultTimeout(5_000);
    await hovering.clock.install();
    await hovering.setContent(pageHtml());
    const payload = statPopoverPayload() as unknown as Payload;
    payload.stats.s1 = sessionStats(
      [turn({ contextTokens: 118_000, contextWindow: 200_000 })],
      [],
    ) as unknown as Payload['stats']['s1'];
    await post(hovering, payload);
    const chip = hovering.locator('section.sessionsection .sessionstats [data-metric="context"]');
    const pop = hovering.locator('#chippop');
    await chip.hover();
    await hovering.clock.runFor(2_000);
    const figure = pop.locator('.popmainhead > .chippopvalue');
    const to = (await figure.boundingBox())!;
    await hovering.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await hovering.clock.runFor(2_000);
    assert.equal(await figure.evaluate((node) => node.matches(':hover')), true, 'the popover ignores the pointer');
    assert.equal(await pop.isVisible(), true, 'the popover closed under the pointer');
    const pinned = () => pop.evaluate((node) => node.classList.contains('pinned'));
    await chip.click();
    assert.equal(await pinned(), true);
    await chip.click();
    assert.equal(await pinned(), false);

    await hovering.keyboard.press('Escape');
    await hovering.mouse.move(0, 0);
    // About these figures, pressed under the pointer, grows an unpinned popover over its chip, and it stays open.
    const summary = pop.locator('.chippopnotes summary');
    const notesOpen = (open: boolean) =>
      hovering.waitForFunction(
        (value) => document.querySelector<HTMLDetailsElement>('#chippop:not([hidden]) .chippopnotes')?.open === value,
        open,
      );
    const coversChip = async () => {
      const box = (await pop.boundingBox())!;
      const anchor = (await chip.boundingBox())!;
      return box.y < anchor.y + anchor.height && anchor.y < box.y + box.height;
    };
    const leave = async () => {
      await summary.click();
      await notesOpen(false);
      await hovering.keyboard.press('Escape');
      await hovering.mouse.move(0, 0);
    };
    // A minimum height for the open notes keeps the moved popover under the pointer at any font size.
    await hovering.addStyleTag({ content: '#chippop .chippopnotes[open] { min-height: 200px; }' });
    // At this width the notes wrap.
    await hovering.setViewportSize({ width: 340, height: 800 });
    // Without the prompt box, nothing covers the chip in a panel this short.
    const read = payload as unknown as { usage: object };
    await post(hovering, { ...read, usage: { ...read.usage, composer: null } });
    await chip.hover();
    await hovering.clock.runFor(2_000);
    const closedSummary = (await summary.boundingBox())!;
    await hovering.keyboard.press('Escape');
    await hovering.mouse.move(0, 0);
    // The popover's cap is 70vh. This height lets the capped popover, moved to the top, still reach the summary.
    await hovering.setViewportSize({ width: 340, height: Math.ceil((closedSummary.y + 8) / 0.7) });
    await chip.hover();
    await hovering.clock.runFor(2_000);
    assert.equal(await coversChip(), false, 'the closed popover covers its chip');
    const press = (await summary.boundingBox())!;
    const pressX = press.x + press.width / 2;
    const pressY = press.y + 3;
    await hovering.mouse.move(pressX, pressY, { steps: 12 });
    await hovering.mouse.down();
    await hovering.mouse.up();
    await notesOpen(true);
    // The popover takes its new place on the disclosure's toggle event, which follows the open state.
    await hovering.waitForFunction(() => {
      const box = document.querySelector('#chippop')!.getBoundingClientRect();
      const anchor = document
        .querySelector('section.sessionsection .sessionstats [data-metric="context"]')!
        .getBoundingClientRect();
      return box.top < anchor.bottom && anchor.top < box.bottom;
    });
    await hovering.mouse.move(pressX + 1, pressY);
    await hovering.clock.runFor(2_000);
    assert.equal(await pop.isVisible(), true, 'the popover closed under the pointer');
    assert.equal(await pinned(), false);
    await leave();
    // In a short panel the popover covers its own chip, so the press must still reach the chip.
    await hovering.setViewportSize({ width: 500, height: 300 });
    const agents = Array.from({ length: 3 }, (_, at) => ({ name: `Subagent ${at + 1}`, tokens: 3_000 }));
    const delegated = statPopoverPayload() as unknown as Payload;
    delegated.stats.s1 = sessionStats(
      [
        turn({
          contextTokens: 118_000,
          contextWindow: 200_000,
          subagentContext: { tokens: 12_400, partial: true, removed: true, agents },
        }),
      ],
      [],
    ) as unknown as Payload['stats']['s1'];
    await post(hovering, delegated);
    await chip.hover();
    await hovering.clock.runFor(2_000);
    const over = (await pop.boundingBox())!;
    const under = (await chip.boundingBox())!;
    const x = under.x + under.width / 2;
    const y = under.y + under.height / 2;
    assert.ok(x > over.x && x < over.x + over.width && y > over.y && y < over.y + over.height, 'no cover');
    await hovering.mouse.click(x, y);
    assert.equal(await pinned(), true);
  } finally {
    await browser.close();
  }
});

test('removing every turn in a narrow Panel focuses the compact New control', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 300, height: 500 });
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const turn = payload.cards[0];
    await post(page, { ...payload, cards: [turn] });
    await page.locator(`[data-control=${JSON.stringify(`card:${turn.key}`)}]`).focus();
    await post(page, {
      ...payload,
      cards: [],
      sessions: [],
      stats: {},
      showing: null,
      usage: { ...payload.usage, composer: null },
    });
    assert.equal(await page.evaluate(`document.activeElement?.classList.contains('compactnew')`), true);
  } finally {
    await browser.close();
  }
});

test('a comment editor holds a replacement view that a session change draws at once', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(
      themed(pageHtml()).replace(
        'window.__posted = [];',
        `window.__posted = [];
      window.__olderObserved = null;
      window.IntersectionObserver = class {
        constructor(callback) { window.__olderNotify = callback; }
        observe(node) { window.__olderObserved = node; }
        disconnect() { window.__olderObserved = null; }
      };`,
      ),
    );
    const payload = renderPayload() as Payload;
    const originalTurns = sessionTurnStats({
      turnCount: 32,
      compactionCount: 2,
      firstTurnAt: null,
      lastTurnAt: null,
    })[0];
    payload.stats = { ...payload.stats, s1: [{ ...originalTurns }] };
    payload.olderHistory = {
      kind: 'load',
      label: 'Load older turns',
      auto: true,
      token: 'drawn-history',
      session: 's1',
    };
    await post(page, payload);
    const key = payload.cards[0].key;
    const empty = {
      ...payload,
      cards: [],
      showing: 's1',
      olderHistory: { kind: 'load', label: 'Load older turns', auto: true, token: 'pending-history', session: 's1' },
      stats: {},
      usage: { ...payload.usage, composer: null },
    } as Payload;
    const replacement = structuredClone(payload);
    replacement.cards = [
      {
        ...replacement.cards[1],
        key: 's2:replacement-turn',
        sessionId: 's2',
        sessionTitle: 'Replacement session',
        headline: 'A populated replacement session.',
      },
    ];
    replacement.sessions = replacement.sessions.filter((session) => session.id === 's2');
    replacement.showing = 's2';
    await page.locator(`[data-key=${JSON.stringify(key)}] .head`).click();
    await page.evaluate(SETTLED);
    const selected = await page.evaluate(`(() => {
      const card = document.querySelector('[data-key=${JSON.stringify(key)}]');
      const target = card.querySelector('.summary');
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);
    // Opening another session replaces the view and clears the outgoing selection.

    assert.ok(selected, 'nothing was selected, so the rule under test never engages');
    await post(page, replacement);
    assert.equal(await page.locator(`[data-key=${JSON.stringify(key)}]`).count(), 0);
    assert.equal(await page.evaluate(`getSelection().toString()`), '');
    const replacementTurns = sessionTurnStats({
      turnCount: 64,
      compactionCount: 4,
      firstTurnAt: null,
      lastTurnAt: null,
    });
    await post(page, { ...railMessage(payload), stats: { s2: replacementTurns } });

    await page.evaluate(`(() => {
      const selection = getSelection();
      selection.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    await page.locator('[data-key="s2:replacement-turn"]').waitFor();
    assert.match(await page.locator('section.sessionsection[data-session="s2"] .sessionstats').innerText(), /64/);

    await post(page, payload);
    const opened = await page.evaluate(`(async () => {
      const card = document.querySelector('[data-key=${JSON.stringify(key)}]');
      if (card.querySelector('.body').hidden) {
        card.querySelector('.head').click();
        await ${SETTLED};
      }
      const target = card.querySelector('.summary p');
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      await ${SETTLED};
      document.querySelector('.quotebar button').click();
      await ${SETTLED};
      const area = document.querySelector('.quoteslot .notearea');
      area.value = 'Keep this comment draft.';
      area.dispatchEvent(new Event('input', { bubbles: true }));
      return !!document.querySelector('.noteedit');
    })()`);
    assert.equal(opened, true);
    await page.evaluate(`window.__drawnOlder = window.__olderObserved`);
    await post(page, empty);
    for (const width of [600, 1000, 600]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForFunction(
        (tag) => {
          const labels = Array.from(document.querySelectorAll('.sessionrow[data-session="s1"] .sessionlabel'));
          return labels.length === 3 && labels.every((node) => node.tagName === tag);
        },
        width < RAIL_MIN_WIDTH ? 'SPAN' : 'BUTTON',
      );
      await page.evaluate(SETTLED);
      assert.equal(await page.locator(`[data-key=${JSON.stringify(key)}]`).count(), 1);
      assert.equal(await page.locator('.quoteslot .notearea').inputValue(), 'Keep this comment draft.');
      assert.equal(await page.evaluate(`window.__olderObserved === window.__drawnOlder`), true);
      assert.deepEqual(
        await page
          .locator('.sessionrow[data-session="s1"] .sessionlabel')
          .evaluateAll((nodes) => nodes.map((node) => node.tagName)),
        Array(3).fill(width < RAIL_MIN_WIDTH ? 'SPAN' : 'BUTTON'),
      );
    }
    assert.equal(
      await page.evaluate(`window.__olderObserved === window.__drawnOlder`),
      true,
      'a held replacement moved prefetch onto its pending footer',
    );
    await page.evaluate(`window.__olderNotify([{isIntersecting:true}])`);
    assert.deepEqual(await page.evaluate(`window.__posted.filter(message => message.type === 'loadOlder')`), [
      { type: 'loadOlder', session: 's1', token: 'drawn-history', auto: true },
    ]);
    assert.equal(await page.locator(`[data-key=${JSON.stringify(key)}]`).count(), 1);
    assert.equal(await page.locator('.quoteslot .notearea').inputValue(), 'Keep this comment draft.');
    const updatedTurns = sessionTurnStats({
      turnCount: 64,
      compactionCount: 4,
      firstTurnAt: null,
      lastTurnAt: null,
    })[0];
    const { detailList: _detailList, ...plainTurns } = updatedTurns;
    await post(page, { ...railMessage(payload), stats: { s1: [plainTurns] } });
    const retainedChip = page.locator('section.sessionsection[data-session="s1"] .sessionstats [data-metric="turns"]');
    await retainedChip.evaluate((node: HTMLElement) => node.click());
    assert.ok((await page.locator('#chippop .chippopitem').count()) > 0);
    const retainedValues = await page.locator('#chippop .chippopitem .chippopvalue').allInnerTexts();
    assert.ok(retainedValues.includes('32'), `32 in ${retainedValues}`);
    assert.equal(retainedValues.includes('64') || retainedValues.includes('4'), false, `${retainedValues}`);

    await page.locator('.quoteslot .notearea').press('Escape');
    await page.evaluate(() => {
      getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.evaluate(SETTLED);

    assert.equal(await page.locator('section.sessionsection[data-session="s1"]').count(), 0);
    assert.equal(await page.locator('.timeline-foreign .empty').count(), 1);
    assert.equal(
      await page.evaluate(
        `window.__olderObserved === document.querySelector('[data-control="olderHistory"]') && window.__olderObserved !== window.__drawnOlder`,
      ),
      true,
    );
    await page.evaluate(`window.__olderNotify([{isIntersecting:true}])`);
    assert.deepEqual(await page.evaluate(`window.__posted.filter(message => message.type === 'loadOlder')`), [
      { type: 'loadOlder', session: 's1', token: 'drawn-history', auto: true },
      { type: 'loadOlder', session: 's1', token: 'pending-history', auto: true },
    ]);

    const noted = renderPayload() as Payload;
    const notedCard = noted.cards[0];
    noted.comments = [
      {
        id: 'existing-note',
        sessionId: notedCard.sessionId,
        turnKey: notedCard.key,
        part: 'summary',
        quote: 'Words no longer present.',
        note: 'Edit this existing comment.',
        headline: notedCard.headline,
        sessionTitle: notedCard.sessionTitle || '',
        turnAt: notedCard.startedAt || 1,
        at: 2,
      },
    ];
    await post(page, noted);
    const notedHead = page.locator(`[data-key=${JSON.stringify(notedCard.key)}] .head`);
    if ((await notedHead.getAttribute('aria-expanded')) !== 'true') {
      await notedHead.evaluate((node: HTMLElement) => node.click());
      await page.evaluate(SETTLED);
    }
    await page
      .locator(`[data-key=${JSON.stringify(notedCard.key)}] .offlinemark`)
      .evaluate((node: HTMLElement) => node.click());
    await page.locator('.markfloat .noteact').first().click();
    await page.locator('.markfloat .notecancel').focus();
    await post(page, {
      ...noted,
      cards: [],
      sessions: [],
      stats: {},
      comments: [],
      usage: { ...noted.usage, composer: null },
    });
    assert.equal(await page.locator(`[data-key=${JSON.stringify(notedCard.key)}]`).count(), 1);
    await page.locator('.markfloat .notecancel').press('Escape');
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.empty').count(), 1);
  } finally {
    await browser.close();
  }
});

test('session-stat updates preserve the pinned anchor and the single roving stop', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const files = payload.stats.s1.find((stat) => stat.metric === 'files')!;
    files.detail = 'Before the update.';
    const context = payload.stats.s1.find((stat) => stat.metric === 'context')!;
    context.detail = 'Context before the update.';
    await post(page, payload);
    const selector = 'section.sessionsection[data-session="s1"] .sessionstats [data-metric="files"]';
    await page.locator(selector).focus();
    await page.locator(selector).click();
    await page.evaluate(`window.__statAnchor = document.querySelector(${JSON.stringify(selector)})`);

    const stats = structuredClone(payload.stats);
    const changed = stats.s1.find((stat) => stat.metric === 'files')!;
    changed.label = '8 files';
    changed.detail = 'After the update.';
    await post(page, { ...railMessage(payload), stats });

    assert.deepEqual(
      await page.evaluate(`(() => {
      const anchor = document.querySelector(${JSON.stringify(selector)});
      const controls = [...document.querySelector('#list').querySelectorAll('.session, .sessionlabelact, .head:not(.livehead):not(.statichead), .statdetail, .result, .cliveoff, .cwaitingact')]
        .filter((node) => !node.closest('[hidden]'));
      return {
        same: anchor === window.__statAnchor,
        active: document.activeElement === anchor,
        pinned: anchor.getAttribute('aria-pressed'),
        detail: document.querySelector('#chippop').textContent,
        tabStops: controls.filter((node) => node.tabIndex === 0).length,
      };
    })()`),
      {
        same: true,
        active: true,
        pinned: 'true',
        detail: 'After the update.',
        tabStops: 1,
      },
    );

    await page.locator('article.turn button.head').first().focus();
    const insertedStats = structuredClone(stats);
    insertedStats.s1.find((stat) => stat.metric === 'cost')!.detail = 'New cost detail.';
    const changedContext = insertedStats.s1.find((stat) => stat.metric === 'context')!;
    changedContext.level = 'gettingFull';
    changedContext.detail = 'Context after the update.';
    await post(page, { ...railMessage(payload), stats: insertedStats });
    assert.deepEqual(
      await page.evaluate(`(() => {
      const controls = [...document.querySelector('#list').querySelectorAll('.session, .sessionlabelact, .head:not(.livehead):not(.statichead), .statdetail, .result, .cliveoff, .cwaitingact')]
        .filter((node) => !node.closest('[hidden]'));
      return {
        active: document.activeElement?.dataset.control,
        contextRoving: document.querySelector('.sessionstats [data-metric="context"]')?.classList.contains('statdetail'),
        contextTabIndex: document.querySelector('.sessionstats [data-metric="context"]')?.tabIndex,
        costButtons: document.querySelectorAll('.sessionstats button[data-metric="cost"]').length,
        tabStops: controls.filter((node) => node.tabIndex === 0).length,
      };
    })()`),
      {
        active: `card:${payload.cards[0].key}`,
        contextRoving: true,
        contextTabIndex: -1,
        costButtons: 1,
        tabStops: 1,
      },
    );
  } finally {
    await browser.close();
  }
});

test('live work without a recorded turn stays inside its keyed session mount', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload(
      [],
      [
        {
          sessionId: 'fresh-session',
          agent: 'claude',
          kind: 'prompt',
          text: 'Start fresh.',
          reply: '',
          at: Date.now(),
          midTurn: false,
          ran: false,
          started: false,
          failed: false,
          reason: '',
        },
      ],
    ) as Payload;
    payload.cards = [];
    payload.sessions = [];
    payload.showing = 'fresh-session';
    payload.stats = {};
    payload.usage.composer!.sessionId = 'fresh-session';
    payload.usage.composer!.targetName = 'Fresh session';
    const live = payload.usage.composer!.live;
    payload.usage.composer!.live = [];
    await post(page, payload);

    await post(page, {
      type: 'usage',
      usage: { ...payload.usage, composer: { ...payload.usage.composer!, live } },
    });

    const session = page.locator('section.sessionsection[data-session="fresh-session"]');
    assert.equal(await session.count(), 1);
    assert.equal(await session.getByRole('heading', { level: 2, name: /Session/ }).count(), 1);
    assert.equal(await session.locator('.transientcards > .clive').count(), 1);
    assert.equal(await page.locator('main#list > .clive').count(), 0);
    await page.evaluate(
      `window.__transientSession = document.querySelector('section.sessionsection[data-session="fresh-session"]')`,
    );
    const answered = live.map((card) => ({ ...card, reply: 'The reply arrived.' }));
    await post(page, { type: 'live', session: 'fresh-session', live: answered });
    assert.equal(
      await page.evaluate(
        `window.__transientSession === document.querySelector('section.sessionsection[data-session="fresh-session"]')`,
      ),
      true,
    );
    assert.equal(await session.locator('.transientcards > .clive').count(), 1);
  } finally {
    await browser.close();
  }
});

test('a streamed response keeps selected text until the selection is released', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const reply = 'The agent wrote enough of this response for the reader to select it.';
    const payload = renderPayload(
      [],
      [
        {
          sessionId: 'fresh-session',
          agent: 'claude',
          kind: 'prompt',
          text: 'Start fresh.',
          reply,
          at: Date.now(),
          midTurn: false,
          ran: true,
          started: true,
          failed: false,
          reason: '',
        },
      ],
    ) as Payload;
    payload.cards = [];
    payload.sessions = [];
    payload.showing = 'fresh-session';
    payload.stats = {};
    payload.usage.composer!.sessionId = 'fresh-session';
    payload.usage.composer!.targetName = 'Fresh session';
    await post(page, payload);

    const selected = 'wrote enough of this response for the reader';
    await page.evaluate(`(() => {
      const target = document.querySelector('.clive .clivereplytext');
      const text = target.firstChild;
      const start = text.textContent.indexOf(${JSON.stringify(selected)});
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + ${JSON.stringify(selected)}.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      window.__selectedLiveCard = target.closest('.clive');
    })()`);

    const later = payload.usage.composer!.live.map((card) => ({
      ...card,
      reply: `${reply} Another streamed fragment arrived.`,
    }));
    await post(page, { type: 'live', session: 'fresh-session', live: later });
    const newest = later.map((card) => ({
      ...card,
      reply: `${card.reply} The final streamed fragment arrived.`,
    }));
    await post(page, { type: 'live', session: 'fresh-session', live: newest });

    const usage = structuredClone(payload.usage);
    usage.composer!.live = newest.map((card) => ({ ...card, reason: 'Finishing the response.' }));
    await post(page, { type: 'usage', usage });
    assert.deepEqual(
      await page.evaluate(`(() => ({
      selected: getSelection().toString(),
      reply: document.querySelector('.clive .clivereplytext').textContent,
      sameCard: window.__selectedLiveCard === document.querySelector('.clive'),
      reason: document.querySelector('.clive .clivereason'),
    }))()`),
      { selected, reply, sameCard: true, reason: null },
    );

    await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.clive .clivereplytext').textContent(), newest[0].reply);
    assert.equal(await page.locator('.clive .clivereason').textContent(), 'Finishing the response.');
  } finally {
    await browser.close();
  }
});

test('a refresh preserves a backward response drag and its continuing anchor', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${payload.cards[0].key}`)}]`).click();
    const points = (await page.evaluate(`(() => {
      const text = document.querySelector('article.turn .summary p').firstChild;
      const point = (offset) => {
        const range = document.createRange();
        range.setStart(text, offset);
        range.collapse(true);
        const box = range.getBoundingClientRect();
        return { x: box.left, y: box.top + box.height / 2 };
      };
      return { anchor: point(35), focus: point(10), farther: point(9) };
    })()`)) as { anchor: { x: number; y: number }; focus: { x: number; y: number }; farther: { x: number; y: number } };

    await page.mouse.move(points.anchor.x, points.anchor.y);
    await page.mouse.down();
    await page.mouse.move(points.focus.x, points.focus.y);
    assert.deepEqual(
      await page.evaluate(`(() => ({
      anchor: getSelection().anchorOffset,
      focus: getSelection().focusOffset,
      text: getSelection().toString(),
    }))()`),
      { anchor: 35, focus: 10, text: ' usage reducer in extensi' },
    );

    await post(page, structuredClone(payload));
    await page.mouse.move(points.farther.x, points.farther.y);
    await page.mouse.up();
    assert.deepEqual(
      await page.evaluate(`(() => ({
      anchor: getSelection().anchorOffset,
      focus: getSelection().focusOffset,
      text: getSelection().toString(),
    }))()`),
      { anchor: 35, focus: 9, text: 'e usage reducer in extensi' },
    );

    await page.evaluate(`(() => {
      const text = document.querySelector('article.turn .summary p').firstChild;
      const selection = getSelection();
      selection.setBaseAndExtent(text, 9, text, 35);
    })()`);
    await post(page, structuredClone(payload));
    assert.deepEqual(
      await page.evaluate(`(() => ({
      anchor: getSelection().anchorOffset,
      focus: getSelection().focusOffset,
      text: getSelection().toString(),
    }))()`),
      { anchor: 9, focus: 35, text: 'e usage reducer in extensi' },
    );
  } finally {
    await browser.close();
  }
});

test('live selection debt follows the selected card and defers its removal', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const promptReply = 'The prompt response is ready to select.';
    const compactReply = 'The compact response is ready to select.';
    const payload = renderPayload(
      [],
      [
        {
          sessionId: 'fresh-session',
          agent: 'claude',
          kind: 'prompt',
          text: 'Start fresh.',
          reply: promptReply,
          at: Date.now(),
          midTurn: false,
          ran: true,
          started: true,
          failed: false,
          reason: '',
        },
        {
          sessionId: 'fresh-session',
          agent: 'claude',
          kind: 'compact',
          text: 'Compact first.',
          reply: compactReply,
          at: Date.now() - 1,
          midTurn: false,
          ran: true,
          started: true,
          failed: false,
          reason: '',
        },
      ],
    ) as Payload;
    payload.cards = [];
    payload.sessions = [];
    payload.showing = 'fresh-session';
    payload.stats = {};
    payload.usage.composer!.sessionId = 'fresh-session';
    payload.usage.composer!.targetName = 'Fresh session';
    await post(page, payload);

    async function selectReply(kind: string): Promise<string> {
      return page.evaluate(`(() => {
        const text = document.querySelector('.clive[data-live=${JSON.stringify(kind)}] .clivereplytext').firstChild;
        const range = document.createRange();
        range.selectNodeContents(text);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        return selection.toString();
      })()`);
    }

    const promptSelection = await selectReply('prompt');
    const later = payload.usage.composer!.live.map((card) => ({
      ...card,
      reply: `${card.reply} A later fragment arrived.`,
    }));
    const replyOf = (cards: Array<Record<string, unknown>>, kind: string): unknown =>
      cards.find((card) => card.kind === kind)?.reply;
    await post(page, { type: 'live', session: 'fresh-session', live: later });
    assert.equal(await page.evaluate(`getSelection().toString()`), promptSelection);
    assert.equal(await page.locator('.clive[data-live="prompt"] .clivereplytext').textContent(), promptReply);
    assert.equal(
      await page.locator('.clive[data-live="compact"] .clivereplytext').textContent(),
      replyOf(later, 'compact'),
    );

    const compactSelection = await selectReply('compact');
    assert.equal(
      await page.locator('.clive[data-live="prompt"] .clivereplytext').textContent(),
      replyOf(later, 'prompt'),
    );
    const newest = later.map((card) => ({
      ...card,
      reply: `${card.reply} The newest fragment arrived.`,
    }));
    await post(page, { type: 'live', session: 'fresh-session', live: newest });
    assert.equal(await page.evaluate(`getSelection().toString()`), compactSelection);
    assert.equal(
      await page.locator('.clive[data-live="prompt"] .clivereplytext').textContent(),
      replyOf(newest, 'prompt'),
    );
    assert.equal(
      await page.locator('.clive[data-live="compact"] .clivereplytext').textContent(),
      replyOf(later, 'compact'),
    );

    const usage = structuredClone(payload.usage);
    usage.composer!.live = newest.filter((card) => (card as Record<string, unknown>).kind === 'prompt');
    await post(page, { type: 'usage', usage });
    assert.equal(await page.evaluate(`getSelection().toString()`), compactSelection);
    assert.equal(await page.locator('.clive[data-live="compact"]').count(), 1);

    await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.clive[data-live="compact"]').count(), 0);
    assert.equal(
      await page.locator('.clive[data-live="prompt"] .clivereplytext').textContent(),
      replyOf(newest, 'prompt'),
    );
  } finally {
    await browser.close();
  }
});

test('one release settles live and recorded updates under a spanning selection', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const reply = 'The live response starts this selected range.';
    const payload = renderPayload(
      [],
      [
        {
          sessionId: 's1',
          agent: 'claude',
          kind: 'prompt',
          text: 'Continue here.',
          reply,
          at: Date.now(),
          midTurn: false,
          ran: true,
          started: true,
          failed: false,
          reason: '',
        },
      ],
    ) as Payload;
    payload.cards = payload.cards.slice(0, 1);
    payload.sessions = payload.sessions.filter((session) => session.id === 's1');
    payload.usage.composer!.sessionId = 's1';
    payload.usage.composer!.targetName = 'Embedded agent input';
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${payload.cards[0].key}`)}]`).click();

    const selected = await page.evaluate(`(() => {
      const start = document.querySelector('.clive[data-live="prompt"] .clivereplytext').firstChild;
      const end = document.querySelector('article.turn .summary p').firstChild;
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.textContent.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);

    const changed = structuredClone(payload);
    changed.usage.composer!.live = changed.usage.composer!.live.map((card) => ({
      ...card,
      reply: `${reply} New live words arrived.`,
    }));
    changed.cards[0].summaryHtml = '<p>The recorded response changed after selection.</p>';
    await post(page, changed);
    assert.equal(await page.evaluate(`getSelection().toString()`), selected);
    assert.equal(await page.locator('.clive[data-live="prompt"] .clivereplytext').textContent(), reply);
    assert.notEqual(
      await page.locator('article.turn .summary').textContent(),
      'The recorded response changed after selection.',
    );

    await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    assert.equal(
      await page.locator('.clive[data-live="prompt"] .clivereplytext').textContent(),
      changed.usage.composer!.live[0].reply,
    );
    assert.equal(
      await page.locator('article.turn .summary').textContent(),
      'The recorded response changed after selection.',
    );
  } finally {
    await browser.close();
  }
});

test('a full render defers removing a selected live response beside recorded work', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const reply = 'The live response remains selectable beside a recorded turn.';
    const payload = renderPayload(
      [],
      [
        {
          sessionId: 's1',
          agent: 'claude',
          kind: 'prompt',
          text: 'Continue here.',
          reply,
          at: Date.now(),
          midTurn: false,
          ran: true,
          started: true,
          failed: false,
          reason: '',
        },
      ],
    ) as Payload;
    payload.cards = payload.cards.slice(0, 1);
    payload.sessions = payload.sessions.filter((session) => session.id === 's1');
    payload.usage.composer!.sessionId = 's1';
    payload.usage.composer!.targetName = 'Embedded agent input';
    await post(page, payload);

    const selected = await page.evaluate(`(() => {
      const text = document.querySelector('.clive .clivereplytext').firstChild;
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);
    const settled = structuredClone(payload);
    settled.usage.composer = null;
    await post(page, settled);
    assert.equal(await page.evaluate(`getSelection().toString()`), selected);
    assert.equal(await page.locator('.clive').count(), 1);

    await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.clive').count(), 0);
    assert.equal(await page.locator('article.turn').count(), 1);
  } finally {
    await browser.close();
  }
});

test('usage can draw live work and its composer before the first render message', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload(
      [],
      [
        {
          sessionId: 'fresh-session',
          agent: 'claude',
          kind: 'prompt',
          text: 'Start fresh.',
          reply: '',
          at: Date.now(),
          midTurn: false,
          ran: false,
          started: false,
          failed: false,
          reason: '',
        },
      ],
    ) as Payload;
    payload.usage.composer!.sessionId = 'fresh-session';
    payload.usage.composer!.targetName = 'Fresh session';
    await post(page, { type: 'usage', usage: payload.usage });

    const session = page.locator('section.sessionsection[data-session="fresh-session"]');
    assert.equal(await session.count(), 1);
    assert.equal(await session.locator('.transientcards > .clive').count(), 1);
    assert.equal(await page.locator('#composer').count(), 1);

    const quiet = structuredClone(payload.usage);
    quiet.composer!.live = [];
    quiet.composer!.queue = [];
    await post(page, { type: 'usage', usage: quiet });
    assert.equal(await page.locator('section.sessionsection[data-session="fresh-session"]').count(), 0);
    assert.equal(await page.locator('.clive').count(), 0);
  } finally {
    await browser.close();
  }
});

test('usage before the first render defers removing a selected live response', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const reply = 'The usage-only response remains available while selected.';
    const payload = renderPayload(
      [],
      [
        {
          sessionId: 'fresh-session',
          agent: 'claude',
          kind: 'prompt',
          text: 'Start fresh.',
          reply,
          at: Date.now(),
          midTurn: false,
          ran: true,
          started: true,
          failed: false,
          reason: '',
        },
      ],
    ) as Payload;
    payload.usage.composer!.sessionId = 'fresh-session';
    payload.usage.composer!.targetName = 'Fresh session';
    await post(page, { type: 'usage', usage: payload.usage });

    const selected = await page.evaluate(`(() => {
      const text = document.querySelector('.clive .clivereplytext').firstChild;
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    })()`);
    await post(page, { type: 'usage', usage: { ...payload.usage, composer: null } });
    await post(page, { type: 'usage', usage: { ...payload.usage, composer: null } });
    assert.equal(await page.evaluate(`getSelection().toString()`), selected);
    assert.equal(await page.locator('.clive .clivereplytext').textContent(), reply);

    await page.evaluate(`(() => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.clive').count(), 0);
    assert.equal(await page.locator('.empty').count(), 1);
  } finally {
    await browser.close();
  }
});

test('updated summary content owns one safe action path and one comment paint', async (t) => {
  // Updating mounted summary HTML must preserve one action handler and one annotation effect.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  const failures: string[] = [];
  page.on('pageerror', (e) => failures.push(String(e)));
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const card = payload.cards[0];
    card.summaryHtml = '<p>review target <a data-link="first.txt">first</a></p>';
    payload.cards = [card];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    await page.evaluate(`(() => {
      const host = document.querySelector('[data-key=${JSON.stringify(card.key)}]');
      const target = host.querySelector('.summary p').firstChild;
      const range = document.createRange();
      range.setStart(target, 0);
      range.setEnd(target, 'review target'.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      host.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    })()`);
    await post(page, { type: 'openComment', key: card.key });
    await page.locator('.notearea').fill('Keep this line.');
    await page.locator('.notesave').click();
    await page.evaluate(`window.__posted.length = 0`);
    const updated = {
      ...card,
      summaryHtml:
        '<p>review target <a data-link="second.txt"><span>second</span></a></p>' +
        '<pre><code>const value = 2;</code></pre>' +
        '<button data-visualization="view.html"><span>visual</span></button>' +
        '<button data-image="shot.png"><span>image</span></button>' +
        '<button data-ignored="true">inert</button>',
    };
    await post(page, { type: 'activity', session: card.sessionId, card: updated });

    assert.equal(await page.locator(`[data-key=${JSON.stringify(card.key)}] .summary .cmark`).count(), 1);
    assert.equal(await page.locator(`[data-key=${JSON.stringify(card.key)}] .summary .linemark`).count(), 1);
    const linkContext = await page
      .locator(`[data-key=${JSON.stringify(card.key)}] a[data-link]`)
      .getAttribute('data-vscode-context');
    assert.deepEqual(JSON.parse(linkContext || '{}'), {
      webviewSection: 'arcLink',
      link: 'second.txt',
      session: card.sessionId,
      key: card.key,
      preventDefaultContextMenuItems: true,
    });
    await page.locator(`[data-key=${JSON.stringify(card.key)}] a[data-link]`).click();
    assert.deepEqual(await page.evaluate("window.__posted.filter((m) => m.type !== 'linkIcon')"), [
      { type: 'openLink', href: 'second.txt', beside: false },
    ]);
    await page.evaluate(`window.__posted.length = 0`);
    await page
      .locator(`[data-key=${JSON.stringify(card.key)}] a[data-link] span`)
      .click({ modifiers: ['ControlOrMeta'] });
    await page.locator(`[data-key=${JSON.stringify(card.key)}] button[data-visualization] span`).click();
    await page.locator(`[data-key=${JSON.stringify(card.key)}] button[data-image] span`).click();
    await page.locator(`[data-key=${JSON.stringify(card.key)}] button.copy`).click();
    await page.locator(`[data-key=${JSON.stringify(card.key)}] button[data-ignored]`).click();
    assert.deepEqual(await page.evaluate(`window.__posted`), [
      { type: 'openLink', href: 'second.txt', beside: true },
      { type: 'openVisualization', path: 'view.html' },
      { type: 'openImage', path: 'shot.png', beside: false },
      { type: 'copy', text: 'const value = 2;' },
    ]);
    assert.deepEqual(failures, [], 'the panel threw while replacing a summary link handler');
  } finally {
    await browser.close();
  }
});

test('unselected folded headline inherits its native turn menu and keeps descendant menus', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const source = payload.cards.find(
      (card) => card.kind !== 'compaction' && card.summaryHtml && Array.isArray(card.files) && card.files.length,
    )!;
    const card = {
      ...source,
      summaryHtml: '<p>No selection. <a href="#" data-link="plans/handoff.md">handoff</a></p>',
    };
    const bare = { ...bodylessCard(source, 's1:bare-compaction'), kind: 'compaction', summary: '' };
    const live = { ...source, key: 's1:parsed-live', live: true, status: 'running', summary: '' };
    await post(page, {
      ...payload,
      cards: [card, bare, live],
      timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' },
      labels: [],
      rail: payload.rail.map((row) => ({ ...row, labels: [] })),
    });
    const entries = manifestMenu(JSON.parse(readFileSync(`${__dirname}/../package.json`, 'utf8')));
    const contextFor = async (selector: string) =>
      page.evaluate<Record<string, unknown>>(
        `(${contextAt.toString()})(document.querySelector(${JSON.stringify(selector)}))`,
      );
    const commandsFor = (context: Record<string, unknown>) =>
      menuGroups(entries, context)
        .flat()
        .map((entry) => entry.command);
    const selector = `[data-key=${JSON.stringify(card.key)}]`;
    await page.locator(`${selector} .headline`).dispatchEvent('contextmenu');
    const headline = await contextFor(`${selector} .headline`);
    assert.equal(headline.session, card.sessionId, 'the actual folded right-click target has no source session');
    assert.equal(headline.key, card.key);
    assert.equal(
      headline.preventDefaultContextMenuItems,
      undefined,
      'the ordinary card inherited the header default-item suppression',
    );
    assert.equal(commandsFor(headline).includes('arc.newSessionWithLabels'), true);
    assert.equal(commandsFor(headline).includes('arc.sendSelectedText'), false);
    assert.deepEqual(await page.evaluate(`window.__posted.filter((message) => message.type === 'armSessionMenu')`), [
      { type: 'armSessionMenu', session: card.sessionId },
    ]);
    for (const candidate of [bare, live]) {
      const context = await contextFor(`[data-key=${JSON.stringify(candidate.key)}] .headline`);
      assert.equal(context.session, candidate.sessionId);
      assert.equal(context.key, candidate.key);
      assert.equal(commandsFor(context).includes('arc.newSessionWithLabels'), true);
    }
    for (const route of ['[data-control="sessionmenu:s1"]', '[data-control="rail:s1"]']) {
      const opener = page.locator(route);
      await opener.focus();
      if (route.includes('sessionmenu:')) await opener.click();
      else await opener.press('Shift+F10');
      const context = await contextFor(route);
      assert.equal(context.session, 's1');
      assert.equal(commandsFor(context).includes('arc.newSessionWithLabels'), true);
    }
    const head = page.locator(`${selector} .head`);
    await head.focus();
    await head.press('Shift+F10');
    assert.equal(commandsFor(await contextFor(`${selector} .head`)).includes('arc.newSessionWithLabels'), true);
    if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
    const link = await contextFor(`${selector} a[data-link]`);
    assert.equal(link.webviewSection, 'arcLink');
    assert.equal(link.preventDefaultContextMenuItems, true);
    assert.equal(commandsFor(link).includes('arc.newSessionWithLabels'), false);
    assert.equal(commandsFor(link).includes('arc.sendResponseLink'), true);
    assert.ok(await page.locator(`${selector} [data-control^="file:"]`).count(), 'the fixture has no nested file menu');
    const file = await contextFor(`${selector} [data-control^="file:"]`);
    assert.equal(file.webviewSection, 'arcFile');
    assert.equal(file.preventDefaultContextMenuItems, true);
    assert.equal(commandsFor(file).includes('arc.newSessionWithLabels'), false);
    await post(page, {
      type: 'usage',
      usage: {
        ...payload.usage,
        composer: {
          ...payload.usage.composer!,
          queue: [
            {
              id: 'queued',
              label: 'Queued prompt',
              text: 'Queued prompt',
              long: false,
              openName: '',
              shutName: '',
              control: '',
              dropName: 'Remove',
              dropControl: 'remove:queued',
              editName: 'Edit',
              editControl: 'edit:queued',
              editLabel: 'Edit',
              copyLabel: 'Copy',
              dropLabel: 'Remove',
              copyName: 'Copy',
              copyControl: 'copy:queued',
              copyText: 'Queued prompt',
              files: [],
            },
          ],
        },
      },
    });
    assert.equal(await page.locator('.cwaiting').count(), 1);
    const transient = await contextFor('.cwaiting');
    assert.equal(transient.key, undefined, 'a queued card acquired a parsed turn identity');
    assert.equal(commandsFor(transient).includes('arc.newSessionWithLabels'), false);
  } finally {
    await browser.close();
  }
});

test('selected text owns native turn context and a one-shot handoff arm', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const cards = payload.cards
      .filter((card) => card.kind !== 'compaction' && card.summaryHtml)
      .slice(0, 2)
      .map((card, index) =>
        index === 0
          ? {
              ...card,
              summaryHtml: '<p>repeat words, repeat words. <a href="#" data-link="plans/handoff.md">handoff</a></p>',
            }
          : card,
      );
    assert.equal(cards.length, 2, 'the fixture has fewer than two recorded response cards');
    await post(page, { ...payload, cards });
    for (const card of cards) {
      const body = page.locator(`[data-key=${JSON.stringify(card.key)}] > .body`);
      if ((await body.getAttribute('hidden')) !== null) {
        await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
      }
    }

    const selectCard = async (key: string) =>
      page.evaluate(`(() => {
      const target = document.querySelector('[data-key=${JSON.stringify(key)}] .summary p');
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return selection.toString();
    })()`);
    const contexts = async (key: string) =>
      page.locator(`[data-key=${JSON.stringify(key)}]`).evaluate((host) => ({
        head: JSON.parse((host.querySelector('.head') as HTMLElement).dataset.vscodeContext || '{}'),
        body: JSON.parse((host.querySelector('.body') as HTMLElement).dataset.vscodeContext || '{}'),
      }));

    const firstText = await selectCard(cards[0].key);
    assert.ok(firstText, 'the first fixture response produced no selected text');
    assert.deepEqual((await contexts(cards[0].key)).head.arcSelection, true);
    assert.deepEqual((await contexts(cards[0].key)).body.arcSelection, true);
    assert.deepEqual(
      JSON.parse(
        (await page
          .locator(`[data-key=${JSON.stringify(cards[0].key)}] a[data-link]`)
          .getAttribute('data-vscode-context')) || '{}',
      ),
      {
        webviewSection: 'arcLink',
        link: 'plans/handoff.md',
        session: cards[0].sessionId,
        key: cards[0].key,
        preventDefaultContextMenuItems: true,
      },
      'a selected response link did not keep its local-link context',
    );
    await page.evaluate(`(() => {
      window.__posted.length = 0;
      document.querySelector('[data-key=${JSON.stringify(cards[0].key)}] a[data-link]')
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    })()`);
    assert.deepEqual(
      await page.evaluate(`window.__posted.filter((message) => message.type === 'armSelectedText')`),
      [{ type: 'armSelectedText', session: cards[0].sessionId, key: cards[0].key }],
      'a selected response link did not arm its selected-text handoff once',
    );

    await selectCard(cards[1].key);
    assert.equal(
      (await contexts(cards[0].key)).head.arcSelection,
      undefined,
      'moving the selection left the old turn context armed',
    );
    assert.equal(
      (await contexts(cards[0].key)).body.arcSelection,
      undefined,
      'moving the selection left the old turn body context armed',
    );
    assert.equal((await contexts(cards[1].key)).head.arcSelection, true);
    assert.equal((await contexts(cards[1].key)).body.arcSelection, true);

    await page.evaluate(`(() => {
      window.__posted.length = 0;
      document.querySelector('[data-key=${JSON.stringify(cards[1].key)}] .summary p')
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    })()`);
    assert.deepEqual(
      await page.evaluate(`window.__posted.filter((message) => message.type === 'armSelectedText')`),
      [
        {
          type: 'armSelectedText',
          session: cards[1].sessionId,
          key: cards[1].key,
        },
      ],
      'the selected range did not arm its native-menu host',
    );
    await post(page, { type: 'sendSelectedText', key: cards[1].key, copyLabels: true });
    await post(page, { type: 'sendSelectedText', key: cards[1].key, copyLabels: true });
    const sent = await page.evaluate(`window.__posted.filter((message) => message.type === 'selectedTextHandoff')`);
    assert.deepEqual(
      sent,
      [
        {
          type: 'selectedTextHandoff',
          session: cards[1].sessionId,
          key: cards[1].key,
          text: await selectCard(cards[1].key),
          copyLabels: true,
        },
      ],
      'the selected-text arm did not send exactly once with its source identity and label choice',
    );

    await page.evaluate(`(() => {
      window.__posted.length = 0;
      const selection = getSelection();
      selection.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await page.evaluate(SETTLED);
    await page.evaluate(`(() => {
      document.querySelector('[data-key=${JSON.stringify(cards[1].key)}] .summary p')
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    })()`);
    assert.equal(
      (await contexts(cards[1].key)).head.arcSelection,
      undefined,
      'collapsing the selection left selected-text commands on the turn',
    );
    await post(page, { type: 'sendSelectedText', key: cards[1].key, copyLabels: false });
    // The right-click still names this panel for the session's own menu entries.
    assert.deepEqual(
      await page.evaluate(`window.__posted.filter((message) => message.type !== 'armSessionMenu')`),
      [],
      'a clicked line without selected text created a selected-text handoff',
    );
    await page.evaluate(`document.querySelector('[data-key=${JSON.stringify(cards[1].key)}] .summary p')
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
    await post(page, { type: 'openComment', key: cards[1].key });
    assert.equal(
      await page.locator('.noteedit').count(),
      1,
      'the clicked-line fallback no longer opens the comment box',
    );

    await page.locator('.notecancel').click();
    const selectRepeatedWord = async (offset: number) =>
      page.evaluate(`(() => {
      const target = document.querySelector('[data-key=${JSON.stringify(cards[0].key)}] .summary p').firstChild;
      const range = document.createRange();
      range.setStart(target, ${offset});
      range.setEnd(target, ${offset + 6});
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return selection.toString();
    })()`);
    assert.equal(await selectRepeatedWord(0), 'repeat');
    await page.evaluate(`document.querySelector('[data-key=${JSON.stringify(cards[0].key)}] .summary p')
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
    assert.equal(await selectRepeatedWord(14), 'repeat');
    await post(page, { type: 'sendSelectedText', key: cards[0].key, copyLabels: false });
    assert.deepEqual(
      await page.evaluate(`window.__posted.filter((message) => message.type === 'selectedTextHandoff')`),
      [],
      'moving an unchanged spelling inside the turn left the old handoff arm usable',
    );
  } finally {
    await browser.close();
  }
});

test('a compaction summary link keeps Copy Path context without handoff identity', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const compaction = {
      ...payload.cards[0],
      key: 's1:compaction-link',
      kind: 'compaction',
      summaryHtml: '<p><a data-link="../plans/handoff.md#L42">handoff</a></p>',
    };
    await post(page, { ...payload, cards: [compaction] });
    await page.locator(`[data-control=${JSON.stringify(`card:${compaction.key}`)}]`).click();
    const context = await page.locator('a[data-link]').getAttribute('data-vscode-context');
    assert.deepEqual(JSON.parse(context || '{}'), {
      webviewSection: 'arcLink',
      link: '../plans/handoff.md#L42',
      preventDefaultContextMenuItems: true,
    });
  } finally {
    await browser.close();
  }
});

test('Markdown preview links activate by click and Enter while expanded code copies its literal source', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const card = {
      ...toCard(turn({ summary: MARKDOWN_LINK_RESPONSE }), false, NOW),
      summaryHtml: renderRichMarkdown(MARKDOWN_LINK_RESPONSE),
      key: 's1:markdown-preview',
    };
    await post(page, { ...payload, cards: [card] });
    const headline = page.locator('.headline');
    const link = headline.locator('a[data-link]');
    await link.waitFor();
    assert.equal(await link.textContent(), '60-second wait guidance');
    assert.equal(await headline.textContent(), card.headline);
    const head = page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`);
    await page.evaluate('window.__posted.length = 0');
    await link.click();
    await link.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window as any).__posted.length === 2);
    assert.deepEqual(await page.evaluate('window.__posted'), [
      { type: 'openLink', href: 'https://github.com/openai/codex/issues/31935', beside: false },
      { type: 'openLink', href: 'https://github.com/openai/codex/issues/31935', beside: false },
    ]);
    assert.equal(await head.getAttribute('aria-expanded'), 'false');
    await link.evaluate((node) => {
      (window as any).__oldPreview = node;
    });
    await post(page, { type: 'activity', session: card.sessionId, card: { ...card, headlineHtml: undefined } });
    await page.waitForFunction(() => !document.querySelector('.headline a'));
    await page.evaluate('window.__posted.length = 0; window.__oldPreview.click()');
    assert.deepEqual(await page.evaluate('window.__posted'), []);
    await head.click();
    const code = page.locator('.summary pre code.language-markdown');
    await code.waitFor();
    assert.equal((await code.textContent())?.trimEnd(), MARKDOWN_LINK_RESPONSE.split('\n')[1]);
    assert.equal(await page.locator('.summary a').count(), 0);
    await page.evaluate('window.__posted.length = 0');
    await page.locator('.summary button.copy').click();
    await page.waitForFunction(() => (window as any).__posted.some((message: any) => message.type === 'copy'));
    assert.deepEqual(await page.evaluate('window.__posted'), [
      { type: 'copy', text: MARKDOWN_LINK_RESPONSE.split('\n')[1] + '\n' },
    ]);
    const examples = [
      {
        summary: '[✅](https://a.example)[✅](https://b.example) Done',
        expected: 'Done',
        href: 'https://b.example',
        label: 'Done',
      },
      {
        summary: 'A ![&#169;](chart.png) [guide](https://example.com)',
        expected: 'A &#169; guide',
        href: 'https://example.com',
        label: 'guide',
      },
      {
        summary: '<https://example.com/a?x=1&copy;=2>',
        expected: 'https://example.com/a?x=1&copy;=2',
        href: 'https://example.com/a?x=1&copy;=2',
        label: 'https://example.com/a?x=1&copy;=2',
      },
      {
        summary: 'A &#169; [guide](https://example.com/a?x=1&y=2)',
        expected: 'A &#169; guide',
        href: 'https://example.com/a?x=1&y=2',
        label: 'guide',
      },
      {
        summary: 'A &copy; [guide &lt;](https://example.com/a?x=1&y=2)',
        expected: 'A &copy; guide &lt;',
        href: 'https://example.com/a?x=1&y=2',
        label: 'guide &lt;',
      },
      {
        summary: 'Read [guide](https://example.com/guide).  \nNext line.',
        expected: 'Read guide.',
        href: 'https://example.com/guide',
        label: 'guide',
      },
      {
        summary: '[**✅** Done](https://example.com)',
        expected: 'Done',
        href: 'https://example.com',
        label: 'Done',
      },
      {
        summary: '[✅](https://example.com) Done',
        expected: 'Done',
        href: 'https://example.com',
        label: 'Done',
      },
      {
        summary: '**[✅](https://example.com)** **Done**',
        expected: 'Done',
        href: 'https://example.com',
        label: 'Done',
      },
      {
        summary: '```markdown\n<https://example.com/a?x=1&y=2>\n```',
        expected: 'https://example.com/a?x=1&y=2',
        href: 'https://example.com/a?x=1&y=2',
      },
      {
        summary: '```markdown\n&lt; [guide](https://example.com) &gt;\n```',
        expected: '&lt; guide &gt;',
        href: 'https://example.com',
      },
      {
        summary: '```markdown\n[✅ Done](https://example.com)\n```',
        expected: 'Done',
        href: 'https://example.com',
      },
      {
        summary: 'See [wiki](https://en.wikipedia.org/wiki/Function_(mathematics)).',
        expected: 'See wiki.',
        href: 'https://en.wikipedia.org/wiki/Function_(mathematics)',
      },
      {
        summary: String.raw`\[guide](https://example.com) and https://example.org`,
        expected: '[guide](https://example.com) and https://example.org',
        href: 'https://example.org',
      },
      {
        summary: '```markdown\n&lt; example &gt; &amp;lt; &#39; &quot;\n```',
        expected: '&lt; example &gt; &amp;lt; &#39; &quot;',
        href: null,
      },
    ];
    for (const [index, example] of examples.entries()) {
      const edge = {
        ...toCard(turn({ summary: example.summary }), false, NOW),
        summaryHtml: renderRichMarkdown(example.summary),
        key: `s1:markdown-edge-${index}`,
      };
      await post(page, { ...payload, cards: [edge] });
      const edgeHead = page.locator(`[data-control=${JSON.stringify(`card:${edge.key}`)}]`);
      await edgeHead.waitFor();
      assert.equal(await page.locator('.headline').textContent(), example.expected);
      assert.equal(edge.headline, example.expected);
      assert.ok((await edgeHead.getAttribute('aria-label'))?.includes(example.expected));
      const edgeLink = page.locator('.headline a[data-link]');
      assert.equal(await edgeLink.count(), example.href ? 1 : 0);
      if (!example.href) continue;
      assert.equal(await edgeLink.getAttribute('data-link'), example.href);
      assert.equal(JSON.parse((await edgeLink.getAttribute('data-vscode-context'))!).arcLinkBrowser, 'web');
      await edgeLink.dispatchEvent('contextmenu');
      if (example.label) assert.equal(await page.getByRole('link', { name: example.label, exact: true }).count(), 1);
      await page.evaluate('window.__posted.length = 0');
      await edgeLink.click();
      await edgeLink.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => (window as any).__posted.length === 2);
      assert.deepEqual(await page.evaluate('window.__posted'), [
        { type: 'openLink', href: example.href, beside: false },
        { type: 'openLink', href: example.href, beside: false },
      ]);
      assert.equal(await edgeHead.getAttribute('aria-expanded'), 'false');
    }
  } finally {
    await browser.close();
  }
});

test('named response session links activate inside Arc by click and Enter, including tables', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const id = '7390194c-8fea-4b6d-80be-e7e8c7684426';
    const preview = { ...toCard(turn({ summary: SESSION_LINK_RESPONSE }), false, NOW), key: 's1:collapsed-session' };
    await post(page, { ...payload, cards: [preview] });
    const headline = page.locator('.headline a[data-link]');
    const head = page.locator(`[data-control=${JSON.stringify(`card:${preview.key}`)}]`);
    const entries = manifestMenu(JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')));
    const mergedContext = await headline.evaluate((node) => {
      const ancestors = [];
      for (let at: Element | null = node; at; at = at.parentElement) {
        const raw = at.getAttribute('data-vscode-context');
        if (raw) ancestors.unshift(JSON.parse(raw));
      }
      return Object.assign({}, ...ancestors);
    });
    assert.deepEqual(menuGroups(entries, mergedContext).flat(), []);
    await headline.dispatchEvent('contextmenu');
    await page.evaluate('window.__posted.length = 0');
    await headline.click();
    await headline.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window as any).__posted.length === 2);
    assert.deepEqual(await page.evaluate('window.__posted'), [
      { type: 'showSession', session: '01a137a5-3d93-71d0-9492-965abeb0fa32', responseLink: true },
      { type: 'showSession', session: '01a137a5-3d93-71d0-9492-965abeb0fa32', responseLink: true },
    ]);
    assert.equal(await head.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.turn.is-read').count(), 0);
    await headline.evaluate((node) => {
      (window as any).__oldHeadline = node;
    });
    await post(page, { type: 'activity', session: preview.sessionId, card: { ...preview, headlineHtml: undefined } });
    await page.evaluate('window.__posted.length = 0; window.__oldHeadline.click()');
    assert.deepEqual(
      await page.evaluate('window.__posted'),
      [],
      'the removed headline retained its navigation handler',
    );
    const updated = {
      ...preview,
      headlineHtml: preview.headlineHtml!.replace('01a137a5-3d93-71d0-9492-965abeb0fa32', id),
    };
    await post(page, { type: 'activity', session: preview.sessionId, card: updated });
    await headline.click();
    assert.deepEqual(await page.evaluate('window.__posted'), [
      { type: 'showSession', session: id, responseLink: true },
    ]);
    await post(page, {
      type: 'activity',
      session: preview.sessionId,
      card: { ...updated, headlineHtml: updated.headlineHtml.replace(id, 'bad/id') },
    });
    await page.evaluate('window.__posted.length = 0');
    await headline.click();
    assert.deepEqual(await page.evaluate('window.__posted'), []);
    await head.focus();
    await page.keyboard.press('Enter');
    assert.equal(await head.getAttribute('aria-expanded'), 'true');
    for (const summary of [`[✅ Done](arc-session:${id})`, `[✅](arc-session:${id}) Done`]) {
      const marked = { ...toCard(turn({ summary }), false, NOW), key: 's1:marked-session' };
      await post(page, { ...payload, cards: [marked] });
      const link = page.getByRole('link', { name: 'Open session: Done', exact: true });
      assert.equal(await link.count(), 1);
      assert.equal(await link.textContent(), 'Done');
      await page.evaluate('window.__posted.length = 0');
      await link.focus();
      await page.keyboard.press('Enter');
      assert.deepEqual(await page.evaluate('window.__posted'), [
        { type: 'showSession', session: id, responseLink: true },
      ]);
    }
    const card = {
      ...payload.cards[0],
      summaryHtml:
        renderRichMarkdown(
          `[**Claude cache controls**](arc-session:${id})\n\n| Session |\n| --- |\n| [Cache controls](ARC-SESSION:${id}) |`,
        ) +
        `<p><a href="#" data-link="  ArC-SeSsIoN:${id}">Scoped session</a> <a href="#" data-link="arc-session:%zz">Invalid session</a></p>`,
    };
    await post(page, { ...payload, cards: [card] });
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    for (const link of await page.locator('a[data-link]').all()) {
      const context = await link.evaluate((node) => {
        const ancestors = [];
        for (let at: Element | null = node; at; at = at.parentElement) {
          const raw = at.getAttribute('data-vscode-context');
          if (raw) ancestors.unshift(JSON.parse(raw));
        }
        return Object.assign({}, ...ancestors);
      });
      assert.deepEqual(
        menuGroups(entries, { ...context, ...JSON.parse((await link.getAttribute('data-vscode-context'))!) }).flat(),
        [],
      );
      assert.match((await link.getAttribute('aria-label'))!, /Open session:/);
    }
    await page.evaluate('window.__posted.length = 0');
    await page.locator('a[data-link] strong').click();
    await page.locator('table a[data-link]').focus();
    await page.keyboard.press('Enter');
    await page.locator('a[data-link]').filter({ hasText: 'Scoped session' }).click();
    await page.locator('a[data-link]').filter({ hasText: 'Invalid session' }).click();
    assert.deepEqual(await page.evaluate('window.__posted'), [
      { type: 'showSession', session: id, responseLink: true },
      { type: 'showSession', session: id, responseLink: true },
      { type: 'showSession', session: id, responseLink: true },
    ]);
  } finally {
    await browser.close();
  }
});

test('a rendered Markdown table link offers Copy Link for its destination', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = {
      ...payload.cards[0],
      summaryHtml: renderRichMarkdown(
        '| Report | Destination |\n| --- | --- |\n| Weekly | [Open report](https://example.com/reports/weekly?view=full#results) |',
      ),
    };
    await post(page, { ...payload, cards: [card] });
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    const link = page.locator('table a[data-link]');
    await link.dispatchEvent('contextmenu');
    const context = JSON.parse((await link.getAttribute('data-vscode-context')) || '{}');
    assert.equal(context.arcLinkBrowser, 'web');
    assert.equal(context.arcCopyLink, true);
    assert.equal(context.link, 'https://example.com/reports/weekly?view=full#results');
    assert.deepEqual(context.linkDestination, { kind: 'url', url: context.link });
    assert.equal(typeof context.linkMenuToken, 'string');
    assert.equal(context.session, '');
    assert.equal(context.arcTurn, false);
    const armed = await page.evaluate('window.__posted.filter(message => message.type === "armLinkMenu")');
    assert.deepEqual(armed, [
      { type: 'armLinkMenu', token: context.linkMenuToken, destination: context.linkDestination },
    ]);
  } finally {
    await browser.close();
  }
});

test('a non-file summary URI keeps Copy Path context without handoff identity', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = {
      ...payload.cards[0],
      summaryHtml:
        '<p><a data-link="mailto:reader@example.com">mail</a> ' +
        '<a data-link="data:text/plain,hello">data</a> ' +
        '<a data-link="vscode:workbench.action.files.openFile">editor</a> ' +
        '<a data-link="x:foo">one-letter</a> ' +
        '<a data-link="  https://example.com">space-web</a> ' +
        '<a data-link="https://example.com">web</a> ' +
        '<a data-link="https:foo">opaque-https</a> ' +
        '<a data-link="http:/foo">path-http</a></p>',
    };
    await post(page, { ...payload, cards: [card] });
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    const contexts = await page
      .locator('a[data-link]')
      .evaluateAll((links) => links.map((link) => link.getAttribute('data-vscode-context')));
    assert.deepEqual(
      contexts.slice(0, 4).map((context) => JSON.parse(context || '{}')),
      [
        { webviewSection: 'arcLink', link: 'mailto:reader@example.com', preventDefaultContextMenuItems: true },
        { webviewSection: 'arcLink', link: 'data:text/plain,hello', preventDefaultContextMenuItems: true },
        {
          webviewSection: 'arcLink',
          link: 'vscode:workbench.action.files.openFile',
          preventDefaultContextMenuItems: true,
        },
        { webviewSection: 'arcLink', link: 'x:foo', preventDefaultContextMenuItems: true },
      ],
    );
    assert.deepEqual(
      contexts.slice(4).map((raw) => JSON.parse(raw!).arcLinkBrowser ?? null),
      [null, 'web', null, null],
    );
    for (const raw of contexts.slice(4)) {
      const context = JSON.parse(raw!);
      assert.equal(context.session, '');
      assert.equal(context.arcSelection, false);
      assert.equal(context.arcComments, false);
    }
  } finally {
    await browser.close();
  }
});

test('file, diff, and commit controls post one keyed action with editor modifiers', async (t) => {
  // Browser card actions retain their turn key and editor modifiers and post once.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 1350, height: 900 });
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    // The turn that records files, subagents and commits at once, so all three chips are on it.
    const card = payload.cards[LONG_TURN_INDEX];
    const file = (card.files as Array<Record<string, unknown>>)[0];
    const commit = (card.commits as Array<Record<string, unknown>>)[0];
    payload.cards = [card];
    await post(page, payload);
    await page.evaluate(`window.__posted.length = 0`);

    // Each chip holds its own popover open, and the record is drawn inside it.
    const pop = page.locator('#chippop');
    const chip = (metric: string) =>
      page.locator(`[data-key=${JSON.stringify(card.key)}] .statchip[data-metric=${JSON.stringify(metric)}]`);
    await chip('files').click();
    const fileControl = pop.locator(`[data-control=${JSON.stringify(`file:${card.key}:${file.path}`)}]`);
    assert.equal(await fileControl.evaluate((node) => node.tagName), 'BUTTON');
    assert.equal(await fileControl.getAttribute('aria-label'), file.label);
    assert.equal(await fileControl.getAttribute('title'), file.shownPath);
    assert.match((await fileControl.locator('.nums').textContent()) || '', /\+\d+ −\d+/);
    await fileControl.click({ modifiers: ['ControlOrMeta'] });
    await pop.locator(`[data-control=${JSON.stringify(`diff:${card.key}`)}]`).click({ modifiers: ['ControlOrMeta'] });
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'hidden' });
    await chip('commits').click();
    await pop.locator(`[data-control=${JSON.stringify(`commit:${card.key}:${commit.sha}`)}]`).click();
    assert.deepEqual(await page.evaluate(`window.__posted`), [
      { type: 'openFile', key: card.key, path: file.path, beside: true },
      { type: 'openTurnDiff', key: card.key, beside: true },
      { type: 'openCommit', key: card.key, sha: commit.sha, dir: commit.dir, beside: false },
    ]);
    const hashes = ['a123456' + '1'.repeat(33), 'b123456' + '2'.repeat(33)];
    const owners = ['C:/first', 'C:/second'];
    const pairs = hashes.map((objectSha, index) => ({
      ...commit,
      sha: objectSha.slice(0, 7),
      objectSha,
      dir: null,
      subject: 'Recorded ' + index,
      repository: { key: owners[index] + '/.git', root: owners[index], own: false },
    }));
    card.commits = pairs;
    await page.keyboard.press('Escape');
    await post(page, payload);
    await chip('commits').click();
    const shots = path.join(__dirname, '../shots');
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, 'separate-repository-commits-before.png') });
    card.commits = pairs.map((pair, index) => ({ ...pair, dir: owners[index] }));
    await page.keyboard.press('Escape');
    await post(page, payload);
    await chip('commits').click();
    await page.evaluate(`window.__posted.length = 0`);
    for (const [index, hash] of hashes.entries()) {
      const control = pop.locator(`[data-control=${JSON.stringify(`commit:${card.key}:${hash.slice(0, 7)}`)}]`);
      await control.click();
      await control.press('Enter');
      await control.press('Space');
      assert.deepEqual(
        await page.evaluate(`window.__posted.slice(-3)`),
        [0, 1, 2].map(() => ({ type: 'openCommit', key: card.key, sha: hash, dir: owners[index], beside: false })),
      );
    }
    await page.screenshot({ path: path.join(shots, 'separate-repository-commits-after.png') });
  } finally {
    await browser.close();
  }
});

test('a hover on the Files chip reaches a file row the pointer crosses to', async (t) => {
  // Hovering Files exposes file rows that the pointer can enter and open.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 1350, height: 900 });
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = payload.cards[LONG_TURN_INDEX];
    const file = (card.files as Array<Record<string, unknown>>)[0];
    payload.cards = [card];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    await page.evaluate(`window.__posted.length = 0`);

    const pop = page.locator('#chippop');
    await page.locator(`[data-key=${JSON.stringify(card.key)}] .statchip[data-metric="files"]`).hover();
    await pop.waitFor({ state: 'visible' });
    // The hover popover exposes the same dialog controls as the pinned popover.

    assert.equal(await pop.getAttribute('role'), 'dialog');

    // The pointer crosses from the chip onto the row and presses it there.
    const row = pop.locator(`[data-control=${JSON.stringify(`file:${card.key}:${file.path}`)}]`);
    await row.hover();
    assert.equal(await pop.isHidden(), false, 'the popover shut as the pointer crossed into it');
    await row.click();
    assert.deepEqual(await page.evaluate(`window.__posted`), [
      { type: 'openFile', key: card.key, path: file.path, beside: false },
    ]);
  } finally {
    await browser.close();
  }
});

test('the pointer entering the Files popover cancels the close the chip armed', async (t) => {
  // Entering the popover cancels the close timer armed when the pointer leaves its chip.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 1350, height: 900 });
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = payload.cards[LONG_TURN_INDEX];
    payload.cards = [card];
    await post(page, payload);
    const chip = `[data-key=${JSON.stringify(card.key)}] .statchip[data-metric="files"]`;
    const pop = page.locator('#chippop');
    await page.locator(chip).hover();
    await pop.waitFor({ state: 'visible' });

    // Intercept the grace-period close timer and inspect its pending state without advancing wall time.

    await page.evaluate(`(() => {
      const realSet = window.setTimeout;
      const realClear = window.clearTimeout;
      let next = -1;
      window.__grace = {
        armed: [], cleared: [],
        restore() { window.setTimeout = realSet; window.clearTimeout = realClear; },
      };
      window.setTimeout = function (run, delay, ...rest) {
        if (delay !== ${HOVER_GRACE_MS}) { return realSet.call(window, run, delay, ...rest); }
        const id = next--;
        window.__grace.armed.push({ id, run });
        return id;
      };
      window.clearTimeout = function (id) {
        if (typeof id === 'number' && id < 0) { window.__grace.cleared.push(id); return undefined; }
        return realClear.call(window, id);
      };
    })()`);
    const state = () =>
      page.evaluate(`(() => ({
      armed: window.__grace.armed.length,
      cleared: window.__grace.cleared.length,
      shown: !document.getElementById('chippop').hidden,
    }))()`);

    await page.evaluate(
      `document.querySelector(${JSON.stringify(chip)}).dispatchEvent(new PointerEvent('pointerleave'))`,
    );
    assert.deepEqual(
      await state(),
      { armed: 1, cleared: 0, shown: true },
      'the pointer leaving the chip shut the popover outright, so nothing holds it open across the gap',
    );

    await page.evaluate(`document.getElementById('chippop').dispatchEvent(new PointerEvent('pointerenter'))`);
    assert.deepEqual(
      await state(),
      { armed: 1, cleared: 1, shown: true },
      'the pointer reached the popover and the close the chip armed still stands',
    );

    // Leaving the popover arms another close timer. Running its callback closes the popover.

    await page.evaluate(`document.getElementById('chippop').dispatchEvent(new PointerEvent('pointerleave'))`);
    assert.deepEqual(
      await state(),
      { armed: 2, cleared: 1, shown: true },
      'the pointer leaving the popover armed no close of its own',
    );
    await page.evaluate(`window.__grace.armed[1].run()`);
    assert.deepEqual(
      await state(),
      { armed: 2, cleared: 1, shown: false },
      'the armed close ran and left the popover open',
    );
  } finally {
    await page.evaluate(`window.__grace && window.__grace.restore()`);
    await browser.close();
  }
});

test('card stat detail keeps its anchor and removes listeners with its card', async (t) => {
  // Pinned detail retains its anchor across updates. Removing the card disables its detached controls.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    payload.cards = payload.cards.slice(0, 2);
    const first = payload.cards[0];
    const second = payload.cards[1];
    const detail = (first.chips as Array<Record<string, unknown>>).find((chip) => chip.detail)!;
    detail.detail = 'Pinned card detail.';
    detail.detailList = null;
    await post(page, payload);
    const selector = `[data-key=${JSON.stringify(first.key)}] button.statchip.has-detail`;
    await page.locator(selector).first().click();
    await page.evaluate(`window.__cardStat = document.querySelector(${JSON.stringify(selector)})`);

    const changed = { ...second, headline: 'An unrelated card changed.' };
    await post(page, { type: 'activity', session: second.sessionId, card: changed });
    assert.deepEqual(
      await page.evaluate(`(() => ({
      same: window.__cardStat === document.querySelector(${JSON.stringify(selector)}),
      pinned: window.__cardStat.getAttribute('aria-pressed'),
      detail: document.querySelector('#chippop').textContent,
    }))()`),
      { same: true, pinned: 'true', detail: 'Pinned card detail.' },
    );

    await page.evaluate(`(() => { document.body.tabIndex = -1; document.body.focus(); })()`);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(`document.activeElement === window.__cardStat`), true);
    assert.equal(await page.locator('#chippop').isHidden(), true);

    await page.locator(selector).first().click();
    await page.mouse.move(0, 0);
    await post(page, { ...payload, cards: [second] });
    assert.equal(await page.locator('#chippop').isHidden(), true);
    assert.equal(await page.evaluate(`window.__cardStat.isConnected`), false);
    assert.equal(await page.evaluate(`window.__cardStat.getAttribute('aria-pressed')`), 'false');
    assert.equal(await page.locator('[aria-describedby="chippop"]').count(), 0);
    assert.equal(
      await page.evaluate(`(() => {
      window.__cardStat.click();
      return document.querySelector('#chippop').hidden;
    })()`),
      true,
    );
  } finally {
    await browser.close();
  }
});

test('cost chip selection keeps the pinned detail through running activity', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = payload.cards[0];
    const cost = (card.chips as Array<Record<string, unknown>>).find((chip) => String(chip.label).startsWith('$'))!;
    cost.label = '$0.10';
    cost.detail = 'Original cost detail.';
    cost.detailList = {
      entries: [{ label: 'Estimated total', value: '$0.10', lines: ['Original cost detail.'] }],
    };
    payload.cards = [card];
    await post(page, payload);
    const selector = `[data-key=${JSON.stringify(card.key)}] button.statchip.has-detail[data-metric="cost"]`;
    await page.locator(selector).click();
    const selected = await page.evaluate(`(() => {
      const text = document.querySelector('#chippop .chippopsubitem')?.firstChild;
      if (!text) { throw new Error('The cost detail has no selectable text.'); }
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      window.__costChipAnchor = document.querySelector(${JSON.stringify(selector)});
      window.__costChipText = text;
      document.dispatchEvent(new Event('selectionchange'));
      return selection.toString();
    })()`);
    assert.equal(selected, 'Original cost detail.');

    const equivalent = structuredClone(card) as Record<string, unknown>;
    equivalent.activity = [
      ...(card.activity as unknown[]),
      {
        sourceId: 'cost-chip-selection:equivalent',
        kind: 'step',
        status: 'running',
        code: '',
        figure: '',
        since: null,
        line: 'Cost chip selection activity.',
        title: 'Cost chip selection activity.',
      },
    ];
    const equivalentCost = (equivalent.chips as Array<Record<string, unknown>>).find((chip) =>
      String(chip.label).startsWith('$'),
    )!;
    equivalentCost.detailList = structuredClone(cost.detailList);
    await post(page, { type: 'activity', session: card.sessionId, card: equivalent });
    assert.deepEqual(
      await page.evaluate(`(() => ({
      activity: document.body.textContent.includes('Cost chip selection activity.'),
      selected: getSelection().toString(),
      selectedNode: getSelection().anchorNode === window.__costChipText,
      sameButton: document.querySelector(${JSON.stringify(selector)}) === window.__costChipAnchor,
      sameAnchor: document.querySelector('[aria-describedby="chippop"]') === window.__costChipAnchor,
    }))()`),
      {
        activity: true,
        selected: 'Original cost detail.',
        selectedNode: true,
        sameButton: true,
        sameAnchor: true,
      },
    );

    const changed = structuredClone(equivalent);
    const changedCost = (changed.chips as Array<Record<string, unknown>>).find((chip) =>
      String(chip.label).startsWith('$'),
    )!;
    changedCost.label = '$0.20';
    changedCost.detail = 'Newest cost detail.';
    changedCost.detailList = {
      entries: [{ label: 'Estimated total', value: '$0.20', lines: ['Newest cost detail.'] }],
    };
    await post(page, { type: 'activity', session: card.sessionId, card: changed });
    assert.deepEqual(
      await page.evaluate(`(() => ({
      selected: getSelection().toString(),
      selectedNode: getSelection().anchorNode === window.__costChipText,
      sameButton: document.querySelector(${JSON.stringify(selector)}) === window.__costChipAnchor,
      sameAnchor: document.querySelector('[aria-describedby="chippop"]') === window.__costChipAnchor,
      oldDetail: document.querySelector('#chippop').textContent.includes('Original cost detail.'),
      newDetail: document.querySelector('#chippop').textContent.includes('Newest cost detail.'),
    }))()`),
      {
        selected: 'Original cost detail.',
        selectedNode: true,
        sameButton: true,
        sameAnchor: true,
        oldDetail: true,
        newDetail: false,
      },
    );

    await page.evaluate(
      `(() => { getSelection().removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); })()`,
    );
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await page.evaluate(`(() => ({
      oldDetail: document.querySelector('#chippop').textContent.includes('Original cost detail.'),
      newDetail: document.querySelector('#chippop').textContent.includes('Newest cost detail.'),
      sameButton: document.querySelector(${JSON.stringify(selector)}) === window.__costChipAnchor,
      sameAnchor: document.querySelector('[aria-describedby="chippop"]') === window.__costChipAnchor,
    }))()`),
      { oldDetail: false, newDetail: true, sameButton: true, sameAnchor: true },
    );
  } finally {
    await browser.close();
  }
});

// The notes fold under one closed disclosure. A pinned popover reaches it by keyboard and keeps its focus and open state through a redraw.
test('figure notes disclosure is reachable when pinned and keeps focus and open state through a redraw', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = payload.cards[0];
    const costOf = (held: Record<string, unknown>) =>
      (held.chips as Array<Record<string, unknown>>).find((chip) => String(chip.label).startsWith('$'))!;
    const cost = costOf(card);
    cost.label = '$0.10';
    cost.detail = 'Original cost detail.';
    cost.detailList = {
      entries: [{ label: 'Estimated total', value: '$0.10' }],
      footer: ['Some usage could not be priced.'],
      notes: ['Standing note.'],
    };
    payload.cards = [card];
    await post(page, payload);
    const selector = `[data-key=${JSON.stringify(card.key)}] button.statchip.has-detail[data-metric="cost"]`;
    const state = () =>
      page.evaluate(`(() => {
        const pop = document.querySelector('#chippop');
        const figure = document.querySelector(${JSON.stringify(selector)});
        const described = (figure.getAttribute('aria-describedby') || '')
          .split(' ')
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ');
        return {
          role: pop.getAttribute('role'),
          pinned: pop.classList.contains('pinned'),
          described,
          open: pop.querySelector('.chippopnotes')?.open ?? null,
          onSummary: document.activeElement === pop.querySelector('.chippopnotes summary'),
          onFigure: document.activeElement === figure,
        };
      })()`) as Promise<Record<string, unknown>>;
    await page.locator(selector).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.querySelector('#chippop:not([hidden]) .chippopnotes'));
    const pinned = await state();
    assert.equal(pinned.role, 'dialog');
    assert.equal(await page.getByRole('dialog', { name: /\$0\.10/ }).count(), 1, 'the dialog takes its figure name');
    assert.equal(pinned.open, false, 'the notes start closed');
    assert.match(String(pinned.described), /\$0\.10[\s\S]*Some usage could not be priced\./);
    assert.doesNotMatch(String(pinned.described), /Standing note|About these figures/);

    // A control right after the figure takes a native Tab unless the popover claims it.
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).after(document.createElement('button'))`);
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.matches('#chippop .chippopnotes summary') === true);
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector<HTMLDetailsElement>('#chippop .chippopnotes')?.open === true,
    );

    const changed = structuredClone(card) as Record<string, unknown>;
    changed.activity = [
      ...(card.activity as unknown[]),
      {
        sourceId: 'notes-disclosure:redraw',
        kind: 'step',
        status: 'running',
        code: '',
        figure: '',
        since: null,
        line: 'Notes disclosure activity.',
        title: 'Notes disclosure activity.',
      },
    ];
    const changedCost = costOf(changed);
    changedCost.label = '$0.20';
    changedCost.detailList = {
      ...(cost.detailList as object),
      entries: [{ label: 'Estimated total', value: '$0.20' }],
    };
    await post(page, { type: 'activity', session: card.sessionId, card: changed });
    await page.waitForFunction(() => document.querySelector('#chippop')?.textContent?.includes('$0.20') === true);
    const redrawn = await state();
    assert.equal(redrawn.onSummary, true, 'focus stays on the summary through the redraw');
    assert.equal(redrawn.open, true, 'the notes stay open through the redraw');

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#chippop')?.hasAttribute('hidden') === true);
    assert.equal((await state()).onFigure, true, 'Escape returns focus to the figure');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.querySelector('#chippop:not([hidden]) .chippopnotes'));
    assert.equal((await state()).open, true, 'the panel keeps one open state for the notes');

    // A hover shows the closed summary. Pinning that hover drawing restores the open state.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#chippop')?.hasAttribute('hidden') === true);
    await page.locator(selector).hover();
    await page.waitForFunction(() => !!document.querySelector('#chippop:not([hidden]) .chippopnotes'));
    const hovered = await state();
    assert.equal(hovered.pinned, false, 'the hover pinned the popover, so this measures nothing');
    assert.equal(hovered.open, false, 'a hover opens the notes');
    await page.locator(selector).click();
    await page.waitForFunction(() => document.querySelector('#chippop')?.classList.contains('pinned') === true);
    assert.equal((await state()).open, true, 'pinning a hover drawing leaves the notes closed');
  } finally {
    await browser.close();
  }
});

test('cost chip selection drops deferred detail before an immediate newer redraw', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = payload.cards[0];
    const cost = (card.chips as Array<Record<string, unknown>>).find((chip) => String(chip.label).startsWith('$'))!;
    cost.label = '$0.10';
    cost.detail = 'Original cost detail.';
    cost.detailList = { entries: [{ label: 'Estimated total', value: '$0.10', lines: ['Original cost detail.'] }] };
    payload.cards = [card];
    await post(page, payload);
    const selector = `[data-key=${JSON.stringify(card.key)}] button.statchip.has-detail[data-metric="cost"]`;
    await page.locator(selector).click();
    await page.evaluate(`(() => {
      const text = document.querySelector('#chippop .chippopsubitem')?.firstChild;
      if (!text) { throw new Error('The cost detail has no selectable text.'); }
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    })()`);

    const deferred = structuredClone(card) as Record<string, unknown>;
    const deferredCost = (deferred.chips as Array<Record<string, unknown>>).find((chip) =>
      String(chip.label).startsWith('$'),
    )!;
    deferredCost.label = '$0.20';
    deferredCost.detail = 'Deferred cost detail A.';
    deferredCost.detailList = {
      entries: [{ label: 'Estimated total', value: '$0.20', lines: ['Deferred cost detail A.'] }],
    };
    await post(page, { type: 'activity', session: card.sessionId, card: deferred });

    await page.evaluate(`(() => {
      window.__blockSelectionChange = (event) => event.stopImmediatePropagation();
      document.addEventListener('selectionchange', window.__blockSelectionChange, true);
      getSelection().removeAllRanges();
    })()`);
    const immediate = structuredClone(deferred);
    const immediateCost = (immediate.chips as Array<Record<string, unknown>>).find((chip) =>
      String(chip.label).startsWith('$'),
    )!;
    immediateCost.label = '$0.30';
    immediateCost.detail = 'Immediate cost detail B.';
    immediateCost.detailList = {
      entries: [{ label: 'Estimated total', value: '$0.30', lines: ['Immediate cost detail B.'] }],
    };
    await post(page, { type: 'activity', session: card.sessionId, card: immediate });
    assert.deepEqual(
      await page.evaluate(`(() => ({
      collapsed: getSelection().isCollapsed,
      deferred: document.querySelector('#chippop').textContent.includes('Deferred cost detail A.'),
      immediate: document.querySelector('#chippop').textContent.includes('Immediate cost detail B.'),
    }))()`),
      { collapsed: true, deferred: false, immediate: true },
    );

    await page.evaluate(`(() => {
      document.removeEventListener('selectionchange', window.__blockSelectionChange, true);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    assert.deepEqual(
      await page.evaluate(`(() => ({
      deferred: document.querySelector('#chippop').textContent.includes('Deferred cost detail A.'),
      immediate: document.querySelector('#chippop').textContent.includes('Immediate cost detail B.'),
    }))()`),
      { deferred: false, immediate: true },
    );
  } finally {
    await browser.close();
  }
});

test('next-turn cost chip opens cold detail after a closed cache crosses its boundary', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const untilCold = 2_000;
    const coldAt = Number(await page.evaluate('Date.now()')) + untilCold;
    await post(page, nextTurnPayload('warm', coldAt - 3_600_000 + CONSERVATIVE_CACHE_BOUNDARY_MS));
    assert.equal(await page.locator('.cnextturn').getAttribute('data-state'), 'warm');
    await page.clock.fastForward(untilCold + 300);
    assert.equal(await page.locator('.cnextturn').getAttribute('data-state'), 'cold');
    await page.locator('.cnextturnface:not(.is-off) .cnextturnprice').click();
    const detail = (await page.locator('#chippop').textContent()) || '';
    assert.match(detail, /uncached/, `the closed cost chip retained warm detail: ${detail}`);
    assert.match(detail, /With a warm cache/, `the cold cost chip kept the warm comparison: ${detail}`);
    // The request is recent enough to keep the line warm, so only the compaction can turn it cold.
    const recent = coldAt - 10 * 60_000;
    await post(page, nextTurnPayload('warm', recent));
    await page.waitForFunction(() => document.querySelector('.cnextturn')?.getAttribute('data-state') === 'warm');
    await post(page, nextTurnPayload('compacted', recent));
    await page.waitForFunction(() => document.querySelector('.cnextturn')?.getAttribute('data-state') === 'cold');
  } finally {
    await browser.close();
  }
});

test('a long activity update keeps the chosen disclosure and visible row', async (t) => {
  // A long Activity update retains disclosure state and the visible row.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 500, height: 350 });
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    const card = payload.cards[0];
    const base = { kind: 'step', status: 'done', code: '', figure: '', since: null, title: '' };
    card.activity = Array.from({ length: 40 }, (_, index) => ({
      ...base,
      sourceId: `long:${index}`,
      line: `Activity row ${index}`,
      title: `Activity row ${index}`,
    }));
    payload.cards = [card];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}] > .glyph`).click();
    await page.locator(`[data-control=${JSON.stringify(`activity:${card.key}`)}]`).click();
    await page.locator(`[data-control=${JSON.stringify(`activity:${card.key}`)}]`).click();
    const row = page.locator(`[data-key=${JSON.stringify(card.key)}] .actrow`).nth(25);
    await row.scrollIntoViewIfNeeded();
    await row.evaluate((node) => {
      (window as Window & { __activityRow?: Element }).__activityRow = node;
    });
    const top = await row.evaluate((node) => node.getBoundingClientRect().top);

    const updated = {
      ...card,
      activity: [...(card.activity as unknown[]), { ...base, sourceId: 'long:new', line: 'New final row' }],
    };
    await post(page, { type: 'activity', session: card.sessionId, card: updated });
    assert.deepEqual(
      await page.evaluate(`(() => {
      const row = document.querySelectorAll('[data-key=${JSON.stringify(card.key)}] .actrow')[25];
      return {
        same: row === window.__activityRow,
        top: row.getBoundingClientRect().top,
        expanded: document.querySelector('[data-control=${JSON.stringify(`activity:${card.key}`)}]').getAttribute('aria-expanded'),
      };
    })()`),
      { same: true, top, expanded: 'true' },
    );
  } finally {
    await browser.close();
  }
});

test("the session menu button presses the row's own context menu", async (t) => {
  // Pressing the focused menu button raises the session row's context-menu event.

  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = renderPayload() as Payload;
    await post(page, payload);
    const sessionId = payload.cards[0].sessionId;

    await page.evaluate(`(() => {
      window.__contextMenuEvent = null;
      document.querySelector('.sessionrow[data-vscode-context]').addEventListener('contextmenu', (event) => {
        window.__contextMenuEvent = { x: event.clientX, y: event.clientY };
      });
    })()`);
    const button = page.locator(`[data-control=${JSON.stringify(`sessionmenu:${sessionId}`)}]`);
    await button.focus();
    await button.press('Enter');

    assert.notEqual(
      await page.evaluate('window.__contextMenuEvent'),
      null,
      'pressing the drawn menu button raised no contextmenu event on the row that carries data-vscode-context',
    );
  } finally {
    await browser.close();
  }
});

test('turn menus preserve disclosure, selection scope, current context, and focus', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const first = {
      ...payload.cards[0],
      status: 'done',
      live: false,
      summaryHtml: '<p>Selected response from the first turn.</p>',
    };
    const second = {
      ...first,
      key: `${first.sessionId}:menu-other`,
      summaryHtml: '<p>Response from the other turn.</p>',
    };
    payload.cards = [first, second];
    await post(page, payload);
    const host = page.locator(`[data-key=${JSON.stringify(first.key)}]`);
    const head = host.locator('.head');
    const menu = host.locator('.turnmenu');
    const context = async () => JSON.parse((await menu.getAttribute('data-vscode-context')) || '{}');
    await page.evaluate(() => {
      document.addEventListener('contextmenu', (event) => {
        const target = event.target as HTMLElement;
        document.body.dataset.menuTarget = target.dataset.control;
        document.body.dataset.menuCount = String(Number(document.body.dataset.menuCount ?? 0) + 1);
      });
    });
    assert.equal(await menu.getAttribute('aria-haspopup'), 'menu');
    assert.equal(await menu.getAttribute('title'), null);
    assert.equal(await menu.getAttribute('aria-label'), `${CARD_ACTIONS.turnActions}: ${payload.cards[0].label}`);
    assert.equal(await menu.evaluate((node) => node.previousElementSibling?.matches('.head + .turnbookmark')), true);
    assert.equal(await menu.getAttribute('data-vscode-context'), await head.getAttribute('data-vscode-context'));
    for (const key of ['Enter', 'Space', 'Shift+Enter', 'Shift+Space']) {
      await menu.focus();
      await menu.press(key);
      assert.equal(await head.getAttribute('aria-expanded'), 'false');
      assert.equal(await host.evaluate((node) => node.classList.contains('is-read')), false);
    }
    await menu.click({ modifiers: ['Shift'] });
    assert.equal(await head.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('body').getAttribute('data-menu-count'), '5');
    assert.equal(
      await menu.evaluate((node: HTMLElement) => {
        node.blur();
        window.dispatchEvent(new Event('focus'));
        return document.activeElement === node;
      }),
      true,
    );
    await menu.click();
    assert.equal(
      await head.evaluate((node: HTMLElement) => {
        node.focus();
        window.dispatchEvent(new Event('focus'));
        return document.activeElement === node;
      }),
      true,
    );
    assert.equal(await page.locator('body').getAttribute('data-menu-target'), `turnmenu:${first.key}`);
    assert.equal(await page.evaluate(() => (window as any).__posted.some((m: any) => m.type === 'readerRead')), false);
    await head.click();
    await host.locator('.summary p').evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await menu.click();
    assert.equal(await page.evaluate(() => getSelection()?.toString()), 'Selected response from the first turn.');
    assert.equal(await menu.evaluate((node) => document.activeElement === node), true);
    assert.equal((await context()).arcSelection, true);
    assert.ok(
      await page.evaluate(
        (session) => (window as any).__posted.some((m: any) => m.type === 'armSessionMenu' && m.session === session),
        first.sessionId,
      ),
    );
    await post(page, { type: 'sendSelectedText', key: first.key, copyLabels: false });
    assert.equal(
      await page.evaluate(
        () => (window as any).__posted.filter((m: any) => m.type === 'selectedTextHandoff').at(-1)?.key,
      ),
      first.key,
    );
    const otherMenu = page.locator(`[data-control=${JSON.stringify(`turnmenu:${second.key}`)}]`);
    await otherMenu.click();
    await page.evaluate(() => {
      (window as any).__posted.length = 0;
    });
    await post(page, { type: 'sendSelectedText', key: second.key, copyLabels: false });
    assert.equal(
      await page.evaluate(() => (window as any).__posted.some((m: any) => m.type === 'selectedTextHandoff')),
      false,
    );
    await menu.focus();
    await post(page, { type: 'setRead', key: first.key, read: false });
    assert.equal((await context()).webviewSection, 'arcTurnUnreadSummary');
    await post(page, {
      type: 'notes',
      comments: [
        {
          id: 'menu-comment',
          sessionId: first.sessionId,
          turnKey: first.key,
          part: 'summary',
          quote: 'Selected response',
          note: 'Review this response.',
          at: 1,
          turnAt: first.startedAt,
          headline: first.headline,
          sessionTitle: '',
        },
      ],
    });
    assert.equal((await context()).arcComments, true);
    const labeled = payload.rail.find((row) => row.id === first.sessionId)!;
    assert.equal((await context()).sessionLabeled, true);
    labeled.labels = [];
    await post(page, railMessage(payload));
    assert.equal((await context()).sessionLabeled, undefined);
    labeled.labels = ['menu-label'];
    await post(page, railMessage(payload));
    assert.equal((await context()).sessionLabeled, true);
    assert.equal(await menu.getAttribute('data-vscode-context'), await head.getAttribute('data-vscode-context'));
    await page.evaluate(() => {
      getSelection()!.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    payload.cards = [{ ...first, headline: 'Updated response headline.', label: 'Updated turn identity.' }, second];
    await post(page, payload);
    assert.equal(await menu.evaluate((node) => document.activeElement === node), true);
    assert.equal(await menu.getAttribute('aria-label'), `${CARD_ACTIONS.turnActions}: Updated turn identity.`);
    payload.cards[0].label = 'Clock-updated turn identity.';
    await post(page, payload);
    assert.equal(await menu.getAttribute('aria-label'), `${CARD_ACTIONS.turnActions}: Clock-updated turn identity.`);
  } finally {
    await browser.close();
  }
});

test('turn menus cover static and compaction headings while Codex retains complete model identity', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const base = {
      ...payload.cards[0],
      agent: 'Recorded Codex',
      headingAgent: null,
      model: 'GPT-6.1-Terra-Codex',
      effort: 'ultra',
      speed: 'Fast',
      label: 'Recorded Codex GPT-6.1-Terra-Codex ultra Fast',
    };
    payload.cards = [
      base,
      { ...base, key: 's1:missing-model', model: null, headingAgent: 'Codex' },
      {
        ...base,
        key: 's1:other-agent',
        agent: 'Claude',
        headingAgent: null,
        label: 'Claude GPT-6.1-Terra-Codex ultra Fast',
      },
      {
        ...base,
        key: 's1:static',
        duration: '',
        prompt: '',
        summary: '',
        summaryHtml: '',
        saidMessages: [],
        activity: [],
        delegation: '',
        laterPrompts: [],
        dispatched: [],
        errorText: '',
      },
      { ...base, key: 's1:compaction-menu', kind: 'compaction', at: base.startedAt },
    ];
    await post(page, payload);
    for (const card of payload.cards) {
      const host = page.locator(`[data-key=${JSON.stringify(card.key)}]`);
      assert.equal(await host.locator('.turnmenu').count(), 1);
      assert.equal(
        await host.locator('.turnmenu').getAttribute('data-vscode-context'),
        await host.locator('.head').getAttribute('data-vscode-context'),
      );
      assert.equal(await host.locator('.agent').count(), card.headingAgent ? 1 : 0);
      if (card.model) {
        const identity = `${card.agent} ${card.model} ultra Fast`;
        assert.equal(await host.locator('.head .model').textContent(), card.model);
        // A head that opens has a panel hint, so its model has no native title, and its accessible name keeps the identity.
        if (await host.locator('.head').evaluate((node) => node.hasAttribute('data-hint'))) {
          assert.equal(await host.locator('.head .model').getAttribute('title'), null);
          assert.ok((await host.locator('.head').getAttribute('aria-label'))?.includes(identity));
        } else {
          assert.equal(await host.locator('.head .model').getAttribute('title'), identity);
        }
      }
    }
    assert.equal(await page.locator('[data-key="s1:static"] .head').evaluate((node) => node.tagName), 'SPAN');
    assert.deepEqual(await page.locator('[data-key="s1:static"] .head > .sr-only').allTextContents(), [
      'Recorded Codex',
    ]);
    assert.equal(await page.locator('[data-key="s1:static"] .durationfact').count(), 0);
    assert.equal(
      JSON.parse((await page.locator('[data-key="s1:compaction-menu"] .turnmenu').getAttribute('data-vscode-context'))!)
        .arcTurn,
      undefined,
    );
    const exported = await browser.newPage();
    await exported.setContent(
      themed(
        pageHtml().replace(
          'postMessage: (m) => window.__posted.push(m),',
          'readOnly: true, postMessage: (m) => window.__posted.push(m),',
        ),
      ),
    );
    await post(exported, payload);
    assert.equal(await exported.locator('.turnmenu').count(), 0);
    assert.deepEqual(await exported.locator('[data-key="s1:static"] .head > .sr-only').allTextContents(), [
      'Recorded Codex',
    ]);
    assert.equal(await exported.locator('[data-key="s1:static"]').getByRole('heading', { name: /Codex/ }).count(), 1);
    // The gear names no Response section, which the dialog of a saved page leaves out.
    assert.equal(
      await exported.locator('#list .sessionlayout').first().getAttribute('data-hint-detail'),
      'How an open turn shows its subagents, commits, files, and prompt',
    );
    // An unlisted answer in Activity shows whole up to the longer limit of a saved page, and offers no Show all.
    const answer = { kind: 'message', messageKind: 'answer', answerIndex: 0, id: 'answer:1:0', status: 'done' };
    const row = { ...answer, line: '', since: null, summaryHtml: '<p>One line of the answer.</p>'.repeat(10) };
    await post(exported, { ...payload, cards: [{ ...base, status: 'done', replies: undefined, activity: [row] }] });
    await exported.locator('.turn .head').click();
    const said = exported.locator('.turn .actlist .said');
    const drawn = await said.locator('.saidtext').evaluate((node) => ({
      em: node.scrollHeight / parseFloat(getComputedStyle(node).fontSize),
      cut: node.scrollHeight - node.clientHeight,
    }));
    assert.ok(drawn.em > 9 && drawn.em < 36, `the answer is ${drawn.em}em tall, outside the two limits`);
    assert.ok(drawn.cut <= 1, `the stylesheet hides ${drawn.cut}px of the answer`);
    assert.equal(await said.locator('button.more').isVisible(), false);
    // A read-only panel cannot unarchive, so its archived heading draws no button in the pin's place.
    await post(exported, { ...payload, hidden: ['s1'] });
    assert.equal(await exported.locator('#list .sessionrow[data-session="s1"].is-archived').count(), 1);
    assert.equal(await exported.locator('#list .sessionpin').count(), 0);
  } finally {
    await browser.close();
  }
});

interface HeadingPin {
  pinned: boolean;
  pressed: string | null;
  name: string | null;
  hint: string | undefined;
  detail: string | undefined;
  title: string | null;
  blue: boolean;
}

// Read pin presence, pressed state, and notice colour using the page's theme variable.

async function headingPin(page: Page, session: string): Promise<HeadingPin | null> {
  return (await page.evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(`#list [data-control="sessionpin:${session}"]`)});
    if (!node) { return null; }
    const probe = document.createElement('span');
    probe.style.color = 'var(--notice)';
    document.body.append(probe);
    const notice = getComputedStyle(probe).color;
    probe.remove();
    return {
      pinned: node.classList.contains('is-pinned'),
      pressed: node.getAttribute('aria-pressed'),
      name: node.getAttribute('aria-label'),
      hint: node.dataset.hint,
      detail: node.dataset.hintDetail,
      title: node.getAttribute('title'),
      blue: getComputedStyle(node).color === notice,
    };
  })()`)) as HeadingPin | null;
}

function pinView(pinned: boolean, title: string): HeadingPin {
  return {
    pinned,
    pressed: String(pinned),
    name: `${CARD_ACTIONS.railPinHint}: ${title}`,
    hint: pinned ? CARD_ACTIONS.railUnpinHint : CARD_ACTIONS.railPinHint,
    detail: pinned ? undefined : CARD_ACTIONS.railPinDetail,
    title: null,
    blue: pinned,
  };
}

test('one press on the heading pin pins that session alone, and the rail files it under Pinned', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = twoSessionPayload();
    await post(page, payload);
    const titles = new Map(
      await page
        .locator('#list .sessionrow')
        .evaluateAll((rows) =>
          rows.map(
            (row) =>
              [(row as HTMLElement).dataset.session ?? '', row.querySelector('.session .name')?.textContent ?? ''] as [
                string,
                string,
              ],
          ),
        ),
    );
    assert.deepEqual([...titles.keys()], ['s1', 's2'], 'the fixture no longer draws two headings');
    const view = (session: string, pinned: boolean) => pinView(pinned, titles.get(session) ?? '');
    assert.deepEqual(await headingPin(page, 's1'), view('s1', false));
    assert.deepEqual(await headingPin(page, 's2'), view('s2', false));

    await page.evaluate(`window.__posted.length = 0`);
    await page.locator('#list [data-control="sessionpin:s1"]').click();
    await page.evaluate(SETTLED);
    assert.deepEqual(await headingPin(page, 's1'), view('s1', true), 'a press on the heading pin left it unpinned');
    assert.deepEqual(
      await headingPin(page, 's2'),
      view('s2', false),
      'pinning one session turned another heading blue',
    );
    assert.ok(
      await page.evaluate(
        `window.__posted.some((m) => m.type === 'sessionMembership' && m.action === 'pin' && m.session === 's1')`,
      ),
      'the heading pin never asked the host to pin the session',
    );
    // The blue is the heading's only pinned mark, so the pointer over it keeps it.
    await page.locator('#list [data-control="sessionpin:s1"]').hover();
    assert.equal((await headingPin(page, 's1'))?.blue, true, 'the pinned mark went grey under the pointer');

    // The host answers the pin with a rail message that files the session under Pinned.
    const pinnedPayload = renderPayload([], [], [], [], [], ['s1']) as Payload;
    await post(page, { ...railMessage(pinnedPayload), stats: payload.stats });
    assert.ok(
      (await page.locator(`.railrow[data-rail-bucket="${RAIL_FOLDS.top}"] [data-control="rail:s1"]`).count()) > 0,
      'the rail does not show the pinned session under Pinned',
    );
    assert.deepEqual(await headingPin(page, 's1'), view('s1', true), 'the host answer turned the heading pin grey');

    await page.locator('#list [data-control="sessionpin:s1"]').click();
    await page.evaluate(SETTLED);
    assert.deepEqual(await headingPin(page, 's1'), view('s1', false), 'a second press left the session pinned');
    assert.ok(
      await page.evaluate(
        `window.__posted.some((m) => m.type === 'sessionMembership' && m.action === 'unpin' && m.session === 's1')`,
      ),
      'the heading pin never asked the host to unpin the session',
    );
  } finally {
    await browser.close();
  }
});

test('the heading pin follows a pin made from the rail, its P key or the menu, and an archived session draws Unarchive in its place', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    await post(page, renderPayload());
    await page.evaluate('window.__posted.length = 0');
    const pressed = async () => (await headingPin(page, 's1'))?.pressed;

    await page.locator('[data-control="rail:s1"]').first().hover();
    await page.locator('[data-control="railpin:s1"]').first().click();
    await page.evaluate(SETTLED);
    assert.equal(await pressed(), 'true', 'a pin from the rail left the heading pin grey');
    // The menu's Pin and Unpin rows reach the panel as this host message.
    await post(page, { type: 'setSessionPinned', session: 's1', pinned: false });
    assert.equal(await pressed(), 'false', 'an unpin from the menu left the heading pin blue');
    await page.locator('[data-control="rail:s1"]').first().focus();
    await page.keyboard.press('p');
    await page.evaluate(SETTLED);
    assert.equal(await pressed(), 'true', "the rail's P key left the heading pin grey");
    await post(page, { type: 'setSessionPinned', session: 's1', pinned: false });
    await post(page, { type: 'setSessionPinned', session: 's1', pinned: true });
    assert.equal(await pressed(), 'true', 'a pin from the menu left the heading pin grey');

    assert.deepEqual(
      await page.evaluate(
        `window.__posted.filter(message => message.type === 'sessionMembership' || message.type === 'saveState')`,
      ),
      [
        { type: 'sessionMembership', action: 'pin', session: 's1', openPinned: true },
        { type: 'sessionMembership', action: 'unpin', session: 's1' },
        { type: 'sessionMembership', action: 'pin', session: 's1', openPinned: true },
        { type: 'sessionMembership', action: 'unpin', session: 's1' },
        { type: 'sessionMembership', action: 'pin', session: 's1' },
      ],
    );
    const heading = page.locator('#list .sessionrow[data-session="s1"]');
    const pin = heading.locator('[data-control="sessionpin:s1"]');
    await pin.focus();
    assert.equal(await pin.evaluate((node) => node.tabIndex), 0);
    // Archiving turns the focused pin into Unarchive. The button keeps focus and the one timeline stop.
    const unarchive = heading.locator('[data-control="sessionunarchive:s1"]');
    const holdsFocus = (node: Element) => node === document.activeElement && (node as HTMLElement).tabIndex === 0;
    await post(page, { type: 'setSessionArchived', session: 's1', archived: true });
    assert.equal(await headingPin(page, 's1'), null, "an archived session's heading still draws a pin");
    assert.equal(await heading.evaluate((node) => node.classList.contains('is-archived')), true);
    assert.deepEqual(
      await unarchive.evaluate((node) => ({
        tag: node.tagName,
        type: node.getAttribute('type'),
        name: node.getAttribute('aria-label'),
        hint: (node as HTMLElement).dataset.hint,
        detail: (node as HTMLElement).dataset.hintDetail,
        pressed: node.getAttribute('aria-pressed'),
      })),
      {
        tag: 'BUTTON',
        type: 'button',
        name: `${CARD_ACTIONS.unarchiveSessionHint}: ${await heading.locator('.session .name').textContent()}`,
        hint: CARD_ACTIONS.unarchiveSessionHint,
        detail: CARD_ACTIONS.unarchiveSessionDetail,
        pressed: null,
      },
    );
    assert.equal(await unarchive.evaluate(holdsFocus), true, 'archive moved focus off the pressed pin');
    assert.equal(
      await page
        .locator('#list')
        .locator(ROVING_SELECTOR)
        .evaluateAll(
          (nodes) =>
            nodes.filter((node) => (node as HTMLElement).tabIndex === 0 && node.getClientRects().length > 0).length,
        ),
      1,
    );
    // An unarchive from another surface keeps focus on the same button.
    await post(page, { type: 'setSessionArchived', session: 's1', archived: false });
    assert.equal((await headingPin(page, 's1'))?.pressed, 'false');
    assert.equal(await heading.evaluate((node) => node.classList.contains('is-archived')), false);
    assert.equal(await pin.evaluate(holdsFocus), true, 'unarchive moved focus off the button');
    // A press on Unarchive asks the host once and brings back the unpinned pin.
    await post(page, { type: 'setSessionArchived', session: 's1', archived: true });
    await page.evaluate('window.__posted.length = 0');
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    assert.deepEqual(await page.evaluate(`window.__posted.filter(message => message.type === 'sessionMembership')`), [
      { type: 'sessionMembership', action: 'unarchive', session: 's1' },
    ]);
    assert.equal(await unarchive.count(), 0);
    assert.equal((await headingPin(page, 's1'))?.pressed, 'false');
    assert.equal(await pin.evaluate(holdsFocus), true, 'a press on Unarchive lost focus');
    const prompt = page.locator('#prompt');
    await prompt.focus();
    await post(page, { type: 'setSessionArchived', session: 's1', archived: true });
    assert.equal(
      await prompt.evaluate((node) => node === document.activeElement),
      true,
      'archive moved focus out of the Prompt box',
    );
    assert.equal(await heading.locator('[tabindex="0"]').count(), 1, 'archive lost the unfocused heading stop');
    await post(page, { type: 'setSessionArchived', session: 's1', archived: false });
    await pin.focus();
    assert.equal(await pin.evaluate((node) => node === document.activeElement && node.tabIndex === 0), true);
    await post(page, { type: 'setSessionArchived', session: 's1', archived: true });
    await post(page, renderPayload(['s1']));
    assert.equal(
      await page.locator('#list .sessionrow[data-session="s1"]').count(),
      1,
      'the archived session drew no heading, so this measures nothing',
    );
    assert.equal(await headingPin(page, 's1'), null, "an archived session's heading draws a pin on a fresh render");
    assert.equal(await unarchive.count(), 1, "an archived session's heading lost Unarchive on a fresh render");
  } finally {
    await browser.close();
  }
});

test('the heading pin follows a pin made while a comment editor holds a same-session replacement', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const { payload } = twoSessionViews();
    await post(page, payload);
    const key = payload.cards[0].key;
    const opened = await page.evaluate(`(async () => {
      const card = document.querySelector('[data-key=${JSON.stringify(key)}]');
      if (card.querySelector('.body').hidden) {
        card.querySelector('.head').click();
        await ${SETTLED};
      }
      const range = document.createRange();
      range.selectNodeContents(card.querySelector('.summary p'));
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      await ${SETTLED};
      document.querySelector('.quotebar button').click();
      await ${SETTLED};
      const area = document.querySelector('.quoteslot .notearea');
      area.value = 'A draft the reader is still writing.';
      area.dispatchEvent(new Event('input', { bubbles: true }));
      return !!document.querySelector('.noteedit');
    })()`);
    assert.equal(opened, true, 'the comment editor did not open, so no view is held');
    await post(page, { ...payload, cards: payload.cards.slice(1) });
    const held = payload.cards.map((card) => card.key);
    assert.deepEqual(await drawnKeys(page), held, 'the comment editor held nothing back, so this measures nothing');
    const pressed = (value: string) =>
      page.waitForFunction(
        `document.querySelector('#list [data-control="sessionpin:s1"]')?.getAttribute('aria-pressed') === ${JSON.stringify(value)}`,
        undefined,
        { timeout: 5_000 },
      );

    await page.locator('#list [data-control="sessionpin:s1"]').click();
    await pressed('true').catch(() => assert.fail('a press on the heading pin under a held view left it unpinned'));
    assert.deepEqual(
      await headingPin(page, 's1'),
      pinView(true, await page.locator('#list [data-control="session:s1"] .name').innerText()),
    );
    await post(page, { type: 'setSessionPinned', session: 's1', pinned: false });
    await pressed('false').catch(() =>
      assert.fail('an unpin from the menu under a held view left the heading pin blue'),
    );
    await page.locator('[data-control="railpin:s1"]').first().click({ force: true });
    await pressed('true').catch(() => assert.fail('a pin from the rail under a held view left the heading pin grey'));

    assert.deepEqual(await drawnKeys(page), held, 'the pin drew the view the comment editor was holding back');
    assert.equal(await page.locator('.noteedit').count(), 1, 'the pin closed the comment editor');
  } finally {
    await browser.close();
  }
});

test('heading read and membership context survive reversals while a comment holds a replacement and after release', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    payload.rail = payload.rail.map((row) => ({
      ...row,
      newestTurnAt: Math.max(
        ...payload.cards.filter((card) => card.sessionId === row.id).map((card) => Number(card.startedAt)),
      ),
    }));
    await post(page, payload);
    const key = payload.cards[0].key;
    const opened = await page.evaluate(`(async () => {
      const card = document.querySelector('[data-key=${JSON.stringify(key)}]');
      if (card.querySelector('.body').hidden) { card.querySelector('.head').click(); await ${SETTLED}; }
      const range = document.createRange(); range.selectNodeContents(card.querySelector('.summary p'));
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange')); await ${SETTLED};
      document.querySelector('.quotebar button').click(); await ${SETTLED};
      const area = document.querySelector('.quoteslot .notearea'); area.value = 'Keep this comment draft.';
      area.dispatchEvent(new Event('input', { bubbles: true }));
      return !!document.querySelector('.noteedit');
    })()`);
    assert.equal(opened, true);
    const next = structuredClone(payload);
    next.sessions[0].fullLabel = 'Replacement session title';
    next.sessions[0].label = 'Replacement session title';
    next.cards[0].headline = 'Replacement turn headline';
    next.cards[0].sessionTitle = 'Replacement session title';
    await post(page, next);
    const heading = page.locator('.sessionrow[data-session="s1"]');
    assert.notEqual(await heading.locator('button.session .name').textContent(), 'Replacement session title');
    // This check compares the read and membership context alone. The turn entries follow open turns, and marking a turn unread closes it.
    const context = () =>
      heading.evaluate((node) => {
        const parsed = JSON.parse((node as HTMLElement).dataset.vscodeContext!) as Record<string, unknown>;
        delete parsed.sessionTurnsShut;
        delete parsed.sessionTurnsOpen;
        return parsed;
      });
    const initialContext = await context();
    for (const value of [false, true, false, true]) {
      await post(page, { type: 'setSessionRead', session: 's1', read: value });
      assert.deepEqual(await context(), { ...initialContext, sessionRead: value ? 'read' : 'unread' });
      assert.equal(await page.locator('.noteedit').count(), 1);
    }
    const heldKeys = await drawnKeys(page);
    const heldTitle = await heading.locator('button.session .name').textContent();
    const heldStats = await heading.locator('.sessionstats').textContent();
    const readContext = await context();
    for (const pinned of [true, false, true]) {
      await post(page, { type: 'setSessionPinned', session: 's1', pinned });
      assert.deepEqual(await context(), { ...readContext, sessionPinned: pinned });
    }
    for (const archived of [true, false, true, false]) {
      await post(page, { type: 'setSessionArchived', session: 's1', archived });
      assert.deepEqual(await context(), {
        ...readContext,
        sessionPinned: false,
        webviewSection: archived ? 'arcSessionArchived' : 'arcSessionLive',
      });
      assert.equal(await heading.locator('button.session .name').textContent(), heldTitle);
      assert.equal(await heading.locator('.sessionstats').textContent(), heldStats);
      assert.deepEqual(await drawnKeys(page), heldKeys);
      assert.equal(await page.locator('.quoteslot .notearea').inputValue(), 'Keep this comment draft.');
    }
    await page.locator('.quoteslot .notearea').press('Escape');
    await page.evaluate(`getSelection().removeAllRanges(); document.dispatchEvent(new Event('selectionchange'));`);
    await page.evaluate(SETTLED);
    assert.equal(await heading.locator('button.session .name').textContent(), 'Replacement session title');
    for (const archived of [true, false, true, false]) {
      await post(page, { type: 'setSessionArchived', session: 's1', archived });
      assert.deepEqual(await context(), {
        ...readContext,
        sessionPinned: false,
        webviewSection: archived ? 'arcSessionArchived' : 'arcSessionLive',
      });
      assert.equal(await heading.locator('button.session .name').textContent(), 'Replacement session title');
    }
    for (const value of [false, true, false]) {
      await post(page, { type: 'setSessionRead', session: 's1', read: value });
      assert.deepEqual(await context(), { ...initialContext, sessionRead: value ? 'read' : 'unread' });
    }
  } finally {
    await browser.close();
  }
});

test('the session cost popover leads with its warning, splits into sections, shows its tabs on hover, and moves between tabs by arrow key', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    for (const width of [1350, 340]) {
      await page.setViewportSize({ width, height: 900 });
      await post(page, waitWarningPayload());
      await page.locator('.sessionstats [data-metric="cost"]').click();
      const pop = page.locator('.chippop.pinned');
      await pop.waitFor();
      const shape = await pop.evaluate((node) => ({
        lead: Array.from(node.children)
          .slice(0, 3)
          .map((child) => child.className),
        rowEnds: Array.from(node.querySelectorAll('.costrow:not(.costhead)')).map(
          (row) => row.lastElementChild?.className,
        ),
        sections: Array.from(node.querySelectorAll('[role="tabpanel"]')).map((panel) =>
          Array.from(panel.querySelectorAll('.costhead .costrole')).map((role) => role.textContent),
        ),
      }));
      assert.deepEqual(shape.lead, ['chippophead', 'line chippopwarning', 'split'], `${width}`);
      assert.ok(shape.rowEnds.length > 0);
      // Each row's bar sits under its name, dollars and percent.
      for (const end of shape.rowEnds) assert.equal(end, 'sbbar context-meter');
      // Both tabs draw the Main agent and Delegated sections.
      assert.deepEqual(shape.sections, [
        ['Main agent GPT-6.1-Sol', 'Delegated 3 agents'],
        ['Main agent GPT-6.1-Sol', 'Delegated 3 agents'],
      ]);
      // Each tab draws one row per figure: three usage categories and two delegated models, then
      // the five merged main agent tool rows and four delegated tool rows.
      assert.deepEqual(
        await pop.evaluate((node) =>
          Array.from(node.querySelectorAll('[role="tabpanel"]')).map(
            (panel) => panel.querySelectorAll('.costrow:not(.costhead)').length,
          ),
        ),
        [5, 9],
        `${width}`,
      );
      const selected = () =>
        pop.evaluate((node) => ({
          tab: node.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
          focused: document.activeElement?.getAttribute('aria-selected') === 'true',
          shown: Array.from(node.querySelectorAll<HTMLElement>('[role="tabpanel"]'))
            .filter((panel) => !panel.hidden)
            .map((panel) => panel.getAttribute('aria-labelledby')),
        }));
      // Each part the figure's description names: a tab panel by its tab, or another shown part.
      const described = () =>
        page.locator('.sessionstats [data-metric="cost"]').evaluate((figure) =>
          (figure.getAttribute('aria-describedby') ?? '')
            .split(' ')
            .filter(Boolean)
            .map((id) => {
              const part = document.getElementById(id);
              if (!part) return 'missing';
              if (part.hidden) return 'hidden';
              if (part.matches('.poptabs')) return 'strip';
              return part.getAttribute('role') === 'tabpanel' ? part.getAttribute('aria-labelledby') : 'part';
            }),
        );
      assert.deepEqual(
        (await described()).filter((part) => part !== 'part'),
        [`${await pop.getAttribute('id')}costtab-0`],
        `${width}`,
      );
      // Tab from the pinned figure enters the strip at the selected tab.
      await page.locator('.sessionstats [data-metric="cost"]').focus();
      await page.keyboard.press('Tab');
      assert.deepEqual(await selected(), {
        tab: 'Usage',
        focused: true,
        shown: [`${await pop.getAttribute('id')}costtab-0`],
      });
      for (const [key, tab] of [
        ['ArrowRight', 'Tools'],
        ['ArrowRight', 'Usage'],
        ['ArrowLeft', 'Tools'],
        ['Home', 'Usage'],
        ['End', 'Tools'],
      ]) {
        await page.keyboard.press(key);
        const now = await selected();
        assert.equal(now.tab, tab, key);
        assert.equal(now.focused, true, key);
        assert.equal(now.shown.length, 1, key);
      }
      // A press on a tab selects it and keeps the popover pinned.
      await pop.locator('[role="tab"]', { hasText: 'Tools' }).click();
      assert.equal(await page.locator('.chippop.pinned').count(), 1, 'a press on a tab closed the popover');
      assert.equal((await selected()).tab, 'Tools');
      // The figure's description names the shown panel, never the strip or a hidden panel.
      assert.deepEqual(
        (await described()).filter((part) => part !== 'part'),
        [`${await pop.getAttribute('id')}costtab-1`],
        `${width}`,
      );
      // Escape closes the pinned popover as before, and the next pin starts on Usage.
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.chippop.pinned'));
      await page.locator('.sessionstats [data-metric="cost"]').click();
      await pop.waitFor();
      assert.equal((await selected()).tab, 'Usage');
      // A press on a tab while the figure holds focus keeps the popover pinned.
      await pop.locator('[role="tab"]', { hasText: 'Tools' }).click();
      assert.equal(await page.locator('.chippop.pinned').count(), 1, 'a press from the figure closed the popover');
      assert.equal((await selected()).tab, 'Tools');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.chippop.pinned'));
      // A hover shows the strip on Usage. A press on a tab pins the popover on that tab.
      await page.mouse.move(0, 0);
      await page.locator('.sessionstats [data-metric="cost"]').hover();
      const hovered = page.locator('.chippop:not([hidden]):not(.pinned)');
      const hoverTools = hovered.locator('.poptabs [role="tab"]', { hasText: 'Tools' });
      await hoverTools.waitFor();
      assert.equal(await hovered.locator('[role="tab"][aria-selected="true"]').textContent(), 'Usage', `${width}`);
      // Only the tab strip takes pointer input in a hover popover. The notes stay closed to a press.
      assert.deepEqual(
        await hovered.evaluate((node) => {
          const input = (part: Element | null) => part && getComputedStyle(part).pointerEvents;
          return [
            input(node),
            input(node.querySelector('.poptabs')),
            input(node.querySelector('.chippopnotes summary')),
          ];
        }),
        ['none', 'auto', 'none'],
        `${width}`,
      );
      await hoverTools.click();
      await pop.waitFor();
      assert.equal((await selected()).tab, 'Tools', `${width}`);
      assert.equal((await selected()).shown.length, 1, `${width}`);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.chippop.pinned'));
      await page.mouse.move(0, 0);
    }
    // A taller tab places the popover again. A turn popover whose Usage tab fits below its figure
    // stays inside the viewport when its Tools tab needs the room above.
    const figure = page.locator('article.turn button.statchip[data-metric="cost"]').first();
    const pop = page.locator('.chippop.pinned');
    const box = () =>
      pop.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: rect.height, inner: window.innerHeight };
      });
    const figureBottom = () => figure.evaluate((node) => node.getBoundingClientRect().bottom);
    await page.setViewportSize({ width: 1350, height: 900 });
    await figure.click();
    await pop.waitFor();
    const usage = await box();
    await pop.locator('[role="tab"]', { hasText: 'Tools' }).click();
    const tools = await box();
    assert.ok(tools.height > usage.height + 12, `the Tools tab is ${tools.height}px against Usage ${usage.height}px`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.chippop.pinned'));
    // The viewport leaves the Usage tab just enough room below the figure.
    await page.setViewportSize({ width: 1350, height: Math.ceil((await figureBottom()) + 12 + usage.height) + 2 });
    await figure.click();
    await pop.waitFor();
    const fitted = await box();
    assert.ok(
      fitted.top > (await figureBottom()) && fitted.bottom <= fitted.inner,
      'Usage no longer fits below the figure',
    );
    await pop.locator('[role="tab"]', { hasText: 'Tools' }).click();
    const placed = await box();
    assert.ok(
      placed.bottom <= placed.inner,
      `the Tools tab ends at ${placed.bottom}px in a ${placed.inner}px viewport`,
    );
  } finally {
    await page.close();
  }
});

// Past three delegated models the rest wait behind the expander. A press in a hover pins the
// popover, and the open state holds through an update until the popover closes.
test('the Delegated section folds models past the third behind the View more expander', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    await page.setViewportSize({ width: 1350, height: 900 });
    const payload = waitWarningPayload('five');
    await post(page, payload);
    const figure = page.locator('.sessionstats [data-metric="cost"]');
    const state = () =>
      page.evaluate(() => {
        const pop = document.querySelector<HTMLElement>('.chippop:not([hidden])');
        const section = pop?.querySelectorAll('.costgrid:not([hidden]) .costsection')[1];
        return {
          pinned: Boolean(pop?.classList.contains('pinned')),
          shown: Array.from(section?.querySelectorAll<HTMLElement>('.costrow:not(.costhead)') ?? [])
            .filter((row) => !row.hidden)
            .map((row) => row.querySelector('.context-category-label')?.textContent),
          summary: section?.querySelector('.costmore summary')?.textContent,
          open: section?.querySelector('details')?.open,
        };
      });
    await figure.hover();
    await page.locator('.chippop:not([hidden]) .costmore summary').waitFor();
    assert.deepEqual(await state(), {
      pinned: false,
      shown: ['Model not recorded', 'GPT-6.1-Sol', 'Opus 5.5'],
      summary: 'View 2 more models',
      open: false,
    });
    await page.locator('.chippop:not([hidden]) .costmore summary').click();
    const opened = await state();
    assert.equal(opened.pinned, true, 'a press on the expander in a hover pins the popover');
    assert.equal(opened.shown.length, 5);
    assert.deepEqual([opened.summary, opened.open], ['Show fewer models', true]);
    await post(page, payload);
    assert.equal((await state()).shown.length, 5, 'an update closed the expander');
    // A changed payload redraws the popover, and the expander keeps the keyboard focus.
    await page.locator('.chippop.pinned .costmore summary').focus();
    const updated = structuredClone(payload) as {
      stats: Record<
        string,
        { metric: string; detailList?: { cost?: { sections: { facts?: { parts: string[] } }[] } } }[]
      >;
    };
    const facts = updated.stats.s1.find((stat) => stat.metric === 'cost')?.detailList?.cost?.sections[1]?.facts;
    assert.ok(facts, 'the fixture has a Delegated fact line');
    facts.parts.push('updated');
    await post(page, updated);
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('.chippop.pinned .costfacts')).some((line) =>
        line.textContent?.endsWith('· updated'),
      ),
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.matches('.chippop.pinned .costmore summary') ?? false),
      true,
      'a redraw took the focus from the expander',
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.chippop.pinned'));
    await figure.click();
    await page.locator('.chippop.pinned .costmore summary').waitFor();
    assert.equal((await state()).summary, 'View 2 more models', 'a new pin opens with the expander closed');
  } finally {
    await page.close();
  }
});

// The context figure's Subagent results rows past the third wait behind the View more expander.
// Tab reaches the expander in a pinned popover, and the figure's description names the shown rows.
test('the Subagent results expander takes a Tab stop and the description follows the shown rows', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    await page.setViewportSize({ width: 1350, height: 900 });
    await post(page, statPopoverPayload('many'));
    const selector = '.chips .statchip[data-metric="context"]';
    const state = () =>
      page.evaluate((figureSelector) => {
        const pop = document.querySelector<HTMLElement>('#chippop');
        const figure = document.querySelector<HTMLElement>(figureSelector);
        // The described text, without the parts a closed expander hides.
        const shownText = (node: Node): string =>
          node instanceof HTMLElement && node.hidden
            ? ''
            : node.nodeType === Node.TEXT_NODE
              ? (node.textContent ?? '')
              : Array.from(node.childNodes).map(shownText).join(' ');
        const described = (figure?.getAttribute('aria-describedby') ?? '')
          .split(' ')
          .map((id) => document.getElementById(id))
          .map((node) => (node ? shownText(node) : ''))
          .join(' ');
        const rows = Array.from(pop?.querySelectorAll<HTMLElement>('.sharerows .costrow') ?? []);
        return {
          pinned: Boolean(pop?.classList.contains('pinned')),
          shown: rows.filter((row) => !row.hidden).length,
          summary: pop?.querySelector('.sharerows .costmore summary')?.textContent,
          onSummary: document.activeElement === pop?.querySelector('.sharerows .costmore summary'),
          first: described.includes('Survey every caller of renderPayload'),
          fourth: described.includes('Read the oversized tool output'),
        };
      }, selector);
    await page.locator(selector).first().focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.querySelector('#chippop.pinned .sharerows .costmore summary'));
    assert.deepEqual(await state(), {
      pinned: true,
      shown: 3,
      summary: 'View 9 more subagents',
      onSummary: false,
      first: true,
      fourth: false,
    });
    // The expander is the first Tab stop in the pinned popover.
    await page
      .locator(selector)
      .first()
      .evaluate((figure) => figure.after(document.createElement('button')));
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement?.matches('#chippop .sharerows .costmore summary') === true);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() =>
      document.querySelector('#chippop .sharerows .costmore details')?.hasAttribute('open'),
    );
    assert.deepEqual(await state(), {
      pinned: true,
      shown: 12,
      summary: 'Show fewer subagents',
      onSummary: true,
      first: true,
      fourth: true,
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => !document.querySelector('#chippop .sharerows .costmore details')?.hasAttribute('open'),
    );
    const closed = await state();
    assert.deepEqual([closed.shown, closed.summary, closed.fourth], [3, 'View 9 more subagents', false]);
  } finally {
    await page.close();
  }
});

test('cache-write warnings share cost faces and retain pinned detail through updates', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const payload = cacheWriteWarningPayload() as Payload;
    for (const width of [1350, 340]) {
      await page.setViewportSize({ width, height: 900 });
      await post(page, payload);
      await page.evaluate((minimum) => {
        document.getElementById('rail')!.style.flexBasis = `${minimum}px`;
      }, RAIL_WIDTH_MIN);
      await page.evaluate(SETTLED);
      const faces = await page.evaluate<
        Array<{
          text: string;
          signs: number;
          hidden: string;
          tabIndex: number;
          name: string;
          overflow: number;
        }>
      >(`(() => {
        const selectors = ['.sessionstats', '#list .turn .chips', '[data-control="rail:s1"] .railstats'];
        return selectors.map((selector) => {
          const chip = document.querySelector(selector + ' [data-metric="cost"]');
          const sign = chip?.querySelector('.statwarningsign');
          return { text: chip?.textContent, signs: chip?.querySelectorAll('.statwarningsign').length,
            hidden: sign?.getAttribute('aria-hidden'), tabIndex: sign?.tabIndex,
            name: chip?.getAttribute('aria-label'),
            overflow: chip ? chip.scrollWidth - chip.clientWidth : null };
        });
      })()`);
      for (const face of faces) {
        assert.equal(face.signs, 1);
        assert.equal(face.hidden, 'true');
        assert.equal(face.tabIndex, -1);
        assert.match(face.text, /^\u26a0\ufe0e\$508$/);
        assert.ok(face.overflow <= 1, `cost figure clips at ${width}px`);
      }
      assert.match(faces[0].name, /Low cache reuse in this session/);
      assert.match(faces[1].name, /Low cache reuse in this session/);
      assert.match(
        (await page.locator('[data-control="rail:s1"]').getAttribute('aria-label')) || '',
        /Low cache reuse in this session/,
      );
      const chip = page.locator('.sessionstats [data-metric="cost"]');
      await chip.focus();
      await page.keyboard.press('Enter');
      assert.equal(await chip.getAttribute('aria-pressed'), 'true');
      // The warning leads the cost popover under its head, with one sign of its own.
      const first = page.locator('#chippop > .chippopwarning').first();
      assert.match(
        (await first.textContent()) || '',
        /Low cache reuse in this session.*\$503 of \$508 went to cache writes/s,
      );
      assert.equal(await first.locator('.statwarningsign').count(), 1);
      // The low cached share takes the warning tone. Its sign is a CSS mark screen readers skip,
      // so hidden words carry the warning to them.
      const low =
        'Less than 80% of input served from cache across at least five model requests and $0.50 of estimated input cost.';
      const facts = page.locator('#chippop .costgrid:not([hidden]) .costfacts').first();
      assert.equal(await facts.textContent(), `594 requests · 3% cached, warning: ${low} · 159k average input`);
      const cached = facts.locator('.chippopcachehit.is-warning');
      // The fragment's hover text covers the line's, so it keeps the line's token counts after the warning.
      const counts = (await facts.getAttribute('title')) || '';
      assert.match(counts, /input tokens served from the cache\. .* input tokens per request on average\.$/);
      assert.equal(await cached.getAttribute('title'), `${low}\n${counts}`);
      assert.equal(await cached.locator('.sr-only').textContent(), `, warning: ${low}`);
      assert.equal(await cached.evaluate((node) => getComputedStyle(node, '::before').content), '"⚠︎" / ""');
      // Every cost row's percent wears the quiet tone class.
      const percents = page.locator('#chippop .costrow:not(.costhead) .pct');
      assert.ok((await percents.count()) > 0);
      assert.equal(await page.locator('#chippop .costrow:not(.costhead) .pct:not(.chippopscale)').count(), 0);
      const overflow = await page.locator('#chippop').evaluate((pop) => pop.scrollWidth - pop.clientWidth);
      assert.ok(overflow <= 1, `warning detail overflows at ${width}px`);
      await post(page, payload);
      assert.equal(await chip.getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#chippop').isVisible(), false);
      assert.equal(await chip.evaluate((node) => document.activeElement === node), true);
    }
    const chip = page.locator('.sessionstats [data-metric="cost"]');
    await chip.click();
    const changed = structuredClone(payload);
    const cost = changed.stats.s1.find((stat) => stat.metric === 'cost')!;
    cost.warnings = [...(cost.warnings as unknown[]), { scope: 'delegated' }];
    await post(page, changed);
    assert.equal(await chip.locator('.statwarningsign').count(), 1, 'two flagged scopes must share one sign');
    const original = cost.detailList as { entries: Array<Record<string, unknown>> };
    cost.warnings = [];
    cost.detail = 'Updated cost detail.';
    cost.detailList = {
      ...original,
      cost: { ...(original as unknown as { cost: object }).cost, warnings: [] },
      entries: original.entries.map((entry) => ({
        ...entry,
        lines: (entry.lines as Array<Record<string, unknown>>).filter((line) => !line.warning),
      })),
    };
    await post(page, changed);
    assert.equal(await chip.locator('.statwarningsign').count(), 0);
    assert.equal(await chip.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#chippop .statwarningsign').count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await chip.evaluate((node) => document.activeElement === node), true);
  } finally {
    await browser.close();
  }
});

// The helper selects text inside one card before a session change removes that card.

async function heldOneCard(page: Page): Promise<string> {
  return (await page.evaluate(`(() => {
    const target = document.querySelector('article.turn .summary p');
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return selection.toString();
  })()`)) as string;
}

async function drawnKeys(page: Page): Promise<(string | undefined)[]> {
  return await page
    .locator('article.turn')
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.key));
}

function twoSessionViews(): { payload: Payload; second: Payload['cards'][number] } {
  const payload = renderPayload() as Payload;
  const first = payload.cards.slice(0, 3).map((card) => ({ ...card }));
  const second = {
    ...first[0],
    key: first[0].key.replace(/^s1:/, 's2:'),
    sessionId: 's2',
    sessionTitle: 'Codex parity sweep',
    headline: 'The session the reader opened.',
  };
  payload.cards = first;
  payload.showing = 's1';
  return { payload, second };
}

test('opening another session draws it while a selection is still held', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const { payload, second } = twoSessionViews();
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${payload.cards[0].key}`)}]`).click();
    assert.ok(await heldOneCard(page), 'nothing was selected, so the deferral under test never engages');

    await post(page, { ...payload, cards: [second], showing: 's2' });
    assert.deepEqual(await drawnKeys(page), [second.key], 'the timeline kept drawing the session the reader left');

    // Removing the outgoing selection must allow subsequent updates in the new session.

    const later = { ...second, key: `${second.key}:later`, headline: 'A turn that arrived after the change.' };
    await post(page, { ...payload, cards: [second, later], showing: 's2' });
    assert.deepEqual(
      await drawnKeys(page),
      [second.key, later.key],
      'an update arriving after the session change waited on the abandoned selection',
    );
  } finally {
    await browser.close();
  }
});

test('a selection spanning two cards does not hold back another session', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const { payload, second } = twoSessionViews();
    await post(page, payload);
    for (const card of payload.cards.slice(0, 2)) {
      await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    }
    const spanned = (await page.evaluate(`(() => {
      const cards = [...document.querySelectorAll('article.turn')];
      const start = cards[0].querySelector('.summary p').firstChild;
      const end = cards[1].querySelector('.summary p').firstChild;
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.textContent.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return selection.toString();
    })()`)) as string;
    assert.ok(spanned, 'nothing was selected across the two cards');

    await post(page, { ...payload, cards: [second], showing: 's2' });
    assert.deepEqual(
      await drawnKeys(page),
      [second.key],
      'a selection across two cards of the session being left held the new one back',
    );
  } finally {
    await browser.close();
  }
});

test('a session with no turns draws past a held selection and records what it drew', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const { payload } = twoSessionViews();
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${payload.cards[0].key}`)}]`).click();
    assert.ok(await heldOneCard(page), 'nothing was selected, so the deferral under test never engages');

    const bare = {
      ...payload,
      cards: [],
      showing: 's2',
      stats: {},
      diagnosis: { message: 'No turns were read for this session.' },
      usage: { ...payload.usage, composer: null },
    } as unknown as Payload;
    await post(page, bare);
    assert.deepEqual(
      await drawnKeys(page),
      [],
      'the session the reader left stayed on screen while their selection was alive',
    );

    // Reopening the first session replaces the empty view despite its active selection.

    const inForeign = (await page.evaluate(`(() => {
      const target = document.querySelector('.timeline-foreign');
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return selection.toString().trim();
    })()`)) as string;
    assert.ok(inForeign, 'the empty view drew no selectable text, so the rule under test never engages');

    await post(page, payload);
    assert.deepEqual(
      await drawnKeys(page),
      payload.cards.map((card) => card.key),
      'the empty view stayed while a selection inside it was alive',
    );
  } finally {
    await browser.close();
  }
});

async function openCommentDraft(page: Page, key: string, text: string): Promise<void> {
  const head = page.locator(`[data-control=${JSON.stringify(`card:${key}`)}]`);
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  assert.ok(await heldOneCard(page), 'the card has no selected text');
  await page.locator('.quotebar button').click();
  await page.locator('.quoteslot .notearea').fill(text);
}

async function selectCommentText(
  page: Page,
  start: string,
  end = start,
  startOffset?: number,
  endOffset?: number,
): Promise<void> {
  await page.evaluate(
    ({ start, end, startOffset, endOffset }) => {
      const first = document.querySelector(start)!.firstChild!;
      const last = document.querySelector(end)!.firstChild!;
      const range = document.createRange();
      range.setStart(first, startOffset ?? (start === end ? 0 : first.textContent!.length));
      range.setEnd(last, endOffset ?? last.textContent!.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    },
    { start, end, startOffset, endOffset },
  );
  await page.locator('.quotebar button').click();
}

function draftActivityMessage(id: string, text: string, answerIndex?: number) {
  return {
    kind: 'message',
    messageKind: answerIndex === undefined ? 'commentary' : 'answer',
    status: 'done',
    id,
    line: text,
    text,
    summaryHtml: `<p>${text}</p>`,
    answerIndex,
    code: '',
    figure: '',
    since: null,
    title: null,
    at: 1,
    when: '',
    absolute: '',
  };
}

function savedDraftComment(card: Payload['cards'][number], id: string, part: string, quote: string) {
  return {
    id,
    sessionId: card.sessionId,
    turnKey: card.key,
    part,
    quote,
    note: `Saved ${id}.`,
    headline: card.headline,
    sessionTitle: card.sessionTitle || '',
    turnAt: card.startedAt || 1,
    at: 2,
  };
}

test('folding Commits keeps a draft and a saved comment on the second copy of a subject', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const card = payload.cards[LONG_TURN_INDEX];
    const [sample] = card.commits as Array<Record<string, unknown>>;
    card.commits = Array.from({ length: 21 }, (_, index) => ({
      ...sample,
      key: 'commit:' + index,
      sha: String(index).padStart(7, '0'),
      subject: index < 19 ? 'Change ' + index : 'Keep the selection',
      branch: index < 20 ? 'main' : 'review',
      at: index,
    }));
    payload.cards = [card];
    Object.assign(payload, { timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' } });
    await post(page, payload);
    await page.locator('.turn .head').click();
    const toggle = page.locator('.recordcommits .more');
    const late = '.recordcommits [data-record="commit:20"]';
    const earlier = page.locator('.recordcommits [data-record="commit:19"]');
    const area = page.locator('.quoteslot .notearea');
    const mark = page.locator(late + ' .linemark');
    await toggle.press('Enter');
    await page.locator(late).scrollIntoViewIfNeeded();
    await selectCommentText(page, late + ' .name');
    await area.fill('Keep these words');
    await toggle.press('Space');
    await area.waitFor({ state: 'hidden' });
    await page.locator(late).waitFor({ state: 'detached' });
    assert.equal(await earlier.locator('.csel').count(), 0);
    await toggle.press('Enter');
    await area.waitFor();
    assert.equal(await area.inputValue(), 'Keep these words');
    assert.equal(await page.locator(late + ' .csel').textContent(), 'Keep the selection');
    assert.equal(await toggle.evaluate((node) => node === document.activeElement), true);
    await area.press('Enter');
    await mark.waitFor();
    await toggle.press('Space');
    await page.locator('.offlinemark').waitFor();
    assert.equal(await earlier.locator('.linemark').count(), 0);
    await toggle.press('Enter');
    await mark.waitFor();
    assert.equal(await earlier.locator('.linemark').count(), 0);
    const opened = () => page.evaluate(`window.__posted.filter(m => m.type === 'openCommit').map(m => m.sha)`);
    assert.deepEqual(await opened(), []);
    await page.locator(late + ' button.sha').press('Enter');
    assert.deepEqual(await opened(), ['0000020']);
  } finally {
    await browser.close();
  }
});

function agentDisclosureCard(card: Payload['cards'][number]) {
  const agent = {
    description: 'Inspect the child record',
    sessionId: null as string | null,
    model: 'Model repeated on rows twenty and twenty-one',
    effort: 'high',
    state: 'done',
    stateWord: '',
    since: null,
    hintDetail: '',
    figures: [],
  };
  const agents = Array.from({ length: 21 }, (_, index) => ({
    ...agent,
    description: `Native child ${index + 1}`,
    model: index >= 19 ? agent.model : `Model ${index + 1}`,
  }));
  return {
    ...card,
    summaryHtml: '<p>Earlier response words.</p>',
    agents,
    dispatched: Array.from({ length: 21 }, (_, index) => ({
      ...agent,
      kind: 'dispatch',
      description: `Dispatched child ${index + 1}`,
      model: `Dispatch model ${index + 1}`,
      sessionId: `dispatch-${index + 1}`,
    })),
  };
}

test(
  'agent disclosure keeps saved offsets, protects a folded duplicate, and reaches the revealed child',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('A browser is required');
      return;
    }
    const page = await browser.newPage();
    try {
      await page.setContent(themed(pageHtml()));
      const { payload } = twoSessionViews();
      const card = agentDisclosureCard(payload.cards[0]);
      payload.cards = [card];
      Object.assign(payload, { timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' } });
      await post(page, payload);
      await page.locator('.turn .head').click();
      const nativeRows = page.locator('.recordagents .agentrow');
      const toggle = page.locator('.recordagents .more');
      const lateRow = '.recordagents .agentrow:nth-child(21)';
      const laterLine = '.recorddispatched .agentrow:first-child .model';
      const write = async (selector: string, words: string) => {
        await page.locator(selector).scrollIntoViewIfNeeded();
        await page.locator(selector).evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
        });
        await page.locator('.quotebar button').click();
        const area = page.locator('.quoteslot .notearea');
        await area.fill(words);
        await area.press('Enter');
        const saved = await page.evaluate<{ offset?: number }>(
          `window.__posted.findLast(message => message.type === 'note' && message.note?.note?.note === ${JSON.stringify(words)})?.note?.note`,
        );
        assert.equal(typeof saved?.offset, 'number', `No saved offset for ${words}`);
        return saved;
      };

      const first = await write(laterLine, 'Saved with the earlier list folded.');
      await toggle.press('Enter');
      await page.locator(lateRow).waitFor();
      assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
      const second = await write(laterLine, 'Saved with the earlier list fully visible.');
      assert.equal(first.offset, second.offset);
      await write(`${lateRow} .model`, 'This note belongs to the second identical model.');
      const lateMark = page.locator(`${lateRow} .linemark`);
      await lateMark.waitFor();
      assert.equal(await nativeRows.nth(19).locator('.linemark').count(), 0);
      await lateMark.click();
      await page.locator('.markfloat [data-control^="noteedit:"]').click();
      const edit = page.locator('.markfloat .notearea');
      await edit.fill('Unsaved edit on the later duplicate.');
      await toggle.press('Space');
      await page.locator('.offlinemark').waitFor();
      await edit.waitFor({ state: 'hidden' });
      assert.equal(await nativeRows.nth(19).locator('.linemark').count(), 0);

      // Only an undrawn model changes. Its previous copy on row twenty now owns the saved quote.
      const different = {
        ...card,
        agents: [...card.agents.slice(0, 20), { ...card.agents[20], model: 'Unique hidden model' }],
      };
      await post(page, { type: 'activity', session: card.sessionId, card: different });
      await nativeRows.nth(19).locator('.linemark').waitFor();
      assert.equal(await edit.isVisible(), false);
      await post(page, { type: 'activity', session: card.sessionId, card });
      await page.locator('.offlinemark').waitFor();
      assert.equal(await nativeRows.nth(19).locator('.linemark').count(), 0);
      await toggle.press('Enter');
      await lateMark.waitFor();
      assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
      assert.equal(await edit.isVisible(), false, 'The disclosure does not open a saved edit.');
      await lateMark.click();
      await page.locator('.markfloat [data-control^="noteedit:"]').click();
      assert.equal(await edit.inputValue(), 'Unsaved edit on the later duplicate.');
      await page.locator('.markfloat .notecancel').click();
      await lateMark.click();
      await page.locator('.markfloat [data-control^="noteedit:"]').click();
      assert.equal(await edit.inputValue(), 'This note belongs to the second identical model.');
      await edit.press('Escape');

      const child = page.locator('[data-control="session:' + card.key + ':dispatch-21"]');
      const dispatchToggle = page.locator('.recorddispatched .more');
      await dispatchToggle.press('Enter');
      assert.equal(await dispatchToggle.evaluate((node) => document.activeElement === node), true);
      const opened = () => page.evaluate(`window.__posted.filter(message => message.type === 'showSession')`);
      assert.deepEqual(await opened(), []);
      await child.press('Enter');
      assert.deepEqual(await opened(), [{ type: 'showSession', session: 'dispatch-21' }]);

      const cost = { metric: 'cost', compactLabel: '$5.20' };
      const repeated = { ...card.dispatched[20], model: 'Repeated dispatch model', figures: [cost] };
      const expanded = {
        ...card,
        dispatched: Array.from({ length: 23 }, (_, index) => {
          const number = String(index + 1).padStart(2, '0');
          return { ...repeated, description: `Run ${number}`, sessionId: `dispatch-${number}` };
        }),
      };
      const target = '.recorddispatched .agentrow:has(.namelink[data-control$=":dispatch-22"])';
      await post(page, { type: 'activity', session: card.sessionId, card: expanded });
      await page.locator(target).waitFor();
      await write(`${target} .model`, 'Saved on the second-to-last dispatched agent.');
      const mark = page.locator(`${target} .linemark`);
      await mark.click();
      await page.locator('.markfloat [data-control^="noteedit:"]').click();
      await edit.fill('Unsaved edit on the moved child.');
      await dispatchToggle.press('Enter');
      await edit.waitFor({ state: 'hidden' });
      await post(page, {
        type: 'activity',
        session: card.sessionId,
        card: {
          ...expanded,
          dispatched: expanded.dispatched
            .slice(1)
            .map((agent) =>
              agent.sessionId === 'dispatch-22' ? { ...agent, figures: [{ ...cost, compactLabel: '$5.21' }] } : agent,
            ),
        },
      });
      await page.locator('.recorddispatched .agentrow:first-child .namelink[data-control$=":dispatch-02"]').waitFor();
      assert.equal(await edit.isVisible(), false, 'The original child is still folded.');
      await dispatchToggle.press('Enter');
      const otherRow = page.locator(
        '.recorddispatched .agentrow:nth-child(22):has(.namelink[data-control$=":dispatch-23"])',
      );
      const otherMark = otherRow.locator('.linemark');
      await otherRow.waitFor();
      await page.locator(`${target} [data-metric="cost"]`).filter({ hasText: '$5.21' }).waitFor();
      assert.equal(await dispatchToggle.evaluate((node) => document.activeElement === node), true);
      assert.equal(await edit.isVisible(), false, 'The moved child does not open a saved editor.');
      await otherMark.waitFor();
      assert.equal(await otherRow.locator('.model .cmark').textContent(), repeated.model);
      assert.equal(await mark.count(), 0, 'The ordinary saved match stays on the row named by the saved offset.');
      await otherMark.click();
      await page.locator('.markfloat [data-control^="noteedit:"]').click();
      assert.equal(await edit.inputValue(), 'Unsaved edit on the moved child.');
      assert.equal(await otherMark.getAttribute('aria-expanded'), 'true');
      assert.equal(await mark.count(), 0, 'Editing uses the ordinary mark.');
      await edit.press('Escape');
    } finally {
      await browser.close();
    }
  },
);

test('agent disclosure keeps untinted and whole-line edits available through Edit', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const base = agentDisclosureCard(payload.cards[0]);
    const child = {
      ...base.dispatched[20],
      description: 'Check Sonnet 5.5 on views',
      model: 'Sonnet 5.5',
      speed: 'Fast',
      stateWord: 'finished',
      figures: [{ metric: 'cost', compactLabel: '$0.06' }],
    };
    const card = { ...base, dispatched: [...base.dispatched.slice(0, 20), child] };
    payload.cards = [card];
    Object.assign(payload, { timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' } });
    await post(page, payload);
    await page.locator('.turn .head').click();
    const toggle = page.locator('.recorddispatched .more');
    const row = '.recorddispatched .agentrow:nth-child(21)';
    const mark = page.locator(`${row} .linemark`);
    const tint = page.locator(`${row} .cmark`);
    const edit = page.locator('.markfloat .notearea');
    const editButton = page.locator('.markfloat [data-control^="noteedit:"]');
    const area = page.locator('.quoteslot .notearea');
    const offline = page.locator('.offlinemark');

    await toggle.press('Enter');
    await page.locator(`${row} .namelink`).scrollIntoViewIfNeeded();
    await page.locator(`${row} .namelink`).evaluate((link) => {
      const text = Array.from(link.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange();
      range.setStart(text, 'Check '.length);
      range.setEnd(text, 'Check Sonnet 5.5'.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.locator('.quotebar button').click();
    await area.fill('Review the linked name.');
    await area.press('Enter');
    await mark.click();
    await editButton.click();
    assert.equal(await tint.count(), 0, 'The repeated model does not take the linked-name tint.');
    await edit.fill('  Unsaved words for the linked name.  ');
    await toggle.press('Enter');
    await offline.waitFor();
    await toggle.press('Enter');
    await mark.waitFor();
    assert.equal(await edit.isVisible(), false);
    assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
    assert.equal(await tint.count(), 0);
    await mark.click();
    await editButton.click();
    assert.equal(await edit.inputValue(), '  Unsaved words for the linked name.  ');
    await edit.press('Escape');
    await mark.click();
    await page.locator('.markfloat [data-control^="notedel:"]').click();
    await mark.waitFor({ state: 'detached' });

    // Use the native Add Comment route without a selection to save the ordinary line quote.
    await page.locator(`${row} .model`).click({ button: 'right' });
    await post(page, { type: 'openComment', key: card.key });
    const quote = (await page.locator('.quoteslot .notesaid').textContent()) ?? '';
    const wholeLine = /Sonnet 5\.5.*\$0\.06.*finished/;
    assert.match(quote, wholeLine);
    assert.doesNotMatch(quote, /Fast/);
    await area.fill('Review this completed run.');
    await area.press('Enter');
    payload.comments = await page.evaluate(
      `[window.__posted.findLast(message => message.type === 'note' && message.note?.op === 'write').note.note]`,
    );
    await mark.click();
    const wholeLineTint = await tint.allTextContents();
    assert.match(wholeLineTint.join(''), wholeLine);
    await editButton.click();
    await edit.fill('Unsaved words about the completed run.');
    await toggle.press('Enter');
    await offline.waitFor();
    await toggle.press('Enter');
    await mark.waitFor();
    assert.equal(await edit.isVisible(), false);
    assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
    assert.deepEqual(await tint.allTextContents(), wholeLineTint);
    await mark.click();
    await editButton.click();
    assert.equal(await edit.inputValue(), 'Unsaved words about the completed run.');
    await toggle.press('Enter');
    await offline.waitFor();

    const changed = {
      ...card,
      dispatched: [...base.dispatched.slice(0, 20), { ...child, description: 'Run a new check', model: 'New model' }],
    };
    await post(page, { ...payload, cards: [second], showing: 's2' });
    await page.locator(`[data-key=${JSON.stringify(second.key)}]`).waitFor();
    assert.equal(await edit.isVisible(), false);
    await post(page, { ...payload, cards: [changed] });
    await offline.waitFor();
    assert.equal(await edit.isVisible(), false, 'Returning to a session keeps the folded edit closed.');
    await toggle.press('Enter');
    await page.locator(`${row} .model`).filter({ hasText: 'New model' }).waitFor();
    assert.equal(await mark.count(), 0);
    assert.equal(await edit.isVisible(), false);
    assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
    // A document scroll closes the comment list, and the page reports a scroll with a later frame.
    await offline.evaluate(
      (node) =>
        new Promise<void>((resolve) => {
          document.addEventListener('scroll', () => resolve(), { capture: true, once: true });
          node.scrollIntoView({ block: 'center' });
        }),
    );
    await offline.press('Enter');
    await editButton.press('Enter');
    assert.equal(await edit.inputValue(), 'Unsaved words about the completed run.');
    await edit.press('Enter');
    const saved = await page.evaluate<{ id: string; note: string }>(
      `window.__posted.findLast(message => message.type === 'note' && message.note?.op === 'write')?.note.note`,
    );
    assert.equal(saved.id, (payload.comments[0] as { id: string }).id);
    assert.equal(saved.note, 'Unsaved words about the completed run.');
  } finally {
    await browser.close();
  }
});

test('agent disclosure preserves a new draft on an unchanged signed line count', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  try {
    await page.setContent(themed(pageHtml()));
    const { payload } = twoSessionViews();
    const base = agentDisclosureCard(payload.cards[0]);
    const child = base.dispatched[20];
    const cardWithCounts = (added: number, removed: number) => ({
      ...base,
      dispatched: [
        ...base.dispatched.slice(0, 20),
        { ...child, figures: [{ metric: 'files', compactLabel: '3 files', added, removed }] },
      ],
    });
    payload.cards = [cardWithCounts(12, 12)];
    Object.assign(payload, { timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' } });
    await post(page, payload);
    await page.locator('.turn .head').click();

    const toggle = page.locator('.recorddispatched .more');
    const row = '.recorddispatched .agentrow:nth-child(21)';
    const model = `${row} .model`;
    const files = `${row} [data-metric="files"]`;
    const additions = `${files} .add`;
    const area = page.locator('.quoteslot .notearea');
    const update = (added: number, removed: number) =>
      post(page, { type: 'activity', session: base.sessionId, card: cardWithCounts(added, removed) });
    await toggle.press('Enter');
    await page.locator(model).scrollIntoViewIfNeeded();
    await selectCommentText(page, model, additions, 0);
    await area.fill('Check this addition count.');
    await toggle.press('Enter');
    await area.waitFor({ state: 'hidden' });
    await update(123, 12);
    await toggle.press('Enter');
    await page.locator(additions).filter({ hasText: '+123' }).waitFor();
    assert.equal(await area.isVisible(), false, 'A prefix of a different amount cannot take the draft.');
    assert.equal(await page.locator(`${additions} .csel`).count(), 0);
    await update(12, 13);
    await area.waitFor();
    assert.equal(await area.inputValue(), 'Check this addition count.');
    assert.equal(await page.locator(`${additions} .csel`).textContent(), '+12');
    await area.press('Escape');

    for (const { side, from, selection, added, removed } of [
      { side: '.add', from: 0, selection: '+12', added: 12, removed: 123 },
      { side: '.del', from: 1, selection: '12', added: 123, removed: 12 },
    ]) {
      const count = `${files} ${side}`;
      const words = `Review this selection of ${selection}.`;
      await update(12, 12);
      await page.locator(files).filter({ hasText: '3 files +12 −12' }).waitFor();
      await page.locator(count).scrollIntoViewIfNeeded();
      await selectCommentText(page, count, count, from);
      await area.fill(words);
      await toggle.press('Enter');
      await page.locator(row).waitFor({ state: 'detached' });
      await area.waitFor({ state: 'hidden' });
      await update(added, removed);
      await toggle.press('Enter');
      await page
        .locator(files)
        .filter({ hasText: `3 files +${added} −${removed}` })
        .waitFor();
      await area.waitFor();
      assert.equal(await area.inputValue(), words);
      assert.deepEqual(await page.locator(`${files} .csel`).allTextContents(), [selection]);
      assert.equal(await page.locator(`${count} .csel`).textContent(), selection);
      assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
      await area.press('Escape');
    }
  } finally {
    await browser.close();
  }
});

test(
  'agent disclosure preserves a linked-name draft and a cross-row selection while folded',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('A browser is required');
      return;
    }
    const page = await browser.newPage();
    try {
      await page.clock.setFixedTime(FIXTURE_CLOCK);
      await page.setContent(themed(pageHtml()));
      const { payload, second } = twoSessionViews();
      const card = agentDisclosureCard(payload.cards[0]);
      card.agents[20].description = 'Check high load';
      card.agents[19].description = card.agents[20].description;
      card.agents[20].sessionId = 'linked-child';
      payload.cards = [card];
      Object.assign(payload, { timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' } });
      await post(page, payload);
      await page.locator('.turn .head').click();
      const list = '.recordagents';
      const earlier = `${list} .agentrow:nth-child(20)`;
      const last = `${list} .agentrow:nth-child(21)`;
      const toggle = page.locator(`${list} .more`);
      const area = page.locator('.quoteslot .notearea');
      await toggle.press('Enter');
      await page.locator(last).evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await selectCommentText(page, `${last} .model`);
      assert.equal(await area.inputValue(), '');
      await toggle.click();
      await page.locator(last).waitFor({ state: 'detached' });
      await area.waitFor({ state: 'hidden' });
      await toggle.click();
      await page.locator(last).waitFor();
      assert.equal(await area.isVisible(), false, 'The empty comment box stays closed after a mouse fold and reveal');

      await page.locator(`${last} .namelink`).evaluate((link) => {
        const text = Array.from(link.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
        const range = document.createRange();
        range.selectNodeContents(text);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      });
      await page.locator('.quotebar button').click();
      const quote = page.locator('.quoteslot .notesaid');
      await area.fill('Leave this draft on the linked name.');
      await toggle.press('Enter');
      await area.waitFor({ state: 'hidden' });
      await page.locator(last).waitFor({ state: 'detached' });
      const refreshed = {
        ...card,
        agents: [{ ...card.agents[0], model: 'Updated first model' }, ...card.agents.slice(1)],
      };
      await post(page, { type: 'activity', session: card.sessionId, card: refreshed });
      await page.locator(`${list} .agentrow:first-child .model`).filter({ hasText: 'Updated first model' }).waitFor();
      const linkedName = page.locator(
        `${last} .namelink[data-control=${JSON.stringify(`session:${card.key}:linked-child`)}]`,
      );
      const checkLinkedDraft = async () => {
        await area.waitFor();
        assert.equal(await area.inputValue(), 'Leave this draft on the linked name.');
        assert.equal(await linkedName.locator('.csel').textContent({ timeout: 5_000 }), card.agents[20].description);
        assert.equal(await page.locator(`${earlier} .csel`).count(), 0);
        assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
      };
      await toggle.press('Enter');
      await checkLinkedDraft();

      await toggle.click();
      await area.waitFor({ state: 'hidden' });
      await page.locator(last).waitFor({ state: 'detached' });
      await post(page, {
        type: 'activity',
        session: card.sessionId,
        card: { ...refreshed, agents: refreshed.agents.slice(0, 20) },
      });
      await toggle.waitFor({ state: 'detached' });
      assert.equal(await area.isVisible(), false);
      const replaced = {
        ...refreshed,
        agents: [...refreshed.agents.slice(0, 20), { ...card.agents[20], sessionId: 'another-child' }],
      };
      await post(page, { type: 'activity', session: card.sessionId, card: replaced });
      await toggle.press('Enter');
      await page.locator(`${last} .namelink[data-control$=":another-child"]`).waitFor();
      assert.equal(await area.isVisible(), false);
      await toggle.click();
      await page.locator(last).waitFor({ state: 'detached' });

      await post(page, { ...payload, cards: [second], showing: 's2' });
      await page.locator(`[data-key=${JSON.stringify(second.key)}]`).waitFor();
      await post(page, { ...payload, cards: [refreshed] });
      await page.locator(`${earlier} .name:not(.namelink)`).waitFor();
      assert.equal(await page.locator(`${earlier} .name`).textContent(), `${card.agents[20].description},`);
      assert.equal(await page.locator(last).count(), 0);
      assert.equal(await area.isVisible(), false);
      await toggle.press('Enter');
      await checkLinkedDraft();
      await area.press('Escape');

      await selectCommentText(
        page,
        `${list} .agentrow:nth-child(20) .model`,
        '.recorddispatched .agentrow:first-child .effort',
        0,
      );
      const selected = await quote.textContent();
      assert.match(selected ?? '', /Dispatch model 1 high/);
      assert.doesNotMatch(selected ?? '', /Show fewer|more subagents/);
      await area.fill('Leave this draft across the two lists.');
      await toggle.press('Enter');
      await area.waitFor({ state: 'hidden' });
      await toggle.press('Enter');
      await area.waitFor();
      assert.equal(await area.inputValue(), 'Leave this draft across the two lists.');
      assert.equal(await quote.textContent(), selected);
      await area.press('Escape');

      let live = refreshed;
      for (const change of ['longer-model', 'model-and-effort', 'matching-model-offset']) {
        const fromModel = change === 'model-and-effort';
        const current = live.agents[20];
        const modelTail = 'twenty-one';
        const words = fromModel ? 'Keep the model and effort draft.' : 'Keep the effort draft.';
        const selectedText = fromModel ? `${modelTail} ${current.effort}` : current.effort;
        await page.locator(last).evaluate((node) => node.scrollIntoView({ block: 'center' }));
        if (fromModel) {
          await selectCommentText(
            page,
            `${last} .model`,
            `${last} .effort`,
            current.model.length - modelTail.length,
            current.effort.length,
          );
        } else {
          await selectCommentText(page, `${last} .effort`);
        }
        assert.equal(await quote.textContent(), selectedText);
        await area.fill(words);
        await toggle.click();
        await area.waitFor({ state: 'hidden' });
        await page.locator(last).waitFor({ state: 'detached' });
        const firstModel = `Live update ${change}`;
        const model =
          change === 'matching-model-offset'
            ? `${current.model} ${current.effort} updated`
            : `${fromModel ? `${selectedText} ` : ''}Recorded prefix ${current.model}`;
        live = {
          ...live,
          agents: [{ ...live.agents[0], model: firstModel }, ...live.agents.slice(1, 20), { ...current, model }],
        };
        await post(page, { type: 'activity', session: card.sessionId, card: live });
        await page.locator(`${list} .agentrow:first-child .model`).filter({ hasText: firstModel }).waitFor();
        assert.equal(await area.isVisible(), false);
        await toggle.click();
        await linkedName.waitFor();
        await area.waitFor({ timeout: 5_000 });
        assert.equal(await area.inputValue(), words);
        assert.equal(await quote.textContent(), selectedText);
        assert.equal(await page.locator('.agentrow:has(.csel)').count(), 1);
        assert.equal((await page.locator(`${last} .csel`).allTextContents()).join(''), selectedText);
        assert.equal(await page.locator(`${last} .name .csel`).count(), 0, change);
        assert.deepEqual(
          await page.locator(`${last} .model .csel`).allTextContents(),
          fromModel ? [modelTail] : [],
          change,
        );
        assert.deepEqual(await page.locator(`${last} .effort .csel`).allTextContents(), [current.effort], change);
        assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
        await area.press('Escape');
      }

      const withVisibleLink = {
        ...card,
        agents: [
          ...card.agents.slice(0, 19),
          {
            ...card.agents[19],
            description: 'Review the original records and compare the edits against each requirement',
            sessionId: 'visible-child',
          },
          card.agents[20],
        ],
      };
      await toggle.click();
      await page.locator(last).waitFor({ state: 'detached' });
      await post(page, { type: 'activity', session: card.sessionId, card: withVisibleLink });
      await page.locator(`${earlier} .namelink`).waitFor();
      await page.locator(`${earlier} .model`).evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await selectCommentText(page, `${earlier} .model`);
      await area.fill('Keep the visible model draft.');
      await post(page, { ...payload, cards: [second], showing: 's2' });
      await area.waitFor({ state: 'hidden' });
      await post(page, { ...payload, cards: [withVisibleLink] });
      await area.waitFor({ timeout: 5_000 });
      assert.equal(await page.locator(last).count(), 0);
      assert.equal(await area.inputValue(), 'Keep the visible model draft.');
      assert.equal(await page.locator(`${earlier} .model .csel`).textContent(), card.agents[20].model);
      await area.press('Escape');

      // Model text can grow before a visible cross-field quote. The ordinary exact search still restores it.
      const selector = '.recorddispatched .agentrow:first-child';
      await page.locator(selector).evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await selectCommentText(page, `${selector} .model`, `${selector} .effort`, 'Dispatch '.length, 'high'.length);
      await area.fill('Keep the original visible words.');
      await post(page, { ...payload, cards: [second], showing: 's2' });
      await area.waitFor({ state: 'hidden' });
      const updated = {
        ...card,
        dispatched: [{ ...card.dispatched[0], model: 'Recorded prefix Dispatch model 1' }, ...card.dispatched.slice(1)],
      };
      await post(page, { ...payload, cards: [updated] });
      await area.waitFor();
      assert.equal(await area.inputValue(), 'Keep the original visible words.');
      assert.equal(
        await page
          .locator(`${selector} .csel`)
          .allTextContents()
          .then((parts) => parts.join('')),
        'model 1 high',
      );
      await area.press('Escape');

      const figure = `${last} [data-metric="files"]`;
      const review = { metric: 'files', compactLabel: '3 files', added: 18, removed: 4 };
      const updateFigure = async (figure: {
        metric: string;
        compactLabel: string;
        added?: number;
        removed?: number;
      }) => {
        await post(page, {
          type: 'activity',
          session: card.sessionId,
          card: { ...card, agents: [...card.agents.slice(0, 20), { ...card.agents[20], figures: [figure] }] },
        });
      };
      await updateFigure(review);
      await toggle.click();
      await page.locator(figure).scrollIntoViewIfNeeded();
      await selectCommentText(page, figure, figure, 0, '3 files'.length);
      assert.equal(await quote.textContent(), '3 files');
      await area.fill('Review those three files.');
      await toggle.click();
      await area.waitFor({ state: 'hidden' });
      await updateFigure({ ...review, compactLabel: '13 files' });
      await toggle.click();
      await page.locator(figure).filter({ hasText: '13 files' }).waitFor();
      assert.equal(await area.isVisible(), false, 'The same words shifted by one character cannot take the draft.');
      await toggle.click();
      await updateFigure({ ...review, added: 21 });
      await toggle.click();
      await page.locator(figure).filter({ hasText: '3 files +21' }).waitFor();
      await area.waitFor({ timeout: 5_000 });
      assert.equal(await area.inputValue(), 'Review those three files.');
      assert.deepEqual(await page.locator(`${figure} .csel`).allTextContents(), ['3 files']);
      assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
      await area.press('Escape');

      const mismatches = [];
      for (const { current, changed, changedText, field, selection, from } of [
        {
          current: { ...review, added: 0, removed: 12 },
          changed: { ...review, added: 12, removed: 0 },
          changedText: '3 files +12',
          field: '.del',
          selection: '12',
          from: 1,
        },
        {
          current: { ...review, added: 1 },
          changed: { ...review, added: 1234 },
          changedText: '3 files +1234 −4',
          field: '.add',
          selection: '1',
          from: 1,
        },
        {
          current: { metric: 'duration', compactLabel: '2h 8m' },
          changed: { metric: 'duration', compactLabel: '2h 9m' },
          changedText: '2h 9m',
          field: '',
          selection: '2h',
          from: 0,
        },
      ]) {
        const metric = `${last} [data-metric="${current.metric}"]`;
        const selectedField = field ? `${metric} ${field}` : metric;
        await updateFigure(current);
        await page.locator(selectedField).scrollIntoViewIfNeeded();
        await selectCommentText(page, selectedField, selectedField, from, from + selection.length);
        assert.equal(await quote.textContent(), selection);
        await area.fill(`Review ${selection} on this child.`);
        await toggle.press('Enter');
        await page.locator(last).waitFor({ state: 'detached' });
        await area.waitFor({ state: 'hidden' });
        await updateFigure(changed);
        await toggle.press('Enter');
        await page.locator(metric).filter({ hasText: changedText }).waitFor();
        if (await area.isVisible()) {
          mismatches.push(changedText);
        } else {
          await updateFigure(current);
          await area.waitFor({ timeout: 5_000 });
          assert.equal(await area.inputValue(), `Review ${selection} on this child.`);
          assert.deepEqual(await page.locator(`${selectedField} .csel`).allTextContents(), [selection]);
        }
        await area.press('Escape');
      }
      assert.deepEqual(mismatches, [], 'Changed line totals and durations cannot take the draft.');

      await toggle.click();
      await page.locator(last).waitFor({ state: 'detached' });

      const running = {
        ...card.agents[20],
        description: 'Check running load at $1.87 after 2m',
        state: 'running',
        stateWord: 'running',
        since: FIXTURE_CLOCK - 59_000,
      };
      const cost = { metric: 'cost', compactLabel: '$1.87' };
      const elapsed = page.locator(`${last} .railfor`);
      const showRunning = async (label: string, figures: (typeof cost)[]) => {
        await post(page, {
          type: 'activity',
          session: card.sessionId,
          card: {
            ...card,
            agents: [{ ...card.agents[0], model: label }, ...card.agents.slice(1, 20), { ...running, figures }],
          },
        });
        await page.locator(`${list} .agentrow:first-child .model`).filter({ hasText: label }).waitFor();
      };
      await showRunning('Running without recorded cost', []);
      await toggle.click();
      for (const { field, selection, before, after, advance, recordCost } of [
        { field: '.agentstate', selection: 'running', before: '', after: '1m', advance: 2_000 },
        { field: '.agentstate', selection: 'running', before: '1m', after: '1m', advance: 2_000, recordCost: true },
        { field: '[data-metric="cost"]', selection: '$1.87', before: '1m', after: '2m', advance: 62_000 },
        { field: '.railfor', selection: '2m', before: '2m', after: '3m', advance: 122_000 },
      ]) {
        assert.equal((await elapsed.textContent())?.trim(), before);
        await page.locator(last).evaluate((node) => node.scrollIntoView({ block: 'center' }));
        await selectCommentText(page, `${last} ${field}`);
        const words = `Check ${selection} on this child.`;
        assert.equal(await quote.textContent(), selection);
        await area.fill(words);
        await toggle.click();
        await page.locator(last).waitFor({ state: 'detached' });
        await area.waitFor({ state: 'hidden' });
        await page.clock.setFixedTime(FIXTURE_CLOCK + advance);
        if (recordCost) await showRunning('Running with recorded cost', [cost]);
        await toggle.click();
        await elapsed.filter({ hasText: ` ${after}` }).waitFor();
        assert.equal((await elapsed.textContent())?.trim(), after);
        assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
        if (field === '.railfor') {
          assert.equal(await area.isVisible(), false);
          assert.equal(await page.locator('.agentrow .csel').count(), 0);
        } else {
          await area.waitFor({ timeout: 5_000 });
          assert.equal(await area.inputValue(), words);
          assert.equal(await quote.textContent(), selection);
          assert.deepEqual(await page.locator('.agentrow .csel').allTextContents(), [selection]);
          assert.deepEqual(await page.locator(`${last} ${field} .csel`).allTextContents(), [selection]);
          await area.press('Escape');
        }
      }
    } finally {
      await browser.close();
    }
  },
);

test('agent disclosure recovers a folded draft on a moved linked child', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload } = twoSessionViews();
    const card = agentDisclosureCard(payload.cards[0]);
    const child = { ...card.agents[20], sessionId: 'moved-child' };
    card.agents.push(child, { ...child, sessionId: 'other-child' });
    payload.cards = [card];
    Object.assign(payload, { timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' } });
    await post(page, payload);
    await page.locator('.turn .head').click();
    const toggle = page.locator('.recordagents .more');
    const moved = '.recordagents .agentrow:nth-child(21):has(.namelink[data-control$=":moved-child"])';
    const area = page.locator('.quoteslot .notearea');
    await toggle.press('Enter');
    const selector = '.recordagents .agentrow:nth-child(22) .model';
    await page.locator(selector).scrollIntoViewIfNeeded();
    await selectCommentText(page, selector);
    await area.fill('This draft belongs to the linked child.');
    await toggle.press('Enter');
    await area.waitFor({ state: 'hidden' });
    await page.locator(selector).waitFor({ state: 'detached' });

    const shifted = card.agents.slice(1);
    await post(page, {
      type: 'activity',
      session: card.sessionId,
      card: { ...card, agents: [...shifted.slice(0, 18), child, child, shifted[19]] },
    });
    const sameId = page.locator('.recordagents .namelink[data-control$=":moved-child"]');
    await sameId.nth(1).waitFor();
    assert.equal(await area.isVisible(), false, 'Two rows with the same link cannot take the draft.');

    await post(page, {
      type: 'activity',
      session: card.sessionId,
      card: { ...card, agents: [...shifted.slice(0, -1), child] },
    });
    await sameId.first().waitFor({ state: 'detached' });
    assert.equal(await area.isVisible(), false, 'The linked child is still folded.');
    await toggle.press('Enter');
    await sameId.nth(1).waitFor();
    assert.equal(await area.isVisible(), false, 'A duplicate at the former slot cannot take the draft.');

    await post(page, { type: 'activity', session: card.sessionId, card: { ...card, agents: shifted } });
    await sameId.nth(1).waitFor({ state: 'detached' });
    await page.locator(moved).waitFor();
    await area.waitFor({ timeout: 5_000 });
    assert.equal(await area.inputValue(), 'This draft belongs to the linked child.');
    assert.deepEqual(await page.locator('.recordagents .csel').allTextContents(), [child.model]);
    assert.equal(await page.locator(`${moved} .model .csel`).textContent(), child.model);
    assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
  } finally {
    await browser.close();
  }
});

test('returning to a draft unfolds the later prompt it quotes', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    card.prompt = 'Opening prompt.';
    card.laterPrompts = [{ text: 'Follow-up prompt.', label: 'You asked', when: '', absolute: '' }];
    const view = {
      ...payload,
      cards: [card],
      timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' },
    };
    await post(page, view);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    const asks = page.locator('.promptasks');
    await asks.click();
    const later = '.promptasks + div .prompt';
    await selectCommentText(page, later);
    const area = page.locator('.quoteslot .notearea');
    await area.fill('Draft about the follow-up.');
    await post(page, { ...view, cards: [second], showing: 's2' });
    await post(page, view);

    assert.equal(await asks.getAttribute('aria-expanded'), 'true');
    await area.waitFor({ timeout: 5_000 });
    assert.equal(await area.inputValue(), 'Draft about the follow-up.');
    assert.equal(await page.locator(`${later} .csel`).textContent(), 'Follow-up prompt.');

    await area.press('Escape');
    const updated = { ...card, summaryHtml: '<p>The response after cancellation.</p>' };
    await post(page, { type: 'activity', session: card.sessionId, card: updated });
    await page.locator('.turn .summary p').filter({ hasText: 'The response after cancellation.' }).waitFor();
    assert.equal(await asks.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator(later).textContent(), 'Follow-up prompt.');
  } finally {
    await browser.close();
  }
});

const tableRows =
  '<table><thead><tr><th>Drafts</th><th>Status</th></tr></thead>' +
  '<tbody><tr><td>First</td><td>Open</td></tr><tr><td>Second</td><td>Waiting</td></tr></tbody></table>';

for (const selection of [
  {
    name: 'a selection across two table rows after the response changes',
    html: tableRows,
    returnHtml: `<p>Updated response.</p>${tableRows}`,
    start: 'tbody tr:first-child td:first-child',
    end: 'tbody tr:last-child td:last-child',
    from: 0,
    highlights: ['First', 'Open', 'Second', 'Waiting'],
    within: 'tbody td',
  },
  {
    name: 'a selection starting in a table header',
    html: `${tableRows}<p>Drafts</p>`,
    start: 'th:first-child',
    highlights: ['Drafts'],
    within: 'th',
  },
  {
    name: 'a partial word before a whole-word copy',
    html: '<p>The drafts wait. A draft opens.</p>',
    start: 'p',
    from: 'The '.length,
    to: 'The draft'.length,
    highlights: ['draft'],
    within: 'p',
    following: 's wait. A draft opens.',
  },
  {
    name: 'visible text after a hidden copy takes the shared match',
    html: '<p>The drafts wait.</p>',
    returnHtml: '<div hidden><p>draft</p></div><p>The drafts wait.</p>',
    start: 'p',
    from: 'The '.length,
    to: 'The draft'.length,
    highlights: ['draft'],
    within: 'p',
    following: 's wait.',
  },
  {
    name: 'part of a word in its second occurrence',
    html: '<p>First session switch</p><p>Second session switch</p>',
    start: 'p:nth-child(2)',
    from: 'Second s'.length,
    highlights: ['ession switch'],
    within: 'p:nth-child(2)',
  },
  {
    name: 'a selection that starts inside inline code and ends beyond it',
    html: '<p>Use <code>before session</code><span> switch works.</span></p>',
    start: 'code',
    end: 'p > span',
    from: 'before '.length,
    highlights: ['session switch works.'],
    joined: true,
    within: 'p',
  },
]) {
  test(`switching sessions restores a draft for ${selection.name}`, async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('Edge or Chrome is required');
      return;
    }
    const page = await browser.newPage();
    try {
      await page.setContent(themed(pageHtml()));
      const { payload, second } = twoSessionViews();
      const card = payload.cards[0];
      const summary = '.turn .summary';
      card.summaryHtml = selection.html;
      await post(page, payload);
      await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
      await selectCommentText(
        page,
        `${summary} ${selection.start}`,
        selection.end ? `${summary} ${selection.end}` : undefined,
        selection.from,
        selection.to,
      );
      const area = page.locator('.quoteslot .notearea');
      await area.fill('Keep this comment draft.');
      await post(page, { ...payload, cards: [second], showing: 's2' });
      assert.deepEqual(await drawnKeys(page), [second.key]);
      await post(page, {
        ...payload,
        cards: [{ ...card, summaryHtml: selection.returnHtml ?? selection.html }, ...payload.cards.slice(1)],
      });

      await area.waitFor({ timeout: 5_000 });
      assert.equal(await area.inputValue(), 'Keep this comment draft.');
      const highlights = page.locator(`${summary} ${selection.within} .csel`);
      const texts = await highlights.allTextContents();
      // A selection across elements draws one highlight in each, and only their joined text is stated.
      assert.deepEqual(selection.joined ? [texts.join('')] : texts, selection.highlights);
      if (selection.following !== undefined) {
        assert.equal(await highlights.evaluate((span) => span.nextSibling?.textContent), selection.following);
      }
    } finally {
      await browser.close();
    }
  });
}

test('a draft starting at the end of the prompt follows its response into an earlier answer', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    card.prompt = 'Opening prompt.';
    card.summaryHtml = '<p>cat</p>';
    const view = {
      ...payload,
      cards: [card],
      timelineLayout: { cardLayout: 'one-column', promptPosition: 'above' },
    };
    await post(page, view);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    await selectCommentText(page, '.promptlead .prompt', '.turn .summary p');
    const area = page.locator('.quoteslot .notearea');
    await area.fill('Draft about cat.');
    await post(page, { ...view, cards: [second], showing: 's2' });
    const updated = {
      ...card,
      summaryHtml: '<p>concatenate</p>',
      activity: [draftActivityMessage('older-answer', 'cat', 1)],
    };
    await post(page, { ...view, cards: [updated] });

    await area.waitFor({ timeout: 5_000 });
    assert.equal(await area.inputValue(), 'Draft about cat.');
    assert.equal(await page.locator('[data-answer="1"] .csel').textContent(), 'cat');
    await area.press('Enter');
    assert.equal(
      await page.evaluate(`window.__posted.findLast(message => message.type === 'note')?.note?.note?.part`),
      'answer:1',
    );
  } finally {
    await browser.close();
  }
});

test('a saved-comment edit survives filtering out its Activity message before switching sessions', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    card.activity = [
      draftActivityMessage('commentary', 'An Activity message.'),
      draftActivityMessage('answer', 'An earlier answer.', 0),
    ];
    card.activityCounts = ['1 message', '1 reply'];
    payload.comments = [savedDraftComment(card, 'activity-comment', 'said:commentary', 'An Activity message.')];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    const mark = page.locator('[data-message="commentary"] .linemark');
    await mark.click();
    await page.locator('[data-control="noteedit:activity-comment"]').click();
    const area = page.locator('.markfloat .notearea');
    await area.fill('Edit after the filter.');
    // The open list can cover the filter, so the keyboard presses it.
    await page.locator('[data-control^="activity-replies:"]').first().press('Enter');
    await mark.waitFor({ state: 'detached', timeout: 5_000 });
    assert.equal(await area.inputValue(), 'Edit after the filter.');

    await post(page, { ...payload, cards: [second], showing: 's2' });
    await post(page, payload);
    await area.waitFor({ timeout: 5_000 });
    assert.equal(await area.inputValue(), 'Edit after the filter.');
  } finally {
    await browser.close();
  }
});

test('opening a second saved-comment edit uses its parked text and cancel consumes it', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    card.summaryHtml = '<p>One line with two comments.</p>';
    payload.comments = [
      savedDraftComment(card, 'first', 'summary', 'One line with two comments.'),
      savedDraftComment(card, 'second', 'summary', 'One line with two comments.'),
    ];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    await page.locator('[data-control="linemark:first"]').click();
    const first = page.locator('[data-note="first"] .notearea');
    const next = page.locator('[data-note="second"] .notearea');
    await page.locator('[data-control="noteedit:first"]').click();
    await first.fill('First unsaved edit.');
    await page.locator('[data-control="noteedit:second"]').click();
    await next.fill('Second unsaved edit.');
    await post(page, { ...payload, cards: [second], showing: 's2' });
    await post(page, payload);
    await first.waitFor();
    await page.locator('[data-control="noteedit:second"]').click();
    assert.equal(await next.inputValue(), 'Second unsaved edit.');
    assert.equal(await first.inputValue(), 'First unsaved edit.');

    await next.press('Escape');
    await first.waitFor();
    assert.equal(await first.inputValue(), 'First unsaved edit.');
    await first.press('Escape');
    await page.locator('.markfloat .notearea').waitFor({ state: 'hidden' });
    assert.equal(await next.count(), 0);
  } finally {
    await browser.close();
  }
});

test('an empty comment box dismisses on a same-session press and returns after a session switch', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    const area = page.locator('.quoteslot .notearea');
    await post(page, payload);
    await openCommentDraft(page, card.key, '   ');
    await page.locator('#prompt').click();
    await area.waitFor({ state: 'hidden', timeout: 5_000 });

    await openCommentDraft(page, card.key, '');
    await page.locator('[data-control="rail:s2"]').first().click();
    await post(page, { ...payload, cards: [second], showing: 's2' });
    await area.waitFor({ state: 'hidden' });
    await post(page, payload);
    await area.waitFor();
    assert.equal(await area.inputValue(), '');
  } finally {
    await browser.close();
  }
});

test('typing after an interrupted outside press preserves the comment box', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    const area = page.locator('.quoteslot .notearea');
    await post(page, payload);
    await openCommentDraft(page, card.key, '');
    await page.locator('#prompt').dispatchEvent('mousedown', { button: 0 });
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await area.focus();
    await page.keyboard.type('Draft after the window lost focus.');
    await area.click();
    await page.evaluate(SETTLED);
    await post(page, { ...payload, cards: [second], showing: 's2' });
    await post(page, payload);

    await area.waitFor({ timeout: 5_000 });
    assert.equal(await area.inputValue(), 'Draft after the window lost focus.');
  } finally {
    await browser.close();
  }
});

test('closing a saved edit with its mark retries another draft and keeps the closed edit parked through redraw', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    card.summaryHtml = '<p>One line with two comments.</p>';
    payload.comments = [
      savedDraftComment(card, 'first', 'summary', 'One line with two comments.'),
      savedDraftComment(card, 'second', 'summary', 'One line with two comments.'),
    ];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    const mark = page.locator('[data-control="linemark:first"]');
    const first = page.locator('[data-note="first"] .notearea');
    const next = page.locator('[data-note="second"] .notearea');
    const editFirst = page.locator('[data-control="noteedit:first"]');
    await mark.press('Enter', { timeout: 5_000 });
    await editFirst.click({ timeout: 5_000 });
    await first.fill('The edit to leave parked.');
    await page.locator('[data-control="noteedit:second"]').click({ timeout: 5_000 });
    await next.fill('The edit waiting to reopen.');
    await post(page, { ...payload, cards: [second], showing: 's2' });
    await post(page, payload);
    await first.waitFor({ timeout: 5_000 });

    await mark.press('Enter', { timeout: 5_000 });
    await next.waitFor({ timeout: 5_000 });
    assert.equal(await next.inputValue(), 'The edit waiting to reopen.');
    await next.press('Escape');
    const updated = { ...card, summaryHtml: card.summaryHtml + '<p>More response text.</p>' };
    await post(page, { type: 'activity', session: card.sessionId, card: updated });
    await page.locator('.turn .summary p').filter({ hasText: 'More response text.' }).waitFor();
    assert.equal(await first.count(), 0);
    assert.equal(await mark.getAttribute('aria-expanded'), 'false');

    await mark.press('Enter', { timeout: 5_000 });
    await editFirst.click({ timeout: 5_000 });
    assert.equal(await first.inputValue(), 'The edit to leave parked.');

    await first.fill('The edit to keep while adding a comment.');
    await selectCommentText(page, '.turn .summary p:last-child');
    const newComment = page.locator('.quoteslot .notearea');
    assert.equal(await first.count(), 0);
    assert.equal(await newComment.inputValue(), '');
    assert.equal(await newComment.evaluate((area) => document.activeElement === area), true);
    await newComment.press('Escape');
    await mark.press('Enter', { timeout: 5_000 });
    assert.equal(await page.locator('[data-note="first"] .notetext').textContent(), 'Saved first.');
    await editFirst.click({ timeout: 5_000 });
    assert.equal(await first.inputValue(), 'The edit to keep while adding a comment.');
  } finally {
    await browser.close();
  }
});

test('switching sessions restores each open comment box with its own draft', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const other = { ...payload, cards: [second], showing: 's2' };
    await post(page, payload);
    await openCommentDraft(page, payload.cards[0].key, 'The first draft.');

    await post(page, other);
    assert.deepEqual(await drawnKeys(page), [second.key], 'the comment box kept the first session on screen');
    const area = page.locator('.quoteslot .notearea');
    await area.waitFor({ state: 'hidden' });
    await openCommentDraft(page, second.key, 'The second draft.');

    await post(page, payload);
    await area.waitFor();
    assert.deepEqual(
      await drawnKeys(page),
      payload.cards.map((card) => card.key),
    );
    assert.equal(await area.inputValue(), 'The first draft.');
    assert.equal(await area.evaluate((node) => document.activeElement === node), true);

    await post(page, other);
    await area.waitFor();
    assert.equal(await area.inputValue(), 'The second draft.');
  } finally {
    await browser.close();
  }
});

test('switching from a saved comment edit to an empty session preserves the edit', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload } = twoSessionViews();
    const card = payload.cards[0];
    payload.comments = [
      {
        id: 'saved-comment',
        sessionId: card.sessionId,
        turnKey: card.key,
        part: 'summary',
        quote: 'Words no longer present.',
        note: 'The saved comment.',
        headline: card.headline,
        sessionTitle: card.sessionTitle || '',
        turnAt: card.startedAt || 1,
        at: 2,
      },
    ];
    await post(page, payload);
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    await page.locator('.offlinemark').click();
    await page.locator('.markfloat [data-control="noteedit:saved-comment"]').click();
    const area = page.locator('.markfloat .notearea');
    await area.fill('The unsaved edit.');
    const destination = page.locator('[data-control="rail:s2"]').first();
    await destination.click();
    assert.equal(await area.inputValue(), 'The unsaved edit.');

    await post(page, {
      ...payload,
      cards: [],
      showing: 's2',
      diagnosis: { message: 'No turns were read for this session.' },
      usage: { ...payload.usage, composer: null },
    });
    assert.deepEqual(await drawnKeys(page), [], 'the saved comment editor kept the first session on screen');
    assert.equal(await destination.evaluate((node) => node === document.activeElement), true);
    await area.waitFor({ state: 'hidden' });

    await post(page, payload);
    await area.waitFor();
    assert.equal(await area.inputValue(), 'The unsaved edit.');
    await area.press('Enter');
    assert.equal(
      await page.evaluate(`window.__posted.findLast(message => message.type === 'note')?.note?.note?.id`),
      'saved-comment',
    );
  } finally {
    await browser.close();
  }
});

test('a comment draft waits for its quoted text to return', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const { payload, second } = twoSessionViews();
    const card = payload.cards[0];
    card.summaryHtml = '<p>The original response text.</p>';
    await post(page, payload);
    await openCommentDraft(page, card.key, 'Keep this draft while the quote is gone.');

    await post(page, { ...payload, cards: [second], showing: 's2' });
    assert.deepEqual(await drawnKeys(page), [second.key], 'the comment box kept the first session on screen');
    const changed = { ...card, summaryHtml: '<p>The response text changed.</p>' };
    await post(page, { ...payload, cards: [changed, ...payload.cards.slice(1)] });
    await page.locator('.turn .summary p').filter({ hasText: 'The response text changed.' }).waitFor();
    const area = page.locator('.quoteslot .notearea');
    assert.equal(await area.count(), 0);

    const prompt = page.locator('#prompt');
    await prompt.fill('Keep typing here');
    await post(page, { type: 'activity', session: card.sessionId, card });
    await area.waitFor();
    assert.equal(await area.inputValue(), 'Keep this draft while the quote is gone.');
    await page.keyboard.type(' after the update.');
    assert.equal(await prompt.inputValue(), 'Keep typing here after the update.');
  } finally {
    await browser.close();
  }
});

test('a turn arriving beside the card the reader is reading draws at once', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(pageHtml());
    const { payload } = twoSessionViews();
    await post(page, payload);
    const key = payload.cards[0].key;
    await page.locator(`[data-control=${JSON.stringify(`card:${key}`)}]`).click();
    const selected = await heldOneCard(page);
    assert.ok(selected, 'nothing was selected, so the rule under test never engages');

    // A new turn beside the selected card draws without replacing that card.

    const later = { ...payload.cards[2], key: `${key}:later`, headline: 'A turn that arrived while they read.' };
    await post(page, { ...payload, cards: [...payload.cards, later] });
    assert.deepEqual(
      await drawnKeys(page),
      [...payload.cards.map((card) => card.key), later.key],
      'a turn arriving beside the card the reader is reading waited on their selection',
    );
    assert.equal(
      await page.evaluate(`getSelection().toString()`),
      selected,
      'the redraw dropped the selection it was told to keep',
    );
  } finally {
    await browser.close();
  }
});

// Two sessions with long replies, and the payload that shows some cards of one. The draft makes the prompt box of the
// first one higher.
function longSessions() {
  const payload = renderPayload() as Payload;
  const cardsOf = (sessionId: string): Payload['cards'] =>
    [1, 2, 3, 4, 5].map((hours) => ({
      ...(toCard(
        turn({
          sessionId,
          startedAt: NOW - hours * 3_600_000,
          endedAt: NOW - hours * 3_600_000 + 60_000,
          promptId: `p${hours}`,
          summary: `Reply ${hours}`,
          finished: true,
        }),
        false,
        NOW,
      ) as unknown as Payload['cards'][number]),
      summaryHtml: Array.from({ length: 40 }, (_, line) => `<p>${sessionId} turn ${hours} line ${line}</p>`).join(''),
    }));
  const draft = Array.from({ length: 6 }, (_, line) => `Draft line ${line}`).join('\n');
  const show = (showing: string, cards: Payload['cards'], loading = false) => ({
    ...payload,
    showing,
    cards,
    olderHistory: loading ? { kind: 'busy', label: 'Loading the newest turn.' } : null,
    usage: {
      ...payload.usage,
      composer: {
        ...payload.usage.composer!,
        sessionId: showing,
        live: [],
        queue: [],
        draft: showing === 's1' ? draft : '',
      },
    },
  });
  return { a: cardsOf('s1'), b: cardsOf('s2'), show };
}

const openCard = (page: Page, key: string) => page.locator(`article[data-key="${key}"] .head`).click();
const pageOffset = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollTop);
const lineTop = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).evaluate((node) => node.getBoundingClientRect().top);
// Scrolls until the line stands 150 px below the top of the window.
const readLine = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).evaluate((node) => {
    document.scrollingElement!.scrollTop += node.getBoundingClientRect().top - 150;
  });

test('each session opens at the place where the reader left it, and a new one at the top', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 900, height: 500 });
    await page.setContent(themed(pageHtml()));
    const { a, b, show } = longSessions();
    await post(page, show('s1', a.slice(1)));
    await openCard(page, a[2]!.key);
    await readLine(page, 's1 turn 3 line 20');
    const left = await lineTop(page, 's1 turn 3 line 20');
    const offsets = [await pageOffset(page)];

    await post(page, show('s2', b));
    offsets.push(await pageOffset(page));
    await openCard(page, b[4]!.key);
    await readLine(page, 's2 turn 5 line 30');
    offsets.push(await pageOffset(page));
    const other = await lineTop(page, 's2 turn 5 line 30');

    // While the other session showed, a turn arrived above the card, and the card grew above the line.
    const prompt = Array.from({ length: 5 }, (_, line) => `Prompt line ${line}`).join('\n');
    a[2] = { ...a[2]!, prompt };
    await post(page, show('s1', a));
    offsets.push(await pageOffset(page));
    const seen = `the offsets were ${offsets.join(', ')}`;
    assert.ok(Math.abs((await lineTop(page, 's1 turn 3 line 20')) - left) < 1, seen);
    assert.equal(offsets[1], 0, seen);

    await post(page, show('s2', b));
    assert.ok(Math.abs((await lineTop(page, 's2 turn 5 line 30')) - other) < 1, 'the second session lost its place');
    await page.evaluate(() => document.scrollingElement!.scrollTo(0, 0));
    await post(page, show('s1', a));
    await post(page, show('s2', b));
    assert.equal(await pageOffset(page), 0, 'a session left at the top opened further down');

    await post(page, show('s1', [a[0]!, a[1]!]));
    assert.equal(await pageOffset(page), 0, 'a place whose card is gone moved the page');

    // The end of the page leaves room for the prompt box, which is higher than in the other session.
    await post(page, show('s1', a));
    await openCard(page, a[4]!.key);
    await page.evaluate(() => document.scrollingElement!.scrollTo(0, 1e6));
    const end = await lineTop(page, 's1 turn 5 line 39');
    await post(page, show('s2', b));
    await post(page, show('s1', a));
    const back = await lineTop(page, 's1 turn 5 line 39');
    assert.ok(Math.abs(back - end) < 1, `the end of the page moved from ${end} to ${back}`);

    // While another session shows, an opened block closes, and then the response loses the lines that the reader sees.
    const [lines, turn2] = [b[1]!.summaryHtml!, `article[data-key="${b[1]!.key}"]`];
    const folded = `<details><summary>The log</summary>${lines}</details><p>The end</p>`;
    b[1] = { ...b[1]!, summaryHtml: folded };
    await post(page, show('s2', b));
    await openCard(page, b[1]!.key);
    await page.getByText('The log', { exact: true }).click();
    const seenAt = (node: Locator) =>
      node.evaluate((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        const heading = document.querySelector('.sessionsection .sessionrow')!.getBoundingClientRect().bottom;
        return Math.abs(top - heading) < 1 && bottom > heading;
      });
    await readLine(page, 's2 turn 2 line 30');
    await post(page, show('s1', a));
    await post(page, show('s2', b));
    assert.ok(await seenAt(page.locator(`${turn2} details`)), 'the closed block is not at the top of the view');
    await page.getByText('The log', { exact: true }).click();
    await readLine(page, 's2 turn 2 line 30');
    await post(page, show('s1', a));
    b[1] = { ...b[1]!, summaryHtml: '' };
    await post(page, show('s2', b));
    assert.ok(await seenAt(page.locator(turn2)), 'the shorter card is not at the top of the view');
  } finally {
    await browser.close();
  }
});

test('a session that loads in steps returns to its place, unless the reader or a jump moves first', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 900, height: 500 });
    await page.setContent(themed(pageHtml()));
    const { a, b, show } = longSessions();
    const line = 's1 turn 3 line 20';
    await post(page, show('s1', a));
    await openCard(page, a[4]!.key);
    await openCard(page, a[2]!.key);
    await readLine(page, line);
    const left = await lineTop(page, line);
    const loading = async () => {
      await post(page, show('s2', b));
      await post(page, show('s1', []));
    };
    const inPlace = async (message: string) => assert.ok(Math.abs((await lineTop(page, line)) - left) < 1, message);
    await loading();
    await page.keyboard.press('Shift');
    await post(page, show('s1', a.slice(0, 2), true));
    assert.equal(await pageOffset(page), 0, 'a draw without the card moved the page');
    await post(page, show('s1', a));
    await inPlace('the draw after the loading state did not return to the place');
    // The press of the reader on another session leaves this one before it shows a card.
    await loading();
    await page.mouse.click(600, 200);
    await loading();
    await post(page, show('s1', a));
    await inPlace('a session left while it loaded lost its place');
    // The newest turns are there without the card, and older turns bring it later.
    await loading();
    await post(page, show('s1', a.slice(0, 2)));
    await post(page, show('s1', a));
    assert.equal(await pageOffset(page), 0, 'older turns moved the page to a dropped place');
    await readLine(page, line);

    const acts: [string, () => Promise<void>][] = [
      ['key', () => page.keyboard.press('F2')],
      ['press', () => page.mouse.click(600, 200)],
      ['wheel', () => page.mouse.wheel(0, 1)],
    ];
    for (const [name, act] of acts) {
      await loading();
      await page.evaluate((type) => {
        (window as any).__act = new Promise((done) => addEventListener(type, done, { once: true }));
      }, { key: 'keydown', press: 'pointerdown', wheel: 'wheel' }[name]!);
      await act();
      await page.evaluate(() => (window as any).__act.then(() => undefined));
      await page.evaluate(() => document.scrollingElement!.scrollTo(0, 0));
      await post(page, show('s1', a));
      assert.equal(await pageOffset(page), 0, `a ${name} before the cards did not drop the place`);
      await readLine(page, line);
    }

    // The card of the place comes before the turn of a link.
    const target = a[4]!;
    await post(page, {
      ...show('s2', b),
      cards: [
        { ...b[0]!, summaryHtml: renderRichMarkdown(`[That turn](arc-session:s1#${target.startedAt}.p5)`) },
        b[1]!,
      ],
    });
    await openCard(page, b[0]!.key);
    await page.evaluate('window.__posted.length = 0');
    await page.getByRole('link', { name: 'Go to turn: That turn', exact: true }).focus();
    await page.keyboard.press('Enter');
    const [{ turn: asked }] = await sentOf(page, 'showSession');
    await post(page, show('s1', a.slice(0, 4)));
    assert.equal(await pageOffset(page), 0, 'the place showed before the turn of the link');
    await post(page, { type: 'turnReveal', session: 's1', request: asked.request, outcome: 'loaded' });
    await post(page, show('s1', a));
    await page.waitForFunction((key) => document.activeElement?.closest('article')?.dataset.key === key, target.key);
  } finally {
    await browser.close();
  }
});

test('the gear opens Settings with option pills and keyboard dismissal', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    const payload = renderPayload() as Payload;
    Object.assign(payload, { timelineLayout: { cardLayout: 'two-columns', promptPosition: 'below' } });
    await page.setContent(themed(pageHtml(), 'dark'));
    await post(page, payload);
    const gear = page.locator('#list .sessionheading .sessionlayout').first();
    assert.equal(await gear.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(await gear.getAttribute('aria-controls'), 'layoutpop');
    assert.equal(await gear.getAttribute('aria-expanded'), 'false');
    assert.equal(await gear.getAttribute('aria-label'), 'Settings');

    await gear.click();
    await page.evaluate(SETTLED);
    const dialog = page.locator('#layoutpop');
    const read = () =>
      page.evaluate(`(() => {
      const pop = document.getElementById('layoutpop');
      return {
        hidden: pop.hidden,
        role: pop.getAttribute('role'),
        label: pop.getAttribute('aria-label'),
        groups: [...pop.querySelectorAll('[role="radiogroup"]')]
          .map((group) => document.getElementById(group.getAttribute('aria-labelledby')).textContent),
        checked: [...pop.querySelectorAll('[role="radio"][aria-checked="true"]')].map((row) => row.dataset.control),
        rows: [...pop.querySelectorAll('[data-control^="layout:"]')].map((pill) => [pill.textContent, pill.dataset.hint]),
        focused: document.activeElement?.dataset.control ?? null,
        expanded: document.querySelector('#list .sessionlayout').getAttribute('aria-expanded'),
      };
    })()`) as Promise<{
        hidden: boolean;
        role: string;
        label: string;
        groups: string[];
        checked: string[];
        rows: string[][];
        focused: string | null;
        expanded: string;
      }>;
    const opened = await read();
    assert.deepEqual(opened, {
      hidden: false,
      role: 'dialog',
      label: 'Settings',
      groups: ['Card layout', 'Prompt', 'Response', 'Compact when idle'],
      checked: [
        'layout:cardLayout:two-columns',
        'layout:promptPosition:below',
        'layout:response:latest',
        'autocompact:whenIdle:false',
      ],
      // Each pill names its value and explains it in its hint, in the words the Settings editor shows.
      rows: [
        [
          'Auto',
          'The card lists its subagents, commits, and files beside the response on a wide card, and under Activity on a narrow one.',
        ],
        ['One column', 'The card lists its subagents, commits, and files under Activity.'],
        [
          'Compact',
          "The card keeps its subagents, commits, and files in the popovers under the figures in the card's top row.",
        ],
        ['Above the response', 'The prompt shows above the response, cut to two lines until you expand it.'],
        ['Below the response', 'The prompt shows below the response, cut to four lines until you expand it.'],
        ['Latest reply', 'The response shows the latest reply. Earlier replies and messages are in Activity.'],
        [
          'Replies',
          'The response shows the latest reply, then the earlier replies, newest first. Messages are in Activity.',
        ],
        [
          'Replies and messages',
          'The response shows the latest reply, then the earlier replies and the messages, newest first.',
        ],
      ],
      focused: 'layout:cardLayout:two-columns',
      expanded: 'true',
    });

    // The arrows move within one group and wrap, and a press posts the row's value.
    await page.keyboard.press('ArrowUp');
    assert.equal((await read()).focused, 'layout:cardLayout:compact');
    await page.keyboard.press('ArrowDown');
    assert.equal((await read()).focused, 'layout:cardLayout:two-columns');
    await page.keyboard.press('ArrowDown');
    assert.equal((await read()).focused, 'layout:cardLayout:one-column');
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    const posted = await page.evaluate(`window.__posted.filter((message) => message.type === 'setLayout')`);
    assert.deepEqual(posted, [{ type: 'setLayout', key: 'cardLayout', value: 'one-column' }]);

    // The dialog draws the value the host confirms, not the press.
    assert.deepEqual((await read()).checked, opened.checked);
    await page.evaluate(
      "window.postMessage({ type: 'layout', layout: { cardLayout: 'one-column', promptPosition: 'above', response: 'replies' } }, '*')",
    );
    await page.evaluate(SETTLED);
    assert.deepEqual((await read()).checked, [
      'layout:cardLayout:one-column',
      'layout:promptPosition:above',
      'layout:response:replies',
      'autocompact:whenIdle:false',
    ]);

    // The size shows only while idle compaction is on, and the focus stays on a control of the dialog.
    const autoCompact = async (whenIdle: boolean, idleMinimum: number) => {
      await page.evaluate(
        `window.postMessage({ type: 'autoCompact', autoCompact: ${JSON.stringify({ whenIdle, idleMinimum })} }, '*')`,
      );
      await page.evaluate(SETTLED);
      return read();
    };
    await dialog.getByRole('radio', { name: 'On', exact: true }).click();
    assert.deepEqual(await page.evaluate(`window.__posted.filter((message) => message.type === 'setAutoCompact')`), [
      { type: 'setAutoCompact', key: 'whenIdle', value: true },
    ]);
    const on = await autoCompact(true, 175_000);
    assert.equal(on.focused, 'autocompact:whenIdle:true', 'the size row took the focus from the pressed pill');
    assert.deepEqual(on.checked.slice(3), ['autocompact:whenIdle:true', 'autocompact:idleMinimum:175000']);
    await page.keyboard.press('Tab');
    assert.equal((await read()).focused, 'autocompact:idleMinimum:175000');
    assert.equal((await autoCompact(true, 200_000)).focused, 'autocompact:idleMinimum:200000');
    const off = await autoCompact(false, 200_000);
    assert.deepEqual([off.hidden, off.groups.length], [false, 4]);
    assert.equal(off.focused, 'autocompact:whenIdle:false', 'the size row took the focus with it');

    await page.keyboard.press('Escape');
    await page.evaluate(SETTLED);
    const closed = await read();
    assert.equal(closed.hidden, true, 'Escape left the dialog open');
    assert.equal(closed.expanded, 'false');
    assert.equal(
      await gear.evaluate((node) => node === document.activeElement),
      true,
      'Escape did not return focus to the gear that opened the dialog',
    );

    await gear.click();
    await page.evaluate(SETTLED);
    assert.equal(await dialog.isVisible(), true);
    await page.mouse.click(5, 880);
    await page.evaluate(SETTLED);
    assert.equal(await dialog.isHidden(), true, 'a press outside the dialog left it open');

    // Tab past the final dialog row closes the dialog even when the editor consumes the key without moving page focus.

    await gear.click();
    await page.evaluate(SETTLED);
    await page.keyboard.press('Tab');
    assert.equal(
      (await read()).focused,
      'layout:promptPosition:above',
      'Tab from the Card layout row did not reach the Prompt row',
    );
    await page.keyboard.press('Tab');
    assert.equal((await read()).focused, 'layout:response:replies', 'Tab did not reach the Response row');
    await page.keyboard.press('Tab');
    assert.equal((await read()).focused, 'autocompact:whenIdle:false');
    await page.keyboard.press('Tab');
    assert.equal((await read()).focused, 'settings-open');
    await page.evaluate(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))`,
    );
    await page.evaluate(SETTLED);
    assert.equal(await dialog.isHidden(), true, 'Tab past the last row left the dialog open with focus outside it');

    // The dialog follows its gear when the panel resizes, right edge to right edge.
    await gear.click();
    await page.evaluate(SETTLED);
    const edges = `(() => {
      const pop = document.getElementById('layoutpop').getBoundingClientRect();
      const gear = document.querySelector('#list .sessionlayout').getBoundingClientRect();
      return { pop: Math.round(pop.right), gear: Math.round(gear.right), top: Math.round(pop.top), below: Math.round(gear.bottom) };
    })()`;
    const size = page.viewportSize() ?? { width: 1280, height: 900 };
    await page.setViewportSize({ width: size.width - 120, height: size.height });
    await page
      .waitForFunction(`(() => { const e = ${edges}; return e.pop === e.gear; })()`, undefined, { timeout: 5_000 })
      .catch(() => undefined);
    const placed = (await page.evaluate(edges)) as { pop: number; gear: number; top: number; below: number };
    assert.equal(placed.pop, placed.gear, 'the dialog stayed where it was when the panel narrowed under it');
    assert.ok(placed.top >= placed.below, 'the dialog covers the gear that opened it');
    await page.keyboard.press('Escape');
  } finally {
    await browser.close();
  }
});

for (const relation of ['dispatched', 'reader'] as const) {
  test(`the ${relation} parent opens by pointer and by Enter from the heading walk`, async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('Edge or Chrome is required');
      return;
    }
    const page = await browser.newPage();
    try {
      await page.setContent(themed(pageHtml()));
      const payload = renderPayload() as Payload;
      const stats = 'section.sessionsection[data-session="s1"] .sessionstats';
      const row = payload.sessions.find((candidate) => candidate.id === 's1')!;
      // The fixture lists the parent because parent navigation requires a session row.

      payload.sessions.push({ ...row, id: 'parent-session-full-id', label: 'Plan the dispatch', shown: false });
      await post(page, payload);
      const plain = await page.locator(stats).evaluate((node) => node.outerHTML);
      row.parent = { id: 'parent-session-full-id', label: 'Plan the dispatch', relation };
      await post(page, payload);
      const chip = page.locator(`${stats} button.sessionparent`);
      assert.equal(await chip.innerText(), 'from Plan the dispatch');

      await page.evaluate(`window.__posted.length = 0`);
      await chip.click();
      assert.deepEqual(
        await page.evaluate(
          `window.__posted.filter((message) => message.type === '${relation === 'reader' ? 'showReaderParent' : 'showSession'}')`,
        ),
        [{ type: relation === 'reader' ? 'showReaderParent' : 'showSession', session: 'parent-session-full-id' }],
        'a press did not ask the host to open the session that started this one',
      );

      // The walk reaches it after the heading's figures and before the label controls.
      await page.evaluate(`document.querySelector('#list .session').focus()`);
      const walk: string[] = [];
      for (let step = 0; step < 12; step += 1) {
        await page.keyboard.press('ArrowDown');
        walk.push(await page.evaluate<string>(`document.activeElement?.className ?? ''`));
        if (walk.at(-1)?.includes('sessionlabel')) {
          break;
        }
      }
      const at = walk.findIndex((name) => name.includes('sessionparent'));
      assert.ok(at > 0, `the heading walk never reached the press: ${JSON.stringify(walk)}`);
      assert.match(
        walk[at - 1],
        /statdetail/,
        `the press does not follow the heading's figures: ${JSON.stringify(walk)}`,
      );
      assert.match(
        walk[at + 1] ?? '',
        /sessionlabel/,
        `the press does not come before the label controls: ${JSON.stringify(walk)}`,
      );
      await page.keyboard.press('ArrowUp');
      await page.evaluate(`window.__posted.length = 0`);
      await page.keyboard.press('Enter');
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page.evaluate(
          `window.__posted.filter((message) => message.type === '${relation === 'reader' ? 'showReaderParent' : 'showSession'}')`,
        ),
        [{ type: relation === 'reader' ? 'showReaderParent' : 'showSession', session: 'parent-session-full-id' }],
        'Enter did not ask the host to open the session that started this one',
      );

      delete row.parent;
      await post(page, payload);
      assert.equal(
        await page.locator(stats).evaluate((node) => node.outerHTML),
        plain,
        'a session with no parent draws figures that differ from a heading that never had one',
      );
    } finally {
      await browser.close();
    }
  });
}

// The subagent heading opens its parent by full session ID.

test('a subagent opened from its parent opens that parent again from its heading', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const parentId = '3c2fb9d1-d328-4ec5-ba28-b7c0cbf56a89';
    const childId = 'a4f1c9e2b7d3e8f06';
    const base = renderPayload() as Payload & { timelineLayout?: unknown };
    base.cards = [base.cards[LONG_TURN_INDEX]];
    base.timelineLayout = { cardLayout: 'one-column', promptPosition: 'above' };
    const agents = base.cards[0].agents as Array<Record<string, unknown>>;
    const agent = agents.find((candidate) => candidate.sessionId);
    assert.ok(agent, 'the fixture turn has no subagent that opens as a session');
    agent.sessionId = childId;
    // Both views list the parent and child rows required for navigation.

    const shownAs = (shown: string, other: string) => {
      const view = JSON.parse(JSON.stringify(base).replaceAll('"s1"', JSON.stringify(shown))) as Payload;
      const row = view.sessions.find((candidate) => candidate.id === shown)!;
      view.sessions.push({
        ...row,
        id: other,
        label: other === parentId ? 'Plan the review' : 'Audit the rail',
        shown: false,
      });
      return { view, row };
    };

    const parent = shownAs(parentId, childId);
    parent.row.label = 'Plan the review';
    await post(page, parent.view);
    const card = page.locator('#list .turn').first();
    await card.locator('.head').click();
    await page.evaluate(`window.__posted.length = 0`);
    await card.locator('.recordagents .agentrow .namelink').first().click();
    assert.deepEqual(
      await page.evaluate(`window.__posted.filter((message) => message.type === 'showSession')`),
      [{ type: 'showSession', session: childId }],
      "the Subagents row did not open the subagent's own session",
    );

    const child = shownAs(childId, parentId);
    child.row.label = 'Audit the rail';
    child.row.parent = { id: parentId, label: 'Plan the review', relation: 'subagent' };
    await post(page, child.view);
    const chip = page.locator(`section.sessionsection[data-session="${childId}"] .sessionstats button.sessionparent`);
    assert.equal(await chip.innerText(), 'from Plan the review');
    assert.equal(await chip.getAttribute('data-hint'), 'Subagent from Plan the review');
    assert.equal(await chip.getAttribute('data-hint-detail'), 'Opens the session that started this one');
    assert.equal(await chip.getAttribute('aria-label'), 'Subagent from Plan the review, opens that session');
    await page.evaluate(`window.__posted.length = 0`);
    await chip.click();
    assert.deepEqual(
      await page.evaluate(`window.__posted.filter((message) => message.type === 'showSession')`),
      [{ type: 'showSession', session: parentId }],
      'the subagent heading did not open the session that started it',
    );
  } finally {
    await browser.close();
  }
});

test('response browser menus arm nested web and literal HTML links without inheriting turn actions', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(themed(pageHtml()));
    const payload = renderPayload() as Payload;
    const card = {
      ...payload.cards[0],
      summaryHtml:
        '<p><a data-link="https://example.com/a.png?q=%25#part"><strong>Report</strong></a></p>' +
        '<p><a data-link="Report.HTML">HTML</a> <a data-link="/report%20.html" data-link-kind="file-citation">Literal</a></p>',
    };
    await post(page, { ...payload, cards: [card] });
    await page.locator(`[data-control=${JSON.stringify(`card:${card.key}`)}]`).click();
    const web = page.locator('a[data-link]').first();
    await web.locator('strong').dispatchEvent('contextmenu');
    const first = JSON.parse((await web.getAttribute('data-vscode-context'))!);
    assert.equal(first.arcLinkBrowser, 'web');
    assert.equal(first.arcSelection, false);
    assert.equal(first.arcTurn, false);
    assert.equal(first.arcComments, false);
    await web.dispatchEvent('contextmenu');
    const second = JSON.parse((await web.getAttribute('data-vscode-context'))!);
    assert.notEqual(first.linkMenuToken, second.linkMenuToken);
    for (const [index, destination] of [
      [1, { kind: 'path', path: 'Report.HTML' }],
      [2, { kind: 'fileCitation', path: '/report%20.html' }],
    ] as const) {
      const link = page.locator('a[data-link]').nth(index);
      await link.focus();
      await link.dispatchEvent('contextmenu');
      const context = JSON.parse((await link.getAttribute('data-vscode-context'))!);
      assert.equal(context.arcLinkBrowser, 'html');
      assert.deepEqual(context.linkDestination, destination);
    }
    const messages = await page.evaluate<unknown[]>(
      'window.__posted.filter(message => message.type === "armLinkMenu")',
    );
    assert.equal(messages.length, 4);
  } finally {
    await browser.close();
  }
});

// The counts that the page posted, after a closing page sends what it still held.
async function usageCounts(page: Page): Promise<Record<string, number>> {
  await page.evaluate(`window.dispatchEvent(new Event('pagehide'))`);
  const counts: Record<string, number> = {};
  const posted = (await page.evaluate(
    `window.__posted.filter((m) => m.type === 'panelUsageMetrics').map((m) => m.counts)`,
  )) as Record<string, number>[];
  for (const one of posted) for (const [key, value] of Object.entries(one)) counts[key] = (counts[key] ?? 0) + value;
  return counts;
}

const USAGE_PAGE = () =>
  themed(pageHtml().replace('const SAVED_STATE = {};', 'const SAVED_STATE = {"usageMetrics":true};'));

// The same one-run Activity breakdown that the panel shots draw, so the card shows a tool count.
function withActivity(card: Record<string, unknown>): void {
  Object.assign(card, {
    activity: [
      {
        kind: 'run',
        id: 'usage-run',
        status: 'done',
        count: 5,
        failed: 0,
        earlier: 0,
        line: '5 tool calls',
        code: '',
        figure: '',
        since: null,
        title: '',
        label: '5 tool calls',
        mix: '5 run',
        steps: [],
      },
    ],
    activityCounts: [],
    activityToolCategories: [{ key: 'commands', label: 'run', count: 5 }],
    toolTally: [{ name: 'exec', count: 5, category: 'commands' }],
  });
}

test('a session opened from the list and from a subagent row counts at its origin', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(USAGE_PAGE());
    const payload = renderPayload() as Payload & { timelineLayout?: unknown };
    payload.cards = [payload.cards[LONG_TURN_INDEX]];
    // The one-column layout lists the subagent rows in the card body.
    payload.timelineLayout = { cardLayout: 'one-column', promptPosition: 'above' };
    await post(page, payload);
    await page.locator('[data-control^="rail:"]:not([aria-current="true"])').first().click();
    const card = page.locator('#list .turn').first();
    await card.locator('.head').click();
    await card.locator('.recordagents .agentrow .namelink').first().click();
    const counts = await usageCounts(page);
    assert.equal(counts['view:show=list-all'], 1, JSON.stringify(counts));
    assert.equal(counts['view:show=subagent'], 1, JSON.stringify(counts));
    assert.equal(counts['view:show=other'], undefined, JSON.stringify(counts));
  } finally {
    await browser.close();
  }
});

test('reader toggles and popover openings count once across redraws', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('A browser is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setContent(USAGE_PAGE());
    const payload = renderPayload() as Payload & { timelineLayout?: unknown };
    payload.cards = [payload.cards[LONG_TURN_INDEX]];
    // The one-column layout lists the subagent rows in the card body.
    payload.timelineLayout = { cardLayout: 'one-column', promptPosition: 'above' };
    withActivity(payload.cards[0]);
    // The page's clock stands one hour after the turn started, and only the test moves it.
    const startedAt = Date.UTC(2026, 11, 30, 12);
    payload.cards[0].startedAt = startedAt;
    await page.evaluate(`window.__now = ${startedAt + 3_600_000}; Date.now = () => window.__now`);
    await post(page, payload);
    // Two presses of the turn head open and close the card once each.
    await page.locator('.turn .head').click();
    await page.locator('.turn .head').click();
    // A redraw with a changed card, and one with the same card, count nothing.
    payload.cards[0].summaryHtml = '<p>The response changed.</p>';
    await post(page, payload);
    await post(page, payload);
    await page.locator('article.turn button.statchip[data-metric="cost"]').first().hover();
    await page.waitForFunction(`!document.getElementById('chippop').hidden`);
    // A redraw neither ends nor restarts the time that the popover is open, so half of the second passes on each side.
    await page.evaluate(`window.__now += 500`);
    payload.cards[0].summaryHtml = '<p>The response changed again.</p>';
    payload.cards[0].chips = JSON.parse(JSON.stringify(payload.cards[0].chips).replaceAll('Output', 'Changed output'));
    await post(page, payload);
    await page.waitForFunction(`document.getElementById('chippop').textContent.includes('Changed output')`);
    await page.evaluate(`window.__now += 500`);
    // Shift on the head opens the card through its bulk path, which is no press of the card's own toggle.
    await page.keyboard.press('Escape');
    await page.locator('.turn .head').click({ modifiers: ['Shift'] });
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.turn .head').getAttribute('aria-expanded'), 'true');
    // The Activity tool count opens a popover of its own kind.
    await page.locator('.turn .acttool').first().click();
    await page.waitForFunction(`!document.getElementById('chippop').hidden`);
    await page.evaluate(`window.__now += 1000`);
    await page.keyboard.press('Escape');
    // A figure of a subagent row in the open card opens a popover of its own metric.
    const figure = page.locator('.turn .recordagents .agentrow .railstatchip.has-detail').first();
    const metric = await figure.getAttribute('data-metric');
    await figure.click();
    await page.waitForFunction(`!document.getElementById('chippopnested').hidden`);
    const counts = await usageCounts(page);
    assert.equal(counts['view:card=expand'], 1, JSON.stringify(counts));
    assert.equal(counts['view:card=collapse'], 1, JSON.stringify(counts));
    assert.equal(counts['view:popover=tools'], 1, JSON.stringify(counts));
    assert.equal(counts[`view:popover=${metric}`], metric === 'cost' ? 2 : 1, JSON.stringify(counts));
    assert.equal(counts['view:popover=other'], undefined, JSON.stringify(counts));
    const timed = Object.entries(counts).filter(([key]) => /^view:(?:popover-held|card-age)=/.test(key));
    assert.deepEqual(Object.fromEntries(timed), {
      'view:popover-held=cost': 1,
      'view:popover-held=tools': 1,
      'view:card-age=day': 1,
    });
  } finally {
    await browser.close();
  }
});

// Three finished cards of one session, newest first, and a bookmark on the oldest. `far` leaves its card out until a jump.
function bookmarkedPayload(): { near: Payload; far: Payload } {
  const payload = renderPayload() as Payload;
  const cards = [1, 2, 60].map((hours, index) =>
    toCard(
      turn({
        sessionId: 's1',
        startedAt: NOW - hours * 3_600_000,
        endedAt: NOW - hours * 3_600_000 + 60_000,
        prompt: `Prompt ${index}`,
        summary: `Reply ${index}`,
        finished: true,
      }),
      false,
      NOW,
    ),
  ) as unknown as Payload['cards'];
  const oldest = cards[2]!;
  const olderHistory = { kind: 'load', label: 'Load older turns', token: 't1', session: 's1', auto: false } as const;
  const bookmarks = [{ sessionId: 's1', startedAt: oldest.startedAt!, headline: oldest.headline, at: NOW }];
  const near = { ...payload, cards: cards.slice(0, 2), showing: 's1', bookmarks, olderHistory };
  return { near, far: { ...near, cards, olderHistory: { ...olderHistory, token: 't2', gap: oldest.key } } };
}

const sentOf = (page: Page, type: string) =>
  page.evaluate((kind) => (window as any).__posted.filter((message: any) => message.type === kind), type) as Promise<
    any[]
  >;

async function openBookmarkPage(page: Page, payload: Payload): Promise<void> {
  await page.setContent(pageHtml());
  await post(page, payload);
}

test('a press bookmarks a card without opening it, and the figure lists the turn and goes to its card', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    const { near } = bookmarkedPayload();
    const [first, card] = near.cards;
    await openBookmarkPage(page, { ...near, bookmarks: [] });
    assert.equal(await page.locator('[data-metric="bookmarks"]').count(), 0);
    const button = page.locator(`[data-control="bookmark:${card.key}"]`);
    await button.click();
    const [{ change }] = await sentOf(page, 'bookmark');
    assert.deepEqual([change.op, change.startedAt, change.headline], ['set', card.startedAt, card.headline]);
    const head = page.locator(`article[data-key="${card.key}"] .head`);
    const opened = await head.getAttribute('aria-expanded');
    await page.evaluate((message) => window.postMessage(message, '*'), {
      type: 'bookmarks',
      bookmarks: [{ sessionId: 's1', startedAt: card.startedAt, headline: card.headline, at: 1 }],
    });
    await page.locator('[data-metric="bookmarks"]').click();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator(`[data-control="bookmark:${first.key}"]`).getAttribute('aria-pressed'), 'false');
    assert.equal(opened, 'false', 'the press opened the card');
    await page.locator('.chippop-bookmarks .chippopnamelink').press('Enter');
    await page.waitForFunction((key) => document.activeElement?.closest('article')?.dataset.key === key, card.key);
    assert.equal(await head.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.chippop-bookmarks:not([hidden])').count(), 0);
    assert.equal((await sentOf(page, 'revealTurn')).length, 0, 'a drawn turn was read again');
  } finally {
    await browser.close();
  }
});

test('a press on a turn link or the button of a draft goes to the card, and a key before the draw keeps the page', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 900, height: 400 });
    const { far } = bookmarkedPayload();
    const from = { ...far, bookmarks: [], olderHistory: null } as Payload;
    const cards = [1, 2, 60].map((hours, index) =>
      toCard(
        turn({
          sessionId: 's2',
          startedAt: NOW - hours * 3_600_000,
          endedAt: NOW - hours * 3_600_000 + 60_000,
          promptId: `p${index}`,
          summary: `Reply ${index}`,
          finished: true,
        }),
        false,
        NOW,
      ),
    ) as unknown as Payload['cards'];
    for (const card of cards) Object.assign(card, { summaryHtml: '<p>A long reply.</p>'.repeat(80) });
    const target = cards[2]!;
    const href = `arc-session:s2#${target.startedAt}.p2`;
    from.cards[0] = { ...from.cards[0], summaryHtml: renderRichMarkdown(`[That turn](${href})`) } as never;
    await openBookmarkPage(page, from);
    await page.locator(`article[data-key="${from.cards[0].key}"] .head`).click();
    const link = page.getByRole('link', { name: 'Go to turn: That turn', exact: true });
    const press = async () => {
      await page.evaluate('window.__posted.length = 0');
      await link.focus();
      await page.keyboard.press('Enter');
      const [message] = await sentOf(page, 'showSession');
      const { request, ...named } = message.turn;
      assert.deepEqual(
        { ...message, turn: named },
        {
          type: 'showSession',
          session: 's2',
          responseLink: true,
          turn: { startedAt: target.startedAt, promptId: 'p2' },
        },
      );
      return request as string;
    };
    const answer = (request: string) =>
      page.evaluate((message) => window.postMessage(message, '*'), {
        type: 'turnReveal',
        session: 's2',
        request,
        outcome: 'loaded',
      });
    const to = { ...from, showing: 's2', cards, rail: from.rail } as Payload;
    const head = page.locator(`article[data-key="${target.key}"] .head`);
    const stopped = await press();
    await page.keyboard.press('Shift');
    assert.deepEqual(await sentOf(page, 'stopReveal'), [], 'a modifier key alone ended the jump');
    await page.keyboard.press('F2');
    assert.deepEqual(await sentOf(page, 'stopReveal'), [{ type: 'stopReveal', request: stopped }]);
    await answer(stopped);
    await post(page, to);
    await page.evaluate(SETTLED);
    assert.equal(await head.getAttribute('aria-expanded'), 'false', 'a stopped jump opened the card');
    await post(page, from);
    await answer(await press());
    await post(page, to);
    await page.waitForFunction((key) => document.activeElement?.closest('article')?.dataset.key === key, target.key);
    await page.evaluate(SETTLED);
    assert.equal(await head.getAttribute('aria-expanded'), 'true');
    const placed = await head.evaluate((node) => {
      const { top } = node.getBoundingClientRect();
      return top >= 0 && top < window.innerHeight && node.ownerDocument.scrollingElement!.scrollHeight > 800;
    });
    assert.equal(placed, true, 'the draw of the session moved the page away from the card');
    // The button of a draft leaves with its prompt box while it has the focus, before the card of its turn comes.
    const origin = {
      sessionId: 's2',
      turnKey: target.key,
      turn: { startedAt: target.startedAt, promptId: 'p2' },
      label: 'From another session',
      name: 'Show the session where this draft began',
    };
    const composer = from.usage.composer!;
    const draft = { ...composer, sessionId: 'draft:new', draft: 'Look at this.', origin } as typeof composer;
    await post(page, {
      ...from,
      showing: 'draft:new',
      cards: [],
      usage: { ...from.usage, composer: draft },
    } as Payload);
    await page.evaluate('window.__posted.length = 0');
    const button = page.getByRole('button', { name: origin.name, exact: true });
    await button.focus();
    await page.keyboard.press('Enter');
    const [message] = await sentOf(page, 'showSession');
    const { request } = message.turn;
    assert.deepEqual(message, { type: 'showSession', session: 's2', turn: { ...origin.turn, request } });
    const source = { ...to, usage: { ...to.usage, composer: { ...composer, sessionId: 's2' } } } as Payload;
    await post(page, { ...source, cards: cards.slice(0, 2) });
    await button.waitFor({ state: 'detached' });
    await answer(request);
    await post(page, source);
    await page.waitForFunction((key) => document.activeElement?.closest('article')?.dataset.key === key, target.key);
    assert.deepEqual(await sentOf(page, 'stopReveal'), []);
  } finally {
    await browser.close();
  }
});

test('the host hears of a turn link under the pointer or the focus once, and of its end by a move, a scroll or a draw', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.setViewportSize({ width: 900, height: 400 });
    const { near } = bookmarkedPayload();
    const payload = { ...near, bookmarks: [], olderHistory: null } as Payload;
    const [first] = payload.cards;
    const text = (links: string) =>
      ({
        ...payload,
        cards: [
          { ...first, summaryHtml: renderRichMarkdown(links) + '<p>A long reply.</p>'.repeat(80) },
          ...payload.cards.slice(1),
        ],
      }) as Payload;
    await openBookmarkPage(
      page,
      text('[One **bold**](arc-session:s2#5.p) [Two](arc-session:s3#6.q) [Plain](arc-session:s2)'),
    );
    await page.locator(`article[data-key="${first.key}"] .head`).click();
    const one = { session: 's2', startedAt: 5, promptId: 'p' };
    const two = { session: 's3', startedAt: 6, promptId: 'q' };
    const heard: unknown[] = [];
    const next = async (...turns: unknown[]) => {
      heard.push(...turns);
      await page.waitForFunction(
        (count) => (window as any).__posted.filter(({ type }: any) => type === 'pointTurnLink').length >= count,
        heard.length,
      );
      assert.deepEqual(
        (await sentOf(page, 'pointTurnLink')).map(({ turn }) => turn),
        heard,
      );
    };
    const links = page.locator('a[data-link]');
    await links.nth(0).hover({ position: { x: 2, y: 5 } });
    await next(one);
    await links.nth(0).locator('strong').hover();
    await links.nth(1).hover();
    await next(two);
    await links.nth(2).hover();
    await next(null);
    await links.nth(1).focus();
    await next(two);
    // The pointer counts before the focus.
    await links.nth(0).hover();
    await next(one);
    await links.nth(2).hover();
    await next(two);
    await links.nth(2).focus();
    await next(null);
    await links.nth(0).hover();
    await next(one);
    await page.evaluate(() => window.scrollBy(0, 300));
    await next(null);
    await page.evaluate(() => window.scrollBy(0, -300));
    await next(one);
    await post(page, text('No link.'));
    await next(null);
    await page.mouse.move(0, 0);
    await post(page, text('[Two](arc-session:s3#6.q)'));
    await links.nth(0).focus();
    await next(two);
    await post(page, text('No link.'));
    await next(null);
  } finally {
    await browser.close();
  }
});

test('a jump to a far turn waits in its row, then draws the gap and moves to the card', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 900, height: 400 });
    const { near, far } = bookmarkedPayload();
    Object.assign(far.cards[2], { summaryHtml: '<p>A long reply.</p>'.repeat(80) });
    await openBookmarkPage(page, near);
    const row = page.locator('.chippop-bookmarks .chippopnamelink');
    const status = page.locator('.chippopstatus:visible');
    const answer = (request: string, outcome: string) =>
      page.evaluate((message) => window.postMessage(message, '*'), {
        type: 'turnReveal',
        session: 's1',
        request,
        outcome,
      });
    const rowFocused = () => page.evaluate(() => !!document.activeElement?.matches('.chippopnamelink'));
    await page.locator('[data-metric="bookmarks"]').press('Enter');
    assert.equal(await rowFocused(), true, 'Enter on the figure left the focus outside the list');
    const live = await page.locator('.bookmarkstatus').elementHandle();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.chippopstatus')?.textContent === 'Finding this turn.');
    assert.equal(await rowFocused(), true, 'the redraw of the list lost the focus');
    assert.equal(await live!.evaluate((node) => node.isConnected && node.textContent), 'Finding this turn.');
    assert.equal(await row.getAttribute('aria-disabled'), 'true');
    const [first] = await sentOf(page, 'revealTurn');
    await answer(first.request, 'absent');
    await page.waitForFunction(() => document.querySelector('.chippopstatus')?.textContent?.startsWith('Arc did not'));
    assert.equal(await rowFocused(), true);
    assert.equal(await live!.evaluate((node) => node.isConnected && node.textContent?.startsWith('Arc did not')), true);
    // Another panel removes the focused row of a long list.
    const saved = near.bookmarks as { startedAt: number; headline: string }[];
    const older = Array.from({ length: 60 }, (_, at) => ({
      ...saved[0],
      startedAt: saved[0].startedAt - (at + 1) * 60_000,
      headline: `Older ${at}`,
    }));
    const list = (bookmarks: typeof older) => post(page, { type: 'bookmarks', bookmarks });
    const focusedRow = () =>
      page.evaluate(() => {
        const node = document.activeElement!;
        const box = node.getBoundingClientRect();
        const heading = document.querySelector('.chippop-bookmarks > .chippophead')!.getBoundingClientRect();
        const pop = document.querySelector('.chippop-bookmarks')!;
        const seen = box.top >= heading.bottom - 1 && box.bottom <= pop.getBoundingClientRect().bottom;
        return { label: node.textContent, seen, scrolled: pop.scrollTop };
      });
    await list([...saved, ...older]);
    await row.nth(41).focus();
    const { scrolled } = await focusedRow();
    assert.ok(scrolled > 0, 'the list did not scroll');
    const fewer = older.filter((_, at) => at !== 40);
    await list([...saved, ...fewer]);
    assert.deepEqual(await focusedRow(), { label: 'Older 41', seen: true, scrolled });
    await row.last().focus();
    await list([...saved, ...fewer.slice(0, -1)]);
    const { label, seen } = await focusedRow();
    assert.deepEqual([label, seen], ['Older 58', true]);
    await list(saved);
    await row.click();
    const second = (await sentOf(page, 'revealTurn'))[1];
    await answer(first.request, 'failed');
    // A selection across two cards holds the draw back, and the jump waits for it.
    await page.evaluate(() => {
      const [a, b] = document.querySelectorAll('article.turn .head');
      getSelection()!.setBaseAndExtent(a, 0, b, b.childNodes.length);
    });
    await post(page, far);
    await answer(second.request, 'loaded');
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('article.turn').count(), 2, 'the selection held no draw back');
    assert.equal(await status.textContent(), 'Finding this turn.');
    await page.evaluate(() => getSelection()!.removeAllRanges());
    const key = far.cards[2].key;
    await page.waitForFunction((held) => document.activeElement?.closest('article')?.dataset.key === held, key);
    assert.equal(await status.count(), 0);
    const placed = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('article.turn'));
      return {
        controls: document.querySelectorAll('[data-control="olderHistory"]').length,
        long: cards[2].getBoundingClientRect().height > window.innerHeight,
        below:
          cards[2].querySelector('.cardheading')!.getBoundingClientRect().top >=
          document.querySelector('.sessionrow')!.getBoundingClientRect().bottom - 1,
        seen: cards[2].querySelector('.cardheading')!.getBoundingClientRect().bottom <= window.innerHeight,
      };
    });
    assert.deepEqual(placed, { controls: 1, long: true, below: true, seen: true });
    const order = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('article.turn, .gaprow')).map(
          (node) => node.dataset.key ?? 'gap',
        ),
      );
    const drawn = [far.cards[0].key, far.cards[1].key, 'gap', key];
    assert.deepEqual(await order(), drawn);
    await post(page, { type: 'activity', cards: [{ ...far.cards[0], label: 'Changed' }] });
    assert.deepEqual(await order(), drawn, 'an activity batch dropped the gap row');
    // A new turn redraws the timeline and leaves the row and the far card in place.
    const newer = { ...far.cards[0], key: 's1:newer', startedAt: NOW };
    await post(page, { ...far, cards: [newer, ...far.cards] });
    assert.deepEqual(await order(), ['s1:newer', ...drawn]);
    assert.equal(
      await page.evaluate((held) => document.activeElement?.closest('article')?.dataset.key === held, key),
      true,
    );
  } finally {
    await browser.close();
  }
});

test('the turns before a far page load at the end of the list, beside the control of the gap', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    const { far } = bookmarkedPayload();
    const gap = far.olderHistory as object;
    const end = { kind: 'load', label: 'Load older turns', session: 's1', part: 7 };
    const draw = (order: object, last: object | undefined) =>
      post(page, { ...far, olderHistory: { ...gap, ...order, ...(last && { end: last }) } });
    await openBookmarkPage(page, { ...far, olderHistory: { ...gap, end: { ...end, auto: false, token: 'far:1' } } });
    const rows = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '.timeline-gap [data-control], .gaprow ~ *, [data-control^="olderHistory"]',
          ),
        )
          .filter((node) => node.dataset.control)
          .map((node) => [node.dataset.control, node.tagName, !!node.closest('.gaprow')]),
      );
    assert.deepEqual(await rows(), [
      ['olderHistory', 'BUTTON', true],
      ['olderHistoryEnd', 'BUTTON', false],
    ]);
    const last = page.locator('[data-control="olderHistoryEnd"]');
    await last.scrollIntoViewIfNeeded();
    // The control waits while the gap reads, so its token stays unused. It loads by itself when that read ends.
    await page.evaluate(SETTLED);
    assert.deepEqual(await sentOf(page, 'loadOlder'), []);
    await draw({ token: 't3' }, { ...end, auto: true, token: 'far:1' });
    await page.waitForFunction(`window.__posted.some(message => message.type === 'loadOlder')`);
    await draw({ kind: 'load', token: 't3' }, { kind: 'busy', label: 'Loading older turns.', session: 's1', part: 7 });
    assert.equal(await last.textContent(), 'Loading older turns.');
    assert.equal(await page.locator('.gaprow [data-control]').textContent(), 'Load older turns');
    // The gap keeps its own token, so a press there does not use up the token of the end.
    await page.locator('.gaprow button').click();
    await draw({ token: 't4' }, { ...end, auto: true, token: 'far:2' });
    await page.waitForFunction(`window.__posted.filter(message => message.type === 'loadOlder').length === 3`);
    await page.locator('.gaprow button').click();
    await draw({ token: 't5' }, { ...end, auto: true, token: 'far:2' });
    await page.evaluate(SETTLED);
    assert.deepEqual(await sentOf(page, 'loadOlder'), [
      { type: 'loadOlder', session: 's1', token: 'far:1', part: 7, auto: true },
      { type: 'loadOlder', session: 's1', token: 't3' },
      { type: 'loadOlder', session: 's1', token: 'far:2', part: 7, auto: true },
      { type: 'loadOlder', session: 's1', token: 't4' },
    ]);
    // A redraw keeps the focus on the control that held it.
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.control);
    await last.focus();
    await draw({ token: 't6' }, { ...end, kind: 'retry', auto: false, token: 'far:3' });
    assert.equal(await focused(), 'olderHistoryEnd');
    await page.locator('.gaprow button').focus();
    await draw({ token: 't7' }, { ...end, auto: false, token: 'far:4' });
    assert.equal(await focused(), 'olderHistory');
    // The far page starts at the first turn, so the end of the list holds no row. The focus goes to the last card, and the
    // page does not scroll to it.
    await draw({ token: 't8' }, { kind: 'busy', label: 'Loading older turns.', session: 's1', part: 7 });
    await last.focus();
    // The window is too low for the last card, so the page would scroll to it.
    await page.setViewportSize({ width: 1280, height: 200 });
    const place = () => page.evaluate(() => document.scrollingElement!.scrollTop);
    const scrolled = await page.evaluate(() => {
      window.scrollTo(0, 0);
      return document.scrollingElement!.scrollTop;
    });
    const lastCard = page.locator('article.turn').last();
    assert.ok(
      (await lastCard.boundingBox())!.y > 200,
      'the last card must start below the view before the focus moves',
    );
    await draw({ token: 't8' }, undefined);
    assert.deepEqual(await rows(), [['olderHistory', 'BUTTON', true]]);
    const focusedCard = () =>
      page.evaluate(() => document.activeElement?.closest<HTMLElement>('article.turn')?.dataset.key);
    assert.equal(await focusedCard(), (far.cards as { key: string }[]).at(-1)!.key);
    assert.equal(await place(), scrolled);
    // The gap closes, so the control of the turns in order takes the end of the list and the focus.
    await draw({ token: 't9' }, { ...end, auto: false, token: 'far:5' });
    await last.focus();
    await post(page, { ...far, olderHistory: { ...gap, gap: undefined, auto: false, token: 't10' } });
    assert.deepEqual(await rows(), [['olderHistory', 'BUTTON', false]]);
    assert.equal(await focused(), 'olderHistory');
  } finally {
    await browser.close();
  }
});

test('the button of a list row removes its bookmark, and the focus stays in the list or its session heading', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    const { near } = bookmarkedPayload();
    const startedAt = (near.bookmarks as { startedAt: number }[])[0]!.startedAt;
    const saved = ['Newest', 'Middle', 'Oldest'].map((headline, at) => ({
      sessionId: 's1',
      startedAt: startedAt - at * 60_000,
      promptId: `p${at}`,
      headline,
      at,
    }));
    await openBookmarkPage(page, { ...near, bookmarks: saved });
    const list = (bookmarks: typeof saved) => post(page, { type: 'bookmarks', bookmarks });
    const figure = page.locator('[data-metric="bookmarks"]');
    const removes = page.locator('.chippop-bookmarks .chippopremove');
    const names = page.locator('.chippop-bookmarks .chippopnamelink');
    const opacity = () => removes.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).opacity));
    const focused = () =>
      page.evaluate(() => {
        const node = document.activeElement!;
        return node === document.body ? 'body' : (node.getAttribute('aria-label') ?? node.className);
      });
    // The host hears of each new row under the pointer or the focus once, and of the end of a list that had one.
    const pointed = async (...rows: (number | null)[]) => {
      await page.waitForFunction(
        (count) => (window as any).__posted.filter(({ type }: any) => type === 'pointBookmark').length >= count,
        rows.length,
      );
      assert.deepEqual(
        (await sentOf(page, 'pointBookmark')).map(({ turn }) => turn),
        rows.map((row) =>
          row === null ? null : { session: 's1', startedAt: saved[row]!.startedAt, promptId: saved[row]!.promptId },
        ),
      );
    };
    await figure.click();
    await names.nth(1).hover();
    await removes.nth(1).hover();
    await names.nth(1).hover();
    await pointed(1);
    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await pointed(1, null);
    await figure.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowDown');
    await pointed(1, null, 0, 1);
    // The first Escape closes the hint of the button.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await pointed(1, null, 0, 1, null);
    // A list that closes without a row under the pointer or the focus sends nothing.
    await figure.click();
    await removes.first().waitFor();
    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await removes.first().waitFor({ state: 'hidden' });
    await pointed(1, null, 0, 1, null);
    // A press pins the list. The button shows on the row under the pointer alone.
    await figure.click();
    await removes.first().waitFor();
    await page.mouse.move(0, 0);
    assert.deepEqual(await opacity(), ['0', '0', '0']);
    await names.nth(1).hover();
    assert.deepEqual(await opacity(), ['0', '1', '0']);
    assert.match((await removes.nth(1).getAttribute('aria-label'))!, /^Remove bookmark: Middle, /);
    // A pointer press removes the row, keeps the list, moves no focus and starts no jump.
    const atRest = await focused();
    await removes.nth(1).click();
    const [{ change }] = await sentOf(page, 'bookmark');
    assert.deepEqual([change.op, change.startedAt, change.promptId], ['remove', saved[1]!.startedAt, 'p1']);
    await list([saved[0]!, saved[2]!]);
    // The second click of a double-click lands on the button that moved under the pointer.
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    assert.equal((await sentOf(page, 'bookmark')).length, 1, 'a double-click removed two bookmarks');
    assert.equal(await page.locator('.chippop-bookmarks.pinned:not([hidden])').count(), 1);
    assert.equal(await focused(), atRest);
    assert.equal((await sentOf(page, 'revealTurn')).length, 0);
    await page.keyboard.press('Escape');
    await page.mouse.move(0, 0);
    // The keys remove a row, and the button that takes its place has the focus, or the new last one.
    await list(saved);
    await figure.press('Enter');
    await page.keyboard.press('Tab');
    assert.match(await focused(), /^Remove bookmark: Newest/);
    assert.deepEqual(await opacity(), ['1', '0', '0']);
    await page.keyboard.press('ArrowDown');
    assert.match(await focused(), /^Remove bookmark: Middle/);
    const sent = (await sentOf(page, 'bookmark')).length;
    await page.keyboard.down('Enter');
    await list([saved[0]!, saved[2]!]);
    assert.match(await focused(), /^Remove bookmark: Oldest/);
    // A second press without a release is the repeat of a held key.
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal((await sentOf(page, 'bookmark')).length, sent + 1, 'a held Enter removed two bookmarks');
    await page.keyboard.press('Enter');
    await list([saved[0]!]);
    assert.match(await focused(), /^Remove bookmark: Newest/);
    // With the focus on the name of a row, a press on its button still moves to the button that replaces it.
    await list(saved);
    await names.nth(0).focus();
    await removes.nth(0).click();
    await list(saved.slice(1));
    assert.match(await focused(), /^Remove bookmark: Middle/);
    // A removal of the row that is being jumped to stops the jump.
    await names.nth(0).click();
    await removes.nth(0).click();
    await list(saved.slice(2));
    const [{ request }] = await sentOf(page, 'revealTurn');
    assert.deepEqual(await sentOf(page, 'stopReveal'), [{ type: 'stopReveal', request }]);
    assert.equal(await page.locator('.bookmarkstatus').textContent(), '');
    // The last bookmark takes the list and the figure with it, and the session heading takes the focus.
    await removes.nth(0).focus();
    await page.keyboard.press('Enter');
    await list([]);
    assert.equal(await page.locator('.chippop-bookmarks:not([hidden])').count(), 0);
    assert.equal(await page.evaluate(() => !!document.activeElement?.matches('.sessionrow button.session')), true);
    // So does a removal from elsewhere while the figure has the focus.
    await list(saved.slice(0, 1));
    await figure.focus();
    await page.keyboard.press('Escape');
    await list([]);
    assert.equal(await page.evaluate(() => !!document.activeElement?.matches('.sessionrow button.session')), true);
  } finally {
    await browser.close();
  }
});

test('a closed list and another session each stop the jump, and a late draw moves nothing', async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('Edge or Chrome is required');
    return;
  }
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 900, height: 400 });
    const { near, far } = bookmarkedPayload();
    await openBookmarkPage(page, near);
    const stopped = (count: number) =>
      page.waitForFunction(
        (wanted) => (window as any).__posted.filter((message: any) => message.type === 'stopReveal').length === wanted,
        count,
      );
    await page.locator('[data-metric="bookmarks"]').click();
    await page.locator('.chippop-bookmarks .chippopnamelink').click();
    await page.keyboard.press('Escape');
    await stopped(1);
    await page.locator('[data-metric="bookmarks"]').click();
    assert.equal(
      await page.locator('.chippopstatus:visible').count(),
      0,
      'the row still says that it looks for the turn',
    );
    await page.locator('.chippop-bookmarks .chippopnamelink').click();
    await post(page, { ...near, cards: near.cards.map((card) => ({ ...card, sessionId: 's2' })), showing: 's2' });
    await stopped(2);
    await post(page, far);
    assert.equal(await page.evaluate(() => document.scrollingElement!.scrollTop), 0);
    assert.equal(await page.locator('.chippopstatus:visible').count(), 0);
  } finally {
    await browser.close();
  }
});
