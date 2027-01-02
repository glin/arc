import { h, render } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { ARCHIVE_GLYPH, PIN_GLYPH, sessionCount } from '../view/rail.ts';
import type { CommentRenderer } from './comments.ts';
import {
  cardHasBody,
  cardHeadingId,
  cardWords,
  shownTurnsDetail,
  type CardHost,
  type CardRenderer,
  type CardRendererOptions,
  type CardView,
} from './card.ts';
import type { StatDetailList } from './stat-detail.ts';
import { inlineText } from './inline-text.ts';
import { StatChip } from './stat-chip.ts';
import { LAYOUT_DIALOG_ID, SETTINGS_DIALOG_WORDS } from './layout-dialog.ts';
import { ROVING_SELECTOR } from './navigation.ts';
import { nativeMenuIcon, pressNativeMenu } from './native-menu.ts';
import { uncoveredBounds } from './dom.ts';

export interface SessionRow {
  id: string;
  label?: string;
  fullLabel?: string;
  startWorktree?: { name: string; path: string };
  // Saved-record status controls whether the heading offers Rename.
  persisted?: boolean;
  agent?: string;
  agentKey?: string;
  at?: number;
  relative?: string;
  when?: string;
  parent?: SessionParentView;
}

interface SessionParentView {
  id: string;
  label: string;
  relation: 'dispatched' | 'subagent' | 'reader';
}

export interface SessionStat {
  kind: string;
  label: string;
  compactLabel?: string;
  name?: string;
  metric?: string;
  detail?: string;
  detailList?: StatDetailList;
  level?: string;
  focusable?: boolean;
  added?: number;
  removed?: number;
  word?: string;
  warnings?: readonly unknown[];
}

export interface TimelineView {
  cards: CardView[];
  sessions: SessionRow[];
  // Host's displayed session identity. Omission retains the last displayed identity for navigation checks.
  showing?: string | null;
  transient?: { id: string; title?: string } | null;
  // The key of the card that follows turns that are not loaded. The footers then stand before it.
  gap?: string;
  // The newest turns of the session still load, so its cards can lack some that come later.
  loading?: boolean;
}

interface TimelineRendererOptions {
  document: Document;
  events: { window(type: string, listener: EventListenerOrEventListenerObject): void };
  list: HTMLElement;
  retained: HTMLElement;
  cardRenderer: CardRenderer;
  cardOptions: CardRendererOptions;
  open: Set<string>;
  saveOpen(): void;
  cardPrint(card: CardView): string;
  interactions: CommentRenderer;
  beforeCardDraw(host: CardHost): void;
  // The heading's native-menu context. Turns names which bulk turn entries would change something.
  rowContext(sessionId: string, persisted: boolean, turns: ShownTurns): string;
  // Closes the hint over a pressed control, so the popover the press opens is not covered.
  quietHint(target: EventTarget | null): void;
  // An archived session has no pin state. Its heading draws Unarchive in the pin's place.
  archived(sessionId: string): boolean;
  unarchive(sessionId: string): void;
  pinned(sessionId: string): boolean;
  setPinned(sessionId: string, pinned: boolean): void;
  labels(sessionId: string): string[];
  labelOpen(sessionId: string): boolean;
  filterable(): boolean;
  filterByLabel(name: string): void;
  toggleLabelEditor(sessionId: string, button: HTMLButtonElement): void;
  toggleLayoutDialog(gear: HTMLElement): void;
  footersDrawn?(nodes: readonly Node[]): void;
  // The figure that lists the bookmarks of the session, or null when it has none.
  bookmarks?(sessionId: string): SessionStat | null;
  setRoving(node: HTMLElement | null, controls?: HTMLElement[]): void;
  allControls(): HTMLElement[];
  rovingControls(controls?: HTMLElement[]): HTMLElement[];
  fallbackFocus(): HTMLElement | null;
  // Optional full-draw callback for tests. Production omits it.
  onDraw?(): void;
}

interface SessionView {
  id: string;
  title: string;
  cards: CardView[];
  row?: SessionRow;
  stats: SessionStat[];
  labels: string[];
}

// Whether some shown turn with a body is shut, and whether some is open.
export interface ShownTurns {
  shut: boolean;
  open: boolean;
}

function stableId(prefix: string, value: string): string {
  return `${prefix}-${encodeURIComponent(value)}`;
}

// Add the drawn turn count when it differs from the whole-session count.
// Compare formatted labels through sessionCount so the detail follows the chip's wording.
function withDrawnCount(chip: SessionStat, shown: number): SessionStat {
  const shownText = sessionCount(shown);
  const text = chip.compactLabel || chip.label;
  if (text === shownText) {
    return chip;
  }
  const shownDetail = `${shownText} shown.`;
  if (!chip.detailList) {
    return { ...chip, detail: [chip.detail, shownDetail].filter(Boolean).join('\n') };
  }
  const [firstLine, ...remainingLines] = (chip.detail || '').split('\n');
  const [firstEntry, ...remainingEntries] = chip.detailList.entries;
  // A label and value list takes the drawn count as one more row.
  const shownEntry: { label: string; value?: string } =
    chip.detailList.layout === 'economics' ? { label: 'Turns shown', value: String(shown) } : { label: shownDetail };
  const shownLine = shownEntry.value === undefined ? shownDetail : `${shownEntry.label}: ${shownEntry.value}`;
  return {
    ...chip,
    detail: [firstLine, shownLine, ...remainingLines].join('\n'),
    detailList: {
      ...chip.detailList,
      entries: [...(firstEntry ? [firstEntry] : []), shownEntry, ...remainingEntries],
    },
  };
}

// Lead with cost and turns. Preserve host order for the remaining figures.
function orderedStats(stats: SessionStat[], shown: number): SessionStat[] {
  const cost = stats.find((candidate) => candidate.metric === 'cost');
  const turn = stats.find((candidate) => candidate.metric === 'turns');
  const rest = stats.filter((candidate) => candidate.metric !== 'cost' && candidate.metric !== 'turns');
  return [...(cost ? [cost] : []), ...(turn ? [withDrawnCount(turn, shown)] : []), ...rest];
}

function contextWord(stats: SessionStat[]): string {
  return stats.find((candidate) => candidate.word)?.word || '';
}

function expandableKeys(cards: CardView[]): string[] {
  return cards.filter(cardHasBody).map((card) => card.key);
}

function allOpen(cards: CardView[], open: Set<string>): boolean {
  const keys = expandableKeys(cards);
  return keys.length > 0 && keys.every((key) => open.has(key));
}

function shownTurns(cards: CardView[], open: Set<string>): ShownTurns {
  const keys = expandableKeys(cards);
  return { shut: keys.some((key) => !open.has(key)), open: keys.some((key) => open.has(key)) };
}

function headingContext(session: SessionView, options: TimelineRendererOptions): string {
  return options.rowContext(session.id, session.row?.persisted === true, shownTurns(session.cards, options.open));
}

function headingLabel(session: SessionView): { label: string; hint: string; detail: string; nameDetail: string } {
  // The heading names its last activity and another starting checkout when available.
  const when = session.row?.when;
  const detail = when ? `${cardWords().lastActive} ${when}` : '';
  const hint = session.row?.fullLabel || session.row?.label || session.title;
  const context = contextWord(session.stats);
  const worktree = session.row?.startWorktree;
  return {
    hint,
    detail: [detail, worktree ? `${cardWords().startedIn} ${worktree.name}` : ''].filter(Boolean).join('\n'),
    nameDetail: [hint, detail].filter(Boolean).join('\n'),
    label: `${cardWords().session} ${hint}` + (context ? `, ${context}` : ''),
  };
}

