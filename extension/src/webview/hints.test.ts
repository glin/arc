import { afterEach, test, vi } from 'vitest';
import assert from 'node:assert';
import { createHints, HINT_BODY_DELAY_MS, HINT_DELAY_MS, type HintBody } from './hints.ts';
import { createLinkIcons } from './link-icons.ts';

// Implements the element members the hint service uses. Disconnected anchors skip placement, leaving only hint contents under test.
class FakeElement {
  className = '';
  tagName = 'DIV';
  id = '';
  hidden = false;
  isConnected = false;
  dataset: Record<string, string> = {};
  children: (FakeElement | { textContent: string })[] = [];
  style = { getPropertyValue: (): string => '', removeProperty: (): string => '' };
  private text = '';
  private attributes = new Map<string, string>();
  readonly classList = {
    add: (name: string): void => {
      if (!this.classList.contains(name)) {
        this.className = `${this.className} ${name}`.trim();
      }
    },
    remove: (name: string): void => {
      this.className = this.className
        .split(' ')
        .filter((part) => part && part !== name)
        .join(' ');
    },
    toggle: (name: string, on: boolean): void => {
      if (on) {
        this.classList.add(name);
      } else {
        this.classList.remove(name);
      }
    },
    contains: (name: string): boolean => this.className.split(' ').includes(name),
  };

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('');
  }

  set textContent(value: string) {
    this.children = [];
    this.text = value;
  }

  append(...nodes: (FakeElement | { textContent: string })[]): void {
    this.children.push(...nodes);
  }

  appendChild(node: FakeElement | { textContent: string }): void {
    this.children.push(node);
  }

  replaceChildren(...nodes: (FakeElement | { textContent: string })[]): void {
    this.text = '';
    this.children = [...nodes];
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getBoundingClientRect(): Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'> {
    return { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 };
  }

  contains(node: unknown): boolean {
    return node === this;
  }

  closest(): FakeElement | null {
    return this.dataset.hint === undefined && this.dataset.hintBody === undefined ? null : this;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function service(fileIcon: Parameters<typeof createHints>[0]['fileIcon'] = { ask() {}, draw: () => null }) {
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('Node', FakeElement);
  let observed: { callback: MutationCallback; filter: string[] } | null = null;
  const listeners = new Map<string, (event: unknown) => void>();
  const body = new FakeElement();
  const document = {
    body,
    createElement: () => new FakeElement(),
    createElementNS: () => new FakeElement(),
    createTextNode: (textContent: string) => ({ textContent }),
  } as unknown as Document;
  const hints = createHints({
    document,
    window: { innerWidth: 1000, innerHeight: 800 },
    events: {
      document(type, listener) {
        listeners.set(type, listener as (event: unknown) => void);
      },
      window() {},
    },
    observe(_target, callback, init) {
      observed = { callback, filter: init.attributeFilter ?? [] };
    },
    setDelay: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearDelay() {},
    fileIcon,
  });
  const popover = hints.element as unknown as FakeElement;
  const [title, detail, hintBody, , mark] = popover.children as FakeElement[];
  const focus = (anchor: FakeElement): void => listeners.get('focusin')!({ target: anchor });
  // Scroll a scroller that holds the node, and leave the node in its place.
  const scroll = (node: FakeElement): void => {
    const scroller = new FakeElement();
    scroller.contains = (held) => held === node;
    listeners.get('scroll')!({ target: scroller });
  };
  // Report an attribute change on a node the way the browser does: only for an attribute the service observes.
  const changed = (node: FakeElement, attribute: string): void => {
    if (observed?.filter.includes(attribute)) {
      const record = { type: 'attributes', target: node, attributeName: attribute } as unknown as MutationRecord;
      observed.callback([record], {} as MutationObserver);
    }
  };
  return { hints, popover, title, detail, hintBody, mark, focus, scroll, changed };
}

// A drawn body whose list is off the page, so the box takes the plain placement.
const bodyOf = (card: FakeElement, description = ''): HintBody =>
  ({ card, description, beside: new FakeElement() }) as unknown as HintBody;

function anchor(dataset: Record<string, string>): FakeElement {
  const node = new FakeElement();
  node.dataset = dataset;
  return node;
}

// A body anchor replaces title and detail. A subsequent plain anchor restores both without retaining the body.
test('the hint box shows a drawn body for an anchor that names one, and the plain box after it', () => {
  const { hints, popover, title, detail, hintBody, focus } = service();
  const drawn = new FakeElement();
  drawn.textContent = 'Fix login (retry)';
  hints.body('railcard', () => bodyOf(drawn));
  focus(anchor({ hintBody: 'railcard' }));
  assert.equal(popover.hidden, false);
  assert.ok(popover.classList.contains('hintcard'), popover.className);
  assert.equal(hintBody.hidden, false);
  assert.deepEqual(hintBody.children, [drawn]);
  assert.equal(hintBody.getAttribute('aria-hidden'), 'true', 'the drawn body stayed in the accessibility tree');
  assert.equal(title.hidden, true, 'the title showed beside the body');
  assert.equal(detail.hidden, true, 'the detail showed beside the body');

  focus(anchor({ hint: 'Filters', hintDetail: 'All sessions' }));
  assert.equal(popover.classList.contains('hintcard'), false, popover.className);
  assert.equal(hintBody.hidden, true);
  assert.equal(hintBody.children.length, 0, 'the plain box kept the previous body');
  assert.equal(title.hidden, false);
  assert.equal(title.textContent, 'Filters');
  assert.equal(detail.hidden, false);
});

// Redraw updates only an open body of the requested kind.
test('a redraw rebuilds an open body of its kind and nothing else', () => {
  const { hints, focus } = service();
  let draws = 0;
  hints.body('railcard', () => {
    draws += 1;
    return bodyOf(new FakeElement());
  });
  focus(anchor({ hint: 'Fix login', hintBody: 'railcard' }));
  assert.equal(draws, 1);
  hints.redraw('railcard');
  assert.equal(draws, 2, 'a redraw left the open card as it was');
  hints.redraw('other');
  assert.equal(draws, 2);
  focus(anchor({ hint: 'Filters' }));
  hints.redraw('railcard');
  assert.equal(draws, 2, 'a redraw drew a card over a plain hint');
});

// A missing subject closes the hint and removes its anchor's accessible description.
test('a body drawn for a subject that is gone closes the box', () => {
  const { hints, popover, focus } = service();
  let gone = false;
  let description = 'Cache warm, 56m left.';
  hints.body('railcard', () => (gone ? null : bodyOf(new FakeElement(), description)));
  const card = anchor({ hintBody: 'railcard' });
  focus(card);
  assert.equal(card.getAttribute('aria-describedby'), 'hintdescription');
  description = '';
  hints.redraw('railcard');
  assert.equal(card.getAttribute('aria-describedby'), null, 'a body with nothing to add linked an empty description');
  gone = true;
  hints.redraw('railcard');
  assert.equal(popover.hidden, true, 'the box stayed open over a session the rail no longer holds');
  assert.equal(card.getAttribute('aria-describedby'), null);
});

// Focus scrolls a row into view before its box opens, and that scroll event arrives after it. A control in the
// sticky list header keeps its place through every scroll, so an unchanged place cannot tell the two apart.
test('only the hover box of a focused row stays through the first scroll', () => {
  const { hints, popover, focus, scroll } = service();
  hints.body('railcard', () => bodyOf(new FakeElement()));
  const row = anchor({ hintBody: 'railcard' });
  focus(row);
  scroll(row);
  assert.equal(popover.hidden, false, 'the scroll to the focused row closed its box');
  scroll(row);
  assert.equal(popover.hidden, true, 'the next scroll left the box open');
  const filters = anchor({ hint: 'Filters' });
  focus(filters);
  assert.equal(popover.hidden, false);
  scroll(filters);
  assert.equal(popover.hidden, true, 'a sticky control kept its hint through a scroll');
});

test('the hint of a focused link stays through every scroll that leaves it in place', () => {
  const { popover, focus, scroll } = service();
  const link = anchor({ hint: 'docs/guide.md' });
  link.tagName = 'A';
  focus(link);
  scroll(link);
  assert.equal(popover.hidden, false, 'the scroll to the focused link closed its hint');
  scroll(link);
  assert.equal(popover.hidden, false, 'a second scroll that left the link in place closed its hint');
  for (const edge of ['top', 'left']) {
    const still = link.getBoundingClientRect();
    link.getBoundingClientRect = () => still;
    focus(anchor({ hint: 'Other' }));
    focus(link);
    link.getBoundingClientRect = () => ({ ...still, [edge]: 8 });
    scroll(link);
    assert.equal(popover.hidden, true, `a change of ${edge} left the hint open`);
  }
  const button = anchor({ hint: 'Filters' });
  button.tagName = 'BUTTON';
  focus(button);
  scroll(button);
  assert.equal(popover.hidden, true, 'a focused button kept its hint through a scroll');
});

// A row with nothing to add, which draws no body.
const COMPLETE = 'Complete';

// Pointer and focus events use a fake clock. Cleared delays never run. Advance runs due delays in order.
function pointerService() {
  class FakePointerEvent {
    target: unknown = null;
    relatedTarget: unknown = null;
  }
  vi.stubGlobal('PointerEvent', FakePointerEvent);
  vi.stubGlobal('Node', FakeElement);
  vi.stubGlobal('Element', FakeElement);
  const listeners = new Map<string, (event: unknown) => void>();
  let now = 0;
  const timers: { run: () => void; ms: number; due: number; cleared: boolean }[] = [];
  const hints = createHints({
    document: {
      body: new FakeElement(),
      createElement: () => new FakeElement(),
      createElementNS: () => new FakeElement(),
      createTextNode: (textContent: string) => ({ textContent }),
    } as unknown as Document,
    window: { innerWidth: 1000, innerHeight: 800 },
    events: {
      document(type, listener) {
        listeners.set(type, listener as (event: unknown) => void);
      },
      window() {},
    },
    observe() {},
    setDelay: (run, ms) => {
      timers.push({ run, ms, due: now + ms, cleared: false });
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearDelay(handle) {
      timers[(handle as unknown as number) - 1].cleared = true;
    },
    fileIcon: { ask() {}, draw: () => null },
  });
  const advance = (ms: number): void => {
    const until = now + ms;
    for (;;) {
      const next = timers.filter((timer) => !timer.cleared && timer.due <= until).sort((a, b) => a.due - b.due)[0];
      if (!next) {
        break;
      }
      now = next.due;
      next.cleared = true;
      next.run();
    }
    now = until;
  };
  const popover = hints.element as unknown as FakeElement;
  const hintBody = popover.children[2] as FakeElement;
  const drawn: string[] = [];
  hints.body('railcard', (card) => {
    drawn.push(card.dataset.hint ?? '');
    const node = new FakeElement();
    node.textContent = card.dataset.hint ?? '';
    return card.dataset.hint === COMPLETE ? null : bodyOf(node);
  });
  const pointer = (type: string, target: FakeElement, relatedTarget: FakeElement | null) =>
    listeners.get(type)!(Object.assign(new FakePointerEvent(), { target, relatedTarget }));
  const focus = (target: FakeElement): void => listeners.get('focusin')!({ target });
  const row = (dataset: Record<string, string>): FakeElement => {
    const node = anchor(dataset);
    node.isConnected = true;
    return node;
  };
  return { hints, popover, hintBody, timers, advance, pointer, focus, row, drawn };
}

// A pointer that crosses the list opens nothing until it rests. An open card then moves with the pointer.
test('a pointer sweeping down rows opens no card until it rests, and an open card follows it at once', () => {
  const { popover, hintBody, advance, pointer, row, drawn } = pointerService();
  const rows = Array.from({ length: 40 }, (_, index) => row({ hint: `Session ${index}`, hintBody: 'railcard' }));
  pointer('pointerover', rows[0], null);
  const sweep = (from: number, to: number) => {
    pointer('pointerout', rows[from], rows[to]);
    pointer('pointerover', rows[to], rows[from]);
  };
  for (let index = 1; index < 20; index += 1) {
    advance(20);
    sweep(index - 1, index);
    assert.equal(popover.hidden, true, `a card opened over the rows at Session ${index}`);
  }
  advance(HINT_BODY_DELAY_MS);
  assert.deepEqual(drawn, ['Session 19'], 'the sweep drew a card for a row it only crossed');
  sweep(19, 20);
  assert.equal(popover.hidden, false);
  assert.equal(hintBody.textContent, 'Session 20', 'the open card did not follow the pointer to the next row');
});

test('a row with nothing to add closes the open card, and the row after it waits its delay', () => {
  const { popover, hintBody, advance, pointer, focus, row } = pointerService();
  const complete = row({ hint: COMPLETE, hintBody: 'railcard' });
  const next = row({ hint: 'Ship the rail', hintBody: 'railcard' });
  focus(row({ hint: 'Fix login', hintBody: 'railcard' }));
  pointer('pointerover', complete, null);
  assert.equal(popover.hidden, true, 'the card stayed open over a row that has none');
  pointer('pointerover', next, complete);
  advance(HINT_BODY_DELAY_MS - 1);
  assert.equal(popover.hidden, true, 'a closed card opened again before the pointer rested');
  advance(1);
  assert.equal(hintBody.textContent, 'Ship the rail');
});

// A row's own controls show plain hints. Leaving one for the next row must not open a card at once.
test('an open plain hint does not open a card before its delay', () => {
  const { popover, advance, pointer, focus, row } = pointerService();
  focus(row({ hint: 'Archive' }));
  pointer('pointerover', row({ hint: 'Fix login', hintBody: 'railcard' }), null);
  assert.equal(popover.hidden, true);
  advance(HINT_BODY_DELAY_MS);
  assert.equal(popover.hidden, false);
});

// Session list updates during a hover delay preserve the pending pointer target.
test('a rail update during the wait still opens the card the pointer rests on', () => {
  const { hints, popover, hintBody, advance, pointer, row, drawn } = pointerService();
  pointer('pointerover', row({ hint: 'Ship the rail', hintBody: 'railcard' }), null);
  advance(HINT_BODY_DELAY_MS / 2);
  hints.redraw('railcard');
  assert.equal(popover.hidden, true, 'the rail update opened the card before the pointer rested');
  advance(HINT_BODY_DELAY_MS / 2);
  assert.equal(hintBody.textContent, 'Ship the rail', 'the rail update cancelled the card the pointer rests on');
  assert.deepEqual(drawn, ['Ship the rail']);
});

test('a session list row box waits half a second, and a plain hint waits less', () => {
  const { timers, pointer, row } = pointerService();
  pointer('pointerover', row({ hint: 'Fix login', hintBody: 'railcard' }), null);
  assert.equal(timers.at(-1)?.ms, 500, `a rail card waited ${timers.at(-1)?.ms} ms`);
  pointer('pointerover', row({ hint: 'Filters' }), null);
  assert.equal(timers.at(-1)?.ms, HINT_DELAY_MS, `a plain hint waited ${timers.at(-1)?.ms} ms`);
  assert.ok(HINT_BODY_DELAY_MS > HINT_DELAY_MS);
});

// Draw a title's parts in order: text as itself, a wbr element as a bar, and a key span in brackets.
const titleParts = (title: FakeElement): string =>
  title.children
    .map((child) =>
      child instanceof FakeElement
        ? child.className === 'hintkey'
          ? `[${child.textContent}]`
          : '|'
        : child.textContent,
    )
    .join('');

// A session name is the reader's text. It keeps its parenthesis and breaks after a path separator inside a word.
test('a name hint keeps its parenthesis and breaks a path after its separators', () => {
  const { popover, title, focus } = service();
  focus(anchor({ hint: 'C:/work/arc\\plans/x.md /review it now (urgent)', hintKind: 'name' }));
  assert.ok(popover.classList.contains('hintprose'), popover.className);
  assert.equal(titleParts(title), 'C:/|work/|arc\\|plans/|x.md /review it now (urgent)');

  focus(anchor({ hint: 'Fix the build (urgent)', hintKind: 'name' }));
  assert.equal(titleParts(title), 'Fix the build (urgent)', 'the name lost its parenthesis to a key');

  // A control hint keeps the bold title, the key split, and no path breaks.
  focus(anchor({ hint: 'Open a/b (Ctrl+O)' }));
  assert.equal(popover.classList.contains('hintprose'), false, popover.className);
  assert.equal(titleParts(title), 'Open a/b[ (Ctrl+O)]');
});

// A press that pins an anchor's own figure popover leaves no hint over it.
test('an anchor whose figure popover is pinned shows no hint', () => {
  const { popover, focus } = service();
  const pinned = anchor({ hint: 'Session name', hintKind: 'name' });
  pinned.classList.add('has-detail');
  pinned.setAttribute('aria-pressed', 'true');
  focus(pinned);
  assert.equal(popover.hidden, true);
  pinned.setAttribute('aria-pressed', 'false');
  focus(pinned);
  assert.equal(popover.hidden, false);
});

// An open hint redraws when its anchor changes kind, with no new focus or hover.
test('an open hint follows its anchor between the name and control kinds', () => {
  const { popover, title, focus, changed } = service();
  const node = anchor({ hint: 'Open a/b (Ctrl+O)' });
  focus(node);
  node.isConnected = true;
  assert.equal(titleParts(title), 'Open a/b[ (Ctrl+O)]');

  node.dataset.hintKind = 'name';
  changed(node, 'data-hint-kind');
  assert.ok(popover.classList.contains('hintprose'), 'the hint kept the control title after its anchor became a name');
  assert.equal(titleParts(title), 'Open a/|b (Ctrl+O)', 'the name kept the key split or lost its path break');

  delete node.dataset.hintKind;
  changed(node, 'data-hint-kind');
  assert.equal(
    popover.classList.contains('hintprose'),
    false,
    'the prose class stayed after the anchor became a control',
  );
  assert.equal(titleParts(title), 'Open a/b[ (Ctrl+O)]', 'the control title kept the path break or lost its key');
});

test('a web address hint marks the host between two muted parts and draws the globe', () => {
  const { popover, title, mark, focus } = service();
  focus(anchor({ hint: 'https://github.com@evil.example/a/b', hintKind: 'address' }));
  assert.deepEqual(
    title.children.map((child) => (child as FakeElement).className),
    ['hintrest', undefined, 'hintrest'],
  );
  assert.equal(title.textContent, 'https://github.com@evil.example/a/b');
  assert.equal(title.children[1].textContent, 'evil.example');
  assert.ok(popover.classList.contains('hintprose') && popover.classList.contains('hintlink'), popover.className);
  assert.equal(mark.children.length, 1);
  assert.equal(mark.getAttribute('aria-hidden'), 'true');

  // Long user information gives way to the host. A wide letter counts by its escape, so few of them fit.
  for (const [info, shown] of [
    ['a'.repeat(32), 'a'.repeat(32)],
    [`github.com%2F${'a'.repeat(2000)}`, `github.com%2F${'a'.repeat(11)}\u2026`],
    ['\ufdfd'.repeat(3), '\ufdfd'.repeat(3)],
    ['\ufdfd'.repeat(40), '%EF%B7%BD%EF%B7%BD%EF%B7\u2026'],
    [`\ud800${'a'.repeat(40)}`, `\ud800${'a'.repeat(23)}\u2026`],
  ]) {
    const node = anchor({
      hint: `https://${info}@evil.example/a`,
      hintKind: 'address',
      hintDescription: `https://${info}@evil.example/a`,
    });
    focus(node);
    assert.equal(title.textContent, `https://${shown}@evil.example/a`);
    assert.equal(title.children[1].textContent, 'evil.example');
    assert.equal(popover.children[3].textContent, `https://${info}@evil.example/a`);
  }

  focus(anchor({ hint: 'Open a/b (Ctrl+O)' }));
  assert.equal(popover.classList.contains('hintlink'), false, 'a control hint kept the link columns');
  assert.equal(mark.children.length, 0, 'a control hint kept the globe');
});

// The page asks for one icon a path. An answer redraws the open box in the column that the badge took.
test('a file link asks once for its icon, takes a late answer in place, and asks again after a theme change', () => {
  vi.stubGlobal('getComputedStyle', () => ({ gridTemplateColumns: '18px 200px' }));
  const asked: string[] = [];
  const icons = createLinkIcons((path) => asked.push(path));
  const { hints, popover, mark, focus } = service({
    ask: icons.ask,
    draw(path) {
      const icon = icons.icon(path);
      return icon && (Object.assign(new FakeElement(), { id: icon.image ?? icon.label }) as unknown as Element);
    },
  });
  const drawn = (): string[] => mark.children.map((child) => (child as FakeElement).id);
  const columns = (): unknown => (popover.style as Record<string, unknown>).gridTemplateColumns;
  const link = (file: string): FakeElement => anchor({ hint: file, hintKind: 'name', hintFile: file });
  const answer = (file: string, image: string): void => {
    if (icons.answer(file, { image })) hints.redrawFile(file);
  };

  const source = link('src/a.ts');
  focus(source);
  assert.deepEqual(asked, ['src/a.ts']);
  assert.deepEqual(drawn(), ['TS'], 'the box has no badge while it waits');
  const fresh = columns();
  answer('src/a.ts', 'theme.svg');
  assert.deepEqual(drawn(), ['theme.svg'], 'a late answer never reached the open box');
  hints.hide();
  focus(source);
  assert.deepEqual(asked, ['src/a.ts'], 'the page asked twice for one path');
  assert.deepEqual(drawn(), ['theme.svg']);
  assert.equal(columns(), fresh, 'a fresh box kept the column of an earlier one');

  // A box that opened without an icon keeps its text in place until it opens again.
  const script = link('.githooks/pre-commit');
  focus(script);
  assert.deepEqual(drawn(), []);
  assert.equal(popover.classList.contains('hintlink'), false);
  answer('.githooks/pre-commit', 'script.svg');
  assert.deepEqual(drawn(), []);
  hints.hide();
  focus(script);
  assert.deepEqual(drawn(), ['script.svg']);

  hints.hideFile();
  assert.equal(popover.hidden, true, 'the box kept an icon of the earlier theme');
  for (const kind of ['control', 'address']) {
    focus(anchor({ hint: 'https://example.com/a', hintKind: kind }));
    hints.hideFile();
    assert.equal(popover.hidden, false, `a theme change closed the hint of kind ${kind}`);
  }
  hints.hide();
  icons.forget();
  assert.equal(icons.answer('src/a.ts', { image: 'old.svg' }), false, 'an answer outlived its theme');
  focus(source);
  assert.deepEqual(asked, ['src/a.ts', '.githooks/pre-commit', 'src/a.ts']);
  assert.deepEqual(drawn(), ['TS']);
});
