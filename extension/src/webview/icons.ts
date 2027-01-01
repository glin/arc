/*! VS Code codicons, (c) Microsoft Corporation, CC BY 4.0, https://creativecommons.org/licenses/by/4.0/
    Fluent System Icons, MIT License, Copyright (c) 2020 Microsoft Corporation,
    https://github.com/microsoft/fluentui-system-icons/blob/main/LICENSE */
import { h } from 'preact';
import { CARD_GLYPHS } from '../view/card-presentation.ts';

// The panel's chevrons, its Stop icon, its grip, its globe, its close mark, its bookmark and its running dot, with each shape as its icon set draws it.
// `extension/icons/README.md` credits both sets.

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

// The VS Code codicon `globe`.
const GLOBE =
  'M8 1C4.141 1 1 4.141 1 8C1 11.859 4.141 15 8 15C11.859 15 15 11.859 15 8C15 4.141 11.859 1 8 1ZM8 14C7.422 14 6.686 12.906 6.288 11H9.713C9.315 12.906 8.579 14 8.001 14H8ZM6.121 10C6.044 9.392 6 8.723 6 8C6 7.277 6.044 6.608 6.121 6H9.878C9.955 6.608 9.999 7.277 9.999 8C9.999 8.723 9.955 9.392 9.878 10H6.121ZM2 8C2 7.299 2.121 6.626 2.343 6H5.121C5.041 6.656 5 7.332 5 8C5 8.668 5.041 9.344 5.121 10H2.343C2.121 9.374 2 8.701 2 8ZM8 2C8.578 2 9.314 3.094 9.712 5H6.287C6.685 3.094 7.422 2 8 2ZM10.879 6H13.657C13.879 6.626 14 7.299 14 8C14 8.701 13.879 9.374 13.657 10H10.879C10.959 9.344 11 8.668 11 8C11 7.332 10.959 6.656 10.879 6ZM13.195 5H10.722C10.516 3.938 10.199 2.98 9.775 2.268C11.228 2.719 12.446 3.707 13.195 5ZM6.226 2.268C5.802 2.98 5.484 3.938 5.279 5H2.806C3.556 3.707 4.774 2.718 6.226 2.268ZM2.805 11H5.278C5.484 12.062 5.801 13.02 6.225 13.732C4.772 13.281 3.554 12.293 2.805 11ZM9.774 13.732C10.198 13.02 10.516 12.062 10.721 11H13.194C12.444 12.293 11.226 13.282 9.774 13.732Z';

// The VS Code codicon `bookmark`.
const BOOKMARK =
  'M3.77942 13.9187C3.44716 14.1405 3.00177 13.9024 3.00177 13.5029V4.01167C3.00177 2.9085 3.89502 2.01365 4.99819 2.01168L10.9982 2.00092C12.1028 1.99895 12.9998 2.89277 13.0018 3.99734V13.5029C13.0018 13.9024 12.5564 14.1405 12.2241 13.9187L8.00177 11.0994L3.77942 13.9187ZM12.0018 4.00092L11.9948 3.88252C11.9362 3.38529 11.5128 3.00001 11 3.00092L4.99998 3.01168C4.44839 3.01266 4.00177 3.46009 4.00177 4.01167V12.5678L7.72412 10.0824C7.89221 9.97018 8.11133 9.97018 8.27942 10.0824L12.0018 12.5678V4.00092Z';

// Fluent System Icons `ic_fluent_bookmark_16_filled`. The codicon set has no filled bookmark.
const BOOKMARK_FILLED =
  'M3.7796 13.9178C3.44735 14.1396 3.00195 13.9015 3.00195 13.5019V4.01076C3.00195 2.90759 3.8952 2.01274 4.99837 2.01076L10.9984 2C12.1029 1.99803 13 2.89186 13.002 3.99643V13.5019C13.002 13.9015 12.5566 14.1396 12.2243 13.9178L8.00195 11.0985L3.7796 13.9178Z';

