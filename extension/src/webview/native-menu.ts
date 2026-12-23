import { h } from 'preact';
import { isMenuKey } from '../domain/keys.ts';

// The shared three-dot artwork for native action menus.
export function nativeMenuIcon() {
  return h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, [
    h('circle', { cx: '3', cy: '8', r: '1.6' }),
    h('circle', { cx: '8', cy: '8', r: '1.6' }),
    h('circle', { cx: '13', cy: '8', r: '1.6' }),
  ]);
}

// The downward chevron on a control that opens a menu, from the VS Code codicon `chevron-down`.
export function menuCaretIcon() {
  return h(
    'svg',
    { class: 'menucaret', viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true', focusable: 'false' },
    h('path', {
      d: 'M3.14598 5.85423L7.64598 10.3542C7.84098 10.5492 8.15798 10.5492 8.35298 10.3542L12.853 5.85423C13.048 5.65923 13.048 5.34223 12.853 5.14723C12.658 4.95223 12.341 4.95223 12.146 5.14723L7.99998 9.29323L3.85398 5.14723C3.65898 4.95223 3.34198 4.95223 3.14698 5.14723C2.95198 5.34223 2.95098 5.65923 3.14598 5.85423Z',
    }),
  );
}

let pendingFocus: AbortController | null = null;

export function pressNativeMenu(event: MouseEvent) {
  openNativeMenu(event.currentTarget as HTMLElement);
}

// Shift+F10 on a focused session card or turn heading, for the platform whose browser sends no `contextmenu` for it.
export function openMenuFromKey(event: KeyboardEvent, platform: string) {
  if (event.defaultPrevented || !isMenuKey(event, platform)) return;
  const target = (event.target as Element | null)?.closest<HTMLElement>('.railcard, .cardheading > button.head');
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  openNativeMenu(target);
}

// Open the native menu at a control's bottom-left corner.
function openNativeMenu(target: HTMLElement) {
  const document = target.ownerDocument;
  const window = document.defaultView;
  pendingFocus?.abort();
  if (window) {
    const pending = new AbortController();
    pendingFocus = pending;
    const clear = () => {
      pending.abort();
      if (pendingFocus === pending) pendingFocus = null;
    };
    // The host returns focus to the webview document after closing a native menu.
    window.addEventListener(
      'focus',
      () => {
        const active = document.activeElement;
        clear();
        if (target.isConnected && (!active || active === document.body || active === document.documentElement)) {
          target.focus({ preventScroll: true });
        }
      },
      { once: true, signal: pending.signal },
    );
    document.addEventListener('pointerdown', clear, { capture: true, signal: pending.signal });
    document.addEventListener('keydown', clear, { capture: true, signal: pending.signal });
  }
  const rect = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left,
      clientY: rect.bottom,
    }),
  );
}
