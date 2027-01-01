// File, subagent and commit rows for turn-card sections and chip popovers.
// Row controls post the message that opens their file, commit or session.

import { opensBeside } from '../domain/keys.ts';
import { Fragment, h, render, type ComponentChild, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { statusMark } from './icons.ts';
import {
  ARRIVAL_WORD,
  arrivalSpoken,
  arrivalTitle,
  cardPartId,
  CARD_GLYPHS,
  commitGroupLabel,
  commitGroupName,
  commitHeadFact,
  groupCommitRows,
  NO_BREAK_SPACE,
  openMakerSession,
  type CommitGrouping,
  type CommitGroupView,
} from '../view/card-presentation.ts';
import { CARD_ACTIONS, MIXED_SPEEDS, RECORD_ROW_NOUNS } from '../view/card-words.ts';
import { diffHalves } from '../view/stat-detail.ts';
import { runningFor } from '../view/rail.ts';
import { inlineText } from './inline-text.ts';
import { DiffPair, hasDiff, StaticStatChip } from './stat-chip.ts';
import type { CardIcon, CardView } from './payload-contracts.ts';
import type { PanelToHost } from './protocol.ts';
import { STAT_WARNING_SIGN, type StatDetailList, type StatDetailRenderer } from './stat-detail.ts';
import type { CommentRenderer } from './comments.ts';

export type FileRowView = NonNullable<CardView['files']>[number];
export type AgentRowView = NonNullable<CardView['agents']>[number];
export type AgentFigureView = AgentRowView['figures'][number];
export type CommitRowView = NonNullable<CardView['commits']>[number];

// A card's record rows, in the shape carried by a chip's detail list.
export type DetailRows =
  // An unset `turnDiff` offers the whole turn's diff. Subagent file lists set it to false.
  | { kind: 'files'; key: string; files: FileRowView[]; turnDiff?: boolean; sourceSessionId?: string }
  // Explicit child collections take priority. Ordinary native rows fall back to the parent card.
  | { kind: 'agents'; key: string; agents: AgentRowView[]; files: FileRowView[]; commits: CommitRowView[] }
  | { kind: 'dispatched'; key: string; agents: AgentRowView[]; files: FileRowView[]; commits: CommitRowView[] }
  | { kind: 'commits'; key: string; commits: CommitRowView[] };

// The second argument names where a session request starts, for the panel usage metrics.
export type RowPost = ((message: PanelToHost, source?: string) => void) & { readOnly?: boolean };

const noContextClass = () => '';

// Subagent commit figures list written commits without the parent turn's landings.
export function writtenCommitRows(card: CardView): CommitRowView[] {
  return (card.commits ?? []).filter((row) => row.kind === 'commit');
}

// Read the requested record from the card. Popovers and card sections share these rows.
export function detailRowsFor(card: CardView, layout: string | undefined): DetailRows | null {
  if (layout === 'files') {
    return { kind: 'files', key: card.key, files: card.files ?? [] };
  }
  if (layout === 'agents') {
    return {
      kind: 'agents',
      key: card.key,
      agents: card.agents ?? [],
      files: card.files ?? [],
      commits: writtenCommitRows(card),
    };
  }
  if (layout === 'dispatched') {
    return { kind: 'dispatched', key: card.key, agents: card.dispatched ?? [], files: [], commits: [] };
  }
  if (layout === 'commits') {
    return { kind: 'commits', key: card.key, commits: card.commits ?? [] };
  }
  return null;
}

function stop(event: Event): void {
  event.stopPropagation();
}

export function FileIcon({ icon }: { icon: CardIcon }) {
  const themed = icon.glyph || icon.image;
  const child = icon.glyph
    ? h(
        'span',
        {
          style: {
            fontFamily: icon.glyph.font,
            fontSize: icon.glyph.size || undefined,
            color: icon.glyph.colour || undefined,
          },
        },
        icon.glyph.character,
      )
    : icon.image
      ? h('img', { src: icon.image, alt: '' })
      : icon.label;
  return h(
    'span',
    {
      class: themed ? 'ficon themed' : 'ficon',
      style: !themed && icon.colour ? { color: icon.colour } : undefined,
      'aria-hidden': 'true',
    },
    child,
  );
}

// `FileIcon` as a node, for a box that Preact does not draw.
export function fileIconNode(document: Document, icon: CardIcon): Element | null {
  const holder = document.createElement('span');
  render(h(FileIcon, { icon }), holder);
  return holder.firstElementChild;
}

export function FileRow({
  cardKey,
  file,
  post,
  sourceSessionId,
}: {
  cardKey: string;
  file: FileRowView;
  post: RowPost;
  sourceSessionId?: string;
}) {
  return h(
    post.readOnly ? 'span' : 'button',
    {
      class: post.readOnly ? 'row' : 'row click',
      title: file.detail ?? file.shownPath,
      'aria-label': file.label,
      'data-control': `file:${cardKey}:${file.path}`,
      'data-vscode-context': JSON.stringify({
        webviewSection: 'arcFile',
        path: file.path,
        preventDefaultContextMenuItems: true,
      }),
      onClick(event: MouseEvent) {
        stop(event);
        if (post.readOnly) return;
        post({
          type: 'openFile',
          key: cardKey,
          path: file.path,
          ...(sourceSessionId ? { sourceSessionId } : {}),
          beside: opensBeside(event),
        });
      },
    },
    [
      h(FileIcon, { icon: file.icon }),
      file.lead
        ? h('span', { class: 'name path' }, [
            h('span', { class: 'lead' }, file.lead),
            h('span', { class: 'base' }, file.name),
          ])
        : h('span', { class: 'name' }, file.name),
      // Unknown counts draw no count cell. Recorded zeros draw no cell unless the file is new.
      // Literal spaces preserve separators in copied text and without CSS.
      !file.countsUnknown && (hasDiff(file.added, file.removed) || file.isNew)
        ? h(Fragment, {}, [
            ' ',
            h('span', { class: 'nums' }, [
              h(DiffPair, { added: file.added, removed: file.removed }),
              file.isNew
                ? h(Fragment, {}, [hasDiff(file.added, file.removed) ? ' ' : null, h('span', { class: 'dim' }, 'new')])
                : null,
            ]),
          ])
        : null,
    ],
  );
}

// A button styled as a link opens the whole turn's diff below the file rows.
export function TurnDiffAction({ cardKey, post }: { cardKey: string; post: RowPost }) {
  if (post.readOnly) return null;
  return h(
    'div',
    { class: 'actions' },
    h(
      'button',
      {
        class: 'editor-link',
        'data-control': `diff:${cardKey}`,
        onClick(event: MouseEvent) {
          stop(event);
          post({ type: 'openTurnDiff', key: cardKey, beside: opensBeside(event) });
        },
      },
      CARD_ACTIONS.turnDiff,
    ),
  );
}

// Card-body lists reveal rows in batches. Their popovers already scroll.
export const RECORD_ROWS_CAP = 20;

// Return the visible rows and the collapsed list's hidden count.
// Expanded lists keep `capped` and `hiddenCount` so the collapse button remains available.
// Uncapped and fully visible lists retain the original array.
export function cappedRows<T>(
  rows: readonly T[],
  cap: number | undefined,
  expanded: boolean,
): { shown: readonly T[]; capped: boolean; hiddenCount: number } {
  if (!cap || rows.length <= cap) {
    return { shown: rows, capped: false, hiddenCount: 0 };
  }
  const hiddenCount = rows.length - cap;
  if (expanded) {
    return { shown: rows, capped: true, hiddenCount };
  }
  return { shown: rows.slice(0, cap), capped: true, hiddenCount };
}

type BatchKind = DetailRows['kind'];

export function rowsMoreLabel(hiddenCount: number, expanded: boolean, noun: string): string {
  return expanded ? `Show fewer ${noun}s` : `Show ${hiddenCount} more ${noun}${hiddenCount === 1 ? '' : 's'}`;
}

export function rowsMoreAccessibleName(label: string, hiddenTotal: number, noun: string): string {
  return hiddenTotal <= 0 ? label : `${label}, ${hiddenTotal} ${noun}${hiddenTotal === 1 ? '' : 's'} hidden`;
}

export function rowsMoreButton(
  cardKey: string,
  hiddenCount: number,
  labelExpanded: boolean,
  ariaExpanded: boolean,
  hiddenTotal: number,
  onToggle: () => void,
  controlsId: string,
  kind: BatchKind,
  noun: string = RECORD_ROW_NOUNS[kind],
): ComponentChild {
  const label = rowsMoreLabel(hiddenCount, labelExpanded, noun);
  const name = rowsMoreAccessibleName(label, hiddenTotal, noun);
  return h(
    'button',
    {
      key: 'more',
      class: 'more',
      'aria-expanded': String(ariaExpanded),
      ...(name !== label ? { 'aria-label': name } : {}),
      'aria-controls': controlsId,
      'data-control': `${kind}-more:${cardKey}`,
      ...(kind !== 'files' ? { 'data-unquoted': '', 'data-record-more': '' } : {}),
      onClick(event: MouseEvent) {
        stop(event);
        onToggle();
      },
    },
    label,
  );
}

// The marker after the mounted rows lets comments count the undrawn suffix in DOM order.
type CommentRows =
  | { agents: readonly AgentRowView[]; commits?: never }
  | { commits(): readonly CommitRowView[]; agents?: never };
export const recordRowLists = new WeakMap<Element, CommentRows & { shown: number }>();

function BatchRows<Row>({
  kind,
  cardKey,
  getRows,
  cap,
  draw,
  commentRows,
  noun,
  comments,
}: {
  kind: BatchKind;
  cardKey: string;
  getRows(): readonly Row[];
  cap?: number;
  draw(shown: readonly Row[]): ComponentChildren;
  commentRows?: CommentRows;
  noun?: string;
  comments?: CommentRenderer;
}) {
  const [revealedBatches, setRevealedBatches] = useState(1);
  // Keep fully revealed lists open when live updates add rows. Shrinking to the cap clears this state.
  const [stickyExpanded, setStickyExpanded] = useState(false);
  const rows = getRows();
  const total = rows.length;
  const revealedCount = cap ? cap * revealedBatches : total;
  const atOrUnderCap = !cap || total <= cap;
  const naturallyFullyRevealed = !cap || revealedCount >= total;
  const fullyRevealed = stickyExpanded || naturallyFullyRevealed;
  const host = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (!atOrUnderCap && naturallyFullyRevealed && !stickyExpanded) {
      setStickyExpanded(true);
    }
  }, [atOrUnderCap, naturallyFullyRevealed, stickyExpanded]);
  useEffect(() => {
    if (atOrUnderCap) {
      setRevealedBatches(1);
      setStickyExpanded(false);
    }
  }, [atOrUnderCap]);
  const { shown, capped, hiddenCount } = fullyRevealed
    ? cappedRows(rows, cap, true)
    : cappedRows(rows, revealedCount, false);
  const nextBatch = cap ? Math.min(cap, total - revealedCount) : 0;
  const rowsId = cardPartId(cardKey, `${kind}-rows`);
  useLayoutEffect(() => {
    if (!host.current || !commentRows) return;
    recordRowLists.set(host.current, { ...commentRows, shown: shown.length });
    if (pressed.current) {
      pressed.current = false;
      comments?.recordRowsChanged(host.current);
    }
  });
  const drawn = draw(shown);
  return h(Fragment, {}, [
    cap === undefined
      ? drawn
      : h('div', { id: rowsId, ref: host }, [
          drawn,
          commentRows ? h('span', { key: 'folded', hidden: true, 'data-folded-rows': '' }) : null,
        ]),
    capped
      ? rowsMoreButton(
          cardKey,
          nextBatch,
          fullyRevealed,
          revealedBatches > 1,
          fullyRevealed ? 0 : hiddenCount,
          () => {
            if (commentRows && comments) pressed.current = true;
            if (fullyRevealed) {
              if (host.current && commentRows && cap) comments?.beforeRecordRowsFold(host.current, cap);
              setRevealedBatches(1);
              setStickyExpanded(false);
            } else {
              setRevealedBatches((batches) => batches + 1);
            }
          },
          rowsId,
          kind,
          noun,
        )
      : null,
  ]);
}

