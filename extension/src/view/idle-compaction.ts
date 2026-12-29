// The two VS Code settings that decide when Arc compacts an idle session. The extension reads them and sends them
// with every render and after each setting change. The Settings dialog draws them from those values.

import { formatTokens } from './tokens.ts';

export interface AutoCompactSettings {
  whenIdle: boolean;
  idleMinimum: number;
}

export type AutoCompactKey = keyof AutoCompactSettings;

export const DEFAULT_AUTO_COMPACT: AutoCompactSettings = {
  // Whether sessions without a choice of their own compact shortly before their prompt cache expires.
  whenIdle: false,
  // The smallest context, in tokens, that Arc compacts in an idle session.
  idleMinimum: 150_000,
};

// The lowest value of the minimum context setting. A smaller session loses detail and becomes little smaller.
export const IDLE_COMPACT_MINIMUM_FLOOR = 50_000;

const IDLE_MINIMUMS: readonly number[] = [100_000, 150_000, 200_000, 300_000];

// The smallest context that Arc compacts. VS Code reports a limit of a setting to the reader and still passes the value.
export function idleCompactMinimum(setting: unknown): number {
  return typeof setting === 'number' && Number.isFinite(setting)
    ? Math.max(IDLE_COMPACT_MINIMUM_FLOOR, Math.round(setting))
    : DEFAULT_AUTO_COMPACT.idleMinimum;
}

export function autoCompactSettings(raw: unknown): AutoCompactSettings {
  const record = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    whenIdle: typeof record.whenIdle === 'boolean' ? record.whenIdle : DEFAULT_AUTO_COMPACT.whenIdle,
    idleMinimum: idleCompactMinimum(record.idleMinimum),
  };
}

export function isIdleMinimum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= IDLE_COMPACT_MINIMUM_FLOOR;
}

export const AUTO_COMPACT_WORDS = {
  names: { whenIdle: 'Compact when idle', idleMinimum: 'From context size' } satisfies Record<AutoCompactKey, string>,
  off: 'Off',
  on: 'On',
  offHint: 'Idle compaction is off by default. The agent still compacts at its own limit.',
  onHint:
    'Arc compacts a session shortly before its prompt cache expires, if you are away. The agent still compacts at its own limit.',
  sizeHint: 'Arc leaves a smaller idle session as it is.',
} as const;

export interface AutoCompactChoice<T> {
  value: T;
  label: string;
  hint: string;
}

export const WHEN_IDLE_CHOICES: readonly AutoCompactChoice<boolean>[] = [
  { value: false, label: AUTO_COMPACT_WORDS.off, hint: AUTO_COMPACT_WORDS.offHint },
  { value: true, label: AUTO_COMPACT_WORDS.on, hint: AUTO_COMPACT_WORDS.onHint },
];

// The sizes the dialog offers. A size in use that is not among them gets a place of its own, in number order.
export function idleMinimumChoices(current: number): AutoCompactChoice<number>[] {
  const sizes = IDLE_MINIMUMS.includes(current) ? IDLE_MINIMUMS : [...IDLE_MINIMUMS, current];
  return [...sizes]
    .sort((left, right) => left - right)
    .map((value) => ({ value, label: formatTokens(value), hint: AUTO_COMPACT_WORDS.sizeHint }));
}

// Save one setting. Report a refused write because the dialog selects a choice only after the saved setting returns.
export function saveAutoCompact(
  save: () => PromiseLike<void>,
  change: AutoCompactChange,
  tell: (message: string) => void,
) {
  return Promise.resolve()
    .then(save)
    .then(
      () => undefined,
      () => {
        const value =
          change.key === 'idleMinimum' ? formatTokens(change.value) : AUTO_COMPACT_WORDS[change.value ? 'on' : 'off'];
        tell(
          `Arc: The ${AUTO_COMPACT_WORDS.names[change.key]} setting did not change to ${value}. Arc keeps the current value.`,
        );
      },
    );
}

export type AutoCompactChange = { key: 'whenIdle'; value: boolean } | { key: 'idleMinimum'; value: number };
