// Measures one compressed spend pick and one Project cost view build. Build time excludes the pick.
// Sampled peaks depend on when V8 collects. A collection inside the pick reduces its heap rise.
// The build sums heap rises between samples. This is a lower limit because a collection between samples hides allocation.
// The sum includes what the timer calls between the parts allocate.
// Node's timer can differ from the extension host's timer. The generated files do not exist on disk.
// Generated records lack transcripts, parser and resume state, linked sessions, and variations in real usage.
// Run with node extension/scripts/project-spend-view-memory.mjs.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const source = fileURLToPath(new URL('../src/', import.meta.url));
const require = createRequire(import.meta.url);
const child = `
import path from 'node:path';
import {
  aggregateUsageEvents, compressedSpendDisplayFiles, normalizeWorkspace, prepareProjectSpendViewSteps,
  publicProjectSpendPrice, SpendCoverage,
} from './projectspend';
import { compressedPairKey } from './compressedstore';

const workspace = normalizeWorkspace(process.argv[2]);
const now = new Date(2026, 0, 15, 12).getTime();
const tomorrow = new Date(2026, 0, 16).getTime();
const times = [now - 48 * 60 * 60_000, now - 24 * 60 * 60_000, now - 60_000];
const ledgerRecords = 5914;
const compressedEntries = 10374;
const sharedPaths = Math.floor(ledgerRecords / 2);
let priceBuckets = 0;

function spendRecord(file, input) {
  const buckets = aggregateUsageEvents(times.map((timestamp) => ({
    timestamp, agent: 'Codex', provider: 'openai', model: 'gpt-5.4', contextWindow: null,
    billingClass: 'metered', inferenceClass: null, serviceTier: null, reportedCost: null,
    usage: { input, output: 200, thinking: 0, cacheWrite1h: 0, cacheWrite5m: 0, cacheRead: 100 },
  })));
  priceBuckets += buckets.length;
  return {
    file, workspace, size: 10, mtimeMs: now, offset: 10, trailing: '', complete: true, indexedAt: now,
    buckets, lifetimeBuckets: buckets,
    rolling: { rows: buckets.map((bucket, index) => ({ last: times[index], bucket })), uncertain: [] },
  };
}

const rolloutPath = (index) => path.join(workspace, 'sessions', 'rollout-generated-' + index + '.jsonl');
const openings = new Map();
const files = Array.from({ length: ledgerRecords }, (_, index) => {
  const file = rolloutPath(index);
  openings.set(file, 'session-' + index);
  return spendRecord(compressedPairKey(file), 1000);
});
const entries = new Map(Array.from({ length: compressedEntries }, (_, index) => {
  const thread = index < sharedPaths ? index : ledgerRecords + index - sharedPaths;
  const file = rolloutPath(thread) + '.zst';
  const pairKey = compressedPairKey(file);
  return [file, { pairKey, threadId: 'session-' + thread, spend: spendRecord(pairKey, 1500), complete: true }];
}));
const coverage = new SpendCoverage();
coverage.discover(files.map(({ file }) => file), now);
for (const record of files) {
  coverage.account(record.file);
  coverage.set(record, now);
}
coverage.publish();

const heap = () => process.memoryUsage().heapUsed;
const collectedHeap = () => { global.gc(); return heap(); };
const mib = (bytes) => Math.round(bytes / 104_857.6) / 10;

function pick() {
  const candidates = [...entries.values()].flatMap((entry) => entry.spend ? [{
    pairKey: entry.pairKey, threadId: entry.threadId, spend: entry.spend, complete: entry.complete,
  }] : []);
  const directories = new Map();
  const sessionIds = new Map();
  for (const [file, sessionId] of openings) sessionIds.set(compressedPairKey(file, directories), sessionId);
  return compressedSpendDisplayFiles(
    files, candidates, (file) => sessionIds.get(compressedPairKey(file, directories)) ?? null, now,
  );
}

pick();
const beforePick = collectedHeap();
const pickStarted = performance.now();
const picked = pick();
const pickMs = performance.now() - pickStarted;
const pickPeak = heap();
const afterPick = collectedHeap();

function* buildView() {
  const view = yield* prepareProjectSpendViewSteps(picked, publicProjectSpendPrice, { now, quotedAt: now });
  yield;
  const next = yield* prepareProjectSpendViewSteps(files, publicProjectSpendPrice, {
    now: tomorrow, quotedAt: now, calendarOnly: true,
  });
  yield* coverage.prepare(files);
  return [view, next];
}

async function measureBuild() {
  let previous;
  let peak = 0;
  let allocated = 0;
  const sample = () => {
    const used = heap();
    peak = Math.max(peak, used);
    if (previous !== undefined) allocated += Math.max(0, used - previous);
    previous = used;
  };
  const steps = buildView();
  let buildTimerCalls = 0;
  let buildSteps = 0;
  let buildMs = 0;
  let buildStarted;
  for (;;) {
    sample();
    const started = performance.now();
    buildStarted ??= started;
    const deadline = started + 4;
    let result;
    buildTimerCalls++;
    for (let step = 0; step < 128; step++) {
      result = steps.next();
      buildSteps++;
      if (result.done || performance.now() >= deadline) break;
    }
    const ended = performance.now();
    buildMs += ended - started;
    sample();
    if (result.done) return {
      buildTimerCalls, buildSteps, buildMs: Math.round(buildMs), buildWallMs: Math.round(ended - buildStarted),
      buildPeakSampleMiB: mib(peak), buildAllocatedMiB: mib(allocated), views: result.value,
    };
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

measureBuild().then(({ views, ...build }) => {
  const afterBuild = collectedHeap();
  if (coverage.oldest(null) !== now) throw new Error('The generated records did not reach complete coverage.');
  console.log(JSON.stringify({
    ledgerRecords: files.length, compressedEntries: entries.size, priceBuckets, pickedRecords: picked.length,
    beforePickMiB: mib(beforePick), afterPickMiB: mib(afterPick), afterBuildMiB: mib(afterBuild),
    pickMs: Math.round(pickMs), pickPeakSampleMiB: mib(pickPeak), pickAllocatedMiB: mib(pickPeak - beforePick),
    ...build, windowCount: views[0].windows.length + views[1].windows.length,
  }));
});
`;

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-project-spend-view-'));
try {
  const bundle = path.join(directory, 'measure.cjs');
  await build({
    stdin: { contents: child, resolveDir: source, loader: 'ts', sourcefile: 'measure.ts' },
    tsconfigRaw: {},
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: bundle,
    plugins: [
      {
        name: 'source-files',
        setup(builder) {
          builder.onResolve({ filter: /^\./ }, ({ path: specifier, resolveDir }) => ({
            path: path.resolve(resolveDir, path.extname(specifier) ? specifier : `${specifier}.ts`),
            namespace: 'source-files',
          }));
          builder.onResolve({ filter: /^[^.]/ }, ({ path: specifier }) => ({
            path: require.resolve(specifier),
            external: true,
          }));
          builder.onLoad({ filter: /.*/, namespace: 'source-files' }, ({ path: file }) => ({
            contents: fs.readFileSync(file, 'utf8'),
            loader: file.endsWith('.json') ? 'json' : 'ts',
            resolveDir: path.dirname(file),
          }));
        },
      },
    ],
  });
  const result = spawnSync(process.execPath, ['--expose-gc', bundle, directory], {
    encoding: 'utf8',
    env: { ...process.env, ARC_HOME: directory, ARC_PROJECTS_ROOT: directory, ARC_CODEX_ROOT: directory },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  console.log(result.stdout.trim());
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
