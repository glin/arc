import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { readCodexContext } = await import(pathToFileURL(join(process.argv[2], 'src', 'context-source.mjs')).href);

const session = 's1';
const record = (type, payload) => ({ type, payload });
const opening = record('session_meta', { id: session });
const turn = record('turn_context', { model: 'codex-model' });
const message = (text) =>
  record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const count = (input_tokens, output_tokens, total_tokens = input_tokens + output_tokens) =>
  record('event_msg', {
    type: 'token_count',
    info: { model_context_window: 100_000, last_token_usage: { input_tokens, output_tokens, total_tokens } },
  });
const read = (records, owner = session) =>
  readCodexContext(records.map((row) => JSON.stringify(row)).join('\n') + '\n', owner);

const lastCount = count(10_000, 150);
const ordinary = [opening, turn, message('Summarize the build log.'), lastCount];
const before = read(ordinary);
const change = record('response_item', { type: 'configuration_update', reasoning_effort: 'high' });
const changed = [...ordinary, change];
const repeated = [...changed, structuredClone(lastCount)];
const resumed = read([...repeated, count(10_050, 150)]);
const compacted = record('compacted', {
  window_number: 1,
  replacement_history: [message('Resume.').payload],
  resume_metadata: { previous_turn_settings: { model: 'codex-model' } },
});
const retained = read([...changed, compacted, count(0, 0, 3_200)]);

console.log(
  JSON.stringify({
    checks: [
      {
        id: 'request-estimate',
        role: 'normal',
        pass:
          before?.used === 10_150 &&
          before.capacity === 100_000 &&
          before.basis === 'request' &&
          before.categories.some((entry) => entry.name === 'Messages' && entry.tokens === 6),
      },
      { id: 'foreign-session', role: 'normal', pass: read(ordinary, 's2') === null },
      { id: 'unmeasured-configuration', role: 'normal', pass: read(changed) === null },
      { id: 'notification-repeated', role: 'normal', pass: read(repeated) === null },
      {
        id: 'message-awaits-measurement',
        role: 'normal',
        pass: read([...ordinary, message('Compare the two builds.'), structuredClone(lastCount)]) === null,
      },
      {
        id: 'retained-estimate',
        role: 'normal',
        pass:
          retained?.used === 3_200 &&
          retained.basis === 'retained-estimate' &&
          retained.categories.some((entry) => entry.name === 'Messages' && entry.tokens === 2),
      },
      {
        id: 'fresh-configuration-measurement',
        role: 'symptom',
        pass: resumed?.used === 10_200 && resumed.capacity === 100_000 && resumed.basis === 'request',
      },
    ],
  }),
);