// Opens or closes every shown turn with a body. Opening marks the drawn cards read.
// Without a direction it closes them when every one is open, and opens them otherwise.
function setShownTurns(
  cards: CardView[],
  hosts: Map<string, CardHost>,
  options: TimelineRendererOptions,
  open?: boolean,
): void {
  const keys = expandableKeys(cards);
  const shutting = open === undefined ? keys.length > 0 && keys.every((key) => options.open.has(key)) : !open;
  for (const key of keys) {
    if (shutting) {
      options.open.delete(key);
    } else {
      options.open.add(key);
    }
  }
  const marked =
    !shutting &&
    options.cardOptions.read.markMany(
      cards
        .filter((card) => cardHasBody(card) && hosts.has(card.key) && options.cardOptions.read.canMark(card))
        .map((card) => card.key),
    );
  for (const key of keys) {
    const host = hosts.get(key);
    if (host) {
      options.cardRenderer.refresh(host);
    }
  }
  options.cardOptions.comments.refreshSelection();
  if (!marked) {
    options.saveOpen();
  }
}

// Rewords the Shift line in each drawn turn head hint and description of a session after one turn
// opened or closed, without drawing the cards again.
export function syncShownLines(
  cards: CardView[],
  hosts: Map<string, CardHost>,
  open: Set<string>,
  platform: string,
): void {
  const everyOpen = allOpen(cards, open);
  const line = shownTurnsDetail(everyOpen, platform);
  const stale = shownTurnsDetail(!everyOpen, platform);
  for (const card of cards) {
    const head = hosts.get(card.key)?.querySelector<HTMLElement>('.cardheading > button.head');
    for (const name of ['hintDetail', 'hintDescription'] as const) {
      const text = head?.dataset[name];
      if (head && text?.endsWith(stale)) head.dataset[name] = text.slice(0, -stale.length) + line;
    }
  }
}

// Stroked gear for Settings. Its larger drawing keeps the strokes visible beside the menu dots.
function layoutIcon() {
  return h('svg', { class: 'sessionlayouticon', viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }, [
    h('circle', { cx: '8', cy: '8', r: '4', 'stroke-width': '2.1' }),
    h('path', {
      'stroke-width': '2.5',
      d: 'M13 8h2.2M3 8H0.8M8 3V0.8M8 13v2.2M11.54 4.46l1.55-1.55M4.46 4.46L2.91 2.91M4.46 11.54l-1.55 1.55M11.54 11.54l1.55 1.55',
    }),
  ]);
}

// Mounted pin slot redraw callbacks by session. They read current membership even while timeline content waits.
type PinRedraws = Map<string, Set<() => void>>;

// The pin slot of a heading: the pin, or Unarchive on an archived session. Both are one button, so
// focus and the roving Tab stop stay on it when the archive state changes.
// The pin's accessible name is the same set and unset, and aria-pressed announces its state.
// Unarchive is an action, so it has no aria-pressed.
function SessionPin({
  session,
  title,
  options,
  pins,
}: {
  session: string;
  title: string;
  options: TimelineRendererOptions;
  pins: PinRedraws;
}) {
  const [, setRevision] = useState(0);
  useLayoutEffect(() => {
    const redraw = () => setRevision((value) => value + 1);
    const drawn = pins.get(session) ?? new Set<() => void>();
    drawn.add(redraw);
    pins.set(session, drawn);
    return () => {
      drawn.delete(redraw);
      if (!drawn.size && pins.get(session) === drawn) {
        pins.delete(session);
      }
    };
  }, [session, pins]);
  if (options.cardOptions.readOnly) {
    return null;
  }
  const words = cardWords();
  const archived = options.archived(session);
  const pinned = options.pinned(session);
  return h(
    'button',
    {
      class: `sessionmenu sessionpin${archived ? ' is-archived' : pinned ? ' is-pinned' : ''}`,
      type: 'button',
      'data-control': `${archived ? 'sessionunarchive' : 'sessionpin'}:${session}`,
      'aria-pressed': archived ? undefined : pinned ? 'true' : 'false',
      'aria-label': `${archived ? words.unarchiveSessionHint : words.railPinHint}: ${title}`,
      'data-hint': archived ? words.unarchiveSessionHint : pinned ? words.railUnpinHint : words.railPinHint,
      'data-hint-detail': archived ? words.unarchiveSessionDetail : pinned ? undefined : words.railPinDetail,
      onClick() {
        if (archived) options.unarchive(session);
        else options.setPinned(session, !pinned);
      },
    },
    h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, h('path', { d: archived ? ARCHIVE_GLYPH : PIN_GLYPH })),
  );
}

// The row that stands where turns are not loaded. The renderer fills the node.
function GapRow({ node }: { node: HTMLElement }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    place.current?.append(node);
  }, [node]);
  return h('div', { ref: place });
}

function SessionStats({
  session,
  stats,
  shown,
  parent,
  options,
}: {
  session: string;
  stats: SessionStat[];
  shown: number;
  parent: SessionParentView | undefined;
  options: TimelineRendererOptions;
}) {
  const bookmarks = options.bookmarks?.(session);
  if (!stats.length && !parent && !bookmarks) {
    return null;
  }
  const ordered = [...orderedStats(stats, shown), ...(bookmarks ? [bookmarks] : [])];
  return h(
    'div',
    { class: 'sessionstats' },
    inlineText([
      ...ordered.map((chip, index) =>
        h(StatChip, {
          chip,
          statDetails: options.cardOptions.statDetails,
          key: chip.metric ?? index,
        }),
      ),
      parent ? h(SessionParent, { parent, options, key: 'parent' }) : null,
    ]),
  );
}

// The reader-started or delegated parent follows the heading figures. Its hint names
// the relation, and its press opens the parent session.
function SessionParent({ parent, options }: { parent: SessionParentView; options: TimelineRendererOptions }) {
  const relation = `${cardWords().sessionParentHint[parent.relation]} ${parent.label}`;
  return h(
    'button',
    {
      class: 'statchip sessionparent',
      type: 'button',
      tabIndex: -1,
      'data-control': `sessionparent:${parent.id}`,
      'data-hint': relation,
      'data-hint-detail': cardWords().sessionParentDetail,
      'aria-label': `${relation}, ${cardWords().sessionParentAction}`,
      onClick() {
        options.cardOptions.post({
          type: parent.relation === 'reader' ? 'showReaderParent' : 'showSession',
          session: parent.id,
          ...(parent.relation !== 'reader' && options.cardOptions.readOnly ? { parent: true as const } : {}),
        });
      },
    },
    inlineText([
      h('span', { class: 'sessionparentword' }, cardWords().sessionParentWord),
      h('span', { class: 'sessionparenttitle' }, parent.label),
    ]),
  );
}

function SessionLabels({ session, options }: { session: SessionView; options: TimelineRendererOptions }) {
  const button = useRef<HTMLButtonElement>(null);
  const title = session.title;
  if (options.cardOptions.readOnly && !session.labels.length) return null;
  const word = session.labels.length ? cardWords().labelOpen : cardWords().sessionLabelsAdd;
  const pressable = options.filterable();
  const labels = session.labels.map((label) =>
    pressable
      ? h(
          'button',
          {
            class: 'sessionlabel',
            type: 'button',
            tabIndex: -1,
            key: label,
            'data-label': label,
            'data-control': `sessionlabel:${label}`,
            'data-hint': label,
            'data-hint-detail': cardWords().sessionLabelFilterDetail,
            'aria-label': `${cardWords().railFilterTake} label ${label}`,
            onClick() {
              options.filterByLabel(label);
            },
          },
          label,
        )
      : h('span', { class: 'sessionlabel', title: label, key: label }, label),
  );
  const edit = h(
    'button',
    {
      class: 'sessionlabelact',
      hidden: options.cardOptions.readOnly,
      key: 'edit',
      type: 'button',
      ref: button,
      'data-session': session.id,
      'data-control': `sessionlabels:${session.id}`,
      'aria-haspopup': 'dialog',
      'aria-controls': 'labelpop',
      'aria-expanded': String(options.labelOpen(session.id)),
      'aria-label': `${word}: ${title}`,
      onClick() {
        if (button.current) {
          options.toggleLabelEditor(session.id, button.current);
        }
      },
    },
    word,
  );
  return h(
    'div',
    {
      class: 'sessionlabels',
      role: 'group',
      'aria-label': cardWords().labelOpen,
    },
    inlineText([...labels, edit]),
  );
}

