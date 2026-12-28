import { meterRead, readPhase, meterReadWork, withReadMetrics, type ReadMetrics } from './readmeter';
import { test, vi, onTestFinished } from 'vitest';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { constants, performance } from 'node:perf_hooks';
import {
  PERFORMANCE_CAPTURE_NAME_ATTEMPTS,
  PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE,
  PERFORMANCE_DIAGNOSTICS_SCHEMA_VERSION,
  createPerformanceCaptureFile,
  DISPATCH_ROOT_RECORDS,
  gcPauseKind,
  LOOP_DELAY_PERIOD_MS,
  PanelPerformanceCounters,
  acknowledgementDelayMs,
  PerformanceDiagnosticState,
  type PerformanceDiagnosticsFailure,
  type GcPauseRecord,
  type HostSamplers,
  type LedgerSaveOperation,
  messageByteBudget,
  performanceDiagnosticsFileName,
  projectPerformanceDiagnostics,
  savePerformanceDiagnosticsSnapshot,
  serializedMessageBytes,
  STARTUP_SETTLED_MS,
} from './performancediagnostics.ts';
import { tempDir } from './temproot.ts';

test('paint acknowledgement delay accepts only local times within the panel age', () => {
  assert.equal(acknowledgementDelayMs(1000, 1000, 0, false), 0);
  assert.equal(acknowledgementDelayMs(1000, 5000, 4000, false), 4000);
  assert.equal(acknowledgementDelayMs(undefined, 1000, 10, false), null);
  assert.equal(acknowledgementDelayMs(1001, 1000, 10, false), null);
  assert.equal(acknowledgementDelayMs(1000, 1001, 10, true), null);
  assert.equal(acknowledgementDelayMs(1000, 1001, null, false), null);
  assert.equal(acknowledgementDelayMs(1000, 1001, NaN, false), null);
  assert.equal(acknowledgementDelayMs(1000, 1011, 10, false), null);
});

test('the first acknowledgement of each startup paint supplies its delay or counts it as unavailable', () => {
  const counters = caseCounters(new PanelPerformanceCounters());
  counters.recordAcknowledgementDelay('railReady', null);
  counters.recordAcknowledgementDelay('railReady', 150);
  counters.recordAcknowledgementDelay('firstCard', 0);
  counters.recordAcknowledgementDelay('firstCard', 500);
  const { gauges, work } = counters.snapshot();
  assert.deepEqual(gauges, { 'paintAckDelayMs:card': 0 });
  assert.deepEqual(work, { 'paintAckDelay:unavailable': 1 });
});

test('paint acknowledgement delays end with the first complete render', () => {
  const counters = caseCounters(new PanelPerformanceCounters());
  counters.recordStartup('completeRender', 10);
  counters.recordAcknowledgementDelay('railReady', null);
  counters.recordAcknowledgementDelay('firstCard', 5);
  const { gauges, work } = counters.snapshot();
  assert.deepEqual(gauges, {});
  assert.deepEqual(work, {});
});

test('selection stamps and spans reach the capture and the diagnostic event names', () => {
  const lines: Array<{ event: string; fields: Record<string, unknown> }> = [];
  const counters = new PanelPerformanceCounters(1000, {
    enabled: () => true,
    emit: (event, fields) => lines.push({ event, fields }),
  });
  const panel = {};
  try {
    counters.startSelection(panel, 'selected', 'held', 100);
    assert.deepEqual(counters.selectionRender(panel, 'selected', 130), { id: 1, sessionId: 'selected' });
    assert.equal(counters.selectionRender(panel, 'selected', 135), undefined);
    counters.selectionPaint(panel, { id: 1, sessionId: 'selected', receivedAt: 140, paintedAt: 160 }, 200);
    counters.selectionPaint(panel, { id: 1, sessionId: 'selected', receivedAt: 140, paintedAt: 170 }, 210);
    const snapshot = counters.snapshot();
    assert.deepEqual(snapshot.selections[0], {
      id: 1,
      sessionId: 'selected',
      window: 'held',
      reason: null,
      stamps: {
        'selection:hostArrived': 100,
        'selection:renderPosted': 130,
        'selection:renderReceived': 140,
        'selection:painted': 160,
        'selection:replyArrived': 200,
      },
      spans: {
        'selection:hostMs': 30,
        'selection:transportMs': 10,
        'selection:renderMs': 20,
        'selection:totalMs': 100,
        'selection:roundTripMs': 50,
        'selection:hostToPaintMs': 60,
      },
    });
    const saved = projectPerformanceDiagnostics(state(snapshot)) as { counters: { selections: unknown } };
    assert.deepEqual(saved.counters.selections, snapshot.selections);
    assert.deepEqual(
      lines.map((line) => line.event),
      Object.keys(snapshot.selections[0].stamps),
    );
    for (const { event, fields } of lines) {
      assert.equal(snapshot.work[event], 1);
      assert.equal(fields.sessionId, 'selected');
      assert.equal(fields.window, 'held');
    }
  } finally {
    counters.dispose();
  }
});

test('abandoned selections preserve reached stamps and reject stale or wrong-panel paint replies', async () => {
  const counters = new PanelPerformanceCounters();
  const panel = {};
  try {
    counters.startSelection(panel, 'first', 'read', 100);
    counters.startSelection(panel, 'second', 'held', 110);
    assert.deepEqual(counters.snapshot().selections[0].stamps, { 'selection:hostArrived': 100 });
    assert.equal(counters.snapshot().selections[0].reason, 'superseded');
    counters.selectionRender(panel, 'second', 120);
    counters.selectionPaint({}, { id: 2, sessionId: 'second', receivedAt: 130, paintedAt: 140 });
    counters.selectionPaint(panel, { id: 1, sessionId: 'first', receivedAt: 130, paintedAt: 140 });
    counters.selectionPaint(panel, { id: 2, sessionId: 'wrong', receivedAt: 130, paintedAt: 140 });
    counters.selectionPaint(panel, { id: 2, sessionId: 'second', receivedAt: 130, reason: 'replaced' }, 150);
    const result = counters.snapshot().selections[1];
    assert.equal(result.reason, 'replaced');
    assert.deepEqual(result.stamps, {
      'selection:hostArrived': 110,
      'selection:renderPosted': 120,
      'selection:renderReceived': 130,
      'selection:replyArrived': 150,
    });
    assert.equal(result.spans['selection:totalMs'], 40);
    const guide = await fs.readFile(path.join(__dirname, '..', '..', 'docs', 'performance.md'), 'utf8');
    assert.match(guide, /Before calculating percentiles, keep only rows whose `reason` is null/);
    assert.equal(result.spans['selection:roundTripMs'], null);
    assert.equal(result.spans['selection:hostToPaintMs'], null);
    assert.equal(result.spans['selection:hostMs'], 10);
  } finally {
    counters.dispose();
  }
});

test('selection history stays bounded and panel disposal ends pending measurements', () => {
  const counters = new PanelPerformanceCounters();
  const panel = {};
  try {
    for (let id = 1; id <= 70; id++) counters.startSelection(panel, `session-${id}`, 'read', id);
    counters.releasePanel(panel);
    assert.equal(counters.snapshot().selections.length, 64);
    assert.equal(counters.snapshot().selections.at(-1)!.reason, 'panel-disposed');
  } finally {
    counters.dispose();
  }
});

test('a hidden panel retains a receipt reported after host abandonment without changing the next selection', () => {
  const counters = new PanelPerformanceCounters();
  const panel = {};
  try {
    counters.startSelection(panel, 'first', 'held', 100);
    counters.selectionRender(panel, 'first', 110);
    counters.abandonSelection(panel, 'panel-hidden');
    counters.startSelection(panel, 'second', 'read', 140);
    counters.selectionPaint(panel, { id: 1, sessionId: 'first', receivedAt: 120, reason: 'hidden' });
    const [first, second] = counters.snapshot().selections;
    assert.equal(first.reason, 'panel-hidden');
    assert.equal(first.stamps['selection:renderReceived'], 120);
    assert.equal(second.reason, null);
    assert.deepEqual(second.stamps, { 'selection:hostArrived': 140 });
    assert.equal(counters.snapshot().work['selection:abandoned'], 1);
  } finally {
    counters.dispose();
  }
});

test.each([
  ['paint', { paintedAt: 150 }, 150],
  ['abandonment', { reason: 'hidden' }, undefined],
] as const)('a late %s reply keeps the terminal reason and emits no second terminal event', (_name, reply, painted) => {
  const lines: string[] = [];
  const counters = new PanelPerformanceCounters(1000, { enabled: () => true, emit: (event) => lines.push(event) });
  const panel = {};
  try {
    counters.startSelection(panel, 'first', 'held', 100);
    counters.selectionRender(panel, 'first', 110);
    counters.startSelection(panel, 'second', 'read', 120);
    counters.selectionPaint(panel, { id: 1, sessionId: 'first', receivedAt: 130, ...reply });
    const [first, second] = counters.snapshot().selections;
    assert.equal(first.reason, 'superseded');
    assert.equal(first.stamps['selection:renderReceived'], 130);
    assert.equal(first.stamps['selection:painted'], painted);
    assert.equal(second.reason, null);
    assert.deepEqual(second.stamps, { 'selection:hostArrived': 120 });
    assert.equal(lines.filter((event) => event === 'selection:abandoned').length, 1);
    assert.equal(counters.snapshot().work['selection:abandoned'], 1);
  } finally {
    counters.dispose();
  }
});

test('the startup block holds the host heap at the first occurrence of each stage and of each load end, through a capture', () => {
  let heap = 100 * 1024 * 1024;
  const reads: string[] = [];
  const samplers: HostSamplers = {
    cpuUsage: () => ({ user: 0, system: 0 }),
    memory: () => ({ rss: 0, heapUsed: 0 }),
    observeGc: () => null,
    threadCpuUsage: () => null,
    eventLoopUtilization: () => null,
    heapUsed: () => {
      reads.push('heap');
      return heap;
    },
  };
  let clock = 0;
  const counters = new PanelPerformanceCounters(0, 'heap-readings', undefined, () => clock, undefined, samplers);
  try {
    // Activation happened before the counters existed, so its reading arrives with it.
    counters.adoptStartupStage('activation', 1, 50 * 1024 * 1024);
    heap = 80 * 1024 * 1024;
    counters.adoptStartupStage('panelOpened', 5);
    heap = 100 * 1024 * 1024;
    clock = 10;
    counters.recordStartup('shellReady', 10);
    heap = 300 * 1024 * 1024;
    // A repeated stage, a repeated history stage, a history stage outside the milestones and a stage with no reading of
    // its own read no heap.
    counters.recordStartup('shellReady', 20);
    counters.adoptStartupStage('panelOpened', 6);
    counters.adoptStartupStage('relationshipsStarted', 7);
    counters.adoptStartupStage('providerConstructed', 8, null);
    counters.recordStartup('completeRender', 30);
    heap = 512 * 1024 * 1024 + 300 * 1024;
    counters.recordHeap('compressedLoadFailed');
    heap = 640 * 1024 * 1024;
    counters.recordHeap('compressedLoaded');
    counters.recordHeap('compressedLoaded');
    assert.equal(reads.length, 5, 'a repeated stage or point read the heap again');
    const projected = JSON.parse(JSON.stringify(projectPerformanceDiagnostics(state(counters.snapshot()), 2_000))) as {
      counters: { startup: { heapMiB: Record<string, number> } };
    };
    assert.deepEqual(projected.counters.startup.heapMiB, {
      activation: 50,
      panelOpened: 80,
      shellReady: 100,
      completeRender: 300,
      compressedLoadFailed: 512.3,
      compressedLoaded: 640,
    });
  } finally {
    counters.dispose();
  }
});

test('the startup block holds the peak heap of the ticks and one settled reading a minute after the first complete render', () => {
  const mib = 1024 * 1024;
  let heap = 100 * mib;
  let clock = 0;
  const samplers: HostSamplers = {
    cpuUsage: () => ({ user: 0, system: 0 }),
    memory: () => ({ rss: 0, heapUsed: 0 }),
    observeGc: () => null,
    threadCpuUsage: () => null,
    eventLoopUtilization: () => null,
    heapUsed: () => heap,
    heapLimit: () => 4_096 * mib,
  };
  const advance = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  let sessions = 12;
  let reads = 0;
  const source = () => {
    reads++;
    return { sessions, worker: { observed: { heapUsed: 50 * mib, heapLimit: 2_048 * mib }, ageSinceReceiptMs: 1_500 } };
  };
  const settledTimers: string[] = [];
  let fakeSetTimeout: typeof setTimeout | undefined;
  const built: PanelPerformanceCounters[] = [];
  const build = (name: string) => {
    const made = caseCounters(new PanelPerformanceCounters(0, name, undefined, () => clock, histogram(), samplers));
    built.push(made);
    return made;
  };
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    // Each timer of the settled delay is recorded when it is armed and when it is unref'd.
    const faked = globalThis.setTimeout;
    fakeSetTimeout = faked;
    globalThis.setTimeout = ((callback: () => void, ms?: number) => {
      const handle = faked(callback, ms);
      if (ms !== STARTUP_SETTLED_MS) return handle;
      settledTimers.push('armed');
      const unref = handle.unref.bind(handle);
      handle.unref = () => {
        settledTimers.push('unref');
        return unref();
      };
      return handle;
    }) as unknown as typeof setTimeout;
    const counters = build('settled-heap');
    const disposed = build('settled-disposed');
    const renderedLate = build('settled-late');
    counters.readSettledFrom(source);
    counters.startLoopDelayTimer();
    // The peak follows the highest reading of the ticks.
    advance(1_000);
    heap = 300 * mib;
    advance(1_000);
    heap = 200 * mib;
    advance(1_000);
    counters.recordStartup('completeRender', clock);
    assert.deepEqual(settledTimers, ['armed', 'unref'], 'the counters did not unref the settled timer');
    sessions = 40;
    heap = 250 * mib;
    for (let second = 0; second < 59; second++) advance(1_000);
    advance(999);
    assert.equal(counters.snapshot().startup?.settled, undefined, 'the settled reading came before its minute');
    advance(1);
    for (let second = 0; second < 120; second++) advance(1_000);
    assert.equal(reads, 2, 'the reader ran other than at the complete render and at one settled reading');
    const startup = counters.snapshot().startup!;
    assert.deepEqual(
      [startup.heapMiB?.peak, startup.heapPeakAtMs, startup.heapMiB?.completeRender, startup.heapMiB?.settled],
      [300, 2_000, 200, 250],
    );
    const settled = {
      atMs: 63_000,
      sessionsAtCompleteRender: 12,
      sessions: 40,
      hostHeapLimitMiB: 4_096,
      workerHeapMiB: 50,
      workerHeapLimitMiB: 2_048,
      workerHeapAgeMs: 1_500,
    };
    assert.deepEqual(startup.settled, settled);
    const projected = JSON.parse(JSON.stringify(projectPerformanceDiagnostics(state(counters.snapshot()), 2_000))) as {
      counters: { startup: { heapPeakAtMs: number; settled: unknown; heapMiB: Record<string, number> } };
    };
    assert.deepEqual(projected.counters.startup.settled, settled);
    assert.deepEqual([projected.counters.startup.heapPeakAtMs, projected.counters.startup.heapMiB.peak], [2_000, 300]);
    // Counters that dispose within the minute take no settled reading.
    reads = 0;
    disposed.readSettledFrom(source);
    disposed.recordStartup('completeRender', clock);
    disposed.dispose();
    advance(60_000);
    assert.deepEqual([reads, disposed.snapshot().startup?.settled], [1, undefined]);
    // A complete render after disposal arms no timer and takes no reading.
    reads = 0;
    settledTimers.length = 0;
    renderedLate.readSettledFrom(source);
    renderedLate.dispose();
    renderedLate.recordStartup('completeRender', clock);
    assert.deepEqual(settledTimers, [], 'a complete render after disposal armed the settled timer');
    advance(60_000);
    assert.deepEqual([reads, renderedLate.snapshot().startup?.settled], [0, undefined]);
  } finally {
    if (fakeSetTimeout) globalThis.setTimeout = fakeSetTimeout;
    for (const made of built) made.dispose();
    vi.useRealTimers();
  }
});

