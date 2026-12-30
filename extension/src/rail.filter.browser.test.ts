// Session list queries, completion, cost filters, header counts, and lenses.
// Shared helpers live in `../test/rail.ts`.

import { keyText } from './domain/keys.ts';
import { test } from 'vitest';
import assert from 'node:assert';
import type { Locator, Page } from 'playwright-core';
import { browserOrNone, LINE_END, SETTLED } from '../test/browser.ts';
import { FIXTURE_CLOCK, pageHtml, themed } from './panelfixture.ts';
import { CARD_ACTIONS } from './turncard.ts';
import { RAIL_MIN_WIDTH } from './view/rail.ts';
import {
  ALL_RAIL_FILTER_ID,
  RAIL_ACTIVE_WINDOWS,
  RAIL_FILTER_QUERY_LIMIT,
  RAIL_LENS_WORDS,
} from './domain/rail-filters.ts';
import type { SavedRailFilter } from './domain/rail-filters.ts';
import { IS_VALUES } from './domain/session-query.ts';
import {
  payload,
  COMPOSER_VIEW,
  RELEASE_VIEW,
  railMessage,
  openPage,
  postToPage,
  describedNote,
} from '../test/rail.ts';

interface FilterSnapshot {
  value: string;
  hidden: boolean;
  focused: boolean;
  active: string | null;
  names: string[];
  selected: string[];
  cards: string[];
}

test(
  'matching reader sessions and agent runs retain their groups and temporary folds',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      const initial = payload();
      const reader = {
        ...initial.rail[0],
        id: 'reader',
        label: 'Shared work',
        pinnedTop: false,
        current: false,
        labels: [],
      };
      const run = { ...reader, id: 'run', agentRun: true, runByAgent: true };
      initial.rail = [reader, run];
      initial.views = [];
      const normal = { railtoday: false, railruns: false, railpinned: false };
      await openPage(page, initial, FIXTURE_CLOCK, { railFilterId: 'all', railFilter: 'Shared', railFolds: normal });
      assert.deepEqual(await page.locator('#rail .railbucketname').allTextContents(), ['Today', 'Run by agents']);
      assert.equal(await page.locator('.railcard').count(), 2);
      await page.locator('[data-control="railruns"]').press('Enter');
      assert.equal(await page.locator('[data-control="railruns"]').getAttribute('aria-expanded'), 'false');
      await postToPage(page, railMessage(initial, initial.rail));
      await page.clock.setFixedTime(FIXTURE_CLOCK + 60_000);
      await postToPage(page, railMessage(initial, initial.rail));
      assert.equal(await page.locator('[data-control="railruns"]').getAttribute('aria-expanded'), 'false');
      assert.deepEqual(
        await page.evaluate(`window.__posted.filter(m => m.type === 'saveState').at(-1).state.railFolds`),
        normal,
      );
      await page.locator('[data-control="railsearch"]').click();
      await page.locator('.railfilter').fill('title:Shared');
      await page.evaluate(SETTLED);
      assert.equal(await page.locator('[data-control="railruns"]').getAttribute('aria-expanded'), 'true');
      await page.locator('[data-control="railtoday"]').press('Enter');
      await page.locator('[data-control="railpin:run"]').click();
      assert.deepEqual(await page.evaluate(`window.__posted.filter(m => m.type === 'sessionMembership').at(-1)`), {
        type: 'sessionMembership',
        action: 'pin',
        session: 'run',
      });
      initial.pinnedTop = ['run'];
      await postToPage(page, railMessage(initial, [reader, { ...run, pinnedTop: true }]));
      assert.equal(await page.locator('[data-control="railpinned"]').getAttribute('aria-expanded'), 'true');
      assert.deepEqual(
        await page.evaluate(`window.__posted.filter(m => m.type === 'saveState').at(-1).state.railFolds`),
        normal,
      );
      await page.locator('.railfilter').fill('');
      await page.evaluate(SETTLED);
      for (const group of ['railtoday', 'railpinned']) {
        assert.equal(await page.locator(`[data-control="${group}"]`).getAttribute('aria-expanded'), 'false');
      }
      await page.locator('.railfilter').fill('no matching session');
      await page.evaluate(SETTLED);
      assert.equal(await page.locator('#rail .railbucket').count(), 0);
      assert.equal(await page.locator('#rail .railempty').count(), 1);
      await page.locator('.railfilter').fill('Shared');
      await page.evaluate(SETTLED);
      await page.locator('[data-control="railtoday"]').focus();
      await postToPage(page, railMessage(initial, [run]));
      assert.equal(await page.locator('[data-control="railtoday"]').count(), 0);
      assert.equal(await page.evaluate(`document.activeElement?.closest('#rail') !== null`), true);
    } finally {
      await browser.close();
    }
  },
);

test(
  'filtered saved views keep copies and discard temporary folds when their IDs are deleted',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      const initial = payload();
      const reader = {
        ...initial.rail[0],
        id: 'reader',
        label: 'Shared work',
        labels: ['one', 'two'],
        current: false,
        pinnedTop: true,
      };
      const run = { ...reader, id: 'run', pinnedTop: false, agentRun: true, runByAgent: true, labels: [] };
      const archived = { ...reader, id: 'archived', pinnedTop: false, archived: true };
      initial.rail = [reader, run, archived];
      initial.views = [
        { id: 'v1', name: 'First', query: 'label:one', archived: true },
        { id: 'v2', name: 'Second', query: 'label:two', archived: false },
        { id: 'empty', name: 'Empty', query: 'missing', archived: false },
      ];
      const normal = { [COMPOSER_VIEW]: false, [RELEASE_VIEW]: false, railpinned: false, railarchived: false };
      await openPage(page, initial, FIXTURE_CLOCK, {
        railFilterId: 'all',
        railFilter: 'Shared',
        railFolds: normal,
        railGroupBy: 'label',
      });
      assert.deepEqual(await page.locator('#rail .railbucketname').allTextContents(), [
        'Pinned',
        'First',
        'Second',
        'Run by agents',
        'Archived',
      ]);
      assert.equal(await page.locator('[data-session="reader"].railcard').count(), 3);
      assert.equal(await page.locator('[data-session="archived"].railcard').count(), 2);
      await page.locator(`[data-control="${COMPOSER_VIEW}"]`).press('Enter');
      assert.equal(await page.locator(`[data-control="${COMPOSER_VIEW}"]`).getAttribute('aria-expanded'), 'false');
      const retained = initial.views;
      initial.views = retained.slice(1);
      await postToPage(page, railMessage(initial, initial.rail));
      initial.views = retained;
      await postToPage(page, railMessage(initial, initial.rail));
      assert.equal(await page.locator(`[data-control="${COMPOSER_VIEW}"]`).getAttribute('aria-expanded'), 'true');
      await page.locator('[data-control="railsearch"]').click();
      await page.locator('.railfilter').fill('');
      await page.evaluate(SETTLED);
      assert.equal(await page.locator(`[data-control="${RELEASE_VIEW}"]`).getAttribute('aria-expanded'), 'false');
      assert.equal(await page.locator('[data-control="railgroup:view:empty"]').count(), 1);
    } finally {
      await browser.close();
    }
  },
);

test('empty status filters stay selectable before matching sessions exist', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    const initial = payload();
    initial.rail = [];
    await openPage(page, initial);
    await page.locator('[data-control="railfilters"]').click();
    assert.deepEqual(failures, []);
    for (const lens of ['running', 'active', 'unread', 'input']) {
      const button = page.locator(`[data-control="raillens:${lens}"]`);
      assert.equal(await button.isEnabled(), true, `${lens} cannot be selected without matches`);
      assert.equal(await button.locator('.railcountfig').count(), 0);
      await button.press('Enter');
      assert.equal(await button.getAttribute('aria-checked'), 'true');
      // Unread is not a default button.
      assert.equal(await page.locator(`[data-control="railcount:${lens}"]`).count(), lens === 'unread' ? 0 : 1);
    }
    await page.locator('[data-control="raillens:running"]').click();
    await page.locator('[data-control="railfilterlabel:composer"]').click();
    await page.locator('[data-control="railfilter-save-as"]').click();
    await page.locator('[data-control="railfilter-name"]').fill('Running composer');
    await page.locator('[data-control="railfilter-name-save"]').click();
    const filters = (await page.evaluate(
      `window.__posted.filter(message => message.type === 'setRailFilters').at(-1).railFilters`,
    )) as SavedRailFilter[];
    const saved = filters.at(-1)!;
    assert.equal(saved.query, `${RAIL_LENS_WORDS.running} label:composer`);
    const reloaded = await browser.newPage();
    initial.railFilters = filters;
    await openPage(reloaded, initial, undefined, { railFilterId: saved.id, railFilter: saved.query });
    assert.equal(await reloaded.locator('[data-control="railcount:running"] .railcountfig').textContent(), '0');
    const matching = { ...payload().rail[0], status: 'running', labels: ['composer'] };
    await postToPage(reloaded, railMessage(initial, [matching]));
    assert.equal(await reloaded.locator('.railcard').count(), 1);
    assert.equal(await reloaded.locator('[data-control="railcount:running"] .railcountfig').textContent(), '1');
    assert.equal(
      await reloaded.locator('[data-control="railcount:running"]').getAttribute('aria-label'),
      'Running, 1 session',
    );
    await reloaded.locator('[data-control="railfilters"]').click();
    await reloaded.locator('[data-control="railheadlens:running"]').click();
    assert.equal(
      await reloaded.locator('[data-control="railcount:running"]').count(),
      0,
      'a selected lens kept its button after its quick filter was removed',
    );
    assert.equal(await reloaded.locator('[data-control="raillens:running"]').getAttribute('aria-checked'), 'true');
  } finally {
    await browser.close();
  }
});

async function filterSnapshot(page: Page): Promise<FilterSnapshot> {
  return (await page.evaluate(`(() => {
    const input = document.querySelector('.railfilter');
    const pop = document.getElementById('filterpop');
    return {
      value: input.value,
      hidden: pop.hidden,
      focused: document.activeElement === input,
      active: input.getAttribute('aria-activedescendant'),
      names: [...pop.querySelectorAll('.filtername')].map((node) => node.textContent),
      selected: [...pop.querySelectorAll('.filterrow')].map((node) => node.getAttribute('aria-selected')),
      // The sessions the filter left, and not the cards. A session two saved views
      // both match draws a card under each of their sections, which is the rule, so a list of
      // cards would name the same session twice and say nothing about what the filter cut.
      cards: [...new Set([...document.querySelectorAll('.railcard')].map((node) => node.dataset.session))],
    };
  })()`)) as FilterSnapshot;
}

test('rail filter keeps its caret and composition while host messages arrive', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the rail page was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const initial = payload();
    await openPage(page, initial);
    await page.evaluate(`(() => {
      const input = document.querySelector('.railfilter');
      input.focus();
      input.value = 'label:per';
      input.setSelectionRange(8, 8);
      input.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'r', inputType: 'insertText', isComposing: true }));
      window.__railFilter = input;
    })()`);
    const changed = initial.rail.map((card) => (card.id === 's2' ? { ...card, label: 'Changed elsewhere' } : card));
    await page.evaluate(`window.postMessage(${JSON.stringify(railMessage(initial, changed))}, '*')`);
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await page.evaluate(`(() => {
      const input = document.querySelector('.railfilter');
      return { same: input === window.__railFilter, focused: document.activeElement === input,
        value: input.value, start: input.selectionStart, end: input.selectionEnd };
    })()`),
      { same: true, focused: true, value: 'label:per', start: 8, end: 8 },
    );
  } finally {
    await browser.close();
  }
});