function SessionLower({ session, options }: { session: SessionView; options: TimelineRendererOptions }) {
  return h('div', { class: 'sessionlower' }, h(SessionLabels, { session, options }));
}

type CardRedraws = Map<string, (card: CardView, print: string) => void>;

function CardMount({
  card,
  print,
  options,
  hosts,
  redraws,
  toggles,
  onOpenChange,
}: {
  card: CardView;
  print: string;
  options: TimelineRendererOptions;
  hosts: Map<string, CardHost>;
  redraws: CardRedraws;
  toggles: ShownToggles;
  onOpenChange(): void;
}) {
  const host = useRef<CardHost>(null);
  const drawn = useRef(card);
  const drawnPrint = useRef<string | null>(null);
  drawn.current = card;
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) {
      return undefined;
    }
    hosts.set(card.key, node);
    const publish = (next: CardView, nextPrint: string) => {
      drawn.current = next;
      drawnPrint.current = nextPrint;
      if (node.firstChild) options.beforeCardDraw(node);
      options.cardRenderer.draw(node, next, {
        isExpanded: () => options.open.has(card.key),
        setExpanded(expanded) {
          if (expanded) {
            options.open.add(card.key);
          } else {
            options.open.delete(card.key);
          }
          options.saveOpen();
          onOpenChange();
        },
        expandedChanged: onOpenChange,
        toggleShown() {
          toggles.get(card.sessionId)?.toggle();
        },
        everyShownOpen: () => toggles.get(card.sessionId)?.everyOpen() ?? false,
      });
      options.cardRenderer.refreshClock(node, next);
    };
    redraws.set(card.key, publish);
    if (drawnPrint.current !== print) publish(card, print);
    return undefined;
  });
  useLayoutEffect(() => {
    if (host.current) {
      options.cardRenderer.refreshClock(host.current, drawn.current);
    }
  });
  useLayoutEffect(
    () => () => {
      const node = host.current;
      if (node) {
        hosts.delete(card.key);
        redraws.delete(card.key);
        options.cardRenderer.remove(node);
      }
    },
    [],
  );
  const common = {
    ref: host,
    class: card.kind === 'compaction' ? 'compaction' : `turn ${card.status}`,
    'data-key': card.key,
    'data-session': card.sessionId,
    'aria-labelledby': cardHeadingId(card.key),
  };
  return card.kind === 'compaction' ? h('section', common) : h('article', common);
}

type HeadingRedraws = Map<string, Set<(stats?: SessionStat[], card?: CardView) => void>>;

// The bulk turn press of each mounted session heading, which reads the heading's current cards.
interface ShownToggle {
  toggle(open?: boolean): void;
  everyOpen(): boolean;
  turns(): ShownTurns;
}
type ShownToggles = Map<string, ShownToggle>;

function headingPrint(session: SessionView, options: TimelineRendererOptions): string {
  return JSON.stringify([
    session.id,
    session.title,
    session.row,
    session.stats,
    session.labels,
    headingLabel(session),
    headingContext(session, options),
    options.archived(session.id),
    options.pinned(session.id),
    options.labelOpen(session.id),
    options.filterable(),
    options.bookmarks?.(session.id),
  ]);
}