function state(counters: ReturnType<PanelPerformanceCounters['snapshot']>): PerformanceDiagnosticState {
  return {
    panel: {
      hostCount: 2,
      visibleHostCount: 1,
      editorPanelOpen: true,
      polling: true,
      watching: true,
      hasSelection: true,
      activeChildCount: 4,
    },
    rail: {
      listedSessionCount: 12,
      parsedSessionCount: 3,
      rowCount: 13,
      pinCount: 4,
      archiveCount: 2,
      messageType: 'render',
      messageSerializedBytes: 900,
    },
    cacheBytes: { parsedTails: 100, retainedTails: 80, olderHistory: 40, patches: 20 },
    watcher: {
      pending: true,
      queuedEventCount: 6,
      distinctPathCount: 4,
      broadRequired: false,
      oldestPendingWakeAgeMs: 175,
    },
    ledger: {
      revision: 9,
      rebuilding: true,
      sourceCount: 8,
      completeDisplaySourceCount: 7,
      queuedSourceCount: 2,
      savePending: true,
      oldestPendingCheckpointAgeMs: 450,
    },
    counters,
  };
}

test('performance counters correlate posts and replies for every open panel', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1_000, 'window-a'));
  const firstPanel = {};
  const secondPanel = {};
  const idlePanel = {};
  counters.registerPanel(firstPanel);
  counters.registerPanel(secondPanel);
  counters.registerPanel(idlePanel);
  counters.recordRefresh('watcher', 8);
  counters.recordRefresh('watcher', 12);
  counters.recordRefresh('poll', 3);
  counters.recordRefreshStage('started');
  counters.recordRefreshStage('coalesced');
  counters.recordRefreshStage('coalesced');
  counters.recordRefreshStage('unchanged');
  counters.recordRefreshStage('rendered');
  counters.recordMessage('rail', 120, firstPanel);
  counters.recordMessage('rail', 80, firstPanel);
  counters.recordMessage('rail', null, secondPanel);
  counters.recordPanelMessage('render', 12, firstPanel);
  counters.recordPanelMessage('render', 8, firstPanel);
  counters.recordPanelMessage('rail', 3, secondPanel);
  counters.recordWatcherOperation({
    reason: 'transcript',
    eventCount: 4,
    distinctPathCount: 4,
    waitMs: 200,
    maximumWaitFired: false,
    decision: 'targeted',
    broadReasons: [],
    durationMs: 12,
  });
  counters.recordWatcherOperation({
    reason: 'transcript',
    eventCount: 1,
    distinctPathCount: 0,
    waitMs: 100,
    maximumWaitFired: false,
    decision: 'broad',
    broadReasons: ['createOrRename', 'missingFilename'],
    durationMs: 2,
  });
  counters.recordRowPost('rail', { whole: true, reason: 'first', rowsHeld: 3, rowsSent: 3 }, 300);
  counters.recordRowPost('rail', { whole: false, reason: null, rowsHeld: 3, rowsSent: 1 }, 40);
  counters.recordRowPost('rail', { whole: true, reason: 'reset:gap', rowsHeld: 4, rowsSent: 4 }, null);
  counters.recordRowsGap();
  counters.recordWork('childVersionStat');
  counters.recordWork('childVersionStat', 4);
  counters.recordWork('railPayloadBuilt');
  counters.recordGauge('backfillPending', 4);
  counters.recordGauge('compressedRows', 7);
  counters.recordGauge('backfillPending', undefined);
  counters.recordGauge('compressedRows', 9);
  counters.recordLedgerSave({
    reason: 'maximum',
    durationMs: 20,
    succeeded: true,
    bytes: 0,
    hostMs: 0,
    sliceMaxMs: 0,
    aborted: false,
  });

  assert.deepEqual(counters.snapshot(), {
    discovery: {
      claudeRelationshipNoEntryBytes: 0,
      claudeRelationshipNoEntrySources: 0,
      claudeRelationshipRejectedBytes: 0,
      claudeRelationshipRejectedSources: 0,
      claudeRelationshipResumedBytes: 0,
      claudeRelationshipResumedSources: 0,
      claudeRelationshipGrowthBytes: 0,
      claudeRelationshipGrowthSources: 0,
      claudeRelationshipValidationBytes: 0,
      claudeRelationshipValidationSources: 0,
      claudeRelationshipBoundaryBytes: 0,
      claudeRelationshipBoundarySources: 0,
      codexRelationshipNoEntryBytes: 0,
      codexRelationshipNoEntrySources: 0,
      codexRelationshipRejectedBytes: 0,
      codexRelationshipRejectedSources: 0,
      codexRelationshipResumedBytes: 0,
      codexRelationshipResumedSources: 0,
      codexRelationshipGrowthBytes: 0,
      codexRelationshipGrowthSources: 0,
      codexRelationshipValidationBytes: 0,
      codexRelationshipValidationSources: 0,
      codexRelationshipBoundaryBytes: 0,
      codexRelationshipBoundarySources: 0,
      readBytes: 0,
      receiptEntries: 0,
      receiptChecks: 0,
      receiptBytes: 0,
      receiptLaunchesRead: 0,
      receiptLaunchesRejectedAtRequester: 0,
      receiptLaunchesProved: 0,
      receiptProofsRestored: 0,
      receiptScanTurns: 0,
      receiptScanOpens: 0,
      receiptScanOpensNewWorker: 0,
      receiptScanOpensAfterEpoch: 0,
      receiptScanOpensAfterStore: 0,
      receiptScanOpensAfterRefusal: 0,
      receiptScanOpensAfterCompletion: 0,
      receiptScanOpensAfterCompletionStore: 0,
      receiptScanOpensAfterCompletionAge: 0,
      receiptScanOpensAfterCompletionUnproved: 0,
      receiptScanOpensAfterCompletionRevision: 0,
      receiptScanReuses: 0,
      receiptScanReuseLaunches: 0,
      receiptScanReuseLaunchesUnlinked: 0,
      receiptScanReuseUnlinkedSession: 0,
      receiptScanReuseUnlinkedFile: 0,
      receiptScanReuseUnlinkedPath: 0,
      receiptScanReuseUnlinkedOpening: 0,
      receiptLaunchesSkippedByScope: 0,
      receiptKeysIndexed: 0,
      receiptKeyIndexings: 0,
      receiptScanFollows: 0,
      receiptScanFollowsYoung: 0,
      receiptScanFollowsUnproved: 0,
      receiptScanFollowsRoot: 0,
      receiptScanFollowsCache: 0,
      receiptScanFollowNames: 0,
      receiptScanFollowNamesChanged: 0,
      receiptScanFollowLaunches: 0,
      receiptScanOwedLaunches: 0,
      unsettledUnfinishedSources: 0,
      unsettledDeferredSources: 0,
      unsettledUnreadSources: 0,
      unsettledChangedSources: 0,
      unsettledParentChanges: 0,
      dispatchSpendPasses: 0,
      dispatchSpendOnlyPasses: 0,
      dispatchSpendSettledSkips: 0,
      dispatchSpendHeldRoots: 0,
      transcriptRescans: 0,
      transcriptRescansChanged: 0,
      transcriptRescansMetadata: 0,
      revalidationBytes: 0,
      hits: 0,
      resets: 0,
      quanta: 0,
      dispatchRetries: 0,
      parentChecks: 0,
      parentCheckMs: 0,
      childHeadFiles: 0,
      childHeadBytes: 0,
      childHeadMs: 0,
      dispatchSpendVisits: 0,
      dispatchSpendRereads: 0,
      dispatchSpendFiles: 0,
      dispatchSpendBytes: 0,
      dispatchSpendMs: 0,
      dispatchSpendAggregateStarts: 0,
      dispatchSpendAggregateCompletions: 0,
      dispatchSpendRelationshipInvalidations: 0,
      dispatchSpendConsumedSourceInvalidations: 0,
      dispatchSpendSourceRestarts: 0,
      dispatchSpendParserAdvancements: 0,
      dispatchSpendRootWaits: 0,
      dispatchSpendAggregateExhaustedBytes: 0,
      dispatchSpendAggregateExhaustedTime: 0,
      dispatchSpendAggregateExhaustedSource: 0,
      dispatchPersonBytes: 0,
      dispatchAggregateBytes: 0,
      dispatchClaudeSpendBytes: 0,
      dispatchAggregateRemainingBytes: 0,
      dispatchAggregateRemainingMs: 0,
      dispatchSpendRootRestarts: 0,
      passMs: 0,
      transcriptPassEnds: 0,
      receiptPassEnds: 0,
      otherPassEnds: 0,
      continuations: 0,
      publications: 0,
      partialPublications: 0,
      discoveryAborts: 0,
      discoveryRequests: 0,
      discoveryRequestPostMs: 0,
      discoveryRequestJsonBytes: 0,
      discoveryRequestReferenceSeeds: 0,
      discoveryReplies: 0,
      discoveryReplyJsonBytes: 0,
      discoveryRoundTripMs: 0,
      discoveryReplyGaps: 0,
      discoveryReplyGapMs: 0,
    },
    dispatchRoots: {},
    sourceId: 'window-a',
    startedAt: '1970-01-01T00:00:01.000Z',
    captureCount: 0,
    selections: [],
    refreshes: {
      poll: { count: 1, totalDurationMs: 3, maximumDurationMs: 3, lastDurationMs: 3 },
      watcher: { count: 2, totalDurationMs: 20, maximumDurationMs: 12, lastDurationMs: 12 },
    },
    refreshStages: { started: 1, coalesced: 2, unchanged: 1, rendered: 1, abandoned: 0, walkDeadline: 0 },
    messages: {
      rail: {
        count: 3,
        serializedBytes: 200,
        maximumSerializedBytes: 120,
        unavailableByteCount: 1,
      },
    },
    panelPosts: {
      'panel-1': {
        rail: { count: 2, serializedBytes: 200, maximumSerializedBytes: 120, unavailableByteCount: 0 },
      },
      'panel-2': {
        rail: { count: 1, serializedBytes: 0, maximumSerializedBytes: 0, unavailableByteCount: 1 },
      },
      'panel-3': {},
    },
    panelMessages: {
      rail: { count: 1, totalDurationMs: 3, maximumDurationMs: 3, lastDurationMs: 3 },
      render: { count: 2, totalDurationMs: 20, maximumDurationMs: 12, lastDurationMs: 8 },
    },
    panelReplies: {
      'panel-1': {
        render: { count: 2, totalDurationMs: 20, maximumDurationMs: 12, lastDurationMs: 8 },
      },
      'panel-2': {
        rail: { count: 1, totalDurationMs: 3, maximumDurationMs: 3, lastDurationMs: 3 },
      },
      'panel-3': {},
    },
    watcherOperationCount: 2,
    watcherDecisions: {
      targeted: 1,
      broad: 1,
      backstopOnly: 0,
      walkListedPaths: 0,
      backstopOnlyPaths: 0,
      broadReasons: { createOrRename: 1, missingFilename: 1 },
      unknownPathShapes: {},
      unknownPathExtensions: {},
    },
    rowPosts: {
      rail: {
        whole: { count: 2, serializedBytes: 300, maximumSerializedBytes: 300, unavailableByteCount: 1 },
        delta: { count: 1, serializedBytes: 40, maximumSerializedBytes: 40, unavailableByteCount: 0 },
        wholeReasons: { first: 1, 'reset:gap': 1 },
        rowsHeld: 4,
        rowsSent: 8,
      },
    },
    rowsGapCount: 1,
    work: { childVersionStat: 5, railPayloadBuilt: 1 },
    gauges: { compressedRows: 9 },
    loopDelay: null,
    largestLoopDelays: [],
    largestHostSteps: [],
    largestGcPauses: [],
    // The counters register the garbage collection observer when they start.
    gcObserved: true,
    ledgerSaveCount: 1,
    lastWatcherOperation: {
      id: 2,
      reason: 'transcript',
      eventCount: 1,
      distinctPathCount: 0,
      waitMs: 100,
      maximumWaitFired: false,
      decision: 'broad',
      broadReasons: ['createOrRename', 'missingFilename'],
      durationMs: 2,
    },
    lastLedgerSave: {
      id: 1,
      reason: 'maximum',
      durationMs: 20,
      succeeded: true,
      bytes: 0,
      hostMs: 0,
      sliceMaxMs: 0,
      aborted: false,
    },
  });
});

