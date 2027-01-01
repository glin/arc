import { keyText } from '../domain/keys.ts';
import { actionable, editableTarget, panelFoot, panelTop, uncoveredBounds, visibleEndOf } from './dom.ts';
import { reclipMessages } from './card.ts';
import { agentLineQuote, commitLineQuote, recordRowLists, type AgentRowView } from './card-rows.ts';
import { gripIcon } from './icons.ts';
import type { ReadStateOwner } from './read-state.ts';
import { turnMenuContext, type TurnMenuNode } from '../view/card-menu.ts';
import {
  COMMENT_LINES,
  COMMENT_STEP,
  COMMENT_TIGHT_LINES,
  COMMENT_WIDTH_EM,
  clampCommentWidth,
  commentSide,
  drawnCommentWidth,
  type CommentSide,
} from '../view/comment-size.ts';
import {
  answerPart,
  blockOfQuote,
  fencedWords,
  COMMENT_ACTIONS,
  commentableMessageId,
  commentsOn,
  markHeading,
  markName,
  noteName,
  COMMENT_CUT,
  isCutQuote,
  quotesPromptHeading,
  quoteSpan,
  saidPart,
  withoutMarker,
  type CommentPart,
  type TurnComment,
} from '../view/comments.ts';

export interface CommentCard {
  key: string;
  sessionId: string;
  sessionTitle?: string;
  kind: string;
  live?: boolean;
  statusWord: string;
  headline: string;
  startedAt: number;
  promptId?: string;
  summary?: string;
  replies?: readonly unknown[];
  marks?: Array<{ word: string }>;
}

type CommentMark = HTMLButtonElement & { _offLine?: boolean; _ids?: string[] };
type CommentForm = HTMLFormElement & { _area?: HTMLTextAreaElement };

interface CommentAnchor {
  card: CommentCard;
  text: string;
  matchQuote?: string;
  part: CommentPart;
  offset?: number;
  rect: DOMRect;
  range?: Range;
}

interface OpenEditor extends CommentAnchor {
  back: Element | null;
  painted?: HTMLElement;
  selectedText: string;
  selectedParts: CommentPart[];
  heading: boolean;
  uncountedStart?: number;
  agentSelection?: AgentSelection;
  commitSelection?: { through: string; start?: { selector: string; from: number } };
}

type QuoteAnchor = Pick<TurnComment, 'part' | 'quote' | 'matchQuote' | 'offset'>;
type CountedBlock = { node: Element; foldedQuote?: string };
type QuoteBlock = CountedBlock & { part: CommentPart; quote: string; offset: number };
type AgentRowPosition = Pick<AgentRowView, 'sessionId' | 'description'> & { listId: string; index: number };
const FILES_QUOTE_FIELD = '.agentfacts [data-metric="files"]';
const SIGNED_FILE_COUNTS = '.add, .del';
const AGENT_QUOTE_FIELDS = [
  '.name',
  '.model',
  '.effort',
  '.speed',
  '.glyph',
  '.railfor',
  '.agentstate',
  '.agentfacts',
] as const;
type AgentQuoteField = (typeof AGENT_QUOTE_FIELDS)[number] | `.agentfacts [data-metric="${string}"]`;
type AgentQuoteStart =
  | { field?: AgentQuoteField; from: number; text: string; filesLabel?: string }
  | { field: typeof FILES_QUOTE_FIELD; from: number; fileCount: string }
  | { field: '.model'; fromEnd: number };
type AgentSelection = {
  through: AgentRowPosition[];
  start?: AgentRowPosition & { anchor?: AgentQuoteStart };
  end?: AgentRowPosition & { field: AgentQuoteField; fileCount?: string };
};

type CommentDraft = { turnKey: string; words: string } & (
  | ({ kind: 'new'; waitForRows?: boolean } & Pick<
      OpenEditor,
      'selectedText' | 'selectedParts' | 'heading' | 'uncountedStart' | 'agentSelection' | 'commitSelection'
    > &
      QuoteAnchor)
  | { kind: 'edit'; id: string; restore: 'when-visible' | 'on-return' | 'manual' }
);
type NewDraft = Extract<CommentDraft, { kind: 'new' }>;

interface FloatLimits {
  top: number;
  bottom: number;
}

// Where an open comment box or list stands. The reader's own place wins, and null follows the commented words.
interface SurfaceSpot {
  left: number | null;
  top: number | null;
  side: CommentSide | null;
  // The lines an empty text field shows. A resize from a corner keeps the count that placement chose.
  lines: number;
  // The bottom limit at the last resize. While it stays the same, the top stays too, and longer content scrolls. Null lets
  // the surface move up for the height it needs.
  hold: number | null;
  // A width change can hold the top without moving the surface.
  moved: boolean;
  // The height the reader gave a text field, by the ID of its saved comment. A new comment has an empty ID.
  heights: Map<string, number>;
}

interface Surface {
  host: HTMLElement;
  spot: SurfaceSpot;
  place(): void;
}

interface OpenMark {
  mark: CommentMark;
  rect: DOMRect;
  pinned: boolean;
}

// The source card and comment IDs identify a replacement mark. The saved position guides focus fallback after a redraw.
interface MarkPlace {
  host: HTMLElement | null;
  ids: string[];
  top: number | null;
}

// The comment list and focused control to restore after a card redraw.
interface ListToReopen {
  place: MarkPlace;
  pinned: boolean;
  control: string | null;
  spot: SurfaceSpot;
}

export interface CommentRendererOptions {
  readOnly?: boolean;
  document: Document;
  list: HTMLElement;
  read: ReadStateOwner;
  open: Set<string>;
  initial: unknown;
  // The saved width of the comment box and the comment list, in em.
  initialWidth: number;
  unreadWord: string;
  events: {
    document(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void;
    window(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void;
  };
  post(message: Record<string, unknown>): void;
  save(): void;
  // Whether an open hint other than Stop closes on the next Escape and keeps the key.
  hintTakesEscape(): boolean;
  // Closes the Stop hint on Escape inside a comment surface.
  dismissStopHint(): boolean;
  updateLatest(comments: TurnComment[]): void;
  markdownOf(root: Node): string;
  nextId(prefix: string): string;
  attachSlash(area: HTMLTextAreaElement): void;
  releaseSlash(area: HTMLTextAreaElement | null): void;
  attachLineClipboard(area: HTMLTextAreaElement): void;
  platform: string;
  // Whether the source session carries a label.
  labeled(session: string): boolean;
}

export interface CommentRenderer {
  snapshot(): readonly TurnComment[];
  width(): number;
  subscribe(listener: () => void): () => void;
  onRelease(listener: () => void): () => void;
  adopt(value: unknown, removeMissingEdits?: boolean): void;
  reset(): void;
  headTitle(card: CommentCard): string;
  connectCard(node: HTMLElement, card: CommentCard): () => void;
  cardFor(node: Element): CommentCard | null;
  writeContext(node: HTMLElement, card: CommentCard, where: TurnMenuNode): void;
  renderAnnotations(body: HTMLElement, card: CommentCard): void;
  beforeCardDraw(node: HTMLElement): void;
  beforeRecordRowsFold(list: HTMLElement, cap: number): void;
  recordRowsChanged(list: HTMLElement): void;
  // The cut of a bounded message hid a mark or showed one again. `focused` held the focus before that.
  marksClipped(focused: Element | null): void;
  refreshSelection(): void;
  // Refreshes menu contexts for drawn cards in sessions whose labels changed.
  refreshSessionContexts(sessions: ReadonlySet<string>): void;
  closeMarkFloat(refocus?: boolean): void;
  keepEditorForNavigation(next?: string): void;
  switchView(showing: string | null): void;
  hasDraftOn(key: string, matches: (anchor: QuoteAnchor) => boolean): boolean;
  noteBeingWritten(): boolean;
  selectionWithin(node: HTMLElement): boolean;
  heldSelection(): boolean;
  cardRewriteWaits(node: HTMLElement): boolean;
  openArmed(key: string): void;
  handoffArmed(key: string, copyLabels: boolean): void;
  write(card: CommentCard, quote: string, part: CommentPart, words: string): void;
}

const SAID_ROW = '.actrow.message[data-message]';
// Text that enters no quote: the hidden time of a text, and an Activity row that holds one line of a text that the
// response draws.
const UNQUOTED = '[data-unquoted]';
const PROMPT_LEAD_LABEL = '.promptlead > .sectionheading';

// Only answer blocks and messages with commentable IDs accept Activity log comments.
export function outsideCommentMarks(node: Element | null): boolean {
  // Exclude the prompt heading before the response so it does not shift stored response offsets.
  if (node?.closest(PROMPT_LEAD_LABEL) || node?.closest(UNQUOTED)) {
    return true;
  }
  if (!node || node.closest('.answer')) return false;
  // Reject messages with IDs that saved comments cannot retain. An empty ID would attach the comment to the final response.
  const said = node.closest<HTMLElement>(SAID_ROW);
  return said ? !commentableMessageId(said.dataset.message) : !!node.closest('.actlist');
}

const QUOTE_BLOCKS = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, summary, .row, .prompt';

// Whitespace between the parts of a table, a flex row or a grid, or collapsible whitespace beside a block,
// counts toward offsets and draws no box.
// A span around it creates a table box or another item with its own gap, or takes the last block's place as
// the last child, which moves what stands beside it.
function isUndrawnSpace(node: Text): boolean {
  const parent = node.parentElement;
  const view = node.ownerDocument.defaultView;
  if (!parent || !view || /[^ \t\n\r\f]/.test(node.data)) {
    return false;
  }
  const style = view.getComputedStyle(parent);
  if (parent.matches('table, thead, tbody, tfoot, tr, colgroup') || /(?:flex|grid)$/.test(style.display)) {
    return true;
  }
  if (/^(?:pre|break-spaces)/.test(style.whiteSpace)) {
    return false;
  }
  return besideBlock(node, view, 'previousSibling') || besideBlock(node, view, 'nextSibling');
}

// Look past other whitespace text, and past boxes that are not displayed or are out of the flow, such as a comment mark.
function besideBlock(node: Text, view: Window & typeof globalThis, side: 'previousSibling' | 'nextSibling'): boolean {
  for (let next = node[side]; next; next = next[side]) {
    if (next instanceof view.Text && /[^ \t\n\r\f]/.test(next.data)) {
      return false;
    }
    if (next instanceof view.Element) {
      const style = view.getComputedStyle(next);
      if (style.display !== 'none' && style.float === 'none' && !/^(?:absolute|fixed)$/.test(style.position)) {
        return /^(?:block|flow-root|list-item|table|flex|grid)/.test(style.display);
      }
    }
  }
  return false;
}

const FENCE = '```';
const MARK_LEAVE_MS = 260;
// The space between a comment box or list and the panel edges and the prompt box. The resize corner reaches this far out
// of the frame, so all of it takes a press there.
const SURFACE_EDGE = 6;
// The space between each one and its commented words.
const EDITOR_GAP = 6;
const LIST_GAP = 4;
const MENU_ARM_MS = 30_000;
// The length that offsets count for the age and duration in a card heading, whatever they read.
// It is the length of the usual text of a finished turn, `10 mins ago` and `ran for 20m` with nothing between.
const TIMING_LENGTH = 22;

export function createCommentRenderer(options: CommentRendererOptions): CommentRenderer {
  const document = options.document;
  const view = document.defaultView as Window;
  let comments = Array.isArray(options.initial) ? (options.initial.slice() as TurnComment[]) : [];
  let count = 0;
  let quoteFloat: HTMLDivElement | null = null;
  let quoteBar: HTMLDivElement | null = null;
  let quoteSlot: HTMLDivElement | null = null;
  let editor: OpenEditor | null = null;
  let emptyPress: { editor: OpenEditor } | null = null;
  let commentWidth = clampCommentWidth(options.initialWidth);
  const freshSpot = (): SurfaceSpot => ({
    left: null,
    top: null,
    side: null,
    lines: COMMENT_LINES,
    hold: null,
    moved: false,
    heights: new Map(),
  });
  let editorSpot = freshSpot();
  let listSpot = freshSpot();
  let quoteResize: ResizeObserver | null = null;
  let markWatch: ResizeObserver | null = null;
  let endDrag: (() => void) | null = null;
  let showing: string | null = null;
  const drafts = new Map<string | null, CommentDraft[]>();
  const draftObservers = new Map<HTMLElement, MutationObserver>();
  let markFloat: HTMLDivElement | null = null;
  let markOpen: OpenMark | null = null;
  const openEdits = new Map<HTMLTextAreaElement, TurnComment>();
  // The saved comment whose edit last had the focus.
  let lastEdit: string | null = null;
  // The field the reader last resized. The list keeps it in view until the focus moves or the reader types.
  let sizedField: HTMLTextAreaElement | null = null;
  let markLeaving: ReturnType<typeof setTimeout> | null = null;
  // Hold card redraws until the pointer press ends so the pressed list control receives the click.
  let pressingList = false;
  // Suppress list opening when the panel restores focus after Escape or deletion.
  let quietFocus = false;
  let listToReopen: ListToReopen | null = null;
  let selecting = false;
  let menuArm: (CommentAnchor & { at: number; key: string; selected: boolean }) | null = null;
  let selectionContextKey: string | null = null;
  const listeners = new Set<() => void>();
  const releaseListeners = new Set<() => void>();
  const cards = new WeakMap<HTMLElement, CommentCard>();
  const foldedEditors = new WeakSet<Element>();

  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls?: string | null,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (cls) {
      node.className = cls;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  };

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };
  // Card bodies awaiting annotation redraw after comment list interaction. Text selection keeps the redraw deferred until release.
  const heldSweeps = new Set<HTMLElement>();

  const sweepHeldCards = () => {
    for (const body of Array.from(heldSweeps)) {
      const host = body.isConnected ? body.closest<HTMLElement>('.turn:not(.clive), .compaction') : null;
      const card = host ? cards.get(host) : undefined;
      if (!host || !card) {
        heldSweeps.delete(body);
        continue;
      }
      if (selectionWithin(host)) {
        continue;
      }
      heldSweeps.delete(body);
      renderAnnotations(body, card);
    }
  };

  const release = () => {
    sweepHeldCards();
    for (const listener of releaseListeners) {
      listener();
    }
  };

  const notesOn = (card: CommentCard): TurnComment[] => commentsOn(comments, card.key, card.sessionId);

  const cardFor = (node: Element): CommentCard | null => {
    const host = node.closest<HTMLElement>('.turn:not(.clive), .compaction');
    return host ? cards.get(host) || null : null;
  };

  const partOfNode = (node: Element | null): CommentPart => {
    if (!node) {
      return 'summary';
    }
    const prompt = node.closest('.prompt');
    if (prompt) {
      const card = prompt.closest('.turn:not(.clive), .compaction');
      const all = card?.querySelectorAll('.prompt');
      if (!all) {
        return 'prompt';
      }
      for (let index = 0; index < all.length; index += 1) {
        if (all[index] === prompt) {
          return index === 0 ? 'prompt' : `prompt:${index - 1}`;
        }
      }
      return 'prompt';
    }
    const answer = node.closest<HTMLElement>('.answer');
    if (answer) {
      return answerPart(Number(answer.dataset.answer || 0));
    }
    // Answer blocks keep their `answer:` part even inside a message. Other messages, in Activity and in the response, use their own `said:` part.
    const said = node.closest<HTMLElement>(`${SAID_ROW}, .summary[data-message]`);
    return said?.dataset.message && !said.matches('[data-response]') ? saidPart(said.dataset.message) : 'summary';
  };

  const contentRange = (block: Element): Range => {
    const range = document.createRange();
    range.selectNodeContents(block);
    return range;
  };

  const quoteOf = (node: Element, contents: () => Node, flat: string): string => {
    const text = node.closest('pre')
      ? `${FENCE}\n${flat.replace(/\s+$/, '')}\n${FENCE}`
      : options.markdownOf(contents()) || flat;
    return text.trim();
  };

  const quotedContents = (range: Range): DocumentFragment => {
    const contents = range.cloneContents();
    for (const left of Array.from(contents.querySelectorAll(UNQUOTED))) left.remove();
    return contents;
  };

  const quotedText = (range: Range): string => quotedContents(range).textContent || '';

  // The text nodes of `root` that a quote can hold.
  const quotedNodes = (root: Node): TreeWalker =>
    document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) =>
      node.parentElement?.closest(UNQUOTED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    );

