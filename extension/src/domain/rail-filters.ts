// Saved rail-wide filters and the query edits made by their picker.
//
// A saved rail filter narrows every existing section in place. It does not claim a
// session or create a section, which keeps it separate from SavedView.

import { LABEL_NAME_LIMIT, labelKey } from './labels.ts';
import { normalizeRailSort, type RailSort } from './rail-sort.ts';
import {
  ACTIVE_HOUR,
  ACTIVE_PREFIX,
  activeWindowValue,
  parseActiveWindow,
  parseSessionQuery,
  queryTokens,
  quoteQueryValue,
  sameQueryTerms,
  sessionOrOperandStarts,
  type ActiveWindow,
  type FilterTerm,
  type QueryToken,
} from './session-query.ts';
import { cleanName } from './text.ts';

export const RAIL_FILTER_NAME_LIMIT = LABEL_NAME_LIMIT;
export const RAIL_FILTER_QUERY_LIMIT = 200;
export const ALL_RAIL_FILTER_ID = 'all';
// The saved filter id a build before rail lenses wrote while the rail sat on the Needs you
// lens. No saved filter may take it, so a stored panel state that names it reads as All
// sessions rather than as a saved filter.
const OLD_NEEDS_YOU_FILTER_ID = 'needs-you';
// The lens an older build stored beside a query while the Needs you count was pressed.
const OLD_NEEDS_YOU_LENS = 'needs-you';
// The words the Needs you count of an older build wrote. A query stored from that build still
// holds them as typed words, and the stored limit below keeps room for them.
const OLD_NEEDS_YOU_WORDS = 'is:needsyou -is:archived -is:agentrun';
export const RESERVED_RAIL_FILTER_NAMES = [
  'All sessions',
  'Running',
  'Active',
  'Unread',
  'Needs input',
  'Needs you',
  'Custom',
] as const;
const RESERVED_RAIL_FILTER_KEYS = new Set(RESERVED_RAIL_FILTER_NAMES.map((name) => railFilterKey(name)));

// Quick filters and the View menu use these four session list lenses.
// Each lens writes query terms that the reader can also type.
export type RailLens = 'running' | 'active' | 'unread' | 'input';
export const RAIL_LENSES: readonly RailLens[] = ['running', 'active', 'unread', 'input'];

// The windows the reader chooses for the Active lens, as `active:` values. The panel saves the
// choice as `railActiveWindow`.
export type RailActiveWindow = '1h' | '3h' | '6h' | '12h' | 'today' | '2d';
export const RAIL_ACTIVE_WINDOWS: readonly RailActiveWindow[] = ['1h', '3h', '6h', '12h', 'today', '2d'];
export const DEFAULT_RAIL_ACTIVE_WINDOW: RailActiveWindow = '1h';

export function normalizeRailActiveWindow(raw: unknown): RailActiveWindow {
  return RAIL_ACTIVE_WINDOWS.includes(raw as RailActiveWindow) ? (raw as RailActiveWindow) : DEFAULT_RAIL_ACTIVE_WINDOW;
}

export function railActiveWindow(choice: RailActiveWindow): ActiveWindow {
  return parseActiveWindow(choice) ?? ACTIVE_HOUR;
}

const LENS_EXCLUSIONS = '-is:archived -is:agentrun';

// Lens words exclude archived sessions and agent runs. Active holds the default window here.
// `railLensWords` writes it for any window.
export const RAIL_LENS_WORDS: Readonly<Record<RailLens, string>> = {
  running: `is:running ${LENS_EXCLUSIONS}`,
  active: `${ACTIVE_PREFIX}:${DEFAULT_RAIL_ACTIVE_WINDOW} ${LENS_EXCLUSIONS}`,
  unread: `is:unread ${LENS_EXCLUSIONS}`,
  input: `is:input ${LENS_EXCLUSIONS}`,
};

// The words a press of this lens writes. Only Active reads the window.
export function railLensWords(lens: RailLens, window: ActiveWindow = ACTIVE_HOUR): string {
  return lens === 'active' ? `${ACTIVE_PREFIX}:${activeWindowValue(window)} ${LENS_EXCLUSIONS}` : RAIL_LENS_WORDS[lens];
}