test('the ledger save rows add the rounded host time, the bytes and the failures, and keep the longest slice', () => {
  const counters = caseCounters(new PanelPerformanceCounters());
  const save = (more: Partial<Omit<LedgerSaveOperation, 'id'>>) =>
    counters.recordLedgerSave({
      reason: 'quiet',
      durationMs: 50,
      succeeded: true,
      bytes: 100,
      hostMs: 10.4,
      sliceMaxMs: 3,
      aborted: false,
      ...more,
    });
  save({});
  save({ succeeded: false, bytes: 7, hostMs: 2.6, sliceMaxMs: 9 });
  save({ succeeded: false, aborted: true, bytes: 5, hostMs: 1, sliceMaxMs: 4 });
  const snapshot = counters.snapshot();
  assert.deepEqual(
    [snapshot.work.spendLedgerSaveHostMs, snapshot.work.spendLedgerSaveBytes, snapshot.work.spendLedgerSaveFailures],
    [14, 112, 1],
    'a stopped save counted as a failure, or a row lost a save',
  );
  assert.equal(snapshot.gauges.spendLedgerSaveSliceMaxMs, 9);
  assert.equal(snapshot.ledgerSaveCount, 3);
  assert.equal(snapshot.lastLedgerSave?.aborted, true);
});
test('each snapshot reads the host map entries into one gauge for each name, and a reader that throws keeps them', () => {
  const counters = caseCounters(new PanelPerformanceCounters());
  assert.deepEqual(counters.snapshot().gauges, {}, 'counters without a reader set a gauge');
  let sizes: Record<string, number> | null = { titles: 3, cache: 0 };
  counters.readHostMapsFrom(() => {
    if (!sizes) throw new Error('reader failed');
    return sizes;
  });
  assert.deepEqual(counters.snapshot().gauges, { 'hostMapEntries:cache': 0, 'hostMapEntries:titles': 3 });
  sizes = { titles: 5, cache: 2 };
  assert.deepEqual(
    counters.snapshot().gauges,
    { 'hostMapEntries:cache': 2, 'hostMapEntries:titles': 5 },
    'a later snapshot did not read the sizes again',
  );
  sizes = null;
  assert.deepEqual(
    counters.snapshot().gauges,
    { 'hostMapEntries:cache': 2, 'hostMapEntries:titles': 5 },
    'a reader that throws changed the gauges',
  );
});
test('a snapshot after the disposal of the counters calls no host map reader and keeps the earlier gauges', () => {
  const counters = caseCounters(new PanelPerformanceCounters());
  let reads = 0;
  counters.readHostMapsFrom(() => {
    reads++;
    return { titles: reads };
  });
  assert.deepEqual(counters.snapshot().gauges, { 'hostMapEntries:titles': 1 });
  counters.dispose();
  assert.deepEqual(
    counters.snapshot().gauges,
    { 'hostMapEntries:titles': 1 },
    'a snapshot after the disposal changed the gauges',
  );
  assert.equal(reads, 1, 'a snapshot after the disposal called the reader');
  let lateReads = 0;
  counters.readHostMapsFrom(() => {
    lateReads++;
    return { titles: 7 };
  });
  assert.deepEqual(
    counters.snapshot().gauges,
    { 'hostMapEntries:titles': 1 },
    'a reader registered after the disposal changed the gauges',
  );
  assert.equal(lateReads, 0, 'a snapshot after the disposal called a reader registered after it');
});
test('the saved snapshot carries refresh stages, discovery, decisions, row posts and work', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1_000, 'window-a'));
  counters.recordRefreshStage('unchanged');
  counters.recordWatcherOperation(
    {
      reason: 'transcript',
      eventCount: 3,
      distinctPathCount: 2,
      waitMs: 1,
      maximumWaitFired: false,
      decision: 'backstopOnly',
      broadReasons: [],
      durationMs: 1,
    },
    [],
    0,
    2,
  );
  counters.recordWatcherOperation(
    {
      reason: 'transcript',
      eventCount: 2,
      distinctPathCount: 2,
      waitMs: 1,
      maximumWaitFired: false,
      decision: 'broad',
      broadReasons: ['unknownPath'],
      durationMs: 1,
    },
    [
      { shape: 'walkedUnlistedCodex', extension: '.jsonl' },
      { shape: 'newBesideClaudeTranscript', extension: '.jsonl' },
    ],
  );
  counters.recordRowPost('render', { whole: true, reason: 'globalMoved:scope', rowsHeld: 2, rowsSent: 2 }, 100);
  counters.recordRowsGap();
  counters.recordWork('dispatchedCostsPost', 3);
  counters.recordGauge('compressedRows', 12);
  const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
    counters: Record<string, unknown>;
  };
  assert.deepEqual(projected.counters.refreshStages, {
    started: 0,
    coalesced: 0,
    unchanged: 1,
    rendered: 0,
    abandoned: 0,
    walkDeadline: 0,
  });
  assert.equal((projected.counters.discovery as { continuations: number }).continuations, 0);
  // Each decision counts once, and each of the two unknown paths counts under its shape and extension. The paths of the
  // batch that left its walk to the poll count under `backstopOnlyPaths` alone.
  assert.deepEqual(projected.counters.watcherDecisions, {
    targeted: 0,
    broad: 1,
    backstopOnly: 1,
    walkListedPaths: 0,
    backstopOnlyPaths: 2,
    broadReasons: { unknownPath: 1 },
    unknownPathShapes: { walkedUnlistedCodex: 1, newBesideClaudeTranscript: 1 },
    unknownPathExtensions: { '.jsonl': 2 },
  });
  assert.deepEqual((projected.counters.rowPosts as Record<string, unknown>).render, {
    whole: { count: 1, serializedBytes: 100, maximumSerializedBytes: 100, unavailableByteCount: 0 },
    delta: { count: 0, serializedBytes: 0, maximumSerializedBytes: 0, unavailableByteCount: 0 },
    wholeReasons: { 'globalMoved:scope': 1 },
    rowsHeld: 2,
    rowsSent: 2,
  });
  assert.equal(projected.counters.rowsGapCount, 1);
  assert.deepEqual(projected.counters.work, { dispatchedCostsPost: 3 });
  assert.deepEqual(projected.counters.gauges, { compressedRows: 12 });
  assert.deepEqual((projected.counters.lastWatcherOperation as { broadReasons: string[] }).broadReasons, [
    'unknownPath',
  ]);
});

// An event loop delay histogram whose readings the test sets, in nanoseconds.
function histogram(readings = { count: 0, max: 0, p99: 0 }) {
  return {
    readings,
    enable: () => true,
    disable: () => true,
    get count() {
      return readings.count;
    },
    get max() {
      return readings.max;
    },
    percentile: (percentile: number) => (percentile === 99 ? readings.p99 : Number.NaN),
  };
}

test('the loop delay measures read milliseconds from the histogram of the extension host loop', () => {
  const loop = histogram();
  const counters = caseCounters(new PanelPerformanceCounters(1_000, 'window-a', undefined, undefined, loop));
  // The histogram measures from its first sample, so it gives no delay before that sample.
  assert.equal(counters.snapshot().loopDelay, null);
  Object.assign(loop.readings, { count: 3, max: 60_500_000, p99: 40_250_000 });
  assert.deepEqual(counters.snapshot().loopDelay, { maxMs: 60.5, p99Ms: 40.25 });
  const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
    counters: { loopDelay: unknown };
  };
  assert.deepEqual(projected.counters.loopDelay, { maxMs: 60.5, p99Ms: 40.25 });
});

interface TickHost {
  cpu: { user: number; system: number };
  rss: number;
  heapUsed: number;
  gc: ((pause: GcPauseRecord) => void) | undefined;
  gcStops: number;
  // The observer of garbage collection fails to register.
  gcFails: boolean;
  // The processor time of the host thread alone, or null for a runtime without the reading.
  threadCpu: { user: number; system: number } | null;
  // The cumulative idle and active time of the host event loop, or null when the reading is missing.
  loop: { idle: number; active: number } | null;
}

// Counters whose loop delay timer runs on fake timers and reads a controlled clock. `tick` fires the timer `delayMs` past
// its due time. The histogram holds no sample, because the kept delays do not depend on it. `startup` runs after the clock
// advances by `startAfterMs` and before the timer starts. With `gcFails`, the garbage collection observer fails to register.
// `reading` runs inside the first processor reading, which the constructor of the counters takes.
function lateTicks(
  startAfterMs = 0,
  startup: (host: TickHost) => void = () => {},
  {
    useSystemSamplers = false,
    initialLoop = { idle: 0, active: 0 },
    gcFails = false,
    reading = undefined as ((host: TickHost) => void) | undefined,
    heapUsed = undefined as HostSamplers['heapUsed'],
  } = {},
) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const clock = { at: 0 };
  const now = vi.fn<() => number>(() => clock.at);
  const host: TickHost = {
    cpu: { user: 0, system: 0 },
    rss: 0,
    heapUsed: 0,
    gc: undefined,
    gcStops: 0,
    gcFails,
    threadCpu: { user: 0, system: 0 },
    loop: initialLoop,
  };
  let firstReading = reading;
  const samplers: HostSamplers = {
    heapUsed,
    cpuUsage: () => {
      const run = firstReading;
      firstReading = undefined;
      run?.(host);
      return { ...host.cpu };
    },
    memory: () => ({ rss: host.rss, heapUsed: host.heapUsed }),
    observeGc: (record) => {
      if (host.gcFails) return null;
      host.gc = record;
      return () => {
        host.gcStops++;
        host.gc = undefined;
      };
    },
    threadCpuUsage: () => (host.threadCpu ? { ...host.threadCpu } : null),
    eventLoopUtilization: () => (host.loop ? { ...host.loop } : null),
  };
  const advance = (ms: number) => {
    clock.at += ms;
    vi.advanceTimersByTime(ms);
  };
  let counters: PanelPerformanceCounters;
  try {
    counters = new PanelPerformanceCounters(
      1_000,
      'window-a',
      { enabled: () => false, emit: () => {} },
      now,
      histogram(),
      useSystemSamplers ? undefined : samplers,
    );
    advance(startAfterMs);
    startup(host);
    counters.startLoopDelayTimer();
  } catch (error) {
    vi.useRealTimers();
    throw error;
  }
  const tick = (delayMs: number) => {
    clock.at += delayMs;
    advance(LOOP_DELAY_PERIOD_MS);
  };
  const largest = () => counters.snapshot().largestLoopDelays;
  const done = () => {
    counters.dispose();
    vi.useRealTimers();
  };
  return { counters, clock, now, advance, tick, largest, done, host };
}

test('the first loop delay tick uses the original deadline and later ticks use a full period', () => {
  const overdue = lateTicks(1_200);
  try {
    overdue.now.mockClear();
    overdue.advance(0);
    const firstTicks = overdue.now.mock.calls.length;
    overdue.advance(LOOP_DELAY_PERIOD_MS);
    assert.deepEqual(overdue.largest(), [], 'arming the timer late reported a false loop delay');
    assert.equal(firstTicks, 1, 'the overdue tick did not fire immediately');
  } finally {
    overdue.done();
  }

  const early = lateTicks(300);
  try {
    early.now.mockClear();
    early.advance(700);
    assert.equal(early.now.mock.calls.length, 1);
    early.advance(LOOP_DELAY_PERIOD_MS - 1);
    assert.equal(early.now.mock.calls.length, 1);
    early.advance(1);
    assert.equal(early.now.mock.calls.length, 2);
  } finally {
    early.done();
  }
});

test('the loop delay list keeps the five largest delays above one second in time order', () => {
  const { counters, tick, largest, done } = lateTicks();
  try {
    // The sixth delay lies between the smallest kept delay and the latest one. The seventh lies below every kept delay.
    for (const delayMs of [3_000, 6_000, 2_000, 7_000, 9_000, 4_000, 1_500]) tick(delayMs);
    assert.deepEqual(
      largest().map((delay) => [delay.atMs, delay.delayMs]),
      [
        [4_000, 3_000],
        [11_000, 6_000],
        [22_000, 7_000],
        [32_000, 9_000],
        [37_000, 4_000],
      ],
    );
    const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
      counters: { largestLoopDelays: unknown };
    };
    assert.deepEqual(projected.counters.largestLoopDelays, largest());
  } finally {
    done();
  }
});

test('a capture before the first histogram sample keeps the loop delays', () => {
  const { counters, tick, done } = lateTicks();
  try {
    tick(2_000);
    const snapshot = counters.snapshot();
    assert.equal(snapshot.loopDelay, null);
    const projected = projectPerformanceDiagnostics(state(snapshot), 2_000) as {
      counters: { loopDelay: unknown; largestLoopDelays: { delayMs: number }[] };
    };
    assert.equal(projected.counters.loopDelay, null);
    assert.deepEqual(
      projected.counters.largestLoopDelays.map((delay) => delay.delayMs),
      [2_000],
    );
  } finally {
    done();
  }
});

test('a loop delay names the stage with the latest time at or before its end when the capture is built', () => {
  const { counters, tick, largest, done } = lateTicks();
  try {
    counters.recordStartup('shellReady', 300);
    tick(2_000);
    // A stage that only the startup history holds, adopted after the tick with an earlier time.
    counters.adoptStartupStage('relationshipsStarted', 2_500);
    // Two stages with equal times. The one recorded later wins.
    counters.adoptStartupStage('panelOpened', 5_000);
    counters.recordStartup('firstCard', 5_000);
    tick(2_000);
    tick(2_000);
    // Stages recorded last: one between the second and the third delay, one before every delay, and one at the exact
    // time of the third.
    counters.recordStartup('completeRender', 6_500);
    counters.recordStartup('catalogReady', 200);
    counters.adoptStartupStage('coldPassPrimed', 9_000);
    assert.deepEqual(
      largest().map((delay) => [delay.atMs, delay.afterStage]),
      [
        [3_000, 'relationshipsStarted'],
        [6_000, 'firstCard'],
        [9_000, 'coldPassPrimed'],
      ],
    );
    // The capture's stage list holds the milestones and the stages of the startup history that it names.
    assert.deepEqual(Object.keys(counters.snapshot().startup!.milestones).sort(), [
      'catalogReady',
      'completeRender',
      'firstCard',
      'panelOpened',
      'shellReady',
    ]);
  } finally {
    done();
  }
});