  // Generated speed text contributes no comment offset.
  const quoteContents = (block: Element, range: Range): DocumentFragment => {
    const contents = quotedContents(range);
    for (const speed of Array.from(contents.querySelectorAll('[data-comment-metadata="speed"]'))) {
      speed.remove();
    }
    return contents;
  };

  const lineQuote = (block: Element | null): string => {
    if (!block) {
      return '';
    }
    if (block.closest('pre')) {
      return quoteOf(block, () => contentRange(block).cloneContents(), block.textContent || '');
    }
    const range = contentRange(block);
    const contents = quoteContents(block, range);
    return quoteOf(block, () => contents, contents.textContent || '');
  };

  const lineBlock = (at: Element | null, card: Element): Element | null => {
    if (!at || at.closest('.notesec') || outsideCommentMarks(at)) {
      return null;
    }
    const block = at.closest(QUOTE_BLOCKS);
    return block && card.contains(block) ? block : null;
  };

  // Saving and drawing offsets count the same blocks, including the undrawn ends of record lists.
  const FOLDED_ROWS = '[data-folded-rows]';
  const countedBlocks = function* (card: Element): Generator<CountedBlock> {
    const now = Date.now();
    for (const node of card.querySelectorAll(`${QUOTE_BLOCKS}, ${FOLDED_ROWS}`)) {
      if (node.closest('.notesec') || outsideCommentMarks(node)) continue;
      if (node.matches(FOLDED_ROWS)) {
        const list = node.parentElement && recordRowLists.get(node.parentElement);
        if (!list) continue;
        if (list.agents) {
          for (let index = list.shown; index < list.agents.length; index++) {
            yield { node, foldedQuote: agentLineQuote(list.agents[index], now) };
          }
        } else {
          const commits = list.commits();
          for (let index = list.shown; index < commits.length; index++) {
            yield { node, foldedQuote: commitLineQuote(commits[index]) };
          }
        }
      } else {
        yield { node };
      }
    }
  };

  // The length a whole block adds to the offsets after it. The clock rewrites a heading's age and duration.
  const countedLength = (block: Element, quote: string): number => {
    const timing = block.matches('.cardheading') ? block.querySelector('.timing') : null;
    const drift = timing ? TIMING_LENGTH - (timing.textContent || '').replace(/\s+/g, ' ').trim().length : 0;
    return quote.replace(/\s+/g, ' ').trim().length + 1 + drift;
  };

  const offsetInBlock = (block: Element, node: Node, offset: number): number => {
    const before = contentRange(block);
    before.setEnd(node, offset);
    return (quoteContents(block, before).textContent || '').replace(/\s+/g, ' ').trimStart().length;
  };

  const offsetOf = (card: Element, part: CommentPart, node: Node, offset: number): number | undefined => {
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const block = element?.closest(QUOTE_BLOCKS);
    if (!block) {
      return undefined;
    }
    let total = 0;
    for (const { node: candidate, foldedQuote } of countedBlocks(card)) {
      if (partOfNode(candidate) !== part) continue;
      if (candidate === block) {
        try {
          return total + offsetInBlock(candidate, node, offset);
        } catch {
          return total;
        }
      }
      total += countedLength(candidate, foldedQuote ?? lineQuote(candidate));
    }
    return undefined;
  };

  const trimSelectionEnd = (range: Range): Range => {
    const elementOf = (node: Node): Element | null =>
      node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const start = elementOf(range.startContainer)?.closest('.turn:not(.clive), .compaction');
    const end = elementOf(range.endContainer);
    if (!start || (end && start.contains(end) && !end.closest('.notesec') && !outsideCommentMarks(end))) {
      return range;
    }
    const visible = visibleEndOf(range, (node, from, to) => {
      if (node.nodeType !== Node.TEXT_NODE) {
        const box = (node as Element).getBoundingClientRect();
        return !!box.width && !!box.height;
      }
      if (node.parentElement?.closest(UNQUOTED)) return false;
      const contents = document.createRange();
      contents.setStart(node, from);
      contents.setEnd(node, to);
      return contents.getClientRects().length > 0;
    });
    if (!visible) return range;
    const trimmed = range.cloneRange();
    trimmed.setEnd(visible.node, visible.offset);
    return elementOf(trimmed.endContainer)?.closest('.turn:not(.clive), .compaction') === start ? trimmed : range;
  };

