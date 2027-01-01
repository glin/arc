import { summaryMark } from './icons.ts';
import { opensBeside } from '../domain/keys.ts';
import type { PanelToHost } from './protocol.ts';
import { jumpRequest } from './turnjump.ts';
import {
  isLocalLinkPath,
  webLinkUrl,
  linkBrowserKind,
  linkFilePath,
  linkPathText,
  webAddressParts,
  type LinkDestination,
} from '../domain/link-path.ts';
import { parseSessionLink, sessionLinkContext, sessionLinkName } from '../domain/session-link.ts';

export interface SummaryWords {
  codeCopy: string;
  codeCopied: string;
}

export interface SummaryOptions {
  post(message: PanelToHost): void;
  words: SummaryWords;
  sessionId?: string;
  turnKey?: string;
}

export interface DisclosureSnapshot {
  open: Map<string, boolean>;
  focus: ({ key: string } & ControlPlace) | null;
}

function disclosureKeys(root: HTMLElement): Map<HTMLDetailsElement, string> {
  const keys = new Map<HTMLDetailsElement, string>();
  const counts = new Map<string, number>();
  for (const details of root.querySelectorAll<HTMLDetailsElement>('details')) {
    const parent = details.parentElement?.closest('details');
    const heading =
      details.firstElementChild?.getAttribute('data-disclosure-heading') ?? details.firstElementChild?.innerHTML ?? '';
    const key = `${parent ? keys.get(parent) : ''}/${JSON.stringify(heading)}`;
    keys.set(details, key);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // Repeated headings cannot establish which disclosure survived a refresh.
  for (const [details, key] of keys) {
    const parent = details.parentElement?.closest('details');
    if (counts.get(key)! > 1 || (parent && !keys.has(parent))) keys.delete(details);
  }
  return keys;
}

function focusSignature(node: Element): string {
  return JSON.stringify([
    node.tagName,
    node.getAttribute('data-link'),
    node.getAttribute('data-link-kind'),
    node.getAttribute('data-image'),
    node.getAttribute('data-visualization'),
    node.className,
    node.tagName === 'SUMMARY' ? (node.getAttribute('data-disclosure-heading') ?? node.innerHTML) : '',
  ]);
}

// Where a control stands among the controls of `root` that look the same.
export interface ControlPlace {
  signature: string;
  index: number;
}

const controlPeers = (root: HTMLElement, signature: string): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>('summary, a, button')).filter(
    (node) => focusSignature(node) === signature,
  );

export function controlPlace(root: HTMLElement, control: Element): ControlPlace {
  const signature = focusSignature(control);
  return { signature, index: controlPeers(root, signature).indexOf(control as HTMLElement) };
}

export function controlAt(root: HTMLElement, place: ControlPlace): HTMLElement | undefined {
  return controlPeers(root, place.signature)[place.index];
}

export function captureDisclosures(root: HTMLElement): DisclosureSnapshot {
  const open = new Map<string, boolean>();
  let focus: DisclosureSnapshot['focus'] = null;
  for (const [details, key] of disclosureKeys(root)) {
    open.set(key, details.open);
    const active = root.ownerDocument.activeElement;
    if (active && details.contains(active) && active.closest('details') === details) {
      focus = { key, ...controlPlace(details, active) };
    }
  }
  return { open, focus };
}

export function restoreDisclosures(root: HTMLElement, snapshot: DisclosureSnapshot): void {
  for (const [details, key] of disclosureKeys(root)) {
    details.open = snapshot.open.get(key) ?? false;
    if (snapshot.focus?.key === key && root.ownerDocument.activeElement === root.ownerDocument.body) {
      controlAt(details, snapshot.focus)?.focus({ preventScroll: true });
    }
  }
}

// The caller names the element type matched by its fixed selector.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
function closestWithin<T extends Element>(root: HTMLElement, target: EventTarget | null, selector: string): T | null {
  const element = target instanceof Element ? target.closest<T>(selector) : null;
  return element && root.contains(element) ? element : null;
}

// Gives a file link a panel hint that names its file, and a web link one that gives its address, unless its words
// already do.
function showLinkTarget(link: HTMLAnchorElement, href: string, destination: LinkDestination): void {
  const address = destination.kind === 'url' ? webAddressParts(destination.url) : null;
  const text = address ? address.before + address.host + address.after : linkPathText(destination);
  if (!text) return;
  const citation = destination.kind === 'fileCitation';
  const title = link.getAttribute('title');
  // An element with a panel hint has no native title.
  link.removeAttribute('title');
  // A literal citation's title is its path, and its accessible name already holds the path.
  const written = !citation && title && title !== text && title !== href ? title : '';
  const words = (link.textContent || '').trim();
  const repeated = words === text || words === href || (citation && words === link.getAttribute('aria-label'));
  if (repeated && !written) return;
  link.dataset.hint = text;
  link.dataset.hintKind = address ? 'address' : 'name';
  if (!address) link.dataset.hintFile = linkFilePath(destination);
  if (written) link.dataset.hintDetail = written;
  link.dataset.hintDescription = citation ? '' : written ? `${text} ${written}` : text;
}

