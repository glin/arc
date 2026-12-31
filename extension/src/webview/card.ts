import { Fragment, h, render, type ComponentChild, type ComponentChildren } from 'preact';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ARRIVAL_WORD,
  NO_BREAK_SPACE,
  arrivalSpoken,
  arrivalTitle,
  cardPartId,
  CARD_GLYPHS,
  cardPrint,
  commitGroupLabel,
  repositoryWorkFigures,
} from '../view/card-presentation.ts';
import { CARD_ACTIONS } from '../view/card-words.ts';
import { keyText, opensBeside } from '../domain/keys.ts';
import { CODE_CLASSES, type CodeClass } from '../domain/code-classes.ts';
import { quotesPromptHeading } from '../view/comments.ts';
import type { ReadStateOwner } from './read-state.ts';
import type { CommentRenderer } from './comments.ts';
import {
  captureDisclosures,
  controlAt,
  controlPlace,
  enhanceSummary,
  restoreDisclosures,
  type DisclosureSnapshot,
} from './summary.ts';
import { bookmarkIcon, foldMark } from './icons.ts';
import { BOOKMARK_WORDS } from '../view/bookmarks.ts';
import type { CardBookmarks } from './bookmarks.ts';
import type { StatDetailRenderer } from './stat-detail.ts';
import type { StatDetailList } from './stat-detail.ts';
import type { PanelToHost } from './protocol.ts';
import { inlineText } from './inline-text.ts';
import { nativeMenuIcon, pressNativeMenu } from './native-menu.ts';
import { StatChip } from './stat-chip.ts';
import type { CardChip as ChipView } from './stat-chip.ts';
import {
  commitGrouping,
  commitHeadingFact,
  commitRowSpoken,
  COMMIT_TITLED,
  commitRowTitle,
  DetailRowList,
  type DetailRows,
  detailRowsFor,
  RECORD_ROWS_CAP,
  singleCommitGroup,
  writtenCommitRows,
} from './card-rows.ts';
import {
  cardBodyColumns,
  type CardBodyPart,
  type ResponseTexts,
  type TimelineLayout,
} from '../view/timeline-layout.ts';
import type { ActivityRow, CardView, ReplyView } from './payload-contracts.ts';

export type { CardChip } from './stat-chip.ts';
export { cardPrint };

export type { CardView } from './payload-contracts.ts';

export interface CardWords {
  activityBreakdown: string;
  activityBreakdownTable: string;
  activityBreakdownRunning: string;
  activityBreakdownDifference: string;
  activityRecorded: string;
  activityRecordedSoFar: string;
  activitySkillsHeading: string;
  activitySkillsOpen: string;
  activitySkillsMissing: string;
  activitySkillsBestEffort: string;
  activitySkillsPopover: string;
  promptLess: string;
  promptMore: string;
  laterAsksShowOne: string;
  laterAsksShow: string;
  lastActive: string;
  startedIn: string;
  laterAsksHide: string;
  earlierShow: string;
  earlierReply: string;
  earlierReplies: string;
  turnDiff: string;
  openCommit: string;
  saidSection: string;
  logRepliesOnly: string;
  logMessagesOnly: string;
  logEverything: string;
  logFilterDetail: string;
  logShowingReplies: string;
  logShowingMessages: string;
  logAllActivity: string;
  logMessagesView: string;
  logRepliesView: string;
  logShowAllActivity: string;
  logShowMessagesOnly: string;
  logNoMessages: string;
  saidReplied: string;
  saidMore: string;
  saidLess: string;
  saidCollapse: string;
  saidExpand: string;
  saidWholeDetail: string;
  saidLessDetail: string;
  saidOpenWholeDetail: string;
  logRunShow: string;
  logRunHide: string;
  logLineShow: string;
  logLineHide: string;
  session: string;
  sessionNothingNew: string;
  expandTurn: string;
  collapseTurn: string;
  expandShownDetail: string;
  collapseShownDetail: string;
  turnActions: string;
  sessionActions: string;
  railPinHint: string;
  railPinDetail: string;
  unarchiveSessionHint: string;
  unarchiveSessionDetail: string;
  railUnpinHint: string;
  labelOpen: string;
  railFilterTake: string;
  sessionLabelFilterDetail: string;
  sessionLabelsAdd: string;
  sessionParentWord: string;
  sessionParentHint: { readonly dispatched: string; readonly subagent: string; readonly reader: string };
  sessionParentDetail: string;
  sessionParentAction: string;
  codeCopy: string;
  codeCopied: string;
}

export function cardWords(): CardWords {
  return CARD_ACTIONS;
}

export type CardHost = HTMLElement;

export interface CardRendererOptions {
  readOnly?: boolean;
  // The browser's platform string, which words the keys in hints.
  platform: string;
  // The second argument names where a session request starts, for the panel usage metrics.
  post(message: PanelToHost, source?: string): void;
  // The reader opened or closed one turn. A redraw, a restored state, and a Shift press that changes every turn do not call it.
  // `startedAt` is absent for a compaction.
  onToggle?(open: boolean, startedAt?: number): void;
  read: ReadStateOwner;
  comments: CommentRenderer;
  // Static pages supply a body that contains only local reading controls.
  readonlyBody?(card: CardView): ComponentChildren;
  statDetails: StatDetailRenderer;
  // Absent on a read-only page.
  bookmarks?: CardBookmarks;
  // Subagent figure records open this popover above the parent popover. Without it, figures remain text.
  figureDetails?: StatDetailRenderer;
  // The reader's Timeline layout, as the last render carried it.
  layout(): TimelineLayout;
}

type CardRenderOptions =
  | CardRendererOptions
  | (Omit<CardRendererOptions, 'read' | 'comments' | 'readonlyBody'> & {
      readonlyBody(card: CardView): ComponentChildren;
      read?: never;
      comments?: never;
    });

function stop(event: Event): void {
  event.stopPropagation();
}

function Summary({
  html,
  card,
  options,
  headline = false,
  hidden = false,
  part = 'summary',
}: {
  html: string;
  card: CardView;
  options: CardRenderOptions;
  headline?: boolean;
  hidden?: boolean;
  // The comment part of a listed reply. The response keeps `summary`, which needs no attribute.
  part?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const retained = useRef<DisclosureSnapshot>({ open: new Map(), focus: null });
  if (root.current) retained.current = captureDisclosures(root.current);
  useLayoutEffect(() => {
    if (root.current && !options.readonlyBody) {
      const cleanup = enhanceSummary(root.current, {
        post: options.post,
        words: cardWords(),
        ...(card.kind === 'compaction' ? {} : { sessionId: card.sessionId, turnKey: card.key }),
      });
      restoreDisclosures(root.current, retained.current);
      return cleanup;
    }
    return undefined;
  }, [html, card.kind, card.sessionId, card.key]);
  const [kind, name] = [part.slice(0, part.indexOf(':')), part.slice(part.indexOf(':') + 1)];
  return h('div', {
    class: headline ? 'headline' : kind === 'answer' ? 'summary answer' : 'summary',
    'data-answer': kind === 'answer' ? name : undefined,
    'data-message': kind === 'said' ? name : undefined,
    hidden,
    ref: root,
    dangerouslySetInnerHTML: { __html: html },
  });
}

function disclosureId(card: CardView, part: string): string {
  return cardPartId(card.key, part);
}

export function cardHeadingId(key: string): string {
  return `card-${encodeURIComponent(key)}-heading`;
}

function Section({
  title,
  children,
  className = '',
  hiddenTitle = false,
}: {
  title: string;
  children?: ComponentChildren;
  className?: string;
  hiddenTitle?: boolean;
}) {
  return h('div', { class: `sec${className ? ` ${className}` : ''}` }, [
    h(
      'h4',
      { class: hiddenTitle ? 'sectionheading saidonly' : 'sectionheading' },
      h('span', { class: 'sec-title' }, h('span', { class: 'sec-word' }, title)),
    ),
    children,
  ]);
}

// Draw branch facts and merge-arrival text beside a single-group Commits heading's collapse button.
function factSpan(fact: { text: string; arrival?: { key: string; title: string; spoken: string } }): ComponentChildren {
  return h('span', { class: 'commitheadfact' }, [
    fact.text,
    fact.arrival
      ? h(Fragment, {}, [
          NO_BREAK_SPACE,
          h('span', { class: 'commitheadarrival', title: fact.arrival.title, 'data-arrival': fact.arrival.key }, [
            ARRIVAL_WORD,
            h('span', { class: 'sr-only' }, fact.arrival.spoken),
          ]),
        ])
      : null,
  ]);
}

// Add the title's singular or plural unit to bare numeric counts.
// Commits figures that already contain words retain their complete text.
export function recordSectionLabel(title: string, count: number | string, shown: boolean): string {
  const action = shown ? `Collapse ${title}` : `Expand ${title}`;
  const bare = typeof count === 'number' ? count : /^\d+$/.test(count) ? Number(count) : null;
  if (bare === null) {
    // The accessible name reads the count with plain spaces.
    return `${title}, ${String(count).replaceAll(NO_BREAK_SPACE, ' ')}, ${action}`;
  }
  // Dispatched keeps the same count word for one session and several.
  const countLabel = title === 'Dispatched' || bare !== 1 ? title.toLowerCase() : title.slice(0, -1).toLowerCase();
  return `${title}, ${bare} ${countLabel}, ${action}`;
}

function RecordSection({
  card,
  title,
  count,
  fact,
  children,
  className = '',
  section,
}: {
  card: CardView;
  title: string;
  count: number | string;
  // Branch facts and merge-arrival details for a single-group Commits heading.
  fact?: { text: string; arrival?: { key: string; title: string; spoken: string } };
  children?: ComponentChildren;
  className?: string;
  section: string;
}) {
  const [shownChoice, setShownChoice] = useState<boolean | null>(null);
  const shown = shownChoice ?? true;
  const listId = disclosureId(card, section);
  return h('div', { class: `sec${className ? ` ${className}` : ''}` }, [
    h(
      'h4',
      { class: 'sectionheading' },
      h('div', { class: 'acthead' }, [
        // Facts sit outside the button so long names wrap and merge tooltips remain reachable.
        // Pressing the fact does not toggle the section. The no-break space is its own text node, so
        // the fact's text stays equal to the stat popover's. The fact joins its inner "·" marks with the
        // same space, so no line break falls before any of them.
        inlineText<ComponentChild>(
          [
            h(
              'button',
              {
                class: 'actword',
                'aria-label': recordSectionLabel(title, count, shown),
                'aria-controls': listId,
                'aria-expanded': String(shown),
                'data-control': `record:${section}:${card.key}`,
                onClick(event: MouseEvent) {
                  stop(event);
                  setShownChoice(!shown);
                },
              },
              h('span', { class: 'sec-title' }, [
                h('span', { class: 'sec-word' }, title),
                ' ',
                h('span', { class: 'count' }, String(count)),
              ]),
            ),
            fact ? factSpan(fact) : null,
          ],
          NO_BREAK_SPACE,
        ),
      ]),
    ),
    h('div', { id: listId, hidden: !shown }, children),
  ]);
}

function PromptBlock({
  text,
  control,
  expanded,
  full,
  setFull,
  onOverflowChange,
}: {
  text: string;
  control: string;
  expanded: boolean;
  full: boolean;
  setFull(value: boolean): void;
  onOverflowChange(control: string, overflow: boolean): void;
}) {
  const prompt = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const node = prompt.current;
    if (!node || !expanded || full) {
      return;
    }
    const next = node.scrollHeight > node.clientHeight + 2;
    if (next !== overflow) {
      setOverflow(next);
      onOverflowChange(control, next);
    }
  }, [control, expanded, full, onOverflowChange, text, overflow]);
  useLayoutEffect(() => () => onOverflowChange(control, false), [control, onOverflowChange]);
  return h(Fragment, {}, [
    h('div', { class: `prompt${full ? ' is-full' : ''}`, ref: prompt }, text),
    h(
      'button',
      {
        class: 'more',
        hidden: !overflow,
        'aria-expanded': String(full),
        'data-control': control,
        onClick(event: MouseEvent) {
          stop(event);
          setFull(!full);
        },
      },
      full ? cardWords().promptLess : cardWords().promptMore,
    ),
  ]);
}