// Unread and Needs input retain sessions until the query changes. Running and Active retain no departed sessions.
export const RAIL_KEEPING_LENSES: readonly RailLens[] = ['unread', 'input'];

function railLensPositiveWord(lens: RailLens, window: ActiveWindow = ACTIVE_HOUR): string {
  return railLensWords(lens, window).split(' ')[0];
}

// A stored query has room for a full typed query, all four lenses, and the retired Needs you word.
export const RAIL_FILTER_STORED_QUERY_LIMIT =
  RAIL_FILTER_QUERY_LIMIT +
  [
    OLD_NEEDS_YOU_WORDS.split(' ')[0],
    ...RAIL_LENSES.filter((lens) => lens !== 'active').map((lens) => railLensPositiveWord(lens)),
    LENS_EXCLUSIONS,
  ].join(' ').length +
  Math.max(...RAIL_ACTIVE_WINDOWS.map((choice) => railLensPositiveWord('active', railActiveWindow(choice)).length)) +
  2;

export function isRailLens(raw: unknown): raw is RailLens {
  return RAIL_LENSES.includes(raw as RailLens);
}

// Whether a stored lens field holds a lens some build wrote: a lens this build knows, or the
// Needs you lens an older build wrote, which loads as no lens.
export function isStoredRailLens(raw: unknown): boolean {
  return isRailLens(raw) || raw === OLD_NEEDS_YOU_LENS;
}

// An absent or unknown lens reads as none, so a record written before the field existed keeps
// exactly the sessions its query kept.
function normalizeRailLens(raw: unknown): RailLens | null {
  return isRailLens(raw) ? raw : null;
}

export interface SavedRailFilter {
  id: string;
  name: string;
  query: string;
  sort: RailSort;
}

export interface RailFilterLens {
  query: string;
  sort: RailSort;
}

export function railFilterName(raw: unknown): string {
  return cleanName(raw, RAIL_FILTER_NAME_LIMIT);
}

export function railFilterKey(name: string): string {
  return name.toLocaleLowerCase();
}

export function boundedRailFilterQuery(raw: unknown): string {
  return typeof raw === 'string' ? raw.slice(0, RAIL_FILTER_STORED_QUERY_LIMIT) : '';
}

export function railFilterQuery(raw: unknown): string {
  return boundedRailFilterQuery(raw).trim();
}

// Gives a reserved saved-filter name a suffix that no existing name uses.
function unreservedRailFilterName(name: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const candidate = railFilterName(n === 1 ? `${name} (saved)` : `${name} (saved ${n})`);
    if (!taken.has(railFilterKey(candidate))) {
      return candidate;
    }
  }
}

export function normalizeSavedRailFilters(raw: unknown): SavedRailFilter[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const rows: { row: Record<string, unknown>; id: string; name: string }[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const row = entry as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim().slice(0, 64) : '';
    const name = railFilterName(row.name);
    if (!id || id === ALL_RAIL_FILTER_ID || id === OLD_NEEDS_YOU_FILTER_ID || !name) {
      continue;
    }
    rows.push({ row, id, name });
  }
  // Every name a stored filter already holds, so a renamed filter never takes one of them.
  const held = new Set([...RESERVED_RAIL_FILTER_KEYS, ...rows.map(({ name }) => railFilterKey(name))]);
  const out: SavedRailFilter[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const { row, id, name: stored } of rows) {
    const name = RESERVED_RAIL_FILTER_KEYS.has(railFilterKey(stored)) ? unreservedRailFilterName(stored, held) : stored;
    const key = railFilterKey(name);
    if (ids.has(id) || names.has(key)) {
      continue;
    }
    held.add(key);
    ids.add(id);
    names.add(key);
    out.push({
      id,
      name,
      // A record saved while a lens was rail state carries it as a field. The lens's missing
      // words join the query, and every word the record held stays.
      query: foldRailLens(railFilterQuery(row.query), row.lens),
      sort: normalizeRailSort(row.sort),
    });
  }
  return out;
}

export function nextRailFilterId(filters: readonly SavedRailFilter[]): string {
  const taken = new Set(filters.map((filter) => filter.id));
  for (let n = 1; ; n++) {
    const id = `f${n}`;
    if (!taken.has(id)) {
      return id;
    }
  }
}

