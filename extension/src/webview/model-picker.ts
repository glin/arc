// The Model control of the prompt box and its menu of models, efforts and speeds. A press in the menu applies at once,
// and the menu stays open and draws the next state that the host sends.

import { h, render, type ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { DEFAULT_MARK, modelMenuSections } from '../view/model-picks.ts';
import { focusNextControl, ownPicker, searchNames } from './choice-picker.ts';
import { foldMark, menuCaretIcon } from './icons.ts';
import type { ComposerView, Menu } from './protocol.ts';
import { keepRadioFocus, wireRadioPopover } from './radio-popover.ts';

const GAP = 4;
const EDGE = 6;
const ID = 'composer-model';

type Item = Menu['items'][number];

export interface ModelPickerProps {
  pick: ComposerView['picks'][number];
  models: Menu | undefined;
  efforts: Menu | undefined;
  speeds: Menu | undefined;
  open: boolean;
  setOpen(open: boolean): void;
  choose(menu: Menu, item: Item): void;
  // Draws the Remote Control item's words or its glyph to suit the controls row.
  fitRow(): void;
}

// Where the Model control can be with one of the offered efforts: its smallest left edge, its highest top and its
// lowest bottom. Each is measured from the left and bottom edges of the controls row, which stay put as the row wraps,
// so the answer does not depend on the effort that the control shows.
function controlReach(button: HTMLElement, { pick, efforts, fitRow }: ModelPickerProps) {
  // The control names an effort without the default mark of its pill.
  const words = (efforts?.items ?? []).map(({ label }) =>
    label.endsWith(DEFAULT_MARK) ? label.slice(0, -DEFAULT_MARK.length) : label,
  );
  if (!words.length) return button.getBoundingClientRect();
  const row = button.closest<HTMLElement>('.cpicks')!;
  let suffix = button.querySelector<HTMLElement>('.choice-suffix');
  const added: ChildNode[] = [];
  // A control that shows neither an effort nor a speed has no element for them.
  if (!suffix) {
    suffix = button.ownerDocument.createElement('span');
    suffix.className = 'choice-suffix';
    suffix.append('');
    added.push(suffix, button.ownerDocument.createTextNode(' '));
    button.querySelector('.cchev')!.before(...added);
  }
  // Preact keeps the text node, so only its words change.
  const node = suffix.firstChild as Text;
  const shown = node.data;
  const speed = pick.suffixSpeed;
  const marked = button.classList.contains('has-speed');
  button.classList.add('has-speed');
  const places = words.map((effort) => {
    node.data = speed ? `${effort} ${speed}` : effort;
    fitRow();
    const at = button.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return { left: at.left - box.left, top: box.bottom - at.top, bottom: box.bottom - at.bottom };
  });
  node.data = shown;
  for (const one of added) one.remove();
  button.classList.toggle('has-speed', marked);
  fitRow();
  const box = row.getBoundingClientRect();
  return {
    left: box.left + Math.min(...places.map((place) => place.left)),
    top: box.bottom - Math.max(...places.map((place) => place.top)),
    bottom: box.bottom - Math.min(...places.map((place) => place.bottom)),
  };
}

// A model takes the row of the Permissions menu.
function ModelRow({ item, press }: { item: Item; press(): void }) {
  return h(
    'button',
    {
      type: 'button',
      class: 'pickrow',
      role: 'radio',
      'aria-checked': String(item.checked),
      tabIndex: item.checked ? 0 : -1,
      'data-control': `model:${item.value}`,
      onClick: press,
    },
    [
      h('span', { class: 'picktick', 'aria-hidden': 'true' }, item.checked ? '\u2713' : ''),
      h('span', { class: 'pickbody' }, [
        h('span', { class: 'pickname' }, item.label),
        item.description ? [' ', h('span', { class: 'pickwhy' }, item.description)] : null,
      ]),
    ],
  );
}

// `sets` holds the choices that the other models leave. Hidden copies keep their room, so the menu does not move when
// the reader picks another model.
function PillSection({ menu, sets, choose }: { menu: Menu; sets: readonly string[][]; choose(item: Item): void }) {
  const nameId = `composer-${menu.control}-name`;
  return h('div', { class: 'railfiltersection' }, [
    h('div', { class: 'railfiltersectionname', id: nameId }, menu.head),
    h('div', { class: 'modelslot' }, [
      ...sets.map((labels) =>
        h(
          'div',
          { key: labels.join(), class: 'railfiltermatch modelroom', 'aria-hidden': 'true' },
          labels.map((label) => h('span', { class: 'railfilterlabel' }, label)),
        ),
      ),
      menu.items.length
        ? h(
            'div',
            { key: 'choices', class: 'railfiltermatch', role: 'radiogroup', 'aria-labelledby': nameId },
            menu.items.map((item) =>
              h(
                'button',
                {
                  key: item.value,
                  type: 'button',
                  class: 'railfilterlabel',
                  role: 'radio',
                  'aria-checked': String(item.checked),
                  tabIndex: item.checked ? 0 : -1,
                  'data-control': `${menu.control}:${item.value}`,
                  'data-words': item.label,
                  onClick: () => choose(item),
                },
                item.label,
              ),
            ),
          )
        : h('div', { key: 'none', class: 'modelnone' }, menu.empty),
    ]),
  ]);
}

function ModelMenu(props: {
  models: Menu;
  tails: readonly Menu[];
  unfolded: boolean;
  // The value of the model that was chosen when the menu opened, and the efforts and speeds that it offered.
  first: { model?: string; effort: string[]; speed: string[] };
  fold(): void;
  choose(menu: Menu, item: Item): void;
}) {
  const { models, unfolded } = props;
  const row = (item: Item) => h(ModelRow, { key: item.value, item, press: () => props.choose(models, item) });
  const newest = models.items.filter((item) => !item.older);
  const older = models.items.filter((item) => item.older);
  // The chosen older model never folds away, and the fold line keeps the count of all older models.
  // The model that was chosen when the menu opened stays too, so the rows do not move under the pointer.
  const kept = older.filter((item) => item.checked || item.value === props.first.model);
  const folded = older.filter((item) => !kept.includes(item));
  const sets = ({ control, items }: Menu) => {
    if (control !== 'effort' && control !== 'speed') return [];
    const all = [
      items.map((item) => item.label),
      props.first[control],
      ...models.items.map((item) => (item.picked?.[control] ?? []).map((choice) => choice.label)),
    ];
    return [...new Map(all.filter((labels) => labels.length).map((labels) => [labels.join(), labels])).values()];
  };
  return [
    // The agent can hide every model that it lists and still offer efforts for the one in use.
    models.items.length
      ? h('div', { class: 'railfiltersection modelmodels', key: 'models' }, [
          h('div', { class: 'pickhead', id: `${ID}-name` }, models.head),
          h('div', { class: 'modellist', role: 'radiogroup', 'aria-labelledby': `${ID}-name` }, [
            ...newest.map(row),
            ...(unfolded ? [] : kept.map(row)),
            folded.length || unfolded
              ? h(
                  'button',
                  {
                    key: 'model-older',
                    type: 'button',
                    class: 'pickrow modelfold',
                    'aria-expanded': String(unfolded),
                    'data-control': 'model-older',
                    onClick: props.fold,
                  },
                  [
                    h('span', { class: 'picktick' }, foldMark(unfolded)),
                    h('span', { class: 'pickwhy' }, `${older.length} older ${older.length === 1 ? 'model' : 'models'}`),
                  ],
                )
              : null,
            ...(unfolded ? older.map(row) : []),
          ]),
        ])
      : null,
    ...props.tails
      .map((menu) => ({ menu, sets: sets(menu) }))
      .filter(({ menu, sets }) => menu.items.length || sets.length)
      .map(({ menu, sets }) =>
        h(PillSection, { key: menu.control, menu, sets, choose: (item: Item) => props.choose(menu, item) }),
      ),
  ];
}

export function ModelPicker(props: ModelPickerProps): ComponentChildren {
  const { pick, open } = props;
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const focused = useRef(false);
  const opened = useRef(false);
  const first = useRef<{ model?: string; effort: string[]; speed: string[] }>({ effort: [], speed: [] });
  const search = useRef({ text: '', at: 0 });
  const current = useRef(props);
  current.current = props;
  const close = (returnFocus: boolean) => {
    if (!current.current.open) return;
    current.current.setOpen(false);
    if (returnFocus) trigger.current?.focus();
  };
  const place = () => {
    const node = popup.current;
    const button = trigger.current;
    if (!node || !button || node.hidden) return;
    const list = node.querySelector<HTMLElement>('.modellist');
    const scrolled = node.scrollTop;
    node.classList.remove('is-low');
    const at = controlReach(button, current.current);
    const view = button.ownerDocument.defaultView!;
    const below = view.innerHeight - EDGE - at.bottom - GAP;
    const above = at.top - GAP - EDGE;
    // The height that the menu takes with every row of its scroll area in view.
    const full = node.offsetHeight + (list ? list.scrollHeight - list.clientHeight : 0);
    const under = full <= below || below >= above;
    node.style.maxHeight = `${Math.max(0, under ? below : above)}px`;
    // Without room for one model row above the pills, the whole menu scrolls instead of the model list.
    const row = list?.querySelector<HTMLElement>('[role="radio"]');
    if (!list || list.clientHeight < Math.min(list.scrollHeight, row?.offsetHeight ?? 0)) {
      node.classList.add('is-low');
      node.scrollTop = scrolled;
    }
    node.style.left = `${Math.max(EDGE, Math.min(at.left, view.innerWidth - node.offsetWidth - EDGE))}px`;
    node.style.top = `${under ? at.bottom + GAP : at.top - GAP - node.offsetHeight}px`;
  };
  useLayoutEffect(() => {
    const doc = trigger.current!.ownerDocument;
    const node = doc.createElement('div');
    node.className = 'pop modelpop';
    node.id = `${ID}-menu`;
    node.hidden = true;
    node.tabIndex = -1;
    node.setAttribute('role', 'dialog');
    wireRadioPopover(node, close, (event) => {
      // Tab goes on from the control, and Shift+Tab returns to it.
      if (event.shiftKey) event.preventDefault();
      close(true);
    });
    node.addEventListener('keydown', (event) => {
      const list = (event.target as HTMLElement).closest<HTMLElement>('.modellist');
      if (!list || event.key.length !== 1 || event.key === ' ' || event.ctrlKey || event.metaKey || event.altKey)
        return;
      const rows = [...list.querySelectorAll<HTMLElement>('[role="radio"]')];
      const names = rows.map((row) => row.querySelector('.pickname')?.textContent ?? '');
      const at = rows.indexOf(event.target as HTMLElement);
      rows[searchNames(search.current, event.key, names, at)]?.focus();
      event.preventDefault();
      event.stopPropagation();
    });
    // A window that loses the focus names no next element, and the menu stays open.
    node.addEventListener('focusout', (event) => {
      const to = event.relatedTarget as Node | null;
      if (to && !node.contains(to) && !trigger.current?.contains(to)) close(false);
    });
    doc.body.appendChild(node);
    popup.current = node;
    const disown = ownPicker(doc, {
      // The prompt box is fixed, so a scroll cannot move the control, and each placement measures every effort.
      place(event) {
        if (event.type !== 'scroll') place();
      },
      outside(event) {
        const to = event.target;
        if (to instanceof Node && !node.contains(to) && !trigger.current?.contains(to)) close(false);
      },
    });
    return () => {
      disown();
      render(null, node);
      node.remove();
      popup.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (pick.disabled && focused.current && trigger.current) {
      focusNextControl(trigger.current);
      focused.current = false;
    }
  }, [pick.disabled]);
  useLayoutEffect(() => {
    const node = popup.current!;
    const doc = node.ownerDocument;
    const { models } = props;
    if (!open || !models) {
      const held = node.contains(doc.activeElement);
      opened.current = false;
      node.hidden = true;
      render(null, node);
      if (unfolded) setUnfolded(false);
      // The host closed the menu, as for another session.
      if (held) {
        const back = trigger.current;
        (back && !back.disabled ? back : doc.querySelector<HTMLElement>('#prompt'))?.focus();
      }
      return;
    }
    node.hidden = false;
    if (!opened.current) {
      node.style.maxHeight = '';
      const labels = (menu: Menu | undefined) => (menu?.items ?? []).map((item) => item.label);
      first.current = {
        model: models.items.find((item) => item.checked)?.value,
        effort: labels(props.efforts),
        speed: labels(props.speeds),
      };
    }
    const tails = [props.efforts, props.speeds].filter((menu): menu is Menu => !!menu);
    // A pressed model can offer other sections than the one that the button still names.
    node.setAttribute(
      'aria-label',
      modelMenuSections(models.items, props.efforts?.items ?? [], props.speeds?.items ?? []),
    );
    keepRadioFocus(node, () =>
      render(
        h(ModelMenu, {
          models,
          tails,
          unfolded,
          first: first.current,
          fold: () => setUnfolded(!unfolded),
          choose: props.choose,
        }),
        node,
      ),
    );
    place();
    if (!opened.current) {
      opened.current = true;
      search.current = { text: '', at: 0 };
      (
        node.querySelector<HTMLElement>('.modellist [aria-checked="true"]') ??
        node.querySelector<HTMLElement>('.modellist [role="radio"]') ??
        node.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
        node
      ).focus();
    }
  });
  return h(
    'button',
    {
      ref: trigger,
      id: ID,
      class: `cpick${pick.suffix ? ' has-speed' : ''}${pick.starting ? ' starting' : ''}`,
      type: 'button',
      disabled: pick.disabled,
      'data-control': pick.control,
      'data-hint': open ? undefined : pick.hint,
      'data-hint-detail': pick.hintDetail || undefined,
      // `aria-description` alone describes the button, so the hover links no second description.
      'data-hint-description': '',
      'aria-label': pick.name,
      'aria-description': pick.detail,
      'aria-haspopup': 'dialog',
      'aria-expanded': String(open),
      'aria-controls': `${ID}-menu`,
      onClick() {
        if (open) close(true);
        else props.setOpen(true);
      },
      onKeyDown(event: KeyboardEvent) {
        if (event.key === 'Escape' && open) close(true);
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') props.setOpen(true);
        else return;
        event.preventDefault();
        event.stopPropagation();
      },
      onFocus() {
        focused.current = true;
      },
      onBlur() {
        // Chromium 151 and earlier fire blur inside the disabled setter. Keep the flag, so the effect hands the focus on.
        if (!trigger.current?.disabled) focused.current = false;
      },
    },
    [
      h('span', { class: 'choice-label' }, pick.label),
      ' ',
      pick.suffix ? [h('span', { class: 'choice-suffix', 'aria-hidden': 'true' }, pick.suffix), ' '] : null,
      h('span', { class: 'cchev', 'aria-hidden': 'true' }, menuCaretIcon()),
    ],
  );
}
