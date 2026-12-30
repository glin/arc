// The panel page's share of panel usage metrics. It counts consumed key chords, View menu
// choices, and committed queries, and posts them to the host at most once every few seconds.
// The page creates it only when the host reports that recording is on.
//
// VS Code's webview script cancels chords such as Ctrl+V from its own window keydown listener. A chord
// counts only when a panel listener cancelled the event before the document's keydown listeners finished.
// A panel handler must cancel in the capture phase or at the document, never in a window bubble listener.

import { USAGE_MESSAGE_ENTRIES, type PanelToHost } from './protocol.ts';
import {
  USAGE_IDLE_MS,
  USAGE_SHOW_SOURCES,
  usageCardAge,
  usageCategoryAccepted,
  usagePopoverKind,
  type UsageFilter,
  type UsageFocusReport,
  type UsageSettings,
} from '../view/panel-usage-keys.ts';

export const USAGE_POST_MS = 5_000;
// A popover of a turn card counts as held when it was open at least this long.
const POPOVER_HELD_MS = 1_000;

export interface PageUsageMetrics {
  count(key: string): void;
  // A View menu setting, a lens press, or a saved filter choice.
  view(setting: string, value: string): void;
  // A committed filter box query. The host drops a query that repeats the last one the window counted.
  query(text: string): void;
  // Every keydown, from one window listener in the capture phase. The chord counts when the event is cancelled
  // at the end of the document's listeners. When a handler stops propagation first, the event's own state decides.
  key(event: ChordEvent): void;
  // The document's listeners have finished with this keydown, and no window bubble-phase listener has run yet.
  keyAtDocument(event: ChordEvent): void;
  // Posts what has not been posted yet.
  flush(): void;
  // The part of the panel that decides whether the reader is using the session list changed. Focused time counts
  // only while the session list is shown, the page is visible and in focus, and the host shows the panel.
  state(change: Partial<UsageEligibility>): void;
  // The session list's category changed.
  filter(value: UsageFilter): void;
  // The reader opened or closed one turn or compaction. An opened turn also counts its age, when its start is known.
  card(open: boolean, startedAt?: number): void;
  // The callbacks of one popover renderer. A popover that opens from a turn card counts once. It counts again as held
  // when it closes, or another figure takes its place, after POPOVER_HELD_MS. A redraw reaches neither callback.
  popover(): PopoverUsage;
  // Registers the reader of the settings that the host samples once a day.
  settingsFrom(read: () => UsageSettings): void;
  // A trusted key, pointer press, or wheel turn reached the page.
  activity(): void;
  // Names the origin of the next `showSession` message, one of USAGE_SHOW_SOURCES. `list` names the current filter.
  showFrom(source: string): void;
  // Counts each outgoing request to open a session, `showSession` or `showReaderParent`, at its origin.
  outgoing(message: PanelToHost): void;
  // The page is closing. It reports that it no longer uses the session list.
  end(): void;
}

export interface PopoverUsage {
  onOpen(figure: Pick<HTMLElement, 'closest' | 'dataset'>): void;
  onClose(): void;
}

export interface UsageEligibility {
  list: boolean;
  visible: boolean;
  focus: boolean;
  // The host shows the panel.
  hostShown: boolean;
}

// The page's own document identifier and clock, which focused time needs.
export interface UsageFocusOptions {
  document(): string;
  now(): number;
}

export interface UsageMetricsTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ChordEvent {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
}

export interface DocumentKeydown {
  addEventListener(type: 'keydown', listener: (event: unknown) => void): void;
  removeEventListener(type: 'keydown', listener: (event: unknown) => void): void;
}

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified', '']);

// Modifiers in a fixed order, then the key, such as `Ctrl+Enter`. A lone modifier names no chord.
export function chordName(event: Omit<ChordEvent, 'defaultPrevented' | 'isComposing'>): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return [
    event.ctrlKey ? 'Ctrl' : '',
    event.altKey ? 'Alt' : '',
    event.shiftKey ? 'Shift' : '',
    event.metaKey ? 'Meta' : '',
    key,
  ]
    .filter(Boolean)
    .join('+');
}

