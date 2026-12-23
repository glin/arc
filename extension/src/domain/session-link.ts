import { ARC_IDENTITY } from './identity';
import { DRAFT_SESSION_PREFIX } from './labels';

export type SessionLink = { kind: 'other' } | { kind: 'invalid' } | { kind: 'session'; session: string };

function validTarget(session: string): boolean {
  return session.length > 0 && !/[\s\u0000-\u001f\u007f-\u009f\\/?#]/u.test(session);
}

export function parseSessionLink(href: string): SessionLink {
  const written = href.trimStart();
  const scheme = ARC_IDENTITY.sessionScheme;
  if (written.slice(0, scheme.length).toLowerCase() !== scheme) return { kind: 'other' };
  try {
    const session = decodeURIComponent(written.slice(scheme.length));
    return validTarget(session) ? { kind: 'session', session } : { kind: 'invalid' };
  } catch {
    return { kind: 'invalid' };
  }
}

// Percent-encodes every character outside ASCII letters, digits, hyphen, underscore, period, and tilde.
export function formatSessionLink(session: string): string | null {
  if (!validTarget(session)) return null;
  try {
    const encoded = encodeURIComponent(session).replace(
      /[!'()*]/g,
      (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
    );
    return ARC_IDENTITY.sessionScheme + encoded;
  } catch {
    return null;
  }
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
