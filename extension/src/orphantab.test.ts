import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { decideOrphanTab, ORPHAN_TAB_GRACE_MS, type ArcTab } from './orphantab';

const first: ArcTab<object> = { tab: {}, input: {}, column: 1, activeGroup: false, visible: true };
const second: ArcTab<object> = { tab: {}, input: {}, column: 2, activeGroup: true, visible: true };
const sameInput: ArcTab<object> = { ...first, tab: {} };
const waiting = { target: first, dueAt: ORPHAN_TAB_GRACE_MS };
const defaults = { tabs: [first], heldPanel: false, repairs: 0, now: 0 };

test.each([
  { name: 'an active tab gets one grace period', overrides: {}, action: 'wait', target: first },
  {
    name: 'a repeated check keeps its original deadline',
    overrides: { waiting, now: ORPHAN_TAB_GRACE_MS - 1 },
    action: 'wait',
    target: first,
  },
  {
    name: 'an orphan is replaced after the grace period',
    overrides: { waiting, now: 5_000 },
    action: 'replace',
    target: first,
  },
  {
    name: 'an input that keeps its identity keeps the check',
    overrides: { tabs: [sameInput], waiting, now: ORPHAN_TAB_GRACE_MS - 1 },
    action: 'wait',
    target: sameInput,
  },
  {
    name: 'a serializer call still in progress blocks repair',
    overrides: { serializerPending: true },
    action: 'nothing',
  },
  { name: 'a hidden orphan stays', overrides: { tabs: [{ ...first, visible: false }] }, action: 'nothing' },
  {
    name: 'a tab that becomes hidden cancels the check',
    overrides: { tabs: [{ ...first, visible: false }], waiting },
    action: 'nothing',
  },
  {
    name: 'a tab that moves cancels the check',
    overrides: { tabs: [{ ...first, column: 2 }], waiting },
    action: 'nothing',
  },
  { name: 'a held panel blocks repair', overrides: { heldPanel: true }, action: 'nothing' },
  { name: 'the active group takes priority', overrides: { tabs: [first, second] }, action: 'wait', target: second },
  {
    name: 'the first group wins when neither group is active',
    overrides: { tabs: [first, { ...second, activeGroup: false }] },
    action: 'wait',
    target: first,
  },
  {
    name: 'a third repair is allowed',
    overrides: { waiting, repairs: 2, now: 5_000 },
    action: 'replace',
    target: first,
  },
  { name: 'a fourth repair is blocked', overrides: { waiting, repairs: 3, now: 5_000 }, action: 'nothing' },
])('$name', ({ overrides, action, target }) => {
  vi.useFakeTimers({ now: 0 });
  try {
    vi.setSystemTime(overrides.now ?? 0);
    const decision = decideOrphanTab({ ...defaults, ...overrides, now: Date.now() });
    assert.equal(decision.action, action);
    if (decision.action !== 'nothing') {
      assert.equal(decision.check.target, target);
      assert.equal(decision.check.dueAt, ORPHAN_TAB_GRACE_MS);
    }
  } finally {
    vi.useRealTimers();
  }
});
