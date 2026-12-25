import { linkFileIcon } from '../view/fileicons.ts';
import type { CardIcon } from './payload-contracts.ts';
import { MAX_LINK_ICON_PATH, type LinkIconAnswer } from './protocol.ts';

export interface LinkIcons {
  // Asks the host for the file icon theme's icon, once for each path.
  ask(path: string): void;
  // Keeps the host's answer. False for a path that this page has not asked about since the last theme change.
  answer(path: string, icon: LinkIconAnswer | null): boolean;
  // The theme's icon, or the letter badge while no answer holds one.
  icon(path: string): CardIcon | null;
  forget(): void;
}

export function createLinkIcons(post: (path: string) => void): LinkIcons {
  // A path that waits for its answer holds null, as a path that the theme has no icon for does.
  const answers = new Map<string, LinkIconAnswer | null>();
  return {
    ask(path) {
      if (!path || path.length > MAX_LINK_ICON_PATH || answers.has(path)) return;
      answers.set(path, null);
      post(path);
    },
    answer(path, icon) {
      if (!answers.has(path)) return false;
      answers.set(path, icon);
      return true;
    },
    icon: (path) => linkFileIcon(path, answers.get(path) ?? null),
    forget() {
      answers.clear();
    },
  };
}