test('rail filter completes axes and quoted labels without taking composition keys', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the rail page was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(page);
    const box = page.locator('.railfilter');
    await box.focus();
    assert.equal((await filterSnapshot(page)).hidden, true);

    await box.pressSequentially('lab');
    await page.evaluate(SETTLED);
    assert.deepEqual((await filterSnapshot(page)).names, ['label:']);
    const composing = await page.evaluate(`(() => {
        const input = document.querySelector('.railfilter');
        const results = [];
        for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape']) {
          const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true });
          results.push(input.dispatchEvent(event));
        }
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        Object.defineProperty(event, 'keyCode', { value: 229 });
        results.push(input.dispatchEvent(event));
        return { results, value: input.value, active: input.getAttribute('aria-activedescendant') };
      })()`);
    assert.deepEqual(composing, {
      results: [true, true, true, true, true, true],
      value: 'lab',
      active: 'filterrow0',
    });

    await box.press('Enter');
    await page.evaluate(SETTLED);
    const axisTaken = await filterSnapshot(page);
    assert.deepEqual(
      {
        value: axisTaken.value,
        hidden: axisTaken.hidden,
        focused: axisTaken.focused,
        active: axisTaken.active,
        names: axisTaken.names,
        selected: axisTaken.selected,
      },
      {
        value: 'label:',
        hidden: false,
        focused: true,
        active: 'filterrow0',
        names: ['release 0.4', 'composer', 'perf', 'worktree parallel sessions and the rails'],
        selected: ['true', 'false', 'false', 'false'],
      },
    );

    await box.pressSequentially('re');
    await page.evaluate(SETTLED);
    assert.deepEqual((await filterSnapshot(page)).names, ['release 0.4', 'worktree parallel sessions and the rails']);
    await box.press('ArrowDown');
    assert.deepEqual((await filterSnapshot(page)).selected, ['false', 'true']);
    await box.press('ArrowUp');
    assert.deepEqual((await filterSnapshot(page)).selected, ['true', 'false']);
    await box.press('Tab');
    await page.evaluate(SETTLED);
    assert.deepEqual(await filterSnapshot(page), {
      value: 'label:"release 0.4"',
      hidden: true,
      focused: true,
      active: null,
      names: [],
      selected: [],
      cards: ['s1', 's2'],
    });

    await box.fill('');
    await box.pressSequentially('label:re');
    await page.evaluate(SETTLED);
    await box.press('Escape');
    const shut = await filterSnapshot(page);
    assert.deepEqual(
      {
        value: shut.value,
        hidden: shut.hidden,
        focused: shut.focused,
        active: shut.active,
        names: shut.names,
        selected: shut.selected,
      },
      {
        value: 'label:re',
        hidden: true,
        focused: true,
        active: null,
        names: [],
        selected: [],
      },
    );
    // With the offers shut, Escape clears the query before closing the empty box.
    await box.press('Escape');
    await page.evaluate(SETTLED);
    assert.equal(await box.inputValue(), '', 'Escape over shut offers kept the query');
    assert.equal(await box.isVisible(), true, 'Escape over shut offers hid the query');
    await box.press('Escape');
    await page.evaluate(SETTLED);
    assert.equal(await box.count(), 0, 'the Escape over shut offers left the box open');
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

test('cost offers filter recorded spend and invalid queries name their corrections', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the rail page was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(page);

    {
      const box = page.locator('.railfilter');
      await box.focus();
      await box.pressSequentially('co');
      await page.evaluate(SETTLED);
      assert.deepEqual((await filterSnapshot(page)).names, ['cost:']);
      await box.press('Enter');
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page.evaluate(`(() => {
        const input = document.querySelector('.railfilter');
        return { value: input.value, start: input.selectionStart, end: input.selectionEnd,
          offers: !document.getElementById('filterpop').hidden };
      })()`),
        { value: 'cost:', start: 5, end: 5, offers: false },
      );

      await box.fill('cost:>0.50');
      await page.evaluate(SETTLED);
      assert.deepEqual((await filterSnapshot(page)).cards, ['s1']);
      assert.deepEqual(
        [...new Set(await page.locator('.railcard .railname').allTextContents())],
        ['Embedded agent input'],
      );
      assert.deepEqual(failures, []);
    }

    {
      const box = page.locator('.railfilter');
      await box.fill('cost:5.43');
      await page.evaluate(SETTLED);
      assert.deepEqual(await describedNote(page, '.railfilter'), {
        named: ['railcostnote'],
        answers: [1],
        roles: ['status'],
        said: ['cost:5.43 was not understood. Use cost:>5.43 or cost:<5.43.'],
        invalid: 'true',
      });
      assert.deepEqual((await filterSnapshot(page)).cards, []);
      assert.equal(await page.locator('[data-control="railviewsave"]').count(), 0);

      await box.fill('cost:>5.43');
      await page.evaluate(SETTLED);
      assert.deepEqual(await describedNote(page, '.railfilter'), {
        named: [],
        answers: [],
        roles: [],
        said: [],
        invalid: null,
      });
      assert.deepEqual(failures, []);
    }

    {
      const box = page.locator('.railfilter');
      await box.fill('cost:5.43 cache-expiry:3');
      await page.evaluate(SETTLED);
      assert.deepEqual(await describedNote(page, '.railfilter'), {
        named: ['railcostnote', 'railcacheexpirynote'],
        answers: [1, 1],
        roles: ['status', 'status'],
        said: [
          'cost:5.43 was not understood. Use cost:>5.43 or cost:<5.43.',
          'cache-expiry:3 was not understood. Use cache-expiry:>0 or cache-expiry:<3.',
        ],
        invalid: 'true',
      });
      assert.deepEqual(failures, []);
    }
  } finally {
    await browser.close();
  }
});

test('rail filter details stack below its field and allow a status view', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the rail page was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(page);
    const box = page.locator('.railfilter');
    const geometry = async (selector: string): Promise<{ controlsBottom: number; detailTop: number }> =>
      (await page.evaluate(`(() => {
      const controls = document.querySelector('.railhead').getBoundingClientRect();
      const detail = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { controlsBottom: controls.bottom, detailTop: detail.top };
    })()`)) as { controlsBottom: number; detailTop: number };
    await box.fill('cost:5.43');
    await page.evaluate(SETTLED);
    const invalid = await geometry('#railcostnote');
    assert.ok(
      invalid.detailTop >= invalid.controlsBottom - 1,
      'the cost correction is beside the filter controls at the default rail width',
    );
    await box.fill('label:composer');
    await page.evaluate(SETTLED);
    const saved = await geometry('[data-control="railviewsave"]');
    assert.ok(
      saved.detailTop >= saved.controlsBottom - 1,
      'the saved-view action is beside the filter controls at the default rail width',
    );
    await box.fill('is:input');
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await page.evaluate(`(() => {
      const row = document.querySelector('[data-control="railviewsave"]');
      return { disabled: row.disabled, label: row.getAttribute('aria-label') };
    })()`),
      {
        disabled: false,
        label: CARD_ACTIONS.railViewSave,
      },
    );
    const status = await geometry('[data-control="railviewsave"]');
    assert.ok(
      status.detailTop >= status.controlsBottom - 1,
      'the status view action is beside the filter field at the default rail width',
    );
    await page.evaluate(`window.__posted = []`);
    await page.locator('[data-control="railviewsave"]').click();
    await box.fill('Needs input');
    await box.press('Enter');
    assert.equal(
      await page.evaluate(`window.__posted.filter((message) => message.type === 'setViews').at(-1)
      .views.at(-1).query`),
      'is:input',
    );
    await box.fill('is:');
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('[data-control="railviewsave"]').count(), 0);
    await box.fill('is:unknown');
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('#railcostnote').count(), 0);
    assert.equal(await page.locator('[data-control="railviewsave"]').count(), 0);
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

test('the query field holds its clear cross and the funnel, and completes statuses', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the rail page was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(page);
    const box = page.locator('.railfilter');
    await box.fill('is:');
    await page.evaluate(SETTLED);
    assert.deepEqual(await page.locator('.filtername').allTextContents(), [
      'is:input',
      'is:unread',
      'is:read',
      'is:running',
      'is:warm',
      'is:active',
      'is:needsyou',
      'is:archived',
      'is:agentrun',
    ]);
    // A word opening on the negation mark offers the same values under it, and the row is
    // read out as filtering them out rather than in.
    await box.fill('-is:arch');
    await page.evaluate(SETTLED);
    assert.deepEqual(await page.locator('.filtername').allTextContents(), ['-is:archived']);
    assert.deepEqual(
      await page.locator('.filterrow').first().getAttribute('aria-label'),
      `${CARD_ACTIONS.railFilterWithout} is: archived`,
    );
    await box.press('Enter');
    assert.equal(await box.inputValue(), '-is:archived');
    await box.fill('is:unrea');
    await page.evaluate(SETTLED);
    assert.deepEqual(await page.locator('.filtername').allTextContents(), ['is:unread']);
    await box.press('Enter');
    assert.equal(await box.inputValue(), 'is:unread');
    // Entering a complete status value must preserve it, even when it prefixes another status.

    for (const status of IS_VALUES) {
      await box.fill(`is:${status}`);
      await page.evaluate(SETTLED);
      await box.press('Enter');
      assert.equal(await box.inputValue(), `is:${status}`, `is:${status} was completed to another value`);
    }
    await box.fill('is:unread');
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.filterclear').count(), 1);
    assert.deepEqual(
      await page.evaluate(`(() => {
      const field = document.querySelector('.railfilter').getBoundingClientRect();
      const clear = document.querySelector('.filterclear').getBoundingClientRect();
      const trigger = document.querySelector('[data-control="railfilters"]').getBoundingClientRect();
      return { sameHeight: Math.abs(field.height - trigger.height) <= 1, sameTop: Math.abs(field.top - trigger.top) <= 1,
        clearSameHeight: Math.abs(field.height - clear.height) <= 1, clearSameTop: Math.abs(field.top - clear.top) <= 1,
        clearInside: clear.left >= field.left && clear.right <= field.right, triggerInside: trigger.left >= field.left && trigger.right <= field.right };
    })()`),
      {
        sameHeight: true,
        sameTop: true,
        clearSameHeight: true,
        clearSameTop: true,
        clearInside: true,
        triggerInside: true,
      },
    );
    await page.locator('[data-control="railfilters"]').click();
    await page.locator('#railfilterpop').click();
    assert.equal(await page.locator('#railfilterpop').isHidden(), false);
    await page.locator('.railnew').click();
    assert.equal(await page.locator('#railfilterpop').isHidden(), true);
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

test(
  'narrowing a query keeps the suggestion rows both lists offer and drops the rest',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the suggestion rows were not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(page);
      const box = page.locator('.railfilter');
      await box.focus();
      await box.pressSequentially('label:');
      await page.evaluate(SETTLED);
      assert.deepEqual((await filterSnapshot(page)).names, [
        'release 0.4',
        'composer',
        'perf',
        'worktree parallel sessions and the rails',
      ]);
      // Retain the suggestion's DOM identity when narrowing changes its position.

      await page.evaluate(`(() => {
        window.__suggestion = [...document.querySelectorAll('.filterrow')]
          .find((row) => row.querySelector('.filtername').textContent
            === 'worktree parallel sessions and the rails');
      })()`);

      await box.pressSequentially('re');
      await page.evaluate(SETTLED);
      const narrowed = (await page.evaluate(`(() => {
        const rows = [...document.querySelectorAll('.filterrow')];
        return {
          names: rows.map((row) => row.querySelector('.filtername').textContent),
          said: rows.map((row) => row.getAttribute('aria-label')),
          kept: window.__suggestion === rows[1],
        };
      })()`)) as { names: string[]; said: string[]; kept: boolean };
      assert.deepEqual(narrowed.names, ['release 0.4', 'worktree parallel sessions and the rails']);
      assert.equal(narrowed.kept, true, 'a row both lists offer was rebuilt rather than kept');
      assert.match(
        narrowed.said[1] ?? '',
        new RegExp(`^${CARD_ACTIONS.railFilterTake} label worktree parallel sessions and the rails, `),
        'the kept row answers with a name the narrowing moved onto it',
      );
      assert.ok(
        !narrowed.said.some((name) => name?.includes('composer')),
        'a dropped suggestion left its name on a row the narrowing kept',
      );

      // And back again: the wider list returns whole, with the kept row still the same node.
      await box.press('Backspace');
      await box.press('Backspace');
      await page.evaluate(SETTLED);
      const widened = (await page.evaluate(`(() => {
        const rows = [...document.querySelectorAll('.filterrow')];
        return {
          names: rows.map((row) => row.querySelector('.filtername').textContent),
          kept: window.__suggestion === rows[3],
        };
      })()`)) as { names: string[]; kept: boolean };
      assert.deepEqual(widened.names, ['release 0.4', 'composer', 'perf', 'worktree parallel sessions and the rails']);
      assert.equal(widened.kept, true, 'widening the query rebuilt a row it had kept');
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

test(
  'the rail head keeps its counts beside Search and Escape clears before closing',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the rail head row was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      // Open this fixture with an empty query and a closed filter box.

      await openPage(page, payload(), undefined, { railFilter: '' });
      const head = `(() => {
        const counts = document.querySelector('.railcounts');
        return {
          boxes: document.querySelectorAll('.railfilter').length,
          counts: counts && getComputedStyle(counts).display !== 'none' && !counts.inert ? 2 : 0,
          clear: document.querySelector('.filterclear')
            ? document.querySelector('.filterclear').getAttribute('aria-label') : null,
          focus: document.activeElement ? document.activeElement.dataset.control || null : null,
        };
      })()`;
      const openBox = async () => {
        await page.locator('[data-control="railsearch"]').click();
        await page.evaluate(SETTLED);
      };
      assert.deepEqual(
        await page.evaluate(head),
        { boxes: 0, counts: 2, clear: null, focus: null },
        'the resting head is not the count and the two tools',
      );
      // The search icon exposes its accessible name and hint.

      assert.deepEqual(
        await page.evaluate(`(() => {
          const button = document.querySelector('[data-control="railsearch"]');
          return {
            name: button.getAttribute('aria-label'),
            hint: button.dataset.hint,
            expanded: button.getAttribute('aria-expanded'),
          };
        })()`),
        { name: 'Filter sessions by text', hint: 'Filter by text', expanded: null },
        'the magnifying glass lost the words a reader who cannot see the icon reads',
      );

      // The magnifying glass focuses the box, and the counts stay available beside it.
      await openBox();
      assert.deepEqual(
        await page.evaluate(head),
        { boxes: 1, counts: 2, clear: 'Close the text filter', focus: 'railfilter' },
        'the magnifying glass did not open the box and put the caret in it',
      );
      await page.locator('.railfilter').press('Escape');
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page.evaluate(head),
        { boxes: 0, counts: 2, clear: null, focus: 'railsearch' },
        'the closed box did not give the head and the focus back to the magnifying glass',
      );

      // A query written from the View menu leaves the count on the head. The magnifying glass
      // then shows it.
      await page.locator('[data-control="railfilters"]').click();
      await page.locator('[data-control="railfilterlabel:composer"]').click();
      await page.locator('[data-control="railfilters"]').click();
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page.evaluate(head),
        { boxes: 0, counts: 2, clear: null, focus: 'railfilters' },
        'a query written from the View menu held the box open',
      );
      await openBox();
      assert.equal(await page.locator('.railfilter').inputValue(), 'label:composer');
      assert.equal(
        await page.evaluate(head).then((got) => (got as { clear: string }).clear),
        'Clear the filter and show every session',
      );

      // The reader deletes the query they typed. The box stays, and so does the cross.
      await page.locator('.railfilter').fill('');
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page.evaluate(head),
        { boxes: 1, counts: 2, clear: 'Close the text filter', focus: 'railfilter' },
        'the emptied box lost its cross',
      );
      await page.locator('.filterclear').click();
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page.evaluate(head),
        { boxes: 0, counts: 2, clear: null, focus: 'railsearch' },
        'the cross did not close the box and land focus on the magnifying glass',
      );

      // Escape dismisses the offers, clears the query, then closes the empty box.
      await openBox();
      await page.locator('.railfilter').fill('is:unread');
      await page.evaluate(SETTLED);
      await page.locator('.railfilter').press('Escape');
      await page.evaluate(SETTLED);
      assert.equal(await page.locator('.railfilter').inputValue(), 'is:unread', 'dismissing offers cleared the query');
      await page.locator('.railfilter').press('Escape');
      await page.evaluate(SETTLED);
      assert.equal(await page.locator('.railfilter').inputValue(), '', 'the first Escape left the query applied');
      await page.locator('.railfilter').press('Escape');
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await page.evaluate(head),
        { boxes: 0, counts: 2, clear: null, focus: 'railsearch' },
        'the Escape over a query left the box open or lost focus',
      );
      await openBox();
      assert.equal(await page.locator('.railfilter').inputValue(), '', 'the closed box restored a cleared query');
      // The cross clears the query as it closes the box.
      await page.locator('.filterclear').click();
      await page.evaluate(SETTLED);
      await openBox();
      assert.equal(await page.locator('.railfilter').inputValue(), '', 'the cross kept the query');

      // Forget State restores header counts and closes the filter box.

      await page.evaluate(`window.postMessage({ type: 'forgetState', since: 17 }, '*')`);
      await page.evaluate(SETTLED);
      const forgotten = (await page.evaluate(head)) as { boxes: number; counts: number; clear: string | null };
      assert.deepEqual(
        { boxes: forgotten.boxes, counts: forgotten.counts, clear: forgotten.clear },
        { boxes: 0, counts: 2, clear: null },
        'a forgotten rail kept an open box where the count belongs',
      );
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