  const selectionHere = (): CommentAnchor | null => {
    const selection = view.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      return null;
    }
    const range = trimSelectionEnd(selection.getRangeAt(0));
    const start = range.startContainer;
    const at = start instanceof Element ? start : start.parentElement;
    const endOfStart = start instanceof Text ? start.length : start.childNodes.length;
    if (
      at?.closest(`.said ${UNQUOTED}`) ||
      (range.startOffset === endOfStart && !at?.closest('.notesec') && !outsideCommentMarks(at))
    ) {
      // A selection can start after the last character of the previous part, or in the hidden time of a text.
      const first = textRuns(range.commonAncestorContainer).find(
        ({ node, control }) =>
          !control &&
          node !== start &&
          (node !== range.endContainer || range.endOffset > 0) &&
          !!node.data.trim() &&
          range.intersectsNode(node) &&
          !node.parentElement?.closest(`.saidonly, ${UNQUOTED}`),
      );
      if (first) {
        const trimmed = range.cloneRange();
        trimmed.setStart(first.node, 0);
        return anchorOf(trimmed);
      }
    }
    return anchorOf(range);
  };

  const anchorOf = (range: Range): CommentAnchor | null => {
    const common = range.commonAncestorContainer;
    const node = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
    const host = node?.closest<HTMLElement>('.turn:not(.clive), .compaction');
    const card = host ? cards.get(host) : undefined;
    if (!node || !host || !card) {
      return null;
    }
    const ends = [range.startContainer, range.endContainer].map((end) =>
      end.nodeType === Node.ELEMENT_NODE ? (end as Element) : end.parentElement,
    );
    const at = ends[0] && host.contains(ends[0]) ? ends[0] : node;
    const part = partOfNode(at);
    const text = quoteOf(node, () => quotedContents(range), quotedText(range));
    const metadata = node.closest('[data-comment-metadata="speed"]');
    const metadataBlock = metadata?.closest('.agenthead') ?? metadata?.closest(QUOTE_BLOCKS);
    const contents = node.closest('pre') || metadataBlock ? null : quoteContents(node, range);
    const matchQuote = metadataBlock
      ? lineQuote(metadataBlock)
      : contents
        ? quoteOf(node, () => contents, contents.textContent || '')
        : text;
    const rect = range.getBoundingClientRect();
    if (!text || (!rect.width && !rect.height)) {
      return null;
    }
    const commentable =
      ends.every((end) => !!end && !end.closest('.notesec') && !outsideCommentMarks(end)) &&
      host.classList.contains('turn');
    if (!commentable) {
      return null;
    }
    return {
      card,
      text,
      ...(matchQuote !== text ? { matchQuote } : {}),
      part,
      offset: offsetOf(host, part, metadataBlock ?? range.startContainer, metadataBlock ? 0 : range.startOffset),
      rect,
      range: range.cloneRange(),
    };
  };

  // Refresh menu contexts for connected cards, including live cards, registered in the card map.
  const writeContextsWhere = (matches: (host: HTMLElement, card: CommentCard) => boolean) => {
    for (const host of Array.from(document.querySelectorAll<HTMLElement>('.turn, .compaction'))) {
      const card = cards.get(host);
      if (!card || !matches(host, card)) {
        continue;
      }
      const labeled = options.labeled(card.sessionId);
      const selected = selectionContextKey === host.dataset.key;
      host.dataset.vscodeContext = JSON.stringify(
        turnMenuContext(card, options.read.isRead(card), 'body', notesOn(card).length > 0, selected, labeled),
      );
      const heads = host.querySelectorAll<HTMLElement>('.head, .turnmenu');
      const body = host.querySelector<HTMLElement>('.body');
      for (const head of Array.from(heads)) {
        const context = turnMenuContext(
          card,
          options.read.isRead(card),
          'head',
          notesOn(card).length > 0,
          selected,
          labeled,
        );
        if (context) {
          head.dataset.vscodeContext = JSON.stringify(context);
        } else {
          delete head.dataset.vscodeContext;
        }
      }
      if (body) {
        const context = turnMenuContext(
          card,
          options.read.isRead(card),
          'body',
          notesOn(card).length > 0,
          selected,
          labeled,
        );
        if (context) {
          body.dataset.vscodeContext = JSON.stringify(context);
        } else {
          delete body.dataset.vscodeContext;
        }
      }
    }
  };
  const writeCardContexts = (key: string) => writeContextsWhere((host) => host.dataset.key === key);

  const sameRange = (left: Range | undefined, right: Range | undefined): boolean =>
    !!left &&
    !!right &&
    left.startContainer === right.startContainer &&
    left.startOffset === right.startOffset &&
    left.endContainer === right.endContainer &&
    left.endOffset === right.endOffset;

  const refreshSelectionContext = (selection: CommentAnchor | null = selectionHere()) => {
    const next = selection?.card.key ?? null;
    const previous = selectionContextKey;
    selectionContextKey = next;
    if (previous && previous !== next) {
      writeCardContexts(previous);
    }
    if (next) {
      writeCardContexts(next);
    }
  };

  const placeAcross = (host: HTMLElement, rect: DOMRect) => {
    host.style.left = `${Math.max(4, Math.min(rect.left, view.innerWidth - (host.offsetWidth || 90) - 4))}px`;
  };

  const panelWidth = (): number => document.documentElement.clientWidth || view.innerWidth;
  const textSize = (): number => Number.parseFloat(view.getComputedStyle(document.body).fontSize) || 13;
  const surfaceWidth = (): number =>
    drawnCommentWidth(commentWidth, textSize(), Math.max(0, panelWidth() - 2 * SURFACE_EDGE));

  // The height outside the textarea, including the form padding and field border.
  const aroundField = (host: HTMLElement, area: HTMLTextAreaElement): number => {
    const head = host.querySelector<HTMLElement>('.floathead');
    const form = area.closest<HTMLElement>('.noteedit')!;
    const borders = 2;
    return form.offsetHeight - area.offsetHeight + (head?.offsetHeight ?? 0) + borders;
  };

  const setSize = (area: HTMLElement, name: string, value: string) => {
    if (area.style.getPropertyValue(name) !== value) area.style.setProperty(name, value);
  };

  const placeQuoteGrip = (area: HTMLTextAreaElement) => {
    let width = 0;
    if (area.scrollHeight > area.clientHeight) {
      const gutter = area.offsetWidth - area.clientWidth;
      // An overlay scrollbar can grow to 16px under the pointer.
      width = gutter > 0 ? gutter : 16;
    }
    setSize(area.parentElement!, '--note-scrollbar-width', `${width}px`);
  };

  const fieldKey = (area: HTMLTextAreaElement): string => area.closest<HTMLElement>('.marknote')?.dataset.note ?? '';

  // Bound each text field, so that the list heading and its buttons fit in the space the surface has. A height the reader
  // chose has no other limit.
  const sizeFields = (host: HTMLElement, available: number, lines: number, spot: SurfaceSpot) => {
    for (const area of Array.from(host.querySelectorAll<HTMLTextAreaElement>('.notearea'))) {
      const chosen = spot.heights.get(fieldKey(area));
      const free = Math.max(0, available - aroundField(host, area));
      const room = chosen === undefined ? Math.min(view.innerHeight / 2, free) : free;
      setSize(area, 'height', chosen === undefined ? '' : `${chosen}px`);
      setSize(area, '--field-most', chosen === undefined ? '' : '100vh');
      setSize(area, '--field-lines', String(lines));
      setSize(area, '--field-room', `${room}px`);
    }
  };

  // The height of a comment box whose text field shows one line.
  const leastHeight = (host: HTMLElement): number => {
    const area = host.querySelector<HTMLTextAreaElement>('.notearea')!;
    const style = view.getComputedStyle(area);
    const pixels = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0;
    return aroundField(host, area) + pixels('--field-line') + pixels('--field-frame');
  };

  // Place an open comment box or list beside its source, or where the reader moved it. The text field gives up a line
  // before the surface covers the source. A surface that no side holds covers part of it and keeps its side. After a
  // resize, the surface has only the space under its top.
  const placeSurface = (host: HTMLElement, rect: DOMRect, limits: FloatLimits, gap: number, spot: SurfaceSpot) => {
    if (spot.hold !== limits.bottom) spot.hold = null;
    const highest = spot.hold === null ? limits.top : Math.max(limits.top, spot.top ?? limits.top);
    const available = Math.max(0, limits.bottom - highest);
    const width = surfaceWidth();
    host.style.width = `${width}px`;
    host.style.maxHeight = `${available}px`;
    const measure = (lines: number): number => {
      sizeFields(host, available, lines, spot);
      return Math.min(host.offsetHeight, available);
    };
    let top = spot.top;
    if (top === null) spot.lines = COMMENT_LINES;
    let height = measure(spot.lines);
    if (top === null) {
      const room = { above: rect.top - gap - limits.top, below: limits.bottom - rect.bottom - gap };
      let side = commentSide(height, room, spot.side);
      if (!side) {
        spot.lines = COMMENT_TIGHT_LINES;
        height = measure(spot.lines);
        side = commentSide(height, room, spot.side);
        if (!side) {
          spot.lines = COMMENT_LINES;
          height = measure(spot.lines);
        }
      }
      spot.side = side ?? spot.side ?? (room.above >= room.below ? 'above' : 'below');
      top = spot.side === 'above' ? rect.top - gap - height : rect.bottom + gap;
    }
    host.style.top = `${Math.max(limits.top, Math.min(top, limits.bottom - height))}px`;
    const left = Math.min(spot.left ?? rect.left, panelWidth() - width - SURFACE_EDGE);
    host.style.left = `${Math.max(SURFACE_EDGE, left)}px`;
  };

  const surfaceOf = (node: Element): Surface | null => {
    if (editor && quoteFloat?.contains(node)) {
      return { host: quoteFloat, spot: editorSpot, place: refreshSelection };
    }
    if (markOpen && markFloat?.contains(node)) {
      return { host: markFloat, spot: listSpot, place: fitMarkFloat };
    }
    return null;
  };

  // Keep the place the surface reached, so a drag past the edge of the panel leaves nothing to drag back.
  const moveSurface = ({ host, spot, place }: Surface, left: number, top: number) => {
    if (spot.top === null) spot.lines = COMMENT_LINES;
    spot.left = left;
    spot.top = top;
    spot.hold = null;
    spot.moved = true;
    place();
    const box = host.getBoundingClientRect();
    spot.left = box.left;
    spot.top = box.top;
  };

  // The height a field gets from a resize that starts now. The surface stops at the prompt box. A list that already
  // scrolls can give its field some of the space used by other comments.
  const fieldStretch = (area: HTMLTextAreaElement, start: DOMRect): ((down: number) => number) => {
    const height = area.offsetHeight;
    const rows = area.closest('.marknotes');
    const scrolls = !!rows && rows.scrollHeight > rows.clientHeight;
    return (down) => {
      const below = scrolls ? Infinity : Math.max(0, surfaceBounds().bottom - start.bottom);
      return Math.max(0, height + Math.min(down, below));
    };
  };

  // Resize a surface and one of its fields. The top left corner of the surface stays in its place, and a size without
  // a new value stays as it was chosen. A list without an open edit has no field, so only its width changes. Keep the
  // height that placement drew, which can be less than the one asked for. A height that changes nothing on screen leaves
  // the earlier choice, or automatic growth, as it was.
  const sizeSurface = (
    { spot, place }: Surface,
    area: HTMLTextAreaElement | null,
    start: DOMRect,
    size: { width?: number; height?: number },
  ) => {
    if (size.width === undefined && !area) return;
    const before = { left: spot.left, top: spot.top, hold: spot.hold };
    spot.left = start.left;
    spot.top = start.top;
    spot.hold = surfaceBounds().bottom;
    if (size.width !== undefined) commentWidth = clampCommentWidth(size.width / textSize());
    if (area) sizedField = area;
    if (!area || size.height === undefined) {
      place();
      return;
    }
    const key = fieldKey(area);
    const chosen = spot.heights.get(key);
    const drawn = area.offsetHeight;
    spot.heights.set(key, size.height);
    place();
    if (area.offsetHeight !== drawn) {
      spot.heights.set(key, area.offsetHeight);
      return;
    }
    if (chosen === undefined) spot.heights.delete(key);
    else spot.heights.set(key, chosen);
    if (size.width === undefined) Object.assign(spot, before);
    // Take the height that was tried off the field.
    place();
  };

  // The field that the corner and the grip resize: the one in the comment box, or in the list the edit that last had the focus, or the
  // only edit.
  const gripField = ({ host }: Surface): HTMLTextAreaElement | null => {
    if (host !== markFloat) return host.querySelector<HTMLTextAreaElement>('.notearea');
    const areas = [...openEdits.keys()];
    return areas.find((area) => openEdits.get(area)!.id === lastEdit) ?? (areas.length === 1 ? areas[0] : null);
  };

  // Follow one pointer in a drag of `grab` with pointer capture. A press of another pointer starts no drag meanwhile.
  // `moved` tells which axes the pointer has moved along, so that a drag along one axis leaves the other size alone.
  // The canceled mouse press keeps the focus and starts no text selection. A press of a button in `grab` is a press of
  // that button, unless the button is the grip.
  const dragSurface = (
    grab: HTMLElement,
    begin: (
      surface: Surface,
      start: DOMRect,
    ) => (across: number, down: number, moved: { across: boolean; down: boolean }) => void,
    done?: () => void,
  ) => {
    const grabs = (event: MouseEvent) =>
      event.button === 0 && !(event.target as Element).closest('button:not(.notegrip)');
    grab.addEventListener('mousedown', (event) => {
      if (grabs(event)) event.preventDefault();
    });
    grab.addEventListener('pointerdown', (event) => {
      const surface = surfaceOf(grab);
      if (!grabs(event) || !surface || endDrag) return;
      const { pointerId } = event;
      const apply = begin(surface, surface.host.getBoundingClientRect());
      grab.setPointerCapture(pointerId);
      const axes = { across: false, down: false };
      const moved = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        const across = move.clientX - event.clientX;
        const down = move.clientY - event.clientY;
        if (surfaceOf(grab)?.spot !== surface.spot || (!across && !down && !grab.classList.contains('dragging')))
          return;
        grab.classList.add('dragging');
        axes.across ||= across !== 0;
        axes.down ||= down !== 0;
        apply(across, down, axes);
      };
      const endings = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
      const ended = (end?: PointerEvent) => {
        if (end && end.pointerId !== pointerId) return;
        endDrag = null;
        grab.removeEventListener('pointermove', moved);
        for (const type of endings) document.removeEventListener(type, ended, true);
        if (!end && grab.hasPointerCapture(pointerId)) grab.releasePointerCapture(pointerId);
        if (grab.classList.contains('dragging')) done?.();
        grab.classList.remove('dragging');
      };
      endDrag = ended;
      grab.addEventListener('pointermove', moved);
      // The first of these events ends the drag. Removing the element can drop a capture that has not taken effect yet,
      // and then only the release or the cancellation arrives.
      for (const type of endings) document.addEventListener(type, ended, true);
    });
  };

  const gripKey = (event: KeyboardEvent, grip: HTMLElement) => {
    const surface = surfaceOf(grip);
    if (!surface || event.ctrlKey || event.altKey || event.metaKey) return;
    const box = surface.host.getBoundingClientRect();
    const across = event.key === 'ArrowLeft' ? -COMMENT_STEP : event.key === 'ArrowRight' ? COMMENT_STEP : 0;
    const down = event.key === 'ArrowUp' ? -COMMENT_STEP : event.key === 'ArrowDown' ? COMMENT_STEP : 0;
    if (event.key === 'Home' && !event.shiftKey) {
      commentWidth = COMMENT_WIDTH_EM;
      Object.assign(surface.spot, freshSpot());
      surface.place();
      options.save();
    } else if (event.shiftKey && across) {
      sizeSurface(surface, null, box, { width: Math.min(box.width + across, panelWidth() - 2 * SURFACE_EDGE) });
      options.save();
    } else if (event.shiftKey && down) {
      const area = gripField(surface);
      if (!area) return;
      sizeSurface(surface, area, box, { height: fieldStretch(area, box)(down) });
    } else if (!event.shiftKey && (across || down)) {
      moveSurface(surface, box.left + across, box.top + down);
    } else {
      return;
    }
    if (markOpen && surface.host === markFloat) markOpen.pinned = true;
    event.preventDefault();
    event.stopPropagation();
    // Writing the hint again moves an open hint to the new place of the grip.
    grip.dataset.hint = grip.getAttribute('aria-label') ?? '';
  };

  const surfaceGrip = (name: string): HTMLButtonElement => {
    const grip = el('button', 'notegrip');
    grip.type = 'button';
    grip.dataset.hint = name;
    grip.dataset.hintDetail = COMMENT_ACTIONS.moveKeys;
    grip.appendChild(gripIcon(document));
    actionable(grip, name, 'notegrip');
    grip.addEventListener('keydown', (event) => gripKey(event, grip));
    return grip;
  };

  const dragMoves = (grab: HTMLElement) =>
    dragSurface(
      grab,
      (surface, start) => (across, down) => moveSurface(surface, start.left + across, start.top + down),
    );

  // The one place that resizes a surface with the pointer. It changes the shared width and the height of the field. The
  // grip changes both from the keyboard, so it stays out of the accessibility tree. The browser draws its mark.
  const surfaceCorner = (): HTMLDivElement => {
    const corner = el('div', 'notecorner');
    corner.setAttribute('aria-hidden', 'true');
    corner.appendChild(el('div', 'notecornermark'));
    dragSurface(
      corner,
      (surface, start) => {
        const area = gripField(surface);
        const heightAt = area && fieldStretch(area, start);
        return (across, down, moved) =>
          sizeSurface(surface, area, start, {
            width: moved.across ? Math.min(start.width + across, panelWidth() - SURFACE_EDGE - start.left) : undefined,
            height: moved.down ? heightAt?.(down) : undefined,
          });
      },
      () => options.save(),
    );
    return corner;
  };

  const placeDown = (host: HTMLElement, top: number, limits: FloatLimits) => {
    const height = host.offsetHeight || 26;
    host.style.top = `${Math.max(limits.top, Math.min(top, limits.bottom - height))}px`;
  };

  // Keep the open comment list, scrolled when it is too tall, between the panel top and the prompt box. Then scroll the
  // list to the whole edit form the reader resizes or writes in, so Save stays in view. A list too short for the form
  // shows the resized field or the focused control instead, such as the line being typed.
  const fitMarkFloat = () => {
    if (!markFloat || !markOpen) return;
    placeSurface(markFloat, markOpen.rect, listBounds(), LIST_GAP, listSpot);
    const rows = markFloat.querySelector<HTMLElement>('.marknotes');
    const target = sizedField && rows?.contains(sizedField) ? sizedField : document.activeElement;
    const form = target?.closest<HTMLElement>('.noteedit');
    if (!rows || !target || !form || !rows.contains(form)) return;
    const shown = rows.getBoundingClientRect();
    const box = (form.offsetHeight <= rows.clientHeight ? form : target).getBoundingClientRect();
    // A target taller than the list keeps its top in view, so a second placement scrolls nothing.
    rows.scrollTop += Math.min(box.top - shown.top, Math.max(0, box.bottom - shown.bottom));
  };

  // Place the Comment action above its source, or below it when it does not fit above.
  const placeFloat = (host: HTMLElement, rect: DOMRect, limits: FloatLimits) => {
    const height = host.offsetHeight || 26;
    placeDown(host, rect.top > height + limits.top ? rect.top - height - 4 : rect.bottom + 6, limits);
    placeAcross(host, rect);
  };

  const floatBounds = (): FloatLimits => uncoveredBounds(view);

  const surfaceTop = () => panelTop(view) + SURFACE_EDGE;

  const surfaceBounds = (): FloatLimits => {
    const { top, bottom } = floatBounds();
    return { top: Math.max(top, surfaceTop()), bottom: bottom - SURFACE_EDGE };
  };

  // The comment list paints above the headings, so only the parts above the panel limit its top.
  const listBounds = (): FloatLimits => ({ top: surfaceTop(), bottom: surfaceBounds().bottom });

  // Give composing Escape to the input method before the field, its menu, or the Stop hint can take it.
  const captureCommentEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    if (event.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (options.dismissStopHint()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const holdMarkOpen = () => {
    if (markLeaving) {
      clearTimeout(markLeaving);
      markLeaving = null;
    }
  };

  const unlightMarks = () => {
    for (const span of Array.from(document.querySelectorAll('.cmark.lit, .cmark.dulled'))) {
      span.classList.remove('lit', 'dulled');
    }
  };

  const cardHostOf = (node: Element): HTMLElement | null => node.closest<HTMLElement>('.turn:not(.clive), .compaction');

  const placeOf = (mark: CommentMark): MarkPlace => ({
    host: cardHostOf(mark),
    ids: mark._ids ?? [],
    top: mark.isConnected ? mark.getBoundingClientRect().top : null,
  });

  // Find a replacement mark by a shared comment ID.
  const markAt = (place: MarkPlace): CommentMark | null => {
    if (!place.host?.isConnected) {
      return null;
    }
    return (
      Array.from(place.host.querySelectorAll<CommentMark>('.linemark')).find((mark) =>
        (mark._ids ?? []).some((id) => place.ids.includes(id)),
      ) ?? null
    );
  };

  // Check visibility between the sticky heading and fixed Prompt box.
  const onScreen = (node: HTMLElement): boolean => {
    const box = node.getBoundingClientRect();
    if ((!box.width && !box.height) || node.dataset.clipped !== undefined) {
      return false;
    }
    // A bounded Activity message hides what lies below its cut.
    const cut = node.closest('.saidtext:not(.is-full)');
    if (cut && box.top >= cut.getBoundingClientRect().bottom) {
      return false;
    }
    const bounds = floatBounds();
    return box.top >= bounds.top && box.bottom <= bounds.bottom;
  };

  // True below the cut of a bounded message, and inside a closed section or card. A filtered row removes its mark instead,
  // and an open edit of that comment stays open.
  const markHidden = (mark: CommentMark): boolean =>
    mark.isConnected && (mark.dataset.clipped !== undefined || !mark.getClientRects().length);

  const nearestOnScreen = (nodes: HTMLElement[], top: number): HTMLElement | null => {
    let best: HTMLElement | null = null;
    let distance = Infinity;
    for (const node of nodes) {
      if (!onScreen(node)) {
        continue;
      }
      const gap = Math.abs(node.getBoundingClientRect().top - top);
      if (gap < distance) {
        best = node;
        distance = gap;
      }
    }
    return best;
  };

  const focusQuietly = (target: HTMLElement) => {
    quietFocus = true;
    try {
      target.focus({ preventScroll: true });
    } finally {
      quietFocus = false;
    }
  };

  // Return focus to the original visible mark, then the nearest visible mark, then the nearest visible control. Prevent scrolling during focus restoration.
  const returnFocus = (place: MarkPlace) => {
    const top = place.top ?? floatBounds().top;
    const host = place.host?.isConnected ? place.host : null;
    const same = markAt(place);
    const target =
      (same && onScreen(same) ? same : null) ??
      (host ? nearestOnScreen(Array.from(host.querySelectorAll<HTMLElement>('.linemark')), top) : null) ??
      nearestOnScreen(
        Array.from(
          options.list.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
          ),
        ),
        top,
      );
    if (target) {
      focusQuietly(target);
    }
  };

  // Redraw the source card's annotations immediately unless text selection requires deferral.
  const sweepPlace = (place: MarkPlace) => {
    const body = place.host?.isConnected ? place.host.querySelector<HTMLElement>('.body') : null;
    const card = place.host ? cards.get(place.host) : undefined;
    if (!body || !card || !place.host) {
      return;
    }
    if (selectionWithin(place.host)) {
      heldSweeps.add(body);
      return;
    }
    renderAnnotations(body, card);
  };

  // Close the list. With `settle`, release deferred redraws and restore focus when requested or when focus was inside the list.
  const shutMarkFloat = (refocus: boolean, settle: boolean): MarkPlace | null => {
    const previous = markOpen;
    const inside = !!(markFloat && document.activeElement && markFloat.contains(document.activeElement));
    markOpen = null;
    pressingList = false;
    if (markFloat) {
      for (const area of openEdits.keys()) {
        options.releaseSlash(area);
        markWatch?.unobserve(area);
      }
      openEdits.clear();
      listSpot = freshSpot();
      markFloat.hidden = true;
      markFloat.replaceChildren();
    }
    if (!previous) {
      return null;
    }
    unlightMarks();
    markWatch?.unobserve(previous.mark);
    previous.mark.setAttribute('aria-expanded', 'false');
    previous.mark.removeAttribute('aria-describedby');
    const place = placeOf(previous.mark);
    if (!settle) {
      return place;
    }
    release();
    if (refocus || inside) {
      sweepPlace(place);
      returnFocus(place);
    }
    retryDrafts();
    return place;
  };

  const closeMarkFloat = (refocus = false, finishedId?: string) => {
    parkEdits(finishedId === undefined ? 'dismiss' : 'finish', finishedId);
    shutMarkFloat(refocus, true);
  };

  // Close the list of a mark that stopped showing, and move the focus off such a mark.
  const leaveHiddenMark = (focused: Element | null) => {
    const mark = focused?.closest<CommentMark>('.linemark');
    // Closing the list can redraw the card and remove the mark, so read its place first.
    const place = mark && markHidden(mark) ? placeOf(mark) : null;
    if (markOpen && markHidden(markOpen.mark)) {
      closeMarkFloat();
    }
    // The browser can blur a hidden mark before this runs.
    if (place && [mark, document.body].includes(document.activeElement as HTMLElement)) {
      returnFocus(place);
    }
  };

  // Detach the list before replacing its mark. Preserve its location and focused control without releasing redraws mid-draw.
  const takeListOff = (node: Element) => {
    if (!markOpen?.mark || !node.contains(markOpen.mark)) {
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const control = markFloat && active && markFloat.contains(active) ? (active.dataset.control ?? '') : null;
    const pinned = markOpen.pinned;
    const spot = listSpot;
    const place = shutMarkFloat(false, false);
    if (place) {
      listToReopen = { place, pinned, control, spot };
    }
  };

  const putListBack = (body: Element) => {
    const pending = listToReopen;
    if (!pending?.place.host || !pending.place.host.contains(body)) {
      return;
    }
    listToReopen = null;
    const mark = pending.pinned ? markAt(pending.place) : null;
    if (!mark || markHidden(mark)) {
      if (pending.control !== null) {
        returnFocus(pending.place);
      }
      retryDrafts();
      return;
    }
    openMarkFloat(mark, false);
    if (markOpen) {
      markOpen.pinned = true;
      listSpot = pending.spot;
      fitMarkFloat();
    }
    if (pending.control === null || !markFloat) {
      return;
    }
    const same = pending.control
      ? Array.from(markFloat.querySelectorAll<HTMLElement>('[data-control]')).find(
          (node) => node.dataset.control === pending.control,
        )
      : null;
    const target = same ?? markFloat.querySelector<HTMLElement>('.noteact');
    if (target) {
      target.focus({ preventScroll: true });
    } else {
      returnFocus(pending.place);
    }
  };

  const markHost = (): HTMLDivElement => {
    if (markFloat) {
      return markFloat;
    }
    markFloat = el('div', 'markfloat notesec');
    markFloat.id = options.nextId('markfloat');
    markFloat.hidden = true;
    markFloat.setAttribute('role', 'region');
    markFloat.setAttribute('aria-label', 'Comments');
    markFloat.addEventListener('keydown', captureCommentEscape, true);
    markFloat.addEventListener('mouseenter', holdMarkOpen);
    markFloat.addEventListener('focusin', (event) => {
      sizedField = null;
      const form = (event.target as Element).closest('.noteedit');
      if (form) lastEdit = form.parentElement?.dataset.note ?? null;
    });
    markFloat.addEventListener('input', () => {
      sizedField = null;
    });
    // A primary press pins the list through mark blur and holds card redraws until the press ends.
    markFloat.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || !markOpen) {
        return;
      }
      markOpen.pinned = true;
      pressingList = true;
    });
    markFloat.addEventListener('mouseleave', () => {
      holdMarkOpen();
      markLeaving = setTimeout(() => {
        markLeaving = null;
        if (markOpen && !markOpen.pinned) {
          closeMarkFloat();
        }
      }, MARK_LEAVE_MS);
    });
    markFloat.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && (event.repeat || !options.hintTakesEscape())) {
        event.stopPropagation();
        if (event.repeat) return;
        const id = (event.target as Element).closest('.noteedit')?.parentElement?.dataset.note;
        if (id) {
          finishEdit(id);
        } else {
          closeMarkFloat(true);
        }
      }
    });
    document.body.appendChild(markFloat);
    if (typeof ResizeObserver === 'function') {
      // An edit form makes the list taller, and so does text that makes its field grow. The prompt box moves the lowest
      // place of the list when it changes its height.
      markWatch = new ResizeObserver(() => {
        // A mark in a section or card that closes loses its size.
        if (markOpen && markHidden(markOpen.mark)) {
          closeMarkFloat();
        } else {
          fitMarkFloat();
        }
      });
      for (const node of [markFloat, ...panelFoot(document)]) markWatch.observe(node);
    }
    return markFloat;
  };

  const cardOfRange = (range: Range): HTMLElement | null => {
    const within = range.commonAncestorContainer;
    const node = within.nodeType === Node.ELEMENT_NODE ? (within as Element) : within.parentElement;
    return node?.closest<HTMLElement>('.turn:not(.clive), .compaction') ?? null;
  };

  const unpaint = (root: Element, className: string) => {
    for (const span of Array.from(root.querySelectorAll<HTMLElement>(`span.${className}`))) {
      const parent = span.parentNode;
      if (!parent) {
        continue;
      }
      while (span.firstChild) {
        parent.insertBefore(span.firstChild, span);
      }
      parent.removeChild(span);
    }
    root.normalize();
  };

  // Every text node under `root`. The text of a control, such as a session link, counts toward positions and takes no tint.
  const textRuns = (root: Node): Array<{ node: Text; control: boolean }> => {
    const runs: Array<{ node: Text; control: boolean }> = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      runs.push({ node: node as Text, control: !!node.parentElement?.closest('button:not(.head), .notesec') });
    }
    return runs;
  };

  const selectionParts = (range: Range): CommentPart[] => {
    const root = range.commonAncestorContainer;
    if (root instanceof Text) return [partOfNode(root.parentElement)];
    const parts: CommentPart[] = [];
    for (const { node, control } of textRuns(root)) {
      if (control || !range.intersectsNode(node) || outsideCommentMarks(node.parentElement)) continue;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.length;
      if (!node.data.slice(from, to).trim()) continue;
      const part = partOfNode(node.parentElement);
      if (part !== parts.at(-1)) parts.push(part);
    }
    return parts;
  };

  const wrapText = (root: Element, from: number, to: number, className: string, ids = '') => {
    let at = 0;
    const wanted: Array<{ node: Text; from: number; to: number }> = [];
    for (const { node, control } of textRuns(root)) {
      const end = at + node.length;
      const start = Math.max(from, at);
      const finish = Math.min(to, end);
      if (!control && finish > start && !isUndrawnSpace(node)) {
        wanted.push({ node, from: start - at, to: finish - at });
      }
      at = end;
    }
    for (let index = wanted.length - 1; index >= 0; index -= 1) {
      const run = wanted[index];
      let node = run.node;
      if (run.to < node.length) {
        node.splitText(run.to);
      }
      if (run.from > 0) {
        node = node.splitText(run.from);
      }
      const span = el('span', className);
      if (ids) {
        span.dataset.notes = ids;
      }
      node.parentNode?.insertBefore(span, node);
      span.appendChild(node);
    }
  };

  const paintRange = (range: Range, className: string) => {
    if (range.collapsed) {
      return;
    }
    const runs: Array<{ node: Text; from: number; to: number }> = [];
    const take = (node: Text) => {
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.length;
      if (to > from && !isUndrawnSpace(node)) {
        runs.push({ node, from, to });
      }
    };
    const within = range.commonAncestorContainer;
    if (within.nodeType === Node.TEXT_NODE) {
      take(within as Text);
    } else {
      for (const run of textRuns(within)) {
        if (!run.control && range.intersectsNode(run.node) && !run.node.parentElement?.closest(UNQUOTED)) {
          take(run.node);
        }
      }
    }
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const run = runs[index];
      let node = run.node;
      if (run.to < node.length) {
        node.splitText(run.to);
      }
      if (run.from > 0) {
        node = node.splitText(run.from);
      }
      const span = el('span', className);
      node.parentNode?.insertBefore(span, node);
      span.appendChild(node);
    }
  };

  const quoteWord = (onPress: () => void): HTMLButtonElement => {
    const word = el('button', 'quoteact', COMMENT_ACTIONS.write);
    word.type = 'button';
    word.tabIndex = -1;
    word.appendChild(el('span', 'quotekey', COMMENT_ACTIONS.writeKey));
    word.addEventListener('mousedown', (event) => event.preventDefault());
    actionable(word, COMMENT_ACTIONS.writeName, null, onPress);
    return word;
  };

  const quoteHost = (): HTMLDivElement => {
    if (quoteFloat) {
      return quoteFloat;
    }
    quoteFloat = el('div', 'quotefloat');
    quoteFloat.hidden = true;
    quoteBar = el('div', 'quotebar');
    quoteSlot = el('div', 'quoteslot');
    quoteSlot.hidden = true;
    quoteSlot.addEventListener('keydown', captureCommentEscape, true);
    quoteBar.appendChild(
      quoteWord(() => {
        const found = selectionHere();
        if (found) {
          openEditor(found);
        }
      }),
    );
    quoteFloat.append(quoteBar, quoteSlot, surfaceCorner());
    document.body.appendChild(quoteFloat);
    return quoteFloat;
  };

  // The comment box moves from the grip in its field and the space beside its buttons. The comment list moves from its
  // heading.
  const noteEditor = (
    session: string,
    text: string,
    onSave: (words: string) => void,
    onCancel: () => void,
    moves: boolean,
  ): CommentForm => {
    const form = el('form', 'noteedit') as CommentForm;
    form.setAttribute('aria-label', COMMENT_ACTIONS.editor);
    const id = options.nextId('notebox');
    const label = el('label', 'notelabel saidonly', COMMENT_ACTIONS.editor);
    label.htmlFor = id;
    const area = el('textarea', 'notearea');
    area.id = id;
    area.rows = COMMENT_LINES;
    area.value = text;
    area.placeholder = COMMENT_ACTIONS.editorHint;
    const field = el('div', 'notefield');
    field.appendChild(area);
    form.append(label, field);
    form.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || (event.target !== form && event.target !== field)) return;
      event.preventDefault();
      area.focus({ preventScroll: true });
    });
    options.attachSlash(area);
    options.attachLineClipboard(area);
    const cancel = el('button', 'launchback notecancel', COMMENT_ACTIONS.cancel);
    cancel.type = 'button';
    actionable(cancel, `${COMMENT_ACTIONS.cancel}. ${COMMENT_ACTIONS.cancelKey}`, null, (event) => {
      event.stopPropagation();
      onCancel();
    });
    const save = el('button', 'launchcreate notesave', COMMENT_ACTIONS.save);
    save.type = 'submit';
    actionable(
      save,
      `${COMMENT_ACTIONS.save}. ${keyText(COMMENT_ACTIONS.editorKeys, options.platform)}`,
      null,
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        onSave(area.value);
      },
    );
    const acts = el('div', 'launchactions');
    acts.append(cancel, save);
    if (moves) {
      const grip = surfaceGrip(COMMENT_ACTIONS.moveBox);
      field.appendChild(grip);
      dragMoves(grip);
      dragMoves(acts);
    }
    form.appendChild(acts);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      onSave(area.value);
    });
    area.addEventListener('input', () => options.post({ type: 'noteEdit', session }), { once: true });
    // Longer text can move a resized surface up again.
    area.addEventListener('input', () => {
      const surface = surfaceOf(area);
      if (surface && surface.spot.hold !== null) {
        surface.spot.hold = null;
        surface.place();
      } else if (moves) {
        placeQuoteGrip(area);
      }
    });
    form.addEventListener('keydown', (event) => {
      // The completion menu of the field took the key.
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (options.hintTakesEscape()) return;
        event.stopPropagation();
        if (!event.repeat) onCancel();
        return;
      }
      if (event.key !== 'Enter') return;
      if (event.target !== area) {
        // Enter activates the focused button through the browser's default action.
        if (event.repeat) event.preventDefault();
        return;
      }
      if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!event.repeat) onSave(area.value);
    });
    form._area = area;
    return form;
  };

  const placeQuoteHost = (rect: DOMRect) => {
    const host = quoteHost();
    if (!editor) {
      const bounds = floatBounds();
      host.style.maxHeight = '';
      // The action passes under the headings and the prompt box when its selection scrolls out of view.
      const inView = rect.bottom > bounds.top && rect.top < bounds.bottom;
      placeFloat(host, rect, inView ? bounds : { top: panelTop(view) + 4, bottom: view.innerHeight - 4 });
      return;
    }
    // In a panel too short for one line of text and the buttons under the headings, the box covers the headings.
    const bounds = surfaceBounds();
    const holds = leastHeight(host) <= bounds.bottom - bounds.top;
    placeSurface(host, rect, holds ? bounds : listBounds(), EDITOR_GAP, editorSpot);
    placeQuoteGrip(host.querySelector<HTMLTextAreaElement>('.notearea')!);
  };

  const refreshSelection = () => {
    if (options.readOnly) return;
    if (editor) {
      placeQuoteHost(editor.rect);
      return;
    }
    const host = quoteHost();
    const found = selectionHere();
    if (!found) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    placeQuoteHost(found.rect);
  };

  const editorIsEmpty = () => quoteSlot?.querySelector<HTMLTextAreaElement>('.notearea')?.value.trim() === '';

  const shutEditor = () => {
    const painted = editor?.painted;
    editor = null;
    editorSpot = freshSpot();
    emptyPress = null;
    quoteResize?.disconnect();
    quoteResize = null;
    if (painted) {
      unpaint(painted, 'csel');
    }
    const area = quoteSlot?.querySelector<HTMLTextAreaElement>('.notearea');
    options.releaseSlash(area ?? null);
    quoteSlot?.replaceChildren();
    if (quoteSlot) {
      quoteSlot.hidden = true;
    }
    if (quoteBar) {
      quoteBar.hidden = false;
    }
    if (quoteFloat) {
      quoteFloat.classList.remove('commenting');
      quoteFloat.style.maxHeight = '';
      quoteFloat.style.width = '';
      quoteFloat.hidden = true;
    }
  };

  const closeEditor = (refocus = true) => {
    const back = refocus && editor?.back;
    shutEditor();
    if (back instanceof HTMLElement && back.isConnected) {
      back.focus({ preventScroll: true });
    }
    release();
    refreshSelection();
    retryDrafts();
  };

  const stopWatchingDraft = (host: HTMLElement) => {
    draftObservers.get(host)?.disconnect();
    draftObservers.delete(host);
  };

  const forgetDraft = (session: string | null, draft: CommentDraft) => {
    const pending = drafts.get(session)!;
    pending.splice(pending.indexOf(draft), 1);
    if (!pending.length) drafts.delete(session);
  };

  const takeEditDraft = (id: string): string | undefined => {
    for (const [session, pending] of drafts) {
      const draft = pending.find((draft) => draft.kind === 'edit' && draft.id === id);
      if (draft) {
        forgetDraft(session, draft);
        return draft.words;
      }
    }
    return undefined;
  };

  const parkEdits = (reason: 'switch' | 'dismiss' | 'finish' | 'fold', finishedId?: string) => {
    const leaving: CommentDraft[] = [];
    // A batch fold keeps changed words for the Edit action even after a session switch.
    const restore = reason === 'fold' ? 'manual' : reason === 'dismiss' ? 'on-return' : 'when-visible';
    for (const [area, { id, turnKey, note }] of openEdits) {
      if (id !== finishedId && (reason === 'switch' || area.value !== note)) {
        leaving.push({ kind: 'edit', turnKey, id, words: area.value, restore });
      }
    }
    if (leaving.length) drafts.set(showing, [...leaving, ...(drafts.get(showing) ?? [])]);
  };

  const parkEditor = (folded = false) => {
    const area = quoteSlot?.querySelector<HTMLTextAreaElement>('.notearea');
    if (editor && area) {
      const {
        card,
        text: quote,
        part,
        offset,
        matchQuote,
        selectedText,
        selectedParts,
        heading,
        uncountedStart,
        agentSelection,
        commitSelection,
      } = editor;
      const draft: CommentDraft = {
        kind: 'new',
        turnKey: card.key,
        words: area.value,
        quote,
        part,
        offset,
        matchQuote,
        selectedText,
        selectedParts,
        heading,
        uncountedStart,
        agentSelection,
        commitSelection,
        waitForRows: folded,
      };
      drafts.set(showing, [draft, ...(drafts.get(showing) ?? [])]);
    }
  };

  const switchView = (next: string | null) => {
    parkEdits('switch');
    parkEditor();
    showing = next;
    for (const draft of drafts.get(showing) ?? []) {
      if (draft.kind === 'edit' && draft.restore === 'on-return') draft.restore = 'when-visible';
    }
    for (const host of draftObservers.keys()) stopWatchingDraft(host);
    menuArm = null;
    listToReopen = null;
    shutEditor();
    shutMarkFloat(false, false);
    refreshSelectionContext();
    release();
  };

  const change = (move: Record<string, unknown>) => {
    options.save();
    options.updateLatest(comments);
    notify();
    options.post({ type: 'note', note: move });
  };

  const write = (
    card: CommentCard,
    quote: string,
    part: CommentPart,
    words: string,
    offset?: number,
    matchQuote?: string,
  ) => {
    if (options.readOnly) return;
    count += 1;
    const note: TurnComment = {
      id: `${Date.now()}:${count}:${Math.random().toString(36).slice(2, 10)}`,
      sessionId: card.sessionId,
      turnKey: card.key,
      part,
      quote,
      ...(matchQuote === undefined ? {} : { matchQuote }),
      ...(offset === undefined ? {} : { offset }),
      note: words,
      headline: card.headline || '',
      sessionTitle: card.sessionTitle || '',
      turnAt: card.startedAt,
      at: Date.now(),
    };
    comments = comments.concat(note);
    options.open.add(card.key);
    const move = { op: 'write', note };
    change(move);
  };

  const agentRowPosition = (
    list: Element,
    index: number,
    { sessionId, description }: AgentRowView,
  ): AgentRowPosition => ({ listId: list.id, index, sessionId, description });

  const findAgentList = (host: Element, listId: string) => host.querySelector(`#${CSS.escape(listId)}`);

  const agentRowIndex = (agents: readonly AgentRowView[], { index, sessionId, description }: AgentRowPosition) => {
    if (!sessionId) {
      const agent = agents[index];
      return agent && agent.sessionId === sessionId && agent.description === description ? index : undefined;
    }

    // Even the former position is ambiguous when more than one row links to the child.
    let match: number | undefined;
    for (let at = 0; at < agents.length; at++) {
      if (agents[at].sessionId !== sessionId) continue;
      if (match !== undefined) return undefined;
      match = at;
    }
    return match;
  };

  const shownAgentRow = (host: Element, position: AgentRowPosition): Element | undefined => {
    const list = findAgentList(host, position.listId);
    if (!list) return undefined;
    const record = recordRowLists.get(list);
    if (!record?.agents) return undefined;
    const index = agentRowIndex(record.agents, position);
    return index !== undefined && index < record.shown ? list.children[index] : undefined;
  };

  const quotedOffset = (root: Element, node: Node, offset: number): number => {
    const before = contentRange(root);
    before.setEnd(node, offset);
    return quotedText(before).length;
  };

  const quotedPoint = (root: Element, from: number) => {
    if (from < 0) return undefined;
    const walker = quotedNodes(root);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (from < node.length) return { node, from };
      from -= node.length;
    }
    return undefined;
  };

  const agentFieldAt = (row: Element, node: Node): AgentQuoteField | undefined => {
    const metric = node.parentElement?.closest('.agentfacts [data-metric]')?.getAttribute('data-metric');
    return metric
      ? `.agentfacts [data-metric="${CSS.escape(metric)}"]`
      : AGENT_QUOTE_FIELDS.find((field) => row.querySelector(field)?.contains(node));
  };

  const agentFieldText = (field: Element): string => {
    const range = contentRange(field);
    // The state word and its nested duration have separate anchors.
    const elapsed = field.matches('.agentstate') ? field.querySelector('.railfor') : null;
    if (elapsed) range.setEndBefore(elapsed);
    return quotedText(range);
  };

  const agentFilesLabel = (field: Element): string => {
    const range = contentRange(field);
    const counts = field.querySelector(SIGNED_FILE_COUNTS)?.parentElement;
    if (counts) range.setEndBefore(counts);
    return quotedText(range).trimEnd();
  };

  const agentQuoteStart = (row: Element, from: number, length: number): AgentQuoteStart | undefined => {
    const point = quotedPoint(row, from);
    if (!point) return undefined;
    const field = agentFieldAt(row, point.node);
    if (field === FILES_QUOTE_FIELD) {
      const count = point.node.parentElement?.closest(SIGNED_FILE_COUNTS);
      if (count?.textContent) {
        return { field, from: quotedOffset(count, point.node, point.from), fileCount: count.textContent };
      }
    }
    const root = field ? row.querySelector(field)! : row;
    const offset = quotedOffset(root, point.node, point.from);
    const text = agentFieldText(root);
    const fromEnd = text.length - offset;
    // A selection that continues past the model starts in its suffix, even when the prefix grows.
    if (field === '.model' && length > fromEnd) return { field, fromEnd };
    const filesLabel = field === FILES_QUOTE_FIELD ? agentFilesLabel(root) : undefined;
    return { field, from: offset, text, filesLabel };
  };

  const signedFileCount = (node: Node) => node.parentElement?.closest(SIGNED_FILE_COUNTS)?.textContent;

  // Capture the quoted positions before painting splits the text nodes.
  const agentSelectionOf = (host: Element, range: Range, text: string): AgentSelection | undefined => {
    const through: AgentRowPosition[] = [];
    let start: AgentSelection['start'];
    let end: AgentSelection['end'];
    const { startContainer, startOffset, endContainer, endOffset } = range;
    for (const marker of host.querySelectorAll(FOLDED_ROWS)) {
      const list = marker.parentElement!;
      if (!range.intersectsNode(list)) continue;
      const record = recordRowLists.get(list);
      if (!record?.agents) continue;
      let last = -1;
      for (let index = 0; index < record.shown; index++) {
        const row = list.children[index];
        if (!range.intersectsNode(row)) continue;
        last = index;
        if (row.contains(startContainer)) {
          const from = quotedOffset(row, startContainer, startOffset) + text.length - text.trimStart().length;
          start = {
            ...agentRowPosition(list, index, record.agents[index]),
            anchor: agentQuoteStart(row, from, text.trim().length),
          };
        }
        if (row.contains(endContainer)) {
          const lastChar = quotedOffset(row, endContainer, endOffset) - (text.length - text.trimEnd().length) - 1;
          const point = quotedPoint(row, lastChar);
          const field = point && agentFieldAt(row, point.node);
          if (point && field) {
            end = {
              ...agentRowPosition(list, index, record.agents[index]),
              field,
              fileCount: field === FILES_QUOTE_FIELD ? signedFileCount(point.node) : undefined,
            };
          }
        }
      }
      if (last >= 0) through.push(agentRowPosition(list, last, record.agents[last]));
    }
    return through.length ? { through, start, end } : undefined;
  };

  // A branch heading can fold with its first row. Keep the identities of both ends of the selection.
  const commitSelectionOf = (host: Element, range: Range, text: string): OpenEditor['commitSelection'] => {
    const section = host.querySelector('.recordcommits');
    if (!section || !range.intersectsNode(section)) return;
    let selection: OpenEditor['commitSelection'];
    for (const row of section.querySelectorAll<HTMLElement>('.commitrow, .commitgrouphead')) {
      if (!range.intersectsNode(row)) continue;
      const selector = row.dataset.record
        ? `.commitrow[data-record="${CSS.escape(row.dataset.record)}"]`
        : `.commitgroup[data-group="${CSS.escape(row.parentElement!.dataset.group!)}"] > .commitgrouphead`;
      selection ??= { through: selector };
      selection.through = selector;
      if (row.contains(range.startContainer)) {
        const from = quotedOffset(row, range.startContainer, range.startOffset) + text.length - text.trimStart().length;
        selection.start = { selector, from };
      }
    }
    return selection;
  };

  const openEditor = (anchor: CommentAnchor, words = '', back = document.activeElement, focus = true) => {
    if (options.readOnly || editor) {
      return;
    }
    closeMarkFloat();
    const host = quoteHost();
    const start = anchor.range?.startContainer;
    const heading = !!(start instanceof Element ? start : start?.parentElement)?.closest('.cardheading');
    const painted = anchor.range ? cardOfRange(anchor.range) : null;
    const scope = heading ? painted : painted?.querySelector('.body');
    const selectedText = anchor.range ? quotedText(anchor.range) : '';
    let uncountedStart: number | undefined;
    if (anchor.offset === undefined && anchor.range && scope?.contains(anchor.range.startContainer)) {
      const before = contentRange(scope);
      before.setEnd(anchor.range.startContainer, anchor.range.startOffset);
      uncountedStart = quotedText(before).length + selectedText.length - selectedText.trimStart().length;
    }
    editor = {
      ...anchor,
      back,
      heading,
      uncountedStart,
      selectedText: selectedText.trim(),
      selectedParts: anchor.range ? selectionParts(anchor.range) : [],
      agentSelection: painted && anchor.range ? agentSelectionOf(painted, anchor.range, selectedText) : undefined,
      commitSelection: painted && anchor.range ? commitSelectionOf(painted, anchor.range, selectedText) : undefined,
    };
    if (painted && anchor.range) {
      editor.painted = painted;
      paintRange(anchor.range, 'csel');
    }
    quoteBar!.hidden = true;
    quoteSlot!.replaceChildren();
    quoteSlot!.hidden = false;
    const form = noteEditor(
      anchor.card.sessionId,
      words,
      (text) => {
        const current = editor;
        const words = text.trim();
        closeEditor();
        if (current && words) {
          write(current.card, current.text, current.part, words, current.offset, current.matchQuote);
        }
      },
      () => closeEditor(),
      true,
    );
    if (anchor.text) {
      const quote = el('div', 'notesaid saidonly', anchor.text);
      quote.id = options.nextId('quoteline');
      form.insertBefore(quote, form.firstChild);
      form._area?.setAttribute('aria-describedby', quote.id);
    }
    quoteSlot!.appendChild(form);
    const area = form._area!;
    host.classList.add('commenting');
    host.hidden = false;
    placeQuoteHost(anchor.rect);
    if (typeof ResizeObserver === 'function') {
      quoteResize = new ResizeObserver(() => {
        if (!editor || !area.isConnected) return;
        placeQuoteHost(editor.rect);
      });
      for (const node of [area, ...panelFoot(document)]) quoteResize.observe(node);
    }
    if (focus) area.focus({ preventScroll: true });
  };

  const lightMark = (id: string) => {
    const card = markOpen?.mark.closest('.turn');
    if (!card) {
      return;
    }
    const spans = Array.from(card.querySelectorAll<HTMLElement>('.cmark'));
    const mine = (span: HTMLElement) => (span.dataset.notes || '').split(' ').includes(id);
    if (!spans.some(mine)) {
      return;
    }
    for (const span of spans) {
      span.classList.toggle('lit', mine(span));
      span.classList.toggle('dulled', !mine(span));
    }
  };

  const finishEdit = (id: string) => {
    takeEditDraft(id);
    closeMarkFloat(true, id);
  };

  const editNote = (row: HTMLElement, note: TurnComment, focus = true) => {
    if (markOpen) {
      markOpen.pinned = true;
    }
    holdMarkOpen();
    const form = noteEditor(
      note.sessionId,
      takeEditDraft(note.id) ?? note.note,
      (text) => {
        const words = text.trim();
        if (!words) {
          finishEdit(note.id);
          return;
        }
        const edited = { ...note, note: words, at: Date.now() };
        comments = comments.map((candidate) => (candidate.id === note.id ? edited : candidate));
        finishEdit(note.id);
        change({ op: 'write', note: edited });
      },
      () => {
        finishEdit(note.id);
      },
      false,
    );
    row.replaceChildren(form);
    openEdits.set(form._area!, note);
    listSpot.hold = null;
    markWatch?.observe(form._area!);
    if (focus) form._area?.focus({ preventScroll: true });
    fitMarkFloat();
  };

  const markRow = (note: TurnComment, showQuote: boolean): HTMLDivElement => {
    const row = el('div', 'marknote');
    row.dataset.note = note.id;
    row.addEventListener('mouseenter', () => lightMark(note.id));
    row.addEventListener('mouseleave', unlightMarks);
    row.addEventListener('focusin', () => lightMark(note.id));
    row.addEventListener('focusout', unlightMarks);
    if (showQuote && note.quote) {
      row.appendChild(el('div', 'notequote', note.quote));
    }
    row.appendChild(el('div', 'notetext', note.note));
    const acts = el('div', 'launchactions');
    const edit = el('button', 'launchback noteact', COMMENT_ACTIONS.editWord);
    edit.type = 'button';
    actionable(edit, `${COMMENT_ACTIONS.edit}: ${noteName(note)}`, `noteedit:${note.id}`, (event) => {
      event.stopPropagation();
      editNote(row, note);
    });
    const remove = el('button', 'launchback noteact', COMMENT_ACTIONS.deleteWord);
    remove.type = 'button';
    actionable(remove, `${COMMENT_ACTIONS.delete}: ${noteName(note)}`, `notedel:${note.id}`, (event) => {
      event.stopPropagation();
      comments = comments.filter((candidate) => candidate.id !== note.id);
      // Redraw annotations before notifying subscribers so subsequent card draws reuse the updated marks.
      finishEdit(note.id);
      change({ op: 'delete', id: note.id });
    });
    acts.append(edit, remove);
    row.appendChild(acts);
    return row;
  };

  // Read the mark's comments from current state when opening the list.
  const notesOf = (mark: CommentMark): TurnComment[] =>
    (mark._ids ?? [])
      .map((id) => comments.find((note) => note.id === id))
      .filter((note): note is TurnComment => !!note);

  const openMarkFloat = (pressed: CommentMark, pinned: boolean) => {
    let mark = pressed;
    const host = markHost();
    if (markOpen && markOpen.mark !== mark) {
      const place = placeOf(mark);
      closeMarkFloat();
      // Closing another list can redraw this card and replace the pressed mark.
      if (!mark.isConnected) {
        const rebuilt = markAt(place);
        if (!rebuilt) {
          return;
        }
        mark = rebuilt;
      }
    }
    const notes = notesOf(mark);
    if (!notes.length) {
      return;
    }
    if (markOpen?.mark !== mark) {
      const rows = el('div', 'marknotes');
      rows.append(...notes.map((note) => markRow(note, mark._offLine === true)));
      const head = el('div', 'launchhead floathead');
      head.append(
        el('span', null, markHeading(notes.length, mark._offLine !== true)),
        surfaceGrip(COMMENT_ACTIONS.moveList),
      );
      dragMoves(head);
      host.replaceChildren(head, rows, surfaceCorner());
    }
    host.hidden = false;
    const held = pinned || !!(markOpen && markOpen.mark === mark && markOpen.pinned);
    markOpen = { mark, rect: mark.getBoundingClientRect(), pinned: held };
    markWatch?.observe(mark);
    mark.setAttribute('aria-expanded', 'true');
    mark.setAttribute('aria-describedby', host.id);
    fitMarkFloat();
    if (pinned) {
      host.querySelector<HTMLElement>('.noteact')?.focus({ preventScroll: true });
    }
  };

  const armMarkClose = () => {
    holdMarkOpen();
    markLeaving = setTimeout(() => {
      markLeaving = null;
      if (markOpen && !markOpen.pinned) {
        closeMarkFloat();
      }
    }, MARK_LEAVE_MS);
  };

  const lineMark = (notes: TurnComment[], line: string): CommentMark => {
    const mark = el('button', 'linemark') as CommentMark;
    mark.type = 'button';
    mark.dataset.count = String(notes.length);
    mark.setAttribute('aria-expanded', 'false');
    mark._ids = notes.map((note) => note.id);
    actionable(mark, markName(notes.length, line), `linemark:${notes[0].id}`, (event) => {
      event.stopPropagation();
      holdMarkOpen();
      if (markOpen?.mark === mark && markOpen.pinned) {
        closeMarkFloat(true);
        return;
      }
      openMarkFloat(mark, true);
    });
    mark.addEventListener('mouseenter', () => {
      holdMarkOpen();
      if (markOpen?.mark === mark || markOpen?.pinned) {
        return;
      }
      openMarkFloat(mark, false);
    });
    mark.addEventListener('mouseleave', armMarkClose);
    mark.addEventListener('focus', () => {
      holdMarkOpen();
      if (quietFocus) {
        return;
      }
      if (markOpen?.mark !== mark && !noteBeingWritten()) {
        openMarkFloat(mark, false);
      }
    });
    mark.addEventListener('blur', () => {
      if (markOpen?.mark === mark && !markOpen.pinned) {
        closeMarkFloat();
      }
    });
    mark.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeMarkFloat();
      }
    });
    return mark;
  };

  const spansIn = (block: Element, partOffset: number) => {
    // Saved offsets count `counted`, which leaves out generated speed text. Quotes also leave out the text of controls.
    const counted = { text: '', positions: [] as number[] };
    const visible = { text: '', positions: [] as number[] };
    const stable = { text: '', positions: [] as number[] };
    let at = 0;
    const raw = block.textContent || '';
    const flat = raw.replace(/\s+/g, ' ').trim();
    const prompt = !!block.closest('.prompt');
    const runs = textRuns(block);
    const hasSpeed = !!block.querySelector('[data-comment-metadata="speed"]');
    const mapped = flat !== raw || hasSpeed || runs.some(({ control }) => control);
    if (!mapped) visible.text = stable.text = flat;
    for (const { node, control } of mapped ? runs : []) {
      const generated = node.parentElement?.closest('[data-comment-metadata="speed"]');
      const views = control ? [counted] : generated ? [visible] : [counted, visible, stable];
      for (let index = 0; index < node.length; index++) {
        const character = node.data[index];
        for (const view of views) {
          if (!/\s/.test(character) || (view.text && !view.text.endsWith(' '))) {
            view.positions.push(at);
            view.text += /\s/.test(character) ? ' ' : character;
          }
        }
        at++;
      }
    }
    visible.text = visible.text.trimEnd();
    stable.text = stable.text.trimEnd();
    return (note: QuoteAnchor) => {
      const relative = note.offset === undefined ? undefined : Math.max(0, note.offset - partOffset);
      // A prompt draws its text as typed, and Markdown characters in a fenced quote are part of the code.
      // A quote of two blocks has fences of its own.
      const words = (quote: string) => {
        const typed = fencedWords(quote) ?? (prompt ? quote.replace(/\s+/g, ' ').trim() : null);
        return typed !== null && [visible, stable].some((view) => view.text.includes(typed))
          ? typed
          : withoutMarker(quote.replace(/[*`]/g, '').replace(/\s+/g, ' ').trim());
      };
      const source = note.matchQuote ?? note.quote ?? '';
      const cut = isCutQuote(source);
      const wanted = words(cut ? source.slice(0, -COMMENT_CUT.length) : source);
      if (mapped && relative !== undefined) {
        // A comment on words of a control takes no tint, even when the same words follow the control.
        const start = counted.text[relative] === ' ' ? relative + 1 : relative;
        if (counted.text.startsWith(wanted, start) && !visible.positions.includes(counted.positions[start])) return [];
      }
      const offsetIn = (view: typeof counted) => {
        if (!mapped || relative === undefined) return relative;
        const index = view.positions.findIndex((position) => position >= (counted.positions[relative] ?? at));
        return index < 0 ? view.text.length : index;
      };
      const full = note.matchQuote === undefined ? null : quoteSpan(visible.text, words(note.quote), offsetIn(visible));
      const view = full ? visible : stable;
      const span = full ?? quoteSpan(stable.text, wanted, offsetIn(stable), cut);
      if (!span) return [];
      if (!mapped) return [span];
      if (!hasSpeed) return [{ from: view.positions[span.from], to: view.positions[span.to - 1] + 1 }];
      const hits = [];
      for (let end = span.to; end > span.from;) {
        let start = end - 1;
        while (start > span.from && view.positions[start] === view.positions[start - 1] + 1) start--;
        hits.push({ from: view.positions[start], to: view.positions[end - 1] + 1 });
        end = start;
      }
      return hits.reverse();
    };
  };

  const markBlock = ({ node, quote, offset }: QuoteBlock, notes: TurnComment[]) => {
    const spans = spansIn(node, offset);
    const code = node.closest('pre') ? (node.textContent ?? '') : null;
    const lineStart = (at: number) => (code === null ? 0 : code.slice(0, at).lastIndexOf('\n') + 1);
    // The comments of each mark, by the offset where it stands. Outside code a block has one mark, at its start.
    const marks = new Map<number, TurnComment[]>();
    const hits = notes.flatMap((note) => {
      const found = spans(note);
      const start = found.length ? lineStart(found[0].from) : 0;
      const group = marks.get(start);
      if (group) group.push(note);
      else marks.set(start, [note]);
      return found.map((span) => ({ ...span, id: note.id }));
    });
    const edges = Array.from(new Set(hits.flatMap((hit) => [hit.from, hit.to]))).sort((one, other) => one - other);
    const segments: Array<{ from: number; to: number; ids: string[] }> = [];
    for (let index = 0; index + 1 < edges.length; index += 1) {
      const from = edges[index];
      const to = edges[index + 1];
      const ids = hits.filter((hit) => hit.from <= from && hit.to >= to).map((hit) => hit.id);
      if (ids.length) {
        segments.push({ from, to, ids });
      }
    }
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      const segment = segments[index];
      wrapText(node, segment.from, segment.to, 'cmark', segment.ids.join(' '));
    }
    if (code === null) {
      node.insertBefore(lineMark(notes, quote), node.firstChild);
      return;
    }
    // Marks go inside `code`, so that all marks of the block have one font.
    const host = node.querySelector('code') ?? node;
    let end = 0;
    const runs = textRuns(host).map(({ node }) => ({ node, from: end, to: (end += node.length) }));
    // Last line first: a split leaves the runs and offsets before it valid.
    for (const [start, group] of Array.from(marks).sort(([one], [other]) => other - one)) {
      // A comment with no tint stands at the start too, and alone there its mark quotes the block.
      const onLine = start > 0 || hits.some((hit) => lineStart(hit.from) === 0);
      const mark = lineMark(group, onLine ? code.slice(start).split('\n', 1)[0].trim() : quote);
      const run = runs.find((each) => each.to > start)!;
      let before: Node = start > run.from ? run.node.splitText(start - run.from) : run.node;
      // Stand outside a tint or a colored token that starts with the line.
      while (before.parentNode !== host && before.parentNode!.firstChild === before) before = before.parentNode!;
      before.parentNode!.insertBefore(mark, before);
    }
  };

  const quoteBlocks = (host: Element, body: Element) => {
    const blocks = new Map<Element, QuoteBlock>();
    const ordered: QuoteBlock[] = [];
    const offsets = new Map<CommentPart, number>();
    for (const { node, foldedQuote } of countedBlocks(host)) {
      const part = partOfNode(node);
      const quote = foldedQuote ?? lineQuote(node);
      const offset = offsets.get(part) ?? 0;
      offsets.set(part, offset + countedLength(node, quote));
      const block = { node, foldedQuote, part, quote, offset };
      ordered.push(block);
      if (foldedQuote === undefined) blocks.set(node, block);
    }
    const placementFor = (scope: Element) => {
      const sides = new Map<CommentPart, QuoteBlock[]>();
      const lead = new Map<CommentPart, number>();
      for (const block of ordered) {
        const { node, part, quote, offset } = block;
        if (!scope.contains(node)) {
          lead.set(part, offset + countedLength(node, quote));
        } else {
          const values = sides.get(part) ?? [];
          values.push(block);
          sides.set(part, values);
        }
      }
      const answers = [...sides.keys()]
        .filter((part) => part.startsWith('answer:'))
        .sort((one, other) => Number(one.slice(7)) - Number(other.slice(7)));
      const messages = [...sides.keys()].filter((part) => part.startsWith('said:'));
      return { sides, lead, answers, messages };
    };
    const bodyPlacement = placementFor(body);
    let headingPlacement: ReturnType<typeof placementFor> | undefined;
    const locate = (anchor: QuoteAnchor, heading = false): QuoteBlock | undefined => {
      const scope = heading ? host : body;
      const { sides, lead, answers, messages } = heading ? (headingPlacement ??= placementFor(scope)) : bodyPlacement;
      const { quote, matchQuote, offset } = anchor;
      const part = anchor.part || 'summary';
      // Transcript changes can move a quote from a response to an earlier answer or renumber messages.
      const fallback =
        part === 'summary'
          ? answers
          : part.startsWith('answer:')
            ? (['summary', ...answers.filter((answer) => answer !== part)] as const)
            : part.startsWith('said:')
              ? messages.filter((message) => message !== part)
              : [];
      const within = offset === undefined ? undefined : offset - (lead.get(part) ?? 0);
      for (const side of [part, ...fallback]) {
        const blocks = sides.get(side) ?? [];
        const index = blockOfQuote(
          blocks.map((block) => block.quote),
          matchQuote ?? quote ?? '',
          within,
        );
        if (index >= 0) return blocks[index];
      }
      // A summary comment on a prompt heading draws on the prompt when no other block matches.
      if (part === 'summary' && quotesPromptHeading(quote || '')) {
        const prompt = scope.querySelector(PROMPT_LEAD_LABEL)?.parentElement?.querySelector('.prompt');
        return sides.get('prompt')?.find(({ node }) => node === prompt);
      }
      return undefined;
    };
    return { sides: bodyPlacement.sides, locate, blocks };
  };

  // Annotation redraw inputs include counted text, card parts, prompt headings, and comment values. Mark and tint counts detect missing annotation elements.
  const drawnFrom = new WeakMap<HTMLElement, string>();

  const sweepSource = (host: Element, body: HTMLElement, mine: readonly TurnComment[]): string =>
    JSON.stringify([
      mine.map((note) => [
        note.id,
        note.part || 'summary',
        note.quote || '',
        note.matchQuote ?? null,
        note.offset ?? null,
        note.note,
      ]),
      Array.from(countedBlocks(host), ({ node, foldedQuote }) => [
        partOfNode(node),
        body.contains(node),
        node.textContent || '',
        foldedQuote,
      ]),
      Array.from(body.querySelectorAll(PROMPT_LEAD_LABEL)).map((node) => node.textContent || ''),
    ]);

  const drawnMarks = (body: HTMLElement): string =>
    `${body.querySelectorAll('.offline, .linemark').length}:${body.querySelectorAll('.cmark').length}`;

  const rangeFrom = (scope: Element, start: Text, from: number, text: string): Range | undefined => {
    if (!start.parentElement?.checkVisibility({ visibilityProperty: true })) return undefined;
    const range = document.createRange();
    range.setStart(start, from);
    const walker = quotedNodes(scope);
    walker.currentNode = start;
    let remaining = from + text.length;
    for (let end: Node | null = start; end; end = walker.nextNode()) {
      const length = (end as Text).length;
      if (remaining <= length) {
        range.setEnd(end, remaining);
        return end.parentElement?.checkVisibility({ visibilityProperty: true }) &&
          quotedText(range) === text &&
          range.getClientRects().length
          ? range
          : undefined;
      }
      remaining -= length;
    }
    return undefined;
  };

  const rangeAt = (scope: Element, block: QuoteBlock, draft: NewDraft): Range | undefined => {
    const [span] = spansIn(block.node, block.offset)(draft);
    if (!span) return undefined;
    let from = span.from;
    for (const { node } of textRuns(block.node)) {
      // A saved mark only needs the first line. Check the full selection from that position.
      if (from < node.length) return rangeFrom(scope, node, from, draft.selectedText);
      from -= node.length;
    }
    return undefined;
  };

  // Matches arrive in document order. Count each prefix once with the same whitespace rules as offsetInBlock.
  const offsetsInBlock = (block: QuoteBlock) => {
    const walker = document.createTreeWalker(block.node, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text;
    let cursor = 0;
    let length = 0;
    let space = false;
    const advance = (end: number) => {
      if (node.parentElement?.closest('[data-comment-metadata="speed"]')) return;
      for (; cursor < end; cursor++) {
        const whitespace = /\s/.test(node.data[cursor]);
        if (!whitespace || (length && !space)) length++;
        space = whitespace;
      }
    };
    return (target: Text, from: number) => {
      while (node !== target) {
        advance(node.length);
        node = walker.nextNode() as Text;
        cursor = 0;
      }
      advance(from);
      return block.offset + length;
    };
  };

  const exactDraftRanges = (
    scope: Element,
    blocks: Map<Element, QuoteBlock>,
    draft: NewDraft,
    originalRow?: Element,
  ) => {
    const { selectedText, selectedParts, heading } = draft;
    if (!selectedText) return {};
    const readers = new Map<QuoteBlock, ReturnType<typeof offsetsInBlock>>();
    const reader = quotedNodes(scope);
    let text = '';
    while (reader.nextNode()) text += (reader.currentNode as Text).data;
    const walker = quotedNodes(scope);
    let node = walker.nextNode() as Text | null;
    let start = 0;
    let nearest: Range | undefined;
    let distance = Infinity;
    for (let from = text.indexOf(selectedText); from >= 0; from = text.indexOf(selectedText, from + 1)) {
      while (node && from >= start + node.length) {
        start += node.length;
        node = walker.nextNode() as Text | null;
      }
      if (!node) break;
      const at = node.parentElement;
      if (
        !at ||
        at.closest('.notesec, button:not(.head), [hidden]') ||
        outsideCommentMarks(at) ||
        (heading && !at.closest('.cardheading'))
      )
        continue;
      const element = at.closest(QUOTE_BLOCKS);
      const block = element ? blocks.get(element) : undefined;
      if ((block?.part ?? partOfNode(at)) !== draft.part) continue;
      let position: number | undefined;
      if (block) {
        let read = readers.get(block);
        if (!read) readers.set(block, (read = offsetsInBlock(block)));
        position = read(node, from - start);
      }
      const original =
        position === draft.offset &&
        (position !== undefined || from === draft.uncountedStart) &&
        (!originalRow || originalRow.contains(node));
      const gap = position === undefined ? Infinity : Math.abs(position - (draft.offset ?? 0));
      if (!original && nearest && gap >= distance) continue;
      const range = rangeFrom(scope, node, from - start, selectedText);
      if (!range) continue;
      const parts = selectionParts(range);
      if (parts.length !== selectedParts.length || parts.some((part, index) => part !== selectedParts[index])) continue;
      if (original) return { original: range };
      nearest = range;
      distance = gap;
    }
    return { nearest };
  };

  // The local reveal can restore a draft inside the linked name button.
  const rangeInAgentRow = (scope: Element, row: Element, anchor: AgentQuoteStart, selection: string) => {
    const field = anchor.field ? row.querySelector(anchor.field) : row;
    if (!field) return undefined;
    const root =
      'fileCount' in anchor
        ? Array.from(field.querySelectorAll(SIGNED_FILE_COUNTS)).find((count) => count.textContent === anchor.fileCount)
        : field;
    if (!root) return undefined;
    const text = agentFieldText(root);
    const from = 'fromEnd' in anchor ? text.length - anchor.fromEnd : anchor.from;
    const to = from + selection.length;
    if (
      'text' in anchor &&
      text !== anchor.text &&
      (anchor.filesLabel === undefined || to > anchor.filesLabel.length || agentFilesLabel(field) !== anchor.filesLabel)
    ) {
      return undefined;
    }
    const point = quotedPoint(root, from);
    return point ? rangeFrom(scope, point.node, point.from, selection) : undefined;
  };

  const coversAgentRows = (scope: Element, range: Range | undefined, { through }: AgentSelection) =>
    through.every((position) => {
      const row = shownAgentRow(scope, position);
      return row && range?.intersectsNode(row);
    });

  const rangeInAgentSelection = (scope: Element, selection: AgentSelection, text: string): Range | undefined => {
    const { start, end } = selection;
    const row = start && shownAgentRow(scope, start);
    if (!row || !start?.anchor) return undefined;
    const range = rangeInAgentRow(scope, row, start.anchor, text);
    if (!range || !coversAgentRows(scope, range, selection)) return undefined;
    if (end) {
      const endRow = shownAgentRow(scope, end);
      const node = range.endContainer;
      if (!endRow?.contains(node) || agentFieldAt(endRow, node) !== end.field) return undefined;
      if (end.field === FILES_QUOTE_FIELD && signedFileCount(node) !== end.fileCount) return undefined;
    }
    return range;
  };

  // The controls that show the whole of each text whose cut hides a part of the range.
  const showsHidden = (host: HTMLElement, range: Range): HTMLElement[] =>
    Array.from(host.querySelectorAll<HTMLElement>('.said .saidtext:not(.is-full)')).flatMap((text) => {
      if (!range.intersectsNode(text)) return [];
      const part = document.createRange();
      part.selectNodeContents(text);
      if (text.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
      if (text.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
      const cut = text.getBoundingClientRect().bottom;
      const more = text.closest('.said')!.querySelector<HTMLElement>('.more[aria-expanded="false"]');
      return more && !more.hidden && Array.from(part.getClientRects()).some((rect) => rect.bottom > cut + 1)
        ? [more]
        : [];
    });

  const restoreDraft = (host: HTMLElement) => {
    if (!host.isConnected || host.closest('[hidden]') || noteBeingWritten() || markOpen?.pinned) return;
    const pending = drafts.get(showing);
    const card = cards.get(host);
    const body = host.querySelector<HTMLElement>('.body');
    if (!pending || !card || !body) return;
    const focus = !editableTarget(document.activeElement) && !document.activeElement?.matches('[data-record-more]');
    let waiting = false;
    let placement: ReturnType<typeof quoteBlocks> | undefined;
    for (const draft of pending) {
      if (draft.turnKey !== card.key || (draft.kind === 'edit' && draft.restore !== 'when-visible')) continue;
      waiting = true;
      if (draft.kind === 'new') {
        const scope = draft.heading ? host : body;
        if (draft.quote) placement ??= quoteBlocks(host, body);
        const selected = draft.agentSelection?.through;
        if (
          selected?.some((position) => {
            const list = findAgentList(scope, position.listId);
            const record = list && recordRowLists.get(list);
            if (!record?.agents) return false;
            const index = agentRowIndex(record.agents, position) ?? position.index;
            return record.shown <= index && index < record.agents.length;
          })
        ) {
          continue;
        }
        const commit = draft.commitSelection;
        const last = commit && scope.querySelector(commit.through);
        if (commit && !last) continue;
        const start = draft.agentSelection?.start;
        let range: Range | undefined;
        if (commit?.start) {
          const row = scope.querySelector(commit.start.selector);
          const point = row && quotedPoint(row, commit.start.from);
          if (point) range = rangeFrom(scope, point.node, point.from, draft.selectedText);
          if (!range && draft.waitForRows) continue;
        }
        if (draft.waitForRows && draft.agentSelection?.start) {
          range = rangeInAgentSelection(scope, draft.agentSelection, draft.selectedText);
          if (!range) continue;
        }
        let part = draft.part;
        if (!range && placement && draft.quote) {
          // An approximate match in the folded rows cannot displace an exact selection on its original visible row.
          const block = placement.locate(draft, draft.heading);
          const foldedMatch = block?.foldedQuote !== undefined;
          const row = foldedMatch && start ? shownAgentRow(scope, start) : undefined;
          if (foldedMatch && !row) continue;
          const { original, nearest } = exactDraftRanges(scope, placement.blocks, draft, row);
          range = original;
          if (!range && foldedMatch) continue;
          if (!range && block) {
            range = rangeAt(scope, block, draft);
            if (range) part = block.part;
          }
          range ??= nearest;
        }
        if (!range && draft.quote) continue;
        if (last && !range?.intersectsNode(last)) continue;
        if (draft.waitForRows && draft.agentSelection && !start && !coversAgentRows(scope, range, draft.agentSelection))
          continue;
        const hiding = range ? showsHidden(host, range) : [];
        if (hiding.length) {
          // Show the whole text first. The observer below then opens the editor on words that show.
          for (const more of hiding) more.click();
          break;
        }
        const back = host.querySelector<HTMLElement>('.head');
        const rect = (range ?? back ?? host).getBoundingClientRect();
        const startBlock = range?.startContainer.parentElement?.closest(QUOTE_BLOCKS);
        const anchorBlock = startBlock ? placement?.blocks.get(startBlock) : undefined;
        const offset = range
          ? anchorBlock && anchorBlock.part === part
            ? anchorBlock.offset + offsetInBlock(anchorBlock.node, range.startContainer, range.startOffset)
            : undefined
          : draft.offset;
        openEditor(
          { card, text: draft.quote, part, matchQuote: draft.matchQuote, offset, rect, range },
          draft.words,
          back,
          focus,
        );
        forgetDraft(showing, draft);
      } else {
        const place = { host, ids: [draft.id], top: null };
        const mark = markAt(place);
        const note = notesOn(card).find(({ id }) => id === draft.id);
        if (!mark || !note) continue;
        if (!mark.getClientRects().length) continue;
        if (markHidden(mark)) {
          // The draft shows the whole message that holds its comment. `marksClipped` then opens the list.
          // Stop here, because an older draft that opens first would keep this one closed.
          mark.closest('.said')?.querySelector<HTMLElement>('.more[aria-expanded="false"]')?.click();
          break;
        }
        openMarkFloat(mark, false);
        const row = markFloat?.querySelector<HTMLElement>(`[data-note="${CSS.escape(draft.id)}"]`);
        if (!row) continue;
        editNote(row, note, focus);
      }
      stopWatchingDraft(host);
      return;
    }
    if (!waiting) {
      stopWatchingDraft(host);
    } else if (!draftObservers.has(host) && typeof MutationObserver === 'function') {
      // Disclosures and Show all can reveal the quote without redrawing the card.
      const observer = new MutationObserver(() => restoreDraft(host));
      observer.observe(host, { subtree: true, childList: true, attributeFilter: ['hidden', 'open', 'aria-expanded'] });
      draftObservers.set(host, observer);
    }
  };

  const retryDrafts = () => {
    if (!drafts.has(showing)) return;
    queueMicrotask(() => {
      if (noteBeingWritten()) return;
      for (const draft of drafts.get(showing) ?? []) {
        if (draft.kind === 'edit' && draft.restore !== 'when-visible') continue;
        const host = options.list.querySelector<HTMLElement>(`[data-key="${CSS.escape(draft.turnKey)}"]`);
        if (host) restoreDraft(host);
        if (noteBeingWritten()) break;
      }
    });
  };

  // Defer annotation and card redraws during a pointer press or editing in the open comment list.
  const listHolds = (node: Element): boolean =>
    !!markOpen?.mark && node.contains(markOpen.mark) && (pressingList || noteBeingWritten());

  const renderAnnotations = (body: HTMLElement, card: CommentCard) => {
    if (listHolds(body)) {
      heldSweeps.add(body);
      return;
    }
    const mine = notesOn(card);
    if (!mine.length && !body.querySelector('.offline, .linemark, .cmark')) {
      drawnFrom.delete(body);
      putListBack(body);
      return;
    }
    const host = cardHostOf(body) ?? body;
    const source = sweepSource(host, body, mine);
    if (drawnFrom.get(body) === `${source}|${drawnMarks(body)}`) {
      putListBack(body);
      return;
    }
    takeListOff(body);
    for (const old of Array.from(body.querySelectorAll('.offline, .linemark'))) {
      old.remove();
    }
    unpaint(body, 'cmark');
    if (!mine.length) {
      drawnFrom.delete(body);
      putListBack(body);
      return;
    }
    const { sides, locate } = quoteBlocks(host, body);
    const located = new Map<QuoteBlock, TurnComment[]>();
    const away: TurnComment[] = [];
    for (const note of mine) {
      const found = locate(note);
      if (!found || found.foldedQuote !== undefined) {
        away.push(note);
        continue;
      }
      const group = located.get(found) ?? [];
      group.push(note);
      located.set(found, group);
    }
    for (const blocks of sides.values()) {
      for (const block of blocks) {
        const notes = located.get(block);
        if (notes) markBlock(block, notes);
      }
    }
    if (away.length) {
      const row = el('div', 'offline notesec');
      const mark = lineMark(away, '');
      mark._offLine = true;
      mark.className = 'linemark offlinemark';
      mark.textContent = markName(away.length, '');
      delete mark.dataset.count;
      row.appendChild(mark);
      body.insertBefore(row, body.firstChild);
    }
    drawnFrom.set(body, `${source}|${drawnMarks(body)}`);
    reclipMessages(body);
    putListBack(body);
  };

  const noteBeingWritten = () => !!document.querySelector('.noteedit');

  const selectionWithin = (node: HTMLElement): boolean => {
    const selection = view.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      return false;
    }
    const range = selection.getRangeAt(0);
    if (range.intersectsNode) {
      return range.intersectsNode(node);
    }
    const within = range.commonAncestorContainer;
    const target = within.nodeType === Node.ELEMENT_NODE ? (within as Element) : within.parentElement;
    return !!target && node.contains(target);
  };

  const cardRewriteWaits = (node: HTMLElement): boolean =>
    !options.readOnly &&
    (listHolds(node) || (!!editor && cards.get(node)?.key === editor.card.key) || selectionWithin(node));

  options.events.window('resize', () => {
    if (editor) {
      placeQuoteHost(editor.rect);
    }
    fitMarkFloat();
  });
  options.events.document('contextmenu', (raw) => {
    const event = raw as MouseEvent;
    menuArm = null;
    const found = selectionHere();
    refreshSelectionContext(found);
    const at = event.target instanceof Element ? event.target : null;
    const host = at?.closest<HTMLElement>('.turn');
    const card = host ? cards.get(host) : undefined;
    // Arm the source session for New session with the same labels from turn or compaction menus.
    const menuCard = at?.closest<HTMLElement>('.turn, .compaction');
    const armed = menuCard ? cards.get(menuCard) : undefined;
    if (armed) {
      options.post({ type: 'armSessionMenu', session: armed.sessionId });
    }
    if (!at || !host || !card) {
      return;
    }
    const inside = found && found.card.key === card.key ? found : null;
    const block = inside ? null : lineBlock(at, host);
    const part = inside?.part ?? partOfNode(at);
    menuArm = {
      at: Date.now(),
      key: host.dataset.key || '',
      selected: !!inside,
      card,
      text: inside?.text ?? lineQuote(block),
      ...(inside?.matchQuote === undefined ? {} : { matchQuote: inside.matchQuote }),
      part,
      offset: inside ? inside.offset : block ? offsetOf(host, part, block, 0) : undefined,
      rect: inside?.rect ?? (block ?? host).getBoundingClientRect(),
      range: inside?.range ?? (block ? contentRange(block) : undefined),
    };
    if (inside) {
      options.post({ type: 'armSelectedText', session: card.sessionId, key: card.key });
    }
  });
  options.events.document(
    'mousedown',
    (raw) => {
      const event = raw as MouseEvent;
      emptyPress = null;
      selecting = true;
      const at = event.target instanceof Element ? event.target : null;
      if (editor && event.button === 0 && at && !at.closest('.quotefloat') && editorIsEmpty()) {
        emptyPress = { editor };
      }
      if (
        markOpen?.pinned &&
        !markFloat?.querySelector('.noteedit') &&
        at &&
        !at.closest('.markfloat') &&
        at !== markOpen.mark &&
        at.closest('.linemark') !== markOpen.mark
      ) {
        closeMarkFloat();
      }
    },
    true,
  );
  options.events.document('mouseup', () => {
    // Release deferred redraws after the click so the pressed control remains available to receive it.
    if (pressingList) {
      setTimeout(() => {
        if (!pressingList) {
          return;
        }
        pressingList = false;
        release();
      }, 0);
    }
    if (!selecting) {
      return;
    }
    selecting = false;
    const press = emptyPress;
    setTimeout(() => {
      if (press && emptyPress === press) {
        emptyPress = null;
        if (press.editor === editor && editorIsEmpty()) closeEditor(false);
      }
      refreshSelection();
    }, 0);
  });
  // A native drag, pointer cancellation, or window blur ends the press without a click.
  const pressEnded = () => {
    emptyPress = null;
    selecting = false;
    if (pressingList) {
      pressingList = false;
      release();
    }
  };
  options.events.document('dragstart', pressEnded, true);
  options.events.document('dragend', pressEnded, true);
  options.events.document('pointercancel', pressEnded, true);
  options.events.window('blur', () => {
    endDrag?.();
    pressEnded();
  });
  options.events.document('selectionchange', () => {
    const current = selectionHere();
    if (
      menuArm?.selected &&
      (!current ||
        current.card.key !== menuArm.key ||
        current.text !== menuArm.text ||
        !sameRange(current.range, menuArm.range))
    ) {
      menuArm = null;
    }
    refreshSelectionContext(current);
    if (!selecting) {
      refreshSelection();
    }
    release();
  });
  options.events.document(
    'scroll',
    (raw) => {
      const at = raw.target instanceof Element ? raw.target : null;
      // A scroll inside the text field moves nothing outside it.
      if (quoteFloat && !quoteFloat.hidden && !quoteFloat.contains(at)) {
        refreshSelection();
      }
      // Scrolling leaves a list during a drag, with an open edit, or after the reader changes its position or field height.
      if (endDrag || noteBeingWritten() || listSpot.moved || listSpot.heights.size > 0) {
        return;
      }
      if (at && markFloat?.contains(at)) {
        return;
      }
      closeMarkFloat();
    },
    true,
  );
  options.events.document('keydown', (raw) => {
    const event = raw as KeyboardEvent;
    if (
      event.key !== COMMENT_ACTIONS.writeKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.defaultPrevented ||
      editor
    ) {
      return;
    }
    if (editableTarget(event.target)) {
      return;
    }
    const found = selectionHere();
    if (!found) {
      return;
    }
    openEditor(found);
    event.preventDefault();
  });

  return {
    snapshot: () => comments,
    width: () => commentWidth,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onRelease(listener) {
      releaseListeners.add(listener);
      return () => releaseListeners.delete(listener);
    },
    adopt(value, removeMissingEdits = false) {
      comments = Array.isArray(value) ? (value.slice() as TurnComment[]) : [];
      if (removeMissingEdits) {
        const ids = new Set(comments.map(({ id }) => id));
        for (const [session, pending] of drafts) {
          for (const draft of pending.slice()) {
            if (draft.kind === 'edit' && !ids.has(draft.id)) forgetDraft(session, draft);
          }
        }
      }
      notify();
    },
    reset() {
      comments = [];
      commentWidth = COMMENT_WIDTH_EM;
      drafts.clear();
      for (const host of draftObservers.keys()) stopWatchingDraft(host);
      closeEditor();
      shutMarkFloat(false, true);
      notify();
    },
    headTitle(card) {
      return (
        card.statusWord +
        (options.read.canMark(card) && !options.read.isRead(card) ? `, ${options.unreadWord}` : '') +
        (card.marks?.length ? ` \u00b7 ${card.marks.map((mark) => mark.word).join(', ')}` : '')
      );
    },
    connectCard(node, card) {
      cards.set(node, card);
      return () => {
        if (cards.get(node) === card) {
          stopWatchingDraft(node);
          cards.delete(node);
        }
      };
    },
    cardFor,
    refreshSessionContexts(sessions) {
      if (sessions.size) {
        writeContextsWhere((_host, card) => sessions.has(card.sessionId));
      }
    },
    writeContext(node, card, where) {
      const context = turnMenuContext(
        card,
        options.read.isRead(card),
        where,
        notesOn(card).length > 0,
        selectionContextKey === card.key,
        options.labeled(card.sessionId),
      );
      if (context) {
        node.dataset.vscodeContext = JSON.stringify(context);
      } else {
        delete node.dataset.vscodeContext;
      }
    },
    renderAnnotations(body, card) {
      renderAnnotations(body, card);
      if (drafts.get(showing)?.some((draft) => draft.turnKey === card.key)) {
        // Finish the draw and its focus updates before reopening the comment editor.
        const host = cardHostOf(body);
        if (host) queueMicrotask(() => restoreDraft(host));
      }
    },
    beforeRecordRowsFold(list, cap) {
      const selected = editor?.agentSelection?.through.find((source) => source.listId === list.id);
      const rows = Array.from(list.querySelectorAll('.agentrow, .commitrow'));
      const through = editor?.commitSelection?.through;
      const end = through && list.querySelector(through);
      const folded = (node: Element) => rows.indexOf(node) >= cap;
      const last = end && (end.matches('.commitgrouphead') ? end.nextElementSibling : end);
      if ((selected && selected.index >= cap) || (last && folded(last))) {
        // The click folds the rows before the mouseup timer can dismiss an empty box.
        if (emptyPress?.editor !== editor || !editorIsEmpty()) parkEditor(true);
        shutEditor();
        foldedEditors.add(list);
      }
      const row = markOpen?.mark.closest('.agentrow, .commitrow');
      if (row && folded(row)) {
        parkEdits('fold');
        shutMarkFloat(false, false);
        foldedEditors.add(list);
      }
    },
    recordRowsChanged(list) {
      const host = cardHostOf(list);
      const body = list.closest<HTMLElement>('.body');
      const card = host && cards.get(host);
      if (!host || !body || !card) return;
      if (selectionWithin(host)) heldSweeps.add(body);
      else renderAnnotations(body, card);
      if (foldedEditors.delete(list)) release();
      retryDrafts();
      refreshSelection();
    },
    // Save the list's location and focus before replacing the card. Annotation rendering restores pinned lists after the draw.
    beforeCardDraw(node) {
      takeListOff(node);
      const pending = listToReopen;
      if (!pending) {
        return;
      }
      queueMicrotask(() => {
        if (listToReopen !== pending) {
          return;
        }
        listToReopen = null;
        if (pending.control !== null) {
          returnFocus(pending.place);
        }
        retryDrafts();
      });
    },
    marksClipped(focused) {
      // The measurement can run inside a card draw, and closing the list can redraw cards.
      queueMicrotask(() => {
        leaveHiddenMark(focused);
        retryDrafts();
      });
    },
    refreshSelection,
    closeMarkFloat,
    keepEditorForNavigation(next) {
      if (next !== showing) emptyPress = null;
    },
    switchView,
    hasDraftOn(key, matches) {
      return (
        (!!editor && editor.card.key === key && matches({ ...editor, quote: editor.text })) ||
        !!drafts.get(showing)?.some((draft) => draft.kind === 'new' && draft.turnKey === key && matches(draft))
      );
    },
    noteBeingWritten,
    selectionWithin,
    heldSelection: () => !options.readOnly && selectionWithin(options.list),
    cardRewriteWaits,
    openArmed(key) {
      if (!menuArm || menuArm.key !== key || Date.now() - menuArm.at > MENU_ARM_MS) {
        return;
      }
      const anchor = menuArm;
      menuArm = null;
      openEditor(anchor);
    },
    handoffArmed(key, copyLabels) {
      const arm = menuArm;
      menuArm = null;
      if (!arm || !arm.selected || arm.key !== key || Date.now() - arm.at > MENU_ARM_MS) {
        return;
      }
      const current = selectionHere();
      if (!current || current.card.key !== key || current.text !== arm.text || !sameRange(current.range, arm.range)) {
        return;
      }
      options.post({
        type: 'selectedTextHandoff',
        session: arm.card.sessionId,
        key,
        text: arm.text,
        copyLabels,
      });
    },
    write(card, quote, part, words) {
      write(card, quote, part, words);
    },
  };
}