test('a loop delay longer than one second is kept, and one of one second is not', () => {
  const { tick, largest, done } = lateTicks();
  try {
    tick(500);
    tick(1_000);
    tick(1_000.5);
    assert.deepEqual(
      largest().map((delay) => delay.delayMs),
      [1_000.5],
    );
  } finally {
    done();
  }
});

test('a loop delay lists the refreshes that ended during it and the refreshes still in progress', () => {
  const { counters, clock, tick, largest, done } = lateTicks();
  try {
    // A refresh that ends before the tick is due ran outside the delay.
    counters.refreshBegan('poll')();
    tick(2_000);
    const waiting = counters.refreshBegan('worker-wait');
    const watcherEnded = counters.refreshBegan('watcher');
    clock.at += LOOP_DELAY_PERIOD_MS + 500;
    watcherEnded();
    watcherEnded();
    counters.refreshBegan('trigger')();
    counters.refreshBegan('watcher')();
    tick(2_000);
    // The reasons that ended reset at each tick, and a refresh that ends before the next due time is not listed.
    counters.refreshBegan('enrichment')();
    tick(1_500);
    const reasons = Array.from({ length: 10 }, (_, index) => `reason-${index}`);
    const ends = reasons.map((reason) => counters.refreshBegan(reason));
    clock.at += LOOP_DELAY_PERIOD_MS + 100;
    for (const end of ends.slice(0, 9)) end();
    tick(1_200);
    waiting();
    assert.deepEqual(
      largest().map((delay) => [delay.delayMs, delay.endedDuring, delay.inProgress]),
      [
        [2_000, [], []],
        [3_500, ['watcher', 'trigger'], ['worker-wait']],
        [1_500, [], ['worker-wait']],
        [2_300, reasons.slice(0, 8), ['worker-wait', 'reason-9']],
      ],
    );
    const many = Array.from({ length: 10 }, (_, index) => counters.refreshBegan(`held-${index}`));
    tick(5_000);
    for (const end of many) end();
    assert.deepEqual(
      largest().at(-1)!.inProgress,
      Array.from({ length: 8 }, (_, index) => (index === 0 ? 'reason-9' : `held-${index - 1}`)),
    );
  } finally {
    done();
  }
});

test('a loop delay names the host steps that ended during it, and a step that throws keeps its span', () => {
  const { counters, clock, tick, largest, done } = lateTicks();
  try {
    counters.hostStep('early', () => {
      clock.at += 100;
    });
    tick(2_000);
    clock.at += 1_500;
    counters.hostStep('spendHydrate', () =>
      counters.hostStep('spendLedgerLoad', () => {
        clock.at += 600;
      }),
    );
    assert.throws(
      () =>
        counters.hostStep('thrower', () => {
          clock.at += 700;
          throw new Error('step failed');
        }),
      /step failed/,
    );
    counters.hostStep('short', () => {
      clock.at += 10;
    });
    tick(2_000);
    tick(1_500);
    const steps = [
      [],
      [
        { name: 'spendLedgerLoad', durationMs: 600 },
        { name: 'spendHydrate', durationMs: 600 },
        { name: 'thrower', durationMs: 700 },
        { name: 'short', durationMs: 10 },
      ],
      [],
    ];
    const spans = [
      { name: 'spendLedgerLoad', startMs: 4_600, durationMs: 600 },
      { name: 'spendHydrate', startMs: 4_600, durationMs: 600 },
      { name: 'thrower', startMs: 5_200, durationMs: 700 },
    ];
    const snapshot = counters.snapshot();
    assert.deepEqual(
      largest().map((delay) => delay.steps),
      steps,
    );
    assert.deepEqual(snapshot.largestHostSteps, spans);
    const projected = projectPerformanceDiagnostics(state(snapshot), 2_000) as {
      counters: { largestHostSteps: unknown; largestLoopDelays: { steps: unknown }[] };
    };
    assert.deepEqual(projected.counters.largestHostSteps, spans);
    assert.deepEqual(
      projected.counters.largestLoopDelays.map((delay) => delay.steps),
      steps,
    );
  } finally {
    done();
  }
});

test('a late tick lists the longest steps that ended while it was overdue with their durations', () => {
  const { counters, clock, advance, largest, done } = lateTicks();
  try {
    // An unwrapped block misses the deadline, and a short post ends after it.
    clock.at += 22_000;
    counters.hostStep('webviewPost:activity', () => {
      clock.at += 1;
    });
    advance(LOOP_DELAY_PERIOD_MS);
    // Nine short steps end while the next tick is overdue, and a long step ends after them.
    clock.at += LOOP_DELAY_PERIOD_MS + 500;
    for (let duration = 1; duration <= 9; duration++) {
      counters.hostStep(`short-${duration}`, () => {
        clock.at += duration;
      });
    }
    counters.hostStep('spendLedgerLoad', () => {
      clock.at += 22_000;
    });
    advance(LOOP_DELAY_PERIOD_MS);
    const steps = [
      [{ name: 'webviewPost:activity', durationMs: 1 }],
      [
        { name: 'short-7', durationMs: 7 },
        { name: 'short-8', durationMs: 8 },
        { name: 'short-9', durationMs: 9 },
        { name: 'spendLedgerLoad', durationMs: 22_000 },
      ],
    ];
    assert.deepEqual(
      largest().map((delay) => delay.steps),
      steps,
    );
    const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
      counters: { largestLoopDelays: { steps: unknown }[] };
    };
    assert.deepEqual(
      projected.counters.largestLoopDelays.map((delay) => delay.steps),
      steps,
    );
  } finally {
    done();
  }
});

test('a cost load reports the longest turn up to the turn of its list post, and a load that ends without a post reports none', () => {
  vi.useFakeTimers();
  let at = 0;
  const delay = {
    count: 0,
    max: 0,
    enable: vi.fn<() => boolean>(),
    disable: vi.fn<() => boolean>(),
    percentile: () => 0,
  };
  const counters = new PanelPerformanceCounters(
    0,
    undefined,
    undefined,
    () => at,
    undefined,
    undefined,
    () => delay,
  );
  const measures = () => {
    const { costLoadMs, costLoadTurnMaxMs } = counters.snapshot().gauges;
    return [costLoadMs, costLoadTurnMaxMs];
  };
  try {
    counters.costLoadBegan();
    at = 1_700;
    counters.costLoadTurnEnded();
    at = 5_000;
    counters.costLoadPosted();
    // The monitor holds a short turn until it takes the sample behind the turn of the post.
    delay.max = 30e6;
    vi.advanceTimersByTime(100);
    assert.deepEqual(measures(), [5_000, undefined]);
    Object.assign(delay, { count: 1, max: 2_100e6 });
    vi.advanceTimersByTime(100);
    assert.deepEqual(measures(), [5_000, 2_100]);
    assert.equal(delay.disable.mock.calls.length, 1, 'the monitor still runs');

    // A load that posts in its own turn has no later turn.
    Object.assign(delay, { count: 0, max: 0 });
    counters.costLoadBegan();
    at = 5_400;
    counters.costLoadPosted();
    at = 5_500;
    counters.costLoadTurnEnded();
    assert.deepEqual(measures(), [400, 500]);

    counters.costLoadBegan();
    counters.costLoadTurnEnded();
    counters.dispose();
    counters.costLoadPosted();
    vi.advanceTimersByTime(100);
    assert.deepEqual(measures(), [400, 500]);
    assert.equal(delay.disable.mock.calls.length, 3, 'the disposal left the monitor of the load running');
  } finally {
    counters.dispose();
    vi.useRealTimers();
  }
});

test('a step that spans a wait records its full span, and a late tick sums its steps by name', () => {
  const { counters, clock, advance, largest, done } = lateTicks();
  try {
    // The step starts before a wait of 600 ms and ends after it, before the first tick is due.
    const began = counters.clockMs();
    clock.at += 600;
    counters.hostStepSince('promptAdmission:slice', began);
    assert.deepEqual(counters.snapshot().largestHostSteps, [
      { name: 'promptAdmission:slice', startMs: 0, durationMs: 600 },
    ]);
    // Six short slices and four longer steps of other names end while the tick is overdue.
    clock.at += LOOP_DELAY_PERIOD_MS;
    for (let slice = 0; slice < 6; slice++) {
      const sliceBegan = counters.clockMs();
      clock.at += 150;
      counters.hostStepSince('promptAdmission:slice', sliceBegan);
    }
    for (const [name, duration] of [
      ['a', 200],
      ['b', 250],
      ['c', 300],
      ['d', 350],
    ] as const)
      counters.hostStep(name, () => {
        clock.at += duration;
      });
    advance(LOOP_DELAY_PERIOD_MS);
    const [delay] = largest();
    assert.deepEqual(
      delay.steps.map((step) => step.name),
      ['a', 'b', 'c', 'd'],
      'a short slice entered the longest steps',
    );
    const stepNames = [
      { name: 'promptAdmission:slice', count: 6, totalMs: 900 },
      { name: 'd', count: 1, totalMs: 350 },
      { name: 'c', count: 1, totalMs: 300 },
      { name: 'b', count: 1, totalMs: 250 },
    ];
    assert.deepEqual(delay.stepNames, stepNames);
    const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
      counters: { largestLoopDelays: { stepNames: unknown }[] };
    };
    assert.deepEqual(projected.counters.largestLoopDelays[0].stepNames, stepNames);
    // The next late tick ends no step, so it carries no step name of the tick before.
    clock.at += 1_500;
    advance(LOOP_DELAY_PERIOD_MS);
    const next = largest()[1];
    assert.deepEqual([next?.stepCount, next?.stepNames], [0, []], 'a late tick kept the step names of the tick before');
  } finally {
    done();
  }
});

test('a late tick sums the steps of names past its bound under other, and counts every step', () => {
  const { counters, clock, advance, largest, done } = lateTicks();
  try {
    clock.at += LOOP_DELAY_PERIOD_MS + 500;
    // The first names fill the map with steps of 1 ms. The steps of the later names take 100 ms each.
    const bound = 32;
    const names = 40;
    for (let index = 0; index < names; index++)
      counters.hostStep(`webviewMessage:type-${index}`, () => {
        clock.at += index < bound ? 1 : 100;
      });
    const held = (counters as unknown as { overdueStepNames: Map<string, unknown> }).overdueStepNames.size;
    assert.ok(held <= bound + 1, `one tick held ${held} step names`);
    advance(LOOP_DELAY_PERIOD_MS);
    const [delay] = largest();
    const later = names - bound;
    assert.deepEqual(
      [delay.stepCount, delay.stepTotalMs, delay.stepNames[0]],
      [names, bound + later * 100, { name: 'other', count: later, totalMs: later * 100 }],
    );
  } finally {
    done();
  }
});

test('the host step list keeps the ten longest steps of at least 500 ms in the order they ended', () => {
  const { counters, clock, done } = lateTicks();
  try {
    for (const duration of [500, 499]) {
      counters.hostStep(`s${duration}`, () => {
        clock.at += duration;
      });
    }
    assert.deepEqual(counters.snapshot().largestHostSteps, [{ name: 's500', startMs: 0, durationMs: 500 }]);
    for (const duration of [900, 700, 800, 600, 1_000, 550, 1_200, 650, 750, 1_100, 850]) {
      counters.hostStep(`s${duration}`, () => {
        clock.at += duration;
      });
    }
    assert.deepEqual(counters.snapshot().largestHostSteps, [
      { name: 's900', startMs: 999, durationMs: 900 },
      { name: 's700', startMs: 1_899, durationMs: 700 },
      { name: 's800', startMs: 2_599, durationMs: 800 },
      { name: 's600', startMs: 3_399, durationMs: 600 },
      { name: 's1000', startMs: 3_999, durationMs: 1_000 },
      { name: 's1200', startMs: 5_549, durationMs: 1_200 },
      { name: 's650', startMs: 6_749, durationMs: 650 },
      { name: 's750', startMs: 7_399, durationMs: 750 },
      { name: 's1100', startMs: 8_149, durationMs: 1_100 },
      { name: 's850', startMs: 9_249, durationMs: 850 },
    ]);
  } finally {
    done();
  }
});

test('a late tick gives the processor time since the previous tick and the memory of the host', () => {
  const { counters, host, tick, largest, done } = lateTicks();
  try {
    host.cpu = { user: 400_000, system: 100_000 };
    tick(500);
    host.cpu = { user: 2_400_000, system: 600_000 };
    host.rss = 3 * 1024 ** 3;
    host.heapUsed = 512 * 1024 ** 2;
    tick(2_000);
    const readings = [[2_000, 2_500, 3_072, 512]];
    assert.deepEqual(
      largest().map((delay) => [delay.delayMs, delay.cpuMs, delay.rssMb, delay.heapUsedMb]),
      readings,
    );
    const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
      counters: { largestLoopDelays: ReturnType<typeof largest> };
    };
    assert.deepEqual(
      projected.counters.largestLoopDelays.map((delay) => [delay.delayMs, delay.cpuMs, delay.rssMb, delay.heapUsedMb]),
      readings,
    );
  } finally {
    done();
  }
});

test('a late tick gives the loop utilization, the host thread time and the steps that ended while it was overdue', () => {
  const { counters, clock, host, tick, largest, done } = lateTicks();
  try {
    host.loop = { idle: 900, active: 100 };
    host.threadCpu = { user: 50_000, system: 10_000 };
    tick(500);
    // A step that ends before the next due time is not part of the next late tick.
    counters.hostStep('early', () => {
      clock.at += 5;
    });
    clock.at += LOOP_DELAY_PERIOD_MS + 200;
    counters.hostStep('codexOpenings:post', () =>
      counters.hostStep('workerPost:codex-openings-save', () => {
        clock.at += 3;
      }),
    );
    counters.hostStep('webviewPost:health', () => {
      clock.at += 4;
    });
    host.loop = { idle: 1_400, active: 9_100 };
    host.threadCpu = { user: 8_050_000, system: 510_000 };
    tick(1_800);
    // Without a thread reading the host thread time is null, and the step totals start again at zero.
    host.threadCpu = null;
    host.loop = { idle: 1_500, active: 12_100 };
    tick(3_000);
    const readings = [
      [3_012, 9_000, 500, 8_500, 3, 10],
      [3_000, 3_000, 100, null, 0, 0],
    ];
    const fields = (delay: ReturnType<typeof largest>[number]) => [
      delay.delayMs,
      delay.loopActiveMs,
      delay.loopIdleMs,
      delay.hostCpuMs,
      delay.stepCount,
      delay.stepTotalMs,
    ];
    assert.deepEqual(largest().map(fields), readings);
    const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
      counters: { largestLoopDelays: ReturnType<typeof largest> };
    };
    assert.deepEqual(projected.counters.largestLoopDelays.map(fields), readings);
  } finally {
    done();
  }
});