test(
  'Escape keeps a quick filter query visible and clears Search before closing it',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so Search Escape was not measured');
      return;
    }
    try {
      for (const lens of ['running', 'active'] as const) {
        const page = await browser.newPage();
        const failures: string[] = [];
        page.on('pageerror', (error) => failures.push(String(error)));
        await openPage(
          page,
          payload(
            [],
            [],
            [],
            [],
            [],
            [],
            new Map([
              ['s1', 'running'],
              ['s3', 'running'],
            ]),
          ),
          FIXTURE_CLOCK,
        );
        const box = page.locator('.railfilter');
        await box.fill('label:composer');
        await page.evaluate(SETTLED);
        const quick = page.locator(`[data-control="railcount:${lens}"]`);
        await quick.click();
        await page.evaluate(SETTLED);
        const query = `${RAIL_LENS_WORDS[lens]} label:composer`;
        const shown = async () =>
          (await page.evaluate(
            `[...new Set([...document.querySelectorAll('.railcard')].map((node) => node.dataset.session))]`,
          )) as string[];
        assert.equal(await box.inputValue(), query, 'the quick filter replaced the label query');
        assert.deepEqual(await shown(), ['s1'], 'the label and quick filter did not narrow the list together');
        await quick.focus();
        assert.equal(await quick.evaluate((node) => node === document.activeElement), true);
        await page.keyboard.press('Escape');
        await page.evaluate(SETTLED);
        assert.equal(await box.isVisible(), true, 'Escape on a quick filter hid the applied query');
        assert.equal(await box.inputValue(), query, 'Escape on a quick filter changed its query');
        assert.deepEqual(await shown(), ['s1'], 'Escape on a quick filter changed its matching sessions');
        assert.equal(await quick.evaluate((node) => node === document.activeElement), true);

        await page.locator('[data-control="railfilters"]').click();
        await page.locator('[data-control="railfilter-find"]').press('Escape');
        await page.evaluate(SETTLED);
        assert.equal(await page.locator('#railfilterpop').isVisible(), false, 'Escape left the View menu open');
        assert.equal(await box.isVisible(), true, 'closing the View menu hid Search');
        assert.equal(await box.inputValue(), query, 'closing the View menu changed the Search query');

        // The box offers completions for the word at the caret, which sits at the start after the
        // press wrote the query. Put it on the label word.
        await box.evaluate((node: HTMLInputElement) => node.setSelectionRange(node.value.length, node.value.length));
        await box.focus();
        assert.equal(await page.locator('#filterpop').isVisible(), true, 'the label query opened no completions');
        await box.press('Escape');
        await page.evaluate(SETTLED);
        assert.equal(await page.locator('#filterpop').isVisible(), false, 'Escape left Search completions open');
        assert.equal(await box.inputValue(), query, 'dismissing Search completions changed the query');
        await box.press('Escape');
        await page.evaluate(SETTLED);
        assert.equal(await box.isVisible(), true, 'the first Escape in Search hid its query');
        assert.equal(await box.inputValue(), '', 'the first Escape in Search did not clear its query');
        assert.equal(await box.evaluate((node) => node === document.activeElement), true);
        assert.ok((await shown()).includes('s3'), 'clearing Search left the quick filter applied');
        await box.press('Escape');
        await page.evaluate(SETTLED);
        assert.equal(await box.count(), 0, 'Escape left an empty Search input open');
        assert.equal(
          await page.locator('[data-control="railsearch"]').evaluate((node) => node === document.activeElement),
          true,
          'closing Search did not return focus to its toggle',
        );
        assert.deepEqual(failures, []);
      }
    } finally {
      await browser.close();
    }
  },
);