function PromptSection({ card, expanded }: { card: CardView; expanded: boolean }) {
  const [full, setFull] = useState(false);
  const overflowing = useRef(new Set<string>());
  const [overflowCount, setOverflowCount] = useState(0);
  const contentId = disclosureId(card, 'prompts');
  const onOverflowChange = useCallback((control: string, overflow: boolean) => {
    const held = overflowing.current;
    if (held.has(control) === overflow) {
      return;
    }
    if (overflow) {
      held.add(control);
    } else {
      held.delete(control);
    }
    setOverflowCount(held.size);
  }, []);
  const rows: ComponentChildren[] = [];
  const opening = card.prompt || card.delegation;
  if (opening) {
    const control = `more:${card.key}`;
    rows.push(
      h(PromptBlock, {
        text: opening,
        control,
        expanded,
        full,
        setFull,
        onOverflowChange,
        key: 'prompt',
      }),
    );
    if (card.promptNotice) {
      rows.push(h('div', { class: 'dim promptnotice', key: 'prompt-notice' }, card.promptNotice));
    }
  }
  if (card.laterPrompts?.length) {
    rows.push(h(AskRows, { card, expanded, full, setFull, onOverflowChange, key: 'asks' }));
  }
  const expandable = overflowCount > 0 || full;
  return h('div', { class: 'sec promptsec' }, [
    h(
      'h4',
      { class: 'sectionheading' },
      expandable
        ? h(
            'button',
            {
              class: 'acthead',
              'aria-label': full ? cardWords().promptLess : cardWords().promptMore,
              'aria-controls': contentId,
              'aria-expanded': String(full),
              'data-control': `prompts:${card.key}`,
              onClick(event: MouseEvent) {
                stop(event);
                setFull(!full);
              },
            },
            h('span', { class: 'sec-title actword' }, h('span', { class: 'sec-word' }, card.promptHeading)),
          )
        : h('span', { class: 'sec-title' }, h('span', { class: 'sec-word' }, card.promptHeading)),
    ),
    h('div', { id: contentId }, rows),
  ]);
}

function AskRows({
  card,
  expanded,
  full,
  setFull,
  onOverflowChange,
}: {
  card: CardView;
  expanded: boolean;
  full: boolean;
  setFull(value: boolean): void;
  onOverflowChange(control: string, overflow: boolean): void;
}) {
  return h(
    Fragment,
    {},
    (card.laterPrompts ?? []).flatMap((ask, index) => [
      h('div', { class: 'asklabel', key: `label:${index}` }, [
        h('span', { class: 'asklabelword' }, ask.label),
        ' ',
        h('span', { class: 'dim askwhen', title: ask.absolute }, ask.when),
      ]),
      h(PromptBlock, {
        text: ask.text,
        control: `more:${card.key}:ask${index}`,
        expanded,
        full,
        setFull,
        onOverflowChange,
        key: `ask:${index}`,
      }),
    ]),
  );
}

// Draw the prompt above the response with later prompts behind one toggle.
// Comments and drafts on later prompts reveal them until the reader changes the toggle.
// Without an opening prompt, comments on `prompt` or the prompt heading anchor to the first later prompt.
function PromptLead({ card, expanded, options }: { card: CardView; expanded: boolean; options: CardRenderOptions }) {
  const [full, setFull] = useState(false);
  const [asksChoice, setAsksChoice] = useState<boolean | null>(null);
  const onOverflowChange = useCallback(() => {}, []);
  const asks = card.laterPrompts ?? [];
  const opening = card.prompt || card.delegation;
  // Without an opening prompt, the first later prompt receives prompt and prompt-heading comments.
  const onAsk = ({ part, quote }: { part: string; quote?: string }) =>
    part.startsWith('prompt:') ||
    (!opening && (part === 'prompt' || (part === 'summary' && quotesPromptHeading(quote || ''))));
  const draftRevealsAsks = asksChoice === null && options.comments!.hasDraftOn(card.key, onAsk);
  useLayoutEffect(() => {
    if (draftRevealsAsks) setAsksChoice(true);
  }, [draftRevealsAsks]);
  const asksShown =
    asksChoice ??
    (draftRevealsAsks ||
      options.comments!.snapshot().some((comment) => comment.turnKey === card.key && onAsk(comment)));
  const asksId = disclosureId(card, 'asks');
  return h('div', { class: 'promptlead' }, [
    h('h4', { class: 'sectionheading saidonly' }, card.promptHeading),
    opening
      ? h(PromptBlock, {
          text: opening,
          control: `more:${card.key}`,
          expanded,
          full,
          setFull,
          onOverflowChange,
          key: 'prompt',
        })
      : null,
    card.promptNotice ? h('div', { class: 'dim promptnotice' }, card.promptNotice) : null,
    asks.length
      ? h(
          'button',
          {
            class: 'more promptasks',
            'aria-expanded': String(asksShown),
            'aria-controls': asksId,
            'data-control': `asks:${card.key}`,
            onClick(event: MouseEvent) {
              stop(event);
              setAsksChoice(!asksShown);
            },
          },
          asksShown
            ? cardWords().laterAsksHide
            : `${asks.length} ${asks.length === 1 ? cardWords().laterAsksShowOne : cardWords().laterAsksShow}`,
        )
      : null,
    asks.length
      ? h(
          'div',
          { id: asksId, hidden: !asksShown },
          asksShown ? h(AskRows, { card, expanded, full, setFull, onOverflowChange }) : null,
        )
      : null,
  ]);
}

// The record sections the Card layout setting draws in the body: the same rows the chip popovers
// draw, under a heading with the count.
export function recordSections(
  card: CardView,
  options: CardRenderOptions,
  clock?: () => CardView,
): ComponentChildren[] {
  const sections: ComponentChildren[] = [];
  const list = (rows: DetailRows) =>
    h(DetailRowList, {
      rows,
      clock,
      post: options.post,
      figureDetails: options.figureDetails,
      comments: options.comments,
      cap: options.readOnly && rows.kind !== 'files' ? undefined : RECORD_ROWS_CAP,
    });
  if (card.agents?.length) {
    sections.push(
      h(
        RecordSection,
        {
          card,
          title: 'Subagents',
          count: card.agents.length,
          className: 'recordsec recordagents',
          section: 'agents',
          key: 'agents',
        },
        list({
          kind: 'agents',
          key: card.key,
          agents: card.agents,
          files: card.files ?? [],
          commits: writtenCommitRows(card),
        }),
      ),
    );
  }
  if (card.dispatched?.length) {
    sections.push(
      h(
        RecordSection,
        {
          card,
          title: 'Dispatched',
          count: card.dispatched.length,
          className: 'recordsec recorddispatched',
          section: 'dispatched',
          key: 'dispatched',
        },
        list({ kind: 'dispatched', key: card.key, agents: card.dispatched, files: [], commits: [] }),
      ),
    );
  }
  // The Commits section holds written commits and landings, with separate figures.
  // A single group's section heading carries its branch facts instead of drawing a group heading.
  const commits = card.commits ?? [];
  if (commits.length) {
    const landings = commits.filter((commit) => commit.kind === 'landing').length;
    const figures = repositoryWorkFigures(commits.length - landings, landings);
    const single = singleCommitGroup(commitGrouping(commits));
    const heading = single ? commitHeadingFact(single) : null;
    const fact =
      single && heading
        ? {
            text: heading.fact,
            ...(heading.factArrival ? { arrival: { key: single.key, ...heading.factArrival } } : {}),
          }
        : undefined;
    sections.push(
      h(
        RecordSection,
        {
          card,
          title: 'Commits',
          count: figures,
          fact,
          className: 'recordsec recordcommits',
          section: 'commits',
          key: 'commits',
        },
        list({ kind: 'commits', key: card.key, commits }),
      ),
    );
  }
  if (card.files?.length) {
    sections.push(
      h(
        RecordSection,
        {
          card,
          title: 'Files',
          count: card.files.length,
          className: 'recordsec recordfiles',
          section: 'files',
          key: 'files',
        },
        list({ kind: 'files', key: card.key, files: card.files }),
      ),
    );
  }
  return sections;
}

// Focusable controls within a rendered message.
const MESSAGE_CONTROLS = 'a[href], a[data-link], button, input, select, textarea, summary, [tabindex]';

// Remove wholly clipped controls from the Tab order while a message is bounded.
// `overflow: hidden` alone leaves hidden controls focusable. Partly visible controls retain their stop.
// Restoring visibility restores each control's original `tabindex`.
// The clipping does not reach a comment mark, which is positioned from the card body, so the stylesheet hides a mark that
// holds `data-clipped`. A mark is clipped when its middle is at or below the cut. Returns whether a mark changed.
function clipFocus(node: HTMLElement, bounded: boolean): boolean {
  const edge = bounded ? node.getBoundingClientRect().bottom : 0;
  let marksChanged = false;
  // Read every position first. A read after a focused mark hides blurs that mark in the middle of the pass.
  // An unbounded message reads none, and restores only the controls that an earlier pass clipped.
  const selector = bounded ? MESSAGE_CONTROLS : '[data-clipped]';
  const controls = Array.from(node.querySelectorAll<HTMLElement>(selector), (control) => {
    const mark = control.classList.contains('linemark');
    const box = bounded ? control.getBoundingClientRect() : null;
    return { control, mark, under: !!box && (mark ? box.top + box.height / 2 : box.top) >= edge };
  });
  for (const { control, mark, under } of controls) {
    const held = control.dataset.clipped;
    if (under && held === undefined) {
      control.dataset.clipped = control.getAttribute('tabindex') ?? '';
      control.tabIndex = -1;
      marksChanged ||= mark;
    } else if (!under && held !== undefined) {
      if (held) {
        control.setAttribute('tabindex', held);
      } else {
        control.removeAttribute('tabindex');
      }
      delete control.dataset.clipped;
      marksChanged ||= mark;
    }
  }
  return marksChanged;
}

// Reapply focus clipping after comment marks are replaced.
// New marks lack their predecessors' saved Tab state and do not resize the message.
export function reclipMessages(body: HTMLElement): void {
  for (const text of Array.from(body.querySelectorAll<HTMLElement>('.saidtext'))) {
    clipFocus(text, text.scrollHeight > text.clientHeight + 2);
  }
}

// Text bounds in units of the block's font size. The usual one spans six lines at 1.5 line height. A saved page bounds a
// reply in Activity at the longer one. The stylesheet repeats both for a text that has no measured cut.
const SAID_BOUND = { usual: 9, savedReply: 36 };

