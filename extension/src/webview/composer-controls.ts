import { createStatDetailRenderer, type StatDetailRenderer, type StatDetailList } from './stat-detail.ts';
import type { ContextDetailView } from './context-detail.ts';
import { contextUnavailableReason, type ContextDetail } from '../domain/context-detail.ts';
import { placeFloat } from './dom.ts';
import { ChoicePicker, initializeChoicePickers } from './choice-picker.ts';
import { ModelPicker } from './model-picker.ts';
import { createModelMenuPicks } from './model-menu-picks.ts';
import { h, render, type ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { UsageBar } from '../view/usage.ts';
import { CONTEXT_CLASSES } from '../view/card-presentation.ts';
import type { ComposerView, Menu, ModelMenuControl, PanelToHost } from './protocol.ts';
import { found } from './dom.ts';
import { WarningSign } from './stat-chip.ts';
import { inlineText } from './inline-text.ts';
import { FIGURE_HOVER_DELAY_MS } from './hints.ts';
import { chevronIcon, menuCaretIcon } from './icons.ts';

const CHOSEN = '\u2713';

interface ControlsOptions {
  document: Document;
  selectionWithin?(node: HTMLElement): boolean;
  contextDetails?: StatDetailRenderer;
  contextList?(): StatDetailList;
  releaseContext?(): void;
  // The Remote Control item's popover. The renderer supplies these.
  remoteDetails?: StatDetailRenderer;
  remoteList?(view: ComposerView): StatDetailList;
  mount: HTMLElement;
  composer: HTMLElement;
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
  sendToHost(message: PanelToHost): void;
  action(view: ComposerView, current?: HTMLElement): HTMLElement;
  afterDraw(): void;
  announce(words: string): void;
}

export interface ComposerControlsRenderer {
  receiveContext(detail: ContextDetail): void;
  statusBar: HTMLElement;
  usagePopover: HTMLElement;
  pickPopover: HTMLElement;
  update(bar: UsageBar | null, view: ComposerView | null, menus: Record<string, Menu>): void;
  openPick(control: string): void;
  place(): void;
  contains(node: Node): boolean;
  setHidden(hidden: boolean): void;
  ownsPickerFocus(node: Node): boolean;
}

function UsageBriefView(props: { brief: UsageBar['briefs'][number] }): ComponentChildren {
  return h('span', { class: 'sbagent' }, [
    h('span', { class: 'sbwho' }, props.brief.label),
    ...props.brief.figures.flatMap((figure, index) => [
      index ? h('span', { class: 'sbsep' }, '\u00B7') : null,
      h('span', { class: `sbpct${figure.level ? ` ${CONTEXT_CLASSES[figure.level]}` : ''}` }, `${figure.percent}%`),
      h('span', { class: 'sbunit' }, figure.unit),
    ]),
  ]);
}

export function UsageOpenView(props: { bar: UsageBar; sendToHost(message: PanelToHost): void }): ComponentChildren {
  return h('div', { class: 'sbopen' }, [
    ...props.bar.groups.map((group) =>
      h(
        'div',
        {
          class: 'sbgroup',
          key: group.agent,
          role: 'group',
          'aria-label': [group.label, group.exact].filter(Boolean).join(', '),
        },
        [
          h(
            'div',
            { class: 'sbhead' },
            inlineText([
              h('span', {}, group.label),
              group.plan ? h('span', { class: 'sbplan' }, group.plan) : null,
              group.age ? h('span', { class: 'sbage', title: group.exact }, group.age) : null,
            ]),
          ),
          group.status ? h('div', { class: 'sbstatus' }, [h(WarningSign, {}), group.status]) : null,
          !group.lines.length && !group.status ? h('div', { class: 'sbnone' }, 'No usage reading') : null,
          group.lines.length
            ? h(
                'div',
                { class: 'sbrows' },
                group.lines.map((line) => {
                  const band = line.level ? CONTEXT_CLASSES[line.level] : '';
                  return h(
                    'div',
                    {
                      class: `sbline${line.key.endsWith(':spend') ? ' is-cap' : ''}`,
                      key: line.key,
                      title: line.name,
                    },
                    [
                      h('span', { class: 'sblabel' }, line.label),
                      ' ',
                      h(
                        'span',
                        { class: `sbbar${band ? ` ${band}` : ''}`, 'aria-hidden': 'true' },
                        h('i', { style: { width: `${line.fill}%` } }),
                      ),
                      h('span', { class: `sbpct${band ? ` ${band}` : ''}` }, `${line.percent}%`),
                      ' ',
                      h('span', { class: 'sbreset', title: line.resets ? line.resetsExact : undefined }, line.resets),
                      line.detail ? [' ', h('span', { class: 'sbdetail' }, line.detail)] : null,
                    ],
                  );
                }),
              )
            : null,
        ],
      ),
    ),
    props.bar.refresh?.busy
      ? h(
          'span',
          {
            class: 'sbread',
            key: 'reading',
            role: 'status',
            'aria-label': [props.bar.read, props.bar.refresh.name].filter(Boolean).join('. '),
          },
          props.bar.read,
        )
      : h(
          'button',
          {
            class: 'sbread',
            key: 'read',
            type: 'button',
            'aria-label': [props.bar.read, props.bar.refresh?.name].filter(Boolean).join('. '),
            'data-control': 'usage:read',
            onClick() {
              props.sendToHost({ type: 'refreshUsage', agent: null, force: true });
            },
          },
          props.bar.read,
        ),
  ]);
}

function PickRow(props: {
  item: Menu['items'][number];
  menu: Menu;
  allStatus: boolean;
  close(): void;
  redraw(): void;
  composer: HTMLElement;
  popover: HTMLElement;
  sendToHost(message: PanelToHost): void;
}): ComponentChildren {
  const { item, menu } = props;
  const kind = item.kind as string;
  const status = kind === 'status';
  const toggle = kind === 'toggle';
  const action = kind === 'action';
  const role = status
    ? props.allStatus
      ? 'listitem'
      : undefined
    : action
      ? 'menuitem'
      : toggle
        ? 'menuitemcheckbox'
        : 'menuitemradio';
  const attributes = {
    class: `pickrow${status ? ' status' : ''}${item.caution ? ' caution' : ''}`,
    role,
    'aria-label': item.name,
    'aria-checked': action || status ? undefined : String(item.checked),
    'data-control': status ? undefined : `${menu.control}:${item.value}`,
  };
  const children = [
    h('span', { class: 'picktick' }, !action && !status && item.checked ? CHOSEN : ''),
    h('span', { class: 'pickbody' }, [
      h('span', { class: 'pickname' }, item.label),
      item.description ? h('span', { class: 'pickwhy' }, item.description) : null,
    ]),
  ];
  if (status) {
    return h('div', attributes, children);
  }
  return h(
    'button',
    {
      ...attributes,
      type: 'button',
      onClick() {
        if (!toggle) {
          props.close();
        }
        props.sendToHost({
          type: 'pick',
          control: menu.control,
          agent: menu.agent,
          session: menu.session ?? '',
          model: menu.model ?? '',
          value: item.value,
        });
        props.redraw();
        setTimeout(() => {
          const back = toggle
            ? found(props.popover, `${menu.control}:${item.value}`)
            : found(props.composer, menu.control);
          back?.focus();
        }, 0);
      },
    },
    children,
  );
}

// A phone outline, the device a Remote Control session is driven from. Hidden from the accessible name.
function RemoteGlyph(): ComponentChildren {
  return h('svg', { class: 'cremoteglyph', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, [
    h('rect', { x: '4.75', y: '1.75', width: '6.5', height: '12.5', rx: '1.6' }),
    h('path', { d: 'M7.1 12.2h1.8' }),
  ]);
}

// The laid-out boxes of the controls row. The extras holder has no box of its own, so its children
// stand in for it, and a box with no width or height is not laid out.
function rowBoxes(row: HTMLElement): DOMRect[] {
  return [...row.children]
    .flatMap((child) => (getComputedStyle(child).display === 'contents' ? [...child.children] : [child]))
    .map((child) => child.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0);
}

// The row wraps when a box starts at or below the bottom of another. Send is taller than the picks
// and centred, so comparing tops alone would read a one-line row as wrapped.
export function rowWraps(boxes: readonly DOMRect[]): boolean {
  if (boxes.length < 2) return false;
  return Math.max(...boxes.map((box) => box.top)) >= Math.min(...boxes.map((box) => box.bottom));
}

// Show the Remote Control words when the row fits on one line with them, and the glyph alone
// otherwise. Measuring with the words shown every time keeps the rule free of hysteresis.
function fitRemote(row: HTMLElement | null, remote: HTMLElement | null): void {
  if (!row || !remote || !row.contains(remote)) return;
  remote.classList.remove('is-glyph');
  if (rowWraps(rowBoxes(row))) remote.classList.add('is-glyph');
}

function ControlsView(props: {
  bar: UsageBar | null;
  view: ComposerView | null;
  menus: Record<string, Menu>;
  openPick: string | null;
  usagePinned: boolean;
  usageHovered: boolean;
  options: ControlsOptions;
  statusBar: HTMLElement;
  usagePopover: HTMLElement;
  pickPopover: HTMLElement;
  setOpenPick(value: string | null): void;
  setUsagePinned(value: boolean): void;
  setUsageHovered(value: boolean): void;
  // Holds a press in the Model menu until the host answers it, and returns its number.
  holdPick(control: string, value: string): number;
  // Whether an earlier press of this session has no answer yet.
  picksWait(): boolean;
  redraw(): void;
}): ComponentChildren {
  const shown = props.usagePinned || props.usageHovered;
  const extras = useRef<HTMLSpanElement>(null);
  const contextOwner = useRef<{
    session: string;
    kind: string;
    node: HTMLButtonElement | HTMLSpanElement;
  } | null>(null);
  const actionOwner = useRef<{ session: string; kind: string; node: HTMLElement } | null>(null);
  const sendOver = useRef<HTMLSpanElement | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const remote = useRef<HTMLButtonElement>(null);
  const rowWatch = useRef<{ observer: ResizeObserver; row: HTMLElement | null; frame: number } | null>(null);
  useLayoutEffect(
    () => () => {
      rowWatch.current?.observer.disconnect();
      if (rowWatch.current?.frame) props.options.document.defaultView?.cancelAnimationFrame(rowWatch.current.frame);
    },
    [],
  );
  useLayoutEffect(() => {
    // The session list sash resizes the prompt box without a window resize, so the row is observed.
    // The fit waits for the next frame: a class change inside the callback would resize the observed
    // row during delivery, which the browser reports as a loop error.
    const host = props.options.document.defaultView;
    if (!rowWatch.current && host?.ResizeObserver) {
      const watch: { observer: ResizeObserver; row: HTMLElement | null; frame: number } = {
        observer: new host.ResizeObserver(() => {
          if (watch.frame) return;
          watch.frame = host.requestAnimationFrame(() => {
            watch.frame = 0;
            fitRemote(row.current, remote.current);
          });
        }),
        row: null,
        frame: 0,
      };
      rowWatch.current = watch;
    }
    const watch = rowWatch.current;
    const next = remote.current ? row.current : null;
    if (watch && watch.row !== next) {
      if (watch.row) watch.observer.unobserve(watch.row);
      if (next) watch.observer.observe(next);
      watch.row = next;
    }
    if (remote.current && props.view?.remoteControl) {
      props.options.remoteDetails?.mount(remote.current, true, true);
      props.options.remoteDetails?.update(remote.current, '', props.options.remoteList?.(props.view) ?? null);
    }
  });
  useLayoutEffect(() => {
    const slot = extras.current;
    if (!slot || !props.view) {
      if (contextOwner.current) props.options.releaseContext?.();
      contextOwner.current = null;
      actionOwner.current = null;
      sendOver.current = null;
      props.options.afterDraw();
      return;
    }

    const view = props.view;
    let context: HTMLButtonElement | HTMLSpanElement | null = null;
    if (view.context) {
      const kind = 'button';
      const held = contextOwner.current;
      if (held && held.session === view.sessionId && held.kind === kind && held.node.parentNode === slot) {
        context = held.node;
      } else {
        const node = props.options.document.createElement(kind);
        const bar = props.options.document.createElement('span');
        bar.className = 'cctxbar';
        bar.setAttribute('aria-hidden', 'true');
        const fill = props.options.document.createElement('i');
        bar.appendChild(fill);
        const percent = props.options.document.createElement('span');
        percent.className = 'cctxpct';
        node.append(bar, percent);
        if (held) props.options.releaseContext?.();
        held?.node.remove();
        context = node;
        contextOwner.current = { session: view.sessionId, kind, node };
      }
      props.options.contextDetails?.mount(context, true);
      props.options.contextDetails?.update(context, '', props.options.contextList ?? null);
      context.setAttribute('aria-haspopup', 'dialog');
      context.setAttribute('aria-controls', 'composer-context-detail');
      if (!context.hasAttribute('aria-expanded')) context.setAttribute('aria-expanded', 'false');
      context.className = `cctx${view.context.level ? ` ${CONTEXT_CLASSES[view.context.level]}` : ''}`;
      context.dataset.hint = '';
      context.removeAttribute('title');
      context.setAttribute('aria-label', view.context.name);
      const fill = context.querySelector<HTMLElement>('.cctxbar i');
      const percent = context.querySelector<HTMLElement>('.cctxpct');
      if (fill) {
        fill.style.width = `${view.context.fill}%`;
      }
      const percentText = `${view.context.percent}%`;
      if (percent && percent.textContent !== percentText) {
        percent.textContent = percentText;
      }
      context.dataset.control = 'context';
    } else {
      props.options.releaseContext?.();
      contextOwner.current?.node.remove();
      contextOwner.current = null;
    }

    const heldAction = actionOwner.current;
    const actionKind = view.box.actionKind;
    const sameAction =
      heldAction?.session === view.sessionId && heldAction.kind === actionKind && heldAction.node.parentNode === slot;
    const action = props.options.action(view, sameAction ? heldAction.node : undefined);
    if (!sameAction) {
      if (heldAction?.node.parentNode === slot) {
        heldAction.node.replaceWith(action);
      }
      actionOwner.current = { session: view.sessionId, kind: actionKind, node: action };
    }

    const showSendOver = view.sendOverAsk && !('disabled' in action && action.disabled);
    let over: HTMLSpanElement | null = null;
    if (showSendOver) {
      over = sendOver.current;
      if (!over || over.parentNode !== slot) {
        over = props.options.document.createElement('span');
        over.className = 'csendover';
        sendOver.current = over;
      }
      over.textContent = view.sendOverAsk;
    } else {
      sendOver.current?.remove();
      sendOver.current = null;
    }

    const ordered = [context, over, action].filter((node): node is HTMLElement => node !== null);
    let cursor = slot.firstChild;
    for (const node of ordered) {
      if (node === cursor) {
        cursor = cursor.nextSibling;
      } else {
        slot.insertBefore(node, cursor);
      }
    }
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    fitRemote(row.current, remote.current);
    props.options.afterDraw();
  });
  const menu = props.openPick === 'mcp' ? (props.menus.mcp ?? null) : null;
  const allStatus = !!menu && menu.items.length > 0 && menu.items.every((item) => item.kind === 'status');
  useLayoutEffect(() => {
    render(
      props.bar
        ? h(
            'button',
            {
              class: 'sbrow',
              type: 'button',
              'aria-label': props.bar.name,
              'data-control': 'usage',
              'aria-expanded': String(shown),
              'aria-controls': 'usagepop',
              onPointerEnter() {
                props.setUsageHovered(true);
              },
              onPointerLeave() {
                props.setUsageHovered(false);
              },
              onFocus() {
                props.setUsageHovered(true);
              },
              onBlur(event: FocusEvent) {
                if (!props.usagePopover.contains(event.relatedTarget as Node | null)) {
                  props.setUsageHovered(false);
                }
              },
              onClick() {
                props.setUsagePinned(!props.usagePinned);
              },
            },
            [
              ...props.bar.briefs.map((brief) => h(UsageBriefView, { key: brief.agent, brief })),
              !props.bar.briefs.length ? h('span', { class: 'sbagent' }, 'Account usage') : null,
              props.bar.age ? h('span', { class: 'sbage' }, props.bar.age) : null,
              h('span', { class: 'sbtwist' }, chevronIcon(shown ? 'down' : 'up')),
            ],
          )
        : null,
      props.statusBar,
    );
    props.statusBar.hidden = !props.bar;
    render(
      props.bar && shown ? h(UsageOpenView, { bar: props.bar, sendToHost: props.options.sendToHost }) : null,
      props.usagePopover,
    );
    props.usagePopover.hidden = !props.bar || !shown;
    if (props.bar) {
      props.usagePopover.setAttribute('aria-label', props.bar.name.replace(/\. Press to show every limit\.$/, ''));
    }
    render(
      menu
        ? h('div', { class: 'pickmenu' }, [
            h('div', { class: 'pickhead' }, menu.head),
            menu.empty ? h('div', { class: 'pickempty' }, menu.empty) : null,
            ...menu.items.map((item) =>
              h(PickRow, {
                key: item.value,
                item,
                menu,
                allStatus,
                composer: props.options.composer,
                popover: props.pickPopover,
                sendToHost: props.options.sendToHost,
                close: () => props.setOpenPick(null),
                redraw: props.redraw,
              }),
            ),
          ])
        : null,
      props.pickPopover,
    );
    props.pickPopover.hidden = !menu;
    if (menu) {
      props.pickPopover.setAttribute('role', allStatus ? 'list' : 'menu');
      props.pickPopover.setAttribute('aria-label', menu.head);
    }
    props.options.afterDraw();
  });
  if (!props.view) {
    return null;
  }
  const openControl = (control: string) =>
    props.options.sendToHost({ type: 'openControl', control, session: props.view!.sessionId });
  const choose = (menu: Menu, value: string, press?: number) =>
    props.options.sendToHost({
      type: 'pick',
      control: menu.control,
      agent: menu.agent,
      session: menu.session ?? '',
      model: menu.model ?? '',
      value,
      ...(press !== undefined && { press }),
    });
  return h('div', { class: 'cpicks', ref: row }, [
    ...props.view.picks.map((pick) => {
      if (pick.control === 'model')
        return h(ModelPicker, {
          key: pick.control,
          pick,
          models: props.menus.model,
          efforts: props.menus.effort,
          speeds: props.menus.speed,
          open: props.openPick === 'model',
          setOpen(open) {
            props.setOpenPick(open ? 'model' : null);
            if (open) openControl('model');
          },
          choose(menu, item) {
            // The chosen speed can be the one that the agent's settings name, so a press on it still selects it.
            // While an earlier press waits, a press on the checked choice takes that press back.
            if (item.checked && menu.control !== 'speed' && !props.picksWait()) return;
            choose(menu, item.value, props.holdPick(menu.control, item.value));
            props.redraw();
          },
        });
      return pick.control !== 'mcp'
        ? h(ChoicePicker, {
            key: pick.control,
            id: `composer-${pick.control}`,
            owner: `${props.view!.sessionId}:${props.menus[pick.control]?.agent ?? ''}:${props.menus[pick.control]?.model ?? ''}:${props.menus[pick.control]?.revision ?? 0}`,
            control: pick.control,
            label: pick.label,
            name: pick.name,
            detail: pick.detail,
            hint: pick.hint,
            hintDetail: pick.hintDetail,
            className: `cpick${pick.caution ? ' caution' : ''}${pick.starting ? ' starting' : ''}`,
            options: props.menus[pick.control]?.items.filter((item) => item.kind === 'radio') ?? [],
            selected: props.menus[pick.control]?.items.find((item) => item.checked)?.value ?? null,
            // Its button shows only the current value. The Agent control of a draft names itself in its hover.
            head: pick.control === 'askmode' ? props.menus[pick.control]?.head : undefined,
            disabled: pick.disabled,
            open: props.openPick === pick.control,
            setOpen(open: boolean) {
              props.setOpenPick(open ? pick.control : null);
              if (open) openControl(pick.control);
            },
            commit(value: string) {
              const menu = props.menus[pick.control];
              if (!menu || menu.items.find((item) => item.value === value)?.checked) return;
              choose(menu, value);
            },
          })
        : h(
            'button',
            {
              class: `cpick${pick.caution ? ' caution' : ''}`,
              type: 'button',
              key: pick.control,
              'data-hint': pick.detail,
              disabled: pick.disabled,
              'aria-label': pick.name,
              'data-control': pick.control,
              'aria-haspopup': pick.disabled ? undefined : 'menu',
              'aria-expanded': pick.disabled ? undefined : String(props.openPick === pick.control),
              'aria-controls': pick.disabled ? undefined : 'pickpop',
              onClick() {
                if (pick.disabled) {
                  return;
                }
                const opening = props.openPick !== pick.control;
                props.setOpenPick(opening ? pick.control : null);
                if (opening) {
                  openControl(pick.control);
                  (
                    props.pickPopover.querySelector<HTMLElement>('button.pickrow:not([disabled])') ?? props.pickPopover
                  ).focus();
                }
              },
              onKeyDown(event: KeyboardEvent) {
                if (pick.disabled || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                props.setOpenPick(pick.control);
                openControl(pick.control);
                const rows = [...props.pickPopover.querySelectorAll<HTMLElement>('button.pickrow:not([disabled])')];
                (event.key === 'ArrowUp' ? rows.at(-1) : rows[0])?.focus();
                if (!rows.length) props.pickPopover.focus();
              },
            },
            [pick.label, pick.disabled ? null : h('span', { class: 'cchev' }, menuCaretIcon())],
          );
    }),
    // Not a pick: it has no menu, and a press opens its popover through the stat-detail renderer.
    // The stable key keeps one element while connected, so the popover's mount survives redraws.
    props.view.remoteControl
      ? h(
          'button',
          {
            key: 'remote-control',
            ref: remote,
            id: 'composer-remote',
            class: 'cpick cremote',
            type: 'button',
            'data-control': 'remote-control',
            'aria-haspopup': 'dialog',
            'aria-controls': 'composer-remote-detail',
            'aria-expanded': 'false',
            'aria-label': props.view.remoteControl.name,
            'data-hint': props.view.remoteControl.hint,
            'data-hint-detail': props.view.remoteControl.hintDetail,
          },
          [h(RemoteGlyph, {}), h('span', { class: 'cremotelabel' }, props.view.remoteControl.label)],
        )
      : null,
    h('span', { style: { display: 'contents' }, ref: extras }),
  ]);
}

// Whether a node is in a menu that a prompt box control draws outside the prompt box.
const inPicker = (node: unknown): boolean => node instanceof Element && !!node.closest('.choicepop, .modelpop');

export function createComposerControlsRenderer(options: ControlsOptions): ComposerControlsRenderer {
  initializeChoicePickers(options.document);
  const statusBar = options.document.createElement('div');
  statusBar.id = 'statusbar';
  statusBar.hidden = true;
  const usagePopover = options.document.createElement('div');
  usagePopover.id = 'usagepop';
  usagePopover.className = 'pop';
  usagePopover.hidden = true;
  usagePopover.setAttribute('role', 'group');
  usagePopover.tabIndex = -1;
  const pickPopover = options.document.createElement('div');
  pickPopover.id = 'pickpop';
  pickPopover.className = 'pop';
  pickPopover.hidden = true;
  pickPopover.tabIndex = -1;
  let bar: UsageBar | null = null;
  let announcedAttempt = 0;
  let receivedUsage = false;
  let view: ComposerView | null = null;
  let contextDetail: ContextDetail | null = null;
  // The detail the open popover draws. It survives a context refresh until a new reply replaces it, and a
  // transient pending reply never replaces a measured breakdown, so the popover does not collapse and regrow.
  let contextShown: ContextDetail | null = null;
  let contextRequest = 0;
  let contextOpen = false;
  let contextLoading = false;
  let contextAnchor: HTMLElement | null = null;
  let contextCleanup: (() => void) | null = null;
  const contextDetails = createStatDetailRenderer({
    document: options.document,
    id: 'composer-context-detail',
    events: options.events,
    actionAnchor: true,
    hoverOpenDelayMs: FIGURE_HOVER_DELAY_MS,
    selectionWithin: options.selectionWithin,
    placeFloat(pop, anchor, bottom) {
      placeFloat(options.document.defaultView!, pop, anchor, bottom, 6);
    },
    onOpen(anchor) {
      contextAnchor = anchor;
      if (contextOpen || !view?.context) return;
      contextOpen = true;
      if (contextDetail && ['available', 'mismatch'].includes(contextDetail.status)) {
        contextShown = contextDetail;
        return;
      }
      contextLoading = true;
      options.sendToHost({
        type: 'contextDetail',
        session: view.sessionId,
        request: ++contextRequest,
        generation: view.context.generation,
      });
    },
    onClose() {
      contextOpen = false;
      contextLoading = false;
      contextShown = null;
    },
  });
  // The reader's last Compact when idle press, until the host answers it. States that the host sent before it saw the
  // press still hold the older choice, and must not move the button back.
  let idlePress: { session: string; press: number; on: boolean } | null = null;
  const idleChoice = (): ContextDetailView['idle'] => {
    const idle = view?.context?.idle;
    if (!view || !idle) return undefined;
    const session = view.sessionId;
    const { minutes, minimum } = idle;
    if (idlePress?.session === session && (idle.press ?? 0) >= idlePress.press) idlePress = null;
    // The host saves a press as the session's own choice only when it differs from the VS Code setting.
    const pressed = (on: boolean) => ({ on, own: on !== view?.context?.idle?.setting });
    return {
      ...(idlePress?.session === session ? pressed(idlePress.on) : { on: idle.on, own: idle.own }),
      minutes,
      minimum,
      toggle(on: boolean) {
        // A clock keeps the presses of two panels in order.
        const press = Math.max(Date.now(), (idlePress?.press ?? 0) + 1);
        idlePress = { session, press, on };
        options.sendToHost({ type: 'compactWhenIdle', session, on, press });
        return pressed(on);
      },
      // The popover redraws when the text of its list changes. The choice changes the button without a redraw.
      toJSON: () => ({ minutes, minimum }),
    } as ContextDetailView['idle'];
  };
  const modelMenuPicks = createModelMenuPicks();
  const contextList = (): StatDetailList => ({
    actions: true,
    entries: [],
    context: {
      used: view?.context?.used ?? 0,
      capacity: view?.context?.capacity ?? 1,
      detail: contextShown,
      loading: contextLoading && !contextShown,
      compact: !!view?.context?.compact,
      run() {
        if (!view) return;
        const session = view.sessionId;
        contextDetail = null;
        contextShown = null;
        contextDetails.dismiss();
        options.sendToHost({ type: 'compact', session });
      },
      idle: idleChoice(),
    },
  });
  options.contextDetails = {
    ...contextDetails,
    mount(node, ownStop) {
      if (contextAnchor !== node) {
        contextCleanup?.();
        contextAnchor = node;
        contextCleanup = contextDetails.mount(node, ownStop);
      }
      return contextCleanup!;
    },
  };
  options.contextList = contextList;
  // The Remote Control popover. Its list is complete from the view, so opening it asks the host nothing.
  const remoteDetails = createStatDetailRenderer({
    document: options.document,
    id: 'composer-remote-detail',
    events: options.events,
    actionAnchor: true,
    selectionWithin: options.selectionWithin,
    placeFloat(pop, anchor, bottom) {
      placeFloat(options.document.defaultView!, pop, anchor, bottom, 6);
    },
  });
  let remoteAnchor: HTMLElement | null = null;
  options.remoteDetails = {
    ...remoteDetails,
    mount(node, ownStop, pressOnly) {
      remoteAnchor = node;
      return remoteDetails.mount(node, ownStop, pressOnly);
    },
  };
  // The session link as a press that the host opens in a browser, then how to turn the connection off.
  options.remoteList = (current) => {
    const link = current.remoteControl?.link ?? null;
    return {
      actions: true,
      lead: link
        ? [
            {
              text: link.url,
              action: {
                name: link.name,
                hint: link.hint,
                run() {
                  options.sendToHost({ type: 'openLink', href: link.url, beside: false });
                },
              },
            },
          ]
        : undefined,
      entries: [],
      footer: current.remoteControl ? [current.remoteControl.off] : [],
    };
  };
  options.releaseContext = () => {
    contextCleanup?.();
    contextCleanup = null;
    contextAnchor = null;
    contextDetail = null;
    contextShown = null;
    contextRequest++;
  };
  let menus: Record<string, Menu> = {};
  let openPick: string | null = null;
  let hidden = false;
  let usagePinned = false;
  let usageHovered = false;
  const draftSetupSaid = new Map<string, string>();
  let menuSearch = { text: '', at: 0 };
  const setOpenPick = (value: string | null) => {
    if (hidden && value) return;
    if (value === 'mcp' && openPick !== 'mcp') menuSearch = { text: '', at: 0 };
    openPick = value;
  };
  const menuRows = () => [...pickPopover.querySelectorAll<HTMLButtonElement>('button.pickrow:not([disabled])')];
  const menuStop = (node: HTMLElement | null) => {
    for (const row of menuRows()) row.tabIndex = row === node ? 0 : -1;
  };

  const place = () => {
    if (contextOpen && contextAnchor && !contextDetails.element.hidden)
      placeFloat(window, contextDetails.element, contextAnchor, window.innerHeight - 6, 6);
    if (remoteAnchor?.isConnected && !remoteDetails.element.hidden)
      placeFloat(window, remoteDetails.element, remoteAnchor, window.innerHeight - 6, 6);
    if (pickPopover.hidden || !openPick || options.composer.hidden) {
      return;
    }
    const anchor = found(options.composer, openPick) ?? options.composer;
    const at = anchor.getBoundingClientRect();
    const box = pickPopover.getBoundingClientRect();
    const room = at.top - 6;
    const above = at.top - box.height - 4;
    const below = at.bottom + 4;
    const floor = Math.max(6, window.innerHeight - box.height - 6);
    pickPopover.style.top = `${Math.max(6, Math.min(room >= box.height ? above : below, floor))}px`;
    pickPopover.style.left = `${Math.max(6, Math.min(at.left, window.innerWidth - box.width - 6))}px`;
  };
  const draw = () => {
    const active = options.document.activeElement as HTMLElement | null;
    const menuHadFocus = !!active && pickPopover.contains(active);
    const held =
      active &&
      (options.mount.contains(active) ||
        statusBar.contains(active) ||
        usagePopover.contains(active) ||
        pickPopover.contains(active))
        ? (active.dataset.control ?? null)
        : null;
    render(
      h(ControlsView, {
        bar,
        view,
        menus: { ...menus, ...modelMenuPicks.shown(menus) },
        openPick,
        usagePinned,
        usageHovered,
        options,
        statusBar,
        usagePopover,
        pickPopover,
        setOpenPick(value: string | null) {
          setOpenPick(value);
          draw();
          place();
        },
        setUsagePinned(value: boolean) {
          usagePinned = value;
          draw();
        },
        setUsageHovered(value: boolean) {
          usageHovered = value;
          draw();
        },
        holdPick: (control, value) => modelMenuPicks.press(view?.sessionId ?? '', control as ModelMenuControl, value),
        picksWait: () => modelMenuPicks.waiting(view?.sessionId ?? ''),
        redraw: draw,
      }),
      options.mount,
    );
    // The Model menu takes the focus as it opens.
    if (held && !inPicker(options.document.activeElement)) {
      const again = (hidden ? [statusBar, usagePopover] : [options.composer, statusBar, usagePopover, pickPopover])
        .map((root) => found(root, held))
        .find(Boolean);
      if (again && !('disabled' in again && again.disabled)) {
        again.focus();
      } else if (held === 'usage:read' && !usagePopover.hidden) {
        usagePopover.focus();
      } else if (openPick === 'mcp' && !pickPopover.hidden) {
        (menuRows()[0] ?? pickPopover).focus();
      } else if (menuHadFocus && !hidden) {
        const trigger = found(options.composer, 'mcp') as HTMLButtonElement | null;
        (trigger && !trigger.disabled ? trigger : options.composer.querySelector<HTMLElement>('#prompt'))?.focus();
      }
    }
    if (menuHadFocus && !held && pickPopover.hidden && !hidden)
      options.composer.querySelector<HTMLElement>('#prompt')?.focus();
    if (openPick === 'mcp' && !pickPopover.hidden) {
      const rows = menuRows();
      if (options.document.activeElement === pickPopover && rows.length) rows[0].focus();
      menuStop(
        rows.includes(options.document.activeElement as HTMLButtonElement)
          ? (options.document.activeElement as HTMLElement)
          : (rows[0] ?? null),
      );
    }
  };
  pickPopover.addEventListener('focusin', (event) => menuStop(event.target as HTMLElement));
  pickPopover.addEventListener('keydown', (event) => {
    if (openPick !== 'mcp') return;
    const rows = menuRows();
    const at = rows.indexOf(options.document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      found(options.composer, 'mcp')?.focus();
      openPick = null;
      menuSearch = { text: '', at: 0 };
      draw();
      event.stopPropagation();
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    let to: HTMLElement | undefined;
    if (event.key === 'Home') to = rows[0];
    else if (event.key === 'End') to = rows.at(-1);
    else if (event.key === 'ArrowDown') to = rows[Math.min(at + 1, rows.length - 1)];
    else if (event.key === 'ArrowUp') to = rows[Math.max(at - 1, 0)];
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== ' ') {
      const now = Date.now();
      const text = (now - menuSearch.at < 750 ? menuSearch.text : '') + event.key.toLocaleLowerCase();
      menuSearch = { text, at: now };
      const repeated = Array.from(text).every((letter) => letter === text[0]);
      const prefix = repeated ? text[0] : text;
      const ordered = repeated ? [...rows.slice(at + 1), ...rows.slice(0, at + 1)] : rows;
      to = ordered.find((row) => row.querySelector('.pickname')?.textContent?.toLocaleLowerCase().startsWith(prefix));
    } else return;
    event.preventDefault();
    event.stopPropagation();
    to?.focus();
  });
  usagePopover.addEventListener('pointerenter', () => {
    usageHovered = true;
    draw();
  });
  usagePopover.addEventListener('pointerleave', () => {
    usageHovered = false;
    draw();
  });
  usagePopover.addEventListener('focusin', () => {
    if (usageHovered) return;
    usageHovered = true;
    draw();
  });
  usagePopover.addEventListener('focusout', (event) => {
    if (!event.relatedTarget) return;
    if (!usagePopover.contains(event.relatedTarget as Node | null)) {
      usageHovered = false;
      draw();
    }
  });
  options.events.document('pointerdown', (raw) => {
    const event = raw as PointerEvent;
    const target = event.target as Node | null;
    const anchor = openPick ? found(options.composer, openPick) : null;
    if (openPick && target && !pickPopover.contains(target) && !inPicker(target) && !anchor?.contains(target)) {
      openPick = null;
      draw();
    }
    if ((usagePinned || usageHovered) && target && !usagePopover.contains(target) && !statusBar.contains(target)) {
      usagePinned = false;
      usageHovered = false;
      draw();
    }
  });
  options.events.document('keydown', (raw) => {
    const event = raw as KeyboardEvent;
    if (event.key !== 'Escape') {
      return;
    }
    if (openPick) {
      const back = found(options.composer, openPick);
      openPick = null;
      draw();
      back?.focus();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (usagePinned || usageHovered) {
      usagePinned = false;
      usageHovered = false;
      draw();
      found(statusBar, 'usage')?.focus();
      event.preventDefault();
      event.stopPropagation();
    }
  });
  options.events.window('resize', place);
  return {
    receiveContext(detail) {
      if (
        !view?.context ||
        detail.session !== view.sessionId ||
        detail.request !== contextRequest ||
        detail.generation !== view.context.generation ||
        !contextOpen ||
        !contextLoading
      )
        return;
      contextLoading = false;
      contextDetail = detail;
      const transient = detail.status === 'unavailable' && contextUnavailableReason(detail.reason);
      // The kept breakdown takes the reply's limit, because the settings behind it can have changed.
      contextShown =
        transient && contextShown && ['available', 'mismatch'].includes(contextShown.status)
          ? { ...contextShown, autoCompactLimit: detail.autoCompactLimit }
          : detail;
      if (contextAnchor) contextDetails.update(contextAnchor, '', contextList);
    },
    statusBar,
    usagePopover,
    pickPopover,
    place,
    setHidden(value) {
      hidden = value;
      if (hidden) contextDetails.dismiss();
      if (hidden) remoteDetails.dismiss();
      if (hidden) openPick = null;
      draw();
    },
    ownsPickerFocus(node) {
      return pickPopover.contains(node) || (inPicker(node) && !!openPick);
    },
    contains(node) {
      return statusBar.contains(node) || usagePopover.contains(node) || pickPopover.contains(node) || inPicker(node);
    },
    update(nextBar, nextView, nextMenus) {
      bar = nextBar;
      if (!receivedUsage && bar?.refresh && !bar.refresh.busy) announcedAttempt = bar.refresh.id;
      if (bar) receivedUsage = true;
      if (bar?.refresh?.announcement && bar.refresh.id > announcedAttempt) {
        announcedAttempt = bar.refresh.id;
        options.announce(bar.refresh.announcement);
      }
      if (view?.sessionId !== nextView?.sessionId) openPick = null;
      const replaced = view?.sessionId !== nextView?.sessionId;
      // The answer to a press during `/clear` can go to the session that the command opened, and never to this one.
      if (replaced) idlePress = null;
      if (replaced) modelMenuPicks.clear();
      modelMenuPicks.settle(nextView?.sessionId, nextView?.answeredPicks);
      const refreshed =
        view?.context?.generation !== nextView?.context?.generation ||
        view?.context?.used !== nextView?.context?.used ||
        view?.context?.capacity !== nextView?.context?.capacity;
      if (replaced || refreshed) {
        contextDetail = null;
        if (replaced || !contextOpen || !nextView?.context) contextShown = null;
        contextRequest++;
        contextLoading = false;
        if (replaced || !nextView?.context) {
          const focused = options.document.activeElement;
          if (contextDetails.element.contains(focused) || contextAnchor === focused)
            options.composer.querySelector<HTMLElement>('#prompt')?.focus();
          contextDetails.dismiss();
        }
      }
      // Another session's prompt box, or a connection that ended, closes the Remote Control popover.
      if (replaced || !nextView?.remoteControl) {
        const focused = options.document.activeElement;
        if (remoteDetails.element.contains(focused) || (remoteAnchor && remoteAnchor === focused))
          options.composer.querySelector<HTMLElement>('#prompt')?.focus();
        remoteDetails.dismiss();
      }
      view = nextView;
      if (!replaced && refreshed && contextOpen && view?.context) {
        contextLoading = true;
        options.sendToHost({
          type: 'contextDetail',
          session: view.sessionId,
          request: ++contextRequest,
          generation: view.context.generation,
        });
      }
      menus = nextMenus;
      if (view?.draftTag) {
        const said = draftSetupSaid.get(view.sessionId);
        draftSetupSaid.set(view.sessionId, view.draftTag.detail);
        if (said !== undefined && said !== view.draftTag.detail) {
          options.announce(view.draftTag.detail);
        }
      }
      if (openPick && (!menus[openPick] || view?.picks.find((pick) => pick.control === openPick)?.disabled)) {
        openPick = null;
      }
      draw();
      place();
    },
    openPick(control) {
      if (hidden) return;
      setOpenPick(control);
      draw();
      place();
      if (control === 'mcp') (menuRows()[0] ?? pickPopover).focus();
      else if (control !== 'model') found(options.composer, control)?.focus();
    },
  };
}
