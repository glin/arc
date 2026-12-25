export interface PanelDom {
  list: HTMLElement;
}

export function panelDom(document: Document): PanelDom {
  const list = document.getElementById('list');
  if (!list) {
    throw new Error('Arc: the panel page has no #list element.');
  }
  return { list };
}

// The body's top padding holds the page parts above the panel. The panel in the editor has none.
export function panelTop(view: Window): number {
  return Number.parseFloat(view.getComputedStyle(view.document.body).paddingTop) || 0;
}

// The prompt box and the status bar, fixed at the foot of the panel.
export function panelFoot(document: Document): HTMLElement[] {
  return ['#composer', '#statusbar']
    .map((selector) => document.querySelector<HTMLElement>(selector))
    .filter((node): node is HTMLElement => !!node);
}

// The part of the window that no sticky heading, control bar or Prompt box covers.
export function uncoveredBounds(view: Window): { top: number; bottom: number } {
  const { document } = view;
  let top = panelTop(view) + 4;
  const controls = document.querySelector<HTMLElement>('.controls');
  if (controls && !controls.hidden) {
    top = Math.max(top, controls.getBoundingClientRect().bottom);
  }
  for (const heading of Array.from(document.querySelectorAll<HTMLElement>('.sessionrow'))) {
    const box = heading.getBoundingClientRect();
    if (box.bottom > top && box.top <= top + 2) {
      top = Math.max(top, box.bottom);
    }
  }
  let bottom = view.innerHeight - 4;
  for (const fixed of panelFoot(document)) {
    if (!fixed.hidden) {
      bottom = Math.min(bottom, fixed.getBoundingClientRect().top);
    }
  }
  return { top, bottom };
}

// Page-level keys leave editable controls alone, so they do not consume typed characters.
export function editableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return target.isContentEditable || tag === 'input' || tag === 'textarea' || tag === 'select';
}

// Control names are compared as data because reader-provided names can contain selector syntax.
export function found(where: ParentNode, name: string): HTMLElement | null {
  const all = where.querySelectorAll<HTMLElement>('[data-control]');
  for (const node of Array.from(all)) {
    if (node.dataset.control === name) {
      return node;
    }
  }
  return null;
}

// Adds an accessible name, control identity and optional activation handler. Native controls retain their keyboard behavior.
export function actionable<T extends HTMLElement>(
  node: T,
  label: string | null,
  id: string | null,
  onActivate?: (event: MouseEvent) => void,
): T {
  if (label) {
    node.setAttribute('aria-label', label);
  }
  if (id) {
    node.dataset.control = id;
  }
  if (onActivate) {
    node.addEventListener('click', onActivate);
  }
  return node;
}

export function element<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  className: string = '',
  text?: string | null,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined && text !== null) {
    node.textContent = text;
  }
  return node;
}

let generatedId = 0;

export function nextId(prefix: string): string {
  generatedId += 1;
  return `${prefix}${generatedId}`;
}

type FloatRect = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'>;

// How a float opens under its anchor.
export interface FloatPlacement {
  // The available bottom boundary. Without it, placement uses the viewport margin.
  bottom?: number;
  // The space between the anchor and the float.
  gap?: number;
  // Aligns the float with the anchor's left edge, or its right edge for `end`.
  align?: 'start' | 'end';
  // Opens clear of this containing box and clamps the float's left edge to the box's visible left boundary.
  around?: FloatRect | HTMLElement;
  // The `flip` mode opens above, clamped to the top margin. The `flip-or-stay` mode opens above only when it fits.
  // The `slide` mode aligns the bottom, clamped to the top margin.
  overflow?: 'flip' | 'flip-or-stay' | 'slide';
}

// The space `placeFloat` leaves between a float and its anchor, and between a float and the window's edge.
export const FLOAT_GAP = 6;
export const FLOAT_EDGE = 6;

// Returns the top position below the anchor, with the selected overflow behavior when it does not fit.
function floatTop(
  around: Pick<FloatRect, 'top' | 'bottom'>,
  height: number,
  gap: number,
  bottom: number,
  overflow: FloatPlacement['overflow'] = 'flip',
  edge = FLOAT_EDGE,
): number {
  const below = around.bottom + gap;
  if (below + height <= bottom) {
    return below;
  }
  if (overflow === 'slide') {
    return Math.max(edge, bottom - height);
  }
  const above = around.top - gap - height;
  if (overflow === 'flip-or-stay' && above < edge) {
    return below;
  }
  return Math.max(edge, above);
}

// Returns the anchor's screen box, or null for a disconnected element or one inside a hidden region.
function anchorRect(target: FloatRect | HTMLElement): FloatRect | null {
  if (!('getBoundingClientRect' in target)) {
    return target;
  }
  if (!target.isConnected || target.closest('[hidden]')) {
    return null;
  }
  return target.getBoundingClientRect();
}