test('a late tick reports null loop times when the runtime gives two zero readings', () => {
  const loop = vi.spyOn(performance, 'eventLoopUtilization').mockReturnValue({ idle: 0, active: 0, utilization: 0 });
  try {
    const { counters, tick, largest, done } = lateTicks(0, undefined, { useSystemSamplers: true });
    try {
      tick(2_000);
      const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
        counters: { largestLoopDelays: ReturnType<typeof largest> };
      };
      assert.deepEqual(
        projected.counters.largestLoopDelays.map((delay) => [delay.loopActiveMs, delay.loopIdleMs]),
        [[null, null]],
      );
    } finally {
      done();
    }
  } finally {
    loop.mockRestore();
  }
});

test('late ticks report null loop times on both sides of a missing reading', () => {
  const { host, tick, largest, done } = lateTicks(0, undefined, { initialLoop: { idle: 200, active: 100 } });
  try {
    host.loop = { idle: 2_500, active: 800 };
    tick(2_000);
    host.loop = null;
    tick(2_000);
    host.loop = { idle: 4_100, active: 5_200 };
    tick(2_000);
    host.loop = { idle: 5_900, active: 6_400 };
    tick(2_000);
    assert.deepEqual(
      largest().map((delay) => [delay.loopActiveMs, delay.loopIdleMs]),
      [
        [700, 2_300],
        [null, null],
        [null, null],
        [1_200, 1_800],
      ],
    );
  } finally {
    done();
  }
});

test('the first late tick counts the processor time of the startup work before the timer starts', () => {
  // The startup work runs 21 s on the processor between the start of the counters and the start of the timer.
  const { advance, largest, done } = lateTicks(21_000, (host) => {
    host.cpu = { user: 20_000_000, system: 1_000_000 };
  });
  try {
    advance(0);
    assert.deepEqual(
      largest().map((delay) => [delay.delayMs, delay.cpuMs]),
      [[20_000, 21_000]],
    );
  } finally {
    done();
  }
});

test('the first late tick counts a garbage collection pause before the timer starts', () => {
  // The startup work holds a pause of 2 s between the start of the counters and the start of the timer.
  const { advance, largest, done } = lateTicks(21_000, (host) => {
    host.gc?.({ startMs: 5_000, durationMs: 2_000, kind: 'major' });
  });
  try {
    advance(0);
    assert.deepEqual(
      largest().map((delay) => [delay.delayMs, delay.gcMs, delay.gcCount]),
      [[20_000, 2_000, 1]],
      'the pause before the timer started is missing from the first late tick',
    );
  } finally {
    done();
  }
});

test('the first late tick counts a pause that the observer reports during the first readings of the counters', () => {
  // During the first processor reading, the observer reports a pause of 2 s from the origin of the first tick and a
  // pause of 3 s that started before that origin.
  const { counters, advance, largest, done } = lateTicks(21_000, undefined, {
    reading: (host) => {
      host.gc?.({ startMs: 0, durationMs: 2_000, kind: 'major' });
      host.gc?.({ startMs: -5_000, durationMs: 3_000, kind: 'minor' });
    },
  });
  try {
    advance(0);
    assert.deepEqual(
      largest().map((delay) => [delay.delayMs, delay.gcMs, delay.gcCount]),
      [[20_000, 2_000, 1]],
      'the pause during the first readings is missing from the first late tick',
    );
    assert.deepEqual(
      counters.snapshot().largestGcPauses.map(({ startMs }) => startMs),
      [0, -5_000],
    );
  } finally {
    done();
  }
});

test('a garbage collection pause that the observer reports after disposal changes no snapshot value', () => {
  const { counters, host, tick, done } = lateTicks();
  try {
    // The late tick fires at 3 s and holds the span from 0 to 3 s.
    tick(2_000);
    host.gc!({ startMs: 500, durationMs: 300, kind: 'major' });
    const record = host.gc!;
    counters.dispose();
    const values = () => {
      const { largestGcPauses, largestLoopDelays } = counters.snapshot();
      return { largestGcPauses, largestLoopDelays };
    };
    const before = values();
    record({ startMs: 1_500, durationMs: 400, kind: 'minor' });
    record({ startMs: 3_500, durationMs: 400, kind: 'major' });
    assert.deepEqual(values(), before, 'a pause reported after disposal changed the snapshot');
  } finally {
    done();
  }
});

test('counters whose first processor reading throws stop their garbage collection observer and their loop delay histogram', () => {
  const failure = new Error('processor reading failed');
  const loop = histogram();
  let enabled = false;
  loop.enable = () => (enabled = true);
  loop.disable = () => {
    const was = enabled;
    enabled = false;
    return was;
  };
  let registered = 0;
  let stops = 0;
  const samplers: HostSamplers = {
    cpuUsage: () => {
      throw failure;
    },
    memory: () => ({ rss: 0, heapUsed: 0 }),
    observeGc: () => {
      registered++;
      return () => stops++;
    },
    threadCpuUsage: () => null,
    eventLoopUtilization: () => null,
  };
  assert.throws(
    () =>
      new PanelPerformanceCounters(
        1_000,
        'window-a',
        { enabled: () => false, emit: () => {} },
        () => 0,
        loop,
        samplers,
      ),
    (error) => error === failure,
  );
  assert.equal(registered, 1, 'the counters never registered the garbage collection observer');
  assert.equal(stops, 1, 'the counters that failed to construct left their garbage collection observer');
  assert.equal(enabled, false, 'the counters that failed to construct left their loop delay histogram enabled');
});

test('counters whose processor reading and observer stop both throw still throw the reading error and disable the histogram', () => {
  const failure = new Error('processor reading failed');
  const loop = histogram();
  let enabled = false;
  let stops = 0;
  loop.enable = () => (enabled = true);
  loop.disable = () => {
    const was = enabled;
    enabled = false;
    return was;
  };
  const samplers: HostSamplers = {
    cpuUsage: () => {
      throw failure;
    },
    memory: () => ({ rss: 0, heapUsed: 0 }),
    observeGc: () => () => {
      stops++;
      throw new Error('observer stop failed');
    },
    threadCpuUsage: () => null,
    eventLoopUtilization: () => null,
  };
  assert.throws(
    () =>
      new PanelPerformanceCounters(
        1_000,
        'window-a',
        { enabled: () => false, emit: () => {} },
        () => 0,
        loop,
        samplers,
      ),
    (error) => error === failure,
  );
  assert.equal(enabled, false, 'the counters that failed to construct left their loop delay histogram enabled');
  assert.equal(stops, 1, 'the counters that failed to construct did not call their observer stop once');
});

test('the capture says whether the garbage collection observer registered', () => {
  for (const gcFails of [false, true]) {
    const { counters, done } = lateTicks(0, undefined, { gcFails });
    try {
      const snapshot = counters.snapshot();
      assert.equal(snapshot.gcObserved, !gcFails);
      const projected = projectPerformanceDiagnostics(state(snapshot), 2_000) as { counters: { gcObserved: unknown } };
      assert.equal(projected.counters.gcObserved, !gcFails);
    } finally {
      done();
    }
  }
});

test('major collections count and sample the heap even below the pause floor', () => {
  const mib = 1024 ** 2;
  let heap = 100.24 * mib;
  const heapUsed = vi.fn<() => number>(() => heap);
  const { counters, host, advance, done } = lateTicks(0, undefined, { heapUsed });
  const collect = host.gc!;
  try {
    const reading = () => {
      const { work, gauges } = counters.snapshot();
      return [
        work.majorGcObserved,
        work.majorGcHeapSkipped,
        gauges['heapAfterMajorGcMiB:last'],
        gauges['heapAfterMajorGcMiB:min'],
        gauges['heapAfterMajorGcMiB:max'],
        heapUsed.mock.calls.length,
      ];
    };
    advance(160);
    collect({ startMs: 10, durationMs: 150, kind: 'minor' });
    assert.deepEqual(reading(), [undefined, undefined, undefined, undefined, undefined, 0]);
    advance(91);
    collect({ startMs: 200, durationMs: 1, kind: 'major' });
    assert.deepEqual(reading(), [1, undefined, 100.2, 100.2, 100.2, 1]);
    heap = 230.76 * mib;
    advance(199);
    collect({ startMs: 300, durationMs: 150, kind: 'major' });
    heap = 185 * mib;
    advance(51);
    collect({ startMs: 500, durationMs: 1, kind: 'major' });
    assert.deepEqual(reading(), [3, undefined, 185, 100.2, 230.8, 3]);
    heap = 300 * mib;
    advance(151);
    collect({ startMs: 600, durationMs: 1, kind: 'major' });
    assert.deepEqual(reading(), [4, 1, 185, 100.2, 230.8, 3]);
    heap = Number.NaN;
    advance(49);
    collect({ startMs: 700, durationMs: 1, kind: 'major' });
    assert.deepEqual(reading(), [5, 1, 185, 100.2, 230.8, 4]);
    counters.dispose();
    collect({ startMs: 800, durationMs: 150, kind: 'major' });
    assert.deepEqual(reading(), [5, 1, 185, 100.2, 230.8, 4]);
  } finally {
    done();
  }
});

test('the garbage collection list keeps the five longest pauses of at least 100 ms and stops with the counters', () => {
  const { counters, host, done } = lateTicks();
  try {
    const floor: GcPauseRecord = { startMs: 20, durationMs: 100, kind: 'major' };
    host.gc!({ startMs: 10, durationMs: 99, kind: 'minor' });
    host.gc!(floor);
    assert.deepEqual(counters.snapshot().largestGcPauses, [floor]);
    const pauses: GcPauseRecord[] = [
      { startMs: 30, durationMs: 400, kind: 'incremental' },
      { startMs: 40, durationMs: 150, kind: 'major' },
      { startMs: 50, durationMs: 300, kind: 'weakcb' },
      { startMs: 60, durationMs: 250, kind: 'unknown' },
      { startMs: 70, durationMs: 120, kind: 'major' },
    ];
    for (const pause of pauses) host.gc!(pause);
    const snapshot = counters.snapshot();
    assert.deepEqual(snapshot.largestGcPauses, pauses);
    const projected = projectPerformanceDiagnostics(state(snapshot), 2_000) as {
      counters: { largestGcPauses: unknown };
    };
    assert.deepEqual(projected.counters.largestGcPauses, pauses);
    assert.equal(gcPauseKind(constants.NODE_PERFORMANCE_GC_MAJOR), 'major');
    assert.equal(gcPauseKind(constants.NODE_PERFORMANCE_GC_MINOR), 'minor');
    assert.equal(gcPauseKind(undefined), 'unknown');
  } finally {
    done();
  }
  assert.equal(host.gcStops, 1);
});

test('a late tick sums every garbage collection pause that started in its span, also one reported after the tick', () => {
  const { counters, host, tick, largest, done } = lateTicks();
  try {
    // The first tick fires at 1 500 and is not kept. The span of the second tick runs from 1 500 to 4 500.
    tick(500);
    host.gc!({ startMs: 1_600, durationMs: 20, kind: 'minor' });
    tick(2_000);
    // The observer reports a pause after it ends, so these two arrive after the tick. One started inside the span, and one
    // started 1 ms before it.
    host.gc!({ startMs: 4_000, durationMs: 150, kind: 'major' });
    host.gc!({ startMs: 1_499, durationMs: 40, kind: 'minor' });
    const fields = largest().map((delay) => [delay.atMs, delay.gcMs, delay.gcCount]);
    assert.deepEqual(fields, [[4_500, 170, 2]]);
    const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
      counters: { largestLoopDelays: ReturnType<typeof largest> };
    };
    assert.deepEqual(
      projected.counters.largestLoopDelays.map((delay) => [delay.atMs, delay.gcMs, delay.gcCount]),
      fields,
    );
    // The next late tick has no pause in its span, so it carries no pause of the tick before.
    tick(1_500);
    assert.deepEqual(
      largest().map((delay) => [delay.atMs, delay.gcMs, delay.gcCount]),
      [...fields, [7_000, 0, 0]],
      'a late tick kept the garbage collection sums of the tick before',
    );
  } finally {
    done();
  }
});

test('a worker message wait counts by kind, keeps the longest wait and size, and names the late tick it arrived in', () => {
  const { counters, clock, tick, largest, done } = lateTicks();
  try {
    counters.recordWorkerWait('compressedFacts', 1_000, 1_040, 512);
    counters.recordWorkerWait('compressedFacts', 2_000, 2_010, 2_048);
    // A post time after the arrival comes from clocks that disagree, so it records no wait.
    counters.recordWorkerWait('metadata', 3_000, 2_995, null);
    const { work, gauges } = counters.snapshot();
    assert.deepEqual(Object.fromEntries(Object.entries(work).filter(([name]) => name.startsWith('workerMessage'))), {
      'workerMessageWait:compressedFacts': 2,
      'workerMessageWaitMs:compressedFacts': 50,
      'workerMessageWait:metadata': 1,
      'workerMessageWaitMs:metadata': 0,
      workerMessageWaitSkew: 1,
    });
    assert.deepEqual(gauges, {
      'workerMessageWaitMaxMs:compressedFacts': 40,
      'workerMessageBytesMax:compressedFacts': 2_048,
      'workerMessageWaitMaxMs:metadata': 0,
    });
    // Two messages arrive while the first tick is overdue.
    clock.at += LOOP_DELAY_PERIOD_MS + 300;
    counters.recordWorkerWait('window', 0, 900, null);
    counters.recordWorkerWait('metadata', 0, 700, null);
    tick(2_000);
    // A long wait that arrives before the next tick is due names no tick.
    counters.recordWorkerWait('metadata', 0, 5_000, null);
    tick(1_500);
    const waits = largest().map((delay) => [delay.workerWaitMaxMs, delay.workerWaitKind]);
    assert.deepEqual(waits, [
      [900, 'window'],
      [null, null],
    ]);
    const projected = projectPerformanceDiagnostics(state(counters.snapshot()), 2_000) as {
      counters: { largestLoopDelays: ReturnType<typeof largest> };
    };
    assert.deepEqual(
      projected.counters.largestLoopDelays.map((delay) => [delay.workerWaitMaxMs, delay.workerWaitKind]),
      waits,
    );
  } finally {
    done();
  }
});