// The VS Code codicon `close`.
const CLOSE =
  'M13.85 13.1502C14.05 13.3502 14.05 13.6602 13.85 13.8602C13.75 13.9602 13.62 14.0102 13.5 14.0102C13.38 14.0102 13.24 13.9602 13.15 13.8602L8 8.71023L2.85 13.8602C2.75 13.9602 2.62 14.0102 2.5 14.0102C2.38 14.0102 2.24 13.9602 2.15 13.8602C1.95 13.6602 1.95 13.3502 2.15 13.1502L7.3 8.00023L2.15 2.85023C1.95 2.65023 1.95 2.34023 2.15 2.14023C2.35 1.94023 2.66 1.94023 2.86 2.14023L8.01 7.29023L13.16 2.14023C13.36 1.94023 13.67 1.94023 13.87 2.14023C14.07 2.34023 14.07 2.65023 13.87 2.85023L8.72 8.00023L13.87 13.1502H13.85Z';

// The VS Code codicon `circle-filled`.
const CIRCLE_FILLED =
  'M8 4C8.36719 4 8.72135 4.04818 9.0625 4.14453C9.40365 4.23828 9.72135 4.3724 10.0156 4.54688C10.3125 4.72135 10.582 4.93099 10.8242 5.17578C11.069 5.41797 11.2786 5.6875 11.4531 5.98438C11.6276 6.27865 11.7617 6.59635 11.8555 6.9375C11.9518 7.27865 12 7.63281 12 8C12 8.36719 11.9518 8.72135 11.8555 9.0625C11.7617 9.40365 11.6276 9.72266 11.4531 10.0195C11.2786 10.3138 11.069 10.5833 10.8242 10.8281C10.582 11.0703 10.3125 11.2786 10.0156 11.4531C9.72135 11.6276 9.40365 11.763 9.0625 11.8594C8.72135 11.9531 8.36719 12 8 12C7.63281 12 7.27865 11.9531 6.9375 11.8594C6.59635 11.763 6.27734 11.6276 5.98047 11.4531C5.6862 11.2786 5.41667 11.0703 5.17188 10.8281C4.92969 10.5833 4.72135 10.3138 4.54688 10.0195C4.3724 9.72266 4.23698 9.40365 4.14062 9.0625C4.04688 8.72135 4 8.36719 4 8C4 7.63281 4.04688 7.27865 4.14062 6.9375C4.23698 6.59635 4.3724 6.27865 4.54688 5.98438C4.72135 5.6875 4.92969 5.41797 5.17188 5.17578C5.41667 4.93099 5.6862 4.72135 5.98047 4.54688C6.27734 4.3724 6.59635 4.23828 6.9375 4.14453C7.27865 4.04818 7.63281 4 8 4Z';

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

// The mark of a status, on a card heading, an activity row, a subagent row and a live card.
//
// The running dot is an icon because the system's fonts set the size and shape of a text character. The character
// U+25CF is wider than the check and the X in the macOS fonts and much smaller in the Windows ones. The icon is the same
// size on every system. The other marks stay text characters: the VS Code check and X are thinner than the text beside
// them, and that set has no heavier version. `docs/ui-design.md` states the rule.
//
// The view box cuts the empty space around the circle and keeps a margin, because Chromium clips an `svg` at whole
// pixels and would cut the edge off a circle that fills its box. `.runningdot` in `panel.css` sets the size.
export function statusMark(status: string) {
  return status === 'running'
    ? h('svg', { class: 'runningdot', ...BOX, viewBox: '3.2 3.2 9.6 9.6' }, h('path', { d: CIRCLE_FILLED }))
    : CARD_GLYPHS[status as keyof typeof CARD_GLYPHS] || '\u25CB';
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

// The mark before a web address in a hint.
export function globeIcon(document: Document): SVGSVGElement {
  const icon = iconNode(document, 'globeicon');
  pathNode(document, icon, GLOBE);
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

// The mark of the bookmark button: filled while the turn is bookmarked, and an outline otherwise.
export function bookmarkIcon(set: boolean) {
  return h('svg', { ...BOX, width: 16, height: 16 }, h('path', { d: set ? BOOKMARK_FILLED : BOOKMARK }));
}

// The mark of a button that removes its row.
export function closeIcon(document: Document): SVGSVGElement {
  const icon = iconNode(document, 'closeicon');
  pathNode(document, icon, CLOSE);
  return icon;
}