test(
  'a count press narrows the rail to its lens, keeps focus, and a second press restores every session',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the count press was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(
        page,
        payload(
          [],
          [],
          [],
          [],
          [],
          [],
          new Map([
            ['s2', 'waiting'],
            ['s3', 'running'],
          ]),
        ),
        FIXTURE_CLOCK,
        { railFilter: '' },
      );
      const cardsShown = async () =>
        (await page.evaluate(
          `[...document.querySelectorAll('.railcard')].map((node) => node.dataset.session)`,
        )) as string[];
      const focusedControl = async () =>
        await page.evaluate(`document.activeElement ? document.activeElement.dataset.control ?? null : null`);
      const before = (await cardsShown()).sort();
      assert.ok(
        before.includes('s1') && before.includes('s2') && before.includes('s3'),
        'the rail did not start on every session',
      );

      await page.locator('[data-control="railcount:active"]').click();
      await page.evaluate(SETTLED);
      assert.deepEqual(
        [...new Set(await cardsShown())].sort(),
        ['s1', 's2'],
        'Active kept a session the lens does not match',
      );
      assert.equal(await page.locator('[data-control="railcount:active"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await focusedControl(), 'railcount:active', 'the press did not keep focus on the count');

      await page.locator('[data-control="railcount:active"]').click();
      await page.evaluate(SETTLED);
      assert.deepEqual((await cardsShown()).sort(), before, 'a second press did not restore every session');
      assert.equal(await page.locator('[data-control="railcount:active"]').getAttribute('aria-pressed'), 'false');
      // The clearing press draws the head again, and focus lands on the first count it draws,
      // which is Running while s3 runs.
      assert.equal(
        await focusedControl(),
        'railcount:running',
        'the clearing press did not land focus on the first count the head draws',
      );

      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// The Running lens includes running, subagent, and background sessions. Its selected shortcut stays available after work ends.

test('the Running count stays selected at zero and clears to restore sessions', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the Running press was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await page.setViewportSize({ width: 1350, height: 900 });
    await page.clock.setFixedTime(FIXTURE_CLOCK);
    await page.setContent(
      themed(
        pageHtml().replace('const SAVED_STATE = {};', `const SAVED_STATE = ${JSON.stringify({ railFilter: '' })};`),
        'dark',
      ),
    );
    const working = new Map([
      ['s1', 'running'],
      ['s2', 'subagents'],
      ['s3', 'background'],
    ] as const);
    await postToPage(page, payload([], [], [], [], [], [], working));
    const cardsShown = async () =>
      [
        ...new Set<string>(
          await page.evaluate(`[...document.querySelectorAll('.railcard')].map((node) => node.dataset.session)`),
        ),
      ].sort();
    const running = page.locator('[data-control="railcount:running"]');
    assert.ok((await cardsShown()).length > 3, 'the fixture holds no session outside the three working ones');
    assert.equal(await running.getAttribute('aria-label'), 'Running, 3 sessions');
    assert.equal(await running.locator('.railcountfig').textContent(), '3');

    await running.click();
    await page.evaluate(SETTLED);
    assert.deepEqual(await cardsShown(), ['s1', 's2', 's3'], 'Running kept a session that is not working');
    assert.equal(await running.getAttribute('aria-pressed'), 'true');
    assert.equal(
      String(
        await page.evaluate(
          `window.__posted.filter((message) => message.type === 'saveState').at(-1)?.state?.railFilter ?? ''`,
        ),
      ).trim(),
      RAIL_LENS_WORDS.running,
      'the press did not write the Running words',
    );

    await postToPage(page, payload());
    assert.deepEqual(await cardsShown(), [], 'the lens kept a session that stopped running');
    assert.equal(await running.count(), 1, 'the selected Running filter disappeared when work ended');
    assert.equal(await running.locator('.railcountfig').textContent(), '0');
    assert.equal(await running.getAttribute('aria-label'), 'Running, 0 sessions');
    assert.equal(await running.getAttribute('aria-pressed'), 'true');
    assert.equal(await running.isEnabled(), true);
    assert.equal(await running.evaluate((node) => node === document.activeElement), true);
    const restored = await browser.newPage();
    const saved = await page.evaluate<Record<string, unknown>>(
      `window.__posted.filter(message => message.type === 'saveState').at(-1).state`,
    );
    await openPage(restored, payload(), FIXTURE_CLOCK, saved);
    assert.equal(await restored.locator('[data-control="railcount:running"] .railcountfig').textContent(), '0');
    assert.equal(await restored.locator('[data-control="railcount:running"]').getAttribute('aria-pressed'), 'true');
    await restored.close();
    await page.locator('[data-control="railfilters"]').click();
    assert.equal(await page.locator('[data-control="raillens:running"]').getAttribute('aria-checked'), 'true');
    await page.locator('[data-control="railfilters"]').press('Escape');
    await running.press('Enter');
    assert.ok((await cardsShown()).length > 3, 'clearing Running did not restore the other sessions');
    assert.equal(await running.count(), 0, 'an unselected zero-count Running button stayed visible');
    await postToPage(page, payload([], [], [], [], [], [], working));
    assert.equal(await running.locator('.railcountfig').textContent(), '3');
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

test(
  'View clears a selected zero-match Active filter that its rail shortcut still shows',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the clearing press was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      const initial = payload([], [], [], [], [], [], new Map());
      // s1 and s2 are Active at the fixture clock. Archiving both empties the lens.

      const archived = payload([], [], [], [], [], [], new Map());
      archived.rail = archived.rail.map((card) =>
        card.id === 's1' || card.id === 's2' ? { ...card, archived: true } : card,
      );
      await openPage(page, initial, FIXTURE_CLOCK, { railFilter: '' });
      const cardsShown = async () =>
        (await page.evaluate(
          `[...document.querySelectorAll('.railcard')].map((node) => node.dataset.session)`,
        )) as string[];
      const focus = async () =>
        await page.evaluate(`(() => ({
        control: document.activeElement ? document.activeElement.dataset.control ?? null : null,
        body: document.activeElement === document.body,
      }))()`);
      const before = (await cardsShown()).sort();

      const active = page.locator('[data-control="railcount:active"]');
      await active.click();
      await page.evaluate(SETTLED);
      assert.deepEqual([...new Set(await cardsShown())].sort(), ['s1', 's2'], 'Active kept a session outside the lens');

      // Both Active sessions are archived, so the lens the rail still holds now matches nothing.
      await page.evaluate(`window.postMessage(${JSON.stringify(railMessage(initial, archived.rail))}, '*')`);
      await page.evaluate(SETTLED);
      assert.deepEqual(await cardsShown(), [], 'an archived session stayed on the rail under the Active lens');
      assert.equal(await active.count(), 1, 'the selected Active button left the header at zero');
      assert.equal(await active.locator('.railcountfig').textContent(), '0');
      assert.equal(
        await page.locator('[data-control="railactivewindow"]').count(),
        1,
        'the caret left with a selected Active',
      );
      const left = (await focus()) as { control: string | null; body: boolean };
      assert.equal(left.control, 'railcount:active', 'the selected Active at zero lost focus');
      await page.locator('[data-control="railfilters"]').click();
      assert.equal(await page.locator('[data-control="raillens:active"]').isEnabled(), true);
      assert.equal(await page.locator('[data-control="raillens:active"]').getAttribute('aria-checked'), 'true');
      await page.locator('[data-control="raillens:all"]').click();
      await page.evaluate(SETTLED);
      const after = new Set(await cardsShown());
      // Show archived defaults to true, so s1 and s2 must return along with every other session
      // the rail held before the lens narrowed it.
      assert.deepEqual(after, new Set(before), 'the clearing press did not restore every session');
      assert.deepEqual(
        await focus(),
        { control: 'raillens:all', body: false },
        'the clearing press dropped focus off the rail head row, onto the page body',
      );

      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

test('the funnel fill and name follow the lens a count press writes', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the funnel state was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(
      page,
      payload(
        [],
        [],
        [],
        [],
        [],
        [],
        new Map([
          ['s2', 'waiting'],
          ['s3', 'running'],
        ]),
      ),
      FIXTURE_CLOCK,
      { railFilter: '' },
    );
    const funnel = async () =>
      await page.evaluate(`(() => ({
        name: document.querySelector('[data-control="railfilters"]').getAttribute('aria-label'),
        filled: document.querySelector('.railfiltersicon').classList.contains('active'),
      }))()`);
    assert.deepEqual(
      await funnel(),
      { name: 'View, All sessions, Latest update', filled: false },
      'the funnel did not rest on All sessions',
    );

    await page.locator('[data-control="railcount:active"]').click();
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await funnel(),
      { name: 'View, Active, Latest update', filled: true },
      'Active did not fill the funnel with its own name',
    );

    await page.locator('[data-control="railcount:active"]').click();
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await funnel(),
      { name: 'View, All sessions, Latest update', filled: false },
      'clearing Active did not empty the funnel',
    );

    // A typed `is:running` query is ordinary text, not a lens, so it fills the funnel the
    // way any other typed query does.
    await page.locator('[data-control="railsearch"]').click();
    await page.evaluate(SETTLED);
    await page.locator('.railfilter').fill('is:running');
    await page.evaluate(SETTLED);
    assert.deepEqual(
      await funnel(),
      { name: 'View, Custom, Latest update', filled: true },
      'a typed is:running query did not fill the funnel, worded Custom',
    );

    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

// s1 is recent. s2 has a live, nearly-gone cache. All other fixture sessions are outside the Active window.

test(
  'the Active count names what its press keeps and drops a session on the tick it leaves the window',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the Active count was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(page, payload(), FIXTURE_CLOCK, { railFilter: '' });
      const cardsShown = async () =>
        (await page.evaluate(
          `[...new Set([...document.querySelectorAll('.railcard')].map((node) => node.dataset.session))]`,
        )) as string[];
      const active = page.locator('[data-control="railcount:active"]');
      const expiring = 'Some active sessions have a cache that is expiring.';
      assert.equal(
        await active.getAttribute('aria-label'),
        `Active in the last hour, 2 sessions. ${expiring}`,
        'the Active name disagrees with the sessions inside the recency window',
      );
      // The bolt and the name say one cache state, whichever the clock reaches.
      const agrees = `(() => {
        const node = document.querySelector('[data-control="railcount:active"]');
        const state = node.querySelector('.railcountcache')?.dataset.cacheState ?? null;
        const said = {
          'nearly-gone': ${JSON.stringify(expiring)},
          warm: 'Some active sessions have a warm cache.',
          none: 'No active session has a warm cache.',
        }[state ?? 'none'];
        return node.getAttribute('aria-label').endsWith(said) && node.dataset.hintDetail === said;
      })()`;
      assert.equal(
        await page.evaluate(
          `document.querySelector('[data-control="railcount:active"] .railcountcache')?.dataset.cacheState`,
        ),
        'nearly-gone',
        'the Active bolt does not say a cache is expiring',
      );
      assert.equal(await page.evaluate(agrees), true, 'the Active bolt and its name say different cache states');
      await active.focus();
      await page.waitForFunction(`!document.getElementById('hintpop').hidden`);
      assert.deepEqual(
        await page.evaluate(`(() => {
        const button = document.querySelector('[data-control="railcount:active"]');
        const detail = document.getElementById('hintdetail');
        return { visible: !detail.hidden && detail.getClientRects().length > 0,
          agrees: detail.textContent === button.dataset.hintDetail, described: button.getAttribute('aria-describedby') };
      })()`),
        { visible: true, agrees: true, described: null },
        'the focused Active hint hides its detail or repeats its spoken cache description',
      );

      await active.click();
      await page.evaluate(SETTLED);
      assert.deepEqual(
        (await cardsShown()).sort(),
        ['s1', 's2'],
        'the Active press kept a different set from its figure',
      );
      assert.equal(await active.getAttribute('aria-pressed'), 'true');

      // Advancing the clock removes s2 from the Active count and list while the filter box remains open.

      await page.locator('[data-control="railsearch"]').click();
      await page.evaluate(SETTLED);
      await page.clock.setFixedTime(FIXTURE_CLOCK + 20 * 60_000);
      await page.waitForFunction(
        `![...document.querySelectorAll('.railcard')].some(node => node.dataset.session === 's2')`,
        undefined,
        { timeout: 10_000 },
      );
      assert.deepEqual(await cardsShown(), ['s1'], 'the figure dropped a session the pressed lens still drew');
      assert.equal(await active.locator('.railcountfig').textContent(), '1');
      assert.equal(
        await active.getAttribute('aria-label'),
        'Active in the last hour, 1 session. Some active sessions have a warm cache.',
      );
      assert.equal(await page.evaluate(agrees), true, 'the clock moved the Active bolt and its name apart');

      await active.click();
      await page.evaluate(SETTLED);
      assert.equal(
        await active.getAttribute('aria-pressed'),
        'false',
        'a second press on Active did not give the rail back every session',
      );
      assert.ok((await cardsShown()).length > 2, 'the clearing press did not restore every session');

      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// Sessions at these ages in hours, each with no warm cache, pin, or archive.
function activeWindowPayload(ages: readonly number[]) {
  const base = payload();
  base.rail = ages.map((age, n) => ({
    ...base.rail[n],
    at: FIXTURE_CLOCK - age * 60 * 60_000,
    cache: null,
    pinnedTop: false,
    agentRun: false,
    archived: false,
  }));
  base.views = [];
  return base;
}

test(
  'quick filters combine by Shift press and keep focus on the button that stays pressed',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      const initial = activeWindowPayload([0.1, 0.2, 2]);
      initial.rail = initial.rail.map((row, index) => ({
        ...row,
        id: ['active-unread', 'active-read', 'old-unread'][index],
        label: ['Active unread', 'Active read', 'Old unread'][index],
        unread: index !== 1,
        cache: index === 0 ? { expiresAt: FIXTURE_CLOCK + 60 * 60_000, nearlyGoneAt: null } : null,
        status: index === 1 ? 'waiting' : 'done',
        runByAgent: false,
      }));
      await openPage(page, initial, FIXTURE_CLOCK, { railQuickFilters: ['active', 'unread', 'input'], railFilter: '' });
      const count = (kind: string) => page.locator(`[data-control="railcount:${kind}"]`);
      const selected = page.locator('.railcount[aria-pressed="true"]');
      const active = count('active');
      const unread = count('unread');
      const input = count('input');
      const funnel = page.locator('[data-control="railfilters"]');
      const focused = (kind: string) => page.locator(`[data-control="railcount:${kind}"]:focus`).waitFor();
      const both = async () => {
        await page.waitForFunction(() => document.querySelectorAll('.railcount[aria-pressed="true"]').length === 2);
        assert.deepEqual(
          await selected.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-control'))),
          ['railcount:active', 'railcount:unread'],
        );
        assert.deepEqual(await page.locator('.railcard .railname').allTextContents(), ['Active unread']);
      };
      const shiftHint = keyText(
        CARD_ACTIONS.railCountAddHint,
        process.platform === 'darwin' ? 'MacIntel' : 'Linux x86_64',
      );
      const description = (control: Locator) =>
        control.evaluate((button) =>
          (button.getAttribute('aria-describedby') ?? '')
            .split(' ')
            .map((id) => document.getElementById(id)?.textContent)
            .join(' '),
        );

      await unread.press('Enter');
      await active.focus();
      await page.locator('#hintpop').waitFor({ state: 'visible' });
      assert.equal(await active.getAttribute('aria-pressed'), 'false');
      assert.equal(
        await active
          .and(
            page.getByRole('button', {
              name: 'Active in the last hour, 2 sessions. Some active sessions have a warm cache.',
              exact: true,
            }),
          )
          .count(),
        1,
      );
      assert.equal(await description(active), shiftHint);

      await active.click();
      await input.focus();
      await page.locator('#hintpop').waitFor({ state: 'visible' });
      assert.equal(await active.getAttribute('aria-pressed'), 'true');
      assert.equal(await input.getAttribute('aria-pressed'), 'false');
      assert.equal(await description(input), shiftHint);

      await unread.click({ modifiers: ['Shift'] });
      await both();
      await unread.press('Escape');
      await both();
      await unread.click({ modifiers: ['Shift'] });
      await focused('active');
      assert.equal(await unread.getAttribute('aria-pressed'), 'false');

      await unread.focus();
      await page.keyboard.down('Shift');
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await both();
      await focused('unread');
      assert.equal(
        await unread.getAttribute('data-hint'),
        CARD_ACTIONS.railCountRemoveHint + ' ' + CARD_ACTIONS.railNarrowToValues.unread,
      );
      await funnel.focus();
      await page.keyboard.up('Enter');
      await page.keyboard.up('Shift');
      await unread.focus();
      await unread.press('Enter');
      await focused('active');
      assert.equal(await unread.getAttribute('aria-pressed'), 'false');

      await unread.focus();
      await page.keyboard.down('Shift');
      await page.keyboard.down('Enter');
      await both();
      await page.keyboard.up('Shift');
      await page.keyboard.down('Enter');
      assert.equal(
        await unread.getAttribute('aria-pressed'),
        'true',
        'repeating Enter after releasing Shift undid the press',
      );
      await page.keyboard.up('Enter');
      await unread.press('Enter');
      assert.equal(await unread.getAttribute('aria-pressed'), 'false');

      await unread.press('Shift+Space');
      await both();
      await focused('unread');
      const read = initial.rail.map((row) => (row.id === 'active-unread' ? { ...row, unread: false } : row));
      await postToPage(page, railMessage(initial, read));
      await both();
      await pressActiveWindowCaret(page);
      await page.locator('[data-control="railactivewindow:1h"]').click();
      await both();

      const noUnread = initial.rail.map((row) => ({ ...row, unread: false }));
      await postToPage(page, railMessage(initial, noUnread));
      assert.equal(await unread.locator('.railcountfig').textContent(), '0');
      await unread.press('Shift+Enter');
      await unread.waitFor({ state: 'detached' });
      await focused('active');

      await input.click();
      await input.press('Enter');
      await focused('active');
      assert.equal(await selected.count(), 0);

      await page.locator('[data-control="railsearch"]').click();
      await page.locator('.railfilter').fill('active:4h is:unread -is:archived -is:agentrun');
      await funnel.click();
      assert.equal(await page.locator('[data-control^="raillens:"][aria-checked="true"]').count(), 0);
      await page.locator('[data-control="raillens:active"]').click();
      assert.equal(await page.locator('.railfilter').inputValue(), 'active:4h -is:archived -is:agentrun');
      await pressActiveWindowCaret(page);
      await page.locator('[data-control="railactivewindow:1h"]').click();
      assert.equal(await page.locator('.railfilter').inputValue(), 'active:1h -is:archived -is:agentrun');
    } finally {
      await browser.close();
    }
  },
);

async function foldEverySection(page: Page): Promise<void> {
  for (;;) {
    const open = page.locator('#rail .railfold[aria-expanded="true"]');
    if ((await open.count()) === 0) {
      return;
    }
    // By key, because an open box's suggestions lie over the list.
    await open.first().focus();
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
  }
}

// A selected lens reads the clock with every session section folded.
// The tick updates its shortcut and saved-view membership together.
test(
  'a pressed lens drops a session on the tick it leaves the window while the box holds the row',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the lens tick was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(page, payload(), FIXTURE_CLOCK, { railLens: 'active' });
      const state = async () =>
        await page.evaluate(`(() => ({
        box: document.querySelectorAll('.railfilter').length,
        counts: document.querySelectorAll('.railcount').length,
        cards: document.querySelectorAll('.railcard').length,
        views: ['${COMPOSER_VIEW}', '${RELEASE_VIEW}']
          .filter((bucket) => document.querySelector('[data-bucket="' + bucket + '"]')),
      }))()`);
      await foldEverySection(page);
      assert.deepEqual(
        await state(),
        { box: 1, counts: 1, cards: 0, views: [COMPOSER_VIEW, RELEASE_VIEW] },
        'the page did not open with the box open, every heading shut, and both saved views holding the lens',
      );

      const active = page.locator('[data-control="railcount:active"]');
      await active.focus();
      await page.clock.setFixedTime(FIXTURE_CLOCK + 61 * 60_000);
      await page.waitForFunction(
        `!document.querySelector('[data-bucket="${COMPOSER_VIEW}"]') && !document.querySelector('[data-bucket="${RELEASE_VIEW}"]')`,
        undefined,
        { timeout: 10_000 },
      );
      assert.deepEqual(await state(), { box: 1, counts: 1, cards: 0, views: [] });
      assert.equal(await active.locator('.railcountfig').textContent(), '0');
      assert.equal(
        await page.locator('[data-control="railactivewindow"]').count(),
        1,
        'the caret left with a selected Active',
      );
      assert.equal(
        await page.evaluate(`document.activeElement?.dataset.control ?? null`),
        'railcount:active',
        'the selected Active at zero lost focus',
      );
      const renewed = payload()
        .rail.filter((card) => card.id === 's1' || card.id === 's2')
        .map((card) => ({ ...card, at: FIXTURE_CLOCK + 61 * 60_000 }));
      await postToPage(page, railMessage(payload(), renewed));
      assert.equal(await active.locator('.railcountfig').textContent(), '2');
      assert.equal(await active.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// Lens presses update query words. Saved filters retain those words, and legacy stored lenses load through their compatibility mappings.

test(
  'a count press writes its words into the query, which the reader edits in the box, and a saved filter keeps them',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the rail lens was not measured');
      return;
    }
    try {
      const failures: string[] = [];
      const base = payload(
        [],
        [],
        [],
        [],
        [],
        [],
        new Map([
          ['s2', 'waiting'],
          ['s3', 'running'],
        ]),
      );
      const stored = { id: 'f3', name: 'Mine', query: '', sort: 'latest', lens: 'needs-you' };
      const initial = { ...base, railFilters: [...base.railFilters, stored] };
      const page = await browser.newPage();
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(page, initial, FIXTURE_CLOCK, { railFilter: '' });
      const shown = async (on: Page = page) =>
        (
          (await on.evaluate(
            `[...new Set([...document.querySelectorAll('.railcard')].map((node) => node.dataset.session))]`,
          )) as string[]
        ).sort();
      const pressed = async (on: Page = page) =>
        await on.evaluate(`(() => ({
        active: document.querySelector('[data-control="railcount:active"]')?.getAttribute('aria-pressed') ?? null,
        boxes: document.querySelectorAll('.railfilter').length,
      }))()`);
      const funnel = async () => await page.locator('[data-control="railfilters"]').getAttribute('aria-label');
      const openBox = async () => {
        if (!(await page.locator('.railfilter').count())) {
          await page.locator('[data-control="railsearch"]').click();
        }
        await page.locator('.railfilter').focus();
        await page.evaluate(SETTLED);
      };
      const leaveBox = async () => {
        await page.locator('[data-control="railfilters"]').focus();
        await page.evaluate(SETTLED);
      };
      const every = await shown();
      const active = page.locator('[data-control="railcount:active"]');
      const activeWords = 'active:1h -is:archived -is:agentrun';

      await active.click();
      await page.evaluate(SETTLED);
      assert.deepEqual(
        [await shown(), await pressed()],
        [['s1', 's2'], { active: 'true', boxes: 0 }],
        'the Active press opened the box or kept a different set',
      );
      assert.equal(await funnel(), 'View, Active, Latest update');
      await openBox();
      assert.equal(
        await page.locator('.railfilter').inputValue(),
        activeWords,
        'the box did not show the words the press wrote',
      );
      await page.locator('.railfilter').press(LINE_END);
      await page.keyboard.type(' label:composer');
      await leaveBox();
      assert.deepEqual(
        [await shown(), await pressed()],
        [['s1'], { active: 'true', boxes: 1 }],
        'the rail kept a session only one of the lens and the typed word keeps, or the count lost its press',
      );
      assert.equal(await funnel(), 'View, Custom, Latest update');

      // Deleting one of the lens's words unpresses its count, and typing them by hand presses it.
      await openBox();
      await page.locator('.railfilter').fill('is:active -is:archived label:composer');
      await leaveBox();
      assert.equal(
        ((await pressed()) as { active: string }).active,
        'false',
        'the count stayed pressed without all of its words',
      );
      await openBox();
      await page.locator('.railfilter').fill('-is:agentrun label:composer is:active -is:archived');
      await leaveBox();
      assert.equal(((await pressed()) as { active: string }).active, 'true', 'the typed words did not press the count');

      // A second press removes the count's words and keeps the rest.
      await openBox();
      await page.locator('.railfilter').fill(`${activeWords} -label:zz`);
      await leaveBox();
      await active.click();
      await page.evaluate(SETTLED);
      await openBox();
      assert.equal(await page.locator('.railfilter').inputValue(), '-label:zz');
      await page.locator('[data-control="railclear"]').click();
      await page.evaluate(SETTLED);
      assert.deepEqual([await shown(), await pressed()], [every, { active: 'false', boxes: 0 }]);

      // A legacy Needs you saved filter loads its query with no count pressed.

      await page.locator('[data-control="railfilters"]').click();
      await page.locator('[data-control="railfilterpick:f3"]').click();
      await page.evaluate(SETTLED);
      assert.deepEqual(
        [await shown(), await pressed()],
        [every, { active: 'false', boxes: 0 }],
        'the saved filter did not load with no lens',
      );
      assert.equal(await funnel(), 'View, Mine, Latest update');

      // Editing the words makes the rail Custom. A Save as new name box opened then belongs to
      // the edited query, so a press on the selected row that puts the stored words back closes it.
      await page.keyboard.press('Escape');
      await active.click();
      await page.locator('[data-control="railfilters"]').click();
      await page.locator('[data-control="railfilter-save-as"]').click();
      assert.equal(await page.locator('[data-control="railfilter-name"]').count(), 1);
      await page.locator('[data-control="railfilterpick:f3"]').click();
      await page.evaluate(SETTLED);
      assert.equal(
        await page.locator('[data-control="railfilter-name"]').count(),
        0,
        'the name box stayed open after the press put the saved words back',
      );

      // Save as new stores the words and no lens field.
      await page.keyboard.press('Escape');
      await active.click();
      await page.locator('[data-control="railfilters"]').click();
      await page.evaluate(`window.__posted = []`);
      await page.locator('[data-control="railfilter-save-as"]').click();
      await page.locator('[data-control="railfilter-name"]').fill('Working set');
      await page.locator('[data-control="railfilter-name"]').press('Enter');
      assert.deepEqual(
        await page.evaluate(
          `window.__posted.filter((message) => message.type === 'setRailFilters').at(-1).railFilters.at(-1)`,
        ),
        { id: 'f4', name: 'Working set', query: activeWords, sort: 'latest' },
      );

      // Save changes stores the words the reader switched to.
      await page.keyboard.press('Escape');
      await page.locator('[data-control="railfilters"]').click();
      await page.locator('[data-control="railfilterpick:f3"]').click();
      await page.keyboard.press('Escape');
      await active.click();
      await page.locator('[data-control="railfilters"]').click();
      await page.evaluate(`window.__posted = []`);
      await page.locator('[data-control="railfilter-update"]').click();
      assert.deepEqual(
        await page.evaluate(`window.__posted.filter((message) => message.type === 'setRailFilters').at(-1).railFilters
          .find((filter) => filter.id === 'f3')`),
        { id: 'f3', name: 'Mine', query: activeWords, sort: 'latest' },
        'Save changes did not store the words the reader switched to',
      );
      await page.locator('[data-control="railfilterpick:all"]').click();
      await page.evaluate(SETTLED);
      assert.deepEqual(await pressed(), { active: 'false', boxes: 0 });
      await page.locator('[data-control="railfilterpick:f3"]').click();
      await page.evaluate(SETTLED);
      assert.deepEqual(
        [await shown(), await pressed()],
        [['s1', 's2'], { active: 'true', boxes: 0 }],
        'selecting the saved filter again did not restore the words Save changes stored',
      );

      // Legacy Needs you state retains its query without selecting a count. Legacy Warm and Active lens state select Active.

      for (const [state, lens, cards] of [
        [
          { railFilterId: 'needs-you', railFilter: 'is:input is:unread -is:archived -is:agentrun' },
          { active: 'false', boxes: 0 },
          [],
        ],
        [
          { railFilterId: ALL_RAIL_FILTER_ID, railFilter: 'is:warm -is:archived -is:agentrun' },
          { active: 'true', boxes: 0 },
          ['s1', 's2'],
        ],
        [
          { railFilterId: ALL_RAIL_FILTER_ID, railFilter: 'label:composer', railLens: 'active' },
          { active: 'true', boxes: 0 },
          ['s1'],
        ],
      ] as const) {
        const restored = await browser.newPage();
        restored.on('pageerror', (error) => failures.push(String(error)));
        await openPage(restored, initial, FIXTURE_CLOCK, state);
        assert.deepEqual([await shown(restored), await pressed(restored)], [cards, lens], JSON.stringify(state));
        await restored.close();
      }

      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// Unread and Needs input keep what they drew. A session read or answered under the lens stays
// through the next host payload, and a query change starts the kept set over, even one put back
// before the rail draws again. Pressing the selected filter button clears its lens.
// Focus then moves to Active, the first configured shortcut with matches.
test(
  'the Unread and Needs input lenses keep what they drew until the query changes',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the keeping lenses were not measured');
      return;
    }
    try {
      const failures: string[] = [];
      const kind = 'unread';
      const base = payload(
        [],
        [],
        [],
        [],
        [],
        [],
        new Map([
          ['s1', 'waiting'],
          ['s2', 'waiting'],
        ]),
      );
      const marked = (read: readonly string[]) =>
        base.rail.map((card) =>
          card.id === 's1' || card.id === 's2'
            ? { ...card, unread: !read.includes(card.id), status: read.includes(card.id) ? 'done' : 'waiting' }
            : card,
        );
      const initial = { ...base, rail: marked([]) };
      const page = await browser.newPage();
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(page, initial, FIXTURE_CLOCK, {
        railFilter: RAIL_LENS_WORDS[kind],
        railFilterId: ALL_RAIL_FILTER_ID,
        railQuickFilters: ['active', 'unread', 'input'],
      });
      const shown = async () =>
        (
          (await page.evaluate(
            `[...new Set([...document.querySelectorAll('.railcard')].map((node) => node.dataset.session))]`,
          )) as string[]
        ).sort();
      const post = async (read: readonly string[]) => {
        await page.evaluate(`window.postMessage(${JSON.stringify(railMessage(initial, marked(read)))}, '*')`);
        await page.evaluate(SETTLED);
      };
      const drawn = await shown();
      assert.ok(drawn.includes('s1') && drawn.includes('s2'), `${kind} drew ${JSON.stringify(drawn)}`);
      await post(['s1']);
      assert.deepEqual(await shown(), drawn, `${kind} dropped a session read under it`);

      await page.locator(`[data-control="railcount:${kind}"]`).click();
      await page.evaluate(SETTLED);
      assert.equal(
        await page.evaluate(`document.activeElement?.dataset.control ?? null`),
        'railcount:active',
        `clearing the ${kind} lens left focus off the first configured filter button`,
      );

      // Setting the lens again starts the kept set over, so the read session is gone.
      await page.locator('[data-control="railsearch"]').click();
      await page.evaluate(SETTLED);
      await page.locator('.railfilter').fill(RAIL_LENS_WORDS[kind]);
      await page.evaluate(SETTLED);
      const again = drawn.filter((id) => id !== 's1');
      assert.deepEqual(await shown(), again, `${kind} set again kept a session read before`);
      await post(['s1', 's2']);
      assert.deepEqual(await shown(), again, `${kind} dropped a session read under it`);
      const selected = page.locator(`[data-control="railcount:${kind}"]`);
      assert.equal(await selected.locator('.railcountfig').textContent(), '0');
      assert.equal(
        await selected.getAttribute('aria-label'),
        `${kind === 'unread' ? 'Unread' : 'Needs input'}, 0 sessions`,
      );
      assert.equal(await selected.getAttribute('aria-pressed'), 'true');
      assert.equal(await selected.isEnabled(), true);
      // A query changed and put back within one frame still changed.
      await page.evaluate(`(() => {
      const input = document.querySelector('.railfilter');
      const was = input.value;
      input.value = was + ' x';
      input.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'x', inputType: 'insertText' }));
      input.value = was;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      })()`);
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await shown(),
        again.filter((id) => id !== 's2'),
        `${kind} kept a session through a query change`,
      );
      await page.close();
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// A payload that leaves a focused count on the head keeps its element and its focus. One that
// takes the focused count to zero removes it and hands focus on by the press rule, and a later
// payload that lifts the figure draws the count again.
test(
  'a payload removes and returns a count at zero and moves focus off a removed count',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the head counts under payloads were not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      const initial = payload([], [], [], [], [], [], new Map([['s2', 'waiting']]));
      const answered = initial.rail.map((card) => (card.id === 's2' ? { ...card, status: 'done' } : card));
      await openPage(page, initial, FIXTURE_CLOCK, { railFilter: '' });
      const post = async (rail: typeof initial.rail) => {
        await page.evaluate(`window.postMessage(${JSON.stringify(railMessage(initial, rail))}, '*')`);
        await page.evaluate(SETTLED);
      };
      const head = async () =>
        (await page.evaluate(
          `[...document.querySelectorAll('.railcount')].map((node) => node.dataset.control)`,
        )) as string[];
      const focused = async () => await page.evaluate(`document.activeElement?.dataset.control ?? null`);

      assert.ok((await head()).includes('railcount:input'), 'the waiting session drew no Needs input count');
      await page.locator('[data-control="railcount:input"]').focus();
      await page.evaluate(`document.querySelector('[data-control="railcount:input"]').kept = true`);
      await post(initial.rail);
      assert.deepEqual(
        [await focused(), await page.evaluate(`document.querySelector('[data-control="railcount:input"]').kept`)],
        ['railcount:input', true],
        'a count that stayed on the head lost its element or its focus to a payload',
      );

      await post(answered);
      const left = await head();
      assert.ok(!left.includes('railcount:input'), 'the zero-match Needs input shortcut stayed on the rail');
      assert.equal(
        await focused(),
        'railcount:active',
        'the payload that removed the focused count left focus off the first count or the funnel',
      );

      await post(initial.rail);
      assert.ok((await head()).includes('railcount:input'), 'the Needs input count did not return with its figure');
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// The selected count uses theme ground and focus-border variables without changing font weight.

test(
  'a pressed count wears the checked pill ground and the focus border in light, dark and One Dark Pro Darker',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the pressed count was not measured');
      return;
    }
    try {
      for (const kind of ['dark', 'light', 'onedark'] as const) {
        const page = await browser.newPage();
        await page.setViewportSize({ width: 1350, height: 900 });
        await page.setContent(themed(pageHtml(), kind));
        await page.evaluate(`window.postMessage(${JSON.stringify(payload())}, '*')`);
        await page.evaluate(SETTLED);
        const active = page.locator('[data-control="railcount:active"]');
        await active.click();
        await page.evaluate(SETTLED);
        assert.equal(await active.getAttribute('aria-pressed'), 'true');
        const read = (await page.evaluate(`(() => {
          const span = document.createElement('span');
          span.style.cssText = 'background-color: var(--vscode-list-activeSelectionBackground);'
            + 'border-top-color: var(--vscode-focusBorder);';
          document.body.appendChild(span);
          const probe = getComputedStyle(span);
          const wanted = { background: probe.backgroundColor, border: probe.borderTopColor };
          span.remove();
          const drawn = getComputedStyle(document.querySelector('[data-control="railcount:active"]'));
          return {
            got: { background: drawn.backgroundColor, border: drawn.borderTopColor },
            weight: getComputedStyle(document.querySelector('[data-control="railcount:active"] .railcountname')).fontWeight,
            wanted,
          };
        })()`)) as { got: Record<string, string>; weight: string; wanted: Record<string, string> };
        assert.deepEqual(read.got, read.wanted, `${kind}: the pressed count disagrees with the pressed rule`);
        assert.equal(read.weight, '400', `${kind}: the pressed label weight is ${read.weight}, not 400`);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  },
);

// `railShownCards` stamps the clock-derived Active fact before matching each query.
// The typed lens keeps active sessions at open. A clock tick drops sessions whose recency and cache windows have closed.
test(
  'a typed is:active lens drops a session on the tick it leaves the recency window',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so is:active was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(page, payload(), FIXTURE_CLOCK, { railFilter: 'is:active', railFilterId: ALL_RAIL_FILTER_ID });
      const cardsShown = async () =>
        (await page.evaluate(
          `[...new Set([...document.querySelectorAll('.railcard')].map((node) => node.dataset.session))]`,
        )) as string[];
      // Only s1 and s2 are Active at the opening clock. After an hour, their recency and cache windows have expired.

      assert.deepEqual(await cardsShown(), ['s1', 's2'], 'is:active drew a different set of sessions at open');

      await page.clock.setFixedTime(FIXTURE_CLOCK + 61 * 60_000);
      await page.waitForFunction(
        `![...document.querySelectorAll('.railcard')].some((node) => node.dataset.session === 's1')`,
        undefined,
        { timeout: 10_000 },
      );
      assert.deepEqual(await cardsShown(), [], 'the is:active list kept a session an hour after its own window closed');
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// The panel restores the saved Active window. The button keeps the label Active at every window,
// counts the sessions inside that window, and names the window. A press writes that window.
test(
  'the Active button reads Active and the count of the saved window at every window',
  { timeout: 120_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the Active window was not measured');
      return;
    }
    try {
      const base = payload();
      const hour = 60 * 60_000;
      // FIXTURE_CLOCK reads 2:42 PM local time, so today reaches back 14.7 hours, or 13.7 or 15.7 hours
      // on a daylight-saving day. The 13-hour card falls inside today on every day.
      const ages = [0, 2, 5, 8, 13, 20, 40];
      base.rail = ages.map((age, n) => ({
        ...base.rail[n],
        at: FIXTURE_CLOCK - age * hour,
        cache: null,
        pinnedTop: false,
        agentRun: false,
        archived: false,
      }));
      base.views = [];
      const windows: Record<(typeof RAIL_ACTIVE_WINDOWS)[number], [number, string]> = {
        '1h': [1, 'in the last hour'],
        '3h': [2, 'in the last 3 hours'],
        '6h': [3, 'in the last 6 hours'],
        '12h': [4, 'in the last 12 hours'],
        today: [5, 'today'],
        '2d': [7, 'in the last 2 days'],
      };
      for (const choice of RAIL_ACTIVE_WINDOWS) {
        const [count, phrase] = windows[choice];
        const page = await browser.newPage();
        const failures: string[] = [];
        page.on('pageerror', (error) => failures.push(String(error)));
        await openPage(page, base, FIXTURE_CLOCK, {
          railFilter: '',
          railFilterId: ALL_RAIL_FILTER_ID,
          railQuickFilters: ['active'],
          railActiveWindow: choice,
        });
        const button = page.locator('[data-control="railcount:active"]');
        assert.deepEqual(
          [
            await button.locator('.railcountname').textContent(),
            await button.locator('.railcountfig').textContent(),
            await button.getAttribute('aria-label'),
          ],
          [
            'Active',
            String(count),
            `Active ${phrase}, ${count} ${count === 1 ? 'session' : 'sessions'}. ${CARD_ACTIONS.railCountCacheNone}`,
          ],
          choice,
        );
        await button.click();
        await page.evaluate(SETTLED);
        const saved = (await page.evaluate(
          `window.__posted.filter((m) => m.type === 'saveState').at(-1).state`,
        )) as Record<string, unknown>;
        assert.deepEqual(
          [saved.railFilter, saved.railActiveWindow],
          [`active:${choice} -is:archived -is:agentrun`, choice],
          choice,
        );
        assert.equal(await page.locator('.railcard').count(), count, `${choice} drew a different list than its count`);
        assert.equal(await button.locator('.railcountfig').textContent(), String(count), choice);
        assert.deepEqual(failures, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  },
);

// The caret on Active opens its window menu from the keyboard. A choice writes the window, moves
// the held lens even when the choice is already the saved window, and returns focus to the caret.
test('the Active window menu chooses a window from the keyboard', { timeout: 120_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the Active window menu was not measured');
    return;
  }
  try {
    const base = activeWindowPayload([0, 2, 5, 8, 13, 20, 40]);
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(page, base, FIXTURE_CLOCK, {
      railFilter: 'active:6h -is:archived -is:agentrun',
      railFilterId: ALL_RAIL_FILTER_ID,
      railQuickFilters: ['active'],
      railActiveWindow: '3h',
      usageMetrics: true,
    });
    const caret = page.locator('[data-control="railactivewindow"]');
    const pop = page.locator('#railactivewindowpop');
    const focused = async () => await page.evaluate(`document.activeElement?.dataset.control ?? null`);
    const saved = async () => {
      const state = (await page.evaluate(
        `window.__posted.filter((m) => m.type === 'saveState').at(-1).state`,
      )) as Record<string, unknown>;
      return [state.railFilter, state.railActiveWindow];
    };
    assert.equal(await caret.getAttribute('aria-label'), 'Active window, 6 hours');
    assert.equal(await caret.getAttribute('aria-expanded'), 'false');

    // The menu checks the held window, not the saved one, and focus lands on the checked row.
    await caret.focus();
    await page.keyboard.press('ArrowDown');
    await page.evaluate(SETTLED);
    assert.equal(await pop.isVisible(), true, 'Down on the caret did not open the menu');
    assert.equal(await caret.getAttribute('aria-expanded'), 'true');
    assert.equal(await focused(), 'railactivewindow:6h', 'focus did not land on the checked row');
    assert.deepEqual(
      await page.evaluate(`[...document.querySelectorAll('#railactivewindowpop [role="radio"]')].map((node) => [
        node.querySelector('.launchname').textContent,
        node.querySelector('.railcountfig').textContent,
        node.getAttribute('aria-checked'),
        node.getAttribute('aria-label'),
      ])`),
      [
        ['1 hour', '1', 'false', '1 hour, 1 session'],
        ['3 hours', '2', 'false', '3 hours, 2 sessions'],
        ['6 hours', '3', 'true', '6 hours, 3 sessions'],
        ['12 hours', '4', 'false', '12 hours, 4 sessions'],
        ['Today', '5', 'false', 'Today, 5 sessions'],
        ['2 days', '7', 'false', '2 days, 7 sessions'],
      ],
    );

    // Escape closes the menu without a change and returns focus to the caret.
    await page.keyboard.press('Escape');
    await page.evaluate(SETTLED);
    assert.equal(await pop.isVisible(), false, 'Escape left the menu open');
    assert.equal(await focused(), 'railactivewindow', 'Escape did not return focus to the caret');
    assert.deepEqual(await saved(), ['active:6h -is:archived -is:agentrun', '3h'], 'Escape changed the window');

    // Losing and regaining focus posts the counts and leaves the page running, which `pagehide` does not.
    const selections = async () =>
      await page.evaluate(`(() => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        const counts = window.__posted
          .filter((m) => m.type === 'panelUsageMetrics')
          .map((m) => m.counts['view:lens=active'] ?? 0);
        return counts.reduce((sum, count) => sum + count, 0);
      })()`);

    // The saved window still moves a held lens that holds another window.
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    assert.equal(await focused(), 'railactivewindow:6h');
    await page.keyboard.press('ArrowUp');
    assert.equal(await focused(), 'railactivewindow:3h', 'Up did not move to the row above');
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    assert.equal(await pop.isVisible(), false, 'choosing a row left the menu open');
    assert.equal(await focused(), 'railactivewindow', 'choosing a row did not return focus to the caret');
    assert.deepEqual(await saved(), ['active:3h -is:archived -is:agentrun', '3h'], 'the held lens did not move');
    assert.equal(await selections(), 0, 'moving a held lens counted a selection');
    const button = page.locator('[data-control="railcount:active"]');
    assert.equal(await button.locator('.railcountfig').textContent(), '2', 'the button did not count the new window');
    assert.equal(await page.locator('.railcard').count(), 2, 'the list did not follow the new window');
    assert.equal(await caret.getAttribute('aria-label'), 'Active window, 3 hours');

    // Enter opens the menu, Down moves one row, and Enter saves the new window and moves the held lens.
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    assert.equal(await focused(), 'railactivewindow:3h');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), 'railactivewindow:6h', 'Down did not move to the row below');
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    assert.equal(await focused(), 'railactivewindow');
    assert.deepEqual(await saved(), ['active:6h -is:archived -is:agentrun', '6h'], 'the choice was not saved');
    assert.equal(await selections(), 0, 'moving a held lens counted a selection');
    assert.equal(await button.locator('.railcountfig').textContent(), '3');

    // With Active unselected, another window and then the saved window each select it.
    // Each pass counts the press that clears Active, then the choice that selects it.
    for (const [step, count] of [
      ['ArrowUp', 2],
      [null, 4],
    ] as const) {
      await button.click();
      assert.equal(await button.getAttribute('aria-pressed'), 'false');
      await caret.focus();
      await page.keyboard.press('Enter');
      await page.evaluate(SETTLED);
      if (step) await page.keyboard.press(step);
      await page.keyboard.press('Enter');
      await page.evaluate(SETTLED);
      assert.deepEqual(
        await saved(),
        ['active:3h -is:archived -is:agentrun', '3h'],
        'the choice did not select Active',
      );
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.railcard').count(), 2, 'the list did not follow the selection');
      assert.equal(await focused(), 'railactivewindow');
      assert.equal(await selections(), count, 'the choice did not count one selection');
    }

    // Repeating the checked row while Active is held counts nothing.
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    assert.equal(await focused(), 'railactivewindow:3h');
    await page.keyboard.press('Enter');
    await page.evaluate(SETTLED);
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await selections(), 4, 'repeating the checked row counted a selection');

    // Forget State restores the default window.
    await page.evaluate(`window.postMessage({ type: 'forgetState', since: 0 }, '*')`);
    await page.waitForFunction(
      `document.querySelector('[data-control="railactivewindow"]')?.getAttribute('aria-label') === 'Active window, 1 hour'`,
    );
    assert.deepEqual(failures, []);
    await page.close();
  } finally {
    await browser.close();
  }
});

// The caret focused, then the menu opened by key, with one session about to cross the 2-day edge.
async function openActiveWindowMenuPage(page: Page, sessionAges: readonly number[]): Promise<void> {
  await openPage(page, activeWindowPayload(sessionAges), FIXTURE_CLOCK, {
    railQuickFilters: ['active'],
    railActiveWindow: '1h',
  });
}

async function pressActiveWindowCaret(page: Page): Promise<void> {
  await page.locator('[data-control="railactivewindow"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.evaluate(SETTLED);
}

const TWO_DAYS_FIGURE = '[data-control="railactivewindow:2d"] .railcountfig';
const THIRTY_MINUTES = 30 * 60_000;

// With every section shut, no tick advances the panel's clock for a 2-day count.
test('the Active window menu counts at the current clock when it opens', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the Active window menu was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    await openActiveWindowMenuPage(page, [0, 47.75, 70]);
    await foldEverySection(page);
    await page.clock.setFixedTime(FIXTURE_CLOCK + THIRTY_MINUTES);
    await pressActiveWindowCaret(page);
    assert.equal(await page.locator(TWO_DAYS_FIGURE).textContent(), '1');
  } finally {
    await browser.close();
  }
});

test('an open Active window menu refreshes its rows on the clock', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the Active window menu was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    await openActiveWindowMenuPage(page, [0, 47.75, 70]);
    await pressActiveWindowCaret(page);
    assert.equal(await page.locator(TWO_DAYS_FIGURE).textContent(), '2');
    await page.clock.setFixedTime(FIXTURE_CLOCK + THIRTY_MINUTES);
    await page.waitForFunction(`document.querySelector('${TWO_DAYS_FIGURE}')?.textContent === '1'`, undefined, {
      timeout: 10_000,
    });
    assert.equal(await page.evaluate(`document.activeElement?.dataset.control`), 'railactivewindow:1h');
  } finally {
    await browser.close();
  }
});

test('the Active window menu closes when the session list hides', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the Active window menu was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    await openActiveWindowMenuPage(page, [0, 47.75, 70]);
    await pressActiveWindowCaret(page);
    await page.setViewportSize({ width: RAIL_MIN_WIDTH - 1, height: 900 });
    await page.waitForFunction(`document.querySelector('#railactivewindowpop').hidden`, undefined, {
      timeout: 10_000,
    });
    assert.notEqual(await page.evaluate(`document.activeElement.tagName`), 'BODY', 'focus was lost with the menu');
    assert.equal(await page.evaluate(`!!document.activeElement.closest('nav, [hidden]')`), false);
  } finally {
    await browser.close();
  }
});

// An unselected Active and its caret leave the header at a count of 0.
test(
  'an unselected Active and its caret hide at a count of 0 and return with sessions',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the Active button was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      const stale = activeWindowPayload([5, 6, 7]);
      await openPage(page, stale, FIXTURE_CLOCK, {
        railQuickFilters: ['active'],
        railActiveWindow: '1h',
      });
      const active = page.locator('[data-control="railcount:active"]');
      const caret = page.locator('[data-control="railactivewindow"]');
      assert.equal(await active.count(), 0, 'an unselected Active button drew at a count of 0');
      assert.equal(await caret.count(), 0, 'the caret drew at a count of 0');
      const fresh = activeWindowPayload([0, 6, 7]);
      await postToPage(page, railMessage(stale, fresh.rail));
      await active.waitFor();
      assert.equal(await active.locator('.railcountfig').textContent(), '1');
      await caret.click();
      await page.locator('#railactivewindowpop').waitFor({ state: 'visible' });
      assert.equal(await caret.getAttribute('aria-expanded'), 'true');
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

test(
  'a selected Active at a count of 0 stays drawn with its caret, and a press or its query term clears it',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the Active button was not measured');
      return;
    }
    try {
      const held = {
        railFilter: 'active:1h -is:archived -is:agentrun',
        railFilterId: ALL_RAIL_FILTER_ID,
        railQuickFilters: ['active'],
        railActiveWindow: '1h',
      };
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      await openPage(page, activeWindowPayload([5, 6, 7]), FIXTURE_CLOCK, held);
      const active = page.locator('[data-control="railcount:active"]');
      assert.equal(await active.count(), 1, 'a held Active hid at zero');
      assert.equal(await active.locator('.railcountfig').textContent(), '0');
      assert.equal(await active.getAttribute('aria-pressed'), 'true');
      await pressActiveWindowCaret(page);
      await page.locator('#railactivewindowpop').waitFor({ state: 'visible' });
      assert.equal(
        await page.locator('#railactivewindowpop [role="radio"]').count(),
        RAIL_ACTIVE_WINDOWS.length,
        'the menu at zero did not list every window',
      );
      assert.equal(
        await page.locator('#railactivewindowpop [data-control="railactivewindow:1h"] .railcountfig').textContent(),
        '0',
        'the checked row at zero drew no figure',
      );
      await page.keyboard.press('Escape');
      await active.focus();
      await page.keyboard.down('Shift');
      await page.keyboard.down('Enter');
      await active.waitFor({ state: 'detached' });
      const funnel = page.locator('[data-control="railfilters"]');
      await page.locator('[data-control="railfilters"]:focus').waitFor();
      await page.keyboard.down('Enter');
      assert.equal(await funnel.getAttribute('aria-expanded'), 'false', 'repeating Enter over the funnel opened View');
      await page.keyboard.up('Shift');
      await page.keyboard.down('Enter');
      assert.equal(await funnel.getAttribute('aria-expanded'), 'false', 'releasing Shift let Enter open View');
      await page.keyboard.up('Enter');
      await page.keyboard.press('Enter');
      await page.locator('#railfilterpop').waitFor({ state: 'visible' });

      await page.locator('[data-control="raillens:active"]').click();
      await page.keyboard.press('Escape');
      await active.focus();
      await active.dispatchEvent('keydown', { key: ' ', code: 'Space', shiftKey: true });
      await active.waitFor({ state: 'detached' });
      await page.locator('[data-control="railfilters"]:focus').waitFor();
      const second = await browser.newPage();
      // Headless pages keep emulated focus. Deliver blur and release Space on the other page.
      await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
      await second.keyboard.up('Space');
      await page.keyboard.press('Space');
      await page.locator('#railfilterpop').waitFor({ state: 'visible', timeout: 5_000 });

      second.on('pageerror', (error) => failures.push(String(error)));
      await openPage(second, activeWindowPayload([5, 6, 7]), FIXTURE_CLOCK, held);
      await second.locator('[data-control="railsearch"]').click();
      await second.locator('.railfilter').blur();
      await second.locator('[data-control="railterm-remove:0"]').click();
      await second.waitForFunction(`document.querySelector('.railfilter').value === ''`);
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

test(
  'losing Active while the caret or its menu holds focus hands focus on, never to the caret',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the Active button was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      const live = activeWindowPayload([0, 6, 7]);
      const stale = activeWindowPayload([5, 6, 7]);
      await openPage(page, live, FIXTURE_CLOCK, {
        railQuickFilters: ['active'],
        railActiveWindow: '1h',
      });
      const held = async () =>
        (await page.evaluate(`document.activeElement?.dataset.control ?? document.activeElement?.tagName`)) as string;
      // The caret holds focus.
      await page.locator('[data-control="railactivewindow"]').focus();
      await postToPage(page, railMessage(live, stale.rail));
      await page.waitForFunction(`!document.querySelector('[data-control="railactivewindow"]')`);
      assert.equal(await held(), 'railfilters', 'focus did not reach the funnel when the caret left');
      // The menu is open on a row.
      await postToPage(page, railMessage(stale, live.rail));
      await pressActiveWindowCaret(page);
      await postToPage(page, railMessage(live, stale.rail));
      await page.waitForFunction(`document.querySelector('#railactivewindowpop').hidden`);
      assert.equal(await held(), 'railfilters', 'focus did not reach the funnel when the open menu closed');
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

test.for([
  { outcome: 'selects an unheld Active and returns focus to the caret', held: false },
  { outcome: 'keeps a held Active and returns focus to the caret', held: true },
])('choosing a window that counts 0 $outcome', { timeout: 60_000 }, async ({ held }, t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the Active window menu was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(page, activeWindowPayload([5, 20, 40]), FIXTURE_CLOCK, {
      ...(held ? { railFilter: 'active:6h -is:archived -is:agentrun', railFilterId: ALL_RAIL_FILTER_ID } : {}),
      railQuickFilters: ['active'],
      railActiveWindow: '6h',
      usageMetrics: true,
    });
    await pressActiveWindowCaret(page);
    const row = page.locator('[data-control="railactivewindow:1h"]');
    const active = page.locator('[data-control="railcount:active"]');
    const focused = () => page.evaluate(`document.activeElement?.dataset.control ?? document.activeElement?.tagName`);
    assert.equal(await row.locator('.railcountfig').textContent(), '0');
    await row.click();
    await page.waitForFunction(`document.querySelector('#railactivewindowpop').hidden`);
    assert.equal(await active.locator('.railcountfig').textContent(), '0');
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    assert.equal(await focused(), 'railactivewindow', 'focus did not return to the caret');
    assert.equal((await usagePosts(page)).counts['view:lens=active'], held ? undefined : 1);
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

test('focus leaving the Active window menu closes it and stays on the destination', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the Active window menu was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    await openActiveWindowMenuPage(page, [0, 47.75, 70]);
    const caret = page.locator('[data-control="railactivewindow"]');
    const pop = page.locator('#railactivewindowpop');
    const focused = async () => await page.evaluate(`document.activeElement?.dataset.control ?? null`);
    const closed = async () => {
      assert.equal(await caret.getAttribute('aria-expanded'), 'false');
      assert.equal(await pop.isHidden(), true);
    };
    await pressActiveWindowCaret(page);
    assert.equal(await focused(), 'railactivewindow:1h');
    await page.keyboard.press('Tab');
    await page.evaluate(SETTLED);
    assert.equal(await focused(), 'railactivewindow:3h', 'Tab did not move between rows');
    assert.equal(await caret.getAttribute('aria-expanded'), 'true', 'Tab inside the menu closed it');

    await page.keyboard.press('End');
    await page.keyboard.press('Tab');
    await page.evaluate(SETTLED);
    await closed();
    assert.equal(
      await page.evaluate(`document.activeElement !== document.body && !!document.activeElement.closest('#rail')`),
      true,
      'Tab from the last row left the session list',
    );

    await pressActiveWindowCaret(page);
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+Tab');
    await page.evaluate(SETTLED);
    await closed();
    assert.equal(await focused(), 'railactivewindow', 'Shift+Tab from the first row did not reach the caret');

    await pressActiveWindowCaret(page);
    await page.locator('[data-control="railfilters"]').focus();
    await page.evaluate(SETTLED);
    await closed();
    assert.equal(await focused(), 'railfilters', 'closing the menu moved focus from its destination');
  } finally {
    await browser.close();
  }
});

// A count press leaves the box closed, so nothing is offered under it, and the magnifying glass
// then shows the words the press wrote.
test('a count press leaves the box closed and the magnifying glass shows its words', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the save offer was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    await openPage(page, payload([], [], [], [], [], [], new Map([['s2', 'waiting']])), FIXTURE_CLOCK, {
      railFilter: '',
    });

    await page.locator('[data-control="railcount:active"]').click();
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.railfilter').count(), 0, 'the count press opened the box');
    assert.equal(
      await page.locator('[data-control="railviewsave"]').count(),
      0,
      'the head offered to save a query with no box open',
    );

    await page.locator('[data-control="railsearch"]').click();
    await page.evaluate(SETTLED);
    assert.equal(await page.locator('.railfilter').inputValue(), 'active:1h -is:archived -is:agentrun');

    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

test(
  'a stored live query of is:running narrows the rail and the funnel reads Custom',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed Edge or Chrome, so the stored is:running query was not measured');
      return;
    }
    try {
      const page = await browser.newPage();
      const failures: string[] = [];
      page.on('pageerror', (error) => failures.push(String(error)));
      // Stored panel state restores the query with the filter box closed.

      await openPage(
        page,
        payload(
          [],
          [],
          [],
          [],
          [],
          [],
          new Map([
            ['s2', 'waiting'],
            ['s3', 'running'],
          ]),
        ),
        FIXTURE_CLOCK,
        { railFilter: 'is:running', railFilterId: ALL_RAIL_FILTER_ID },
      );
      const cardsShown = async () =>
        (await page.evaluate(
          `[...new Set([...document.querySelectorAll('.railcard')].map((node) => node.dataset.session))]`,
        )) as string[];
      const funnel = async () =>
        await page.evaluate(`(() => ({
        name: document.querySelector('[data-control="railfilters"]').getAttribute('aria-label'),
        filled: document.querySelector('.railfiltersicon').classList.contains('active'),
      }))()`);
      assert.equal(await page.locator('.railfilter').count(), 0, 'the stored query held the box open');
      await page.locator('[data-control="railsearch"]').click();
      await page.evaluate(SETTLED);
      assert.equal(
        await page.locator('.railfilter').inputValue(),
        'is:running',
        'the box did not show the stored query',
      );
      assert.deepEqual(await cardsShown(), ['s3'], 'the stored is:running query kept a session that is not running');
      assert.deepEqual(
        await funnel(),
        { name: 'View, Custom, Latest update', filled: true },
        'a stored is:running query did not read Custom on the funnel',
      );
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  },
);

// A query at the box's typed limit, with a stored lens folded into it and then pressed, keeps
// the reader's last word through the load, a switch and a release.
test('a count press over a query at the typed limit cuts none of the reader words', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed Edge or Chrome, so the long pressed query was not measured');
    return;
  }
  try {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));
    const typed = `${'-label:zz '.repeat(19)}-label:bug`;
    assert.equal(typed.length, RAIL_FILTER_QUERY_LIMIT);
    await openPage(page, payload(), FIXTURE_CLOCK, {
      railFilterId: ALL_RAIL_FILTER_ID,
      railFilter: typed,
      railLens: 'needs-you',
    });
    await page.locator('[data-control="railsearch"]').click();
    await page.evaluate(SETTLED);
    assert.equal(
      await page.locator('.railfilter').inputValue(),
      typed,
      'the stored Needs you lens changed the stored query',
    );
    await page.locator('[data-control="railfilters"]').focus();
    await page.evaluate(SETTLED);
    await page.evaluate(`window.__posted = []`);
    const saved = async () =>
      (await page.evaluate(
        `window.__posted.filter((message) => message.type === 'saveState').at(-1)?.state?.railFilter`,
      )) as string;
    const active = page.locator('[data-control="railcount:active"]');
    await active.click();
    await page.evaluate(SETTLED);
    assert.equal(await saved(), `${RAIL_LENS_WORDS.active} ${typed}`, 'the switch to Active cut the query');
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    await active.click();
    await page.evaluate(SETTLED);
    assert.equal(await saved(), typed, 'the release of Active cut the query');
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});

test(
  'reapplying an unchanged external unread query removes departed retained sessions',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      const initial = payload();
      const seed = initial.rail[0];
      initial.rail = [
        { ...seed, id: 'one', label: 'First', current: true, unread: true },
        { ...seed, id: 'two', label: 'Second', current: false, unread: true },
        { ...seed, id: 'other', label: 'Unrelated', current: false, unread: false },
      ];
      initial.showing = 'one';
      initial.views = [];
      const query = 'is:unread -is:archived -is:agentrun';
      await openPage(page, initial, FIXTURE_CLOCK, {
        railFilter: query,
        railFilterId: 'all',
        railFolds: { railtoday: true },
        showing: 'one',
      });
      assert.deepEqual(await page.locator('.railcard .railname').allTextContents(), ['First', 'Second']);
      await postToPage(
        page,
        railMessage(
          initial,
          initial.rail.map((row) => ({ ...row, unread: row.id === 'two' })),
        ),
      );
      assert.deepEqual(await page.locator('.railcard .railname').allTextContents(), ['First', 'Second']);
      await postToPage(page, {
        type: 'applySessionFilter',
        request: 'same-unread',
        query,
        deadline: FIXTURE_CLOCK + 30_000,
      });
      await page.waitForFunction(
        "window.__posted.some(message => message.type === 'sessionFilterApplied' && message.request === 'same-unread')",
      );
      assert.deepEqual(await page.locator('.railcard .railname').allTextContents(), ['Second']);
      assert.equal(
        await page.evaluate("window.__posted.find(message => message.request === 'same-unread').state.showing"),
        'one',
      );
    } finally {
      await browser.close();
    }
  },
);

