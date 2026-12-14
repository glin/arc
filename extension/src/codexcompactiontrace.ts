import { randomBytes } from 'node:crypto';

// Codex copies the trace ID of Arc's compaction request to the `task_started` record of the compaction turn.
// A canceled compaction leaves no other record that names it, so the prefix tells its turn from a stopped prompt.
// Rollouts keep the prefix permanently. A different prefix stops readers from recognizing earlier compactions.
const READER_COMPACTION_PREFIX = Buffer.from('arc-cmpt').toString('hex');

export function readerCompactionTraceId(): string {
  return READER_COMPACTION_PREFIX + randomBytes(8).toString('hex');
}

export function isReaderCompactionTraceId(traceId: unknown): boolean {
  return typeof traceId === 'string' && traceId.length === 32 && traceId.startsWith(READER_COMPACTION_PREFIX);
}