// Places a fixed float beside its anchor using its rendered size. Missing or hidden anchor elements preserve its last position.
// Supplied anchor boxes remain usable independently of the DOM.
export function placeFloat(
  view: Pick<Window, 'innerWidth' | 'innerHeight'>,
  host: HTMLElement,
  target: FloatRect | HTMLElement,
  bottomLimit?: number | FloatPlacement,
  topLimit?: number,
): void {
  const rect = anchorRect(target);
  if (!rect) {
    return;
  }
  if (topLimit !== undefined && typeof bottomLimit === 'number') {
    const gap = FLOAT_GAP;
    const width = host.offsetWidth || 90;
    const availableHeight = Math.max(0, bottomLimit - topLimit);
    host.style.maxHeight = `${availableHeight}px`;
    const height = Math.min(host.offsetHeight || 26, availableHeight);
    const above = rect.top - gap - height;
    const below = rect.bottom + gap;
    const aboveFits = above >= topLimit;
    const belowFits = below + height <= bottomLimit;
    let top: number;
    if (aboveFits) {
      top = above;
    } else if (belowFits) {
      top = below;
    } else {
      const aboveRoom = rect.top - gap - topLimit;
      const belowRoom = bottomLimit - rect.bottom - gap;
      top = aboveRoom >= belowRoom ? topLimit : bottomLimit - height;
    }
    host.style.top = `${Math.max(topLimit, Math.min(top, bottomLimit - height))}px`;
    host.style.left = `${Math.max(4, Math.min(rect.left, view.innerWidth - width - 4))}px`;
    return;
  }
  if (bottomLimit !== undefined) {
    const placement = typeof bottomLimit === 'number' ? { bottom: bottomLimit } : bottomLimit;
    const edge = FLOAT_EDGE;
    const gap = placement.gap ?? FLOAT_GAP;
    const box = host.getBoundingClientRect();
    const held = placement.around ? anchorRect(placement.around) : null;
    const around = held ?? rect;
    const room = view.innerWidth - box.width - edge;
    const start = placement.align === 'end' ? rect.right - box.width : rect.left;
    const floor = held ? Math.max(edge, Math.min(held.left, room)) : edge;
    const left = Math.max(floor, Math.min(start, room));
    const bottom = placement.bottom ?? view.innerHeight - edge;
    const top = floatTop(around, box.height, gap, bottom, placement.overflow, edge);
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    return;
  }
  const width = host.offsetWidth || 90;
  const height = host.offsetHeight || 26;
  const above = rect.top > height + 4;
  const top = above ? rect.top - height - 4 : rect.bottom + 6;
  host.style.top = `${Math.max(4, Math.min(top, view.innerHeight - height - 4))}px`;
  host.style.left = `${Math.max(4, Math.min(rect.left, view.innerWidth - width - 4))}px`;
}

// The space between a float and the box it opens beside, and the least width it takes there.
const BESIDE_GAP = 8;
const BESIDE_MIN_EM = 16;

// Places a fixed float past the right edge of `beside`, level with the anchor's top, and narrows it to
// the space left there. The float moves up to stay above `bottom`.
// When that space is under `BESIDE_MIN_EM`, the float opens below the anchor, or above it when it does not
// fit below and above has room for it or more room than below.
// `fit` receives the height that the chosen place has, before the float's own height places it.
export function placeBeside(
  view: Pick<Window, 'innerWidth'>,
  host: HTMLElement,
  anchor: HTMLElement,
  beside: HTMLElement,
  bottom: number,
  fit: (height: number) => void,
): void {
  const rect = anchorRect(anchor);
  const edge = anchorRect(beside);
  if (!rect || !edge) {
    return;
  }
  const left = edge.right + BESIDE_GAP;
  const room = view.innerWidth - FLOAT_EDGE - left;
  if (room >= BESIDE_MIN_EM * Number.parseFloat(getComputedStyle(host).fontSize)) {
    if (host.getBoundingClientRect().width > room) {
      host.style.maxWidth = `${room}px`;
    }
    fit(bottom - FLOAT_EDGE);
    host.style.left = `${left}px`;
    host.style.top = `${Math.max(FLOAT_EDGE, Math.min(rect.top, bottom - host.getBoundingClientRect().height))}px`;
    return;
  }
  const below = bottom - rect.bottom - FLOAT_GAP;
  const above = rect.top - FLOAT_GAP - FLOAT_EDGE;
  const height = host.getBoundingClientRect().height;
  const under = height <= below || (height > above && below >= above);
  fit(under ? below : above);
  const box = host.getBoundingClientRect();
  host.style.left = `${Math.max(FLOAT_EDGE, Math.min(rect.left, view.innerWidth - box.width - FLOAT_EDGE))}px`;
  host.style.top = `${under ? rect.bottom + FLOAT_GAP : rect.top - FLOAT_GAP - box.height}px`;
}

