// @module-tag subprocess
import { revisionOf } from './transcript';
import { beforeAll, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import mutableFs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { tempDir } from './temproot.ts';
import {
  compressedEntryVersions,
  compressedEntrySeed,
  compressedFactDisplay,
  compressedPairKey,
  CompressedStoreFollower,
  postCompressedBatches,
  readCompressedStore,
  type CompressedAdoptionInput,
  type CompressedEntrySeed,
  type CompressedFactDisplay,
  type CompressedFactEntry,
  type CompressedPollItem,
  CompressedStoreHolder,
  type CompressedStoredLine,
} from './compressedstore.ts';
import {
  BACKFILL_SLICE_BYTES,
  BACKFILL_TURN_LIMIT_MS,
  CompressedBackfill,
  compressedFactsFromDerivation,
  DiscoveryQueue,
  RolloutDerivation,
} from './compressedbackfill.ts';
import { readCompressedFirstRecord, streamCompressedRollout } from './compressedrollouts.ts';
import { compressedSpendDisplayFiles, indexSpendFile, spendRecordTotal, type SpendFileIndex } from './projectspend.ts';
import * as path from 'node:path';
import { buildSync } from 'esbuild';
import { once } from 'node:events';
import { createDiagnosticsLog } from './diagnosticslog';
import { declarationSource, sourceMatch } from '../test/source-contract.ts';
import { PanelPerformanceCounters } from './performancediagnostics';
import { CODEX_META_VERSION, CODEX_OPENINGS_RETRY_MS, CodexOpeningsWriter, loadCodexOpenings } from './codexopenings';
import type { HistoryPage } from './historypages';
import {
  ProgressiveWorker,
  CommitRepositoryReservations,
  RAIL_ENRICHMENT_READ_BYTES,
  acceptsProgressiveResult,
  metadataReadBudget,
  preservesLoadedHistory,
  sameProgressiveRevision,
  type ProgressiveInput,
  type ProgressiveCheckpoint,
  type DispatchRootCharges,
  type ProgressiveResult,
  type ProgressiveCursor,
  type CompressedFactsBatch,
  type ProgressiveValue,
} from './progressiveworker';
import {
  readSession,
  normalizeFsPath,
  sessionOutcomeOf,
  sessionStatFactsOf,
  type AgentKind,
  type SessionRead,
  type Turn,
} from './transcript';
import {
  createCodexUsageLineReducer,
  readCodexSession,
  readCodexSessionMeta,
  readCodexSessionTitlePair,
  type CodexSessionMeta,
} from './codex';
import { readRolloutStat, scanCodexDispatchReferences } from './codex';
import { railCacheMarkOf, sessionParentIndex, agentRunAnswer } from './turnrail';
import { logOf, toCard, turnCost } from './turncard';
import { codexAgentSpendVersion, codexSpendIndex, type CodexSubagentFile } from './codex';
import { agentSpendDependencyKey } from './transcript';
import { writtenKeyPath } from './repositorykey';
import { openSpendBand, openSpendBandMs } from './agentspend';
import {
  readClaudeSessionIncremental,
  readClaudeSessionIncrementalAsync,
  readClaudeHistoryPageAsync,
  recoverClaudeAttachmentSlice,
  type ClaudeForwardCheckpoint,
} from './claudehistory';
import {
  readCodexSessionIncremental,
  readCodexSessionIncrementalAsync,
  type CodexForwardCheckpoint,
  COMMIT_REPOSITORY_PARSER_VERSION,
} from './codexhistory';
import {
  codexContextRecords,
  claudeDispatchTranscript,
  powershellDispatchExecution,
  throughStructuredClone,
  worktreeCreationCommand,
  receiptDispatchFixture,
  clockWriter,
} from './turnfixtures';

// Moves the receipt store directories past the recent-write margin of a clock that reads `now`. Each call uses a time that no
// other call used, so a later write still moves their modification time.
let receiptStoreAges = 0;
function ageReceiptStore(fx: ReturnType<typeof receiptDispatchFixture>, now = Date.now()) {
  const time = now / 1000 - 3600 - receiptStoreAges++;
  for (const directory of [fx.receipts.root, path.join(fx.home, 'cache', 'dispatch-relationships')])
    if (fs.existsSync(directory)) fs.utimesSync(directory, time, time);
}
// A frozen worker clock an hour after the real time of the call. Each store write of the test reads as older than the
// recent-write margin, and a completed scan never ages past the full pass age bound.
const quietReceiptClock = () => `Date.now=()=>${Date.now() + 3_600_000};`;
// The worker source with a completed receipt scan that never answers a new epoch, so each epoch reads the store from its
// first entry.
function fullReceiptScans(code: string): string {
  const bound = /\bRECEIPT_SCAN_REUSE_MAX_AGE_MS = [^;,\n]+/g;
  assert.equal(code.match(bound)?.length, 1, 'The receipt reuse age bound did not match');
  return code.replace(bound, 'RECEIPT_SCAN_REUSE_MAX_AGE_MS = -1');
}

test('receipt boundaries grant a parked backfill a turn after the first complete reply and serve a yield from that turn', async () => {
  const root = tempDir('receipt-backfill-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  for (let index = 0; index < 32; index++)
    fx.launch({ ...fx.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' }, fx.child, true, false, 36 * 1024);
  const start = 'const activeReceipts = receiptScan;';
  const boundary = 'charges.receiptPassEnds++;';
  const check = 'receiptSliceStart = charges.readBytes;';
  assert.ok(source.includes(start) && source.includes(boundary) && source.includes(check));
  // The first request runs before any complete reply. The third request receives a yield during its third backfill turn.
  // Each request reads the store from its first entry.
  const code = fullReceiptScans(source)
    .replace(
      start,
      `${start}
      receiptRequests++;
      backfillTurns=0;
      if(!compressedBackfills.size){
        let slices=0;
        const backfill=new CompressedBackfill({
          facts:{directory:'facts'},openings:{directory:'openings'},workspace:'workspace',roots:['/'],launch:'launch',
          busy:()=>slices>0,reading:()=>false,known:()=>new Map([['a.jsonl.zst',{adoptionFailed:true}]]),
          inFolders:()=>()=>true,post:()=>{},exists:()=>false,
          statOf:()=>({isFile:true,size:1,mtimeMs:1,dev:1,ino:1}),
          yieldStep:()=>new Promise(resolve=>setImmediate(resolve)),
          wait:()=>new Promise(resolve=>setImmediate(resolve)),
          stream:async(_file,onChunk,options)=>{
            const chunk=Buffer.alloc(BACKFILL_SLICE_BYTES,'x');
            while(!options.signal.aborted){slices++;await onChunk(chunk);}
            return {kind:'cancelled'};
          }
        });
        const take=backfill.takeTurn.bind(backfill);
        backfill.takeTurn=async()=>{
          const before=slices;
          if(receiptRequests===3&&backfillTurns===2)require('node:worker_threads').parentPort.emit('message',{yieldDiscovery:true});
          await take();
          if(slices!==before+1)throw Error('backfill does not advance once');
          backfillTurns++;
        };
        compressedBackfills.set('test',backfill);
        backfill.setNames(['a.jsonl.zst']);
        while(slices<1)await new Promise(resolve=>setImmediate(resolve));
        await new Promise(resolve=>setImmediate(resolve));
      }`,
    )
    .replace(boundary, `${boundary}boundaryClock+=125;`)
    .replace(
      check,
      `if(backfillTurns!==(receiptRequests>1?charges.receiptPassEnds:0))throw Error('backfill turns differ from the boundaries');${check}`,
    );
  let status: Array<{ completed: number; known: number; receiptEntries: number }> = [];
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};let boundaryClock=0,backfillTurns=0,receiptRequests=0;performance.now=()=>boundaryClock;` +
      code,
  );
  const request = {
    kind: 'claude-children' as const,
    parents: fx.catalog,
    catalog: fx.catalog,
    repositoryRoots: [root],
    discoveryBytes: 32 * 1024,
  };
  const pass = (generation: number) => {
    status = [];
    return worker.run(request, generation, new AbortController().signal, ({ value }) => {
      if (value.kind === 'discovery-status') status.push(value);
    });
  };
  try {
    for (const generation of [1, 2]) {
      const result = await pass(generation);
      assert.equal(result?.value.kind, 'claude-children');
      if (result?.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
      assert.ok(result.value.charges!.receiptPassEnds >= 20);
      assert.equal(status.length, Math.floor(result.value.charges!.receiptPassEnds / 2));
      assert.ok(status.every((value) => value.completed === status[0].completed && value.known === status[0].known));
      assert.ok(status.every((value) => value.completed <= value.known && value.known <= fx.catalog.length));
      assert.ok(status.every((value, index) => index === 0 || value.receiptEntries > status[index - 1].receiptEntries));
      assert.ok(status.every((value) => Object.keys(value).length === 4));
    }
    const yielded = await pass(3);
    assert.notEqual(yielded?.value.kind, 'claude-children');
    if (!yielded || !('charges' in yielded.value)) throw new Error('Discovery did not reply');
    assert.equal(yielded.value.charges?.receiptPassEnds, 3, 'a yield during a backfill turn waits for another slice');
  } finally {
    worker.stop();
  }
});

test('a receipt created during a pass appears by the next pass', async () => {
  const root = tempDir('receipt-created-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  for (let index = 0; index < 32; index++)
    fx.launch({ ...fx.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' }, fx.child, true, false, 36 * 1024);
  const release = path.join(root, 'release');
  let reached!: () => void;
  const paused = new Promise<void>((resolve) => (reached = resolve));
  const turn = 'await receiptScanTurn();';
  assert.ok(source.includes(turn));
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;${quietReceiptClock()}let paused=false;const gateFs=require('node:fs'),gatePort=require('node:worker_threads').parentPort;` +
      source.replace(
        turn,
        `${turn}if(!paused){paused=true;gatePort.postMessage({repeatedCoverage:'receipt-paused'});while(!gateFs.existsSync(${JSON.stringify(release)})&&!signal.aborted)${turn}}`,
      ),
    undefined,
    (message) => {
      if (message === 'receipt-paused') reached();
    },
  );
  const request = {
    kind: 'claude-children' as const,
    parents: fx.catalog,
    catalog: fx.catalog,
    repositoryRoots: [root],
    discoveryBytes: 32 * 1024,
  };
  try {
    const first = completeDiscovery(worker, request, 1, new AbortController().signal);
    await paused;
    fx.launch(fx.parent, fx.child);
    fs.writeFileSync(release, 'ready');
    let result = await first;
    if (
      result?.value.kind === 'claude-children' &&
      !result.value.references.some((row) => row.sessionId === fx.child.sessionId)
    )
      result = await completeDiscovery(worker, request, 2, new AbortController().signal);
    assert.equal(result?.value.kind, 'claude-children');
    if (result?.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
    assert.equal(sessionParentIndex(result.value.references).get(fx.child.sessionId)?.parent, fx.parent.sessionId);
  } finally {
    fs.writeFileSync(release, 'ready');
    worker.stop();
  }
});

test.each(['cancel', 'newer request'] as const)(
  'a %s queued inside a receipt batch stops within its step bound',
  async (action) => {
    const root = tempDir('receipt-interrupt-');
    const fx = receiptDispatchFixture(root, 'claude', 'codex');
    for (let index = 0; index < 32; index++)
      fx.launch({ ...fx.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' }, fx.child, true, false, 36 * 1024);
    fx.launch(fx.parent, fx.child);
    fx.launch(fx.child, fx.grandchild);
    const turn = 'await receiptScanTurn();';
    const finish = 'requests.delete(message.id);';
    assert.ok(source.includes(turn) && source.includes(finish));
    let reached!: () => void;
    const paused = new Promise<void>((resolve) => (reached = resolve));
    let stopped!: (counts: number[]) => void;
    const finished = new Promise<number[]>((resolve) => (stopped = resolve));
    const prefix = `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;Date.now=()=>${Date.UTC(2026, 0, 2)};`;
    const instrumented =
      prefix +
      `const gatePort=require('node:worker_threads').parentPort;let paused=false,steps=0,atInterrupt=0;let interrupted;const interrupt=new Promise(resolve=>interrupted=resolve);gatePort.on('message',message=>{if(message.cancel!==undefined||message.yieldDiscovery)interrupted();});` +
      source
        .replace('receiptSteps >= RECEIPT_STEPS', 'receiptSteps >= 256')
        .replace(
          'receiptSteps++;',
          `receiptSteps++;steps++;if(steps===9){atInterrupt=steps;setImmediate(()=>gatePort.emit('message',${action === 'newer request' ? '{yieldDiscovery:true}' : '{cancel:1}'}));}`,
        )
        .replace(
          turn,
          `${turn}if(!paused){paused=true;gatePort.postMessage({repeatedCoverage:'receipt-paused'});await interrupt;}`,
        )
        .replace(
          finish,
          `if(message.request.kind==='claude-children'&&message.generation===1)gatePort.postMessage({repeatedCoverage:'receipt-stopped:'+steps+':'+atInterrupt});${finish}`,
        );
    const worker = new ProgressiveWorker(instrumented, undefined, (message) => {
      if (message === 'receipt-paused') reached();
      if (message.startsWith('receipt-stopped:')) {
        if (action !== 'newer request') controller.abort();
        stopped(message.slice('receipt-stopped:'.length).split(':').map(Number));
      }
    });
    const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
    const controller = new AbortController();
    try {
      host.refreshGeneration = 1;
      const first = host.prepareClaudeChildren(1, controller.signal);
      await paused;
      let newer: Promise<ProgressiveResult | null> | undefined;
      if (action === 'newer request')
        newer = worker.run(
          {
            kind: 'claude-children',
            parents: fx.catalog,
            catalog: fx.catalog,
            repositoryRoots: [root],
            discoveryBytes: 32 * 1024,
          },
          2,
          new AbortController().signal,
        );
      else worker.yieldDiscovery();
      await first;
      const [steps, atInterrupt] = await finished;
      assert.equal(atInterrupt, 9, 'the interrupt was not queued inside the second batch');
      assert.ok(
        steps - atInterrupt <= (action === 'newer request' ? 256 : 8),
        `the worker takes ${steps - atInterrupt} receipt steps after interruption`,
      );
      if (action === 'cancel') return;
      const result = await newer;
      assert.equal(result?.value.kind, 'claude-children');
      if (result?.value.kind === 'claude-children') host.claudeChildReferences = result.value.references;
      const control = new ProgressiveWorker(prefix + source);
      try {
        const result = await completeDiscovery(
          control,
          { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
          3,
          new AbortController().signal,
        );
        assert.equal(result?.value.kind, 'claude-children');
        if (result?.value.kind === 'claude-children')
          assert.deepEqual(host.claudeChildReferences, result.value.references);
      } finally {
        control.stop();
      }
      assert.ok(replies.last);
    } finally {
      controller.abort();
      worker.stop();
    }
  },
);

test('a worker replacement during a receipt batch ends the old scan, and the restarted worker completes the pass', async () => {
  const root = tempDir('receipt-replacement-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  for (let index = 0; index < 32; index++)
    fx.launch({ ...fx.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' }, fx.child, true, false, 36 * 1024);
  fx.launch(fx.parent, fx.child);
  fx.launch(fx.child, fx.grandchild);
  const turn = 'await receiptScanTurn();';
  const step = 'receiptSteps++;';
  assert.ok(source.includes(turn) && source.includes(step));
  const name = `arc-${path.basename(root)}`;
  const claim = path.join(root, 'first-thread');
  const prefix = `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;Date.now=()=>${Date.UTC(2026, 0, 2)};`;
  // The first thread reports each receipt step on a channel that the host's worker filter does not reach. It waits at the
  // end of its second batch until the test answers.
  const instrumented =
    prefix +
    `const gateChannel=(()=>{try{require('node:fs').writeFileSync(${JSON.stringify(claim)},'',{flag:'wx'});return new BroadcastChannel(${JSON.stringify(name)});}catch{return null;}})();let gateSteps=0,gateHeld=false;` +
    source
      .replace('receiptSteps >= RECEIPT_STEPS', 'receiptSteps >= 256')
      .replace(step, `${step}if(gateChannel)gateChannel.postMessage(++gateSteps);`)
      .replace(
        turn,
        `${turn}if(gateChannel&&gateSteps>=16&&!gateHeld){gateHeld=true;await new Promise(resolve=>{gateChannel.onmessage=resolve;gateChannel.postMessage('held');});}`,
      );
  const channel = new BroadcastChannel(name);
  let steps = 0;
  let held!: () => void;
  const holding = new Promise<void>((resolve) => (held = resolve));
  channel.onmessage = (event: { data: unknown }) => {
    if (event.data === 'held') held();
    else steps = event.data as number;
  };
  const worker = new ProgressiveWorker(instrumented);
  const { host } = await receiptDiscoveryHost(worker, [root], fx.catalog);
  // The stopped request ends without an answer, and the loading line that reports it is outside this test.
  host.failSessionLoading = () => {};
  try {
    host.refreshGeneration = 1;
    const first = host.prepareClaudeChildren(1, new AbortController().signal);
    await holding;
    const atStop = steps;
    assert.equal(atStop, 16, 'the old scan did not wait at the end of its second batch');
    worker.stop();
    // A thread that the stop left running resumes its scan.
    channel.postMessage('go');
    await first;
    host.refreshGeneration = 2;
    for (let pass = 0; pass < 20; pass++) {
      await host.prepareClaudeChildren(2, new AbortController().signal);
      if (!host.dispatchDiscoveryPending) break;
    }
    assert.equal(host.dispatchDiscoveryPending, false);
    assert.ok(steps - atStop <= 8, `the replaced worker takes ${steps - atStop} receipt steps after the stop`);
    const control = new ProgressiveWorker(prefix + source);
    try {
      const result = await completeDiscovery(
        control,
        { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
        3,
        new AbortController().signal,
      );
      assert.equal(result?.value.kind, 'claude-children');
      if (result?.value.kind === 'claude-children')
        assert.deepEqual(host.claudeChildReferences, result.value.references);
    } finally {
      control.stop();
    }
  } finally {
    channel.close();
    worker.stop();
  }
});

test('a yield that reaches the worker before its discovery request costs that request one early reply', async () => {
  const root = tempDir('receipt-early-yield-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  for (let index = 0; index < 32; index++)
    fx.launch({ ...fx.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' }, fx.child, true, false, 36 * 1024);
  // Each epoch reads the store from its first entry.
  const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + fullReceiptScans(source));
  const request = {
    kind: 'claude-children' as const,
    parents: fx.catalog,
    catalog: fx.catalog,
    repositoryRoots: [root],
    discoveryBytes: 32 * 1024,
  };
  try {
    const settled = await completeDiscovery(worker, request, 1, new AbortController().signal);
    assert.equal(settled?.value.kind, 'claude-children');
    worker.yieldDiscovery();
    const early = await worker.run(request, 2, new AbortController().signal);
    assert.notEqual(early?.value.kind, 'claude-children', 'the yield was lost before the request started');
    if (!early || !('charges' in early.value)) throw new Error('Discovery did not reply');
    assert.equal(early.value.charges?.receiptPassEnds, 1);
    const rest = await worker.run(request, 3, new AbortController().signal);
    assert.equal(rest?.value.kind, 'claude-children', 'the yield also ended the next request');
    if (rest?.value.kind === 'claude-children') assert.ok(rest.value.charges!.receiptPassEnds >= 19);
  } finally {
    worker.stop();
  }
});

test('the loading count stays in source units across a receipt yield and a transcript-limited reply', async () => {
  const root = tempDir('receipt-loading-count-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  for (let index = 0; index < 32; index++)
    fx.launch({ ...fx.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' }, fx.child, true, false, 36 * 1024);
  // A long transcript ends the first requests at the transcript byte limit.
  const sessionId = 'dddddddd-1111-2222-3333-444444444444';
  const file = path.join(path.dirname(fx.parent.file), `${sessionId}.jsonl`);
  const padding = Array.from({ length: 100 }, () => JSON.stringify({ type: 'ignored', payload: 'y'.repeat(1024) }));
  fs.writeFileSync(
    file,
    [
      fs.readFileSync(fx.grandchild.file, 'utf8').trim().replaceAll(fx.grandchild.sessionId, sessionId),
      ...padding,
    ].join('\n') + '\n',
  );
  const catalog = [
    ...fx.catalog,
    { ...fx.grandchild, file, sessionId, ...revisionOf(fs.statSync(file, { bigint: true })) },
  ];
  const boundary = 'charges.receiptPassEnds++;';
  assert.ok(source.includes(boundary));
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};let boundaryClock=0;performance.now=()=>boundaryClock;` +
      source.replace(boundary, `${boundary}boundaryClock+=125;`),
  );
  const { host, replies } = await receiptDiscoveryHost(worker, [root], catalog, {
    held: () => false,
    present() {},
    withhold() {},
  });
  const posts: Array<{ type: string; completed: number; known: number }> = [];
  host.post = async (message: { type: string; completed: number; known: number }) => {
    posts.push(message);
  };
  // Every reply posts its count.
  Object.defineProperty(host, 'startupProgressAt', { get: () => 0, set() {} });
  const send = worker.run.bind(worker);
  let yielded = false;
  const ends: Array<{ kind: string; transcript: number; receipt: number }> = [];
  worker.run = async (request, generation, signal, progress) => {
    const result = await send(
      request.kind === 'claude-children' ? { ...request, discoveryBytes: 32 * 1024, quantumBytes: 32 * 1024 } : request,
      generation,
      signal,
      (value) => {
        if (value.value.kind === 'discovery-status' && !yielded) {
          yielded = true;
          worker.yieldDiscovery();
        }
        progress?.(value);
      },
    );
    if (result && 'charges' in result.value && result.value.charges)
      ends.push({
        kind: result.value.kind,
        transcript: result.value.charges.transcriptPassEnds,
        receipt: result.value.charges.receiptPassEnds,
      });
    return result;
  };
  try {
    host.refreshGeneration = 1;
    for (let pass = 0; pass < 100; pass++) {
      await host.prepareClaudeChildren(1, new AbortController().signal, undefined, true);
      if (replies.last?.value.kind === 'claude-children' && !host.dispatchDiscoveryPending) break;
    }
    assert.equal(replies.last?.value.kind, 'claude-children');
    assert.ok(
      ends.some((end) => end.transcript > 0),
      'no reply ended at the transcript limit',
    );
    assert.ok(
      ends.some((end) => end.kind !== 'claude-children' && end.receipt > 0),
      'no reply ended at a receipt slice boundary',
    );
    const counts = posts.filter((message) => message.type === 'startupProgress');
    assert.ok(counts.length > 2);
    counts.forEach(({ completed, known }, index) => {
      assert.ok(completed <= known && known <= catalog.length, `the loading line shows ${completed} of ${known}`);
      if (index === 0) return;
      const previous = counts[index - 1];
      assert.ok(
        completed >= previous.completed && known >= previous.known,
        `the loading line goes from ${previous.completed} of ${previous.known} to ${completed} of ${known}`,
      );
    });
  } finally {
    worker.stop();
  }
});

test.each(['claude', 'codex'] as const)(
  'receipt-only %s discovery reaches the store tail and retains immediate parents across restart',
  async (parentAgent) => {
    for (const childAgent of ['claude', 'codex'] as const) {
      const root = tempDir('receipt-worker-');
      const fx = receiptDispatchFixture(root, parentAgent, childAgent);
      fs.mkdirSync(fx.receipts.root, { recursive: true });
      // An empty launch directory costs about four receipt steps, so the store takes more than one request's 256 steps.
      for (let index = 0; index < 1200; index++)
        fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
      fx.launch(fx.parent, fx.child, true, true, 36 * 1024);
      fx.launch(fx.child, fx.grandchild, true, true, 36 * 1024);
      const workerSource = `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + narrowReceiptBudget(source);
      const check = async (throughHost: boolean) => {
        const worker = new ProgressiveWorker(workerSource);
        const discovery = throughHost ? await receiptDiscoveryHost(worker, [root], fx.catalog) : undefined;
        const host = discovery?.host;
        try {
          let passes = 0;
          let entries = 0;
          let receiptEnds = 0;
          for (; passes < 100; passes++) {
            const generation = passes + 1;
            if (host) {
              host.refreshGeneration = generation;
              assert.equal(await host.prepareClaudeChildren(generation, new AbortController().signal), true);
            }
            const result: ProgressiveResult | null = host
              ? discovery.replies.last
              : await worker.run(
                  {
                    kind: 'claude-children',
                    parents: fx.catalog,
                    catalog: fx.catalog,
                    repositoryRoots: [root],
                    discoveryBytes: 32 * 1024,
                  },
                  generation,
                  new AbortController().signal,
                );
            assert.ok(result);
            assert.equal(result.generation, generation);
            const partial =
              result.value.kind === 'claude-children-progress' || result.value.kind === 'claude-children-delta';
            assert.ok(
              result.value.kind === 'claude-children' ||
                result.value.kind === 'claude-children-progress' ||
                result.value.kind === 'claude-children-delta',
              result.value.kind,
            );
            if ('charges' in result.value && result.value.charges) {
              assert.ok(
                result.value.charges.readBytes <= (host ? 8 * 1024 * 1024 : 32 * 1024),
                'Receipt reads exceeded the remaining request allowance',
              );
              assert.ok((result.value.charges.receiptBytes ?? 0) <= result.value.charges.readBytes);
              let relationshipBytes = 0;
              for (const agent of ['claude', 'codex'] as const)
                for (const cause of ['NoEntry', 'Rejected', 'Resumed', 'Growth', 'Validation', 'Boundary'] as const)
                  relationshipBytes += result.value.charges[`${agent}Relationship${cause}Bytes`] ?? 0;
              assert.equal(
                relationshipBytes,
                result.value.charges.readBytes - (result.value.charges.receiptBytes ?? 0),
              );
              // An incomplete pass names the one read whose limit ended it, and a pass that reaches the dispatched window names none.
              assert.equal(
                result.value.charges.transcriptPassEnds +
                  result.value.charges.receiptPassEnds +
                  result.value.charges.otherPassEnds,
                partial ? 1 : 0,
                JSON.stringify(result.value.charges),
              );
              // No read fails here, so no incomplete pass counts as other.
              assert.equal(result.value.charges.otherPassEnds, 0, JSON.stringify(result.value.charges));
              receiptEnds += result.value.charges.receiptPassEnds;
            }
            entries += result.value.charges?.receiptEntries ?? 0;
            if (partial || host?.dispatchDiscoveryPending) {
              continue;
            }
            assert.equal(result.value.kind, 'claude-children');
            if (result.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
            const parents = sessionParentIndex(result.value.references);
            assert.equal(
              parents.get(fx.child.sessionId)?.parent,
              fx.parent.sessionId,
              JSON.stringify(result.value.references),
            );
            const store = fs.statSync(fx.receipts.root, { bigint: true });
            assert.equal(
              result.value.receiptStore,
              `${store.dev}:${store.ino}`,
              'the reply did not name its receipt store',
            );
            if (host) {
              assert.deepEqual(host.savedLinks?.references, result.value.references, 'the host saved no settled links');
              assert.equal(host.savedLinks?.receiptStore, result.value.receiptStore);
            }
            assert.equal(
              agentRunAnswer(false, fx.child.sessionId, new Set(), false, true, parents.get(fx.child.sessionId)?.owned),
              true,
            );
            assert.equal(parents.get(fx.grandchild.sessionId)?.parent, fx.child.sessionId);
            assert.equal(
              result.value.references.find((reference) => reference.sessionId === fx.child.sessionId)?.toolUseIds
                .length,
              0,
            );
            assert.ok(passes > 0, 'the store did not exceed one slice');
            assert.ok(entries >= 256);
            assert.ok(receiptEnds > 0, 'no pass ended in the receipt store');
            if (host) {
              assert.equal(host.dispatchDiscoveryPending, false);
              assert.equal(host.discoveryCheckpoint, undefined);
              assert.equal(
                sessionParentIndex(host.claudeChildReferences).get(fx.child.sessionId)?.parent,
                fx.parent.sessionId,
              );
              const accepted = host.claudeChildReferences;
              host.refreshGeneration++;
              worker.run = async () => result;
              assert.equal(
                await host.prepareClaudeChildren(host.refreshGeneration, new AbortController().signal),
                false,
              );
              assert.equal(host.claudeChildReferences, accepted);
            }
            return;
          }
          assert.fail('Receipt discovery never reached the store tail');
        } finally {
          worker.stop();
        }
      };
      await check(true);
      await check(false);
    }
  },
);

// The key index file of a receipt store once it holds each named launch. The worker writes it after its complete reply.
async function indexedReceiptKeys(home: string, launchIds: readonly string[]) {
  const file = path.join(home, 'cache', 'dispatch-keys.json');
  return vi.waitFor(
    () => {
      const index = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        keys: string[];
        launches: Record<string, [number, number, number] | -1>;
      };
      for (const launchId of launchIds) assert.ok(launchId in index.launches, `the index lacks ${launchId}`);
      return index;
    },
    { timeout: 10_000, interval: 10 },
  );
}
// A path in the form that the key index holds on this host.
const keyForm = (file: string) => {
  const real = fs.realpathSync.native(file);
  return process.platform === 'win32' ? real.replaceAll('\\', '/').toLowerCase() : real;
};
// Worker code that posts each filesystem call whose first argument names `id`.
const fileCallProbe = (id: string) =>
  `const probeFs=require('node:fs'),probePort=require('node:worker_threads').parentPort;for(const name of ['lstatSync','statSync','openSync','opendirSync','readFileSync','existsSync','realpathSync','unlinkSync']){const original=probeFs[name];const wrapped=function(file,...rest){if(String(file).includes(${JSON.stringify(id)}))probePort.postMessage({repeatedCoverage:'touched '+name+' '+String(file)});return original.call(this,file,...rest)};if(original.native){const native=original.native;wrapped.native=function(file,...rest){if(String(file).includes(${JSON.stringify(id)}))probePort.postMessage({repeatedCoverage:'touched '+name+'.native '+String(file)});return native.call(this,file,...rest)};}probeFs[name]=wrapped;}`;

// What a settled reply of a fresh worker shows a reader of the session list: the links, the child rows, the dispatched figures
// and whether the reply settles and proves the store. `indexed` names the launches whose keys the worker writes before it
// stops. With `indexing`, the worker stops only after the indexing of the reply reached its end. With `firstSettled`, the view
// shows the first complete reply with settled membership. `code` runs before the worker source, and `heard` receives what it
// posts.
async function settledReceiptView(
  home: string,
  catalog: import('./transcript').SessionFile[],
  roots: string[],
  options: {
    indexed?: string[];
    indexing?: true;
    firstSettled?: true;
    code?: string;
    heard?: (message: string) => void;
  } = {},
) {
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(home)};${quietReceiptClock()}${options.code ?? ''}` + source,
    undefined,
    options.heard,
  );
  try {
    const { result, counts } = await settledReceiptReply(worker, catalog, roots, 1, options.firstSettled);
    if (options.indexed) await indexedReceiptKeys(home, options.indexed);
    // A continuation of the settled reply can already count the indexing.
    if (options.indexing) await indexingEnd(worker, catalog, roots, 1, 1 - counts.receiptKeyIndexings);
    const sorted = (values: unknown[]) => values.map((value) => JSON.stringify(value)).sort();
    return {
      view: {
        references: sorted(result.value.references),
        children: sorted(result.value.children),
        dispatchFacts: sorted(result.value.dispatchFacts),
        complete: result.value.complete,
        membershipSettled: result.value.membershipSettled,
        proved: result.value.receiptRevision !== undefined,
      },
      result: result.value,
      counts,
    };
  } finally {
    worker.stop();
  }
}
// The complete reply of a discovery pass for `roots`, with the receipt counts of every reply of the pass, since a pass can
// take more than one reply. With `firstSettled`, a complete reply with settled membership ends the pass even when it asks for
// more spend work, because each further request of the pass is a full discovery request.
async function settledReceiptReply(
  worker: ProgressiveWorker,
  catalog: import('./transcript').SessionFile[],
  roots: string[],
  generation: number,
  firstSettled = false,
) {
  const request = { kind: 'claude-children' as const, parents: catalog, catalog, repositoryRoots: roots };
  const counts = {
    receiptLaunchesRead: 0,
    receiptLaunchesRejectedAtRequester: 0,
    receiptLaunchesSkippedByScope: 0,
    receiptScanReuses: 0,
    receiptKeyIndexings: 0,
  };
  let result: ProgressiveResult | null = null;
  for (let pass = 0; pass < 100; pass++) {
    result = await worker.run(request, generation, new AbortController().signal);
    const charges = (result?.value as { charges?: Partial<typeof counts> } | undefined)?.charges;
    for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] += charges?.[key] ?? 0;
    if (
      result?.value.kind === 'claude-children' &&
      result.value.continuation &&
      !(firstSettled && result.value.membershipSettled)
    )
      continue;
    if (result?.value.kind !== 'claude-children-progress') break;
  }
  if (result?.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
  return { result: result as ProgressiveResult & { value: { kind: 'claude-children' } }, counts };
}
// Sends discovery requests for `roots` after the request of `generation` until the replies count `needed` indexings that
// reached their end. The worker reaches that end without a time limit of its own, and after it the key index of the pass
// changes no more. A caller whose earlier replies counted an indexing subtracts it from `needed`. Returns the generation of
// the last request.
async function indexingEnd(
  worker: ProgressiveWorker,
  catalog: import('./transcript').SessionFile[],
  roots: string[],
  generation: number,
  needed = 1,
): Promise<number> {
  if (needed <= 0) return generation;
  let indexings = 0;
  await vi.waitFor(
    async () => {
      indexings += (await settledReceiptReply(worker, catalog, roots, ++generation)).counts.receiptKeyIndexings;
      assert.ok(indexings >= needed, 'no indexing reached its end');
    },
    { timeout: 10_000, interval: 10 },
  );
  return generation;
}

// A window's catalog holds only sessions whose working folder lies in its repository scope, so the session that a launch in
// another repository dispatched has no row in it.
test('a launch of a cataloged requester whose working folder lies in another repository adds nothing to the reply', async () => {
  const root = tempDir('receipt-foreign-folder-');
  const fx = receiptDispatchFixture(path.join(root, 'a'), 'claude', 'codex');
  const other = receiptDispatchFixture(path.join(root, 'b'), 'claude', 'codex');
  fs.mkdirSync(path.join(root, 'a', '.git'));
  fs.mkdirSync(path.join(root, 'b', '.git'));
  fx.launch(fx.parent, fx.child);
  ageReceiptStore(fx);
  const before = await settledReceiptView(fx.home, fx.catalog, [path.join(root, 'a')]);
  assert.equal(sessionParentIndex(before.result.references).get(fx.child.sessionId)?.parent, fx.parent.sessionId);
  const dispatched = other.write('codex', 'dddddddd-1111-2222-3333-444444444444');
  fx.launch(fx.parent, dispatched, true, true, 0, path.join(root, 'b'));
  ageReceiptStore(fx);
  const after = await settledReceiptView(fx.home, fx.catalog, [path.join(root, 'a')]);
  assert.deepEqual(after.view, before.view);
  assert.ok(!JSON.stringify(after.result).includes(dispatched.sessionId), 'the reply names the dispatched session');
  // The read of the launch reached the lookup of its dispatched session and stopped there.
  assert.equal(after.counts.receiptLaunchesRead, before.counts.receiptLaunchesRead + 1);
});

// A linked worktree of repository B that sits inside the open folder of repository A lies in the window's repository scope,
// so the window's catalog holds the session that a launch there dispatched.
test('a launch in a worktree of another repository inside the open folder links in the window', async () => {
  const root = tempDir('receipt-nested-worktree-');
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  const worktree = path.join(a, 'wt');
  const fx = receiptDispatchFixture(a, 'claude', 'codex');
  const nested = receiptDispatchFixture(worktree, 'claude', 'codex');
  fs.mkdirSync(path.join(a, '.git'));
  fs.mkdirSync(path.join(b, '.git', 'worktrees', 'wt'), { recursive: true });
  fs.writeFileSync(path.join(b, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
  fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: ../../b/.git/worktrees/wt\n');
  const dispatched = nested.write('codex', 'dddddddd-1111-2222-3333-444444444444');
  const { launchId } = fx.launch(fx.parent, dispatched, true, true, 0, worktree);
  ageReceiptStore(fx);
  // The first worker reads the launch, which the key index lacks, and the second one has its key.
  for (const indexed of [[launchId], undefined]) {
    const { result, counts } = await settledReceiptView(fx.home, [...fx.catalog, dispatched], [a], { indexed });
    assert.equal(sessionParentIndex(result.references).get(dispatched.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(counts.receiptLaunchesSkippedByScope, 0);
  }
});

// The catalog compares a session by its working folder as written, so a launch whose folder is a link inside the open folder
// lies in the window's scope even when the link leads to another repository.
test('a launch whose working folder is a link inside the open folder to another repository reads the same in every window', async () => {
  const root = tempDir('receipt-keys-link-');
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  const link = path.join(a, 'link');
  const fx = receiptDispatchFixture(a, 'claude', 'codex');
  fs.mkdirSync(path.join(a, '.git'));
  fs.mkdirSync(path.join(b, '.git'), { recursive: true });
  fs.symlinkSync(b, link, process.platform === 'win32' ? 'junction' : 'dir');
  const dispatched = fx.write('codex', 'dddddddd-1111-2222-3333-444444444444');
  const { launchId } = fx.launch(fx.parent, dispatched, true, true, 0, link);
  ageReceiptStore(fx);
  const catalog = [...fx.catalog, dispatched];
  // The first worker reads the launch, which the key index lacks, and the second one has its key.
  const first = await settledReceiptView(fx.home, catalog, [a], { indexed: [launchId] });
  const second = await settledReceiptView(fx.home, catalog, [a]);
  assert.equal(second.counts.receiptLaunchesSkippedByScope, 0, 'the second window skipped the launch');
  assert.deepEqual(second.view, first.view);
  // The reader refuses a working folder whose path passes a link, so the launch gives no link in either window.
  assert.equal(sessionParentIndex(first.result.references).get(dispatched.sessionId), undefined);
});

// A receipt store beside repositories `a` and `b`, with one launch in each whose dispatched session the catalog holds. The
// receipt of the launch in `b` holds `padding` more bytes.
function twoRepositoryReceipts(prefix: string, padding = 0) {
  const root = tempDir(prefix);
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  const [a, b] = [path.join(root, 'a'), path.join(root, 'b')];
  for (const repository of [a, b]) fs.mkdirSync(path.join(repository, '.git'), { recursive: true });
  const inA = fx.write('codex', 'dddddddd-1111-2222-3333-444444444444');
  const inB = fx.write('codex', 'eeeeeeee-1111-2222-3333-444444444444');
  const launchA = fx.launch(fx.parent, inA, true, true, 0, a).launchId;
  const launchB = fx.launch(fx.parent, inB, true, true, padding, b).launchId;
  ageReceiptStore(fx);
  return { root, fx, a, b, inA, inB, launchA, launchB, catalog: [fx.parent, inA, inB] };
}
const receiptParents = (references: import('./transcript').ClaudeChildSessionReference[]) =>
  [...sessionParentIndex(references)].map(([child, { parent }]) => [child, parent]).sort();

test('a launch that the key index lacks is read in full and gets its entry', async () => {
  const two = twoRepositoryReceipts('receipt-keys-unknown-');
  const { result, counts } = await settledReceiptView(two.fx.home, two.catalog, [two.a], {
    indexed: [two.launchA, two.launchB],
    firstSettled: true,
  });
  assert.deepEqual(
    receiptParents(result.references),
    [
      [two.inA.sessionId, two.fx.parent.sessionId],
      [two.inB.sessionId, two.fx.parent.sessionId],
    ].sort(),
  );
  assert.equal(counts.receiptLaunchesSkippedByScope, 0);
  const index = await indexedReceiptKeys(two.fx.home, [two.launchA, two.launchB]);
  const paths = (launchId: string) => {
    const entry = index.launches[launchId];
    return entry === -1 ? -1 : entry.map((position) => index.keys[position]);
  };
  assert.deepEqual(paths(two.launchA), [keyForm(two.a), keyForm(two.a), writtenKeyPath(two.a, process.platform)]);
  assert.deepEqual(paths(two.launchB), [keyForm(two.b), keyForm(two.b), writtenKeyPath(two.b, process.platform)]);
});

// Worker code whose monotonic clock moves 16 ms at each reading inside a Codex spend read. The first read then spends the
// budget of its request, and the read of the next dispatched session waits for a later request.
const slowSpendRead =
  `{const realNow=performance.now.bind(performance);let skew=0;performance.now=()=>{` +
  `if(String(new Error().stack).includes('readCodexDispatchedSpendQuantum'))skew+=16;return realNow()+skew};}`;

test('a reply that asks for more spend work keeps the link of an unknown launch, and a full request after its indexing skips it', async () => {
  const two = twoRepositoryReceipts('receipt-keys-unknown-slow-');
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}${slowSpendRead}` + source,
  );
  try {
    const first = await settledReceiptReply(worker, two.catalog, [two.a], 1, true);
    assert.equal(first.result.value.continuation, true, 'the first spend read stayed inside its budget');
    assert.deepEqual(
      receiptParents(first.result.value.references),
      [
        [two.inA.sessionId, two.fx.parent.sessionId],
        [two.inB.sessionId, two.fx.parent.sessionId],
      ].sort(),
    );
    await indexedReceiptKeys(two.fx.home, [two.launchA, two.launchB]);
    // The index places the launch of b outside the scope, so the next full request of the same worker skips it.
    const second = await settledReceiptReply(worker, two.catalog, [two.a], 2, true);
    assert.deepEqual(receiptParents(second.result.value.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
    assert.equal(second.counts.receiptLaunchesSkippedByScope, 1);
  } finally {
    worker.stop();
  }
});

test('once the key index holds two repositories, a scan of one makes no file call on the launch of the other', async () => {
  const two = twoRepositoryReceipts('receipt-keys-two-');
  await settledReceiptView(two.fx.home, two.catalog, [two.a], { indexed: [two.launchA, two.launchB] });
  const touched: string[] = [];
  const { result, counts } = await settledReceiptView(two.fx.home, two.catalog, [two.a], {
    code: fileCallProbe(two.launchB),
    heard: (message) => {
      if (message.startsWith('touched ')) touched.push(message);
    },
  });
  assert.deepEqual(touched, []);
  assert.deepEqual(receiptParents(result.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
  assert.equal(counts.receiptLaunchesSkippedByScope, 1);
});

test('a window that opened only a linked worktree reads the launches of its main checkout and its sibling worktree', async () => {
  const root = tempDir('receipt-keys-worktree-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  const [main, opened, sibling, other] = ['main', 'opened', 'sibling', 'other'].map((name) => path.join(root, name));
  for (const name of ['opened', 'sibling']) {
    fs.mkdirSync(path.join(main, '.git', 'worktrees', name), { recursive: true });
    fs.writeFileSync(path.join(main, '.git', 'worktrees', name, 'commondir'), '../..\n');
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(path.join(root, name, '.git'), `gitdir: ../main/.git/worktrees/${name}\n`);
  }
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const [inMain, inSibling, inOther] = ['dddddddd', 'eeeeeeee', 'ffffffff'].map((part) =>
    fx.write('codex', `${part}-1111-2222-3333-444444444444`),
  );
  const launches = [
    fx.launch(fx.parent, inMain, true, true, 0, main).launchId,
    fx.launch(fx.parent, inSibling, true, true, 0, sibling).launchId,
    fx.launch(fx.parent, inOther, true, true, 0, other).launchId,
  ];
  ageReceiptStore(fx);
  const catalog = [fx.parent, inMain, inSibling, inOther];
  await settledReceiptView(fx.home, catalog, [opened], { indexed: launches });
  const { result, counts } = await settledReceiptView(fx.home, catalog, [opened]);
  assert.deepEqual(
    receiptParents(result.references),
    [
      [inMain.sessionId, fx.parent.sessionId],
      [inSibling.sessionId, fx.parent.sessionId],
    ].sort(),
  );
  assert.equal(counts.receiptLaunchesSkippedByScope, 1);
});

test.each(['kept', 'open'] as const)(
  'adding the root of another repository reads its skipped launch before the reply completes, in the %s scan',
  async (variant) => {
    const two = twoRepositoryReceipts(`receipt-keys-rescope-${variant}-`);
    await settledReceiptView(two.fx.home, two.catalog, [two.a], { indexed: [two.launchA, two.launchB] });
    let launchesRead = false;
    let reopened = 0;
    let code = `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}`;
    if (variant === 'open') {
      // The scan lists the launch directories first and then a long tail of other entries, so it stays open across
      // requests after it skipped the launch of `b`.
      for (let index = 0; index < 300; index++)
        fs.mkdirSync(
          path.join(two.fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`),
        );
      ageReceiptStore(two.fx);
      code += `performance.now=()=>0;${launchesFirst(two.fx.receipts.root)}${narrowReceiptBudget(source)}`;
    } else code += source;
    const worker = new ProgressiveWorker(code, undefined, (message) => {
      if (message === 'receipt-launches-read') launchesRead = true;
      if (message === 'receipt-store-reopened') reopened++;
    });
    const request = (roots: string[]) => ({
      kind: 'claude-children' as const,
      parents: two.catalog,
      catalog: two.catalog,
      repositoryRoots: roots,
    });
    try {
      let skipped = 0;
      let completed: ProgressiveResult | null = null;
      let changed = false;
      if (variant === 'kept') {
        const first = await completeDiscovery(worker, request([two.a]), 1, new AbortController().signal);
        assert.equal(first?.value.kind, 'claude-children');
        if (first?.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
        assert.deepEqual(receiptParents(first.value.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
        skipped = first.value.charges!.receiptLaunchesSkippedByScope!;
        changed = true;
        completed = await completeDiscovery(worker, request([two.a, two.b]), 2, new AbortController().signal);
        assert.equal(
          completed?.value.kind === 'claude-children' ? completed.value.charges?.receiptScanReuses : undefined,
          1,
          'the second request did not reuse the kept scan',
        );
      } else
        for (let pass = 0; pass < 100 && !completed; pass++) {
          const result = await worker.run(
            request(changed ? [two.a, two.b] : [two.a]),
            pass + 1,
            new AbortController().signal,
          );
          assert.ok(result);
          skipped +=
            (result.value as { charges?: { receiptLaunchesSkippedByScope?: number } }).charges
              ?.receiptLaunchesSkippedByScope ?? 0;
          if (result.value.kind === 'claude-children') {
            assert.ok(changed, 'the scan completed before the roots changed');
            completed = result;
          } else if (launchesRead) changed = true;
        }
      assert.ok(changed && completed?.value.kind === 'claude-children', 'Receipt discovery never completed');
      if (completed?.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
      assert.equal(skipped, 1, 'the scan did not skip the launch of b before the roots changed');
      assert.equal(reopened, 0, 'the root change started the scan again from its first entry');
      assert.deepEqual(
        receiptParents(completed.value.references),
        [
          [two.inA.sessionId, two.fx.parent.sessionId],
          [two.inB.sessionId, two.fx.parent.sessionId],
        ].sort(),
      );
    } finally {
      worker.stop();
    }
  },
);

test('a forged key index entry gives no link', async () => {
  const two = twoRepositoryReceipts('receipt-keys-forged-');
  // A launch in `b` whose requester the catalog lacks.
  const unmatched = two.fx.launch(
    { ...two.fx.parent, sessionId: 'ffffffff-1111-2222-3333-444444444444' },
    two.inB,
    true,
    true,
    0,
    two.b,
  ).launchId;
  ageReceiptStore(two.fx);
  const [a, b] = [two.a, two.b].map((folder) => ({
    repository: keyForm(folder),
    folder: keyForm(folder),
    written: writtenKeyPath(folder, process.platform),
  }));
  // The entry of the launch in `a` names `b`, and the entry of the unmatched launch in `b` names `a`.
  assert.equal(
    two.fx.receipts.writeKeyIndex(
      new Map([
        [two.launchA, b],
        [two.launchB, b],
        [unmatched, a],
      ]),
    )?.written,
    true,
  );
  const { result, counts } = await settledReceiptView(two.fx.home, two.catalog, [two.a]);
  assert.deepEqual(receiptParents(result.references), []);
  assert.equal(counts.receiptLaunchesSkippedByScope, 2);
  assert.equal(counts.receiptLaunchesRejectedAtRequester, 1, 'the unmatched launch was not read');
});

// The entry of each launch in the key index file, as its three paths or -1.
function indexedPaths(home: string) {
  const index = JSON.parse(fs.readFileSync(path.join(home, 'cache', 'dispatch-keys.json'), 'utf8')) as {
    store: string;
    keys: string[];
    launches: Record<string, [number, number, number] | -1>;
  };
  return new Map(
    Object.entries(index.launches).map(([launchId, entry]) => [
      launchId,
      entry === -1 ? -1 : entry.map((position) => index.keys[position]),
    ]),
  );
}
const keyPaths = (folder: string) => [keyForm(folder), keyForm(folder), writtenKeyPath(folder, process.platform)];

test.each(['a child row that leaves the catalog', 'unchanged catalog rows'] as const)(
  'removing the root of another repository reads none of its launches and drops their links, with %s',
  async (variant) => {
    const two = twoRepositoryReceipts('receipt-keys-shrink-');
    const touched: string[] = [];
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}${fileCallProbe(two.launchB)}` +
        source,
      undefined,
      (message) => {
        if (message.startsWith('touched ')) touched.push(message);
      },
    );
    try {
      const first = await settledReceiptReply(worker, two.catalog, [two.a, two.b], 1);
      assert.equal(receiptParents(first.result.value.references).length, 2);
      await indexedReceiptKeys(two.fx.home, [two.launchA, two.launchB]);
      touched.length = 0;
      const catalog = variant === 'unchanged catalog rows' ? two.catalog : [two.fx.parent, two.inA];
      const second = await settledReceiptReply(worker, catalog, [two.a], 2);
      assert.equal(second.counts.receiptScanReuses, 1, 'the second request did not reuse the kept scan');
      assert.deepEqual(touched, []);
      assert.deepEqual(receiptParents(second.result.value.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
      assert.equal(second.counts.receiptLaunchesSkippedByScope, 1);
      assert.equal(second.counts.receiptLaunchesRead, 0);
    } finally {
      worker.stop();
    }
  },
);

test('a complete listing that lacks an indexed launch drops it from the key index when the pass adds no entry', async () => {
  const two = twoRepositoryReceipts('receipt-keys-prune-');
  await settledReceiptView(two.fx.home, two.catalog, [two.a], { indexed: [two.launchA, two.launchB] });
  for (const name of fs.readdirSync(two.fx.receipts.root))
    if (name.startsWith(two.launchB)) fs.rmSync(path.join(two.fx.receipts.root, name), { recursive: true });
  ageReceiptStore(two.fx);
  // The window of b skips the launch of a by its entry, so the pass reads no launch and adds no entry.
  const { counts } = await settledReceiptView(two.fx.home, [two.fx.parent], [two.b], { indexing: true });
  assert.deepEqual([...indexedPaths(two.fx.home).keys()], [two.launchA], 'the index kept the removed launch');
  assert.equal(counts.receiptLaunchesSkippedByScope, 1);
});

test('a verified read replaces a key index entry whose paths differ', async () => {
  const two = twoRepositoryReceipts('receipt-keys-replace-');
  const b = { repository: keyForm(two.b), folder: keyForm(two.b), written: writtenKeyPath(two.b, process.platform) };
  assert.equal(
    two.fx.receipts.writeKeyIndex(
      new Map([
        [two.launchA, b],
        [two.launchB, b],
      ]),
    )?.written,
    true,
  );
  // A window of both repositories reads the launch of a, whose entry names b.
  await settledReceiptView(two.fx.home, two.catalog, [two.a, two.b], { indexing: true });
  assert.deepEqual(indexedPaths(two.fx.home).get(two.launchA), keyPaths(two.a));
  // A window of a alone then reads and links it.
  const { result } = await settledReceiptView(two.fx.home, two.catalog, [two.a]);
  assert.deepEqual(receiptParents(result.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
});

test('an indexing whose store is replaced after the complete reply writes no key of the old store', async () => {
  const two = twoRepositoryReceipts('receipt-keys-replaced-');
  const other = receiptDispatchFixture(path.join(two.root, 'other'), 'claude', 'codex');
  const replacement = other.launch(other.parent, other.child).launchId;
  ageReceiptStore(other);
  const replaced = other.receipts.storeIdentity();
  const store = two.fx.receipts.root;
  // The first key resolution of a launch folder runs after the complete reply. There the worker moves the other store into
  // the place of the store that the scan read. The worker also posts the text of each write of the key index.
  const marker = path.join(two.a, '.git');
  const code =
    `const swapFs=require('node:fs'),swapPort=require('node:worker_threads').parentPort;let swapped=false;` +
    `const swapStat=swapFs.statSync;swapFs.statSync=function(file,...rest){if(!swapped&&String(file)===${JSON.stringify(marker)}){swapped=true;` +
    `swapFs.renameSync(${JSON.stringify(store)},${JSON.stringify(`${store}.old`)});swapFs.renameSync(${JSON.stringify(other.receipts.root)},${JSON.stringify(store)});` +
    `swapPort.postMessage({repeatedCoverage:'store-replaced'});}return swapStat.call(this,file,...rest)};` +
    `const swapRename=swapFs.renameSync;swapFs.renameSync=function(from,to,...rest){if(String(to).endsWith('dispatch-keys.json'))` +
    `swapPort.postMessage({repeatedCoverage:'index-written '+swapFs.readFileSync(from,'utf8')});return swapRename.call(this,from,to,...rest)};`;
  const heard: string[] = [];
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}${code}` + source,
    undefined,
    (message) => heard.push(message),
  );
  try {
    await settledReceiptReply(worker, two.catalog, [two.root], 1);
    await vi.waitFor(() => assert.ok(heard.includes('store-replaced')), { timeout: 10_000, interval: 10 });
    // The next request reads the replacement store from its first entry and indexes its launch. Its reply counts the
    // indexing of the old store, which ended in the turn of the swap.
    const catalog = [...two.catalog, other.parent, other.child];
    const second = await settledReceiptReply(worker, catalog, [two.root], 2);
    await indexingEnd(worker, catalog, [two.root], 2, 2 - second.counts.receiptKeyIndexings);
    // Every write after the swap names the replacement store, and one of them holds its launch.
    const writes = heard
      .slice(heard.indexOf('store-replaced'))
      .filter((message) => message.startsWith('index-written '))
      .map((message) => JSON.parse(message.slice('index-written '.length)) as { store: string; launches: object });
    assert.ok(
      writes.some((index) => replacement in index.launches),
      'no write holds the launch of the replacement',
    );
    for (const index of writes) {
      assert.equal(index.store, replaced, 'a write after the swap names the old store');
      for (const launchId of [two.launchA, two.launchB])
        assert.ok(!(launchId in index.launches), 'a key of the old store names the new one');
    }
  } finally {
    worker.stop();
  }
});

// A discovery request with a request byte budget that ends a receipt slice inside the read of a padded launch.
const narrowReceiptRequest = (catalog: import('./transcript').SessionFile[], roots: string[]) => ({
  kind: 'claude-children' as const,
  parents: catalog,
  catalog,
  repositoryRoots: roots,
  discoveryBytes: 32 * 1024,
});

// The worker source that posts `final-step` when the receipt scan takes the final step of a read of `launchId`.
function finalStepProbe(code: string, launchId: string): string {
  const step = 'const launchId = step.value.launchId;';
  assert.equal(code.split(step).length - 1, 1, 'The final step of a receipt read did not match');
  return code.replace(
    step,
    `${step}if (launchId === ${JSON.stringify(launchId)}) require('node:worker_threads').parentPort.postMessage({ repeatedCoverage: 'final-step' });`,
  );
}

// The read of the launch of b takes more than one slice, because its receipt holds more bytes than one request grants. The
// roots lose b while the read is in progress, and the launch then leaves the scan at its final step.
test.each(['open', 'kept'] as const)(
  'a launch in a read when its root leaves the scope publishes no link, in the %s scan',
  async (variant) => {
    const two = twoRepositoryReceipts(`receipt-keys-reading-${variant}-`, 36 * 1024);
    await settledReceiptView(two.fx.home, two.catalog, [two.a, two.b], { indexed: [two.launchA, two.launchB] });
    const touched: string[] = [];
    let finalSteps = 0;
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}${fileCallProbe(two.launchB)}` +
        finalStepProbe(narrowReceiptBudget(source), two.launchB),
      undefined,
      (message) => {
        if (message.startsWith('touched ')) touched.push(message);
        if (message === 'final-step') finalSteps++;
      },
    );
    try {
      let generation = 1;
      if (variant === 'kept') {
        // The completed scan reads the launch of b without the row of its dispatched session. The next epoch adds the row,
        // so the reused scan reads the launch again.
        const first = await completeDiscovery(
          worker,
          { ...narrowReceiptRequest([two.fx.parent, two.inA], [two.a, two.b]), discoveryBytes: undefined },
          generation++,
          new AbortController().signal,
        );
        assert.equal(first?.value.kind, 'claude-children');
        touched.length = 0;
      }
      let changed = false;
      let skipped = 0;
      let reuses = 0;
      // The final steps of reads of the launch of b before the roots change.
      let stepsBefore = 0;
      let completed: ProgressiveResult | null = null;
      for (let pass = 0; pass < 200 && !completed; pass++) {
        const before = finalSteps;
        const result = await worker.run(
          narrowReceiptRequest(two.catalog, changed ? [two.a] : [two.a, two.b]),
          generation++,
          new AbortController().signal,
        );
        assert.ok(result);
        const charges = (result.value as { charges?: import('./progressiveworker').DiscoveryCharges }).charges;
        skipped += charges?.receiptLaunchesSkippedByScope ?? 0;
        reuses += charges?.receiptScanReuses ?? 0;
        if (!changed) stepsBefore += finalSteps - before;
        if (result.value.kind === 'claude-children' && !result.value.continuation) completed = result;
        else if (touched.length) changed = true;
      }
      assert.ok(changed, 'the scan completed before it read the launch of b');
      if (variant === 'open')
        assert.equal(stepsBefore, 0, 'the read of the launch of b ended before the roots changed');
      if (completed?.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
      assert.equal(reuses, variant === 'kept' ? 1 : 0);
      assert.deepEqual(receiptParents(completed.value.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
      assert.equal(skipped, 1);
    } finally {
      worker.stop();
    }
  },
);

// The worker source whose receipt slice ends after the first metadata check of `file` by a receipt read, and again at the next
// `holds` slice boundaries after it. So the read of the launch that checks the file stays in progress across requests. With
// `refused`, each later opening of `file` fails with EACCES. The worker posts `transcript-checked` at the check.
function pausedTranscriptRead(file: string, holds: number, refused: boolean): string {
  const limit = 'receiptSteps >= RECEIPT_STEPS ||';
  assert.equal(source.split(limit).length - 1, 1, 'The receipt step limit did not match');
  const gate =
    `const pauseFs=require('node:fs'),pausePort=require('node:worker_threads').parentPort;let pauseArmed=true,pauses=0;` +
    `globalThis.receiptPause=()=>{if(pauses<1)return false;pauses--;return true};` +
    `const pauseLstat=pauseFs.lstatSync;pauseFs.lstatSync=function(file,...rest){const stat=pauseLstat.call(this,file,...rest);` +
    `if(pauseArmed&&String(file)===${JSON.stringify(file)}&&rest[0]?.bigint){pauseArmed=false;pauses=${1 + holds};pausePort.postMessage({repeatedCoverage:'transcript-checked'});}return stat};` +
    `const pauseOpen=pauseFs.openSync;pauseFs.openSync=function(file,...rest){if(${refused}&&!pauseArmed&&String(file)===${JSON.stringify(file)}){const error=new Error('EACCES: permission denied');error.code='EACCES';throw error;}return pauseOpen.call(this,file,...rest)};`;
  return gate + source.replace(limit, `${limit} globalThis.receiptPause() ||`);
}

// The main read of the launch of b checks its dispatched transcript and pauses. The roots then lose b. With `readmitted`, the
// transcript grows and the roots take b back before the paused read resumes, so a read of b again verifies the unchanged
// opening and links b. The paused read then finds the changed transcript. With `refused`, the paused read fails on a
// permission error. Neither final step changes what the reply holds.
test.each(['readmitted', 'refused'] as const)(
  'a read of a launch whose root left the scope during it applies nothing at its final step, when the launch is %s',
  async (variant) => {
    const two = twoRepositoryReceipts(`receipt-keys-superseded-${variant}-`);
    await settledReceiptView(two.fx.home, two.catalog, [two.a, two.b], { indexed: [two.launchA, two.launchB] });
    const heard: string[] = [];
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}` +
        pausedTranscriptRead(two.inB.file, variant === 'readmitted' ? 1 : 0, variant === 'refused'),
      undefined,
      (message) => heard.push(message),
    );
    const request = (roots: string[]) => ({
      kind: 'claude-children' as const,
      parents: two.catalog,
      catalog: two.catalog,
      repositoryRoots: roots,
      sliceReply: true as const,
    });
    let generation = 0;
    let otherPassEnds = 0;
    const run = async (roots: string[]) => {
      const result = await worker.run(request(roots), ++generation, new AbortController().signal);
      assert.ok(result);
      otherPassEnds += (result.value as { charges?: { otherPassEnds?: number } }).charges?.otherPassEnds ?? 0;
      return result;
    };
    try {
      for (let pass = 0; !heard.includes('transcript-checked'); pass++) {
        assert.ok(pass < 100, 'the scan never checked the dispatched transcript of b');
        assert.notEqual((await run([two.a, two.b])).value.kind, 'claude-children', 'the scan completed first');
      }
      await run([two.a]);
      const roots = variant === 'readmitted' ? [two.a, two.b] : [two.a];
      if (variant === 'readmitted') fs.appendFileSync(two.inB.file, `${JSON.stringify({ type: 'ignored' })}\n`);
      let completed: ProgressiveResult | null = null;
      for (let pass = 0; pass < 100 && !completed; pass++) {
        const result = await run(roots);
        if (result.value.kind === 'claude-children' && !result.value.continuation) completed = result;
      }
      if (completed?.value.kind !== 'claude-children') throw new Error('Discovery did not complete');
      assert.deepEqual(
        receiptParents(completed.value.references),
        [
          [two.inA.sessionId, two.fx.parent.sessionId],
          ...(variant === 'readmitted' ? [[two.inB.sessionId, two.fx.parent.sessionId]] : []),
        ].sort(),
      );
      // A refusal that counts ends the pass and opens the next scan at the first store entry.
      assert.equal(otherPassEnds, 0, 'a refusal ended the pass');
    } finally {
      worker.stop();
    }
  },
);

// The indexing slices wait until the follow of a reused scan opens the store root. They run inside that opening, so the
// merge with the file changes the key index entry while the scan is open.
test('a skipped launch whose key index entry another window corrects is read before the reply completes', async () => {
  const two = twoRepositoryReceipts('receipt-keys-corrected-');
  const [a, b] = [two.a, two.b].map((folder) => ({
    repository: keyForm(folder),
    folder: keyForm(folder),
    written: writtenKeyPath(folder, process.platform),
  }));
  assert.ok(
    two.fx.receipts.writeKeyIndex(
      new Map([
        [two.launchA, b],
        [two.launchB, b],
      ]),
    )?.written,
  );
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}` + gatedIndexing(two.fx.receipts.root),
  );
  try {
    const first = await settledReceiptReply(worker, two.catalog, [two.a], 1);
    assert.deepEqual(receiptParents(first.result.value.references), []);
    assert.equal(first.counts.receiptLaunchesSkippedByScope, 2);
    // Another window writes the entry that a read of the launch of a finds. The store root then moves, so the next scan
    // follows it.
    assert.ok(two.fx.receipts.writeKeyIndex(new Map([[two.launchA, a]]))?.written);
    ageReceiptStore(two.fx);
    const second = await settledReceiptReply(worker, two.catalog, [two.a], 2);
    assert.deepEqual(receiptParents(second.result.value.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
    // The launch of b stays skipped, and the reply counts no launch that the first reply counted.
    assert.equal(second.counts.receiptLaunchesSkippedByScope, 0);
  } finally {
    worker.stop();
  }
});

// The worker source whose indexing slices wait until the first file call on `launchId` after the second opening of the store
// root, which a follow of a reused scan makes. The held slices then run in that call. Without `launchId` they run in the
// second opening itself, before the follow lists the root.
function gatedIndexing(store: string, launchId?: string): string {
  const schedule = 'setImmediate(() => indexReceiptSlice(job));';
  assert.equal(source.split(schedule).length - 1, 2, 'The indexing schedule did not match');
  const release = `{gateOpen=true;for(const callback of gateHeld.splice(0))callback();}`;
  const gate =
    `const gateFs=require('node:fs');const gateHeld=[];let gateOpens=0;let gateOpen=false;` +
    `globalThis.indexingGate=(callback)=>{if(gateOpen)return setImmediate(callback);gateHeld.push(callback)};` +
    `const gateDir=gateFs.opendirSync;gateFs.opendirSync=function(file,...rest){const dir=gateDir.call(this,file,...rest);if(String(file)===${JSON.stringify(store)})gateOpens++;` +
    `if(${launchId === undefined}&&!gateOpen&&gateOpens>1)${release}return dir};` +
    `for(const name of ['lstatSync','statSync','openSync']){const original=gateFs[name];gateFs[name]=function(file,...rest){` +
    `if(${launchId !== undefined}&&!gateOpen&&gateOpens>1&&String(file).includes(${JSON.stringify(launchId ?? '')}))${release}` +
    `return original.call(this,file,...rest)};}`;
  return gate + source.replaceAll(schedule, '(globalThis.indexingGate ?? setImmediate)(() => indexReceiptSlice(job));');
}

test('an indexing writes no entry for a launch that the newest listing of the store root lacks', async () => {
  const two = twoRepositoryReceipts('receipt-keys-deleted-');
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}` +
      gatedIndexing(two.fx.receipts.root, two.launchB),
  );
  try {
    await settledReceiptReply(worker, two.catalog, [two.a, two.b], 1);
    // The indexing of both launches waits. The launch of b is deleted, and the follow of the next scan lists the root
    // without it before the indexing ends.
    for (const name of fs.readdirSync(two.fx.receipts.root))
      if (name.startsWith(two.launchB)) fs.rmSync(path.join(two.fx.receipts.root, name), { recursive: true });
    ageReceiptStore(two.fx);
    const second = await settledReceiptReply(worker, two.catalog, [two.a, two.b], 2);
    await indexingEnd(worker, two.catalog, [two.a, two.b], 2, 1 - second.counts.receiptKeyIndexings);
    assert.deepEqual([...indexedPaths(two.fx.home)], [[two.launchA, keyPaths(two.a)]]);
  } finally {
    worker.stop();
  }
});

test('a verified read corrects an entry that another window changed in the file after the worker loaded it', async () => {
  const two = twoRepositoryReceipts('receipt-keys-disk-');
  await settledReceiptView(two.fx.home, two.catalog, [two.a, two.b], { indexed: [two.launchA, two.launchB] });
  // The other window writes, as the scan opens the store, an entry for the launch of a that names b.
  const file = path.join(two.fx.home, 'cache', 'dispatch-keys.json');
  const index = JSON.parse(fs.readFileSync(file, 'utf8')) as { launches: Record<string, unknown> };
  const wrong = JSON.stringify({
    ...index,
    launches: { ...index.launches, [two.launchA]: index.launches[two.launchB] },
  });
  const code =
    `const diskFs=require('node:fs');let diskWritten=false;const diskDir=diskFs.opendirSync;diskFs.opendirSync=function(file,...rest){` +
    `if(!diskWritten&&String(file)===${JSON.stringify(two.fx.receipts.root)}){diskWritten=true;diskFs.writeFileSync(${JSON.stringify(file)},${JSON.stringify(wrong)});}` +
    `return diskDir.call(this,file,...rest)};`;
  await settledReceiptView(two.fx.home, two.catalog, [two.a], { code, indexing: true });
  assert.deepEqual(indexedPaths(two.fx.home).get(two.launchA), keyPaths(two.a));
});

test('a listing newer than the index file drops a launch that only the file holds', async () => {
  const two = twoRepositoryReceipts('receipt-keys-prune-file-');
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(two.fx.home)};${quietReceiptClock()}` + source,
  );
  try {
    const first = await settledReceiptReply(worker, two.catalog, [two.a, two.b], 1);
    let generation = await indexingEnd(worker, two.catalog, [two.a, two.b], 1, 1 - first.counts.receiptKeyIndexings);
    // Another window indexes a launch that the store does not hold. The store root then moves, so the next scan lists it.
    const ghost = 'abababab-1111-2222-3333-444444444444';
    assert.ok(
      two.fx.receipts.writeKeyIndex(
        new Map([
          [
            ghost,
            { repository: keyForm(two.a), folder: keyForm(two.a), written: writtenKeyPath(two.a, process.platform) },
          ],
        ]),
      )?.written,
    );
    assert.deepEqual([...indexedPaths(two.fx.home).keys()].sort(), [ghost, two.launchA, two.launchB].sort());
    ageReceiptStore(two.fx);
    generation = await indexingEnd(worker, two.catalog, [two.a, two.b], generation);
    assert.deepEqual([...indexedPaths(two.fx.home).keys()].sort(), [two.launchA, two.launchB].sort());
  } finally {
    worker.stop();
  }
});

test('a window whose root is a link to a repository reads and links the launches of that repository', async () => {
  const two = twoRepositoryReceipts('receipt-keys-root-link-');
  const link = path.join(two.root, 'link');
  fs.symlinkSync(two.a, link, process.platform === 'win32' ? 'junction' : 'dir');
  await settledReceiptView(two.fx.home, two.catalog, [link], { indexed: [two.launchA, two.launchB] });
  const { result, counts } = await settledReceiptView(two.fx.home, two.catalog, [link]);
  assert.deepEqual(receiptParents(result.references), [[two.inA.sessionId, two.fx.parent.sessionId]]);
  assert.equal(counts.receiptLaunchesSkippedByScope, 1);
});

test('the indexing resolves at most 64 distinct folders in one turn and takes one real path for each', async () => {
  const root = tempDir('receipt-keys-slices-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  const folders = path.join(root, 'folders');
  const requester = { ...fx.parent, sessionId: 'eeeeeeee-1111-2222-3333-444444444444' };
  const launches: string[] = [];
  for (let index = 0; index < 130; index++) {
    const folder = path.join(folders, `f${index}`);
    fs.mkdirSync(folder, { recursive: true });
    launches.push(fx.launch(requester, fx.child, true, false, 0, folder).launchId);
  }
  ageReceiptStore(fx);
  // Each event-loop turn that a deferred callback starts has its own number. The worker posts the turn of each real path
  // of a launch folder.
  const code =
    `const sliceFs=require('node:fs'),slicePort=require('node:worker_threads').parentPort;let sliceTurn=0;` +
    `const sliceImmediate=globalThis.setImmediate;globalThis.setImmediate=function(callback,...rest){return sliceImmediate(function(...values){sliceTurn++;return callback(...values)},...rest)};` +
    `const sliceReal=sliceFs.realpathSync.native;sliceFs.realpathSync.native=function(file,...rest){if(String(file).startsWith(${JSON.stringify(folders)}))` +
    `slicePort.postMessage({repeatedCoverage:'resolved '+sliceTurn+' '+String(file)});return sliceReal.call(this,file,...rest)};`;
  const resolved: Array<[string, string]> = [];
  await settledReceiptView(fx.home, fx.catalog, [root], {
    indexed: launches,
    code,
    heard: (message) => {
      const match = /^resolved (\d+) (.*)$/.exec(message);
      if (match) resolved.push([match[1], match[2]]);
    },
  });
  const files = resolved.map(([, file]) => file);
  assert.equal(files.length, 130, 'a folder took more than one real path');
  assert.equal(new Set(files).size, 130);
  const turns = new Map<string, number>();
  for (const [turn] of resolved) turns.set(turn, (turns.get(turn) ?? 0) + 1);
  assert.ok(turns.size >= 3, `the indexing resolved 130 folders in ${turns.size} turns`);
  assert.ok(Math.max(...turns.values()) <= 64, `one turn resolved ${Math.max(...turns.values())} folders`);
});

// The receipt scan resumes across continuations, so the step allowance of one request sets how many replies one scan takes.
// An unsettled complete reply starts a new epoch. That epoch reuses the completed scan, or reads the store again from its
// first entry past the age bound. A cancelled request keeps the scan's position. A targeted refresh lists the same parents in
// activity order and a walk lists them in enumeration order. So a request can carry the epoch's parents in another order,
// with a parent named twice, or in another path form.
test('receipt scan replies follow the step allowance, restart after a parent change, settle after the same parents in another listing, and resume after cancellation', async () => {
  const root = tempDir('receipt-worker-allowance-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  // Each read of these launches stops at the catalog lookup, because no catalog lists their sessions.
  for (let index = 0; index < 50; index++) {
    const prefix = index.toString(16).padStart(8, '0');
    const target = fx.write('codex', `${prefix}-9999-aaaa-bbbb-cccccccccccc`);
    fx.launch({ ...fx.parent, sessionId: `${prefix}-5555-6666-7777-888888888888` }, target);
  }
  fx.launch(fx.parent, fx.child, true, true, 36 * 1024);
  fx.launch(fx.child, fx.grandchild, true, true, 36 * 1024);
  const added = fx.write('claude', 'dddddddd-1111-2222-3333-444444444444');
  const step = 'receiptSteps++;';
  const cap = /receiptSteps >= \w+/;
  assert.ok(source.includes(step));
  assert.match(source, cap);
  // The capped scan takes 1,024 steps in each request, so the store takes more than one request.
  const steps = 1024;
  // The worker reads its clock from a file. It starts an hour after the real time, so each store write reads as quiet.
  const clock = path.join(root, 'worker-clock');
  const start = Date.now() + 3_600_000;
  // The frozen clock holds the receipt deadline still, so only the step allowance or the store's end ends a pass. Each
  // step counts in the reply's charges and tells the host, which lets a test cancel a request inside the receipt loop.
  const workerSource = (uncapped: boolean) =>
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now = () => 0;` +
    `Date.now = () => Number(require('node:fs').readFileSync(${JSON.stringify(clock)}, 'utf8'));` +
    "const receiptStepPort = require('node:worker_threads').parentPort;" +
    source
      .replace(cap, `receiptSteps >= ${uncapped ? 'Infinity' : steps}`)
      .replace('if (discoveryYield)', `if (${!uncapped})`)
      .replace(
        step,
        step +
          "charges.receiptStepCount = (charges.receiptStepCount ?? 0) + 1; receiptStepPort.postMessage({ repeatedCoverage: 'receipt-step' });",
      );
  const scan = async (
    uncapped: boolean,
    options: {
      addParent?: boolean;
      relist?: (host: Record<string, any>) => void;
      cancelEverySecond?: boolean;
      cancelFirst?: boolean;
      // Moves the worker clock past the full pass age bound at the first unsettled complete reply.
      ageAfterUnsettled?: boolean;
    } = {},
  ) => {
    fs.writeFileSync(clock, String(start));
    let cancel: AbortController | undefined;
    const worker = new ProgressiveWorker(workerSource(uncapped), undefined, (message) => {
      if (message === 'receipt-step') cancel?.abort();
    });
    const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
    const counters = new PanelPerformanceCounters(0, 'receipt-allowance');
    host.performanceCounters = counters;
    const counts = { answered: 0, entries: 0, steps: 0, unsettled: 0, cancelled: 0, firstOpens: undefined as unknown };
    try {
      for (let request = 1; request <= 200; request++) {
        host.refreshGeneration = request;
        cancel =
          (options.cancelEverySecond && request % 2 === 0) || (options.cancelFirst && request === 1)
            ? new AbortController()
            : undefined;
        if (cancel) counts.cancelled++;
        replies.last = null;
        await host.prepareClaudeChildren(request, (cancel ?? new AbortController()).signal);
        if (request === 1 && options.addParent) host.claudeParents = [...fx.catalog, added];
        if (request === 1) options.relist?.(host);
        const reply = (replies.last as ProgressiveResult | null)?.value;
        if (!reply) {
          assert.ok(cancel?.signal.aborted, 'an uncancelled request posted no reply');
          continue;
        }
        assert.ok(!cancel, 'a cancelled request posted a reply');
        assert.ok(
          reply.kind === 'claude-children' ||
            reply.kind === 'claude-children-progress' ||
            reply.kind === 'claude-children-delta',
          reply.kind,
        );
        counts.answered++;
        counts.firstOpens ??= reply.charges?.receiptScanOpens;
        counts.entries += reply.charges?.receiptEntries ?? 0;
        counts.steps += (reply.charges as { receiptStepCount?: number } | undefined)?.receiptStepCount ?? 0;
        if (reply.kind !== 'claude-children') continue;
        if (reply.membershipSettled) return { ...counts, charges: receiptCharges(counters) };
        counts.unsettled++;
        if (options.ageAfterUnsettled) fs.writeFileSync(clock, String(start + 10 * 60_000 + 1));
      }
      throw new Error('Receipt discovery never settled');
    } finally {
      worker.stop();
    }
  };
  // One request with no step allowance reads the whole store: its steps are S and its entries are one listing.
  // Each reply counts the scans that opened in it, by why the worker's previous scan closed, and each branch that left a
  // complete reply unsettled.
  const receiptCharges = (counters: PanelPerformanceCounters) => {
    const discovery = counters.snapshot().discovery;
    return {
      opens: discovery.receiptScanOpens,
      newWorker: discovery.receiptScanOpensNewWorker,
      afterCompletion: discovery.receiptScanOpensAfterCompletion,
      parentChanges: discovery.unsettledParentChanges,
      otherBranches:
        discovery.unsettledUnfinishedSources! +
        discovery.unsettledDeferredSources! +
        discovery.unsettledUnreadSources! +
        discovery.unsettledChangedSources!,
      aborts: discovery.discoveryAborts,
      // The dispatched windows and the root visits to the first settled reply.
      spendPasses: discovery.dispatchSpendPasses,
      spendVisits: discovery.dispatchSpendVisits,
    };
  };
  const whole = await scan(true);
  assert.equal(whole.answered, 1, JSON.stringify(whole));
  const replies = Math.ceil(whole.steps / steps);
  assert.ok(replies > 1, `one scan of ${whole.steps} steps fits one allowance`);
  const fixed = await scan(false);
  assert.ok(fixed.answered >= replies && fixed.answered <= replies + 2, JSON.stringify({ whole, fixed }));
  assert.equal(fixed.entries, whole.entries);
  assert.equal(fixed.unsettled, 0);
  assert.deepEqual(fixed.charges, {
    opens: 1,
    newWorker: 1,
    afterCompletion: 0,
    parentChanges: 0,
    otherBranches: 0,
    aborts: 0,
    spendPasses: 1,
    spendVisits: 2,
  });
  // The second epoch reuses the completed scan of a quiet store.
  const restarted = await scan(false, { addParent: true });
  assert.equal(restarted.unsettled, 1, JSON.stringify(restarted));
  assert.ok(
    restarted.answered >= replies + 1 && restarted.answered <= replies + 3,
    JSON.stringify({ whole, restarted }),
  );
  assert.equal(restarted.entries, whole.entries);
  assert.deepEqual(restarted.charges, {
    opens: 1,
    newWorker: 1,
    afterCompletion: 0,
    parentChanges: 1,
    otherBranches: 0,
    aborts: 0,
    // Each complete reply reads the two dispatched roots once.
    spendPasses: 2,
    spendVisits: 4,
  });
  // Past the age bound, the second epoch reads the store again from its first entry.
  const aged = await scan(false, { addParent: true, ageAfterUnsettled: true });
  assert.equal(aged.unsettled, 1, JSON.stringify(aged));
  assert.ok(aged.answered >= 2 * replies && aged.answered <= 2 * replies + 3, JSON.stringify({ whole, aged }));
  assert.equal(aged.entries, 2 * whole.entries);
  assert.deepEqual(aged.charges, { ...restarted.charges, opens: 2, afterCompletion: 1 });
  // The targeted listing orders the parents by activity, which here runs against the walk's enumeration order.
  const targeted = (host: Record<string, any>) => {
    const folders = [root];
    Object.assign(host, {
      folders: () => folders,
      repositoryScope: { snapshot: () => ({ ready: true, roots: folders, revision: 'scope' }) },
      publishWindowState() {},
      hasHumanPrompt: () => true,
      activityFor: (session: { file: string }) => fx.catalog.findIndex((row) => row.file === session.file),
      targetedRefreshPaths: [fx.parent.file],
      catalog: { folders: `${root}\0scope`, sessions: fx.catalog },
      walkedCatalog: { scope: JSON.stringify(folders), sessions: fx.catalog, parents: fx.catalog },
    });
    host.allSessions(true);
    assert.deepEqual(
      host.claudeParents.map((row: { file: string }) => row.file),
      fx.catalog.map((row) => row.file).reverse(),
      'the targeted listing kept the walk order',
    );
  };
  // Each path in the other separator, and each absent child transcript flag as false.
  const otherForm = (row: (typeof fx.catalog)[number]) => ({
    ...row,
    file: row.file.includes('\\') ? row.file.replace(/\\/g, '/') : row.file.replace(/\//g, '\\'),
    childTranscript: false,
  });
  for (const [listing, relist] of [
    ['targeted listing', targeted],
    ['repeated parent', (host: Record<string, any>) => (host.claudeParents = [...fx.catalog, fx.catalog[0]])],
    ['path form and absent flag', (host: Record<string, any>) => (host.claudeParents = fx.catalog.map(otherForm))],
  ] as const) {
    const relisted = await scan(false, { relist });
    // A reply inside the epoch carries the new listing, so the comparison runs on it.
    assert.ok(relisted.answered > 1, `${listing}: ${JSON.stringify(relisted)}`);
    assert.equal(relisted.unsettled, 0, `${listing}: ${JSON.stringify(relisted)}`);
    assert.equal(relisted.entries, whole.entries, listing);
    assert.deepEqual(relisted.charges, fixed.charges, listing);
  }
  const cancelled = await scan(false, { cancelEverySecond: true });
  assert.ok(cancelled.answered <= fixed.answered, JSON.stringify({ fixed, cancelled }));
  assert.ok(cancelled.cancelled > 0);
  assert.deepEqual(cancelled.charges, {
    opens: 1,
    newWorker: 1,
    afterCompletion: 0,
    parentChanges: 0,
    otherBranches: 0,
    aborts: cancelled.cancelled,
    spendPasses: 1,
    spendVisits: 2,
  });
  // The request that opened the scan is cancelled at its first receipt step. The scan survives, and the next answered reply
  // counts its open.
  const openCancelled = await scan(false, { cancelFirst: true });
  assert.equal(openCancelled.cancelled, 1);
  assert.equal(openCancelled.firstOpens, 1, 'the first answered reply did not count the open');
  assert.deepEqual(openCancelled.charges, {
    opens: 1,
    newWorker: 1,
    afterCompletion: 0,
    parentChanges: 0,
    otherBranches: 0,
    aborts: 1,
    spendPasses: 1,
    spendVisits: 2,
  });
});

// A new worker admits each finished source from its saved cut. A hard link moves only the change time, so the source is read
// again as a metadata rescan. An append moves its size, so it is read again as a changed source.
test('a new worker counts transcript rescans by cause', async () => {
  const root = tempDir('receipt-worker-rescans-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fx.launch(fx.parent, fx.child, true, true);
  fx.launch(fx.child, fx.grandchild, true, true);
  let saved = new Map<string, unknown>();
  const settle = async () => {
    const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + source);
    const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
    const counters = new PanelPerformanceCounters(0, 'transcript-rescans');
    host.performanceCounters = counters;
    host.claudeChildReferenceEntries = new Map(saved);
    try {
      for (let request = 1; request <= 50; request++) {
        host.refreshGeneration = request;
        await host.prepareClaudeChildren(request, new AbortController().signal);
        const reply = replies.last?.value;
        if (reply?.kind !== 'claude-children' || !reply.membershipSettled) continue;
        saved = new Map(host.claudeChildReferenceEntries);
        const { transcriptRescans, transcriptRescansChanged, transcriptRescansMetadata } =
          counters.snapshot().discovery;
        return { rescans: transcriptRescans, changed: transcriptRescansChanged, metadata: transcriptRescansMetadata };
      }
      throw new Error('Discovery never settled');
    } finally {
      worker.stop();
    }
  };
  const none = { rescans: 0, changed: 0, metadata: 0 };
  assert.deepEqual(await settle(), none);
  assert.deepEqual(await settle(), none, 'a new worker read an unchanged finished source again');
  const link = fx.parent.file + '.link';
  fs.linkSync(fx.parent.file, link);
  fs.unlinkSync(link);
  assert.deepEqual(await settle(), { rescans: 1, changed: 0, metadata: 1 });
  fs.appendFileSync(fx.parent.file, JSON.stringify({ type: 'system', uuid: 'appended' }) + '\n');
  assert.deepEqual(await settle(), { rescans: 1, changed: 1, metadata: 0 });
});

// Each receipt step yields to the worker's other messages, so a window read does not wait for the receipt pass.
test('a window read sent during a receipt pass completes before the pass ends', async () => {
  const root = tempDir('receipt-worker-window-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  // An empty launch directory costs about four receipt steps, so the pass runs all of its 256 steps.
  for (let index = 0; index < 1200; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  const step = 'receiptSteps++;';
  const deadline = /let receiptDeadline = performance\.now\(\) \+ \w+;/;
  assert.ok(source.includes(step));
  assert.match(source, deadline);
  let stepped!: () => void;
  const firstStep = new Promise<void>((resolve) => (stepped = resolve));
  // Only the step allowance ends the pass, and each step tells the host.
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};` +
      "const receiptStepPort = require('node:worker_threads').parentPort;" +
      narrowReceiptBudget(source)
        .replace(deadline, 'let receiptDeadline = Infinity;')
        .replace(step, step + "receiptStepPort.postMessage({ repeatedCoverage: 'receipt-step' });"),
    undefined,
    (message) => {
      if (message === 'receipt-step') stepped();
    },
  );
  const order: string[] = [];
  try {
    const discovery = worker
      .run(
        { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
        1,
        new AbortController().signal,
      )
      .then((result) => {
        order.push('discovery');
        return result;
      });
    await firstStep;
    const { file, sessionId, agent, size, mtimeMs } = fx.parent;
    const session = { file, sessionId, agent, size, mtimeMs };
    const window = await worker.run(
      { kind: 'window', input: { session, folders: [root], children: [], maxTurns: 40, tailBytes: 65536 } },
      2,
      new AbortController().signal,
    );
    order.push('window');
    assert.equal(window?.value.kind, 'window');
    const pass = await discovery;
    assert.deepEqual(order, ['window', 'discovery']);
    assert.equal(pass?.value.kind, 'claude-children-progress');
    assert.equal(pass.value.charges?.receiptPassEnds, 1);
  } finally {
    worker.stop();
  }
});

// The receipt scan runs a batch of steps in each event-loop turn. A frozen clock leaves only the step limit to end the pass.
test('a receipt pass takes one event-loop turn for each batch of steps', async () => {
  const root = tempDir('receipt-worker-turns-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 1200; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  const step = 'receiptSteps++;';
  const turn = 'await receiptScanTurn();';
  assert.ok(source.includes(step) && source.includes(turn));
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;` +
      narrowReceiptBudget(source)
        .replace(step, step + 'charges.receiptStepCount=(charges.receiptStepCount??0)+1;')
        .replace(turn, 'charges.receiptTurnCount=(charges.receiptTurnCount??0)+1;' + turn),
  );
  try {
    const pass = await worker.run(
      { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
      1,
      new AbortController().signal,
    );
    assert.equal(pass?.value.kind, 'claude-children-progress');
    const charges = pass.value.charges as { receiptStepCount?: number; receiptTurnCount?: number };
    assert.equal(charges.receiptStepCount, 256);
    assert.equal(charges.receiptTurnCount, 32);
  } finally {
    worker.stop();
  }
});

// The window request is queued before the step that the worker holds, so the worker takes it at the end of that step's batch.
test('a window read queued during a receipt turn enters the worker within one batch of steps', async () => {
  const root = tempDir('receipt-worker-window-batch-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 1200; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  // The scan holds inside its first batch until the test writes this file, which the test does after it queues the window
  // read. The ceiling only fails a run whose signal never arrives. It never releases the scan.
  const posted = path.join(root, 'window-posted');
  const step = 'receiptSteps++;';
  const prelude = `let noted=0,turns=0,gated=false,baseline=0,enteredAt=0,enteredTurns=0;globalThis.noteReceiptTurn=()=>turns++;const gatePort=require('node:worker_threads').parentPort,gateFs=require('node:fs'),gatePost=gatePort.postMessage.bind(gatePort);
    globalThis.noteReceiptStep=()=>{noted++;if(noted===3&&!gated){gated=true;gatePort.postMessage({repeatedCoverage:'receipt-gate'});const end=performance.now()+30000;while(!gateFs.existsSync(${JSON.stringify(posted)}))if(performance.now()>=end){gatePort.postMessage({repeatedCoverage:'receipt-gate-expired'});throw new Error('the window read was never queued');}baseline=noted;}};
    gatePort.postMessage=function(message){if(message.windowEntered){enteredAt=noted;enteredTurns=turns;gatePost({repeatedCoverage:'window-entered:'+(noted-baseline)});}if(message.result?.value?.kind==='window')gatePost({repeatedCoverage:'window-answered:'+(noted-enteredAt)+':'+(turns-enteredTurns)});return gatePost(message);};`;
  let reachedGate!: () => void;
  const gate = new Promise<void>((resolve) => (reachedGate = resolve));
  let expireGate!: (error: Error) => void;
  const gateExpired = new Promise<never>((_resolve, reject) => (expireGate = reject));
  gateExpired.catch(() => {});
  let entered: number | undefined;
  let answered: number[] | undefined;
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};` +
      prelude +
      narrowReceiptBudget(source)
        .replace(/let receiptDeadline = performance\.now\(\) \+ \w+;/, 'let receiptDeadline = Infinity;')
        .replace(step, step + 'noteReceiptStep();')
        .replace('await receiptScanTurn();', 'noteReceiptTurn();await receiptScanTurn();'),
    undefined,
    (message) => {
      if (message === 'receipt-gate') reachedGate();
      else if (message === 'receipt-gate-expired') expireGate(new Error('the window read was never queued'));
      else if (message.startsWith('window-entered:')) entered = Number(message.slice('window-entered:'.length));
      else if (message.startsWith('window-answered:')) answered = message.split(':').slice(1).map(Number);
    },
  );
  try {
    const discovery = worker.run(
      { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
      1,
      new AbortController().signal,
    );
    await gate;
    const { file, sessionId, agent, size, mtimeMs } = fx.parent;
    const window = worker.run(
      {
        kind: 'window',
        input: {
          session: { file, sessionId, agent, size, mtimeMs },
          folders: [root],
          children: [],
          maxTurns: 40,
          tailBytes: 65536,
        },
      },
      2,
      new AbortController().signal,
    );
    fs.writeFileSync(posted, '');
    assert.equal((await Promise.race([window, gateExpired]))?.value.kind, 'window');
    assert.ok(entered !== undefined && entered <= 8, `the window read entered after ${entered} more receipt steps`);
    // While the read runs, the scan runs one step in each event-loop turn.
    assert.ok(answered, 'the window answer was not reported');
    assert.ok(answered[0] <= answered[1] + 1, `${answered[0]} steps ran in ${answered[1]} turns during the read`);
    await Promise.race([discovery, gateExpired]);
  } finally {
    worker.stop();
  }
});

test('the receipt counters record launches read, launches rejected at the requester, and scan turns', async () => {
  const root = tempDir('receipt-worker-counters-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  fx.launch(fx.parent, fx.child);
  fx.launch(fx.grandchild, fx.child);
  const catalog = [fx.parent, fx.child];
  const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + source);
  try {
    let launchesRead = 0;
    let launchesRejected = 0;
    let turns = 0;
    let complete = false;
    for (let pass = 0; pass < 50 && !complete; pass++) {
      const result = await worker.run(
        { kind: 'claude-children', parents: catalog, catalog, repositoryRoots: [root] },
        pass + 1,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
      const charges = result.value.charges;
      launchesRead += charges?.receiptLaunchesRead ?? 0;
      launchesRejected += charges?.receiptLaunchesRejectedAtRequester ?? 0;
      turns += charges?.receiptScanTurns ?? 0;
      complete = result.value.kind === 'claude-children';
    }
    assert.ok(complete, 'receipt discovery never completed');
    assert.equal(launchesRead, 1);
    assert.equal(launchesRejected, 1);
    assert.ok(turns >= 1, `${turns} scan turns`);
  } finally {
    worker.stop();
  }
});

test.each([
  [3, 1],
  [8, 1],
  [9, 2],
])('a receipt pass of %i steps counts %i scan turns', async (steps, turns) => {
  const root = tempDir('receipt-worker-partial-turn-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 20; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  const budget = 'receiptSteps >= RECEIPT_STEPS';
  assert.ok(source.includes(budget));
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;` +
      source.replace(budget, `receiptSteps >= ${steps}`).replace('if (discoveryYield)', 'if (true)'),
  );
  try {
    const pass = await worker.run(
      { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
      1,
      new AbortController().signal,
    );
    assert.equal(pass?.value.kind, 'claude-children-progress');
    assert.equal(pass.value.charges?.receiptScanTurns, turns);
  } finally {
    worker.stop();
  }
});

test('the launch and turn counts of a cancelled request reach the next reply', async () => {
  const root = tempDir('receipt-worker-cancelled-counts-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  fx.launch(fx.parent, fx.child);
  fx.launch(fx.grandchild, fx.child);
  const catalog = [fx.parent, fx.child];
  const turn = 'await receiptScanTurn();';
  assert.ok(source.includes(turn));
  const cancel = new AbortController();
  // The first request stops at the first turn after it counts a launch, until its cancel message arrives.
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};let heldOnce=false;const holdPort=require('node:worker_threads').parentPort;` +
      source.replace(
        turn,
        `${turn}if(!heldOnce&&charges.receiptLaunchesRead+charges.receiptLaunchesRejectedAtRequester>0){heldOnce=true;holdPort.postMessage({repeatedCoverage:'launch-counted'});while(!signal.aborted)${turn}}`,
      ),
    undefined,
    (message) => {
      if (message === 'launch-counted') cancel.abort();
    },
  );
  const { host, replies } = await receiptDiscoveryHost(worker, [root], catalog);
  const counters = new PanelPerformanceCounters(0, 'receipt-cancelled-counts');
  host.performanceCounters = counters;
  try {
    let complete = false;
    for (let request = 1; request <= 50 && !complete; request++) {
      host.refreshGeneration = request;
      replies.last = null;
      await host.prepareClaudeChildren(request, (request === 1 ? cancel : new AbortController()).signal);
      const reply = (replies.last as ProgressiveResult | null)?.value;
      if (request === 1) assert.equal(reply, undefined, 'the cancelled request posted a reply');
      complete = reply?.kind === 'claude-children';
    }
    assert.ok(complete, 'receipt discovery never completed');
    const { discovery } = counters.snapshot();
    assert.equal(discovery.receiptLaunchesRead, 1);
    assert.equal(discovery.receiptLaunchesRejectedAtRequester, 1);
    assert.ok((discovery.receiptScanTurns ?? 0) >= 2, `${discovery.receiptScanTurns} scan turns`);
  } finally {
    worker.stop();
  }
});

// The folder change cancels workspace A's request and leaves the worker running, and workspace B's request continues the
// scan. The worker reports each count it adds after the hold, so B's record must equal B's own work.
test('a workspace folder change keeps the held receipt counts of the old folders out of the new record', async () => {
  const rootA = tempDir('receipt-worker-scope-a-');
  const fx = receiptDispatchFixture(rootA, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  fx.launch(fx.parent, fx.child);
  fx.launch(fx.grandchild, fx.child);
  for (let index = 0; index < 40; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  const rootB = tempDir('receipt-worker-scope-b-');
  const catalogB = [receiptDispatchFixture(rootB, 'claude', 'codex').parent];
  const turn = 'await receiptScanTurn();';
  const hold = /holdReceiptWork\(charges[^)]*\);/;
  assert.ok(source.includes(turn) && hold.test(source));
  const noted = (code: string, counter: string, message: string) => {
    const site = `charges.${counter}++`;
    assert.equal(code.split(site).length - 1, 1, `${site} did not match`);
    return code.replace(site, `(holdPort.postMessage({repeatedCoverage:'${message}'}),${site})`);
  };
  const own = { read: 0, rejected: 0, turns: 0 };
  let afterHold = false;
  let reachedHold!: () => void;
  const holding = new Promise<void>((resolve) => (reachedHold = resolve));
  let recordHeld!: (counts: number[]) => void;
  const heldCounts = new Promise<number[]>((resolve) => (recordHeld = resolve));
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};let heldOnce=false;const holdPort=require('node:worker_threads').parentPort;` +
      launchesFirst(fx.receipts.root) +
      noted(
        noted(noted(source, 'receiptLaunchesRead', 'read'), 'receiptLaunchesRejectedAtRequester', 'rejected'),
        'receiptScanTurns',
        'turns',
      )
        .replace(
          turn,
          `${turn}if(!heldOnce&&charges.receiptScanTurns>=3&&charges.receiptLaunchesRead+charges.receiptLaunchesRejectedAtRequester>0){heldOnce=true;holdPort.postMessage({repeatedCoverage:'launch-counted'});while(!signal.aborted)${turn}}`,
        )
        .replace(
          hold,
          (call) =>
            `holdPort.postMessage({repeatedCoverage:'held:'+charges.receiptLaunchesRead+':'+charges.receiptLaunchesRejectedAtRequester+':'+charges.receiptScanTurns});${call}`,
        ),
    undefined,
    (message) => {
      if (message === 'launch-counted') reachedHold();
      else if (message.startsWith('held:')) {
        afterHold = true;
        recordHeld(message.slice('held:'.length).split(':').map(Number));
      } else if (afterHold && message in own) own[message as keyof typeof own]++;
    },
  );
  const { host, replies } = await receiptDiscoveryHost(worker, [rootA], [fx.parent, fx.child]);
  const cancel = new AbortController();
  Object.assign(host, {
    refreshController: cancel,
    windowStateHandler() {},
    repositoryScope: { snapshot: () => ({ ready: true, roots: [rootB] }) },
    hosts: [],
    cancelProjectSpendHydration() {},
    publishWindowState() {},
    refreshFrom() {},
    post: async () => {},
    usagePayload: () => ({}),
    folders: () => [],
  });
  host.loadingLine.release = () => {};
  try {
    host.refreshGeneration = 1;
    const cancelled = host.prepareClaudeChildren(1, cancel.signal);
    await holding;
    host.workspaceFoldersChanged();
    assert.equal(cancel.signal.aborted, true, 'the folder change left the discovery request running');
    await cancelled;
    const [heldRead, heldRejected, heldTurns] = await heldCounts;
    assert.ok(
      heldRead + heldRejected >= 1 && heldTurns >= 3,
      `workspace A held ${heldRead}, ${heldRejected}, ${heldTurns}`,
    );
    Object.assign(host, { claudeParents: catalogB, catalog: { sessions: catalogB }, authoritativeCatalog: catalogB });
    const counters = new PanelPerformanceCounters(0, 'receipt-workspace-change');
    host.performanceCounters = counters;
    replies.last = null;
    await host.prepareClaudeChildren(host.refreshGeneration, new AbortController().signal);
    assert.ok(replies.last, 'workspace B received no reply');
    const { discovery } = counters.snapshot();
    assert.equal(
      discovery.publications + discovery.partialPublications + discovery.continuations,
      1,
      'the record holds no reply of workspace B',
    );
    const read = discovery.receiptLaunchesRead ?? 0;
    const rejected = discovery.receiptLaunchesRejectedAtRequester ?? 0;
    const turns = discovery.receiptScanTurns ?? 0;
    const newWorkerOpens = discovery.receiptScanOpensNewWorker ?? 0;
    assert.ok(
      read === own.read && rejected === own.rejected && turns === own.turns && newWorkerOpens === 0,
      `workspace A held ${heldRead} read, ${heldRejected} rejected, ${heldTurns} turns. Workspace B did ${own.read} read, ${own.rejected} rejected, ${own.turns} turns and recorded ${read} read, ${rejected} rejected, ${turns} turns, ${newWorkerOpens} new-worker opens`,
    );
  } finally {
    worker.stop();
  }
});

test('a waiting discovery request receives a reply when the receipt slice deadline expires inside a batch', async () => {
  const root = tempDir('receipt-worker-deadline-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 1200; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  const step = 'receiptSteps++;';
  assert.ok(source.includes(step));
  // Each step moves the clock past half of the slice budget, so the deadline falls after the second step of the first batch.
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};let receiptClock=0;performance.now=()=>receiptClock;` +
      source
        .replace(step, step + 'receiptClock+=1000;charges.receiptStepCount=(charges.receiptStepCount??0)+1;')
        .replace('if (discoveryYield)', 'if (true)'),
  );
  try {
    const pass = await worker.run(
      { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
      1,
      new AbortController().signal,
    );
    assert.equal(pass?.value.kind, 'claude-children-progress');
    assert.equal(pass.value.charges?.receiptPassEnds, 1);
    assert.equal((pass.value.charges as { receiptStepCount?: number }).receiptStepCount, 2);
  } finally {
    worker.stop();
  }
});

// A receipt slice changes no reference entry, so each receipt reply after the first whole reply is a delta without rows. A
// host whose checkpoint is behind the worker, or whose sequence differs from the worker's last reply, gets a whole reply.
test('receipt replies after a whole reply are deltas until the host checkpoint differs from the last reply', async () => {
  const root = tempDir('receipt-worker-delta-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 900; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  fx.launch(fx.parent, fx.child, true, true, 36 * 1024);
  fx.launch(fx.child, fx.grandchild, true, true, 36 * 1024);
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + narrowReceiptBudget(source),
  );
  const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
  const kinds: string[] = [];
  const receiptReplies = () => kinds.filter((kind) => kind !== 'claude-children').length;
  let behind: number | undefined;
  let ahead: number | undefined;
  try {
    for (let request = 1; request <= 100; request++) {
      host.refreshGeneration = request;
      assert.equal(await host.prepareClaudeChildren(request, new AbortController().signal), true);
      const reply = replies.last?.value;
      assert.ok(reply);
      kinds.push(reply.kind);
      if (reply.kind === 'claude-children-delta') {
        assert.deepEqual(reply.referenceEntries, []);
        assert.deepEqual(reply.completed, []);
        assert.equal(reply.charges.receiptPassEnds, 1);
        assert.equal(host.discoveryCheckpoint.sequence, reply.sequence);
      }
      if (reply.kind === 'claude-children' && !host.dispatchDiscoveryPending) break;
      // The host drops back one sequence, as when it refused the last reply, and later moves one ahead.
      if (receiptReplies() === 3) {
        behind = kinds.length;
        host.discoveryCheckpoint.sequence--;
      } else if (receiptReplies() === 5) {
        ahead = kinds.length;
        host.discoveryCheckpoint.sequence++;
      }
    }
    assert.ok(ahead !== undefined && kinds.length > ahead + 2, JSON.stringify(kinds));
    assert.equal(kinds[0], 'claude-children-progress', JSON.stringify(kinds));
    assert.equal(kinds[behind!], 'claude-children-progress', JSON.stringify(kinds));
    assert.equal(kinds[ahead], 'claude-children-progress', JSON.stringify(kinds));
    const deltas = kinds.flatMap((kind, index) => (kind === 'claude-children-delta' ? [index] : []));
    assert.deepEqual(
      deltas,
      kinds.flatMap((kind, index) =>
        kind !== 'claude-children' && index !== 0 && index !== behind && index !== ahead ? [index] : [],
      ),
      JSON.stringify(kinds),
    );
    const complete = replies.last!.value;
    assert.equal(complete.kind, 'claude-children');
    if (complete.kind !== 'claude-children') return;
    const parents = sessionParentIndex(complete.references);
    assert.equal(parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(parents.get(fx.grandchild.sessionId)?.parent, fx.child.sessionId);
  } finally {
    worker.stop();
  }
});

// A Codex parent that finds no request bytes above the reserve is read in no quantum, so its request sends no progress reply.
// The final check still marks the changed parent unfinished, and the receipt delta carries that row to the host.
test('a receipt delta carries the row of a Codex parent that the final check marked unfinished', async () => {
  const root = tempDir('receipt-worker-delta-rows-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 900; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  fx.launch(fx.parent, fx.child, true, true);
  const codex = normalizeFsPath(fx.child.file);
  const environment = `process.env.ARC_HOME=${JSON.stringify(fx.home)};`;
  // A first worker settles discovery, and the host keeps its rows.
  let saved = new Map<string, any>();
  {
    const worker = new ProgressiveWorker(environment + source);
    const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
    try {
      for (let request = 1; request <= 50 && !saved.size; request++) {
        host.refreshGeneration = request;
        await host.prepareClaudeChildren(request, new AbortController().signal);
        const reply = replies.last?.value;
        if (reply?.kind === 'claude-children' && reply.membershipSettled)
          saved = new Map(host.claudeChildReferenceEntries);
      }
    } finally {
      worker.stop();
    }
  }
  assert.equal(saved.get(codex)?.complete, true, 'discovery never settled the Codex parent');
  fs.appendFileSync(
    fx.child.file,
    JSON.stringify({ type: 'event_msg', timestamp: '2026-01-01T00:00:04Z', payload: { type: 'agent_message' } }) + '\n',
  );
  // A new worker admits the saved rows. Every request leaves the changed Codex parent no bytes above the reserve.
  const worker = new ProgressiveWorker(environment + narrowReceiptBudget(source));
  const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
  host.claudeChildReferenceEntries = new Map(saved);
  const run = worker.run.bind(worker);
  worker.run = (request, ...rest) =>
    run(request.kind === 'claude-children' ? { ...request, discoveryBytes: 16 * 1024 } : request, ...rest);
  const kinds: string[] = [];
  try {
    for (let request = 1; request <= 4; request++) {
      host.refreshGeneration = request;
      assert.equal(await host.prepareClaudeChildren(request, new AbortController().signal), true);
      const reply = replies.last?.value;
      assert.ok(reply);
      kinds.push(reply.kind);
      if (reply.kind !== 'claude-children-delta') continue;
      assert.equal(reply.charges.receiptPassEnds, 1);
      assert.equal(reply.charges.quanta, 0);
      assert.deepEqual(
        reply.referenceEntries.map(([file]) => file),
        [codex],
      );
      const [[, row]] = reply.referenceEntries;
      assert.equal(row.complete, false);
      assert.equal(row.relationshipComplete, false);
      assert.deepEqual(reply.completed, []);
      assert.deepEqual(host.claudeChildReferenceEntries.get(codex), row);
      assert.equal(host.discoveryCheckpoint.completed.includes(codex), false);
    }
    assert.deepEqual(kinds, [
      'claude-children-progress',
      'claude-children-delta',
      'claude-children-delta',
      'claude-children-delta',
    ]);
  } finally {
    worker.stop();
  }
});

// A worker thread keeps the reference entries that it receives and writes, so the host's entries go to a thread only until
// it answers a request that carries them. The worker reports each discovery request as it receives it. A run that clears the host's
// record of the answering thread sends every entry with every request, and its replies and published rows are the same.
test('a live worker thread receives the reference entries once, and a new thread receives every entry', async () => {
  const root = tempDir('receipt-worker-seed-once-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 900; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  fx.launch(fx.parent, fx.child, true, true);
  const environment = `process.env.ARC_HOME=${JSON.stringify(fx.home)};`;
  let saved = new Map<string, any>();
  {
    const worker = new ProgressiveWorker(environment + source);
    const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
    try {
      for (let request = 1; request <= 50 && !saved.size; request++) {
        host.refreshGeneration = request;
        await host.prepareClaudeChildren(request, new AbortController().signal);
        const reply = replies.last?.value;
        if (reply?.kind === 'claude-children' && reply.membershipSettled)
          saved = new Map(host.claudeChildReferenceEntries);
      }
    } finally {
      worker.stop();
    }
  }
  assert.ok(saved.size > 1, 'discovery never settled');
  fs.appendFileSync(
    fx.child.file,
    JSON.stringify({ type: 'event_msg', timestamp: '2026-01-01T00:00:04Z', payload: { type: 'agent_message' } }) + '\n',
  );
  const received =
    "const seedPort=require('node:worker_threads');seedPort.parentPort.on('message',(message)=>{if(message.request?.kind==='claude-children')" +
    "seedPort.parentPort.postMessage({repeatedCoverage:'request:'+JSON.stringify({thread:seedPort.threadId,entries:message.request.referenceEntries?.length??null,bytes:Buffer.byteLength(JSON.stringify(message.request)),checkpoint:!!message.request.discovery,spendSources:'spendSources' in (message.request.discovery??{}),catalog:'catalog' in message.request})});});";
  // The host's checkpoint holds spend sources, and the host keeps them.
  const spendSources = {
    claude: [{ file: fx.parent.file, sessionId: fx.parent.sessionId, primary: true }],
    codex: [],
    children: [],
  };
  const settle = (key: string, value: unknown) =>
    ['charges', 'epoch', 'observedAt', 'workerMemory'].includes(key) ? undefined : value;
  const drive = async (resend: boolean) => {
    const requests: Array<{
      thread: number;
      entries: number | null;
      bytes: number;
      checkpoint: boolean;
      spendSources: boolean;
      catalog: boolean;
    }> = [];
    const worker = new ProgressiveWorker(environment + received + narrowReceiptBudget(source), undefined, (message) => {
      if (message.startsWith('request:')) requests.push(JSON.parse(message.slice('request:'.length)));
    });
    const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
    host.claudeChildReferenceEntries = new Map(saved);
    host.enumeratedSpendSources = spendSources;
    const run = worker.run.bind(worker);
    worker.run = (request, ...rest) =>
      run(request.kind === 'claude-children' ? { ...request, discoveryBytes: 16 * 1024 } : request, ...rest);
    const outcomes: string[] = [];
    const hostEntries: number[] = [];
    try {
      for (let request = 1; request <= 5; request++) {
        // The fifth request goes to a new worker thread.
        if (request === 5) worker.stop();
        if (resend) Object.assign(worker, { referenceSeedThread: null });
        host.refreshGeneration = request;
        hostEntries.push(host.claudeChildReferenceEntries.size);
        assert.equal(await host.prepareClaudeChildren(request, new AbortController().signal), true);
        outcomes.push(
          JSON.stringify(
            {
              reply: replies.last?.value,
              rows: host.catalog.sessions,
              entries: [...host.claudeChildReferenceEntries],
              references: host.claudeChildReferences,
            },
            settle,
          ),
        );
        if (host.discoveryCheckpoint) assert.equal(host.discoveryCheckpoint.spendSources, spendSources);
      }
    } finally {
      worker.stop();
    }
    return { requests, outcomes, hostEntries };
  };
  const once = await drive(false);
  const full = await drive(true);
  assert.equal(once.requests.length, 5);
  assert.equal(full.requests.length, 5);
  const [first, ...later] = once.requests;
  assert.equal(first.entries, once.hostEntries[0], 'the first request to a thread lacked an entry');
  for (const request of later.slice(0, 3)) {
    assert.equal(request.thread, first.thread);
    assert.equal(request.entries, null, 'a request to a live thread carried reference entries');
  }
  assert.notEqual(later[3].thread, first.thread);
  assert.equal(later[3].entries, once.hostEntries[4], 'a new worker thread lacked an entry');
  assert.deepEqual(
    full.requests.map((request) => request.entries),
    full.hostEntries,
  );
  assert.deepEqual(once.outcomes, full.outcomes, 'the replies or rows differ from those of a full resend');
  const requests = [...once.requests, ...full.requests];
  assert.ok(requests.some((request) => request.checkpoint));
  assert.deepEqual(
    requests.filter((request) => request.spendSources || request.catalog),
    [],
    'a request carried the spend sources or a second copy of the parents',
  );
});

// Parent P launches child C in a temporary root, and the host lists P as its only parent. A request reads at most 64 KiB, so
// a large transcript keeps the pass open over several requests. `prefix` runs in the worker before its source, and
// `coverage` hears the worker's coverage messages.
async function missingParentFixture(prefix = (_root: string) => '', coverage?: (message: string) => void) {
  const root = tempDir('discovery-returned-parent-');
  const parentFile = path.join(root, 'parent.jsonl');
  const subagents = path.join(root, 'parent', 'subagents');
  fs.mkdirSync(subagents, { recursive: true });
  const filler = (bytes: number) => (bytes ? JSON.stringify({ type: 'ignored', text: 'x'.repeat(bytes) }) + '\n' : '');
  const launch = (agentId: string) =>
    [
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: `launch-${agentId}` }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: `launch-${agentId}` }] },
        toolUseResult: { agentId },
      },
    ]
      .map((row) => JSON.stringify(row) + '\n')
      .join('');
  const parentText = (...agentIds: string[]) =>
    JSON.stringify({ type: 'user', cwd: root }) + '\n' + agentIds.map(launch).join('');
  const childFile = (agentId: string) => path.join(subagents, `agent-${agentId}.jsonl`);
  const writeChild = (agentId: string, bytes = 0) =>
    fs.writeFileSync(childFile(agentId), JSON.stringify({ type: 'user', cwd: root }) + '\n' + filler(bytes));
  const session = (file: string, sessionId: string) => ({
    file,
    sessionId,
    agent: 'claude' as const,
    cwd: root,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  fs.writeFileSync(parentFile, parentText('child'));
  writeChild('child');
  const worker = new ProgressiveWorker('performance.now=()=>0;' + prefix(root) + source, undefined, coverage);
  const { host, replies } = await receiptDiscoveryHost(worker, [root], [session(parentFile, 'parent')]);
  const run = worker.run.bind(worker);
  worker.run = (request, ...rest) =>
    run(request.kind === 'claude-children' ? { ...request, discoveryBytes: 64 * 1024 } : request, ...rest);
  let generation = 0;
  const request = (signal = new AbortController().signal) => {
    host.refreshGeneration = ++generation;
    return host.prepareClaudeChildren(generation, signal);
  };
  const discover = async (until: () => boolean) => {
    for (let index = 0; index < 40; index++) {
      await request();
      if (until()) return;
    }
    assert.fail('discovery never settled');
  };
  const settled = () => replies.last?.value.kind === 'claude-children' && replies.last.value.membershipSettled === true;
  const children = () =>
    (host.catalog.sessions as Array<{ file: string; parentSessionId?: string }>)
      .filter((row) => row.parentSessionId === 'parent')
      .map((row) => path.basename(row.file))
      .sort();
  // Two epochs read P, so the host holds the row of P at a sequence above 1.
  const settleTwice = async () => {
    await discover(settled);
    assert.deepEqual(children(), ['agent-child.jsonl']);
    fs.appendFileSync(parentFile, filler(100));
    host.claudeParents = [session(parentFile, 'parent')];
    await discover(settled);
    assert.ok(host.claudeChildReferenceEntries.get(normalizeFsPath(parentFile)).sequence > 1);
  };
  return {
    root,
    parentFile,
    key: normalizeFsPath(parentFile),
    worker,
    host,
    replies,
    filler,
    launch,
    parentText,
    childFile,
    writeChild,
    session,
    request,
    discover,
    settled,
    children,
    settleTwice,
  };
}

// P goes missing in a later epoch that adds parent Q. The worker marks P complete and drops its row, and the host keeps
// that row. P returns and launches child D instead. Between requests, a large Q keeps the pass open while P returns. Inside
// one request, P returns while the request reads a small Q.
test.each(['returns between requests', 'returns inside one request', 'stays missing'] as const)(
  'a missing parent that %s publishes its children only while its file exists',
  async (change) => {
    // The worker puts P back when it posts the first delta that marks P complete.
    const restore = (root: string) => {
      const parentFile = path.join(root, 'parent.jsonl');
      const key = normalizeFsPath(parentFile);
      const backup = path.join(root, 'parent.backup');
      const armed = path.join(root, 'restore-armed');
      return (
        `const restoreFs=require('node:fs'),restorePort=require('node:worker_threads').parentPort,restorePost=restorePort.postMessage;` +
        `restorePort.postMessage=function(message){const value=message&&message.result&&message.result.value;` +
        `if(value&&value.kind==='claude-children-delta'&&value.completed.some(([file,done])=>file===${JSON.stringify(key)}&&done)&&restoreFs.existsSync(${JSON.stringify(armed)})){` +
        `restoreFs.copyFileSync(${JSON.stringify(backup)},${JSON.stringify(parentFile)});restoreFs.unlinkSync(${JSON.stringify(armed)});}` +
        `return restorePost.call(this,message);};`
      );
    };
    const fx = await missingParentFixture(restore);
    const { root, parentFile, key, host, replies } = fx;
    const armed = path.join(root, 'restore-armed');
    try {
      await fx.settleTwice();
      fx.writeChild('other');
      fs.writeFileSync(path.join(root, 'parent.backup'), fx.parentText('other'));
      const waitingFile = path.join(root, 'waiting.jsonl');
      fs.writeFileSync(waitingFile, fx.filler(change === 'returns inside one request' ? 1000 : 300000));
      host.claudeParents = [fx.session(parentFile, 'parent'), fx.session(waitingFile, 'waiting')];
      fs.unlinkSync(parentFile);
      if (change === 'returns inside one request') fs.writeFileSync(armed, '');
      else {
        await fx.discover(() => true);
        // The worker dropped the row of P and marked P complete, and the host kept the row.
        assert.equal(replies.last?.value.kind, 'claude-children-progress');
        assert.ok(host.discoveryCheckpoint.completed.includes(key));
        assert.ok(host.claudeChildReferenceEntries.has(key));
        if (change === 'returns between requests') fs.copyFileSync(path.join(root, 'parent.backup'), parentFile);
      }
      await fx.discover(fx.settled);
      assert.equal(fs.existsSync(armed), false, 'the worker never put the parent back');
      assert.deepEqual(fx.children(), change === 'stays missing' ? [] : ['agent-other.jsonl']);
    } finally {
      fx.worker.stop();
    }
  },
);

// Under other roots, a request drops the rows of P and its child. The host returns to the first roots before it accepts
// that reply, so it keeps the rows. The worker then reads P again, and P launches a second child.
test('a scope that changes and changes back before the host accepts a reply completes discovery and publishes', async () => {
  const fx = await missingParentFixture();
  const { root, parentFile, worker, host } = fx;
  try {
    await fx.settleTwice();
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    host.repositoryScopeRoots = [other];
    host.claudeParents = [];
    const run = worker.run;
    worker.run = async (...args) => {
      const result = await run(...args);
      host.repositoryScopeRoots = [root];
      host.claudeParents = [fx.session(parentFile, 'parent')];
      return result;
    };
    assert.equal(await fx.request(), false, 'the host accepted the reply under the other roots');
    worker.run = run;
    assert.ok(host.claudeChildReferenceEntries.get(fx.key).sequence > 1);
    fs.appendFileSync(parentFile, fx.launch('other'));
    fx.writeChild('other');
    host.claudeParents = [fx.session(parentFile, 'parent')];
    await fx.discover(fx.settled);
    assert.deepEqual(fx.children(), ['agent-child.jsonl', 'agent-other.jsonl']);
  } finally {
    worker.stop();
  }
});

// A new worker thread marks P missing, and the host cancels the request before any reply arrives. The next request carries
// the reference entries again, and P stays missing.
test('a parent that a cancelled request marked missing publishes no child after the entries arrive again', async () => {
  let cancel = new AbortController();
  const hook = (root: string) => {
    const key = normalizeFsPath(path.join(root, 'parent.jsonl'));
    const armed = path.join(root, 'cancel-armed');
    return (
      `const cancelFs=require('node:fs'),cancelPort=require('node:worker_threads').parentPort,cancelPost=cancelPort.postMessage;` +
      `cancelPort.postMessage=function(message){const value=message&&message.result&&message.result.value;` +
      `if(value&&value.kind==='claude-children-delta'&&value.completed.some(([file,done])=>file===${JSON.stringify(key)}&&done)&&cancelFs.existsSync(${JSON.stringify(armed)})){` +
      `cancelFs.unlinkSync(${JSON.stringify(armed)});cancelPost.call(this,{repeatedCoverage:'missing-cancel'});}` +
      `return cancelPost.call(this,message);};`
    );
  };
  const fx = await missingParentFixture(hook, (message) => {
    if (message === 'missing-cancel') cancel.abort();
  });
  const { root, parentFile, worker, host } = fx;
  const armed = path.join(root, 'cancel-armed');
  try {
    await fx.discover(fx.settled);
    assert.deepEqual(fx.children(), ['agent-child.jsonl']);
    // The next request goes to a new worker thread.
    worker.stop();
    const waitingFile = path.join(root, 'waiting.jsonl');
    fs.writeFileSync(waitingFile, fx.filler(300000));
    host.claudeParents = [fx.session(parentFile, 'parent'), fx.session(waitingFile, 'waiting')];
    fs.unlinkSync(parentFile);
    fs.writeFileSync(armed, '');
    cancel = new AbortController();
    assert.equal(await fx.request(cancel.signal), false);
    assert.equal(fs.existsSync(armed), false, 'the worker never marked the parent missing');
    await fx.discover(fx.settled);
    assert.deepEqual(fx.children(), []);
  } finally {
    worker.stop();
  }
});

// P launches child C, whose scan stays unfinished. Parent R goes missing and C goes missing in the same epoch. R returns and
// ends a request with a progress reply. C returns before the request that reads R again.
test('a child source that returns after a missing parent returned publishes in the same epoch', async () => {
  const fx = await missingParentFixture();
  const { root, parentFile, worker, host } = fx;
  try {
    await fx.discover(fx.settled);
    const otherFile = path.join(root, 'other.jsonl');
    fs.writeFileSync(otherFile, JSON.stringify({ type: 'user', cwd: root }) + '\n');
    host.claudeParents = [fx.session(parentFile, 'parent'), fx.session(otherFile, 'other')];
    await fx.discover(fx.settled);
    const childFile = fx.childFile('child');
    const childKey = normalizeFsPath(childFile);
    const otherKey = normalizeFsPath(otherFile);
    const otherBackup = path.join(root, 'other.backup');
    const childBackup = path.join(root, 'child.backup');
    fs.appendFileSync(childFile, fx.filler(300000));
    fs.copyFileSync(childFile, childBackup);
    fs.appendFileSync(otherFile, fx.filler(100));
    fs.copyFileSync(otherFile, otherBackup);
    fs.unlinkSync(otherFile);
    const completed = () => (host.discoveryCheckpoint?.completed ?? []) as string[];
    await fx.discover(() => completed().includes(otherKey));
    assert.equal(completed().includes(childKey), false, 'the child scan finished before R went missing');
    fs.copyFileSync(otherBackup, otherFile);
    fs.unlinkSync(childFile);
    await fx.discover(() => completed().includes(childKey));
    fs.copyFileSync(childBackup, childFile);
    await fx.discover(fx.settled);
    assert.deepEqual(fx.children(), ['agent-child.jsonl']);
  } finally {
    worker.stop();
  }
});

// A receipt delta omits each row that matches the worker's last reply, so the host must hold every row of that reply while
// its checkpoint carries the reply's sequence. Each host write that drops rows also replaces or clears the checkpoint.
test('every host write that drops reference rows also replaces or clears the discovery checkpoint', () => {
  const host = fs.readFileSync(path.join(__dirname, 'panelhost.ts'), 'utf8');
  const writers = [
    ...host.matchAll(/this\.claudeChildReferenceEntries(?:\s*=(?!=)[^;]*|\.(?:set|delete|clear)\([^)]*\))/g),
  ].map(([writer]) => writer.replace(/\s+/g, ' '));
  assert.deepEqual(
    writers,
    [
      'this.claudeChildReferenceEntries = cached.claudeChildReferences',
      'this.claudeChildReferenceEntries = new Map()',
      'this.claudeChildReferenceEntries = acknowledged',
      'this.claudeChildReferenceEntries.delete(file)',
      'this.claudeChildReferenceEntries = entries',
    ],
    'a new write of the host reference rows must keep the rows and the discovery checkpoint together',
  );
  // The derived cache sets the rows and the checkpoint together.
  sourceMatch(
    host,
    /this\.claudeChildReferenceEntries = cached\.claudeChildReferences;\s*this\.discoveryCheckpoint = cached\.discovery;/,
  );
  // A workspace change clears the checkpoint with the rows, and cancels the request in flight.
  const folders = declarationSource(host, 'workspaceFoldersChanged');
  sourceMatch(
    folders,
    /this\.discoveryCheckpoint = undefined;[^]*this\.claudeChildReferenceEntries = new Map\(\);[^]*this\.abandonCatalogRefresh\(\);/,
  );
  // An accepted reply starts empty rows only under a new scope, and its checkpoint replaces the held one. A complete reply
  // removes rows and clears the checkpoint.
  const discovery = declarationSource(host, 'prepareClaudeChildren');
  sourceMatch(
    discovery,
    /const acknowledged = sameScope \? this\.claudeChildReferenceEntries : new Map<string, ClaudeChildReferenceCacheEntry>\(\);/,
  );
  sourceMatch(discovery, /this\.discoveryCheckpoint = progress\.kind !== 'claude-children' \? checkpoint : undefined;/);
  sourceMatch(
    discovery,
    /this\.claudeChildReferences = progress\.references;[^]*if \(!currentFiles\.has\(file\)\) this\.claudeChildReferenceEntries\.delete\(file\);/,
  );
  // Saved spend facts rewrite rows that the host holds and add or drop none.
  sourceMatch(
    declarationSource(host, 'refineDispatchedSpend'),
    /const entries = new Map\(this\.claudeChildReferenceEntries\);[^]*const row = entries\.get\(file\);\s*if \(!row\) continue;/,
  );
});

// A panel host whose discovery requests reach the worker, with the last worker reply kept for the test.
async function receiptDiscoveryHost(
  worker: ProgressiveWorker,
  roots: string[],
  catalog: import('./transcript').SessionFile[],
  loadingLine: object = { held: () => true, withhold() {} },
) {
  vi.stubGlobal('PANEL_CSS', '');
  vi.stubGlobal('PANEL_JS', '');
  vi.stubGlobal('PANEL_DEV_SERVER_URL', null);
  const { PanelProvider } = await import('./panelhost.js');
  const host = Object.create(PanelProvider.prototype) as Record<string, any>;
  Object.defineProperty(host, 'loadingLine', { value: loadingLine });
  Object.assign(host, {
    progressiveWorker: worker,
    refreshGeneration: 0,
    repositoryScopeRoots: roots,
    claudeParents: catalog,
    claudeChildReferenceEntries: new Map(),
    claudeChildStatWrites: new Map(),
    claudeChildren: [],
    awaitingSessionRecords: {},
    codexSubagents: [],
    dispatchFacts: new Map(),
    catalog: { sessions: catalog },
    authoritativeCatalog: catalog,
    derivedCacheCheckpointState: { markChanged() {} },
    publishSessionQueryContext() {},
    unresolvedLoadingFailure: () => false,
    dispatchedDiscoveryWaiting: () => false,
    postDispatchedCostsIfMoved() {},
    checkpointDerivedCache() {},
    prepareHumanPrompts: async (sessions: unknown) => sessions,
    activityFor: (session: { mtimeMs: number }) => session.mtimeMs,
    updateSessionSpendSources() {},
    pruneDerivedTitles: () => false,
  });
  const replies: { last: ProgressiveResult | null } = { last: null };
  const run = worker.run.bind(worker);
  worker.run = async (...args) => {
    replies.last = await run(...args);
    return replies.last;
  };
  return { host, replies };
}

// A real receipt store and worker behind the host's walk gate. The host and the worker share one clock. It starts an hour
// after the real time and moves only at `advance`, by default past the full pass age bound. The worker reads it from a file.
// So each real write reads as quiet. `age` moves the store directories to a time no other call used, so a later write still
// moves their modification time. `young` moves the store root's modification time a minute past the clock. `once` sends one
// request. `transform` edits the worker source, and `coverage` receives the worker's coverage messages.
async function receiptWalkHarness(
  prefix = (_fx: ReturnType<typeof receiptDispatchFixture>) => '',
  transform = (code: string) => code,
  coverage?: (message: string) => void,
) {
  let now = Date.now() + 3_600_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const root = tempDir('receipt-walk-');
  const clock = path.join(root, 'worker-clock');
  fs.writeFileSync(clock, String(now));
  const advance = (milliseconds = 10 * 60_000 + 1) => {
    now += milliseconds;
    fs.writeFileSync(clock, String(now));
  };
  const workerClock = `const clockFs=require('node:fs');Date.now=()=>Number(clockFs.readFileSync(${JSON.stringify(clock)},'utf8'));`;
  const fx = receiptDispatchFixture(root, 'claude', 'claude');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  vi.stubEnv('ARC_HOME', fx.home);
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + workerClock + prefix(fx) + transform(source),
    undefined,
    coverage,
  );
  const { host, replies } = await receiptDiscoveryHost(worker, [root], fx.catalog);
  Object.assign(host, {
    sourceEnumerations: { claude: { status: 'complete' }, codex: { status: 'complete' } },
    enumeratedAdmissionComplete: true,
    enumeratedAmbiguousIds: new Set(),
    codexListingSeeded: false,
    walkedChildSources: [],
    compressedRolloutsToSend: () => ({}),
  });
  let generation = 0;
  let checks = 0;
  let launchesRead = 0;
  const charged: import('./progressiveworker').DiscoveryCharges[] = [];
  const age = () => ageReceiptStore(fx);
  const young = () => {
    const time = (Date.now() + 60_000) / 1000;
    fs.utimesSync(fx.receipts.root, time, time);
  };
  // One request of the current refresh generation. A cancelled request returns undefined.
  const request = async (cancel?: AbortController) => {
    replies.last = null;
    const prepared = await host.prepareClaudeChildren(generation, (cancel ?? new AbortController()).signal);
    if (cancel?.signal.aborted) return undefined;
    assert.equal(prepared, true);
    const value = (replies.last as ProgressiveResult | null)?.value;
    if (value && 'charges' in value && value.charges) {
      charged.push(value.charges);
      checks += value.charges.receiptChecks ?? 0;
      launchesRead += value.charges.receiptLaunchesRead ?? 0;
    }
    return value;
  };
  const refresh = () => {
    generation++;
    host.refreshGeneration = generation;
  };
  // A request of a new refresh generation that the coverage callback cancels.
  const cancelled = async (cancel: AbortController) => {
    refresh();
    assert.equal(await request(cancel), undefined, 'the request was not cancelled');
  };
  const pass = async () => {
    refresh();
    for (let turn = 0; turn < 100; turn++) {
      const value = await request();
      if (value?.kind === 'claude-children' && !host.dispatchDiscoveryPending) {
        host.sessionQueryDiscoveryPending = false;
        return value;
      }
    }
    throw new Error('discovery never settled');
  };
  const once = async () => {
    refresh();
    const value = await request();
    host.sessionQueryDiscoveryPending = false;
    return value;
  };
  const walk = async (): Promise<boolean> =>
    host.settledDiscovery ? host.walkKeepsDiscovery(host.settledDiscovery) : false;
  // The first pass saves the launch verifications, which moves the relationship cache directory.
  const settle = async () => {
    age();
    await pass();
    age();
    await pass();
  };
  return {
    fx,
    root,
    worker,
    host,
    pass,
    once,
    cancelled,
    walk,
    age,
    young,
    settle,
    advance,
    charged,
    checks: () => checks,
    launchesRead: () => launchesRead,
  };
}

test('an unchanged receipt store records zero receipt checks across three walks', async () => {
  const { fx, worker, pass, walk, settle, checks } = await receiptWalkHarness();
  try {
    fx.launch();
    await settle();
    const before = checks();
    assert.ok(before > 0, 'the settling passes read no receipt');
    const stat = vi.spyOn(mutableFs, 'lstatSync');
    syncBuiltinESMExports();
    const asyncStat = vi.spyOn(fs.promises, 'lstat');
    for (let index = 0; index < 3; index++) {
      if (await walk()) continue;
      await pass();
      assert.fail('a walk over an unchanged store started a pass');
    }
    assert.equal(checks(), before);
    assert.equal(stat.mock.calls.length, 6);
    assert.equal(asyncStat.mock.calls.length, 0);
  } finally {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test.each(['added', 'changed', 'removed', 'removed with every root entry'] as const)(
  'a receipt %s while no member moves starts a pass that finds the change',
  async (change) => {
    const { fx, worker, host, pass, walk, settle, age } = await receiptWalkHarness();
    const dispatched = (value: Awaited<ReturnType<typeof pass>>) =>
      value.references.filter((reference) => reference.kind === 'dispatch').map((reference) => reference.sessionId);
    const removed = change.startsWith('removed');
    try {
      fx.launch(fx.parent, fx.child);
      const waiting = change === 'changed' ? fx.launch(fx.parent, fx.grandchild, true, false) : undefined;
      const present = removed ? fx.launch(fx.parent, fx.grandchild) : undefined;
      // A second launch holds the same relationship, so the link stays while the removed launch leaves.
      if (change === 'removed with every root entry') fx.launch(fx.parent, fx.grandchild);
      await settle();
      assert.equal(await walk(), true, 'the store moved before the change');
      if (change === 'added') fx.launch(fx.parent, fx.grandchild);
      if (change === 'changed') fx.accept(waiting!.launchId, fx.grandchild);
      if (removed) fs.rmSync(path.join(fx.receipts.root, present!.launchId), { recursive: true });
      if (change === 'removed with every root entry')
        for (const name of fs.readdirSync(fx.receipts.root))
          if (name.startsWith(`${present!.launchId}.`)) fs.rmSync(path.join(fx.receipts.root, name));
      // The aged directories prove a revision. The completed scan follows the moved root and reads the changed launch.
      age();
      const counters = new PanelPerformanceCounters(0, 'receipt-revision');
      host.performanceCounters = counters;
      assert.equal(await walk(), false, 'the walk kept discovery over a changed store');
      const reply = await pass();
      assert.equal(dispatched(reply).includes(fx.grandchild.sessionId), change !== 'removed');
      assert.equal(
        dispatched(reply).filter((sessionId) => sessionId === fx.grandchild.sessionId).length,
        change === 'removed' ? 0 : 1,
      );
      assert.ok(dispatched(reply).includes(fx.child.sessionId));
      const discovery = counters.snapshot().discovery;
      assert.deepEqual(
        [
          discovery.receiptScanOpens,
          discovery.receiptScanOpensAfterCompletionRevision,
          discovery.receiptScanFollowsRoot,
          discovery.receiptScanFollowNamesChanged,
          discovery.receiptScanFollowLaunches,
        ],
        [0, 0, 1, 1, 1],
      );
    } finally {
      worker.stop();
      vi.unstubAllEnvs();
    }
  },
);

// The discovery counters of the passes that `run` starts, read from a fresh counter set.
async function receiptCounted<T>(host: Record<string, any>, run: () => Promise<T>) {
  const counters = new PanelPerformanceCounters(0, 'receipt-follow');
  host.performanceCounters = counters;
  const value = await run();
  return { value, discovery: counters.snapshot().discovery };
}
const linkedParent = (value: { references: Parameters<typeof sessionParentIndex>[0] }, sessionId: string) =>
  sessionParentIndex(value.references).get(sessionId)?.parent;

// A moved root with the same names reads no receipt bytes. A new launch is the only launch that the follow reads.
test('a completed receipt scan follows a moved store root and reads only the launch whose names changed', async () => {
  const { fx, worker, host, pass, settle, age } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    age();
    const same = await receiptCounted(host, pass);
    assert.deepEqual(
      [
        same.discovery.receiptScanOpens,
        same.discovery.receiptScanFollowsRoot,
        same.discovery.receiptScanFollowNamesChanged,
        same.discovery.receiptScanFollowLaunches,
        same.discovery.receiptBytes,
      ],
      [0, 1, 0, 0, 0],
    );
    fx.launch(fx.parent, fx.grandchild);
    age();
    const added = await receiptCounted(host, pass);
    assert.equal(linkedParent(added.value, fx.grandchild.sessionId), fx.parent.sessionId);
    assert.equal(linkedParent(added.value, fx.child.sessionId), fx.parent.sessionId);
    assert.deepEqual(
      [
        added.discovery.receiptScanOpens,
        added.discovery.receiptScanFollowsRoot,
        added.discovery.receiptScanFollowNamesChanged,
        added.discovery.receiptScanFollowLaunches,
        added.discovery.receiptLaunchesRead,
      ],
      [0, 1, 1, 1, 1],
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// A launch that a catalog change sends to be read again and whose root names change reads once in the follow.
test('a follow sends no launch that the same scan already read', async () => {
  const { fx, worker, host, once, settle, age } = await receiptWalkHarness();
  try {
    const target = fx.write('claude', 'eeeeeeee-1111-2222-3333-444444444444');
    fx.launch(fx.parent, fx.child);
    const { launchId } = fx.launch(fx.parent, target);
    await settle();
    host.claudeParents = [...fx.catalog, target];
    fs.writeFileSync(path.join(fx.receipts.root, `${launchId}.background.accepting.json`), '{}');
    age();
    const read = await receiptCounted(host, once);
    assert.ok(read.value?.kind === 'claude-children');
    assert.equal(linkedParent(read.value, target.sessionId), fx.parent.sessionId);
    assert.deepEqual(
      [
        read.discovery.receiptScanFollowNamesChanged,
        read.discovery.receiptScanFollowLaunches,
        read.discovery.receiptLaunchesRead,
      ],
      [1, 0, 1],
      'the follow read the launch twice',
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// A follow under a young root reads the store at once and proves nothing, so the launch that it read stays owed.
test('a launch accepted while the store root is young links at once and stays owed until a proven follow', async () => {
  const { fx, worker, host, pass, once, settle, age, young } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    const waiting = fx.launch(fx.parent, fx.grandchild, true, false);
    await settle();
    fx.accept(waiting.launchId, fx.grandchild);
    young();
    const early = await receiptCounted(host, once);
    assert.ok(early.value?.kind === 'claude-children');
    assert.equal(linkedParent(early.value, fx.grandchild.sessionId), fx.parent.sessionId, 'a young store was not read');
    assert.equal(early.value.receiptRevision, undefined, 'a follow of a young store reported a store revision');
    assert.equal(early.value.membershipSettled, true);
    assert.deepEqual(
      [
        early.discovery.receiptScanOpens,
        early.discovery.receiptScanFollowsYoung,
        early.discovery.receiptScanFollowsRoot,
        early.discovery.receiptScanFollowsUnproved,
        early.discovery.receiptScanOwedLaunches,
      ],
      [0, 1, 1, 1, 1],
    );
    age();
    const proven = await receiptCounted(host, pass);
    assert.equal(linkedParent(proven.value, fx.grandchild.sessionId), fx.parent.sessionId);
    assert.notEqual(proven.value.receiptRevision, undefined, 'a proven follow reported no store revision');
    assert.deepEqual(
      [
        proven.discovery.receiptScanOpens,
        proven.discovery.receiptScanFollowLaunches,
        proven.discovery.receiptScanOwedLaunches,
      ],
      [0, 1, 0],
      'the proven follow did not read the owed launch again',
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// A refusal of a linked launch while the root is young reaches the next reply.
test('a refusal published while the store root is young drops the link at once', async () => {
  const { fx, worker, once, settle, young } = await receiptWalkHarness();
  try {
    const { launchId } = fx.launch(fx.parent, fx.child);
    await settle();
    fs.writeFileSync(path.join(fx.receipts.root, `${launchId}.startup-refused.accepting.json`), '{}');
    young();
    const reply = await once();
    assert.ok(reply?.kind === 'claude-children');
    assert.equal(linkedParent(reply, fx.child.sessionId), undefined, 'a young store kept a refused link');
    assert.equal(reply.receiptRevision, undefined);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// Each launch and binding moves the root and leaves it young. Each request lists the root once and reads the launches whose
// names changed and the owed launches, with no scan from the first entry.
test('root moves less than 2 s apart list the store once for each request and read only the changed and owed launches', async () => {
  const { fx, worker, host, pass, once, settle, age, young } = await receiptWalkHarness();
  const request = async (send: typeof once) => {
    const { value, discovery } = await receiptCounted(host, send);
    assert.ok(value?.kind === 'claude-children');
    return {
      linked: linkedParent(value, fx.grandchild.sessionId),
      revision: value.receiptRevision,
      counts: [
        discovery.receiptScanOpens,
        discovery.receiptScanFollowsRoot,
        discovery.receiptScanFollowNamesChanged,
        discovery.receiptScanFollowLaunches,
      ],
    };
  };
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    const waiting = fx.launch(fx.parent, fx.grandchild, true, false);
    young();
    const reserved = await request(once);
    assert.deepEqual(reserved.counts, [0, 1, 1, 1], 'the reservation');
    fx.accept(waiting.launchId, fx.grandchild);
    young();
    const accepted = await request(once);
    assert.equal(accepted.linked, fx.parent.sessionId);
    assert.deepEqual(accepted.counts, [0, 1, 1, 1], 'the binding');
    fx.launch(fx.parent, fx.write('claude', 'eeeeeeee-1111-2222-3333-444444444444'));
    young();
    // The new launch, and the owed launch that the young follow before read.
    const late = await request(once);
    assert.deepEqual(late.counts, [0, 1, 1, 2], 'the second launch');
    assert.equal(late.revision, undefined);
    age();
    const quiet = await request(pass);
    assert.equal(quiet.linked, fx.parent.sessionId);
    assert.notEqual(quiet.revision, undefined, 'the quiet follow reported no store revision');
    assert.deepEqual(quiet.counts, [0, 1, 0, 2], 'the quiet follow');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The writer creates a witness name and then writes its content. The test empties the witness after the binding and
// restores it with no new root name.
test('a witness that a follow read before its content completed links at the next quiet follow', async () => {
  const { fx, worker, host, pass, once, settle, age } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    const waiting = fx.launch(fx.parent, fx.grandchild, true, false);
    await settle();
    fx.accept(waiting.launchId, fx.grandchild);
    const witness = path.join(fx.receipts.root, `${waiting.launchId}.accepted.json`);
    const content = fs.readFileSync(witness);
    fs.writeFileSync(witness, '');
    age();
    const partial = await once();
    assert.ok(partial?.kind === 'claude-children');
    assert.equal(linkedParent(partial, fx.grandchild.sessionId), undefined);
    assert.equal(partial.receiptRevision, undefined, 'a reply with an owed launch reported a store revision');
    fs.writeFileSync(witness, content);
    age();
    const completed = await receiptCounted(host, pass);
    assert.equal(linkedParent(completed.value, fx.grandchild.sessionId), fx.parent.sessionId);
    assert.deepEqual([completed.discovery.receiptScanOpens, completed.discovery.receiptScanFollowNamesChanged], [0, 0]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The witness keeps one stat from the clock time of the test. After the age bound, an old unchanged witness withholds
// nothing, and each follow still reads its launch again.
test('an incomplete witness withholds the store revision while it is young, and an old unchanged one withholds nothing', async () => {
  const { fx, worker, host, pass, once, settle, age, advance } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    const waiting = fx.launch(fx.parent, fx.grandchild, true, false);
    await settle();
    fx.accept(waiting.launchId, fx.grandchild);
    const witness = path.join(fx.receipts.root, `${waiting.launchId}.accepted.json`);
    const content = fs.readFileSync(witness);
    fs.writeFileSync(witness, '');
    fs.utimesSync(witness, Date.now() / 1000, Date.now() / 1000);
    age();
    for (const read of ['first', 'second']) {
      const young = await once();
      assert.ok(young?.kind === 'claude-children');
      assert.equal(young.receiptRevision, undefined, `the ${read} read of a young witness reported a store revision`);
    }
    // The age bound opens a scan from the first entry, which reads the witness once.
    advance();
    const full = await once();
    assert.ok(full?.kind === 'claude-children');
    assert.equal(full.receiptRevision, undefined, 'a single read of an old witness reported a store revision');
    const old = await receiptCounted(host, once);
    assert.ok(old.value?.kind === 'claude-children');
    assert.notEqual(old.value.receiptRevision, undefined, 'an old unchanged witness withheld the store revision');
    assert.equal(linkedParent(old.value, fx.grandchild.sessionId), undefined);
    assert.deepEqual([old.discovery.receiptScanFollowLaunches, old.discovery.receiptScanOwedLaunches], [1, 1]);
    fs.writeFileSync(witness, content);
    assert.equal(linkedParent(await pass(), fx.grandchild.sessionId), fx.parent.sessionId);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// A tool outside Arc puts a directory or a symbolic link at the anchor name of a launch. The read rejects the entry and
// records its stat. A young entry withholds the store revision, and an old unchanged one withholds nothing after two reads.
test.for(['directory', 'symbolic link'] as const)(
  'an anchor replaced by a %s withholds the store revision while it is young, and an old unchanged one withholds nothing',
  async (kind, { skip }) => {
    const { fx, worker, once, settle, age, advance } = await receiptWalkHarness();
    try {
      fx.launch(fx.parent, fx.child);
      await settle();
      const { launchId } = fx.launch(fx.parent, fx.grandchild);
      const anchor = path.join(fx.receipts.root, `${launchId}.json`);
      fs.rmSync(anchor);
      if (kind === 'directory') fs.mkdirSync(anchor);
      else {
        try {
          fs.symlinkSync(path.join(fx.receipts.root, launchId, 'receipt.json'), anchor, 'file');
        } catch (error) {
          if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
          skip();
          return;
        }
      }
      fs.lutimesSync(anchor, Date.now() / 1000, Date.now() / 1000);
      age();
      for (const read of ['first', 'second']) {
        const young = await once();
        assert.ok(young?.kind === 'claude-children');
        assert.equal(young.receiptRevision, undefined, `the ${read} read of a young ${kind} reported a store revision`);
      }
      // The age bound opens a scan from the first entry, which reads the anchor once.
      advance();
      const full = await once();
      assert.ok(full?.kind === 'claude-children');
      assert.equal(full.receiptRevision, undefined, `a single read of an old ${kind} reported a store revision`);
      const old = await once();
      assert.ok(old?.kind === 'claude-children');
      assert.notEqual(old.receiptRevision, undefined, `an old unchanged ${kind} withheld the store revision`);
      assert.equal(linkedParent(old, fx.grandchild.sessionId), undefined);
    } finally {
      worker.stop();
      vi.unstubAllEnvs();
    }
  },
);

// A witness with a wrong digest fails the identity check of its binding. The binding stays old and unchanged while the
// witness changes between two reads, so the launch withholds the store revision until a third read takes the same stats.
test('a witness that changes between two failed identity checks withholds the store revision', async () => {
  const { fx, worker, once, settle, age } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    const { launchId } = fx.launch(fx.parent, fx.grandchild);
    const witness = path.join(fx.receipts.root, `${launchId}.accepted.json`);
    const forge = (digit: string) =>
      fs.writeFileSync(
        witness,
        JSON.stringify({ ...JSON.parse(fs.readFileSync(witness, 'utf8')), sha256: digit.repeat(64) }),
      );
    forge('0');
    age();
    const first = await once();
    assert.ok(first?.kind === 'claude-children');
    assert.equal(first.receiptRevision, undefined, 'the first read of a forged witness reported a store revision');
    forge('1');
    const changed = await once();
    assert.ok(changed?.kind === 'claude-children');
    assert.equal(
      changed.receiptRevision,
      undefined,
      'a witness that changed between two reads reported a store revision',
    );
    const unchanged = await once();
    assert.ok(unchanged?.kind === 'claude-children');
    assert.notEqual(unchanged.receiptRevision, undefined, 'an old unchanged witness withheld the store revision');
    assert.equal(linkedParent(unchanged, fx.grandchild.sessionId), undefined);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The binding of a launch leaves its directory while its witness stays listed. The read finds the binding missing and names
// the witness, so the launch withholds the store revision. The next follow after the binding returns links the launch.
test('a listed witness whose binding is missing withholds the store revision until the binding returns', async () => {
  const { fx, worker, once, settle, age } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    const { launchId } = fx.launch(fx.parent, fx.grandchild);
    const binding = path.join(fx.receipts.root, launchId, 'accepted.json');
    fs.renameSync(binding, `${binding}.away`);
    age();
    for (const read of ['first', 'second']) {
      const missing = await once();
      assert.ok(missing?.kind === 'claude-children');
      assert.equal(
        missing.receiptRevision,
        undefined,
        `the ${read} read of a missing binding reported a store revision`,
      );
      assert.equal(linkedParent(missing, fx.grandchild.sessionId), undefined);
    }
    fs.renameSync(`${binding}.away`, binding);
    const returned = await once();
    assert.ok(returned?.kind === 'claude-children');
    assert.equal(linkedParent(returned, fx.grandchild.sessionId), fx.parent.sessionId);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The listing returns each launch directory first. At the other names, the hook publishes a refusal of the linked launch.
// So the scan reads the launch before the refusal and lists the refusal after it.
test('a refusal that a scan lists after it read the launch drops the link at the next follow', async () => {
  const marker = path.join(tempDir('receipt-late-refusal-'), 'refuse');
  const { fx, worker, pass, age } = await receiptWalkHarness(
    (fx) =>
      `const lateFs=require('node:fs'),lateOpen=lateFs.opendirSync;lateFs.opendirSync=function(p,...a){const dir=lateOpen.call(this,p,...a);if(String(p)!==${JSON.stringify(fx.receipts.root)})return dir;const entries=[];for(let e;(e=dir.readSync());)entries.push(e);dir.closeSync();const launches=entries.filter((e)=>e.isDirectory());let names=null;return{readSync(){if(launches.length)return launches.shift();if(!names){if(lateFs.existsSync(${JSON.stringify(marker)})){lateFs.writeFileSync(lateFs.readFileSync(${JSON.stringify(marker)},'utf8'),'{}',{flag:'wx'});lateFs.rmSync(${JSON.stringify(marker)});}const again=lateOpen.call(lateFs,p,...a);names=[];for(let e;(e=again.readSync());)if(!e.isDirectory())names.push(e);again.closeSync();}return names.shift()??null;},closeSync(){}};};`,
  );
  try {
    const { launchId } = fx.launch(fx.parent, fx.child);
    fs.writeFileSync(marker, path.join(fx.receipts.root, `${launchId}.startup-refused.accepting.json`));
    age();
    const full = await pass();
    assert.equal(fs.existsSync(marker), false, 'the scan published no refusal');
    assert.equal(full.receiptRevision, undefined, 'a scan that owes a launch reported a store revision');
    const reply = await pass();
    assert.equal(linkedParent(reply, fx.child.sessionId), undefined, 'the follow kept a refused link');
    assert.notEqual(reply.receiptRevision, undefined);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// One listing step of the follow fails with a busy directory. The reply leaves the published links in place, and the next
// request reads the store from its first entry.
test('a follow listing that fails after links keeps the published links and reads the store again', async () => {
  const marker = path.join(tempDir('receipt-busy-listing-'), 'busy');
  const { fx, worker, host, pass, once, settle, age } = await receiptWalkHarness(
    (fx) =>
      `const busyFs=require('node:fs'),busyOpen=busyFs.opendirSync;busyFs.opendirSync=function(p,...a){const dir=busyOpen.call(this,p,...a);if(String(p)!==${JSON.stringify(fx.receipts.root)}||!busyFs.existsSync(${JSON.stringify(marker)}))return dir;const read=dir.readSync.bind(dir);let reads=0;dir.readSync=()=>{if(++reads===2&&busyFs.existsSync(${JSON.stringify(marker)})){busyFs.rmSync(${JSON.stringify(marker)});throw Object.assign(new Error('The receipt store is busy.'),{code:'EBUSY'});}return read();};return dir;};`,
  );
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    fs.writeFileSync(marker, '');
    age();
    const busy = await once();
    assert.equal(fs.existsSync(marker), false, 'the follow listing did not fail');
    assert.notEqual(busy?.kind, 'claude-children', 'a failed follow listing published a complete reply');
    assert.equal(linkedParent({ references: host.claudeChildReferences }, fx.child.sessionId), fx.parent.sessionId);
    const counters = new PanelPerformanceCounters(0, 'receipt-busy-listing');
    host.performanceCounters = counters;
    const repaired = await pass();
    assert.equal(linkedParent(repaired, fx.child.sessionId), fx.parent.sessionId);
    const discovery = counters.snapshot().discovery;
    assert.deepEqual([discovery.receiptScanOpens, discovery.receiptScanOpensAfterRefusal], [1, 1]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The worker moves the root to an older time when the follow opens the new launch's anchor, after the listing.
test('a follow whose store revision moves between its listing and its last read reads its launches again', async () => {
  const marker = path.join(tempDir('receipt-follow-move-'), 'move');
  const { fx, worker, host, pass, once, settle, age } = await receiptWalkHarness(
    (fx) =>
      `const moveFs=require('node:fs'),movePath=require('node:path'),moveOpen=moveFs.openSync;moveFs.openSync=function(p,...a){if(moveFs.existsSync(${JSON.stringify(marker)})&&movePath.dirname(String(p))===${JSON.stringify(fx.receipts.root)}&&/^[0-9a-f-]{36}[.]json$/.test(movePath.basename(String(p)))){moveFs.rmSync(${JSON.stringify(marker)});const t=Date.now()/1000-7200;moveFs.utimesSync(${JSON.stringify(fx.receipts.root)},t,t);}return moveOpen.call(this,p,...a);};`,
  );
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    // The read of this launch stops at its dispatched session, which no catalog lists, so it writes no cache entry.
    fx.launch(fx.parent, fx.write('claude', 'eeeeeeee-1111-2222-3333-444444444444'));
    age();
    fs.writeFileSync(marker, '');
    const moved = await receiptCounted(host, once);
    assert.ok(moved.value?.kind === 'claude-children');
    assert.equal(fs.existsSync(marker), false, 'the follow read no new anchor');
    assert.equal(moved.value.receiptRevision, undefined, 'an unproved follow reported a store revision');
    assert.deepEqual([moved.discovery.receiptScanFollowsUnproved, moved.discovery.receiptScanFollowLaunches], [1, 1]);
    const again = await receiptCounted(host, pass);
    assert.notEqual(again.value.receiptRevision, undefined, 'a proven follow reported no store revision');
    assert.deepEqual(
      [
        again.discovery.receiptScanOpens,
        again.discovery.receiptScanFollowsUnproved,
        again.discovery.receiptScanFollowLaunches,
      ],
      [0, 0, 1],
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a moved relationship cache reads again only the launches whose last read used the cache', async () => {
  const { fx, root, worker, host, pass, settle, age, advance } = await receiptWalkHarness();
  try {
    const work = path.join(root, 'work');
    fs.mkdirSync(work);
    fx.launch(fx.parent, fx.child);
    const away = fx.launch(fx.parent, fx.grandchild, true, true, 0, work);
    await settle();
    fs.rmSync(work, { recursive: true });
    // A full scan at the age bound reads the saved verification of the launch whose working directory is gone.
    advance();
    age();
    assert.equal(linkedParent(await pass(), fx.grandchild.sessionId), fx.parent.sessionId);
    const entry = path.join(fx.home, 'cache', 'dispatch-relationships', `${away.launchId}.json`);
    fs.writeFileSync(`${entry}.tmp`, JSON.stringify('0'.repeat(64)));
    fs.renameSync(`${entry}.tmp`, entry);
    age();
    const moved = await receiptCounted(host, pass);
    assert.equal(
      linkedParent(moved.value, fx.grandchild.sessionId),
      undefined,
      'the follow kept a link that the cache refuses',
    );
    assert.equal(linkedParent(moved.value, fx.child.sessionId), fx.parent.sessionId);
    assert.deepEqual(
      [
        moved.discovery.receiptScanOpens,
        moved.discovery.receiptScanFollowsCache,
        moved.discovery.receiptScanFollowLaunches,
        moved.discovery.receiptLaunchesRead,
      ],
      [0, 1, 1, 1],
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The follow at 6 minutes keeps the opening time of the full scan, so the age bound counts from 0 minutes.
test('a follow keeps the age bound of the scan that read the store from its first entry', async () => {
  const { fx, worker, host, pass, settle, age, advance } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    advance(6 * 60_000);
    fx.launch(fx.parent, fx.grandchild);
    age();
    const followed = await receiptCounted(host, pass);
    assert.deepEqual([followed.discovery.receiptScanOpens, followed.discovery.receiptScanFollowsRoot], [0, 1]);
    advance(5 * 60_000);
    const aged = await receiptCounted(host, pass);
    assert.deepEqual([aged.discovery.receiptScanOpens, aged.discovery.receiptScanOpensAfterCompletionAge], [1, 1]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a replaced directory outside the store that a receipt checked starts a pass', async () => {
  const { fx, worker, walk, settle } = await receiptWalkHarness();
  try {
    fx.launch();
    await settle();
    assert.equal(await walk(), true);
    const ancestor = path.dirname(fx.child.file);
    fs.renameSync(ancestor, `${ancestor}-moved`);
    fs.mkdirSync(ancestor);
    assert.equal(await walk(), false, 'the walk kept discovery over a replaced directory');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a deleted startup binding of an accepted launch starts a pass at the age bound', async () => {
  const { fx, worker, walk, settle, advance } = await receiptWalkHarness();
  try {
    const { launchId } = fx.launch();
    await settle();
    assert.equal(await walk(), true);
    fs.rmSync(path.join(fx.receipts.root, launchId, 'startup.json'));
    assert.equal(await walk(), true);
    advance();
    assert.equal(await walk(), false, 'the walk kept discovery over a deleted startup binding');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test.each([
  ['the anchor', (id: string) => `${id}.json`],
  ['the receipt', (id: string) => `${id}/receipt.json`],
  ['the accepted binding', (id: string) => `${id}/accepted.json`],
  ['the accepted witness', (id: string) => `${id}.accepted.json`],
  ['the startup binding', (id: string) => `${id}/startup.json`],
  ['the startup witness', (id: string) => `${id}.startup.json`],
])('an in-place write of %s reaches the reader at the age bound', async (_name, name) => {
  const { fx, worker, walk, settle, advance, pass } = await receiptWalkHarness();
  try {
    const { launchId } = fx.launch();
    await settle();
    assert.equal(await walk(), true);
    const file = path.join(fx.receipts.root, name(launchId));
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    content.launchId = 'dddddddd-1111-2222-3333-444444444444';
    fs.writeFileSync(file, JSON.stringify(content));
    assert.equal(await walk(), true);
    advance();
    assert.equal(await walk(), false);
    const reply = await pass();
    assert.equal(
      reply.references.some((reference) => reference.sessionId === fx.child.sessionId),
      false,
      `the age bound pass kept the link after ${name(launchId)} changed`,
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The reply at 9 minutes reuses the scan that read the store at 0 minutes, so the age bound still counts from 0 minutes.
test('an in-place receipt write reaches the reader at the age bound of a scan that a later reply reused', async () => {
  const { fx, worker, walk, settle, advance, pass } = await receiptWalkHarness();
  const linked = (value: Awaited<ReturnType<typeof pass>>) =>
    value.references.some((reference) => reference.kind === 'dispatch' && reference.sessionId === fx.child.sessionId);
  try {
    const { launchId } = fx.launch();
    await settle();
    const file = path.join(fx.receipts.root, launchId, 'receipt.json');
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    content.launchId = 'dddddddd-1111-2222-3333-444444444444';
    fs.writeFileSync(file, JSON.stringify(content));
    advance(9 * 60_000);
    growTranscript(fx.parent);
    assert.equal(await walk(), false, 'a walk kept discovery over a grown parent');
    assert.ok(linked(await pass()), 'the member change read the changed launch again');
    advance(2 * 60_000);
    assert.equal(await walk(), false, 'the walk kept discovery past the age bound of the reused scan');
    assert.equal(linked(await pass()), false, 'the age bound pass kept the link after the receipt changed');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a clock that moves back ends the walk gate and the reuse of a completed receipt scan', async () => {
  const { fx, worker, host, walk, settle, advance, pass } = await receiptWalkHarness();
  try {
    fx.launch();
    await settle();
    assert.equal(await walk(), true);
    const counters = new PanelPerformanceCounters(0, 'receipt-clock-back');
    host.performanceCounters = counters;
    advance(-60_000);
    assert.equal(await walk(), false, 'the walk kept discovery over a clock that moved back');
    growTranscript(fx.parent);
    await pass();
    const discovery = counters.snapshot().discovery;
    assert.deepEqual([discovery.receiptScanReuses, discovery.receiptScanOpensAfterCompletionAge], [0, 1]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a refusal marker that joins an accepted launch starts a pass at the age bound', async () => {
  const { fx, worker, walk, settle, advance } = await receiptWalkHarness();
  try {
    const { launchId } = fx.launch();
    await settle();
    assert.equal(await walk(), true);
    fs.writeFileSync(path.join(fx.receipts.root, launchId, 'startup-refused.json'), '{}');
    assert.equal(await walk(), true);
    advance();
    assert.equal(await walk(), false, 'the walk kept discovery over a new refusal marker');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a write to a launch file that the scan does not read keeps the walk from sending a request', async () => {
  const { fx, worker, walk, settle } = await receiptWalkHarness();
  try {
    const { launchId } = fx.launch();
    await settle();
    assert.equal(await walk(), true);
    fs.appendFileSync(path.join(fx.receipts.root, launchId, 'state.json'), ' ');
    assert.equal(await walk(), true, 'a file outside the relationship read moved the signal');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a refused receipt read leaves no store revision until a clean pass', async () => {
  const marker = path.join(tempDir('receipt-refusal-'), 'refuse');
  const { fx, worker, host, pass, settle, walk } = await receiptWalkHarness(
    (fx) =>
      `const faultFs=require('node:fs'),faultOpen=faultFs.openSync;faultFs.openSync=function(p,...a){if(faultFs.existsSync(${JSON.stringify(marker)})&&String(p).startsWith(${JSON.stringify(fx.receipts.root)})&&String(p).endsWith('.json'))throw Object.assign(new Error('Receipt evidence is unavailable.'),{code:'EACCES'});return faultOpen.call(this,p,...a);};`,
  );
  try {
    fx.launch();
    fs.writeFileSync(marker, '');
    await settle();
    assert.equal((await pass()).receiptRevision, undefined, 'a refused scan still reported a store revision');
    assert.equal(host.settledDiscovery, undefined, 'a refused scan armed the walk gate');
    fs.rmSync(marker);
    const reply = await pass();
    assert.ok(reply.references.some((reference) => reference.sessionId === fx.child.sessionId));
    await settle();
    assert.equal(await walk(), true, 'a clean scan armed no walk gate');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a refused store scan leaves no receipt answer for the next walked request', async () => {
  const marker = path.join(tempDir('receipt-store-refusal-'), 'refuse');
  const { fx, worker, host, pass, settle, checks } = await receiptWalkHarness(
    (fx) =>
      `const faultFs=require('node:fs'),faultStat=faultFs.lstatSync;faultFs.lstatSync=function(p,...a){if(faultFs.existsSync(${JSON.stringify(marker)})&&String(p)===${JSON.stringify(fx.receipts.root)})throw Object.assign(new Error('The receipt store is unavailable.'),{code:'EPERM'});return faultStat.call(this,p,...a);};`,
  );
  try {
    fx.launch();
    await settle();
    const baseline = host.settledDiscovery;
    host.settledDiscovery = undefined;
    fs.writeFileSync(marker, '');
    const refused = await pass();
    assert.equal(refused.receiptRevision, undefined);
    assert.equal(
      refused.references.some((reference) => reference.kind === 'dispatch'),
      false,
    );
    host.settledDiscovery = baseline;
    fs.rmSync(marker);
    const before = checks();
    const reply = await pass();
    assert.ok(checks() > before, 'the request after refusal read no receipt');
    assert.ok(reply.references.some((reference) => reference.sessionId === fx.child.sessionId));
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The refused listing names no launch, so the refused scan completes without a link while the store keeps its revision.
test('a completed scan whose store listing was refused is read again from the first entry', async () => {
  const marker = path.join(tempDir('receipt-listing-refusal-'), 'refuse');
  const { fx, worker, pass, settle, age } = await receiptWalkHarness(
    (fx) =>
      `const listFs=require('node:fs'),listOpen=listFs.opendirSync;listFs.opendirSync=function(p,...a){const dir=listOpen.call(this,p,...a);if(String(p)===${JSON.stringify(fx.receipts.root)}&&listFs.existsSync(${JSON.stringify(marker)}))dir.readSync=()=>{throw Object.assign(new Error('The receipt store is unavailable.'),{code:'EACCES'});};return dir;};`,
  );
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    fs.writeFileSync(marker, '');
    age();
    const refused = await pass();
    assert.equal(refused.receiptRevision, undefined, 'a refused scan reported a store revision');
    assert.equal(sessionParentIndex(refused.references).get(fx.child.sessionId), undefined);
    fs.rmSync(marker);
    const reply = await pass();
    assert.equal(sessionParentIndex(reply.references).get(fx.child.sessionId)?.parent, fx.parent.sessionId);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// Appends a line to one source transcript and moves its catalog row to the file's new revision, as the next walk lists it.
function growTranscript(row: { file: string; size: number; mtimeMs: number }) {
  fs.appendFileSync(
    row.file,
    `${JSON.stringify({ type: 'system', timestamp: '2026-01-01T00:00:05Z' })}
`,
  );
  Object.assign(row, revisionOf(fs.statSync(row.file, { bigint: true })));
}

// A reused scan stats the dispatched transcript of each held link, so each walked request checks receipts, and checks no more.
test('a member change checks each held receipt link once across three walked requests', async () => {
  const { fx, worker, pass, walk, settle, checks } = await receiptWalkHarness();
  try {
    fx.launch();
    await settle();
    const costs: number[] = [];
    for (let index = 0; index < 3; index++) {
      growTranscript(fx.parent);
      assert.equal(await walk(), false, 'a walk kept discovery over a grown parent');
      const before = checks();
      const reply = await pass();
      costs.push(checks() - before);
      assert.ok(
        reply.references.some(
          (reference) => reference.kind === 'dispatch' && reference.sessionId === fx.child.sessionId,
        ),
        'the receipt scan lost its dispatched child',
      );
    }
    assert.deepEqual(costs, [1, 1, 1], `receipt checks by walk: ${costs.join(', ')}`);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The read of the unaccepted launch stopped on a store file before its dispatched session, so no reused scan reads it again.
test('a member change that moves no catalog identity reads no held launch again', async () => {
  const { fx, worker, host, pass, walk, settle, launchesRead } = await receiptWalkHarness();
  const dispatched = (value: Awaited<ReturnType<typeof pass>>) =>
    value.references.filter((reference) => reference.kind === 'dispatch').map((reference) => reference.sessionId);
  try {
    fx.launch(fx.parent, fx.child);
    fx.launch(fx.child, fx.grandchild);
    fx.launch(fx.parent, fx.grandchild, true, false);
    await settle();
    const counters = new PanelPerformanceCounters(0, 'receipt-scan-reuse');
    host.performanceCounters = counters;
    const reads: number[] = [];
    for (let index = 0; index < 3; index++) {
      growTranscript(fx.parent);
      assert.equal(await walk(), false, 'a walk kept discovery over a grown parent');
      const before = launchesRead();
      const reply = await pass();
      reads.push(launchesRead() - before);
      assert.deepEqual(dispatched(reply).sort(), [fx.child.sessionId, fx.grandchild.sessionId].sort());
    }
    assert.deepEqual(reads.slice(1), [0, 0], `receipt launches read by walk: ${reads.join(', ')}`);
    const discovery = counters.snapshot().discovery;
    assert.deepEqual(
      [
        discovery.receiptScanOpens,
        discovery.receiptScanReuses,
        discovery.receiptScanReuseLaunches,
        discovery.receiptScanReuseLaunchesUnlinked,
      ],
      [0, 3, 0, 0],
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The startup binding names the whole opening line of the child transcript, which is empty until the test writes the opening
// in place. The child keeps its path, so it keeps its catalog identity, and only the second read of the launch finds the link.
test('a launch whose child opening completes after a completed scan gets its link on a reused scan', async () => {
  const { fx, worker, host, pass, settle } = await receiptWalkHarness();
  try {
    const opening = fs.readFileSync(fx.child.file);
    fx.launch();
    fs.truncateSync(fx.child.file, 0);
    Object.assign(fx.child, revisionOf(fs.statSync(fx.child.file, { bigint: true })));
    await settle();
    const counters = new PanelPerformanceCounters(0, 'receipt-late-opening');
    host.performanceCounters = counters;
    fs.writeFileSync(fx.child.file, opening);
    Object.assign(fx.child, revisionOf(fs.statSync(fx.child.file, { bigint: true })));
    growTranscript(fx.parent);
    const reply = await pass();
    assert.equal(sessionParentIndex(reply.references).get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    const discovery = counters.snapshot().discovery;
    assert.deepEqual(
      [
        discovery.receiptScanOpens,
        discovery.receiptScanReuses,
        discovery.receiptScanReuseLaunches,
        discovery.receiptScanReuseLaunchesUnlinked,
        discovery.receiptScanReuseUnlinkedOpening,
      ],
      [0, 1, 1, 1, 1],
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The requester of the second launch has a transcript that no catalog lists until the test adds it to the parents.
test('a launch rejected at its requester is read again only when its requester enters the catalog', async () => {
  const { fx, worker, host, pass, settle } = await receiptWalkHarness();
  try {
    const requester = fx.write('claude', 'eeeeeeee-1111-2222-3333-444444444444');
    fx.launch(fx.parent, fx.child);
    fx.launch(requester, fx.grandchild);
    await settle();
    const counters = new PanelPerformanceCounters(0, 'receipt-requester');
    host.performanceCounters = counters;
    const counts = () => {
      const discovery = counters.snapshot().discovery;
      return [
        discovery.receiptScanReuses,
        discovery.receiptScanReuseLaunches,
        discovery.receiptScanReuseLaunchesUnlinked,
        discovery.receiptLaunchesRejectedAtRequester,
      ];
    };
    growTranscript(fx.parent);
    const held = sessionParentIndex((await pass()).references);
    assert.equal(held.get(fx.grandchild.sessionId), undefined);
    assert.deepEqual(counts(), [1, 0, 0, 0], 'a reused scan read a launch whose requester stayed out of the catalog');
    host.claudeParents = [...fx.catalog, requester];
    const joined = sessionParentIndex((await pass()).references);
    assert.equal(joined.get(fx.grandchild.sessionId)?.parent, requester.sessionId);
    assert.equal(joined.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.deepEqual(counts(), [2, 1, 1, 0]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

type FixtureRow = ReturnType<ReturnType<typeof receiptDispatchFixture>['write']>;
// A linked launch beside a launch to a dispatched session whose transcript exists. `rows` gives the catalog rows of that
// session when the settling passes read the launch. Its read then ends unlinked at or after the lookup of its dispatched
// session. `target` gives the row that the second launch dispatches to, and `launched` runs after the launches. `transform`
// edits the worker source. `grown` grows the parent and runs a pass, with the receipt work of that pass's replies.
async function unlinkedLaunchHarness(
  rows: (
    absent: import('./transcript').SessionFile,
    fx: ReturnType<typeof receiptDispatchFixture>,
  ) => object[] = () => [],
  options: {
    target?: (absent: FixtureRow, fx: ReturnType<typeof receiptDispatchFixture>) => FixtureRow;
    launched?: (target: FixtureRow) => void;
    transform?: (code: string) => string;
  } = {},
) {
  const harness = await receiptWalkHarness(undefined, options.transform);
  const { fx, host, charged } = harness;
  const written = fx.write('claude', 'ffffffff-1111-2222-3333-444444444444');
  const absent = options.target?.(written, fx) ?? written;
  fx.launch();
  fx.launch(fx.parent, absent);
  options.launched?.(absent);
  host.claudeParents = [...fx.catalog, ...rows(absent, fx)];
  await harness.settle();
  const counters = new PanelPerformanceCounters(0, 'receipt-reuse-stop');
  host.performanceCounters = counters;
  const grown = async () => {
    growTranscript(fx.parent);
    const from = charged.length;
    const reply = await harness.pass();
    const sum = (key: keyof import('./progressiveworker').DiscoveryCharges) =>
      charged.slice(from).reduce((total, charges) => total + (charges[key] ?? 0), 0);
    return {
      parents: sessionParentIndex(reply.references),
      bytes: sum('receiptBytes'),
      checks: sum('receiptChecks'),
      read: sum('receiptLaunchesRead'),
    };
  };
  const stops = () => {
    const discovery = counters.snapshot().discovery;
    return {
      reread: discovery.receiptScanReuseLaunchesUnlinked,
      session: discovery.receiptScanReuseUnlinkedSession,
      file: discovery.receiptScanReuseUnlinkedFile,
      path: discovery.receiptScanReuseUnlinkedPath,
      opening: discovery.receiptScanReuseUnlinkedOpening,
    };
  };
  return { ...harness, absent, grown, stops, counters };
}

// No catalog lists the second launch's dispatched session, so only a catalog change can link it.
test('a reused receipt scan reads no launch whose read stopped at the lookup of its dispatched session', async () => {
  const { fx, worker, absent, grown, stops, counters } = await unlinkedLaunchHarness();
  try {
    const work: number[][] = [];
    for (let index = 0; index < 2; index++) {
      const pass = await grown();
      work.push([pass.bytes, pass.checks]);
      assert.equal(pass.parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId, 'the reused scan lost its link');
      assert.equal(pass.parents.get(absent.sessionId), undefined);
    }
    assert.deepEqual(work, [
      [0, 1],
      [0, 1],
    ]);
    assert.equal(counters.snapshot().discovery.receiptScanReuses, 2);
    assert.deepEqual(stops(), { reread: 0, session: 2, file: 0, path: 0, opening: 0 });
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The row of a copy of a session's transcript in another project directory.
function rowElsewhere<T extends { file: string }>(fx: ReturnType<typeof receiptDispatchFixture>, row: T) {
  const file = path.join(fx.projects, 'elsewhere', path.basename(row.file));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(row.file, file);
  return { ...row, file, ...revisionOf(fs.statSync(file, { bigint: true })) };
}

const dispatchedSessionRows: Array<
  [string, 'session' | 'file', NonNullable<Parameters<typeof unlinkedLaunchHarness>[0]>]
> = [
  ['no row', 'session', () => []],
  ['a row of the other agent', 'session', (absent, fx) => [fx.write('codex', absent.sessionId)]],
  ['a row at another file', 'file', (absent, fx) => [rowElsewhere(fx, absent)]],
  ['a child-transcript row', 'session', (absent) => [{ ...absent, childTranscript: true }]],
  ['two rows', 'session', (absent, fx) => [absent, rowElsewhere(fx, absent)]],
];
test.each(dispatchedSessionRows)(
  'a launch whose dispatched session has %s links on the reused scan after its row appears',
  async (_name, stop, rows) => {
    const { fx, worker, host, absent, grown, stops } = await unlinkedLaunchHarness(rows);
    try {
      const held = await grown();
      assert.equal(held.parents.get(absent.sessionId), undefined);
      assert.deepEqual(stops(), { reread: 0, session: 0, file: 0, path: 0, opening: 0, [stop]: 1 });
      host.claudeParents = [...fx.catalog, absent];
      const joined = await grown();
      assert.equal(joined.parents.get(absent.sessionId)?.parent, fx.parent.sessionId);
      assert.equal(joined.parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    } finally {
      worker.stop();
      vi.unstubAllEnvs();
    }
  },
);

// Fixes the platform of the file comparison in the worker source. The worker still reads its files with the rules of the host.
function fileComparisonRule(platform: NodeJS.Platform) {
  return (code: string) => {
    const start = 'function dispatchFileKey(file, platform) {';
    assert.equal(code.split(start).length - 1, 1, `the worker source has no ${start}`);
    return code.replace(start, `${start}platform = ${JSON.stringify(platform)};`);
  };
}
// The same path with each separator of the host replaced by the other separator.
const otherSeparators = (file: string) => (file.includes('\\') ? file.replace(/\\/g, '/') : file.replace(/\//g, '\\'));

// Under the POSIX rule a backslash is a name character. So a row whose path has the other separators names another file, and
// the read stops at the file comparison. The catalog then names the startup file itself.
test('a launch that stopped at the file comparison under the POSIX rule links after only the separators of its row change', async () => {
  const { fx, worker, host, absent, grown, stops } = await unlinkedLaunchHarness(
    (absent) => [{ ...absent, file: otherSeparators(absent.file) }],
    { transform: fileComparisonRule('linux') },
  );
  try {
    assert.equal((await grown()).parents.get(absent.sessionId), undefined);
    host.claudeParents = [...fx.catalog, absent];
    const joined = await grown();
    assert.equal(joined.parents.get(absent.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(joined.parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.deepEqual(stops(), { reread: 1, session: 0, file: 2, path: 0, opening: 0 });
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// Under the Windows rule the comparison holds two paths equal when they differ only in letter case or separators. So a row at
// another file that changes only in those ways keeps the read at the file comparison. The reused scan reads it no more.
test('a launch that stopped at the file comparison under the Windows rule stays unread after its row changes only in case and separators', async () => {
  let elsewhere: import('./transcript').SessionFile | undefined;
  const { fx, worker, host, absent, grown, stops } = await unlinkedLaunchHarness(
    (absent, fx) => [(elsewhere = rowElsewhere(fx, absent))],
    { transform: fileComparisonRule('win32') },
  );
  try {
    assert.equal((await grown()).parents.get(absent.sessionId), undefined);
    host.claudeParents = [...fx.catalog, { ...elsewhere!, file: otherSeparators(elsewhere!.file).toUpperCase() }];
    const changed = await grown();
    assert.equal(changed.parents.get(absent.sessionId), undefined);
    assert.equal(changed.read, 0, 'the reused scan read the launch again');
    assert.deepEqual(stops(), { reread: 0, session: 0, file: 2, path: 0, opening: 0 });
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The dispatched transcript lies in its own directory. The test replaces that directory before the settling passes, so the
// read stops at the path checks. A directory outside the store decides that read, so each reused scan reads it again.
test('a reused scan reads again a launch that stopped at the path checks', async () => {
  const { worker, absent, grown, stops } = await unlinkedLaunchHarness((absent) => [absent], {
    target: (written, fx) => rowElsewhere(fx, written),
    launched: (target) => {
      const ancestor = path.dirname(target.file);
      fs.renameSync(ancestor, `${ancestor}-replaced`);
      fs.mkdirSync(ancestor);
      fs.copyFileSync(path.join(`${ancestor}-replaced`, path.basename(target.file)), target.file);
      Object.assign(target, revisionOf(fs.statSync(target.file, { bigint: true })));
    },
  });
  try {
    const reused = await grown();
    assert.equal(reused.parents.get(absent.sessionId), undefined);
    assert.equal(reused.read, 1, 'the reused scan did not read the launch again');
    assert.deepEqual(stops(), { reread: 1, session: 0, file: 0, path: 1, opening: 0 });
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The pass that drops the requester reads both launches again, and each read stops at the requester. The pass that restores
// the requester reads both again. Only the first reuse holds a stop, which is the stop of the second launch.
test('a launch that stopped at its dispatched session links after its requester leaves the catalog and returns', async () => {
  const { fx, worker, host, absent, grown, stops } = await unlinkedLaunchHarness();
  try {
    host.claudeParents = [fx.child, fx.grandchild, absent];
    const left = await grown();
    assert.equal(left.parents.get(absent.sessionId), undefined);
    host.claudeParents = [...fx.catalog, absent];
    const back = await grown();
    assert.equal(back.parents.get(absent.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(back.parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.deepEqual(stops(), { reread: 3, session: 1, file: 0, path: 0, opening: 0 });
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The roots change between the completed scan and its reuse, and the dispatched session enters the catalog with them.
test('a launch that stopped at its dispatched session links when a root change brings its row', async () => {
  const { fx, root, worker, host, absent, grown, counters } = await unlinkedLaunchHarness();
  try {
    host.repositoryScopeRoots = [root, path.join(root, 'other')];
    host.claudeParents = [...fx.catalog, absent];
    const joined = await grown();
    assert.equal(joined.parents.get(absent.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(joined.parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    const discovery = counters.snapshot().discovery;
    assert.deepEqual([discovery.receiptScanOpens, discovery.receiptScanReuses], [0, 1]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// The reply at 9 minutes reuses the scan that read the store at 0 minutes. So the age bound still counts from 0 minutes. The
// scan at 11 minutes reads the launch that the reused scan skipped.
test('a launch that a reused scan skips is read again by the scan at the age bound', async () => {
  const { worker, absent, grown, advance, stops, counters } = await unlinkedLaunchHarness();
  try {
    advance(9 * 60_000);
    const reused = await grown();
    assert.equal(reused.read, 0);
    assert.deepEqual(stops(), { reread: 0, session: 1, file: 0, path: 0, opening: 0 });
    advance(2 * 60_000);
    const full = await grown();
    assert.equal(full.read, 2, 'the scan at the age bound did not read both launches');
    assert.equal(full.parents.get(absent.sessionId), undefined);
    const discovery = counters.snapshot().discovery;
    assert.deepEqual([discovery.receiptScanReuses, discovery.receiptScanOpensAfterCompletionAge], [1, 1]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// Each receipt slice ends after 16 steps with a reply. Once the marker exists, the worker cancels its own request four receipt
// steps later, inside the second read of the launch whose child grew. That read takes more than 16 steps. After the first slice
// reply, a root change drops the grandchild from the catalog, so the reused scan reads its kept launch to the grandchild again.
// The roots then return, and the next reused scan reads that launch again without its link.
test('a reused receipt scan that a cancel, slice replies and a root change interrupt keeps each link once and counts each read as it ends', async () => {
  const marker = path.join(tempDir('receipt-reuse-cancel-'), 'cancel');
  const cancel = new AbortController();
  const requestStart = 'requests.set(message.id, controller);';
  const step = 'receiptSteps++;';
  const limit = 'receiptSteps >= RECEIPT_STEPS';
  const { fx, root, worker, host, pass, cancelled, settle, charged } = await receiptWalkHarness(
    () =>
      `const reuseFs=require('node:fs'),reusePort=require('node:worker_threads').parentPort;let reuseRequest,reuseSteps=-1;`,
    (code) => {
      for (const text of [requestStart, step, limit, 'if (discoveryYield)'])
        assert.ok(code.includes(text), `the worker source has no ${text}`);
      return code
        .replace(limit, 'receiptSteps >= 16')
        .replace('if (discoveryYield)', 'if (true)')
        .replace(
          requestStart,
          `${requestStart}if (message.request.kind === 'claude-children') reuseRequest = message.id;`,
        )
        .replace(
          step,
          `${step}if(reuseSteps<0&&reuseFs.existsSync(${JSON.stringify(marker)})){reuseFs.rmSync(${JSON.stringify(marker)});reuseSteps=4;}if(reuseSteps>0&&--reuseSteps===0){reusePort.postMessage({repeatedCoverage:'reuse-cancel'});reusePort.emit('message',{cancel:reuseRequest});}`,
        );
    },
    (message) => {
      if (message === 'reuse-cancel') cancel.abort();
    },
  );
  try {
    fx.launch(fx.parent, fx.child);
    fx.launch(fx.child, fx.grandchild);
    fx.launch(fx.parent, fx.grandchild, true, false);
    await settle();
    const counters = new PanelPerformanceCounters(0, 'receipt-reuse-interrupted');
    host.performanceCounters = counters;
    const settled = charged.length;
    growTranscript(fx.child);
    growTranscript(fx.parent);
    fs.writeFileSync(marker, '');
    await cancelled(cancel);
    const prepare = host.prepareClaudeChildren.bind(host);
    let requests = 0;
    host.prepareClaudeChildren = (...args: unknown[]) => {
      if (++requests === 2) {
        host.repositoryScopeRoots = [root, path.join(root, 'other')];
        host.claudeParents = [fx.parent, fx.child];
      }
      return prepare(...args);
    };
    const narrowed = sessionParentIndex((await pass()).references);
    assert.ok(requests > 1, 'the reused scan completed before the root change');
    assert.equal(narrowed.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(
      narrowed.get(fx.grandchild.sessionId),
      undefined,
      'a link to a session that left the catalog survived',
    );
    host.prepareClaudeChildren = prepare;
    host.repositoryScopeRoots = [root];
    host.claudeParents = fx.catalog;
    const reply = await pass();
    const dispatched = reply.references.filter((reference) => reference.kind === 'dispatch');
    assert.deepEqual(
      dispatched.map((reference) => reference.sessionId).sort(),
      [fx.child.sessionId, fx.grandchild.sessionId].sort(),
    );
    const parents = sessionParentIndex(reply.references);
    assert.equal(parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(parents.get(fx.grandchild.sessionId)?.parent, fx.child.sessionId);
    const replies = charged.slice(settled);
    assert.ok(replies.length > 2, `the reused scan took ${replies.length} replies`);
    // Each second read of a launch counts in the reply where its read ends.
    assert.deepEqual(
      replies.map((charges) => charges.receiptScanReuseLaunches ?? 0),
      replies.map((charges) => charges.receiptLaunchesRead ?? 0),
    );
    const discovery = counters.snapshot().discovery;
    assert.deepEqual(
      [
        discovery.receiptScanOpens,
        discovery.receiptScanReuses,
        discovery.receiptScanReuseLaunches,
        discovery.receiptScanReuseLaunchesUnlinked,
      ],
      [0, 2, 3, 1],
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a root change between a completed scan and its reuse drops the link of a session that left and restores it on return', async () => {
  const { fx, root, worker, host, pass, settle } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    fx.launch(fx.child, fx.grandchild);
    await settle();
    const counters = new PanelPerformanceCounters(0, 'receipt-root-change');
    host.performanceCounters = counters;
    host.repositoryScopeRoots = [root, path.join(root, 'other')];
    host.claudeParents = [fx.parent, fx.child];
    const narrowed = sessionParentIndex((await pass()).references);
    assert.equal(narrowed.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(
      narrowed.get(fx.grandchild.sessionId),
      undefined,
      'a link to a session that left the catalog survived',
    );
    host.repositoryScopeRoots = [root];
    host.claudeParents = fx.catalog;
    const restored = sessionParentIndex((await pass()).references);
    assert.equal(restored.get(fx.grandchild.sessionId)?.parent, fx.child.sessionId);
    assert.equal(restored.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    const discovery = counters.snapshot().discovery;
    assert.deepEqual([discovery.receiptScanOpens, discovery.receiptScanReuses], [0, 2]);
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a receipt change between two walked requests scans the store and finds the change', async () => {
  const { fx, worker, pass, walk, settle, checks, age } = await receiptWalkHarness();
  try {
    fx.launch();
    await settle();
    growTranscript(fx.parent);
    await pass();
    fx.launch(fx.parent, fx.grandchild);
    growTranscript(fx.parent);
    assert.equal(await walk(), false);
    // The store ages past the recent-write margin, so the pass follows the store.
    age();
    const before = checks();
    const reply = await pass();
    assert.ok(checks() > before, 'the pass after a receipt change read no receipt');
    assert.ok(
      reply.references.some(
        (reference) => reference.kind === 'dispatch' && reference.sessionId === fx.grandchild.sessionId,
      ),
      'the pass after a receipt change missed the new launch',
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

test('a worker with no held references scans the store in full', async () => {
  const { fx, worker, pass, settle, checks } = await receiptWalkHarness();
  try {
    fx.launch();
    await settle();
    worker.stop();
    growTranscript(fx.parent);
    const before = checks();
    await pass();
    assert.ok(checks() > before, 'a new worker reused references that it does not hold');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// A copy has the same bytes under a new inode, and the opening check of a receipt read refuses it. The catalog row keeps its
// path, so the dispatched session keeps its catalog identity.
test.each(['rewritten in place', 'replaced by a copy'] as const)(
  'a receipt scan checks the opening of a dispatched child whose file was %s',
  async (change) => {
    const { fx, worker, pass, settle } = await receiptWalkHarness();
    try {
      fx.launch();
      await settle();
      if (change === 'rewritten in place')
        fs.writeFileSync(
          fx.child.file,
          `${JSON.stringify({ type: 'user', replaced: true })}
`,
        );
      else {
        fs.copyFileSync(fx.child.file, `${fx.child.file}.copy`);
        fs.renameSync(`${fx.child.file}.copy`, fx.child.file);
      }
      Object.assign(fx.child, revisionOf(fs.statSync(fx.child.file, { bigint: true })));
      growTranscript(fx.parent);
      const reply = await pass();
      assert.ok(
        !reply.references.some(
          (reference) => reference.kind === 'dispatch' && reference.sessionId === fx.child.sessionId,
        ),
        'the receipt scan kept a dispatched child whose opening changed',
      );
    } finally {
      worker.stop();
      vi.unstubAllEnvs();
    }
  },
);

// The replacement store holds only a new launch, so a link that the completed scan read from the first store cannot survive.
test('a receipt store replaced after a completed scan starts the scan from its first entry', async () => {
  const { fx, worker, host, pass, settle } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    await settle();
    const counters = new PanelPerformanceCounters(0, 'receipt-store-replaced');
    host.performanceCounters = counters;
    fs.renameSync(fx.receipts.root, `${fx.receipts.root}-replaced`);
    fx.launch(fx.child, fx.grandchild);
    growTranscript(fx.parent);
    const parents = sessionParentIndex((await pass()).references);
    assert.equal(parents.get(fx.child.sessionId), undefined, 'a link from the replaced store survived');
    assert.equal(parents.get(fx.grandchild.sessionId)?.parent, fx.child.sessionId);
    const discovery = counters.snapshot().discovery;
    assert.deepEqual(
      [
        discovery.receiptScanOpensAfterCompletion,
        discovery.receiptScanOpensAfterCompletionStore,
        discovery.receiptScanReuses,
      ],
      [1, 1, 0],
    );
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// A store directory written within the recent-write margin proves no revision. The test moves the modification time of the
// store ahead of the clock after each write, so both scans read a store without a revision.
test('a completed scan of a store that proved no revision follows the store at once', async () => {
  const { fx, worker, pass, young } = await receiptWalkHarness();
  try {
    fx.launch(fx.parent, fx.child);
    young();
    assert.equal((await pass()).receiptRevision, undefined);
    fx.launch(fx.child, fx.grandchild);
    young();
    growTranscript(fx.parent);
    const parents = sessionParentIndex((await pass()).references);
    assert.equal(parents.get(fx.child.sessionId)?.parent, fx.parent.sessionId);
    assert.equal(parents.get(fx.grandchild.sessionId)?.parent, fx.child.sessionId, 'the scan missed the new launch');
  } finally {
    worker.stop();
    vi.unstubAllEnvs();
  }
});

// A waiting discovery request asks for a reply at the slice boundary. These fixtures request each narrowed slice.
function narrowReceiptBudget(code: string): string {
  const limit = 'receiptSteps >= RECEIPT_STEPS';
  assert.equal(code.split(limit).length - 1, 1, 'The receipt step limit did not match');
  return code.replace(limit, 'receiptSteps >= 256').replace('if (discoveryYield)', 'if (true)');
}

// The worker lists the receipt store's launch directories first, or last when asked, and reports when it has listed every
// launch directory. It also reports each later opening of the store, which starts a receipt scan again from its first entry.
const launchesFirst = (store: string, last = false) =>
  `const orderFs=require('node:fs'),orderPort=require('node:worker_threads').parentPort,orderOpen=orderFs.opendirSync;let orderOpens=0;orderFs.opendirSync=function(p,...a){const dir=orderOpen.call(this,p,...a);if(String(p)!==${JSON.stringify(store)})return dir;orderPort.postMessage({repeatedCoverage:++orderOpens>1?'receipt-store-reopened':'receipt-store-opened'});const entries=[];for(let entry;(entry=dir.readSync());)entries.push(entry);const launch=(entry)=>entry.isDirectory()&&!entry.name.endsWith('-1111-2222-3333-444444444444');entries.sort((a,b)=>${last ? 1 : -1}*(Number(launch(a))-Number(launch(b))));let seen=0;const launches=entries.filter(launch).length;let reported=false;return{readSync(){const entry=entries.shift()??null;if(entry&&launch(entry))seen++;if(!reported&&(!entry||seen===launches&&(${last}||!launch(entry)))){reported=true;orderPort.postMessage({repeatedCoverage:'receipt-launches-read'});}return entry;},closeSync(){dir.closeSync();}};};`;

test.each(['added', 'requester added', 'removed', 'requester removed', 'added before the launches are read'] as const)(
  'receipt discovery completes while repository roots change, with a session %s',
  async (variant) => {
    // The early variant changes the roots before the scan lists any launch, so each launch looks up the new catalog.
    const early = variant === 'added before the launches are read';
    const change = early ? 'added' : variant;
    for (const throughHost of [true, false]) {
      const root = tempDir('receipt-worker-roots-');
      const fx = receiptDispatchFixture(root, 'claude', 'codex');
      fs.mkdirSync(fx.receipts.root, { recursive: true });
      for (let index = 0; index < 300; index++)
        fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
      fx.launch(fx.parent, fx.child);
      fx.launch(fx.child, fx.grandchild);
      const before =
        change === 'added'
          ? [fx.parent, fx.child]
          : change === 'requester added'
            ? [fx.child, fx.grandchild]
            : fx.catalog;
      const after = {
        added: fx.catalog,
        'requester added': fx.catalog,
        removed: [fx.parent, fx.child],
        'requester removed': [fx.child, fx.grandchild],
      }[change];
      // Each receipt link whose requester and dispatched session are both in the final catalog.
      const links = {
        added: [
          [fx.child.sessionId, fx.parent.sessionId],
          [fx.grandchild.sessionId, fx.child.sessionId],
        ],
        'requester added': [
          [fx.child.sessionId, fx.parent.sessionId],
          [fx.grandchild.sessionId, fx.child.sessionId],
        ],
        removed: [[fx.child.sessionId, fx.parent.sessionId]],
        'requester removed': [[fx.grandchild.sessionId, fx.child.sessionId]],
      }[change];
      let launchesRead = false;
      let storeOpened = false;
      let reopened = 0;
      // A frozen clock ends every pass on its step and byte allowances, so each run reads the store in the same passes.
      const worker = new ProgressiveWorker(
        `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;` +
          launchesFirst(fx.receipts.root, early) +
          narrowReceiptBudget(source),
        undefined,
        (file) => {
          if (file === 'receipt-store-opened') storeOpened = true;
          if (file === 'receipt-launches-read') launchesRead = true;
          if (file === 'receipt-store-reopened') reopened++;
        },
      );
      const discovery = throughHost ? await receiptDiscoveryHost(worker, [root], before) : undefined;
      try {
        let changed = false;
        let completed: ProgressiveResult | null = null;
        let roots = [root];
        for (let pass = 0; pass < 100 && !completed; pass++) {
          const generation = pass + 1;
          // Once the launches are read, every pass names other roots, as worker worktrees come and go.
          roots = changed ? [root, path.join(root, pass % 2 ? 'worker-a' : 'worker-b')] : [root];
          const catalog = changed ? after : before;
          let result: ProgressiveResult | null;
          if (discovery) {
            Object.assign(discovery.host, {
              refreshGeneration: generation,
              repositoryScopeRoots: roots,
              claudeParents: catalog,
              catalog: { sessions: catalog },
              authoritativeCatalog: catalog,
            });
            assert.equal(await discovery.host.prepareClaudeChildren(generation, new AbortController().signal), true);
            result = discovery.replies.last;
          } else
            result = await worker.run(
              { kind: 'claude-children', parents: catalog, catalog, repositoryRoots: roots },
              generation,
              new AbortController().signal,
            );
          assert.ok(result);
          if (result.value.kind === 'claude-children' && !discovery?.host.dispatchDiscoveryPending) completed = result;
          else if (early ? storeOpened && !changed : launchesRead) {
            assert.equal(launchesRead, !early, 'The roots changed after the wrong part of the receipt scan');
            changed = true;
          }
        }
        assert.ok(completed?.value.kind === 'claude-children', 'Receipt discovery never completed while roots changed');
        assert.ok(changed, 'Receipt discovery completed before the roots changed');
        assert.equal(reopened, 0, 'A root change started the receipt scan again from the first receipt');
        // A session the new roots add gains its receipt link, and a session they drop keeps none.
        assert.deepEqual(
          completed.value.references.map((reference) => [reference.sessionId, reference.parentSessionId]).sort(),
          links.sort(),
          JSON.stringify(completed.value.references),
        );
        if (discovery) {
          assert.equal(discovery.host.discoveryComplete?.scope, JSON.stringify(roots));
          assert.deepEqual([...discovery.host.discoveryComplete!.files].sort(), after.map((row) => row.file).sort());
        }
      } finally {
        worker.stop();
      }
    }
  },
);

// The worker appends one record to a live transcript after every read that reaches bytes no earlier read of it reached, as an
// agent writing that session would.
const liveWriters = (files: readonly string[]) =>
  `const liveFs=require('node:fs'),livePort=require('node:worker_threads').parentPort,liveFiles=new Set(${JSON.stringify(files.map((file) => normalizeFsPath(file)))}),liveFds=new Map(),liveEnds=new Map(),liveOpen=liveFs.openSync,liveRead=liveFs.readSync,liveClose=liveFs.closeSync;let liveAppends=0;liveFs.openSync=function(p,...a){const fd=liveOpen.call(this,p,...a);const key=String(p).replace(/\\\\/g,'/').toLowerCase();for(const file of liveFiles)if(file.replace(/\\\\/g,'/').toLowerCase()===key)liveFds.set(fd,String(p));return fd;};liveFs.closeSync=function(fd,...a){liveFds.delete(fd);return liveClose.call(this,fd,...a);};liveFs.readSync=function(fd,...a){const count=liveRead.call(this,fd,...a);const file=liveFds.get(fd);if(file){const at=typeof a[3]==='number'?a[3]:null,reached=liveEnds.get(file)??0;if(at!==null&&at+count<=reached)return count;if(at!==null)liveEnds.set(file,at+count);liveFs.appendFileSync(file,JSON.stringify({type:'progress',data:{n:++liveAppends}})+'\\n');if(liveAppends%64===1)livePort.postMessage({repeatedCoverage:'live-append'});}return count;};`;

// The worker reports each opening of the receipt store and each entry the scan reads from it.
const receiptEntries = (store: string) =>
  `const entryFs=require('node:fs'),entryPort=require('node:worker_threads').parentPort,entryOpen=entryFs.opendirSync;entryFs.opendirSync=function(p,...a){const dir=entryOpen.call(this,p,...a);if(String(p)!==${JSON.stringify(store)})return dir;entryPort.postMessage({repeatedCoverage:'receipt-store-opened'});const read=dir.readSync.bind(dir);dir.readSync=function(){entryPort.postMessage({repeatedCoverage:'receipt-entry'});return read();};return dir;};`;

// Writers that append during every forward read leave no quiet forward read. Writers on their own clock append every millisecond,
// so their appends also land during check reads. A pass still completes, so discovery publishes in a few continuations.
// Catalog refreshes cancel continuations during the receipt scan and change the repository roots, and the scan keeps its place.
test.each(['during each forward read', 'on their own clock'])(
  'receipt discovery publishes while several Claude roots keep appending %s',
  async (writer) => {
    const root = tempDir('receipt-worker-live-');
    const fx = receiptDispatchFixture(root, 'claude', 'codex');
    fs.mkdirSync(fx.receipts.root, { recursive: true });
    for (let index = 0; index < 300; index++)
      fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
    fx.launch(fx.parent, fx.child);
    fx.launch(fx.child, fx.grandchild);
    const projects = path.dirname(fx.parent.file);
    const live = Array.from({ length: 4 }, (_, index) => {
      const sessionId = `${String(index).repeat(8)}-5555-6666-7777-888888888888`;
      const file = path.join(projects, `${sessionId}.jsonl`);
      const padding = 'x'.repeat(4096);
      fs.writeFileSync(
        file,
        [
          {
            type: 'user',
            uuid: sessionId,
            sessionId,
            cwd: root,
            message: { role: 'user', content: 'Keep working.' },
          },
          ...Array.from({ length: 64 }, () => ({ type: 'progress', data: { padding } })),
        ]
          .map((row) => JSON.stringify(row))
          .join('\n') + '\n',
      );
      return {
        file,
        sessionId,
        agent: 'claude' as const,
        cwd: root,
        ...revisionOf(fs.statSync(file, { bigint: true })),
      };
    });
    const catalog = [...fx.catalog, ...live];
    let appends = 0;
    let openings = 0;
    let cancelled = 0;
    let current = new AbortController();
    let currentGeneration = 0;
    const clock = writer === 'on their own clock';
    const requestStart = 'requests.set(message.id, controller);';
    assert.equal(source.split(requestStart).length - 1, 1, 'Worker request instrumentation did not match');
    const instrumented = narrowReceiptBudget(source).replace(
      requestStart,
      `${requestStart} if (message.request.kind === 'claude-children') entryActive = { id: message.id, generation: message.generation, armed: entryOpened && message.generation % 2 === 0 };`,
    );
    const cancelReceiptEntry = `const entryPort=require('node:worker_threads').parentPort,entryFs=require('node:fs'),entryOpen=entryFs.opendirSync;let entryActive,entryOpened=false;entryFs.opendirSync=function(p,...a){const dir=entryOpen.call(this,p,...a);if(String(p)!==${JSON.stringify(fx.receipts.root)})return dir;entryOpened=true;entryPort.postMessage({repeatedCoverage:'receipt-store-opened'});const read=dir.readSync.bind(dir);dir.readSync=function(){if(entryActive?.armed){entryActive.armed=false;entryPort.emit('message',{cancel:entryActive.id});entryPort.postMessage({repeatedCoverage:'receipt-cancel:'+entryActive.generation});}return read();};return dir;};`;
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;` +
        (clock ? '' : liveWriters(live.map((row) => row.file))) +
        cancelReceiptEntry +
        instrumented,
      undefined,
      (file) => {
        if (file === 'live-append') appends++;
        if (file === 'receipt-store-opened') openings++;
        if (file === `receipt-cancel:${currentGeneration}`) current.abort();
      },
    );
    const discovery = await receiptDiscoveryHost(worker, [root], catalog);
    const ends = { transcript: 0, receipt: 0, other: 0 };
    const stop = clock
      ? await clockWriter(
          live.map((row) => row.file),
          1,
          JSON.stringify({ type: 'progress', data: { n: 1 } }) + String.fromCharCode(10),
        )
      : undefined;
    try {
      let completed: ProgressiveResult | null = null;
      let pass = 0;
      for (; pass < 60 && !completed; pass++) {
        current = new AbortController();
        // Once the receipt scan has opened, every other continuation is cancelled during it, and the roots change once.
        currentGeneration = pass + 1;
        if (openings > 0) discovery.host.repositoryScopeRoots = [root, path.join(root, 'worker-a')];
        discovery.host.refreshGeneration = currentGeneration;
        const prepared = await discovery.host.prepareClaudeChildren(pass + 1, current.signal);
        if (current.signal.aborted) {
          assert.equal(prepared, false);
          cancelled++;
          continue;
        }
        assert.equal(prepared, true);
        const result = discovery.replies.last;
        assert.ok(result);
        const charges = result.value.kind === 'stale' ? undefined : (result.value as { charges?: any }).charges;
        ends.transcript += charges?.transcriptPassEnds ?? 0;
        ends.receipt += charges?.receiptPassEnds ?? 0;
        ends.other += charges?.otherPassEnds ?? 0;
        if (result.value.kind === 'claude-children' && !discovery.host.dispatchDiscoveryPending) completed = result;
      }
      assert.ok(
        completed?.value.kind === 'claude-children',
        `Discovery never published under live writers after ${pass} continuations: ${JSON.stringify(ends)}, ${appends} append notices`,
      );
      assert.ok(
        pass <= 16,
        `Discovery took ${pass} continuations to publish under live writers: ${JSON.stringify(ends)}, ${cancelled} cancelled, ${openings} store openings`,
      );
      if (stop) appends = (await stop()).length;
      assert.ok(appends > 0, 'The live writers never appended');
      assert.ok(cancelled >= 2, `Only ${cancelled} continuations were cancelled during the receipt scan`);
      assert.equal(openings, 1, 'A cancelled continuation started the receipt scan again from its first entry');
      assert.deepEqual(
        sessionParentIndex(completed.value.references).get(fx.child.sessionId)?.parent,
        fx.parent.sessionId,
      );
    } finally {
      await stop?.();
      worker.stop();
    }
  },
);

// The worker reports a new identity for the receipt store once the replacement marker exists, as a replaced directory would.
const replacedStore = (store: string, marker: string) =>
  `const idFs=require('node:fs'),idStat=idFs.statSync;idFs.statSync=function(p,...a){const stat=idStat.call(this,p,...a);if(String(p)===${JSON.stringify(store)}&&idFs.existsSync(${JSON.stringify(marker)}))stat.ino+=typeof stat.ino==='bigint'?1n:1;return stat;};`;

// The worker replaces the store when the scan reads past its last entry: it removes the launch and creates the replacement marker.
const replacedAtStoreEnd = (store: string, marker: string, launchId: string) =>
  `const endFs=require('node:fs'),endPath=require('node:path'),endOpen=endFs.opendirSync;endFs.opendirSync=function(p,...a){const dir=endOpen.call(this,p,...a);if(String(p)!==${JSON.stringify(store)})return dir;const read=dir.readSync.bind(dir);dir.readSync=function(){const entry=read();if(entry===null&&!endFs.existsSync(${JSON.stringify(marker)})){for(const name of endFs.readdirSync(${JSON.stringify(store)}))if(name.startsWith(${JSON.stringify(launchId)}))endFs.rmSync(endPath.join(${JSON.stringify(store)},name),{recursive:true,force:true});endFs.writeFileSync(${JSON.stringify(marker)},'');}return entry;};return dir;};`;

test.each(['during the scan', 'after the last store entry'])(
  'a receipt store replaced %s starts the receipt scan again once, and discovery still publishes',
  async (when) => {
    const root = tempDir('receipt-worker-replaced-');
    const fx = receiptDispatchFixture(root, 'claude', 'codex');
    fs.mkdirSync(fx.receipts.root, { recursive: true });
    for (let index = 0; index < 300; index++)
      fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
    const { launchId } = fx.launch(fx.parent, fx.child);
    fx.launch(fx.child, fx.grandchild);
    const marker = path.join(root, 'store-replaced');
    // The replacement store holds every entry except the first launch, so a link from the old store cannot survive the
    // replacement, while the second launch still publishes its link.
    const replace = () => {
      for (const name of fs.readdirSync(fx.receipts.root))
        if (name.startsWith(launchId)) fs.rmSync(path.join(fx.receipts.root, name), { recursive: true, force: true });
      fs.writeFileSync(marker, '');
    };
    let openings = 0;
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;` +
        receiptEntries(fx.receipts.root) +
        replacedStore(fx.receipts.root, marker) +
        (when === 'during the scan' ? '' : replacedAtStoreEnd(fx.receipts.root, marker, launchId)) +
        narrowReceiptBudget(source),
      undefined,
      (file) => {
        if (file === 'receipt-store-opened') openings++;
      },
    );
    try {
      let completed: ProgressiveResult | null = null;
      for (let pass = 0; pass < 40 && !completed; pass++) {
        if (when === 'during the scan' && openings > 0 && !fs.existsSync(marker)) replace();
        const result = await worker.run(
          { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
          pass + 1,
          new AbortController().signal,
        );
        assert.ok(result);
        if (result.value.kind === 'claude-children' && !result.value.continuation) completed = result;
      }
      assert.ok(
        completed?.value.kind === 'claude-children',
        'Receipt discovery never completed after the store changed',
      );
      assert.equal(
        sessionParentIndex(completed.value.references).get(fx.child.sessionId),
        undefined,
        'A link from the replaced store survived the replacement',
      );
      assert.equal(
        sessionParentIndex(completed.value.references).get(fx.grandchild.sessionId)?.parent,
        fx.child.sessionId,
        'The replacement store published no link for the launch it holds',
      );
      assert.equal(openings, 2, 'The replaced store did not start the receipt scan again exactly once');
    } finally {
      worker.stop();
    }
  },
);

test('receipt discovery revisits pending identity and discards cancelled scope generations', async () => {
  const root = tempDir('receipt-worker-pending-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  const launch = fx.launch(fx.parent, fx.child, false, false);
  const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + source);
  const request = {
    kind: 'claude-children' as const,
    parents: fx.catalog,
    catalog: fx.catalog,
    repositoryRoots: [root],
  };
  const finish = async (scope = request) => {
    for (let pass = 0; pass < 50; pass++) {
      const result = await worker.run(scope, 2, new AbortController().signal);
      if (result?.value.kind === 'claude-children') return result.value;
    }
    throw new Error('Receipt discovery did not settle');
  };
  try {
    assert.equal((await finish()).references.length, 0);
    fx.accept(launch.launchId);
    ageReceiptStore(fx);
    const found = await finish();
    assert.equal(sessionParentIndex(found.references).get(fx.child.sessionId)?.owned, true);
    const controller = new AbortController();
    controller.abort();
    assert.equal(await worker.run(request, 1, controller.signal), null);
    const outside = await finish({
      ...request,
      catalog: [fx.child],
      parents: [fx.child],
      repositoryRoots: [path.join(root, 'other')],
    });
    assert.equal(outside.references.length, 0);
  } finally {
    worker.stop();
  }
});

test('receipt worker admission preserves ownership, competing claims and native source identity', async () => {
  for (const mode of [
    'reader',
    'conflict',
    'ambiguous',
    'replacement',
    'fallback',
    'refused',
    'truncated',
    'transcript',
    'opening',
    'native',
  ] as const) {
    const root = tempDir('receipt-worker-policy-');
    const fx = receiptDispatchFixture(root, 'claude', 'codex');
    const fault = path.join(root, 'receipt-fault');
    const reached = path.join(root, 'receipt-fault-reached');
    let prefix = '';
    if (mode === 'fallback') {
      fs.mkdirSync(fx.home);
      fs.writeFileSync(path.join(fx.home, 'dispatch'), 'unavailable');
      fs.appendFileSync(
        fx.parent.file,
        claudeDispatchTranscript(
          'python dispatch.py --arc-dispatch',
          `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${fx.child.sessionId}"}`,
        )
          .map((row) => JSON.stringify(row) + '\n')
          .join(''),
      );
    } else {
      const first = fx.launch(fx.parent, fx.child, true, mode !== 'native' && mode !== 'transcript');
      if (mode === 'reader') fx.launch(fx.parent, fx.child, false);
      if (mode === 'conflict') fx.launch(fx.grandchild, fx.child);
      if (
        mode === 'refused' ||
        mode === 'truncated' ||
        mode === 'transcript' ||
        mode === 'opening' ||
        mode === 'native'
      ) {
        const second = fx.launch(fx.grandchild, fx.child, true, mode !== 'native');
        fs.writeFileSync(fault, mode);
        const target = path.join(fx.receipts.root, second.launchId, 'startup.json');
        prefix = `const refusalFs=require('node:fs'),refusalOpen=refusalFs.openSync,refusalDirectory=refusalFs.opendirSync;
          const refusalActive=()=>refusalFs.existsSync(${JSON.stringify(fault)});
          const refusalError=()=>{refusalFs.writeFileSync(${JSON.stringify(reached)},'reached');return Object.assign(new Error('Receipt evidence is unavailable.'),{code:'EACCES'});};
          refusalFs.openSync=function(p,...args){if((${JSON.stringify(mode)}==='refused'||${JSON.stringify(mode)}==='transcript')&&refusalActive()&&String(p)===${JSON.stringify(target)})throw refusalError();return refusalOpen.call(this,p,...args);};
          refusalFs.opendirSync=function(p,...args){if(String(p)===${JSON.stringify(fx.receipts.root)}&&refusalActive()){
            if(${JSON.stringify(mode)}==='opening')throw refusalError();
            if(${JSON.stringify(mode)}==='truncated'||${JSON.stringify(mode)}==='native'){
              const dir=refusalDirectory.call(this,p,...args),entries=refusalFs.readdirSync(p,{withFileTypes:true});let visited=false;
              dir.readSync=function(){if(!visited){visited=true;return entries.find(e=>e.name===${JSON.stringify(first.launchId)});}throw refusalError();};return dir;
            }
          }return refusalDirectory.call(this,p,...args);};`;
        if (mode === 'opening' || mode === 'transcript')
          fs.appendFileSync(
            fx.parent.file,
            claudeDispatchTranscript(
              'python dispatch.py --arc-dispatch',
              `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${fx.child.sessionId}"}`,
            )
              .map((row) => JSON.stringify(row) + '\n')
              .join(''),
          );
      }
      if (mode === 'ambiguous') fx.catalog.push({ ...fx.child, file: fx.child.file + '.other' });
      if (mode === 'replacement') {
        fs.renameSync(fx.child.file, fx.child.file + '.accepted');
        fs.copyFileSync(fx.child.file + '.accepted', fx.child.file);
      }
    }
    if (mode === 'refused' || mode === 'truncated' || mode === 'transcript') {
      const control = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + source);
      try {
        const result = await completeDiscovery(
          control,
          { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
          1,
          new AbortController().signal,
        );
        assert.ok(result?.value.kind === 'claude-children');
        assert.equal(sessionParentIndex(result.value.references).get(fx.child.sessionId), undefined);
        assert.equal(
          result.value.references.filter((reference) => reference.sessionId === fx.child.sessionId).length,
          2,
        );
      } finally {
        control.stop();
      }
    }
    const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + prefix + source);
    try {
      const request = {
        kind: 'claude-children' as const,
        parents: fx.catalog,
        catalog: fx.catalog,
        repositoryRoots: [root],
      };
      if (mode === 'refused' || mode === 'truncated' || mode === 'transcript') {
        let held = false;
        for (let pass = 0; pass < 50; pass++) {
          const pending = await worker.run(request, 1, new AbortController().signal);
          assert.notEqual(
            pending?.value.kind,
            'claude-children',
            'Incomplete receipt competition published a complete result',
          );
          if (pending?.value.kind === 'claude-children-progress' && fs.existsSync(reached)) {
            held = true;
            break;
          }
        }
        assert.equal(held, true, 'The competing receipt never reached its refused read');
        const cancelled = new AbortController();
        cancelled.abort();
        assert.equal(await worker.run(request, 2, cancelled.signal), null);
        fs.unlinkSync(fault);
      }
      const result = await completeDiscovery(worker, request, 3, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children');
      const edge = sessionParentIndex(result.value.references).get(fx.child.sessionId);
      if (mode === 'reader' || mode === 'fallback' || mode === 'opening') {
        assert.equal(edge?.parent, fx.parent.sessionId);
        assert.equal(edge?.owned === true, mode === 'reader');
        assert.equal(result.value.dispatchFacts.filter((facts) => facts.sessionId === fx.child.sessionId).length, 1);
        assert.equal(agentRunAnswer(false, fx.child.sessionId, new Set(), false, true, edge?.owned), mode !== 'reader');
      } else {
        assert.equal(edge, undefined, mode);
        assert.ok(!result.value.dispatchFacts.some((facts) => facts.sessionId === fx.child.sessionId), mode);
        if (mode === 'conflict' || mode === 'refused' || mode === 'truncated' || mode === 'transcript')
          assert.equal(
            result.value.references.filter((reference) => reference.sessionId === fx.child.sessionId).length,
            2,
          );
      }
      if (mode === 'opening' || mode === 'native') assert.equal(fs.existsSync(reached), true);
    } finally {
      worker.stop();
    }
  }
});

test('receipt discovery defers a changing accepted source until a quiet epoch', async () => {
  const root = tempDir('receipt-worker-growing-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fx.launch();
  const prefix = `const receiptFs=require('node:fs');const receiptOpen=receiptFs.openSync,receiptRead=receiptFs.readSync;const receiptFiles=new Map();let receiptStartup=false,receiptChanged=false;receiptFs.openSync=function(p,...a){const fd=receiptOpen.call(this,p,...a);receiptFiles.set(fd,String(p));if(String(p).endsWith('startup.json'))receiptStartup=true;return fd;};receiptFs.readSync=function(fd,...a){const n=receiptRead.call(this,fd,...a);if(receiptStartup&&!receiptChanged&&receiptFiles.get(fd)===${JSON.stringify(fx.child.file)}){receiptChanged=true;receiptFs.appendFileSync(${JSON.stringify(fx.child.file)},String.fromCharCode(10));}return n;};`;
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + quietReceiptClock() + prefix + source,
  );
  const request = {
    kind: 'claude-children' as const,
    parents: fx.catalog,
    catalog: fx.catalog,
    repositoryRoots: [root],
  };
  try {
    let first: ProgressiveResult | null = null;
    for (let pass = 0; pass < 100; pass++) {
      first = await worker.run(request, 1, new AbortController().signal);
      if (first?.value.kind === 'claude-children') break;
    }
    assert.ok(first?.value.kind === 'claude-children');
    assert.ok(!first.value.references.some((reference) => reference.sessionId === fx.child.sessionId));
    const quiet = await completeDiscovery(worker, request, 1, new AbortController().signal);
    assert.ok(quiet?.value.kind === 'claude-children');
    assert.equal(sessionParentIndex(quiet.value.references).get(fx.child.sessionId)?.parent, fx.parent.sessionId);
  } finally {
    worker.stop();
  }
});

test('cancelled receipt discovery keeps its scan for a later generation, which publishes for its own scope', async () => {
  const root = tempDir('receipt-worker-cancel-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fx.launch();
  const closed = path.join(root, 'closed');
  const prefix = `const epochFs=require('node:fs'),epochPort=require('node:worker_threads').parentPort,epochOpen=epochFs.opendirSync;let epochSent=false;epochFs.opendirSync=function(p,...a){const dir=epochOpen.call(this,p,...a);if(String(p)!==${JSON.stringify(fx.receipts.root)})return dir;epochPort.postMessage({repeatedCoverage:'receipt-open'});if(!epochSent){epochSent=true;const close=dir.closeSync;dir.closeSync=function(){const result=close.call(this);epochFs.writeFileSync(${JSON.stringify(closed)},'closed');return result;};epochPort.emit('message',{cancel:1});}return dir;};`;
  const controller = new AbortController();
  let selected: Promise<ProgressiveResult | null> | undefined;
  let openings = 0;
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + prefix + source,
    undefined,
    (file) => {
      if (file !== 'receipt-open') return;
      if (++openings > 1) return;
      selected = worker.run({ kind: 'metadata', session: fx.child }, 2, new AbortController().signal);
      controller.abort();
    },
  );
  try {
    const cancelled = worker.run(
      { kind: 'claude-children', parents: fx.catalog, catalog: fx.catalog, repositoryRoots: [root] },
      1,
      controller.signal,
    );
    assert.equal(await cancelled, null);
    assert.ok(selected);
    assert.ok(await selected);
    const result = await completeDiscovery(
      worker,
      {
        kind: 'claude-children',
        parents: [fx.child],
        catalog: [fx.child],
        repositoryRoots: [path.join(root, 'outside')],
      },
      3,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(result.value.references, []);
    assert.equal(openings, 1, 'The later generation started the receipt scan again');
    assert.ok(fs.existsSync(closed), 'The finished receipt scan kept its directory open');
  } finally {
    controller.abort();
    worker.stop();
  }
});

test('commit ownership reservations survive changed relationships and parser generations without refunds', () => {
  const parent = { file: 'parent', sessionId: 'parent', revision: { dev: 1, ino: 1, size: 100, mtimeMs: 1 } };
  const child = { file: 'child', sessionId: 'child', revision: { dev: 1, ino: 2, size: 100, mtimeMs: 1 } };
  const ledger = new CommitRepositoryReservations();
  for (let attempt = 0; attempt < 128; attempt++) {
    const allowance = ledger.reserve(
      { ...parent, sessionId: String(attempt) },
      { ...child, file: 'changed-path-' + attempt },
    );
    assert.equal(allowance.parentBytes + allowance.childBytes, 1024 * 1024);
  }
  assert.equal(ledger.bytes(parent), 64 * 1024 * 1024);
  assert.deepEqual(ledger.reserve(parent, child), { parentBytes: 0, childBytes: 0 });
  assert.equal(
    ledger.reserve({ ...parent, revision: { ...parent.revision, size: 101 } }, child).parentBytes,
    512 * 1024,
  );
});

test('cancelled commit ownership reads retain host reservations', { timeout: 90_000 }, async () => {
  const directory = tempDir('commit-worker-cancel-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childFile = path.join(directory, 'child.jsonl');
  const marker = path.join(directory, 'reading');
  fs.writeFileSync(parentFile, '{"type":"session_meta","payload":{"id":"parent"}}\n');
  fs.writeFileSync(childFile, '{"type":"session_meta","payload":{"id":"child","parent_thread_id":"parent"}}\n');
  const sourceOf = (file: string, sessionId: string) => {
    const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId, revision: { size, mtimeMs, dev, ino } };
  };
  const parent = sourceOf(parentFile, 'parent');
  const child = sourceOf(childFile, 'child');
  const ledger = new CommitRepositoryReservations();
  const prelude = `const blockingFs=require('node:fs'); const originalRead=blockingFs.readSync; blockingFs.readSync=function(...args){const bytes=originalRead.apply(this,args);blockingFs.writeFileSync(${JSON.stringify(marker)},'reading');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);return bytes;};`;
  const worker = new ProgressiveWorker(prelude + source);
  const controller = new AbortController();
  const allowance = ledger.reserve(parent, child);
  const pending = worker.run(
    {
      kind: 'commit-repositories',
      parent,
      child,
      commits: [],
      parserVersion: COMMIT_REPOSITORY_PARSER_VERSION,
      token: null,
      ...allowance,
    },
    0,
    controller.signal,
  );
  try {
    await vi.waitFor(() => assert.ok(fs.existsSync(marker)), { timeout: 5000, interval: 1 });
    controller.abort();
    assert.equal(await pending, null);
    assert.equal(ledger.bytes(parent), 512 * 1024);
    assert.equal(ledger.bytes(child), 512 * 1024);
  } finally {
    worker.stop();
  }
});

test('commit ownership workers resume a parent across children and reject changed source revisions', async () => {
  const directory = tempDir('commit-worker-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childFile = path.join(directory, 'child.jsonl');
  const record = (type: string, payload: object) =>
    JSON.stringify({ type, timestamp: '2026-08-25T12:00:00Z', payload }) + '\n';
  const command = worktreeCreationCommand(['C:/first']);
  fs.writeFileSync(
    parentFile,
    record('session_meta', { id: 'parent' }) +
      record('event_msg', { type: 'task_started', turn_id: 'parent-turn' }) +
      record('turn_context', { turn_id: 'parent-turn', current_date: '2026-08-25' }) +
      record('ignored', { padding: 'x'.repeat(2 * 1024 * 1024) }) +
      record('event_msg', {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          command: ['powershell.exe', '-Command', command],
          parsed_cmd: [{ cmd: command }],
          cwd: 'file:///C:/outer',
          stdout: '',
          status: 'completed',
          exit_code: 0,
          started_at_ms: 1,
          completed_at_ms: 2,
        },
      }),
  );
  const hash = 'a'.repeat(40);
  const epoch = Date.parse('2026-08-25T12:00:00Z');
  const writeChild = (id: string) =>
    fs.writeFileSync(
      childFile,
      record('session_meta', { id, parent_thread_id: 'parent' }) +
        record('event_msg', { type: 'task_started', turn_id: 'child-turn' }) +
        record('turn_context', { turn_id: 'child-turn', current_date: '2026-08-25' }) +
        record('event_msg', {
          type: 'item_completed',
          item: {
            type: 'CommandExecution',
            command: ['powershell.exe', '-Command', 'git commit -m recorded'],
            parsed_cmd: [{ cmd: 'git commit -m recorded' }],
            cwd: 'file:///C:/outer',
            stdout: `[main ${hash.slice(0, 7)}] Recorded`,
            status: 'completed',
            exit_code: 0,
            started_at_ms: epoch + 2,
            completed_at_ms: epoch + 3,
          },
        }) +
        record('event_msg', {
          type: 'item_completed',
          item: {
            type: 'CommandExecution',
            command: ['powershell.exe', '-Command', 'python report.py'],
            parsed_cmd: [{ cmd: 'python report.py' }],
            cwd: 'file:///C:/outer',
            stdout: JSON.stringify({ sha: hash, repository: 'C:/first/.claude/worktrees/worker' }),
            status: 'completed',
            exit_code: 0,
            started_at_ms: 3,
            completed_at_ms: 4,
          },
        }),
    );
  writeChild('child');
  const sourceOf = (file: string, sessionId: string) => {
    const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId, revision: { size, mtimeMs, dev, ino } };
  };
  const ledger = new CommitRepositoryReservations();
  // A commit ownership scan stops after 15 ms of the worker clock. This clock never advances, so a loaded machine
  // cannot leave a scan pending, and only the byte allowance splits the parent across requests.
  const worker = new ProgressiveWorker('Date.now=()=>0;' + source);
  fs.writeFileSync(
    childFile,
    fs
      .readFileSync(childFile, 'utf8')
      .replace('"started_at_ms":3', '"started_at_ms":' + (epoch + 3))
      .replace('"completed_at_ms":4', '"completed_at_ms":' + (epoch + 4)),
  );
  let request = {
    kind: 'commit-repositories' as const,
    parent: sourceOf(parentFile, 'parent'),
    child: sourceOf(childFile, 'child'),
    commits: [
      {
        sha: hash,
        at: epoch + 3,
        evidenceAt: epoch + 4,
        dirs: ['C:/first/.claude/worktrees/worker'],
        turnId: 'child-turn',
      },
    ],
    parserVersion: COMMIT_REPOSITORY_PARSER_VERSION,
    token: null as string | null,
    parentBytes: 0,
    childBytes: 0,
  };
  try {
    let result;
    for (let attempt = 0; attempt < 16; attempt++) {
      request = { ...request, ...ledger.reserve(request.parent, request.child) };
      result = await worker.run(request, attempt, new AbortController().signal);
      assert.ok(result?.value.kind === 'commit-repositories');
      assert.ok(result.value.readBytes.parent + result.value.readBytes.child <= 1024 * 1024);
      if (result.value.status !== 'pending') break;
      request.token = result.value.token;
    }
    assert.ok(result?.value.kind === 'commit-repositories');
    assert.equal(result.value.status, 'complete');
    assert.equal(result.value.targets[0].dirs[0], 'C:/first');
    writeChild('second-child');
    fs.writeFileSync(
      childFile,
      fs
        .readFileSync(childFile, 'utf8')
        .replace('"started_at_ms":3', '"started_at_ms":' + (epoch + 3))
        .replace('"completed_at_ms":4', '"completed_at_ms":' + (epoch + 4)),
    );
    request = {
      ...request,
      child: sourceOf(childFile, 'second-child'),
      token: null,
      ...ledger.reserve(request.parent, sourceOf(childFile, 'second-child')),
    };
    const shared = await worker.run(request, 20, new AbortController().signal);
    assert.ok(shared?.value.kind === 'commit-repositories');
    assert.equal(shared.value.status, 'complete');
    assert.equal(shared.value.readBytes.parent, 0, 'the complete parent was reread for another child');
    fs.appendFileSync(parentFile, record('ignored', {}));
    const stale = await worker.run(request, 21, new AbortController().signal);
    assert.ok(stale?.value.kind === 'commit-repositories');
    assert.equal(stale.value.status, 'stale');
    assert.deepEqual(stale.value.targets, []);
  } finally {
    worker.stop();
  }
});

// Children of one parent each record a commit and its evidence after ignored records. On the sliced worker clock each
// request classifies one record of each source, so every child scan takes several requests.
function commitSiblings(prefix: string, count: number) {
  const directory = tempDir(prefix);
  const parentFile = path.join(directory, 'parent.jsonl');
  const record = (type: string, payload: object) =>
    JSON.stringify({ type, timestamp: '2026-08-25T12:00:00Z', payload }) + '\n';
  const command = worktreeCreationCommand(['C:/first']);
  fs.writeFileSync(
    parentFile,
    record('session_meta', { id: 'parent' }) +
      record('event_msg', { type: 'task_started', turn_id: 'parent-turn' }) +
      record('turn_context', { turn_id: 'parent-turn', current_date: '2026-08-25' }) +
      record('event_msg', {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          command: ['powershell.exe', '-Command', command],
          parsed_cmd: [{ cmd: command }],
          cwd: 'file:///C:/outer',
          stdout: '',
          status: 'completed',
          exit_code: 0,
          started_at_ms: 1,
          completed_at_ms: 2,
        },
      }),
  );
  const hash = 'a'.repeat(40);
  const epoch = Date.parse('2026-08-25T12:00:00Z');
  const writeChild = (id: string) => {
    const file = path.join(directory, `${id}.jsonl`);
    fs.writeFileSync(
      file,
      record('session_meta', { id, parent_thread_id: 'parent' }) +
        record('event_msg', { type: 'task_started', turn_id: 'child-turn' }) +
        record('turn_context', { turn_id: 'child-turn', current_date: '2026-08-25' }) +
        Array.from({ length: 8 }, (_, index) => record('ignored', { index })).join('') +
        record('event_msg', {
          type: 'item_completed',
          item: {
            type: 'CommandExecution',
            command: ['powershell.exe', '-Command', 'git commit -m recorded'],
            parsed_cmd: [{ cmd: 'git commit -m recorded' }],
            cwd: 'file:///C:/outer',
            stdout: `[main ${hash.slice(0, 7)}] Recorded`,
            status: 'completed',
            exit_code: 0,
            started_at_ms: epoch + 2,
            completed_at_ms: epoch + 3,
          },
        }) +
        record('event_msg', {
          type: 'item_completed',
          item: {
            type: 'CommandExecution',
            command: ['powershell.exe', '-Command', 'python report.py'],
            parsed_cmd: [{ cmd: 'python report.py' }],
            cwd: 'file:///C:/outer',
            stdout: JSON.stringify({ sha: hash, repository: 'C:/first/.claude/worktrees/worker' }),
            status: 'completed',
            exit_code: 0,
            started_at_ms: epoch + 3,
            completed_at_ms: epoch + 4,
          },
        }),
    );
    const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId: id, revision: { size, mtimeMs, dev, ino } };
  };
  const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(parentFile, { bigint: true }));
  const parent = { file: parentFile, sessionId: 'parent', revision: { size, mtimeMs, dev, ino } };
  const children = Array.from({ length: count }, (_, index) => writeChild(`child-${index}`));
  const commits = [
    {
      sha: hash,
      at: epoch + 3,
      evidenceAt: epoch + 4,
      dirs: ['C:/first/.claude/worktrees/worker'],
      turnId: 'child-turn',
    },
  ];
  // Each read of this worker clock advances it past the 15 ms scan slice, so every request classifies one record
  // of each source and stops. Progress then depends only on resuming the cursor that the returned token names.
  const slicedSource = 'let sliceClock=0;Date.now=()=>(sliceClock+=1000);' + source;
  const ledger = new CommitRepositoryReservations();
  let attempt = 0;
  const request = (
    worker: ProgressiveWorker,
    child: (typeof children)[number],
    token: string | null,
    signal = new AbortController().signal,
  ) =>
    worker.run(
      {
        kind: 'commit-repositories',
        parent,
        child,
        commits,
        parserVersion: COMMIT_REPOSITORY_PARSER_VERSION,
        token,
        ...ledger.reserve(parent, child),
      },
      attempt++,
      signal,
    );
  const reply = async (worker: ProgressiveWorker, child: (typeof children)[number], token: string | null) => {
    const result = await request(worker, child, token);
    assert.ok(result?.value.kind === 'commit-repositories');
    return result.value;
  };
  return { directory, children, slicedSource, request, reply };
}

test('commit ownership workers resume two children of one parent when their requests alternate', async () => {
  const { children, slicedSource, reply } = commitSiblings('commit-worker-siblings-', 2);
  // A single child scanned alone sets the bound for each child when two children alternate.
  let alone = 0;
  const single = new ProgressiveWorker(slicedSource);
  try {
    let token: string | null = null;
    for (; alone < 64;) {
      alone++;
      const result = await reply(single, children[0], token);
      if (result.status !== 'pending') {
        assert.equal(result.status, 'complete');
        break;
      }
      token = result.token;
    }
  } finally {
    single.stop();
  }
  assert.ok(alone > 4 && alone < 64, `a single child completed after ${alone} requests`);
  const worker = new ProgressiveWorker(slicedSource);
  try {
    const states = children.map(() => ({ token: null as string | null, through: 0, requests: 0, done: false }));
    for (let round = 0; round < alone && states.some((state) => !state.done); round++)
      for (const [index, child] of children.entries()) {
        const state = states[index];
        if (state.done) continue;
        state.requests++;
        const result = await reply(worker, child, state.token);
        assert.ok(
          result.covered.child[1] > state.through,
          `${child.sessionId} request ${state.requests} covered ${result.covered.child[1]} bytes after ${state.through}`,
        );
        state.through = result.covered.child[1];
        if (result.status === 'pending') {
          state.token = result.token;
          continue;
        }
        assert.equal(result.status, 'complete');
        assert.equal(result.targets[0].dirs[0], 'C:/first');
        state.done = true;
      }
    for (const [index, state] of states.entries())
      assert.ok(state.done, `${children[index].sessionId} did not complete within ${alone} requests`);
    // A token from an earlier reply of the same child starts that child again from offset 0.
    const first = await reply(worker, children[0], null);
    const second = await reply(worker, children[0], first.token);
    assert.equal(second.status, 'pending');
    assert.ok(second.covered.child[1] > first.covered.child[1]);
    const earlier = await reply(worker, children[0], first.token);
    assert.equal(earlier.covered.child[1], first.covered.child[1], 'an earlier token resumed the child cursor');
    // The current token of a child that appended since its reply also starts the new revision from offset 0.
    fs.appendFileSync(children[0].file, '{"type":"ignored","payload":{}}\n');
    const { size, mtimeMs, dev, ino } = revisionOf(fs.statSync(children[0].file, { bigint: true }));
    const appended = await reply(worker, { ...children[0], revision: { size, mtimeMs, dev, ino } }, earlier.token);
    assert.equal(appended.status, 'pending');
    assert.equal(appended.covered.child[1], first.covered.child[1], 'a cursor resumed on a changed child revision');
  } finally {
    worker.stop();
  }
});

test('commit ownership workers keep the eight most recently used child cursors', async () => {
  const { children, slicedSource, reply } = commitSiblings('commit-worker-evict-', 9);
  const worker = new ProgressiveWorker(slicedSource);
  try {
    const firsts: Awaited<ReturnType<typeof reply>>[] = [];
    for (const child of children) {
      const first = await reply(worker, child, null);
      assert.equal(first.status, 'pending');
      firsts.push(first);
    }
    const resumed = (index: number) => async () => {
      const next = await reply(worker, children[index], firsts[index].token);
      return next.covered.child[1] > firsts[index].covered.child[1];
    };
    assert.ok(await resumed(1)(), 'the second child cursor did not survive a ninth child');
    assert.equal(await resumed(0)(), false, 'the oldest child cursor survived a ninth child');
    assert.ok(await resumed(8)(), 'the most recent child cursor did not survive');
  } finally {
    worker.stop();
  }
});

test('a cancelled commit ownership request keeps its child cursor for the retry', async () => {
  const { directory, children, slicedSource, request, reply } = commitSiblings('commit-worker-retry-', 2);
  const armed = path.join(directory, 'armed');
  const reading = path.join(directory, 'reading');
  const released = path.join(directory, 'released');
  // While armed, the first read of the first child blocks until the test writes the release file. The worker then
  // delivers its queued messages, so the cancel reaches the request before the scan checks its signal again.
  const prelude = `const retryFs=require('node:fs'),retryThreads=require('node:worker_threads');
    const retryOpen=retryFs.openSync,retryRead=retryFs.readSync,retryFiles=new Map();let retryBlocked=false;
    retryFs.openSync=function(file,...rest){const fd=retryOpen.call(this,file,...rest);retryFiles.set(fd,String(file));return fd;};
    retryFs.readSync=function(fd,...rest){const count=retryRead.call(this,fd,...rest);
      if(!retryBlocked&&retryFiles.get(fd)===${JSON.stringify(children[0].file)}&&retryFs.existsSync(${JSON.stringify(armed)})){
        retryBlocked=true;retryFs.writeFileSync(${JSON.stringify(reading)},'reading');
        while(!retryFs.existsSync(${JSON.stringify(released)}))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);
        let queued;while((queued=retryThreads.receiveMessageOnPort(retryThreads.parentPort)))retryThreads.parentPort.emit('message',queued.message);
      }
      return count;};`;
  const worker = new ProgressiveWorker(prelude + slicedSource);
  try {
    let token: string | null = null;
    let through = 0;
    for (let step = 0; step < 2; step++) {
      const next = await reply(worker, children[0], token);
      assert.equal(next.status, 'pending');
      assert.ok(next.covered.child[1] > through);
      ({ token } = next);
      through = next.covered.child[1];
    }
    fs.writeFileSync(armed, 'armed');
    const controller = new AbortController();
    const cancelled = request(worker, children[0], token, controller.signal);
    await vi.waitFor(() => assert.ok(fs.existsSync(reading)), { timeout: 5000, interval: 1 });
    // The pending sibling request keeps the worker alive when the first request aborts.
    const sibling = reply(worker, children[1], null);
    controller.abort();
    assert.equal(await cancelled, null);
    fs.writeFileSync(released, 'released');
    assert.equal((await sibling).status, 'pending');
    const retry = await reply(worker, children[0], token);
    assert.ok(retry.covered.child[1] > through, `the retry covered ${retry.covered.child[1]} bytes after ${through}`);
  } finally {
    worker.stop();
  }
});
import {
  CLAUDE_METADATA_TAIL_BYTES,
  CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
  carryAgentRunScan,
  loadDerivedCache,
  limitCodexDispatchCursors,
  railEnrichmentNeeds,
  saveDerivedCache,
  scanKeptThroughGrowth,
  withAgentRunScanProgress,
  withRailEnrichment,
  withMetadataCoverage,
  type DerivedTitleEntry,
} from './derivedcache';
import {
  MAX_CLAUDE_CHILD_REFERENCES_PER_FILE,
  MAX_CLAUDE_DISPATCH_RECEIPTS_PER_RESULT,
  scanForAgentRun,
} from './transcript';
import { railBuckets } from './view/rail';
import { beginForwardSessionRecovery } from './history';
import { createCodexSessionReducer, codexSessionLineMayAffectRead } from './codex';
import { estimateCost } from './pricing';

// Measure actual read counts for parent rescans and use a second root to check unrelated rejection.
test('a new Claude session reaches a complete cut beside parent growth with bounded append reads', async () => {
  const directory = tempDir('claude-changed-catalog-');
  const file = path.join(directory, 'parent.jsonl');
  const quiet = path.join(directory, 'quiet.jsonl');
  const fresh = path.join(directory, 'fresh.jsonl');
  const arm = path.join(directory, 'grow');
  fs.writeFileSync(file, '{"type":"ignored","padding":"' + 'x'.repeat(3 * 1024 * 1024) + '"}\n');
  fs.writeFileSync(quiet, '{"type":"ignored"}\n');
  const prelude = `const countFs = require('node:fs'); const originalOpen = countFs.openSync; const originalRead = countFs.readSync;
    const files = new Map(); const bytes = {}; countFs.openSync = function(file,...rest) { const fd=originalOpen.call(this,file,...rest); files.set(fd,String(file)); return fd; };
    countFs.readSync = function(fd,...rest) { const count=originalRead.call(this,fd,...rest); const file=files.get(fd); bytes[file]=(bytes[file]||0)+count;
      if(file===${JSON.stringify(file)} && countFs.existsSync(${JSON.stringify(arm)})) { countFs.unlinkSync(${JSON.stringify(arm)}); countFs.appendFileSync(file,'{"type":"ignored"}\\n'); } return count; };
    const port=require('node:worker_threads').parentPort; const post=port.postMessage; port.postMessage=function(message) { if(message.result) message.result.bytes={...bytes}; return post.call(this,message); };`;
  const worker = new ProgressiveWorker(prelude + source);
  const session = (file: string) => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, agent: 'claude' as const, sessionId: path.basename(file), size: stat.size, mtimeMs: stat.mtimeMs };
  };
  try {
    let result;
    for (let pass = 0; pass < 30; pass++) {
      result = await worker.run(
        { kind: 'claude-children', parents: [session(file), session(quiet)], repositoryRoots: [directory] },
        pass,
        new AbortController().signal,
      );
      assert.ok(result && result.value.kind !== 'stale');
      if (result.value.kind === 'claude-children') break;
    }
    assert.ok(result?.value.kind === 'claude-children');
    const before = (result as typeof result & { bytes: Record<string, number> }).bytes;
    const firstOffset = result.value.referenceEntries.find(([, entry]) => entry.sessionId === path.basename(file))![1]
      .claudeCursor!.offset;
    fs.appendFileSync(file, '{"type":"ignored"}\n');
    fs.writeFileSync(fresh, '{"type":"user","cwd":"C:/repo"}\n');
    fs.writeFileSync(arm, 'armed');
    let appendQuanta = 0;
    for (let pass = 0; pass < 80; pass++) {
      result = await worker.run(
        {
          kind: 'claude-children',
          parents: [session(file), session(quiet), session(fresh)],
          repositoryRoots: [directory],
        },
        40,
        new AbortController().signal,
      );
      assert.ok(
        result && (result.value.kind === 'claude-children-progress' || result.value.kind === 'claude-children'),
      );
      assert.ok(result.value.charges!.readBytes <= 8 * 1024 * 1024);
      assert.ok(result.value.charges!.quanta <= 8);
      appendQuanta += result.value.charges!.quanta;
      const cursor = result.value.referenceEntries.find(([, entry]) => entry.sessionId === path.basename(file))?.[1]
        .claudeCursor;
      assert.ok(cursor && cursor.offset >= firstOffset, 'append validation restarted parsing');
      if (result.value.kind === 'claude-children') break;
    }
    assert.ok(result?.value.kind === 'claude-children');
    assert.ok(appendQuanta > 1);
    const after = (result as typeof result & { bytes: Record<string, number> }).bytes;
    // Growth reads the final full block, the partial block after it, and the new bytes.
    // The armed append lands during the anchor read. The reader keeps its opening size and leaves the armed record to the next
    // refresh. Before it accepts the read, it checks the anchor that the growth followed a second time.
    const anchorBytes = 4096 + (firstOffset % 4096);
    const grownBytes = fs.statSync(file).size - firstOffset - Buffer.byteLength('{"type":"ignored"}\n');
    assert.equal(after[file] - before[file], 2 * anchorBytes + grownBytes, 'append qualification read past its anchor');
    assert.equal(after[quiet], before[quiet], 'the quiet parent reread content');
    assert.ok(after[fresh] > 0, 'the new session never entered the captured inputs');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a reloaded worker checks a grown transcript by its final blocks, a touched one by its prefix, and resets a rewritten anchor', async () => {
  const directory = tempDir('claude-revalidation-bytes-');
  const file = path.join(directory, 'parent.jsonl');
  // The prefix spans more than one 256 KiB read, so a whole-prefix check reads more than once.
  fs.writeFileSync(file, '{"type":"ignored","padding":"' + 'x'.repeat(300000) + '"}\n');
  const session = () => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, agent: 'claude' as const, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs };
  };
  // The final full block and the partial block after it.
  const anchorBytes = (offset: number) => 4096 + (offset % 4096);
  const first = new ProgressiveWorker(source);
  const workers = [first];
  // Each phase starts a new worker from the saved entries. A fixed clock keeps every pass inside its time slice.
  const reload = async (entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]>) => {
    const worker = new ProgressiveWorker('performance.now = () => 0;' + source);
    workers.push(worker);
    let checkpoint: import('./progressiveworker').DiscoveryCheckpoint | undefined;
    const totals = { readBytes: 0, revalidationBytes: 0, resets: 0 };
    for (let pass = 0; pass < 30; pass++) {
      const result = await worker.run(
        {
          kind: 'claude-children',
          parents: [session()],
          repositoryRoots: [directory],
          referenceEntries: entries,
          discovery: checkpoint,
        },
        pass + 2,
        new AbortController().signal,
      );
      assert.ok(
        result && (result.value.kind === 'claude-children-progress' || result.value.kind === 'claude-children'),
      );
      totals.readBytes += result.value.charges!.readBytes;
      totals.revalidationBytes += result.value.charges!.revalidationBytes!;
      totals.resets += result.value.charges!.resets;
      entries = result.value.referenceEntries;
      if (result.value.kind === 'claude-children' && !result.value.continuation) break;
      if (result.value.kind === 'claude-children-progress') checkpoint = result.value.checkpoint;
    }
    assert.equal(entries[0][1].claudeCursor!.offset, fs.statSync(file).size, 'the transcript never completed');
    return { entries, ...totals };
  };
  try {
    const found = await completeDiscovery(
      first,
      { kind: 'claude-children', parents: [session()], repositoryRoots: [directory] },
      1,
      new AbortController().signal,
    );
    assert.ok(found?.value.kind === 'claude-children');
    assert.equal(found.value.charges!.revalidationBytes, 0, 'a first scan charged revalidation');
    const accepted = found.value.referenceEntries[0][1].claudeCursor!.offset;
    assert.equal(accepted, fs.statSync(file).size);

    const tail = '{"type":"ignored","tail":true}\n';
    fs.appendFileSync(file, tail);
    const grown = await reload(found.value.referenceEntries);
    assert.equal(grown.revalidationBytes, anchorBytes(accepted), 'a grown transcript reread more than its anchor');
    assert.equal(grown.readBytes - grown.revalidationBytes, tail.length, 'the new tail was not charged to reads');
    assert.equal(grown.resets, 0);

    // A metadata change keeps the size, so the whole prefix is compared and an interior rewrite would reset.
    const prefix = accepted + tail.length;
    const at = new Date(Date.now() + 60_000);
    fs.utimesSync(file, at, at);
    const touched = await reload(grown.entries);
    assert.equal(touched.revalidationBytes, prefix, 'a touched transcript skipped the prefix check');
    assert.equal(touched.readBytes, touched.revalidationBytes, 'a touched transcript read past its prefix');
    assert.equal(touched.resets, 0);

    // Evidence saved without an anchor checks the whole prefix once and keeps the anchor that check computes.
    const unanchored = structuredClone(touched.entries);
    delete unanchored[0][1].claudeCursor!.evidence!.anchor;
    fs.appendFileSync(file, tail);
    const upgraded = await reload(unanchored);
    assert.equal(upgraded.revalidationBytes, prefix, 'evidence without an anchor skipped the prefix check');
    assert.equal(upgraded.readBytes - upgraded.revalidationBytes, tail.length);
    assert.equal(upgraded.resets, 0);

    // One byte inside the final full block changes, and the file grows.
    const anchored = prefix + tail.length;
    const fd = fs.openSync(file, 'r+');
    fs.writeSync(fd, 'y', anchored - (anchored % 4096) - 4096 + 100);
    fs.closeSync(fd);
    fs.appendFileSync(file, tail);
    const rewritten = await reload(upgraded.entries);
    assert.equal(rewritten.resets, 1, 'a rewrite under the anchor kept the accepted prefix');
    assert.equal(
      rewritten.revalidationBytes,
      anchorBytes(anchored) + anchored,
      'the mismatch skipped the prefix check',
    );
    assert.equal(
      rewritten.readBytes - rewritten.revalidationBytes,
      anchored + tail.length,
      'the reset did not reparse',
    );
  } finally {
    for (const worker of workers) worker.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Recovery must preserve unmatched launches, not just rediscover an empty source.
test('acknowledged Claude discovery resumes after worker restart while metadata remains serviceable', async () => {
  const directory = tempDir('claude-discovery-restart-');
  const file = path.join(directory, 'parent.jsonl');
  fs.writeFileSync(
    file,
    [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'launch', name: 'Agent' }] } },
      { type: 'ignored', text: 'x'.repeat(600000) },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'launch' }] },
        toolUseResult: { agentId: 'child' },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  );
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const session = { file, sessionId: 'parent', agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs };
  let worker = new ProgressiveWorker('performance.now = () => 0;' + source);
  let entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [];
  let checkpoint: import('./progressiveworker').DiscoveryCheckpoint | undefined;
  let previous = 0;
  try {
    for (let pass = 0; pass < 30; pass++) {
      const result = await worker.run(
        {
          kind: 'claude-children',
          parents: [session],
          repositoryRoots: [directory],
          referenceEntries: entries,
          discovery: checkpoint,
          quantumBytes: 65536,
        },
        pass,
        new AbortController().signal,
      );
      assert.ok(
        result && (result.value.kind === 'claude-children-progress' || result.value.kind === 'claude-children'),
      );
      entries = result.value.referenceEntries;
      const offset = entries[0][1].claudeCursor!.offset;
      const memory = worker.snapshot().memory;
      assert.equal(memory.scope, 'session-reader worker thread');
      assert.equal(memory.threadId, worker.snapshot().threadId);
      assert.ok(memory.requestId! > 0 && memory.ageSinceReceiptMs! >= 0);
      assert.ok(memory.observed && memory.observed.heapUsed > 0 && memory.observed.heapLimit > 0);
      assert.deepEqual(Object.keys(memory.observed).sort(), ['external', 'heapLimit', 'heapTotal', 'heapUsed']);
      assert.ok(offset > previous, 'a worker restart discarded acknowledged source bytes');
      previous = offset;
      if (result.value.kind === 'claude-children') {
        assert.equal(result.value.references[0].sessionId, 'child');
        return;
      }
      checkpoint = result.value.checkpoint;
      assert.equal('references' in result.value, false);
      const metadata = await worker.run({ kind: 'metadata', session }, pass, new AbortController().signal);
      assert.ok(metadata?.value.kind === 'metadata');
      const cache = path.join(directory, 'cache.json');
      saveDerivedCache(cache, [], entries, [], undefined, checkpoint);
      const restored = loadDerivedCache(cache);
      entries = [...restored.claudeChildReferences];
      checkpoint = restored.discovery;
      worker.stop();
      worker = new ProgressiveWorker('performance.now = () => 0;' + source);
      assert.equal(worker.snapshot().memory.observed, null);
    }
    assert.fail('acknowledged discovery never reached its fixed target');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('completed Claude sources defer growth while many discovery passes keep source checks bounded', async () => {
  const directory = tempDir('claude-completed-growth-');
  const parents = Array.from({ length: 128 }, (_, index) => {
    const file = path.join(directory, `${index}.jsonl`);
    const children = path.join(directory, String(index), 'subagents');
    fs.mkdirSync(children, { recursive: true });
    const records = (child?: string) =>
      [
        { type: 'user', cwd: directory, message: { content: 'hello' } },
        ...(child
          ? [
              { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch' }] } },
              {
                type: 'user',
                message: { content: [{ type: 'tool_result', tool_use_id: 'launch' }] },
                toolUseResult: { agentId: child },
              },
            ]
          : []),
      ]
        .map((row) => JSON.stringify(row))
        .join('\n') + '\n';
    fs.writeFileSync(file, records(`child${index}`));
    fs.writeFileSync(path.join(children, `agent-child${index}.jsonl`), records(`grand${index}`));
    fs.writeFileSync(path.join(children, `agent-grand${index}.jsonl`), records());
    return {
      file,
      sessionId: String(index),
      agent: 'claude' as const,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    };
  });
  const growing = parents[0];
  const key = normalizeFsPath(growing.file);
  const prelude = `performance.now=()=>0;const countedFs=require('node:fs');const originalStat=countedFs.statSync;
    const stats={};countedFs.statSync=function(file,...rest){stats[String(file)]=(stats[String(file)]||0)+1;return originalStat.call(this,file,...rest);};
    const port=require('node:worker_threads').parentPort;const post=port.postMessage;port.postMessage=function(message){if(message.result)message.result.stats={...stats};return post.call(this,message);};`;
  const worker = new ProgressiveWorker(prelude + source);
  const request = { kind: 'claude-children' as const, parents, repositoryRoots: [directory], discoveryBytes: 65536 };
  let checkpoint: import('./progressiveworker').DiscoveryCheckpoint | undefined;
  let firstStats = 0;
  let checks = 0;
  let passes = 0;
  let completed = false;
  try {
    for (let pass = 0; pass < 80; pass++) {
      if (pass) fs.appendFileSync(growing.file, '{"type":"ignored"}\n');
      const result = await worker.run({ ...request, discovery: checkpoint }, pass, new AbortController().signal);
      assert.ok(
        result && (result.value.kind === 'claude-children-progress' || result.value.kind === 'claude-children'),
      );
      const stats = (result as typeof result & { stats: Record<string, number> }).stats;
      if (!pass) firstStats = stats[growing.file];
      assert.equal(stats[growing.file], firstStats, 'a completed source was statted again within its epoch');
      assert.ok(result.value.charges!.parentChecks <= (pass ? 9 : parents.length), 'a pass checked the whole catalog');
      checks += result.value.charges!.parentChecks;
      passes++;
      checkpoint = result.value.checkpoint;
      assert.ok(checkpoint!.completed.includes(key), 'growth removed a completed source from the captured epoch');
      const entry = new Map(result.value.referenceEntries).get(key)!;
      assert.equal(entry.claudeCursor!.offset, growing.size, 'growth restarted the completed source');
      if (result.value.kind === 'claude-children') {
        assert.equal(result.value.continuation, false);
        assert.equal(checkpoint!.completed.length, 3 * parents.length);
        assert.equal(result.value.children.length, 2 * parents.length);
        const transcriptStats = Object.entries(stats)
          .filter(([file]) => file.endsWith('.jsonl'))
          .reduce((sum, [, count]) => sum + count, 0);
        assert.ok(
          transcriptStats <= 12 * 3 * parents.length,
          `recursive source stats grew with passes: ${transcriptStats}`,
        );
        completed = true;
        break;
      }
    }
    assert.ok(completed, 'a continuously growing completed source withheld the complete reply');
    assert.ok(passes >= 16, 'the fixture did not span many requests');
    assert.ok(checks <= 9 * parents.length, 'source checks grew with catalog size times passes');
    const refreshed = await completeDiscovery(worker, request, 30, new AbortController().signal);
    assert.ok(refreshed?.value.kind === 'claude-children');
    assert.equal(
      new Map(refreshed.value.referenceEntries).get(key)!.claudeCursor!.offset,
      fs.statSync(growing.file).size,
    );
  } finally {
    worker.stop();
  }
});

test('a restored epoch checks a rewritten completed prefix before reusing saved discovery', async () => {
  const directory = tempDir('claude-restored-completed-rewrite-');
  const file = path.join(directory, 'parent.jsonl');
  const pending = path.join(directory, 'pending.jsonl');
  fs.writeFileSync(
    file,
    claudeDispatchTranscript(
      'python dispatch.py --arc-dispatch',
      'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa"}',
      'launch',
    )
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  );
  fs.writeFileSync(pending, '{"type":"ignored","text":"' + 'x'.repeat(300000) + '"}\n');
  const parents = [file, pending].map((file) => ({
    file,
    sessionId: path.basename(file),
    agent: 'claude' as const,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  }));
  const request = {
    kind: 'claude-children' as const,
    parents,
    repositoryRoots: [directory],
    discoveryBytes: 65536,
    quantumBytes: 65536,
  };
  let worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const first = await worker.run(request, 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children-progress');
    const key = normalizeFsPath(file);
    assert.ok(first.value.checkpoint.completed.includes(key));
    const original = new Map(first.value.referenceEntries).get(key)!;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('aaaaaaaa', 'bbbbbbbb') + '{"type":"ignored"}\n');
    fs.utimesSync(file, 100, original.mtimeMs / 1000 + 2);
    worker.stop();
    worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    const restored = await completeDiscovery(
      worker,
      { ...request, referenceEntries: first.value.referenceEntries, discovery: first.value.checkpoint },
      2,
      new AbortController().signal,
    );
    assert.ok(restored?.value.kind === 'claude-children');
    const entry = new Map(restored.value.referenceEntries).get(key)!;
    assert.deepEqual(
      entry.references.map((reference) => reference.sessionId),
      ['bbbbbbbb'],
    );
    assert.equal(entry.sourceGeneration, original.sourceGeneration! + 1);
    assert.equal(entry.relationshipComplete, true);
  } finally {
    worker.stop();
  }
});

test('restored completed descendants validate rewritten prefixes behind a growing ancestor', async () => {
  const directory = tempDir('claude-hidden-restored-child-');
  const file = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  fs.mkdirSync(childDirectory, { recursive: true });
  const child = path.join(childDirectory, 'agent-child.jsonl');
  const pending = path.join(directory, 'pending.jsonl');
  fs.writeFileSync(
    file,
    [
      { type: 'user', cwd: directory },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch' }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'launch' }] },
        toolUseResult: { agentId: 'child' },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  );
  fs.writeFileSync(
    child,
    JSON.stringify({ type: 'user', cwd: directory }) +
      '\n' +
      claudeDispatchTranscript(
        'python dispatch.py --arc-dispatch',
        'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa"}',
        'dispatch',
      )
        .map((row) => JSON.stringify(row))
        .join('\n') +
      '\n',
  );
  fs.writeFileSync(pending, '{"type":"ignored","text":"' + 'x'.repeat(300000) + '"}\n');
  const session = (file: string) => ({
    file,
    sessionId: path.basename(file, '.jsonl'),
    agent: 'claude' as const,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const request = {
    kind: 'claude-children' as const,
    parents: [session(file)],
    repositoryRoots: [directory],
    discoveryBytes: 65536,
    quantumBytes: 65536,
  };
  let worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const warm = await completeDiscovery(worker, request, 1, new AbortController().signal);
    assert.ok(warm?.value.kind === 'claude-children');
    const heldRequest = { ...request, parents: [...request.parents, session(pending)] };
    const saved = await worker.run(heldRequest, 2, new AbortController().signal);
    assert.ok(saved?.value.kind === 'claude-children-progress');
    const key = normalizeFsPath(child);
    assert.ok(saved.value.checkpoint.completed.includes(key));
    const previous = new Map(saved.value.referenceEntries).get(key)!;
    fs.appendFileSync(file, '{"type":"ignored"}\n');
    fs.utimesSync(file, 100, fs.statSync(file).mtimeMs / 1000 + 2);
    fs.writeFileSync(child, fs.readFileSync(child, 'utf8').replaceAll('aaaaaaaa', 'bbbbbbbb') + '{"type":"ignored"}\n');
    fs.utimesSync(child, 100, previous.mtimeMs / 1000 + 2);
    worker.stop();
    worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    const restored = await completeDiscovery(
      worker,
      { ...heldRequest, referenceEntries: saved.value.referenceEntries, discovery: saved.value.checkpoint },
      3,
      new AbortController().signal,
    );
    assert.ok(restored?.value.kind === 'claude-children');
    const entry = new Map(restored.value.referenceEntries).get(key)!;
    assert.deepEqual(
      entry.references.map((reference) => reference.sessionId),
      ['bbbbbbbb'],
    );
    assert.equal(entry.sourceGeneration, previous.sourceGeneration! + 1);
    assert.equal(entry.relationshipComplete, true);
  } finally {
    worker.stop();
  }
});

test('cancelled restored admission never reuses an unchecked completed prefix on same-worker resume', async () => {
  const directory = tempDir('claude-cancelled-admission-');
  const parents = Array.from({ length: 260 }, (_, index) => {
    const file = path.join(directory, `${index}.jsonl`);
    fs.writeFileSync(
      file,
      claudeDispatchTranscript(
        'python dispatch.py --arc-dispatch',
        'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa"}',
        'launch',
      )
        .map((row) => JSON.stringify(row))
        .join('\n') + '\n',
    );
    return {
      file,
      sessionId: String(index),
      agent: 'claude' as const,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    };
  });
  const pending = path.join(directory, 'pending.jsonl');
  fs.writeFileSync(pending, '{"type":"ignored","text":"' + 'x'.repeat(300000) + '"}\n');
  const request = {
    kind: 'claude-children' as const,
    parents,
    repositoryRoots: [directory],
    discoveryBytes: 65536,
    quantumBytes: 65536,
  };
  let worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const warm = await completeDiscovery(worker, request, 1, new AbortController().signal);
    assert.ok(warm?.value.kind === 'claude-children');
    const heldRequest = {
      ...request,
      parents: [
        ...parents,
        {
          file: pending,
          sessionId: 'pending',
          agent: 'claude' as const,
          ...revisionOf(fs.statSync(pending, { bigint: true })),
        },
      ],
    };
    const saved = await worker.run(heldRequest, 2, new AbortController().signal);
    assert.ok(saved?.value.kind === 'claude-children-progress');
    const file = parents[259].file;
    const key = normalizeFsPath(file);
    const previous = new Map(saved.value.referenceEntries).get(key)!;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('aaaaaaaa', 'bbbbbbbb') + '{"type":"ignored"}\n');
    fs.utimesSync(file, 100, previous.mtimeMs / 1000 + 2);
    worker.stop();
    const controller = new AbortController();
    let yielded = false;
    let resumedRequest: Promise<ProgressiveResult | null> | undefined;
    const prelude = `performance.now=()=>0;const admissionPort=require('node:worker_threads').parentPort;const immediate=setImmediate;let armed=true;
      global.setImmediate=function(callback,...args){if(!armed)return immediate(callback,...args);armed=false;
        admissionPort.on('message',function resume(message){if(message.cancel===undefined)return;admissionPort.off('message',resume);immediate(callback,...args);});
        admissionPort.postMessage({repeatedCoverage:'admission-yield'});};`;
    worker = new ProgressiveWorker(prelude + source, undefined, (file) => {
      assert.equal(file, 'admission-yield');
      yielded = true;
      resumedRequest = worker.run(heldRequest, 4, new AbortController().signal);
      controller.abort();
    });
    const cancelled = await worker.run(
      { ...heldRequest, referenceEntries: saved.value.referenceEntries, discovery: saved.value.checkpoint },
      3,
      controller.signal,
    );
    assert.equal(cancelled, null);
    assert.ok(yielded, 'the fixture did not cancel at the admission yield');
    const continued = await resumedRequest;
    assert.ok(
      continued && (continued.value.kind === 'claude-children-progress' || continued.value.kind === 'claude-children'),
    );
    const resumed = await completeDiscovery(worker, heldRequest, 4, new AbortController().signal);
    assert.ok(resumed?.value.kind === 'claude-children');
    const entry = new Map(resumed.value.referenceEntries).get(key)!;
    assert.deepEqual(
      entry.references.map((reference) => reference.sessionId),
      ['bbbbbbbb'],
    );
    assert.equal(entry.sourceGeneration, previous.sourceGeneration! + 1);
    assert.equal(entry.relationshipComplete, true);
  } finally {
    worker.stop();
  }
});

test('bounded Claude discovery visits all roots and serves selected history during catalog quanta', async () => {
  const directory = tempDir('claude-fair-discovery-');
  const parents = Array.from({ length: 1100 }, (_, index) => {
    const file = path.join(directory, `${index}.jsonl`);
    fs.writeFileSync(file, '{"type":"user","message":{"content":"hello"}}\n');
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId: String(index), agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  const worker = new ProgressiveWorker('performance.now = () => 0;' + source);
  try {
    let previous = new Map<string, number>();
    let total = 0;
    let progressMessages = 0;
    let rootRows = 0;
    let completedPaths = 0;
    let checkpointJsonBytes = 0;
    let entryJsonBytes = 0;
    let checkpoint: import('./progressiveworker').DiscoveryCheckpoint | undefined;
    for (let pass = 0; pass < Math.ceil(parents.length / 8) + 5; pass++) {
      let discoverySettled = false;
      const discovery = worker.run(
        {
          kind: 'claude-children',
          parents,
          repositoryRoots: [directory],
          discovery: checkpoint,
          discoveryBytes: 65536,
        },
        pass,
        new AbortController().signal,
        ({ value }) => {
          assert.equal(value.kind, 'claude-children-delta');
          if (value.kind !== 'claude-children-delta') return;
          progressMessages++;
          rootRows += (value.checkpoint?.parents.length ?? 0) + (value.checkpoint?.catalog.length ?? 0);
          completedPaths += (value.checkpoint?.completed.length ?? 0) + value.completed.length;
          checkpointJsonBytes += Buffer.byteLength(JSON.stringify({ ...value, referenceEntries: undefined }));
          entryJsonBytes += Buffer.byteLength(JSON.stringify(value.referenceEntries));
        },
      );
      void discovery.then(() => {
        discoverySettled = true;
      });
      const history = worker.run(
        {
          kind: 'window',
          input: { session: parents[0], folders: [directory], children: [], maxTurns: 40, tailBytes: 65536 },
        },
        pass,
        new AbortController().signal,
      );
      assert.equal((await history)?.value.kind, 'window');
      assert.equal(discoverySettled, false, 'selected history waited until the catalog request ended');
      const result = await discovery;
      assert.ok(
        result && (result.value.kind === 'claude-children-progress' || result.value.kind === 'claude-children'),
      );
      assert.ok(result.value.charges!.readBytes <= 65536);
      total += result.value.charges!.quanta;
      checkpoint = result.value.checkpoint;
      for (const [file, entry] of result.value.referenceEntries) {
        assert.ok(entry.claudeCursor!.offset >= (previous.get(file) ?? 0));
        previous.set(file, entry.claudeCursor!.offset);
      }
      if (result.value.kind === 'claude-children') {
        assert.equal(previous.size, parents.length);
        assert.equal(total, parents.length, 'quiet completed roots were rescanned');
        assert.equal(progressMessages, parents.length, 'a completed source quantum lost its acknowledgment');
        assert.ok(rootRows <= 4 * parents.length, 'source acknowledgments replayed the frozen root catalog');
        assert.ok(completedPaths <= 2 * parents.length, 'source acknowledgments replayed completed paths');
        assert.ok(
          checkpointJsonBytes <= 4 * entryJsonBytes,
          'source acknowledgment envelopes exceeded a linear payload bound',
        );
        return;
      }
      assert.equal('children' in result.value, false);
    }
    assert.fail('a finite source set never reached complete membership');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['deleted', 'unreachable'] as const)(
  'a %s protected Claude source releases a colliding unfinished root',
  async (change) => {
    const directory = tempDir('claude-protected-release-');
    const files = ['protected', 'waiting'].map((name) => path.join(directory, name + '.jsonl'));
    for (const file of files)
      fs.writeFileSync(file, JSON.stringify({ type: 'ignored', text: 'x'.repeat(600000) }) + '\n');
    const parents = files.map((file) => {
      const stat = revisionOf(fs.statSync(file, { bigint: true }));
      return { file, sessionId: path.basename(file), agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs };
    });
    let worker = new ProgressiveWorker('performance.now = () => 0;' + source);
    const request = { kind: 'claude-children' as const, parents, repositoryRoots: [directory], quantumBytes: 65536 };
    try {
      let checkpoint: import('./progressiveworker').DiscoveryCheckpoint | undefined;
      let entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [];
      for (let pass = 0; pass < 10; pass++) {
        const result = await worker.run(request, pass, new AbortController().signal);
        assert.ok(result?.value.kind === 'claude-children-progress');
        checkpoint = result.value.checkpoint;
        entries = result.value.referenceEntries;
        if (checkpoint.protectedFile) break;
      }
      assert.ok(checkpoint?.protectedFile);
      const protectedFile = checkpoint.protectedFile;
      const waiting = parents.find((parent) => normalizeFsPath(parent.file) !== protectedFile)!;
      assert.ok(entries.find(([file]) => file === normalizeFsPath(waiting.file))!.at(1));
      const prior = entries.find(([file]) => file === normalizeFsPath(waiting.file))![1].claudeCursor!.offset;
      assert.ok(prior < waiting.size);
      if (change === 'deleted')
        fs.unlinkSync(parents.find((parent) => normalizeFsPath(parent.file) === protectedFile)!.file);
      else {
        // A surviving root has no accepted path to the protected source after rebuilding.
        checkpoint.parents = [waiting];
        checkpoint.catalog = [waiting];
        worker.stop();
        worker = new ProgressiveWorker('performance.now = () => 0;' + source);
      }
      const result = await completeDiscovery(
        worker,
        {
          ...request,
          parents: change === 'deleted' ? parents : [waiting],
          discovery: checkpoint,
          referenceEntries: entries,
        },
        20,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'claude-children', 'the protected source blocked the waiting root');
      const resumed = result.value.referenceEntries.find(([file]) => file === normalizeFsPath(waiting.file))![1];
      assert.equal(resumed.claudeCursor!.offset, waiting.size);
      assert.ok(resumed.claudeCursor!.offset > prior);
      assert.equal(result.value.checkpoint?.protectedFile, undefined);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('a completed Claude quantum survives cancellation before a later colliding source finishes', async () => {
  const directory = tempDir('claude-quantum-ack-');
  const files = ['first', 'later'].map((name) => path.join(directory, name + '.jsonl'));
  for (const file of files)
    fs.writeFileSync(file, JSON.stringify({ type: 'ignored', text: 'x'.repeat(2 * 1024 * 1024) }) + '\n');
  const parents = files.map((file) => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId: path.basename(file), agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  let worker = new ProgressiveWorker('performance.now = () => 0;' + source);
  let acknowledged:
    | Extract<import('./progressiveworker').ProgressiveValue, { kind: 'claude-children-delta' }>
    | undefined;
  const controller = new AbortController();
  try {
    const result = await worker.run(
      { kind: 'claude-children', parents, repositoryRoots: [directory], quantumBytes: 65536 },
      1,
      controller.signal,
      (result) => {
        assert.equal(result.value.kind, 'claude-children-delta');
        if (result.value.kind !== 'claude-children-delta') return;
        acknowledged = result.value;
        controller.abort();
      },
    );
    assert.equal(result, null, 'the later source finished before cancellation');
    assert.ok(acknowledged, 'the worker lost its completed quantum');
    assert.equal(acknowledged.charges.quanta, 1);
    assert.equal(acknowledged.referenceEntries.length, 1, 'an acknowledgment replayed unrelated retained source state');
    assert.ok(acknowledged.checkpoint);
    const checkpoint = {
      ...acknowledged.checkpoint,
      sequence: acknowledged.sequence,
      position: acknowledged.position,
      protectedFile: acknowledged.protectedFile,
      completed: acknowledged.completed.filter(([, complete]) => complete).map(([file]) => file),
    };
    const [file, entry] = acknowledged.referenceEntries[0];
    const previous = entry.claudeCursor!.offset;
    assert.ok(previous > 0);
    worker.stop();
    worker = new ProgressiveWorker('performance.now = () => 0;' + source);
    let advanced = false;
    for (let pass = 0; pass < 10; pass++) {
      const resumed = await worker.run(
        {
          kind: 'claude-children',
          parents,
          repositoryRoots: [directory],
          referenceEntries: acknowledged.referenceEntries,
          discovery: checkpoint,
          quantumBytes: 65536,
          discoveryBytes: pass === 0 ? 65536 : undefined,
        },
        2 + pass,
        new AbortController().signal,
        (result) => {
          assert.equal(result.value.kind, 'claude-children-delta');
          if (result.value.kind !== 'claude-children-delta') return;
          const next = result.value.referenceEntries.find(([key]) => key === normalizeFsPath(file))?.[1];
          if (!next || advanced) return;
          assert.ok(next.claudeCursor!.offset > previous, 'termination discarded acknowledged bytes');
          assert.equal(next.sourceGeneration, entry.sourceGeneration);
          advanced = true;
        },
      );
      assert.ok(resumed?.value.kind === 'claude-children-progress');
      const retained = resumed.value.referenceEntries.find(([key]) => key === normalizeFsPath(file))?.[1];
      assert.ok(retained, 'termination discarded the acknowledged source');
      assert.ok(retained.claudeCursor!.offset >= previous, 'termination discarded acknowledged bytes');
      assert.equal(retained.sourceGeneration, entry.sourceGeneration);
      if (pass === 0) assert.equal(retained.claudeCursor!.offset, previous);
      if (advanced) break;
    }
    assert.ok(advanced, 'the acknowledged source never resumed');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a detected larger same-inode Claude rewrite removes dispatched person and spend facts', async () => {
  const directory = tempDir('claude-dispatch-generation-');
  const id = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const parentFile = path.join(directory, 'parent.jsonl');
  const file = path.join(directory, id + '.jsonl');
  const write = (file: string, rows: unknown[]) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  write(parentFile, claudeDispatchTranscript('claude --bg review', 'backgrounded · 4f4bf298 · Review'));
  const rows = (human: boolean) => [
    {
      type: 'user',
      cwd: directory,
      timestamp: timestamp(0),
      message: { role: 'user', content: human ? 'Review original' : 'Review replacement' },
    },
    ...(human
      ? [
          {
            type: 'user',
            origin: { kind: 'human' },
            timestamp: timestamp(1),
            message: { role: 'user', content: 'A human follow-up' },
          },
        ]
      : []),
    {
      type: 'assistant',
      timestamp: timestamp(2),
      message: {
        role: 'assistant',
        stop_reason: 'end_turn',
        content: 'Finished',
        model: 'claude-sonnet-4-20250514',
        usage: { input_tokens: human ? 100 : 7, output_tokens: 1 },
      },
    },
  ];
  write(file, rows(true));
  const session = (file: string, sessionId: string) => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId, agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs };
  };
  const worker = new ProgressiveWorker(source);
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session(parentFile, 'parent'), session(file, id)],
    catalog: [session(parentFile, 'parent'), session(file, id)],
    repositoryRoots: [directory],
  });
  try {
    const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children');
    assert.equal(first.value.dispatchFacts[0].person, true);
    const before = revisionOf(fs.statSync(file, { bigint: true }));
    write(file, [...rows(false), { type: 'ignored', text: 'x'.repeat(before.size + 1000) }]);
    assert.equal(fs.statSync(file, { bigint: true }).ino.toString(), before.ino);
    assert.ok(fs.statSync(file).size > before.size);
    const next = await completeDiscovery(worker, request(), 2, new AbortController().signal);
    assert.ok(next?.value.kind === 'claude-children');
    assert.equal(
      next.value.dispatchFacts[0].person,
      false,
      'the replacement retained human evidence from the old generation',
    );
    const prior = first.value.referenceEntries.find(([key]) => key === normalizeFsPath(file))![1];
    const replaced = next.value.referenceEntries.find(([key]) => key === normalizeFsPath(file))![1];
    assert.ok(replaced.sourceGeneration! > prior.sourceGeneration!);
    assert.equal(next.value.dispatchFacts[0].spend.models[0]?.usage.input, 7);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a quiet dispatched Claude transcript times its row from its own request records', async () => {
  const directory = tempDir('claude-dispatch-rate-');
  const id = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const parentFile = path.join(directory, 'parent.jsonl');
  const file = path.join(directory, id + '.jsonl');
  const write = (file: string, rows: unknown[]) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  write(parentFile, claudeDispatchTranscript('claude --bg review', 'backgrounded · 4f4bf298 · Review'));
  const block = (second: number, output: number, stop: string | null) => ({
    type: 'assistant',
    requestRef: 'req-1',
    timestamp: timestamp(second),
    message: {
      role: 'assistant',
      id: 'm1',
      stop_reason: stop,
      content: [{ type: 'text', text: `block ${second}` }],
      model: 'claude-sonnet-4-20250514',
      usage: { input_tokens: 10, output_tokens: output },
    },
  });
  write(file, [
    { type: 'user', cwd: directory, timestamp: timestamp(0), message: { role: 'user', content: 'Review' } },
    { type: 'api-request', sessionId: id, id: 'req-1', timestamp: timestamp(10), version: '2.1.302' },
    block(12, 5, null),
    block(14, 400, 'end_turn'),
  ]);
  const session = (file: string, sessionId: string) => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId, agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs };
  };
  const worker = new ProgressiveWorker(source);
  try {
    const reply = await completeDiscovery(
      worker,
      {
        kind: 'claude-children' as const,
        parents: [session(parentFile, 'parent'), session(file, id)],
        catalog: [session(parentFile, 'parent'), session(file, id)],
        repositoryRoots: [directory],
      },
      1,
      new AbortController().signal,
    );
    assert.ok(reply?.value.kind === 'claude-children');
    const { spend } = reply.value.dispatchFacts[0];
    assert.deepEqual(spend.outputRate, { output: 400, milliseconds: 4000 });
    assert.equal(spend.outputRateModel, 'claude-sonnet-4-20250514');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a Claude child whose root leaves and returns within one epoch keeps its own child in the complete reply', async () => {
  const directory = tempDir('claude-child-root-return-');
  const home = path.join(directory, 'home');
  const worktree = path.join(directory, 'worker');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(worktree, { recursive: true });
  // A receipt store larger than one pass's receipt steps keeps the epoch open after every Claude source finishes.
  const arcHome = path.join(directory, 'arc');
  for (let index = 0; index < 900; index++)
    fs.mkdirSync(path.join(arcHome, 'dispatch', `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`), {
      recursive: true,
    });
  const parentFile = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  fs.mkdirSync(childDirectory, { recursive: true });
  const childFile = path.join(childDirectory, 'agent-child.jsonl');
  const grandFile = path.join(childDirectory, 'agent-grand.jsonl');
  const records = (cwd: string, child?: string) =>
    [
      { type: 'user', cwd, message: { content: 'hello' } },
      ...(child
        ? [
            { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch' }] } },
            {
              type: 'user',
              message: { content: [{ type: 'tool_result', tool_use_id: 'launch' }] },
              toolUseResult: { agentId: child },
            },
          ]
        : []),
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n';
  fs.writeFileSync(parentFile, records(home, 'child'));
  fs.writeFileSync(childFile, records(worktree, 'grand'));
  fs.writeFileSync(grandFile, records(worktree));
  const stat = revisionOf(fs.statSync(parentFile, { bigint: true }));
  const parents = [
    { file: parentFile, sessionId: 'parent', agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs },
  ];
  // A frozen clock ends each pass on its receipt step allowance.
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(arcHome)};performance.now=()=>0;` + narrowReceiptBudget(source),
  );
  const request = (roots: string[]) => ({
    kind: 'claude-children' as const,
    parents,
    repositoryRoots: roots,
    discoveryBytes: DISCOVERY_BYTES,
  });
  try {
    let completed: string[] = [];
    for (let pass = 0; pass < 10 && !completed.includes(normalizeFsPath(grandFile)); pass++) {
      const result = await worker.run(request([home, worktree]), 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children-progress', 'the receipt scan finished before the roots moved');
      completed = result.value.checkpoint.completed;
    }
    assert.ok(completed.includes(normalizeFsPath(grandFile)), 'the grandchild never completed');
    // An unrelated root change keeps the completions and captured cuts of children that stay in the roots.
    const other = path.join(directory, 'other');
    const unrelated = await worker.run(request([home, worktree, other]), 2, new AbortController().signal);
    assert.ok(unrelated?.value.kind === 'claude-children-progress', 'the receipt scan finished before the child left');
    assert.ok(
      unrelated.value.checkpoint.completed.includes(normalizeFsPath(grandFile)),
      'a retained child was released',
    );
    // The child leaves the roots while the epoch continues, and a pass finishes every remaining Claude source.
    const away = await worker.run(request([home]), 3, new AbortController().signal);
    assert.ok(away?.value.kind === 'claude-children-progress', 'the receipt scan finished while the child was away');
    // A child outside the roots leaves the walk, so the pass drops its entry instead of resolving it from an earlier read.
    assert.ok(
      !away.value.referenceEntries.some(([file]) => normalizeFsPath(file) === normalizeFsPath(childFile)),
      'the child stayed in the walk while its root was away',
    );
    const result = await completeDiscovery(worker, request([home, worktree]), 4, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(result.value.children.map((child) => child.sessionId).sort(), ['child', 'grand']);
  } finally {
    worker.stop();
  }
});

test('Claude recursive closure removes deleted descendants and restores later appearances', async () => {
  const directory = tempDir('claude-recursive-closure-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  fs.mkdirSync(childDirectory, { recursive: true });
  const childFile = path.join(childDirectory, 'agent-child.jsonl');
  const grandFile = path.join(childDirectory, 'agent-grand.jsonl');
  const records = (child?: string) =>
    [
      { type: 'user', cwd: directory, message: { content: 'hello' } },
      ...(child
        ? [
            { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch' }] } },
            {
              type: 'user',
              message: { content: [{ type: 'tool_result', tool_use_id: 'launch' }] },
              toolUseResult: { agentId: child },
            },
          ]
        : []),
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n';
  fs.writeFileSync(parentFile, records('child'));
  fs.writeFileSync(childFile, records('grand'));
  fs.writeFileSync(grandFile, records());
  const stat = revisionOf(fs.statSync(parentFile, { bigint: true }));
  const parent = {
    file: parentFile,
    sessionId: 'parent',
    agent: 'claude' as const,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
  const worker = new ProgressiveWorker(source);
  const request = { kind: 'claude-children' as const, parents: [parent], repositoryRoots: [directory] };
  try {
    let result = await completeDiscovery(worker, request, 1, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(
      result.value.children.map((child) => child.sessionId),
      ['child', 'grand'],
    );
    fs.unlinkSync(childFile);
    result = await completeDiscovery(worker, request, 2, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(result.value.children, []);
    assert.equal(
      result.value.referenceEntries.some(([, entry]) => entry.sessionId === 'grand'),
      false,
    );
    fs.writeFileSync(childFile, records());
    result = await completeDiscovery(worker, request, 3, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(
      result.value.children.map((child) => child.sessionId),
      ['child'],
    );
    const changed = new Date(fs.statSync(childFile).mtimeMs + 1000);
    fs.writeFileSync(childFile, records('grand'));
    fs.utimesSync(childFile, changed, changed);
    result = await completeDiscovery(worker, request, 4, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(
      result.value.children.map((child) => child.sessionId),
      ['child', 'grand'],
    );
    fs.appendFileSync(childFile, JSON.stringify({ type: 'ignored', text: 'x'.repeat(300000) }) + '\n');
    fs.utimesSync(childFile, 100, changed.getTime() / 1000 + 2);
    const scanning = await worker.run(
      { ...request, quantumBytes: 65536, discoveryBytes: 65536 },
      5,
      new AbortController().signal,
    );
    assert.ok(scanning?.value.kind === 'claude-children-progress');
    assert.equal(scanning.value.checkpoint.completed.includes(normalizeFsPath(childFile)), false);
    fs.unlinkSync(childFile);
    const disappeared = await completeDiscovery(worker, request, 6, new AbortController().signal);
    assert.ok(disappeared?.value.kind === 'claude-children');
    assert.deepEqual(disappeared.value.children, [], 'a missing unfinished child retained its admitted metadata');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('metadata recovery reconciles two supported records before refusing retention', async () => {
  const directory = tempDir('metadata-reservation-');
  const file = path.join(directory, 'session.jsonl');
  const message = (length: number) => ({
    type: 'event_msg',
    payload: { type: 'agent_message', phase: 'commentary', message: 'x'.repeat(length) },
  });
  fs.writeFileSync(
    file,
    [...opening('codex'), message(8_387_200), message(20_000)].map((record) => JSON.stringify(record)).join('\n') +
      '\n',
  );
  const worker = new ProgressiveWorker(source);
  try {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const result = await worker.run(
      {
        kind: 'metadata-recovery',
        session: { file, sessionId: 'session', agent: 'codex', size: stat.size, mtimeMs: stat.mtimeMs },
        eligible: ['session'],
        sliceBytes: 16 * 1024 * 1024,
        // Hold the record whole, so its full charge forces the reconciliation this test covers.
        reduceAboveBytes: 16 * 1024 * 1024,
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'metadata-recovery');
    assert.equal(result.value.status, 'complete');
    assert.deepEqual(result.value.read, readCodexSession(file, 'session', { tailBytes: stat.size }));
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('metadata recovery does no retained replay-map traversal for ignored chunks', () => {
  const directory = tempDir('metadata-accounting-');
  const file = path.join(directory, 'session.jsonl');
  const prefix = Array.from(
    { length: 20_000 },
    (_, i) => JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'replay-' + i } }) + '\n',
  ).join('');
  const ignored = (JSON.stringify({ type: 'ignored', body: 'x'.repeat(1024) }) + '\n').repeat(4096);
  fs.writeFileSync(file, prefix + ignored);
  const reducer = createCodexSessionReducer('session', { maxTurns: 40 });
  let visits = 0;
  const scanPayload = reducer.retainedPayloadScan.bind(reducer);
  reducer.retainedPayloadScan = function* () {
    visits++;
    const scan = scanPayload();
    for (;;) {
      const next = scan.next();
      if (next.done) return next.value;
      visits++;
      yield;
    }
  };
  const countPayload = reducer.retainedBytes.bind(reducer);
  reducer.retainedBytes = () => {
    visits++;
    return countPayload();
  };
  const work = {
    chunkBytes: 256 * 1024,
    recovery: {
      through: 0,
      readBytes: 0,
      retainedCharge: 0,
      retainedLimit: 64 * 1024 * 1024,
      recordLimit: 16 * 1024 * 1024,
      reduceAbove: 1024 * 1024,
      accepts: codexSessionLineMayAffectRead,
      fragments: [] as Buffer[],
      fragmentBytes: 0,
    },
  };
  const scan = beginForwardSessionRecovery(file, 'codex', 'session', () => reducer, work);
  try {
    while (work.recovery.through < prefix.length) assert.equal(scan.next().done, false);
    const before = visits;
    let next = scan.next();
    while (!next.done) next = scan.next();
    assert.ok(next.value.read);
    assert.equal(visits, before, 'ignored chunks revisited every retained replay identity');
    assert.ok(reducer.retainedBytes() > 1_000_000);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['missing', 'changed', 'refused', 'pruned', 'cancelled', 'stopped'] as const)(
  'metadata recovery releases accepted progress after %s admission',
  async (failure) => {
    const directory = tempDir('metadata-owner-');
    const files = ['a', 'b'].map((name) => path.join(directory, name + '.jsonl'));
    for (const file of files)
      fs.writeFileSync(
        file,
        opening('codex')
          .map((record) => JSON.stringify(record))
          .join('\n') +
          '\n' +
          (JSON.stringify({ type: 'ignored', body: 'x'.repeat(1024) }) + '\n').repeat(256),
      );
    const marker = path.join(directory, 'refuse');
    const instrumented =
      source +
      `\nconst nativeStat = require('node:fs').statSync; require('node:fs').statSync = (...args) => { if (args[0] === ${JSON.stringify(files[0])} && require('node:fs').existsSync(${JSON.stringify(marker)})) throw new Error('refused stat'); return nativeStat(...args); };`;
    const worker = new ProgressiveWorker(instrumented);
    const request = (i: number) => {
      const stat = revisionOf(fs.statSync(files[i], { bigint: true }));
      return {
        kind: 'metadata-recovery' as const,
        session: {
          file: files[i],
          sessionId: String(i),
          agent: 'codex' as const,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        },
        eligible: ['0', '1'],
        sliceBytes: 65536,
      };
    };
    try {
      const firstRequest = request(0);
      const first = await worker.run(firstRequest, 1, new AbortController().signal);
      assert.ok(first?.value.kind === 'metadata-recovery' && first.value.status === 'pending');
      assert.ok(first.value.through > 0);
      if (failure === 'pruned') worker.retainMetadataRecovery(['1']);
      else if (failure === 'stopped') {
        worker.stop();
        const restarted = await worker.run(firstRequest, 2, new AbortController().signal);
        assert.ok(restarted?.value.kind === 'metadata-recovery');
        assert.equal(restarted.value.through, 65536);
        worker.retainMetadataRecovery(['1']);
      } else if (failure === 'cancelled') {
        const controller = new AbortController();
        const pending = worker.run({ ...firstRequest, sliceBytes: 16 * 1024 * 1024 }, 1, controller.signal);
        controller.abort();
        await pending;
        worker.retainMetadataRecovery(['1']);
      } else {
        if (failure === 'missing') fs.unlinkSync(files[0]);
        if (failure === 'changed') fs.appendFileSync(files[0], '\n');
        if (failure === 'refused') fs.writeFileSync(marker, 'refuse');
        const rejected = await worker.run(firstRequest, 1, new AbortController().signal);
        assert.equal(rejected?.value.kind, 'stale');
      }
      const next = await worker.run(request(1), 2, new AbortController().signal);
      assert.ok(next?.value.kind === 'metadata-recovery');
      assert.ok(next.value.readBytes > 0, 'the waiting session was blocked by a discarded recovery owner');
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

let source: string;
beforeAll(() => {
  vi.stubEnv('ARC_HOME', tempDir('worker-empty-arc-'));
  source = buildSync({
    entryPoints: [path.join(__dirname, 'progressiveworker-entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    write: false,
  }).outputFiles[0].text;
});
const timestamp = (at: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, at)).toISOString();
// The longest wait for a stopped worker thread to exit. It ends before the test timeout, so a stuck thread fails here.
const STOP_WORKER_MS = 10_000;

// Stops the worker and waits for its thread to exit, so a test removes its folder only after the worker closed its files.
async function stopWorker(worker: ProgressiveWorker): Promise<void> {
  const thread = (worker as unknown as { worker: import('node:worker_threads').Worker | null }).worker;
  // A stop that throws aborts the wait, so the test fails once with the error of the stop.
  const failed = new AbortController();
  const exited = thread
    ? once(thread, 'exit', { signal: AbortSignal.any([failed.signal, AbortSignal.timeout(STOP_WORKER_MS)]) }).catch(
        (error: unknown) => {
          if ((error as Error | null)?.name !== 'AbortError') throw error;
          throw new Error(`The worker thread did not exit within ${STOP_WORKER_MS} ms of its stop.`);
        },
      )
    : undefined;
  try {
    worker.stop();
  } catch (error) {
    failed.abort();
    await exited?.catch(() => undefined);
    throw error;
  }
  await exited;
}

for (const terminal of ['throw', 'exit'] as const) {
  test(`worker ${terminal} preserves bounded cause and pending work when host rejection is swallowed`, async () => {
    const directory = tempDir('worker-terminal-diagnostics');
    const log = createDiagnosticsLog({ enabled: false, directory, workspace: 'private', pid: 1, startedAt: 0 });
    const terminalSource = `const port = require('node:worker_threads').parentPort;
      let seen = 0; port.on('message', () => { if (++seen === 12) {
        ${terminal === 'throw' ? "throw Object.assign(new Error('PRIVATE_TRANSCRIPT_TEXT'), {name:'RangeError',code:'ERR_WORKER_OUT_OF_MEMORY'});" : 'process.exit(23);'}
      } });`;
    const worker = new ProgressiveWorker(
      terminalSource,
      () => false,
      undefined,
      (failure) => log.warn('workerFailure', { ...failure }),
    );
    const session = {
      file: 'PRIVATE_FILE',
      sessionId: 'PRIVATE_SESSION',
      agent: 'codex' as const,
      size: 0,
      mtimeMs: 0,
    };
    try {
      const pending = Array.from({ length: 12 }, (_, i) =>
        worker.run({ kind: 'codex-context', session }, i + 1, new AbortController().signal).catch(() => null),
      );
      await Promise.all(pending);
      await vi.waitFor(() => assert.equal(worker.snapshot().lastFailure?.exitCode, terminal === 'throw' ? 1 : 23));
      const failure = worker.snapshot().lastFailure!;
      assert.equal(failure.reason, terminal === 'throw' ? 'error' : 'exit');
      assert.equal(failure.name, terminal === 'throw' ? 'RangeError' : 'WorkerExit');
      assert.equal(failure.code, terminal === 'throw' ? 'ERR_WORKER_OUT_OF_MEMORY' : null);
      assert.equal(failure.pendingCount, 12);
      assert.equal(failure.active.length, 8);
      assert.deepEqual(
        failure.active.map((row) => row.generation),
        [1, 2, 3, 4, 5, 6, 7, 8],
      );
      assert.ok(
        failure.active.every((row) => row.kind === 'codex-context' && row.status === 'pending' && row.ageMs >= 0),
      );
      const text = fs.readFileSync(log.file()!, 'utf8');
      assert.ok(text.includes('workerFailure'));
      assert.ok(!text.includes('PRIVATE_'));
      assert.ok(text.length < 4096);
      assert.equal(worker.transport.requestJsonBytes, 0);
    } finally {
      worker.stop();
    }
  });
}

// The host counts each discovery request and reply at the worker boundary, so a build comparison can split a request's
// cost into its post, its JSON size, its reply's JSON size, its round trip, and the host's time before the next request.
// The host clock moves only in the test's steps, and each JSON measurement of a discovery message costs 1,000 ms on it.
test('discovery requests and replies count their sizes, round trips and the host gap between a reply and the next request', async () => {
  const stub = `const port = require('node:worker_threads').parentPort;
    port.on('message', (message) => {
      if (!message.request) return;
      if (message.request.fail) return port.postMessage({ id: message.id, error: { name: 'Error', code: null } });
      const send = (value, progress) => port.postMessage({ id: message.id, ...(progress ? { progress: true } : {}), result: { generation: message.generation, value } });
      const partial = { kind: 'claude-children-progress', referenceEntries: [], checkpoint: null, continuation: true, charges: { readBytes: 0 } };
      if (message.request.kind !== 'claude-children') return send({ kind: 'stale' });
      send(partial, true);
      send(message.request.last ? { kind: 'claude-children', references: [], children: [], referenceEntries: [], dispatchFacts: [], complete: true, continuation: false } : partial);
    });`;
  let now = 0;
  const stringify = JSON.stringify;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, ...rest: never[]) => {
    if (value && typeof value === 'object' && 'id' in value) now += 1000;
    return stringify(value, ...rest);
  }) as typeof JSON.stringify);
  try {
    for (const measured of [true, false]) {
      const counters = new PanelPerformanceCounters(0, 'discovery-transport');
      const worker = new ProgressiveWorker(
        stub,
        () => measured,
        undefined,
        undefined,
        (sample) => counters.recordDiscoveryTransport(sample),
      );
      const { host } = await receiptDiscoveryHost(worker, [], []);
      const replies: unknown[] = [];
      const requests: unknown[] = [];
      try {
        const run = async (generation: number, last: boolean, fail = false) => {
          const request = {
            kind: 'claude-children',
            parents: [],
            repositoryRoots: [],
            referenceEntries: [],
            last,
            fail,
          } as never;
          // Only the first request to each worker thread carries the reference entries.
          const { referenceEntries: _referenceEntries, ...unseeded } = request as { referenceEntries: unknown };
          requests.push({
            id: generation,
            generation,
            request: generation === 1 || generation === 3 ? request : unseeded,
          });
          const result = await worker
            .run(request, generation, new AbortController().signal, (progress) => {
              replies.push({ id: generation, progress: true, result: progress });
              // The host handles the progress reply inside the round trip.
              now += 2;
            })
            .catch(() => 'failed' as const);
          replies.push(
            result === 'failed' ? { id: generation, error: { name: 'Error', code: null } } : { id: generation, result },
          );
        };
        await run(1, false);
        // The host handles the reply that asked for another pass, and the gap counts that time.
        now += 7;
        await run(2, false);
        // A stop of the worker ends the gap.
        now += 11;
        worker.stop();
        now += 60_000;
        await run(3, false);
        // A continuation that waits for a visible panel ends the gap.
        now += 13;
        Object.assign(host, { dispatchDiscoveryPending: true, anyVisible: () => false });
        host.scheduleDiscoveryContinuation();
        now += 60_000;
        await run(4, false);
        // An error reply counts as a final reply that asks for no further pass.
        now += 5;
        await run(5, false, true);
        now += 17;
        await run(6, true);
        await run(7, true);
        await worker.run(
          { kind: 'codex-context', session: { file: 'f', sessionId: 's', agent: 'codex', size: 0, mtimeMs: 0 } },
          8,
          new AbortController().signal,
        );
        const discovery = counters.snapshot().discovery;
        const bytes = (values: unknown[]) =>
          measured ? values.reduce<number>((sum, value) => sum + Buffer.byteLength(stringify(value), 'utf8'), 0) : 0;
        assert.equal(discovery.discoveryRequests, 7);
        assert.equal(discovery.discoveryRequestReferenceSeeds, 2);
        assert.equal(discovery.discoveryReplies, 13);
        assert.equal(discovery.discoveryRequestJsonBytes, bytes(requests));
        assert.equal(discovery.discoveryReplyJsonBytes, bytes(replies));
        assert.equal(discovery.discoveryRoundTripMs, 12, JSON.stringify(discovery));
        assert.equal(discovery.discoveryReplyGaps, 2, JSON.stringify(discovery));
        assert.equal(discovery.discoveryReplyGapMs, 12, JSON.stringify(discovery));
        assert.ok(Number.isFinite(discovery.discoveryRequestPostMs) && discovery.discoveryRequestPostMs >= 0);
      } finally {
        worker.stop();
      }
    }
  } finally {
    vi.restoreAllMocks();
  }
});

// The worker drops a waiting discovery request unread and answers it with no result. The thread then holds no reference
// entries, so the next request carries them again. A spend-only request carries no entries, so the full request after it
// carries them. The seed counter counts each request that carries entries.
test('a request that the worker drops unread or a spend-only request leaves the next request to carry the reference entries', async () => {
  const stub = `const port = require('node:worker_threads').parentPort;
    let seen = 0;
    port.on('message', (message) => {
      if (message.request?.kind !== 'claude-children') return;
      port.postMessage({ repeatedCoverage: String(message.request.referenceEntries?.length ?? 'none') });
      if (++seen === 1) return port.postMessage({ id: message.id });
      const value = { kind: 'claude-children-progress', referenceEntries: [], checkpoint: null, continuation: true };
      port.postMessage({ id: message.id, result: { generation: message.generation, value } });
    });`;
  const carried: string[] = [];
  const seeds: boolean[] = [];
  const worker = new ProgressiveWorker(
    stub,
    undefined,
    (entries) => carried.push(entries),
    undefined,
    (sample) => {
      if (sample.kind === 'request') seeds.push(sample.referenceSeed === true);
    },
  );
  try {
    for (let generation = 1; generation <= 4; generation++)
      await worker.run(
        {
          kind: 'claude-children',
          parents: [],
          repositoryRoots: [],
          referenceEntries: [['a.jsonl', {} as never]],
          ...(generation === 2 ? { spendOnly: true as const } : {}),
        },
        generation,
        new AbortController().signal,
      );
    assert.deepEqual(
      carried,
      ['1', 'none', '1', 'none'],
      'a spend-only request carried entries, or its reply marked the thread',
    );
    assert.deepEqual(
      seeds,
      carried.map((entries) => entries !== 'none'),
      'the seed counter missed a request that carried entries',
    );
  } finally {
    worker.stop();
  }
});

test('cancelled generation and disposal do not report a worker crash', async () => {
  const failures: unknown[] = [];
  const worker = new ProgressiveWorker(
    "require('node:worker_threads').parentPort.on('message', () => {});",
    () => false,
    undefined,
    (failure) => failures.push(failure),
  );
  const controller = new AbortController();
  const pending = worker.run(
    { kind: 'codex-context', session: { file: 'private', sessionId: 'private', agent: 'codex', size: 0, mtimeMs: 0 } },
    4,
    controller.signal,
  );
  const thread = (worker as unknown as { worker: import('node:worker_threads').Worker }).worker;
  const exited = once(thread, 'exit');
  controller.abort();
  assert.equal(await pending, null);
  await exited;
  worker.stop();
  assert.equal(worker.snapshot().state, 'cancelled');
  assert.deepEqual(failures, []);
});

test('a caught worker request exception preserves safe cause without its message', async () => {
  const directory = tempDir('worker-request-diagnostics');
  const log = createDiagnosticsLog({ enabled: false, directory, workspace: 'private', pid: 1, startedAt: 0 });
  const instrumented =
    `const observedPort = require('node:worker_threads').parentPort;
    const originalOn = observedPort.on;
    observedPort.on = function(event, listener) {
      return originalOn.call(this, event, event === 'message' ? message => {
        if (message.request?.kind === 'codex-context') Object.defineProperty(message.request, 'session', {get() {
          throw Object.assign(new RangeError('PRIVATE_TRANSCRIPT_TEXT'), {code:'ERR_OUT_OF_RANGE'});
        }});
        return listener(message);
      } : listener);
    };` + source;
  const worker = new ProgressiveWorker(
    instrumented,
    () => false,
    undefined,
    (failure) => log.warn('workerFailure', { ...failure }),
  );
  try {
    const session = { file: 'private', sessionId: 'private', agent: 'codex' as const, size: 0, mtimeMs: 0 };
    const requests = [1, 2].map((generation) =>
      worker.run({ kind: 'codex-context', session }, generation, new AbortController().signal),
    );
    const settled = await Promise.allSettled(requests);
    assert.ok(
      settled.every(
        (result) =>
          result.status === 'rejected' &&
          result.reason.name === 'RangeError' &&
          result.reason.code === 'ERR_OUT_OF_RANGE' &&
          !result.reason.message.includes('PRIVATE_'),
      ),
    );
    const records = fs
      .readFileSync(log.file()!, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(records[0].reason, 'request');
    assert.equal(records[0].name, 'RangeError');
    assert.equal(records[0].code, 'ERR_OUT_OF_RANGE');
    assert.equal(records[0].pendingCount, 2);
    assert.equal(records[0].active.length, 2);
    assert.equal(worker.snapshot().state, 'running');
    assert.equal(worker.snapshot().pendingCount, 0);
    assert.ok(!fs.readFileSync(log.file()!, 'utf8').includes('PRIVATE_'));
  } finally {
    worker.stop();
  }
});

// The gate holds every deferred callback and file promise on the worker until a codex-context request arrives.
const WINDOW_GATE = `const gatedPort = require('node:worker_threads').parentPort;
  const gatedFs = require('node:fs').promises;
  const immediate = globalThis.setImmediate;
  let gateOpen = false; const parked = []; let releaseGate; const gate = new Promise((resolve) => { releaseGate = resolve; });
  globalThis.setImmediate = (callback, ...args) => {
    if (gateOpen) return immediate(callback, ...args);
    parked.push(() => callback(...args));
  };
  for (const name of ['stat', 'lstat', 'open', 'readFile']) {
    const original = gatedFs[name];
    gatedFs[name] = async function (...args) {
      if (!gateOpen) await gate;
      return original.apply(this, args);
    };
  }
  const gatedOn = gatedPort.on;
  gatedPort.on = function(event, listener) {
    return gatedOn.call(this, event, event === 'message' ? message => {
      const result = listener(message);
      if (message.request?.kind === 'codex-context') immediate(() => {
        gateOpen = true; releaseGate(); for (const run of parked.splice(0)) run();
      });
      return result;
    } : listener);
  };`;

test('a stalled window read reports its worker lifecycle and the requests that ran beside it', async () => {
  const directory = tempDir('worker-window-lifecycle-');
  const file = path.join(directory, 'PRIVATE_window.jsonl');
  fs.writeFileSync(
    file,
    [1, 2, 3]
      .map((at) =>
        JSON.stringify({
          type: 'user',
          uuid: `u${at}`,
          timestamp: timestamp(at),
          message: { role: 'user', content: 'hi' },
        }),
      )
      .join('\n') + '\n',
  );
  const stat = fs.statSync(file);
  const gated = WINDOW_GATE + source;
  const worker = new ProgressiveWorker(gated);
  try {
    const session = {
      file,
      sessionId: 'PRIVATE_SESSION',
      agent: 'claude' as const,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
    const read = worker.run(
      { kind: 'window', input: { session, folders: [directory], children: [], maxTurns: 40, tailBytes: 65536 } },
      3,
      new AbortController().signal,
    );
    await vi.waitFor(() => assert.equal(typeof worker.snapshot().active[0]?.enteredAfterMs, 'number'));
    assert.equal(worker.snapshot().active[0].kind, 'window');
    const missing = { ...session, file: path.join(directory, 'PRIVATE_missing.jsonl'), agent: 'codex' as const };
    const context = await worker.run({ kind: 'codex-context', session: missing }, 4, new AbortController().signal);
    assert.equal(context?.value.kind, 'stale');
    assert.equal((await read)?.value.kind, 'window');
    const snapshot = worker.snapshot();
    assert.deepEqual(snapshot.active, []);
    assert.equal(snapshot.recentWindows.length, 1);
    const [observed] = snapshot.recentWindows;
    assert.equal(observed.generation, 3);
    assert.equal(observed.agent, 'claude');
    assert.equal(observed.outcome, 'window');
    assert.ok(observed.enteredAfterMs !== null && observed.enteredAfterMs <= observed.hostMs);
    const lifecycle = observed.worker!;
    assert.ok(lifecycle.enterMs! >= 0 && lifecycle.readMs! >= 0 && lifecycle.replyMs >= 0);
    assert.deepEqual(lifecycle.atReceipt, {});
    assert.deepEqual(lifecycle.during.received, { 'codex-context': 1 }, 'the overlapping request was not counted');
    assert.deepEqual(lifecycle.during.finished, { 'codex-context': 1 });
    assert.ok(!JSON.stringify(snapshot).includes('PRIVATE_'));
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Eight held reads fill the worker lifecycle bound. A ninth read must still signal its start. Without that signal
// the host reports it as never started, which matches a request the worker never reached.
test('a window read past the worker lifecycle bound still reports its start', async () => {
  const directory = tempDir('worker-window-ninth-');
  const file = path.join(directory, 'PRIVATE_window.jsonl');
  fs.writeFileSync(
    file,
    JSON.stringify({ type: 'user', uuid: 'u1', timestamp: timestamp(1), message: { role: 'user', content: 'hi' } }) +
      '\n',
  );
  const stat = fs.statSync(file);
  const worker = new ProgressiveWorker(WINDOW_GATE + source);
  const session = {
    file,
    sessionId: 'PRIVATE_SESSION',
    agent: 'claude' as const,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
  const window = (generation: number) =>
    worker.run(
      { kind: 'window', input: { session, folders: [directory], children: [], maxTurns: 40, tailBytes: 65536 } },
      generation,
      new AbortController().signal,
    );
  try {
    const tracked = [1, 2, 3, 4, 5, 6, 7, 8].map(window);
    await vi.waitFor(() =>
      assert.equal(worker.snapshot().active.filter((row) => typeof row.enteredAfterMs === 'number').length, 8),
    );
    // The snapshot lists at most eight active requests, so the ninth row is read when it settles.
    const ninth = window(9).then((result) => ({
      result,
      row: worker.snapshot().recentWindows.find((row) => row.generation === 9),
    }));
    const missing = { ...session, file: path.join(directory, 'PRIVATE_missing.jsonl'), agent: 'codex' as const };
    const context = await worker.run({ kind: 'codex-context', session: missing }, 10, new AbortController().signal);
    assert.equal(context?.value.kind, 'stale');
    for (const read of tracked) assert.equal((await read)?.value.kind, 'window');
    const { result, row } = await ninth;
    assert.equal(result?.value.kind, 'window');
    assert.equal(row?.outcome, 'window');
    assert.equal(typeof row?.enteredAfterMs, 'number', 'the ninth window read did not report its start');
    assert.equal(row?.worker, null);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('window read history settles cancelled, failed and stopped reads and keeps the newest four', async () => {
  const worker = new ProgressiveWorker(
    `const port = require('node:worker_threads').parentPort;
    port.on('message', (message) => {
      if (!message.request) return;
      port.postMessage({ id: message.id, windowEntered: true });
      const sessionId = message.request.input.session.sessionId;
      if (sessionId === 'hold') return;
      if (sessionId === 'error') port.postMessage({ id: message.id, error: { name: 'RangeError', code: null } });
      else port.postMessage({ id: message.id, result: { generation: message.generation, revision: null, value: { kind: 'stale' } } });
    });`,
  );
  const window = (sessionId: string, generation: number, signal = new AbortController().signal) =>
    worker.run(
      {
        kind: 'window',
        input: {
          session: { file: 'private', sessionId, agent: 'codex', size: 0, mtimeMs: 0 },
          folders: [],
          children: [],
          maxTurns: 1,
          tailBytes: 1,
        },
      },
      generation,
      signal,
    );
  try {
    const controller = new AbortController();
    const held = window('hold', 1, controller.signal);
    await vi.waitFor(() => assert.equal(typeof worker.snapshot().active[0]?.enteredAfterMs, 'number'));
    controller.abort();
    assert.equal(await held, null);
    await assert.rejects(window('error', 2), { name: 'RangeError' });
    assert.deepEqual(
      worker.snapshot().recentWindows.map((row) => [row.generation, row.outcome]),
      [
        [1, 'cancelled'],
        [2, 'error'],
      ],
    );
    for (const generation of [3, 4, 5]) assert.equal((await window('stale', generation))?.value.kind, 'stale');
    const stopped = window('hold', 6);
    await vi.waitFor(() => assert.equal(typeof worker.snapshot().active[0]?.enteredAfterMs, 'number'));
    worker.stop();
    assert.equal(await stopped, null);
    const recent = worker.snapshot().recentWindows;
    assert.deepEqual(
      recent.map((row) => [row.generation, row.outcome]),
      [
        [3, 'stale'],
        [4, 'stale'],
        [5, 'stale'],
        [6, 'stopped'],
      ],
    );
    assert.ok(recent.every((row) => row.enteredAfterMs !== null && row.worker === null));
    assert.deepEqual(worker.snapshot().active, []);
  } finally {
    worker.stop();
  }
});

test('pending startup discovery releases evicted worker cursors and retains unfinished Claude ownership', async () => {
  const directory = tempDir('pending-discovery-retention-');
  const codexFile = path.join(directory, 'codex.jsonl');
  const claudeFile = path.join(directory, 'claude.jsonl');
  fs.writeFileSync(
    codexFile,
    JSON.stringify({ type: 'session_meta', payload: { id: 'codex', cwd: directory } }) + '\n',
  );
  fs.writeFileSync(
    claudeFile,
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch' }] } }) +
      '\n' +
      Array.from({ length: 2048 }, () => JSON.stringify({ type: 'progress', text: 'x'.repeat(128) })).join('\n') +
      '\n',
  );
  const scan = scanCodexDispatchReferences(codexFile, 'codex');
  const entry = {
    ...scan.cursor.evidence!.provisional,
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'codex' as const,
    sessionId: 'codex',
    childTranscript: false,
    complete: scan.complete,
    visitedEof: true,
    relationshipComplete: scan.complete,
    references: scan.references,
    cursor: scan.cursor,
  };
  // A small budget reaches the same pressure boundary without allocating a production-sized cache.
  const budget = 'byteLimit = MAX_CODEX_DISPATCH_CURSOR_BYTES';
  assert.ok(source.includes(budget));
  const inspect = `require('node:worker_threads').parentPort.on('message', message => {
    if (message.metadataEligible) require('node:worker_threads').parentPort.postMessage({
      repeatedCoverage: JSON.stringify([...claudeChildReferences])
    });
  });`;
  let retained: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> | undefined;
  const worker = new ProgressiveWorker(source.replace(budget, 'byteLimit = 1') + inspect, undefined, (value) => {
    retained = JSON.parse(value);
  });
  const parents = [
    {
      file: claudeFile,
      sessionId: 'claude',
      agent: 'claude' as const,
      ...revisionOf(fs.statSync(claudeFile, { bigint: true })),
    },
    {
      file: codexFile,
      sessionId: 'codex',
      agent: 'codex' as const,
      ...revisionOf(fs.statSync(codexFile, { bigint: true })),
    },
  ];
  try {
    const result = await worker.run(
      {
        kind: 'claude-children',
        parents,
        repositoryRoots: [directory],
        referenceEntries: [[codexFile, entry]],
        discoveryBytes: 65536,
        quantumBytes: 65536,
      },
      1,
      new AbortController().signal,
    );
    assert.equal(result?.value.kind, 'claude-children-progress');
    if (result?.value.kind !== 'claude-children-progress') return;
    const replied = new Map(result.value.referenceEntries);
    assert.equal(replied.get(normalizeFsPath(codexFile))?.cursor, undefined);
    const pending = replied.get(normalizeFsPath(claudeFile))?.claudeCursor;
    assert.ok(pending && pending.offset > 0 && pending.offset < pending.target);
    assert.deepEqual(pending.state.launches, ['launch']);
    worker.retainMetadataRecovery([]);
    await vi.waitFor(() => assert.ok(retained));
    const held = new Map(retained);
    assert.equal(
      held.get(normalizeFsPath(codexFile))?.cursor,
      undefined,
      'the partial reply left an evicted cursor in worker memory',
    );
    assert.deepEqual(
      held.get(normalizeFsPath(claudeFile))?.claudeCursor,
      pending,
      'pressure lost unfinished launch ownership',
    );
  } finally {
    worker.stop();
  }
});

test('saved Codex categories cross the worker boundary only for the captured file revision', async () => {
  const directory = tempDir('codex-context-worker-');
  const file = path.join(directory, 'session.jsonl');
  fs.writeFileSync(
    file,
    codexContextRecords('saved', true)
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const { size, mtimeMs, ino } = revisionOf(fs.statSync(file, { bigint: true }));
  const session = { file, size, mtimeMs, ino, agent: 'codex' as const, sessionId: 'saved' };
  const worker = new ProgressiveWorker(source);
  try {
    const result = await worker.run({ kind: 'codex-context', session }, 7, new AbortController().signal);
    assert.equal(result?.generation, 7);
    assert.ok(result?.value.kind === 'codex-context');
    assert.ok(result.value.estimate?.kind === 'codex-retained-context');
    assert.equal(result.value.estimate?.used, 10100);
    assert.equal(result.value.estimate?.basis, 'request');
    assert.deepEqual(
      new Set(result.value.estimate?.categories.map((row) => row.name)),
      new Set(['Messages', 'Instructions', 'Tool calls', 'Tool results', 'Unattributed context']),
    );
    fs.appendFileSync(file, '{"type":"event_msg","payload":{"type":"task_complete"}}\n');
    const stale = await worker.run({ kind: 'codex-context', session }, 8, new AbortController().signal);
    assert.equal(stale?.value.kind, 'stale');
    assert.equal(stale.value.unread, true, 'the worker did not report that it refused the changed file before reading');
    assert.equal(await worker.run({ kind: 'codex-context', session }, 9, AbortSignal.abort()), null);
    const records = codexContextRecords('saved', true);
    records.push({
      type: 'response_item',
      payload: { type: 'function_call', call_id: 'pending', name: 'read', arguments: '{}' },
    });
    fs.writeFileSync(file, records.map((row) => JSON.stringify(row)).join('\n') + '\n');
    const {
      size: pendingSize,
      mtimeMs: pendingMtime,
      ino: pendingIno,
    } = revisionOf(fs.statSync(file, { bigint: true }));
    const pending = await worker.run(
      { kind: 'codex-context', session: { ...session, size: pendingSize, mtimeMs: pendingMtime, ino: pendingIno } },
      10,
      new AbortController().signal,
    );
    assert.ok(pending?.value.kind === 'codex-context');
    assert.deepEqual(pending.value.estimate, {
      kind: 'codex-context-unavailable',
      session: 'saved',
      model: 'gpt-6.1-sol',
      reason: 'pending-tools',
    });
  } finally {
    worker.stop();
  }
});

async function completeDiscovery(
  worker: ProgressiveWorker,
  request: import('./progressiveworker').ProgressiveRequest,
  generation: number,
  signal: AbortSignal,
): Promise<ProgressiveResult | null> {
  for (let pass = 0; pass < 100; pass++) {
    const result = await worker.run(request, generation, signal);
    if (result?.value.kind === 'claude-children' && result.value.continuation) continue;
    if (result?.value.kind !== 'claude-children-progress') return result;
  }
  throw new Error('discovery never completed its captured inputs');
}

// Frozen-clock requests set this discovery byte budget, which equals the production cap.
const DISCOVERY_BYTES = 8 * 1024 * 1024;

test('worker interior rewrite plus growth keeps a rewrite before the anchor until a same-size change, then matches fresh discovery and retires the generation', async () => {
  const directory = tempDir('relationship-interior-growth-');
  const file = path.join(directory, 'parent.jsonl');
  fs.writeFileSync(
    file,
    [
      { type: 'ignored', payload: 'x'.repeat(1024) },
      ...claudeDispatchTranscript(
        'python dispatch.py --arc-dispatch',
        'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa"}',
        'launch',
      ),
      ...Array.from({ length: 100 }, () => ({ type: 'ignored', payload: 'y'.repeat(1024) })),
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  );
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [
      { file, agent: 'claude' as const, sessionId: 'parent', ...revisionOf(fs.statSync(file, { bigint: true })) },
    ],
    repositoryRoots: [directory],
  });
  const worker = new ProgressiveWorker(source);
  const freshWorker = new ProgressiveWorker(source);
  try {
    const signal = new AbortController().signal;
    const first = await completeDiscovery(worker, request(), 1, signal);
    assert.ok(first?.value.kind === 'claude-children');
    assert.deepEqual(
      first.value.referenceEntries[0][1].references.map((reference) => reference.sessionId),
      ['aaaaaaaa'],
    );
    const old = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, old.replace('aaaaaaaa', 'bbbbbbbb') + '{"type":"ignored"}\n');
    fs.utimesSync(file, new Date(0), new Date(first.value.referenceEntries[0][1].mtimeMs + 2000));
    // The rewrite lies before the final block, so growth keeps the accepted relationships and the generation.
    const grown = await completeDiscovery(worker, request(), 2, signal);
    assert.ok(grown?.value.kind === 'claude-children');
    assert.deepEqual(
      grown.value.referenceEntries[0][1].references.map((reference) => reference.sessionId),
      ['aaaaaaaa'],
    );
    assert.equal(
      grown.value.referenceEntries[0][1].sourceGeneration,
      first.value.referenceEntries[0][1].sourceGeneration,
    );
    // A same-size change compares the whole prefix and finds the rewrite.
    fs.utimesSync(file, new Date(0), new Date(grown.value.referenceEntries[0][1].mtimeMs + 2000));
    const resumed = await completeDiscovery(worker, request(), 3, signal);
    const fresh = await completeDiscovery(freshWorker, request(), 3, signal);
    assert.ok(resumed?.value.kind === 'claude-children' && fresh?.value.kind === 'claude-children');
    assert.deepEqual(resumed.value.references, fresh.value.references);
    assert.deepEqual(resumed.value.referenceEntries[0][1].references, fresh.value.referenceEntries[0][1].references);
    assert.deepEqual(resumed.value.children, fresh.value.children);
    assert.ok(resumed.value.referenceEntries[0][1].relationshipComplete);
    assert.equal(
      resumed.value.referenceEntries[0][1].sourceGeneration,
      first.value.referenceEntries[0][1].sourceGeneration! + 1,
    );
  } finally {
    worker.stop();
    freshWorker.stop();
  }
});

// Changed negative answers require prefix reads before a current revision can assert absence.
test.each(['claude', 'codex'] as const)(
  '%s validation charges actual bytes and resumes cancelled durable comparisons',
  async (agent) => {
    const directory = tempDir('relationship-validation-meter-');
    const file = path.join(directory, 'parent.jsonl');
    const cache = path.join(directory, 'cache.json');
    const receipt = 'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa"}';
    const records =
      agent === 'claude'
        ? claudeDispatchTranscript('python dispatch.py --arc-dispatch', receipt, 'launch')
        : [
            ...opening('codex'),
            { type: 'turn_context', timestamp: timestamp(3), payload: { turn_id: 'prompt' } },
            {
              type: 'event_msg',
              timestamp: timestamp(4),
              payload: {
                type: 'item_completed',
                item: {
                  type: 'CommandExecution',
                  id: 'launch',
                  parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
                  stdout: receipt,
                },
              },
            },
          ];
    fs.writeFileSync(
      file,
      [
        { type: 'ignored', payload: 'x'.repeat(1024) },
        ...records,
        ...Array.from({ length: 330 }, () => ({ type: 'ignored', payload: 'y'.repeat(1024) })),
      ]
        .map((row) => JSON.stringify(row))
        .join('\n')
        .replaceAll('ARC_DISPATCH_SESSION', 'ARC_DISPATCH_IGNORED') + '\n',
    );
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [{ file, agent, sessionId: 'session', ...revisionOf(fs.statSync(file, { bigint: true })) }],
      repositoryRoots: [directory],
      quantumBytes: 65536,
      discoveryBytes: 65536,
    });
    const observed = `const vf=require('node:fs'), vr=vf.readSync, vo=vf.openSync; const vfiles=new Map(); let validationBytes=0; let largestRead=0;
    performance.now=()=>0;
    vf.openSync=function(file,...args){const fd=vo.call(this,file,...args);vfiles.set(fd,String(file));return fd;};
    vf.readSync=function(fd,buffer,offset,length,position){const count=vr.call(this,fd,buffer,offset,length,position);if(vfiles.get(fd)===${JSON.stringify(file)}){validationBytes+=count;largestRead=Math.max(largestRead,length);}return count;};
    const vp=require('node:worker_threads').parentPort, vpost=vp.postMessage; vp.postMessage=function(message){if(message.result)Object.assign(message.result,{validationBytes,largestRead});return vpost.call(this,message);};`;
    let worker = new ProgressiveWorker(observed + source);
    try {
      const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
      assert.ok(first?.value.kind === 'claude-children');
      assert.equal(first.value.referenceEntries[0][1].relationshipComplete, true);
      assert.deepEqual(first.value.referenceEntries[0][1].references, []);
      fs.writeFileSync(
        file,
        fs.readFileSync(file, 'utf8').replaceAll('ARC_DISPATCH_IGNORED', 'ARC_DISPATCH_SESSION') +
          '{"type":"ignored"}\n',
      );
      fs.utimesSync(file, new Date(0), new Date(first.value.referenceEntries[0][1].mtimeMs + 2000));
      // The rewrite lies before the final block, so growth keeps the accepted answer.
      const grown = await completeDiscovery(worker, request(), 2, new AbortController().signal);
      assert.ok(grown?.value.kind === 'claude-children');
      assert.deepEqual(grown.value.referenceEntries[0][1].references, []);
      const old = grown.value.referenceEntries[0][1];
      // A same-size change makes validation compare the whole prefix and find the rewrite.
      fs.utimesSync(file, new Date(0), new Date(old.mtimeMs + 2000));
      const controller = new AbortController();
      let checkpoint: import('./progressiveworker').DiscoveryCheckpoint | undefined;
      let entries: typeof first.value.referenceEntries = [];
      let observedBytes = (grown as typeof grown & { validationBytes: number }).validationBytes;
      let acknowledgedPosition = 0;
      const pending = await worker.run(
        { ...request(), referenceEntries: grown.value.referenceEntries },
        3,
        controller.signal,
        (result) => {
          if (result.value.kind !== 'claude-children-delta') return;
          checkpoint ??= result.value.checkpoint;
          if (!result.value.referenceEntries.length) return;
          const entry = result.value.referenceEntries[0][1];
          const evidence = entry.claudeCursor?.evidence ?? entry.cursor?.evidence;
          assert.ok(evidence?.validation);
          assert.equal(entry.complete, false);
          assert.equal(entry.relationshipComplete, false);
          assert.deepEqual(entry.validatedRevision, old.validatedRevision);
          assert.equal(
            result.value.charges.readBytes,
            (result as typeof result & { validationBytes: number }).validationBytes - observedBytes,
          );
          assert.equal(result.value.charges.readBytes, 49152);
          assert.ok((result as typeof result & { largestRead: number }).largestRead <= 256 * 1024);
          acknowledgedPosition = evidence.validation.digest.offset;
          assert.equal(acknowledgedPosition, 49152);
          entries = result.value.referenceEntries;
          checkpoint ??= result.value.checkpoint;
          assert.ok(checkpoint);
          console.log(`${agent} validation quantum: ${result.value.charges.readBytes} actual and charged bytes`);
          controller.abort();
        },
      );
      assert.equal(pending, null);
      assert.ok(acknowledgedPosition > 0);
      saveDerivedCache(cache, [], entries, [], undefined, checkpoint);
      const restored = loadDerivedCache(cache);
      worker.stop();
      worker = new ProgressiveWorker(observed + source);
      let lastPosition = acknowledgedPosition;
      let completed: ProgressiveResult | null = null;
      for (let pass = 0; pass < 40; pass++) {
        completed = await worker.run(
          { ...request(), referenceEntries: [...restored.claudeChildReferences], discovery: restored.discovery },
          3,
          new AbortController().signal,
        );
        assert.ok(completed);
        assert.ok(completed.value.kind === 'claude-children' || completed.value.kind === 'claude-children-progress');
        if (completed.value.referenceEntries[0][1].relationshipComplete) break;
        const entry = completed.value.referenceEntries[0][1];
        const evidence = entry.claudeCursor?.evidence ?? entry.cursor?.evidence;
        if (evidence?.validation) {
          assert.ok(evidence.validation.digest.offset > lastPosition);
          lastPosition = evidence.validation.digest.offset;
        }
      }
      assert.ok(completed?.value.kind === 'claude-children');
      const entry = completed.value.referenceEntries[0][1];
      assert.equal(entry.relationshipComplete, true);
      assert.equal(entry.sourceGeneration, old.sourceGeneration! + 1);
      assert.deepEqual(
        entry.references.map((reference) => reference.sessionId),
        ['aaaaaaaa'],
      );
    } finally {
      worker.stop();
    }
  },
);

test('discovery transport rejects obsolete generation progress while the selected request completes', async () => {
  const worker =
    new ProgressiveWorker(`const p=require('node:worker_threads').parentPort;p.on('message',m=>{if(!m.request)return;
    p.postMessage({id:m.id,progress:true,result:{generation:m.generation-1,revision:null,value:{kind:'claude-children-progress',referenceEntries:[]}}});
    p.postMessage({id:m.id,result:{generation:m.generation,revision:null,value:{kind:'stale'}}});});`);
  let progress = 0;
  try {
    const result = await worker.run(
      { kind: 'claude-children', parents: [], repositoryRoots: [] },
      9,
      new AbortController().signal,
      () => {
        progress++;
      },
    );
    assert.equal(result?.generation, 9);
    assert.equal(progress, 0);
  } finally {
    worker.stop();
  }
});

test.each(['claude', 'codex'] as const)(
  '%s validation stops reading at an injected deadline and resumes its position',
  async (agent) => {
    const directory = tempDir('relationship-validation-deadline-');
    const file = path.join(directory, 'parent.jsonl');
    fs.writeFileSync(
      file,
      Array.from({ length: 100 }, () => JSON.stringify({ type: 'ignored', text: 'x'.repeat(1024) })).join('\n') + '\n',
    );
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [{ file, agent, sessionId: 'parent', ...revisionOf(fs.statSync(file, { bigint: true })) }],
      repositoryRoots: [directory],
    });
    const firstWorker = new ProgressiveWorker(source);
    let worker: ProgressiveWorker | undefined;
    try {
      const first = await completeDiscovery(firstWorker, request(), 1, new AbortController().signal);
      assert.ok(first?.value.kind === 'claude-children');
      // A same-size change makes validation compare the whole prefix.
      const touched = new Date(first.value.referenceEntries[0][1].mtimeMs + 2000);
      fs.utimesSync(file, touched, touched);
      const timed = `let validationClock=0;performance.now=()=>validationClock;const df=require('node:fs'),dr=df.readSync;df.readSync=function(...args){const count=dr.apply(this,args);validationClock+=15;return count;};`;
      worker = new ProgressiveWorker(timed + source);
      const firstSlice = await worker.run(
        { ...request(), referenceEntries: first.value.referenceEntries },
        2,
        new AbortController().signal,
      );
      assert.ok(firstSlice?.value.kind === (agent === 'claude' ? 'claude-children-progress' : 'claude-children'));
      const entry = firstSlice.value.referenceEntries[0][1];
      const evidence = entry.claudeCursor?.evidence ?? entry.cursor?.evidence;
      assert.equal(firstSlice.value.charges!.readBytes, first.value.referenceEntries[0][1].size);
      assert.equal(firstSlice.value.charges!.quanta, 1);
      assert.equal(evidence?.validation?.digest.offset, 4096);
      const next = await worker.run(request(), 3, new AbortController().signal);
      assert.ok(next?.value.kind === (agent === 'claude' ? 'claude-children-progress' : 'claude-children'));
      const nextEntry = next.value.referenceEntries[0][1];
      assert.equal((nextEntry.claudeCursor?.evidence ?? nextEntry.cursor?.evidence)?.validation?.digest.offset, 8192);
    } finally {
      firstWorker.stop();
      worker?.stop();
    }
  },
);

test.each(['claude', 'codex'] as const)(
  '%s production validation stays inside its provider allowance',
  async (agent) => {
    const directory = tempDir('relationship-production-allowance-');
    const file = path.join(directory, 'parent.jsonl');
    fs.writeFileSync(
      file,
      Array.from(
        { length: agent === 'claude' ? 1300 : 8300 },
        () => '{"type":"ignored","text":"' + 'x'.repeat(1024) + '"}\n',
      ).join(''),
    );
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [{ file, agent, sessionId: 'parent', ...revisionOf(fs.statSync(file, { bigint: true })) }],
      repositoryRoots: [directory],
    });
    const observed = `performance.now=()=>0;const pf=require('node:fs'),pr=pf.readSync,ps=pf.statSync,pfstat=pf.fstatSync;
      let ioReads=0,ioStats=0;pf.readSync=function(...args){ioReads++;return pr.apply(this,args);};
      pf.statSync=function(...args){ioStats++;return ps.apply(this,args);};pf.fstatSync=function(...args){ioStats++;return pfstat.apply(this,args);};
      const port=require('node:worker_threads').parentPort,post=port.postMessage.bind(port);port.postMessage=function(message){if(message.result)Object.assign(message.result,{ioReads,ioStats});post(message);};`;
    const worker = new ProgressiveWorker(observed + source);
    try {
      const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
      assert.ok(first?.value.kind === 'claude-children');
      const offset = (first.value.referenceEntries[0][1].claudeCursor ?? first.value.referenceEntries[0][1].cursor)!
        .offset;
      // A same-size change makes validation compare the whole prefix.
      const touched = new Date(first.value.referenceEntries[0][1].mtimeMs + 2000);
      fs.utimesSync(file, touched, touched);
      const validation = await worker.run(request(), 2, new AbortController().signal);
      assert.ok(validation?.value.kind === (agent === 'claude' ? 'claude-children-progress' : 'claude-children'));
      const allowance = (agent === 'claude' ? 1 : 8) * 1024 * 1024 - 16 * 1024;
      assert.equal(validation.value.charges!.readBytes, allowance);
      const beforeIo = first as typeof first & { ioReads: number; ioStats: number };
      const afterIo = validation as typeof validation & { ioReads: number; ioStats: number };
      const reads = Math.ceil(allowance / (256 * 1024));
      assert.equal(afterIo.ioReads - beforeIo.ioReads, reads, 'validation split a buffer into individual block reads');
      // The Codex pass also reaches the receipt phase, which reads the identity of the receipt store before its scan and before
      // it publishes.
      assert.equal(
        afterIo.ioStats - beforeIo.ioStats,
        2 * reads + 4 + (agent === 'codex' ? 2 : 0),
        'validation repeated source stats between hash blocks',
      );
      const cursor =
        validation.value.referenceEntries[0][1].claudeCursor ?? validation.value.referenceEntries[0][1].cursor;
      assert.equal(cursor?.offset, offset);
      assert.equal(cursor?.evidence?.validation?.digest.offset, allowance);
      assert.ok(Buffer.byteLength(JSON.stringify(cursor.evidence)) <= 16384);
      console.log(
        `${agent} production validation byte allowance with a frozen clock: ${validation.value.charges!.readBytes} bytes, ${Buffer.byteLength(JSON.stringify(cursor.evidence))} serialized evidence bytes`,
      );
    } finally {
      worker.stop();
    }
  },
);

test('discovery admission coalesces the waiter and keeps selected reads independent', async () => {
  const worker = new ProgressiveWorker(`const p=require('node:worker_threads').parentPort;let active;
    p.on('message',m=>{if(!m.request)return;if(m.request.kind==='claude-children'&&!active){active=m;return;}
      p.postMessage({id:m.id,result:{generation:m.generation,revision:null,value:{kind:'stale'}}});
      if(active){p.postMessage({id:active.id,result:{generation:active.generation,revision:null,value:{kind:'stale'}}});active=null;}});`);
  const request = { kind: 'claude-children' as const, parents: [], repositoryRoots: [] };
  try {
    const signal = new AbortController().signal;
    const active = worker.run(request, 1, signal);
    const superseded = worker.run(request, 2, signal);
    const latest = worker.run(request, 3, signal);
    assert.equal(await superseded, null);
    const selected = await worker.run(
      { kind: 'metadata', session: { agent: 'claude', sessionId: 'selected', file: 'unused', size: 1, mtimeMs: 1 } },
      4,
      signal,
    );
    assert.equal(selected?.generation, 4);
    assert.equal((await active)?.generation, 1);
    await vi.waitFor(() => assert.equal(worker.transport.requests, 3));
    await worker.run(
      { kind: 'metadata', session: { agent: 'claude', sessionId: 'selected', file: 'unused', size: 1, mtimeMs: 1 } },
      5,
      signal,
    );
    assert.equal((await latest)?.generation, 3);
    assert.equal(worker.transport.requests, 4);
    const activeSignal = new AbortController();
    const waitingSignal = new AbortController();
    const cancelled = worker.run(request, 6, activeSignal.signal);
    await vi.waitFor(() => assert.equal(worker.transport.requests, 5));
    const surviving = worker.run(request, 7, waitingSignal.signal);
    activeSignal.abort();
    assert.equal(await cancelled, null);
    assert.equal(waitingSignal.signal.aborted, false);
    assert.equal((await surviving)?.generation, 7, 'aborting active discovery cancelled its live waiter');
  } finally {
    worker.stop();
  }
});

test('a worker request and its reply each run as a named host step', async () => {
  const steps: string[] = [];
  let pendingCountsInReplyStep: [number, number] | undefined;
  const posts = vi.spyOn(Worker.prototype, 'postMessage');
  const worker = new ProgressiveWorker(
    `const p=require('node:worker_threads').parentPort;p.on('message',m=>{if(m.request)p.postMessage({id:m.id,result:{generation:m.generation,revision:null,value:{kind:'stale'}}});});`,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    // Each name carries the number of posts to the worker thread inside its step.
    <T>(name: string, run: () => T): T => {
      const before = posts.mock.calls.length;
      const pendingBefore = name === 'workerMessage:metadata' ? worker.snapshot().pendingCount : undefined;
      try {
        return run();
      } finally {
        steps.push(`${name} posts ${posts.mock.calls.length - before}`);
        if (pendingBefore !== undefined) pendingCountsInReplyStep = [pendingBefore, worker.snapshot().pendingCount];
      }
    },
  );
  try {
    const reply = await worker.run(
      { kind: 'metadata', session: { agent: 'claude', sessionId: 'selected', file: 'unused', size: 1, mtimeMs: 1 } },
      1,
      new AbortController().signal,
    );
    assert.equal(reply?.value.kind, 'stale');
    // The start of the worker thread is a step of its own.
    assert.deepEqual(
      steps.filter((step) => !step.startsWith('workerStart ')),
      ['workerPost:metadata posts 1', 'workerMessage:metadata posts 0'],
    );
    assert.deepEqual(pendingCountsInReplyStep, [1, 0]);
  } finally {
    worker.stop();
    posts.mockRestore();
  }
});

test('each worker message with a post time reports its wait before its message step starts', async () => {
  const events: string[] = [];
  const waits: [string, number, number, number | null][] = [];
  // A message without a post time comes first, then a batch of entries and the reply.
  const code =
    `const p=require('node:worker_threads').parentPort;p.on('message',m=>{if(!m.request)return;` +
    `p.postMessage({repeatedCoverage:'unstamped'});` +
    `p.postMessage({compressedFacts:{entries:[],fullBytes:9,postedBytes:7,backfillMs:0},postedAt:1000});` +
    `p.postMessage({id:m.id,result:{generation:m.generation,revision:null,value:{kind:'stale'}},postedAt:2000});});`;
  const worker = new ProgressiveWorker(
    code,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    <T>(name: string, run: () => T): T => {
      if (name.startsWith('workerMessage:')) events.push(name);
      return run();
    },
    {
      workerWait: (kind, postedAt, arrivedAt, bytes) => {
        events.push(`wait:${kind}`);
        waits.push([kind, postedAt, arrivedAt, bytes]);
      },
      workerStarted: () => {},
    },
  );
  try {
    const reply = await worker.run(
      { kind: 'metadata', session: { agent: 'claude', sessionId: 'selected', file: 'unused', size: 1, mtimeMs: 1 } },
      1,
      new AbortController().signal,
    );
    assert.equal(reply?.value.kind, 'stale');
    assert.deepEqual(events, [
      'workerMessage:repeatedCoverage',
      'wait:compressedFacts',
      'workerMessage:compressedFacts',
      'wait:metadata',
      'workerMessage:metadata',
    ]);
    assert.deepEqual(
      waits.map(([kind, postedAt, , bytes]) => [kind, postedAt, bytes]),
      [
        ['compressedFacts', 1000, 7],
        ['metadata', 2000, null],
      ],
    );
    // The host reads the arrival in the same form as the post time, after the test started.
    for (const [, , arrivedAt] of waits) assert.ok(arrivedAt >= performance.timeOrigin, String(arrivedAt));
  } finally {
    worker.stop();
  }
});

test('every message of the worker to the host goes through the post that stamps its post time', () => {
  const entry = fs.readFileSync(path.join(__dirname, 'progressiveworker-entry.ts'), 'utf8');
  const poster = declarationSource(entry, 'postToHost');
  assert.match(poster, /^function postToHost\(/, 'the worker declares no postToHost function');
  sourceMatch(poster, /postedAt: performance\.timeOrigin \+ performance\.now\(\)/);
  const site = /parentPort\s*\??\.\s*postMessage\b/g;
  assert.equal(poster.match(site)?.length, 1, 'postToHost does not post through the port');
  const outside = entry.replace(poster, '').match(site) ?? [];
  assert.equal(outside.length, 0, `${outside.length} posts of the worker carry no post time`);
});

test('a worker start is a host step, and a start with no source decodes the bundled source in a step before it', async () => {
  const code = `require('node:worker_threads').parentPort.on('message',()=>{});`;
  const bundled = globalThis as { PROGRESSIVE_WORKER_BROTLI?: string };
  bundled.PROGRESSIVE_WORKER_BROTLI = zlib.brotliCompressSync(code).toString('base64');
  const starts = vi.fn<() => void>();
  try {
    for (const [source, expected] of [
      [code, ['workerStart']],
      [undefined, ['workerSourceDecode', 'workerStart']],
    ] as const) {
      const names: string[] = [];
      const worker = new ProgressiveWorker(
        source,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        <T>(name: string, run: () => T): T => {
          names.push(name);
          return run();
        },
        { workerWait: () => {}, workerStarted: starts },
      );
      try {
        const reply = worker.run(
          {
            kind: 'metadata',
            session: { agent: 'claude', sessionId: 'selected', file: 'unused', size: 1, mtimeMs: 1 },
          },
          1,
          new AbortController().signal,
        );
        assert.equal(worker.snapshot().state, 'running', 'the worker did not start');
        assert.deepEqual(
          names.filter((name) => !name.startsWith('workerPost:')),
          expected,
        );
        worker.stop();
        assert.equal(await reply, null);
      } finally {
        worker.stop();
      }
    }
    assert.equal(starts.mock.calls.length, 2, 'each start that did not throw counts once');
  } finally {
    delete bundled.PROGRESSIVE_WORKER_BROTLI;
  }
});

test.each([1, 2])('Claude unparseable terminal releases protection and finishes with %i sources', async (count) => {
  const directory = tempDir('relationship-terminal-release-');
  const parents = Array.from({ length: count }, (_, index) => {
    const file = path.join(directory, `${index}.jsonl`);
    fs.writeFileSync(
      file,
      index === 0 ? '{"type":"ignored"}\n{"type":"ignored","text":"' + 'x'.repeat(300000) : '{"type":"ignored"}\n',
    );
    return {
      file,
      sessionId: String(index),
      agent: 'claude' as const,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    };
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  const request = {
    kind: 'claude-children' as const,
    parents,
    repositoryRoots: [directory],
    quantumBytes: 65536,
    discoveryBytes: 65536,
  };
  try {
    const first = await worker.run(request, 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children-progress');
    const checkpoint = { ...first.value.checkpoint, protectedFile: normalizeFsPath(parents[0].file) };
    const restored = await worker.run(
      { ...request, parents: [...parents].reverse(), discovery: checkpoint },
      2,
      new AbortController().signal,
    );
    assert.ok(restored?.value.kind === 'claude-children-progress');
    assert.equal(restored.value.checkpoint.protectedFile, normalizeFsPath(parents[0].file));
    const result = await completeDiscovery(worker, request, 3, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.equal(result.value.continuation, false);
    assert.equal(result.value.checkpoint?.protectedFile, undefined);
    assert.equal(result.value.checkpoint?.completed.length, count);
    const entry = new Map(result.value.referenceEntries).get(normalizeFsPath(parents[0].file))!;
    assert.ok(entry.claudeCursor!.fragmentBytes > 0);
    assert.equal(entry.claudeCursor!.terminalApplied, false);
    assert.equal(entry.complete, true);
    assert.equal(entry.relationshipComplete, true);
    for (const [, current] of result.value.referenceEntries) assert.equal(current.claudeCursor?.offset, current.size);
    const next = await worker.run(request, 4, new AbortController().signal);
    assert.ok(next?.value.kind === 'claude-children');
    assert.equal(next.value.continuation, false);
    assert.equal(next.value.charges!.readBytes, 0);
  } finally {
    worker.stop();
  }
});

test.each(['claude', 'codex'] as const)(
  '%s evicted finished evidence avoids unchanged reads and rebuilds changes',
  async (agent) => {
    const directory = tempDir('relationship-evicted-finished-');
    const file = path.join(directory, 'parent.jsonl');
    const cache = path.join(directory, 'cache.json');
    fs.writeFileSync(file, '{"type":"ignored"}\n');
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [{ file, sessionId: 'parent', agent, ...revisionOf(fs.statSync(file, { bigint: true })) }],
      repositoryRoots: [directory],
      discoveryBytes: DISCOVERY_BYTES,
    });
    let worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    try {
      const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
      assert.ok(first?.value.kind === 'claude-children');
      const evicted = limitCodexDispatchCursors(first.value.referenceEntries, 0);
      assert.equal(evicted[0][1].cursor, undefined);
      assert.equal(evicted[0][1].claudeCursor, undefined);
      assert.ok(evicted[0][1].evidence);
      saveDerivedCache(cache, [], evicted);
      const entries = [...loadDerivedCache(cache).claudeChildReferences];
      worker.stop();
      const readless = `const ef=require('node:fs');ef.readSync=()=>{throw new Error('unchanged evicted source was read');};`;
      worker = new ProgressiveWorker('performance.now=()=>0;' + readless + source);
      const next = await worker.run({ ...request(), referenceEntries: entries }, 2, new AbortController().signal);
      assert.ok(next?.value.kind === 'claude-children');
      assert.equal(next.value.charges!.readBytes, 0);
      assert.equal(next.value.charges!.quanta, 0);
      assert.deepEqual(next.value.checkpoint?.completed, [normalizeFsPath(file)]);
      assert.equal(
        next.value.referenceEntries[0][1].sourceGeneration,
        first.value.referenceEntries[0][1].sourceGeneration,
      );
      worker.stop();
      fs.appendFileSync(file, '{"type":"ignored"}\n');
      worker = new ProgressiveWorker('performance.now=()=>0;' + source);
      const changed = await completeDiscovery(
        worker,
        { ...request(), referenceEntries: entries },
        3,
        new AbortController().signal,
      );
      assert.ok(changed?.value.kind === 'claude-children');
      assert.equal(changed.value.charges!.readBytes, fs.statSync(file).size);
      assert.equal(
        changed.value.referenceEntries[0][1].sourceGeneration,
        first.value.referenceEntries[0][1].sourceGeneration! + 1,
      );
    } finally {
      worker.stop();
    }
  },
);

test('a pending large Codex rollout permits complete publication beside changed Claude facts', async () => {
  const directory = tempDir('relationship-codex-publication-');
  const claudeFile = path.join(directory, 'claude.jsonl');
  const codexFile = path.join(directory, 'codex.jsonl');
  fs.writeFileSync(claudeFile, '{"type":"ignored"}\n');
  fs.writeFileSync(codexFile, '{"type":"ignored"}\n');
  const childFile = path.join(directory, 'aaaaaaaa.jsonl');
  fs.writeFileSync(childFile, JSON.stringify({ type: 'user', cwd: directory, message: { content: 'child' } }) + '\n');
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [
      {
        file: claudeFile,
        sessionId: 'claude',
        agent: 'claude' as const,
        ...revisionOf(fs.statSync(claudeFile, { bigint: true })),
      },
      {
        file: codexFile,
        sessionId: 'codex',
        agent: 'codex' as const,
        ...revisionOf(fs.statSync(codexFile, { bigint: true })),
      },
    ],
    catalog: [
      {
        file: childFile,
        sessionId: 'aaaaaaaa',
        agent: 'claude' as const,
        ...revisionOf(fs.statSync(childFile, { bigint: true })),
      },
    ],
    repositoryRoots: [directory],
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    await completeDiscovery(worker, request(), 1, new AbortController().signal);
    fs.appendFileSync(codexFile, ('{"type":"ignored","text":"' + 'x'.repeat(1024) + '"}\n').repeat(8300));
    fs.appendFileSync(
      claudeFile,
      claudeDispatchTranscript(
        'python dispatch.py --arc-dispatch',
        'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa"}',
        'launch',
      )
        .map((row) => JSON.stringify(row) + '\n')
        .join(''),
    );
    const result = await worker.run(request(), 2, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.equal(result.value.complete, true);
    assert.equal(result.value.continuation, true);
    assert.deepEqual(
      result.value.references.map((reference) => reference.sessionId),
      ['aaaaaaaa'],
    );
    const entry = new Map(result.value.referenceEntries).get(normalizeFsPath(codexFile))!;
    assert.ok(entry.cursor!.offset < entry.size);
    assert.equal(entry.complete, false);
    assert.equal(entry.relationshipComplete, false);
  } finally {
    worker.stop();
  }
});

test('pending Codex comparison retains dispatched sessions and spend through complete replies', async () => {
  const directory = tempDir('relationship-codex-retained-dispatch-');
  const file = path.join(directory, 'parent.jsonl');
  const childId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const childFile = path.join(directory, childId + '.jsonl');
  const line = (record: object) => JSON.stringify(record) + '\n';
  fs.writeFileSync(
    childFile,
    line({ type: 'user', timestamp: timestamp(0), cwd: directory, message: { content: 'work' } }) +
      line({
        type: 'assistant',
        timestamp: timestamp(1),
        message: {
          model: 'claude-sonnet-4-6',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'done' }],
          usage: { input_tokens: 10, output_tokens: 3 },
        },
      }),
  );
  fs.utimesSync(childFile, 100, 100);
  fs.writeFileSync(
    file,
    line({ type: 'session_meta', payload: { id: 'parent', cwd: directory } }) +
      line({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } }) +
      line({ type: 'turn_context', payload: { turn_id: 'launch' } }) +
      line({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'CommandExecution',
            id: 'launch',
            parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
            stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
          },
        },
      }) +
      line({ type: 'ignored', text: 'x'.repeat(1024) }).repeat(8300),
  );
  const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
    file,
    sessionId,
    agent,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session(file, 'parent', 'codex')],
    catalog: [session(childFile, childId, 'claude')],
    repositoryRoots: [directory],
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children');
    assert.equal(first.value.references[0]?.parentSessionId, 'parent');
    assert.equal(first.value.dispatchFacts[0]?.spend.found, true);
    assert.equal(first.value.dispatchFacts[0]?.spend.models[0]?.usage.output, 3);
    const old = new Map(first.value.referenceEntries).get(normalizeFsPath(file))!;
    assert.ok(old.cursor!.offset > 8 * 1024 * 1024);
    // A same-size change makes validation compare the whole prefix.
    const touched = new Date(old.mtimeMs + 2000);
    fs.utimesSync(file, touched, touched);
    const pending = await worker.run(request(), 2, new AbortController().signal);
    assert.ok(pending?.value.kind === 'claude-children');
    assert.equal(pending.value.complete, true);
    assert.equal(pending.value.continuation, true);
    const entry = new Map(pending.value.referenceEntries).get(normalizeFsPath(file))!;
    assert.ok(entry.cursor!.evidence!.validation);
    assert.equal(entry.complete, false);
    assert.equal(entry.relationshipComplete, false);
    assert.equal(entry.sourceGeneration, old.sourceGeneration);
    assert.deepEqual(entry.validatedRevision, old.validatedRevision);
    assert.deepEqual(pending.value.references, first.value.references);
    assert.deepEqual(pending.value.dispatchFacts, first.value.dispatchFacts);
    assert.equal(pending.value.charges!.dispatchSpendRereads, 0);
    fs.appendFileSync(file, line({ type: 'ignored' }));
    const unreached = await worker.run({ ...request(), discoveryBytes: 16 * 1024 }, 3, new AbortController().signal);
    assert.ok(unreached?.value.kind === 'claude-children');
    assert.equal(unreached.value.complete, true);
    assert.equal(unreached.value.continuation, true);
    assert.equal(unreached.value.charges!.readBytes, 0);
    assert.equal(unreached.value.referenceEntries[0][1].complete, false);
    assert.equal(unreached.value.referenceEntries[0][1].relationshipComplete, false);
    assert.deepEqual(unreached.value.references, first.value.references);
    assert.deepEqual(unreached.value.dispatchFacts, first.value.dispatchFacts);
    const stable = await completeDiscovery(worker, request(), 3, new AbortController().signal);
    assert.ok(stable?.value.kind === 'claude-children');
    const finished = new Map(stable.value.referenceEntries).get(normalizeFsPath(file))!;
    assert.equal(finished.complete, true);
    assert.equal(finished.relationshipComplete, true);
    assert.equal(finished.cursor!.evidence!.validation, undefined);
    assert.equal(finished.sourceGeneration, old.sourceGeneration);
    assert.deepEqual(stable.value.references, first.value.references);
    assert.deepEqual(stable.value.dispatchFacts, first.value.dispatchFacts);
    assert.equal(stable.value.continuation, false);
    const rewritten = fs.readFileSync(file);
    const mismatchAt = rewritten.lastIndexOf('x');
    assert.ok(mismatchAt > 8 * 1024 * 1024 && mismatchAt < finished.cursor!.offset);
    rewritten[mismatchAt] = 'y'.charCodeAt(0);
    fs.writeFileSync(file, rewritten);
    fs.appendFileSync(file, line({ type: 'ignored' }));
    fs.utimesSync(file, 104, 104);
    const comparing = await worker.run(request(), 4, new AbortController().signal);
    assert.ok(comparing?.value.kind === 'claude-children');
    const comparingEntry = comparing.value.referenceEntries[0][1];
    assert.ok(comparingEntry.cursor!.evidence!.validation);
    assert.equal(comparingEntry.complete, false);
    assert.equal(comparingEntry.relationshipComplete, false);
    assert.equal(comparingEntry.sourceGeneration, old.sourceGeneration);
    assert.deepEqual(comparing.value.references, first.value.references);
    assert.deepEqual(comparing.value.dispatchFacts, first.value.dispatchFacts);
    const mismatch = await worker.run(request(), 5, new AbortController().signal);
    assert.ok(mismatch?.value.kind === 'claude-children');
    assert.equal(mismatch.value.referenceEntries[0][1].sourceGeneration, old.sourceGeneration! + 1);
    assert.deepEqual(mismatch.value.referenceEntries[0][1].references, []);
    assert.deepEqual(mismatch.value.references, []);
    assert.deepEqual(mismatch.value.dispatchFacts, []);
    fs.writeFileSync(file, line({ type: 'ignored' }));
    const reset = await worker.run(request(), 6, new AbortController().signal);
    assert.ok(reset?.value.kind === 'claude-children');
    assert.equal(reset.value.referenceEntries[0][1].sourceGeneration, old.sourceGeneration! + 2);
    assert.deepEqual(reset.value.references, []);
    assert.deepEqual(reset.value.dispatchFacts, []);
  } finally {
    worker.stop();
  }
});

test('an unreached same-size Codex rewrite retains dispatch references until comparison retires them', async () => {
  const directory = tempDir('relationship-codex-unreached-rewrite-');
  const file = path.join(directory, 'parent.jsonl');
  const childId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const childFile = path.join(directory, childId + '.jsonl');
  const line = (record: object) => JSON.stringify(record) + '\n';
  fs.writeFileSync(childFile, line({ type: 'user', cwd: directory, message: { content: 'work' } }));
  fs.utimesSync(childFile, 100, 100);
  const padding = line({ type: 'ignored', text: 'x'.repeat(1024) }).repeat(8);
  fs.writeFileSync(
    file,
    line({ type: 'session_meta', payload: { id: 'parent', cwd: directory } }) +
      padding +
      line({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } }) +
      line({ type: 'turn_context', payload: { turn_id: 'launch' } }) +
      line({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'CommandExecution',
            id: 'launch',
            parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
            stdout: 'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa-1111-1111-1111-111111111111"}',
          },
        },
      }) +
      padding,
  );
  fs.utimesSync(file, 100, 100);
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [
      { file, sessionId: 'parent', agent: 'codex' as const, ...revisionOf(fs.statSync(file, { bigint: true })) },
    ],
    catalog: [
      {
        file: childFile,
        sessionId: childId,
        agent: 'claude' as const,
        ...revisionOf(fs.statSync(childFile, { bigint: true })),
      },
    ],
    repositoryRoots: [directory],
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children');
    const old = first.value.referenceEntries[0][1];
    assert.equal(first.value.references.length, 1);
    const before = fs.readFileSync(file, 'utf8');
    const at = before.indexOf('aaaaaaaa-1111');
    assert.ok(at > 4096 && at < before.length - 4096);
    fs.writeFileSync(file, before.replace('aaaaaaaa-1111', 'bbbbbbbb-1111'));
    fs.utimesSync(file, 102, 102);
    assert.equal(fs.statSync(file).size, old.size);
    const unreached = await worker.run({ ...request(), discoveryBytes: 16 * 1024 }, 2, new AbortController().signal);
    assert.ok(unreached?.value.kind === 'claude-children');
    const entry = unreached.value.referenceEntries[0][1];
    assert.equal(unreached.value.charges!.readBytes, 0);
    assert.equal(entry.complete, false);
    assert.equal(entry.relationshipComplete, false);
    assert.equal(entry.sourceGeneration, old.sourceGeneration);
    assert.deepEqual(entry.validatedRevision, old.validatedRevision);
    assert.deepEqual(unreached.value.references, first.value.references);
    const reached = await worker.run(request(), 3, new AbortController().signal);
    assert.ok(reached?.value.kind === 'claude-children');
    assert.equal(reached.value.referenceEntries[0][1].sourceGeneration, old.sourceGeneration! + 1);
    assert.deepEqual(reached.value.references, []);
    assert.deepEqual(reached.value.dispatchFacts, []);
  } finally {
    worker.stop();
  }
});

// A Codex parent that the request allowance leaves unread asks for another pass under the deferred branch. The unread check
// adds no file check once another branch asked.
test('a Codex parent past the quantum cap counts as deferred without an unread check', async () => {
  const directory = tempDir('relationship-codex-quantum-cap-');
  const line = (record: object) => JSON.stringify(record) + '\n';
  const parents = Array.from({ length: 9 }, (_, index) => {
    const file = path.join(directory, `parent-${index}.jsonl`);
    fs.writeFileSync(file, line({ type: 'session_meta', payload: { id: `parent-${index}`, cwd: directory } }));
    fs.utimesSync(file, 100, 100);
    return {
      file,
      sessionId: `parent-${index}`,
      agent: 'codex' as const,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    };
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const reply = await worker.run(
      { kind: 'claude-children', parents, repositoryRoots: [directory] },
      1,
      new AbortController().signal,
    );
    assert.ok(reply?.value.kind === 'claude-children');
    const charges = reply.value.charges!;
    // One stat of each parent before its allowance check, the same count as before the branch counters.
    assert.equal(charges.parentChecks, 9);
    assert.equal(reply.value.complete, true);
    assert.equal(reply.value.membershipSettled, false);
    assert.equal(charges.quanta, 8);
    assert.deepEqual(
      {
        deferred: charges.unsettledDeferredSources,
        unfinished: charges.unsettledUnfinishedSources,
        unread: charges.unsettledUnreadSources,
        changed: charges.unsettledChangedSources,
        parents: charges.unsettledParentChanges,
      },
      { deferred: 1, unfinished: 0, unread: 0, changed: 0, parents: 0 },
    );
  } finally {
    worker.stop();
  }
});

// A Codex parent that a request leaves unfinished, and that keeps its revision, waits for a later allowance. It is not a
// changed source.
test('an unchanged unfinished Codex parent counts as deferred, not changed', async () => {
  const directory = tempDir('relationship-codex-deferred-');
  const file = path.join(directory, 'parent.jsonl');
  const line = (record: object) => JSON.stringify(record) + '\n';
  fs.writeFileSync(
    file,
    line({ type: 'session_meta', payload: { id: 'parent', cwd: directory } }) +
      line({ type: 'ignored', text: 'x'.repeat(1024) }).repeat(192),
  );
  fs.utimesSync(file, 100, 100);
  const request = (discoveryBytes: number) => ({
    kind: 'claude-children' as const,
    parents: [
      { file, sessionId: 'parent', agent: 'codex' as const, ...revisionOf(fs.statSync(file, { bigint: true })) },
    ],
    repositoryRoots: [directory],
    discoveryBytes,
  });
  const branches = (charges: import('./progressiveworker').DiscoveryCharges) => ({
    deferred: charges.unsettledDeferredSources,
    unfinished: charges.unsettledUnfinishedSources,
    changed: charges.unsettledChangedSources,
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const partial = await worker.run(request(65536), 1, new AbortController().signal);
    assert.ok(partial?.value.kind === 'claude-children');
    assert.equal(partial.value.membershipSettled, false);
    assert.deepEqual(branches(partial.value.charges!), { deferred: 0, unfinished: 1, changed: 0 });
    const unreached = await worker.run(request(16 * 1024), 2, new AbortController().signal);
    assert.ok(unreached?.value.kind === 'claude-children');
    assert.equal(unreached.value.complete, true);
    assert.equal(unreached.value.membershipSettled, false);
    assert.equal(unreached.value.charges!.readBytes, 0);
    assert.deepEqual(branches(unreached.value.charges!), { deferred: 1, unfinished: 0, changed: 0 });
  } finally {
    worker.stop();
  }
});

test.each(['appended', 'unchanged'] as const)(
  'a protected Claude child keeps priority with an %s parent',
  async (change) => {
    const directory = tempDir('relationship-protected-child-');
    const parentFile = path.join(directory, 'parent.jsonl');
    const childDirectory = path.join(directory, 'parent', 'subagents');
    fs.mkdirSync(childDirectory, { recursive: true });
    const childFile = path.join(childDirectory, 'agent-child.jsonl');
    const line = (record: object) => JSON.stringify(record) + '\n';
    fs.writeFileSync(
      parentFile,
      line({ type: 'user', cwd: directory, message: { content: 'work' } }) +
        line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'launch', name: 'Agent' }] } }) +
        line({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'launch' }] },
          toolUseResult: { agentId: 'child' },
        }),
    );
    fs.writeFileSync(
      childFile,
      line({ type: 'user', cwd: directory, isSidechain: true, message: { content: 'work' } }) +
        line({ type: 'ignored', text: 'x'.repeat(900000) }),
    );
    const session = (file: string, sessionId: string, childTranscript = false) => ({
      file,
      sessionId,
      childTranscript,
      agent: 'claude' as const,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    });
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [session(parentFile, 'parent')],
      catalog: [session(parentFile, 'parent')],
      repositoryRoots: [directory],
      quantumBytes: 65536,
      discoveryBytes: 65536,
    });
    const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    try {
      let saved:
        | Extract<import('./progressiveworker').ProgressiveValue, { kind: 'claude-children-progress' }>
        | undefined;
      for (let pass = 0; pass < 12; pass++) {
        const result = await worker.run(request(), 1, new AbortController().signal);
        assert.ok(result?.value.kind === 'claude-children-progress');
        saved = result.value;
        if (saved.checkpoint.protectedFile) break;
      }
      const key = normalizeFsPath(childFile);
      assert.equal(saved?.checkpoint.protectedFile, key);
      const prior = new Map(saved.referenceEntries).get(key)!.claudeCursor!.offset;
      if (change === 'appended') fs.appendFileSync(parentFile, line({ type: 'ignored' }));
      const next = await worker.run(request(), 2, new AbortController().signal);
      assert.ok(next?.value.kind === 'claude-children-progress');
      assert.equal(next.value.checkpoint.protectedFile, key);
      const entries = new Map(next.value.referenceEntries);
      assert.ok(entries.get(key)!.claudeCursor!.offset > prior);
      assert.equal(
        entries.get(normalizeFsPath(parentFile))!.claudeCursor!.offset,
        saved.referenceEntries.find(([file]) => file === normalizeFsPath(parentFile))![1].claudeCursor!.offset,
      );
      const finished = await completeDiscovery(worker, request(), 3, new AbortController().signal);
      assert.ok(finished?.value.kind === 'claude-children');
      assert.equal(finished.value.checkpoint?.protectedFile, undefined);
      assert.equal(finished.value.children[0]?.sessionId, 'child');
    } finally {
      worker.stop();
    }
  },
);

test('expired Codex terminal checks preserve revision pairing and retained dispatch references', async () => {
  const directory = tempDir('relationship-codex-terminal-expiry-');
  const file = path.join(directory, 'parent.jsonl');
  const childId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const childFile = path.join(directory, childId + '.jsonl');
  fs.writeFileSync(childFile, JSON.stringify({ type: 'user', cwd: directory, message: { content: 'work' } }) + '\n');
  fs.utimesSync(childFile, 100, 100);
  const records = [
    { type: 'session_meta', payload: { id: 'parent', cwd: directory } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } },
    { type: 'turn_context', payload: { turn_id: 'launch' } },
    {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'launch',
          parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
          stdout: 'ARC_DISPATCH_SESSION={"agent":"claude","session_id":"aaaaaaaa-1111-1111-1111-111111111111"}',
        },
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n'));
  fs.utimesSync(file, 100, 100);
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [
      { file, sessionId: 'parent', agent: 'codex' as const, ...revisionOf(fs.statSync(file, { bigint: true })) },
    ],
    catalog: [
      {
        file: childFile,
        sessionId: childId,
        agent: 'claude' as const,
        ...revisionOf(fs.statSync(childFile, { bigint: true })),
      },
    ],
    repositoryRoots: [directory],
  });
  const firstWorker = new ProgressiveWorker('performance.now=()=>0;' + source);
  let worker: ProgressiveWorker | undefined;
  try {
    const first = await completeDiscovery(firstWorker, request(), 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children');
    const old = first.value.referenceEntries[0][1];
    assert.equal(old.cursor!.terminalApplied, true);
    assert.equal(old.references.length, 1);
    assert.equal(first.value.references.length, 1);
    assert.ok(old.cursor!.offset < 4096);
    fs.appendFileSync(file, 'x');
    fs.utimesSync(file, 102, 102);
    const timed = `let terminalClock=0;performance.now=()=>terminalClock;const tf=require('node:fs'),tr=tf.readSync;tf.readSync=function(...args){const count=tr.apply(this,args);terminalClock+=15;return count;};`;
    worker = new ProgressiveWorker(timed + source);
    const expired = await worker.run(
      { ...request(), referenceEntries: first.value.referenceEntries },
      2,
      new AbortController().signal,
    );
    assert.ok(expired?.value.kind === 'claude-children');
    const entry = expired.value.referenceEntries[0][1];
    assert.equal(expired.value.charges!.readBytes, old.cursor!.offset);
    assert.equal(entry.cursor!.evidence!.validation, undefined);
    assert.deepEqual(entry.cursor!.evidence!.accepted, entry.cursor!.evidence!.provisional);
    assert.equal(entry.cursor!.size, entry.cursor!.evidence!.provisional.size);
    assert.equal(entry.cursor!.mtimeMs, entry.cursor!.evidence!.provisional.mtimeMs);
    assert.equal(entry.cursor!.dev, entry.cursor!.evidence!.provisional.dev);
    assert.equal(entry.cursor!.ino, entry.cursor!.evidence!.provisional.ino);
    assert.equal(entry.complete, false);
    assert.equal(entry.relationshipComplete, false);
    assert.deepEqual(entry.validatedRevision, old.validatedRevision);
    assert.deepEqual(expired.value.references, first.value.references);
    worker.stop();
    worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    const reset = await worker.run(
      { ...request(), referenceEntries: expired.value.referenceEntries },
      3,
      new AbortController().signal,
    );
    assert.ok(reset?.value.kind === 'claude-children');
    assert.equal(reset.value.referenceEntries[0][1].sourceGeneration, old.sourceGeneration! + 1);
    assert.deepEqual(reset.value.references, []);
  } finally {
    firstWorker.stop();
    worker?.stop();
  }
});

test('Claude relationship completeness waits for bytes appended beyond its frozen target', async () => {
  const directory = tempDir('relationship-frozen-target-');
  const file = path.join(directory, 'parent.jsonl');
  fs.writeFileSync(file, (JSON.stringify({ type: 'ignored', text: 'x'.repeat(1024) }) + '\n').repeat(150));
  fs.utimesSync(file, 100, 100);
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [
      { file, sessionId: 'parent', agent: 'claude' as const, ...revisionOf(fs.statSync(file, { bigint: true })) },
    ],
    repositoryRoots: [directory],
    quantumBytes: 65536,
    discoveryBytes: 65536,
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const first = await worker.run(request(), 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children-progress');
    const target = first.value.referenceEntries[0][1].claudeCursor!.target;
    assert.ok(first.value.referenceEntries[0][1].claudeCursor!.offset < target);
    fs.appendFileSync(file, (JSON.stringify({ type: 'ignored' }) + '\n').repeat(100));
    fs.utimesSync(file, 102, 102);
    let reached = false;
    for (let pass = 0; pass < 20; pass++) {
      const result = await worker.run(request(), 2, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children-progress');
      const entry = result.value.referenceEntries[0][1];
      if (entry.claudeCursor!.offset !== target) continue;
      reached = true;
      assert.ok(entry.claudeCursor!.offset < entry.size);
      assert.equal(entry.relationshipComplete, false);
      break;
    }
    assert.equal(reached, true);
    const finished = await completeDiscovery(worker, request(), 3, new AbortController().signal);
    assert.ok(finished?.value.kind === 'claude-children');
    assert.equal(finished.value.referenceEntries[0][1].relationshipComplete, true);
    assert.equal(finished.value.referenceEntries[0][1].claudeCursor!.offset, fs.statSync(file).size);
  } finally {
    worker.stop();
  }
});

test('zero-byte source resets preserve the request quantum allowance', async () => {
  const directory = tempDir('relationship-zero-byte-quanta-');
  const parents = Array.from({ length: 11 }, (_, index) => {
    const file = path.join(directory, `${index}.jsonl`);
    fs.writeFileSync(file, '{"type":"ignored"}\n');
    return {
      file,
      sessionId: String(index),
      agent: 'claude' as const,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    };
  });
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  const request = { kind: 'claude-children' as const, parents, repositoryRoots: [directory] };
  try {
    await completeDiscovery(worker, request, 1, new AbortController().signal);
    for (const parent of parents) fs.writeFileSync(parent.file, '');
    const reset = await worker.run(request, 2, new AbortController().signal);
    assert.ok(reset?.value.kind === 'claude-children-progress');
    assert.equal(reset.value.charges.readBytes, 0);
    assert.equal(reset.value.charges.quanta, 0);
    assert.equal(reset.value.charges.resets, parents.length);
    assert.equal(
      reset.value.referenceEntries.filter(([, entry]) => entry.claudeCursor?.offset === 0 && entry.size === 0).length,
      parents.length,
    );
    const result = await worker.run(request, 3, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.equal(result.value.continuation, false);
    assert.equal(result.value.charges!.quanta, 0);
    assert.equal(result.value.checkpoint?.completed.length, parents.length);
  } finally {
    worker.stop();
  }
});

test('a production discovery request admits at most eight quanta and ten replies', async () => {
  const directory = tempDir('relationship-production-replies-');
  const parents = Array.from({ length: 11 }, (_, index) => {
    const file = path.join(directory, `${index}.jsonl`);
    fs.writeFileSync(file, '{"type":"ignored"}\n');
    return {
      file,
      sessionId: String(index),
      agent: 'claude' as const,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    };
  });
  const worker = new ProgressiveWorker(source, () => true);
  try {
    let replies = 1;
    const result = await worker.run(
      { kind: 'claude-children', parents, repositoryRoots: [directory] },
      1,
      new AbortController().signal,
      () => {
        replies++;
      },
    );
    assert.ok(result?.value.kind === 'claude-children-progress');
    assert.equal(result.value.charges.quanta, 8);
    assert.ok(replies <= 10);
    console.log(
      `Production discovery reply cap: ${replies} replies, ${worker.transport.replyJsonBytes} serialized reply bytes, ${worker.transport.jsonMs} ms JSON accounting`,
    );
    assert.equal(result.value.checkpoint.completed.length, 8);
    assert.equal(
      (
        await completeDiscovery(
          worker,
          { kind: 'claude-children', parents, repositoryRoots: [directory] },
          2,
          new AbortController().signal,
        )
      )?.value.kind,
      'claude-children',
    );
  } finally {
    worker.stop();
  }
});

test.each(['claude', 'codex'] as const)('%s validation services selected work between read chunks', async (agent) => {
  const directory = tempDir('relationship-chunk-admission-');
  const file = path.join(directory, 'parent.jsonl');
  const selectedFile = path.join(directory, 'selected.jsonl');
  const armed = path.join(directory, 'armed');
  fs.writeFileSync(
    file,
    Array.from({ length: 300 }, () => JSON.stringify({ type: 'ignored', text: 'x'.repeat(1024) }) + '\n').join(''),
  );
  fs.writeFileSync(selectedFile, '{"type":"user","message":{"content":"hello"}}\n');
  const selected = {
    file: selectedFile,
    sessionId: 'selected',
    agent: 'claude',
    ...revisionOf(fs.statSync(selectedFile, { bigint: true })),
  };
  const scheduled = `performance.now=()=>0;const sf=require('node:fs'),sr=sf.readSync;const sp=require('node:worker_threads').parentPort;let queued=false,selectedFinished=false;const send=sp.postMessage.bind(sp);
    sp.postMessage=function(m){if(m.id===999){selectedFinished=true;return;}if(m.result)m.result.selectedFinished=selectedFinished;send(m);};
    sf.readSync=function(...args){const n=sr.apply(this,args);if(!queued&&sf.existsSync(${JSON.stringify(armed)})){queued=true;setImmediate(()=>sp.emit('message',{id:999,generation:88,request:{kind:'metadata',session:${JSON.stringify(selected)}}}));}return n;};`;
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [{ file, agent, sessionId: 'parent', ...revisionOf(fs.statSync(file, { bigint: true })) }],
    repositoryRoots: [directory],
    quantumBytes: 65536,
    discoveryBytes: 65536,
  });
  const worker = new ProgressiveWorker(scheduled + source);
  try {
    const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children');
    // A same-size change makes validation compare the whole prefix.
    const touched = new Date(first.value.referenceEntries[0][1].mtimeMs + 2000);
    fs.utimesSync(file, touched, touched);
    fs.writeFileSync(armed, 'ready');
    let selectedBeforeAcknowledgment: boolean | undefined;
    const result = await worker.run(request(), 2, new AbortController().signal, (reply) => {
      if (reply.value.kind === 'claude-children-delta' && reply.value.referenceEntries.length)
        selectedBeforeAcknowledgment ??= (reply as ProgressiveResult & { selectedFinished: boolean }).selectedFinished;
    });
    assert.ok(result?.value.kind === (agent === 'claude' ? 'claude-children-progress' : 'claude-children'));
    assert.equal(selectedBeforeAcknowledgment, true, 'selected work waited for the whole validation quantum');
  } finally {
    worker.stop();
  }
});

test('restored protected validation precedes a competing source and releases it after completion', async () => {
  const directory = tempDir('relationship-protected-validation-');
  const parents = ['protected', 'waiting'].map((sessionId) => {
    const file = path.join(directory, sessionId + '.jsonl');
    fs.writeFileSync(file, JSON.stringify({ type: 'ignored', text: 'x'.repeat(700000) }) + '\n');
    return { file, sessionId, agent: 'claude' as const, ...revisionOf(fs.statSync(file, { bigint: true })) };
  });
  let worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  const request = {
    kind: 'claude-children' as const,
    parents,
    repositoryRoots: [directory],
    quantumBytes: 65536,
    discoveryBytes: 65536,
  };
  try {
    let saved:
      | Extract<import('./progressiveworker').ProgressiveValue, { kind: 'claude-children-progress' }>
      | undefined;
    for (let pass = 0; pass < 20; pass++) {
      const result = await worker.run(request, 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children-progress');
      saved = result.value;
      if (saved.checkpoint.protectedFile) break;
    }
    assert.ok(saved?.checkpoint.protectedFile);
    const protectedParent = parents.find((parent) => normalizeFsPath(parent.file) === saved.checkpoint.protectedFile)!;
    const waiting = parents.find((parent) => parent !== protectedParent)!;
    const before = new Map(saved.referenceEntries);
    const waitingOffset = before.get(normalizeFsPath(waiting.file))?.claudeCursor?.offset ?? 0;
    // A same-size change makes validation compare the whole prefix.
    const touched = new Date(protectedParent.mtimeMs + 2000);
    fs.utimesSync(protectedParent.file, touched, touched);
    const checkpoint = {
      ...saved.checkpoint,
      parents: [waiting, protectedParent],
      catalog: [waiting, protectedParent],
    };
    worker.stop();
    worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    const next = await worker.run(
      { ...request, parents: checkpoint.parents, discovery: checkpoint, referenceEntries: saved.referenceEntries },
      2,
      new AbortController().signal,
    );
    assert.ok(next?.value.kind === 'claude-children-progress');
    const entries = new Map(next.value.referenceEntries);
    assert.ok(entries.get(normalizeFsPath(protectedParent.file))?.claudeCursor?.evidence?.validation?.digest.offset);
    assert.equal(entries.get(normalizeFsPath(waiting.file))?.claudeCursor?.offset ?? 0, waitingOffset);
    const selected = await worker.run(
      { kind: 'metadata', session: { ...waiting, ...revisionOf(fs.statSync(waiting.file, { bigint: true })) } },
      3,
      new AbortController().signal,
    );
    assert.equal(selected?.value.kind, 'metadata');
    const completed = await completeDiscovery(
      worker,
      { ...request, parents: checkpoint.parents },
      4,
      new AbortController().signal,
    );
    assert.ok(completed?.value.kind === 'claude-children');
    assert.equal(completed.value.checkpoint?.protectedFile, undefined);
    assert.equal(
      completed.value.referenceEntries.find(([file]) => file === normalizeFsPath(waiting.file))?.[1].claudeCursor
        ?.offset,
      fs.statSync(waiting.file).size,
    );
  } finally {
    worker.stop();
  }
});

async function discoveryState(
  worker: ProgressiveWorker,
  request: import('./progressiveworker').ProgressiveRequest,
  generation: number,
  signal: AbortSignal,
) {
  const result = await worker.run(request, generation, signal);
  assert.ok(result);
  if (result.value.kind !== 'claude-children' && result.value.kind !== 'claude-children-progress') return result;
  const value = result.value;
  if (value.kind === 'claude-children-progress') {
    for (const key of ['references', 'children', 'dispatchFacts'])
      assert.equal(key in value, false, 'pending state supplied catalog fields');
  }
  const references =
    value.kind === 'claude-children'
      ? value.references
      : value.referenceEntries.flatMap(([, entry]) => {
          const evidence = entry.claudeCursor?.evidence ?? entry.cursor?.evidence;
          return evidence?.validation || evidence?.accepted === null
            ? []
            : (entry.pendingReferences ?? entry.references);
        });
  return {
    ...result,
    value: {
      kind: 'claude-children' as const,
      references,
      children: value.kind === 'claude-children' ? value.children : [],
      dispatchFacts: value.kind === 'claude-children' ? value.dispatchFacts : [],
      referenceEntries: value.referenceEntries,
      complete: value.referenceEntries.every(([, entry]) => entry.relationshipComplete !== false),
      continuation: value.continuation,
    },
  };
}

test('generation 35 empty names reread an unchanged image-bearing rollout after restart', async () => {
  const directory = tempDir('image-title-restart-');
  const file = path.join(directory, 'session.jsonl');
  const cache = path.join(directory, 'derived-session-cache.json');
  const records = opening('codex');
  records.splice(
    2,
    1,
    {
      type: 'response_item',
      timestamp: timestamp(1),
      payload: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text:
              '# AGENTS.md instructions for C:/repo\n<INSTRUCTIONS>' +
              'injected-context '.repeat(9000) +
              '</INSTRUCTIONS>',
          },
        ],
      },
    },
    {
      type: 'response_item',
      timestamp: timestamp(1),
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '<environment_context>injected environment</environment_context>' }],
      },
    },
    {
      type: 'response_item',
      timestamp: timestamp(2),
      payload: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: '**Compare** the screenshot with [the panel](docs/ui-design.md)\nand explain the missing session heading',
          },
          { type: 'input_image', image_url: 'data:image/png;base64,' + 'A'.repeat(576978) },
        ],
      },
    },
  );
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
  const empty: DerivedTitleEntry = {
    size,
    mtimeMs,
    label: '',
    fullLabel: '',
    foldedLabel: '',
    activityMs: null,
    agentRun: false,
    outcome: null,
    stats: null,
  };
  fs.writeFileSync(cache, JSON.stringify({ version: 35, titles: [{ file, entry: empty }], claudeChildReferences: [] }));
  const loaded = loadDerivedCache(cache);
  assert.equal(loaded.titles.has(file), false);
  const worker = new ProgressiveWorker(source);
  try {
    const session = { file, size, mtimeMs, agent: 'codex' as const, sessionId: 'session' };
    const result = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
    assert.ok(result?.value.kind === 'metadata');
    assert.equal(result.value.entry.label, 'Compare the screenshot with the panel and explain the mis...');
    assert.equal(
      result.value.entry.fullLabel,
      'Compare the screenshot with the panel and explain the missing session heading',
    );
    assert.deepEqual({ size: fs.statSync(file).size, mtimeMs: fs.statSync(file).mtimeMs }, { size, mtimeMs });
    saveDerivedCache(cache, [[file, result.value.entry]], [], [], undefined, undefined, [], () => 'codex');
    const restored = loadDerivedCache(cache, { agentOf: () => 'codex' }).titles.get(file)!;
    assert.equal(restored.label, result.value.entry.label);
    assert.equal(restored.fullLabel, result.value.entry.fullLabel);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('metadata source recovery preserves earlier usage across slices append and restart', async () => {
  const directory = tempDir('metadata-source-slices-');
  const file = path.join(directory, 'session.jsonl');
  const records = [
    ...opening('codex'),
    { type: 'turn_context', timestamp: timestamp(1), payload: { turn_id: 'prompt', model: 'gpt-5-codex' } },
    {
      type: 'event_msg',
      timestamp: timestamp(2),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 12000, output_tokens: 50, cached_input_tokens: 500 },
          total_token_usage: { input_tokens: 12000, output_tokens: 50, cached_input_tokens: 500 },
          model_context_window: 200000,
        },
      },
    },
    ...Array.from({ length: 2000 }, () => ({ type: 'ignored', text: 'x'.repeat(256) })),
    {
      type: 'event_msg',
      timestamp: timestamp(3),
      payload: { type: 'task_complete', turn_id: 'prompt', last_agent_message: 'Finished' },
    },
    { type: 'event_msg', timestamp: timestamp(4), payload: { type: 'task_started', turn_id: 'empty' } },
    { type: 'event_msg', timestamp: timestamp(5), payload: { type: 'task_complete', turn_id: 'empty' } },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  let worker = new ProgressiveWorker(source);
  const request = () => ({
    kind: 'metadata-recovery' as const,
    session: {
      file,
      sessionId: 'session',
      agent: 'codex' as const,
      size: fs.statSync(file).size,
      mtimeMs: fs.statSync(file).mtimeMs,
    },
    eligible: ['session'],
    sliceBytes: 65536,
  });
  try {
    let previous = 0;
    const first = await worker.run(request(), 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'metadata-recovery' && first.value.status === 'pending');
    assert.equal(first.value.through, 65536);
    worker.stop();
    worker = new ProgressiveWorker(source);
    const rebuilt = await worker.run(request(), 1, new AbortController().signal);
    assert.ok(rebuilt?.value.kind === 'metadata-recovery');
    assert.equal(rebuilt.value.through, 65536, 'restart retained an unpublished parser cursor');
    previous = rebuilt.value.through;
    for (let i = 0; i < 20; i++) {
      if (i < 3) fs.appendFileSync(file, JSON.stringify({ type: 'ignored', text: 'append' }) + '\n');
      const result = await worker.run(request(), 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'metadata-recovery');
      assert.ok(result.value.readBytes <= 65536);
      assert.equal(result.value.through - previous, result.value.readBytes, 'a recovery slice repeated source bytes');
      previous = result.value.through;
      if (result.value.status === 'complete') {
        assert.deepEqual(result.value.read, readCodexSession(file, 'session', { tailBytes: fs.statSync(file).size }));
        assert.ok(result.value.read?.turns[0].usage);
        assert.equal(result.value.read?.turns.length, 1, 'an empty newest task displaced drawable history');
        return;
      }
    }
    assert.fail('forward metadata recovery did not finish');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['record', 'retained'] as const)(
  'metadata recovery bounds %s payload without publishing a complete answer',
  async (limit) => {
    const directory = tempDir('metadata-source-limits-');
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      [
        ...opening('codex'),
        ...Array.from({ length: 20 }, (_, i) => ({
          type: 'event_msg',
          timestamp: timestamp(i + 2),
          payload: {
            type: 'agent_message',
            message: 'Distinct update ' + i + ' ' + 'x'.repeat(1024),
            phase: 'commentary',
          },
        })),
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const worker = new ProgressiveWorker(source);
    try {
      const result = await worker.run(
        {
          kind: 'metadata-recovery',
          session: {
            file,
            sessionId: 'session',
            agent: 'codex',
            size: fs.statSync(file).size,
            mtimeMs: fs.statSync(file).mtimeMs,
          },
          eligible: ['session'],
          sliceBytes: 65536,
          ...(limit === 'record' ? { recordBytes: 512 } : { retainedBytes: 12000 }),
        },
        1,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'metadata-recovery');
      assert.equal(result.value.status, 'exhausted');
      assert.equal(result.value.read, undefined);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

// A Codex rollout whose tool output carries a spawn result and a large inline screenshot, as captured from real sessions.
function giantImageRollout(file: string, imageBytes: number): void {
  const records = [
    ...opening('codex'),
    { type: 'turn_context', timestamp: timestamp(1), payload: { turn_id: 'prompt', model: 'gpt-5.6' } },
    {
      type: 'response_item',
      timestamp: timestamp(2),
      payload: { type: 'function_call', name: 'spawn_agent', call_id: 'spawn', arguments: '{}' },
    },
    {
      type: 'response_item',
      timestamp: timestamp(3),
      payload: {
        type: 'custom_tool_call_output',
        call_id: 'spawn',
        output: [
          { type: 'input_text', text: JSON.stringify({ agent_id: 'child', nickname: 'Child' }) },
          ...(imageBytes
            ? [{ type: 'input_image', image_url: 'data:image/png;base64,' + 'iVBOR'.repeat(imageBytes / 5) }]
            : []),
        ],
      },
    },
    {
      type: 'event_msg',
      timestamp: timestamp(4),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 12000, output_tokens: 50, cached_input_tokens: 500 },
          total_token_usage: { input_tokens: 12000, output_tokens: 50, cached_input_tokens: 500 },
          model_context_window: 200000,
        },
      },
    },
    {
      type: 'event_msg',
      timestamp: timestamp(5),
      payload: { type: 'task_complete', turn_id: 'prompt', last_agent_message: 'Finished' },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
}

async function recoverInWorker(file: string, extra: object = {}, agent: AgentKind = 'codex') {
  const worker = new ProgressiveWorker(source);
  try {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    for (let slice = 0; slice < 100; slice++) {
      const result = await worker.run(
        {
          kind: 'metadata-recovery',
          session: { file, sessionId: 'session', agent, size: stat.size, mtimeMs: stat.mtimeMs },
          eligible: ['session'],
          sliceBytes: 16 * 1024 * 1024,
          ...extra,
        },
        1,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'metadata-recovery');
      if (result.value.status !== 'pending') return result.value;
    }
    throw new Error('metadata recovery did not finish');
  } finally {
    worker.stop();
  }
}

test('metadata recovery reads a rollout whose tool output holds a 12 MB screenshot', async () => {
  const directory = tempDir('metadata-giant-record-');
  try {
    const giant = path.join(directory, 'giant.jsonl');
    const plain = path.join(directory, 'plain.jsonl');
    giantImageRollout(giant, 12 * 1024 * 1024);
    giantImageRollout(plain, 0);
    const recovered = await recoverInWorker(giant);
    assert.equal(recovered.status, 'complete');
    // Slices that end inside the record carry its reduction across worker requests.
    const sliced = await recoverInWorker(giant, { sliceBytes: 2 * 1024 * 1024 });
    assert.equal(sliced.status, 'complete');
    assert.deepEqual(sessionStatFactsOf(sliced.read!), sessionStatFactsOf(recovered.read!));
    const expected = readCodexSession(plain, 'session', { tailBytes: fs.statSync(plain).size });
    const read = recovered.read!;
    assert.deepEqual(sessionStatFactsOf(read), sessionStatFactsOf(expected));
    assert.deepEqual(sessionOutcomeOf(read), sessionOutcomeOf(expected));
    assert.deepEqual(
      read.turns.map((turn) => [turn.prompt, turn.startedAt, turnCost(turn)]),
      expected.turns.map((turn) => [turn.prompt, turn.startedAt, turnCost(turn)]),
    );
    assert.equal(read.turns[0].prompt, 'Keep this open');
    assert.ok((turnCost(read.turns[0]).dollars ?? 0) > 0, 'the recovered turn lost its cost');
    const outcome = sessionOutcomeOf(read)!;
    assert.ok(
      [
        ...(outcome.openChildren ?? []),
        ...(outcome.closedChildren ?? []).map((child) => (typeof child === 'string' ? child : child.id)),
      ].includes('child'),
      'the spawn result before the screenshot was lost',
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('metadata recovery of a 12 MB record holds a small retained charge', () => {
  const directory = tempDir('metadata-giant-charge-');
  try {
    const file = path.join(directory, 'giant.jsonl');
    giantImageRollout(file, 12 * 1024 * 1024);
    const control = {
      through: 0,
      readBytes: 0,
      retainedCharge: 0,
      retainedLimit: 64 * 1024 * 1024,
      recordLimit: 16 * 1024 * 1024,
      reduceAbove: 1024 * 1024,
      accepts: codexSessionLineMayAffectRead,
      fragments: [] as Buffer[],
      fragmentBytes: 0,
    };
    const scan = beginForwardSessionRecovery(
      file,
      'codex',
      'session',
      () => createCodexSessionReducer('session', { maxTurns: 40 }),
      {
        chunkBytes: 256 * 1024,
        recovery: control,
      },
    );
    let peak = 0;
    let held = 0;
    for (let next = scan.next(); ; next = scan.next()) {
      peak = Math.max(peak, control.retainedCharge);
      held = Math.max(
        held,
        control.fragments.reduce((total, fragment) => total + fragment.length, 0),
      );
      if (next.done) {
        assert.ok(next.value.read, 'recovery published no answer');
        break;
      }
    }
    // Reduction starts once the unfinished record passes 1 MiB, so at most 1 MiB and one chunk of it is held whole.
    assert.ok(held <= 1024 * 1024 + 256 * 1024, `recovery held ${held} bytes of one record`);
    assert.ok(peak < 64 * 1024, `the reduced record charged ${peak} bytes`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('metadata recovery keeps compaction usage and Claude facts past reduced records', async () => {
  const directory = tempDir('metadata-reduced-records-');
  const limits = { reduceAboveBytes: 4096, recordBytes: 256 * 1024 };
  const write = (file: string, records: object[]) =>
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const compacted = (history: object[]) => [
    ...opening('codex'),
    { type: 'turn_context', timestamp: timestamp(1), payload: { turn_id: 'prompt', model: 'gpt-5.6' } },
    {
      type: 'compacted',
      timestamp: timestamp(2),
      payload: {
        message: '',
        replacement_history: history,
        latest_token_usage_record: { usage: { input_tokens: 30000, output_tokens: 10, cached_input_tokens: 0 } },
      },
    },
    {
      type: 'event_msg',
      timestamp: timestamp(3),
      payload: { type: 'task_complete', turn_id: 'prompt', last_agent_message: 'Finished' },
    },
  ];
  const document = (data: string) => [
    {
      type: 'user',
      promptId: 'prompt',
      timestamp: timestamp(0),
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'Read this report' },
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } },
        ],
      },
    },
    {
      type: 'assistant',
      timestamp: timestamp(1),
      requestId: 'request',
      message: {
        id: 'message',
        model: 'claude-opus-4-6',
        role: 'assistant',
        content: [{ type: 'text', text: 'Read it' }],
        usage: { input_tokens: 4000, output_tokens: 20 },
      },
    },
  ];
  try {
    const files = Object.fromEntries(
      ['codex-giant', 'codex-plain', 'claude-giant', 'claude-plain'].map((name) => [
        name,
        path.join(directory, name + '.jsonl'),
      ]),
    );
    const history = Array.from({ length: 64 }, (_, i) => ({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'Earlier ] "work" ' + i + ' ' + 'x'.repeat(32 * 1024) }],
    }));
    write(files['codex-giant'], compacted(history));
    write(files['codex-plain'], compacted([]));
    write(files['claude-giant'], document('JVBER'.repeat(440 * 1024)));
    write(files['claude-plain'], document('JVBER'));
    assert.ok(fs.statSync(files['codex-giant']).size > 2 * 1024 * 1024);
    assert.ok(fs.statSync(files['claude-giant']).size > 2 * 1024 * 1024);

    const codex = await recoverInWorker(files['codex-giant'], limits);
    assert.equal(codex.status, 'complete');
    const codexExpected = readCodexSession(files['codex-plain'], 'session', {
      tailBytes: fs.statSync(files['codex-plain']).size,
    });
    assert.deepEqual(sessionStatFactsOf(codex.read!), sessionStatFactsOf(codexExpected));
    assert.equal(codex.read!.compactions.length, 1);
    assert.equal(codex.read!.compactions[0].contextBefore, 30000, 'the compaction lost its usage');

    const claude = await recoverInWorker(files['claude-giant'], limits, 'claude');
    assert.equal(claude.status, 'complete');
    const claudeExpected = readSession(files['claude-plain'], 'session', {
      tailBytes: fs.statSync(files['claude-plain']).size,
    });
    assert.deepEqual(sessionStatFactsOf(claude.read!), sessionStatFactsOf(claudeExpected));
    assert.deepEqual(sessionOutcomeOf(claude.read!), sessionOutcomeOf(claudeExpected));
    assert.ok(claude.read!.turns[0].usage, 'the Claude turn lost its usage');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('metadata recovery drops a broken reduced record and reads a reduced last record', async () => {
  const directory = tempDir('metadata-reduced-edges-');
  const limits = { reduceAboveBytes: 4096, recordBytes: 256 * 1024 };
  const usage = (input: number, padding = '') => ({
    type: 'event_msg',
    timestamp: timestamp(3),
    payload: {
      type: 'token_count',
      info: {
        last_token_usage: { input_tokens: input, output_tokens: 50, cached_input_tokens: 0 },
        total_token_usage: { input_tokens: input, output_tokens: 50, cached_input_tokens: 0 },
        model_context_window: 200000,
        ...(padding ? { padding } : {}),
      },
    },
  });
  const lines = (...records: (object | string)[]) =>
    records.map((record) => (typeof record === 'string' ? record : JSON.stringify(record)));
  const turn = [
    ...opening('codex'),
    { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: 'prompt', model: 'gpt-5.6' } },
  ];
  const broken = '{"type":"compacted","payload":{"message":"' + 'x'.repeat(8192);
  const padding = 'x'.repeat(8192);
  const files: Record<string, string> = {
    plain: lines(...turn, usage(12000)).join('\n') + '\n',
    brokenMiddle: lines(...turn, broken, usage(12000)).join('\n') + '\n',
    brokenLast: lines(...turn, usage(12000), broken).join('\n'),
    paddedLast: lines(...turn, usage(12000, padding)).join('\n'),
  };
  try {
    const recovered: Record<string, Awaited<ReturnType<typeof recoverInWorker>>> = {};
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(directory, name + '.jsonl');
      fs.writeFileSync(file, text);
      recovered[name] = await recoverInWorker(file, limits);
    }
    const expected = sessionStatFactsOf(recovered.plain.read!);
    assert.ok(
      expected?.turns.some((turn) => turn.contextTokens),
      'the plain rollout has no context figure to compare',
    );
    for (const name of ['brokenMiddle', 'brokenLast', 'paddedLast']) {
      assert.equal(recovered[name].status, 'complete', name);
      assert.deepEqual(sessionStatFactsOf(recovered[name].read!), expected, name);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('metadata recovery keeps the end of a long Agent result in a child transcript', async () => {
  const directory = tempDir('metadata-reduced-agent-tail-');
  const file = path.join(directory, 'child.jsonl');
  const id = 'a6dc23d1b0eaed94d';
  const report =
    'Report line with \\ "quotes" and é\n'.repeat(12_000) +
    `agentId: ${id} (use SendMessage with to: '${id}', summary: '<5-10 word recap>' to continue this agent)\n` +
    '<usage>subagent_tokens: 63920\ntool_uses: 57\nduration_ms: 221257</usage>';
  const sidechain = { isSidechain: true, agentId: 'child-1', cwd: 'c:/repo' };
  const records = [
    {
      ...sidechain,
      type: 'user',
      timestamp: timestamp(0),
      message: { role: 'user', content: 'launch a nested agent' },
    },
    {
      ...sidechain,
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: 'launch', name: 'Agent', input: { description: 'Nested sweep' } }],
      },
    },
    {
      ...sidechain,
      type: 'user',
      timestamp: timestamp(2),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'launch', content: [{ type: 'text', text: report }] }],
      },
    },
    {
      ...sidechain,
      type: 'assistant',
      timestamp: timestamp(3),
      message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'The sweep finished.' }] },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  try {
    assert.ok(Buffer.byteLength(report) > 4 * 64 * 1024, 'the report is too short to lose its middle');
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const session = { file, sessionId: 'child-1', agent: 'claude', size: stat.size, mtimeMs: stat.mtimeMs };
    const recovered = await recoverInWorker(
      file,
      { reduceAboveBytes: 4096, session: { ...session, childTranscript: true }, eligible: ['child-1'] },
      'claude',
    );
    assert.equal(recovered.status, 'complete');
    const rows = (read: SessionRead) =>
      read.turns.flatMap((turn) =>
        turn.agents.map(({ id, status, tokens, toolUses, durationMs }) => ({
          id,
          status,
          tokens,
          toolUses,
          durationMs,
        })),
      );
    const expected = rows(readSession(file, 'child-1', { tailBytes: stat.size, childTranscript: true }));
    assert.deepEqual(expected, [{ id, status: 'completed', tokens: 63920, toolUses: 57, durationMs: 221257 }]);
    assert.deepEqual(rows(recovered.read!), expected, 'the reduced result lost the end its child id is read from');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Claude worker requests leave the Codex catalog canonical paths untouched', async () => {
  const directory = tempDir('worker-claude-codex-paths-');
  const file = path.join(directory, 'parent.jsonl');
  const marker = path.join(directory, 'realpath-calls');
  fs.writeFileSync(
    file,
    JSON.stringify({ type: 'user', timestamp: timestamp(0), message: { role: 'user', content: 'review' } }) + '\n',
  );
  const instrumented =
    source +
    `\nconst nativePath = require('node:fs').realpathSync.native; require('node:fs').realpathSync.native = (...args) => { require('node:fs').appendFileSync(${JSON.stringify(marker)}, String(args[0]) + '\\n'); return nativePath(...args); };`;
  const worker = new ProgressiveWorker(instrumented);
  try {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const result = await worker.run(
      {
        kind: 'window',
        input: {
          session: { agent: 'claude', file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs },
          folders: [],
          maxTurns: 40,
          tailBytes: 4096,
          children: [
            {
              file: path.join(directory, 'codex.jsonl'),
              threadId: 'codex',
              parentThreadId: 'other',
              agentPath: '/root/codex',
              openedAt: null,
              startedAt: null,
              threadSource: 'subagent',
              backgroundReview: false,
            },
          ],
        },
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'window');
    assert.equal(fs.existsSync(marker), false);
  } finally {
    worker.stop();
  }
});

test('a Claude worker window passes built-in commands the CLI answered beyond the tail to the earlier real turn', async () => {
  const directory = tempDir('worker-claude-local-commands-');
  const file = path.join(directory, 'parent.jsonl');
  const records: object[] = [
    { type: 'user', uuid: 'real', timestamp: timestamp(0), message: { role: 'user', content: 'real question' } },
    {
      type: 'assistant',
      uuid: 'real-answer',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        model: 'claude-opus-4-1',
        content: [{ type: 'text', text: 'real answer' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
  ];
  const command = (uuid: string, second: number) => ({
    type: 'user',
    uuid,
    timestamp: timestamp(second),
    message: {
      role: 'user',
      content:
        '<command-name>/mcp</command-name>\n<command-message>mcp</command-message>\n<command-args></command-args>',
    },
  });
  const answer = (uuid: string, second: number, text: string) => ({
    type: 'user',
    uuid: `${uuid}-answer`,
    parentUuid: uuid,
    timestamp: timestamp(second),
    message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` },
  });
  for (let index = 0; index < 40; index++) {
    records.push(command(`mcp-${index}`, 2 + index), answer(`mcp-${index}`, 2 + index, 'Reconnected. '.repeat(20)));
  }
  // The tail starts inside the newest command, so only the tail holds its answer.
  const blank = JSON.stringify(answer('mcp-last', 50, '')).length;
  records.push(command('mcp-last', 50), answer('mcp-last', 50, 'x'.repeat(3950 - blank)));
  const lines = records.map((record) => JSON.stringify(record));
  const [commandBytes, answerBytes] = lines.slice(-2).map((line) => Buffer.byteLength(line) + 1);
  assert.ok(
    answerBytes < 4096 && commandBytes + answerBytes > 4096,
    'the tail no longer splits a command from its answer',
  );
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const worker = new ProgressiveWorker(source);
  try {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const result = await worker.run(
      {
        kind: 'window',
        input: {
          session: { agent: 'claude', file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs },
          folders: [],
          maxTurns: 40,
          tailBytes: 4096,
          children: [],
        },
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'window');
    assert.deepEqual(
      result.value.read.turns.map((turn) => turn.prompt),
      ['real question'],
      'the timeline opened without the real turn before the commands',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function dispatchWorkerSource(requestKiB: number, cursorKiB = 64 * 1024): string {
  return source
    .replace(
      'var CODEX_DISPATCH_REQUEST_BYTES = 8 * 1024 * 1024;',
      `var CODEX_DISPATCH_REQUEST_BYTES = ${requestKiB} * 1024;`,
    )
    .replace(
      'var MAX_CODEX_DISPATCH_CURSOR_BYTES = 64 * 1024 * 1024;',
      `var MAX_CODEX_DISPATCH_CURSOR_BYTES = ${cursorKiB} * 1024;`,
    );
}

test('stable partial Codex parents yield to a later dispatch and resume after an append', async () => {
  const directory = tempDir('panel-progressive-codex-fair-');
  const childId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, `${JSON.stringify({ type: 'user', cwd: directory })}\n`);
  const parents = Array.from({ length: 6 }, (_unused, index) => {
    const file = path.join(directory, `parent-${index}.jsonl`);
    const records = [
      { type: 'session_meta', timestamp: timestamp(0), payload: { id: `parent-${index}`, cwd: directory } },
      { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: `turn-${index}` } },
      { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: `turn-${index}` } },
    ];
    const opening = records.map((record) => JSON.stringify(record) + '\n').join('');
    const tail =
      index === 5
        ? JSON.stringify({
            type: 'event_msg',
            timestamp: timestamp(3),
            payload: {
              type: 'item_completed',
              item: {
                type: 'CommandExecution',
                id: 'launch',
                parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
                stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
              },
            },
          }) + '\n'
        : JSON.stringify({ type: 'ignored', payload: 'x'.repeat(5 * 1024) }).slice(0, -2);
    fs.writeFileSync(file, opening + tail);
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { agent: 'codex' as const, file, sessionId: `parent-${index}`, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  // Byte allowances bound discovery while the parent resumes after an append.
  const worker = new ProgressiveWorker('performance.now=()=>0;' + dispatchWorkerSource(36));
  try {
    const request = {
      kind: 'claude-children' as const,
      parents,
      catalog: [
        { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
      ],
      repositoryRoots: [directory],
    };
    const first = await discoveryState(worker, request, 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children');
    assert.equal(first.value.complete, false);
    assert.equal(first.value.continuation, true);
    let entries = first.value.referenceEntries;
    let found = false;
    for (let pass = 2; pass <= 40; pass++) {
      const result = await discoveryState(
        worker,
        { ...request, referenceEntries: entries },
        pass,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'claude-children');
      entries = result.value.referenceEntries;
      found = result.value.references.some((reference) => reference.sessionId === childId);
      if (found) {
        assert.equal(result.value.complete, false, 'partial parents gave a complete negative answer');
        assert.equal(result.value.continuation, false, 'stable EOF requested another scan');
        break;
      }
    }
    assert.equal(found, true, 'unchanged partial parents starved the later dispatch');
    fs.appendFileSync(parents[0].file, '"}\n');
    const stat = revisionOf(fs.statSync(parents[0].file, { bigint: true }));
    parents[0] = { ...parents[0], size: stat.size, mtimeMs: stat.mtimeMs };
    const appended = await discoveryState(
      worker,
      { ...request, parents, referenceEntries: entries },
      5,
      new AbortController().signal,
    );
    assert.ok(appended?.value.kind === 'claude-children');
    assert.equal(
      appended.value.referenceEntries.find(([, entry]) => entry.sessionId === 'parent-0')?.[1].complete,
      true,
    );
    // The parent stops growing. Discovery then settles, so the session list can complete.
    let settled = appended;
    for (let pass = 6; pass <= 12 && settled.value.kind === 'claude-children' && settled.value.continuation; pass++) {
      const next = await discoveryState(
        worker,
        { ...request, parents, referenceEntries: settled.value.referenceEntries },
        pass,
        new AbortController().signal,
      );
      assert.ok(next?.value.kind === 'claude-children');
      settled = next;
    }
    assert.ok(settled.value.kind === 'claude-children');
    assert.equal(settled.value.continuation, false, 'a parent that grew once and then stopped kept discovery pending');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a completed Codex parent defers later growth until the next refresh reads the new bytes', async () => {
  const directory = tempDir('panel-progressive-codex-grown-');
  const childId = '6b8c18d2-c0d0-4e07-8fc3-9f02a710a992';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, JSON.stringify({ type: 'user', cwd: directory }) + String.fromCharCode(10));
  const file = path.join(directory, 'parent.jsonl');
  const line = (record: object) => JSON.stringify(record) + String.fromCharCode(10);
  fs.writeFileSync(
    file,
    line({ type: 'session_meta', timestamp: timestamp(0), payload: { id: 'parent', cwd: directory } }) +
      line({ type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: 'turn' } }) +
      line({ type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: 'turn' } }),
  );
  const launch = line({
    type: 'event_msg',
    timestamp: timestamp(3),
    payload: {
      type: 'item_completed',
      item: {
        type: 'CommandExecution',
        id: 'launch',
        parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
        stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
      },
    },
  });
  // The launch lands after the parent scan and before the publication walk.
  const mutate = path.join(directory, 'mutate');
  const parts = source.split('found = walk();');
  assert.equal(parts.length, 3, 'the worker no longer walks once before and once after its parent scans');
  const grow = `if (require('node:fs').existsSync(${JSON.stringify(mutate)})) { require('node:fs').appendFileSync(${JSON.stringify(file)}, ${JSON.stringify(launch)}); require('node:fs').unlinkSync(${JSON.stringify(mutate)}); }`;
  const worker = new ProgressiveWorker(
    'performance.now=()=>0;' + parts[0] + 'found = walk();' + parts[1] + grow + 'found = walk();' + parts[2],
  );
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const request = (referenceEntries?: unknown) => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return {
      kind: 'claude-children' as const,
      parents: [{ agent: 'codex' as const, file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs }],
      catalog: [
        { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
      ],
      repositoryRoots: [directory],
      ...(referenceEntries ? { referenceEntries } : {}),
    } as import('./progressiveworker').ProgressiveRequest;
  };
  try {
    fs.writeFileSync(mutate, 'grow');
    const grown = await discoveryState(worker, request(), 1, new AbortController().signal);
    assert.ok(grown?.value.kind === 'claude-children');
    assert.equal(fs.existsSync(mutate), false, 'the parent did not grow during the pass');
    assert.equal(grown.value.continuation, false, 'a completed parent withheld publication after later growth');
    assert.equal(grown.value.references.length, 0, 'the pass read bytes written after its scan');
    const next = await discoveryState(worker, request(grown.value.referenceEntries), 2, new AbortController().signal);
    assert.ok(next?.value.kind === 'claude-children');
    assert.ok(
      next.value.references.some((reference) => reference.sessionId === childId),
      'the next pass treated the grown bytes as already read',
    );
    assert.equal(next.value.continuation, false, 'the parent stopped growing but discovery stayed pending');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['during every forward read', 'on its own clock'])(
  'a Codex parent that grows %s completes its coverage and asks for no continuation',
  async (writer) => {
    const directory = tempDir('panel-progressive-codex-live-');
    const childId = '7c9d29e3-d1e1-4f18-9fd4-a013b821bab3';
    const child = path.join(directory, `${childId}.jsonl`);
    fs.writeFileSync(child, JSON.stringify({ type: 'user', cwd: directory }) + String.fromCharCode(10));
    const file = path.join(directory, 'parent.jsonl');
    const line = (record: object) => JSON.stringify(record) + String.fromCharCode(10);
    fs.writeFileSync(
      file,
      line({
        type: 'session_meta',
        timestamp: timestamp(0),
        payload: { id: 'parent', cwd: directory },
      }) +
        line({
          type: 'event_msg',
          timestamp: timestamp(1),
          payload: { type: 'task_started', turn_id: 'turn' },
        }) +
        line({ type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: 'turn' } }) +
        line({
          type: 'event_msg',
          timestamp: timestamp(3),
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'launch',
              parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
              stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
            },
          },
        }) +
        line({ type: 'ignored', payload: 'x'.repeat(2000) }).repeat(300),
    );
    const opening = fs.statSync(file).size;
    // The writer on its own clock appends every millisecond, so its appends also land during check reads.
    const clock = writer === 'on its own clock';
    const worker = new ProgressiveWorker('performance.now=()=>0;' + (clock ? '' : liveWriters([file])) + source);
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const childStat = revisionOf(fs.statSync(child, { bigint: true }));
    const stop = clock ? await clockWriter([file], 1, line({ type: 'ignored' })) : undefined;
    try {
      const request = (referenceEntries?: [string, any][]) =>
        ({
          kind: 'claude-children',
          parents: [{ agent: 'codex', file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs }],
          catalog: [
            {
              agent: 'claude',
              file: child,
              sessionId: childId,
              size: childStat.size,
              mtimeMs: childStat.mtimeMs,
            },
          ],
          repositoryRoots: [directory],
          ...(referenceEntries ? { referenceEntries } : {}),
        }) as import('./progressiveworker').ProgressiveRequest;
      let result = await discoveryState(worker, request(), 1, new AbortController().signal);
      if (clock)
        for (let pass = 2; result?.value.kind === 'claude-children' && result.value.continuation && pass < 10; pass++)
          result = await discoveryState(
            worker,
            request(result.value.referenceEntries),
            pass,
            new AbortController().signal,
          );
      if (stop) assert.ok((await stop()).length > 0, 'the writer never appended');
      assert.ok(fs.statSync(file).size > opening, 'the parent never grew during its read');
      assert.ok(result?.value.kind === 'claude-children');
      assert.equal(
        result.value.referenceEntries.find(([, entry]) => entry.sessionId === 'parent')?.[1].complete,
        true,
        'growth during the read left the Codex coverage incomplete',
      );
      assert.equal(result.value.continuation, false, 'growth during the read asked for another pass');
      assert.ok(result.value.references.some((reference) => reference.sessionId === childId));
    } finally {
      await stop?.();
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('a rotated scan hides a changed parent until it reads the replacement receipt', async () => {
  const directory = tempDir('panel-progressive-codex-rotated-');
  const oldId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const newId = '6b8c18d2-c0d0-4ea7-aec3-9f02ac71a992';
  const catalog = [oldId, newId].map((sessionId) => {
    const file = path.join(directory, `${sessionId}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: directory })}\n`);
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { agent: 'claude' as const, file, sessionId, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  const receipt = (sessionId: string) =>
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'launch',
          parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
          stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${sessionId}"}`,
        },
      },
    }) + '\n';
  const firstFile = path.join(directory, 'parent-0.jsonl');
  const prefix = [
    { type: 'session_meta', payload: { id: 'parent-0', cwd: directory } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } },
    { type: 'turn_context', payload: { turn_id: 'launch' } },
  ]
    .map((record) => JSON.stringify(record) + '\n')
    .join('');
  fs.writeFileSync(
    firstFile,
    prefix + receipt(oldId) + `${JSON.stringify({ type: 'ignored', payload: 'x'.repeat(9 * 1024 * 1024) })}\n`,
  );
  const secondFile = path.join(directory, 'parent-1.jsonl');
  fs.writeFileSync(
    secondFile,
    `${JSON.stringify({ type: 'session_meta', payload: { id: 'parent-1', cwd: directory } })}\n`,
  );
  const parents = [firstFile, secondFile].map((file, index) => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { agent: 'codex' as const, file, sessionId: `parent-${index}`, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  // A relationship scan stops after 15 ms of the worker clock. Until the comparison of the rewritten bytes finishes,
  // the parent keeps its old references. This clock never advances, so bytes alone bound each request. The first
  // request reads at most 1 MiB, so the second request can compare all of it within its default 8 MiB.
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const request = { kind: 'claude-children' as const, parents, catalog, repositoryRoots: [directory] };
    const first = await discoveryState(
      worker,
      { ...request, discoveryBytes: 1024 * 1024 },
      1,
      new AbortController().signal,
    );
    assert.equal(first?.value.kind, 'claude-children');
    if (!first || first.value.kind !== 'claude-children') return;
    assert.deepEqual(
      first.value.references.map((reference) => reference.sessionId),
      [oldId],
    );
    const original = fs.readFileSync(firstFile, 'utf8');
    fs.writeFileSync(firstFile, original.replace(oldId, newId));
    const changed = new Date(parents[0].mtimeMs + 1000);
    fs.utimesSync(firstFile, changed, changed);
    const stat = revisionOf(fs.statSync(firstFile, { bigint: true }));
    parents[0] = { ...parents[0], size: stat.size, mtimeMs: stat.mtimeMs };
    assert.equal(stat.size, first.value.referenceEntries.find(([, entry]) => entry.sessionId === 'parent-0')?.[1].size);
    const waiting = await discoveryState(
      worker,
      { ...request, parents, referenceEntries: first.value.referenceEntries },
      2,
      new AbortController().signal,
    );
    assert.equal(waiting?.value.kind, 'claude-children');
    if (!waiting || waiting.value.kind !== 'claude-children') return;
    assert.deepEqual(
      waiting.value.references.filter((reference) => reference.sessionId === oldId),
      [],
    );
    let rescanned = await discoveryState(
      worker,
      { ...request, parents, referenceEntries: waiting.value.referenceEntries },
      3,
      new AbortController().signal,
    );
    for (
      let pass = 0;
      rescanned?.value.kind === 'claude-children' &&
      !rescanned.value.references.some((reference) => reference.sessionId === newId) &&
      pass < 40;
      pass++
    )
      rescanned = await discoveryState(
        worker,
        { ...request, parents, referenceEntries: rescanned.value.referenceEntries },
        3,
        new AbortController().signal,
      );
    assert.equal(rescanned?.value.kind, 'claude-children');
    if (rescanned?.value.kind === 'claude-children')
      assert.deepEqual(
        rescanned.value.references.map((reference) => reference.sessionId),
        [newId],
      );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a pass after a complete reply that asks for another pass starts its count at the unchanged finished sources', async () => {
  const directory = tempDir('panel-progressive-seeded-pass-');
  const line = (record: object) => JSON.stringify(record) + String.fromCharCode(10);
  const parents = Array.from({ length: 5 }, (_unused, index) => {
    const file = path.join(directory, `parent-${index}.jsonl`);
    fs.writeFileSync(file, line({ type: 'user', cwd: directory, message: { content: `prompt ${index}` } }));
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { agent: 'claude' as const, file, sessionId: `parent-${index}`, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  const worker = new ProgressiveWorker(source);
  try {
    const request = () =>
      ({
        kind: 'claude-children',
        parents,
        repositoryRoots: [directory],
      }) as import('./progressiveworker').ProgressiveRequest;
    const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
    assert.equal(first?.value.kind, 'claude-children');
    // An active session writes to its transcript, so the follow-up pass finds one grown parent.
    fs.appendFileSync(parents[0].file, line({ type: 'user', cwd: directory, message: { content: 'follow-up' } }));
    const grown = revisionOf(fs.statSync(parents[0].file, { bigint: true }));
    parents[0] = { ...parents[0], size: grown.size, mtimeMs: grown.mtimeMs };
    const counts: number[] = [];
    const completed = new Set<string>();
    const second = await worker.run(request(), 2, new AbortController().signal, (result) => {
      if (result.value.kind !== 'claude-children-delta') return true;
      for (const file of result.value.checkpoint?.completed ?? []) completed.add(file);
      for (const [file, complete] of result.value.completed) if (complete) completed.add(file);
      counts.push(completed.size - Number(completed.has(normalizeFsPath(parents[0].file))));
      return true;
    });
    assert.equal(second?.value.kind, 'claude-children');
    if (second?.value.kind !== 'claude-children') return;
    assert.equal(counts[0], 4, 'the follow-up count restarted below the unchanged finished sources');
    assert.equal(second.value.charges?.quanta, 1, 'the follow-up pass read an unchanged finished source');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a pass keeps an active transcript that grows after its seed check', async () => {
  const directory = tempDir('panel-progressive-seed-growth-');
  const line = (record: object) => JSON.stringify(record) + String.fromCharCode(10);
  const files = ['finished', 'active'].map((name) => {
    const file = path.join(directory, `${name}.jsonl`);
    fs.writeFileSync(file, line({ type: 'user', cwd: directory, message: { content: name } }));
    return file;
  });
  const parents = () =>
    files.map((file, index) => {
      const stat = revisionOf(fs.statSync(file, { bigint: true }));
      return { agent: 'claude' as const, file, sessionId: `parent-${index}`, size: stat.size, mtimeMs: stat.mtimeMs };
    });
  // The worker appends to the active transcript right after its next stat, as an agent writing between two checks would.
  const marker = files[1] + '.grow';
  const growing = buildSync({
    entryPoints: [path.join(__dirname, 'progressiveworker-entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    write: false,
    banner: {
      js: `(() => {
        const fs = require('node:fs');
        const stat = fs.statSync;
        fs.statSync = function (file, ...rest) {
          const value = stat.call(this, file, ...rest);
          if (String(file) === ${JSON.stringify(files[1])} && fs.existsSync(${JSON.stringify(marker)})) {
            fs.unlinkSync(${JSON.stringify(marker)});
            fs.appendFileSync(file, ${JSON.stringify(line({ type: 'user', cwd: directory, message: { content: 'more' } }))});
          }
          return value;
        };
      })();`,
    },
  }).outputFiles[0].text;
  const worker = new ProgressiveWorker(growing);
  try {
    const request = (): import('./progressiveworker').ProgressiveRequest => ({
      kind: 'claude-children',
      parents: parents(),
      repositoryRoots: [directory],
    });
    const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
    assert.equal(first?.value.kind, 'claude-children');
    // The finished source changes, so the next pass creates an epoch and seeds it.
    fs.appendFileSync(files[0], line({ type: 'user', cwd: directory, message: { content: 'again' } }));
    fs.appendFileSync(files[1], line({ type: 'user', cwd: directory, message: { content: 'again' } }));
    fs.writeFileSync(marker, '');
    // A pass that reaches its slice deadline replies with progress, so the same request runs again until the complete reply.
    const follow = request();
    let second: ProgressiveResult | null = null;
    let resets = 0;
    for (let pass = 0; pass < 20; pass++) {
      second = await worker.run(follow, 2, new AbortController().signal);
      if (second?.value.kind === 'claude-children' || second?.value.kind === 'claude-children-progress')
        resets += second.value.charges?.resets ?? 0;
      if (second?.value.kind !== 'claude-children-progress') break;
    }
    assert.equal(fs.existsSync(marker), false, 'the worker never checked the active transcript');
    assert.equal(second?.value.kind, 'claude-children', 'the request replied with progress in all 20 runs');
    assert.equal(resets, 0, 'growth after the seed check reset the active transcript');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A worker that is paused before every clock read sees each deadline pass at the next read, whatever the count of reads.
const JUMPING_CLOCK = '{const now=performance.now.bind(performance);let skew=0;performance.now=()=>now()+(skew+=20);}';

test.each(['the real clock', 'a clock that jumps 20 ms on every read'])(
  'a pass after a complete reply reads an unchanged Codex rollout that stopped before its end, under %s',
  async (clock) => {
    const directory = tempDir('panel-progressive-seeded-codex-');
    const file = path.join(directory, 'parent.jsonl');
    const filler = JSON.stringify({ type: 'ignored', payload: 'x'.repeat(1024) }) + String.fromCharCode(10);
    fs.writeFileSync(
      file,
      JSON.stringify({ type: 'session_meta', timestamp: timestamp(0), payload: { id: 'parent', cwd: directory } }) +
        String.fromCharCode(10) +
        filler.repeat(960),
    );
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const parent = { agent: 'codex' as const, file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs };
    const worker = new ProgressiveWorker((clock === 'the real clock' ? '' : JUMPING_CLOCK) + source);
    try {
      const request = {
        kind: 'claude-children' as const,
        parents: [parent],
        repositoryRoots: [directory],
        discoveryBytes: 64 * 1024,
      };
      // A pass that reaches its deadline replies with progress, so each request runs again until a reply that is not progress.
      // The charges of every reply of a request add up.
      const pass = async (generation: number) => {
        const charges = { hits: 0, quanta: 0 };
        for (let attempt = 0; attempt < 20; attempt++) {
          const result = await worker.run(request, generation, new AbortController().signal);
          assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
          charges.hits += result.value.charges?.hits ?? 0;
          charges.quanta += result.value.charges?.quanta ?? 0;
          if (result.value.kind === 'claude-children') return { value: result.value, charges };
        }
        throw new Error(`request ${generation} never replied without progress`);
      };
      const first = await pass(1);
      assert.equal(first.value.continuation, true, 'the first pass reached the end of the rollout');
      const stopped = first.value.referenceEntries[0][1];
      assert.equal(stopped.visitedEof, false);
      const second = await pass(2);
      assert.equal(second.charges.hits, 0, 'an unfinished Codex rollout counted as finished');
      assert.ok(second.charges.quanta >= 1, 'the follow-up pass skipped an unfinished Codex rollout');
      assert.ok(second.value.referenceEntries[0][1].cursor!.offset > stopped.cursor!.offset);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('unfinished cursor overflow keeps discovery and saved progress alive', async () => {
  const directory = tempDir('panel-progressive-codex-overflow-');
  const childId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, `${JSON.stringify({ type: 'user', cwd: directory })}\n`);
  const parents = Array.from({ length: 8 }, (_unused, index) => {
    const file = path.join(directory, `parent-${index}.jsonl`);
    fs.writeFileSync(
      file,
      index === 7
        ? [
            { type: 'session_meta', payload: { id: `parent-${index}`, cwd: directory } },
            { type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } },
            { type: 'turn_context', payload: { turn_id: 'launch' } },
            {
              type: 'event_msg',
              payload: {
                type: 'item_completed',
                item: {
                  type: 'CommandExecution',
                  id: 'launch',
                  parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
                  stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
                },
              },
            },
          ]
            .map((record) => JSON.stringify(record) + '\n')
            .join('')
        : `${JSON.stringify({ type: 'session_meta', payload: { id: `parent-${index}`, cwd: directory } })}\n${JSON.stringify({ type: 'ignored', payload: 'x'.repeat(100 * 1024) })}\n`,
    );
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { agent: 'codex' as const, file, sessionId: `parent-${index}`, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const request = {
    kind: 'claude-children' as const,
    parents,
    catalog: [
      { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
    ],
    repositoryRoots: [directory],
  };
  const limitedSource = dispatchWorkerSource(24, 0.25);
  assert.ok(limitedSource.includes('var MAX_CODEX_DISPATCH_CURSOR_BYTES = 0.25 * 1024;'));
  let worker = new ProgressiveWorker(limitedSource);
  try {
    let entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [];
    let found = false;
    for (let pass = 1; pass <= 120; pass++) {
      const result = await discoveryState(
        worker,
        { ...request, referenceEntries: entries },
        pass,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'claude-children', 'cursor overflow aborted discovery');
      entries = result.value.referenceEntries;
      assert.ok(
        entries.reduce(
          (bytes, [, entry]) => bytes + (entry.cursor ? Buffer.byteLength(JSON.stringify(entry.cursor)) : 0),
          0,
        ) <= 256,
      );
      assert.ok(
        entries.some(([, entry]) => entry.complete === false && !entry.cursor),
        'the fixture evicted no unfinished cursor',
      );
      assert.equal(result.value.complete, false, 'evicted unfinished cursors became a complete answer');
      if (pass === 3) {
        const cacheFile = path.join(directory, 'cache.json');
        saveDerivedCache(cacheFile, [], entries);
        entries = [...loadDerivedCache(cacheFile).claudeChildReferences];
        worker.stop();
        worker = new ProgressiveWorker(limitedSource);
      }
      found = result.value.references.some((reference) => reference.sessionId === childId);
      if (found) break;
    }
    assert.equal(found, true, 'evicted early cursors kept the later parent from discovery');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a cursorless incomplete parent keeps its child after cache reload and resumes scanning', async () => {
  const directory = tempDir('panel-progressive-codex-cursorless-');
  const childId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, `${JSON.stringify({ type: 'user', cwd: directory })}\n`);
  const file = path.join(directory, 'parent.jsonl');
  const opening = [
    { type: 'session_meta', payload: { id: 'parent', cwd: directory } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } },
    { type: 'turn_context', payload: { turn_id: 'launch' } },
    {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'launch',
          parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
          stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
        },
      },
    },
  ];
  fs.writeFileSync(file, opening.map((record) => JSON.stringify(record) + '\n').join(''));
  for (let index = 0; index < 9; index++)
    fs.appendFileSync(file, `${JSON.stringify({ type: 'ignored', payload: 'x'.repeat(1024 * 1024) })}\n`);
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const request = {
    kind: 'claude-children' as const,
    parents: [{ agent: 'codex' as const, file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs }],
    catalog: [
      { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
    ],
    repositoryRoots: [directory],
  };
  let worker = new ProgressiveWorker(source);
  try {
    const first = await discoveryState(worker, request, 1, new AbortController().signal);
    assert.equal(first?.value.kind, 'claude-children');
    if (!first || first.value.kind !== 'claude-children') return;
    assert.equal(first.value.complete, false);
    assert.deepEqual(
      first.value.references.map((reference) => reference.sessionId),
      [childId],
    );
    const evicted = limitCodexDispatchCursors(first.value.referenceEntries, 0);
    assert.equal(evicted[0][1].cursor, undefined);
    const cacheFile = path.join(directory, 'cache.json');
    saveDerivedCache(cacheFile, [], evicted);
    const restored = [...loadDerivedCache(cacheFile).claudeChildReferences];
    assert.equal(restored.length, 1);
    worker.stop();
    worker = new ProgressiveWorker(source);
    const resumed = await discoveryState(
      worker,
      { ...request, referenceEntries: restored },
      2,
      new AbortController().signal,
    );
    assert.equal(resumed?.value.kind, 'claude-children');
    if (resumed?.value.kind === 'claude-children') {
      assert.deepEqual(
        resumed.value.references.map((reference) => reference.sessionId),
        [childId],
      );
      assert.ok(resumed.value.referenceEntries[0][1].cursor?.offset);
    }
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a classified dispatch beyond the first resumed budget stays visible through reconstruction', async () => {
  const directory = tempDir('panel-progressive-codex-late-dispatch-');
  const childId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, `${JSON.stringify({ type: 'user', cwd: directory })}\n`);
  const file = path.join(directory, 'parent.jsonl');
  const opening = [
    { type: 'session_meta', payload: { id: 'parent', cwd: directory } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } },
    { type: 'turn_context', payload: { turn_id: 'launch' } },
  ];
  fs.writeFileSync(file, opening.map((record) => JSON.stringify(record) + '\n').join(''));
  const filler = `${JSON.stringify({ type: 'ignored', payload: 'x'.repeat(1024 * 1024) })}\n`;
  for (let index = 0; index < 9; index++) fs.appendFileSync(file, filler);
  fs.appendFileSync(
    file,
    `${JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'launch',
          parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
          stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
        },
      },
    })}\n`,
  );
  for (let index = 0; index < 9; index++) fs.appendFileSync(file, filler);
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const request = {
    kind: 'claude-children' as const,
    parents: [{ agent: 'codex' as const, file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs }],
    catalog: [
      { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
    ],
    repositoryRoots: [directory],
  };
  let worker = new ProgressiveWorker(source);
  try {
    let result = await discoveryState(worker, request, 1, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(result.value.references, [], 'the first budget reached the receipt');
    for (let pass = 2; pass <= 50; pass++) {
      result = await discoveryState(
        worker,
        { ...request, referenceEntries: result.value.referenceEntries },
        pass,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'claude-children');
      if (result.value.references.some((reference) => reference.sessionId === childId)) break;
    }
    assert.ok(result?.value.kind === 'claude-children');
    assert.equal(result.value.complete, false, 'the receipt had no unfinished suffix');
    assert.deepEqual(
      result.value.references.map((reference) => reference.sessionId),
      [childId],
    );
    const evicted = limitCodexDispatchCursors(result.value.referenceEntries, 0);
    assert.equal(evicted[0][1].cursor, undefined);
    const cacheFile = path.join(directory, 'cache.json');
    saveDerivedCache(cacheFile, [], evicted);
    const restored = [...loadDerivedCache(cacheFile).claudeChildReferences];
    worker.stop();
    worker = new ProgressiveWorker(source);
    result = await discoveryState(worker, { ...request, referenceEntries: restored }, 6, new AbortController().signal);
    assert.ok(result?.value.kind === 'claude-children');
    for (
      let pass = 0;
      result.value.kind === 'claude-children' &&
      !result.value.references.some((reference) => reference.sessionId === childId) &&
      pass < 40;
      pass++
    ) {
      const next = await discoveryState(
        worker,
        { ...request, referenceEntries: result.value.referenceEntries },
        2,
        new AbortController().signal,
      );
      assert.ok(next?.value.kind === 'claude-children');
      result = next;
    }
    assert.ok(result.value.kind === 'claude-children');
    assert.equal(result.value.complete, false);
    assert.deepEqual(
      result.value.references.map((reference) => reference.sessionId),
      [childId],
    );
    for (let pass = 7; pass <= 110 && !result.value.complete; pass++) {
      result = await discoveryState(
        worker,
        { ...request, referenceEntries: result.value.referenceEntries },
        pass,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'claude-children');
      assert.deepEqual(
        result.value.references.map((reference) => reference.sessionId),
        [childId],
      );
    }
    assert.equal(result.value.complete, true, 'reconstruction did not finish');
    assert.deepEqual(
      result.value.referenceEntries[0][1].references.map((reference) => reference.sessionId),
      [childId],
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a copied-turn retraction removes a held child during cursorless reconstruction', async () => {
  const directory = tempDir('panel-progressive-codex-retraction-');
  const childId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, `${JSON.stringify({ type: 'user', cwd: directory })}\n`);
  const file = path.join(directory, 'parent.jsonl');
  const records = [
    { timestamp: '2026-08-27T12:00:00.000Z', type: 'session_meta', payload: { id: 'parent', cwd: directory } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } },
    { type: 'turn_context', payload: { turn_id: 'launch', current_date: '2026-08-27' } },
    {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'launch',
          parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
          stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
        },
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record) + '\n').join(''));
  const filler = `${JSON.stringify({ type: 'ignored', payload: 'x'.repeat(1024 * 1024) })}\n`;
  for (let index = 0; index < 9; index++) fs.appendFileSync(file, filler);
  fs.appendFileSync(
    file,
    `${JSON.stringify({ type: 'turn_context', payload: { turn_id: 'launch', current_date: '2026-08-26' } })}\n`,
  );
  fs.appendFileSync(file, '{"type":"ignored","payload":"tail"');
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const request = {
    kind: 'claude-children' as const,
    parents: [{ agent: 'codex' as const, file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs }],
    catalog: [
      { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
    ],
    repositoryRoots: [directory],
  };
  let worker = new ProgressiveWorker(source);
  try {
    let result = await discoveryState(worker, request, 1, new AbortController().signal);
    assert.equal(result?.value.kind, 'claude-children');
    assert.deepEqual(
      result.value.references.map((reference) => reference.sessionId),
      [childId],
    );
    const evicted = limitCodexDispatchCursors(result.value.referenceEntries, 0);
    assert.equal(evicted[0][1].cursor, undefined);
    const cacheFile = path.join(directory, 'cache.json');
    saveDerivedCache(cacheFile, [], evicted);
    worker.stop();
    worker = new ProgressiveWorker(source);
    result = await discoveryState(
      worker,
      { ...request, referenceEntries: [...loadDerivedCache(cacheFile).claudeChildReferences] },
      2,
      new AbortController().signal,
    );
    assert.equal(result?.value.kind, 'claude-children');
    assert.deepEqual(
      result.value.references.map((reference) => reference.sessionId),
      [childId],
    );
    assert.ok(result.value.referenceEntries[0][1].cursor!.offset < stat.size, 'copied-turn evidence was already read');
    result = await discoveryState(
      worker,
      { ...request, referenceEntries: result.value.referenceEntries },
      3,
      new AbortController().signal,
    );
    assert.equal(result?.value.kind, 'claude-children');
    for (
      let pass = 0;
      result.value.kind === 'claude-children' && !result.value.referenceEntries[0][1].visitedEof && pass < 40;
      pass++
    ) {
      const next = await discoveryState(
        worker,
        { ...request, referenceEntries: result.value.referenceEntries },
        3,
        new AbortController().signal,
      );
      assert.ok(next?.value.kind === 'claude-children');
      result = next;
    }
    assert.ok(result.value.kind === 'claude-children');
    assert.deepEqual(result.value.references, [], 'the copied receipt returned after its retraction');
    assert.equal(result.value.complete, false);
    assert.equal(result.value.referenceEntries[0][1].visitedEof, true);
    saveDerivedCache(cacheFile, [], result.value.referenceEntries);
    worker.stop();
    worker = new ProgressiveWorker(source);
    result = await discoveryState(
      worker,
      { ...request, referenceEntries: [...loadDerivedCache(cacheFile).claudeChildReferences] },
      4,
      new AbortController().signal,
    );
    assert.equal(result?.value.kind, 'claude-children');
    assert.deepEqual(result.value.references, [], 'stable partial EOF restored the copied receipt');
    fs.appendFileSync(file, '}\n');
    const completedStat = revisionOf(fs.statSync(file, { bigint: true }));
    result = await discoveryState(
      worker,
      {
        ...request,
        parents: [{ ...request.parents[0], size: completedStat.size, mtimeMs: completedStat.mtimeMs }],
        referenceEntries: result.value.referenceEntries,
      },
      5,
      new AbortController().signal,
    );
    assert.equal(result?.value.kind, 'claude-children');
    for (let pass = 0; result.value.kind === 'claude-children' && !result.value.complete && pass < 80; pass++) {
      const next = await discoveryState(
        worker,
        {
          ...request,
          parents: [{ ...request.parents[0], ...revisionOf(fs.statSync(file, { bigint: true })) }],
          referenceEntries: result.value.referenceEntries,
        },
        5,
        new AbortController().signal,
      );
      assert.ok(next?.value.kind === 'claude-children');
      result = next;
    }
    assert.ok(result.value.kind === 'claude-children');
    assert.equal(result.value.complete, true);
    assert.deepEqual(result.value.references, [], 'completion restored the copied receipt');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a large unfinished parent reaches its final receipt under production cursor retention', async ({ signal }) => {
  const directory = tempDir('panel-progressive-codex-retention-');
  const childId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, `${JSON.stringify({ type: 'user', cwd: directory })}\n`);
  const file = path.join(directory, 'large-parent.jsonl');
  fs.writeFileSync(
    file,
    [
      { type: 'session_meta', payload: { id: 'large-parent', cwd: directory } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'launch' } },
      { type: 'turn_context', payload: { turn_id: 'launch' } },
    ]
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  for (let index = 0; index < 24; index++)
    fs.appendFileSync(file, `${JSON.stringify({ type: 'ignored', payload: 'x'.repeat(1024 * 1024) })}\n`);
  fs.appendFileSync(
    file,
    `${JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'launch',
          parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --arc-dispatch' }],
          stdout: `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`,
        },
      },
    })}\n`,
  );
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const parent = { agent: 'codex' as const, file, sessionId: 'large-parent', size: stat.size, mtimeMs: stat.mtimeMs };
  const seed = scanCodexDispatchReferences(file, parent.sessionId, null, 0).cursor;
  const largeEntry: import('./derivedcache').ClaudeChildReferenceCacheEntry = {
    parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
    source: 'codex',
    complete: false,
    visitedEof: false,
    cursor: { ...seed, seenBloom: 'A'.repeat(89_000) },
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    dev: stat.dev,
    ino: stat.ino,
    sessionId: parent.sessionId,
    childTranscript: false,
    references: [],
  };
  const stableFile = path.join(directory, 'stable-template.jsonl');
  const stableText = `${JSON.stringify({ type: 'session_meta', payload: { id: 'stable', cwd: directory } })}\n{"type":"ignored","payload":"x"`;
  fs.writeFileSync(stableFile, stableText);
  const stableParents = Array.from({ length: 840 }, (_unused, index) => {
    const stable = path.join(directory, `stable-${index}.jsonl`);
    fs.writeFileSync(stable, stableText);
    const revision = revisionOf(fs.statSync(stable, { bigint: true }));
    return {
      agent: 'codex' as const,
      file: stable,
      sessionId: `stable-${index}`,
      size: revision.size,
      mtimeMs: revision.mtimeMs,
      dev: revision.dev,
      ino: revision.ino,
    };
  });
  const entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [
    [file, largeEntry],
    ...stableParents.map((item): [string, import('./derivedcache').ClaudeChildReferenceCacheEntry] => [
      item.file,
      {
        ...largeEntry,
        complete: false,
        visitedEof: true,
        cursor: {
          ...scanCodexDispatchReferences(item.file, item.sessionId).cursor,
          parentSessionId: item.sessionId,
          dev: item.dev,
          ino: item.ino,
          seenBloom: 'A'.repeat(80_000),
        },
        mtimeMs: item.mtimeMs,
        size: item.size,
        dev: item.dev,
        ino: item.ino,
        sessionId: item.sessionId,
      },
    ]),
  ];
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const request = {
    kind: 'claude-children' as const,
    parents: [parent, ...stableParents],
    discoveryBytes: 8 * 1024 * 1024,
    catalog: [
      { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
    ],
    repositoryRoots: [directory],
  };
  const workerSource = 'performance.now = () => 0;' + source;
  let worker = new ProgressiveWorker(workerSource);
  let workerExit: Promise<unknown> | undefined;
  try {
    let held = entries;
    let found = false;
    for (let pass = 1; pass <= Math.ceil(stableParents.length / 8) + 100; pass++) {
      const pending = discoveryState(worker, { ...request, referenceEntries: held }, pass, signal);
      if (!workerExit) {
        const thread = (worker as unknown as { worker: import('node:worker_threads').Worker }).worker;
        workerExit = once(thread, 'exit');
      }
      const result = await pending;
      assert.equal(result?.value.kind, 'claude-children');
      if (!result || result.value.kind !== 'claude-children') break;
      held = result.value.referenceEntries;
      const cursor = held.find(([, entry]) => entry.sessionId === parent.sessionId)?.[1].cursor;
      assert.ok(cursor && cursor.offset > 0, 'retention discarded the large parent scan');
      found = result.value.references.some((reference) => reference.sessionId === childId);
      if (pass === 2) {
        const cacheFile = path.join(directory, 'cache.json');
        saveDerivedCache(cacheFile, [], held);
        held = [...loadDerivedCache(cacheFile).claudeChildReferences];
        worker.stop();
        await workerExit;
        workerExit = undefined;
        worker = new ProgressiveWorker(workerSource);
      }
      if (found) break;
    }
    assert.equal(found, true, 'the large parent never reached its final receipt');
  } finally {
    worker.stop();
    await workerExit;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a restart rediscovers PowerShell receipts from old complete and visited-EOF entries without changing the parent', async () => {
  const directory = tempDir('panel-progressive-powershell-upgrade-');
  const file = path.join(directory, 'parent.jsonl');
  const childId = '3f99580e-a054-4ce7-a686-c4e65f32f98a';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(
    file,
    [
      { type: 'session_meta', timestamp: timestamp(0), payload: { id: 'parent', cwd: directory, source: 'cli' } },
      { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: 'launch' } },
      { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: 'launch' } },
      {
        type: 'event_msg',
        timestamp: timestamp(3),
        payload: { type: 'item_completed', item: powershellDispatchExecution },
      },
    ]
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  fs.writeFileSync(child, JSON.stringify({ type: 'user', cwd: directory, message: { content: 'review' } }) + '\n');
  const before = revisionOf(fs.statSync(file, { bigint: true }));
  const cursor = scanCodexDispatchReferences(file, 'parent').cursor;
  const parent = { agent: 'codex' as const, file, sessionId: 'parent', size: before.size, mtimeMs: before.mtimeMs };
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const request = {
    kind: 'claude-children' as const,
    parents: [parent],
    repositoryRoots: [directory],
    catalog: [
      { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
    ],
  };
  for (const complete of [true, false]) {
    const entry = {
      parserVersion: 12,
      source: 'codex' as const,
      complete,
      visitedEof: true,
      cursor: { ...cursor, candidates: [] },
      mtimeMs: before.mtimeMs,
      size: before.size,
      dev: before.dev,
      ino: before.ino,
      sessionId: 'parent',
      childTranscript: false,
      references: [],
    };
    const cacheFile = path.join(directory, 'cache.json');
    // Generation 64 is the newest the legacy cache format was written at.
    fs.writeFileSync(cacheFile, JSON.stringify({ version: 64, titles: [], claudeChildReferences: [{ file, entry }] }));
    const restored = loadDerivedCache(cacheFile).claudeChildReferences;
    for (const referenceEntries of [[[file, entry]], [...restored]] as Array<
      Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]>
    >) {
      const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
      try {
        const found = await discoveryState(worker, { ...request, referenceEntries }, 1, new AbortController().signal);
        assert.equal(found?.value.kind, 'claude-children');
        if (!found || found.value.kind !== 'claude-children') continue;
        assert.deepEqual(
          found.value.references.map((reference) => [reference.sessionId, reference.toolUseIds]),
          [[childId, [powershellDispatchExecution.id]]],
        );
        const reused = await discoveryState(
          worker,
          { ...request, referenceEntries: found.value.referenceEntries },
          2,
          new AbortController().signal,
        );
        assert.equal(reused?.value.kind, 'claude-children');
        if (reused?.value.kind === 'claude-children')
          assert.deepEqual(reused.value.referenceEntries, found.value.referenceEntries);
      } finally {
        worker.stop();
      }
    }
  }
  const after = revisionOf(fs.statSync(file, { bigint: true }));
  assert.deepEqual(
    [after.size, after.mtimeMs, after.dev, after.ino],
    [before.size, before.mtimeMs, before.dev, before.ino],
  );
});

test('Codex dispatch discovery resumes beyond its request byte budget', async () => {
  const directory = tempDir('panel-progressive-codex-dispatch-');
  const id = '3f99580e-a054-4ce7-a686-c4e65f32f98a';
  const file = path.join(directory, 'parent.jsonl');
  const child = path.join(directory, `${id}.jsonl`);
  const records = [
    { type: 'session_meta', timestamp: timestamp(0), payload: { id: 'parent', cwd: directory, source: 'cli' } },
    { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: 'launch' } },
    { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: 'launch', model: 'gpt-6-sol' } },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record) + '\n').join(''));
  const filler = JSON.stringify({ type: 'ignored', payload: 'x'.repeat(1024 * 1024) }) + '\n';
  for (let index = 0; index < 9; index++) fs.appendFileSync(file, filler);
  fs.appendFileSync(
    file,
    JSON.stringify({
      type: 'event_msg',
      timestamp: timestamp(3),
      payload: {
        type: 'item_completed',
        item: {
          ...powershellDispatchExecution,
        },
      },
    }) + '\n',
  );
  fs.writeFileSync(child, JSON.stringify({ type: 'user', cwd: directory, message: { content: 'hello' } }) + '\n');
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const parent = { agent: 'codex' as const, file, sessionId: 'parent', mtimeMs: stat.mtimeMs, size: stat.size };
  const catalog = [
    { agent: 'claude' as const, file: child, sessionId: id, mtimeMs: childStat.mtimeMs, size: childStat.size },
  ];
  // A frozen clock leaves the request byte budget as the only bound on each pass.
  const frozenClock = 'performance.now=()=>0;';
  let worker = new ProgressiveWorker(frozenClock + source);
  try {
    let entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [];
    let completed = false;
    let passes = 0;
    while (!completed && passes < 400) {
      const result = await discoveryState(
        worker,
        {
          kind: 'claude-children',
          parents: [parent],
          catalog,
          repositoryRoots: [directory],
          discoveryBytes: DISCOVERY_BYTES,
          referenceEntries: entries,
        },
        ++passes,
        new AbortController().signal,
      );
      assert.equal(result?.value.kind, 'claude-children');
      if (!result || result.value.kind !== 'claude-children') break;
      entries = result.value.referenceEntries;
      if (passes === 1) {
        const cursor = entries[0]?.[1].cursor;
        assert.ok(cursor && cursor.offset <= DISCOVERY_BYTES);
        worker.stop();
        worker = new ProgressiveWorker(frozenClock + source);
      }
      completed = result.value.complete;
      if (!completed) assert.equal(result.value.references.length, 0);
      else
        assert.deepEqual(
          result.value.references.map((reference) => reference.sessionId),
          [id],
        );
    }
    assert.ok(completed);
    assert.ok(passes > 1);
  } finally {
    worker.stop();
  }
});

test('large partial Codex records keep bounded cursors across parents and a worker restart', async () => {
  const directory = tempDir('panel-progressive-codex-partials-');
  const childId = '5a7b07c1-bfcf-4d96-9eb2-8ef1fb609881';
  const child = path.join(directory, `${childId}.jsonl`);
  fs.writeFileSync(child, `${JSON.stringify({ type: 'user', cwd: directory, message: { content: 'hello' } })}\n`);
  const parents = Array.from({ length: 4 }, (_unused, index) => {
    const file = path.join(directory, `parent-${index}.jsonl`);
    const records = [
      { type: 'session_meta', timestamp: timestamp(0), payload: { id: `parent-${index}`, cwd: directory } },
      { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: `turn-${index}` } },
      { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: `turn-${index}` } },
    ];
    const receipt = `ARC_DISPATCH_SESSION={"agent":"claude","session_id":"${childId}"}`;
    const last = JSON.stringify({
      type: 'event_msg',
      timestamp: timestamp(3),
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: `launch-${index}`,
          parsed_cmd: [{ type: 'unknown', cmd: 'python dispatch.py --runner claude --arc-dispatch' }],
          stdout: receipt + '\n' + 'x'.repeat(3 * 1024 * 1024),
        },
      },
    });
    fs.writeFileSync(file, records.map((record) => JSON.stringify(record) + '\n').join('') + last.slice(0, -1));
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { agent: 'codex' as const, file, sessionId: `parent-${index}`, size: stat.size, mtimeMs: stat.mtimeMs };
  });
  const childStat = revisionOf(fs.statSync(child, { bigint: true }));
  const catalog = [
    { agent: 'claude' as const, file: child, sessionId: childId, size: childStat.size, mtimeMs: childStat.mtimeMs },
  ];
  const request = { kind: 'claude-children' as const, parents, catalog, repositoryRoots: [directory] };
  let entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [];
  let worker = new ProgressiveWorker(source);
  try {
    for (let pass = 0; pass < 4; pass++) {
      const result = await discoveryState(
        worker,
        { ...request, referenceEntries: entries },
        pass + 1,
        new AbortController().signal,
      );
      assert.equal(result?.value.kind, 'claude-children');
      if (!result || result.value.kind !== 'claude-children') break;
      entries = result.value.referenceEntries;
      if (!result.value.continuation) break;
    }
    assert.equal(entries.length, 4);
    assert.ok(entries.every(([, entry]) => entry.cursor?.fragment === '' && entry.cursor.fragmentStart !== null));
    const cacheFile = path.join(directory, 'cache.json');
    saveDerivedCache(cacheFile, [], entries);
    const restored = loadDerivedCache(cacheFile).claudeChildReferences;
    assert.equal(restored.size, 4);
    worker.stop();
    worker = new ProgressiveWorker(source);
    fs.appendFileSync(parents[3].file, '}\n');
    const stat = revisionOf(fs.statSync(parents[3].file, { bigint: true }));
    parents[3] = { ...parents[3], size: stat.size, mtimeMs: stat.mtimeMs };
    let resumed = await discoveryState(
      worker,
      { ...request, parents, referenceEntries: [...restored] },
      1,
      new AbortController().signal,
    );
    for (
      let pass = 0;
      resumed?.value.kind === 'claude-children' &&
      !resumed.value.references.some((reference) => reference.parentSessionId === 'parent-3') &&
      pass < 80;
      pass++
    )
      resumed = await discoveryState(
        worker,
        { ...request, parents, referenceEntries: resumed.value.referenceEntries },
        1,
        new AbortController().signal,
      );
    assert.equal(resumed?.value.kind, 'claude-children');
    if (resumed?.value.kind === 'claude-children') {
      assert.deepEqual(
        resumed.value.references.map((reference) => reference.parentSessionId),
        ['parent-3'],
      );
      assert.ok(resumed.value.referenceEntries.every(([, entry]) => entry.cursor?.fragment === ''));
    }
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Claude child discovery runs in the worker and reuses unchanged transcript reads', async () => {
  const directory = tempDir('panel-progressive-claude-discovery-');
  const parents = Array.from({ length: 6 }, (_unused, parentIndex) => {
    const sessionId = `parent-${parentIndex}`;
    const file = path.join(directory, `${sessionId}.jsonl`);
    const records: object[] = [];
    for (let childIndex = 0; childIndex < 4; childIndex++) {
      const childId = `child-${parentIndex}-${childIndex}`;
      const toolUseId = `launch-${parentIndex}-${childIndex}`;
      records.push(
        {
          type: 'assistant',
          timestamp: timestamp(childIndex * 2),
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: toolUseId, name: 'Agent', input: { description: childId } }],
          },
        },
        {
          type: 'user',
          timestamp: timestamp(childIndex * 2 + 1),
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'done' }] },
          toolUseResult: { agentId: childId, status: 'completed', totalToolUseCount: 1 },
        },
      );
      const childDirectory = path.join(directory, sessionId, 'subagents');
      fs.mkdirSync(childDirectory, { recursive: true });
      fs.writeFileSync(
        path.join(childDirectory, `agent-${childId}.jsonl`),
        `${JSON.stringify({ type: 'user', cwd: 'C:/repo' })}\n`,
      );
    }
    fs.writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { agent: 'claude' as const, file, sessionId, mtimeMs: stat.mtimeMs, size: stat.size };
  });
  const observedSource =
    `const observedFs = require('node:fs');
    const observedOpen = observedFs.openSync; const observedClose = observedFs.closeSync;
    const observedRead = observedFs.readSync; const observedFiles = new Map();
    let observedReads = 0; let observedParentReads = 0; let observedChildReads = 0;
    observedFs.openSync = function (file, ...args) { const fd = observedOpen.call(this,file,...args); observedFiles.set(fd,String(file)); return fd; };
    observedFs.closeSync = function (fd) { observedFiles.delete(fd); return observedClose.call(this,fd); };
    observedFs.readSync = function (fd, ...args) { const count = observedRead.call(this,fd,...args); observedReads++;
      const file = observedFiles.get(fd); if (count > 0 && file) { if (file.includes('subagents')) observedChildReads++; else observedParentReads++; }
      return count; };
    const observedPort = require('node:worker_threads').parentPort;
    const observedPost = observedPort.postMessage;
    observedPort.postMessage = function (message) { if (message.result) Object.assign(message.result,
      { observedReads, observedParentReads, observedChildReads }); return observedPost.call(this,message); };` + source;
  const worker = new ProgressiveWorker(observedSource);
  try {
    const request = { kind: 'claude-children' as const, parents, repositoryRoots: ['C:/repo'] };
    const first = await completeDiscovery(worker, request, 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'claude-children');
    assert.equal(first.value.children.length, 24);
    assert.equal(first.value.references.length, 24);
    const firstReads = (first as typeof first & { observedReads: number }).observedReads;
    assert.equal(firstReads > 0, true, 'discovery never read the parent and child sources');
    const second = await completeDiscovery(worker, request, 2, new AbortController().signal);
    assert.ok(second?.value.kind === 'claude-children');
    assert.equal(
      (second as typeof second & { observedReads: number }).observedReads,
      firstReads,
      'unchanged parent and child revisions repeated transcript reads',
    );

    const restarted = new ProgressiveWorker(observedSource);
    try {
      const restored = await completeDiscovery(
        restarted,
        { ...request, referenceEntries: first.value.referenceEntries },
        1,
        new AbortController().signal,
      );
      assert.ok(restored?.value.kind === 'claude-children');
      assert.equal(restored.value.children.length, 24);
      const observed = restored as typeof restored & {
        observedReads: number;
        observedParentReads: number;
        observedChildReads: number;
      };
      assert.equal(
        observed.observedParentReads,
        0,
        'a fresh worker fully scanned unchanged parent transcripts despite persisted references',
      );
      assert.equal(observed.observedChildReads, 0, 'a fresh worker reread unchanged child heads despite saved heads');
    } finally {
      restarted.stop();
    }

    const appendedParent = parents[1];
    const appendedChildId = 'child-appended';
    const appendedToolId = 'launch-appended';
    fs.appendFileSync(
      appendedParent.file,
      [
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: appendedToolId, name: 'Agent' }] } },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: appendedToolId }] },
          toolUseResult: { agentId: appendedChildId },
        },
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const appendedChild = path.join(directory, appendedParent.sessionId, 'subagents', `agent-${appendedChildId}.jsonl`);
    fs.writeFileSync(appendedChild, `${JSON.stringify({ type: 'user', cwd: 'C:/repo' })}\n`);
    const appendedStat = revisionOf(fs.statSync(appendedParent.file, { bigint: true }));
    parents[1] = { ...appendedParent, mtimeMs: appendedStat.mtimeMs, size: appendedStat.size };
    const changedWorker = new ProgressiveWorker(observedSource);
    let changedEntries: typeof first.value.referenceEntries = [];
    try {
      const changed = await completeDiscovery(
        changedWorker,
        { ...request, parents, referenceEntries: first.value.referenceEntries },
        1,
        new AbortController().signal,
      );
      assert.ok(changed?.value.kind === 'claude-children');
      assert.equal(
        changed.value.children.length,
        25,
        'a parent changed while Arc was closed did not contribute its appended child',
      );
      changedEntries = changed.value.referenceEntries;
    } finally {
      changedWorker.stop();
    }

    fs.unlinkSync(appendedChild);
    const deletedWorker = new ProgressiveWorker(observedSource);
    try {
      const withoutDeleted = await completeDiscovery(
        deletedWorker,
        { ...request, parents, referenceEntries: changedEntries },
        1,
        new AbortController().signal,
      );
      assert.ok(withoutDeleted?.value.kind === 'claude-children');
      assert.equal(
        withoutDeleted.value.children.length,
        24,
        'a deleted child remained in the complete catalog behind its cached parent reference',
      );
    } finally {
      deletedWorker.stop();
    }

    const replacedParent = parents[0];
    const replacement = path.join(directory, 'replacement.jsonl');
    const replacedStat = revisionOf(fs.statSync(replacedParent.file, { bigint: true }));
    const blank = Buffer.alloc(replacedStat.size, 0x20);
    fs.writeFileSync(replacement, blank);
    fs.unlinkSync(replacedParent.file);
    fs.renameSync(replacement, replacedParent.file);
    fs.utimesSync(replacedParent.file, new Date(replacedStat.mtimeMs), new Date(replacedStat.mtimeMs));
    const replacementStat = revisionOf(fs.statSync(replacedParent.file, { bigint: true }));
    parents[0] = { ...replacedParent, mtimeMs: replacementStat.mtimeMs, size: replacementStat.size };
    const identityMatchedEntries: typeof changedEntries = changedEntries.map(([file, entry]) => [
      file,
      entry.sessionId === replacedParent.sessionId
        ? { ...entry, mtimeMs: replacementStat.mtimeMs, size: replacementStat.size }
        : entry,
    ]);
    const replacementWorker = new ProgressiveWorker(observedSource);
    try {
      const replaced = await completeDiscovery(
        replacementWorker,
        { ...request, parents, referenceEntries: identityMatchedEntries },
        1,
        new AbortController().signal,
      );
      assert.ok(replaced?.value.kind === 'claude-children');
      assert.equal(
        replaced.value.children.length,
        20,
        'a replaced parent reused relationships recorded by the file at its old identity',
      );
    } finally {
      replacementWorker.stop();
    }
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Claude dispatch discovery resolves a unique catalog prefix without adding a child transcript', async () => {
  const directory = tempDir('panel-progressive-claude-dispatch-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childId = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const childFile = path.join(directory, `${childId}.jsonl`);
  const records = [
    {
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'dispatch-1', name: 'Bash', input: { command: 'claude --bg review' } }],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(2),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'dispatch-1', content: 'backgrounded Â· 4f4bf298 Â· Review' }],
      },
      toolUseResult: { stdout: 'backgrounded Â· 4f4bf298 Â· Review' },
    },
  ];
  fs.writeFileSync(parentFile, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  fs.writeFileSync(
    childFile,
    [
      { type: 'user', cwd: 'C:/repo', timestamp: timestamp(0), message: { role: 'user', content: 'Review' } },
      {
        type: 'assistant',
        timestamp: timestamp(1),
        message: { role: 'assistant', stop_reason: 'end_turn', content: 'Finished' },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const parentStat = revisionOf(fs.statSync(parentFile, { bigint: true }));
  const childStat = revisionOf(fs.statSync(childFile, { bigint: true }));
  const parent = {
    agent: 'claude' as const,
    file: parentFile,
    sessionId: 'parent',
    mtimeMs: parentStat.mtimeMs,
    size: parentStat.size,
  };
  const child = {
    agent: 'claude' as const,
    file: childFile,
    sessionId: childId,
    mtimeMs: childStat.mtimeMs,
    size: childStat.size,
  };
  const worker = new ProgressiveWorker(source);
  try {
    const result = await completeDiscovery(
      worker,
      {
        kind: 'claude-children',
        parents: [parent],
        catalog: [parent, child],
        repositoryRoots: ['C:/repo'],
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children');
    assert.deepEqual(result.value.children, []);
    assert.deepEqual(result.value.references, [
      {
        kind: 'dispatch',
        agent: 'claude',
        parentSessionId: 'parent',
        sessionId: childId,
        file: childFile,
        toolUseIds: ['dispatch-1'],
        name: 'Review',
        owned: false,
      },
    ]);
    assert.deepEqual(
      result.value.dispatchFacts.map((facts) => [facts.sessionId, facts.spend.found, facts.person]),
      [[childId, true, false]],
    );
    // A person typing into the child reaches the host with the child's other figures.
    fs.appendFileSync(
      childFile,
      JSON.stringify({
        type: 'user',
        cwd: 'C:/repo',
        timestamp: timestamp(3),
        origin: { kind: 'human' },
        message: { role: 'user', content: 'Use the other fixture' },
      }) + '\n',
    );
    const grown = revisionOf(fs.statSync(childFile, { bigint: true }));
    const typed = await completeDiscovery(
      worker,
      {
        kind: 'claude-children',
        parents: [parent],
        catalog: [parent, { ...child, mtimeMs: grown.mtimeMs, size: grown.size }],
        repositoryRoots: ['C:/repo'],
      },
      2,
      new AbortController().signal,
    );
    assert.ok(typed?.value.kind === 'claude-children');
    assert.deepEqual(
      typed.value.dispatchFacts.map((facts) => facts.person),
      [true],
      'a person typing into a dispatched session did not reach its facts',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('an active dispatched transcript reads only its bounded metadata', async () => {
  const directory = tempDir('panel-progressive-active-dispatch-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childId = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const childFile = path.join(directory, `${childId}.jsonl`);
  const parentRecords = [
    {
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'dispatch-1', name: 'Bash', input: { command: 'python review.py --arc-dispatch' } },
        ],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(2),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'dispatch-1',
            content: `ARC_DISPATCH_SESSION=${JSON.stringify({ agent: 'claude', session_id: childId })}`,
          },
        ],
      },
      toolUseResult: { stdout: `ARC_DISPATCH_SESSION=${JSON.stringify({ agent: 'claude', session_id: childId })}` },
    },
  ];
  fs.writeFileSync(parentFile, parentRecords.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const activeAt = new Date(Date.now() - 1000).toISOString();
  const activeRecords: Record<string, unknown>[] = [
    { type: 'user', cwd: 'C:/repo', timestamp: activeAt, message: { role: 'user', content: 'Review' } },
    ...Array.from({ length: 40 }, (_unused, index) => ({
      type: 'assistant',
      timestamp: activeAt,
      message: {
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: `tool-${index}`,
            name: 'Bash',
            input: { command: 'dir', padding: 'x'.repeat(64 * 1024) },
          },
        ],
      },
    })),
  ];
  activeRecords.push(
    {
      type: 'assistant',
      timestamp: activeAt,
      message: {
        role: 'assistant',
        id: 'edit-message',
        model: 'claude',
        stop_reason: 'tool_use',
        usage: { input_tokens: 12, output_tokens: 34 },
        content: [
          {
            type: 'tool_use',
            id: 'edit-file',
            name: 'Edit',
            input: { file_path: 'C:/repo/changed.ts', old_string: 'old', new_string: 'new' },
          },
        ],
      },
    },
    {
      type: 'user',
      timestamp: activeAt,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit-file', content: 'changed' }] },
      toolUseResult: {
        filePath: 'C:/repo/changed.ts',
        originalFile: 'old\n',
        structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }],
      },
    },
    {
      type: 'assistant',
      timestamp: activeAt,
      cwd: 'C:/repo',
      message: {
        role: 'assistant',
        id: 'commit-message',
        model: 'claude',
        stop_reason: 'tool_use',
        content: [
          { type: 'tool_use', id: 'commit-file', name: 'Bash', input: { command: 'git commit -am "Child fix"' } },
        ],
      },
    },
    {
      type: 'user',
      timestamp: activeAt,
      cwd: 'C:/repo',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'commit-file', content: '[topic abc1234] Child fix\n 1 file changed' },
        ],
      },
      toolUseResult: { stdout: '[topic abc1234] Child fix\n 1 file changed', stderr: '' },
    },
  );
  fs.writeFileSync(childFile, activeRecords.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const parentStat = revisionOf(fs.statSync(parentFile, { bigint: true }));
  const childStat = revisionOf(fs.statSync(childFile, { bigint: true }));
  const parent = {
    agent: 'claude' as const,
    file: parentFile,
    sessionId: 'parent',
    mtimeMs: parentStat.mtimeMs,
    size: parentStat.size,
  };
  const child = {
    agent: 'claude' as const,
    file: childFile,
    sessionId: childId,
    mtimeMs: childStat.mtimeMs,
    size: childStat.size,
  };
  const observedSource =
    `const observedFs = require('node:fs'); const observedRead = observedFs.readSync;
    let simulatedNow = ${Date.parse(activeAt) + 1000}; Date.now = () => simulatedNow;
    let activeBytes = 0; let completionBytes = 0; Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 64);
    observedFs.readSync = function (fd, buffer, ...args) { const read = observedRead.call(this, fd, buffer, ...args);
      try { if (observedFs.fstatSync(fd).size === ${childStat.size}) {
        if (String(new Error().stack).includes('coverageStep')) completionBytes += read; else activeBytes += read;
      } } catch {} return read; };
    const observedPort = require('node:worker_threads').parentPort; const observedPost = observedPort.postMessage;
    observedPort.on('message', (message) => {
      if (message.generation > 1) simulatedNow = ${Date.parse(activeAt) + 2 * 60 * 60 * 1000};
    });
    observedPort.postMessage = function (message) { if (message.result) Object.assign(message.result, { activeBytes, completionBytes }); return observedPost.call(this, message); };` +
    source;
  const worker = new ProgressiveWorker(observedSource);
  try {
    const result = await completeDiscovery(
      worker,
      { kind: 'claude-children', parents: [parent], catalog: [parent, child], repositoryRoots: ['C:/repo'] },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children');
    assert.ok(result.value.dispatchFacts[0], JSON.stringify(result.value));
    assert.equal(result.value.dispatchFacts[0]?.spend.found, false);
    assert.ok(
      (result as typeof result & { activeBytes: number }).activeBytes < 400 * 1024,
      'an active dispatched transcript read beyond its metadata window',
    );
    const stopped = await completeDiscovery(
      worker,
      { kind: 'claude-children', parents: [parent], catalog: [parent, child], repositoryRoots: ['C:/repo'] },
      2,
      new AbortController().signal,
    );
    assert.ok(stopped?.value.kind === 'claude-children');
    const spend = stopped.value.dispatchFacts[0]?.spend;
    assert.equal(spend?.found, true, 'a quiet unfinished child kept its empty active spend');
    assert.equal(spend?.unfinished, true);
    assert.equal(spend?.artifacts?.complete, false);
    assert.equal(spend?.models[0]?.usage.output, 34);
    assert.deepEqual(
      spend?.artifacts?.files.map((file) => file.path),
      ['C:/repo/changed.ts'],
    );
    assert.deepEqual(
      spend?.commits?.map((commit) => commit.sha),
      ['abc1234'],
    );
    assert.ok((spend?.endedAt ?? 0) >= (spend?.startedAt ?? Infinity));
    const settledBytes = (stopped as typeof stopped & { activeBytes: number }).activeBytes;
    // The quiet child's spend read carries its person fact, so the file is read whole once.
    assert.ok(
      settledBytes - (result as typeof result & { activeBytes: number }).activeBytes < childStat.size + 512 * 1024,
      'a quiet dispatched transcript was read whole more than once',
    );
    // Background completion of the repeated-record map, which the bounded metadata read requested,
    // reads the file at most once more, outside every request.
    const completionBytes = (stopped as typeof stopped & { completionBytes: number }).completionBytes;
    assert.ok(
      completionBytes <= childStat.size + 64 * 1024,
      `background completion read ${completionBytes} bytes of a ${childStat.size}-byte transcript`,
    );
    const retained = await completeDiscovery(
      worker,
      { kind: 'claude-children', parents: [parent], catalog: [parent, child], repositoryRoots: ['C:/repo'] },
      3,
      new AbortController().signal,
    );
    assert.ok(retained?.value.kind === 'claude-children');
    assert.equal(
      (retained as typeof retained & { activeBytes: number }).activeBytes,
      settledBytes,
      'the stopped child was read again without a file revision change',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A running child scan excludes its launch prompt. A follow-up typed prompt is classified when the quiet child receives a whole-file read.

test('a running dispatched child reads as a person only from its whole file', async () => {
  const directory = tempDir('panel-progressive-person-dispatch-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childId = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const childFile = path.join(directory, `${childId}.jsonl`);
  const receipt = `ARC_DISPATCH_SESSION=${JSON.stringify({ agent: 'claude', session_id: childId })}`;
  fs.writeFileSync(
    parentFile,
    [
      {
        type: 'assistant',
        timestamp: timestamp(1),
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'dispatch-1', name: 'Bash', input: { command: 'python review.py --arc-dispatch' } },
          ],
        },
      },
      {
        type: 'user',
        timestamp: timestamp(2),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'dispatch-1', content: receipt }] },
        toolUseResult: { stdout: receipt },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const activeAt = new Date(Date.now() - 1000).toISOString();
  const append = (record: Record<string, unknown>) => fs.appendFileSync(childFile, JSON.stringify(record) + '\n');
  append({
    type: 'system',
    subtype: 'informational',
    sessionKind: 'bg',
    cwd: 'C:/repo',
    timestamp: activeAt,
    content: 'Starting',
  });
  const parentStat = revisionOf(fs.statSync(parentFile, { bigint: true }));
  const parent = {
    agent: 'claude' as const,
    file: parentFile,
    sessionId: 'parent',
    mtimeMs: parentStat.mtimeMs,
    size: parentStat.size,
  };
  const catalog = () => {
    const stat = revisionOf(fs.statSync(childFile, { bigint: true }));
    return [
      parent,
      { agent: 'claude' as const, file: childFile, sessionId: childId, mtimeMs: stat.mtimeMs, size: stat.size },
    ];
  };
  const clockedSource =
    `let simulatedNow = ${Date.parse(activeAt) + 1000}; Date.now = () => simulatedNow;
    require('node:worker_threads').parentPort.on('message', (message) => {
      if (message.generation > 2) simulatedNow = ${Date.parse(activeAt) + 2 * 60 * 60 * 1000};
    });` + source;
  const worker = new ProgressiveWorker(clockedSource);
  const person = async (generation: number) => {
    const result = await completeDiscovery(
      worker,
      { kind: 'claude-children', parents: [parent], catalog: catalog(), repositoryRoots: ['C:/repo'] },
      generation,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children');
    return result.value.dispatchFacts.map((facts) => facts.person);
  };
  try {
    assert.deepEqual(await person(1), [false]);
    append({
      type: 'user',
      sessionKind: 'bg',
      origin: { kind: 'human' },
      cwd: 'C:/repo',
      timestamp: activeAt,
      message: { role: 'user', content: 'Review the branch' },
    });
    assert.deepEqual(await person(2), [false], 'the launch prompt written after discovery read as a person');
    append({
      type: 'user',
      sessionKind: 'bg',
      origin: { kind: 'human' },
      cwd: 'C:/repo',
      timestamp: activeAt,
      message: { role: 'user', content: 'Use the other fixture' },
    });
    assert.deepEqual(await person(3), [true], 'the whole file of a quiet child was not read for a person');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a completed dispatched transcript beyond its metadata tail keeps its spend and artifacts', async () => {
  const directory = tempDir('panel-progressive-completed-dispatch-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childId = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const childFile = path.join(directory, `${childId}.jsonl`);
  const parentRecords = [
    {
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'dispatch-1', name: 'Bash', input: { command: 'python review.py --arc-dispatch' } },
        ],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(2),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'dispatch-1',
            content: `ARC_DISPATCH_SESSION=${JSON.stringify({ agent: 'claude', session_id: childId })}`,
          },
        ],
      },
      toolUseResult: { stdout: `ARC_DISPATCH_SESSION=${JSON.stringify({ agent: 'claude', session_id: childId })}` },
    },
  ];
  fs.writeFileSync(parentFile, parentRecords.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const completedRecords = [
    { type: 'user', cwd: 'C:/repo', timestamp: timestamp(0), message: { role: 'user', content: 'Review' } },
    {
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        model: 'claude',
        content: [
          {
            type: 'tool_use',
            id: 'edit-1',
            name: 'Edit',
            input: { file_path: 'C:/repo/changed.ts', old_string: 'old', new_string: 'new' },
          },
        ],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(2),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit-1', content: 'changed' }] },
      toolUseResult: {
        filePath: 'C:/repo/changed.ts',
        originalFile: 'old\n',
        structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }],
      },
    },
    {
      type: 'assistant',
      timestamp: timestamp(3),
      message: {
        role: 'assistant',
        model: 'claude',
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 12,
          output_tokens: 34,
        },
        content: 'Finished',
      },
    },
  ];
  const filler = Array.from({ length: 320 }, () => ({
    type: 'assistant',
    timestamp: timestamp(2),
    message: { role: 'assistant', stop_reason: 'tool_use', content: 'x'.repeat(1024) },
  }));
  fs.writeFileSync(
    childFile,
    [...completedRecords.slice(0, 3), ...filler, completedRecords[3]]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  assert.ok(fs.statSync(childFile).size > 256 * 1024, 'fixture did not exceed the metadata tail');
  const parentStat = revisionOf(fs.statSync(parentFile, { bigint: true }));
  const childStat = revisionOf(fs.statSync(childFile, { bigint: true }));
  const parent = {
    agent: 'claude' as const,
    file: parentFile,
    sessionId: 'parent',
    mtimeMs: parentStat.mtimeMs,
    size: parentStat.size,
  };
  const child = {
    agent: 'claude' as const,
    file: childFile,
    sessionId: childId,
    mtimeMs: childStat.mtimeMs,
    size: childStat.size,
  };
  const worker = new ProgressiveWorker(source);
  try {
    const result = await completeDiscovery(
      worker,
      { kind: 'claude-children', parents: [parent], catalog: [parent, child], repositoryRoots: ['C:/repo'] },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children');
    const facts = result.value.dispatchFacts[0];
    assert.ok(facts?.spend.found, JSON.stringify(result.value));
    assert.deepEqual(
      facts?.spend.artifacts?.files.map((file) => file.path),
      ['C:/repo/changed.ts'],
    );
    assert.equal(facts?.spend.models[0]?.usage.output, 34);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Claude child discovery retries interrupted and concurrently changed parents without rescanning quiet parents', async () => {
  const directory = tempDir('panel-progressive-claude-retry-');
  const quietFile = path.join(directory, 'quiet.jsonl');
  const changingFile = path.join(directory, 'changing.jsonl');
  const childId = 'child-after-growth';
  const toolUseId = 'launch-after-growth';
  const childDirectory = path.join(directory, 'changing', 'subagents');
  const childFile = path.join(childDirectory, `agent-${childId}.jsonl`);
  fs.mkdirSync(childDirectory, { recursive: true });
  fs.writeFileSync(quietFile, `${JSON.stringify({ type: 'user', cwd: 'C:/repo' })}\n`);
  fs.writeFileSync(changingFile, `${JSON.stringify({ type: 'user', cwd: 'C:/repo' })}\n`);
  fs.writeFileSync(childFile, `${JSON.stringify({ type: 'user', cwd: 'C:/repo' })}\n`);
  const quietStat = revisionOf(fs.statSync(quietFile, { bigint: true }));
  const changingStat = revisionOf(fs.statSync(changingFile, { bigint: true }));
  const parents = [
    { agent: 'claude' as const, file: quietFile, sessionId: 'quiet', mtimeMs: quietStat.mtimeMs, size: quietStat.size },
    {
      agent: 'claude' as const,
      file: changingFile,
      sessionId: 'changing',
      mtimeMs: changingStat.mtimeMs,
      size: changingStat.size,
    },
  ];
  const request = { kind: 'claude-children' as const, parents, repositoryRoots: ['C:/repo'] };
  const prelude = (fault: 'interrupt' | 'grow') => `const faultFs = require('node:fs');
    const faultOpen = faultFs.openSync; const faultClose = faultFs.closeSync; const faultRead = faultFs.readSync;
    const faultFiles = new Map(); const faultReads = Object.create(null); let faulted = false;
    faultFs.openSync = function (file, ...args) { const fd = faultOpen.call(this,file,...args); faultFiles.set(fd,String(file)); return fd; };
    faultFs.readSync = function (fd, ...args) { const file = faultFiles.get(fd); if (file) faultReads[file] = (faultReads[file] || 0) + 1;
      if (${JSON.stringify(fault)} === 'interrupt' && file === ${JSON.stringify(changingFile)} && !faulted) { faulted = true; throw new Error('interrupted read'); }
      return faultRead.call(this,fd,...args); };
    faultFs.closeSync = function (fd) { const file = faultFiles.get(fd); faultFiles.delete(fd); const result = faultClose.call(this,fd);
      if (${JSON.stringify(fault)} === 'grow' && file === ${JSON.stringify(changingFile)} && !faulted) { faulted = true;
        faultFs.appendFileSync(file, ${JSON.stringify(
          [
            { type: 'assistant', message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Agent' }] } },
            {
              type: 'user',
              message: { content: [{ type: 'tool_result', tool_use_id: toolUseId }] },
              toolUseResult: { agentId: childId },
            },
          ]
            .map((record) => JSON.stringify(record))
            .join('\n') + '\n',
        )}); }
      return result; };
    const faultPort = require('node:worker_threads').parentPort; const faultPost = faultPort.postMessage;
    faultPort.postMessage = function (message) { if (message.result) message.result.faultReads = {...faultReads}; return faultPost.call(this,message); };`;
  try {
    for (const fault of ['interrupt', 'grow'] as const) {
      const initialRecords =
        fault === 'interrupt'
          ? [
              { type: 'user', cwd: 'C:/repo' },
              { type: 'assistant', message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Agent' }] } },
              {
                type: 'user',
                message: { content: [{ type: 'tool_result', tool_use_id: toolUseId }] },
                toolUseResult: { agentId: childId },
              },
            ]
          : [{ type: 'user', cwd: 'C:/repo' }];
      fs.writeFileSync(changingFile, `${initialRecords.map((record) => JSON.stringify(record)).join('\n')}\n`);
      const stat = revisionOf(fs.statSync(changingFile, { bigint: true }));
      parents[1] = { ...parents[1], mtimeMs: stat.mtimeMs, size: stat.size };
      const worker = new ProgressiveWorker(prelude(fault) + source);
      try {
        const first = await worker.run({ ...request, parents }, 1, new AbortController().signal);
        assert.ok(
          first?.value.kind === (fault === 'grow' ? 'claude-children' : 'claude-children-progress'),
          `${fault}: source progress or its fixed cut was lost`,
        );
        const firstReads = (first as typeof first & { faultReads: Record<string, number> }).faultReads;
        const second = await completeDiscovery(
          worker,
          {
            ...request,
            parents: parents.map((parent) => {
              const current = revisionOf(fs.statSync(parent.file, { bigint: true }));
              return { ...parent, mtimeMs: current.mtimeMs, size: current.size };
            }),
          },
          2,
          new AbortController().signal,
        );
        assert.ok(second?.value.kind === 'claude-children');
        const secondReads = (second as typeof second & { faultReads: Record<string, number> }).faultReads;
        assert.equal(
          secondReads[quietFile],
          firstReads[quietFile],
          `${fault}: retry rescanned a quiet parent whose completed result was reusable`,
        );
        assert.equal(
          second.value.children.some((child) => child.sessionId === childId),
          true,
          `a negative result from an ${fault === 'grow' ? 'concurrently changed' : 'interrupted'} parent survived the retry`,
        );
      } finally {
        worker.stop();
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function opening(agent: AgentKind): object[] {
  return agent === 'claude'
    ? [
        {
          type: 'user',
          promptId: 'prompt',
          timestamp: timestamp(0),
          message: { role: 'user', content: [{ type: 'text', text: 'Keep this open' }] },
        },
      ]
    : [
        { type: 'session_meta', timestamp: timestamp(0), payload: { id: 'session', cwd: 'C:/repo', source: 'vscode' } },
        { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: 'prompt' } },
        {
          type: 'response_item',
          timestamp: timestamp(1),
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Keep this open' }] },
        },
      ];
}

for (const agent of ['claude', 'codex'] as const) {
  test(`${agent} history pages carry an open turn range through the worker`, async () => {
    const directory = tempDir(`panel-progressive-${agent}-open-history-`);
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      opening(agent)
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
    const input: ProgressiveInput = {
      session: { file, sessionId: 'session', agent, mtimeMs, size },
      folders: [],
      children: [],
      maxTurns: 40,
      tailBytes: 2048,
    };
    const worker = new ProgressiveWorker(source);
    try {
      const result = await worker.run({ kind: 'page', input, cursor: null }, 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'page');
      assert.equal(result.value.page.kind, 'page');
      if (result.value.page.kind !== 'page') {
        return;
      }
      assert.deepEqual(result.value.page.turns, []);
      assert.equal(result.value.page.cursor, null);
      assert.ok(
        result.value.page.openRange,
        'the worker dropped the range that keeps an open turn outside completed history',
      );
      assert.ok(result.value.page.openRange.start < result.value.page.openRange.end);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

test.each(['claude', 'codex'] as const)('%s history page commits retain accepted source identity', async (agent) => {
  const directory = tempDir('commit-page-source-');
  const file = path.join(directory, 'session.jsonl');
  const command = 'git commit -m "Fix"';
  const stdout = '[topic abc12345] Fix\n 1 file changed, 1 insertion(+)';
  const records: object[] = [
    ...(agent === 'codex' ? opening(agent).slice(0, 1) : []),
    ...detailedTurn(agent, 1, true, command),
  ];
  records.splice(
    records.length - 1,
    0,
    agent === 'claude'
      ? {
          type: 'user',
          timestamp: timestamp(6),
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: stdout }] },
          toolUseResult: { stdout, stderr: '', gitOperation: 'commit' },
        }
      : {
          type: 'response_item',
          timestamp: timestamp(6),
          payload: {
            type: 'function_call_output',
            call_id: 'tool-1',
            output: 'Process exited with code 0\nFinal output:\n' + stdout,
          },
        },
  );
  fs.writeFileSync(file, records.map((row) => JSON.stringify({ ...row, cwd: 'C:/repo' })).join('\n') + '\n');
  const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
  const input: ProgressiveInput = {
    session: { file, sessionId: 'session', agent, mtimeMs, size },
    folders: [],
    children: [],
    maxTurns: 40,
    tailBytes: 2048,
  };
  const worker = new ProgressiveWorker(source);
  try {
    const result = await worker.run({ kind: 'page', input, cursor: null }, 1, new AbortController().signal);
    assert.ok(result?.value.kind === 'page' && result.value.page.kind === 'page');
    const commits = result.value.page.turns.flatMap((turn) => turn.commits);
    assert.equal(commits.length, 1, JSON.stringify(result.value.page));
    assert.equal(commits[0].source?.file, file);
    assert.equal(commits[0].source?.stamp.size, size);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the Claude worker preserves the exact child close time', async () => {
  const directory = tempDir('panel-progressive-claude-close-');
  const file = path.join(directory, 'session.jsonl');
  const records = [
    {
      type: 'user',
      promptId: 'prompt',
      timestamp: timestamp(0),
      message: { role: 'user', content: [{ type: 'text', text: 'Run a child' }] },
    },
    {
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        id: 'launch',
        model: 'claude-opus-5',
        content: [
          {
            type: 'tool_use',
            id: 'agent-call',
            name: 'Agent',
            input: { description: 'Check it', run_in_background: true },
          },
        ],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(2),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'agent-call', content: 'launched' }] },
      toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'child-1', description: 'Check it' },
    },
    {
      type: 'assistant',
      timestamp: timestamp(3),
      message: {
        role: 'assistant',
        id: 'answer',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Waiting' }],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(4),
      origin: { kind: 'task-notification' },
      message: {
        role: 'user',
        content:
          '<task-notification><task-id>child-1</task-id><tool-use-id>agent-call</tool-use-id><status>completed</status></task-notification>',
      },
    },
    {
      type: 'assistant',
      timestamp: timestamp(5),
      message: {
        role: 'assistant',
        id: 'later',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'The child finished' }],
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
  const worker = new ProgressiveWorker(source);
  try {
    const result = await worker.run(
      {
        kind: 'window',
        input: {
          session: { file, sessionId: 'session', agent: 'claude', mtimeMs, size },
          folders: [],
          children: [],
          claudeChildren: [],
          maxTurns: 40,
          tailBytes: 4096,
        },
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'window');
    assert.deepEqual(sessionOutcomeOf(result.value.read)?.closedChildren, [
      { id: 'child-1', closedAt: Date.parse(timestamp(4)) },
    ]);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Metadata retains background commands from the tail even when the turn's first prompt lies before it.

test('a Claude metadata entry carries the background commands the tail read found', async () => {
  const directory = tempDir('panel-progressive-claude-background-');
  const file = path.join(directory, 'session.jsonl');
  const records = [
    {
      type: 'user',
      promptId: 'prompt',
      timestamp: timestamp(0),
      message: { role: 'user', content: [{ type: 'text', text: 'orchestrate the release' }] },
    },
    {
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        role: 'assistant',
        id: 'padding',
        model: 'claude-opus-5',
        content: [{ type: 'text', text: 'x'.repeat(8_000) }],
      },
    },
    {
      type: 'assistant',
      timestamp: timestamp(2),
      message: {
        role: 'assistant',
        id: 'launch',
        model: 'claude-opus-5',
        stop_reason: 'tool_use',
        content: [
          { type: 'tool_use', id: 'cmd1', name: 'Bash', input: { command: 'npm test', run_in_background: true } },
        ],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(3),
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'cmd1', content: 'Command running in background with ID: b349silf3' },
        ],
      },
      toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b349silf3' },
    },
    {
      type: 'assistant',
      timestamp: timestamp(4),
      message: {
        role: 'assistant',
        id: 'answer',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'The suite runs in the background.' }],
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
  const worker = new ProgressiveWorker(source);
  try {
    const session = { file, size, mtimeMs, agent: 'claude' as const, sessionId: 'session' };
    const metadata = await worker.run({ kind: 'metadata', session, tailBytes: 2_048 }, 1, new AbortController().signal);
    assert.ok(metadata?.value.kind === 'metadata');
    const entry = metadata.value.entry;
    assert.equal(entry.outcome, null, 'the tail read holds no typed prompt');
    assert.equal(entry.backgroundCommands?.length, 1, 'the tail read carried the launch forward');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function activity(agent: AgentKind, n: number): object {
  return agent === 'claude'
    ? {
        type: 'assistant',
        timestamp: timestamp(n + 2),
        message: {
          role: 'assistant',
          id: `message-${n}`,
          model: 'claude-opus-5',
          content: [{ type: 'tool_use', id: `tool-${n}`, name: 'Bash', input: { command: `echo ${n}` } }],
        },
      }
    : {
        type: 'response_item',
        timestamp: timestamp(n + 2),
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: `tool-${n}`,
          arguments: JSON.stringify({ cmd: `echo ${n}` }),
        },
      };
}

// Include hidden call ids, full commands, Claude child ids, and symbol-keyed byte ranges on open turns.

function detailedTurn(
  agent: AgentKind,
  n: number,
  closed: boolean,
  command = `echo ${n}\n${'echo more detail than one line holds\n'.repeat(8)}`,
): object[] {
  const answer = {
    type: 'assistant',
    timestamp: timestamp(n * 4 + 2),
    message: {
      role: 'assistant',
      id: `answer-${n}`,
      model: 'claude-opus-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: `answer ${n} ${'x'.repeat(600)}` }],
    },
  };
  const complete = {
    type: 'event_msg',
    timestamp: timestamp(n * 4 + 2),
    payload: { type: 'task_complete', turn_id: `prompt-${n}`, last_agent_message: `answer ${n} ${'x'.repeat(600)}` },
  };
  return agent === 'claude'
    ? [
        {
          type: 'user',
          promptId: `prompt-${n}`,
          timestamp: timestamp(n * 4),
          message: { role: 'user', content: [{ type: 'text', text: `prompt ${n}` }] },
        },
        {
          type: 'assistant',
          timestamp: timestamp(n * 4 + 1),
          message: {
            role: 'assistant',
            id: `message-${n}`,
            model: 'claude-opus-5',
            content: [
              { type: 'tool_use', id: `tool-${n}`, name: 'Bash', input: { command } },
              {
                type: 'tool_use',
                id: `agent-${n}`,
                name: 'Agent',
                input: { description: 'look', subagent_type: 'Explore' },
              },
            ],
          },
        },
        ...(closed ? [answer] : []),
      ]
    : [
        { type: 'event_msg', timestamp: timestamp(n * 4), payload: { type: 'task_started', turn_id: `prompt-${n}` } },
        {
          type: 'response_item',
          timestamp: timestamp(n * 4),
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `prompt ${n}` }] },
        },
        {
          type: 'response_item',
          timestamp: timestamp(n * 4 + 1),
          payload: {
            type: 'function_call',
            name: 'exec_command',
            call_id: `tool-${n}`,
            arguments: JSON.stringify({ cmd: command }),
          },
        },
        ...(closed ? [complete] : []),
      ];
}

// Read non-enumerable fields explicitly because deep equality omits them.

function hiddenFieldsOf(turns: readonly Turn[]): unknown[] {
  return turns.map((turn) => ({
    steps: turn.steps.map((step) => [step.id ?? null, step.fullDetail ?? null]),
    agents: turn.agents.map((agent) => agent.toolUseId ?? null),
  }));
}

// Check hidden field descriptors as well as values so resumed turns retain their write constraints.

function hiddenDescriptorsOf(turns: readonly Turn[]): unknown[] {
  return turns.map((turn) => ({
    steps: turn.steps.map((step) =>
      ['id', 'fullDetail'].map((key) => Object.getOwnPropertyDescriptor(step, key) ?? null),
    ),
    agents: turn.agents.map((agent) => Object.getOwnPropertyDescriptor(agent, 'toolUseId') ?? null),
  }));
}

test('Claude relationship changes invalidate the current window and refresh retained child rows', async () => {
  const directory = tempDir('panel-progressive-claude-child-');
  const parent = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  const child = path.join(childDirectory, 'agent-child.jsonl');
  fs.mkdirSync(childDirectory, { recursive: true });
  fs.writeFileSync(
    parent,
    [
      {
        type: 'user',
        promptId: 'prompt',
        timestamp: timestamp(0),
        cwd: 'C:/repo',
        message: { role: 'user', content: [{ type: 'text', text: 'Delegate the check' }] },
      },
      {
        type: 'assistant',
        timestamp: timestamp(1),
        message: {
          role: 'assistant',
          model: 'claude-opus-5',
          content: [{ type: 'tool_use', id: 'launch-child', name: 'Agent', input: { description: 'Review child' } }],
        },
      },
      {
        type: 'user',
        timestamp: timestamp(2),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'launch-child', content: 'done' }] },
        toolUseResult: { agentId: 'child', status: 'completed', totalToolUseCount: 2 },
      },
      {
        type: 'assistant',
        timestamp: timestamp(3),
        message: {
          role: 'assistant',
          id: 'answer',
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Reviewed.' }],
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  fs.writeFileSync(
    child,
    JSON.stringify({
      type: 'assistant',
      isSidechain: true,
      timestamp: timestamp(2),
      cwd: 'C:/repo',
      message: {
        role: 'assistant',
        id: 'child-answer',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Child complete.' }],
        usage: { input_tokens: 20, output_tokens: 5 },
      },
    }) + '\n',
  );
  const worker = new ProgressiveWorker(source);
  try {
    const parentStat = revisionOf(fs.statSync(parent, { bigint: true }));
    const childStat = revisionOf(fs.statSync(child, { bigint: true }));
    const session = {
      agent: 'claude' as const,
      file: parent,
      sessionId: 'parent',
      mtimeMs: parentStat.mtimeMs,
      size: parentStat.size,
    };
    const base = { session, folders: ['C:/repo'], children: [], maxTurns: 40, tailBytes: 4096 };
    const unavailable = await worker.run({ kind: 'window', input: base }, 1, new AbortController().signal);
    assert.ok(unavailable?.value.kind === 'window');
    assert.equal(unavailable.value.read.turns[0].agents[0].childSessionId, undefined);
    const claudeChildren = [
      {
        agent: 'claude' as const,
        file: child,
        sessionId: 'child',
        parentSessionId: 'parent',
        toolUseIds: ['launch-child'],
        mtimeMs: childStat.mtimeMs,
        size: childStat.size,
        cwd: 'C:/repo',
        agentRun: true as const,
        childTranscript: true as const,
      },
    ];
    const availableInput = { ...base, claudeChildren };
    const available = await worker.run(
      { kind: 'window', input: availableInput, checkpoint: unavailable.value.checkpoint },
      2,
      new AbortController().signal,
    );
    assert.ok(available?.value.kind === 'window');
    assert.notEqual(
      available.value.agentKey,
      unavailable.value.agentKey,
      'verified child availability did not invalidate the unchanged parent window',
    );
    assert.equal(available.value.read.turns[0].agents[0].childSessionId, 'child');

    const retained = await worker.run(
      {
        kind: 'retained',
        input: availableInput,
        pages: [{ turns: unavailable.value.read.turns, compactions: [], bytes: 1 }],
      },
      3,
      new AbortController().signal,
    );
    assert.ok(retained?.value.kind === 'retained');
    assert.equal(
      retained.value.pages[0].turns[0].agents[0].childSessionId,
      'child',
      'an older parent row kept its unavailable child target after discovery changed',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  { trimmed: false, knownChild: false },
  { trimmed: true, knownChild: false },
  { trimmed: false, knownChild: true },
  { trimmed: true, knownChild: true },
])(
  'Codex row runtime survives worker replies with $trimmed trimmed launch and $knownChild known child',
  async ({ trimmed, knownChild }) => {
    const directory = tempDir('codex-row-runtime-');
    const file = path.join(directory, 'parent.jsonl');
    const record = (type: string, at: number, payload: object) =>
      JSON.stringify({ type, timestamp: timestamp(at), payload });
    fs.writeFileSync(
      file,
      [
        record('session_meta', 0, { id: 'parent', cwd: 'C:/repo', source: 'vscode' }),
        record('event_msg', 1, { type: 'task_started', turn_id: 'turn' }),
        record('event_msg', 2, { type: 'user_message', message: 'delegate' }),
        record('response_item', 4, {
          type: 'function_call',
          name: 'spawn_agent',
          call_id: 'spawn',
          arguments: JSON.stringify({ task_name: 'worker', message: 'review' }),
        }),
        record('event_msg', 5, {
          type: 'sub_agent_activity',
          event_id: 'spawn',
          agent_thread_id: 'child',
          agent_path: '/root/worker',
          kind: 'running',
        }),
        ...Array.from({ length: trimmed ? 61 : 0 }, (_, index) =>
          record('response_item', 6, {
            type: 'function_call',
            name: 'exec_command',
            call_id: `command-${index}`,
            arguments: '{}',
          }),
        ),
        record('event_msg', 8, { type: 'task_complete', turn_id: 'turn', last_agent_message: 'delegated' }),
      ].join('\n') + '\n',
    );
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    const childFile = path.join(directory, 'child.jsonl');
    fs.writeFileSync(childFile, record('event_msg', 5, { type: 'task_started', turn_id: 'child-turn' }) + '\n');
    const input = {
      session: { agent: 'codex' as const, file, sessionId: 'parent', size: stat.size, mtimeMs: stat.mtimeMs },
      folders: ['C:/repo'],
      children: knownChild
        ? [
            {
              file: childFile,
              threadId: 'child',
              parentThreadId: 'parent',
              agentPath: '/root/worker',
              openedAt: Date.parse(timestamp(5)),
              startedAt: Date.parse(timestamp(3)),
              threadSource: 'subagent',
              backgroundReview: false,
            },
          ]
        : [],
      maxTurns: 40,
      tailBytes: stat.size,
    };
    const worker = new ProgressiveWorker(source);
    const now = Date.parse(timestamp(180));
    const check = (turn: Turn) => {
      assert.equal(turn.agents[0].toolUseId, 'spawn');
      assert.equal(
        turn.steps.some((step) => step.id !== undefined),
        true,
      );
      assert.equal(
        turn.steps.some((step) => step.name === 'spawn_agent'),
        !trimmed,
      );
      const row = toCard(turn, true, now, [], null, false, new Set(['child'])).agents[0];
      assert.equal(row.state, 'running');
      assert.equal(
        row.since,
        Date.parse(timestamp(knownChild ? 3 : 4)),
        'the running Subagents row lost elapsed runtime',
      );
      assert.equal(
        row.figures.some((figure) => figure.metric === 'duration'),
        false,
      );
      assert.equal(toCard(turn, true, now).agents[0].since, null, 'a missing ending counted up without live evidence');
      const launch = logOf(turn).rows.find((step) => step.sourceId === 'spawn');
      if (!trimmed) assert.equal(launch?.figure, '');
    };
    try {
      const window = await worker.run({ kind: 'window', input }, 1, new AbortController().signal);
      assert.ok(window?.value.kind === 'window');
      check(window.value.read.turns[0]);
      const page = await worker.run({ kind: 'page', input, cursor: null }, 2, new AbortController().signal);
      assert.ok(page?.value.kind === 'page' && page.value.page.kind === 'page');
      check(page.value.page.turns[0]);
      const retained = await worker.run(
        {
          kind: 'retained',
          input,
          pages: [{ turns: [...page.value.page.turns], compactions: [], bytes: 0 }],
        },
        3,
        new AbortController().signal,
      );
      assert.ok(retained?.value.kind === 'retained');
      check(retained.value.pages[0].turns[0]);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

// Child rollout appends change the worker cost key without changing the parent structural key.

test('a Codex child append moves the worker cost key and leaves the parent window current', async () => {
  const directory = tempDir('panel-progressive-codex-child-');
  const parent = path.join(directory, 'parent.jsonl');
  const child = path.join(directory, 'child.jsonl');
  const event = (at: number, payload: object) =>
    JSON.stringify({ type: 'event_msg', timestamp: timestamp(at), payload });
  fs.writeFileSync(
    parent,
    [
      JSON.stringify({
        type: 'session_meta',
        timestamp: timestamp(0),
        payload: { id: 'parent', cwd: 'C:/repo', source: 'vscode' },
      }),
      event(1, { type: 'task_started', turn_id: 'turn' }),
      event(2, { type: 'user_message', message: 'delegate the review' }),
      event(8, { type: 'task_complete', turn_id: 'turn', last_agent_message: 'delegated' }),
    ].join('\n') + '\n',
  );
  fs.writeFileSync(child, event(4, { type: 'task_started', turn_id: 'child-turn' }) + '\n');
  const worker = new ProgressiveWorker(source);
  try {
    const stat = revisionOf(fs.statSync(parent, { bigint: true }));
    const session = {
      agent: 'codex' as const,
      file: parent,
      sessionId: 'parent',
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
    const children = [
      {
        file: child,
        threadId: 'child',
        parentThreadId: 'parent',
        agentPath: '/root/review',
        openedAt: Date.parse(timestamp(4)),
        startedAt: Date.parse(timestamp(3)),
        threadSource: 'guardian_review',
        backgroundReview: false,
      },
    ];
    const input = { session, folders: ['C:/repo'], children, maxTurns: 40, tailBytes: 4096 };
    const running = await worker.run({ kind: 'window', input }, 1, new AbortController().signal);
    assert.ok(running?.value.kind === 'window');
    assert.deepEqual(
      running.value.read.turns[0].agents.map((agent) => [agent.id, agent.status]),
      [['child', 'running']],
    );
    assert.deepEqual(
      running.value.structuralAgentIds,
      ['child'],
      'the window result names no structural row, so a refresh cannot tell one from a parent-recorded row',
    );
    const card = (turn: Turn, live: boolean) =>
      toCard(turn, true, Date.parse(timestamp(180)), [], null, false, new Set(live ? ['child'] : [])).agents[0];
    assert.equal(card(running.value.read.turns[0], true).since, Date.parse(timestamp(3)));
    assert.equal(card(running.value.read.turns[0], false).since, null);

    // The child writes while it runs. Its row is still open, so the recorded half of the key
    // names no revision for it and only the child revisions can move the key.
    fs.appendFileSync(child, event(5, { type: 'user_message', message: 'reviewing' }) + '\n');
    const appended = await worker.run({ kind: 'window', input }, 2, new AbortController().signal);
    assert.ok(appended?.value.kind === 'window');
    assert.equal(
      appended.value.structuralKey,
      running.value.structuralKey,
      'a child append invalidated the parent window, so the selected card shows the loading row',
    );
    assert.notEqual(
      appended.value.agentKey,
      running.value.agentKey,
      'the worker cost key drops the child revisions the host key carries, so the two never agree',
    );

    // The refresh reapplies the child's own lifecycle to turns the host holds. Those turns
    // crossed the worker boundary, so the refresh needs the structural rows named.
    fs.appendFileSync(
      child,
      event(6, { type: 'task_complete', turn_id: 'child-turn', last_agent_message: 'reviewed' }) + '\n',
    );
    const page = { turns: appended.value.read.turns, compactions: [], bytes: 0 };
    const finished = await worker.run(
      { kind: 'retained', input, pages: [page], structuralAgentIds: appended.value.structuralAgentIds },
      3,
      new AbortController().signal,
    );
    assert.ok(finished?.value.kind === 'retained');
    assert.equal(finished.value.pages[0].turns[0].agents[0].status, 'completed');
    assert.equal(card(finished.value.pages[0].turns[0], false).since, null);
    assert.equal(
      card(finished.value.pages[0].turns[0], false).figures.find((figure) => figure.metric === 'duration')
        ?.compactLabel,
      '3s',
    );

    fs.appendFileSync(child, event(20, { type: 'task_started', turn_id: 'resumed-turn' }) + '\n');
    const resumed = await worker.run(
      {
        kind: 'retained',
        input,
        pages: [{ ...page, turns: finished.value.pages[0].turns }],
        structuralAgentIds: appended.value.structuralAgentIds,
      },
      4,
      new AbortController().signal,
    );
    assert.ok(resumed?.value.kind === 'retained');
    assert.equal(
      resumed.value.pages[0].turns[0].agents[0].status,
      'running',
      'the card calls a resumed child finished, because the refresh read its row as parent-recorded',
    );
    assert.equal(card(resumed.value.pages[0].turns[0], true).since, Date.parse(timestamp(3)));
    assert.equal(
      card(resumed.value.pages[0].turns[0], true).figures.some((figure) => figure.metric === 'duration'),
      false,
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('grandchild-only changes refresh warm Codex root costs and retained pages', async () => {
  const directory = tempDir('panel-progressive-nested-codex-');
  const files = ['root', 'child', 'grandchild'].map((id) => path.join(directory, `${id}.jsonl`));
  const record = (type: string, at: number, payload: object) =>
    JSON.stringify({ type, timestamp: timestamp(at), payload });
  const task = (id: string, second: number, input: number) => [
    record('event_msg', second, {
      type: 'task_started',
      turn_id: id,
      started_at: Date.parse(timestamp(second)) / 1000,
    }),
    record('turn_context', second + 1, { turn_id: id, model: 'gpt-5.6-sol', effort: 'high' }),
    record('event_msg', second + 1, { type: 'user_message', message: 'review' }),
    record('event_msg', second + 2, {
      type: 'token_count',
      info: { last_token_usage: { input_tokens: input, output_tokens: 0 }, model_context_window: 258400 },
    }),
    record('event_msg', second + 5, { type: 'task_complete', turn_id: id, last_agent_message: 'done' }),
  ];
  const write = (id: string, parent: string | null, second: number, input: number, launch?: string) => {
    const records = [
      record('session_meta', second, {
        id,
        session_id: 'root',
        cwd: 'C:/repo',
        model_provider: 'openai',
        ...(parent
          ? { source: { subagent: { thread_spawn: { parent_thread_id: parent, agent_path: `/root/${id}` } } } }
          : { source: 'vscode' }),
      }),
      ...task(`${id}-turn`, second + 1, input),
    ];
    if (launch)
      records.splice(
        4,
        0,
        record('response_item', second + 3, {
          type: 'function_call',
          name: 'spawn_agent',
          call_id: `spawn-${launch}`,
          arguments: JSON.stringify({ task_name: launch }),
        }),
        record('response_item', second + 4, {
          type: 'function_call_output',
          call_id: `spawn-${launch}`,
          output: JSON.stringify({ task_name: `/root/${launch}` }),
        }),
      );
    return records.join('\n') + '\n';
  };
  fs.writeFileSync(files[0], write('root', null, 0, 100, 'child'));
  fs.writeFileSync(files[1], write('child', 'root', 3, 200, 'grandchild'));
  const children: CodexSubagentFile[] = [
    {
      file: files[1],
      threadId: 'child',
      parentThreadId: 'root',
      agentPath: '/root/child',
      openedAt: Date.parse(timestamp(3)),
      startedAt: Date.parse(timestamp(3)),
      threadSource: 'subagent',
      backgroundReview: false,
    },
  ];
  const worker = new ProgressiveWorker(source);
  try {
    const stat = revisionOf(fs.statSync(files[0], { bigint: true }));
    const session = {
      agent: 'codex' as const,
      file: files[0],
      sessionId: 'root',
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
    const input = {
      session,
      folders: ['C:/repo'],
      children,
      maxTurns: 40,
      tailBytes: 4096,
      spendNow: Date.now() + 6_000,
    };
    const run = async (generation: number, checkpoint?: ProgressiveCheckpoint) => {
      const result = await worker.run(
        { kind: 'window', input: { ...input, children: [...children] }, checkpoint },
        generation,
        new AbortController().signal,
      );
      assert.ok(result?.value.kind === 'window');
      return result.value;
    };
    const missing = await run(1);
    assert.equal(turnCost(missing.read.turns[0]).partial, true);
    fs.writeFileSync(files[2], write('grandchild', 'child', 6, 400));
    children.push({
      file: files[2],
      threadId: 'grandchild',
      parentThreadId: 'child',
      agentPath: '/root/grandchild',
      openedAt: Date.parse(timestamp(6)),
      startedAt: Date.parse(timestamp(6)),
      threadSource: 'subagent',
      backgroundReview: false,
    });
    const appeared = await run(2, missing.checkpoint);
    assert.equal(appeared.readBytes, 0);
    assert.ok(Math.abs(turnCost(appeared.read.turns[0]).dollars! - 0.0028) < 1e-12);
    assert.equal(turnCost(appeared.read.turns[0]).partial, false);
    assert.notEqual(appeared.agentKey, missing.agentKey);
    assert.equal(appeared.structuralKey, missing.structuralKey);
    const index = codexSpendIndex(children);
    const version = codexAgentSpendVersion(files[1], index);
    const expectedKey = agentSpendDependencyKey(
      appeared.read.turns,
      () => files[1],
      (file) => codexAgentSpendVersion(file, index, undefined, undefined, files[0]),
      appeared.structuralKey,
      [files[1]],
      input.spendNow,
    );
    assert.equal(appeared.agentKey, expectedKey);
    assert.ok(version.includes('grandchild'));
    const savedGrandchild = fs.readFileSync(files[2]);
    fs.appendFileSync(files[2], ' '.repeat(10_000_000) + '\n');
    assert.ok(openSpendBand(codexAgentSpendVersion(files[1], index), Date.now())?.startsWith('20000:'));
    fs.writeFileSync(files[2], savedGrandchild);
    fs.appendFileSync(files[2], task('resumed-grandchild', 20, 800).join('\n') + '\n');
    const appended = await run(3, appeared.checkpoint);
    assert.equal(appended.readBytes, 0);
    assert.notEqual(appended.agentKey, appeared.agentKey);
    assert.ok(Math.abs(turnCost(appended.read.turns[0]).dollars! - 0.006) < 1e-12);
    const retained = await worker.run(
      {
        kind: 'retained',
        input: { ...input, children: [...children] },
        pages: [{ turns: appeared.read.turns, compactions: [], bytes: 0 }],
        structuralAgentIds: appeared.structuralAgentIds,
      },
      4,
      new AbortController().signal,
    );
    assert.ok(retained?.value.kind === 'retained');
    assert.equal(turnCost(retained.value.pages[0].turns[0]).dollars, turnCost(appended.read.turns[0]).dollars);
    fs.appendFileSync(files[2], task('open-grandchild', 40, 200).slice(0, -1).join('\n') + '\n');
    fs.utimesSync(files[1], 100, 100);
    fs.utimesSync(files[2], 100, 100);
    input.spendNow = 100_000;
    const open = await run(5, appended.checkpoint);
    assert.equal(open.read.turns[0].agents[0].status, 'completed');
    assert.ok(open.read.turns[0].agents[0].artifacts);
    assert.equal(turnCost(open.read.turns[0]).partial, true);
    const openCost = turnCost(open.read.turns[0]).dollars;
    fs.appendFileSync(
      files[2],
      record('event_msg', 45, { type: 'task_complete', turn_id: 'open-grandchild', last_agent_message: 'done' }) + '\n',
    );
    fs.utimesSync(files[2], 100.1, 100.1);
    input.spendNow = 100_100;
    const held = await run(6, open.checkpoint);
    assert.equal(held.agentKey, open.agentKey);
    assert.equal(turnCost(held.read.turns[0]).partial, true);
    input.spendNow = 105_101;
    const quiet = await run(7, held.checkpoint);
    assert.notEqual(quiet.agentKey, held.agentKey);
    assert.equal(turnCost(quiet.read.turns[0]).partial, false);
    assert.equal(turnCost(quiet.read.turns[0]).dollars, openCost);
    assert.ok(quiet.read.turns[0].agents[0].artifacts);
    let retainedPages: import('./historypages').HistoryPage[] = [
      { turns: quiet.read.turns, compactions: [], bytes: 0 },
    ];
    for (const [offset, event] of [
      ['start', record('event_msg', 50, { type: 'task_started', turn_id: 'direct-resume' })],
      ['older', record('event_msg', 51, { type: 'task_complete', turn_id: 'child-turn' })],
      ['complete', record('event_msg', 55, { type: 'task_complete', turn_id: 'direct-resume' })],
    ]) {
      fs.appendFileSync(files[1], event + '\n');
      fs.utimesSync(files[1], 100, 100);
      input.spendNow += 6_000;
      const refreshed = await worker.run(
        {
          kind: 'retained',
          input,
          pages: structuredClone(retainedPages),
          structuralAgentIds: quiet.structuralAgentIds,
        },
        8,
        new AbortController().signal,
      );
      assert.ok(refreshed?.value.kind === 'retained');
      retainedPages = refreshed.value.pages;
      const fresh = await run(8);
      const facts = (turn: (typeof quiet.read.turns)[number]) => ({
        cost: turnCost(turn),
        rows: turn.agents.map((agent) => [
          agent.id,
          agent.status,
          agent.durationMs,
          agent.spendPartial,
          agent.childSessionId,
        ]),
      });
      assert.deepEqual(facts(retainedPages[0].turns[0]), facts(fresh.read.turns[0]), offset);
      assert.equal(turnCost(retainedPages[0].turns[0]).partial, offset !== 'complete', offset);
      assert.equal(turnCost(retainedPages[0].turns[0]).dollars, openCost, offset);
    }
    fs.unlinkSync(files[2]);
    const disappeared = await run(8, quiet.checkpoint);
    assert.equal(disappeared.readBytes, 0);
    assert.notEqual(disappeared.agentKey, appended.agentKey);
    assert.equal(turnCost(disappeared.read.turns[0]).partial, true);
    assert.ok(Math.abs(turnCost(disappeared.read.turns[0]).dollars! - 0.0012) < 1e-12);
    fs.writeFileSync(files[2], write('grandchild', 'child', 6, 400));
    fs.utimesSync(files[2], 100, 100);
    fs.unlinkSync(files[1]);
    const missingDirect = await run(9, disappeared.checkpoint);
    assert.equal(turnCost(missingDirect.read.turns[0]).partial, true);
    assert.ok(Math.abs(turnCost(missingDirect.read.turns[0]).dollars! - 0.002) < 1e-12);
    const childRecords = write('child', 'root', 3, 200, 'grandchild')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
    delete childRecords[0].payload.source;
    childRecords[0].payload.thread_source = 'subagent';
    fs.writeFileSync(files[1], childRecords.map((record) => JSON.stringify(record)).join('\n') + '\n');
    fs.utimesSync(files[1], 100, 100);
    children[0].parentThreadId = null;
    const rootRecords = write('root', null, 0, 100, 'child')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
    rootRecords.find((record) => record.payload.type === 'function_call_output').payload.output = JSON.stringify({
      agent_id: 'child',
      nickname: 'child',
    });
    fs.writeFileSync(files[0], rootRecords.map((record) => JSON.stringify(record)).join('\n') + '\n');
    const changedRoot = revisionOf(fs.statSync(files[0], { bigint: true }));
    session.size = changedRoot.size;
    session.mtimeMs = changedRoot.mtimeMs;
    const explicit = await run(10);
    assert.equal(explicit.read.turns[0].agents[0].childSessionId, 'child');
    assert.equal(turnCost(explicit.read.turns[0]).partial, true);
    assert.ok(Math.abs(turnCost(explicit.read.turns[0]).dollars! - 0.0028) < 1e-12);
  } finally {
    worker.stop();
  }
});

test('Claude child spend uses the paired transcript when navigation scope rejects it', async () => {
  const directory = tempDir('panel-progressive-claude-spend-');
  const parent = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  const child = path.join(childDirectory, 'agent-child.jsonl');
  fs.mkdirSync(childDirectory, { recursive: true });
  fs.writeFileSync(
    parent,
    [
      {
        type: 'user',
        promptId: 'prompt',
        timestamp: timestamp(0),
        cwd: 'C:/repo',
        message: { role: 'user', content: [{ type: 'text', text: 'Delegate the check' }] },
      },
      {
        type: 'assistant',
        timestamp: timestamp(1),
        message: {
          role: 'assistant',
          model: 'claude-opus-5',
          content: [{ type: 'tool_use', id: 'launch-child', name: 'Agent', input: { description: 'Review child' } }],
        },
      },
      {
        type: 'user',
        timestamp: timestamp(2),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'launch-child', content: 'done' }] },
        toolUseResult: { agentId: 'child', status: 'completed', totalToolUseCount: 2 },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  fs.writeFileSync(
    child,
    JSON.stringify({
      type: 'assistant',
      isSidechain: true,
      timestamp: timestamp(2),
      cwd: 'D:/outside',
      message: {
        role: 'assistant',
        id: 'child-answer',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Child complete.' }],
        usage: { input_tokens: 20, output_tokens: 5 },
      },
    }) + '\n',
  );
  const worker = new ProgressiveWorker(source);
  try {
    const parentStat = revisionOf(fs.statSync(parent, { bigint: true }));
    const input = {
      session: {
        agent: 'claude' as const,
        file: parent,
        sessionId: 'parent',
        mtimeMs: parentStat.mtimeMs,
        size: parentStat.size,
      },
      folders: ['C:/repo'],
      children: [],
      claudeChildren: [],
      maxTurns: 40,
      tailBytes: 4096,
      claudeChildReferences: [
        {
          parentSessionId: 'parent',
          sessionId: 'child',
          file: child,
          toolUseIds: ['launch-child'],
        },
      ],
    } as ProgressiveInput & {
      claudeChildReferences: Array<{
        parentSessionId: string;
        sessionId: string;
        file: string;
        toolUseIds: string[];
      }>;
    };
    const result = await worker.run({ kind: 'window', input }, 1, new AbortController().signal);
    assert.ok(result?.value.kind === 'window');
    const agent = result.value.read.turns[0].agents[0];
    assert.equal(agent.spendFound, true, 'repository scope incorrectly removed verified child spend');
    assert.equal(agent.childSessionId, undefined, 'an out-of-scope child became a navigation target');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A background child that no discovery pass has listed yet. Claude Code writes its meta file
// beside the child transcript when the child starts, and the meta names the launch call. With
// `nested`, the child launches a haiku grandchild that reads more than the child itself, and its
// meta file sits in the same folder with `parentAgentId`. `view: 'child'` reads the child
// transcript as its own session. With `running`, the parent has no completion notice yet.
async function undiscoveredBackgroundChild(
  metaToolUseId: string,
  {
    nested = false,
    view = 'parent',
    running = false,
  }: { nested?: boolean; view?: 'parent' | 'child'; running?: boolean } = {},
) {
  const directory = tempDir('panel-progressive-claude-meta-child-');
  const parent = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  fs.mkdirSync(childDirectory, { recursive: true });
  const grandchildNotice =
    '<task-notification><task-id>grandchild</task-id><tool-use-id>launch-grandchild</tool-use-id>' +
    '<status>completed</status><subagent_tokens>504000</subagent_tokens>' +
    '<tool_uses>3</tool_uses><duration_ms>35000</duration_ms></task-notification>';
  const grandchildLaunch = [
    {
      type: 'assistant',
      isSidechain: true,
      timestamp: timestamp(3),
      cwd: 'C:/repo',
      message: {
        role: 'assistant',
        id: 'child-launch',
        model: 'claude-opus-5-5',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: 'launch-grandchild',
            name: 'Agent',
            input: { description: 'Search the tests', model: 'haiku', run_in_background: true },
          },
        ],
        usage: { input_tokens: 1_000, output_tokens: 100 },
      },
    },
    {
      type: 'user',
      isSidechain: true,
      timestamp: timestamp(4),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'launch-grandchild',
            content: 'Async agent launched successfully.\nagentId: grandchild',
          },
        ],
      },
      toolUseResult: {
        isAsync: true,
        status: 'async_launched',
        agentId: 'grandchild',
        description: 'Search the tests',
      },
    },
    { type: 'queue-operation', operation: 'enqueue', timestamp: timestamp(41), content: grandchildNotice },
    {
      type: 'user',
      isSidechain: true,
      timestamp: timestamp(42),
      origin: { kind: 'task-notification' },
      message: { role: 'user', content: grandchildNotice },
    },
  ];
  const completionNotice = [
    {
      type: 'queue-operation',
      operation: 'enqueue',
      timestamp: timestamp(60),
      content:
        '<task-notification><task-id>child</task-id><tool-use-id>launch-child</tool-use-id>' +
        '<status>completed</status><subagent_tokens>116028</subagent_tokens>' +
        '<tool_uses>12</tool_uses><duration_ms>780000</duration_ms></task-notification>',
    },
    {
      type: 'user',
      timestamp: timestamp(61),
      origin: { kind: 'task-notification' },
      message: {
        role: 'user',
        content:
          '<task-notification><task-id>child</task-id><tool-use-id>launch-child</tool-use-id>' +
          '<status>completed</status><subagent_tokens>116028</subagent_tokens>' +
          '<tool_uses>12</tool_uses><duration_ms>780000</duration_ms></task-notification>',
      },
    },
  ];
  fs.writeFileSync(
    parent,
    jsonLines([
      {
        type: 'user',
        promptId: 'prompt',
        timestamp: timestamp(0),
        cwd: 'C:/repo',
        message: { role: 'user', content: [{ type: 'text', text: 'Review in the background' }] },
      },
      {
        type: 'assistant',
        timestamp: timestamp(1),
        message: {
          role: 'assistant',
          id: 'launch',
          model: 'claude-opus-5-5',
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              id: 'launch-child',
              name: 'Agent',
              input: { description: 'Review child', model: 'opus', run_in_background: true },
            },
          ],
        },
      },
      {
        type: 'user',
        timestamp: timestamp(2),
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'launch-child',
              content: 'Async agent launched successfully.\nagentId: child',
            },
          ],
        },
        toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'child', description: 'Review child' },
      },
      {
        type: 'assistant',
        timestamp: timestamp(3),
        message: {
          role: 'assistant',
          id: 'waiting',
          model: 'claude-opus-5-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'The review runs in the background.' }],
        },
      },
      ...(running ? [] : completionNotice),
    ]),
  );
  fs.writeFileSync(
    path.join(childDirectory, 'agent-child.jsonl'),
    jsonLines([
      {
        type: 'user',
        isSidechain: true,
        timestamp: timestamp(2),
        cwd: 'C:/repo',
        message: { role: 'user', content: [{ type: 'text', text: 'Review the change' }] },
      },
      ...(nested ? grandchildLaunch : []),
      {
        type: 'assistant',
        isSidechain: true,
        timestamp: timestamp(59),
        cwd: 'C:/repo',
        effort: 'high',
        message: {
          role: 'assistant',
          id: 'child-answer',
          model: 'claude-opus-5-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Review complete.' }],
          usage: { input_tokens: 100_000, output_tokens: 16_000 },
        },
      },
    ]),
  );
  fs.writeFileSync(
    path.join(childDirectory, 'agent-child.meta.json'),
    JSON.stringify({
      agentType: 'general-purpose',
      toolUseId: metaToolUseId,
      requestShape: 'background',
      model: 'opus',
    }),
  );
  if (nested) {
    fs.writeFileSync(
      path.join(childDirectory, 'agent-grandchild.jsonl'),
      jsonLines([
        {
          type: 'user',
          isSidechain: true,
          timestamp: timestamp(5),
          cwd: 'C:/repo',
          message: { role: 'user', content: [{ type: 'text', text: 'Search the tests' }] },
        },
        {
          type: 'assistant',
          isSidechain: true,
          timestamp: timestamp(40),
          cwd: 'C:/repo',
          message: {
            role: 'assistant',
            id: 'grandchild-answer',
            model: 'claude-haiku-4-5',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'Search complete.' }],
            usage: { input_tokens: 500_000, output_tokens: 4_000 },
          },
        },
      ]),
    );
    fs.writeFileSync(
      path.join(childDirectory, 'agent-grandchild.meta.json'),
      JSON.stringify({ agentType: 'Explore', toolUseId: 'launch-grandchild', parentAgentId: 'child' }),
    );
  }
  const viewed = view === 'child' ? path.join(childDirectory, 'agent-child.jsonl') : parent;
  const worker = new ProgressiveWorker(source);
  try {
    const { mtimeMs, size } = revisionOf(fs.statSync(viewed, { bigint: true }));
    const result = await worker.run(
      {
        kind: 'window',
        input: {
          session:
            view === 'child'
              ? { agent: 'claude', file: viewed, sessionId: 'agent-child', mtimeMs, size, childTranscript: true }
              : { agent: 'claude', file: viewed, sessionId: 'parent', mtimeMs, size },
          folders: ['C:/repo'],
          children: [],
          claudeChildren: [],
          claudeChildReferences: [],
          maxTurns: 40,
          tailBytes: 1 << 20,
        },
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'window');
    const [turn] = result.value.read.turns;
    return { agent: turn.agents[0], row: toCard(turn, false, Date.parse(timestamp(120)), ['C:/repo']).agents[0] };
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('a Claude background child prices from its own meta file before discovery lists it', async () => {
  const { agent, row } = await undiscoveredBackgroundChild('launch-child');
  assert.equal(agent.spendFound, true, 'the child transcript was not found without a discovery reference');
  assert.match(row.figures[0]?.compactLabel ?? '', /^\$/, 'the row fell back to the notice token count');
  assert.equal(row.effort, 'high', 'the row lost the effort the child recorded');
});

test('a Claude child row names its own model when a nested subagent read more under another', async () => {
  const { agent, row } = await undiscoveredBackgroundChild('launch-child', { nested: true });
  assert.ok(
    agent.spend.some((part) => part.model === 'claude-haiku-4-5'),
    'the nested subagent spend did not reach the row',
  );
  assert.equal(row.model, 'Opus 5.5', 'the row named a model only a nested subagent ran');
  assert.equal(row.effort, 'high');
});

test('a running Claude background child row names the model it ran beside its cost', async () => {
  const { agent, row } = await undiscoveredBackgroundChild('launch-child', { running: true });
  assert.equal(agent.status, 'running', 'the fixture child finished');
  assert.equal(agent.model, 'opus');
  assert.equal(row.model, 'Opus 5.5', 'the running row named the Agent call alias');
  const [cost] = row.figures;
  assert.equal(cost?.compactLabel, '$0.72+');
  assert.match(cost?.detail ?? '', /^At least \$0\.72 spent\n\nOpus 5\.5\b/);
});

test('a Claude child viewed as its own session prices its nested launch from the shared meta folder', async () => {
  const { agent, row } = await undiscoveredBackgroundChild('launch-child', { nested: true, view: 'child' });
  assert.equal(agent.id, 'grandchild');
  assert.equal(agent.spendFound, true, 'the nested child transcript was not found without a discovery reference');
  assert.match(row.figures[0]?.compactLabel ?? '', /^\$/, 'the row fell back to the notice token count');
  assert.equal(row.model, 'Haiku 4.5');
});

test('a Claude child meta file that names another launch attaches no spend', async () => {
  const { agent, row } = await undiscoveredBackgroundChild('another-launch');
  assert.equal(agent.spendFound, false, 'a meta file for another launch supplied this row its spend');
  assert.deepEqual(
    row.figures.map((figure) => figure.compactLabel),
    ['13m', '116k tokens'],
  );
  assert.equal(row.effort, null);
});

test('Claude child commits cross the worker boundary and refresh on retained pages and workspace changes', async () => {
  const directory = tempDir('panel-progressive-claude-commits-');
  const parent = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  const child = path.join(childDirectory, 'agent-child.jsonl');
  const tree = 'C:/worktrees/review-child';
  fs.mkdirSync(childDirectory, { recursive: true });
  fs.writeFileSync(
    parent,
    [
      {
        type: 'user',
        promptId: 'prompt',
        timestamp: timestamp(0),
        cwd: 'C:/repo',
        message: { role: 'user', content: [{ type: 'text', text: 'Delegate the fix' }] },
      },
      {
        type: 'assistant',
        timestamp: timestamp(1),
        message: {
          role: 'assistant',
          model: 'claude-opus-5',
          content: [{ type: 'tool_use', id: 'launch-child', name: 'Agent', input: { description: 'Fix child' } }],
        },
      },
      {
        type: 'user',
        timestamp: timestamp(2),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'launch-child', content: 'done' }] },
        toolUseResult: { agentId: 'child', status: 'completed', totalToolUseCount: 2 },
      },
      {
        type: 'assistant',
        timestamp: timestamp(3),
        message: {
          role: 'assistant',
          id: 'answer',
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Fixed.' }],
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const childRecords = (prompt: string, command: string, stdout: string, start: number) => [
    {
      type: 'user',
      isSidechain: true,
      timestamp: timestamp(start),
      cwd: tree,
      message: { role: 'user', content: [{ type: 'text', text: prompt }] },
    },
    {
      type: 'assistant',
      isSidechain: true,
      timestamp: timestamp(start + 1),
      cwd: tree,
      message: {
        role: 'assistant',
        id: `child-${start}`,
        model: 'claude-opus-5',
        content: [{ type: 'tool_use', id: `commit-${start}`, name: 'Bash', input: { command } }],
      },
    },
    {
      type: 'user',
      isSidechain: true,
      timestamp: timestamp(start + 2),
      cwd: tree,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `commit-${start}`, content: stdout }] },
      toolUseResult: { stdout, stderr: '' },
    },
    {
      type: 'assistant',
      isSidechain: true,
      timestamp: timestamp(start + 3),
      cwd: tree,
      message: {
        role: 'assistant',
        id: `done-${start}`,
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Committed.' }],
      },
    },
  ];
  fs.writeFileSync(
    child,
    childRecords(
      'commit the fix',
      'git commit -am "child fix"',
      '[topic abc1234] Child fix\n 1 file changed, 2 insertions(+)',
      4,
    )
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const worker = new ProgressiveWorker(source);
  try {
    const parentStat = revisionOf(fs.statSync(parent, { bigint: true }));
    const input = {
      session: {
        agent: 'claude' as const,
        file: parent,
        sessionId: 'parent',
        mtimeMs: parentStat.mtimeMs,
        size: parentStat.size,
      },
      folders: [tree],
      children: [],
      claudeChildren: [],
      maxTurns: 40,
      tailBytes: 4096,
      claudeChildReferences: [
        {
          parentSessionId: 'parent',
          sessionId: 'child',
          file: child,
          toolUseIds: ['launch-child'],
        },
      ],
    } as ProgressiveInput;
    const first = await worker.run({ kind: 'window', input }, 1, new AbortController().signal);
    assert.ok(first?.value.kind === 'window');
    const attached = first.value.read.turns[0].agents[0];
    assert.equal(attached.childSessionId, undefined);
    assert.deepEqual(
      attached.commits?.map((commit) => [commit.sha, commit.place, commit.dir]),
      [['abc1234', null, tree]],
    );

    const movedWorkspace = await worker.run(
      {
        kind: 'retained',
        input: { ...input, folders: ['C:/repo'] },
        pages: [{ turns: first.value.read.turns, compactions: [], bytes: 1 }],
      },
      2,
      new AbortController().signal,
    );
    assert.ok(movedWorkspace?.value.kind === 'retained');
    assert.deepEqual(
      movedWorkspace.value.pages[0].turns[0].agents[0].commits?.map((commit) => [commit.sha, commit.place, commit.dir]),
      [['abc1234', { kind: 'named', dir: tree }, tree]],
      'a workspace-folder change kept commit placement from the unchanged child-file revision',
    );

    fs.appendFileSync(
      child,
      childRecords('commit quietly', 'git commit -q -am "quiet child"', '', 8)
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const retained = await worker.run(
      {
        kind: 'retained',
        input,
        pages: [{ turns: first.value.read.turns, compactions: [], bytes: 1 }],
      },
      3,
      new AbortController().signal,
    );
    assert.ok(retained?.value.kind === 'retained');
    assert.equal(retained.value.pages[0].turns[0].agents[0].commits?.length, 1);
    assert.equal(retained.value.pages[0].turns[0].agents[0].commitIntents?.length, 1);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

for (const agent of ['claude', 'codex'] as const) {
  test.each(['window', 'page', 'retained', 'resume', 'metadata-recovery'] as const)(
    `${agent} worker %s preserves completed command details and hidden call associations`,
    async (kind) => {
      const directory = tempDir('panel-progressive-command-detail-');
      const file = path.join(directory, 'session.jsonl');
      const command = 'echo ' + 'x'.repeat(328);
      const recordsOf = (n: number) => {
        const records = detailedTurn(agent, n, true, command);
        records.splice(
          records.length - 1,
          0,
          ...(agent === 'claude'
            ? [
                {
                  type: 'user',
                  timestamp: timestamp(n * 4 + 2),
                  message: {
                    role: 'user',
                    content: [
                      { type: 'tool_result', tool_use_id: `tool-${n}`, content: 'complete' },
                      { type: 'tool_result', tool_use_id: `agent-${n}`, content: 'complete' },
                    ],
                  },
                  toolUseResult: { agentId: `child-${n}`, totalToolUseCount: 2, totalDurationMs: 1000 },
                },
              ]
            : [
                {
                  type: 'response_item',
                  timestamp: timestamp(n * 4 + 2),
                  payload: { type: 'function_call_output', call_id: `tool-${n}`, output: 'Process exited with code 0' },
                },
                {
                  type: 'response_item',
                  timestamp: timestamp(n * 4 + 2),
                  payload: {
                    type: 'function_call',
                    name: 'spawn_agent',
                    call_id: `agent-${n}`,
                    arguments: JSON.stringify({ task_name: 'look', message: 'Inspect' }),
                  },
                },
                {
                  type: 'response_item',
                  timestamp: timestamp(n * 4 + 2),
                  payload: {
                    type: 'function_call_output',
                    call_id: `agent-${n}`,
                    output: JSON.stringify({ agent_id: `child-${n}`, nickname: 'look' }),
                  },
                },
              ]),
        );
        return records;
      };
      const count = kind === 'page' ? 24 : 3;
      fs.writeFileSync(
        file,
        jsonLines([
          ...(agent === 'codex' ? opening(agent).slice(0, 1) : []),
          ...Array.from({ length: count }, (_, index) => recordsOf(index + 1)).flat(),
        ]),
      );
      const input = (): ProgressiveInput => {
        const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
        return {
          session: { file, sessionId: 'session', agent, size, mtimeMs },
          folders: [],
          children: [],
          maxTurns: 40,
          tailBytes: 1 << 20,
        };
      };
      const direct = () => (agent === 'claude' ? readSession(file, 'session') : readCodexSession(file, 'session'));
      const check = (turns: readonly Turn[]) => {
        assert.ok(turns.length);
        const expected = direct().turns;
        for (const turn of turns) {
          const original = expected.find((candidate) => candidate.prompt === turn.prompt);
          assert.ok(original);
          const step = turn.steps.find(
            (candidate) => candidate.name === (agent === 'claude' ? 'Bash' : 'exec_command'),
          );
          assert.ok(step);
          assert.equal(step.status, 'done');
          assert.equal(step.detail.length, 120);
          assert.equal(step.fullDetail, command);
          assert.deepEqual(hiddenFieldsOf([turn]), hiddenFieldsOf([original]));
          assert.deepEqual(hiddenDescriptorsOf([turn]), hiddenDescriptorsOf([original]));
          assert.ok(
            logOf(turn)
              .rows.flatMap((row) => row.steps ?? [row])
              .some((row) => row.title === command),
          );
        }
      };
      const worker = new ProgressiveWorker(source);
      try {
        if (kind === 'metadata-recovery') {
          const result = await worker.run(
            { kind, session: input().session, eligible: ['session'], sliceBytes: 1 << 20 },
            1,
            new AbortController().signal,
          );
          assert.ok(result?.value.kind === kind && result.value.status === 'complete' && result.value.read);
          check(result.value.read.turns);
        } else if (kind === 'page') {
          const page = await worker.run({ kind, input: input(), cursor: null }, 1, new AbortController().signal);
          assert.ok(page?.value.kind === 'page' && page.value.page.kind === 'page');
          check(page.value.page.turns);
          assert.ok(page.value.page.cursor);
          const older = await worker.run(
            { kind, input: input(), cursor: page.value.page.cursor },
            2,
            new AbortController().signal,
          );
          assert.ok(older?.value.kind === 'page' && older.value.page.kind === 'page');
          check(older.value.page.turns);
        } else if (kind === 'retained') {
          let pages: HistoryPage[] = direct().turns.map((turn) => ({ turns: [turn], compactions: [], bytes: 0 }));
          for (let generation = 1; generation <= 3; generation++) {
            const held = pages;
            const result = await worker.run({ kind, input: input(), pages }, generation, new AbortController().signal);
            assert.ok(result?.value.kind === 'retained');
            result.value.pages.forEach((page) => check(page.turns));
            held.forEach((page) => check(page.turns));
            pages = result.value.pages;
          }
        } else {
          const first = await worker.run({ kind: 'window', input: input() }, 1, new AbortController().signal);
          assert.ok(first?.value.kind === 'window');
          if (kind === 'window') check(first.value.read.turns);
          else fs.appendFileSync(file, jsonLines(recordsOf(count + 1)));
          const resumed = await worker.run(
            { kind: 'window', input: input(), checkpoint: first.value.checkpoint },
            2,
            new AbortController().signal,
          );
          assert.ok(resumed?.value.kind === 'window');
          assert.equal(resumed.value.reset, false);
          check(resumed.value.read.turns);
        }
      } finally {
        await stopWorker(worker);
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  test(`a ${agent} parser snapshot survives the structured clone the worker boundary copies it with`, () => {
    const directory = tempDir('panel-progressive-clone-');
    const file = path.join(directory, 'session.jsonl');
    try {
      const records = [
        ...(agent === 'codex'
          ? [
              {
                type: 'session_meta',
                timestamp: timestamp(0),
                payload: { id: 'session', cwd: 'C:/repo', source: 'vscode' },
              },
            ]
          : []),
        ...Array.from({ length: 6 }, (_unused, index) => detailedTurn(agent, index + 1, index < 5)).flat(),
      ];
      fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
      // Smaller than the transcript, so the resumed read has a tail floor above byte zero.
      const options = { tailBytes: 4096, maxTurns: 40 };
      const resume = (checkpoint?: ClaudeForwardCheckpoint | CodexForwardCheckpoint) =>
        agent === 'claude'
          ? readClaudeSessionIncremental(file, 'session', checkpoint as ClaudeForwardCheckpoint | undefined, options)
          : readCodexSessionIncremental(file, 'session', checkpoint as CodexForwardCheckpoint | undefined, options);
      const initial = resume();
      assert.ok(initial.checkpoint);
      fs.appendFileSync(
        file,
        detailedTurn(agent, 7, false)
          .map((record) => JSON.stringify(record))
          .join('\n') + '\n',
      );
      const intact = resume(initial.checkpoint);
      const cloned = resume(throughStructuredClone(initial.checkpoint));
      assert.ok(cloned.checkpoint!.coveredFrom > 0);
      // Require hidden fields in the fixture before comparing their values.
      assert.ok(
        hiddenFieldsOf(intact.read!.turns).some((turn) =>
          JSON.stringify(turn).includes('more detail than one line holds'),
        ),
      );
      assert.deepEqual(
        cloned.read!.turns.map((turn) => turn.prompt),
        intact.read!.turns.map((turn) => turn.prompt),
      );
      assert.deepEqual(cloned.read, intact.read);
      assert.deepEqual(hiddenFieldsOf(cloned.read!.turns), hiddenFieldsOf(intact.read!.turns));
      assert.deepEqual(hiddenDescriptorsOf(cloned.read!.turns), hiddenDescriptorsOf(intact.read!.turns));
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test(`${agent} first-rail metadata reads no turn-start enrichment bytes`, async () => {
    const directory = tempDir('panel-progressive-metadata-');
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      [
        ...opening(agent),
        ...Array.from({ length: 96 }, () => ({ type: 'ignored', content: 'x'.repeat(32 * 1024) })),
        activity(agent, 0),
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const observedSource =
      `const observedFs = require('node:fs');
      const observedRead = observedFs.readSync; let observedBytes = 0;
      observedFs.readSync = function (...args) { const count = observedRead.apply(this,args); observedBytes += count; return count; };
      const observedPort = require('node:worker_threads').parentPort;
      const observedPost = observedPort.postMessage;
      observedPort.postMessage = function (message) { if (message.result) message.result.observedBytes = observedBytes; return observedPost.call(this,message); };` +
      source;
    const worker = new ProgressiveWorker(observedSource);
    try {
      const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
      const session = { file, size, mtimeMs, agent, sessionId: 'session' };
      const result = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'metadata');
      assert.equal(result.value.entry.starts, undefined);
      const observedBytes = (result as typeof result & { observedBytes: number }).observedBytes;
      assert.ok(observedBytes <= metadataReadBudget(session));
      if (agent === 'codex') {
        assert.equal(observedBytes, 1024 * 1024 + 256 * 1024);
        assert.equal(metadataReadBudget(session), observedBytes);
      }
      const starts = await worker.run({ kind: 'starts', session }, 1, new AbortController().signal);
      assert.ok(starts?.value.kind === 'starts');
      assert.equal(starts.value.starts.starts.length, 1);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test(`${agent} dormant checkpoints skip a large excluded append before reducing its bounded tail`, async () => {
    const directory = tempDir('panel-progressive-dormant-');
    const file = path.join(directory, 'session.jsonl');
    const closed =
      agent === 'claude'
        ? {
            type: 'assistant',
            timestamp: timestamp(2),
            message: {
              role: 'assistant',
              id: 'answer',
              model: 'claude-opus-5',
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: 'Finished' }],
            },
          }
        : { type: 'event_msg', timestamp: timestamp(2), payload: { type: 'task_complete', turn_id: 'prompt' } };
    fs.writeFileSync(file, [...opening(agent), closed].map((record) => JSON.stringify(record)).join('\n') + '\n');
    const worker = new ProgressiveWorker(source);
    const input = (): ProgressiveInput => {
      const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
      return {
        session: { file, sessionId: 'session', agent, mtimeMs, size },
        folders: [],
        children: [],
        maxTurns: 40,
        tailBytes: 2048,
      };
    };
    try {
      const initial = await worker.run({ kind: 'window', input: input() }, 1, new AbortController().signal);
      assert.ok(initial?.value.kind === 'window');
      assert.equal(initial.value.read.turns[0].finished, true);
      fs.appendFileSync(
        file,
        JSON.stringify({ type: 'ignored', text: 'x'.repeat(32 * 1024) }) +
          '\n' +
          opening(agent)
            .map((record) => JSON.stringify(record).replaceAll('prompt', 'next'))
            .join('\n') +
          '\n',
      );
      const next = await worker.run(
        { kind: 'window', input: input(), checkpoint: initial.value.checkpoint },
        2,
        new AbortController().signal,
      );
      assert.ok(next?.value.kind === 'window');
      assert.ok(next.value.readBytes <= 2048);
      assert.equal(next.value.read.turns.length, 1);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test.runIf(agent === 'claude')(
    'Claude dormant checkpoints recover the window selected in skipped bytes',
    async () => {
      const attachment = (modelId: string) => ({
        type: 'attachment',
        timestamp: timestamp(0),
        attachment: { type: 'model', identity: { modelId } },
      });
      const reply = (id: string) => ({
        type: 'assistant',
        timestamp: timestamp(2),
        message: {
          role: 'assistant',
          id,
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Finished' }],
        },
      });
      const lines = (records: unknown[]) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';
      for (const [before, skipped] of [
        ['claude-opus-5[1m]', 'claude-opus-5'],
        ['claude-opus-5', 'claude-opus-5[1m]'],
      ]) {
        const directory = tempDir('panel-progressive-attachment-');
        const file = path.join(directory, 'session.jsonl');
        fs.writeFileSync(file, lines([attachment(before), ...opening(agent), reply('answer')]));
        const worker = new ProgressiveWorker(source);
        const input = (): ProgressiveInput => {
          const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
          return {
            session: { file, sessionId: 'session', agent, mtimeMs, size },
            folders: [],
            children: [],
            maxTurns: 40,
            tailBytes: 2048,
          };
        };
        try {
          const initial = await worker.run({ kind: 'window', input: input() }, 1, new AbortController().signal);
          assert.ok(initial?.value.kind === 'window');
          assert.equal(initial.value.read.turns[0].modelAttachment, before);
          const next = opening(agent).map((record) => JSON.parse(JSON.stringify(record).replaceAll('prompt', 'next')));
          fs.appendFileSync(
            file,
            lines([
              attachment(skipped),
              { type: 'ignored', text: 'x'.repeat(32 * 1024) },
              ...next,
              reply('next-answer'),
            ]),
          );
          const later = await worker.run(
            { kind: 'window', input: input(), checkpoint: initial.value.checkpoint },
            2,
            new AbortController().signal,
          );
          assert.ok(later?.value.kind === 'window');
          assert.ok(later.value.readBytes <= 2048);
          assert.deepEqual(
            later.value.read.turns.map((turn) => turn.modelAttachment),
            [skipped],
            `a skipped switch to ${skipped} kept ${before}`,
          );
        } finally {
          await stopWorker(worker);
          fs.rmSync(directory, { recursive: true, force: true });
        }
      }
    },
  );
  test.runIf(agent === 'claude')(
    'a rewrite between append validation and cold recovery publishes no mixed-revision window',
    async () => {
      const directory = tempDir('panel-progressive-recovery-race-');
      const file = path.join(directory, 'session.jsonl');
      const closed = {
        type: 'assistant',
        timestamp: timestamp(2),
        message: {
          role: 'assistant',
          id: 'answer',
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Finished' }],
        },
      };
      fs.writeFileSync(file, [...opening(agent), closed].map((record) => JSON.stringify(record)).join('\n') + '\n');
      const input = (): ProgressiveInput => {
        const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
        return {
          session: { file, sessionId: 'session', agent, mtimeMs, size },
          folders: [],
          children: [],
          maxTurns: 40,
          tailBytes: 1024,
        };
      };
      const initialWorker = new ProgressiveWorker(source);
      try {
        const initial = await initialWorker.run({ kind: 'window', input: input() }, 1, new AbortController().signal);
        assert.ok(initial?.value.kind === 'window');
        fs.appendFileSync(file, JSON.stringify({ type: 'ignored', text: 'x'.repeat(32 * 1024) }) + '\n');
        const requested = input();
        const requestedIdentity = revisionOf(fs.statSync(file, { bigint: true }));
        const stable = await initialWorker.run(
          { kind: 'window', input: requested, checkpoint: initial.value.checkpoint },
          2,
          new AbortController().signal,
        );
        assert.ok(stable?.value.kind === 'window');
        assert.equal(stable.value.reset, true, 'the excluded append did not enter cold recovery');
        assert.deepEqual(stable.value.appendFrom, initial.revision, 'cold recovery lost its validated append revision');
        const replacement =
          [
            ...opening(agent).map((record) => ({ ...record, promptId: 'replacement' })),
            { ...closed, message: { ...closed.message, id: 'replacement-answer' } },
            { type: 'ignored', text: 'y'.repeat(64 * 1024) },
          ]
            .map((record) => JSON.stringify(record))
            .join('\n') + '\n';
        const seam =
          'const tail = compressed ? compressed.source.tail(tailBytes, true) : tailOf(session.file, tailBytes, true);';
        const racedSource = source.replace(
          seam,
          `require('node:fs').writeFileSync(session.file, ${JSON.stringify(replacement)}); ${seam}`,
        );
        assert.notEqual(racedSource, source, 'the worker bundle no longer exposes the recovery seam');
        const racingWorker = new ProgressiveWorker(racedSource);
        try {
          const result = await racingWorker.run(
            { kind: 'window', input: requested, checkpoint: initial.value.checkpoint },
            2,
            new AbortController().signal,
          );
          assert.equal(result?.value.kind, 'stale', 'a recovery read from a later rewrite was published');
          assert.equal('appendFrom' in (result?.value ?? {}), false, 'a stale result serialized append proof');
          const rewritten = revisionOf(fs.statSync(file, { bigint: true }));
          assert.ok(rewritten.size > requested.session.size, 'the rewrite did not grow the same file');
          assert.deepEqual(
            { dev: rewritten.dev, ino: rewritten.ino },
            { dev: requestedIdentity.dev, ino: requestedIdentity.ino },
            'the fixture replaced the file identity instead of rewriting it in place',
          );
        } finally {
          racingWorker.stop();
        }
      } finally {
        initialWorker.stop();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );
  test(`${agent} worker recovers a newest turn beyond its tail and retains its append checkpoint`, async () => {
    const directory = tempDir('panel-progressive-large-');
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      [
        ...opening(agent),
        ...Array.from({ length: 384 }, () => ({ type: 'ignored', content: 'x'.repeat(32 * 1024) })),
        activity(agent, 0),
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const boundedSource =
      `const boundedFs = require('node:fs');
      const originalRead = boundedFs.readSync;
      boundedFs.readSync = function (fd, buffer, offset, length, position) {
        if (length > 256 * 1024) throw new Error('A transcript read exceeded 256 KiB.');
        return originalRead.call(this, fd, buffer, offset, length, position);
      };` + source;
    const worker = new ProgressiveWorker(boundedSource);
    let checkpoint: ProgressiveCheckpoint | undefined;
    try {
      for (let n = 0; n < 3; n++) {
        if (n) {
          fs.appendFileSync(file, JSON.stringify(activity(agent, n)) + '\n');
        }
        const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
        const input: ProgressiveInput = {
          session: { file, sessionId: 'session', agent, mtimeMs, size },
          folders: [],
          children: [],
          maxTurns: 40,
          tailBytes: 1024,
        };
        const result = await worker.run({ kind: 'window', input, checkpoint }, n, new AbortController().signal);
        assert.ok(result?.value.kind === 'window');
        assert.equal(result.value.read.turns.length, 1);
        assert.deepEqual(
          result.value.read.turns,
          agent === 'claude'
            ? readSession(file, 'session', { tailBytes: size }).turns
            : readCodexSession(file, 'session', { tailBytes: size }).turns,
        );
        if (checkpoint) {
          assert.equal(result.value.reset, false);
        }
        checkpoint = result.value.checkpoint;
      }
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test(`${agent} forward recovery observes cancellation between bounded chunks`, async () => {
    const directory = tempDir('panel-progressive-abort-');
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      [
        ...opening(agent),
        ...Array.from({ length: 384 }, () => ({ type: 'ignored', content: 'x'.repeat(32 * 1024) })),
        activity(agent, 0),
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const controller = new AbortController();
    let slices = 0;
    try {
      const read = agent === 'claude' ? readClaudeSessionIncrementalAsync : readCodexSessionIncrementalAsync;
      const result = await read(
        file,
        'session',
        undefined,
        { tailBytes: fs.statSync(file).size },
        {
          signal: controller.signal,
          pause: async () => {
            if (++slices === 2) controller.abort();
          },
        },
      );
      assert.equal(result.kind, 'cancelled');
      assert.equal(slices, 2);
      assert.ok(result.readBytes <= 512 * 1024);
      assert.equal(result.checkpoint, null);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test(`${agent} worker resumes one open card across ten appends and matches its one-shot reader`, async () => {
    const directory = tempDir('panel-progressive-');
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      opening(agent)
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const worker = new ProgressiveWorker(source);
    let checkpoint: ProgressiveCheckpoint | undefined;
    try {
      for (let n = 0; n <= 10; n++) {
        if (n) {
          fs.appendFileSync(file, JSON.stringify(activity(agent, n)) + '\n');
        }
        const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
        const input: ProgressiveInput = {
          session: { file, sessionId: 'session', agent, mtimeMs, size },
          folders: [],
          children: [],
          maxTurns: 40,
          tailBytes: 4 * 1024 * 1024,
        };
        const result = await worker.run({ kind: 'window', input, checkpoint }, n, new AbortController().signal);
        assert.ok(result);
        assert.equal(acceptsProgressiveResult(result, n, input.session), true);
        assert.equal(result.value.kind, 'window');
        if (result.value.kind !== 'window') {
          throw new Error('The worker returned no window.');
        }
        assert.equal(result.value.read.turns.length, 1);
        assert.deepEqual(
          result.value.read,
          agent === 'claude'
            ? readSession(file, 'session', { maxTurns: 40, tailBytes: input.tailBytes })
            : readCodexSession(file, 'session', { maxTurns: 40, tailBytes: input.tailBytes }),
        );
        if (checkpoint) {
          assert.equal(result.value.reset, false);
          assert.equal(result.value.readBytes, size - checkpoint.appliedThrough);
        }
        checkpoint = result.value.checkpoint;
      }
      const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
      const input: ProgressiveInput = {
        session: { file, sessionId: 'session', agent, mtimeMs, size },
        folders: [],
        children: [],
        maxTurns: 40,
        tailBytes: 4 * 1024 * 1024,
      };
      const unchanged = await worker.run({ kind: 'window', input, checkpoint }, 11, new AbortController().signal);
      assert.ok(unchanged?.value.kind === 'window');
      assert.equal(unchanged.value.readBytes, 0);
      assert.equal(acceptsProgressiveResult(unchanged, 12, input.session), false);
      assert.equal(acceptsProgressiveResult(unchanged, 11, { size: size + 1, mtimeMs }), false);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  test(`${agent} unchanged window reads no transcript content or transcript records`, async () => {
    const directory = tempDir('panel-progressive-retained-window-');
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      [...opening(agent), activity(agent, 0)].map((record) => JSON.stringify(record)).join('\n') + '\n',
    );
    const observedSource =
      `const observedFs = require('node:fs');
      const observedRead = observedFs.readSync;
      let transcriptReadCalls = 0;
      observedFs.readSync = function (...args) { transcriptReadCalls++; return observedRead.apply(this, args); };
      const observedParse = JSON.parse;
      let transcriptParseCalls = 0;
      JSON.parse = function (value, ...args) {
        if (typeof value === 'string' && value.includes('"timestamp"')) { transcriptParseCalls++; }
        return observedParse.call(this, value, ...args);
      };
      const observedPort = require('node:worker_threads').parentPort;
      const observedPost = observedPort.postMessage;
      observedPort.postMessage = function (message) {
        if (message.result) {
          message.result.transcriptReadCalls = transcriptReadCalls;
          message.result.transcriptParseCalls = transcriptParseCalls;
        }
        return observedPost.call(this, message);
      };` + source;
    const worker = new ProgressiveWorker(observedSource);
    try {
      const input = (): ProgressiveInput => {
        const { mtimeMs, size } = revisionOf(fs.statSync(file, { bigint: true }));
        return {
          session: { file, sessionId: 'session', agent, mtimeMs, size },
          folders: [],
          children: [],
          maxTurns: 40,
          tailBytes: 4096,
        };
      };
      const first = await worker.run({ kind: 'window', input: input() }, 1, new AbortController().signal);
      assert.ok(first?.value.kind === 'window');
      const retained = (await worker.run(
        { kind: 'window', input: input(), checkpoint: first.value.checkpoint },
        2,
        new AbortController().signal,
      )) as typeof first & { transcriptReadCalls: number; transcriptParseCalls: number };
      assert.ok(retained?.value.kind === 'window');
      assert.equal(retained.value.readBytes, 0);
      assert.equal(retained.transcriptReadCalls - (first as typeof retained).transcriptReadCalls, 0);
      assert.equal(retained.transcriptParseCalls - (first as typeof retained).transcriptParseCalls, 0);
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('a running identified Claude child does not make the worker read its transcript for effort', async () => {
  const directory = tempDir('panel-progressive-running-child-');
  const sessionId = 'parent';
  const childId = 'child-effort';
  const file = path.join(directory, 'parent.jsonl');
  const child = path.join(directory, sessionId, 'subagents', `agent-${childId}.jsonl`);
  fs.mkdirSync(path.dirname(child), { recursive: true });
  fs.writeFileSync(child, JSON.stringify({ type: 'assistant', effort: 'high' }) + '\n');
  fs.writeFileSync(
    file,
    jsonLines([
      {
        type: 'user',
        promptId: 'prompt',
        timestamp: timestamp(0),
        message: { role: 'user', content: [{ type: 'text', text: 'Keep this open' }] },
      },
      {
        type: 'assistant',
        timestamp: timestamp(1),
        message: {
          role: 'assistant',
          id: 'launch',
          model: 'claude-opus-5',
          content: [
            {
              type: 'tool_use',
              id: 'agent-call',
              name: 'Agent',
              input: { description: 'Inspect', subagent_type: 'Explore' },
            },
          ],
        },
      },
      {
        type: 'user',
        timestamp: timestamp(2),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'agent-call', content: 'launched' }] },
        toolUseResult: { agentId: childId, description: 'Inspect', totalToolUseCount: 0, status: 'running' },
      },
    ]),
  );
  const guardedSource =
    `const observedFs = require('node:fs');
    const observedOpen = observedFs.openSync;
    let readRunningChild = false;
    observedFs.openSync = function (file, ...args) {
      if (file === ${JSON.stringify(child)}) {
        readRunningChild = true;
        throw new Error('The worker read a running child transcript.');
      }
      return observedOpen.call(this, file, ...args);
    };
    const observedPort = require('node:worker_threads').parentPort;
    const observedPost = observedPort.postMessage;
    observedPort.postMessage = function (message) {
      if (message.result) { message.result.readRunningChild = readRunningChild; }
      return observedPost.call(this, message);
    };` + source;
  const worker = new ProgressiveWorker(guardedSource);
  try {
    const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
    const result = await worker.run(
      {
        kind: 'window',
        input: {
          session: { file, sessionId, agent: 'claude', size, mtimeMs },
          folders: [],
          children: [],
          maxTurns: 40,
          tailBytes: 4096,
        },
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'window');
    assert.deepEqual(
      result.value.read.turns[0].agents.map((agent) => ({ id: agent.id, status: agent.status, effort: agent.effort })),
      [{ id: childId, status: 'running', effort: null }],
    );
    assert.equal((result as typeof result & { readRunningChild: boolean }).readRunningChild, false);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('deferred metadata recovers the warm cache from an oversized newest Claude turn', async () => {
  const directory = tempDir('panel-progressive-oversized-metadata-');
  const file = path.join(directory, 'session.jsonl');
  const requestAt = Date.parse(timestamp(2));
  const records = [
    ...opening('claude'),
    {
      type: 'assistant',
      timestamp: timestamp(2),
      message: {
        role: 'assistant',
        id: 'answer',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'x'.repeat(300 * 1024) }],
        usage: {
          input_tokens: 20_000,
          cache_read_input_tokens: 10_000,
          cache_creation_input_tokens: 10_000,
          cache_creation: { ephemeral_1h_input_tokens: 10_000, ephemeral_5m_input_tokens: 0 },
          output_tokens: 1,
        },
      },
    },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const worker = new ProgressiveWorker(source);
  try {
    const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
    const session = { file, size, mtimeMs, agent: 'claude' as const, sessionId: 'session' };
    const bounded = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
    assert.ok(bounded?.value.kind === 'metadata');
    assert.equal(
      bounded.value.entry.stats,
      null,
      'the fixture no longer places the newest turn start outside the first metadata tail',
    );
    const recovered = await worker.run(
      {
        kind: 'metadata',
        session,
        tailBytes: RAIL_ENRICHMENT_READ_BYTES,
      },
      1,
      new AbortController().signal,
    );
    assert.ok(recovered?.value.kind === 'metadata');
    assert.ok(recovered.value.entry.stats);
    assert.ok(
      railCacheMarkOf(recovered.value.entry.stats, requestAt + 1),
      'the deferred bounded read did not recover the warm cache mark',
    );
    assert.ok(
      metadataReadBudget(session, RAIL_ENRICHMENT_READ_BYTES) <= RAIL_ENRICHMENT_READ_BYTES,
      'the Claude recovery read exceeded its bounded admission cost',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a Codex start without a prompt completes one expanded metadata pass per file revision', async () => {
  const directory = tempDir('panel-progressive-empty-codex-start-');
  const file = path.join(directory, 'session.jsonl');
  const records = [
    { type: 'session_meta', timestamp: timestamp(0), payload: { id: 'session', cwd: 'C:/repo', source: 'vscode' } },
    { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: 'empty' } },
  ];
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const worker = new ProgressiveWorker(source);
  try {
    const revision = revisionOf(fs.statSync(file, { bigint: true }));
    const session = {
      file,
      sessionId: 'session',
      agent: 'codex' as const,
      mtimeMs: revision.mtimeMs,
      size: revision.size,
    };
    const bounded = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
    const starts = await worker.run({ kind: 'starts', session }, 1, new AbortController().signal);
    assert.ok(bounded?.value.kind === 'metadata');
    assert.ok(starts?.value.kind === 'starts');
    assert.equal(bounded.value.entry.stats, null);
    assert.equal(starts.value.starts.starts.length, 1);

    const firstPass = { ...bounded.value.entry, starts: starts.value.starts };
    assert.deepEqual(railEnrichmentNeeds(firstPass, session), { starts: false, metadata: true });
    const expanded = await worker.run(
      {
        kind: 'metadata',
        session,
        tailBytes: RAIL_ENRICHMENT_READ_BYTES,
      },
      1,
      new AbortController().signal,
    );
    assert.ok(expanded?.value.kind === 'metadata');
    assert.ok(expanded.value.coverage);
    const accepted = withMetadataCoverage(
      { ...expanded.value.entry, starts: starts.value.starts },
      expanded.value.coverage,
    );
    assert.equal(accepted.stats, null);
    assert.equal(
      railEnrichmentNeeds(accepted, session),
      null,
      'the next enrichment pass reread an unchanged revision after the expanded read found no turn',
    );

    fs.appendFileSync(file, JSON.stringify({ type: 'ignored' }) + '\n');
    const changedRevision = revisionOf(fs.statSync(file, { bigint: true }));
    const changedSession = { ...session, mtimeMs: changedRevision.mtimeMs, size: changedRevision.size };
    const refreshed = await worker.run({ kind: 'metadata', session: changedSession }, 2, new AbortController().signal);
    const changedStarts = await worker.run(
      { kind: 'starts', session: changedSession },
      2,
      new AbortController().signal,
    );
    assert.ok(refreshed?.value.kind === 'metadata');
    assert.ok(changedStarts?.value.kind === 'starts');
    assert.deepEqual(
      railEnrichmentNeeds({ ...refreshed.value.entry, starts: changedStarts.value.starts }, changedSession),
      {
        starts: false,
        metadata: true,
      },
      'a changed revision did not become eligible for another expanded read',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a replaced selection rejects the old generation without changing the accepted session', () => {
  const accepted = { session: 'newest', cards: ['current'] };
  let drawn = accepted;
  const result = {
    generation: 1,
    revision: { size: 20, mtimeMs: 30, dev: 1, ino: 2 },
    value: { kind: 'stale' as const },
  };
  if (acceptsProgressiveResult(result, 2, { size: 20, mtimeMs: 30 })) {
    drawn = { session: 'previous', cards: ['stale'] };
  }
  assert.equal(drawn, accepted);
});

test('a cancelled worker request settles and permits a replacement request', async () => {
  const worker = new ProgressiveWorker('require("node:worker_threads").parentPort.on("message", () => {});');
  const controller = new AbortController();
  const pending = worker.run(
    { kind: 'metadata', session: { file: 'unused', agent: 'claude', sessionId: 'old', size: 0, mtimeMs: 0 } },
    1,
    controller.signal,
  );
  controller.abort();
  assert.equal(await pending, null);
  worker.stop();
});

test('cancelling catalog work keeps a concurrent selected read and its worker alive', async () => {
  const worker = new ProgressiveWorker(`
    const { parentPort } = require('node:worker_threads');
    let selected = null;
    parentPort.on('message', (message) => {
      if (message.cancel !== undefined) {
        if (selected) parentPort.postMessage({ id: selected.id, result: {
          generation: selected.generation, revision: { size: 1, mtimeMs: 1, dev: 1, ino: 1 },
          value: { kind: 'stale' },
        } });
        return;
      }
      if (message.request.kind === 'window') {
        selected = message;
      }
    });
  `);
  const catalogController = new AbortController();
  const selectionController = new AbortController();
  const session = { file: 'unused', agent: 'claude' as const, sessionId: 'selected', size: 1, mtimeMs: 1 };
  const catalog = worker.run({ kind: 'metadata', session }, 1, catalogController.signal);
  const selection = worker.run(
    {
      kind: 'window',
      input: {
        session,
        folders: [],
        children: [],
        maxTurns: 40,
        tailBytes: 1024,
      },
    },
    7,
    selectionController.signal,
  );
  catalogController.abort();
  assert.equal(await catalog, null);
  const selected = await selection;
  assert.equal(selected?.generation, 7, 'catalog cancellation stopped the selected read');
  assert.equal(selected?.value.kind, 'stale');
  worker.stop();
});

test('a window that grows during its read returns stale at the current revision', async () => {
  const directory = tempDir('panel-progressive-window-growth-');
  const file = path.join(directory, 'session.jsonl');
  fs.writeFileSync(
    file,
    opening('claude')
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const requested = revisionOf(fs.statSync(file, { bigint: true }));
  const marker = source.match(/const after = revisionOf\d*\(file\);/)?.[0];
  assert.ok(marker);
  const grownSource = source.replace(
    marker,
    `require('node:fs').appendFileSync(file, JSON.stringify({ type: 'ignored', value: 'grown' }) + '\\n'); ${marker}`,
  );
  const worker = new ProgressiveWorker(grownSource);
  try {
    const input: ProgressiveInput = {
      session: {
        file,
        sessionId: 'session',
        agent: 'claude',
        size: requested.size,
        mtimeMs: requested.mtimeMs,
        dev: requested.dev,
        ino: requested.ino,
      },
      folders: [],
      children: [],
      maxTurns: 40,
      tailBytes: 1024,
    };
    const result = await worker.run({ kind: 'window', input }, 7, new AbortController().signal);
    assert.equal(result?.value.kind, 'stale');
    assert.ok(result.revision);
    assert.equal(
      sameProgressiveRevision(result.revision, requested),
      false,
      'the stale result kept the revision from before the mutation',
    );
    assert.equal(sameProgressiveRevision(result.revision, revisionOf(fs.statSync(file, { bigint: true }))), true);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('loaded history requires an exact revision or append proof from that revision', () => {
  const previous = { size: 10, mtimeMs: 10, dev: 1, ino: 2 };
  const result: ProgressiveResult = {
    generation: 1,
    revision: previous,
    value: {
      kind: 'window',
      read: { turns: [], compactions: [], readBytes: 0, turnLimitReached: false },
      checkpoint: {} as ProgressiveCheckpoint,
      reset: true,
      appendFrom: null,
      readBytes: 0,
      retainedBytes: 0,
      checkpointBytes: 0,
      agentKey: '',
      structuralKey: '',
    },
  };
  assert.equal(preservesLoadedHistory(previous, result), true);
  result.revision = { ...previous, size: 11, mtimeMs: 11 };
  assert.equal(preservesLoadedHistory(previous, result), false);
  if (result.value.kind !== 'window') {
    throw new Error('The fixture is not a window.');
  }
  result.value.appendFrom = previous;
  assert.equal(preservesLoadedHistory(previous, result), true);
  result.value.appendFrom = { ...previous, mtimeMs: 9 };
  assert.equal(preservesLoadedHistory(previous, result), false);
});

test('catalog metadata keeps the revision that supplied its facts and survives later growth', async () => {
  const directory = tempDir('panel-progressive-metadata-growth-');
  const file = path.join(directory, 'session.jsonl');
  fs.writeFileSync(
    file,
    opening('claude')
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const requested = revisionOf(fs.statSync(file, { bigint: true }));
  const beforeMarker = source.match(/const before = revisionOf\d*\(file\);/)?.[0];
  const afterMarker = source.match(/const after = revisionOf\d*\(file\);/)?.[0];
  assert.ok(beforeMarker);
  assert.ok(afterMarker);
  const append = `require('node:fs').appendFileSync(file, JSON.stringify({ type: 'ignored', value: 'grown' }) + '\\n');`;
  const grownSource = source
    .replace(beforeMarker, `${append} ${beforeMarker}`)
    .replace(afterMarker, `${append} ${afterMarker}`);
  const worker = new ProgressiveWorker(grownSource);
  try {
    const session = {
      file,
      sessionId: 'session',
      agent: 'claude' as const,
      size: requested.size,
      mtimeMs: requested.mtimeMs,
    };
    const result = await worker.run({ kind: 'metadata', session }, 9, new AbortController().signal);
    const current = revisionOf(fs.statSync(file, { bigint: true }));
    assert.ok(result?.value.kind === 'metadata');
    assert.ok(result.revision);
    assert.equal(
      result.revision.size < current.size,
      true,
      'metadata facts were labelled with bytes appended after the read',
    );
    assert.deepEqual(
      { size: result.value.entry.size, mtimeMs: result.value.entry.mtimeMs },
      { size: result.revision.size, mtimeMs: result.revision.mtimeMs },
      'metadata facts and their source revision disagree',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('shrinkage, replacement, and same-size rewrite make a completed window stale', async () => {
  const mutations = [
    ['shrinkage', `require('node:fs').truncateSync(file, Math.max(0, before.size - 1));`],
    [
      'replacement',
      `const replacementBytes = require('node:fs').readFileSync(file); require('node:fs').unlinkSync(file); require('node:fs').writeFileSync(file, replacementBytes);`,
    ],
    [
      'same-size rewrite',
      `const rewrittenBytes = require('node:fs').readFileSync(file); require('node:fs').writeFileSync(file, rewrittenBytes); require('node:fs').utimesSync(file, new Date(before.mtimeMs + 5000), new Date(before.mtimeMs + 5000));`,
    ],
  ] as const;
  const marker = source.match(/const after = revisionOf\d*\(file\);/)?.[0];
  assert.ok(marker);
  for (const [name, mutation] of mutations) {
    const directory = tempDir(`panel-progressive-window-${name.replaceAll(' ', '-')}-`);
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(
      file,
      opening('claude')
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );
    const requested = revisionOf(fs.statSync(file, { bigint: true }));
    const worker: ProgressiveWorker = new ProgressiveWorker(source.replace(marker, `${mutation} ${marker}`));
    try {
      const input: ProgressiveInput = {
        session: {
          file,
          sessionId: 'session',
          agent: 'claude',
          size: requested.size,
          mtimeMs: requested.mtimeMs,
          dev: requested.dev,
          ino: requested.ino,
        },
        folders: [],
        children: [],
        maxTurns: 40,
        tailBytes: 1024,
      };
      const result: ProgressiveResult | null = await worker.run(
        { kind: 'window', input },
        8,
        new AbortController().signal,
      );
      assert.equal(result?.value.kind, 'stale', `${name} published a completed window`);
      assert.equal(
        result ? acceptsProgressiveResult(result, 8, requested) : false,
        false,
        `${name} retained the requested revision`,
      );
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

// A Claude print review has one originless prompt, Bash results beyond the metadata tail, a finished turn, and a stop summary.

function reviewRun(
  options: { prompt?: Record<string, unknown>; after?: object[]; middle?: object[]; hook?: boolean } = {},
): object[] {
  const calls = Array.from({ length: 40 }, (_unused, n) => [
    {
      type: 'assistant',
      timestamp: timestamp(n * 2 + 1),
      message: {
        role: 'assistant',
        id: `call-${n}`,
        model: 'claude-opus-5',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: `bash-${n}`, name: 'Bash', input: { command: `git show HEAD~${n}` } }],
      },
    },
    {
      type: 'user',
      timestamp: timestamp(n * 2 + 2),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: `bash-${n}`, content: `diff ${n} ${'x'.repeat(20 * 1024)}` }],
      },
    },
  ]);
  return [
    {
      type: 'user',
      promptId: 'review',
      timestamp: timestamp(0),
      promptSource: 'sdk',
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'text', text: 'Review the candidate commit and report' }] },
      ...options.prompt,
    },
    ...calls.slice(0, 20).flat(),
    ...(options.middle ?? []),
    ...calls.slice(20).flat(),
    {
      type: 'assistant',
      timestamp: timestamp(90),
      message: {
        role: 'assistant',
        id: 'report',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'No blocking findings.' }],
      },
    },
    ...(options.hook === false
      ? []
      : [{ type: 'system', subtype: 'stop_hook_summary', timestamp: timestamp(91), hookCount: 1 }]),
    ...(options.after ?? []),
  ];
}

const jsonLines = (records: object[]) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';

// Every subagent record has isSidechain. Its first prompt names the SDK entrypoint, and Bash results extend beyond the metadata tail.

function subagentRun(): object[] {
  const calls = Array.from({ length: 40 }, (_unused, n) => [
    {
      type: 'assistant',
      isSidechain: true,
      timestamp: timestamp(n * 2 + 1),
      message: {
        role: 'assistant',
        id: `call-${n}`,
        model: 'claude-opus-5',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: `bash-${n}`, name: 'Bash', input: { command: `git show HEAD~${n}` } }],
      },
    },
    {
      type: 'user',
      isSidechain: true,
      timestamp: timestamp(n * 2 + 2),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: `bash-${n}`, content: `diff ${n} ${'x'.repeat(20 * 1024)}` }],
      },
    },
  ]);
  return [
    {
      type: 'user',
      isSidechain: true,
      promptId: 'subagent',
      timestamp: timestamp(0),
      entrypoint: 'sdk-cli',
      message: { role: 'user', content: [{ type: 'text', text: 'Implement the fix' }] },
    },
    ...calls.flat(),
    {
      type: 'assistant',
      isSidechain: true,
      timestamp: timestamp(90),
      message: {
        role: 'assistant',
        id: 'report',
        model: 'claude-opus-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Done.' }],
      },
    },
  ];
}

// Sidechain-only records have no parent prompts. A large subagent transcript must retain its agent-run classification.

test('a large Claude subagent session files under Run by agents, not Today', async () => {
  const directory = tempDir('panel-progressive-subagent-run-');
  const worker = new ProgressiveWorker(source);
  try {
    const file = path.join(directory, 'agent-subagent.jsonl');
    fs.writeFileSync(file, jsonLines(subagentRun()));
    assert.ok(
      fs.statSync(file).size > CLAUDE_METADATA_TAIL_BYTES,
      'the fixture no longer exceeds the metadata tail the scan gates on',
    );
    const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
    const session = {
      file,
      size,
      mtimeMs,
      agent: 'claude' as const,
      sessionId: 'child-1',
      childTranscript: true as const,
    };

    const metadata = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
    assert.ok(metadata?.value.kind === 'metadata');
    const entry = metadata.value.entry;
    assert.equal(entry.agentRun, true, 'the metadata read did not answer a child transcript as an agent run');

    const starts = await worker.run(
      { kind: 'starts', session, agentRunScan: entry.agentRunScan },
      1,
      new AbortController().signal,
    );
    assert.ok(starts?.value.kind === 'starts');
    assert.equal(
      starts.value.agentRunScan,
      undefined,
      'a child transcript asked for the whole-file agent-run scan it does not need',
    );

    const enriched = withRailEnrichment(entry, starts.value.starts, starts.value.agentRunScan);
    assert.equal(
      enriched.agentRun,
      true,
      'rail enrichment overwrote the agent-run answer for a large subagent session',
    );

    const now = new Date(2026, 0, 2).getTime();
    const { buckets } = railBuckets(
      [
        {
          at: now,
          pinnedTop: false,
          current: false,
          archived: false,
          agentRun: enriched.agentRun,
        },
      ],
      now,
    );
    assert.ok(
      buckets.some((bucket) => bucket.id === 'agent'),
      'the card is not filed under Run by agents',
    );
    assert.equal(
      buckets.some((bucket) => bucket.id === 'today'),
      false,
      'the card is also filed under Today',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Read metadata, resume its cursor, and enrich the session list entry in order.
async function railEntry(
  worker: ProgressiveWorker,
  file: string,
  previous?: DerivedTitleEntry,
): Promise<DerivedTitleEntry> {
  const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
  const session = { file, size, mtimeMs, agent: 'claude' as const, sessionId: 'session' };
  const metadata = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
  assert.ok(metadata?.value.kind === 'metadata');
  const entry = carryAgentRunScan(previous, metadata.value.entry);
  const starts = await worker.run(
    { kind: 'starts', session, agentRunScan: entry.agentRunScan },
    1,
    new AbortController().signal,
  );
  assert.ok(starts?.value.kind === 'starts');
  return withRailEnrichment(entry, starts.value.starts, starts.value.agentRunScan);
}

test('a review run larger than the metadata tail files under Run by agents', async () => {
  const directory = tempDir('panel-progressive-agent-run-');
  const worker = new ProgressiveWorker(source);
  try {
    const write = (name: string, records: object[]) => {
      const file = path.join(directory, name);
      fs.writeFileSync(file, jsonLines(records));
      return file;
    };
    const reported = write('reported.jsonl', reviewRun());
    assert.ok(fs.statSync(reported).size > 512 * 1024, 'the fixture no longer exceeds the metadata tail and head');
    const entry = await railEntry(worker, reported);
    assert.equal(entry.agentRun, true, 'the reported review run is filed under a day');
    const compacted = await railEntry(
      worker,
      write(
        'compacted.jsonl',
        reviewRun({ middle: [{ type: 'system', subtype: 'compact_boundary', timestamp: timestamp(41) }] }),
      ),
    );
    assert.equal(compacted.agentRun, true, 'a review run that compacted is filed under a day');
    const editor = (entrypoint: string) =>
      reviewRun({ prompt: { entrypoint, promptSource: undefined, version: '2.1.195' }, hook: false });
    assert.equal(
      (await railEntry(worker, write('sdk.jsonl', editor('sdk-cli')))).agentRun,
      true,
      'a large single-prompt run from an SDK caller is filed under a day',
    );

    const person: [string, string][] = [
      ['a large single-prompt editor session with no origin', write('editor.jsonl', editor('claude-vscode'))],
      ['a prompt with a human origin', write('human.jsonl', reviewRun({ prompt: { origin: { kind: 'human' } } }))],
      [
        'a local command record',
        write(
          'local.jsonl',
          reviewRun({ after: [{ type: 'system', subtype: 'local_command', timestamp: timestamp(92) }] }),
        ),
      ],
      [
        'an unknown system record',
        write(
          'unknown.jsonl',
          reviewRun({ after: [{ type: 'system', subtype: 'a_later_kind', timestamp: timestamp(92) }] }),
        ),
      ],
      // Place a human-origin prompt outside the SDK-only exception and outside the head and tail windows.

      [
        'a human-origin prompt outside the head and the tail',
        write(
          'middle.jsonl',
          reviewRun({
            middle: [
              {
                type: 'user',
                promptId: 'second',
                timestamp: timestamp(41),
                origin: { kind: 'human' },
                message: { role: 'user', content: [{ type: 'text', text: 'also check the docs' }] },
              },
            ],
          }),
        ),
      ],
    ];
    for (const [what, file] of person) {
      assert.equal((await railEntry(worker, file)).agentRun, false, `${what} was not read as a person`);
    }
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('an agent-run scan whose transcript grew while it ran keeps its cursor', async () => {
  const directory = tempDir('panel-progressive-agent-run-grown-');
  const worker = new ProgressiveWorker(source);
  try {
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(file, jsonLines(reviewRun()));
    const before = revisionOf(fs.statSync(file, { bigint: true }));
    const session = {
      file,
      size: before.size,
      mtimeMs: before.mtimeMs,
      agent: 'claude' as const,
      sessionId: 'session',
    };
    const metadata = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
    assert.ok(metadata?.value.kind === 'metadata');
    const entry = metadata.value.entry;
    const scan = scanForAgentRun(file, before.size);

    // Claude Code appends a record while the scan runs, so the whole read comes back stale.
    fs.appendFileSync(file, jsonLines([{ type: 'system', subtype: 'turn_duration', timestamp: timestamp(93) }]));
    const grown = revisionOf(fs.statSync(file, { bigint: true }));
    const kept = scanKeptThroughGrowth({ kind: 'starts', agentRunScan: scan }, before, grown);
    assert.deepEqual(kept, scan, 'a scan whose transcript only grew lost its cursor');
    // A Windows file id can exceed 2^53, where adding one leaves the number unchanged.
    assert.equal(
      scanKeptThroughGrowth({ kind: 'starts', agentRunScan: scan }, before, { ...grown, dev: `${grown.dev}1` }),
      undefined,
      'a scan of a replaced transcript kept its cursor',
    );
    assert.equal(
      scanKeptThroughGrowth({ kind: 'starts', agentRunScan: scan }, before, { ...grown, size: before.size - 1 }),
      undefined,
      'a scan of a transcript that shrank kept its cursor',
    );
    const held = withAgentRunScanProgress(entry, scan);
    assert.ok(held);
    assert.equal(held.agentRun, entry.agentRun);
    assert.equal(held.starts, entry.starts);
    assert.equal(
      withAgentRunScanProgress(held, { ...scan, bytes: scan.bytes - 1 }),
      null,
      'an older scan moved a newer cursor back',
    );

    // Corrupt the first record so an accidental restart produces a different person classification.
    const text = fs.readFileSync(file, 'utf8');
    const firstLine = text.indexOf('\n');
    fs.writeFileSync(file, '#'.repeat(firstLine) + text.slice(firstLine));
    assert.equal(
      (await railEntry(worker, file, held)).agentRun,
      true,
      'the next pass read the transcript again from the start',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('rail enrichment resumes after an append between starts and expanded metadata', async () => {
  const directory = tempDir('panel-progressive-agent-run-between-');
  const worker = new ProgressiveWorker(source);
  try {
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(file, jsonLines(reviewRun()));
    const before = revisionOf(fs.statSync(file, { bigint: true }));
    const session = {
      file,
      size: before.size,
      mtimeMs: before.mtimeMs,
      agent: 'claude' as const,
      sessionId: 'session',
    };
    const metadata = await worker.run({ kind: 'metadata', session }, 1, new AbortController().signal);
    assert.ok(metadata?.value.kind === 'metadata');
    const starts = await worker.run({ kind: 'starts', session }, 1, new AbortController().signal);
    assert.ok(starts?.value.kind === 'starts');
    const accepted = withRailEnrichment(metadata.value.entry, starts.value.starts, starts.value.agentRunScan);
    assert.equal(accepted.agentRunScan?.bytes, session.size);

    fs.appendFileSync(file, jsonLines([{ type: 'system', subtype: 'turn_duration', timestamp: timestamp(93) }]));
    const expanded = await worker.run(
      { kind: 'metadata', session, tailBytes: RAIL_ENRICHMENT_READ_BYTES },
      1,
      new AbortController().signal,
    );
    assert.ok(expanded);
    assert.equal(
      acceptsProgressiveResult(expanded, 2, fs.statSync(file)),
      false,
      'the fixture did not reject the metadata request after the intervening append',
    );

    const text = fs.readFileSync(file, 'utf8');
    const firstLine = text.indexOf('\n');
    fs.writeFileSync(
      file,
      '#'.repeat(firstLine) +
        text.slice(firstLine) +
        jsonLines([{ type: 'system', subtype: 'turn_duration', timestamp: timestamp(94) }]),
    );
    const resumed = scanForAgentRun(file, fs.statSync(file).size, accepted.agentRunScan);
    assert.equal(resumed.bytes > session.size, true);
    assert.equal(resumed.person, false, 'the next scan restarted at byte zero after metadata was rejected');
    assert.equal(
      scanForAgentRun(file, fs.statSync(file).size).person,
      true,
      'the fixture cannot distinguish a resumed scan from a whole-file scan',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the agent-run scan resumes from its stored cursor and stops reading a person', async () => {
  const directory = tempDir('panel-progressive-agent-run-resume-');
  const worker = new ProgressiveWorker(source);
  try {
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(file, jsonLines(reviewRun()));
    const cache = path.join(directory, 'cache.json');
    const first = await railEntry(worker, file);
    assert.equal(first.agentRun, true);
    const firstScan = first.agentRunScan;
    assert.ok(firstScan);
    saveDerivedCache(cache, [[file, first]], [], [], undefined, undefined, [], () => 'claude');
    const stored = loadDerivedCache(cache, { agentOf: () => 'claude' }).titles.get(file);
    assert.deepEqual(stored?.agentRunScan, first.agentRunScan, 'the scan cursor does not survive the derived cache');

    // Corrupt the first record so an accidental restart produces a different person classification.
    const text = fs.readFileSync(file, 'utf8');
    const firstLine = text.indexOf('\n');
    fs.writeFileSync(
      file,
      '#'.repeat(firstLine) +
        text.slice(firstLine) +
        jsonLines([{ type: 'system', subtype: 'turn_duration', timestamp: timestamp(93) }]),
    );
    const appended = await railEntry(worker, file, stored);
    assert.equal(appended.agentRun, true, 'a run answer read more than the appended bytes');

    // An originless SDK prompt does not establish human activity. A queued follow-up does, because it records an attached reader's submission.

    fs.appendFileSync(
      file,
      jsonLines([
        {
          type: 'attachment',
          timestamp: timestamp(94),
          attachment: {
            type: 'queued_command',
            timestamp: timestamp(94),
            commandMode: 'prompt',
            prompt: [{ type: 'text', text: 'and the tests' }],
          },
        },
      ]),
    );
    const prompted = await railEntry(worker, file, appended);
    assert.equal(prompted.agentRun, false, 'a follow-up queued while the agent worked did not make it a person');
    assert.equal(prompted.agentRunScan?.person, true);
    const held = prompted.agentRunScan;
    assert.ok(held);
    assert.equal(
      scanForAgentRun(path.join(directory, 'missing.jsonl'), Number.MAX_SAFE_INTEGER, held),
      held,
      'a person answer read the file again',
    );

    // A file that shrank is read from the start.
    const shrunk = jsonLines(reviewRun()).slice(0, 300 * 1024);
    fs.writeFileSync(file, shrunk.slice(0, shrunk.lastIndexOf('\n') + 1));
    const { size } = revisionOf(fs.statSync(file, { bigint: true }));
    const rewritten = scanForAgentRun(file, size, { ...firstScan, bytes: size + 1 });
    assert.equal(rewritten.bytes, size);
    assert.equal(rewritten.prompts, 1);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a human-origin typed prompt appended after a stored run turns it into a final person', async () => {
  const directory = tempDir('panel-progressive-agent-run-human-append-');
  const worker = new ProgressiveWorker(source);
  try {
    const file = path.join(directory, 'session.jsonl');
    fs.writeFileSync(file, jsonLines(reviewRun()));
    const first = await railEntry(worker, file);
    assert.equal(first.agentRun, true);

    // A human-origin prompt changes the stored agent-run classification even after the initial scan.

    fs.appendFileSync(
      file,
      jsonLines([
        {
          type: 'user',
          promptId: 'second',
          timestamp: timestamp(93),
          entrypoint: 'sdk-cli',
          origin: { kind: 'human' },
          message: { role: 'user', content: [{ type: 'text', text: 'also check the docs' }] },
        },
      ]),
    );
    const appended = await railEntry(worker, file, first);
    assert.equal(
      appended.agentRun,
      false,
      'a human-origin prompt appended after a stored run was not read as a person',
    );
    assert.equal(
      appended.agentRunScan?.person,
      true,
      'the scan did not lock a human-origin prompt as a final person sign',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the metadata read names a Claude session by one first prompt as it grows past the tail window', async () => {
  const directory = tempDir('panel-progressive-session-name-');
  const file = path.join(directory, 'session.jsonl');
  const prompt = (text: string, at: number) => ({
    type: 'user',
    timestamp: timestamp(at),
    message: { role: 'user', content: [{ type: 'text', text }] },
  });
  const answer = (at: number) => ({
    type: 'assistant',
    timestamp: timestamp(at),
    message: {
      role: 'assistant',
      id: `a${at}`,
      model: 'claude-opus-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Done.' }],
    },
  });
  const append = (records: object[]) =>
    fs.appendFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const tailBytes = 4096;
  const worker = new ProgressiveWorker(source);
  const read = async () => {
    const { size, mtimeMs } = revisionOf(fs.statSync(file, { bigint: true }));
    const result = await worker.run(
      { kind: 'metadata', session: { file, size, mtimeMs, agent: 'claude', sessionId: 'session' }, tailBytes },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'metadata');
    return result.value.entry;
  };
  try {
    append([prompt('rename the rail rows', 0), answer(1)]);
    const small = await read();
    assert.deepEqual([small.label, small.nameSource, small.nameAt], ['rename the rail rows', 'prompt', 0]);
    assert.ok(small.headKey, 'a read of the whole file names its first record');
    for (let n = 1; n <= 30; n++) {
      append([prompt(`follow-up ${n} ${'x'.repeat(300)}`, n * 2), answer(n * 2 + 1)]);
    }
    assert.ok(fs.statSync(file).size > tailBytes, 'the fixture no longer grows past the tail window');
    const grown = await read();
    assert.deepEqual(
      [grown.label, grown.nameSource, grown.headKey],
      ['rename the rail rows', 'prompt', small.headKey],
      'a file larger than the tail reads its first prompt from the head',
    );
    const before = fs.statSync(file).size;
    append([{ type: 'ai-title', aiTitle: 'Rail row names', sessionId: 'session' }, prompt('more', 90), answer(91)]);
    const titled = await read();
    assert.deepEqual(
      [titled.label, titled.nameSource, titled.nameAt, titled.headKey],
      ['Rail row names', 'generated', before, small.headKey],
    );
    const parsed = readClaudeSessionIncremental(file, 'session', undefined, { tailBytes })?.read?.turns.at(-1);
    assert.equal(
      parsed?.sessionTitleAt,
      titled.nameAt,
      'the parse and the metadata read place one record at two offsets',
    );
    fs.writeFileSync(
      file,
      [prompt('another session', 0), answer(1)].map((record) => JSON.stringify(record)).join('\n') + '\n',
    );
    assert.notEqual((await read()).headKey, small.headKey, 'a replaced transcript keeps the first fingerprint');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A parent at the reference limit retains its cached child links across restart without rereading the parent.

test('an orchestrator parent past the per-file reference limit stays cached across a restart', async () => {
  const directory = tempDir('panel-progressive-claude-dispatches-');
  const file = path.join(directory, 'parent.jsonl');
  const results = Math.floor(MAX_CLAUDE_CHILD_REFERENCES_PER_FILE / MAX_CLAUDE_DISPATCH_RECEIPTS_PER_RESULT) + 1;
  const records = Array.from({ length: results }, (_unused, result) => {
    const ids = Array.from(
      { length: MAX_CLAUDE_DISPATCH_RECEIPTS_PER_RESULT },
      (_id, at) =>
        `${(result * MAX_CLAUDE_DISPATCH_RECEIPTS_PER_RESULT + at).toString(16).padStart(8, '0')}-1111-1111-1111-111111111111`,
    );
    const command = ids.map((_id, at) => `python dispatch.py --arc-dispatch ${at}.md`).join(' && ');
    const output = ids
      .map((id) => `ARC_DISPATCH_SESSION=${JSON.stringify({ agent: 'claude', session_id: id })}`)
      .join('\n');
    return claudeDispatchTranscript(command, output, `dispatch-${result}`);
  }).flat();
  fs.writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const parents = [{ agent: 'claude' as const, file, sessionId: 'parent', mtimeMs: stat.mtimeMs, size: stat.size }];
  const counted =
    `const countedFs = require('node:fs'); const countedOpen = countedFs.openSync;
    const countedRead = countedFs.readSync; const countedFiles = new Map(); let parentReads = 0;
    countedFs.openSync = function (file, ...args) { const fd = countedOpen.call(this, file, ...args);
      countedFiles.set(fd, String(file)); return fd; };
    countedFs.readSync = function (fd, ...args) { const count = countedRead.call(this, fd, ...args);
      if (count > 0 && String(countedFiles.get(fd)).endsWith('parent.jsonl')) parentReads++; return count; };
    const countedPort = require('node:worker_threads').parentPort;
    const countedPost = countedPort.postMessage;
    countedPort.postMessage = function (message) { if (message.result) Object.assign(message.result,
      { parentReads }); return countedPost.call(this, message); };` + source;
  const request = { kind: 'claude-children' as const, parents, repositoryRoots: [directory] };
  const worker = new ProgressiveWorker(counted);
  const restarted = new ProgressiveWorker(counted);
  try {
    let first: ProgressiveResult | null | undefined;
    for (let pass = 0; pass < 30; pass++) {
      first = await worker.run(request, pass, new AbortController().signal);
      if (first?.value.kind === 'claude-children') break;
    }
    assert.ok(first?.value.kind === 'claude-children');
    assert.ok((first as typeof first & { parentReads: number }).parentReads > 0, 'the first discovery read no parent');
    // The scan's own references, before the catalog resolves each dispatch to a file.
    const linked = (entries: typeof first.value.referenceEntries) => entries.map(([, entry]) => entry.references);
    assert.equal(
      linked(first.value.referenceEntries)[0]?.length,
      MAX_CLAUDE_CHILD_REFERENCES_PER_FILE,
      'the parent linked no dispatches',
    );
    const cacheFile = path.join(directory, 'cache.json');
    saveDerivedCache(cacheFile, [], first.value.referenceEntries);
    const restored = loadDerivedCache(cacheFile).claudeChildReferences;
    assert.equal(restored.size, 1, 'the derived session cache dropped the orchestrator parent');
    const again = await completeDiscovery(
      restarted,
      { ...request, referenceEntries: [...restored] },
      1,
      new AbortController().signal,
    );
    assert.ok(again?.value.kind === 'claude-children');
    assert.equal((again as typeof again & { parentReads: number }).parentReads, 0, 'the restart read the parent again');
    assert.deepEqual(
      linked(again.value.referenceEntries),
      linked(first.value.referenceEntries),
      'the restart linked other children',
    );
  } finally {
    worker.stop();
    restarted.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Codex dispatched facts survive old parent caches, late catalog arrival and native descendant growth', async () => {
  const directory = tempDir('codex-dispatched-facts-');
  const childId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const childFile = path.join(directory, `${childId}.jsonl`);
  const nativeFile = path.join(directory, 'native.jsonl');
  const parentFile = path.join(directory, 'parent.jsonl');
  fs.writeFileSync(
    parentFile,
    claudeDispatchTranscript(
      'python launch.py --arc-dispatch',
      `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${childId}"}`,
    )
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  const records = (id: string, output: number) => [
    {
      type: 'session_meta',
      timestamp: timestamp(0),
      payload: { id, cwd: directory, source: 'exec', model_provider: 'openai' },
    },
    { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: id } },
    { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: id, model: 'gpt-6-sol' } },
    { type: 'event_msg', timestamp: timestamp(2), payload: { type: 'user_message', message: 'work' } },
    {
      type: 'event_msg',
      timestamp: timestamp(3),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
          total_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
          model_context_window: 258400,
        },
      },
    },
    { type: 'event_msg', timestamp: timestamp(4), payload: { type: 'task_complete', turn_id: id } },
  ];
  const write = (file: string, entries: unknown[]) =>
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  write(childFile, records(childId, 3));
  fs.utimesSync(childFile, 100, 100);
  const nativeRecords = records('native', 5);
  (nativeRecords[0].payload as any).parent_thread_id = childId;
  write(nativeFile, nativeRecords);
  fs.utimesSync(nativeFile, 100, 100);
  const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
    file,
    sessionId,
    agent,
    size: fs.statSync(file).size,
    mtimeMs: fs.statSync(file).mtimeMs,
  });
  const parent = session(parentFile, 'parent', 'claude');
  const child = session(childFile, childId, 'codex');
  const native = {
    file: nativeFile,
    threadId: 'native',
    parentThreadId: childId,
    agentPath: '/native',
    openedAt: 0,
    startedAt: 0,
    threadSource: 'subagent',
    backgroundReview: false,
  };
  let worker = new ProgressiveWorker(source);
  try {
    const request = {
      kind: 'claude-children' as const,
      parents: [parent],
      catalog: [parent],
      codexChildren: [native],
      repositoryRoots: [directory],
      referenceEntries: [
        [
          parentFile,
          {
            parserVersion: 12,
            source: 'claude' as const,
            complete: true,
            sessionId: 'parent',
            childTranscript: false,
            size: parent.size,
            mtimeMs: parent.mtimeMs,
            dev: fs.statSync(parentFile).dev,
            ino: fs.statSync(parentFile).ino,
            references: [],
          },
        ],
      ] as Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]>,
    };
    const missing = await completeDiscovery(worker, request, 1, new AbortController().signal);
    assert.ok(missing?.value.kind === 'claude-children');
    assert.deepEqual(missing.value.references, []);
    assert.equal(missing.value.referenceEntries[0][1].references.length, 1);
    const cache = path.join(directory, 'cache.json');
    saveDerivedCache(cache, [], missing.value.referenceEntries);
    worker.stop();
    worker = new ProgressiveWorker(source);
    const found = await completeDiscovery(
      worker,
      { ...request, catalog: [parent, child], referenceEntries: [...loadDerivedCache(cache).claudeChildReferences] },
      1,
      new AbortController().signal,
    );
    assert.ok(found?.value.kind === 'claude-children');
    const facts = found.value.dispatchFacts[0];
    assert.equal(facts.spend.found, true);
    assert.equal(
      facts.spend.models.reduce((sum, model) => sum + model.usage.output, 0),
      8,
    );
    assert.equal(facts.startedAt, Date.parse(timestamp(1)));
    assert.equal(facts.person, false);
    const changedNativeRecords = records('native', 9);
    (changedNativeRecords[0].payload as any).parent_thread_id = childId;
    write(nativeFile, changedNativeRecords);
    fs.utimesSync(nativeFile, 101, 101);
    const changed = await completeDiscovery(
      worker,
      { ...request, catalog: [parent, child] },
      1,
      new AbortController().signal,
    );
    assert.ok(changed?.value.kind === 'claude-children');
    assert.equal(
      changed.value.dispatchFacts[0].spend.models.reduce((sum, model) => sum + model.usage.output, 0),
      12,
    );
    fs.appendFileSync(
      childFile,
      [
        { type: 'event_msg', timestamp: timestamp(5), payload: { type: 'task_started', turn_id: 'reader' } },
        { type: 'event_msg', timestamp: timestamp(6), payload: { type: 'user_message', message: 'please continue' } },
      ]
        .map((entry) => JSON.stringify(entry) + '\n')
        .join(''),
    );
    const person = await completeDiscovery(
      worker,
      { ...request, catalog: [parent, session(childFile, childId, 'codex')] },
      1,
      new AbortController().signal,
    );
    assert.ok(person?.value.kind === 'claude-children');
    assert.equal(person.value.dispatchFacts[0].person, false, 'a headless continuation retains agent ownership');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['claude', 'codex'] as const)(
  'recent completed Codex figures hydrate through bounded slices under a %s parent',
  async (agent) => {
    const directory = tempDir('codex-dispatch-completion-');
    const id = 'aaaaaaaa-1111-1111-1111-111111111111';
    const parentFile = path.join(directory, 'parent.jsonl');
    const childFile = path.join(directory, id + '.jsonl');
    const clock = path.join(directory, 'clock');
    const line = (type: string, second: number, payload: object) =>
      JSON.stringify({ type, timestamp: timestamp(second), payload }) + '\n';
    const receipt = `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${id}"}`;
    fs.writeFileSync(
      parentFile,
      agent === 'claude'
        ? claudeDispatchTranscript('python child.py --arc-dispatch', receipt)
            .map((r) => JSON.stringify(r) + '\n')
            .join('')
        : line('session_meta', 0, { id: 'parent', cwd: directory, source: 'cli' }) +
            line('event_msg', 1, { type: 'task_started', turn_id: 'launch' }) +
            line('turn_context', 2, { turn_id: 'launch' }) +
            line('event_msg', 2, { type: 'user_message', message: 'review' }) +
            line('event_msg', 3, {
              type: 'item_completed',
              item: {
                type: 'CommandExecution',
                id: 'launch',
                status: 'completed',
                exit_code: 0,
                parsed_cmd: [{ type: 'unknown', cmd: 'python child.py --arc-dispatch' }],
                stdout: receipt,
              },
            }) +
            line('event_msg', 4, { type: 'task_complete', turn_id: 'launch' }),
    );
    const records =
      line('session_meta', 0, { id, cwd: directory, source: 'exec', model_provider: 'openai' }) +
      line('event_msg', 1, { type: 'task_started', turn_id: 'work' }) +
      line('turn_context', 2, { turn_id: 'work', model: 'gpt-6.1-sol', effort: 'high' }) +
      line('event_msg', 2, { type: 'user_message', message: 'work' }) +
      line('response_item', 3, {
        type: 'function_call',
        call_id: 'tool',
        name: 'exec_command',
        arguments: '{"cmd":"echo ok"}',
      }) +
      line('event_msg', 3, { type: 'agent_message', message: 'x'.repeat(700 * 1024) }) +
      line('event_msg', 4, {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
          total_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
          model_context_window: 258400,
        },
      });
    const end = line('event_msg', 5, { type: 'task_complete', turn_id: 'work' });
    fs.writeFileSync(childFile, records + end);
    const modified = fs.statSync(childFile).mtimeMs;
    fs.writeFileSync(clock, String(modified + 5 * 60_000));
    const counted = `const f = require('node:fs'); let whole = 0, forward = 0; const o = f.openSync, r = f.readSync; const files = new Map();
    f.openSync = function(p, ...a) { const fd = o.call(this,p,...a); files.set(fd,String(p)); return fd; };
    f.readSync = function(fd,b,off,len,pos) { if(files.get(fd) === ${JSON.stringify(childFile)}) { if(len > 262144) whole++; if(len === 262144) forward++; } return r.call(this,fd,b,off,len,pos); };
    const port = require('node:worker_threads').parentPort, post = port.postMessage; port.postMessage = function(m) { if(m.result) Object.assign(m.result,{whole,forward}); return post.call(this,m); };`;
    const workerSource =
      'performance.now=()=>0;' +
      counted +
      source +
      `\nDate.now = () => Number(require('node:fs').readFileSync(${JSON.stringify(clock)}, 'utf8'));`;
    let worker = new ProgressiveWorker(workerSource);
    const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
      file,
      sessionId,
      agent,
      size: fs.statSync(file).size,
      mtimeMs: fs.statSync(file).mtimeMs,
    });
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [session(parentFile, 'parent', agent)],
      catalog: [session(parentFile, 'parent', agent), session(childFile, id, 'codex')],
      repositoryRoots: [directory],
      discoveryBytes: DISCOVERY_BYTES,
    });
    const read = async () => {
      const result = await worker.run(request(), 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children');
      const counted = result as typeof result & { whole: number; forward: number };
      return { value: result.value, whole: counted.whole, forward: counted.forward };
    };
    try {
      const first = await read();
      assert.equal(first.value.dispatchFacts[0].spend.found, false);
      assert.equal(first.value.continuation, true);
      assert.equal(first.whole, 0);
      assert.equal(first.value.dispatchFacts[0].refreshAt, modified + 3_600_000);
      let result = first;
      for (let i = 0; i < 8 && result.value.continuation; i++) result = await read();
      const facts = result.value.dispatchFacts[0];
      assert.equal(facts.spend.found, true);
      assert.equal(facts.spend.models[0].model, 'gpt-6.1-sol');
      assert.equal(facts.spend.effort, 'high');
      assert.equal(facts.startedAt, Date.parse(timestamp(1)));
      assert.equal(facts.endedAt, Date.parse(timestamp(5)));
      assert.equal(facts.toolUses, 1);
      assert.equal(facts.refreshAt, null);
      assert.equal(facts.spend.models[0].usage.output, 3);
      assert.ok((estimateCost(facts.spend.models[0].usage, 'gpt-6.1-sol', 'openai') ?? 0) > 0);
      const again = await read();
      assert.equal(again.whole, result.whole);
      assert.equal(again.forward, result.forward);
      const replacement = path.join(directory, 'replacement.jsonl');
      fs.writeFileSync(replacement, records + end);
      fs.renameSync(replacement, childFile);
      result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, false);
      assert.equal(result.value.continuation, true, 'direct large replacement continues from its reset cursor');
      for (let i = 0; i < 8 && result.value.continuation; i++) result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, true, 'direct large replacement reaches completed EOF');
      // Append revokes the completed EOF even when its start lies outside the tail.
      fs.appendFileSync(childFile, line('event_msg', 6, { type: 'task_started', turn_id: 'next' }));
      result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, false);
      assert.equal(result.whole, again.whole);
      // An unchanged unknown record hydrates once at its deadline.
      fs.writeFileSync(clock, String(fs.statSync(childFile).mtimeMs + 3_600_001));
      result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.unfinished, true);
      assert.equal(result.value.dispatchFacts[0].spend.artifacts?.complete, false);
      const quiet = await read();
      assert.equal(quiet.whole, result.whole);
      worker.stop();
      worker = new ProgressiveWorker(workerSource);
      fs.writeFileSync(childFile, records + end);
      fs.writeFileSync(clock, String(fs.statSync(childFile).mtimeMs + 300_000));
      result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, false);
      for (let i = 0; i < 8 && result.value.continuation; i++) result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, true);
      const stableSize = fs.statSync(childFile).size;
      const changedAt = fs.statSync(childFile).mtimeMs + 10;
      fs.writeFileSync(
        childFile,
        (records + end).replace('"type":"task_complete","turn_id":"work"', '"type":"task_complete","turn_id":"evil"'),
      );
      fs.utimesSync(childFile, changedAt / 1000, changedAt / 1000);
      assert.equal(fs.statSync(childFile).size, stableSize);
      result = await read();
      for (let i = 0; i < 8 && result.value.continuation; i++) result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, false, 'same-size rewrites reset completion');
      fs.writeFileSync(childFile, records.slice(0, records.indexOf('\n') + 1));
      result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, false, 'shrink resets completion');
      fs.unlinkSync(childFile);
      fs.writeFileSync(childFile, records + end);
      result = await read();
      for (let i = 0; i < 8 && result.value.continuation; i++) result = await read();
      assert.equal(result.value.dispatchFacts[0].spend.found, true, 'replacement rebuilds completion');
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('rejected dispatch terminals keep whole spend unread until quiet and source changes reject publication', async () => {
  const directory = tempDir('dispatch-rejected-completion-');
  const id = 'aaaaaaaa-1111-1111-1111-111111111111';
  const parentFile = path.join(directory, 'parent.jsonl'),
    childFile = path.join(directory, id + '.jsonl');
  const clock = path.join(directory, 'clock'),
    mutate = path.join(directory, 'mutate');
  const record = (type: string, second: number, payload: object) =>
    JSON.stringify({ type, timestamp: timestamp(second), payload }) + '\n';
  const event = (type: string, second: number, extra: object = {}) => record('event_msg', second, { type, ...extra });
  const opening = record('session_meta', 0, { id, cwd: directory, source: 'exec' });
  const start = event('task_started', 1, { turn_id: 'work' }),
    end = event('task_complete', 4, { turn_id: 'work' });
  fs.writeFileSync(
    parentFile,
    claudeDispatchTranscript(
      'python child.py --arc-dispatch',
      `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${id}"}`,
    )
      .map((r) => JSON.stringify(r) + '\n')
      .join(''),
  );
  const declaration = source.indexOf('function readCodexDispatchedSpendQuantum(');
  assert.ok(declaration >= 0);
  const body = source.indexOf('{', declaration);
  const instrumented =
    source.slice(0, body + 1) +
    `\nwholeSpend++; if (f.existsSync(${JSON.stringify(mutate)}) && f.readFileSync(${JSON.stringify(mutate)}, 'utf8') === 'hydrate') f.appendFileSync(${JSON.stringify(childFile)}, ' ');\n` +
    source.slice(body + 1);
  const prefix = `const f = require('node:fs'); let wholeSpend = 0; const terminalNativeRead = f.readSync, terminalNativeOpen = f.openSync; const files = new Map();
    f.openSync = function(p,...a) { const fd = terminalNativeOpen.call(this,p,...a); files.set(fd,String(p)); return fd; };
    f.readSync = function(fd,...a) { const n = terminalNativeRead.call(this,fd,...a); if (files.get(fd) === ${JSON.stringify(childFile)} && a[2] === 262144 && f.existsSync(${JSON.stringify(mutate)})) f.appendFileSync(${JSON.stringify(childFile)}, ' '); return n; };
    const port = require('node:worker_threads').parentPort, post = port.postMessage;
    port.postMessage = function(m) { if(m.result) m.result.wholeSpend = wholeSpend; return post.call(this,m); };`;
  const workerSource =
    'performance.now=()=>0;' +
    prefix +
    instrumented +
    `\nDate.now = () => Number(f.readFileSync(${JSON.stringify(clock)}, 'utf8'));`;
  const session = (file: string, sessionId: string) => ({
    file,
    sessionId,
    agent: file === childFile ? ('codex' as const) : ('claude' as const),
    size: fs.statSync(file).size,
    mtimeMs: fs.statSync(file).mtimeMs,
  });
  const cases = [
    opening + end,
    opening + start + event('task_complete', 4, { turn_id: 'other' }),
    opening + start + start + end,
    opening + start + end + event('user_message', 5, { message: 'more' }),
    opening + start + end + event('token_count', 5),
    opening + start + end + record('turn_context', 5, { turn_id: 'work' }),
    opening + event('task_started', 1, { turn_id: 'work', started_at: Date.parse(timestamp(-100)) }) + end,
    opening + start + record('turn_context', 2, { turn_id: 'work', current_date: '2025-12-01' }) + end,
    record('session_meta', 0, { id: 'foreign' }) + start + end,
    opening + record('session_meta', 0, { id: 'foreign' }) + start + end,
    opening + start + record('session_meta', 2, { id: 'foreign' }) + record('session_meta', 3, { id }) + end,
    opening + JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'work' } }) + '\n' + end,
    opening + start + end + '{',
    opening + start + 'broken\n' + end,
    opening + start + end + 'null\n' + event('task_started', 5, { turn_id: 'next' }),
    opening + start + 'x'.repeat(1024 * 1024 + 1) + '\n' + end,
    opening +
      Array.from({ length: 65 }, (_, i) => event('task_started', 1, { turn_id: String(i) })).join('') +
      event('task_complete', 4, { turn_id: '64' }),
  ];
  try {
    for (const bytes of cases) {
      fs.writeFileSync(childFile, bytes);
      fs.writeFileSync(clock, String(fs.statSync(childFile).mtimeMs + 300_000));
      const worker = new ProgressiveWorker(workerSource);
      const request = () => ({
        kind: 'claude-children' as const,
        parents: [session(parentFile, 'parent')],
        catalog: [session(parentFile, 'parent'), session(childFile, id)],
        repositoryRoots: [directory],
        discoveryBytes: DISCOVERY_BYTES,
      });
      try {
        let result;
        for (let i = 0; i < 10; i++) {
          result = await worker.run(request(), 1, new AbortController().signal);
          assert.ok(result?.value.kind === 'claude-children');
          if (!result.value.continuation) break;
        }
        assert.ok(result?.value.kind === 'claude-children');
        assert.equal(result.value.dispatchFacts[0].spend.found, false);
        assert.equal((result as typeof result & { wholeSpend: number }).wholeSpend, 0);
      } finally {
        worker.stop();
      }
    }
    for (const change of ['scan', 'hydrate']) {
      fs.writeFileSync(
        childFile,
        opening +
          start +
          (change === 'scan' ? event('agent_message', 2, { message: 'x'.repeat(300 * 1024) }) : '') +
          end,
      );
      fs.writeFileSync(clock, String(fs.statSync(childFile).mtimeMs + 300_000));
      fs.writeFileSync(mutate, change);
      const worker = new ProgressiveWorker(workerSource);
      try {
        const result = await worker.run(
          {
            kind: 'claude-children',
            parents: [session(parentFile, 'parent')],
            catalog: [session(parentFile, 'parent'), session(childFile, id)],
            repositoryRoots: [directory],
            discoveryBytes: DISCOVERY_BYTES,
          },
          1,
          new AbortController().signal,
        );
        assert.ok(result?.value.kind === 'claude-children', change);
        assert.equal(result.value.references.length, 1, 'dispatch growth removed launch ownership');
        assert.equal(result.value.dispatchFacts[0].spend.partial, true, 'dispatch growth claimed complete spend');
        assert.equal(result.value.continuation, true, 'dispatch growth lost its retry');
      } finally {
        worker.stop();
        fs.unlinkSync(mutate);
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['large-opening', 'copied-before', 'copied-after'])(
  'an opening-only dispatched Codex child retains launch ownership across delayed prompts and copied turns (%s)',
  async (shape) => {
    const directory = tempDir('codex-delayed-launch-person-');
    const id = 'aaaaaaaa-1111-1111-1111-111111111111';
    const parentFile = path.join(directory, 'parent.jsonl');
    const childFile = path.join(directory, id + '.jsonl');
    const clock = path.join(directory, 'clock');
    const record = (type: string, second: number, payload: object) =>
      JSON.stringify({ type, timestamp: timestamp(second), payload }) + '\n';
    fs.writeFileSync(clock, String(Date.parse(timestamp(10))));
    fs.writeFileSync(
      parentFile,
      claudeDispatchTranscript(
        'python launch.py --arc-dispatch',
        `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${id}"}`,
      )
        .map((record) => JSON.stringify(record) + '\n')
        .join(''),
    );
    fs.writeFileSync(
      childFile,
      record('session_meta', 0, { id, cwd: directory, source: shape === 'large-opening' ? 'exec' : 'cli' }) +
        (shape === 'large-opening' ? record('turn_context', 0, { instructions: 'x'.repeat(300 * 1024) }) : '') +
        (shape === 'copied-before'
          ? record('event_msg', 0, { type: 'task_started', turn_id: 'dated-copy' }) +
            record('event_msg', 0, { type: 'user_message', message: 'copied prompt' }) +
            record('event_msg', 0, { type: 'task_complete', turn_id: 'dated-copy' })
          : '') +
        record('event_msg', 1, { type: 'task_started', turn_id: 'launch' }),
    );
    const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
      file,
      sessionId,
      agent,
      size: fs.statSync(file).size,
      mtimeMs: fs.statSync(file).mtimeMs,
    });
    const parent = session(parentFile, 'parent', 'claude');
    const deadline = 'let receiptDeadline = performance.now() + RECEIPT_SLICE_MS;';
    assert.ok(source.includes(deadline));
    // The first receipt slice expires. Later slices use the fixed clock.
    const workerSource =
      'let receiptClock = 0, receiptExpired = false; performance.now = () => receiptClock;' +
      source.replace(
        deadline,
        deadline + 'if (!receiptExpired) { receiptExpired = true; receiptClock += RECEIPT_SLICE_MS; }',
      );
    const worker = new ProgressiveWorker(
      workerSource + `\nDate.now = () => Number(require('node:fs').readFileSync(${JSON.stringify(clock)}, 'utf8'));`,
    );
    let firstRequest = true;
    const person = async () => {
      const request = {
        kind: 'claude-children' as const,
        parents: [parent],
        catalog: [parent, session(childFile, id, 'codex')],
        repositoryRoots: [directory],
      };
      const result = await worker.run(request, 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
      if (firstRequest) {
        assert.equal(result.value.kind, 'claude-children', 'the receipt slice ends without another host request');
        assert.equal(result.value.charges?.receiptPassEnds, 1);
      }
      firstRequest = false;
      const completed =
        result.value.kind === 'claude-children-progress' || result.value.continuation
          ? await completeDiscovery(worker, request, 1, new AbortController().signal)
          : result;
      assert.ok(completed?.value.kind === 'claude-children');
      return completed.value.dispatchFacts[0].person;
    };
    try {
      assert.equal(await person(), false);
      fs.appendFileSync(
        childFile,
        record('event_msg', 2, { type: 'user_message', message: 'work' }) +
          record('response_item', 2, {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'work' }],
          }),
      );
      if (shape === 'copied-before') {
        fs.appendFileSync(childFile, record('turn_context', 2, { turn_id: 'dated-copy', current_date: '2025-12-30' }));
      }
      if (shape === 'copied-after') {
        fs.appendFileSync(
          childFile,
          record('event_msg', 2, { type: 'task_started', turn_id: 'dated-copy' }) +
            record('event_msg', 2, { type: 'user_message', message: 'copied prompt' }) +
            record('event_msg', 2, { type: 'task_complete', turn_id: 'dated-copy' }) +
            record('event_msg', 2, { type: 'task_started', turn_id: 'next' }),
        );
        assert.equal(await person(), true, 'unclassified prompts await their dated context');
        fs.appendFileSync(childFile, record('turn_context', 2, { turn_id: 'dated-copy', current_date: '2025-12-30' }));
      }
      assert.equal(await person(), false, shape + ': the delayed launch and its duplicate are unattended');
      assert.equal(await person(), false, 'unchanged active rereads preserve ownership');
      fs.appendFileSync(
        childFile,
        record('event_msg', 3, { type: 'task_started', turn_id: 'launch' }) +
          record('event_msg', 4, { type: 'user_message', message: 'copied work' }),
      );
      assert.equal(await person(), false, 'a repeated turn stays copied');
      fs.writeFileSync(clock, String(Date.parse(timestamp(600))));
      fs.utimesSync(childFile, 100, 100);
      assert.equal(await person(), false, 'quiet ownership agrees with active ownership');
      fs.appendFileSync(
        childFile,
        record('event_msg', 601, { type: 'task_started', turn_id: 'reader' }) +
          record('event_msg', 602, { type: 'user_message', message: 'please continue' }),
      );
      fs.writeFileSync(clock, String(Date.parse(timestamp(603))));
      assert.equal(await person(), shape !== 'large-opening');
    } finally {
      worker.stop();
    }
  },
);

test('quiet dispatched Codex roots throttle open native descendants and refresh settled exact figures', async () => {
  const directory = tempDir('codex-dispatched-open-native-');
  const id = 'aaaaaaaa-1111-1111-1111-111111111111';
  const parentFile = path.join(directory, 'parent.jsonl');
  const childFile = path.join(directory, id + '.jsonl');
  const nativeFile = path.join(directory, 'native.jsonl');
  const clock = path.join(directory, 'clock');
  const reads = path.join(directory, 'reads');
  const record = (type: string, second: number, payload: object) =>
    JSON.stringify({ type, timestamp: timestamp(second), payload }) + '\n';
  const usage = (output: number) =>
    record('event_msg', 3, {
      type: 'token_count',
      info: {
        last_token_usage: { input_tokens: 10, output_tokens: output },
        total_token_usage: { input_tokens: 10, output_tokens: output },
      },
    });
  fs.writeFileSync(
    parentFile,
    claudeDispatchTranscript(
      'python launch.py --arc-dispatch',
      `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${id}"}`,
    )
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  fs.writeFileSync(
    childFile,
    record('session_meta', 0, { id, cwd: directory, source: 'exec' }) +
      record('event_msg', 1, { type: 'task_started', turn_id: 'root' }) +
      record('response_item', 2, { type: 'function_call', name: 'spawn_agent', call_id: 'spawn', arguments: '{}' }) +
      record('response_item', 3, {
        type: 'function_call_output',
        call_id: 'spawn',
        output: JSON.stringify({ agent_id: 'native', nickname: 'native' }),
      }) +
      record('event_msg', 4, { type: 'task_complete', turn_id: 'root', last_agent_message: 'done' }),
  );
  fs.writeFileSync(
    nativeFile,
    record('session_meta', 1, { id: 'native', cwd: directory, source: 'exec' }) +
      record('event_msg', 2, { type: 'task_started', turn_id: 'native-turn' }) +
      record('turn_context', 2, { turn_id: 'native-turn', model: 'gpt-6-sol' }) +
      usage(1),
  );
  const epoch = Date.parse(timestamp(0));
  fs.utimesSync(childFile, epoch / 1000 + 90, epoch / 1000 + 90);
  fs.utimesSync(nativeFile, epoch / 1000 + 7200, epoch / 1000 + 7200);
  fs.writeFileSync(clock, String(epoch + 7200000));
  const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
    file,
    sessionId,
    agent,
    size: fs.statSync(file).size,
    mtimeMs: fs.statSync(file).mtimeMs,
  });
  const parent = session(parentFile, 'parent', 'claude');
  const native = {
    file: nativeFile,
    threadId: 'native',
    parentThreadId: null,
    agentPath: '/root/native',
    openedAt: 0,
    startedAt: 0,
    threadSource: 'subagent',
    backgroundReview: false,
  };
  const nativeInode = fs.statSync(nativeFile).ino;
  const instrument = `\nconst fsCount = require('node:fs'); const readCount = fsCount.readSync; fsCount.readSync = function(fd, buffer, ...args) { const result = readCount.call(this, fd, buffer, ...args); if (fsCount.fstatSync(fd).ino === ${nativeInode}) fsCount.appendFileSync(${JSON.stringify(reads)}, 'read\\n'); return result; }; Date.now = () => Number(fsCount.readFileSync(${JSON.stringify(clock)}, 'utf8'));`;

  const worker = new ProgressiveWorker(instrument + source);
  const facts = async () => {
    const result = await completeDiscovery(
      worker,
      {
        kind: 'claude-children',
        parents: [parent],
        catalog: [parent, session(childFile, id, 'codex')],
        codexChildren: [native],
        repositoryRoots: [directory],
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children');
    return result.value.dispatchFacts[0].spend;
  };
  const count = () => (fs.existsSync(reads) ? fs.readFileSync(reads, 'utf8').trim().split('\n').length : 0);
  try {
    const open = await facts();
    assert.equal(open.partial, true, JSON.stringify(open));
    assert.equal(open.artifacts?.complete, false);
    const firstReads = count();
    assert.ok(firstReads > 0);
    for (let index = 1; index <= 3; index++) {
      fs.appendFileSync(nativeFile, usage(index + 1));
      fs.utimesSync(nativeFile, epoch / 1000 + 7200 + index / 10, epoch / 1000 + 7200 + index / 10);
      fs.writeFileSync(clock, String(epoch + 7200000 + index * 100));
      const held = await facts();
      assert.equal(held.partial, true);
      assert.equal(held.artifacts?.complete, false);
    }
    assert.equal(count(), firstReads, 'growing descendants were parsed again inside one band');
    fs.appendFileSync(nativeFile, record('event_msg', 5, { type: 'task_complete', turn_id: 'native-turn' }));
    fs.utimesSync(nativeFile, epoch / 1000 + 7200.4, epoch / 1000 + 7200.4);
    fs.writeFileSync(clock, String(epoch + 7206000));
    const settled = await facts();
    assert.equal(settled.partial, true, 'missing ancestry remains uncertain after completion');
    assert.equal(settled.artifacts?.complete, false, JSON.stringify(settled));
    assert.equal(
      settled.models.reduce((sum, model) => sum + model.usage.output, 0),
      10,
    );
    assert.ok(count() > firstReads);
  } finally {
    worker.stop();
  }
});

test('attachment recovery resumes budgeted cursors and caches positive and negative boundaries', async () => {
  const directory = tempDir('attachment-recovery-');
  const file = path.join(directory, 'session.jsonl');
  const lines = (records: unknown[]) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';
  const attachment = (identity: string) => ({
    type: 'attachment',
    attachment: { type: 'model', identity: { modelId: identity } },
  });
  const prompt = (name: string, at: number) => ({
    type: 'user',
    timestamp: timestamp(at),
    message: { role: 'user', content: name },
  });
  const reply = (name: string, at: number) => ({
    type: 'assistant',
    effort: 'high',
    timestamp: timestamp(at),
    message: {
      role: 'assistant',
      id: `msg_bdrk_${name}`,
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: name }],
      usage: { input_tokens: 100, output_tokens: 10 },
    },
  });
  const filler = lines(Array.from({ length: 160 }, () => ({ type: 'ignored', text: 'x'.repeat(16384) })));
  try {
    for (const identity of ['us-gov.anthropic.claude-opus-5-5[1m]', 'global.anthropic.claude-opus-5-5[1m]', null]) {
      fs.writeFileSync(
        file,
        (identity ? lines([attachment(identity)]) : '') + filler + lines([prompt('Go', 1), reply('Done', 2)]),
      );
      const options = { tailBytes: 2048, maxTurns: 40 };
      let result = await readClaudeSessionIncrementalAsync(file, 'session', undefined, options, {
        attachmentBudget: { maxBytes: 32768, maxMilliseconds: Infinity },
      });
      assert.ok(result.read && result.checkpoint);
      assert.equal(result.readBytes, 2048);
      assert.equal(result.recoveryPending, true);
      const pending = throughStructuredClone(result.checkpoint) as ClaudeForwardCheckpoint;
      assert.equal(pending.attachmentRecovery?.status, 'pending');
      const cancelled = new AbortController();
      cancelled.abort();
      const abandoned = await readClaudeSessionIncrementalAsync(file, 'session', pending, options, {
        signal: cancelled.signal,
      });
      assert.equal(abandoned.kind, 'cancelled');
      const supplied = readClaudeSessionIncremental(file, 'session', undefined, {
        ...options,
        recoveredModelAttachment: identity,
      });
      assert.equal(supplied.read?.turns[0].modelAttachment ?? null, identity);
      assert.deepEqual(supplied.read?.turns[0].usageParts, result.read.turns[0].usageParts);
      const initialUsageParts = structuredClone(result.read.turns[0].usageParts);
      const initialCost = turnCost(result.read.turns[0]);
      let recoveryBytes = result.recoveryBytes ?? 0;
      const deadline = Date.now() + 10000;
      while (result.recoveryPending && Date.now() < deadline) {
        result = await readClaudeSessionIncrementalAsync(
          file,
          'session',
          throughStructuredClone(result.checkpoint!),
          options,
          { attachmentBudget: { maxBytes: 32768, maxMilliseconds: Infinity } },
        );
        assert.ok((result.recoveryBytes ?? 0) <= 32768);
        recoveryBytes += result.recoveryBytes ?? 0;
      }
      assert.equal(result.recoveryPending, false);
      assert.ok(result.read && result.checkpoint);
      assert.equal(result.read.turns[0].modelAttachment ?? null, identity);
      assert.deepEqual(result.read.turns[0].usageParts, initialUsageParts);
      assert.deepEqual(turnCost(result.read.turns[0]), initialCost);
      assert.ok(result.read.turns[0].usageParts?.every((part) => part.inferenceClass === 'bedrock-regional'));
      assert.ok(recoveryBytes > 1024 * 1024);
      const cached = await readClaudeSessionIncrementalAsync(
        file,
        'session',
        throughStructuredClone(result.checkpoint),
        options,
      );
      assert.equal(cached.readBytes, 0);
      assert.equal(cached.recoveryBytes, 0);
      fs.appendFileSync(file, lines([prompt('Follow-up', 3), reply('Follow-up answer', 4)]));
      const appended = await readClaudeSessionIncrementalAsync(
        file,
        'session',
        throughStructuredClone(result.checkpoint),
        options,
      );
      assert.ok(appended.read && appended.checkpoint);
      assert.equal(appended.recoveryPending, false);
      assert.equal(appended.read.turns.at(-1)?.modelAttachment ?? null, identity);
      assert.ok(appended.read.turns.at(-1)?.usageParts?.every((part) => part.inferenceClass === 'bedrock-regional'));
      assert.equal(appended.checkpoint.parserState.usageState.modelProfile ?? null, null);
      const state = (appended.checkpoint as ClaudeForwardCheckpoint).attachmentRecovery!;
      const replaced = fs.readFileSync(file);
      replaced[0] = replaced[0] === 123 ? 32 : 123;
      fs.writeFileSync(file, replaced);
      fs.utimesSync(file, new Date(), new Date(Date.now() + 10000));
      assert.equal(recoverClaudeAttachmentSlice(file, state).kind, 'stale');
      fs.writeFileSync(file, '');
      assert.equal(recoverClaudeAttachmentSlice(file, state).kind, 'stale');
    }
    const identities = ['claude-opus-5-5[1m]', 'claude-opus-5-5'];
    fs.writeFileSync(
      file,
      lines([
        attachment(identities[0]),
        prompt('older', 1),
        reply('older answer', 2),
        attachment(identities[1]),
        prompt('newer', 3),
        reply('newer answer', 4),
      ]),
    );
    const first = await readClaudeHistoryPageAsync(file, 'session', null, { targetTurns: 1, chunkBytes: 80 });
    assert.ok(first.page);
    assert.equal(first.page.turns[0].modelAttachment, identities[1]);
    const second = await readClaudeHistoryPageAsync(file, 'session', first.page.nextOlderCursor, {
      targetTurns: 1,
      chunkBytes: 80,
    });
    assert.ok(second.page);
    assert.equal(second.page.turns[0].modelAttachment, identities[0]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each([false, true])(
  'cold attachment recovery preserves completed replies before a later window selection (%s)',
  async (nextReply) => {
    const directory = tempDir('completed-attachment-');
    const file = path.join(directory, 'session.jsonl');
    const attachment = (modelId: string) => ({
      type: 'attachment',
      attachment: { type: 'model', identity: { modelId } },
    });
    const prompt = (content: string) => ({ type: 'user', timestamp: timestamp(1), message: { role: 'user', content } });
    const reply = (id: string) => ({
      type: 'assistant',
      timestamp: timestamp(2),
      message: {
        role: 'assistant',
        id,
        model: 'claude-opus-5-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: id }],
      },
    });
    const filler = JSON.stringify({ type: 'ignored', text: 'x'.repeat(16384) }) + '\n';
    const records = [
      prompt('older'),
      reply('older'),
      attachment('claude-opus-5-5'),
      ...(nextReply ? [prompt('newer'), reply('newer')] : []),
    ];
    const tail = records.map((record) => JSON.stringify(record)).join('\n') + '\n';
    fs.writeFileSync(file, JSON.stringify(attachment('claude-opus-5-5[1m]')) + '\n' + filler + tail);
    const result = await readClaudeSessionIncrementalAsync(file, 'session', undefined, {
      tailBytes: Buffer.byteLength(tail) + 1,
    });
    assert.ok(result.read);
    assert.deepEqual(
      result.read.turns.map((turn) => [turn.prompt, turn.modelAttachment]),
      nextReply
        ? [
            ['older', 'claude-opus-5-5[1m]'],
            ['newer', 'claude-opus-5-5'],
          ]
        : [['older', 'claude-opus-5-5[1m]']],
    );
  },
);

test('pending attachment recovery advances through contiguous appends and rejects rewrites', async () => {
  const directory = tempDir('growing-attachment-');
  const file = path.join(directory, 'session.jsonl');
  const record = (value: unknown) => JSON.stringify(value) + '\n';
  const prefix = record({
    type: 'attachment',
    attachment: { type: 'model', identity: { modelId: 'claude-opus-5-5[1m]' } },
  });
  const filler = record({ type: 'ignored', text: 'x'.repeat(512) });
  fs.writeFileSync(
    file,
    prefix +
      filler.repeat(80) +
      record({ type: 'user', timestamp: timestamp(1), message: { role: 'user', content: 'Go' } }),
  );
  const options = { tailBytes: 2048 };
  const work = { attachmentBudget: { maxBytes: 4096, maxMilliseconds: Infinity } };
  let result = await readClaudeSessionIncrementalAsync(file, 'session', undefined, options, work);
  assert.ok(result.checkpoint && result.recoveryPending);
  const firstEnd = (result.checkpoint as ClaudeForwardCheckpoint).attachmentRecovery!.cursor.end;
  fs.appendFileSync(file, filler);
  result = await readClaudeSessionIncrementalAsync(
    file,
    'session',
    throughStructuredClone(result.checkpoint),
    options,
    work,
  );
  assert.ok(result.checkpoint);
  assert.equal((result.checkpoint as ClaudeForwardCheckpoint).attachmentRecovery!.cursor.end, firstEnd - 4096);
  const deadline = Date.now() + 10000;
  while (result.recoveryPending && Date.now() < deadline) {
    fs.appendFileSync(file, filler);
    result = await readClaudeSessionIncrementalAsync(
      file,
      'session',
      throughStructuredClone(result.checkpoint!),
      options,
      work,
    );
  }
  assert.equal(result.recoveryPending, false);
  assert.equal((result.checkpoint as ClaudeForwardCheckpoint).attachmentRecovery!.identity, 'claude-opus-5-5[1m]');
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 5] = 32;
  fs.writeFileSync(file, bytes);
  fs.utimesSync(file, new Date(), new Date(Date.now() + 10000));
  const rewritten = await readClaudeSessionIncrementalAsync(
    file,
    'session',
    throughStructuredClone(result.checkpoint!),
    options,
    work,
  );
  assert.equal(rewritten.kind, 'reset');
  fs.writeFileSync(file, prefix);
  const truncated = await readClaudeSessionIncrementalAsync(
    file,
    'session',
    throughStructuredClone(result.checkpoint!),
    options,
    work,
  );
  assert.equal(truncated.kind, 'reset');
});

test.each(['stable', 'stale', 'cancelled'])(
  'newest discovery accounts for every recovery read including stale work (%s)',
  async (outcome) => {
    const directory = tempDir('discovery-recovery-bytes-');
    const file = path.join(directory, 'session.jsonl');
    const lines = (records: unknown[]) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';
    fs.writeFileSync(
      file,
      lines([
        { type: 'attachment', attachment: { type: 'model', identity: { modelId: 'claude-opus-5-5[1m]' } } },
        { type: 'user', timestamp: timestamp(1), message: { role: 'user', content: 'Go' } },
        {
          type: 'assistant',
          timestamp: timestamp(2),
          message: {
            role: 'assistant',
            id: 'answer',
            model: 'claude-opus-5-5',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'Done' }],
          },
        },
        ...Array.from({ length: 30 }, () => ({ type: 'ignored', text: 'x'.repeat(16384) })),
      ]),
    );
    const listener = source.lastIndexOf('parentPort?.on(');
    const listenerStart = source.lastIndexOf('\n', listener) + 1;
    assert.ok(listener > 0);
    const execution =
      outcome === 'cancelled'
        ? source.slice(0, listenerStart) +
          `
    require('node:worker_threads').parentPort.on('message', async message => {
      const controller = new AbortController(); cancelDiscovery = () => controller.abort();
      const value = await execute(message.request, controller.signal);
      require('node:worker_threads').parentPort.postMessage({id:message.id,result:{generation:message.generation,revision:null,value}});
    });`
        : source;
    const instrumented =
      `const observedFs = require('node:fs'); const nativeRead = observedFs.readSync;
    let cancelDiscovery = () => {};
    let recoveryReadBytes = 0; let moved = false;
    observedFs.readSync = function(...args) {
      const stack = new Error().stack || ''; const bytes = nativeRead.apply(this, args);
      if (stack.includes('recoverClaudeAttachmentSlice')) recoveryReadBytes += bytes;
      if (${outcome !== 'stable'} && !moved && recoveryReadBytes && stack.includes('discover')) {
        moved = true;
        if (${outcome === 'cancelled'}) cancelDiscovery();
        else observedFs.utimesSync(${JSON.stringify(file)}, new Date(), new Date(Date.now()+10000));
      }
      return bytes;
    };
    const port = require('node:worker_threads').parentPort; const nativePost = port.postMessage;
    port.postMessage = function(message) { if(message.result) message.result.observedRecoveryBytes = recoveryReadBytes; return nativePost.call(this,message); };
    ` + execution;
    const worker = new ProgressiveWorker(instrumented);
    try {
      const stat = revisionOf(fs.statSync(file, { bigint: true }));
      const result = await worker.run(
        {
          kind: 'window',
          input: {
            session: { file, sessionId: 'session', agent: 'claude', size: stat.size, mtimeMs: stat.mtimeMs },
            folders: [],
            children: [],
            maxTurns: 40,
            tailBytes: 128,
          },
        },
        1,
        new AbortController().signal,
      );
      assert.ok(result);
      assert.equal(result.value.kind, outcome === 'stable' ? 'window' : 'stale');
      const observed = (result as typeof result & { observedRecoveryBytes: number }).observedRecoveryBytes;
      assert.ok(observed > 0);
      assert.equal((result.value as { recoveryBytes?: number }).recoveryBytes, observed);
    } finally {
      worker.stop();
    }
  },
);

test.each(['claude', 'codex'] as const)(
  'a reload charges parent checks, subagent head reads, and %s dispatched spend rereads to their own counters',
  async (agent) => {
    const directory = tempDir('relationship-read-counters-');
    const id = '4f4bf298-958f-4751-8782-d8688ff808a6';
    const parentFile = path.join(directory, 'parent.jsonl');
    const dispatchedFile = path.join(directory, id + '.jsonl');
    const nativeFile = path.join(directory, 'native.jsonl');
    const goneFile = path.join(directory, 'gone.jsonl');
    const childDirectory = path.join(directory, 'parent', 'subagents');
    const childFile = path.join(childDirectory, 'agent-child.jsonl');
    const write = (file: string, rows: unknown[]) =>
      fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    fs.mkdirSync(childDirectory, { recursive: true });
    write(parentFile, [
      ...(agent === 'claude'
        ? claudeDispatchTranscript('claude --bg review', 'backgrounded · 4f4bf298 · Review')
        : claudeDispatchTranscript(
            'python launch.py --arc-dispatch',
            `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${id}"}`,
          )),
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'launch' }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'launch' }] },
        toolUseResult: { agentId: 'child' },
      },
    ]);
    write(childFile, [{ type: 'user', cwd: directory, message: { content: 'child work' } }]);
    const rollout = (threadId: string, output: number) => [
      {
        type: 'session_meta',
        timestamp: timestamp(0),
        payload: { id: threadId, cwd: directory, source: 'exec', model_provider: 'openai' },
      },
      { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: threadId } },
      { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: threadId, model: 'gpt-6-sol' } },
      { type: 'event_msg', timestamp: timestamp(2), payload: { type: 'user_message', message: 'work' } },
      {
        type: 'event_msg',
        timestamp: timestamp(3),
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
            total_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
            model_context_window: 258400,
          },
        },
      },
      { type: 'event_msg', timestamp: timestamp(4), payload: { type: 'task_complete', turn_id: threadId } },
    ];
    if (agent === 'claude') {
      write(dispatchedFile, [
        { type: 'user', cwd: directory, timestamp: timestamp(0), message: { role: 'user', content: 'Review' } },
        {
          type: 'assistant',
          timestamp: timestamp(2),
          message: {
            role: 'assistant',
            stop_reason: 'end_turn',
            content: 'Finished',
            model: 'claude-sonnet-4-20250514',
            usage: { input_tokens: 7, output_tokens: 1 },
          },
        },
      ]);
    } else {
      write(dispatchedFile, rollout(id, 3));
      const native = rollout('native', 5);
      (native[0].payload as { parent_thread_id?: string }).parent_thread_id = id;
      write(nativeFile, native);
      fs.utimesSync(dispatchedFile, 100, 100);
      fs.utimesSync(nativeFile, 100, 100);
    }

    const session = (file: string, sessionId: string) => {
      const stat = revisionOf(fs.statSync(file, { bigint: true }));
      return { file, sessionId, agent: 'claude' as const, size: stat.size, mtimeMs: stat.mtimeMs };
    };
    const dispatched = { ...session(dispatchedFile, id), agent };
    // A missing parent gets an admission check and an absence check before its scan, and an absence check before the complete
    // reply.
    const gone = { file: goneFile, sessionId: 'gone', agent: 'claude' as const, size: 1, mtimeMs: 1 };
    // A Codex dispatched session is a catalog entry with a native descendant, never a relationship parent.
    const parents = [session(parentFile, 'parent'), gone, ...(agent === 'claude' ? [dispatched] : [])];
    const request = {
      kind: 'claude-children' as const,
      parents,
      catalog: [session(parentFile, 'parent'), dispatched],
      codexChildren:
        agent === 'codex'
          ? [
              {
                file: nativeFile,
                threadId: 'native',
                parentThreadId: id,
                agentPath: '/native',
                openedAt: 0,
                startedAt: 0,
                threadSource: 'subagent',
                backgroundReview: false,
              },
            ]
          : [],
      repositoryRoots: [directory],
    };
    const candidates = agent === 'claude' ? 3 : 2;
    // Every clock read advances one millisecond, and every byte the worker reads is summed independently of the counters.
    const observedSource =
      `const observedFs = require('node:fs');
    const observedRead = observedFs.readSync; const observedReadFile = observedFs.readFileSync;
    let observedBytes = 0; let observedTick = 0;
    performance.now = () => ++observedTick;
    observedFs.readSync = function (...args) { const count = observedRead.apply(this, args); observedBytes += count; return count; };
    observedFs.readFileSync = function (...args) { const value = observedReadFile.apply(this, args);
      observedBytes += typeof value === 'string' ? Buffer.byteLength(value) : value.length; return value; };
    const observedPort = require('node:worker_threads').parentPort;
    const observedPost = observedPort.postMessage;
    observedPort.postMessage = function (message) { if (message.result) Object.assign(message.result, { observedBytes });
      return observedPost.call(this, message); };` + source;
    const first = new ProgressiveWorker(source);
    const reloaded = new ProgressiveWorker(observedSource);
    try {
      const found = await completeDiscovery(first, request, 1, new AbortController().signal);
      assert.ok(found?.value.kind === 'claude-children');
      assert.deepEqual(
        found.value.children.map((child) => child.sessionId),
        ['child'],
      );
      assert.equal(found.value.dispatchFacts.length, 1);
      const run = async (referenceEntries: typeof found.value.referenceEntries, generation: number) => {
        const result = await reloaded.run({ ...request, referenceEntries }, generation, new AbortController().signal);
        assert.ok(result?.value.kind === 'claude-children', 'cached relationships needed another pass');
        assert.ok(result.value.charges, 'the reply carried no discovery charges');
        return {
          charges: result.value.charges,
          entries: result.value.referenceEntries,
          observed: result as typeof result & { observedBytes: number },
        };
      };
      // Rows saved without a child head or dispatched facts read both once more.
      const cold = await run(
        found.value.referenceEntries.map(([file, { head: _head, dispatch: _dispatch, ...entry }]) => [file, entry]),
        1,
      );
      assert.equal(cold.charges.readBytes, 0, 'cached relationships charged relationship scan bytes');
      assert.equal(cold.charges.hits, candidates);
      assert.equal(
        cold.charges.parentChecks,
        candidates + 3,
        'source checks share admission observations and confirm missing files',
      );
      assert.equal(cold.charges.parentCheckMs, candidates + 3);
      assert.equal(cold.charges.childHeadFiles, 1);
      assert.equal(cold.charges.childHeadBytes, fs.statSync(childFile).size);
      assert.equal(cold.charges.childHeadMs, 2 * candidates + 2, 'walk duration includes initial source checks');
      assert.equal(cold.charges.dispatchSpendVisits, 1);
      assert.equal(cold.charges.dispatchSpendRereads, 1);
      assert.equal(cold.charges.dispatchSpendFiles, agent === 'claude' ? 1 : 2);
      assert.ok(
        cold.charges.dispatchSpendBytes >= fs.statSync(dispatchedFile).size,
        'the spend reread missed the transcript',
      );
      assert.ok(cold.charges.dispatchSpendMs >= 1);
      assert.equal(cold.charges.dispatchSpendAggregateStarts, agent === 'codex' ? 1 : 0);
      assert.equal(cold.charges.dispatchSpendAggregateCompletions, agent === 'codex' ? 1 : 0);
      assert.equal(cold.charges.dispatchSpendParserAdvancements, agent === 'codex' ? 4 : 0);
      assert.equal(cold.charges.dispatchSpendRelationshipInvalidations, 0);
      assert.equal(cold.charges.dispatchSpendConsumedSourceInvalidations, 0);
      assert.equal(cold.charges.dispatchSpendSourceRestarts, 0);
      assert.equal(cold.charges.dispatchSpendRootWaits, 0);
      assert.equal(
        cold.charges.childHeadBytes + cold.charges.dispatchSpendBytes,
        cold.observed.observedBytes,
        'a relationship read escaped the counters',
      );
      // A Codex session's first read finds its native child, so the next pass reads it again with the whole tree.
      const settled = agent === 'codex' ? await run(cold.entries, 2) : cold;
      assert.equal(settled.charges.dispatchSpendRereads, 1);
      const warm = await run(settled.entries, 3);
      assert.equal(warm.observed.observedBytes, settled.observed.observedBytes, 'held relationship facts read again');
      assert.equal(warm.charges.childHeadFiles, 0);
      assert.equal(warm.charges.childHeadBytes, 0);
      assert.equal(warm.charges.dispatchSpendVisits, 1);
      assert.equal(warm.charges.dispatchSpendRereads, 0, 'held dispatched facts counted as a reread');
      assert.equal(warm.charges.dispatchSpendFiles, 0);
      assert.equal(warm.charges.dispatchSpendBytes, 0);
      assert.equal(warm.charges.dispatchSpendAggregateStarts, 0);
      assert.equal(warm.charges.dispatchSpendAggregateCompletions, 0);
      assert.equal(warm.charges.dispatchSpendParserAdvancements, 0);
    } finally {
      first.stop();
      reloaded.stop();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('a new worker resolves unchanged Claude children from saved heads and rereads only a grown child', async () => {
  const directory = tempDir('saved-child-heads-');
  const cache = path.join(directory, 'derived-cache.json');
  const parentFile = path.join(directory, 'parent.jsonl');
  const childDirectory = path.join(directory, 'parent', 'subagents');
  const ids = ['first', 'second'];
  const childFiles = ids.map((id) => path.join(childDirectory, `agent-${id}.jsonl`));
  const write = (file: string, rows: unknown[]) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  fs.mkdirSync(childDirectory, { recursive: true });
  write(
    parentFile,
    ids.flatMap((id) => [
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id: `launch-${id}` }] } },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: `launch-${id}` }] },
        toolUseResult: { agentId: id },
      },
    ]),
  );
  childFiles.forEach((file, index) =>
    write(file, [{ type: 'user', cwd: directory, message: { content: 'child work'.repeat(index + 1) } }]),
  );
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [
      {
        file: parentFile,
        sessionId: 'parent',
        agent: 'claude' as const,
        ...revisionOf(fs.statSync(parentFile, { bigint: true })),
      },
    ],
    repositoryRoots: [directory],
  });
  // Each activation starts a new worker from the saved store and saves its final rows back.
  const activate = async (generation: number) => {
    const worker = new ProgressiveWorker(source);
    const heads = { files: 0, bytes: 0 };
    try {
      const restored = loadDerivedCache(cache);
      let entries = [...restored.claudeChildReferences];
      let discovery = restored.discovery;
      for (let pass = 0; pass < 100; pass++) {
        const result = await worker.run(
          { ...request(), referenceEntries: entries, discovery },
          generation,
          new AbortController().signal,
        );
        assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
        assert.ok(result.value.charges, 'the reply carried no discovery charges');
        heads.files += result.value.charges.childHeadFiles;
        heads.bytes += result.value.charges.childHeadBytes;
        entries = result.value.referenceEntries;
        discovery = result.value.checkpoint;
        if (result.value.kind === 'claude-children' && !result.value.continuation) {
          assert.deepEqual(result.value.children.map((child) => child.sessionId).sort(), ids);
          saveDerivedCache(cache, [], entries, [], undefined, discovery);
          return heads;
        }
      }
      throw new Error('discovery never completed its captured inputs');
    } finally {
      worker.stop();
    }
  };
  try {
    const size = (file: string) => fs.statSync(file).size;
    assert.deepEqual(await activate(1), { files: 2, bytes: size(childFiles[0]) + size(childFiles[1]) });
    assert.deepEqual(await activate(2), { files: 0, bytes: 0 }, 'an unchanged child read its head again');
    fs.appendFileSync(childFiles[1], JSON.stringify({ type: 'ignored' }) + '\n');
    assert.deepEqual(
      await activate(3),
      { files: 1, bytes: size(childFiles[1]) },
      'only the grown child reads its head again',
    );
    assert.deepEqual(await activate(4), { files: 0, bytes: 0 }, 'the reread head was not saved');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a grown descendant refreshes at the full pass age bound after its spend band expires', async () => {
  await assert.doesNotReject(descendantSpendAtAgeBound(0));
});

test('a long spend band holds a grown descendant at the age bound and refreshes at the first age request after expiry', async () => {
  await assert.doesNotReject(descendantSpendAtAgeBound(700 * 1024 * 1024));
});

async function descendantSpendAtAgeBound(aggregateBytes: number) {
  const directory = tempDir('spend-band-');
  const codexId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const parentFile = path.join(directory, 'parent.jsonl');
  const codexFile = path.join(directory, codexId + '.jsonl');
  const nativeFile = path.join(directory, 'native.jsonl');
  const clockFile = path.join(directory, 'clock');
  const timestamp = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const write = (file: string, rows: unknown[]) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  write(
    parentFile,
    claudeDispatchTranscript(
      'python launch.py --arc-dispatch',
      `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${codexId}"}`,
      'dispatch-codex',
    ),
  );
  const usage = (output: number, total: number) => ({
    type: 'event_msg',
    timestamp: timestamp(3),
    payload: {
      type: 'token_count',
      info: {
        last_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
        total_token_usage: { input_tokens: 10, output_tokens: total, total_tokens: 10 + total },
        model_context_window: 258400,
      },
    },
  });
  const rollout = (threadId: string, output: number, parentThreadId?: string) => [
    {
      type: 'session_meta',
      timestamp: timestamp(0),
      payload: {
        id: threadId,
        cwd: directory,
        source: 'exec',
        model_provider: 'openai',
        ...(parentThreadId ? { parent_thread_id: parentThreadId } : {}),
      },
    },
    { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: threadId } },
    { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: threadId, model: 'gpt-6-sol' } },
    { type: 'event_msg', timestamp: timestamp(2), payload: { type: 'user_message', message: 'work' } },
    usage(output, output),
    { type: 'event_msg', timestamp: timestamp(4), payload: { type: 'task_complete', turn_id: threadId } },
  ];
  write(codexFile, rollout(codexId, 3));
  write(nativeFile, rollout('native', 5, codexId));
  const start = 5_000 * Math.floor(Date.UTC(2026, 0, 2) / 5_000);
  const setClock = (now: number) => fs.writeFileSync(clockFile, String(now));
  const setModified = (file: string, ms: number) => fs.utimesSync(file, ms / 1000, ms / 1000);
  setClock(start + 1_000);
  for (const file of [parentFile, codexFile]) fs.utimesSync(file, 100, 100);
  setModified(nativeFile, start);
  const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
    file,
    sessionId,
    agent,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session(parentFile, 'parent', 'claude'), session(codexFile, codexId, 'codex')],
    catalog: [session(parentFile, 'parent', 'claude'), session(codexFile, codexId, 'codex')],
    codexChildren: [
      {
        file: nativeFile,
        threadId: 'native',
        parentThreadId: codexId,
        agentPath: '/native',
        openedAt: 0,
        startedAt: 0,
        threadSource: 'subagent',
        backgroundReview: false,
      },
    ],
    repositoryRoots: [directory],
  });
  // The version reports aggregate bytes while the usage reader reads only the fixture's records.
  const versionRead = 'return stat.isFile() ? `${stat.size}:${stat.mtimeMs}` : "not-file";';
  assert.ok(source.includes(versionRead));
  const workerSource = aggregateBytes
    ? source.replace(
        versionRead,
        `return stat.isFile() ? \`\${file === ${JSON.stringify(nativeFile)} ? ${aggregateBytes} : stat.size}:\${stat.mtimeMs}\` : "not-file";`,
      )
    : source;
  const worker = new ProgressiveWorker(
    `performance.now = () => 0; const bandClock = require('node:fs'); Date.now = () => Number(bandClock.readFileSync(${JSON.stringify(clockFile)}, 'utf8'));` +
      workerSource,
  );
  const { host, replies } = await receiptDiscoveryHost(worker, [directory], request().parents);
  Object.assign(host, {
    sourceEnumerations: { claude: { status: 'complete' }, codex: { status: 'complete' } },
    enumeratedAdmissionComplete: true,
    enumeratedAmbiguousIds: new Set(),
    codexListingSeeded: false,
    walkedChildSources: [],
    compressedRolloutsToSend: () => ({}),
  });
  vi.spyOn(Date, 'now').mockImplementation(() => Number(fs.readFileSync(clockFile, 'utf8')));
  let requests = 0;
  const fullPass = async () => {
    for (let pass = 0; pass < 60; pass++) {
      host.refreshGeneration = ++requests;
      host.claudeParents = request().parents;
      host.codexSubagents = request().codexChildren;
      assert.equal(await host.prepareClaudeChildren(requests, new AbortController().signal), true);
      const result = replies.last;
      assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
      if (result.value.kind === 'claude-children' && !result.value.continuation) return result.value;
    }
    throw new Error('the full pass never settled');
  };
  const figure = (facts: readonly { sessionId: string; spend: import('./agentspend').AgentSpend }[]) =>
    facts.find((fact) => fact.sessionId === codexId)?.spend.models[0]?.usage.output;
  try {
    assert.equal(figure((await fullPass()).dispatchFacts), 8);
    fs.appendFileSync(
      nativeFile,
      [
        { type: 'event_msg', timestamp: timestamp(5), payload: { type: 'task_started', turn_id: 'second' } },
        { type: 'turn_context', timestamp: timestamp(6), payload: { turn_id: 'second', model: 'gpt-6-sol' } },
        { ...usage(7, 12), timestamp: timestamp(7) },
        { type: 'event_msg', timestamp: timestamp(8), payload: { type: 'task_complete', turn_id: 'second' } },
      ]
        .map((row) => JSON.stringify(row))
        .join('\n') + '\n',
    );
    setModified(nativeFile, start + 2_000);
    setClock(start + 3_000);
    const inBand = await fullPass();
    assert.equal(figure(inBand.dispatchFacts), 8, 'the full pass inside the band read the grown descendant');
    assert.equal(inBand.dispatchFacts.find((fact) => fact.sessionId === codexId)?.refreshAt, null);
    host.sessionQueryDiscoveryPending = false;
    const before = requests;
    // The pass inside the band reuses the receipt scan that the first pass opened, so the age bound counts from that opening.
    const opened = start + 1_000;
    for (let minute = 1; minute <= 10; minute++) {
      setClock(opened + minute * 60_000);
      if (!(await host.walkKeepsDiscovery(host.settledDiscovery))) await fullPass();
      assert.equal(requests, before, 'an unchanged walk sent a request before the age bound');
    }
    setClock(opened + 10 * 60_000 + 1);
    assert.equal(await host.walkKeepsDiscovery(host.settledDiscovery), false);
    if (aggregateBytes) {
      assert.ok(openSpendBandMs(aggregateBytes) > 10 * 60_000);
      assert.equal(figure((await fullPass()).dispatchFacts), 8, 'the age request inside the band refreshed the figure');
      host.sessionQueryDiscoveryPending = false;
      const insideRequests = requests;
      setClock(start + 3_000 + 2 * (10 * 60_000 + 1));
      assert.equal(await host.walkKeepsDiscovery(host.settledDiscovery), false);
      assert.equal(figure((await fullPass()).dispatchFacts), 8);
      assert.ok(requests > insideRequests);
      host.sessionQueryDiscoveryPending = false;
      const expiry = start + 2_000 + openSpendBandMs(aggregateBytes);
      assert.ok(Date.now() < expiry);
      const afterExpiry = start + 3_000 + 3 * (10 * 60_000 + 1);
      assert.ok(afterExpiry > expiry && afterExpiry - expiry <= 10 * 60_000);
      setClock(afterExpiry);
      assert.equal(await host.walkKeepsDiscovery(host.settledDiscovery), false);
    }
    assert.ok(figure((await fullPass()).dispatchFacts)! > 8, 'the full pass kept the earlier figure');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('a new worker reuses saved spend facts of unchanged dispatched sessions and rereads only a grown one', async () => {
  const directory = tempDir('saved-dispatch-facts-');
  const cache = path.join(directory, 'derived-cache.json');
  const claudeId = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const codexId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const parentFile = path.join(directory, 'parent.jsonl');
  const claudeFile = path.join(directory, claudeId + '.jsonl');
  const codexFile = path.join(directory, codexId + '.jsonl');
  const nativeFile = path.join(directory, 'native.jsonl');
  const write = (file: string, rows: unknown[]) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const grow = (file: string, mtime: number) => {
    fs.appendFileSync(file, JSON.stringify({ type: 'ignored' }) + '\n');
    fs.utimesSync(file, mtime, mtime);
  };
  write(parentFile, [
    ...claudeDispatchTranscript('claude --bg review', 'backgrounded · 4f4bf298 · Review', 'dispatch-claude'),
    ...claudeDispatchTranscript(
      'python launch.py --arc-dispatch',
      `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${codexId}"}`,
      'dispatch-codex',
    ),
  ]);
  write(claudeFile, [
    { type: 'user', cwd: directory, timestamp: timestamp(0), message: { role: 'user', content: 'Review' } },
    {
      type: 'assistant',
      timestamp: timestamp(2),
      message: {
        role: 'assistant',
        stop_reason: 'end_turn',
        content: 'Finished',
        model: 'claude-sonnet-4-20250514',
        usage: { input_tokens: 7, output_tokens: 1 },
      },
    },
  ]);
  const rollout = (threadId: string, output: number, parentThreadId?: string) => [
    {
      type: 'session_meta',
      timestamp: timestamp(0),
      payload: {
        id: threadId,
        cwd: directory,
        source: 'exec',
        model_provider: 'openai',
        ...(parentThreadId ? { parent_thread_id: parentThreadId } : {}),
      },
    },
    { type: 'event_msg', timestamp: timestamp(1), payload: { type: 'task_started', turn_id: threadId } },
    { type: 'turn_context', timestamp: timestamp(2), payload: { turn_id: threadId, model: 'gpt-6-sol' } },
    { type: 'event_msg', timestamp: timestamp(2), payload: { type: 'user_message', message: 'work' } },
    {
      type: 'event_msg',
      timestamp: timestamp(3),
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
          total_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
          model_context_window: 258400,
        },
      },
    },
    { type: 'event_msg', timestamp: timestamp(4), payload: { type: 'task_complete', turn_id: threadId } },
  ];
  write(codexFile, rollout(codexId, 3));
  write(nativeFile, rollout('native', 5, codexId));
  // Fixed modification times keep the sessions quiet.
  for (const file of [claudeFile, codexFile, nativeFile]) fs.utimesSync(file, 100, 100);
  const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
    file,
    sessionId,
    agent,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const request = () => ({
    kind: 'claude-children' as const,
    // The host makes every listed session a discovery parent, so each dispatched session has a row of its own.
    parents: [
      session(parentFile, 'parent', 'claude'),
      session(claudeFile, claudeId, 'claude'),
      session(codexFile, codexId, 'codex'),
    ],
    catalog: [
      session(parentFile, 'parent', 'claude'),
      session(claudeFile, claudeId, 'claude'),
      session(codexFile, codexId, 'codex'),
    ],
    codexChildren: [
      {
        file: nativeFile,
        threadId: 'native',
        parentThreadId: codexId,
        agentPath: '/native',
        openedAt: 0,
        startedAt: 0,
        threadSource: 'subagent',
        backgroundReview: false,
      },
    ],
    repositoryRoots: [directory],
  });
  // Each activation starts a new worker from the saved store and saves its final rows back.
  const activate = async (generation: number) => {
    // A fixed monotonic clock keeps the Codex traversal inside one spend slice.
    const worker = new ProgressiveWorker('performance.now = () => 0; Date.now = () => Date.UTC(2026, 0, 2);' + source);
    const spend = { visits: 0, rereads: 0, bytes: 0 };
    try {
      const restored = loadDerivedCache(cache);
      let entries = [...restored.claudeChildReferences];
      let discovery = restored.discovery;
      for (let pass = 0; pass < 100; pass++) {
        const result = await worker.run(
          { ...request(), referenceEntries: entries, discovery },
          generation,
          new AbortController().signal,
        );
        assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
        assert.ok(result.value.charges, 'the reply carried no discovery charges');
        spend.visits += result.value.charges.dispatchSpendVisits;
        spend.rereads += result.value.charges.dispatchSpendRereads;
        spend.bytes += result.value.charges.dispatchSpendBytes;
        entries = result.value.referenceEntries;
        discovery = result.value.checkpoint;
        if (result.value.kind === 'claude-children' && !result.value.continuation) {
          const facts = new Map(result.value.dispatchFacts.map((fact) => [fact.sessionId, fact]));
          assert.equal(facts.get(claudeId)?.spend.models[0]?.usage.output, 1, 'the Claude dispatched spend changed');
          assert.equal(facts.get(codexId)?.spend.models[0]?.usage.output, 8, 'the Codex dispatched spend changed');
          assert.equal(facts.get(codexId)?.spend.partial, false, 'settled Codex dispatched spend stayed partial');
          saveDerivedCache(cache, [], entries, [], undefined, discovery);
          return spend;
        }
      }
      throw new Error('discovery never completed its captured inputs');
    } finally {
      worker.stop();
    }
  };
  try {
    const cold = await activate(1);
    // The Codex session reads again in the second pass, because its first read found its native child.
    assert.equal(cold.rereads, 3, 'the first activation did not read both dispatched sessions');
    assert.ok(cold.bytes > 0);
    assert.deepEqual(await activate(2), { visits: 2, rereads: 0, bytes: 0 }, 'an unchanged dispatched session reread');
    grow(claudeFile, 200);
    const grown = await activate(3);
    assert.equal(grown.rereads, 1, 'only the grown dispatched session rereads');
    assert.ok(grown.bytes >= fs.statSync(claudeFile).size);
    assert.deepEqual(await activate(4), { visits: 2, rereads: 0, bytes: 0 }, 'the reread facts were not saved');
    // A grown Codex child moves its root's spend tree.
    grow(nativeFile, 200);
    assert.equal((await activate(5)).rereads, 1, 'only the Codex root of the grown child rereads');
    assert.deepEqual(await activate(6), { visits: 2, rereads: 0, bytes: 0 }, 'the reread Codex facts were not saved');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('an unchanged finished Claude dispatched session with subagents reads its spend once across passes and reloads', async () => {
  const directory = tempDir('claude-root-reread-');
  const cache = path.join(directory, 'derived-cache.json');
  const rootId = '4f4bf298-958f-4751-8782-d8688ff808a6';
  const parentFile = path.join(directory, 'parent.jsonl');
  const rootFile = path.join(directory, rootId + '.jsonl');
  const subagents = path.join(directory, rootId, 'subagents');
  const childIds = ['a1', 'a2'];
  const write = (file: string, rows: unknown[]) =>
    fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  fs.mkdirSync(subagents, { recursive: true });
  write(
    parentFile,
    claudeDispatchTranscript('claude --bg review', 'backgrounded · 4f4bf298 · Review', 'dispatch-claude'),
  );
  const padding = 'x'.repeat(100 * 1024);
  write(
    rootFile,
    [
      { type: 'user', cwd: directory, timestamp: timestamp(0), message: { role: 'user', content: 'Review' } },
      ...Array.from({ length: 100 }, (_, index) => ({
        type: 'user',
        timestamp: timestamp(1),
        message: { role: 'user', content: `${index} ${padding}` },
      })),
      ...childIds.flatMap((id) => [
        {
          type: 'assistant',
          timestamp: timestamp(2),
          message: {
            role: 'assistant',
            model: 'claude-sonnet-4-20250514',
            usage: { input_tokens: 7, output_tokens: 1 },
            content: [{ type: 'tool_use', name: 'Agent', id: `launch-${id}`, input: { prompt: 'work' } }],
          },
        },
        {
          type: 'user',
          timestamp: timestamp(3),
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `launch-${id}`, content: 'done' }] },
          toolUseResult: { agentId: id, status: 'completed' },
        },
      ]),
      {
        type: 'assistant',
        timestamp: timestamp(4),
        message: {
          role: 'assistant',
          stop_reason: 'end_turn',
          content: 'Finished',
          model: 'claude-sonnet-4-20250514',
          usage: { input_tokens: 7, output_tokens: 1 },
        },
      },
      // Record identities let a repeated-record map that does not cover the file hide the tail's outcome.
    ].map((row, index) => ({ uuid: `root-${index}`, ...row })),
  );
  for (const id of childIds) {
    fs.writeFileSync(path.join(subagents, `agent-${id}.meta.json`), JSON.stringify({ toolUseId: `launch-${id}` }));
    write(path.join(subagents, `agent-${id}.jsonl`), [
      { type: 'user', cwd: directory, timestamp: timestamp(2), message: { role: 'user', content: 'work' } },
      {
        type: 'assistant',
        timestamp: timestamp(3),
        message: {
          role: 'assistant',
          stop_reason: 'end_turn',
          content: 'done',
          model: 'claude-sonnet-4-20250514',
          usage: { input_tokens: 3, output_tokens: 2 },
        },
      },
    ]);
  }
  for (const file of [rootFile, ...childIds.map((id) => path.join(subagents, `agent-${id}.jsonl`))])
    fs.utimesSync(file, 100, 100);
  const session = (file: string, sessionId: string) => ({
    file,
    sessionId,
    agent: 'claude' as const,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session(parentFile, 'parent'), session(rootFile, rootId)],
    catalog: [session(parentFile, 'parent'), session(rootFile, rootId)],
    repositoryRoots: [directory],
  });
  type Spend = { visits: number; rereads: number; bytes: number };
  // Each activation starts a new worker from the saved store and saves its rows when `steps` end. A step runs
  // one complete discovery pass, or reads the root's metadata as the session list does and waits until the
  // worker's repeated-record map covers the root. The worker clock moves a minute forward on every read of it.
  const activate = async (generation: number, steps: Array<'pass' | 'covered'>) => {
    const covered: string[] = [];
    const worker = new ProgressiveWorker(
      'performance.now = () => 0; { let at = Date.UTC(2026, 0, 2); Date.now = () => (at += 60_000); }' + source,
      undefined,
      (file) => covered.push(file),
    );
    const passes: Array<Spend & { facts: unknown }> = [];
    try {
      const restored = loadDerivedCache(cache);
      let entries = [...restored.claudeChildReferences];
      let discovery = restored.discovery;
      for (const step of steps) {
        if (step === 'covered') {
          const seen = covered.length;
          await worker.run(
            { kind: 'metadata', session: session(rootFile, rootId) },
            generation,
            new AbortController().signal,
          );
          await vi.waitFor(() => assert.ok(covered.slice(seen).includes(rootFile), 'the root map never covered'), {
            timeout: 10_000,
          });
          continue;
        }
        const current = { visits: 0, rereads: 0, bytes: 0, facts: undefined as unknown };
        for (let reply = 0; ; reply++) {
          assert.ok(reply < 200, 'discovery never completed its captured inputs');
          const result = await worker.run(
            { ...request(), referenceEntries: entries, discovery },
            generation,
            new AbortController().signal,
          );
          assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
          assert.ok(result.value.charges, 'the reply carried no discovery charges');
          current.visits += result.value.charges.dispatchSpendVisits;
          current.rereads += result.value.charges.dispatchSpendRereads;
          current.bytes += result.value.charges.dispatchSpendBytes;
          entries = result.value.referenceEntries;
          discovery = result.value.checkpoint;
          if (result.value.kind === 'claude-children' && !result.value.continuation) {
            current.facts = result.value.dispatchFacts.find((fact) => fact.sessionId === rootId);
            break;
          }
        }
        passes.push(current);
      }
      saveDerivedCache(cache, [], entries, [], undefined, discovery);
      return passes;
    } finally {
      worker.stop();
    }
  };
  const spendOf = ({ visits, rereads, bytes }: Spend) => ({ visits, rereads, bytes });
  const treeBytes = () =>
    [rootFile, ...childIds.map((id) => path.join(subagents, `agent-${id}.jsonl`))].reduce(
      (sum, file) => sum + fs.statSync(file).size,
      0,
    );
  // The activity read of a dispatched session takes a 256 KiB tail and the earlier records its answer needs.
  const activityWindow = 2 * 256 * 1024;
  try {
    // A worker whose map covers the root before discovery reads the true facts.
    const [truth] = await activate(1, ['covered', 'pass']);
    fs.rmSync(cache);
    const unfinished = (facts: unknown) => (facts as { spend: { unfinished?: boolean } }).spend.unfinished === true;
    assert.ok(!unfinished(truth.facts), 'a finished session read as unfinished');
    // A worker that saves its facts before its map covers the root saves them uncovered. A later worker whose
    // map covers the root before discovery visits it reads only their activity again.
    await activate(2, ['pass']);
    const [seeded] = await activate(3, ['covered', 'pass']);
    assert.equal(seeded.rereads, 0, 'uncovered saved facts read their spend again');
    assert.ok(seeded.bytes <= activityWindow, `uncovered saved facts read ${seeded.bytes} bytes`);
    assert.deepEqual(seeded.facts, truth.facts, 'uncovered saved facts kept the hidden outcome');
    fs.rmSync(cache);
    // A cold worker reads the tree once. Its map does not cover the root yet, so the tail's outcome stays hidden.
    // Coverage of the map then reads only the activity window again, and the facts take the true outcome.
    const [cold, afterCoverage, settled] = await activate(4, ['pass', 'covered', 'pass', 'pass']);
    assert.equal(cold.rereads, 1);
    assert.ok(cold.bytes >= treeBytes(), 'the first pass did not read the dispatched session');
    assert.ok(unfinished(cold.facts), 'the fixture outcome was visible without a covering map');
    assert.equal(afterCoverage.rereads, 0, 'map coverage read the unchanged spend again');
    assert.ok(afterCoverage.bytes <= activityWindow, `map coverage read ${afterCoverage.bytes} bytes`);
    assert.deepEqual(afterCoverage.facts, truth.facts, 'map coverage left the hidden outcome in the facts');
    assert.deepEqual(spendOf(settled), { visits: 1, rereads: 0, bytes: 0 }, 'a later pass read the session again');
    // A reload reuses the saved facts, and the session list's map coverage leaves them alone.
    const reload = await activate(5, ['pass', 'covered', 'pass']);
    assert.equal(reload[0].rereads, 0, 'a reload read the unchanged session again');
    assert.ok(reload[0].bytes < 1024, `a reload read ${reload[0].bytes} bytes`);
    assert.deepEqual(spendOf(reload[1]), { visits: 1, rereads: 0, bytes: 0 }, 'map coverage after a reload read again');
    assert.deepEqual(reload[1].facts, truth.facts, 'a reload changed the saved facts');
    // A grown root reads its spend tree once in a new worker.
    fs.appendFileSync(rootFile, JSON.stringify({ type: 'ignored', text: 'y'.repeat(1000) }) + '\n');
    fs.utimesSync(rootFile, 200, 200);
    const grown = await activate(6, ['pass', 'covered', 'pass']);
    assert.equal(grown[0].rereads, 1, 'a grown root kept its old spend');
    assert.ok(grown[0].bytes >= fs.statSync(rootFile).size && grown[0].bytes < 2 * treeBytes());
    assert.equal(grown[1].rereads, 0, 'map coverage read the grown root again');
    assert.ok(grown[1].bytes <= activityWindow, `map coverage read ${grown[1].bytes} bytes`);
    // A grown subagent moves the spend tree, so the root reads again.
    fs.appendFileSync(path.join(subagents, 'agent-a1.jsonl'), JSON.stringify({ type: 'ignored' }) + '\n');
    fs.utimesSync(path.join(subagents, 'agent-a1.jsonl'), 200, 200);
    const [child] = await activate(7, ['pass']);
    assert.equal(child.rereads, 1, 'a grown subagent kept the old spend');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Each case keeps one read unfinished after the other finishes: the root's person scan, or the child's spend.
test.each([
  ['person', 12, 16],
  ['spend', 1, 96],
] as const)(
  'a dispatched session saves no spend facts while its %s read is unfinished',
  async (_read, rootBlocks, childBlocks) => {
    const directory = tempDir('unfinished-dispatch-facts-');
    const rootId = 'aaaaaaaa-1111-1111-1111-111111111111';
    const childId = 'a1aaaaaa-2222-2222-2222-222222222222';
    const parentFile = path.join(directory, 'parent.jsonl');
    const rootFile = path.join(directory, rootId + '.jsonl');
    const childFile = path.join(directory, childId + '.jsonl');
    fs.writeFileSync(
      parentFile,
      claudeDispatchTranscript(
        'python child.py --arc-dispatch',
        `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${rootId}","owned":true}`,
      )
        .map((record) => JSON.stringify(record) + '\n')
        .join(''),
    );
    const rollout = (file: string, sessionId: string, blocks: number, parentThreadId?: string) => {
      const record = (type: string, payload: object) =>
        JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
      fs.writeFileSync(
        file,
        record('session_meta', {
          id: sessionId,
          cwd: directory,
          source: 'exec',
          ...(parentThreadId ? { parent_thread_id: parentThreadId } : {}),
        }) +
          record('event_msg', { type: 'task_started', turn_id: 'work' }) +
          record('turn_context', { turn_id: 'work', model: 'gpt-6.1-sol' }) +
          record('event_msg', { type: 'user_message', message: 'work' }) +
          Array.from({ length: blocks }, () => record('ignored', { text: 'x'.repeat(65500) })).join('') +
          record('event_msg', {
            type: 'token_count',
            info: {
              last_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
              total_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
            },
          }) +
          record('event_msg', { type: 'task_complete', turn_id: 'work' }),
      );
      fs.utimesSync(file, 100, 100);
    };
    // The root's person scan reads 256 KiB a pass, and the child's spend read stops at each clock slice.
    rollout(rootFile, rootId, rootBlocks);
    rollout(childFile, childId, childBlocks, rootId);
    const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
      file,
      sessionId,
      agent,
      ...revisionOf(fs.statSync(file, { bigint: true })),
    });
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [session(parentFile, 'parent', 'claude'), session(rootFile, rootId, 'codex')],
      catalog: [session(parentFile, 'parent', 'claude'), session(rootFile, rootId, 'codex')],
      codexChildren: [
        {
          file: childFile,
          threadId: childId,
          parentThreadId: rootId,
          agentPath: null,
          openedAt: null,
          startedAt: null,
          threadSource: null,
          backgroundReview: false,
        },
      ],
      repositoryRoots: [directory],
    });
    // Each read costs one millisecond of the worker clock, so the child's spend read spans passes.
    const worker = new ProgressiveWorker(
      `const clockFs = require('node:fs'); let readClock = 0; performance.now = () => readClock;
    const clockRead = clockFs.readSync; clockFs.readSync = function (...args) { readClock++; return clockRead.apply(this, args); };` +
        source,
    );
    try {
      let entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [];
      let unfinished = 0;
      for (let pass = 0; pass < 40; pass++) {
        const result = await worker.run({ ...request(), referenceEntries: entries }, 1, new AbortController().signal);
        assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
        entries = result.value.referenceEntries;
        if (result.value.kind !== 'claude-children') continue;
        const saved = entries.find(([file]) => file === normalizeFsPath(rootFile))?.[1].dispatch;
        if (result.value.continuation) {
          unfinished++;
          assert.equal(saved, undefined, `pass ${pass} saved the facts of an unfinished read`);
          continue;
        }
        assert.ok(unfinished >= 2, 'the reads finished before the fixture reached an unfinished pass');
        assert.equal(saved?.facts.spend.partial, false, 'the finished read saved no complete facts');
        assert.equal(saved.facts.spend.models[0]?.usage.output, 6);
        return;
      }
      throw new Error('dispatched spend never settled');
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('discovery publishes bounded delegated spend and reuses completed sources after worker replacement', async () => {
  const directory = tempDir('bounded-dispatch-spend-');
  const id = 'aaaaaaaa-1111-1111-1111-111111111111';
  const nestedId = 'bbbbbbbb-1111-1111-1111-111111111111';
  const parentFile = path.join(directory, 'parent.jsonl');
  const childFile = path.join(directory, id + '.jsonl');
  const nestedFile = path.join(directory, nestedId + '.jsonl');
  fs.writeFileSync(
    parentFile,
    claudeDispatchTranscript(
      'python child.py --arc-dispatch',
      `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${id}","owned":true}`,
    )
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  const write = (file: string, sessionId: string, parentThreadId?: string) => {
    const record = (type: string, payload: object) => JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
    fs.writeFileSync(
      file,
      record('session_meta', {
        id: sessionId,
        cwd: directory,
        source: 'exec',
        ...(parentThreadId ? { parent_thread_id: parentThreadId } : {}),
      }) +
        record('event_msg', { type: 'task_started', turn_id: 'work' }) +
        record('turn_context', { turn_id: 'work', model: 'gpt-6.1-sol' }) +
        record('event_msg', { type: 'user_message', message: 'work' }) +
        Array.from({ length: 48 }, () => record('ignored', { text: 'x'.repeat(65500) })).join('') +
        record('event_msg', {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
            total_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
          },
        }) +
        record('event_msg', { type: 'task_complete', turn_id: 'work' }),
    );
  };
  write(childFile, id);
  write(nestedFile, nestedId, id);
  const session = (file: string, sessionId: string, agent: 'claude' | 'codex') => ({
    file,
    sessionId,
    agent,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  const children = [
    {
      file: nestedFile,
      threadId: nestedId,
      parentThreadId: id,
      agentPath: null,
      openedAt: null,
      startedAt: null,
      threadSource: null,
      backgroundReview: false,
    },
  ];
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session(parentFile, 'parent', 'claude')],
    catalog: [session(parentFile, 'parent', 'claude'), session(childFile, id, 'codex')],
    codexChildren: children,
    repositoryRoots: [directory],
  });
  // The clock makes each quantum deterministic while the reader still parses real fixture bytes.
  const worker = new ProgressiveWorker(
    source +
      '\nlet quantumClock = 0; performance.now = () => ++quantumClock; Date.now = () => ' +
      (Date.now() + 7_200_000) +
      ';',
  );
  let replaced = false;
  let total = 0;
  let firstBytes = 0;
  try {
    let complete = false;
    for (let attempt = 0; attempt < 100 && !complete; attempt++) {
      const result = await worker.run(request(), attempt, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children');
      assert.equal(result.value.complete, true, 'qualified relationships waited for complete cost figures');
      assert.ok(result.value.references.some((reference) => reference.sessionId === id));
      const bytes = result.value.charges!.dispatchSpendBytes;
      total += bytes;
      if (!attempt) firstBytes = bytes;
      assert.ok(bytes <= 2 * 1024 * 1024, `one discovery request read ${bytes} delegated spend bytes`);
      if (!replaced && (worker as any).dispatchSpends.has(childFile)) {
        assert.equal(result.value.dispatchFacts[0].spend.partial, true);
        worker.stop();
        replaced = true;
      }
      complete = !result.value.continuation;
      if (complete) {
        assert.equal(result.value.dispatchFacts[0].spend.found, true);
        assert.equal(result.value.dispatchFacts[0].spend.models[0].usage.output, 6);
      }
    }
    assert.equal(replaced, true, 'the fixture never replaced a worker with completed reusable work');
    assert.equal(complete, true, 'finite delegated work never completed across repeated refreshes');
    assert.ok(
      total < 4 * (fs.statSync(childFile).size + fs.statSync(nestedFile).size),
      `completed work was reread: ${total}, first ${firstBytes}`,
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a Claude parent left unfinished by its quantum ends the pass on the transcript allowance', async () => {
  const directory = tempDir('transcript-pass-end-');
  const file = path.join(directory, 'parent.jsonl');
  fs.writeFileSync(
    file,
    Array.from(
      { length: 8 },
      (_, index) => JSON.stringify({ type: 'ignored', index, text: 'x'.repeat(12 * 1024) }) + '\n',
    ).join(''),
  );
  const parent = {
    file,
    sessionId: 'parent',
    agent: 'claude' as const,
    ...revisionOf(fs.statSync(file, { bigint: true })),
  };
  const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(directory)};` + source);
  try {
    const result = await worker.run(
      {
        kind: 'claude-children',
        parents: [parent],
        catalog: [parent],
        repositoryRoots: [directory],
        quantumBytes: 24 * 1024,
      },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children-progress', result?.value.kind);
    const charges = result.value.charges;
    assert.deepEqual(
      [charges.transcriptPassEnds, charges.receiptPassEnds, charges.otherPassEnds],
      [1, 0, 0],
      JSON.stringify(charges),
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a dispatched spend aggregate settles in bounded passes after earlier dispatched sessions spend the pass clock', async () => {
  const directory = tempDir('starved-dispatch-spend-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const claudeIds = Array.from({ length: 8 }, (_, index) => `${index}ccccccc-1111-1111-1111-111111111111`);
  const rootId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const childIds = ['a1', 'a2', 'a3'].map((prefix) => `${prefix}aaaaaa-2222-2222-2222-222222222222`);
  const waitingIds = ['bbbbbbbb-1111-1111-1111-111111111111', 'dddddddd-1111-1111-1111-111111111111'];
  const launch = (agent: string, sessionId: string, index: number) =>
    claudeDispatchTranscript(
      'python child.py --arc-dispatch',
      `ARC_DISPATCH_SESSION={"agent":"${agent}","session_id":"${sessionId}","owned":true}`,
      `dispatch-${index}`,
    );
  // Claude dispatched sessions come first, so their reads reach the pass before the Codex root does.
  const launches = [
    ...claudeIds.map((sessionId) => ['claude', sessionId] as const),
    ['codex', rootId] as const,
    ...waitingIds.map((sessionId) => ['codex', sessionId] as const),
  ];
  fs.writeFileSync(
    parentFile,
    launches
      .flatMap(([agent, sessionId], index) => launch(agent, sessionId, index))
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  const filler = (blocks: number, record: (text: string) => string) =>
    Array.from({ length: blocks }, () => record('x'.repeat(65500))).join('');
  for (const sessionId of claudeIds)
    fs.writeFileSync(
      path.join(directory, sessionId + '.jsonl'),
      JSON.stringify({ type: 'user', cwd: directory, timestamp: timestamp(0), message: { content: 'work' } }) +
        '\n' +
        filler(4, (text) => JSON.stringify({ type: 'ignored', text }) + '\n') +
        JSON.stringify({
          type: 'assistant',
          timestamp: timestamp(1),
          message: {
            model: 'claude-sonnet-4-6',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'done' }],
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        }) +
        '\n',
    );
  const rollout = (sessionId: string, blocks: number, parentThreadId?: string) => {
    const record = (type: string, payload: object) => JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
    fs.writeFileSync(
      path.join(directory, sessionId + '.jsonl'),
      record('session_meta', {
        id: sessionId,
        cwd: directory,
        source: 'exec',
        ...(parentThreadId ? { parent_thread_id: parentThreadId } : {}),
      }) +
        record('event_msg', { type: 'task_started', turn_id: 'work' }) +
        record('turn_context', { turn_id: 'work', model: 'gpt-6.1-sol' }) +
        record('event_msg', { type: 'user_message', message: 'work' }) +
        filler(blocks, (text) => record('ignored', { text })) +
        record('event_msg', {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
            total_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
          },
        }) +
        record('event_msg', { type: 'task_complete', turn_id: 'work' }),
    );
  };
  rollout(rootId, 1);
  for (const childId of childIds) rollout(childId, 16, rootId);
  for (const sessionId of waitingIds) rollout(sessionId, 1);
  const session = (sessionId: string, agent: 'claude' | 'codex') => {
    const file = path.join(directory, sessionId + '.jsonl');
    return { file, sessionId, agent, ...revisionOf(fs.statSync(file, { bigint: true })) };
  };
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session('parent', 'claude')],
    catalog: [
      session('parent', 'claude'),
      ...claudeIds.map((sessionId) => session(sessionId, 'claude')),
      ...[rootId, ...waitingIds].map((sessionId) => session(sessionId, 'codex')),
    ],
    codexChildren: childIds.map((threadId) => ({
      file: path.join(directory, threadId + '.jsonl'),
      threadId,
      parentThreadId: rootId,
      agentPath: null,
      openedAt: null,
      startedAt: null,
      threadSource: null,
      backgroundReview: false,
    })),
    repositoryRoots: [directory],
  });
  // Each read costs one millisecond of the worker clock, so the Claude rereads spend more than one slice per pass.
  const worker = new ProgressiveWorker(
    `const clockFs = require('node:fs'); let readClock = 0; performance.now = () => readClock;
    const clockRead = clockFs.readSync; const clockReadFile = clockFs.readFileSync;
    clockFs.readSync = function (...args) { readClock++; return clockRead.apply(this, args); };
    clockFs.readFileSync = function (...args) { readClock++; return clockReadFile.apply(this, args); };
    Date.now = () => ${Date.now() + 7_200_000};` + source,
  );
  const sizes = (ids: string[]) =>
    ids.reduce((sum, id) => sum + fs.statSync(path.join(directory, id + '.jsonl')).size, 0);
  const codexRoots = sizes([rootId, ...waitingIds]);
  const aggregateSources = sizes([rootId, ...childIds, ...waitingIds]);
  try {
    const advancements: number[] = [];
    const split = { person: 0, aggregate: 0, bytes: 0, time: 0, source: 0, remainingBytes: 0, remainingMs: 0 };
    let settled: ProgressiveResult | null = null;
    let windows = 0;
    for (let pass = 0; pass < 12 && !settled; pass++) {
      const claudeBytes = sizes(claudeIds);
      const result = await worker.run(request(), 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
      // Live Claude dispatched sessions grow between passes, so every pass rereads them before the Codex root.
      for (const sessionId of claudeIds)
        fs.appendFileSync(path.join(directory, sessionId + '.jsonl'), JSON.stringify({ type: 'ignored', pass }) + '\n');
      if (result.value.kind !== 'claude-children') continue;
      const charges = result.value.charges!;
      advancements.push(charges.dispatchSpendParserAdvancements);
      // Each reader's bytes are its own: whole Claude rereads, one person scan of each quiet Codex root, and the aggregate reads.
      assert.equal(charges.dispatchClaudeSpendBytes, claudeBytes, `Claude spend bytes in window ${windows}`);
      if (windows === 0)
        assert.ok(
          charges.dispatchPersonBytes >= codexRoots && charges.dispatchPersonBytes <= codexRoots + 3 * 64 * 1024,
          `person scan bytes ${charges.dispatchPersonBytes} for ${codexRoots} bytes of Codex roots`,
        );
      else assert.equal(charges.dispatchPersonBytes, 0, `person scan bytes in window ${windows}`);
      assert.ok(
        charges.dispatchPersonBytes + charges.dispatchAggregateBytes + charges.dispatchClaudeSpendBytes <=
          charges.dispatchSpendBytes,
      );
      assert.ok(charges.passMs >= charges.dispatchSpendMs && charges.passMs > 0, JSON.stringify(charges));
      split.person += charges.dispatchPersonBytes;
      split.aggregate += charges.dispatchAggregateBytes;
      split.bytes += charges.dispatchSpendAggregateExhaustedBytes;
      split.time += charges.dispatchSpendAggregateExhaustedTime;
      split.source += charges.dispatchSpendAggregateExhaustedSource;
      split.remainingBytes += charges.dispatchAggregateRemainingBytes;
      split.remainingMs += charges.dispatchAggregateRemainingMs;
      windows++;
      if (!result.value.continuation) settled = result;
    }
    assert.ok(
      settled?.value.kind === 'claude-children',
      `dispatched spend never settled. Parser advancements per pass: ${advancements.join(', ')}`,
    );
    const facts = new Map(settled.value.dispatchFacts.map((fact) => [fact.sessionId, fact]));
    assert.equal(facts.get(rootId)?.spend.found, true);
    assert.equal(facts.get(rootId)?.spend.partial, false);
    assert.equal(facts.get(rootId)?.spend.models[0]?.usage.output, 12, 'the root and its three children each add 3');
    for (const sessionId of waitingIds) assert.equal(facts.get(sessionId)?.spend.found, true);
    // The aggregates read each source once, with a bounded overlap per file, and on this clock every unfinished aggregate
    // stops on the pass time.
    assert.ok(
      split.aggregate >= aggregateSources && split.aggregate <= aggregateSources + 6 * 64 * 1024,
      `${JSON.stringify(split)} for ${aggregateSources} bytes of aggregate sources`,
    );
    assert.ok(split.time > 0 && split.bytes === 0 && split.source === 0, JSON.stringify(split));
    assert.ok(split.remainingMs <= 0 && split.remainingBytes > 0, JSON.stringify(split));
    // With the clock still and a 64 KiB pass budget, an aggregate stops on bytes and leaves no byte budget.
    const bytesWorker = new ProgressiveWorker('performance.now=()=>0;' + dispatchWorkerSource(64));
    try {
      const stops = { bytes: 0, time: 0, remainingBytes: 0 };
      for (let pass = 0; pass < 12 && !stops.bytes; pass++) {
        const result = await bytesWorker.run(request(), 1, new AbortController().signal);
        if (result?.value.kind !== 'claude-children') continue;
        stops.bytes += result.value.charges!.dispatchSpendAggregateExhaustedBytes;
        stops.time += result.value.charges!.dispatchSpendAggregateExhaustedTime;
        stops.remainingBytes += result.value.charges!.dispatchAggregateRemainingBytes;
      }
      assert.ok(stops.bytes > 0 && stops.time === 0 && stops.remainingBytes <= 0, JSON.stringify(stops));
    } finally {
      bytesWorker.stop();
    }
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A 64 KiB pass budget leaves the spend aggregate pending beside the person scan. With 8 MiB the aggregate settles in the
// first pass, and only the person scan stays unfinished.
for (const [budgetKiB, unfinishedWork] of [
  [64, 'spend aggregate and person scan'],
  [8192, 'person scan'],
] as const)
  test(`settled members publish while a Codex root's ${unfinishedWork} is unfinished, and spend-only passes refine its facts`, async () => {
    const directory = tempDir('partial-spend-publication-');
    const parentFile = path.join(directory, 'parent.jsonl');
    const rootId = 'aaaaaaaa-3333-3333-3333-333333333333';
    fs.writeFileSync(
      parentFile,
      claudeDispatchTranscript(
        'python child.py --arc-dispatch',
        `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${rootId}","owned":true}`,
        'dispatch-0',
      )
        .map((record) => JSON.stringify(record) + '\n')
        .join(''),
    );
    const record = (type: string, payload: object) => JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
    // Eight 64 KiB records put the root past one 256 KiB person step, so its person scan needs more than one pass.
    fs.writeFileSync(
      path.join(directory, rootId + '.jsonl'),
      record('session_meta', { id: rootId, cwd: directory, source: 'exec' }) +
        record('event_msg', { type: 'task_started', turn_id: 'work' }) +
        record('turn_context', { turn_id: 'work', model: 'gpt-6.1-sol' }) +
        record('event_msg', { type: 'user_message', message: 'work' }) +
        Array.from({ length: 8 }, () => record('ignored', { text: 'x'.repeat(65500) })).join('') +
        record('event_msg', {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
            total_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
          },
        }) +
        record('event_msg', { type: 'task_complete', turn_id: 'work' }),
    );
    const session = (sessionId: string, agent: 'claude' | 'codex') => {
      const file = path.join(directory, sessionId + '.jsonl');
      return { file, sessionId, agent, ...revisionOf(fs.statSync(file, { bigint: true })) };
    };
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [session('parent', 'claude')],
      catalog: [session('parent', 'claude'), session(rootId, 'codex')],
      codexChildren: [],
      repositoryRoots: [directory],
    });
    const worker = new ProgressiveWorker(
      `performance.now = () => 0; Date.now = () => ${Date.now() + 7_200_000};` + dispatchWorkerSource(budgetKiB),
    );
    const signal = new AbortController().signal;
    try {
      const other = await worker.run(
        { ...request(), repositoryRoots: [path.join(directory, 'other')], spendOnly: true },
        1,
        signal,
      );
      assert.deepEqual(
        other?.value,
        { kind: 'dispatch-spend', held: false },
        'a worker without a complete reply refined spend',
      );
      let published: Extract<import('./progressiveworker').ProgressiveValue, { kind: 'claude-children' }> | null = null;
      for (let pass = 0; pass < 8 && !published; pass++) {
        const result = await worker.run(request(), 1, signal);
        if (result?.value.kind === 'claude-children') published = result.value;
      }
      assert.ok(published, 'discovery never returned a complete reply');
      assert.equal(published.continuation, true, 'the spend of the root settled in its first pass');
      assert.equal(published.membershipSettled, true, 'settled members waited for dispatched spend');
      const first = published.dispatchFacts.find((facts) => facts.sessionId === rootId);
      // A pending aggregate marks the spend partial. Complete totals stay exact, and the unfinished person scan marks the
      // root unfinished, which draws its figure as a lower bound.
      assert.equal(first?.spend.partial, budgetKiB === 64, 'the partial mark does not follow the spend aggregate');
      assert.equal(first?.spend.unfinished, true, 'the root read as finished before its person scan ended');
      assert.equal(first?.personPending, true, 'an unfinished person scan read as a final classification');
      let refined: Extract<
        import('./progressiveworker').ProgressiveValue,
        { kind: 'dispatch-spend'; held: true }
      > | null = null;
      let passes = 0;
      for (; passes < 32 && !refined; passes++) {
        const result = await worker.run({ ...request(), spendOnly: true }, 1, signal);
        assert.ok(result?.value.kind === 'dispatch-spend' && result.value.held, 'a spend-only request ran discovery');
        const { childHeadFiles, receiptEntries, parentChecks } = result.value.charges;
        assert.deepEqual(
          { childHeadFiles, receiptEntries, parentChecks },
          { childHeadFiles: 0, receiptEntries: 0, parentChecks: 0 },
        );
        if (!result.value.continuation) refined = result.value;
      }
      assert.ok(refined, 'spend-only passes never settled the root');
      if (budgetKiB === 64)
        assert.ok(passes > 1, 'the root settled in one spend-only pass, so the passes refined nothing');
      const facts = refined.dispatchFacts.find((one) => one.sessionId === rootId);
      assert.equal(facts?.spend.found, true);
      assert.equal(facts?.spend.partial, false);
      assert.notEqual(facts?.spend.unfinished, true);
      assert.equal(facts?.personPending, undefined);
      assert.equal(facts?.spend.models[0]?.usage.output, 3);
      // The pass that settles the root returns its saved facts, so the host can save them before any reload.
      const saved = refined.savedDispatch.find(([file]) => file.toLowerCase().endsWith(rootId + '.jsonl'));
      assert.equal(saved?.[1]?.facts.spend.found, true, 'the settled facts did not leave the worker');
      // The next spend-only pass passes over the settled root and reads nothing, so the tail ends with it. A root whose
      // file grew is visited again.
      const spendPass = async () => {
        const result = await worker.run({ ...request(), spendOnly: true }, 1, signal);
        assert.ok(result?.value.kind === 'dispatch-spend' && result.value.held, 'a spend-only request ran discovery');
        const { dispatchSpendVisits, dispatchSpendSettledSkips, dispatchSpendOnlyPasses, dispatchSpendPasses } =
          result.value.charges;
        return {
          visits: dispatchSpendVisits,
          skips: dispatchSpendSettledSkips,
          passes: [dispatchSpendOnlyPasses, dispatchSpendPasses],
          read: result.value.charges.dispatchSpendBytes > 0,
          continuation: result.value.continuation,
        };
      };
      assert.deepEqual(await spendPass(), { visits: 0, skips: 1, passes: [1, 1], read: false, continuation: false });
      fs.appendFileSync(path.join(directory, rootId + '.jsonl'), record('ignored', { text: 'more' }));
      // A 64 KiB budget reads the grown root over more than one pass.
      assert.deepEqual(await spendPass(), {
        visits: 1,
        skips: 0,
        passes: [1, 1],
        read: true,
        continuation: budgetKiB === 64,
      });
    } finally {
      await stopWorker(worker);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

// A frozen clock holds the slice still, so a 64 KiB budget ends each pass inside the first root that reads.
test('a spend-only pass ends at its first root wait, returns the later roots with their held facts, and the next pass starts at the next root', async () => {
  const directory = tempDir('spend-only-held-roots-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const now = Date.now() + 7_200_000;
  const rootIds = Array.from({ length: 4 }, (_, index) => `${index}ccccccc-4444-4444-4444-444444444444`);
  fs.writeFileSync(
    parentFile,
    rootIds
      .flatMap((sessionId, index) =>
        claudeDispatchTranscript(
          'python child.py --arc-dispatch',
          `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${sessionId}","owned":true}`,
          `dispatch-${index}`,
        ),
      )
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  const record = (type: string, payload: object) => JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
  // Each root of about 330 KB needs several 64 KiB slices.
  for (const rootId of rootIds)
    fs.writeFileSync(
      path.join(directory, rootId + '.jsonl'),
      record('session_meta', { id: rootId, cwd: directory, source: 'exec' }) +
        record('event_msg', { type: 'task_started', turn_id: 'work' }) +
        record('turn_context', { turn_id: 'work', model: 'gpt-6.1-sol' }) +
        record('event_msg', { type: 'user_message', message: 'work' }) +
        Array.from({ length: 5 }, () => record('ignored', { text: 'x'.repeat(65500) })).join('') +
        record('event_msg', { type: 'task_complete', turn_id: 'work' }),
    );
  const session = (sessionId: string, agent: 'claude' | 'codex') => {
    const file = path.join(directory, sessionId + '.jsonl');
    return { file, sessionId, agent, ...revisionOf(fs.statSync(file, { bigint: true })) };
  };
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session('parent', 'claude')],
    catalog: [session('parent', 'claude'), ...rootIds.map((sessionId) => session(sessionId, 'codex'))],
    codexChildren: [],
    repositoryRoots: [directory],
  });
  const worker = new ProgressiveWorker(
    `performance.now = () => 0; Date.now = () => ${now};` + dispatchWorkerSource(64),
  );
  const signal = new AbortController().signal;
  const fullPass = async () => {
    for (let pass = 0; pass < 8; pass++) {
      const result = await worker.run(request(), 1, signal);
      if (result?.value.kind === 'claude-children') return result.value;
    }
    throw new Error('discovery never returned a complete reply');
  };
  const spendPass = async () => {
    const result = await worker.run({ ...request(), spendOnly: true }, 1, signal);
    assert.ok(result?.value.kind === 'dispatch-spend' && result.value.held, 'a spend-only request ran discovery');
    return result.value;
  };
  try {
    const published = await fullPass();
    assert.equal(published.membershipSettled, true);
    assert.equal(published.continuation, true, 'a root settled in the first pass');
    const before = new Map(published.dispatchFacts.map((facts) => [facts.sessionId, facts]));
    const first = await spendPass();
    assert.deepEqual(
      {
        visited: Object.keys(first.dispatchRoots),
        visits: first.charges.dispatchSpendVisits,
        held: first.charges.dispatchSpendHeldRoots,
        continuation: first.continuation,
      },
      { visited: [rootIds[0]], visits: 1, held: rootIds.length - 1, continuation: true },
      'the pass visited the roots behind its spent slice',
    );
    assert.deepEqual(
      first.dispatchFacts.map((facts) => facts.sessionId),
      rootIds,
      'the reply left reference order',
    );
    for (const sessionId of rootIds.slice(1))
      assert.deepEqual(
        first.dispatchFacts.find((facts) => facts.sessionId === sessionId),
        before.get(sessionId),
        `held root ${sessionId} changed its facts`,
      );
    const second = await spendPass();
    assert.deepEqual(
      { visited: Object.keys(second.dispatchRoots), held: second.charges.dispatchSpendHeldRoots },
      { visited: [rootIds[1]], held: rootIds.length - 1 },
      'the next pass did not start at the next root',
    );
    const full = await fullPass();
    assert.equal(full.charges!.dispatchSpendVisits, rootIds.length, 'a full pass did not visit every root');
    assert.equal(full.charges!.dispatchSpendHeldRoots, 0);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A 64 KiB budget is spent by a root of exactly 64 KiB, which finishes in that one 64 KiB chunk.
test('a held root asks for another pass when the root that spent the slice finished, and that pass reads its grown file', async () => {
  const directory = tempDir('spend-only-held-grown-');
  const rootIds = ['0ddddddd-5555-5555-5555-555555555555', '1ddddddd-5555-5555-5555-555555555555'];
  fs.writeFileSync(
    path.join(directory, 'parent.jsonl'),
    rootIds
      .flatMap((sessionId, index) =>
        claudeDispatchTranscript(
          'python child.py --arc-dispatch',
          `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${sessionId}","owned":true}`,
          `dispatch-${index}`,
        ),
      )
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  const record = (type: string, payload: object) => JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
  const usage = (output: number) =>
    record('event_msg', {
      type: 'token_count',
      info: {
        last_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
        total_token_usage: { input_tokens: 10, output_tokens: output, total_tokens: 10 + output },
      },
    });
  const rollout = (rootId: string) => path.join(directory, rootId + '.jsonl');
  for (const rootId of rootIds)
    fs.writeFileSync(
      rollout(rootId),
      record('session_meta', { id: rootId, cwd: directory, source: 'exec' }) +
        record('event_msg', { type: 'task_started', turn_id: 'work' }) +
        record('turn_context', { turn_id: 'work', model: 'gpt-6.1-sol' }) +
        record('event_msg', { type: 'user_message', message: 'work' }) +
        record('ignored', { text: 'x'.repeat(30_000) }) +
        usage(3) +
        record('event_msg', { type: 'task_complete', turn_id: 'work' }),
    );
  const session = (sessionId: string, agent: 'claude' | 'codex') => {
    const file = path.join(directory, sessionId + '.jsonl');
    return { file, sessionId, agent, ...revisionOf(fs.statSync(file, { bigint: true })) };
  };
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session('parent', 'claude')],
    catalog: [session('parent', 'claude'), ...rootIds.map((sessionId) => session(sessionId, 'codex'))],
    codexChildren: [],
    repositoryRoots: [directory],
  });
  const worker = new ProgressiveWorker(
    `performance.now = () => 0; Date.now = () => ${Date.now() + 7_200_000};` + dispatchWorkerSource(64),
  );
  const signal = new AbortController().signal;
  const spendPass = async () => {
    const result = await worker.run({ ...request(), spendOnly: true }, 1, signal);
    assert.ok(result?.value.kind === 'dispatch-spend' && result.value.held, 'a spend-only request ran discovery');
    return result.value;
  };
  const output = (
    reply: { dispatchFacts: { sessionId: string; spend: { models: { usage: { output: number } }[] } }[] },
    rootId: string,
  ) => reply.dispatchFacts.find((facts) => facts.sessionId === rootId)?.spend.models[0]?.usage.output;
  try {
    let published = false;
    for (let pass = 0; pass < 8 && !published; pass++)
      published = (await worker.run(request(), 1, signal))?.value.kind === 'claude-children';
    assert.ok(published, 'discovery never returned a complete reply');
    let settled = false;
    for (let pass = 0; pass < 8 && !settled; pass++) settled = !(await spendPass()).continuation;
    assert.ok(settled, 'spend-only passes never settled both roots');
    // Root 0 finishes on the quantum that spends the slice, and root 1 grew behind it.
    const padding =
      64 * 1024 - fs.statSync(rollout(rootIds[0])).size - Buffer.byteLength(record('ignored', { text: '' }));
    fs.appendFileSync(rollout(rootIds[0]), record('ignored', { text: 'x'.repeat(padding) }));
    fs.appendFileSync(rollout(rootIds[1]), usage(5));
    const first = await spendPass();
    assert.deepEqual(
      {
        visited: Object.keys(first.dispatchRoots),
        held: first.charges.dispatchSpendHeldRoots,
        output: output(first, rootIds[1]),
      },
      { visited: [rootIds[0]], held: 1, output: 3 },
      'the first pass did not spend its slice on root 0',
    );
    assert.equal(first.continuation, true, 'the held root whose file grew asked for no further pass');
    const second = await spendPass();
    assert.ok(rootIds[1] in second.dispatchRoots, 'the next pass did not read the grown root');
    assert.equal(output(second, rootIds[1]), 8, 'the grown root kept its old figure');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('dispatched spend aggregates settle across passes beside a running Codex root and read each file once', async () => {
  const directory = tempDir('spend-aggregate-passes-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const now = Date.now() + 7_200_000;
  const runningId = 'eeeeeeee-1111-1111-1111-111111111111';
  const quietIds = Array.from({ length: 5 }, (_, index) => `${index}aaaaaaa-1111-1111-1111-111111111111`);
  const rootIds = [runningId, ...quietIds];
  const childIds = new Map(
    rootIds.map((rootId, index) => [
      rootId,
      [1, 2].map((child) => `${index}${child}bbbbbb-2222-2222-2222-222222222222`),
    ]),
  );
  // The running root comes first, so it holds the first aggregate before it starts writing again.
  fs.writeFileSync(
    parentFile,
    rootIds
      .flatMap((sessionId, index) =>
        claudeDispatchTranscript(
          'python child.py --arc-dispatch',
          `ARC_DISPATCH_SESSION={"agent":"codex","session_id":"${sessionId}","owned":true}`,
          `dispatch-${index}`,
        ),
      )
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  const record = (type: string, payload: object) => JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
  const rollout = (sessionId: string, blocks: number, finished: boolean, parentThreadId?: string) =>
    fs.writeFileSync(
      path.join(directory, sessionId + '.jsonl'),
      record('session_meta', {
        id: sessionId,
        cwd: directory,
        source: 'exec',
        ...(parentThreadId ? { parent_thread_id: parentThreadId } : {}),
      }) +
        record('event_msg', { type: 'task_started', turn_id: 'work' }) +
        record('turn_context', { turn_id: 'work', model: 'gpt-6.1-sol' }) +
        record('event_msg', { type: 'user_message', message: 'work' }) +
        Array.from({ length: blocks }, () => record('ignored', { text: 'x'.repeat(65500) })).join('') +
        record('event_msg', {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
            total_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
          },
        }) +
        (finished ? record('event_msg', { type: 'task_complete', turn_id: 'work' }) : ''),
    );
  for (const rootId of rootIds) {
    rollout(rootId, 1, rootId !== runningId);
    for (const childId of childIds.get(rootId)!) rollout(childId, 16, true, rootId);
  }
  const session = (sessionId: string, agent: 'claude' | 'codex') => {
    const file = path.join(directory, sessionId + '.jsonl');
    return { file, sessionId, agent, ...revisionOf(fs.statSync(file, { bigint: true })) };
  };
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session('parent', 'claude')],
    catalog: [session('parent', 'claude'), ...rootIds.map((sessionId) => session(sessionId, 'codex'))],
    codexChildren: [...childIds].flatMap(([rootId, ids]) =>
      ids.map((threadId) => ({
        file: path.join(directory, threadId + '.jsonl'),
        threadId,
        parentThreadId: rootId,
        agentPath: null,
        openedAt: null,
        startedAt: null,
        threadSource: null,
        backgroundReview: false,
      })),
    ),
    repositoryRoots: [directory],
  });
  // Each read costs one millisecond of the worker clock, so one pass reads about one child.
  const worker = new ProgressiveWorker(
    `const clockFs = require('node:fs'); let readClock = 0; performance.now = () => readClock;
    const clockRead = clockFs.readSync; const clockReadFile = clockFs.readFileSync;
    clockFs.readSync = function (...args) { readClock++; return clockRead.apply(this, args); };
    clockFs.readFileSync = function (...args) { readClock++; return clockReadFile.apply(this, args); };
    Date.now = () => ${now};` + source,
  );
  try {
    const totals = { passes: 0, rereads: 0, bytes: 0, starts: 0, completions: 0, waits: 0 };
    let running = false;
    let settled: ProgressiveResult | null = null;
    for (let pass = 0; pass < 60 && !settled; pass++) {
      const result = await worker.run(request(), 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
      if (result.value.kind !== 'claude-children') continue;
      const charges = result.value.charges!;
      totals.passes++;
      totals.rereads += charges.dispatchSpendRereads;
      totals.bytes += charges.dispatchSpendBytes;
      totals.starts += charges.dispatchSpendAggregateStarts;
      totals.completions += charges.dispatchSpendAggregateCompletions;
      totals.waits += charges.dispatchSpendRootWaits;
      if (!running && charges.dispatchSpendAggregateStarts) {
        // The first root starts writing a new turn while its aggregate is pending, and it stays running.
        const file = path.join(directory, runningId + '.jsonl');
        fs.appendFileSync(file, record('event_msg', { type: 'task_started', turn_id: 'again' }));
        fs.utimesSync(file, new Date(now - 60_000), new Date(now - 60_000));
        running = true;
        continue;
      }
      if (running && !result.value.continuation) settled = result;
    }
    assert.ok(
      settled?.value.kind === 'claude-children',
      `the quiet roots never settled beside the running root: ${JSON.stringify(totals)}`,
    );
    const facts = new Map(settled.value.dispatchFacts.map((fact) => [fact.sessionId, fact]));
    for (const sessionId of quietIds) {
      assert.equal(facts.get(sessionId)?.spend.partial, false, sessionId);
      assert.equal(facts.get(sessionId)?.spend.models[0]?.usage.output, 9, 'the root and its two children each add 3');
    }
    assert.equal(totals.completions, quietIds.length, JSON.stringify(totals));
    assert.ok(totals.passes <= 20, `settling took ${totals.passes} passes`);
    // Each root reads once, and the running root once more after it starts writing.
    assert.ok(totals.rereads <= rootIds.length + 1, `${totals.rereads} rereads over ${rootIds.length} roots`);
    const after = await worker.run(request(), 1, new AbortController().signal);
    assert.ok(after?.value.kind === 'claude-children');
    assert.equal(after.value.charges!.dispatchSpendRereads, 0);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('dispatched roots charge a restart when a root or its descendant reopens at byte 0, and a resumed or quiet root none', async () => {
  const directory = tempDir('spend-by-root-');
  const parentFile = path.join(directory, 'parent.jsonl');
  const now = Date.now() + 7_200_000;
  const descendantRootId = 'dddddddd-1111-1111-1111-111111111111';
  const descendantId = 'dddddddd-2222-2222-2222-222222222222';
  const grownId = 'aaaaaaaa-1111-1111-1111-111111111111';
  const quietId = 'bbbbbbbb-1111-1111-1111-111111111111';
  const claudeId = 'cccccccc-1111-1111-1111-111111111111';
  const roots = [
    ['codex', descendantRootId],
    ['codex', grownId],
    ['codex', quietId],
    ['claude', claudeId],
  ] as const;
  // The root with a descendant comes first, so its descendant's parse is pending when the first pass ends.
  fs.writeFileSync(
    parentFile,
    roots
      .flatMap(([agent, sessionId], index) =>
        claudeDispatchTranscript(
          'python child.py --arc-dispatch',
          `ARC_DISPATCH_SESSION={"agent":"${agent}","session_id":"${sessionId}","owned":true}`,
          `dispatch-${index}`,
        ),
      )
      .map((record) => JSON.stringify(record) + '\n')
      .join(''),
  );
  const file = (sessionId: string) => path.join(directory, sessionId + '.jsonl');
  const record = (type: string, payload: object) => JSON.stringify({ type, timestamp: timestamp(1), payload }) + '\n';
  const filler = (blocks: number) =>
    Array.from({ length: blocks }, () => record('ignored', { text: 'x'.repeat(65500) })).join('');
  const turn = (id: string, blocks: number) =>
    record('event_msg', { type: 'task_started', turn_id: id }) +
    record('turn_context', { turn_id: id, model: 'gpt-6.1-sol' }) +
    record('event_msg', { type: 'user_message', message: 'work' }) +
    filler(blocks) +
    record('event_msg', {
      type: 'token_count',
      info: {
        last_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
        total_token_usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
      },
    }) +
    record('event_msg', { type: 'task_complete', turn_id: id });
  const rollout = (sessionId: string, blocks: number, parentThreadId?: string) =>
    fs.writeFileSync(
      file(sessionId),
      record('session_meta', {
        id: sessionId,
        cwd: directory,
        source: 'exec',
        ...(parentThreadId ? { parent_thread_id: parentThreadId } : {}),
      }) + turn('work', blocks),
    );
  rollout(descendantRootId, 0);
  rollout(descendantId, 5, descendantRootId);
  rollout(grownId, 5);
  rollout(quietId, 5);
  const assistant = () =>
    JSON.stringify({
      type: 'assistant',
      timestamp: timestamp(1),
      message: {
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'done' }],
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    }) + '\n';
  fs.writeFileSync(
    file(claudeId),
    JSON.stringify({ type: 'user', cwd: directory, timestamp: timestamp(0), message: { content: 'work' } }) +
      '\n' +
      filler(2) +
      assistant(),
  );
  const session = (sessionId: string, agent: 'claude' | 'codex') => ({
    file: file(sessionId),
    sessionId,
    agent,
    ...revisionOf(fs.statSync(file(sessionId), { bigint: true })),
  });
  const request = () => ({
    kind: 'claude-children' as const,
    parents: [session('parent', 'claude')],
    catalog: [session('parent', 'claude'), ...roots.map(([agent, sessionId]) => session(sessionId, agent))],
    codexChildren: [
      {
        file: file(descendantId),
        threadId: descendantId,
        parentThreadId: descendantRootId,
        agentPath: null,
        openedAt: null,
        startedAt: null,
        threadSource: null,
        backgroundReview: false,
      },
    ],
    repositoryRoots: [directory],
  });
  // A 128 KiB pass budget parses each file of about 330 KB over several passes, and the frozen clock never ends a pass.
  const worker = new ProgressiveWorker(
    `performance.now = () => 0; Date.now = () => ${now};` + dispatchWorkerSource(128),
  );
  const sums = ['passes', 'bytes', 'rereads', 'rootWaits', 'restarts', 'remainingBytes'] as const;
  const settle = async (afterFirstReply?: () => void) => {
    const charged = new Map<string, DispatchRootCharges>();
    let restarts = 0;
    let replies = 0;
    for (let pass = 0; pass < 60; pass++) {
      const result = await worker.run(request(), 1, new AbortController().signal);
      assert.ok(result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress');
      if (result.value.kind !== 'claude-children') continue;
      const charges = result.value.charges!;
      const reply = Object.values(result.value.dispatchRoots ?? {});
      // Each root's share sums to the reply's total of the same charge.
      assert.equal(sum(reply, 'rereads'), charges.dispatchSpendRereads);
      assert.equal(sum(reply, 'rootWaits'), charges.dispatchSpendRootWaits);
      assert.equal(sum(reply, 'restarts'), charges.dispatchSpendRootRestarts);
      assert.equal(sum(reply, 'remainingBytes'), charges.dispatchAggregateRemainingBytes);
      assert.ok(sum(reply, 'bytes') <= charges.dispatchSpendBytes);
      restarts += charges.dispatchSpendRootRestarts;
      for (const [sessionId, root] of Object.entries(result.value.dispatchRoots ?? {})) {
        const held = charged.get(sessionId);
        charged.set(
          sessionId,
          held ? { ...root, ...Object.fromEntries(sums.map((key) => [key, held[key] + root[key]])) } : root,
        );
      }
      if (replies++ === 0) afterFirstReply?.();
      if (!result.value.continuation) return { roots: charged, restarts };
    }
    throw new Error(`dispatch spend never settled: ${JSON.stringify([...charged])}`);
  };
  const sum = (records: DispatchRootCharges[], key: (typeof sums)[number]) =>
    records.reduce((total, root) => total + root[key], 0);
  try {
    const first = await settle(() => fs.appendFileSync(file(descendantId), record('ignored', { text: 'grown' })));
    assert.equal(first.roots.get(descendantRootId)?.restarts, 1, 'a descendant that grew mid-parse charged no restart');
    assert.ok(first.roots.get(grownId)!.passes > 1, 'the byte budget did not split the parse across passes');
    assert.ok(first.roots.get(quietId)!.rootWaits > 0, 'no root waited for the pass budget');
    for (const sessionId of [grownId, quietId, claudeId]) {
      assert.equal(
        first.roots.get(sessionId)?.restarts,
        0,
        `${sessionId} counted a first or resumed parse as a restart`,
      );
      assert.ok(
        first.roots.get(sessionId)!.bytes >= fs.statSync(file(sessionId)).size,
        `${sessionId} read less than its size`,
      );
    }
    assert.equal(first.restarts, 1);
    fs.appendFileSync(file(grownId), turn('again', 1));
    fs.appendFileSync(file(claudeId), assistant());
    const second = await settle();
    for (const sessionId of [grownId, claudeId]) {
      const root = second.roots.get(sessionId)!;
      assert.equal(root.restarts, 1, `${sessionId}: ${JSON.stringify([...second.roots])}`);
      assert.equal(root.size, fs.statSync(file(sessionId)).size);
      assert.ok(root.bytes >= root.size, `${sessionId} read ${root.bytes} bytes of ${root.size}`);
    }
    assert.equal(second.roots.get(claudeId)?.agent, 'claude');
    assert.equal(second.roots.get(grownId)?.agent, 'codex');
    assert.equal(second.roots.get(quietId)?.restarts, 0);
    assert.equal(second.roots.get(quietId)?.bytes, 0, 'the quiet root read again');
    assert.equal(second.restarts, 2);
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a child edit read returns only the requested files of a Claude or Codex child at the requested revision', async () => {
  const root = tempDir('child-file-edits-');
  const claudeFile = path.join(root, 'claude-child.jsonl');
  const target = 'C:/Repo/Notes/Review-Publication.md';
  const posix = '/Repo/Notes/Review-Publication.md';
  const claudeRecord = (at: number, toolUseResult: object) => ({
    type: 'user',
    isSidechain: true,
    timestamp: timestamp(at),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${at}`, content: 'ok' }] },
    toolUseResult,
  });
  fs.writeFileSync(
    claudeFile,
    [
      {
        type: 'user',
        isSidechain: true,
        timestamp: timestamp(1),
        message: { role: 'user', content: [{ type: 'text', text: 'write the notes' }] },
      },
      claudeRecord(2, { filePath: target, type: 'create', content: 'one\n', structuredPatch: [] }),
      claudeRecord(3, { filePath: posix, type: 'create', content: 'posix\n', structuredPatch: [] }),
      claudeRecord(4, { filePath: 'C:/Repo/other.md', type: 'create', content: 'other\n', structuredPatch: [] }),
      {
        type: 'assistant',
        isSidechain: true,
        timestamp: timestamp(5),
        message: {
          role: 'assistant',
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Done.' }],
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const codexFile = path.join(root, 'codex-child.jsonl');
  fs.writeFileSync(
    codexFile,
    [
      {
        timestamp: timestamp(10),
        type: 'session_meta',
        payload: {
          id: 'codex-child',
          session_id: 'codex-child',
          parent_thread_id: 'parent-a',
          cwd: 'C:/Repo',
          originator: 'codex_vscode',
        },
      },
      { timestamp: timestamp(11), type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } },
      {
        timestamp: timestamp(12),
        type: 'event_msg',
        payload: {
          type: 'patch_apply_end',
          turn_id: 'turn-1',
          success: true,
          changes: { [target]: { type: 'update', unified_diff: '@@ -1 +1,2 @@\n one\n+two\n', move_path: null } },
        },
      },
      {
        timestamp: timestamp(13),
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 'turn-1', last_agent_message: 'Done.' },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  const { spendFileVersion } = await import('./agentspend.js');
  const worker = new ProgressiveWorker(source);
  const read = async (agent: 'claude' | 'codex', file: string, keys: string[], revision = spendFileVersion(file)) => {
    const source: import('./progressiveworker').ChildEditSource =
      agent === 'claude'
        ? { agent, file, revision }
        : { agent, file, revision, threadId: 'codex-child', parentThreadId: 'parent-a' };
    const result = await worker.run(
      { kind: 'child-file-edits', source, keys, folders: [] },
      0,
      new AbortController().signal,
    );
    if (result?.value.kind !== 'child-file-edits') throw new Error('the worker sent no child edit reply');
    return result.value;
  };
  try {
    const claude = await read('claude', claudeFile, [normalizeFsPath('c:/repo/notes/review-publication.md')]);
    assert.equal(claude.status, 'complete');
    assert.deepEqual(
      claude.files.map((one) => [one.key, one.edits.map((edit) => edit.content), one.startedAt! > 0]),
      [[normalizeFsPath(target), ['one\n'], true]],
    );
    // A drive path compares without case on every platform. A rooted POSIX path compares without case only on Windows.
    const posixMatches = (await read('claude', claudeFile, [normalizeFsPath('/repo/notes/review-publication.md')]))
      .files.length;
    assert.equal(posixMatches, { win32: 1, darwin: 0, linux: 0 }[process.platform as 'win32' | 'darwin' | 'linux']);
    const codex = await read('codex', codexFile, [normalizeFsPath(target)]);
    assert.equal(codex.status, 'complete');
    assert.deepEqual(
      codex.files.map((one) => one.edits.map((edit) => edit.hunks.map((hunk) => hunk.lines))),
      [[[[' one', '+two']]]],
    );
    assert.equal((await read('claude', claudeFile, [normalizeFsPath(target)], 'replaced')).status, 'stale');
    // A replaced Codex record with the same size and modification time, naming another thread or parent, publishes nothing.
    const original = fs.readFileSync(codexFile, 'utf8');
    const { mtime } = fs.statSync(codexFile);
    for (const [from, to] of [
      ['"id":"codex-child"', '"id":"codex-other"'],
      ['"parent_thread_id":"parent-a"', '"parent_thread_id":"parent-b"'],
    ]) {
      fs.writeFileSync(codexFile, original.replace(from, to));
      fs.utimesSync(codexFile, mtime, mtime);
      const replaced = await read('codex', codexFile, [normalizeFsPath(target)]);
      assert.deepEqual([replaced.status, replaced.files], ['stale', []], `${to} passed as the requested child`);
    }
    fs.writeFileSync(codexFile, original);
    assert.deepEqual((await read('claude', claudeFile, [normalizeFsPath(target)], 'replaced')).files, []);
    // A record above the read bound answers without reading it.
    const large = path.join(root, 'large.jsonl');
    fs.writeFileSync(large, '');
    fs.truncateSync(large, (await import('./progressiveworker.js')).CHILD_EDIT_READ_BYTES + 1);
    assert.equal((await read('claude', large, [normalizeFsPath(target)])).status, 'too-large');
    // A cancelled read answers nothing, and the worker keeps answering later reads.
    const controller = new AbortController();
    const cancelled = worker.run(
      {
        kind: 'child-file-edits',
        source: { agent: 'claude', file: claudeFile, revision: spendFileVersion(claudeFile) },
        keys: [normalizeFsPath(target)],
        folders: [],
      },
      0,
      controller.signal,
    );
    controller.abort();
    assert.equal(await cancelled, null);
    assert.equal((await read('claude', claudeFile, [normalizeFsPath(target)])).status, 'complete');
  } finally {
    worker.stop();
  }
});

test('a child edit read that fails after its first chunk publishes no edits', async () => {
  const root = tempDir('child-file-edits-failing-');
  const file = path.join(root, 'failing.jsonl');
  const target = 'C:/Repo/Notes/Review-Publication.md';
  const record = (at: number, extra: object) =>
    JSON.stringify({ isSidechain: true, timestamp: timestamp(at), ...extra });
  fs.writeFileSync(
    file,
    [
      record(1, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'write the notes' }] } }),
      record(2, {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] },
        toolUseResult: { filePath: target, type: 'create', content: 'one\n', structuredPatch: [] },
      }),
      // Padding past the first 64 KiB chunk, so the read fails after the edit above was reduced.
      record(3, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(200 * 1024) }] } }),
      record(4, {
        type: 'assistant',
        message: {
          role: 'assistant',
          model: 'claude-opus-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Done.' }],
        },
      }),
    ].join('\n') + '\n',
  );
  // The worker's second read of the child record throws, as a disk or network share error would.
  const failing = `(() => {
    const fs = require('node:fs');
    const open = fs.openSync;
    const read = fs.readSync;
    let failFd = -1;
    let reads = 0;
    fs.openSync = function (target, ...rest) {
      const fd = open.call(this, target, ...rest);
      if (String(target) === ${JSON.stringify(file)}) {
        failFd = fd;
        reads = 0;
      } else if (fd === failFd) failFd = -1;
      return fd;
    };
    fs.readSync = function (fd, ...rest) {
      if (fd === failFd && ++reads > 1) throw Object.assign(new Error('read failed'), { code: 'EIO' });
      return read.call(this, fd, ...rest);
    };
  })();`;
  const { spendFileVersion } = await import('./agentspend.js');
  const worker = new ProgressiveWorker(failing + source);
  try {
    const result = await worker.run(
      {
        kind: 'child-file-edits',
        source: { agent: 'claude', file, revision: spendFileVersion(file) },
        keys: [normalizeFsPath(target)],
        folders: [],
      },
      0,
      new AbortController().signal,
    );
    if (result?.value.kind !== 'child-file-edits') throw new Error('the worker sent no child edit reply');
    assert.deepEqual([result.value.status, result.value.files], ['unreadable', []]);
  } finally {
    worker.stop();
  }
});

const zstdCompress = (zlib as { zstdCompressSync?: (input: Buffer) => Buffer }).zstdCompressSync;
const COMPRESSED_THREAD = '019a0000-0000-7000-8000-00000000c0de';

// The records of a Codex rollout of finished turns with usage, whose working directory is `directory`.
function codexRolloutBody(directory: string, extra: (turn: number) => object[] = () => [], turns = 3): Buffer {
  const at = (second: number) => timestamp(second);
  const records: object[] = [
    {
      timestamp: at(0),
      type: 'session_meta',
      payload: { id: COMPRESSED_THREAD, cwd: directory, model_provider: 'openai' },
    },
  ];
  for (let turn = 1; turn <= turns; turn++) {
    const turnId = `turn-${turn}`;
    const usage = {
      input_tokens: 1000 * turn,
      cached_input_tokens: 0,
      output_tokens: 10,
      reasoning_output_tokens: 0,
      total_tokens: 1000 * turn + 10,
    };
    records.push(
      { timestamp: at(turn * 10), type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } },
      {
        timestamp: at(turn * 10 + 1),
        type: 'turn_context',
        payload: { turn_id: turnId, cwd: directory, model: 'gpt-5.6-sol' },
      },
      {
        timestamp: at(turn * 10 + 2),
        type: 'event_msg',
        payload: { type: 'user_message', message: `request ${turn}` },
      },
      {
        timestamp: at(turn * 10 + 3),
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${turn}` }] },
      },
      ...extra(turn),
      {
        timestamp: at(turn * 10 + 4),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: usage, last_token_usage: usage, model_context_window: 258400 },
        },
      },
      { timestamp: at(turn * 10 + 5), type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId } },
    );
  }
  return Buffer.from(records.map((record) => JSON.stringify(record)).join('\n') + '\n');
}

// A Codex rollout of finished turns with usage, written plain and compressed under one name in two directories.
function compressedRolloutPair(extra: (turn: number) => object[] = () => [], frames = 1, turns = 3) {
  const directory = tempDir('worker-compressed-');
  const body = codexRolloutBody(directory, extra, turns);
  const name = `rollout-2026-01-01T00-00-00-${COMPRESSED_THREAD}`;
  fs.mkdirSync(path.join(directory, 'plain'));
  fs.mkdirSync(path.join(directory, 'compressed'));
  const plain = path.join(directory, 'plain', `${name}.jsonl`);
  const compressed = path.join(directory, 'compressed', `${name}.jsonl.zst`);
  fs.writeFileSync(plain, body);
  const cut = Math.floor(body.length / frames);
  fs.writeFileSync(
    compressed,
    Buffer.concat(
      Array.from({ length: frames }, (_frame, index) =>
        zstdCompress!(body.subarray(index * cut, index === frames - 1 ? body.length : (index + 1) * cut)),
      ),
    ),
  );
  const session = (file: string) => {
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    return { file, sessionId: COMPRESSED_THREAD, agent: 'codex' as const, ...stat };
  };
  const input = (file: string, compressedLimits?: ProgressiveInput['compressedLimits']): ProgressiveInput => ({
    session: session(file),
    folders: [directory],
    children: [],
    maxTurns: 40,
    tailBytes: 65536,
    ...(compressedLimits ? { compressedLimits } : {}),
  });
  return { directory, plain, compressed, body, session, input };
}

const windowOf = (result: ProgressiveResult | null) => {
  assert.equal(result?.value.kind, 'window', `the read answered ${result?.value.kind}`);
  return result.value;
};

test.skipIf(!zstdCompress)(
  'a compressed window equals its plain copy and skips an oversized record without usage',
  async () => {
    // The record has no usage and no turn content, so dropping it leaves the turns, title and cost of the plain copy.
    const pair = compressedRolloutPair((turn) =>
      turn === 2
        ? [
            {
              timestamp: timestamp(23),
              type: 'event_msg',
              payload: { type: 'raw_dump', items: Array(4000).fill('ab') },
            },
          ]
        : [],
    );
    const limits = { reduceAbove: 1024, recordBytes: 4096 };
    const worker = new ProgressiveWorker(source);
    try {
      const plain = windowOf(
        await worker.run({ kind: 'window', input: pair.input(pair.plain) }, 1, new AbortController().signal),
      );
      const result = await worker.run(
        { kind: 'window', input: pair.input(pair.compressed, limits) },
        1,
        new AbortController().signal,
      );
      const compressed = windowOf(result);
      assert.equal(compressed.read.turns.length, 3);
      assert.deepEqual(compressed.read.turns, plain.read.turns, 'the compressed window differs from its plain copy');
      assert.deepEqual(compressed.read.compactions, plain.read.compactions);
      assert.deepEqual(
        compressed.read.turns.map((turn) => turnCost(turn)),
        plain.read.turns.map((turn) => turnCost(turn)),
      );
      assert.equal(compressed.skippedRecords, 1);
      assert.equal(compressed.undercount, undefined, 'a record without usage set the undercount mark');
      assert.equal(compressed.partial, undefined);
      assert.equal(
        compressed.checkpoint.bodyHash,
        createHash('sha256').update(fs.readFileSync(pair.compressed)).digest('hex'),
      );
      assert.deepEqual(
        result!.revision,
        revisionOf(fs.statSync(pair.compressed, { bigint: true })),
        'the envelope left the physical revision',
      );
      assert.equal(plain.checkpoint.revision.size, pair.body.length);
      assert.ok(compressed.checkpoint.revision.size < pair.body.length, 'the decoded length kept the skipped record');
    } finally {
      worker.stop();
    }
  },
);

test.skipIf(!zstdCompress)('a skipped compressed record with usage sets the undercount mark', async () => {
  const pair = compressedRolloutPair((turn) =>
    turn === 2
      ? [
          {
            timestamp: timestamp(23),
            type: 'event_msg',
            payload: { type: 'token_count', info: null, rate_limits: { pad: Array(4000).fill('ab') } },
          },
        ]
      : [],
  );
  const worker = new ProgressiveWorker(source);
  try {
    const value = windowOf(
      await worker.run(
        { kind: 'window', input: pair.input(pair.compressed, { reduceAbove: 1024, recordBytes: 4096 }) },
        1,
        new AbortController().signal,
      ),
    );
    assert.equal(value.skippedRecords, 1);
    assert.equal(value.undercount, true, 'a skipped usage record left no undercount mark');
  } finally {
    worker.stop();
  }
});

test.skipIf(!zstdCompress)(
  'a compressed rollout cut inside a frame returns its window as partial, and past its cap fails',
  async () => {
    const pair = compressedRolloutPair(undefined, 2);
    const whole = fs.readFileSync(pair.compressed);
    fs.writeFileSync(pair.compressed, whole.subarray(0, whole.length - 8));
    let worker = new ProgressiveWorker(source);
    try {
      const cut = windowOf(
        await worker.run({ kind: 'window', input: pair.input(pair.compressed) }, 1, new AbortController().signal),
      );
      assert.equal(cut.partial, 1, 'a cut decode did not count its one complete frame');
      fs.writeFileSync(pair.compressed, whole);
      const complete = windowOf(
        await worker.run({ kind: 'window', input: pair.input(pair.compressed) }, 2, new AbortController().signal),
      );
      assert.equal(complete.partial, undefined, 'a complete decode returned partial');
      // A new worker holds no body, so the decode runs under the lower cap.
      worker.stop();
      worker = new ProgressiveWorker(source);
      const capped = await worker.run(
        { kind: 'window', input: pair.input(pair.compressed, { bodyBytes: 1024 }) },
        3,
        new AbortController().signal,
      );
      assert.equal(capped?.value.kind, 'failed', 'a body past its cap opened');
    } finally {
      worker.stop();
    }
  },
);

test.skipIf(!zstdCompress)('a compressed checkpoint and cursor serve only their own path and body hash', async () => {
  const pair = compressedRolloutPair(undefined, 1, 25);
  const worker = new ProgressiveWorker(source);
  const run = (request: Parameters<ProgressiveWorker['run']>[0]) =>
    worker.run(request, 1, new AbortController().signal);
  try {
    const first = windowOf(await run({ kind: 'window', input: pair.input(pair.compressed) }));
    const again = windowOf(
      await run({ kind: 'window', input: pair.input(pair.compressed), checkpoint: first.checkpoint }),
    );
    assert.equal(again.reset, false, 'an equal body hash did not reuse its checkpoint');
    const other = windowOf(
      await run({
        kind: 'window',
        input: pair.input(pair.compressed),
        checkpoint: { ...first.checkpoint, bodyHash: 'other' },
      }),
    );
    assert.equal(other.reset, true, 'a checkpoint of another body hash was reused');
    const plainWindow = windowOf(
      await run({ kind: 'window', input: pair.input(pair.plain), checkpoint: first.checkpoint }),
    );
    assert.equal(plainWindow.reset, true, 'a compressed checkpoint served the plain copy');

    const page = await run({ kind: 'page', input: pair.input(pair.compressed), cursor: null });
    assert.equal(page?.value.kind === 'page' && page.value.page.kind, 'page');
    const plainPage = await run({ kind: 'page', input: pair.input(pair.plain), cursor: null });
    assert.equal(plainPage?.value.kind === 'page' && plainPage.value.page.kind, 'page');
    const cursorOf = (result: ProgressiveResult | null) =>
      result?.value.kind === 'page' && result.value.page.kind === 'page' ? result.value.page.cursor : null;
    const compressedCursor = {
      revision: first.checkpoint.revision,
      end: 1,
      fragment: Buffer.alloc(0),
      pageEnd: 1,
      heldRecords: [],
      source: 'codex',
      sessionId: COMPRESSED_THREAD,
      adapterState: null,
      ...cursorOf(page),
      bodyFile: pair.compressed,
      bodyHash: first.checkpoint.bodyHash,
    } as ProgressiveCursor;
    const stale = async (file: string, cursor: ProgressiveCursor) => {
      const result = await run({ kind: 'page', input: pair.input(file), cursor });
      return result?.value.kind === 'page' && result.value.page.kind === 'stale';
    };
    assert.equal(
      await stale(pair.compressed, { ...compressedCursor, bodyHash: 'other' }),
      true,
      'a cursor of another hash read a page',
    );
    assert.equal(
      await stale(pair.compressed, { ...compressedCursor, bodyFile: pair.plain }),
      true,
      'a cursor of another path read a page',
    );
    assert.equal(await stale(pair.plain, compressedCursor), true, 'a compressed cursor read the plain copy');
    const plainCursor = { ...compressedCursor, ...cursorOf(plainPage) };
    delete plainCursor.bodyFile;
    delete plainCursor.bodyHash;
    assert.equal(await stale(pair.compressed, plainCursor), true, 'a plain cursor read the compressed body');
    assert.equal(
      await stale(pair.compressed, compressedCursor),
      false,
      'a cursor of the same path and hash went stale',
    );
  } finally {
    worker.stop();
  }
});

// A worker whose zstd decoders write how many exist, run and ran at once to a file. Each decoder whose number is in
// `gated` holds its first chunk until the gate file exists, so a test can act while that decode runs. With `holdRead`,
// the first event-loop yield after a decode ends writes the held file and waits until the gate file exists, so a test
// can act between the end of the decode and the window check. A decoder made during that hold writes the while-held
// file. With `holdHash`, the first file open after the test arms the hold writes the held file and waits until the
// gate file exists, so a test can act while a window hashes its held body.
function decoderWorker(directory: string, gated: number[], holdRead = false, holdHash = false) {
  const log = path.join(directory, 'decoders.json');
  const gate = path.join(directory, 'gate');
  const heldFile = path.join(directory, 'held');
  const whileHeldFile = path.join(directory, 'while-held');
  const armFile = path.join(directory, 'arm');
  const releaseFile = path.join(directory, 'release');
  const prefix = `{
    const zlib = require('node:zlib');
    require('node:worker_threads').parentPort.on('message', (message) => {
      if (message.releaseBody) require('node:fs').writeFileSync(${JSON.stringify(releaseFile)}, message.releaseBody);
    });
    let decoded = false;
    let holding = false;
    if (${JSON.stringify(holdHash)}) {
      const promises = require('node:fs').promises;
      const openFile = promises.open;
      let hashHeld = false;
      Object.defineProperty(promises, 'open', { configurable: true, enumerable: true, writable: true, value: async (...args) => {
        const nodeFs = require('node:fs');
        if (hashHeld || !nodeFs.existsSync(${JSON.stringify(armFile)})) return openFile.apply(promises, args);
        hashHeld = true;
        nodeFs.writeFileSync(${JSON.stringify(heldFile)}, '');
        await new Promise((resolve) => {
          const go = () => (nodeFs.existsSync(${JSON.stringify(gate)}) ? resolve(undefined) : setTimeout(go, 5));
          go();
        });
        return openFile.apply(promises, args);
      } });
    }
    if (${JSON.stringify(holdRead)}) {
      const later = setImmediate;
      let held = false;
      globalThis.setImmediate = (callback, ...args) => {
        if (!decoded || held) return later(callback, ...args);
        held = true;
        holding = true;
        require('node:fs').writeFileSync(${JSON.stringify(heldFile)}, '');
        const go = () =>
          require('node:fs').existsSync(${JSON.stringify(gate)}) ? ((holding = false), callback(...args)) : setTimeout(go, 5);
        return setTimeout(go, 5);
      };
    }
    const fs = require('node:fs');
    const make = zlib.createZstdDecompress;
    let made = 0, live = 0, peak = 0;
    const note = () => fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ made, live, peak }));
    // The export is read-only and configurable, so only a new definition replaces it.
    Object.defineProperty(zlib, 'createZstdDecompress', { configurable: true, enumerable: true, value: (options) => {
      const decoder = make(options);
      if (holding) fs.writeFileSync(${JSON.stringify(whileHeldFile)}, '');
      made++;
      live++;
      peak = Math.max(peak, live);
      note();
      decoder.once('close', () => { live--; note(); });
      decoder.once('end', () => { decoded = true; });
      if (${JSON.stringify(gated)}.includes(made)) {
        const transform = decoder._transform;
        decoder._transform = function (chunk, encoding, done) {
          const go = () =>
            fs.existsSync(${JSON.stringify(gate)}) ? transform.call(this, chunk, encoding, done) : setTimeout(go, 5);
          go();
        };
      }
      return decoder;
    } });
  }`;
  const decoders = (): { made: number; live: number; peak: number } =>
    fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : { made: 0, live: 0, peak: 0 };
  return {
    worker: new ProgressiveWorker(prefix + source),
    decoders,
    open: () => fs.writeFileSync(gate, ''),
    held: () => fs.existsSync(heldFile),
    released: (file: string) => fs.existsSync(releaseFile) && fs.readFileSync(releaseFile, 'utf8') === file,
    decodedWhileHeld: () => fs.existsSync(whileHeldFile),
    armHash: () => fs.writeFileSync(armFile, ''),
  };
}

// The worker thread loads its bundle before its first decode starts.
const DECODE_STARTS = { timeout: 10_000 };

const pageKind = (result: ProgressiveResult | null) =>
  result?.value.kind === 'page' ? result.value.page.kind : result?.value.kind;

// A stale window with the retry flag that the host reads.
const staleKind = (result: ProgressiveResult | null) =>
  result?.value.kind === 'stale'
    ? { kind: 'stale', interrupted: result.value.interrupted === true }
    : result?.value.kind;

test.skipIf(!zstdCompress)(
  'a page of another compressed path stops the running decode, and the worker never decodes two bodies',
  async () => {
    const first = compressedRolloutPair();
    const second = compressedRolloutPair();
    const { worker, decoders } = decoderWorker(first.directory, [1]);
    try {
      const window = worker.run(
        { kind: 'window', input: first.input(first.compressed) },
        1,
        new AbortController().signal,
      );
      await vi.waitFor(() => assert.equal(decoders().made, 1), DECODE_STARTS);
      const page = await worker.run(
        { kind: 'page', input: second.input(second.compressed), cursor: null },
        1,
        new AbortController().signal,
      );
      assert.equal(pageKind(page), 'page', 'the page of the second path did not read');
      assert.equal(decoders().peak, 1, 'two decodes ran at once');
      assert.deepEqual((await window)?.value, { kind: 'stale', interrupted: true }, 'the stopped window gave no retry');
      await vi.waitFor(() => assert.deepEqual(decoders(), { made: 2, live: 0, peak: 1 }));
    } finally {
      worker.stop();
    }
  },
);

test.skipIf(!zstdCompress)('a window and a page of one compressed path share one decode', async () => {
  const pair = compressedRolloutPair();
  const { worker, decoders, open } = decoderWorker(pair.directory, [1]);
  try {
    const window = worker.run({ kind: 'window', input: pair.input(pair.compressed) }, 1, new AbortController().signal);
    await vi.waitFor(() => assert.equal(decoders().made, 1), DECODE_STARTS);
    const page = worker.run(
      { kind: 'page', input: pair.input(pair.compressed), cursor: null },
      1,
      new AbortController().signal,
    );
    open();
    windowOf(await window);
    assert.equal(pageKind(await page), 'page');
    assert.equal(decoders().made, 1, 'the page decoded the body again');
  } finally {
    worker.stop();
  }
});

test.skipIf(!zstdCompress)('a release, or the abort of the request it serves, stops a running decode', async () => {
  const pair = compressedRolloutPair();
  // Both decoders hold their first chunk for the whole test, so only a stop ends them.
  const { worker, decoders } = decoderWorker(pair.directory, [1, 2]);
  try {
    const released = worker.run(
      { kind: 'window', input: pair.input(pair.compressed) },
      1,
      new AbortController().signal,
    );
    await vi.waitFor(() => assert.equal(decoders().made, 1), DECODE_STARTS);
    worker.releaseCompressedBody(pair.compressed);
    assert.deepEqual((await released)?.value, { kind: 'stale', interrupted: true });
    await vi.waitFor(() => assert.equal(decoders().live, 0, 'a release left the decode running'), DECODE_STARTS);
    // A waiting discovery keeps the worker alive after the abort, as it does in the host.
    (worker as unknown as { discoveryWaiter: object }).discoveryWaiter = { start() {}, cancel() {} };
    const controller = new AbortController();
    const aborted = worker
      .run({ kind: 'window', input: pair.input(pair.compressed) }, 2, controller.signal)
      .catch(() => null);
    await vi.waitFor(() => assert.equal(decoders().made, 2), DECODE_STARTS);
    controller.abort();
    await aborted;
    await vi.waitFor(
      () => assert.equal(decoders().live, 0, 'the abort of its request left the decode running'),
      DECODE_STARTS,
    );
  } finally {
    worker.stop();
  }
});

test.skipIf(!zstdCompress)(
  'a release between the end of a decode and the window check turns the window stale',
  async () => {
    const pair = compressedRolloutPair();
    const { worker, decoders, open, held, released } = decoderWorker(pair.directory, [], true);
    try {
      const window = worker.run(
        { kind: 'window', input: pair.input(pair.compressed) },
        1,
        new AbortController().signal,
      );
      await vi.waitFor(() => assert.ok(held(), 'the window read did not yield after its decode'), DECODE_STARTS);
      assert.equal(decoders().made, 1);
      worker.releaseCompressedBody(pair.compressed);
      await vi.waitFor(() => assert.ok(released(pair.compressed)), DECODE_STARTS);
      open();
      assert.deepEqual(
        staleKind(await window),
        { kind: 'stale', interrupted: true },
        'a window read over a released body, or gave no retry',
      );
      // No body is held, so the next window of the path decodes again.
      windowOf(
        await worker.run({ kind: 'window', input: pair.input(pair.compressed) }, 2, new AbortController().signal),
      );
      assert.equal(decoders().made, 2, 'the released body served the next window');
    } finally {
      worker.stop();
    }
  },
);

test.skipIf(!zstdCompress)(
  'a release of another path keeps the held body, and a release during the hash check turns the window stale',
  async () => {
    const pair = compressedRolloutPair();
    const { worker, decoders, open, held, released, armHash } = decoderWorker(pair.directory, [], false, true);
    const window = (generation: number) =>
      worker.run({ kind: 'window', input: pair.input(pair.compressed) }, generation, new AbortController().signal);
    try {
      windowOf(await window(1));
      worker.releaseCompressedBody(path.join(pair.directory, 'other.jsonl.zst'));
      windowOf(await window(2));
      assert.equal(decoders().made, 1, 'a release of another path dropped the held body');
      // The next window hashes the held body, and the release arrives while the hash opens the file.
      armHash();
      const hashed = window(3);
      await vi.waitFor(() => assert.ok(held(), 'the window did not hash its held body'), DECODE_STARTS);
      worker.releaseCompressedBody(pair.compressed);
      await vi.waitFor(() => assert.ok(released(pair.compressed)), DECODE_STARTS);
      open();
      assert.deepEqual(
        staleKind(await hashed),
        { kind: 'stale', interrupted: true },
        'a window read over a body released during its hash',
      );
      windowOf(await window(4));
      assert.equal(decoders().made, 2, 'the released body served the next window');
    } finally {
      worker.stop();
    }
  },
);

test.skipIf(!zstdCompress)('a window of a released path waits until the read of the released body ends', async () => {
  const pair = compressedRolloutPair();
  const { worker, decoders, open, held, decodedWhileHeld } = decoderWorker(pair.directory, [], true);
  const window = (generation: number) =>
    worker.run({ kind: 'window', input: pair.input(pair.compressed) }, generation, new AbortController().signal);
  // The host records when the worker starts each window request.
  const entered = () =>
    [
      ...(worker as unknown as { pending: Map<number, { window?: { entered: number | null } }> }).pending.values(),
    ].filter((request) => request.window?.entered != null).length;
  try {
    const first = window(1);
    await vi.waitFor(() => assert.ok(held(), 'the window read did not yield after its decode'), DECODE_STARTS);
    worker.releaseCompressedBody(pair.compressed);
    const second = window(2);
    let secondEnded = false;
    void second.finally(() => (secondEnded = true));
    // A second window that does not wait ends before the first one, and leaves the pending requests.
    await vi.waitFor(() => assert.ok(secondEnded || entered() === 2, 'the second window did not start'), DECODE_STARTS);
    open();
    assert.deepEqual(staleKind(await first), { kind: 'stale', interrupted: true });
    windowOf(await second);
    assert.equal(decodedWhileHeld(), false, 'the second window decoded beside the released body');
    assert.equal(decoders().made, 2);
  } finally {
    worker.stop();
  }
});

test.skipIf(!zstdCompress)(
  'a page whose file the host released while it waited behind another path keeps no body',
  async () => {
    const first = compressedRolloutPair();
    const second = compressedRolloutPair();
    // The window of the second path holds its first chunk until the gate opens. The page stops that decode and waits
    // until the window ends.
    const { worker, decoders, open, released } = decoderWorker(first.directory, [1]);
    try {
      const window = worker.run(
        { kind: 'window', input: second.input(second.compressed) },
        1,
        new AbortController().signal,
      );
      await vi.waitFor(() => assert.equal(decoders().made, 1), DECODE_STARTS);
      const page = worker.run(
        { kind: 'page', input: first.input(first.compressed), cursor: null },
        1,
        new AbortController().signal,
      );
      worker.releaseCompressedBody(first.compressed);
      await vi.waitFor(() => assert.ok(released(first.compressed)), DECODE_STARTS);
      open();
      assert.deepEqual(staleKind(await window), { kind: 'stale', interrupted: true });
      assert.equal(pageKind(await page), 'stale', 'a page read a body that the host released while it waited');
      assert.equal(decoders().made, 2, 'the waiting page did not decode its body');
      // No body is held, so the next window of the released path decodes again.
      windowOf(
        await worker.run({ kind: 'window', input: first.input(first.compressed) }, 2, new AbortController().signal),
      );
      assert.equal(decoders().made, 3, 'the worker kept the body that the host released');
    } finally {
      worker.stop();
    }
  },
);

test('worker requests outside the opening path refuse a compressed rollout', async () => {
  const directory = tempDir('worker-compressed-refusal-');
  const file = path.join(directory, `rollout-2026-01-01T00-00-00-${COMPRESSED_THREAD}.jsonl.zst`);
  // The file holds plain records, so each request would read them without its refusal.
  fs.writeFileSync(file, codexRolloutBody(directory));
  const stat = revisionOf(fs.statSync(file, { bigint: true }));
  const session = { file, sessionId: COMPRESSED_THREAD, agent: 'codex' as const, ...stat };
  const worker = new ProgressiveWorker(source);
  const run = (request: Parameters<ProgressiveWorker['run']>[0]) =>
    worker.run(request, 1, new AbortController().signal);
  try {
    assert.deepEqual((await run({ kind: 'codex-context', session }))?.value, { kind: 'codex-context', estimate: null });
    assert.deepEqual((await run({ kind: 'starts', session }))?.value, { kind: 'stale', unread: true });
    assert.deepEqual((await run({ kind: 'metadata', session }))?.value, { kind: 'stale', unread: true });
    assert.deepEqual(
      (await run({ kind: 'metadata-recovery', session, sliceBytes: 1024, eligible: [COMPRESSED_THREAD] }))?.value,
      {
        kind: 'stale',
        unread: true,
      },
    );
    const { spendFileVersion } = await import('./agentspend.js');
    const edits = await run({
      kind: 'child-file-edits',
      source: {
        agent: 'codex',
        file,
        revision: spendFileVersion(file),
        threadId: COMPRESSED_THREAD,
        parentThreadId: null,
      },
      keys: ['a.ts'],
      folders: [],
    });
    assert.equal(edits?.value.kind === 'child-file-edits' && edits.value.status, 'unreadable');
    const { COMMIT_REPOSITORY_PARSER_VERSION: parserVersion } = await import('./codexhistory.js');
    const commit = await run({
      kind: 'commit-repositories',
      parent: { file, sessionId: COMPRESSED_THREAD, revision: stat },
      child: { file, sessionId: COMPRESSED_THREAD, revision: stat },
      commits: [],
      parentBytes: 1024,
      childBytes: 1024,
      token: null,
      parserVersion,
    });
    assert.equal(commit?.value.kind === 'commit-repositories' && commit.value.status, 'stale');
  } finally {
    worker.stop();
  }
});

const compressedSpend = { file: 'x', complete: true, buckets: [], lifetimeBuckets: [] } as never;

test.skipIf(!zstdCompress)(
  'the worker counts every decoder before it decodes, and a plain read counts none',
  async () => {
    const root = tempDir('worker-compressed-decodes-');
    const id = '01a032c9-1a92-7931-845c-723117d24dbe';
    const plain = path.join(root, `rollout-2026-08-25T12-00-00-${id}.jsonl`);
    const twin = `${plain}.zst`;
    const first = `${JSON.stringify({ type: 'session_meta', timestamp: '2026-08-25T12:00:00Z', payload: { id, cwd: root } })}\n`;
    fs.writeFileSync(twin, zstdCompress!(Buffer.from(first)));
    const mtime = new Date(1_700_000_000_000);
    fs.utimesSync(twin, mtime, mtime);
    const stores = { facts: path.join(root, 'facts'), openings: path.join(root, 'openings') };
    const counters = new PanelPerformanceCounters();
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(root)};` + source,
      undefined,
      undefined,
      undefined,
      undefined,
      () => counters.recordWork('compressedDecodes'),
    );
    const signal = new AbortController().signal;
    try {
      const answered = await worker.run(
        {
          kind: 'compressed-adopt',
          adoption: {
            twin,
            plain,
            plainMtimeMs: mtime.getTime(),
            opening: { sessionId: id, cwd: root } as never,
            spend: compressedSpend,
          },
          stores,
        },
        1,
        signal,
      );
      assert.ok(answered?.value.kind === 'compressed-adopt' && answered.value.adopted, 'the adoption failed');
      assert.equal(counters.snapshot().work.compressedDecodes, 1, 'a decoder went uncounted');
    } finally {
      worker.stop();
    }
  },
);

test.skipIf(!zstdCompress)(
  'a load ranks an entry by the rollout stat, so a restored revision keeps its own facts',
  async () => {
    const root = tempDir('worker-compressed-rank-');
    const twin = path.join(root, 'rollout-rank.jsonl.zst');
    fs.writeFileSync(twin, 'x');
    const mtime = new Date(1_700_000_000_000);
    fs.utimesSync(twin, mtime, mtime);
    const stat = fs.statSync(twin);
    const stores = { facts: path.join(root, 'facts'), openings: path.join(root, 'openings') };
    fs.mkdirSync(stores.facts, { recursive: true });
    const stored = (mtimeMs: number, threadId: string) =>
      `${JSON.stringify({ file: twin, pairKey: twin, factsVersion: 1, size: stat.size, mtimeMs, threadId })}\n`;
    // The stat of the restored file matches the first entry. The second entry has a greater time and stays stale.
    fs.writeFileSync(path.join(stores.facts, 'segment-1-holder-0'), stored(stat.mtimeMs, 'restored'));
    fs.writeFileSync(path.join(stores.facts, 'segment-1-holder-1'), stored(stat.mtimeMs + 5_000, 'stale'));
    const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(root)};` + source);
    try {
      const loaded = await worker.run({ kind: 'compressed-load', stores }, 1, new AbortController().signal);
      assert.ok(loaded?.value.kind === 'compressed-load');
      assert.equal(loaded.value.entries.find((entry) => entry.file === twin)?.threadId, 'restored');
    } finally {
      worker.stop();
    }
  },
);

test.skipIf(!zstdCompress)('a worker stop during an adoption releases its lease and the restart adopts', async () => {
  const root = tempDir('worker-compressed-stop-');
  const id = '01a032c9-1a92-7931-845c-723117d24dbe';
  const plain = path.join(root, `rollout-2026-08-25T12-00-00-${id}.jsonl`);
  const twin = `${plain}.zst`;
  const first = `${JSON.stringify({ type: 'session_meta', timestamp: '2026-08-25T12:00:00Z', payload: { id, cwd: root } })}\n`;
  fs.writeFileSync(twin, zstdCompress!(Buffer.from(first)));
  const mtime = new Date(1_700_000_000_000);
  fs.utimesSync(twin, mtime, mtime);
  const stores = { facts: path.join(root, 'facts'), openings: path.join(root, 'openings') };
  const lock = path.join(stores.facts, 'backfill.lock');
  fs.mkdirSync(stores.facts, { recursive: true });
  fs.writeFileSync(lock, 'live-holder');
  const prefix = `process.env.ARC_HOME=${JSON.stringify(root)};`;
  const signal = new AbortController().signal;
  const adopt = {
    kind: 'compressed-adopt' as const,
    adoption: {
      twin,
      plain,
      plainMtimeMs: mtime.getTime(),
      opening: { sessionId: id, cwd: root } as never,
      spend: compressedSpend,
    },
    stores,
  };
  const blocked = new ProgressiveWorker(prefix + source);
  const waiting = blocked.run(adopt, 1, signal);
  blocked.stop();
  assert.equal(await waiting, null, 'a stopped worker answered the adoption');
  assert.equal(readCompressedStore(stores.facts).entries.size, 0);
  fs.rmSync(lock);
  const restarted = new ProgressiveWorker(prefix + source);
  const answered = await restarted.run(adopt, 2, signal);
  assert.ok(
    answered?.value.kind === 'compressed-adopt' && answered.value.durable,
    'the restart did not reach the disk',
  );
  assert.equal(readCompressedStore(stores.facts).entries.get(twin)?.adopted, true);
  assert.equal(fs.existsSync(lock), true, 'the idle holder left no lease to release');
  restarted.stop();
  await vi.waitFor(() => assert.equal(fs.existsSync(lock), false, 'the worker stop left the lock'), {
    timeout: 5_000,
    interval: 5,
  });
});

test.skipIf(!zstdCompress)(
  'the worker adopts a twin, loads it from the store and records the names of a compressed list',
  async () => {
    const root = tempDir('worker-compressed-');
    const id = '01a032c9-1a92-7931-845c-723117d24dbe';
    const plain = path.join(root, `rollout-2026-08-25T12-00-00-${id}.jsonl`);
    const twin = `${plain}.zst`;
    const first = `${JSON.stringify({ type: 'session_meta', timestamp: '2026-08-25T12:00:00Z', payload: { id, cwd: root } })}\n`;
    fs.writeFileSync(twin, zstdCompress!(Buffer.from(first)));
    // The list also names a rollout that no file holds, so the backfill leaves its name-only line in place.
    const other = path.join(root, `rollout-2026-08-26T12-00-00-${id.replace(/1a92/, '2b93')}.jsonl.zst`);
    const mtime = new Date(1_700_000_000_000);
    fs.utimesSync(twin, mtime, mtime);
    const stores = { facts: path.join(root, 'facts'), openings: path.join(root, 'openings') };
    let nameBytes = 0;
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(root)};` + source,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (bytes) => (nameBytes += bytes),
    );
    const signal = new AbortController().signal;
    try {
      const adopted = await worker.run(
        {
          kind: 'compressed-adopt',
          adoption: {
            twin,
            plain,
            plainMtimeMs: mtime.getTime(),
            title: { label: 'Keep', fullLabel: 'Keep' } as never,
            opening: { sessionId: id, cwd: root } as never,
            spend: compressedSpend,
          },
          stores,
        },
        1,
        signal,
      );
      assert.ok(adopted?.value.kind === 'compressed-adopt' && adopted.value.adopted, 'the adoption failed');
      assert.equal(adopted.value.entry.adopted, true);
      assert.ok(adopted.value.writeBytes > 0, 'the worker reported no store write');
      const stored = readCompressedStore(stores.facts).entries.get(twin);
      assert.equal(stored?.title?.label, 'Keep');
      assert.ok(readCompressedStore(stores.openings).entries.get(twin)?.opening, 'the machine store holds no opening');
      const loaded = await worker.run({ kind: 'compressed-load', stores }, 2, signal);
      assert.ok(loaded?.value.kind === 'compressed-load' && loaded.value.done);
      assert.deepEqual(
        loaded.value.entries.map((entry) => entry.file),
        [twin],
      );
      await worker.run(
        {
          kind: 'claude-children',
          parents: [],
          repositoryRoots: [root],
          compressed: [twin, other],
          compressedStores: stores,
        } as never,
        3,
        signal,
      );
      // The names wait for the backfill start.
      await worker.run(
        { kind: 'compressed-load', stores, backfill: { workspace: root, roots: [root], launch: 'one' } },
        4,
        signal,
      );
      await vi.waitFor(() => {
        const read = readCompressedStore(stores.facts).entries;
        assert.equal(read.get(other)?.nameOnly, true, 'the worker did not record a name without an entry');
        assert.equal(read.get(twin)?.nameOnly, undefined, 'a name with an entry was overwritten');
        assert.ok(nameBytes > 0, 'the name-only write was not counted');
      });
    } finally {
      worker.stop();
    }
  },
);

const instantYield = () => Promise.resolve();

const compressedOpening = {
  sessionId: COMPRESSED_THREAD,
  cwd: '/repo',
  threadSource: null,
  parentThreadId: null,
  hasSubagentSource: false,
  launchSource: null,
  subagentKind: null,
} as unknown as CodexSessionMeta;

// A backfill over a manual clock. The test advances the clock and runs what `schedule` holds, so no test waits on real
// time. Store holders are replaced by arrays when a test does not read the store.
function backfillHarness(overrides: Partial<ConstructorParameters<typeof CompressedBackfill>[0]> = {}) {
  let clock = 1_000_000;
  const scheduled: { at: number; run: () => void }[] = [];
  const batches: { entries: CompressedFactDisplay[]; backfillMs: number; at: number }[] = [];
  const facts: CompressedFactEntry[] = [];
  const openings: CompressedFactEntry[] = [];
  const holder = (written: CompressedFactEntry[]) =>
    ({
      directory: tempDir('backfill-store-'),
      append: async (entries: CompressedFactEntry[]) => {
        written.push(...entries);
        return entries.map(() => true);
      },
      durable: async () => true,
    }) as unknown as CompressedStoreHolder;
  const known = new Map<string, CompressedEntrySeed>();
  const backfill = new CompressedBackfill({
    facts: holder(facts),
    openings: holder(openings),
    workspace: 'workspace',
    roots: ['/'],
    launch: 'launch-1',
    busy: () => false,
    known: () => known,
    inFolders: () => () => true,
    post: (batch) => batches.push({ ...batch, at: clock }),
    now: () => clock,
    schedule: (milliseconds, run) => {
      const item = { at: clock + milliseconds, run };
      scheduled.push(item);
      return () => scheduled.splice(scheduled.indexOf(item), 1);
    },
    yieldStep: instantYield,
    wait: instantYield,
    ...overrides,
  });
  const advance = (milliseconds: number) => {
    clock += milliseconds;
    for (const item of scheduled.filter((held) => held.at <= clock)) {
      scheduled.splice(scheduled.indexOf(item), 1);
      item.run();
    }
  };
  return { backfill, facts, openings, batches, known, advance, scheduled, now: () => clock };
}

// The plain facts of a rollout, computed the way a plain row computes them.
function plainFactsOf(plain: string, workspace: string) {
  return {
    title: readCodexSessionTitlePair(plain),
    stats: sessionStatFactsOf(
      readCodexSession(plain, COMPRESSED_THREAD, { maxTurns: 40, tailBytes: 1024 * 1024 * 1024 }),
    ),
    spend: spendRecordTotal(indexSpendFile(undefined, plain, workspace, () => createCodexUsageLineReducer()).record),
  };
}

async function derivedFactsOf(file: string, limits: { reduceAbove: number; recordBytes: number }) {
  const derivation = new RolloutDerivation(file, 'workspace', limits);
  const read = await streamCompressedRollout(file, (chunk) => derivation.push(chunk));
  assert.ok(read.kind === 'decoded');
  return compressedFactsFromDerivation(file, read, derivation);
}

const reasoningRecord = {
  timestamp: timestamp(70),
  type: 'response_item',
  payload: { type: 'reasoning', encrypted_content: 'z'.repeat(5000) },
};

test.skipIf(!zstdCompress)(
  'a skipped record without usage leaves title, turns and cost equal to the plain copy',
  async () => {
    const pair = compressedRolloutPair((turn) => (turn === 1 ? [reasoningRecord] : []));
    try {
      const plain = plainFactsOf(pair.plain, 'workspace');
      const entry = await derivedFactsOf(pair.compressed, { reduceAbove: 1024, recordBytes: 4096 });
      assert.equal(entry.skippedRecords, 1, 'the record past the limit was not skipped');
      assert.equal(entry.undercount, false, 'a record without usage set the undercount mark');
      assert.equal(entry.title?.label, plain.title.short);
      assert.equal(entry.title?.fullLabel, plain.title.full);
      assert.deepEqual(entry.title?.stats, plain.stats, 'the skipped record changed the turns or their facts');
      assert.deepEqual(spendRecordTotal(entry.spend!), plain.spend, 'the skipped record changed the cost');
      assert.equal(entry.complete, true);
      assert.equal(entry.decodedLength, pair.body.length);
      assert.equal(entry.pairKey, compressedPairKey(pair.compressed));
    } finally {
      fs.rmSync(pair.directory, { recursive: true, force: true });
    }
  },
);

test.skipIf(!zstdCompress)('a skipped usage record sets the undercount mark', async () => {
  const pair = compressedRolloutPair((turn) =>
    turn === 1
      ? [
          {
            timestamp: timestamp(70),
            type: 'event_msg',
            payload: { type: 'token_count', pad: 'z'.repeat(9000), info: null },
          },
        ]
      : [],
  );
  try {
    const entry = await derivedFactsOf(pair.compressed, { reduceAbove: 1024, recordBytes: 4096 });
    assert.equal(entry.skippedRecords, 1);
    assert.equal(entry.undercount, true, 'a skipped usage record did not set the undercount mark');
  } finally {
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

// A backfill that decodes one rollout without end and stops after its first slice, with a discovery queue beside it.
// The queue starts `count` requests back to back, each one sent while the one before it runs.
async function discoveryShareHarness(
  options: {
    streamHangs?: boolean;
    facts?: Partial<Pick<CompressedStoreHolder, 'append' | 'durable'>>;
    chunkGap?: () => Promise<void>;
  } = {},
) {
  const chunk = Buffer.alloc(BACKFILL_SLICE_BYTES, 'x');
  const state = { slices: 0, held: false, reading: false, betweenChunks: false, finished: 0, startedBetween: 0 };
  const harness = backfillHarness({
    busy: () => state.held || queue.busy || state.reading,
    reading: () => state.reading,
    wait: () => new Promise((resolve) => setImmediate(resolve)),
    exists: () => false,
    statOf: () => ({ isFile: true, size: 1, mtimeMs: 1, dev: 1, ino: 1 }),
    ...(options.facts
      ? { facts: { directory: tempDir('backfill-store-'), ...options.facts } as unknown as CompressedStoreHolder }
      : {}),
    stream: async (_file, onChunk, streamOptions) => {
      const signal = streamOptions!.signal!;
      while (!signal.aborted) {
        state.slices++;
        state.held = true;
        if (options.streamHangs && state.slices > 1)
          await new Promise((resolve) => signal.addEventListener('abort', resolve));
        else if (options.chunkGap) {
          // Each half alone stays under the slice size, so the slice ends at the second half.
          await onChunk(chunk.subarray(0, BACKFILL_SLICE_BYTES / 2));
          state.betweenChunks = true;
          await options.chunkGap();
          state.betweenChunks = false;
          state.finished++;
          await onChunk(chunk.subarray(BACKFILL_SLICE_BYTES / 2));
        } else await onChunk(chunk);
        // A rollout with a store stub ends after the slice that the first request lets run.
        if (options.facts) return unitDecoded();
      }
      return { kind: 'cancelled' } as never;
    },
  });
  const started: number[] = [];
  let answer: (id: number) => void = () => undefined;
  const queue = new DiscoveryQueue<{ id: number }>({
    execute: async (message) => {
      started.push(message.id);
      if (state.betweenChunks) state.startedBetween++;
      answer(message.id);
    },
    drop: () => undefined,
    backfills: () => [harness.backfill],
  });
  harness.known.set('a.jsonl.zst', { adoptionFailed: true } as never);
  harness.backfill.setNames(['a.jsonl.zst']);
  await vi.waitFor(() => assert.equal(state.slices, 1, 'the first slice did not run'));
  const backToBack = async (count: number) => {
    let next = 0;
    await new Promise<void>((resolve) => {
      answer = (id) => {
        if (id === count - 1) resolve();
        else queue.submit({ id: ++next });
      };
      queue.submit({ id: 0 });
    });
    await vi.waitFor(() => assert.equal(queue.busy, false, 'the last request did not end'));
  };
  return { ...harness, state, queue, started, backToBack };
}

test('each discovery request after a complete reply lets one backfill slice run first', async () => {
  const { backfill, state, queue, started, backToBack } = await discoveryShareHarness();
  try {
    queue.noteReply({ kind: 'claude-children', complete: false });
    await backToBack(100);
    assert.equal(state.slices, 1, 'a request before a complete reply let a slice run');
    started.length = 0;
    queue.noteReply({ kind: 'claude-children', complete: true });
    await backToBack(100);
    assert.equal(started.length, 100);
    assert.ok(state.slices - 1 >= 100, `100 requests let ${state.slices - 1} slices run`);
  } finally {
    backfill.dispose();
  }
});

test('a window read that waits is not held by a slice', async () => {
  const { backfill, state, queue, started } = await discoveryShareHarness();
  try {
    queue.noteReply({ kind: 'claude-children', complete: true });
    state.reading = true;
    queue.submit({ id: 1 });
    assert.deepEqual(started, [1], 'the request did not start at once while a reader waited');
    await vi.waitFor(() => assert.equal(queue.busy, false));
    assert.equal(state.slices, 1, 'a slice ran ahead of the reader');
  } finally {
    backfill.dispose();
  }
});

test('a slice that does not end holds a discovery request only up to the limit', async () => {
  const { backfill, state, queue, started, advance } = await discoveryShareHarness({ streamHangs: true });
  try {
    queue.noteReply({ kind: 'claude-children', complete: true });
    queue.submit({ id: 1 });
    await vi.waitFor(() => assert.equal(state.slices, 2, 'the slice did not start'));
    assert.deepEqual(started, [], 'the request started before its slice ended');
    advance(BACKFILL_TURN_LIMIT_MS);
    await vi.waitFor(() => assert.deepEqual(started, [1], 'the request stayed held past the limit'));
  } finally {
    backfill.dispose();
  }
});

test('a store write that waits on another window holds no discovery request', async () => {
  const { backfill, queue, started } = await discoveryShareHarness({
    facts: { append: () => new Promise(() => undefined) },
  });
  try {
    queue.noteReply({ kind: 'claude-children', complete: true });
    queue.submit({ id: 1 });
    await vi.waitFor(() => assert.deepEqual(started, [1], 'the request stayed held by the store write'));
    await vi.waitFor(() => assert.equal(queue.busy, false));
    queue.submit({ id: 2 });
    assert.deepEqual(started, [1, 2], 'the next request took a turn from a backfill that waits on the store');
  } finally {
    backfill.dispose();
  }
});

test('a store flush that waits on another window holds no request of a chain', async () => {
  const { backfill, queue, started, backToBack } = await discoveryShareHarness({
    facts: {
      append: async (entries: readonly unknown[]) => entries.map(() => false),
      durable: () => new Promise(() => undefined),
    },
  });
  try {
    queue.noteReply({ kind: 'claude-children', complete: true });
    const chain = backToBack(20);
    await vi.waitFor(() => assert.equal(started.length, 20, `only ${started.length} of 20 requests started`));
    await chain;
  } finally {
    backfill.dispose();
  }
});

test('a request that arrives between two chunks of a slice waits for the end of that slice', async () => {
  let startChain: () => void = () => undefined;
  const chainStarted = new Promise<void>((resolve) => {
    startChain = resolve;
  });
  // The gap outlasts a chain of requests that start at once, so such a chain ends inside the gap of one slice.
  const gapTurns = 256;
  const { backfill, state, queue, started, backToBack } = await discoveryShareHarness({
    chunkGap: async () => {
      await chainStarted;
      for (let turn = 0; turn < gapTurns; turn++) await new Promise((resolve) => setImmediate(resolve));
    },
  });
  try {
    queue.noteReply({ kind: 'claude-children', complete: true });
    await vi.waitFor(() => assert.equal(state.betweenChunks, true, 'the first slice did not reach its chunk gap'));
    startChain();
    await backToBack(100);
    assert.equal(started.length, 100);
    assert.ok(state.finished >= 100, `100 requests let ${state.finished} slices finish`);
    assert.equal(state.startedBetween, 0, 'a request started between two chunks of a slice');
  } finally {
    backfill.dispose();
  }
});

test.skipIf(!zstdCompress)('the backfill starts only after a load names it, and a list before it waits', async () => {
  const pair = compressedRolloutPair();
  const stores = { facts: path.join(pair.directory, 'facts'), openings: path.join(pair.directory, 'openings') };
  let decodes = 0;
  const worker = new ProgressiveWorker(source, undefined, undefined, undefined, undefined, () => {
    decodes++;
  });
  try {
    const signal = new AbortController().signal;
    const listed = (await worker.run(
      {
        kind: 'claude-children',
        parents: [],
        repositoryRoots: [pair.directory],
        compressed: [pair.compressed],
        compressedStores: stores,
      } as never,
      1,
      signal,
    )) as { value: { compressedNames?: string } };
    assert.equal(listed.value.compressedNames, 'held', 'a list before the first load did not wait for it');
    assert.equal(decodes, 0, 'a list before the first load decoded a rollout');
    await worker.run({ kind: 'compressed-load', stores }, 2, signal);
    assert.equal(decodes, 0, 'a load without the backfill field started the backfill');
    assert.equal(
      readCompressedStore(stores.facts).entries.has(pair.compressed),
      false,
      'a load without the backfill field recorded the held list',
    );
    // The backfill start releases the list it waited for.
    await worker.run(
      {
        kind: 'compressed-load',
        stores,
        backfill: { workspace: pair.directory, roots: [pair.directory], launch: 'one' },
      },
      3,
      signal,
    );
    await vi.waitFor(() => {
      const entry = readCompressedStore(stores.facts).entries.get(pair.compressed);
      assert.equal(entry?.decodedLength, pair.body.length, 'the backfill did not publish the decoded entry');
      assert.equal(entry?.complete, true);
    });
    assert.ok(decodes > 0, 'the decode was not counted');
  } finally {
    await stopWorker(worker);
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

// A recognizable reducer state for the facts of the transport tests. Each entry with `bytes` of state goes in a batch of
// its own, because the batch limit is 4 MiB.
const SNAPSHOT_MARK = 'snapshot-mark-é';
function markedFact(name: string, bytes: number, state: object = {}): CompressedFactEntry {
  const event = `${SNAPSHOT_MARK}${'x'.repeat(1000)}`;
  return {
    file: `${name}.jsonl.zst`,
    pairKey: name,
    ...compressedEntryVersions(),
    threadId: `thread-${name}`,
    complete: true,
    spend: {
      file: name,
      workspace: 'w',
      size: 1,
      mtimeMs: 1,
      offset: 0,
      trailing: '',
      buckets: [],
      lifetimeBuckets: [],
      indexedAt: 1,
      parserKind: 'codex',
      parserState: {
        recentRequestEvents: Array.from({ length: Math.ceil(bytes / event.length) }, () => event),
        pendingOwnership: { turn: true },
        pendingRequests: { request: [] },
        agentPath: '/root/wörker',
        openingSessionId: `opening-${name}`,
        ...state,
      },
    },
  };
}

// The JSON size of a list of entries in UTF-8 bytes.
const jsonBytes = (entries: readonly object[]) =>
  entries.reduce((sum, entry) => sum + Buffer.byteLength(JSON.stringify(entry)), 0);

// The UTF-8 length without its line break of the last line that the store files hold for `file`, read from the disk.
function storedLineBytes(directory: string, file: string): number | undefined {
  let bytes: number | undefined;
  for (const name of fs
    .readdirSync(directory)
    .filter((held) => /^(segment|shard)-/.test(held))
    .sort())
    for (const line of fs.readFileSync(path.join(directory, name)).toString('utf8').split('\n'))
      if (line && (JSON.parse(line) as CompressedFactEntry).file === file) bytes = Buffer.byteLength(line);
  return bytes;
}

// A full entry cannot cross to the host, and a display record cannot enter the ledger or an adoption input. The type check
// of the suite runs these lines.
test('the host messages take no full fact entry, and no full record takes a display record', () => {
  const full = markedFact('typed', 10);
  // @ts-expect-error A full entry holds the reducer state.
  const loaded: Extract<ProgressiveValue, { kind: 'compressed-load' }>['entries'] = [full];
  // @ts-expect-error A full entry holds the reducer state.
  const adopted: Extract<ProgressiveValue, { kind: 'compressed-adopt' }>['entry'] = full;
  // @ts-expect-error A full entry holds the reducer state.
  const batch: CompressedFactsBatch['entries'] = [full];
  const display = compressedFactDisplay(full).spend!;
  // @ts-expect-error A display record cannot resume a scan.
  const ledger: SpendFileIndex = display;
  // @ts-expect-error A display record cannot supply an adoption.
  const adoption: CompressedAdoptionInput['spend'] = display;
  assert.ok(loaded && adopted && batch && ledger && adoption);
});

test('each load post and the follow carry the display form of a fact, and a malformed state keeps its batch', async () => {
  const directory = tempDir('worker-fact-display-');
  const stores = { facts: path.join(directory, 'facts'), openings: path.join(directory, 'openings') };
  fs.mkdirSync(stores.facts);
  const MiB = 1024 * 1024;
  // Each bulk fact holds 1.5 MiB of reducer state and a 1.5 MiB name, so it is 3 MiB as stored and 1.5 MiB as posted.
  const bulk = (name: string) => ({
    ...markedFact(name, 1.5 * MiB),
    title: { label: name, fullLabel: 'é'.repeat(0.75 * MiB) } as never,
  });
  // An old entry with a malformed state sits between two valid entries of one batch.
  const malformed = markedFact('malformed', 1024, { pendingRequests: { t: null }, pendingOwnership: 5 });
  const nameOnly = { file: 'name.jsonl.zst', pairKey: 'name', ...compressedEntryVersions(), nameOnly: true };
  const facts = [bulk('a'), bulk('b'), bulk('e'), bulk('f'), bulk('g'), malformed, markedFact('c', 1024)];
  const segment = path.join(stores.facts, 'segment-1-holder-0');
  fs.writeFileSync(segment, [...facts, nameOnly].map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  // The UTF-8 length of each stored line without its line break, as the test counts it.
  const storedLength = new Map<string, number>();
  const countLines = (file: string) => {
    for (const line of fs
      .readFileSync(file)
      .toString('utf8')
      .split('\n')
      .filter((text) => text.length))
      storedLength.set((JSON.parse(line) as CompressedFactEntry).file, Buffer.byteLength(line));
  };
  countLines(segment);
  const posted = (entry: CompressedFactEntry) => Buffer.byteLength(JSON.stringify(compressedFactDisplay(entry)));
  // Two bulk facts fit in one post of posted JSON, and a third passes it. As stored, each bulk fact passes half of it.
  assert.ok(posted(facts[0]) + posted(facts[1]) <= 4 * MiB, 'two bulk facts pass one post');
  assert.ok(posted(facts[0]) + posted(facts[1]) + posted(facts[2]) > 4 * MiB, 'three bulk facts fit one post');
  assert.ok(storedLength.get(facts[0].file)! * 2 > 4 * MiB, 'two stored bulk facts fit one post');
  const worker = new ProgressiveWorker(source);
  const posts: Extract<ProgressiveValue, { kind: 'compressed-load' }>[] = [];
  const take = (value: ProgressiveResult['value'] | undefined) => {
    assert.ok(value?.kind === 'compressed-load', `the load answered ${value?.kind}`);
    posts.push(value);
  };
  const signal = new AbortController().signal;
  try {
    take((await worker.run({ kind: 'compressed-load', stores }, 1, signal, (progress) => take(progress.value)))?.value);
    assert.deepEqual(
      posts.map((post) => [post.done, post.entries.map((entry) => entry.file)]),
      [
        [false, ['a.jsonl.zst', 'b.jsonl.zst']],
        [false, ['e.jsonl.zst', 'f.jsonl.zst']],
        [true, ['g.jsonl.zst', 'malformed.jsonl.zst', 'c.jsonl.zst']],
      ],
      'the load did not post its batches of posted size as progress and its last batch in the reply',
    );
    assert.deepEqual(
      posts.map((post) => ['consumed' in post, 'nameOnly' in post]),
      [
        [false, false],
        [false, false],
        [true, true],
      ],
      'a progress post carried the offsets or the names, or the reply lacked them',
    );
    assert.deepEqual(posts[2].nameOnly, ['name.jsonl.zst']);
    assert.deepEqual(posts[2].consumed, [['segment-1-holder-0', fs.statSync(segment).size]]);
    // A distinct fact appended after the reply reaches the host through the follow.
    const followed = markedFact('d', 1024, { pendingOwnership: {}, pendingRequests: { request: [{ at: 1 }] } });
    const appended = path.join(stores.facts, 'segment-1-holder-1');
    fs.writeFileSync(appended, `${JSON.stringify(followed)}\n`);
    countLines(appended);
    take((await worker.run({ kind: 'compressed-load', stores }, 2, signal))?.value);
    assert.deepEqual(
      posts[3].entries.map((entry) => entry.file),
      ['d.jsonl.zst'],
    );
    const full = new Map([...facts, followed].map((entry) => [entry.file, entry]));
    for (const post of posts) {
      assert.equal(JSON.stringify(post.entries).includes(SNAPSHOT_MARK), false, 'a post carried the reducer state');
      for (const entry of post.entries) {
        const { parserState: _state, ...kept } = full.get(entry.file)!.spend!;
        assert.equal('parserState' in entry.spend!, false, entry.file);
        assert.deepEqual({ ...entry.spend!, display: undefined }, { ...kept, display: undefined }, entry.file);
      }
      const stored = post.entries.reduce((sum, entry) => sum + storedLength.get(entry.file)!, 0);
      assert.deepEqual(
        [post.fullBytes, post.postedBytes],
        [stored, jsonBytes(post.entries)],
        'the byte counts of a post differ from its stored lines and its UTF-8 JSON size',
      );
    }
    const display = (file: string) =>
      posts.flatMap((post) => post.entries).find((entry) => entry.file === file)!.spend!;
    assert.deepEqual(display('a.jsonl.zst').display, {
      pendingOwnership: true,
      pendingRequests: false,
      agentPath: '/root/wörker',
      openingSessionId: 'opening-a',
    });
    assert.deepEqual(display('d.jsonl.zst').display, {
      pendingOwnership: false,
      pendingRequests: true,
      agentPath: '/root/wörker',
      openingSessionId: 'opening-d',
    });
    assert.deepEqual(
      [display('malformed.jsonl.zst').display.pendingOwnership, display('malformed.jsonl.zst').display.pendingRequests],
      [false, false],
    );
    // The store still holds the full reducer state.
    assert.deepEqual(
      readCompressedStore(stores.facts).entries.get('a.jsonl.zst')?.spend?.parserState,
      facts[0].spend!.parserState,
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.skipIf(!zstdCompress)(
  'an adoption reply carries the display form of the entry as the writer stored it, and the store keeps the state',
  async () => {
    const root = tempDir('worker-adopt-display-');
    const id = '01a032c9-1a92-7931-845c-723117d24dbe';
    const plain = path.join(root, `rollout-2026-08-25T12-00-00-${id}.jsonl`);
    const twin = `${plain}.zst`;
    const first = `${JSON.stringify({ type: 'session_meta', timestamp: '2026-08-25T12:00:00Z', payload: { id, cwd: root } })}\n`;
    fs.writeFileSync(twin, zstdCompress!(Buffer.from(first)));
    const mtime = new Date(1_700_000_000_000);
    fs.utimesSync(twin, mtime, mtime);
    const stores = { facts: path.join(root, 'facts'), openings: path.join(root, 'openings') };
    const spend = markedFact('plain', 64 * 1024).spend!;
    // The title passes the size limit of a stored entry, so the writer keeps only its names.
    const label = `long-${'é'.repeat(600 * 1024)}`;
    // Each serialization of the full entry in the worker appends one mark to this file.
    const serialized = path.join(root, 'serialized');
    const counter =
      `const countFs=require('node:fs'),countJson=JSON.stringify;JSON.stringify=function(value,...rest){` +
      `if(value&&value.file===${JSON.stringify(twin)}&&value.spend&&value.spend.parserState!==undefined)` +
      `countFs.appendFileSync(${JSON.stringify(serialized)},'x');return countJson.call(this,value,...rest)};`;
    const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(root)};${counter}` + source);
    try {
      const answered = await worker.run(
        {
          kind: 'compressed-adopt',
          adoption: {
            twin,
            plain,
            plainMtimeMs: mtime.getTime(),
            title: { label: 'Keep', fullLabel: label } as never,
            opening: { sessionId: id, cwd: root } as never,
            spend,
          },
          stores,
        },
        1,
        new AbortController().signal,
      );
      assert.ok(answered?.value.kind === 'compressed-adopt' && answered.value.durable, 'the adoption did not settle');
      const reply = answered.value;
      const stored = readCompressedStore(stores.facts).entries.get(twin)!;
      assert.equal(JSON.stringify(reply.entry).includes(SNAPSHOT_MARK), false, 'the reply carried the reducer state');
      assert.deepEqual(stored.spend?.parserState, spend.parserState, 'the store lost the reducer state');
      assert.equal(stored.title, undefined, 'the writer kept an oversized title');
      assert.deepEqual(
        [reply.entry.title, reply.entry.carriedName],
        [undefined, { label: 'Keep', fullLabel: label }],
        'the reply differs from the stored entry',
      );
      assert.deepEqual(reply.entry.spend?.display, {
        pendingOwnership: true,
        pendingRequests: false,
        agentPath: '/root/wörker',
        openingSessionId: 'opening-plain',
      });
      assert.deepEqual(
        [reply.fullBytes, reply.postedBytes],
        [storedLineBytes(stores.facts, twin), jsonBytes([reply.entry])],
        'the byte counts of the reply differ from its stored line and its UTF-8 JSON size',
      );
      // The writer serializes the entry to bound its title and to write its line. The reply reuses that line.
      assert.equal(fs.readFileSync(serialized, 'utf8').length, 2, 'the reply serialized the full entry again');
    } finally {
      await stopWorker(worker);
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(!zstdCompress)('a backfill batch carries the display form, and the store keeps the state', async () => {
  const pair = compressedRolloutPair();
  const stores = { facts: path.join(pair.directory, 'facts'), openings: path.join(pair.directory, 'openings') };
  const published: CompressedFactsBatch[] = [];
  const worker = new ProgressiveWorker(
    source,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (batch) => published.push(batch),
  );
  try {
    const signal = new AbortController().signal;
    await worker.run(
      {
        kind: 'compressed-load',
        stores,
        backfill: { workspace: pair.directory, roots: [pair.directory], launch: 'one' },
      },
      1,
      signal,
    );
    await worker.run(
      {
        kind: 'claude-children',
        parents: [],
        repositoryRoots: [pair.directory],
        compressed: [pair.compressed],
        compressedStores: stores,
      } as never,
      2,
      signal,
    );
    await vi.waitFor(() => assert.equal(published.length, 1, 'the backfill did not publish the entry'));
    const [batch] = published;
    const stored = readCompressedStore(stores.facts).entries.get(pair.compressed)!;
    const state = stored.spend?.parserState as { openingSessionId?: string } | undefined;
    assert.equal(state?.openingSessionId, COMPRESSED_THREAD, 'the store lost the reducer state');
    assert.equal(JSON.stringify(batch).includes('"parserState"'), false, 'the batch carried the reducer state');
    assert.equal(batch.entries[0].spend?.display.openingSessionId, COMPRESSED_THREAD);
    assert.deepEqual(
      [batch.fullBytes, batch.postedBytes],
      [storedLineBytes(stores.facts, pair.compressed), jsonBytes(batch.entries)],
      'the byte counts of the batch differ from its stored line and its UTF-8 JSON size',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

test.skipIf(!zstdCompress)(
  'a stream cut inside a frame retries at 10 s, 60 s and 600 s and then saves unreadable',
  async () => {
    const pair = compressedRolloutPair(undefined, 2);
    const whole = fs.readFileSync(pair.compressed);
    fs.writeFileSync(pair.compressed, whole.subarray(0, whole.length - 8));
    let decodes = 0;
    const harness = backfillHarness({
      stream: async (...args) => {
        decodes++;
        return streamCompressedRollout(...args);
      },
      exists: () => false,
    });
    const { backfill, batches, advance, scheduled } = harness;
    try {
      backfill.setNames([pair.compressed]);
      await vi.waitFor(() => assert.equal(scheduled.length, 1, 'the cut twin did not schedule a retry'));
      assert.equal(decodes, 1, 'the first decode did not run');
      assert.equal(scheduled[0].at - harness.now(), 10_000);
      advance(9_999);
      assert.equal(decodes, 1, 'the retry ran before 10 s');
      advance(1);
      await vi.waitFor(() => assert.equal(decodes, 2));
      await vi.waitFor(() => assert.equal(scheduled.length, 1));
      assert.equal(scheduled[0].at - harness.now(), 60_000);
      advance(60_000);
      await vi.waitFor(() => assert.equal(decodes, 3));
      await vi.waitFor(() => assert.equal(scheduled.length, 1));
      assert.equal(scheduled[0].at - harness.now(), 600_000);
      advance(600_000);
      await vi.waitFor(() => assert.equal(decodes, 4));
      await vi.waitFor(() => {
        advance(1_000);
        assert.equal(batches.flatMap((batch) => batch.entries).length, 1, 'no unreadable entry');
      });
      const entry = batches.flatMap((batch) => batch.entries)[0];
      assert.equal(entry.unreadable, true);
      assert.equal(entry.unreadableLaunch, 'launch-1');
      assert.equal(entry.decodedLength, undefined, 'an unreadable entry claimed a decoded length');
      assert.equal(entry.nameOnly, true, 'an unreadable entry without earlier facts gives a row');
      // The same launch tries nothing else for the saved revision.
      harness.known.set(pair.compressed, entry);
      backfill.setNames([pair.compressed]);
      await vi.waitFor(() => assert.equal(scheduled.length, 0));
      assert.equal(decodes, 4, 'the saved revision was tried again in the same launch');
      // A new revision restarts the count at the first delay.
      fs.writeFileSync(pair.compressed, whole.subarray(0, whole.length - 4));
      harness.known.delete(pair.compressed);
      backfill.setNames([pair.compressed]);
      await vi.waitFor(() => assert.equal(decodes, 5, 'a new revision did not restart the count'));
      await vi.waitFor(() => assert.equal(scheduled.length, 1));
      assert.equal(scheduled[0].at - harness.now(), 10_000, 'the count did not restart at the first delay');
    } finally {
      backfill.dispose();
      fs.rmSync(pair.directory, { recursive: true, force: true });
    }
  },
);

test.skipIf(!zstdCompress)('a new size or modification time restarts the retry count', async () => {
  const pair = compressedRolloutPair(undefined, 2);
  const whole = fs.readFileSync(pair.compressed);
  fs.writeFileSync(pair.compressed, whole.subarray(0, whole.length - 8));
  let decodes = 0;
  const harness = backfillHarness({
    stream: async (...args) => {
      decodes++;
      return streamCompressedRollout(...args);
    },
    exists: () => false,
  });
  const { backfill, advance, scheduled } = harness;
  try {
    backfill.setNames([pair.compressed]);
    await vi.waitFor(() => assert.equal(scheduled.length, 1, 'the cut twin did not schedule a retry'));
    assert.equal(scheduled[0].at - harness.now(), 10_000);
    advance(10_000);
    await vi.waitFor(() => assert.equal(decodes, 2));
    await vi.waitFor(() => assert.equal(scheduled.length, 1));
    assert.equal(scheduled[0].at - harness.now(), 60_000, 'the second failure did not take the second delay');
    // Another cut of the file is a new revision, so its next failure takes the first delay again.
    fs.writeFileSync(pair.compressed, whole.subarray(0, whole.length - 3));
    advance(60_000);
    await vi.waitFor(() => assert.equal(decodes, 3));
    await vi.waitFor(() => assert.equal(scheduled.length, 1));
    assert.equal(scheduled[0].at - harness.now(), 10_000, 'a new revision kept the old retry count');
  } finally {
    backfill.dispose();
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

test.skipIf(!zstdCompress)('a cut opening retries, and a replacement under the same name lists', async () => {
  const pair = compressedRolloutPair();
  const whole = fs.readFileSync(pair.compressed);
  fs.writeFileSync(pair.compressed, whole.subarray(0, 12));
  const harness = backfillHarness({ exists: () => false });
  const { backfill, scheduled, openings, facts } = harness;
  try {
    backfill.setNames([pair.compressed]);
    await vi.waitFor(() => assert.equal(scheduled.length, 1, 'the cut opening scheduled no retry'));
    assert.deepEqual(openings, [], 'a cut opening saved a current null opening');
    fs.writeFileSync(pair.compressed, whole);
    backfill.setRoots(['/']);
    await vi.waitFor(() =>
      assert.equal(facts[0]?.decodedLength, pair.body.length, 'the repaired file stayed unlisted'),
    );
  } finally {
    backfill.dispose();
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

// A facts store whose appends reach real segment lines, so a later launch reads what an earlier one wrote.
// A facts store whose writer puts each call in a segment file of its own. It reports each line with the place that a
// reader of the store finds it at.
function storeBackedFacts(directory: string) {
  fs.mkdirSync(directory, { recursive: true });
  let segment = 0;
  const line = (entries: CompressedFactEntry[]): CompressedStoredLine[] => {
    const seq = segment++;
    let offset = 0;
    const stored = entries.map((entry) => {
      const bytes = Buffer.byteLength(`${JSON.stringify(entry)}\n`);
      const written = { entry, bytes, position: { epoch: 1, token: 'holder', seq, offset } };
      offset += bytes;
      return written;
    });
    fs.writeFileSync(
      path.join(directory, `segment-1-holder-${seq}`),
      entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''),
    );
    return stored;
  };
  return {
    line,
    holder: {
      directory,
      append: async (
        entries: CompressedFactEntry[],
        _revisionHolds?: () => boolean,
        report?: (stored: CompressedStoredLine) => void,
      ) => {
        for (const stored of line(entries)) report?.(stored);
        return entries.map(() => true);
      },
      durable: async () => true,
    } as unknown as CompressedStoreHolder,
  };
}

test.skipIf(!zstdCompress)('a failed decode keeps a shown total and the row name through a restart', async () => {
  const pair = compressedRolloutPair(undefined, 2);
  const whole = fs.readFileSync(pair.compressed);
  fs.writeFileSync(pair.compressed, whole.subarray(0, whole.length - 8));
  const stat = readRolloutStat(pair.compressed)!;
  const store = storeBackedFacts(path.join(pair.directory, 'facts'));
  // A charge of $10, in a dated bucket and in the lifetime bucket.
  const charge = { requests: 1, reportedCost: 10, reportedCostBasis: 'list', usage: {} };
  const spend = {
    file: pair.compressed.replace(/\.zst$/, ''),
    buckets: [{ ...charge, localDate: '2026-11-30' }],
    lifetimeBuckets: [charge],
    complete: true,
  } as never;
  const adopted: CompressedFactEntry = {
    file: pair.compressed,
    pairKey: compressedPairKey(pair.compressed),
    ...compressedEntryVersions(),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    threadId: COMPRESSED_THREAD,
    adopted: true,
    complete: true,
    opening: compressedOpening,
    spend,
    title: { label: 'Shown name', fullLabel: 'Shown name in full', size: stat.size, mtimeMs: stat.mtimeMs } as never,
  };
  store.line([adopted]);
  const shownTotal = (entry: CompressedFactEntry | CompressedFactDisplay) =>
    compressedSpendDisplayFiles(
      [],
      [
        {
          pairKey: entry.pairKey,
          threadId: entry.threadId ?? null,
          spend: entry.spend!,
          complete: entry.complete === true,
        },
      ],
      () => null,
    );
  const launchOnce = async (launch: string) => {
    const harness = backfillHarness({ facts: store.holder, launch, exists: () => false });
    harness.known.set(
      pair.compressed,
      compressedEntrySeed(readCompressedStore(store.holder.directory).entries.get(pair.compressed)!),
    );
    try {
      harness.backfill.setNames([pair.compressed]);
      await vi.waitFor(() => {
        harness.advance(600_000);
        assert.ok(
          harness.batches.some((batch) => batch.entries[0].unreadableLaunch === launch),
          'no unreadable entry',
        );
      });
    } finally {
      harness.backfill.dispose();
    }
    return harness.batches.at(-1)!.entries[0];
  };
  // The dollars of the lifetime buckets and of the dated buckets of each shown record, each summed on its own, since
  // the shown total falls back to the dated buckets when the lifetime buckets are gone.
  const sum = (buckets: readonly { reportedCost?: number | null }[] | undefined) =>
    buckets?.reduce((total, bucket) => total + (bucket.reportedCost ?? 0), 0);
  const dollars = (entry: CompressedFactEntry | CompressedFactDisplay) =>
    shownTotal(entry).map((record) => [sum(record.lifetimeBuckets), sum(record.buckets)]);
  try {
    const entry = await launchOnce('launch-1');
    assert.equal(entry.unreadable, true);
    assert.deepEqual(dollars(entry), [[10, 10]], 'a failed decode lowered the shown total');
    assert.equal(entry.title?.label, 'Shown name', 'a failed decode blanked the row name');
    assert.equal(entry.complete, true, 'the entry lost its complete mark');
    assert.equal(entry.nameOnly, undefined, 'an entry with facts turned into a name-only record');
    const stored = readCompressedStore(store.holder.directory).entries.get(pair.compressed)!;
    assert.deepEqual(dollars(stored), [[10, 10]], 'the store lost the shown total');
    const restarted = await launchOnce('launch-2');
    assert.deepEqual(dollars(restarted), [[10, 10]], 'a restart lowered the shown total');
    assert.equal(restarted.title?.label, 'Shown name', 'a restart blanked the row name');
  } finally {
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

test.skipIf(!zstdCompress)('a saved unreadable entry takes one attempt on another launch', async () => {
  const pair = compressedRolloutPair(undefined, 2);
  const whole = fs.readFileSync(pair.compressed);
  fs.writeFileSync(pair.compressed, whole.subarray(0, whole.length - 8));
  const stat = readRolloutStat(pair.compressed)!;
  let decodes = 0;
  const harness = backfillHarness({
    launch: 'launch-2',
    exists: () => false,
    stream: async (...args) => {
      decodes++;
      return streamCompressedRollout(...args);
    },
  });
  harness.known.set(pair.compressed, {
    file: pair.compressed,
    pairKey: pair.compressed,
    ...compressedEntryVersions(),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    nameOnly: true,
    unreadable: true,
    unreadableLaunch: 'launch-1',
    opening: compressedOpening,
  });
  try {
    harness.backfill.setNames([pair.compressed]);
    await vi.waitFor(() => {
      harness.advance(0);
      assert.equal(harness.batches.length, 1, 'the launch did not save its attempt');
    });
    assert.equal(decodes, 1, 'a saved unreadable entry decoded more than once');
    assert.equal(harness.batches[0].entries[0].unreadableLaunch, 'launch-2');
    assert.equal(harness.scheduled.length, 0, 'a saved unreadable entry scheduled a retry');
  } finally {
    harness.backfill.dispose();
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

test('the backfill waits for a saved unreadable mark before the next file', async () => {
  const started: { file: string; released: boolean }[] = [];
  let released = false;
  let release: () => void = () => {};
  const appended: CompressedFactEntry[] = [];
  const gate = new Promise<void>((resolve) => (release = resolve));
  const harness = backfillHarness({
    exists: () => false,
    statOf: (file) => ({ ...unitStat, mtimeMs: file === 'unreadable.jsonl.zst' ? 9 : 2, isFile: true }),
    facts: {
      directory: tempDir('backfill-store-'),
      append: async (entries: CompressedFactEntry[]) => {
        appended.push(...entries);
        await gate;
        return entries.map(() => true);
      },
      durable: async () => true,
    } as never,
    stream: async (file) => {
      started.push({ file, released });
      return file === 'unreadable.jsonl.zst' ? ({ kind: 'failed' } as never) : unitDecoded();
    },
  });
  seedBody(harness, 'next.jsonl.zst');
  harness.known.set('unreadable.jsonl.zst', {
    file: 'unreadable.jsonl.zst',
    pairKey: 'unreadable.jsonl.zst',
    ...compressedEntryVersions(),
    size: unitStat.size,
    mtimeMs: 9,
    nameOnly: true,
    unreadable: true,
    unreadableLaunch: 'earlier',
    opening: compressedOpening,
  });
  harness.backfill.setNames(['next.jsonl.zst', 'unreadable.jsonl.zst']);
  await vi.waitFor(() => assert.equal(appended.length, 1, 'the unreadable mark did not reach the store'));
  released = true;
  release();
  await vi.waitFor(() => assert.equal(started.length, 2, 'the next file did not start'));
  assert.deepEqual(
    started,
    [
      { file: 'unreadable.jsonl.zst', released: false },
      { file: 'next.jsonl.zst', released: true },
    ],
    'the next file started before the unreadable mark was on disk',
  );
  harness.backfill.dispose();
});

test('a failed adoption of a twin that the plan skipped queues the twin and plans again', async () => {
  let plainPresent = true;
  const decoded: string[] = [];
  const harness = backfillHarness({
    exists: () => plainPresent,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async (file) => {
      decoded.push(file);
      return unitDecoded();
    },
  });
  seedBody(harness, 'twin.jsonl.zst');
  try {
    harness.backfill.setNames(['twin.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 0));
    assert.deepEqual(decoded, [], 'a twin with a plain file decoded');
    plainPresent = false;
    harness.backfill.noteAdoptionFailed('twin.jsonl.zst');
    await vi.waitFor(() => assert.deepEqual(decoded, ['twin.jsonl.zst'], 'the failed adoption did not plan again'));
  } finally {
    harness.backfill.dispose();
  }
});

test.skipIf(!zstdCompress)('a worker failed adoption reaches the backfill', async () => {
  const pair = compressedRolloutPair();
  const stores = { facts: path.join(pair.directory, 'facts'), openings: path.join(pair.directory, 'openings') };
  const plain = pair.compressed.replace(/\.zst$/, '');
  fs.copyFileSync(pair.plain, plain);
  const worker = new ProgressiveWorker(source);
  const signal = new AbortController().signal;
  try {
    await worker.run(
      {
        kind: 'compressed-load',
        stores,
        backfill: { workspace: pair.directory, roots: [pair.directory], launch: 'one' },
      },
      1,
      signal,
    );
    await worker.run(
      {
        kind: 'claude-children',
        parents: [],
        repositoryRoots: [pair.directory],
        compressed: [pair.compressed],
        compressedStores: stores,
      } as never,
      2,
      signal,
    );
    await vi.waitFor(() =>
      assert.equal(readCompressedStore(stores.facts).entries.get(pair.compressed)?.nameOnly, true),
    );
    fs.rmSync(plain);
    await worker.run(
      { kind: 'compressed-adopt', adoption: { twin: pair.compressed, plain, plainMtimeMs: -1 }, stores },
      3,
      signal,
    );
    await vi.waitFor(() => {
      const entry = readCompressedStore(stores.facts).entries.get(pair.compressed);
      assert.equal(entry?.decodedLength, pair.body.length, 'the failed adoption did not reach the backfill');
    });
  } finally {
    await stopWorker(worker);
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

test('a failed opening read takes the retries and saves no current opening', async () => {
  let reads = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    readFirst: async () => {
      reads++;
      throw new Error('EACCES');
    },
  });
  try {
    harness.backfill.setNames(['unplaced.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 1, 'the failed read scheduled no retry'));
    assert.equal(harness.scheduled[0].at - harness.now(), 10_000);
    assert.equal(reads, 1);
    assert.equal(harness.openings.length, 0, 'a failed read saved a current opening');
    harness.advance(10_000);
    await vi.waitFor(() => assert.equal(reads, 2, 'the retry did not read again'));
    assert.equal(harness.openings.length, 0, 'a failed retry saved a current opening');
  } finally {
    harness.backfill.dispose();
  }
});

test('a zstd error on an opening read reports a failed read', async () => {
  const directory = tempDir('first-record-');
  const file = path.join(directory, 'broken.jsonl.zst');
  fs.writeFileSync(file, 'not a zstd frame, but long enough to reach the decoder');
  const report: { failed?: boolean } = {};
  try {
    assert.equal(await readCompressedFirstRecord(file, 1024, report), null);
    assert.equal(report.failed, true, 'a zstd error read as a rollout without an opening');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a replaced file restarts a failed revision with an unchanged list and roots', async () => {
  let stat = { ...unitStat, isFile: true };
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => stat,
    stream: async () => {
      decodes++;
      return { kind: 'failed' } as never;
    },
  });
  harness.known.set('cut.jsonl.zst', {
    file: 'cut.jsonl.zst',
    pairKey: 'cut.jsonl.zst',
    ...compressedEntryVersions(),
    nameOnly: true,
    opening: compressedOpening,
  });
  const fail = async (expected: number) => {
    await vi.waitFor(() => assert.equal(decodes, expected));
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 1));
  };
  try {
    harness.backfill.setNames(['cut.jsonl.zst']);
    await fail(1);
    harness.advance(10_000);
    await fail(2);
    harness.advance(60_000);
    await fail(3);
    harness.advance(600_000);
    await vi.waitFor(() => assert.equal(decodes, 4));
    await vi.waitFor(() => {
      harness.advance(0);
      assert.equal(harness.batches.flatMap((batch) => batch.entries)[0]?.unreadable, true, 'no terminal entry');
    });
    harness.backfill.setRoots(['/']);
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 0));
    assert.equal(decodes, 4, 'an unchanged file decoded again');
    stat = { ...stat, size: stat.size + 1 };
    harness.backfill.setRoots(['/']);
    await vi.waitFor(() => assert.equal(decodes, 5, 'the replaced file did not restart'));
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 1));
    assert.equal(harness.scheduled[0].at - harness.now(), 10_000, 'the replaced file kept the old count');
  } finally {
    harness.backfill.dispose();
  }
});

test('the plan waits for a discovery request before it stats a name', async () => {
  let busy = true;
  let stats = 0;
  const seen: number[] = [];
  const harness = backfillHarness({
    exists: () => false,
    busy: () => busy,
    wait: async () => {
      seen.push(stats);
      if (seen.length === 3) busy = false;
    },
    statOf: () => {
      stats++;
      return null;
    },
  });
  try {
    harness.backfill.setNames(['a.jsonl.zst']);
    await vi.waitFor(() => assert.equal(stats, 1, 'the plan never ran after the request ended'));
    assert.deepEqual(seen, [0, 0, 0], 'the plan read a stat while a request waited');
  } finally {
    harness.backfill.dispose();
  }
});

test('a plan yield and a store read yield wait for a request', async () => {
  let busy = false;
  const statBusy: boolean[] = [];
  const openings = tempDir('backfill-openings-');
  for (const seq of [0, 1])
    fs.writeFileSync(
      path.join(openings, `segment-1-holder-${seq}`),
      `${JSON.stringify({ file: `o${seq}.zst`, pairKey: `o${seq}`, factsVersion: 1 })}\n`,
    );
  let waits = 0;
  let yields = 0;
  const harness = backfillHarness({
    exists: () => false,
    openings: {
      directory: openings,
      append: async (entries: unknown[]) => entries.map(() => true),
      durable: async () => true,
    } as never,
    busy: () => busy,
    yieldStep: async () => {
      if (++yields === 1) busy = true;
    },
    wait: async () => {
      if (++waits === 3) busy = false;
    },
    statOf: () => {
      statBusy.push(busy);
      harness.advance(30);
      return null;
    },
  });
  try {
    harness.backfill.setNames(['a.jsonl.zst', 'b.jsonl.zst', 'c.jsonl.zst']);
    await vi.waitFor(() =>
      assert.equal(statBusy.filter(Boolean).length + statBusy.filter((b) => !b).length >= 3, true),
    );
    assert.equal(statBusy.includes(true), false, 'the plan ran on while a request waited');
    assert.ok(waits >= 3, 'the store read did not wait for the request');
  } finally {
    harness.backfill.dispose();
  }
});

test('a queued body that another window decoded is not decoded again', async () => {
  const decoded: string[] = [];
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async (file) => {
      decoded.push(file);
      harness.known.set('b.jsonl.zst', {
        file: 'b.jsonl.zst',
        pairKey: 'b.jsonl.zst',
        ...compressedEntryVersions(),
        size: unitStat.size,
        mtimeMs: unitStat.mtimeMs,
        decodedLength: 5,
        complete: true,
        opening: compressedOpening,
      });
      return unitDecoded();
    },
  });
  seedBody(harness, 'a.jsonl.zst');
  seedBody(harness, 'b.jsonl.zst');
  try {
    harness.backfill.setNames(['a.jsonl.zst', 'b.jsonl.zst']);
    await vi.waitFor(() => {
      harness.advance(0);
      assert.equal(harness.batches.length, 1, 'the first body did not publish');
    });
    assert.deepEqual(decoded, ['a.jsonl.zst'], 'a body that another window decoded was decoded again');
  } finally {
    harness.backfill.dispose();
  }
});

test('a throw on one job takes the retries and the next job runs', async () => {
  const decoded: string[] = [];
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async (file) => {
      decoded.push(file);
      if (file === 'bad.jsonl.zst') throw new Error('corrupt');
      return unitDecoded();
    },
  });
  seedBody(harness, 'bad.jsonl.zst');
  seedBody(harness, 'good.jsonl.zst');
  try {
    harness.backfill.setNames(['bad.jsonl.zst', 'good.jsonl.zst']);
    await vi.waitFor(() => assert.deepEqual(decoded, ['bad.jsonl.zst', 'good.jsonl.zst'], 'the next job did not run'));
    await vi.waitFor(() => assert.equal(harness.scheduled.length >= 1, true));
    assert.equal(
      harness.scheduled.some((item) => item.at - harness.now() === 10_000),
      true,
      'the failed job took no retry',
    );
  } finally {
    harness.backfill.dispose();
  }
});

test('a throw while planning one name leaves the other names', async () => {
  const decoded: string[] = [];
  const harness = backfillHarness({
    exists: () => false,
    statOf: (file) => {
      if (file === 'bad.jsonl.zst') throw new Error('EPERM');
      return { ...unitStat, isFile: true };
    },
    stream: async (file) => {
      decoded.push(file);
      return unitDecoded();
    },
  });
  seedBody(harness, 'good.jsonl.zst');
  try {
    harness.backfill.setNames(['bad.jsonl.zst', 'good.jsonl.zst']);
    await vi.waitFor(() => assert.deepEqual(decoded, ['good.jsonl.zst'], 'a throw on one name ended the plan'));
    assert.equal(
      harness.scheduled.some((item) => item.at - harness.now() === 600_000),
      true,
      'no later plan is due',
    );
  } finally {
    harness.backfill.dispose();
  }
});

test('a retry timer that fires before its due time still runs the retry', async () => {
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async () => {
      decodes++;
      return { kind: 'failed' } as never;
    },
  });
  seedBody(harness, 'cut.jsonl.zst');
  try {
    harness.backfill.setNames(['cut.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 1, 'no retry timer'));
    const timer = harness.scheduled.splice(0, 1)[0];
    timer.run();
    await vi.waitFor(() => assert.equal(decodes, 2, 'a timer that fired early lost the retry'));
  } finally {
    harness.backfill.dispose();
  }
});

const unitOpeningLine = JSON.stringify({
  type: 'session_meta',
  timestamp: timestamp(0),
  payload: { id: COMPRESSED_THREAD, cwd: '/repo' },
});

const backfillIdle = (backfill: CompressedBackfill) => !(backfill as unknown as { running: boolean }).running;

test.each(['missing', 'unsupported'] as const)(
  'a body stream that ends %s takes the retries and saves unreadable',
  async (answer) => {
    let decodes = 0;
    const harness = backfillHarness({
      exists: () => false,
      statOf: () => ({ ...unitStat, isFile: true }),
      readFirst: async () => unitOpeningLine,
      stream: async () => {
        decodes++;
        return { kind: answer };
      },
    });
    const { backfill, batches, advance, scheduled } = harness;
    try {
      backfill.setNames(['a.jsonl.zst']);
      for (const [attempt, delay] of [10_000, 60_000, 600_000].entries()) {
        await vi.waitFor(() => assert.equal(decodes, attempt + 1));
        await vi.waitFor(() => assert.equal(scheduled.length, 1, 'the stream end scheduled no retry'));
        assert.equal(scheduled[0].at - harness.now(), delay);
        advance(delay);
      }
      await vi.waitFor(() => assert.equal(decodes, 4));
      await vi.waitFor(() => {
        advance(1_000);
        assert.equal(batches.flatMap((batch) => batch.entries).length, 1, 'no unreadable entry');
      });
      const [entry] = batches.flatMap((batch) => batch.entries);
      assert.equal(entry.unreadable, true);
      assert.equal(entry.decodedLength, undefined, 'an unreadable entry claimed a decoded length');
    } finally {
      backfill.dispose();
    }
  },
);

test('a rollout that left the disk ends its retries', async () => {
  let gone = false;
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => (gone ? null : { ...unitStat, isFile: true }),
    stream: async () => {
      decodes++;
      return { kind: 'missing' };
    },
  });
  seedBody(harness, 'a.jsonl.zst');
  try {
    harness.backfill.setNames(['a.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 1, 'the stream end scheduled no retry'));
    gone = true;
    harness.advance(10_000);
    await vi.waitFor(() => assert.equal(backfillIdle(harness.backfill), true));
    assert.equal(decodes, 1, 'a rollout that left the disk decoded again');
    assert.equal(harness.scheduled.length, 0, 'a rollout that left the disk kept a timer');
    assert.deepEqual(harness.facts, [], 'a rollout that left the disk saved an entry');
  } finally {
    harness.backfill.dispose();
  }
});

test('a publish that does not reach the disk publishes on the next plan', async () => {
  let refusals = 1;
  const written: CompressedFactEntry[] = [];
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async () => unitDecoded(),
    facts: {
      directory: tempDir('backfill-refused-'),
      append: async (entries: CompressedFactEntry[]) => {
        if (refusals-- > 0) return entries.map(() => false);
        written.push(...entries);
        return entries.map(() => true);
      },
      durable: async () => false,
    } as unknown as CompressedStoreHolder,
  });
  seedBody(harness, 'a.jsonl.zst');
  try {
    harness.backfill.setNames(['a.jsonl.zst']);
    await vi.waitFor(() => assert.equal(written.length, 1, 'the name did not publish on the next plan'));
  } finally {
    harness.backfill.dispose();
  }
});

test('an unreadable entry that the store does not answer stays due for a later plan', async () => {
  let storeReads = 0;
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async () => {
      decodes++;
      return { kind: 'failed' };
    },
    readStore: async (_directory, _statOf, _yieldStep, onUnreadable) => {
      if (storeReads++ === 0) {
        onUnreadable?.('segment-retired');
        return { entries: new Map(), names: [] };
      }
      const stored = { file: 'a.jsonl.zst', pairKey: 'a', ...compressedEntryVersions() };
      return { entries: new Map([['a.jsonl.zst', stored]]), names: [] };
    },
  });
  const { backfill, batches, advance, scheduled } = harness;
  seedBody(harness, 'a.jsonl.zst');
  try {
    backfill.setNames(['a.jsonl.zst']);
    for (const delay of [10_000, 60_000, 600_000]) {
      await vi.waitFor(() => assert.equal(scheduled.length, 1, 'no retry timer'));
      advance(delay);
    }
    await vi.waitFor(() => assert.equal(storeReads, 1, 'the last retry read no store'));
    await vi.waitFor(() => assert.equal(scheduled.length, 1, 'the entry waited for no later plan'));
    assert.equal(scheduled[0].at - harness.now(), 600_000);
    assert.equal(batches.length, 0, 'a store that gave no answer published an entry');
    advance(600_000);
    await vi.waitFor(() => {
      advance(1_000);
      assert.equal(batches.flatMap((batch) => batch.entries)[0]?.unreadable, true, 'no unreadable entry');
    });
    assert.equal(decodes, 5, 'the later plan did not read the name once more');
  } finally {
    backfill.dispose();
  }
});

test.skipIf(!zstdCompress)('a rollout whose opening has no id takes the id in its file name', async () => {
  const directory = tempDir('worker-no-id-');
  const file = path.join(directory, `rollout-2026-01-01T00-00-00-${COMPRESSED_THREAD}.jsonl.zst`);
  fs.writeFileSync(
    file,
    zstdCompress!(
      Buffer.from(
        `${JSON.stringify({ timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { cwd: '/repo', source: 'cli', thread_source: 'user' } })}\n`,
      ),
    ),
  );
  const harness = backfillHarness({ exists: () => false });
  try {
    const entry = await derivedFactsOf(file, { reduceAbove: 1024, recordBytes: 4096 });
    assert.equal(entry.threadId, COMPRESSED_THREAD, 'the facts lost the id in the file name');
    harness.backfill.setNames([file]);
    await vi.waitFor(() => assert.ok(harness.openings.length >= 1));
    assert.equal(harness.openings[0].threadId, COMPRESSED_THREAD, 'the opening lost the id in the file name');
  } finally {
    harness.backfill.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a load reply returns name-only paths and keeps an unreadable name-only entry', async () => {
  const directory = tempDir('worker-name-only-');
  const stores = { facts: path.join(directory, 'facts'), openings: path.join(directory, 'openings') };
  fs.mkdirSync(stores.facts);
  const record = (file: string, fields: object) =>
    `${JSON.stringify({ file, pairKey: file, ...compressedEntryVersions(), ...fields })}\n`;
  fs.writeFileSync(
    path.join(stores.facts, 'segment-1-holder-0'),
    record('name.zst', { nameOnly: true }) +
      record('bad.zst', { nameOnly: true, unreadable: true, unreadableLaunch: 'old' }),
  );
  const worker = new ProgressiveWorker(source);
  try {
    const result: any = await worker.run({ kind: 'compressed-load', stores }, 1, new AbortController().signal);
    assert.deepEqual(result.value.nameOnly, ['name.zst'], 'the reply lost a name-only path');
    assert.deepEqual(
      result.value.entries.map((entry: CompressedFactEntry) => entry.file),
      ['bad.zst'],
      'the reply dropped the unreadable entry',
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A request can end on a partial reply, and the host never sends that list again for that worker and set of names.
test.skipIf(!zstdCompress)('the list of a request that ends partial reaches the backfill', async () => {
  const pair = compressedRolloutPair();
  const root = tempDir('worker-partial-list-');
  const fx = receiptDispatchFixture(root, 'claude', 'codex');
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  for (let index = 0; index < 1200; index++)
    fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
  const stores = { facts: path.join(pair.directory, 'facts'), openings: path.join(pair.directory, 'openings') };
  const published: CompressedFactDisplay[] = [];
  const worker = new ProgressiveWorker(
    `process.env.ARC_HOME=${JSON.stringify(fx.home)};performance.now=()=>0;${narrowReceiptBudget(source)}`,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (batch) => published.push(...batch.entries),
  );
  const signal = new AbortController().signal;
  try {
    await worker.run(
      {
        kind: 'compressed-load',
        stores,
        backfill: { workspace: pair.directory, roots: [pair.directory], launch: 'one' },
      },
      1,
      signal,
    );
    const pass = await worker.run(
      {
        kind: 'claude-children',
        parents: fx.catalog,
        catalog: fx.catalog,
        repositoryRoots: [root],
        compressed: [pair.compressed],
        compressedStores: stores,
      },
      2,
      signal,
    );
    assert.equal(pass?.value.kind, 'claude-children-progress');
    assert.equal(pass.value.compressedNames, 'recorded', 'a partial reply did not record the list');
    await vi.waitFor(() => assert.equal(published.length, 1, 'the backfill did not publish the entry'));
    assert.equal(published[0].file, pair.compressed);
  } finally {
    await stopWorker(worker);
    fs.rmSync(pair.directory, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A Codex requester whose rollout Codex compressed, with one standalone launch to its child. The parents of each request hold
// the child only, as the host sends them while the compressed rollout has no row. `keepPlain` keeps the plain rollout too.
function compressedRequesterFixture(childAgent: 'claude' | 'codex', keepPlain = false) {
  const root = tempDir('receipt-compressed-requester-');
  const fx = receiptDispatchFixture(root, 'codex', childAgent);
  fs.mkdirSync(fx.receipts.root, { recursive: true });
  fx.launch(fx.parent, fx.child);
  const twin = `${fx.parent.file}.zst`;
  fs.writeFileSync(twin, zstdCompress!(fs.readFileSync(fx.parent.file)));
  if (!keepPlain) fs.unlinkSync(fx.parent.file);
  const stores = { facts: path.join(root, 'facts'), openings: path.join(root, 'openings') };
  const request = { kind: 'claude-children' as const, parents: [fx.child], repositoryRoots: [root] };
  return { root, fx, twin, stores, request, listed: { ...request, compressed: [twin], compressedStores: stores } };
}

const dispatchedFrom = (result: ProgressiveResult | null, child: string) => {
  assert.ok(result?.value.kind === 'claude-children', result?.value.kind);
  return {
    parent: sessionParentIndex(result.value.references).get(child)?.parent,
    facts: result.value.dispatchFacts.filter((facts) => facts.sessionId === child).length,
  };
};

for (const childAgent of ['codex', 'claude'] as const)
  test.skipIf(!zstdCompress)(
    `a ${childAgent} child of a compressed Codex requester joins it, and a later epoch without the list keeps it`,
    async () => {
      const { fx, request, listed } = compressedRequesterFixture(childAgent);
      const worker = new ProgressiveWorker(
        `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + quietReceiptClock() + source,
      );
      try {
        for (const [generation, sent] of [listed, request].entries()) {
          const reply = await completeDiscovery(worker, sent, generation + 1, new AbortController().signal);
          assert.deepEqual(
            dispatchedFrom(reply, fx.child.sessionId),
            { parent: fx.parent.sessionId, facts: 1 },
            `epoch ${generation + 1}`,
          );
        }
      } finally {
        worker.stop();
      }
    },
  );

// The plain rollout of the requester is among the parents, and its compressed twin is in the list.
test.skipIf(!zstdCompress)('a requester with a plain row and a listed twin keeps one requester row', async () => {
  const { root, fx, stores, twin } = compressedRequesterFixture('codex', true);
  const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + source);
  try {
    const reply = await completeDiscovery(
      worker,
      {
        kind: 'claude-children',
        parents: [fx.parent, fx.child],
        repositoryRoots: [root],
        compressed: [twin],
        compressedStores: stores,
      },
      1,
      new AbortController().signal,
    );
    assert.deepEqual(dispatchedFrom(reply, fx.child.sessionId), { parent: fx.parent.sessionId, facts: 1 });
  } finally {
    worker.stop();
  }
});

// A Claude session of the catalog holds the session ID of the compressed Codex requester. The host matches a parent by its
// session ID alone, so a link to the Codex requester would place the child under the Claude session.
test.skipIf(!zstdCompress)('a compressed name whose session ID a Claude row holds gives no requester row', async () => {
  const { root, fx, stores, twin } = compressedRequesterFixture('codex');
  const claude = fx.write('claude', fx.parent.sessionId);
  const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + source);
  try {
    const reply = await completeDiscovery(
      worker,
      {
        kind: 'claude-children',
        parents: [claude, fx.child],
        repositoryRoots: [root],
        compressed: [twin],
        compressedStores: stores,
      },
      1,
      new AbortController().signal,
    );
    assert.deepEqual(dispatchedFrom(reply, fx.child.sessionId), { parent: undefined, facts: 0 });
  } finally {
    worker.stop();
  }
});

test.skipIf(!zstdCompress)('two compressed names with one session ID give the requester no row', async () => {
  const { root, fx, twin, listed } = compressedRequesterFixture('codex');
  const elsewhere = path.join(root, 'elsewhere', path.basename(twin));
  fs.mkdirSync(path.dirname(elsewhere));
  fs.copyFileSync(twin, elsewhere);
  const worker = new ProgressiveWorker(`process.env.ARC_HOME=${JSON.stringify(fx.home)};` + source);
  try {
    const reply = await completeDiscovery(
      worker,
      { ...listed, compressed: [twin, elsewhere] },
      1,
      new AbortController().signal,
    );
    assert.deepEqual(dispatchedFrom(reply, fx.child.sessionId), { parent: undefined, facts: 0 });
  } finally {
    worker.stop();
  }
});

// The first epoch has no list, so the launch ends at its requester. The store directories are an hour old before the first
// and the third epoch, so the store proves the revision of each scan that reads it. The second epoch reuses the completed
// scan. Its link writes the relationship cache, so the second epoch proves no revision and the third epoch reads the launch
// again. The fourth epoch reuses that scan with a list that drops the requester.
test.skipIf(!zstdCompress)(
  'a launch rejected at its compressed requester joins it when the list arrives with the next epoch, and leaves when the list drops it',
  async () => {
    const { fx, request, listed } = compressedRequesterFixture('codex');
    const age = () => {
      const hourAgo = Date.now() / 1000 - 3600;
      for (const directory of [fx.receipts.root, path.join(fx.home, 'cache', 'dispatch-relationships')])
        if (fs.existsSync(directory)) fs.utimesSync(directory, hourAgo, hourAgo);
    };
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + quietReceiptClock() + source,
    );
    const epoch = async (sent: typeof listed | typeof request, generation: number) => {
      if (generation % 2) age();
      const counts = { rejected: 0, reuses: 0, reused: 0 };
      for (let pass = 0; pass < 100; pass++) {
        const result = await worker.run(sent, generation, new AbortController().signal);
        assert.ok(result && 'charges' in result.value && result.value.charges, result?.value.kind);
        counts.rejected += result.value.charges.receiptLaunchesRejectedAtRequester ?? 0;
        counts.reuses += result.value.charges.receiptScanReuses ?? 0;
        counts.reused += result.value.charges.receiptScanReuseLaunches ?? 0;
        if (result.value.kind === 'claude-children' && !result.value.continuation)
          return { counts, ...dispatchedFrom(result, fx.child.sessionId) };
      }
      throw new Error('discovery never completed');
    };
    try {
      assert.deepEqual(await epoch(request, 1), {
        counts: { rejected: 1, reuses: 0, reused: 0 },
        parent: undefined,
        facts: 0,
      });
      assert.deepEqual(await epoch(listed, 2), {
        counts: { rejected: 0, reuses: 1, reused: 1 },
        parent: fx.parent.sessionId,
        facts: 1,
      });
      assert.deepEqual(await epoch(listed, 3), {
        counts: { rejected: 0, reuses: 1, reused: 1 },
        parent: fx.parent.sessionId,
        facts: 1,
      });
      assert.deepEqual(await epoch({ ...listed, compressed: [] }, 4), {
        counts: { rejected: 1, reuses: 1, reused: 1 },
        parent: undefined,
        facts: 0,
      });
    } finally {
      worker.stop();
    }
  },
);

// The child has no row in the first two epochs, so the read stops at the lookup of its dispatched session. The requester row
// comes from the list. The store directories are an hour old, so the second epoch reuses the completed scan without a read of
// the launch. The third epoch reuses it again with the row of the child.
test.skipIf(!zstdCompress)(
  'a launch of a compressed requester that stopped at its dispatched session links when the row of that session arrives',
  async () => {
    const { fx, listed } = compressedRequesterFixture('codex');
    const hourAgo = Date.now() / 1000 - 3600;
    for (const directory of [fx.receipts.root, path.join(fx.home, 'cache', 'dispatch-relationships')])
      if (fs.existsSync(directory)) fs.utimesSync(directory, hourAgo, hourAgo);
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(fx.home)};` + quietReceiptClock() + source,
    );
    const epoch = async (sent: typeof listed, generation: number) => {
      const counts = { reuses: 0, reread: 0, session: 0 };
      for (let pass = 0; pass < 100; pass++) {
        const result = await worker.run(sent, generation, new AbortController().signal);
        assert.ok(result && 'charges' in result.value && result.value.charges, result?.value.kind);
        counts.reuses += result.value.charges.receiptScanReuses ?? 0;
        counts.reread += result.value.charges.receiptScanReuseLaunchesUnlinked ?? 0;
        counts.session += result.value.charges.receiptScanReuseUnlinkedSession ?? 0;
        if (result.value.kind === 'claude-children' && !result.value.continuation)
          return { counts, ...dispatchedFrom(result, fx.child.sessionId) };
      }
      throw new Error('discovery never completed');
    };
    const without = { ...listed, parents: [fx.grandchild] };
    try {
      assert.deepEqual(await epoch(without, 1), {
        counts: { reuses: 0, reread: 0, session: 0 },
        parent: undefined,
        facts: 0,
      });
      assert.deepEqual(await epoch(without, 2), {
        counts: { reuses: 1, reread: 0, session: 1 },
        parent: undefined,
        facts: 0,
      });
      assert.deepEqual(await epoch({ ...listed, parents: [fx.grandchild, fx.child] }, 3), {
        counts: { reuses: 1, reread: 1, session: 1 },
        parent: fx.parent.sessionId,
        facts: 1,
      });
    } finally {
      worker.stop();
    }
  },
);

// The scan lists the launch first and ends each request after 256 steps, so the first request reads the launch without the
// list and the store keeps the scan open for later requests.
test.skipIf(!zstdCompress)(
  'a list that arrives while a receipt scan is open reads the rejected launch again',
  async () => {
    const { fx, request, listed } = compressedRequesterFixture('codex');
    for (let index = 0; index < 1200; index++)
      fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(fx.home)};` +
        launchesFirst(fx.receipts.root) +
        narrowReceiptBudget(source),
    );
    try {
      const first = await worker.run(request, 1, new AbortController().signal);
      assert.equal(first?.value.kind, 'claude-children-progress');
      assert.equal(
        first.value.charges?.receiptLaunchesRejectedAtRequester,
        1,
        'the first request did not read the launch',
      );
      const reply = await completeDiscovery(worker, listed, 2, new AbortController().signal);
      assert.deepEqual(dispatchedFrom(reply, fx.child.sessionId), { parent: fx.parent.sessionId, facts: 1 });
    } finally {
      worker.stop();
    }
  },
);

// Each receipt slice ends after two steps and posts the source count.
test.skipIf(!zstdCompress)(
  'the reply of a compressed requester keeps the checkpoint and the source count of the parents sent',
  async () => {
    const { fx, listed } = compressedRequesterFixture('codex');
    for (let index = 0; index < 8; index++)
      fs.mkdirSync(path.join(fx.receipts.root, `${index.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`));
    const limit = 'receiptSteps >= RECEIPT_STEPS';
    const status = 'performance.now() - statusAt >= 250';
    for (const text of [limit, status]) assert.equal(source.split(text).length - 1, 1, `${text} did not match`);
    const worker = new ProgressiveWorker(
      `process.env.ARC_HOME=${JSON.stringify(fx.home)};` +
        source.replace(limit, 'receiptSteps >= 2').replace(status, 'true'),
    );
    const known: number[] = [];
    try {
      let reply: ProgressiveResult | null = null;
      for (let pass = 0; pass < 100 && reply?.value.kind !== 'claude-children'; pass++)
        reply = await worker.run(listed, 1, new AbortController().signal, (value) => {
          if (value.value.kind === 'discovery-status') known.push(value.value.known);
        });
      assert.ok(reply?.value.kind === 'claude-children');
      assert.deepEqual(
        reply.value.checkpoint?.catalog,
        [fx.child],
        'the checkpoint holds a row the request did not send',
      );
      assert.ok(known.length > 0, 'no slice posted its source count');
      assert.deepEqual(new Set(known), new Set([1]), 'the source count holds a row the request did not send');
    } finally {
      worker.stop();
    }
  },
);

// The first load waits on its store read. A list that arrives in that wait is newer than the list the worker holds.
test.skipIf(!zstdCompress)('a list that arrives during the first store read replaces the held list', async () => {
  const pair = compressedRolloutPair();
  const stores = { facts: path.join(pair.directory, 'facts'), openings: path.join(pair.directory, 'openings') };
  const poll = 'const polled = await follower.poll();';
  assert.equal(source.split(poll).length - 1, 1, 'The store poll did not match');
  const deferred = source.replace(
    poll,
    `while (heldCompressedNames.get(request.stores.facts)?.[0] === 'older.jsonl.zst') await new Promise((resolve) => setImmediate(resolve));${poll}`,
  );
  const published: CompressedFactDisplay[] = [];
  const worker = new ProgressiveWorker(
    deferred,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (batch) => published.push(...batch.entries),
  );
  const signal = new AbortController().signal;
  const pass = (compressed: string[]) =>
    ({
      kind: 'claude-children',
      parents: [],
      repositoryRoots: [pair.directory],
      compressed,
      compressedStores: stores,
    }) as never;
  try {
    const held: any = await worker.run(pass(['older.jsonl.zst']), 1, signal);
    assert.equal(held?.value.compressedNames, 'held');
    const load = worker.run(
      {
        kind: 'compressed-load',
        stores,
        backfill: { workspace: pair.directory, roots: [pair.directory], launch: 'one' },
      },
      2,
      signal,
    );
    const newer: any = await worker.run(pass([pair.compressed]), 3, signal);
    assert.equal(newer?.value.compressedNames, 'held', 'a list during the first store read did not wait');
    const loaded: any = await load;
    assert.equal(loaded?.value.heldNamesRecorded, 1, 'the first load did not record the newer list');
    await vi.waitFor(() => assert.equal(published.length, 1, 'the backfill did not publish the newer list'));
    assert.equal(published[0].file, pair.compressed);
  } finally {
    await stopWorker(worker);
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

// The host sends the backfill start after the first complete render. A list before it writes no name to the store.
test('a list before the backfill start writes nothing and records once after it', async () => {
  const directory = tempDir('worker-held-names-');
  const stores = { facts: path.join(directory, 'facts'), openings: path.join(directory, 'openings') };
  const absent = path.join(directory, 'compressed', 'rollout-absent.jsonl.zst');
  const writes: number[] = [];
  // The worker reports each call of `setImmediate` that schedules a record of names, and the end of each record.
  const define = 'async function recordCompressedNames(';
  const schedule = /setImmediate\(\(\) => \{\s*void recordCompressedNames\(/g;
  assert.equal(source.split(define).length - 1, 1, 'The record of names did not match');
  assert.equal(source.match(schedule)?.length, 1, 'The schedule of the record of names did not match');
  const post = (message: string) =>
    `require('node:worker_threads').parentPort.postMessage({ repeatedCoverage: '${message}' })`;
  const reporting = source
    .replace(
      define,
      `async function recordCompressedNames(...args) { try { return await recordNamesOnce(...args); } finally { ${post('record-ended')}; } }
async function recordNamesOnce(`,
    )
    .replace(schedule, (site) =>
      site.replace('setImmediate(', `((...args) => (${post('record-scheduled')}, setImmediate(...args)))(`),
    );
  const records = { scheduled: 0, ended: 0 };
  const worker = new ProgressiveWorker(
    reporting,
    undefined,
    (message) => {
      if (message === 'record-scheduled') records.scheduled++;
      if (message === 'record-ended') records.ended++;
    },
    undefined,
    undefined,
    undefined,
    (bytes) => writes.push(bytes),
  );
  const signal = new AbortController().signal;
  const pass = () =>
    ({
      kind: 'claude-children',
      parents: [],
      repositoryRoots: [directory],
      compressed: [absent],
      compressedStores: stores,
    }) as never;
  const backfill = { workspace: directory, roots: [directory], launch: 'one' };
  try {
    const before: any = await worker.run(pass(), 1, signal);
    assert.equal(before?.value.compressedNames, 'held');
    const early: any = await worker.run({ kind: 'compressed-load', stores }, 2, signal);
    assert.equal(early?.value.heldNamesRecorded, undefined, 'a load without the backfill start recorded the list');
    const read: any = await worker.run(pass(), 3, signal);
    assert.equal(read?.value.compressedNames, 'held', 'a list after the first store read did not wait');
    await worker.run({ kind: 'compressed-load', stores }, 4, signal);
    assert.deepEqual(writes, [], 'a list before the backfill start wrote to the store');
    const started: any = await worker.run({ kind: 'compressed-load', stores, backfill }, 5, signal);
    assert.equal(started?.value.heldNamesRecorded, 1, 'the backfill start did not record the held list');
    await vi.waitFor(() => assert.ok(writes.length > 0, 'the held list reached no store write'));
    const again: any = await worker.run({ kind: 'compressed-load', stores, backfill }, 6, signal);
    assert.equal(again?.value.heldNamesRecorded, undefined, 'the held list was recorded twice');
    // Each scheduled record ends before the worker stops, so a late duplicate append is on disk before the count.
    await vi.waitFor(() => assert.equal(records.ended, records.scheduled, 'a record of names did not end'));
    assert.deepEqual(records, { scheduled: 1, ended: 1 }, 'the worker did not record the names exactly once');
    await stopWorker(worker);
    const needle = JSON.stringify(absent);
    const lines = fs
      .readdirSync(stores.facts, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .flatMap((entry) => fs.readFileSync(path.join(stores.facts, entry.name), 'utf8').split('\n'))
      .filter((line) => line.includes(needle));
    assert.equal(lines.length, 1, `the store holds ${lines.length} lines for the name`);
    const names = (await new CompressedStoreFollower(stores.facts).poll()).filter((item) => item.entry.file === absent);
    assert.ok(names[0].entry.nameOnly, 'the store holds facts for an absent name');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A cancelled request posts no reply, so the host still holds its list as unsent.
test('a cancelled discovery request records no compressed list', async () => {
  const directory = tempDir('worker-cancelled-list-');
  const stores = { facts: path.join(directory, 'facts'), openings: path.join(directory, 'openings') };
  const start = 'await execute(request, controller.signal, (';
  assert.equal(source.split(start).length - 1, 1, 'The request start did not match');
  // The request finishes its work first, so the cancel arrives when the reply exists and the list is not yet recorded.
  const held = source.replace(
    start,
    `await ((run) => async (...args) => { const value = await run(...args); if (request.kind !== 'claude-children') return value; require('node:worker_threads').parentPort.postMessage({ repeatedCoverage: 'list-request-started' }); await new Promise((resolve) => controller.signal.addEventListener('abort', resolve, { once: true })); return value; })(execute)(request, controller.signal, (`,
  );
  const cancel = new AbortController();
  const worker = new ProgressiveWorker(held, undefined, (message) => {
    if (message === 'list-request-started') cancel.abort();
  });
  try {
    const cancelled = await worker.run(
      {
        kind: 'claude-children',
        parents: [],
        repositoryRoots: [directory],
        compressed: ['cancelled.jsonl.zst'],
        compressedStores: stores,
      } as never,
      1,
      cancel.signal,
    );
    assert.equal(cancelled, null, 'a cancelled request posted a reply');
    const loaded: any = await worker.run({ kind: 'compressed-load', stores }, 2, new AbortController().signal);
    assert.equal(loaded?.value.heldNamesRecorded, undefined, 'the cancelled request recorded its list');
  } finally {
    await stopWorker(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.skipIf(!zstdCompress)('a load poll does not post the entries this worker published', async () => {
  const pair = compressedRolloutPair();
  const stores = { facts: path.join(pair.directory, 'facts'), openings: path.join(pair.directory, 'openings') };
  const published: CompressedFactDisplay[] = [];
  const worker = new ProgressiveWorker(
    source,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (batch) => published.push(...batch.entries),
  );
  const signal = new AbortController().signal;
  const backfill = { workspace: pair.directory, roots: [pair.directory], launch: 'one' };
  try {
    await worker.run({ kind: 'compressed-load', stores, backfill }, 1, signal);
    await worker.run(
      {
        kind: 'claude-children',
        parents: [],
        repositoryRoots: [pair.directory],
        compressed: [pair.compressed],
        compressedStores: stores,
      } as never,
      2,
      signal,
    );
    await vi.waitFor(() => assert.equal(published.length, 1, 'the backfill did not post the entry'));
    fs.writeFileSync(
      path.join(stores.facts, 'segment-1-other-0'),
      `${JSON.stringify({ file: 'other.zst', pairKey: 'other.zst', ...compressedEntryVersions(), decodedLength: 3 })}\n`,
    );
    const result: any = await worker.run({ kind: 'compressed-load', stores, backfill }, 3, signal);
    assert.deepEqual(
      result.value.entries.map((entry: CompressedFactEntry) => entry.file),
      ['other.zst'],
      "the poll re-posted this worker's own entry",
    );
  } finally {
    await stopWorker(worker);
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

test.skipIf(!zstdCompress)('a load reply carries an entry whose batch has not reached the host', async () => {
  const pair = compressedRolloutPair();
  const store = storeBackedFacts(path.join(pair.directory, 'facts'));
  let openingWrites = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const harness = backfillHarness({
    facts: store.holder,
    exists: () => false,
    openings: {
      directory: tempDir('backfill-store-'),
      append: async (entries: CompressedFactEntry[]) => {
        // The first write is the first-record read. The second is the opening of the publication.
        if (openingWrites++) await gate;
        return entries.map(() => true);
      },
      durable: async () => true,
    } as never,
  });
  const { backfill, batches, advance } = harness;
  const uncovered = (items: CompressedPollItem[]) => items.filter((item) => !backfill.published(item.entry));
  const follower = new CompressedStoreFollower(store.holder.directory);
  try {
    backfill.setNames([pair.compressed]);
    await vi.waitFor(() =>
      assert.ok(readCompressedStore(store.holder.directory).entries.has(pair.compressed), 'no entry reached the store'),
    );
    const polled = await follower.poll();
    assert.equal(polled.length, 1);
    await vi.waitFor(() =>
      assert.equal(
        (backfill as unknown as { results: Map<string, unknown> }).results.size,
        1,
        'the entry was not held',
      ),
    );
    assert.deepEqual(uncovered(polled), polled, 'the offsets covered an entry that its opening write still held');
    release();
    await vi.waitFor(() => assert.equal(harness.scheduled.length, 1, 'the batch was not armed'));
    assert.deepEqual(uncovered(polled), polled, 'the offsets covered an entry that no batch carried');
    advance(0);
    assert.equal(batches.length, 1, 'the batch did not post');
    assert.deepEqual(uncovered(polled), [], 'a posted entry stayed in the load reply');
  } finally {
    backfill.dispose();
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

// A load polls the store, which holds revision A of `fenced.jsonl.zst` among facts of 3 MiB as posted. The backfill
// posts its decode B of that path during the first wait between load posts. `order` places A in the store, `stat` is
// the current stat of the rollout and `revision` holds the stat fields of A. B has the stat of `unitStat`.
async function fenceScenario(order: 'progress' | 'reply', stat: { size: number; mtimeMs: number }, revision: object) {
  const file = 'fenced.jsonl.zst';
  const store = storeBackedFacts(tempDir('fence-store-'));
  const statOf = () => ({ ...unitStat, ...stat, isFile: true });
  const harness = backfillHarness({
    facts: store.holder,
    exists: () => false,
    statOf,
    stream: async () => unitDecoded('revision-b'),
  });
  const { backfill, batches } = harness;
  seedBody(harness, file);
  const large = (name: string) => ({
    file: `${name}.jsonl.zst`,
    pairKey: name,
    ...compressedEntryVersions(),
    threadId: 'é'.repeat(1.5 * 1024 * 1024),
  });
  const a = {
    file,
    pairKey: file,
    ...compressedEntryVersions(),
    hash: 'revision-a',
    opening: compressedOpening,
    ...revision,
  };
  // The posted groups are [first], [second, A], [third] or [first], [second, A] with the last group in the reply.
  store.line(
    order === 'progress' ? [large('first'), large('second'), a, large('third')] : [large('first'), large('second'), a],
  );
  const follower = new CompressedStoreFollower(store.holder.directory, statOf, async () => {});
  const since = backfill.flushes;
  const published = (items: CompressedPollItem[]) => items.filter(({ entry }) => !backfill.published(entry));
  const polled = published(await follower.poll());
  const posts: string[][] = [];
  let waits = 0;
  const reply = await postCompressedBatches(
    polled,
    new AbortController().signal,
    (batch) => posts.push(batch.entries.map((entry) => entry.file)),
    async () => {
      if (waits++) return;
      backfill.setNames([file]);
      await vi.waitFor(() => {
        harness.advance(0);
        assert.equal(batches.length, 1, 'the backfill did not post its revision');
      });
    },
    (item) => !backfill.replaced(item, since),
  );
  assert.deepEqual(
    batches[0].entries.map((entry) => [entry.file, entry.hash]),
    [[file, 'revision-b']],
  );
  // The follow after the load reads the line of B and leaves out what the backfill posted.
  const followed = published(await follower.poll()).map(({ entry }) => entry.file);
  backfill.dispose();
  return { file, posts: [...posts, reply.entries.map((entry) => entry.file)], followed };
}

test('a load post leaves out a polled revision that a newer backfill post replaced', async () => {
  // A has an older stat, so B, which has the current stat, ranks first.
  const { file, posts, followed } = await fenceScenario('progress', unitStat, { size: 5, mtimeMs: 1 });
  assert.deepEqual(
    posts,
    [['first.jsonl.zst'], ['second.jsonl.zst'], ['third.jsonl.zst']],
    'a load post replaced the newer backfill row',
  );
  assert.equal(followed.includes(file), false, 'the follow posted the path again');
});

test('a load post keeps a polled revision that ranks above the backfill post', async () => {
  // Neither revision has the current stat, and A has the greater modification time.
  const { file, posts } = await fenceScenario('progress', { size: 99, mtimeMs: 99 }, { size: 10, mtimeMs: 3 });
  assert.deepEqual(
    posts,
    [['first.jsonl.zst'], ['second.jsonl.zst', file], ['third.jsonl.zst']],
    'the load left out a revision that outranks the backfill post',
  );
});

test('a load reply leaves out a polled revision that a newer backfill post replaced', async () => {
  const { file, posts, followed } = await fenceScenario('reply', unitStat, { size: 5, mtimeMs: 1 });
  assert.deepEqual(
    posts,
    [['first.jsonl.zst'], ['second.jsonl.zst']],
    'the load reply replaced the newer backfill row',
  );
  assert.equal(followed.includes(file), false, 'the follow posted the path again');
});

test('a load keeps a polled revision that the store ranks first by its place when the backfill posts a tie after the poll', async () => {
  // The backfill writes revision B and holds it for its batch. Another writer of the window, such as an adoption, then
  // stores revision A of the same path with the same rank fields. The store ranks A first, because its line is later.
  const file = 'fenced.jsonl.zst';
  const statOf = () => ({ ...unitStat, isFile: true });
  const holder = new CompressedStoreHolder(tempDir('fence-tie-store-'), {
    yieldStep: async () => {},
    statOf: () => null,
  });
  const harness = backfillHarness({
    facts: holder,
    exists: () => false,
    statOf,
    stream: async () => unitDecoded('revision-b'),
  });
  const { backfill, batches } = harness;
  const outbox = (backfill as unknown as { outbox: Map<string, CompressedPollItem> }).outbox;
  seedBody(harness, file);
  try {
    backfill.setNames([file]);
    await vi.waitFor(() => assert.ok(outbox.has(file), 'the backfill did not hold B for its batch'));
    const b = readCompressedStore(holder.directory).entries.get(file)!;
    assert.equal(b.hash, 'revision-b');
    const [readB] = await new CompressedStoreFollower(holder.directory, statOf, async () => {}).poll();
    assert.deepEqual(outbox.get(file)?.position, readB.position, 'the writer reported another place for B');
    assert.deepEqual(await holder.append([{ ...b, hash: 'revision-a' }]), [true]);
    const since = backfill.flushes;
    const follower = new CompressedStoreFollower(holder.directory, statOf, async () => {});
    const polled = (await follower.poll()).filter(({ entry }) => !backfill.published(entry));
    assert.deepEqual(
      polled.map(({ entry }) => entry.hash),
      ['revision-a'],
      'the store did not rank A first',
    );
    harness.advance(0);
    assert.deepEqual(
      batches.map((batch) => batch.entries.map((entry) => entry.hash)),
      [['revision-b']],
      'the backfill did not post B after the poll',
    );
    const posts: (string | undefined)[][] = [];
    const reply = await postCompressedBatches(
      polled,
      new AbortController().signal,
      (batch) => posts.push(batch.entries.map((entry) => entry.hash)),
      async () => {},
      (item) => !backfill.replaced(item, since),
    );
    assert.deepEqual(
      [...posts, reply.entries.map((entry) => entry.hash)],
      [['revision-a']],
      'the load left out the revision that the store ranks first',
    );
  } finally {
    backfill.dispose();
    holder.dispose();
  }
});

test('a load keeps a polled revision whose later copy outranks a tied backfill post that the poll read after the copy', async () => {
  // The store holds revision A at seq 0, B at seq 2 and a copy of A at seq 10, all with the same rank fields. The
  // follower reads the files in the order 0, 10, 2, so it ranks the copy of A first and reads B last.
  const file = 'fenced.jsonl.zst';
  const statOf = () => ({ ...unitStat, isFile: true });
  const store = storeBackedFacts(tempDir('fence-copy-store-'));
  const harness = backfillHarness({
    facts: store.holder,
    exists: () => false,
    statOf,
    stream: async () => unitDecoded('revision-b'),
  });
  const { backfill, batches } = harness;
  const outbox = (backfill as unknown as { outbox: Map<string, CompressedPollItem> }).outbox;
  seedBody(harness, file);
  const directory = store.holder.directory;
  const listed = mutableFs.readdirSync;
  vi.spyOn(mutableFs, 'readdirSync').mockImplementation(((target: fs.PathLike, ...rest: never[]) => {
    const names = (listed as (...args: unknown[]) => unknown)(target, ...rest);
    return target === directory && Array.isArray(names) ? [...(names as string[])].sort() : names;
  }) as typeof mutableFs.readdirSync);
  syncBuiltinESMExports();
  try {
    // Two empty writes take seq 0 and 1, so the backfill stores B at seq 2.
    store.line([]);
    store.line([]);
    backfill.setNames([file]);
    await vi.waitFor(() => assert.ok(outbox.has(file), 'the backfill did not hold B for its batch'));
    assert.equal(outbox.get(file)?.position?.seq, 2, 'the backfill did not store B at seq 2');
    const b = readCompressedStore(directory).entries.get(file)!;
    const a = `${JSON.stringify({ ...b, hash: 'revision-a' })}\n`;
    fs.writeFileSync(path.join(directory, 'segment-1-holder-0'), a);
    fs.writeFileSync(path.join(directory, 'segment-1-holder-10'), a);
    assert.deepEqual(
      fs.readdirSync(directory).filter((name) => /-(0|2|10)$/.test(name)),
      ['segment-1-holder-0', 'segment-1-holder-10', 'segment-1-holder-2'],
      'the follower does not read seq 0, 10 and 2 in that order',
    );
    const since = backfill.flushes;
    const follower = new CompressedStoreFollower(directory, statOf, async () => {});
    const polled = (await follower.poll()).filter(({ entry }) => !backfill.published(entry));
    assert.deepEqual(
      polled.map(({ entry }) => entry.hash),
      ['revision-a'],
      'the store did not rank the copy of A first',
    );
    harness.advance(0);
    assert.deepEqual(
      batches.map((batch) => batch.entries.map((entry) => entry.hash)),
      [['revision-b']],
      'the backfill did not post B after the poll',
    );
    const posts: (string | undefined)[][] = [];
    const reply = await postCompressedBatches(
      polled,
      new AbortController().signal,
      (batch) => posts.push(batch.entries.map((entry) => entry.hash)),
      async () => {},
      (item) => !backfill.replaced(item, since),
    );
    assert.deepEqual(
      [...posts, reply.entries.map((entry) => entry.hash)],
      [['revision-a']],
      'the load left out A, whose copy the store ranks above B',
    );
  } finally {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    backfill.dispose();
  }
});

test.skipIf(!zstdCompress)('the backfill holds no title or spend for an entry it published', async () => {
  const pair = compressedRolloutPair();
  const harness = backfillHarness({ exists: () => false });
  const { backfill, facts } = harness;
  const results = (backfill as unknown as { results: Map<string, Record<string, unknown>> }).results;
  try {
    backfill.setNames([pair.compressed]);
    await vi.waitFor(() => assert.ok(results.get(pair.compressed), 'the published entry was not held'));
    assert.ok(facts[0].title && facts[0].spend, 'the store entry lost its title or spend');
    const held = results.get(pair.compressed)!;
    assert.equal('title' in held, false, 'the worker kept the title of a published entry');
    assert.equal('spend' in held, false, 'the worker kept the spend record of a published entry');
    assert.ok(held.opening, 'the plan lost the opening of a published entry');
  } finally {
    backfill.dispose();
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

test.skipIf(!zstdCompress)('a failed store read publishes no marked derivation', async () => {
  const pair = compressedRolloutPair((turn) =>
    turn === 1
      ? [
          {
            timestamp: timestamp(70),
            type: 'event_msg',
            payload: { type: 'token_count', pad: 'z'.repeat(9000), info: null },
          },
        ]
      : [],
  );
  const harness = backfillHarness({
    exists: () => false,
    limits: { reduceAbove: 1024, recordBytes: 4096 },
    readStore: async (_directory, _statOf, _yieldStep, onUnreadable) => {
      onUnreadable?.('segment-retired');
      return { entries: new Map(), names: [] };
    },
  });
  const { backfill, facts, scheduled, known } = harness;
  known.set(pair.compressed, {
    file: pair.compressed,
    pairKey: pair.compressed,
    ...compressedEntryVersions(),
    size: 1,
    mtimeMs: 1,
    decodedLength: 9,
    opening: compressedOpening,
  });
  try {
    backfill.setNames([pair.compressed]);
    await vi.waitFor(() => assert.equal((backfill as unknown as { running: boolean }).running, false));
    assert.deepEqual(facts, [], 'a failed store read let a marked derivation lower the stored total');
    assert.equal(scheduled.length, 1, 'the file waited for no later plan');
    assert.equal(scheduled[0].at - harness.now(), 600_000);
  } finally {
    backfill.dispose();
    fs.rmSync(pair.directory, { recursive: true, force: true });
  }
});

const unitStat = { size: 10, mtimeMs: 2, dev: 1, ino: 1 };
const unitDecoded = (hash = 'h') =>
  ({ kind: 'decoded', hash, stat: unitStat as never, frames: 1, complete: true }) as const;

function seedBody(harness: ReturnType<typeof backfillHarness>, file: string): void {
  harness.known.set(file, {
    file,
    pairKey: file,
    ...compressedEntryVersions(),
    opening: compressedOpening,
  });
}

test('the slice ends after 4 MiB of output', async () => {
  const yields: number[] = [];
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    yieldStep: async () => {
      yields.push(harness.now());
    },
    stream: async (_file, consume) => {
      const chunk = Buffer.alloc(1024 * 1024, 0x20);
      for (let index = 0; index < 9; index++) await consume(chunk);
      return unitDecoded();
    },
  });
  try {
    seedBody(harness, 'a.jsonl.zst');
    harness.backfill.setNames(['a.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.facts.length, 1));
    assert.equal(yields.length, 2, 'nine chunks of 1 MiB did not end two slices');
  } finally {
    harness.backfill.dispose();
  }
});

test('a name that a list drops during its decode stops the decode and publishes nothing', async () => {
  let cancelled: boolean | undefined;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async (file, consume, limits) => {
      await consume(Buffer.alloc(100));
      if (file === 'dropped.jsonl.zst') {
        harness.backfill.setNames(['kept.jsonl.zst']);
        cancelled = limits?.signal?.aborted;
      }
      return unitDecoded();
    },
  });
  try {
    seedBody(harness, 'dropped.jsonl.zst');
    seedBody(harness, 'kept.jsonl.zst');
    harness.backfill.setNames(['dropped.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.facts.length, 1));
    assert.deepEqual(
      harness.facts.map((entry) => entry.file),
      ['kept.jsonl.zst'],
      'the dropped name published its decode',
    );
    assert.equal(cancelled, true, 'the dropped name kept its decode running');
  } finally {
    harness.backfill.dispose();
  }
});

test('the slice ends after 50 ms', async () => {
  const yields: number[] = [];
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    yieldStep: async () => {
      yields.push(harness.now());
    },
    stream: async (_file, consume) => {
      await consume(Buffer.alloc(100));
      harness.advance(50);
      await consume(Buffer.alloc(100));
      await consume(Buffer.alloc(100));
      return unitDecoded();
    },
  });
  try {
    seedBody(harness, 'b.jsonl.zst');
    harness.backfill.setNames(['b.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.facts.length, 1));
    assert.equal(yields.length, 1, 'a 50 ms slice did not end at its deadline');
  } finally {
    harness.backfill.dispose();
  }
});

test('the worker posts at most one batch per second, of 4 MiB or one larger record', async () => {
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async () => {
      decodes++;
      return unitDecoded(`h${decodes}`);
    },
  });
  try {
    for (const name of ['a', 'b', 'c']) seedBody(harness, `${name}.jsonl.zst`);
    harness.backfill.setNames(['a.jsonl.zst', 'b.jsonl.zst', 'c.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.facts.length, 3));
    await vi.waitFor(() => {
      harness.advance(0);
      assert.equal(harness.batches.length, 1, 'the first batch did not go out at once');
    });
    assert.equal(harness.batches[0].entries.length, 3);
    // An entry inside the next second waits for that second.
    harness.known.delete('a.jsonl.zst');
    seedBody(harness, 'd.jsonl.zst');
    harness.backfill.setNames(['d.jsonl.zst', 'b.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.facts.length, 4));
    harness.advance(999);
    assert.equal(harness.batches.length, 1, 'a second batch went out inside the same second');
    harness.advance(1);
    await vi.waitFor(() => assert.equal(harness.batches.length, 2, 'the second batch did not go out after a second'));
    assert.ok(harness.batches[1].at - harness.batches[0].at >= 1_000, 'two batches came within a second');
  } finally {
    harness.backfill.dispose();
  }
});

test('a record above the batch size goes alone, and a list replaces the set', async () => {
  // The writer stores the big record with a reducer state of 5 MiB. Both records fit one batch only as posted, and the
  // backfill sizes its batches by the stored lines.
  const MiB = 1024 * 1024;
  const state = { recentRequestEvents: ['z'.repeat(5 * MiB)] };
  const holder = {
    directory: tempDir('backfill-store-'),
    append: async (
      entries: CompressedFactEntry[],
      _revisionHolds?: () => boolean,
      report?: (stored: CompressedStoredLine) => void,
    ) => {
      for (const entry of entries) {
        const stored: CompressedFactEntry =
          entry.file === 'big.jsonl.zst'
            ? { ...entry, spend: { file: 'big.jsonl', buckets: [], lifetimeBuckets: [], parserState: state } as never }
            : entry;
        report?.({ entry: stored, bytes: Buffer.byteLength(`${JSON.stringify(stored)}\n`) });
      }
      return entries.map(() => true);
    },
    durable: async () => true,
  } as unknown as CompressedStoreHolder;
  const harness = backfillHarness({
    facts: holder,
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async () => unitDecoded(),
  });
  const outbox = (harness.backfill as unknown as { outbox: Map<string, CompressedPollItem> }).outbox;
  try {
    seedBody(harness, 'big.jsonl.zst');
    seedBody(harness, 'small.jsonl.zst');
    harness.backfill.setNames(['big.jsonl.zst', 'small.jsonl.zst']);
    await vi.waitFor(() => assert.equal(outbox.size, 2, 'the backfill did not hold both records'));
    const items = [...outbox.values()];
    assert.ok(items.reduce((sum, item) => sum + item.fullBytes, 0) > 4 * MiB, 'the stored lines fit one batch');
    assert.ok(items.reduce((sum, item) => sum + item.postedBytes, 0) < 4 * MiB, 'the posted forms need two batches');
    harness.advance(0);
    harness.advance(1_000);
    assert.deepEqual(
      harness.batches.map((batch) => batch.entries.length),
      [1, 1],
      'a record above 4 MiB as stored did not form its own batch',
    );
    assert.deepEqual(harness.batches.flatMap((batch) => batch.entries.map((entry) => entry.file)).sort(), [
      'big.jsonl.zst',
      'small.jsonl.zst',
    ]);
  } finally {
    harness.backfill.dispose();
  }
});

test('the backfill orders its queue, skips a twin, and treats each list as the complete set', async () => {
  const stat = (mtimeMs: number) => ({ size: 10, mtimeMs, dev: 1, ino: 1, isFile: true });
  const stats: Record<string, ReturnType<typeof stat>> = {
    'new-event.jsonl.zst': stat(1),
    'failed.jsonl.zst': stat(2),
    'adopted.jsonl.zst': stat(3),
    'unplaced.jsonl.zst': stat(4),
    'old-body.jsonl.zst': stat(5),
    'new-body.jsonl.zst': stat(6),
    'twin.jsonl.zst': stat(7),
    'gone.jsonl.zst': stat(8),
  };
  const order: string[] = [];
  const firsts: string[] = [];
  const versions = compressedEntryVersions();
  const list = [
    'old-body.jsonl.zst',
    'unplaced.jsonl.zst',
    'new-body.jsonl.zst',
    'adopted.jsonl.zst',
    'failed.jsonl.zst',
    'twin.jsonl.zst',
  ];
  const harness = backfillHarness({
    exists: (file) => file === 'twin.jsonl',
    statOf: (file) => stats[file] ?? null,
    readFirst: async (file) => {
      firsts.push(file);
      return JSON.stringify({
        type: 'session_meta',
        timestamp: timestamp(0),
        payload: { id: COMPRESSED_THREAD, cwd: '/repo' },
      });
    },
    stream: async (file) => {
      order.push(file);
      return { kind: 'decoded', hash: file, stat: stats[file], frames: 1, complete: true };
    },
  });
  try {
    const seed = (file: string, fields: Partial<CompressedEntrySeed>) =>
      harness.known.set(file, {
        file,
        pairKey: file,
        ...versions,
        size: 10,
        mtimeMs: stats[file].mtimeMs,
        ...fields,
      });
    seed('failed.jsonl.zst', { adoptionFailed: true, opening: compressedOpening });
    seed('adopted.jsonl.zst', { adopted: true, opening: compressedOpening });
    seed('old-body.jsonl.zst', { opening: compressedOpening });
    seed('new-body.jsonl.zst', { opening: compressedOpening });
    seed('gone.jsonl.zst', { opening: compressedOpening });
    harness.backfill.setNames([...list, 'gone.jsonl.zst']);
    // A later list adds a name and drops another. The added name goes first and the dropped one never decodes.
    harness.backfill.setNames(['new-event.jsonl.zst', ...list]);
    await vi.waitFor(() => assert.equal(order.length, 6, order.join()));
    assert.deepEqual(
      firsts,
      ['new-event.jsonl.zst', 'unplaced.jsonl.zst'],
      'a name with a known opening read its first record',
    );
    assert.deepEqual(order, [
      'new-event.jsonl.zst',
      'failed.jsonl.zst',
      'adopted.jsonl.zst',
      'new-body.jsonl.zst',
      'old-body.jsonl.zst',
      'unplaced.jsonl.zst',
    ]);
    assert.equal(order.includes('twin.jsonl.zst'), false, 'a rollout with a plain twin was decoded');
    assert.equal(order.includes('gone.jsonl.zst'), false, 'a name the list dropped was decoded');
  } finally {
    harness.backfill.dispose();
  }
});

test('a current entry with no machine opening writes its opening again without a decode', async () => {
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async () => {
      decodes++;
      return { kind: 'failed' };
    },
  });
  try {
    harness.known.set('a.jsonl.zst', {
      file: 'a.jsonl.zst',
      pairKey: 'a',
      ...compressedEntryVersions(),
      size: 10,
      mtimeMs: 2,
      decodedLength: 100,
      opening: compressedOpening,
    });
    harness.backfill.setNames(['a.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.openings.length, 1, 'the lost opening was not written again'));
    assert.equal(harness.openings[0].opening?.sessionId, COMPRESSED_THREAD);
    assert.equal(decodes, 0, 'a current entry decoded its rollout again');
  } finally {
    harness.backfill.dispose();
  }
});

test('a name that a later list adds and its folder excludes takes one first record read and no body decode', async () => {
  const firsts: string[] = [];
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    inFolders: () => () => false,
    readFirst: async (file) => {
      firsts.push(file);
      return unitOpeningLine;
    },
    stream: async () => {
      decodes++;
      return unitDecoded();
    },
  });
  try {
    harness.backfill.setNames(['first.jsonl.zst']);
    await vi.waitFor(() => assert.deepEqual(firsts, ['first.jsonl.zst']));
    await vi.waitFor(() => assert.equal(backfillIdle(harness.backfill), true));
    harness.backfill.setNames(['first.jsonl.zst', 'later.jsonl.zst']);
    await vi.waitFor(() => assert.equal(backfillIdle(harness.backfill), true));
    assert.deepEqual(firsts, ['first.jsonl.zst', 'later.jsonl.zst'], 'the added name read no opening');
    assert.equal(decodes, 0, 'a name out of scope decoded its body');
    assert.deepEqual(harness.facts, [], 'a name out of scope saved facts');
  } finally {
    harness.backfill.dispose();
  }
});

test('a list between an added name and its body keeps the body before the unplaced openings', async () => {
  const order: string[] = [];
  const list = ['first.jsonl.zst', 'second.jsonl.zst', 'third.jsonl.zst'];
  const added = 'added.jsonl.zst';
  let release = () => {};
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    readFirst: async (file) => {
      order.push(`opening ${file}`);
      if (file === list[0]) await new Promise<void>((resolve) => (release = resolve));
      // The next list arrives during the added name's opening, before its body job starts.
      if (file === added) harness.backfill.setNames([added, ...list]);
      return unitOpeningLine;
    },
    stream: async (file) => {
      order.push(`body ${file}`);
      return unitDecoded();
    },
  });
  try {
    harness.backfill.setNames(list);
    await vi.waitFor(() => assert.deepEqual(order, [`opening ${list[0]}`]));
    harness.backfill.setNames([added, ...list]);
    release();
    await vi.waitFor(() => assert.equal(harness.facts.length, 4, order.join()));
    assert.ok(
      order.indexOf(`body ${added}`) < order.indexOf(`opening ${list[1]}`),
      `the added body lost its place: ${order.join()}`,
    );
  } finally {
    harness.backfill.dispose();
  }
});

test('a name that a list drops before its body starts keeps no place at the front', async () => {
  const order: string[] = [];
  const added = 'added.jsonl.zst';
  let release = () => {};
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    readFirst: async (file) => {
      order.push(`opening ${file}`);
      if (file === added) await new Promise<void>((resolve) => (release = resolve));
      return unitOpeningLine;
    },
    stream: async (file) => {
      order.push(`body ${file}`);
      return unitDecoded();
    },
  });
  try {
    harness.backfill.setNames(['first.jsonl.zst']);
    await vi.waitFor(() => assert.equal(backfillIdle(harness.backfill), true));
    harness.backfill.setNames(['first.jsonl.zst', added]);
    await vi.waitFor(() => assert.ok(order.includes(`opening ${added}`), order.join()));
    // After an empty list, the next list adds no name to the front.
    harness.backfill.setNames([]);
    release();
    await vi.waitFor(() => assert.equal(backfillIdle(harness.backfill), true));
    assert.ok(!order.includes(`body ${added}`), `the dropped name decoded: ${order.join()}`);
    order.length = 0;
    harness.backfill.setNames(['other.jsonl.zst', added]);
    await vi.waitFor(() => assert.equal(harness.facts.length, 3, order.join()));
    assert.equal(order[0], 'opening other.jsonl.zst', `the dropped name kept its place: ${order.join()}`);
  } finally {
    harness.backfill.dispose();
  }
});

test('an unreadable mark that does not reach the disk decodes nothing until the last retry delay passes', async () => {
  let decodes = 0;
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async () => {
      decodes++;
      return { kind: 'failed' };
    },
    readStore: async (_directory, _statOf, _yieldStep, onUnreadable) => {
      onUnreadable?.('segment-retired');
      return { entries: new Map(), names: [] };
    },
  });
  const { backfill, advance, scheduled } = harness;
  seedBody(harness, 'a.jsonl.zst');
  try {
    backfill.setNames(['a.jsonl.zst']);
    for (const delay of [10_000, 60_000, 600_000]) {
      await vi.waitFor(() => assert.equal(scheduled.length, 1, 'no retry timer'));
      advance(delay);
    }
    await vi.waitFor(() => assert.equal(decodes, 4, 'the last retry did not decode'));
    await vi.waitFor(() => assert.equal(backfillIdle(backfill), true));
    assert.equal(scheduled.length, 1, 'the name has no later attempt');
    advance(1_000);
    backfill.setNames(['a.jsonl.zst']);
    await vi.waitFor(() => assert.equal(backfillIdle(backfill), true));
    assert.equal(decodes, 4, 'a plan inside the delay decoded the name');
    advance(599_000);
    await vi.waitFor(() => assert.equal(decodes, 5, 'the name did not decode after the delay'));
  } finally {
    backfill.dispose();
  }
});

test('a publish appends the opening of a held opening of another generation and not of a current one', async () => {
  const store = storeBackedFacts(path.join(tempDir('backfill-held-opening-'), 'openings'));
  const versions = compressedEntryVersions();
  const held = (file: string, codexMetaVersion: number): CompressedFactEntry => ({
    file,
    pairKey: file,
    ...versions,
    codexMetaVersion,
    size: unitStat.size,
    mtimeMs: unitStat.mtimeMs,
    opening: compressedOpening,
  });
  store.line([
    held('current.jsonl.zst', versions.codexMetaVersion),
    held('stale.jsonl.zst', versions.codexMetaVersion - 1),
  ]);
  const appended: string[] = [];
  const openings = {
    directory: store.holder.directory,
    durable: async () => true,
    append: async (entries: CompressedFactEntry[]) => {
      appended.push(...entries.map((entry) => entry.file));
      return store.holder.append(entries);
    },
  } as unknown as CompressedStoreHolder;
  const harness = backfillHarness({
    openings,
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    stream: async (_file, push) => {
      await push(
        Buffer.from(`${unitOpeningLine}
`),
      );
      return unitDecoded();
    },
  });
  seedBody(harness, 'current.jsonl.zst');
  seedBody(harness, 'stale.jsonl.zst');
  try {
    harness.backfill.setNames(['current.jsonl.zst', 'stale.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.facts.length, 2, 'the names did not publish'));
    await vi.waitFor(() => assert.equal(backfillIdle(harness.backfill), true));
    assert.deepEqual(appended, ['stale.jsonl.zst'], 'only the stale held opening appends a current opening');
    const stored = readCompressedStore(store.holder.directory).entries.get('stale.jsonl.zst');
    assert.equal(stored?.codexMetaVersion, versions.codexMetaVersion, 'the held opening of another generation stayed');
  } finally {
    harness.backfill.dispose();
  }
});

test('each admitted name appends one opening', async () => {
  const harness = backfillHarness({
    exists: () => false,
    statOf: () => ({ ...unitStat, isFile: true }),
    readFirst: async () => unitOpeningLine,
    stream: async (_file, push) => {
      await push(
        Buffer.from(`${unitOpeningLine}
`),
      );
      return unitDecoded();
    },
  });
  seedBody(harness, 'seeded.jsonl.zst');
  try {
    harness.backfill.setNames(['read.jsonl.zst', 'seeded.jsonl.zst']);
    await vi.waitFor(() => assert.equal(harness.facts.length, 2, 'the names did not publish'));
    assert.deepEqual(
      harness.openings.map((entry) => entry.file).sort(),
      ['read.jsonl.zst', 'seeded.jsonl.zst'],
      'an admitted name did not append exactly one opening',
    );
  } finally {
    harness.backfill.dispose();
  }
});

test('relationship second activation above the save cap counts only omitted source bytes', async () => {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const { scanClaudeRelationshipQuantum } = await import('./transcript.ts');
  const { MAX_CLAUDE_CHILD_REFERENCE_FILES } = await import('./derivedcache.ts');
  const root = tempDir('relationship-cap-activation-');
  const cache = path.join(root, 'cache.json');
  const entries: Array<[string, import('./derivedcache').ClaudeChildReferenceCacheEntry]> = [];
  const parents = [];
  const budget = 65536;
  for (let index = 0; index < MAX_CLAUDE_CHILD_REFERENCE_FILES + 2; index++) {
    const file = path.join(root, `${String(index).padStart(5, '0')}.jsonl`);
    const agent = index % 2 === 0 ? ('claude' as const) : ('codex' as const);
    fs.writeFileSync(file, '{"type":"ignored"}\n');
    const scan =
      agent === 'claude'
        ? await scanClaudeRelationshipQuantum({ file, sessionId: String(index) }, undefined, budget)
        : scanCodexDispatchReferences(file, String(index), null, budget);
    assert.equal(scan.complete, true);
    const stat = revisionOf(fs.statSync(file, { bigint: true }));
    parents.push({ file, sessionId: String(index), agent, ...stat });
    entries.push([
      normalizeFsPath(file),
      {
        parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
        source: agent,
        sessionId: String(index),
        childTranscript: false,
        references: [],
        complete: true,
        ...stat,
        ...(agent === 'claude'
          ? { claudeCursor: scan.cursor as import('./transcript').ClaudeRelationshipCursor }
          : { cursor: scan.cursor as import('./codex').CodexDispatchCursor }),
      },
    ]);
  }
  let dropped = { claude: 0, codex: 0 };
  saveDerivedCache(
    cache,
    [],
    entries,
    [],
    undefined,
    undefined,
    [],
    undefined,
    undefined,
    [],
    [],
    undefined,
    (counts) => {
      dropped = counts;
    },
  );
  assert.deepEqual(dropped, { claude: 1, codex: 1 });
  const restored = [...loadDerivedCache(cache).claudeChildReferences];
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const result = await completeDiscovery(
      worker,
      { kind: 'claude-children', parents, repositoryRoots: [root], referenceEntries: restored, discoveryBytes: budget },
      1,
      new AbortController().signal,
    );
    assert.ok(result?.value.kind === 'claude-children');
    const charges = result.value.charges!;
    assert.equal(charges.readBytes - (charges.receiptBytes ?? 0), 38);
    assert.equal(charges.claudeRelationshipNoEntryBytes, 19);
    assert.equal(charges.codexRelationshipNoEntryBytes, 19);
    assert.equal(charges.claudeRelationshipNoEntrySources, 1);
    assert.equal(charges.codexRelationshipNoEntrySources, 1);
    let sum = 0;
    for (const agent of ['claude', 'codex'] as const)
      for (const cause of ['NoEntry', 'Rejected', 'Resumed', 'Growth', 'Validation', 'Boundary'] as const)
        sum += charges[`${agent}Relationship${cause}Bytes`] ?? 0;
    assert.equal(sum, charges.readBytes - (charges.receiptBytes ?? 0));
  } finally {
    worker.stop();
  }
}, 240000);

const RELATIONSHIP_CAUSES = ['NoEntry', 'Rejected', 'Resumed', 'Growth', 'Validation', 'Boundary'] as const;

// Runs discovery requests until a complete reply, checks that the six causes of each reply partition its relationship
// bytes, and returns the bytes of each cause summed over the replies, with the count of replies that read bytes.
async function relationshipCauseTotals(
  worker: ProgressiveWorker,
  request: (pass: number) => import('./progressiveworker').ProgressiveRequest,
  agent: 'claude' | 'codex',
) {
  const totals = Object.fromEntries(RELATIONSHIP_CAUSES.map((cause) => [cause, 0])) as Record<
    (typeof RELATIONSHIP_CAUSES)[number],
    number
  >;
  let reading = 0;
  for (let pass = 0; pass < 50; pass++) {
    const result = await worker.run(request(pass), 100 + pass, new AbortController().signal);
    assert.ok(
      result?.value.kind === 'claude-children' || result?.value.kind === 'claude-children-progress',
      'discovery returned no reply',
    );
    const charges = result.value.charges!;
    let relationship = 0;
    for (const provider of ['claude', 'codex'] as const)
      for (const cause of RELATIONSHIP_CAUSES) relationship += charges[`${provider}Relationship${cause}Bytes`] ?? 0;
    assert.equal(relationship, charges.readBytes - (charges.receiptBytes ?? 0));
    for (const cause of RELATIONSHIP_CAUSES) totals[cause] += charges[`${agent}Relationship${cause}Bytes`] ?? 0;
    if (relationship > 0) reading++;
    if (result.value.kind === 'claude-children' && !result.value.continuation) return { totals, reading };
  }
  throw new Error('discovery never completed');
}

function relationshipFixture(prefix: string, name = 'parent.jsonl') {
  const directory = tempDir(prefix);
  const file = path.join(directory, name);
  const rows = Array.from({ length: 200 }, (_, index) =>
    JSON.stringify({ type: 'ignored', index, payload: 'y'.repeat(1000) }),
  );
  fs.writeFileSync(file, rows.join('\n') + '\n');
  return { directory, file, size: fs.statSync(file).size };
}

test.each([
  ['claude', 'NoEntry'],
  ['codex', 'NoEntry'],
  ['claude', 'Rejected'],
  ['codex', 'Rejected'],
] as const)('a %s source read from byte 0 across requests counts its opening bytes under %s', async (agent, cause) => {
  const { directory, file, size } = relationshipFixture('relationship-origin-');
  const appended = JSON.stringify({ type: 'ignored', payload: 'z'.repeat(1000) }) + '\n';
  const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    // The host names a load rejection until the first reply acknowledges the source. The file grows after that reply.
    const { totals, reading } = await relationshipCauseTotals(
      worker,
      (pass) => {
        if (pass === 1) fs.appendFileSync(file, appended);
        return {
          kind: 'claude-children',
          parents: [{ file, agent, sessionId: 'session', ...revisionOf(fs.statSync(file, { bigint: true })) }],
          repositoryRoots: [directory],
          quantumBytes: 65536,
          discoveryBytes: 65536,
          ...(cause === 'Rejected' && pass === 0 ? { relationshipRejections: [normalizeFsPath(file)] } : {}),
        };
      },
      agent,
    );
    assert.ok(reading >= 2, 'the source finished in one request');
    assert.equal(totals[cause], size);
    assert.equal(totals[cause === 'NoEntry' ? 'Rejected' : 'NoEntry'], 0);
    assert.equal(totals.Resumed + totals.Growth, appended.length);
  } finally {
    worker.stop();
  }
});

test.each(['claude', 'codex'] as const)(
  'a %s source that a same-size rewrite rebuilds counts the rebuild as rejected',
  async (agent) => {
    const { directory, file, size } = relationshipFixture('relationship-rebuild-');
    const request = () => ({
      kind: 'claude-children' as const,
      parents: [{ file, agent, sessionId: 'session', ...revisionOf(fs.statSync(file, { bigint: true })) }],
      repositoryRoots: [directory],
      quantumBytes: 65536,
      discoveryBytes: 65536,
    });
    const worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    try {
      const first = await completeDiscovery(worker, request(), 1, new AbortController().signal);
      assert.ok(first?.value.kind === 'claude-children');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"index":0,', '"index":9,'));
      fs.utimesSync(file, new Date(0), new Date(first.value.referenceEntries[0][1].mtimeMs + 2000));
      const { totals } = await relationshipCauseTotals(worker, request, agent);
      assert.ok(totals.Validation > 0, 'the rewrite was not compared');
      assert.equal(totals.Rejected, size);
      assert.equal(totals.Resumed, 0);
      assert.equal(totals.NoEntry, 0);
      assert.equal(totals.Growth, 0);
    } finally {
      worker.stop();
    }
  },
);

test('a saved pending cursor that resumes beside a source read from byte 0 counts as resumed', async () => {
  const saved = relationshipFixture('relationship-resumed-', 'saved.jsonl');
  const fresh = path.join(saved.directory, 'fresh.jsonl');
  fs.writeFileSync(fresh, fs.readFileSync(saved.file, 'utf8').repeat(2));
  const parent = (file: string) => ({
    file,
    agent: 'claude' as const,
    sessionId: path.basename(file),
    ...revisionOf(fs.statSync(file, { bigint: true })),
  });
  let worker = new ProgressiveWorker('performance.now=()=>0;' + source);
  try {
    const partial = await worker.run(
      {
        kind: 'claude-children',
        parents: [parent(saved.file)],
        repositoryRoots: [saved.directory],
        quantumBytes: 65536,
      },
      1,
      new AbortController().signal,
    );
    assert.ok(partial?.value.kind === 'claude-children-progress');
    const entries = partial.value.referenceEntries;
    const offset = entries[0][1].claudeCursor!.offset;
    assert.ok(offset > 0 && offset < saved.size);
    worker.stop();
    worker = new ProgressiveWorker('performance.now=()=>0;' + source);
    const { totals, reading } = await relationshipCauseTotals(
      worker,
      () => ({
        kind: 'claude-children',
        parents: [parent(fresh), parent(saved.file)],
        repositoryRoots: [saved.directory],
        referenceEntries: entries,
        quantumBytes: 65536,
      }),
      'claude',
    );
    assert.ok(reading >= 2, 'the sources finished in one request');
    assert.equal(totals.NoEntry, fs.statSync(fresh).size);
    assert.equal(totals.Resumed, saved.size - offset);
    assert.equal(totals.Rejected, 0);
    assert.equal(totals.Growth, 0);
  } finally {
    worker.stop();
  }
});

test('the save cap gauge holds the drops of the last save', async () => {
  vi.stubGlobal('PANEL_CSS', '');
  vi.stubGlobal('PANEL_JS', '');
  vi.stubGlobal('PANEL_DEV_SERVER_URL', null);
  const { PanelProvider } = await import('./panelhost.js');
  const { MAX_CLAUDE_CHILD_REFERENCE_FILES } = await import('./derivedcache.ts');
  const root = tempDir('relationship-cap-gauge-');
  const counters = new PanelPerformanceCounters(0, 'relationship-cap-gauge');
  const entries = new Map<string, import('./derivedcache').ClaudeChildReferenceCacheEntry>();
  for (let index = 0; index <= MAX_CLAUDE_CHILD_REFERENCE_FILES; index++)
    entries.set(normalizeFsPath(path.join(root, `${String(index).padStart(5, '0')}.jsonl`)), {
      parserVersion: CLAUDE_CHILD_REFERENCE_PARSER_VERSION,
      source: 'claude',
      sessionId: String(index),
      childTranscript: false,
      references: [],
      complete: true,
      size: 1,
      mtimeMs: 1,
      dev: '1',
      ino: String(index),
    });
  const host = Object.create(PanelProvider.prototype) as Record<string, any>;
  Object.assign(host, {
    derivedCacheFile: path.join(root, 'cache.json'),
    titles: new Map(),
    carriedNames: new Map(),
    claudeChildReferenceEntries: entries,
    commitRepositories: { snapshot: () => [] },
    performanceCounters: counters,
  });
  for (let save = 0; save < 2; save++) assert.equal(host.writeDerivedCache(), true);
  const { gauges } = counters.snapshot();
  assert.equal(gauges['relationshipSaveCapDropped:claude'], 1);
  assert.equal(gauges['relationshipSaveCapDropped:codex'], 0);
});

// Records the file calls, the parses of large text, the stringify of large values and the path comparisons that the host
// thread makes under `root` while `recording` is true. The worker thread has its own modules, so its calls stay out.
function hostFileRecorder(root: string) {
  const calls: string[] = [];
  const state = { recording: false };
  const under = (value: unknown) => typeof value === 'string' && value.startsWith(root);
  for (const name of [
    'existsSync',
    'readFileSync',
    'writeFileSync',
    'renameSync',
    'openSync',
    'readdirSync',
  ] as const) {
    const original = mutableFs[name] as (...args: unknown[]) => unknown;
    vi.spyOn(mutableFs, name).mockImplementation((...args: unknown[]) => {
      if (state.recording && under(args[0])) calls.push(`${name} ${path.basename(String(args[0]))}`);
      return original.apply(mutableFs, args) as never;
    });
  }
  syncBuiltinESMExports();
  const parse = JSON.parse;
  vi.spyOn(JSON, 'parse').mockImplementation((text: string, reviver?: (key: string, value: unknown) => unknown) => {
    if (state.recording && typeof text === 'string' && text.length >= 1024 * 1024) calls.push('JSON.parse');
    return parse(text, reviver);
  });
  const stringify = JSON.stringify;
  vi.spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof JSON.stringify>) => {
    const text = stringify(...args);
    if (state.recording && typeof text === 'string' && text.length >= 1024 * 1024) calls.push('JSON.stringify');
    return text;
  }) as typeof JSON.stringify);
  const compare = String.prototype.localeCompare;
  vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, ...args) {
    if (state.recording && under(this) && under(args[0])) calls.push('localeCompare');
    return compare.apply(this, args);
  });
  const restore = () => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  };
  return { calls, state, restore };
}

// A shared opening file of `count` rows of rollouts that no longer exist, and a window whose walk holds `walked` rollouts.
function sharedOpeningsFixture(count: number, walked: number) {
  const root = tempDir('codex-openings-worker-');
  const sessions = path.join(root, 'sessions');
  fs.mkdirSync(sessions);
  const shared = path.join(root, 'cache', 'codex-openings.json');
  fs.mkdirSync(path.dirname(shared));
  const rollouts = Array.from({ length: walked }, (_, index) => {
    const file = path.join(sessions, `rollout-${index}.jsonl`);
    fs.writeFileSync(
      file,
      JSON.stringify({ type: 'session_meta', payload: { id: `walked-${index}`, cwd: root } }) + '\n',
    );
    return file;
  });
  const meta = readCodexSessionMeta(rollouts[0])!;
  const rows = new Map(rollouts.map((file) => [file, readCodexSessionMeta(file)!]));
  fs.writeFileSync(
    shared,
    JSON.stringify({
      codexMetaVersion: CODEX_META_VERSION,
      codexMetas: Array.from({ length: count }, (_, index) => ({
        file: path.join(sessions, 'gone', `rollout-${index}.jsonl`),
        meta,
      })),
    }),
  );
  return { root, shared, rollouts, rows: { revision: 1, snapshot: () => [...rows] } };
}

test('a save of a shared opening file of 20,000 rows reads, checks, merges and writes nothing on the host thread', async () => {
  const fixture = sharedOpeningsFixture(20_000, 10);
  const sharedBytes = fs.statSync(fixture.shared).size;
  const worker = new ProgressiveWorker(source);
  const recorder = hostFileRecorder(fixture.root);
  const writer = new CodexOpeningsWriter(fixture.shared, fixture.rows, true, undefined, {
    save: (request) => worker.saveCodexOpenings(request),
  });
  try {
    writer.setWalk(fixture.rollouts);
    recorder.state.recording = true;
    writer.write();
    // The wait returns a value and throws nothing, so no error stack reads a source map while the recorder runs.
    await vi.waitUntil(() => fs.statSync(fixture.shared).size < sharedBytes, { timeout: 20_000, interval: 10 });
    await writer.settled();
    recorder.state.recording = false;
    assert.deepEqual(recorder.calls, [], 'the host thread did part of the save');
    assert.deepEqual([...(loadCodexOpenings(fixture.shared)?.keys() ?? [])], fixture.rollouts);
  } finally {
    recorder.restore();
    writer.dispose();
    await stopWorker(worker);
  }
});

test('a save that finds the lock taken retries in the worker and saves once the lock is free', async () => {
  const fixture = sharedOpeningsFixture(100, 2);
  const lock = `${fixture.shared}.lock`;
  fs.writeFileSync(lock, 'another window');
  const worker = new ProgressiveWorker(source);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const recorder = hostFileRecorder(fixture.root);
  const writer = new CodexOpeningsWriter(fixture.shared, fixture.rows, true, undefined, {
    save: (request) => worker.saveCodexOpenings(request),
  });
  try {
    writer.setWalk(fixture.rollouts);
    writer.write();
    await writer.settled();
    assert.equal(writer.seedPersisted, false, 'a save wrote while another window held the lock');
    fs.unlinkSync(lock);
    recorder.state.recording = true;
    vi.advanceTimersByTime(CODEX_OPENINGS_RETRY_MS);
    await writer.settled();
    recorder.state.recording = false;
    assert.equal(writer.seedPersisted, true, 'the retry never saved');
    assert.deepEqual(recorder.calls, [], 'the retry ran on the host thread');
    assert.deepEqual([...(loadCodexOpenings(fixture.shared)?.keys() ?? [])], fixture.rollouts);
    assert.equal(fs.existsSync(lock), false);
  } finally {
    recorder.restore();
    vi.useRealTimers();
    writer.dispose();
    await stopWorker(worker);
  }
});

test('a worker stop during a save of the shared opening file ends the save, which removes its lock', async () => {
  const fixture = sharedOpeningsFixture(1, 1);
  const lock = `${fixture.shared}.lock`;
  const worker = new ProgressiveWorker(source);
  const answers: (string | null)[] = [];
  const writer = new CodexOpeningsWriter(fixture.shared, fixture.rows, true, undefined, {
    save: (request) => {
      const answer = worker.saveCodexOpenings(request);
      void answer.then((status) => answers.push(status));
      return answer;
    },
  });
  // The stop detaches the thread, so `stopWorker` cannot find it later. The wait never rejects, and the test reads its error.
  let exited: Promise<unknown> | undefined;
  try {
    writer.setWalk(fixture.rollouts);
    // The write posts the save request in this turn, so the request is pending when the stop runs.
    writer.write();
    const thread = (worker as unknown as { worker: import('node:worker_threads').Worker }).worker;
    exited = once(thread, 'exit', { signal: AbortSignal.timeout(STOP_WORKER_MS) }).then(
      () => undefined,
      (error: unknown) => error,
    );
    worker.stop();
    await writer.settled();
    assert.deepEqual(answers, ['saved'], 'the stop cut the save');
    assert.deepEqual([...(loadCodexOpenings(fixture.shared)?.keys() ?? [])], fixture.rollouts);
    assert.equal(fs.existsSync(lock), false, 'the stop left the lock for the takeover');
    assert.equal(await exited, undefined, 'the worker thread did not exit after the save');
  } finally {
    writer.dispose();
    await exited;
    await stopWorker(worker);
  }
});

test(
  'a worktree list in the worker answers as the host runner does, with the environment that the host holds at the request',
  { tags: ['subprocess'] },
  async () => {
    const { execFileSync } = await import('node:child_process');
    const { nodeGitRunner } = await import('./gitcommits.js');
    const { parseWorktreeRoots } = await import('./repositoryscope.js');
    const root = tempDir('worker-worktree-list-');
    const plain = path.join(root, 'Plain Folder');
    const repository = path.join(root, 'Main Repository');
    const nested = path.join(repository, 'Nested');
    const linked = path.join(root, 'Linked-Tree');
    fs.mkdirSync(plain);
    fs.mkdirSync(nested, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });
    git(repository, 'init', '-q');
    git(
      repository,
      '-c',
      'user.name=Arc',
      '-c',
      'user.email=arc@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'one',
    );
    git(repository, 'worktree', 'add', '-q', linked);
    const args = ['worktree', 'list', '--porcelain', '-z'];
    const worker = new ProgressiveWorker(source);
    const ceiling = process.env.GIT_CEILING_DIRECTORIES;
    try {
      assert.equal(worker.listWorktrees(repository, args), null, 'a worktree list started a worker');
      const missing = {
        file: path.join(root, 'missing.jsonl'),
        sessionId: 'missing',
        agent: 'claude',
        size: 0,
        mtimeMs: 0,
      };
      await worker.run({ kind: 'starts', session: missing as never }, 0, new AbortController().signal);
      // The worker thread copied the environment when it started, before the ceiling was set. Git searches no folder at or
      // above a ceiling, so only a read with the environment of the request finds no repository for the nested folder.
      process.env.GIT_CEILING_DIRECTORIES = [root, repository].join(path.delimiter);
      const host = nodeGitRunner();
      const answers: Record<string, string[] | null> = {};
      for (const [name, folder] of Object.entries({ plain, repository, nested })) {
        // The request reaches the worker entry with no deadline, so a slow process start on a loaded machine fails no read.
        const request = { kind: 'worktree-list' as const, folder, args, env: { ...process.env }, deadlineAt: Infinity };
        const result = await worker.run(request, 0, new AbortController().signal);
        assert.equal(result?.value.kind, 'worktree-list', `the worker read of ${name} did not answer`);
        const stdout = result?.value.kind === 'worktree-list' ? result.value.stdout : null;
        const expected = await host.run(folder, args);
        assert.equal(stdout === null, expected === null, `the routes disagree on a Git failure in ${name}`);
        assert.deepEqual(
          parseWorktreeRoots(stdout),
          parseWorktreeRoots(expected),
          `the routes list other roots for ${name}`,
        );
        answers[name] = stdout === null ? null : parseWorktreeRoots(stdout);
      }
      assert.deepEqual(
        { plain: answers.plain, nested: answers.nested, repository: answers.repository?.length },
        { plain: null, nested: null, repository: 2 },
      );
    } finally {
      if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = ceiling;
      await stopWorker(worker);
    }
  },
);

test('a worktree list that reaches the worker after its deadline starts no Git process and answers as expired', async () => {
  // The spy records each Git start of the worker and fails it, so no process starts.
  const prelude =
    "const spyPort=require('node:worker_threads').parentPort,spyProcess=require('node:child_process');" +
    "spyProcess.execFile=function(file,args,options,callback){spyPort.postMessage({repeatedCoverage:'git-start '+args[1]});queueMicrotask(()=>callback(new Error('not started')));return {};};";
  const starts: string[] = [];
  const worker = new ProgressiveWorker(prelude + source, undefined, (note) => {
    if (note.startsWith('git-start ')) starts.push(note.slice('git-start '.length));
  });
  const folder = tempDir('worker-worktree-deadline-');
  const list = (deadlineAt: number) =>
    worker.run(
      {
        kind: 'worktree-list',
        folder,
        args: ['worktree', 'list', '--porcelain', '-z'],
        env: { ...process.env },
        deadlineAt,
      },
      0,
      new AbortController().signal,
    );
  try {
    const late = await list(0);
    assert.deepEqual(late?.value, { kind: 'worktree-list', stdout: null, startMs: 0, expired: true });
    assert.deepEqual(starts, [], 'the worker started Git after the deadline');
    // A request before its deadline reaches the runner, so the spy sees its start.
    const due = await list(Infinity);
    assert.ok(due?.value.kind === 'worktree-list' && !due.value.expired, 'a request before its deadline expired');
    assert.deepEqual(starts, [folder], 'the spy saw no Git start');
  } finally {
    await stopWorker(worker);
  }
});