function FilesRows({ rows, post, cap }: { rows: Extract<DetailRows, { kind: 'files' }>; post: RowPost; cap?: number }) {
  return h(Fragment, {}, [
    h(BatchRows<FileRowView>, {
      kind: 'files',
      cardKey: rows.key,
      getRows: () => rows.files,
      cap,
      draw: (shown) =>
        shown.map((file) =>
          h(FileRow, { cardKey: rows.key, file, post, sourceSessionId: rows.sourceSessionId, key: file.path }),
        ),
    }),
    rows.turnDiff === false ? null : h(TurnDiffAction, { cardKey: rows.key, post, key: 'diff' }),
  ]);
}

// Cache one commit grouping per rows array.
// Card sections, popovers and clock updates share the grouping for the card's own array.
// A subagent's filtered array gets its own grouping.
const groupings = new WeakMap<readonly CommitRowView[], CommitGrouping<CommitRowView>>();

export function commitGrouping(commits: readonly CommitRowView[]): CommitGrouping<CommitRowView> {
  let grouping = groupings.get(commits);
  if (!grouping) {
    grouping = groupCommitRows(commits);
    groupings.set(commits, grouping);
  }
  return grouping;
}

export function singleCommitGroup<Row extends CommitRowView>(
  grouping: CommitGrouping<Row>,
): CommitGroupView<Row> | null {
  return grouping.single ? grouping.groups[0] : null;
}

