import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'vitest';
import { createUnlistedPrune, sendWaitsForStaging } from './composer.ts';

// The renderer needs a browser document. Node tests check staging decisions and
// confirm that the send handler checks staging before posting sendPrompt.
// They also check which undo entries a prune removes.

test('a Codex /rename draft sends while a file stages', () => {
  assert.equal(sendWaitsForStaging('codex', '/rename quest pro root', true), false);
});

test('a Codex plain prompt waits while a file stages', () => {
  assert.equal(sendWaitsForStaging('codex', 'quest pro root', true), true);
});

test('a Claude /rename waits while a file stages, because the Claude CLI runs it as a prompt', () => {
  assert.equal(sendWaitsForStaging('claude', '/rename quest pro root', true), true);
});

test('no draft waits once staging ends', () => {
  assert.equal(sendWaitsForStaging('codex', 'quest pro root', false), false);
  assert.equal(sendWaitsForStaging('claude', '/rename quest pro root', false), false);
  assert.equal(sendWaitsForStaging('codex', '/rename quest pro root', false), false);
});

test('the send press checks sendWaitsForStaging before it posts sendPrompt', () => {
  const source = fs.readFileSync(path.join(__dirname, 'composer.ts'), 'utf8');
  const sendAt = source.indexOf('send(fromKey)');
  assert.ok(sendAt >= 0, 'the send press is no longer named send(fromKey)');
  const sendToHostAt = source.indexOf("sendToHost({ type: 'sendPrompt'", sendAt);
  assert.ok(sendToHostAt > sendAt, 'the send press no longer posts sendPrompt');
  const gate = source.slice(sendAt, sendToHostAt);
  const ifAt = gate.indexOf('if (sendWaitsForStaging(');
  assert.ok(ifAt >= 0, 'the send press no longer refuses the prompt on what sendWaitsForStaging returns');
  const returnAt = gate.indexOf('return false;', ifAt);
  assert.ok(
    returnAt >= 0 && returnAt - ifAt < 120,
    'the send press no longer returns false right after sendWaitsForStaging refuses the prompt',
  );
  assert.equal(
    (gate.match(/isFileStaging\(/g) ?? []).length,
    1,
    'the send press keeps a staging check beside sendWaitsForStaging instead of only inside it',
  );
});

test('a /fast sends while a file stages', () => {
  assert.equal(sendWaitsForStaging('codex', ' /FAST ', true), false);
  assert.equal(sendWaitsForStaging('codex', 'use /fast', true), true);
  assert.equal(sendWaitsForStaging('claude', '/fast', true), false);
});

test('a Claude Remote Control toggle sends while a file stages', () => {
  assert.equal(sendWaitsForStaging('claude', '/rc', true), false);
  assert.equal(sendWaitsForStaging('claude', '/remote-control', true), false);
  assert.equal(sendWaitsForStaging('claude', 'use /rc', true), true);
});

test('a prune removes an undo entry of an unlisted session that arrived after the last prune', () => {
  const prune = createUnlistedPrune();
  let reads = 0;
  const listed = ['s1', 's2'].map((id) => ({
    get id() {
      reads += 1;
      return id;
    },
  }));
  const entries = new Map<string | null, string>([
    [null, 'no session'],
    ['s1', 'listed'],
  ]);
  prune(entries, listed);
  assert.equal(reads, listed.length);
  entries.set('gone', 'unlisted');
  prune(entries, listed);
  assert.deepEqual([...entries.keys()], [null, 's1']);
  assert.equal(reads, listed.length, 'a prune with the same array read the listed sessions again');
  prune(entries, [{ id: 's2' }]);
  assert.deepEqual([...entries.keys()], [null]);
});