const NEWLINE = String.fromCharCode(10);
const TICK = String.fromCharCode(96);
const FENCE = TICK.repeat(3);
const BLOCK_NAMES = new Set([
  'P',
  'DIV',
  'UL',
  'OL',
  'LI',
  'PRE',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'TABLE',
  'DETAILS',
  'SUMMARY',
]);

export function markdownOf(root: Node): string {
  const inlineOf = (node: Node): string => {
    if (node.nodeType === 3) {
      return (node.textContent ?? '').replace(/\s+/g, ' ');
    }
    if (!(node instanceof Element) || node.nodeName === 'BUTTON') {
      return '';
    }
    if (node.nodeName === 'BR') {
      return NEWLINE;
    }
    if (node.nodeName === 'CODE') {
      return `${TICK}${node.textContent ?? ''}${TICK}`;
    }
    let inner = '';
    for (const child of Array.from(node.childNodes)) {
      inner += inlineOf(child);
    }
    if (!inner) {
      return '';
    }
    if (node.nodeName === 'STRONG' || node.nodeName === 'B') {
      return `**${inner}**`;
    }
    if (node.nodeName === 'EM' || node.nodeName === 'I') {
      return `*${inner}*`;
    }
    return inner;
  };
  const rowCells = (row: Node): string[] =>
    Array.from(row.childNodes)
      .filter((cell): cell is Element => cell instanceof Element && (cell.nodeName === 'TD' || cell.nodeName === 'TH'))
      .map((cell) => inlineOf(cell).trim());
  const rowLine = (row: Node): string => `| ${rowCells(row).join(' | ')} |`;
  const flowOf = (container: Node, joiner: string): string => {
    const parts: string[] = [];
    let run = '';
    let items: string[] = [];
    const flushItems = () => {
      if (items.length) {
        parts.push(items.join(NEWLINE));
        items = [];
      }
    };
    const flushRun = () => {
      const text = run.trim();
      run = '';
      if (!text) {
        return;
      }
      flushItems();
      parts.push(text);
    };
    const itemLines = (item: Node, head: string): string[] => {
      const flow = flowOf(item, NEWLINE);
      if (!flow) {
        return [];
      }
      return flow.split(NEWLINE).map((line, index) => (index === 0 ? `${head}${line}` : `  ${line}`));
    };
    const blockOf = (node: Element): string => {
      const name = node.nodeName;
      if (name === 'SUMMARY') return `<summary>${inlineOf(node).trim()}</summary>`;
      if (name === 'DETAILS') return `<details>${NEWLINE}${flowOf(node, `${NEWLINE}${NEWLINE}`)}${NEWLINE}</details>`;
      if (name === 'PRE') {
        const code = (node.textContent ?? '').replace(/\s+$/, '');
        return code ? `${FENCE}${NEWLINE}${code}${NEWLINE}${FENCE}` : '';
      }
      if (name === 'UL' || name === 'OL') {
        const rows: string[] = [];
        let number = 0;
        for (const item of Array.from(node.childNodes)) {
          if (!(item instanceof Element) || item.nodeName !== 'LI') {
            continue;
          }
          const lines = itemLines(item, name === 'OL' ? `${number + 1}. ` : '- ');
          if (!lines.length) {
            continue;
          }
          number += 1;
          rows.push(...lines);
        }
        return rows.join(NEWLINE);
      }
      if (name === 'BLOCKQUOTE') {
        const inner = flowOf(node, NEWLINE);
        return inner
          ? inner
              .split(NEWLINE)
              .map((line) => (line ? `> ${line}` : '>'))
              .join(NEWLINE)
          : '';
      }
      if (name === 'TABLE') {
        const rows: Element[] = [];
        const gather = (box: Node): void => {
          for (const child of Array.from(box.childNodes)) {
            if (!(child instanceof Element)) {
              continue;
            }
            if (child.nodeName === 'TR') {
              rows.push(child);
            } else {
              gather(child);
            }
          }
        };
        gather(node);
        const lines = rows.map(rowLine);
        if (rows.length > 1) {
          lines.splice(
            1,
            0,
            `| ${rowCells(rows[0])
              .map(() => '---')
              .join(' | ')} |`,
          );
        }
        return lines.join(NEWLINE);
      }
      if (/^H[1-6]$/.test(name)) {
        const text = inlineOf(node).trim();
        return text ? `${'#'.repeat(Number(name[1]))} ${text}` : '';
      }
      if (name === 'P') {
        return inlineOf(node).trim();
      }
      return flowOf(node, `${NEWLINE}${NEWLINE}`);
    };
    for (const child of Array.from(container.childNodes)) {
      if (child instanceof Element && child.nodeName === 'LI') {
        flushRun();
        const lines = itemLines(child, '- ');
        if (lines.length) {
          items.push(lines.join(NEWLINE));
        }
      } else if (child instanceof Element && child.nodeName === 'TR') {
        flushRun();
        items.push(rowLine(child));
      } else if (child instanceof Element && BLOCK_NAMES.has(child.nodeName)) {
        flushRun();
        flushItems();
        const block = blockOf(child);
        if (block) {
          parts.push(block);
        }
      } else {
        run += inlineOf(child);
      }
    }
    flushRun();
    flushItems();
    return parts.join(joiner);
  };
  return flowOf(root, `${NEWLINE}${NEWLINE}`);
}

