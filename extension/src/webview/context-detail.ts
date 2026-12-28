import { summaryMark } from './icons.ts';
import { inlineText } from './inline-text.ts';
import { contextShare, type ContextDetail, type ContextMessage } from '../domain/context-detail.ts';
import { formatTokens } from '../view/tokens.ts';
import { wholePercent } from '../view/tokens.ts';

export interface ContextDetailView {
  used: number;
  capacity: number;
  detail: ContextDetail | null;
  loading: boolean;
  compact: boolean;
  run(): void;
  // The Compact when idle button, absent where Arc offers none.
  idle?: {
    on: boolean;
    // The session has its own choice, so it does not follow the VS Code setting.
    own: boolean;
    minutes: number;
    minimum: number;
    // Gives the choice that the session has after the press.
    toggle(on: boolean): { on: boolean; own: boolean };
  };
}

// Shows the current choice in a drawn popover, on the button and in the note under it. A change of the choice alone
// redraws nothing, so the focus and the hint stay on the button. The note changes the height of the popover, which moves
// the button. While `pressed` is true the note stays as it is, and the result is false. The click that ends a press is past
// that point.
export function showIdleChoice(
  host: ParentNode,
  idle: { on: boolean; own: boolean } | undefined,
  pressed = false,
): boolean {
  const row = idle && host.querySelector('.context-idle');
  if (!row) return true;
  row.querySelector('button')!.setAttribute('aria-pressed', String(idle.on));
  const words = idle.own ? `${idle.on ? 'On' : 'Off'} for this session` : '';
  const shown = row.nextElementSibling;
  if ((shown?.textContent ?? '') === words) return true;
  if (pressed) return false;
  shown?.remove();
  if (words) {
    const note = row.ownerDocument.createElement('div');
    note.className = 'context-idle-own';
    note.textContent = words;
    row.after(note);
  }
  return true;
}

const UNATTRIBUTED_TITLES: Readonly<Record<string, string>> = {
  Unattributed: 'Context that Claude does not assign to another message category.',
  'Unattributed context':
    'Context that Arc cannot assign to a category, such as uncounted tool results and hidden inputs.',
};

