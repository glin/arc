// The texts that the response of a card draws, and the Markdown that Copy Response copies from them. The panel draws the
// texts that `responseTexts` chooses. A saved page draws the list of replies itself, in `SavedResponse`.

import type { ResponseTexts } from './timeline-layout.ts';

interface ReplyEntry {
  id: string;
  part: string;
}

interface RowEntry {
  kind: string;
  id?: string;
  messageKind?: string;
}

interface DrawnCard<Reply extends ReplyEntry, Row extends RowEntry> {
  replies?: readonly Reply[];
  activity?: readonly Row[];
  summaryHtml?: string;
}

interface TextCard {
  replies?: readonly ReplyEntry[];
  saidMessages?: readonly { id: string; text: string }[];
  summary: string;
}

// The id of a response that no list holds.
const LONE_RESPONSE = 'summary';

// A Markdown rule, so the end of each copied text stays visible.
const BETWEEN_TEXTS = '\n\n---\n\n';

// What the response draws: the newest reply on top, and under it the earlier texts that the setting names, newest first.
// `top` is absent when the card lists no replies. Without any reply, the messages stay in Activity. So does an answer that
// is no reply, such as a repeated notice, under every value.
export function responseTexts<Reply extends ReplyEntry, Row extends RowEntry>(
  card: DrawnCard<Reply, Row>,
  shown: ResponseTexts,
): { top?: Reply; earlier: Row[] } {
  const top = card.replies?.at(-1);
  if (shown === 'latest' || (!top && !card.summaryHtml)) return { top, earlier: [] };
  const listed = new Set(card.replies?.map((reply) => reply.id));
  const earlier = (card.activity ?? []).filter(
    (row) =>
      row.kind === 'message' &&
      row.id !== top?.id &&
      (listed.has(row.id ?? '') || (shown === 'replies-and-messages' && row.messageKind === 'commentary')),
  );
  return { top, earlier: earlier.reverse() };
}

// The ids of the texts that the response draws, in the drawn order. A saved page draws every listed reply, oldest first,
// and does not read the setting.
export function idsInResponse(card: DrawnCard<ReplyEntry, RowEntry>, shown: ResponseTexts | 'saved-page'): string[] {
  if (shown === 'saved-page' && card.replies?.length) return card.replies.map((reply) => reply.id);
  const { top, earlier } = responseTexts(card, shown === 'saved-page' ? 'latest' : shown);
  return [top?.id ?? LONE_RESPONSE, ...earlier.flatMap((row) => row.id ?? [])];
}

// The Markdown of the replies and messages of a card.
export function textsOf(card: TextCard): { id: string; text: string }[] {
  const response = card.replies?.find((reply) => reply.part === 'summary')?.id ?? LONE_RESPONSE;
  return [...(card.saidMessages ?? []), ...(card.summary ? [{ id: response, text: card.summary }] : [])];
}

// The Markdown that Copy Response copies: every text that the response draws, in the drawn order. A lone text is exact.
export function responseMarkdown(
  card: TextCard & DrawnCard<ReplyEntry, RowEntry>,
  shown: ResponseTexts | 'saved-page',
): string {
  const texts = new Map(textsOf(card).map(({ id, text }) => [id, text]));
  return idsInResponse(card, shown)
    .map((id) => texts.get(id) ?? '')
    .filter((text) => text.trim())
    .join(BETWEEN_TEXTS);
}

// Whether the response draws a text. Every listed reply holds one, so the answer is the same for each Response setting.
export function hasResponseText(card: { summary?: string; replies?: readonly unknown[] }): boolean {
  return !!card.replies?.length || (typeof card.summary === 'string' && card.summary.trim() !== '');
}