// Add branch facts and merge-arrival text to a single-group heading.
// Browser formatting keeps the arrival time current across midnight.
export function commitHeadingFact(group: CommitGroupView): {
  fact: string;
  factArrival?: { title: string; spoken: string };
} {
  return {
    fact: commitHeadFact(group),
    ...(group.arrival
      ? { factArrival: { title: arrivalTitle(group.arrival), spoken: arrivalSpoken(group.arrival) } }
      : {}),
  };
}

// Identify the subagent whose record is open.
// Matching descriptions alone do not establish identity when session IDs differ or are absent.
interface RecordScope {
  name: string;
  session: string | null;
}

// Omit the maker line only when its description and session match the record's subagent.
// The enclosing record already names that subagent.
function ownRow(row: CommitRowView, scopedTo?: RecordScope): CommitRowView {
  if (
    !scopedTo ||
    scopedTo.session === null ||
    row.madeBy !== scopedTo.name ||
    row.madeBySession !== scopedTo.session
  ) {
    return row;
  }
  return { ...row, madeBy: undefined, madeBySession: null };
}

export function agentFigureRecord(
  figure: AgentFigureView,
  cardKey: string,
  files: FileRowView[],
  commits: CommitRowView[],
  scopedTo?: RecordScope,
  sourceSessionId?: string,
): (() => StatDetailList) | undefined {
  const record = figure.record as StatDetailList | undefined;
  if (!record) {
    return undefined;
  }
  if (figure.metric === 'commits' && figure.shas) {
    // Match abbreviated and full hashes by prefix in either direction.
    const shas = figure.shas;
    const held = (sha: string) => shas.some((held) => held.startsWith(sha) || sha.startsWith(held));
    // Filter rows when the popover opens, avoiding a commit-list walk for every subagent on each draw.
    // Group the filtered rows separately so a single-branch heading names the child's branch.
    return () => {
      const own = commits.filter((row) => held(row.sha)).map((row) => ownRow(row, scopedTo));
      const single = singleCommitGroup(commitGrouping(own));
      const heading = single && record.heading ? { ...record.heading, ...commitHeadingFact(single) } : record.heading;
      return { ...record, heading, rows: { kind: 'commits', key: cardKey, commits: own } };
    };
  }
  if (figure.metric === 'files' && figure.paths) {
    const paths = new Set(figure.paths);
    const identities = figure.fileIdentities ? new Set(figure.fileIdentities) : null;
    return () => ({
      ...record,
      rows: {
        kind: 'files',
        key: cardKey,
        files: files.filter((row) => (identities && row.identity ? identities.has(row.identity) : paths.has(row.path))),
        turnDiff: false,
        ...(sourceSessionId ? { sourceSessionId } : {}),
      },
    });
  }
  return () => record;
}

