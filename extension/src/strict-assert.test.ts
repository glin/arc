import assert, { deepEqual, equal } from 'node:assert';
import { test } from 'vitest';

test('equal and deepEqual of node:assert are strict through default and named imports', () => {
  for (const check of [assert.equal, equal]) assert.throws(() => check(1, '1'));
  for (const check of [assert.deepEqual, deepEqual]) {
    assert.throws(() => check([1], ['1']));
    assert.throws(() => check(['a'], [null]));
  }
});

test('notEqual still rejects undefined where null is excluded', () => {
  assert.throws(() => assert.notEqual(undefined, null));
});