function SessionHeading({
  session: supplied,
  options,
  hosts,
  headings,
  pins,
  toggles,
}: {
  session: SessionView;
  options: TimelineRendererOptions;
  hosts: Map<string, CardHost>;
  headings: HeadingRedraws;
  pins: PinRedraws;
  toggles: ShownToggles;
}) {
  const [, setRevision] = useState(0);
  const source = useRef(supplied);
  const current = useRef(supplied);
  if (source.current !== supplied) {
    source.current = supplied;
    current.current = supplied;
  }
  const session = current.current;
  const heldFocus = useRef<HTMLElement | null>(null);
  const heldControls = useRef<HTMLElement[] | null>(null);
  const heldStop = useRef<HTMLElement | null>(null);
  const print = useRef('');
  print.current = headingPrint(session, options);
  useLayoutEffect(() => {
    const redraw = (stats?: SessionStat[], card?: CardView) => {
      if (card) {
        const index = current.current.cards.findIndex((candidate) => candidate.key === card.key);
        if (index < 0) return;
        current.current.cards[index] = card;
      }
      const next = { ...current.current, stats: stats ?? current.current.stats, labels: options.labels(supplied.id) };
      const nextPrint = headingPrint(next, options);
      if (nextPrint === print.current) return;
      const active = options.document.activeElement as HTMLElement | null;
      heldFocus.current = active && row.current?.contains(active) ? active : null;
      heldControls.current = Array.from(row.current?.querySelectorAll<HTMLElement>(ROVING_SELECTOR) ?? []);
      heldStop.current = heldControls.current.find((node) => node.tabIndex === 0) ?? null;
      current.current = next;
      print.current = nextPrint;
      setRevision((value) => value + 1);
    };
    const mounted = headings.get(supplied.id) ?? new Set();
    mounted.add(redraw);
    headings.set(supplied.id, mounted);
    return () => {
      mounted.delete(redraw);
      if (!mounted.size) headings.delete(supplied.id);
    };
  }, [supplied.id, options, headings]);
  const button = useRef<HTMLButtonElement>(null);
  const headingId = stableId('session-heading', session.id);
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const prior = heldControls.current;
    heldControls.current = null;
    if (!prior) return;
    const local = Array.from(row.current?.querySelectorAll<HTMLElement>(ROVING_SELECTOR) ?? []);
    const priorStop = heldStop.current;
    heldStop.current = null;
    if (
      local.length === prior.length &&
      local.every((node, index) => node === prior[index]) &&
      (!priorStop || priorStop.tabIndex === 0)
    ) {
      heldFocus.current = null;
      return;
    }
    const controls = options.allControls();
    const visible = options.rovingControls(controls);
    const active = options.document.activeElement as HTMLElement | null;
    const held = heldFocus.current;
    const displaced = held && active !== held && (!active || active === options.document.body || !active.isConnected);
    const fallback = displaced
      ? held.isConnected
        ? held
        : row.current?.querySelector<HTMLElement>('.sessionlabelact')
      : null;
    const stop =
      fallback ||
      (active && visible.includes(active) ? active : null) ||
      (priorStop && visible.includes(priorStop)
        ? priorStop
        : priorStop
          ? row.current?.querySelector<HTMLElement>('.sessionlabelact')
          : null) ||
      visible.find((node) => node.tabIndex === 0) ||
      visible[0] ||
      null;
    options.setRoving(stop, controls);
    if (displaced) fallback?.focus({ preventScroll: true });
    heldFocus.current = null;
  });
  const state = headingLabel(session);
  const turns = session.cards.filter((card) => card.kind !== 'compaction');
  const title = session.title;
  useLayoutEffect(() => {
    const reconcile = () => {
      if (row.current) {
        row.current.dataset.vscodeContext = headingContext(current.current, options);
      }
      setRevision((value) => value + 1);
    };
    const unsubscribe = options.cardOptions.read.subscribe(reconcile);
    reconcile();
    return unsubscribe;
  }, [session.id, session.row?.persisted, options]);
  useLayoutEffect(() => {
    const own: ShownToggle = {
      toggle(open) {
        setShownTurns(current.current.cards, hosts, options, open);
        setRevision((value) => value + 1);
      },
      everyOpen: () => allOpen(current.current.cards, options.open),
      turns: () => shownTurns(current.current.cards, options.open),
    };
    toggles.set(supplied.id, own);
    return () => {
      if (toggles.get(supplied.id) === own) toggles.delete(supplied.id);
    };
  }, [supplied.id, options, hosts, toggles]);
  // Every heading draw follows a change in which shown turns are open, so the Shift lines follow it here.
  useLayoutEffect(() => {
    syncShownLines(current.current.cards, hosts, options.open, options.cardOptions.platform);
  });
  // A press on the name pins the whole name open in the figure popover, where it scrolls and selects.
  const worktree = session.row?.startWorktree;
  const nameList: StatDetailList | null = worktree
    ? {
        actions: true,
        entries: [],
        nameWorktree: {
          ...worktree,
          label: cardWords().startedIn,
          open() {
            options.cardOptions.post({ type: 'openDirectory', path: worktree.path });
          },
        },
      }
    : null;
  useLayoutEffect(() => {
    const node = button.current;
    return node ? options.cardOptions.statDetails.mount(node, true, true) : undefined;
  }, [options]);
  useLayoutEffect(() => {
    if (button.current) options.cardOptions.statDetails.update(button.current, state.nameDetail, nameList);
  });
  return h(
    'div',
    {
      class: options.archived(session.id) ? 'sessionrow is-archived' : 'sessionrow',
      ref: row,
      'data-session': session.id,
      'data-vscode-context': headingContext(session, options),
    },
    [
      h('h2', { class: 'sessionheading', id: headingId }, [
        h(
          'button',
          {
            class: 'session',
            ref: button,
            'data-hint': state.hint,
            'data-hint-detail': state.detail || undefined,
            'data-hint-lines': worktree ? '' : undefined,
            'data-hint-kind': 'name',
            'data-control': `session:${session.id}`,
            'aria-label': state.label,
            onClick(event: MouseEvent) {
              options.quietHint(event.currentTarget);
            },
          },
          h('span', { class: 'name' }, title),
        ),
        h(SessionPin, { session: session.id, title, options, pins }),
        h(
          'button',
          {
            class: 'sessionmenu',
            'data-control': `sessionmenu:${session.id}`,
            'aria-haspopup': 'menu',
            'aria-label': `${cardWords().sessionActions}: ${title}`,
            'data-hint': cardWords().sessionActions,
            onClick: pressNativeMenu,
          },
          nativeMenuIcon(),
        ),
        // Every session heading opens the shared Settings dialog. The dialog marks its opener expanded.
        h(
          'button',
          {
            class: 'sessionmenu sessionlayout',
            type: 'button',
            'data-control': `sessionlayout:${session.id}`,
            'aria-haspopup': 'dialog',
            'aria-controls': LAYOUT_DIALOG_ID,
            'aria-expanded': 'false',
            'aria-label': SETTINGS_DIALOG_WORDS.title,
            'data-hint': SETTINGS_DIALOG_WORDS.title,
            'data-hint-detail': options.cardOptions.readOnly
              ? SETTINGS_DIALOG_WORDS.savedHintDetail
              : SETTINGS_DIALOG_WORDS.hintDetail,
            onClick(event: MouseEvent) {
              options.toggleLayoutDialog(event.currentTarget as HTMLElement);
            },
          },
          layoutIcon(),
        ),
        session.row?.when ? h('span', { class: 'sr-only' }, session.row.when) : null,
      ]),
      h(SessionStats, {
        session: session.id,
        stats: session.stats,
        shown: turns.length,
        parent: session.row?.parent,
        options,
      }),
      h(SessionLower, { session, options }),
    ],
  );
}

function Session({
  session,
  options,
  hosts,
  redraws,
  prints,
  pins,
  headings,
  toggles,
  gap,
}: {
  gap: { key: string; node: HTMLElement } | undefined;
  session: SessionView;
  options: TimelineRendererOptions;
  hosts: Map<string, CardHost>;
  redraws: CardRedraws;
  prints: Map<string, string>;
  pins: PinRedraws;
  headings: HeadingRedraws;
  toggles: ShownToggles;
}) {
  const redrawHeading = () => headings.get(session.id)?.forEach((redraw) => redraw());
  return h(
    'section',
    {
      class: 'sessionsection',
      'data-session': session.id,
      'aria-labelledby': stableId('session-heading', session.id),
    },
    [
      h(SessionHeading, { session, options, hosts, pins, headings, toggles }),
      h('div', { class: 'group', id: stableId('session-turns', session.id), 'data-session': session.id }, [
        h('div', { class: 'transientcards', 'data-session': session.id }),
        ...session.cards.flatMap((card) => [
          gap?.key === card.key ? h(GapRow, { node: gap.node, key: 'gap' }) : null,
          h(CardMount, {
            card,
            print: prints.get(card.key) || '',
            options,
            hosts,
            redraws,
            toggles,
            onOpenChange: redrawHeading,
            key: card.key,
          }),
        ]),
      ]),
    ],
  );
}

function Timeline({
  sessions,
  options,
  hosts,
  redraws,
  prints,
  pins,
  headings,
  toggles,
  gap,
}: {
  gap: { key: string; node: HTMLElement } | undefined;
  sessions: SessionView[];
  options: TimelineRendererOptions;
  hosts: Map<string, CardHost>;
  redraws: CardRedraws;
  prints: Map<string, string>;
  pins: PinRedraws;
  headings: HeadingRedraws;
  toggles: ShownToggles;
}) {
  return h(
    'div',
    { class: 'timeline-tree' },
    sessions.map((session) =>
      h(Session, {
        session,
        options,
        hosts,
        redraws,
        prints,
        pins,
        headings,
        toggles,
        gap,
        key: session.id,
      }),
    ),
  );
}

function sessionsOf(
  view: TimelineView,
  stats: Record<string, SessionStat[]>,
  options: TimelineRendererOptions,
  rows: ReadonlyMap<string, SessionRow>,
): SessionView[] {
  const order: string[] = [];
  const cards = new Map<string, CardView[]>();
  for (const card of view.cards) {
    if (!cards.has(card.sessionId)) {
      order.push(card.sessionId);
      cards.set(card.sessionId, []);
    }
    cards.get(card.sessionId)!.push(card);
  }
  if (view.transient && !cards.has(view.transient.id)) {
    order.unshift(view.transient.id);
    cards.set(view.transient.id, []);
  }
  return order.map((id) => ({
    id,
    title:
      cards.get(id)?.[0]?.sessionTitle || (view.transient?.id === id ? view.transient.title : undefined) || 'Session',
    cards: cards.get(id)!,
    row: rows.get(id),
    stats: stats[id] || [],
    labels: options.labels(id),
  }));
}

// Each `top` is a window coordinate. In the place of a session it is the distance to the top of the uncovered area.
interface ReadingAnchor {
  key: string;
  top: number;
  // The rows, their opened text and the response blocks that the reader sees, topmost first. None when the top of the
  // card shows.
  rows: ReadingRow[];
}

interface ReadingRow {
  // Absent in the place of a session that the page no longer shows.
  node?: HTMLElement;
  // The row or the text that it opens, or the reply that holds the block. A lone response has none.
  id?: string;
  // The number of the reply in its turn, and of the block in the reply.
  block?: { reply: number; index: number };
  top: number;
}

// A row keeps its id when a draw rebuilds it, and so does the text that it opens.
const placeId = (node: HTMLElement): string | undefined => (node.matches('.actfull') ? node.id : node.dataset.row);

