import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  keepLostPage,
  PAGE_HEAP_SAMPLE_MS,
  PAGE_HEAP_SAMPLES,
  PAGE_LOST_PULSES,
  PAGE_PULSE_LATE_MS,
  PAGE_REPLACEMENT_REST_MS,
  pageLossAllowed,
  pagePulse,
  recordPageHeap,
  type LostPage,
  type PageHeap,
  type PageSilence,
} from './pagehealth';

const PULSE_MS = 5_000;
const MIB = 1024 * 1024;

// Runs pulses against one page. The first pulse finds no open message, so its message is the open one.
function page() {
  let at = 1_000_000;
  let silence: PageSilence | undefined;
  const pulse = (unanswered: boolean, gap = PULSE_MS, lossAllowed = true) => {
    at += gap;
    const result = pagePulse(silence, { at, unanswered, lossAllowed });
    silence = result.silence;
    return result;
  };
  pulse(false);
  return { pulse, silent: (count: number) => Array.from({ length: count }, () => pulse(true)).at(-1)! };
}

test('a page is lost at the sixth on-time pulse without an answer', () => {
  const { pulse, silent } = page();
  assert.equal(silent(PAGE_LOST_PULSES - 1).lost, false);
  const sixth = pulse(true);
  assert.deepEqual([sixth.lost, sixth.silentMs], [true, 30_000]);
});

test('a late pulse starts the count again and keeps the time of the open message', () => {
  const { pulse, silent } = page();
  silent(PAGE_LOST_PULSES - 1);
  assert.equal(pulse(true, PAGE_PULSE_LATE_MS + 1).lost, false);
  assert.equal(silent(PAGE_LOST_PULSES - 1).lost, false);
  const lost = pulse(true, PAGE_PULSE_LATE_MS);
  assert.equal(lost.lost, true, 'a pulse at the limit counted as late');
  assert.equal(lost.silentMs, 10 * PULSE_MS + 2 * PAGE_PULSE_LATE_MS + 1);
});

test('a clock that moves back starts the count again', () => {
  const { pulse, silent } = page();
  silent(PAGE_LOST_PULSES - 1);
  assert.equal(pulse(true, -60_000).lost, false);
  assert.equal(silent(PAGE_LOST_PULSES - 1).lost, false);
  assert.equal(pulse(true).lost, true);
});

test('an answer to the open message starts the count again', () => {
  const { pulse, silent } = page();
  silent(PAGE_LOST_PULSES - 1);
  assert.equal(pulse(false).lost, false);
  assert.equal(silent(PAGE_LOST_PULSES - 1).lost, false);
  assert.deepEqual([pulse(true).lost, pulse(true).silentMs], [true, 35_000]);
});

test('a loss waits until it is allowed, and it is not allowed for five minutes after a replacement', () => {
  const { pulse } = page();
  for (let i = 0; i < 2 * PAGE_LOST_PULSES; i++) assert.equal(pulse(true, PULSE_MS, false).lost, false);
  assert.equal(pulse(true).lost, true);
  assert.equal(pageLossAllowed(null, 0), true);
  assert.equal(pageLossAllowed(1_000, 1_000 + PAGE_REPLACEMENT_REST_MS - 1), false);
  assert.equal(pageLossAllowed(1_000, 1_000 + PAGE_REPLACEMENT_REST_MS), true);
  assert.equal(pageLossAllowed(1_000, 999), true, 'a clock that moved back kept a page from being lost');
});

test('the page heap keeps the last value, the highest value and ten-minute samples of the latest four hours', () => {
  let heap: PageHeap | undefined;
  const report = (mib: number, at: number) => (heap = recordPageHeap(heap, mib * MIB, at));
  assert.deepEqual(report(100, 0), { lastMiB: 100, highestMiB: 100, sampledAt: 0, samplesMiB: [100] });
  report(900, PAGE_HEAP_SAMPLE_MS - 1);
  assert.deepEqual(report(200, PAGE_HEAP_SAMPLE_MS + 4_000), {
    lastMiB: 200,
    highestMiB: 900,
    sampledAt: PAGE_HEAP_SAMPLE_MS,
    samplesMiB: [100, 200],
  });
  // Two steps without a report hold no value.
  assert.deepEqual(report(300, 4 * PAGE_HEAP_SAMPLE_MS).samplesMiB, [100, 200, null, null, 300]);
  for (let step = 5; step < 40; step++) report(step, step * PAGE_HEAP_SAMPLE_MS);
  assert.equal(heap!.samplesMiB.length, PAGE_HEAP_SAMPLES);
  assert.deepEqual([heap!.samplesMiB[0], heap!.samplesMiB.at(-1), heap!.highestMiB], [16, 39, 900]);
  // A gap longer than four hours leaves only the new sample.
  assert.deepEqual(report(7, 200 * PAGE_HEAP_SAMPLE_MS).samplesMiB, [
    ...new Array(PAGE_HEAP_SAMPLES - 1).fill(null),
    7,
  ]);
  // The list keeps its length after a gap of any size.
  assert.equal(recordPageHeap(heap, MIB, 2 ** 33 * PAGE_HEAP_SAMPLE_MS).samplesMiB.length, PAGE_HEAP_SAMPLES);
  report(8, 5_000);
  assert.deepEqual(report(9, 5_000 + PAGE_HEAP_SAMPLE_MS).samplesMiB.slice(-2), [7, 9]);
  assert.equal(recordPageHeap(undefined, 1.6 * MIB, 0).lastMiB, 2);
});

test('the latest two lost pages stay', () => {
  let kept: LostPage[] = [];
  for (const at of [1, 2, 3]) kept = keepLostPage(kept, { at, silentMs: 30_000 });
  assert.deepEqual(
    kept.map((page) => page.at),
    [2, 3],
  );
});
