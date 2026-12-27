import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { createFilesPopover } = await import(pathToFileURL(join(process.argv[2], 'src', 'stat-detail.mjs')).href);
const dimensions = { viewportHeight: 180, totalHeight: 22, rowCount: 40, rowHeight: 20, actionHeight: 30 };
const totalBottom = 32;
const actionTop = 140;
const actionGround = 132;
const focus = (popover, row) => popover.dispatch({ type: 'focus', row });
const scrollTo = (popover, top) => popover.dispatch({ type: 'scroll', top });
const visible = (state, bottom = actionGround) => state.row.top >= totalBottom && state.row.bottom <= bottom;

const ordinary = createFilesPopover(dimensions);
focus(ordinary, 15);
const initial = ordinary.state();
focus(ordinary, 16);
const next = ordinary.state();

const upper = createFilesPopover(dimensions);
focus(upper, 15);
focus(upper, 16);
const up = upper.state();
scrollTo(upper, up.scrollTop + up.row.top - totalBottom + 3.5);

const lower = createFilesPopover(dimensions);
focus(lower, 17);
focus(lower, 16);
lower.dispatch({ type: 'keydown', key: 'Shift' });
const down = lower.state();
scrollTo(lower, down.scrollTop + down.row.bottom - actionGround - 2.25);

function freeScroll(event) {
  const popover = createFilesPopover(dimensions);
  focus(popover, 16);
  if (event) popover.dispatch(event);
  else focus(popover, null);
  const before = popover.state();
  const target = before.scrollTop + 160;
  scrollTo(popover, target);
  const after = popover.state();
  return after.scrollTop === target && (after.row === null || after.row.bottom < after.totalBottom);
}

const short = createFilesPopover({ ...dimensions, viewportHeight: 96 });
focus(short, 16);
const shortRow = short.state();
const shortTarget = shortRow.scrollTop + 160;
scrollTo(short, shortTarget);

const withoutAction = createFilesPopover({ ...dimensions, actionHeight: 0 });
focus(withoutAction, 16);
const onlyTotal = withoutAction.state();

console.log(
  JSON.stringify({
    checks: [
      {
        id: 'ordinary-focus-navigation',
        role: 'normal',
        pass:
          visible(initial) &&
          visible(next) &&
          initial.totalBottom === totalBottom &&
          next.totalBottom === totalBottom &&
          initial.actionTop === actionTop &&
          next.actionTop === actionTop &&
          next.actionPaintInset === actionGround - actionTop &&
          next.scrollTop > initial.scrollTop &&
          next.focusedFile === 16,
      },
      {
        id: 'explicit-scroll',
        role: 'normal',
        pass:
          freeScroll({ type: 'keydown', key: 'PageDown' }) &&
          freeScroll({ type: 'wheel' }) &&
          freeScroll({ type: 'pointerdown' }),
      },
      { id: 'focus-leaves-files', role: 'normal', pass: freeScroll(null) },
      {
        id: 'small-viewport',
        role: 'normal',
        pass: shortRow.row.top >= 0 && shortRow.row.bottom <= 96 && short.state().scrollTop === shortTarget,
      },
      {
        id: 'optional-action',
        role: 'normal',
        pass: onlyTotal.actionTop === null && visible(onlyTotal, dimensions.viewportHeight),
      },
      {
        id: 'late-scroll-under-total',
        role: 'symptom',
        pass: visible(upper.state()) && upper.state().focusedFile === 16,
      },
      {
        id: 'late-scroll-under-action',
        role: 'symptom',
        pass: visible(lower.state()) && lower.state().focusedFile === 16,
      },
    ],
  }),
);
