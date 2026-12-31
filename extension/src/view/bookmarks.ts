// A turn that the reader bookmarked. `startedAt` with the session names the turn, as its card key does. `promptId` tells
// two turns that started at the same time apart.
export interface TurnBookmark {
  sessionId: string;
  startedAt: number;
  promptId?: string;
  headline: string;
  // When the reader set the bookmark.
  at: number;
}

// `headline` renames a bookmark that exists and never sets one, so a late rename cannot bring a removed bookmark back.
export type BookmarkChange = {
  op: 'set' | 'remove' | 'headline';
  sessionId: string;
  startedAt: number;
  // The prompt of the card that the change came from.
  promptId?: string;
  headline: string;
};

// The end of a jump to a bookmarked turn. `loaded` means that the next draw holds its card.
export const TURN_REVEAL_OUTCOMES = ['loaded', 'absent', 'ambiguous', 'failed'] as const;
export type TurnRevealOutcome = (typeof TURN_REVEAL_OUTCOMES)[number];

export const BOOKMARKS_PER_SESSION = 100;
export const BOOKMARK_LIMIT = 1000;
export const BOOKMARK_HEADLINE_LIMIT = 200;

export const BOOKMARK_WORDS = {
  set: 'Bookmark turn',
  remove: 'Remove bookmark',
  full: `This session has ${BOOKMARKS_PER_SESSION} bookmarks. Remove one to add another.`,
  allFull: `${BOOKMARK_LIMIT.toLocaleString('en-US')} bookmarks are saved. Remove one to add another.`,
  heading: 'Bookmarks',
  go: 'Go to this turn',
  untitled: 'Turn without text',
  finding: 'Finding this turn.',
  gap: 'Turns between these are not loaded.',
  absent: 'Arc did not find this turn in the session.',
  ambiguous: 'Two turns started at this time. Arc cannot tell which one this is.',
  failed: 'This turn did not load. Try again.',
} as const;

export function bookmarkCount(count: number): string {
  return `${count} bookmark${count === 1 ? '' : 's'}`;
}
