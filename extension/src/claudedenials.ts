import { activityDetail } from './activitydetail';
import { shortenTo } from './domain/text';

// The calls that Claude blocked in one run. A result lists them without a reason, and the worker's transcript
// records the reason. Both are vendor data, so no form of either throws.

const CALLS = 8;
const TOOL_CHARS = 100;
const TEXT_CHARS = 300;
const FIELD_BYTES = 6 * 1024;
const ELLIPSIS = '…';

export interface ClaudeBlockedCall {
  // The call's `tool_use_id`, which finds its record in the transcript.
  id: string | null;
  tool: string;
  operation: string;
}

export interface ClaudeBlockedCalls {
  calls: ClaudeBlockedCall[];
  // The listed calls that `calls` leaves out: those past the limit and those that name no tool.
  more: number;
}

export interface ClaudeDenial {
  tool: string;
  operation: string;
  reason: string | null;
}

export interface ClaudeDenialFields {
  denials?: ClaudeDenial[];
  moreDenials?: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// One line of at most `limit` characters. A match is longer than the limit only when the line is cut there, and
// the scan stops at the cut, so the cost of a huge value is the search for its first words.
function oneLine(value: string, limit: number): string {
  let line = '';
  for (const [word] of value.matchAll(new RegExp(`[^\\s\\p{Cc}]{1,${limit + 1}}`, 'gu'))) {
    line += line ? ` ${word}` : word;
    if (line.length > limit) break;
  }
  // A lone surrogate has no UTF-8 form and takes six bytes in JSON.
  return shortenTo(line.replace(/\p{Cs}/gu, '\ufffd'), limit, ELLIPSIS);
}

export function claudeBlockedCalls(value: unknown): ClaudeBlockedCalls | null {
  if (!Array.isArray(value) || !value.length) return null;
  const calls: ClaudeBlockedCall[] = [];
  for (const entry of value) {
    if (calls.length === CALLS) break;
    if (!isObject(entry) || typeof entry.tool_name !== 'string') continue;
    const tool = oneLine(entry.tool_name, TOOL_CHARS);
    if (!tool) continue;
    const input = isObject(entry.tool_input) ? entry.tool_input : {};
    calls.push({
      id: typeof entry.tool_use_id === 'string' && entry.tool_use_id.length <= 200 ? entry.tool_use_id : null,
      tool,
      operation: oneLine(activityDetail(entry.tool_name, input).exact, TEXT_CHARS),
    });
  }
  return { calls, more: value.length - calls.length };
}

// The reason that a transcript record gives for the blocked call `toolUseId`. Claude joins `lead`, the reason in
// brackets with a period, and `advice` into the result text, and can add text after the advice. Any other layout
// gives null.
export function claudeDenialReason(record: unknown, toolUseId: string): string | null {
  if (!isObject(record) || record.type !== 'user' || record.toolDenialKind !== 'automode-blocked') return null;
  const refusal = record.toolRefusal;
  const content = isObject(record.message) ? record.message.content : null;
  if (!isObject(refusal) || !Array.isArray(content)) return null;
  const { lead, advice } = refusal;
  const result = content.find(
    (part) => isObject(part) && part.type === 'tool_result' && part.tool_use_id === toolUseId,
  ) as Record<string, unknown> | undefined;
  const text = result?.is_error === true ? result.content : null;
  if (typeof text !== 'string' || typeof lead !== 'string' || typeof advice !== 'string' || !lead || !advice)
    return null;
  const end = text.startsWith(lead) ? text.indexOf(advice, lead.length) : -1;
  if (end < 0) return null;
  const reason = /^\[([^[\]]+)\]\.$/.exec(text.slice(lead.length, end))?.[1];
  return (reason && oneLine(reason, TEXT_CHARS)) || null;
}

// The event fields for a run's blocked calls. When the fields pass 6 KiB of JSON, the longest operations and
// reasons are cut to one shared length. That length is 70 characters or more for any input: a tool name takes at most
// 300 bytes, and a character at most three bytes for each of its UTF-16 units.
export function claudeDenialFields(
  blocked: ClaudeBlockedCalls | null | undefined,
  reasons: ReadonlyMap<string, string | null> = new Map(),
): ClaudeDenialFields {
  if (!blocked) return {};
  let fields: ClaudeDenialFields = {};
  for (let limit = TEXT_CHARS; limit > 0; limit -= 10) {
    const denials = blocked.calls.map(({ id, tool, operation }) => {
      const reason = (id !== null && reasons.get(id)) || null;
      return {
        tool,
        operation: shortenTo(operation, limit, ELLIPSIS),
        reason: reason && shortenTo(reason, limit, ELLIPSIS),
      };
    });
    fields = { denials, ...(blocked.more ? { moreDenials: blocked.more } : {}) };
    if (Buffer.byteLength(JSON.stringify(fields)) <= FIELD_BYTES) break;
  }
  return fields;
}