test(
  'external session filtering replaces retention, preserves selection, and acknowledges saved state',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      const initial = payload();
      const seed = initial.rail[0];
      initial.rail = [
        { ...seed, id: 'abcdefgh-one', agent: 'Claude', label: 'First', current: true, unread: true },
        { ...seed, id: 'ijklmnop-two', agent: 'Codex', label: 'Second', current: false, unread: false },
        { ...seed, id: 'other', agent: 'Claude', label: 'Unrelated', current: false, unread: false },
      ];
      initial.showing = 'abcdefgh-one';
      initial.views = [];
      initial.queryContext = {
        identities: initial.rail.map((row) => ({ sessionId: row.id, agent: row.agent })),
        coverage: 'complete',
        scope: 'scope',
        revision: '1',
      };
      const saved = {
        railFilter: 'is:unread -is:archived -is:agentrun',
        railFilterId: 'all',
        railFolds: { railtoday: true },
        showing: 'abcdefgh-one',
      };
      await openPage(page, initial, FIXTURE_CLOCK, saved);
      await postToPage(
        page,
        railMessage(
          initial,
          initial.rail.map((row) => ({ ...row, unread: false })),
        ),
      );
      const query = 'id:abcdefgh id:ijklmnop';
      await postToPage(page, {
        type: 'applySessionFilter',
        request: 'external-one',
        query,
        deadline: FIXTURE_CLOCK + 30_000,
      });
      await page.waitForFunction(
        "window.__posted.some(message => message.type === 'sessionFilterApplied' && message.request === 'external-one')",
      );
      assert.deepEqual(await page.locator('.railcard .railname').allTextContents(), ['First', 'Second']);
      const ack = (await page.evaluate(
        "window.__posted.find(message => message.type === 'sessionFilterApplied' && message.request === 'external-one')",
      )) as any;
      assert.equal(ack.state.railFilter, query);
      assert.equal(ack.state.showing, 'abcdefgh-one');
      await postToPage(page, {
        type: 'applySessionFilter',
        request: 'expired',
        query: 'session:other',
        deadline: FIXTURE_CLOCK - 1,
      });
      assert.equal(await page.evaluate("window.__posted.some(message => message.request === 'expired')"), false);
      await page.close();
      const restored = await browser.newPage();
      await openPage(restored, initial, FIXTURE_CLOCK, ack.state);
      assert.deepEqual(await restored.locator('.railcard .railname').allTextContents(), ['First', 'Second']);
      await postToPage(restored, {
        type: 'applySessionFilter',
        request: 'clear',
        query: '',
        deadline: FIXTURE_CLOCK + 30_000,
      });
      await restored.waitForFunction(
        "window.__posted.some(message => message.type === 'sessionFilterApplied' && message.request === 'clear')",
      );
      assert.equal(await restored.locator('.railcard').count(), 3);
    } finally {
      await browser.close();
    }
  },
);