// A later reply moves the blocks of the newest one from the top of the response to a bubble. Finds the same block, or
// the whole bubble when its bound cuts the block off. A reply whose id changed, or that had none, keeps its number.
const drawnBlock = (
  host: HTMLElement,
  drawn: ReadonlyMap<string | undefined, HTMLElement>,
  replies: CardView['replies'] = [],
  { id, block }: ReadingRow,
): HTMLElement | undefined => {
  const known = replies.findIndex((reply) => reply.id === id);
  const at = known < 0 ? block!.reply : known;
  const blockOf = (reply: HTMLElement | null) => reply?.children[block!.index] as HTMLElement | undefined;
  if (at >= replies.length - 1) return blockOf(host.querySelector('.sec > .summary'));
  const bubble = drawn.get(replies[at].id);
  const found = bubble && blockOf(bubble.querySelector('.saidtext > .summary'));
  const cut = found?.closest('.saidtext')!.getBoundingClientRect().bottom;
  return found && found.getBoundingClientRect().top < cut! ? found : bubble;
};

interface SelectionPoint {
  key: string;
  offset: number;
  node: Node;
  nodeOffset: number;
}
interface HeldSelection {
  anchor: SelectionPoint;
  focus: SelectionPoint;
}

function cardForNode(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return element?.closest<HTMLElement>('[data-key]') || null;
}

function textOffset(document: Document, host: HTMLElement, node: Node, offset: number): number {
  const before = document.createRange();
  before.selectNodeContents(host);
  before.setEnd(node, offset);
  return before.cloneContents().textContent?.length || 0;
}

function pointAt(document: Document, host: HTMLElement, offset: number): { node: Node; offset: number } {
  const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let left = Math.max(0, offset);
  let node = walk.nextNode();
  while (node) {
    const length = node.textContent?.length || 0;
    if (left <= length) {
      return { node, offset: left };
    }
    left -= length;
    node = walk.nextNode();
  }
  return { node: host, offset: host.childNodes.length };
}

export interface TimelineRenderer {
  settled(): boolean;
  // The next draw shows this session. When the page showed another one, this keeps the place of the reader there and
  // goes to the top. The first draw that holds the card of the place of this session then returns to it, unless a jump
  // takes the reader to a turn.
  enter(session: string | null, jumping: boolean): void;
  // The reader pressed, typed or scrolled, which drops a place that no draw reached yet.
  acted(): void;
  refreshLayout(): void;
  drawRowContext(session: string): void;
  // Opens or closes every shown turn of a drawn session, the way a Shift press on its turn head does.
  setShownTurns(session: string, open: boolean): void;
  refreshHeadings(stats?: Record<string, SessionStat[]>): void;
  update(view: TimelineView, footers?: Node[]): void;
  updateCard(session: string, card: CardView): boolean;
  updateCards(cards: readonly CardView[]): boolean;
  showForeign(nodes: Node[], footers?: Node[], retained?: TimelineView, showing?: string | null): void;
  // Adopt the heading figures a host message carried, without drawing. The caller draws next.
  applyStats(stats: Record<string, SessionStat[]>): void;
  // Draw the headings again, adopting new figures when a message carried them.
  refresh(stats?: Record<string, SessionStat[]>): void;
  // Opens the drawn card with this key, puts its heading under the session heading and focuses it.
  goTo(key: string): void;
  drawn(key: string): CardView | undefined;
  // Whether a draw waits for the reader to finish a comment or a selection.
  waiting(): boolean;
  element: HTMLElement;
}