export function createPageUsageMetrics(
  post: (message: PanelToHost) => void,
  timers: UsageMetricsTimers,
  focusOptions?: UsageFocusOptions,
): PageUsageMetrics {
  let counts = new Map<string, number>();
  let queries: string[] = [];
  let timer: unknown = null;
  // The newest keydown. Its dispatch has finished by the time the next keydown or a flush reads it.
  let held: ChordEvent | null = null;
  // Whether the held keydown was cancelled when the document's listeners finished. Null when a panel
  // handler stopped propagation first, because the window listeners then never run.
  let heldAtDocument: boolean | null = null;
  const settle = () => {
    const event = held;
    const consumed = heldAtDocument ?? event?.defaultPrevented;
    held = null;
    heldAtDocument = null;
    if (!event || !consumed || event.isComposing) return;
    const chord = chordName(event);
    if (chord) counts.set(`key:${chord}`, (counts.get(`key:${chord}`) ?? 0) + 1);
  };
  const clock = focusOptions?.now ?? Date.now;
  const eligibility: UsageEligibility = { list: false, visible: false, focus: false, hostShown: true };
  let closed = false;
  let currentFilter: UsageFilter = 'all';
  let readSettings: (() => UsageSettings) | null = null;
  let lastActivity: number | null = null;
  // The activity time that the last post carried, and whether the host may still be counting from it.
  let postedActivity: number | null = null;
  let focusChanged = false;
  let pendingShow: string | null = null;
  const eligible = () =>
    !closed && eligibility.list && eligibility.visible && eligibility.focus && eligibility.hostShown;
  const focusReport = (): UsageFocusReport | null => {
    if (!focusOptions) return null;
    const active = eligible();
    if (!focusChanged && !(active && lastActivity !== null && lastActivity !== postedActivity)) return null;
    focusChanged = false;
    postedActivity = lastActivity;
    const idle = lastActivity === null ? USAGE_IDLE_MS : Math.min(USAGE_IDLE_MS, Math.max(0, clock() - lastActivity));
    return {
      document: focusOptions.document(),
      active,
      filter: currentFilter,
      idle,
      ...(active && idle < USAGE_IDLE_MS && readSettings ? { settings: readSettings() } : {}),
    };
  };
  const flush = () => {
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
    settle();
    const focus = focusReport();
    if (!counts.size && !queries.length && !focus) return;
    const message: PanelToHost = {
      type: 'panelUsageMetrics',
      counts: Object.fromEntries(counts),
      queries,
      ...(focus ? { focus } : {}),
    };
    counts = new Map();
    queries = [];
    post(message);
  };
  // The host refuses a message past its entry limit, so a full map or list posts at once.
  const schedule = (entries: number) => {
    if (entries >= USAGE_MESSAGE_ENTRIES) flush();
    else if (timer === null) timer = timers.setTimeout(flush, USAGE_POST_MS);
  };
  const countKey = (key: string) => {
    if (!usageCategoryAccepted(key)) return;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    schedule(counts.size);
  };
  return {
    count: countKey,
    view(setting, value) {
      countKey(`view:${setting}=${value}`);
    },
    key(event) {
      settle();
      held = event;
      schedule(counts.size + 1);
    },
    keyAtDocument(event) {
      if (event === held) heldAtDocument = event.defaultPrevented;
    },
    query(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      queries.push(trimmed);
      schedule(queries.length);
    },
    flush,
    state(change) {
      const before = eligible();
      Object.assign(eligibility, change);
      if (eligible() !== before) {
        focusChanged = true;
        flush();
      }
    },
    filter(value) {
      if (value === currentFilter) return;
      currentFilter = value;
      focusChanged = true;
      if (eligible()) flush();
    },
    card(open, startedAt = 0) {
      countKey(`view:card=${open ? 'expand' : 'collapse'}`);
      if (open && startedAt > 0) countKey(`view:card-age=${usageCardAge(clock() - startedAt)}`);
    },
    popover() {
      let shown: { kind: string; at: number } | null = null;
      const end = (now: number) => {
        if (shown && now - shown.at >= POPOVER_HELD_MS) countKey(`view:popover-held=${shown.kind}`);
        shown = null;
      };
      return {
        // A compaction card also has a key, and its popovers count nothing. A popover of a figure inside another popover
        // has no turn card around its anchor, so it counts nothing either.
        onOpen(figure) {
          const counted = figure.closest('.turn[data-key]') !== null;
          if (!counted && !shown) return;
          const now = clock();
          end(now);
          if (!counted) return;
          shown = { kind: usagePopoverKind(figure.dataset.metric), at: now };
          countKey(`view:popover=${shown.kind}`);
        },
        onClose() {
          if (shown) end(clock());
        },
      };
    },
    settingsFrom(read) {
      readSettings = read;
    },
    activity() {
      if (!focusOptions) return;
      const now = clock();
      lastActivity = now;
      if (!eligible()) return;
      // The host stops counting 120 seconds after the activity it last heard of, so the first activity after that
      // reaches it at once. Other activity rides the next scheduled post.
      if (postedActivity === null || now - postedActivity >= USAGE_IDLE_MS) {
        focusChanged = true;
        flush();
      } else if (timer === null) timer = timers.setTimeout(flush, USAGE_POST_MS);
    },
    showFrom(source) {
      const named = source === 'list' ? `list-${currentFilter}` : source;
      pendingShow = (USAGE_SHOW_SOURCES as readonly string[]).includes(named) ? named : null;
    },
    outgoing(message) {
      if (message.type !== 'showSession' && message.type !== 'showReaderParent') return;
      const source = message.type === 'showSession' && message.responseLink ? 'response' : (pendingShow ?? 'other');
      pendingShow = null;
      countKey(`view:show=${source}`);
    },
    end() {
      closed = true;
      focusChanged = true;
      flush();
    },
  };
}

