import assert from 'node:assert';
import { Fragment, h, render } from 'preact';
import { act } from 'preact/test-utils';
import { test, vi } from 'vitest';
import {
  CARD_LAYOUTS,
  cardBodyColumns,
  DEFAULT_TIMELINE_LAYOUT,
  PROMPT_POSITIONS,
  RESPONSE_TEXTS,
  type CardLayout,
  type ResponseTexts,
} from '../view/timeline-layout.ts';
import { CARD_GLYPHS, groupCommitRows } from '../view/card-presentation.ts';
import { CARD_ACTIONS } from '../view/card-words.ts';
import {
  cardPrint,
  commandPieces,
  createCardRenderer,
  recordSectionLabel,
  recordSections,
  shownTurnsDetail,
  type CardHost,
} from './card.ts';
import { CHEVRONS, foldMark } from './icons.ts';
import { LiveCard } from './queue-live.ts';
import { RailRow, type RailRowProps } from './rail.ts';
import type { ComposerLive } from './protocol.ts';
import { syncShownLines } from './timeline-renderer.ts';
import {
  AgentRow,
  agentFigureRecord,
  agentLineQuote,
  cappedRows,
  CommitGroups,
  commitLineQuote,
  CommitRow,
  commitRowTitle,
  DetailRowList,
  detailRowsFor,
  FileRow,
  rowsMoreAccessibleName,
  rowsMoreButton,
  rowsMoreLabel,
  RECORD_ROWS_CAP,
  renderDetailRows,
  type AgentRowView,
  type CommitRowView,
  type DetailRows,
  type FileRowView,
} from './card-rows.ts';
import type { CardView, RailCardView } from './payload-contracts.ts';
import { DiffPair, labelledDiff, StaticStatChip } from './stat-chip.ts';
import { walkOutOf } from './stat-detail.ts';
import type { StatDetailList, StatDetailRenderer } from './stat-detail.ts';
import { commitRecordCards, LONGEST_MAKER, type CommitRecordCase } from '../turnfixtures.ts';
import { RepositoryCommits } from '../gitcommits.ts';
import { recordCommits } from '../transcript.ts';
import { turn } from '../turnfixtures.ts';
import { renderedCard } from '../panelfixture.ts';
import { commitCard, dispatchedAgentCard, toCard, withLiveActivity } from '../turncard.ts';

// Click events used by the file's minimal DOM implementation.
interface FakeClickEvent {
  type: string;
  stopPropagation(): void;
  preventDefault(): void;
  ctrlKey: boolean;
  metaKey: boolean;
}

class FakeNode {
  parentNode: FakeElement | null = null;
  constructor(public readonly nodeType: number) {}
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.children;
    if (!siblings) {
      return null;
    }
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
}

class FakeText extends FakeNode {
  constructor(public data: string) {
    super(3);
  }
}

class FakeElement extends FakeNode {
  readonly children: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  // Preact detects this property and registers lowercase `click` listeners.
  readonly onclick: null = null;
  private readonly listeners = new Map<string, Set<(event: FakeClickEvent) => void>>();

  constructor(
    public readonly tagName: string,
    private readonly doc: FakeDocument,
  ) {
    super(1);
  }

  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  // The title property reflects its attribute, as in the browser, so a property write is visible to attribute reads.
  get title(): string {
    return this.attributes.get('title') ?? '';
  }

  set title(value: string) {
    this.attributes.set('title', value);
  }