// What the page has posted, after a closing page sends what it still held.
async function usagePosts(page: Page): Promise<{ counts: Record<string, number>; queries: string[] }> {
  await page.evaluate(`window.dispatchEvent(new Event('pagehide'))`);
  const posted = (await page.evaluate(`window.__posted.filter((m) => m.type === 'panelUsageMetrics')`)) as {
    counts: Record<string, number>;
    queries: string[];
  }[];
  const counts: Record<string, number> = {};
  const queries: string[] = [];
  for (const message of posted) {
    for (const [key, value] of Object.entries(message.counts)) counts[key] = (counts[key] ?? 0) + value;
    queries.push(...message.queries);
  }
  return { counts, queries };
}

test(
  'panel usage metrics count View menu choices and consumed keys, and post each committed query',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      await openPage(page, payload(), FIXTURE_CLOCK, { usageMetrics: true, railFilter: '' });
      const funnel = page.locator('[data-control="railfilters"]');
      await funnel.click();
      // Escape inside the open menu closes it, and the menu's handler consumes the key.
      await page.keyboard.press('Escape');
      await page.waitForFunction(`document.getElementById('railfilterpop').hidden`);
      await funnel.click();
      await page.locator('[data-control="railgroupby:label"]').click();
      await funnel.click();
      await page.locator('[data-control="railsearch"]').click();
      const box = page.locator('.railfilter');
      await box.pressSequentially('label:composer');
      await box.press('Enter');
      await box.press('Enter');
      await box.fill('');
      await box.pressSequentially('label:composer');
      await box.press('Tab');
      const { counts, queries } = await usagePosts(page);
      assert.equal(counts['view:menu-closed-unchanged'], 1, JSON.stringify(counts));
      assert.equal(counts['view:group=label'], 1, JSON.stringify(counts));
      assert.ok(counts['key:Escape'] >= 1, JSON.stringify(counts));
      // Typed characters reach the filter box unconsumed, so none counts as a chord.
      assert.deepEqual(
        Object.keys(counts).filter((key) => /^key:.$/.test(key)),
        [],
      );
      // The first Enter takes the open suggestion row and commits nothing. The second Enter commits the query.
      // The suggestion list stays shut for the retyped query, so Tab leaves the box and its blur commits it again.
      // The page posts both commits, and the assertion reads those posts.
      assert.deepEqual(queries, ['label:composer', 'label:composer']);
    } finally {
      await browser.close();
    }
  },
);