const EFFORT_WORDS = ' reasoning effort';
const UNAVAILABLE_SESSION = ', session unavailable';
const FINISHED = 'finished';

// The text of a row's mark. The dot of a running or open row is an icon, which adds no text to a quote.
function agentGlyph({ state }: AgentRowView): string {
  return state === 'running' || state === 'open' ? '' : CARD_GLYPHS[state];
}

function agentElapsed(agent: AgentRowView, now: number): string | null {
  return agent.state === 'running' && agent.since !== null ? runningFor(agent.since, now) : null;
}

// Match the row's line quote. Generated speed and the linked name button contribute no text.
export function agentLineQuote(agent: AgentRowView, now: number): string {
  const flat = (text: string) => text.replace(/\s+/g, ' ');
  const model = [agent.model && flat(agent.model), agent.effort && flat(agent.effort) + EFFORT_WORDS]
    .filter(Boolean)
    .join(' ');
  const name = agent.sessionId ? '' : flat(agent.description) + ',';
  const modelRun = agent.model || agent.effort || agent.speed ? ' ' + model : '';
  // The DOM separator before a removed speed span remains in the quote.
  const speedGap = agent.speed && (agent.model || agent.effort) ? ' ' : '';
  const heading = name + modelRun + speedGap;
  const facts = agent.figures.map((figure) => {
    const diff = diffHalves(figure.added, figure.removed)
      .map((half) => half.text)
      .join(' ');
    const value = [figure.compactLabel && flat(figure.compactLabel), diff].filter(Boolean).join(' ');
    return (figure.warnings?.length ? STAT_WARNING_SIGN : '') + value;
  });
  const elapsed = agentElapsed(agent, now);
  if (elapsed !== null) facts.push(flat(agent.stateWord) + elapsed);
  else if (agent.stateWord || agent.state === 'done') facts.push(flat(agent.stateWord) || FINISHED);
  if (!agent.sessionId) facts.push(UNAVAILABLE_SESSION);
  return `${agentGlyph(agent)} ${heading} ${facts.join(' ')}`.trim();
}