// Find the last complete text line, table row or image within the bound.
// Markdown spacing prevents a line-height multiple from locating complete lines.
// Skip button text because overlaid Copy buttons do not align with text lines. Images remain complete units.
// Return zero when no complete unit fits, leaving the original bound in place.
function snapCut(node: HTMLElement, bound: number): number {
  const top = node.getBoundingClientRect().top;
  // Allow half a pixel for fractional rectangle and bound coordinates.
  const limit = top + bound + 0.5;
  // Start at the block's viewport top, which is negative when scrolled above the window.
  // Starting at zero would measure the window edge instead of the last fitting unit.
  let best = top;
  const consider = (bottom: number) => {
    if (bottom <= limit && bottom > best) {
      best = bottom;
    }
  };
  let row: Element | null = null;
  // Count each table row once. Its bottom includes the tallest wrapped cell.
  const considerRow = (cell: Element) => {
    if (cell === row) {
      return;
    }
    row = cell;
    consider(cell.getBoundingClientRect().bottom);
  };
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let at = walk.nextNode(); at; at = walk.nextNode()) {
    if (at.nodeType === Node.ELEMENT_NODE) {
      // Treat an image inside a table as part of its row to avoid cutting adjacent cells.
      const element = at as HTMLElement;
      if (element.tagName !== 'IMG') {
        continue;
      }
      const holding = element.closest('tr');
      if (holding) {
        considerRow(holding);
      } else {
        consider(element.getBoundingClientRect().bottom);
      }
      continue;
    }
    const parent = at.parentElement;
    if (!at.nodeValue || !at.nodeValue.trim() || !parent || parent.closest('button')) {
      continue;
    }
    const cell = parent.closest('tr');
    if (cell) {
      considerRow(cell);
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(at);
    for (const rect of Array.from(range.getClientRects())) {
      consider(rect.bottom);
    }
  }
  return best > top ? best - top : 0;
}

// A text that the card draws under a bubble: an earlier reply or a message.
interface SaidText {
  id: string;
  reply: boolean;
  // The comment part: `summary`, `answer:N` or `said:<id>`.
  part: string;
  html: string;
  absolute?: string;
}

// The HTML of a listed reply is in `replies`, or in the card's `summaryHtml` for the response. Every other message row
// holds its own.
function saidText(card: CardView, row: ActivityRow): SaidText {
  const listed = card.replies?.find((reply) => reply.id === row.id);
  const part = listed?.part ?? (row.messageKind === 'answer' ? `answer:${row.answerIndex ?? 0}` : `said:${row.id}`);
  const html = part === 'summary' ? card.summaryHtml : (listed ?? row).summaryHtml;
  return { id: row.id!, reply: isReply(row), part, html: html ?? '', absolute: row.absolute };
}

// What the response draws: the newest reply on top, and under it the earlier texts that the setting names, newest first.
// `top` is absent when the card lists no replies. Without any reply, the messages stay in Activity. So does an answer that
// is no reply, such as a repeated notice, under every value.
export function responseTexts(
  card: Pick<CardView, 'replies' | 'activity' | 'summaryHtml'>,
  shown: ResponseTexts,
): { top?: ReplyView; earlier: ActivityRow[] } {
  const top = card.replies?.at(-1);
  if (shown === 'latest' || (!top && !card.summaryHtml)) return { top, earlier: [] };
  const listed = new Set(card.replies?.map((reply) => reply.id));
  const earlier = (card.activity ?? []).filter(
    (row) =>
      row.kind === 'message' &&
      row.id !== top?.id &&
      (listed.has(row.id ?? '') || (shown === 'replies-and-messages' && row.messageKind === 'commentary')),
  );
  return { top, earlier: earlier.reverse() };
}

// The texts that the response draws, by id. Activity holds one line of each.
function idsInResponse(card: CardView, options: CardRenderOptions): Set<string> {
  // A saved page draws every listed reply in the response.
  if (options.readOnly) return new Set(card.replies?.map((reply) => reply.id));
  const { top, earlier } = responseTexts(card, options.layout().response);
  return new Set([top?.id, ...earlier.map((row) => row.id)].filter((id) => id !== undefined));
}

export type ActivityFilter = 'everything' | 'messages' | 'replies' | 'unshown';

// The rows of one Activity view. `unshown` holds the messages and replies that the response does not draw. Only
// `everything` holds an empty reply.
export function activityRows(
  rows: readonly ActivityRow[],
  filter: ActivityFilter,
  inResponse: ReadonlySet<string>,
): ActivityRow[] {
  if (filter === 'everything') return [...rows];
  return rows.filter(
    (row) =>
      row.kind === 'message' &&
      !row.emptyReply &&
      (filter !== 'replies' || row.messageKind === 'answer') &&
      (filter !== 'unshown' || !inResponse.has(row.id ?? '')),
  );
}

// Which texts of a card the reader opened with Show all, and which ones are longer than their bound.
interface CardTexts {
  whole: ReadonlySet<string>;
  over: Readonly<Record<string, boolean>>;
  show(ids: readonly string[], whole: boolean): void;
  onOverflow(id: string, over: boolean): void;
}

// Bounds each text by its font size and measures overflow while the card and its section are open.
// Observes the block and its body so resizing and loaded images update the cut.
// Writes a changed cut only, preventing observer loops. Reports overflow to the card for the Shift action of Activity.
function SaidBlock({
  card,
  text,
  shown,
  texts,
  options,
}: {
  card: CardView;
  text: SaidText;
  shown: boolean;
  texts: CardTexts;
  options: CardRenderOptions;
}) {
  const block = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const shrank = useRef(false);
  const [overflow, setOverflow] = useState(false);
  const { id, reply, part, html, absolute } = text;
  const { onOverflow } = texts;
  const answer = part.startsWith('answer:') ? part.slice('answer:'.length) : undefined;
  const full = texts.whole.has(id);
  const savedReply = !!options.readOnly && reply;
  const bound = savedReply ? SAID_BOUND.savedReply : SAID_BOUND.usual;
  // Sanitize the element ID for CSS selectors. Keep the raw message ID in `data-control`.
  const blockId = `${disclosureId(card, 'said')}-${id.replace(/[^\w-]/g, '-')}`;
  useLayoutEffect(() => {
    const node = block.current;
    if (!node || !shown) {
      return undefined;
    }
    const measure = () => {
      const size = parseFloat(getComputedStyle(node).fontSize);
      const limit = size * bound;
      // Measure overflow independently of the reader's expansion choice.
      // Messages that fit must not show a toggle that disappears when pressed.
      const over = node.scrollHeight > limit + 2;
      const clipped = !full && over;
      if (clipped) {
        const next = `${snapCut(node, limit) || limit}px`;
        if (node.style.getPropertyValue('--saidcut') !== next) {
          node.style.setProperty('--saidcut', next);
        }
      } else {
        node.style.removeProperty('--saidcut');
      }
      // The control takes its room at once, before the timeline puts the reading place back.
      if (more.current) more.current.hidden = !over;
      setOverflow((was) => (was === over ? was : over));
      onOverflow(id, over);
      const focused = document.activeElement;
      if (clipFocus(node, clipped)) {
        options.comments?.marksClipped(focused);
      }
    };
    measure();
    node.addEventListener('toggle', measure, true);
    if (typeof ResizeObserver !== 'function') {
      return () => node.removeEventListener('toggle', measure, true);
    }
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    const body = node.firstElementChild;
    if (body) {
      watch.observe(body);
    }
    return () => {
      watch.disconnect();
      node.removeEventListener('toggle', measure, true);
    };
  }, [shown, full, html, id, bound, onOverflow]);
  // Keep the collapse button in view after shortening the message. Focus remains on the button.
  useLayoutEffect(() => {
    if (!shrank.current) {
      return;
    }
    shrank.current = false;
    if (more.current) {
      more.current.scrollIntoView({ block: 'nearest' });
    }
  }, [full]);
  return h(
    'div',
    {
      // data-answer retains the newest-first earlierAnswers index used by response comments. data-response marks the
      // response itself, which is an earlier reply when a message to the reader follows it.
      class: `actrow message commentary done said${reply ? ' reply' : ''}${answer ? ' answer' : ''}`,
      'data-row': id,
      'data-message': id,
      'data-answer': answer,
      'data-response': part === 'summary' ? '' : undefined,
    },
    [
      // Put the time tooltip on the bubble so links retain their own tooltips.
      // The separate saidonly text supplies the screen-reader timestamp.
      h('span', {
        class: 'actglyph',
        'aria-hidden': 'true',
        title: saidTitle(reply, absolute) || undefined,
      }),
      h('div', { class: 'acttext' }, [
        h('span', { class: 'saidonly', 'data-unquoted': '' }, saidSpoken(reply, absolute)),
        h(
          'div',
          { class: `saidtext${savedReply ? ' savedreply' : ''}${full ? ' is-full' : ''}`, id: blockId, ref: block },
          h(Summary, { html, card, options }),
        ),
        h(
          'button',
          {
            class: 'more',
            ref: more,
            hidden: !overflow,
            'aria-expanded': String(full),
            'aria-controls': blockId,
            'data-control': `saidmore:${card.key}:${id}`,
            onClick(event: MouseEvent) {
              stop(event);
              if (full) {
                shrank.current = true;
              }
              texts.show([id], !full);
            },
          },
          full ? cardWords().saidLess : cardWords().saidMore,
        ),
      ]),
    ],
  );
}

// The time of a text in words. A reply says so.
const saidWords = (reply: boolean, absolute = '') => [reply ? cardWords().saidReplied : '', absolute].filter(Boolean);
const saidSpoken = (reply: boolean, absolute?: string) => saidWords(reply, absolute).join(', ');
const saidTitle = (reply: boolean, absolute?: string) => saidWords(reply, absolute).join(' ');
const isReply = (row: ActivityRow) => !!row.brief || row.messageKind === 'answer';

// The first line of a message, as plain text from the HTML that its row holds.
function firstLine(html = ''): string {
  const parsed = document.createElement('template');
  parsed.innerHTML = html.replace(/<br\s*\/?>/g, '\n');
  return (parsed.content.textContent ?? '').split('\n').find((line) => line.trim()) ?? '';
}

// A text that the response draws whole. Its row marks the place with the first line, and opens nothing.
// Without `.answer` and `data-message` the row takes no comment.
function BriefRow({ row }: { row: ActivityRow }) {
  const reply = isReply(row);
  const line = useMemo(() => (row.brief ? row.line : firstLine(row.summaryHtml)), [row.line, row.summaryHtml]);
  return h(
    'div',
    {
      class: `actrow message commentary done brief${reply ? ' reply' : ''}`,
      title: saidTitle(reply, row.absolute) || undefined,
      'data-row': row.id,
      'data-unquoted': '',
    },
    [
      h('span', { class: 'actglyph', 'aria-hidden': 'true' }),
      h(
        'div',
        { class: 'acttext' },
        inlineText<ComponentChild>([h('span', { class: 'saidonly' }, saidSpoken(reply, row.absolute)), line]),
      ),
    ],
  );
}

// The exact command cut into the pieces that `colorActivityCommands` marked. Colors that do not fit the text leave all of
// it plain.
export function commandPieces(title: string, colors: readonly number[] = []): { text: string; name?: CodeClass }[] {
  const plain = [{ text: title }];
  if (colors.length % 3) return plain;
  const pieces: { text: string; name?: CodeClass }[] = [];
  let reached = 0;
  for (let i = 0; i < colors.length; i += 3) {
    const [gap, length, index] = colors.slice(i, i + 3);
    const name = CODE_CLASSES[index];
    const start = reached + gap;
    const whole = Number.isInteger(gap) && Number.isInteger(length);
    if (!whole || gap < 0 || length < 1 || !name || start + length > title.length) return plain;
    if (gap) pieces.push({ text: title.slice(reached, start) });
    reached = start + length;
    pieces.push({ text: title.slice(start, reached), name });
  }
  if (reached < title.length) pieces.push({ text: title.slice(reached) });
  return pieces;
}