test('disposed counters stop the loop delay sampler', () => {
  const counters = new PanelPerformanceCounters(1_000, 'window-a');
  const sampler = (counters as unknown as { loopDelay: { disable(): boolean } }).loopDelay;
  counters.dispose();
  // `disable` answers false when the sampler already stopped.
  assert.equal(sampler.disable(), false, 'the sampler still ran after dispose');
});

test('released panels leave no diagnostic entry after repeated disposal', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1_000, 'window-a'));
  const disposedPanel = {};
  counters.registerPanel(disposedPanel);
  counters.recordMessage('render', 20, disposedPanel);
  counters.releasePanel(disposedPanel);
  counters.releasePanel(disposedPanel);

  const replacementPanel = {};
  counters.registerPanel(replacementPanel);
  assert.deepEqual(counters.snapshot().panelPosts, { 'panel-2': {} });
  assert.deepEqual(counters.snapshot().panelReplies, { 'panel-2': {} });
});

test('the diagnostics projector emits the schema and only its redacted allowlist', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1_000, 'window-a'));
  counters.recordCapture();
  const input = state(counters.snapshot()) as ReturnType<typeof state> & {
    prompt: string;
    transcript: unknown;
    environment: unknown;
  };
  input.prompt = 'secret prompt';
  input.transcript = { text: 'secret transcript' };
  input.environment = { TOKEN: 'secret' };

  const projected = projectPerformanceDiagnostics(input, 2_000) as Record<string, unknown>;

  assert.equal(projected.schemaVersion, PERFORMANCE_DIAGNOSTICS_SCHEMA_VERSION);
  assert.equal(projected.capturedAt, '1970-01-01T00:00:02.000Z');
  assert.equal((projected.panel as { activeChildCount: number }).activeChildCount, 4);
  assert.deepEqual((projected as { rail: unknown }).rail, {
    listedSessionCount: 12,
    parsedSessionCount: 3,
    rowCount: 13,
    pinCount: 4,
    archiveCount: 2,
    messageType: 'render',
    messageSerializedBytes: 900,
  });
  assert.equal(JSON.stringify(projected).includes('secret'), false);
  assert.deepEqual(Object.keys(projected).sort(), [
    'cacheBytes',
    'capturedAt',
    'counters',
    'ledger',
    'panel',
    'rail',
    'redaction',
    'schemaVersion',
    'watcher',
  ]);
});

test('an unavailable field is explicit without dropping the rest of the snapshot', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1_000));
  const input = state(counters.snapshot());
  input.rail.listedSessionCount = { unavailable: 'No catalog has been built.' };

  const projected = projectPerformanceDiagnostics(input, 2_000) as {
    rail: { listedSessionCount: unknown; pinCount: number };
  };

  assert.deepEqual(projected.rail.listedSessionCount, { unavailable: 'No catalog has been built.' });
  assert.equal(projected.rail.pinCount, 4);
});

test('capturing changes only the capture counter', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1_000, 'window-a'));
  counters.recordRefresh('poll', 3);
  counters.recordMessage('rail', 20);
  const before = counters.snapshot();

  counters.recordCapture();

  const after = counters.snapshot();
  assert.equal(after.captureCount, before.captureCount + 1);
  assert.deepEqual(after.refreshes, before.refreshes);
  assert.deepEqual(after.messages, before.messages);
  assert.deepEqual(after.panelPosts, before.panelPosts);
  assert.deepEqual(after.panelMessages, before.panelMessages);
  assert.deepEqual(after.panelReplies, before.panelReplies);
  assert.equal(after.watcherOperationCount, before.watcherOperationCount);
  assert.equal(after.ledgerSaveCount, before.ledgerSaveCount);
});

test('serialized message bytes use UTF-8 and unavailable values stay explicit in counters', () => {
  assert.equal(serializedMessageBytes({ type: 'x', text: 'é' }), Buffer.byteLength('{"type":"x","text":"é"}', 'utf8'));
  const circular: { self?: unknown } = {};
  circular.self = circular;
  assert.equal(serializedMessageBytes(circular), null);
});

test('render and rail messages have explicit production byte budgets', () => {
  assert.equal(messageByteBudget('render'), 250_000);
  assert.equal(messageByteBudget('rail'), 1_100_000);
  assert.equal(messageByteBudget('queryContext'), 1_100_000);
  assert.equal(messageByteBudget('usage'), null);
});

// Startup, refresh, message, and watcher events carry their measured values.

test('every counted operation reaches the sink once, with what it cost', () => {
  const events: [string, Record<string, unknown>][] = [];
  const counters = caseCounters(
    new PanelPerformanceCounters(1_000, {
      enabled: () => true,
      emit: (event, record) => {
        events.push([event, record]);
      },
    }),
  );
  counters.recordStartup('firstCard', 89_000.4);
  counters.recordStartup('firstCard', 95_000);
  counters.recordRefresh('watcher', 12.6);
  counters.recordMessage('render', 300_000);
  counters.recordWatcherOperation({
    reason: 'watcher',
    eventCount: 2,
    distinctPathCount: 1,
    waitMs: 5,
    maximumWaitFired: false,
    decision: 'targeted',
    broadReasons: [],
    durationMs: 7.4,
  });
  counters.recordRefreshStage('rendered');
  counters.recordCapture();

  assert.deepEqual(
    events.map(([event]) => event),
    ['startup', 'refresh', 'message', 'watcher'],
    'a counted operation reaches the log twice, or an operation a reader needs reaches it never',
  );
  assert.deepEqual(events[0][1], { milestone: 'firstCard', elapsedMs: 89_000 });
  assert.deepEqual(events[1][1], { reason: 'watcher', durationMs: 13 });
  assert.deepEqual(events[2][1], { kind: 'render', bytes: 300_000 });
  assert.equal(events[3][1].id, 1);
  assert.equal(events[3][1].durationMs, 7);
  assert.equal(
    caseCounters(new PanelPerformanceCounters(1_000)).snapshot().startedAt,
    '1970-01-01T00:00:01.000Z',
    'a host that hands over no sink cannot count at all',
  );
});

// A disabled sink skips message, refresh, and watcher payloads. Startup still emits its payload.

test('a counted operation builds no record while nothing reads the sink', () => {
  const events: string[] = [];
  let asked = 0;
  const counters = caseCounters(
    new PanelPerformanceCounters(1_000, {
      enabled: () => {
        asked++;
        return false;
      },
      emit: (event) => {
        events.push(event);
      },
    }),
  );
  counters.recordMessage('render', 300_000);
  counters.recordRefresh('watcher', 12);
  counters.recordWatcherOperation({
    reason: 'watcher',
    eventCount: 2,
    distinctPathCount: 1,
    waitMs: 5,
    maximumWaitFired: false,
    decision: 'targeted',
    broadReasons: [],
    durationMs: 7,
  });

  assert.deepEqual(events, [], 'a counted operation built a record for a sink that reads nothing');
  assert.equal(asked, 3, 'a counted operation reached the sink without asking whether anything reads it');
  assert.equal(counters.snapshot().messages.render.count, 1, 'a silent sink stopped the counters counting');

  // The startup threshold rides on this event and runs whatever the setting says.
  counters.recordStartup('firstCard', 89_000);
  assert.deepEqual(events, ['startup'], 'a slow startup reaches nobody while the log is off');
});

const CAPTURED_AT = Date.UTC(2026, 8, 21, 4, 5, 6, 700);
const ROOT = path.resolve(path.sep === '\\' ? 'C:\\arc-capture' : '/arc-capture');
const SNAPSHOT = { schemaVersion: PERFORMANCE_DIAGNOSTICS_SCHEMA_VERSION, panel: { hostCount: 1 } };

// Capture the save dialog, file writes, failure reports, and destination announcements.

function capture(options: { picks?: string | null; failure?: string } = {}) {
  const written: { file: string; contents: string }[] = [];
  const asked: (string | null)[] = [];
  const reported: PerformanceDiagnosticsFailure[] = [];
  const announced: string[] = [];
  return {
    written,
    asked,
    reported,
    announced,
    ask: (suggested: string | null): Promise<string | null> => {
      asked.push(suggested);
      return Promise.resolve(options.picks ?? null);
    },
    write: (file: string, contents: string): Promise<void> => {
      if (options.failure) {
        return Promise.reject(new Error(options.failure));
      }
      written.push({ file, contents });
      return Promise.resolve();
    },
    report: (failure: PerformanceDiagnosticsFailure): void => {
      reported.push(failure);
    },
    announce: (file: string): void => {
      announced.push(file);
    },
  };
}

test('a capture writes to the path it is given, and asks nobody', async () => {
  const sink = capture();
  const file = path.join(ROOT, 'startup.json');
  const written = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    target: file,
    environment: {},
    workspaceFolder: null,
    capturedAt: CAPTURED_AT,
    ...sink,
  });

  assert.equal(written, file, 'a capture given a path did not answer with the file it wrote');
  assert.deepEqual(sink.asked, [], 'a capture given a path still opened the dialog');
  assert.deepEqual(
    sink.written,
    [{ file, contents: `${JSON.stringify(SNAPSHOT, null, 2)}\n` }],
    'the snapshot did not reach the named file as formatted JSON',
  );

  // Resolve relative destinations against the open folder.

  const relative = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    target: 'out/startup.json',
    environment: {},
    workspaceFolder: ROOT,
    capturedAt: CAPTURED_AT,
    ...capture(),
  });
  assert.equal(
    relative,
    path.join(ROOT, 'out', 'startup.json'),
    'a relative path was not read against the open folder',
  );
  assert.deepEqual(sink.announced, [], 'a capture told the caller where its own named file went');
});

test('a relative destination with no folder open is refused and nothing is written', async () => {
  // A relative destination requires an open folder.

  const sink = capture();
  const refused = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    target: 'out/startup.json',
    environment: {},
    workspaceFolder: null,
    capturedAt: CAPTURED_AT,
    ...sink,
  });

  assert.equal(refused, null, 'a relative path with no folder open answered with a file');
  assert.deepEqual(sink.written, [], 'a relative path with no folder open was written somewhere');
  assert.deepEqual(sink.asked, [], 'a refused path fell through to the dialog');
  assert.equal(sink.reported.length, 1, 'a refused path told the caller nothing, or told it twice');
  assert.equal(sink.reported[0].file, null, 'a refused path named a file that was never a file');
  assert.ok(
    sink.reported[0].message.includes('out/startup.json'),
    'the refusal does not name the path it could not read',
  );
  assert.ok(
    sink.reported[0].reason.includes('out/startup.json'),
    'the reason in the log does not name the path it could not read',
  );

  // The variable names a directory, and it is read the same way.
  const variable = capture();
  const alsoRefused = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    environment: { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: 'snapshots' },
    workspaceFolder: null,
    capturedAt: CAPTURED_AT,
    ...variable,
  });
  assert.equal(alsoRefused, null, 'a relative output directory with no folder open answered with a file');
  assert.deepEqual(variable.written, [], 'a relative output directory with no folder open was written somewhere');
  assert.equal(variable.reported.length, 1, 'a refused output directory told the caller nothing');
});

test('a destination the file system refuses answers with no file and carries its reason', async () => {
  // Writing onto an existing directory produces a filesystem error.

  const root = tempDir('arc-capture-');
  const onto = { write: (file: string, contents: string) => fs.writeFile(file, contents, 'utf8') };

  const atDirectory = capture();
  const overDirectory = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    target: root,
    environment: {},
    workspaceFolder: null,
    capturedAt: CAPTURED_AT,
    ...atDirectory,
    ...onto,
  });
  assert.equal(overDirectory, null, 'a capture aimed at a directory answered with a file');
  assert.equal(atDirectory.reported.length, 1, 'a capture aimed at a directory reported nothing');
  assert.equal(atDirectory.reported[0].file, root, 'the failure does not name the directory it was aimed at');
  assert.ok(atDirectory.reported[0].message.includes(root), 'the failure does not name the target it could not write');
  assert.ok(atDirectory.reported[0].reason.length > 0, 'the failure carries nothing the file system said');

  // A neighboring file succeeds with the same writer.

  const beside = path.join(root, 'startup.json');
  const good = capture();
  const wrote = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    target: beside,
    environment: {},
    workspaceFolder: null,
    capturedAt: CAPTURED_AT,
    ...good,
    ...onto,
  });
  assert.equal(wrote, beside, 'a target in a directory that is there was not written');
  assert.deepEqual(good.reported, [], 'a capture that wrote its file still reported a failure');
  assert.equal(
    await fs.readFile(beside, 'utf8'),
    `${JSON.stringify(SNAPSHOT, null, 2)}\n`,
    'the file on disk is not the formatted snapshot',
  );
});

test('the output directory variable captures a stamped file with no argument and no dialog', async () => {
  const sink = capture();
  const directory = path.join(ROOT, 'snapshots');
  const written = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    environment: { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: directory },
    workspaceFolder: ROOT,
    capturedAt: CAPTURED_AT,
    ...sink,
  });

  assert.equal(
    written,
    path.join(directory, performanceDiagnosticsFileName(CAPTURED_AT)),
    'the variable did not name the directory the capture was written into',
  );
  assert.deepEqual(sink.asked, [], 'a run with the variable set still waited on the dialog');
  assert.ok(!path.basename(written ?? '').includes(':'), 'the stamped file name carries a character Windows refuses');
  assert.equal(sink.written.length, 1, 'the variable wrote no snapshot, or wrote more than one');
  // A capture selected through the output directory variable announces its destination.

  assert.deepEqual(
    sink.announced,
    [written],
    'a capture aimed by the variable left the reader with no way to find the file',
  );
});

