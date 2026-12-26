// A Windows drive path names a local file. Every other RFC-style scheme names a URI.
const WINDOWS_DRIVE_PATH = /^[a-z]:[\\/]/i;
const URI_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export function isLocalLinkPath(link: string): boolean {
  const written = link.trimStart();
  return WINDOWS_DRIVE_PATH.test(written) || !URI_SCHEME.test(written);
}

export type LinkDestination = { kind: 'url'; url: string } | { kind: 'path' | 'fileCitation'; path: string };
export type LinkOpening = 'integrated' | 'external' | 'default';

export function linkTargetIsHtml(target: string): boolean {
  return /\.html?$/i.test(target);
}

// Explicit browser actions require an authority as written, before URL normalization.
export function webLinkUrl(raw: string): boolean {
  if (!/^https?:\/\/[^\s/\\?#]+(?:[/?#]|$)/i.test(raw) || /[\u0000-\u001f\u007f\\]/.test(raw)) return false;
  try {
    const url = new URL(raw);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname;
  } catch {
    return false;
  }
}

export function parseLinkDestination(raw: unknown): LinkDestination | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.kind === 'url' && typeof value.url === 'string' && webLinkUrl(value.url))
    return { kind: 'url', url: value.url };
  if ((value.kind === 'path' || value.kind === 'fileCitation') && typeof value.path === 'string' && value.path)
    return { kind: value.kind, path: value.path };
  return null;
}

// A parsed target keeps line links local. An HTML path can also contain an encoded colon.
function isLocalLinkTarget(written: string, target: string): boolean {
  return isLocalLinkPath(target) || (linkTargetIsHtml(target) && isLocalLinkPath(written));
}

export function linkBrowserKind(destination: LinkDestination): 'web' | 'html' | null {
  if (destination.kind === 'url') return webLinkUrl(destination.url) ? 'web' : null;
  const target = destination.kind === 'fileCitation' ? destination.path : linkLocation(destination.path).target;
  if (destination.kind === 'path' && !isLocalLinkTarget(destination.path, target)) return null;
  return linkTargetIsHtml(target) ? 'html' : null;
}

export function linkTargetIsMarkdown(target: string): boolean {
  return /\.(?:md|markdown)$/i.test(target);
}

export function linkLocation(href: string): { target: string; from: number; to: number; fragment: string | null } {
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  const hash = href.indexOf('#');
  if (hash >= 0) {
    const written = href.slice(0, hash);
    const target = decode(written);
    const heading = href.slice(hash + 1);
    if (
      (linkTargetIsMarkdown(target) || (isLocalLinkPath(written) && linkTargetIsHtml(target))) &&
      !/^L\d+(?:-L?\d+)?$/.test(heading)
    ) {
      return { target, from: -1, to: -1, fragment: decode(heading) };
    }
  }
  const anchor = /#L(\d+)(?:-L?(\d+))?$/.exec(href) || /:(\d+)(?::\d+)?$/.exec(href);
  const from = anchor ? Number(anchor[1]) - 1 : -1;
  return {
    target: decode(anchor ? href.slice(0, anchor.index) : href),
    from,
    to: anchor && anchor[2] ? Number(anchor[2]) - 1 : from,
    fragment: null,
  };
}

// The file that opening a link names, with no line and no heading. A web address or a heading of the same page gives an
// empty string.
export function linkFilePath(destination: LinkDestination): string {
  if (destination.kind === 'url') return '';
  if (destination.kind === 'fileCitation') return destination.path;
  if (destination.path.startsWith('#')) return '';
  const { target } = linkLocation(destination.path);
  return isLocalLinkTarget(destination.path, target) ? target : '';
}

export interface WebAddressParts {
  before: string;
  host: string;
  after: string;
}

// Characters that show nothing of their own, collapse, or change the direction of the text around them.
const HIDDEN_IN_ADDRESS = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

// Splits a web address around its host, for display. The host is the one the URL parser gives, so a name written before
// an `@` stays outside it, and mixed case or letters outside ASCII show in the parser's form. In the other parts a
// hidden character shows percent-encoded, and the rest stays as written.
export function webAddressParts(url: string): WebAddressParts | null {
  const parts = webLinkUrl(url) ? /^(https?:\/\/)([^/?#]+)(.*)$/is.exec(url) : null;
  if (!parts) return null;
  const [, scheme, authority, rest] = parts;
  const host = authority.lastIndexOf('@') + 1;
  const port = /:\d*$/.exec(authority.slice(host))?.[0] ?? '';
  const shown = (part: string): string => part.replace(HIDDEN_IN_ADDRESS, encodeURIComponent);
  return { before: scheme + shown(authority.slice(0, host)), host: new URL(url).hostname, after: shown(port + rest) };
}

// Shortens long user information before the host, so that it cannot push the host out of a box with a line limit. The
// length counts the escaped form, because one letter outside ASCII can be as wide as many ASCII letters. A lone
// surrogate has no escaped form and stays.
export function shortUserInformation(before: string): string {
  const [, scheme, user] = /^(https?:\/\/)(.*)@$/isu.exec(before) ?? [];
  if (!user) return before;
  const escaped = user.replace(/[^\p{ASCII}\p{Surrogate}]/gu, encodeURIComponent);
  return escaped.length > 32 ? `${scheme}${escaped.slice(0, 24)}\u2026@` : before;
}

// The file and the location that opening a link names, for display. A web address or a heading of the same
// page gives an empty string. A relative path stays relative.
export function linkPathText(destination: LinkDestination): string {
  const target = linkFilePath(destination);
  if (!target) return '';
  // A backslash separates folders in a Windows drive path. In any other path it can be part of a name.
  const shown = (path: string): string => (WINDOWS_DRIVE_PATH.test(path) ? path.replace(/\\/g, '/') : path);
  if (destination.kind !== 'path') return shown(target);
  const { from, to, fragment } = linkLocation(destination.path);
  if (fragment) return `${shown(target)}#${fragment}`;
  if (from < 0) return shown(target);
  return `${shown(target)}:${from + 1}${to === from ? '' : `-${to + 1}`}`;
}