// A cut call opens its exact text without putting a control on a line that already fits.
function ActivityStep({
  row,
  id,
  card,
  open,
  onOpen,
  onRowsChange,
}: {
  row: ActivityRow;
  id: string;
  card: CardView;
  open: boolean;
  onOpen(id: string, open: boolean): void;
  onRowsChange(): void;
}) {
  const node = useRef<HTMLElement>(null);
  const expandable = row.kind === 'step' || row.kind === 'reasoning';
  const preview = row.kind === 'reasoning' ? row.line : row.code;
  const noted = row.kind === 'step' && !!row.note;
  const [clipped, setClipped] = useState(expandable && !!row.title && row.title !== preview);
  const cut = noted || clipped;
  const detailId = `${disclosureId(card, 'line')}-${id.replace(/[^\w-]/g, '-')}`;
  const noteId = `${detailId}-note`;
  useLayoutEffect(() => {
    const element = node.current;
    if (!element || !expandable || !row.title) {
      return undefined;
    }
    const measure = () => {
      if (!element.isConnected || element.closest('[hidden]')) {
        return;
      }
      const text = element.querySelector(row.kind === 'reasoning' ? '.actverb' : '.actcode');
      setClipped(row.title !== preview || (!!text && text.scrollWidth > text.clientWidth + 1));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [preview, row.title, row.kind, cut, expandable]);
  useLayoutEffect(onRowsChange, [cut, open, onRowsChange]);
  return h(Fragment, {}, [
    h(
      cut ? 'button' : 'div',
      {
        ref: node,
        class: `actrow ${row.status} ${row.kind}${cut ? ' hasmore' : ''}`,
        title: !cut && row.kind === 'reasoning' ? row.title || undefined : undefined,
        tabIndex: cut ? -1 : undefined,
        'data-row': row.id ?? row.sourceId,
        'data-logrow': cut ? id : undefined,
        'data-control': cut ? `activity-line:${card.key}:${id}` : undefined,
        'aria-label': cut ? row.name || row.title : undefined,
        'aria-expanded': cut ? String(open) : undefined,
        'aria-controls': cut
          ? [row.title || !noted ? detailId : '', noted ? noteId : ''].filter(Boolean).join(' ')
          : undefined,
        'data-hint': cut ? (open ? cardWords().logLineHide : cardWords().logLineShow) : undefined,
        'data-hint-detail': cut ? row.hintDetail : undefined,
        onClick: cut
          ? (event: MouseEvent) => {
              stop(event);
              onOpen(id, !open);
            }
          : undefined,
        onKeyDown(event: KeyboardEvent) {
          if (event.key !== 'Escape' || !open) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          onOpen(id, false);
        },
      },
      [
        h(
          'span',
          { class: 'actglyph', 'aria-hidden': 'true' },
          row.kind === 'ask' || row.kind === 'commentary'
            ? ''
            : row.kind === 'reasoning'
              ? '\u2026'
              : CARD_GLYPHS[
                  row.status === 'done'
                    ? 'done'
                    : row.status === 'failed'
                      ? 'failed'
                      : row.status === 'interrupted'
                        ? 'interrupted'
                        : 'running'
                ],
        ),
        h('span', { class: 'actverb' }, row.line),
        row.code ? h(Fragment, {}, [' ', h('code', { class: 'actcode' }, row.code)]) : null,
        row.figure
          ? h(Fragment, {}, [' ', h('span', { class: 'actfig' }, row.figure)])
          : row.since !== null
            ? h(Fragment, {}, [
                ' ',
                h('span', { class: 'actfig', 'data-since': String(row.since), 'aria-hidden': 'true' }),
              ])
            : null,
      ],
    ),
    cut && (row.title || !noted)
      ? row.kind === 'step' && !!row.code
        ? h(
            'pre',
            { class: 'actfull', id: detailId, hidden: !open },
            h(
              'code',
              {},
              open
                ? commandPieces(row.title, row.commandColors).map(({ text, name }) =>
                    name ? h('span', { class: `tok-${name}` }, text) : text,
                  )
                : row.title,
            ),
          )
        : h('div', { class: 'actfull', id: detailId, hidden: !open }, row.title)
      : null,
    noted ? h('div', { class: 'actfull', id: noteId, hidden: !open }, row.note) : null,
  ]);
}

function ActivityToolCount({
  card,
  category,
  detail,
  options,
}: {
  card: CardView;
  category: NonNullable<CardView['activityToolCategories']>[number];
  detail: StatDetailList;
  options: CardRenderOptions;
}) {
  const node = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => (node.current ? options.statDetails.mount(node.current, true) : undefined), []);
  useLayoutEffect(() => {
    if (node.current) {
      options.statDetails.update(node.current, null, detail);
    }
  }, [detail]);
  const visible = `${category.count} ${category.label}`;
  return h(
    'button',
    {
      ref: node,
      class: 'actcount acttool',
      'data-metric': 'tools',
      'aria-label': `${visible}, ${cardWords().activityBreakdown}`,
      'data-control': `activity-tool:${card.key}:${category.key}`,
    },
    visible,
  );
}

// Open the turn's skill list through the shared Activity popover.
// The detail renderer supplies a dialog because identified skill paths open from their names.
function ActivitySkillCount({
  card,
  detail,
  options,
}: {
  card: CardView;
  detail: StatDetailList;
  options: CardRenderOptions;
}) {
  const node = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => (node.current ? options.statDetails.mount(node.current, true) : undefined), []);
  useLayoutEffect(() => {
    if (node.current) {
      options.statDetails.update(node.current, null, detail);
    }
  }, [detail]);
  const visible = card.activitySkillLabel ?? '';
  return h(
    'button',
    {
      ref: node,
      class: 'actcount actskills',
      'data-metric': 'skills',
      'aria-label': `${visible}, ${cardWords().activitySkillsPopover}`,
      'data-control': `activity-skills:${card.key}`,
    },
    visible,
  );
}