// A subagent row opens its session from the name and its records from individual figures.
// Running rows tick their duration. Open rows show their state without a live duration.
// Finished rows name their state for screen readers. `data-state` separates child and card status.
export function AgentRow({
  cardKey,
  agent,
  post,
  files = [],
  commits = [],
  figureDetails,
}: {
  cardKey: string;
  agent: AgentRowView;
  post: RowPost;
  files?: FileRowView[];
  commits?: CommitRowView[];
  figureDetails?: StatDetailRenderer;
}) {
  const link = agent.sessionId;
  const elapsed = agentElapsed(agent, Date.now());
  const word =
    elapsed !== null
      ? h('span', { class: 'agentstate' }, [
          agent.stateWord,
          h('span', { class: 'railfor', 'data-running-since': String(agent.since) }, elapsed),
        ])
      : agent.stateWord
        ? h('span', { class: 'agentstate' }, agent.stateWord)
        : null;
  // The first available figure takes the figures' Tab stop. Arrow keys move between the remaining figures.
  let firstStop = true;
  const line: ComponentChild[] = agent.figures.map((figure) => {
    const record = agentFigureRecord(
      figure,
      cardKey,
      files,
      commits,
      { name: agent.description, session: agent.sessionId },
      agent.kind === 'dispatch' ? (agent.sessionId ?? undefined) : undefined,
    );
    const stop = !!record && !!figureDetails && firstStop;
    if (stop) {
      firstStop = false;
    }
    return h(StaticStatChip, {
      stat: { ...figure, record },
      contextClass: noContextClass,
      statDetails: figureDetails,
      stop,
      key: figure.metric,
    });
  });
  if (word) {
    line.push(word);
  } else if (agent.state === 'done') {
    line.push(h('span', { class: 'sr-only' }, FINISHED));
  }
  if (!link) {
    line.push(h('span', { class: 'sr-only' }, UNAVAILABLE_SESSION));
  }
  const record = agent.hintDetail ? { 'data-hint-detail': agent.hintDetail, 'data-hint-lines': '' } : {};
  // A linked name carries the run detail. Without that link, the row itself takes its focus stop.
  // Individual figure hints describe only their own totals.
  const rowStop = !link && !!agent.hintDetail;
  // An unlinked name has no tooltip of its own, so the row hint names the full description first.
  // Focus on the row hears only the run detail, because the row text already holds the description.
  const rowRecord = link
    ? record
    : {
        'data-hint-detail': [agent.description, agent.hintDetail].filter(Boolean).join('\n'),
        'data-hint-lines': '',
        'data-hint-description': agent.hintDetail,
      };
  // Dismiss the current figure's record before moving focus to the next figure.
  const crossFigures = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }
    const host = event.currentTarget as HTMLElement;
    // A figure the narrow row hides keeps its tabindex, and focusing it would lose the focus.
    const stops = Array.from(host.querySelectorAll<HTMLElement>('.railstatchip[tabindex]')).filter(
      (figure) => figure.getClientRects().length > 0,
    );
    const at = stops.indexOf(event.target as HTMLElement);
    const to = at < 0 ? null : stops[at + (event.key === 'ArrowRight' ? 1 : -1)];
    if (!to) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    figureDetails?.dismiss();
    for (const figure of stops) {
      figure.tabIndex = figure === to ? 0 : -1;
    }
    to.focus();
  };
  return h(
    'div',
    {
      class: 'row agentrow',
      'data-kind': agent.kind ?? 'subagent',
      'data-state': agent.state,
      'data-hint': agent.kind === 'dispatch' ? CARD_ACTIONS.dispatchedRecord : CARD_ACTIONS.subagentRecord,
      ...rowRecord,
      ...(rowStop ? { tabIndex: 0 } : {}),
    },
    [
      h(
        'span',
        { class: 'glyph', 'aria-hidden': 'true' },
        statusMark(agent.state === 'open' ? 'running' : agent.state),
      ),
      ' ',
      h(
        'span',
        { class: 'agenthead' },
        inlineText([
          link
            ? h(
                'button',
                {
                  class: 'name namelink',
                  'data-control': `session:${cardKey}:${agent.sessionId}`,
                  'data-hint': `${agent.description}: ${agent.kind === 'dispatch' ? CARD_ACTIONS.openDispatchedSession : CARD_ACTIONS.openSubagentSession}`,
                  ...record,
                  onClick(event: MouseEvent) {
                    stop(event);
                    post(
                      { type: 'showSession', session: agent.sessionId as string },
                      agent.kind === 'dispatch' ? 'dispatched' : 'subagent',
                    );
                  },
                },
                [
                  h('span', { class: 'sr-only' }, 'Open '),
                  agent.description,
                  h('span', { class: 'sr-only' }, ' session,'),
                ],
              )
            : h('span', { class: 'name' }, [agent.description, h('span', { class: 'sr-only' }, ',')]),
          agent.model || agent.effort || agent.speed
            ? h(
                'span',
                { class: 'agentmodelrun' },
                inlineText([
                  agent.model ? h('span', { class: 'model' }, agent.model) : null,
                  agent.effort
                    ? h('span', { class: 'effort' }, [agent.effort, h('span', { class: 'sr-only' }, EFFORT_WORDS)])
                    : null,
                  agent.speed
                    ? h('span', { class: 'speed', 'data-comment-metadata': 'speed' }, [
                        agent.speed === MIXED_SPEEDS && (agent.model || agent.effort)
                          ? h('span', { 'aria-hidden': 'true' }, '· ')
                          : null,
                        agent.speed,
                        agent.speed === MIXED_SPEEDS ? null : h('span', { class: 'sr-only' }, ' speed'),
                      ])
                    : null,
                ]),
              )
            : null,
        ]),
      ),
      ' ',
      h('span', { class: 'agentfacts', onKeyDown: crossFigures }, inlineText(line)),
    ],
  );
}