  // Data attributes under their camel-case names, as the browser exposes them.
  get dataset(): Record<string, string | undefined> {
    const key = (name: string) => `data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
    return new Proxy<Record<string, string | undefined>>(
      {},
      {
        get: (_target, name) => (typeof name === 'string' ? this.attributes.get(key(name)) : undefined),
        set: (_target, name, value) => {
          this.attributes.set(key(String(name)), String(value));
          return true;
        },
      },
    );
  }

  readonly classList = {
    contains: (name: string): boolean => (this.attributes.get('class') ?? '').split(' ').includes(name),
    toggle: (name: string, on: boolean): void => {
      const names = (this.attributes.get('class') ?? '').split(' ').filter((part) => part && part !== name);
      this.attributes.set('class', (on ? [...names, name] : names).join(' '));
    },
  };

  // Answers the selector forms the card renderer uses: a tag, classes and attribute names in one
  // compound, joined by descendant spaces or child arrows, in a comma list.
  matches(selector: string): boolean {
    return selector.split(',').some((one) => {
      const parts = one
        .trim()
        .split(/\s*(>)\s*|\s+/)
        .filter(Boolean);
      const compound = (node: FakeElement, part: string): boolean => {
        const [, tag, classes, attributes] = /^([\w-]*)((?:\.[\w-]+)*)((?:\[[\w-]+\])*)$/.exec(part) ?? [];
        if (tag === undefined) throw new Error(`the fake DOM cannot read the selector ${part}`);
        return (
          (!tag || node.tagName === tag) &&
          classes.split('.').every((name) => !name || node.classList.contains(name)) &&
          [...attributes.matchAll(/\[([\w-]+)\]/g)].every(([, name]) => node.attributes.has(name))
        );
      };
      const from = (node: FakeElement | null, at: number): boolean => {
        if (!node || !compound(node, parts[at])) return false;
        if (at === 0) return true;
        if (parts[at - 1] === '>') return from(node.parentNode, at - 2);
        for (let up = node.parentNode; up; up = up.parentNode) if (from(up, at - 1)) return true;
        return false;
      };
      return from(this, parts.length - 1);
    });
  }

  closest(selector: string): FakeElement | null {
    return this.matches(selector) ? this : (this.parentNode?.closest(selector) ?? null);
  }

  querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (!(child instanceof FakeElement)) continue;
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: string, listener: (event: FakeClickEvent) => void): void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)?.add(listener);
  }

  removeEventListener(type: string, listener: (event: FakeClickEvent) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  appendChild(child: FakeNode): FakeNode {
    return this.insertBefore(child, null);
  }

  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    const at = ref ? this.children.indexOf(ref) : -1;
    if (ref && at >= 0) {
      this.children.splice(at, 0, child);
    } else {
      this.children.push(child);
    }
    child.parentNode = this;
    return child;
  }

  removeChild(child: FakeNode): FakeNode {
    const at = this.children.indexOf(child);
    if (at >= 0) {
      this.children.splice(at, 1);
    }
    child.parentNode = null;
    // Removing a focused node or its ancestor clears focus, including when Preact removes a wrapper.
    if (child instanceof FakeElement && child.containsFocused(this.doc.activeElement)) {
      this.doc.activeElement = null;
    }
    return child;
  }

  focus(): void {
    this.doc.activeElement = this;
  }

  // Call registered click listeners with this element as their receiver.
  press(): void {
    const event: FakeClickEvent = {
      type: 'click',
      stopPropagation() {},
      preventDefault() {},
      ctrlKey: false,
      metaKey: false,
    };
    for (const listener of this.listeners.get('click') ?? []) {
      listener.call(this as unknown as EventTarget, event);
    }
  }

  find(dataControl: string): FakeElement | null {
    if (this.attributes.get('data-control') === dataControl) {
      return this;
    }
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        const found = child.find(dataControl);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  findById(id: string): FakeElement | null {
    if (this.attributes.get('id') === id) {
      return this;
    }
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        const found = child.findById(id);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  countButtons(): number {
    let count = this.tagName === 'button' ? 1 : 0;
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        count += child.countButtons();
      }
    }
    return count;
  }

  // Check whether this subtree contains the focused node.
  containsFocused(node: FakeElement | null): boolean {
    if (!node) {
      return false;
    }
    if (node === (this as unknown as FakeElement)) {
      return true;
    }
    return this.children.some((child) => child instanceof FakeElement && child.containsFocused(node));
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  createElement(tag: string): FakeElement {
    const node = new FakeElement(tag, this);
    // The card reads the text of parsed HTML from a template.
    if (tag === 'template') {
      const content = { textContent: '' };
      const innerHTML = { set: (html: string) => (content.textContent = html.replace(/<[^>]*>/g, '')) };
      Object.defineProperties(node, { content: { value: content }, innerHTML });
    }
    return node;
  }
  createElementNS(_namespace: string, tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createTextNode(data: string): FakeText {
    return new FakeText(data);
  }
}

// Set the global document for Preact during `run`, then restore its previous value.
async function withFakeDocument<T>(run: (doc: FakeDocument) => T | Promise<T>): Promise<T> {
  const doc = new FakeDocument();
  const globals = globalThis as { document?: Document };
  const previous = globals.document;
  globals.document = doc as unknown as Document;
  try {
    return await run(doc);
  } finally {
    globals.document = previous;
  }
}

// Collect all descendant text, including visually hidden text used in accessible names.
function fakeText(node: FakeNode): string {
  if (node instanceof FakeText) {
    return node.data;
  }
  if (node instanceof FakeElement) {
    return node.children.map(fakeText).join('');
  }
  return '';
}

// The first mounted fake element under `node`, including `node` itself, that carries `cls`
// among its space-separated classes.
function findByClass(node: FakeNode, cls: string): FakeElement | null {
  if (!(node instanceof FakeElement)) {
    return null;
  }
  if ((node.attributes.get('class') ?? '').split(' ').includes(cls)) {
    return node;
  }
  for (const child of node.children) {
    const found = findByClass(child, cls);
    if (found) {
      return found;
    }
  }
  return null;
}

function fileRowFixture(index: number): FileRowView {
  return {
    name: `f${index}.ts`,
    label: `f${index}.ts`,
    icon: { label: 'f' },
    path: `src/f${index}.ts`,
    shownPath: `src/f${index}.ts`,
    added: 0,
    removed: 0,
    isNew: false,
  };
}

test('record headings use singular accessible labels for one file or subagent', () => {
  assert.equal(recordSectionLabel('Files', 1, true), 'Files, 1 file, Collapse Files');
  assert.equal(recordSectionLabel('Subagents', 1, false), 'Subagents, 1 subagent, Expand Subagents');
  assert.equal(recordSectionLabel('Files', 2, true), 'Files, 2 files, Collapse Files');
  assert.equal(recordSectionLabel('Subagents', 3, false), 'Subagents, 3 subagents, Expand Subagents');
});

// Dispatched is a participle and keeps the same count word for one session and several.
test('a Dispatched heading speaks `dispatched` for one session and for several', () => {
  assert.equal(recordSectionLabel('Dispatched', 1, true), 'Dispatched, 1 dispatched, Collapse Dispatched');
  assert.equal(recordSectionLabel('Dispatched', 2, false), 'Dispatched, 2 dispatched, Expand Dispatched');
});

test('the Commits heading speaks a figure that already carries its own words as it stands, and gives a bare figure the same unit its peers get', () => {
  // Figures with words retain them. Bare counts receive the title's singular or plural unit.
  assert.equal(recordSectionLabel('Commits', '12 · 3 merged', true), 'Commits, 12 · 3 merged, Collapse Commits');
  assert.equal(recordSectionLabel('Commits', '1 merged', false), 'Commits, 1 merged, Expand Commits');
  assert.equal(recordSectionLabel('Commits', '12', true), 'Commits, 12 commits, Collapse Commits');
  assert.equal(recordSectionLabel('Commits', '1', false), 'Commits, 1 commit, Expand Commits');
});

test('the Commits heading collapses like its Files and Subagents peers', () => {
  const card = {
    key: 'card-commits-collapse',
    commits: [{ kind: 'commit', key: 'commit:a1b2c3d', sha: 'a1b2c3d', subject: 'Write the change', branch: null }],
  } as CardView;
  const sections = recordSections(card, { post: () => {} } as never) as Array<{
    props: { title: string; count: unknown; section: string };
  }>;
  const commits = sections.find((section) => section.props.title === 'Commits');
  assert.ok(commits, 'no Commits section was drawn');
  assert.equal(commits?.props.section, 'commits', 'the Commits heading carries no collapse control');
  assert.equal(commits?.props.count, '1', 'the Commits heading changed its visible figure');
});

test('a press on the Commits collapse button hides its rows, and a second press reopens them', async () => {
  const card = {
    key: 'card-commits-press',
    commits: [
      {
        kind: 'commit',
        key: 'commit:a1b2c3d',
        sha: 'a1b2c3d',
        subject: 'Write the change',
        repository: null,
        branch: null,
        headKind: null,
        madeBySession: null,
        dir: 'c:/repo',
        where: null,
        detail: 'Write the change',
        added: 1,
        removed: 0,
        at: 0,
        absolute: '2:26 PM',
      },
    ],
  } as unknown as CardView;
  await withFakeDocument(async (doc) => {
    const container = doc.createElement('div');
    render(h(Fragment, {}, recordSections(card, { post: () => {} } as never)), container as unknown as Element);
    const toggle = container.find(`record:commits:${card.key}`);
    assert.ok(toggle, 'the Commits heading drew no collapse control');
    assert.equal(toggle?.tagName, 'button', 'the Commits collapse control is not a real button');
    const controlsId = toggle?.attributes.get('aria-controls');
    assert.ok(controlsId, 'the Commits toggle carried no aria-controls');
    const rowsHost = container.findById(controlsId);
    assert.ok(rowsHost, "the toggle's aria-controls named no element in the drawn tree");
    const rowShown = () => rowsHost?.attributes.get('hidden') === undefined;
    assert.equal(toggle?.attributes.get('aria-expanded'), 'true');
    assert.equal(rowShown(), true, 'the Commits rows started hidden');
    await act(() => toggle?.press());
    assert.equal(toggle?.attributes.get('aria-expanded'), 'false');
    assert.equal(rowShown(), false, 'a press on the Commits toggle did not hide its rows');
    await act(() => toggle?.press());
    assert.equal(toggle?.attributes.get('aria-expanded'), 'true');
    assert.equal(rowShown(), true, 'a second press on the Commits toggle did not reopen its rows');
  });
});

test('the Commits heading keeps its branch fact and the merged word readable outside the collapse button', async () => {
  // One branch's rows include its merge arrival. The branch fact stays beside the collapse button.
  const rows = [
    {
      kind: 'commit',
      key: 'commit:1234567',
      sha: '1234567',
      subject: 'Write it',
      repository: null,
      branch: 'topic',
      headKind: 'branch',
      madeBySession: null,
      dir: 'c:/repo',
      where: null,
      detail: 'Write it',
      added: 1,
      removed: 0,
      at: 1,
      absolute: '2:26 PM',
    },
    {
      kind: 'landing',
      key: 'landing:1',
      sha: '89abcde',
      subject: 'Merge topic',
      repository: null,
      branch: 'main',
      headKind: 'branch',
      madeBySession: null,
      dir: 'c:/repo',
      where: null,
      detail: 'Merge topic',
      added: null,
      removed: null,
      at: 2,
      absolute: '2:30 PM',
      mergedBranch: 'topic',
      landingTarget: 'main',
    },
  ] as CommitRowView[];
  const card = { key: 'card-commits-fact', commits: rows } as CardView;
  await withFakeDocument((doc) => {
    const container = doc.createElement('div');
    render(h(Fragment, {}, recordSections(card, { post: () => {} } as never)), container as unknown as Element);
    const button = container.find(`record:commits:${card.key}`);
    assert.ok(button, 'the Commits heading drew no collapse button');
    assert.equal(
      button?.attributes.get('aria-label'),
      'Commits, 1 · 1 merged, Collapse Commits',
      "the button's own accessible name should stay the short collapse label",
    );
    const fact = findByClass(container, 'commitheadfact');
    assert.ok(fact, 'the heading drew no branch fact beside the button');
    assert.equal(
      button ? findByClass(button, 'commitheadfact') : null,
      null,
      'the branch fact drew inside the collapse button, not beside it',
    );
    const hiddenWords = findByClass(fact, 'sr-only');
    assert.ok(hiddenWords, 'the merged word carried no hidden words');
    assert.equal(fakeText(hiddenWords), ' into main at 2:30 PM, as 89abcde');
    // Hidden arrival text remains in the fact beside the button's shorter accessible name.
    assert.equal(fakeText(fact), '· on topic\u00a0· merged into main at 2:30 PM, as 89abcde');
  });
});

test('an open card puts agent work and commits before files', () => {
  const card = recordCard('');
  card.files = [fileRowFixture(0)];
  const titles = () => {
    const sections = recordSections(card, { post: () => {} } as never) as Array<{ props: { title: string } }>;
    return sections.map((section) => section.props.title);
  };
  assert.deepEqual(titles(), ['Subagents', 'Commits', 'Files']);
  card.dispatched = card.agents;
  assert.deepEqual(titles(), ['Subagents', 'Dispatched', 'Commits', 'Files']);
});

test('the Files section cap hides rows past its count and gives every row back once expanded', () => {
  const files = Array.from({ length: RECORD_ROWS_CAP + 5 }, (_, index) => ({ path: `src/f${index}.ts` }));
  const collapsed = cappedRows(files, RECORD_ROWS_CAP, false);
  assert.deepEqual(collapsed.shown, files.slice(0, RECORD_ROWS_CAP));
  assert.equal(collapsed.capped, true);
  assert.equal(collapsed.hiddenCount, 5);
  // Expanded lists retain the collapsed list's cap status and hidden count.
  assert.deepEqual(cappedRows(files, RECORD_ROWS_CAP, true), { shown: files, capped: true, hiddenCount: 5 });
  const underCap = files.slice(0, 3);
  assert.deepEqual(cappedRows(underCap, RECORD_ROWS_CAP, false), {
    shown: underCap,
    capped: false,
    hiddenCount: 0,
  });
  assert.deepEqual(cappedRows(files, undefined, false), { shown: files, capped: false, hiddenCount: 0 });
  // Uncapped and short lists return the original array.
  assert.equal(cappedRows(files, undefined, false).shown, files);
  assert.equal(cappedRows(underCap, RECORD_ROWS_CAP, false).shown, underCap);
});

test('the Files section cap sits exactly at the boundary: cap rows draw uncapped, cap + 1 draws one hidden', () => {
  const atCap = Array.from({ length: RECORD_ROWS_CAP }, (_, index) => ({ path: `src/f${index}.ts` }));
  const atCapResult = cappedRows(atCap, RECORD_ROWS_CAP, false);
  assert.deepEqual(atCapResult, { shown: atCap, capped: false, hiddenCount: 0 });
  const overByOne = [...atCap, { path: 'src/one-more.ts' }];
  const overResult = cappedRows(overByOne, RECORD_ROWS_CAP, false);
  assert.deepEqual(overResult.shown, atCap);
  assert.equal(overResult.capped, true);
  assert.equal(overResult.hiddenCount, 1);
});

test('the Files section cap stays at or under the fifty-row ceiling', () => {
  assert.ok(RECORD_ROWS_CAP <= 50, "the Files section cap must not exceed the owner's fifty-row bound");
});

test('the Files section button names the hidden count, in singular and plural, and swaps to fewer once expanded', () => {
  assert.equal(rowsMoreLabel(1, false, 'file'), 'Show 1 more file');
  assert.equal(rowsMoreLabel(37, false, 'file'), 'Show 37 more files');
  assert.equal(rowsMoreLabel(37, true, 'file'), 'Show fewer files');
});

test('the Files section button vnode carries the shared expander class, a toggle label, aria-expanded, and aria-controls', () => {
  const collapsedButton = rowsMoreButton('k', 5, false, false, 5, () => {}, 'rows-k', 'files') as {
    key: unknown;
    props: { class: string; children: string; [key: string]: unknown };
  };
  assert.equal(collapsedButton.props.class, 'more');
  assert.equal(collapsedButton.props['aria-expanded'], 'false');
  assert.equal(collapsedButton.props['aria-controls'], 'rows-k');
  assert.equal(collapsedButton.props.children, rowsMoreLabel(5, false, 'file'));
  const expandedButton = rowsMoreButton('k', 5, true, true, 0, () => {}, 'rows-k', 'files') as {
    key: unknown;
    props: { class: string; children: string; [key: string]: unknown };
  };
  assert.equal(expandedButton.props['aria-expanded'], 'true');
  assert.equal(expandedButton.props.children, rowsMoreLabel(5, true, 'file'));
});

test('the Files section button reports aria-expanded from how much of the list is on screen, not from whether the label says fewer', () => {
  // A partly revealed list reports expansion before its label offers to collapse.
  const midBatch = rowsMoreButton('k', 20, false, true, 2_460, () => {}, 'rows-k', 'files') as {
    props: { [key: string]: unknown };
  };
  assert.equal(midBatch.props['aria-expanded'], 'true');
  assert.equal(midBatch.props.children, rowsMoreLabel(20, false, 'file'));
  const firstBatch = rowsMoreButton('k', 20, false, false, 2_480, () => {}, 'rows-k', 'files') as {
    props: { [key: string]: unknown };
  };
  assert.equal(firstBatch.props['aria-expanded'], 'false');
});

test('the Files section button carries a stable key, so it never moves when its keyed siblings do', () => {
  const button = rowsMoreButton('k', 5, false, false, 5, () => {}, 'rows-k', 'files') as { key: unknown };
  assert.equal(button.key, 'more');
});

test("the Files section button's accessible name adds the count still hidden, and drops it once nothing is", () => {
  assert.equal(rowsMoreAccessibleName('Show 20 more files', 2_480, 'file'), 'Show 20 more files, 2480 files hidden');
  assert.equal(rowsMoreAccessibleName('Show 1 more file', 1, 'file'), 'Show 1 more file, 1 file hidden');
  assert.equal(rowsMoreAccessibleName('Show fewer files', 0, 'file'), 'Show fewer files');
  const collapsedButton = rowsMoreButton('k', 20, false, false, 2_480, () => {}, 'rows-k', 'files') as {
    props: { [key: string]: unknown };
  };
  assert.equal(collapsedButton.props['aria-label'], 'Show 20 more files, 2480 files hidden');
  const expandedButton = rowsMoreButton('k', 20, true, true, 0, () => {}, 'rows-k', 'files') as {
    props: { [key: string]: unknown };
  };
  assert.equal(expandedButton.props['aria-label'], undefined, 'a fully revealed list should add no hidden count');
});

test("the Files section button's aria-controls is stable for one card, unique across two, and resolves to the rows element even with an id-unsafe card key", async () => {
  await withFakeDocument(async (doc) => {
    const files = Array.from({ length: RECORD_ROWS_CAP + 3 }, (_, index) => fileRowFixture(index));
    const first: DetailRows = { kind: 'files', key: 'a b:c', files, turnDiff: false };
    const second: DetailRows = { kind: 'files', key: 'card-b', files, turnDiff: false };
    const firstContainer = doc.createElement('div');
    const secondContainer = doc.createElement('div');
    render(
      h(DetailRowList, { rows: first, post: () => {}, cap: RECORD_ROWS_CAP }),
      firstContainer as unknown as Element,
    );
    render(
      h(DetailRowList, { rows: second, post: () => {}, cap: RECORD_ROWS_CAP }),
      secondContainer as unknown as Element,
    );
    const firstToggle = firstContainer.find(`files-more:${first.key}`);
    const secondToggle = secondContainer.find(`files-more:${second.key}`);
    assert.ok(firstToggle, 'the toggle was not drawn for the id-unsafe card key');
    assert.ok(secondToggle, 'the toggle was not drawn for the second card');
    const firstControls = firstToggle?.attributes.get('aria-controls');
    const secondControls = secondToggle?.attributes.get('aria-controls');
    assert.ok(firstControls, 'the first toggle carried no aria-controls');
    assert.ok(secondControls, 'the second toggle carried no aria-controls');
    assert.notEqual(firstControls, secondControls, 'two cards drew the same aria-controls id');
    assert.equal(firstContainer.findById(firstControls)?.countButtons(), RECORD_ROWS_CAP);
    assert.equal(secondContainer.findById(secondControls)?.countButtons(), RECORD_ROWS_CAP);
  });
});

test('Commits reveals one batch across repositories and branches without counting headings as rows', async () => {
  await withFakeDocument(async (doc) => {
    const sample = recordCard('4:06 PM').commits![0];
    const commits = Array.from({ length: 40 }, (_, index) => ({
      ...sample,
      key: 'commit:' + index,
      sha: String(index).padStart(7, '0'),
      at: index,
      branch: index < 18 ? 'main' : 'topic',
    }));
    const other = { key: 'other', name: 'other', own: false };
    const landing: CommitRowView = {
      ...sample,
      kind: 'landing',
      key: 'landing:1',
      at: 41,
      madeBy: undefined,
      madeBySession: null,
      landingTarget: 'main',
      mergedBranch: 'topic',
    };
    const standalone = { ...landing, key: 'landing:2', at: 0, repository: other };
    const card = headCard({
      commits: [standalone, ...commits.slice().reverse(), landing],
      files: Array.from({ length: 22 }, (_, i) => fileRowFixture(i)),
    });
    const post = () => {};
    const host = doc.createElement('div');
    const draw = (card: CardView, readOnly = false) =>
      act(() => render(h(Fragment, {}, recordSections(card, { post, readOnly } as never)), host as unknown as Element));
    await draw(card);
    const toggle = host.find(`commits-more:${card.key}`)!;
    const rows = host.findById(toggle.getAttribute('aria-controls')!)!;
    const keys = () => rows.querySelectorAll('.commitrow').map((row) => row.getAttribute('data-record'));
    assert.deepEqual(
      keys(),
      commits.slice(0, 20).map((row) => row.key),
    );
    assert.equal(rows.querySelectorAll('.commitgrouphead').length, 2);
    assert.match(fakeText(rows), /topic.*merged/);
    assert.match(fakeText(host.find(`record:commits:${card.key}`)!), /40\s· 2 merged/);
    assert.equal(toggle.getAttribute('aria-label'), 'Show 20 more rows, 21 rows hidden');
    toggle.focus();
    await act(() => toggle.press());
    assert.deepEqual(
      keys(),
      commits.map((row) => row.key),
    );
    assert.equal(rows.querySelectorAll('.commitgrouphead').length, 2);
    assert.equal(fakeText(toggle), 'Show 1 more row');
    await act(() => toggle.press());
    assert.deepEqual(
      keys(),
      [...commits, standalone].map((row) => row.key),
    );
    assert.equal(rows.querySelectorAll('.commitgrouphead').length, 3);
    assert.equal(fakeText(toggle), 'Show fewer rows');
    assert.equal(doc.activeElement, toggle);
    await act(() => toggle.press());
    assert.equal(keys().length, 20);
    assert.equal(host.find(`commits-more:${card.key}`), toggle);
    const files = host.find(`files-more:${card.key}`)!;
    assert.equal(fakeText(files), 'Show 2 more files');
    assert.equal(host.findById(files.getAttribute('aria-controls')!)?.countButtons(), RECORD_ROWS_CAP);
    const landings = Array.from({ length: 21 }, (_, index) => ({ ...standalone, key: 'landing:' + index }));
    await draw({ ...card, commits: landings });
    assert.equal(fakeText(toggle), 'Show 1 more merge');
    await act(() => toggle.press());
    assert.equal(fakeText(toggle), 'Show fewer merges');
    await draw(card, true);
    assert.equal(host.find(`commits-more:${card.key}`), null);
    assert.equal(host.querySelectorAll('.commitrow').length, 41);
    renderDetailRows(host as unknown as HTMLElement, detailRowsFor(card, 'commits'), post);
    assert.equal(host.querySelectorAll('.commitrow').length, 41);
    assert.equal(host.querySelectorAll('.more').length, 0);
  });
});

test('a long single branch keeps its heading, reveal button and maker links as commits arrive', async () => {
  await withFakeDocument(async (doc) => {
    const sample = recordCard('4:06 PM').commits![0];
    const commits = Array.from({ length: 2_000 }, (_, index) => ({
      ...sample,
      key: 'commit:' + index,
      sha: String(index).padStart(7, '0'),
      at: index,
    }));
    const host = doc.createElement('div');
    const card = headCard({ commits });
    const draw = (count: number) =>
      act(() =>
        render(
          h(Fragment, {}, recordSections({ ...card, commits: commits.slice(0, count) }, { post: () => {} } as never)),
          host as unknown as Element,
        ),
      );
    await draw(2_000);
    const toggle = host.find(`commits-more:${card.key}`)!;
    assert.equal(toggle.getAttribute('aria-label'), 'Show 20 more commits, 1980 commits hidden');
    assert.equal(host.querySelectorAll('.commitrow').length, 20);
    assert.equal(host.querySelectorAll('.commitgrouphead').length, 0);
    assert.match(fakeText(host), /on main/);
    await act(() => toggle.press());
    assert.equal(host.querySelectorAll('.commitrow').length, 40);
    assert.ok(commitRowOf(host, commits[39].sha).querySelector('.commitmakerlink'));
    await draw(41);
    assert.equal(fakeText(toggle), 'Show 1 more commit');
    await act(() => toggle.press());
    assert.equal(fakeText(toggle), 'Show fewer commits');
    await draw(42);
    assert.equal(host.querySelectorAll('.commitrow').length, 42);
    await draw(20);
    assert.equal(host.find(`commits-more:${card.key}`), null);
    await draw(21);
    assert.equal(host.querySelectorAll('.commitrow').length, 20);
  });
});

test('the Files chip popover draws every file with no cap, proven through the same renderDetailRows the popover calls', async () => {
  const files = Array.from({ length: RECORD_ROWS_CAP + 3 }, (_, index) => fileRowFixture(index));
  const rows: DetailRows = { kind: 'files', key: 'k', files, turnDiff: false };
  await withFakeDocument((doc) => {
    const host = doc.createElement('div');
    renderDetailRows(host as unknown as HTMLElement, rows, () => {});
    assert.equal(host.countButtons(), files.length, 'the popover path drew fewer files than it holds');
    assert.equal(
      host.find(`files-more:${rows.key}`),
      null,
      'the popover path drew a show-more toggle it must never cap',
    );
  });
});

test('one press on the Files show-more toggle never mounts every row of a turn with thousands of files', async () => {
  const files = Array.from({ length: 2_500 }, (_, index) => fileRowFixture(index));
  const rows: DetailRows = { kind: 'files', key: 'card-thousands', files, turnDiff: false };
  await withFakeDocument(async (doc) => {
    const container = doc.createElement('div');
    render(h(DetailRowList, { rows, post: () => {}, cap: RECORD_ROWS_CAP }), container as unknown as Element);
    const toggle = container.find(`files-more:${rows.key}`);
    assert.ok(toggle, 'the toggle was not drawn for a Files section past its cap');
    await act(() => toggle?.press());
    assert.equal(
      container.countButtons(),
      RECORD_ROWS_CAP * 2 + 1,
      'a single press mounted more than the next bounded batch',
    );
  });
});

test('two presses fired before Preact re-renders each still add their own batch, because the press handler updates off the count Preact holds rather than the one the render that drew it closed over', async () => {
  const total = RECORD_ROWS_CAP * 3 + 5;
  const files = Array.from({ length: total }, (_, index) => fileRowFixture(index));
  const rows: DetailRows = { kind: 'files', key: 'card-double-press', files, turnDiff: false };
  await withFakeDocument(async (doc) => {
    const container = doc.createElement('div');
    render(h(DetailRowList, { rows, post: () => {}, cap: RECORD_ROWS_CAP }), container as unknown as Element);
    const toggle = container.find(`files-more:${rows.key}`);
    assert.ok(toggle, 'the toggle was not drawn for a Files section past its cap');
    // Both presses use the first render's handler before Preact applies either state update.
    await act(() => {
      toggle?.press();
      toggle?.press();
    });
    assert.equal(
      container.countButtons(),
      RECORD_ROWS_CAP * 3 + 1,
      'two presses in one batch did not add two batches of rows',
    );
  });
});

test('the fake DOM clears focus when a removed subtree holds the focused node, not only when the focused node is the one removed', () => {
  const doc = new FakeDocument();
  const globals = globalThis as { document?: Document };
  const previous = globals.document;
  globals.document = doc as unknown as Document;
  try {
    const parent = doc.createElement('div');
    const wrapper = doc.createElement('div');
    const inner = doc.createElement('button');
    wrapper.appendChild(inner);
    parent.appendChild(wrapper);
    inner.focus();
    assert.equal(doc.activeElement, inner, 'the fixture did not focus the nested button');
    parent.removeChild(wrapper);
    assert.equal(
      doc.activeElement,
      null,
      'removing a subtree that holds the focused node left it as the active element',
    );
  } finally {
    globals.document = previous;
  }
});

test('a press on the Files show-more toggle stays on the toggle, walks the list a batch at a time, names its aria-controls target, and keeps its label and accessible name true at every stage', async () => {
  const total = RECORD_ROWS_CAP * 2 + 3;
  const files = Array.from({ length: total }, (_, index) => fileRowFixture(index));
  const rows: DetailRows = { kind: 'files', key: 'card-press', files, turnDiff: false };
  await withFakeDocument(async (doc) => {
    const container = doc.createElement('div');
    render(h(DetailRowList, { rows, post: () => {}, cap: RECORD_ROWS_CAP }), container as unknown as Element);
    const toggle = container.find(`files-more:${rows.key}`);
    assert.ok(toggle, 'the toggle was not drawn for a Files section past its cap');
    const controlsId = toggle?.attributes.get('aria-controls');
    assert.ok(controlsId, 'the toggle carried no aria-controls');
    const rowsHost = container.findById(controlsId);
    assert.ok(rowsHost, "the toggle's aria-controls named no element in the drawn tree");
    assert.equal(rowsHost?.countButtons(), RECORD_ROWS_CAP, 'the first batch did not stop at the cap');
    const toggleLabel = () => (toggle?.firstChild as unknown as FakeText | null)?.data;
    // The initial label names the next batch. The accessible name includes all hidden files.
    assert.equal(toggleLabel(), rowsMoreLabel(RECORD_ROWS_CAP, false, 'file'));
    assert.equal(toggle?.attributes.get('aria-expanded'), 'false');
    assert.equal(
      toggle?.attributes.get('aria-label'),
      `Show ${RECORD_ROWS_CAP} more files, ${total - RECORD_ROWS_CAP} files hidden`,
    );

    toggle?.focus();
    await act(() => toggle?.press());
    // The intermediate batch reports expansion while its label still offers more files.
    assert.equal(container.find(`files-more:${rows.key}`), toggle, 'the toggle unmounted after the first press');
    assert.equal(doc.activeElement, toggle, 'focus left the toggle after the first press');
    assert.equal(rowsHost?.countButtons(), RECORD_ROWS_CAP * 2, 'the second batch did not add one more cap of rows');
    assert.equal(
      toggle?.attributes.get('aria-expanded'),
      'true',
      'a batch past the first must report aria-expanded true',
    );
    const remainingAfterFirstPress = total - RECORD_ROWS_CAP * 2;
    assert.equal(toggleLabel(), rowsMoreLabel(remainingAfterFirstPress, false, 'file'));
    assert.equal(
      toggle?.attributes.get('aria-label'),
      `Show ${remainingAfterFirstPress} more files, ${remainingAfterFirstPress} files hidden`,
    );

    await act(() => toggle?.press());
    // Revealing the final batch selects the collapse label and removes the hidden count.
    assert.equal(
      container.find(`files-more:${rows.key}`),
      toggle,
      'the toggle unmounted after the batch that fully revealed the list',
    );
    assert.equal(doc.activeElement, toggle, 'focus left the toggle after the batch that fully revealed the list');
    assert.equal(rowsHost?.countButtons(), total, 'the list never finished revealing every row');
    assert.equal(toggle?.attributes.get('aria-expanded'), 'true');
    assert.equal(toggleLabel(), 'Show fewer files');
    assert.equal(toggle?.attributes.get('aria-label'), undefined, 'a fully revealed list should add no hidden count');

    await act(() => toggle?.press());
    // Collapse returns to the first batch, the label, aria-expanded, and the accessible name.
    assert.equal(container.find(`files-more:${rows.key}`), toggle, 'the toggle unmounted after it collapsed the list');
    assert.equal(doc.activeElement, toggle, 'focus left the toggle after it collapsed the list');
    assert.equal(rowsHost?.countButtons(), RECORD_ROWS_CAP, 'collapsing did not return to the first batch');
    assert.equal(toggle?.attributes.get('aria-expanded'), 'false');
    assert.equal(toggleLabel(), rowsMoreLabel(RECORD_ROWS_CAP, false, 'file'));
    assert.equal(
      toggle?.attributes.get('aria-label'),
      `Show ${RECORD_ROWS_CAP} more files, ${total - RECORD_ROWS_CAP} files hidden`,
    );
  });
});

test('a fully revealed Files list stays fully revealed when a redraw grows it, and a list that falls to or under the cap resets so a later regrowth starts at the first batch', async () => {
  const cap = RECORD_ROWS_CAP;
  await withFakeDocument(async (doc) => {
    const container = doc.createElement('div');
    const filesOf = (count: number) => Array.from({ length: count }, (_, index) => fileRowFixture(index));
    const draw = async (count: number) => {
      const rows: DetailRows = { kind: 'files', key: 'card-live', files: filesOf(count), turnDiff: false };
      // Flush effects that preserve or reset expansion state before the next redraw.
      await act(() => render(h(DetailRowList, { rows, post: () => {}, cap }), container as unknown as Element));
    };

    // Reveal every batch of a list held just above the cap.
    await draw(cap + 3);
    let toggle = container.find('files-more:card-live');
    assert.ok(toggle, 'the toggle was not drawn for a Files section past its cap');
    await act(() => toggle?.press());
    assert.equal(toggle?.attributes.get('aria-expanded'), 'true', 'the list did not finish revealing');
    assert.equal(
      container.countButtons(),
      cap + 3 + 1,
      'the fully revealed list did not draw every row and its toggle',
    );

    // A redraw that grows the still-capped list keeps it fully revealed without another press.
    await draw(cap * 5);
    assert.equal(
      container.countButtons(),
      cap * 5 + 1,
      'a redraw that grew an already fully revealed list fell back to a partial batch',
    );
    assert.equal(container.find('files-more:card-live')?.attributes.get('aria-expanded'), 'true');

    // A redraw that shrinks the list to or under the cap clears the capped state entirely.
    await draw(cap);
    assert.equal(container.find('files-more:card-live'), null, 'a list at the cap must draw no toggle at all');
    assert.equal(container.countButtons(), cap);

    // Regrowth past the cap starts with the first batch instead of restoring a stale expansion.
    await draw(cap * 5);
    toggle = container.find('files-more:card-live');
    assert.ok(toggle, 'the toggle was not redrawn once the list grew past the cap again');
    assert.equal(toggle?.attributes.get('aria-expanded'), 'false', 'the regrown list resumed a stale expansion');
    assert.equal(
      container.countButtons(),
      cap + 1,
      'the regrown list mounted more than its first batch without a press',
    );
  });
});

test('a static figure exposes its record as a named control', () => {
  const shown = (stat: Record<string, unknown>) =>
    (
      StaticStatChip({
        stat: stat as never,
        contextClass: () => '',
        statDetails: { connect() {} } as never,
      }) as unknown as { props: Record<string, unknown> }
    ).props;
  const record = { heading: { label: '3 files' }, layout: 'files', entries: [] };
  const named = shown({ metric: 'files', compactLabel: '3 files', name: '3 files, 18 lines added, 4 removed', record });
  assert.deepEqual([named.role, named['aria-label']], ['button', '3 files, 18 lines added, 4 removed']);
  const bare = shown({ metric: 'files', compactLabel: '3 files', record });
  assert.deepEqual([bare.role, bare['aria-label']], ['button', '3 files']);
  const plain = shown({ metric: 'tokens', compactLabel: '48k tokens', name: '48k tokens' });
  assert.deepEqual([plain.role, plain['aria-label']], ['group', '48k tokens']);
});

test('a figure that holds a record answers Enter and Space as a click', () => {
  const shown = (stat: Record<string, unknown>) =>
    (
      StaticStatChip({
        stat: stat as never,
        contextClass: () => '',
        statDetails: { connect() {} } as never,
      }) as unknown as { props: Record<string, unknown> }
    ).props;
  const record = { heading: { label: '3 files' }, layout: 'files', entries: [] };
  const press = shown({ metric: 'files', compactLabel: '3 files', record }).onKeyDown as
    | ((event: unknown) => void)
    | undefined;
  assert.equal(typeof press, 'function', 'a figure that holds a record ignores the keys that press a button');
  const answer = (key: string, repeat = false) => {
    let clicks = 0;
    let prevented = false;
    press!({
      key,
      repeat,
      currentTarget: { click: () => clicks++ },
      preventDefault: () => {
        prevented = true;
      },
    });
    return [clicks, prevented];
  };
  assert.deepEqual(answer('Enter'), [1, true], 'Enter on a figure did not press it');
  assert.deepEqual(answer(' '), [1, true], 'Space on a figure did not press it, or scrolled the popover');
  assert.deepEqual(answer('Enter', true), [0, true], 'a held Enter pressed the figure again');
  assert.deepEqual(answer('ArrowRight'), [0, false], 'a key that presses no button pressed the figure');
  const plain = shown({ metric: 'tokens', compactLabel: '48k tokens', name: '48k tokens' });
  assert.equal(plain.onKeyDown, undefined, 'a figure with no record answers a press');
});

test('child figure callbacks preserve own collections, section fallback and captured membership', () => {
  for (const layout of ['agents', 'dispatched'] as const)
    for (const own of ['supplied', 'absent', 'empty'] as const)
      for (const membership of ['opaque', 'legacy', 'absent', 'empty'] as const) {
        const childFile = { path: 'src/shared.ts', identity: 'child', name: 'shared.ts', added: 7, removed: 3 };
        const otherFile = { ...childFile, identity: 'other', added: 2, removed: 1 };
        const parentFiles = [{ ...childFile, added: 13 }, otherFile] as FileRowView[];
        const childFiles = [childFile, otherFile] as FileRowView[];
        const childCommit = {
          kind: 'commit',
          sha: 'bbbbbbb1234567890',
          key: 'child-commit',
          subject: 'Child change',
        } as CommitRowView;
        const parentCommits = [
          { ...childCommit, subject: 'Hydrated child change' },
          { ...childCommit, sha: 'aaaaaaa1234567890', key: 'parent-commit' },
        ];
        const agent: AgentRowView = {
          description: 'Child task',
          sessionId: 'child',
          kind: layout === 'dispatched' ? 'dispatch' : 'subagent',
          state: 'done',
          stateWord: '',
          since: null,
          hintDetail: '',
          model: null,
          effort: null,
          ...(own === 'supplied' ? { files: childFiles, commits: [childCommit] } : {}),
          ...(own === 'empty' ? { files: [], commits: [] } : {}),
          figures: [
            {
              metric: 'files',
              compactLabel: '1 file',
              ...(membership === 'absent' ? {} : { paths: membership === 'empty' ? [] : ['src/shared.ts'] }),
              ...(membership === 'opaque' ? { fileIdentities: ['child'] } : {}),
              ...(membership === 'empty' ? { fileIdentities: [] } : {}),
              record: { heading: { label: '1 file' }, layout: 'files', entries: [] },
            },
            {
              metric: 'commits',
              compactLabel: '1 commit',
              shas: ['bbbbbbb'],
              record: { heading: { label: '1 commit' }, layout: 'commits', entries: [] },
            },
          ],
        };
        const card = {
          key: 'parent',
          files: parentFiles,
          commits: parentCommits,
          agents: layout === 'agents' ? [agent] : [],
          dispatched: layout === 'dispatched' ? [agent] : [],
        } as CardView;
        const records = new Map<string, StatDetailList>();
        const figureDetails = {
          connect(node, _detail, record) {
            assert.equal(typeof record, 'function');
            records.set(node.dataset.metric!, (record as () => StatDetailList)());
          },
        } as StatDetailRenderer;
        const tree = h(DetailRowList, { rows: detailRowsFor(card, layout)!, post: () => {}, figureDetails });
        for (const figure of findAll(tree, (node) => node.props?.role === 'button')) {
          const ref = (figure as { ref: (node: HTMLElement) => void }).ref;
          ref({ dataset: { metric: figure.props!['data-metric'] } } as unknown as HTMLElement);
        }
        const expectedFiles =
          own === 'supplied' ? childFiles : own === 'empty' || layout === 'dispatched' ? [] : parentFiles;
        const files = records.get('files')!.rows;
        if (membership === 'absent') {
          assert.equal(files, undefined);
        } else {
          assert.equal(files?.kind, 'files');
          assert.deepEqual(
            files?.kind === 'files' ? files.files : null,
            membership === 'empty'
              ? []
              : membership === 'opaque'
                ? expectedFiles.filter((file) => file.identity === 'child')
                : expectedFiles,
            `${layout}, ${own}, ${membership}`,
          );
        }
        const commits = records.get('commits')!.rows;
        assert.equal(commits?.kind, 'commits');
        assert.deepEqual(
          commits?.kind === 'commits' ? commits.commits.map((commit) => [commit.sha, commit.subject]) : null,
          own === 'supplied'
            ? [['bbbbbbb1234567890', 'Child change']]
            : own === 'empty' || layout === 'dispatched'
              ? []
              : [['bbbbbbb1234567890', 'Hydrated child change']],
          `${layout}, ${own}, ${membership}`,
        );
      }
});

test('a subagent figure record draws the card rows the child touched and no others', () => {
  const files = ['a.ts', 'b.ts', 'c.ts'].map((name) => ({ path: `src/${name}`, name })) as unknown as FileRowView[];
  const commits = ['1234567', '89abcde', 'fedcba9'].map((sha) => ({ sha, key: sha })) as unknown as CommitRowView[];
  const filesRecord = agentFigureRecord(
    {
      metric: 'files',
      compactLabel: '2 files',
      paths: ['src/a.ts', 'src/c.ts'],
      record: { heading: { label: '2 files' }, layout: 'files', entries: [] },
    },
    'k',
    files,
    commits,
  );
  assert.deepEqual(filesRecord?.().rows, { kind: 'files', key: 'k', files: [files[0], files[2]], turnDiff: false });
  const commitsRecord = agentFigureRecord(
    {
      metric: 'commits',
      compactLabel: '1 commit',
      shas: ['89abcde1234567890'],
      record: { heading: { label: '1 commit' }, layout: 'commits', entries: [] },
    },
    'k',
    files,
    commits,
  );
  assert.deepEqual(commitsRecord?.().rows, { kind: 'commits', key: 'k', commits: [commits[1]] });
  const cost = agentFigureRecord(
    { metric: 'cost', compactLabel: '$1.00', record: { heading: { label: '$1.00 spent' }, entries: [] } },
    'k',
    files,
    commits,
  );
  assert.equal(cost?.().rows, undefined);
});

test('a subagent record drops a maker line that only names the subagent it is already open under', () => {
  const mine = 'Ship rail head row follow-ups';
  const commits = [
    {
      kind: 'commit',
      sha: '1234567',
      key: '1234567',
      madeBy: mine,
      madeBySession: 's-mine',
      absolute: '2:26 PM',
      detail: 'Write it',
    },
    {
      kind: 'commit',
      sha: '89abcde',
      key: '89abcde',
      madeBy: 'A different subagent',
      madeBySession: 's-other',
      absolute: '2:28 PM',
      detail: 'Write it too',
    },
  ] as unknown as CommitRowView[];
  const recordOf = (scopedTo?: { name: string; session: string | null }) =>
    agentFigureRecord(
      {
        metric: 'commits',
        compactLabel: '2 commits',
        shas: ['1234567', '89abcde'],
        record: { heading: { label: '2 commits' }, layout: 'commits', entries: [] },
      },
      'k',
      [],
      commits,
      scopedTo,
    );
  const rows = recordOf({ name: mine, session: 's-mine' })?.().rows;
  const shown = rows?.kind === 'commits' ? rows.commits : [];
  // The child's own commit omits its maker line. Another child's commit retains it.
  assert.deepEqual(
    shown.map((row) => [row.madeBy, row.madeBySession]),
    [
      [undefined, null],
      ['A different subagent', 's-other'],
    ],
  );
  assert.equal(commitRowTitle(shown[0]), 'Write it\nCommitted 2:26 PM');
  const whole = recordOf()?.().rows;
  const wholeRows = whole?.kind === 'commits' ? whole.commits : [];
  assert.deepEqual(
    wholeRows.map((row) => row.madeBy),
    [mine, 'A different subagent'],
  );
});

test('two subagents with an identical description keep their own maker line', () => {
  // Matching descriptions with different session IDs must retain the second child's maker line.
  const shared = 'Review the diff';
  const commits = [
    {
      kind: 'commit',
      sha: '1234567',
      key: '1234567',
      madeBy: shared,
      madeBySession: 's-first',
      absolute: '2:26 PM',
      detail: 'Write it',
    },
    {
      kind: 'commit',
      sha: '89abcde',
      key: '89abcde',
      madeBy: shared,
      madeBySession: 's-second',
      absolute: '2:28 PM',
      detail: 'Write it too',
    },
  ] as unknown as CommitRowView[];
  const record = agentFigureRecord(
    {
      metric: 'commits',
      compactLabel: '2 commits',
      shas: ['1234567', '89abcde'],
      record: { heading: { label: '2 commits' }, layout: 'commits', entries: [] },
    },
    'k',
    [],
    commits,
    { name: shared, session: 's-first' },
  );
  const rows = record?.().rows;
  const shown = rows?.kind === 'commits' ? rows.commits : [];
  assert.deepEqual(
    shown.map((row) => [row.madeBy, row.madeBySession]),
    [
      [undefined, null],
      [shared, 's-second'],
    ],
    "the second subagent, sharing the first one's description, lost its own maker line",
  );
});

test('two subagents with an identical description and no session id each keep their own maker line', () => {
  // Matching descriptions without session IDs establish no identity. Both maker lines remain.
  const shared = 'Review the diff';
  const commits = [
    {
      kind: 'commit',
      sha: '1234567',
      key: '1234567',
      madeBy: shared,
      madeBySession: null,
      absolute: '2:26 PM',
      detail: 'Write it',
    },
    {
      kind: 'commit',
      sha: '89abcde',
      key: '89abcde',
      madeBy: shared,
      madeBySession: null,
      absolute: '2:28 PM',
      detail: 'Write it too',
    },
  ] as unknown as CommitRowView[];
  const record = agentFigureRecord(
    {
      metric: 'commits',
      compactLabel: '2 commits',
      shas: ['1234567', '89abcde'],
      record: { heading: { label: '2 commits' }, layout: 'commits', entries: [] },
    },
    'k',
    [],
    commits,
    { name: shared, session: null },
  );
  const rows = record?.().rows;
  const shown = rows?.kind === 'commits' ? rows.commits : [];
  assert.deepEqual(
    shown.map((row) => [row.madeBy, row.madeBySession]),
    [
      [shared, null],
      [shared, null],
    ],
    'a shared description with no session on either side stripped a maker line it could not prove was its own',
  );
});

test('a subagent commits record picks its rows when a reader opens it', () => {
  const commits = [
    { kind: 'commit', sha: '1234567', key: '1234567', detail: 'Write it', absolute: '2:26 PM' },
  ] as unknown as CommitRowView[];
  let walks = 0;
  const counted = new Proxy(commits, {
    get(target, key, receiver) {
      if (key === 'filter') {
        walks += 1;
      }
      return Reflect.get(target, key, receiver);
    },
  });
  const record = agentFigureRecord(
    {
      metric: 'commits',
      compactLabel: '1 commit',
      shas: ['1234567'],
      record: { heading: { label: '1 commit' }, layout: 'commits', entries: [] },
    },
    'k',
    [],
    counted,
  );
  // Building the record leaves the commits unfiltered. Opening it filters them once.
  assert.equal(walks, 0, "the record walked the turn's commits while the row was only drawn");
  record?.();
  assert.equal(walks, 1);
});

function drawnText(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(drawnText).join('');
  }
  const vnode = node as { type?: unknown; props?: { children?: unknown } };
  if (typeof vnode.type === 'function') {
    return drawnText((vnode.type as (props: unknown) => unknown)(vnode.props));
  }
  return drawnText(vnode.props?.children);
}

type DrawnNode = { type?: unknown; props?: Record<string, unknown> & { class?: string; children?: unknown } };

// Find matching elements after expanding component calls in the vnode tree.
function findAll(node: unknown, pick: (node: DrawnNode) => boolean): DrawnNode[] {
  if (node === null || node === undefined || typeof node !== 'object') {
    return [];
  }
  if (Array.isArray(node)) {
    return node.flatMap((one) => findAll(one, pick));
  }
  const vnode = node as DrawnNode;
  if (typeof vnode.type === 'function') {
    return findAll((vnode.type as (props: unknown) => unknown)(vnode.props), pick);
  }
  return [...(pick(vnode) ? [vnode] : []), ...findAll(vnode.props?.children, pick)];
}

function findNode(node: unknown, pick: (node: DrawnNode) => boolean): DrawnNode | null {
  return findAll(node, pick)[0] ?? null;
}

function drawnEmpties(node: unknown): string[] {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return [];
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return [];
  }
  if (Array.isArray(node)) {
    return node.flatMap(drawnEmpties);
  }
  const vnode = node as { type?: unknown; props?: { class?: string; children?: unknown } };
  if (typeof vnode.type === 'function') {
    return drawnEmpties((vnode.type as (props: unknown) => unknown)(vnode.props));
  }
  const inside = drawnEmpties(vnode.props?.children);
  if (typeof vnode.type === 'string' && vnode.props?.class && !drawnText(node)) {
    inside.push(vnode.props.class);
  }
  return inside;
}

test('a file row omits empty count cells, and a commit row draws a recorded zero', () => {
  const fileRow = (over: Partial<FileRowView>) =>
    h(FileRow, {
      cardKey: 'k',
      post: () => {},
      file: {
        name: 'a.ts',
        label: 'a.ts',
        icon: { label: 'TS' },
        path: 'c:/repo/src/a.ts',
        shownPath: 'src/a.ts',
        added: 4,
        removed: 2,
        isNew: false,
        ...over,
      },
    });
  const fileSeen = (over: Partial<FileRowView>) => [drawnText(fileRow(over)), drawnEmpties(fileRow(over))];
  assert.deepEqual(fileSeen({ added: 0, removed: 0, countsUnknown: true }), ['TSa.ts', []]);
  assert.deepEqual(fileSeen({}), ['TSa.ts +4 −2', []]);
  assert.deepEqual(fileSeen({ added: 0, removed: 0, isNew: true }), ['TSa.ts new', []]);
  const commitRow = (over: Partial<CommitRowView>) =>
    h(CommitRow, {
      cardKey: 'k',
      post: () => {},
      commit: {
        kind: 'commit',
        key: 'commit:6816be3',
        sha: '6816be3',
        subject: 'Retag the release',
        repository: null,
        branch: 'main',
        headKind: 'branch',
        madeBySession: null,
        dir: 'c:/repo',
        where: null,
        detail: 'Retag the release',
        added: 0,
        removed: 0,
        at: 0,
        absolute: '2:26 PM',
        ...over,
      },
    });
  const commitSeen = (over: Partial<CommitRowView>) => [drawnText(commitRow(over)), drawnEmpties(commitRow(over))];
  // The count cell stays when it is empty, so every subject ends at the same column.
  assert.deepEqual(commitSeen({}), ['6816be3 Retag the release +0 −0, committed 2:26 PM', []]);
  assert.deepEqual(commitSeen({ added: 4, removed: 0 }), ['6816be3 Retag the release +4, committed 2:26 PM', []]);
  assert.deepEqual(commitSeen({ added: null, removed: null }), [
    '6816be3 Retag the release , committed 2:26 PM',
    ['commitnums'],
  ]);
  assert.deepEqual(commitSeen({ added: 15, removed: 1 }), ['6816be3 Retag the release +15 −1, committed 2:26 PM', []]);
  // A landing no branch explains is a row that reads merged in.
  assert.deepEqual(
    commitSeen({
      kind: 'landing',
      key: 'landing:merge-1',
      mergedBranch: null,
      landingTarget: 'main',
      added: null,
      removed: null,
    }),
    ['6816be3 Retag the release , merged into main 2:26 PM merged in', ['commitnums']],
  );
  // A subagent's row names its maker on a second line, the name a press into its session.
  const made = commitRow({ madeBy: 'Fix the commit record rows', madeBySession: 's-child' });
  assert.equal(
    drawnText(made),
    '6816be3 Retag the release +0 −0, committed 2:26 PM made by Open Fix the commit record rows session',
  );
  const button = findNode(made, (node) => node.props?.class === 'commitmakerlink');
  assert.equal(button?.props?.['data-control'], 'session:k:s-child');
  assert.equal(button?.props?.['data-hint'], 'Open Fix the commit record rows session');
  const plain = commitRow({ madeBy: 'Fix the commit record rows', madeBySession: null });
  assert.equal(
    findNode(plain, (node) => node.props?.class === 'commitmakerlink'),
    null,
  );
  assert.equal(
    drawnText(findNode(plain, (node) => node.props?.class === 'commitmakername')),
    'Fix the commit record rows',
  );
  assert.equal(
    findNode(commitRow({ where: 'in worktree rail-review' }), (node) => node.props?.class === 'where'),
    null,
    'a row drew its place, which its group heading owns',
  );
});

test('a grouped Commits record draws a heading per branch, and a one-branch record names it on the section heading', () => {
  const row = (over: Partial<CommitRowView>): CommitRowView => ({
    kind: 'commit',
    key: `commit:${over.sha}`,
    sha: '0000000',
    subject: 'Write it',
    dir: 'c:/repo',
    where: null,
    detail: 'Write it',
    added: 1,
    removed: 0,
    at: 0,
    absolute: '4:06 PM',
    madeBySession: null,
    repository: { key: 'c:/repo/.git', name: 'repo', own: true },
    branch: 'main',
    headKind: 'branch',
    ...over,
  });
  const plans = { key: 'c:/repo/.claude/plans/.git', name: '.claude/plans', own: false };
  const commits = [
    row({
      sha: '184751b0',
      subject: 'fix(timeline): repair four defects',
      branch: 'ship/commit-record-repairs',
      at: 1,
      where: 'in worktree repairs',
    }),
    row({ sha: '5e0c1d2a', subject: 'docs(plan): record the repair', repository: plans, at: 2 }),
    row({
      kind: 'landing',
      key: 'landing:1',
      sha: 'c36e7b5b',
      subject: 'fix(timeline): repair the landing row',
      at: 3,
      added: null,
      removed: null,
      mergedBranch: 'ship/commit-record-repairs',
      landingTarget: 'main',
      absolute: '4:49 PM',
    }),
    row({
      kind: 'landing',
      key: 'landing:2',
      sha: 'd00dfeed',
      subject: 'Merge a stranger',
      at: 4,
      added: null,
      removed: null,
      mergedBranch: null,
      landingTarget: 'main',
      absolute: '4:50 PM',
    }),
  ];
  const grouping = groupCommitRows(commits);
  const drawn = h(CommitGroups, { cardKey: 'k', groups: grouping.groups, post: () => {} });
  const groups = findAll(drawn, (node) => node.props?.class === 'commitgroup');
  // The card's repository groups lead despite the nested repository's intervening commit.
  assert.deepEqual(
    groups.map((group) => group.props?.['aria-label']),
    ['ship/commit-record-repairs, merged into main at 4:49 PM', 'main', '.claude/plans, main'],
  );
  const headTexts = findAll(drawn, (node) => node.props?.class === 'commitgrouphead').map(drawnText);
  assert.deepEqual(headTexts, [
    'ship/commit-record-repairs\u00a0· in worktree repairs\u00a0· merged into main at 4:49 PM, as c36e7b5b',
    'main',
    '.claude/plans\u00a0· main',
  ]);
  // No "·" of a group heading follows a breaking space, or a line could start on one.
  assert.ok(headTexts.every((text) => !text.includes(' ·')));
  // A known branch's landing appears on its heading. An unresolved landing remains a row.
  assert.deepEqual(
    findAll(drawn, (node) => node.props?.class === 'row commitrow').map((node) => node.props?.['data-commit']),
    ['184751b0', 'd00dfeed', '5e0c1d2a'],
  );
  // One branch draws no group, and the section heading names the branch beside the figure.
  const one = [commits[0], commits[2]];
  const sections = recordSections({ key: 'card-3', commits: one } as CardView, { post: () => {} } as never) as Array<{
    props: { count?: string; fact?: { text: string; arrival?: { title: string; spoken: string } } };
  }>;
  assert.equal(sections[0].props.count, '1\u00a0· 1 merged');
  assert.equal(sections[0].props.fact?.text, '· on ship/commit-record-repairs\u00a0· in worktree repairs');
  assert.equal(sections[0].props.fact?.arrival?.spoken, ' into main at 4:49 PM, as c36e7b5b');
  assert.match(
    sections[0].props.fact?.arrival?.title ?? '',
    /^Merged into main at 4:49 PM, as c36e7b5b, which holds this branch's work under a new hash: fix\(timeline\): repair the landing row$/,
  );
});

test('commit and landing rows share a record while keeping distinct identities', () => {
  const commit: CommitRowView = {
    kind: 'commit',
    key: 'commit:6816be3',
    sha: '6816be3',
    subject: 'Retag the release',
    repository: null,
    branch: null,
    headKind: null,
    madeBySession: null,
    dir: 'c:/repo',
    where: null,
    detail: 'Retag the release',
    added: 0,
    removed: 0,
    at: 0,
    absolute: '2:26 PM',
  };
  const landing: CommitRowView = {
    ...commit,
    kind: 'landing',
    key: 'landing:merge-1',
    mergedBranch: null,
    landingTarget: 'main',
  };
  const card = { key: 'card-1', commits: [commit, landing] } as CardView;
  const rows = detailRowsFor(card, 'commits');
  assert.deepEqual(rows?.kind === 'commits' ? rows.commits : [], [commit, landing]);
  assert.equal(detailRowsFor(card, 'landings'), null);
  const grouping = groupCommitRows(card.commits!);
  assert.equal(grouping.single, true);
  assert.deepEqual(
    grouping.groups[0].rows.map((row) => row.key),
    ['commit:6816be3', 'landing:merge-1'],
  );
  const sections = recordSections(card, { post: () => {} } as never) as Array<{
    props: { title: string; count?: number | string };
  }>;
  // The Commits heading counts written commits separately from landings.
  assert.deepEqual(
    sections.map((section) => [section.props.title, section.props.count]),
    [['Commits', '1\u00a0· 1 merged']],
  );
  // A landing-only record retains the Commits heading and names its merged count.
  const onlyLanded = recordSections(
    { key: 'card-2', commits: [landing] } as CardView,
    { post: () => {} } as never,
  ) as Array<{ props: { title: string; count?: number | string } }>;
  assert.deepEqual(
    onlyLanded.map((section) => [section.props.title, section.props.count]),
    [['Commits', '1 merged']],
  );
});

test('a figure draws only the line counts that moved', () => {
  assert.equal(drawnText(h(DiffPair, { added: 3, removed: 0 })), '+3');
  assert.equal(drawnText(h(DiffPair, { added: 0, removed: 3 })), '−3');
  assert.equal(DiffPair({ added: 0, removed: 0 }), null);
  assert.deepEqual(labelledDiff('1 file', 0, 0).map(drawnText), ['1 file']);
  assert.deepEqual(labelledDiff('2 files', 4, 2).map(drawnText), ['2 files', ' ', '+4 −2']);
  assert.equal(
    drawnText(
      h(StaticStatChip, {
        stat: { metric: 'files', compactLabel: '1 file', added: 0, removed: 0 },
        contextClass: () => '',
      }),
    ),
    '1 file',
  );
});

test('a subagent files figure that is a floor draws no partial word or mark', () => {
  // The child has one file with unknown counts and one with partial counts.
  // Its artifacts are incomplete. The Files figure leaves these limitations in the detail footer.
  const spend = {
    found: true,
    partial: false,
    effort: 'high',
    models: [],
    artifacts: {
      complete: false,
      revision: 'one',
      files: [
        {
          path: 'C:/repo/src/card.ts',
          added: 0,
          removed: 0,
          isNew: false,
          countsUnknown: true as const,
          unknownReason: 'write' as const,
        },
        {
          path: 'C:/repo/src/other.ts',
          added: 4,
          removed: 0,
          isNew: false,
          countsPartial: true as const,
          unknownReason: 'write' as const,
        },
      ],
      commits: [],
    },
    commits: [],
  };
  const card = dispatchedAgentCard('sess', 'Review the card', spend, 'done', 1000, 65000, 2);
  const figure = card.figures.find((one) => one.metric === 'files');
  assert.ok(figure, 'dispatchedAgentCard drew no files figure for a child with file artifacts');
  // Adapt the figure's plain record to the callback used by `StaticStatChip`.
  const record = figure.record;
  const stat = { ...figure, record: record ? () => record : undefined };
  const drawn = h(StaticStatChip, { stat, contextClass: () => '' });
  assert.equal(
    findNode(drawn, (node) => node.props?.class === 'statpartial'),
    null,
    'a floor subagent figure drew the partial mark on its face',
  );
  assert.equal(
    drawnText(drawn).includes('partial'),
    false,
    'a floor subagent figure said the counts were partial in its drawn or spoken text',
  );
  const named = findNode(drawn, (node) => typeof node.props?.['aria-label'] === 'string');
  assert.ok(named, 'a floor subagent figure drew no accessible name');
  assert.equal(
    (named.props!['aria-label'] as string).includes('partial'),
    false,
    "a floor subagent figure's accessible name said the counts were partial",
  );
  assert.ok(
    record?.footer?.some((line) => line === '1 file was written whole, so its old lines are unknown.'),
    "the floor record's footer dropped the reason one file carries no count at all",
  );
  assert.ok(
    record?.footer?.some((line) => line === '1 file was written whole, so its line counts are partial.'),
    "the floor record's footer dropped the reason one file kept a floor count",
  );
});

test('a long subagent name keeps its complete hover and accessible text', () => {
  const description = 'Review configuration parsing and document remaining compatibility limits';
  for (const sessionId of ['child-session', null]) {
    const agent: AgentRowView = {
      description,
      model: 'gpt-6.1-sol',
      effort: 'high',
      state: 'done',
      stateWord: '',
      since: null,
      hintDetail: '23 tools',
      sessionId,
      figures: [],
    };
    const drawn = h(AgentRow, { cardKey: 'k', agent, post: () => {} });
    const row = findNode(drawn, (node) => (node.props?.class ?? '').split(' ').includes('agentrow'));
    const name = findNode(drawn, (node) => (node.props?.class ?? '').split(' ').includes('name'));
    assert.ok(row && name);
    assert.ok(drawnText(name).includes(description));
    assert.equal(name.props?.title, undefined);
    if (sessionId) {
      assert.equal(name.type, 'button');
      assert.equal(name.props?.['data-hint'], `${description}: ${CARD_ACTIONS.openSubagentSession}`);
      assert.equal(name.props?.['data-hint-detail'], '23 tools');
      assert.equal(row.props?.['data-hint-detail'], '23 tools');
    } else {
      assert.equal(name.type, 'span');
      assert.equal(row.props?.['data-hint-detail'], `${description}\n23 tools`);
      assert.equal(row.props?.['data-hint-description'], '23 tools', 'focus on the row hears the description twice');
    }
  }
});

test('a subagent row preserves compound text separators', () => {
  const agent: AgentRowView = {
    description: 'Review child',
    model: 'opus-5',
    effort: 'high',
    state: 'done',
    stateWord: '',
    since: null,
    hintDetail: '23 tools',
    sessionId: 'child-session',
    figures: [
      { metric: 'cost', compactLabel: '$0.31' },
      { metric: 'files', compactLabel: '3 files', name: '3 files, 18 lines added, 4 removed', added: 18, removed: 4 },
    ],
  };
  assert.equal(
    drawnText(h(AgentRow, { cardKey: 'k', agent, post: () => {} })),
    `${CARD_GLYPHS.done} Open Review child session, opus-5 high reasoning effort $0.31 3 files +18 −4 finished`,
  );
});

function quoteText(node: FakeNode): string {
  if (node instanceof FakeText) return node.data.replace(/\s+/g, ' ');
  if (!(node instanceof FakeElement) || node.tagName === 'button' || node.hasAttribute('data-comment-metadata')) {
    return '';
  }
  return node.children.map(quoteText).join('');
}

test('folded commit quotes match rendered hashes, counts, times and maker links', async () => {
  await withFakeDocument((doc) => {
    const host = doc.createElement('div');
    const [linked, plain, unlinkedHash] = recordCard('4:06 PM').commits!;
    const cases: CommitRowView[] = [
      linked,
      plain,
      unlinkedHash,
      { ...linked, madeBySession: null, subject: 'A   short title', added: 0, removed: 0 },
      { ...plain, kind: 'landing', landingTarget: 'main', added: null, removed: null },
    ];
    for (const commit of cases) {
      render(h(CommitRow, { cardKey: 'k', commit, post: () => {} }), host as unknown as Element);
      assert.equal(commitLineQuote(commit), quoteText(host).trim());
    }
  });
});

test('the folded agent line quote has the same text as the rendered row', async () => {
  const now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    await withFakeDocument((doc) => {
      const sample = recordCard('').agents![0];
      const host = doc.createElement('div');
      const cases: Partial<AgentRowView>[] = [
        {},
        { sessionId: 'linked', state: 'running', stateWord: 'running ', since: now - 95_000 },
        { sessionId: 'linked', model: '', effort: '', speed: 'Fast', figures: [] },
        { model: '', effort: 'medium', state: 'open', stateWord: 'waiting' },
      ];
      for (const over of cases) {
        const agent: AgentRowView = {
          ...sample,
          description: 'Review  two\nfiles',
          model: 'Codex  6',
          effort: 'high',
          speed: 'Mixed speeds',
          figures: [
            { metric: 'cost', compactLabel: '$1.75', warnings: ['low-cache'] },
            { metric: 'files', compactLabel: '3 files', added: 12, removed: 1 },
          ],
          ...over,
        };
        render(h(AgentRow, { agent, cardKey: 'card', post: () => {} }), host as unknown as Element);
        assert.equal(agentLineQuote(agent, now), quoteText(host).trim());
      }
    });
  } finally {
    clock.mockRestore();
  }
});

test('interactive agent sections use independent Files batches and keep their source order and totals', async () => {
  await withFakeDocument(async (doc) => {
    const sample = recordCard('').agents![0];
    const agents = Array.from({ length: 2_000 }, (_, index) => ({
      ...sample,
      description: `Subagent ${index + 1}`,
      sessionId: index ? `child-${index + 1}` : null,
    }));
    const dispatched = agents.slice(0, 41).map((agent) => ({ ...agent, kind: 'dispatch' as const }));
    const card = headCard({ agents, dispatched });
    const host = doc.createElement('div');
    const post = () => {};
    const draw = (next: CardView) =>
      act(() => render(h(Fragment, {}, recordSections(next, { post } as never)), host as unknown as Element));
    await draw(card);
    const native = host.find(`agents-more:${card.key}`)!;
    const dispatch = host.find(`dispatched-more:${card.key}`)!;
    const nativeRows = host.findById(native.getAttribute('aria-controls')!)!;
    const dispatchRows = host.findById(dispatch.getAttribute('aria-controls')!)!;
    assert.notEqual(nativeRows, dispatchRows);
    assert.equal(native.getAttribute('aria-label'), 'Show 20 more subagents, 1980 subagents hidden');
    assert.equal(dispatch.getAttribute('aria-label'), 'Show 20 more sessions, 21 sessions hidden');
    assert.equal(dispatch.getAttribute('aria-expanded'), 'false');
    assert.equal(nativeRows.querySelectorAll('.agentrow').length, 20);
    assert.equal(dispatchRows.querySelectorAll('.agentrow').length, 20);
    await act(() => native.press());
    assert.equal(nativeRows.querySelectorAll('.agentrow').length, 40);
    assert.equal(native.getAttribute('aria-expanded'), 'true');
    assert.equal(dispatchRows.querySelectorAll('.agentrow').length, 20);
    await act(() => native.press());
    assert.deepEqual(nativeRows.querySelectorAll('.name').map(fakeText), [
      'Subagent 1,',
      ...agents.slice(1, 60).map((agent) => `Open ${agent.description} session,`),
    ]);
    dispatch.focus();
    await act(() => dispatch.press());
    assert.equal(dispatchRows.querySelectorAll('.agentrow').length, 40);
    assert.equal(dispatch.getAttribute('aria-expanded'), 'true');
    assert.equal(dispatch.getAttribute('aria-label'), 'Show 1 more session, 1 session hidden');
    await act(() => dispatch.press());
    assert.equal(fakeText(dispatch), 'Show fewer sessions');
    assert.equal(doc.activeElement, dispatch);
    assert.equal(dispatchRows.querySelectorAll('.agentrow').length, 41);
    await draw({ ...card, dispatched: [...dispatched, { ...dispatched[0], description: 'New arrival' }] });
    assert.equal(dispatchRows.querySelectorAll('.agentrow').length, 42);
    assert.equal(host.find(`dispatched-more:${card.key}`), dispatch);
    assert.match(fakeText(host.find(`record:dispatched:${card.key}`)!), /Dispatched 42/);
    await act(() => dispatch.press());
    assert.equal(dispatchRows.querySelectorAll('.agentrow').length, 20);
    assert.equal(dispatch.getAttribute('aria-expanded'), 'false');
    assert.equal(doc.activeElement, dispatch);
    assert.equal(nativeRows.querySelectorAll('.agentrow').length, 60);
    await draw({ ...card, dispatched: dispatched.slice(0, 20) });
    assert.equal(host.find(`dispatched-more:${card.key}`), null);
    await draw(card);
    assert.equal(fakeText(host.find(`dispatched-more:${card.key}`)!), 'Show 20 more sessions');

    renderDetailRows(host as unknown as HTMLElement, detailRowsFor(card, 'dispatched'), post);
    assert.equal(host.querySelectorAll('.agentrow').length, 41);
    assert.equal(host.querySelectorAll('.more').length, 0);
    assert.equal(host.querySelectorAll('.agentrow')[0].parentNode, host);
  });
});

function walkStop(tabIndex = 0): HTMLElement {
  return { tabIndex, offsetWidth: 24, offsetHeight: 16, closest: () => null } as unknown as HTMLElement;
}

test('a walk out of one popover lands past the record drawn over it', () => {
  const page = walkStop();
  const figure = walkStop(-1);
  const popStop = walkStop();
  const nestedStop = walkStop();
  const within = (stop: HTMLElement) => stop === figure || stop === popStop || stop === nestedStop;
  assert.equal(walkOutOf([page, figure, popStop, nestedStop], figure, within), null);
  assert.equal(walkOutOf([page, figure, popStop, nestedStop], page, within), null);
  const later = walkStop();
  assert.equal(walkOutOf([page, figure, popStop, nestedStop, later], figure, within), later);
});

test('the card body follows each Timeline layout', () => {
  const expected: Record<string, string[][]> = {
    'compact:above': [['prompt', 'error', 'response', 'activity']],
    'compact:below': [['error', 'response', 'activity', 'prompt']],
    'one-column:above': [['prompt', 'error', 'response', 'activity', 'record']],
    'one-column:below': [['error', 'response', 'activity', 'record', 'prompt']],
    'two-columns:above': [['prompt', 'error', 'response', 'activity'], ['record']],
    'two-columns:below': [['error', 'response', 'activity', 'prompt'], ['record']],
  };
  for (const cardLayout of CARD_LAYOUTS) {
    for (const promptPosition of PROMPT_POSITIONS) {
      const name = `${cardLayout}:${promptPosition}`;
      assert.deepEqual(
        cardBodyColumns({ ...DEFAULT_TIMELINE_LAYOUT, cardLayout, promptPosition }, true),
        expected[name],
      );
      assert.deepEqual(
        cardBodyColumns({ ...DEFAULT_TIMELINE_LAYOUT, cardLayout, promptPosition }, false),
        expected[`compact:${promptPosition}`],
      );
    }
  }
});

// Draw the host-built commit fixtures with group headings only for multiple groups.
test('the commits record draws every case of its fixture matrix', () => {
  const cards = commitRecordCards();
  const rowsOf = (name: CommitRecordCase) => cards[name].commits as unknown as CommitRowView[];
  const heading = (name: CommitRecordCase) =>
    cards[name].chips.find((chip) => chip.metric === 'commits')?.detailList?.heading;
  const drawn = (name: CommitRecordCase) => {
    const grouping = groupCommitRows(rowsOf(name));
    return grouping.single
      ? grouping.groups[0].rows.map((commit) => h(CommitRow, { cardKey: 'k', commit, post: () => {} }))
      : h(CommitGroups, { cardKey: 'k', groups: grouping.groups, post: () => {} });
  };
  const texts = (name: CommitRecordCase, part: string) =>
    findAll(drawn(name), (node) => (node.props?.class ?? '').split(' ').includes(part)).map(drawnText);
  assert.equal(heading('missing'), undefined, 'a turn with no commits drew a Commits record');
  assert.deepEqual(texts('recordedZero', 'commitnums'), ['+0 −0'], 'a commit that moved no line drew no +0 −0');
  assert.deepEqual(texts('positive', 'commitnums'), ['+201 −29']);
  assert.deepEqual(texts('partial', 'commitnums'), ['+42']);
  assert.deepEqual(
    texts('longest', 'name').map((subject) => subject.length),
    [83, 83, 69],
    'the longest subject did not reach the row whole',
  );
  assert.deepEqual(texts('longest', 'commitmakerlink'), [`Open ${LONGEST_MAKER} session`]);
  assert.equal(heading('common')?.fact, '· on main');
  assert.deepEqual(texts('common', 'commitmakerword'), ['made by']);
  // The merged branch carries its arrival. The nested repository prefixes its own heading.
  assert.equal(heading('grouped')?.fact, undefined, 'a grouped record named one branch on its heading');
  assert.deepEqual(texts('grouped', 'commitgroupname'), ['ship/commit-record-repairs', 'main']);
  assert.deepEqual(texts('grouped', 'commitgrouprepo'), ['.claude/plans\u00a0·']);
  assert.deepEqual(texts('grouped', 'dim'), [], 'a merge its branch explains drew as a row');
  assert.deepEqual(texts('fallback', 'commitgroupname'), ['ship/commit-record-repairs', 'main', 'main']);
  assert.deepEqual(texts('fallback', 'dim'), ['merged in']);
  assert.deepEqual(texts('detached', 'commitgroupname'), ['detached commit', 'main']);
  assert.equal(heading('worktree')?.fact, '· on fix/rail-pin\u00a0· in worktree rail-review');
  assert.deepEqual(texts('makerWithoutSession', 'commitmakername'), ['Read the reflog']);
  assert.deepEqual(texts('makerWithoutSession', 'commitmakerlink'), []);
  assert.deepEqual([heading('landingOnly')?.label, heading('landingOnly')?.fact], ['1 merged', '· on main']);
  assert.deepEqual(texts('landingOnly', 'dim'), ['merged in']);
  const run = groupCommitRows(rowsOf('manyGroups'));
  assert.equal(heading('manyGroups')?.label, '14 commits\u00a0· 6 merged');
  assert.deepEqual(
    [run.groups.length, run.groups.filter((group) => group.arrival).length],
    [7, 6],
    'the run did not group into six merged branches and the plans repository',
  );
  // The turn spans two branches. The subagent record names its single branch beside the figure.
  assert.equal(heading('subagentRecord')?.fact, undefined);
  const child = cards.subagentRecord.agents?.[0] as unknown as AgentRowView;
  const figure = child.figures.find((one) => one.metric === 'commits');
  assert.ok(figure, 'the subagent row drew no commits figure');
  const record = agentFigureRecord(figure, 'k', [], rowsOf('subagentRecord'), {
    name: child.description,
    session: child.sessionId,
  })?.();
  assert.equal(
    record?.heading?.fact,
    '· on ship/subagent-evidence-b',
    'the subagent record does not name its one branch',
  );
  assert.equal(record?.rows?.kind === 'commits' ? record.rows.commits.length : 0, 2);
});

test('a subagent record of one merged branch names the merge on its heading', () => {
  const rows = [
    {
      kind: 'commit',
      key: 'commit:1234567',
      sha: '1234567',
      subject: 'Write it',
      repository: null,
      branch: 'topic',
      headKind: 'branch',
      madeBySession: null,
      dir: 'c:/repo',
      where: null,
      detail: 'Write it',
      added: 1,
      removed: 0,
      at: 1,
      absolute: '2:26 PM',
    },
    {
      kind: 'landing',
      key: 'landing:1',
      sha: '89abcde',
      subject: 'Merge topic',
      repository: null,
      branch: 'main',
      headKind: 'branch',
      madeBySession: null,
      dir: 'c:/repo',
      where: null,
      detail: 'Merge topic',
      added: null,
      removed: null,
      at: 2,
      absolute: '2:30 PM',
      mergedBranch: 'topic',
      landingTarget: 'main',
    },
  ] as CommitRowView[];
  const record = agentFigureRecord(
    {
      metric: 'commits',
      compactLabel: '1 commit',
      shas: ['1234567', '89abcde'],
      record: { heading: { label: '1 commit' }, layout: 'commits', entries: [] },
    },
    'k',
    [],
    rows,
  );
  assert.deepEqual(record?.().heading, {
    label: '1 commit',
    fact: '· on topic',
    factArrival: {
      title: "Merged into main at 2:30 PM, as 89abcde, which holds this branch's work under a new hash: Merge topic",
      spoken: ' into main at 2:30 PM, as 89abcde',
    },
  });
});

test('nested printed commits become clickable only after the owning repository resolves', async () => {
  const one = turn({ commits: [] });
  recordCommits(one, '[main abc1234] Printed subject', 1, {
    command: "& 'C:/tools/bash.exe' -c 'git -C C:/notes commit -m first; git -C C:/plans commit -q -m second'",
    shell: 'powershell',
    cwd: 'C:/repo',
    at: 0,
  });
  const posts: unknown[] = [];
  const drawn = () =>
    h(CommitRow, { cardKey: 'card-1', commit: commitCard(one.commits[0], 1), post: (message) => posts.push(message) });
  assert.equal(
    findNode(drawn(), (node) => node.props?.class === 'sha editor-link'),
    null,
  );
  const full = 'abc1234' + '1'.repeat(33);
  const commits = new RepositoryCommits(
    {
      async run(dir, args) {
        if (args.includes('--git-common-dir')) return `${dir}/.git\n${dir}/.git\n${dir}\n`;
        if (args[0] === 'rev-parse') return dir === 'c:/notes' ? full : '';
        return `\x1e${full}\x002026-09-02T04:08:19Z\x00Printed subject\n`;
      },
    },
    () => {},
  );
  commits.apply([one], ['C:/repo']);
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
  commits.apply([one], ['C:/repo']);
  const button = findNode(drawn(), (node) => node.props?.class === 'sha editor-link');
  assert.ok(button?.props);
  for (const modifiers of [
    { ctrlKey: false, metaKey: false },
    { ctrlKey: true, metaKey: false },
    { ctrlKey: false, metaKey: true },
  ]) {
    (button.props.onClick as (event: unknown) => void)({ ...modifiers, stopPropagation() {}, preventDefault() {} });
  }
  assert.deepEqual(
    posts,
    [false, true, true].map((beside) => ({
      type: 'openCommit',
      key: 'card-1',
      sha: 'abc1234',
      dir: 'c:/notes',
      beside,
    })),
  );
});

test('commit buttons open complete printed identities behind identical display hashes', () => {
  const one = turn({ commits: [] });
  const hashes = ['abc12345' + '1'.repeat(32), 'abc12345' + '2'.repeat(32)];
  recordCommits(one, hashes.map((sha) => `[main ${sha}] Printed`).join('\n'), 1, {
    command: 'git commit -m x',
    cwd: 'C:/repo',
    at: 0,
  });
  one.commits.forEach((commit, index) => {
    commit.dir = ['C:/first', 'C:/second'][index];
  });
  const cards = one.commits.map((c) => commitCard(c, 1, 'Worker', 'child'));
  assert.deepEqual(
    cards.map((card) => card.madeBySession),
    ['child', 'child'],
  );
  assert.notEqual(cards[0].key, cards[1].key);
  const posts: unknown[] = [];
  for (const card of cards) {
    const button = findNode(
      h(CommitRow, { cardKey: 'k', commit: card, post: (message) => posts.push(message) }),
      (node) => node.props?.class === 'sha editor-link',
    );
    assert.ok(button?.props);
    (button.props.onClick as (event: unknown) => void)({ ctrlKey: false, metaKey: false, stopPropagation() {} });
  }
  assert.deepEqual(
    posts,
    hashes.map((sha, index) => ({
      type: 'openCommit',
      key: 'k',
      sha,
      dir: ['C:/first', 'C:/second'][index],
      beside: false,
    })),
  );
});

// A finished turn whose head opens, with the clock times a host update carries.
function headCard(overrides: Partial<CardView> = {}): CardView {
  return {
    kind: 'turn',
    key: 'head-card',
    sessionId: 'head-session',
    status: 'done',
    statusWord: 'finished',
    at: 1_000,
    startedAt: 1_000,
    endedAt: 2_000,
    relative: '6 hours ago',
    absolute: '5:01 AM',
    lastRelative: '6 hours ago',
    lastAbsolute: '5:10 AM',
    duration: '9m',
    durationWord: 'ran in',
    durationDetail: 'Started 5:01 AM',
    label: 'Turn finished, 6 hours ago, ran in 9m, started 5:01 AM, Claude opus high',
    headline: 'Wrote the change',
    errorText: 'The run stopped',
    agent: 'Claude',
    model: 'opus',
    effort: 'high',
    chips: [],
    ...overrides,
  } as CardView;
}

// Draw cards through the interactive renderer the timeline uses. `everyOpen` says whether every shown turn is open.
function drawHeads(
  doc: FakeDocument,
  everyOpen: { value: boolean },
  cardLayout: CardLayout = 'compact',
  expanded = false,
  platform = 'Win32',
  onDetail: (detail: StatDetailList) => void = () => {},
  response: () => ResponseTexts = () => 'latest',
  onAnnotate: () => void = () => {},
) {
  const noop = () => {};
  const renderer = createCardRenderer({
    platform,
    post: noop,
    layout: () => ({ cardLayout, promptPosition: 'above', response: response() }),
    statDetails: {
      mount: () => noop,
      update: (_node: unknown, _stat: unknown, detail: StatDetailList) => onDetail(detail),
    },
    read: { subscribe: () => noop, isRead: () => true, canMark: () => false, mark: noop, markMany: () => false },
    comments: {
      subscribe: () => noop,
      connectCard: noop,
      writeContext: noop,
      renderAnnotations: onAnnotate,
      beforeRecordRowsFold: noop,
      recordRowsChanged: onAnnotate,
      refreshSelection: noop,
      headTitle: (card: CardView) => card.statusWord,
    },
  } as never);
  const draw = async (card: CardView) => {
    const host = doc.createElement('div');
    await act(() =>
      renderer.draw(host as unknown as CardHost, card, {
        isExpanded: () => expanded,
        setExpanded: noop,
        expandedChanged: noop,
        toggleShown: noop,
        everyShownOpen: () => everyOpen.value,
      }),
    );
    return host;
  };
  return { renderer, draw };
}

// Two earlier replies, two messages and a Codex message to the reader around four tool calls. `after` puts the message to
// the reader after the final answer. `marked` adds an answer that is not a reply.
function spokenTurn(
  overrides: { status?: 'done' | 'running'; after?: boolean; marked?: 'repeat-notice' | 'no-response-requested' } = {},
): CardView {
  const said = (text: string, stepsBefore: number, at: number, toReader = false) => ({
    sourceId: text,
    kind: 'commentary' as const,
    text,
    at,
    stepsBefore,
    status: 'done' as const,
    ...(toReader ? { toReader: true as const } : {}),
  });
  const answer = (text: string, stepsBefore: number, at: number) => ({ text, stepsBefore, at });
  const card = toCard(
    turn({
      agent: 'codex',
      prompt: '',
      summary: 'Final answer',
      answers: [
        answer('First answer', 1, 1_000),
        ...(overrides.marked ? [{ ...answer('No response requested.', 1, 1_500), notResponse: overrides.marked }] : []),
        answer('Second answer', 2, 3_000),
        answer('Final answer', 4, 5_000),
      ],
      updates: [
        said('First note', 0, 500),
        said('Second note', 2, 2_000),
        said('Told you', overrides.after ? 4 : 3, overrides.after ? 6_000 : 4_000, true),
      ],
      stepCount: 4,
      stepKinds: ['reads', 'reads', 'reads', 'reads'],
    } as never),
    false,
    10_000,
  );
  return { ...renderedCard(card), status: overrides.status ?? 'done' } as unknown as CardView;
}

// The texts that a drawn card holds, in page order. `top` is the response, and a bubble says whether its text is whole.
function drawnTexts(host: FakeElement, card: CardView) {
  const names = new Map((card.activity ?? []).map((row) => [row.id, row.text ?? row.line]));
  const inside = (selector: string) =>
    host
      .querySelectorAll(`${selector} .actrow`)
      .filter((node) => !node.closest('.actlist')?.hasAttribute('hidden'))
      .map((node) => {
        const name = names.get(node.dataset.row) ?? '';
        if (!node.classList.contains('message')) return `step: ${name}`;
        const kind = node.classList.contains('reply') ? 'reply' : 'note';
        // A line draws its own text after the hidden time.
        return node.classList.contains('said')
          ? `${kind}: ${name}`
          : `${kind} line: ${fakeText(node.querySelector('.acttext')!.children.at(-1)!)}`;
      });
  const top = host.querySelector('.sec > .summary');
  return {
    top: top?.dataset.message ? 'message to the reader' : top ? 'response' : undefined,
    under: inside('.earliertexts'),
    activity: inside('.actlist'),
    view: host.querySelector('.actviewstate') ? 'named' : 'bare',
    pressed: host.querySelectorAll('.actcount[aria-pressed]').map((node) => node.getAttribute('aria-pressed')),
  };
}

test('the response and Activity draw each text whole once under every Response value', async () => {
  await withFakeDocument(async (doc) => {
    let value: ResponseTexts = 'latest';
    const { renderer, draw } = drawHeads(doc, { value: false }, 'compact', false, 'Win32', undefined, () => value);
    const card = spokenTurn();
    const drawn: Record<string, ReturnType<typeof drawnTexts>> = {};
    for (value of RESPONSE_TEXTS) drawn[value] = drawnTexts(await draw(card), card);
    // The list of a finished card leaves out what the response draws, and goes when nothing is left.
    assert.deepEqual(drawn, {
      latest: {
        top: 'response',
        under: [],
        activity: [
          'note: First note',
          'reply: First answer',
          'note: Second note',
          'reply: Second answer',
          'reply: Told you',
        ],
        view: 'named',
        pressed: ['false', 'false'],
      },
      replies: {
        top: 'response',
        under: ['reply: Told you', 'reply: Second answer', 'reply: First answer'],
        activity: ['note: First note', 'note: Second note'],
        view: 'named',
        pressed: ['false', 'false'],
      },
      'replies-and-messages': {
        top: 'response',
        under: [
          'reply: Told you',
          'reply: Second answer',
          'note: Second note',
          'reply: First answer',
          'note: First note',
        ],
        activity: [],
        view: 'bare',
        pressed: ['false', 'false'],
      },
    });

    // The newest entry is on top, also when it is a message to the reader. The response then draws under it, or in
    // Activity, and keeps the comment part of the response.
    const told = spokenTurn({ after: true });
    for (value of RESPONSE_TEXTS) {
      const host = await draw(told);
      const { top, under, activity } = drawnTexts(host, told);
      assert.equal(top, 'message to the reader', value);
      assert.equal(value === 'latest' ? activity.at(-1) : under[0], 'reply: Final answer', value);
      const response = host.querySelectorAll('[data-response]');
      assert.deepEqual(
        response.map((node) => [node.classList.contains('said'), node.classList.contains('answer')]),
        [[true, false]],
        value,
      );
    }

    // An answer that is not a reply stays in Activity, and the response draws what it draws without that answer.
    const marked = spokenTurn({ marked: 'repeat-notice' });
    for (value of RESPONSE_TEXTS) {
      const { under, activity } = drawnTexts(await draw(marked), marked);
      const left = 'reply: No response requested.';
      assert.deepEqual([under, activity.includes(left)], [drawn[value].under, true], value);
      assert.deepEqual(
        activity.filter((row) => row !== left),
        drawn[value].activity,
        value,
      );
    }

    // A redraw of an open card follows a changed setting.
    value = 'latest';
    const host = await draw(card);
    value = 'replies';
    await act(() => renderer.refresh(host as unknown as CardHost));
    assert.deepEqual(drawnTexts(host, card), drawn.replies);
  });
});

test('the Activity views hold the whole record beside the response', async () => {
  await withFakeDocument(async (doc) => {
    let value: ResponseTexts = 'replies-and-messages';
    let host!: FakeElement;
    // The rows that each sweep for comments finds.
    const swept: number[] = [];
    const { draw } = drawHeads(
      doc,
      { value: false },
      'compact',
      false,
      'Win32',
      undefined,
      () => value,
      () => swept.push(host?.querySelectorAll('.actlist .actrow').length ?? 0),
    );
    const card = spokenTurn();
    const all = [
      'note line: First note',
      'step: 1 earlier tool call',
      'reply line: First answer',
      'step: 1 earlier tool call',
      'note line: Second note',
      'reply line: Second answer',
      'step: 1 earlier tool call',
      'reply line: Told you',
      'step: 1 earlier tool call',
      'reply line: Final answer',
    ];
    const texts = all.filter((row) => !row.startsWith('step'));
    host = await draw(card);
    const press = (node: FakeElement | null) => act(() => node!.press());
    const action = () => host.querySelector('.actviewaction')!;
    const activity = () => drawnTexts(host, card).activity;
    const opened = drawnTexts(host, card);
    assert.deepEqual([opened.activity, opened.view], [[], 'bare']);
    swept.length = 0;
    action().focus();
    await press(action());
    assert.deepEqual(activity(), all);
    assert.deepEqual(swept, [all.length], 'the rows that a press added were not searched for comments');
    // The response draws every text, so the view that the card opened with has no list. The focus stays on the control.
    await press(action());
    assert.deepEqual(drawnTexts(host, card), opened);
    assert.equal(doc.activeElement, action());
    // The counts hold every text of their kind. The rows of the response and of a message to the reader are messages.
    await press(host.find(`activity-replies:${card.key}`));
    assert.deepEqual(activity(), ['reply line: First answer', 'reply line: Second answer']);
    await press(host.find(`activity-messages:${card.key}`));
    assert.deepEqual(activity(), texts);
    assert.deepEqual(drawnTexts(host, card).pressed, ['true', 'false']);

    // The Activity word opens the whole record of a card whose list is empty.
    const word = await draw(card);
    assert.equal(word.find(`activity:${card.key}`)!.getAttribute('aria-expanded'), 'false');
    await press(word.find(`activity:${card.key}`));
    assert.deepEqual(drawnTexts(word, card).activity, all);

    // With other values the action returns to the texts that the response leaves out.
    value = 'replies';
    const back = await draw(card);
    const first = drawnTexts(back, card);
    await press(back.querySelector('.actviewaction'));
    await press(back.querySelector('.actviewaction'));
    assert.deepEqual(drawnTexts(back, card), first);

    // A running card opens with everything.
    const running = spokenTurn({ status: 'running' });
    value = 'latest';
    assert.deepEqual(
      drawnTexts(await draw(running), running).activity,
      all.map((row, index) => (index === all.length - 1 ? row : row.replace(' line', ''))),
    );
  });
});

test('an empty reply shows only in the whole record, and each count opens the rows it counts', async () => {
  await withFakeDocument(async (doc) => {
    let value: ResponseTexts = 'latest';
    const { draw } = drawHeads(doc, { value: false }, 'compact', false, 'Win32', undefined, () => value);
    const [plain, marked] = [spokenTurn(), spokenTurn({ marked: 'no-response-requested' })];
    const line = 'reply: No response requested.';
    const counts = (host: FakeElement) => host.querySelectorAll('.actcount[aria-pressed]').map(fakeText);
    const press = (node: FakeElement | null) => act(() => node!.press());
    for (value of RESPONSE_TEXTS) {
      const [host, without] = [await draw(marked), await draw(plain)];
      assert.deepEqual(drawnTexts(host, marked), drawnTexts(without, plain), value);
      assert.deepEqual(counts(host), counts(without), value);
      for (const [kind, count] of [
        ['messages', '6 messages'],
        ['replies', '2 replies'],
      ]) {
        const button = host.find(`activity-${kind}:${marked.key}`)!;
        if (button.getAttribute('aria-pressed') === 'false') await press(button);
        const { activity } = drawnTexts(host, marked);
        assert.deepEqual([fakeText(button), activity.length], [count, parseInt(count)], `${value} ${kind}`);
        assert.ok(!activity.includes(line), `${value} ${kind}`);
      }
      // The whole record draws the reply whole, between the reply and the call that it was recorded between.
      const whole = await draw(marked);
      await press(whole.querySelector('.actviewaction'));
      const { activity } = drawnTexts(whole, marked);
      assert.equal(activity.indexOf(line), 3, value);
      assert.match(activity[2], /First answer$/);
      assert.match(activity[4], /^step: /);
    }
    const running = spokenTurn({ status: 'running', marked: 'no-response-requested' });
    const host = await draw(running);
    assert.ok(drawnTexts(host, running).activity.includes(line));
    assert.deepEqual(counts(host), ['6 messages', '2 replies']);
  });
});

test('a card whose only message is an empty reply opens without a list and leads to the whole record', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false }, 'compact', false, 'Win32');
    for (const stepCount of [0, 1]) {
      const answers = [
        { text: 'No response requested.', at: 900, stepsBefore: 0, notResponse: 'no-response-requested' },
      ];
      const stepKinds = Array<string>(stepCount).fill('reads');
      const card = renderedCard(
        toCard(turn({ prompt: '', summary: '', answers, stepCount, stepKinds } as never), false, 10_000),
      ) as unknown as CardView;
      const host = await draw(card);
      const opened = drawnTexts(host, card);
      assert.deepEqual([opened.activity, opened.view, opened.pressed], [[], 'bare', []]);
      assert.equal(host.querySelector('.actempty'), null, 'the card says that no messages were recorded');
      const all = ['reply: No response requested.', ...(stepCount ? ['step: 1 earlier tool call'] : [])];
      await act(() => host.find(`activity:${card.key}`)!.press());
      assert.deepEqual(drawnTexts(host, card).activity, all);
      // The way back is the view that the card opened with.
      await act(() => host.querySelector('.actviewaction')!.press());
      assert.deepEqual(drawnTexts(host, card), opened);
    }
  });
});

test('a turn with one reply or none draws its messages as Activity alone did', async () => {
  await withFakeDocument(async (doc) => {
    let value: ResponseTexts = 'latest';
    const { draw } = drawHeads(doc, { value: false }, 'compact', false, 'Win32', undefined, () => value);
    const spoken = (summary: string) => {
      const update = { sourceId: 'n', kind: 'commentary', text: 'A note', at: 500, stepsBefore: 0, status: 'done' };
      const answers = summary ? [{ text: summary, at: 900, stepsBefore: 1 }] : [];
      return renderedCard(
        toCard(turn({ prompt: '', summary, answers, updates: [update], stepCount: 1 } as never), false, 10_000),
      ) as unknown as CardView;
    };
    const [one, none] = [spoken('Done'), spoken('')];
    for (value of ['latest', 'replies'] as const) {
      const { under, activity, pressed } = drawnTexts(await draw(one), one);
      assert.deepEqual([under, activity, pressed], [[], ['note: A note'], ['true']], value);
    }
    // Without a reply there is nothing for a message to stand under.
    for (value of RESPONSE_TEXTS) {
      const { top, under, activity } = drawnTexts(await draw(none), none);
      assert.deepEqual([top, under, activity], [undefined, [], ['note: A note']], value);
    }
  });
});

test('a text takes the date of its time at midnight without a redraw', async () => {
  await withFakeDocument(async (doc) => {
    const response = () => 'replies' as const;
    const { renderer, draw } = drawHeads(doc, { value: false }, 'compact', false, 'Win32', undefined, response);
    const card = spokenTurn();
    const host = await draw(card);
    const later = structuredClone(card);
    for (const row of later.activity!) row.absolute = 'Yesterday, 1:00 PM';
    assert.equal(cardPrint(later), cardPrint(card), 'the new date asks for a redraw');
    const said = () => host.querySelector('.earliertexts .said')!;
    const [bubble, text] = [said(), said().querySelector('.summary')];
    renderer.refreshClock(host as unknown as CardHost, later);
    assert.equal(said().querySelector('.actglyph')!.title, 'Replied Yesterday, 1:00 PM');
    assert.equal(fakeText(said().querySelector('.saidonly')!), 'Replied, Yesterday, 1:00 PM');
    // A row that a press draws after the update takes the new time too.
    await act(() => host.querySelector('.actviewaction')!.press());
    const row = host.querySelector('.actrow.brief.reply')!;
    assert.equal(row.title, 'Replied Yesterday, 1:00 PM');
    assert.equal(fakeText(row.querySelector('.saidonly')!), 'Replied, Yesterday, 1:00 PM');
    assert.deepEqual([said() === bubble, said().querySelector('.summary') === text], [true, true]);
  });
});

test('a text that the reader opened stays open in another host, in another place and under a recorded id', async () => {
  await withFakeDocument(async (doc) => {
    let value: ResponseTexts = 'replies-and-messages';
    const { renderer, draw } = drawHeads(doc, { value: false }, 'compact', false, 'Win32', undefined, () => value);
    const card = spokenTurn();
    const whole = (host: FakeElement) =>
      host.querySelectorAll('.is-full').map((node) => node.closest('.actrow')!.dataset.row);
    const host = await draw(card);
    const id = card.activity!.find((row) => row.text === 'First note')!.id!;
    await act(() => host.find(`saidmore:${card.key}:${id}`)!.press());
    assert.deepEqual(whole(host), [id]);
    value = 'latest';
    const again = await draw(card);
    assert.deepEqual(whole(again), [id]);
    // Codex records a live message under another id.
    const swap = (text: string) => text.replaceAll(id, 'commentary:501:0');
    const recorded = JSON.parse(swap(JSON.stringify(card))) as CardView;
    await act(() =>
      renderer.draw(again as unknown as CardHost, recorded, {
        isExpanded: () => false,
        setExpanded() {},
        expandedChanged() {},
      } as never),
    );
    assert.deepEqual(whole(again), ['commentary:501:0']);
  });
});

test('a turn card draws a comment that changes right after the card mounts', async () => {
  await withFakeDocument(async (doc) => {
    const listeners = new Set<() => void>();
    const noop = () => {};
    let sweeps = 0;
    const renderer = createCardRenderer({
      post: noop,
      layout: () => ({ ...DEFAULT_TIMELINE_LAYOUT, cardLayout: 'compact', promptPosition: 'above' }),
      statDetails: { mount: () => noop, update: noop },
      read: { subscribe: () => noop, isRead: () => true, canMark: () => false, mark: noop, markMany: () => false },
      comments: {
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        connectCard: noop,
        writeContext: noop,
        renderAnnotations: () => sweeps++,
        refreshSelection: noop,
        headTitle: (card: CardView) => card.statusWord,
      },
    } as never);
    // This draw runs outside `act`, which would also run the effects that wait for a paint.
    renderer.draw(doc.createElement('div') as unknown as CardHost, headCard(), {
      isExpanded: () => true,
      setExpanded: noop,
      expandedChanged: noop,
    });
    assert.equal(sweeps, 1);
    await act(() => listeners.forEach((listener) => listener()));
    assert.equal(sweeps, 2, 'the card missed a comment change before its first paint');
  });
});

// Each titled element that is or sits under a panel hint anchor, and each panel hint anchor under a
// titled element, named by its class. Either pair opens two tooltips from one hover.
function titlesUnderHints(node: FakeElement, inHint = false, inTitle = false): string[] {
  const name = node.attributes.get('class') ?? node.tagName;
  const hinted = inHint || node.attributes.has('data-hint') || node.attributes.has('data-hint-body');
  const titled = inTitle || node.attributes.has('title');
  // An SVG title element is its parent's native tooltip.
  const own = [
    ...(hinted && (node.attributes.has('title') || node.tagName === 'title') ? [name] : []),
    ...(inTitle && node.attributes.has('data-hint') ? [`${name} in a titled element`] : []),
  ];
  return [
    ...own,
    ...node.children.flatMap((child) => (child instanceof FakeElement ? titlesUnderHints(child, hinted, titled) : [])),
  ];
}

test('nothing inside a turn, compaction or live response head with a panel hint carries a native title', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false });
    const turnHost = await draw(headCard());
    const compactionHost = await draw(
      headCard({
        kind: 'compaction',
        key: 'head-compaction',
        statusWord: 'compaction',
        relative: '2 hours ago',
        absolute: '9:00 AM',
        durationDetail: 'Compacted 9:00 AM',
        summaryHtml: '<p>What carried over</p>',
        errorText: undefined,
      }),
    );
    const liveHost = doc.createElement('div');
    await act(() =>
      render(
        h(LiveCard, {
          session: 'head-session',
          live: {
            kind: 'prompt',
            tone: 'running',
            relative: 'now',
            absolute: '5:12 AM',
            agent: 'Claude',
            model: 'opus',
            label: 'Response running',
            headline: 'Fix the hint',
            status: 'Claude is answering',
            reply: 'Working on it',
            at: 3_000,
            since: 3_000,
            files: [],
          } as unknown as ComposerLive,
          open: false,
          toggle: () => {},
          glyphs: { running: '*' },
          sendToHost: () => {},
        }),
        liveHost as unknown as HTMLElement,
      ),
    );
    for (const [name, host] of [
      ['turn', turnHost],
      ['compaction', compactionHost],
      ['live response', liveHost],
    ] as const) {
      assert.ok(host.querySelector('[data-hint]'), `the ${name} head carries no panel hint`);
      assert.deepEqual(titlesUnderHints(host), [], `the ${name} head opens a native tooltip beside its panel hint`);
    }
    assert.equal(
      compactionHost.querySelector('button.head')?.getAttribute('data-hint-detail'),
      ['compaction', 'Compacted 9:00 AM', shownTurnsDetail(false, 'Win32')].join('\n'),
    );
    const live = liveHost.querySelector('button.head');
    assert.equal(live?.getAttribute('data-hint-detail'), 'Sent 5:12 AM');
    assert.equal(live?.getAttribute('data-hint-description'), '', 'a screen reader hears the sent time twice');
  });
});

test('a fold mark points right while closed and down while open', async () => {
  await withFakeDocument(async (doc) => {
    for (const [open, shape] of [
      [false, CHEVRONS.right],
      [true, CHEVRONS.down],
    ] as const) {
      const host = doc.createElement('div');
      await act(() => render(foldMark(open), host as unknown as HTMLElement));
      assert.equal(host.querySelector('.foldmark path')?.getAttribute('d'), shape);
    }
  });
});

test('a live card head draws no agent beside a model and keeps it for a screen reader', async () => {
  await withFakeDocument(async (doc) => {
    const drawn = async (model: string, reply: string) => {
      const host = doc.createElement('div');
      await act(() =>
        render(
          h(LiveCard, {
            session: 'head-session',
            live: {
              kind: 'prompt',
              tone: 'running',
              relative: 'now',
              absolute: '5:12 AM',
              agent: 'Claude',
              model,
              label: 'Turn, now, Claude',
              headline: 'Fix the hint',
              status: 'Claude is answering',
              reply,
              at: 3_000,
              since: 3_000,
              files: [],
            } as unknown as ComposerLive,
            open: false,
            toggle: () => {},
            glyphs: { running: '*' },
            sendToHost: () => {},
          }),
          host as unknown as HTMLElement,
        ),
      );
      const textOf = (node: unknown) => (node ? fakeText(node as Parameters<typeof fakeText>[0]) : null);
      return {
        name: host.querySelector('button.head')?.getAttribute('aria-label') ?? null,
        shown: textOf(host.querySelector('.head .agent')),
        spoken: textOf(host.querySelector('.head .sr-only')),
      };
    };
    assert.deepEqual(await drawn('Opus', ''), { name: null, shown: null, spoken: 'Claude' });
    // A head that opens is a button, whose accessible name already carries the agent.
    const opens = await drawn('Opus', 'Working on it');
    assert.deepEqual([opens.shown, opens.spoken], [null, null]);
    assert.match(opens.name ?? '', /Claude/);
    assert.deepEqual(await drawn('', ''), { name: null, shown: 'Claude', spoken: null });
  });
});

// A finished turn at the commit time `absolute`. Its record lists two unlinked subagents, one without run
// detail, and a linked one. It lists a commit with a maker link, one without, and a maker-linked commit
// with no folder to open, whose detail differs from its subject.
function recordCard(absolute: string): CardView {
  const agent = (description: string, sessionId: string | null, hintDetail = '23 tools'): AgentRowView => ({
    description,
    state: 'done',
    stateWord: '',
    since: null,
    hintDetail,
    model: null,
    effort: null,
    sessionId,
    figures: [],
  });
  const commit = (sha: string, madeBy: string | null, madeBySession: string | null, dir: string | null = 'c:/repo') =>
    ({
      kind: 'commit',
      key: `commit:${sha}`,
      sha,
      subject: `Write ${sha}`,
      repository: null,
      branch: 'main',
      headKind: 'branch',
      madeBy,
      madeBySession,
      dir,
      where: null,
      detail: dir ? `Write ${sha}` : `Write ${sha}\n\nKeep one tooltip per hover`,
      added: 1,
      removed: 0,
      at: 1_500,
      absolute,
    }) as CommitRowView;
  return headCard({
    agents: [
      agent('Review the parser', null),
      agent('Sketch the quiet fold', null, ''),
      agent('Open child', 'child-session'),
    ],
    commits: [
      commit('a1b2c3d', 'Worker', 'child-session'),
      commit('e4f5a6b', null, null),
      commit('c7d8e9f', 'Worker', 'child-session', null),
    ],
  });
}

// The commit row drawn for `sha`.
function commitRowOf(host: FakeElement, sha: string): FakeElement {
  const row = host.querySelectorAll('.commitrow').find((one) => one.getAttribute('data-commit') === sha);
  assert.ok(row, `no commit row for ${sha}`);
  return row;
}

test('nothing inside a subagent row or a commit maker link carries a native title, and no titled element holds a hint', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false }, 'one-column');
    const host = await draw(recordCard('2:26 PM'));
    const rows = host.querySelectorAll('.agentrow[data-hint]');
    assert.equal(rows.length, 3, 'the subagent rows carry no panel hint');
    const stop = (row: FakeElement) => row.hasAttribute('tabIndex') || row.hasAttribute('tabindex');
    const [described, quiet] = rows;
    assert.equal(described.getAttribute('data-hint-detail'), 'Review the parser\n23 tools');
    assert.ok(stop(described), 'the unlinked row with run detail lost its Tab stop');
    assert.equal(quiet.getAttribute('data-hint-detail'), 'Sketch the quiet fold', 'the hint omits the description');
    assert.ok(!stop(quiet), 'the unlinked row without run detail gained a Tab stop');
    assert.ok(host.querySelector('.commitmakerlink[data-hint]'), 'the commit row drew no maker link');
    assert.deepEqual(titlesUnderHints(host), [], 'one hover opens a native tooltip beside a panel hint');
    const made = commitRowOf(host, 'a1b2c3d');
    const shown = 'Write a1b2c3d\nCommitted 2:26 PM';
    assert.equal(made.getAttribute('title'), null);
    assert.equal(made.querySelector('.name')?.getAttribute('title'), shown);
    assert.equal(
      made.querySelector('.commitsha')?.getAttribute('title'),
      shown,
      'a pointer over the hash shows no tooltip',
    );
    assert.equal(made.querySelector('.commitsha .commitmakerlink'), null, 'the hash tooltip covers the maker link');
    assert.equal(made.querySelector('.commitmakerlink')?.getAttribute('data-hint-detail'), shown);
    assert.equal(
      commitRowOf(host, 'e4f5a6b').getAttribute('title'),
      'Write e4f5a6b\nCommitted 2:26 PM',
      'a row without a maker link lost its title',
    );
  });
});

test('revealing a branch uses the current dates for its commits and merge without redrawing the card', async () => {
  await withFakeDocument(async (doc) => {
    const { renderer, draw } = drawHeads(doc, { value: false }, 'one-column');
    const card = recordCard('2:26 PM');
    const [sample] = card.commits!;
    const commits = Array.from({ length: 21 }, (_, index) => ({
      ...sample,
      key: 'commit:' + index,
      sha: String(index).padStart(7, '0'),
      branch: index < 20 ? 'main' : 'topic',
    }));
    card.commits = [
      ...commits,
      { ...sample, key: 'landing:1', kind: 'landing', mergedBranch: 'topic', landingTarget: 'main' },
    ];
    const host = await draw(card);
    const later = structuredClone(card);
    for (const row of later.commits!) row.absolute = 'Nov 27 2:26 PM';
    assert.equal(cardPrint(later), cardPrint(card));
    renderer.refreshClock(host as unknown as CardHost, later);
    await act(() => host.find(`commits-more:${card.key}`)!.press());
    const revealed = commitRowOf(host, '0000020');
    assert.match(fakeText(revealed.querySelector('.commitwhen')!), /Nov 27/);
    assert.match(revealed.querySelector('.commitmakerlink')!.getAttribute('data-hint-detail')!, /Nov 27/);
    assert.match(host.querySelector('[data-arrival]')!.getAttribute('title')!, /Nov 27/);
  });
});

test('a clock update rewrites the commit time in the row text titles and the maker link hint', async () => {
  await withFakeDocument(async (doc) => {
    const { renderer, draw } = drawHeads(doc, { value: false }, 'one-column');
    const host = await draw(recordCard('2:26 PM'));
    renderer.refreshClock(host as unknown as CardHost, recordCard('Nov 27 2:26 PM'));
    const made = commitRowOf(host, 'a1b2c3d');
    const shown = 'Write a1b2c3d\nCommitted Nov 27 2:26 PM';
    assert.equal(made.getAttribute('title'), null, 'the clock update gave the maker row a native title');
    const button = made.querySelector('button.sha');
    assert.ok(button, 'the hash opens no commit');
    assert.equal(button.getAttribute('title'), null, 'the hash button carries a native title');
    for (const part of ['.commitsha', '.name', '.commitnums', '.commitmakerword']) {
      assert.equal(made.querySelector(part)?.getAttribute('title'), shown, `the ${part} title kept the old time`);
    }
    assert.equal(made.querySelector('.commitmakerlink')?.getAttribute('data-hint-detail'), shown);
    // A hash with no folder to open is read-only text inside the same titled span.
    const still = commitRowOf(host, 'c7d8e9f');
    const detailed = 'Write c7d8e9f\n\nKeep one tooltip per hover\nCommitted Nov 27 2:26 PM';
    assert.equal(still.querySelector('button.sha'), null, 'a hash with no folder opens a commit');
    const text = still.querySelector('.commitsha > span.sha');
    assert.ok(text, 'the read-only hash sits outside the titled span');
    assert.equal(text.getAttribute('title'), null);
    assert.equal(still.querySelector('.commitsha')?.getAttribute('title'), detailed);
    assert.equal(still.querySelector('.commitmakerlink')?.getAttribute('data-hint-detail'), detailed);
    assert.equal(commitRowOf(host, 'e4f5a6b').getAttribute('title'), 'Write e4f5a6b\nCommitted Nov 27 2:26 PM');
    assert.deepEqual(titlesUnderHints(host), []);
  });
});

const RAIL_NOW = Date.UTC(2026, 10, 28, 11, 10);

// A rail card with every titled part: an agent word apart from its agent, unsent input, a warm
// cache, label chips and a figure with a detail.
function railCard(over: Partial<RailCardView> = {}): RailCardView {
  return {
    id: 's1',
    persisted: true,
    label: 'Fix login',
    agent: 'Claude',
    agentWord: 'run by an agent',
    relative: '5 hours ago',
    at: RAIL_NOW - 5 * 3_600_000,
    absolute: '6:10 AM',
    current: false,
    pinnedTop: false,
    archived: false,
    status: null,
    subagents: null,
    commands: null,
    runningSince: null,
    cache: { expiresAt: RAIL_NOW + 25 * 60_000, nearlyGoneAt: null, tier: '1h' },
    nameBeforeAge: '',
    nameAfterAge: '',
    unsentWord: null,
    unsentName: null,
    indicator: null,
    costDollars: null,
    costAtLeast: false,
    cacheExpiryCount: null,
    cacheExpiryAtLeast: false,
    labels: ['release', 'perf'],
    labelChips: ['release'],
    labelsMore: '+1',
    unread: false,
    newestTurnAt: null,
    menuSection: 'today',
    ...over,
  };
}

// Draw one session list row through the real row renderer, read-only so it draws no row actions.
function drawRailRow(
  doc: FakeDocument,
  card: RailCardView,
  density: RailRowProps['density'],
  host = doc.createElement('ul'),
): FakeElement {
  const props = {
    card,
    stats: [{ metric: 'cost', compactLabel: '$1.20', detail: 'Estimated at list prices' }],
    bucket: 'today',
    view: false,
    repeat: false,
    owner: {},
    options: { readOnly: true, platform: 'Win32', words: CARD_ACTIONS, showSession() {} },
    now: RAIL_NOW,
    density,
    labelsOpen: null,
    menuContext: '',
    contextClasses: {},
  } as unknown as RailRowProps;
  render(h(RailRow, props), host as unknown as Element);
  return host;
}

// A row in either density can open the hover box, so none of its parts may open a native tooltip beside it.
test('nothing inside a session list row carries a native title', async () => {
  await withFakeDocument(async (doc) => {
    const rows = {
      'compact idle': drawRailRow(doc, railCard(), 'compact'),
      'compact failed with unsent input': drawRailRow(
        doc,
        railCard({ status: 'failed', unsentWord: 'unsent', unsentName: 'unsent prompt' }),
        'compact',
      ),
      'compact running': drawRailRow(
        doc,
        railCard({ status: 'running', runningSince: RAIL_NOW - 31 * 60_000 }),
        'compact',
      ),
      'comfortable subagents': drawRailRow(
        doc,
        railCard({ status: 'subagents', subagents: 2, unsentWord: 'unsent', unsentName: 'unsent prompt' }),
        'comfortable',
      ),
      'comfortable idle with unsent input': drawRailRow(
        doc,
        railCard({ unsentWord: 'unsent', unsentName: 'unsent prompt' }),
        'comfortable',
      ),
      'comfortable background': drawRailRow(doc, railCard({ status: 'background', commands: 1 }), 'comfortable'),
    };
    for (const [name, host] of Object.entries(rows)) {
      assert.ok(host.querySelector('.railcard[data-hint-body]'), `the ${name} row carries no hover box hint`);
      assert.ok(host.querySelector('.railcache'), `the ${name} row drew no cache bolt`);
      assert.deepEqual(titlesUnderHints(host), [], `the ${name} row opens a native tooltip beside its hint`);
    }
  });
});

test('a running session list row draws and names a minute duration', async () => {
  await withFakeDocument(async (doc) => {
    const card = railCard({ status: 'running', runningSince: RAIL_NOW - 31 * 60_000 });
    const row = drawRailRow(doc, card, 'comfortable').querySelector('.railcard')!;
    assert.equal(fakeText(row.querySelector('.railstatus')!), 'running 31m');
    assert.match(row.getAttribute('aria-label') ?? '', /running for 31m/);
  });
});

test('a turn head with no panel hint keeps the native titles on its times', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false });
    const host = await draw(headCard({ errorText: undefined }));
    assert.equal(host.querySelector('.head')?.hasAttribute('data-hint'), false);
    assert.equal(host.querySelector('.when')?.getAttribute('title'), '5:10 AM');
    assert.equal(host.querySelector('.durationfact')?.getAttribute('title'), 'Started 5:01 AM');
  });
});

test('the turn head hint names its times between the status and the Shift line', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false });
    const head = (await draw(headCard())).querySelector('button.head');
    assert.equal(
      head?.getAttribute('data-hint-detail'),
      ['finished', 'Started 5:01 AM, last active 5:10 AM', shownTurnsDetail(false, 'Win32')].join('\n'),
    );
  });
});

// How often `text` occurs in what a screen reader hears on focus: the accessible name, then the description.
function spokenCount(head: FakeElement, text: string): number {
  const spoken = `${head.getAttribute('aria-label')}\n${head.getAttribute('data-hint-description')}`;
  return spoken.split(text).length - 1;
}

test('keyboard focus on a turn head hears its start and last activity times once each, before and after a clock update', async () => {
  await withFakeDocument(async (doc) => {
    const { renderer, draw } = drawHeads(doc, { value: false });
    const host = await draw(headCard());
    const head = host.querySelector('.cardheading > button.head')!;
    assert.equal(
      head.getAttribute('data-hint-description'),
      ['finished', 'Last active 5:10 AM', shownTurnsDetail(false, 'Win32')].join('\n'),
    );
    assert.equal(spokenCount(head, '5:01 AM'), 1, 'the start time');
    assert.equal(spokenCount(head, '5:10 AM'), 1, 'the last activity time');

    renderer.refreshClock(
      host as unknown as CardHost,
      headCard({
        lastAbsolute: 'Nov 27 5:10 AM',
        durationDetail: 'Started Nov 27 5:01 AM',
        label: 'Turn finished, 1 day ago, ran in 9m, started Nov 27 5:01 AM, Claude opus high',
      }),
    );
    assert.equal(
      head.getAttribute('data-hint-description'),
      ['finished', 'Last active Nov 27 5:10 AM', shownTurnsDetail(false, 'Win32')].join('\n'),
    );
    assert.equal(spokenCount(head, 'Nov 27 5:01 AM'), 1, 'the new start time');
    assert.equal(spokenCount(head, 'Nov 27 5:10 AM'), 1, 'the new last activity time');
    assert.equal(spokenCount(head, '5:01 AM'), 1, 'the old start time stays beside the new one');
    assert.equal(spokenCount(head, '5:10 AM'), 1, 'the old last activity time stays beside the new one');
  });
});

test('a host update to the turn times rewrites the head hint, and later Shift line writers keep the new time', async () => {
  await withFakeDocument(async (doc) => {
    const everyOpen = { value: false };
    const { renderer, draw } = drawHeads(doc, everyOpen);
    const host = await draw(headCard());
    const head = host.querySelector('.cardheading > button.head')!;
    const later = headCard({ lastAbsolute: 'Nov 27 5:10 AM', durationDetail: 'Started Nov 27 5:01 AM' });
    const times = 'Started Nov 27 5:01 AM, last active Nov 27 5:10 AM';
    const spoken = 'Last active Nov 27 5:10 AM';
    renderer.refreshClock(host as unknown as CardHost, later);
    assert.equal(
      head.getAttribute('data-hint-detail'),
      ['finished', times, shownTurnsDetail(false, 'Win32')].join('\n'),
    );
    assert.equal(
      head.getAttribute('data-hint-description'),
      ['finished', spoken, shownTurnsDetail(false, 'Win32')].join('\n'),
    );
    assert.equal(
      host.querySelector('.when')?.getAttribute('title'),
      null,
      'the clock update gave the time a native title',
    );
    assert.equal(
      host.querySelector('.durationfact')?.getAttribute('title'),
      null,
      'the clock update gave the duration a native title',
    );

    // A press on every shown turn opens them and redraws the head from the card it last drew. The session
    // heading then rewords the Shift lines.
    const hosts = new Map([[later.key, host as unknown as CardHost]]);
    everyOpen.value = true;
    await act(() => renderer.refresh(host as unknown as CardHost));
    syncShownLines([later], hosts, new Set([later.key]), 'Win32');
    assert.equal(
      head.getAttribute('data-hint-detail'),
      ['finished', times, shownTurnsDetail(true, 'Win32')].join('\n'),
    );
    assert.equal(
      head.getAttribute('data-hint-description'),
      ['finished', spoken, shownTurnsDetail(true, 'Win32')].join('\n'),
    );

    // Another turn closed, which rewords the Shift line without a redraw.
    everyOpen.value = false;
    syncShownLines([later], hosts, new Set(), 'Win32');
    assert.equal(
      head.getAttribute('data-hint-detail'),
      ['finished', times, shownTurnsDetail(false, 'Win32')].join('\n'),
    );
    assert.equal(
      head.getAttribute('data-hint-description'),
      ['finished', spoken, shownTurnsDetail(false, 'Win32')].join('\n'),
    );
    assert.equal(head.querySelector('.when')?.getAttribute('title'), null);
  });
});

test('the Shift line follows the platform through a draw, a clock update and a turn that opens', async () => {
  for (const [platform, enter] of [
    ['MacIntel', '\u21e7Enter'],
    ['Win32', 'Shift+Enter'],
    ['Linux x86_64', 'Shift+Enter'],
  ] as const) {
    await withFakeDocument(async (doc) => {
      const { renderer, draw } = drawHeads(doc, { value: false }, 'compact', false, platform);
      // A compaction head drawn with no time takes its line from the clock update, which puts it before the Shift line.
      const fields = { kind: 'compaction', statusWord: 'compaction', summaryHtml: '<p>What carried over</p>' } as const;
      const compaction = await draw(headCard({ ...fields, durationDetail: '' }));
      renderer.refreshClock(
        compaction as unknown as CardHost,
        headCard({ ...fields, durationDetail: 'Compacted 9:00 AM' }),
      );
      assert.equal(
        compaction.querySelector('button.head')?.getAttribute('data-hint-detail'),
        ['compaction', 'Compacted 9:00 AM', `Shift+click or ${enter} expands every shown turn`].join('\n'),
        platform,
      );

      const card = headCard();
      const host = await draw(card);
      syncShownLines([card], new Map([[card.key, host as unknown as CardHost]]), new Set([card.key]), platform);
      assert.equal(
        host.querySelector('.cardheading > button.head')?.getAttribute('data-hint-detail'),
        ['finished', 'Started 5:01 AM, last active 5:10 AM', `Shift+click or ${enter} collapses every shown turn`].join(
          '\n',
        ),
        platform,
      );
    });
  }
});

function runRow(id: string, figure: string, mix: string) {
  return {
    kind: 'run' as const,
    id,
    status: 'done' as const,
    line: '6 tool calls',
    code: '',
    figure,
    since: null,
    title: '',
    mix,
    count: 6,
    failed: figure ? 2 : 0,
    earlier: 0,
    steps: [
      {
        kind: 'step' as const,
        id: `${id}:step`,
        status: 'done' as const,
        line: 'Read a.ts',
        code: '',
        figure: '',
        since: null,
        title: '',
      },
    ],
    label: '6 tool calls',
    hintDetail: '',
  };
}

test('a run row joins its count and failure with a comma and sets the tool mix after a gap', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false }, 'compact', true);
    const host = await draw(
      headCard({
        status: 'running',
        activity: [
          runRow('run:1', '2 failed', '5 run · 1 edit'),
          runRow('run:2', '2 failed', ''),
          runRow('run:3', '', '5 run · 1 edit'),
          runRow('run:4', '', ''),
        ],
      }),
    );
    const runs = host.querySelectorAll('.actrow.run');
    assert.deepEqual(
      runs.map((row) => row.tagName),
      ['button', 'button', 'button', 'button'],
    );
    const rows = runs.map((row) => fakeText(row));
    assert.deepEqual(rows, [
      '6 tool calls, 2 failed 5 run · 1 edit',
      '6 tool calls, 2 failed',
      '6 tool calls 5 run · 1 edit',
      '6 tool calls',
    ]);
  });
});

test('the Tool calls popover rows a live call and a saved Codex edit, and notes the recorded calls alone', async () => {
  await withFakeDocument(async (doc) => {
    const call = { kind: 'tool' as const, headline: '', detail: 'a.ts', status: 'done' as const, at: 1_100 };
    const live = withLiveActivity(turn({ startedAt: 1_000, finished: false }), [
      { ...call, sourceId: 'live', name: 'Read' },
    ]);
    const saved = turn({
      agent: 'codex',
      stepCount: 1,
      stepKinds: ['edits'],
      steps: [{ ordinal: 1, name: 'apply_patch', detail: 'a.ts', at: 1_100, status: 'done' }],
    });
    for (const [subject, name, recorded] of [
      [live, 'Read', 0],
      [saved, 'apply_patch', 1],
    ] as const) {
      const details: StatDetailList[] = [];
      const { draw } = drawHeads(doc, { value: false }, 'compact', true, 'Win32', (detail) => details.push(detail));
      const { activityToolCategories, toolTally } = toCard(subject, false, 1_300);
      await draw(headCard({ activityToolCategories, toolTally, activity: [runRow('run:1', '', '')] }));
      const popover = details.find((detail) => detail.layout === 'tool-breakdown')!;
      assert.deepEqual(popover.entries, [{ label: name, value: '1' }]);
      assert.match(popover.notes![0], new RegExp(`^${recorded} recorded`));
    }
  });
});

test('the Activity summary ends a part on its separator, so a wrapped line never starts with a dot', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false }, 'compact', true);
    const host = await draw(
      headCard({
        status: 'running',
        activityCounts: ['3 messages', '2 replies'],
        activityToolCategories: [
          { key: 'reads', label: 'read', count: 61 },
          { key: 'commands', label: 'run', count: 1 },
        ],
        activity: [runRow('run:1', '', '')],
      }),
    );
    const summary = host.querySelector('.activitysec .acthead .actmix')!;
    const parts = summary.children.filter((part) => part instanceof FakeElement);
    assert.equal(parts.length, 4);
    parts.forEach((part, index) => {
      const separator = part.children.findIndex(
        (child) => (child as FakeElement).getAttribute?.('class') === 'actsummarysep',
      );
      assert.equal(separator, index < parts.length - 1 ? part.children.length - 1 : -1, `part ${index}`);
    });
    assert.equal(fakeText(summary), '3 messages, 2 replies · 61 read · 1 run');
  });
});

test('a turn head puts one space between each part it draws and no space at either end', async () => {
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false });
    const head = async (overrides: Partial<CardView>) =>
      fakeText((await draw(headCard(overrides))).querySelector('.cardheading > .head')!);
    const full = await head({ headingAgent: 'Claude', speed: 'fast' });
    assert.match(full, /\S Claude opus high fast$/);
    assert.equal(full.includes('  '), false);
    assert.equal(full.endsWith(' '), false);
    const bare = await head({ headingAgent: '', model: '', effort: '', speed: '' });
    assert.equal(bare.includes('Claude'), false);
    assert.equal(bare.includes('  '), false);
    assert.equal(bare.endsWith(' '), false);
    const modelOnly = await head({ headingAgent: '', effort: '', speed: '' });
    assert.match(modelOnly, / opus$/);
    const noModel = await head({ headingAgent: 'Claude', model: '', speed: '' });
    assert.match(noModel, / Claude high$/);
  });
});

test('an open command row colors its exact text, and a closed or one-line row draws none', async () => {
  const command = 'grep -n "x"  src';
  const colored = (node: FakeNode): string[] =>
    node instanceof FakeElement
      ? [
          ...((node.attributes.get('class') ?? '').startsWith('tok-') ? [fakeText(node)] : []),
          ...node.children.flatMap(colored),
        ]
      : [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false }, 'compact', true);
    const step = {
      kind: 'step' as const,
      id: 'step:1',
      status: 'done' as const,
      line: 'Ran',
      code: 'grep -n "x" src',
      figure: '',
      since: null,
      title: command,
      commandColors: [0, 4, 3, 4, 3, 1],
    };
    const host = await draw(headCard({ activity: [step] }));
    await act(() =>
      host
        .querySelectorAll('button')
        .find((button) => fakeText(button) === 'Show all activity')!
        .press(),
    );
    const block = () => findByClass(host, 'actfull')!;
    assert.equal(fakeText(block()), command);
    assert.deepEqual(colored(host), [], 'a closed row drew color');
    await act(() => host.querySelectorAll('.actrow.step')[0].press());
    assert.deepEqual(colored(block()), ['grep', '"x"']);
    assert.deepEqual(colored(host), ['grep', '"x"'], 'the one-line row drew color');
    assert.equal(fakeText(block()), command);
    render(null, host as unknown as Element);
  });
  vi.unstubAllGlobals();
});

test('a step row with a note opens to its command and the note, or to the note alone', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  await withFakeDocument(async (doc) => {
    const { draw } = drawHeads(doc, { value: false }, 'compact', true);
    const step = {
      kind: 'step' as const,
      status: 'failed' as const,
      figure: '',
      since: null,
      note: 'Codex rejected this command before it ran.',
    };
    const host = await draw(
      headCard({
        activity: [
          { ...step, id: 'step:1', line: 'Rejected', code: 'git push', title: 'git push', name: 'Rejected git push' },
          { ...step, id: 'step:2', line: 'Rejected command', code: '', title: '', name: 'Rejected command' },
        ],
      }),
    );
    await act(() =>
      host
        .querySelectorAll('button')
        .find((button) => fakeText(button) === 'Show all activity')!
        .press(),
    );
    const opened = () =>
      host
        .querySelectorAll('.actfull')
        .filter((box) => box.attributes.get('hidden') === undefined)
        .map(fakeText);
    assert.deepEqual(opened(), []);
    const rows = host.querySelectorAll('.actrow.step');
    await act(() => rows[1].press());
    assert.deepEqual(opened(), [step.note]);
    await act(() => rows[0].press());
    assert.deepEqual(opened(), ['git push', step.note, step.note]);
    const ids = host.querySelectorAll('.actfull').map((box) => box.getAttribute('id'));
    assert.deepEqual(
      rows.flatMap((row) => row.getAttribute('aria-controls')!.split(' ')),
      ids,
    );
    assert.equal(new Set(ids).size, 3);
    assert.deepEqual(
      rows.map((row) => row.getAttribute('aria-label')),
      ['Rejected git push', 'Rejected command'],
    );
    render(null, host as unknown as Element);
  });
  vi.unstubAllGlobals();
});

test('command colors that do not fit the text draw it plain', () => {
  assert.deepEqual(commandPieces('ab cd', [3, 2, 0]), [{ text: 'ab ' }, { text: 'cd', name: 'keyword' }]);
  for (const colors of [
    [0, 1],
    [0.5, 1, 0],
    [0, 1.5, 0],
    [-1, 1, 0],
    [0, 0, 0],
    [0, 1, 7],
    [0, 1, 0, 3, 2, 0],
  ]) {
    assert.deepEqual(commandPieces('ab cd', colors), [{ text: 'ab cd' }], String(colors));
  }
  assert.deepEqual(commandPieces('ab cd'), [{ text: 'ab cd' }]);
});
