import { fileListLayout } from './file-list-layout.mjs';

export function createFilesPopover(options) {
  const layout = fileListLayout(options);
  let scrollTop = 0;
  let focusedFile = null;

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
        if (focusedFile !== null) {
          const { top, bottom } = layout.scrollPadding;
          revealFile(top, layout.viewportHeight - bottom);
        }
      } else if (event.type === 'scroll') {
        scrollTo(event.top);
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
