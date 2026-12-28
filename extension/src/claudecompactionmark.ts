import { randomUUID } from 'node:crypto';

// Claude keeps the client UUID of a `/compact` message as the `uuid` of the command record it writes to the transcript.
// Claude records the trigger `manual` for a `/compact` that Arc sends for an idle session, so the prefix is its only mark.
// Transcripts keep the prefix permanently. A different prefix stops readers from recognizing earlier compactions.
const IDLE_COMPACTION_PREFIX = '6172632d-6964-';

export function idleCompactionUuid(): string {
  return IDLE_COMPACTION_PREFIX + randomUUID().slice(IDLE_COMPACTION_PREFIX.length);
}

export function isIdleCompactionUuid(uuid: unknown): boolean {
  return typeof uuid === 'string' && uuid.length === 36 && uuid.startsWith(IDLE_COMPACTION_PREFIX);
}
