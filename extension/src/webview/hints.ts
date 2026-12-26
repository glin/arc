import { element, placeBeside, placeFloat } from './dom.ts';
import { appendNameText } from './inline-text.ts';
import { globeIcon } from './icons.ts';
import { shortUserInformation, webAddressParts } from '../domain/link-path.ts';

export interface HintEvents {
  document(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  window(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
}

export interface HintBody {
  card: HTMLElement;
  // The anchor's accessible description. An empty text links none.
  description: string;
  // The box opens past this element's right edge, level with the anchor, or below or above the anchor when
  // that space is too narrow.
  beside: HTMLElement;
}

export interface HintService {
  readonly element: HTMLElement;
  hide(node?: HTMLElement | null): boolean;
  // Marks a control as pressed, so focus that a pointer press moves to it shows no hint.
  press(target: EventTarget | null): void;
  // Whether the next Escape closes an open hint other than Stop and keeps the key.
  takesEscape(): boolean;
  // Closes the Stop hint. Comment surfaces use this to keep the Escape that closes it.
  dismissStopHint(): boolean;
  // Registers a body renderer for anchors whose data-hint-body names kind.
  // Its drawing replaces title and detail. A null result closes the hint.
  body(kind: string, draw: (anchor: HTMLElement) => HintBody | null): void;
  // Redraws the open body of this kind after its contents change without an anchor attribute change.
  redraw(kind: string): void;
  // Redraws the open hint of a link to this file after its icon changes.
  redrawFile(path: string): void;
  // Closes the open or pending hint of a file link. Every other hint stays.
  hideFile(): void;
}

export const HINT_DELAY_MS = 300;
// A figure's popover waits this long on hover, so a brief pointer pass opens nothing.
export const FIGURE_HOVER_DELAY_MS = 200;
// A hover box waits this long. The next row's box opens at once while a hover box is open.
export const HINT_BODY_DELAY_MS = 500;

export function createHints(options: {
  document: Document;
  window: Pick<Window, 'innerHeight' | 'innerWidth'>;
  events: HintEvents;
  observe(target: Node, callback: MutationCallback, init: MutationObserverInit): void;
  setDelay(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearDelay(handle: ReturnType<typeof setTimeout>): void;
  // The icon of an anchor whose data-hint-file names a file. `ask` runs when a pointer or focus reaches the anchor.
  fileIcon: { ask(path: string): void; draw(path: string): Element | null };
}): HintService {
  const popover = element(options.document, 'div', 'pop');
  popover.id = 'hintpop';
  popover.hidden = true;
  popover.setAttribute('role', 'tooltip');
  const title = element(options.document, 'div', 'hinttitle');
  const detail = element(options.document, 'div', 'hintdetail');
  detail.id = 'hintdetail';
  // Anchors use this hidden description when visible detail repeats their accessible name.
  // Without an explicit description, aria-describedby uses nonempty visible detail.
  const description = element(options.document, 'div', 'sr-only');
  description.id = 'hintdescription';
  // Body hints replace visible title and detail, and supply the accessible description. Their anchors need no data-hint.
  // The drawn body is hidden from assistive technology, because its figures carry their long detail as their names.
  const body = element(options.document, 'div', 'hintbody');
  body.hidden = true;
  body.setAttribute('aria-hidden', 'true');
  const bodies = new Map<string, (anchor: HTMLElement) => HintBody | null>();
  // The icon before a file path or a web address. The styles place it on the title's first line.
  const mark = element(options.document, 'span', 'hinticon');
  mark.setAttribute('aria-hidden', 'true');
  popover.append(title, detail, body, description, mark);
  options.document.body.appendChild(popover);

  let visibleFor: HTMLElement | null = null;
  let pendingFor: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pressedFor: HTMLElement | null = null;
  // The place of a focused session list row or link when its hint opened. A row forgets it at the first scroll after
  // that, and a link at the first scroll that finds it moved.
  let focusedPlace: { top: number; left: number } | null = null;

  const clearPending = (): void => {
    if (timer !== null) {
      options.clearDelay(timer);
    }
    timer = null;
    pendingFor = null;
  };
  const clearBody = (): void => {
    body.replaceChildren();
    body.hidden = true;
    popover.classList.remove('hintcard');
  };
  const hide = (node: HTMLElement | null = null): boolean => {
    if (node && node !== visibleFor && node !== pendingFor) {
      return false;
    }
    const hadHint = visibleFor !== null || pendingFor !== null;
    clearPending();
    visibleFor?.removeAttribute('aria-describedby');
    visibleFor?.classList.remove('detail-pinned');
    visibleFor = null;
    focusedPlace = null;
    description.textContent = '';
    clearBody();
    popover.hidden = true;
    return hadHint;
  };
  // A name title is the reader's own text, so a trailing parenthesis stays in it and a path
  // breaks between its folders.
  const writeName = (text: string): void => {
    title.textContent = '';
    appendNameText(options.document, title, text);
  };
  // The host of a web address reads in the title's ink and the other parts in a muted one. Each muted part is its own
  // span, so letters that run right to left in it cannot reorder the host.
  const writeAddress = (text: string): void => {
    const parts = webAddressParts(text);
    if (!parts) {
      writeName(text);
      return;
    }
    const after = element(options.document, 'span', 'hintrest');
    appendNameText(options.document, after, parts.after);
    title.textContent = '';
    title.append(
      element(options.document, 'span', 'hintrest', shortUserInformation(parts.before)),
      options.document.createTextNode(parts.host),
      after,
    );
  };
  const drawMark = (node: HTMLElement): void => {
    // The text keeps its place while the box stays open. An icon that arrives then takes the column of the one it
    // replaces, and a box that opened without an icon stays without one.
    const stays = visibleFor === node && !popover.hidden;
    if (stays && !popover.classList.contains('hintlink')) {
      return;
    }
    const file = node.dataset.hintFile;
    const drawn =
      node.dataset.hintKind === 'address' ? globeIcon(options.document) : file ? options.fileIcon.draw(file) : null;
    const column = stays && drawn ? getComputedStyle(popover).gridTemplateColumns.split(' ')[0] : '';
    popover.style.gridTemplateColumns = column ? `${column} minmax(0, 1fr)` : '';
    popover.classList.toggle('hintlink', !!drawn);
    mark.replaceChildren(...(drawn ? [drawn] : []));
  };
  const writeTitle = (text: string): void => {
    title.textContent = '';
    const key = /^(.*?)( \([^)]+\))$/.exec(text);
    title.appendChild(options.document.createTextNode(key?.[1] ?? text));
    if (!key) {
      return;
    }
    const part = element(options.document, 'span', 'hintkey', key[2]);
    title.appendChild(part);
  };
  // A hover box taller than its place takes lines from its name first. The styles then cut its labels, and keep its facts.
  const fitBox = (height: number): void => {
    const name = body.querySelector<HTMLElement>('.hintname');
    const over = popover.getBoundingClientRect().height - height;
    if (!name || over <= 0) {
      return;
    }
    const line = Number.parseFloat(getComputedStyle(name).lineHeight);
    const lines = Math.round(name.getBoundingClientRect().height / line) - Math.ceil(over / line);
    popover.style.setProperty('--hint-name-lines', String(Math.max(1, lines)));
    popover.style.maxHeight = `${height}px`;
  };
  const place = (node: HTMLElement, beside: HTMLElement | undefined): void => {
    const value = options.document.body.style.getPropertyValue('--statusbar-height');
    const statusHeight = Number.parseFloat(value) || 0;
    const bottom = options.window.innerHeight - statusHeight - 6;
    popover.style.maxWidth = '';
    popover.style.maxHeight = '';
    popover.style.removeProperty('--hint-name-lines');
    if (beside) {
      placeBeside(options.window, popover, node, beside, bottom, fitBox);
    } else {
      placeFloat(options.window, popover, node, bottom);
    }
  };
  const show = (node: HTMLElement): void => {
    const hint = node.dataset.hint ?? '';
    const hintDetail = node.dataset.hintDetail ?? '';
    const draw = node.dataset.hintBody ? bodies.get(node.dataset.hintBody) : undefined;
    // An anchor whose own figure popover is pinned open shows no hint over it.
    if ((!hint && !draw) || (node.classList.contains('has-detail') && node.getAttribute('aria-pressed') === 'true')) {
      hide();
      return;
    }
    const drawn = draw?.(node);
    if (draw && !drawn) {
      hide();
      return;
    }
    const hintDescription = drawn ? drawn.description : node.dataset.hintDescription;
    clearPending();
    if (visibleFor && visibleFor !== node) {
      visibleFor.removeAttribute('aria-describedby');
      visibleFor.classList.remove('detail-pinned');
      focusedPlace = null;
    }
    // Detail anchors retain their active styling while the hint is open. Other anchors keep their normal hover styling.
    if (node.classList.contains('has-detail')) {
      node.classList.add('detail-pinned');
    }
    const kind = node.dataset.hintKind;
    drawMark(node);
    popover.classList.toggle('hintprose', kind === 'name' || kind === 'address');
    if (kind === 'name') writeName(hint);
    else if (kind === 'address') writeAddress(hint);
    else writeTitle(hint);
    detail.textContent = hintDetail;
    // data-hint-lines preserves line breaks. Other detail text wraps normally.
    detail.classList.toggle('lines', node.dataset.hintLines !== undefined);
    detail.hidden = !hintDetail;
    if (drawn) {
      // A redraw on the panel clock usually repeats the same drawing, so keep the nodes in place.
      if (!body.firstElementChild?.isEqualNode(drawn.card)) {
        body.replaceChildren(drawn.card);
      }
      body.hidden = false;
      title.hidden = true;
      detail.hidden = true;
      popover.classList.add('hintcard');
    } else {
      clearBody();
      title.hidden = false;
    }
    visibleFor = node;
    // Clear the hidden description on every show so it never retains another anchor's text.
    if (description.textContent !== (hintDescription ?? '')) {
      description.textContent = hintDescription ?? '';
    }
    if (hintDescription) {
      node.setAttribute('aria-describedby', description.id);
    } else if (hintDescription === undefined && hintDetail) {
      node.setAttribute('aria-describedby', detail.id);
    } else {
      node.removeAttribute('aria-describedby');
    }
    popover.hidden = false;
    place(node, drawn?.beside);
  };
  // An open plain hint hands over to the next plain hint at once, and an open hover box to the next anchor
  // of its kind. A plain hint never opens a hover box without its delay.
  const opensAtOnce = (node: HTMLElement): boolean =>
    !popover.hidden && (!node.dataset.hintBody || node.dataset.hintBody === visibleFor?.dataset.hintBody);
  const schedule = (node: HTMLElement, immediate: boolean): void => {
    if (visibleFor === node && !popover.hidden) {
      return;
    }
    if (node.dataset.hintFile) {
      options.fileIcon.ask(node.dataset.hintFile);
    }
    // Close the previous hint during a hover box's delay. Redraws must preserve the pending pointer target.
    if (!immediate && node.dataset.hintBody) {
      hide();
    } else {
      clearPending();
    }
    if (immediate) {
      show(node);
      return;
    }
    pendingFor = node;
    const delay = node.dataset.hintBody ? HINT_BODY_DELAY_MS : HINT_DELAY_MS;
    timer = options.setDelay(() => {
      timer = null;
      pendingFor = null;
      if (node.isConnected) {
        show(node);
      }
    }, delay);
  };
  const anchor = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>('[data-hint], [data-hint-body]') : null;
  const mutation = (records: MutationRecord[]): void => {
    if (visibleFor && !visibleFor.isConnected) {
      hide();
      return;
    }
    if (pendingFor && !pendingFor.isConnected) {
      hide();
      return;
    }
    if (!visibleFor || popover.hidden) {
      return;
    }
    for (const record of records) {
      if (record.type === 'attributes' && record.target === visibleFor) {
        show(visibleFor);
        return;
      }
    }
  };

  options.events.document('pointerover', (event) => {
    if (!(event instanceof PointerEvent)) {
      return;
    }
    const node = anchor(event.target);
    if (!node || (event.relatedTarget instanceof Node && node.contains(event.relatedTarget))) {
      return;
    }
    schedule(node, opensAtOnce(node));
  });
  options.events.document('pointerout', (event) => {
    if (!(event instanceof PointerEvent)) {
      return;
    }
    const node = anchor(event.target);
    if (!node || (event.relatedTarget instanceof Node && node.contains(event.relatedTarget))) {
      return;
    }
    const next = anchor(event.relatedTarget);
    if (next) {
      schedule(next, opensAtOnce(next));
      return;
    }
    hide(node);
  });
  options.events.document('focusin', (event) => {
    const node = anchor(event.target);
    if (node && node !== pressedFor) {
      schedule(node, true);
      // Session list rows draw a body, and focus scrolls them or a link into view. A button's plain hint can stand on a
      // sticky control, whose top no scroll changes.
      const scrolls = node.dataset.hintBody !== undefined || node.tagName === 'A';
      focusedPlace = visibleFor === node && scrolls ? node.getBoundingClientRect() : null;
    }
  });
  options.events.document('focusout', (event) => {
    if (!(event instanceof FocusEvent)) {
      return;
    }
    const node = anchor(event.target);
    if (!node || (event.relatedTarget instanceof Node && node.contains(event.relatedTarget))) {
      return;
    }
    hide(node);
  });
  const press = (target: EventTarget | null): void => {
    const node = anchor(target);
    if (!node) {
      return;
    }
    pressedFor = node;
    hide(node);
    options.setDelay(() => {
      if (pressedFor === node) {
        pressedFor = null;
      }
    }, 0);
  };
  options.events.document('pointerdown', (event) => {
    press(event.target);
  });
  options.events.document('pointerup', () => {
    pressedFor = null;
  });
  options.events.document('pointercancel', () => {
    pressedFor = null;
  });
  // Outside a comment surface, the Escape that closes the Stop hint still reaches the Stop action.
  const takesEscape = (): boolean => !popover.hidden && !!visibleFor && visibleFor.dataset.control !== 'stop';
  options.events.document('keydown', (event) => {
    if (!(event instanceof KeyboardEvent) || event.key !== 'Escape' || popover.hidden || !visibleFor) {
      return;
    }
    if (takesEscape()) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
    hide();
  });
  options.events.window('resize', () => {
    hide();
  });
  // Hide hints when their containing scroller moves. Capture receives scroll events because they do not bubble.
  // Focus scrolls a session list row or a link into view before its hint opens, and those scroll events arrive after
  // it. The hint stays through them while the anchor has not moved. A link in a table can take two, one for each
  // scroller.
  options.events.document(
    'scroll',
    (event) => {
      const anchorNode = visibleFor ?? pendingFor;
      if (anchorNode && event.target instanceof Node && event.target.contains(anchorNode)) {
        const box = focusedPlace && anchorNode.getBoundingClientRect();
        if (!box || box.top !== focusedPlace?.top || box.left !== focusedPlace.left) {
          hide();
        } else if (anchorNode.dataset.hintBody !== undefined) {
          focusedPlace = null;
        }
      }
    },
    { capture: true },
  );
  options.observe(options.document.body, mutation, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'data-hint',
      'data-hint-detail',
      'data-hint-kind',
      'data-hint-file',
      'data-hint-lines',
      'data-hint-description',
      'data-hint-body',
    ],
  });
  return {
    element: popover,
    hide,
    press,
    takesEscape,
    dismissStopHint: () => visibleFor?.dataset.control === 'stop' && hide(),
    body(kind, draw) {
      bodies.set(kind, draw);
    },
    redraw(kind) {
      if (visibleFor && !popover.hidden && visibleFor.dataset.hintBody === kind) {
        show(visibleFor);
      }
    },
    redrawFile(path) {
      if (visibleFor && !popover.hidden && visibleFor.dataset.hintFile === path) {
        show(visibleFor);
      }
    },
    hideFile() {
      const node = visibleFor ?? pendingFor;
      if (node?.dataset.hintFile) {
        hide(node);
      }
    },
  };
}