function ActivitySection({
  card,
  clock,
  expanded,
  options,
  fold,
  texts,
  annotate,
}: {
  card: CardView;
  clock(): CardView;
  expanded: boolean;
  options: CardRenderOptions;
  fold: ReplyFold;
  texts: CardTexts;
  annotate(): void;
}) {
  const [shownChoice, setShownChoice] = useState<boolean | null>(null);
  const [runChoice, setRunChoice] = useState<Record<string, boolean>>({});
  const [lineOpen, setLineOpen] = useState<Record<string, boolean>>({});
  const [held, setHeld] = useState<Record<string, boolean>>({});
  const doneFilter: ActivityFilter = options.readOnly ? 'messages' : 'unshown';
  const defaultFilter: ActivityFilter = card.status === 'done' ? doneFilter : 'everything';
  const [automaticFilter, setAutomaticFilter] = useState<ActivityFilter>(defaultFilter);
  const [filterChoice, setFilterChoice] = useState<ActivityFilter | null>(null);
  const previousStatus = useRef(card.status);
  const pendingDoneFilter = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLButtonElement>(null);
  const roving = useRef('');
  const previousRows = useRef<string[]>([]);
  const parentRow = useRef('');
  const focusedRow = useRef<HTMLButtonElement | null>(null);
  const onLineOpen = useCallback((id: string, open: boolean) => {
    setLineOpen((choices) => ({ ...choices, [id]: open }));
  }, []);
  // Suppress synthetic clicks during a keyboard Shift action to avoid applying the bulk action twice.
  const keyed = useRef(false);
  const listId = disclosureId(card, 'activity');
  const inResponse = idsInResponse(card, options);
  const all = card.activity ?? [];
  const allMessages = activityRows(all, 'messages', inResponse);
  const unshown = activityRows(all, 'unshown', inResponse);
  const chosen = filterChoice ?? automaticFilter;
  const onlyEmptyReplies = !allMessages.length && all.some((row) => row.emptyReply);
  // The two views are one when the response draws no message of this card. A card whose only messages are empty replies
  // takes the view without a list, because the other view would say that no messages were recorded.
  const filter =
    onlyEmptyReplies && chosen !== 'everything'
      ? 'unshown'
      : chosen === 'unshown' && unshown.length === allMessages.length
        ? 'messages'
        : chosen;
  // This view has no list when the response draws every message, or when every message is an empty reply.
  const bare = filter === 'unshown' && !unshown.length;
  const shown = (shownChoice ?? true) && !bare;
  // A choice made in this section draws rows after a clock update that drew nothing, so a message takes its time from
  // the newest clock fields.
  const times = new Map((clock().activity ?? []).map((row) => [row.id, row.absolute]));
  const rows = activityRows(all, filter, inResponse).map((row) =>
    row.kind === 'message' ? { ...row, absolute: times.get(row.id) ?? row.absolute } : row,
  );
  useLayoutEffect(() => {
    const becameDone = previousStatus.current !== 'done' && card.status === 'done';
    previousStatus.current = card.status;
    if (filterChoice !== null) {
      return;
    }
    if (card.status !== 'done') {
      pendingDoneFilter.current = false;
      setAutomaticFilter('everything');
      return;
    }
    if (!becameDone) {
      return;
    }
    const focused = document.activeElement;
    if (focused && list.current?.contains(focused) && !focused.closest('.actrow.message')) {
      pendingDoneFilter.current = true;
      return;
    }
    setAutomaticFilter(doneFilter);
  }, [card.status, filterChoice]);
  // A change of the view draws in this section alone, so the card does not mark the comments of the rows it adds.
  const annotated = useRef(filter);
  useLayoutEffect(() => {
    if (annotated.current === filter) return;
    annotated.current = filter;
    annotate();
  }, [filter]);
  const chooseFilter = (choice: ActivityFilter) => {
    pendingDoneFilter.current = false;
    setShownChoice(true);
    setFilterChoice(choice);
  };
  const open = () => {
    if (bare) chooseFilter('everything');
    else setShownChoice(true);
  };
  const toolDetail = (category: NonNullable<CardView['activityToolCategories']>[number]): StatDetailList => {
    const tally = (card.toolTally ?? []).filter((item) => item.category === category.key);
    const rawTotal = tally.reduce((sum, item) => sum + item.count - (item.unrecorded ?? 0), 0);
    return {
      layout: 'tool-breakdown',
      heading: {
        label: card.status === 'running' ? cardWords().activityBreakdownRunning : cardWords().activityBreakdownTable,
      },
      entries: tally.map((item) => ({ label: item.name, value: String(item.count) })),
      notes: [
        `${rawTotal} ${card.status === 'running' ? cardWords().activityRecordedSoFar : cardWords().activityRecorded}. ${cardWords().activityBreakdownDifference}`,
      ],
    };
  };
  const skills = card.activitySkills ?? [];
  const bestEffort = (skill: NonNullable<CardView['activitySkills']>[number]) => skill.evidence === 'best-effort';
  const skillDetail = (): StatDetailList => ({
    layout: 'skills',
    actions: true,
    heading: { label: cardWords().activitySkillsHeading },
    entries: skills.map((skill) => {
      const label = skill.count > 1 ? `${skill.name} ×${skill.count}` : skill.name;
      return {
        label,
        lines: [
          // The row shows the shortened description. Its tooltip carries the full description.
          ...(skill.description
            ? [
                {
                  text: skill.description,
                  title: skill.fullDescription ?? skill.description,
                  kind: 'description' as const,
                },
              ]
            : []),
          // Show the recorded path or the unavailable-path message.
          skill.shownPath
            ? {
                text: skill.shownPath,
                kind: 'path' as const,
                action: skill.path
                  ? {
                      name: `${label}, ${skill.shownPath}`,
                      hint: cardWords().activitySkillsOpen,
                      run(event: MouseEvent) {
                        options.post({
                          type: 'openSkill',
                          key: card.key,
                          path: skill.path!,
                          beside: opensBeside(event),
                        });
                      },
                    }
                  : undefined,
              }
            : { text: cardWords().activitySkillsMissing, kind: 'muted' as const },
        ],
      };
    }),
    // Describe best-effort evidence once in the notes when any skill carries that evidence.
    notes: skills.some(bestEffort) ? [cardWords().activitySkillsBestEffort] : undefined,
  });
  const rowButtons = () =>
    Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button[data-logrow]') ?? []).filter(
      (button) => !button.closest('[hidden]'),
    );
  const refreshRows = useCallback(() => {
    const buttons = rowButtons();
    if (!buttons.length) {
      return;
    }
    let chosen = buttons.find((button) => button.dataset.logrow === roving.current);
    if (!chosen) {
      chosen = buttons.find((button) => button.dataset.logrow === parentRow.current);
    }
    if (!chosen) {
      const index = Math.max(0, previousRows.current.indexOf(roving.current));
      chosen = buttons[Math.min(index, buttons.length - 1)];
    }
    roving.current = chosen.dataset.logrow!;
    for (const button of buttons) {
      button.tabIndex = button === chosen ? 0 : -1;
    }
    previousRows.current = buttons.map((button) => button.dataset.logrow!);
    if (focusedRow.current && !focusedRow.current.isConnected) {
      chosen.focus({ preventScroll: true });
      focusedRow.current = chosen;
    }
  }, []);
  useLayoutEffect(refreshRows);
  const hide = () => {
    if (list.current?.contains(document.activeElement)) {
      word.current?.focus();
    }
    setShownChoice(false);
  };
  // The Shift action covers every text that the card draws under a bubble, in the response and in this list.
  const bounded = [
    ...(options.readOnly ? [] : responseTexts(card, options.layout().response).earlier),
    ...rows.filter((row) => row.kind === 'message' && !inResponse.has(row.id!)),
  ].map((row) => row.id!);
  // A text that fits has nothing more to show and nothing to shorten.
  const anyMore = bounded.some((id) => texts.over[id] && !texts.whole.has(id));
  const anyFull = bounded.some((id) => texts.over[id] && texts.whole.has(id));
  // A saved page can hold back earlier replies, so showing every message whole also opens its fold.
  const folded = foldedReplies(card, fold).length > 0;
  const bulk = () => {
    word.current?.focus();
    if (!shown) open();
    if (!shown || anyMore || folded) {
      texts.show(bounded, true);
      fold.show();
    } else if (anyFull) {
      texts.show(bounded, false);
    }
  };
  const plainAction = shown ? cardWords().saidCollapse : cardWords().saidExpand;
  const filterName =
    filter === 'replies'
      ? `, ${cardWords().logShowingReplies}`
      : filter === 'everything' || bare
        ? ''
        : `, ${cardWords().logShowingMessages}`;
  const shiftAction = keyText(
    !shown
      ? cardWords().saidOpenWholeDetail
      : anyMore || folded
        ? cardWords().saidWholeDetail
        : anyFull
          ? cardWords().saidLessDetail
          : '',
    options.platform,
  );
  type ActivitySummaryPart =
    | { key: string; kind: 'message'; count: string; choice: 'messages' | 'replies'; pressed: boolean }
    | { key: string; kind: 'tool'; category: NonNullable<CardView['activityToolCategories']>[number] }
    | { key: string; kind: 'skill' };
  const messageSummary: ActivitySummaryPart[] = (card.activityCounts ?? []).map((count, index) => {
    const choice = index === 0 ? 'messages' : 'replies';
    return {
      key: choice,
      kind: 'message' as const,
      count,
      choice,
      pressed: filter === choice,
    };
  });
  const activitySummary: ActivitySummaryPart[] = [
    ...messageSummary,
    ...(card.activityToolCategories ?? []).map((category) => ({
      key: category.key,
      kind: 'tool' as const,
      category,
    })),
    ...(card.activitySkillCount
      ? [
          {
            key: 'skills',
            kind: 'skill' as const,
          },
        ]
      : []),
  ];
  return h('div', { class: 'sec activitysec' }, [
    h(
      'h4',
      { class: 'sectionheading' },
      h('div', { class: 'acthead' }, [
        h(
          'button',
          {
            class: 'actword',
            ref: word,
            // The accessible name describes a plain press. Hint detail describes the Shift action.
            'aria-label': `${card.activityName}${filterName}, ${plainAction}`,
            'aria-controls': listId,
            'aria-expanded': String(shown),
            'data-control': `activity:${card.key}`,
            // Supply hint detail when the Shift action needs an explanation.
            'data-hint': shiftAction ? plainAction : undefined,
            'data-hint-detail': shiftAction || undefined,
            onClick(event: MouseEvent) {
              stop(event);
              if (keyed.current) {
                return;
              }
              if (event.shiftKey) {
                bulk();
              } else if (shown) {
                hide();
              } else {
                open();
              }
            },
            onKeyDown(event: KeyboardEvent) {
              if ((event.key !== 'Enter' && event.key !== ' ') || !event.shiftKey) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              keyed.current = true;
              bulk();
            },
            onKeyUp(event: KeyboardEvent) {
              if (event.key === ' ' && event.shiftKey) {
                event.preventDefault();
              }
              keyed.current = false;
            },
            // Clear suppression on focus departure because keyup can arrive outside this control.
            onBlur() {
              keyed.current = false;
            },
          },
          h('span', { class: 'sec-title' }, h('span', { class: 'sec-word' }, card.activityWord)),
        ),
        h(
          'span',
          { class: 'actmix' },
          activitySummary.map((part, index) =>
            h(
              'span',
              {
                class: 'actsummarypart',
                key: part.key,
              },
              [
                part.kind === 'message'
                  ? h(
                      'button',
                      {
                        key: 'count',
                        class: 'actcount',
                        'aria-pressed': String(part.pressed),
                        'data-control': `activity-${part.choice}:${card.key}`,
                        'data-hint': part.pressed
                          ? cardWords().logEverything
                          : part.choice === 'messages'
                            ? cardWords().logMessagesOnly
                            : cardWords().logRepliesOnly,
                        'data-hint-detail': part.pressed ? undefined : cardWords().logFilterDetail,
                        onClick(event: MouseEvent) {
                          stop(event);
                          chooseFilter(part.pressed ? 'everything' : part.choice);
                        },
                      },
                      part.count,
                    )
                  : part.kind === 'tool'
                    ? h(ActivityToolCount, {
                        card,
                        category: part.category,
                        detail: toolDetail(part.category),
                        options,
                        key: 'count',
                      })
                    : h(ActivitySkillCount, { card, detail: skillDetail(), options, key: 'count' }),
                // The separator ends the part before it, so a wrapped line can end on a dot and never starts on one.
                activitySummary[index + 1]
                  ? h(
                      'span',
                      { class: 'actsummarysep', key: 'separator' },
                      part.kind === 'message' && activitySummary[index + 1].kind === 'message' ? ', ' : ' · ',
                    )
                  : null,
              ],
            ),
          ),
        ),
      ]),
    ),
    h('div', { class: 'actview' }, [
      bare
        ? null
        : h(
            'span',
            { class: 'actviewstate' },
            filter === 'everything'
              ? cardWords().logAllActivity
              : filter === 'replies'
                ? cardWords().logRepliesView
                : cardWords().logMessagesView,
          ),
      !options.readOnly || card.activity?.some((row) => row.kind !== 'message')
        ? h(
            'button',
            {
              class: 'actviewaction',
              onClick(event: MouseEvent) {
                stop(event);
                // Return to the view that a finished card opens with, also when that view has no list.
                chooseFilter(filter === 'everything' ? doneFilter : 'everything');
              },
            },
            filter === 'everything' ? cardWords().logShowMessagesOnly : cardWords().logShowAllActivity,
          )
        : null,
    ]),
    h(
      'div',
      {
        class: 'actlist',
        id: listId,
        hidden: !shown,
        ref: list,
        onFocusCapture(event: FocusEvent) {
          const button = (event.target as Element).closest<HTMLButtonElement>('button[data-logrow]');
          if (!button) {
            return;
          }
          focusedRow.current = button;
          roving.current = button.dataset.logrow!;
          parentRow.current = button.closest<HTMLElement>('.actrows')?.dataset.run ?? '';
          refreshRows();
        },
        onBlurCapture(event: FocusEvent) {
          const next = event.relatedTarget as Element | null;
          if (pendingDoneFilter.current && (!next || !list.current?.contains(next))) {
            pendingDoneFilter.current = false;
            setAutomaticFilter(doneFilter);
          }
          if (next && (!list.current?.contains(next) || !next.closest('button[data-logrow]'))) {
            focusedRow.current = null;
          }
        },
        onKeyDown(event: KeyboardEvent) {
          const target = event.target as HTMLButtonElement;
          if (!target.matches('button[data-logrow]')) {
            return;
          }
          const buttons = rowButtons();
          const index = buttons.indexOf(target);
          const next =
            event.key === 'ArrowDown'
              ? Math.min(index + 1, buttons.length - 1)
              : event.key === 'ArrowUp'
                ? Math.max(index - 1, 0)
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : -1;
          if (next < 0) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          buttons[next]?.focus();
        },
      },
      [
        !rows.length && filter === 'messages' && !allMessages.length
          ? h('p', { class: 'actempty' }, cardWords().logNoMessages)
          : null,
        ...rows.map((row, index) => {
          if (row.kind === 'message') {
            return inResponse.has(row.id!)
              ? h(BriefRow, { row, key: row.id })
              : h(SaidBlock, {
                  card,
                  text: saidText(card, row),
                  shown: expanded && shown,
                  texts,
                  options,
                  key: row.id,
                });
          }
          if (row.kind !== 'run') {
            const id = row.id ?? row.sourceId ?? `${row.kind}:${index}`;
            return h(ActivityStep, {
              row,
              id,
              card,
              open: !!lineOpen[id],
              onOpen: onLineOpen,
              onRowsChange: refreshRows,
              key: id,
            });
          }
          const id = row.id!;
          const empty = !row.steps?.length;
          const keepsDetail = row.steps?.some(
            (step) => !!step.id && (!!lineOpen[step.id] || focusedRow.current?.dataset.logrow === step.id),
          );
          const open = runChoice[id] ?? (!!row.inFlight || !!held[id] || !!keepsDetail);
          const rowsId = `${listId}-${id.replace(/[^\w-]/g, '-')}`;
          return h(Fragment, { key: id }, [
            h(
              empty ? 'div' : 'button',
              {
                class: `actrow run ${row.status}${empty ? ' earlier' : ''}`,
                'data-row': id,
                'aria-label': row.label,
                'aria-expanded': empty ? undefined : String(open),
                'aria-controls': empty ? undefined : rowsId,
                'data-control': empty ? undefined : `activity-run:${card.key}:${id}`,
                'data-logrow': empty ? undefined : id,
                tabIndex: empty ? undefined : -1,
                'data-hint': empty ? undefined : open ? cardWords().logRunHide : cardWords().logRunShow,
                'data-hint-detail': empty ? undefined : row.hintDetail,
                onClick: empty
                  ? undefined
                  : (event: MouseEvent) => {
                      stop(event);
                      setRunChoice((choices) => ({ ...choices, [id]: !open }));
                    },
                onKeyDown(event: KeyboardEvent) {
                  if (event.key !== 'Escape' || !open || empty) {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  setRunChoice((choices) => ({ ...choices, [id]: false }));
                },
              },
              [
                h(
                  'span',
                  { class: 'actglyph', 'aria-hidden': 'true' },
                  empty
                    ? ''
                    : row.status === 'running'
                      ? CARD_GLYPHS.running
                      : row.status === 'interrupted'
                        ? CARD_GLYPHS.interrupted
                        : foldMark(open),
                ),
                h('span', { class: 'actverb' }, [
                  row.line,
                  row.figure ? h(Fragment, {}, [', ', h('span', { class: 'actbad' }, row.figure)]) : null,
                ]),
                // A figure qualifies the count before it, so a comma joins them. The mix is a different
                // kind of fact and follows after a space. Each dot inside the mix keeps a no-break space
                // before it, which keeps the dot beside the tool count it follows.
                row.mix
                  ? h(Fragment, {}, [
                      ' ',
                      h('span', { class: 'actmix' }, row.mix.replace(/ \u00b7 /g, '\u00a0\u00b7 ')),
                    ])
                  : null,
              ],
            ),
            empty
              ? null
              : h(
                  'div',
                  {
                    class: 'actrows',
                    id: rowsId,
                    hidden: !open,
                    'data-run': id,
                    onFocusIn() {
                      setHeld((value) => (value[id] ? value : { ...value, [id]: true }));
                    },
                    onFocusOut(event: FocusEvent) {
                      if ((event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
                        return;
                      }
                      setHeld((value) => ({ ...value, [id]: false }));
                    },
                  },
                  [
                    row.earlier ? h('div', { class: 'actmore' }, row.earlierLine) : null,
                    ...row.steps!.map((step, n) => {
                      const stepId = step.id ?? `${id}:${n}`;
                      return h(ActivityStep, {
                        row: step,
                        id: stepId,
                        card,
                        open: !!lineOpen[stepId],
                        onOpen: onLineOpen,
                        onRowsChange: refreshRows,
                        key: stepId,
                      });
                    }),
                  ],
                ),
          ]);
        }),
      ],
    ),
  ]);
}

// How many of the newest replies a card of a saved page shows when the reader first opens it.
const REPLIES_SHOWN = 3;

// The replies that a card of a saved page holds back, by id. `show` shows them for as long as the page lives.
interface ReplyFold {
  hidden: ReadonlySet<string>;
  show(): void;
}

function earlierReplyIds(card: CardView): Set<string> {
  return new Set((card.replies ?? []).slice(0, -REPLIES_SHOWN).map((reply) => reply.id));
}

function foldedReplies(card: CardView, fold: ReplyFold): ReplyView[] {
  return (card.replies ?? []).filter((reply) => fold.hidden.has(reply.id));
}

// The newest reply whole, and under it the earlier texts that the setting names.
function Response({
  card,
  expanded,
  options,
  texts,
}: {
  card: CardView;
  expanded: boolean;
  options: CardRenderOptions;
  texts: CardTexts;
}) {
  const { top, earlier } = responseTexts(card, options.layout().response);
  const html = (!top || top.part === 'summary' ? card.summaryHtml : top.summaryHtml) ?? '';
  // The newest reply keeps its element when the turn gains or loses the list, so its open disclosures stay open.
  const drawn = useRef({ key: 0, id: top?.id, html });
  if (drawn.current.id !== top?.id && drawn.current.html !== html) drawn.current.key += 1;
  drawn.current = { key: drawn.current.key, id: top?.id, html };
  return h(Fragment, {}, [
    h(Summary, { html, card, options, part: top?.part, key: `top:${drawn.current.key}` }),
    earlier.length
      ? h(
          'div',
          { class: 'earliertexts', key: 'earlier' },
          earlier.map((row) =>
            h(SaidBlock, { card, text: saidText(card, row), shown: expanded, texts, options, key: row.id }),
          ),
        )
      : null,
  ]);
}

// The response of a saved page: the response alone, or every reply of the turn, oldest first, with a line between two of
// them.
function SavedResponse({ card, options, fold }: { card: CardView; options: CardRenderOptions; fold: ReplyFold }) {
  // A reply keeps its element when its turn gains or loses the list, so its open disclosures stay open.
  const drawn = useRef<{ key: string; html: string }[]>([]);
  const keys = useRef(new Map<string, string>());
  const revealed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const first = revealed.current;
    if (!first || first.hidden) return;
    revealed.current = null;
    first.tabIndex = -1;
    first.focus();
  });
  const alone = card.summaryHtml ?? '';
  if (!card.replies?.length) {
    const before = drawn.current;
    const key = before.find((entry) => entry.html === alone)?.key ?? (before.length === 1 ? before[0].key : 'response');
    drawn.current = [{ key, html: alone }];
    return h(Fragment, {}, [h(Summary, { html: alone, card, options, key })]);
  }
  const single = drawn.current.length === 1 ? drawn.current[0] : null;
  const entries = card.replies.map((reply) => {
    const html = reply.part === 'summary' ? alone : (reply.summaryHtml ?? '');
    const held = keys.current.get(reply.id);
    const taken = single && Array.from(keys.current.values()).includes(single.key);
    const key = held ?? (single && !taken && single.html === html ? single.key : reply.id);
    keys.current.set(reply.id, key);
    return { reply, html, key, hidden: fold.hidden.has(reply.id) };
  });
  drawn.current = entries.map(({ key, html }) => ({ key, html }));
  const count = foldedReplies(card, fold).length;
  return h(Fragment, {}, [
    count
      ? h(
          'button',
          {
            class: 'more earlierreplies',
            key: 'earlier',
            'aria-expanded': 'false',
            'data-control': `replies:${card.key}`,
            onClick(event: MouseEvent) {
              stop(event);
              // The control goes away, so focus moves to the first reply that it shows.
              revealed.current =
                (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>('.summary[hidden]') ??
                null;
              fold.show();
            },
          },
          `${cardWords().earlierShow} ${count} ${count === 1 ? cardWords().earlierReply : cardWords().earlierReplies}`,
        )
      : null,
    ...entries.flatMap(({ reply, html, key, hidden }, index) => [
      index ? h(ReplyLine, { reply, hidden, key: `line:${key}` }) : null,
      h(Summary, { html, card, options, hidden, part: reply.part, key }),
    ]),
  ]);
}