// `resized` runs after a press that can change the height.
export function drawContextDetail(
  document: Document,
  host: HTMLElement,
  value: ContextDetailView,
  resized?: () => void,
): void {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  // The bar of the whole, with a mark and a label at the limit when one is known.
  const mainBar = () => {
    const block = el('div', 'popmain');
    const track = el('div', 'popmaintrack');
    const bar = el('div', 'sbbar popmainbar');
    bar.setAttribute('aria-hidden', 'true');
    const fill = el('i', '');
    fill.style.width = `${Math.min(100, (used / capacity) * 100)}%`;
    if (used > 0) bar.append(fill);
    track.append(bar);
    block.append(track);
    if (limit === null) return block;
    block.style.setProperty('--popmainlimit', `${(limit / capacity) * 100}%`);
    const mark = el('span', 'popmainmark');
    mark.setAttribute('aria-hidden', 'true');
    track.append(mark);
    const caption = el('div', 'popmaincaption');
    const label = el('span', 'popmainlabel', `Auto-compacts at ${about}${formatTokens(limit)}`);
    label.title = `${limit.toLocaleString('en-US')} tokens`;
    label.append(el('span', 'sr-only', ` (${limit.toLocaleString('en-US')} tokens)`));
    caption.append(el('span', 'popmainpad'), label);
    block.append(caption);
    return block;
  };
  const native = value.detail && ['available', 'mismatch'].includes(value.detail.status) ? value.detail : null;
  // Last known figures keep the breakdown of the saved reply, and take the used context and the window from the record,
  // as the prompt box does.
  const measured = native && !native.lastKnown ? native : null;
  const used = measured?.used ?? value.used;
  const capacity = measured?.capacity ?? value.capacity;
  const breakdownUsed = native?.used ?? used;
  const known = value.detail?.autoCompactLimit ?? null;
  const limit = known !== null && known <= capacity ? known : null;
  const about = value.detail?.provider === 'codex' && limit !== null ? 'about ' : '';
  const caveat = native?.lastKnown
    ? 'These are the last known figures. They update with the next message.'
    : native?.basis === 'retained-estimate'
      ? 'Codex estimates this total after a compaction.'
      : '';
  const tokens = `${used.toLocaleString('en-US')} of ${capacity.toLocaleString('en-US')} tokens`;
  const head = el('div', 'chippophead popmainhead');
  const figure = el(
    'span',
    'chippopvalue',
    `${wholePercent(used / capacity)}% of ${formatTokens(capacity)} (${formatTokens(used)})`,
  );
  figure.title = `${wholePercent(used / capacity)}% of the context window used, ${tokens}${caveat && `. ${caveat}`}`;
  figure.append(el('span', 'sr-only', `, ${tokens}${caveat && `. ${caveat}`}`));
  head.append(...inlineText([el('span', 'chippoplabel', 'Context'), figure]));
  host.append(head, mainBar());
  const notes = el('ul', 'context-notes');
  if (native?.status === 'available' && breakdownUsed > 0) {
    const breakdown = el('div', 'context-breakdown');
    const columns = el('div', 'context-columns');
    columns.append(...inlineText([el('span', '', 'Used by'), el('span', '', '% of used')]));
    breakdown.append(columns);
    const list = el('ul', 'context-categories shortbars');
    list.setAttribute('role', 'list');
    const drawRow = (item: HTMLElement, row: { name: string; tokens: number }) => {
      const share = el('span', 'context-share', contextShare(row.tokens, breakdownUsed));
      share.title = `${row.tokens.toLocaleString('en-US')} tokens`;
      share.append(el('span', 'sr-only', ` of used context, ${row.tokens.toLocaleString('en-US')} tokens`));
      const label = el('span', 'context-category-label', row.name);
      const meaning = UNATTRIBUTED_TITLES[row.name];
      if (meaning) {
        label.title = meaning;
        label.append(el('span', 'sr-only', `. ${meaning}`));
      }
      item.append(...inlineText([label, share]));
      const meter = el('div', 'sbbar context-meter');
      meter.setAttribute('aria-hidden', 'true');
      const fill = el('i', '');
      fill.style.width = `${(row.tokens / breakdownUsed) * 100}%`;
      meter.append(fill);
      item.append(meter);
    };
    for (const row of [...native.categories].sort((a, b) => b.tokens - a.tokens)) {
      const item = el('li', '');
      if (row.key === 'Messages' && native.messageBreakdown) {
        item.className = 'context-disclosed';
        const disclosure = el('details', 'context-messages');
        const summary = el('summary', '');
        const parent = el('span', 'context-category-row');
        drawRow(parent, row);
        summary.append(summaryMark(document), parent);
        const children = el('div', 'context-message-children');
        children.append(el('p', 'context-included', 'Included in Messages. Shares of all used context.'));
        const childList = el('ul', 'context-categories shortbars');
        childList.setAttribute('role', 'list');
        for (const child of native.messageBreakdown
          .filter((row) => row.tokens !== 0)
          .sort((a: ContextMessage, b: ContextMessage) => b.tokens - a.tokens)) {
          const childItem = el('li', '');
          drawRow(childItem, child);
          childList.append(childItem);
        }
        children.append(childList);
        disclosure.append(summary, children);
        item.append(disclosure);
      } else drawRow(item, row);
      list.append(item);
    }
    breakdown.append(list);
    host.append(breakdown);
  } else {
    notes.append(
      el(
        'li',
        'context-note',
        value.loading
          ? 'Loading context details...'
          : native?.status === 'mismatch'
            ? 'Estimated breakdown. Categories do not cover the reported total.'
            : native?.used === 0
              ? 'Estimated breakdown. No context used.'
              : value.detail?.reason === 'pending-tools'
                ? 'Category breakdown unavailable while tool calls are pending.'
                : value.detail?.reason === 'awaiting-measurement'
                  ? 'Category breakdown unavailable until Codex measures the new input.'
                  : value.detail?.reason === 'claude-no-live-session'
                    ? 'Send a message to see the context breakdown.'
                    : 'Category breakdown unavailable.',
      ),
    );
    host.append(notes);
    if (native?.status === 'mismatch' && native.categories.length) {
      const table = el('table', 'context-table');
      const headings = el('tr', '');
      for (const name of ['Used by', '% of used']) {
        const th = el('th', '', name);
        th.scope = 'col';
        headings.append(th);
      }
      const thead = el('thead', '');
      thead.append(headings);
      table.append(thead);
      const body = el('tbody', '');
      for (const row of [...native.categories].sort((a, b) => b.tokens - a.tokens)) {
        const tr = el('tr', '');
        const name = el('th', '', row.name);
        name.scope = 'row';
        const share = el('td', '', contextShare(row.tokens, breakdownUsed));
        share.title = `${row.tokens.toLocaleString('en-US')} tokens`;
        share.append(
          el(
            'span',
            'sr-only',
            `${breakdownUsed ? ' of used context' : ''}, ${row.tokens.toLocaleString('en-US')} tokens`,
          ),
        );
        tr.append(name, share);
        body.append(tr);
      }
      table.append(body);
      host.append(table);
    }
  }
  if (native?.status === 'mismatch' && native.measurement === 'local-estimate') {
    notes.append(
      el(
        'li',
        'context-note',
        'Local text estimates exceed the latest recorded context. Arc divides text size in bytes by four to approximate tokens.',
      ),
    );
  }
  if (native?.reserve !== null && native?.reserve !== undefined) {
    const note = el('p', 'context-reserve');
    const count = el('span', '', `${formatTokens(native.reserve)} tokens reserved for compaction`);
    count.title = `${native.reserve.toLocaleString('en-US')} tokens set aside for compaction`;
    count.append(el('span', 'sr-only', ` (${native.reserve.toLocaleString('en-US')} tokens)`));
    note.append(count);
    host.append(note);
  }
  const bound = el('div', 'chippopbound chippopitemhead context-bound');
  // Claude reports its own free space. Codex and last known figures count to the limit on the bar.
  const reported = native?.remaining === null || (measured && measured.provider === 'claude');
  const remaining = reported ? (native?.remaining ?? null) : Math.max(0, (limit ?? capacity) - used);
  const remainder = el('span', 'context-remaining');
  const amount = el('span', 'chippopvalue', remaining === null ? 'Unavailable' : `${about}${formatTokens(remaining)}`);
  if (remaining !== null) {
    amount.title = `${remaining.toLocaleString('en-US')} tokens`;
    amount.append(el('span', 'sr-only', ` (${remaining.toLocaleString('en-US')} tokens)`));
  }
  remainder.append(...inlineText([el('span', 'context-remaining-label', 'Remaining'), amount]));
  if (value.compact) {
    const button = el('button', 'cpick', 'Compact');
    button.type = 'button';
    button.setAttribute('aria-label', 'Compact this session');
    button.dataset.hint = 'Compact this session to free context';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      value.run();
    });
    bound.append(button);
  }
  bound.append(remainder);
  host.append(bound);
  const { idle } = value;
  if (idle) {
    const row = el('div', 'railfiltermatch context-idle');
    const toggle = el('button', 'railfilterlabel', 'Compact when idle');
    toggle.type = 'button';
    const hint = 'Compacts just before the prompt cache expires';
    const detail =
      used < idle.minimum
        ? `Waits until this session reaches ${formatTokens(idle.minimum)} tokens.`
        : `${idle.minutes} minutes after the last reply, if you are still away.`;
    toggle.dataset.hint = hint;
    toggle.dataset.hintDetail = detail;
    toggle.dataset.hintDescription = `${hint}. ${detail}`;
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      showIdleChoice(host, idle.toggle(toggle.getAttribute('aria-pressed') !== 'true'));
      resized?.();
    });
    row.append(toggle);
    host.append(row);
    showIdleChoice(host, idle);
  }
}
