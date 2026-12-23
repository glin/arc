// Vitest setup file. The loose deepEqual of node:assert accepts values where the test expects null inside an array on
// some Node versions. This makes its equal and deepEqual strict, for default and named imports.
// notEqual and notDeepEqual stay loose: the loose forms also reject undefined where null is excluded.
import assert from 'node:assert';
import { syncBuiltinESMExports } from 'node:module';

Object.assign(assert, { equal: assert.strictEqual, deepEqual: assert.deepStrictEqual });
syncBuiltinESMExports();