test('a query that only a suggestion row completes counts as a committed query', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK, { usageMetrics: true, railFilter: '' });
    await page.locator('[data-control="railsearch"]').click();
    const box = page.locator('.railfilter');
    await box.pressSequentially('label:comp');
    await page.locator('.filterrow.on').waitFor();
    await box.press('Enter');
    await page.waitForFunction(`document.querySelector('.railfilter').value === 'label:composer'`);
    await box.blur();
    assert.deepEqual((await usagePosts(page)).queries, ['label:composer']);
  } finally {
    await browser.close();
  }
});

// Query terms draw over the input at rest, and focus takes the terms away and gives back the input.
test('blur shows query terms, and focus returns the same input with its caret', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK, { railWidth: 480 });
    const box = page.locator('.railfilter');
    await box.fill('is:running -is:archived -is:agentrun -label:bug');
    await page.evaluate(
      `(() => { window.__filterInput = document.querySelector('.railfilter'); window.__filterInput.setSelectionRange(4, 4); })()`,
    );
    await box.blur();
    await page.locator('.railterms').waitFor();
    assert.deepEqual(await page.locator('.railterm:not(.railtermmore) .railtermtext').allTextContents(), [
      CARD_ACTIONS.railNarrowToValues.running,
      'not bug',
    ]);
    await box.focus();
    await page.locator('.railterms').waitFor({ state: 'detached' });
    assert.deepEqual(
      await page.evaluate(`(() => {
        const input = document.querySelector('.railfilter');
        return {
          same: input === window.__filterInput,
          focused: document.activeElement === input,
          caret: input.selectionStart,
          role: input.getAttribute('role'),
          controls: input.getAttribute('aria-controls'),
        };
      })()`),
      { same: true, focused: true, caret: 4, role: 'combobox', controls: 'filterpop' },
    );
  } finally {
    await browser.close();
  }
});

