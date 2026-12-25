/*! VS Code codicons, (c) Microsoft Corporation, CC BY 4.0, https://creativecommons.org/licenses/by/4.0/
    Fluent System Icons, MIT License, Copyright (c) 2020 Microsoft Corporation,
    https://github.com/microsoft/fluentui-system-icons/blob/main/LICENSE */
import { h } from 'preact';

// The panel's chevrons, its Stop icon and its grip, with each shape as its icon set draws it. `extension/icons/README.md` credits
// both sets.

// The VS Code codicons `chevron-down`, `chevron-up` and `chevron-right`.
export const CHEVRONS = {
  down: 'M3.14598 5.85423L7.64598 10.3542C7.84098 10.5492 8.15798 10.5492 8.35298 10.3542L12.853 5.85423C13.048 5.65923 13.048 5.34223 12.853 5.14723C12.658 4.95223 12.341 4.95223 12.146 5.14723L7.99998 9.29323L3.85398 5.14723C3.65898 4.95223 3.34198 4.95223 3.14698 5.14723C2.95198 5.34223 2.95098 5.65923 3.14598 5.85423Z',
  up: 'M3.14603 9.85423C3.34103 10.0492 3.65803 10.0492 3.85303 9.85423L7.99903 5.70823L12.145 9.85423C12.34 10.0492 12.657 10.0492 12.852 9.85423C13.047 9.65923 13.047 9.34223 12.852 9.14723L8.35203 4.64723C8.15703 4.45223 7.84003 4.45223 7.64503 4.64723L3.14503 9.14723C2.95003 9.34223 2.95103 9.65923 3.14603 9.85423Z',
  right:
    'M6.14601 3.14579C5.95101 3.34079 5.95101 3.65779 6.14601 3.85279L10.292 7.99879L6.14601 12.1448C5.95101 12.3398 5.95101 12.6568 6.14601 12.8518C6.34101 13.0468 6.65801 13.0468 6.85301 12.8518L11.353 8.35179C11.548 8.15679 11.548 7.83979 11.353 7.64478L6.85301 3.14479C6.65801 2.94979 6.34101 2.95079 6.14601 3.14579Z',
} as const;

// Fluent System Icons `ic_fluent_stop_16_filled`.
const STOP =
  'M3.5 2C2.67157 2 2 2.67157 2 3.5V12.5C2 13.3284 2.67157 14 3.5 14H12.5C13.3284 14 14 13.3284 14 12.5V3.5C14 2.67157 13.3284 2 12.5 2H3.5Z';

// The VS Code codicon `gripper`.
const GRIPPER =
  'M7 4C7 4.552 6.552 5 6 5C5.448 5 5 4.552 5 4C5 3.448 5.448 3 6 3C6.552 3 7 3.448 7 4ZM10 3C9.448 3 9 3.448 9 4C9 4.552 9.448 5 10 5C10.552 5 11 4.552 11 4C11 3.448 10.552 3 10 3ZM6 7C5.448 7 5 7.448 5 8C5 8.552 5.448 9 6 9C6.552 9 7 8.552 7 8C7 7.448 6.552 7 6 7ZM10 7C9.448 7 9 7.448 9 8C9 8.552 9.448 9 10 9C10.552 9 11 8.552 11 8C11 7.448 10.552 7 10 7ZM6 11C5.448 11 5 11.448 5 12C5 12.552 5.448 13 6 13C6.552 13 7 12.552 7 12C7 11.448 6.552 11 6 11ZM10 11C9.448 11 9 11.448 9 12C9 12.552 9.448 13 10 13C10.552 13 11 12.552 11 12C11 11.448 10.552 11 10 11Z';

const BOX = { viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true', focusable: 'false' };

export function chevronIcon(direction: keyof typeof CHEVRONS) {
  return h('svg', { class: 'menucaret', ...BOX }, h('path', { d: CHEVRONS[direction] }));
}

// The downward chevron on a control that opens a menu.
export function menuCaretIcon() {
  return chevronIcon('down');
}

// The mark before the words of a fold: right while closed, down while open.
export function foldMark(open: boolean) {
  return h('svg', { class: 'foldmark', ...BOX }, h('path', { d: CHEVRONS[open ? 'down' : 'right'] }));
}

const NS = 'http://www.w3.org/2000/svg';

function iconNode(document: Document, name: string): SVGSVGElement {
  const icon = document.createElementNS(NS, 'svg');
  for (const [key, value] of Object.entries({ class: name, ...BOX })) icon.setAttribute(key, value);
  return icon;
}

function pathNode(document: Document, icon: SVGSVGElement, shape: string): SVGPathElement {
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', shape);
  icon.appendChild(path);
  return path;
}

// The grip at the end of the heading of a popover the reader can move.
export function gripIcon(document: Document): SVGSVGElement {
  const icon = iconNode(document, 'gripicon');
  pathNode(document, icon, GRIPPER);
  return icon;
}

const SUMMARY_SHAPES = [
  ['shut', 'right'],
  ['open', 'down'],
] as const;

// The same mark for a `summary`. The browser holds the open state of its `details`, so the mark carries both shapes and
// `panel.css` shows the one for that state.
export function summaryMark(document: Document): SVGSVGElement {
  const mark = iconNode(document, 'foldmark');
  for (const [name, direction] of SUMMARY_SHAPES) {
    pathNode(document, mark, CHEVRONS[direction]).setAttribute('class', name);
  }
  return mark;
}

// `summaryMark` for a `summary` that Preact renders.
export function summaryMarkIcon() {
  return h(
    'svg',
    { class: 'foldmark', ...BOX },
    SUMMARY_SHAPES.map(([name, direction]) => h('path', { key: name, class: name, d: CHEVRONS[direction] })),
  );
}

export function stopIcon() {
  return h('svg', { ...BOX }, h('path', { d: STOP }));
}
