// Keyboard and focus of a popover that holds groups of radio buttons, such as the Settings dialog and the Model menu.
// Each group has one Tab stop. The arrow keys move the focus inside a group and choose nothing.

const RADIO = '[role="radio"]';
const GROUP = '[role="radiogroup"]';

// The focused radio is the stop of its group. In every other group the stop is the chosen radio, or the first one.
function settleStops(pop: HTMLElement): void {
  for (const group of pop.querySelectorAll<HTMLElement>(GROUP)) {
    const radios = [...group.querySelectorAll<HTMLElement>(RADIO)];
    const stop =
      radios.find((radio) => radio === pop.ownerDocument.activeElement) ??
      radios.find((radio) => radio.getAttribute('aria-checked') === 'true') ??
      radios[0];
    for (const radio of radios) radio.tabIndex = radio === stop ? 0 : -1;
  }
}

export function wireRadioPopover(
  pop: HTMLElement,
  close: (returnFocus: boolean) => void,
  // Runs when Tab leaves at either end. Without it the popover closes and the browser moves the focus on.
  leave: (event: KeyboardEvent) => void = () => close(false),
): void {
  pop.addEventListener('focusin', () => settleStops(pop));
  pop.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    // Tab past either edge closes the popover before focus leaves, including when no other panel control follows.
    if (event.key === 'Tab') {
      const stops = Array.from(pop.querySelectorAll<HTMLElement>('button:not([tabindex="-1"])'));
      const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
      if (event.target === edge || (event.shiftKey && event.target === pop)) {
        leave(event);
      }
      return;
    }
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0;
    const row = (event.target as HTMLElement).closest<HTMLElement>(RADIO);
    const group = row?.closest<HTMLElement>(GROUP);
    if (!step || !row || !group) {
      return;
    }
    event.preventDefault();
    const rows = Array.from(group.querySelectorAll<HTMLElement>(RADIO));
    rows[(rows.indexOf(row) + step + rows.length) % rows.length].focus();
  });
}

// Runs a draw that can remove the focused control. The focus then moves to the control with the same name, or to the
// chosen radio of the same group. When the group left too, it moves to the group that ended up in its place.
export function keepRadioFocus(pop: HTMLElement, draw: () => void): void {
  const document = pop.ownerDocument;
  const held = document.activeElement;
  const control = held instanceof HTMLElement && pop.contains(held) ? held : null;
  const groups = () => [...pop.querySelectorAll<HTMLElement>(GROUP)];
  const at = groups().findIndex((group) => group.contains(control));
  const name = groups()[at]?.getAttribute('aria-labelledby');
  draw();
  if (control && !pop.contains(document.activeElement)) {
    const named = [...pop.querySelectorAll<HTMLElement>('[data-control]')].find(
      (node) => node.dataset.control === control.dataset.control,
    );
    const left = groups();
    const group =
      left.find((one) => one.getAttribute('aria-labelledby') === name) ?? left[Math.min(at, left.length - 1)];
    (named ?? group?.querySelector<HTMLElement>(`${RADIO}[aria-checked="true"]`) ?? pop).focus();
  }
  settleStops(pop);
}