test('a named path beats the output directory variable', async () => {
  const sink = capture();
  const file = path.join(ROOT, 'named.json');
  const written = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    target: file,
    environment: { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: path.join(ROOT, 'snapshots') },
    workspaceFolder: ROOT,
    capturedAt: CAPTURED_AT,
    ...sink,
  });

  assert.equal(written, file, 'the variable took the capture away from the path the caller named');
  assert.deepEqual(sink.asked, [], 'the dialog opened with a path and a variable both set');
  assert.deepEqual(sink.announced, [], 'a caller that named the file was told where its file went');
});

test('with no path and no variable the reader picks the file', async () => {
  const picked = path.join(ROOT, 'picked.json');
  const sink = capture({ picks: picked });
  const written = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    environment: {},
    workspaceFolder: ROOT,
    capturedAt: CAPTURED_AT,
    ...sink,
  });

  assert.equal(written, picked, 'the file the reader picked was not the file written');
  assert.deepEqual(
    sink.asked,
    [path.join(ROOT, performanceDiagnosticsFileName(CAPTURED_AT))],
    'the dialog opened on no suggested file, or on the wrong one',
  );
  assert.deepEqual(sink.announced, [], 'the reader who picked the file was told where it went');

  // Dismissing the dialog leaves no snapshot.
  const dismissed = capture({ picks: null });
  const nothing = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    environment: {},
    workspaceFolder: ROOT,
    capturedAt: CAPTURED_AT,
    ...dismissed,
  });
  assert.equal(nothing, null, 'a closed dialog answered with a file');
  assert.deepEqual(dismissed.written, [], 'a closed dialog still wrote a snapshot');
  assert.deepEqual(dismissed.reported, [], 'a closed dialog was reported to the reader as a failure');
});

test('a path that cannot be written is reported, and answers with no file', async () => {
  const sink = capture({ failure: 'EACCES: permission denied' });
  const file = path.join(ROOT, 'locked', 'startup.json');
  const written = await savePerformanceDiagnosticsSnapshot({
    snapshot: SNAPSHOT,
    target: file,
    environment: {},
    workspaceFolder: ROOT,
    capturedAt: CAPTURED_AT,
    ...sink,
  });

  assert.equal(written, null, 'a failed write answered with a file that is not there');
  assert.equal(sink.reported.length, 1, 'a failed write told the reader nothing, or told them twice');
  assert.equal(sink.reported[0].file, file, 'the log record does not name the file it could not write');
  assert.ok(sink.reported[0].message.includes(file), 'the failure does not name the file it could not write');
  assert.equal(
    sink.reported[0].reason,
    'EACCES: permission denied',
    'the log record does not carry what the file system said',
  );
  assert.ok(
    sink.reported[0].message.includes('EACCES: permission denied'),
    'the failure does not carry what the file system said',
  );
});

const CAPTURE_JSON = `${JSON.stringify(SNAPSHOT, null, 2)}\n`;

// Record the file operations of a window channel capture. Like the file system, an open without the `wx` flag
// replaces a name in `taken` and follows a link there. With the flag, a taken name fails with EEXIST.
// `failure` fails each open. `after` fails the write or the close of a file that the open created.
function channelFiles(
  taken: Iterable<string> = [],
  failure?: Error & { code?: string },
  after: { write?: Error; close?: Error } = {},
) {
  const existing = new Set(taken);
  const writes: { file: string; flag: string }[] = [];
  const directories: string[] = [];
  const removed: string[] = [];
  const reported: PerformanceDiagnosticsFailure[] = [];
  return {
    writes,
    directories,
    removed,
    reported,
    report: (failure: PerformanceDiagnosticsFailure): void => {
      reported.push(failure);
    },
    files: {
      mkdir: (directory: string, options: { recursive: true }): Promise<undefined> => {
        assert.deepEqual(options, { recursive: true });
        directories.push(directory);
        return Promise.resolve(undefined);
      },
      open: (file: string, flags: 'wx') => {
        writes.push({ file, flag: flags });
        if (failure) return Promise.reject(failure);
        if (existing.has(file) && flags === 'wx')
          return Promise.reject(
            Object.assign(new Error(`EEXIST: file already exists, open '${file}'`), { code: 'EEXIST' }),
          );
        existing.add(file);
        return Promise.resolve({
          writeFile: (): Promise<void> => (after.write ? Promise.reject(after.write) : Promise.resolve()),
          close: (): Promise<void> => (after.close ? Promise.reject(after.close) : Promise.resolve()),
        });
      },
      unlink: (file: string): Promise<void> => {
        removed.push(file);
        existing.delete(file);
        return Promise.resolve();
      },
    },
  };
}

test('a window channel capture creates its file and moves to a fresh name when a file or link holds the name', async () => {
  const name = performanceDiagnosticsFileName(CAPTURED_AT);
  const fresh = name.replace(/\.json$/, '-1.json');
  for (const [paths, directory, separator] of [
    [path.win32, 'C:\\Work\\Arc Repo\\Captures', '\\'],
    [path.posix, '/Work/Arc Repo/Captures', '/'],
  ] as const) {
    // A regular file or a symbolic link at the first name both make an exclusive creation fail with EEXIST.
    const sink = channelFiles([`${directory}${separator}${name}`]);
    const saved = await createPerformanceCaptureFile({
      snapshot: SNAPSHOT,
      environment: { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: directory },
      workspaceFolder: null,
      capturedAt: CAPTURED_AT,
      paths,
      files: sink.files,
      report: sink.report,
    });
    assert.deepEqual(
      sink.writes.map(({ file, flag }) => [file, flag]),
      [
        [`${directory}${separator}${name}`, 'wx'],
        [`${directory}${separator}${fresh}`, 'wx'],
      ],
      'a channel capture replaced or followed an existing name, or did not move to a fresh name',
    );
    assert.deepEqual(
      saved,
      { file: `${directory}${separator}${fresh}`, bytes: Buffer.byteLength(CAPTURE_JSON) },
      'the reply does not describe the file that the capture created',
    );
    assert.deepEqual(sink.directories, [directory]);
    assert.deepEqual(sink.reported, []);
  }
});

test('a window channel capture picks its destination by the same rules on Windows and POSIX hosts', async () => {
  const name = performanceDiagnosticsFileName(CAPTURED_AT);
  const variable = PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE;
  for (const [paths, folder, cases] of [
    [
      path.win32,
      'C:\\Work\\Arc Repo',
      [
        [{ [variable]: 'D:\\Perf\\Out' }, `D:\\Perf\\Out\\${name}`],
        [{ [variable]: 'Perf\\Out' }, `C:\\Work\\Arc Repo\\Perf\\Out\\${name}`],
        [{}, `C:\\Work\\Arc Repo\\${name}`],
      ],
    ],
    [
      path.posix,
      '/Work/Arc Repo',
      [
        [{ [variable]: '/Perf/Out' }, `/Perf/Out/${name}`],
        [{ [variable]: 'Perf/Out' }, `/Work/Arc Repo/Perf/Out/${name}`],
        [{}, `/Work/Arc Repo/${name}`],
      ],
    ],
  ] as const) {
    for (const [environment, expected] of cases) {
      const sink = channelFiles();
      const saved = await createPerformanceCaptureFile({
        snapshot: SNAPSHOT,
        environment,
        workspaceFolder: folder,
        capturedAt: CAPTURED_AT,
        paths,
        files: sink.files,
        report: sink.report,
      });
      assert.equal(saved.file, expected, `a capture with ${JSON.stringify(environment)} left its destination`);
    }
    if (paths === path.win32) {
      // A Windows path with a root and no drive takes the drive of the editor's current folder, here D:.
      const sink = channelFiles();
      const saved = await createPerformanceCaptureFile({
        snapshot: SNAPSHOT,
        environment: { [variable]: '\\Perf\\Out' },
        workspaceFolder: folder,
        capturedAt: CAPTURED_AT,
        paths: { ...path.win32, resolve: (...segments: string[]) => path.win32.resolve('D:\\Editor', ...segments) },
        files: sink.files,
        report: sink.report,
      });
      assert.equal(saved.file, `D:\\Perf\\Out\\${name}`, 'the reply names a path with no drive');
      assert.deepEqual(sink.writes, [{ file: saved.file, flag: 'wx' }], 'the capture wrote a path with no drive');
    }
    // With no folder, a full path still works, and a relative directory or no directory refuses.
    const absolute = cases[0][0];
    const sink = channelFiles();
    const saved = await createPerformanceCaptureFile({
      snapshot: SNAPSHOT,
      environment: absolute,
      workspaceFolder: null,
      capturedAt: CAPTURED_AT,
      paths,
      files: sink.files,
      report: sink.report,
    });
    assert.equal(saved.file, cases[0][1]);
    for (const [environment, reason] of [
      [cases[1][0], `a relative destination needs an open folder to be read against: ${cases[1][0][variable]}`],
      [{}, 'no open folder and no capture directory'],
    ] as const) {
      const refused = channelFiles();
      await assert.rejects(
        createPerformanceCaptureFile({
          snapshot: SNAPSHOT,
          environment,
          workspaceFolder: null,
          capturedAt: CAPTURED_AT,
          paths,
          files: refused.files,
          report: refused.report,
        }),
        (error: Error) => {
          assert.equal(
            error.message,
            `Open a folder in the selected Arc window, or start the editor with ${variable} set to a full path. Nothing was saved.`,
            'a channel capture refusal gives advice that a caller of the channel cannot follow',
          );
          return true;
        },
      );
      assert.deepEqual(refused.writes, [], 'a refused channel capture wrote a file');
      assert.deepEqual(
        refused.reported.map((failure) => [failure.file, failure.reason]),
        [[null, reason]],
        'a refused channel capture is not in the log',
      );
    }
  }
});