export function enhanceSummary(root: HTMLElement, options: SummaryOptions): () => void {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  for (const pre of Array.from(root.querySelectorAll('pre'))) {
    const wrap = root.ownerDocument.createElement('div');
    wrap.className = 'codeblock';
    pre.parentNode?.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    const button = root.ownerDocument.createElement('button');
    button.className = 'copy';
    button.textContent = options.words.codeCopy;
    wrap.appendChild(button);
  }
  for (const summary of root.querySelectorAll('summary')) {
    if (!summary.querySelector(':scope > .foldmark')) summary.prepend(summaryMark(root.ownerDocument));
  }
  for (const link of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[data-link]'))) {
    const href = link.dataset.link || '';
    const sessionLink = parseSessionLink(href);
    if (sessionLink.kind !== 'other') {
      link.dataset.vscodeContext = JSON.stringify(sessionLinkContext(href));
      link.setAttribute('aria-label', sessionLinkName(sessionLink, link.textContent || ''));
      continue;
    }
    const inTable = !!link.closest('table');
    const webLink = /^https?:/i.test(href.trimStart());
    const destination: LinkDestination =
      link.dataset.linkKind === 'file-citation'
        ? { kind: 'fileCitation', path: href }
        : webLinkUrl(href)
          ? { kind: 'url', url: href }
          : { kind: 'path', path: href };
    const browserKind = linkBrowserKind(destination);
    const source =
      isLocalLinkPath(href) && options.sessionId && options.turnKey
        ? {
            session: options.sessionId,
            key: options.turnKey,
          }
        : {};
    link.dataset.vscodeContext = JSON.stringify({
      webviewSection: webLink ? 'arcTableLink' : 'arcLink',
      link: link.dataset.link,
      ...(link.dataset.linkKind === 'file-citation' ? { destination } : {}),
      ...(browserKind ? { arcLinkBrowser: browserKind } : {}),
      ...(webLink ? { session: '', key: '', arcSelection: false, arcTurn: false, arcComments: false } : {}),
      ...(inTable || webLink ? { arcCopyLink: true } : {}),
      ...source,
      preventDefaultContextMenuItems: true,
    });
    showLinkTarget(link, href, destination);
  }

  const armMenu = (event: MouseEvent) => {
    const link = closestWithin<HTMLAnchorElement>(root, event.target, 'a[data-link]');
    if (!link) return;
    const context = JSON.parse(link.dataset.vscodeContext || '{}');
    if (!context.arcLinkBrowser) return;
    const raw = link.dataset.link || '';
    const destination: LinkDestination =
      link.dataset.linkKind === 'file-citation'
        ? { kind: 'fileCitation', path: raw }
        : webLinkUrl(raw)
          ? { kind: 'url', url: raw }
          : { kind: 'path', path: raw };
    const token = Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) =>
      word.toString(16).padStart(8, '0'),
    ).join('');
    link.dataset.vscodeContext = JSON.stringify({ ...context, linkMenuToken: token, linkDestination: destination });
    options.post({ type: 'armLinkMenu', token, destination });
  };
  root.addEventListener('contextmenu', armMenu);

  const activate = (event: MouseEvent) => {
    const copy = closestWithin<HTMLButtonElement>(root, event.target, 'button.copy');
    if (copy) {
      event.stopPropagation();
      const pre = copy.parentElement?.querySelector('pre');
      options.post({ type: 'copy', text: pre?.textContent || '' });
      copy.textContent = options.words.codeCopied;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (copy.isConnected) {
          copy.textContent = options.words.codeCopy;
        }
      }, 1200);
      timers.add(timer);
      return;
    }
    const visualization = closestWithin<HTMLButtonElement>(root, event.target, 'button[data-visualization]');
    if (visualization) {
      event.preventDefault();
      event.stopPropagation();
      options.post({ type: 'openVisualization', path: visualization.dataset.visualization || '' });
      return;
    }
    const image = closestWithin<HTMLButtonElement>(root, event.target, 'button[data-image]');
    if (image) {
      event.preventDefault();
      event.stopPropagation();
      options.post({
        type: 'openImage',
        path: image.dataset.image || '',
        beside: opensBeside(event),
      });
      return;
    }
    const link = closestWithin<HTMLAnchorElement>(root, event.target, 'a[data-link]');
    if (!link) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const target = parseSessionLink(link.dataset.link || '');
    if (target.kind === 'session') {
      options.post({
        type: 'showSession',
        session: target.session,
        responseLink: true,
        ...(target.turn ? { turn: { ...target.turn, request: jumpRequest() } } : {}),
      });
    } else if (target.kind === 'other') {
      if (link.dataset.linkKind === 'file-citation') {
        options.post({
          type: 'openLink',
          destination: { kind: 'fileCitation', path: link.dataset.link || '' },
          beside: opensBeside(event),
        });
      } else {
        options.post({ type: 'openLink', href: link.dataset.link || '', beside: opensBeside(event) });
      }
    }
  };
  root.addEventListener('click', activate);
  return () => {
    root.removeEventListener('click', activate);
    root.removeEventListener('contextmenu', armMenu);
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.clear();
  };
}