// The line above a reply of a saved page gives its age at capture, and the hover gives the time.
function ReplyLine({ reply, hidden }: { reply: ReplyView; hidden: boolean }) {
  return h(
    'div',
    { class: 'replyline', hidden },
    inlineText<ComponentChild>([
      reply.at ? h('span', { class: 'saidonly' }, saidSpoken(true, reply.absolute)) : null,
      reply.at
        ? h(
            'span',
            { class: 'replywhen', 'aria-hidden': 'true', title: reply.absolute, 'data-at': String(reply.at) },
            reply.relative,
          )
        : null,
    ]),
  );
}

function CardsBody({
  card,
  clock,
  expanded,
  options,
  fold,
  texts,
  annotate,
}: {
  card: CardView;
  clock(): CardView;
  expanded: boolean;
  options: CardRenderOptions;
  fold: ReplyFold;
  texts: CardTexts;
  annotate(): void;
}) {
  if (options.readonlyBody) return h(Fragment, {}, options.readonlyBody(card));
  const rows: ComponentChildren[] = [];
  if (card.kind === 'compaction') {
    if (card.summaryHtml) {
      rows.push(
        h(
          Section,
          { title: 'What carried over', key: 'summary' },
          h(Summary, { html: card.summaryHtml, card, options }),
        ),
      );
    }
    return h(Fragment, {}, rows);
  }
  const layout = options.layout();
  const asked = !!(card.prompt || card.delegation || card.laterPrompts?.length);
  const record = layout.cardLayout === 'compact' ? [] : recordSections(card, options, clock);
  const part = (name: CardBodyPart): ComponentChildren[] => {
    if (name === 'prompt') {
      if (!asked) {
        return [];
      }
      return [
        layout.promptPosition === 'above'
          ? h(PromptLead, { card, expanded, options, key: 'lead' })
          : h(PromptSection, { card, expanded, key: 'prompts' }),
      ];
    }
    if (name === 'error') {
      return card.errorText ? [h('div', { class: 'row warn', key: 'error' }, card.errorText.split('\n')[0])] : [];
    }
    if (name === 'response') {
      return card.summaryHtml || card.replies?.length
        ? [
            h(
              Section,
              { title: 'Response', hiddenTitle: true, key: 'summary' },
              options.readOnly
                ? h(SavedResponse, { card, options, fold })
                : h(Response, { card, expanded, options, texts }),
            ),
          ]
        : [];
    }
    if (name === 'activity') {
      return card.activity?.length
        ? [h(ActivitySection, { card, clock, expanded, options, fold, texts, annotate, key: 'activity' })]
        : [];
    }
    return record;
  };
  return h(CardBodyLayout, { layout, hasRecord: record.length > 0, part });
}

export function CardBodyLayout({
  layout,
  hasRecord,
  part,
}: {
  layout: TimelineLayout;
  hasRecord: boolean;
  part(name: CardBodyPart): ComponentChildren[];
}) {
  const columns = cardBodyColumns(layout, hasRecord).map((names) => names.flatMap(part));
  // Auto places the record beside the response on wide cards.
  // Narrow cards stack the record below Activity, as One column does.
  if (columns.length === 2) {
    return h(
      'div',
      { class: 'cardcols' },
      h('div', { class: 'cardcolsgrid' }, [
        h('div', { class: 'cardmain', key: 'main' }, columns[0]),
        h('div', { class: 'cardrecord', key: 'record' }, columns[1]),
      ]),
    );
  }
  return h(Fragment, {}, columns[0]);
}

export function cardHasBody(card: CardView): boolean {
  if (card.kind === 'compaction') {
    return !!card.summaryHtml;
  }
  return !!(
    card.errorText ||
    card.summaryHtml ||
    card.replies?.length ||
    card.saidMessages?.length ||
    card.activity?.length ||
    card.prompt ||
    card.delegation ||
    card.laterPrompts?.length ||
    card.dispatched?.length
  );
}

interface CardOpenState {
  isExpanded(): boolean;
  setExpanded(expanded: boolean): void;
  expandedChanged(): void;
  // Opens or closes every turn the card's session shows. Absent where the card stands alone.
  toggleShown?(): void;
  // Whether every shown turn with a body is open, which turns the Shift press into a collapse.
  everyShownOpen?(): boolean;
}

// The turn head hint's line for the Shift press, worded for what the press does next.
export function shownTurnsDetail(everyOpen: boolean, platform: string): string {
  return keyText(everyOpen ? cardWords().collapseShownDetail : cardWords().expandShownDetail, platform);
}

// The turn head hint's line for the clock times the head draws only as ages.
function headTimeLine(card: CardView): string {
  if (card.kind === 'compaction') return card.durationDetail;
  return `${card.durationDetail}, ${cardWords().lastActive.toLowerCase()} ${card.lastAbsolute}`;
}

// The time line of the turn head description, which a screen reader hears after the accessible name.
// A turn's accessible name holds its start time, so the description names the last activity alone.
function headSpokenTimeLine(card: CardView): string {
  if (card.kind === 'compaction') return card.durationDetail;
  return `${cardWords().lastActive} ${card.lastAbsolute}`;
}