test('a keyboard removal drops only its term and moves focus by the contract', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK, { railWidth: 480 });
    const box = page.locator('.railfilter');
    await box.fill('label:one is:running -is:archived -is:agentrun label:two label:three');
    await box.blur();
    const held = () => page.evaluate(`document.activeElement.dataset.control`);
    const queryIs = (value: string) =>
      page.waitForFunction(`document.querySelector('.railfilter').value === ${JSON.stringify(value)}`);
    await page.locator('[data-control="railterm-remove:0"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await held(), 'railterm-remove:1');
    await page.keyboard.press('Delete');
    await queryIs('label:one label:two label:three');
    assert.equal(await held(), 'railterm-remove:1', 'focus did not move to the next term');
    await page.keyboard.press('Enter');
    await queryIs('label:one label:three');
    assert.equal(await held(), 'railterm-remove:1', 'focus did not move to the next term');
    await page.keyboard.press('Space');
    await queryIs('label:one');
    assert.equal(await held(), 'railterm-remove:0', 'focus did not move to the previous term');
    await page.keyboard.press('Delete');
    await queryIs('');
    await page.locator('.railterms').waitFor({ state: 'detached' });
    assert.equal(
      await page.evaluate(`document.activeElement === document.querySelector('.railfilter')`),
      true,
      'focus did not return to the input after the last term',
    );
  } finally {
    await browser.close();
  }
});

test('the more button unfolds the terms in place, and blur folds them', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK);
    const box = page.locator('.railfilter');
    await box.fill('is:running -is:archived -is:agentrun label:composer label:another label:third');
    await box.blur();
    await page.waitForFunction(`document.querySelector('.railterm.folded:not(.railtermmore)') !== null`);
    const more = page.locator('[data-control="railterm-more"]');
    assert.match((await more.textContent()) ?? '', /^\+\d+$/);
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    const railTop = `parseFloat(document.getElementById('rail').style.getPropertyValue('--rail-top'))`;
    await page.waitForFunction(
      `${railTop} === document.querySelector('#rail .railtop').getBoundingClientRect().height`,
    );
    const restingTop = (await page.evaluate(railTop)) as number;
    await more.click();
    await page.waitForFunction(`document.querySelector('.railterm.folded') === null`);
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    await page.waitForFunction(`${railTop} > ${restingTop}`);
    await page.locator('[data-control="railterm-remove:0"]').focus();
    const stops: unknown[] = [await page.evaluate(`document.activeElement.dataset.control`)];
    for (let step = 0; step < 3; step++) {
      await page.keyboard.press('ArrowRight');
      stops.push(await page.evaluate(`document.activeElement.dataset.control`));
    }
    assert.deepEqual(
      stops,
      [0, 1, 2, 3].map((at) => `railterm-remove:${at}`),
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      `document.activeElement.dataset.control === 'railterm-more' && document.activeElement.getAttribute('aria-expanded') === 'false'`,
    );
    await page.waitForFunction(`${railTop} <= ${restingTop}`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(`document.querySelector('.railterm.folded') === null`);
    await page.locator('[data-control="railfilters"]').focus();
    await page.waitForFunction(`document.querySelector('.railterm.folded:not(.railtermmore)') !== null`);
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.equal(
      await box.inputValue(),
      'is:running -is:archived -is:agentrun label:composer label:another label:third',
    );
  } finally {
    await browser.close();
  }
});

test('the more button passes focus on when every term comes to fit', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const cases = [
      { query: 'label:composer label:another label:third label:fourth', survivor: 'railterm-remove:3' },
      { query: 'find:alphabetical find:betamaxxing find:gammaradiation find:deltawaves', survivor: null },
    ];
    for (const current of cases) {
      const page = await browser.newPage();
      await openPage(page, payload(), FIXTURE_CLOCK);
      const box = page.locator('.railfilter');
      await box.fill(current.query);
      await box.blur();
      const more = page.locator('[data-control="railterm-more"]');
      await more.waitFor({ state: 'visible' });
      await more.focus();
      await page.evaluate(`document.getElementById('rail').style.flexBasis = '900px'`);
      await page.waitForFunction(
        current.survivor === null
          ? `document.activeElement === document.querySelector('.railfilter')`
          : `document.activeElement.dataset.control === ${JSON.stringify(current.survivor)}`,
      );
      assert.equal(await more.isVisible(), false, 'the more button still draws');
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test(
  'a press on plain text or the empty part of the term row focuses the input where its caret was',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      await openPage(page, payload(), FIXTURE_CLOCK, { railWidth: 480 });
      const box = page.locator('.railfilter');
      await box.fill('find:alpha find:beta');
      await page.evaluate(`document.querySelector('.railfilter').setSelectionRange(2, 2)`);
      const held = () =>
        page.evaluate(`(() => {
        const input = document.querySelector('.railfilter');
        return { focused: document.activeElement === input, caret: input.selectionStart };
      })()`);
      await box.blur();
      const plain = page.locator('.railterm.plain').first();
      await plain.waitFor();
      await plain.click({ force: true });
      await page.locator('.railterms').waitFor({ state: 'detached' });
      assert.deepEqual(await held(), { focused: true, caret: 2 });
      await box.blur();
      await page.locator('.railterms').waitFor();
      const row = await page.locator('.railterms').boundingBox();
      assert.ok(row, 'the term row has no box');
      await page.mouse.click(row.x + row.width * 0.7, row.y + row.height / 2);
      await page.locator('.railterms').waitFor({ state: 'detached' });
      assert.deepEqual(await held(), { focused: true, caret: 2 });
    } finally {
      await browser.close();
    }
  },
);

test('Backspace removes a query term on macOS and leaves it elsewhere', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    // Elsewhere the Delete after Backspace removes the first term, so a Backspace that removed one leaves an empty query.
    const cases = [
      { platform: 'MacIntel', keys: ['Backspace'] },
      { platform: 'Win32', keys: ['Backspace', 'Delete'] },
      { platform: 'Linux x86_64', keys: ['Backspace', 'Delete'] },
    ];
    for (const current of cases) {
      const page = await browser.newPage();
      await page.evaluate(`Object.defineProperty(navigator, 'platform', {
        configurable: true, value: ${JSON.stringify(current.platform)}
      })`);
      await openPage(page, payload(), FIXTURE_CLOCK, { railWidth: 480 });
      const box = page.locator('.railfilter');
      await box.fill('label:one label:two');
      await box.blur();
      await page.locator('[data-control="railterm-remove:0"]').focus();
      for (const key of current.keys) {
        await page.keyboard.press(key);
      }
      await page.waitForFunction(`document.querySelector('.railfilter').value === 'label:two'`);
      assert.equal(await box.inputValue(), 'label:two', current.platform);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('the terms follow the window focus while the input stays the active element', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK);
    await page.locator('.railfilter').fill('label:one label:two');
    await page.evaluate(`(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); })()`);
    await page.locator('.railterms').waitFor();
    assert.equal(await page.evaluate(`document.activeElement === document.querySelector('.railfilter')`), true);
    await page.evaluate(`(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')); })()`);
    await page.locator('.railterms').waitFor({ state: 'detached' });
  } finally {
    await browser.close();
  }
});

test('removing a query term counts as a view choice in the panel usage metrics', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK, { usageMetrics: true, railFilter: '', railWidth: 480 });
    await page.locator('[data-control="railsearch"]').click();
    const box = page.locator('.railfilter');
    await box.fill('label:one label:two');
    await box.blur();
    await page.locator('[data-control="railterm-remove:0"]').click();
    await page.waitForFunction(`document.querySelector('.railfilter').value === 'label:two'`);
    const { counts } = await usagePosts(page);
    assert.equal(counts['view:term-removed'], 1, JSON.stringify(counts));
  } finally {
    await browser.close();
  }
});

test('a query the host assigns over typed text never counts as a committed query', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK, { usageMetrics: true, railFilter: '' });
    await page.locator('[data-control="railsearch"]').click();
    const box = page.locator('.railfilter');
    await box.pressSequentially('label:typed');
    await postToPage(page, {
      type: 'applySessionFilter',
      request: 'usage-external',
      query: 'label:external',
      deadline: FIXTURE_CLOCK + 30_000,
    });
    await page.waitForFunction(
      "window.__posted.some(message => message.type === 'sessionFilterApplied' && message.request === 'usage-external')",
    );
    await box.blur();
    assert.deepEqual((await usagePosts(page)).queries, []);
  } finally {
    await browser.close();
  }
});

test('reselecting the current sort or saved filter leaves the View menu unchanged', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK, { usageMetrics: true, railFilter: '' });
    const funnel = page.locator('[data-control="railfilters"]');
    await funnel.click();
    await page.locator('[data-control="railfilterpick:all"]').click();
    await page.locator('[data-control^="railfilter-order:"][aria-checked="true"]').click();
    await page.locator('[data-control^="railfilter-order:"][aria-checked="true"]').click();
    await funnel.click();
    await page.waitForFunction(`document.getElementById('railfilterpop').hidden`);
    const { counts } = await usagePosts(page);
    assert.equal(counts['view:menu-closed-unchanged'], 1, JSON.stringify(counts));
    assert.deepEqual(
      Object.keys(counts).filter((key) => key.startsWith('view:sort=') || key.startsWith('view:filter=')),
      [],
    );
  } finally {
    await browser.close();
  }
});

test('a page whose shell lacks the recording option posts no usage metrics', { timeout: 60_000 }, async (t) => {
  const browser = await browserOrNone();
  if (!browser) {
    t.skip('no installed browser');
    return;
  }
  try {
    const page = await browser.newPage();
    await openPage(page, payload(), FIXTURE_CLOCK, { railFilter: '' });
    await page.locator('[data-control="railfilters"]').click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(`document.getElementById('railfilterpop').hidden`);
    await page.evaluate(`window.dispatchEvent(new Event('pagehide'))`);
    assert.equal(await page.evaluate(`window.__posted.filter((m) => m.type === 'panelUsageMetrics').length`), 0);
  } finally {
    await browser.close();
  }
});

// The filter of each focused use report the page posted, in order, without repeats.
async function focusedFilters(page: Page): Promise<string[]> {
  const posted = (await page.evaluate(`window.__posted.filter((m) => m.type === 'panelUsageMetrics')`)) as {
    focus?: { filter: string; active: boolean };
  }[];
  const filters: string[] = [];
  for (const { focus } of posted) {
    if (focus?.active && filters.at(-1) !== focus.filter) filters.push(focus.filter);
  }
  return filters;
}

test(
  'restored, typed, combined and cleared filters classify the session list for focused time',
  { timeout: 60_000 },
  async (t) => {
    const browser = await browserOrNone();
    if (!browser) {
      t.skip('no installed browser');
      return;
    }
    try {
      const page = await browser.newPage();
      await openPage(page, payload(), FIXTURE_CLOCK, { usageMetrics: true, railFilter: RAIL_LENS_WORDS.active });
      // The page counts the session list as in use once the window has focus.
      await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
      await page.waitForFunction(`window.__posted.some((m) => m.type === 'panelUsageMetrics' && m.focus?.active)`);
      assert.equal((await focusedFilters(page))[0], 'active-1h', 'the restored filter');
      await page.locator('[data-control="railsearch"]').click();
      const box = page.locator('.railfilter');
      for (const [text, expected] of [
        [RAIL_LENS_WORDS.running, 'running'],
        [`${RAIL_LENS_WORDS.running} label:composer`, 'custom'],
        ['', 'all'],
      ]) {
        await box.fill(text);
        await page.waitForFunction(
          `(() => { const sent = window.__posted.filter((m) => m.type === 'panelUsageMetrics' && m.focus?.active); return sent.at(-1)?.focus.filter === ${JSON.stringify(expected)}; })()`,
        );
      }
      assert.deepEqual((await focusedFilters(page)).slice(-3), ['running', 'custom', 'all']);
    } finally {
      await browser.close();
    }
  },
);
