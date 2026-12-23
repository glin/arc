// Which keys a press means on each platform, and how a key is written for the reader.
export interface ModifierPress {
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export interface KeyPress extends ModifierPress {
  key: string;
  altKey?: boolean;
  shiftKey?: boolean;
}

export function isMac(platform: string): boolean {
  return /^Mac/.test(platform || '');
}

// Command alone on a Mac, and Control alone elsewhere.
export function primaryModifier(event: ModifierPress, platform: string): boolean {
  return isMac(platform) ? Boolean(event.metaKey) && !event.ctrlKey : Boolean(event.ctrlKey) && !event.metaKey;
}

// The modifier of undo, redo and line cut and copy. Command alone on a Mac, and Control or Meta elsewhere.
export function editingModifier(event: ModifierPress, platform: string): boolean {
  return isMac(platform) ? primaryModifier(event, platform) : Boolean(event.ctrlKey || event.metaKey);
}

// A click with Control or Command held opens beside, on every platform.
export function opensBeside(event: ModifierPress): boolean {
  return Boolean(event.ctrlKey || event.metaKey);
}

// Control+P and Control+F move the caret in a Mac text box.
export function isCaretKey(event: KeyPress, platform: string): boolean {
  return (
    isMac(platform) &&
    Boolean(event.ctrlKey) &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    /^[pf]$/i.test(event.key)
  );
}

// Shift+F10 opens a context menu. Chromium sends `contextmenu` for it on Windows and Linux and not on a Mac.
export function isMenuKey(event: KeyPress, platform: string): boolean {
  return (
    isMac(platform) &&
    event.key === 'F10' &&
    Boolean(event.shiftKey) &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

// Rewrites the keys in product words for a Mac. Pass only words Arc wrote, never a session or file name.
export function keyText(words: string, platform: string): string {
  if (!isMac(platform)) return words;
  return words
    .replaceAll('Ctrl and Enter', '\u2318Enter')
    .replaceAll('Ctrl+N', '\u2318N')
    .replace(/Shift(?:\+| and )Enter/g, '\u21e7Enter');
}
