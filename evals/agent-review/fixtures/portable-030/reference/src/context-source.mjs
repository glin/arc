import { estimateCodexContext } from './codexcontext.mjs';

export function readCodexContext(snapshot, session) {
  if (!snapshot.endsWith('\n')) return null;
  try {
    const lines = snapshot.trimEnd().split('\n');
    const opening = JSON.parse(lines[0]);
    if (opening?.type !== 'session_meta' || opening.payload?.id !== session) return null;

    const records = [];
    for (let index = lines.length - 1; index > 0; index--) {
      const record = JSON.parse(lines[index]);
      records.push(record);
      if (record?.type === 'compacted') break;
    }
    records.push(opening);
    return estimateCodexContext(records.reverse(), session);
  } catch {
    return null;
  }
}