// The read-only parts of a commit row that carry its tooltip when a maker link opens a panel hint.
export const COMMIT_TITLED = '.commitsha[title], .name[title], .commitnums[title], .commitmakerword[title]';

// Format a commit row's tooltip from its detail and full local time.
// `commitRowSpoken` supplies the corresponding accessible time. Clock updates reuse both functions.
// Landing tooltips name the source branch when recorded and state its absence otherwise.
export function commitRowTitle(commit: CommitRowView): string {
  const when =
    commit.kind === 'landing'
      ? `Merged into ${commit.landingTarget} at ${commit.absolute}, as ${commit.sha}${
          commit.mergedBranch
            ? `, from ${commit.mergedBranch}.`
            : '. The record does not say which branch it came from.'
        }`
      : `Committed ${commit.absolute}`;
  return [commit.detail, when].filter(Boolean).join('\n');
}

export function commitRowSpoken(commit: CommitRowView): string {
  return commit.kind === 'landing'
    ? `, merged into ${commit.landingTarget} ${commit.absolute}`
    : `, committed ${commit.absolute}`;
}

// Match the text markdownOf reads from a commit row. Linked hashes and maker buttons drop out.
export function commitLineQuote(commit: CommitRowView): string {
  const flat = (text: string) => text.replace(/\s+/g, ' ');
  const sha = commit.dir ? '' : commit.sha;
  const counts =
    commit.added === 0 && commit.removed === 0
      ? '+0 −0'
      : diffHalves(commit.added ?? undefined, commit.removed ?? undefined)
          .map((half) => half.text)
          .join(' ');
  const facts =
    commit.kind === 'landing'
      ? ' merged in'
      : commit.madeBy
        ? ' made by ' + (commit.madeBySession ? '' : flat(commit.madeBy))
        : '';
  return (sha + ' ' + flat(commit.subject) + ' ' + counts + flat(commitRowSpoken(commit)) + facts).trim();
}