export function createTimelineRenderer(options: TimelineRendererOptions): TimelineRenderer {
  const root = options.document.createElement('div');
  root.className = 'timeline-root';
  const tree = options.document.createElement('div');
  tree.className = 'timeline-owner';
  const foreign = options.document.createElement('div');
  foreign.className = 'timeline-foreign';
  const footer = options.document.createElement('div');
  footer.className = 'timeline-footer';
  const gapNode = options.document.createElement('div');
  gapNode.className = 'timeline-gap';
  // The footers of the last draw, also while the gap row holds one of them.
  let drawnFooters: Node[] = [];
  root.append(tree, foreign, footer);
  for (const child of Array.from(options.list.children)) {
    if (child === options.retained) {
      continue;
    }
    if (child.matches('[data-startup-status]')) {
      foreign.appendChild(child);
    } else {
      child.remove();
    }
  }
  options.list.appendChild(root);

  // Session headings stick below the compact control bar. The bar shows, hides and changes height
  // without a timeline render, so its size is observed as well as measured after each render. The
  // offset includes the bar's padding and border, so the observer watches the border box.
  const refreshLayout = () => {
    const style = options.list.style;
    if (!options.retained.isConnected) {
      style.removeProperty('--session-top');
      return;
    }
    const top = `${options.retained.getBoundingClientRect().height}px`;
    if (style.getPropertyValue('--session-top') !== top) {
      style.setProperty('--session-top', top);
    }
  };
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(refreshLayout).observe(options.retained, { box: 'border-box' });
  }

  const hosts = new Map<string, CardHost>();
  const redraws: CardRedraws = new Map();
  const cardIndexes = new Map<string, number>();
  const deferredCards = new Map<string, CardView>();
  const pins: PinRedraws = new Map();
  const headings: HeadingRedraws = new Map();
  const toggles: ShownToggles = new Map();
  const renderedCards = new Map<string, CardView>();
  const renderedPrints = new Map<string, string>();
  // Latest host-supplied session figures, independent of the drawn view.
  // render and rail messages both update them. The last arrival takes precedence.
  let sessionStats: Record<string, SessionStat[]> = {};
  // The session rows by ID, and the array that they come from. The last row with an ID wins.
  let indexedSessions: readonly SessionRow[] | null = null;
  let sessionRows: ReadonlyMap<string, SessionRow> = new Map();
  let latest: TimelineView | null = null;
  let renderedShowing: string | null | undefined;
  // Where the reader left each session, for the life of the page. A session whose loaded cards show has none.
  const places = new Map<string | null | undefined, ReadingAnchor>();
  let entered: string | null | undefined;
  // The place of the entered session waits for a draw that holds its card.
  let placeWaits = false;
  // Keep replacement views and card updates separately so Activity updates cannot discard pending search results.
  let pendingView: (() => void) | null = null;
  let pendingViewReplaces = false;
  let pendingRefresh: (() => void) | null = null;
  let pendingCard: (() => void) | null = null;

  const visibleControl = (node: HTMLElement | null | undefined): node is HTMLElement =>
    !!node && node.isConnected && !node.closest('[hidden]');

  const normalizeRoving = (preferred: HTMLElement | null | undefined): HTMLElement | null => {
    const controls = options.allControls();
    const visible = options.rovingControls(controls);
    const stop = preferred && visible.includes(preferred) ? preferred : visible[0] || null;
    options.setRoving(stop, controls);
    return stop;
  };

  const sharedFallback = (): HTMLElement | null =>
    options.rovingControls().find((control) => !root.contains(control)) || options.fallbackFocus();

  const survivingTurnControl = (keys: string[], index: number): HTMLElement | null => {
    if (index < 0) {
      return null;
    }
    return (
      [...keys.slice(index + 1), ...keys.slice(0, index).reverse()]
        .map((key) => hosts.get(key)?.querySelector<HTMLElement>('.head:not(.statichead)'))
        .find(visibleControl) || null
    );
  };

  const labelFallback = (session: string | undefined, label: string | undefined): HTMLElement | null => {
    if (!session) {
      return null;
    }
    const section = Array.from(tree.querySelectorAll<HTMLElement>('section.sessionsection')).find(
      (candidate) => candidate.dataset.session === session,
    );
    if (!section) {
      return null;
    }
    const matching = label
      ? Array.from(section.querySelectorAll<HTMLElement>('button.sessionlabel')).find(
          (candidate) => candidate.dataset.label === label,
        )
      : null;
    return matching || section.querySelector<HTMLElement>('.sessionlabelact');
  };

  const readingAnchor = (): ReadingAnchor | null => {
    if (!options.document.scrollingElement?.scrollTop) {
      return null;
    }
    // A sticky heading and the Prompt box cover parts of the window, and text behind them holds no place.
    const seen = uncoveredBounds(window);
    for (const node of Array.from(tree.querySelectorAll<HTMLElement>('.turn:not(.clive), .compaction'))) {
      const box = node.getBoundingClientRect();
      if (box.bottom > seen.top && box.top < seen.bottom && node.dataset.key) {
        return { key: node.dataset.key, top: box.top, rows: box.top < seen.top ? visibleRows(node, seen) : [] };
      }
    }
    return null;
  };

  // The rows, opened text and response blocks of a card that the reader sees. A reply that arrives above them makes the
  // card longer, so the top of the card alone does not hold the place of the reader.
  const visibleRows = (card: HTMLElement, seen: { top: number; bottom: number }): ReadingAnchor['rows'] => {
    const rows: ReadingAnchor['rows'] = [];
    const replies = renderedCards.get(card.dataset.key!)?.replies;
    const newest = { id: replies?.at(-1)?.id, reply: Math.max(0, (replies?.length ?? 0) - 1) };
    for (const node of card.querySelectorAll<HTMLElement>('.actrow, .actfull, .sec > .summary > *')) {
      const { top, bottom } = node.getBoundingClientRect();
      if (top >= seen.bottom) break;
      if (bottom <= seen.top) continue;
      if (node.matches('.actrow, .actfull')) rows.push({ node, id: placeId(node), top });
      else {
        const index = Array.from(node.parentElement!.children).indexOf(node);
        rows.push({ node, id: newest.id, block: { reply: newest.reply, index }, top });
      }
    }
    return rows;
  };

  // Puts a node this far below the top of the uncovered area. The session heading covers the top of the list once it
  // sticks, which the first move can cause.
  const moveTo = (page: Element, node: HTMLElement, top = 0) => {
    for (let pass = 0; pass < 2; pass++) {
      page.scrollTop += node.getBoundingClientRect().top - uncoveredBounds(window).top - top;
    }
  };

  // Puts the topmost held row that still shows back in its place, and returns whether the card is drawn. A draw can
  // rebuild a row under another run, close the run that holds it, or move the blocks of a response. The top of the card
  // holds the place when no row is left. On a return to a session, a row or card that became too short to show there
  // goes to the top of the view.
  const restorePlace = (anchor: ReadingAnchor | null | undefined, returning = false): boolean => {
    const host = anchor && hosts.get(anchor.key);
    const page = options.document.scrollingElement;
    if (!host || !page) return false;
    // A text can have a whole row in the response and a brief one in Activity. The first one of an id is the whole one.
    const drawn = new Map(
      Array.from(host.querySelectorAll<HTMLElement>('.actrow, .actfull'), (row): [string | undefined, HTMLElement] => [
        placeId(row),
        row,
      ]).reverse(),
    );
    const replies = renderedCards.get(anchor.key)?.replies;
    let held: { node: HTMLElement; top: number } = { node: host, top: anchor.top };
    for (const row of anchor.rows) {
      const kept = row.node && host.contains(row.node) ? row.node : undefined;
      const node = kept ?? (row.block ? drawnBlock(host, drawn, replies, row) : drawn.get(row.id));
      if (node?.getClientRects().length) {
        held = { node, top: row.top };
        break;
      }
    }
    if (!returning) {
      page.scrollTop += held.node.getBoundingClientRect().top - held.top;
      return true;
    }
    moveTo(page, held.node, held.top);
    const seen = uncoveredBounds(window);
    const { top, bottom } = held.node.getBoundingClientRect();
    // The page can stop a fraction of a pixel off, which can cover a row that just showed.
    if (bottom <= seen.top - 1 || top >= seen.bottom + 1) moveTo(page, held.node);
    return true;
  };

  const acted = () => {
    placeWaits = false;
  };

  const enter = (session: string | null, jumping: boolean) => {
    const left = entered;
    entered = session;
    const page = options.document.scrollingElement;
    if (left === undefined || left === session || !page) return;
    const anchor = readingAnchor();
    if (anchor) {
      const cover = uncoveredBounds(window).top;
      const rows = anchor.rows.map((row) => ({ ...row, node: undefined, top: row.top - cover }));
      places.set(left, { ...anchor, top: anchor.top - cover, rows });
    }
    placeWaits = !jumping && places.has(session);
    page.scrollTop = 0;
  };

  const heldSelection = (): HeldSelection | null => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      return null;
    }
    const anchorHost = selection.anchorNode ? cardForNode(selection.anchorNode) : null;
    const focusHost = selection.focusNode ? cardForNode(selection.focusNode) : null;
    if (
      !anchorHost?.dataset.key ||
      !focusHost?.dataset.key ||
      !root.contains(anchorHost) ||
      !root.contains(focusHost) ||
      !selection.anchorNode ||
      !selection.focusNode
    ) {
      return null;
    }
    return {
      anchor: {
        key: anchorHost.dataset.key,
        offset: textOffset(options.document, anchorHost, selection.anchorNode, selection.anchorOffset),
        node: selection.anchorNode,
        nodeOffset: selection.anchorOffset,
      },
      focus: {
        key: focusHost.dataset.key,
        offset: textOffset(options.document, focusHost, selection.focusNode, selection.focusOffset),
        node: selection.focusNode,
        nodeOffset: selection.focusOffset,
      },
    };
  };

  const restoreSelection = (held: HeldSelection | null) => {
    if (!held) {
      return;
    }
    const anchorHost = hosts.get(held.anchor.key);
    const focusHost = hosts.get(held.focus.key);
    if (!anchorHost || !focusHost) {
      return;
    }
    const anchor = held.anchor.node.isConnected
      ? { node: held.anchor.node, offset: held.anchor.nodeOffset }
      : pointAt(options.document, anchorHost, held.anchor.offset);
    const focus = held.focus.node.isConnected
      ? { node: held.focus.node, offset: held.focus.nodeOffset }
      : pointAt(options.document, focusHost, held.focus.offset);
    const selection = window.getSelection();
    if (
      !selection ||
      (selection.anchorNode === anchor.node &&
        selection.anchorOffset === anchor.offset &&
        selection.focusNode === focus.node &&
        selection.focusOffset === focus.offset)
    ) {
      return;
    }
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  };

  const draw = (view: TimelineView, footers: Node[] = []): boolean => {
    const anchor = readingAnchor();
    const selection = heldSelection();
    const active = options.document.activeElement as HTMLElement | null;
    const held = active && root.contains(active) ? active : null;
    const oldControls = options.rovingControls();
    const priorStop = oldControls.find((node) => node.tabIndex === 0) || null;
    const heldFooterControl =
      held && (footer.contains(held) || gapNode.contains(held)) ? held.dataset.control : undefined;
    const heldLabel = held?.matches('button.sessionlabel') ? held.dataset.label : undefined;
    const heldLabelSession =
      held && heldLabel ? held.closest<HTMLElement>('.sessionsection')?.dataset.session : undefined;
    const stopLabel = priorStop?.matches('button.sessionlabel') ? priorStop.dataset.label : undefined;
    const stopLabelSession = stopLabel
      ? priorStop?.closest<HTMLElement>('.sessionsection')?.dataset.session
      : undefined;
    const heldIndex = held ? oldControls.indexOf(held) : -1;
    const heldCard = held?.closest<HTMLElement>('[data-key]') || null;
    const oldCardOrder = Array.from(tree.querySelectorAll<HTMLElement>('article.turn:not(.clive)'));
    const heldCardIndex = heldCard ? oldCardOrder.indexOf(heldCard) : -1;
    const oldCardKeys = oldCardOrder.map((card) => card.dataset.key || '');
    const stopCard = priorStop?.closest<HTMLElement>('article.turn:not(.clive)') || null;
    const stopCardIndex = stopCard ? oldCardOrder.indexOf(stopCard) : -1;
    const stopIndex = priorStop ? oldControls.indexOf(priorStop) : -1;
    const nextCards = new Map<string, CardView>();
    const prints = new Map<string, string>();
    let deferred = false;
    for (const card of view.cards) {
      const prior = renderedCards.get(card.key);
      const host = hosts.get(card.key);
      const nextPrint = options.cardPrint(card);
      const priorPrint = prior ? (renderedPrints.get(card.key) ?? null) : null;
      if (prior && host && priorPrint !== nextPrint && options.interactions.cardRewriteWaits(host)) {
        nextCards.set(card.key, prior);
        prints.set(card.key, priorPrint || '');
        deferred = true;
      } else {
        nextCards.set(card.key, card);
        prints.set(card.key, nextPrint);
      }
    }
    const shown = { ...view, cards: view.cards.map((card) => nextCards.get(card.key)!) };
    if (indexedSessions !== view.sessions) {
      indexedSessions = view.sessions;
      sessionRows = new Map(view.sessions.map((row) => [row.id, row]));
    }
    const sessions = sessionsOf(shown, sessionStats, options, sessionRows);
    const gapped = view.gap !== undefined && nextCards.has(view.gap);
    render(
      h(Timeline, {
        sessions,
        gap: gapped ? { key: view.gap!, node: gapNode } : undefined,
        options,
        hosts,
        redraws,
        prints,
        pins,
        headings,
        toggles,
      }),
      tree,
    );
    options.onDraw?.();
    renderedCards.clear();
    for (const [key, card] of nextCards) {
      renderedCards.set(key, card);
    }
    renderedPrints.clear();
    for (const [key, print] of prints) {
      renderedPrints.set(key, print);
    }
    if (view.showing !== undefined) {
      renderedShowing = view.showing;
    }
    drawnFooters = [...footers];
    const atGap = (node: Node) => gapped && node instanceof HTMLElement && node.classList.contains('gaprow');
    footer.replaceChildren(...footers.filter((node) => !atGap(node)));
    gapNode.replaceChildren(...footers.filter(atGap));
    options.footersDrawn?.(footers);

    // A page that moved from the top while the place waited holds a newer place.
    if (anchor) placeWaits = false;
    const reached = restorePlace(placeWaits ? places.get(entered) : anchor, placeWaits);
    if (nextCards.size && (reached || !placeWaits || !view.loading)) {
      placeWaits = false;
      places.delete(entered);
    }
    restoreSelection(selection);
    const footerControls = heldFooterControl
      ? [gapNode, footer].flatMap((place) => Array.from(place.querySelectorAll<HTMLElement>('[data-control]')))
      : [];
    // The control before the far turns leaves for the control that takes the end of the list, or for the last card. The
    // control in the gap loads other turns.
    const heldEnd = heldFooterControl === 'olderHistoryEnd';
    const nextFooterControl =
      footerControls.find((node) => node.dataset.control === heldFooterControl) ??
      (heldEnd ? footerControls.find((node) => !node.closest('.gaprow')) : undefined);
    if (visibleControl(nextFooterControl)) {
      normalizeRoving(visibleControl(priorStop) ? priorStop : sharedFallback());
      nextFooterControl.focus({ preventScroll: true });
      return deferred;
    }
    const localFocus = options.document.activeElement as HTMLElement | null;
    const cardRestoredFocus =
      heldCard?.isConnected && localFocus !== held && visibleControl(localFocus) && heldCard.contains(localFocus);
    if (held && !cardRestoredFocus && (!held.isConnected || options.document.activeElement !== held)) {
      const controls = options.rovingControls();
      const survivingTurn = survivingTurnControl(oldCardKeys, heldCardIndex);
      const drawnKeys = heldEnd
        ? Array.from(tree.querySelectorAll<HTMLElement>('article.turn:not(.clive)'), (card) => card.dataset.key || '')
        : [];
      const lastCard = survivingTurnControl(drawnKeys, drawnKeys.length);
      const fallback =
        (visibleControl(held) ? held : null) ||
        labelFallback(heldLabelSession, heldLabel) ||
        survivingTurn ||
        lastCard ||
        (heldCardIndex >= 0 ? sharedFallback() : controls[Math.min(Math.max(heldIndex, 0), controls.length - 1)]) ||
        null;
      normalizeRoving(fallback || priorStop);
      fallback?.focus({ preventScroll: true });
    } else if (visibleControl(priorStop)) {
      normalizeRoving(priorStop);
    } else {
      const controls = options.rovingControls();
      const survivingTurn = survivingTurnControl(oldCardKeys, stopCardIndex);
      normalizeRoving(
        labelFallback(stopLabelSession, stopLabel) ||
          survivingTurn ||
          (stopCardIndex >= 0 ? sharedFallback() : controls[Math.min(Math.max(stopIndex, 0), controls.length - 1)]) ||
          sharedFallback(),
      );
    }
    return deferred;
  };

  const structuralChange = (view: TimelineView): boolean => {
    const current = Array.from(renderedCards.keys());
    const next = view.cards.map((card) => card.key);
    return current.length !== next.length || current.some((key, index) => key !== next[index]);
  };

  const held = () => options.interactions.heldSelection() || options.interactions.noteBeingWritten();

  const opensAnother = (showing: string | null | undefined): boolean =>
    showing !== undefined && showing !== renderedShowing;

  // Clear only this timeline's selection. Preserve selections in the session list.
  const dropOwnSelection = () => {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) {
      return;
    }
    const inside = (node: Node | null) => !!node && root.contains(node);
    if (inside(selection.anchorNode) || inside(selection.focusNode)) {
      selection.removeAllRanges();
    }
  };

  const structuralRewriteWaits = (view: TimelineView): boolean => {
    if (options.interactions.noteBeingWritten()) {
      return true;
    }
    const selection = heldSelection();
    if (selection) {
      if (selection.anchor.key !== selection.focus.key) {
        return true;
      }
      return !view.cards.some((card) => card.key === selection.anchor.key);
    }
    return options.interactions.heldSelection();
  };

  const applyPending = () => {
    if (held() || (!pendingView && !pendingCard && !pendingRefresh)) {
      return;
    }
    const viewAction = pendingView;
    const cardAction = pendingCard;
    const refreshAction = pendingRefresh;
    pendingView = null;
    pendingCard = null;
    pendingRefresh = null;
    viewAction?.();
    if (!viewAction) cardAction?.();
    refreshAction?.();
  };

  options.interactions.onRelease(applyPending);

  const switchView = (showing: string | null) => {
    // Closing an editor releases redraws. Clear the departing view's work first.
    pendingView = null;
    pendingViewReplaces = false;
    dropOwnSelection();
    options.interactions.switchView(showing);
  };

  const update = (view: TimelineView, footers: Node[] = []) => {
    latest = view;
    cardIndexes.clear();
    view.cards.forEach((card, index) => cardIndexes.set(card.key, index));
    deferredCards.clear();
    pendingRefresh = null;
    pendingCard = null;
    if (view.showing !== undefined && opensAnother(view.showing)) {
      switchView(view.showing);
    } else if (structuralChange(view) && structuralRewriteWaits(view)) {
      pendingView = () => update(view, footers);
      pendingViewReplaces = true;
      return;
    }
    foreign.replaceChildren();
    tree.hidden = false;
    pendingViewReplaces = false;
    if (draw(view, footers)) {
      pendingView = () => update(view, footers);
    } else {
      pendingView = null;
    }
  };

  const showForeign = (nodes: Node[], footers: Node[] = [], retained?: TimelineView, showing?: string | null) => {
    pendingRefresh = null;
    const next = showing === undefined ? retained?.showing : showing;
    const away = next !== undefined && opensAnother(next);
    if (!away && held()) {
      pendingView = () => showForeign(nodes, footers, retained, showing);
      pendingViewReplaces = true;
      return;
    }
    pendingView = null;
    pendingCard = null;
    deferredCards.clear();
    if (away) {
      switchView(next);
    } else {
      options.interactions.closeMarkFloat(false);
    }
    const active = options.document.activeElement as HTMLElement | null;
    const activeInRoot = active && root.contains(active) ? active : null;
    const oldControls = options.rovingControls();
    const priorStop = oldControls.find((node) => node.tabIndex === 0) || null;
    const heldIndex = activeInRoot ? oldControls.indexOf(activeInRoot) : -1;
    const stopIndex = priorStop ? oldControls.indexOf(priorStop) : -1;
    if (retained) {
      latest = retained;
      cardIndexes.clear();
      retained.cards.forEach((card, index) => cardIndexes.set(card.key, index));
      tree.hidden = false;
      draw(retained, footers);
    } else {
      latest = null;
      cardIndexes.clear();
      renderedCards.clear();
      renderedPrints.clear();
      // Record the foreign view's displayed session for the next navigation check.
      if (next !== undefined) {
        renderedShowing = next;
      }
      render(null, tree);
      tree.hidden = true;
      footer.replaceChildren(...footers);
      options.footersDrawn?.(footers);
    }
    if (nodes.length !== foreign.childNodes.length || nodes.some((node, index) => node !== foreign.childNodes[index])) {
      foreign.replaceChildren(...nodes);
    }
    const controls = options.rovingControls();
    const index = activeInRoot ? heldIndex : stopIndex;
    const fallback = visibleControl(priorStop)
      ? priorStop
      : controls[Math.min(Math.max(index, 0), controls.length - 1)] || sharedFallback();
    normalizeRoving(fallback);
    if (activeInRoot && (!activeInRoot.isConnected || options.document.activeElement !== activeInRoot)) {
      fallback?.focus({ preventScroll: true });
    }
  };

  const publishCard = (card: CardView): boolean => {
    const host = hosts.get(card.key);
    const publish = redraws.get(card.key);
    const prior = renderedCards.get(card.key);
    if (!host || !publish || !prior) return false;
    const print = options.cardPrint(card);
    if (renderedPrints.get(card.key) !== print) {
      if (options.interactions.cardRewriteWaits(host)) {
        deferredCards.set(card.key, card);
        return true;
      }
      // The browser holds text behind a sticky heading in place, and holds nothing when the held row is rebuilt.
      const anchor = readingAnchor();
      publish(card, print);
      renderedCards.set(card.key, card);
      restorePlace(anchor);
      renderedPrints.set(card.key, print);
    } else {
      options.cardRenderer.refreshClock(host, card);
      renderedCards.set(card.key, card);
    }
    deferredCards.delete(card.key);
    if (cardHasBody(prior) !== cardHasBody(card)) {
      headings.get(card.sessionId)?.forEach((redraw) => redraw(undefined, card));
    }
    return false;
  };

  const updateCard = (session: string, card: CardView): boolean => {
    return card.sessionId === session && updateCards([card], true);
  };

  const updateCards = (cards: readonly CardView[], mountedOnly = false): boolean => {
    if (!latest) return false;
    const accepted: CardView[] = [];
    for (const card of cards) {
      const index = cardIndexes.get(card.key);
      if (index === undefined || latest.cards[index].sessionId !== card.sessionId) continue;
      latest.cards[index] = card;
      accepted.push(card);
    }
    if (!accepted.length) return false;
    // Adopt accepted cards while a structural replacement waits. That replacement draws the newest Activity snapshots when released.
    if (pendingView && pendingViewReplaces) return true;
    if (mountedOnly) {
      for (const card of accepted) publishCard(card);
      pendingCard = deferredCards.size
        ? () => {
            for (const pending of deferredCards.values()) publishCard(pending);
          }
        : null;
      return true;
    }
    // The list draw adopts every current card, including held single-card updates.
    deferredCards.clear();
    pendingCard = null;
    if (draw(latest, drawnFooters)) {
      pendingView = () => update(latest!, drawnFooters);
    } else pendingView = null;
    return true;
  };

  const refresh = (stats?: Record<string, SessionStat[]>) => {
    if (stats) {
      sessionStats = stats;
    }
    // Adopt figures while a replacement view waits. Draw them when that view is released.
    if (pendingView) {
      if (stats || !pendingRefresh) {
        pendingRefresh = () => refresh();
      }
      return;
    }
    if (latest) {
      draw(latest, drawnFooters);
    }
  };

  const refreshHeadings = (stats?: Record<string, SessionStat[]>) => {
    if (stats) sessionStats = stats;
    for (const [id, mounted] of headings) {
      for (const redraw of mounted) redraw(pendingView ? undefined : (stats?.[id] ?? (stats ? [] : undefined)));
    }
    if (pendingView && (stats || !pendingRefresh)) {
      pendingRefresh = () => refreshHeadings(sessionStats);
    }
  };

  // Membership updates the session's mounted headings, including a held or retained view.
  // The heading captures its focus and keyboard stop before its controls can change.
  const drawRowContext = (session: string) => {
    for (const row of root.querySelectorAll<HTMLElement>('.sessionrow')) {
      if (row.dataset.session !== session) {
        continue;
      }
      // A pin or an archive changes the menu, never whether the session is saved.
      const persisted =
        (JSON.parse(row.dataset.vscodeContext ?? '{}') as { sessionPersisted?: unknown }).sessionPersisted === true;
      const turns = toggles.get(session)?.turns() ?? { shut: false, open: false };
      row.dataset.vscodeContext = options.rowContext(session, persisted, turns);
    }
    // Update Preact props with the native context. Otherwise a reversal can preserve an outdated optimistic attribute.
    headings.get(session)?.forEach((redraw) => redraw());
    pins.get(session)?.forEach((redraw) => redraw());
  };

  const goTo = (key: string): void => {
    const host = hosts.get(key);
    const head = host?.querySelector<HTMLElement>('.head');
    const page = options.document.scrollingElement;
    if (!host || !head || !page) return;
    // The press of the head opens the card and marks it read.
    if (head.getAttribute('aria-expanded') === 'false') head.click();
    moveTo(page, host);
    // A card without a body has a static heading.
    const stop = head.matches('button') ? head : host.querySelector<HTMLElement>('.cardheading > button');
    if (!stop) return;
    normalizeRoving(stop);
    stop.focus({ preventScroll: true });
    // The hint of the focused button would cover the card that the reader came to read.
    options.quietHint(stop);
  };

  return {
    goTo,
    enter,
    acted,
    drawn: (key) => renderedCards.get(key),
    waiting: () => pendingView !== null,
    element: root,
    refreshLayout,
    drawRowContext,
    setShownTurns(session, open) {
      toggles.get(session)?.toggle(open);
    },
    refreshHeadings,
    settled: () => !pendingView && !pendingCard && !pendingRefresh,
    update,
    updateCard,
    updateCards,
    showForeign,
    applyStats(stats) {
      sessionStats = stats;
    },
    refresh,
  };
}
