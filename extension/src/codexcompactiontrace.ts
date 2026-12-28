import { randomBytes } from 'node:crypto';

// Codex copies the trace ID of Arc's compaction request to the `task_started` record of the compaction turn.
// A canceled compaction leaves no other record that names it, so the prefix tells its turn from a stopped prompt.
// Rollouts keep the prefix permanently. A different prefix stops readers from recognizing earlier compactions.
const READER_COMPACTION_PREFIX = Buffer.from('arc-cmpt').toString('hex');
// Extends the reader prefix, so every rule for a reader compaction also holds for an idle one.
const IDLE_COMPACTION_PREFIX = READER_COMPACTION_PREFIX + Buffer.from('idle').toString('hex');
const TRACE_ID_LENGTH = 32;

export function readerCompactionTraceId(idle = false): string {
  const prefix = idle ? IDLE_COMPACTION_PREFIX : READER_COMPACTION_PREFIX;
  return prefix + randomBytes((TRACE_ID_LENGTH - prefix.length) / 2).toString('hex');
}

export function isReaderCompactionTraceId(traceId: unknown): boolean {
  return marked(traceId, READER_COMPACTION_PREFIX);
}

export function isIdleCompactionTraceId(traceId: unknown): boolean {
  return marked(traceId, IDLE_COMPACTION_PREFIX);
}

function marked(traceId: unknown, prefix: string): boolean {
  return typeof traceId === 'string' && traceId.length === TRACE_ID_LENGTH && traceId.startsWith(prefix);
}
