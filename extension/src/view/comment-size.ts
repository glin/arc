// Browser-safe sizing rules for the comment box and the comment list, which share one width.

export const COMMENT_WIDTH_EM = 36;
export const COMMENT_WIDTH_MIN_EM = 18.5;
export const COMMENT_STEP = 10;
export const COMMENT_LINES = 3;
export const COMMENT_TIGHT_LINES = 2;

export type CommentSide = 'above' | 'below';

export function clampCommentWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return COMMENT_WIDTH_EM;
  }
  return Math.round(Math.max(COMMENT_WIDTH_MIN_EM, value) * 100) / 100;
}

// The width in pixels at the reader's text size. The panel's own width comes before the minimum.
export function drawnCommentWidth(widthEm: number, em: number, available: number): number {
  return Math.round(Math.max(0, Math.min(available, clampCommentWidth(widthEm) * em)));
}

// Keep the side a surface stands on while it fits there, then take the other side when it fits there.
// Null means that neither side holds it.
export function commentSide(
  height: number,
  room: Record<CommentSide, number>,
  current: CommentSide | null,
): CommentSide | null {
  const other = current === 'below' ? 'above' : 'below';
  return [current ?? 'above', other].find((side): side is CommentSide => height <= room[side as CommentSide]) ?? null;
}
