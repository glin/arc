import { actionable, element } from './dom.ts';
import { BOOKMARK_WORDS } from '../view/bookmarks.ts';
import type { UsageOlderRequest } from '../view/panel-usage-keys.ts';
import type { PanelDiagnosis, PanelOlderHistory, PanelSessionRow, PanelToHost } from './protocol.ts';

type HistoryControl = NonNullable<PanelOlderHistory>;

interface HistoryOptions {
  document: Document;
  sendToHost(message: PanelToHost): void;
  // Hears what asked for older turns, once for each request sent.
  onOlderRequest(source: UsageOlderRequest): void;
  hidden: ReadonlySet<string>;
  hiddenEmpty: string;
  startFirstProject(): void;
  observe(
    target: Element,
    callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit,
  ): IntersectionObserver | null;
}

export interface HistoryOwner {
  footers(control: PanelOlderHistory): Node[];
  drawn(nodes: readonly Node[]): void;
  readonly firstProjectButton: HTMLButtonElement;
  empty(diagnosis: PanelDiagnosis | null, sessions: readonly PanelSessionRow[], firstProject: boolean): Node[];
}

const OLDER_PREFETCH_MARGIN = '100% 0px';

export function createHistoryOwner(options: HistoryOptions): HistoryOwner {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) =>
    element(options.document, tag, className, text);
  const box = el('div', 'empty');
  const message = el('p');
  const firstProjectButton = el('button', 'first-project-new', 'New session');
  firstProjectButton.type = 'button';
  firstProjectButton.setAttribute('aria-haspopup', 'dialog');
  firstProjectButton.setAttribute('aria-controls', 'launcher');
  firstProjectButton.setAttribute('aria-expanded', 'false');
  firstProjectButton.addEventListener('click', options.startFirstProject);
  let footerPrint: string | null = null;
  let footerNodes: Node[] = [];
  let olderSeen: string | null = null;
  let olderObserver: IntersectionObserver | null = null;
  let olderControl: HistoryControl | null = null;
  let olderNode: HTMLElement | null = null;
  const controls = new WeakMap<Node, HistoryControl>();

  const sendOlderRequest = (control: HistoryControl, source: UsageOlderRequest) => {
    if (!control.session || !control.token) {
      return;
    }
    olderSeen = control.token;
    options.onOlderRequest(source);
    options.sendToHost({ type: 'loadOlder', session: control.session, token: control.token });
  };
  const askForOlder = (control: HistoryControl | null) => {
    if (!control?.auto || !control.token || !control.session || olderSeen === control.token) {
      return;
    }
    sendOlderRequest(control, 'auto');
  };
  const forgetOlder = () => {
    olderControl = null;
    olderNode = null;
    olderObserver?.disconnect();
  };
  const watchOlder = (node: HTMLElement, control: HistoryControl) => {
    olderControl = control;
    if (!olderObserver) {
      olderObserver = options.observe(
        node,
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              askForOlder(olderControl);
            }
          }
        },
        { rootMargin: OLDER_PREFETCH_MARGIN, threshold: 0 },
      );
    }
    if (!olderObserver) {
      return;
    }
    olderObserver.disconnect();
    if (control.auto) {
      olderObserver.observe(node);
    }
  };
  const olderRow = (control: HistoryControl): HTMLElement => {
    const name = control.name || control.label;
    if (control.kind !== 'load' && control.kind !== 'retry') {
      const note = el('div', 'deeper-note', control.label);
      actionable(note, name === control.label ? null : name, 'olderHistory');
      note.tabIndex = -1;
      note.setAttribute('role', 'status');
      return note;
    }
    const button = el('button', 'deeper', control.label);
    actionable(button, name === control.label ? null : name, 'olderHistory', () => sendOlderRequest(control, 'press'));
    controls.set(button, control);
    return button;
  };
  return {
    footers(control) {
      const print = JSON.stringify(
        control && [
          control.kind,
          control.label,
          control.name,
          control.auto,
          control.token,
          control.session,
          control.gap,
          control.newest?.label,
        ],
      );
      if (print === footerPrint) return footerNodes;
      footerPrint = print;
      const row = control && olderRow(control);
      if (row && control.gap !== undefined) {
        const gap = el('div', 'gaprow');
        gap.append(el('span', 'deeper-note', BOOKMARK_WORDS.gap), ' ', row);
        footerNodes = control.newest ? [gap, olderRow(control.newest)] : [gap];
      } else {
        footerNodes = row ? [row] : [];
      }
      return footerNodes;
    },
    drawn(nodes) {
      const node = nodes.find((candidate) => controls.has(candidate)) as HTMLElement | undefined;
      if (!node) {
        forgetOlder();
      } else if (node !== olderNode) {
        olderNode = node;
        watchOlder(node, controls.get(node)!);
      }
    },
    firstProjectButton,
    empty(diagnosis, sessions, firstProject) {
      const allHidden = sessions.length > 0 && sessions.every((session) => options.hidden.has(session.id));
      if (allHidden) {
        box.removeAttribute('role');
        box.removeAttribute('aria-live');
        box.removeAttribute('aria-atomic');
      } else {
        box.setAttribute('role', 'status');
        box.setAttribute('aria-live', 'polite');
        box.setAttribute('aria-atomic', 'true');
      }
      const text = allHidden ? options.hiddenEmpty : diagnosis?.message;
      if (text === undefined) {
        message.remove();
      } else {
        if (message.textContent !== text) message.textContent = text;
        if (!message.parentNode) box.append(message);
      }
      return firstProject && diagnosis && !allHidden ? [box, firstProjectButton] : [box];
    },
  };
}