export interface RangeEnds {
  readonly startContainer: Node;
  readonly startOffset: number;
  readonly endContainer: Node;
  readonly endOffset: number;
  readonly commonAncestorContainer: Node;
}

export interface BoundaryPoint {
  node: Node;
  offset: number;
}

const MEDIA_NAMES = new Set(['img', 'svg', 'canvas', 'video']);

function childIndex(node: Node): number {
  let index = 0;
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) index++;
  return index;
}

// Orders two boundary points by the DOM Range rules: negative, zero, or positive.
function compareBoundaryPoints(a: Node, aOffset: number, b: Node, bOffset: number): number {
  if (a === b) return Math.sign(aOffset - bOffset);
  const pathOf = (node: Node): Node[] => {
    const path: Node[] = [];
    for (let at: Node | null = node; at; at = at.parentNode) path.unshift(at);
    return path;
  };
  const aPath = pathOf(a);
  const bPath = pathOf(b);
  let depth = 0;
  while (aPath[depth] === bPath[depth]) depth++;
  if (depth === aPath.length) return childIndex(bPath[depth]) < aOffset ? 1 : -1;
  if (depth === bPath.length) return childIndex(aPath[depth]) < bOffset ? -1 : 1;
  return childIndex(aPath[depth]) < childIndex(bPath[depth]) ? -1 : 1;
}

// Steps back in document order like TreeWalker.previousNode over elements and text under root.
function previousNodeIn(root: Node, from: Node): Node | null {
  const kept = (node: Node) => node.nodeType === 1 || node.nodeType === 3;
  let node = from;
  while (node !== root) {
    let sibling = node.previousSibling;
    while (sibling) {
      node = sibling;
      while (node.lastChild) node = node.lastChild;
      if (kept(node)) return node;
      sibling = node.previousSibling;
    }
    if (!node.parentNode) return null;
    node = node.parentNode;
    if (kept(node)) return node;
  }
  return null;
}

/**
 * Walks back from the range end to the last visible content inside the range.
 * Non-whitespace text that `shown` accepts for its trimmed slice stops the walk before its trailing whitespace.
 * An `img`, `svg`, `canvas`, or `video` that lies wholly inside the range and that `shown` accepts stops the walk after itself.
 * Returns null when the walk reaches text before the range start or runs out of nodes.
 */
export function visibleEndOf(
  range: RangeEnds,
  shown: (node: Node, from: number, to: number) => boolean,
): BoundaryPoint | null {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  let node: Node | null = endContainer;
  if (endContainer.nodeType === 1 && endOffset > 0) {
    node = endContainer.childNodes[endOffset - 1];
    while (node.lastChild) node = node.lastChild;
  }
  for (; node; node = previousNodeIn(range.commonAncestorContainer, node)) {
    let media: Node | null = node;
    while (media && !(media.nodeType === 1 && MEDIA_NAMES.has(media.nodeName.toLowerCase()))) media = media.parentNode;
    if (media?.parentNode) {
      const index = childIndex(media);
      if (
        compareBoundaryPoints(startContainer, startOffset, media.parentNode, index) <= 0 &&
        compareBoundaryPoints(endContainer, endOffset, media.parentNode, index + 1) >= 0 &&
        shown(media, 0, 0)
      ) {
        return { node: media.parentNode, offset: index + 1 };
      }
    }
    if (node.nodeType !== 3) continue;
    const from = node === startContainer ? startOffset : 0;
    const to = node === endContainer ? endOffset : node.textContent!.length;
    if (compareBoundaryPoints(node, to, startContainer, startOffset) < 0) break;
    const text = node.textContent!.slice(from, to).trimEnd();
    if (!text.trim() || !shown(node, from, from + text.length)) continue;
    return { node, offset: from + text.length };
  }
  return null;
}