export function findRailFilter(filters: readonly SavedRailFilter[], id: string): SavedRailFilter | null {
  return filters.find((filter) => filter.id === id) ?? null;
}

export function normalizeRailFilterId(raw: unknown, filters: readonly SavedRailFilter[]): string {
  return typeof raw === 'string' && findRailFilter(filters, raw) ? raw : ALL_RAIL_FILTER_ID;
}

export function railFilterNameTaken(filters: readonly SavedRailFilter[], raw: string, exceptId = ''): boolean {
  const key = railFilterKey(railFilterName(raw));
  return (
    !!key &&
    (RESERVED_RAIL_FILTER_KEYS.has(key) ||
      filters.some((filter) => filter.id !== exceptId && railFilterKey(filter.name) === key))
  );
}

export function sameRailFilterLens(left: RailFilterLens, right: RailFilterLens): boolean {
  return left.query.trim() === right.query.trim() && left.sort === right.sort;
}

// The words the Warm count of a build before rail lenses wrote under All sessions.
const OLD_WARM_QUERY = 'is:warm -is:archived -is:agentrun';

export interface StoredRailLens {
  filterId: unknown;
  query: string;

  // The lens a build that kept it as rail state stored beside the query.
  lens?: unknown;
}

export interface MigratedRailLens {
  filterId: unknown;
  query: string;
}

// Stored lenses join their missing words to the query. The retired Needs you id loads as All sessions.
// The retired Needs you lens adds no words. Warm words under All sessions normalize to Active words.
export function migrateStoredRailLens(stored: StoredRailLens): MigratedRailLens {
  const wasNeedsYou = stored.filterId === OLD_NEEDS_YOU_FILTER_ID || stored.lens === OLD_NEEDS_YOU_LENS;
  const filterId = stored.filterId === OLD_NEEDS_YOU_FILTER_ID ? ALL_RAIL_FILTER_ID : stored.filterId;
  if (wasNeedsYou) {
    return { filterId, query: stored.query };
  }
  const lens = normalizeRailLens(stored.lens);
  const allSessions = filterId === ALL_RAIL_FILTER_ID || filterId === '' || filterId === undefined;
  if (allSessions && lens === null && sameQueryTerms(stored.query, OLD_WARM_QUERY)) {
    return { filterId, query: RAIL_LENS_WORDS.active };
  }
  return { filterId, query: foldRailLens(stored.query, lens) };
}

// A query with the words of a lens an older build stored beside it. The fold only adds, so every
// word the query already holds stays. A query stored with no lens, or with a lens this build
// does not know, keeps its words as they are.
function foldRailLens(query: string, stored: unknown): string {
  const lens = normalizeRailLens(stored);
  return lens === null ? query : withRailLensWords(query, lens);
}

// The key every positive word naming an Active window shares, so the Active lens holds at any
// window. `is:active` names the hour. Every parsed term's key starts with its sign or its field,
// so no typed word, such as the invalid `active:window`, produces this key.
const ACTIVE_WINDOW_KEY = '#active-window';

// The window a positive Active word names, or null for any other term.
function termActiveWindow(term: FilterTerm): ActiveWindow | null {
  if (term.negated === true) {
    return null;
  }
  if (term.field === 'status' && term.needle === 'active') {
    return ACTIVE_HOUR;
  }
  return term.field === 'active' ? (term.activeWindow ?? null) : null;
}

// Keep OR operands in the query so a lens edit cannot change which session selectors it joins.
function queryWords(query: string) {
  const operands = sessionOrOperandStarts(query);
  return queryTokens(query).map((token) => {
    const text = query.slice(token.start, token.end);
    const terms = operands.has(token.start) ? [] : parseSessionQuery(text).terms;
    const term = terms.length === 1 ? terms[0] : null;
    const window = term ? termActiveWindow(term) : null;
    const key = window ? ACTIVE_WINDOW_KEY : term ? `${term.negated ? '-' : ''}${term.field}:${term.needle}` : null;
    return { ...token, text, key, window };
  });
}

// Whether the query holds every word of this lens, in any order and beside any other words.
export function railQueryHoldsLens(query: string, lens: RailLens): boolean {
  return railQueryLenses(query).includes(lens);
}