// Swaps the time line of a turn head hint detail and keeps the lines around it, because other
// writers keep the status and Shift lines current. A detail without the old line gets the new
// one before its Shift line.
function withHeadTimeLine(detail: string, was: string, line: string, platform: string): string {
  const lines = detail ? detail.split('\n') : [];
  const at = was ? lines.lastIndexOf(was) : -1;
  if (at >= 0) {
    lines.splice(at, 1, ...(line ? [line] : []));
  } else if (line) {
    const last = lines.at(-1);
    const shift = last === shownTurnsDetail(true, platform) || last === shownTurnsDetail(false, platform);
    lines.splice(shift ? lines.length - 1 : lines.length, 0, line);
  }
  return lines.join('\n');
}

// Attach the card's record arrays to the chip detail list without a second host payload copy.
function withRecordRows(card: CardView, chip: ChipView): ChipView {
  const rows = chip.detailList ? detailRowsFor(card, chip.detailList.layout) : null;
  if (!rows || !chip.detailList) {
    return chip;
  }
  // A one-group record's heading gains the merged word here, where the rows are in hand.
  const single = rows.kind === 'commits' ? singleCommitGroup(commitGrouping(rows.commits)) : null;
  const heading =
    single && chip.detailList.heading
      ? { ...chip.detailList.heading, ...commitHeadingFact(single) }
      : chip.detailList.heading;
  return { ...chip, detailList: { ...chip.detailList, heading, rows } };
}

const NO_IDS: ReadonlySet<string> = new Set();

// The replies and messages of a card. A response that no list holds has the id `summary`.
function textsOf(card: CardView): { id: string; text: string }[] {
  const response = card.replies?.find((reply) => reply.part === 'summary')?.id ?? 'summary';
  return [...(card.saidMessages ?? []), ...(card.summary ? [{ id: response, text: card.summary }] : [])];
}

// A message that Codex records takes another id than its live copy, and so does a lone response that joins a list. `onMove`
// gets both ids. A text can also change its place between the top, the texts under it and Activity. Its element goes in
// each case, so keep the place of a focused control in it.
function useMovedTexts(
  card: CardView,
  body: { readonly current: HTMLElement | null },
  onMove: (was: string, now: string) => void,
): void {
  const drawn = useRef(card);
  const before = textsOf(drawn.current);
  const now = textsOf(card);
  const known = new Set(before.map(({ id }) => id).filter((id) => id !== 'summary'));
  // The recorded text can be longer than the live text was.
  const nextId = (was: string): string | undefined => {
    if (was !== 'summary' && now.some(({ id }) => id === was)) return was;
    const text = before.find(({ id }) => id === was)?.text;
    return text ? now.filter((entry) => !known.has(entry.id) && entry.text.startsWith(text)).at(-1)?.id : undefined;
  };
  for (const { id } of before) {
    const next = nextId(id);
    if (next !== undefined && next !== id) onMove(id, next);
  }
  const TOP = '.sec > .summary';
  const focused = document.activeElement;
  const at = focused?.closest<HTMLElement>(`.said, ${TOP}`);
  const block = at && body.current?.contains(at) ? at : null;
  const id = block?.dataset.row ?? drawn.current.replies?.at(-1)?.id ?? 'summary';
  const held = block && { block, control: controlPlace(block, focused!), next: nextId(id) };
  drawn.current = card;
  useLayoutEffect(() => {
    if (!held || held.block.isConnected || document.activeElement !== document.body) return;
    const drawnAt = Array.from(body.current?.querySelectorAll<HTMLElement>('.said') ?? []).find(
      (node) => node.dataset.row === held.next,
    );
    const top =
      (card.replies?.at(-1)?.id ?? 'summary') === held.next ? body.current?.querySelector<HTMLElement>(TOP) : null;
    const place = top ?? drawnAt;
    const control = place && controlAt(place, held.control);
    // A control under the cut of a text has a box but does not show.
    const shows = !!control?.getClientRects().length && control.dataset.clipped === undefined;
    (shows ? control : body.current?.querySelector<HTMLElement>('.actword'))?.focus({ preventScroll: true });
  });
}

function Card({
  card,
  host,
  openState,
  options,
  updates,
  clocks,
  folds,
  opened,
}: {
  card: CardView;
  host: CardHost;
  openState: CardOpenState;
  options: CardRenderOptions;
  updates: WeakMap<CardHost, () => void>;
  // The newest clock fields per host, which arrive without a redraw.
  clocks: WeakMap<CardHost, CardView>;
  // The replies that each turn of a saved page holds back, by turn. An entry stands from the first time the reader opens
  // the card.
  folds: Map<string, ReadonlySet<string>>;
  // The texts that the reader opened with Show all, by turn.
  opened: Map<string, ReadonlySet<string>>;
}) {
  const [, setRevision] = useState(0);
  const repaint = useCallback(() => {
    setRevision((value) => value + 1);
  }, []);
  const head = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const hasMenu = !options.readOnly && !options.readonlyBody;
  const marks = hasMenu && card.kind === 'turn' && !card.live ? options.bookmarks : undefined;
  const marked = marks?.has(card) ?? false;
  const marksFull = marked ? undefined : marks?.full(card);
  const expandable = cardHasBody(card);
  const expanded = expandable && openState.isExpanded();
  const read = options.readonlyBody ? true : options.read!.isRead(card);
  const bodyId = disclosureId(card, 'body');
  const turnId = JSON.stringify([card.sessionId, card.key]);
  if (options.readOnly && expanded && !folds.has(turnId)) folds.set(turnId, earlierReplyIds(card));
  const fold: ReplyFold = {
    hidden: options.readOnly ? (folds.get(turnId) ?? earlierReplyIds(card)) : NO_IDS,
    show() {
      if (!options.readOnly || folds.get(turnId)?.size === 0) return;
      folds.set(turnId, NO_IDS);
      repaint();
    },
  };
  const [over, setOver] = useState<Record<string, boolean>>({});
  // Blocks report overflow. Retain unchanged state to avoid repeated card renders and measurements.
  const onOverflow = useCallback((id: string, value: boolean) => {
    setOver((held) => (!!held[id] === value ? held : { ...held, [id]: value }));
  }, []);
  const showTexts = (ids: readonly string[], whole: boolean) => {
    const next = new Set(opened.get(turnId));
    for (const id of ids) {
      if (whole) next.add(id);
      else next.delete(id);
    }
    opened.set(turnId, next);
  };
  useMovedTexts(card, body, (was, now) => {
    if (opened.get(turnId)?.has(was)) showTexts([now], true);
  });
  const texts: CardTexts = {
    whole: opened.get(turnId) ?? NO_IDS,
    over,
    show(ids, whole) {
      showTexts(ids, whole);
      repaint();
    },
    onOverflow,
  };
  const compaction = card.kind === 'compaction';
  const glyph = CARD_GLYPHS[compaction ? 'compaction' : (card.status as keyof typeof CARD_GLYPHS)] || '\u25CB';

  useLayoutEffect(() => options.read?.subscribe(repaint), []);
  useLayoutEffect(() => options.bookmarks?.subscribe(repaint), []);
  // An effect after paint would miss a comment that changes between the card's mount and its first paint.
  useLayoutEffect(() => options.comments?.subscribe(repaint), []);
  useLayoutEffect(() => {
    updates.set(host, repaint);
    return () => {
      updates.delete(host);
    };
  }, [host, repaint, updates]);
  useLayoutEffect(() => options.comments?.connectCard(host, card), [host, card]);

  const writeContext = () => {
    if (options.readonlyBody) return;
    options.comments!.writeContext(host, card, 'body');
    if (head.current) {
      options.comments!.writeContext(head.current, card, 'head');
    }
    if (menu.current) {
      options.comments!.writeContext(menu.current, card, 'head');
    }
    if (body.current) {
      options.comments!.writeContext(body.current, card, 'body');
    }
  };
  const writeNotes = () => {
    if (options.readonlyBody || !body.current || compaction) {
      return;
    }
    options.comments!.renderAnnotations(body.current, card);
  };

  useLayoutEffect(() => {
    host.classList.toggle('has-body', expandable);
    host.classList.toggle('is-open', expanded);
    host.classList.toggle('is-read', read);
    writeContext();
    writeNotes();
    if (!options.readonlyBody && expanded && options.read!.canMark(card)) {
      options.read!.mark(card.key);
    }
  });

  // Set while Shift with Enter or Space runs the session-wide press, so the click it raises does nothing more.
  const headKeyed = useRef(false);
  const toggle = () => {
    const next = !expanded;
    openState.setExpanded(next);
    options.onToggle?.(next, compaction ? undefined : card.startedAt);
    if (!options.readonlyBody && next && options.read!.canMark(card)) {
      options.read!.mark(card.key);
    }
    repaint();
    options.comments?.refreshSelection();
  };

  const whenAt = compaction ? card.at : card.endedAt;
  // Read-only text inside a head with a panel hint has no native title, so one hover shows one tooltip.
  // The hint carries the clock times instead.
  const timing = [
    h(
      'span',
      {
        class: 'when',
        title: expandable ? undefined : compaction ? card.absolute : card.lastAbsolute,
        'data-at': String(whenAt),
      },
      compaction ? card.relative : card.lastRelative,
    ),
    card.duration
      ? h('span', { class: 'durationfact', title: expandable ? undefined : card.durationDetail }, [
          h('span', { class: 'durationword' }, `${card.durationWord} `),
          h(
            'span',
            {
              class: 'durationvalue',
              'data-since': card.live ? String(card.startedAt) : undefined,
            },
            card.duration,
          ),
        ])
      : null,
  ];
  const status = options.readonlyBody ? card.statusWord : options.comments!.headTitle(card);
  const toggleShown = !options.readonlyBody && expandable ? openState.toggleShown : undefined;
  const shownLine = toggleShown ? shownTurnsDetail(openState.everyShownOpen?.() ?? false, options.platform) : '';
  const clock = () => clocks.get(host) ?? card;
  const timeLine = expandable ? headTimeLine(clock()) : '';
  const spokenTimeLine = expandable ? headSpokenTimeLine(clock()) : '';
  // A turn head that opens is a button, so its status, its clock times and its two presses go in the panel hint.
  // The hint names the plain press first, then the status, the clock times and the Shift press on their own lines.
  const headProps = {
    class: expandable ? 'head' : 'head statichead',
    ref: head,
    title: expandable ? undefined : status,
    'aria-label': expandable ? card.label : undefined,
    'aria-controls': expandable ? bodyId : undefined,
    'aria-expanded': expandable ? String(expanded) : undefined,
    'data-control': expandable ? `card:${card.key}` : undefined,
    'data-hint': expandable ? (expanded ? cardWords().collapseTurn : cardWords().expandTurn) : undefined,
    'data-hint-detail': expandable ? [status, timeLine, shownLine].filter(Boolean).join('\n') : undefined,
    'data-hint-description': expandable ? [status, spokenTimeLine, shownLine].filter(Boolean).join('\n') : undefined,
    'data-hint-lines': expandable ? '' : undefined,
    onClick: expandable
      ? (event: MouseEvent) => {
          if (headKeyed.current) return;
          if (event.shiftKey && toggleShown) toggleShown();
          else toggle();
        }
      : undefined,
    onKeyDown: toggleShown
      ? (event: KeyboardEvent) => {
          if ((event.key !== 'Enter' && event.key !== ' ') || !event.shiftKey) return;
          event.preventDefault();
          event.stopPropagation();
          headKeyed.current = true;
          toggleShown();
        }
      : undefined,
    onKeyUp: toggleShown
      ? (event: KeyboardEvent) => {
          if (event.key === ' ' && event.shiftKey) event.preventDefault();
          headKeyed.current = false;
        }
      : undefined,
    // Clear suppression on focus departure because keyup can arrive outside this control.
    onBlur: toggleShown
      ? () => {
          headKeyed.current = false;
        }
      : undefined,
  };
  const doing = card.doing
    ? [
        h('span', { class: 'actglyph', 'aria-hidden': 'true' }, CARD_GLYPHS.running),
        h('span', { class: 'actverb' }, card.doing),
        card.doingCode ? h(Fragment, {}, [' ', h('code', { class: 'actcode' }, card.doingCode)]) : null,
        card.doingSince
          ? h(Fragment, {}, [
              ' ',
              h('span', {
                class: 'actfig',
                'data-since': String(card.doingSince),
                'aria-hidden': 'true',
              }),
            ])
          : null,
      ]
    : null;

  return h(Fragment, {}, [
    h(
      'h3',
      {
        class: `cardheading${hasMenu ? ' has-turnmenu' : ''}${marks ? ' has-bookmark' : ''}`,
        id: cardHeadingId(card.key),
      },
      [
        h(
          expandable ? 'button' : 'span',
          headProps,
          inlineText<ComponentChild>([
            !expandable && !card.headingAgent && card.agent ? h('span', { class: 'sr-only' }, card.agent) : null,
            h('span', { class: 'glyph' }, glyph),
            h('span', { class: 'timing' }, timing),
            card.headingAgent ? h('span', { class: 'agent' }, card.headingAgent) : null,
            card.model || card.effort || card.speed
              ? h(
                  'span',
                  { class: 'cardprofile' },
                  inlineText<ComponentChild>([
                    card.model
                      ? h(
                          'span',
                          {
                            class: 'model',
                            title: expandable
                              ? undefined
                              : [card.agent, card.model, card.effort, card.speed].filter(Boolean).join(' '),
                          },
                          card.model,
                        )
                      : null,
                    card.effort ? h('span', { class: 'effort' }, card.effort) : null,
                    card.speed ? h('span', { class: 'speed', 'data-comment-metadata': 'speed' }, card.speed) : null,
                  ]),
                )
              : null,
          ]),
        ),
        marks
          ? h(
              'button',
              {
                class: `turnbookmark sessionmenu${marked ? ' is-set' : ''}`,
                type: 'button',
                'data-control': `bookmark:${card.key}`,
                'aria-pressed': String(marked),
                'aria-disabled': marksFull ? 'true' : undefined,
                'aria-label': `${BOOKMARK_WORDS.set}: ${card.label}`,
                'data-hint': marksFull ?? (marked ? BOOKMARK_WORDS.remove : BOOKMARK_WORDS.set),
                onClick: () => {
                  if (!marksFull) marks.toggle(card);
                },
              },
              bookmarkIcon(),
            )
          : null,
        hasMenu
          ? h(
              'button',
              {
                class: 'turnmenu sessionmenu',
                ref: menu,
                'data-control': `turnmenu:${card.key}`,
                'aria-haspopup': 'menu',
                'aria-label': `${cardWords().turnActions}: ${card.label}`,
                'data-hint': cardWords().turnActions,
                onMouseDown: (event: MouseEvent) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
                },
                onClick: pressNativeMenu,
              },
              nativeMenuIcon(),
            )
          : null,
      ],
    ),
    h(
      'div',
      { class: 'chips', hidden: !card.chips?.length },
      inlineText(
        (card.chips ?? []).map((chip, index) =>
          h(StatChip, {
            chip: options.readonlyBody ? chip : withRecordRows(card, chip),
            statDetails: options.statDetails,
            key: chip.metric ?? index,
          }),
        ),
      ),
    ),
    card.headlineHtml
      ? h(Summary, {
          headline: true,
          html: card.headlineHtml,
          card,
          options,
          hidden: !!card.summaryHtml && expanded,
          key: 'html',
        })
      : h('div', { class: 'headline', hidden: !!card.summaryHtml && expanded, key: 'text' }, card.headline),
    h('div', { class: 'doing', hidden: !card.doing || expanded }, doing),
    h(
      'div',
      { class: 'body', id: expandable ? bodyId : undefined, hidden: !expanded, ref: body },
      h(CardsBody, { card, clock, expanded, fold, texts, options, annotate: writeNotes }),
    ),
  ]);
}

