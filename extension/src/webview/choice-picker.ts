import { h, render, type ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { menuCaretIcon } from './icons.ts';

interface PickerEvents {
  place(event: Event): void;
  outside(event: PointerEvent): void;
}
const pickerOwners = new WeakMap<Document, Set<PickerEvents>>();

// Registers one popup for the page's outside presses, resizes and scrolls. Returns its removal.
export function ownPicker(doc: Document, events: PickerEvents): () => void {
  const owners = pickerOwners.get(doc)!;
  owners.add(events);
  return () => void owners.delete(events);
}

export interface NameSearch {
  text: string;
  at: number;
}

// Finds the row that typed letters name, from the row at `at`. One letter pressed again moves to the next such row.
export function searchNames(search: NameSearch, key: string, names: readonly string[], at: number): number {
  const now = Date.now();
  search.text = (now - search.at < 750 ? search.text : '') + key.toLocaleLowerCase();
  search.at = now;
  const repeated = Array.from(search.text).every((letter) => letter === search.text[0]);
  const prefix = repeated ? search.text[0] : search.text;
  const order = names.map((_, index) => (repeated ? (at + 1 + index) % names.length : index));
  return order.find((index) => names[index].toLocaleLowerCase().startsWith(prefix)) ?? -1;
}

// Moves the focus from a control that became disabled to the next enabled one, or back when none follows.
export function focusNextControl(trigger: HTMLElement): void {
  const root = trigger.closest('#launcher, #composer');
  const controls = [...(root?.querySelectorAll<HTMLElement>('button, input, select, textarea') ?? [])];
  const at = controls.indexOf(trigger);
  const next = [...controls.slice(at + 1), ...controls.slice(0, at).reverse()].find(
    (node) => node.tabIndex >= 0 && node.checkVisibility() && !('disabled' in node && node.disabled),
  );
  next?.focus();
}

export function initializeChoicePickers(doc: Document): void {
  if (pickerOwners.has(doc)) return;
  const owners = new Set<PickerEvents>();
  pickerOwners.set(doc, owners);
  doc.addEventListener('pointerdown', (event) => owners.forEach((owner) => owner.outside(event)), true);
  const place = (event: Event) => owners.forEach((owner) => owner.place(event));
  doc.defaultView?.addEventListener('resize', place);
  doc.addEventListener('scroll', place, true);
}

export interface PickerOption {
  value: string;
  label: string;
  description?: string;
  detail?: string;
}

export interface ChoicePickerProps {
  id: string;
  owner: string;
  control: string;
  label: string;
  name: string;
  detail?: string;
  // A hover title and sentence that replace `detail` on hover. `detail` stays the accessible description.
  hint?: string;
  hintDetail?: string;
  // The visible heading of the list. A field with its own visible label passes none.
  head?: string;
  className?: string;
  options: readonly PickerOption[];
  selected: string | null;
  storedValue?: string;
  disabled?: boolean;
  open: boolean;
  setOpen(open: boolean): void;
  commit(value: string): void;
}

// The popup owns tentative selection. The trigger owns DOM focus throughout its lifetime.
export function ChoicePicker(props: ChoicePickerProps): ComponentChildren {
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<string | null>(props.selected);
  const search = useRef({ text: '', at: 0 });
  const owner = useRef(props.owner);
  const focused = useRef(false);
  const mounted = useRef(true);
  const events = useRef({ place() {}, outside(_event: PointerEvent) {} });
  const optionId = (value: string) => `${props.id}-option-${encodeURIComponent(value)}`;
  const close = (accept: boolean) => {
    if (!props.open || !mounted.current) return;
    if (accept && active !== null && props.options.some((item) => item.value === active)) props.commit(active);
    props.setOpen(false);
  };
  const open = (boundary?: 'first' | 'last') => {
    search.current = { text: '', at: 0 };
    setActive(
      boundary === 'last'
        ? (props.options.at(-1)?.value ?? null)
        : boundary === 'first'
          ? (props.options[0]?.value ?? null)
          : (props.selected ?? props.options[0]?.value ?? null),
    );
    props.setOpen(true);
  };
  useLayoutEffect(() => {
    if (!trigger.current) return undefined;
    const doc = trigger.current.ownerDocument;
    mounted.current = true;
    const node = doc.createElement('div');
    node.className = 'pop choicepop';
    node.id = `${props.id}-list`;
    node.hidden = true;
    doc.body.appendChild(node);
    popup.current = node;
    return () => {
      mounted.current = false;
      render(null, node);
      node.remove();
      popup.current = null;
    };
  }, [props.id]);
  useLayoutEffect(() => {
    const button = trigger.current;
    if (!button) return undefined;
    return ownPicker(button.ownerDocument, events.current);
  }, [props.id]);
  useLayoutEffect(() => {
    if ((props.disabled || !props.options.length) && focused.current && trigger.current) {
      focusNextControl(trigger.current);
      focused.current = false;
    }
    if (owner.current !== props.owner || props.disabled || !props.options.length) {
      owner.current = props.owner;
      if (props.open) props.setOpen(false);
    }
    if (props.open && !props.options.some((item) => item.value === active)) {
      setActive(props.selected ?? props.options[0]?.value ?? null);
    }
  }, [props.owner, props.disabled, props.options, props.open]);
  useLayoutEffect(() => {
    const node = popup.current;
    const button = trigger.current;
    if (!node || !button) return undefined;
    node.hidden = !props.open;
    // A listbox holds only options, so a heading sits beside an inner list and names it.
    const listId = `${props.id}-list`;
    const headId = `${props.id}-head`;
    node.classList.toggle('has-head', !!props.head);
    node.id = props.head ? `${props.id}-menu` : listId;
    if (props.head) {
      node.removeAttribute('role');
      node.removeAttribute('aria-label');
    } else {
      node.setAttribute('role', 'listbox');
      node.setAttribute('aria-label', props.name);
    }
    const rows = props.open
      ? props.options.map((item) =>
          h(
            'div',
            {
              key: item.value,
              id: optionId(item.value),
              class: `pickrow choiceoption${active === item.value ? ' is-active' : ''}`,
              role: 'option',
              'aria-selected': String(item.value === props.selected),
              'aria-label': item.label,
              'data-control': `${props.control}:${item.value}`,
              'aria-describedby': item.description || item.detail ? `${optionId(item.value)}-detail` : undefined,
              onPointerDown(event: PointerEvent) {
                event.preventDefault();
              },
              onClick() {
                props.commit(item.value);
                props.setOpen(false);
              },
            },
            [
              h('span', { class: 'picktick', 'aria-hidden': 'true' }, item.value === props.selected ? '\u2713' : ''),
              h('span', { class: 'pickbody' }, [
                h('span', { class: 'pickname' }, item.label),
                item.description || item.detail
                  ? h(
                      'span',
                      { class: 'pickwhy', id: `${optionId(item.value)}-detail` },
                      item.description || item.detail,
                    )
                  : null,
              ]),
            ],
          ),
        )
      : null;
    render(
      props.head
        ? [
            h(
              'div',
              {
                key: 'head',
                id: headId,
                class: 'pickhead',
                // The list takes its name from this element, so a reader does not meet the word a second time.
                'aria-hidden': 'true',
                onPointerDown(event: PointerEvent) {
                  event.preventDefault();
                },
              },
              props.head,
            ),
            h(
              'div',
              { key: 'list', id: listId, class: 'choicelist', role: 'listbox', 'aria-labelledby': headId },
              rows,
            ),
          ]
        : rows,
      node,
    );
    const place = () => {
      const at = button.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      const win = button.ownerDocument.defaultView!;
      node.style.left = `${Math.max(6, Math.min(at.left, win.innerWidth - box.width - 6))}px`;
      node.style.top = `${Math.max(6, Math.min(at.bottom + 4 + box.height <= win.innerHeight - 6 ? at.bottom + 4 : at.top - box.height - 4, win.innerHeight - box.height - 6))}px`;
    };
    if (props.open) {
      place();
      if (active !== null) button.ownerDocument.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
    }
    const outside = (event: PointerEvent) => {
      if (props.open && event.target instanceof Node && !node.contains(event.target) && !button.contains(event.target))
        close(true);
    };
    Object.assign(events.current, { place, outside });
    return undefined;
  });
  const keydown = (event: KeyboardEvent) => {
    const key = event.key;
    if (key === 'Tab') {
      close(true);
      return;
    }
    if (key === 'Escape' && props.open) {
      close(false);
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return;
    }
    if (key === 'Enter' || key === ' ' || (event.altKey && key === 'ArrowUp')) {
      if (props.open) close(true);
      else open();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(key)) {
      if (!props.open) {
        open(key === 'Home' ? 'first' : key === 'End' ? 'last' : undefined);
      } else {
        const at = Math.max(
          0,
          props.options.findIndex((item) => item.value === active),
        );
        const next =
          key === 'Home'
            ? 0
            : key === 'End'
              ? props.options.length - 1
              : at + (key === 'PageDown' ? 10 : key === 'PageUp' ? -10 : key === 'ArrowDown' ? 1 : -1);
        setActive(props.options[Math.max(0, Math.min(next, props.options.length - 1))]?.value ?? null);
      }
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const at = props.options.findIndex((item) => item.value === (props.open ? active : props.selected));
      const names = props.options.map((item) => item.label);
      const match = props.options[searchNames(search.current, key, names, at)];
      if (!props.open) {
        setActive(props.selected ?? props.options[0]?.value ?? null);
        props.setOpen(true);
      }
      if (match) setActive(match.value);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return h(
    'button',
    {
      ref: trigger,
      id: props.id,
      class: props.className ?? 'choice-trigger',
      type: 'button',
      role: 'combobox',
      disabled: props.disabled || !props.options.length,
      'data-control': props.control,
      'data-value': props.storedValue ?? props.selected ?? '',
      'data-hint': props.open ? undefined : (props.hint ?? props.detail),
      'data-hint-detail': props.hintDetail || undefined,
      // With a separate hover, `aria-description` alone describes the button, so the hover links no second description.
      'data-hint-description': props.hint === undefined ? undefined : '',
      'aria-label': props.name,
      'aria-description': props.detail,
      'aria-haspopup': 'listbox',
      'aria-expanded': String(props.open),
      'aria-controls': `${props.id}-list`,
      'aria-activedescendant':
        props.open && active !== null && props.options.some((item) => item.value === active)
          ? optionId(active)
          : undefined,
      onClick() {
        if (props.open) close(false);
        else open();
      },
      onKeyDown: keydown,
      onFocus() {
        focused.current = true;
      },
      onBlur() {
        // Chromium 151 and earlier fire blur inside the disabled setter, before the layout effect above runs.
        // Keep the focus flag so that effect still hands focus to the next enabled control.
        if (!trigger.current?.disabled) focused.current = false;
        close(true);
      },
    },
    [
      h('span', { class: 'choice-label' }, props.label),
      ' ',
      h('span', { class: 'cchev', 'aria-hidden': 'true' }, menuCaretIcon()),
    ],
  );
}
