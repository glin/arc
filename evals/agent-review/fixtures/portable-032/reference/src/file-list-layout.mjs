const padding = 10;

export function fileListLayout({ viewportHeight, totalHeight, rowCount, rowHeight, actionHeight = 0, actionGap = 8 }) {
  const totalBottom = padding + totalHeight;
  const actionStart = totalBottom + rowCount * rowHeight + (actionHeight ? actionGap : 0);
  const contentHeight = actionStart + actionHeight + padding;
  const maxScroll = Math.max(0, contentHeight - viewportHeight);
  const actionClearance = actionHeight ? actionHeight + actionGap + padding : 0;
  const pinned = maxScroll > 0 && viewportHeight - totalBottom - actionClearance >= 2 * rowHeight;

  return {
    viewportHeight,
    maxScroll,
    pinned,
    scrollPadding: { top: pinned ? totalBottom : 0, bottom: pinned ? actionClearance : 0 },
    fileBox(index, scrollTop) {
      const top = totalBottom + index * rowHeight - scrollTop;
      return { top, bottom: top + rowHeight, height: rowHeight };
    },
    pinnedBoxes(scrollTop) {
      const actionTop = actionStart - scrollTop;
      return {
        totalBottom: pinned ? totalBottom : totalBottom - scrollTop,
        actionTop: actionHeight
          ? pinned
            ? Math.min(actionTop, viewportHeight - actionHeight - padding)
            : actionTop
          : null,
        actionPaintInset: pinned && actionHeight ? -actionGap : 0,
      };
    },
  };
}
