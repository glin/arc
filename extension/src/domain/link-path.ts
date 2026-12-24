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

export function linkBrowserKind(destination: LinkDestination): 'web' | 'html' | null {
  if (destination.kind === 'url') return webLinkUrl(destination.url) ? 'web' : null;
  // Keep line suffixes aligned with linkLocation.
  const target =
    destination.kind === 'fileCitation'
      ? destination.path
      : destination.path.replace(/#L\d+(?:-L?\d+)?$|:\d+(?::\d+)?$/, '');
  if (destination.kind === 'path' && !isLocalLinkPath(target)) return null;
  return linkTargetIsHtml(target) ? 'html' : null;
}

export function linkTargetIsMarkdown(target: string): boolean {
  return /\.(?:md|markdown)$/i.test(target);
}

export function linkLocation(href: string): { target: string; from: number; to: number; fragment: string | null } {
  const decodePath = (value: string): string => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  const hash = href.indexOf('#');
  const beforeHash = hash >= 0 ? decodePath(href.slice(0, hash)) : '';
  if (hash >= 0 && linkTargetIsMarkdown(beforeHash)) {
    let fragment = href.slice(hash + 1);
    if (!/^L\d+(?:-L?\d+)?$/.test(fragment)) {
      try {
        fragment = decodeURIComponent(fragment);
      } catch {
        // A malformed escape remains part of the requested heading.
      }
      return { target: beforeHash, from: -1, to: -1, fragment };
    }
  }
  // Keep line suffixes aligned with linkBrowserKind.
  const anchor = /#L(\d+)(?:-L?(\d+))?$/.exec(href) || /:(\d+)(?::\d+)?$/.exec(href);
  const from = anchor ? Number(anchor[1]) - 1 : -1;
  return {
    target: decodePath(anchor ? href.slice(0, anchor.index) : href),
    from,
    to: anchor && anchor[2] ? Number(anchor[2]) - 1 : from,
    fragment: null,
  };
}

// The file and the location that opening a link names, for display. A web address or a heading of the same
// page gives an empty string. A relative path stays relative.
export function linkPathText(destination: LinkDestination): string {
  if (destination.kind === 'url') return '';
  // A backslash separates folders in a Windows drive path. In any other path it can be part of a name.
  const shown = (path: string): string => (WINDOWS_DRIVE_PATH.test(path) ? path.replace(/\\/g, '/') : path);
  if (destination.kind === 'fileCitation') return shown(destination.path);
  if (destination.path.startsWith('#')) return '';
  const { target, from, to, fragment } = linkLocation(destination.path);
  // The parsed target is checked, because `README.md:42` as written reads as a URI scheme.
  if (!target || !isLocalLinkPath(target)) return '';
  if (fragment) return `${shown(target)}#${fragment}`;
  if (from < 0) return shown(target);
  return `${shown(target)}:${from + 1}${to === from ? '' : `-${to + 1}`}`;
}
