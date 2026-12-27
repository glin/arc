import { fileListLayout } from './file-list-layout.mjs';

const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export function createFilesPopover(options) {
  const layout = fileListLayout(options);
  let scrollTop = 0;
  let focusedFile = null;
  let keepFileVisible = false;

  const scrollTo = (offset) => {
    scrollTop = Math.max(0, Math.min(layout.maxScroll, offset));
  };
  const revealFile = (top, bottom) => {
    const row = layout.fileBox(focusedFile, scrollTop);
    if (bottom - top < row.height) return;
    if (row.top < top) scrollTo(scrollTop - Math.ceil(top - row.top));
    else if (row.bottom > bottom) scrollTo(scrollTop + Math.ceil(row.bottom - bottom));
  };

  return {
    dispatch(event) {
      if (event.type === 'focus') {
        // Each focus change reports the active file index, or null when focus leaves the files.
        focusedFile = event.row;
        keepFileVisible = focusedFile !== null;
        if (focusedFile !== null) {
          const { top, bottom } = layout.scrollPadding;
          revealFile(top, layout.viewportHeight - bottom);
        }
      } else if (event.type === 'scroll') {
        scrollTo(event.top);
        if (!layout.pinned || !keepFileVisible) return;
        const boxes = layout.pinnedBoxes(scrollTop);
        const top = Math.max(0, boxes.totalBottom);
        const bottom =
          boxes.actionTop === null
            ? layout.viewportHeight
            : Math.min(layout.viewportHeight, boxes.actionTop + boxes.actionPaintInset);
        revealFile(top, bottom);
      } else if (
        event.type === 'wheel' ||
        event.type === 'pointerdown' ||
        (event.type === 'keydown' && scrollKeys.has(event.key))
      ) {
        keepFileVisible = false;
      }
    },
    state() {
      return {
        scrollTop,
        focusedFile,
        row: focusedFile === null ? null : layout.fileBox(focusedFile, scrollTop),
        ...layout.pinnedBoxes(scrollTop),
      };
    },
  };
}