// Draw the hash, subject and counts on one line. Group headings carry the branch and worktree.
// The tooltip contains the full subject and time. Hidden text supplies the accessible time.
// A maker link opens its own panel hint, so the row then puts the tooltip on its read-only text
// outside the link, and the link's hint detail repeats it. A span around the hash carries it for
// the hash, because a button takes no native title. `COMMIT_TITLED` names those places.
// A maker line opens the subagent session when identified. A landing's second line says `merged in`.
// Unknown counts leave the count cell empty. Recorded zeros draw both zero counts.
export function CommitRow({ cardKey, commit, post }: { cardKey: string; commit: CommitRowView; post: RowPost }) {
  const landing = commit.kind === 'landing';
  const moved = hasDiff(commit.added ?? undefined, commit.removed ?? undefined);
  // Draw recorded zeros explicitly so they differ from unknown counts. Other pairs omit zero halves.
  const counts = moved
    ? h(DiffPair, { added: commit.added as number, removed: commit.removed as number })
    : commit.added === 0 && commit.removed === 0
      ? h('span', {}, [h('span', { class: 'add' }, '+0'), ' ', h('span', { class: 'del' }, '−0')])
      : null;
  const session = commit.madeBySession;
  const title = commitRowTitle(commit);
  // Only a commit with a maker name has a maker session, and a landing has neither.
  const linked = !!session;
  const titled = linked ? { title } : {};
  const maker = commit.madeBy
    ? h('span', { class: 'commitmaker' }, [
        h('span', { class: 'commitmakerword', ...titled }, 'made by'),
        ' ',
        session
          ? h(
              'button',
              {
                class: 'commitmakerlink',
                'data-control': `session:${cardKey}:${session}`,
                'data-hint': openMakerSession(commit.madeBy),
                'data-hint-detail': title,
                'data-hint-lines': '',
                onClick(event: MouseEvent) {
                  stop(event);
                  post({ type: 'showSession', session });
                },
              },
              [h('span', { class: 'sr-only' }, 'Open '), commit.madeBy, h('span', { class: 'sr-only' }, ' session')],
            )
          : h('span', { class: 'commitmakername' }, commit.madeBy),
      ])
    : null;
  const facts = landing ? h('span', { class: 'dim' }, 'merged in') : maker;
  const sha = commit.dir
    ? h(
        'button',
        {
          class: 'sha editor-link',
          'aria-label': CARD_ACTIONS.openCommit,
          'data-control': `commit:${cardKey}:${commit.sha}`,
          onClick(event: MouseEvent) {
            stop(event);
            post({
              type: 'openCommit',
              key: cardKey,
              sha: commit.objectSha ?? commit.sha,
              dir: commit.dir as string,
              beside: opensBeside(event),
            });
          },
        },
        commit.sha,
      )
    : h('span', { class: 'sha' }, commit.sha);
  return h(
    'div',
    {
      class: 'row commitrow',
      'data-commit': commit.sha,
      'data-record': commit.key,
      ...(linked ? {} : { title }),
    },
    [
      linked ? h('span', { class: 'commitsha', title }, sha) : sha,
      ' ',
      h('span', { class: 'name', ...titled }, commit.subject),
      ' ',
      h('span', { class: 'commitnums', ...titled }, counts),
      h('span', { class: 'sr-only commitwhen' }, commitRowSpoken(commit)),
      facts
        ? h(Fragment, {}, [' ', h('span', { class: 'commitfacts' }, h('span', { class: 'commitwords' }, facts))])
        : null,
    ],
  );
}

// Name the branch and worktree, with a repository prefix for a different repository.
// Merge-arrival tooltips and hidden text include the time and hash.
function CommitGroupHead({ group }: { group: CommitGroupView }) {
  const arrival = group.arrival;
  return h('div', { class: 'commitgrouphead' }, [
    ...inlineText([
      group.repository.own
        ? null
        : h('span', { class: 'commitgrouprepo' }, `${group.repository.name}${NO_BREAK_SPACE}·`),
      h('span', { class: 'commitgroupname' }, commitGroupName(group)),
    ]),
    // A no-break space leads each "·" fact, so a line never starts on one.
    ...(group.where ? [NO_BREAK_SPACE, h('span', { class: 'commitgroupfact' }, `· ${group.where}`)] : []),
    ...(arrival
      ? [
          NO_BREAK_SPACE,
          h('span', { class: 'commitgroupfact', title: arrivalTitle(arrival), 'data-arrival': group.key }, [
            ARRIVAL_WORD,
            h('span', { class: 'sr-only' }, arrivalSpoken(arrival)),
          ]),
        ]
      : []),
  ]);
}