// Every lens the query holds whole, in RAIL_LENSES order.
export function railQueryLenses(query: string): RailLens[] {
  return heldRailLenses(queryWords(query)).map(({ lens }) => lens);
}

function heldRailLenses(words: ReturnType<typeof queryWords>) {
  const firstByKey = new Map(words.map((word) => [word.key, word] as const).reverse());
  return RAIL_LENSES.flatMap((lens) => {
    const keys = railLensKeys(lens);
    const positive = firstByKey.get(keys[0]);
    return positive && keys.slice(1).every((key) => firstByKey.has(key)) ? [{ lens, positive, keys }] : [];
  });
}

// The lens the query holds and nothing else, in any order, or null. The funnel names the rail
// for this lens rather than Custom. A word the parser reads as no term, such as an unknown
// status, is still a word beside the lens's words.
export function railQueryLens(query: string): RailLens | null {
  const words = queryWords(query);
  if (words.some((word) => word.key === null)) {
    return null;
  }
  const keys = words.map((word) => word.key).sort();
  return (
    RAIL_LENSES.find((lens) => {
      const wanted = railLensKeys(lens).sort();
      return wanted.length === keys.length && wanted.every((key, at) => key === keys[at]);
    }) ?? null
  );
}

// The window of the Active lens the query holds, or null when it holds no Active lens. A query
// holding two Active words reads the first.
export function railQueryActiveWindow(query: string): ActiveWindow | null {
  return heldRailLenses(queryWords(query)).find(({ lens }) => lens === 'active')?.positive.window ?? null;
}

function railLensKeys(lens: RailLens): (string | null)[] {
  return queryWords(RAIL_LENS_WORDS[lens]).map((word) => word.key);
}

// The query without any copy of these words, with each other word kept as the reader wrote it.
function withoutWords(query: string, drop: ReadonlySet<string | null>): string {
  return queryWords(query)
    .filter((word) => word.key === null || !drop.has(word.key))
    .map((word) => word.text)
    .join(' ');
}

// The positive word places each lens term in the filter box. A combination shares the exclusions,
// so its individual terms cover only positive words. Other Active windows stay typed.
export function railHeldLensTerms(query: string) {
  const words = queryWords(query);
  const held = heldRailLenses(words);
  const terms = held.map(({ lens, positive, keys }) => {
    const termKeys = held.length === 1 ? keys : [positive.key];
    const window = positive.window;
    const covers = words.filter(
      (word) =>
        termKeys.includes(word.key) &&
        (!word.window || (window && activeWindowValue(word.window) === activeWindowValue(window))),
    );
    return { lens, positive, covers, window };
  });
  const covered = terms.flatMap(({ covers }) => covers);
  if (held.length > 1) {
    const exclusions = held[0].keys.slice(1);
    covered.push(...words.filter((word) => exclusions.includes(word.key)));
  }
  return { terms, covered };
}

function withoutTokens(query: string, tokens: readonly QueryToken[]): string {
  if (!tokens.length) {
    return query;
  }
  const drop = new Set(tokens.map((token) => token.start));
  return queryTokens(query)
    .filter((token) => !drop.has(token.start))
    .map((token) => query.slice(token.start, token.end))
    .join(' ');
}

// The query without the words of its held lenses.
export function withoutRailLenses(query: string): string {
  return withoutTokens(query, railHeldLensTerms(query).covered);
}

// The window of the query's first positive Active word, or null when it holds none.
function firstActiveWindow(query: string): ActiveWindow | null {
  return queryWords(query).find((word) => word.window)?.window ?? null;
}

// The query with every word of this lens. The missing words lead, and every word the query
// already holds stays where the reader put it, so an Active word at another window stays.
// The lens reads the first Active word, so the Active window's word leads unless the first
// Active word already names that window. A typed `is:active` or `active:3h` then narrows the
// list beside the lens, and the lens reads the window the press wrote.
function withRailLensWords(query: string, lens: RailLens, window: ActiveWindow = ACTIVE_HOUR): string {
  const held = new Set(queryWords(query).map((word) => word.key));
  const first = lens === 'active' ? firstActiveWindow(query) : null;
  const atWindow = first !== null && activeWindowValue(first) === activeWindowValue(window);
  const words = queryWords(railLensWords(lens, window))
    .filter((word) => (word.key === ACTIVE_WINDOW_KEY ? !atWindow : !held.has(word.key)))
    .map((word) => word.text);
  return [...words, query.trim()].filter(Boolean).join(' ');
}