test('a window channel capture refuses after its bounded fresh names, and refuses a failed creation at once', async () => {
  const environment = { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: ROOT };
  const taken = channelFiles([], Object.assign(new Error('EEXIST: file already exists'), { code: 'EEXIST' }));
  await assert.rejects(
    createPerformanceCaptureFile({
      snapshot: SNAPSHOT,
      environment,
      workspaceFolder: null,
      capturedAt: CAPTURED_AT,
      files: taken.files,
      report: taken.report,
    }),
    new RegExp(`${PERFORMANCE_CAPTURE_NAME_ATTEMPTS} capture file names there already exist\\. Nothing was saved\\.$`),
  );
  assert.equal(taken.writes.length, PERFORMANCE_CAPTURE_NAME_ATTEMPTS, 'a channel capture tried names without a bound');
  assert.equal(taken.writes.length, 16, 'a channel capture tries a number of names other than the 16 the guides state');
  assert.equal(new Set(taken.writes.map(({ file }) => file)).size, PERFORMANCE_CAPTURE_NAME_ATTEMPTS);
  assert.equal(taken.reported.length, 1, 'a channel capture that ran out of names is not in the log');
  assert.deepEqual(taken.removed, [], 'a channel capture removed a file that it did not create');

  const denied = channelFiles([], Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
  await assert.rejects(
    createPerformanceCaptureFile({
      snapshot: SNAPSHOT,
      environment,
      workspaceFolder: null,
      capturedAt: CAPTURED_AT,
      files: denied.files,
      report: denied.report,
    }),
    /could not save performance diagnostics to .*EACCES: permission denied/,
  );
  assert.equal(denied.writes.length, 1, 'a failed creation moved to another name');
  assert.deepEqual(
    denied.reported.map((failure) => [failure.file, failure.reason]),
    [[path.join(ROOT, performanceDiagnosticsFileName(CAPTURED_AT)), 'EACCES: permission denied']],
  );
  assert.deepEqual(denied.removed, [], 'a channel capture removed a file that it did not create');
});

test('a window channel capture that fails to write removes only the file that it created', async () => {
  const environment = { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: ROOT };
  const first = path.join(ROOT, performanceDiagnosticsFileName(CAPTURED_AT));
  const fresh = first.replace(/\.json$/, '-1.json');
  for (const [stage, failure] of [
    ['write', new Error('ENOSPC: no space left on device, write')],
    ['close', new Error('EIO: i/o error, close')],
  ] as const) {
    const reason = failure.message;
    // The first name holds an existing file, so the capture creates the second name and then fails.
    const sink = channelFiles([first], undefined, { [stage]: failure });
    await assert.rejects(
      createPerformanceCaptureFile({
        snapshot: SNAPSHOT,
        environment,
        workspaceFolder: null,
        capturedAt: CAPTURED_AT,
        files: sink.files,
        report: sink.report,
      }),
      (error: Error) => {
        assert.equal(error.message, `Arc could not save performance diagnostics to ${fresh}. ${reason}`);
        return true;
      },
    );
    assert.deepEqual(sink.removed, [fresh], 'a failed write left a partial file, or removed a file it did not create');
    assert.deepEqual(
      sink.reported.map((failure) => [failure.file, failure.reason]),
      [[fresh, reason]],
      'a failed write is not in the log',
    );
  }
});

test('a window channel capture keeps an existing file, and two captures in one millisecond write two files', async () => {
  const directory = path.join(tempDir('arc-channel-capture-'), 'Captures');
  await fs.mkdir(directory);
  const first = path.join(directory, performanceDiagnosticsFileName(CAPTURED_AT));
  await fs.writeFile(first, 'kept', 'utf8');
  const request = {
    snapshot: SNAPSHOT,
    environment: { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: directory },
    workspaceFolder: null,
    capturedAt: CAPTURED_AT,
    report: (failure: PerformanceDiagnosticsFailure) => assert.fail(failure.message),
  };
  const saved = await Promise.all([createPerformanceCaptureFile(request), createPerformanceCaptureFile(request)]);
  assert.equal(await fs.readFile(first, 'utf8'), 'kept', 'a channel capture replaced an existing file');
  assert.notEqual(saved[0].file, saved[1].file, 'two captures in one millisecond named one file');
  for (const { file, bytes } of saved) {
    assert.equal(path.dirname(file), directory);
    assert.equal(await fs.readFile(file, 'utf8'), CAPTURE_JSON);
    assert.equal((await fs.stat(file)).size, bytes, 'the reply does not give the size of the file that exists');
  }
  // A capture directory that does not exist yet is created.
  const nested = path.join(directory, 'Later');
  const created = await createPerformanceCaptureFile({
    ...request,
    environment: { [PERFORMANCE_DIAGNOSTICS_DIRECTORY_VARIABLE]: nested },
  });
  assert.equal(await fs.readFile(created.file, 'utf8'), CAPTURE_JSON);
});

test('discovery counters sum relationship read charges across worker replies', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1000, 'window-a'));
  const charges = {
    claudeRelationshipNoEntryBytes: 1,
    claudeRelationshipNoEntrySources: 2,
    claudeRelationshipRejectedBytes: 3,
    claudeRelationshipRejectedSources: 4,
    claudeRelationshipResumedBytes: 5,
    claudeRelationshipResumedSources: 6,
    claudeRelationshipGrowthBytes: 7,
    claudeRelationshipGrowthSources: 8,
    claudeRelationshipValidationBytes: 9,
    claudeRelationshipValidationSources: 10,
    claudeRelationshipBoundaryBytes: 11,
    claudeRelationshipBoundarySources: 12,
    codexRelationshipNoEntryBytes: 13,
    codexRelationshipNoEntrySources: 14,
    codexRelationshipRejectedBytes: 15,
    codexRelationshipRejectedSources: 16,
    codexRelationshipResumedBytes: 17,
    codexRelationshipResumedSources: 18,
    codexRelationshipGrowthBytes: 19,
    codexRelationshipGrowthSources: 20,
    codexRelationshipValidationBytes: 21,
    codexRelationshipValidationSources: 22,
    codexRelationshipBoundaryBytes: 23,
    codexRelationshipBoundarySources: 24,
    readBytes: 5,
    receiptEntries: 3,
    receiptChecks: 4,
    receiptBytes: 5,
    receiptLaunchesRead: 40,
    receiptLaunchesRejectedAtRequester: 41,
    receiptLaunchesProved: 120,
    receiptProofsRestored: 119,
    receiptScanTurns: 42,
    receiptScanOpens: 20,
    receiptScanOpensNewWorker: 21,
    receiptScanOpensAfterEpoch: 22,
    receiptScanOpensAfterStore: 23,
    receiptScanOpensAfterRefusal: 24,
    receiptScanOpensAfterCompletion: 25,
    receiptScanOpensAfterCompletionStore: 70,
    receiptScanOpensAfterCompletionAge: 71,
    receiptScanOpensAfterCompletionUnproved: 72,
    receiptScanOpensAfterCompletionRevision: 73,
    receiptScanReuses: 74,
    receiptScanReuseLaunches: 75,
    receiptScanReuseLaunchesUnlinked: 76,
    receiptScanReuseUnlinkedSession: 77,
    receiptScanReuseUnlinkedFile: 78,
    receiptScanReuseUnlinkedPath: 79,
    receiptScanReuseUnlinkedOpening: 81,
    receiptLaunchesSkippedByScope: 201,
    receiptKeysIndexed: 202,
    receiptKeyIndexings: 203,
    receiptScanFollows: 90,
    receiptScanFollowsYoung: 91,
    receiptScanFollowsUnproved: 92,
    receiptScanFollowsRoot: 93,
    receiptScanFollowsCache: 94,
    receiptScanFollowNames: 95,
    receiptScanFollowNamesChanged: 96,
    receiptScanFollowLaunches: 97,
    receiptScanOwedLaunches: 98,
    unsettledUnfinishedSources: 26,
    unsettledUnreadSources: 27,
    unsettledChangedSources: 28,
    unsettledParentChanges: 29,
    dispatchSpendPasses: 30,
    dispatchSpendOnlyPasses: 31,
    dispatchSpendSettledSkips: 32,
    dispatchSpendHeldRoots: 37,
    transcriptRescans: 33,
    transcriptRescansChanged: 34,
    transcriptRescansMetadata: 35,
    unsettledDeferredSources: 36,
    revalidationBytes: 4,
    hits: 3,
    resets: 0,
    quanta: 0,
    dispatchRetries: 0,
    parentChecks: 6,
    parentCheckMs: 1.5,
    childHeadFiles: 1,
    childHeadBytes: 4096,
    childHeadMs: 2,
    dispatchSpendVisits: 1,
    dispatchSpendRereads: 1,
    dispatchSpendFiles: 2,
    dispatchSpendBytes: 90000,
    dispatchSpendMs: 7,
    dispatchSpendAggregateStarts: 1,
    dispatchSpendAggregateCompletions: 2,
    dispatchSpendRelationshipInvalidations: 3,
    dispatchSpendConsumedSourceInvalidations: 4,
    dispatchSpendSourceRestarts: 5,
    dispatchSpendParserAdvancements: 6,
    dispatchSpendRootWaits: 7,
    dispatchSpendAggregateExhaustedBytes: 8,
    dispatchSpendAggregateExhaustedTime: 9,
    dispatchSpendAggregateExhaustedSource: 10,
    dispatchPersonBytes: 11,
    dispatchAggregateBytes: 12,
    dispatchClaudeSpendBytes: 13,
    dispatchAggregateRemainingBytes: 14,
    dispatchAggregateRemainingMs: 15,
    dispatchSpendRootRestarts: 2,
    passMs: 16,
    transcriptPassEnds: 17,
    receiptPassEnds: 18,
    otherPassEnds: 19,
  };
  counters.recordDiscovery(charges, { complete: false, continuation: true });
  counters.recordDiscovery(charges, { complete: true, continuation: false });
  counters.recordDiscoveryAbort();
  assert.deepEqual(counters.snapshot().discovery, {
    claudeRelationshipNoEntryBytes: 2,
    claudeRelationshipNoEntrySources: 4,
    claudeRelationshipRejectedBytes: 6,
    claudeRelationshipRejectedSources: 8,
    claudeRelationshipResumedBytes: 10,
    claudeRelationshipResumedSources: 12,
    claudeRelationshipGrowthBytes: 14,
    claudeRelationshipGrowthSources: 16,
    claudeRelationshipValidationBytes: 18,
    claudeRelationshipValidationSources: 20,
    claudeRelationshipBoundaryBytes: 22,
    claudeRelationshipBoundarySources: 24,
    codexRelationshipNoEntryBytes: 26,
    codexRelationshipNoEntrySources: 28,
    codexRelationshipRejectedBytes: 30,
    codexRelationshipRejectedSources: 32,
    codexRelationshipResumedBytes: 34,
    codexRelationshipResumedSources: 36,
    codexRelationshipGrowthBytes: 38,
    codexRelationshipGrowthSources: 40,
    codexRelationshipValidationBytes: 42,
    codexRelationshipValidationSources: 44,
    codexRelationshipBoundaryBytes: 46,
    codexRelationshipBoundarySources: 48,
    readBytes: 10,
    receiptEntries: 6,
    receiptChecks: 8,
    receiptBytes: 10,
    receiptLaunchesRead: 80,
    receiptLaunchesRejectedAtRequester: 82,
    receiptLaunchesProved: 240,
    receiptProofsRestored: 238,
    receiptScanTurns: 84,
    receiptScanOpens: 40,
    receiptScanOpensNewWorker: 42,
    receiptScanOpensAfterEpoch: 44,
    receiptScanOpensAfterStore: 46,
    receiptScanOpensAfterRefusal: 48,
    receiptScanOpensAfterCompletion: 50,
    receiptScanOpensAfterCompletionStore: 140,
    receiptScanOpensAfterCompletionAge: 142,
    receiptScanOpensAfterCompletionUnproved: 144,
    receiptScanOpensAfterCompletionRevision: 146,
    receiptScanReuses: 148,
    receiptScanReuseLaunches: 150,
    receiptScanReuseLaunchesUnlinked: 152,
    receiptScanReuseUnlinkedSession: 154,
    receiptScanReuseUnlinkedFile: 156,
    receiptScanReuseUnlinkedPath: 158,
    receiptScanReuseUnlinkedOpening: 162,
    receiptLaunchesSkippedByScope: 402,
    receiptKeysIndexed: 404,
    receiptKeyIndexings: 406,
    receiptScanFollows: 180,
    receiptScanFollowsYoung: 182,
    receiptScanFollowsUnproved: 184,
    receiptScanFollowsRoot: 186,
    receiptScanFollowsCache: 188,
    receiptScanFollowNames: 190,
    receiptScanFollowNamesChanged: 192,
    receiptScanFollowLaunches: 194,
    receiptScanOwedLaunches: 196,
    unsettledUnfinishedSources: 52,
    unsettledUnreadSources: 54,
    unsettledChangedSources: 56,
    unsettledParentChanges: 58,
    dispatchSpendPasses: 60,
    dispatchSpendOnlyPasses: 62,
    dispatchSpendSettledSkips: 64,
    dispatchSpendHeldRoots: 74,
    transcriptRescans: 66,
    transcriptRescansChanged: 68,
    transcriptRescansMetadata: 70,
    unsettledDeferredSources: 72,
    revalidationBytes: 8,
    hits: 6,
    resets: 0,
    quanta: 0,
    dispatchRetries: 0,
    parentChecks: 12,
    parentCheckMs: 3,
    childHeadFiles: 2,
    childHeadBytes: 8192,
    childHeadMs: 4,
    dispatchSpendVisits: 2,
    dispatchSpendRereads: 2,
    dispatchSpendFiles: 4,
    dispatchSpendBytes: 180000,
    dispatchSpendMs: 14,
    dispatchSpendAggregateStarts: 2,
    dispatchSpendAggregateCompletions: 4,
    dispatchSpendRelationshipInvalidations: 6,
    dispatchSpendConsumedSourceInvalidations: 8,
    dispatchSpendSourceRestarts: 10,
    dispatchSpendParserAdvancements: 12,
    dispatchSpendRootWaits: 14,
    dispatchSpendAggregateExhaustedBytes: 16,
    dispatchSpendAggregateExhaustedTime: 18,
    dispatchSpendAggregateExhaustedSource: 20,
    dispatchPersonBytes: 22,
    dispatchAggregateBytes: 24,
    dispatchClaudeSpendBytes: 26,
    dispatchAggregateRemainingBytes: 28,
    dispatchAggregateRemainingMs: 30,
    dispatchSpendRootRestarts: 4,
    passMs: 32,
    transcriptPassEnds: 34,
    receiptPassEnds: 36,
    otherPassEnds: 38,
    continuations: 1,
    publications: 1,
    partialPublications: 0,
    discoveryAborts: 1,
    discoveryRequests: 0,
    discoveryRequestPostMs: 0,
    discoveryRequestJsonBytes: 0,
    discoveryRequestReferenceSeeds: 0,
    discoveryReplies: 0,
    discoveryReplyJsonBytes: 0,
    discoveryRoundTripMs: 0,
    discoveryReplyGaps: 0,
    discoveryReplyGapMs: 0,
  });
});

test('dispatched roots sum by session ID and fold every root past the twenty with the most bytes into other', () => {
  const counters = caseCounters(new PanelPerformanceCounters(1000, 'window-a'));
  const root = (bytes: number, agent: 'claude' | 'codex' = 'codex', size = 100) => ({
    agent,
    passes: 1,
    bytes,
    rereads: 1,
    rootWaits: 2,
    restarts: 1,
    remainingBytes: 3,
    size,
  });
  const reply = { complete: true, continuation: true };
  counters.recordDiscovery(undefined, reply, {
    grown: root(500, 'codex', 100),
    quiet: root(10, 'claude'),
  });
  counters.recordDiscovery(undefined, reply, {
    grown: root(700, 'codex', 250),
  });
  // A visit that could not read the root file keeps the last measured size.
  counters.recordDiscovery(undefined, reply, {
    grown: { ...root(0, 'codex'), passes: 0, rereads: 0, rootWaits: 0, restarts: 0, remainingBytes: 0, size: null },
  });
  assert.deepEqual(counters.snapshot().dispatchRoots, {
    grown: {
      agent: 'codex',
      passes: 2,
      bytes: 1200,
      rereads: 2,
      rootWaits: 4,
      restarts: 2,
      remainingBytes: 6,
      size: 250,
    },
    quiet: {
      agent: 'claude',
      passes: 1,
      bytes: 10,
      rereads: 1,
      rootWaits: 2,
      restarts: 1,
      remainingBytes: 3,
      size: 100,
    },
  });
  counters.recordDiscovery(
    undefined,
    reply,
    Object.fromEntries(
      Array.from({ length: DISPATCH_ROOT_RECORDS }, (_, index) => [`root-${index}`, root(1000 + index)]),
    ),
  );
  const roots = counters.snapshot().dispatchRoots;
  assert.equal(Object.keys(roots).length, 21);
  assert.ok(roots.grown && roots['root-19']);
  assert.equal(roots.quiet, undefined, 'the root with the fewest bytes kept its own record');
  assert.equal(roots['root-0'], undefined, 'the twenty-first root by bytes kept its own record');
  assert.deepEqual(roots.other, {
    roots: 2,
    passes: 2,
    bytes: 1010,
    rereads: 2,
    rootWaits: 4,
    restarts: 2,
    remainingBytes: 6,
  });
});

test('read measurements isolate concurrent exports and report content-free phase totals', async () => {
  const reports: ReadMetrics[] = [];
  let release!: () => void;
  const resumed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = withReadMetrics(
    async () => {
      readPhase('relationships');
      meterRead('/private/first', 10, 0);
      await resumed;
      meterRead('/private/first', 10, 5);
      meterRead('/private/first', 4);
      meterReadWork('cursorCopies');
    },
    (metrics) => reports.push(metrics),
  );
  await withReadMetrics(
    async () => {
      readPhase('numbers');
      meterRead('/private/second', 30, 0);
      meterReadWork('sourceChangeRetries');
    },
    (metrics) => reports.push(metrics),
  );
  release();
  await first;
  assert.equal(reports[0].numbers.bytes, 30);
  assert.equal(reports[0].numbers.sourceChangeRetries, 1);
  assert.equal(reports[0].relationships, undefined);
  assert.equal(reports[1].relationships.bytes, 24);
  assert.equal(reports[1].relationships.repeatedBytes, 5);
  assert.equal(reports[1].relationships.cursorCopies, 1);
  assert.equal(reports[1].numbers, undefined);
  assert.ok(!JSON.stringify(reports).includes('/private/'));
});

// Disposes `counters` when the case ends, so their garbage collection observer stops with the case.
function caseCounters(counters: PanelPerformanceCounters): PanelPerformanceCounters {
  onTestFinished(() => counters.dispose());
  return counters;
}
