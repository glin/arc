import { ARC_IDENTITY } from './identity';
import { DRAFT_SESSION_PREFIX } from './labels';

// One turn of a session. Two turns of a session can share a start time, and the prompt ID tells them apart.
export interface LinkedTurn {
  startedAt: number;
  promptId: string;
}

export type SessionLink =
  | { kind: 'other' }
  | { kind: 'invalid' }
  | { kind: 'session'; session: string; turn?: LinkedTurn };

function validTarget(session: string): boolean {
  return session.length > 0 && !/[\s\u0000-\u001f\u007f-\u009f\\/?#]/u.test(session);
}

// Arc records a missing start time as zero, so zero names no turn.
const validStart = (startedAt: number) => Number.isSafeInteger(startedAt) && startedAt > 0;

// Reads `<startedAt>.<promptId>`, the part of a link after `#`. Throws on a malformed percent escape.
function parseLinkedTurn(written: string): LinkedTurn | null {
  const match = /^([1-9][0-9]*)\.([^#]+)$/.exec(written);
  if (!match) return null;
  const startedAt = Number(match[1]);
  const promptId = decodeURIComponent(match[2]);
  return validStart(startedAt) && validTarget(promptId) ? { startedAt, promptId } : null;
}

// Reads a link to a session, which can also name one of its turns after `#`.
export function parseSessionLink(href: string): SessionLink {
  const written = href.trimStart();
  const scheme = ARC_IDENTITY.sessionScheme;
  if (written.slice(0, scheme.length).toLowerCase() !== scheme) return { kind: 'other' };
  try {
    const target = written.slice(scheme.length);
    const mark = target.indexOf('#');
    const session = decodeURIComponent(mark < 0 ? target : target.slice(0, mark));
    if (!validTarget(session)) return { kind: 'invalid' };
    if (mark < 0) return { kind: 'session', session };
    const turn = parseLinkedTurn(target.slice(mark + 1));
    return turn ? { kind: 'session', session, turn } : { kind: 'invalid' };
  } catch {
    return { kind: 'invalid' };
  }
}

// Percent-encodes every character outside ASCII letters, digits, hyphen, underscore, period, and tilde.
function encodeTarget(id: string): string | null {
  if (!validTarget(id)) return null;
  try {
    return encodeURIComponent(id).replace(/[!'()*]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    return null;
  }
}

export function formatSessionLink(session: string): string | null {
  const encoded = encodeTarget(session);
  return encoded === null ? null : ARC_IDENTITY.sessionScheme + encoded;
}

// Backslash-escapes every ASCII punctuation character so the label displays the name as written.
// A name that is empty or holds a line break or control character has no one-line label.
export function formatSessionLabel(name: string): string | null {
  if (!name || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(name)) return null;
  return name.replace(/[!-/:-@[-`{-~]/g, '\\$&');
}

export function formatNamedSessionLink(name: string, session: string): string | null {
  const label = formatSessionLabel(name);
  const target = formatSessionLink(session);
  return label === null || target === null ? null : `[${label}](${target})`;
}

// The destination of a link to a turn, or null when the turn cannot have a link.
export function formatTurnLink(session: string, turn: LinkedTurn): string | null {
  const target = formatSessionLink(session);
  const promptId = encodeTarget(turn.promptId);
  return target === null || promptId === null || !validStart(turn.startedAt)
    ? null
    : `${target}#${turn.startedAt}.${promptId}`;
}

export function formatNamedTurnLink(name: string, session: string, turn: LinkedTurn): string | null {
  const label = formatSessionLabel(name);
  const target = formatTurnLink(session, turn);
  return label === null || target === null ? null : `[${label}](${target})`;
}

// The accessible name of a link that `parseSessionLink` accepts, or of one that it refuses. `label` is plain text.
export const sessionLinkName = (link: SessionLink, label: string): string =>
  `${link.kind === 'session' && link.turn ? 'Go to turn' : 'Open session'}: ${label}`;

// The accessible name with either start, as an attribute of a drawn link.
export const SESSION_LINK_NAME = /aria-label="(Open session|Go to turn): [^"]*"/;

export function sessionLinkContext(link: string) {
  return {
    webviewSection: 'arcTableLink',
    link,
    session: '',
    key: '',
    arcSelection: false,
    arcTurn: false,
    arcComments: false,
    arcCopyLink: false,
    preventDefaultContextMenuItems: true,
  };
}

export interface ResponseSessionTarget {
  sessionId: string;
  agent: string;
  cwd?: string | null;
  file?: string;
}

export type ResponseSessionResolution =
  | { kind: 'resolved'; target: ResponseSessionTarget }
  | { kind: 'missing' | 'ambiguous' | 'loading' };

// Catalog entries have already passed discovery admission. Pending starts require a recorded project directory, which
// `pendingInside` tests.
export function resolveResponseSession(
  session: string,
  catalog: readonly ResponseSessionTarget[] | null,
  pending: readonly ResponseSessionTarget[],
  inside: (cwd: string) => boolean,
  pendingInside: (cwd: string) => boolean,
): ResponseSessionResolution {
  if (!validTarget(session) || session.startsWith(DRAFT_SESSION_PREFIX)) return { kind: 'missing' };
  const matches = new Map<string, ResponseSessionTarget>();
  for (const source of catalog ?? []) {
    if (source.sessionId === session && (!source.cwd || inside(source.cwd))) matches.set(source.agent, source);
  }
  for (const source of pending) {
    if (source.sessionId === session && source.cwd && pendingInside(source.cwd)) matches.set(source.agent, source);
  }
  if (matches.size > 1) return { kind: 'ambiguous' };
  if (matches.size === 1) return { kind: 'resolved', target: matches.values().next().value! };
  return { kind: catalog === null ? 'loading' : 'missing' };
}

export function pendingResponseSessionAdmitted(
  pending: ResponseSessionTarget,
  catalog: readonly ResponseSessionTarget[],
): boolean {
  const matches = catalog.filter((source) => source.sessionId === pending.sessionId);
  return matches.length === 1 && matches[0].agent === pending.agent;
}