// Adds the selected lens terms and removes completed competing lenses.
// Shared terms and unrelated query words remain. A null lens removes every completed lens.
export function withRailLens(query: string, lens: RailLens | null, window: ActiveWindow = ACTIVE_HOUR): string {
  if (lens === null) {
    return withoutWords(query, new Set(railQueryLenses(query).flatMap((held) => railLensKeys(held))));
  }
  // A held Active lens keeps its own window. Choosing a window moves it.
  const heldWindow = lens === 'active' ? railQueryActiveWindow(query) : null;
  const written = heldWindow ? query : withRailLensWords(query, lens, window);
  const keep = new Set(railLensKeys(lens));
  const drop = new Set(
    railQueryLenses(written)
      .filter((other) => other !== lens)
      .flatMap(railLensKeys)
      .filter((key) => !keep.has(key)),
  );
  return drop.size ? withoutWords(written, drop) : written;
}

export function removeRailLens(query: string, lens: RailLens): string {
  const term = railHeldLensTerms(query).terms.find((term) => term.lens === lens);
  return term ? withoutTokens(query, term.covers) : query;
}

// A pressed button releases its lens. Shift adds to a held lens. A plain press selects one lens.
export function pressRailLens(query: string, lens: RailLens, window: ActiveWindow = ACTIVE_HOUR, add = false): string {
  const held = railQueryLenses(query);
  if (held.includes(lens)) {
    return removeRailLens(query, lens);
  }
  return add && held.length ? withRailLensWords(query, lens, window) : withRailLens(query, lens, window);
}

// Move the held Active lens while keeping the other lenses and any typed Active window.
export function withRailActiveWindow(query: string, window: ActiveWindow): string {
  const current = railQueryActiveWindow(query);
  if (!current || activeWindowValue(current) === activeWindowValue(window)) {
    return query;
  }
  return withRailLensWords(removeRailLens(query, 'active'), 'active', window);
}

// The Active window menu counts each window inside the words outside its held lenses.
export function railActiveRest(query: string, window: ActiveWindow): string {
  return railQueryHoldsLens(query, 'active')
    ? withoutRailLenses(query)
    : withoutRailLenses(pressRailLens(query, 'active', window));
}

// Whether one parsed term names this value, whatever sign the reader gave it.
function termNames(term: FilterTerm, field: 'labels', value: string): boolean {
  return term.field === field && labelKey(term.needle) === labelKey(value);
}

// Whether the query keeps the sessions this term names. A negated term asks for the ones it
// drops, so the View menu's chip for it stays unpressed and its press leaves the negated word
// where the reader put it.
export function railFilterTermSelected(query: string, field: 'labels', value: string): boolean {
  return parseSessionQuery(query).terms.some((term) => term.negated !== true && termNames(term, field, value));
}

// Whether the query already drops the sessions this term names. The View menu offers no chip
// for such a value: pressing it would write the term beside its own negation, and the rail would
// empty with nothing on screen saying why.
export function railFilterTermNegated(query: string, field: 'labels', value: string): boolean {
  return parseSessionQuery(query).terms.some((term) => term.negated === true && termNames(term, field, value));
}

// Toggle one label term while preserving every other query word. The parser supplies decoded
// token bounds, so a quoted label follows the same grammar as matching.
export function toggleRailFilterTerm(query: string, field: 'labels', value: string): string {
  const remove = queryTokens(query).filter((token) => {
    const parsed = parseSessionQuery(query.slice(token.start, token.end)).terms;
    return parsed.some((term) => term.negated !== true && termNames(term, field, value));
  });
  if (remove.length) {
    const starts = new Set(remove.map((token) => token.start));
    return queryTokens(query)
      .filter((token) => !starts.has(token.start))
      .map((token) => query.slice(token.start, token.end))
      .join(' ');
  }
  const token = `label:${quoteQueryValue(value)}`;
  return [query.trim(), token].filter(Boolean).join(' ');
}
