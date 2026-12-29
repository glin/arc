import { formatTokens, wholePercent } from './tokens.ts';

export interface CacheHitDetail {
  percent: number;
  warning: boolean;
  requestScale?: [requests: number, averageInput: number];
}

export interface CacheHitText {
  cached: string;
  requestScale: string | null;
}

function detailedTokens(tokens: number): string {
  return tokens < 10_000 ? Math.round(tokens).toLocaleString('en-US') : formatTokens(tokens);
}

export function cacheHitText(detail: CacheHitDetail): CacheHitText {
  let requestScale: string | null = null;
  if (detail.requestScale) {
    const [requests, averageInput] = detail.requestScale;
    requestScale = `${requests} request${requests === 1 ? '' : 's'} · ${detailedTokens(averageInput)} avg input`;
  }
  return {
    cached: `${detail.percent}% cached`,
    requestScale,
  };
}

export function formatCacheHitDetail(detail: CacheHitDetail): string {
  const text = cacheHitText(detail);
  const facts = [text.cached, text.requestScale].filter((part) => part !== null);
  return ` (${facts.join(' · ')})`;
}

// One half of a line count, as the reader sees it: the sign, the number, and which of the two
// tones draws it.
export interface DiffHalf {
  tone: 'add' | 'del';
  text: string;
}

// Omit zero line-count halves. An addition-only count reads +4, and a count with no changes has no halves.
// Shared figures, detail headings and copied counts use this formatting. Accessible names state the same nonzero halves in words.
export function diffHalves(added: number | undefined, removed: number | undefined): DiffHalf[] {
  const halves: DiffHalf[] = [];
  if ((added ?? 0) > 0) {
    halves.push({ tone: 'add', text: `+${added}` });
  }
  if ((removed ?? 0) > 0) {
    halves.push({ tone: 'del', text: `−${removed}` });
  }
  return halves;
}

// Shared metric names for subagent figures on both sides of the host/browser message boundary.
export type AgentFigureMetric = 'cost' | 'commits' | 'files' | 'tokens' | 'duration' | 'rate';

// The rules that mark a subagent's dollars with the warning sign.
export type AgentFigureWarning = 'cache-expiry' | 'cache-write' | 'low-cache';

// Shared subagent figure fields, excluding the detail record. AgentFigure and WireAgentFigure extend this interface.
// The host record uses StatDetailList. The browser record uses Record<string, unknown> for commit and file rows.
// StatDetailList lacks an index signature, so it cannot share the browser record type.
export interface AgentFigureFacts {
  metric: AgentFigureMetric;
  compactLabel: string;
  name?: string;
  added?: number;
  removed?: number;
  // The figure's record as one run of text, which the popover reads where it has no list to draw.
  detail?: string;
  // What the record's rows are filtered to, where it draws the card's own rows. One array
  // stands behind the card body and both popovers, so a press in any of them opens the same
  // editor tab.
  paths?: string[];
  // Captured identities distinguish files whose display paths match. Rows without identity use paths.
  fileIdentities?: string[];
  shas?: string[];
  warnings?: readonly AgentFigureWarning[];
}

// The head of a Context popover and the bar under it. The prompt box meter and the context chips draw it.
export interface ContextHeadView {
  value: string;
  // The figure's hover, and the words a screen reader adds to the figure.
  title: string;
  spoken: string;
  // The hover of the word Context, which a screen reader also reads. The meter has none.
  when?: string;
  // Absent without a known window.
  bar?: { used: number; capacity: number; limit: number | null; about: string };
}

// The figure of a context level in a known window. The caveat follows the exact count.
export function contextFigure(
  used: number,
  capacity: number,
  caveat = '',
): Pick<ContextHeadView, 'value' | 'title' | 'spoken'> {
  const tokens = `${used.toLocaleString('en-US')} of ${capacity.toLocaleString('en-US')} tokens${caveat && `. ${caveat}`}`;
  const percent = wholePercent(used / capacity);
  return {
    value: `${percent}% of ${formatTokens(capacity)} (${formatTokens(used)})`,
    title: `${percent}% of the context window used, ${tokens}`,
    spoken: `, ${tokens}`,
  };
}

// A context chip's level. The panel words the head from it, so the payload carries no copy of the figure's sentences.
export interface ContextReading {
  used: number;
  // Absent without a known window.
  window?: number;
  when: string;
}

export function contextReadingHead({ used, window, when }: ContextReading): ContextHeadView {
  if (window) return { ...contextFigure(used, window), when, bar: { used, capacity: window, limit: null, about: '' } };
  const exact = `${used.toLocaleString('en-US')} tokens`;
  return { value: formatTokens(used), title: exact, spoken: `, ${exact}`, when };
}