// Draw each commit group's heading and rows in one returned tree.
export function CommitGroups({
  cardKey,
  groups,
  post,
}: {
  cardKey: string;
  groups: CommitGroupView<CommitRowView>[];
  post: RowPost;
}) {
  return h(
    'div',
    { class: 'commitgroups' },
    groups.map((group) =>
      h(
        'div',
        {
          class: 'commitgroup',
          role: 'group',
          'aria-label': commitGroupLabel(group),
          'data-group': group.key,
          key: group.key,
        },
        [
          h(CommitGroupHead, { group }),
          ...group.rows.map((commit) => h(CommitRow, { cardKey, commit, post, key: commit.key })),
        ],
      ),
    ),
  );
}

// Cut the list after grouping so a heading never stands alone or loses its merge facts.
function visibleCommitGroups(groups: CommitGroupView<CommitRowView>[], count: number) {
  const visible: CommitGroupView<CommitRowView>[] = [];
  for (const group of groups) {
    if (count === 0) break;
    if (group.rows.length > count) {
      visible.push({ ...group, rows: group.rows.slice(0, count) });
      break;
    }
    visible.push(group);
    count -= group.rows.length;
  }
  return visible;
}

function CommitRowList({
  rows,
  post,
  cap,
  comments,
  clock,
}: {
  rows: Extract<DetailRows, { kind: 'commits' }>;
  post: RowPost;
  cap?: number;
  comments?: CommentRenderer;
  clock?: () => CardView;
}) {
  // Clock updates reach mounted rows directly. New batches and folded quotes need the same dates.
  const current = () => commitGrouping(clock?.().commits ?? rows.commits);
  const ordered = () => {
    const { single, groups } = current();
    return single ? groups[0].rows : groups.flatMap((group) => group.rows);
  };
  if (!rows.commits.length) return null;
  // A landing shown on its own row does not count toward the commit figure.
  const hasLandingRow = current().groups.some((group) => group.rows.some((row) => row.kind === 'landing'));
  return h(BatchRows<CommitRowView>, {
    kind: 'commits',
    cardKey: rows.key,
    getRows: ordered,
    cap,
    comments,
    commentRows: { commits: ordered },
    noun: hasLandingRow ? (rows.commits.some((row) => row.kind === 'commit') ? 'row' : 'merge') : undefined,
    draw: (shown) => {
      const { single, groups } = current();
      return single
        ? shown.map((commit) => h(CommitRow, { cardKey: rows.key, commit, post, key: commit.key }))
        : h(CommitGroups, { cardKey: rows.key, groups: visibleCommitGroups(groups, shown.length), post });
    },
  });
}

// Draw record rows for a chip popover or a card-body section.
export function DetailRowList({
  rows,
  clock,
  post,
  figureDetails,
  cap,
  comments,
}: {
  rows: DetailRows;
  clock?: () => CardView;
  post: RowPost;
  figureDetails?: StatDetailRenderer;
  cap?: number;
  comments?: CommentRenderer;
}) {
  if (rows.kind === 'files') {
    return h(FilesRows, { rows, post, cap });
  }
  if (rows.kind === 'agents' || rows.kind === 'dispatched') {
    const draw = (agent: AgentRowView, index: number) =>
      h(AgentRow, {
        cardKey: rows.key,
        agent,
        post,
        files: agent.files ?? (rows.kind === 'dispatched' ? [] : rows.files),
        commits: agent.commits ?? (rows.kind === 'dispatched' ? [] : rows.commits),
        figureDetails,
        key: `${rows.key}:${agent.sessionId ?? agent.description}:${index}`,
      });
    if (cap === undefined) return h(Fragment, {}, rows.agents.map(draw));
    return h(BatchRows<AgentRowView>, {
      kind: rows.kind,
      cardKey: rows.key,
      getRows: () => rows.agents,
      commentRows: { agents: rows.agents },
      cap,
      draw: (shown) => shown.map(draw),
      comments,
    });
  }
  return h(CommitRowList, { rows, post, cap, comments, clock });
}

// Mount record rows in the popover's container. Null rows unmount the tree.
export function renderDetailRows(
  host: HTMLElement,
  rows: DetailRows | null,
  post: RowPost,
  figureDetails?: StatDetailRenderer,
  readOnly = false,
): void {
  post = Object.assign(post, { readOnly });
  render(rows ? h(DetailRowList, { rows, post, figureDetails }) : null, host);
}
