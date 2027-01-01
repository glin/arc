import { canMarkRead } from '../domain/read.ts';
import { formatTurnLink } from '../domain/session-link.ts';
import { hasResponseText } from './response-texts.ts';

export const TURN_MENU_SECTIONS = {
  read: 'arcTurnRead',
  unread: 'arcTurnUnread',
  readSummary: 'arcTurnReadSummary',
  unreadSummary: 'arcTurnUnreadSummary',
  summary: 'arcTurnSummary',
  compaction: 'arcCompactionSummary',
} as const;

export const SESSION_MENU_SECTIONS = {
  live: 'arcSessionLive',
  archived: 'arcSessionArchived',
} as const;

export type TurnMenuNode = 'head' | 'body';

export interface TurnMenuContext {
  key: string;
  session: string;
  arcTurn?: true;
  // The prompt ID of a turn that can have a link.
  arcTurnLink?: string;
  arcComments?: true;
  arcSelection?: true;
  sessionLabeled?: true;
  webviewSection?: string;
  preventDefaultContextMenuItems?: true;
}

export function turnMenuSection(
  card: { kind: string; live?: boolean; summary?: string; replies?: readonly unknown[] },
  isRead: boolean,
): string | null {
  const summary = hasResponseText(card);
  if (card.kind === 'compaction') {
    return summary ? TURN_MENU_SECTIONS.compaction : null;
  }
  if (!canMarkRead(card)) {
    return summary ? TURN_MENU_SECTIONS.summary : null;
  }
  if (summary) {
    return isRead ? TURN_MENU_SECTIONS.readSummary : TURN_MENU_SECTIONS.unreadSummary;
  }
  return isRead ? TURN_MENU_SECTIONS.read : TURN_MENU_SECTIONS.unread;
}

export function turnMenuContext(
  card: {
    kind: string;
    live?: boolean;
    summary?: string;
    replies?: readonly unknown[];
    key: string;
    sessionId: string;
    startedAt?: number;
    promptId?: string;
  },
  isRead: boolean,
  where: TurnMenuNode,
  hasComments: boolean,
  hasSelection: boolean = false,
  sessionLabeled: boolean = false,
): TurnMenuContext | null {
  const section = turnMenuSection(card, isRead);
  const comment = card.kind !== 'compaction';
  const context: TurnMenuContext = { key: card.key, session: card.sessionId };
  if (comment) {
    context.arcTurn = true;
    const { sessionId, startedAt, promptId } = card;
    if (promptId && startedAt && formatTurnLink(sessionId, { startedAt, promptId })) context.arcTurnLink = promptId;
  }
  if (hasComments) {
    context.arcComments = true;
  }
  if (hasSelection) {
    context.arcSelection = true;
  }
  if (sessionLabeled) {
    context.sessionLabeled = true;
  }
  if (section) {
    context.webviewSection = section;
  }
  if (where === 'head') {
    context.preventDefaultContextMenuItems = true;
  }
  return context;
}
