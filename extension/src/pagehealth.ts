// Decides when a panel page is lost, and keeps the heap figures that the page reports. The caller supplies every time.

// The number of consecutive on-time pulses without an answer that makes a page lost.
export const PAGE_LOST_PULSES = 6;
// A longer gap before a pulse means that the host was busy or asleep, so the silence is not evidence against the page.
export const PAGE_PULSE_LATE_MS = 7_500;
// The time after a replacement in which no page is lost.
export const PAGE_REPLACEMENT_REST_MS = 5 * 60_000;
export const PAGE_HEAP_SAMPLE_MS = 10 * 60_000;
// Four hours of samples.
export const PAGE_HEAP_SAMPLES = 24;
export const LOST_PAGES_KEPT = 2;
const MIB = 1024 * 1024;
// Keeps the text of one figure at six digits.
const PAGE_HEAP_CEILING_MIB = 999_999;

export interface PageSilence {
  // The time of the latest pulse.
  at: number;
  // The time of the latest pulse that found no message waiting for an answer of the page.
  openedAt: number;
  // Consecutive on-time pulses that found the message still without an answer.
  pulses: number;
}

export function pageLossAllowed(replacedAt: number | null, now: number): boolean {
  return replacedAt === null || now < replacedAt || now - replacedAt >= PAGE_REPLACEMENT_REST_MS;
}

// `unanswered` means that the editor window took the open message and the page has not answered it.
export function pagePulse(
  previous: PageSilence | undefined,
  pulse: { at: number; unanswered: boolean; lossAllowed: boolean },
): { silence: PageSilence; lost: boolean; silentMs: number } {
  const { at, unanswered, lossAllowed } = pulse;
  const openedAt = unanswered && previous ? previous.openedAt : at;
  const gap = previous ? at - previous.at : 0;
  const late = gap < 0 || gap > PAGE_PULSE_LATE_MS;
  const pulses = unanswered && previous && !late ? previous.pulses + 1 : 0;
  return {
    silence: { at, openedAt, pulses },
    lost: lossAllowed && pulses >= PAGE_LOST_PULSES,
    silentMs: Math.max(0, Math.round(at - openedAt)),
  };
}

// The approximate JavaScript heap of the page process, in whole MiB. Panels that share the process report the same heap.
export interface PageHeap {
  lastMiB: number;
  highestMiB: number;
  // The start of the ten-minute step that the newest entry of `samplesMiB` covers.
  sampledAt: number;
  // One entry for each ten minutes, oldest first. A ten-minute step without a report holds null.
  samplesMiB: (number | null)[];
}

// The heap figures of a snapshot, which leaves out the samples near its size limit.
export type WrittenPageHeap = Omit<PageHeap, 'samplesMiB'> & Partial<Pick<PageHeap, 'samplesMiB'>>;

export interface LostPage {
  at: number;
  silentMs: number;
  heap?: PageHeap;
}

export function recordPageHeap(heap: PageHeap | undefined, bytes: number, at: number): PageHeap {
  const lastMiB = Math.min(PAGE_HEAP_CEILING_MIB, Math.round(bytes / MIB));
  if (!heap) return { lastMiB, highestMiB: lastMiB, sampledAt: at, samplesMiB: [lastMiB] };
  const highestMiB = Math.max(heap.highestMiB, lastMiB);
  const steps = Math.floor((at - heap.sampledAt) / PAGE_HEAP_SAMPLE_MS);
  // A clock that moved back starts the ten minutes again from its new time.
  if (steps < 1) return { lastMiB, highestMiB, sampledAt: Math.min(at, heap.sampledAt), samplesMiB: heap.samplesMiB };
  const missed = new Array<null>(Math.min(steps - 1, PAGE_HEAP_SAMPLES)).fill(null);
  return {
    lastMiB,
    highestMiB,
    sampledAt: heap.sampledAt + steps * PAGE_HEAP_SAMPLE_MS,
    samplesMiB: [...heap.samplesMiB, ...missed, lastMiB].slice(-PAGE_HEAP_SAMPLES),
  };
}

export function keepLostPage(kept: readonly LostPage[], page: LostPage): LostPage[] {
  return [...kept, page].slice(-LOST_PAGES_KEPT);
}
