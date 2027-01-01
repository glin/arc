import { ARC_IDENTITY } from '../../extension/src/domain/identity.ts';
import { parseSessionLink, type LinkedTurn } from '../../extension/src/domain/session-link.ts';

// A link opens only in the window that holds the calling session. ARC_WINDOW names that window.
export function selectsInvokingWindow(window: string | undefined): boolean {
  const invoking = process.env[`${ARC_IDENTITY.environmentPrefix}WINDOW`];
  return !!invoking && (window === undefined || window === invoking);
}

// Reads the session and the turn from a pasted turn link, which is the destination alone or the whole Markdown link.
// Returns null for text that is not a session link, and throws for a session link without a valid turn.
// A label holds brackets only after a backslash, so text with two links is not a turn link.
export function pastedTurnLink(text: string): { session: string; turn: LinkedTurn } | null {
  const destination = /^\[(?:\\[\s\S]|[^\\[\]])*\]\(([^()]*)\)$/.exec(text.trim())?.[1] ?? text;
  const link = parseSessionLink(destination.trim());
  if (link.kind === 'other') return null;
  if (link.kind === 'invalid' || !link.turn)
    throw new Error('This link does not name a turn. Pass a turn link or a session ID.');
  return { session: link.session, turn: link.turn };
}