// Swaps the time line `was` for `line` in one turn head hint attribute.
function writeHeadTimeLine(head: Element, name: string, was: string | undefined, line: string, platform: string): void {
  const text = head.getAttribute(name);
  if (text === null || line === was) return;
  const next = withHeadTimeLine(text, was ?? '', line, platform);
  if (next !== text) head.setAttribute(name, next);
}

// Update clock-derived labels, tooltips and timestamp attributes without redrawing the card.
// The content fingerprint excludes clock-derived fields so poll updates preserve text selections.
// `prior` holds the clock fields that the head hint detail shows now.
function writeCardClock(host: CardHost, card: CardView, prior: CardView | undefined, platform: string): void {
  const head = host.querySelector('.head');
  const hinted = !!head?.hasAttribute('data-hint');
  if (head && hinted) {
    writeHeadTimeLine(head, 'data-hint-detail', prior && headTimeLine(prior), headTimeLine(card), platform);
    writeHeadTimeLine(
      head,
      'data-hint-description',
      prior && headSpokenTimeLine(prior),
      headSpokenTimeLine(card),
      platform,
    );
  }
  if (head && card.label && head.getAttribute('aria-label') !== card.label) {
    head.setAttribute('aria-label', card.label);
  }
  const menu = host.querySelector('.turnmenu');
  const menuLabel = `${cardWords().turnActions}: ${card.label}`;
  if (menu && menu.getAttribute('aria-label') !== menuLabel) {
    menu.setAttribute('aria-label', menuLabel);
  }
  const mark = host.querySelector('.turnbookmark');
  const markLabel = `${BOOKMARK_WORDS.set}: ${card.label}`;
  if (mark && mark.getAttribute('aria-label') !== markLabel) {
    mark.setAttribute('aria-label', markLabel);
  }
  const when = host.querySelector<HTMLElement>('.when');
  const whenAbsolute = card.kind === 'compaction' ? card.absolute : card.lastAbsolute;
  const whenAt = card.kind === 'compaction' ? card.at : card.endedAt;
  if (when && !hinted && whenAbsolute && when.title !== whenAbsolute) {
    when.title = whenAbsolute;
  }
  if (when && whenAt !== undefined && when.dataset.at !== String(whenAt)) {
    when.dataset.at = String(whenAt);
  }
  const duration = host.querySelector<HTMLElement>('.durationfact');
  if (duration && !hinted && card.durationDetail && duration.title !== card.durationDetail) {
    duration.title = card.durationDetail;
  }
  const rows = (card.activity ?? []).flatMap((row) => [row, ...(row.steps ?? [])]);
  const setTitle = (node: HTMLElement | null, title: string) => {
    if (node && node.title !== title) node.title = title;
  };
  // Write into the text node that the card drew, so a later redraw still reaches it.
  const setSpoken = (node: HTMLElement, words: string) => {
    const spoken = node.querySelector('.saidonly')?.firstChild as Text | null | undefined;
    if (spoken && spoken.data !== words) spoken.data = words;
  };
  for (const node of host.querySelectorAll<HTMLElement>('.actrow.message')) {
    const row = rows.find((candidate) => candidate.id === node.dataset.row);
    if (!row) continue;
    // The bubble of a text holds the title, so that its links keep their own.
    setTitle(node.matches('.brief') ? node : node.querySelector('.actglyph'), saidTitle(isReply(row), row.absolute));
    setSpoken(node, saidSpoken(isReply(row), row.absolute));
  }
  for (const button of host.querySelectorAll<HTMLElement>('button[data-logrow]')) {
    const row = rows.find((candidate) => candidate.id === button.dataset.logrow);
    if (row && button.dataset.hintDetail !== row.hintDetail) {
      button.dataset.hintDetail = row.hintDetail || '';
    }
  }
  for (const row of host.querySelectorAll<HTMLElement>('.commitrow[data-record]')) {
    const commit = (card.commits ?? []).find((candidate) => candidate.key === row.dataset.record);
    if (!commit) {
      continue;
    }
    const title = commitRowTitle(commit);
    for (const node of [row, ...row.querySelectorAll<HTMLElement>(COMMIT_TITLED)]) {
      if (node.hasAttribute('title') && node.title !== title) {
        node.title = title;
      }
    }
    const maker = row.querySelector<HTMLElement>('.commitmakerlink[data-hint-detail]');
    if (maker && maker.dataset.hintDetail !== title) {
      maker.dataset.hintDetail = title;
    }
    const spoken = row.querySelector('.commitwhen');
    const words = commitRowSpoken(commit);
    if (spoken && spoken.textContent !== words) {
      spoken.textContent = words;
    }
  }
  // Refresh merge-arrival times in group names, tooltips and hidden heading text.
  const groupHeads = host.querySelectorAll<HTMLElement>('.commitgroup[data-group], [data-arrival]');
  if (groupHeads.length) {
    const groups = new Map(commitGrouping(card.commits ?? []).groups.map((group) => [group.key, group]));
    for (const node of groupHeads) {
      const group = groups.get(node.dataset.group ?? node.dataset.arrival ?? '');
      if (!group) {
        continue;
      }
      if (node.dataset.group !== undefined) {
        const label = commitGroupLabel(group);
        if (node.getAttribute('aria-label') !== label) {
          node.setAttribute('aria-label', label);
        }
        continue;
      }
      if (!group.arrival) {
        continue;
      }
      const title = arrivalTitle(group.arrival);
      if (node.title !== title) {
        node.title = title;
      }
      const spoken = node.querySelector('.sr-only');
      const words = arrivalSpoken(group.arrival);
      if (spoken && spoken.textContent !== words) {
        spoken.textContent = words;
      }
    }
  }
  const asks = card.laterPrompts ?? [];
  const askWhens = host.querySelectorAll<HTMLElement>('.askwhen');
  for (let index = 0; index < askWhens.length && index < asks.length; index += 1) {
    const absolute = asks[index].absolute;
    if (absolute && askWhens[index].title !== absolute) {
      askWhens[index].title = absolute;
    }
  }
}

export interface CardRenderer {
  draw(host: CardHost, card: CardView, openState: CardOpenState): void;
  refresh(host: CardHost): void;
  refreshClock(host: CardHost, card: CardView): void;
  remove(host: CardHost): void;
}

export function createCardRenderer(options: CardRenderOptions): CardRenderer {
  const updates = new WeakMap<CardHost, () => void>();
  const clocks = new WeakMap<CardHost, CardView>();
  const folds = new Map<string, ReadonlySet<string>>();
  const opened = new Map<string, ReadonlySet<string>>();
  return {
    draw(host, card, openState) {
      host.className = card.kind === 'compaction' ? 'compaction' : `turn ${card.status}`;
      host.dataset.key = card.key;
      host.dataset.session = card.sessionId;
      clocks.set(host, card);
      render(h(Card, { key: card.key, card, host, openState, options, updates, clocks, folds, opened }), host);
    },
    refresh(host) {
      updates.get(host)?.();
    },
    refreshClock(host, card) {
      writeCardClock(host, card, clocks.get(host), options.platform);
      clocks.set(host, card);
    },
    remove(host) {
      render(null, host);
    },
  };
}