// Creates the page's metrics when the host's shell turned recording on, and installs their key listeners on the
// window and the document. The capture phase sees every key, including one whose handler stops propagation.
export function startPageUsageMetrics(
  enabled: boolean,
  post: (message: PanelToHost) => void,
  timers: UsageMetricsTimers,
  onWindow: (type: string, listener: (event: unknown) => void, capture: boolean) => void,
  documentKeydown: DocumentKeydown,
  focusPorts?: UsageFocusPorts,
): PageUsageMetrics | undefined {
  if (!enabled) return undefined;
  const metrics = createPageUsageMetrics(post, timers, focusPorts);
  const atDocument = (event: unknown) => metrics.keyAtDocument(event as ChordEvent);
  // Only an event that the reader made counts as activity, so a script cannot keep the interval running.
  const trusted = (event: unknown) => (event as { isTrusted?: boolean }).isTrusted === true;
  onWindow(
    'keydown',
    (event) => {
      metrics.key(event as ChordEvent);
      if (trusted(event)) metrics.activity();
      // Adding the listener again during the capture phase makes it the document's last listener for this key.
      documentKeydown.removeEventListener('keydown', atDocument);
      documentKeydown.addEventListener('keydown', atDocument);
    },
    true,
  );
  if (focusPorts) {
    metrics.state({ visible: focusPorts.visible(), focus: focusPorts.focused() });
    onWindow('focus', () => metrics.state({ focus: true }), false);
    onWindow('blur', () => metrics.state({ focus: false }), false);
    focusPorts.onVisibility(() => metrics.state({ visible: focusPorts.visible() }));
    for (const type of ['pointerdown', 'wheel']) {
      onWindow(type, (event) => trusted(event) && metrics.activity(), true);
    }
  }
  return metrics;
}

// What the page offers to focused time: its document identifier and clock, and what it can read of its own visibility.
export interface UsageFocusPorts extends UsageFocusOptions {
  visible(): boolean;
  focused(): boolean;
  onVisibility(listener: () => void): void;
}
